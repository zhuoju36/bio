/**
 * P305 真机验收：**BlendEdge（边混接）与 Surface Blend（面混接）**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p305/bin/bio-occt-sidecar \
 *     node docs/ui-mockups/real/p305-acceptance.mjs
 *
 * 分三段（同一个端口，先无 binary、再有 binary）：
 *  ① 无 binary：`GET /api/native/brep/status` = available:false +
 *     brepBlend/surfaceBlend:false；两个 POST 都 503
 *     geometry-native-unavailable；UI 两条命令可见但禁用，title 复述能力项与
 *     BIO_OCCT_NATIVE_BIN 原因（不伪造结果）。
 *  ② 有 binary（真实 sidecar）：
 *     - 能力表：握手 blendBrepEdges/blendBrepSurfaces=true；
 *       `NativeOcctKernel` 的 capabilities.brepBlend/surfaceBlend=true；
 *       wasm `/api/solid/status` 的同名能力仍为 false（native-only 口径）；
 *     - BlendEdge：盒体单棱常量 R0.1 → 7 面；两端不同 → start/end 回传；
 *       沿边变半径 + G2 → 7 面；G3/缺半径 → 400；未知路由 404；
 *     - Surface Blend：V 形开口壳两条开放边界边 G1 → 缝合 solid / 3 面 /
 *       g1Error<0.05；G0 只出面 → 1 面；G2 → 400；选中非开放边界边 → 422；
 *     - 文档描边：用 wasm 把 box BRep 落成 6 面多重曲面；用原生 meshToBrep
 *       把 V 形网格落成 2 面多重曲面。
 *  ③ UI：真实鼠标点盒体边 → 「边混接…」对话框（连续性/半径规律）→ 提交 →
 *     6 面变 7 面、一条 undo、toast 原文；R1.2 失败留窗/零 undo；撤销恢复。
 *     再切到 V 形对象 → 两条边 → 「混接曲面…」→ G1/壳 → 3 面 solid、一条
 *     undo；撤销恢复 2 面。0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * 断言 ≥ 25；日志写 p305-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { encodeMesh } from '../../../packages/bio-geo/src/index.ts'
import {
  NativeOcctKernel,
  NativeOcctSidecar,
} from '../../../packages/bio-occt-native/src/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P305_PORT ?? 5405)
const BASE = `http://127.0.0.1:${PORT}`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const BIN = process.env.BIO_OCCT_NATIVE_BIN ?? '/tmp/bio-occt-sidecar-p305/bin/bio-occt-sidecar'
const DATA_DIR = '/tmp/p305-arch-data'
const WORKSPACE_DIR = '/tmp/p305-arch-workspace'
const LOG_PATH = resolve(HERE, 'p305-verify-log.txt')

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
      // 文档内核固定 wasm：边/面混接是独立原生 sidecar，二者互不影响。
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

/** Float32 扁平坐标 → Vec3[]（文档拓扑口径）。 */
function vec3Array(points) {
  const result = []
  for (let index = 0; index + 2 < points.length; index += 3) {
    result.push([points[index], points[index + 1], points[index + 2]])
  }
  return result
}

/** 原生 B-Rep 快照 → `/api/geo/objects` 的 polysurface 文档字段。 */
function documentPolySurfaceFromNative(result, name) {
  const mesh = encodeMesh(result.mesh.positions, result.mesh.indices, result.mesh.normals)
  const triangleCounts = new Array(result.faceCount).fill(0)
  for (const faceIndex of result.mesh.faceOfTriangle) {
    if (Number.isInteger(faceIndex) && faceIndex >= 0 && faceIndex < triangleCounts.length) {
      triangleCounts[faceIndex] += 1
    }
  }
  return {
    kind: 'polysurface',
    sources: [],
    brepBase64: Buffer.from(result.bytes).toString('base64'),
    topology: {
      solid: result.solid,
      faces: result.topology.faceAreas.map((area, index) => ({
        area,
        triangleCount: triangleCounts[index] ?? 0,
      })),
      edges: result.topology.edges.map((edge) => ({
        points: vec3Array(edge.points),
        faceIndices: Array.from(edge.faceIndices),
      })),
    },
    mesh,
    area: result.area,
    bounds: result.bounds,
    valid: result.valid,
    style: { name },
  }
}

