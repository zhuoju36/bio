/**
 * P236 真机验收：交互式绘制 Line / Polyline（接 P235 dock 命令会话）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p236-acceptance.mjs
 *
 * 自起演示服务（端口 5292，隔离 /tmp/p236-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 新命令入口：功能区「曲线/创建」两条按钮 + 命令行 `line`/`pl` 别名；
 *  ② Line：dock 提示「起点」→ 视口点击取点 → 实时橡皮筋 → 坐标 `x,y,z` 取终点
 *     → 生成 v4 坐标直写曲线（不预建点对象）→ 选中新曲线 → 一条 undo；
 *  ③ Polyline：坐标连续取点、Enter 结束、Backspace 撤上一点、C 闭合；
 *  ④ Esc 取消零写入；无效坐标留在绘制态；dock 提示/选项/错误；
 *  ⑤ 捕捉标记 + 点击取捕捉点；CPlane（Front）投影；Shift 轴锁；
 *  ⑥ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p236-01…06。
 *
 * 断言 ≥25。日志写 p236-verify-log.txt。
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
const PORT = Number(process.env.BIO_P236_PORT ?? 5292)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p236-arch-data'
const WORKSPACE_DIR = '/tmp/p236-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p236-verify-log.txt')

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
  // P291 起底部 dock 默认显示 AI 标签（order 5 < 命令 10）；本脚本验证的是绘制
  // 会话，不验证默认标签，先显式打开命令标签再输入。
  await page.evaluate(() => window.__cad3dGeo.commandLine.open())
  await wait(200)

  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const promptText = async () =>
    (await page.locator('[data-role="command-prompt-text"]').innerText()).trim()
  const historyText = () => page.locator('[data-role="command-history"]').innerText()
  const draw = () => page.evaluate(() => window.__cad3dGeo.draw())
  const preview = () => page.evaluate(() => window.__cad3dGeo.drawPreview())
  const promptInfo = () => page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  const objects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const objectCount = async () => (await objects()).length
  const pointCount = async () =>
    (await objects()).filter((object) => object.kind === 'point').length
  const historyDepth = async () =>
    await page.evaluate(() => window.__cad3dGeo.state().history.depth)
  const project = (point) =>
    page.evaluate((value) => window.__cad3dGeo.projectPoint(value), point)
  const cplane = () => page.evaluate(() => window.__cad3dGeo.cplane())
  const snapInfo = () => page.evaluate(() => window.__cad3dGeo.snapInfo?.() ?? null)
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const fillAndEnter = async (text) => {
    if (!(await commandInput().isVisible())) {
      await page.locator('[data-role="dock-tab"][data-dock-tab="command"]').click()
    }
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(280)
  }
  const startCommand = async (alias, label) => {
    await fillAndEnter(alias)
    await waitUntil(async () => (await draw()).active === true, label)
  }
  const clickWorld = async (point, label = '') => {
    const position = await project(point)
    if (position === null) throw new Error(`世界点 ${JSON.stringify(point)} 不在画面内（${label}）`)
    await page.mouse.move(position.x, position.y, { steps: 4 })
    await wait(150)
    await page.mouse.click(position.x, position.y)
    await wait(300)
    return position
  }
  const near = (actual, expected, tolerance = 1e-6) => Math.abs(actual - expected) <= tolerance

  /* ───────── ① 命令入口：功能区 + 命令行别名 ───────── */
  expect(
    (await page.locator('.bio-shell-ribbon-button[data-command="cad3d.draw.line"]').count()) === 1,
    '功能区有交互式直线命令按钮',
  )
  expect(
    (await page.locator('.bio-shell-ribbon-button[data-command="cad3d.draw.polyline"]').count()) === 1,
    '功能区有交互式多段线命令按钮',
  )
  expect((await activateTabForCommand(page, 'cad3d.draw.line')) === true, '直线命令位于「曲线」创建组')

  const helpLine = await page.evaluate(() => window.__cad3dGeo.commandLine.run('?line'))
  expect(
    typeof helpLine.output === 'string' && helpLine.output.includes('cad3d.draw.line'),
    '?line 帮助列出新命令 id',
    String(helpLine.output).slice(0, 120),
  )
  expect(
    typeof helpLine.output === 'string' && helpLine.output.includes('别名：l / line'),
    'line/l 别名指向交互式绘制',
    String(helpLine.output).slice(0, 160),
  )

  expect((await objectCount()) === 0, '验收起点：空文档');
  expect((await pointCount()) === 0, '验收起点：没有预建点对象')

  /* ───────── ② Line：点击起点 → 橡皮筋 → 坐标终点 → 一条 undo ───────── */
  await startCommand('line', '启动直线绘制')
  expect((await promptText()).includes('起点'), 'dock 提示「起点」', await promptText())
  expect((await draw()).mode === 'line', '绘制器进入 line 模式')
  expect(
    ((await page.locator('canvas.bio-cad3d-canvas').getAttribute('class')) ?? '').includes(
      'bio-cad3d-picking',
    ),
    '视口进入取点态（十字光标类）',
  )
  expect((await promptInfo()).options.length >= 1, 'dock 提供命令专属选项 chips', JSON.stringify((await promptInfo()).options.map((item) => item.label)))
  expect((await pointCount()) === 0, '启动绘制没有偷偷建点对象')

  const startPos = await clickWorld([0, 0, 0], 'line 起点')
  expect((await draw()).points.length === 1, '视口点击取到起点', JSON.stringify((await draw()).points))
  expect(near((await draw()).points[0][0], 0) && near((await draw()).points[0][1], 0), '点击点按工作平面投影落在原点', JSON.stringify((await draw()).points[0]))
  expect((await promptText()).includes('终点'), '取起点后 dock 提示「终点」', await promptText())
  expect((await pointCount()) === 0, '点击取点仍不建点对象')

  const movePos = await project([2, 2, 0])
  await page.mouse.move(movePos.x, movePos.y, { steps: 5 })
  await wait(200)
  const rubber = await preview()
  expect(rubber.visible === true, '鼠标移动出现橡皮筋预览')
  expect(rubber.points.length === 2, '橡皮筋是「起点 + 光标点」两点', JSON.stringify(rubber.points))
  expect(
    near(rubber.points[1][0], 2, 0.01) && near(rubber.points[1][1], 2, 0.01),
    '橡皮筋终点跟随光标（网格捕捉口径）',
    JSON.stringify(rubber.points[1]),
  )
  await shot('p236-01-line-rubberband.png')

  await fillAndEnter('4,0,0')
  await waitUntil(async () => (await objectCount()) === 1, '直线创建完成')
  const lineObjects = (await objects()).filter((object) => object.kind === 'line')
  const createdLine = lineObjects[0]
  expect(lineObjects.length === 1, '坐标终点后生成 1 条直线')
  expect(
    Array.isArray(createdLine.start) && Array.isArray(createdLine.end),
    '曲线是 v4 坐标直写（start/end 为坐标数组）',
    JSON.stringify({ start: createdLine.start, end: createdLine.end }),
  )
  expect(
    near(createdLine.start[0], 0) && near(createdLine.end[0], 4) && near(createdLine.end[1], 0),
    '终点坐标来自输入 x,y,z',
    JSON.stringify({ start: createdLine.start, end: createdLine.end }),
  )
  expect(
    typeof createdLine.start !== 'string' && typeof createdLine.end !== 'string',
    '曲线不引用 pt-N 点对象',
  )
  expect(
    (await page.evaluate((id) => window.__cad3dGeo.state().selectedId, createdLine.id)) === createdLine.id,
    '创建后选中新曲线',
    createdLine.id,
  )
  expect((await draw()).active === false, '直线在第二点后自动结束')
  expect((await preview()).visible === false, '结束后橡皮筋清掉')
  expect((await historyDepth()) === 1, '创建直线只占 1 条 undo', String(await historyDepth()))
  expect((await pointCount()) === 0, '全程没有点对象（不预建点）')

  await fillAndEnter('u')
  await waitUntil(async () => (await objectCount()) === 0, '撤销直线')
  expect((await historyDepth()) === 0, '一条 undo 就撤销整条直线', String(await historyDepth()))
  expect((await page.locator('[data-role="command-prompt-text"]').innerText()).includes('起点') === false, '结束后 dock 恢复默认提示')

  /* ───────── ③ Esc 取消：零写入 ───────── */
  const beforeEscCount = await objectCount()
  const beforeEscDepth = await historyDepth()
  await startCommand('line', '再次启动直线绘制')
  await fillAndEnter('1,1,0')
  expect((await draw()).points.length === 1, 'Esc 前已取一个点')
  await commandInput().click()
  await page.keyboard.press('Escape')
  await wait(350)
  expect((await draw()).active === false, 'Esc 结束绘制会话')
  expect((await objectCount()) === beforeEscCount, 'Esc 取消零写入（对象数不变）')
  expect((await historyDepth()) === beforeEscDepth, 'Esc 取消不产生 undo 记录')
  expect((await historyText()).includes('已取消当前命令'), 'Esc 取消在命令历史留提示')
  expect((await preview()).visible === false, 'Esc 后橡皮筋清掉')

  /* ───────── ④ Polyline：连续取点 + Enter 结束 ───────── */
  await startCommand('pl', '启动多段线绘制')
  expect((await promptText()).includes('起点'), '多段线 dock 提示「起点」', await promptText())
  await fillAndEnter('0,0,0')
  await fillAndEnter('2,0,0')
  await fillAndEnter('2,2,0')
  expect((await draw()).points.length === 3, '多段线连续取 3 点', JSON.stringify((await draw()).points))
  expect((await promptText()).includes('Enter 结束'), '多段线提示 Enter 结束 / Backspace / C 闭合', await promptText())
  await shot('p236-02-polyline-input.png')
  // 视口点击后焦点常在 canvas/body：Enter 结束必须不依赖 dock 输入框聚焦。
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.keyboard.press('Enter')
  await waitUntil(async () => (await objectCount()) === 1, '多段线创建完成')
  const polyline = (await objects()).find((object) => object.kind === 'polyline')
  expect(polyline !== undefined, '焦点在视口时 Enter 也能结束多段线（全局键盘）')
  expect(polyline.points.length === 3 && polyline.closed === false, '多段线 3 点且开放', JSON.stringify({ n: polyline.points.length, closed: polyline.closed }))
  expect(Array.isArray(polyline.points[0]), '多段线坐标直写（points 为坐标数组）')
  expect((await historyDepth()) === 1, '多段线只占 1 条 undo', String(await historyDepth()))
  await fillAndEnter('u')
  await waitUntil(async () => (await objectCount()) === 0, '撤销多段线')

  /* ───────── ⑤ Backspace 撤上一点 ───────── */
  await startCommand('pl', '启动多段线（Backspace）')
  await fillAndEnter('0,0,0')
  await fillAndEnter('5,0,0')
  expect((await draw()).points.length === 2, 'Backspace 前有 2 点')
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.keyboard.press('Backspace')
  await wait(300)
  expect((await draw()).points.length === 1, 'Backspace 撤掉最近取点', JSON.stringify((await draw()).points))
  expect((await promptText()).includes('已取 1 点'), 'Backspace 后 dock 提示点数更新', await promptText())
  await fillAndEnter('5,5,0')
  await commandInput().click()
  await page.keyboard.press('Enter')
  await waitUntil(async () => (await objectCount()) === 1, '撤点后多段线创建')
  const backspacePolyline = (await objects()).find((object) => object.kind === 'polyline')
  expect(
    backspacePolyline.points.length === 2 &&
      near(backspacePolyline.points[1][1], 5),
    '撤销后重新取的点进入曲线（不是被撤掉的旧点）',
    JSON.stringify(backspacePolyline.points),
  )
  await fillAndEnter('u')
  await waitUntil(async () => (await objectCount()) === 0, '撤销 Backspace 多段线')

  /* ───────── ⑥ Close 选项 ───────── */
  await startCommand('pl', '启动多段线（闭合）')
  await fillAndEnter('0,0,0')
  await fillAndEnter('3,0,0')
  await fillAndEnter('3,3,0')
  await fillAndEnter('c')
  await waitUntil(async () => (await objectCount()) === 1, '闭合多段线创建完成')
  const closedPolyline = (await objects()).find((object) => object.kind === 'polyline')
  expect(closedPolyline.closed === true, 'C 选项生成闭合多段线', String(closedPolyline.closed))
  expect(closedPolyline.points.length === 3, '闭合多段线保留 3 个顶点')
  await shot('p236-03-polyline-closed.png')
  await fillAndEnter('u')
  await waitUntil(async () => (await objectCount()) === 0, '撤销闭合多段线')

  /* ───────── ⑥.5 相对坐标 @dx,dy ───────── */
  await startCommand('line', '启动相对坐标直线')
  await fillAndEnter('1,2,0')
  await fillAndEnter('@2,3')
  await waitUntil(async () => (await objectCount()) === 1, '相对坐标直线创建完成')
  const relativeLine = (await objects()).find((object) => object.kind === 'line')
  expect(
    relativeLine !== undefined && near(relativeLine.end[0], 3) && near(relativeLine.end[1], 5),
    '终点支持 @dx,dy 相对上一点',
    JSON.stringify(relativeLine?.end ?? null),
  )
  await fillAndEnter('u')
  await waitUntil(async () => (await objectCount()) === 0, '撤销相对坐标直线')

  /* ───────── ⑦ 无效坐标：留在绘制态、零写入、dock 报错 ───────── */
  await startCommand('line', '启动直线（无效坐标）')
  await fillAndEnter('a,2')
  expect((await historyText()).includes('不是有效数字'), 'dock 历史显示无效坐标原因')
  expect((await draw()).active === true && (await draw()).points.length === 0, '无效坐标不结束绘制、不取点')
  expect((await objectCount()) === 0, '无效坐标零写入')
  await fillAndEnter('')
  expect((await historyText()).includes('直线需要起点和终点'), '直线空 Enter 给出需要起终点的错误')
  await commandInput().click()
  await page.keyboard.press('Escape')
  await wait(250)

  /* ───────── ⑧ 捕捉标记 + 点击取捕捉点 ───────── */
  await startCommand('line', '创建捕捉基准直线')
  await fillAndEnter('0,0,0')
  await fillAndEnter('4,0,0')
  await waitUntil(async () => (await objectCount()) === 1, '捕捉基准直线创建')
  await startCommand('line', '启动捕捉测试直线')
  const snapPos = await project([0, 0, 0])
  await page.mouse.move(snapPos.x, snapPos.y, { steps: 4 })
  await wait(300)
  const snap = await snapInfo()
  expect(snap?.hit?.type === 'endpoint', '靠近线端点出现端点捕捉标记', JSON.stringify(snap?.hit ?? null))
  await shot('p236-04-snap-marker.png')
  await page.mouse.click(snapPos.x, snapPos.y)
  await wait(350)
  const snappedPoint = (await draw()).points[0]
  expect(
    snappedPoint !== undefined && near(snappedPoint[0], 0) && near(snappedPoint[1], 0),
    '点击取到捕捉点（端点坐标）',
    JSON.stringify(snappedPoint ?? null),
  )
  await commandInput().click()
  await page.keyboard.press('Escape')
  await wait(250)
  expect((await objectCount()) === 1, '取消捕捉测试不写文档')

  /* ───────── ⑨ CPlane 投影（Front） ───────── */
  const front = await page.evaluate(() => window.__cad3dGeo.cplanePreset('front'))
  expect(front?.ok === true && (await cplane()).name === 'Front', '切到 Front 工作平面', JSON.stringify(await cplane()))
  await startCommand('line', '启动 Front 平面绘制')
  await clickWorld([1, 0, 2], 'front 起点')
  const frontPoint = (await draw()).points[0]
  expect(
    frontPoint !== undefined && near(frontPoint[1], 0, 1e-6),
    '点击点落在 Front 平面上（y=0）',
    JSON.stringify(frontPoint ?? null),
  )
  expect(
    frontPoint !== undefined && near(frontPoint[0], 1, 0.01) && near(frontPoint[2], 2, 0.01),
    'Front 平面上点击按工作平面坐标取点',
    JSON.stringify(frontPoint ?? null),
  )
  await commandInput().click()
  await page.keyboard.press('Escape')
  await wait(250)
  await page.evaluate(() => window.__cad3dGeo.cplanePreset('world'))
  expect((await cplane()).name === 'World XY', '恢复 World XY 工作平面', (await cplane()).name)

  /* ───────── ⑩ Shift 轴锁 ───────── */
  await startCommand('line', '启动轴锁测试直线')
  await fillAndEnter('0,0,0')
  const lockPos = await project([3, 2, 0])
  await page.keyboard.down('Shift')
  await page.mouse.move(lockPos.x, lockPos.y, { steps: 5 })
  await wait(250)
  const locked = (await draw()).cursor
  await page.keyboard.up('Shift')
  expect(
    locked !== null && near(locked[0], 3, 0.01) && near(locked[1], 0, 1e-9),
    'Shift 把光标锁到位移最大的轴（x=3, y=0）',
    JSON.stringify(locked),
  )
  await commandInput().click()
  await page.keyboard.press('Escape')
  await wait(250)

  /* ───────── ⑪ dock 选项 chips：结束多段线 ───────── */
  // 捕捉基准直线还留在文档里，所以 chip 创建后的对象数是「基准 + 新多段线」。
  const beforeChipCount = await objectCount()
  await startCommand('pl', '启动多段线（chip 结束）')
  await fillAndEnter('0,0,0')
  await fillAndEnter('2,0,0')
  const chipLabels = await page.locator('[data-role="command-prompt-chip"]').allInnerTexts()
  expect(
    chipLabels.some((label) => label.includes('结束')) &&
      chipLabels.some((label) => label.includes('闭合')),
    '提示行有「结束 / 闭合」可点击选项',
    JSON.stringify(chipLabels),
  )
  await page
    .locator('[data-role="command-prompt-chip"]')
    .filter({ hasText: '结束' })
    .first()
    .click()
  await waitUntil(async () => (await objectCount()) === beforeChipCount + 1, 'chip 结束多段线')
  expect((await objectCount()) === beforeChipCount + 1, '点击「结束」chip 创建多段线')
  await fillAndEnter('u')
  await waitUntil(async () => (await objectCount()) === beforeChipCount, '撤销 chip 多段线')

  /* ───────── ⑫ 回归口径：0 控制台错误 / 原生 dialog ───────── */
  await shot('p236-05-final.png')
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
  expect((await pointCount()) === 0, '整轮验收没有留下点对象', String(await pointCount()))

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
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p236-fatal.png') })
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
  note('# P236 验收日志（交互式绘制 Line / Polyline）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
