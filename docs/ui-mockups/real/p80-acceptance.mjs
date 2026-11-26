/**
 * P80 真机验收：构件级细分（`DocumentMember.segments`）——属性面板 → 派生 → 求解。
 *
 * 用法（仓库根目录，**先确保 5165 空闲**）：
 *
 *   node docs/ui-mockups/real/p80-acceptance.mjs
 *
 * 脚本自己起演示服务（端口 5165，隔离数据目录 /tmp/p80-data、工作区根
 * /tmp/p80-workspace），用 Playwright Chromium 真机打开门式刚架：
 *
 *  1. 基线：不设 segments，求解并记录 B1 端部位移 / 首末段端力；
 *  2. 选中梁 B1，属性面板出现「细分段数」输入框（1），写入 4 →
 *     `/api/struct/members` 编辑命令；`/api/state` 的结点 +3 / 单元 +3，
 *     模型树仍只有一行 B1；
 *  3. 求解：B1 端部位移 / 首末段端力与 1 段基线一致（相对误差 < 1e-9），
 *     变形图 / 内力图正常（截图）；
 *  4. 改 segments=64：记录求解时间与规模（结点 / 单元数）；
 *  5. 短构件（0.001 m、64 段）求解 → 422 可读错误 `segments-too-small`
 *     （真实走 `/api/solve` 的派生路径，不是前端拼文案）；
 *  6. 锁定态：改输入后点「保存」→ 零写请求。
 *
 * 截图：p80-01-segments-field.png、p80-02-segmented-model.png、
 *       p80-03-endforces-same.png
 * 日志：p80-verify-log.txt（本脚本写）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P80_PORT ?? 5165)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p80-data'
const WORKSPACE_DIR = '/tmp/p80-workspace'
const LOG_PATH = resolve(HERE, 'p80-verify-log.txt')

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
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

/* ─────────────────────────── 起演示服务 ─────────────────────────── */

// 5165 是本任务专用；被占用时不抢别人的进程（5166–5186 是并行任务），直接失败。
try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：请先按 PID 停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}）`)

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
      throw new Error(`演示服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

let browser = null
let page = null
let failed = null

