/**
 * P124 真实 provider 端到端验证：**流式 / 停止 / 队列 / 计划审批 / 三角色 / 刷新恢复**。
 *
 * 与 p120（fake provider，56/56 可复现）互补：这份跑**真的 DeepSeek**，用来
 * 暴露"模型不守 JSON 契约 / 不调工具 / 编造工具名 / 复核不收敛"这类只有真实
 * 模型才会出现的问题。真实模型有随机性，所以这里的原则是：
 *
 * - **硬断言**只钉协议与编排（流事件齐全、停止后不再增长、队列不丢、计划能
 *   解析/批准/执行、刷新能恢复）；
 * - 模型的具体措辞、verdict 第几轮通过等只**记录**（写入 evidence），不当断言。
 *
 * 用法（Key 由环境变量提供，脚本不读写任何密钥文件）：
 *
 *   set -a; . /tmp/ai-key.env; set +a
 *   node docs/ui-mockups/real/p124-real-e2e.mjs
 *
 * 没有 `DEEPSEEK_API_KEY` 时直接 SKIP（exit 0）。自起隔离服务：端口默认
 * **5499**，数据目录 `/tmp/p124-real-data`、工作区 `/tmp/p124-real-workspace`。
 * 证据：`p124-real-evidence.json`（事件/快照/检查项）+ `p124-real-evidence.txt`
 * + 截图 `p124-real-01…06-*.png`。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P124_PORT ?? 5499)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p124-real-data'
const WORKSPACE_DIR = '/tmp/p124-real-workspace'
const LOG_PATH = resolve(HERE, 'p124-real-evidence.txt')
const JSON_PATH = resolve(HERE, 'p124-real-evidence.json')

const hasKey = typeof process.env.DEEPSEEK_API_KEY === 'string' && process.env.DEEPSEEK_API_KEY !== ''
if (!hasKey) {
  console.log('SKIP p124-real-e2e：没有 DEEPSEEK_API_KEY（真实 provider 端到端验证需要密钥）。')
  console.log('用法：set -a; . /tmp/ai-key.env; set +a; node docs/ui-mockups/real/p124-real-e2e.mjs')
  process.exit(0)
}

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const record = (label, condition, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const soft = (label, detail = '') => note(`INFO ${label}${detail === '' ? '' : `：${detail}`}`)
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

async function waitUntil(run, label, timeoutMs = 180000, intervalMs = 200) {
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
  }
  // AI_PROVIDER 不设置：默认 deepseek，密钥从 DEEPSEEK_API_KEY 继承。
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
  await page.waitForTimeout(320)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

const chatText = (page) => page.locator('.bio-ai-chat').innerText()

async function waitIdle(page) {
  await page.waitForFunction(
    () => (document.querySelector('[data-act="send"]')?.textContent ?? '').trim() === '发送',
    null,
    { timeout: 180000 },
  )
}

async function submitText(page, text) {
  await page.fill('.bio-ai-input', text)
  await page.press('.bio-ai-input', 'Enter')
}

async function waitChat(page, text, timeout = 180000) {
  await page.waitForFunction(
    (wanted) => (document.querySelector('.bio-ai-chat')?.innerText ?? '').includes(wanted),
    text,
    { timeout },
  )
}

async function sessionId(page) {
  return page.evaluate(() => localStorage.getItem('bio-ai.session-id.v1'))
}

async function sessionEvents(page) {
  const id = await sessionId(page)
  if (id === null || id === '') return []
  const result = await api(`api/ai/session/${id}/events?after=0&limit=4000`)
  return Array.isArray(result.body?.events) ? result.body.events : []
}

async function sessionSnapshot(page) {
  const id = await sessionId(page)
  if (id === null || id === '') return null
  const result = await api(`api/ai/session/${id}`)
  return result.body?.session ?? null
}

async function toolCall(name, args) {
  return api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name, arguments: args }),
  })
}

const actButton = (page, act) => page.locator(`[data-act="${act}"]`)

/** 读发送/停止按钮文案（运行中 data-act 变成 stop，不能只按 send 查）。 */
const sendButtonLabel = (page) =>
  page.evaluate(() =>
    (document.querySelector('[data-act="send"], [data-act="stop"]')?.textContent ?? '').trim(),
  )

