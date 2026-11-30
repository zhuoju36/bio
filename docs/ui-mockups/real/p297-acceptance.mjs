/**
 * P297 真机验收：**剩余网格命令改成 Rhino 式命令行逐步提示**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p297-acceptance.mjs
 *
 * 自起演示服务（端口 5315，隔离 /tmp/p297-arch-*，BIO_PROFILE=arch-scheme，
 * 真实 quadremesh wasm 由 BIO_QUADREMESH_WASM / /tmp/p260-quad-wasm 提供）：
 *  ① 网格布尔：两组选择 → union/difference/intersection → KeepInput → 预览 →
 *     Apply（一条 undo；KeepInput=No 时结果替换两个输入）；
 *  ② 减面：Percent=5–95 → 预览三角数 → Apply；非法百分比原地报错零写入；
 *  ③ 重网格：TargetEdgeLength 默认平均边长 → 预览 → Apply；
 *  ④ 四边重网格：命令行目标边长 + 目标面数提示 → 质量报告 → Apply（quad 元数据）；
 *  ⑤ 网格导入/导出：命令行的格式选项 + 文件选择/下载名；导入/导出各零/一条 undo；
 *  ⑥ 修复：Weld / RemoveDegenerate / UnifyNormals 三个真实开关 → 预览 → Apply；
 *  ⑦ 焊接/拆分/补洞：角度、按边/按角、最大边数选项；
 *  ⑧ 统一交互：Enter 默认、Backspace 回退、Esc 零写入、非法输入原地报错、
 *     改选后重新复核预览、一条 undo、失败零写入；
 *  ⑨ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p297-01…08。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P297_PORT ?? 5315)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p297-arch-data'
const WORKSPACE_DIR = '/tmp/p297-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p297-verify-log.txt')
const IMPORT_FILE = '/tmp/p297-import.obj'
const DEFAULT_WASM_DIR = '/tmp/p260-quad-wasm'

function resolveWasmDir() {
  const candidates = []
  const configured = process.env.BIO_QUADREMESH_WASM
  if (typeof configured === 'string' && configured !== '') {
    candidates.push(configured.endsWith('.js') ? dirname(configured) : configured)
  }
  candidates.push(DEFAULT_WASM_DIR)
  for (const dir of candidates) {
    if (
      existsSync(join(dir, 'autoremesher.js')) &&
      existsSync(join(dir, 'autoremesher.wasm'))
    ) {
      return dir
    }
  }
  return null
}

const WASM_DIR = resolveWasmDir()
const WASM_AVAILABLE = WASM_DIR !== null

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
const skip = (label, detail = '') => {
  checks.push({ label, pass: null, detail })
  note(`SKIP ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 90000, intervalMs = 120) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      // 单次探测最多 12 s：服务端若中途退出，page.evaluate 的 fetch 可能永远不
      // resolve，没有这层 race 会把整个验收挂死而不是报出可诊断的超时。
      const value = await Promise.race([
        run(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('probe timeout')), 12000),
        ),
      ])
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
  const env = {
    ...process.env,
    PORT: String(PORT),
    BIO_PROFILE: 'arch-scheme',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
  }
  if (WASM_DIR !== null) env.BIO_QUADREMESH_WASM = WASM_DIR
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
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
    await wait(300)
  }
  return null
}

/** 网格 → 文档 base64 字段（小端 Float32/Uint32，与 bio-geo 契约一致）。 */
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

/** 单位立方体：[0,1]³，8 顶点 / 12 三角（外向）。 */
const CUBE_POSITIONS = [
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
  0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
]
const CUBE_INDICES = [
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  3, 7, 6, 3, 6, 2,
  0, 4, 7, 0, 7, 3,
  1, 2, 6, 1, 6, 5,
]

function offsetPositions(positions, offset) {
  return positions.map((value, index) => value + offset[index % 3])
}

function cube(offset) {
  return { positions: offsetPositions(CUBE_POSITIONS, offset), indices: [...CUBE_INDICES] }
}

/** 开口盒：去掉顶面（4 条边界边、1 个洞），[0,1]³。 */
function openBox(offset) {
  return {
    positions: offsetPositions(CUBE_POSITIONS, offset),
    indices: CUBE_INDICES.filter((_, index) => index < 6 || index >= 12),
  }
}

/** 按三角展开的立方体：36 顶点 / 12 三角（焊接/修复夹具）。 */
function unweldedCube(offset) {
  const positions = []
  const indices = []
  for (let triangle = 0; triangle < CUBE_INDICES.length; triangle += 3) {
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = CUBE_INDICES[triangle + corner]
      positions.push(
        CUBE_POSITIONS[vertex * 3] + offset[0],
        CUBE_POSITIONS[vertex * 3 + 1] + offset[1],
        CUBE_POSITIONS[vertex * 3 + 2] + offset[2],
      )
      indices.push(indices.length)
    }
  }
  return { positions, indices }
}

