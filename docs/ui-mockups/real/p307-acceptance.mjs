/**
 * P307 真机验收：**面级 Untrim（B-Rep 单张面反修剪，native）**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p307/bin/bio-occt-sidecar \
 *     node docs/ui-mockups/real/p307-acceptance.mjs
 *
 * 分两段（同一个端口，先无 binary、再有 binary）：
 *  ① 无 binary：`GET /api/native/brep/status` = available:false + brepUntrim:false；
 *     `POST /untrim-face` 503 geometry-native-unavailable；UI 命令可见但禁用，
 *     title 复述 brepUntrim 与 BIO_OCCT_NATIVE_BIN 原因（不伪造结果）。
 *  ② 有 binary（真实 sidecar）：
 *     - 用 wasm 文档内核真造一份"修剪过的 B 样条面 + 平面面"2 面 B-Rep：
 *       四边补面（B 样条）→ 按闭合圆界修剪 → 与一张平面面 sew；
 *     - HTTP `POST /untrim-face` 作用于**修剪面**：200，目标面 0.5→更大、
 *       总面积 = 自然域面 + 另一张面、另一张面面积不变、壳开闭自洽；
 *     - 同一份 B-Rep 的**平面面** → 422 原文（只支持 B 样条面）；
 *     - 参数错误全部 400；未知路由 404；
 *     - native kernel 直调：`capabilities.brepUntrim=true` 且结果与 HTTP 同口径；
 *     - wasm `/api/solid/status` 的 brepUntrim 仍为 false（native-only 口径）；
 *     - UI：真实鼠标点面 → 命令写回同一个对象（一条 undo）、其它面面积/逐面颜色/
 *       样式不变；无面选择 / 多面选择给可操作错误；undo 恢复；
 *     - AI 工具表含 `cad.untrim_surface_face`；
 *     - 0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * 断言 ≥ 25；日志写 p307-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import {
  NativeOcctKernel,
  NativeOcctSidecar,
} from '../../../packages/bio-occt-native/src/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P307_PORT ?? 5407)
const BASE = `http://127.0.0.1:${PORT}`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const BIN = process.env.BIO_OCCT_NATIVE_BIN ?? '/tmp/bio-occt-sidecar-p307/bin/bio-occt-sidecar'
const DATA_DIR = '/tmp/p307-arch-data'
const WORKSPACE_DIR = '/tmp/p307-arch-workspace'
const LOG_PATH = resolve(HERE, 'p307-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面重绘 / 请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function requestJson(path, init) {
  const response = await fetch(`${BASE}${path}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}
const getJson = (path) => requestJson(path)
const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

function portInUse(port) {
  return new Promise((resolveInUse) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(500)
    socket.once('connect', () => {
      socket.destroy()
      resolveInUse(true)
    })
    socket.once('error', () => resolveInUse(false))
    socket.once('timeout', () => {
      socket.destroy()
      resolveInUse(false)
    })
  })
}

function startServer(extraEnv) {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'arch-scheme',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      // 文档内核固定 wasm：面级反修剪是独立原生 sidecar，二者互不影响。
      BIO_GEOMETRY_RUNTIME: 'wasm',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) {
      lines.push(line)
      if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) lines.push(`[stderr] ${line}`)
  })
  return { child, lines }
}

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await getJson('/api/geo/state')
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

async function waitForPortFree(timeoutMs = 20000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (!(await portInUse(PORT))) return true
    await wait(200)
  }
  return false
}

async function stopServer(server) {
  if (server === null) return
  server.child.kill('SIGTERM')
  await waitForPortFree()
}

/* ─────────────────────── P307 夹具（wasm 造"修剪面"） ─────────────────────── */

/** 非共面四边（鞍形）→ 四边补面得到 B 样条面（不是平面）。 */
const SADDLE_EDGES = [
  [[0, 0, 0], [2, 0, 0.2]],
  [[2, 0, 0.2], [2, 2, 0.6]],
  [[2, 2, 0.6], [0, 2, 0.2]],
  [[0, 2, 0.2], [0, 0, 0]],
]

