/**
 * P304 真机验收：结构专业「视图 / 荷载」四项改进。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p304-acceptance.mjs
 *
 * 自起演示服务（端口 5450，隔离 /tmp/p304-*，BIO_PROFILE=struct）：
 *
 *  ① 视图页：**没有**「显示荷载」总开关；新增**大按钮**「还原视图」（tooltip F4）。
 *  ② 荷载页「显示荷载」组：三个独立开关（点 / 框架 / 面）+ 工况下拉 + 方向下拉；
 *     逐个开关验证「画出来的符号数」（`viewportCommands.loadDiagnostics()`），
 *     而不是只回读 store 字段。
 *  ③ 工况 / 方向过滤：恒载（重力 + 全局点荷载）与风载（局部 + 全局）切换后，
 *     重力 / 局部轴 / 全局轴过滤真的改变画布上的符号数。
 *  ④ 刷新持久化：三个开关 + 方向过滤写 localStorage，reload 后仍在。
 *  ⑤ F4 / 大按钮「还原视图」：清荷载 / 变形 / 内力图 / 云图 / 振型 / 屈曲 / 时程 /
 *     隐藏构件 / 信息标签；**相机位置/角度不变、选择不变**。
 *  ⑥ 实体模式：H / 箱 / 圆 / 矩形的**真实几何顶点**（12 / 8 / 32 / 4 个截面平面
 *     唯一点），不是外接矩形；beta=30° 的局部基、i/j 偏移端点仍生效。
 *  ⑦ 窄屏 / 触屏：900px 下五个「显示荷载」按钮都能滚到并点击；520px 下选项卡条
 *     可横滚到最后一个页签（P313 起为钢结构）、折叠按钮钉在视口内；按钮
 *     touch-action / 长按菜单已禁用。
 *  ⑧ 0 pageerror / 0 console error。
 *
 * 断言 ≥30。日志写 p304-verify-log.txt，截图写 /tmp/p304-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P304_PORT ?? 5450)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p304-struct-data'
const WORKSPACE_DIR = '/tmp/p304-struct-workspace'
const SCREENSHOT_DIR = '/tmp'
// 必须是已知夹具工作区 id（否则 /api/state 400、浏览器退回默认夹具）；
// 夹具文档随后通过 `/api/struct/open` 整份替换，不影响断言。
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'p304-verify-log.txt')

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
const close = (actual, expected, tolerance = 1e-9) =>
  typeof actual === 'number' && Math.abs(actual - expected) <= tolerance

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面/服务可能正在重绘或请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

let BASE = ''
async function requestJson(path, init) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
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
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
const getJson = (path) => requestJson(path, { headers: { accept: 'application/json' } })

async function pickPort() {
  const requested = PORT
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = requested + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${PORT} 起连续 8 个端口都被占用，无法起验收服务。`)
}
const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`

/* ─────────────────────────── 夹具 ─────────────────────────── */

