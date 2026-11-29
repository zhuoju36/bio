/**
 * P212 真机验收：编组 + 命名视图。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p212-acceptance.mjs
 *
 * 自起演示服务（端口 5275，隔离 /tmp/p212-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 2 点 + 1 直线（共 3 个对象）；
 *  ② 未选择时「编组… / 取消编组 / 选择同组」禁用且原因可读；选中 3 个后编组可用；
 *  ③ 编组对话框 data-geo-dialog="group"：默认「组 1」，填「组A」提交；
 *     3 个对象的 style.group=组A、一条 undo、选择保留、面板显示「组：组A」；
 *  ④ 真实鼠标点击组内 pt-1 → 整组 3 个选中；状态栏含「组：组A」；
 *     隐藏 pt-2 后点击只选 2 个（组不跨隐藏）；显示全部后恢复 3 个；
 *     选择过滤器只留「点」后点击 → 直线成员被排除，只选 2 点（组不跨过滤器）；
 *  ⑤ Ctrl 点击组内 pt-1 → 只选单个成员 ['pt-1']，并给出状态说明；
 *  ⑥ 移动整组 dx=1：3 个对象逐一点坐标 +1，一条 undo；
 *  ⑦ 复制整组：副本新 id、组名变成「组A（副本）」，一条 undo 后撤销；
 *  ⑧ 取消编组：3 个对象 style.group=''，一条 undo；再单击只选单个对象；
 *     撤销后组名恢复、单击又选中整组；
 *  ⑨ 相机前视 + 滚轮缩放 → 保存视图「视角1」（view-save 对话框）；
 *     重名再保存先内联提示、再点一次覆盖；预设顶视图不覆盖已保存视图（状态栏退回「视图：自由」）；
 *     管理视图（view-manage）加载 → position/target 误差 <1e-6、状态栏「视图：视角1」；
 *     删除后列表空、状态栏「视图：自由」；
 *  ⑩ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 /tmp/p212-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P212_PORT ?? 5275)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p212-arch-data'
const WORKSPACE_DIR = '/tmp/p212-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p212-verify-log.txt')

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

function vecNear(left, right, tolerance = 1e-6) {
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === 3 &&
    right.length === 3 &&
    left.every((value, index) => Math.abs(value - right[index]) <= tolerance)
  )
}

function cameraNear(left, right, tolerance = 1e-6) {
  return (
    left !== null &&
    right !== null &&
    vecNear(left.position, right.position, tolerance) &&
    vecNear(left.target, right.target, tolerance) &&
    vecNear(left.up, right.up, tolerance) &&
    Math.abs((left.fov ?? 45) - (right.fov ?? 45)) <= tolerance
  )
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

  /* ───────── ① API 夹具：2 点 + 1 直线 ───────── */
  const fixture = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [0, 0, 0] },
      { kind: 'point', point: [2, 0, 0] },
      { kind: 'line', start: 'pt-1', end: 'pt-2' },
    ],
  })
  expect(fixture.status === 200, 'API 初始化夹具（2 点 + 1 直线）', String(fixture.status))
  expect(
    (fixture.json?.document?.objects ?? []).length === 3,
    '夹具对象数 = 3',
    String((fixture.json?.document?.objects ?? []).length),
  )

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  page.setDefaultTimeout(120000)
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url })
    }
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })

  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })

  /* ───────── 页面辅助 ───────── */
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const historyDepth = async () => (await geoState()).history.depth
  const objectCount = async () => (await geoState()).document.objects.length
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ??
        null,
      id,
    )
  const pointOf = async (id) => (await objectOf(id))?.point ?? null
  const groupOfId = async (id) => {
    const object = await objectOf(id)
    const group = object?.style?.group
    return typeof group === 'string' ? group : ''
  }
  const selectMany = (ids) => page.evaluate((list) => window.__cad3dGeo.selectMany(list), ids)
  const selectedIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const groupMembers = (name) =>
    page.evaluate((groupName) => window.__cad3dGeo.groupMembers(groupName), name)
  const namedView = () => page.evaluate(() => window.__cad3dGeo.namedView())
  const cameraState = () => page.evaluate(() => window.__cad3dGeo.cameraState())
  const statusText = async () =>
    (await page.locator('.bio-status-item').allInnerTexts()).join(' | ')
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
  const commandButton = (id) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`).first()
  const commandDisabled = async (id) =>
    (await commandButton(id).getAttribute('aria-disabled')) === 'true'
  const commandTitle = async (id) => (await commandButton(id).getAttribute('title')) ?? ''
  const switchTab = async (tab) => {
    await page.locator(`.bio-shell-ribbon-tab[data-tab="${tab}"]`).first().click()
    await wait(300)
  }
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  async function clickObject(id, { control = false } = {}) {
    const target = await project(id)
    if (target === null) throw new Error(`对象 ${id} 不能投影到页面`)
    await page.mouse.move(target.x, target.y, { steps: 2 })
    await wait(60)
    if (control) await page.keyboard.down('Control')
    await page.mouse.click(target.x, target.y)
    if (control) await page.keyboard.up('Control')
    await wait(180)
  }
  const canvasCenter = async () => {
    const box = await page.locator('canvas.bio-cad3d-canvas').boundingBox()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  const openDialog = async (commandId, dialogKind) => {
    await waitUntil(async () => !(await commandDisabled(commandId)), `命令 ${commandId} 可用`, 15000)
    const button = commandButton(commandId)
    await button.scrollIntoViewIfNeeded()
    await button.click()
    await page.waitForSelector(`[data-geo-dialog="${dialogKind}"]`, { timeout: 30000 })
  }
  const fillDialog = async (dialogKind, param, value) => {
    await page
      .locator(`[data-geo-dialog="${dialogKind}"] [data-geo-param="${param}"]`)
      .fill(String(value))
  }
  const submitDialog = async (dialogKind, { waitClose = true } = {}) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    if (waitClose) {
      await page.waitForSelector(`[data-geo-dialog="${dialogKind}"]`, {
        state: 'detached',
        timeout: 120000,
      })
    }
  }
  const dialogError = (dialogKind) =>
    page.evaluate(
      (kind) =>
        document.querySelector(`[data-geo-dialog="${kind}"] .bio-geo-inline-error`)
          ?.textContent ?? '',
      dialogKind,
    )

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(
    async () => (await geoState()).document.objects.length === 3,
    'UI 同步 3 个夹具对象',
    15000,
  )
  const baselineDepth = (await geoState()).history.depth
  note(`初始历史深度：${baselineDepth}`)
  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setView('top')
  })
  await switchTab('model')
  await wait(400)

  /* ───────── ② 命令注册 / 启用规则 ───────── */
  for (const [id, title] of [
    ['cad3d.edit.group', '编组…'],
    ['cad3d.edit.ungroup', '取消编组'],
    ['cad3d.edit.select-group', '选择同组'],
  ]) {
    expect((await commandButton(id).count()) === 1, `功能区注册 ${id}`)
    const text = (await commandButton(id).locator('.bio-shell-ribbon-title').innerText()).trim()
    expect(text === title, `${id} 标题`, text)
  }
  await selectMany([])
  expect(await commandDisabled('cad3d.edit.group'), '未选择时编组命令禁用')
  expect(/先选择/.test(await commandTitle('cad3d.edit.group')), '编组禁用原因写明先选择', await commandTitle('cad3d.edit.group'))
  expect(await commandDisabled('cad3d.edit.ungroup'), '未选择时取消编组命令禁用')
  expect(await commandDisabled('cad3d.edit.select-group'), '未选择时选择同组命令禁用')
  await selectMany(['pt-1', 'pt-2', 'cv-1'])
  await waitUntil(async () => !(await commandDisabled('cad3d.edit.group')), '选中 3 个后编组可用')
  expect(true, '选中 3 个对象后编组可用')

  /* ───────── ③ 编组「组A」 ───────── */
  const depthBeforeGroup = await historyDepth()
  await openDialog('cad3d.edit.group', 'group')
  expect(
    (await page.locator('[data-geo-dialog="group"] [data-geo-param]').count()) === 1,
    '编组对话框只有组名一个参数',
  )
  expect(
    (await page.locator('[data-geo-dialog="group"] [data-geo-param="name"]').inputValue()) ===
      '组 1',
    '编组默认名 = 组 1',
    await page.locator('[data-geo-dialog="group"] [data-geo-param="name"]').inputValue(),
  )
  await screenshot('p212-01-group-dialog.png')
  await fillDialog('group', 'name', '组A')
  await submitDialog('group')
  await waitUntil(async () => (await groupOfId('pt-2')) === '组A', '组名写入 3 个对象')
  expect(
    (await groupOfId('pt-1')) === '组A' &&
      (await groupOfId('pt-2')) === '组A' &&
      (await groupOfId('cv-1')) === '组A',
    '3 个对象的 style.group 都是组A',
    JSON.stringify([await groupOfId('pt-1'), await groupOfId('pt-2'), await groupOfId('cv-1')]),
  )
  expect((await historyDepth()) === depthBeforeGroup + 1, '编组恰好一条 undo')
  expect(
    JSON.stringify(await selectedIds()) === JSON.stringify(['pt-1', 'pt-2', 'cv-1']),
    '编组后选择保留',
    JSON.stringify(await selectedIds()),
  )
  expect(/已编组「组A」/.test(await toasts()), '编组提示出现', (await toasts()).slice(-180))
  expect(/组/.test(await panelText()) && /组A/.test(await panelText()), '对象属性显示「组：组A」', await panelText())
  expect(
    JSON.stringify(await groupMembers('组A')) === JSON.stringify(['pt-1', 'pt-2', 'cv-1']),
    'groupMembers 返回整组',
    JSON.stringify(await groupMembers('组A')),
  )

  /* ───────── ④ 单击整组 / 隐藏与过滤器不跨组 ───────── */
  await selectMany([])
  await clickObject('pt-1')
  await waitUntil(async () => (await selectedIds()).length === 3, '单击组成员选中整组')
  expect(
    JSON.stringify(await selectedIds()) === JSON.stringify(['pt-1', 'pt-2', 'cv-1']),
    '单击 pt-1 选中整组 3 个',
    JSON.stringify(await selectedIds()),
  )
  expect(/组：组A/.test(await statusText()), '状态栏选中摘要包含组', await statusText())
  await screenshot('p212-02-group-selected.png')

  await selectMany(['pt-2'])
  const depthBeforeHide = await historyDepth()
  await page.evaluate(() => window.__cad3dGeo.hideSelected())
  await waitUntil(async () => (await objectOf('pt-2'))?.style?.visible === false, '隐藏 pt-2')
  expect((await historyDepth()) === depthBeforeHide + 1, '隐藏 pt-2 一条 undo')
  await clickObject('pt-1')
  await waitUntil(async () => (await selectedIds()).length === 2, '隐藏成员不进入组选择')
  expect(
    JSON.stringify(await selectedIds()) === JSON.stringify(['pt-1', 'cv-1']),
    '组选择不跨隐藏对象（pt-2 被排除）',
    JSON.stringify(await selectedIds()),
  )
  await page.evaluate(() => window.__cad3dGeo.showAll())
  await waitUntil(async () => (await objectOf('pt-2'))?.style?.visible !== false, '显示全部恢复 pt-2')
  await clickObject('pt-1')
  await waitUntil(async () => (await selectedIds()).length === 3, '显示全部后组选择恢复 3 个')
  expect(true, '显示全部后组选择恢复 3 个')

  await page.evaluate(() => window.__cad3dGeo.setFilterTypes(['point']))
  await wait(200)
  await clickObject('pt-1')
  await waitUntil(async () => (await selectedIds()).length === 2, '过滤器排除直线成员')
  expect(
    JSON.stringify(await selectedIds()) === JSON.stringify(['pt-1', 'pt-2']),
    '组选择不跨选择过滤器（直线被排除）',
    JSON.stringify(await selectedIds()),
  )
  await page.evaluate(() => window.__cad3dGeo.resetFilters())
  await wait(200)

  /* ───────── ⑤ Ctrl 点击只选单个成员 ───────── */
  await selectMany([])
  await clickObject('pt-1', { control: true })
  await waitUntil(async () => (await selectedIds()).length === 1, 'Ctrl 点击只选一个成员')
  expect(
    JSON.stringify(await selectedIds()) === JSON.stringify(['pt-1']),
    'Ctrl 点击组内 pt-1 只选单个成员',
    JSON.stringify(await selectedIds()),
  )
  expect(/只选择组成员 pt-1/.test(await toasts()), 'Ctrl 点击给出状态说明', (await toasts()).slice(-180))
  await screenshot('p212-03-single-member.png')

  /* ───────── ⑥ 移动整组 ───────── */
  await selectMany([])
  await clickObject('pt-1')
  await waitUntil(async () => (await selectedIds()).length === 3, '重新选中整组')
  const depthBeforeMove = await historyDepth()
  await openDialog('cad3d.edit.move', 'transform-move')
  await fillDialog('transform-move', 'dx', 1)
  await submitDialog('transform-move')
  await waitUntil(async () => vecNear(await pointOf('pt-1'), [1, 0, 0]), '整组移动 x+1')
  expect(
    vecNear(await pointOf('pt-1'), [1, 0, 0]) &&
      vecNear(await pointOf('pt-2'), [3, 0, 0]),
    '整组移动：pt-1 → (1,0,0)、pt-2 → (3,0,0)',
    JSON.stringify([await pointOf('pt-1'), await pointOf('pt-2')]),
  )
  const movedLine = await objectOf('cv-1')
  expect(
    movedLine?.start === 'pt-1' && movedLine?.end === 'pt-2',
    '直线仍引用原有点（几何随点移动）',
    JSON.stringify(movedLine),
  )
  expect((await historyDepth()) === depthBeforeMove + 1, '整组移动恰好一条 undo')
  expect((await selectedIds()).length === 3, '移动后整组选择保留')
  await screenshot('p212-04-group-moved.png')

  /* ───────── ⑦ 复制整组：副本生成新组名 ───────── */
  const depthBeforeCopy = await historyDepth()
  const copyResult = await page.evaluate(() =>
    window.__cad3dGeo.copySelection([0, 1, 0]),
  )
  expect(copyResult?.ok === true, '复制整组成功', JSON.stringify(copyResult))
  await waitUntil(async () => (await objectCount()) === 6, '复制写入 3 个副本')
  expect((await historyDepth()) === depthBeforeCopy + 1, '复制整组一条 undo')
  const copiedIds = copyResult.ids ?? []
  expect(
    copiedIds.every((id) => String(id).startsWith('pt-') || String(id).startsWith('cv-')),
    '副本按计数器生成新 id',
    JSON.stringify(copiedIds),
  )
  const copiedGroups = []
  for (const id of copiedIds) copiedGroups.push(await groupOfId(id))
  expect(
    copiedGroups.every((group) => group === '组A（副本）'),
    '副本组名 = 组A（副本），不与原组合并',
    JSON.stringify(copiedGroups),
  )
  await screenshot('p212-05-group-copy.png')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectCount()) === 3, '撤销副本回到 3 个对象')
  expect((await historyDepth()) === depthBeforeCopy, '撤销复制后历史深度回退')

  /* ───────── ⑧ 取消编组 → 单选；一条 undo 还原 ───────── */
  await selectMany([])
  await clickObject('pt-1')
  await waitUntil(async () => (await selectedIds()).length === 3, '取消编组前选中整组')
  const depthBeforeUngroup = await historyDepth()
  const ungroupButton = commandButton('cad3d.edit.ungroup')
  await ungroupButton.scrollIntoViewIfNeeded()
  await ungroupButton.click()
  await waitUntil(async () => (await groupOfId('pt-1')) === '', '取消编组写入空串')
  expect(
    (await groupOfId('pt-1')) === '' &&
      (await groupOfId('pt-2')) === '' &&
      (await groupOfId('cv-1')) === '',
    '3 个对象组名清除（空串墓碑）',
    JSON.stringify([await groupOfId('pt-1'), await groupOfId('pt-2'), await groupOfId('cv-1')]),
  )
  expect((await historyDepth()) === depthBeforeUngroup + 1, '取消编组一条 undo')
  await selectMany([])
  await clickObject('pt-1')
  await waitUntil(async () => (await selectedIds()).length === 1, '取消编组后单击只选单体')
  expect(
    JSON.stringify(await selectedIds()) === JSON.stringify(['pt-1']),
    '取消编组后单击只选单个对象',
    JSON.stringify(await selectedIds()),
  )
  await screenshot('p212-06-ungrouped.png')

  const depthBeforeRestore = await historyDepth()
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await groupOfId('pt-1')) === '组A', '撤销取消编组后组名恢复')
  expect((await historyDepth()) === depthBeforeRestore - 1, '撤销一条 undo')
  expect(
    (await groupOfId('pt-1')) === '组A' && (await groupOfId('cv-1')) === '组A',
    '撤销后组名恢复为组A',
    JSON.stringify([await groupOfId('pt-1'), await groupOfId('cv-1')]),
  )
  await selectMany([])
  await clickObject('pt-1')
  await waitUntil(async () => (await selectedIds()).length === 3, '撤销后单击又选中整组')
  expect(true, '撤销后单击又选中整组 3 个')
  expect((await historyDepth()) === baselineDepth + 4, '编组/隐藏/显示/移动累计 4 条 undo', String(await historyDepth()))

  /* ───────── ⑧b 删除整组：一个脚本事务 = 一条 undo ───────── */
  await waitUntil(
    async () => !(await commandDisabled('cad3d.geo.delete')),
    '删除命令对整组选择可用',
  )
  const depthBeforeDelete = await historyDepth()
  await commandButton('cad3d.geo.delete').click()
  await waitUntil(async () => (await objectCount()) === 0, '删除整组后文档为空')
  expect((await objectCount()) === 0, '删除对整组选择生效（3 个对象）')
  expect((await historyDepth()) === depthBeforeDelete + 1, '整组删除只有一条 undo')
  expect(/已删除 3 个对象/.test(await toasts()), '整组删除提示', (await toasts()).slice(-180))
  await screenshot('p212-06b-group-deleted.png')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectCount()) === 3, '撤销整组删除')
  expect((await historyDepth()) === depthBeforeDelete, '撤销整组删除后历史深度回退')
  expect((await groupOfId('pt-1')) === '组A', '撤销删除后组名仍在')

  /* ───────── ⑨ 命名视图 ───────── */
  await page.evaluate(() => window.__cad3dGeo.setView('front'))
  await wait(300)
  const center = await canvasCenter()
  await page.mouse.move(center.x, center.y, { steps: 2 })
  await page.mouse.wheel(0, -320)
  await wait(500)
  const cameraA = await cameraState()
  expect(
    cameraA !== null && Array.isArray(cameraA.position) && Array.isArray(cameraA.target),
    '读取相机快照（调整后）',
    JSON.stringify(cameraA),
  )
  expect((await namedView()).activeName === null, '未保存时状态栏为「视图：自由」')

  await switchTab('view')
  for (const [id, title] of [
    ['cad3d.view.save', '保存视图…'],
    ['cad3d.view.manage', '管理视图…'],
    ['cad3d.view.list', '列出视图'],
  ]) {
    expect((await commandButton(id).count()) === 1, `功能区注册 ${id}`)
    const text = (await commandButton(id).locator('.bio-shell-ribbon-title').innerText()).trim()
    expect(text === title, `${id} 标题`, text)
  }
  await openDialog('cad3d.view.save', 'view-save')
  expect(
    (await page.locator('[data-geo-dialog="view-save"] [data-geo-param]').count()) === 1,
    '保存视图对话框只有名称一个参数',
  )
  await screenshot('p212-07-view-save-dialog.png')
  await fillDialog('view-save', 'name', '视角1')
  await submitDialog('view-save')
  await waitUntil(async () => (await namedView()).list.views.length === 1, '保存视图写入存储')
  const savedViews = (await namedView()).list.views
  expect(savedViews.length === 1 && savedViews[0].name === '视角1', '存储里出现「视角1」', JSON.stringify(savedViews.map((entry) => entry.name)))
  expect(cameraNear(savedViews[0].camera, cameraA), '存储相机与保存时一致')
  expect((await namedView()).activeName === '视角1', '保存后状态栏显示当前视图名')
  expect(/视图：视角1/.test(await statusText()), '状态栏「视图：视角1」', await statusText())

  // 重名：第一次提交只弹内联确认，再点一次才覆盖。
  await openDialog('cad3d.view.save', 'view-save')
  await fillDialog('view-save', 'name', '视角1')
  await submitDialog('view-save', { waitClose: false })
  await waitUntil(async () => /已存在同名视图/.test(await dialogError('view-save')), '重名内联提示')
  expect(
    (await page.locator('[data-geo-dialog="view-save"]').count()) === 1,
    '重名提示时对话框保持打开',
  )
  await submitDialog('view-save')
  await waitUntil(async () => (await namedView()).list.views.length === 1, '覆盖保存后仍只有一条')
  expect(true, '重名再点一次覆盖保存（条数不增）')

  // 预设顶视图不覆盖命名视图；状态栏退回「视图：自由」。
  await switchTab('model')
  await commandButton('cad3d.view.top').click()
  await wait(600)
  const afterPreset = await namedView()
  expect(afterPreset.activeName === null, '预设顶视图后状态栏退回「视图：自由」')
  expect(/视图：自由/.test(await statusText()), '状态栏「视图：自由」')
  expect(
    cameraNear(afterPreset.list.views[0].camera, cameraA),
    '预设顶视图不覆盖已保存的命名视图',
    JSON.stringify(afterPreset.list.views[0].camera),
  )

  // 管理视图：列表 → 加载 → 相机恢复（误差 <1e-6）。
  await switchTab('view')
  await openDialog('cad3d.view.manage', 'view-manage')
  expect(
    (await page
      .locator('[data-geo-dialog="view-manage"] .bio-geo-view-row[data-view-name="视角1"]')
      .count()) === 1,
    '管理视图列出「视角1」',
  )
  expect(
    (await page.locator('[data-geo-dialog="view-manage"] [data-action="view-load"]').count()) === 1,
    '管理视图有「加载」按钮',
  )
  await screenshot('p212-08-view-manage.png')
  await page.locator('[data-geo-dialog="view-manage"] [data-action="view-load"]').click()
  await page.waitForSelector('[data-geo-dialog="view-manage"]', {
    state: 'detached',
    timeout: 30000,
  })
  await wait(500)
  const loadedCamera = await cameraState()
  expect(cameraNear(loadedCamera, cameraA), '加载视图恢复 position/target（误差 <1e-6）', JSON.stringify(loadedCamera))
  expect(vecNear(loadedCamera.position, cameraA.position, 1e-6), 'position 误差 <1e-6')
  expect(vecNear(loadedCamera.target, cameraA.target, 1e-6), 'target 误差 <1e-6')
  expect((await namedView()).activeName === '视角1', '加载后 activeName = 视角1')
  expect(/视图：视角1/.test(await statusText()), '加载后状态栏「视图：视角1」', await statusText())
  expect(/已加载视图「视角1」/.test(await toasts()), '加载提示出现', (await toasts()).slice(-180))
  await screenshot('p212-09-view-loaded.png')

  // 删除：列表空、状态栏自由。
  await openDialog('cad3d.view.manage', 'view-manage')
  expect(
    (await page.locator('[data-geo-dialog="view-manage"] [data-role="view-current"]').count()) === 1,
    '管理视图给当前加载的视图打「当前」徽标',
  )
  await page.locator('[data-geo-dialog="view-manage"] [data-action="view-delete"]').click()
  await waitUntil(
    async () =>
      (await page.locator('[data-geo-dialog="view-manage"] [data-role="view-empty"]').count()) === 1,
    '删除后管理列表给空状态',
  )
  expect(
    (await page.locator('[data-geo-dialog="view-manage"] [data-view-name]').count()) === 0,
    '删除后列表空',
  )
  expect((await namedView()).list.views.length === 0, '删除后本机存储为空')
  expect((await namedView()).activeName === null, '删除当前视图后状态栏退回自由')
  await screenshot('p212-10-view-deleted.png')
  await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
  await page.waitForSelector('[data-geo-dialog="view-manage"]', {
    state: 'detached',
    timeout: 30000,
  })
  await wait(200)
  expect(/视图：自由/.test(await statusText()), '删除后状态栏「视图：自由」')

  // 命名视图不占 undo：相机/存储操作没有改变历史深度。
  expect((await historyDepth()) === baselineDepth + 4, '命名视图不写文档、不占 undo', String(await historyDepth()))

  /* ───────── ⑩ 控制台 / 原生对话框 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpectedConsole = consoleErrors.filter(
    (entry) => !/Failed to load resource/.test(entry.text),
  )
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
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
  '# P212 编组 + 命名视图真机验收日志',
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
