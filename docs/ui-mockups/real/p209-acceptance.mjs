/**
 * P209 真机验收：NURBS 曲线 UI（阶段 B；创建/显示/控制点/权重编辑/撤销）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p209-acceptance.mjs
 *
 * 自起演示服务（端口 5272，隔离 /tmp/p209-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 3 个点；(0,0,0) / (2,3,0) / (4,0,0)；
 *  ② 真实鼠标点选 3 个极点 → Enter → 对话框 data-geo-dialog="nurbs"；
 *     非法次数（5）与周期勾选内联报错；degree=2 创建成功，一条 undo；
 *  ③ 视口/属性面板：类型「NURBS 曲线」、次数 2、极点 3、非有理/开放；采样 65 点；
 *  ④ 控制点模式：3 个极点、2 段控制多边形、不可增删且原因指向节点插入；
 *  ⑤ 拖中间极点（Gumball）：点移动、曲线采样随动、一条 undo；
 *  ⑥ 权重 1 → 0.5：对话框 weight 默认 1、非法 0 内联报错、提交后 weights
 *     [1,0.5,1]、曲线变化、一条 undo；
 *  ⑦ 内核：curveSession.projectPointToCurve 走 /api/geo/curve kind=nurbs 分支；
 *  ⑧ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 /tmp/p209-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P209_PORT ?? 5272)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p209-arch-data'
const WORKSPACE_DIR = '/tmp/p209-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p209-verify-log.txt')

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
  [2, 3, 0],
  [4, 0, 0],
]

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

  /* ───────── ① API 造 3 个点 ───────── */
  const pointsResponse = await postJson('/api/geo/objects/batch', {
    objects: POINTS.map((point) => ({ kind: 'point', point })),
  })
  expect(pointsResponse.status === 200, 'API 批量创建 3 个点', String(pointsResponse.status))
  const pointIds = (pointsResponse.json?.document?.objects ?? [])
    .filter((object) => object?.kind === 'point')
    .map((object) => object.id)
  expect(pointIds.length === 3, '点位对象数量 = 3', String(pointIds.length))

  /* ───────── ② 打开页面并同步夹具 ───────── */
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
  const historyDepth = async () => (await geoState()).history.depth
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ??
        null,
      id,
    )
  const pointPosition = async (id) => (await objectOf(id))?.point ?? null
  const select = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const selectMany = (ids) =>
    page.evaluate((list) => window.__cad3dGeo.selectMany(list), ids)
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const nurbs = (id) => page.evaluate((objectId) => window.__cad3dGeo.nurbs(objectId), id)
  const controlPoints = () => page.evaluate(() => window.__cad3dGeo.controlPoints())
  const panelText = () =>
    page.locator('.bio-geo-props').first().innerText().then((text) => text.trim()).catch(() => '')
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
  const clickCommand = async (commandId) => {
    const button = page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`).first()
    await button.waitFor({ state: 'visible', timeout: 15000 })
    await button.click()
    await wait(260)
  }
  const waitCommandEnabled = async (commandId, label) => {
    const button = page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`).first()
    await waitUntil(
      async () => (await button.getAttribute('aria-disabled')) !== 'true',
      label,
    )
  }
  const runCommandLine = (text) =>
    page.evaluate((value) => window.__cad3dGeo.commandLine.run(value), text)
  const fillDialog = async (dialog, values) => {
    for (const [param, value] of Object.entries(values)) {
      await page
        .locator(`[data-geo-dialog="${dialog}"] [data-geo-param="${param}"]`)
        .fill(String(value))
    }
  }
  const submitDialog = async (dialog, { waitClose = true } = {}) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    if (waitClose) {
      await page.waitForSelector(`[data-geo-dialog="${dialog}"]`, {
        state: 'detached',
        timeout: 120000,
      })
    }
  }
  const dialogError = () =>
    page.evaluate(
      () =>
        document.querySelector('[data-geo-dialog] .bio-geo-inline-error')?.textContent ?? '',
    )

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(
    async () => (await geoState()).document.objects.length === 3,
    'UI 同步 3 个点',
  )
  expect(true, '页面加载并同步夹具（3 个点）')
  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setView('top')
  })
  await wait(500)
  const depthBeforeCreate = await historyDepth()

  /* ───────── ③ 命令 + 真实点选 3 个极点 ───────── */
  await waitCommandEnabled('cad3d.geo.nurbs', '「控制点曲线…」可用')
  await clickCommand('cad3d.geo.nurbs')
  const pickState = await page.evaluate(() => window.__cad3dGeo.geoPick())
  expect(pickState.mode === 'nurbs' && pickState.active === true, '进入 NURBS 极点拾取模式', JSON.stringify(pickState))

  for (const pointId of pointIds) {
    const target = await project(pointId)
    if (target === null) throw new Error(`点 ${pointId} 不能投影到页面`)
    await page.mouse.move(target.x, target.y, { steps: 2 })
    await wait(70)
    await page.mouse.click(target.x, target.y)
    await wait(150)
  }
  const afterPicks = await page.evaluate(() => window.__cad3dGeo.geoPick())
  expect(Array.isArray(afterPicks.picked) && afterPicks.picked.length === 3, '真实鼠标点选 3 个极点', JSON.stringify(afterPicks.picked))

  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-geo-dialog="nurbs"]', { timeout: 30000 })
  expect(
    (await page.locator('[data-geo-dialog="nurbs"] [data-geo-param="degree"]').inputValue()) === '2',
    '次数默认 2',
  )
  expect(
    (await page.locator('[data-geo-dialog="nurbs"] [data-geo-param="periodic"]').isChecked()) ===
      false,
    '周期默认关闭',
  )
  expect(
    (await page.locator('[data-geo-dialog="nurbs"] [data-geo-param="periodic"]').count()) === 1,
    '对话框暴露 periodic 选项',
  )
  await screenshot('p209-01-nurbs-dialog.png')

  // 非法次数：极点为 3 时上限 min(3, 3-1)=2。
  await fillDialog('nurbs', { degree: '5' })
  await submitDialog('nurbs', { waitClose: false })
  const degreeError = await waitUntil(
    async () => {
      const text = await dialogError()
      return /1\.\.2/.test(text) ? text : null
    },
    '非法次数内联报错',
    15000,
  )
  expect(/1\.\.2/.test(degreeError), '非法次数给出内联原文', degreeError)
  expect(
    (await page.locator('[data-geo-dialog="nurbs"]').count()) === 1,
    '非法次数时对话框保持打开',
  )
  expect(
    (await geoState()).document.objects.filter((object) => object.kind === 'nurbs-curve').length ===
      0,
    '非法次数零写入',
  )

  // 周期勾选：本阶段明确拒绝（不发请求）。
  await fillDialog('nurbs', { degree: '2' })
  await page.locator('[data-geo-dialog="nurbs"] [data-geo-param="periodic"]').check()
  await submitDialog('nurbs', { waitClose: false })
  const periodicError = await waitUntil(
    async () => {
      const text = await dialogError()
      return /周期/.test(text) ? text : null
    },
    '周期勾选内联报错',
    15000,
  )
  expect(/开放/.test(periodicError), '周期勾选给出“本阶段只支持开放”原文', periodicError)
  await page.locator('[data-geo-dialog="nurbs"] [data-geo-param="periodic"]').uncheck()
  await wait(120)

  await fillDialog('nurbs', { degree: '2' })
  await submitDialog('nurbs')
  const created = await waitUntil(async () => {
    const state = await geoState()
    return state.document.objects.find((object) => object.kind === 'nurbs-curve') ?? null
  }, 'NURBS 曲线写入文档')
  const nurbsId = created.id
  expect(created.degree === 2, '文档 degree=2', String(created.degree))
  expect(created.periodic === false, '文档 periodic=false', String(created.periodic))
  expect(
    JSON.stringify(created.controlPoints) === JSON.stringify(pointIds),
    '文档 controlPoints 按点选顺序保存',
    JSON.stringify(created.controlPoints),
  )
  expect(JSON.stringify(created.knots) === '[0,1]', 'clamped knots = [0,1]', JSON.stringify(created.knots))
  expect(
    JSON.stringify(created.multiplicities) === '[3,3]',
    'clamped mults = [3,3]',
    JSON.stringify(created.multiplicities),
  )
  expect(created.weights === undefined, '缺省非有理（无 weights）')
  expect((await historyDepth()) === depthBeforeCreate + 1, '创建恰好一条 undo')
  const selectedAfterCreate = await page.evaluate(() => window.__cad3dGeo.selectedIds())
  expect(selectedAfterCreate.length === 1 && selectedAfterCreate[0] === nurbsId, '创建后选中新曲线', JSON.stringify(selectedAfterCreate))
  await screenshot('p209-02-nurbs-created.png')

  /* ───────── ④ 显示/面板/采样 ───────── */
  const nurbsInfo = await nurbs(nurbsId)
  expect(nurbsInfo !== null, '调试钩子可读到 NURBS 曲线')
  expect(nurbsInfo.summary.kindLabel === 'NURBS 曲线', '类型「NURBS 曲线」', nurbsInfo.summary.kindLabel)
  expect(nurbsInfo.summary.degree === 2, '面板次数 2', String(nurbsInfo.summary.degree))
  expect(nurbsInfo.summary.poleCount === 3, '面板极点 3', String(nurbsInfo.summary.poleCount))
  expect(nurbsInfo.summary.rational === false, '面板标记非有理')
  expect(nurbsInfo.summary.periodic === false, '面板标记开放')
  expect(nurbsInfo.sample.points.length === 65, '显示采样 65 点（64 段）', String(nurbsInfo.sample.points.length))
  const drawnCurves = await page.evaluate(() => window.__cad3dGeo.drawnCurves())
  expect(
    drawnCurves !== null && drawnCurves.ids.includes(nurbsId),
    '视口绘制层包含 NURBS 曲线',
    JSON.stringify(drawnCurves),
  )
  expect(
    drawnCurves !== null && drawnCurves.kinds.includes('nurbs-curve'),
    '绘制层曲线 kind=nurbs-curve',
    JSON.stringify(drawnCurves?.kinds),
  )
  expect(nurbsInfo.groups.length === 1 && nurbsInfo.groups[0].pointIds.length === 3, '控制点组 = 3 个极点')
  expect(nurbsInfo.netSegments.length === 2, '控制多边形 2 段', String(nurbsInfo.netSegments.length))
  const propsText = await panelText()
  expect(/NURBS 曲线/.test(propsText), '属性面板显示类型', propsText.slice(0, 160))
  expect(/次数/.test(propsText) && /极点/.test(propsText) && /有理/.test(propsText), '属性面板显示次数/极点/有理')
  expect(/3 个/.test(propsText), '属性面板显示极点数量', propsText.slice(0, 200))

  /* ───────── ⑤ 控制点模式：极点 + 多边形，不可增删 ───────── */
  await select(nurbsId)
  await waitCommandEnabled('cad3d.controlpoints.on', '「打开控制点」可用')
  await clickCommand('cad3d.controlpoints.on')
  const cpState = await waitUntil(async () => {
    const value = await controlPoints()
    return value.enabled === true && value.overlay?.markerCount === 3 ? value : null
  }, '控制点模式显示 3 个极点')
  expect(cpState.overlay.segmentCount === 2, '控制网 2 段', String(cpState.overlay.segmentCount))
  expect(cpState.overlay.groupCount === 1, '控制点 1 组', String(cpState.overlay.groupCount))
  expect(cpState.overlay.pointCount === 3, '控制点 3 个', String(cpState.overlay.pointCount))
  expect(cpState.panel.editable === false, 'NURBS 极点标记不可增删')
  expect(/节点插入|knots\/mults/.test(cpState.panel.reason), '不可增删原因指向节点插入', cpState.panel.reason)
  const cpPanelChip = await panelChip('geo-controlpoints-state')
  expect(/3 点/.test(cpPanelChip) && /不可增删/.test(cpPanelChip), '面板状态显示 3 点/不可增删', cpPanelChip)
  expect(
    (await page.locator('[data-role="geo-controlpoints"]').first().getAttribute('data-cp-points')) ===
      '3',
    '面板 data-cp-points = 3',
  )
  expect(
    (await page.locator('[data-role="geo-controlpoints"]').first().getAttribute('data-cp-editable')) ===
      'false',
    '面板 data-cp-editable = false',
  )
  await screenshot('p209-03-nurbs-controlpoints.png')

  /* ───────── ⑥ 拖中间极点：曲线随动 + 一条 undo ───────── */
  const middlePointId = pointIds[1]
  const beforeDrag = await pointPosition(middlePointId)
  const beforeDragSample = (await nurbs(nurbsId)).sample.points[32]
  const depthBeforeDrag = await historyDepth()
  await select(middlePointId)
  await wait(260)
  const gumballInfo = await waitUntil(async () => {
    const value = await page.evaluate(() => window.__cad3dGeo.gumball())
    return value?.axes?.y !== null || value?.axes?.x !== null ? value : null
  }, 'Gumball 出现')
  expect(gumballInfo.visible === true, '选中极点后显示 Gumball')
  const center = gumballInfo.center
  const axis = gumballInfo.axes.y ?? gumballInfo.axes.x
  const axisLength = Math.hypot(axis.x - center.x, axis.y - center.y)
  expect(axisLength > 10, 'Gumball 轴屏幕长度可拖拽', String(axisLength))
  const shaft = {
    x: center.x + (axis.x - center.x) * 0.55,
    y: center.y + (axis.y - center.y) * 0.55,
  }
  await page.mouse.move(shaft.x, shaft.y)
  await page.mouse.down()
  await page.mouse.move(
    shaft.x + ((axis.x - center.x) / axisLength) * 90,
    shaft.y + ((axis.y - center.y) / axisLength) * 90,
    { steps: 10 },
  )
  await wait(120)
  await page.mouse.up()
  await wait(420)
  const afterDrag = await pointPosition(middlePointId)
  const movedDistance = Math.hypot(
    afterDrag[0] - beforeDrag[0],
    afterDrag[1] - beforeDrag[1],
    afterDrag[2] - beforeDrag[2],
  )
  expect(movedDistance > 0.2, '拖拽后中间极点坐标改变', movedDistance.toFixed(3))
  const afterDragSample = (await nurbs(nurbsId)).sample.points[32]
  const curveChanged = Math.hypot(
    afterDragSample[0] - beforeDragSample[0],
    afterDragSample[1] - beforeDragSample[1],
    afterDragSample[2] - beforeDragSample[2],
  )
  expect(curveChanged > 0.05, '拖拽极点后曲线采样随动', curveChanged.toFixed(3))
  expect((await historyDepth()) === depthBeforeDrag + 1, '拖拽恰好一条 undo')
  await screenshot('p209-04-nurbs-drag.png')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await wait(360)
  const restored = await pointPosition(middlePointId)
  expect(
    Math.abs(restored[1] - beforeDrag[1]) < 1e-9,
    'undo 后极点回到原位',
    JSON.stringify({ beforeDrag, restored }),
  )
  expect((await historyDepth()) === depthBeforeDrag, '撤 drag 后历史深度回退')

  /* ───────── ⑦ 权重编辑：1 → 0.5，一条 undo ───────── */
  const beforeWeightSample = (await nurbs(nurbsId)).sample.points[32]
  await selectMany([nurbsId, middlePointId])
  await waitCommandEnabled('cad3d.geo.nurbs-weight', '「编辑权重…」可用')
  await clickCommand('cad3d.geo.nurbs-weight')
  await page.waitForSelector('[data-geo-dialog="nurbs-weight"]', { timeout: 30000 })
  expect(
    (await page.locator('[data-geo-dialog="nurbs-weight"] [data-geo-param="weight"]').inputValue()) ===
      '1',
    '权重默认当前值 1',
  )
  await screenshot('p209-05-nurbs-weight-dialog.png')

  const depthBeforeWeight = await historyDepth()
  await fillDialog('nurbs-weight', { weight: '0' })
  await submitDialog('nurbs-weight', { waitClose: false })
  const weightError = await waitUntil(
    async () => {
      const text = await dialogError()
      return /大于 0/.test(text) ? text : null
    },
    '非法权重内联报错',
    15000,
  )
  expect(/大于 0/.test(weightError), '非法权重给出内联原文', weightError)
  expect((await objectOf(nurbsId)).weights === undefined, '非法权重零写入')
  expect((await historyDepth()) === depthBeforeWeight, '非法权重不产生 undo')

  await fillDialog('nurbs-weight', { weight: '0.5' })
  await submitDialog('nurbs-weight')
  const weighted = await waitUntil(async () => {
    const object = await objectOf(nurbsId)
    return Array.isArray(object?.weights) && object.weights[1] === 0.5 ? object : null
  }, '权重 0.5 写入文档')
  expect(JSON.stringify(weighted.weights) === '[1,0.5,1]', '非有理曲线转有理后 weights=[1,0.5,1]', JSON.stringify(weighted.weights))
  expect((await historyDepth()) === depthBeforeWeight + 1, '权重更新恰好一条 undo')
  const weightedInfo = await nurbs(nurbsId)
  expect(weightedInfo.summary.rational === true, '面板转为有理')
  expect(
    JSON.stringify(weightedInfo.summary.weights) === '[1,0.5,1]',
    '属性摘要带权重数组',
    JSON.stringify(weightedInfo.summary.weights),
  )
  const weightedSample = weightedInfo.sample.points[32]
  const weightCurveChanged = Math.hypot(
    weightedSample[0] - beforeWeightSample[0],
    weightedSample[1] - beforeWeightSample[1],
    weightedSample[2] - beforeWeightSample[2],
  )
  expect(weightCurveChanged > 0.01, '权重改变后曲线采样变化', weightCurveChanged.toFixed(3))
  const weightedPanel = await panelText()
  expect(/0\.5/.test(weightedPanel), '属性面板显示权重 0.5', weightedPanel.slice(0, 220))
  await screenshot('p209-06-nurbs-weight.png')

  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await wait(360)
  const afterWeightUndo = await objectOf(nurbsId)
  expect(afterWeightUndo.weights === undefined, 'undo 后回到非有理（weights 移除）')
  expect((await historyDepth()) === depthBeforeWeight, '撤权重后历史深度回退')
  const restoredSample = (await nurbs(nurbsId)).sample.points[32]
  expect(
    Math.hypot(
      restoredSample[0] - beforeWeightSample[0],
      restoredSample[1] - beforeWeightSample[1],
      restoredSample[2] - beforeWeightSample[2],
    ) < 1e-9,
    'undo 后曲线形状回到权重修改前',
  )

  /* ───────── ⑧ 只读信息 + 内核投影（kind=nurbs 分支） ───────── */
  await select(nurbsId)
  await wait(160)
  const infoCommand = await runCommandLine('cad3d.geo.nurbs-info')
  expect(infoCommand.ok === true, 'NURBS 信息命令执行成功', JSON.stringify(infoCommand))
  const infoToast = await toasts()
  expect(/次数 2/.test(infoToast) && /knots \[0,1\]/.test(infoToast) && /mults \[3,3\]/.test(infoToast), '信息提示显示次数/节点/重数', infoToast.slice(-220))

  const projected = await page.evaluate(
    (objectId) => window.__cad3dGeo.curveSession.projectPointToCurve(objectId, [1, 1, 0]),
    nurbsId,
  )
  expect(projected.ok === true, 'NURBS 曲线 ensure 到内核并投影成功', JSON.stringify(projected))
  expect(
    projected.ok === true &&
      Array.isArray(projected.projection?.point) &&
      projected.projection.point.every((value) => Number.isFinite(value)),
    '内核投影返回有限坐标',
  )
  expect(
    projected.ok === true && Number.isFinite(projected.projection?.parameter),
    '内核投影返回曲线参数',
    projected.ok === true ? String(projected.projection.parameter) : '',
  )
  expect(
    projected.ok === true && projected.curveId.startsWith('curve-'),
    '内核曲线 id 为 curve-N',
    projected.ok === true ? projected.curveId : '',
  )

  /* ───────── ⑨ 控制台/原生对话框 ───────── */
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
  '# P209 NURBS 曲线 UI（阶段 B）真机验收日志',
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
