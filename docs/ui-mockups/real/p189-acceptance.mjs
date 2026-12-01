/**
 * P189 真机验收：把三维 CAD 工具注册进客户端工具表（M8 最后一块）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p189-acceptance.mjs
 *
 * 自起演示服务（端口 5257，隔离 /tmp/p189-acc-*，BIO_PROFILE=arch-scheme）：
 *  ① 注册：`window.__cad3dGeo.aiTools()` 返回 ≥10 个 `cad.*`，impact 分类正确，
 *    必填参数形状来自 ParamShape（数组 + required，不是手写 JSON Schema）；
 *  ② 读工具：`cad.get_state` / `cad.list_objects` / `cad.get_selection`；
 *  ③ 创建（v4 语义）：点；线（端点坐标直写、只返回 1 个对象、线长 5、一条 undo）；
 *    圆（圆心坐标直写、只返回 1 个对象）；样条（拟合点坐标直写）；
 *    拉伸面（4 点闭合轮廓 2×3 周长 10 × 向量 4 = 侧面积 40；服务端在同一提交里
 *    生成轮廓折线曲线，`profile` 指向该曲线）；
 *  ④ 删除：未确认被注册表拦下（requiresConfirmation + impact=irreversible，
 *    文档不动）；带 `{confirmed:true}` 后删除成功且只增加一条 undo；
 *  ⑤ 脚本：`cad.run_script` 建 2 点，一条 undo，undo 后对象数还原；
 *  ⑥ AI 合并层可见性：打开 AI 面板抽屉，工具状态文案显示客户端工具数 ≥10，
 *    工具 chip 含 `cad.*`（无 provider 也可验证，不依赖模型真的调用）；
 *  ⑦ 0 pageerror、0 非预期 console error；截图 /tmp/p189-*.png；
 *    日志 p189-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P189_PORT ?? 5257)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p189-acc-data'
const WORKSPACE_DIR = '/tmp/p189-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p189-verify-log.txt')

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

/** 文档里的对象；坏响应按空数组。 */
const objectsOf = (state) => (Array.isArray(state?.document?.objects) ? state.document.objects : [])
const findObject = (state, id) => objectsOf(state).find((object) => object.id === id)
const kindObjects = (state, kind) => objectsOf(state).filter((object) => object.kind === kind)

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
  await page.waitForSelector('.bio-geo-panel', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state())).loaded === true,
    '几何会话加载',
    60000,
  )
  note('页面已加载：三维视口 + 几何面板 + 几何会话')

  /** 当前几何会话快照。 */
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  /** 客户端注册表里的 cad.* 摘要。 */
  const aiTools = () => page.evaluate(() => window.__cad3dGeo.aiTools())
  /** 经客户端注册表调用一条 AI 工具（确认闸门与 AI 助手同一条路径）。 */
  const callAiTool = (name, args, options) =>
    page.evaluate(
      ([toolName, toolArgs, callOptions]) =>
        window.__cad3dGeo.callAiTool(toolName, toolArgs, callOptions),
      [name, args ?? {}, options],
    )
  /** 历史深度（写操作“一条 undo”的度量）。 */
  const depthOf = async () => (await geoState()).history?.depth ?? 0
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    const path = resolve(SCREENSHOT_DIR, name)
    await page.screenshot({ path })
    note(`截图 ${path}`)
  }

  /* ───────── ① 注册表：工具表与参数形状 ───────── */
  const tools = await aiTools()
  note(`aiTools() = ${JSON.stringify(tools.map((tool) => `${tool.name}:${tool.impact}`))}`)
  expect(Array.isArray(tools), 'aiTools() 返回数组')
  expect(tools.length >= 10, '工具表 ≥10 个 cad.*', String(tools.length))
  expect(
    tools.every((tool) => typeof tool.name === 'string' && tool.name.startsWith('cad.')),
    '工具表全部以 cad. 命名',
    tools.map((tool) => tool.name).join(','),
  )
  const requiredTools = [
    'cad.get_state',
    'cad.list_objects',
    'cad.create_point',
    'cad.create_line',
    'cad.create_circle',
    'cad.create_spline',
    'cad.create_extrude_surface',
    'cad.delete_objects',
    'cad.run_script',
    'cad.get_selection',
  ]
  expect(
    requiredTools.every((name) => tools.some((tool) => tool.name === name)),
    '工具表包含 10 个约定工具',
    requiredTools.filter((name) => !tools.some((tool) => tool.name === name)).join(',') || 'all',
  )
  const impactOf = (name) => tools.find((tool) => tool.name === name)?.impact
  expect(
    ['cad.get_state', 'cad.list_objects', 'cad.get_selection'].every(
      (name) => impactOf(name) === 'read',
    ),
    '读工具 impact=read',
    requiredTools.map((name) => `${name}=${impactOf(name)}`).join(' '),
  )
  expect(
    ['cad.create_point', 'cad.create_line', 'cad.create_circle', 'cad.create_spline',
      'cad.create_extrude_surface', 'cad.run_script'].every(
      (name) => impactOf(name) === 'reversible',
    ),
    '创建/脚本工具 impact=reversible',
  )
  expect(impactOf('cad.delete_objects') === 'irreversible', '删除工具 impact=irreversible')
  const requiredOf = (name) => tools.find((tool) => tool.name === name)?.required ?? []
  expect(
    requiredOf('cad.get_state').length === 0 && requiredOf('cad.get_selection').length === 0,
    '无参工具的 required=[]',
    JSON.stringify({ get_state: requiredOf('cad.get_state') }),
  )
  expect(requiredOf('cad.create_point').includes('point'), 'create_point required[point]')
  expect(
    requiredOf('cad.create_line').includes('start') &&
      requiredOf('cad.create_line').includes('end'),
    'create_line required[start,end]',
  )
  expect(
    requiredOf('cad.create_circle').includes('center') &&
      requiredOf('cad.create_circle').includes('radius'),
    'create_circle required[center,radius]',
  )
  expect(
    requiredOf('cad.create_spline').includes('fitPoints'),
    'create_spline required[fitPoints]',
  )
  expect(
    requiredOf('cad.create_extrude_surface').includes('profile') &&
      requiredOf('cad.create_extrude_surface').includes('vector'),
    'create_extrude_surface required[profile,vector]',
  )
  expect(requiredOf('cad.delete_objects').includes('ids'), 'delete_objects required[ids]')
  expect(requiredOf('cad.run_script').includes('actions'), 'run_script required[actions]')

  const pointParam = tools.find((tool) => tool.name === 'cad.create_point')?.parameters?.point
  expect(
    pointParam?.type === 'array' && pointParam?.items?.type === 'number',
    'create_point.point 是 ParamShape 数组（items=number）',
    JSON.stringify(pointParam),
  )

  /* ───────── ② 读工具 ───────── */
  const initialState = await callAiTool('cad.get_state')
  expect(initialState.ok === true, 'cad.get_state 经注册表调用成功')
  expect(
    initialState.value?.units === 'm' && initialState.value?.version === 4,
    'get_state 返回 units=m / version=4（v4 坐标曲线文档）',
    JSON.stringify({ units: initialState.value?.units, version: initialState.value?.version }),
  )
  expect(
    Array.isArray(initialState.value?.layers) && initialState.value.layers.length >= 1,
    'get_state 返回图层数组',
    JSON.stringify(initialState.value?.layers),
  )
  expect(
    Array.isArray(initialState.value?.selectedIds) &&
      typeof initialState.value?.objectCount === 'number',
    'get_state 返回选中 id 与对象计数',
    JSON.stringify({ selectedIds: initialState.value?.selectedIds, objectCount: initialState.value?.objectCount }),
  )

  const initialDepth = initialState.value?.history?.depth ?? 0
  const emptyList = await callAiTool('cad.list_objects', {})
  expect(emptyList.ok === true && emptyList.value?.count === 0, 'list_objects 空文档 count=0')
  const emptySelection = await callAiTool('cad.get_selection')
  expect(
    emptySelection.ok === true && emptySelection.value?.count === 0,
    'get_selection 初始 count=0',
  )

  /* ───────── ③ 创建：点 / 线 / 圆 / 样条 / 拉伸面 ───────── */
  const pointCall = await callAiTool('cad.create_point', { point: [10, 10, 0] })
  expect(pointCall.ok === true, 'cad.create_point → ok')
  expect(
    Array.isArray(pointCall.value?.ids) && pointCall.value.ids.length === 1,
    'create_point 返回 1 个 id',
    JSON.stringify(pointCall.value?.ids),
  )
  const pointId = pointCall.value?.ids?.[0]
  let stateAfterPoint = await geoState()
  expect(
    pointId !== undefined && findObject(stateAfterPoint, pointId)?.kind === 'point',
    'create_point 后文档里存在该点',
    String(pointId),
  )
  expect(
    (await depthOf()) === initialDepth + 1,
    'create_point 只产生一条 undo',
    `depth=${await depthOf()}`,
  )

  const lineCall = await callAiTool('cad.create_line', { start: [0, 0, 0], end: [3, 4, 0] })
  expect(lineCall.ok === true, 'cad.create_line → ok')
  expect(
    Array.isArray(lineCall.value?.ids) && lineCall.value.ids.length === 1,
    'create_line 返回 1 个 id（v4 直线自带端点坐标）',
    JSON.stringify(lineCall.value?.ids),
  )
  let stateAfterLine = await geoState()
  const lineDef = kindObjects(stateAfterLine, 'line')[0]
  const lineLength =
    Array.isArray(lineDef?.start) && Array.isArray(lineDef?.end)
      ? Math.hypot(
          lineDef.end[0] - lineDef.start[0],
          lineDef.end[1] - lineDef.start[1],
          lineDef.end[2] - lineDef.start[2],
        )
      : Number.NaN
  expect(
    lineDef?.id === lineCall.value?.ids?.[0],
    'create_line 返回的 id 就是文档里的直线',
    JSON.stringify({ id: lineDef?.id, ids: lineCall.value?.ids }),
  )
  expect(approx(lineLength, 5), 'create_line 线长 = 5（start/end 坐标计算）', String(lineLength))
  expect(
    (await depthOf()) === initialDepth + 2,
    'create_line 只产生一条 undo（一条直线对象）',
    `depth=${await depthOf()}`,
  )

  const circleCall = await callAiTool('cad.create_circle', { center: [20, 0, 0], radius: 2 })
  expect(circleCall.ok === true, 'cad.create_circle → ok')
  expect(
    Array.isArray(circleCall.value?.ids) && circleCall.value.ids.length === 1,
    'create_circle 返回 1 个 id（v4 圆心自带坐标）',
    JSON.stringify(circleCall.value?.ids),
  )
  const circleIds = circleCall.value?.ids ?? []
  const circleDef = kindObjects(await geoState(), 'circle')[0]
  expect(
    circleDef?.radius === 2 && circleIds.includes(circleDef?.id),
    'create_circle 圆的半径 = 2',
    JSON.stringify({ radius: circleDef?.radius, ids: circleIds }),
  )
  expect(
    Array.isArray(circleDef?.center) &&
      approx(circleDef.center[0], 20) &&
      approx(circleDef.center[1], 0) &&
      approx(circleDef.center[2], 0),
    'create_circle 圆心坐标 = [20,0,0]',
    JSON.stringify(circleDef?.center),
  )

  const splineCall = await callAiTool('cad.create_spline', {
    fitPoints: [
      [30, 0, 0],
      [31, 1, 0],
      [32, 0, 0],
    ],
    closed: false,
  })
  expect(splineCall.ok === true, 'cad.create_spline → ok')
  const splineDef = kindObjects(await geoState(), 'spline')[0]
  expect(
    splineDef !== undefined && splineDef.fitPoints.length === 3,
    'create_spline 拟合点坐标 = 3（v4 样条自带坐标）',
    JSON.stringify(splineDef?.fitPoints),
  )

  // 矩形轮廓 2×3（周长 10），沿 +Z 拉伸 4 → 侧面积 40。
  // v4：旧点 id 数组入参由服务端在同一提交里转成闭合折线曲线，profile 指向它。
  const profileCoordinates = [
    [0, 10, 0],
    [2, 10, 0],
    [2, 13, 0],
    [0, 13, 0],
  ]
  const profileIds = []
  for (const point of profileCoordinates) {
    const created = await callAiTool('cad.create_point', { point })
    if (Array.isArray(created.value?.ids)) profileIds.push(created.value.ids[0])
  }
  expect(profileIds.length === 4, 'AI 建 4 个轮廓点', JSON.stringify(profileIds))
  const extrudeCall = await callAiTool('cad.create_extrude_surface', {
    profile: profileIds,
    vector: [0, 0, 4],
  })
  expect(extrudeCall.ok === true, 'cad.create_extrude_surface → ok')
  expect(
    Array.isArray(extrudeCall.value?.ids) && extrudeCall.value.ids.length === 1,
    'create_extrude_surface 返回 1 个曲面 id',
    JSON.stringify(extrudeCall.value?.ids),
  )
  const stateAfterExtrude = await geoState()
  const extrudeDef = kindObjects(stateAfterExtrude, 'extrude-surface')[0]
  const profileCurve =
    typeof extrudeDef?.profile === 'string'
      ? findObject(stateAfterExtrude, extrudeDef.profile)
      : undefined
  expect(
    typeof extrudeDef?.profile === 'string' && profileCurve?.kind === 'polyline',
    '拉伸面 profile 指向同批生成的轮廓折线曲线',
    JSON.stringify({ profile: extrudeDef?.profile, kind: profileCurve?.kind }),
  )
  expect(
    profileCurve?.closed === true && profileCurve?.points?.length === 4,
    '轮廓折线是闭合的 4 点曲线',
    JSON.stringify({ closed: profileCurve?.closed, points: profileCurve?.points }),
  )
  const profilePoints = Array.isArray(profileCurve?.points) ? profileCurve.points : []
  let perimeter = 0
  for (let index = 0; index < profilePoints.length; index += 1) {
    const current = profilePoints[index]
    const next = profilePoints[(index + 1) % profilePoints.length]
    if (!Array.isArray(current) || !Array.isArray(next)) continue
    perimeter += Math.hypot(
      next[0] - current[0],
      next[1] - current[1],
      next[2] - current[2],
    )
  }
  const lateralArea =
    perimeter *
    Math.hypot(extrudeDef?.vector?.[0] ?? 0, extrudeDef?.vector?.[1] ?? 0, extrudeDef?.vector?.[2] ?? 0)
  expect(approx(perimeter, 10), '拉伸轮廓周长 = 10', String(perimeter))
  expect(approx(lateralArea, 40), '拉伸侧面积 = 40', String(lateralArea))

  await screenshot('p189-01-geometry.png')

  /* ───────── ④ 删除：注册表确认闸门 + 可执行 ───────── */
  const depthBeforeDelete = await depthOf()
  const unconfirmed = await callAiTool('cad.delete_objects', { ids: circleIds })
  expect(unconfirmed.ok === false, 'delete_objects 未确认 → 注册表拒绝')
  expect(
    unconfirmed.requiresConfirmation === true,
    '未确认删除返回 requiresConfirmation=true',
    JSON.stringify(unconfirmed),
  )
  expect(
    unconfirmed.impact === 'irreversible',
    '未确认删除标记 impact=irreversible',
    String(unconfirmed.impact),
  )
  const afterUnconfirmed = await geoState()
  expect(
    circleIds.every((id) => findObject(afterUnconfirmed, id) !== undefined),
    '未确认时对象仍在文档中',
    JSON.stringify(circleIds),
  )
  expect(
    (await depthOf()) === depthBeforeDelete,
    '未确认删除不写历史',
    `depth=${await depthOf()}`,
  )

  const confirmed = await callAiTool('cad.delete_objects', { ids: circleIds }, { confirmed: true })
  expect(confirmed.ok === true, '确认后 delete_objects → ok')
  expect(
    Array.isArray(confirmed.value?.deleted) && confirmed.value.deleted.length === circleIds.length,
    '确认删除返回 deleted 列表',
    JSON.stringify(confirmed.value?.deleted),
  )
  const afterDelete = await geoState()
  expect(
    circleIds.every((id) => findObject(afterDelete, id) === undefined),
    '确认后对象已从文档移除',
  )
  expect(
    (await depthOf()) === depthBeforeDelete + 1,
    '确认删除只增加一条 undo',
    `depth=${await depthOf()}`,
  )

  /* ───────── ⑤ 选择 + 脚本 ───────── */
  await page.evaluate((id) => window.__cad3dGeo.select(id), pointId)
  const selection = await callAiTool('cad.get_selection')
  expect(
    selection.ok === true &&
      Array.isArray(selection.value?.ids) &&
      selection.value.ids.includes(pointId),
    'get_selection 读到当前选中的点',
    JSON.stringify(selection.value?.ids),
  )
  expect(
    selection.value?.objects?.[0]?.kind === 'point',
    'get_selection 返回对象摘要（kind=point）',
    JSON.stringify(selection.value?.objects?.[0]),
  )
  await page.evaluate(() => window.__cad3dGeo.select(null))

  const depthBeforeScript = await depthOf()
  const objectsBeforeScript = objectsOf(await geoState()).length
  const scriptCall = await callAiTool('cad.run_script', {
    actions: [
      {
        op: 'create',
        objects: [
          { kind: 'point', point: [100, 0, 0] },
          { kind: 'point', point: [101, 0, 0] },
        ],
      },
    ],
  })
  expect(scriptCall.ok === true, 'cad.run_script → ok')
  expect(
    Array.isArray(scriptCall.value?.ids) && scriptCall.value.ids.length === 2,
    'run_script 返回 2 个新建 id',
    JSON.stringify(scriptCall.value?.ids),
  )
  expect(
    objectsOf(await geoState()).length === objectsBeforeScript + 2,
    'run_script 后对象数 +2',
    String(objectsOf(await geoState()).length),
  )
  expect(
    (await depthOf()) === depthBeforeScript + 1,
    'run_script 只产生一条 undo',
    `depth=${await depthOf()}`,
  )
  const undoResult = await page.evaluate(() => window.__cad3dGeo.session.undo())
  expect(undoResult?.ok === true, 'run_script 后可以一条 undo 还原')
  expect(
    objectsOf(await geoState()).length === objectsBeforeScript,
    'undo 后对象数回到脚本前',
    String(objectsOf(await geoState()).length),
  )

  /* ───────── 错误路径（注册表契约） ───────── */
  const unknownTool = await callAiTool('cad.nope', {})
  expect(
    unknownTool.ok === false && /工具不存在/.test(unknownTool.error ?? ''),
    '未知工具返回可读错误（不抛异常）',
    String(unknownTool.error),
  )
  const badArgs = await callAiTool('cad.create_point', { point: [0, 0] })
  expect(
    badArgs.ok === false && /三个数字/.test(badArgs.error ?? ''),
    '非法坐标返回可操作参数错误',
    String(badArgs.error),
  )

  /* ───────── ⑥ AI 合并层可见性 ───────── */
  await page.waitForSelector('.bio-ai-assistant', { timeout: 60000 })
  await waitUntil(
    async () => {
      const text = await page.locator('.bio-ai-ctx').innerText()
      return /客户端\s*(\d+)/.test(text)
    },
    'AI 面板工具状态文案',
    30000,
  )
  const contextText = await page.locator('.bio-ai-ctx').innerText()
  expect(contextText.includes('可调用工具'), 'AI 面板显示「可调用工具」', contextText.slice(0, 160))
  const clientCountMatch = /客户端\s*(\d+)/.exec(contextText)
  const clientCount = clientCountMatch === null ? 0 : Number(clientCountMatch[1])
  expect(clientCount >= 10, 'AI 合并层看到客户端工具数 ≥10', String(clientCount))

  const chips = await page.locator('.bio-ai-tool-chip').allInnerTexts()
  expect(
    ['cad.get_state', 'cad.create_point', 'cad.delete_objects'].every((name) =>
      chips.includes(name),
    ),
    'AI 面板工具 chip 含 cad.* 工具',
    chips.join(','),
  )
  expect(chips.length >= 10, 'AI 面板工具 chip 数 ≥10', String(chips.length))

  // 打开抽屉（Ctrl+L 是面板自己的快捷键），截图可见工具清单。
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true }))
  })
  await waitUntil(
    async () => {
      const className = await page.locator('.bio-ai-drawer').getAttribute('class')
      return typeof className === 'string' && !className.includes('is-hidden')
    },
    'AI 抽屉展开',
    10000,
  )
  expect(true, 'AI 抽屉已展开')
  await screenshot('p189-02-ai-panel.png')

  /* ───────── ⑦ 控制台 ───────── */
  // 预期内的 HTTP 失败：arch-scheme 下浏览器会对未装配的内核/能力探针收到 503
  // （p185 同样口径）；favicon 缺失与 AI 状态探测的 401/404 也算预期。
  const expectedConsole = (entry) =>
    entry.text.includes('503 (Service Unavailable)') ||
    entry.text.includes('401 (Unauthorized)') ||
    entry.text.includes('404 (Not Found)') ||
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
  `# P189 客户端 AI 工具注册 真机验收（${new Date().toISOString()}）\n\n` +
    `端口 ${PORT}；DATA_DIR ${DATA_DIR}；BIO_PROFILE=arch-scheme\n\n` +
    `${log.join('\n')}\n`,
)
console.log(`日志写入 ${LOG_PATH}`)

// 子进程（演示服务）与 headless 浏览器可能仍有句柄；日志已落盘，直接给出退出码，
// 避免验收命令挂住（p184/p185 也踩过“检查跑完但进程不退出”）。
process.exit(failed > 0 || fatal !== null ? 1 : 0)
