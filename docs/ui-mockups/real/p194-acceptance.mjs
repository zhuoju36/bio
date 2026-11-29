/**
 * P194 真机验收：AI 助手可调用的 CAD 工具（阶段 1：曲线编辑 / 变换 / 图层 / 选择）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p194-acceptance.mjs
 *
 * 自起演示服务（端口 5260，隔离 /tmp/p194-*，BIO_PROFILE=arch-scheme）：
 *  底稿：7 点 + 2 直线（可连接）+ 3 个圆（可求交/修剪/偏移/投影）。
 *  ① `__cad3dGeo.aiTools()`：29 条 cad.*，19 条新工具齐全，read / reversible /
 *     irreversible 分类正确（delete_objects 仍为 irreversible，图层删除为 reversible）；
 *  ② 曲线：create_arc（三点自动建点 + 一条 undo）、create_ellipse、offset_curve、
 *     trim_curve、split_curve（3 段）、join_curves（先建后删一条 undo + undo 还原）、
 *     project_point（距离 3 m；重复投影不新增）、intersect_curves（2 个交点）；
 *  ③ 变换：move_objects（引用点一起动）、rotate_objects（90°）、scale_objects（×2）、
 *     copy_objects（副本 id 与坐标）；
 *  ④ 图层：list/create/update/set_current/assign/delete_layer；当前层、在用层、
 *     最后层三种拒绝**原文**透传；delete_layer 可 undo（对象回原图层）；
 *  ⑤ select_objects：只改选择；隐藏/锁定/不存在的 id 进 ignored；
 *  ⑥ delete_objects 未确认时被注册表拦下（requiresConfirmation），文档零变化；
 *  ⑦ 0 pageerror、0 非预期 console error；截图 /tmp/p194-*.png；
 *    日志写 docs/ui-mockups/real/p194-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P194_PORT ?? 5260)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p194-acc-data'
const WORKSPACE_DIR = '/tmp/p194-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p194-verify-log.txt')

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
      const state = await getJson('/api/geo/state')
      const solid = await getJson('/api/solid/status')
      if (state.status === 200 && solid.status === 200 && solid.json?.ok === true) return state
    } catch {
      // 服务/内核未就绪。
    }
    await wait(300)
  }
  throw new Error(`演示服务未就绪（${timeoutMs} ms）`)
}

/**
 * 底稿（浏览器加载前用 HTTP 建好）：
 *  - 6 点：角点 3 + 三个圆心 + 一个待投影点；
 *  - 2 条首尾相接的直线（join 用）；
 *  - 3 个半径 2 的圆：cv-1/cv-2 相交于 (21, ±√3)，cv-3 给修剪/分割/偏移/投影。
 */