/* 会话空闲：没有在跑 turn、没有排队条目。
 *
 * 只看一次发送按钮不够：followup 在"上一个 turn 结束"到"下一个 turn 开始"之间
 * 有十几毫秒的空档，脚本在空档里提交计划请求，就会被当成 running 中的 followup
 * 入队，计划模式静默失效。这里要求"发送 + 队列为空"**连续稳定**约 0.75 s 再
 * 继续，空档不会被误判成空闲。
 *
 * 不用会话事件判断（planner / reviewer 的计划 turn 只写 turn_started，不写
 * turn_finished——那是引擎事件，客户端计划 turn 收尾走 plan_proposed），
 * 否则会永远看到"在跑"。 */
async function waitSessionIdle(page, label = '会话空闲') {
  let stable = 0
  const started = Date.now()
  while (Date.now() - started < 180000) {
    const button = await sendButtonLabel(page).catch(() => '')
    const items = await page.locator('.bio-ai-queue-item').count()
    if (button === '发送' && items === 0) {
      stable += 1
      if (stable >= 3) return
    } else {
      stable = 0
    }
    await wait(250)
  }
  throw new Error(`等待超时：${label}`)
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let browser = null
let serverProc = null
let exitCode = 0
const pageErrors = []
const consoleErrors = []
const evidence = { startedAt: new Date().toISOString(), model: null, checks: [], events: [], observations: [] }

try {
  for (const dir of [DATA_DIR, WORKSPACE_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }

  const status = await (async () => {
    serverProc = startServer()
    return waitUntil(async () => {
      const result = await api('api/ai/status')
      return result.body?.configured === true ? result.body : null
    }, '隔离服务就绪（真实 provider）', 90000)
  })()
  evidence.model = { provider: status.provider, label: status.providerLabel, model: status.model }
  note(`服务已启动：provider=${status.provider} model=${status.model}（端口 ${PORT}，独立 /tmp 数据目录）`)

  // 打开 portal-frame（与 p120 同口径；面板本身也会打开，这里先固定文档归属）
  const state = await api('api/state?workspace=portal-frame')
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({
      document: state.body.projectDocument,
      mode: 'editable',
      workspace: 'portal-frame',
    }),
  })
  record('打开工作区 portal-frame（可编辑）', state.status === 200 && opened.body?.ok !== false)

  const { chromium } = await import('/home/zhuoju36/dev/node_modules/playwright/index.mjs')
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
  await waitUntil(async () => (await sessionId(page)) !== null, '会话 id 写入 localStorage', 30000)
  record('会话已创建并持久化 sessionId', (await sessionId(page))?.startsWith('s-'))
  const modelBar = await page.locator('.bio-ai-model').innerText()
  record('状态栏显示真实 provider（DeepSeek）', /DeepSeek/i.test(modelBar), modelBar)

  /* ── ① 普通对话流式 ── */
  note('── ① 普通对话流式 ──')
  const streamPrompt = '用中文分三句话介绍：结构设计里"模型"和"结果"为什么要分开。'
  await submitText(page, streamPrompt)
  let sawPartial = false
  let partialLength = 0
  await waitUntil(async () => {
    const text = await chatText(page)
    const index = text.lastIndexOf('结构')
    if (index >= 0) {
      const fragment = text.slice(index)
      if (fragment.length > 0 && fragment.length < 400) {
        sawPartial = true
        partialLength = Math.max(partialLength, fragment.length)
      }
    }
    return (await actButton(page, 'send').innerText()) === '发送' && text.length > 0
  }, '流式回复完成', 180000)
  await waitIdle(page)
  const streamEvents = await sessionEvents(page)
  // 正文长度以**服务端事件**为准：聊天区在 finalize 的一瞬间可能还在换节点，
  // 直接量 innerText 会把"刚渲染的用户气泡"当成回复（实测 32 字符的假阴性）。
  const firstAssistantText = streamEvents.find(
    (event) => event.type === 'assistant_delta' && typeof event.data?.text === 'string',
  )?.data?.text
  record(
    '流式回复有正文（不是空回复）',
    typeof firstAssistantText === 'string' && firstAssistantText.trim().length > 0,
    `${typeof firstAssistantText === 'string' ? firstAssistantText.length : 0} 字符`,
  )
  record('流式过程中出现中间态（不是一次性返回）', sawPartial, `最大中间长度 ${partialLength}`)
  record(
    '服务端记录 start/delta/step_end/done',
    streamEvents.some((event) => event.type === 'step_started') &&
      streamEvents.some((event) => event.type === 'assistant_delta') &&
      streamEvents.some((event) => event.type === 'step_finished'),
  )
  await shot(page, 'p124-real-01-stream.png')

  /* ── ② 生成中停止 ── */
  note('── ② 生成中停止 ──')
  await submitText(page, '请写一篇 800 字左右的中文散文，主题是"结构工程师的一天"，要分段落。')
  await waitUntil(async () => {
    const text = await chatText(page)
    const index = text.lastIndexOf('工程师')
    return index >= 0 && text.length - index > 5
  }, '停止前已经出现增量正文', 180000)
  const stopRow = page.locator('.bio-ai-msg').last()
  const beforeStop = (await stopRow.innerText().catch(() => '')).length
  await actButton(page, 'stop').click()
  await waitChat(page, '已停止', 60000)
  await wait(400)
  const afterDrain = (await stopRow.innerText().catch(() => '')).length
  await wait(1200)
  const afterStop = (await stopRow.innerText().catch(() => '')).length
  record('停止前已经有增量正文', beforeStop > 0, `长度 ${beforeStop}`)
  record('停止后 1.2 s 内没有新 token', afterStop === afterDrain, `${afterDrain} → ${afterStop}`)
  record('停止后发送按钮恢复「发送」', (await actButton(page, 'send').innerText()) === '发送')
  record('停止后输入框立即可用', await page.locator('.bio-ai-input').isEnabled())
  const stopEvents = await sessionEvents(page)
  record(
    '被中止的 step 记录 aborted=true',
    stopEvents.some((event) => event.type === 'step_finished' && event.data?.aborted === true),
  )
  const member2 = await toolCall('struct.get_member', { id: 2 })
  const name2 = member2.body?.result?.member?.name ?? null
  soft('停止测试未做任何写操作（本轮没有提案）', `构件 2 名 = ${String(name2)}`)
  await shot(page, 'p124-real-02-stopped.png')

  /* ── ③ running 中排队 steer + followup ── */
  note('── ③ running 中排队 steer + followup ──')
  await waitSessionIdle(page, '下一步提交前会话空闲')
  await submitText(page, '先读取当前结构模型，然后用一句话告诉我构件总数。')
  // 立刻排队：默认 followup，先切成 steer 入队一条，再切回 followup
  const queueMode = actButton(page, 'queue-mode-default')
  await waitUntil(async () => (await queueMode.count()) > 0, '队列模式按钮出现', 60000)
  await queueMode.click()
  await submitText(page, '另外请告诉我 3 号构件的名字。')
  await queueMode.click()
  await submitText(page, '最后用一句话总结这次对话。')
  await waitUntil(async () => {
    const summary = await page.locator('.bio-ai-queue-summary').innerText().catch(() => '')
    return /排队 2 条/.test(summary) || (await actButton(page, 'send').innerText()) === '发送'
  }, '队列入队（或第一轮已结束）', 60000)
  const queueSummary = await page.locator('.bio-ai-queue-summary').innerText().catch(() => '')
  const queueItemCount = await page.locator('.bio-ai-queue-item').count()
  record('running 中提交进入队列（不是阻塞/丢弃）', queueItemCount > 0 || /排队/.test(queueSummary), queueSummary || `条数 ${queueItemCount}`)
  await shot(page, 'p124-real-03-queue.png')
  // steer 在下一个 step 注入；真实模型只有 1–2 步，来不及注入时运行时会升格成新 turn。
  // 用**会话事件**判断（不看聊天文本）：队列条目也在聊天区，按文本判断会把
  // "刚入队"误当成"已注入"，进而让下一步在 turn 还在跑时提交。
  await waitUntil(async () => {
    const events = await sessionEvents(page)
    return (
      events.some((event) => event.type === 'steer_injected') ||
      events.some((event) => event.type === 'queue_changed' && event.data?.action === 'steer_promoted')
    )
  }, 'steer 被注入或升格', 180000)
  record('steer 没有丢（注入下一个 step，或升格为新 turn）', true)
  await waitUntil(async () => {
    const events = await sessionEvents(page)
    let started = false
    for (const event of events) {
      if (event.type === 'turn_started' && event.data?.text === '最后用一句话总结这次对话。') started = true
      else if (started && event.type === 'turn_finished') return true
    }
    return false
  }, 'followup turn 开始并结束', 180000)
  await waitSessionIdle(page, '下一步提交前会话空闲')
  record('followup 在当前 turn 结束后自动开新 turn', true)
  const queueAfter = await page.locator('.bio-ai-queue-item').count()
  record('队列最终清空', queueAfter === 0, `剩余 ${queueAfter} 条`)

  /* ── ④⑤ 计划审批 + 三角色协作 ── */
  note('── ④ 计划模式：产出 → 复核 → 退回原因 → 重生成 → 批准 → DAG ──')
  await waitSessionIdle(page, '计划前会话空闲')
  await actButton(page, 'plan-mode').click()
  await submitText(page, '把门式刚架的 3 号构件改名为 B2-REAL，并用只读工具确认改名生效、其它构件未被改动。')
  await page.waitForSelector('[data-role="plan"]:not(.is-hidden)', { timeout: 240000 })
  record('计划面板出现', true)
  const planProposed = await waitUntil(async () => {
    const snapshot = await sessionSnapshot(page)
    return snapshot?.planStatus === 'proposed' ? snapshot : null
  }, '计划被服务端接受（proposed）', 240000)
  evidence.observations.push({
    stage: 'plan-proposed',
    goal: planProposed.plan?.goal,
    tasks: planProposed.plan?.tasks?.map((task) => ({
      id: task.id,
      assignee: task.assignee,
      writes: task.writes,
      tools: task.tools,
    })),
  })
  const planGoal = await page.locator('.bio-ai-plan-goal').inputValue().catch(() => '')
  const planTaskCount = await page.locator('.bio-ai-plan-task').count()
  record('计划面板显示 task 数（≥1）', planTaskCount >= 1, `${planTaskCount} 条：${planGoal.slice(0, 60)}`)
  const planIssues = await page.locator('.bio-ai-plan-issues').innerText().catch(() => '')
  record('计划没有校验问题（工具名已反解成真实名）', planIssues.trim() === '', planIssues.slice(0, 300))
  // reviewer 计划复核（JSON 模式）
  const planReview = await waitUntil(async () => {
    const text = await page.locator('.bio-ai-plan-review').innerText().catch(() => '')
    return /reviewer 复核：/.test(text) ? text : null
  }, 'reviewer 完成计划复核', 240000)
  soft('reviewer 计划复核结论', planReview.slice(0, 400))
  evidence.observations.push({ stage: 'plan-review', text: planReview.slice(0, 2000) })
  await shot(page, 'p124-real-04-plan.png')

  // 退回（必须写原因）→ 按原因重生成（真实模型重新产出计划）
  await actButton(page, 'plan-return').click()
  await waitChat(page, '退回计划必须写原因', 30000)
  record('退回不写原因会被拒绝（可操作提示）', true)
  await page.fill('[data-role="plan-return-reason"]', '验收标准里补一条：列出改名前后 name 的读回值，并说明旧结果是否过期。')
  await actButton(page, 'plan-return').click()
  await waitUntil(async () => {
    const snapshot = await sessionSnapshot(page)
    return snapshot?.planStatus === 'returned'
  }, '计划被退回', 60000)
  record('退回后服务端状态为 returned', true)
  const reviseCountBefore = (await sessionEvents(page)).filter((event) => event.type === 'step_started' && event.role === 'planner').length
  await actButton(page, 'plan-revise').click()
  await waitUntil(async () => {
    const events = await sessionEvents(page)
    return events.filter((event) => event.type === 'step_started' && event.role === 'planner').length > reviseCountBefore
  }, 'planner 收到退回原因后重生成', 240000)
  const planReviewCountBefore = (await sessionEvents(page)).filter(
    (event) => event.type === 'review_verdict' && event.data?.stage === 'plan',
  ).length
  // 只等 'proposed'：退回后状态本来就是 'returned'，把 returned 也算成功会
  // 让"还没重生成"被误判成"已经重生成"。
  await waitUntil(async () => {
    const snapshot = await sessionSnapshot(page)
    return snapshot?.planStatus === 'proposed'
  }, '重生成后计划重新提交（proposed）', 240000)
  const revisedSnapshot = await sessionSnapshot(page)
  record('重生成后服务端计划状态回到 proposed', revisedSnapshot?.planStatus === 'proposed', String(revisedSnapshot?.planStatus))
  const reviseNotice = await chatText(page)
  record('重生成请求带退回原因（不是让用户重打）', reviseNotice.includes('按退回原因重生成计划'), '')
  await waitUntil(async () => {
    const events = await sessionEvents(page)
    return (
      events.filter((event) => event.type === 'review_verdict' && event.data?.stage === 'plan').length >
      planReviewCountBefore
    )
  }, '重生成后 reviewer 再次复核', 240000)
  const revisedReview = await page.locator('.bio-ai-plan-review').innerText().catch(() => '')
  record('重生成后的计划复核结论显示在面板', /reviewer 复核：/.test(revisedReview), revisedReview.slice(0, 200))
  await shot(page, 'p124-real-05-plan-revised.png')

  // 批准并执行：DAG（含写任务）+ 结果复核回路
  const beforeMember3 = await toolCall('struct.get_member', { id: 3 })
  const nameBefore = beforeMember3.body?.result?.member?.name ?? null
  await waitSessionIdle(page, '下一步提交前会话空闲')
  await actButton(page, 'plan-approve').click()
  await waitUntil(async () => {
    const text = await chatText(page)
    return text.includes('计划已完成') || text.includes('计划已暂停') || text.includes('需要你裁决')
  }, '计划执行结束（done / paused / escalated）', 600000)
  await waitSessionIdle(page, '下一步提交前会话空闲')
  const finalSnapshot = await sessionSnapshot(page)
  const finalChat = await chatText(page)
  const finalEvents = await sessionEvents(page)
  evidence.events.push({ stage: 'plan-execute', events: finalEvents })
  evidence.observations.push({
    stage: 'plan-execute',
    planStatus: finalSnapshot?.planStatus,
    taskStatus: finalSnapshot?.taskStatus,
    planReason: finalSnapshot?.planReason,
    reviewLines: finalChat.match(/复核 第 \d+ 轮：[^\n]*/g) ?? [],
  })
  const member3 = await toolCall('struct.get_member', { id: 3 })
  const nameAfter = member3.body?.result?.member?.name ?? null
  record(
    'DAG 写任务真实落到文档（构件 3 名变化）',
    nameAfter !== null && nameAfter !== nameBefore,
    `${String(nameBefore)} → ${String(nameAfter)}`,
  )
  record('计划执行有终态（done/paused/escalated 之一）', ['done', 'paused', 'escalated'].includes(finalSnapshot?.planStatus), String(finalSnapshot?.planStatus))
  const roleEvents = finalEvents.filter((event) => event.role === 'modeler' || event.role === 'reviewer')
  record(
    '事件带 role（modeler / reviewer 各至少一条）',
    roleEvents.some((event) => event.role === 'modeler') && roleEvents.some((event) => event.role === 'reviewer'),
  )
  const verdictEvents = finalEvents.filter((event) => event.type === 'review_verdict' && event.data?.stage === 'result')
  soft('结果复核 verdict 序列', JSON.stringify(verdictEvents.map((event) => event.data?.verdict)))
  const reviewLines = finalChat.match(/复核 第 \d+ 轮：[^\n]*/g) ?? []
  soft('界面结果复核行', reviewLines.join(' | '))
  if (finalSnapshot?.planStatus === 'done') {
    record('计划最终完成（reviewer 通过）', true)
  } else {
    record('计划没有静默结束（paused/escalated 有原因）', typeof finalSnapshot?.planReason === 'string' && finalSnapshot.planReason !== '', String(finalSnapshot?.planReason))
  }
  await shot(page, 'p124-real-06-executed.png')

  /* ── ⑥ 刷新恢复会话 ── */
  note('── ⑥ 刷新恢复会话 ──')
  await waitSessionIdle(page, '下一步提交前会话空闲')
  // 刷新测试要的是"turn 正在跑时硬中断"。真实模型回答 400 字只要 3 s 左右，
  // 用事件/轮询判断"已经开始"再刷新，很可能等它跑完（那就不是中断了）。
  // 这里提交后**固定等 500 ms**（足够 turn_started 落盘、又远短于一次长回答），
  // 再检查按钮仍是「停止」并立刻刷新。
  const refreshPrompt =
    '请用 800 字左右详细说明结构模型里"荷载样式"和"荷载"的区别，分段落，不要用列表。'
  await submitText(page, refreshPrompt)
  await wait(500)
  record('刷新前 turn 正在生成（发送按钮为「停止」）', (await sendButtonLabel(page)) === '停止')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-ai-input', { state: 'visible', timeout: 60000 })
  await waitChat(page, '上次 turn 被中断', 120000)
  record('刷新后显示"上次 turn 被中断"', true)
  record('刷新后恢复被中断 turn 的用户消息', (await chatText(page)).includes('荷载样式'))
  const restoredSnapshot = await sessionSnapshot(page)
  record('服务端快照标记 interrupted=true', restoredSnapshot?.interrupted === true, String(restoredSnapshot?.interrupted))
  record(
    '刷新后恢复计划与任务状态',
    (await page.locator('[data-role="plan"]').count()) === 1,
    `planStatus=${String(restoredSnapshot?.planStatus)}`,
  )
  await shot(page, 'p124-real-07-restored.png')

  evidence.finalSession = finalSnapshot
  evidence.sessionId = await sessionId(page)
} catch (error) {
  note(`FAIL 未捕获异常：${error instanceof Error ? error.stack : String(error)}`)
  record('端到端流程无未捕获异常', false, error instanceof Error ? error.message : String(error))
  exitCode = 1
} finally {
  if (browser !== null) {
    try {
      await browser.close()
    } catch {
      // 已关闭
    }
  }
  await stopServer(serverProc)
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGKILL')
  }

  const unexpectedConsole = consoleErrors.filter(
    (line) => !/Failed to fetch|net::ERR|ERR_ABORTED|The operation was aborted|AbortError/i.test(line),
  )
  record('浏览器没有未捕获的页面异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
  record('浏览器控制台 0 非预期 error', unexpectedConsole.length === 0, unexpectedConsole.slice(0, 3).join(' | '))

  evidence.checks = checks
  evidence.consoleErrors = unexpectedConsole
  evidence.pageErrors = pageErrors
  evidence.finishedAt = new Date().toISOString()
  writeFileSync(JSON_PATH, JSON.stringify(evidence, null, 2), 'utf8')
  const failed = checks.filter((check) => !check.pass)
  const summary = [
    `P124 真实 provider e2e：${checks.length - failed.length}/${checks.length} PASS`,
    failed.length === 0 ? '结论：PASS' : '结论：FAIL',
    `模型：${evidence.model?.label ?? '?'} / ${evidence.model?.model ?? '?'}`,
    '',
    ...log,
    '',
    '── 服务端日志（末尾 60 行）──',
    ...serverLines.slice(-60),
  ].join('\n')
  writeFileSync(LOG_PATH, summary + '\n', 'utf8')
  console.log(`\n${checks.length - failed.length}/${checks.length} PASS；证据 ${LOG_PATH}`)
  if (failed.length > 0) exitCode = 1
  process.exitCode = exitCode
}
