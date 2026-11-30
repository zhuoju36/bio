/**
 * P267 真机验收：选择/框选/Delete + 点/圆/椭圆/弧/样条/控制点曲线交互式创建。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p267-acceptance.mjs
 *
 * 自起演示服务（端口 5298，隔离 /tmp/p267-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 曲线创建功能区只剩交互式入口；旧“先建点再选点”按钮消失；
 *  ② 有对象时空白拖框仍能框选（窗口/交叉语义），空白单击清空选择，
 *     点中对象仍选中，Shift 追加 / Ctrl 切换；
 *  ③ 多段线真实鼠标逐段预览 + 完成后 5 顶点/4 段全部画出（偶数段不丢）；
 *  ④ point/circle/ellipse/arc/spline/nurbs 全部视口点击/坐标输入创建、
 *     实时预览、Enter/Esc、一条 undo、坐标直写；
 *  ⑤ Delete/Backspace 键删除选中、与 `delete` 命令同一条 undo、无选择给提示、
 *     输入框聚焦时不误删；
 *  ⑥ 0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * 断言 ≥35。日志写 p267-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { activateTabForCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P267_PORT ?? 5298)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p267-arch-data'
const WORKSPACE_DIR = '/tmp/p267-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p267-verify-log.txt')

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
const near = (actual, expected, tolerance = 1e-6) =>
  typeof actual === 'number' && Math.abs(actual - expected) <= tolerance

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

async function fetchText(path) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`)
  return response.ok ? response.text() : ''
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
      const state = await requestJson('/api/geo/state')
      if (state.status === 200) return state.json
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

let browser = null
let page = null
let server = null
let fatal = null
const nativeDialogs = []

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪（arch-scheme）')

  const dockBundle = await fetchText('/vendor/bio-ui/dock.js')
  if (!dockBundle.includes('bio-dock')) {
    throw new Error('bio-ui 构建产物过旧（缺少 P235 dock）：请先运行 `pnpm run build`。')
  }
  expect(true, 'bio-ui dist 含 P235 dock 模块')

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss()
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().loaded)) === true,
    '几何文档加载',
  )
  await wait(800)

  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const objects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const objectCount = async () => (await objects()).length
  const historyDepth = async () =>
    await page.evaluate(() => window.__cad3dGeo.state().history.depth)
  const selected = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const draw = () => page.evaluate(() => window.__cad3dGeo.draw())
  const preview = () => page.evaluate(() => window.__cad3dGeo.drawPreview())
  const historyText = () => page.locator('[data-role="command-history"]').innerText()
  const project = (point) =>
    page.evaluate((value) => window.__cad3dGeo.projectPoint(value), point)
  const run = (text) =>
    page.evaluate((value) => window.__cad3dGeo.commandLine.run(value), text)
  const promptInfo = () => page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  const toastTexts = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.bio-toast')].map((toast) => toast.textContent ?? ''),
    )
  const canvas = page.locator('canvas.bio-cad3d-canvas')
  const canvasBox = await canvas.boundingBox()
  const insideCanvas = (position) =>
    position !== null &&
    position.x >= canvasBox.x &&
    position.x <= canvasBox.x + canvasBox.width &&
    position.y >= canvasBox.y &&
    position.y <= canvasBox.y + canvasBox.height
  const within = (position, label) => {
    if (!insideCanvas(position)) {
      throw new Error(`世界点不在画布内（${label}）：${JSON.stringify(position)}`)
    }
    return position
  }
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const fillAndEnter = async (text) => {
    // 命令行 dock 页签可能被 Esc 收起：先显式打开，再像用户一样键入坐标。
    await page.evaluate(() => window.__cad3dGeo.commandLine.open())
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(260)
  }
  const startDraw = async (command, mode, label) => {
    // 上一条验收若失败未收尾，先结束旧绘制会话，避免把新命令当坐标输入。
    if ((await draw())?.active === true) {
      await page.evaluate(() => window.__cad3dGeo.drawCancel())
      await wait(200)
    }
    const result = await run(command)
    await waitUntil(async () => (await draw())?.active === true, label)
    const state = await draw()
    expect(state.mode === mode, `${label}：进入 ${mode} 模式`, String(state.mode))
    return result
  }
  const clickWorld = async (point, label = '') => {
    const position = within(await project(point), label)
    await page.mouse.move(position.x, position.y, { steps: 4 })
    await wait(140)
    await page.mouse.click(position.x, position.y)
    await wait(320)
    return position
  }
  const moveWorld = async (point, label = '') => {
    const position = within(await project(point), label)
    await page.mouse.move(position.x, position.y, { steps: 4 })
    await wait(200)
    return position
  }
  const pressBodyKey = async (key) => {
    // 焦点放回视口画布：覆盖“视口聚焦”这一验收口径；body 聚焦路径由
    // Delete 命令监听覆盖，不依赖用户先点一下画布。
    await page.evaluate(() => {
      document.querySelector('canvas.bio-cad3d-canvas')?.focus?.()
    })
    await page.keyboard.press(key)
    await wait(300)
  }
  const undo = async (label) => {
    await run('u')
    await wait(420)
    note(`undo：${label}`)
  }
  const selectById = async (id) =>
    page.evaluate((value) => window.__cad3dGeo.select(value), id)
  const selectedSet = async () => new Set(await selected())

  /* ───────── ① 命令/功能区入口：交互式是主入口，旧点选按钮消失 ───────── */
  expect(
    (await page.locator('.bio-shell-ribbon-button[data-command="cad3d.draw.line"]').count()) === 1,
    '功能区有「直线（绘制）」按钮',
  )
  expect(
    (await page.locator('.bio-shell-ribbon-button[data-command="cad3d.draw.polyline"]').count()) ===
      1,
    '功能区有「多段线（绘制）」按钮',
  )
  for (const [id, title] of [
    ['cad3d.geo.point', '点（绘制）'],
    ['cad3d.geo.circle', '圆（绘制）'],
    ['cad3d.geo.arc', '弧（绘制）'],
    ['cad3d.geo.ellipse', '椭圆（绘制）'],
    ['cad3d.geo.spline', '样条（绘制）'],
    ['cad3d.geo.nurbs', '控制点曲线（绘制）'],
  ]) {
    const button = page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`)
    expect((await button.count()) === 1, `功能区有「${title}」按钮（${id}）`)
  }
  expect(
    (await page.locator('.bio-shell-ribbon-button[data-command="cad3d.geo.line"]').count()) === 0,
    '旧「先建点再选点」直线按钮已从功能区移除',
  )
  expect(
    (await page.locator('.bio-shell-ribbon-button[data-command="cad3d.geo.polyline"]').count()) ===
      0,
    '旧「先建点再选点」多段线按钮已从功能区移除',
  )
  expect((await activateTabForCommand(page, 'cad3d.geo.circle')) === true, '曲线创建命令位于「曲线」页')
  const helpCircle = await run('?circle')
  expect(
    typeof helpCircle?.output === 'string' &&
      helpCircle.output.includes('cad3d.geo.circle') &&
      helpCircle.output.includes('圆（绘制）'),
    '?circle 帮助指向交互式圆命令',
    String(helpCircle?.output).slice(0, 140),
  )

  /* ───────── ② 空白单击取消选择 / 点中对象选中 ───────── */
  await startDraw('line', 'line', '创建直线 A')
  await fillAndEnter('0,0,0')
  await fillAndEnter('1,0,0')
  await waitUntil(async () => (await objectCount()) === 1, '直线 A 创建')
  const lineA = (await objects())[0]
  expect((await page.evaluate(() => window.__cad3dGeo.state().selectedId)) === lineA.id, '创建后选中直线 A')

  const blankCorner = { x: canvasBox.x + 40, y: canvasBox.y + 30 }
  await page.mouse.click(blankCorner.x, blankCorner.y)
  await wait(300)
  expect((await selected()).length === 0, '空白单击清空选择', JSON.stringify(await selected()))
  const aPosition = within(await project([0.2, 0, 0]), '直线 A 中点')
  await page.mouse.click(aPosition.x, aPosition.y)
  await wait(300)
  expect((await selected()).includes(lineA.id), '点中对象仍选中', JSON.stringify(await selected()))
  await page.keyboard.down('Shift')
  await page.mouse.click(blankCorner.x, blankCorner.y)
  await page.keyboard.up('Shift')
  await wait(250)
  expect(true, 'Shift 修饰键事件不报错（语义回归见下）')

  /* ───────── ③ 框选：有对象时空白拖框仍生效（窗口/交叉） ───────── */
  await startDraw('line', 'line', '创建直线 B')
  await fillAndEnter('0.5,0')
  await fillAndEnter('0.5,2')
  await waitUntil(async () => (await objectCount()) === 2, '直线 B 创建')
  const lineB = (await objects()).find((object) => object.id !== lineA.id)
  await page.evaluate(() => window.__cad3dGeo.selectMany([]))
  await wait(200)

  const aStart = within(await project([0, 0, 0]), 'A 起点')
  const aEnd = within(await project([1, 0, 0]), 'A 终点')
  const bEnd = within(await project([0.5, 2, 0]), 'B 终点')
  const margin = 30
  const boxLeft = Math.min(aStart.x, aEnd.x) - margin
  const boxRight = Math.max(aStart.x, aEnd.x) + margin
  const boxTop = Math.min(aStart.y, aEnd.y) - margin
  const boxBottom = Math.max(aStart.y, aEnd.y) + margin
  expect(bEnd.y < boxTop, '直线 B 的终点在框外（交叉测试前提）', JSON.stringify(bEnd))

  await page.mouse.move(boxLeft, boxTop)
  await page.mouse.down()
  await wait(80)
  await page.mouse.move(boxRight, boxBottom, { steps: 12 })
  await wait(150)
  expect(
    (await page.evaluate(() => document.querySelector('.bio-cad3d-box')?.hidden)) === false,
    '空白处按下拖动出现框选矩形',
  )
  await page.mouse.up()
  await wait(420)
  const windowSelection = await selectedSet()
  expect(windowSelection.has(lineA.id), '窗口框选（左→右）选中完全包含的直线 A')
  expect(!windowSelection.has(lineB.id), '窗口框选不包含只穿过边界的直线 B')

  await page.mouse.move(boxRight, boxBottom)
  await page.mouse.down()
  await wait(80)
  await page.mouse.move(boxLeft, boxTop, { steps: 12 })
  await wait(150)
  expect(
    (await page.evaluate(() =>
      document.querySelector('.bio-cad3d-box')?.classList.contains('is-crossing'),
    )) === true,
    '右→左拖框使用交叉选择样式',
  )
  await page.mouse.up()
  await wait(420)
  const crossingSelection = await selectedSet()
  expect(
    crossingSelection.has(lineA.id) && crossingSelection.has(lineB.id),
    '交叉框选（右→左）选中 A 与穿过边界的 B',
    JSON.stringify([...crossingSelection]),
  )
  await shot('p267-01-box-select.png')

  await page.mouse.click(aPosition.x, aPosition.y)
  await wait(250)
  await page.keyboard.down('Shift')
  const bPosition = within(await project([0.5, 1.5, 0]), '直线 B 远端点')
  await page.mouse.click(bPosition.x, bPosition.y)
  await page.keyboard.up('Shift')
  await wait(300)
  const shiftSelection = await selectedSet()
  expect(
    shiftSelection.has(lineA.id) && shiftSelection.has(lineB.id),
    'Shift 追加选择第二个对象',
    JSON.stringify([...shiftSelection]),
  )
  await page.keyboard.down('Control')
  await page.mouse.click(bPosition.x, bPosition.y)
  await page.keyboard.up('Control')
  await wait(300)
  const ctrlSelection = await selectedSet()
  expect(
    ctrlSelection.has(lineA.id) && !ctrlSelection.has(lineB.id),
    'Ctrl 点击切换掉已选对象',
    JSON.stringify([...ctrlSelection]),
  )

  /* ───────── ④ Delete/Backspace：删除选中、同一条 undo、无选择提示 ───────── */
  const beforeDeleteDepth = await historyDepth()
  await pressBodyKey('Delete')
  await waitUntil(async () => (await objectCount()) === 1, 'Delete 删除选中直线')
  expect((await objects()).find((object) => object.id === lineA.id) === undefined, 'Delete 删除选中对象')
  expect((await historyDepth()) === beforeDeleteDepth + 1, 'Delete 只产生一条 undo', String(await historyDepth()))
  expect((await selected()).length === 0, '删除后清空选择')
  await undo('Delete 撤销')
  expect((await objectCount()) === 2, '一条 undo 恢复被 Delete 删除的对象')
  await selectById(lineA.id)
  await wait(200)
  await run('d')
  await waitUntil(async () => (await objectCount()) === 1, 'delete 命令删除选中直线')
  expect((await historyDepth()) === beforeDeleteDepth + 1, 'delete 命令与 Delete 键共用一条 undo 口径')
  await undo('delete 命令撤销')
  expect((await objectCount()) === 2, 'delete 命令同样一条 undo 恢复')

  await page.evaluate(() => window.__cad3dGeo.selectMany([]))
  await page.evaluate(() => {
    for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
  })
  const noSelectionDepth = await historyDepth()
  await pressBodyKey('Delete')
  await wait(260)
  const toastAfterDelete = (await toastTexts()).join('\n')
  expect(toastAfterDelete.includes('没有选中对象'), '无选择按 Delete 给出提示', toastAfterDelete.slice(0, 120))
  expect((await historyDepth()) === noSelectionDepth, '无选择按 Delete 不产生 undo')

  // 输入框聚焦时 Backspace/Delete 不删除对象：先选中 A，再在命令输入框里按键。
  await selectById(lineA.id)
  await wait(200)
  await commandInput().click()
  await commandInput().fill('abc')
  await page.keyboard.press('Delete')
  await page.keyboard.press('Backspace')
  await wait(260)
  expect((await objects()).some((object) => object.id === lineA.id), '输入框聚焦时 Delete/Backspace 不误删对象')
  await commandInput().fill('')
  await page.evaluate(() => document.activeElement?.blur?.())

  await undo('清空框选测试直线 B')
  await undo('清空框选测试直线 A')
  await waitUntil(async () => (await objectCount()) === 0, '框选/选择测试对象清空')

  /* ───────── ⑤ 多段线：真实鼠标逐段预览，完成后 5 顶点/4 段全画 ───────── */
  await startDraw('pl', 'polyline', '启动多段线逐段预览')
  const polylinePoints = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
    [0, 2, 0],
  ]
  for (let index = 0; index < polylinePoints.length; index += 1) {
    const point = polylinePoints[index]
    await clickWorld(point, `多段线第 ${index + 1} 点`)
    const after = await draw()
    expect(
      after.points.length === index + 1,
      `多段线第 ${index + 1} 次点击写入 ${index + 1} 个顶点`,
      JSON.stringify(after.points),
    )
    const next = polylinePoints[index + 1] ?? [0.5, 2.5, 0]
    // 网格捕捉会把光标吸到整数米；用 80% 处而不是 0.5 中点，避免吸附回
    // 上一个已取点、让“橡皮筋跟着光标”这条断言失去意义。
    const probePoint = [
      point[0] + (next[0] - point[0]) * 0.8,
      point[1] + (next[1] - point[1]) * 0.8,
      0,
    ]
    const mid = await project(probePoint)
    if (index < polylinePoints.length - 1) {
      await page.mouse.move(mid.x, mid.y, { steps: 4 })
      await wait(200)
      const previewState = await preview()
      const segmentsBeforeCommit = after.points.length
      expect(
        previewState.visible === true &&
          previewState.path.length === segmentsBeforeCommit + 1 &&
          previewState.points.length === segmentsBeforeCommit + 1,
        `多段线第 ${index + 1} 段绘制中有实时预览（${segmentsBeforeCommit} 段）`,
        JSON.stringify({ path: previewState.path.length, points: previewState.points.length }),
      )
    }
  }
  await pressBodyKey('Enter')
  await waitUntil(async () => (await objectCount()) === 1, '多段线创建完成')
  const polyline = (await objects())[0]
  expect(polyline?.kind === 'polyline', '多段线创建为 polyline 对象')
  expect(polyline.points.length === 5, '多段线写入 5 个顶点', JSON.stringify(polyline.points))
  expect(polyline.closed === false, '多段线开放（未闭合）')
  const polylineRender = await page.evaluate(() => window.__cad3dGeo.polylineRender())
  const renderedPolyline = polylineRender?.entries?.find((entry) => entry.id === polyline.id)
  expect(
    renderedPolyline?.vertexCount === 5 && renderedPolyline?.segmentCount === 4,
    '视口画出 5 顶点 / 4 线段（偶数段不丢）',
    JSON.stringify(renderedPolyline ?? null),
  )
  expect((await historyDepth()) === 1, '多段线只占一条 undo', String(await historyDepth()))
  await shot('p267-02-polyline.png')
  await undo('撤销多段线')
  await waitUntil(async () => (await objectCount()) === 0, '多段线撤销清空')

  /* ───────── ⑥ point：单击放置，坐标直写，一条 undo ───────── */
  await startDraw('p', 'point', '启动点绘制')
  await moveWorld([1, 1, 0], '点预览光标')
  const pointPreview = await preview()
  expect(
    pointPreview.visible === true && pointPreview.path.length === 0 && pointPreview.points.length >= 1,
    '点绘制预览只显示位置标记（不画假线段）',
    JSON.stringify(pointPreview),
  )
  await clickWorld([1, 1, 0], '放置点')
  await waitUntil(async () => (await objectCount()) === 1, '点创建完成')
  const pointObject = (await objects())[0]
  expect(pointObject.kind === 'point', '创建的是点对象')
  expect(
    Array.isArray(pointObject.point) && near(pointObject.point[0], 1, 0.01),
    '点坐标直写并落在点击位置',
    JSON.stringify(pointObject.point),
  )
  expect((await page.evaluate(() => window.__cad3dGeo.state().selectedId)) === pointObject.id, '点创建后选中')
  expect((await historyDepth()) === 1, '点只占一条 undo', String(await historyDepth()))
  await undo('撤销点')

  /* ───────── ⑦ circle：圆心 + 半径点，实时圆形预览 ───────── */
  await startDraw('c', 'circle', '启动圆绘制')
  await clickWorld([0, 0, 0], '圆圆心')
  await moveWorld([1, 0, 0], '圆半径预览')
  const circlePreview = await preview()
  expect(
    circlePreview.visible === true && circlePreview.closed === true && circlePreview.path.length >= 32,
    '圆绘制中有闭合采样预览',
    JSON.stringify({ path: circlePreview.path.length, closed: circlePreview.closed }),
  )
  const radii = circlePreview.path.map((entry) => Math.hypot(entry[0], entry[1]))
  expect(
    radii.every((radius) => near(radius, 1, 1e-6)),
    '圆预览采样点半径都等于圆心到光标的距离',
    JSON.stringify(radii.slice(0, 3)),
  )
  await clickWorld([1, 0, 0], '圆半径点')
  await waitUntil(async () => (await objectCount()) === 1, '圆创建完成')
  const circle = (await objects())[0]
  expect(circle.kind === 'circle', '创建的是圆对象')
  expect(
    Array.isArray(circle.center) && near(circle.radius, 1, 1e-6) && near(circle.center[0], 0),
    '圆坐标直写：中心/半径（不引用点对象）',
    JSON.stringify({ center: circle.center, radius: circle.radius }),
  )
  expect(circle.normal?.length === 3 && near(circle.normal[2], 1), '圆法向来自当前工作平面')
  expect((await historyDepth()) === 1, '圆只占一条 undo', String(await historyDepth()))
  await shot('p267-03-circle.png')
  await undo('撤销圆')

  /* ───────── ⑧ ellipse：中心 + 长轴 + 短轴 ───────── */
  await startDraw('e', 'ellipse', '启动椭圆绘制')
  await clickWorld([0, 0, 0], '椭圆中心')
  await clickWorld([2, 0, 0], '椭圆长轴端点')
  await moveWorld([0, 1, 0], '椭圆短轴预览')
  const ellipsePreview = await preview()
  expect(
    ellipsePreview.visible === true && ellipsePreview.closed === true,
    '椭圆第三点前有闭合预览',
    JSON.stringify({ path: ellipsePreview.path.length }),
  )
  await clickWorld([0, 1, 0], '椭圆短轴端点')
  await waitUntil(async () => (await objectCount()) === 1, '椭圆创建完成')
  const ellipse = (await objects())[0]
  expect(ellipse.kind === 'ellipse', '创建的是椭圆对象')
  expect(
    near(ellipse.majorRadius, 2, 1e-6) && near(ellipse.minorRadius, 1, 1e-6),
    '椭圆半轴来自中心到两个轴端点的距离',
    JSON.stringify({ major: ellipse.majorRadius, minor: ellipse.minorRadius }),
  )
  expect(ellipse.majorRadius >= ellipse.minorRadius, '椭圆满足长半轴 ≥ 短半轴约束')
  expect((await historyDepth()) === 1, '椭圆只占一条 undo', String(await historyDepth()))
  await undo('撤销椭圆')

  /* ───────── ⑨ arc：三点弧 + 圆心起终点两种口径 ───────── */
  await startDraw('a', 'arc', '启动三点弧')
  await clickWorld([-1, 0, 0], '弧起点')
  await clickWorld([0, 1, 0], '弧经过点')
  await moveWorld([1, 0, 0], '弧终点预览')
  const arcPreview = await preview()
  expect(
    arcPreview.visible === true && arcPreview.path.length > 3,
    '三点弧第二点后有真实弧线预览',
    JSON.stringify({ path: arcPreview.path.length }),
  )
  await clickWorld([1, 0, 0], '弧终点')
  await waitUntil(async () => (await objectCount()) === 1, '三点弧创建完成')
  const arc = (await objects())[0]
  expect(arc.kind === 'arc', '创建的是弧对象')
  expect(
    near(arc.start[0], -1) && near(arc.through[1], 1) && near(arc.end[0], 1),
    '三点弧坐标直写 start/through/end',
    JSON.stringify({ start: arc.start, through: arc.through, end: arc.end }),
  )
  expect((await historyDepth()) === 1, '三点弧只占一条 undo', String(await historyDepth()))
  await undo('撤销三点弧')

  await startDraw('a', 'arc', '启动圆心起终点弧')
  const arcChip = page.locator('[data-role="command-prompt-chip"]').filter({ hasText: '圆心起终点' })
  expect((await arcChip.count()) >= 1, '弧提示行提供「圆心起终点」切换选项')
  await arcChip.first().click()
  await wait(250)
  expect((await draw()).arcMode === 'center', '点击切换为圆心起终点口径')
  await clickWorld([0, 0, 0], '弧圆心')
  await clickWorld([1, 0, 0], '弧起点')
  await clickWorld([0, 1, 0], '弧终点')
  await waitUntil(async () => (await objectCount()) === 1, '圆心起终点弧创建完成')
  const centerArc = (await objects())[0]
  expect(centerArc.kind === 'arc', '圆心模式创建的是弧对象')
  expect(
    near(centerArc.start[0], 1) && near(centerArc.end[1], 1),
    '圆心起终点弧换算成 start/end 坐标',
    JSON.stringify({ start: centerArc.start, end: centerArc.end }),
  )
  expect(
    near(centerArc.through[0], Math.SQRT1_2, 1e-3) &&
      near(centerArc.through[1], Math.SQRT1_2, 1e-3),
    '圆心起终点弧的 through 落在四分之一弧中点',
    JSON.stringify(centerArc.through),
  )
  await undo('撤销圆心起终点弧')

  /* ───────── ⑩ spline / nurbs：连续控制点，Enter 结束 ───────── */
  await startDraw('s', 'spline', '启动样条绘制')
  await clickWorld([0, 0, 0], '样条拟合点 1')
  await clickWorld([1, 1, 0], '样条拟合点 2')
  await moveWorld([2, 0, 0], '样条预览光标')
  const splinePreview = await preview()
  expect(
    splinePreview.visible === true && splinePreview.path.length > 3,
    '样条有真实采样曲线预览（不是标记连线）',
    JSON.stringify({ path: splinePreview.path.length }),
  )
  await clickWorld([2, 0, 0], '样条拟合点 3')
  await pressBodyKey('Enter')
  await waitUntil(async () => (await objectCount()) === 1, '样条创建完成')
  const spline = (await objects())[0]
  expect(spline.kind === 'spline', '创建的是样条对象')
  expect(
    Array.isArray(spline.fitPoints) && spline.fitPoints.length === 3,
    '样条坐标直写 3 个拟合点',
    JSON.stringify(spline.fitPoints),
  )
  expect((await historyDepth()) === 1, '样条只占一条 undo', String(await historyDepth()))
  await undo('撤销样条')

  await startDraw('cad3d.geo.nurbs', 'nurbs', '启动控制点曲线')
  await clickWorld([0, 0, 0], 'NURBS 极点 1')
  await clickWorld([1, 1, 0], 'NURBS 极点 2')
  await moveWorld([2, 0, 0], 'NURBS 预览光标')
  const nurbsPreview = await preview()
  expect(
    nurbsPreview.visible === true && nurbsPreview.path.length > 3,
    '控制点曲线有真实 NURBS 采样预览',
    JSON.stringify({ path: nurbsPreview.path.length }),
  )
  await clickWorld([2, 0, 0], 'NURBS 极点 3')
  await pressBodyKey('Enter')
  await waitUntil(async () => (await objectCount()) === 1, '控制点曲线创建完成')
  const nurbs = (await objects())[0]
  expect(nurbs.kind === 'nurbs-curve', '创建的是 NURBS 曲线对象')
  expect(
    Array.isArray(nurbs.controlPoints) && nurbs.controlPoints.length === 3,
    '控制点曲线坐标直写 3 个极点',
    JSON.stringify(nurbs.controlPoints),
  )
  expect(
    nurbs.degree === 2 &&
      Array.isArray(nurbs.knots) &&
      Array.isArray(nurbs.multiplicities) &&
      nurbs.periodic === false,
    'NURBS 次数/节点按极点数自动推导（2 次 clamped uniform）',
    JSON.stringify({ degree: nurbs.degree, knots: nurbs.knots, mults: nurbs.multiplicities }),
  )
  expect((await historyDepth()) === 1, '控制点曲线只占一条 undo', String(await historyDepth()))
  await shot('p267-04-spline-nurbs.png')
  await undo('撤销控制点曲线')

  /* ───────── ⑪ Esc 零写入 / 非法输入内联报错 ───────── */
  const depthBeforeEsc = await historyDepth()
  const countBeforeEsc = await objectCount()
  await startDraw('c', 'circle', '启动圆（Esc 测试）')
  await clickWorld([0, 0, 0], '圆 Esc 圆心')
  await pressBodyKey('Escape')
  await wait(300)
  expect((await draw())?.active === false, 'Esc 结束绘制会话')
  expect((await objectCount()) === countBeforeEsc, 'Esc 取消零写入（对象数不变）')
  expect((await historyDepth()) === depthBeforeEsc, 'Esc 取消不产生 undo')
  expect((await preview()).visible === false, 'Esc 后预览清除')

  await startDraw('s', 'spline', '启动样条（Esc 测试）')
  await clickWorld([0, 0, 0], '样条 Esc 拟合点')
  await clickWorld([1, 1, 0], '样条 Esc 拟合点 2')
  await pressBodyKey('Escape')
  await wait(300)
  expect((await objectCount()) === countBeforeEsc && (await historyDepth()) === depthBeforeEsc, '样条 Esc 取消零写入')

  await startDraw('c', 'circle', '启动圆（非法输入测试）')
  const invalid = await run('a,2')
  expect(
    typeof invalid?.output === 'string' && invalid.output.includes('不是有效数字'),
    '非法坐标在命令历史内联报错',
    String(invalid?.output).slice(0, 120),
  )
  await page.waitForTimeout(120)
  expect((await draw())?.active === true && (await draw()).error.includes('不是有效数字'), '非法输入留在绘制态并显示原因')
  expect((await objectCount()) === countBeforeEsc, '非法输入零写入')
  await pressBodyKey('Escape')

  /* ───────── ⑫ 键盘 Delete 在 body/视口聚焦时删除（再验一次选中对象） ───────── */
  await startDraw('line', 'line', '创建 Delete 验收直线')
  await fillAndEnter('0,0,0')
  await fillAndEnter('1,0,0')
  await waitUntil(async () => (await objectCount()) === countBeforeEsc + 1, 'Delete 验收直线创建')
  const deleteLine = (await objects())[0]
  await selectById(deleteLine.id)
  const depthBeforeKeyboardDelete = await historyDepth()
  await pressBodyKey('Backspace')
  await waitUntil(async () => (await objectCount()) === countBeforeEsc, 'Backspace 删除选中对象')
  expect((await historyDepth()) === depthBeforeKeyboardDelete + 1, 'Backspace 与 Delete 同一条 undo 口径')
  await undo('撤销键盘删除')

  /* ───────── ⑬ 回归口径：0 pageerror / 0 非预期 console error / 0 原生 dialog ───────── */
  await shot('p267-05-final.png')
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
  expect(
    (await objects()).filter((object) => object.kind === 'point').length === 0,
    '曲线创建全程没有产生点对象',
  )

  const failed = checks.filter((check) => check.pass !== true)
  note('')
  note(`断言：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    fatal = `${failed.length} 条断言失败`
  }
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
  try {
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p267-fatal.png') })
  } catch {
    // 截图失败不覆盖原始错误。
  }
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 浏览器已退出。
  }
  try {
    if (server !== null) {
      server.child.kill('SIGTERM')
      await wait(500)
      if (server.child.exitCode === null) server.child.kill('SIGKILL')
    }
  } catch {
    // 服务已退出。
  }
  const passed = checks.filter((check) => check.pass === true).length
  const failed = checks.length - passed
  note('')
  note('# P267 验收日志（选择/框选/Delete + 交互式曲线创建）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
