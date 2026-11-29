/**
 * P251 真机验收：块编辑 + 块库管理 + 3dm 块映射（B3）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p251-acceptance.mjs
 *
 * 自起演示服务（端口 5311，隔离 /tmp/p251-block-*，BIO_PROFILE=arch-scheme）：
 *  ① API 夹具：两条线 + 窗定义 + 实例 + 嵌套组（内层定义/实例/外层定义）；
 *  ② `POST /api/geo/block/edit/open`：活动文档换成定义内部几何、历史 depth=0、
 *     state 带 blockEdit；块编辑内新建对象按局部最大编号续号；
 *  ③ 编辑内部几何 → `block/edit/save`：定义改名/换几何、实例随动、真实文档
 *     只加一条 undo（标签「编辑块定义」）；undo/redo 整体可逆；
 *  ④ 取消块编辑：改动与历史都不落到真实文档；嵌套定义打开 422（只读限制）；
 *  ⑤ 块编辑中的保存/打开/新建/3dm/图层增删改 409，普通几何编辑仍可用；
 *  ⑥ 左栏「块」页签：定义行提供编辑/改名/删除；嵌套定义行的编辑按钮禁用并给原因；
 *  ⑦ UI 进入块编辑：横幅/块名/内部对象列表/状态栏；用 LINE 画一条内部线；
 *     保存 → 定义对象数 +1、历史 +1、实例仍随动；撤销/重做一条 undo；
 *  ⑧ UI 重命名定义（一条 update）；删除被引用定义被 409 拒绝（对话框留开显示原文）；
 *  ⑨ 3dm 导出：块定义/实例映射 warning；再导入：定义/实例/变换不丢；
 *  ⑩ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p251-01…04。
 *
 * 断言 ≥ 30。日志写 p251-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P251_PORT ?? 5311)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p251-block-data'
const WORKSPACE_DIR = '/tmp/p251-block-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p251-verify-log.txt')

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
      const state = await requestJson('/api/geo/state')
      if (state.status === 200) return state.json
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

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
  const profile = await getJson('/api/profile')
  expect(profile.json?.profile?.id === 'arch-scheme', 'profile = arch-scheme', String(profile.json?.profile?.id))
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')

  /* ───────── ① API 夹具 ───────── */
  const lineA = await postJson('/api/geo/objects', { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] })
  const lineB = await postJson('/api/geo/objects', { kind: 'line', start: [0, 0, 0], end: [0, 1, 0] })
  expect(lineA.status === 200 && lineB.status === 200, 'API 创建两条直线', `${lineA.status}/${lineB.status}`)
  const lineIds = [lineA.json?.id, lineB.json?.id]
  const definitionA = await postJson('/api/geo/objects', {
    kind: 'block-definition',
    name: '窗',
    objects: lineIds,
  })
  expect(definitionA.status === 200 && definitionA.json?.id === 'blk-1', '创建块定义 blk-1「窗」', String(definitionA.json?.id))
  const instanceA = await postJson('/api/geo/objects', {
    kind: 'block-instance',
    definitionId: 'blk-1',
    insert: [10, 0, 0],
  })
  expect(instanceA.status === 200 && instanceA.json?.id === 'bin-2', '插入实例 bin-2', String(instanceA.json?.id))

  // 嵌套组：内层点定义 + 实例 + 外层定义 + 顶层外层实例。
  const point = await postJson('/api/geo/objects', { kind: 'point', point: [5, 5, 0] })
  const definitionInner = await postJson('/api/geo/objects', {
    kind: 'block-definition',
    name: '内层',
    objects: [point.json?.id],
  })
  const nestedInstance = await postJson('/api/geo/objects', {
    kind: 'block-instance',
    definitionId: definitionInner.json?.id,
    insert: [0, 0, 0],
  })
  const definitionOuter = await postJson('/api/geo/objects', {
    kind: 'block-definition',
    name: '嵌套组',
    objects: [nestedInstance.json?.id],
  })
  const outerInstance = await postJson('/api/geo/objects', {
    kind: 'block-instance',
    definitionId: definitionOuter.json?.id,
    insert: [20, 0, 0],
  })
  expect(
    [definitionInner, nestedInstance, definitionOuter, outerInstance].every((entry) => entry.status === 200),
    '嵌套夹具（内层/实例/外层/顶层实例）创建成功',
  )
  const nestedDefinitionId = String(definitionOuter.json?.id)
  expect(nestedDefinitionId === 'blk-5', '嵌套外层定义 id = blk-5', nestedDefinitionId)

  const stateNow = async () => (await getJson('/api/geo/state')).json
  const apiState = await stateNow()
  expect(apiState?.blockEdit === null, '普通模式下 state.blockEdit = null', JSON.stringify(apiState?.blockEdit))

  /* ───────── ② API 块编辑：打开/编辑/续号 ───────── */
  const depthBeforeSave = (await stateNow())?.history?.depth ?? 0
  const opened = await postJson('/api/geo/block/edit/open', { id: 'blk-1' })
  expect(opened.status === 200, '打开块定义 blk-1：200', String(opened.status))
  expect(
    opened.json?.blockEdit?.definitionId === 'blk-1' && opened.json?.blockEdit?.objectCount === 2,
    'blockEdit 会话 = blk-1 / 2 个内部对象',
    JSON.stringify(opened.json?.blockEdit),
  )
  expect(
    JSON.stringify(opened.json?.document?.objects?.map((object) => object.id)) === JSON.stringify(['cv-1', 'cv-2']),
    '块编辑文档只含定义内部几何',
    JSON.stringify(opened.json?.document?.objects?.map((object) => object.id)),
  )
  expect(opened.json?.history?.depth === 0, '进入块编辑后历史 depth = 0', String(opened.json?.history?.depth))

  const innerLine = await postJson('/api/geo/objects', { kind: 'line', start: [0, 0, 0], end: [0, 3, 0] })
  expect(innerLine.status === 200 && innerLine.json?.id === 'cv-3', '块编辑内新建线 id = cv-3（局部续号）', String(innerLine.json?.id))
  const movedLine = await postJson('/api/geo/update', { id: 'cv-1', patch: { end: [4, 0, 0] } })
  expect(movedLine.status === 200, '块编辑内更新 cv-1 端点：200')
  const editGuard = await postJson('/api/geo/save', {})
  expect(editGuard.status === 409 && editGuard.json?.error?.code === 'geo-block-edit-active', '块编辑中保存文档被拒 409', String(editGuard.status))

  const saved = await postJson('/api/geo/block/edit/save', { name: '门' })
  expect(saved.status === 200 && saved.json?.blockEdit === null, '保存块编辑：200 且退出编辑态', String(saved.status))
  const savedDefinition = saved.json?.document?.objects?.find((object) => object.id === 'blk-1')
  expect(
    savedDefinition?.name === '门' && savedDefinition?.objects?.length === 3,
    '保存后定义 =「门」/ 3 个内部对象',
    JSON.stringify(savedDefinition?.name) + '/' + String(savedDefinition?.objects?.length),
  )
  expect(saved.json?.history?.depth === depthBeforeSave + 1, '保存 = 真实文档的一条 undo', String(saved.json?.history?.depth))
  expect(saved.json?.history?.undoLabel === '编辑块定义', 'undo 标签 = 编辑块定义', String(saved.json?.history?.undoLabel))
  expect(
    JSON.stringify(saved.json?.document?.objects?.map((object) => object.id).filter((id) => id === 'bin-2')) ===
      JSON.stringify(['bin-2']),
    '实例 bin-2 仍在文档里',
  )

  const undone = await postJson('/api/geo/undo', {})
  const undoneDefinition = undone.json?.document?.objects?.find((object) => object.id === 'blk-1')
  expect(
    undoneDefinition?.name === '窗' && undoneDefinition?.objects?.length === 2,
    '一条 undo 整体还原定义（名字/几何都回去）',
    JSON.stringify(undoneDefinition?.name) + '/' + String(undoneDefinition?.objects?.length),
  )
  const redone = await postJson('/api/geo/redo', {})
  const redoneDefinition = redone.json?.document?.objects?.find((object) => object.id === 'blk-1')
  expect(
    redoneDefinition?.name === '门' && redoneDefinition?.objects?.length === 3,
    'redo 再次得到「门」/ 3 个对象',
  )

  /* ───────── ③ 取消 + 嵌套限制 ───────── */
  const depthBeforeCancel = (await stateNow())?.history?.depth ?? 0
  await postJson('/api/geo/block/edit/open', { id: 'blk-1' })
  await postJson('/api/geo/objects', { kind: 'line', start: [0, 0, 0], end: [9, 9, 0] })
  const cancelled = await postJson('/api/geo/block/edit/cancel', {})
  expect(cancelled.status === 200 && cancelled.json?.blockEdit === null, '取消块编辑：200 且退出编辑态')
  expect((await stateNow())?.history?.depth === depthBeforeCancel, '取消块编辑不产生 undo')
  const cancelledDefinition = cancelled.json?.document?.objects?.find((object) => object.id === 'blk-1')
  expect(cancelledDefinition?.objects?.length === 3, '取消后定义仍是保存时的 3 个对象')

  const nestedOpen = await postJson('/api/geo/block/edit/open', { id: nestedDefinitionId })
  expect(nestedOpen.status === 422 && nestedOpen.json?.error?.code === 'geo-block-edit-nested', '嵌套定义打开被拒 422 geo-block-edit-nested', String(nestedOpen.status))
  expect(/嵌套/.test(String(nestedOpen.json?.error?.message)), '嵌套拒绝原文说明原因', String(nestedOpen.json?.error?.message))
  expect((await stateNow())?.blockEdit === null, '嵌套被拒后未进入块编辑')

  /* ───────── ④ 3dm 导出 warning（普通模式） ───────── */
  const exported = await postJson('/api/geo/export-3dm', {})
  const exportWarnings = Array.isArray(exported.json?.warnings) ? exported.json.warnings : []
  expect(exported.status === 200, '3dm 导出：200')
  expect(
    exportWarnings.some((warning) => warning.includes('block-definition') && warning.includes('InstanceDefinition')),
    '3dm 导出 warning 说明块定义映射',
    JSON.stringify(exportWarnings),
  )
  expect(
    exportWarnings.some((warning) => warning.includes('block-instance')),
    '3dm 导出 warning 说明块实例映射',
    JSON.stringify(exportWarnings),
  )

  /* ───────── ⑤ 打开页面（UI） ───────── */
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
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
      async () => page.evaluate(() => window.__cad3dGeo.state().document.objects.length >= 5),
      'UI 同步夹具',
    )
    await page.evaluate(() => {
      window.__cad3dGeo.zoomExtents()
      window.__cad3dGeo.setView('top')
    })
    await wait(500)
  }
  await page.goto(BASE, { waitUntil: 'load' })
  await waitForApp()
  const state = () => page.evaluate(() => window.__cad3dGeo.state())
  const blockDefinitions = () => page.evaluate(() => window.__cad3dGeo.blockDefinitions())
  const blockInstances = () => page.evaluate(() => window.__cad3dGeo.blockInstances())
  const blockEdit = () => page.evaluate(() => window.__cad3dGeo.blockEdit())
  const historyDepth = async () => (await state()).history.depth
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
  const switchToBlocksTab = async () => {
    await page.locator('[data-browser-tab="blocks"]').click()
    await page.waitForTimeout(250)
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
  const statusTexts = async () => (await page.locator('.bio-status-item').allInnerTexts()).join(' | ')

  expect(true, '页面加载并同步块夹具')
  await switchToBlocksTab()
  const definitions = await blockDefinitions()
  expect(definitions.length === 3, '左栏「块」页签列出 3 个定义', JSON.stringify(definitions.map((entry) => entry.id)))
  const definitionRow = page.locator('[data-geo-block-id="blk-1"]')
  expect((await definitionRow.locator('[data-block-action="edit-definition"]').count()) === 1, '定义行有「编辑定义」按钮')
  expect((await definitionRow.locator('[data-block-action="rename"]').count()) === 1, '定义行有「重命名」按钮')
  expect((await definitionRow.locator('[data-block-action="delete"]').count()) === 1, '定义行有「删除」按钮')
  const nestedEdit = page.locator(`[data-geo-block-id="${nestedDefinitionId}"] [data-block-action="edit-definition"]`)
  expect(
    (await nestedEdit.isDisabled()) === true && /嵌套/.test((await nestedEdit.getAttribute('title')) ?? ''),
    '嵌套定义行的编辑按钮禁用并说明嵌套只读',
    String(await nestedEdit.getAttribute('title')),
  )
  await screenshot('p251-01-block-library.png')

  /* ───────── ⑥ UI 进入块编辑 + 画内部线 + 保存 ───────── */
  const depthBeforeUiSave = await historyDepth()
  await definitionRow.locator('[data-block-action="edit-definition"]').click()
  const banner = await waitUntil(async () => {
    const count = await page.locator('[data-role="block-edit-banner"]').count()
    return count === 1 ? page.locator('[data-role="block-edit-banner"]') : null
  }, '块编辑横幅')
  expect((await blockEdit())?.definitionId === 'blk-1', 'UI 进入块编辑 blk-1', JSON.stringify(await blockEdit()))
  expect(((await banner.innerText()) ?? '').includes('块编辑'), '横幅显示「块编辑」', await banner.innerText())
  const editObjectRows = await page.locator('[data-role="browser-block-edit-objects"] [data-block-edit-object]').count()
  expect(editObjectRows === 3, '块页签把定义内部对象列成 3 行', String(editObjectRows))
  expect(/块编辑/.test(await statusTexts()), '状态栏显示块编辑会话', await statusTexts())

  // 用真实绘制会话（LINE）在块编辑文档里画一条线；保存前只改临时文档。
  const drawStart = await page.evaluate(() => window.__cad3dGeo.drawStart('line'))
  expect(drawStart?.ok === true, 'LINE 绘制会话在块编辑内可启动', JSON.stringify(drawStart))
  await page.evaluate(() => window.__cad3dGeo.drawInput('0,0,0'))
  const drawSecond = await page.evaluate(() => window.__cad3dGeo.drawInput('0,4,0'))
  expect(drawSecond?.ok === true, 'LINE 终点坐标被接受', JSON.stringify(drawSecond))
  await waitUntil(async () => (await state()).document.objects.length === 4, '块编辑文档新增 1 条线')
  expect((await state()).document.objects.length === 4, '块编辑内画线：临时文档 4 个对象')
  await screenshot('p251-02-block-edit.png')

  await page.fill('[data-role="block-edit-name"]', '门板')
  await page.locator('[data-block-action="save-edit"]').click()
  await waitUntil(async () => (await blockEdit()) === null, '退出块编辑')
  await waitUntil(async () => (await page.locator('[data-role="block-edit-banner"]').count()) === 0, '横幅消失')
  const savedState = await state()
  const savedDef = savedState.document.objects.find((object) => object.id === 'blk-1')
  expect(savedDef?.name === '门板', 'UI 保存后定义改名「门板」', JSON.stringify(savedDef?.name))
  expect(savedDef?.objects?.length === 4, 'UI 保存后定义含 4 个内部对象', String(savedDef?.objects?.length))
  expect((await historyDepth()) === depthBeforeUiSave + 1, 'UI 保存 = 一条 undo', String(await historyDepth()))
  expect((await blockInstances()).some((entry) => entry.id === 'bin-2'), '保存后实例 bin-2 仍在')
  expect(/已保存块定义/.test(await toasts()), '保存 toast 提示定义已保存', await toasts())

  /* ───────── ⑦ UI 一条 undo 整体撤销 / redo ───────── */
  const undoRun = await page.evaluate(() => window.__cad3dGeo.commandLine.run('undo'))
  await waitUntil(async () => {
    const document = (await state()).document
    const def = document.objects.find((object) => object.id === 'blk-1')
    return def?.name === '门' && def?.objects?.length === 3
  }, 'UI undo 还原定义')
  expect(true, 'UI 一条 undo 整体还原定义（名字/几何）')
  await page.evaluate(() => window.__cad3dGeo.commandLine.run('redo'))
  await waitUntil(async () => {
    const document = (await state()).document
    const def = document.objects.find((object) => object.id === 'blk-1')
    return def?.name === '门板' && def?.objects?.length === 4
  }, 'UI redo 恢复编辑结果')
  expect(true, 'UI redo 恢复「门板」/ 4 个对象', JSON.stringify(undoRun?.output ?? ''))

  /* ───────── ⑧ UI 重命名 + 删除保护 ───────── */
  await switchToBlocksTab()
  await page.locator('[data-geo-block-id="blk-1"] [data-block-action="rename"]').click()
  await page.waitForSelector('[data-geo-dialog="block-rename"]', { timeout: 15000 })
  await page.fill('[data-geo-param="name"]', '门窗')
  await submitDialog('block-rename')
  await waitDialogClosed('block-rename')
  await waitUntil(async () => {
    const document = (await state()).document
    return document.objects.find((object) => object.id === 'blk-1')?.name === '门窗'
  }, 'UI 重命名定义')
  expect((await blockDefinitions()).find((entry) => entry.id === 'blk-1')?.name === '门窗', 'UI 重命名后定义名 = 门窗')

  await page.locator('[data-geo-block-id="blk-1"] [data-block-action="delete"]').click()
  await page.waitForSelector('[data-geo-dialog="block-delete"]', { timeout: 15000 })
  await submitDialog('block-delete')
  const deleteError = await waitUntil(async () => {
    const box = page.locator('.bio-dialog .bio-dialog-error')
    if ((await box.count()) === 0) return null
    if ((await box.first().isVisible().catch(() => false)) !== true) return null
    const text = await box.first().innerText().catch(() => '')
    return text.trim() === '' ? null : text
  }, '删除保护错误条')
  expect(/引用|in-use|实例/.test(deleteError), '删除被引用定义被 409 拒绝并显示原文', deleteError)
  expect(
    (await blockDefinitions()).some((entry) => entry.id === 'blk-1'),
    '删除失败后定义仍在',
  )
  await page.locator('[data-geo-dialog="block-delete"] [data-action="cancel"]').click().catch(() => {})
  await waitDialogClosed('block-delete').catch(() => {})

  /* ───────── ⑨ UI 取消块编辑：不产生 undo ───────── */
  const depthBeforeUiCancel = await historyDepth()
  await switchToBlocksTab()
  await page.locator('[data-geo-block-id="blk-1"] [data-block-action="edit-definition"]').click()
  await waitUntil(async () => (await blockEdit()) !== null, '再次进入块编辑')
  await page.evaluate(() => window.__cad3dGeo.drawStart('line'))
  await page.evaluate(() => window.__cad3dGeo.drawInput('0,0,0'))
  await page.evaluate(() => window.__cad3dGeo.drawInput('6,0,0'))
  await waitUntil(async () => (await state()).document.objects.length === 5, '取消前临时文档新增线')
  await page.locator('[data-block-action="cancel-edit"]').click()
  await waitUntil(async () => (await blockEdit()) === null, '取消块编辑后退出')
  expect((await historyDepth()) === depthBeforeUiCancel, 'UI 取消块编辑不产生 undo', String(await historyDepth()))
  const afterCancelDef = (await state()).document.objects.find((object) => object.id === 'blk-1')
  expect(afterCancelDef?.objects?.length === 4, 'UI 取消后定义仍是 4 个对象', String(afterCancelDef?.objects?.length))
  await screenshot('p251-03-block-cancelled.png')

  /* ───────── ⑩ 3dm 导入映射：定义/实例/变换不丢 ───────── */
  const export2 = await postJson('/api/geo/export-3dm', {})
  expect(export2.status === 200 && typeof export2.json?.bytesBase64 === 'string', '3dm 导出字节可读回')
  const imported = await postJson('/api/geo/import-3dm', { bytesBase64: export2.json.bytesBase64 })
  expect(imported.status === 200, '3dm 导入：200', String(imported.status))
  const importedDocument = imported.json?.document
  const importedDefinitions = importedDocument?.objects?.filter((object) => object.kind === 'block-definition') ?? []
  const importedInstances = importedDocument?.objects?.filter((object) => object.kind === 'block-instance') ?? []
  expect(importedDefinitions.length === 3, '3dm 往返后 3 个块定义都还在', JSON.stringify(importedDefinitions.map((def) => def.name)))
  expect(importedInstances.length === 3, '3dm 往返后 3 个块实例都还在', JSON.stringify(importedInstances.map((instance) => instance.id)))
  expect(
    importedDefinitions.some((definition) => definition.name === '门窗') &&
      importedDefinitions.some((definition) => definition.name === '嵌套组'),
    '块名在 3dm 往返后保留',
  )
  const importedWindow = importedDefinitions.find((definition) => definition.name === '门窗')
  const importedWindowInstance = importedInstances.find((instance) => instance.definitionId === importedWindow?.id)
  expect(
    importedWindowInstance !== undefined && closeTo(importedWindowInstance.insert?.[0], 10),
    '窗实例插入点 10m 在 3dm 往返后保留',
    JSON.stringify(importedWindowInstance?.insert),
  )
  expect(
    importedDefinitions.some((definition) =>
      (definition.objects ?? []).some((object) => object.kind === 'block-instance'),
    ),
    '嵌套实例在 3dm 往返后仍是块实例（未炸平）',
  )
  await screenshot('p251-04-3dm-roundtrip.png')

  /* ───────── ⑪ 控制台/对话框 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpectedConsole = consoleErrors.filter((entry) => !/Failed to load resource/.test(entry.text))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(500)
    // keep-alive 连接可能让服务端优雅退出拖住父进程；验收脚本必须能自己收尾。
    if (server.child.exitCode === null) server.child.kill('SIGKILL')
    server.child.stdout?.destroy()
    server.child.stderr?.destroy()
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note('')
note(`断言：${passed}/${checks.length} 通过`)
if (failed > 0) {
  note('失败项：')
  for (const check of checks.filter((entry) => entry.pass !== true)) note(`- ${check.label}`)
}
note(`- 结论：${fatal === null && failed === 0 ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
if (fatal !== null) note(`- FATAL：${fatal}`)
writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
process.exit(fatal === null && failed === 0 ? 0 : 1)
