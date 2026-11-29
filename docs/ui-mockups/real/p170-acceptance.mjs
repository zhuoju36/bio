/**
 * P170/M2a 真机验收：圆 / 三点弧 / 椭圆 / 样条 + 移动点（M1b）+ OCCT shape 内核。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p170-acceptance.mjs
 *
 * 自起演示服务（端口 5230，隔离 /tmp/p170-*，BIO_PROFILE=arch-scheme），真实 HTTP + Playwright：
 *
 *  ① 几何命令 15 条（新增圆/弧/椭圆/样条/移动点）；
 *  ② 圆：拾取中心 + 半径对话框 → 12.566 m；椭圆：中心 + 长短半轴/旋转 → 14.532 m；
 *  ③ 弧：三点 → 半圆弧长 6.283 m；样条：三点 + Enter → 长度与 bio-geo 一致；
 *  ④ 移动点（中心）后引用曲线跟随；撤销恢复；
 *  ⑤ 删除被引用中心 → 409/提示引用者且零写入；
 *  ⑥ 保存/新建/打开，曲线 id/计数器稳定；
 *  ⑦ OCCT shape 内核 `/api/geo/shape/*`：face 4×2 面积 8、2 三角形/4 节点、
 *     射线命中 (2,1,0) 距离 1、edge 长 5、dispose/404；
 *  ⑧ 控制台 0 非预期 error。
 *
 * 截图 p170-01…05。日志写 p170-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'
import { curveLength } from '../../../packages/bio-geo/dist/index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P170_PORT ?? 5230)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p170-arch-data'
const WORKSPACE_DIR = '/tmp/p170-arch-workspace'
const LOG_PATH = resolve(HERE, 'p170-verify-log.txt')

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
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 20000, intervalMs = 100) {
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

async function getJson(path) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`)
  let json = null
  const text = await response.text()
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

async function postJson(path, body) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  let json = null
  const text = await response.text()
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

const serverLines = []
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
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

let browser = null
let page = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  const started = Date.now()
  let ready = false
  while (Date.now() - started < 90000) {
    try {
      const state = await getJson('/api/geo/state')
      if (state.status === 200) {
        ready = true
        break
      }
    } catch {
      // 服务未就绪。
    }
    await wait(200)
  }
  expect(ready, '演示服务已启动且 /api/geo/state 可读', String(ready))

  const profile = await getJson('/api/profile')
  expect(profile.json?.profile?.id === 'arch-scheme', 'profile = arch-scheme', String(profile.json?.profile?.id))
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')

  /* ───────── OCCT shape 内核（先测，避免内存被页面占用影响） ───────── */
  const face = await postJson('/api/geo/shape', {
    kind: 'face',
    points: [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]],
  })
  expect(face.status === 200 && face.json?.shape?.kind === 'face', 'POST /api/geo/shape face = 200', JSON.stringify(face.json?.shape))
  const faceShape = face.json?.shape
  expect(Math.abs((faceShape?.area ?? 0) - 8) < 1e-9, 'face 面积 8.000', String(faceShape?.area))
  expect((faceShape?.bounds?.max?.[0] ?? 0) === 4 && (faceShape?.bounds?.max?.[1] ?? 0) === 2, 'face bbox 4×2', JSON.stringify(faceShape?.bounds))

  const tess = await postJson('/api/geo/shape/tessellate', { shapeId: faceShape?.shapeId, chord: 0.01 })
  const mesh = tess.json?.mesh
  expect(tess.status === 200 && tess.json?.faceCount === 1, 'face tessellate faceCount=1', String(tess.json?.faceCount))
  expect(Array.isArray(mesh?.positions) && mesh.positions.length === 12, 'face 网格 4 节点（12 floats）', String(mesh?.positions?.length))
  expect(Array.isArray(mesh?.indices) && mesh.indices.length === 6, 'face 网格 2 三角形（6 indices）', String(mesh?.indices?.length))
  expect(Array.isArray(mesh?.edges) && mesh.edges.length === 4, 'face 边线 4 条', String(mesh?.edges?.length))

  const ray = await postJson('/api/geo/shape/ray', {
    shapeId: faceShape?.shapeId,
    ray: { origin: [2, 1, 1], direction: [0, 0, -1] },
  })
  expect(ray.status === 200 && ray.json?.hit !== null, '射线命中 face', JSON.stringify(ray.json?.hit))
  expect(Math.abs((ray.json?.hit?.distance ?? 0) - 1) < 1e-9, '射线距离 1.000', String(ray.json?.hit?.distance))
  expect(
    JSON.stringify(ray.json?.hit?.point?.map((v) => Math.round(v * 1e6) / 1e6)) === JSON.stringify([2, 1, 0]),
    '射线命中点 (2,1,0)',
    JSON.stringify(ray.json?.hit?.point),
  )

  const edge = await postJson('/api/geo/shape', { kind: 'edge', start: [0, 0, 0], end: [3, 4, 0] })
  expect(Math.abs((edge.json?.shape?.length ?? 0) - 5) < 1e-9, 'edge 长度 5.000', String(edge.json?.shape?.length))
  const dispose = await postJson('/api/geo/shape/dispose', { shapeId: faceShape?.shapeId })
  expect(dispose.status === 200 && dispose.json?.disposed === true, 'dispose face = true')
  const disposeAgain = await postJson('/api/geo/shape/dispose', { shapeId: faceShape?.shapeId })
  expect(disposeAgain.json?.disposed === false, '二次 dispose = false')
  const missing = await postJson('/api/geo/shape/tessellate', { shapeId: 'shape-9999' })
  expect(missing.status === 404, '不存在 shape → 404', String(missing.status))

  /* ───────── 页面 + 造点 ───────── */
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 120000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 120000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })

  const commandIds = [
    'cad3d.geo.point', 'cad3d.geo.line', 'cad3d.geo.polyline',
    'cad3d.geo.circle', 'cad3d.geo.arc', 'cad3d.geo.ellipse', 'cad3d.geo.spline',
    'cad3d.geo.surface', 'cad3d.geo.move', 'cad3d.geo.delete',
    'cad3d.geo.undo', 'cad3d.geo.redo', 'cad3d.geo.save', 'cad3d.geo.open', 'cad3d.geo.new',
  ]
  expect((await page.locator('[data-command^="cad3d.geo."]').count()) >= commandIds.length, '几何命令 ≥15 条', String(await page.locator('[data-command^="cad3d.geo."]').count()))
  for (const id of commandIds) {
    expect((await page.locator(`[data-command="${id}"]`).count()) === 1, `命令存在：${id}`)
  }
  const moveDisabled = await page.locator('[data-command="cad3d.geo.move"]').getAttribute('aria-disabled')
  expect(moveDisabled === 'true', '无选中点时「移动点…」禁用', String(moveDisabled))

  // 用 API 造 3 个点（点创建已由 p169 覆盖），再刷新 UI
  const points = [
    [0, 0, 0],
    [4, 0, 0],
    [2, 2, 0],
  ]
  for (const point of points) {
    const created = await postJson('/api/geo/objects', { kind: 'point', point })
    expect(created.status === 200, `创建点 (${point.join(',')})`, String(created.status))
  }
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await page.evaluate(() => window.__cad3dGeo.state().document.objects.length)) === 3, 'UI 同步 3 个点')
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const pick = async (id) => {
    const point = await project(id)
    if (point === null) throw new Error(`project(${id}) 返回 null`)
    await page.mouse.click(point.x, point.y)
    await wait(120)
  }
  const clickCommand = (id) => clickRibbonCommand(page, id)
  const waitObject = async (kind) => {
    await waitUntil(async () => (await docObjects()).some((object) => object.kind === kind), `创建 ${kind}`)
    return (await docObjects()).find((object) => object.kind === kind)
  }
  const selectRow = async (id) => {
    await page.locator(`[data-geo-id="${id}"]`).click()
    await waitUntil(async () => (await geoState()).selectedId === id, `选中 ${id}`, 5000)
  }
  const propsText = async () => (await page.locator('.bio-geo-props').innerText()).replace(/\n/g, ' | ')

  /* ───────── 圆 ───────── */
  await clickCommand('cad3d.geo.circle')
  await wait(150)
  await pick('pt-1')
  await page.waitForSelector('[data-geo-dialog="circle"]', { timeout: 15000 })
  await page.locator('[data-geo-dialog="circle"] [data-geo-param="radius"]').fill('2')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="circle"]', { state: 'detached', timeout: 15000 })
  const circle = await waitObject('circle')
  expect(
    JSON.stringify(circle?.center) === '[0,0,0]' && Math.abs(circle?.radius - 2) < 1e-9,
    'v3 圆 center=[0,0,0] 坐标、r=2（不再引用 pt id）',
    JSON.stringify(circle),
  )
  await selectRow(circle.id)
  expect((await propsText()).includes('12.566 m'), '圆周长 12.566 m', await propsText())

  /* ───────── 椭圆 ───────── */
  await clickCommand('cad3d.geo.ellipse')
  await wait(150)
  await pick('pt-2')
  await page.waitForSelector('[data-geo-dialog="ellipse"]', { timeout: 15000 })
  await page.locator('[data-geo-dialog="ellipse"] [data-geo-param="major"]').fill('3')
  await page.locator('[data-geo-dialog="ellipse"] [data-geo-param="minor"]').fill('1.5')
  await page.locator('[data-geo-dialog="ellipse"] [data-geo-param="rotation"]').fill('30')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="ellipse"]', { state: 'detached', timeout: 15000 })
  const ellipse = await waitObject('ellipse')
  expect(
    JSON.stringify(ellipse?.center) === '[4,0,0]' &&
      Math.abs(ellipse?.majorRadius - 3) < 1e-9 &&
      Math.abs(ellipse?.minorRadius - 1.5) < 1e-9,
    'v3 椭圆 center=[4,0,0] 坐标、3/1.5',
    JSON.stringify(ellipse),
  )
  expect(Math.abs(ellipse?.rotation - Math.PI / 6) < 1e-9, '椭圆旋转 30° → π/6', String(ellipse?.rotation))
  await selectRow(ellipse.id)
  expect((await propsText()).includes('14.533 m'), '椭圆长度 14.533 m', await propsText())

  /* ───────── 三点弧（start pt-1, through pt-3, end pt-2 = 上半圆） ───────── */
  // P197 的中心捕捉优先于点对象：圆/椭圆中心与已有点重合时，点选会被
  // 当成「捕捉中心 → 新建构造点」。本脚本只验证曲线创建，先关掉这些
  // 会抢点对象命中的捕捉类型（端点/点/顶点保留）。
  await page.evaluate(() =>
    window.__cad3dGeo.setSnapTypes({
      center: false,
      midpoint: false,
      nearest: false,
      perpendicular: false,
      tangent: false,
      quadrant: false,
      intersection: false,
      grid: false,
    }),
  )
  await clickCommand('cad3d.geo.arc')
  await wait(150)
  await pick('pt-1')
  await pick('pt-3')
  await pick('pt-2')
  const arc = await waitObject('arc')
  expect(
    JSON.stringify([arc?.start, arc?.through, arc?.end]) ===
      JSON.stringify([
        [0, 0, 0],
        [2, 2, 0],
        [4, 0, 0],
      ]),
    'v3 弧保存起点/经过点/终点坐标',
    JSON.stringify(arc),
  )
  await selectRow(arc.id)
  const arcProps = await propsText()
  expect(arcProps.includes('6.283 m'), '弧长 6.283 m', arcProps)
  expect(arcProps.includes('180.000°'), '圆心角 180°', arcProps)

  /* ───────── 样条（3 点，Enter 结束） ───────── */
  await clickCommand('cad3d.geo.spline')
  await wait(150)
  await pick('pt-1')
  await pick('pt-2')
  await pick('pt-3')
  await page.locator('canvas.bio-cad3d-canvas').focus()
  await page.keyboard.press('Enter')
  const spline = await waitObject('spline')
  // 拟合点顺序取决于点选/捕捉命中顺序；这里只断言三条曲线坐标都进了 fitPoints。
  expect(
    JSON.stringify((spline?.fitPoints ?? []).map((point) => JSON.stringify(point)).sort()) ===
      JSON.stringify(['[0,0,0]', '[2,2,0]', '[4,0,0]']),
    'v3 样条 3 个拟合点坐标',
    JSON.stringify(spline?.fitPoints),
  )
  const documentNow = (await geoState()).document
  const expectedSplineLength = curveLength(documentNow, spline)
  await selectRow(spline.id)
  const splineProps = await propsText()
  expect(
    typeof expectedSplineLength === 'number' && splineProps.includes(`${expectedSplineLength.toFixed(3)} m`),
    '样条长度与 bio-geo 一致',
    `${String(expectedSplineLength)} / ${splineProps}`,
  )
  await wait(4800)
  await page.screenshot({ path: resolve(HERE, 'p170-01-curves.png') })
  note('截图 p170-01-curves.png')

  /* ───────── 拖动圆心的虚拟控制点（v3：直接改曲线坐标） ───────── */
  await selectRow(circle.id)
  await clickCommand('cad3d.controlpoints.on')
  const circleMarkers = await waitUntil(async () => {
    const markers = await page.evaluate(() => window.__cad3dGeo.controlPointMarkers())
    const centerMarker = markers.find(
      (marker) => marker.curveId === circle.id && marker.pointIndex === 0,
    )
    return centerMarker === undefined ? null : markers
  }, '控制点模式显示圆心/半径手柄')
  expect(
    circleMarkers.filter((marker) => marker.curveId === circle.id).length === 2,
    '圆显示 2 个虚拟控制点（圆心 + 半径手柄）',
    JSON.stringify(circleMarkers),
  )
  const centerMarker = circleMarkers.find(
    (marker) => marker.curveId === circle.id && marker.pointIndex === 0,
  )
  const depthBeforeDrag = (await geoState()).history.depth
  await page.mouse.move(centerMarker.x, centerMarker.y)
  await page.mouse.down()
  await page.mouse.move(centerMarker.x + 80, centerMarker.y - 50, { steps: 8 })
  await page.mouse.up()
  const movedCircle = await waitUntil(async () => {
    const object = (await docObjects()).find((entry) => entry.id === circle.id)
    return object?.center?.[0] !== 0 ? object : null
  }, '拖动圆心后曲线 center 改变')
  expect(
    Array.isArray(movedCircle.center) &&
      (await geoState()).history.depth === depthBeforeDrag + 1,
    '拖动圆心直接改曲线坐标、恰好一条 undo',
    JSON.stringify(movedCircle.center),
  )
  await selectRow(circle.id)
  const movedText = `(${movedCircle.center.map((value) => value.toFixed(3)).join(', ')}) m`
  expect((await propsText()).includes(movedText), '属性面板显示新圆心坐标', await propsText())
  await clickCommand('cad3d.geo.undo')
  await waitUntil(
    async () => (await docObjects()).find((entry) => entry.id === circle.id)?.center?.[0] === 0,
    '撤销拖动',
  )
  await selectRow(circle.id)
  expect(
    (await propsText()).includes('(0.000, 0.000, 0.000) m'),
    '撤销后圆心坐标恢复',
    await propsText(),
  )
  await wait(4800)
  await page.screenshot({ path: resolve(HERE, 'p170-02-circle-moved-undo.png') })
  note('截图 p170-02-circle-moved-undo.png')

  /* ───────── 删除点不再影响曲线（v3 曲线自包含） ───────── */
  await clickCommand('cad3d.controlpoints.off')
  await pick('pt-1')
  const beforeDelete = (await docObjects()).length
  await clickCommand('cad3d.geo.delete')
  await wait(800)
  const afterDelete = await docObjects()
  const survivedCircle = afterDelete.find((object) => object.id === circle.id)
  expect(
    afterDelete.length === beforeDelete - 1 &&
      afterDelete.every((object) => object.id !== 'pt-1') &&
      JSON.stringify(survivedCircle?.center) === '[0,0,0]',
    'v3 删除点不影响曲线（曲线自带坐标）',
    `${beforeDelete} → ${afterDelete.length}`,
  )
  await clickCommand('cad3d.geo.undo')
  await waitUntil(
    async () => (await docObjects()).some((object) => object.id === 'pt-1'),
    '撤销删除点',
  )
  expect(
    (await docObjects()).some((object) => object.id === 'pt-1'),
    '撤销后点对象恢复',
    String((await docObjects()).length),
  )
  await page.screenshot({ path: resolve(HERE, 'p170-03-delete-guard.png') })
  note('截图 p170-03-delete-guard.png')

  /* ───────── 保存 / 新建 / 打开 ───────── */
  const beforeSave = await geoState()
  const savedIds = beforeSave.document.objects.map((object) => object.id)
  await clickCommand('cad3d.geo.save')
  await waitUntil(
    async () => (await page.locator('.bio-toast').allInnerTexts()).some((text) => text.includes('已保存')),
    '保存成功',
    10000,
  )
  const savedJson = JSON.parse(readFileSync(resolve(DATA_DIR, 'arch-geo.json'), 'utf8'))
  expect(savedJson?.objects?.length === beforeSave.document.objects.length, '保存对象数正确', String(savedJson?.objects?.length))
  await clickCommand('cad3d.geo.new')
  await waitUntil(async () => (await docObjects()).length === 0, '新建清空')
  await clickCommand('cad3d.geo.open')
  await waitUntil(async () => (await docObjects()).length === beforeSave.document.objects.length, '打开恢复')
  const reopened = await geoState()
  expect(JSON.stringify(reopened.document.objects.map((object) => object.id)) === JSON.stringify(savedIds), '打开后 id 稳定', JSON.stringify(reopened.document.objects.map((object) => object.id)))
  expect(JSON.stringify(reopened.document.counters) === JSON.stringify(beforeSave.document.counters), '打开后计数器稳定', JSON.stringify(reopened.document.counters))
  await wait(4800)
  await page.screenshot({ path: resolve(HERE, 'p170-04-reopened.png') })
  note('截图 p170-04-reopened.png')

  const unexpectedConsole = consoleErrors.filter(
    (text) => !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '页面无 pageerror', JSON.stringify(pageErrors))
  expect(unexpectedConsole.length === 0, '控制台无非预期 error', JSON.stringify(unexpectedConsole.slice(0, 3)))
} catch (error) {
  fatal = error
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 浏览器可能已关闭。
  }
  try {
    child.kill('SIGTERM')
    await wait(400)
    if (child.exitCode === null) child.kill('SIGKILL')
  } catch {
    // 服务可能已退出。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed + (fatal === null ? 0 : 1)
const summary = [
  '# P170 验收日志（圆/弧/椭圆/样条 + 移动点 + OCCT shape 内核）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 检查项：${passed}/${checks.length} PASS；FAIL ${failed}`,
  fatal === null ? '- 运行：完成' : `- 运行：异常 ${fatal instanceof Error ? fatal.message : String(fatal)}`,
  '',
  ...log,
  '',
  'FAILED:',
  ...checks.filter((check) => !check.pass).map((check) => `- ${check.label}：${check.detail}`),
  '',
  '服务端日志末尾：',
  ...serverLines.slice(-12),
].join('\n')
writeFileSync(LOG_PATH, `${summary}\n`, 'utf8')
console.log('')
console.log(`合计：${passed}/${checks.length} PASS；FAIL ${failed}`)
console.log(`日志：${LOG_PATH}`)
if (failed > 0 || fatal !== null) process.exitCode = 1
