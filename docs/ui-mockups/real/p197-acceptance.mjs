/**
 * P197 真机验收：Rhino 式 Osnap 全类型 + 单次捕捉 + 捕捉半径/类型设置。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p197-acceptance.mjs
 *
 * 自起演示服务（端口 5262，隔离 /tmp/p197-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 16 点 + 2 线 + 1 圆 + 1 椭圆 + 1 样条 + 1 多段线 + 1 线 + 1 网格；
 *  ② hover 逐个命中：端点 / 交点 / 点 / 顶点 / 节点 / 象限 / 中心 / 中点 /
 *     垂足 / 切点 / 最近点，断言标记文字与命中坐标；
 *  ③ 捕捉设置对话框（data-geo-dialog="snap-settings"）：12 个类型勾选框 + 半径；
 *     改半径 20、关掉切点 → 立即生效；切点位置不再命中「切点」；
 *  ④ 半径 20 在 15 px 外仍命中中点；半径 5 同样位置落空（命中范围变化）；
 *  ⑤ 拾取命令中捕捉中点 → 在 (5,0,0) 建构造点（拾取后坐标断言）；
 *  ⑥ 单次捕捉：状态栏「捕捉：开（单次）」+ 半径；点端点选中 pt-2 后自动关闭；
 *  ⑦ 0 pageerror / 0 非预期 console error；截图写 /tmp/p197-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P197_PORT ?? 5262)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p197-arch-data'
const WORKSPACE_DIR = '/tmp/p197-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p197-verify-log.txt')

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
const approxPoint = (actual, expected, tolerance = 1e-3) =>
  Array.isArray(actual) &&
  expected.length <= actual.length &&
  expected.every((value, axis) => approx(actual[axis], value, tolerance))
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

/** 1×1×1 立方体（单位网格；法向由页面 computeVertexNormals 补）。 */
function cubeMesh(offset = [0, 0, 0]) {
  const positions = [
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ].map((value, index) => value + offset[index % 3])
  const indices = [
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ]
  const positionBytes = Buffer.alloc(positions.length * 4)
  positions.forEach((value, index) => positionBytes.writeFloatLE(value, index * 4))
  const indexBytes = Buffer.alloc(indices.length * 4)
  indices.forEach((value, index) => indexBytes.writeUInt32LE(value, index * 4))
  return {
    positionsBase64: positionBytes.toString('base64'),
    indicesBase64: indexBytes.toString('base64'),
  }
}

/** 圆外一点到圆的一个切点（与 geo-snap.tangentPointsFromPoint 同一公式，验收复核用）。 */
function circleTangentPoint(center, radius, reference) {
  const x = (reference[0] - center[0]) / radius
  const y = (reference[1] - center[1]) / radius
  const squared = x * x + y * y
  const root = Math.sqrt(squared - 1)
  const baseX = x / squared
  const baseY = y / squared
  const offsetX = (-y * root) / squared
  const offsetY = (x * root) / squared
  return [
    center[0] + radius * (baseX + offsetX),
    center[1] + radius * (baseY + offsetY),
    0,
  ]
}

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
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

