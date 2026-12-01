/**
 * P310 真机验收：**子对象命令按允许 kind 过滤命中并穿透**（P266 遗留）。
 *
 * 背景：`offset-surface` / `shell-surface` 与 `polysurface` 同拾取优先级（面族，
 * 距离近者赢）。P266 的删除保护会保留引用者（z=0.5，正好盖住基准面），于是
 * 子对象命令（Split / Untrim 面 / ExtractSrf 只接受 `poly-face` / `poly-edge`）
 * 的点击先命中“提供不了这个子对象”的历史曲面，`subCount = 0`。P310 起视口
 * `pickAt(x, y, {kinds})` 按允许的对象 kind 过滤命中并**穿透**不允许者，
 * 命令选择阶段用它重取一次，不再要求用户先隐藏引用者。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p310-acceptance.mjs
 * 面级 Untrim 需要原生 sidecar（否则该命令按 p307 能力阻塞禁用）：
 *   BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p307/bin/bio-occt-sidecar \
 *     node docs/ui-mockups/real/p310-acceptance.mjs
 *
 * 分两段（同一个端口）：
 *  ① 无 native（文档内核 wasm）：2 面多重曲面 + 完全覆盖它的 offset-surface：
 *     - 无过滤 `pickAt` 仍是“最近者优先”→ offset（对象级选择不变）；
 *     - `pickAt(..., {kinds:['polysurface']})` 穿透 → 多重曲面；
 *     - Split（面档）真实鼠标点面 → `subCount = 1` + `poly-face` + 面号是
 *       topology 面号；取消 Esc 零写入；
 *     - ExtractSrf（只接受 poly-face）同样点中面（同一条穿透路径）；
 *     - 隐藏引用者后 `pickAt` 回到多重曲面；锁定基准面 → 过滤命中带 locked，
 *       点击给“图层已锁定”且 `subCount = 0`；
 *     - 点空白清空候选；0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *  ② 有 binary（真实 sidecar，可用 BIN 存在时）：按圆界**修剪过的平面面** +
 *     完全覆盖它的 offset-surface：Untrim 面命令真实鼠标点面 → `subCount = 1`
 *     + `poly-face` + 同一个多重曲面（面级命中的 topology 面号）。
 *     写回（B 样条自然域）由 p307 验收覆盖；这里取消、零写入。
 *
 * 为什么 Untrim 阶段用“修剪平面面”而不是 p307 的修剪 B 样条面：OCCT 对
 * “修剪 B 样条面 + 平面面”缝成的混合壳做 offset/shell 会 422
 * （“偏移构造未完成（输入可能退化或自交）”），做不出盖住它的引用者；
 * 面级命中/穿透路径与曲面类型无关，用可 offset 的修剪平面面验证选择阶段，
 * 写回语义仍由 p307 的真实 B 样条面覆盖（不伪造）。
 *
 * 断言 ≥ 20；日志写 p310-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P310_PORT ?? 5410)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const BIN = process.env.BIO_OCCT_NATIVE_BIN ?? '/tmp/bio-occt-sidecar-p307/bin/bio-occt-sidecar'
const DATA_DIR = '/tmp/p310-arch-data'
const WORKSPACE_DIR = '/tmp/p310-arch-workspace'
const LOG_PATH = resolve(HERE, 'p310-verify-log.txt')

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
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, init)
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
  try {
    server.child.kill('SIGTERM')
  } catch {
    // 已退出。
  }
  await waitForPortFree()
  try {
    server.child.kill('SIGKILL')
  } catch {
    // 已退出。
  }
}

/* ─────────────── 夹具：2 张平面面缝成的多重曲面（分割用） ─────────────── */

const SQUARE_A = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 4, 0],
  [0, 4, 0],
]
const SQUARE_B = [
  [4, 0, 0],
  [8, 0, 0],
  [8, 4, 0],
  [4, 4, 0],
]

async function createPlanarTwoFaceFixture() {
  const chain = await postJson('/api/solid/brep/chain', {
    steps: [
      { type: 'surface', spec: { kind: 'planar', points: SQUARE_A } },
      { type: 'surface', spec: { kind: 'planar', points: SQUARE_B } },
      { type: 'sew', sourceCount: 2 },
    ],
  })
  if (chain.status !== 200) {
    throw new Error(`分割夹具重建链失败：${chain.status} ${chain.text.slice(0, 300)}`)
  }
  const brepId = chain.json?.result?.brepId
  const snapshot = await postJson('/api/solid/brep/snapshot', { brepId })
  if (snapshot.status !== 200) {
    throw new Error(`分割夹具快照失败：${snapshot.status} ${snapshot.text.slice(0, 300)}`)
  }
  return { brepId, snapshot: snapshot.json }
}

