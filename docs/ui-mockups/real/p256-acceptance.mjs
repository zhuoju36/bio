/**
 * P256 真机验收：命令选择双模式 C4（收尾：预选顺序 / 非法预选 / Select / 空格 / Backspace / 状态栏 / C2+C3 边界）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p256-acceptance.mjs
 *
 * 自起演示服务（端口 5305，隔离 /tmp/p256-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造夹具：2 个布尔网格、3 条放样截面、2 个点；
 *  ② 视口 Space / 空 Enter 重复上一命令（命令栏、功能区两个入口都算）；
 *  ③ 选择阶段 Backspace 撤回最后一个候选（视口 / dock 两条键盘路径），零写入；
 *  ④ 多组选择：Backspace 只撤当前组；已确认的第一组不动；
 *  ⑤ 命令内 Select 选项：提示行 chip 与命令行 `select` 同义，只清本组；
 *  ⑥ 非法预选：先用可读原因提示，再给「忽略无效项 / Select 重选」两个出口；
 *  ⑦ 预选顺序保留：布尔 a/b、放样 sections 在“预选 + 补选 / 撤回补回”后仍是
 *     用户选择顺序；
 *  ⑧ 状态栏「选择中：<命令>（第 x/y 组，已选 n）」+ 命令历史记录选择阶段；
 *  ⑨ C2+C3 边界：多组计划不启用子对象通道（对象点选、子选择只读保留），
 *     单步删除仍给顶点/边/面 chips；
 *  ⑩ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p256-01…04。
 *
 * 断言 ≥ 25。日志写 p256-verify-log.txt。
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
const PORT = Number(process.env.BIO_P256_PORT ?? 5305)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p256-arch-data'
const WORKSPACE_DIR = '/tmp/p256-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p256-verify-log.txt')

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
      const state = await requestJson('/api/geo/state')
      if (state.status === 200) return state.json
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

/** 单位立方体 [0,1]³（8 顶点 / 12 三角，外向）。 */
const CUBE_POSITIONS = [
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
  0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
]
const CUBE_INDICES = [
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  1, 2, 6, 1, 6, 5,
  2, 3, 7, 2, 7, 6,
  3, 0, 4, 3, 4, 7,
]

function encodeMesh(positions, indices) {
  const positionBytes = Buffer.alloc(positions.length * 4)
  positions.forEach((value, index) => positionBytes.writeFloatLE(value, index * 4))
  const indexBytes = Buffer.alloc(indices.length * 4)
  indices.forEach((value, index) => indexBytes.writeUInt32LE(value, index * 4))
  return {
    positionsBase64: positionBytes.toString('base64'),
    indicesBase64: indexBytes.toString('base64'),
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  }
}

function cube(offset) {
  return {
    positions: CUBE_POSITIONS.map((value, index) => value + offset[index % 3]),
    indices: [...CUBE_INDICES],
  }
}