/** UV 球（12 环 × 16 段 ≈ 352 三角；减面/重网格夹具）。 */
function uvSphere(center, radius = 1, rings = 12, segments = 16) {
  const positions = [center[0], center[1], center[2] + radius]
  positions.push(center[0], center[1], center[2] - radius)
  for (let ring = 1; ring < rings; ring += 1) {
    const phi = (Math.PI * ring) / rings
    for (let segment = 0; segment < segments; segment += 1) {
      const theta = (Math.PI * 2 * segment) / segments
      positions.push(
        center[0] + radius * Math.sin(phi) * Math.cos(theta),
        center[1] + radius * Math.sin(phi) * Math.sin(theta),
        center[2] + radius * Math.cos(phi),
      )
    }
  }
  const indices = []
  const rowStart = (ring) => 2 + (ring - 1) * segments
  for (let segment = 0; segment < segments; segment += 1) {
    indices.push(0, rowStart(1) + segment, rowStart(1) + ((segment + 1) % segments))
  }
  for (let ring = 1; ring < rings - 1; ring += 1) {
    for (let segment = 0; segment < segments; segment += 1) {
      const a = rowStart(ring) + segment
      const b = rowStart(ring) + ((segment + 1) % segments)
      const c = rowStart(ring + 1) + ((segment + 1) % segments)
      const d = rowStart(ring + 1) + segment
      indices.push(a, b, c, a, c, d)
    }
  }
  // 底部极点用共享顶点 1（不是“最后一环的起点”），否则球体不闭合、内核拒绝减面。
  const bottom = 1
  const lastRing = rowStart(rings - 1)
  for (let segment = 0; segment < segments; segment += 1) {
    indices.push(bottom, lastRing + ((segment + 1) % segments), lastRing + segment)
  }
  return { positions, indices }
}

