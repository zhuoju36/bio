/**
 * P274 真机验收：**原生曲线网建面（NetworkSrf）**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p274/bin/bio-occt-sidecar \
 *     node docs/ui-mockups/real/p274-acceptance.mjs
 *
 * 分两段（同一个端口，先无 binary、再有 binary）：
 *  ① 无 binary：`GET /api/native/surface/status` = available:false +
 *     surfaceNetwork:false；`POST /network` 503 geometry-native-unavailable；
 *     wasm `/api/solid/status` 的 surfaceNetwork 仍是 nativeOnly/false；
 *     UI 命令可见但禁用，title 复述 surfaceNetwork 与 BIO_OCCT_NATIVE_BIN（不伪造）。
 *  ② 有 binary（真实 sidecar）：
 *     - 能力表：握手 networkSurface=true；`NativeOcctKernel.capabilities.
 *       surfaceNetwork=true`；
 *     - 2×2 曲线网：面积 1 / 1 面 / 4 边 / valid / B 样条；
 *     - 4 边闭环：boundary-4 / 面积 1；3 边三角：boundary-3 / 面积 0.5；
 *       2 条截面：loft-2 / 面积 2 / 非闭环；
 *     - 端点不接/分叉 → 422 可操作原文；闭合曲线/畸形请求 → 400；
 *     - UI：选中 4 条开放曲线 → 命令启用 → 点击 → polysurface 面积 1、
 *       valid、逐面拓扑、一条 undo；3 边三角 → 面积 0.5；不闭合 → toast 原文
 *       且文档零写入；0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * 断言 ≥ 20；日志写 p274-verify-log.txt。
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
const PORT = Number(process.env.BIO_P274_PORT ?? 5412)
const BASE = `http://127.0.0.1:${PORT}`
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const BIN = process.env.BIO_OCCT_NATIVE_BIN ?? '/tmp/bio-occt-sidecar-p274/bin/bio-occt-sidecar'
const DATA_DIR = '/tmp/p274-arch-data'
const WORKSPACE_DIR = '/tmp/p274-arch-workspace'
const LOG_PATH = resolve(HERE, 'p274-verify-log.txt')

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
      // 文档内核固定 wasm：曲线网建面是独立原生 sidecar，二者互不影响。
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

/** 方形 2×2 / 三角 3 边 / 不闭合 3 边的线夹具（页面加载前建好）。 */
const FIXTURES = {
  square: [
    { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
    { kind: 'line', start: [0, 1, 0], end: [1, 1, 0] },
    { kind: 'line', start: [0, 0, 0], end: [0, 1, 0] },
    { kind: 'line', start: [1, 0, 0], end: [1, 1, 0] },
  ],
  triangle: [
    { kind: 'line', start: [2, 0, 0], end: [3, 0, 0] },
    { kind: 'line', start: [3, 0, 0], end: [2, 1, 0] },
    { kind: 'line', start: [2, 1, 0], end: [2, 0, 0] },
  ],
  open: [
    { kind: 'line', start: [4, 0, 0], end: [5, 0, 0] },
    { kind: 'line', start: [5, 0, 0], end: [4, 1, 0] },
    { kind: 'line', start: [4, 1, 0], end: [6, 2, 0] },
  ],
}

const SQUARE_CURVES = [
  [[0, 0, 0], [1, 0, 0]],
  [[0, 1, 0], [1, 1, 0]],
  [[0, 0, 0], [0, 1, 0]],
  [[1, 0, 0], [1, 1, 0]],
]
const TRIANGLE_CURVES = [
  [[0, 0, 0], [1, 0, 0]],
  [[1, 0, 0], [0, 1, 0]],
  [[0, 1, 0], [0, 0, 0]],
]
const OPEN_CURVES = [
  [[0, 0, 0], [1, 0, 0]],
  [[1, 0, 0], [0, 1, 0]],
  [[0, 1, 0], [3, 3, 0]],
]

let browser = null
let page = null
let server = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P274_PORT`)
  }

  /* ───────────────── ① 无 binary：明确 503 / 明确禁用 ───────────────── */
  server = startServer({ BIO_OCCT_NATIVE_BIN: '' })
  const readyNoBin = await waitForServer()
  if (readyNoBin === null) throw new Error('演示服务未就绪（无 binary）')
  expect(true, '演示服务就绪（无 binary）')

  const noBinStatus = await getJson('/api/native/surface/status')
  expect(noBinStatus.status === 200, '无 binary：GET /api/native/surface/status 200', String(noBinStatus.status))
  expect(
    noBinStatus.json?.available === false,
    '无 binary：available=false',
    JSON.stringify(noBinStatus.json),
  )
  expect(
    noBinStatus.json?.surfaceNetwork === false,
    '无 binary：surfaceNetwork=false',
    String(noBinStatus.json?.surfaceNetwork),
  )
  expect(
    String(noBinStatus.json?.reason ?? '').includes('BIO_OCCT_NATIVE_BIN'),
    '无 binary：原因含 BIO_OCCT_NATIVE_BIN 与构建指引',
  )

  const noBinNetwork = await postJson('/api/native/surface/network', {
    curves: SQUARE_CURVES,
    uCount: 2,
  })
  expect(noBinNetwork.status === 503, '无 binary：POST network 503', String(noBinNetwork.status))
  expect(
    noBinNetwork.json?.error?.code === 'geometry-native-unavailable',
    '无 binary：503 code = geometry-native-unavailable',
    JSON.stringify(noBinNetwork.json?.error),
  )

  const wasmStatus = await getJson('/api/solid/status')
  const wasmFeature = Array.isArray(wasmStatus.json?.features)
    ? wasmStatus.json.features.find((item) => item.feature === 'surfaceNetwork')
    : undefined
  expect(
    wasmStatus.json?.backend === 'wasm' &&
      wasmFeature?.nativeOnly === true &&
      wasmFeature?.available === false,
    'wasm 能力表：surfaceNetwork 仍 nativeOnly 且不可用',
    JSON.stringify(wasmFeature),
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
    // arch-scheme 下没有结构模型，`/api/struct/state` 的 503 是既有背景轮询。
    if (response.url().includes('/api/struct/state')) return
    unexpectedConsoleErrors.push(`${String(response.status())} ${response.url()}`)
  })

  await page.goto(`${BASE}/`, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })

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

  await waitUntil(async () => {
    const state = await page.evaluate(() => window.__cad3dGeo.state())
    return state.loaded === true
  }, '几何文档加载完成')

  const noBinCommand = await commandState('cad3d.surface.network-srf')
  expect(noBinCommand !== null && noBinCommand.visible, '无 binary：功能区显示「网格曲面」命令')
  expect(
    noBinCommand !== null && noBinCommand.disabled === true,
    '无 binary：「网格曲面」命令禁用',
    JSON.stringify(noBinCommand),
  )
  expect(
    noBinCommand !== null &&
      noBinCommand.title.includes('surfaceNetwork') &&
      /native/i.test(noBinCommand.title),
    '无 binary：禁用原因含 surfaceNetwork 与 native',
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

  // 能力表（native 实际绑定）：handshake → KernelCapabilities.surfaceNetwork=true。
  const kernelTransport = new NativeOcctSidecar({
    binPath: BIN,
    timeoutMs: 30000,
    startupTimeoutMs: 15000,
  })
  const kernel = await NativeOcctKernel.open(kernelTransport)
  expect(
    kernel.capabilities.surfaceNetwork === true,
    '能力表：native handshake 后 KernelCapabilities.surfaceNetwork = true',
    String(kernel.capabilities.surfaceNetwork),
  )
  const kernelTwoByTwo = await kernel.buildNetworkSurface({ curves: SQUARE_CURVES, uCount: 2 })
  expect(kernelTwoByTwo.mode === 'network-2x2', 'kernel 直调：mode = network-2x2', kernelTwoByTwo.mode)
  expect(
    Math.abs(kernelTwoByTwo.area - 1) < 1e-9,
    'kernel 直调：2×2 面积 = 1',
    String(kernelTwoByTwo.area),
  )
  expect(kernelTwoByTwo.faceCount === 1 && kernelTwoByTwo.valid === true, 'kernel 直调：1 面 / valid')
  expect(
    kernelTwoByTwo.edgeCount === 4 && kernelTwoByTwo.degreeU >= 1 && kernelTwoByTwo.degreeV >= 1,
    'kernel 直调：4 边 / B 样条次数',
    `${String(kernelTwoByTwo.edgeCount)} / ${String(kernelTwoByTwo.degreeU)}x${String(kernelTwoByTwo.degreeV)}`,
  )
  expect(
    kernelTwoByTwo.mesh.indices.length / 3 > 0 && kernelTwoByTwo.bytes.length > 0,
    'kernel 直调：显示网格与 BRep 字节非空',
  )
  await kernel.close()

  // 直接打开 sidecar 验证 3 边 / 4 边 / 2 截面与失败语义（与 HTTP 共用同一构建）。
  const sidecar = new NativeOcctSidecar({ binPath: BIN, timeoutMs: 30000, startupTimeoutMs: 15000 })
  await sidecar.start()
  const handshake = sidecar.handshakeResult
  expect(
    handshake?.capabilities.networkSurface === true,
    'sidecar 握手：networkSurface = true',
    String(handshake?.capabilities.networkSurface),
  )
  const sessionId = await sidecar.createSession()
  const sideFour = await sidecar.networkSurface(sessionId, {
    curves: [
      [[0, 0, 0], [1, 0, 0]],
      [[1, 0, 0], [1, 1, 0]],
      [[1, 1, 0], [0, 1, 0]],
      [[0, 1, 0], [0, 0, 0]],
    ],
  })
  expect(
    sideFour.mode === 'boundary-4' && Math.abs(sideFour.area - 1) < 1e-9,
    'sidecar：4 边闭环 boundary-4 / 面积 1',
    `${sideFour.mode} / ${String(sideFour.area)}`,
  )
  const sideThree = await sidecar.networkSurface(sessionId, { curves: TRIANGLE_CURVES })
  expect(
    sideThree.mode === 'boundary-3' && Math.abs(sideThree.area - 0.5) < 1e-9,
    'sidecar：3 边三角 boundary-3 / 面积 0.5',
    `${sideThree.mode} / ${String(sideThree.area)}`,
  )
  const sideTwo = await sidecar.networkSurface(sessionId, {
    curves: [
      [[0, 0, 0], [2, 0, 0]],
      [[0, 1, 0], [2, 1, 0]],
    ],
  })
  expect(
    sideTwo.mode === 'loft-2' && sideTwo.closed === false && Math.abs(sideTwo.area - 2) < 1e-9,
    'sidecar：2 条截面 loft-2 / 非闭环 / 面积 2',
    `${sideTwo.mode} / ${String(sideTwo.area)}`,
  )
  await assertFailure(
    () => sidecar.networkSurface(sessionId, { curves: OPEN_CURVES }),
    'sidecar：端点不接 → sidecar-operation-failed / 不闭合',
    (message) => /不闭合/.test(message),
  )
  await assertFailure(
    () =>
      sidecar.networkSurface(sessionId, {
        curves: [
          [[0, 0, 0], [1, 0, 0]],
          [[0, 0, 0], [0, 1, 0]],
          [[0, 0, 0], [-1, 0, 0]],
          [[0, 0, 0], [0, -1, 0]],
        ],
      }),
    'sidecar：端点分叉 → sidecar-operation-failed / 分叉',
    (message) => /分叉/.test(message),
  )
  await assertFailure(
    () =>
      sidecar.networkSurface(sessionId, {
        curves: [
          [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 0, 0]],
          [[0, 0, 0], [1, 0, 0]],
        ],
      }),
    'sidecar：闭合曲线 → sidecar-invalid-parameter / 闭合',
    (message) => /闭合/.test(message),
    'sidecar-invalid-parameter',
  )
  await sidecar.close()

  // 启动真机服务（页面加载前先建好夹具曲线）。
  server = startServer({
    BIO_OCCT_NATIVE_BIN: BIN,
  })
  const readyBin = await waitForServer()
  if (readyBin === null) throw new Error('演示服务未就绪（有 binary）')
  expect(true, '演示服务就绪（有 binary）')

  const binStatus = await getJson('/api/native/surface/status')
  expect(binStatus.status === 200, '有 binary：status 200', String(binStatus.status))
  expect(binStatus.json?.available === true, '有 binary：available=true')
  expect(
    binStatus.json?.surfaceNetwork === true,
    '有 binary：surfaceNetwork=true（原生实际绑定）',
    String(binStatus.json?.surfaceNetwork),
  )
  expect(
    binStatus.json?.occtVersion !== undefined,
    '有 binary：status 带 sidecar OCCT 版本',
    String(binStatus.json?.occtVersion),
  )

  const fixtureIds = {}
  let createdAll = true
  for (const [name, lines] of Object.entries(FIXTURES)) {
    fixtureIds[name] = []
    for (const line of lines) {
      const created = await postJson('/api/geo/objects', line)
      if (created.status === 200 && typeof created.json?.id === 'string') {
        fixtureIds[name].push(created.json.id)
      } else {
        createdAll = false
        note(`FAIL 创建夹具 ${name}：${created.status} ${created.text.slice(0, 160)}`)
      }
    }
  }
  expect(createdAll, '有 binary：API 创建方形/三角/不闭合曲线夹具', JSON.stringify(fixtureIds))

  // HTTP：2×2 / 4 边 / 3 边 / 2 截面 + 失败语义。
  const httpTwo = await postJson('/api/native/surface/network', {
    curves: SQUARE_CURVES,
    uCount: 2,
  })
  expect(httpTwo.status === 200 && httpTwo.json?.ok === true, 'HTTP：2×2 建面 200', String(httpTwo.status))
  const twoSnapshot = httpTwo.json?.snapshot ?? {}
  expect(
    twoSnapshot.mode === 'network-2x2' &&
      twoSnapshot.curveCount === 4 &&
      twoSnapshot.uCurveCount === 2 &&
      twoSnapshot.vCurveCount === 2,
    'HTTP：2×2 分组与 mode',
    JSON.stringify({
      mode: twoSnapshot.mode,
      curveCount: twoSnapshot.curveCount,
      u: twoSnapshot.uCurveCount,
      v: twoSnapshot.vCurveCount,
    }),
  )
  expect(
    Math.abs((twoSnapshot.area ?? 0) - 1) < 1e-9 && twoSnapshot.valid === true,
    'HTTP：2×2 面积 1 / valid',
    `${String(twoSnapshot.area)} / ${String(twoSnapshot.valid)}`,
  )
  expect(
    twoSnapshot.solid === false &&
      Array.isArray(twoSnapshot.topology?.faces) &&
      twoSnapshot.topology.faces.length === 1,
    'HTTP：单面 / 非实体 / 逐面拓扑',
  )
  expect(
    typeof twoSnapshot.mesh?.positionsBase64 === 'string' &&
      typeof twoSnapshot.brepBase64 === 'string',
    'HTTP：快照带 BRep 与显示网格（可写 polysurface）',
  )

  const httpFour = await postJson('/api/native/surface/network', {
    curves: [
      [[0, 0, 0], [1, 0, 0]],
      [[1, 0, 0], [1, 1, 0]],
      [[1, 1, 0], [0, 1, 0]],
      [[0, 1, 0], [0, 0, 0]],
    ],
  })
  expect(
    httpFour.status === 200 &&
      httpFour.json?.snapshot?.mode === 'boundary-4' &&
      Math.abs((httpFour.json?.snapshot?.area ?? 0) - 1) < 1e-9,
    'HTTP：4 边闭环 boundary-4 / 面积 1',
    `${String(httpFour.json?.snapshot?.mode)} / ${String(httpFour.json?.snapshot?.area)}`,
  )

  const httpThree = await postJson('/api/native/surface/network', { curves: TRIANGLE_CURVES })
  expect(
    httpThree.status === 200 &&
      httpThree.json?.snapshot?.mode === 'boundary-3' &&
      Math.abs((httpThree.json?.snapshot?.area ?? 0) - 0.5) < 1e-9,
    'HTTP：3 边三角 boundary-3 / 面积 0.5',
    `${String(httpThree.json?.snapshot?.mode)} / ${String(httpThree.json?.snapshot?.area)}`,
  )

  const httpTwoCurves = await postJson('/api/native/surface/network', {
    curves: [
      [[0, 0, 0], [2, 0, 0]],
      [[0, 1, 0], [2, 1, 0]],
    ],
  })
  expect(
    httpTwoCurves.status === 200 &&
      httpTwoCurves.json?.snapshot?.mode === 'loft-2' &&
      httpTwoCurves.json?.snapshot?.closed === false &&
      Math.abs((httpTwoCurves.json?.snapshot?.area ?? 0) - 2) < 1e-9,
    'HTTP：2 条截面 loft-2 / 面积 2',
    `${String(httpTwoCurves.json?.snapshot?.mode)} / ${String(httpTwoCurves.json?.snapshot?.area)}`,
  )

  const httpOpen = await postJson('/api/native/surface/network', { curves: OPEN_CURVES })
  expect(httpOpen.status === 422, 'HTTP：端点不接 422', String(httpOpen.status))
  expect(
    httpOpen.json?.error?.code === 'solid-operation-failed' &&
      /不闭合/.test(String(httpOpen.json?.error?.message)),
    'HTTP：422 原文含“不闭合”',
    JSON.stringify(httpOpen.json?.error),
  )
  expect(httpOpen.json?.snapshot === undefined, 'HTTP：失败不返回快照（不伪造）')

  const httpBranch = await postJson('/api/native/surface/network', {
    curves: [
      [[0, 0, 0], [1, 0, 0]],
      [[0, 0, 0], [0, 1, 0]],
      [[0, 0, 0], [-1, 0, 0]],
      [[0, 0, 0], [0, -1, 0]],
    ],
  })
  expect(
    httpBranch.status === 422 && /分叉/.test(String(httpBranch.json?.error?.message)),
    'HTTP：端点分叉 422 / 分叉',
    `${String(httpBranch.status)} / ${String(httpBranch.json?.error?.message)}`,
  )

  const httpBadCount = await postJson('/api/native/surface/network', {
    curves: [SQUARE_CURVES[0]],
  })
  expect(httpBadCount.status === 400, 'HTTP：1 条曲线 400', String(httpBadCount.status))
  expect(
    httpBadCount.json?.error?.code === 'native-surface-invalid',
    'HTTP：400 code = native-surface-invalid',
    JSON.stringify(httpBadCount.json?.error),
  )

  const httpBadGroup = await postJson('/api/native/surface/network', {
    curves: SQUARE_CURVES,
    uCount: 4,
  })
  expect(httpBadGroup.status === 400, 'HTTP：uCount 越界 400', String(httpBadGroup.status))

  // 页面：真实选择 + 点击命令 + 文档写入 + 一条 undo。
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const uiConsoleErrors = []
  const uiPageErrors = []
  const uiDialogs = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    uiConsoleErrors.push({ text: message.text(), location: message.location() })
  })
  page.on('pageerror', (error) => uiPageErrors.push(String(error)))
  page.on('dialog', async (dialogEvent) => {
    uiDialogs.push(dialogEvent.type())
    await dialogEvent.dismiss().catch(() => {})
  })

  await page.goto(`${BASE}/`, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const objectsOf = async () => (await geoState()).document.objects
  const historyDepth = async () => (await geoState()).history.depth
  const selectMany = (ids) => page.evaluate((list) => window.__cad3dGeo.selectMany(list), ids)
  const surfaceTab = page.locator('.bio-shell-ribbon-tab').filter({ hasText: '曲面' })
  const openSurfaceTab2 = async () => {
    await surfaceTab.first().click()
    await wait(250)
  }
  const commandButton2 = (id) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`).first()
  const commandState2 = async (id) => {
    await openSurfaceTab2()
    const button = commandButton2(id)
    if ((await button.count()) === 0) return null
    return {
      disabled: (await button.getAttribute('aria-disabled')) === 'true',
      title: (await button.getAttribute('title')) ?? '',
    }
  }
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(
    async () => (await objectsOf()).length >= 10,
    'UI 同步夹具对象（4 + 3 + 3 条线）',
  )

  const enabledBin = await commandState2('cad3d.surface.network-srf')
  expect(enabledBin !== null && enabledBin.disabled === false, '有 binary：「网格曲面」命令启用', JSON.stringify(enabledBin))

  const beforeDepth = await historyDepth()
  await selectMany(fixtureIds.square)
  const selectedSquare = (await geoState()).selectedIds
  expect(
    Array.isArray(selectedSquare) && selectedSquare.length === 4,
    'UI：选中 4 条方形曲线',
    JSON.stringify(selectedSquare),
  )
  await commandButton2('cad3d.surface.network-srf').click()
  const firstPoly = await waitUntil(async () => {
    const polys = (await objectsOf()).filter((object) => object.kind === 'polysurface')
    return polys[0] ?? null
  }, '2×2 命令写入 polysurface')
  expect(Math.abs((firstPoly.area ?? 0) - 1) < 1e-9, 'UI：2×2 polysurface 面积 1', String(firstPoly.area))
  expect(firstPoly.valid === true, 'UI：2×2 polysurface valid=true')
  expect(
    Array.isArray(firstPoly.topology?.faces) && firstPoly.topology.faces.length === 1,
    'UI：polysurface 逐面拓扑 1 面',
    String(firstPoly.topology?.faces?.length),
  )
  expect(
    (await historyDepth()) === beforeDepth + 1,
    'UI：2×2 写文档 = 一条 undo',
    `${String(beforeDepth)} → ${String(await historyDepth())}`,
  )
  const toast1 = await toasts()
  expect(
    /network-2x2/.test(toast1) && /面积 1\.000 m²/.test(toast1),
    'UI：通知含 2×2 分组与面积',
    toast1,
  )

  // 3 边三角：同一命令，mode boundary-3 / 面积 0.5。
  const beforeThree = (await objectsOf()).length
  await selectMany(fixtureIds.triangle)
  await commandButton2('cad3d.surface.network-srf').click()
  const secondPoly = await waitUntil(async () => {
    const polys = (await objectsOf()).filter((object) => object.kind === 'polysurface')
    return polys.length >= 2 ? polys[1] : null
  }, '3 边命令写入第二个 polysurface')
  expect(
    Math.abs((secondPoly.area ?? 0) - 0.5) < 1e-9,
    'UI：3 边三角 polysurface 面积 0.5',
    String(secondPoly.area),
  )
  expect((await objectsOf()).length === beforeThree + 1, 'UI：3 边新增 1 个对象')

  // 不闭合：422 原文进 toast，文档零写入。
  const beforeOpenCount = (await objectsOf()).length
  await selectMany(fixtureIds.open)
  await wait(200)
  await commandButton2('cad3d.surface.network-srf').click()
  const openToast = await waitUntil(async () => {
    const text = await toasts()
    return /不闭合/.test(text) ? text : null
  }, '不闭合 toast 原文')
  expect(/不闭合/.test(openToast), 'UI：不闭合失败原文透出', openToast)
  expect(
    (await objectsOf()).length === beforeOpenCount,
    'UI：失败零写入（对象数不变）',
    `${String(beforeOpenCount)} → ${String((await objectsOf()).length)}`,
  )

  expect(uiPageErrors.length === 0, 'UI：0 pageerror', uiPageErrors.join(' / '))
  expect(uiDialogs.length === 0, 'UI：0 原生 dialog', uiDialogs.join(' / '))
  const meaningfulConsoleErrors = uiConsoleErrors.filter(
    (entry) => !/Failed to load resource/.test(entry.text),
  )
  expect(
    meaningfulConsoleErrors.length === 0,
    'UI：0 非预期 console error',
    meaningfulConsoleErrors.map((entry) => entry.text).join(' / '),
  )

  await page.screenshot({ path: '/tmp/p274-network-srf.png' })
  note('截图 /tmp/p274-network-srf.png')

  await browser.close()
  browser = null
  page = null
  await stopServer(server)
  server = null
} catch (error) {
  note(`FAIL 验收异常：${error instanceof Error ? error.message : String(error)}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) await stopServer(server).catch(() => {})
}

/* ───────────────────────── 断言辅助 ───────────────────────── */

async function assertFailure(run, label, matches, code = 'sidecar-operation-failed') {
  try {
    await run()
    expect(false, label, '未抛错')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    expect(
      error?.code === code && matches(message),
      label,
      `${String(error?.code)} / ${message}`,
    )
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note('')
note(`P274 验收：${String(passed)}/${String(checks.length)} 通过，${String(failed)} 失败`)
writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
console.log(`\n日志：${LOG_PATH}`)
// 验收脚本主动退出：Playwright/子进程的 stdio 句柄可能在 close 后仍挂在事件循环，
// 让脚本"跑完但挂着"。日志已落盘，这里按断言结果给退出码。
process.exit(failed > 0 ? 1 : 0)
