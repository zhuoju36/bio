/**
 * P242 真机验收：命令选择双模式 C0（awaitSelection）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p242-acceptance.mjs
 *
 * 自起演示服务（端口 5298，隔离 /tmp/p242-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 无选择时 Delete / Hide / Move 按钮**不再禁用**（功能区口径）；
 *  ② Delete：无预选 → 进入 awaitSelection（dock prompt + 完成/取消 chips）；
 *     点选替换、Shift 加选、Ctrl 减选、真实鼠标框选；Enter 完成 → 2 个点
 *     删除、一条 undo；
 *  ③ Delete：预选 2 个点 → 不再进入选择阶段，直接执行；
 *  ④ Move：选线（类型非法）→ 提示“不是点”并留在选择阶段；Enter 仍拒绝；
 *     重选点 → Enter → 打开原有「移动点」对话框 → 提交 → 一条 undo；
 *  ⑤ Move：预选点 → 打开对话框（不是选择阶段）；
 *  ⑥ Hide：无预选 → 进入选择 → 框选 2 个点 → Enter → 隐藏 + 一条 undo；
 *  ⑦ Hide：预选 → 直接隐藏；
 *  ⑧ Esc：视口焦点与 dock 焦点两条路径都零写入并恢复进入前选择；
 *  ⑨ 命令行 `d` 同样进入选择阶段（不是“命令不可用”）；
 *  ⑩ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p242-01…04。
 *
 * 日志写 p242-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { activateTabForCommand, clickCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P242_PORT ?? 5298)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p242-arch-data'
const WORKSPACE_DIR = '/tmp/p242-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p242-verify-log.txt')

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

const postJson = (path, body) =>
  fetch(`${BASE}${path.replace(/^\//, '')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async (response) => {
    const text = await response.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    return { status: response.status, json, text }
  })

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

  /* ───────── ① API 夹具：3 个点 + 1 条直线 + 1 个圆 ───────── */
  const pointsResponse = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [-4, 0, 0] },
      { kind: 'point', point: [-1, 0, 0] },
      { kind: 'point', point: [2, 0, 0] },
    ],
  })
  expect(pointsResponse.status === 200, 'API 创建 3 个点', String(pointsResponse.status))
  const pointIds = (pointsResponse.json?.document?.objects ?? [])
    .filter((object) => object.kind === 'point')
    .map((object) => object.id)
  expect(pointIds.length === 3, '夹具点 id 数量 3', JSON.stringify(pointIds))

  const lineResponse = await postJson('/api/geo/objects', {
    kind: 'line',
    start: [-3, 2.5, 0],
    end: [3, 2.5, 0],
  })
  expect(
    lineResponse.status === 200 && typeof lineResponse.json?.id === 'string',
    'API 创建直线（Move 的非法类型夹具）',
    `${lineResponse.status} ${lineResponse.text.slice(0, 120)}`,
  )
  const lineId = lineResponse.json?.id

  const circleResponse = await postJson('/api/geo/objects', {
    kind: 'circle',
    center: [0, -3, 0],
    normal: [0, 0, 1],
    radius: 1,
  })
  expect(circleResponse.status === 200, 'API 创建圆', String(circleResponse.status))

  const FIXTURE_COUNT = 5

  /* ───────── ② 打开页面 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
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
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(900)
  /** 夹具是 API 创建的：服务端历史里已有 3 条记录，后续断言一律用相对深度。 */
  const fixtureHistoryDepth = await page.evaluate(
    () => window.__cad3dGeo.state().history.depth,
  )

  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const objects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const objectCount = async () => (await objects()).length
  const objectById = async (id) => (await objects()).find((object) => object.id === id)
  const historyDepth = async () =>
    await page.evaluate(() => window.__cad3dGeo.state().history.depth)
  const selectionIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const selectMany = (ids) =>
    page.evaluate((value) => {
      window.__cad3dGeo.selectMany(value)
      return window.__cad3dGeo.selectedIds()
    }, ids)
  const project = (id) => page.evaluate((value) => window.__cad3dGeo.project(value), id)
  const session = () => page.evaluate(() => window.__cad3dGeo.commandSession())
  const sessionInput = (text) =>
    page.evaluate((value) => window.__cad3dGeo.commandSessionInput(value), text)
  const promptInfo = () => page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  const visibility = () => page.evaluate(() => window.__cad3dGeo.visibility())
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const canvasBox = async () => {
    const box = await page.locator('canvas.bio-cad3d-canvas').boundingBox()
    if (box === null) throw new Error('三维画布不在页面上')
    return box
  }
  const clickBlank = async () => {
    const box = await canvasBox()
    await page.mouse.click(box.x + box.width - 70, box.y + 50)
    await wait(300)
  }
  const clickObject = async (id, key = null) => {
    const position = await project(id)
    if (position === null) throw new Error(`对象 ${id} 不在画面内`)
    if (key !== null) await page.keyboard.down(key)
    await page.mouse.move(position.x, position.y, { steps: 4 })
    await wait(120)
    await page.mouse.click(position.x, position.y)
    if (key !== null) await page.keyboard.up(key)
    await wait(320)
  }
  /** 左→右窗口框选：以两个对象的屏幕点为中心各留 35 px。 */
  const dragBoxAround = async (ids) => {
    const positions = []
    for (const id of ids) {
      const position = await project(id)
      if (position === null) throw new Error(`对象 ${id} 不在画面内，无法框选`)
      positions.push(position)
    }
    const left = Math.min(...positions.map((point) => point.x)) - 35
    const right = Math.max(...positions.map((point) => point.x)) + 35
    const top = Math.min(...positions.map((point) => point.y)) - 35
    const bottom = Math.max(...positions.map((point) => point.y)) + 35
    await page.mouse.move(left, top)
    await page.mouse.down()
    await page.mouse.move(right, bottom, { steps: 10 })
    await page.mouse.up()
    await wait(450)
  }
  const commandState = async (commandId) => {
    await activateTabForCommand(page, commandId)
    const button = page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
    return {
      visible: (await button.count()) === 1 && (await button.first().isVisible()),
      ariaDisabled: await button.first().getAttribute('aria-disabled'),
      title: await button.first().getAttribute('title'),
    }
  }
  const startSession = async (commandId, label) => {
    await clickCommand(page, commandId)
    await waitUntil(async () => (await session()).active === true, label)
    return session()
  }
  const finishWithDockEnter = async () => {
    await commandInput().click()
    await commandInput().fill('')
    await page.keyboard.press('Enter')
    await wait(350)
  }

  expect((await objectCount()) === FIXTURE_COUNT, '夹具对象数 5', String(await objectCount()))
  expect((await selectionIds()).length === 0, '验收起点：无选择')

  /* ───────── ③ 功能区入口：无选择也不禁用 ───────── */
  for (const [commandId, label] of [
    ['cad3d.geo.delete', '删除'],
    ['cad3d.edit.hide', '隐藏'],
    ['cad3d.geo.move', '移动点'],
  ]) {
    const state = await commandState(commandId)
    expect(state.visible, `功能区有「${label}」按钮`, commandId)
    expect(state.ariaDisabled !== 'true', `无选择时「${label}」不禁用`, String(state.ariaDisabled))
  }

  /* ───────── ④ Delete：无预选 → awaitSelection → 点选/加/减/框选 → Enter ───────── */
  await selectMany([])
  await clickBlank()
  const started = await startSession('cad3d.geo.delete', '删除进入选择阶段')
  expect(started.commandId === 'cad3d.geo.delete', '会话命令 id = 删除', String(started.commandId))
  expect(started.stage === 'awaitSelection', '会话 stage = awaitSelection', String(started.stage))
  expect(started.count === 0, '进入选择时没有候选')
  expect(/请选择几何对象/.test(started.prompt), 'prompt 说明要选择几何对象', started.prompt)
  const deletePrompt = await promptInfo()
  expect(
    deletePrompt.custom !== null &&
      /Enter 完成，Esc 取消/.test(deletePrompt.custom.text),
    'P235 prompt API 显示选择操作说明',
    String(deletePrompt.custom?.text),
  )
  expect(
    deletePrompt.options.some((item) => item.label === '完成 Enter') &&
      deletePrompt.options.some((item) => item.label === '取消 Esc'),
    '提示行提供「完成 / 取消」可点击选项',
    JSON.stringify(deletePrompt.options.map((item) => item.label)),
  )
  expect(
    (await historyDepth()) === fixtureHistoryDepth,
    '进入选择阶段不写文档',
    `${await historyDepth()} vs ${fixtureHistoryDepth}`,
  )

  await clickObject(pointIds[0])
  let current = await session()
  expect(current.ids.length === 1 && current.ids[0] === pointIds[0], '点选加入第 1 个点', JSON.stringify(current.ids))
  await clickObject(pointIds[1], 'Shift')
  current = await session()
  expect(current.ids.length === 2, 'Shift 点选加选第 2 个点', JSON.stringify(current.ids))
  await clickObject(pointIds[1], 'Control')
  current = await session()
  expect(current.ids.length === 1 && current.ids[0] === pointIds[0], 'Ctrl 点选减掉第 2 个点', JSON.stringify(current.ids))
  expect((await objectCount()) === FIXTURE_COUNT, '点选阶段不写文档')
  await shot('p242-01-delete-await-selection.png')

  await clickBlank()
  expect((await session()).count === 0, '空白点击清空候选但仍在选择阶段')
  expect((await session()).active === true, '空白点击不结束选择阶段')
  await dragBoxAround([pointIds[0], pointIds[1]])
  current = await session()
  expect(
    current.active === true && current.ids.length === 2,
    '真实鼠标框选选中 2 个点',
    JSON.stringify(current.ids),
  )
  const depthBeforeDelete = await historyDepth()
  await finishWithDockEnter()
  await waitUntil(async () => (await objectCount()) === FIXTURE_COUNT - 2, '删除 2 个点')
  expect((await objectCount()) === FIXTURE_COUNT - 2, 'Enter 完成删除 2 个对象')
  expect((await session()).active === false, '完成后退出选择阶段')
  expect((await historyDepth()) === depthBeforeDelete + 1, '删除 2 个对象只占 1 条 undo', String(await historyDepth()))
  expect((await promptInfo()).custom === null, '完成后清掉选择提示')
  await page.evaluate(() => window.__cad3dGeo.commandLine.run('u'))
  await waitUntil(async () => (await objectCount()) === FIXTURE_COUNT, '撤销删除')
  expect((await historyDepth()) === depthBeforeDelete, '一条 undo 恢复删除的 2 个对象')

  /* ───────── ⑤ Delete：预选直接执行 ───────── */
  await selectMany([pointIds[0], pointIds[1]])
  const depthBeforeDirect = await historyDepth()
  await clickCommand(page, 'cad3d.geo.delete')
  await wait(400)
  expect((await session()).active === false, '预选满足时不再进入选择阶段')
  await waitUntil(async () => (await objectCount()) === FIXTURE_COUNT - 2, '预选直接删除')
  expect((await historyDepth()) === depthBeforeDirect + 1, '预选删除同样只占 1 条 undo')
  await page.evaluate(() => window.__cad3dGeo.commandLine.run('u'))
  await waitUntil(async () => (await objectCount()) === FIXTURE_COUNT, '撤销预选删除')

  /* ───────── ⑥ Move：类型非法重选 + 原有对话框 + 一条 undo ───────── */
  await selectMany([])
  await clickBlank()
  const moveSession = await startSession('cad3d.geo.move', '移动点进入选择阶段')
  expect(
    moveSession.label === '点' && moveSession.max === 1,
    '移动点 selection 元数据 = 恰 1 个点',
    JSON.stringify({ label: moveSession.label, max: moveSession.max }),
  )
  await clickObject(lineId)
  current = await session()
  expect(current.active === true, '点到直线仍留在选择阶段')
  expect(current.ids.length === 0, '非法类型不进入候选', JSON.stringify(current.ids))
  expect(/不是点/.test(current.error), '提示「直线不是点」并要求重选', current.error)
  await shot('p242-02-move-invalid-type.png')
  const depthBeforeMove = await historyDepth()
  await finishWithDockEnter()
  current = await session()
  expect(
    current.active === true && /请选择点|不是点/.test(current.error),
    'Enter 时选择仍非法 → 留在选择阶段',
    JSON.stringify({ active: current.active, error: current.error }),
  )
  expect((await historyDepth()) === depthBeforeMove, '非法 Enter 零写入')

  await clickObject(pointIds[2])
  current = await session()
  expect(current.ids.length === 1 && current.ids[0] === pointIds[2], '重选到点对象', JSON.stringify(current.ids))
  expect(current.error === '', '重选成功后清掉错误提示')
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-geo-dialog="move-point"]', { timeout: 30000 })
  expect(true, 'Enter 完成选择后打开原有「移动点」对话框')
  expect((await session()).active === false, '打开对话框前已退出选择阶段')
  const depthBeforeMoveSubmit = await historyDepth()
  await page.locator('[data-geo-dialog="move-point"] [data-geo-axis="x"]').fill('7')
  // 对话框 footer 在 form 之外（bio-geo-dialog-footer），按 P217 的稳定契约点提交。
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="move-point"]', {
    state: 'detached',
    timeout: 120000,
  })
  await waitUntil(async () => (await objectById(pointIds[2]))?.point?.[0] === 7, '点移动完成')
  expect((await historyDepth()) === depthBeforeMoveSubmit + 1, '移动点 = 一条 undo')
  await page.evaluate(() => window.__cad3dGeo.commandLine.run('u'))
  await waitUntil(async () => (await objectById(pointIds[2]))?.point?.[0] === 2, '撤销移动点')

  /* ───────── ⑦ Move：预选直接打开对话框（不是选择阶段） ───────── */
  await selectMany([pointIds[2]])
  await clickCommand(page, 'cad3d.geo.move')
  await page.waitForSelector('[data-geo-dialog="move-point"]', { timeout: 30000 })
  expect((await session()).active === false, '预选点执行移动点不进入选择阶段')
  const depthBeforeDialogCancel = await historyDepth()
  await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
  await page.waitForSelector('[data-geo-dialog="move-point"]', {
    state: 'detached',
    timeout: 30000,
  })
  expect((await historyDepth()) === depthBeforeDialogCancel, '取消移动对话框零写入')

  /* ───────── ⑧ 预选类型非法：进入选择并先报原因，Enter 拒绝 ───────── */
  await selectMany([lineId])
  await clickCommand(page, 'cad3d.geo.move')
  await waitUntil(async () => (await session()).active === true, '预选直线 → 进入选择阶段')
  current = await session()
  expect(current.ids.length === 1 && current.ids[0] === lineId, '保留预选对象作为候选')
  expect(/不是点/.test(current.error), '进入时直接说明预选类型非法', current.error)
  await finishWithDockEnter()
  expect((await session()).active === true, '预选非法时 Enter 仍留在选择阶段')
  expect((await sessionInput('x'))?.ok === true, 'dock 输入 x 取消选择')
  expect((await selectionIds()).join(',') === lineId, 'Esc/取消恢复进入前的选择')

  /* ───────── ⑨ Hide：无预选 → 框选 → Enter；预选直接隐藏 ───────── */
  await selectMany([])
  await clickBlank()
  const hideSession = await startSession('cad3d.edit.hide', '隐藏进入选择阶段')
  expect(hideSession.commandId === 'cad3d.edit.hide', '会话命令 id = 隐藏')
  expect((await visibility()).hiddenIds.length === 0, '隐藏前没有对象级隐藏')
  await dragBoxAround([pointIds[0], pointIds[1]])
  current = await session()
  expect(current.active === true && current.ids.length === 2, '隐藏选择阶段框选 2 个点', JSON.stringify(current.ids))
  const depthBeforeHide = await historyDepth()
  await finishWithDockEnter()
  await waitUntil(async () => (await visibility()).hiddenIds.length === 2, '隐藏 2 个点')
  expect((await objectById(pointIds[0]))?.style?.visible === false, '第 1 个点对象级 visible=false')
  expect((await historyDepth()) === depthBeforeHide + 1, '隐藏 2 个对象只占 1 条 undo')
  await page.evaluate(() => window.__cad3dGeo.commandLine.run('u'))
  await waitUntil(async () => (await visibility()).hiddenIds.length === 0, '撤销隐藏')

  await selectMany([pointIds[0]])
  const depthBeforeHideDirect = await historyDepth()
  await clickCommand(page, 'cad3d.edit.hide')
  await wait(400)
  expect((await session()).active === false, '预选满足时隐藏不再进入选择阶段')
  await waitUntil(async () => (await visibility()).hiddenIds.length === 1, '预选直接隐藏')
  expect((await historyDepth()) === depthBeforeHideDirect + 1, '预选隐藏 = 一条 undo')
  await page.evaluate(() => window.__cad3dGeo.commandLine.run('u'))
  await waitUntil(async () => (await visibility()).hiddenIds.length === 0, '撤销预选隐藏')

  /* ───────── ⑩ Esc：视口焦点与 dock 焦点都零写入 ───────── */
  await selectMany([])
  await clickBlank()
  let depthBeforeEsc = await historyDepth()
  await startSession('cad3d.geo.delete', '删除（Esc 视口焦点）')
  await clickObject(pointIds[0])
  expect((await session()).count === 1, 'Esc 前已有候选')
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.keyboard.press('Escape')
  await wait(350)
  expect((await session()).active === false, '视口焦点 Esc 退出选择阶段')
  expect((await objectCount()) === FIXTURE_COUNT, '视口焦点 Esc 零写入（对象数不变）')
  expect((await historyDepth()) === depthBeforeEsc, '视口焦点 Esc 不产生 undo')
  expect((await selectionIds()).length === 0, '视口焦点 Esc 恢复进入前的空选择')
  expect((await promptInfo()).custom === null, 'Esc 后清掉选择提示')

  depthBeforeEsc = await historyDepth()
  await startSession('cad3d.geo.delete', '删除（Esc dock 焦点）')
  await clickObject(pointIds[0])
  await commandInput().click()
  await page.keyboard.press('Escape')
  await wait(350)
  expect((await session()).active === false, 'dock 焦点 Esc 退出选择阶段')
  expect((await objectCount()) === FIXTURE_COUNT, 'dock 焦点 Esc 零写入')
  expect((await historyDepth()) === depthBeforeEsc, 'dock 焦点 Esc 不产生 undo')

  /* ───────── ⑪ 命令行入口：d 进入选择阶段，而不是“命令不可用” ───────── */
  const lineResult = await page.evaluate(() => window.__cad3dGeo.commandLine.run('d'))
  expect(lineResult.ok === true, '命令行 d 可执行', JSON.stringify(lineResult).slice(0, 200))
  await waitUntil(async () => (await session()).active === true, '命令行 d 进入选择阶段')
  expect((await session()).commandId === 'cad3d.geo.delete', '命令行 d 解析到删除命令')
  const cancelResult = await sessionInput('x')
  expect(cancelResult?.ok === true, '选择阶段输入 x 取消')
  expect((await session()).active === false, '取消后退出选择阶段')

  /* ───────── ⑫ 收尾口径 ───────── */
  await shot('p242-03-hide-box-done.png')
  await shot('p242-04-final.png')
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
  expect((await objectCount()) === FIXTURE_COUNT, '整轮验收文档对象数回到夹具值')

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
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p242-fatal.png') })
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
  note('# P242 验收日志（命令选择双模式 C0 / awaitSelection）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