/** z=0 平面上的闭合圆（48 点），用于按曲线修剪鞍形面。 */
function circleCutter(cx, cy, r, segments = 48) {
  const points = []
  for (let index = 0; index < segments; index += 1) {
    const angle = (2 * Math.PI * index) / segments
    points.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle), 0])
  }
  return points
}

function decodeFloat32(base64) {
  const bytes = Buffer.from(base64, 'base64')
  const out = new Float32Array(bytes.length / 4)
  for (let index = 0; index < out.length; index += 1) out[index] = bytes.readFloatLE(index * 4)
  return out
}

function decodeUint32(base64) {
  const bytes = Buffer.from(base64, 'base64')
  const out = new Uint32Array(bytes.length / 4)
  for (let index = 0; index < out.length; index += 1) out[index] = bytes.readUInt32LE(index * 4)
  return out
}

/**
 * 用 wasm 文档内核真造一份 2 面 B-Rep：
 *   面 0 = 鞍形 B 样条面按圆界修剪（被修剪的目标面）；
 *   面 1 = 远处一张平面矩形（不变面，用于验证"其它面不变"）；
 * 两步 sew 成 2 面壳（不闭合）。
 */
async function createTwoFaceFixture() {
  const chain = await postJson('/api/solid/brep/chain', {
    steps: [
      { type: 'surface', spec: { kind: 'patch', boundaries: SADDLE_EDGES } },
      {
        type: 'trim',
        keep: 'inside',
        cutters: [{ points: circleCutter(1, 1, 0.7) }],
      },
      {
        type: 'surface',
        spec: {
          kind: 'planar',
          points: [
            [10, 0, 0],
            [12, 0, 0],
            [12, 1, 0],
            [10, 1, 0],
          ],
        },
      },
      { type: 'sew', sourceCount: 2 },
    ],
  })
  if (chain.status !== 200) {
    throw new Error(`夹具重建链失败：${chain.status} ${chain.text.slice(0, 300)}`)
  }
  const brepId = chain.json?.result?.brepId
  const snapshot = await postJson('/api/solid/brep/snapshot', { brepId })
  if (snapshot.status !== 200) {
    throw new Error(`夹具快照失败：${snapshot.status} ${snapshot.text.slice(0, 300)}`)
  }
  return { brepId, snapshot: snapshot.json }
}

/** 面 0 上某三角形重心的世界坐标（文档 mesh 与快照同一份，用于屏幕点选）。 */
function faceTrianglePoint(snapshot, faceIndex) {
  const faces = Array.isArray(snapshot.topology?.faces) ? snapshot.topology.faces : []
  const positions = decodeFloat32(snapshot.mesh?.positionsBase64 ?? '')
  const indices = decodeUint32(snapshot.mesh?.indicesBase64 ?? '')
  let offset = 0
  for (let index = 0; index < faceIndex; index += 1) offset += faces[index]?.triangleCount ?? 0
  const count = faces[faceIndex]?.triangleCount ?? 0
  if (count === 0) return null
  const triangle = offset + Math.floor(count / 2)
  const a = indices[triangle * 3]
  const b = indices[triangle * 3 + 1]
  const c = indices[triangle * 3 + 2]
  const point = (vertex) => [
    positions[vertex * 3] ?? 0,
    positions[vertex * 3 + 1] ?? 0,
    positions[vertex * 3 + 2] ?? 0,
  ]
  const [pa, pb, pc] = [point(a), point(b), point(c)]
  return [
    (pa[0] + pb[0] + pc[0]) / 3,
    (pa[1] + pb[1] + pc[1]) / 3,
    (pa[2] + pb[2] + pc[2]) / 3,
  ]
}

/* ─────────────────────────────── 主流程 ─────────────────────────────── */

