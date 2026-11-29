/**
 * P227 真机验收：左侧项目浏览器（Revit 式布局：左导航 / 右属性 / 中视口）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p227-acceptance.mjs
 *
 * 自起演示服务（端口 5280，隔离 /tmp/p227-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造点/线/圆/拉伸面/网格/四种注释 + 第二图层 + 组 A；
 *  ② 左栏顶部工作台/工作区、5 个页签、模型树按图层分组（含空图层）；
 *  ③ 搜索 id/类型、可见/锁定筛选、行内可见/锁定切换；
 *  ④ 点击/Ctrl/Shift 多选、与视口选择双向同步；右键菜单重命名/隐藏；
 *  ⑤ 图层页：当前/颜色/整层选择/删除当前层保护；
 *  ⑥ 组页：选中整组/隔离/取消编组（空态）；注释页：测量值/点击选中；
 *  ⑦ 视图页：命名视图空态、CPlane 预设切换；底部历史：当前指针 + 撤销到此；
 *  ⑧ `[` / `]` 折叠左右栏、宽度拖动与 localStorage 持久化、刷新后恢复；
 *  ⑨ 右栏只剩属性（无对象/图层列表）；0 pageerror / 0 非预期 error / 0 原生 dialog。
 *  ⑩ 截图 p227-01…08；断言 ≥30。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P227_PORT ?? 5280)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p227-arch-data'
const WORKSPACE_DIR = '/tmp/p227-arch-workspace'
const LOG_PATH = resolve(HERE, 'p227-verify-log.txt')
const LAYOUT_KEY = 'bio-ui.layout.v1'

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

/** 网格 → 文档 base64 字段（小端 Float32/Uint32，与 bio-geo 契约一致）。 */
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