const C30 = { id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }
const Q355 = { id: 2, name: 'Q355', kind: 'steel', E: 2.06e11, nu: 0.3, density: 7850 }
const SECTIONS = [
  {
    id: 11,
    name: 'H400×200×10×15',
    shape: 'h',
    params: { h: 0.4, b: 0.2, tw: 0.01, tf: 0.015 },
  },
  { id: 12, name: '箱 300×500×20', shape: 'box', params: { b: 0.3, h: 0.5, t: 0.02 } },
  { id: 13, name: '圆 400', shape: 'circle', params: { d: 0.4 } },
  { id: 14, name: '矩形 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } },
]
const SURFACE_SECTIONS = [{ id: 21, name: '板 t=150', params: { thickness: 0.15 } }]
const BETA = Math.PI / 6
const SURFACE_CORNERS = [
  [0, 0, 6],
  [5, 0, 6],
  [5, 4, 6],
  [0, 4, 6],
]
const MEMBERS = [
  {
    id: 1,
    kind: 'frame',
    name: 'H 梁 beta=30°',
    points: [[0, 0, 0], [4, 0, 0]],
    sectionId: 11,
    materialId: 2,
    beta: BETA,
  },
  {
    id: 2,
    kind: 'frame',
    name: '箱梁',
    points: [[0, 4, 0], [4, 4, 0]],
    sectionId: 12,
    materialId: 2,
  },
  {
    id: 3,
    kind: 'frame',
    name: '圆梁',
    points: [[0, 8, 0], [4, 8, 0]],
    sectionId: 13,
    materialId: 2,
  },
  {
    id: 4,
    kind: 'frame',
    name: '偏移柱',
    points: [[8, 0, 0], [8, 0, 4]],
    sectionId: 14,
    materialId: 1,
    offsets: { i: [0.3, 0, 0], j: [0, 0.2, 0] },
  },
  {
    id: 10,
    kind: 'surface',
    name: '板',
    points: [SURFACE_CORNERS[0], SURFACE_CORNERS[2]],
    corners: SURFACE_CORNERS,
    sectionId: 21,
    materialId: 1,
  },
]
const PATTERNS = [
  {
    id: 30,
    name: '节点力',
    kind: 'dead',
    loads: [{ kind: 'nodal', member: 1, end: 'i', components: { fx: 12_000, fz: -30_000 } }],
  },
  {
    id: 31,
    name: '梁重力',
    kind: 'dead',
    loads: [{ kind: 'line', member: 2, direction: 'gravity', q: 15_000 }],
  },
  {
    id: 32,
    name: '板重力',
    kind: 'dead',
    loads: [{ kind: 'surface', member: 10, direction: 'gravity', q: 2_000 }],
  },
  {
    id: 33,
    name: '梁局部',
    kind: 'live',
    loads: [{ kind: 'line', member: 2, direction: 'local-z', q: 5_000 }],
  },
  {
    id: 34,
    name: '柱顶风',
    kind: 'wind',
    loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 20_000 } }],
  },
  {
    id: 35,
    name: '板局部',
    kind: 'live',
    loads: [{ kind: 'surface', member: 10, direction: 'local-z', q: 1_000 }],
  },
]
const linearCase = (name, loads) => ({
  name,
  type: 'linear-static',
  loads,
  spec: { type: 'linear-static' },
})
const LOAD_CASES = [
  linearCase('恒载', [
    { pattern: '节点力', factor: 1 },
    { pattern: '梁重力', factor: 1 },
    { pattern: '板重力', factor: 1 },
  ]),
  linearCase('风载', [
    { pattern: '梁局部', factor: 1 },
    { pattern: '柱顶风', factor: 1 },
    { pattern: '板局部', factor: 1 },
  ]),
]
const LOAD_COMBINATIONS = [
  { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
]

async function seedDocument() {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  const model = {
    name: 'P304 视图与荷载验收',
    members: MEMBERS,
    frameSections: SECTIONS,
    surfaceSections: SURFACE_SECTIONS,
    materials: [C30, Q355],
    supports: [],
    patterns: PATTERNS,
    loadCases: LOAD_CASES,
    loadCombinations: LOAD_COMBINATIONS,
  }
  return new StructModelStore(model).documentV7()
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(ACTUAL_PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    BIO_PROFILE: 'struct',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}，数据 ${DATA_DIR}）`)
let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

let browser = null
let exitCode = 1
try {
  await waitForServer(180000)
  note(`演示服务已启动：${BASE}`)
  expect(true, '演示服务启动')

  /* ─────────────── 1. 打开夹具 ─────────────── */
  const seed = await seedDocument()
  expect(seed.members.length === MEMBERS.length, '夹具：4 根框架 + 1 块面构件', String(seed.members.length))
  expect(seed.patterns.length === PATTERNS.length, '夹具：6 条荷载样式', String(seed.patterns.length))
  expect(seed.loadCases.length === 2, '夹具：恒载 / 风载两条工况', String(seed.loadCases.length))

  const opened = await postJson('/api/struct/open', {
    document: seed,
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(
    opened.status === 200 && opened.json?.ok === true,
    '打开夹具文档（strict）',
    opened.text.slice(0, 200),
  )
  const state = await waitUntil(async () => {
    const response = await getJson(`/api/state?workspace=${WORKSPACE}`)
    const payload = response.json
    return payload?.members?.length >= MEMBERS.length ? payload : false
  }, '派生几何 5 个单元', 30000)
  expect(state.members.length === MEMBERS.length, '/api/state 下发 5 个派生单元', String(state.members.length))
  expect(state.origin === 'workbench', '/api/state 的几何来自工作台文档', String(state.origin))
  const sectionShapes = new Set((state.projectDocument?.frameSections ?? []).map((section) => section.shape))
  expect(
    ['h', 'box', 'circle', 'rect'].every((shape) => sectionShapes.has(shape)),
    '截面形状覆盖 H / 箱 / 圆 / 矩形',
    [...sectionShapes].join(','),
  )
  expect(state.projectDocument?.loadCases?.length === 2, '文档含两条工况')
  expect(state.projectDocument?.patterns?.length === 6, '文档含六条荷载样式')

  /* ─────────────── 2. 浏览器 ─────────────── */
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('dialog', (dialog) => dialog.accept())

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240000 })
  await page.waitForSelector('canvas', { timeout: 180000 })
  await waitUntil(
    async () =>
      (await page.locator('[data-command="struct.view.frame.wire"]').count()) === 1,
    '功能区框架显示命令注册（P313：点线/实体开关移到「框架显示」组）',
    60000,
  )
  await waitUntil(
    async () => (await page.locator('[data-command="struct.load.display.point"]').count()) === 1,
    '荷载页「显示荷载」组注册',
    60000,
  )
  expect(true, '浏览器：画布与功能区加载完成')

  const readView = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return {
        store: {
          displayMode: store.displayMode,
          resultView: store.resultView,
          showPointLoads: store.showPointLoads,
          showFrameLoads: store.showFrameLoads,
          showSurfaceLoads: store.showSurfaceLoads,
          showLoads: store.showLoads,
          showLabels: store.showLabels,
          showGravity: store.showGravity,
          showUndeformed: store.showUndeformed,
          loadDirectionFilter: store.loadDirectionFilter,
          caseName: store.caseName,
          previewCaseName: store.previewCaseName,
          displayCase: store.loadDisplayCaseName?.() ?? null,
          hidden: [...(store.hiddenMemberIds ?? [])],
          selectedMembers: [...(store.selectedMembers ?? [])],
        },
        load: viewportCommands.loadDiagnostics(),
        camera: viewportCommands.viewportDiagnostics()?.camera ?? null,
      }
    })
  const solidDiagnostics = () =>
    page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.solidDiagnostics()
    })
  const setSolid = async (mode) => {
    await page.evaluate(async (nextMode) => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setDisplayMode(nextMode)
    }, mode)
    await waitUntil(
      async () => (await solidDiagnostics())?.displayMode === mode,
      `切到 ${mode} 显示`,
      30000,
    )
    await wait(600)
  }

  const tab = (id) => page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first()
  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const clickTab = async (id) => {
    await tab(id).scrollIntoViewIfNeeded()
    await tab(id).click()
    await wait(300)
  }
  const clickCommand = async (id) => {
    const button = command(id)
    await button.scrollIntoViewIfNeeded()
    await button.click()
    await wait(450)
  }
  /** 点开功能区下拉并选一项（菜单挂在 body 上，按可见项文本精确匹配）。 */
  const chooseDropdown = async (id, text) => {
    await clickCommand(id)
    const item = page
      .locator('.bio-shell-ribbon-menu:not([hidden]) .bio-shell-ribbon-menu-item')
      .filter({ hasText: text })
      .first()
    await item.waitFor({ state: 'visible', timeout: 5000 })
    await item.click()
    await wait(500)
  }

  /* ─────────────── 3. 视图页：没有总开关、新增大按钮 ─────────────── */
  await clickTab('view')
  expect(
    (await page.locator('[data-command="struct.view.loads"]').count()) === 0,
    '视图页已移除「显示荷载」总开关',
  )
  expect(
    (await page.locator('[data-command="struct.view.reset"]').count()) === 1,
    '视图页新增「还原视图」命令',
  )
  const resetButton = command('struct.view.reset')
  const resetClass = await resetButton.getAttribute('class')
  expect(String(resetClass).includes('is-large'), '「还原视图」是大按钮（is-large）', String(resetClass))
  const resetTitle = await resetButton.getAttribute('title')
  expect(String(resetTitle).includes('F4'), '「还原视图」tooltip 带快捷键 F4', String(resetTitle))
  const resetText = await resetButton.innerText()
  expect(resetText.includes('还原视图'), '「还原视图」按钮文案', resetText)

  /* ─────────────── 4. 荷载页「显示荷载」组 ─────────────── */
  await clickTab('load')
  const loadGroup = page
    .locator('.bio-shell-ribbon-group')
    .filter({ has: page.locator('[data-command="struct.load.display.point"]') })
    .first()
  expect((await loadGroup.count()) === 1, '荷载页出现独立「显示荷载」组')
  const groupLabel = (await loadGroup.locator('.bio-shell-ribbon-group-label').innerText()).trim()
  expect(groupLabel === '显示荷载', '组名 = 显示荷载', groupLabel)
  const groupCommands = await loadGroup.locator('[data-command]').evaluateAll((nodes) =>
    nodes.map((node) => node.dataset.command),
  )
  expect(
    ['struct.load.display.point', 'struct.load.display.frame', 'struct.load.display.surface', 'struct.load.display.case', 'struct.load.display.direction'].every(
      (id) => groupCommands.includes(id),
    ),
    '组内 3 个开关 + 工况 / 方向两个下拉',
    groupCommands.join(','),
  )
  const titles = await loadGroup.locator('.bio-shell-ribbon-title').allInnerTexts()
  expect(
    titles.some((text) => text.includes('显示点荷载')) &&
      titles.some((text) => text.includes('显示框架荷载')) &&
      titles.some((text) => text.includes('显示面荷载')),
    '三个按钮文案 = 显示点 / 框架 / 面荷载',
    titles.join('|'),
  )

  /* ─────────────── 5. 三个开关独立（看画布符号数） ─────────────── */
  let view = await readView()
  expect(view.load.drawn.point === 0 && view.load.drawn.frame === 0 && view.load.drawn.surface === 0, '初始三类荷载都不画', JSON.stringify(view.load.drawn))
  expect(view.store.displayCase === '恒载', '未选工况时显示层回落到文档第一条工况', String(view.store.displayCase))

  await clickCommand('struct.load.display.point')
  view = await readView()
  expect(view.store.showPointLoads === true, '点「显示点荷载」写入 store')
  expect(view.load.drawn.point > 0 && view.load.drawn.frame === 0 && view.load.drawn.surface === 0, '只开点荷载：只画点荷载', JSON.stringify(view.load.drawn))
  expect(view.load.available.point === 1 && view.load.available.frame === 1 && view.load.available.surface === 1, '工况展开出 1 点 + 1 框架 + 1 面（过滤前）', JSON.stringify(view.load.available))

  await clickCommand('struct.load.display.frame')
  view = await readView()
  expect(view.load.drawn.point > 0 && view.load.drawn.frame > 0 && view.load.drawn.surface === 0, '再开框架荷载：点 + 框架，面仍关', JSON.stringify(view.load.drawn))

  await clickCommand('struct.load.display.surface')
  view = await readView()
  expect(view.load.drawn.point > 0 && view.load.drawn.frame > 0 && view.load.drawn.surface > 0, '再开面荷载：三类都画', JSON.stringify(view.load.drawn))
  expect(view.load.labels === 0, '信息标签默认关（与荷载符号是两个开关）')

  await clickCommand('struct.load.display.point')
  view = await readView()
  expect(view.load.drawn.point === 0 && view.load.drawn.frame > 0 && view.load.drawn.surface > 0, '关点荷载不影响框架 / 面', JSON.stringify(view.load.drawn))

  // 信息标签：随荷载符号一起出现/隐藏（属于同一类显示）。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setShowLabels(true)
    store.setShowPointLoads(true)
  })
  await wait(600)
  view = await readView()
  expect(view.load.labels > 0, '打开信息标签后有荷载数值标签', String(view.load.labels))
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p304-01-load-display.png` })

  /* ─────────────── 6. 方向过滤 + 工况切换 ─────────────── */
  await chooseDropdown('struct.load.display.direction', '重力')
  view = await readView()
  expect(view.store.loadDirectionFilter === 'gravity', '方向下拉写入 gravity')
  expect(view.load.shown.point === 0 && view.load.shown.frame === 1 && view.load.shown.surface === 1, '重力过滤：只剩框架 / 面重力荷载（结点力含水平分量被排除）', JSON.stringify(view.load.shown))
  expect(view.load.directions.gravity === 2 && view.load.directions.global === 1, '方向分布口径：重力 2 / 全局 1', JSON.stringify(view.load.directions))

  await chooseDropdown('struct.load.display.case', '风载')
  view = await readView()
  expect(view.store.previewCaseName === '风载', '荷载工况下拉写入 previewCaseName=风载')
  expect(view.store.caseName === null, '荷载工况下拉不改结果 caseName（P308 两个状态独立）')
  expect(view.load.expandedEntries === 3, '风载展开 3 条荷载', String(view.load.expandedEntries))
  expect(view.load.shown.point === 0 && view.load.shown.frame === 0 && view.load.shown.surface === 0, '风载在重力过滤下一条都不画（方向真的变了）', JSON.stringify(view.load.shown))

  await chooseDropdown('struct.load.display.direction', '局部轴')
  view = await readView()
  expect(view.store.loadDirectionFilter === 'local', '方向下拉写入 local')
  expect(view.load.shown.frame === 1 && view.load.shown.surface === 1 && view.load.shown.point === 0, '局部轴过滤：框架 + 面局部荷载，结点力（全局）排除', JSON.stringify(view.load.shown))
  expect(view.load.directions.local === 2 && view.load.directions.global === 1, '风载方向分布：局部 2 / 全局 1', JSON.stringify(view.load.directions))

  await chooseDropdown('struct.load.display.direction', '全局轴')
  view = await readView()
  expect(view.load.shown.point === 1 && view.load.shown.frame === 0 && view.load.shown.surface === 0, '全局轴过滤：只剩结点力（含水平分量）', JSON.stringify(view.load.shown))

  await chooseDropdown('struct.load.display.direction', '全部方向')
  view = await readView()
  expect(view.store.loadDirectionFilter === 'all', '方向下拉可回到全部方向')
  expect(view.load.shown.point === 1 && view.load.shown.frame === 1 && view.load.shown.surface === 1, '全部方向：三类都在', JSON.stringify(view.load.shown))

  /* ─────────────── 7. 刷新持久化 ─────────────── */
  await page.reload({ waitUntil: 'load', timeout: 240000 })
  await page.waitForSelector('canvas', { timeout: 180000 })
  await waitUntil(
    async () => (await page.locator('[data-command="struct.load.display.point"]').count()) === 1,
    '刷新后命令重新注册',
    60000,
  )
  await wait(1500)
  view = await readView()
  expect(
    view.store.showPointLoads === true && view.store.showFrameLoads === true && view.store.showSurfaceLoads === true,
    '刷新后三个荷载开关不丢',
    JSON.stringify([view.store.showPointLoads, view.store.showFrameLoads, view.store.showSurfaceLoads]),
  )
  expect(view.store.loadDirectionFilter === 'all', '刷新后方向过滤不丢')
  expect(view.store.previewCaseName === '风载', '刷新后荷载预览工况不丢（previewCaseName）', String(view.store.previewCaseName))
  expect(view.store.caseName === null, '结果工况没有被荷载预览带走（caseName 仍空）', String(view.store.caseName))

  /* ─────────────── 8. 实体模式：真实截面几何 ─────────────── */
  await setSolid('solid')
  const solid = await waitUntil(async () => {
    const value = await solidDiagnostics()
    return value?.displayMode === 'solid' && value?.meshCount === 4 ? value : false
  }, '实体模式建出 4 个框架 Mesh（面另计）', 60000)
  expect(solid.shapeCounts.h === 1, 'H 型钢实体 1 根', JSON.stringify(solid.shapeCounts))
  expect(solid.shapeCounts.box === 1, '箱形实体 1 根', JSON.stringify(solid.shapeCounts))
  expect(solid.shapeCounts.circle === 1, '圆截面实体 1 根', JSON.stringify(solid.shapeCounts))
  expect(solid.shapeCounts.rect === 1, '矩形实体 1 根', JSON.stringify(solid.shapeCounts))
  expect(solid.invalidProfiles === 0 && solid.fallbackProfiles === 0, '夹具截面全部可还原（无降级 / 无非法）', `${solid.invalidProfiles}/${solid.fallbackProfiles}`)

  const recordOf = (id) => solid.records.find((record) => record.id === id)
  const h = recordOf(1)
  const box = recordOf(2)
  const circle = recordOf(3)
  const rect = recordOf(4)
  expect(h !== undefined && h.profile.pointCount === 12, 'H：12 点凹轮廓', JSON.stringify(h?.profile))
  expect(rect !== undefined && rect.profile.pointCount === 4, '矩形：4 点（对照组）', JSON.stringify(rect?.profile))
  expect(
    h !== undefined && Array.isArray(h.geometry.xyPoints) && h.geometry.xyPoints.length === 12,
    'H：真实几何截面点集 = 12（退化成外接盒时只有 4）',
    String(h?.geometry.xyPoints?.length),
  )
  expect(
    box !== undefined && box.geometry.xyPoints?.length === 8 && box.profile.holeCount === 1,
    '箱形：真实几何截面点集 = 8（外 + 内矩形，有孔）',
    `${box?.geometry.xyPoints?.length}/${box?.profile?.holeCount}`,
  )
  expect(
    circle !== undefined && circle.geometry.xyPoints?.length === 32,
    '圆：真实几何截面点集 = 32 段（不是方块）',
    String(circle?.geometry.xyPoints?.length),
  )
  expect(
    rect !== undefined && rect.geometry.xyPoints?.length === 4,
    '矩形对照组几何点集 = 4',
    String(rect?.geometry.xyPoints?.length),
  )
  expect(
    h !== undefined && close(h.geometry.bounds.max[0] - h.geometry.bounds.min[0], 0.2, 1e-5) && close(h.geometry.bounds.max[1] - h.geometry.bounds.min[1], 0.4, 1e-5),
    'H：真实几何包围盒 0.2×0.4（宽高不相等）',
    JSON.stringify(h?.geometry.bounds),
  )
  expect(
    box !== undefined && close(box.geometry.bounds.max[0] - box.geometry.bounds.min[0], 0.3, 1e-5) && close(box.geometry.bounds.max[1] - box.geometry.bounds.min[1], 0.5, 1e-5),
    '箱形：真实几何包围盒 0.3×0.5',
    JSON.stringify(box?.geometry.bounds),
  )
  expect(
    circle !== undefined && close(circle.geometry.bounds.max[0] - circle.geometry.bounds.min[0], 0.4, 1e-5) && close(circle.geometry.bounds.max[1] - circle.geometry.bounds.min[1], 0.4, 1e-5),
    '圆：真实几何包围盒 0.4×0.4',
    JSON.stringify(circle?.geometry.bounds),
  )
  const cosBeta = Math.cos(BETA)
  const sinBeta = Math.sin(BETA)
  expect(
    h !== undefined && close(h.frame.width[1], cosBeta) && close(h.frame.width[2], sinBeta),
    'beta=30°：实体宽向 = [0, cos30, sin30]（绕杆轴转）',
    JSON.stringify(h?.frame.width),
  )
  expect(
    h !== undefined && close(h.frame.height[1], -sinBeta) && close(h.frame.height[2], cosBeta),
    'beta=30°：实体高向 = [0, -sin30, cos30]',
    JSON.stringify(h?.frame.height),
  )
  expect(
    rect !== undefined && close(rect.frame.from[0], 8.3) && close(rect.frame.from[1], 0),
    'i 端偏移：实体端点 = 节点 + [0.3,0,0]',
    JSON.stringify(rect?.frame.from),
  )
  expect(
    rect !== undefined && close(rect.frame.to[1], 0.2) && close(rect.frame.to[2], 4),
    'j 端偏移：实体端点 = 节点 + [0,0.2,0]',
    JSON.stringify(rect?.frame.to),
  )
  // 截面解析回退（P304 加固）：派生 sectionId 失效时用文档 sectionId；文档
  // sectionId 也失效时用**截面名**——两种情况下 H 仍必须是 12 点轮廓，而不是
  // 降级成外接矩形。
  const rebuildSolid = async () => {
    await page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setDisplayMode('wire')
    })
    await wait(400)
    await page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setDisplayMode('solid')
    })
    await waitUntil(async () => (await solidDiagnostics())?.meshCount === 4, '回退重建实体', 30000)
    await wait(400)
    return solidDiagnostics()
  }
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    const derived = (store.geometry?.members ?? []).find((member) => member.id === 1)
    if (derived !== undefined) derived.sectionId = 999
  })
  let fallback = await rebuildSolid()
  let fallbackH = fallback.records.find((record) => record.id === 1)
  expect(
    fallbackH !== undefined && fallbackH.shape === 'h' && fallbackH.geometry.xyPoints?.length === 12,
    '派生 sectionId 失效时回退文档 sectionId：H 仍是 12 点轮廓',
    JSON.stringify({ shape: fallbackH?.shape, xy: fallbackH?.geometry?.xyPoints?.length }),
  )

  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    const documentMember = (store.document?.members ?? []).find((member) => member.id === 1)
    if (documentMember !== undefined) documentMember.sectionId = undefined
  })
  fallback = await rebuildSolid()
  fallbackH = fallback.records.find((record) => record.id === 1)
  expect(
    fallbackH !== undefined && fallbackH.shape === 'h' && fallbackH.geometry.xyPoints?.length === 12,
    '文档 sectionId 也失效时回退**截面名**：H 仍是 12 点轮廓（不是外接盒）',
    JSON.stringify({ shape: fallbackH?.shape, xy: fallbackH?.geometry?.xyPoints?.length }),
  )
  expect(fallback.invalidProfiles === 0, '回退路径不产生"截面非法"降级', String(fallback.invalidProfiles))

  const solidShot = await page.screenshot({ path: `${SCREENSHOT_DIR}/p304-03-solid-sections.png` })
  expect(statSync(`${SCREENSHOT_DIR}/p304-03-solid-sections.png`).size > 50_000, '实体截面截图已生成（>50 KB）', String(solidShot.length))
  await setSolid('wire')

  /* ─────────────── 9. 还原视图（大按钮 + F4） ─────────────── */
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('deformation')
    store.setShowUndeformed(true)
    store.setDeformationContour('ux')
    store.setShowPointLoads(true)
    store.setShowFrameLoads(true)
    store.setShowSurfaceLoads(true)
    store.setShowGravity(true)
    store.setShowLabels(true)
    store.setHiddenMembers(new Set([3]))
    store.selectMany({ members: [1] })
  })
  await wait(800)
  const canvas = page.locator('canvas').first()
  const canvasBox = await canvas.boundingBox()
  await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2)
  await page.mouse.wheel(0, -900)
  await wait(600)
  const dirty = await readView()
  expect(dirty.store.resultView === 'deformation', '脏视图：变形 + 荷载 + 隐藏 + 附加信息齐全')
  expect(dirty.store.hidden.length === 1, '脏视图：1 根构件被隐藏')
  const dirtyCameraDistance = dirty.camera?.distance ?? 0

  await clickTab('view')
  await clickCommand('struct.view.reset')
  await wait(1500)
  let reset = await readView()
  expect(reset.store.resultView === 'none', '点「还原视图」回到原始模型（resultView=none）')
  expect(
    reset.store.showPointLoads === false && reset.store.showFrameLoads === false && reset.store.showSurfaceLoads === false,
    '还原视图：三个荷载开关全关',
  )
  expect(reset.store.showGravity === false, '还原视图：自重箭头关')
  expect(reset.store.showLabels === false, '还原视图：信息标签关')
  expect(reset.store.showUndeformed === false, '还原视图：原始构形叠加关')
  expect(reset.store.loadDirectionFilter === 'all', '还原视图不动方向过滤（它是显示偏好，不是附加信息）')
  expect(reset.store.hidden.length === 0, '还原视图：隐藏构件清空（回到整栋结构）')
  expect(
    Array.isArray(reset.store.selectedMembers) && reset.store.selectedMembers.includes(1),
    '还原视图不改变选择',
    JSON.stringify(reset.store.selectedMembers),
  )
  const sameVec = (left, right) =>
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === 3 &&
    left.every((value, axis) => Math.abs(value - right[axis]) < 1e-6)
  expect(
    dirty.camera !== null &&
      reset.camera !== null &&
      Math.abs(reset.camera.distance - dirty.camera.distance) < 1e-6 &&
      sameVec(reset.camera.position, dirty.camera.position) &&
      sameVec(reset.camera.target, dirty.camera.target) &&
      sameVec(reset.camera.up, dirty.camera.up),
    '还原视图不重置相机：位置 / target / up / 距离保持不变',
    `${dirtyCameraDistance.toFixed(3)} → ${reset.camera?.distance?.toFixed(3)}`,
  )
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p304-02-reset.png` })

  // F4：再弄脏一次，用快捷键还原（与命令同一实现）。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('stress')
    store.setShowFrameLoads(true)
    store.setHiddenMembers(new Set([2, 3]))
  })
  await wait(700)
  const beforeF4 = await readView()
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('F4')
  await wait(1500)
  reset = await readView()
  expect(reset.store.resultView === 'none' && reset.store.showFrameLoads === false, 'F4 快捷键执行同一「还原视图」')
  expect(reset.store.hidden.length === 0, 'F4 清除隐藏构件')
  expect(
    beforeF4.camera !== null &&
      reset.camera !== null &&
      Math.abs(reset.camera.distance - beforeF4.camera.distance) < 1e-6 &&
      sameVec(reset.camera.position, beforeF4.camera.position) &&
      sameVec(reset.camera.target, beforeF4.camera.target),
    'F4 快捷键同样不重置相机',
  )
  const f4Toast = await page.locator('.bio-vtoast').first().innerText().catch(() => '')
  expect(String(f4Toast).includes('已还原视图'), 'F4 给出「已还原视图」回执', String(f4Toast))

  /* ─────────────── 10. 窄屏 / 触屏 ─────────────── */
  await page.setViewportSize({ width: 900, height: 900 })
  await wait(700)
  await clickTab('load')
  const narrowLoad = await page.evaluate(() => {
    const body = document.querySelector('.bio-shell-ribbon-body')
    return { clientWidth: body.clientWidth, scrollWidth: body.scrollWidth }
  })
  expect(narrowLoad.scrollWidth > narrowLoad.clientWidth, '窄屏（900px）：荷载页按钮组超出内容区、可横滚', JSON.stringify(narrowLoad))
  let reachable = 0
  for (const id of [
    'struct.load.display.point',
    'struct.load.display.frame',
    'struct.load.display.surface',
    'struct.load.display.case',
    'struct.load.display.direction',
  ]) {
    const button = command(id)
    await button.scrollIntoViewIfNeeded()
    const rect = await button.boundingBox()
    if (rect !== null && rect.x >= -1 && rect.x + rect.width <= 901 && rect.y >= 0) reachable += 1
  }
  expect(reachable === 5, '窄屏：五个「显示荷载」按钮都能滚到视口内', `${reachable}/5`)
  // 真的还能点：点一下框架开关必须改 store（滚动后按钮没有错位）。
  await clickCommand('struct.load.display.frame')
  const narrowToggle = await readView()
  expect(narrowToggle.store.showFrameLoads === true, '窄屏：滚到按钮后仍可点击生效')
  const touchStyle = await page.evaluate(() => {
    const button = document.querySelector('[data-command="struct.load.display.point"]')
    const style = getComputedStyle(button)
    // `-webkit-touch-callout` 在桌面 Chromium 的 computed style 里读不到，
    // 直接查注入的样式表文本（同一个 `RIBBON_STYLES`）。
    const css = [...document.querySelectorAll('style')]
      .map((node) => node.textContent ?? '')
      .join('\n')
    return {
      touchAction: style.touchAction,
      userSelect: getComputedStyle(document.querySelector('.bio-shell-ribbon')).userSelect,
      calloutRule: css.includes('-webkit-touch-callout: none'),
    }
  })
  expect(touchStyle.touchAction === 'manipulation', '触屏：按钮 touch-action = manipulation（长按可滚动、不双击缩放）', JSON.stringify(touchStyle))
  expect(touchStyle.userSelect === 'none', '触屏：功能区禁止文本选中（长按不选字）', JSON.stringify(touchStyle))
  expect(touchStyle.calloutRule, '触屏：样式表禁用长按 callout 菜单', JSON.stringify(touchStyle))

  await page.setViewportSize({ width: 520, height: 800 })
  await wait(700)
  const narrowTabs = await page.evaluate(() => {
    const bar = document.querySelector('.bio-shell-ribbon-tabs')
    const collapse = document.querySelector('.bio-shell-ribbon-collapse')
    const rect = collapse.getBoundingClientRect()
    return {
      clientWidth: bar.clientWidth,
      scrollWidth: bar.scrollWidth,
      overflowX: getComputedStyle(bar).overflowX,
      collapseVisible: rect.right <= innerWidth + 0.5 && rect.left >= -0.5,
    }
  })
  expect(
    narrowTabs.scrollWidth > narrowTabs.clientWidth && narrowTabs.overflowX === 'auto',
    '520px：选项卡条可横滚（页签不再被裁掉）',
    JSON.stringify(narrowTabs),
  )
  expect(narrowTabs.collapseVisible, '520px：折叠按钮钉在视口内', JSON.stringify(narrowTabs))
  await clickTab('view')
  const narrowResetButton = command('struct.view.reset')
  await narrowResetButton.scrollIntoViewIfNeeded()
  const resetRect = await narrowResetButton.boundingBox()
  expect(
    resetRect !== null && resetRect.x >= -1 && resetRect.x + resetRect.width <= 521,
    '520px：滚到「视图」后「还原视图」完整落在视口内',
    JSON.stringify(resetRect),
  )
  await clickTab('load')
  const surfaceButton = command('struct.load.display.surface')
  await surfaceButton.scrollIntoViewIfNeeded()
  const surfaceRect = await surfaceButton.boundingBox()
  expect(
    surfaceRect !== null && surfaceRect.x >= -1 && surfaceRect.x + surfaceRect.width <= 521,
    '520px：荷载页横滚后「显示面荷载」仍可滚到视口内',
    JSON.stringify(surfaceRect),
  )
  const lastTab = await page.evaluate(() => {
    const bar = document.querySelector('.bio-shell-ribbon-tabs')
    bar.scrollLeft = bar.scrollWidth
    const last = [...bar.querySelectorAll('.bio-shell-ribbon-tab')].at(-1)
    const rect = last.getBoundingClientRect()
    return { text: last.textContent.trim(), right: rect.right, left: rect.left, viewport: innerWidth }
  })
  expect(
    lastTab.right <= lastTab.viewport + 1 && lastTab.left >= -1,
    '520px：滚到最右后最后一个页签完整可见',
    JSON.stringify(lastTab),
  )
  // 专业页签最后是「混凝土」（钢结构之后新增）；「工具」页仍不存在。
  expect(lastTab.text === '混凝土', '520px：最后一个页签是混凝土（工具页已删除）', lastTab.text)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p304-04-narrow.png` })
  await page.setViewportSize({ width: 1600, height: 1000 })

  /* ─────────────── 11. 控制台 ─────────────── */
  expect(pageErrors.length === 0, '0 pageerror', JSON.stringify(pageErrors.slice(0, 3)))
  expect(consoleErrors.length === 0, '0 console error', JSON.stringify(consoleErrors.slice(0, 3)))

  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`P304 真机验收：${passed}/${checks.length} PASS`)
  if (passed !== checks.length) {
    note('失败项：')
    for (const check of checks.filter((item) => !item.pass)) note(`FAIL ${check.label} ${check.detail}`)
    exitCode = 1
  } else {
    exitCode = 0
  }
} catch (error) {
  note(`验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (browser !== null) await browser.close().catch(() => {})
  child.kill('SIGTERM')
  await wait(400)
}
process.exit(exitCode)
