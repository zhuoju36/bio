/**
 * P202 真机验收：AI 助手可调用的 CAD 工具（阶段 2：曲面 + B-rep）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p202-acceptance.mjs
 *
 * 自起演示服务（端口 5267，隔离 /tmp/p202-*，BIO_PROFILE=arch-scheme）：
 *  ① `__cad3dGeo.aiTools()`：52 条 cad.*（29 → 43 → 52），14 条阶段 2 工具齐全，
 *    read / reversible 分类正确（B-rep 结果不写文档 = reversible）；
 *  ② 曲面创建 5 种：create_planar_surface（一条批量 3 点 + 面、一条 undo）、
 *    create_revolve_surface（180° → π 弧度）、create_loft_surface（两截面）、
 *    create_sweep_surface、create_patch_surface；每种一条 undo、文档对象 kind 正确；
 *  ③ 曲面编辑：两个共边矩形面 → sew_surfaces（面积 16、2 面、valid、brep 会话
 *    有 mesh）；CPlane 切到 x=52/+X → trim_surface（面积 8、1 面、valid、源曲面保留）；
 *    非法 keepSide / 越界 offset 客户端拒绝；
 *  ④ B-rep 6 种（bodyId 来自实体会话，API 造两个 1m 立方体）：
 *    fillet / chamfer / shell / offset / section 成功并返回内核数字，
 *    thicken 对实体按内核 422 原文失败且不产生假结果；list_bodies 列出 2 个实体；
 *    结果都是 brep 会话对象（body 数不变、可释放）；
 *  ⑤ 0 pageerror、0 非预期 console error；截图 /tmp/p202-*.png；
 *    日志写 docs/ui-mockups/real/p202-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P202_PORT ?? 5267)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p202-acc-data'
const WORKSPACE_DIR = '/tmp/p202-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p202-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const approx = (actual, expected, tolerance = 1e-6) =>
  typeof actual === 'number' && Math.abs(actual - expected) <= tolerance
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘 / 请求在途。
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

function startServer() {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'arch-scheme',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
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
      const solid = await getJson('/api/solid/status')
      if (state.status === 200 && solid.status === 200 && solid.json?.ok === true) return state
    } catch {
      // 服务/内核未就绪。
    }
    await wait(300)
  }
  throw new Error(`演示服务未就绪（${timeoutMs} ms）`)
}

/**
 * 底稿（浏览器加载前用 HTTP 建好）：旋转/放样/扫掠/补面各自的点。
 *
 * 几何与 P172 / P172b 的曲面验收一致（那边已验证内核能建面），这里只是换成
 * AI 工具入口：
 *  - 旋转面：xz 平面 3 点绕 Z 轴转 180°（整体沿 +Y 平移 10 m 避开其它模型）；
 *  - 放样面：z=0 / z=2 两个 4×2 矩形截面；
 *  - 扫掠面：2×2 截面沿 L 形路径；
 *  - 补面：4×2 矩形，四个角各两个点（跨边界不能复用点 id）。
 */
async function buildPoints() {
  const point = async (label, coordinates) => {
    const created = await postJson('/api/geo/objects', { kind: 'point', point: coordinates })
    expect(
      created.status === 200 && typeof created.json?.id === 'string',
      `API 建点 ${label} (${coordinates.join(',')})`,
      created.text.slice(0, 120),
    )
    return created.json.id
  }

  const revolveProfile = []
  for (const coordinates of [
    [0, 10, 0],
    [4, 10, 0],
    [4, 12, 0],
  ]) {
    revolveProfile.push(await point('revolve-profile', coordinates))
  }

  const loftA = []
  const loftB = []
  for (const coordinates of [
    [-4, 0, 0],
    [0, 0, 0],
    [0, 2, 0],
    [-4, 2, 0],
  ]) {
    loftA.push(await point('loft-A', coordinates))
  }
  for (const coordinates of [
    [-4, 0, 2],
    [0, 0, 2],
    [0, 2, 2],
    [-4, 2, 2],
  ]) {
    loftB.push(await point('loft-B', coordinates))
  }

  const sweepProfile = []
  for (const coordinates of [
    [2, -1, 0],
    [4, -1, 0],
    [4, 1, 0],
    [2, 1, 0],
  ]) {
    sweepProfile.push(await point('sweep-profile', coordinates))
  }
  const sweepPath = []
  for (const coordinates of [
    [3, 0, 0],
    [3, 0, 3],
    [5, 0, 3],
  ]) {
    sweepPath.push(await point('sweep-path', coordinates))
  }

  const patchCorners = [
    [-4, -4, 0],
    [0, -4, 0],
    [0, -2, 0],
    [-4, -2, 0],
  ]
  const patchPoints = []
  for (const corner of patchCorners) patchPoints.push(await point('patch-corner', corner))
  for (const corner of patchCorners) patchPoints.push(await point('patch-corner', corner))

  return { revolveProfile, loftA, loftB, sweepProfile, sweepPath, patchPoints }
}

