/**
 * P190 真机验收：M2b 收尾 —— 曲线连接（join）+ 点到曲线投影 UI。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p190-acceptance.mjs
 *
 * 自起演示服务（端口 5258，隔离 /tmp/p190-acc-*，BIO_PROFILE=arch-scheme）：
 *  底稿：6 个点 + 4 条 v4 坐标直线（服务端把点 id 入参解析成坐标：ln-1/ln-2 共端点；
 *    ln-1/ln-3/ln-4 共 pt-1 坐标）+ 1 个圆。
 *  ① 连接：选 ln-1 + ln-2 → 点「连接」→ 1 条 3 顶点开放坐标 polyline、对象数 -1、
 *    一条 undo；undo 后 2 条直线恢复、polyline 消失、对象数还原；
 *  ② 连接错误：选 ln-1/ln-3/ln-4（共坐标 (0,0,0) 三条）→ 分叉错误列出端点与最近端点距离，零写入；
 *  ③ 投影：选 pt-5（23,0,0）+ 圆（圆心 20,0,0、r=2）→ 点「投影到曲线」→
 *    新点 (22,0,0)、距离 1 m、一条 undo；再次投影不新增点（<1e-6 去重）；
 *  ④ 不支持类型：点+直线禁用投影（原因「内核没有精确直线/折线曲线」）；
 *    直线+圆禁用连接（原因「内核无精确 join」）；
 *  ⑤ 0 pageerror、0 非预期 console error；截图 /tmp/p190-*.png；
 *    日志 p190-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P190_PORT ?? 5258)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p190-acc-data'
const WORKSPACE_DIR = '/tmp/p190-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p190-verify-log.txt')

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
      // 页面重绘 / 请求在途。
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

/** 底稿对象（浏览器加载前用 HTTP 建好，页面首屏一次读到）。 */
async function buildDocument() {
  const point = async (label, coordinates) => {
    const created = await postJson('/api/geo/objects', { kind: 'point', point: coordinates })
    expect(
      created.status === 200 && typeof created.json?.id === 'string',
      `API 建点 ${label} (${coordinates.join(',')})`,
      created.text.slice(0, 100),
    )
    return created.json.id
  }
  const p1 = await point('pt-1', [0, 0, 0])
  const p2 = await point('pt-2', [5, 0, 0])
  const p3 = await point('pt-3', [5, 5, 0])
  const p4 = await point('pt-4', [0, 5, 0])
  const p5 = await point('pt-5 待投影点', [23, 0, 0])
  const p6 = await point('pt-6 圆心', [20, 0, 0])

  const line = async (label, start, end) => {
    const created = await postJson('/api/geo/objects', { kind: 'line', start, end })
    expect(created.status === 200, `API 建线 ${label}`, created.text.slice(0, 100))
    return created.json.id
  }
  const ln1 = await line('ln-1', p1, p2)
  const ln2 = await line('ln-2', p2, p3)
  const ln3 = await line('ln-3', p1, p4)
  // 第 4 条线只用于“3 条线共用 pt-1”的分叉错误；成功连接只选 ln-1 + ln-2。
  const ln4 = await line('ln-4', p1, p5)

  const circle = await postJson('/api/geo/objects', {
    kind: 'circle',
    center: p6,
    normal: [0, 0, 1],
    radius: 2,
  })
  expect(circle.status === 200, 'API 建圆 cv-1（圆心 20,0,0、r=2）', circle.text.slice(0, 100))

  return {
    points: { p1, p2, p3, p4, p5, p6 },
    lines: { ln1, ln2, ln3, ln4 },
    circle: circle.json.id,
  }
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
  expect(
    stateResponse.status === 200,
    '演示服务已启动且 /api/geo/state 可读',
    String(stateResponse.status),
  )

  const ids = await buildDocument()

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url })
    }
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 120000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 120000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state())).loaded === true,
    '几何会话加载',
    60000,
  )

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const selectMany = (selection) =>
    page.evaluate((list) => window.__cad3dGeo.session.selectMany(list), selection)
  const toasts = async () =>
    (await page.locator('.bio-toast').allInnerTexts().catch(() => [])).join(' | ')
  const clearToasts = async () => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  }
  const commandLocator = (id) => page.locator(`[data-command="${id}"]`)
  const clickCommand = (id) => clickRibbonCommand(page, id)
  /** 用「视图 → 适应窗口」把几何框进视口（helper 负责切页签）。 */
  const fitView = async () => {
    await clickRibbonCommand(page, 'cad3d.view.fit')
    await wait(400)
  }
  const screenshot = async (name) => {
    await fitView()
    await clearToasts()
    const path = resolve(SCREENSHOT_DIR, name)
    await page.screenshot({ path })
    note(`截图 ${path}`)
  }

  await waitUntil(async () => (await docObjects()).length === 11, 'UI 同步底稿 11 个对象')
  note('页面已加载：三维视口 + 几何面板 + 11 个底稿对象')

  /* ───────── ① 连接 ln-1 + ln-2 → 1 条 polyline，一条 undo ───────── */
  expect(
    (await commandLocator('cad3d.geo.join').count()) === 1,
    '命令「连接」已注册到功能区',
  )
  expect(
    (await commandLocator('cad3d.geo.project-to-curve').count()) === 1,
    '命令「投影到曲线」已注册到功能区',
  )

  await selectMany([ids.lines.ln1, ids.lines.ln2])
  await waitUntil(async () => (await geoState()).selectedIds.length === 2, '选中两条共端点直线')
  expect(
    (await commandLocator('cad3d.geo.join').getAttribute('aria-disabled')) !== 'true',
    '连接命令在选中 2 条直线时启用',
  )
  const objectsBeforeJoin = (await docObjects()).length
  const depthBeforeJoin = (await geoState()).history.depth
  await clickCommand('cad3d.geo.join')
  await waitUntil(
    async () =>
      (await docObjects()).filter((object) => object.kind === 'polyline').length === 1 &&
      (await docObjects()).filter((object) => object.kind === 'line').length === 2,
    '连接生成 polyline 并删除 2 条源线（其余直线未选中，保留）',
    60000,
  )
  const afterJoin = await docObjects()
  const joinedPolyline = afterJoin.find((object) => object.kind === 'polyline')
  expect(
    joinedPolyline?.points?.length === 3 && joinedPolyline?.closed === false,
    'polyline 有 3 个点且为开放链',
    JSON.stringify({ points: joinedPolyline?.points, closed: joinedPolyline?.closed }),
  )
  expect(
    JSON.stringify(joinedPolyline?.points) ===
      JSON.stringify([
        [0, 0, 0],
        [5, 0, 0],
        [5, 5, 0],
      ]),
    'polyline 顶点按链顺序落成坐标 (0,0,0) → (5,0,0) → (5,5,0)',
    JSON.stringify(joinedPolyline?.points),
  )
  expect(
    [ids.lines.ln1, ids.lines.ln2].every(
      (id) => afterJoin.some((object) => object.id === id) === false,
    ),
    '连接删除选中的 2 条源直线',
    JSON.stringify([ids.lines.ln1, ids.lines.ln2]),
  )
  expect(
    afterJoin.length === objectsBeforeJoin - 1,
    '连接后对象数减 1（2 线 → 1 折线）',
    `${objectsBeforeJoin} → ${afterJoin.length}`,
  )
  expect(
    (await geoState()).history.depth === depthBeforeJoin + 1,
    '连接只产生一条 undo',
    `${depthBeforeJoin} → ${(await geoState()).history.depth}`,
  )
  expect(
    (await geoState()).selectedId === joinedPolyline?.id,
    '连接成功后选中新 polyline',
    String((await geoState()).selectedId),
  )
  // v4 直线自带坐标，连接不再依赖点引用；夹具点对象是独立对象，连接不会删它们。
  expect(
    [ids.points.p1, ids.points.p2, ids.points.p3].every((id) =>
      afterJoin.some((object) => object.id === id),
    ),
    '夹具点对象保留（连接只删线，不删点）',
  )
  await screenshot('p190-01-join.png')

  // undo：一条撤销恢复 2 条直线，polyline 消失。
  const undoResult = await page.evaluate(() => window.__cad3dGeo.session.undo())
  expect(undoResult?.ok === true, '连接后可以一条 undo 还原')
  await waitUntil(
    async () =>
      (await docObjects()).filter((object) => object.kind === 'polyline').length === 0 &&
      (await docObjects()).filter((object) => object.kind === 'line').length === 4,
    'undo 后恢复 4 条直线、polyline 消失',
  )
  expect(
    (await docObjects()).length === objectsBeforeJoin,
    'undo 后对象数回到连接前',
    String((await docObjects()).length),
  )
  expect(
    (await geoState()).history.depth === depthBeforeJoin,
    'undo 后历史深度回到连接前',
    String((await geoState()).history.depth),
  )

  /* ───────── ② 连接错误：3 条共端点直线 → 分叉，零写入 ───────── */
  await clearToasts()
  await selectMany([ids.lines.ln1, ids.lines.ln3, ids.lines.ln4])
  await waitUntil(async () => (await geoState()).selectedIds.length === 3, '选中三条共端点直线')
  const objectsBeforeBranch = (await docObjects()).length
  const depthBeforeBranch = (await geoState()).history.depth
  await clickCommand('cad3d.geo.join')
  await waitUntil(async () => /分叉/.test(await toasts()), '分叉错误提示', 30000)
  const branchToast = await toasts()
  expect(/有 3 条线相连（分叉）/.test(branchToast), '分叉错误说明端点相连条数', branchToast)
  expect(/最近的两个自由端点相距/.test(branchToast), '分叉错误列出最近端点距离', branchToast)
  expect(
    (await docObjects()).length === objectsBeforeBranch,
    '连接失败零写入（对象数不变）',
    String((await docObjects()).length),
  )
  expect(
    (await geoState()).history.depth === depthBeforeBranch,
    '连接失败不产生 undo',
    String((await geoState()).history.depth),
  )

  /* ───────── ③ 投影：pt-5 (23,0,0) + 圆（圆心 20,0,0、r=2）→ (22,0,0) ───────── */
  await clearToasts()
  await selectMany([ids.points.p5, ids.circle])
  await waitUntil(async () => (await geoState()).selectedIds.length === 2, '选中待投影点与圆')
  expect(
    (await commandLocator('cad3d.geo.project-to-curve').getAttribute('aria-disabled')) !== 'true',
    '投影命令在选中 1 点 + 1 圆时启用',
  )
  const objectsBeforeProject = (await docObjects()).length
  const idsBeforeProject = new Set((await docObjects()).map((object) => object.id))
  const depthBeforeProject = (await geoState()).history.depth
  await clickCommand('cad3d.geo.project-to-curve')
  await waitUntil(
    async () => (await docObjects()).length === objectsBeforeProject + 1,
    '投影创建 1 个点',
    90000,
  )
  const afterProject = await docObjects()
  const projectedPoint = afterProject.find(
    (object) => object.kind === 'point' && !idsBeforeProject.has(object.id),
  )
  expect(projectedPoint !== undefined, '投影点已写入文档', String(projectedPoint?.id))
  const coordinates = projectedPoint?.point ?? []
  expect(
    approx(coordinates[0], 22) && approx(coordinates[1], 0) && approx(coordinates[2], 0),
    '投影点坐标 = (22,0,0)（圆上最近点）',
    JSON.stringify(coordinates),
  )
  const distanceFromTarget = Math.hypot(coordinates[0] - 23, coordinates[1], coordinates[2])
  expect(approx(distanceFromTarget, 1), '投影点到原点的距离 = 1 m', String(distanceFromTarget))
  expect(
    (await geoState()).history.depth === depthBeforeProject + 1,
    '投影批量创建只产生一条 undo',
    `${depthBeforeProject} → ${(await geoState()).history.depth}`,
  )
  expect(
    (await geoState()).selectedId === projectedPoint?.id,
    '投影成功后选中新点',
    String((await geoState()).selectedId),
  )
  await waitUntil(async () => /距离 1\.000 m/.test(await toasts()), '投影提示距离', 30000)
  const projectToast = await toasts()
  expect(/参数/.test(projectToast), '投影提示包含曲线参数', projectToast)
  await screenshot('p190-02-project.png')

  // 重复投影：与已有点重合 → 不新增点，直接选中已有点，不写历史。
  await clearToasts()
  const depthBeforeRepeat = (await geoState()).history.depth
  await selectMany([ids.points.p5, ids.circle])
  await waitUntil(async () => (await geoState()).selectedIds.length === 2, '重新选中点与圆')
  await clickCommand('cad3d.geo.project-to-curve')
  await waitUntil(async () => /重合/.test(await toasts()), '重复投影提示已有点重合', 60000)
  expect(
    (await docObjects()).length === afterProject.length,
    '重复投影不新增点（<1e-6 去重）',
    String((await docObjects()).length),
  )
  expect(
    (await geoState()).selectedId === projectedPoint?.id,
    '重复投影直接选中已有点',
    String((await geoState()).selectedId),
  )
  expect(
    (await geoState()).history.depth === depthBeforeRepeat,
    '重复投影不产生 undo',
    String((await geoState()).history.depth),
  )

  /* ───────── ④ 不支持类型：禁用原因原文 ───────── */
  await selectMany([ids.points.p5, ids.lines.ln1])
  await waitUntil(async () => (await geoState()).selectedIds.length === 2, '选中点 + 直线')
  const projectDisabled =
    (await commandLocator('cad3d.geo.project-to-curve').getAttribute('aria-disabled')) === 'true'
  expect(projectDisabled, '点 + 直线时投影命令禁用')
  const projectTitle =
    (await commandLocator('cad3d.geo.project-to-curve').getAttribute('title')) ?? ''
  expect(
    /精确直线\/折线曲线/.test(projectTitle),
    '投影禁用原因说明内核没有精确直线/折线曲线',
    projectTitle,
  )

  await selectMany([ids.lines.ln1, ids.circle])
  await waitUntil(async () => (await geoState()).selectedIds.length === 2, '选中直线 + 圆')
  const joinDisabled =
    (await commandLocator('cad3d.geo.join').getAttribute('aria-disabled')) === 'true'
  expect(joinDisabled, '直线 + 圆时连接命令禁用')
  const joinTitle = (await commandLocator('cad3d.geo.join').getAttribute('title')) ?? ''
  expect(
    /内核无精确 join/.test(joinTitle),
    '连接禁用原因说明内核无精确 join',
    joinTitle,
  )
  await screenshot('p190-03-disabled.png')

  /* ───────── ⑤ 控制台 ───────── */
  // 预期内的 HTTP 失败：arch-scheme 下未装配的内核/能力探针 503、favicon/静态资源 404。
  const expectedConsole = (entry) =>
    /(503 \(Service Unavailable\)|401 \(Unauthorized\)|404 \(Not Found\))/.test(entry.text) ||
    entry.url.includes('favicon')
  const unexpectedConsoleErrors = consoleErrors.filter((entry) => !expectedConsole(entry))
  note(
    `控制台 error ${consoleErrors.length} 条（预期 ${consoleErrors.length - unexpectedConsoleErrors.length}）：` +
      JSON.stringify(consoleErrors.slice(0, 5)),
  )
  expect(
    unexpectedConsoleErrors.length === 0 && pageErrors.length === 0,
    '控制台 0 非预期 error / 0 pageerror',
    JSON.stringify({ console: unexpectedConsoleErrors.slice(0, 3), page: pageErrors.slice(0, 3) }),
  )
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (page !== null) {
    try {
      await page.evaluate(() => {
        for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
      })
    } catch {
      // 页面可能已崩溃。
    }
  }
  if (browser !== null) await browser.close().catch(() => {})
  child.child.kill('SIGTERM')
  await wait(500)
  child.child.kill('SIGKILL')
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
const summary = [
  `断言：${checks.length} 个，PASS ${passed}，FAIL ${failed}`,
  fatal === null && failed === 0
    ? '结果：通过'
    : `结果：失败（${fatal instanceof Error ? fatal.message : String(fatal)}；FAIL ${failed}）`,
  `服务端日志：${child.lines.length} 行`,
]
for (const line of summary) note(line)
writeFileSync(
  LOG_PATH,
  `# P190 曲线连接 + 点到曲线投影 真机验收（${new Date().toISOString()}）\n\n` +
    `端口 ${PORT}；DATA_DIR ${DATA_DIR}；BIO_PROFILE=arch-scheme\n\n` +
    `${log.join('\n')}\n`,
)
console.log(`日志写入 ${LOG_PATH}`)

// 子进程（演示服务）与 headless 浏览器可能仍有句柄；日志已落盘，直接给出退出码，
// 避免验收命令挂住（p174/p185/p189 同样处理）。
process.exit(failed > 0 || fatal !== null ? 1 : 0)
