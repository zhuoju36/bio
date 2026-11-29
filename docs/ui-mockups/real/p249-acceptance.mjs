/**
 * P249 真机验收：命令选择双模式 C1（剩余“有选择才可用”的常用命令）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p249-acceptance.mjs
 *
 * 自起演示服务（端口 5299，隔离 /tmp/p249-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 功能区可用性：隔离 / 编组 / 取消编组 / 选择同组 / 移动·旋转·缩放·复制 /
 *     镜像·阵列 / 移到图层 在**无选择**时不再禁用；新建图层保持可用；
 *     显示全部、清空选择保持各自原口径（不看选择，看隐藏记录/当前选择）；
 *  ② 隔离：无预选进入 awaitSelection（dock 提示 + 完成/取消 chips）、点选、
 *     Enter → 一条 undo；隔离后「显示选中」恢复整组；
 *  ③ 编组：无预选进入选择；只选 1 个时 Enter 拒绝并留在选择阶段；选到 2 个
 *     → Enter → 原有编组对话框 → 提交 → 一条 undo；预选 ≥2 直接开对话框；
 *  ④ 取消编组 / 选择同组：预选组员直接执行；预选无组对象进入选择并提示
 *     「不在任何组里」（非法重选零写入）；选择同组预选/无预选都能选整组；
 *  ⑤ 变换：移动无预选 → 选 2 点 → Enter → 对话框 → 提交 → 一条 undo；
 *     旋转/缩放/复制/镜像/阵列无预选各自进入选择并 Esc/x 取消（零写入）；
 *     预选满足时直接开对话框（不再进入选择）；预选标注对象 → 选择阶段拒绝
 *     「标注对象，不能移动」且 Esc 恢复原选择；
 *  ⑥ 移到图层：无预选 → 选择 → Enter → 原有对话框 → 选 ly-2 → 一条 undo；
 *     预选 → 直接开对话框，取消零写入；
 *  ⑦ Esc：视口焦点与 dock 焦点两条路径都零写入并恢复进入前选择；
 *  ⑧ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 4 张。
 *
 * 日志写 p249-verify-log.txt。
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
const PORT = Number(process.env.BIO_P249_PORT ?? 5299)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p249-arch-data'
const WORKSPACE_DIR = '/tmp/p249-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p249-verify-log.txt')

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

  /* ───────── ① API 夹具：3 点 + 直线 + 圆 + 线性尺寸 + 第 2 图层 ───────── */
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
    'API 创建直线',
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

  const dimensionResponse = await postJson('/api/geo/objects', {
    kind: 'linear-dimension',
    start: pointIds[0],
    end: pointIds[1],
    offset: [0, 0, 0.5],
  })
  expect(
    dimensionResponse.status === 200 && typeof dimensionResponse.json?.id === 'string',
    'API 创建线性尺寸（变换的非法类型夹具）',
    `${dimensionResponse.status} ${dimensionResponse.text.slice(0, 160)}`,
  )
  const dimensionId = dimensionResponse.json?.id

  const layerResponse = await postJson('/api/geo/layers', { name: '层B' })
  expect(layerResponse.status === 200, 'API 创建第 2 图层', String(layerResponse.status))
  const layerIdB = layerResponse.json?.id
  expect(typeof layerIdB === 'string' && layerIdB !== '', '第 2 图层 id 可读', String(layerIdB))

  const FIXTURE_COUNT = 6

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
  /** 夹具是 API 创建的：服务端历史里已有若干记录，后续断言一律用相对深度。 */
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
  const groupOfId = (id) =>
    page.evaluate(
      (value) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === value)
          ?.style?.group ?? '',
      id,
    )
  const undo = async () => {
    await page.evaluate(() => window.__cad3dGeo.commandLine.run('u'))
    await wait(500)
  }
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
  const commandState = async (commandId) => {
    await activateTabForCommand(page, commandId)
    const button = page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
    const count = await button.count()
    return {
      visible: count === 1 && (await button.first().isVisible()),
      ariaDisabled: count === 1 ? await button.first().getAttribute('aria-disabled') : null,
      title: count === 1 ? await button.first().getAttribute('title') : null,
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
    await wait(450)
  }
  const cancelSession = async () => {
    await sessionInput('x')
    await wait(250)
  }
  const fillDialogParam = (kind, param, value) =>
    page.locator(`[data-geo-dialog="${kind}"] [data-geo-param="${param}"]`).fill(String(value))
  const selectDialogParam = (kind, param, value) =>
    page
      .locator(`[data-geo-dialog="${kind}"] [data-geo-param="${param}"]`)
      .selectOption(String(value))
  const waitDialog = async (kind) => {
    await page.waitForSelector(`[data-geo-dialog="${kind}"]`, { timeout: 30000 })
  }
  const dialogCount = (kind) => page.locator(`[data-geo-dialog="${kind}"]`).count()
  const submitDialog = async (kind) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    await page.waitForSelector(`[data-geo-dialog="${kind}"]`, {
      state: 'detached',
      timeout: 120000,
    })
    await wait(450)
  }
  const cancelDialog = async (kind) => {
    await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
    await page.waitForSelector(`[data-geo-dialog="${kind}"]`, {
      state: 'detached',
      timeout: 30000,
    })
    await wait(350)
  }
  const clearSelection = async () => {
    await selectMany([])
    await wait(150)
  }

  expect((await objectCount()) === FIXTURE_COUNT, `夹具对象数 ${FIXTURE_COUNT}`, String(await objectCount()))
  expect((await selectionIds()).length === 0, '验收起点：无选择')

  /* ───────── ③ 功能区入口：无选择也不禁用（C1 迁移面） ───────── */
  const enabledCommands = [
    ['cad3d.edit.isolate', '隔离'],
    ['cad3d.edit.group', '编组'],
    ['cad3d.edit.ungroup', '取消编组'],
    ['cad3d.edit.select-group', '选择同组'],
    ['cad3d.edit.move', '移动'],
    ['cad3d.edit.rotate', '旋转'],
    ['cad3d.edit.scale', '缩放'],
    ['cad3d.edit.copy', '复制'],
    ['cad3d.edit.mirror', '镜像'],
    ['cad3d.edit.array', '阵列'],
    ['cad3d.geo.assign-layer', '移到图层'],
    ['cad3d.geo.layer-new', '新建图层'],
  ]
  for (const [commandId, label] of enabledCommands) {
    const state = await commandState(commandId)
    expect(state.visible, `功能区有「${label}」按钮`, commandId)
    expect(state.ariaDisabled !== 'true', `无选择时「${label}」不禁用`, String(state.ariaDisabled))
  }

  /* 保持原口径的命令：显示全部看隐藏记录、清空选择看当前选择、全选/反选看文档。 */
  const showAllState = await commandState('cad3d.edit.show-all')
  expect(showAllState.ariaDisabled === 'true', '无隐藏时「显示全部」保持禁用', String(showAllState.ariaDisabled))
  expect(/没有隐藏/.test(String(showAllState.title)), '「显示全部」禁用原因 = 没有隐藏对象', String(showAllState.title))
  const showSelectedState = await commandState('cad3d.edit.show-selected')
  expect(
    showSelectedState.ariaDisabled === 'true',
    '没有隐藏记录时「显示选中」保持禁用',
    String(showSelectedState.ariaDisabled),
  )
  const selectNoneState = await commandState('cad3d.edit.select-none')
  expect(
    selectNoneState.ariaDisabled === 'true',
    '无选择时「清空选择」保持禁用（看当前选择，不属于 C1 迁移面）',
    String(selectNoneState.ariaDisabled),
  )
  for (const commandId of ['cad3d.edit.select-all', 'cad3d.edit.select-invert']) {
    const state = await commandState(commandId)
    expect(state.ariaDisabled !== 'true', `「${commandId}」保持可用`, String(state.ariaDisabled))
  }

  /* ───────── ④ 隔离：无预选 → awaitSelection → Enter → 一条 undo ───────── */
  await clearSelection()
  const isolateStarted = await startSession('cad3d.edit.isolate', '隔离进入选择阶段')
  expect(isolateStarted.commandId === 'cad3d.edit.isolate', '会话命令 id = 隔离', String(isolateStarted.commandId))
  expect(isolateStarted.stage === 'awaitSelection', '隔离会话 stage = awaitSelection', String(isolateStarted.stage))
  expect(isolateStarted.count === 0, '隔离进入时没有候选')
  expect(/请选择几何对象/.test(isolateStarted.prompt), '隔离 prompt 说明要选择几何对象', isolateStarted.prompt)
  const isolatePrompt = await promptInfo()
  expect(
    isolatePrompt.options.some((item) => item.label === '完成 Enter') &&
      isolatePrompt.options.some((item) => item.label === '取消 Esc'),
    '隔离提示行提供「完成 / 取消」可点击选项',
    JSON.stringify(isolatePrompt.options.map((item) => item.label)),
  )
  expect((await historyDepth()) === fixtureHistoryDepth, '进入隔离选择阶段不写文档', `${await historyDepth()} vs ${fixtureHistoryDepth}`)
  await clickObject(pointIds[0])
  let current = await session()
  expect(current.ids.length === 1 && current.ids[0] === pointIds[0], '隔离点选加入 1 个对象', JSON.stringify(current.ids))
  await shot('p249-01-isolate-await.png')
  const depthBeforeIsolate = await historyDepth()
  await finishWithDockEnter()
  await waitUntil(async () => (await visibility()).hiddenIds.length === FIXTURE_COUNT - 1, '隔离其余对象')
  expect((await session()).active === false, '隔离 Enter 后退出选择阶段')
  expect(
    (await visibility()).hiddenIds.includes(pointIds[0]) === false,
    '被隔离选中的对象保持可见',
  )
  expect(
    (await historyDepth()) === depthBeforeIsolate + 1,
    '隔离只占 1 条 undo',
    String(await historyDepth()),
  )
  const showSelectedAfterIsolate = await commandState('cad3d.edit.show-selected')
  expect(
    showSelectedAfterIsolate.ariaDisabled !== 'true',
    '隔离后「显示选中」可用（显示看隐藏记录，不看选择）',
    String(showSelectedAfterIsolate.ariaDisabled),
  )
  await clickCommand(page, 'cad3d.edit.show-selected')
  await waitUntil(async () => (await visibility()).hiddenIds.length === 0, '显示选中恢复隔离对象')
  expect((await visibility()).hiddenIds.length === 0, '隔离 → 显示选中往返恢复全部对象')
  /* 撤销「显示选中」回到隔离态，再撤销「隔离」回到初始可见。 */
  await undo()
  await undo()
  expect((await visibility()).hiddenIds.length === 0, '两次 undo 回到无隐藏状态')
  expect((await historyDepth()) === depthBeforeIsolate, '撤销后历史深度回到隔离前', String(await historyDepth()))

  await selectMany([pointIds[0], pointIds[1]])
  const depthBeforeIsolateDirect = await historyDepth()
  await clickCommand(page, 'cad3d.edit.isolate')
  await wait(400)
  expect((await session()).active === false, '预选满足时隔离不再进入选择阶段')
  await waitUntil(async () => (await visibility()).hiddenIds.length === FIXTURE_COUNT - 2, '预选直接隔离')
  expect(
    (await historyDepth()) === depthBeforeIsolateDirect + 1,
    '预选隔离 = 一条 undo',
    String(await historyDepth()),
  )
  await undo()
  await waitUntil(async () => (await visibility()).hiddenIds.length === 0, '撤销预选隔离')
  expect((await visibility()).hiddenIds.length === 0, '撤销预选隔离恢复全部可见')

  /* ───────── ⑤ 编组：选择阶段 min 2、Enter 拒绝、对话框、一条 undo ───────── */
  await clearSelection()
  const depthBeforeGroupSession = await historyDepth()
  const groupStarted = await startSession('cad3d.edit.group', '编组进入选择阶段')
  expect(groupStarted.commandId === 'cad3d.edit.group', '会话命令 id = 编组', String(groupStarted.commandId))
  expect(groupStarted.min === 2, '编组选择元数据要求至少 2 个', String(groupStarted.min))
  await clickObject(pointIds[0])
  await finishWithDockEnter()
  current = await session()
  expect(
    current.active === true && /至少选择 2 个/.test(current.error),
    '只选 1 个时 Enter 拒绝并留在选择阶段',
    JSON.stringify({ active: current.active, error: current.error }),
  )
  expect((await historyDepth()) === depthBeforeGroupSession, '编组选择不足时零写入')
  await clickObject(pointIds[1], 'Shift')
  current = await session()
  expect(current.ids.length === 2, 'Shift 加选到 2 个对象', JSON.stringify(current.ids))
  await finishWithDockEnter()
  await waitDialog('group')
  expect((await session()).active === false, '编组 Enter 完成选择后打开原有对话框')
  const depthBeforeGroup = await historyDepth()
  await fillDialogParam('group', 'name', '组C')
  await submitDialog('group')
  await waitUntil(
    async () => (await groupOfId(pointIds[0])) === '组C' && (await groupOfId(pointIds[1])) === '组C',
    '编组写入 2 个对象',
  )
  expect((await groupOfId(pointIds[0])) === '组C', '点选编组写入第 1 个对象')
  expect((await historyDepth()) === depthBeforeGroup + 1, '编组 2 个对象 = 一条 undo', String(await historyDepth()))
  await undo()
  await waitUntil(async () => (await groupOfId(pointIds[0])) === '', '撤销编组')
  expect((await groupOfId(pointIds[1])) === '', '撤销后两个对象都无组')

  await selectMany([pointIds[0], pointIds[1]])
  await clickCommand(page, 'cad3d.edit.group')
  await waitDialog('group')
  expect((await session()).active === false, '预选 2 个时编组不再进入选择阶段')
  const depthBeforeGroupCancel = await historyDepth()
  await cancelDialog('group')
  expect((await historyDepth()) === depthBeforeGroupCancel, '取消编组对话框零写入')

  /* ───────── ⑥ 取消编组 / 选择同组 ───────── */
  // 先造一个真实的组：预选 2 个 → 编组「组D」。
  await selectMany([pointIds[0], pointIds[1]])
  await clickCommand(page, 'cad3d.edit.group')
  await waitDialog('group')
  await fillDialogParam('group', 'name', '组D')
  await submitDialog('group')
  await waitUntil(async () => (await groupOfId(pointIds[0])) === '组D', '夹具组「组D」写入')

  await selectMany([pointIds[0]])
  await clickCommand(page, 'cad3d.edit.select-group')
  await wait(400)
  expect((await session()).active === false, '预选组员时「选择同组」直接执行')
  await waitUntil(async () => (await selectionIds()).length === 2, '选择同组选中整组')
  expect(
    (await selectionIds()).join(',') === [pointIds[0], pointIds[1]].join(','),
    '选择同组选中组内两个成员',
    JSON.stringify(await selectionIds()),
  )

  await clearSelection()
  const selectGroupStarted = await startSession('cad3d.edit.select-group', '选择同组进入选择阶段')
  expect(selectGroupStarted.commandId === 'cad3d.edit.select-group', '会话命令 id = 选择同组')
  await clickObject(pointIds[1])
  await finishWithDockEnter()
  await waitUntil(async () => (await selectionIds()).length === 2, '选择同组（无预选）选中整组')
  expect((await session()).active === false, '选择同组完成后退出选择阶段')

  await selectMany([pointIds[2]])
  const depthBeforeUngroupSession = await historyDepth()
  const ungroupStarted = await startSession('cad3d.edit.ungroup', '取消编组进入选择阶段')
  expect(ungroupStarted.commandId === 'cad3d.edit.ungroup', '会话命令 id = 取消编组')
  current = await session()
  expect(/不在任何组里/.test(current.error), '预选无组对象时取消编组先报原因', current.error)
  expect((await historyDepth()) === depthBeforeUngroupSession, '非法预选不写文档')
  await clickObject(pointIds[0])
  current = await session()
  expect(current.ids.includes(pointIds[0]), '重选到组成员（整组展开）', JSON.stringify(current.ids))
  expect(current.error === '', '重选组成员后清掉错误提示')
  const depthBeforeUngroup = await historyDepth()
  await finishWithDockEnter()
  await waitUntil(async () => (await groupOfId(pointIds[0])) === '', '取消编组清除组名')
  expect((await groupOfId(pointIds[1])) === '', '取消编组同时清除同组另一个对象')
  expect((await historyDepth()) === depthBeforeUngroup + 1, '取消编组 = 一条 undo', String(await historyDepth()))
  await undo()
  await waitUntil(async () => (await groupOfId(pointIds[0])) === '组D', '撤销取消编组')

  await selectMany([pointIds[1]])
  const depthBeforeUngroupDirect = await historyDepth()
  await clickCommand(page, 'cad3d.edit.ungroup')
  await wait(500)
  expect((await session()).active === false, '预选组员时取消编组直接执行')
  await waitUntil(async () => (await groupOfId(pointIds[1])) === '', '预选直接取消编组')
  expect((await historyDepth()) === depthBeforeUngroupDirect + 1, '预选取消编组 = 一条 undo')
  await undo()
  await waitUntil(async () => (await groupOfId(pointIds[1])) === '组D', '撤销预选取消编组')
  /* 清掉「组D」（两个成员都要选）：后面单击不再整组展开，Esc 用例才能精确
     断言“候选 1 个”。 */
  await selectMany([pointIds[0], pointIds[1]])
  await page.evaluate(() => window.__cad3dGeo.ungroupSelection())
  await waitUntil(async () => (await groupOfId(pointIds[0])) === '', '清理夹具组')
  expect(
    (await groupOfId(pointIds[0])) === '' && (await groupOfId(pointIds[1])) === '',
    '清理夹具组后两个对象都无组',
  )

  /* ───────── ⑦ 移动：无预选选 2 点 → 对话框 → 一条 undo ───────── */
  await clearSelection()
  const moveStarted = await startSession('cad3d.edit.move', '移动进入选择阶段')
  expect(moveStarted.commandId === 'cad3d.edit.move', '会话命令 id = 移动')
  expect(moveStarted.label === '几何对象', '移动 selection label = 几何对象', String(moveStarted.label))
  await clickObject(pointIds[0])
  await clickObject(pointIds[1], 'Shift')
  current = await session()
  expect(current.ids.length === 2, '移动选择阶段选到 2 个点', JSON.stringify(current.ids))
  await finishWithDockEnter()
  await waitDialog('transform-move')
  expect((await session()).active === false, '移动 Enter 完成选择后打开原有对话框')
  const depthBeforeMove = await historyDepth()
  await fillDialogParam('transform-move', 'dx', '1')
  await submitDialog('transform-move')
  await waitUntil(async () => (await objectById(pointIds[0]))?.point?.[0] === -3, '移动写入第 1 个点')
  expect((await objectById(pointIds[0]))?.point?.[0] === -3, '移动后点 1 的 x = -3')
  expect((await objectById(pointIds[1]))?.point?.[0] === 0, '移动后点 2 的 x = 0')
  expect((await historyDepth()) === depthBeforeMove + 1, '移动 2 个对象 = 一条 undo', String(await historyDepth()))
  await undo()
  await waitUntil(async () => (await objectById(pointIds[0]))?.point?.[0] === -4, '撤销移动')

  await selectMany([pointIds[0]])
  await clickCommand(page, 'cad3d.edit.move')
  await waitDialog('transform-move')
  expect((await session()).active === false, '预选移动不再进入选择阶段')
  const depthBeforeMoveCancel = await historyDepth()
  await cancelDialog('transform-move')
  expect((await historyDepth()) === depthBeforeMoveCancel, '取消移动对话框零写入')

  /* ───────── ⑧ 预选标注对象：非法重选 + Esc 恢复 ───────── */
  await selectMany([dimensionId])
  await clickCommand(page, 'cad3d.edit.move')
  await waitUntil(async () => (await session()).active === true, '预选标注 → 进入选择阶段')
  current = await session()
  expect(current.ids.length === 1 && current.ids[0] === dimensionId, '保留预选标注作为候选')
  expect(/标注对象，不能移动/.test(current.error), '进入时直接说明标注不能移动', current.error)
  const depthBeforeAnnotation = await historyDepth()
  await finishWithDockEnter()
  current = await session()
  expect(current.active === true, '标注预选 Enter 仍留在选择阶段')
  expect((await historyDepth()) === depthBeforeAnnotation, '标注预选 Enter 零写入')
  await cancelSession()
  expect((await session()).active === false, 'Esc/x 取消标注选择')
  expect((await selectionIds()).join(',') === dimensionId, '取消恢复进入前的标注选择')
  await shot('p249-02-transform-annotation.png')
  await clearSelection()

  /* ───────── ⑨ 旋转/缩放/复制/镜像/阵列：无预选进入选择，Esc/x 零写入 ───────── */
  for (const [commandId, title, cancelBy] of [
    ['cad3d.edit.rotate', '旋转', 'x'],
    ['cad3d.edit.scale', '缩放', 'x'],
    ['cad3d.edit.copy', '复制', 'escape'],
    ['cad3d.edit.mirror', '镜像', 'x'],
    ['cad3d.edit.array', '阵列', 'escape'],
  ]) {
    await clearSelection()
    const started = await startSession(commandId, `${title}进入选择阶段`)
    expect(started.commandId === commandId, `会话命令 id = ${title}`, String(started.commandId))
    expect(started.active === true && started.stage === 'awaitSelection', `${title}无预选进入选择阶段`)
    const depthBefore = await historyDepth()
    if (cancelBy === 'escape') {
      await page.evaluate(() => document.activeElement?.blur?.())
      await page.keyboard.press('Escape')
      await wait(350)
    } else {
      await cancelSession()
    }
    expect((await session()).active === false, `${title}取消后退出选择阶段`)
    expect((await historyDepth()) === depthBefore, `${title}取消零写入`)
    expect((await objectCount()) === FIXTURE_COUNT, `${title}取消后对象数不变`)
  }

  /* 预选满足：复制/镜像/阵列直接开对话框，不进入选择阶段。 */
  for (const [commandId, dialogKind, title] of [
    ['cad3d.edit.copy', 'transform-copy', '复制'],
    ['cad3d.edit.mirror', 'mirror', '镜像'],
    ['cad3d.edit.array', 'array', '阵列'],
  ]) {
    await selectMany([pointIds[0]])
    await clickCommand(page, commandId)
    await waitDialog(dialogKind)
    expect((await session()).active === false, `预选${title}不再进入选择阶段`)
    const depthBefore = await historyDepth()
    await cancelDialog(dialogKind)
    expect((await historyDepth()) === depthBefore, `取消${title}对话框零写入`)
  }
  await clearSelection()

  /* ───────── ⑩ 移到图层：无预选 → 选择 → Enter → 对话框 → 一条 undo ───────── */
  const assignStarted = await startSession('cad3d.geo.assign-layer', '移到图层进入选择阶段')
  expect(assignStarted.commandId === 'cad3d.geo.assign-layer', '会话命令 id = 移到图层')
  expect(assignStarted.min === 1, '移到图层 selection min = 1', String(assignStarted.min))
  await clickObject(pointIds[2])
  current = await session()
  expect(current.ids.length === 1 && current.ids[0] === pointIds[2], '移到图层选择阶段选中 1 个对象')
  await finishWithDockEnter()
  await waitDialog('assign-layer')
  expect((await session()).active === false, '移到图层 Enter 完成选择后打开原有对话框')
  const depthBeforeAssign = await historyDepth()
  await selectDialogParam('assign-layer', 'layer', layerIdB)
  await submitDialog('assign-layer')
  await waitUntil(async () => (await objectById(pointIds[2]))?.layerId === layerIdB, '对象移层写入')
  expect((await objectById(pointIds[2]))?.layerId === layerIdB, '移到图层后 layerId = 层B')
  expect((await historyDepth()) === depthBeforeAssign + 1, '移到图层 = 一条 undo', String(await historyDepth()))
  await undo()
  await waitUntil(async () => (await objectById(pointIds[2]))?.layerId !== layerIdB, '撤销移层')

  await selectMany([pointIds[0]])
  await clickCommand(page, 'cad3d.geo.assign-layer')
  await waitDialog('assign-layer')
  expect((await session()).active === false, '预选移到图层不再进入选择阶段')
  const depthBeforeAssignCancel = await historyDepth()
  await cancelDialog('assign-layer')
  expect((await historyDepth()) === depthBeforeAssignCancel, '取消移到图层对话框零写入')

  /* ───────── ⑪ Esc：视口焦点与 dock 焦点都零写入 ───────── */
  await clearSelection()
  let depthBeforeEsc = await historyDepth()
  await startSession('cad3d.edit.isolate', '隔离（Esc 视口焦点）')
  await clickObject(pointIds[0])
  expect((await session()).count === 1, 'Esc 前已有候选')
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.keyboard.press('Escape')
  await wait(350)
  expect((await session()).active === false, '视口焦点 Esc 退出选择阶段')
  expect((await visibility()).hiddenIds.length === 0, '视口焦点 Esc 零写入（无隐藏）')
  expect((await historyDepth()) === depthBeforeEsc, '视口焦点 Esc 不产生 undo')
  expect((await selectionIds()).length === 0, '视口焦点 Esc 恢复进入前的空选择')
  expect((await promptInfo()).custom === null, 'Esc 后清掉选择提示')

  depthBeforeEsc = await historyDepth()
  await startSession('cad3d.edit.move', '移动（Esc dock 焦点）')
  await clickObject(pointIds[0])
  await commandInput().click()
  await page.keyboard.press('Escape')
  await wait(350)
  expect((await session()).active === false, 'dock 焦点 Esc 退出选择阶段')
  expect((await historyDepth()) === depthBeforeEsc, 'dock 焦点 Esc 零写入')

  /* ───────── ⑫ 收尾口径 ───────── */
  await shot('p249-03-move-await.png')
  await shot('p249-04-final.png')
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
  expect((await objectCount()) === FIXTURE_COUNT, '整轮验收文档对象数回到夹具值', String(await objectCount()))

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
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p249-fatal.png') })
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
  note('# P249 验收日志（命令选择双模式 C1）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