function square(x, y, z, size = 2) {
  return {
    kind: 'polyline',
    points: [
      [x, y, z],
      [x + size, y, z],
      [x + size, y + size, z],
      [x, y + size, z],
    ],
    closed: true,
  }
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

  /* ───────── ① API 夹具：2 网格 + 3 截面 + 2 点 ───────── */
  const ids = {}
  const batch = await postJson('/api/geo/objects/batch', {
    objects: [
      square(10, 0, 0, 2), // loft A
      square(16, 10, 2, 2), // loft B
      square(4, 16, 4, 2), // loft C
      { kind: 'point', point: [60, 60, 0] }, // 点 A
      { kind: 'point', point: [64, 60, 0] }, // 点 B
    ],
  })
  expect(
    batch.status === 200 && Array.isArray(batch.json?.document?.objects),
    'API 批量创建放样截面与点',
    `${batch.status} ${batch.text.slice(0, 120)}`,
  )
  const createdObjects = batch.json?.document?.objects ?? []
  const curves = createdObjects.filter((object) => object.kind !== 'point')
  const points = createdObjects.filter((object) => object.kind === 'point')
  ids.loftA = curves[0]?.id
  ids.loftB = curves[1]?.id
  ids.loftC = curves[2]?.id
  ids.pointA = points[0]?.id
  ids.pointB = points[1]?.id
  expect(
    [ids.loftA, ids.loftB, ids.loftC, ids.pointA, ids.pointB].every(
      (id) => typeof id === 'string',
    ),
    '夹具 id 可读',
    JSON.stringify(ids),
  )

  const meshA = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(cube([80, 0, 0]).positions, CUBE_INDICES),
  })
  const meshB = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(cube([80.5, 0, 0]).positions, CUBE_INDICES),
  })
  expect(
    meshA.status === 200 && meshB.status === 200,
    'API 创建两个布尔网格',
    `${meshA.status}/${meshB.status}`,
  )
  ids.meshA = meshA.json?.document?.objects?.at(-1)?.id
  ids.meshB = meshB.json?.document?.objects?.at(-1)?.id
  const FIXTURE_COUNT = ((await requestJson('/api/geo/state')).json?.document?.objects ?? [])
    .length
  note(`夹具对象数 ${FIXTURE_COUNT}`)

  /* ───────── ② 打开页面 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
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
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(900)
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
  const selectMany = (list) =>
    page.evaluate((value) => {
      window.__cad3dGeo.selectMany(value)
      return window.__cad3dGeo.selectedIds()
    }, list)
  const selectNone = () =>
    page.evaluate(() => {
      window.__cad3dGeo.selectNone()
      return window.__cad3dGeo.selectedIds()
    })
  const project = (id) => page.evaluate((value) => window.__cad3dGeo.project(value), id)
  const session = () => page.evaluate(() => window.__cad3dGeo.commandSession())
  const lastCommand = () => page.evaluate(() => window.__cad3dGeo.lastCommand())
  const messages = () => page.evaluate(() => window.__cad3dGeo.commandLine.messages())
  const promptInfo = () => page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  const subObject = () => page.evaluate(() => window.__cad3dGeo.subObject())
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const shot = async (name) => {
    await clearToasts()
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const commandState = async (commandId) => {
    await activateTabForCommand(page, commandId)
    const button = page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
    const count = await button.count()
    return {
      visible: count === 1 && (await button.first().isVisible()),
      ariaDisabled: count === 1 ? await button.first().getAttribute('aria-disabled') : null,
    }
  }
  const startSession = async (commandId, label) => {
    await clickCommand(page, commandId)
    await waitUntil(async () => (await session()).active === true, label)
    return session()
  }
  const typeCommand = async (text) => {
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(350)
  }
  const finishWithDockEnter = async () => {
    await commandInput().click()
    await commandInput().fill('')
    await page.keyboard.press('Enter')
    await wait(450)
  }
  const clickChip = async (label) => {
    const chip = page
      .locator('[data-role="command-prompt-chip"]')
      .filter({ hasText: label })
      .first()
    await chip.click()
    await wait(320)
  }
  const blur = () => page.evaluate(() => document.activeElement?.blur?.())
  /** 视口键：先把焦点交回 body（命令栏输入框会自己收键），再按键。 */
  const pressViewportKey = async (key) => {
    await blur()
    await page.keyboard.press(key)
    await wait(400)
  }
  const pressEscape = () => pressViewportKey('Escape')
  const clickObject = async (id, key = null) => {
    const position = await project(id)
    if (position === null || position === undefined) throw new Error(`对象 ${id} 不在画面内`)
    if (key !== null) await page.keyboard.down(key)
    await page.mouse.move(position.x, position.y, { steps: 4 })
    await wait(120)
    await page.mouse.click(position.x, position.y)
    if (key !== null) await page.keyboard.up(key)
    await wait(350)
  }
  const undo = async () => {
    await page.evaluate(() => window.__cad3dGeo.session.undo())
    await wait(550)
  }
  const dialog = (kind) => page.locator(`[data-geo-dialog="${kind}"]`)
  const dialogText = async (kind) => (await dialog(kind).innerText()).trim()
  const waitDialog = async (kind) => {
    await page.waitForSelector(`[data-geo-dialog="${kind}"]`, { timeout: 30000 })
  }
  const cancelDialog = async (kind) => {
    await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
    await page.waitForSelector(`[data-geo-dialog="${kind}"]`, {
      state: 'detached',
      timeout: 30000,
    })
    await wait(350)
  }
  const selectionStatusText = async () =>
    (
      await page
        .locator('.bio-status-item[data-command="cad3d.geo.selection-status"]')
        .first()
        .innerText()
    ).trim()
  const resetSubMode = () =>
    page.evaluate(() => {
      const api = window.__cad3dGeo
      api.setSubObjectMode(false)
      api.clearSubSelection()
      api.selectMany([])
    })

  expect((await objectCount()) === FIXTURE_COUNT, '夹具对象数 7', String(await objectCount()))
  expect((await selectionIds()).length === 0, '验收起点：无选择')
  expect((await selectionStatusText()) === '选择：无', '状态栏起点：选择：无')

  /* ───────── ③ Space / 空 Enter 重复上一命令 ───────── */
  await typeCommand('d')
  let current = await session()
  expect(current.active === true && current.commandId === 'cad3d.geo.delete', '命令 d 进入删除选择阶段', JSON.stringify(current.commandId))
  expect((await lastCommand()) === 'd', '上一命令记录为 d（命令栏入口）', String(await lastCommand()))
  await pressEscape()
  expect((await session()).active === false, 'Esc 取消删除选择')

  // 视口 Space：焦点在画布上时重复上一命令（d）。
  await pressViewportKey('Space')
  current = await session()
  expect(
    current.active === true && current.commandId === 'cad3d.geo.delete',
    '视口 Space 重复上一命令（d → 删除选择阶段）',
    JSON.stringify({ commandId: current.commandId }),
  )
  expect((await historyDepth()) === fixtureHistoryDepth, '重复命令只进入选择阶段，零写入')
  let afterSpaceMessages = await messages()
  expect(
    afterSpaceMessages.filter((entry) => entry.kind === 'echo' && entry.text === 'd').length >= 2,
    '重复执行在命令历史里再次回显 d',
    JSON.stringify(afterSpaceMessages.slice(-6).map((entry) => entry.text)),
  )
  await pressEscape()

  // 选择阶段里 Space 属于命令（不能被我当成“重复命令”）。
  await startSession('cad3d.geo.delete', '再次进入删除选择')
  await clickObject(ids.pointA)
  const beforeSpaceSession = await session()
  await pressViewportKey('Space')
  current = await session()
  expect(
    current.active === true && JSON.stringify(current.ids) === JSON.stringify(beforeSpaceSession.ids),
    '选择阶段按 Space 不重复命令、候选不变',
    JSON.stringify(current.ids),
  )
  await pressEscape()

  // 功能区入口：按钮 run 也会记成“上一命令”。
  await selectNone()
  await clickCommand(page, 'cad3d.geo.delete')
  await waitUntil(async () => (await session()).active === true, '功能区删除进入选择阶段')
  expect(
    (await lastCommand()) === 'cad3d.geo.delete',
    '功能区按钮也记成上一命令（完整 id）',
    String(await lastCommand()),
  )
  await pressEscape()
  await pressViewportKey('Space')
  current = await session()
  afterSpaceMessages = await messages()
  expect(
    current.active === true &&
      current.commandId === 'cad3d.geo.delete' &&
      afterSpaceMessages.some(
        (entry) => entry.kind === 'echo' && entry.text === 'cad3d.geo.delete',
      ),
    '功能区命令也能被 Space 重复（历史回显完整 id）',
    JSON.stringify({ commandId: current.commandId }),
  )
  await pressEscape()
  await shot('p256-01-space-repeat.png')

  /* ───────── ④ 选择阶段 Backspace：撤回最后一个候选 ───────── */
  await selectNone()
  const backspaceDepth = await historyDepth()
  await startSession('cad3d.geo.delete', 'Backspace 用例进入删除选择')
  await clickObject(ids.pointA)
  await clickObject(ids.pointB, 'Shift')
  current = await session()
  expect(
    JSON.stringify(current.ids) === JSON.stringify([ids.pointA, ids.pointB]),
    '真实鼠标 Shift 选到 2 个点',
    JSON.stringify(current.ids),
  )
  await pressViewportKey('Backspace')
  current = await session()
  expect(
    JSON.stringify(current.ids) === JSON.stringify([ids.pointA]),
    '视口 Backspace 撤回最后一个候选（顺序保留）',
    JSON.stringify(current.ids),
  )
  expect(current.active === true, '撤回不结束选择阶段')
  expect((await historyDepth()) === backspaceDepth, '撤回零写入')
  const backspaceMessages = await messages()
  expect(
    backspaceMessages.some(
      (entry) => entry.text.includes('已撤回最后一个候选') && entry.text.includes(ids.pointB),
    ),
    '撤回写进命令历史',
    JSON.stringify(backspaceMessages.slice(-4).map((entry) => entry.text)),
  )

  // dock 输入框空输入 Backspace = 同一条撤回（键盘路径不分焦点）。
  await commandInput().click()
  await commandInput().fill('')
  await page.keyboard.press('Backspace')
  await wait(350)
  current = await session()
  expect(current.ids.length === 0, 'dock 空输入 Backspace 也能撤回', JSON.stringify(current.ids))
  await pressViewportKey('Backspace')
  expect((await session()).active === true, '候选为空时 Backspace 不吞掉选择阶段')
  expect((await historyDepth()) === backspaceDepth, '空撤回同样零写入')

  // 重选后 Enter：删除 1 个点，一条 undo。
  await clickObject(ids.pointA)
  const deleteDepth = await historyDepth()
  const deleteCount = await objectCount()
  await finishWithDockEnter()
  await waitUntil(async () => (await objectCount()) === deleteCount - 1, '删除 1 个点')
  expect((await objectCount()) === deleteCount - 1, 'Enter 只删除剩下的 1 个候选')
  expect((await historyDepth()) === deleteDepth + 1, '删除一条 undo')
  expect((await session()).active === false, '完成后退出选择阶段')
  await undo()
  await waitUntil(async () => (await objectCount()) === deleteCount, '撤销删除')
  expect((await objectCount()) === FIXTURE_COUNT, '撤销后对象数回到夹具值')

  /* ───────── ⑤ 多组 Backspace + 组顺序 ───────── */
  await selectNone()
  await startSession('cad3d.geo.mesh-boolean', '布尔进入第一组选择')
  await clickObject(ids.meshA)
  await finishWithDockEnter()
  current = await session()
  expect(current.step === 2 && current.ids.length === 0, '第一组 Enter 推进到第二组')
  await clickObject(ids.meshB)
  current = await session()
  expect(current.ids.length === 1, '第二组点选 1 个网格', JSON.stringify(current.ids))
  await pressViewportKey('Backspace')
  current = await session()
  expect(
    current.ids.length === 0 && current.active === true && current.step === 2,
    '第二组 Backspace 撤回候选且不换组',
    JSON.stringify({ ids: current.ids, step: current.step }),
  )
  expect(
    JSON.stringify(current.groups[0]) === JSON.stringify([ids.meshA]),
    '已确认的第一组不受影响',
    JSON.stringify(current.groups),
  )
  await clickObject(ids.meshB)
  await finishWithDockEnter()
  await waitDialog('mesh-boolean')
  const booleanText = await dialogText('mesh-boolean')
  expect(
    booleanText.indexOf(ids.meshA) >= 0 &&
      booleanText.indexOf(ids.meshA) < booleanText.indexOf(ids.meshB),
    '布尔 a = 第一组、b = 第二组（组顺序）',
    booleanText.slice(0, 220),
  )
  await cancelDialog('mesh-boolean')

  /* ───────── ⑥ 命令内 Select 选项 ───────── */
  await selectNone()
  await startSession('cad3d.geo.delete', 'Select 选项用例进入删除选择')
  await clickObject(ids.pointA)
  let chips = (await promptInfo()).options.map((option) => option.label)
  expect(
    chips.includes('Select 重选'),
    '有候选时提示行提供「Select 重选」',
    JSON.stringify(chips),
  )
  await clickChip('Select 重选')
  current = await session()
  expect(current.active === true && current.ids.length === 0, 'Select chip 清空本组候选且不结束命令', JSON.stringify(current.ids))
  expect(
    (await messages()).some((entry) => entry.text.includes('已重新选择（Select）')),
    'Select 重选写进命令历史',
  )
  // 命令行关键字同义（不把 `select` 当成下一条命令）。
  await clickObject(ids.pointB)
  await typeCommand('select')
  current = await session()
  expect(
    current.active === true && current.ids.length === 0,
    '命令行 select 与 chip 同义（不退出命令）',
    JSON.stringify({ active: current.active, ids: current.ids }),
  )
  await clickObject(ids.pointA)
  const selectDeleteDepth = await historyDepth()
  const selectDeleteCount = await objectCount()
  await finishWithDockEnter()
  await waitUntil(async () => (await objectCount()) === selectDeleteCount - 1, 'Select 重选后删除')
  expect((await historyDepth()) === selectDeleteDepth + 1, '重选后的删除仍是一条 undo')
  await undo()
  await waitUntil(async () => (await objectCount()) === selectDeleteCount, '撤销 Select 删除')
  await shot('p256-02-backspace-select.png')

  /* ───────── ⑦ 非法预选：提示 + 忽略 / 重选 ───────── */
  await selectNone()
  await selectMany([ids.pointA, ids.meshA])
  await clickCommand(page, 'cad3d.geo.mesh-boolean')
  await waitUntil(async () => (await session()).active === true, '非法预选进入布尔选择')
  current = await session()
  expect(
    current.step === 2 && current.invalidCount === 1 && current.invalid[0]?.id === ids.pointA,
    '预选里的点被逐个列成非法项',
    JSON.stringify({ step: current.step, invalid: current.invalid }),
  )
  expect(
    /不是网格|不能用于本命令/.test(current.prompt),
    '非法预选先给可读原因',
    current.prompt,
  )
  chips = (await promptInfo()).options.map((option) => option.label)
  expect(
    chips.some((label) => label.startsWith('忽略无效项')) && chips.includes('Select 重选'),
    '提示行提供「忽略无效项 / Select 重选」两个出口',
    JSON.stringify(chips),
  )
  await clickChip('忽略无效项')
  current = await session()
  expect(
    current.active === true && current.invalidCount === 0 && current.ids.length === 0,
    '忽略非法预选后候选清空、会话继续',
    JSON.stringify({ invalid: current.invalidCount, ids: current.ids }),
  )
  expect(
    (await messages()).some((entry) => entry.text.includes('已忽略 1 个无效预选')),
    '忽略动作写进命令历史',
  )
  await clickObject(ids.meshB)
  await finishWithDockEnter()
  await waitDialog('mesh-boolean')
  const invalidBooleanText = await dialogText('mesh-boolean')
  expect(
    invalidBooleanText.indexOf(ids.meshA) >= 0 &&
      invalidBooleanText.indexOf(ids.meshA) < invalidBooleanText.indexOf(ids.meshB),
    '忽略非法项后 a = 预选网格（顺序不变）',
    invalidBooleanText.slice(0, 220),
  )
  await cancelDialog('mesh-boolean')
  await shot('p256-03-invalid-preselection.png')

  /* ───────── ⑧ 预选顺序保留：布尔混合 / 放样撤回补回 ───────── */
  await selectNone()
  await selectMany([ids.meshB])
  await clickCommand(page, 'cad3d.geo.mesh-boolean')
  await waitUntil(async () => (await session()).active === true, '部分预选进入布尔第二组')
  current = await session()
  expect(
    current.step === 2 && JSON.stringify(current.groups[0]) === JSON.stringify([ids.meshB]),
    '第 1 组由预选确认，从第 2 组开始',
    JSON.stringify({ step: current.step, groups: current.groups }),
  )
  await clickObject(ids.meshA)
  await finishWithDockEnter()
  await waitDialog('mesh-boolean')
  const mixedBooleanText = await dialogText('mesh-boolean')
  expect(
    mixedBooleanText.indexOf(ids.meshB) >= 0 &&
      mixedBooleanText.indexOf(ids.meshB) < mixedBooleanText.indexOf(ids.meshA),
    '布尔 a/b = 预选在前、补选在后（顺序保留）',
    mixedBooleanText.slice(0, 220),
  )
  await cancelDialog('mesh-boolean')

  await selectNone()
  await selectMany([ids.loftA])
  await clickCommand(page, 'cad3d.surface.loft')
  await waitUntil(async () => (await session()).active === true, '预选 1 条截面进入放样选择')
  current = await session()
  expect(current.ids.length === 1, '预选截面进入选择阶段', JSON.stringify(current.ids))
  await clickObject(ids.loftB, 'Shift')
  await clickObject(ids.loftC, 'Shift')
  current = await session()
  expect(
    JSON.stringify(current.ids) === JSON.stringify([ids.loftA, ids.loftB, ids.loftC]),
    '放样截面按点选先后累积',
    JSON.stringify(current.ids),
  )
  await pressViewportKey('Backspace')
  current = await session()
  expect(
    JSON.stringify(current.ids) === JSON.stringify([ids.loftA, ids.loftB]),
    'Backspace 撤回最后一条截面，前面顺序不变',
    JSON.stringify(current.ids),
  )
  await clickObject(ids.loftC, 'Shift')
  await finishWithDockEnter()
  await waitDialog('surface-loft')
  const loftText = await dialogText('surface-loft')
  expect(
    loftText.indexOf(ids.loftA) >= 0 &&
      loftText.indexOf(ids.loftA) < loftText.indexOf(ids.loftB) &&
      loftText.indexOf(ids.loftB) < loftText.indexOf(ids.loftC),
    '放样对话框按选择顺序显示 3 个截面',
    loftText.slice(0, 260),
  )
  await cancelDialog('surface-loft')

  /* ───────── ⑨ 状态栏 / 命令历史：选择阶段可读 ───────── */
  await selectNone()
  await startSession('cad3d.geo.mesh-boolean', '状态栏用例进入布尔选择')
  const stageStatus = await selectionStatusText()
  expect(
    stageStatus.startsWith('选择中：') && stageStatus.includes('第 1/2 组'),
    '状态栏显示「选择中：<命令> 第 1/2 组」',
    stageStatus,
  )
  await clickObject(ids.meshA)
  const stageStatusPicked = await selectionStatusText()
  expect(
    stageStatusPicked.includes('已选 1 个'),
    '状态栏随候选更新已选数量',
    stageStatusPicked,
  )
  await finishWithDockEnter()
  const stageStatusSecond = await selectionStatusText()
  expect(
    stageStatusSecond.includes('第 2/2 组') && stageStatusSecond.includes('已选 0 个'),
    '推进到第二组后状态栏同步组号/数量',
    stageStatusSecond,
  )
  await pressEscape()
  await pressEscape()
  expect((await session()).active === false, '两下 Esc 取消布尔选择')
  expect((await selectionStatusText()) === '选择：无', '取消后状态栏回到「选择：无」', await selectionStatusText())

  const historyTexts = (await messages()).map((entry) => entry.text).join('\n')
  expect(/进入选择阶段/.test(historyTexts), '命令历史记录“进入选择阶段”')
  expect(/第 1 组已确认/.test(historyTexts), '命令历史记录“第 1 组已确认”')
  expect(/已撤回最后一个候选/.test(historyTexts), '命令历史记录 Backspace 撤回')
  expect(/已重新选择（Select）/.test(historyTexts), '命令历史记录 Select 重选')
  expect(/已忽略 1 个无效预选/.test(historyTexts), '命令历史记录非法预选忽略')
  expect(/已取消.*（未写入文档）/.test(historyTexts), '命令历史记录取消且零写入')

  /* ───────── ⑩ C2 + C3 边界：多组不启用子对象通道 ───────── */
  await resetSubMode()
  await page.evaluate(
    ({ meshId }) => {
      const api = window.__cad3dGeo
      api.setSubObjectMode(true)
      api.setSubMode('edge')
      api.setMeshSubSelections([
        { objectId: meshId, kind: 'mesh-edge', edgeIndex: 0, vertexA: 0, vertexB: 1 },
      ])
      api.selectMany([])
    },
    { meshId: ids.meshA },
  )
  let subState = await subObject()
  expect(
    subState.mode === true && subState.selections.length === 1,
    '前置：边子对象选择 1 条',
    JSON.stringify(subState.selections),
  )

  const booleanStart = await startSession('cad3d.geo.mesh-boolean', '子对象模式下启动布尔')
  expect(
    booleanStart.subLabel === null && booleanStart.channel === 'object',
    '多组计划（布尔）不启用子对象通道',
    JSON.stringify({ subLabel: booleanStart.subLabel, channel: booleanStart.channel }),
  )
  expect(
    booleanStart.subobjectCount === 1,
    '多组计划只读保留已有子选择',
    String(booleanStart.subobjectCount),
  )
  chips = (await promptInfo()).options.map((option) => option.label)
  expect(
    !chips.includes('顶点') && !chips.includes('边') && !chips.includes('面'),
    '多组提示行没有顶点/边/面档位 chips',
    JSON.stringify(chips),
  )
  await clickObject(ids.meshA)
  current = await session()
  expect(
    current.ids.length === 1 && current.ids[0] === ids.meshA && current.channel === 'object',
    '子对象模式下点网格仍走对象通道（整网格进候选）',
    JSON.stringify({ ids: current.ids, channel: current.channel }),
  )
  expect(
    (await subObject()).selections.length === 1,
    '多组推进不清空已有子选择（C2 兼容）',
  )
  await finishWithDockEnter()
  await clickObject(ids.meshB)
  await finishWithDockEnter()
  await waitDialog('mesh-boolean')
  await cancelDialog('mesh-boolean')
  expect(
    (await subObject()).selections.length === 1,
    '多组命令结束后子选择仍保留（C3 只读保留）',
  )

  // 单步 C3 命令仍给档位 chips：删除进入后点「顶点」走子对象通道。
  await resetSubMode()
  const deleteStart = await startSession('cad3d.geo.delete', '选中子对象命令进入删除选择')
  chips = (await promptInfo()).options.map((option) => option.label)
  expect(
    ['顶点', '边', '面'].every((label) => chips.includes(label)) &&
      deleteStart.subLabel !== null,
    '单步删除仍提供顶点/边/面 chips（C3 能力保留）',
    JSON.stringify(chips),
  )
  await clickChip('顶点')
  current = await session()
  expect(
    current.channel === 'sub' && current.subMode === 'vertex',
    '「顶点」chip 切入子对象通道',
    JSON.stringify({ channel: current.channel, subMode: current.subMode }),
  )
  const meshCenter = await project(ids.meshA)
  if (meshCenter !== null) {
    await page.mouse.move(meshCenter.x, meshCenter.y, { steps: 4 })
    await page.mouse.click(meshCenter.x, meshCenter.y)
    await wait(400)
  }
  current = await session()
  expect(
    current.active === true && current.subCount >= 1,
    '删除选择阶段真实点选到网格子对象',
    JSON.stringify({ subCount: current.subCount }),
  )
  await pressEscape()
  expect((await session()).active === false, 'Esc 退出子对象选择阶段')
  expect((await historyDepth()) === fixtureHistoryDepth, '子对象选择阶段零写入')

  /* ───────── ⑪ 收尾 ───────── */
  await resetSubMode()
  await selectNone()
  expect((await objectCount()) === FIXTURE_COUNT, '收尾对象数回到夹具值', String(await objectCount()))
  expect((await historyDepth()) === fixtureHistoryDepth, '整轮验收历史深度回到夹具值', `${await historyDepth()} vs ${fixtureHistoryDepth}`)
  expect((await selectionStatusText()) === '选择：无', '收尾状态栏回到「选择：无」')
  await clearToasts()
  expect(pageErrors.length === 0, '0 pageerror', JSON.stringify(pageErrors.slice(0, 3)))
  const unexpectedConsole = consoleErrors.filter((entry) => !/Failed to load resource/.test(entry))
  expect(
    unexpectedConsole.length === 0,
    '0 非预期 console error',
    JSON.stringify(unexpectedConsole.slice(0, 3)),
  )
  expect(nativeDialogs.length === 0, '0 原生 dialog', JSON.stringify(nativeDialogs))
  await shot('p256-04-final.png')
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack : String(error)}`)
  if (page !== null) {
    try {
      await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p256-fatal.png') })
    } catch {
      // 页面可能已关闭。
    }
  }
} finally {
  if (browser !== null) {
    await Promise.race([browser.close().catch(() => {}), wait(5000)])
  }
  if (server !== null) server.child.kill('SIGTERM')
  const passed = checks.filter((check) => check.pass).length
  const total = checks.length
  note(`\n结果：${passed}/${total} 通过；${fatal === null ? '无致命错误' : '有致命错误'}`)
  const summary = [
    '# P256 验收日志（命令选择 C4：收尾）',
    '',
    `- 时间：${new Date().toISOString()}`,
    `- 结果：${passed}/${total} 通过`,
    fatal === null ? '- 致命错误：无' : `- 致命错误：${fatal.message}`,
    '',
    ...log,
  ].join('\n')
  writeFileSync(LOG_PATH, `${summary}\n`, 'utf8')
  if (passed !== total || fatal !== null) process.exitCode = 1
  // 服务端子进程/旧连接偶尔会留下句柄；验收脚本以断言结果为准，写完日志即退出。
  process.exit(process.exitCode ?? 0)
}