let browser = null
let page = null
let server = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  writeFileSync(
    IMPORT_FILE,
    [
      'v 0 0 0',
      'v 1 0 0',
      'v 0 1 0',
      'v 0 0 1',
      'f 1 3 2',
      'f 1 2 4',
      'f 1 4 3',
      'f 2 3 4',
      '',
    ].join('\n'),
  )
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  expect(WASM_AVAILABLE, 'quadremesh wasm 可用（/tmp/p260-quad-wasm 或 BIO_QUADREMESH_WASM）', String(WASM_DIR))
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪（arch-scheme）', BASE)

  /* ───────── ① API 造夹具 ───────── */
  const fixtures = [
    ['ms-cube-a', cube([0, 0, 0]), '立方体 a（布尔/减面/导出用）'],
    ['ms-cube-b', cube([0.5, 0, 0]), '立方体 b（与 a 重叠 0.5 m）'],
    ['ms-sphere', uvSphere([8, 0, 0]), 'UV 球（减面/重网格用）'],
    ['ms-unweld', unweldedCube([4, 0, 0]), '按三角展开的立方体（焊接/修复用）'],
    ['ms-open', openBox([4, 4, 0]), '开口盒（补洞用）'],
    ['ms-quad', cube([8, 0, 0]), '立方体（四边重网格用）'],
  ]
  const ids = {}
  for (const [label, mesh, description] of fixtures) {
    const created = await postJson('/api/geo/objects', {
      kind: 'mesh',
      ...encodeMesh(mesh.positions, mesh.indices),
    })
    const object = created.json?.document?.objects?.at(-1)
    const ok = created.status === 200 && created.json?.ok === true && typeof object?.id === 'string'
    expect(ok, `API 创建 ${label}（${description}）`, created.text.slice(0, 140))
    if (ok) ids[label] = object.id
  }
  expect(
    Object.keys(ids).length === fixtures.length,
    '六个网格夹具全部创建',
    JSON.stringify(ids),
  )

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 950 },
    acceptDownloads: true,
  })
  page = await context.newPage()
  page.setDefaultTimeout(20000)
  const pageErrors = []
  const consoleErrors = []
  const nativeDialogs = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url })
    }
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.message())
    await dialog.dismiss()
  })
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state())).loaded === true,
    '几何文档加载',
  )
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state())).document.objects.length === 6,
    '文档同步 6 个夹具',
  )
  expect(true, '页面加载并同步 6 个网格夹具')
  expect(pageErrors.length === 0, '页面加载阶段 0 pageerror', pageErrors.join(' | '))

  /* ───────── 调试/驱动辅助 ───────── */
  const state = () => page.evaluate(() => window.__cad3dGeo.state())
  const prompt = () => page.evaluate(() => window.__cad3dGeo.meshPrompt())
  const meshEditState = () => page.evaluate(() => window.__cad3dGeo.meshEditState())
  const meshInfo = (id) =>
    page.evaluate((objectId) => window.__cad3dGeo.meshInfo(objectId), id)
  const lastExport = () => page.evaluate(() => window.__cad3dGeo.meshExport())
  const historyDepth = async () => (await state()).history.depth
  const objectIds = async () =>
    (await state()).document.objects.map((object) => object.id)
  const objectCount = async () => (await objectIds()).length
  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const commandSession = () => page.evaluate(() => window.__cad3dGeo.commandSession())
  const dockPrompt = async () => {
    const snapshot = await page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
    return typeof snapshot?.text === 'string' ? snapshot.text : ''
  }
  const promptChips = () => page.locator('[data-role="command-prompt-chip"]').allInnerTexts()
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const screenshot = async (name) => {
    await clearToasts()
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const activateCommandDock = async () => {
    if ((await commandInput().isVisible()) === true) return true
    const button = page.locator('.bio-dock-tab[data-dock-tab="command"]')
    if ((await button.count()) === 0) return false
    await button.first().click()
    await wait(200)
    return (await commandInput().isVisible()) === true
  }
  const meshTab = page.locator('.bio-shell-ribbon-tab').filter({ hasText: '网格' })
  const openMeshTab = async () => {
    await meshTab.first().click()
    await wait(180)
  }
  const ribbonButton = (commandId) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
  const clickCommand = async (commandId) => {
    await openMeshTab()
    await ribbonButton(commandId).first().click()
    await wait(250)
  }
  const clickRibbonVisible = async (commandId) => {
    await openMeshTab()
    const button = ribbonButton(commandId).first()
    const visible = (await button.count()) > 0 && (await button.isVisible())
    if (visible) await button.click()
    return visible
  }
  const fillAndEnter = async (text) => {
    await activateCommandDock()
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(320)
  }
  const enterKey = async () => {
    await activateCommandDock()
    await commandInput().click()
    await commandInput().press('Enter')
    await wait(320)
  }
  const escapeKey = async () => {
    await activateCommandDock()
    await commandInput().click()
    await page.keyboard.press('Escape')
    await wait(320)
  }
  const clickChip = async (text) => {
    await activateCommandDock()
    const chip = page
      .locator('[data-role="command-prompt-chip"]')
      .filter({ hasText: text })
      .first()
    await chip.click()
    await wait(350)
  }
  const selectMany = async (list) => {
    await page.evaluate((selected) => window.__cad3dGeo.selectMany(selected), list)
    await wait(220)
  }
  const undo = async () => {
    await page.evaluate(() => window.__cad3dGeo.session.undo())
    await wait(500)
  }
  const waitActive = (kind) =>
    waitUntil(async () => {
      const snapshot = await prompt()
      return snapshot?.active === true && snapshot.kind === kind ? snapshot : null
    }, `网格提示会话：${kind}`)
  const waitPending = (kind) =>
    waitUntil(async () => {
      const snapshot = await prompt()
      const edit = await meshEditState()
      return snapshot?.active === true &&
        snapshot.kind === kind &&
        snapshot.pending === true &&
        edit?.preview?.visible === true
        ? { snapshot, edit }
        : null
    }, `${kind} 预览就绪并进视口`)
  const waitInactive = () =>
    waitUntil(async () => (await prompt())?.active !== true, '网格提示会话结束')
  const waitDepth = async (depth) =>
    waitUntil(async () => (await historyDepth()) === depth, `undo 深度回到 ${depth}`)

  await openMeshTab()
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(300)
  expect(await activateCommandDock(), '底部 dock 切到「命令」标签（提示行/输入框可见）')

  const initialDepth = await historyDepth()
  const initialCount = await objectCount()
  expect(initialCount === 6, '初始文档 6 个网格对象', String(initialCount))

  /* ───────── ② 布尔：三操作 + KeepInput ───────── */
  await selectMany([ids['ms-cube-a'], ids['ms-cube-b']])
  expect(
    await clickRibbonVisible('cad3d.geo.mesh-boolean'),
    '网格布尔命令在功能区可见可点',
  )
  const booleanPrompt = await waitActive('boolean')
  expect(booleanPrompt.step === 'op', '布尔命令启动在「布尔运算」步骤', String(booleanPrompt.step))
  expect(booleanPrompt.stepCount === 2, '布尔命令共 2 个参数步骤', String(booleanPrompt.stepCount))
  expect(booleanPrompt.values.op === 'union', '布尔默认 union（Enter 默认）', booleanPrompt.values.op)
  expect(booleanPrompt.values.keepInput === true, '布尔默认 KeepInput=Yes', String(booleanPrompt.values.keepInput))
  expect(/网格布尔/.test(await dockPrompt()), 'dock 提示行显示布尔步骤', (await dockPrompt()).slice(0, 160))
  const unionPending = await waitPending('boolean')
  expect(
    unionPending.snapshot.preview.summary.includes('三角 12 + 12 → 28'),
    '布尔预览给出三角数与水密结果',
    unionPending.snapshot.preview.summary,
  )
  expect(
    unionPending.edit.preview.visible === true && unionPending.edit.preview.op === 'boolean',
    '布尔预览进视口（半透明结果）',
    JSON.stringify(unionPending.edit.preview),
  )
  expect((await historyDepth()) === initialDepth, '布尔预览不写文档（undo 深度不变）', String(await historyDepth()))
  await screenshot('p297-01-boolean-preview.png')

  await enterKey() // op -> keepInput
  expect((await prompt()).step === 'keepInput', 'Enter 接受 union 并前进到 KeepInput 步骤', String((await prompt()).step))
  await enterKey() // keepInput -> confirm
  expect((await prompt()).stage === 'confirm', 'Enter 接受 KeepInput 并到确认态', String((await prompt()).stage))
  await enterKey() // apply
  await waitInactive()
  const unionCount = await objectCount()
  const unionResultId = (await objectIds()).find(
    (id) => !Object.values(ids).includes(id),
  )
  expect((await historyDepth()) === initialDepth + 1, '布尔应用只产生一条 undo', String((await historyDepth()) - initialDepth))
  expect(unionCount === initialCount + 1, 'KeepInput=Yes：输入保留、结果新建（对象数 +1）', `${initialCount} → ${unionCount}`)
  const unionInfo = unionResultId === undefined ? null : await meshInfo(unionResultId)
  expect(
    unionInfo !== null && Math.abs((unionInfo.volume ?? 0) - 1.5) < 0.05,
    '并集结果体积 ≈1.5 m³',
    JSON.stringify(unionInfo?.volume),
  )
  await screenshot('p297-02-boolean-applied.png')
  await undo()
  await waitDepth(initialDepth)
  expect((await objectCount()) === initialCount, 'undo 一次恢复布尔结果与输入计数', String(await objectCount()))

  // difference + KeepInput=No：a = 第一组、b = 第二组
  await selectMany([ids['ms-cube-a'], ids['ms-cube-b']])
  await clickCommand('cad3d.geo.mesh-boolean')
  await waitActive('boolean')
  await clickChip('差集 difference')
  expect((await prompt()).step === 'keepInput', '点「差集」chip 前进到 KeepInput', String((await prompt()).step))
  await clickChip('删除输入 No')
  await waitPending('boolean')
  expect((await prompt()).values.keepInput === false, 'KeepInput 可切到 No', String((await prompt()).values.keepInput))
  expect(/应用时删除两个输入/.test(await dockPrompt()), '提示行说明应用时删除两个输入', (await dockPrompt()).slice(0, 200))
  await enterKey() // apply
  await waitInactive()
  const differenceCount = await objectCount()
  const differenceId = (await objectIds()).find((id) => !Object.values(ids).includes(id))
  const differenceInfo = differenceId === undefined ? null : await meshInfo(differenceId)
  expect((await historyDepth()) === initialDepth + 1, '布尔差集应用一条 undo', String((await historyDepth()) - initialDepth))
  expect(
    differenceCount === initialCount - 1,
    'KeepInput=No：结果替换两个输入（对象数 −1）',
    `${initialCount} → ${differenceCount}`,
  )
  expect(
    differenceInfo !== null &&
      Math.abs((differenceInfo.bounds?.max?.[0] ?? 0) - 0.5) < 0.02 &&
      Math.abs((differenceInfo.volume ?? 0) - 0.5) < 0.05,
    'a − b 顺序正确：结果 x 最大 0.5、体积 ≈0.5 m³',
    JSON.stringify({ bounds: differenceInfo?.bounds, volume: differenceInfo?.volume }),
  )
  await undo()
  await waitDepth(initialDepth)
  expect((await objectCount()) === initialCount, 'undo 恢复被 KeepInput=No 删掉的两个输入', String(await objectCount()))

  // intersection
  await selectMany([ids['ms-cube-a'], ids['ms-cube-b']])
  await clickCommand('cad3d.geo.mesh-boolean')
  await waitActive('boolean')
  await clickChip('交集 intersection')
  await clickChip('保留输入 Yes')
  await waitPending('boolean')
  await enterKey()
  await waitInactive()
  const intersectionId = (await objectIds()).find((id) => !Object.values(ids).includes(id))
  const intersectionInfo = intersectionId === undefined ? null : await meshInfo(intersectionId)
  expect(
    intersectionInfo !== null &&
      Math.abs((intersectionInfo.bounds?.min?.[0] ?? 0) - 0.5) < 0.02 &&
      Math.abs((intersectionInfo.volume ?? 0) - 0.5) < 0.05,
    '交集结果体积 ≈0.5 m³、x 从 0.5 起',
    JSON.stringify({ bounds: intersectionInfo?.bounds, volume: intersectionInfo?.volume }),
  )
  await undo()
  await waitDepth(initialDepth)

  // 非法输入 + 选择校验 + Esc 零写入
  await selectMany([ids['ms-cube-a'], ids['ms-cube-b']])
  await clickCommand('cad3d.geo.mesh-boolean')
  await waitActive('boolean')
  const depthBeforeInvalid = await historyDepth()
  const invalid = await fillAndEnter('xor')
  const invalidState = await prompt()
  expect(
    invalidState.error !== '' && /union \/ difference \/ intersection/.test(invalidState.error),
    '非法布尔运算原地报错、会话不关',
    invalidState.error,
  )
  expect((await historyDepth()) === depthBeforeInvalid && invalidState.active === true, '非法输入零写入', String(await historyDepth()))
  await escapeKey()
  await waitInactive()
  expect(
    (await prompt()).active !== true &&
      (await meshEditState()).pending === null &&
      (await historyDepth()) === depthBeforeInvalid,
    'Esc 取消布尔：清掉预览/提示，零写入',
  )

  // 改选后重新复核：1 个网格 → 选择不可用；补齐 2 个 → 恢复预览
  await selectMany([ids['ms-cube-a']])
  const rejected = await page.evaluate(() => window.__cad3dGeo.meshPromptStart('boolean'))
  expect(rejected?.ok === true && rejected.message !== undefined, '启动布尔时选择不足给原地原因（不 toast 打回）', rejected?.message ?? '')
  let selectionErrorState = await prompt()
  expect(
    selectionErrorState.stage === 'selection-error' && /恰好 2 个网格/.test(selectionErrorState.selectionError),
    '选择不足进入「选择不可用」态',
    selectionErrorState.selectionError,
  )
  await selectMany([ids['ms-cube-a'], ids['ms-cube-b']])
  await waitUntil(async () => (await prompt()).stage === 'prompt', '改选后重新复核恢复提示')
  expect((await prompt()).selectionError === '', '改选为 2 个网格后会话恢复（预览按新选择刷新）')
  await escapeKey()
  await waitInactive()

  /* ───────── ③ 减面 ───────── */
  const sphereBefore = await meshInfo(ids['ms-sphere'])
  await selectMany([ids['ms-sphere']])
  expect(await clickRibbonVisible('cad3d.geo.mesh-simplify'), '减面命令在功能区可见可点')
  const simplifyPrompt = await waitActive('simplify')
  expect(simplifyPrompt.step === 'percent', '减面启动在百分比步骤', String(simplifyPrompt.step))
  expect(simplifyPrompt.values.percent === 50, '减面默认 50%', String(simplifyPrompt.values.percent))
  await fillAndEnter('4')
  expect(
    (await prompt()).error !== '' && /5–95/.test((await prompt()).error),
    '减面 4% 原地报错（范围 5–95）',
    (await prompt()).error,
  )
  await fillAndEnter('30')
  const simplifyPending = await waitPending('simplify')
  expect(
    simplifyPending.snapshot.preview.summary.includes('三角') &&
      simplifyPending.snapshot.preview.summary.includes('目标'),
    '减面预览给出目标/实际三角数',
    simplifyPending.snapshot.preview.summary,
  )
  expect((await historyDepth()) === initialDepth, '减面预览不写文档', String(await historyDepth()))
  await screenshot('p297-03-simplify-preview.png')
  await enterKey()
  await waitInactive()
  const simplified = await meshInfo(ids['ms-sphere'])
  expect((await historyDepth()) === initialDepth + 1, '减面应用一条 undo', String((await historyDepth()) - initialDepth))
  expect(
    (simplified?.triangleCount ?? 0) < (sphereBefore?.triangleCount ?? 0) * 0.5,
    '减面后三角数 < 原 50%',
    `${sphereBefore?.triangleCount} → ${simplified?.triangleCount}`,
  )
  await undo()
  await waitDepth(initialDepth)
  expect(
    (await meshInfo(ids['ms-sphere']))?.triangleCount === sphereBefore?.triangleCount,
    'undo 恢复减面前三角数',
    String((await meshInfo(ids['ms-sphere']))?.triangleCount),
  )

  // Esc 取消减面：零写入
  await selectMany([ids['ms-sphere']])
  await clickCommand('cad3d.geo.mesh-simplify')
  await waitActive('simplify')
  await waitPending('simplify')
  await escapeKey()
  await waitInactive()
  expect(
    (await meshEditState()).pending === null &&
      (await historyDepth()) === initialDepth &&
      (await prompt()).active !== true,
    'Esc 取消减面：清预览、零写入',
  )

  /* ───────── ④ 重网格 ───────── */
  await selectMany([ids['ms-sphere']])
  expect(await clickRibbonVisible('cad3d.geo.mesh-remesh'), '重网格命令在功能区可见可点')
  const remeshPrompt = await waitActive('remesh')
  expect(remeshPrompt.step === 'targetEdgeLength', '重网格启动在目标边长步骤', String(remeshPrompt.step))
  expect(
    Number.isFinite(remeshPrompt.values.targetEdgeLength) && remeshPrompt.values.targetEdgeLength > 0,
    '重网格默认目标边长 = 当前平均边长',
    String(remeshPrompt.values.targetEdgeLength),
  )
  await waitPending('remesh')
  expect((await historyDepth()) === initialDepth, '重网格预览不写文档')
  const remeshBefore = (await meshInfo(ids['ms-sphere']))?.triangleCount
  await enterKey() // 接受默认 -> confirm
  await enterKey() // apply
  await waitInactive()
  const remeshed = await meshInfo(ids['ms-sphere'])
  expect((await historyDepth()) === initialDepth + 1, '重网格应用一条 undo', String((await historyDepth()) - initialDepth))
  expect(
    (remeshed?.triangleCount ?? 0) !== remeshBefore,
    '重网格后三角数变化（真实重算）',
    `${remeshBefore} → ${remeshed?.triangleCount}`,
  )
  await undo()
  await waitDepth(initialDepth)
  expect((await meshInfo(ids['ms-sphere']))?.triangleCount === remeshBefore, 'undo 恢复重网格前几何')

  /* ───────── ⑤ 四边重网格 ───────── */
  await selectMany([ids['ms-quad']])
  expect(await clickRibbonVisible('cad3d.geo.mesh-quadremesh'), '四边重网格命令在功能区可见可点')
  const quadPrompt = await waitActive('quadremesh')
  expect(quadPrompt.step === 'targetEdgeLength', '四边重网格启动在目标边长步骤')
  expect(
    Number.isFinite(quadPrompt.values.targetEdgeLength) && quadPrompt.values.targetEdgeLength > 0,
    '四边重网格默认目标边长 > 0',
    String(quadPrompt.values.targetEdgeLength),
  )
  await fillAndEnter('0.1')
  expect((await prompt()).step === 'targetQuadCount', '目标边长输入后到目标面数提示步骤', String((await prompt()).step))
  await fillAndEnter('600')
  const quadPending = await waitPending('quadremesh')
  expect(
    /四边覆盖率/.test(quadPending.snapshot.preview.summary) &&
      /面 \d+/.test(quadPending.snapshot.preview.summary),
    '四边重网格预览给质量报告（面数/覆盖率）',
    quadPending.snapshot.preview.summary,
  )
  expect((await historyDepth()) === initialDepth, '四边重网格预览不写文档')
  expect(
    quadPending.edit.preview.visible === true && quadPending.edit.preview.op === 'quadremesh',
    '四边重网格预览进视口',
  )
  await screenshot('p297-04-quadremesh-preview.png')
  await enterKey()
  await waitInactive()
  const quadApplied = await meshInfo(ids['ms-quad'])
  expect((await historyDepth()) === initialDepth + 1, '四边重网格应用一条 undo', String((await historyDepth()) - initialDepth))
  expect(
    quadApplied?.quad !== null && quadApplied?.quad?.faceCount > 0 && quadApplied?.quad?.quadCount > 0,
    '应用后文档保留 quad 拓扑元数据',
    JSON.stringify(quadApplied?.quad && { faceCount: quadApplied.quad.faceCount, quadCount: quadApplied.quad.quadCount }),
  )
  await undo()
  await waitDepth(initialDepth)
  expect((await meshInfo(ids['ms-quad']))?.quad == null, 'undo 移除 quad 元数据', String((await meshInfo(ids['ms-quad']))?.quad))

  /* ───────── ⑥ 导入 / 导出 ───────── */
  const importCountBefore = await objectCount()
  const importDepthBefore = await historyDepth()
  await page
    .locator('input[data-role="cad3d-mesh-file"]')
    .setInputFiles(IMPORT_FILE)
  expect(await clickRibbonVisible('cad3d.geo.mesh-import'), '导入网格命令在功能区可见可点')
  const importPrompt = await waitActive('import')
  expect(importPrompt.step === 'format', '导入启动在格式步骤', String(importPrompt.step))
  await enterKey() // auto -> file
  expect((await prompt()).step === 'file', '格式确认后到文件选择步骤', String((await prompt()).step))
  await enterKey()
  await waitInactive()
  expect(
    (await objectCount()) === importCountBefore + 1,
    '导入创建 1 个网格对象',
    `${importCountBefore} → ${await objectCount()}`,
  )
  expect((await historyDepth()) === importDepthBefore + 1, '导入只产生一条 undo', String((await historyDepth()) - importDepthBefore))
  const importedId = (await state()).selectedId
  expect(typeof importedId === 'string' && importedId.startsWith('ms-'), '导入后选中新网格', String(importedId))
  await screenshot('p297-05-import.png')
  await undo()
  await waitDepth(importDepthBefore)
  expect((await objectCount()) === importCountBefore, 'undo 移除导入网格')

  // 导入格式与扩展名不符：原地报错、零写入
  await page.locator('input[data-role="cad3d-mesh-file"]').setInputFiles(IMPORT_FILE)
  await clickCommand('cad3d.geo.mesh-import')
  await waitActive('import')
  await fillAndEnter('format') // 只输入 format 不是选项语法，会原地报错
  await escapeKey()
  await waitInactive()
  await page.locator('input[data-role="cad3d-mesh-file"]').setInputFiles(IMPORT_FILE)
  await clickCommand('cad3d.geo.mesh-import')
  await waitActive('import')
  await fillAndEnter('stl') // 格式步骤填 stl
  await enterKey() // 打开文件选择：.obj 与 stl 不符
  await waitUntil(async () => (await prompt()).error !== '', '导入格式不符原地报错')
  expect(
    /不是 STL 格式/.test((await prompt()).error) && (await objectCount()) === importCountBefore,
    '导入格式与扩展名不符：原地报错、零写入',
    (await prompt()).error,
  )
  await escapeKey()
  await waitInactive()

  const exportDepthBefore = await historyDepth()
  await selectMany([ids['ms-cube-a']])
  expect(await clickRibbonVisible('cad3d.geo.mesh-export'), '导出网格命令在功能区可见可点')
  const exportPrompt = await waitActive('export')
  expect(exportPrompt.step === 'format', '导出启动在格式步骤')
  await enterKey() // obj -> downloadName
  expect((await prompt()).step === 'downloadName', '导出格式确认后到文件名步骤', String((await prompt()).step))
  await fillAndEnter('wall.obj')
  await enterKey() // 导出
  await waitInactive()
  const exported = await lastExport()
  expect(
    exported !== null && exported.filename === 'wall.obj' && exported.format === 'obj',
    '导出用命令行指定文件名（wall.obj）',
    JSON.stringify(exported),
  )
  expect(
    Number.isFinite(exported?.byteLength) && exported.byteLength > 100,
    '导出字节来自内核（OBJ 文本 > 100 B）',
    String(exported?.byteLength),
  )
  expect((await historyDepth()) === exportDepthBefore, '导出只读文档（零 undo）', String(await historyDepth()))
  await screenshot('p297-06-export.png')

  // 命令行导出 path：只取文件名
  await fillAndEnter('mesh.export path 通风口.stl')
  await waitActive('export')
  const cliExport = await prompt()
  expect(
    cliExport.stage === 'confirm' && cliExport.values.downloadName === '通风口.stl' && cliExport.values.format === 'stl',
    '命令 mesh.export path 带扩展名 → 文件名/格式都采用',
    JSON.stringify({ stage: cliExport.stage, values: cliExport.values }),
  )
  await enterKey()
  await waitInactive()
  expect((await lastExport())?.filename === '通风口.stl', '命令行导出使用指定下载名', JSON.stringify(await lastExport()))

  // 导入 path 明确拒绝（浏览器不能按路径读文件）
  await fillAndEnter('mesh.import path C:\\tmp\\wall.stl')
  const importPathHistory = await page
    .locator('[data-role="command-history"]')
    .innerText()
  expect(
    /浏览器不能按本地路径读取文件/.test(importPathHistory) &&
      (await prompt()).active !== true,
    'mesh.import path 明确拒绝（不伪造本地读取）',
    importPathHistory.slice(-240),
  )

  /* ───────── ⑦ 修复 ───────── */
  const unweldBefore = await meshInfo(ids['ms-unweld'])
  await selectMany([ids['ms-unweld']])
  expect(await clickRibbonVisible('cad3d.geo.mesh-repair'), '修复命令在功能区可见可点')
  const repairPrompt = await waitActive('repair')
  expect(repairPrompt.stepCount === 0 && repairPrompt.stage === 'confirm', '修复命令零参数步骤，直接确认', String(repairPrompt.stage))
  expect(
    repairPrompt.values.weld === true &&
      repairPrompt.values.removeDegenerate === true &&
      repairPrompt.values.unifyNormals === true,
    '修复默认三个开关全开',
    JSON.stringify(repairPrompt.values),
  )
  const repairPending = await waitPending('repair')
  expect(
    /焊接 \d+ 顶点/.test(repairPending.snapshot.preview.summary) &&
      repairPending.snapshot.preview.summary.includes('去退化'),
    '修复预览给焊接/去退化/翻转统计',
    repairPending.snapshot.preview.summary,
  )
  expect(unweldBefore?.vertexCount === 36, '修复夹具是 36 顶点的按三角展开立方体', String(unweldBefore?.vertexCount))

  await clickChip('Weld')
  await waitUntil(async () => (await prompt()).values.weld === false, '切换 Weld 关')
  await waitUntil(async () => (await prompt()).preview?.summary !== undefined, 'Weld 关后重跑预览')
  const weldOffPrompt = await dockPrompt()
  expect(
    (await prompt()).values.weld === false && /Weld 关/.test(weldOffPrompt),
    '点 Weld chip 切换开关并重跑预览',
    weldOffPrompt.slice(0, 160),
  )
  await clickChip('Weld')
  await waitUntil(async () => (await prompt()).values.weld === true, 'Weld 恢复开')
  await clickChip('RemoveDegenerate')
  await waitUntil(async () => (await prompt()).values.removeDegenerate === false, 'RemoveDegenerate 关')
  await clickChip('UnifyNormals')
  await waitUntil(async () => (await prompt()).values.unifyNormals === false, 'UnifyNormals 关')
  await clickChip('Weld')
  await waitUntil(
    async () => {
      const snapshot = await prompt()
      return snapshot.values.weld === false &&
        snapshot.values.removeDegenerate === false &&
        snapshot.values.unifyNormals === false
        ? snapshot
        : null
    },
    '三项全关',
  )
  await waitUntil(async () => (await prompt()).previewError !== '', '三项全关预览明确拒绝')
  expect(
    /至少选择一项修复/.test((await prompt()).previewError) &&
      (await prompt()).pending === false &&
      (await historyDepth()) === initialDepth,
    '三项全关：原地报错、不产生预览、零写入',
    (await prompt()).previewError,
  )
  await clickChip('Weld')
  await waitUntil(async () => (await prompt()).pending === true, '恢复 Weld 后重新有预览')
  await enterKey()
  await waitInactive()
  const repaired = await meshInfo(ids['ms-unweld'])
  expect((await historyDepth()) === initialDepth + 1, '修复应用一条 undo', String((await historyDepth()) - initialDepth))
  expect(
    repaired?.vertexCount === 8 && repaired?.triangleCount === 12,
    '修复后焊接成 8 顶点 / 12 三角',
    JSON.stringify({ vertexCount: repaired?.vertexCount, triangleCount: repaired?.triangleCount }),
  )
  await undo()
  await waitDepth(initialDepth)
  expect((await meshInfo(ids['ms-unweld']))?.vertexCount === 36, 'undo 恢复 36 顶点')

  /* ───────── ⑧ 焊接 / 拆分 / 补洞选项 ───────── */
  await selectMany([ids['ms-unweld']])
  expect(await clickRibbonVisible('cad3d.geo.mesh-weld'), '焊接命令在功能区可见可点')
  const weldPrompt = await waitActive('weld')
  expect(weldPrompt.step === 'angleDeg' && weldPrompt.values.angleDeg === 180, '焊接默认角度 180°', JSON.stringify(weldPrompt.values))
  await fillAndEnter('angle 30')
  await waitUntil(async () => (await prompt()).values.angleDeg === 30, '焊接角度改为 30°')
  expect((await prompt()).values.angleDeg === 30, '键入 angle 30 设置焊接角度')
  await waitPending('weld')
  await escapeKey()
  await waitInactive()
  expect((await historyDepth()) === initialDepth && (await meshEditState()).pending === null, 'Esc 取消焊接：零写入')
  await clickCommand('cad3d.geo.mesh-weld')
  await waitActive('weld')
  await waitPending('weld')
  await enterKey() // 接受默认 180 -> confirm
  await enterKey() // apply
  await waitInactive()
  const welded = await meshInfo(ids['ms-unweld'])
  expect(
    (await historyDepth()) === initialDepth + 1 && welded?.vertexCount === 8,
    '焊接 180° 应用：36 → 8 顶点、一条 undo',
    JSON.stringify({ depth: await historyDepth(), vertexCount: welded?.vertexCount }),
  )
  await undo()
  await waitDepth(initialDepth)

  await selectMany([ids['ms-cube-a']])
  expect(await clickRibbonVisible('cad3d.geo.mesh-unweld'), '拆分命令在功能区可见可点')
  // C3 契约：功能区入口先进入「网格边」子对象选择（required）；命令行 `prompt`
  // 才是逐步提示入口（按角/按边都在提示行里选）。
  const unweldSelection = await waitUntil(async () => {
    const snapshot = await commandSession()
    return snapshot?.active === true ? snapshot : null
  }, '拆分功能区进入边子对象选择')
  expect(/网格边/.test(unweldSelection.prompt ?? ''), '拆分选择阶段要求网格边（C3 契约保留）', (unweldSelection.prompt ?? '').slice(0, 160))
  await escapeKey()
  await waitUntil(async () => (await commandSession())?.active !== true, '拆分选择阶段 Esc 结束')
  await fillAndEnter('mesh.unweld prompt')
  const unweldPrompt = await waitActive('unweld')
  expect(
    unweldPrompt.step === 'mode' && unweldPrompt.values.mode === 'angle' && unweldPrompt.values.angleDeg === 30,
    '拆分默认按角 30°',
    JSON.stringify(unweldPrompt.values),
  )
  await fillAndEnter('edges')
  expect(
    (await prompt()).error !== '' && /选中至少一条边/.test((await prompt()).error),
    '改按边但没选边 → 原地拒绝',
    (await prompt()).error,
  )
  await enterKey() // 接受 angle 到角度步骤
  await enterKey() // 接受 30 到确认
  await waitPending('unweld')
  await enterKey()
  await waitInactive()
  const unwelded = await meshInfo(ids['ms-cube-a'])
  expect(
    (await historyDepth()) === initialDepth + 1 && (unwelded?.vertexCount ?? 0) > 8,
    '按角拆分应用：顶点数增加、一条 undo',
    JSON.stringify({ depth: await historyDepth(), vertexCount: unwelded?.vertexCount }),
  )
  await undo()
  await waitDepth(initialDepth)

  await selectMany([ids['ms-open']])
  expect(await clickRibbonVisible('cad3d.geo.mesh-fill-holes'), '补洞命令在功能区可见可点')
  const fillPrompt = await waitActive('fillHoles')
  expect(
    fillPrompt.step === 'maxBoundaryEdges' && fillPrompt.values.maxBoundaryEdges === 64,
    '补洞默认最大边数 64',
    JSON.stringify(fillPrompt.values),
  )
  await fillAndEnter('max 16')
  await waitUntil(async () => (await prompt()).values.maxBoundaryEdges === 16, '补洞最大边数改为 16')
  const openBefore = await meshInfo(ids['ms-open'])
  await enterKey() // 接受 16 到确认
  const fillPending = await waitPending('fillHoles')
  expect(/补 1 个洞/.test(fillPending.snapshot.preview.summary), '补洞预览报告补 1 个洞', fillPending.snapshot.preview.summary)
  await enterKey()
  await waitInactive()
  const filled = await meshInfo(ids['ms-open'])
  expect(
    (await historyDepth()) === initialDepth + 1 &&
      (filled?.triangleCount ?? 0) > (openBefore?.triangleCount ?? 0),
    '补洞应用：三角数增加、一条 undo',
    `${openBefore?.triangleCount} → ${filled?.triangleCount}`,
  )
  await undo()
  await waitDepth(initialDepth)

  /* ───────── ⑨ 统一交互：Backspace / 默认 / 零写入 ───────── */
  await selectMany([ids['ms-cube-a'], ids['ms-cube-b']])
  await clickCommand('cad3d.geo.mesh-boolean')
  await waitActive('boolean')
  await enterKey() // op -> keepInput
  expect((await prompt()).step === 'keepInput', 'Backspace 测试：先到 KeepInput 步骤')
  await activateCommandDock()
  await commandInput().click()
  await commandInput().press('Backspace')
  await wait(400)
  expect((await prompt()).step === 'op', 'Backspace 回退到上一步（KeepInput → 布尔运算）', String((await prompt()).step))
  await activateCommandDock()
  await commandInput().click()
  await commandInput().press('Backspace')
  await wait(400)
  const backspaceToasts = await page.locator('.bio-toast').allInnerTexts()
  expect(
    (await prompt()).active === true &&
      (await prompt()).step === 'op' &&
      backspaceToasts.some((text) => /已经是第一步/.test(text)),
    '第一步再 Backspace 只提示（toast）、不退出会话',
    JSON.stringify(backspaceToasts),
  )
  await escapeKey()
  await waitInactive()
  await screenshot('p297-07-interaction.png')

  // 所有网格命令的主入口都是命令行提示（不是旧对话框）
  const promptKinds = []
  for (const [kind, commandId, viaCommandLine] of [
    ['simplify', 'cad3d.geo.mesh-simplify', false],
    ['remesh', 'cad3d.geo.mesh-remesh', false],
    ['weld', 'cad3d.geo.mesh-weld', false],
    // 拆分功能区保留 C3「先选网格边」入口；逐步提示走 `mesh.unweld prompt`。
    ['unweld', 'cad3d.geo.mesh-unweld', true],
    ['fillHoles', 'cad3d.geo.mesh-fill-holes', false],
    ['repair', 'cad3d.geo.mesh-repair', false],
  ]) {
    await selectMany(kind === 'repair' ? [ids['ms-unweld']] : [ids['ms-cube-a']])
    if (viaCommandLine === true) await fillAndEnter('mesh.unweld prompt')
    else await clickCommand(commandId)
    const view = await waitActive(kind)
    if (view.active === true) promptKinds.push(kind)
    await escapeKey()
    await waitInactive()
    expect((await page.locator('.bio-dialog').count()) === 0, `${kind}：不再弹旧对话框`)
  }
  expect(promptKinds.length === 6, '六类网格命令都从命令行提示启动', JSON.stringify(promptKinds))
  expect((await historyDepth()) === initialDepth, '上述启动/取消全部零写入', String(await historyDepth()))

  /* 旧对话框仍可用（legacy 钩子）——回归 p288 的对话框语义靠它 */
  await selectMany([ids['ms-quad']])
  const legacy = await page.evaluate(() => window.__cad3dGeo.legacyMeshDialog('quadremesh'))
  await wait(400)
  expect(
    legacy?.opened === true && (await page.locator('.bio-dialog').count()) === 1,
    '旧四边重网格对话框仍可由 legacy 钩子打开（保留兼容）',
    JSON.stringify(legacy),
  )
  await page.locator('.bio-dialog button[data-action="cancel"]').first().click()
  await wait(300)
  expect((await page.locator('.bio-dialog').count()) === 0, 'legacy 对话框可取消关闭')

  await screenshot('p297-08-final.png')

  /* ───────── ⑩ 收尾口径 ───────── */
  const unexpectedConsole = consoleErrors.filter(
    (entry) =>
      !/Failed to load resource.*(503|409)/i.test(entry.text) &&
      !/status of (503|409)/i.test(entry.text) &&
      !/quadremesh.*(503|404)/i.test(entry.url ?? ''),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole).slice(0, 500))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
} catch (error) {
  fatal = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
  note(`FATAL ${fatal}`)
} finally {
  try {
    if (server !== null && server.lines.length > 0) {
      note('—— 服务端最近日志 ——')
      for (const line of server.lines.slice(-30)) note(line)
    }
  } catch {
    // 忽略。
  }
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 忽略关闭失败。
  }
  try {
    if (server !== null) {
      server.child.kill('SIGTERM')
      // 等待子进程真正退出，避免验收脚本因残留的 stdio 句柄不退出。
      await Promise.race([
        new Promise((resolveExit) => server.child.once('exit', resolveExit)),
        wait(2000),
      ])
      if (server.child.exitCode === null) server.child.kill('SIGKILL')
    }
  } catch {
    // 忽略。
  }
}

const passed = checks.filter((check) => check.pass === true).length
const failed = checks.filter((check) => check.pass === false).length
const skipped = checks.filter((check) => check.pass === null).length
const total = checks.length - skipped
note('')
note(`断言：${passed}/${total} 通过（跳过 ${skipped} 条）`)
if (fatal !== null) note(`结果：FAIL（${fatal.split('\n')[0]}）`)
else note(`结果：${failed === 0 ? 'PASS' : 'FAIL'}`)
writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
// 显式退出：浏览器/子进程的残留句柄不应让验收脚本挂住。
process.exit(failed === 0 && fatal === null ? 0 : 1)
