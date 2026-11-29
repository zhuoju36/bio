/**
 * P185 真机验收：M8 几何 AI 工具 + 脚本/批量。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p185-acceptance.mjs
 *
 * 自起演示服务（端口 5253，隔离 /tmp/p185-acc-*，BIO_PROFILE=arch-scheme）：
 *  ① GET /api/geo/ai/tools：≥10 项、impact 分类、JSON Schema；
 *  ② read 工具：get_state 摘要、list_objects 过滤；
 *  ③ AI 创建：线（长度 5）、圆（r=2）、拉伸面（周长 10 × 向量 4 = 40）；
 *  ④ AI 删除：未确认 409 且对象仍在；确认后删除，一条 undo；
 *  ⑤ 脚本事务：create 3 + update + delete 一条 undo 全量还原；空脚本零历史；
 *     引用非法 422 零写入；
 *  ⑥ UI：运行脚本对话框（示例可跑）、AI 工具对话框（工具表 select、
 *     未确认删除显示服务端 409 原文、勾选后删除成功）；
 *  ⑦ 控制台 0 非预期 error；截图 /tmp/p185-*.png；日志 p185-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'
import { circleCenter, lineEndpoints } from '../../../packages/bio-geo/dist/index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P185_PORT ?? 5253)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p185-acc-data'
const WORKSPACE_DIR = '/tmp/p185-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p185-verify-log.txt')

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

const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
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

  /* ───────── ① AI 工具表 ───────── */
  const toolsResponse = await getJson('/api/geo/ai/tools')
  const tools = Array.isArray(toolsResponse.json?.tools) ? toolsResponse.json.tools : []
  expect(toolsResponse.status === 200 && toolsResponse.json?.ok === true, 'GET /api/geo/ai/tools → 200')
  expect(tools.length >= 10, '工具表 ≥10 项', String(tools.length))
  const toolByName = new Map(tools.map((tool) => [tool.name, tool]))
  const requiredTools = [
    'cad.get_state',
    'cad.list_objects',
    'cad.create_point',
    'cad.create_line',
    'cad.create_circle',
    'cad.create_spline',
    'cad.create_planar_surface',
    'cad.create_extrude_surface',
    'cad.delete_objects',
    'cad.run_script',
  ]
  expect(
    requiredTools.every((name) => toolByName.has(name)),
    '工具表包含 10 个约定工具',
    requiredTools.filter((name) => !toolByName.has(name)).join(',') || 'all',
  )
  expect(
    ['cad.get_state', 'cad.list_objects'].every(
      (name) => toolByName.get(name)?.impact === 'read',
    ),
    '读工具 impact=read',
    `${toolByName.get('cad.get_state')?.impact}/${toolByName.get('cad.list_objects')?.impact}`,
  )
  expect(
    ['cad.create_point', 'cad.create_line', 'cad.create_circle', 'cad.create_spline',
      'cad.create_planar_surface', 'cad.create_extrude_surface', 'cad.run_script'].every(
      (name) => toolByName.get(name)?.impact === 'create',
    ),
    '创建工具 impact=create',
  )
  expect(toolByName.get('cad.delete_objects')?.impact === 'destructive', '删除工具 impact=destructive')
  const pointSchema = toolByName.get('cad.create_point')?.inputSchema
  expect(
    pointSchema?.type === 'object' &&
      Array.isArray(pointSchema?.required) &&
      pointSchema.required.includes('point') &&
      pointSchema?.properties?.point !== undefined,
    'create_point schema：object + required[point]',
  )
  expect(
    Array.isArray(toolByName.get('cad.delete_objects')?.inputSchema?.required) &&
      toolByName.get('cad.delete_objects').inputSchema.required.includes('ids'),
    'delete_objects schema：required[ids]',
  )

  /* ───────── ② AI read ───────── */
  const initialState = await postJson('/api/geo/ai/call', { tool: 'cad.get_state', args: {} })
  expect(
    initialState.status === 200 && initialState.json?.summary?.objectCount === 0,
    'get_state：空文档 objectCount=0',
    JSON.stringify(initialState.json?.summary),
  )
  const initialList = await postJson('/api/geo/ai/call', {
    tool: 'cad.list_objects',
    args: { kind: 'point' },
  })
  expect(
    initialList.status === 200 && initialList.json?.count === 0,
    'list_objects：空文档 point 计数=0',
    String(initialList.json?.count),
  )

  /* ───────── ③ AI 创建：线 / 圆 / 拉伸面 ───────── */
  const lineCall = await postJson('/api/geo/ai/call', {
    tool: 'cad.create_line',
    args: { start: [0, 0, 0], end: [3, 4, 0] },
  })
  expect(lineCall.status === 200, 'AI 建线 → 200', String(lineCall.status))
  expect(
    Array.isArray(lineCall.json?.ids) && lineCall.json.ids.length === 3,
    'AI 建线返回 3 个 id（2 点 + 1 线）',
    JSON.stringify(lineCall.json?.ids),
  )
  const lineDocument = lineCall.json?.document
  const lineDef = lineDocument?.objects?.find?.((object) => object.id === 'cv-1')
  const lineEnds = lineDef === undefined ? undefined : lineEndpoints(lineDocument, lineDef)
  const lineLength =
    lineEnds === undefined
      ? Number.NaN
      : Math.hypot(
          lineEnds.end[0] - lineEnds.start[0],
          lineEnds.end[1] - lineEnds.start[1],
          lineEnds.end[2] - lineEnds.start[2],
        )
  expect(approx(lineLength, 5), 'AI 建线线长 = 5', String(lineLength))
  expect(lineCall.json?.history?.depth === 1, 'AI 建线只产生一条 history', String(lineCall.json?.history?.depth))

  const circleCall = await postJson('/api/geo/ai/call', {
    tool: 'cad.create_circle',
    args: { center: [10, 0, 0], radius: 2 },
  })
  expect(circleCall.status === 200, 'AI 建圆 → 200', String(circleCall.status))
  const circleDocument = circleCall.json?.document
  const circleDef = circleDocument?.objects?.find?.((object) => object.id === 'cv-2')
  const circleCenterPoint = circleDef === undefined ? undefined : circleCenter(circleDocument, circleDef)
  expect(circleDef?.kind === 'circle' && circleDef.radius === 2, 'AI 建圆 r = 2', String(circleDef?.radius))
  expect(
    Array.isArray(circleCenterPoint) && approx(circleCenterPoint[0], 10) && approx(circleCenterPoint[1], 0),
    'AI 建圆圆心 = [10,0,0]',
    JSON.stringify(circleCenterPoint),
  )
  expect(circleCall.json?.history?.depth === 2, 'AI 建圆后 history.depth=2', String(circleCall.json?.history?.depth))

  // 矩形轮廓 2×3（周长 10），沿 +Z 拉伸 4 → 侧面积 40。
  const profileCoordinates = [
    [0, 10, 0],
    [2, 10, 0],
    [2, 13, 0],
    [0, 13, 0],
  ]
  const profileIds = []
  for (const point of profileCoordinates) {
    const created = await postJson('/api/geo/ai/call', {
      tool: 'cad.create_point',
      args: { point },
    })
    if (Array.isArray(created.json?.ids)) profileIds.push(created.json.ids[0])
  }
  expect(profileIds.length === 4, 'AI 建 4 个轮廓点', JSON.stringify(profileIds))
  const extrudeCall = await postJson('/api/geo/ai/call', {
    tool: 'cad.create_extrude_surface',
    args: { profile: profileIds, vector: [0, 0, 4] },
  })
  expect(extrudeCall.status === 200, 'AI 建拉伸面 → 200', String(extrudeCall.status))
  const extrudeDocument = extrudeCall.json?.document
  const extrudeDef = extrudeDocument?.objects?.find?.((object) => object.id === 'sf-1')
  expect(
    extrudeDef?.kind === 'extrude-surface' &&
      Array.isArray(extrudeDef.profile) &&
      extrudeDef.profile.length === 4,
    '拉伸面 profile 引用 4 个点',
    JSON.stringify(extrudeDef?.profile),
  )
  const profilePoints = (extrudeDef?.profile ?? []).map(
    (id) => extrudeDocument?.objects?.find?.((object) => object.id === id)?.point,
  )
  let perimeter = 0
  for (let index = 0; index < profilePoints.length; index += 1) {
    const current = profilePoints[index]
    const next = profilePoints[(index + 1) % profilePoints.length]
    if (!Array.isArray(current) || !Array.isArray(next)) continue
    perimeter += Math.hypot(next[0] - current[0], next[1] - current[1], next[2] - current[2])
  }
  const lateralArea =
    perimeter * Math.hypot(extrudeDef?.vector?.[0] ?? 0, extrudeDef?.vector?.[1] ?? 0, extrudeDef?.vector?.[2] ?? 0)
  expect(approx(perimeter, 10), '拉伸轮廓周长 = 10', String(perimeter))
  expect(approx(lateralArea, 40), '拉伸侧面积 = 40', String(lateralArea))

  /* ───────── ④ AI 删除：确认闸门 ───────── */
  const depthBeforeDelete = extrudeCall.json?.history?.depth
  const unconfirmedDelete = await postJson('/api/geo/ai/call', {
    tool: 'cad.delete_objects',
    args: { ids: ['cv-1'] },
  })
  const deleteError = unconfirmedDelete.json?.error
  expect(unconfirmedDelete.status === 409, '删除未确认 → 409', String(unconfirmedDelete.status))
  expect(deleteError?.code === 'geo-confirm-required', '删除未确认错误码 geo-confirm-required', String(deleteError?.code))
  expect(
    typeof deleteError?.message === 'string' &&
      deleteError.message.includes('cv-1') &&
      deleteError.message.includes('1 个对象'),
    '409 原文列出将删 id 与数量',
    String(deleteError?.message),
  )
  const afterUnconfirmed = await getJson('/api/geo/state')
  const lineStillThere = afterUnconfirmed.json?.document?.objects?.some?.((object) => object.id === 'cv-1')
  expect(lineStillThere === true, '未确认时 cv-1 仍在文档中')
  expect(
    afterUnconfirmed.json?.history?.depth === depthBeforeDelete,
    '未确认删除不写历史',
    `depth=${afterUnconfirmed.json?.history?.depth}`,
  )

  const confirmedDelete = await postJson('/api/geo/ai/call', {
    tool: 'cad.delete_objects',
    args: { ids: ['cv-1'] },
    confirm: true,
  })
  expect(confirmedDelete.status === 200, '确认后删除 → 200', String(confirmedDelete.status))
  expect(
    Array.isArray(confirmedDelete.json?.deleted) && confirmedDelete.json.deleted.includes('cv-1'),
    '确认删除返回 deleted=[cv-1]',
    JSON.stringify(confirmedDelete.json?.deleted),
  )
  expect(
    confirmedDelete.json?.document?.objects?.some?.((object) => object.id === 'cv-1') === false,
    '确认后 cv-1 已从文档移除',
  )
  expect(
    confirmedDelete.json?.history?.depth === depthBeforeDelete + 1,
    '确认删除只增加一条 history',
    String(confirmedDelete.json?.history?.depth),
  )

  /* ───────── ⑤ 脚本事务 ───────── */
  const stateBeforeScript = await getJson('/api/geo/state')
  const beforeDepth = stateBeforeScript.json?.history?.depth ?? 0
  const beforePointIds = (stateBeforeScript.json?.document?.objects ?? [])
    .filter((object) => object.kind === 'point')
    .map((object) => object.id)
  const scriptResponse = await postJson('/api/geo/script', {
    actions: [
      {
        op: 'create',
        objects: [
          { kind: 'point', point: [100, 0, 0] },
          { kind: 'point', point: [101, 0, 0] },
          { kind: 'point', point: [102, 0, 0] },
        ],
      },
      { op: 'update', patches: [{ id: 'pt-1', patch: { point: [1, 1, 0] } }] },
      { op: 'delete', ids: ['pt-2'] },
    ],
  })
  expect(scriptResponse.status === 200, '脚本事务 create+update+delete → 200', String(scriptResponse.status))
  expect(
    Array.isArray(scriptResponse.json?.ids) && scriptResponse.json.ids.length === 3,
    '脚本返回 3 个新建 id',
    JSON.stringify(scriptResponse.json?.ids),
  )
  const scriptResults = Array.isArray(scriptResponse.json?.results) ? scriptResponse.json.results : []
  expect(
    scriptResults.length === 3 &&
      scriptResults[0]?.op === 'create' &&
      scriptResults[1]?.op === 'update' &&
      scriptResults[2]?.op === 'delete',
    '脚本 results 按动作顺序返回 create/update/delete',
    JSON.stringify(scriptResults.map((entry) => entry.op)),
  )
  const scriptDocument = scriptResponse.json?.document
  const scriptPointIds = (scriptDocument?.objects ?? [])
    .filter((object) => object.kind === 'point')
    .map((object) => object.id)
  const createdPointIds = scriptResponse.json?.ids ?? []
  expect(
    createdPointIds.every((id) => scriptPointIds.includes(id)) &&
      scriptPointIds.includes('pt-2') === false,
    '脚本后：3 个新点存在、pt-2 已删除',
    JSON.stringify({ createdPointIds, hasP2: scriptPointIds.includes('pt-2') }),
  )
  const movedPoint = scriptDocument?.objects?.find?.((object) => object.id === 'pt-1')
  expect(
    Array.isArray(movedPoint?.point) && approx(movedPoint.point[0], 1) && approx(movedPoint.point[1], 1),
    '脚本 update 生效：pt-1 = [1,1,0]',
    JSON.stringify(movedPoint?.point),
  )
  expect(
    scriptResponse.json?.history?.depth === beforeDepth + 1,
    '脚本事务只产生一条 history',
    String(scriptResponse.json?.history?.depth),
  )
  expect(
    scriptResponse.json?.history?.undoLabel === '运行几何脚本',
    '脚本撤销标签 = 运行几何脚本',
    String(scriptResponse.json?.history?.undoLabel),
  )

  const undoScript = await postJson('/api/geo/undo', {})
  const restoredObjects = undoScript.json?.document?.objects ?? []
  const restoredIds = restoredObjects.map((object) => object.id)
  const restoredPoint1 = restoredObjects.find((object) => object.id === 'pt-1')
  expect(
    restoredIds.includes('pt-2') && createdPointIds.every((id) => restoredIds.includes(id) === false),
    '一条 undo 还原删除与新建',
    JSON.stringify({ hasP2: restoredIds.includes('pt-2'), createdPointIds }),
  )
  expect(
    Array.isArray(restoredPoint1?.point) && approx(restoredPoint1.point[0], 0),
    '一条 undo 还原 update：pt-1 = [0,0,0]',
    JSON.stringify(restoredPoint1?.point),
  )
  expect(
    undoScript.json?.history?.depth === beforeDepth,
    'undo 后 history.depth 回到脚本前',
    String(undoScript.json?.history?.depth),
  )
  expect(
    beforePointIds.every((id) => restoredIds.includes(id)),
    'undo 后原有全部点都在',
    `${beforePointIds.length} 个点`,
  )

  const emptyScript = await postJson('/api/geo/script', { actions: [] })
  expect(
    emptyScript.status === 200 &&
      Array.isArray(emptyScript.json?.results) &&
      emptyScript.json.results.length === 0,
    '空 actions → 200、results=[]',
    JSON.stringify(emptyScript.json?.results),
  )
  expect(
    emptyScript.json?.history?.depth === beforeDepth,
    '空 actions 不产生历史',
    String(emptyScript.json?.history?.depth),
  )

  const objectsBeforeInvalid = (await getJson('/api/geo/state')).json?.document?.objects?.length
  const invalidScript = await postJson('/api/geo/script', {
    actions: [
      {
        op: 'create',
        objects: [
          { kind: 'point', point: [200, 0, 0] },
          { kind: 'line', start: 'pt-1', end: 'pt-999' },
        ],
      },
    ],
  })
  expect(invalidScript.status === 422, '脚本引用不存在 → 422', String(invalidScript.status))
  const afterInvalid = await getJson('/api/geo/state')
  expect(
    afterInvalid.json?.document?.objects?.length === objectsBeforeInvalid &&
      afterInvalid.json?.history?.depth === beforeDepth,
    '脚本失败零写入（对象数与历史不变）',
    `objects=${afterInvalid.json?.document?.objects?.length}, depth=${afterInvalid.json?.history?.depth}`,
  )

  /* ───────── ⑥ UI：脚本 + AI 工具对话框 ───────── */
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
  await waitUntil(async () => (await page.evaluate(() => window.__cad3dGeo.state())).loaded === true, 'UI 几何会话加载')

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const ribbon = (id) => page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`)
  const submitDialog = async (dialog) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  }
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }

  expect((await ribbon('cad3d.geo.script').count()) === 1, 'UI 命令存在：cad3d.geo.script')
  expect((await ribbon('cad3d.geo.ai-tools').count()) === 1, 'UI 命令存在：cad3d.geo.ai-tools')

  const beforeUiScript = (await geoState()).document.objects.length
  await clickRibbonCommand(page, 'cad3d.geo.script')
  await page.waitForSelector('[data-geo-dialog="geo-script"]', { timeout: 30000 })
  expect(
    (await page.locator('[data-geo-dialog="geo-script"] [data-geo-param="script"]').count()) === 1,
    '脚本对话框有 textarea[data-geo-param=script]',
  )
  await page.locator('[data-geo-action="script-example"]').click()
  const scriptText = await page
    .locator('[data-geo-dialog="geo-script"] [data-geo-param="script"]')
    .inputValue()
  expect(scriptText.includes('"actions"'), '脚本对话框“填入示例”写入示例 JSON')
  await screenshot('p185-01-script.png')
  await submitDialog('geo-script')
  await page.waitForSelector('[data-geo-dialog="geo-script"]', { state: 'detached', timeout: 30000 })
  await waitUntil(
    async () => (await geoState()).document.objects.length === beforeUiScript + 3,
    'UI 脚本示例新建 3 个点',
  )
  expect(
    (await geoState()).document.objects.length === beforeUiScript + 3,
    'UI 脚本示例生效：对象数 +3',
    String((await geoState()).document.objects.length),
  )
  const scriptToast = (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  expect(scriptToast.includes('脚本已执行'), 'UI 脚本成功 notify（含“脚本已执行”）', scriptToast.slice(0, 200))

  await clickRibbonCommand(page, 'cad3d.geo.ai-tools')
  await page.waitForSelector('[data-geo-dialog="geo-ai-tools"]', { timeout: 30000 })
  const optionCount = await page
    .locator('[data-geo-dialog="geo-ai-tools"] [data-geo-param="tool"] option')
    .count()
  expect(optionCount === tools.length, 'AI 工具对话框 select 选项数 = 工具表数量', String(optionCount))
  await page
    .locator('[data-geo-dialog="geo-ai-tools"] [data-geo-param="tool"]')
    .selectOption('cad.create_point')
  await page
    .locator('[data-geo-dialog="geo-ai-tools"] [data-geo-param="args"]')
    .fill('{"point":[50,0,0]}')
  await screenshot('p185-02-ai-tools.png')
  await submitDialog('geo-ai-tools')
  await page.waitForSelector('[data-geo-dialog="geo-ai-tools"]', { state: 'detached', timeout: 30000 })
  await waitUntil(
    async () =>
      (await geoState()).document.objects.some(
        (object) => object.kind === 'point' && object.point?.[0] === 50,
      ),
    'UI AI 建点 [50,0,0]',
  )
  const uiPoint = (await geoState()).document.objects.find(
    (object) => object.kind === 'point' && object.point?.[0] === 50,
  )
  expect(uiPoint !== undefined, 'UI AI 建点成功：[50,0,0]', JSON.stringify(uiPoint))
  const createToast = (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  expect(createToast.includes('cad.create_point'), 'UI AI 创建 notify 含工具名', createToast.slice(0, 200))
  const objectCountBeforeDelete = (await geoState()).document.objects.length

  // 删除未确认：对话框不关、内联显示服务端 409 原文，对象仍在。
  await clickRibbonCommand(page, 'cad3d.geo.ai-tools')
  await page.waitForSelector('[data-geo-dialog="geo-ai-tools"]', { timeout: 30000 })
  await page
    .locator('[data-geo-dialog="geo-ai-tools"] [data-geo-param="tool"]')
    .selectOption('cad.delete_objects')
  await page
    .locator('[data-geo-dialog="geo-ai-tools"] [data-geo-param="args"]')
    .fill(JSON.stringify({ ids: [uiPoint.id] }))
  await submitDialog('geo-ai-tools')
  await page.waitForSelector('[data-geo-dialog="geo-ai-tools"] .bio-geo-inline-error:not([hidden])', {
    timeout: 30000,
  })
  const inlineError = await page
    .locator('[data-geo-dialog="geo-ai-tools"] .bio-geo-inline-error')
    .innerText()
  expect(
    inlineError.includes('geo-confirm-required') || inlineError.includes('需要确认'),
    'UI 删除未确认显示服务端 409 原文',
    inlineError.slice(0, 240),
  )
  expect(inlineError.includes(uiPoint.id), 'UI 409 原文包含将删 id', inlineError.slice(0, 240))
  expect(
    (await geoState()).document.objects.length === objectCountBeforeDelete,
    'UI 删除未确认：对象仍在',
    String((await geoState()).document.objects.length),
  )

  // 勾选确认后重试：对话框关闭、对象删除、notify。
  await page.locator('[data-geo-dialog="geo-ai-tools"] [data-geo-param="confirm"]').check()
  await submitDialog('geo-ai-tools')
  await page.waitForSelector('[data-geo-dialog="geo-ai-tools"]', { state: 'detached', timeout: 30000 })
  await waitUntil(
    async () => (await geoState()).document.objects.length === objectCountBeforeDelete - 1,
    'UI 确认删除后对象数 -1',
  )
  expect(
    (await geoState()).document.objects.some((object) => object.id === uiPoint.id) === false,
    'UI 确认后对象已删除',
  )
  const deleteToast = (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  expect(deleteToast.includes('cad.delete_objects'), 'UI 删除成功 notify 含工具名', deleteToast.slice(0, 200))

  /* ───────── ⑦ 控制台 ───────── */
  // 预期内的 HTTP 失败：本脚本故意触发一次删除未确认 409；arch-scheme 下
  // 浏览器会对未装配的内核/能力探针收到 503（p184 同样口径）。其余 error 都算回归。
  const expectedConsole = (entry) =>
    entry.text.includes('409 (Conflict)') ||
    entry.text.includes('503 (Service Unavailable)') ||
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
  `# P185 M8 AI 工具 + 脚本/批量 真机验收（${new Date().toISOString()}）\n\n` +
    `端口 ${PORT}；DATA_DIR ${DATA_DIR}；BIO_PROFILE=arch-scheme\n\n` +
    `${log.join('\n')}\n`,
)
console.log(`日志写入 ${LOG_PATH}`)

// 子进程（演示服务）与 headless 浏览器可能仍有句柄；日志已落盘，直接给出退出码，
// 避免验收命令挂住（p184 也踩过“检查跑完但进程不退出”）。
process.exit(failed > 0 || fatal !== null ? 1 : 0)
