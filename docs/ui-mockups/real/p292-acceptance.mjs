/**
 * P292 真机验收：**曲线控制点编辑对齐 Rhino（多选 / 框选 / 多点拖动 / Gumball /
 * 方向键 / 坐标输入 / 批量删除）**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p292-acceptance.mjs
 *
 * 自起演示服务（端口 5297，隔离 /tmp/p292-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 4 条 v3 坐标曲线（无 point 对象）；
 *  ② 控制点模式：单击 / Shift 加选 / Ctrl 减选，跨曲线高亮；
 *  ③ 框选：窗口（左→右）与交叉（右→左，含标记方块接触点）；
 *  ④ 多点拖动：整组同 delta、CPlane 投影、Shift 轴锁、Esc 零写入、一条 undo；
 *  ⑤ Snap：端点捕捉把被拖点吸到目标端点；
 *  ⑥ Gumball：控制点选择时在质心显示，平移/旋转/缩放作用于集合且与对象互斥；
 *  ⑦ 方向键 nudge（默认 0.1 m，可设步长），每按一次一条 undo；
 *  ⑧ 命令行坐标 `dx,dy,dz` / `@dx,dy` / `w x,y,z`；`cpmove` 命令提示 + Esc 取消；
 *  ⑨ 批量删除（命令 + Delete 键，一条 undo）、插入保持焦点；
 *  ⑩ 权重/节点命令仍在；0 pageerror / 0 非预期 console error / 0 原生 dialog。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P292_PORT ?? 5392)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p292-arch-data'
const WORKSPACE_DIR = '/tmp/p292-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p292-verify-log.txt')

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
const approx = (actual, expected, tolerance = 1e-6) =>
  Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance
const pointClose = (actual, expected, tolerance = 1e-6) =>
  Array.isArray(actual) &&
  actual.length >= 3 &&
  actual.every((value, index) => approx(value, expected[index], tolerance))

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
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

/** 4 条 v3 曲线：折线 A(4 点) / 折线 B(3 点) / 直线 C / 圆 D。 */
const CURVE_PAYLOADS = [
  {
    kind: 'polyline',
    points: [
      [0, 0, 0],
      [2, 0, 0],
      [4, 0, 0],
      [6, 0, 0],
    ],
    closed: false,
  },
  {
    kind: 'polyline',
    points: [
      [0, 2, 0],
      [2, 2, 0],
      [4, 2, 0],
    ],
    closed: false,
  },
  { kind: 'line', start: [0, 4, 0], end: [4, 4, 0] },
  { kind: 'circle', center: [8, 2, 0], normal: [0, 0, 1], radius: 1.5 },
]

const SNAP_ALL_OFF = {
  endpoint: false,
  intersection: false,
  point: false,
  vertex: false,
  knot: false,
  quadrant: false,
  center: false,
  midpoint: false,
  perpendicular: false,
  tangent: false,
  nearest: false,
  grid: false,
}

