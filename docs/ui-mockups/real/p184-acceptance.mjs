/**
 * P184 真机冒烟：M7 Rhino 式交互（框选/多选、Gumball、变换、捕捉、缩放全图）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p184-acceptance.mjs
 *
 * 自起演示服务（端口 5252，隔离 /tmp/p184-acc-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造点/线/圆/网格（网格用 bio-geo 的 encodeMesh 生成单位立方体）；
 *  ② HTTP 批量更新端点：一次 update/batch = 一条 undo；失败零写入；
 *  ③ UI：单击选择、Ctrl 切换、Shift 追加、Esc 清空、全选/反选/清空；
 *  ④ 框选：左→右窗口选择、右→左交叉选择（真实鼠标拖拽）；
 *  ⑤ 移动/旋转/缩放/复制对话框 + 一条 undo 还原；
 *  ⑥ Gumball：选中即显示、拖 Z 轴实时预览、松开一次批量提交、undo 还原；
 *  ⑦ 捕捉：端点/中点标记、开关与状态栏「捕捉：关」、中点自动建构造点；
 *  ⑧ 缩放全图 + 顶/前/右标准视图（相机姿态断言）；
 *  ⑨ 控制台 0 非预期 error；截图写 /tmp/p184-*.png；日志写 p184-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { encodeMesh } from '../../../packages/bio-geo/dist/index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P184_PORT ?? 5252)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p184-acc-data'
const WORKSPACE_DIR = '/tmp/p184-acc-workspace'
const SCREENSHOT_DIR = '/tmp'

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
const approx = (actual, expected, tolerance = 1e-6) =>
  Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 30000, intervalMs = 100) {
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
const getJson = (path) => requestJson(path)

/** 启动演示服务并收集日志。 */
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

async function waitForServer(timeoutMs = 120000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await getJson('/api/geo/state')
      if (state.status === 200 || state.status === 503) return state
    } catch {
      // 服务未就绪。
    }
    await wait(200)
  }
  throw new Error(`演示服务未就绪（${timeoutMs} ms）`)
}

/** 单位立方体（放 +X 20 m 处，和点/线/圆错开）。 */
function cubeMesh() {
  const offset = 20
  const positions = new Float32Array([
    offset, 0, 0, offset + 1, 0, 0, offset + 1, 1, 0, offset, 1, 0,
    offset, 0, 1, offset + 1, 0, 1, offset + 1, 1, 1, offset, 1, 1,
  ])
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ])
  return encodeMesh(positions, indices)
}