/* ─────────────── 夹具：修剪 B 样条面（面级 Untrim 用，P307） ─────────────── */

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
 * 4×4 平面面按半径 0.7 的圆界修剪 → 1 张**修剪过的面**（面积 ≈ 1.54 m²，
 * 不是 16 m² 的完整平面，证明修剪真的生效）。
 */
async function createTrimmedFixture() {
  const chain = await postJson('/api/solid/brep/chain', {
    steps: [
      { type: 'surface', spec: { kind: 'planar', points: SQUARE_A } },
      { type: 'trim', keep: 'inside', cutters: [{ points: circleCutter(2, 2, 1.5) }] },
    ],
  })
  if (chain.status !== 200) {
    throw new Error(`Untrim 夹具重建链失败：${chain.status} ${chain.text.slice(0, 300)}`)
  }
  const brepId = chain.json?.result?.brepId
  const snapshot = await postJson('/api/solid/brep/snapshot', { brepId })
  if (snapshot.status !== 200) {
    throw new Error(`Untrim 夹具快照失败：${snapshot.status} ${snapshot.text.slice(0, 300)}`)
  }
  return { brepId, snapshot: snapshot.json }
}

/**
 * 面 `faceIndex` 的三角形重心均值（世界坐标）。
 *
 * 用它当点选目标而不是“中间那个三角形”：面域中心到修剪边界更远，引用者
 * （offset 面）在透视下仍然盖住这条射线，避免点到边界外。
 */
function faceCentroid(snapshot, faceIndex) {
  const faces = Array.isArray(snapshot.topology?.faces) ? snapshot.topology.faces : []
  const positions = decodeFloat32(snapshot.mesh?.positionsBase64 ?? '')
  const indices = decodeUint32(snapshot.mesh?.indicesBase64 ?? '')
  let offset = 0
  for (let index = 0; index < faceIndex; index += 1) offset += faces[index]?.triangleCount ?? 0
  const count = faces[faceIndex]?.triangleCount ?? 0
  if (count === 0) return null
  let sx = 0
  let sy = 0
  let sz = 0
  for (let step = 0; step < count; step += 1) {
    const triangle = offset + step
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = indices[triangle * 3 + corner]
      if (!Number.isInteger(vertex) || vertex < 0) return null
      sx += positions[vertex * 3] ?? 0
      sy += positions[vertex * 3 + 1] ?? 0
      sz += positions[vertex * 3 + 2] ?? 0
    }
  }
  const divisor = count * 3
  return [sx / divisor, sy / divisor, sz / divisor]
}

/* ─────────────────────────────── 主流程 ─────────────────────────────── */

