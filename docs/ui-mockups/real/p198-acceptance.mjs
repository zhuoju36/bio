/**
 * P198 真机验收：CPlane 三点交互 + 命名保存/加载（只改客户端）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p198-acceptance.mjs
 *
 * 自起演示服务（端口 5263，隔离 /tmp/p198-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 3 个斜平面定义点 + 3 个共线点；
 *  ② 「设置工作平面…」真实点三下：原点 / X / Y → 断言 origin/xAxis/normal 与状态栏；
 *  ③ 在斜平面内用网格捕捉拾取多段线顶点 → 断言顶点满足 |dot(p-origin,normal)| < 1e-6；
 *  ④ 保存命名「斜屋面」→ 刷新页面验证 localStorage 持久化 → 切回 World；
 *  ⑤ 管理工作平面：加载 → 平面/状态恢复；删除 → 列表为空；
 *  ⑥ 共线三点 → 可操作错误且退回到第 3 点；Esc 取消整条；
 *  ⑦ 0 pageerror / 0 非预期 console error；截图写 /tmp/p198-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P198_PORT ?? 5263)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p198-arch-data'
const WORKSPACE_DIR = '/tmp/p198-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p198-verify-log.txt')
const STORAGE_KEY = 'bio.cad3d.cplanes.v1'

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
  typeof actual === 'number' && Math.abs(actual - expected) <= tolerance
const approxPoint = (actual, expected, tolerance = 1e-6) =>
  Array.isArray(actual) &&
  actual.length >= expected.length &&
  expected.every((value, axis) => approx(actual[axis], value, tolerance))
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}
function unit(a) {
  const length = Math.hypot(...a)
  return [a[0] / length, a[1] / length, a[2] / length]
}
function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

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

  /* ───────── ① API 造夹具：斜平面三点 + 共线三点 ───────── */
  // 斜屋面：原点 / X 方向点 / Y 方向点都不在 XY 世界平面内。
  const planePoints = [
    [0, 0, 0],
    [6, 0, 3],
    [0, 6, -3],
  ]
  // 共线三点：同一条世界 X 方向直线上的三个点。
  const collinearPoints = [
    [-6, 10, 0],
    [-3, 10, 0],
    [0, 10, 0],
  ]
  const createdPoints = await postJson('/api/geo/objects/batch', {
    objects: [...planePoints, ...collinearPoints].map((point) => ({ kind: 'point', point })),
  })
  const pointIds = (createdPoints.json?.document?.objects ?? []).map((object) => object.id)
  expect(
    createdPoints.status === 200 && pointIds.length === 6,
    'API 创建 6 个点（3 斜平面 + 3 共线）',
    `${createdPoints.status}/${pointIds.length}`,
  )
  const planePointIds = pointIds.slice(0, 3)
  const collinearPointIds = pointIds.slice(3)

  const expectedNormal = unit(cross(sub(planePoints[1], planePoints[0]), sub(planePoints[2], planePoints[0])))
  const expectedXAxis = unit(sub(planePoints[1], planePoints[0]))
  note(`斜平面期望法向 ${expectedNormal.map((value) => value.toFixed(6)).join(', ')}`)

  /* ───────── ② 打开页面 ───────── */
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push({ text: message.text(), url: message.location().url })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  // 重名保存必须走表单内联确认，不允许弹原生 confirm；这里记录并兜底关闭。
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })

  async function openApp({ reload = false } = {}) {
    if (reload) await page.reload({ waitUntil: 'load' })
    else await page.goto(BASE, { waitUntil: 'load' })
    await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
    await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
    await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
    await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
    await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()
    await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  }

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const documentObjects = async () => (await geoState()).document.objects
  const cplane = () => page.evaluate(() => window.__cad3dGeo.cplane())
  const cplanePick = () => page.evaluate(() => window.__cad3dGeo.cplanePick())
  const savedPlanes = () => page.evaluate(() => window.__cad3dGeo.cplaneSaved())
  const projectWorld = (point) => page.evaluate((target) => window.__cad3dGeo.projectPoint(target), point)
  const projectObject = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const hintText = () =>
    page
      .locator('.bio-cad3d-geo-hint')
      .innerText()
      .then((text) => text.trim())
      .catch(() => '')
  const statusText = () =>
    page
      .locator('.bio-status-item[data-command="cad3d.cplane.status"]')
      .innerText()
      .then((text) => text.trim())
      .catch(() => '')
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const pickingCanvas = () => page.locator('canvas.bio-cad3d-canvas.bio-cad3d-picking').count()
  const clickCommand = async (id) => {
    await page.locator(`[data-command="${id}"]`).first().click()
    await wait(120)
  }
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const clickObject = async (id, label) => {
    const target = await projectObject(id)
    if (target === null) throw new Error(`投影失败：${label}`)
    await page.mouse.move(target.x, target.y, { steps: 3 })
    await wait(120)
    await page.mouse.click(target.x, target.y)
    await wait(220)
    return target
  }
  const clickPlaneWorld = async (point, label) => {
    const target = await projectWorld(point)
    if (target === null) throw new Error(`投影失败：${label}`)
    await page.mouse.move(target.x, target.y, { steps: 3 })
    await wait(120)
    await page.mouse.click(target.x, target.y)
    await wait(220)
    return target
  }
  const planeWorld = async (u, v) => {
    const plane = await cplane()
    return [
      plane.origin[0] + plane.xAxis[0] * u + plane.yAxis[0] * v,
      plane.origin[1] + plane.xAxis[1] * u + plane.yAxis[1] * v,
      plane.origin[2] + plane.xAxis[2] * u + plane.yAxis[2] * v,
    ]
  }

  await openApp()
  await waitUntil(async () => (await documentObjects()).length === 6, 'UI 同步 6 个对象')
  expect((await cplane()).label === 'World XY', '初始工作平面 World XY', (await cplane()).label)

  // 先 fit 再切顶视：fit() 会把相机方向重置成默认 iso，顺序反了就不是顶视。
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(200)
  await page.evaluate(() => window.__cad3dGeo.setView('top'))
  await wait(400)

  /* ───────── ③ 三点设置斜平面 ───────── */
  await clickCommand('cad3d.cplane.set')
  await waitUntil(async () => (await pickingCanvas()) === 1, '三点拾取模式激活')
  expect((await cplanePick()).active === true, '命令进入三点拾取', JSON.stringify(await cplanePick()))
  expect((await hintText()).includes('1/3'), '第一步提示 1/3', await hintText())

  await clickObject(planePointIds[0], '原点')
  const afterOrigin = await cplanePick()
  expect(afterOrigin.stage === 1 && afterOrigin.points.length === 1, '第 1 点后进度 2/3', JSON.stringify(afterOrigin))
  expect((await hintText()).includes('2/3'), '提示切到 2/3', await hintText())

  await clickObject(planePointIds[1], 'X 方向点')
  const afterX = await cplanePick()
  expect(afterX.stage === 2 && afterX.points.length === 2, '第 2 点后进度 3/3', JSON.stringify(afterX))
  expect((await hintText()).includes('3/3'), '提示切到 3/3', await hintText())

  await clickObject(planePointIds[2], 'Y 方向点')
  await waitUntil(async () => (await cplanePick()).active === false, '三点完成后退出拾取')
  expect((await pickingCanvas()) === 0, '完成后十字光标关闭')

  const custom = await cplane()
  expect(custom.label === '自定义', '状态栏标签为「自定义」', custom.label)
  expect(custom.text === '工作平面：自定义', '状态文案「工作平面：自定义」', custom.text)
  expect((await statusText()) === '工作平面：自定义', '状态栏 DOM 同步', await statusText())
  expect(approxPoint(custom.origin, planePoints[0], 1e-9), '原点 = 第 1 点', JSON.stringify(custom.origin))
  expect(approxPoint(custom.xAxis, expectedXAxis, 1e-9), 'X 轴 = 原点→第 2 点方向', JSON.stringify(custom.xAxis))
  expect(approxPoint(custom.normal, expectedNormal, 1e-9), '法向 = (B−A)×(C−A) 归一', JSON.stringify(custom.normal))
  const detailHint = await hintText()
  expect(
    detailHint.includes('原点') && detailHint.includes('X (') && detailHint.includes('Y ('),
    '完成后 hint 显示 origin/X/Y',
    detailHint,
  )
  await screenshot('p198-01-oblique-plane.png')

  /* ───────── ④ 斜平面内拾取多段线顶点 ───────── */
  const objectsBeforePolyline = (await documentObjects()).length
  await clickCommand('cad3d.geo.polyline')
  await waitUntil(async () => (await pickingCanvas()) === 1, '多段线拾取模式激活')
  const pickCandidates = [
    [2, 2],
    [3, 2],
    [3, 3],
  ]
  for (let index = 0; index < pickCandidates.length; index += 1) {
    const [u, v] = pickCandidates[index]
    const world = await planeWorld(u, v)
    await clickPlaneWorld(world, `平面内点 (${u},${v})`)
    await waitUntil(
      async () => (await documentObjects()).length === objectsBeforePolyline + index + 1,
      `第 ${index + 1} 个网格捕捉构造点落盘`,
    )
  }
  await page.keyboard.press('Enter')
  const objectsAfterPolyline = await waitUntil(async () => {
    const objects = await documentObjects()
    return objects.length === objectsBeforePolyline + 4 ? objects : null
  }, '多段线创建完成（3 构造点 + 1 多段线）')
  const newObjects = objectsAfterPolyline.slice(objectsBeforePolyline)
  const newPoints = newObjects.filter((object) => object.kind === 'point')
  const polyline = newObjects.find((object) => object.kind === 'polyline')
  expect(newPoints.length === 3, '网格捕捉在平面内建了 3 个构造点', String(newPoints.length))
  expect(polyline !== undefined, '多段线对象已创建', JSON.stringify(newObjects.map((object) => object.kind)))
  const pointById = new Map(
    objectsAfterPolyline.filter((object) => object.kind === 'point').map((object) => [object.id, object]),
  )
  const planeDistance = (point) =>
    Math.abs(dot(sub(point, custom.origin), custom.normal))
  const pointsOnPlane = newPoints.every((object) => planeDistance(object.point) < 1e-6)
  expect(
    pointsOnPlane,
    '3 个新顶点都在斜平面内（|dot(p−origin,normal)| < 1e-6）',
    newPoints.map((object) => planeDistance(object.point)).join(', '),
  )
  const polylineVertices = (polyline?.points ?? [])
    .map((id) => pointById.get(id)?.point ?? null)
    .filter((point) => point !== null)
  expect(polylineVertices.length === 3, '多段线引用 3 个顶点', String(polylineVertices.length))
  expect(
    polylineVertices.every((point) => planeDistance(point) < 1e-6),
    '多段线顶点都在斜平面内',
    polylineVertices.map((point) => planeDistance(point)).join(', '),
  )

  /* ───────── ⑤ 命名保存 + 刷新后仍在 ───────── */
  await clickCommand('cad3d.cplane.save')
  await page.waitForSelector('[data-geo-dialog="cplane-save"]', { timeout: 30000 })
  expect(true, '保存对话框打开（data-geo-dialog="cplane-save"）')
  const saveHint = await page.locator('[data-geo-dialog="cplane-save"] .bio-geo-dialog-hint').innerText()
  expect(saveHint.includes('原点') && saveHint.includes('法向'), '保存对话框显示当前平面详情', saveHint)
  await page.locator('[data-geo-dialog="cplane-save"] [data-geo-param="name"]').fill('斜屋面')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="cplane-save"]', { state: 'detached', timeout: 30000 })

  const saved = await savedPlanes()
  expect(saved.ok === true && saved.planes.length === 1, '保存后本机列表 1 条', JSON.stringify(saved))
  expect(saved.planes[0]?.name === '斜屋面', '保存名「斜屋面」', saved.planes[0]?.name)
  expect((await cplane()).savedName === '斜屋面', '保存后状态栏带保存名', String((await cplane()).savedName))
  expect((await cplane()).text === '工作平面：自定义（斜屋面）', '状态文案含保存名', (await cplane()).text)
  const storedRaw = await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)
  expect(
    typeof storedRaw === 'string' && storedRaw.includes('斜屋面') && storedRaw.includes('"version":1'),
    'localStorage 写入 bio.cad3d.cplanes.v1',
    storedRaw?.slice(0, 120) ?? '',
  )

  // 重名保存：第一次提交只做内联确认（按钮变「覆盖保存」），再点一次才覆盖。
  await clickCommand('cad3d.cplane.save')
  await page.waitForSelector('[data-geo-dialog="cplane-save"]', { timeout: 30000 })
  await page.locator('[data-geo-dialog="cplane-save"] [data-geo-param="name"]').fill('斜屋面')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await wait(220)
  expect(
    (await page.locator('[data-geo-dialog="cplane-save"]').count()) === 1,
    '重名第一次提交不关窗（先确认）',
  )
  const inlineError = await page
    .locator('[data-geo-dialog="cplane-save"] .bio-geo-inline-error')
    .innerText()
  expect(inlineError.includes('已存在同名'), '重名保存内联提示', inlineError)
  const overwriteLabel = await page
    .locator('.bio-geo-dialog-footer [data-action="submit"]')
    .innerText()
  expect(overwriteLabel.includes('覆盖保存'), '主按钮改为「覆盖保存」', overwriteLabel)
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="cplane-save"]', { state: 'detached', timeout: 30000 })
  const overwritten = await savedPlanes()
  expect(
    overwritten.ok === true && overwritten.planes.length === 1,
    '覆盖保存后仍是 1 条（未产生重名）',
    JSON.stringify(overwritten),
  )
  expect(nativeDialogs.length === 0, '重名保存未弹原生 confirm', nativeDialogs.join(' | '))

  // 只读列表命令：给一句带名称/数量的回执。
  await clickCommand('cad3d.cplane.list')
  await waitUntil(async () => (await toasts()).includes('斜屋面'), '列表命令回执出现')
  const listToasts = await toasts()
  expect(
    listToasts.includes('1 个工作平面') && listToasts.includes('斜屋面'),
    '工作平面列表命令回执',
    listToasts,
  )
  await screenshot('p198-02-saved.png')

  await openApp({ reload: true })
  await waitUntil(async () => (await documentObjects()).length >= objectsAfterPolyline.length, '刷新后文档恢复')
  const afterReload = await savedPlanes()
  expect(
    afterReload.ok === true && afterReload.planes.length === 1 && afterReload.planes[0].name === '斜屋面',
    '刷新页面后命名平面仍在（localStorage 持久化）',
    JSON.stringify(afterReload),
  )
  expect((await cplane()).label === 'World XY', '刷新后当前平面回到 World（不自动加载）', (await cplane()).label)
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(200)
  await page.evaluate(() => window.__cad3dGeo.setView('top'))
  await wait(300)

  /* ───────── ⑥ 切回 World → 管理加载 → 删除 ───────── */
  await clickCommand('cad3d.cplane.world')
  expect((await cplane()).label === 'World XY', '命令切回 World XY', (await cplane()).label)
  expect(approxPoint((await cplane()).normal, [0, 0, 1], 1e-9), 'World 法向 [0,0,1]', JSON.stringify((await cplane()).normal))

  await clickCommand('cad3d.cplane.manage')
  await page.waitForSelector('[data-geo-dialog="cplane-manage"]', { timeout: 30000 })
  expect(true, '管理对话框打开（data-geo-dialog="cplane-manage"）')
  const rowCount = await page.locator('[data-geo-dialog="cplane-manage"] [data-cplane-name="斜屋面"]').count()
  expect(rowCount >= 1, '管理列表出现「斜屋面」行', String(rowCount))
  await screenshot('p198-03-manage.png')
  await page.locator('[data-geo-dialog="cplane-manage"] button[data-action="cplane-load"]').first().click()
  await page.waitForSelector('[data-geo-dialog="cplane-manage"]', { state: 'detached', timeout: 30000 })
  const loaded = await cplane()
  expect(loaded.label === '自定义（斜屋面）', '加载后状态栏显示保存名', loaded.label)
  expect(loaded.text === '工作平面：自定义（斜屋面）', '加载后状态文案', loaded.text)
  expect(approxPoint(loaded.origin, planePoints[0], 1e-9), '加载后原点恢复', JSON.stringify(loaded.origin))
  expect(approxPoint(loaded.normal, expectedNormal, 1e-9), '加载后法向恢复', JSON.stringify(loaded.normal))
  expect((await statusText()) === '工作平面：自定义（斜屋面）', '状态栏 DOM 显示保存名', await statusText())

  await clickCommand('cad3d.cplane.manage')
  await page.waitForSelector('[data-geo-dialog="cplane-manage"]', { timeout: 30000 })
  await page.locator('[data-geo-dialog="cplane-manage"] button[data-action="cplane-delete"]').first().click()
  await waitUntil(
    async () => (await page.locator('[data-role="cplane-empty"]').count()) === 1,
    '删除后管理列表显示空状态',
  )
  expect(true, '删除后列表为空状态')
  const afterDelete = await savedPlanes()
  expect(afterDelete.ok === true && afterDelete.planes.length === 0, '删除后本机列表 0 条', JSON.stringify(afterDelete))
  await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
  await page.waitForSelector('[data-geo-dialog="cplane-manage"]', { state: 'detached', timeout: 30000 })
  expect((await cplane()).savedName === null, '删除当前命名平面后状态退回自定义', String((await cplane()).savedName))

  /* ───────── ⑦ 共线三点错误 / Esc 取消 ───────── */
  await clickCommand('cad3d.cplane.world')
  expect((await cplane()).label === 'World XY', '共线测试前回到 World XY', (await cplane()).label)

  await clickCommand('cad3d.cplane.set')
  await waitUntil(async () => (await pickingCanvas()) === 1, '共线测试：三点拾取激活')
  await clickObject(collinearPointIds[0], '共线原点')
  await clickObject(collinearPointIds[1], '共线 X 点')
  await clickObject(collinearPointIds[2], '共线 Y 点')
  await wait(240)
  const collinearState = await cplanePick()
  expect(collinearState.active === true, '共线失败后仍停留在拾取模式', JSON.stringify(collinearState))
  expect(
    collinearState.stage === 2 && collinearState.points.length === 2,
    '共线错误退回到第 3 点重拾（前两点保留）',
    JSON.stringify(collinearState),
  )
  const collinearToasts = await toasts()
  expect(collinearToasts.includes('共线'), '错误提示包含「共线」', collinearToasts)
  expect((await cplane()).label === 'World XY', '共线失败不改变当前工作平面', (await cplane()).label)

  await page.keyboard.press('Escape')
  await waitUntil(async () => (await cplanePick()).active === false, 'Esc 取消共线拾取')
  expect((await pickingCanvas()) === 0, 'Esc 后十字光标关闭')

  await clickCommand('cad3d.cplane.set')
  await waitUntil(async () => (await pickingCanvas()) === 1, 'Esc 测试：三点拾取激活')
  await clickObject(planePointIds[0], 'Esc 前先点原点')
  expect((await cplanePick()).points.length === 1, 'Esc 前已收 1 点')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await cplanePick()).active === false, 'Esc 取消整条三点拾取')
  expect((await pickingCanvas()) === 0 && (await hintText()) === '', 'Esc 后退出拾取并清空 hint')
  expect((await cplane()).label === 'World XY', 'Esc 取消不改变当前工作平面', (await cplane()).label)

  /* ───────── ⑧ 收尾：控制台与截图 ───────── */
  for (const entry of consoleErrors) note(`CONSOLE ${entry.url} ${entry.text}`)
  const unexpectedConsole = consoleErrors.filter(({ text, url }) => {
    if (/favicon|Download the React DevTools/.test(text)) return false
    if (/status of 503/.test(text) && /\/api\/(surface|solid|mesh|brep|struct)/.test(url)) return false
    return true
  })
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.map((entry) => entry.text).join(' | '))
  await screenshot('p198-04-final.png')
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (fatal !== null && page !== null) {
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p198-failure.png') }).catch(() => {})
  }
  if (browser !== null) await Promise.race([browser.close().catch(() => {}), wait(5000)])
  if (server !== null) server.child.kill('SIGKILL')
}

const passed = checks.filter((check) => check.pass).length
const total = checks.length
const summary = [
  '# P198 真机验收（CPlane 三点交互 + 命名保存/加载）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 检查项：${passed}/${total} PASS；FAIL ${total - passed}`,
  `- 运行：${fatal === null && passed === total ? '完成' : '失败'}`,
  '',
  ...log,
]
writeFileSync(LOG_PATH, `${summary.join('\n')}\n`, 'utf8')
console.log(`\n${passed}/${total} PASS；日志 ${LOG_PATH}`)
process.exit(fatal !== null || passed !== total ? 1 : 0)
