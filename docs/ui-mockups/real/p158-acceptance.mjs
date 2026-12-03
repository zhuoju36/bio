/**
 * P158 真机验收：右栏「结果」面板只显示**唯一选中的单个构件或单个结点**。
 *
 * 夹具：`examples/three-story-frame.project.json`（75 构件，含 12 块面；
 * 恒载 / 活载 / 风 / 温度 / 模态 / 时程 / 屈曲等多条工况）。
 *
 * 覆盖（对应任务书 1–8）：
 *   ① 打开项目、无选中 → 只显示选择提示，旧极值 / 验算 / 模态 / 时程都不在；
 *   ② 选中一根框架构件 → 端力表六分量 × i/j 两端；至少 2 个值与
 *      `run.result.cases[*].localEndForces` 独立对拍；切换工况数值改变；
 *   ③ 选中一个结点 → 位移 / 反力至少各 1 个值与结果数组对拍；切换工况改变；
 *   ④ 多选 2 根构件 → 只显示多选提示，没有结果数字；
 *   ⑤ 1 构件 + 1 结点（直接投递 store 选择事件，UI 无此组合路径）→ 歧义提示；
 *   ⑥ 选中面构件 → 明确"没有局部 12 元组端力"，不硬凑成梁端；
 *   ⑦ 编辑模型（解锁 + 平移一根构件）→ 结果过期提示，旧数值全部消失；
 *   ⑧ 四张面板截图 + 浏览器 console 0 error。
 *
 * 端口 5219，数据 / 工作区在 `/tmp/p158-*`，退出即清理。
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const PORT = Number(process.env.BIO_P158_PORT ?? 5219)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p158-data'
const WORKSPACE_DIR = '/tmp/p158-workspace'
const WORKSPACE_NAME = '三层框架示例'
const WORKSPACE_ID = `default:${WORKSPACE_NAME}`
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p158-verify-log.txt')
const PANEL = '.bio-stack-section[data-section="results"] .bio-results'

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let child = null
let browser = null
let exitCode = 0
const serverLines = []
let buffer = ''

function wire(proc) {
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
    })
  }
}

async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error('服务装配失败（见服务端日志）')
    }
    await wait(200)
  }
  throw new Error('服务 180s 内未启动')
}

async function stopServer() {
  const proc = child
  child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      done()
    }
    proc.once('exit', finish)
    try {
      proc.kill('SIGTERM')
    } catch {
      finish()
      return
    }
    setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // 已经退出。
      }
      finish()
    }, 5000)
  })
}

/* ─────────────────────────── HTTP ─────────────────────────── */

async function api(path, options = {}) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.headers ?? {}),
    },
    ...(options.body === undefined ? {} : { body: options.body }),
    signal: AbortSignal.timeout(300_000),
  })
  const text = await response.text()
  let body = text
  try {
    body = JSON.parse(text)
  } catch {
    // 非 JSON 保留原文。
  }
  return { status: response.status, body }
}

async function structState() {
  const response = await api('/api/struct/state')
  if (response.status !== 200) {
    throw new Error(`GET /api/struct/state → HTTP ${response.status}`)
  }
  return response.body
}