try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 2,
    acceptDownloads: true,
  })
  page = await context.newPage()

  /* ─────────────────────────── 网络 / 控制台 ─────────────────────────── */

  const writeRequests = []
  const solveRequests = []
  const solveResponses = []
  const clearResultRequests = []
  page.on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(BASE) || request.method() !== 'POST') return
    if (url.includes('/api/struct/members')) writeRequests.push(url)
    if (url.includes('/api/struct/results/clear')) clearResultRequests.push(url)
    if (url.includes('/api/solve')) solveRequests.push(url)
  })
  page.on('response', async (response) => {
    if (!response.url().startsWith(BASE) || !response.url().includes('/api/solve')) return
    try {
      solveResponses.push({ status: response.status(), body: await response.json() })
    } catch {
      solveResponses.push({ status: response.status(), body: null })
    }
  })
  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))

  /* ───────────────────────────── 工具 ───────────────────────────── */

  const raf2 = () =>
    page.evaluate(
      () =>
        new Promise((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
        }),
    )

  async function clickTab(tab) {
    await page.evaluate((tabId) => {
      const button = document.querySelector(`.bio-shell-ribbon-tab[data-tab="${tabId}"]`)
      if (button === null) throw new Error(`找不到功能区选项卡 ${tabId}`)
      button.click()
    }, tab)
    await raf2()
  }

  async function clickCommand(commandId) {
    return page.evaluate((id) => {
      const button = document.querySelector(`button[data-command="${id}"]`)
      if (button === null) throw new Error(`找不到命令按钮 ${id}`)
      button.click()
      return button.textContent?.trim() ?? ''
    }, commandId)
  }

  async function selectMember(memberId) {
    await page.evaluate((id) => {
      const row = document.querySelector(`[data-item-kind="member"][data-item-id="${id}"]`)
      if (row === null) throw new Error(`模型树里找不到构件 ${id}`)
      row.click()
    }, memberId)
    await page.waitForTimeout(450)
  }

  /** 把属性面板滚到「细分段数」区块，截图能同时看到标题、输入框与模型树。 */
  async function scrollSegmentsIntoView() {
    await page.evaluate(() => {
      const segmentBlock = document.querySelector('[data-role="segments"]')
      const scroller = segmentBlock?.closest('.bio-stack-section-body')
      if (!scroller) return
      const top = segmentBlock.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      scroller.scrollTop += top - 2
    })
    await page.waitForTimeout(200)
  }

  async function stateSnapshot() {
    return page.evaluate(async () => {
      // 两个端点各管一块：
      //  - `/api/struct/state`：工作台文档（含 segments 字段）；
      //  - `/api/state`：派生几何（结点 / 逐单元 rows，elementId 与结果对齐）。
      const [workbenchResponse, geometryResponse] = await Promise.all([
        fetch('/api/struct/state', { headers: { accept: 'application/json' } }),
        fetch('/api/state?workspace=portal-frame', { headers: { accept: 'application/json' } }),
      ])
      const workbench = await workbenchResponse.json()
      const geometry = await geometryResponse.json()
      return { ...geometry, document: workbench.document }
    })
  }

  function nodeIdAt(state, coords, tolerance = 1e-9) {
    const node = state.nodes.find((candidate) =>
      candidate.coords.every((value, index) => Math.abs(value - coords[index]) <= tolerance),
    )
    return node?.id
  }

  function memberElementIds(state, memberId) {
    return state.members
      .filter((member) => member.id === memberId && Number.isInteger(member.elementId))
      .map((member) => member.elementId)
  }

  async function waitForDocumentSegments(value) {
    const started = Date.now()
    while (Date.now() - started < 20_000) {
      const state = await stateSnapshot()
      const member = state.document?.members?.find((candidate) => candidate.id === 2)
      if (member !== undefined && member.segments === value) return state
      if (value === 1 && member !== undefined && member.segments === undefined) return state
      await wait(150)
    }
    throw new Error(`文档里 B1 的 segments 没有变成 ${String(value)}`)
  }

  async function setSegments(value) {
    await selectMember(2)
    await scrollSegmentsIntoView()
    const input = page.locator('[data-field="member-segments"]')
    await input.fill(String(value))
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().includes('/api/struct/members') &&
        response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await page.locator('[data-action="save-member-segments"]').click()
    const response = await responsePromise
    const body = await response.json().catch(() => null)
    expect(
      response.status() === 200 && body?.ok === true,
      `写入 segments=${String(value)}：编辑命令 200`,
      `HTTP ${response.status()}`,
    )
    const state = await waitForDocumentSegments(value)
    await page.waitForTimeout(400)
    return { response, body, state }
  }

  async function waitForSolved(timeout = 240_000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const status = await page.evaluate(() => {
        const node = document.querySelector('.bio-status-text') ?? document.querySelector('.bio-status')
        return node?.textContent?.trim() ?? ''
      })
      if (status.includes('求解完成') || status.includes('模型已锁定')) return status
      if (status.includes('求解失败')) throw new Error(`求解失败：${status}`)
      await wait(250)
    }
    throw new Error('求解超时：状态栏没有出现「求解完成 / 模型已锁定」')
  }

  async function runSolveForAssertions() {
    const before = solveResponses.length
    const started = Date.now()
    await clickTab('analysis')
    await page.waitForTimeout(250)
    await clickCommand('struct.analysis.solve')
    await waitForSolved()
    const elapsedMs = Date.now() - started
    const responseStarted = Date.now()
    while (Date.now() - responseStarted < 30_000 && solveResponses.length === before) await wait(100)
    if (solveResponses.length === before) throw new Error('没有捕获到 /api/solve 响应')
    const response = solveResponses.at(-1)
    const cases = response.body?.cases ?? response.body?.result?.cases ?? []
    return { response, cases, elapsedMs }
  }

  async function unlockModel() {
    await clickTab('model')
    await page.waitForTimeout(250)
    await clickCommand('struct.model.toggle-lock')
    await page.waitForTimeout(700)
    const unlockButton = page.locator('.bio-unlock-confirm')
    expect((await unlockButton.count()) === 1, '有结果时解锁先弹确认框（删除求解结果）')
    if ((await unlockButton.count()) === 1) await unlockButton.click()
    await page.waitForTimeout(1200)
    return page.evaluate(() => {
      const node = document.querySelector('.bio-status-text') ?? document.querySelector('.bio-status')
      return node?.textContent?.trim() ?? ''
    })
  }

  /** 端位移 / 端力按 elementId 取 12 元组。 */
  function tupleOf(table, elementId) {
    if (!table) return null
    const values = Array.isArray(table.values) ? table.values : table.values?.data
    const ids = Array.isArray(table.elementIds) ? table.elementIds : table.elementIds?.data
    const offsets = Array.isArray(table.offsets) ? table.offsets : table.offsets?.data
    if (!Array.isArray(values) || !Array.isArray(ids) || !Array.isArray(offsets)) return null
    const index = ids.indexOf(elementId)
    if (index < 0) return null
    return Array.from(values.slice(offsets[index], offsets[index] + 12))
  }

  function displacementTuple(caseResult, nodeId, dofs = 6) {
    const values = Array.isArray(caseResult?.displacements)
      ? caseResult.displacements
      : caseResult?.displacements?.data
    if (!Array.isArray(values)) return null
    const start = (nodeId - 1) * dofs
    return Array.from(values.slice(start, start + dofs))
  }

  async function screenshot(name) {
    await raf2()
    const path = resolve(HERE, name)
    await page.screenshot({ path })
    note(`SCREENSHOT ${path}`)
  }

  /* ───────────────────────── 打开门式刚架 ───────────────────────── */

  await page.goto(BASE, { waitUntil: 'load', timeout: 240_000 })
  await page.waitForFunction(
    () => {
      // 不绑定分组 key / 文案：P2 会把 members→frames、slabs→surfaces。
      // 组头的计数徽标仍是最可靠的“树已就绪”信号。
      const header = [...document.querySelectorAll('.bio-tree-group-header')].find((row) =>
        (row.textContent ?? '').includes('4'),
      )
      const hud = document.querySelector('.bio-viewport-hud')
      return (
        header !== undefined &&
        hud !== null &&
        hud.textContent.includes('原始构架') &&
        !hud.textContent.includes('正在加载模型')
      )
    },
    null,
    { timeout: 240_000, polling: 100 },
  )
  await page.waitForTimeout(1000)
  expect(true, '门式刚架打开（4 构件）且画布就绪')

  const baselineState = await stateSnapshot()
  const baselineElementIds = memberElementIds(baselineState, 2)
  const baselineNodeId = nodeIdAt(baselineState, [6, 0, 4])
  expect(
    baselineElementIds.length === 1,
    '基线：B1 只有 1 个单元（segments 缺省 = 1）',
    `单元 ${baselineElementIds.join(', ')}`,
  )
  expect(baselineNodeId !== undefined, '基线：能按坐标找到 B1 j 端节点', String(baselineNodeId))
  expect(solveRequests.length === 0, '打开工作区不自动求解（零 /api/solve）', `POST × ${solveRequests.length}`)

  const baselineSolve = await runSolveForAssertions()
  expect(baselineSolve.response.status === 200, '基线求解 HTTP 200', `HTTP ${baselineSolve.response.status}`)
  const baselineCase =
    baselineSolve.cases.find((candidate) => candidate.name === '恒载') ?? baselineSolve.cases[0]
  const baselineDisplacement = displacementTuple(baselineCase, baselineNodeId)
  const baselineForce = tupleOf(baselineCase.localEndForces, baselineElementIds[0])
  expect(
    Array.isArray(baselineDisplacement) && Array.isArray(baselineForce),
    '基线：B1 端位移 / 端力都能按单元 id 取到 6/12 元组',
  )
  note(`BASELINE 求解 ${baselineSolve.elapsedMs} ms`)

  /* ─────────── 1. 设 segments=4：派生规模 + 模型树仍一根梁 ─────────── */

  const unlocked = await unlockModel()
  expect(unlocked.includes('模型已解锁'), '解锁后状态栏恢复「模型已解锁」', unlocked)

  const before = await stateSnapshot()
  const set4 = await setSegments(4)
  const after = set4.state
  const afterElementIds = memberElementIds(after, 2)
  expect(
    after.document.members.find((member) => member.id === 2)?.segments === 4,
    '/api/state 文档里 B1.segments = 4',
  )
  expect(
    after.nodes.length === before.nodes.length + 3,
    '派生结点数 +3（4 段 → 3 个中间结点）',
    `${before.nodes.length} → ${after.nodes.length}`,
  )
  expect(
    after.members.length === before.members.length + 3,
    '派生单元数 +3（每段一个 frame3d）',
    `${before.members.length} → ${after.members.length}`,
  )
  expect(
    afterElementIds.length === 4,
    'B1 的 memberToElements 一对多：4 个单元',
    afterElementIds.join(', '),
  )
  const treeRows = await page.locator('[data-item-kind="member"][data-item-id="2"]').count()
  expect(treeRows === 1, '模型树仍只有一行 B1（不按单元重复显示）', `行数 ${treeRows}`)

  await selectMember(2)
  await scrollSegmentsIntoView()
  const fieldValue = await page.locator('[data-field="member-segments"]').inputValue()
  expect(fieldValue === '4', '属性面板「细分段数」输入框回显 4', fieldValue)
  await screenshot('p80-01-segments-field.png')

  /* ─────────── 2. 求解：端位移 / 端力与 1 段一致 ─────────── */

  const solve4 = await runSolveForAssertions()
  expect(solve4.response.status === 200, 'segments=4 求解 HTTP 200', `HTTP ${solve4.response.status}`)
  const case4 = solve4.cases.find((candidate) => candidate.name === '恒载') ?? solve4.cases[0]
  const node4 = nodeIdAt(after, [6, 0, 4])
  const displacement4 = displacementTuple(case4, node4)
  const firstForce = tupleOf(case4.localEndForces, afterElementIds[0])
  const lastForce = tupleOf(case4.localEndForces, afterElementIds.at(-1))
  expect(
    Array.isArray(displacement4) && Array.isArray(firstForce) && Array.isArray(lastForce),
    'segments=4：B1 端位移、首段 i 端力、末段 j 端力都能取到',
  )

  // 位移：按整根构件的位移尺度比（近零分量不能拿 0 当除数）。
  let displacementScale = 0
  for (const value of [...(baselineDisplacement ?? []), ...(displacement4 ?? [])]) {
    displacementScale = Math.max(displacementScale, Math.abs(value))
  }
  let maxDisplacementError = 0
  for (let index = 0; index < 6; index += 1) {
    const a = baselineDisplacement?.[index] ?? 0
    const b = displacement4?.[index] ?? 0
    maxDisplacementError = Math.max(maxDisplacementError, Math.abs(a - b))
  }
  const displacementRelative =
    displacementScale === 0 ? maxDisplacementError : maxDisplacementError / displacementScale
  expect(
    displacementRelative < 1e-9,
    '4 段与 1 段的 B1 端位移一致（相对误差 < 1e-9）',
    `最大误差 ${maxDisplacementError.toExponential(3)} / 尺度 ${displacementScale.toExponential(3)} = ${displacementRelative.toExponential(3)}`,
  )

  // 端力：构件 i 端 = 首段 i，构件 j 端 = 末段 j；按整根构件端力量级比。
  let forceScale = 0
  for (const value of [...(baselineForce ?? []), ...(firstForce ?? []), ...(lastForce ?? [])]) {
    forceScale = Math.max(forceScale, Math.abs(value))
  }
  let maxForceError = 0
  for (let index = 0; index < 6; index += 1) {
    maxForceError = Math.max(
      maxForceError,
      Math.abs((baselineForce?.[index] ?? 0) - (firstForce?.[index] ?? 0)),
    )
  }
  for (let index = 6; index < 12; index += 1) {
    maxForceError = Math.max(
      maxForceError,
      Math.abs((baselineForce?.[index] ?? 0) - (lastForce?.[index] ?? 0)),
    )
  }
  const forceRelative = forceScale === 0 ? maxForceError : maxForceError / forceScale
  expect(
    forceRelative < 1e-9,
    '4 段与 1 段的 B1 构件端力一致（首段 i / 末段 j，相对误差 < 1e-9）',
    `最大误差 ${maxForceError.toExponential(3)} / 尺度 ${forceScale.toExponential(3)} = ${forceRelative.toExponential(3)}`,
  )

  // 变形图 / 内力图：真实结果存在，且能切到变形与弯矩 My 视图。
  await clickCommand('struct.result.deformation')
  await page.waitForTimeout(1800)
  await screenshot('p80-02-segmented-model.png')
  const momentLabel = await clickCommand('struct.result.moment-my')
  await page.waitForTimeout(1800)
  expect(
    (page.locator('[data-command="struct.result.moment-my"]').first() !== null && momentLabel !== ''),
    '求解后内力图命令可用（弯矩 My）',
    momentLabel,
  )
  await screenshot('p80-03-endforces-same.png')

  /* ─────────── 3. 锁定态：改细分段数被拦（零写请求） ─────────── */

  await selectMember(2)
  await scrollSegmentsIntoView()
  const writesBefore = writeRequests.length
  await page.evaluate(() => {
    const input = document.querySelector('[data-field="member-segments"]')
    if (input === null) return
    input.value = '8'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.locator('[data-action="save-member-segments"]').click()
  await page.waitForTimeout(800)
  const lockedStatus = await page.locator('[data-role="segments-status"]').textContent()
  expect(
    writeRequests.length === writesBefore,
    '锁定态点「保存」：零写请求（客户端闸门先拦）',
    `POST /api/struct/members × ${writeRequests.length - writesBefore}`,
  )
  expect(lockedStatus.includes('锁定'), '锁定态行内给出可操作原因', lockedStatus)

  /* ─────────── 4. segments=64：规模与性能 ─────────── */

  await unlockModel()
  const set64 = await setSegments(64)
  const state64 = set64.state
  const elementIds64 = memberElementIds(state64, 2)
  expect(
    elementIds64.length === 64,
    'segments=64：B1 派生 64 个单元',
    `单元数 ${elementIds64.length}`,
  )
  expect(
    state64.nodes.length === before.nodes.length + 63,
    'segments=64：派生结点数 +63',
    `${before.nodes.length} → ${state64.nodes.length}`,
  )
  const solve64 = await runSolveForAssertions()
  expect(solve64.response.status === 200, 'segments=64 求解 HTTP 200', `HTTP ${solve64.response.status}`)
  const case64 = solve64.cases.find((candidate) => candidate.name === '恒载') ?? solve64.cases[0]
  const node64 = nodeIdAt(state64, [6, 0, 4])
  const displacement64 = displacementTuple(case64, node64)
  let scale64 = 0
  for (const value of [...(baselineDisplacement ?? []), ...(displacement64 ?? [])]) {
    scale64 = Math.max(scale64, Math.abs(value))
  }
  let error64 = 0
  for (let index = 0; index < 6; index += 1) {
    error64 = Math.max(error64, Math.abs((baselineDisplacement?.[index] ?? 0) - (displacement64?.[index] ?? 0)))
  }
  const relative64 = scale64 === 0 ? error64 : error64 / scale64
  expect(
    relative64 < 1e-9,
    '64 段与 1 段的 B1 端位移仍一致（相对误差 < 1e-9）',
    `${relative64.toExponential(3)}`,
  )
  expect(
    solve64.elapsedMs < 20_000,
    'segments=64 求解时间可接受（< 20 s）',
    `求解 ${solve64.elapsedMs} ms（结点 ${state64.nodes.length} / 单元 ${state64.members.length}）`,
  )
  note(
    `PERF segments=64 求解 ${solve64.elapsedMs} ms；结点 ${state64.nodes.length}，单元 ${state64.members.length}`,
  )
  await screenshot('p80-04-segments-64.png')

  /* ─────────── 5. 短构件 64 段：真实派生报可读错误 ─────────── */

  // 求解后模型锁定；带 `document` 的 /api/solve 会先打开文档，锁定时会被拒绝。
  // 先解锁（删除 64 段结果），再做"短构件派生失败"的真机请求。
  await unlockModel()
  const consoleErrorsBeforeShort = consoleErrors.length

  const shortError = await page.evaluate(async () => {
    const stateResponse = await fetch('/api/state?workspace=portal-frame', {
      headers: { accept: 'application/json' },
    })
    const state = await stateResponse.json()
    const document = structuredClone(state.projectDocument)
    document.members = [
      {
        id: 1,
        kind: 'frame',
        points: [
          [0, 0, 0],
          // 0.00001 m（10 µm）/ 64 段 = 1.56e-7 m < 结点容差 1e-6 m。
          // 注意：0.001 m / 64 段 = 1.56e-5 m，**大于**容差，是合法细分；
          // 门槛在长度 < 6.4e-5 m（64 × 1e-6），所以这里用真正越界的长度。
          [0.00001, 0, 0],
        ],
        sectionId: document.sections[0].id,
        materialId: document.materials[0].id,
        segments: 64,
      },
    ]
    document.supports = []
    document.patterns = []
    document.loadCases = []
    document.loadCombinations = []
    const response = await fetch('/api/solve', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ document }),
    })
    const body = await response.json().catch(() => null)
    return { status: response.status, text: JSON.stringify(body) }
  })
  expect(
    shortError.status === 422 && shortError.text.includes('segments-too-small'),
    '短构件（0.00001 m）分 64 段 → 422 可读错误 segments-too-small',
    `HTTP ${shortError.status}：${shortError.text.slice(0, 160)}`,
  )
  expect(
    shortError.text.includes('结点合并容差') || shortError.text.includes('段长'),
    '错误消息说明段长 / 结点容差，可直接照做',
  )

  /* ─────────── 6. 控制台与收尾 ─────────── */

  const unexpectedConsoleErrors = consoleErrors.filter((message, index) => {
    // 短构件用例是**故意**打 422 的：浏览器会把失败的 fetch 记成一条
    // "Failed to load resource: 422"；这是预期行为，不算控制台错误。
    if (index >= consoleErrorsBeforeShort && message.includes('422')) return false
    return true
  })
  expect(
    unexpectedConsoleErrors.length === 0,
    '控制台 0 error（短构件 422 是预期失败请求）',
    unexpectedConsoleErrors.slice(0, 3).join(' | '),
  )

  const passed = checks.filter((check) => check.pass).length
  note(`SUMMARY ${passed} / ${checks.length} 项通过`)
  if (passed !== checks.length) failed = new Error(`${checks.length - passed} 项断言失败`)
} catch (error) {
  failed = error
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    if (page !== null) await page.close()
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响验收结论。
  }
  if (child.exitCode === null) {
    child.kill('SIGTERM')
    await wait(1200)
    if (child.exitCode === null) child.kill('SIGKILL')
    note(`已停止演示服务 PID=${child.pid}`)
  }
  note(`SERVER_LOG_LINES ${serverLines.length}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`LOG ${LOG_PATH}`)
  process.exitCode = failed === null ? 0 : 1
}
