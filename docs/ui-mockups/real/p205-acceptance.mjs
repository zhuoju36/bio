/**
 * P205 真机验收：Rhino 式控制点阶段 A（控制点显示/控制网、增删控制点、拖拽编辑、一条 undo）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p205-acceptance.mjs
 *
 * 自起演示服务（端口 5270，隔离 /tmp/p205-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造夹具：35 点 + line/polyline/spline/圆/拉伸面/放样面/扫掠面/patch/网格，
 *     另加一条 2 点折线（删除最小点数）与一条修剪曲线（源链只读）；
 *  ② PointsOn：选中 polyline 后控制网/控制点出现，状态栏「控制点：开」，面板
 *     显示组数/点数/可增删；重新点选控制点后控制网不消失；
 *  ③ 拖拽：真实鼠标拖 Gumball Y 轴，点被移动、折线顶点随动，历史只 +1；
 *     undo 恢复；
 *  ④ 增删：polyline/spline 插入；放样所有截面同序号插入；patch 边界插入；
 *     polyline 删除并选中相邻点；2 点折线删除被拒（最小 2 点）；
 *     圆/直线/网格/修剪曲线拒绝并给原文原因；
 *  ⑤ 隐藏/锁定对象不显示控制点；PointsOff 后覆盖层消失；
 *  ⑥ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图写 /tmp/p205-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P205_PORT ?? 5270)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p205-arch-data'
const WORKSPACE_DIR = '/tmp/p205-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p205-verify-log.txt')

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

const POINTS = [
  [0, 0, 0],
  [4, 0, 0],
  [8, 0, 0],
  [10, 2, 0],
  [12, 0, 0],
  [15, 0, 0],
  [0, 6, 0],
  [3, 8, 0],
  [6, 6, 0],
  [10, 8, 0],
  [20, 0, 0],
  [24, 0, 0],
  [24, 4, 0],
  [20, 4, 0],
  [30, 0, 0],
  [34, 0, 0],
  [34, 3, 0],
  [30, 0, 6],
  [34, 0, 6],
  [34, 3, 6],
  [0, -8, 0],
  [2, -8, 0],
  [2, -6, 0],
  [0, -10, 0],
  [3, -7, 0],
  [6, -4, 0],
  [9, -1, 0],
  [20, -10, 0],
  [24, -10, 0],
  [24, -10, 0],
  [24, -6, 0],
  [24, -6, 0],
  [20, -6, 0],
  [20, -6, 0],
  [20, -10, 0],
]

const MESH_POSITIONS = [-8, 0, 0, -4, 0, 0, -4, 4, 0, -8, 4, 0]
const MESH_INDICES = [0, 1, 2, 0, 2, 3]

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
    objects: POINTS.map((point) => ({ kind: 'point', point })),
  })
  expect(pointsResponse.status === 200, 'API 批量创建 35 个点', String(pointsResponse.status))
  const pointIds = (pointsResponse.json?.document?.objects ?? [])
    .filter((object) => object?.kind === 'point')
    .map((object) => object.id)
  expect(pointIds.length === 35, '点位对象数量 = 35', String(pointIds.length))

  const objectSpecs = [
    { kind: 'line', start: pointIds[0], end: pointIds[1] },
    { kind: 'polyline', points: pointIds.slice(2, 6), closed: false },
    { kind: 'spline', fitPoints: pointIds.slice(6, 9), closed: false },
    { kind: 'circle', center: pointIds[9], normal: [0, 0, 1], radius: 2 },
    {
      kind: 'extrude-surface',
      profile: pointIds.slice(10, 14),
      vector: [0, 0, 3],
    },
    {
      kind: 'loft-surface',
      sections: [pointIds.slice(14, 17), pointIds.slice(17, 20)],
    },
    {
      kind: 'sweep-surface',
      profile: pointIds.slice(20, 23),
      path: pointIds.slice(23, 27),
    },
    {
      kind: 'patch-surface',
      boundaries: [
        pointIds.slice(27, 29),
        pointIds.slice(29, 31),
        pointIds.slice(31, 33),
        pointIds.slice(33, 35),
      ],
    },
    {
      kind: 'mesh',
      positionsBase64: encodeFloat32(MESH_POSITIONS),
      indicesBase64: encodeUint32(MESH_INDICES),
    },
  ]
  const objectsResponse = await postJson('/api/geo/objects/batch', {
    objects: objectSpecs,
  })
  expect(objectsResponse.status === 200, 'API 批量创建曲线/曲面/网格', String(objectsResponse.status))
  const objectIds = Array.isArray(objectsResponse.json?.ids) ? objectsResponse.json.ids : []
  expect(objectIds.length === 9, '对象批次返回 9 个 id', String(objectIds.length))
  const [
    lineId,
    polylineId,
    splineId,
    circleId,
    extrudeId,
    loftId,
    sweepId,
    patchId,
    meshId,
  ] = objectIds
  expect(
    [lineId, polylineId, splineId, circleId, extrudeId, loftId, sweepId, patchId, meshId].every(
      (id) => typeof id === 'string' && id !== '',
    ),
    '直线/折线/样条/圆/拉伸/放样/扫掠/patch/网格 id 可取',
  )

  const twoPointPolyline = await postJson('/api/geo/objects', {
    kind: 'polyline',
    points: [pointIds[0], pointIds[1]],
    closed: false,
  })
  expect(twoPointPolyline.status === 200, 'API 创建 2 点折线（删除下限用例）', String(twoPointPolyline.status))

  const trimmedCurve = await postJson('/api/geo/objects', {
    kind: 'trimmed-curve',
    source: circleId,
    start: 0.1,
    end: 0.5,
  })
  expect(trimmedCurve.status === 200, 'API 创建修剪曲线（源链只读用例）', String(trimmedCurve.status))
  const trimmedId = trimmedCurve.json?.id

  const totalObjects = 35 + 9 + 2
  expect(totalObjects === 46, '夹具对象总数 46', String(totalObjects))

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
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const cp = () => page.evaluate(() => window.__cad3dGeo.controlPoints())
  const historyDepth = async () => (await geoState()).history.depth
  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(
    async () => (await geoState()).document.objects.length === totalObjects,
    'UI 同步 46 个对象',
  )
  expect(true, '页面加载并同步夹具（46 对象）')
  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setView('top')
  })
  await wait(500)

  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ?? null,
      id,
    )
  const pointPosition = async (id) => (await objectOf(id))?.point ?? null
  const selectionIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const select = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const selectMany = (ids) => page.evaluate((list) => window.__cad3dGeo.selectMany(list), ids)
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const statusText = (commandId) =>
    page
      .locator(`.bio-status-item[data-command="${commandId}"]`)
      .innerText()
      .then((text) => text.trim())
      .catch(() => '')
  const panelChip = (role) =>
    page.locator(`[data-role="${role}"]`).first().innerText().then((text) => text.trim()).catch(() => '')
  const panelSection = (role) =>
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
  const clickCommand = async (commandId) => {
    const button = page
      .locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
      .first()
    await button.waitFor({ state: 'visible', timeout: 15000 })
    await button.click()
    await wait(260)
  }
  const waitCommandEnabled = async (commandId, label) => {
    const button = page
      .locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
      .first()
    await waitUntil(
      async () => (await button.getAttribute('aria-disabled')) !== 'true',
      `${label}按钮可用`,
    )
  }
  const runCommandLine = (text) =>
    page.evaluate((value) => window.__cad3dGeo.commandLine.run(value), text)

  /* ───────── ③ 命令组与初始状态 ───────── */
  const cpButtons = page.locator('.bio-shell-ribbon-button[data-command^="cad3d.controlpoints."]')
  expect((await cpButtons.count()) === 5, '「控制点」命令组注册 5 个命令', String(await cpButtons.count()))
  expect(
    (await page.locator('[role="group"][aria-label="控制点"]').count()) >= 1,
    '功能区存在「控制点」分组',
  )
  expect((await statusText('cad3d.controlpoints.toggle')) === '控制点：关', '初始状态栏「控制点：关」')
  const initialCp = await cp()
  expect(initialCp.enabled === false, '初始控制点模式关闭')
  expect(initialCp.overlay?.markerCount === 0, '关闭时不画控制点标记', String(initialCp.overlay?.markerCount))
  expect((await panelChip('geo-controlpoints-state')) === '控制点：关', '面板初始「控制点：关」')

  /* ───────── ④ PointsOn：折线控制网 + 面板 ───────── */
  await select(polylineId)
  await waitCommandEnabled('cad3d.controlpoints.on', '打开控制点')
  await clickCommand('cad3d.controlpoints.on')
  const onState = await waitUntil(async () => {
    const value = await cp()
    return value.enabled === true && value.overlay?.markerCount === 4 ? value : null
  }, 'PointsOn 显示折线 4 个控制点')
  expect(onState.enabled === true, 'PointsOn 后模式开启')
  expect((await statusText('cad3d.controlpoints.toggle')) === '控制点：开', '状态栏「控制点：开」')
  expect(onState.overlay.enabled === true, '覆盖层 enabled = true')
  expect(
    onState.overlay.objectIds.includes(polylineId),
    '覆盖层焦点包含选中的 polyline',
    JSON.stringify(onState.overlay.objectIds),
  )
  expect(onState.overlay.pointCount === 4, '折线控制点 4 个', String(onState.overlay.pointCount))
  expect(onState.overlay.segmentCount === 3, '折线控制多边形 3 段', String(onState.overlay.segmentCount))
  expect(onState.overlay.groupCount === 1, '折线控制点 1 组', String(onState.overlay.groupCount))
  const panelChipText = await panelChip('geo-controlpoints-state')
  expect(panelChipText.includes('4 点'), '面板状态显示 4 点', panelChipText)
  expect(panelChipText.includes('可增删'), '面板状态显示可增删', panelChipText)
  const panelText = await panelSection('geo-controlpoints')
  expect(panelText.includes('顶点'), '面板属性区列出「顶点」组', panelText)
  expect(
    (await page.locator('[data-role="geo-controlpoints"]').first().getAttribute('data-cp-points')) === '4',
    '面板 data-cp-points = 4',
  )
  expect(
    (await page.locator('[data-role="geo-controlpoints"]').first().getAttribute('data-cp-editable')) ===
      'true',
    '面板 data-cp-editable = true',
  )
  await screenshot('p205-01-points-on-polyline.png')

  /* ───────── ⑤ 点选控制点：底层点对象被选中，控制网不消失 ───────── */
  const anchorPointId = pointIds[5]
  let anchorTarget = await project(anchorPointId)
  expect(anchorTarget !== null, '控制点可投影到页面坐标')
  // Gumball 是固定 80px 屏幕尺寸，缩放到对象中心时可能盖住远处的控制点。
  // 在控制点位置滚轮放大，直到该像素不再落在手柄命中区，再发真实点击。
  let gumballHitAtAnchor = null
  for (let attempt = 0; attempt < 12; attempt += 1) {
    gumballHitAtAnchor = await page.evaluate(
      ([x, y]) => window.__cad3dGeo.gumballHitAt(x, y),
      [anchorTarget.x, anchorTarget.y],
    )
    if (gumballHitAtAnchor === null) break
    await page.mouse.move(anchorTarget.x, anchorTarget.y)
    await page.mouse.wheel(0, -420)
    await wait(140)
    anchorTarget = await project(anchorPointId)
    if (anchorTarget === null) break
  }
  expect(anchorTarget !== null, '缩放后控制点仍可投影')
  expect(gumballHitAtAnchor === null, '控制点位置没有 Gumball 手柄遮挡（真实点击可命中点）')
  await page.mouse.move((anchorTarget?.x ?? 0) + 24, (anchorTarget?.y ?? 0) + 24, { steps: 2 })
  await wait(80)
  await page.mouse.move(anchorTarget?.x ?? 0, anchorTarget?.y ?? 0, { steps: 3 })
  await wait(100)
  await page.mouse.click(anchorTarget?.x ?? 0, anchorTarget?.y ?? 0)
  await wait(320)
  const afterClickSelection = await selectionIds()
  expect(
    afterClickSelection.length === 1 && afterClickSelection[0] === anchorPointId,
    '单击控制点标记选中底层 pt 对象',
    JSON.stringify(afterClickSelection),
  )
  const afterClickCp = await cp()
  expect(
    afterClickCp.overlay.objectIds.includes(polylineId),
    '选中控制点后折线控制网仍在（引用该点的对象继续显示）',
    JSON.stringify(afterClickCp.overlay.objectIds),
  )
  expect(afterClickCp.overlay.markerCount === 4, '选中控制点后 4 个标记仍显示')
  expect(afterClickCp.focus?.pointIndex === 3, '焦点解析到控制点序号 3', String(afterClickCp.focus?.pointIndex))
  await screenshot('p205-02-control-point-selected.png')

  /* ───────── ⑥ 拖拽控制点：曲线随动 + 一条 undo ───────── */
  const beforeDrag = await pointPosition(anchorPointId)
  const beforeDragPolyline = (await objectOf(polylineId)).points
  const depthBeforeDrag = await historyDepth()
  const gumballInfo = await waitUntil(async () => {
    const value = await page.evaluate(() => window.__cad3dGeo.gumball())
    return value?.axes?.y !== null ? value : null
  }, 'Gumball 出现')
  expect(gumballInfo.visible === true, '选中控制点后显示 Gumball')
  const center = gumballInfo.center
  const yAxis = gumballInfo.axes.y
  const yLength = Math.hypot(yAxis.x - center.x, yAxis.y - center.y)
  expect(yLength > 10, 'Gumball Y 轴屏幕长度可拖拽', String(yLength))
  const shaft = {
    x: center.x + (yAxis.x - center.x) * 0.55,
    y: center.y + (yAxis.y - center.y) * 0.55,
  }
  await page.mouse.move(shaft.x, shaft.y)
  await page.mouse.down()
  await page.mouse.move(
    shaft.x + ((yAxis.x - center.x) / yLength) * 90,
    shaft.y + ((yAxis.y - center.y) / yLength) * 90,
    { steps: 10 },
  )
  await wait(120)
  await page.mouse.up()
  await wait(420)
  const afterDrag = await pointPosition(anchorPointId)
  expect(
    Array.isArray(afterDrag) && Math.abs(afterDrag[1] - beforeDrag[1]) > 0.2,
    '拖拽 Gumball Y 轴后控制点坐标改变',
    JSON.stringify({ beforeDrag, afterDrag }),
  )
  const afterDragPolyline = (await objectOf(polylineId)).points
  expect(
    afterDragPolyline.length === beforeDragPolyline.length &&
      afterDragPolyline[3] === anchorPointId,
    '折线仍引用同一个被拖拽的点',
  )
  expect((await historyDepth()) === depthBeforeDrag + 1, '拖拽提交恰好一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await wait(360)
  const restored = await pointPosition(anchorPointId)
  expect(
    Math.abs(restored[1] - beforeDrag[1]) < 1e-9,
    'undo 后控制点回到原位',
    JSON.stringify({ beforeDrag, restored }),
  )
  expect((await historyDepth()) === depthBeforeDrag, 'undo 后历史深度回退')
  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setView('top')
  })
  await wait(400)

  /* ───────── ⑦ 非法类型拒绝（原文原因） ───────── */
  await select(circleId)
  await wait(200)
  const circleCp = await cp()
  expect(circleCp.panel.editable === false, '圆选中时面板标记不可增删')
  expect(/真 NURBS|半径不是控制点/.test(circleCp.panel.reason), '圆不可增删原因指向真 NURBS/半径', circleCp.panel.reason)
  const circlePanelText = await panelSection('geo-controlpoints')
  expect(/真 NURBS|半径/.test(circlePanelText), '面板属性区显示圆不可增删原因', circlePanelText)
  const circleInsert = await runCommandLine('cad3d.controlpoints.insert')
  expect(circleInsert.ok === false, '圆插入控制点命令被拒', JSON.stringify(circleInsert))
  expect(/真 NURBS|半径/.test(String(circleInsert.output)), '拒绝原文包含原因', String(circleInsert.output))
  expect(/真 NURBS|半径/.test(await toasts()), 'toast 显示圆拒绝原因', await toasts())

  await select(lineId)
  await wait(200)
  const lineInsert = await runCommandLine('cad3d.controlpoints.insert')
  expect(lineInsert.ok === false, '直线插入控制点命令被拒')
  expect(/直线/.test(String(lineInsert.output)), '直线拒绝原因包含「直线」', String(lineInsert.output))

  await select(meshId)
  await wait(200)
  const meshCp = await cp()
  expect(/网格/.test(meshCp.panel.reason), '网格选中时面板给「网格」原因', meshCp.panel.reason)
  expect(meshCp.overlay.markerCount === 0, '网格不显示控制点标记', String(meshCp.overlay.markerCount))

  await select(trimmedId)
  await wait(200)
  const trimmedCp = await cp()
  expect(/只读/.test(trimmedCp.panel.reason), '修剪曲线控制点只读并给原因', trimmedCp.panel.reason)
  expect(trimmedCp.overlay.markerCount === 1, '修剪曲线显示源圆圆心 1 个只读控制点', String(trimmedCp.overlay.markerCount))
  await screenshot('p205-03-source-chain-readonly.png')

  /* ───────── ⑧ 插入控制点（polyline / spline / loft / patch） ───────── */
  await select(polylineId)
  await wait(220)
  const insertDepth = await historyDepth()
  await waitCommandEnabled('cad3d.controlpoints.insert', '插入控制点')
  await clickCommand('cad3d.controlpoints.insert')
  const polylineAfterInsert = await waitUntil(async () => {
    const object = await objectOf(polylineId)
    return object?.points?.length === 5 ? object : null
  }, '折线插入后 5 个顶点')
  expect(polylineAfterInsert.points.length === 5, '折线插入控制点后 5 点')
  const insertedPointId = polylineAfterInsert.points[1]
  expect(insertedPointId !== pointIds[3], '插入的是新点 id', String(insertedPointId))
  const insertedPoint = await objectOf(insertedPointId)
  expect(insertedPoint?.kind === 'point', '新控制点是点对象')
  expect(
    Math.abs(insertedPoint.point[0] - 9) < 1e-9 && Math.abs(insertedPoint.point[1] - 1) < 1e-9,
    '插入点 = 相邻两点中点 (9,1,0)',
    JSON.stringify(insertedPoint?.point),
  )
  expect((await historyDepth()) === insertDepth + 1, '插入控制点只占一条 undo')
  const insertSelection = await selectionIds()
  expect(insertSelection.length === 1 && insertSelection[0] === insertedPointId, '插入后选中新控制点', JSON.stringify(insertSelection))
  await screenshot('p205-04-polyline-insert.png')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await wait(360)
  expect((await objectOf(polylineId)).points.length === 4, 'undo 后折线回到 4 点')
  expect((await objectOf(insertedPointId)) === null, 'undo 后新点对象移除')
  expect((await historyDepth()) === insertDepth, 'undo 后历史深度回退')

  await select(splineId)
  await wait(220)
  const splineDepth = await historyDepth()
  await clickCommand('cad3d.controlpoints.insert')
  const splineAfterInsert = await waitUntil(async () => {
    const object = await objectOf(splineId)
    return object?.fitPoints?.length === 4 ? object : null
  }, '样条插入后 4 个拟合点')
  expect(splineAfterInsert.fitPoints.length === 4, '样条插入控制点后 4 个拟合点')
  const splineInserted = await objectOf(splineAfterInsert.fitPoints[1])
  expect(
    Math.abs(splineInserted.point[0] - 1.5) < 1e-9 && Math.abs(splineInserted.point[1] - 7) < 1e-9,
    '样条插入点 = 拟合点 0/1 中点 (1.5,7,0)',
    JSON.stringify(splineInserted.point),
  )
  expect((await historyDepth()) === splineDepth + 1, '样条插入只占一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await wait(360)
  expect((await objectOf(splineId)).fitPoints.length === 3, 'undo 后样条回到 3 个拟合点')

  await select(loftId)
  await wait(260)
  const loftCp = await cp()
  expect(loftCp.overlay.groupCount === 2, '放样显示 2 个截面组', String(loftCp.overlay.groupCount))
  expect(loftCp.overlay.pointCount === 6, '放样 6 个控制点', String(loftCp.overlay.pointCount))
  expect(loftCp.overlay.segmentCount === 9, '放样控制网 9 段（组内 + 组间）', String(loftCp.overlay.segmentCount))
  const loftDepth = await historyDepth()
  await clickCommand('cad3d.controlpoints.insert')
  const loftAfterInsert = await waitUntil(async () => {
    const object = await objectOf(loftId)
    return object?.sections?.every((section) => section.length === 4) ? object : null
  }, '放样所有截面同步插入')
  expect(
    loftAfterInsert.sections.every((section) => section.length === 4),
    '放样所有截面同序号插入（2×4 点）',
    JSON.stringify(loftAfterInsert.sections.map((section) => section.length)),
  )
  expect((await historyDepth()) === loftDepth + 1, '放样同步插入只占一条 undo')
  const loftNewPointId = loftAfterInsert.sections[0][1]
  expect((await selectionIds())[0] === loftNewPointId, '放样插入后选中当前截面新点')
  await screenshot('p205-05-loft-insert.png')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await wait(360)
  const loftRestored = await objectOf(loftId)
  expect(loftRestored.sections.every((section) => section.length === 3), 'undo 后放样回到 2×3 点')

  await select(patchId)
  await wait(260)
  const patchCp = await cp()
  expect(patchCp.overlay.groupCount === 4, 'patch 显示 4 条边界组', String(patchCp.overlay.groupCount))
  expect(patchCp.overlay.pointCount === 8, 'patch 8 个控制点', String(patchCp.overlay.pointCount))
  const patchDepth = await historyDepth()
  await clickCommand('cad3d.controlpoints.insert')
  const patchAfterInsert = await waitUntil(async () => {
    const object = await objectOf(patchId)
    return object?.boundaries?.[0]?.length === 3 ? object : null
  }, 'patch 边界插入控制点')
  expect(
    patchAfterInsert.boundaries[0].length === 3 &&
      patchAfterInsert.boundaries.slice(1).every((boundary) => boundary.length === 2),
    'patch 只给第 1 条边界加点，其余边界不变',
  )
  expect((await historyDepth()) === patchDepth + 1, 'patch 插入只占一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await wait(360)
  expect((await objectOf(patchId)).boundaries[0].length === 2, 'undo 后 patch 边界回到 2 点')

  /* ───────── ⑨ 删除控制点：邻点选中 + 最小点数拒绝 ───────── */
  await select(pointIds[3])
  await wait(260)
  const deleteDepth = await historyDepth()
  await waitCommandEnabled('cad3d.controlpoints.delete', '删除控制点')
  await clickCommand('cad3d.controlpoints.delete')
  const polylineAfterDelete = await waitUntil(async () => {
    const object = await objectOf(polylineId)
    return object?.points?.length === 3 ? object : null
  }, '折线删除控制点后 3 点')
  expect(polylineAfterDelete.points.length === 3, '折线删除控制点后 3 点')
  expect((await objectOf(pointIds[3])) === null, '孤立控制点点对象一并删除')
  expect((await historyDepth()) === deleteDepth + 1, '删除控制点只占一条 undo')
  const deleteSelection = await selectionIds()
  expect(
    deleteSelection.length === 1 && deleteSelection[0] === pointIds[4],
    '删除后选中相邻控制点',
    JSON.stringify(deleteSelection),
  )
  await screenshot('p205-06-polyline-delete.png')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await wait(360)
  expect((await objectOf(polylineId)).points.length === 4, 'undo 后折线回到 4 点')
  expect((await objectOf(pointIds[3]))?.kind === 'point', 'undo 后被删点对象恢复')

  const twoPointId = twoPointPolyline.json?.id
  // 同时选中对象与控制点：点被直线共享（pt-1），只选点时焦点会落到文档顺序
  // 更靠前的直线上；对象 + 控制点多选以对象为准。
  await selectMany([twoPointId, pointIds[0]])
  await wait(260)
  const minDeleteDepth = await historyDepth()
  const minDelete = await runCommandLine('cad3d.controlpoints.delete')
  await wait(320)
  expect(minDelete.ok === true && minDelete.executed === true, '删除命令本身已派发（由纯函数拒绝写入）')
  expect(/至少 2 点/.test(await toasts()), '删除下限原文包含「至少 2 点」', await toasts())
  expect((await historyDepth()) === minDeleteDepth, '删除被拒时零写入（历史深度不变）')
  expect((await objectOf(twoPointId)).points.length === 2, '删除被拒时 2 点折线不变')

  /* ───────── ⑩ 隐藏/锁定不显示控制点 ───────── */
  await selectMany([polylineId, splineId])
  await wait(260)
  await page.evaluate(
    (id) => window.__cad3dGeo.session.update(id, { style: { visible: false } }),
    polylineId,
  )
  await wait(360)
  const hiddenCp = await cp()
  expect(
    hiddenCp.overlay.objectIds.includes(splineId) && !hiddenCp.overlay.objectIds.includes(polylineId),
    '隐藏对象不出现在控制点焦点里',
    JSON.stringify(hiddenCp.overlay.objectIds),
  )
  expect(hiddenCp.overlay.markerCount === 3, '隐藏 polyline 后只剩样条 3 个标记', String(hiddenCp.overlay.markerCount))
  await page.evaluate(
    (id) => window.__cad3dGeo.session.update(id, { style: { visible: true } }),
    polylineId,
  )
  await wait(300)

  await selectMany([polylineId, splineId])
  await wait(260)
  await page.evaluate(
    (id) => window.__cad3dGeo.session.update(id, { style: { locked: true } }),
    polylineId,
  )
  await wait(360)
  const lockedCp = await cp()
  expect(
    lockedCp.overlay.objectIds.includes(splineId) && !lockedCp.overlay.objectIds.includes(polylineId),
    '锁定对象不出现在控制点焦点里',
    JSON.stringify(lockedCp.overlay.objectIds),
  )
  await page.evaluate(
    (id) => window.__cad3dGeo.session.update(id, { style: { locked: false } }),
    polylineId,
  )
  await wait(300)
  await screenshot('p205-07-visibility-lock.png')

  /* ───────── ⑪ PointsOff：覆盖层消失 ───────── */
  await select(polylineId)
  await wait(220)
  await clickCommand('cad3d.controlpoints.off')
  const offState = await waitUntil(async () => {
    const value = await cp()
    return value.enabled === false ? value : null
  }, 'PointsOff 关闭模式')
  expect(offState.enabled === false, 'PointsOff 后模式关闭')
  expect((await statusText('cad3d.controlpoints.toggle')) === '控制点：关', '状态栏回到「控制点：关」')
  expect(offState.overlay.markerCount === 0, 'PointsOff 后控制点标记消失', String(offState.overlay.markerCount))
  expect(offState.overlay.segmentCount === 0, 'PointsOff 后控制网消失', String(offState.overlay.segmentCount))
  expect((await panelChip('geo-controlpoints-state')) === '控制点：关', '面板回到「控制点：关」')
  await screenshot('p205-08-points-off.png')

  /* ───────── ⑫ 控制台/原生对话框 ───────── */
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
  '# P205 控制点（阶段 A）真机验收日志',
  `时间：${new Date().toISOString()}`,
  `端口：${PORT}（BIO_PROFILE=arch-scheme）`,
  `结果：${failed === 0 && fatal === null ? 'PASS' : 'FAIL'}（${passed} / ${checks.length}）`,
  '',
  ...checks.map((check) => `${check.pass ? 'PASS' : 'FAIL'} ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`),
]
if (fatal !== null) lines.push('', `FATAL：${fatal}`)
writeFileSync(LOG_PATH, `${lines.join('\n')}\n`)
console.log(`\n${failed === 0 && fatal === null ? 'PASS' : 'FAIL'} ${passed} / ${checks.length}`)
if (fatal !== null) console.error(fatal)
process.exit(failed === 0 && fatal === null ? 0 : 1)
