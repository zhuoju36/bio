/**
 * P232 真机验收：v3 曲线自带坐标的**虚拟控制点 UI**（P232）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p232-acceptance.mjs
 *
 * 自起演示服务（端口 5283，隔离 /tmp/p232-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 line/polyline/circle/arc/ellipse/spline/NURBS 七条 v3 曲线（无 point 引用）；
 *  ② PointsOn 后每条曲线显示虚拟控制点标记 + 控制多边形（隐藏/锁定不显示）；
 *  ③ 真实鼠标拖动：线端点/折线顶点/圆心/半径手柄/弧经过点/椭圆长轴/样条拟合点/
 *     NURBS 极点；只改曲线坐标，松手一条 undo；
 *  ④ 圆半径手柄改 radius、椭圆半轴保持 majorRadius ≥ minorRadius；
 *  ⑤ polyline/spline 插入/删除控制点（中点插入、最小点数约束）；line/arc/circle/
 *     ellipse/NURBS 拒绝并给原因；
 *  ⑥ Esc 取消拖动零写入；状态栏显示 `控制点 i/N`、面板显示坐标；
 *  ⑦ 0 pageerror / 0 非预期 console error / 0 原生 dialog。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'
import { curveLength } from '../../../packages/bio-geo/dist/index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P232_PORT ?? 5283)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p232-arch-data'
const WORKSPACE_DIR = '/tmp/p232-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p232-verify-log.txt')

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

/** 七条 v3 曲线夹具：全部自带坐标，互不引用 point。 */
const CURVE_PAYLOADS = [
  { kind: 'line', start: [0, 0, 0], end: [4, 0, 0] },
  {
    kind: 'polyline',
    points: [
      [0, 1, 0],
      [2, 1, 0],
      [4, 1, 0],
    ],
    closed: false,
  },
  { kind: 'circle', center: [0, 3, 0], normal: [0, 0, 1], radius: 1.5 },
  { kind: 'arc', start: [0, 4, 0], through: [2, 5, 0], end: [4, 4, 0] },
  {
    kind: 'ellipse',
    center: [0, 6, 0],
    normal: [0, 0, 1],
    majorRadius: 2,
    minorRadius: 1,
    rotation: 0,
  },
  {
    kind: 'spline',
    fitPoints: [
      [0, 7, 0],
      [2, 8, 0],
      [4, 7, 0],
    ],
    closed: false,
  },
  {
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints: [
      [0, 9, 0],
      [2, 10, 0],
      [4, 9, 0],
    ],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  },
]

