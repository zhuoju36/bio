/**
 * P349 真机验收：结构专业 Ribbon 按对象拆页签。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p349-acceptance.mjs
 *
 * 自起演示服务（隔离 /tmp/p349-*，BIO_PROFILE=struct，真 femrs wasm）：
 *
 *  ① 五个对象页签 节点 / 框架 / 面 / 体块 / 连接 依次位于「视图」与「荷载」之间
 *     （P360 后页签顺序为 开始 → 编辑 → 视图 → 对象页签）；
 *    空「指定」页签不在 DOM、页签无重复；
 *  ② 每个对象页签只显示对应命令；框架 / 面页签的「截面」组是从「定义」迁入的
 *    框架截面 / 截面库 / 面截面定义；
 *  ③ 「定义」页不再有框架截面 / 面截面 / 截面库按钮，材料库 / 质量源 / 反应谱 /
 *    时程函数 / 工况与组合仍在；
 *  ④ 命令 id、组标题保持；P14 起「指定截面」并入「指定」组首位且为大按钮，
 *     组顺序随之变成框架「指定 → 绘制 → 截面」/ 面「绘制 → 指定 → 截面」；
 *     空选 / 选择过滤 / 锁定禁用与原因可用；
 *  ⑤ 定义与指定命令都能从新区打开真实对话框；
 *  ⑥ 无重复页签、无重复命令挂载、0 pageerror / 0 console error。
 *
 * 断言 ≥35。日志写 p349-verify-log.txt，截图写 /tmp/p349-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P349_PORT ?? 5490)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p349-acc-data'
const WORKSPACE_DIR = '/tmp/p349-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'p349-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 120) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面/服务可能正在切换或请求在途。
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
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = PORT + attempt * 10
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
    BIO_PROFILE: 'struct',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    FEMRS_MODULE: FEMRS,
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

/* ─────────────────── 夹具：五类对象都有 ─────────────────── */

/** 往 v7 文档里追加 joints（夹具坐标 → joint id），返回按顺序的 id。 */
function addJoints(document, points) {
  const ids = []
  for (const coords of points) {
    const id = document.nextJointId
    document.joints.push({ id, coords })
    document.nextJointId = id + 1
    ids.push(id)
  }
  return ids
}

/** 在门式刚架上补面 / 面截面 / 体块 / 连接 / 第二材料（与 p137 同一夹具）。 */
function acceptanceDocument() {
  const workspace = buildWorkspace(WORKSPACE)
  const document = structuredClone(workspace.document)
  const material = document.materials[0]
  document.materials.push({
    id: 2,
    name: 'Q355',
    kind: 'steel',
    E: 2.06e11,
    nu: 0.3,
    density: 7850,
  })
  document.surfaceSections = [{ id: 60, name: '板 t=150', params: { thickness: 0.15 } }]
  document.members.push(
    {
      id: 5,
      kind: 'surface',
      name: 'S1',
      sectionId: 60,
      materialId: material.id,
      joints: addJoints(document, [
        [10, 0, 0],
        [11, 0, 0],
        [11, 1, 0],
        [10, 1, 0],
      ]),
    },
    {
      id: 6,
      kind: 'solid',
      name: 'V1',
      materialId: material.id,
      joints: addJoints(document, [
        [20, 0, 0],
        [21, 0, 0],
        [21, 1, 0],
        [20, 1, 0],
        [20, 0, 1],
        [21, 0, 1],
        [21, 1, 1],
        [20, 1, 1],
      ]),
    },
  )
  // v7：连接并入 members（kind:'link'），用 joints + stiffness 表达。
  document.members.push({
    id: 12,
    kind: 'link',
    name: 'L1',
    joints: addJoints(document, [
      [30, 0, 0],
      [30, 0, 1],
    ]),
    stiffness: [0, 0, 1e6, 0, 0, 0],
  })
  document.nextId = 100
  return document
}