async function buildDocument() {
  const point = async (label, coordinates) => {
    const created = await postJson('/api/geo/objects', { kind: 'point', point: coordinates })
    expect(
      created.status === 200 && typeof created.json?.id === 'string',
      `API 建点 ${label} (${coordinates.join(',')})`,
      created.text.slice(0, 120),
    )
    return created.json.id
  }
  const p1 = await point('pt-1', [0, 0, 0])
  const p2 = await point('pt-2', [4, 0, 0])
  const p3 = await point('pt-3', [4, 4, 0])
  const c1 = await point('圆心 1', [20, 0, 0])
  const c2 = await point('圆心 2', [22, 0, 0])
  const c3 = await point('圆心 3', [40, 0, 0])
  const projected = await point('待投影点', [45, 0, 0])

  const line = async (label, start, end) => {
    const created = await postJson('/api/geo/objects', { kind: 'line', start, end })
    expect(created.status === 200, `API 建线 ${label}`, created.text.slice(0, 120))
    return created.json.id
  }
  const ln1 = await line('ln-1', p1, p2)
  const ln2 = await line('ln-2', p2, p3)

  const circle = async (label, center) => {
    const created = await postJson('/api/geo/objects', {
      kind: 'circle',
      center,
      normal: [0, 0, 1],
      radius: 2,
    })
    expect(created.status === 200, `API 建圆 ${label}`, created.text.slice(0, 120))
    return created.json.id
  }
  const cv1 = await circle('cv-1（20,0 r=2）', c1)
  const cv2 = await circle('cv-2（22,0 r=2）', c2)
  const cv3 = await circle('cv-3（40,0 r=2）', c3)

  return {
    points: { p1, p2, p3, c1, c2, c3, projected },
    lines: { ln1, ln2 },
    circles: { cv1, cv2, cv3 },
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
  expect(stateResponse.status === 200, '演示服务与三维内核就绪', String(stateResponse.status))

  const base = await buildDocument()
  const BASE_COUNT = 12
  note(`底稿 id：${JSON.stringify({ lines: base.lines, circles: base.circles })}`)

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
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state())).loaded === true,
    '几何会话加载',
  )

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const objects = async () => (await geoState()).document?.objects ?? []
  const countOf = async () => (await objects()).length
  const objectOf = async (id) => (await objects()).find((object) => object.id === id)
  const depthOf = async () => (await geoState()).history?.depth ?? 0
  const aiTools = () => page.evaluate(() => window.__cad3dGeo.aiTools())
  const callAiTool = (name, args, options) =>
    page.evaluate(
      ([toolName, toolArgs, callOptions]) =>
        window.__cad3dGeo.callAiTool(toolName, toolArgs, callOptions),
      [name, args ?? {}, options],
    )
  const undo = () => page.evaluate(() => window.__cad3dGeo.session.undo())
  const screenshot = async (name) => {
    const path = resolve(SCREENSHOT_DIR, name)
    await page.screenshot({ path })
    note(`截图 ${path}`)
  }
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })

  await waitUntil(async () => (await countOf()) === BASE_COUNT, 'UI 同步底稿 12 个对象')
  note('页面已加载：三维视口 + 几何面板 + 12 个底稿对象')

  /* ───────── ① 工具表：29 条、名称/impact ───────── */
  const tools = await aiTools()
  const toolNames = tools.map((tool) => tool.name)
  const impactOf = (name) => tools.find((tool) => tool.name === name)?.impact
  const requiredOf = (name) => tools.find((tool) => tool.name === name)?.required ?? []
  expect(Array.isArray(tools), 'aiTools() 返回数组')
  expect(tools.length === 29, '工具表 29 条（10 条基础 + 阶段 1 的 19 条）', String(tools.length))
  expect(
    toolNames.every((name) => typeof name === 'string' && name.startsWith('cad.')),
    '工具表全部以 cad. 命名',
  )
  const newTools = [
    'cad.create_arc',
    'cad.create_ellipse',
    'cad.offset_curve',
    'cad.trim_curve',
    'cad.split_curve',
    'cad.join_curves',
    'cad.project_point',
    'cad.intersect_curves',
    'cad.move_objects',
    'cad.rotate_objects',
    'cad.scale_objects',
    'cad.copy_objects',
    'cad.list_layers',
    'cad.create_layer',
    'cad.update_layer',
    'cad.set_current_layer',
    'cad.assign_layer',
    'cad.delete_layer',
    'cad.select_objects',
  ]
  expect(
    newTools.every((name) => toolNames.includes(name)),
    '阶段 1 的 19 条新工具全部在册',
    newTools.filter((name) => !toolNames.includes(name)).join(',') || 'all',
  )
  expect(
    ['cad.list_layers', 'cad.get_state'].every((name) => impactOf(name) === 'read'),
    '读工具 impact=read（含 list_layers）',
  )
  expect(
    newTools
      .filter((name) => name !== 'cad.list_layers')
      .every((name) => impactOf(name) === 'reversible'),
    '阶段 1 写工具 impact=reversible（图层删除可 undo）',
    JSON.stringify(Object.fromEntries(newTools.map((name) => [name, impactOf(name)]))),
  )
  expect(impactOf('cad.delete_objects') === 'irreversible', 'delete_objects 仍为 irreversible')
  expect(
    requiredOf('cad.create_arc').includes('start') &&
      requiredOf('cad.create_arc').includes('through') &&
      requiredOf('cad.create_arc').includes('end'),
    'create_arc required=[start,through,end]',
  )
  expect(
    requiredOf('cad.move_objects').includes('ids') &&
      requiredOf('cad.move_objects').includes('delta'),
    'move_objects required=[ids,delta]',
  )

  /* ───────── ② 曲线编辑 ───────── */
  // create_arc：三点坐标 → 自动建 3 点 + 1 弧，一条 undo。
  const beforeArc = { count: await countOf(), depth: await depthOf() }
  const arc = await callAiTool('cad.create_arc', {
    start: [0, 10, 0],
    through: [2, 12, 0],
    end: [4, 10, 0],
  })
  expect(arc.ok === true, 'create_arc → ok', JSON.stringify(arc).slice(0, 160))
  const arcId = arc.value?.ids?.at(-1)
  const arcObject = await objectOf(arcId)
  expect(arcObject?.kind === 'arc', `create_arc 建出弧 ${String(arcId)}`, String(arcObject?.kind))
  expect((await countOf()) === beforeArc.count + 4, 'create_arc 增加 3 点 + 1 弧')
  expect((await depthOf()) === beforeArc.depth + 1, 'create_arc 只产生一条 undo')
  const arcUndo = await undo()
  expect(arcUndo?.ok === true, 'create_arc 后一条 undo 可还原')
  expect((await countOf()) === beforeArc.count, 'undo 后对象数回到 create_arc 前')
  expect((await depthOf()) === beforeArc.depth, 'undo 后历史深度回到 create_arc 前')

  // create_ellipse：中心坐标 + 长半轴 ≥ 短半轴 + 旋转角（度）。
  const ellipse = await callAiTool('cad.create_ellipse', {
    center: [10, 10, 0],
    majorRadius: 3,
    minorRadius: 1,
    rotation: 30,
  })
  expect(ellipse.ok === true, 'create_ellipse → ok', JSON.stringify(ellipse).slice(0, 160))
  const ellipseId = ellipse.value?.ids?.at(-1)
  const ellipseObject = await objectOf(ellipseId)
  expect(ellipseObject?.kind === 'ellipse', `create_ellipse 建出椭圆 ${String(ellipseId)}`)
  expect(approx(ellipseObject?.rotation, Math.PI / 6), 'ellipse rotation 30° 存为 π/6 弧度')
  expect((await countOf()) === beforeArc.count + 2, 'create_ellipse 增加 1 点 + 1 椭圆')

  // offset_curve：圆 → offset-curve，一条 undo。
  const beforeOffset = await depthOf()
  const offset = await callAiTool('cad.offset_curve', { id: base.circles.cv1, distance: 0.5 })
  expect(offset.ok === true, 'offset_curve → ok', JSON.stringify(offset).slice(0, 160))
  const offsetId = offset.value?.ids?.[0]
  const offsetObject = await objectOf(offsetId)
  expect(offsetObject?.kind === 'offset-curve', `创建偏移曲线 ${String(offsetId)}`)
  expect(offsetObject?.source === base.circles.cv1, 'offset-curve.source 指向源圆')
  expect((await depthOf()) === beforeOffset + 1, 'offset_curve 只产生一条 undo')

  // trim_curve：归一化区间 0.25..0.75。
  const trim = await callAiTool('cad.trim_curve', {
    id: base.circles.cv3,
    start: 0.25,
    end: 0.75,
  })
  expect(trim.ok === true, 'trim_curve → ok', JSON.stringify(trim).slice(0, 160))
  const trimId = trim.value?.ids?.[0]
  const trimObject = await objectOf(trimId)
  expect(trimObject?.kind === 'trimmed-curve', `创建修剪曲线 ${String(trimId)}`)
  expect(trimObject?.source === base.circles.cv3, 'trimmed-curve.source 指向源圆')

  // split_curve：乱序分割点 → 3 段 trimmed，一条批量 undo。
  const split = await callAiTool('cad.split_curve', {
    id: base.circles.cv3,
    parameters: [0.5, 0.25],
  })
  expect(split.ok === true, 'split_curve → ok', JSON.stringify(split).slice(0, 160))
  const splitIds = split.value?.ids ?? []
  expect(splitIds.length === 3, 'split_curve 切成 3 段', String(splitIds.length))
  expect(
    (await Promise.all(splitIds.map((id) => objectOf(id)))).every(
      (object) => object?.kind === 'trimmed-curve' && object?.source === base.circles.cv3,
    ),
    '分割结果都是引用源圆的 trimmed-curve',
  )

  // join_curves：ln-1 + ln-2 → 1 条 polyline，同一事务删源线，一条 undo。
  const beforeJoin = { count: await countOf(), depth: await depthOf() }
  const join = await callAiTool('cad.join_curves', { ids: [base.lines.ln1, base.lines.ln2] })
  expect(join.ok === true, 'join_curves → ok', JSON.stringify(join).slice(0, 200))
  const joinedId = join.value?.id
  const joinedObject = await objectOf(joinedId)
  expect(joinedObject?.kind === 'polyline', `连接得到多段线 ${String(joinedId)}`)
  expect(joinedObject?.points?.length === 3, '连接结果有 3 个顶点', String(joinedObject?.points?.length))
  expect((await countOf()) === beforeJoin.count - 1, '连接后对象数 -1（2 线 → 1 折线）')
  expect((await depthOf()) === beforeJoin.depth + 1, 'join_curves 只产生一条 undo')
  expect((await objectOf(base.lines.ln1)) === undefined, 'join 后源线 ln-1 已删除')
  const joinUndo = await undo()
  expect(joinUndo?.ok === true, 'join_curves 后一条 undo 可还原')
  expect((await countOf()) === beforeJoin.count, 'undo 后对象数回到 join 前')
  expect((await objectOf(base.lines.ln1))?.kind === 'line', 'undo 恢复源线 ln-1')

  // project_point：pt(45,0) → 圆(cv-3，中心 40,0，r=2) → (42,0)，距离 3。
  const beforeProject = await countOf()
  const project = await callAiTool('cad.project_point', {
    pointId: base.points.projected,
    curveId: base.circles.cv3,
  })
  expect(project.ok === true, 'project_point → ok', JSON.stringify(project).slice(0, 200))
  expect(approx(project.value?.distance, 3, 1e-6), '投影距离 = 3 m', String(project.value?.distance))
  const projectId = project.value?.id
  const projectObject = await objectOf(projectId)
  expect(
    approx(projectObject?.point?.[0], 42) &&
      approx(projectObject?.point?.[1], 0) &&
      approx(projectObject?.point?.[2], 0),
    '投影点坐标 = (42,0,0)',
    JSON.stringify(projectObject?.point),
  )
  expect((await countOf()) === beforeProject + 1, 'project_point 新建 1 个点')
  const repeatProject = await callAiTool('cad.project_point', {
    pointId: base.points.projected,
    curveId: base.circles.cv3,
  })
  expect(repeatProject.ok === true && repeatProject.value?.reused === true, '重复投影复用已有点')
  expect((await countOf()) === beforeProject + 1, '重复投影不新增点')

  // intersect_curves：两个圆 → (21, ±√3)，去重后 2 个点。
  const beforeIntersect = await countOf()
  const intersect = await callAiTool('cad.intersect_curves', {
    idA: base.circles.cv1,
    idB: base.circles.cv2,
  })
  expect(intersect.ok === true, 'intersect_curves → ok', JSON.stringify(intersect).slice(0, 200))
  const intersectIds = intersect.value?.ids ?? []
  expect(intersectIds.length === 2, '两圆求交得到 2 个交点', String(intersectIds.length))
  expect((await countOf()) === beforeIntersect + 2, '求交批量建 2 个点')
  const yValues = (await Promise.all(intersectIds.map((id) => objectOf(id))))
    .map((object) => Math.round((object?.point?.[1] ?? 0) * 1e6) / 1e6)
    .sort((a, b) => a - b)
  expect(
    yValues.length === 2 && approx(Math.abs(yValues[0]), Math.sqrt(3), 1e-5),
    '交点 y = ±√3',
    JSON.stringify(yValues),
  )

  await screenshot('p194-01-curves.png')
  await clearToasts()

  /* ───────── ③ 变换（目标 ids，而不是“选择”） ───────── */
  const transformPoint = await callAiTool('cad.create_point', { point: [10, 0, 5] })
  expect(transformPoint.ok === true, 'create_point 造变换用点')
  const tp = transformPoint.value?.ids?.[0]
  expect(typeof tp === 'string', '变换用点 id 可用', String(tp))

  const move = await callAiTool('cad.move_objects', {
    ids: [base.lines.ln1],
    delta: [0, 0, 1],
  })
  expect(move.ok === true, 'move_objects → ok', JSON.stringify(move).slice(0, 160))
  const movedLine = await objectOf(base.lines.ln1)
  const movedStart = await objectOf(movedLine?.start)
  const movedEnd = await objectOf(movedLine?.end)
  expect(
    approx(movedStart?.point?.[2], 1) && approx(movedEnd?.point?.[2], 1),
    'move_objects 把直线的两个引用点一起抬高 1 m',
    JSON.stringify([movedStart?.point, movedEnd?.point]),
  )

  const rotate = await callAiTool('cad.rotate_objects', {
    ids: [tp],
    angle: 90,
    center: [0, 0, 0],
  })
  expect(rotate.ok === true, 'rotate_objects → ok', JSON.stringify(rotate).slice(0, 160))
  const rotated = await objectOf(tp)
  expect(
    approx(rotated?.point?.[0], 0) && approx(rotated?.point?.[1], 10) && approx(rotated?.point?.[2], 5),
    'rotate_objects 90° 得到 (0,10,5)',
    JSON.stringify(rotated?.point),
  )

  const scale = await callAiTool('cad.scale_objects', {
    ids: [tp],
    scale: 2,
    center: [0, 0, 0],
  })
  expect(scale.ok === true, 'scale_objects → ok', JSON.stringify(scale).slice(0, 160))
  const scaled = await objectOf(tp)
  expect(
    approx(scaled?.point?.[0], 0) && approx(scaled?.point?.[1], 20) && approx(scaled?.point?.[2], 10),
    'scale_objects ×2 得到 (0,20,10)',
    JSON.stringify(scaled?.point),
  )

  const beforeCopy = await countOf()
  const copy = await callAiTool('cad.copy_objects', { ids: [tp], delta: [1, 0, 0] })
  expect(copy.ok === true, 'copy_objects → ok', JSON.stringify(copy).slice(0, 200))
  const copyId = copy.value?.ids?.[0]
  const copied = await objectOf(copyId)
  expect(typeof copyId === 'string' && copyId !== tp, 'copy_objects 返回副本 id', String(copyId))
  expect(
    approx(copied?.point?.[0], 1) && approx(copied?.point?.[1], 20) && approx(copied?.point?.[2], 10),
    '副本坐标 = (1,20,10)',
    JSON.stringify(copied?.point),
  )
  expect((await countOf()) === beforeCopy + 1, 'copy_objects 增加 1 个点')

  /* ───────── ④ 图层 ───────── */
  const listBefore = await callAiTool('cad.list_layers')
  expect(listBefore.ok === true && listBefore.value?.count === 1, 'list_layers 初始 1 个图层')
  const createdLayer = await callAiTool('cad.create_layer', {
    name: 'AI 辅助层',
    color: '#4488cc',
    visible: true,
    locked: false,
  })
  expect(createdLayer.ok === true, 'create_layer → ok', JSON.stringify(createdLayer).slice(0, 160))
  const layerId = createdLayer.value?.id
  expect(typeof layerId === 'string' && layerId !== 'ly-1', 'create_layer 返回新图层 id', String(layerId))
  expect(createdLayer.value?.layers?.length === 2, 'create_layer 后文档有 2 个图层')

  const updatedLayer = await callAiTool('cad.update_layer', {
    id: layerId,
    patch: { visible: false, locked: true },
  })
  expect(updatedLayer.ok === true, 'update_layer → ok', JSON.stringify(updatedLayer).slice(0, 160))
  const updatedRow = updatedLayer.value?.layers?.find((layer) => layer.id === layerId)
  expect(
    updatedRow?.visible === false && updatedRow?.locked === true,
    'update_layer 写入 visible=false / locked=true',
    JSON.stringify(updatedRow),
  )
  await callAiTool('cad.update_layer', {
    id: layerId,
    patch: { visible: true, locked: false },
  })

  const setCurrent = await callAiTool('cad.set_current_layer', { id: layerId })
  expect(setCurrent.ok === true, 'set_current_layer → ok')
  expect(
    (await geoState()).document?.currentLayerId === layerId,
    'set_current_layer 后 currentLayerId 指向新层',
  )

  const assign = await callAiTool('cad.assign_layer', { ids: [copyId], layerId })
  expect(assign.ok === true, 'assign_layer → ok', JSON.stringify(assign).slice(0, 160))
  expect((await objectOf(copyId))?.layerId === layerId, 'assign_layer 把副本移到新层')

  await callAiTool('cad.set_current_layer', { id: 'ly-1' })
  expect((await geoState()).document?.currentLayerId === 'ly-1', 'set_current_layer 切回 ly-1')

  const deleteCurrent = await callAiTool('cad.delete_layer', { id: 'ly-1' })
  expect(
    deleteCurrent.ok === false && /当前图层/.test(deleteCurrent.error),
    'delete_layer 当前图层：服务端原文透传',
    String(deleteCurrent.error),
  )

  const deleteInUse = await callAiTool('cad.delete_layer', { id: layerId })
  expect(
    deleteInUse.ok === false && /还有 1 个对象/.test(deleteInUse.error),
    'delete_layer 在用层：服务端原文透传（列出对象数）',
    String(deleteInUse.error),
  )

  const deleteMoved = await callAiTool('cad.delete_layer', { id: layerId, moveTo: 'ly-1' })
  expect(deleteMoved.ok === true, 'delete_layer（moveTo）→ ok', JSON.stringify(deleteMoved).slice(0, 160))
  expect(deleteMoved.value?.deleted === layerId, 'delete_layer 返回被删图层 id')
  expect((await objectOf(copyId))?.layerId === 'ly-1', 'moveTo 把对象迁到 ly-1')
  expect((await callAiTool('cad.list_layers')).value?.count === 1, '删除后只剩 1 个图层')

  const undoDeleteLayer = await undo()
  expect(undoDeleteLayer?.ok === true, 'delete_layer 可 undo')
  expect((await callAiTool('cad.list_layers')).value?.count === 2, 'undo 后图层恢复为 2 个')
  expect((await objectOf(copyId))?.layerId === layerId, 'undo 后对象回原图层')

  const deleteAgain = await callAiTool('cad.delete_layer', { id: layerId, moveTo: 'ly-1' })
  expect(deleteAgain.ok === true, '再次 delete_layer（moveTo）→ ok')
  const deleteLast = await callAiTool('cad.delete_layer', { id: 'ly-1' })
  expect(
    deleteLast.ok === false && /最后一个图层/.test(deleteLast.error),
    'delete_layer 最后图层：服务端原文透传',
    String(deleteLast.error),
  )

  /* ───────── ⑤ 选择 ───────── */
  const select = await callAiTool('cad.select_objects', { ids: [base.points.p1, 'pt-999'] })
  expect(select.ok === true, 'select_objects → ok', JSON.stringify(select).slice(0, 160))
  expect(
    JSON.stringify((await geoState()).selectedIds) === JSON.stringify([base.points.p1]),
    'select_objects 只选中有效对象',
  )
  expect(
    select.value?.ignored?.some((entry) => entry.id === 'pt-999'),
    'select_objects 把不存在的 id 列入 ignored',
  )

  await callAiTool('cad.update_layer', { id: 'ly-1', patch: { visible: false } })
  const selectHidden = await callAiTool('cad.select_objects', { ids: [base.points.p2] })
  expect(
    selectHidden.ok === false && /没有可被选中的对象/.test(selectHidden.error),
    'select_objects 对隐藏层对象报可操作错误',
    String(selectHidden.error),
  )
  await callAiTool('cad.update_layer', { id: 'ly-1', patch: { visible: true, locked: true } })
  const selectLocked = await callAiTool('cad.select_objects', { ids: [base.points.p2] })
  expect(
    selectLocked.ok === false && /没有可被选中的对象/.test(selectLocked.error),
    'select_objects 对锁定层对象报可操作错误',
    String(selectLocked.error),
  )
  const restoreLayer = await callAiTool('cad.update_layer', {
    id: 'ly-1',
    patch: { visible: true, locked: false },
  })
  expect(restoreLayer.ok === true, 'update_layer 恢复 ly-1 可见/未锁定')

  /* ───────── ⑥ delete_objects 仍 irreversible ───────── */
  const beforeDelete = await countOf()
  const refusedDelete = await callAiTool('cad.delete_objects', { ids: [projectId] })
  expect(
    refusedDelete.ok === false && refusedDelete.requiresConfirmation === true,
    'delete_objects 未确认被注册表拦下（requiresConfirmation）',
    JSON.stringify(refusedDelete).slice(0, 160),
  )
  expect((await countOf()) === beforeDelete, '未确认的删除不产生任何文档变化')

  await screenshot('p194-02-layers.png')
  await clearToasts()

  /* ───────── ⑦ 控制台 ───────── */
  // 预期内的 HTTP 失败：图层/选择用例故意触发的 4xx（原文透传验收）、
  // 未装配能力探针 503、静态资源/favicon 404。
  const expectedConsole = (entry) =>
    /(400 \(Bad Request\)|409 \(Conflict\)|422 \(Unprocessable|503 \(Service Unavailable\)|401 \(Unauthorized\)|404 \(Not Found\))/.test(
      entry.text,
    ) || entry.url.includes('favicon')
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
  `# P194 AI 可调用 CAD 工具（阶段 1：曲线/变换/图层/选择）真机验收（${new Date().toISOString()}）\n\n` +
    `端口 ${PORT}；DATA_DIR ${DATA_DIR}；BIO_PROFILE=arch-scheme\n\n` +
    `${log.join('\n')}\n`,
)
console.log(`日志写入 ${LOG_PATH}`)

// 子进程（演示服务）与 headless 浏览器可能仍有句柄；日志已落盘，直接给出退出码。
process.exit(failed > 0 || fatal !== null ? 1 : 0)
