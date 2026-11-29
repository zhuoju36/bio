/**
 * P200 真机验收：选择过滤器 + 隐藏/隔离 + 子对象（网格面）选择。只改客户端。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p200-acceptance.mjs
 *
 * 自起演示服务（端口 5265，隔离 /tmp/p200-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造夹具：7 点 / 1 直线 / 1 圆 / 1 矩形面 / 1 双三角网格 + 一个「曲线层」
 *     （直线/圆归到该层）；
 *  ② 选择过滤器：对话框（13 类型勾选 + 图层下拉）保存立即生效；状态栏/面板同文案；
 *     全选/反选/单击/框选都只选曲线；点被排除的对象「被选择过滤器排除」；
 *     按图层选择 / 按类型选择；恢复默认；
 *  ③ 隐藏/隔离：hide 后不可拾取（真实鼠标点同一位置选不中）、undo 恢复；
 *     isolate 只留选中、状态栏/面板显示隔离；show-all；hide → show-selected；
 *  ④ 子对象：模式开 → 点网格面高亮（faceIndex/三角形序号）、状态栏/面板
 *     「子对象：ms-1 面 N」；再点同面取消；点其它对象退出；Esc 清空；
 *     过滤器/隐藏/锁定仍生效；
 *  ⑤ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图写 /tmp/p200-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P200_PORT ?? 5265)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p200-arch-data'
const WORKSPACE_DIR = '/tmp/p200-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p200-verify-log.txt')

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

/** 扁平数组 → 小端 base64（与服务端 `GeoMeshDef` 口径一致）。 */
function encodeFloat32(values) {
  const buffer = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => buffer.writeFloatLE(value, index * 4))
  return buffer.toString('base64')
}
function encodeUint32(values) {
  const buffer = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => buffer.writeUInt32LE(value, index * 4))
  return buffer.toString('base64')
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
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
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

  /* ───────── ① API 造夹具 ───────── */
  const pointsResponse = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [0, 0, 0] },
      { kind: 'point', point: [4, 0, 0] },
      { kind: 'point', point: [4, 4, 0] },
      { kind: 'point', point: [0, 4, 0] },
      { kind: 'point', point: [10, 0, 0] },
      { kind: 'point', point: [13, 0, 0] },
      { kind: 'point', point: [10, 3, 0] },
    ],
  })
  expect(pointsResponse.status === 200, 'API 创建 7 个点', String(pointsResponse.status))
  const pointIds = (pointsResponse.json?.document?.objects ?? [])
    .filter((object) => object.kind === 'point')
    .map((object) => object.id)

  const lineResponse = await postJson('/api/geo/objects', {
    kind: 'line',
    start: pointIds[0],
    end: pointIds[1],
  })
  expect(lineResponse.status === 200, 'API 创建直线', String(lineResponse.status))
  const lineId = lineResponse.json?.id

  const circleResponse = await postJson('/api/geo/objects', {
    kind: 'circle',
    center: pointIds[0],
    normal: [0, 0, 1],
    radius: 1.5,
  })
  expect(circleResponse.status === 200, 'API 创建圆', String(circleResponse.status))
  const circleId = circleResponse.json?.id

  const surfaceResponse = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    origin: pointIds[4],
    u: pointIds[5],
    v: pointIds[6],
  })
  expect(surfaceResponse.status === 200, 'API 创建矩形面', String(surfaceResponse.status))
  const surfaceId = surfaceResponse.json?.id

  const MESH_POSITIONS = [-6, 0, 0, -2, 0, 0, -2, 4, 0, -6, 4, 0]
  const MESH_INDICES = [0, 1, 2, 0, 2, 3]
  const meshResponse = await postJson('/api/geo/objects', {
    kind: 'mesh',
    positionsBase64: encodeFloat32(MESH_POSITIONS),
    indicesBase64: encodeUint32(MESH_INDICES),
  })
  expect(meshResponse.status === 200, 'API 创建双三角网格（平面片）', String(meshResponse.status))
  const meshId = meshResponse.json?.id

  const layerResponse = await postJson('/api/geo/layers', { name: '曲线层' })
  expect(layerResponse.status === 200, 'API 新建图层「曲线层」', String(layerResponse.status))
  const curveLayerId = layerResponse.json?.id
  const assignResponse = await postJson('/api/geo/layers/assign', {
    ids: [lineId, circleId],
    layerId: curveLayerId,
  })
  expect(assignResponse.status === 200, '直线/圆移到「曲线层」', String(assignResponse.status))

  const totalObjects = 7 + 2 + 1 + 1
  expect(totalObjects === 11, '夹具对象总数 11', String(totalObjects))

  /* ───────── ② 打开页面 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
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
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(
    async () => (await geoState()).document.objects.length === totalObjects,
    'UI 同步 11 个对象',
  )
  expect(true, '页面加载并同步夹具')
  await page.evaluate(() => {
    window.__cad3dGeo.setView('top')
    window.__cad3dGeo.zoomExtents()
  })
  await wait(400)

  const filters = () => page.evaluate(() => window.__cad3dGeo.filters())
  const selectionIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const visibility = () => page.evaluate(() => window.__cad3dGeo.visibility())
  const subObject = () => page.evaluate(() => window.__cad3dGeo.subObject())
  const objectOf = (id) =>
    page.evaluate(
      (objectId) => window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId),
      id,
    )
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const statusText = (commandId) =>
    page
      .locator(`.bio-status-item[data-command="${commandId}"]`)
      .innerText()
      .then((text) => text.trim())
      .catch(() => '')
  const panelChip = (role) =>
    page.locator(`[data-role="${role}"]`).first().innerText().then((text) => text.trim()).catch(() => '')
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
  async function clickPagePoint(target) {
    if (target === null) throw new Error('投影失败')
    await page.mouse.move(target.x + 30, target.y + 30, { steps: 2 })
    await wait(70)
    await page.mouse.move(target.x, target.y, { steps: 3 })
    await wait(90)
    await page.mouse.click(target.x, target.y)
    await wait(240)
  }
  const canvasRect = () =>
    page.evaluate(() => {
      const canvas = document.querySelector('canvas.bio-cad3d-canvas')
      const rect = canvas.getBoundingClientRect()
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    })
  const submitDialog = async () => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').last().click()
    await wait(240)
  }

  /* ───────── ③ 选择过滤器 ───────── */
  const initialFilter = await filters()
  expect(
    initialFilter.text === '过滤器：类型 全部 · 图层 全部',
    '初始过滤器为默认（全部类型/全部图层）',
    initialFilter.text,
  )
  expect(initialFilter.isDefault === true, '初始过滤器 isDefault')
  expect(
    (await statusText('cad3d.select.filter')) === '过滤器：类型 全部 · 图层 全部',
    '状态栏显示默认过滤器文案',
    await statusText('cad3d.select.filter'),
  )
  expect(
    (await panelChip('geo-filter')) === '过滤器：类型 全部 · 图层 全部',
    '面板显示默认过滤器文案',
    await panelChip('geo-filter'),
  )

  await page.evaluate(() => window.__cad3dGeo.openSelectFilter())
  const filterForm = page.locator('form[data-geo-dialog="select-filter"]')
  await filterForm.waitFor({ state: 'visible', timeout: 15000 })
  expect(true, '「选择过滤器」对话框打开（data-geo-dialog="select-filter"）')
  const typeBoxes = filterForm.locator('input[data-geo-param^="type-"]')
  expect((await typeBoxes.count()) === 13, '对话框有 13 个类型勾选框', String(await typeBoxes.count()))
  expect(
    (await filterForm.locator('select[data-geo-param="layer"]').count()) === 1,
    '对话框有图层下拉 data-geo-param="layer"',
  )
  let allChecked = true
  for (let index = 0; index < 13; index += 1) {
    if ((await typeBoxes.nth(index).isChecked()) !== true) allChecked = false
  }
  expect(allChecked, '默认 13 类全部勾选')
  await screenshot('p200-01-filter-dialog.png')

  // 只留「直线」「圆」：取消其余 10 个类型。
  for (const key of [
    'point',
    'polyline',
    'arc',
    'ellipse',
    'spline',
    'nurbs-curve',
    'trimmed-curve',
    'offset-curve',
    'planar-surface',
    'generated-surface',
    'mesh',
  ]) {
    await filterForm.locator(`input[data-geo-param="type-${key}"]`).uncheck()
  }
  await submitDialog()
  await waitUntil(
    async () => (await page.locator('form[data-geo-dialog="select-filter"]').count()) === 0,
    '过滤器保存后关闭',
  )
  const curveFilter = await filters()
  expect(
    curveFilter.types.length === 2 &&
      curveFilter.types.includes('line') &&
      curveFilter.types.includes('circle'),
    '保存后过滤器只剩直线/圆',
    JSON.stringify(curveFilter.types),
  )
  expect(curveFilter.layerId === null, '保存后图层仍为全部')
  expect(
    curveFilter.text === '过滤器：类型 2/13 · 图层 全部',
    '状态文案变成 类型 2/13',
    curveFilter.text,
  )
  expect(
    (await statusText('cad3d.select.filter')) === '过滤器：类型 2/13 · 图层 全部',
    '状态栏同步过滤器文案',
    await statusText('cad3d.select.filter'),
  )
  expect(
    (await panelChip('geo-filter')) === '过滤器：类型 2/13 · 图层 全部',
    '面板同步过滤器文案',
    await panelChip('geo-filter'),
  )

  await page.evaluate(() => window.__cad3dGeo.selectAll())
  const allFiltered = await selectionIds()
  expect(allFiltered.length === 2, '全选只选中 2 个曲线对象（过滤器生效）', String(allFiltered.length))
  expect(
    allFiltered.includes(lineId) && allFiltered.includes(circleId),
    '全选结果就是直线 + 圆',
    JSON.stringify(allFiltered),
  )
  // 反选只在“通过过滤器的对象”里反转：全选后反选 = 空；空选择反选 = 两条曲线。
  await page.evaluate(() => window.__cad3dGeo.selectInvert())
  expect((await selectionIds()).length === 0, '全选后反选为空（反选在过滤器范围内进行）')
  await page.evaluate(() => window.__cad3dGeo.selectNone())
  await page.evaluate(() => window.__cad3dGeo.selectInvert())
  const inverted = await selectionIds()
  expect(
    inverted.length === 2 && inverted.includes(lineId) && inverted.includes(circleId),
    '空选择反选 = 过滤器范围内全部曲线',
    JSON.stringify(inverted),
  )

  // 点被过滤的点对象：清空选择 + 提示「被选择过滤器排除」。
  await page.evaluate((id) => window.__cad3dGeo.select(id), lineId)
  expect((await selectionIds()).length === 1, '先选中直线作为前置')
  await clearToasts()
  const pointTarget = await project(pointIds[2])
  await clickPagePoint(pointTarget)
  expect((await selectionIds()).length === 0, '点击被过滤的点：选择被清空')
  expect((await toasts()).includes('被选择过滤器排除'), '提示「被选择过滤器排除」', await toasts())

  // 框选整个视口：只有曲线进选择。
  const rect = await canvasRect()
  const boxed = await page.evaluate(
    ({ left, top, width, height }) =>
      window.__cad3dGeo.selectInRect({
        start: { x: left + 4, y: top + 4 },
        end: { x: left + width - 4, y: top + height - 4 },
      }),
    rect,
  )
  expect(boxed.ok === true, '框选调用成功')
  expect(
    boxed.ids.length === 2 && boxed.ids.includes(lineId) && boxed.ids.includes(circleId),
    '框选只返回直线 + 圆（过滤器排除其它 9 个）',
    JSON.stringify(boxed.ids),
  )

  // 图层过滤器：再打开对话框选「曲线层」，然后「按图层选择」。
  await page.evaluate(() => window.__cad3dGeo.openSelectFilter())
  const layerForm = page.locator('form[data-geo-dialog="select-filter"]')
  await layerForm.waitFor({ state: 'visible', timeout: 15000 })
  await layerForm.locator('select[data-geo-param="layer"]').selectOption(curveLayerId)
  await submitDialog()
  await waitUntil(
    async () => (await page.locator('form[data-geo-dialog="select-filter"]').count()) === 0,
    '图层过滤器保存后关闭',
  )
  const layerFilter = await filters()
  expect(layerFilter.layerId === curveLayerId, '过滤器图层 = 曲线层', String(layerFilter.layerId))
  expect(
    layerFilter.text === '过滤器：类型 2/13 · 图层 曲线层',
    '状态文案带图层名',
    layerFilter.text,
  )
  await page.evaluate(() => window.__cad3dGeo.selectByLayer())
  const byLayer = await selectionIds()
  expect(
    byLayer.length === 2 && byLayer.includes(lineId) && byLayer.includes(circleId),
    '按图层选择：曲线层上 2 个对象',
    JSON.stringify(byLayer),
  )

  // 按类型选择：先把图层条件清掉、类型改成点，应选中 7 个点。
  await page.evaluate(() => {
    window.__cad3dGeo.setFilterLayer(null)
    window.__cad3dGeo.setFilterTypes(['point'])
  })
  await page.evaluate(() => window.__cad3dGeo.selectByType())
  const byType = await selectionIds()
  expect(byType.length === 7, '按类型选择：7 个点', String(byType.length))
  await page.evaluate(() => window.__cad3dGeo.resetFilters())
  const resetFilter = await filters()
  expect(resetFilter.isDefault === true, 'resetFilters 恢复默认过滤器')
  expect(
    (await statusText('cad3d.select.filter')) === '过滤器：类型 全部 · 图层 全部',
    '状态栏恢复默认过滤器文案',
    await statusText('cad3d.select.filter'),
  )

  /* ───────── ④ 隐藏 / 撤销 / 隔离 / 显示 ───────── */
  await page.evaluate(() => window.__cad3dGeo.selectNone())
  await page.evaluate((id) => window.__cad3dGeo.select(id), lineId)
  await clearToasts()
  await page.evaluate(() => window.__cad3dGeo.hideSelected())
  await wait(300)
  const hiddenLine = await objectOf(lineId)
  expect(hiddenLine?.style?.visible === false, 'hide：直线 style.visible=false', JSON.stringify(hiddenLine?.style))
  expect((await selectionIds()).length === 0, 'hide 后被隐藏对象自动掉出选择')
  expect((await statusText('cad3d.edit.hide')) === '隐藏：1 个', '状态栏显示「隐藏：1 个」', await statusText('cad3d.edit.hide'))
  expect((await panelChip('geo-visibility')) === '隐藏：1 个', '面板显示「隐藏：1 个」', await panelChip('geo-visibility'))
  await screenshot('p200-02-hidden.png')

  const lineMidpoint = await project(lineId)
  await clickPagePoint(lineMidpoint)
  expect((await selectionIds()).length === 0, 'hide 后同一位置点击选不中（不可拾取）')

  const undoHidden = await page.evaluate(async () => {
    const result = await window.__cad3dGeo.session.undo()
    return { ok: result.ok, document: Boolean(result.document) }
  })
  expect(undoHidden.ok === true, 'undo 隐藏成功', JSON.stringify(undoHidden))
  const restoredLine = await objectOf(lineId)
  expect(restoredLine?.style?.visible !== false, 'undo 后直线恢复对象级可见')
  await clickPagePoint(lineMidpoint)
  expect(
    (await selectionIds()).length === 1 && (await selectionIds())[0] === lineId,
    'undo 后同一位置点击重新选中直线（可拾取）',
    JSON.stringify(await selectionIds()),
  )

  // 隔离网格：只留网格可见，其余 10 个对象对象级隐藏。
  await clearToasts()
  await page.evaluate((id) => {
    window.__cad3dGeo.select(id)
  }, meshId)
  await page.evaluate(() => window.__cad3dGeo.isolateSelected())
  await wait(300)
  const isolateState = await visibility()
  expect(isolateState.isolate?.active === true, 'isolate：隔离状态 active', JSON.stringify(isolateState.isolate))
  expect(isolateState.isolate?.count === 1, 'isolate：隔离 1 个对象', String(isolateState.isolate?.count))
  expect(isolateState.hiddenIds.length === 10, 'isolate：其余 10 个对象被隐藏', String(isolateState.hiddenIds.length))
  expect(
    isolateState.text === '隔离：1 个（隐藏 10）',
    '状态文案「隔离：1 个（隐藏 10）」',
    isolateState.text,
  )
  expect(
    (await statusText('cad3d.edit.hide')) === '隔离：1 个（隐藏 10）',
    '状态栏显示隔离状态',
    await statusText('cad3d.edit.hide'),
  )
  expect(
    (await panelChip('geo-visibility')) === '隔离：1 个（隐藏 10）',
    '面板显示隔离状态',
    await panelChip('geo-visibility'),
  )
  const meshObject = await objectOf(meshId)
  expect(meshObject?.style?.visible !== false, 'isolate：选中网格保持可见')
  await clickPagePoint(lineMidpoint)
  expect((await selectionIds()).length === 0, 'isolate 后隐藏的直线点不中')
  await screenshot('p200-03-isolate.png')

  await page.evaluate(() => window.__cad3dGeo.showAll())
  await wait(300)
  const afterShowAll = await page.evaluate(() =>
    window.__cad3dGeo.state().document.objects.filter((object) => object.style?.visible === false).length,
  )
  expect(afterShowAll === 0, 'show-all：不再有对象级隐藏对象', String(afterShowAll))
  expect(
    (await statusText('cad3d.edit.hide')) === '可见：全部',
    '状态栏恢复「可见：全部」',
    await statusText('cad3d.edit.hide'),
  )
  await clickPagePoint(lineMidpoint)
  expect((await selectionIds())[0] === lineId, 'show-all 后直线重新可拾取')

  // hide → show-selected 往返。
  await page.evaluate(() => window.__cad3dGeo.selectNone())
  await page.evaluate((id) => window.__cad3dGeo.select(id), circleId)
  await page.evaluate(() => window.__cad3dGeo.hideSelected())
  await wait(250)
  await page.evaluate(() => window.__cad3dGeo.showSelected())
  await wait(250)
  const circleAfterShow = await objectOf(circleId)
  expect(circleAfterShow?.style?.visible !== false, 'hide → show-selected 恢复圆')
  expect((await visibility()).lastHiddenIds.length === 0, 'show-selected 后最近隐藏集合清空')

  /* ───────── ⑤ 子对象（网格面） ───────── */
  await page.evaluate(() => window.__cad3dGeo.setSubObjectMode(true))
  expect((await subObject()).mode === true, '子对象模式已开启')
  expect(
    (await statusText('cad3d.select.subobject')) === '子对象：开',
    '状态栏「子对象：开」',
    await statusText('cad3d.select.subobject'),
  )
  expect((await panelChip('geo-subobject')) === '子对象：开', '面板「子对象：开」')

  const meshCenter = await project(meshId)
  await clickPagePoint(meshCenter)
  const facePicked = await subObject()
  expect(facePicked.selection !== null, '单击网格选中一个面', JSON.stringify(facePicked.selection))
  expect(facePicked.selection?.objectId === meshId, '子对象 objectId = 网格 id')
  expect(
    Number.isInteger(facePicked.selection?.faceIndex) && facePicked.selection.faceIndex >= 0,
    '面号是非负整数（无 faceOfTriangle 时=三角形序号）',
    String(facePicked.selection?.faceIndex),
  )
  expect(facePicked.overlay?.highlighted === true, '视口高亮了一片三角形', JSON.stringify(facePicked.overlay))
  expect(
    facePicked.text === `子对象：${meshId} 面 ${facePicked.selection?.faceIndex}`,
    '标签「子对象：ms-1 面 N」',
    facePicked.text,
  )
  expect(
    (await statusText('cad3d.select.subobject')) === facePicked.text,
    '状态栏显示子对象面号',
    await statusText('cad3d.select.subobject'),
  )
  expect((await panelChip('geo-subobject')) === facePicked.text, '面板显示子对象面号')
  expect((await selectionIds()).includes(meshId), '子对象模式同时选中网格对象')
  await screenshot('p200-04-subobject.png')

  // 再点同一面 → 取消。
  await clickPagePoint(meshCenter)
  const toggledOff = await subObject()
  expect(toggledOff.selection === null, '再点同一面取消子选择')
  expect(toggledOff.mode === true, '取消面选择后仍处于子对象模式')
  expect((await statusText('cad3d.select.subobject')) === '子对象：开', '状态栏回到「子对象：开」')

  // 点其它对象 → 退出子选择。
  await clickPagePoint(meshCenter)
  expect((await subObject()).selection !== null, '重新选中网格面')
  const pointTarget2 = await project(pointIds[2])
  await clickPagePoint(pointTarget2)
  const exited = await subObject()
  expect(exited.selection === null, '点其它（非网格）对象退出子选择')
  expect((await selectionIds())[0] === pointIds[2], '此时普通选择选中被点的点')
  expect(exited.mode === true, '退出子选择不影响子对象模式开关')

  // Esc 清空子选择（先重新选一个面；点网格中心会聚焦画布/Gumball 手柄）。
  await clickPagePoint(meshCenter)
  expect((await subObject()).selection !== null, 'Esc 前置：已选中一个面')
  await page.keyboard.press('Escape')
  await wait(220)
  expect((await subObject()).selection === null, 'Esc 清空子选择')
  expect((await statusText('cad3d.select.subobject')) === '子对象：开', 'Esc 后状态栏「子对象：开」')

  // 过滤器仍生效：只允许点，点网格面 → 被排除且不进入子选择。
  await clearToasts()
  await page.evaluate(() => window.__cad3dGeo.setFilterTypes(['point']))
  await clickPagePoint(meshCenter)
  const filteredMesh = await subObject()
  expect(filteredMesh.selection === null, '过滤器排除网格时点网格不进入子选择')
  expect((await selectionIds()).length === 0, '过滤器排除时主选择也被清空')
  expect((await toasts()).includes('被选择过滤器排除'), '子对象模式同样提示「被选择过滤器排除」', await toasts())
  await page.evaluate(() => window.__cad3dGeo.resetFilters())

  // 隐藏仍生效：隐藏网格后点原位置不会选中面。
  await page.evaluate(() => window.__cad3dGeo.selectNone())
  await page.evaluate((id) => window.__cad3dGeo.select(id), meshId)
  await page.evaluate(() => window.__cad3dGeo.hideSelected())
  await wait(250)
  await clickPagePoint(meshCenter)
  const hiddenMeshPick = await subObject()
  expect(hiddenMeshPick.selection === null, '隐藏网格后点原位置不产生子选择')
  expect((await selectionIds()).length === 0, '隐藏网格点不中（主选择为空）')
  await page.evaluate(() => window.__cad3dGeo.showAll())
  await wait(250)

  // 锁定仍生效：锁定网格后点它只给「锁定」提示，不进入子选择。
  await clearToasts()
  const lockResponse = await page.evaluate(
    async (id) => {
      const result = await window.__cad3dGeo.session.update(id, { style: { locked: true } })
      return { ok: result.ok, locked: window.__cad3dGeo.state().document.objects.find((object) => object.id === id)?.style?.locked === true }
    },
    meshId,
  )
  expect(lockResponse.ok === true && lockResponse.locked === true, '把网格设为锁定（客户端会话）', JSON.stringify(lockResponse))
  await clickPagePoint(meshCenter)
  const lockedMeshPick = await subObject()
  expect(lockedMeshPick.selection === null, '锁定网格点不中、不产生子选择')
  expect((await toasts()).includes('锁定'), '锁定网格给出锁定提示', await toasts())
  await page.evaluate(() => window.__cad3dGeo.setSubObjectMode(false))
  expect((await subObject()).mode === false, '关闭子对象模式')
  expect((await statusText('cad3d.select.subobject')) === '子对象：关', '状态栏「子对象：关」')
  await screenshot('p200-05-final.png')

  /* ───────── ⑥ 错误面 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 3).join(' | '))
  for (const entry of consoleErrors) note(`CONSOLE ${entry.url} ${entry.text}`)
  // 本机内核可能未就绪：503 只来自内核端点（surface/solid/mesh/brep）时不算客户端
  // 错误——它们的 UI 已经按“内核未就绪”降级显示。其它 503/error 仍需为 0。
  const unexpectedConsole = consoleErrors.filter((entry) => {
    if (/favicon|Download the React DevTools/.test(entry.text)) return false
    if (/status of 503/.test(entry.text) && /\/api\/(surface|solid|mesh|brep|struct)/.test(entry.url)) {
      return false
    }
    return true
  })
  expect(
    unexpectedConsole.length === 0,
    '0 非预期 console error（内核 503 已按环境降级白名单）',
    unexpectedConsole.map((entry) => entry.text).slice(0, 3).join(' | '),
  )
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(400)
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.filter((check) => !check.pass)
const summary = [
  '',
  `P200 真机验收：${passed}/${checks.length} 通过`,
  fatal === null ? '无致命异常' : `致命异常：${fatal instanceof Error ? fatal.message : String(fatal)}`,
  ...failed.map((check) => `FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`),
  '',
]
for (const line of summary) note(line)
writeVerificationLog()
const exitCode = failed.length === 0 && fatal === null ? 0 : 1
process.exitCode = exitCode
// 内核 worker 句柄偶尔会让进程在日志写完后仍不退出；显式退出，避免验收挂死。
process.exit(exitCode)

function writeVerificationLog() {
  const text = log.join('\n') + '\n'
  try {
    writeFileSync(LOG_PATH, text)
  } catch {
    // 日志写不进去不影响验收结论。
  }
}