let browser = null
let page = null
let fatal = null
let server = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪')

  /* ───────── ① API 造夹具 ───────── */
  const pointSpecs = [
    [0, 0, 0], // pt-1 线 A 起点
    [10, 0, 0], // pt-2 线 A 终点
    [4, -2, 0], // pt-3 线 B 起点
    [4, 2, 0], // pt-4 线 B 终点
    [0, 10, 0], // pt-5 圆心（半径 4）
    [0, 20, 0], // pt-6 样条拟合点 1
    [2, 23, 0], // pt-7 样条拟合点 2（节点）
    [4, 20, 0], // pt-8 样条拟合点 3
    [-6, 0, 0], // pt-9 多段线起点
    [-6, 4, 0], // pt-10 多段线内部顶点
    [-2, 4, 0], // pt-11 多段线终点
    [-10, 10, 0], // pt-12 独立点
    [10, 20, 0], // pt-13 切点参考点
    [-18, -6, 0], // pt-14 线 C 起点
    [-8, -6, 0], // pt-15 线 C 终点
    [20, 10, 0], // pt-16 椭圆中心
    [-15.5, 10, 0], // pt-17 垂足参考点
  ]
  const createdPoints = await postJson('/api/geo/objects/batch', {
    objects: pointSpecs.map((point) => ({ kind: 'point', point })),
  })
  const pointIds = (createdPoints.json?.document?.objects ?? []).map((object) => object.id)
  expect(
    createdPoints.status === 200 && pointIds.length === pointSpecs.length,
    'API 创建 17 个点',
    `${createdPoints.status}/${pointIds.length}`,
  )
  const createdCurves = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'line', start: pointIds[0], end: pointIds[1] },
      { kind: 'line', start: pointIds[2], end: pointIds[3] },
      { kind: 'circle', center: pointIds[4], normal: [0, 0, 1], radius: 4 },
      { kind: 'spline', fitPoints: [pointIds[5], pointIds[6], pointIds[7]], closed: false },
      { kind: 'polyline', points: [pointIds[8], pointIds[9], pointIds[10]], closed: false },
      { kind: 'line', start: pointIds[13], end: pointIds[14] },
      {
        kind: 'ellipse',
        center: pointIds[15],
        normal: [0, 0, 1],
        majorRadius: 4,
        minorRadius: 2,
        rotation: 0,
      },
      { kind: 'mesh', ...cubeMesh([16, 20, 0]) },
    ],
  })
  const curveObjects = createdCurves.json?.document?.objects ?? []
  const newCurveObjects = curveObjects.filter((object) => pointIds.includes(object.id) === false)
  expect(
    createdCurves.status === 200 && newCurveObjects.length === 8,
    'API 创建 2 线 + 圆 + 椭圆 + 样条 + 多段线 + 线 + 网格',
    `${createdCurves.status}/${newCurveObjects.length}`,
  )
  expect(
    curveObjects.length === pointSpecs.length + 8,
    '文档共 25 个对象（17 点 + 8 曲线/网格）',
    String(curveObjects.length),
  )
  const objectIds = curveObjects.map((object) => object.id)
  note(`对象：${objectIds.join(', ')}`)

  /* ───────── ② 打开页面 ───────── */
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
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const snapState = () => page.evaluate(() => window.__cad3dGeo.snapState())
  const snapInfo = () => page.evaluate(() => window.__cad3dGeo.snapInfo())
  const projectWorld = (point) =>
    page.evaluate((target) => window.__cad3dGeo.projectPoint(target), point)
  const setSnapRadius = (px) =>
    page.evaluate((value) => window.__cad3dGeo.setSnapRadius(value), px)
  const setSnapType = (type, on) =>
    page.evaluate(([name, enabled]) => window.__cad3dGeo.setSnapType(name, enabled), [type, on])
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const objectOf = (id) =>
    page.evaluate(
      (objectId) => window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId),
      id,
    )
  const documentObjects = async () => (await geoState()).document.objects
  const pointObjects = async () => (await documentObjects()).filter((object) => object.kind === 'point')
  const snapMarkerLabel = () =>
    page.locator('.bio-cad3d-snap-label').innerText().catch(() => '')

  /** 世界坐标 → 页面坐标并移动真实鼠标；返回这次 hover 的 snapInfo。 */
  async function hoverWorld(point, label) {
    const target = await projectWorld(point)
    if (target === null) throw new Error(`投影失败：${label}`)
    await page.mouse.move(target.x, target.y, { steps: 3 })
    await wait(140)
    return { target, info: await snapInfo() }
  }

  async function expectSnap(type, world, label) {
    const { target, info } = await hoverWorld(world, label)
    expect(info?.hit?.type === type, `${label}：命中 ${type}`, JSON.stringify(info?.hit))
    return { target, info }
  }

  /** 世界坐标处点击一次（设置垂足/切点参考点），返回点击后的 snapInfo。 */
  async function clickWorld(point, label) {
    const target = await projectWorld(point)
    if (target === null) throw new Error(`投影失败：${label}`)
    await page.mouse.move(target.x, target.y, { steps: 3 })
    await wait(120)
    await page.mouse.click(target.x, target.y)
    await wait(220)
    return snapInfo()
  }

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(async () => (await documentObjects()).length === 25, 'UI 同步 25 个对象')
  await page.evaluate(() => window.__cad3dGeo.setView('top'))
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(400)

  /* ───────── ③ 默认设置与逐类型 hover ───────── */
  const defaults = await snapState()
  expect(defaults.enabled === true && defaults.radiusPx === 10, '捕捉默认开、半径 10 px', JSON.stringify({ enabled: defaults.enabled, radiusPx: defaults.radiusPx }))
  expect(
    ['endpoint', 'intersection', 'point', 'vertex', 'knot', 'quadrant', 'center', 'midpoint', 'perpendicular', 'tangent', 'nearest', 'grid'].every(
      (type) => defaults.types[type] === true,
    ),
    '12 类捕捉默认全部开启',
    JSON.stringify(defaults.types),
  )

  const endpoint = await expectSnap('endpoint', [10, 0, 0], '端点 (10,0)')
  const labelText = await snapMarkerLabel()
  expect(labelText.includes('端点'), '标记文字显示「端点」', labelText)
  expect(approxPoint(endpoint.info?.hit?.point, [10, 0, 0]), '端点坐标 (10,0,0)', JSON.stringify(endpoint.info?.hit?.point))

  const intersection = await expectSnap('intersection', [4, 0, 0], '交点 (4,0)')
  expect(
    approxPoint(intersection.info?.hit?.point, [4, 0, 0], 1e-3),
    '交点坐标近似 (4,0,0)（屏幕线段求交）',
    JSON.stringify(intersection.info?.hit?.point),
  )

  await expectSnap('point', [-10, 10, 0], '独立点 (-10,10)')
  await expectSnap('vertex', [-6, 4, 0], '多段线顶点 (-6,4)')
  await expectSnap('knot', [2, 23, 0], '样条节点 (2,23)')
  const quadrant = await expectSnap('quadrant', [4, 10, 0], '圆象限 (4,10)')
  expect(approxPoint(quadrant.info?.hit?.point, [4, 10, 0]), '象限点坐标 (4,10,0)', JSON.stringify(quadrant.info?.hit?.point))
  const ellipseQuadrant = await expectSnap('quadrant', [24, 10, 0], '椭圆象限 (24,10)')
  expect(
    approxPoint(ellipseQuadrant.info?.hit?.point, [24, 10, 0], 1e-6),
    '椭圆象限点坐标 (24,10,0)',
    JSON.stringify(ellipseQuadrant.info?.hit?.point),
  )
  await expectSnap('center', [0, 10, 0], '圆心 (0,10)')
  await expectSnap('midpoint', [5, 0, 0], '线 A 中点 (5,0)')
  await expectSnap('nearest', [2, 0, 0], '线 A 最近点 (2,0)')
  await expectSnap('vertex', [16, 20, 0], '网格顶点 (16,20)')
  await screenshot('p197-01-hover-endpoint.png')

  /* ───────── ④ 参考点（点击独立点）→ 垂足 / 切点 ───────── */
  const perpendicularReference = await clickWorld([-15.5, 10, 0], '垂足参考点 (-15.5,10)')
  expect(
    perpendicularReference?.hit === null || perpendicularReference?.hit?.type === 'point',
    '点击 (-15.5,10) 作为垂足基准',
    JSON.stringify(perpendicularReference?.hit),
  )

  const perpendicular = await expectSnap('perpendicular', [-15.5, -6, 0], '垂足 (-15.5,-6)')
  expect(
    approxPoint(perpendicular.info?.hit?.point, [-15.5, -6, 0], 1e-6),
    '垂足坐标 (-15.5,-6,0)',
    JSON.stringify(perpendicular.info?.hit?.point),
  )

  const tangentReference = await clickWorld([10, 20, 0], '切点参考点 (10,20)')
  expect(
    tangentReference?.hit === null || tangentReference?.hit?.type === 'point',
    '点击 (10,20) 作为切点基准',
    JSON.stringify(tangentReference?.hit),
  )
  const tangentPoint = circleTangentPoint([0, 10, 0], 4, [10, 20, 0])
  const tangent = await expectSnap('tangent', tangentPoint, '切点（参考点 (10,20) 到圆）')
  expect(
    approxPoint(tangent.info?.hit?.point, tangentPoint, 1e-6),
    `切点坐标 (${tangentPoint.map((value) => value.toFixed(3)).join(', ')})`,
    JSON.stringify(tangent.info?.hit?.point),
  )
  expect(
    approx(Math.hypot(tangent.info?.hit?.point?.[0] ?? 0, (tangent.info?.hit?.point?.[1] ?? 0) - 10), 4, 1e-6),
    '切点在圆上（到圆心距离 = 半径 4）',
    String(Math.hypot(tangent.info?.hit?.point?.[0] ?? 0, (tangent.info?.hit?.point?.[1] ?? 0) - 10)),
  )
  await screenshot('p197-02-tangent.png')

  /* ───────── ⑤ 捕捉设置对话框：半径 20 + 关闭切点 ───────── */
  await page.evaluate(() => window.__cad3dGeo.openSnapSettings())
  const form = page.locator('form[data-geo-dialog="snap-settings"]')
  await form.waitFor({ state: 'visible', timeout: 15000 })
  const typeCheckboxes = form.locator('input[data-geo-param^="type-"]')
  const typeCheckboxCount = await typeCheckboxes.count()
  expect(typeCheckboxCount === 12, '设置对话框有 12 个类型勾选框', String(typeCheckboxCount))
  const radiusInput = form.locator('input[data-geo-param="radius"]')
  expect((await radiusInput.count()) === 1, '设置对话框有半径输入框 data-geo-param="radius"', String(await radiusInput.count()))
  expect(
    (await form.locator('input[data-geo-param="type-tangent"]').isChecked()) === true,
    '切点勾选框默认勾选',
  )
  await radiusInput.fill('20')
  await form.locator('input[data-geo-param="type-tangent"]').uncheck()
  await screenshot('p197-03-settings.png')
  // 提交按钮在窗口 footer 里（不在 form 内），与 p169/p170 的对话框口径一致。
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').last().click()
  await waitUntil(
    async () => (await page.locator('form[data-geo-dialog="snap-settings"]').count()) === 0,
    '捕捉设置对话框保存后关闭',
  )
  const applied = await snapState()
  expect(applied.radiusPx === 20, '保存后半径立即生效为 20 px', String(applied.radiusPx))
  expect(applied.text.includes('半径 20 px'), '状态栏同步显示半径 20 px', applied.text)
  expect(applied.types.tangent === false, '保存后切点类型立即关闭', JSON.stringify(applied.types))

  // 切点关闭后同一位置只可能命中最近点（不再是「切点」）。
  const disabledTangent = await hoverWorld(tangentPoint, '关闭切点后的切点位置')
  expect(
    disabledTangent.info?.hit?.type !== 'tangent',
    '关闭切点类型后不再命中切点',
    JSON.stringify(disabledTangent.info?.hit),
  )
  expect(
    disabledTangent.info?.hit?.type === 'nearest',
    '关闭切点后同一位置退化为最近点（距离优先、同距才看类型）',
    JSON.stringify(disabledTangent.info?.hit),
  )

  /* ───────── ⑥ 半径 20 / 5 的命中范围变化 ───────── */
  // 关掉网格兜底，避免半径边界受网格吸附干扰；恢复放到最后。
  // 用线 C 的中点 (-13,-6)：它离端点和垂足都 >2 个单位。偏移方向取**屏幕垂线**
  // （视图在屏幕内是斜的，竖直偏移会沿曲线滑走，最近的命中点不再是中点）。
  await setSnapType('grid', false)
  const midpointTarget = await projectWorld([-13, -6, 0])
  const lineCStart = await projectWorld([-18, -6, 0])
  const lineCEnd = await projectWorld([-8, -6, 0])
  const screenDirection = { x: lineCEnd.x - lineCStart.x, y: lineCEnd.y - lineCStart.y }
  const directionLength = Math.hypot(screenDirection.x, screenDirection.y)
  const offsetDirection = {
    x: -screenDirection.y / directionLength,
    y: screenDirection.x / directionLength,
  }
  const offsetPointer = {
    x: midpointTarget.x + offsetDirection.x * 15,
    y: midpointTarget.y + offsetDirection.y * 15,
  }
  await page.mouse.move(midpointTarget.x + 40, midpointTarget.y + 40, { steps: 2 })
  await wait(80)
  await page.mouse.move(offsetPointer.x, offsetPointer.y, { steps: 3 })
  await wait(160)
  const radius20Hit = await snapInfo()
  expect(
    radius20Hit?.hit !== null &&
      (radius20Hit?.hit?.type === 'midpoint' || radius20Hit?.hit?.type === 'nearest'),
    '半径 20 px：偏移 15 px 仍命中中点/最近点',
    JSON.stringify(radius20Hit?.hit),
  )
  await screenshot('p197-04-radius20.png')

  await setSnapRadius(5)
  const radius5State = await snapState()
  expect(radius5State.radiusPx === 5, '半径改为 5 px', String(radius5State.radiusPx))
  expect(radius5State.text.includes('半径 5 px'), '状态栏同步显示半径 5 px', radius5State.text)
  await page.mouse.move(midpointTarget.x + 40, midpointTarget.y + 40, { steps: 2 })
  await wait(80)
  await page.mouse.move(offsetPointer.x, offsetPointer.y, { steps: 3 })
  await wait(160)
  const radius5Hit = await snapInfo()
  expect(
    radius5Hit?.hit === null,
    '半径 5 px：同一偏移位置落空（命中范围变小）',
    JSON.stringify(radius5Hit?.hit),
  )

  // 恢复默认设置（半径 10、切点/网格重新开启）。
  await setSnapRadius(10)
  await setSnapType('tangent', true)
  await setSnapType('grid', true)
  const restored = await snapState()
  expect(
    restored.radiusPx === 10 && restored.types.tangent === true && restored.types.grid === true,
    '恢复半径 10 px、切点/网格开启',
    JSON.stringify({ radiusPx: restored.radiusPx, tangent: restored.types.tangent, grid: restored.types.grid }),
  )
  const tangentAgain = await expectSnap('tangent', tangentPoint, '恢复后切点再次命中')
  expect(tangentAgain.info?.hit?.type === 'tangent', '恢复切点类型后命中切点', JSON.stringify(tangentAgain.info?.hit))

  /* ───────── ⑦ 拾取命令中捕捉中点 → 建构造点（坐标断言） ───────── */
  const beforeObjects = (await documentObjects()).length
  await page.locator('[data-command="cad3d.geo.line"]').first().click()
  await waitUntil(
    async () => (await page.locator('canvas.bio-cad3d-canvas.bio-cad3d-picking').count()) === 1,
    '直线拾取模式激活',
  )
  const midpointForPick = await projectWorld([5, 0, 0])
  await page.mouse.move(midpointForPick.x, midpointForPick.y, { steps: 3 })
  await wait(140)
  const pickHover = await snapInfo()
  expect(pickHover?.hit?.type === 'midpoint', '拾取命令中 hover 命中中点', JSON.stringify(pickHover?.hit))
  await page.mouse.click(midpointForPick.x, midpointForPick.y)
  const createdPoint = await waitUntil(async () => {
    const objects = await documentObjects()
    if (objects.length !== beforeObjects + 1) return null
    return objects.find(
      (object) =>
        object.kind === 'point' &&
        Array.isArray(object.point) &&
        approx(object.point[0], 5) &&
        approx(object.point[1], 0) &&
        approx(object.point[2], 0),
    )
  }, '捕捉中点后创建构造点 (5,0,0)')
  expect(createdPoint !== undefined && createdPoint.id !== undefined, '拾取后坐标断言：在 (5,0,0) 建构造点', JSON.stringify(createdPoint?.point))
  await page.keyboard.press('Escape')
  await wait(200)
  expect(
    (await page.locator('canvas.bio-cad3d-canvas.bio-cad3d-picking').count()) === 0,
    'Esc 取消直线拾取模式',
  )

  /* ───────── ⑧ 单次捕捉：命中一次后自动关闭 ───────── */
  const armed = await page.evaluate(() => window.__cad3dGeo.armSnapOneShot())
  expect(armed.oneShot === true && armed.enabled === true, '单次捕捉已开启（全局同步开启）', JSON.stringify({ enabled: armed.enabled, oneShot: armed.oneShot }))
  expect(
    armed.text.includes('捕捉：开') && armed.text.includes('单次') && armed.text.includes('半径 10 px'),
    '状态栏文案「捕捉：开（单次）」+ 半径',
    armed.text,
  )
  const oneShotEndpoint = await hoverWorld([10, 0, 0], '单次捕捉端点')
  expect(oneShotEndpoint.info?.hit?.type === 'endpoint', '单次捕捉 hover 命中端点', JSON.stringify(oneShotEndpoint.info?.hit))
  await page.mouse.click(oneShotEndpoint.target.x, oneShotEndpoint.target.y)
  await waitUntil(async () => (await snapState()).enabled === false, '单次捕捉命中后自动关闭')
  const consumed = await snapState()
  expect(consumed.oneShot === false && consumed.enabled === false, '单次捕捉消费后自动关闭', JSON.stringify({ enabled: consumed.enabled, oneShot: consumed.oneShot }))
  expect(consumed.text === '捕捉：关', '状态栏回到「捕捉：关」', consumed.text)
  expect((await geoState()).selectedId === pointIds[1], '点击端点选中点 pt-2（objectId 直取）', String((await geoState()).selectedId))
  expect((await snapInfo())?.hit === null, '点击后捕捉标记隐藏', JSON.stringify((await snapInfo())?.hit))

  // 恢复全局开关，供最终截图。
  await page.evaluate(() => window.__cad3dGeo.toggleSnap())
  expect((await snapState()).enabled === true, '重新开启全局捕捉', String((await snapState()).enabled))

  /* ───────── ⑨ 收尾：控制台与截图 ───────── */
  for (const entry of consoleErrors) note(`CONSOLE ${entry.url} ${entry.text}`)
  const unexpectedConsole = consoleErrors.filter(({ text, url }) => {
    if (/favicon|Download the React DevTools/.test(text)) return false
    if (/status of 503/.test(text) && /\/api\/(surface|solid|mesh|brep|struct)/.test(url)) return false
    return true
  })
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.map((entry) => entry.text).join(' | '))
  await screenshot('p197-05-final.png')
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (fatal !== null && page !== null) {
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p197-failure.png') }).catch(() => {})
  }
  if (browser !== null) await Promise.race([browser.close().catch(() => {}), wait(5000)])
  if (server !== null) server.child.kill('SIGKILL')
}

const passed = checks.filter((check) => check.pass).length
const total = checks.length
const summary = [
  '# P197 真机验收（Rhino 式 Osnap 全类型 + 单次捕捉 + 半径/类型设置）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 检查项：${passed}/${total} PASS；FAIL ${total - passed}`,
  `- 运行：${fatal === null && passed === total ? '完成' : '失败'}`,
  '',
  ...log,
]
writeFileSync(LOG_PATH, `${summary.join('\n')}\n`, 'utf8')
console.log(`\n${passed}/${total} PASS；日志 ${LOG_PATH}`)
process.exit(fatal !== null || passed !== total ? 1 : 0)