const child = startServer()
note(`演示服务 PID=${child.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)

let browser = null
let page = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  const stateResponse = await waitForServer()
  expect(stateResponse.status === 200, '演示服务与三维内核就绪', String(stateResponse.status))

  const base = await buildPoints()
  const BASE_POINTS = 26
  note(`底稿点：旋转 ${base.revolveProfile.join(',')}；放样 A ${base.loftA.join(',')}；放样 B ${base.loftB.join(',')}`)

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url })
    }
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state())).loaded === true,
    '几何会话加载',
  )
  await waitUntil(
    async () =>
      (await page.evaluate(() => window.__cad3dGeo.solidState())).kernel?.ready === true,
    '三维内核就绪',
  )

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const objects = async () => (await geoState()).document?.objects ?? []
  const countOf = async () => (await objects()).length
  const objectOf = async (id) => (await objects()).find((object) => object.id === id)
  const depthOf = async () => (await geoState()).history?.depth ?? 0
  const surfaceStates = () => page.evaluate(() => window.__cad3dGeo.surfaceState())
  const surfaceStateOf = async (id) => (await surfaceStates()).find((record) => record.objectId === id)
  /** 等某个文档曲面的内核 surfaceId/网格就绪（surfaceSession 的异步对账）。 */
  const waitForSurfaceKernel = (id, label) =>
    waitUntil(async () => {
      const record = await surfaceStateOf(id)
      return record?.surfaceId !== null && record?.error === null && record?.hasMesh === true
    }, label, 90000)
  const brepState = () => page.evaluate(() => window.__cad3dGeo.brepState())
  const lastBrep = async () => (await brepState()).results.at(-1) ?? null
  const solidState = () => page.evaluate(() => window.__cad3dGeo.solidState())
  const aiTools = () => page.evaluate(() => window.__cad3dGeo.aiTools())
  const callAiTool = (name, args, options) =>
    page.evaluate(
      ([toolName, toolArgs, callOptions]) =>
        window.__cad3dGeo.callAiTool(toolName, toolArgs, callOptions),
      [name, args ?? {}, options],
    )
  const undo = () => page.evaluate(() => window.__cad3dGeo.session.undo())
  const screenshot = async (name) => {
    const path = resolve(SCREENSHOT_DIR, name)
    await page.screenshot({ path })
    note(`截图 ${path}`)
  }
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })

  await waitUntil(async () => (await countOf()) === BASE_POINTS, 'UI 同步 26 个底稿点')
  note('页面已加载：三维视口 + 几何面板 + 26 个底稿点')

  /* ───────── ① 工具表：52 条、名称/impact ───────── */
  const tools = await aiTools()
  const toolNames = tools.map((tool) => tool.name)
  const impactOf = (name) => tools.find((tool) => tool.name === name)?.impact
  const requiredOf = (name) => tools.find((tool) => tool.name === name)?.required ?? []
  expect(Array.isArray(tools), 'aiTools() 返回数组')
  expect(tools.length === 52, '工具表 52 条（43 + 阶段 3 的 9 条）', String(tools.length))
  expect(
    toolNames.every((name) => typeof name === 'string' && name.startsWith('cad.')),
    '工具表全部以 cad. 命名',
  )
  const phaseTwoTools = [
    'cad.create_planar_surface',
    'cad.create_revolve_surface',
    'cad.create_loft_surface',
    'cad.create_sweep_surface',
    'cad.create_patch_surface',
    'cad.sew_surfaces',
    'cad.trim_surface',
    'cad.fillet_body',
    'cad.chamfer_body',
    'cad.shell_body',
    'cad.offset_body',
    'cad.thicken_body',
    'cad.section_bodies',
    'cad.list_bodies',
  ]
  expect(
    phaseTwoTools.every((name) => toolNames.includes(name)),
    '阶段 2 的 14 条新工具全部在册',
    phaseTwoTools.filter((name) => !toolNames.includes(name)).join(',') || 'all',
  )
  expect(
    phaseTwoTools.filter((name) => name !== 'cad.list_bodies').every(
      (name) => impactOf(name) === 'reversible',
    ),
    '阶段 2 写工具 impact=reversible（B-rep 结果不写文档）',
    JSON.stringify(Object.fromEntries(phaseTwoTools.map((name) => [name, impactOf(name)]))),
  )
  expect(impactOf('cad.list_bodies') === 'read', 'list_bodies impact=read')
  expect(impactOf('cad.delete_objects') === 'irreversible', 'delete_objects 仍为 irreversible')
  expect(
    requiredOf('cad.create_planar_surface').includes('origin') &&
      requiredOf('cad.create_revolve_surface').includes('angleDeg') &&
      requiredOf('cad.trim_surface').includes('keepSide') &&
      requiredOf('cad.section_bodies').includes('otherBodyId'),
    '阶段 2 关键工具 required 正确',
  )

  /* ───────── ② 曲面创建 5 种 ───────── */
  // create_planar_surface：一条批量建 3 点 + 1 面，一条 undo。
  const beforePlanar = { count: await countOf(), depth: await depthOf() }
  const planar = await callAiTool('cad.create_planar_surface', {
    origin: [30, 0, 0],
    u: [34, 0, 0],
    v: [30, 2, 0],
  })
  expect(planar.ok === true, 'create_planar_surface → ok', JSON.stringify(planar).slice(0, 200))
  const planarId = planar.value?.surfaceId
  const planarObject = await objectOf(planarId)
  expect(planarObject?.kind === 'planar-surface', `建出矩形面 ${String(planarId)}`, String(planarObject?.kind))
  expect((await countOf()) === beforePlanar.count + 4, 'create_planar_surface 增加 3 点 + 1 面')
  expect((await depthOf()) === beforePlanar.depth + 1, 'create_planar_surface 只产生一条 undo')
  const planarUndo = await undo()
  expect(planarUndo?.ok === true, 'create_planar_surface 后一条 undo 可还原')
  expect((await countOf()) === beforePlanar.count, 'undo 后对象数回到创建前')
  expect((await depthOf()) === beforePlanar.depth, 'undo 后历史深度回到创建前')
  // 重新建一张矩形面继续后续验收。
  const planarAgain = await callAiTool('cad.create_planar_surface', {
    origin: [30, 0, 0],
    u: [34, 0, 0],
    v: [30, 2, 0],
  })
  expect(planarAgain.ok === true, 'create_planar_surface（重建）→ ok')
  const planarSurfaceId = planarAgain.value?.surfaceId
  // 内核就绪：surfaceId / 面积 8 / mesh（与面板/视口同一份会话）。
  await waitForSurfaceKernel(planarSurfaceId, '矩形面内核 surfaceId/网格就绪')
  const planarState = await surfaceStateOf(planarSurfaceId)
  expect(typeof planarState?.surfaceId === 'string', '矩形面有内核 surfaceId', String(planarState?.surfaceId))
  expect(approx(planarState?.area, 8), '矩形面内核面积 = 8', String(planarState?.area))
  expect(planarState?.hasMesh === true, '矩形面内核网格就绪')

  // create_revolve_surface：180° → π 弧度。
  const beforeRevolve = { count: await countOf(), depth: await depthOf() }
  const revolve = await callAiTool('cad.create_revolve_surface', {
    profile: base.revolveProfile,
    axisOrigin: [0, 10, 0],
    axisDirection: [0, 0, 1],
    angleDeg: 180,
  })
  expect(revolve.ok === true, 'create_revolve_surface → ok', JSON.stringify(revolve).slice(0, 200))
  const revolveId = revolve.value?.surfaceId
  const revolveObject = await objectOf(revolveId)
  expect(revolveObject?.kind === 'revolve-surface', `建出旋转面 ${String(revolveId)}`, String(revolveObject?.kind))
  expect(approx(revolveObject?.angle, Math.PI), '旋转面角度 180° 存为 π 弧度', String(revolveObject?.angle))
  expect((await countOf()) === beforeRevolve.count + 1, '旋转面只新增 1 个文档对象')
  expect((await depthOf()) === beforeRevolve.depth + 1, '旋转面只产生一条 undo')
  await waitForSurfaceKernel(revolveId, '旋转面内核 surfaceId/网格就绪')
  expect((await surfaceStateOf(revolveId))?.error === null, '旋转面无内核错误', JSON.stringify(await surfaceStateOf(revolveId)))

  // create_loft_surface：两个 4×2 截面。
  const beforeLoft = { count: await countOf(), depth: await depthOf() }
  const loft = await callAiTool('cad.create_loft_surface', {
    sections: [base.loftA, base.loftB],
  })
  expect(loft.ok === true, 'create_loft_surface → ok', JSON.stringify(loft).slice(0, 200))
  const loftId = loft.value?.surfaceId
  const loftObject = await objectOf(loftId)
  expect(loftObject?.kind === 'loft-surface', `建出放样面 ${String(loftId)}`, String(loftObject?.kind))
  expect(
    Array.isArray(loftObject?.sections) &&
      loftObject.sections.length === 2 &&
      loftObject.sections[0].length === 4,
    '放样面写入 2 个 4 点截面',
    JSON.stringify(loftObject?.sections),
  )
  expect((await countOf()) === beforeLoft.count + 1, '放样面只新增 1 个文档对象')
  expect((await depthOf()) === beforeLoft.depth + 1, '放样面只产生一条 undo')
  await waitForSurfaceKernel(loftId, '放样面内核 surfaceId/网格就绪')
  expect((await surfaceStateOf(loftId))?.error === null, '放样面无内核错误', JSON.stringify(await surfaceStateOf(loftId)))

  // create_sweep_surface：2×2 截面沿 L 形路径。
  const beforeSweep = { count: await countOf(), depth: await depthOf() }
  const sweep = await callAiTool('cad.create_sweep_surface', {
    profile: base.sweepProfile,
    path: base.sweepPath,
  })
  expect(sweep.ok === true, 'create_sweep_surface → ok', JSON.stringify(sweep).slice(0, 200))
  const sweepId = sweep.value?.surfaceId
  const sweepObject = await objectOf(sweepId)
  expect(sweepObject?.kind === 'sweep-surface', `建出扫掠面 ${String(sweepId)}`, String(sweepObject?.kind))
  expect((await countOf()) === beforeSweep.count + 1, '扫掠面只新增 1 个文档对象')
  expect((await depthOf()) === beforeSweep.depth + 1, '扫掠面只产生一条 undo')
  await waitForSurfaceKernel(sweepId, '扫掠面内核 surfaceId/网格就绪')
  expect((await surfaceStateOf(sweepId))?.error === null, '扫掠面无内核错误', JSON.stringify(await surfaceStateOf(sweepId)))

  // create_patch_surface：4 条边界、8 个点。
  const beforePatch = { count: await countOf(), depth: await depthOf() }
  // 四条边界必须首尾相接；相邻边界复用同一坐标的另一个点 id（p172b 的同一构造）。
  const patchPoints = base.patchPoints
  const patch = await callAiTool('cad.create_patch_surface', {
    boundaries: [
      [patchPoints[0], patchPoints[1]],
      [patchPoints[5], patchPoints[2]],
      [patchPoints[6], patchPoints[3]],
      [patchPoints[7], patchPoints[4]],
    ],
  })
  expect(patch.ok === true, 'create_patch_surface → ok', JSON.stringify(patch).slice(0, 200))
  const patchId = patch.value?.surfaceId
  const patchObject = await objectOf(patchId)
  expect(patchObject?.kind === 'patch-surface', `建出补面 ${String(patchId)}`, String(patchObject?.kind))
  expect(
    Array.isArray(patchObject?.boundaries) &&
      patchObject.boundaries.length === 4 &&
      patchObject.boundaries.every((boundary) => boundary.length >= 2),
    '补面写入 4 条边界',
    JSON.stringify(patchObject?.boundaries),
  )
  expect((await countOf()) === beforePatch.count + 1, '补面只新增 1 个文档对象')
  expect((await depthOf()) === beforePatch.depth + 1, '补面只产生一条 undo')
  await waitForSurfaceKernel(patchId, '补面内核 surfaceId/网格就绪')
  expect((await surfaceStateOf(patchId))?.error === null, '补面无内核错误', JSON.stringify(await surfaceStateOf(patchId)))

  // 错误：三点共线在客户端拒绝（零写入）。
  const beforeBadPlanar = await countOf()
  const badPlanar = await callAiTool('cad.create_planar_surface', {
    origin: [0, 0, 0],
    u: [1, 0, 0],
    v: [2, 0, 0],
  })
  expect(
    badPlanar.ok === false && /共线|长度不足/.test(badPlanar.error),
    'create_planar_surface 共线三点可操作拒绝',
    String(badPlanar.error),
  )
  expect((await countOf()) === beforeBadPlanar, '共线三点不写文档')

  await page.evaluate(() => window.__cad3dGeo.zoomExtents?.())
  await wait(400)
  await screenshot('p202-01-surfaces.png')
  await clearToasts()

  /* ───────── ③ 曲面编辑：缝合 / 修剪 ───────── */
  // 两张共边 4×2 矩形面（沿 y=2 相接），缝合后面积 16、2 面。
  const sewA = await callAiTool('cad.create_planar_surface', {
    origin: [40, 0, 0],
    u: [44, 0, 0],
    v: [40, 2, 0],
  })
  expect(sewA.ok === true, '创建缝合曲面 A → ok')
  const sewB = await callAiTool('cad.create_planar_surface', {
    origin: [40, 2, 0],
    u: [44, 2, 0],
    v: [40, 4, 0],
  })
  expect(sewB.ok === true, '创建缝合曲面 B → ok')
  const sewSurfaceIds = [sewA.value?.surfaceId, sewB.value?.surfaceId]
  expect(
    sewSurfaceIds.every((id) => typeof id === 'string'),
    '两个缝合曲面文档 id 可用',
    sewSurfaceIds.join(','),
  )
  const beforeSewResults = (await brepState()).results.length
  const sew = await callAiTool('cad.sew_surfaces', { objectIds: sewSurfaceIds })
  expect(sew.ok === true, 'sew_surfaces → ok', JSON.stringify(sew).slice(0, 240))
  expect(typeof sew.value?.brepId === 'string' && sew.value.brepId.startsWith('brep-'), '缝合返回 brepId', String(sew.value?.brepId))
  expect(approx(sew.value?.area, 16), '缝合结果面积 = 16', String(sew.value?.area))
  expect(sew.value?.faceCount === 2, '缝合结果 2 面', String(sew.value?.faceCount))
  expect(sew.value?.valid === true, '缝合结果 valid', String(sew.value?.valid))
  await waitUntil(async () => (await brepState()).results.length === beforeSewResults + 1, '缝合结果写入 brep 会话')
  const sewResult = await lastBrep()
  expect(sewResult?.kind === 'sew', '缝合结果 kind=sew', String(sewResult?.kind))
  expect(sewResult?.sourceSurfaceIds?.length === 2, '缝合结果记录 2 个源曲面', JSON.stringify(sewResult?.sourceSurfaceIds))
  expect(sewResult?.hasMesh === true, '缝合结果有显示网格', String(sewResult?.hasMesh))
  expect((await brepState()).displayMode === 'result', '缝合后默认显示「结果」')
  expect((await brepState()).selectedBrepId === sew.value?.brepId, '缝合结果被选中')
  expect((await solidState()).bodies.length === 0, '缝合不产生三维实体（结果只在 brep 会话）')

  // 修剪：4×4 矩形面，CPlane x=52 / +X，保留正侧 → 面积 8。
  const trimSurface = await callAiTool('cad.create_planar_surface', {
    origin: [50, 0, 0],
    u: [54, 0, 0],
    v: [50, 4, 0],
  })
  expect(trimSurface.ok === true, '创建待修剪曲面 → ok')
  const trimSurfaceId = trimSurface.value?.surfaceId
  await page.evaluate(() =>
    window.__cad3dGeo.setCPlane({
      origin: [52, 0, 0],
      xAxis: [0, 1, 0],
      yAxis: [0, 0, 1],
    }),
  )
  const cplane = await page.evaluate(() => window.__cad3dGeo.cplane())
  expect(
    approx(cplane?.normal?.[0], 1) && approx(cplane?.normal?.[1], 0) && approx(cplane?.normal?.[2], 0),
    'CPlane 法向切到 +X',
    JSON.stringify(cplane?.normal),
  )
  const beforeTrimResults = (await brepState()).results.length
  const trim = await callAiTool('cad.trim_surface', {
    objectId: trimSurfaceId,
    offset: 0,
    keepSide: 'positive',
  })
  expect(trim.ok === true, 'trim_surface → ok', JSON.stringify(trim).slice(0, 240))
  expect(approx(trim.value?.area, 8), '修剪结果面积 = 8', String(trim.value?.area))
  expect(trim.value?.faceCount === 1, '修剪结果 1 面', String(trim.value?.faceCount))
  expect(trim.value?.valid === true, '修剪结果 valid', String(trim.value?.valid))
  await waitUntil(async () => (await brepState()).results.length === beforeTrimResults + 1, '修剪结果写入 brep 会话')
  const trimResult = await lastBrep()
  expect(trimResult?.kind === 'trim', '修剪结果 kind=trim', String(trimResult?.kind))
  expect(trimResult?.hasMesh === true, '修剪结果有显示网格')
  expect((await objectOf(trimSurfaceId))?.kind === 'planar-surface', '修剪不修改源曲面（仍在文档里）')

  const badSide = await callAiTool('cad.trim_surface', {
    objectId: trimSurfaceId,
    offset: 0,
    keepSide: 'middle',
  })
  expect(
    badSide.ok === false && /保留侧/.test(badSide.error),
    'trim_surface 非法 keepSide 可操作拒绝',
    String(badSide.error),
  )
  const badOffset = await callAiTool('cad.trim_surface', {
    objectId: trimSurfaceId,
    offset: 60,
    keepSide: 'positive',
  })
  expect(
    badOffset.ok === false && /±50/.test(badOffset.error),
    'trim_surface 越界 offset 可操作拒绝',
    String(badOffset.error),
  )

  await screenshot('p202-02-sew-trim.png')
  await clearToasts()

  /* ───────── ④ B-rep 6 种（bodyId 来自实体会话） ───────── */
  const first = await postJson('/api/solid/create', {
    kind: 'box',
    size: [1, 1, 1],
    position: [0, 0, 0],
  })
  expect(first.status === 200 && first.json?.ok === true, 'API 创建实体 1（原点）', first.text.slice(0, 160))
  const second = await postJson('/api/solid/create', {
    kind: 'box',
    size: [1, 1, 1],
    position: [0.5, 0, 0],
  })
  expect(second.status === 200 && second.json?.ok === true, 'API 创建实体 2（x=0.5）', second.text.slice(0, 160))
  const bodyId = first.json?.bodyId
  const otherBodyId = second.json?.bodyId
  expect(typeof bodyId === 'string' && typeof otherBodyId === 'string', '两个 bodyId 可用', `${bodyId},${otherBodyId}`)
  await page.evaluate(async () => {
    await window.__cad3dGeo.solidSession.refreshStatus()
    await window.__cad3dGeo.solidSession.syncExistingBodies()
  })
  await waitUntil(async () => (await solidState()).bodies.length === 2, 'UI 同步 2 个实体')

  const listed = await callAiTool('cad.list_bodies')
  expect(listed.ok === true, 'list_bodies → ok', JSON.stringify(listed).slice(0, 200))
  expect(listed.value?.count === 2, 'list_bodies 列出 2 个实体', String(listed.value?.count))
  expect(
    JSON.stringify(listed.value?.bodies?.map((body) => body.bodyId)) === JSON.stringify([bodyId, otherBodyId]),
    'list_bodies 的 bodyId 与内核一致',
    JSON.stringify(listed.value?.bodies),
  )

  const fillet = await callAiTool('cad.fillet_body', { bodyId, radius: 0.1 })
  expect(fillet.ok === true, 'fillet_body → ok', JSON.stringify(fillet).slice(0, 200))
  expect(approx(fillet.value?.volume, 0.975587, 1e-5), '圆角体积 0.975587', String(fillet.value?.volume))
  expect(fillet.value?.faceCount === 26, '圆角 26 面', String(fillet.value?.faceCount))
  expect(fillet.value?.valid === true, '圆角结果 valid')
  expect(typeof fillet.value?.area === 'number', '圆角结果有面积', String(fillet.value?.area))
  await waitUntil(async () => (await lastBrep())?.kind === 'fillet', '圆角结果写入 brep 会话')
  const filletRecord = await lastBrep()
  expect(filletRecord?.sourceBodyId === bodyId, '圆角结果记录源实体', String(filletRecord?.sourceBodyId))
  expect(filletRecord?.hasMesh === true, '圆角结果有显示网格')

  const chamfer = await callAiTool('cad.chamfer_body', { bodyId, distance: 0.1 })
  expect(chamfer.ok === true, 'chamfer_body → ok', JSON.stringify(chamfer).slice(0, 200))
  expect(approx(chamfer.value?.volume, 0.945333, 1e-5), '倒角体积 0.945333', String(chamfer.value?.volume))
  expect(chamfer.value?.faceCount === 26, '倒角 26 面', String(chamfer.value?.faceCount))
  expect(chamfer.value?.valid === true, '倒角结果 valid')

  const shell = await callAiTool('cad.shell_body', {
    bodyId,
    thickness: 0.05,
    faceIds: [0],
  })
  expect(shell.ok === true, 'shell_body（开口面）→ ok', JSON.stringify(shell).slice(0, 200))
  expect(shell.value?.faceCount === 11, '开口抽壳 11 面', String(shell.value?.faceCount))
  expect(shell.value?.valid === true, '抽壳结果 valid')
  expect(typeof shell.value?.volume === 'number' && shell.value.volume > 0, '抽壳体积为正数', String(shell.value?.volume))

  const offset = await callAiTool('cad.offset_body', { bodyId, distance: 0.1 })
  expect(offset.ok === true, 'offset_body → ok', JSON.stringify(offset).slice(0, 200))
  expect(approx(offset.value?.volume, 1.6984365737320355, 1e-9), '偏移体体积 1.6984', String(offset.value?.volume))
  expect(offset.value?.faceCount === 26, '偏移体 26 面', String(offset.value?.faceCount))
  expect(offset.value?.valid === true, '偏移体结果 valid')

  const beforeThicken = (await brepState()).results.length
  const thicken = await callAiTool('cad.thicken_body', { bodyId, thickness: 0.1 })
  expect(thicken.ok === false, 'thicken_body 对实体失败（内核 422）', JSON.stringify(thicken).slice(0, 200))
  expect(
    /thicken 需要面\/壳体/.test(thicken.error),
    'thicken 失败原文透传',
    String(thicken.error),
  )
  expect((await brepState()).results.length === beforeThicken, 'thicken 失败不产生假结果')

  const beforeSection = (await brepState()).results.length
  const section = await callAiTool('cad.section_bodies', { bodyId, otherBodyId })
  expect(section.ok === true, 'section_bodies → ok', JSON.stringify(section).slice(0, 200))
  expect(section.value?.faceCount === 0, '截面 0 面（纯边）', String(section.value?.faceCount))
  expect(section.value?.valid === true, '截面结果 valid')
  expect(Object.hasOwn(section.value ?? {}, 'volume') === false, '截面没有体积（不补 0）', JSON.stringify(section.value))
  await waitUntil(async () => (await lastBrep())?.kind === 'section', '截面结果写入 brep 会话')
  const sectionRecord = await lastBrep()
  expect(sectionRecord?.edgeCount === 12, '截面 12 条交线', String(sectionRecord?.edgeCount))
  expect(sectionRecord?.hasMesh === true, '截面结果有显示网格')

  const badBody = await callAiTool('cad.fillet_body', { bodyId: 'body-999', radius: 0.1 })
  expect(
    badBody.ok === false && /不存在/.test(badBody.error),
    'fillet_body 不存在的 bodyId 可操作拒绝',
    String(badBody.error),
  )
  expect((await solidState()).bodies.length === 2, 'B-rep 结果不替换源实体（仍是 2 个）')
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.brepObjectCount())) >= 1,
    'B-rep 结果绘制成视口 overlay',
  )
  expect(
    (await page.evaluate(() => window.__cad3dGeo.brepObjectCount())) === 1,
    '视口只画当前选中的 1 个 B-rep 结果',
  )

  await screenshot('p202-03-brep.png')
  await clearToasts()

  /* ───────── ⑤ 控制台 ───────── */
  // 预期内的 HTTP 失败：thicken 的 422（原文透传验收）、不存在的 body 是本地拒绝、
  // 未装配能力探针 503、静态资源/favicon 404。
  const expectedConsole = (entry) =>
    /(400 \(Bad Request\)|409 \(Conflict\)|422 \(Unprocessable|503 \(Service Unavailable\)|401 \(Unauthorized\)|404 \(Not Found\))/.test(
      entry.text,
    ) || entry.url.includes('favicon')
  const unexpectedConsoleErrors = consoleErrors.filter((entry) => !expectedConsole(entry))
  note(
    `控制台 error ${consoleErrors.length} 条（预期 ${consoleErrors.length - unexpectedConsoleErrors.length}）：` +
      JSON.stringify(consoleErrors.slice(0, 5)),
  )
  expect(
    unexpectedConsoleErrors.length === 0 && pageErrors.length === 0,
    '控制台 0 非预期 error / 0 pageerror',
    JSON.stringify({ console: unexpectedConsoleErrors.slice(0, 3), page: pageErrors.slice(0, 3) }),
  )
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (page !== null) {
    try {
      await page.evaluate(() => {
        for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
      })
    } catch {
      // 页面可能已崩溃。
    }
  }
  if (browser !== null) await browser.close().catch(() => {})
  child.child.kill('SIGTERM')
  await wait(500)
  child.child.kill('SIGKILL')
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
const summary = [
  `断言：${checks.length} 个，PASS ${passed}，FAIL ${failed}`,
  fatal === null && failed === 0
    ? '结果：通过'
    : `结果：失败（${fatal instanceof Error ? fatal.message : String(fatal)}；FAIL ${failed}）`,
  `服务端日志：${child.lines.length} 行`,
]
for (const line of summary) note(line)
writeFileSync(
  LOG_PATH,
  `# P202 AI 可调用 CAD 工具（阶段 2：曲面 + B-rep）真机验收（${new Date().toISOString()}）\n\n` +
    `端口 ${PORT}；DATA_DIR ${DATA_DIR}；BIO_PROFILE=arch-scheme\n\n` +
    `${log.join('\n')}\n`,
)
console.log(`日志写入 ${LOG_PATH}`)

// 子进程（演示服务）与 headless 浏览器可能仍有句柄；日志已落盘，直接给出退出码。
process.exit(failed > 0 || fatal !== null ? 1 : 0)
