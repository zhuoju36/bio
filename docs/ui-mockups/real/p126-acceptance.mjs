/**
 * P126 真机验收：**AI 工具使用手册按需查阅**（P7.6，ADR-0044）。
 *
 * 用法（仓库根目录；默认端口 **5186**，错开 p120 的 5180 / p125 的 5185）：
 *
 *   node docs/ui-mockups/real/p126-acceptance.mjs
 *
 * 脚本自起隔离服务（`/tmp/p126-ai-manual-*` 数据目录、`AI_PROVIDER=fake` 脚本化
 * provider），在真 Chromium 里跑三条口令：
 *
 *  1. “整体移动模型怎么做” → 模型先 `help.get('geometry-move')`（工具行显示
 *     “已加载手册「几何移动」”），再调 `struct.translate_members` 生成提案 →
 *     应用后 4 根构件整体 +1 m、结果过期 → 一步撤销恢复；
 *  2. “结果为什么过期” → 先 `help.get('analysis-results')`，再按手册解释
 *     inputHash 与“过期不返回旧值”；只读，不改文档；
 *  3. “有哪些手册主题” → `help.list` 展示主题清单。
 *
 * 另外用 `/api/tools`、`/api/tools/call` 直接钉住：help.* 工具在工具表里是
 * read/server、help.list 主题数正确、help.get 返回真实 markdown、未知主题是
 * 可操作错误（列相近主题）。
 *
 * 日志：`p126-verify-log.txt`；截图：p126-01…04。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P126_PORT ?? 5186)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p126-ai-manual-data'
const WORKSPACE_DIR = '/tmp/p126-ai-manual-workspace'
const SCRIPT_PATH = '/tmp/p126-ai-manual-fake.json'
const LOG_PATH = resolve(HERE, 'p126-verify-log.txt')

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

async function waitUntil(run, label, timeoutMs = 30000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面重绘中
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── 假 provider 脚本 ─────────────────────────── */

/**
 * 三条口令各自独立消费步骤游标：同一段用户文本再次出现时继续往后走，所以
 * “先 help.get、再 translate_members、最后正文”可以写在一条规则里。
 */
const fakeScript = {
  delayMs: 6,
  rules: [
    {
      match: '整体移动模型怎么做',
      steps: [
        { toolCalls: [{ name: 'help_get', arguments: { topic: 'geometry-move' } }] },
        {
          toolCalls: [
            { name: 'struct_translate_members', arguments: { dx: 0, dy: 0, dz: 1 } },
          ],
        },
        {
          content:
            '手册（geometry-move）建议：整体平移用 struct.translate_members 并省略 ids，' +
            '连接与孤立锚点会一起平移；已按此生成提案，请确认后应用。',
        },
      ],
    },
    {
      match: '结果为什么过期',
      steps: [
        { toolCalls: [{ name: 'help_get', arguments: { topic: 'analysis-results' } }] },
        {
          content:
            '结果不入文档，按 inputHash 绑定：任何影响求解的字段变化都会让 hash 变、旧结果过期；' +
            '过期时 struct.query_result 只报 stale=true，不返回旧数值，需重新 struct.run。',
        },
      ],
    },
    {
      match: '有哪些手册主题',
      steps: [
        { toolCalls: [{ name: 'help_list', arguments: {} }] },
        { content: '上面就是 help.list 返回的可用手册主题；参数仍以各工具 schema 为准。' },
      ],
    },
  ],
  default: { content: '（fake）默认回复：本脚本只覆盖 P7.6 的三条口令。' },
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

const serverLines = []
const children = []

function startServer() {
  const env = {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    BIO_PROFILE: 'struct',
    FEMRS_MODULE,
    AI_PROVIDER: 'fake',
    AI_FAKE_SCRIPT: SCRIPT_PATH,
  }
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(proc)
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
  })
  return proc
}

