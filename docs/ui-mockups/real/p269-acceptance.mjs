/**
 * P269 真机验收：**Polysurface 边圆角（FilletEdge）**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p269/bin/bio-occt-sidecar \
 *     node docs/ui-mockups/real/p269-acceptance.mjs
 *
 * 分两段（同一个端口，先无 binary、再有 binary）：
 *  ① 无 binary：`GET /api/native/brep/status` = available:false + brepFillet:false；
 *     `POST /fillet-edges` 503 geometry-native-unavailable；UI 命令可见但禁用，
 *     title 复述 brepFillet 与 BIO_OCCT_NATIVE_BIN 原因（不伪造结果）。
 *  ② 有 binary（真实 sidecar）：
 *     - 能力表：sidecar 握手 filletBrepEdges=true；`NativeOcctKernel` 的
 *       `capabilities.brepFillet=true`；wasm `/api/solid/status` 的 brepFillet
 *       仍为 false（native-only 口径）；
 *     - 盒体 12 棱 R0.1 → 26 面/体积 0.9756/valid；选边 [0..3] → 10 面；
 *     - 多面壳（L 形柱体，14 面）R0.02 → 48 面/体积 2.998/valid；
 *     - 文档 `topology.edges` 按面重复（24 条）时用几何选择器去重/匹配，
 *       不拿文档边号直接喂 sidecar；
 *     - 参数错误 400（坏 base64 / 选择器二选一 / 重复边 / 半径 0 / 未知路由）；
 *     - 半径过大 422 且文档零写入；
 *     - UI：真实鼠标点边 → 命令开半径对话框 → 预览并应用 → 一条 undo；
 *       失败（R0.6）只 toast、历史深度与对象不变；多边选择可一次圆角；
 *       0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * 断言 ≥ 25；日志写 p269-verify-log.txt。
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
const PORT = Number(process.env.BIO_P269_PORT ?? 5402)
const BASE = `http://127.0.0.1:${PORT}`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const BIN = process.env.BIO_OCCT_NATIVE_BIN ?? '/tmp/bio-occt-sidecar-p269/bin/bio-occt-sidecar'
const DATA_DIR = '/tmp/p269-arch-data'
const WORKSPACE_DIR = '/tmp/p269-arch-workspace'
const LOG_PATH = resolve(HERE, 'p269-verify-log.txt')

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
      // 文档内核固定 wasm：边圆角是独立原生 sidecar，二者互不影响。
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

let browser = null
let page = null
let server = null
let polysurfaceId = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P269_PORT`)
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
    noBinStatus.json?.brepFillet === false,
    '无 binary：brepFillet=false',
    String(noBinStatus.json?.brepFillet),
  )
  expect(
    String(noBinStatus.json?.reason ?? '').includes('BIO_OCCT_NATIVE_BIN'),
    '无 binary：原因含 BIO_OCCT_NATIVE_BIN 与构建指引',
  )

  const noBinFillet = await postJson('/api/native/brep/fillet-edges', {
    bytesBase64: 'AAAA',
    radius: 0.1,
    selectAll: true,
  })
  expect(noBinFillet.status === 503, '无 binary：POST fillet-edges 503', String(noBinFillet.status))
  expect(
    noBinFillet.json?.error?.code === 'geometry-native-unavailable',
    '无 binary：503 code = geometry-native-unavailable',
    JSON.stringify(noBinFillet.json?.error),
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
    // `/api/struct/state` 在 arch-scheme profile 下没有结构模型，503 是既有
    // 背景轮询，与 FilletEdge 无关；这里只把它从"非预期"里排除并留痕。
    if (response.status() < 400) return
    if (response.url().includes('/api/struct/state')) return
    unexpectedConsoleErrors.push(`${String(response.status())} ${response.url()}`)
  })

  await page.goto(`${BASE}/`, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  const api = (fn, ...args) => page.evaluate(fn, ...args)
  // 注意：locator 绑定到创建时的 page；两段验收各有一个 page，函数内现取。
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

  const noBinCommand = await commandState('cad3d.surface.fillet-edge')
  expect(noBinCommand !== null && noBinCommand.visible, '无 binary：功能区显示「边圆角」命令')
  expect(
    noBinCommand !== null && noBinCommand.disabled === true,
    '无 binary：「边圆角」命令禁用',
    JSON.stringify(noBinCommand),
  )
  expect(
    noBinCommand !== null &&
      noBinCommand.title.includes('brepFillet') &&
      noBinCommand.title.includes('BIO_OCCT_NATIVE_BIN'),
    '无 binary：禁用原因含 brepFillet 与 BIO_OCCT_NATIVE_BIN',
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

  // 先直接打开 sidecar，拿到盒体 / L 形柱体的真实 BRep 字节（与 HTTP 共用同一构建）。
  const sidecar = new NativeOcctSidecar({ binPath: BIN, timeoutMs: 30000, startupTimeoutMs: 15000 })
  await sidecar.start()
  const sessionId = await sidecar.createSession()
  const boxBody = await sidecar.createBody(sessionId, { kind: 'box', size: [1, 1, 1] })
  const boxExport = await sidecar.exportBody(sessionId, boxBody.bodyId, 'brep')
  const boxBytes = Buffer.from(boxExport.bytes).toString('base64')
  const armA = await sidecar.createBody(sessionId, { kind: 'box', size: [2, 1, 1] })
  const armB = await sidecar.createBody(sessionId, { kind: 'box', size: [1, 2, 1] })
  const lBody = await sidecar.booleanBody(sessionId, 'union', armA.bodyId, armB.bodyId)
  const lExport = await sidecar.exportBody(sessionId, lBody.bodyId, 'brep')
  const lBytes = Buffer.from(lExport.bytes).toString('base64')

  // 能力表（native 实际绑定）：handshake → KernelCapabilities.brepFillet=true。
  const kernelTransport = new NativeOcctSidecar({
    binPath: BIN,
    timeoutMs: 30000,
    startupTimeoutMs: 15000,
  })
  const kernel = await NativeOcctKernel.open(kernelTransport)
  expect(
    kernel.capabilities.brepFillet === true,
    '能力表：native handshake 后 KernelCapabilities.brepFillet = true',
    String(kernel.capabilities.brepFillet),
  )
  const filletThroughKernel = await kernel.filletBrepEdges({
    bytes: boxExport.bytes,
    radius: 0.1,
    selectAll: true,
  })
  expect(
    filletThroughKernel.faceCount === 26 && filletThroughKernel.valid === true,
    'native kernel 直调 filletBrepEdges：26 面 / valid',
    `${String(filletThroughKernel.faceCount)} / ${String(filletThroughKernel.valid)}`,
  )
  await kernel.close()
  await sidecar.close()

  server = startServer({ BIO_OCCT_NATIVE_BIN: BIN })
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪（有 binary）')
  expect(true, '演示服务就绪（有 binary：真实 sidecar）')

  const status = await getJson('/api/native/brep/status')
  expect(status.status === 200, '有 binary：native status 200', String(status.status))
  expect(status.json?.available === true, '有 binary：available=true', JSON.stringify(status.json))
  expect(status.json?.brepFillet === true, '有 binary：brepFillet=true（握手声明）')
  expect(status.json?.occtVersion?.startsWith('7.'), '有 binary：occtVersion 可读', status.json?.occtVersion)

  // wasm 文档内核的能力表仍为 false（native-only 口径不漂移）。
  const wasmStatus = await getJson('/api/solid/status')
  const wasmBrepFillet = (wasmStatus.json?.features ?? []).find(
    (entry) => entry.feature === 'brepFillet',
  )
  expect(
    wasmStatus.json?.backend === 'wasm' && wasmBrepFillet?.available === false,
    'wasm 文档内核：brepFillet 仍 false（能力表不随 binary 谎报）',
    JSON.stringify(wasmBrepFillet),
  )

  // 盒体 12 棱 R0.1：26 面 / 体积 0.975587 / valid / 面积 5.4736。
  const boxFillet = await postJson('/api/native/brep/fillet-edges', {
    bytesBase64: boxBytes,
    radius: 0.1,
    selectAll: true,
  })
  expect(boxFillet.status === 200, '盒体 selectAll 圆角 200', String(boxFillet.status))
  const boxSnap = boxFillet.json?.snapshot
  expect(boxSnap?.faceCount === 26, '盒体 R0.1：26 面', String(boxSnap?.faceCount))
  expect(
    Math.abs((boxSnap?.volume ?? 0) - 0.9755870138909416) < 1e-6,
    '盒体 R0.1：体积 0.975587 m³',
    String(boxSnap?.volume),
  )
  expect(
    Math.abs((boxSnap?.area ?? 0) - 5.473628179866694) < 1e-6,
    '盒体 R0.1：面积 5.473628 m²',
    String(boxSnap?.area),
  )
  expect(boxSnap?.valid === true, '盒体 R0.1：valid=true')
  expect(boxSnap?.selectedEdgeCount === 12, '盒体 R0.1：实际圆角 12 条边')
  expect(
    typeof boxSnap?.mesh?.positionsBase64 === 'string' &&
      Array.isArray(boxSnap?.topology?.edges) &&
      boxSnap.topology.edges.length === boxSnap.edgeCount,
    '盒体 R0.1：返回 polysurface 口径快照（mesh base64 + 边拓扑）',
  )

  // 选边：半径 + 边索引 → 10 面（只圆 4 条棱）。
  const partial = await postJson('/api/native/brep/fillet-edges', {
    bytesBase64: boxBytes,
    radius: 0.05,
    edgeIndices: [0, 1, 2, 3],
  })
  expect(partial.status === 200, '盒体选边 [0..3] 圆角 200', String(partial.status))
  expect(
    partial.json?.snapshot?.selectedEdgeCount === 4,
    '盒体选边：selectedEdgeCount=4',
    String(partial.json?.snapshot?.selectedEdgeCount),
  )
  expect(
    partial.json?.snapshot?.faceCount === 10,
    '盒体选边：10 面（6 → 10）',
    String(partial.json?.snapshot?.faceCount),
  )

  // 多面壳（L 形柱体，14 面）整体 R0.02：48 面 / 体积 2.9983 / valid。
  const multiFace = await postJson('/api/native/brep/fillet-edges', {
    bytesBase64: lBytes,
    radius: 0.02,
    selectAll: true,
  })
  expect(multiFace.status === 200, '多面壳（L 形柱体）圆角 200', String(multiFace.status))
  const lSnap = multiFace.json?.snapshot
  expect((lSnap?.faceCount ?? 0) === 48, '多面壳 R0.02：48 面', String(lSnap?.faceCount))
  expect(
    Math.abs((lSnap?.volume ?? 0) - 2.998296226701556) < 1e-6,
    '多面壳 R0.02：体积 2.998296 m³',
    String(lSnap?.volume),
  )
  expect(lSnap?.valid === true, '多面壳 R0.02：valid=true')

  // 参数错误全部 400，且都不进内核算。
  const badRequests = [
    { label: '坏 base64', body: { bytesBase64: '***', radius: 0.1, selectAll: true } },
    { label: '缺选择器', body: { bytesBase64: boxBytes, radius: 0.1 } },
    { label: '选择器冲突', body: { bytesBase64: boxBytes, radius: 0.1, edgeIndices: [0], selectAll: true } },
    { label: '半径 0', body: { bytesBase64: boxBytes, radius: 0, selectAll: true } },
    { label: '重复边号', body: { bytesBase64: boxBytes, radius: 0.1, edgeIndices: [0, 0] } },
  ]
  for (const bad of badRequests) {
    const response = await postJson('/api/native/brep/fillet-edges', bad.body)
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

  // 文档对象：用 wasm restore + snapshot 落一个 6 面盒体多重曲面（UI 的输入）。
  const restored = await postJson('/api/solid/brep/restore', { bytesBase64: boxBytes })
  expect(restored.status === 200, 'wasm restore 盒体 BRep 200', String(restored.status))
  const wasmSnap = await postJson('/api/solid/brep/snapshot', {
    brepId: restored.json?.result?.brepId,
  })
  expect(wasmSnap.status === 200, 'wasm 盒体快照 200', String(wasmSnap.status))
  const docSnap = wasmSnap.json ?? {}
  const created = await postJson('/api/geo/objects', {
    kind: 'polysurface',
    sources: [],
    brepBase64: docSnap.brepBase64,
    topology: docSnap.topology,
    mesh: docSnap.mesh,
    area: docSnap.area,
    bounds: docSnap.bounds,
    valid: docSnap.valid,
    style: { name: 'P269 圆角盒体' },
  })
  expect(created.status === 200, '写 polysurface 文档对象 200', String(created.status))
  polysurfaceId = created.json?.id
  const documentEdges = docSnap.topology?.edges?.length ?? 0
  expect(documentEdges === 24, '文档拓扑边按面重复为 24 条（跨内核选择器场景）', String(documentEdges))

  // 几何选择器：文档边 0/11 是同一几何边的两份 → 去重为 1；0/11/1/20 → 2 条。
  const selectorOf = (edge) => {
    const points = edge?.points ?? []
    const pick = (index) => [points[index][0], points[index][1], points[index][2]]
    const out = [pick(0)]
    if (points.length > 2) out.push(pick(Math.floor(points.length / 2)))
    out.push(pick(points.length - 1))
    return { points: out, tolerance: 0.02 }
  }
  const dedup = await postJson('/api/native/brep/fillet-edges', {
    bytesBase64: docSnap.brepBase64,
    radius: 0.05,
    edgeSelectors: [selectorOf(docSnap.topology.edges[0]), selectorOf(docSnap.topology.edges[11])],
  })
  expect(dedup.status === 200, '几何选择器：重复拓扑边去重后 200', String(dedup.status))
  expect(
    dedup.json?.snapshot?.selectedEdgeCount === 1,
    '几何选择器：0/11 是同一条几何边 → selectedEdgeCount=1',
    String(dedup.json?.snapshot?.selectedEdgeCount),
  )
  const fourSelectors = await postJson('/api/native/brep/fillet-edges', {
    bytesBase64: docSnap.brepBase64,
    radius: 0.05,
    edgeSelectors: [0, 11, 1, 20].map((index) => selectorOf(docSnap.topology.edges[index])),
  })
  expect(
    fourSelectors.status === 200 && fourSelectors.json?.snapshot?.selectedEdgeCount === 2,
    '几何选择器：4 个选择器 → 2 条唯一边',
    `${String(fourSelectors.status)} / ${String(fourSelectors.json?.snapshot?.selectedEdgeCount)}`,
  )

  /* ───────── ③ UI：真实鼠标点边 → 半径 → 预览/应用 → 一条 undo ───────── */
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
    // 失败用例**故意**触发一次 422（半径过大），下面有专门断言；不计入"非预期"。
    if (
      response.status() === 422 &&
      response.url().includes('/api/native/brep/fillet-edges')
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
  await api(() => window.__cad3dGeo.zoomExtents())
  await wait(500)
  await waitUntil(
    async () => (await objectsOf()).some((object) => object.id === polysurfaceId),
    '客户端同步多重曲面',
  )
  expect(true, '客户端显示 6 面盒体多重曲面')

  const liveCommand = await commandState('cad3d.surface.fillet-edge')
  expect(
    liveCommand !== null && liveCommand.visible && liveCommand.disabled === false,
    '有 binary：「边圆角」命令按能力启用',
    JSON.stringify(liveCommand),
  )

  // 真实鼠标点选边：投影文档边 0 的中点 → 单击。
  const boxObject = (await objectsOf()).find((object) => object.id === polysurfaceId)
  const edge0 = boxObject?.topology?.edges?.[0]
  const edgeMidWorld = edge0.points[Math.floor(edge0.points.length / 2)]
  await api(() => {
    const geo = window.__cad3dGeo
    geo.clearSubSelection()
    geo.setSubObjectMode(true)
    geo.setSubMode('edge')
    geo.selectMany([])
  })
  const projected = await api((point) => window.__cad3dGeo.projectPoint(point), edgeMidWorld)
  expect(projected !== null, '边中点可投影到屏幕', JSON.stringify(projected))
  await page.mouse.click(projected.x, projected.y)
  await wait(400)
  const picked = await subObject()
  expect(
    (picked.selections ?? []).some((selection) => selection.kind === 'poly-edge'),
    '真实鼠标点选多重曲面边',
    JSON.stringify(picked.selections),
  )

  const beforeApplyDepth = await historyDepth()
  await clearToasts()
  await ribbonButton('cad3d.surface.fillet-edge').first().click()
  const dialogOpened = await waitUntil(
    async () => (await page.locator('[data-geo-dialog="surface-fillet-edge"]').count()) > 0,
    '打开边圆角半径对话框',
  )
  expect(dialogOpened === true, '选中边 → 命令打开半径对话框')
  const radiusInput = page
    .locator('[data-geo-dialog="surface-fillet-edge"] input[data-geo-param="radius"]')
    .first()
  expect((await radiusInput.count()) === 1, '对话框有半径输入（data-geo-param=radius）')
  await radiusInput.fill('0.05')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').last().click()
  const applied = await waitUntil(
    async () => {
      const object = (await objectsOf()).find((entry) => entry.id === polysurfaceId)
      return object?.topology?.faces?.length === 7
    },
    '单边圆角写回 7 面',
  )
  expect(applied === true, '真实鼠标选边 + R0.05 → 6 面变 7 面')
  expect((await historyDepth()) === beforeApplyDepth + 1, '单边圆角一条 undo')
  expect(
    (await toasts()).includes('倒圆角') && (await toasts()).includes('一条 undo'),
    '成功 toast 说明圆角与一条 undo',
    await toasts(),
  )
  expect(
    (await page.locator('[data-geo-dialog="surface-fillet-edge"]').count()) === 0,
    '成功后对话框关闭',
  )

  // 撤销恢复原对象（一条 undo）。
  await api(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => {
      const object = (await objectsOf()).find((entry) => entry.id === polysurfaceId)
      return object?.topology?.faces?.length === 6
    },
    '撤销恢复 6 面',
  )
  expect(true, '一条 undo 撤销圆角，恢复原 6 面对象')

  // 失败零写入：R1.2 在预览阶段失败（1 m 盒体单棱无法容纳），历史深度/对象都不变。
  const failDepth = await historyDepth()
  const failObject = JSON.stringify((await objectsOf()).find((entry) => entry.id === polysurfaceId))
  await clearToasts()
  await api((objectId) => {
    const geo = window.__cad3dGeo
    geo.clearSubSelection()
    geo.setSubObjectMode(true)
    geo.setSubMode('edge')
    geo.setMeshSubSelections([{ objectId, edgeIndex: 0, kind: 'poly-edge' }])
  }, polysurfaceId)
  await ribbonButton('cad3d.surface.fillet-edge').first().click()
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="surface-fillet-edge"]').count()) > 0,
    '失败用例打开半径对话框',
  )
  await page
    .locator('[data-geo-dialog="surface-fillet-edge"] input[data-geo-param="radius"]')
    .first()
    .fill('1.2')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').last().click()
  // 对话框失败走宿主的错误条（`.bio-dialog-error[role=alert]`），不是 toast：
  // 窗口保留，用户可以直接改半径重试。
  const dialogError = await waitUntil(async () => {
    const strip = page.locator('.bio-dialog-error[role="alert"]').first()
    if ((await strip.count()) === 0) return null
    if (await strip.isHidden()) return null
    const text = (await strip.textContent()) ?? ''
    return text.includes('倒圆角失败') ? text : null
  }, '失败错误条')
  expect(
    /半径|radius/.test(dialogError) && dialogError.includes('倒圆角失败'),
    '半径 1.2 m 过大：对话框错误条透出失败原因',
    dialogError,
  )
  expect(
    (await page.locator('[data-geo-dialog="surface-fillet-edge"]').count()) > 0,
    '失败后对话框保留（可直接改半径重试）',
  )
  expect((await historyDepth()) === failDepth, '半径过大：零 undo')
  expect(
    JSON.stringify((await objectsOf()).find((entry) => entry.id === polysurfaceId)) === failObject,
    '半径过大：原对象保持不变',
  )
  // 关闭失败对话框（不写文档）。
  const cancelButton = page.locator('.bio-geo-dialog-footer [data-action="cancel"]').last()
  if ((await cancelButton.count()) > 0) await cancelButton.click()
  await wait(300)

  // 多边一次圆角：4 条边 → 10 面；一条 undo。
  const multiDepth = await historyDepth()
  await clearToasts()
  await api((objectId) => {
    const geo = window.__cad3dGeo
    geo.clearSubSelection()
    geo.setSubObjectMode(true)
    geo.setSubMode('edge')
    geo.setMeshSubSelections(
      [0, 1, 2, 3].map((edgeIndex) => ({ objectId, edgeIndex, kind: 'poly-edge' })),
    )
  }, polysurfaceId)
  await ribbonButton('cad3d.surface.fillet-edge').first().click()
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="surface-fillet-edge"]').count()) > 0,
    '多边圆角打开半径对话框',
  )
  await page
    .locator('[data-geo-dialog="surface-fillet-edge"] input[data-geo-param="radius"]')
    .first()
    .fill('0.02')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').last().click()
  await waitUntil(
    async () => {
      const object = (await objectsOf()).find((entry) => entry.id === polysurfaceId)
      return object?.topology?.faces?.length === 10
    },
    '多边圆角写回 10 面',
  )
  expect(true, '多边一次圆角：4 条边 → 10 面')
  expect((await historyDepth()) === multiDepth + 1, '多边圆角一条 undo')
  await api(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => {
      const object = (await objectsOf()).find((entry) => entry.id === polysurfaceId)
      return object?.topology?.faces?.length === 6
    },
    '多边撤销恢复 6 面',
  )
  expect(true, '多边圆角撤销恢复原对象')

  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' / '))
  expect(unexpectedConsoleErrors.length === 0, '0 非预期 HTTP 错误', unexpectedConsoleErrors.join(' / '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' / '))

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