let browser = null
let page = null
let fatal = null
let server = null
let originalSnapTypes = null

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
  expect(profile.json?.profile?.id === 'arch-scheme', 'profile = arch-scheme')
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')

  /* ───────── ① API 造 4 条 v3 曲线 ───────── */
  const curveIds = []
  let createOk = true
  for (const payload of CURVE_PAYLOADS) {
    const response = await postJson('/api/geo/objects', payload)
    if (response.status === 200 && typeof response.json?.id === 'string') {
      curveIds.push(response.json.id)
    } else {
      createOk = false
      note(`创建 ${payload.kind} 失败：${response.status} ${response.text.slice(0, 200)}`)
    }
  }
  expect(createOk && curveIds.length === 4, 'API 创建 4 条 v3 曲线', JSON.stringify(curveIds))
  const [polyA, polyB, lineId, circleId] = curveIds
  const stateAfterCreate = await requestJson('/api/geo/state')
  expect(
    (stateAfterCreate.json?.document?.objects ?? []).every(
      (object) => object.kind !== 'point',
    ) === true,
    'v3 曲线不生成 point 对象',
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
  const controlPoints = () => page.evaluate(() => window.__cad3dGeo.controlPoints())
  const markersOf = (curveId) =>
    page.evaluate(
      (id) => window.__cad3dGeo.controlPointMarkers().filter((marker) => marker.curveId === id),
      curveId,
    )
  const allMarkers = () => page.evaluate(() => window.__cad3dGeo.controlPointMarkers())
  const selectCurve = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const selectCurves = (ids) => page.evaluate((list) => window.__cad3dGeo.selectMany(list), ids)
  const setSelection = (entries, mode = 'replace') =>
    page.evaluate(
      ([list, selectMode]) =>
        window.__cad3dGeo.selectControlPoints(list, { mode: selectMode }),
      [entries, mode],
    )
  const selectionSet = async () => (await controlPoints()).selectionSet ?? []
  const statusTexts = () => page.locator('.bio-status-item').allInnerTexts()
  const statusHas = async (pattern) =>
    (await statusTexts()).some((text) => pattern.test(text))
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
    await wait(320)
  }
  const runCommandLine = (text) =>
    page.evaluate((value) => window.__cad3dGeo.commandLine.run(value), text)
  const undo = async (label) => {
    const before = await historyDepth()
    await page.evaluate(() => window.__cad3dGeo.session.undo())
    await waitUntil(async () => (await historyDepth()) === before - 1, `undo ${label}`)
    return before - 1
  }
  const focusCanvas = () =>
    page.evaluate(() => {
      const canvas = document.querySelector('canvas.bio-cad3d-canvas')
      canvas?.focus?.()
    })
  const marker = async (curveId, pointIndex) => {
    const list = await markersOf(curveId)
    return list.find((entry) => entry.pointIndex === pointIndex) ?? null
  }
  const clickMarker = async (curveId, pointIndex, options = {}) => {
    const target = await waitUntil(
      async () => (await marker(curveId, pointIndex)) ?? null,
      `${curveId} 控制点 ${pointIndex} 标记`,
    )
    if (options.shift === true) await page.keyboard.down('Shift')
    if (options.ctrl === true) await page.keyboard.down('Control')
    await page.mouse.click(target.x, target.y)
    if (options.shift === true) await page.keyboard.up('Shift')
    if (options.ctrl === true) await page.keyboard.up('Control')
    await wait(260)
  }
  const dragFromTo = async (start, end, options = {}) => {
    if (options.shift === true) await page.keyboard.down('Shift')
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: options.steps ?? 10 })
    await wait(120)
    if (options.midway) await options.midway()
    await page.mouse.up()
    if (options.shift === true) await page.keyboard.up('Shift')
    await wait(380)
  }

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(
    async () => (await geoState()).document.objects.length === 4,
    'UI 同步 4 条曲线',
  )
  expect(true, '页面加载并同步 4 条 v3 曲线')
  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setView('top')
    window.__cad3dGeo.setGumballEnabled(false)
  })
  await wait(500)
  // 记录并收窄捕捉类型：多选/框选阶段避免吸附抢走指针判定；后面单独测端点捕捉。
  originalSnapTypes = (await page.evaluate(() => window.__cad3dGeo.snapState())).types
  await page.evaluate((types) => window.__cad3dGeo.setSnapTypes(types), SNAP_ALL_OFF)

  /* ───────── ③ PointsOn：跨曲线控制点显示 ───────── */
  await selectCurves([polyA, polyB])
  await clickCommand('cad3d.controlpoints.on')
  const pointsOn = await waitUntil(async () => {
    const value = await controlPoints()
    return value.enabled === true && value.overlay?.pointCount === 7 ? value : null
  }, 'PointsOn 显示 A+B 共 7 个控制点')
  expect(pointsOn.enabled === true, 'PointsOn 开启控制点模式')
  expect(pointsOn.overlay.objectIds.includes(polyA), '覆盖层包含 polyline A')
  expect(pointsOn.overlay.objectIds.includes(polyB), '覆盖层包含 polyline B')
  expect(pointsOn.overlay.markerCount === 7, '跨曲线 7 个标记', String(pointsOn.overlay.markerCount))
  expect((await statusHas(/控制点：开/)) === true, '状态栏「控制点：开」')
  expect((await markersOf(polyA)).length === 4, 'polyline A 4 个标记')
  expect((await markersOf(polyB)).length === 3, 'polyline B 3 个标记')
  await screenshot('p292-01-points-on-cross-curve.png')

  /* ───────── ④ 单击 / Shift 加选 / Ctrl 减选 ───────── */
  await clickMarker(polyA, 0)
  let selection = await waitUntil(async () => {
    const list = await selectionSet()
    return list.length === 1 ? list : null
  }, '单击选中 1 个控制点')
  expect(selection[0]?.curveId === polyA && selection[0]?.pointIndex === 0, '单击选中 A0', JSON.stringify(selection))
  expect((await controlPoints()).selectedCount === 1, 'selectedCount = 1')
  expect((await statusHas(/控制点 1\/4/)) === true, '状态栏「控制点 1/4」')
  expect((await statusHas(/控制点：开/)) === false, '单点选择后状态栏不再只显示开关')

  await clickMarker(polyB, 1, { shift: true })
  selection = await waitUntil(async () => {
    const list = await selectionSet()
    return list.length === 2 ? list : null
  }, 'Shift 加选跨曲线控制点')
  expect(
    selection.some((entry) => entry.curveId === polyA && entry.pointIndex === 0) &&
      selection.some((entry) => entry.curveId === polyB && entry.pointIndex === 1),
    'Shift 加选 A0 + B1',
    JSON.stringify(selection),
  )
  const afterShift = await controlPoints()
  expect(afterShift.selectedCurveCount === 2, '选中跨 2 条曲线', String(afterShift.selectedCurveCount))
  expect((await geoState()).selectedIds.includes(polyA) && (await geoState()).selectedIds.includes(polyB), '对象选择保留 A+B')
  const selectedMarkers = (await allMarkers()).filter((entry) => entry.selected === true)
  expect(selectedMarkers.length === 2, '高亮 2 个选中标记', String(selectedMarkers.length))
  expect((await statusHas(/控制点 2 个/)) === true, '状态栏「控制点 2 个」')
  expect((await controlPoints()).panel.detail.includes('2 个'), '面板显示多选数量')
  await screenshot('p292-02-multi-select.png')

  await clickMarker(polyA, 0, { ctrl: true })
  selection = await waitUntil(async () => {
    const list = await selectionSet()
    return list.length === 1 ? list : null
  }, 'Ctrl 减选控制点')
  expect(selection[0]?.curveId === polyB && selection[0]?.pointIndex === 1, 'Ctrl 减选后剩 B1', JSON.stringify(selection))
  expect((await geoState()).selectedIds.includes(polyA), '减选不清对象选择（A 仍选中）')

  await clickMarker(polyA, 2)
  selection = await waitUntil(async () => {
    const list = await selectionSet()
    return list.length === 1 && list[0].pointIndex === 2 ? list : null
  }, '普通单击覆盖选择')
  expect((await controlPoints()).focus?.pointIndex === 2, '焦点 A2', JSON.stringify((await controlPoints()).focus))

  /* ───────── ⑤ 框选：窗口 / 交叉 ───────── */
  await selectCurve(polyA)
  await waitUntil(async () => (await markersOf(polyA)).length === 4, '框选前只看 A 的 4 个标记')
  const a0 = await marker(polyA, 0)
  const a1 = await marker(polyA, 1)
  expect(a0 !== null && a1 !== null, 'A0/A1 屏幕坐标可取')
  await dragFromTo(
    { x: Math.min(a0.x, a1.x) - 34, y: Math.min(a0.y, a1.y) - 34 },
    { x: Math.max(a0.x, a1.x) + 30, y: Math.max(a0.y, a1.y) + 30 },
  )
  let boxed = await waitUntil(async () => {
    const list = await selectionSet()
    return list.length === 2 ? list : null
  }, '窗口框选 A0+A1')
  expect(
    boxed.every((entry) => entry.curveId === polyA) &&
      boxed.map((entry) => entry.pointIndex).sort().join(',') === '0,1',
    '窗口选择命中 A0/A1，不含 A2/A3',
    JSON.stringify(boxed),
  )
  expect(
    (await allMarkers()).filter((entry) => entry.selected === true).length === 2,
    '框选后高亮 2 个标记',
  )
  await screenshot('p292-03-box-window.png')

  const a2 = await marker(polyA, 2)
  // 交叉：从右往左拖，左边界落在 A2 右侧 4 px（窗口不含、交叉含）。
  await dragFromTo(
    { x: a2.x + 46, y: a2.y - 34 },
    { x: a2.x + 4, y: a2.y + 34 },
  )
  const crossing = await waitUntil(async () => {
    const list = await selectionSet()
    return list.length === 1 && list[0].pointIndex === 2 ? list : null
  }, '交叉框选命中 A2')
  expect(crossing[0]?.pointIndex === 2, '右→左交叉包含 A2', JSON.stringify(crossing))

  // 纯函数 + 调试入口：同一矩形窗口不含、交叉含（标记半宽 6 px）。
  // 右边界的取法要保证只“擦到” A0、且不把 A1 圈进矩形（点距随相机缩放变化）。
  const rightOffset = Math.max(8, Math.min(60, Math.abs(a1.x - a0.x) * 0.5))
  const windowResult = await page.evaluate(
    ([x, y, right]) =>
      window.__cad3dGeo.controlPointBoxSelect(
        { start: { x: x + 4, y: y - 20 }, end: { x: x + right, y: y + 20 } },
        {},
      ),
    [a0.x, a0.y, rightOffset],
  )
  const crossingResult = await page.evaluate(
    ([x, y, right]) =>
      window.__cad3dGeo.controlPointBoxSelect(
        { start: { x: x + right, y: y - 20 }, end: { x: x + 4, y: y + 20 } },
        {},
      ),
    [a0.x, a0.y, rightOffset],
  )
  expect(windowResult.mode === 'window' && windowResult.count === 0, '窗口判定不含框外标记', JSON.stringify(windowResult))
  expect(
    crossingResult.mode === 'crossing' && crossingResult.count === 1,
    '交叉判定包含与边界接触的标记',
    JSON.stringify(crossingResult),
  )

  /* ───────── ⑥ 多点拖动：同 delta / 一条 undo / Esc 零写入 ───────── */
  await selectCurve(polyA)
  await waitUntil(async () => (await markersOf(polyA)).length === 4, '拖动前 A 标记就绪')
  await setSelection([
    { curveId: polyA, groupIndex: 0, pointIndex: 0 },
    { curveId: polyA, groupIndex: 0, pointIndex: 1 },
  ])
  const beforeDrag = await objectOf(polyA)
  const dragDepth = await historyDepth()
  const dragA0 = await marker(polyA, 0)
  await dragFromTo(
    dragA0,
    { x: dragA0.x + 64, y: dragA0.y + 42 },
    {
      midway: async () => {
        const info = await page.evaluate(() => window.__cad3dGeo.controlPointDragInfo())
        expect(info?.count === 2 && info?.moved === true, '拖动中快照包含 2 个控制点', JSON.stringify(info))
      },
    },
  )
  const afterDrag = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return JSON.stringify(object.points) !== JSON.stringify(beforeDrag.points) ? object : null
  }, '多点拖动写回曲线')
  await waitUntil(async () => (await historyDepth()) === dragDepth + 1, '多点拖动一条 undo')
  const deltaA0 = afterDrag.points[0].map((value, index) => value - beforeDrag.points[0][index])
  const deltaA1 = afterDrag.points[1].map((value, index) => value - beforeDrag.points[1][index])
  expect(
    approx(deltaA0[0], deltaA1[0]) && approx(deltaA0[1], deltaA1[1]) && approx(deltaA0[2], deltaA1[2]),
    '两个控制点移动相同 delta',
    `${JSON.stringify(deltaA0)} / ${JSON.stringify(deltaA1)}`,
  )
  expect(Math.hypot(deltaA0[0], deltaA0[1]) > 0.05, '拖动产生非零位移')
  expect(approx(deltaA0[2], 0), 'CPlane 拖动不改变法向（z≈0）', String(deltaA0[2]))
  expect(pointClose(afterDrag.points[2], beforeDrag.points[2]), '未选中的 A2 不动')
  expect((await selectionSet()).length === 2, '拖动后多选保持')
  await undo('多点拖动')
  const restoredDrag = await objectOf(polyA)
  expect(
    JSON.stringify(restoredDrag.points) === JSON.stringify(beforeDrag.points),
    'undo 还原多点拖动',
  )

  // Shift 轴锁：主位移方向之外的世界轴保持不变。
  await setSelection([{ curveId: polyA, groupIndex: 0, pointIndex: 0 }])
  const lockBefore = await objectOf(polyA)
  const lockDepth = await historyDepth()
  const lockMarker = await marker(polyA, 0)
  await dragFromTo(lockMarker, { x: lockMarker.x + 70, y: lockMarker.y + 52 }, { shift: true })
  const lockAfter = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return JSON.stringify(object.points) !== JSON.stringify(lockBefore.points) ? object : null
  }, 'Shift 轴锁拖动写回')
  const lockDelta = lockAfter.points[0].map((value, index) => value - lockBefore.points[0][index])
  expect(Math.abs(lockDelta[0]) > 0.05, '轴锁保留主导轴 X 位移', JSON.stringify(lockDelta))
  expect(approx(lockDelta[1], 0), '轴锁把 Y 位移压成 0', String(lockDelta[1]))
  await waitUntil(async () => (await historyDepth()) === lockDepth + 1, '轴锁拖动一条 undo')
  await undo('轴锁拖动')

  // Esc 取消预览：零写入、零历史、选择保持。
  await setSelection([{ curveId: polyA, groupIndex: 0, pointIndex: 1 }])
  const escBefore = await objectOf(polyA)
  const escDepth = await historyDepth()
  const escMarker = await marker(polyA, 1)
  await page.mouse.move(escMarker.x, escMarker.y)
  await page.mouse.down()
  await page.mouse.move(escMarker.x + 60, escMarker.y + 40, { steps: 8 })
  await wait(120)
  expect(
    (await page.evaluate(() => window.__cad3dGeo.controlPointDragInfo()))?.moved === true,
    'Esc 前拖动已产生预览',
  )
  await page.keyboard.press('Escape')
  await wait(180)
  expect(
    (await page.evaluate(() => window.__cad3dGeo.controlPointDragInfo())) === null,
    'Esc 清掉拖动状态',
  )
  await page.mouse.up()
  await wait(320)
  expect(
    JSON.stringify(await objectOf(polyA)) === JSON.stringify(escBefore),
    'Esc 取消 = 零写入',
  )
  expect((await historyDepth()) === escDepth, 'Esc 取消不增加 undo', String(await historyDepth()))
  expect((await selectionSet()).length === 1, 'Esc 取消后控制点选择保持')

  // Snap：只开端点捕捉，把 A0 拖到 C 起点 [0,4,0] 附近 → 吸到该端点坐标。
  // （不能吸到同曲线的其它顶点：折线文档校验拒绝重复点，视口会主动跳过。）
  await page.evaluate((types) => window.__cad3dGeo.setSnapTypes(types), {
    ...SNAP_ALL_OFF,
    endpoint: true,
  })
  await selectCurve(polyA)
  await waitUntil(async () => (await markersOf(polyA)).length === 4, 'Snap 前标记就绪')
  await setSelection([{ curveId: polyA, groupIndex: 0, pointIndex: 0 }])
  const snapBefore = await objectOf(polyA)
  const snapDepth = await historyDepth()
  const snapA0 = await marker(polyA, 0)
  const snapTarget = await page.evaluate(() => window.__cad3dGeo.projectPoint([0, 4, 0]))
  expect(snapTarget !== null, '捕捉目标 C 起点可投影')
  await dragFromTo(snapA0, { x: snapTarget.x + 3, y: snapTarget.y + 2 })
  const snapped = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return JSON.stringify(object.points[0]) !== JSON.stringify(snapBefore.points[0]) ? object : null
  }, '端点捕捉写回 A0')
  expect(pointClose(snapped.points[0], [0, 4, 0]), 'A0 端点捕捉到 C 起点', JSON.stringify(snapped.points[0]))
  await waitUntil(async () => (await historyDepth()) === snapDepth + 1, '捕捉拖动一条 undo')
  await undo('端点捕捉拖动')
  await page.evaluate((types) => window.__cad3dGeo.setSnapTypes(types), SNAP_ALL_OFF)

  /* ───────── ⑦ 控制点 Gumball：质心 + 平移/旋转/缩放 ───────── */
  await page.evaluate(() => window.__cad3dGeo.setGumballEnabled(true))
  await selectCurve(polyA)
  await setSelection([
    { curveId: polyA, groupIndex: 0, pointIndex: 0 },
    { curveId: polyA, groupIndex: 0, pointIndex: 1 },
    { curveId: polyA, groupIndex: 0, pointIndex: 2 },
  ])
  const gumballInfo = await waitUntil(async () => {
    const value = await page.evaluate(() => window.__cad3dGeo.gumball())
    return value?.target === 'control-points' ? value : null
  }, '控制点选择显示 Gumball')
  expect(gumballInfo.controlPointCount === 3, 'Gumball 绑定 3 个控制点')
  const cpNow = await controlPoints()
  const centerProjected = await page.evaluate((position) =>
    window.__cad3dGeo.projectPoint(position), cpNow.centroid)
  expect(
    approx(gumballInfo.center.x, centerProjected.x, 2) &&
      approx(gumballInfo.center.y, centerProjected.y, 2),
    'Gumball 中心 = 控制点质心',
    `${JSON.stringify(gumballInfo.center)} / ${JSON.stringify(centerProjected)}`,
  )
  const tipHit = await page.evaluate(
    ([x, y]) => window.__cad3dGeo.gumballHitAt(x, y),
    [gumballInfo.axes.x.x, gumballInfo.axes.x.y],
  )
  expect(tipHit?.kind === 'translate', 'Gumball 轴尖可命中平移手柄', JSON.stringify(tipHit))
  await screenshot('p292-04-controlpoint-gumball.png')

  // 平移：拖 X 箭杆，整组同 delta。
  const gBefore = await objectOf(polyA)
  const gDepth = await historyDepth()
  const shaft = {
    x: gumballInfo.center.x + (gumballInfo.axes.x.x - gumballInfo.center.x) * 0.55,
    y: gumballInfo.center.y + (gumballInfo.axes.x.y - gumballInfo.center.y) * 0.55,
  }
  await dragFromTo(shaft, { x: shaft.x + 70, y: shaft.y })
  const gAfter = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return JSON.stringify(object.points) !== JSON.stringify(gBefore.points) ? object : null
  }, 'Gumball 平移写回')
  const gDeltas = gAfter.points.slice(0, 3).map((point, index) =>
    point.map((value, axis) => value - gBefore.points[index][axis]),
  )
  expect(
    gDeltas.every((delta) => approx(delta[0], gDeltas[0][0]) && approx(delta[1], gDeltas[0][1])),
    'Gumball 平移整组同 delta',
    JSON.stringify(gDeltas),
  )
  expect(Math.abs(gDeltas[0][0]) > 0.05, 'Gumball 平移产生位移', String(gDeltas[0][0]))
  expect(approx(gDeltas[0][1], 0) && approx(gDeltas[0][2], 0), 'X 轴平移不动 Y/Z')
  await waitUntil(async () => (await historyDepth()) === gDepth + 1, 'Gumball 平移一条 undo')
  await undo('Gumball 平移')

  // 旋转 90°（数值输入）：绕质心旋转。
  const rotateInfo = await waitUntil(async () => {
    const value = await page.evaluate(() => window.__cad3dGeo.gumball())
    return value?.target === 'control-points' && value.rotate?.z?.point !== null ? value : null
  }, 'Gumball 旋转环就绪')
  const rBefore = await objectOf(polyA)
  const rDepth = await historyDepth()
  const rCenter = (await controlPoints()).centroid
  await page.mouse.move(rotateInfo.rotate.z.point.x, rotateInfo.rotate.z.point.y)
  await page.mouse.down()
  await page.mouse.move(rotateInfo.rotate.z.point.x + 14, rotateInfo.rotate.z.point.y + 4, { steps: 6 })
  await watchFor(async () => /旋转/.test(await page.evaluate(() => window.__cad3dGeo.gumballDrag()?.kind === 'rotate' ? '旋转' : '')))
  await page.keyboard.type('90')
  await page.keyboard.press('Enter')
  await page.mouse.up()
  const rAfter = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return JSON.stringify(object.points) !== JSON.stringify(rBefore.points) ? object : null
  }, 'Gumball 旋转写回')
  await waitUntil(async () => (await historyDepth()) === rDepth + 1, 'Gumball 旋转一条 undo')
  const rotatedOk = rAfter.points.slice(0, 3).every((point, index) => {
    const offset = rBefore.points[index].map((value, axis) => value - rCenter[axis])
    const expected = [rCenter[0] - offset[1], rCenter[1] + offset[0], rCenter[2] + offset[2]]
    return pointClose(point, expected, 1e-4)
  })
  expect(rotatedOk, '数值 90° 绕质心旋转控制点集合')
  await undo('Gumball 旋转')

  // 缩放 2 倍（数值输入）：到质心距离翻倍。
  // 只选 2 个点：3 个点按 2× 缩放会让 A2 落到未选中的 A3 上（折线拒绝重复点）。
  await setSelection([
    { curveId: polyA, groupIndex: 0, pointIndex: 0 },
    { curveId: polyA, groupIndex: 0, pointIndex: 1 },
  ])
  const scaleInfo = await waitUntil(async () => {
    const value = await page.evaluate(() => window.__cad3dGeo.gumball())
    return value?.target === 'control-points' && value.scale?.x?.point !== null ? value : null
  }, 'Gumball 缩放手柄就绪')
  const sBefore = await objectOf(polyA)
  const sDepth = await historyDepth()
  const sCenter = (await controlPoints()).centroid
  await page.mouse.move(scaleInfo.scale.x.point.x, scaleInfo.scale.x.point.y)
  await page.mouse.down()
  await page.mouse.move(
    scaleInfo.scale.x.point.x + scaleInfo.scale.x.direction.x * 12,
    scaleInfo.scale.x.point.y + scaleInfo.scale.x.direction.y * 12,
    { steps: 6 },
  )
  await wait(120)
  await page.keyboard.type('2')
  await page.keyboard.press('Enter')
  await page.mouse.up()
  const sAfter = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return JSON.stringify(object.points) !== JSON.stringify(sBefore.points) ? object : null
  }, 'Gumball 缩放写回')
  await waitUntil(async () => (await historyDepth()) === sDepth + 1, 'Gumball 缩放一条 undo')
  const distanceOf = (point) =>
    Math.hypot(point[0] - sCenter[0], point[1] - sCenter[1], point[2] - sCenter[2])
  const scaledOk = sAfter.points.slice(0, 2).every((point, index) =>
    approx(distanceOf(point), distanceOf(sBefore.points[index]) * 2, 1e-4),
  )
  expect(scaledOk, '数值 2× 以质心缩放控制点集合')
  await undo('Gumball 缩放')

  // 与对象 Gumball 互斥：控制点选择清空后回到对象目标。
  await page.evaluate(() => window.__cad3dGeo.clearControlPointSelection())
  const objectGumball = await waitUntil(async () => {
    const value = await page.evaluate(() => window.__cad3dGeo.gumball())
    return value?.target === 'objects' ? value : null
  }, '清空控制点选择后回到对象 Gumball')
  expect(objectGumball.target === 'objects', 'Gumball 互斥：无控制点选择时作用于对象')

  /* ───────── ⑧ 方向键 nudge（步长可设） ───────── */
  await setSelection([
    { curveId: polyA, groupIndex: 0, pointIndex: 0 },
    { curveId: polyA, groupIndex: 0, pointIndex: 3 },
  ])
  await focusCanvas()
  const nBefore = await objectOf(polyA)
  const nDepth = await historyDepth()
  await page.keyboard.press('ArrowRight')
  const nudgedX = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return JSON.stringify(object.points) !== JSON.stringify(nBefore.points) ? object : null
  }, 'ArrowRight 微调写回')
  await waitUntil(async () => (await historyDepth()) === nDepth + 1, 'ArrowRight 一条 undo')
  expect(approx(nudgedX.points[0][0] - nBefore.points[0][0], 0.1), '方向键默认步长 0.1 m', String(nudgedX.points[0][0] - nBefore.points[0][0]))
  expect(approx(nudgedX.points[3][0] - nBefore.points[3][0], 0.1), 'nudge 同时移动整组')
  const step = await page.evaluate(() => window.__cad3dGeo.setControlPointNudgeStep(0.5))
  expect(step === 0.5, '设置 nudge 步长 0.5 m')
  await page.keyboard.press('ArrowDown')
  const nudgedY = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return Math.abs(object.points[0][1] - nudgedX.points[0][1]) > 1e-9 ? object : null
  }, 'ArrowDown 微调写回')
  await waitUntil(async () => (await historyDepth()) === nDepth + 2, 'ArrowDown 一条 undo')
  expect(approx(nudgedY.points[0][1] - nudgedX.points[0][1], -0.5), '可设步长 0.5 沿工作平面 Y', String(nudgedY.points[0][1] - nudgedX.points[0][1]))
  expect((await page.evaluate(() => window.__cad3dGeo.controlPointNudgeStep())) === 0.5, '调试 API 读到步长 0.5')
  await undo('ArrowDown 微调')
  await undo('ArrowRight 微调')

  /* ───────── ⑨ 命令行坐标输入 + cpmove 命令 ───────── */
  await selectCurve(polyA)
  await setSelection([{ curveId: polyA, groupIndex: 0, pointIndex: 0 }])
  const cBefore = await objectOf(polyA)
  const cDepth = await historyDepth()
  await runCommandLine('@1,0')
  const cAfterAt = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return Math.abs(object.points[0][0] - cBefore.points[0][0]) > 1e-9 ? object : null
  }, '命令行 @dx,dy 移动')
  await waitUntil(async () => (await historyDepth()) === cDepth + 1, '@dx,dy 一条 undo')
  expect(approx(cAfterAt.points[0][0] - cBefore.points[0][0], 1), '命令行 @1,0 相对移动 +1 m')

  // 裸 dx,dy,dz 也是相对增量。
  await runCommandLine('0.5,0.5,0')
  const cAfterBare = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return Math.abs(object.points[0][1] - cAfterAt.points[0][1]) > 1e-9 ? object : null
  }, '命令行 dx,dy,dz 移动')
  expect(
    approx(cAfterBare.points[0][0] - cAfterAt.points[0][0], 0.5) &&
      approx(cAfterBare.points[0][1] - cAfterAt.points[0][1], 0.5),
    '命令行 dx,dy,dz 相对移动',
    JSON.stringify(cAfterBare.points[0]),
  )

  // 绝对坐标 w x,y,z：单点直接落到目标。
  await page.evaluate(() => window.__cad3dGeo.commandLine.open())
  const input = page.locator('[data-role="cad3d-commandline"]').first()
  await input.fill('w 3,1,0')
  await input.press('Enter')
  const absolute = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return pointClose(object.points[0], [3, 1, 0], 1e-6) ? object : null
  }, '命令行 w 绝对坐标移动')
  expect(pointClose(absolute.points[0], [3, 1, 0]), 'w x,y,z 绝对坐标落到目标', JSON.stringify(absolute.points[0]))
  await undo('绝对坐标移动')
  await undo('dx,dy,dz 移动')
  await undo('@dx,dy 移动')

  // cpmove 命令：命令栏提示 + Enter 提交 + Esc 取消零写入。
  await selectCurve(polyA)
  await setSelection([
    { curveId: polyA, groupIndex: 0, pointIndex: 0 },
    { curveId: polyA, groupIndex: 0, pointIndex: 1 },
  ])
  const moveBefore = await objectOf(polyA)
  const moveDepth = await historyDepth()
  await clickCommand('cad3d.controlpoints.move')
  const prompt = await page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  expect(/移动控制点/.test(prompt?.custom?.text ?? ''), '「移动控制点」命令给出坐标提示', prompt?.custom?.text)
  expect((await controlPoints()).movePrompt === true, '移动输入态生效')
  expect((await historyDepth()) === moveDepth, '移动输入态零写入')
  await page.evaluate(() => window.__cad3dGeo.commandLine.open())
  await input.fill('@0,1')
  await input.press('Enter')
  const moved = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return Math.abs(object.points[0][1] - moveBefore.points[0][1]) > 1e-9 ? object : null
  }, 'cpmove 坐标提交')
  await waitUntil(async () => (await historyDepth()) === moveDepth + 1, 'cpmove 一条 undo')
  expect(
    approx(moved.points[0][1] - moveBefore.points[0][1], 1) &&
      approx(moved.points[1][1] - moveBefore.points[1][1], 1),
    'cpmove 同时对多选生效',
    JSON.stringify(moved.points.slice(0, 2)),
  )
  expect((await controlPoints()).movePrompt === false, '提交后结束移动输入态')
  expect(/移动控制点/.test((await page.evaluate(() => window.__cad3dGeo.commandLine.prompt()))?.custom?.text ?? '') === false, '提交后清掉提示')
  await undo('cpmove')

  const cancelDepth = await historyDepth()
  await clickCommand('cad3d.controlpoints.move')
  await page.evaluate(() => window.__cad3dGeo.commandLine.open())
  await page.locator('[data-role="cad3d-commandline"]').first().press('Escape')
  await wait(200)
  expect((await controlPoints()).movePrompt === false, 'Esc 取消移动输入态')
  expect((await historyDepth()) === cancelDepth, 'Esc 取消移动零写入')

  /* ───────── ⑩ 批量删除 / Delete 键 / 插入保持焦点 ───────── */
  await selectCurve(polyA)
  await waitUntil(async () => (await objectOf(polyA)).points.length === 4, '批量删除前 A 有 4 点')
  await setSelection([
    { curveId: polyA, groupIndex: 0, pointIndex: 0 },
    { curveId: polyA, groupIndex: 0, pointIndex: 1 },
  ])
  const delDepth = await historyDepth()
  await clickCommand('cad3d.controlpoints.delete')
  const deleted = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return object.points.length === 2 ? object : null
  }, '批量删除 2 个控制点')
  expect(deleted.points.length === 2, '批量删除一次删 2 点', JSON.stringify(deleted.points))
  expect((await selectionSet()).length === 0, '批量删除后清空控制点选择')
  expect((await geoState()).selectedIds.includes(polyA), '批量删除后对象选择保留 A')
  await waitUntil(async () => (await historyDepth()) === delDepth + 1, '批量删除一条 undo')
  await undo('批量删除')
  await waitUntil(async () => (await objectOf(polyA)).points.length === 4, 'undo 恢复 A 的 4 点')

  // 低于最小点数：整批拒绝、零写入。
  await setSelection([
    { curveId: polyA, groupIndex: 0, pointIndex: 0 },
    { curveId: polyA, groupIndex: 0, pointIndex: 1 },
    { curveId: polyA, groupIndex: 0, pointIndex: 2 },
  ])
  const tooManyDepth = await historyDepth()
  await clickCommand('cad3d.controlpoints.delete')
  await wait(350)
  expect((await objectOf(polyA)).points.length === 4, '低于最小点数拒绝删除（4 点仍在）')
  expect((await historyDepth()) === tooManyDepth, '拒绝删除零写入')
  expect((await toasts()).includes('最小值'), '拒绝原因含最小点数', await toasts())
  await page.evaluate(() => window.__cad3dGeo.clearControlPointSelection())

  // Delete 键 = 同一批量删除命令。
  await selectCurve(polyA)
  await setSelection([
    { curveId: polyA, groupIndex: 0, pointIndex: 2 },
    { curveId: polyA, groupIndex: 0, pointIndex: 3 },
  ])
  const keyDepth = await historyDepth()
  await focusCanvas()
  await page.keyboard.press('Delete')
  const keyDeleted = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return object.points.length === 2 ? object : null
  }, 'Delete 键批量删除控制点')
  expect(keyDeleted.points.length === 2, 'Delete 键删除 2 个控制点（不是整条曲线）')
  expect((await geoState()).document.objects.some((object) => object.id === polyA), 'Delete 键没有删掉曲线对象')
  await waitUntil(async () => (await historyDepth()) === keyDepth + 1, 'Delete 键一条 undo')
  await undo('Delete 键删除')

  // 插入控制点：仍保持“当前焦点”，一条 undo。
  await selectCurve(polyA)
  await setSelection([{ curveId: polyA, groupIndex: 0, pointIndex: 1 }])
  const insertDepth = await historyDepth()
  await clickCommand('cad3d.controlpoints.insert')
  const inserted = await waitUntil(async () => {
    const object = await objectOf(polyA)
    return object.points.length === 5 ? object : null
  }, '插入控制点')
  expect(inserted.points.length === 5, '插入后 5 点')
  const insertedSelection = await selectionSet()
  expect(
    insertedSelection.length === 1 && insertedSelection[0].pointIndex === 2,
    '插入后焦点保持在插入点',
    JSON.stringify(insertedSelection),
  )
  await waitUntil(async () => (await historyDepth()) === insertDepth + 1, '插入一条 undo')
  await undo('插入控制点')

  /* ───────── ⑪ 权重/节点命令仍在 + 对象选择未破坏 ───────── */
  expect((await selectionSet()).length === 1, '回归：控制点选择仍有焦点')
  expect((await geoState()).selectedIds.includes(polyA), '回归：对象选择包含 A')
  for (const commandId of [
    'cad3d.geo.nurbs-weight',
    'cad3d.nurbs.insert-knot',
    'cad3d.nurbs.remove-knot',
  ]) {
    expect(
      (await activateTabForCommand(commandId)) === true,
      `权重/节点命令仍注册：${commandId}`,
    )
  }
  expect(
    (await page.locator('.bio-shell-ribbon-button[data-command^="cad3d.controlpoints."]').count()) === 6,
    '「控制点」命令组注册 6 条命令',
  )

  /* ───────── ⑫ 收尾：0 错误 ───────── */
  await page.evaluate(() => window.__cad3dGeo.pointsOff())
  await wait(250)
  expect((await controlPoints()).enabled === false, 'PointsOff 关闭控制点模式')
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  // 原生 OCCT sidecar 未配置时内核状态请求会 503；这是既有环境边界（P232 同口径），
  // 只过滤“Failed to load resource”，其它 console error 仍算失败。
  const unexpectedConsole = consoleErrors.filter(
    (entry) => !/Failed to load resource/.test(entry.text),
  )
  expect(
    unexpectedConsole.length === 0,
    '0 非预期 console error',
    unexpectedConsole.map((entry) => entry.text).join(' | '),
  )
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
  note(`检查项：${checks.filter((check) => check.pass).length}/${checks.length} 通过`)
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (page !== null && originalSnapTypes !== null) {
    await page
      .evaluate((types) => window.__cad3dGeo.setSnapTypes(types), originalSnapTypes)
      .catch(() => {})
    await page.evaluate(() => window.__cad3dGeo.setGumballEnabled(true)).catch(() => {})
  }
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(600)
  }
  const pass = checks.filter((check) => check.pass).length
  const total = checks.length
  note(`RESULT ${pass}/${total}${fatal === null ? '' : '（有 FATAL）'}`)
  rmSync(LOG_PATH, { force: true })
  const text = `${log.join('\n')}\n`
  // 只写验收日志，不写截图；失败时用退出码让 CI/人工都看得见。
  try {
    const { writeFileSync } = await import('node:fs')
    writeFileSync(LOG_PATH, text)
  } catch {
    // 日志写失败不影响退出码。
  }
  // playwright 关闭/子进程管道可能让事件循环悬着；验收脚本显式退出。
  process.exit(fatal === null && pass === total && total >= 35 ? 0 : 1)
}

/** 小工具：等待一个条件成立（用于“HUD 已在拖拽中”这类断言）。 */
async function watchFor(run, timeoutMs = 10000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await run()) return true
    await wait(80)
  }
  return false
}