async function solveAll() {
  const response = await fetch(`${BASE}api/solve/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspace: WORKSPACE_ID }),
    signal: AbortSignal.timeout(300_000),
  })
  const text = await response.text()
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return { type: 'unparsed', line }
      }
    })
  const error = lines.find((line) => line.type === 'error')
  const result = lines.find((line) => line.type === 'result')
  return { ok: result !== undefined, error, result: result?.result, lines }
}

/* ───────────────────── 面板 / 选择 / 工况 ───────────────────── */

async function ensureResultsExpanded(page) {
  await page.waitForSelector('.bio-slot-right .bio-stack-section', { timeout: 60_000 })
  const head = page
    .locator('.bio-stack-section[data-section="results"] > .bio-stack-section-head')
    .first()
  if ((await head.getAttribute('aria-expanded')) !== 'true') {
    await head.click()
    await wait(250)
  }
  await page.waitForSelector(PANEL, { timeout: 30_000 })
}

const panelText = (page) => page.locator(PANEL).first().innerText()

async function waitPanelText(page, needle, timeout = 30_000) {
  await page.waitForFunction(
    ({ selector, text }) => {
      const element = document.querySelector(selector)
      return element !== null && (element.textContent ?? '').includes(text)
    },
    { selector: PANEL, text: needle },
    { timeout },
  )
}

/** 与视口框选 / 模型树点击同一条广播；工作台按它更新 selectionSet。 */
async function selectObjects(page, detail) {
  await page.evaluate((payload) => {
    window.dispatchEvent(
      new CustomEvent('bio:struct-selection-changed', { detail: payload }),
    )
  }, detail)
  await wait(400)
}

async function selectMember(page, memberId) {
  await selectObjects(page, { members: [memberId], nodes: [] })
}

async function selectNode(page, nodeId) {
  await selectObjects(page, { members: [], nodes: [nodeId] })
}

async function chooseCase(page, caseName) {
  await page.evaluate(async (name) => {
    const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
    store.setResultCase(name)
  }, caseName)
  await wait(350)
}

async function selectionSnapshot(page) {
  return page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
    return {
      selectionSet: store.state.selectionSet,
      resultCase: store.state.resultCase,
      stale: store.state.stale,
      run: store.state.run !== undefined,
    }
  })
}

/** 读 `.bio-results` 里全部表格的 `[分量, i, j]` 行。 */
async function readFrameTable(page) {
  return page.locator(`${PANEL} .bio-result-table`).first().evaluate((table) => {
    return [...table.querySelectorAll('tbody tr')].map((row) =>
      [...row.querySelectorAll('td')].map((cell) => cell.textContent ?? ''),
    )
  })
}

/** 结点模式：按区块顺序读位移 / 反力两张表。 */
async function readNodeBlocks(page) {
  return page.locator(`${PANEL} .bio-selected-node-block`).evaluateAll((blocks) =>
    blocks.map((block) => ({
      title: block.querySelector('h4')?.textContent ?? '',
      rows: [...block.querySelectorAll('tbody tr')].map((row) =>
        [...row.querySelectorAll('td')].map((cell) => cell.textContent ?? ''),
      ),
      note: block.querySelector('.bio-selected-node-note')?.textContent ?? '',
    })),
  )
}

function numberIn(text) {
  const match = String(text).match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/i)
  return match === null ? Number.NaN : Number(match[0])
}

function closeEnough(actual, expected) {
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) return false
  return Math.abs(actual - expected) <= Math.max(1e-6, Math.abs(expected) * 1e-4)
}

/* ───────────────────── 结果数据（独立对拍） ───────────────────── */

function segmentOf(caseResult, elementId) {
  const table = caseResult?.localEndForces
  if (table === null || typeof table !== 'object') return undefined
  const index = table.elementIds.indexOf(elementId)
  if (index < 0) return undefined
  return {
    values: table.values.slice(table.offsets[index], table.offsets[index + 1]),
    basis: table.bases?.[index],
    type: table.types?.[index],
  }
}

function frameComponents(tuple) {
  // 结果数组是 SI（N / N·m）；面板显示工程单位（kN / kN·m），对拍前先换算。
  return [
    { key: 'N', unit: 'kN', i: -tuple[0] / 1000, j: tuple[6] / 1000 },
    { key: 'V_y', unit: 'kN', i: tuple[1] / 1000, j: -tuple[7] / 1000 },
    { key: 'V_z', unit: 'kN', i: tuple[2] / 1000, j: -tuple[8] / 1000 },
    { key: 'T', unit: 'kN·m', i: -tuple[3] / 1000, j: tuple[9] / 1000 },
    { key: 'M_y', unit: 'kN·m', i: -tuple[4] / 1000, j: tuple[10] / 1000 },
    { key: 'M_z', unit: 'kN·m', i: -tuple[5] / 1000, j: tuple[11] / 1000 },
  ]
}

function findFrameCandidate(state) {
  const cases = state.run?.result?.cases ?? {}
  const members = new Map((state.document?.members ?? []).map((member) => [member.id, member]))
  const mapping = state.memberToElements ?? {}
  const candidates = []
  for (const [key, elementIds] of Object.entries(mapping)) {
    const memberId = Number(key)
    const member = members.get(memberId)
    if (member?.kind !== 'frame') continue
    if (!Array.isArray(elementIds) || elementIds.length !== 1) continue
    const elementId = elementIds[0]
    const dead = segmentOf(cases['恒载'], elementId)
    const live = segmentOf(cases['活载'], elementId)
    if (dead === undefined || live === undefined) continue
    if (dead.basis !== 'local' || dead.type !== 'frame3d' || dead.values.length !== 12) continue
    if (live.basis !== 'local' || live.type !== 'frame3d' || live.values.length !== 12) continue
    const differs = dead.values.some((value, index) => Math.abs(value - live.values[index]) > 1e-6)
    candidates.push({ memberId, elementId, dead, live, differs })
  }
  return candidates.find((candidate) => candidate.differs) ?? candidates[0]
}

function findSurfaceCandidate(state) {
  const members = new Map((state.document?.members ?? []).map((member) => [member.id, member]))
  const mapping = state.memberToElements ?? {}
  const cases = state.run?.result?.cases ?? {}
  for (const [key, elementIds] of Object.entries(mapping)) {
    const memberId = Number(key)
    if (members.get(memberId)?.kind !== 'surface') continue
    if (!Array.isArray(elementIds)) continue
    for (const elementId of elementIds) {
      const segment = segmentOf(cases['恒载'], elementId)
      if (segment === undefined) continue
      if (typeof segment.type !== 'string' || !segment.type.startsWith('shell')) continue
      return { memberId, elementId, type: segment.type, componentCount: segment.values.length }
    }
  }
  return undefined
}

function findNodeCandidate(state) {
  const cases = state.run?.result?.cases ?? {}
  const dofs = state.run?.dofs
  const dead = cases['恒载']
  const live = cases['活载']
  if (dead === undefined || live === undefined) return undefined
  if (!Number.isInteger(dofs) || dofs < 1) return undefined
  if (!Array.isArray(dead.displacements) || !Array.isArray(dead.reactions)) return undefined
  const count = Math.floor(dead.displacements.length / dofs)
  for (let nodeId = 1; nodeId <= count; nodeId += 1) {
    const start = (nodeId - 1) * dofs
    const reactions = dead.reactions.slice(start, start + dofs)
    if (!reactions.some((value) => Math.abs(value) > 1e-9)) continue
    const changed = reactions.some(
      (value, offset) => Math.abs(value - live.reactions[start + offset]) > 1e-9,
    )
    if (!changed) continue
    return {
      nodeId,
      dofs,
      dead: {
        displacements: dead.displacements.slice(start, start + dofs),
        reactions,
      },
      live: {
        displacements: live.displacements.slice(start, start + dofs),
        reactions: live.reactions.slice(start, start + dofs),
      },
    }
  }
  return undefined
}

/* ─────────────────────────── 截图 ─────────────────────────── */

async function capturePanel(page, name) {
  const path = resolve(HERE, name)
  await page.locator('.bio-stack-section[data-section="results"]').screenshot({ path })
  note(`截图 ${name}`)
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(PROJECT_DIR, { recursive: true })
  copyFileSync(PROJECT_SRC, join(PROJECT_DIR, 'project.json'))
  note(`夹具 ${PROJECT_SRC} → ${PROJECT_DIR}/project.json`)

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`服务 PID=${child.pid} 端口 ${PORT}`)

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))

  await page.goto(`${BASE}?workspace=portal-frame`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 60_000 })
  await wait(1200)

  const projectState = page.waitForResponse(
    (response) =>
      response.url().includes('/api/state') &&
      response.status() === 200 &&
      decodeURIComponent(response.url()).includes(WORKSPACE_NAME),
    { timeout: 60_000 },
  )
  // P361 起工作区选择器挂在右栏「工作区」面板：先切过去再选。
  const workspaceTab = page.locator('.bio-slot-right .bio-tab', { hasText: '工作区' }).first()
  if ((await workspaceTab.count()) > 0) {
    await workspaceTab.click()
    await wait(500)
  }
  await page.waitForSelector('select.bio-workspace-select', { timeout: 15_000 })
  await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
  await projectState.catch(() => {})
  await wait(3000)

  await ensureResultsExpanded(page)

  /* ── ① 无选中：只有选择提示，没有旧极值 / 验算 / 模态 / 时程 ── */
  await selectObjects(page, { members: [], nodes: [] })
  await waitPanelText(page, '选中一个构件或节点查看结果')
  const emptyText = await panelText(page)
  expect(/选中一个构件或节点查看结果/.test(emptyText), '无选中：只提示选一个构件或结点')
  expect(
    !/平动最大值|转动最大值|规范验算|自振模态|时程结果|屈曲因子/.test(emptyText),
    '无选中：旧的极值 / 验算 / 模态 / 时程 UI 都不在',
    emptyText.replace(/\s+/g, ' ').slice(0, 160),
  )

  /* ── 求解全部工况 ── */
  const solved = await solveAll()
  if (!solved.ok) {
    throw new Error(`求解失败：${JSON.stringify(solved.error ?? solved.lines?.slice(-2))}`)
  }
  note(
    `求解完成：${solved.result?.cases?.length ?? '?'} 个静力工况，` +
      `${solved.result?.dofs ?? '?'} dof，${solved.result?.elapsedMs ?? '?'} ms`,
  )
  await page.waitForFunction(
    async () => {
      const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
      return store.state.run !== undefined && store.state.stale === false
    },
    null,
    { timeout: 120_000 },
  )

  const state = await structState()
  const run = state.run
  expect(run !== undefined && state.stale === false, '结果已到达浏览器（run 存在、stale=false）')
  const staticCases = Object.keys(run?.result?.cases ?? {})
  expect(
    staticCases.includes('恒载') && staticCases.includes('活载'),
    '结果含两条可切换的静力工况',
    staticCases.join(','),
  )
  const memberToElements = state.memberToElements ?? {}
  expect(Object.keys(memberToElements).length > 0, '快照带构件→单元映射（memberToElements）')

  const frame = findFrameCandidate(state)
  expect(frame !== undefined, '夹具里找到可对拍的 frame3d 单单元构件')
  const surface = findSurfaceCandidate(state)
  expect(surface !== undefined, '夹具里找到可对拍的面构件')
  const node = findNodeCandidate(state)
  expect(node !== undefined, '夹具里找到有反力且跨工况变化的结点')

  /* ── ② 单根构件：i/j 六分量 + 独立对拍 + 切工况 ── */
  if (frame !== undefined) {
    await chooseCase(page, '恒载')
    await selectMember(page, frame.memberId)
    await waitPanelText(page, `构件 #${frame.memberId}`)
    const memberSelection = await selectionSnapshot(page)
    expect(
      memberSelection.selectionSet?.members?.length === 1 &&
        memberSelection.selectionSet?.nodes?.length === 0,
      '单选构件：store.selectionSet = {members:[1], nodes:[]}',
      JSON.stringify(memberSelection.selectionSet),
    )
    const memberText = await panelText(page)
    expect(memberText.includes(`单元 #${frame.elementId}`), '构件面板列出派生单元 id')
    expect(/i 端/.test(memberText) && /j 端/.test(memberText), '端力表有 i 端 / j 端两列')
    expect(
      memberText.includes('N = −local[0] = +local[6]'),
      '面板写明轴力符号约定（不静默翻号）',
    )

    const rows = await readFrameTable(page)
    expect(rows.length === 6, '端力表六行（N/Vy/Vz/T/My/Mz）', String(rows.length))
    const deadComponents = frameComponents(frame.dead.values)
    // 独立对拍：至少 2 个值来自 run.result.cases 的 localEndForces，不是抄页面。
    const pairs = [
      { row: rows[0], component: deadComponents[0], end: 'i', expected: deadComponents[0].i },
      { row: rows[0], component: deadComponents[0], end: 'j', expected: deadComponents[0].j },
      { row: rows[5], component: deadComponents[5], end: 'j', expected: deadComponents[5].j },
    ]
    let checked = 0
    for (const pair of pairs) {
      const actual = numberIn(pair.row?.[pair.end === 'i' ? 1 : 2] ?? '')
      if (closeEnough(actual, pair.expected)) checked += 1
      note(
        `  对拍 构件 #${frame.memberId} 单元 #${frame.elementId} ${pair.component.key} ` +
          `${pair.end}=${pair.expected.toFixed(6)} ${pair.component.unit}，面板=${pair.row?.[pair.end === 'i' ? 1 : 2]}`,
      )
    }
    expect(checked >= 2, '构件端力至少 2 个值与 localEndForces 独立对拍一致', `${checked}/3`)
    await capturePanel(page, 'p158-panel-selected-member.png')

    // 切工况：同一构件同一端点，数值必须变（取对拍过的 Mz j 端）。
    await chooseCase(page, '活载')
    await waitPanelText(page, `构件 #${frame.memberId}`)
    const liveRows = await readFrameTable(page)
    const liveExpected = frameComponents(frame.live.values)[5].j
    const liveActual = numberIn(liveRows[5]?.[2] ?? '')
    expect(
      closeEnough(liveActual, liveExpected),
      '切到活载：Mz(j) 与活载 localEndForces 对拍一致',
      `${liveActual} / ${liveExpected}`,
    )
    const changed = rows.some(
      (row, index) =>
        row[1] !== liveRows[index]?.[1] || row[2] !== liveRows[index]?.[2],
    )
    expect(changed, '切工况后构件端力数值变化（不是缓存旧值）')
  }

  /* ── ③ 单结点：位移 / 反力 + 独立对拍 + 切工况 ── */
  if (node !== undefined) {
    await chooseCase(page, '恒载')
    await selectNode(page, node.nodeId)
    await waitPanelText(page, `结点 #${node.nodeId}`)
    const nodeSelection = await selectionSnapshot(page)
    expect(
      nodeSelection.selectionSet?.nodes?.length === 1 &&
        nodeSelection.selectionSet?.members?.length === 0,
      '单选结点：store.selectionSet = {members:[], nodes:[1]}',
      JSON.stringify(nodeSelection.selectionSet),
    )
    const nodeText = await panelText(page)
    expect(/位移/.test(nodeText) && /反力/.test(nodeText), '结点面板有位移 / 反力两段')
    const blocks = await readNodeBlocks(page)
    expect(blocks.length === 2, '结点面板两张表（位移 / 反力）', String(blocks.length))
    const displacementRow = blocks[0]?.rows?.[0]
    const reactionRow = blocks[1]?.rows?.[2]
    const expectedUX = node.dead.displacements[0] * 1000 // m → mm
    const expectedFZ = node.dead.reactions[2] / 1000 // N → kN
    expect(
      closeEnough(numberIn(displacementRow?.[1] ?? ''), expectedUX),
      '结点位移 uX 与 displacements[(id−1)*dofs+0] 对拍一致',
      `${displacementRow?.[1]} / ${expectedUX}`,
    )
    expect(
      closeEnough(numberIn(reactionRow?.[1] ?? ''), expectedFZ),
      '结点反力 FZ 与 reactions[(id−1)*dofs+2] 对拍一致',
      `${reactionRow?.[1]} / ${expectedFZ}`,
    )
    await capturePanel(page, 'p158-panel-selected-node.png')

    await chooseCase(page, '活载')
    await waitPanelText(page, `结点 #${node.nodeId}`)
    const liveBlocks = await readNodeBlocks(page)
    const expectedLiveFZ = node.live.reactions[2] / 1000
    expect(
      closeEnough(numberIn(liveBlocks[1]?.rows?.[2]?.[1] ?? ''), expectedLiveFZ),
      '切到活载：结点 FZ 与活载 reactions 对拍一致',
      `${liveBlocks[1]?.rows?.[2]?.[1]} / ${expectedLiveFZ}`,
    )
    const nodeChanged = blocks.some((block, blockIndex) =>
      block.rows.some(
        (row, rowIndex) => row[1] !== liveBlocks[blockIndex]?.rows?.[rowIndex]?.[1],
      ),
    )
    expect(nodeChanged, '切工况后结点位移 / 反力数值变化')
  }

  /* ── ④ 多选 2 根构件：只有提示 ── */
  if (frame !== undefined) {
    const memberIds = Object.keys(memberToElements)
      .map((key) => Number(key))
      .filter((id) => (state.document?.members ?? []).find((member) => member.id === id)?.kind === 'frame')
      .slice(0, 2)
    expect(memberIds.length === 2, '找到两根构件用于多选', JSON.stringify(memberIds))
    await selectObjects(page, { members: memberIds, nodes: [] })
    await waitPanelText(page, `当前选中 ${memberIds.length} 个对象`)
    const multiText = await panelText(page)
    expect(/请只选中一个构件或节点/.test(multiText), '多选：只显示多选提示')
    expect(
      (await page.locator(`${PANEL} .bio-result-table`).count()) === 0,
      '多选：面板没有端力 / 位移表',
    )
    expect(!/kN|mm|rad/.test(multiText), '多选：没有结果数字', multiText.replace(/\s+/g, ' ').slice(0, 160))
    await capturePanel(page, 'p158-panel-multi.png')

    /* ── ⑤ 1 构件 + 1 结点：歧义提示（UI 无此组合路径，直接投递 store 事件） ── */
    await selectObjects(page, {
      members: [memberIds[0]],
      nodes: [node?.nodeId ?? 1],
    })
    await waitPanelText(page, '请只保留一个构件或节点')
    const ambiguousText = await panelText(page)
    expect(
      /请只保留一个构件或节点/.test(ambiguousText),
      '构件+结点混选：歧义提示',
    )
    expect(
      (await page.locator(`${PANEL} .bio-result-table`).count()) === 0 &&
        !/kN|mm|rad/.test(ambiguousText),
      '构件+结点混选：没有结果数字',
    )
  }

  /* ── ⑥ 面构件：明确不按局部 12 元组解释 ── */
  if (surface !== undefined) {
    await chooseCase(page, '恒载')
    await selectMember(page, surface.memberId)
    await waitPanelText(page, '面构件没有局部 12 元组端力')
    const surfaceText = await panelText(page)
    expect(
      /面构件没有局部 12 元组端力，请用结果表查看/.test(surfaceText),
      '面构件：明确提示没有局部 12 元组端力',
    )
    expect(
      surfaceText.includes(surface.type) && surfaceText.includes(String(surface.componentCount)),
      '面构件：摘要含单元类型 / 分量数',
      `${surface.type} / ${surface.componentCount}`,
    )
    expect(!/i 端|j 端/.test(surfaceText), '面构件：没有硬凑梁端 i/j 表')
  }

  /* ── ⑦ 模型编辑 → 结果过期，旧数值消失 ── */
  if (frame !== undefined) {
    await chooseCase(page, '恒载')
    await selectMember(page, frame.memberId)
    await waitPanelText(page, `构件 #${frame.memberId}`)
    expect(/kN/.test(await panelText(page)), '过期前：构件端力数值在面板上')

    const unlocked = await api('/api/struct/lock', {
      method: 'POST',
      body: JSON.stringify({ locked: false }),
    })
    expect(
      unlocked.status === 200 && unlocked.body?.locked === false,
      '解锁模型（求解后自动锁，编辑前需要解锁）',
      `HTTP ${unlocked.status}`,
    )
    const moved = await api('/api/struct/transform', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'translate',
        targets: { memberIds: [frame.memberId] },
        delta: [0, 0, 0.01],
      }),
    })
    expect(moved.status === 200 && moved.body?.ok === true, '平移一根构件（制造过期结果）', `HTTP ${moved.status}`)

    await page.waitForFunction(
      async () => {
        const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
        return store.state.stale === true
      },
      null,
      { timeout: 60_000 },
    )
    await waitPanelText(page, '结果已过期')
    const staleText = await panelText(page)
    expect(/结果已过期/.test(staleText), '过期：显示结果已过期')
    expect(
      !/kN|mm|rad|平动最大值|规范验算|i 端|j 端/.test(staleText),
      '过期：旧端力 / 位移 / 极值 / 验算一个都不显示',
      staleText.replace(/\s+/g, ' ').slice(0, 200),
    )
    await capturePanel(page, 'p158-panel-stale.png')
  }

  /* ── ⑧ 控制台 0 error ── */
  expect(errors.length === 0, '浏览器 console / pageerror 0 error', errors.slice(0, 3).join(' | '))
} catch (error) {
  exitCode = 1
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论。
  }
  browser = null
  await stopServer().catch(() => {})
  try {
    rmSync(DATA_DIR, { recursive: true, force: true })
    rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  } catch {
    // 清理失败不改变验收结论。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note(`\nP158 验收：${passed}/${checks.length} 通过${failed === 0 ? '' : `，${failed} 失败`}`)
writeFileSync(
  LOG_PATH,
  [
    '# P158 验收日志（右栏结果面板：只显示唯一选中的单个构件 / 结点）',
    '',
    ...log,
    '',
    '## 检查清单',
    ...checks.map((check) => `- [${check.pass ? 'x' : ' '}] ${check.label}${check.detail ? `：${check.detail}` : ''}`),
    '',
  ].join('\n'),
  'utf8',
)
if (failed > 0) exitCode = 1
process.exitCode = exitCode