let browser = null
let page = null
let server = null
let fatal = null
let polysurfaceId = null
let offsetId = null
let untrimPolysurfaceId = null
let untrimOffsetId = null
let nativeAvailable = false

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P310_PORT`)
  }
  const binReady = existsSync(BIN)
  nativeAvailable = binReady
  note(`native sidecar：${binReady ? BIN : '不可用（面级 Untrim 走能力阻塞断言）'}`)

  /* ───────── ① 无 native：分割穿透（wasm 文档内核） ───────── */
  server = startServer({ BIO_OCCT_NATIVE_BIN: '', BIO_GEOMETRY_RUNTIME: 'wasm' })
  const readyNoBin = await waitForServer()
  if (readyNoBin === null) throw new Error('演示服务未就绪（无 native）')
  expect(true, '演示服务就绪（无 native）')
  const statusNoBin = await getJson('/api/solid/status')
  expect(
    statusNoBin.status === 200 && statusNoBin.json?.backend === 'wasm',
    'wasm 文档内核就绪',
    JSON.stringify({ status: statusNoBin.status, backend: statusNoBin.json?.backend }),
  )

  const planar = await createPlanarTwoFaceFixture()
  expect(planar.snapshot?.topology?.faces?.length === 2, '夹具：2 张平面面缝成一块', String(planar.snapshot?.topology?.faces?.length))
  const created = await postJson('/api/geo/objects', {
    kind: 'polysurface',
    sources: [],
    brepBase64: planar.snapshot.brepBase64,
    topology: planar.snapshot.topology,
    mesh: planar.snapshot.mesh,
    area: planar.snapshot.area,
    bounds: planar.snapshot.bounds,
    valid: planar.snapshot.valid,
    style: { name: 'P310 基准面' },
  })
  expect(created.status === 200, '写 polysurface 文档对象 200', String(created.status))
  polysurfaceId = created.json?.id
  expect(typeof polysurfaceId === 'string' && polysurfaceId !== '', '多重曲面 id 可读', String(polysurfaceId))
  // 引用者：z = 0.5，正好把基准面整块盖住（P266 删除保护保留的就是它）。
  const offset = await postJson('/api/geo/objects', {
    kind: 'offset-surface',
    source: polysurfaceId,
    distance: 0.5,
    style: { name: 'P310 引用者' },
  })
  expect(offset.status === 200, 'offset-surface 引用多重曲面 200（完全覆盖基准面）', String(offset.status))
  offsetId = offset.json?.id
  const offsetSpec = await getJson(`/api/geo/surface-spec?objectId=${offsetId}`)
  expect(
    Array.isArray(offsetSpec.json?.steps) &&
      offsetSpec.json.steps[0]?.type === 'brep' &&
      offsetSpec.json.steps[1]?.type === 'offset',
    '引用者链 = brep 底 + offset（显示网格由客户端重建）',
    // 只写步骤类型：brep 底把整份 B-Rep 字节塞在链里，原样打印会撑大日志。
    JSON.stringify(offsetSpec.json?.steps?.map((step) => step?.type)),
  )
  await postJson('/api/solid/brep/dispose', { brepId: planar.brepId })

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  const nativeDialogs = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push({ text: message.text() })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('dialog', async (dialogEvent) => {
    nativeDialogs.push(dialogEvent.type())
    await dialogEvent.dismiss().catch(() => {})
  })
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  const api = (fn, ...args) => page.evaluate(fn, ...args)
  const geoState = () => api(() => window.__cad3dGeo.state())
  const objectsOf = async () => (await geoState()).document.objects
  const commandSession = () => api(() => window.__cad3dGeo.commandSession())
  const historyDepth = async () => (await geoState()).history.depth
  const toasts = () =>
    api(() => [...document.querySelectorAll('.bio-toast')].map((toast) => toast.textContent).join(' / '))
  const clearToasts = () =>
    api(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const surfaceTab = page.locator('.bio-shell-ribbon-tab').filter({ hasText: '曲面' })
  const openSurfaceTab = async () => {
    await surfaceTab.first().click()
    await wait(250)
  }
  const ribbonButton = (commandId) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
  const clickCommand = async (commandId) => {
    await openSurfaceTab()
    await ribbonButton(commandId).first().click()
    await wait(300)
  }
  const commandInput = page.locator('[data-role="cad3d-commandline"]')
  const commandDockButton = page.locator('.bio-dock-tab[data-dock-tab="command"]')
  const activateCommandDock = async () => {
    if ((await commandInput.isVisible()) === true) return true
    if ((await commandDockButton.count()) === 0) return false
    await commandDockButton.first().click()
    await wait(200)
    return (await commandInput.isVisible()) === true
  }
  const clickChip = async (text) => {
    const chip = page.locator('[data-role="command-chip"]').filter({ hasText: text }).first()
    await chip.click()
    await wait(400)
  }
  const resetGeoInteraction = async () => {
    await api(() => {
      const geo = window.__cad3dGeo
      geo.setSubObjectMode(false)
      geo.clearSubSelection()
      geo.selectMany([])
    })
    await wait(100)
  }
  const pickAt = (point, options) =>
    api((request) => window.__cad3dGeo.pickAt(request.x, request.y, request.options), {
      x: point.x,
      y: point.y,
      options: options ?? null,
    })

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(
    async () =>
      (await objectsOf()).some((object) => object.id === polysurfaceId) &&
      (await objectsOf()).some((object) => object.id === offsetId),
    '客户端同步多重曲面与 offset-surface 引用者',
  )
  expect(true, '客户端同步多重曲面与引用者（引用者完全盖住基准面）')
  await api(() => window.__cad3dGeo.zoomExtents())
  await wait(600)

  /* 面中心（世界坐标）→ 屏幕坐标；引用者 z=0.5 盖在它上面。 */
  const facePoint = [2, 2, 0]
  const faceScreen = await api((point) => window.__cad3dGeo.projectPoint(point), facePoint)
  expect(faceScreen !== null, '面中心可投影到屏幕', JSON.stringify(faceScreen))

  /* 无过滤：最近者优先 = offset（对象级选择不变）。 */
  const unfiltered = await pickAt(faceScreen)
  expect(
    unfiltered?.id === offsetId && unfiltered?.kind === 'offset-surface',
    '无过滤 pickAt 仍选最近者（offset-surface 引用者）',
    JSON.stringify(unfiltered),
  )
  /* 有过滤：按允许 kind 穿透，命中被盖住的多重曲面。 */
  const filtered = await pickAt(faceScreen, { kinds: ['polysurface'] })
  expect(
    filtered?.id === polysurfaceId && filtered?.kind === 'polysurface',
    'pickAt 按 kinds=[poly-surface] 穿透引用者，命中多重曲面',
    JSON.stringify(filtered),
  )
  const filteredDistance = Number(filtered?.distance)
  expect(
    Number.isFinite(filteredDistance) &&
      Number.isFinite(Number(unfiltered?.distance)) &&
      filteredDistance > Number(unfiltered.distance),
    '穿透后的命中在引用者后面（距离更远，证明不是同一对象）',
    `${String(unfiltered?.distance)} → ${String(filtered?.distance)}`,
  )

  /* 对象级真实鼠标单击：仍选引用者。 */
  await resetGeoInteraction()
  await page.mouse.move(faceScreen.x, faceScreen.y, { steps: 4 })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(300)
  const objectSelection = (await geoState()).selectedIds
  expect(
    Array.isArray(objectSelection) &&
      objectSelection.length === 1 &&
      objectSelection[0] === offsetId,
    '真实鼠标单击（无命令/无子对象模式）仍选中 offset 引用者',
    JSON.stringify(objectSelection),
  )

  /* Split：面档真实点面 → 1 个 poly-face（引用者没被隐藏）。 */
  await resetGeoInteraction()
  await clearToasts()
  await clickCommand('cad3d.surface.split')
  const splitStarted = await waitUntil(async () => {
    const current = await commandSession()
    return current?.active === true ? current : 0
  }, 'Split 进入选择阶段')
  expect(
    Array.isArray(splitStarted.subKinds) && splitStarted.subKinds.includes('poly-face'),
    'Split 选择阶段接受 poly-face',
    JSON.stringify(splitStarted.subKinds),
  )
  expect(
    (await commandInput.isVisible()) === true,
    '启动选择命令自动切到「命令」标签（提示/输入可见）',
  )
  const facePickBefore = await api(
    (point) => window.__cad3dGeo.pickPolySurfaceSubObjectAt(point.x, point.y, 'face'),
    faceScreen,
  )
  await page.mouse.move(faceScreen.x, faceScreen.y, { steps: 4 })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(400)
  const splitPicked = await commandSession()
  expect(
    splitPicked?.subCount === 1,
    'Split：引用者未隐藏时点面 subCount = 1',
    JSON.stringify({ subCount: splitPicked?.subCount, channel: splitPicked?.channel }),
  )
  const splitSelection = splitPicked?.subSelections?.[0] ?? null
  expect(
    splitSelection?.kind === 'poly-face' && splitSelection?.objectId === polysurfaceId,
    'Split 子对象是多重曲面的 poly-face（不是引用者）',
    JSON.stringify(splitSelection),
  )
  expect(
    Number.isInteger(splitSelection?.faceIndex) &&
      splitSelection.faceIndex === facePickBefore?.faceIndex &&
      Number.isInteger(facePickBefore?.triangleIndex) &&
      splitSelection.faceIndex !== facePickBefore.triangleIndex,
    '面级命中映射 topology 面号（faceIndex ≠ 三角形序号）',
    JSON.stringify({
      faceIndex: splitSelection?.faceIndex,
      triangleIndex: facePickBefore?.triangleIndex,
    }),
  )
  const beforeCancelDepth = await historyDepth()
  const beforeCancelCount = (await objectsOf()).length
  await activateCommandDock()
  await clickChip('取消')
  await waitUntil(async () => (await commandSession())?.active !== true, '取消 Esc 退出选择阶段')
  expect(
    (await historyDepth()) === beforeCancelDepth && (await objectsOf()).length === beforeCancelCount,
    '取消 Esc 零写入（对象数/历史都不变）',
    `${(await objectsOf()).length} / ${await historyDepth()}`,
  )

  /* ExtractSrf：只接受 poly-face 的另一条命令，同一条穿透路径。 */
  await resetGeoInteraction()
  await clearToasts()
  await clickCommand('cad3d.surface.extract-face')
  const extractStarted = await waitUntil(async () => {
    const current = await commandSession()
    return current?.active === true ? current : 0
  }, 'ExtractSrf 进入选择阶段')
  expect(
    Array.isArray(extractStarted.subKinds) && extractStarted.subKinds.includes('poly-face'),
    'ExtractSrf 选择阶段只接受 poly-face',
    JSON.stringify(extractStarted.subKinds),
  )
  await page.mouse.move(faceScreen.x, faceScreen.y, { steps: 4 })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(400)
  const extractPicked = await commandSession()
  expect(
    extractPicked?.subCount === 1 &&
      extractPicked?.subSelections?.[0]?.kind === 'poly-face' &&
      extractPicked?.subSelections?.[0]?.objectId === polysurfaceId,
    'ExtractSrf：引用者未隐藏时同样点中多重曲面面',
    JSON.stringify(extractPicked?.subSelections),
  )
  const beforeExtractDepth = await historyDepth()
  const beforeExtractCount = (await objectsOf()).length
  await activateCommandDock()
  await clickChip('取消')
  await waitUntil(async () => (await commandSession())?.active !== true, 'ExtractSrf 取消退出选择阶段')
  expect(
    (await historyDepth()) === beforeExtractDepth && (await objectsOf()).length === beforeExtractCount,
    'ExtractSrf 取消零写入',
    `${(await objectsOf()).length} / ${await historyDepth()}`,
  )

  /* 空白点击：已选候选被清空。 */
  await resetGeoInteraction()
  await clearToasts()
  await clickCommand('cad3d.surface.split')
  await waitUntil(async () => {
    const current = await commandSession()
    return current?.active === true ? current : 0
  }, '空白用例：Split 进入选择阶段')
  await page.mouse.move(faceScreen.x, faceScreen.y, { steps: 4 })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(400)
  expect((await commandSession())?.subCount === 1, '空白用例：先点中 1 张面')
  const viewportBox = await page.locator('canvas.bio-cad3d-canvas').first().boundingBox()
  const blankPoint = {
    x: Math.round(viewportBox.x + viewportBox.width - 16),
    y: Math.round(viewportBox.y + 16),
  }
  await page.mouse.move(blankPoint.x, blankPoint.y, { steps: 4 })
  await page.mouse.click(blankPoint.x, blankPoint.y)
  await wait(400)
  expect(
    (await commandSession())?.subCount === 0,
    '点击空白：子对象候选被清空（subCount = 0）',
    JSON.stringify((await commandSession())?.subCount),
  )
  await activateCommandDock()
  await clickChip('取消')
  await waitUntil(async () => (await commandSession())?.active !== true, '空白用例退出选择阶段')

  /* 隐藏引用者：隐藏对象不参与拾取，无过滤也命中多重曲面。 */
  await resetGeoInteraction()
  await api((id) => {
    const geo = window.__cad3dGeo
    geo.selectMany([id])
    geo.hideSelected()
  }, offsetId)
  await waitUntil(async () => {
    const hidden = await api(() => window.__cad3dGeo.visibility().hiddenIds)
    return hidden.includes(offsetId)
  }, '隐藏 offset 引用者')
  const hiddenPick = await pickAt(faceScreen)
  expect(
    hiddenPick?.id === polysurfaceId,
    '隐藏引用者后无过滤 pickAt 命中多重曲面（隐藏对象不参与拾取）',
    JSON.stringify(hiddenPick),
  )
  const hiddenFiltered = await pickAt(faceScreen, { kinds: ['polysurface'] })
  expect(
    hiddenFiltered?.id === polysurfaceId,
    '隐藏引用者后过滤 pickAt 同样命中多重曲面',
    JSON.stringify(hiddenFiltered),
  )
  await api(() => window.__cad3dGeo.showAll())
  await waitUntil(async () => {
    const hidden = await api(() => window.__cad3dGeo.visibility().hiddenIds)
    return !hidden.includes(offsetId)
  }, '恢复显示 offset 引用者')

  /* 锁定基准面：过滤命中带 locked:true；Split 点击给“图层已锁定”、subCount 仍为 0。 */
  const lockedPatch = await postJson('/api/geo/update', {
    id: polysurfaceId,
    patch: { style: { locked: true } },
  })
  expect(lockedPatch.status === 200, '锁定基准面（style.locked）200', String(lockedPatch.status))
  await api(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => {
    const objects = await objectsOf()
    return objects.find((object) => object.id === polysurfaceId)?.style?.locked === true
  }, '客户端同步锁定态')
  const lockedFiltered = await pickAt(faceScreen, { kinds: ['polysurface'] })
  expect(
    lockedFiltered?.id === polysurfaceId && lockedFiltered?.locked === true,
    '锁定对象仍可作为穿透目标返回，但带 locked:true（不可选）',
    JSON.stringify(lockedFiltered),
  )
  await resetGeoInteraction()
  await clearToasts()
  await clickCommand('cad3d.surface.split')
  await waitUntil(async () => {
    const current = await commandSession()
    return current?.active === true ? current : 0
  }, '锁定用例：Split 进入选择阶段')
  await page.mouse.move(faceScreen.x, faceScreen.y, { steps: 4 })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(400)
  const lockedPick = await commandSession()
  expect(
    lockedPick?.subCount === 0,
    '锁定对象点击不进子选择（subCount = 0）',
    JSON.stringify(lockedPick?.subCount),
  )
  expect(
    /锁定/.test(lockedPick?.prompt ?? '') || /锁定/.test(await toasts()),
    '锁定对象点击给出“图层已锁定”提示',
    `${lockedPick?.prompt ?? ''} / ${await toasts()}`,
  )
  await activateCommandDock()
  await clickChip('取消')
  await waitUntil(async () => (await commandSession())?.active !== true, '锁定用例退出选择阶段')
  const unlockPatch = await postJson('/api/geo/update', {
    id: polysurfaceId,
    patch: { style: { locked: false } },
  })
  expect(unlockPatch.status === 200, '解锁基准面 200', String(unlockPatch.status))
  await api(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => {
    const objects = await objectsOf()
    return objects.find((object) => object.id === polysurfaceId)?.style?.locked !== true
  }, '客户端同步解锁')
  // 解锁后再次验证：穿透仍然成立（锁定态不残留）。
  const unlockedFiltered = await pickAt(faceScreen, { kinds: ['polysurface'] })
  expect(
    unlockedFiltered?.id === polysurfaceId && unlockedFiltered?.locked !== true,
    '解锁后过滤 pickAt 回到可选的 poly-surface',
    JSON.stringify(unlockedFiltered),
  )

  /* 无 native：面级 Untrim 按能力阻塞禁用（p307 口径），不伪造结果。 */
  const noBinNative = await getJson('/api/native/brep/status')
  expect(
    noBinNative.status === 200 && noBinNative.json?.available === false,
    '无 native：native 后端 available=false（Untrim 面按能力阻塞）',
    JSON.stringify(noBinNative.json?.available),
  )
  expect(
    noBinNative.json?.brepUntrim === false,
    '无 native：brepUntrim=false（不谎报可用）',
    String(noBinNative.json?.brepUntrim),
  )

  expect(pageErrors.length === 0, '无 native：0 pageerror', pageErrors.join(' / '))
  const unexpected = consoleErrors.filter((entry) => !entry.text.includes('Failed to load resource'))
  expect(
    unexpected.length === 0,
    '无 native：0 非预期 console error',
    JSON.stringify(unexpected.slice(0, 3)),
  )
  expect(nativeDialogs.length === 0, '无 native：0 原生 dialog', nativeDialogs.join(' / '))
  await page.screenshot({ path: '/tmp/p310-subobject-penetration.png' })
  note('截图 /tmp/p310-subobject-penetration.png')

  await browser.close()
  browser = null
  page = null
  await stopServer(server)
  server = null

  /* ───────── ② 有 binary：Untrim 面同样能穿透引用者 ───────── */
  if (!(await waitForPortFree())) throw new Error('端口未释放，无法启动第二阶段')
  if (!nativeAvailable) {
    note('SKIP 无 binary：面级 Untrim 的真实鼠标点面路径由 p307 验收覆盖（能力阻塞时命令禁用）。')
  } else {
    // 文档内核固定 wasm：面级 Untrim 是独立原生 sidecar，二者互不影响
    // （BIO_GEOMETRY_RUNTIME=auto 会让 demo 因未接 K3 body 内核而拒绝启动）。
    server = startServer({ BIO_OCCT_NATIVE_BIN: BIN, BIO_GEOMETRY_RUNTIME: 'wasm' })
    const ready = await waitForServer()
    if (ready === null) throw new Error('演示服务未就绪（有 binary）')
    expect(true, '演示服务就绪（有 binary：真实 sidecar）')
    const nativeStatus = await getJson('/api/native/brep/status')
    expect(
      nativeStatus.json?.available === true && nativeStatus.json?.brepUntrim === true,
      '有 binary：brepUntrim=true（命令可用）',
      JSON.stringify({ available: nativeStatus.json?.available, brepUntrim: nativeStatus.json?.brepUntrim }),
    )

    const trimmed = await createTrimmedFixture()
    expect(
      Array.isArray(trimmed.snapshot?.topology?.faces) && trimmed.snapshot.topology.faces.length === 1,
      'Untrim 夹具：1 张按圆界修剪过的面',
      String(trimmed.snapshot?.topology?.faces?.length),
    )
    expect(
      Math.abs((trimmed.snapshot?.area ?? 0) - Math.PI * 1.5 * 1.5) < 0.2 &&
        (trimmed.snapshot?.area ?? 0) < 16,
      'Untrim 夹具：面积 ≈ πr²（证明是修剪面，不是 16 m² 完整平面）',
      String(trimmed.snapshot?.area),
    )
    const untrimCreated = await postJson('/api/geo/objects', {
      kind: 'polysurface',
      sources: [],
      brepBase64: trimmed.snapshot.brepBase64,
      topology: trimmed.snapshot.topology,
      mesh: trimmed.snapshot.mesh,
      area: trimmed.snapshot.area,
      bounds: trimmed.snapshot.bounds,
      valid: trimmed.snapshot.valid,
      style: { name: 'P310 修剪面' },
    })
    expect(untrimCreated.status === 200, '写修剪面 polysurface 文档对象 200', String(untrimCreated.status))
    untrimPolysurfaceId = untrimCreated.json?.id
    const untrimOffset = await postJson('/api/geo/objects', {
      kind: 'offset-surface',
      source: untrimPolysurfaceId,
      distance: 0.5,
      style: { name: 'P310 修剪面引用者' },
    })
    expect(untrimOffset.status === 200, 'offset-surface 盖住修剪面 200', String(untrimOffset.status))
    untrimOffsetId = untrimOffset.json?.id
    await postJson('/api/solid/brep/dispose', { brepId: trimmed.brepId })

    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ['--no-sandbox'],
    })
    page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
    const nativeConsoleErrors = []
    const nativePageErrors = []
    const nativeDialogs2 = []
    page.on('console', (message) => {
      if (message.type() === 'error') nativeConsoleErrors.push({ text: message.text() })
    })
    page.on('pageerror', (error) => nativePageErrors.push(String(error)))
    page.on('dialog', async (dialogEvent) => {
      nativeDialogs2.push(dialogEvent.type())
      await dialogEvent.dismiss().catch(() => {})
    })
    await page.goto(BASE, { waitUntil: 'load' })
    await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
    await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
    const api2 = (fn, ...args) => page.evaluate(fn, ...args)
    const geoState2 = () => api2(() => window.__cad3dGeo.state())
    const objectsOf2 = async () => (await geoState2()).document.objects
    const commandSession2 = () => api2(() => window.__cad3dGeo.commandSession())
    const historyDepth2 = async () => (await geoState2()).history.depth
    await waitUntil(async () => (await geoState2()).loaded === true, 'Untrim 阶段文档加载完成')
    await waitUntil(
      async () =>
        (await objectsOf2()).some((object) => object.id === untrimPolysurfaceId) &&
        (await objectsOf2()).some((object) => object.id === untrimOffsetId),
      '客户端同步修剪面与引用者',
    )
    await api2(() => window.__cad3dGeo.zoomExtents())
    await wait(600)
    const facePoint2 = faceCentroid(trimmed.snapshot, 0)
    expect(facePoint2 !== null, '修剪面上可取到世界坐标采样点', JSON.stringify(facePoint2))
    const faceScreen2 = await api2((point) => window.__cad3dGeo.projectPoint(point), facePoint2)
    expect(faceScreen2 !== null, '修剪面采样点可投影到屏幕', JSON.stringify(faceScreen2))
    const nativeUnfiltered = await api2(
      (request) => window.__cad3dGeo.pickAt(request.x, request.y),
      faceScreen2,
    )
    expect(
      nativeUnfiltered?.id === untrimOffsetId,
      'Untrim：无过滤 pickAt 仍命中引用者（对象级最近者优先）',
      JSON.stringify(nativeUnfiltered),
    )
    const nativeFiltered = await api2(
      (request) => window.__cad3dGeo.pickAt(request.x, request.y, { kinds: ['polysurface'] }),
      faceScreen2,
    )
    expect(
      nativeFiltered?.id === untrimPolysurfaceId,
      'Untrim：过滤 pickAt 穿透引用者命中修剪面',
      JSON.stringify(nativeFiltered),
    )

    await api2(() => {
      const geo = window.__cad3dGeo
      geo.setSubObjectMode(false)
      geo.clearSubSelection()
      geo.selectMany([])
    })
    const surfaceTab2 = page.locator('.bio-shell-ribbon-tab').filter({ hasText: '曲面' })
    await surfaceTab2.first().click()
    await wait(250)
    const untrimButton = page.locator(
      '.bio-shell-ribbon-button[data-command="cad3d.surface.untrim-face"]',
    )
    expect(
      (await untrimButton.count()) > 0 &&
        (await untrimButton.first().getAttribute('aria-disabled')) !== 'true',
      '有 binary：功能区「反修剪面」命令可用',
    )
    await untrimButton.first().click()
    await wait(300)
    const untrimStarted = await waitUntil(async () => {
      const current = await commandSession2()
      return current?.active === true ? current : 0
    }, 'Untrim 面进入选择阶段')
    expect(
      Array.isArray(untrimStarted.subKinds) && untrimStarted.subKinds.includes('poly-face'),
      'Untrim 面选择阶段只接受 poly-face',
      JSON.stringify(untrimStarted.subKinds),
    )
    const untrimFacePick = await api2(
      (point) => window.__cad3dGeo.pickPolySurfaceSubObjectAt(point.x, point.y, 'face'),
      faceScreen2,
    )
    await page.mouse.move(faceScreen2.x, faceScreen2.y, { steps: 4 })
    await page.mouse.click(faceScreen2.x, faceScreen2.y)
    await wait(500)
    const untrimPicked = await commandSession2()
    expect(
      untrimPicked?.subCount === 1,
      'Untrim：引用者未隐藏时点面 subCount = 1',
      JSON.stringify({ subCount: untrimPicked?.subCount, channel: untrimPicked?.channel }),
    )
    const untrimSelection = untrimPicked?.subSelections?.[0] ?? null
    expect(
      untrimSelection?.kind === 'poly-face' && untrimSelection?.objectId === untrimPolysurfaceId,
      'Untrim 子对象是修剪面的 poly-face（不是引用者）',
      JSON.stringify(untrimSelection),
    )
    expect(
      Number.isInteger(untrimSelection?.faceIndex) &&
        untrimSelection.faceIndex === untrimFacePick?.faceIndex,
      'Untrim 面级命中同样映射 topology 面号',
      JSON.stringify({
        faceIndex: untrimSelection?.faceIndex,
        picked: untrimFacePick?.faceIndex,
      }),
    )
    const beforeUntrimDepth = await historyDepth2()
    const beforeUntrimCount = (await objectsOf2()).length
    const commandInput2 = page.locator('[data-role="cad3d-commandline"]')
    const commandDockButton2 = page.locator('.bio-dock-tab[data-dock-tab="command"]')
    if ((await commandInput2.isVisible()) !== true && (await commandDockButton2.count()) > 0) {
      await commandDockButton2.first().click()
      await wait(200)
    }
    await page
      .locator('[data-role="command-chip"]')
      .filter({ hasText: '取消' })
      .first()
      .click()
    await wait(400)
    await waitUntil(async () => (await commandSession2())?.active !== true, 'Untrim 取消退出选择阶段')
    expect(
      (await historyDepth2()) === beforeUntrimDepth &&
        (await objectsOf2()).length === beforeUntrimCount,
      'Untrim 取消零写入（选择路径已验，写回由 p307 覆盖）',
      `${(await objectsOf2()).length} / ${await historyDepth2()}`,
    )
    expect(nativePageErrors.length === 0, '有 binary：0 pageerror', nativePageErrors.join(' / '))
    const nativeUnexpected = nativeConsoleErrors.filter(
      (entry) => !entry.text.includes('Failed to load resource'),
    )
    expect(
      nativeUnexpected.length === 0,
      '有 binary：0 非预期 console error',
      JSON.stringify(nativeUnexpected.slice(0, 3)),
    )
    expect(nativeDialogs2.length === 0, '有 binary：0 原生 dialog', nativeDialogs2.join(' / '))
    await page.screenshot({ path: '/tmp/p310-untrim-penetration.png' })
    note('截图 /tmp/p310-untrim-penetration.png')
  }
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack : String(error)}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  await stopServer(server)
  const pass = checks.filter((check) => check.pass).length
  const failed = checks.length - pass
  note(`\nP310 验收：${pass}/${checks.length} PASS${failed === 0 ? '，0 FAIL' : `，${failed} FAIL`}`)
  if (fatal !== null) note(`致命错误：${fatal instanceof Error ? fatal.message : String(fatal)}`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${JSON.stringify({ checks, fatal: fatal === null ? null : String(fatal) }, null, 2)}\n`,
  )
  note(`日志：${LOG_PATH}`)
  // 验收进程里还有演示服务/浏览器/原生 sidecar 的管道句柄，显式退出保证
  // `exit 0` 不会被悬挂的句柄拖住。
  process.exit(failed > 0 || fatal !== null ? 1 : 0)
}