async function stopServer(proc) {
  if (proc === null || proc === undefined || proc.exitCode !== null) return
  proc.kill('SIGTERM')
  const exited = await Promise.race([
    new Promise((resolvePromise) => proc.once('exit', () => resolvePromise(true))),
    wait(8000).then(() => false),
  ])
  if (!exited) {
    proc.kill('SIGKILL')
    await new Promise((resolvePromise) => proc.once('exit', resolvePromise))
  }
}

async function api(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    ...options,
  })
  const text = await response.text()
  let body = null
  try {
    body = text === '' ? null : JSON.parse(text)
  } catch {
    body = null
  }
  return { status: response.status, body, text }
}

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

async function shot(page, name) {
  await page.waitForTimeout(360)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

async function waitIdle(page) {
  await page.waitForFunction(
    () => (document.querySelector('[data-act="send"]')?.textContent ?? '').trim() === '发送',
    null,
    { timeout: 30000 },
  )
}

async function submitText(page, text) {
  await page.fill('.bio-ai-input', text)
  await page.press('.bio-ai-input', 'Enter')
}

async function waitChat(page, text, timeout = 20000) {
  await page.waitForFunction(
    (wanted) => (document.querySelector('.bio-ai-chat')?.innerText ?? '').includes(wanted),
    text,
    { timeout },
  )
}

async function proposalCard(page) {
  const card = page.locator('.bio-ai-proposal:not(.is-hidden)')
  await card.waitFor({ state: 'visible', timeout: 20000 })
  return card.innerText()
}

async function applyProposal(page) {
  await page.click('[data-act="apply"]')
  await waitIdle(page)
}

const stateDocument = async () => (await api('api/struct/state')).body
// `/api/struct/state.document` 是 v7：坐标从 `joints` 读，不经过迁移投影。
const membersOf = (state) => {
  const document = state?.document
  if (document === undefined || document === null) return []
  const coords = new Map((document.joints ?? []).map((joint) => [joint.id, joint.coords]))
  return (document.members ?? []).map((member) => ({
    ...member,
    points: (member.joints ?? []).map((id) => coords.get(id)),
  }))
}
const zPlus = (member, delta) =>
  member.points.map((point) => [point[0], point[1], point[2] + delta])

/** 工具行（`.bio-ai-tool`）的消息文本；同名工具可能被调用多次，拼起来断言。 */
async function toolRowText(page, name) {
  const rows = page.locator('.bio-ai-tool').filter({ hasText: name })
  const count = await rows.count()
  const texts = []
  for (let index = 0; index < count; index += 1) texts.push(await rows.nth(index).innerText())
  return texts.join('\n')
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let browser = null
let serverProc = null
let exitCode = 0
const pageErrors = []
const consoleErrors = []

try {
  for (const dir of [DATA_DIR, WORKSPACE_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(SCRIPT_PATH, JSON.stringify(fakeScript, null, 2), 'utf8')
  serverProc = startServer()

  await waitUntil(async () => {
    const status = await api('api/ai/status')
    return status.body?.configured === true && status.body?.provider === 'fake'
  }, '演示服务就绪（AI_PROVIDER=fake）', 60000)
  note('演示服务已启动：AI_PROVIDER=fake')

  /* ── 0. 工具表与手册 API（不依赖浏览器） ── */
  const status = await api('api/ai/status')
  expect(status.status === 200, 'GET /api/ai/status 返回 200', `HTTP ${status.status}`)
  expect(status.body?.manualTopics === 16, 'AI 状态带 manualTopics=16（服务端读 docs/ai-tools）', String(status.body?.manualTopics))

  const toolTable = await api('api/tools')
  expect(toolTable.status === 200 && toolTable.body?.ok === true, 'GET /api/tools 返回工具表')
  const listed = Array.isArray(toolTable.body?.tools) ? toolTable.body.tools : []
  const helpList = listed.find((tool) => tool.name === 'help.list')
  const helpGet = listed.find((tool) => tool.name === 'help.get')
  expect(helpList !== undefined, '工具表包含 help.list')
  expect(helpGet !== undefined, '工具表包含 help.get')
  expect(helpList?.impact === 'read' && helpGet?.impact === 'read', 'help.* 在工具表里是 read', JSON.stringify({ list: helpList?.impact, get: helpGet?.impact }))
  expect(helpList?.owner === 'help' && helpGet?.owner === 'help', 'help.* 的 owner=help')
  expect(listed.some((tool) => tool.name === 'struct.translate_members'), '工具表包含 struct.translate_members')
  // P7.9 起多 struct.rotate_members（23 → 24）、P7.10 起多 struct.copy_members /
  // struct.array_members（24 → 26）、P7.11 起多 struct.mirror_copy（26 → 27）：
  // 这行的意义是"新增工具必须同步手册与验收"，不是钉死数字；改工具表时两处一起改。
  expect(listed.some((tool) => tool.name === 'struct.rotate_members'), '工具表包含 struct.rotate_members')
  expect(listed.some((tool) => tool.name === 'struct.copy_members'), '工具表包含 struct.copy_members')
  expect(listed.some((tool) => tool.name === 'struct.array_members'), '工具表包含 struct.array_members')
  // P6.6 起多 struct.add_span_point_load、P7.11 起多 struct.mirror_copy（26 → 27 → 28）。
  // 这行钉的是"新增工具必须同步手册与验收"，改工具表时两处一起改。
  expect(listed.some((tool) => tool.name === 'struct.mirror_copy'), '工具表包含 struct.mirror_copy')
  expect(listed.some((tool) => tool.name === 'struct.add_span_point_load'), '工具表包含 struct.add_span_point_load')
  expect(listed.filter((tool) => tool.name.startsWith('struct.')).length === 75, '工具表有 75 个 struct 工具（P28x 后又新增；改工具表时同步手册与验收）', String(listed.filter((tool) => tool.name.startsWith('struct.')).length))

  const listCall = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'help.list', arguments: {} }),
  })
  expect(listCall.status === 200 && listCall.body?.ok === true, 'help.list 只读调用成功')
  const topics = listCall.body?.result?.topics ?? []
  expect(listCall.body?.result?.total === 16, 'help.list 报告 16 个主题（含三维 CAD）', String(listCall.body?.result?.total))
  expect(topics.some((topic) => topic.id === 'geometry-move'), '主题含 geometry-move')
  expect(topics.some((topic) => topic.id === 'analysis-results'), '主题含 analysis-results')
  expect(
    JSON.stringify(topics.map((topic) => topic.id)) ===
      JSON.stringify([...topics.map((topic) => topic.id)].sort()),
    'help.list 主题按 id 升序',
  )
  expect(typeof topics[0]?.summary === 'string' && topics[0].summary !== '', 'help.list 每条带一句话摘要', String(topics[0]?.summary).slice(0, 40))

  const filteredList = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'help.list', arguments: { query: 'geometry' } }),
  })
  expect(
    filteredList.body?.result?.total === 16 && filteredList.body?.result?.topics?.length === 2,
    'help.list 的 query 过滤只收窄结果、total 不变',
    JSON.stringify({ total: filteredList.body?.result?.total, shown: filteredList.body?.result?.topics?.length }),
  )

  const geometryManual = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'help.get', arguments: { topic: 'geometry-move' } }),
  })
  expect(geometryManual.status === 200 && geometryManual.body?.ok === true, 'help.get(geometry-move) 调用成功')
  const geometryMarkdown = geometryManual.body?.result?.markdown ?? ''
  expect(/struct\.translate_members/.test(geometryMarkdown), 'geometry-move 手册提到 translate_members')
  expect(/struct\.move_joint/.test(geometryMarkdown), 'geometry-move 手册提到 move_joint')
  expect(/参数以工具 schema 为准/.test(geometryManual.body?.result?.note ?? ''), 'help.get 带“参数以 schema 为准”提醒')
  expect(geometryManual.body?.result?.truncated === false, '常规主题不截断')
  expect(geometryMarkdown.length > 500, 'geometry-move 返回真实 markdown（非占位）', `${geometryMarkdown.length} 字符`)

  const analysisManual = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'help.get', arguments: { topic: 'analysis-results' } }),
  })
  expect(/inputHash/.test(analysisManual.body?.result?.markdown ?? ''), 'analysis-results 手册解释 inputHash')

  const unknownManual = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'help.get', arguments: { topic: 'geometry-mov' } }),
  })
  expect(unknownManual.status === 200 && unknownManual.body?.ok === false, '未知主题是领域错误（200 + ok:false）')
  expect(/相近主题：geometry-move/.test(unknownManual.body?.error?.message ?? ''), '未知主题列出相近主题', String(unknownManual.body?.error?.message).slice(0, 80))

  const missingArg = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'help.get', arguments: {} }),
  })
  expect(missingArg.status === 200 && missingArg.body?.ok === false, 'help.get 缺 topic 被参数校验拒绝')
  expect(/topic/.test(JSON.stringify(missingArg.body?.error?.issues ?? [])), '缺参错误点名 topic', JSON.stringify(missingArg.body?.error?.issues))

  /* ── 0b. 打开 portal-frame 并求解（结果过期检查的基线） ── */
  const state = await api('api/state?workspace=portal-frame')
  expect(state.status === 200 && state.body?.projectDocument !== undefined, '打开 portal-frame 返回完整文档')
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({
      document: state.body.projectDocument,
      mode: 'editable',
      workspace: 'portal-frame',
    }),
  })
  expect(opened.status === 200 && opened.body?.ok !== false, 'POST /api/struct/open 打开可编辑文档')
  const solved = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: 'portal-frame' }),
  })
  expect(solved.status === 200, 'POST /api/solve 求解成功', `HTTP ${solved.status}`)
  const afterSolve = await stateDocument()
  expect(afterSolve?.run !== undefined && afterSolve?.stale === false, '求解后有有效结果作为基线')
  const solvedInputHash = afterSolve?.run?.inputHash

  const manualCallState = await stateDocument()
  expect(manualCallState?.run?.inputHash === solvedInputHash, 'help.* 只读调用不改文档 / 结果', String(manualCallState?.run?.inputHash))

  /* ── 浏览器：打开 AI 面板 ── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  let lastNavigation = Date.now()
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) lastNavigation = Date.now()
  })
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('.bio-ai-input', { state: 'visible', timeout: 60000 })
  await waitUntil(async () => Date.now() - lastNavigation > 1200, '页面稳定（无延迟刷新）', 20000)
  await page.waitForSelector('.bio-ai-input', { state: 'visible', timeout: 60000 })
  await waitUntil(async () => (await page.evaluate(() => localStorage.getItem('bio.ai.session.struct'))) !== null, '会话已创建', 20000)
  expect((await page.locator('.bio-ai-model').innerText()).includes('Fake'), '状态栏显示 Fake（测试）provider')

  // 页面首次加载会重新打开工作区文档（结果缓存随之清空）。在页面稳定后补一次
  // 求解，让“移动 → 结果过期”有可观察基线。
  const preSolve = await stateDocument()
  if (preSolve?.run === undefined) {
    const solvedAgain = await api('api/solve', {
      method: 'POST',
      body: JSON.stringify({ workspace: 'portal-frame' }),
    })
    expect(solvedAgain.status === 200, '页面加载后重新求解成功（结果过期基线）', `HTTP ${solvedAgain.status}`)
  }
  const solvedBaseline = await stateDocument()
  expect(solvedBaseline?.run !== undefined && solvedBaseline?.stale === false, '浏览器会话里有有效结果作为基线')
  // P104 的自动锁只在客户端自己发起求解后发生；本脚本基线求解走 HTTP
  // `/api/solve`，直接确保未锁即可（解锁只改会话锁、不删结果）。
  expect((await stateDocument())?.locked !== true, 'HTTP 求解后会话未锁（无需自动锁）')
  const unlockedForEdit = await api('api/struct/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: false }),
  })
  expect(unlockedForEdit.status === 200 && unlockedForEdit.body?.locked === false, '解锁模型以进行 AI 写入')
  await waitUntil(async () => (await stateDocument())?.locked === false, '服务端锁已解除', 10000)

  /* ── ① 整体移动模型怎么做：先 help.get，再 translate_members ── */
  note('── ① “整体移动模型怎么做” → help.get → translate_members ──')
  const beforeTranslate = await stateDocument()
  const beforeMembers = structuredClone(membersOf(beforeTranslate))

  await submitText(page, '整体移动模型怎么做')
  // 第一个工具行必须是 help.get，且消息来自手册内容（短句），不是模型编的。
  await waitUntil(async () => (await toolRowText(page, 'help.get')).includes('已加载手册'), 'help.get 工具行出现', 20000)
  const helpRow = await toolRowText(page, 'help.get')
  expect(/已加载手册「几何移动/.test(helpRow), 'help.get 工具行显示已加载 geometry-move', helpRow.split('\n')[0]?.slice(0, 80))
  expect(/只读/.test(helpRow), 'help.get 标记为只读工具', helpRow.slice(0, 120))
  const cardTranslate = await proposalCard(page)
  expect(/整体模型|平移/.test(cardTranslate), '第二条调用生成 translate_members 提案', cardTranslate.split('\n').slice(0, 2).join(' / '))
  expect(/个构件/.test(cardTranslate), '提案卡显示受影响构件数')
  expect(/一步撤销/.test(cardTranslate), '提案卡说明一步撤销')
  expect(/过期/.test(cardTranslate), '提案卡说明旧结果过期')
  // 工具行在对话区、提案卡在另一个容器，DOM 顺序不可比。改看**服务端会话事件**：
  // help.get 与 translate_members 的 tool_result 事件按发生顺序落盘，倒序就是先写后查。
  const sessionId = await page.evaluate(() => localStorage.getItem('bio.ai.session.struct'))
  expect(typeof sessionId === 'string' && sessionId !== '', '浏览器会话 id 可读', String(sessionId))
  await shot(page, 'p126-01-help-get.png')

  await applyProposal(page)
  await waitChat(page, '请确认后应用', 20000)
  const callOrder = await waitUntil(async () => {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    const pageEvents = await api(
      `api/ai/session/${encodeURIComponent(sessionId)}/events?after=0&limit=500`,
    )
    const toolEvents = (pageEvents.body?.events ?? []).filter((event) => event?.type === 'tool_result')
    const helpIndex = toolEvents.findIndex((event) => event?.data?.name === 'help.get')
    const translateIndex = toolEvents.findIndex(
      (event) => event?.data?.name === 'struct.translate_members',
    )
    if (helpIndex < 0 || translateIndex < 0) return undefined
    return { helpIndex, translateIndex, helpMessage: toolEvents[helpIndex]?.data?.message ?? '' }
  }, '会话事件里有 help.get 与 translate_members 的执行记录', 20000)
  expect(callOrder.helpIndex < callOrder.translateIndex, 'help.get 在 translate_members 之前（先查手册再写）')
  expect(/已加载手册「几何移动/.test(callOrder.helpMessage), 'help.get 的执行记录来自手册正文')

  const afterTranslate = await stateDocument()
  const translated = membersOf(afterTranslate)
  let allZPlusOne = translated.length === beforeMembers.length
  for (let index = 0; index < translated.length; index += 1) {
    if (JSON.stringify(translated[index]?.points) !== JSON.stringify(zPlus(beforeMembers[index], 1))) {
      allZPlusOne = false
    }
  }
  expect(allZPlusOne, '应用后 4 根构件整体 +1 m', JSON.stringify(translated[0]?.points))
  expect(afterTranslate?.stale === true, '整体平移后结果标记过期')
  expect(afterTranslate?.run === undefined, '整体平移后旧结果不再随快照下发')
  expect(afterTranslate?.history?.undoLabel === '整体平移模型', '历史栈顶标签 = 整体平移模型', String(afterTranslate?.history?.undoLabel))
  expect(/过期/.test(await page.locator('body').innerText()), '界面显示结果过期提示')
  expect(/geometry-move/.test(await page.locator('.bio-ai-chat').innerText()), '回复提到依据的手册主题 geometry-move')
  await shot(page, 'p126-02-translate-applied.png')

  const undoneTranslate = await api('api/struct/undo', {
    method: 'POST',
    body: '{}',
  })
  expect(undoneTranslate.status === 200 && undoneTranslate.body?.ok === true, '一步撤销整体平移成功')
  const afterUndo = await stateDocument()
  expect(
    JSON.stringify(membersOf(afterUndo)) === JSON.stringify(beforeMembers),
    '撤销后构件几何逐字段回到平移前',
  )

  // 为问题 ② 重新造一份有效结果（撤销后旧结果不会自动回来）。
  const solvedForAnalysis = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: 'portal-frame' }),
  })
  expect(solvedForAnalysis.status === 200, '问题 ② 前重新求解成功')
  await waitUntil(async () => (await stateDocument())?.run !== undefined, '重新求解后有结果', 10000)

  /* ── ② 结果为什么过期：查 analysis-results 并解释 inputHash ── */
  note('── ② “结果为什么过期” → help.get(analysis-results) ──')
  const beforeExplain = await stateDocument()
  await submitText(page, '结果为什么过期')
  await waitChat(page, 'inputHash', 20000)
  await waitIdle(page)
  const analysisRow = await toolRowText(page, 'help.get')
  expect(/分析与结果/.test(analysisRow), '第二次 help.get 加载 analysis-results', analysisRow.split('\n')[0]?.slice(0, 80))
  const explainText = await page.locator('.bio-ai-chat').innerText()
  expect(/inputHash/.test(explainText), '回复解释 inputHash')
  expect(/过期/.test(explainText), '回复解释过期')
  expect(/stale/.test(explainText), '回复提到 stale=true 不返回旧值')
  const afterExplain = await stateDocument()
  expect(
    JSON.stringify(membersOf(afterExplain)) === JSON.stringify(membersOf(beforeExplain)),
    '问题 ② 只读，不改文档',
  )
  expect(afterExplain?.run?.inputHash === beforeExplain?.run?.inputHash, '问题 ② 不改变结果 inputHash')
  await shot(page, 'p126-03-analysis-help.png')

  /* ── ③ help.list 展示主题清单 ── */
  note('── ③ “有哪些手册主题” → help.list ──')
  await submitText(page, '有哪些手册主题')
  await waitChat(page, '可用手册主题', 20000)
  await waitIdle(page)
  const listRow = await toolRowText(page, 'help.list')
  expect(listRow.includes('geometry-move'), 'help.list 工具行列出 geometry-move')
  expect(listRow.includes('analysis-results'), 'help.list 工具行列出 analysis-results')
  expect(listRow.includes('errors-troubleshooting'), 'help.list 工具行列出 errors-troubleshooting')
  expect(/可用手册主题 10\/10 篇/.test(listRow), 'help.list 展示 10/10 篇主题', listRow.split('\n')[0]?.slice(0, 80))
  await shot(page, 'p126-04-help-list.png')

  /* ── 收尾：控制台 / 服务端错误 ── */
  expect(pageErrors.length === 0, '页面无未捕获异常', pageErrors.slice(0, 2).join(' | '))
  expect(consoleErrors.length === 0, '控制台 0 条非预期 error', consoleErrors.slice(0, 3).join(' | '))
  const serverErrors = serverLines.filter(
    (line) => /\[stderr\]/.test(line) || /Unhandled|TypeError|ReferenceError/.test(line),
  )
  expect(serverErrors.length === 0, '服务端日志无未处理异常', serverErrors.slice(0, 2).join(' | '))
} catch (error) {
  note(`FAIL 未捕获异常：${error instanceof Error ? error.stack : String(error)}`)
  expect(false, '验收脚本无未捕获异常', error instanceof Error ? error.message : String(error))
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论
  }
  await stopServer(serverProc)
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGKILL')
  }
  const failed = checks.filter((check) => !check.pass)
  note(`\nP126 验收：${checks.length - failed.length}/${checks.length} PASS`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    exitCode = 1
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
