/**
 * P254 真机验收：命令选择双模式 C2（多组 / 有序选择）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p254-acceptance.mjs
 *
 * 自起演示服务（端口 5303，隔离 /tmp/p254-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 功能区：网格布尔 / 拉伸面 / 旋转面 / 放样面 / 扫掠面 / 按曲线修剪 /
 *     连接曲面在**无选择**时不再禁用；planar/patch 保持“先选曲线”的旧口径；
 *  ② 布尔（第一组/第二组）：无预选 → 第一组 Enter 推进 → 第二组 Enter →
 *     原有对话框；a/b 顺序 = 组顺序；预选 2 个网格直接开对话框（预选优先）；
 *     第二组选第一组同一对象当场拒绝；Esc 回退第一组、再 Esc 取消（零写入）；
 *  ③ 放样（有序截面）：无预选按点选顺序；预选顺序原样保留（sections 顺序）；
 *  ④ 拉伸/旋转：无预选先选轮廓，Enter 后开原有对话框；点选点对象被拒绝且
 *     不吞候选；预选曲线直接开对话框；
 *  ⑤ 扫掠：无预选选轨道+轮廓（顺序保留），Enter 开对话框并生成 sweep-surface；
 *  ⑥ 按曲线修剪（曲面 + 切割曲线两组）：第一组选曲面、第二组选闭合曲线，
 *     Enter 开对话框；提交写 trimmed-surface（source/cutters/keep 一条 undo）；
 *     预选“切割曲线 + 曲面”逆序也能直接开对话框；
 *  ⑦ 连接曲面（多曲面）：无预选框/点选 ≥2 个曲面 → Enter → joined-surface；
 *  ⑧ 子对象（面/边/顶点）选择在命令选择阶段**只读保留**，不被子对象外选择清空；
 *  ⑨ 每条创建/编辑仍是一条 undo；0 pageerror / 0 非预期 console error /
 *     0 原生 dialog；截图 4 张。
 *
 * 断言 ≥ 30。日志写 p254-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { activateTabForCommand, clickCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P254_PORT ?? 5303)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p254-arch-data'
const WORKSPACE_DIR = '/tmp/p254-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p254-verify-log.txt')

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
      if (state.status === 200) return state.json
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

/** 单位立方体 [0,1]³（8 顶点 / 12 三角，外向）。 */
const CUBE_POSITIONS = [
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
  0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
]
const CUBE_INDICES = [
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  1, 2, 6, 1, 6, 5,
  2, 3, 7, 2, 7, 6,
  3, 0, 4, 3, 4, 7,
]

function encodeMesh(positions, indices) {
  const positionBytes = Buffer.alloc(positions.length * 4)
  positions.forEach((value, index) => positionBytes.writeFloatLE(value, index * 4))
  const indexBytes = Buffer.alloc(indices.length * 4)
  indices.forEach((value, index) => indexBytes.writeUInt32LE(value, index * 4))
  return {
    positionsBase64: positionBytes.toString('base64'),
    indicesBase64: indexBytes.toString('base64'),
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  }
}

function cube(offset) {
  return {
    positions: CUBE_POSITIONS.map((value, index) => value + offset[index % 3]),
    indices: [...CUBE_INDICES],
  }
}

function square(x, y, z, size = 2) {
  return {
    kind: 'polyline',
    points: [
      [x, y, z],
      [x + size, y, z],
      [x + size, y + size, z],
      [x, y + size, z],
    ],
    closed: true,
  }
}