const child = startServer()
note(`演示服务 PID=${child.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)

let browser = null
let page = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  const stateResponse = await waitForServer()
  expect(stateResponse.status === 200, '演示服务已启动且 /api/geo/state 可读', String(stateResponse.status))

  /* ───────── ① API 造几何 ───────── */
  const cube = cubeMesh()
  const created = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [0, 0, 0] },
      { kind: 'point', point: [4, 0, 0] },
      { kind: 'point', point: [0, 3, 0] },
      { kind: 'point', point: [10, 0, 0] },
      { kind: 'line', start: 'pt-1', end: 'pt-2' },
      { kind: 'circle', center: 'pt-3', normal: [0, 0, 1], radius: 1 },
      {
        kind: 'mesh',
        positionsBase64: cube.positionsBase64,
        indicesBase64: cube.indicesBase64,
      },
    ],
  })
  const baseObjects = created.json?.document?.objects ?? []
  expect(created.status === 200, 'API 批量创建点/线/圆/网格', String(created.status))
  expect(baseObjects.length === 7, '夹具 7 个对象（4 点 + 线 + 圆 + 网格）', String(baseObjects.length))
  expect(
    baseObjects.some((object) => object.kind === 'mesh'),
    '夹具含网格对象',
    baseObjects.map((object) => object.kind).join(','),
  )
  const baseDepth = created.json?.history?.depth ?? 0

  /* ───────── ② HTTP 批量更新：一条 undo / 失败零写入 ───────── */
  const movedPoints = await postJson('/api/geo/update/batch', {
    patches: [
      { id: 'pt-4', patch: { point: [11, 0, 0] } },
      { id: 'pt-3', patch: { point: [0, 4, 0] } },
    ],
  })
  expect(movedPoints.status === 200, 'update/batch 一次提交两条 patch', String(movedPoints.status))
  expect(
    movedPoints.json?.history?.depth === baseDepth + 1,
    '批量更新只增加一条历史',
    `depth=${movedPoints.json?.history?.depth}（base ${baseDepth}）`,
  )
  expect(
    movedPoints.json?.history?.undoLabel === '批量更新几何对象',
    '批量更新历史标签',
    String(movedPoints.json?.history?.undoLabel),
  )
  const undoneBatch = await postJson('/api/geo/undo', {})
  expect(
    undoneBatch.json?.history?.depth === baseDepth &&
      undoneBatch.json?.document?.objects?.find?.((object) => object.id === 'pt-4')?.point?.[0] === 10,
    '一条 undo 还原整批坐标',
    JSON.stringify(undoneBatch.json?.document?.objects?.find?.((object) => object.id === 'pt-4')),
  )
  const unknownPatch = await postJson('/api/geo/update/batch', {
    patches: [{ id: 'pt-99', patch: { point: [0, 0, 0] } }],
  })
  expect(unknownPatch.status === 404, '批量更新未知 id → 404', String(unknownPatch.status))
  const degenerate = await postJson('/api/geo/update/batch', {
    patches: [
      { id: 'pt-1', patch: { point: [5, 5, 5] } },
      { id: 'pt-2', patch: { point: [5, 5, 5] } },
    ],
  })
  expect(degenerate.status === 422, '批量更新几何非法 → 422', String(degenerate.status))
  const afterFailures = await getJson('/api/geo/state')
  expect(
    afterFailures.json?.history?.depth === baseDepth &&
      afterFailures.json?.document?.objects?.find?.((object) => object.id === 'pt-1')?.point?.[0] === 0,
    '批量更新失败零写入（历史与坐标都不变）',
    `depth=${afterFailures.json?.history?.depth}`,
  )

  /* ───────── ③ 打开页面 ───────── */
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 120000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const selectedIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const gumball = () => page.evaluate(() => window.__cad3dGeo.gumball())
  const snapInfo = () => page.evaluate(() => window.__cad3dGeo.snapInfo())
  const cameraState = () => page.evaluate(() => window.__cad3dGeo.cameraState())
  const pointOf = (id) =>
    page.evaluate(
      (objectId) => window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId)?.point,
      id,
    )
  const ribbon = (id) => page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`)
  const clickCommand = (id) => ribbon(id).click()
  const statusText = async () => (await page.locator('.bio-status').innerText()).replace(/\n/g, ' | ')
  const screenshot = async (name) => {
    // toast 是 4.2 s 自动消失的瞬时反馈；截图前清掉它们，证据图里不遮右栏
    // （不改文档/选择，只影响这一帧的展示）。
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const fillDialog = async (dialog, values) => {
    for (const [param, value] of Object.entries(values)) {
      await page
        .locator(`[data-geo-dialog="${dialog}"] [data-geo-param="${param}"]`)
        .fill(String(value))
    }
  }
  const submitDialog = async (dialog) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    await page.waitForSelector(`[data-geo-dialog="${dialog}"]`, { state: 'detached', timeout: 120000 })
  }
  const closeDialog = async (dialog) => {
    await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
    await page.waitForSelector(`[data-geo-dialog="${dialog}"]`, { state: 'detached', timeout: 30000 })
  }
  const clickUndo = async () => {
    await clickCommand('cad3d.geo.undo')
    await waitUntil(
      async () => (await geoState()).history.depth === baseDepth,
      `undo 回到历史深度 ${baseDepth}`,
    )
  }

  await waitUntil(async () => (await geoState()).loaded === true, 'UI 几何会话加载完成')

  /* ───────── ④ 命令注册 ───────── */
  for (const id of [
    'cad3d.edit.select-all',
    'cad3d.edit.select-invert',
    'cad3d.edit.select-none',
    'cad3d.edit.move',
    'cad3d.edit.rotate',
    'cad3d.edit.scale',
    'cad3d.edit.copy',
    'cad3d.snap.toggle',
    'cad3d.snap.grid',
    'cad3d.view.zoom-extents',
    'cad3d.view.top',
    'cad3d.view.front',
    'cad3d.view.right',
  ]) {
    expect((await ribbon(id).count()) === 1, `命令存在：${id}`)
  }

  /* ───────── ⑤ 选择：单击 / Ctrl / Shift / Esc / 命令 ───────── */
  const linePoint = await project('cv-1')
  await page.mouse.click(linePoint.x, linePoint.y)
  await waitUntil(async () => (await selectedIds()).length === 1, '单击选中 1 个对象')
  expect((await selectedIds())[0] === 'cv-1', '单击选中直线 cv-1', JSON.stringify(await selectedIds()))
  const p1 = await project('pt-1')
  await page.keyboard.down('Control')
  await page.mouse.click(p1.x, p1.y)
  await page.keyboard.up('Control')
  await waitUntil(async () => (await selectedIds()).length === 2, 'Ctrl 加选到 2 个')
  expect((await selectedIds()).includes('pt-1'), 'Ctrl 切换后包含 pt-1', JSON.stringify(await selectedIds()))
  const p2 = await project('pt-2')
  await page.keyboard.down('Shift')
  await page.mouse.click(p2.x, p2.y)
  await page.keyboard.up('Shift')
  await waitUntil(async () => (await selectedIds()).length === 3, 'Shift 追加到 3 个')
  expect(
    (await page.evaluate(() => window.__cad3dGeo.selectionSummary())).text === '2 点 · 1 直线',
    '选择摘要「2 点 · 1 直线」',
    JSON.stringify(await page.evaluate(() => window.__cad3dGeo.selectionSummary())),
  )
  expect(/选中 3/.test(await statusText()), '状态栏显示选中数量 3', (await statusText()).slice(0, 160))
  expect(
    (await page.locator('.bio-geo-panel-selection').innerText()).includes('选中 3'),
    '右栏面板显示选中数量',
    await page.locator('.bio-geo-panel-selection').innerText(),
  )
  await screenshot('p184-01-select.png')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await selectedIds()).length === 0, 'Esc 清空选择')
  expect(/选择：无/.test(await statusText()), '状态栏显示「选择：无」')
  await clickCommand('cad3d.edit.select-all')
  await waitUntil(async () => (await selectedIds()).length === 7, '全选 7 个对象')
  expect((await selectedIds()).length === 7, '全选可见未锁定对象（7）', String((await selectedIds()).length))
  await clickCommand('cad3d.edit.select-none')
  await waitUntil(async () => (await selectedIds()).length === 0, '清空选择命令')
  await page.mouse.click(p1.x, p1.y)
  await waitUntil(async () => (await selectedIds()).length === 1, '单选 pt-1')
  await clickCommand('cad3d.edit.select-invert')
  await waitUntil(async () => (await selectedIds()).length === 6, '反选 6 个对象')
  expect((await selectedIds()).length === 6, '反选只包含可见未锁定对象（6）', JSON.stringify(await selectedIds()))
  await clickCommand('cad3d.edit.select-none')

  /* ───────── ⑥ 框选：窗口 / 交叉 ───────── */
  const pa = await project('pt-1')
  const pb = await project('pt-2')
  const windowStart = { x: Math.min(pa.x, pb.x) - 40, y: Math.min(pa.y, pb.y) - 40 }
  const windowEnd = { x: Math.max(pa.x, pb.x) + 40, y: Math.max(pa.y, pb.y) + 40 }
  await page.mouse.move(windowStart.x, windowStart.y)
  await page.mouse.down()
  await page.mouse.move(windowEnd.x, windowEnd.y, { steps: 8 })
  const boxVisible = await page.locator('.bio-cad3d-box').isVisible()
  await page.mouse.up()
  await waitUntil(async () => (await selectedIds()).length > 0, '窗口框选命中')
  const windowIds = await selectedIds()
  expect(boxVisible, '拖拽时显示半透明选择矩形')
  expect(
    windowIds.includes('cv-1') && windowIds.includes('pt-1') && windowIds.includes('pt-2'),
    '窗口选择（左→右）包含线与两个端点',
    JSON.stringify(windowIds),
  )
  await screenshot('p184-02-box.png')
  // 交叉选择：右→左围住圆（circle 的投影包围盒）
  const pc = await project('cv-2')
  await page.mouse.move(pc.x + 90, pc.y + 90)
  await page.mouse.down()
  await page.mouse.move(pc.x - 90, pc.y - 90, { steps: 8 })
  const crossingClass = await page.locator('.bio-cad3d-box').getAttribute('class')
  await page.mouse.up()
  await waitUntil(async () => (await selectedIds()).includes('cv-2'), '交叉框选命中圆')
  expect(crossingClass.includes('is-crossing'), '右→左拖拽时矩形进入交叉样式', crossingClass)
  expect((await selectedIds()).includes('cv-2'), '交叉选择（右→左）包含圆', JSON.stringify(await selectedIds()))
  expect(!(await selectedIds()).includes('cv-1'), '交叉选择不包含远处的直线')
  await clickCommand('cad3d.edit.select-none')

  /* ───────── ⑦ 操作前后都回到基准历史深度 ───────── */
  expect((await geoState()).history.depth === baseDepth, '选择操作不改历史', String((await geoState()).history.depth))

  /* ───────── ⑧ 移动对话框：一条 undo ───────── */
  await page.mouse.click((await project('pt-2')).x, (await project('pt-2')).y)
  await waitUntil(async () => (await selectedIds())[0] === 'pt-2', '选中 pt-2')
  await clickCommand('cad3d.edit.move')
  await page.waitForSelector('[data-geo-dialog="transform-move"]', { timeout: 30000 })
  const moveParams = await page
    .locator('[data-geo-dialog="transform-move"] [data-geo-param]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-geo-param')))
  expect(moveParams.join(',') === 'dx,dy,dz', '移动对话框字段 dx/dy/dz', moveParams.join(','))
  await fillDialog('transform-move', { dx: 1, dy: 2, dz: 0.5 })
  await submitDialog('transform-move')
  await waitUntil(async () => (await geoState()).history.depth === baseDepth + 1, '移动后历史 +1')
  const moved = await pointOf('pt-2')
  expect(
    approx(moved?.[0], 5) && approx(moved?.[1], 2) && approx(moved?.[2], 0.5),
    '移动结果坐标 (5, 2, 0.5)',
    JSON.stringify(moved),
  )
  expect((await geoState()).history.undoLabel === '批量更新几何对象', '移动的撤销标签')
  await screenshot('p184-03-move.png')
  await clickUndo()
  expect(approx((await pointOf('pt-2'))?.[0], 4), '一条 undo 还原移动')

  /* ───────── ⑨ 旋转 / 缩放：绕选中中心、一条 undo ───────── */
  await page.keyboard.down('Control')
  await page.mouse.click((await project('pt-1')).x, (await project('pt-1')).y)
  await page.keyboard.up('Control')
  await waitUntil(async () => (await selectedIds()).length === 2, '选中 pt-2 + pt-1')
  await clickCommand('cad3d.edit.rotate')
  await page.waitForSelector('[data-geo-dialog="transform-rotate"]', { timeout: 30000 })
  expect(
    (await page.locator('[data-geo-dialog="transform-rotate"] [data-geo-param="angle"]').count()) === 1,
    '旋转对话框字段 angle',
  )
  await fillDialog('transform-rotate', { angle: 90 })
  await submitDialog('transform-rotate')
  await waitUntil(async () => (await geoState()).history.depth === baseDepth + 1, '旋转后历史 +1')
  const rotatedPt2 = await pointOf('pt-2')
  const rotatedPt1 = await pointOf('pt-1')
  // 选中中心为两点的包围盒中心 (2,0,0)；绕 Z 转 90°：(4,0)→(2,2)、(0,0)→(2,-2)。
  expect(
    approx(rotatedPt2?.[0], 2, 1e-4) && approx(rotatedPt2?.[1], 2, 1e-4),
    '旋转 90° 后 pt-2 ≈ (2, 2)',
    JSON.stringify(rotatedPt2),
  )
  expect(
    approx(rotatedPt1?.[0], 2, 1e-4) && approx(rotatedPt1?.[1], -2, 1e-4),
    '旋转 90° 后 pt-1 ≈ (2, -2)',
    JSON.stringify(rotatedPt1),
  )
  await clickUndo()
  expect(
    approx((await pointOf('pt-2'))?.[0], 4) && approx((await pointOf('pt-1'))?.[0], 0),
    '一条 undo 还原旋转',
  )

  await clickCommand('cad3d.edit.scale')
  await page.waitForSelector('[data-geo-dialog="transform-scale"]', { timeout: 30000 })
  expect(
    (await page.locator('[data-geo-dialog="transform-scale"] [data-geo-param="scale"]').count()) === 1,
    '缩放对话框字段 scale',
  )
  await fillDialog('transform-scale', { scale: 2 })
  await submitDialog('transform-scale')
  await waitUntil(async () => (await geoState()).history.depth === baseDepth + 1, '两点缩放历史 +1')
  const scaledPt2 = await pointOf('pt-2')
  // 中心 (2,0)：pt-2 (4,0) → (6,0)；pt-1 (0,0) → (-2,0)。
  expect(approx(scaledPt2?.[0], 6, 1e-4), '缩放 2 倍后 pt-2 = 6', JSON.stringify(scaledPt2))
  expect(approx((await pointOf('pt-1'))?.[0], -2, 1e-4), '缩放 2 倍后 pt-1 = -2')
  await clickUndo()

  /* ───────── ⑩ 复制：一条批量创建 undo ───────── */
  await page.mouse.click((await project('pt-1')).x, (await project('pt-1')).y)
  await waitUntil(async () => (await selectedIds())[0] === 'pt-1', '选中 pt-1 做复制')
  await clickCommand('cad3d.edit.copy')
  await page.waitForSelector('[data-geo-dialog="transform-copy"]', { timeout: 30000 })
  await fillDialog('transform-copy', { dx: 1, dy: 0, dz: 0 })
  await submitDialog('transform-copy')
  await waitUntil(async () => (await geoState()).document.objects.length === 8, '复制后对象 8 个')
  const copyState = await geoState()
  expect(copyState.document.objects.length === 8, '复制新增 1 个点对象（7→8）', String(copyState.document.objects.length))
  expect(copyState.history.depth === baseDepth + 1, '复制只增加一条历史', String(copyState.history.depth))
  const copied = copyState.document.objects.find(
    (object) => object.kind === 'point' && object.id !== 'pt-1' && approx(object.point?.[0], 1),
  )
  expect(copied !== undefined, '副本坐标 (1,0,0)', JSON.stringify(copied))
  expect(copyState.selectedIds.includes(copied?.id), '复制后选中副本', JSON.stringify(copyState.selectedIds))
  await screenshot('p184-04-copy.png')
  await clickUndo()
  expect((await geoState()).document.objects.length === 7, '一条 undo 撤销整次复制')

  /* ───────── ⑪ Gumball：显示、拖拽、一条 undo ───────── */
  await page.mouse.click((await project('pt-2')).x, (await project('pt-2')).y)
  await waitUntil(async () => (await selectedIds())[0] === 'pt-2', '选中 pt-2 拖 Gumball')
  const gumballState = await waitUntil(async () => {
    const value = await gumball()
    return value?.axes?.z ? value : null
  }, 'Gumball 出现')
  expect(gumballState.visible === true, '选中对象时显示 Gumball')
  expect(gumballState.axes.x !== null && gumballState.axes.y !== null && gumballState.axes.z !== null, 'Gumball 三轴端点可取')
  await page.mouse.move(gumballState.axes.z.x, gumballState.axes.z.y)
  await page.mouse.down()
  await page.mouse.move(gumballState.axes.z.x, gumballState.axes.z.y - 70, { steps: 8 })
  await waitForFunctionText(page, '.bio-cad3d-geo-hint', /移动/, 'Gumball 拖拽显示实时预览提示')
  await screenshot('p184-05-gumball.png')
  await page.mouse.up()
  await waitUntil(async () => (await geoState()).history.depth === baseDepth + 1, 'Gumball 拖拽提交一次批量更新')
  const dragged = await pointOf('pt-2')
  expect(approx(dragged?.[0], 4) && Math.abs(dragged?.[2] ?? 0) > 0.1, 'Gumball 只沿 Z 轴移动', JSON.stringify(dragged))
  expect((await geoState()).history.undoLabel === '批量更新几何对象', 'Gumball 的撤销标签')
  await clickUndo()
  expect(approx((await pointOf('pt-2'))?.[2], 0), '一条 undo 还原 Gumball 拖拽')
  await clickCommand('cad3d.edit.select-none')
  await waitUntil(async () => (await gumball()) === null, '清空选择后 Gumball 消失')
  expect((await gumball()) === null, '无选择时不显示 Gumball')

  /* ───────── ⑫ 捕捉：端点/中点标记、开关、构造点 ───────── */
  const endpointSnapAt = await project('pt-1')
  await page.mouse.move(endpointSnapAt.x + 1, endpointSnapAt.y + 1)
  await waitUntil(async () => (await snapInfo())?.hit?.type === 'endpoint', '捕捉端点')
  const endpointSnap = await snapInfo()
  expect(endpointSnap.hit.label === '端点', '捕捉标记文字「端点」', JSON.stringify(endpointSnap.hit))
  expect(endpointSnap.hit.objectId === 'pt-1', '端点捕捉带对象 id')
  expect(
    (await page.locator('[data-role="cad3d-snap"]').isVisible()) &&
      (await page.locator('.bio-cad3d-snap-label').innerText()) === '端点',
    '视口显示小方框 + 类型文字',
  )
  expect(/捕捉：开/.test(await statusText()), '状态栏显示「捕捉：开」')
  await screenshot('p184-06-snap.png')
  // 中点候选：透视下中点不在屏幕两端的几何中点，用 snapProbe 找真实屏幕位置。
  const probe = await page.evaluate(
    ([x, y]) => window.__cad3dGeo.snapProbe(x, y),
    [endpointSnapAt.x, endpointSnapAt.y],
  )
  const midpoint = probe.candidates.find((candidate) => candidate.type === 'midpoint')
  expect(midpoint !== undefined && midpoint.page !== null, '捕捉候选含中点', JSON.stringify(midpoint))
  await page.mouse.move(midpoint.page.x + 1, midpoint.page.y + 1)
  await waitUntil(async () => (await snapInfo())?.hit?.type === 'midpoint', '捕捉中点')
  expect((await snapInfo()).hit.label === '中点', '捕捉标记文字「中点」')
  // 关闭捕捉：标记消失、状态栏「捕捉：关」。
  await clickCommand('cad3d.snap.toggle')
  await page.mouse.move(endpointSnapAt.x + 1, endpointSnapAt.y + 1)
  await waitUntil(async () => (await snapInfo())?.enabled === false, '捕捉关闭')
  expect((await snapInfo()).hit === null, '关闭捕捉后无标记')
  expect(/捕捉：关/.test(await statusText()), '状态栏显示「捕捉：关」')
  await clickCommand('cad3d.snap.toggle')
  await waitUntil(async () => (await snapInfo())?.enabled === true, '捕捉重新开启')

  // 直线命令：端点 + 中点 → 中点自动建构造点，再提交直线（点创建与线各一条 undo）。
  await page.mouse.move(endpointSnapAt.x + 1, endpointSnapAt.y + 1)
  await clickCommand('cad3d.geo.line')
  await waitUntil(async () => (await page.locator('.bio-cad3d-geo-hint').innerText()).includes('直线'), '进入直线拾取')
  await page.mouse.click(endpointSnapAt.x + 1, endpointSnapAt.y + 1)
  await waitForFunctionText(page, '.bio-cad3d-geo-hint', /终点/, '已选起点，等待终点')
  await page.mouse.move(midpoint.page.x + 1, midpoint.page.y + 1)
  await waitUntil(async () => (await snapInfo())?.hit?.type === 'midpoint', '终点处捕捉中点')
  await page.mouse.click(midpoint.page.x + 1, midpoint.page.y + 1)
  await waitUntil(async () => (await geoState()).document.objects.length === 9, '捕捉建点 + 创建直线')
  const constructionState = await geoState()
  expect(constructionState.document.objects.length === 9, '中点自动建构造点并创建直线（7→9）', String(constructionState.document.objects.length))
  const createdLine = constructionState.document.objects.find((object) => object.kind === 'line' && object.id !== 'cv-1')
  expect(createdLine !== undefined, '新直线存在', JSON.stringify(createdLine))
  expect(
    constructionState.document.objects.some(
      (object) => object.kind === 'point' && approx(object.point?.[0], midpoint.point[0]) && approx(object.point?.[1], midpoint.point[1]),
    ),
    '中点构造点坐标与捕捉点一致',
    JSON.stringify(midpoint.point),
  )
  await clickCommand('cad3d.geo.undo')
  await waitUntil(async () => (await geoState()).history.depth === baseDepth + 1, '撤掉直线')
  await clickUndo()
  expect((await geoState()).document.objects.length === 7, '两条 undo 回到 7 个对象')

  /* ───────── ⑬ 标准视图 + 缩放全图 ───────── */
  await clickCommand('cad3d.view.top')
  await page.waitForTimeout(300)
  let camera = await cameraState()
  expect(
    approx(camera.up[0], 0) && approx(camera.up[1], 1) && camera.position[2] > camera.target[2],
    '顶视图：相机在 +Z 上方、up=+Y',
    JSON.stringify(camera),
  )
  await clickCommand('cad3d.view.front')
  await page.waitForTimeout(300)
  camera = await cameraState()
  expect(
    camera.position[1] < camera.target[1] && approx(camera.up[2], 1),
    '前视图：相机在 −Y 侧、up=+Z',
    JSON.stringify(camera),
  )
  await clickCommand('cad3d.view.right')
  await page.waitForTimeout(300)
  camera = await cameraState()
  expect(camera.position[0] > camera.target[0], '右视图：相机在 +X 侧', JSON.stringify(camera))
  await screenshot('p184-08-views.png')

  // 从右视图缩放到全图：相机变化，且所有对象（含 20 m 外的网格）落在视口内。
  const beforeZoom = await cameraState()
  await clickCommand('cad3d.view.zoom-extents')
  await waitUntil(async () => {
    const now = await cameraState()
    return JSON.stringify(now.position) !== JSON.stringify(beforeZoom.position)
  }, '缩放全图改变相机')
  await wait(300)
  const viewportRect = await page.evaluate(() => {
    const element = document.querySelector('.bio-cad3d-canvas')
    const rect = element.getBoundingClientRect()
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
  })
  const allProjects = []
  for (const object of (await geoState()).document.objects) {
    const projected = await project(object.id)
    allProjects.push({ id: object.id, projected })
  }
  const inside = allProjects.every(
    (entry) =>
      entry.projected !== null &&
      entry.projected.x >= viewportRect.left &&
      entry.projected.x <= viewportRect.right &&
      entry.projected.y >= viewportRect.top &&
      entry.projected.y <= viewportRect.bottom,
  )
  expect(inside, '缩放全图后所有对象投影落在视口内', JSON.stringify(allProjects))
  await screenshot('p184-07-zoom.png')

  /* ───────── ⑭ 控制台 ───────── */
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409|404|400)/i.test(text) &&
      !/status of (503|409|404|400)/i.test(text),
  )
  expect(pageErrors.length === 0, '页面无 pageerror', JSON.stringify(pageErrors))
  expect(unexpectedConsole.length === 0, '控制台无非预期 error', JSON.stringify(unexpectedConsole.slice(0, 3)))
  expect((await geoState()).history.depth === baseDepth, '收尾历史回到基准深度', String((await geoState()).history.depth))
} catch (error) {
  fatal = error
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 浏览器可能已关闭。
  }
  try {
    child.child.kill('SIGTERM')
  } catch {
    // 可能已退出。
  }
  await wait(400)
  try {
    if (child.child.exitCode === null) child.child.kill('SIGKILL')
  } catch {
    // 可能已退出。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed + (fatal === null ? 0 : 1)
const summary = [
  '# P184 真机冒烟（M7 框选/多选、Gumball、变换、捕捉、缩放全图）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 夹具：API 建 4 点 + 线 + 圆 + 单位立方体网格（7 对象）`,
  `- 检查项：${passed}/${checks.length} PASS；FAIL ${failed}`,
  fatal === null ? '- 运行：完成' : `- 运行：异常 ${fatal instanceof Error ? fatal.message : String(fatal)}`,
  '',
  ...log,
  '',
  'FAILED:',
  ...checks.filter((check) => !check.pass).map((check) => `- ${check.label}：${check.detail}`),
  '',
  '服务端日志末尾：',
  ...child.lines.slice(-12),
].join('\n')
writeFileSync(resolve(HERE, 'p184-verify-log.txt'), `${summary}\n`, 'utf8')
console.log('')
console.log(`合计：${passed}/${checks.length} PASS；FAIL ${failed}`)
console.log(`日志：${resolve(HERE, 'p184-verify-log.txt')}`)
if (failed > 0 || fatal !== null) process.exitCode = 1

/** 等一个元素的文本匹配正则（拾取命令的提示是视口内窄条，不是 toast）。 */
async function waitForFunctionText(targetPage, selector, pattern, label, timeoutMs = 20000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const text = await targetPage.locator(selector).innerText()
      if (pattern.test(text)) return text
    } catch {
      // 元素可能还没挂载。
    }
    await wait(100)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}