const UNIT_CUBE = {
  positions: [
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ],
  indices: [
    0, 1, 2, 0, 2, 3,
    4, 6, 5, 4, 7, 6,
    0, 4, 5, 0, 5, 1,
    1, 5, 6, 1, 6, 2,
    2, 6, 7, 2, 7, 3,
    3, 7, 4, 3, 4, 0,
  ],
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

async function fetchText(path) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`)
  return response.ok ? response.text() : ''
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
  // 服务端静态托管的是 packages/bio-ui/dist（git 忽略）。合并后若没有重新
  // build，这里会拿到旧外壳：左栏 248px、没有 [ ] 快捷键，p227 会以一堆
  // “宽度/快捷键”失败告终。先做一个可读的快速失败，避免把构建问题误判成
  // UI 回归（断言数量不变）。
  const uiBundle = await fetchText('/vendor/bio-ui/shell.js')
  if (!uiBundle.includes('NARROW_LEFT_MAX_WIDTH')) {
    throw new Error(
      'bio-ui 构建产物过旧（缺少 P227 的窄屏/快捷键逻辑）：请先运行 `pnpm run build` 再跑 p227 验收。',
    )
  }
  note('bio-ui dist 含 P227 左栏/快捷键逻辑')

  /* ───────── ① API 夹具 ───────── */
  const fixture = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [0, 0, 0], style: { name: '左下角' } },
      { kind: 'point', point: [3, 0, 0] },
      { kind: 'point', point: [0, 2, 0] },
      { kind: 'point', point: [0, 0, 2] },
      { kind: 'line', start: 'pt-1', end: 'pt-2' },
      { kind: 'circle', center: 'pt-1', normal: [0, 0, 1], radius: 1.5 },
      { kind: 'extrude-surface', profile: ['pt-1', 'pt-2', 'pt-3'], vector: [0, 0, 2] },
      { kind: 'mesh', ...encodeMesh(UNIT_CUBE.positions, UNIT_CUBE.indices) },
      { kind: 'point', point: [5, 5, 0] },
      { kind: 'linear-dimension', start: 'pt-1', end: 'pt-2', offset: [0, 0, 1], precision: 2 },
      { kind: 'text', position: 'pt-3', text: '说明文字', height: 0.3 },
      { kind: 'leader', points: ['pt-1', 'pt-4'], text: '引线注释', height: 0.3 },
      { kind: 'level', point: 'pt-4', precision: 3 },
    ],
  })
  expect(fixture.status === 200, 'API 造 13 个对象（点/线/圆/拉伸面/网格/四种注释）', String(fixture.status))
  expect((fixture.json?.document?.objects ?? []).length === 13, '夹具对象数 13', String((fixture.json?.document?.objects ?? []).length))

  const layerCreate = await postJson('/api/geo/layers', { name: '墙体', color: '#335577' })
  expect(layerCreate.status === 200 && layerCreate.json?.id === 'ly-2', 'API 建第二图层 ly-2', String(layerCreate.status))
  const assigned = await postJson('/api/geo/layers/assign', { ids: ['cv-2', 'sf-1'], layerId: 'ly-2' })
  expect(assigned.status === 200, 'API 把圆/拉伸面放到 ly-2', String(assigned.status))
  const grouped = await postJson('/api/geo/update/batch', {
    patches: [
      { id: 'pt-1', patch: { style: { group: '组A' } } },
      { id: 'pt-2', patch: { style: { group: '组A' } } },
      { id: 'cv-1', patch: { style: { group: '组A' } } },
    ],
  })
  expect(grouped.status === 200, 'API 造组 A（pt-1 / pt-2 / cv-1）', String(grouped.status))

  /* ───────── ② 页面加载 ───────── */
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(`${dialog.type()}: ${dialog.message()}`)
    await dialog.dismiss()
  })
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 120000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 120000 })
  await page.waitForSelector('.bio-browser', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })
  await waitUntil(async () => (await page.evaluate(() => window.__cad3dGeo.state())).loaded, '几何文档加载')
  expect(true, '左栏项目浏览器 + 右栏属性 + 三维视口已挂载')

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const browserState = () => page.evaluate(() => window.__cad3dGeo.projectBrowser())
  const layerRows = () => page.evaluate(() => window.__cad3dGeo.layers())
  const objectRow = (id) => page.locator(`[data-geo-id="${id}"]`)
  const currentIds = async () => (await geoState()).selectedIds
  const layoutState = async () =>
    JSON.parse((await page.evaluate((key) => localStorage.getItem(key), LAYOUT_KEY)) ?? '{}')
  const leftDisplay = () => page.locator('.bio-col.is-left').evaluate((el) => getComputedStyle(el).display)
  const rightDisplay = () => page.locator('.bio-col.is-right').evaluate((el) => getComputedStyle(el).display)
  const propsText = async () =>
    (await page.locator('.bio-geo-panel .bio-geo-props').first().innerText()).replace(/\n/g, ' | ')

  /* ───────── ③ 顶部 / 页签 / 首屏结构 ───────── */
  expect((await page.locator('[data-role="project-browser"]').count()) === 1, '左栏 data-role=project-browser')
  expect(
    (await page.locator('[data-role="browser-profile"]').getAttribute('data-profile-name')) === '建筑方案',
    '左栏顶部显示工作台名称（建筑方案）',
    String(await page.locator('[data-role="browser-profile"]').getAttribute('data-profile-name')),
  )
  const workspaceText = await page.locator('[data-role="browser-workspace"]').innerText()
  expect(workspaceText.startsWith('工作区：'), '左栏顶部显示工作区', workspaceText)
  const tabTitles = await page.locator('[data-browser-tab]').allInnerTexts()
  expect(
    tabTitles.join('/') === '模型/图层/组/注释/视图',
    '5 个页签：模型/图层/组/注释/视图',
    tabTitles.join('/'),
  )
  const initialLayout = await layoutState()
  expect(initialLayout.left === 280, '左栏默认宽度 280（localStorage）', String(initialLayout.left))
  const colWidth = await page.locator('.bio-col.is-left').evaluate((el) => parseFloat(getComputedStyle(el).width))
  expect(colWidth >= 279 && colWidth <= 284, '左栏实际列宽 = 内容宽 + 3px 分隔条', String(colWidth))
  expect((await page.locator('[data-geo-object]').count()) === 13, '模型树显示 13 个对象', String(await page.locator('[data-geo-object]').count()))
  expect((await page.locator('[data-geo-layer]').count()) === 2, '模型树按 2 个图层分组', String(await page.locator('[data-geo-layer]').count()))
  const layerTexts = await page.locator('[data-geo-layer]').allInnerTexts()
  expect(layerTexts.some((text) => text.includes('默认图层')), '模型树含默认图层', layerTexts.join(' | '))
  expect(layerTexts.some((text) => text.includes('墙体')), '模型树含墙体图层', layerTexts.join(' | '))
  const layer1Count = await page.locator('[data-geo-layer-id="ly-1"] [data-geo-layer-count]').first().innerText()
  const layer2Count = await page.locator('[data-geo-layer-id="ly-2"] [data-geo-layer-count]').first().innerText()
  expect(layer1Count === '11', '默认图层对象数 11', layer1Count)
  expect(layer2Count === '2', '墙体图层对象数 2', layer2Count)
  for (const id of ['pt-1', 'cv-1', 'sf-1', 'ms-1', 'an-1', 'an-4']) {
    expect((await objectRow(id).count()) === 1, `模型树含对象行 ${id}`)
  }
  expect((await objectRow('sf-1').innerText()).includes('拉伸面'), '对象行显示类型（sf-1 拉伸面）', await objectRow('sf-1').innerText())
  await page.screenshot({ path: resolve(HERE, 'p227-01-overview.png') })
  note('截图 p227-01-overview.png')

  /* ───────── ④ 右栏只剩属性 ───────── */
  expect((await page.locator('.bio-geo-panel').count()) === 1, '右栏 .bio-geo-panel 仍在')
  expect((await page.locator('.bio-geo-panel [data-geo-object]').count()) === 0, '右栏已移除对象列表')
  expect((await page.locator('.bio-geo-panel [data-geo-layer]').count()) === 0, '右栏已移除图层列表')
  expect(
    (await page.locator('.bio-geo-panel .bio-geo-props:not([data-role="geo-measurement"])').count()) === 1,
    '右栏保留属性区 .bio-geo-props',
  )
  expect((await page.locator('[data-role="geo-measurement"]').count()) === 1, '右栏保留 P217 只读测量区')
  expect((await page.locator('.bio-geo-panel .bio-geo-panel-title').innerText()) === '属性', '右栏标题为「属性」')

  /* ───────── ⑤ 搜索 / 筛选 ───────── */
  const search = page.locator('[data-role="browser-search"]')
  await search.fill('an-1')
  await wait(300)
  expect((await page.locator('[data-geo-object]').count()) === 1, '搜索 id=an-1 命中 1 行', String(await page.locator('[data-geo-object]').count()))
  await search.fill('线性尺寸')
  await wait(300)
  expect((await page.locator('[data-geo-object]').count()) === 1, '搜索类型中文「线性尺寸」命中 1 行', String(await page.locator('[data-geo-object]').count()))
  await search.fill('')
  await wait(300)
  expect((await page.locator('[data-geo-object]').count()) === 13, '清空搜索恢复 13 行', String(await page.locator('[data-geo-object]').count()))

  // 行内可见切换：隐藏 pt-4，再用「仅隐藏」筛选
  await objectRow('pt-4').locator('[data-object-toggle="visible"]').click()
  await waitUntil(async () => (await geoState()).document.objects.find((object) => object.id === 'pt-4')?.style?.visible === false, '隐藏 pt-4')
  expect(true, '行内可见按钮把 pt-4 写成 style.visible=false（一条 undo）')
  expect(await objectRow('pt-4').evaluate((el) => el.classList.contains('is-hidden-row')), '隐藏对象行灰显（is-hidden-row）')
  await page.locator('[data-browser-filter="visibility"]').selectOption('hidden')
  await wait(300)
  expect(
    (await page.locator('[data-geo-object]').evaluateAll((els) => els.map((el) => el.getAttribute('data-geo-id')))).join(',') === 'pt-4',
    '可见性筛选「仅隐藏」只显示 pt-4',
  )
  await page.locator('[data-browser-filter="visibility"]').selectOption('all')
  await objectRow('pt-4').locator('[data-object-toggle="visible"]').click()
  await waitUntil(async () => (await geoState()).document.objects.find((object) => object.id === 'pt-4')?.style?.visible !== false, '显示 pt-4')

  // 行内锁定切换 + 锁定筛选
  await objectRow('pt-4').locator('[data-object-toggle="lock"]').click()
  await waitUntil(async () => (await geoState()).document.objects.find((object) => object.id === 'pt-4')?.style?.locked === true, '锁定 pt-4')
  expect(true, '行内锁定按钮把 pt-4 写成 style.locked=true')
  await page.locator('[data-browser-filter="locked"]').selectOption('locked')
  await wait(300)
  expect(
    (await page.locator('[data-geo-object]').evaluateAll((els) => els.map((el) => el.getAttribute('data-geo-id')))).join(',') === 'pt-4',
    '锁定筛选「仅锁定」只显示 pt-4',
  )
  await page.locator('[data-browser-filter="locked"]').selectOption('all')
  await objectRow('pt-4').locator('[data-object-toggle="lock"]').click()
  await waitUntil(async () => (await geoState()).document.objects.find((object) => object.id === 'pt-4')?.style?.locked !== true, '解锁 pt-4')
  await page.screenshot({ path: resolve(HERE, 'p227-02-model-filter.png') })
  note('截图 p227-02-model-filter.png')

  /* ───────── ⑥ 选择：点击 / Ctrl / Shift / 与视口同步 ───────── */
  await objectRow('pt-1').click()
  await wait(200)
  expect((await currentIds())[0] === 'pt-1', '点击对象行选中 pt-1', String((await currentIds())[0]))
  await objectRow('pt-4').click({ modifiers: ['Shift'] })
  await wait(200)
  expect((await currentIds()).length === 4, 'Shift 范围选择 pt-1…pt-4 共 4 个', String((await currentIds()).length))
  await objectRow('pt-2').click({ modifiers: ['Control'] })
  await wait(200)
  expect((await currentIds()).length === 3, 'Ctrl 点击 pt-2 取消一项，剩 3 个', String((await currentIds()).length))
  await objectRow('cv-1').click()
  await wait(200)
  expect((await currentIds())[0] === 'cv-1', '点击行选中 cv-1 并双向同步到视口状态')
  expect((await propsText()).includes('cv-1'), '右栏属性显示 cv-1', await propsText())
  await page.evaluate(() => window.__cad3dGeo.select('sf-1'))
  await wait(300)
  expect(await objectRow('sf-1').evaluate((el) => el.classList.contains('is-selected')), '视口/调试选择 sf-1 后左栏行高亮（双向同步）')

  /* ───────── ⑦ 右键菜单：重命名 / 隐藏 ───────── */
  await objectRow('cv-1').click({ button: 'right' })
  await wait(200)
  expect((await page.locator('[data-role="browser-context-menu"]').count()) === 1, '右键打开对象菜单')
  const menuLabels = (await page.locator('[data-browser-menu-action]').allInnerTexts()).join('/')
  expect(
    menuLabels === '重命名…/隐藏/隔离/锁定/移到图层…/编组…/删除',
    '右键菜单七项齐全',
    menuLabels,
  )
  await page.locator('[data-browser-menu-action="rename"]').click()
  await wait(300)
  const promptInput = page.locator('.bio-ui-input-control')
  expect((await promptInput.count()) === 1, '重命名弹出平台输入对话框（非原生 prompt）')
  await promptInput.fill('主线')
  await page.locator('.bio-dialog-footer .bio-ui-btn').last().click()
  await waitUntil(
    async () => (await geoState()).document.objects.find((object) => object.id === 'cv-1')?.style?.name === '主线',
    '重命名 cv-1',
  )
  expect(true, '右键重命名写入 style.name=主线（一条 undo）')
  expect((await objectRow('cv-1').innerText()).includes('主线'), '模型树行显示新名称', await objectRow('cv-1').innerText())
  await objectRow('cv-1').click({ button: 'right' })
  await page.locator('[data-browser-menu-action="hide"]').click()
  await waitUntil(async () => (await geoState()).document.objects.find((object) => object.id === 'cv-1')?.style?.visible === false, '右键隐藏 cv-1')
  expect(true, '右键隐藏 cv-1')
  await objectRow('cv-1').locator('[data-object-toggle="visible"]').click()
  await waitUntil(async () => (await geoState()).document.objects.find((object) => object.id === 'cv-1')?.style?.visible !== false, '恢复 cv-1')

  /* ───────── ⑧ 拖对象到图层 ───────── */
  await objectRow('pt-3').dragTo(page.locator('[data-geo-layer-id="ly-2"]'))
  await waitUntil(
    async () => (await geoState()).document.objects.find((object) => object.id === 'pt-3')?.layerId === 'ly-2',
    '拖 pt-3 到 ly-2',
  )
  expect(true, '拖对象到图层行改归属（layers/assign 一条 undo）')
  expect((await layerRows()).find((layer) => layer.id === 'ly-2')?.count === 3, 'ly-2 对象数变为 3', String((await layerRows()).find((layer) => layer.id === 'ly-2')?.count))
  await page.screenshot({ path: resolve(HERE, 'p227-03-drag-layer.png') })
  note('截图 p227-03-drag-layer.png')

  /* ───────── ⑨ 图层页 ───────── */
  await page.locator('[data-browser-tab="layers"]').click()
  await wait(300)
  expect((await page.locator('[data-role="geo-layers"]').count()) === 1, '图层页有旧选择器 data-role=geo-layers')
  expect((await page.locator('[data-geo-layer]').count()) === 2, '图层页 2 行', String(await page.locator('[data-geo-layer]').count()))
  expect((await page.locator('[data-geo-layer-id="ly-1"] [data-geo-layer-current]').count()) === 1, '默认层显示「当前」徽标')
  await page.locator('[data-geo-layer-id="ly-2"] .bio-geo-layer-select').click()
  await wait(300)
  const selectedOnLayer = await currentIds()
  expect(selectedOnLayer.includes('cv-2') && selectedOnLayer.includes('sf-1') && selectedOnLayer.includes('pt-3'), '点击图层行选中该层对象', selectedOnLayer.join(','))
  await page.locator('[data-geo-layer-id="ly-2"] [data-layer-action="current"]').click()
  await waitUntil(async () => (await geoState()).document.currentLayerId === 'ly-2', '切换当前层 ly-2')
  expect(true, '图层页「设为当前」生效')
  await page.locator('[data-geo-layer-id="ly-2"] [data-layer-action="color"]').click()
  await page.waitForSelector('[data-geo-dialog="layer-edit"]', { timeout: 15000 })
  await page.locator('[data-geo-dialog="layer-edit"] [data-geo-param="color"]').fill('#112233')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="layer-edit"]', { state: 'detached', timeout: 15000 })
  await waitUntil(async () => (await layerRows()).find((layer) => layer.id === 'ly-2')?.color === '#112233', '图层颜色')
  expect(true, '图层颜色改为 #112233')
  await page.locator('[data-geo-layer-id="ly-2"] [data-layer-action="delete"]').click()
  await page.waitForSelector('[data-geo-dialog="layer-delete"]', { timeout: 15000 })
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="layer-delete"] .bio-geo-inline-error').isVisible()) === true,
    '删除当前层内联错误',
  )
  const deleteError = await page.locator('[data-geo-dialog="layer-delete"] .bio-geo-inline-error').innerText()
  expect(/当前图层/.test(deleteError), '删除当前层被保护并给出原文', deleteError.slice(0, 120))
  expect((await layerRows()).some((layer) => layer.id === 'ly-2'), '删除失败后 ly-2 仍在')
  await page.keyboard.press('Escape')
  await wait(300)
  await page.screenshot({ path: resolve(HERE, 'p227-04-layers.png') })
  note('截图 p227-04-layers.png')

  /* ───────── ⑩ 组页 ───────── */
  await page.locator('[data-browser-tab="groups"]').click()
  await wait(300)
  expect((await page.locator('[data-browser-group]').count()) === 1, '组页有 1 个组', String(await page.locator('[data-browser-group]').count()))
  const groupText = await page.locator('[data-browser-group]').innerText()
  expect(groupText.includes('组A') && groupText.includes('3 个成员'), '组行显示名称与成员数', groupText.replace(/\n/g, ' | '))
  await page.locator('[data-browser-group] [data-group-action="select"]').click()
  await wait(300)
  expect((await currentIds()).length === 3, '点击组行选中整组 3 个成员', String((await currentIds()).length))
  await page.locator('[data-browser-group] [data-group-action="isolate"]').click()
  await waitUntil(async () => (await page.evaluate(() => window.__cad3dGeo.visibility())).isolate?.active === true, '隔离组 A')
  const isolateState = await page.evaluate(() => window.__cad3dGeo.visibility())
  expect(isolateState.isolate.count === 3 && isolateState.hiddenIds.length === 10, '隔离组 A：其余 10 个对象隐藏', JSON.stringify(isolateState.isolate))
  await page.evaluate(() => window.__cad3dGeo.showAll())
  await wait(400)
  await page.locator('[data-browser-group] [data-group-action="ungroup"]').click()
  await waitUntil(
    async () => (await geoState()).document.objects.every((object) => (object.style?.group ?? '') === ''),
    '取消编组',
  )
  expect(true, '组页「取消编组」清空成员 group')
  expect((await page.locator('[data-browser-group]').count()) === 0, '取消编组后组列表为空')
  expect((await page.locator('.bio-browser-empty').filter({ hasText: '当前文档没有编组' }).count()) === 1, '组页空态提示')
  await page.screenshot({ path: resolve(HERE, 'p227-05-groups.png') })
  note('截图 p227-05-groups.png')

  /* ───────── ⑪ 注释页 ───────── */
  await page.locator('[data-browser-tab="annotations"]').click()
  await wait(300)
  expect((await page.locator('[data-browser-annotation]').count()) === 4, '注释页显示 4 条注释', String(await page.locator('[data-browser-annotation]').count()))
  const dimensionMeta = await page.locator('[data-annotation-id="an-1"] .bio-browser-item-meta').innerText()
  expect(dimensionMeta.includes('线性尺寸') && dimensionMeta.includes('3.00 m'), '线性尺寸测量值 3.00 m', dimensionMeta)
  const levelMeta = await page.locator('[data-annotation-id="an-4"] .bio-browser-item-meta').innerText()
  expect(levelMeta.includes('标高') && levelMeta.includes('2.000 m'), '标高测量值 2.000 m', levelMeta)
  await page.locator('[data-annotation-id="an-2"]').click()
  await wait(200)
  expect((await currentIds())[0] === 'an-2', '点击注释行选中文字对象')
  await page.screenshot({ path: resolve(HERE, 'p227-06-annotations.png') })
  note('截图 p227-06-annotations.png')

  /* ───────── ⑫ 视图页 / CPlane ───────── */
  await page.locator('[data-browser-tab="views"]').click()
  await wait(300)
  const viewsText = await page.locator('.bio-browser-body').innerText()
  expect(viewsText.includes('命名视图') && viewsText.includes('本机还没有保存的命名视图'), '视图页命名视图空态')
  expect((await page.locator('[data-browser-cplane-preset]').count()) === 4, 'CPlane 4 个预设', String(await page.locator('[data-browser-cplane-preset]').count()))
  expect(viewsText.includes('本机还没有保存的工作平面'), 'CPlane 命名列表空态')
  await page.locator('[data-browser-cplane-preset="top"]').click()
  await waitUntil(async () => (await page.evaluate(() => window.__cad3dGeo.cplane().label)) === 'Top', '切到 Top 工作平面')
  expect(true, '点击 CPlane 预设 Top 生效')
  await page.locator('[data-browser-cplane-preset="world"]').click()
  await waitUntil(async () => (await page.evaluate(() => window.__cad3dGeo.cplane().label)) === 'World XY', '切回 World XY')
  expect(true, '点击 CPlane 预设 World XY 生效')
  await page.screenshot({ path: resolve(HERE, 'p227-07-views.png') })
  note('截图 p227-07-views.png')

  /* ───────── ⑬ 历史：当前指针 + 撤销到此 ───────── */
  await page.locator('[data-browser-tab="model"]').click()
  await wait(300)
  await objectRow('pt-5').locator('[data-object-toggle="lock"]').click()
  await waitUntil(async () => (await geoState()).document.objects.find((object) => object.id === 'pt-5')?.style?.locked === true, '历史夹具：锁定 pt-5')
  const depthAfterLock = (await geoState()).history.depth
  const historyEntries = await page.locator('[data-history-entry]').count()
  expect(historyEntries >= 2, '历史列表显示最近多次操作', String(historyEntries))
  expect((await page.locator('[data-history-current]').count()) === 1, '历史列表有唯一当前指针')
  const currentDepth = await page.locator('[data-history-current]').getAttribute('data-history-depth')
  expect(Number(currentDepth) === depthAfterLock, '当前指针 = 最新操作 depth', `${currentDepth} vs ${depthAfterLock}`)
  const previousEntry = page.locator(`[data-history-entry][data-history-depth="${depthAfterLock - 1}"]`)
  expect((await previousEntry.count()) === 1, '历史里有上一步记录可点')
  await previousEntry.click()
  await wait(200)
  const undoButton = page.locator('[data-history-action="undo-to"]')
  expect((await undoButton.isDisabled()) === false, '选中上一步后「撤销到此」可点')
  await undoButton.click()
  await waitUntil(async () => (await geoState()).history.depth === depthAfterLock - 1, '撤销到上一步')
  const unlockedAfterUndo = await page.evaluate(
    (id) => window.__cad3dGeo.state().document.objects.find((object) => object.id === id)?.style?.locked === true,
    'pt-5',
  )
  expect(unlockedAfterUndo === false, '撤销到此把 pt-5 的锁定回退')
  const browserSnapshot = await browserState()
  expect(browserSnapshot.history.position === depthAfterLock - 1, '浏览器历史指针同步回退', JSON.stringify(browserSnapshot.history))

  /* ───────── ⑭ 键盘 [ / ] + 宽度持久化 ───────── */
  await page.locator('canvas.bio-cad3d-canvas').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('[')
  await wait(300)
  expect((await leftDisplay()) === 'none', '按 [ 收起左栏')
  expect((await layoutState()).collapsed?.left === true, '[ 把 collapsed.left=true 写入 localStorage')
  await page.keyboard.press('[')
  await wait(300)
  expect((await leftDisplay()) === 'flex', '再按 [ 展开左栏')
  await page.keyboard.press(']')
  await wait(300)
  expect((await rightDisplay()) === 'none', '按 ] 收起右栏')
  await page.keyboard.press(']')
  await wait(300)
  expect((await rightDisplay()) === 'flex', '再按 ] 展开右栏')
  const splitter = page.locator('.bio-splitter-left')
  const box = await splitter.boundingBox()
  if (box !== null) {
    await page.mouse.move(box.x + 1, box.y + 200)
    await page.mouse.down()
    await page.mouse.move(box.x + 41, box.y + 200, { steps: 5 })
    await page.mouse.up()
  }
  await wait(400)
  const widthAfterDrag = (await layoutState()).left
  expect(widthAfterDrag === 320, '拖动分隔条 40px 后左栏宽 320', String(widthAfterDrag))
  await page.screenshot({ path: resolve(HERE, 'p227-08-collapsed-history.png') })
  note('截图 p227-08-collapsed-history.png')

  /* ───────── ⑮ 刷新持久化 ───────── */
  await page.reload({ waitUntil: 'load' })
  await page.waitForSelector('.bio-browser', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })
  await wait(800)
  expect((await layoutState()).left === 320, '刷新后左栏宽度仍为 320', String((await layoutState()).left))
  const reloadedWidth = await page.locator('.bio-col.is-left').evaluate((el) => parseFloat(getComputedStyle(el).width))
  expect(reloadedWidth >= 319 && reloadedWidth <= 324, '刷新后实际列宽恢复 320+3', String(reloadedWidth))
  expect((await leftDisplay()) === 'flex', '刷新后左栏仍展开')

  /* ───────── ⑯ 控制台 / 原生弹窗 ───────── */
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) &&
      !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))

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
    if (page !== null) await page.screenshot({ path: resolve(HERE, 'p227-fatal.png') })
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
  note(`# P227 验收日志（左侧项目浏览器）`)
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