const OBJECT_TABS = [
  ['nodes', '节点'],
  ['frames', '框架'],
  ['surfaces', '面'],
  ['solids', '体块'],
  ['links', '连接'],
]
const ASSIGN_IDS = {
  nodes: ['struct.assign.node-axes', 'struct.assign.node-constraints', 'struct.assign.node-coordinates'],
  frames: [
    'struct.assign.frame-section',
    'struct.assign.frame-material',
    'struct.assign.frame-releases',
    'struct.assign.frame-orientation',
    'struct.assign.frame-segments',
    'struct.assign.frame-taper',
  ],
  surfaces: [
    'struct.assign.surface-section',
    'struct.assign.surface-thickness',
    'struct.assign.surface-behavior',
    'struct.assign.surface-material',
  ],
  solids: ['struct.assign.solid-material', 'struct.assign.solid-analysis-hint'],
  links: ['struct.assign.link-stiffness'],
}
const ALL_ASSIGN_IDS = Object.values(ASSIGN_IDS).flat()

let browser = null
let exitCode = 1
try {
  await waitForServer(180000)
  note(`演示服务已启动：${BASE}`)
  expect(true, '① 演示服务启动（BIO_PROFILE=struct）')

  const opened = await postJson('/api/struct/open', {
    document: acceptanceDocument(),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(opened.status === 200 && opened.json?.ok === true, '① 夹具：五类对象文档严格打开', opened.text.slice(0, 300))
  if (opened.status !== 200) throw new Error(`夹具打开失败：${opened.text}`)

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  const tab = (id) => page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first()
  const groupLabels = (tabId) =>
    page
      .locator(`.bio-shell-ribbon-panel[data-tab="${tabId}"] .bio-shell-ribbon-group-label`)
      .allTextContents()
  const tabCommandIds = (tabId) =>
    page
      .locator(`.bio-shell-ribbon-panel[data-tab="${tabId}"] [data-command]`)
      .evaluateAll((buttons) => buttons.map((button) => button.dataset.command))
  const commandState = (commandId) =>
    page
      .locator(`[data-command="${commandId}"]`)
      .first()
      .evaluate((button) => ({
        disabled: button.getAttribute('aria-disabled') === 'true',
        title: button.getAttribute('title') ?? '',
      }))
  const selectTab = async (id) => {
    await tab(id).click()
    await wait(200)
  }
  const select = async (detail) => {
    await page.evaluate((payload) => {
      window.dispatchEvent(new CustomEvent('bio:struct-selection-changed', { detail: payload }))
    }, detail)
    await wait(450)
  }
  const clickCommand = async (commandId) => {
    const button = page.locator(`[data-command="${commandId}"]`).first()
    await button.waitFor({ state: 'visible', timeout: 15000 })
    await button.click({ force: true })
    await wait(350)
  }
  const openDialogFrom = async (tabId, commandId) => {
    await selectTab(tabId)
    await clickCommand(commandId)
    await waitUntil(
      async () => (await page.locator('.bio-dialog-layer .bio-dialog').count()) === 1,
      `${commandId} 打开对话框`,
      15000,
    )
    const text = await page.locator('.bio-dialog-layer .bio-dialog').first().innerText()
    await page.keyboard.press('Escape')
    await waitUntil(
      async () => (await page.locator('.bio-dialog-layer .bio-dialog').count()) === 0,
      `${commandId} 关闭对话框`,
      15000,
    )
    return text
  }

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon').count()) === 1,
    '外壳就绪',
    30000,
  )
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    30000,
  )
  // 插件命令是异步注册的：等到五个对象页签都进 DOM 再断言，否则时序会
  // 让"页签不存在"看起来像实现错误（p313 等钢结构也是同样的等待理由）。
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab[data-tab="frames"]').count()) === 1,
    '对象页签注册',
    30000,
  )
  await wait(500)
  expect(true, '① 页面外壳 + 功能区加载完成')

  /* ═══════════ 1. 页签顺序 / 空指定页消失 ═══════════ */
  const tabs = await page.locator('.bio-shell-ribbon-tab').allTextContents()
  const tabIds = await page
    .locator('.bio-shell-ribbon-tab')
    .evaluateAll((nodes) => nodes.map((node) => node.dataset.tab))
  for (const [id, title] of OBJECT_TABS) {
    expect(
      (await tab(id).count()) === 1 && (await tab(id).innerText()) === title,
      `1.1 对象页签「${title}」存在且唯一（${id}）`,
      tabs.join(' / '),
    )
  }
  const defineAt = tabs.indexOf('编辑')
  const viewAt = tabs.indexOf('视图')
  const loadAt = tabs.indexOf('荷载')
  expect(
    defineAt >= 0 &&
      viewAt === defineAt + 1 &&
      loadAt === defineAt + OBJECT_TABS.length + 2 &&
      tabIds.slice(defineAt + 1, loadAt).join(',') ===
        ['view', ...OBJECT_TABS.map(([id]) => id)].join(','),
    '1.2 页签顺序：编辑 → 视图 → 节点 → 框架 → 面 → 体块 → 连接 → 荷载',
    `${defineAt} / ${viewAt} / ${loadAt} / ${tabs.join(' / ')}`,
  )
  expect(!tabs.includes('指定'), '1.3 空「指定」页签不在页签条上', tabs.join(' / '))
  expect((await tab('assign').count()) === 0, '1.4 DOM 里没有 data-tab="assign" 的页签')
  expect(new Set(tabs).size === tabs.length, '1.5 页签标题无重复', tabs.join(' / '))

  /* ═══════════ 2. 每个页签只显示对应内容 ═══════════ */
  await selectTab('nodes')
  const nodesGroups = await groupLabels('nodes')
  await selectTab('frames')
  const frameGroups = await groupLabels('frames')
  await selectTab('surfaces')
  const surfaceGroups = await groupLabels('surfaces')
  await selectTab('solids')
  const solidGroups = await groupLabels('solids')
  await selectTab('links')
  const linkGroups = await groupLabels('links')
  expect(
    JSON.stringify(nodesGroups) === JSON.stringify(['节点与支座', '节点']),
    '2.1 节点页签：建模节点组 + 指定节点组',
    nodesGroups.join(' / '),
  )
  // P14：「指定截面」移入「指定」组后，组序以「指定」在前、定义「截面」在后。
  expect(
    JSON.stringify(frameGroups) === JSON.stringify(['指定', '绘制', '截面']),
    '2.2 框架页签组顺序：指定 → 绘制 → 截面',
    frameGroups.join(' / '),
  )
  expect(
    JSON.stringify(surfaceGroups) === JSON.stringify(['绘制', '指定', '截面']),
    '2.3 面页签组顺序：绘制 → 指定 → 截面',
    surfaceGroups.join(' / '),
  )
  expect(JSON.stringify(solidGroups) === JSON.stringify(['指定']), '2.4 体块页签只有「指定」组', solidGroups.join(' / '))
  expect(JSON.stringify(linkGroups) === JSON.stringify(['绘制', '指定']), '2.5 连接页签：绘制 → 指定', linkGroups.join(' / '))

  const panelIds = {}
  for (const [id] of OBJECT_TABS) panelIds[id] = await tabCommandIds(id)
  for (const [id] of OBJECT_TABS) {
    const assignIds = panelIds[id].filter((commandId) => commandId.startsWith('struct.assign.'))
    expect(
      JSON.stringify(assignIds) === JSON.stringify(ASSIGN_IDS[id]),
      `2.6 ${id} 页签的指定命令集合与顺序`,
      assignIds.join(','),
    )
  }
  expect(
    panelIds.frames.includes('struct.define.frame-section') &&
      panelIds.frames.includes('struct.define.section-library') &&
      !panelIds.frames.includes('struct.define.surface-section'),
    '2.7 框架页签含框架截面 + 截面库，不含面截面',
    panelIds.frames.join(','),
  )
  expect(
    panelIds.surfaces.includes('struct.define.surface-section') &&
      !panelIds.surfaces.includes('struct.define.frame-section') &&
      !panelIds.surfaces.includes('struct.define.section-library'),
    '2.8 面页签含面截面定义，不含框架截面 / 截面库',
    panelIds.surfaces.join(','),
  )
  const allPanelCommands = Object.values(panelIds).flat()
  expect(new Set(allPanelCommands).size === allPanelCommands.length, '2.9 同一条命令没有挂到两个页签', String(allPanelCommands.length))

  /* ═══════════ 3. 编辑页：截面入口已移走，其余仍在；工况/组合已移荷载 ═══════════ */
  await selectTab('define')
  const defineIds = await tabCommandIds('define')
  for (const moved of [
    'struct.define.frame-section',
    'struct.define.surface-section',
    'struct.define.section-library',
  ]) {
    expect(!defineIds.includes(moved), `3.x 定义页不再有 ${moved}`, defineIds.join(','))
  }
  for (const kept of [
    'struct.define.material',
    'struct.define.material-library',
    'struct.define.mass-source',
    'struct.define.response-spectrum',
    'struct.define.time-function',
    'struct.edit.undo',
    'struct.edit.redo',
    'struct.model.workplane.xy',
  ]) {
    expect(defineIds.includes(kept), `3.x 编辑页仍保留 ${kept}`, defineIds.join(','))
  }
  for (const moved of ['struct.define.case', 'struct.define.combination']) {
    expect(!defineIds.includes(moved), `3.x 工况/组合已移出编辑页 ${moved}`, defineIds.join(','))
  }
  await selectTab('load')
  const loadIds = await tabCommandIds('load')
  for (const moved of ['struct.define.case', 'struct.define.combination', 'struct.load.style']) {
    expect(loadIds.includes(moved), `3.x 荷载页包含 ${moved}`, loadIds.join(','))
  }
  expect(
    !loadIds.includes('struct.load.generate-combinations'),
    '3.x 「生成组合」已移入组合对话框，不再是荷载页命令',
    loadIds.join(','),
  )
  const defineGroups = await groupLabels('define')
  expect(!defineGroups.includes('截面'), '3.x 编辑页没有「截面」组', defineGroups.join(' / '))

  /* ═══════════ 4. 空选：指定命令全部禁用 + 可读原因 ═══════════ */
  await select({ members: [], nodes: [], links: [], supports: [] })
  const emptyStates = []
  for (const commandId of ALL_ASSIGN_IDS) {
    emptyStates.push({ commandId, ...(await commandState(commandId)) })
  }
  expect(
    emptyStates.every((state) => state.disabled),
    '4.1 空选时 16 条指定命令全部禁用',
    emptyStates.filter((state) => !state.disabled).map((state) => state.commandId).join(','),
  )
  expect(
    emptyStates.every((state) => state.title.trim() !== ''),
    '4.2 空选时每条禁用命令都有可读原因',
    emptyStates.filter((state) => state.title.trim() === '').map((state) => state.commandId).join(','),
  )
  const frameState = await commandState('struct.assign.frame-section')
  expect(/先选择框架构件/.test(frameState.title), '4.3 框架命令禁用原因指向选择框架', frameState.title)
  const nodeState = await commandState('struct.assign.node-constraints')
  expect(/先选择节点/.test(nodeState.title), '4.4 节点命令禁用原因指向选择节点', nodeState.title)

  /* ═══════════ 5. 选择过滤：只启用对应组 ═══════════ */
  await select({ members: [1], nodes: [], links: [], supports: [] })
  expect(
    JSON.stringify(
      (await Promise.all(ASSIGN_IDS.frames.map((id) => commandState(id)))).map((state) => !state.disabled),
    ) === JSON.stringify([true, true, true, true, true, true]),
    '5.1 选中框架：6 条框架命令全部启用',
  )
  for (const commandId of [
    'struct.assign.node-axes',
    'struct.assign.surface-section',
    'struct.assign.solid-material',
    'struct.assign.link-stiffness',
  ]) {
    expect((await commandState(commandId)).disabled, `5.2 选中框架时 ${commandId} 仍禁用`)
  }

  await select({ members: [5], nodes: [], links: [], supports: [] })
  expect(
    (await Promise.all(ASSIGN_IDS.surfaces.map((id) => commandState(id)))).every((state) => !state.disabled),
    '5.3 选中面：4 条面命令全部启用',
  )
  expect((await commandState('struct.assign.frame-section')).disabled, '5.4 选中面时框架命令仍禁用')

  await select({ members: [6], nodes: [], links: [], supports: [] })
  expect(
    (await Promise.all(ASSIGN_IDS.solids.map((id) => commandState(id)))).every((state) => !state.disabled),
    '5.5 选中体块：2 条体块命令全部启用',
  )

  await select({ members: [], nodes: [], links: [12], supports: [] })
  expect((await commandState('struct.assign.link-stiffness')).disabled === false, '5.6 选中连接：刚度命令启用')

  await select({ members: [], nodes: [1], links: [], supports: [] })
  expect((await commandState('struct.assign.node-axes')).disabled === false, '5.7 选中节点：局部轴命令启用')
  expect((await commandState('struct.assign.node-constraints')).disabled === false, '5.8 选中节点：约束命令启用')
  expect((await commandState('struct.assign.node-coordinates')).disabled === false, '5.9 单选节点：坐标命令启用')

  /* ═══════════ 6. 定义 / 指定命令从新区打开真实对话框 ═══════════ */
  const frameSectionDialog = await openDialogFrom('frames', 'struct.define.frame-section')
  expect(
    /截面/.test(frameSectionDialog) && (await page.locator('.bio-dialog-layer .bio-dialog').count()) === 0,
    '6.1 「框架 → 框架截面…」打开截面定义对话框并可关闭',
    frameSectionDialog.slice(0, 80),
  )
  await select({ members: [1], nodes: [], links: [], supports: [] })
  const assignDialog = await openDialogFrom('frames', 'struct.assign.frame-section')
  expect(
    /框架/.test(assignDialog) && (await page.locator('.bio-dialog-layer .bio-dialog').count()) === 0,
    '6.2 「框架 → 截面…」打开指定对话框并可关闭',
    assignDialog.slice(0, 80),
  )
  await select({ members: [1], nodes: [], links: [], supports: [] })
  await selectTab('frames')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p349-frames-tab.png` })

  /* ═══════════ 7. 锁定：全部指定命令禁用 + 解锁恢复 ═══════════ */
  const lockButton = page.locator('.bio-status-leading [data-command="struct.model.toggle-lock"]').first()
  await lockButton.click()
  await waitUntil(async () => (await getJson('/api/struct/lock')).json?.locked === true, '界面锁定写入服务端')
  await wait(700)
  const lockedStates = []
  for (const commandId of ALL_ASSIGN_IDS) {
    lockedStates.push({ commandId, ...(await commandState(commandId)) })
  }
  expect(
    lockedStates.every((state) => state.disabled),
    '7.1 锁定时 16 条指定命令全部禁用',
    lockedStates.filter((state) => !state.disabled).map((state) => state.commandId).join(','),
  )
  expect(
    lockedStates
      .filter((state) => ASSIGN_IDS.frames.includes(state.commandId))
      .every((state) => /锁定|解锁/.test(state.title)),
    '7.2 锁定时框架命令给出解锁路径',
    lockedStates.find((state) => state.commandId === 'struct.assign.frame-section')?.title,
  )
  await lockButton.click()
  await waitUntil(async () => (await getJson('/api/struct/lock')).json?.locked === false, '解锁')
  await wait(500)
  await select({ members: [1], nodes: [], links: [], supports: [] })
  expect((await commandState('struct.assign.frame-section')).disabled === false, '7.3 解锁后框架命令恢复可用')

  /* ═══════════ 8. 控制台 / 网络 ═══════════ */
  expect(pageErrors.length === 0, '8.1 0 pageerror', JSON.stringify(pageErrors.slice(0, 3)))
  expect(consoleErrors.length === 0, '8.2 0 console error', JSON.stringify(consoleErrors.slice(0, 3)))

  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`P349 真机验收：${passed}/${checks.length} PASS`)
  if (passed !== checks.length) {
    note('失败项：')
    for (const check of checks.filter((item) => !item.pass)) note(`FAIL ${check.label}`)
    exitCode = 1
  } else {
    exitCode = 0
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
} catch (error) {
  note(`验收异常：${error instanceof Error ? error.stack : String(error)}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
  exitCode = 1
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  await wait(300)
  process.exitCode = exitCode
}
