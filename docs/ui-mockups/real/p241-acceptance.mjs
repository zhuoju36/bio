/**
 * P241 真机验收：块 UI（B2）——渲染 / 创建 / 插入 / 变换 / 炸开 / 左栏列表 / 选择。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p241-acceptance.mjs
 *
 * 自起演示服务（端口 5297，隔离 /tmp/p241-block-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造两条 v3 直线夹具；
 *  ② 左栏「块」页签初始空态；无选择时「创建块…」禁用并给原因；
 *  ③ 选两条线 → 创建块（保留原对象）→ 定义/名称/对象数/实例数；原对象与选择保留；
 *  ④ 插入块（定义/插入点/30°/×2）→ 实例变换落文档、自动选中、视口展开 2 条线；
 *  ⑤ 属性面板显示块名/定义 id/插入点/旋转/缩放；左栏实例行点选与真实视口点选；
 *  ⑥ 块实例变换（插入点/45°/×1.5）→ 一条 update；展开图元跟着变；
 *  ⑦ 嵌套：定义 B 含实例 A + 外层实例 B → 渲染 4 条线；属性面板「嵌套=是」；
 *  ⑧ 保存/打开 + 整页刷新：定义、实例、变换与嵌套关系都还在；
 *  ⑨ 炸开嵌套实例：递归展平、删除实例、一条 undo；undo/redo 可逆；
 *  ⑩ 非等比缩放实例炸开被拒（422 原文进 toast，零写入）；
 *  ⑪ 3dm 导出对块逐条 warning，不报错；
 *  ⑫ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p241-01…04。
 *
 * 断言 ≥25。日志写 p241-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P241_PORT ?? 5297)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p241-block-data'
const WORKSPACE_DIR = '/tmp/p241-block-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p241-verify-log.txt')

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
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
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
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

const degrees = (value) => (value * Math.PI) / 180

function closeTo(actual, expected, tolerance = 1e-6) {
  return typeof actual === 'number' && Math.abs(actual - expected) <= tolerance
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

  const profile = await requestJson('/api/profile')
  expect(profile.json?.profile?.id === 'arch-scheme', 'profile = arch-scheme', String(profile.json?.profile?.id))
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')

  /* ───────── ① API 夹具：两条 v3 直线（L 形） ───────── */
  const lineA = await postJson('/api/geo/objects', {
    kind: 'line',
    start: [0, 0, 0],
    end: [4, 0, 0],
  })
  const lineB = await postJson('/api/geo/objects', {
    kind: 'line',
    start: [0, 0, 0],
    end: [0, 3, 0],
  })
  expect(lineA.status === 200 && lineB.status === 200, 'API 创建两条直线', `${lineA.status}/${lineB.status}`)
  const lineIds = [lineA.json?.id, lineB.json?.id]
  expect(
    lineIds.every((id) => typeof id === 'string' && id.startsWith('cv-')),
    '直线 id 为 cv- 前缀',
    JSON.stringify(lineIds),
  )

  /* ───────── ② 打开页面 ───────── */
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
    if (message.type() === 'error') consoleErrors.push({ text: message.text(), url: message.location().url })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })

  const waitForApp = async () => {
    await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
    await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
    await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
    await waitUntil(async () => page.evaluate(() => window.__cad3dGeo.state().loaded === true), '几何文档加载')
    await waitUntil(
      async () => page.evaluate(() => window.__cad3dGeo.state().document.objects.length >= 2),
      'UI 同步夹具',
    )
    await page.evaluate(() => {
      window.__cad3dGeo.zoomExtents()
      window.__cad3dGeo.setView('top')
    })
    await wait(600)
  }

  await page.goto(BASE, { waitUntil: 'load' })
  await waitForApp()
  expect(true, '页面加载并同步 2 条直线')

  const state = () => page.evaluate(() => window.__cad3dGeo.state())
  const blockDefinitions = () => page.evaluate(() => window.__cad3dGeo.blockDefinitions())
  const blockInstances = () => page.evaluate(() => window.__cad3dGeo.blockInstances())
  const blockInfo = () =>
    page.evaluate(() => window.__cad3dGeo.blockInfo() ?? { count: 0, ids: [], primitives: 0, warnings: [] })
  const historyDepth = async () => (await state()).history.depth
  const panelText = () =>
    page.locator('.bio-geo-props').first().innerText().then((text) => text.trim()).catch(() => '')
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const screenshot = async (name) => {
    await clearToasts()
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const ribbonButton = (commandId) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
  const activateTabForCommand = async (commandId) => {
    const tabs = page.locator('.bio-shell-ribbon-tab')
    const count = await tabs.count()
    for (let index = 0; index < count; index += 1) {
      const tab = tabs.nth(index)
      if ((await tab.isVisible()) !== true) continue
      await tab.click()
      const button = ribbonButton(commandId)
      if ((await button.count()) > 0 && (await button.first().isVisible())) return true
    }
    return false
  }
  const clickCommand = async (commandId) => {
    if ((await activateTabForCommand(commandId)) !== true) {
      throw new Error(`功能区找不到命令 ${commandId}`)
    }
    await ribbonButton(commandId).first().click()
    await wait(300)
  }
  const commandState = async (commandId) => {
    if ((await activateTabForCommand(commandId)) !== true) return null
    const button = ribbonButton(commandId).first()
    return {
      disabled: (await button.getAttribute('aria-disabled')) === 'true',
      title: (await button.getAttribute('title')) ?? '',
    }
  }
  const submitDialog = async (kind) => {
    await page.waitForSelector(`[data-geo-dialog="${kind}"]`, { timeout: 15000 })
    await page.locator('[data-action="submit"]').click()
  }
  const waitDialogClosed = async (kind) => {
    await page.waitForFunction(
      (dialogKind) => document.querySelector(`[data-geo-dialog="${dialogKind}"]`) === null,
      kind,
      { timeout: 15000 },
    )
  }
  const switchToBlocksTab = async () => {
    await page.locator('[data-browser-tab="blocks"]').click()
    await page.waitForTimeout(250)
  }

  /* ───────── ③ 块页签初始空态 + 命令禁用原因 ───────── */
  await switchToBlocksTab()
  const emptyText = await page.locator('[data-role="browser-block-empty"]').innerText().catch(() => '')
  expect(emptyText.includes('没有块'), '块页签初始显示空态', emptyText)
  expect((await blockDefinitions()).length === 0, '初始没有块定义')
  await page.evaluate(() => window.__cad3dGeo.selectNone())
  await wait(200)
  const createDisabled = await commandState('cad3d.block.create')
  expect(
    createDisabled !== null && createDisabled.disabled === true && createDisabled.title.includes('先选择'),
    '无选择时「创建块…」禁用并给原因',
    createDisabled === null ? 'missing' : createDisabled.title,
  )

  /* ───────── ④ UI 创建块（保留原对象） ───────── */
  const depthBeforeCreate = await historyDepth()
  await page.evaluate((ids) => window.__cad3dGeo.selectMany(ids), lineIds)
  await wait(200)
  await clickCommand('cad3d.block.create')
  await page.waitForSelector('[data-geo-param="name"]', { timeout: 15000 })
  await page.fill('[data-geo-param="name"]', '窗')
  await page.selectOption('[data-geo-param="mode"]', 'keep')
  await submitDialog('block-create')
  await waitDialogClosed('block-create')
  const definition = await waitUntil(async () => {
    const definitions = await blockDefinitions()
    return definitions.length === 1 ? definitions[0] : null
  }, '创建块定义（保留原对象）')
  expect(definition.name === '窗' && definition.id === 'blk-1', '创建块定义 blk-1「窗」', JSON.stringify(definition))
  expect(definition.objectCount === 2 && definition.instanceCount === 0, '定义含 2 个对象、0 个实例', JSON.stringify(definition))
  expect((await historyDepth()) === depthBeforeCreate + 1, '创建块 = 一条 undo')
  expect(
    JSON.stringify((await state()).document.objects.map((object) => object.id).sort()) ===
      JSON.stringify([...lineIds, 'blk-1'].sort()),
    '保留原对象：两条线与定义共存',
  )
  expect(
    JSON.stringify((await state()).selectedIds) === JSON.stringify(lineIds),
    '保留模式下选择回到原对象',
    JSON.stringify((await state()).selectedIds),
  )
  await switchToBlocksTab()
  const definitionRowText = await page.locator('[data-geo-block-id="blk-1"]').innerText()
  expect(definitionRowText.includes('窗') && definitionRowText.includes('2 个对象'), '左栏定义行显示名称/对象数', definitionRowText)
  await screenshot('p241-01-blocks-tab.png')

  /* ───────── ⑤ 插入块（定义/插入点/旋转/缩放） ───────── */
  await clickCommand('cad3d.block.insert')
  await page.waitForSelector('[data-geo-param="definitionId"]', { timeout: 15000 })
  const options = await page.locator('[data-geo-param="definitionId"] option').allTextContents()
  expect(options.some((label) => label.includes('窗')) === true, '插入对话框列出块定义', options.join(' | '))
  await page.selectOption('[data-geo-param="definitionId"]', 'blk-1')
  await page.fill('[data-geo-param="insertX"]', '10')
  await page.fill('[data-geo-param="insertY"]', '0')
  await page.fill('[data-geo-param="insertZ"]', '0')
  await page.fill('[data-geo-param="rotation"]', '30')
  await page.fill('[data-geo-param="scale"]', '2')
  await submitDialog('block-insert')
  await waitDialogClosed('block-insert')
  const instance = await waitUntil(async () => {
    const instances = await blockInstances()
    return instances.length === 1 ? instances[0] : null
  }, '插入块实例')
  expect(instance.id === 'bin-2' && instance.definitionId === 'blk-1', '插入生成实例 bin-2', JSON.stringify(instance))
  expect(
    closeTo(instance.insert[0], 10) && closeTo(instance.insert[1], 0) && closeTo(instance.insert[2], 0),
    '实例插入点落文档 [10,0,0]',
    JSON.stringify(instance.insert),
  )
  expect(closeTo(instance.rotation, degrees(30)), '实例旋转 30° 落文档（弧度）', String(instance.rotation))
  expect(
    instance.scale.every((value) => closeTo(value, 2)),
    '实例等比缩放 ×2 落文档',
    JSON.stringify(instance.scale),
  )
  expect((await state()).selectedId === 'bin-2', '插入后自动选中实例')
  const infoOne = await blockInfo()
  expect(infoOne.count === 1 && infoOne.primitives === 2, '视口展开实例为 2 条线段', JSON.stringify(infoOne))

  /* ───────── ⑥ 属性面板 + 左栏/视口选择 ───────── */
  await wait(300)
  const panel = await panelText()
  expect(panel.includes('块实例') && panel.includes('窗'), '属性面板显示类型与块名', panel.slice(0, 200))
  expect(panel.includes('blk-1'), '属性面板显示定义 id', panel.slice(0, 300))
  expect(panel.includes('(10.000, 0.000, 0.000) m'), '属性面板显示插入点', panel.slice(0, 400))
  expect(panel.includes('30.000°'), '属性面板显示旋转角', panel.slice(0, 500))
  expect(panel.includes('2.0000 × 2.0000 × 2.0000'), '属性面板显示缩放', panel.slice(0, 600))

  await page.evaluate(() => window.__cad3dGeo.selectNone())
  await switchToBlocksTab()
  await page.locator('[data-geo-block-instance-id="bin-2"]').click()
  await wait(250)
  expect((await state()).selectedId === 'bin-2', '左栏块实例行点选实例')

  // 插入后新实例在初始取景之外：先缩放到全部内容，再做真实鼠标点选。
  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setView('top')
  })
  await wait(500)
  // 真实视口点选：变换后的线端点 = insert + Rz30°·(scale·(4,0,0))
  const endpoint = [10 + 8 * Math.cos(degrees(30)), 8 * Math.sin(degrees(30)), 0]
  const screen = await page.evaluate((point) => window.__cad3dGeo.projectPoint(point), endpoint)
  expect(screen !== null, '块几何端点可投影到屏幕', JSON.stringify(screen))
  await page.evaluate(() => window.__cad3dGeo.selectNone())
  await page.mouse.click(screen.x, screen.y)
  await waitUntil(async () => (await state()).selectedId === 'bin-2', '视口点选块实例')
  expect(true, '真实鼠标点选块实例（整块选择，不选内部）')
  await screenshot('p241-02-instance.png')

  /* ───────── ⑦ 块实例变换（插入点/45°/×1.5） ───────── */
  const depthBeforeEdit = await historyDepth()
  await clickCommand('cad3d.block.edit')
  await page.waitForSelector('[data-geo-param="scaleX"]', { timeout: 15000 })
  await page.fill('[data-geo-param="insertX"]', '12')
  await page.fill('[data-geo-param="insertY"]', '1')
  await page.fill('[data-geo-param="insertZ"]', '0')
  await page.fill('[data-geo-param="rotation"]', '45')
  await page.fill('[data-geo-param="scaleX"]', '1.5')
  await page.fill('[data-geo-param="scaleY"]', '1.5')
  await page.fill('[data-geo-param="scaleZ"]', '1.5')
  await submitDialog('block-edit')
  await waitDialogClosed('block-edit')
  const edited = await waitUntil(async () => {
    const instances = await blockInstances()
    return instances[0]?.insert[0] === 12 ? instances[0] : null
  }, '块实例变换落文档')
  expect(
    closeTo(edited.insert[1], 1) && closeTo(edited.rotation, degrees(45)),
    '变换更新插入点/旋转',
    JSON.stringify(edited),
  )
  expect(edited.scale.every((value) => closeTo(value, 1.5)), '变换更新缩放', JSON.stringify(edited.scale))
  expect((await historyDepth()) === depthBeforeEdit + 1, '块实例变换 = 一条 undo')
  expect((await blockInfo()).count === 1, '变换后实例仍在视口展开')

  /* ───────── ⑧ 嵌套块：定义 B 含实例 A，外层实例 B ───────── */
  const nestedDefinition = await postJson('/api/geo/objects', {
    kind: 'block-definition',
    name: '嵌套组',
    objects: ['bin-2'],
  })
  expect(nestedDefinition.status === 200, 'API 创建嵌套块定义', String(nestedDefinition.status))
  const nestedDefinitionId = nestedDefinition.json?.id
  const nestedInstance = await postJson('/api/geo/objects', {
    kind: 'block-instance',
    definitionId: nestedDefinitionId,
    insert: [20, 10, 0],
  })
  expect(nestedInstance.status === 200, 'API 插入嵌套块外层实例', String(nestedInstance.status))
  const nestedInstanceId = nestedInstance.json?.id
  await page.evaluate(() => window.__cad3dGeo.session.load())
  const nestedDefinitions = await waitUntil(async () => {
    const definitions = await blockDefinitions()
    return definitions.length === 2 ? definitions : null
  }, '嵌套定义进入 UI')
  const nestedRow = nestedDefinitions.find((row) => row.id === nestedDefinitionId)
  expect(nestedRow?.nested === true, '左栏定义行标记「嵌套」', JSON.stringify(nestedRow))
  const instancesTwo = await blockInstances()
  expect(instancesTwo.length === 2, '嵌套后共 2 个实例', JSON.stringify(instancesTwo.map((row) => row.id)))
  const infoNested = await waitUntil(async () => {
    const info = await blockInfo()
    return info.count === 2 ? info : null
  }, '视口渲染 2 个块实例')
  expect(infoNested.primitives === 4, '嵌套实例展开为 4 条线段', JSON.stringify(infoNested))
  await switchToBlocksTab()
  await page.locator(`[data-geo-block-instance-id="${nestedInstanceId}"]`).click()
  await wait(250)
  expect((await state()).selectedId === nestedInstanceId, '左栏点选嵌套实例')
  expect((await panelText()).includes('是（定义内含块实例）'), '属性面板显示嵌套=是')
  await screenshot('p241-03-nested.png')

  /* ───────── ⑨ 保存 / 打开 + 整页刷新 ───────── */
  const saved = await postJson('/api/geo/save')
  expect(saved.status === 200, '保存块文档', String(saved.status))
  const opened = await postJson('/api/geo/open')
  expect(opened.status === 200, '打开块文档', String(opened.status))
  await page.reload({ waitUntil: 'load' })
  await waitForApp()
  const afterReload = await blockInstances()
  expect(afterReload.length === 2, '重开后 2 个实例仍在', JSON.stringify(afterReload.map((row) => row.id)))
  expect((await blockDefinitions()).length === 2, '重开后 2 个定义仍在')
  const persisted = afterReload.find((row) => row.id === 'bin-2')
  expect(
    persisted !== undefined &&
      closeTo(persisted.insert[0], 12) &&
      closeTo(persisted.rotation, degrees(45)) &&
      persisted.scale.every((value) => closeTo(value, 1.5)),
    '重开后实例变换持久化',
    JSON.stringify(persisted),
  )
  const infoReload = await blockInfo()
  expect(infoReload.count === 2 && infoReload.primitives === 4, '重开后视口仍展开嵌套几何', JSON.stringify(infoReload))

  /* ───────── ⑩ 炸开嵌套实例 + undo/redo ───────── */
  await page.evaluate((id) => window.__cad3dGeo.select(id), nestedInstanceId)
  await wait(250)
  const depthBeforeExplode = await historyDepth()
  const beforeExplodeIds = (await state()).document.objects.map((object) => object.id)
  await clickCommand('cad3d.block.explode')
  await waitUntil(
    async () =>
      (await state()).document.objects.some((object) => object.id === nestedInstanceId) === false,
    '炸开删除嵌套实例',
  )
  const afterExplodeIds = (await state()).document.objects.map((object) => object.id)
  const createdIds = afterExplodeIds.filter((id) => !beforeExplodeIds.includes(id))
  expect(createdIds.length === 2, '炸开嵌套实例生成 2 个普通对象', JSON.stringify(createdIds))
  expect((await historyDepth()) === depthBeforeExplode + 1, '炸开 = 一条 undo')
  expect((await blockInfo()).count === 1, '炸开后只剩简单实例')
  const undo = await page.evaluate(() => window.__cad3dGeo.session.undo())
  expect(undo.ok === true, '撤销炸开成功')
  await waitUntil(
    async () => (await state()).document.objects.some((object) => object.id === nestedInstanceId) === true,
    '撤销恢复嵌套实例',
  )
  expect((await blockInfo()).count === 2, '撤销后嵌套实例恢复渲染')
  const redo = await page.evaluate(() => window.__cad3dGeo.session.redo())
  expect(redo.ok === true, '重做炸开成功')
  await waitUntil(
    async () => (await state()).document.objects.some((object) => object.id === nestedInstanceId) === false,
    '重做再次删除嵌套实例',
  )

  /* ───────── ⑪ 左栏行按钮炸开简单实例 ───────── */
  await switchToBlocksTab()
  await page.locator('[data-geo-block-instance-id="bin-2"] [data-block-action="explode"]').click()
  await waitUntil(
    async () => (await state()).document.objects.some((object) => object.id === 'bin-2') === false,
    '左栏行「炸开」删除简单实例',
  )
  expect((await blockInfo()).count === 0, '炸开后视口不再有块实例')
  expect((await blockDefinitions()).length === 2, '炸开实例不删除定义')

  /* ───────── ⑫ 非等比缩放炸开被拒（422 原文、零写入） ───────── */
  const skewed = await postJson('/api/geo/objects', {
    kind: 'block-instance',
    definitionId: 'blk-1',
    insert: [0, 20, 0],
    scale: [2, 1, 1],
  })
  expect(skewed.status === 200, 'API 创建非等比缩放实例', String(skewed.status))
  const skewedId = skewed.json?.id
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await page.evaluate((id) => window.__cad3dGeo.select(id), skewedId)
  await wait(250)
  const depthBeforeSkewed = await historyDepth()
  await clearToasts()
  await clickCommand('cad3d.block.explode')
  const failureText = await waitUntil(async () => {
    const text = await toasts()
    return /等比缩放|scale|炸开/.test(text) ? text : null
  }, '非等比缩放炸开失败提示')
  expect(
    /非等比缩放|不是等比缩放/.test(failureText),
    '非等比缩放炸开被拒并显示原因',
    failureText,
  )
  expect(
    (await state()).document.objects.some((object) => object.id === skewedId) === true,
    '炸开失败零写入：实例仍在',
  )
  expect((await historyDepth()) === depthBeforeSkewed, '炸开失败不产生 undo')

  /* ───────── ⑬ 3dm 导出 warning 保留 ───────── */
  const exported = await postJson('/api/geo/export-3dm')
  const warnings = Array.isArray(exported.json?.warnings) ? exported.json.warnings : []
  expect(
    exported.status === 200 && warnings.some((warning) => /block-(definition|instance)/.test(warning)),
    '3dm 导出对块逐条 warning、不报错',
    JSON.stringify(warnings),
  )

  /* ───────── ⑭ 控制台/对话框 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpectedConsole = consoleErrors.filter((entry) => !/Failed to load resource/.test(entry.text))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
  await screenshot('p241-04-exploded.png')
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(400)
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
const lines = [
  '# P241 块 UI（B2）真机验收日志',
  `时间：${new Date().toISOString()}`,
  `端口：${PORT}（BIO_PROFILE=arch-scheme）`,
  `结果：${failed === 0 && fatal === null ? 'PASS' : 'FAIL'}（${passed} / ${checks.length}）`,
  '',
  ...checks.map(
    (check) => `${check.pass ? 'PASS' : 'FAIL'} ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`,
  ),
]
if (fatal !== null) lines.push('', `FATAL：${fatal}`)
writeFileSync(LOG_PATH, `${lines.join('\n')}\n`)
console.log(`\n${failed === 0 && fatal === null ? 'PASS' : 'FAIL'} ${passed} / ${checks.length}`)
if (fatal !== null) console.error(fatal)
process.exit(failed === 0 && fatal === null ? 0 : 1)