/** 各曲线期望的虚拟控制点数（line 2 / polyline 3 / circle 2 / arc 3 / ellipse 3 / spline 3 / NURBS 3）。 */
const EXPECTED_MARKERS = [2, 3, 2, 3, 3, 3, 3]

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

  /* ───────── ① API 造 7 条 v3 曲线 ───────── */
  const curveIds = []
  let createOk = true
  for (const payload of CURVE_PAYLOADS) {
    const response = await postJson('/api/geo/objects', payload)
    if (response.status === 200 && typeof response.json?.id === 'string') {
      curveIds.push(response.json.id)
    } else {
      createOk = false
      note(`FAIL 创建 ${payload.kind}：${response.status} ${response.text.slice(0, 200)}`)
    }
  }
  expect(createOk && curveIds.length === 7, 'API 创建 7 条 v3 曲线', JSON.stringify(curveIds))
  const [lineId, polylineId, circleId, arcId, ellipseId, splineId, nurbsId] = curveIds
  expect(
    curveIds.every((id) => id.startsWith('cv-')),
    '曲线 id 使用 cv- 前缀（不生成 pt 对象）',
    JSON.stringify(curveIds),
  )
  const stateAfterCreate = await requestJson('/api/geo/state')
  expect(
    (stateAfterCreate.json?.document?.objects ?? []).filter((object) => object.kind === 'point')
      .length === 0,
    'v3 曲线不再生成 point 对象',
  )

  /* ───────── ② 打开页面并同步 ───────── */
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
  const historyDepth = async () => (await geoState()).history.depth
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ??
        null,
      id,
    )
  const selectCurve = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const controlPoints = () => page.evaluate(() => window.__cad3dGeo.controlPoints())
  const markersOf = (curveId) =>
    page.evaluate(
      (id) =>
        window.__cad3dGeo
          .controlPointMarkers()
          .filter((marker) => marker.curveId === id),
      curveId,
    )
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

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(async () => (await geoState()).document.objects.length === 7, 'UI 同步 7 条曲线')
  expect(true, '页面加载并同步 7 条曲线')
  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setView('top')
  })
  await wait(500)

  /* ───────── ③ PointsOn：每条曲线显示虚拟控制点 ───────── */
  await selectCurve(lineId)
  await clickCommand('cad3d.controlpoints.on')
  expect((await controlPoints()).enabled === true, 'PointsOn 开启控制点模式')
  for (let index = 0; index < curveIds.length; index += 1) {
    const curveId = curveIds[index]
    await selectCurve(curveId)
    const expected = EXPECTED_MARKERS[index]
    const markers = await waitUntil(async () => {
      const value = await markersOf(curveId)
      return value.length === expected ? value : null
    }, `曲线 ${curveId} 显示 ${expected} 个虚拟控制点`)
    expect(markers.length === expected, `${CURVE_PAYLOADS[index].kind} 虚拟控制点 ${expected} 个`, JSON.stringify(markers.map((marker) => marker.kind)))
    const net = await page.evaluate((id) => window.__cad3dGeo.controlNetSegments(id), curveId)
    const expectedSegments =
      CURVE_PAYLOADS[index].kind === 'line'
        ? 1
        : CURVE_PAYLOADS[index].kind === 'polyline'
          ? 2
          : CURVE_PAYLOADS[index].kind === 'spline' || CURVE_PAYLOADS[index].kind === 'nurbs-curve'
            ? 2
            : 0
    expect(net.length === expectedSegments, `${CURVE_PAYLOADS[index].kind} 控制网 ${expectedSegments} 段`, String(net.length))
  }
  await screenshot('p232-01-points-on.png')

  /* ───────── ④ 拖动：端点/顶点/圆心/半径/经过点/半轴/拟合点/极点 ───────── */
  const dragMarker = async (curveId, pointIndex, dx, dy, label) => {
    await selectCurve(curveId)
    const markers = await waitUntil(async () => {
      const value = await markersOf(curveId)
      return value.some((entry) => entry.pointIndex === pointIndex) ? value : null
    }, `${label}：控制点标记就绪`)
    const marker = markers.find((entry) => entry.pointIndex === pointIndex)
    if (marker === undefined) throw new Error(`${label}：找不到控制点 ${pointIndex}`)
    const depth = await historyDepth()
    await page.mouse.move(marker.x, marker.y)
    await page.mouse.down()
    await page.mouse.move(marker.x + dx, marker.y + dy, { steps: 8 })
    await page.waitForFunction(
      () => window.__cad3dGeo.controlPointDragInfo() !== null,
      null,
      { timeout: 15000 },
    ).catch(() => {})
    await page.mouse.up()
    await wait(420)
    return { marker, depth }
  }

  // line 端点：坐标 + 长度都变，一条 undo。
  const lineBefore = await objectOf(lineId)
  const lineBeforeLength = curveLength((await geoState()).document, lineBefore)
  const lineDrag = await dragMarker(lineId, 1, 80, -40, 'line 终点')
  const lineAfter = await waitUntil(async () => {
    const object = await objectOf(lineId)
    return JSON.stringify(object.end) !== JSON.stringify(lineBefore.end) ? object : null
  }, '拖动 line 终点后 end 坐标改变')
  const lineAfterLength = curveLength((await geoState()).document, lineAfter)
  expect(
    Math.abs(lineAfterLength - lineBeforeLength) > 0.05,
    '拖动线端点后长度变化',
    `${lineBeforeLength.toFixed(3)} → ${lineAfterLength.toFixed(3)}`,
  )
  expect((await historyDepth()) === lineDrag.depth + 1, '拖动线端点恰好一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => JSON.stringify((await objectOf(lineId)).end) === JSON.stringify(lineBefore.end),
    'undo 线端点',
  )

  // polyline 顶点。
  const polyBefore = await objectOf(polylineId)
  const polyDrag = await dragMarker(polylineId, 1, 60, -60, 'polyline 顶点')
  const polyAfter = await waitUntil(async () => {
    const object = await objectOf(polylineId)
    return JSON.stringify(object.points[1]) !== JSON.stringify(polyBefore.points[1]) ? object : null
  }, '拖动折线顶点后 points 改变')
  expect(
    JSON.stringify(polyAfter.points[1]) !== JSON.stringify(polyBefore.points[1]),
    '折线顶点坐标改变（虚拟点）',
    JSON.stringify(polyAfter.points[1]),
  )
  expect((await historyDepth()) === polyDrag.depth + 1, '拖动折线顶点一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => JSON.stringify((await objectOf(polylineId)).points) === JSON.stringify(polyBefore.points),
    'undo 折线顶点',
  )

  // circle 半径手柄：radius 改变、center 不变。
  const circleBefore = await objectOf(circleId)
  const radiusDrag = await dragMarker(circleId, 1, 70, 0, 'circle 半径手柄')
  const circleAfter = await waitUntil(async () => {
    const object = await objectOf(circleId)
    return object.radius !== circleBefore.radius ? object : null
  }, '拖动半径手柄后 radius 改变')
  expect(circleAfter.radius > circleBefore.radius, '半径手柄拖动改 radius', `${circleBefore.radius} → ${circleAfter.radius}`)
  expect(JSON.stringify(circleAfter.center) === JSON.stringify(circleBefore.center), '拖半径手柄不改圆心')
  expect((await historyDepth()) === radiusDrag.depth + 1, '拖半径手柄一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectOf(circleId)).radius === circleBefore.radius, 'undo 圆半径')

  // circle 圆心：center 改变。
  const circleCenterDrag = await dragMarker(circleId, 0, 50, -30, 'circle 圆心')
  const circleCenterAfter = await waitUntil(async () => {
    const object = await objectOf(circleId)
    return JSON.stringify(object.center) !== JSON.stringify(circleBefore.center) ? object : null
  }, '拖动圆心后 center 改变')
  expect(
    JSON.stringify(circleCenterAfter.center) !== JSON.stringify(circleBefore.center),
    '拖圆心直接改曲线 center',
    JSON.stringify(circleCenterAfter.center),
  )
  expect((await historyDepth()) === circleCenterDrag.depth + 1, '拖圆心一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => JSON.stringify((await objectOf(circleId)).center) === JSON.stringify(circleBefore.center),
    'undo 圆心',
  )

  // arc 经过点：through 改变，弧长变化。
  const arcBefore = await objectOf(arcId)
  const arcBeforeLength = curveLength((await geoState()).document, arcBefore)
  const arcDrag = await dragMarker(arcId, 1, 0, -70, 'arc 经过点')
  const arcAfter = await waitUntil(async () => {
    const object = await objectOf(arcId)
    return JSON.stringify(object.through) !== JSON.stringify(arcBefore.through) ? object : null
  }, '拖动弧经过点后 through 改变')
  const arcAfterLength = curveLength((await geoState()).document, arcAfter)
  expect(
    Math.abs(arcAfterLength - arcBeforeLength) > 0.05,
    '拖弧经过点后弧长变化',
    `${arcBeforeLength.toFixed(3)} → ${arcAfterLength.toFixed(3)}`,
  )
  expect((await historyDepth()) === arcDrag.depth + 1, '拖弧经过点一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => JSON.stringify((await objectOf(arcId)).through) === JSON.stringify(arcBefore.through),
    'undo 弧经过点',
  )

  // ellipse 长轴手柄：majorRadius 改变且 ≥ minorRadius。
  const ellipseBefore = await objectOf(ellipseId)
  const ellipseDrag = await dragMarker(ellipseId, 1, 80, 0, 'ellipse 长轴')
  const ellipseAfter = await waitUntil(async () => {
    const object = await objectOf(ellipseId)
    return object.majorRadius !== ellipseBefore.majorRadius ? object : null
  }, '拖动长轴后 majorRadius 改变')
  expect(
    ellipseAfter.majorRadius > ellipseBefore.majorRadius &&
      ellipseAfter.majorRadius >= ellipseAfter.minorRadius,
    '椭圆长轴手柄改 majorRadius 且保持 ≥ minorRadius',
    `${ellipseBefore.majorRadius} → ${ellipseAfter.majorRadius}`,
  )
  expect((await historyDepth()) === ellipseDrag.depth + 1, '拖椭圆长轴一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectOf(ellipseId)).majorRadius === ellipseBefore.majorRadius, 'undo 椭圆长轴')

  // spline 拟合点：fitPoints 改变，曲线长度变化。
  const splineBefore = await objectOf(splineId)
  const splineBeforeLength = curveLength((await geoState()).document, splineBefore)
  const splineDrag = await dragMarker(splineId, 1, 0, -70, 'spline 拟合点')
  const splineAfter = await waitUntil(async () => {
    const object = await objectOf(splineId)
    return JSON.stringify(object.fitPoints[1]) !== JSON.stringify(splineBefore.fitPoints[1])
      ? object
      : null
  }, '拖动拟合点后 fitPoints 改变')
  const splineAfterLength = curveLength((await geoState()).document, splineAfter)
  expect(
    Math.abs(splineAfterLength - splineBeforeLength) > 0.02,
    '拖拟合点后样条长度变化',
    `${splineBeforeLength.toFixed(3)} → ${splineAfterLength.toFixed(3)}`,
  )
  expect((await historyDepth()) === splineDrag.depth + 1, '拖拟合点一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => JSON.stringify((await objectOf(splineId)).fitPoints) === JSON.stringify(splineBefore.fitPoints),
    'undo 拟合点',
  )

  // NURBS 极点：controlPoints 改变，采样长度变化。
  const nurbsBefore = await objectOf(nurbsId)
  const nurbsBeforeLength = curveLength((await geoState()).document, nurbsBefore)
  const nurbsDrag = await dragMarker(nurbsId, 1, 0, -70, 'NURBS 极点')
  const nurbsAfter = await waitUntil(async () => {
    const object = await objectOf(nurbsId)
    return JSON.stringify(object.controlPoints[1]) !== JSON.stringify(nurbsBefore.controlPoints[1])
      ? object
      : null
  }, '拖动极点后 controlPoints 改变')
  const nurbsAfterLength = curveLength((await geoState()).document, nurbsAfter)
  expect(
    Math.abs(nurbsAfterLength - nurbsBeforeLength) > 0.02,
    '拖 NURBS 极点后曲线长度变化',
    `${nurbsBeforeLength.toFixed(3)} → ${nurbsAfterLength.toFixed(3)}`,
  )
  expect((await historyDepth()) === nurbsDrag.depth + 1, '拖 NURBS 极点一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () =>
      JSON.stringify((await objectOf(nurbsId)).controlPoints) ===
      JSON.stringify(nurbsBefore.controlPoints),
    'undo NURBS 极点',
  )
  await screenshot('p232-02-drags.png')

  /* ───────── ⑤ 状态栏 i/N + 面板坐标 ───────── */
  const selection = await page.evaluate(
    (id) => window.__cad3dGeo.selectControlPoint(id, 0, 1),
    polylineId,
  )
  expect(selection?.curveId === polylineId && selection.pointIndex === 1, '独立选中虚拟控制点（不创建 point）', JSON.stringify(selection))
  await wait(200)
  const statusTexts = await page.locator('.bio-status-item').allInnerTexts()
  expect(
    statusTexts.some((text) => /控制点 2\/3/.test(text)),
    '状态栏显示控制点 2/3',
    statusTexts.join(' | '),
  )
  expect(
    /\(2\.000, 1\.000, 0\.000\) m/.test(await panelText()),
    '面板显示选中控制点坐标',
    (await panelText()).slice(0, 300),
  )

  /* ───────── ⑥ polyline：插入中点 / 删除，一条 undo ───────── */
  const polyInsertDepth = await historyDepth()
  await page.evaluate((id) => window.__cad3dGeo.selectControlPoint(id, 0, 0), polylineId)
  await clickCommand('cad3d.controlpoints.insert')
  const polyInserted = await waitUntil(async () => {
    const object = await objectOf(polylineId)
    return object.points.length === 4 ? object : null
  }, '折线插入控制点')
  expect(
    JSON.stringify(polyInserted.points[1]) === '[1,1,0]',
    '折线在相邻两点中点插入控制点',
    JSON.stringify(polyInserted.points),
  )
  expect((await historyDepth()) === polyInsertDepth + 1, '折线插入一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectOf(polylineId)).points.length === 3, 'undo 折线插入')

  const polyDeleteDepth = await historyDepth()
  await page.evaluate((id) => window.__cad3dGeo.selectControlPoint(id, 0, 1), polylineId)
  await clickCommand('cad3d.controlpoints.delete')
  const polyDeleted = await waitUntil(async () => {
    const object = await objectOf(polylineId)
    return object.points.length === 2 ? object : null
  }, '折线删除控制点')
  expect(
    JSON.stringify(polyDeleted.points) === JSON.stringify([
      [0, 1, 0],
      [4, 1, 0],
    ]),
    '折线删除中间顶点',
    JSON.stringify(polyDeleted.points),
  )
  expect((await historyDepth()) === polyDeleteDepth + 1, '折线删除一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectOf(polylineId)).points.length === 3, 'undo 折线删除')

  /* ───────── ⑦ spline：插入/删除拟合点 ───────── */
  await page.evaluate((id) => window.__cad3dGeo.selectControlPoint(id, 0, 0), splineId)
  await wait(160)
  const splineInsertDepth = await historyDepth()
  await clickCommand('cad3d.controlpoints.insert')
  const splineInserted = await waitUntil(async () => {
    const object = await objectOf(splineId)
    return object.fitPoints.length === 4 ? object : null
  }, '样条插入拟合点')
  expect(splineInserted.fitPoints.length === 4, '样条插入拟合点', JSON.stringify(splineInserted.fitPoints))
  expect((await historyDepth()) === splineInsertDepth + 1, '样条插入一条 undo')
  await page.evaluate((id) => window.__cad3dGeo.selectControlPoint(id, 0, 1), splineId)
  await wait(120)
  await clickCommand('cad3d.controlpoints.delete')
  const splineDeleted = await waitUntil(async () => {
    const object = await objectOf(splineId)
    return object.fitPoints.length === 3 ? object : null
  }, '样条删除拟合点')
  expect(splineDeleted.fitPoints.length === 3, '样条删除拟合点', JSON.stringify(splineDeleted.fitPoints))
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectOf(splineId)).fitPoints.length === 3, 'undo 样条增删')

  /* ───────── ⑧ 非法增删拒绝并给原因（零写入） ───────── */
  const invalidCases = [
    { id: lineId, label: '直线', reason: /直线/ },
    { id: circleId, label: '圆', reason: /真 NURBS|半径/ },
    { id: ellipseId, label: '椭圆', reason: /椭圆/ },
    { id: arcId, label: '弧', reason: /三点弧/ },
    { id: nurbsId, label: 'NURBS', reason: /节点插入/ },
  ]
  const depthBeforeInvalid = await historyDepth()
  let invalidOk = true
  for (const invalid of invalidCases) {
    await page.evaluate((id) => window.__cad3dGeo.selectControlPoint(id, 0, 0), invalid.id)
    await wait(120)
    const command = await commandState('cad3d.controlpoints.insert')
    const label = `${invalid.label} 插入控制点被拒绝`
    const pass = command !== null && command.disabled === true && invalid.reason.test(command.title)
    invalidOk = invalidOk && pass
    expect(pass, label, command === null ? 'missing' : command.title)
  }
  expect((await historyDepth()) === depthBeforeInvalid, '非法增删零写入（无 undo）')

  /* ───────── ⑨ Esc 取消拖动：零写入 ───────── */
  await selectCurve(splineId)
  await wait(260)
  const escBefore = await objectOf(splineId)
  const escDepth = await historyDepth()
  const escMarker = (await markersOf(splineId)).find((marker) => marker.pointIndex === 1)
  await page.mouse.move(escMarker.x, escMarker.y)
  await page.mouse.down()
  await page.mouse.move(escMarker.x + 70, escMarker.y - 60, { steps: 6 })
  await wait(120)
  const dragInfo = await page.evaluate(() => window.__cad3dGeo.controlPointDragInfo())
  expect(dragInfo !== null && dragInfo.moved === true, '拖动中显示本地预览状态', JSON.stringify(dragInfo))
  await page.keyboard.press('Escape')
  await wait(150)
  await page.mouse.up()
  await wait(300)
  expect(
    JSON.stringify((await objectOf(splineId)).fitPoints) === JSON.stringify(escBefore.fitPoints),
    'Esc 取消拖动不写曲线坐标',
  )
  expect((await historyDepth()) === escDepth, 'Esc 取消拖动零 undo')

  /* ───────── ⑩ 隐藏/锁定不显示 ───────── */
  await selectCurve(lineId)
  await wait(200)
  expect((await markersOf(lineId)).length === 2, '取消拖动后 line 控制点仍显示')
  await page.evaluate(() => window.__cad3dGeo.hideSelected())
  await wait(300)
  expect((await markersOf(lineId)).length === 0, '隐藏曲线不显示控制点')
  await page.evaluate(() => window.__cad3dGeo.showAll())
  await selectCurve(lineId)
  await wait(240)
  expect((await markersOf(lineId)).length === 2, '显示全部后控制点恢复')
  const lockResponse = await postJson('/api/geo/update', {
    id: lineId,
    patch: { style: { locked: true } },
  })
  expect(lockResponse.status === 200, 'API 锁定直线', String(lockResponse.status))
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await wait(300)
  await selectCurve(lineId)
  await wait(240)
  expect((await markersOf(lineId)).length === 0, '锁定曲线不显示控制点')
  await postJson('/api/geo/update', { id: lineId, patch: { style: { locked: false } } })
  await page.evaluate(() => window.__cad3dGeo.session.load())

  /* ───────── ⑪ 控制点模式关闭：标记消失 ───────── */
  await selectCurve(lineId)
  await wait(200)
  await clickCommand('cad3d.controlpoints.off')
  expect((await markersOf(lineId)).length === 0, 'PointsOff 后控制点标记消失')
  await screenshot('p232-03-points-off.png')

  /* ───────── ⑫ 控制台/对话框 ───────── */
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
  '# P232 v3 曲线虚拟控制点 UI 真机验收日志',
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