let browser = null
let page = null
let server = null
let fatal = null
const nativeDialogs = []

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪（arch-scheme）')

  /* ───────── ① API 夹具 ───────── */
  const ids = {}
  const created = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [60, 60, 0] },
      square(0, 0, 0, 2), // 0 extrude profile
      square(10, 0, 0, 2), // 1 loft A
      square(16, 10, 2, 2), // 2 loft B
      { kind: 'circle', center: [20, 1, 0], normal: [0, 0, 1], radius: 1 }, // 3 revolve profile
      {
        kind: 'polyline',
        points: [
          [30, 0, 0],
          [30, 0, 2],
          [32, 0, 2],
        ],
        closed: false,
      }, // 4 sweep rail
      { kind: 'circle', center: [30, 0, 0], normal: [0, 0, 1], radius: 0.5 }, // 5 sweep profile
      square(40, 0, 0, 10), // 6 trim boundary square
      { kind: 'circle', center: [48.5, 8.5, 0], normal: [0, 0, 1], radius: 1 }, // 7 trim cutter
      square(60, 0, 0, 8), // 8 join A
      square(68, 0, 0, 8), // 9 join B
    ],
  })
  expect(
    created.status === 200 && Array.isArray(created.json?.document?.objects),
    'API 批量创建曲线/点夹具',
    `${created.status} ${created.text.slice(0, 120)}`,
  )
  const curveObjects = (created.json?.document?.objects ?? []).filter(
    (object) => object.kind !== 'point',
  )
  const pointId = (created.json?.document?.objects ?? []).find(
    (object) => object.kind === 'point',
  )?.id
  ids.profile = curveObjects[0]?.id
  ids.loftA = curveObjects[1]?.id
  ids.loftB = curveObjects[2]?.id
  ids.revolve = curveObjects[3]?.id
  ids.rail = curveObjects[4]?.id
  ids.sweepProfile = curveObjects[5]?.id
  ids.trimBoundary = curveObjects[6]?.id
  ids.cutter = curveObjects[7]?.id
  ids.joinA = curveObjects[8]?.id
  ids.joinB = curveObjects[9]?.id
  expect(
    [ids.profile, ids.loftA, ids.loftB, ids.revolve, ids.rail, ids.sweepProfile, ids.trimBoundary, ids.cutter, ids.joinA, ids.joinB].every(
      (id) => typeof id === 'string',
    ),
    '夹具 id 可读',
    JSON.stringify(ids),
  )

  // 曲面：修剪目标 + 连接来源 A/B。
  const trimSurface = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    boundaries: [ids.trimBoundary],
  })
  const joinSurfaceA = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    boundaries: [ids.joinA],
  })
  const joinSurfaceB = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    boundaries: [ids.joinB],
  })
  expect(
    trimSurface.status === 200 && joinSurfaceA.status === 200 && joinSurfaceB.status === 200,
    'API 创建 3 个平面面（修剪目标 + Join 来源）',
    `${trimSurface.status}/${joinSurfaceA.status}/${joinSurfaceB.status}`,
  )
  ids.trimSurface = trimSurface.json?.id
  ids.joinSurfaceA = joinSurfaceA.json?.id
  ids.joinSurfaceB = joinSurfaceB.json?.id

  // 网格：布尔 A/B（错位 0.5）。
  const meshA = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(cube([80, 0, 0]).positions, CUBE_INDICES),
  })
  const meshB = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(cube([80.5, 0, 0]).positions, CUBE_INDICES),
  })
  expect(
    meshA.status === 200 && meshB.status === 200,
    'API 创建两个布尔网格',
    `${meshA.status}/${meshB.status}`,
  )
  ids.meshA = meshA.json?.document?.objects?.at(-1)?.id
  ids.meshB = meshB.json?.document?.objects?.at(-1)?.id

  const FIXTURE_COUNT = ((await getJson('/api/geo/state')).json?.document?.objects ?? []).length
  note(`夹具对象数 ${FIXTURE_COUNT}`)

  /* ───────── ② 打开页面 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss()
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().loaded)) === true,
    '几何文档加载',
  )
  await waitUntil(
    async () => {
      const status = await getJson('/api/solid/status')
      return status.status === 200 && status.json?.ok === true
    },
    '三维内核状态就绪',
  )
  await wait(800)
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(900)
  const fixtureHistoryDepth = await page.evaluate(
    () => window.__cad3dGeo.state().history.depth,
  )

  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const objects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const objectCount = async () => (await objects()).length
  const objectById = async (id) => (await objects()).find((object) => object.id === id)
  const historyDepth = async () =>
    await page.evaluate(() => window.__cad3dGeo.state().history.depth)
  const selectionIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const selectMany = (list) =>
    page.evaluate((value) => {
      window.__cad3dGeo.selectMany(value)
      return window.__cad3dGeo.selectedIds()
    }, list)
  const selectNone = () =>
    page.evaluate(() => {
      window.__cad3dGeo.selectNone()
      return window.__cad3dGeo.selectedIds()
    })
  const project = (id) => page.evaluate((value) => window.__cad3dGeo.project(value), id)
  const session = () => page.evaluate(() => window.__cad3dGeo.commandSession())
  const sessionInput = (text) =>
    page.evaluate((value) => window.__cad3dGeo.commandSessionInput(value), text)
  const promptInfo = () => page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  const subObject = () => page.evaluate(() => window.__cad3dGeo.subObject())
  const meshEditSelection = () => page.evaluate(() => window.__cad3dGeo.meshEditSelection())
  const undo = async () => {
    await page.evaluate(() => window.__cad3dGeo.session.undo())
    await wait(550)
  }
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const clickObject = async (id, key = null) => {
    const position = await project(id)
    if (position === null || position === undefined) throw new Error(`对象 ${id} 不在画面内`)
    if (key !== null) await page.keyboard.down(key)
    await page.mouse.move(position.x, position.y, { steps: 4 })
    await wait(120)
    await page.mouse.click(position.x, position.y)
    if (key !== null) await page.keyboard.up(key)
    await wait(320)
  }
  const commandState = async (commandId) => {
    await activateTabForCommand(page, commandId)
    const button = page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
    const count = await button.count()
    return {
      visible: count === 1 && (await button.first().isVisible()),
      ariaDisabled: count === 1 ? await button.first().getAttribute('aria-disabled') : null,
      title: count === 1 ? await button.first().getAttribute('title') : null,
    }
  }
  const startSession = async (commandId, label) => {
    await clickCommand(page, commandId)
    await waitUntil(async () => (await session()).active === true, label)
    return session()
  }
  const finishWithDockEnter = async () => {
    await commandInput().click()
    await commandInput().fill('')
    await page.keyboard.press('Enter')
    await wait(450)
  }
  const cancelSession = async () => {
    await sessionInput('x')
    await wait(250)
  }
  const pressEscape = async () => {
    await page.evaluate(() => document.activeElement?.blur?.())
    await page.keyboard.press('Escape')
    await wait(350)
  }
  const dialog = (kind) => page.locator(`[data-geo-dialog="${kind}"]`)
  const dialogText = async (kind) => (await dialog(kind).innerText()).trim()
  const waitDialog = async (kind) => {
    await page.waitForSelector(`[data-geo-dialog="${kind}"]`, { timeout: 30000 })
  }
  const submitDialog = async (kind) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    await page.waitForSelector(`[data-geo-dialog="${kind}"]`, {
      state: 'detached',
      timeout: 120000,
    })
    await wait(600)
  }
  const cancelDialog = async (kind) => {
    await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
    await page.waitForSelector(`[data-geo-dialog="${kind}"]`, {
      state: 'detached',
      timeout: 30000,
    })
    await wait(350)
  }
  const fillDialogParam = (kind, param, value) =>
    page.locator(`[data-geo-dialog="${kind}"] [data-geo-param="${param}"]`).fill(String(value))

  expect((await objectCount()) === FIXTURE_COUNT, `页面同步夹具对象数 ${FIXTURE_COUNT}`, String(await objectCount()))
  expect((await selectionIds()).length === 0, '验收起点：无选择')

  /* ───────── ③ 功能区：迁移命令无选择也不禁用 ───────── */
  const migratedCommands = [
    ['cad3d.geo.mesh-boolean', '网格布尔'],
    ['cad3d.surface.extrude', '拉伸面'],
    ['cad3d.surface.revolve', '旋转面'],
    ['cad3d.surface.loft', '放样面'],
    ['cad3d.surface.sweep', '扫掠面'],
    ['cad3d.surface.trim-curve', '按曲线修剪'],
    ['cad3d.surface.join', '连接曲面'],
  ]
  for (const [commandId, label] of migratedCommands) {
    const state = await commandState(commandId)
    expect(state.visible, `功能区有「${label}」按钮`, commandId)
    expect(state.ariaDisabled !== 'true', `无选择时「${label}」可启动选择阶段`, String(state.ariaDisabled))
  }
  const planarState = await commandState('cad3d.surface.planar')
  expect(
    planarState.ariaDisabled === 'true' && /先选中/.test(String(planarState.title)),
    'planar 保持旧口径（无选择禁用）',
    String(planarState.title),
  )

  /* ───────── ④ 布尔：第一组/第二组 ───────── */
  await selectNone()
  const booleanStarted = await startSession('cad3d.geo.mesh-boolean', '布尔进入第一组选择')
  expect(booleanStarted.step === 1 && booleanStarted.stepCount === 2, '布尔是多组计划（2 组）', JSON.stringify({ step: booleanStarted.step, stepCount: booleanStarted.stepCount }))
  expect(/第 1\/2 组/.test(booleanStarted.prompt), '布尔提示行标出第一组', booleanStarted.prompt)
  expect((await historyDepth()) === fixtureHistoryDepth, '进入布尔选择阶段零写入')
  const booleanPrompt = await promptInfo()
  expect(
    booleanPrompt.options.some((item) => item.label === '完成 Enter') &&
      booleanPrompt.options.some((item) => item.label === '取消 Esc'),
    '布尔第一组提供完成/取消 chips',
    JSON.stringify(booleanPrompt.options.map((item) => item.label)),
  )
  await clickObject(ids.meshA)
  let current = await session()
  expect(current.ids.length === 1 && current.ids[0] === ids.meshA, '第一组点选 1 个网格', JSON.stringify(current.ids))
  await finishWithDockEnter()
  current = await session()
  expect(current.active === true && current.step === 2, '第一组 Enter 推进到第二组（不执行）', JSON.stringify({ active: current.active, step: current.step }))
  expect(current.ids.length === 0, '第二组候选清空')
  expect(
    (await promptInfo()).options.some((item) => item.label === '回退 Esc'),
    '第二组 chips 改为「回退 Esc」',
    JSON.stringify((await promptInfo()).options.map((item) => item.label)),
  )
  await clickObject(ids.meshB)
  current = await session()
  expect(current.ids.length === 1 && current.ids[0] === ids.meshB, '第二组点选第 2 个网格', JSON.stringify(current.ids))
  await finishWithDockEnter()
  await waitDialog('mesh-boolean')
  expect((await session()).active === false, '第二组 Enter 后退出选择阶段并打开原有布尔对话框')
  const booleanText = await dialogText('mesh-boolean')
  expect(
    booleanText.indexOf(ids.meshA) >= 0 &&
      booleanText.indexOf(ids.meshA) < booleanText.indexOf(ids.meshB),
    '布尔对话框 a = 第一组、b = 第二组（组顺序）',
    booleanText.slice(0, 220),
  )
  expect((await historyDepth()) === fixtureHistoryDepth, '取消布尔对话框前零写入')
  await cancelDialog('mesh-boolean')
  await shot('p254-01-boolean-groups.png')

  // 第二组重复选第一组对象：当场拒绝且留在第二组。
  await selectNone()
  await startSession('cad3d.geo.mesh-boolean', '布尔重复组检查')
  await clickObject(ids.meshA)
  await finishWithDockEnter()
  current = await session()
  expect(current.step === 2, '重复组用例处于第二组', String(current.step))
  await clickObject(ids.meshA)
  current = await session()
  expect(
    current.active === true && /不同对象/.test(String(current.error)),
    '第二组选第一组对象被拒绝并留在选择阶段',
    JSON.stringify({ active: current.active, error: current.error }),
  )
  await pressEscape()
  expect((await session()).step === 1, 'Esc 回退到第一组')
  await pressEscape()
  expect((await session()).active === false, '再 Esc 取消整个布尔选择')
  expect((await selectionIds()).length === 0, '取消后恢复进入前的空选择')

  // 预选优先：2 个网格直接开对话框，不进入选择阶段。
  await selectMany([ids.meshB, ids.meshA])
  await clickCommand(page, 'cad3d.geo.mesh-boolean')
  await waitDialog('mesh-boolean')
  expect((await session()).active === false, '预选 2 个网格时布尔不再进入选择阶段')
  const preselectedBooleanText = await dialogText('mesh-boolean')
  expect(
    preselectedBooleanText.indexOf(ids.meshB) >= 0 &&
      preselectedBooleanText.indexOf(ids.meshB) < preselectedBooleanText.indexOf(ids.meshA),
    '预选顺序保留为 a/b（第二组先选 → a）',
    preselectedBooleanText.slice(0, 220),
  )
  await cancelDialog('mesh-boolean')
  await selectNone()

  // 真正执行一次 union：一条 undo、输入保留。
  await selectMany([ids.meshA, ids.meshB])
  const booleanDepth = await historyDepth()
  const booleanCount = await objectCount()
  await clickCommand(page, 'cad3d.geo.mesh-boolean')
  await waitDialog('mesh-boolean')
  await submitDialog('mesh-boolean')
  await waitUntil(async () => (await objectCount()) === booleanCount + 1, '布尔结果写入文档')
  expect((await objectCount()) === booleanCount + 1, '布尔创建一个结果网格')
  expect((await historyDepth()) === booleanDepth + 1, '布尔结果 = 一条 undo', String(await historyDepth()))
  expect((await objectById(ids.meshA)) !== undefined, '布尔保留输入 A')
  expect((await objectById(ids.meshB)) !== undefined, '布尔保留输入 B')
  await undo()
  await waitUntil(async () => (await objectCount()) === booleanCount, '撤销布尔结果')
  expect((await objectCount()) === booleanCount, '撤销布尔后对象数回到夹具值')

  /* ───────── ⑤ 放样：有序截面 ───────── */
  await selectNone()
  const loftStarted = await startSession('cad3d.surface.loft', '放样进入选择阶段')
  expect(loftStarted.stepCount === 1 && loftStarted.min === 2, '放样选择要求 ≥2 条截面', JSON.stringify({ stepCount: loftStarted.stepCount, min: loftStarted.min }))
  await clickObject(ids.loftA)
  await clickObject(ids.loftB, 'Shift')
  current = await session()
  expect(
    current.ids.length === 2 && current.ids[0] === ids.loftA && current.ids[1] === ids.loftB,
    '放样点选顺序保留',
    JSON.stringify(current.ids),
  )
  await finishWithDockEnter()
  await waitDialog('surface-loft')
  const loftDialogText = await dialogText('surface-loft')
  expect(
    loftDialogText.indexOf(ids.loftA) >= 0 &&
      loftDialogText.indexOf(ids.loftA) < loftDialogText.indexOf(ids.loftB),
    '放样对话框按点选顺序显示截面',
    loftDialogText.slice(0, 220),
  )
  const loftDepth = await historyDepth()
  const loftCount = await objectCount()
  await submitDialog('surface-loft')
  await waitUntil(async () => (await objectCount()) === loftCount + 1, '放样面写入文档')
  const loftObject = (await objects()).at(-1)
  expect(loftObject?.kind === 'loft-surface', '放样生成 loft-surface', loftObject?.kind)
  expect(
    JSON.stringify(loftObject?.sections) === JSON.stringify([ids.loftA, ids.loftB]),
    '放样 sections 保持点选顺序',
    JSON.stringify(loftObject?.sections),
  )
  expect((await historyDepth()) === loftDepth + 1, '放样一条 undo')
  await undo()
  await waitUntil(async () => (await objectCount()) === loftCount, '撤销放样面')

  // 预选顺序：反向预选 B,A → 对话框与 sections 都保持 B,A。
  await selectMany([ids.loftB, ids.loftA])
  await clickCommand(page, 'cad3d.surface.loft')
  await waitDialog('surface-loft')
  expect((await session()).active === false, '预选 2 条截面时放样直接开对话框')
  const preselectedLoftText = await dialogText('surface-loft')
  expect(
    preselectedLoftText.indexOf(ids.loftB) >= 0 &&
      preselectedLoftText.indexOf(ids.loftB) < preselectedLoftText.indexOf(ids.loftA),
    '预选顺序在放样对话框里保留',
    preselectedLoftText.slice(0, 220),
  )
  const preselectedLoftDepth = await historyDepth()
  const preselectedLoftCount = await objectCount()
  await submitDialog('surface-loft')
  await waitUntil(async () => (await objectCount()) === preselectedLoftCount + 1, '预选放样写入文档')
  const preselectedLoft = (await objects()).at(-1)
  expect(
    JSON.stringify(preselectedLoft?.sections) === JSON.stringify([ids.loftB, ids.loftA]),
    '预选放样 sections 保持预选顺序',
    JSON.stringify(preselectedLoft?.sections),
  )
  expect((await historyDepth()) === preselectedLoftDepth + 1, '预选放样仍是一条 undo')
  await undo()
  await waitUntil(async () => (await objectCount()) === preselectedLoftCount, '撤销预选放样')
  await shot('p254-02-loft-ordered.png')

  /* ───────── ⑥ 拉伸/旋转：曲线 + 轴/方向 ───────── */
  await selectNone()
  const extrudeStarted = await startSession('cad3d.surface.extrude', '拉伸进入选择阶段')
  expect(extrudeStarted.max === 1, '拉伸选择恰 1 条轮廓', String(extrudeStarted.max))
  await clickObject(pointId)
  current = await session()
  expect(
    current.active === true && /不是闭合轮廓曲线/.test(String(current.error)),
    '拉伸选点被拒绝并留在选择阶段',
    JSON.stringify({ active: current.active, error: current.error }),
  )
  await clickObject(ids.profile)
  current = await session()
  expect(current.ids.length === 1 && current.ids[0] === ids.profile, '拉伸重选曲线加入候选')
  await finishWithDockEnter()
  await waitDialog('surface-extrude')
  const extrudeDepth = await historyDepth()
  const extrudeCount = await objectCount()
  await fillDialogParam('surface-extrude', 'distance', 2)
  await submitDialog('surface-extrude')
  await waitUntil(async () => (await objectCount()) === extrudeCount + 1, '拉伸面写入文档')
  const extrudeObject = (await objects()).at(-1)
  expect(extrudeObject?.kind === 'extrude-surface', '拉伸生成 extrude-surface', extrudeObject?.kind)
  expect(extrudeObject?.profile === ids.profile, '拉伸 profile = 选择阶段选中的轮廓', String(extrudeObject?.profile))
  expect((await historyDepth()) === extrudeDepth + 1, '拉伸一条 undo')
  await undo()
  await waitUntil(async () => (await objectCount()) === extrudeCount, '撤销拉伸面')

  // 旋转：预选曲线直接开对话框（轴/角度仍在对话框里给）。
  await selectMany([ids.revolve])
  await clickCommand(page, 'cad3d.surface.revolve')
  await waitDialog('surface-revolve')
  expect((await session()).active === false, '预选轮廓时旋转直接开对话框')
  await cancelDialog('surface-revolve')
  await selectNone()
  const revolveStarted = await startSession('cad3d.surface.revolve', '旋转进入选择阶段')
  expect(revolveStarted.stepCount === 1, '旋转是单组选择')
  await clickObject(ids.revolve)
  await finishWithDockEnter()
  await waitDialog('surface-revolve')
  expect(true, '旋转 Enter 后打开轴/角度对话框')

  // 扫掠：开放轨道 + 闭合轮廓（顺序保留）。
  await cancelDialog('surface-revolve')
  await selectNone()
  const sweepStarted = await startSession('cad3d.surface.sweep', '扫掠进入选择阶段')
  expect(sweepStarted.min === 2 && sweepStarted.max === 2, '扫掠恰 2 条曲线', JSON.stringify({ min: sweepStarted.min, max: sweepStarted.max }))
  await clickObject(ids.rail)
  await clickObject(ids.sweepProfile, 'Shift')
  current = await session()
  expect(
    current.ids.length === 2 && current.ids[0] === ids.rail && current.ids[1] === ids.sweepProfile,
    '扫掠点选顺序保留',
    JSON.stringify(current.ids),
  )
  await finishWithDockEnter()
  await waitDialog('surface-sweep')
  const sweepDepth = await historyDepth()
  const sweepCount = await objectCount()
  await submitDialog('surface-sweep')
  await waitUntil(async () => (await objectCount()) === sweepCount + 1, '扫掠面写入文档')
  const sweepObject = (await objects()).at(-1)
  expect(sweepObject?.kind === 'sweep-surface', '扫掠生成 sweep-surface', sweepObject?.kind)
  expect(sweepObject?.rail === ids.rail, '扫掠 rail = 开放轨道', String(sweepObject?.rail))
  expect(sweepObject?.profile === ids.sweepProfile, '扫掠 profile = 闭合轮廓', String(sweepObject?.profile))
  expect((await historyDepth()) === sweepDepth + 1, '扫掠一条 undo')
  await undo()
  await waitUntil(async () => (await objectCount()) === sweepCount, '撤销扫掠面')

  /* ───────── ⑦ 按曲线修剪：曲面 + 切割曲线两组 ───────── */
  await selectNone()
  // 曲面只有在内核 mesh 建好后才能被鼠标拾取：先等方法把曲面显示出来。
  await waitUntil(async () => {
    const records = await page.evaluate(() => window.__cad3dGeo.surfaceState())
    const record = (Array.isArray(records) ? records : []).find(
      (entry) => entry.objectId === ids.trimSurface,
    )
    return record !== undefined && record.hasMesh === true && record.error === null
  }, '修剪目标曲面内核网格就绪')
  const trimStarted = await startSession('cad3d.surface.trim-curve', '按曲线修剪进入选择阶段')
  expect(trimStarted.step === 1 && trimStarted.stepCount === 2, '按曲线修剪是两组计划', JSON.stringify({ step: trimStarted.step, stepCount: trimStarted.stepCount }))
  expect(/被修剪曲面/.test(trimStarted.prompt), '第一组提示“被修剪曲面”', trimStarted.prompt)
  await clickObject(ids.trimSurface)
  await finishWithDockEnter()
  current = await session()
  expect(current.step === 2 && current.ids.length === 0, '修剪第一组 Enter 推进到切割曲线组', JSON.stringify({ step: current.step, ids: current.ids }))
  expect(/闭合边界曲线/.test(current.prompt), '第二组提示“闭合边界曲线”', current.prompt)
  await clickObject(ids.cutter)
  await finishWithDockEnter()
  await waitDialog('surface-trim-curve')
  expect((await session()).active === false, '修剪两组 Enter 后打开原有对话框')
  const trimDialogText = await dialogText('surface-trim-curve')
  expect(trimDialogText.includes(ids.cutter), '修剪对话框显示第二组切割曲线', trimDialogText.slice(0, 240))
  const trimDepth = await historyDepth()
  const trimCount = await objectCount()
  await submitDialog('surface-trim-curve')
  await waitUntil(
    async () => (await objects()).some((object) => object.kind === 'trimmed-surface'),
    'trimmed-surface 写入文档',
  )
  const trimmed = (await objects()).find((object) => object.kind === 'trimmed-surface')
  expect(trimmed?.source === ids.trimSurface, '修剪历史保留 source 曲面')
  expect(Array.isArray(trimmed?.cutters) && trimmed.cutters[0] === ids.cutter, '修剪历史保留切割曲线')
  expect(trimmed?.keep === 'inside', '修剪保留侧 inside 写入文档')
  expect((await historyDepth()) === trimDepth + 1, '按曲线修剪一条 undo')
  await undo()
  await waitUntil(async () => (await objectCount()) === trimCount, '撤销按曲线修剪')

  // 预选逆序：切割曲线在前、曲面在后也能直接开对话框。
  await selectMany([ids.cutter, ids.trimSurface])
  await clickCommand(page, 'cad3d.surface.trim-curve')
  await waitDialog('surface-trim-curve')
  expect((await session()).active === false, '预选曲面+切割曲线时修剪直接开对话框（组按类型拆分）')
  await cancelDialog('surface-trim-curve')

  // Esc 回退：第二组回退第一组，再 Esc 取消。
  await selectNone()
  await startSession('cad3d.surface.trim-curve', '修剪 Esc 回退')
  await clickObject(ids.trimSurface)
  await finishWithDockEnter()
  expect((await session()).step === 2, '修剪回退用例处于第二组')
  await pressEscape()
  current = await session()
  expect(current.step === 1 && current.ids[0] === ids.trimSurface, 'Esc 回到第一组并保留曲面候选', JSON.stringify({ step: current.step, ids: current.ids }))
  await pressEscape()
  expect((await session()).active === false, '再 Esc 取消修剪选择')
  expect((await selectionIds()).length === 0, '取消后恢复进入前的空选择')
  await shot('p254-03-trim-groups.png')

  /* ───────── ⑧ 连接曲面：多曲面 ───────── */
  await selectNone()
  const joinStarted = await startSession('cad3d.surface.join', '连接曲面进入选择阶段')
  expect(joinStarted.stepCount === 1 && joinStarted.min === 2, '连接选择要求 ≥2 个曲面', JSON.stringify({ stepCount: joinStarted.stepCount, min: joinStarted.min }))
  await clickObject(ids.joinSurfaceA)
  await clickObject(ids.joinSurfaceB, 'Shift')
  current = await session()
  expect(current.ids.length === 2, '连接选择阶段选中 2 个曲面', JSON.stringify(current.ids))
  await finishWithDockEnter()
  await waitDialog('surface-join')
  const joinDepth = await historyDepth()
  const joinCount = await objectCount()
  await submitDialog('surface-join')
  await waitUntil(
    async () => (await objects()).some((object) => object.kind === 'joined-surface'),
    'joined-surface 写入文档',
  )
  const joined = (await objects()).find((object) => object.kind === 'joined-surface')
  expect(
    Array.isArray(joined?.sources) &&
      joined.sources.includes(ids.joinSurfaceA) &&
      joined.sources.includes(ids.joinSurfaceB),
    'Join 通过 sources 保留两个来源曲面',
    JSON.stringify(joined?.sources),
  )
  expect((await historyDepth()) === joinDepth + 1, '连接曲面一条 undo')
  await undo()
  await waitUntil(async () => (await objectCount()) === joinCount, '撤销连接曲面')

  /* ───────── ⑨ 子对象选择只读保留 ───────── */
  await selectMany([ids.meshA])
  await page.evaluate((objectId) => {
    window.__cad3dGeo.setMeshSubSelections([
      { objectId, kind: 'mesh-edge', edgeIndex: 0, vertexA: 0, vertexB: 1 },
    ])
    window.__cad3dGeo.setSubObjectMode(true)
  }, ids.meshA)
  await wait(200)
  expect((await subObject()).selections.length === 1, '夹具：网格边子选择 1 条（拥有网格同时选中）')
  const edgeSnapshot = await meshEditSelection()
  expect(Array.isArray(edgeSnapshot.edges) && edgeSnapshot.edges.length === 1, '子选择可整理成编辑输入（边）', JSON.stringify(edgeSnapshot.edges))

  // 预选只有第一组网格 → 从第二组开始；推进/执行会改写对象选择，子选择不能被清掉。
  const subobjectStarted = await startSession('cad3d.geo.mesh-boolean', '子对象保留：布尔第二组')
  expect(subobjectStarted.step === 2, '有第一组预选时布尔从第二组开始', String(subobjectStarted.step))
  expect(subobjectStarted.subobjectCount === 1, '命令选择阶段读到 1 条子对象选择', String(subobjectStarted.subobjectCount))
  await clickObject(ids.meshB)
  await finishWithDockEnter()
  await waitDialog('mesh-boolean')
  expect((await session()).active === false, '子对象保留用例退出选择阶段')
  expect((await subObject()).selections.length === 1, '选第二组并完成选择后子对象选择仍保留')
  const edgeAfter = await meshEditSelection()
  expect(Array.isArray(edgeAfter.edges) && edgeAfter.edges.length === 1, '子对象仍可作为命令输入（边）')
  await cancelDialog('mesh-boolean')

  // Esc 取消路径同样保留子选择：恢复进入前选择时拥有网格仍在。
  await selectMany([ids.meshA])
  await startSession('cad3d.geo.mesh-boolean', '子对象保留：Esc 取消路径')
  await pressEscape()
  await pressEscape()
  expect((await session()).active === false, '子对象保留 Esc 用例退出选择阶段')
  expect((await subObject()).selections.length === 1, 'Esc 取消后子对象选择仍保留')
  await page.evaluate(() => {
    window.__cad3dGeo.clearSubSelection()
    window.__cad3dGeo.setSubObjectMode(false)
  })
  await wait(200)

  /* ───────── ⑩ 收尾口径 ───────── */
  await shot('p254-04-final.png')
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
  expect((await objectCount()) === FIXTURE_COUNT, `整轮验收文档对象数回到夹具值 ${FIXTURE_COUNT}`, String(await objectCount()))
  expect((await historyDepth()) === fixtureHistoryDepth, '整轮验收历史深度回到夹具值', `${await historyDepth()} vs ${fixtureHistoryDepth}`)

  const failed = checks.filter((check) => check.pass !== true)
  note('')
  note(`断言：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    fatal = `${failed.length} 条断言失败`
  }
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
  try {
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p254-fatal.png') })
  } catch {
    // 截图失败不覆盖原始错误。
  }
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 浏览器已退出。
  }
  try {
    if (server !== null) {
      server.child.kill('SIGTERM')
      await wait(500)
      if (server.child.exitCode === null) server.child.kill('SIGKILL')
    }
  } catch {
    // 服务已退出。
  }
  const passed = checks.filter((check) => check.pass === true).length
  const failed = checks.length - passed
  note('')
  note('# P254 验收日志（命令选择双模式 C2）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