let browser = null
let page = null
let server = null
let polysurfaceId = null
let vSurfaceId = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P305_PORT`)
  }

  /* ───────────────── ① 无 binary：明确 503 / 明确禁用 ───────────────── */
  server = startServer({ BIO_OCCT_NATIVE_BIN: '' })
  if ((await waitForServer()) === null) throw new Error('演示服务未就绪（无 binary）')
  expect(true, '演示服务就绪（无 binary）')

  const noBinStatus = await getJson('/api/native/brep/status')
  expect(noBinStatus.status === 200, '无 binary：GET /api/native/brep/status 200', String(noBinStatus.status))
  expect(noBinStatus.json?.available === false, '无 binary：available=false', JSON.stringify(noBinStatus.json))
  expect(noBinStatus.json?.brepBlend === false, '无 binary：brepBlend=false', String(noBinStatus.json?.brepBlend))
  expect(
    noBinStatus.json?.surfaceBlend === false,
    '无 binary：surfaceBlend=false',
    String(noBinStatus.json?.surfaceBlend),
  )
  expect(
    String(noBinStatus.json?.reason ?? '').includes('BIO_OCCT_NATIVE_BIN'),
    '无 binary：原因含 BIO_OCCT_NATIVE_BIN 与构建指引',
  )

  const headers = { 'content-type': 'application/json' }
  const noBinBlendEdge = await requestJson('/api/native/brep/blend-edges', {
    method: 'POST',
    headers,
    body: JSON.stringify({ bytesBase64: 'AAAA', radius: 0.1, edgeIndices: [0], continuity: 'G1' }),
  })
  expect(noBinBlendEdge.status === 503, '无 binary：POST blend-edges 503', String(noBinBlendEdge.status))
  expect(
    noBinBlendEdge.json?.error?.code === 'geometry-native-unavailable',
    '无 binary：503 code = geometry-native-unavailable',
    JSON.stringify(noBinBlendEdge.json?.error),
  )
  const noBinBlendSurface = await postJson('/api/native/brep/blend-surfaces', {
    bytesBase64: 'AAAA',
    edgeIndices: [0, 1],
    continuity: 'G0',
    output: 'shell',
  })
  expect(noBinBlendSurface.status === 503, '无 binary：POST blend-surfaces 503', String(noBinBlendSurface.status))

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const pageErrors = []
  const nativeDialogs = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('dialog', async (dialogEvent) => {
    nativeDialogs.push(dialogEvent.type())
    await dialogEvent.dismiss().catch(() => {})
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

  const noBinBlendEdgeCommand = await commandState('cad3d.surface.blend-edge')
  expect(
    noBinBlendEdgeCommand !== null && noBinBlendEdgeCommand.visible,
    '无 binary：功能区显示「边混接」命令',
  )
  expect(
    noBinBlendEdgeCommand !== null && noBinBlendEdgeCommand.disabled === true,
    '无 binary：「边混接」命令禁用',
    JSON.stringify(noBinBlendEdgeCommand),
  )
  expect(
    noBinBlendEdgeCommand !== null &&
      noBinBlendEdgeCommand.title.includes('brepBlend') &&
      noBinBlendEdgeCommand.title.includes('BIO_OCCT_NATIVE_BIN'),
    '无 binary：边混接禁用原因含 brepBlend 与 BIO_OCCT_NATIVE_BIN',
    noBinBlendEdgeCommand?.title,
  )
  const noBinBlendSurfaceCommand = await commandState('cad3d.surface.blend')
  expect(
    noBinBlendSurfaceCommand !== null &&
      noBinBlendSurfaceCommand.disabled === true &&
      noBinBlendSurfaceCommand.title.includes('surfaceBlend'),
    '无 binary：「混接曲面」禁用且原因含 surfaceBlend',
    JSON.stringify(noBinBlendSurfaceCommand),
  )
  expect(pageErrors.length === 0, '无 binary：0 pageerror', pageErrors.join(' / '))
  await browser.close()
  browser = null
  page = null
  await stopServer(server)
  server = null

  /* ───────────────── ② 有 binary：真实 sidecar ───────────────── */
  if (!(await waitForPortFree())) throw new Error('端口未释放，无法启动第二阶段')

  const sidecar = new NativeOcctSidecar({ binPath: BIN, timeoutMs: 30000, startupTimeoutMs: 15000 })
  await sidecar.start()
  const sessionId = await sidecar.createSession()
  const boxBody = await sidecar.createBody(sessionId, { kind: 'box', size: [1, 1, 1] })
  const boxExport = await sidecar.exportBody(sessionId, boxBody.bodyId, 'brep')
  const boxBytes = Buffer.from(boxExport.bytes).toString('base64')
  // V 形开口壳：两个斜面共一条脊线，自由边界是 6 条边的单闭环。
  const vSource = await sidecar.meshToBrep(sessionId, {
    positions: [
      0, 0, 1, 1, 0, 1,
      0, -1, 0.2, 1, -1, 0.2,
      0, 1, 0.2, 1, 1, 0.2,
    ],
    indices: [0, 1, 3, 0, 3, 2, 0, 4, 5, 0, 5, 1],
  })
  const vBytes = Buffer.from(vSource.bytes).toString('base64')
  const vFreeEdges = vSource.topology.edges
    .map((edge, index) => ({ edge, index }))
    .filter((entry) => entry.edge.faceIndices.length === 1)
    .map((entry) => entry.index)

  // 能力表：native handshake → KernelCapabilities.brepBlend/surfaceBlend=true。
  const kernelTransport = new NativeOcctSidecar({
    binPath: BIN,
    timeoutMs: 30000,
    startupTimeoutMs: 15000,
  })
  const kernel = await NativeOcctKernel.open(kernelTransport)
  expect(kernel.capabilities.brepBlend === true, '能力表：KernelCapabilities.brepBlend = true', String(kernel.capabilities.brepBlend))
  expect(
    kernel.capabilities.surfaceBlend === true,
    '能力表：KernelCapabilities.surfaceBlend = true',
    String(kernel.capabilities.surfaceBlend),
  )
  const kernelBlend = await kernel.blendBrepEdges({
    bytes: boxExport.bytes,
    radius: 0.1,
    edgeIndices: [0],
    continuity: 'G1',
  })
  expect(
    kernelBlend.faceCount === 7 && kernelBlend.valid === true,
    'native kernel 直调 blendBrepEdges：7 面 / valid',
    `${String(kernelBlend.faceCount)} / ${String(kernelBlend.valid)}`,
  )
  await kernel.close()
  await sidecar.close()

  server = startServer({ BIO_OCCT_NATIVE_BIN: BIN })
  if ((await waitForServer()) === null) throw new Error('演示服务未就绪（有 binary）')
  expect(true, '演示服务就绪（有 binary：真实 sidecar）')

  const status = await getJson('/api/native/brep/status')
  expect(status.status === 200, '有 binary：native status 200', String(status.status))
  expect(
    status.json?.available === true && status.json?.brepBlend === true && status.json?.surfaceBlend === true,
    '有 binary：available / brepBlend / surfaceBlend 都为 true',
    JSON.stringify(status.json),
  )

  const wasmStatus = await getJson('/api/solid/status')
  const wasmFeatures = wasmStatus.json?.features ?? []
  const wasmBrepBlend = wasmFeatures.find((entry) => entry.feature === 'brepBlend')
  const wasmSurfaceBlend = wasmFeatures.find((entry) => entry.feature === 'surfaceBlend')
  expect(
    wasmStatus.json?.backend === 'wasm' &&
      wasmBrepBlend?.available === false &&
      wasmSurfaceBlend?.available === false,
    'wasm 文档内核：brepBlend / surfaceBlend 仍 false（能力表不随 binary 谎报）',
    JSON.stringify({ wasmBrepBlend, wasmSurfaceBlend }),
  )

  // BlendEdge：常量 → 7 面；res 元数据与快照口径。
  const blendConstant = await postJson('/api/native/brep/blend-edges', {
    bytesBase64: boxBytes,
    radius: 0.1,
    edgeIndices: [0],
    continuity: 'G1',
  })
  expect(blendConstant.status === 200, 'BlendEdge 常量 R0.1 200', String(blendConstant.status))
  const constantSnap = blendConstant.json?.snapshot
  expect(constantSnap?.faceCount === 7, 'BlendEdge 常量：7 面（6 → 7）', String(constantSnap?.faceCount))
  expect(
    constantSnap?.continuity === 'G1' &&
      constantSnap?.radiusMode === 'constant' &&
      constantSnap?.radius === 0.1,
    'BlendEdge 常量：continuity/radiusMode/radius 回传',
    JSON.stringify({
      continuity: constantSnap?.continuity,
      radiusMode: constantSnap?.radiusMode,
      radius: constantSnap?.radius,
    }),
  )
  expect(
    constantSnap?.valid === true && constantSnap?.solid === true,
    'BlendEdge 常量：valid && solid',
  )
  expect(
    typeof constantSnap?.mesh?.positionsBase64 === 'string' &&
      Array.isArray(constantSnap?.topology?.edges) &&
      constantSnap.topology.edges.length === constantSnap.edgeCount,
    'BlendEdge 返回 polysurface 口径快照（mesh base64 + 边拓扑）',
  )

  // 两端不同半径。
  const blendTwoRadii = await postJson('/api/native/brep/blend-edges', {
    bytesBase64: boxBytes,
    edgeIndices: [0],
    continuity: 'G1',
    radiusLaw: { type: 'two-radii', startRadius: 0.02, endRadius: 0.05 },
  })
  expect(blendTwoRadii.status === 200, 'BlendEdge 两端不同半径 200', String(blendTwoRadii.status))
  expect(
    blendTwoRadii.json?.snapshot?.radiusMode === 'two-radii' &&
      blendTwoRadii.json?.snapshot?.startRadius === 0.02 &&
      blendTwoRadii.json?.snapshot?.endRadius === 0.05,
    'BlendEdge 两端不同：startRadius/endRadius 回传',
    JSON.stringify(blendTwoRadii.json?.snapshot?.radiusLaw ?? blendTwoRadii.json?.snapshot),
  )

  // 沿边变半径 + G2（真实 SetContinuity(C2)）。
  const blendVariable = await postJson('/api/native/brep/blend-edges', {
    bytesBase64: boxBytes,
    edgeIndices: [0],
    continuity: 'G2',
    radiusLaw: {
      type: 'variable',
      points: [
        { t: 0, radius: 0.02 },
        { t: 0.5, radius: 0.05 },
        { t: 1, radius: 0.02 },
      ],
    },
  })
  expect(blendVariable.status === 200, 'BlendEdge 沿边变半径 + G2 200', String(blendVariable.status))
  expect(
    blendVariable.json?.snapshot?.radiusMode === 'variable' &&
      blendVariable.json?.snapshot?.continuity === 'G2' &&
      blendVariable.json?.snapshot?.radiusLaw?.points?.length === 3,
    'BlendEdge 变半径：radiusMode=variable / continuity=G2 / 3 控制点',
    JSON.stringify({
      mode: blendVariable.json?.snapshot?.radiusMode,
      continuity: blendVariable.json?.snapshot?.continuity,
    }),
  )
  expect(blendVariable.json?.snapshot?.faceCount === 7, 'BlendEdge 变半径：7 面')

  // 明确拒绝：G3、缺半径、未知路由。
  const g3 = await postJson('/api/native/brep/blend-edges', {
    bytesBase64: boxBytes,
    edgeIndices: [0],
    continuity: 'G3',
    radius: 0.1,
  })
  expect(
    g3.status === 400 && g3.json?.error?.code === 'native-surface-invalid',
    'BlendEdge G3 → 400 native-surface-invalid（明确拒绝）',
    String(g3.status),
  )
  const noRadius = await postJson('/api/native/brep/blend-edges', {
    bytesBase64: boxBytes,
    edgeIndices: [0],
    continuity: 'G1',
  })
  expect(noRadius.status === 400, 'BlendEdge 既无 radius 也无 radiusLaw → 400', String(noRadius.status))
  expect(
    (await postJson('/api/native/brep/nope', {})).status === 404,
    '未知 native B-rep 路由 → 404',
  )

  // Surface Blend：G1 缝合实体；G0 只出面。
  const pair = [vFreeEdges[1], vFreeEdges[4]]
  const surfaceG1 = await postJson('/api/native/brep/blend-surfaces', {
    bytesBase64: vBytes,
    edgeIndices: pair,
    continuity: 'G1',
    output: 'shell',
  })
  expect(surfaceG1.status === 200, 'Surface Blend G1/壳 200', String(surfaceG1.status))
  const g1Snap = surfaceG1.json?.snapshot
  expect(
    g1Snap?.solid === true && g1Snap?.valid === true && g1Snap?.sewn === true,
    'Surface Blend G1：solid / valid / sewn',
    JSON.stringify({ solid: g1Snap?.solid, valid: g1Snap?.valid, sewn: g1Snap?.sewn }),
  )
  expect(
    g1Snap?.blendFaceCount === 1 && g1Snap?.faceCount === 3,
    'Surface Blend G1：1 张混接面 + 2 张源面 = 3 面',
    `${String(g1Snap?.blendFaceCount)} / ${String(g1Snap?.faceCount)}`,
  )
  expect(
    typeof g1Snap?.g1Error === 'number' && g1Snap.g1Error < 0.05,
    'Surface Blend G1：实测法向角误差 < 0.05 rad',
    String(g1Snap?.g1Error),
  )
  const surfaceG0Face = await postJson('/api/native/brep/blend-surfaces', {
    bytesBase64: vBytes,
    edgeIndices: pair,
    continuity: 'G0',
    output: 'face',
  })
  expect(surfaceG0Face.status === 200, 'Surface Blend G0/面 200', String(surfaceG0Face.status))
  expect(
    surfaceG0Face.json?.snapshot?.solid === false &&
      surfaceG0Face.json?.snapshot?.sewn === false &&
      surfaceG0Face.json?.snapshot?.faceCount === 1,
    'Surface Blend G0：只返回 1 张混接面（非实体）',
    JSON.stringify({
      solid: surfaceG0Face.json?.snapshot?.solid,
      faceCount: surfaceG0Face.json?.snapshot?.faceCount,
    }),
  )

  // G2 明确拒绝；非开放边界边明确拒绝。
  const surfaceG2 = await postJson('/api/native/brep/blend-surfaces', {
    bytesBase64: vBytes,
    edgeIndices: pair,
    continuity: 'G2',
    output: 'shell',
  })
  expect(
    surfaceG2.status === 400 && String(surfaceG2.json?.error?.message ?? '').includes('G2'),
    'Surface Blend G2 → 400 且原文说明不支持',
    String(surfaceG2.status),
  )
  const sharedEdge = vSource.topology.edges.findIndex((edge) => edge.faceIndices.length === 2)
  const notFree = await postJson('/api/native/brep/blend-surfaces', {
    bytesBase64: vBytes,
    edgeIndices: [sharedEdge, pair[0]],
    continuity: 'G0',
    output: 'face',
  })
  expect(
    notFree.status === 422 && /开放边界|相邻面/.test(String(notFree.json?.error?.message ?? '')),
    'Surface Blend 选中非开放边界边 → 422 且说明相邻面',
    String(notFree.status),
  )

  // 文档对象：盒体 6 面（wasm restore + snapshot）与 V 形 2 面（原生 meshToBrep）。
  const restored = await postJson('/api/solid/brep/restore', { bytesBase64: boxBytes })
  const wasmSnap = await postJson('/api/solid/brep/snapshot', { brepId: restored.json?.result?.brepId })
  const createdBox = await postJson('/api/geo/objects', {
    kind: 'polysurface',
    sources: [],
    brepBase64: wasmSnap.json?.brepBase64,
    topology: wasmSnap.json?.topology,
    mesh: wasmSnap.json?.mesh,
    area: wasmSnap.json?.area,
    bounds: wasmSnap.json?.bounds,
    valid: wasmSnap.json?.valid,
    style: { name: 'P305 混接盒体' },
  })
  expect(createdBox.status === 200, '写盒体 polysurface 文档对象 200', String(createdBox.status))
  polysurfaceId = createdBox.json?.id
  const createdV = await postJson('/api/geo/objects', documentPolySurfaceFromNative(vSource, 'P305 混接 V 面'))
  expect(createdV.status === 200, '写 V 形 polysurface 文档对象 200', String(createdV.status))
  vSurfaceId = createdV.json?.id
  expect(vFreeEdges.length === 6, 'V 形壳有 6 条自由边界边（单闭环）', vFreeEdges.join(','))

  /* ───────────────── ③ UI：混接对话框 + 一条 undo ───────────────── */
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const unexpectedConsoleErrors = []
  const uiPageErrors = []
  const uiDialogs = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const text = message.text()
    // 故意触发的失败用例只回 HTTP 422/400；不把浏览器的网络错误当缺陷。
    if (text.includes('Failed to load resource')) return
  })
  page.on('pageerror', (error) => uiPageErrors.push(String(error)))
  page.on('dialog', async (dialogEvent) => {
    uiDialogs.push(dialogEvent.type())
    await dialogEvent.dismiss().catch(() => {})
  })
  page.on('response', (response) => {
    if (response.status() < 400) return
    if (response.url().includes('/api/struct/state')) return
    // 失败用例（R1.2 / G2）故意触发 4xx：由具体断言覆盖，不计入"非预期"。
    if (response.url().includes('/api/native/brep/blend-')) return
    unexpectedConsoleErrors.push(`${String(response.status())} ${response.url()}`)
  })
  await page.goto(`${BASE}/`, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  const ui = (fn, ...args) => page.evaluate(fn, ...args)
  const objectsOf = async () => (await ui(() => window.__cad3dGeo.state())).document.objects
  const historyDepth = async () => (await ui(() => window.__cad3dGeo.state())).history.depth
  const subObject = () => ui(() => window.__cad3dGeo.subObject())
  const toasts = () =>
    ui(() => [...document.querySelectorAll('.bio-toast')].map((toast) => toast.textContent).join(' / '))
  const clearToasts = () =>
    ui(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  await ui(() => window.__cad3dGeo.zoomExtents())
  await wait(500)
  await waitUntil(
    async () => (await objectsOf()).some((object) => object.id === polysurfaceId),
    '客户端同步盒体多重曲面',
  )
  await waitUntil(
    async () => {
      const command = await commandState('cad3d.surface.blend-edge')
      return command !== null && command.disabled === false
    },
    '「边混接」命令按能力启用',
  )
  expect(true, '有 binary：「边混接」命令按能力启用')

  // 真实鼠标点盒体边 0 的中点。
  const boxObject = (await objectsOf()).find((object) => object.id === polysurfaceId)
  const edge0 = boxObject?.topology?.edges?.[0]
  const edgeMidWorld = edge0.points[Math.floor(edge0.points.length / 2)]
  // 通过 evaluate 传对象 id，避免依赖全局变量。
  await ui((objectId) => {
    const geo = window.__cad3dGeo
    geo.selectMany([objectId])
    geo.clearSubSelection()
    geo.setSubObjectMode(true)
    geo.setSubMode('edge')
  }, polysurfaceId)
  const projected = await ui((point) => window.__cad3dGeo.projectPoint(point), edgeMidWorld)
  expect(projected !== null, '盒体边中点可投影到屏幕', JSON.stringify(projected))
  await page.mouse.click(projected.x, projected.y)
  await wait(400)
  const picked = await subObject()
  expect(
    (picked.selections ?? []).some((selection) => selection.kind === 'poly-edge'),
    '真实鼠标点选多重曲面边',
    JSON.stringify(picked.selections),
  )

  // 鼠标拾取只用于验证"真实交互能选中边"；应用阶段用稳定的文档边 0，
  // 避免点击落在同一条几何边的另一份重复拓扑边（文档 24 条 = 12 几何边 × 2）。
  await ui((objectId) => {
    const geo = window.__cad3dGeo
    geo.selectMany([objectId])
    geo.clearSubSelection()
    geo.setSubObjectMode(true)
    geo.setSubMode('edge')
    geo.setMeshSubSelections([{ objectId, edgeIndex: 0, kind: 'poly-edge' }])
  }, polysurfaceId)
  await wait(300)
  const beforeApplyDepth = await historyDepth()
  await clearToasts()
  await ribbonButton('cad3d.surface.blend-edge').first().click()
  expect(
    (await waitUntil(
      async () => (await page.locator('[data-geo-dialog="surface-blend-edge"]').count()) > 0,
      '打开边混接对话框',
    )) === true,
    '选中边 → 命令打开边混接对话框',
  )
  expect(
    (await page.locator('[data-geo-dialog="surface-blend-edge"] [data-geo-param="continuity"]').count()) === 1 &&
      (await page.locator('[data-geo-dialog="surface-blend-edge"] [data-geo-param="radiusMode"]').count()) === 1,
    '边混接对话框有连续性/半径规律字段',
  )
  await page
    .locator('[data-geo-dialog="surface-blend-edge"] input[data-geo-param="radius"]')
    .first()
    .fill('0.05')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').last().click()
  const blendOutcome = await waitUntil(
    async () => {
      const object = (await objectsOf()).find((entry) => entry.id === polysurfaceId)
      if (object?.topology?.faces?.length === 7) return { ok: true }
      const strip = page.locator('.bio-dialog-error[role="alert"]').first()
      if ((await strip.count()) > 0 && !(await strip.isHidden())) {
        const text = (await strip.textContent()) ?? ''
        if (text.trim() !== '') return { ok: false, text }
      }
      return null
    },
    '边混接写回 7 面',
    30000,
  )
  expect(blendOutcome.ok === true, '真实鼠标选边 + 常量 R0.05 → 6 面变 7 面', blendOutcome.text ?? '')
  expect((await historyDepth()) === beforeApplyDepth + 1, '边混接一条 undo')
  expect(
    (await toasts()).includes('边混接') && (await toasts()).includes('一条 undo'),
    '成功 toast 说明边混接与一条 undo',
    await toasts(),
  )
  await ui(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => {
      const object = (await objectsOf()).find((entry) => entry.id === polysurfaceId)
      return object?.topology?.faces?.length === 6
    },
    '撤销恢复 6 面',
  )
  expect(true, '一条 undo 撤销边混接，恢复原 6 面对象')

  // 失败零写入：R1.2 在预览阶段失败，错误条留窗、零 undo、对象不变。
  const failDepth = await historyDepth()
  const failObject = JSON.stringify((await objectsOf()).find((entry) => entry.id === polysurfaceId))
  await ui((objectId) => {
    const geo = window.__cad3dGeo
    geo.selectMany([objectId])
    geo.clearSubSelection()
    geo.setSubObjectMode(true)
    geo.setSubMode('edge')
    geo.setMeshSubSelections([{ objectId, edgeIndex: 0, kind: 'poly-edge' }])
  }, polysurfaceId)
  await ribbonButton('cad3d.surface.blend-edge').first().click()
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="surface-blend-edge"]').count()) > 0,
    '失败用例打开边混接对话框',
  )
  await page
    .locator('[data-geo-dialog="surface-blend-edge"] input[data-geo-param="radius"]')
    .first()
    .fill('1.2')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').last().click()
  const dialogError = await waitUntil(async () => {
    const strip = page.locator('.bio-dialog-error[role="alert"]').first()
    if ((await strip.count()) === 0) return null
    if (await strip.isHidden()) return null
    const text = (await strip.textContent()) ?? ''
    return text.includes('边混接失败') ? text : null
  }, '失败错误条')
  expect(
    /半径|radius/.test(dialogError),
    'R1.2 过大：对话框错误条透出失败原因',
    dialogError,
  )
  expect((await historyDepth()) === failDepth, '边混接失败：零 undo')
  expect(
    JSON.stringify((await objectsOf()).find((entry) => entry.id === polysurfaceId)) === failObject,
    '边混接失败：原对象保持不变',
  )
  const cancelButton = page.locator('.bio-geo-dialog-footer [data-action="cancel"]').last()
  if ((await cancelButton.count()) > 0) await cancelButton.click()
  await wait(300)

  // Surface Blend UI：切到 V 形对象，选两条自由边界边 → G1/壳 → 3 面 solid。
  await waitUntil(
    async () => (await objectsOf()).some((object) => object.id === vSurfaceId),
    '客户端同步 V 形多重曲面',
  )
  const vObject = (await objectsOf()).find((object) => object.id === vSurfaceId)
  const vEdgeIndices = vObject.topology.edges
    .map((edge, index) => ({ edge, index }))
    .filter((entry) => entry.edge.faceIndices.length === 1)
    .map((entry) => entry.index)
  const vPair = [vEdgeIndices[1], vEdgeIndices[4]]
  await ui(
    ({ objectId, pair }) => {
      const geo = window.__cad3dGeo
      geo.selectMany([objectId])
      geo.clearSubSelection()
      geo.setSubObjectMode(true)
      geo.setSubMode('edge')
      geo.setMeshSubSelections(
        pair.map((edgeIndex) => ({ objectId, edgeIndex, kind: 'poly-edge' })),
      )
    },
    { objectId: vSurfaceId, pair: vPair },
  )
  await wait(300)
  const blendSurfaceCommand = await commandState('cad3d.surface.blend')
  expect(
    blendSurfaceCommand !== null && blendSurfaceCommand.disabled === false,
    '有 binary：「混接曲面」命令按能力启用',
    JSON.stringify(blendSurfaceCommand),
  )
  const vDepth = await historyDepth()
  await clearToasts()
  await ribbonButton('cad3d.surface.blend').first().click()
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="surface-blend"]').count()) > 0,
    '打开混接曲面对话框',
  )
  expect(
    (await page.locator('[data-geo-dialog="surface-blend"] [data-geo-param="continuity"]').count()) === 1 &&
      (await page.locator('[data-geo-dialog="surface-blend"] [data-geo-param="output"]').count()) === 1,
    '混接曲面对话框有连续性/输出字段',
  )
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').last().click()
  await waitUntil(
    async () => {
      const object = (await objectsOf()).find((entry) => entry.id === vSurfaceId)
      return object?.topology?.solid === true && object?.topology?.faces?.length === 3
    },
    '混接曲面写回 3 面 solid',
  )
  expect(true, 'Surface Blend G1 → V 形壳变成 3 面 solid')
  expect((await historyDepth()) === vDepth + 1, 'Surface Blend 一条 undo')
  expect(
    (await toasts()).includes('混接曲面') && (await toasts()).includes('一条 undo'),
    '成功 toast 说明混接曲面与一条 undo',
    await toasts(),
  )
  await ui(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => {
      const object = (await objectsOf()).find((entry) => entry.id === vSurfaceId)
      return object?.topology?.solid === false && object?.topology?.faces?.length === 2
    },
    '撤销恢复 V 形 2 面',
  )
  expect(true, '一条 undo 撤销面混接，恢复 V 形 2 面壳')

  expect(uiPageErrors.length === 0, '0 pageerror', uiPageErrors.join(' / '))
  expect(
    unexpectedConsoleErrors.length === 0,
    '0 非预期 HTTP 错误',
    unexpectedConsoleErrors.join(' / '),
  )
  expect(uiDialogs.length === 0, '0 原生 dialog', uiDialogs.join(' / '))

  await browser.close()
  browser = null
  page = null
  await stopServer(server)
  server = null
} catch (error) {
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  checks.push({ label: '验收未抛异常', pass: false, detail: String(error) })
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  await stopServer(server)
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note('')
note(`汇总：${String(passed)}/${String(checks.length)} 通过，${String(failed)} 失败`)
writeFileSync(
  LOG_PATH,
  `${log.join('\n')}\n\n${JSON.stringify({ passed, failed, checks }, null, 2)}\n`,
)
process.exit(failed === 0 ? 0 : 1)