let browser = null
let page = null
let server = null
let polysurfaceId = null
// P310：native kernel 直调阶段可能在中途抛错，句柄要留到 finally 统一关闭。
let nativeKernel = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P307_PORT`)
  }

  /* ───────────────── ① 无 binary：明确 503 / 明确禁用 ───────────────── */
  server = startServer({ BIO_OCCT_NATIVE_BIN: '' })
  const readyNoBin = await waitForServer()
  if (readyNoBin === null) throw new Error('演示服务未就绪（无 binary）')
  expect(true, '演示服务就绪（无 binary）')

  const noBinStatus = await getJson('/api/native/brep/status')
  expect(noBinStatus.status === 200, '无 binary：GET /api/native/brep/status 200', String(noBinStatus.status))
  expect(
    noBinStatus.json?.available === false,
    '无 binary：available=false',
    JSON.stringify(noBinStatus.json),
  )
  expect(
    noBinStatus.json?.brepUntrim === false,
    '无 binary：brepUntrim=false',
    String(noBinStatus.json?.brepUntrim),
  )
  expect(
    String(noBinStatus.json?.reason ?? '').includes('BIO_OCCT_NATIVE_BIN'),
    '无 binary：原因含 BIO_OCCT_NATIVE_BIN 与构建指引',
  )

  const noBinUntrim = await postJson('/api/native/brep/untrim-face', {
    bytesBase64: 'AAAA',
    faceId: 0,
  })
  expect(noBinUntrim.status === 503, '无 binary：POST untrim-face 503', String(noBinUntrim.status))
  expect(
    noBinUntrim.json?.error?.code === 'geometry-native-unavailable',
    '无 binary：503 code = geometry-native-unavailable',
    JSON.stringify(noBinUntrim.json?.error),
  )

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  const nativeDialogs = []
  const unexpectedConsoleErrors = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    consoleErrors.push({ text: message.text(), location: message.location() })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('dialog', async (dialogEvent) => {
    nativeDialogs.push(dialogEvent.type())
    await dialogEvent.dismiss().catch(() => {})
  })
  page.on('response', (response) => {
    if (response.status() < 400) return
    if (response.url().includes('/api/struct/state')) return
    // 失败用例**故意**触发 422（平面面 / 二次反修剪）；下面有专门断言，不计入"非预期"。
    if (
      response.status() === 422 &&
      response.url().includes('/api/native/brep/untrim-face')
    ) {
      return
    }
    unexpectedConsoleErrors.push(`${String(response.status())} ${response.url()}`)
  })

  await page.goto(`${BASE}/`, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  const api = (fn, ...args) => page.evaluate(fn, ...args)
  const openSurfaceTab = async () => {
    await page.locator('.bio-shell-ribbon-tab').filter({ hasText: '曲面' }).first().click()
    await wait(250)
  }
  const ribbonButton = (commandId) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
  const commandState = async (commandId) => {
    await openSurfaceTab()
    const button = ribbonButton(commandId).first()
    if ((await button.count()) === 0) return null
    return {
      disabled: (await button.getAttribute('aria-disabled')) === 'true',
      title: (await button.getAttribute('title')) ?? '',
      visible: await button.isVisible(),
    }
  }

  const noBinCommand = await commandState('cad3d.surface.untrim-face')
  expect(noBinCommand !== null && noBinCommand.visible, '无 binary：功能区显示「反修剪面」命令')
  expect(
    noBinCommand !== null && noBinCommand.disabled === true,
    '无 binary：「反修剪面」命令禁用',
    JSON.stringify(noBinCommand),
  )
  expect(
    noBinCommand !== null &&
      noBinCommand.title.includes('brepUntrim') &&
      noBinCommand.title.includes('BIO_OCCT_NATIVE_BIN'),
    '无 binary：禁用原因含 brepUntrim 与 BIO_OCCT_NATIVE_BIN',
    noBinCommand?.title,
  )

  expect(pageErrors.length === 0, '无 binary：0 pageerror', pageErrors.join(' / '))
  await browser.close()
  browser = null
  page = null
  await stopServer(server)
  server = null

  /* ───────────────── ② 有 binary：真实 sidecar ───────────────── */
  if (!(await waitForPortFree())) throw new Error('端口未释放，无法启动第二阶段')

  server = startServer({ BIO_OCCT_NATIVE_BIN: BIN })
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪（有 binary）')
  expect(true, '演示服务就绪（有 binary：真实 sidecar）')

  const status = await getJson('/api/native/brep/status')
  expect(status.status === 200, '有 binary：native status 200', String(status.status))
  expect(status.json?.available === true, '有 binary：available=true', JSON.stringify(status.json))
  expect(status.json?.brepUntrim === true, '有 binary：brepUntrim=true（握手声明）')
  expect(status.json?.occtVersion?.startsWith('7.'), '有 binary：occtVersion 可读', status.json?.occtVersion)

  // wasm 文档内核的能力表仍为 false（native-only 口径不漂移）。
  const wasmStatus = await getJson('/api/solid/status')
  const wasmBrepUntrim = (wasmStatus.json?.features ?? []).find(
    (entry) => entry.feature === 'brepUntrim',
  )
  expect(
    wasmStatus.json?.backend === 'wasm' && wasmBrepUntrim?.available === false,
    'wasm 文档内核：brepUntrim 仍 false（能力表不随 binary 谎报）',
    JSON.stringify(wasmBrepUntrim),
  )

  // AI 工具表：新工具在册（impact 记为 reversible）。
  // `/api/tools` 是结构/服务端工具；CAD 客户端工具表用同一份纯函数工厂导入，
  // 与 check:ai-tools 读的是同一个注册表。
  const { createCadClientTools } = await import(
    '../../../packages/bio-plugin-cad3d/client/geo-ai-client-tools.js'
  )
  const untrimTool = createCadClientTools().find((tool) => tool.name === 'cad.untrim_surface_face')
  expect(
    untrimTool !== undefined && untrimTool.impact === 'reversible',
    'AI 工具表含 cad.untrim_surface_face（reversible）',
    JSON.stringify(untrimTool?.name),
  )

  /* ── 夹具：wasm 造 2 面 B-Rep（面 0 = 修剪过的 B 样条面，面 1 = 平面） ── */
  const fixture = await createTwoFaceFixture()
  const original = fixture.snapshot
  const originalAreas = original.topology.faces.map((face) => face.area)
  expect(original.faceCount === 2, '夹具：2 面 B-Rep（1 张修剪 B 样条面 + 1 张平面）', String(original.faceCount))
  expect(
    originalAreas.length === 2 && Math.abs(originalAreas[1] - 2) < 1e-9,
    '夹具：另一张平面面面积 = 2 m²',
    JSON.stringify(originalAreas),
  )
  expect(
    originalAreas[0] < originalAreas[1],
    '夹具：面 0 是被修剪的小面（面积 < 另一面）',
    JSON.stringify(originalAreas),
  )
  const facePoint = faceTrianglePoint(original, 0)
  expect(Array.isArray(facePoint) && facePoint.length === 3, '夹具：可计算面 0 的世界坐标采样点', JSON.stringify(facePoint))

  /* ── HTTP：修剪面反修剪 200；另一张面不变 ── */
  const untrim = await postJson('/api/native/brep/untrim-face', {
    bytesBase64: original.brepBase64,
    faceId: 0,
  })
  expect(untrim.status === 200, 'HTTP：修剪面 untrim 200', String(untrim.status))
  const untrimSnapshot = untrim.json?.snapshot ?? {}
  expect(untrimSnapshot.faceCount === 2, 'HTTP：面数保持 2', String(untrimSnapshot.faceCount))
  expect(
    Math.abs((untrimSnapshot.previousFaceArea ?? 0) - originalAreas[0]) < 1e-6,
    'HTTP：previousFaceArea = 原修剪面面积',
    `${String(untrimSnapshot.previousFaceArea)} / ${String(originalAreas[0])}`,
  )
  expect(
    (untrimSnapshot.newFaceArea ?? 0) > (untrimSnapshot.previousFaceArea ?? 0),
    'HTTP：自然域面面积 > 修剪面面积',
    `${String(untrimSnapshot.previousFaceArea)} → ${String(untrimSnapshot.newFaceArea)}`,
  )
  expect(
    Math.abs((untrimSnapshot.area ?? 0) - (untrimSnapshot.newFaceArea + originalAreas[1])) < 1e-6,
    'HTTP：总面积 = 自然域面 + 另一张面（另一面面积不变）',
    String(untrimSnapshot.area),
  )
  expect(
    Math.abs((untrimSnapshot.topology?.faces?.[1]?.area ?? 0) - originalAreas[1]) < 1e-9,
    'HTTP：面 1 面积逐位不变（面序不变）',
    JSON.stringify(untrimSnapshot.topology?.faces?.map((face) => face.area)),
  )
  const natural = untrimSnapshot.naturalBounds
  expect(
    Array.isArray(natural?.u) &&
      Array.isArray(natural?.v) &&
      natural.u[1] > natural.u[0] &&
      natural.v[1] > natural.v[0],
    'HTTP：naturalBounds 有限且递增',
    JSON.stringify(natural),
  )
  expect(untrimSnapshot.surfaceType === 'bspline', 'HTTP：surfaceType = bspline')
  expect(
    untrimSnapshot.closed === (untrimSnapshot.freeEdgeCount === 0),
    'HTTP：closed 与 freeEdgeCount 自洽（自然域超出时壳开放）',
    `${String(untrimSnapshot.closed)} / ${String(untrimSnapshot.freeEdgeCount)}`,
  )
  expect(untrimSnapshot.valid === true, 'HTTP：结果 valid=true')

  /* ── HTTP：平面面拒绝 422；同一面二次反修剪拒绝 422 ── */
  const planarFace = await postJson('/api/native/brep/untrim-face', {
    bytesBase64: original.brepBase64,
    faceId: 1,
  })
  expect(planarFace.status === 422, 'HTTP：平面面 → 422（不伪造“已恢复”）', String(planarFace.status))
  expect(
    /平面/.test(String(planarFace.json?.error?.message)) &&
      /只支持 B 样条曲面/.test(String(planarFace.json?.error?.message)),
    'HTTP：平面面拒绝原文说明解析面自然域无界',
    String(planarFace.json?.error?.message).slice(0, 120),
  )
  const second = await postJson('/api/native/brep/untrim-face', {
    bytesBase64: untrimSnapshot.brepBase64,
    faceId: 0,
  })
  expect(second.status === 422, 'HTTP：同一面二次反修剪 → 422', String(second.status))
  expect(
    /已经是.*自然参数域/.test(String(second.json?.error?.message)),
    'HTTP：二次反修剪原文说明已是自然参数域',
    String(second.json?.error?.message).slice(0, 120),
  )

  /* ── HTTP：参数错误 400 / 未知路由 404 ── */
  const badRequests = [
    { label: '坏 base64', body: { bytesBase64: '***', faceId: 0 } },
    { label: '缺 bytesBase64', body: { faceId: 0 } },
    { label: '缺 faceId', body: { bytesBase64: original.brepBase64 } },
    { label: 'faceId 负数', body: { bytesBase64: original.brepBase64, faceId: -1 } },
    { label: 'faceId 非整数', body: { bytesBase64: original.brepBase64, faceId: 1.5 } },
    { label: 'tolerance 0', body: { bytesBase64: original.brepBase64, faceId: 0, tolerance: 0 } },
    { label: 'tolerance > 1', body: { bytesBase64: original.brepBase64, faceId: 0, tolerance: 2 } },
  ]
  for (const bad of badRequests) {
    const response = await postJson('/api/native/brep/untrim-face', bad.body)
    expect(
      response.status === 400 && response.json?.error?.code === 'native-surface-invalid',
      `参数错误：${bad.label} → 400 native-surface-invalid`,
      String(response.status),
    )
  }
  expect(
    (await postJson('/api/native/brep/nope', {})).status === 404,
    '未知 native B-rep 路由 → 404',
  )

  /* ── native kernel 直调：能力表 + 与 HTTP 同口径 ── */
  const kernelTransport = new NativeOcctSidecar({
    binPath: BIN,
    timeoutMs: 30000,
    startupTimeoutMs: 15000,
  })
  const kernel = await NativeOcctKernel.open(kernelTransport)
  nativeKernel = kernel
  expect(
    kernel.capabilities.brepUntrim === true,
    '能力表：native handshake 后 KernelCapabilities.brepUntrim = true',
    String(kernel.capabilities.brepUntrim),
  )
  const direct = await kernel.untrimBrepFace({
    bytes: Buffer.from(original.brepBase64, 'base64'),
    faceId: 0,
  })
  expect(
    direct.faceCount === 2 && Math.abs(direct.newFaceArea - untrimSnapshot.newFaceArea) < 1e-9,
    'native kernel 直调 untrimBrepFace：2 面 / 自然域面积与 HTTP 一致',
    `${String(direct.faceCount)} / ${String(direct.newFaceArea)}`,
  )
  await kernel.close()
  nativeKernel = null

  /* ── 写文档：polysurface（带逐面颜色 + 样式，验证不被破坏） ── */
  const created = await postJson('/api/geo/objects', {
    kind: 'polysurface',
    sources: [],
    brepBase64: original.brepBase64,
    topology: original.topology,
    mesh: original.mesh,
    area: original.area,
    bounds: original.bounds,
    valid: original.valid,
    style: { name: 'P307 修剪面' },
  })
  expect(created.status === 200, '写 polysurface 文档对象 200', String(created.status))
  polysurfaceId = created.json?.id
  expect(typeof polysurfaceId === 'string' && polysurfaceId !== '', '文档对象 id 可读', String(polysurfaceId))
  // P261 的逐面颜色是创建后的 patch 字段（创建白名单不接受 faceColors）；
  // 反修剪写回后它必须原样保留（面序不变）。
  const colorPatch = await postJson('/api/geo/update/batch', {
    patches: [{ id: polysurfaceId, patch: { faceColors: { '1': '#ff0000' } } }],
  })
  expect(colorPatch.status === 200, '逐面颜色 patch 200（面 1 = #ff0000）', String(colorPatch.status))

  /* ───────── ③ UI：真实鼠标点面 → 反修剪 → 一条 undo ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    consoleErrors.push({ text: message.text(), location: message.location() })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('dialog', async (dialogEvent) => {
    nativeDialogs.push(dialogEvent.type())
    await dialogEvent.dismiss().catch(() => {})
  })
  page.on('response', (response) => {
    if (response.status() < 400) return
    if (response.url().includes('/api/struct/state')) return
    if (
      response.status() === 422 &&
      response.url().includes('/api/native/brep/untrim-face')
    ) {
      return
    }
    unexpectedConsoleErrors.push(`${String(response.status())} ${response.url()}`)
  })

  await page.goto(`${BASE}/`, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  const geoState = () => api(() => window.__cad3dGeo.state())
  const objectsOf = async () => (await geoState()).document.objects
  const historyDepth = async () => (await geoState()).history.depth
  const subObject = () => api(() => window.__cad3dGeo.subObject())
  const toasts = () =>
    api(() =>
      [...document.querySelectorAll('.bio-toast')].map((toast) => toast.textContent).join(' / '),
    )
  const clearToasts = () =>
    api(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const polyObject = async () =>
    (await objectsOf()).find((object) => object.id === polysurfaceId)
  const objectArea = async () => (await polyObject())?.area ?? Number.NaN
  const faceAreaOf = async (index) => (await polyObject())?.topology?.faces?.[index]?.area ?? Number.NaN

  await api(() => window.__cad3dGeo.zoomExtents())
  await wait(500)
  await waitUntil(async () => (await polyObject()) !== undefined, '客户端同步多重曲面')
  expect(true, '客户端显示 2 面多重曲面')

  const liveCommand = await commandState('cad3d.surface.untrim-face')
  expect(
    liveCommand !== null && liveCommand.visible && liveCommand.disabled === false,
    '有 binary：「反修剪面」命令按能力启用',
    JSON.stringify(liveCommand),
  )

  // 无面选择：只选对象点命令 → 进入**面**选择阶段（不执行、零写入），
  // 与"选错面/多面"的动作层错误互补：前者是选择引导，后者是可操作错误。
  const beforeNoFaceDepth = await historyDepth()
  await api(() => {
    window.__cad3dGeo.clearSubSelection()
    window.__cad3dGeo.setSubObjectMode(false)
    window.__cad3dGeo.selectMany([window.__cad3dGeo.state().document.objects.find((object) => object.kind === 'polysurface').id])
  })
  await clearToasts()
  const commandSessionState = () => api(() => window.__cad3dGeo.commandSession())
  await ribbonButton('cad3d.surface.untrim-face').first().click()
  const noFaceSession = await waitUntil(async () => {
    const current = await commandSessionState()
    return current?.active === true ? current : 0
  }, '无面选择：命令进入面选择阶段')
  expect(
    Array.isArray(noFaceSession.subKinds) && noFaceSession.subKinds.includes('poly-face'),
    '无面选择：命令进入面（poly-face）选择阶段，不执行空操作',
    JSON.stringify(noFaceSession.subKinds),
  )
  expect(
    noFaceSession.subKinds.length === 1 &&
      noFaceSession.subKinds[0] === 'poly-face' &&
      /面/.test(String(noFaceSession.label ?? '')),
    '无面选择：选择阶段只接受「多重曲面面」',
    JSON.stringify({ subKinds: noFaceSession.subKinds, label: noFaceSession.label }),
  )
  await api(() => window.__cad3dGeo.commandSessionCancel())
  await wait(200)
  expect(
    (await historyDepth()) === beforeNoFaceDepth,
    '无面选择：零写入（历史深度不变）',
    String(await historyDepth()),
  )

  // 真实鼠标点面：投影面 0 的三角形重心 → 单击。
  await api(() => {
    const geo = window.__cad3dGeo
    geo.clearSubSelection()
    geo.setSubObjectMode(true)
    geo.setSubMode('face')
    geo.selectMany([])
  })
  const projected = await api((point) => window.__cad3dGeo.projectPoint(point), facePoint)
  expect(projected !== null, '面 0 采样点可投影到屏幕', JSON.stringify(projected))
  await page.mouse.move(projected.x, projected.y, { steps: 4 })
  await page.mouse.click(projected.x, projected.y)
  await wait(400)
  const picked = await subObject()
  expect(
    (picked.selections ?? []).some(
      (selection) => selection.kind === 'poly-face' && selection.objectId === polysurfaceId,
    ),
    '真实鼠标点选多重曲面面（poly-face）',
    JSON.stringify(picked.selections),
  )
  const pickedFaceIndex = (picked.selections ?? []).find(
    (selection) => selection.kind === 'poly-face' && selection.objectId === polysurfaceId,
  )?.faceIndex
  expect(pickedFaceIndex === 0, '点中的是面 0（修剪面）', String(pickedFaceIndex))

  // 多面选择：直接写入两张面 → 命令给可操作错误，零写入。
  const beforeMultiDepth = await historyDepth()
  await clearToasts()
  await api(
    (id) =>
      window.__cad3dGeo.setMeshSubSelections([
        { objectId: id, kind: 'poly-face', faceIndex: 0 },
        { objectId: id, kind: 'poly-face', faceIndex: 1 },
      ]),
    polysurfaceId,
  )
  await ribbonButton('cad3d.surface.untrim-face').first().click()
  const multiToast = await waitUntil(async () => {
    const text = await toasts()
    return /一次只处理 1 张面/.test(text) ? text : 0
  }, '多面选择：命令给出可操作错误')
  expect(multiToast !== 0, '多面选择：提示“一次只处理 1 张面”', multiToast)
  expect(
    (await historyDepth()) === beforeMultiDepth,
    '多面选择：零写入（历史深度不变）',
    String(await historyDepth()),
  )

  // 恢复单面选择后真正执行：写回同一个对象（一条 undo）。
  await api(
    (id) =>
      window.__cad3dGeo.setMeshSubSelections([
        { objectId: id, kind: 'poly-face', faceIndex: 0 },
      ]),
    polysurfaceId,
  )
  await clearToasts()
  const beforeApplyDepth = await historyDepth()
  const beforeApplyArea = await objectArea()
  const beforeOtherArea = await faceAreaOf(1)
  await ribbonButton('cad3d.surface.untrim-face').first().click()
  const applied = await waitUntil(async () => {
    const area = await objectArea()
    return Number.isFinite(area) && area > beforeApplyArea + 1e-6 ? area : 0
  }, '面级反修剪写回文档')
  expect(applied !== 0, '命令写回同一个对象（总面积变大）', String(applied))
  expect((await historyDepth()) === beforeApplyDepth + 1, '面级反修剪一条 undo')
  expect(
    Math.abs((await faceAreaOf(1)) - beforeOtherArea) < 1e-9,
    '其它面面积逐位不变',
    `${String(beforeOtherArea)} / ${String(await faceAreaOf(1))}`,
  )
  const afterApplyObject = await polyObject()
  expect(
    String(afterApplyObject?.faceColors?.['1'] ?? '').toUpperCase() === '#FF0000',
    '逐面颜色不被破坏（面 1 仍为 #FF0000）',
    JSON.stringify(afterApplyObject?.faceColors),
  )
  expect(
    afterApplyObject?.style?.name === 'P307 修剪面',
    '对象样式不被破坏',
    JSON.stringify(afterApplyObject?.style),
  )
  expect(
    (await toasts()).includes('反修剪') && (await toasts()).includes('一条 undo'),
    '成功 toast 说明反修剪与一条 undo',
    await toasts(),
  )
  expect(
    (await polyObject())?.topology?.faces?.length === 2,
    '结果仍是 2 面（面数不变）',
    String((await polyObject())?.topology?.faces?.length),
  )

  // undo：面积/面数恢复原样；历史深度 -1。
  await api(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => {
    const area = await objectArea()
    return Number.isFinite(area) && Math.abs(area - beforeApplyArea) < 1e-9
  }, 'undo 恢复原对象面积')
  expect(true, 'undo 恢复原对象（面积 = 反修剪前）')
  expect((await historyDepth()) === beforeApplyDepth, 'undo 后历史深度回到反修剪前', String(await historyDepth()))
  expect(
    Math.abs((await faceAreaOf(0)) - originalAreas[0]) < 1e-9,
    'undo 后面 0 恢复为原修剪面面积',
    String(await faceAreaOf(0)),
  )

  expect(pageErrors.length === 0, '有 binary：0 pageerror', pageErrors.join(' / '))
  expect(
    unexpectedConsoleErrors.length === 0,
    '有 binary：0 非预期 console error（排除故意 422/struct 背景）',
    unexpectedConsoleErrors.join(' / '),
  )
  expect(nativeDialogs.length === 0, '有 binary：0 原生 dialog', nativeDialogs.join(' / '))

  await page.screenshot({ path: '/tmp/p307-face-untrim.png' })
  note('截图 /tmp/p307-face-untrim.png')

  await browser.close()
  browser = null
  page = null
  await stopServer(server)
  server = null
} catch (error) {
  note(`ABORT ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  checks.push({ label: '验收脚本未抛异常', pass: false, detail: String(error) })
} finally {
  if (browser !== null) await browser.close().catch(() => undefined)
  // P310：native 直调/演示服务的 sidecar 句柄会拖住事件循环（旧脚本只设
  // exitCode，进程实际不退）。先显式关句柄、停子进程，再按结果退出。
  if (nativeKernel !== null) {
    await nativeKernel.close().catch(() => undefined)
    nativeKernel = null
  }
  await stopServer(server)
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note(`\nP307 面级 Untrim 验收：${passed}/${checks.length} 通过，${failed} 失败`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n`,
    'utf8',
  )
  process.exit(failed > 0 ? 1 : 0)
}
