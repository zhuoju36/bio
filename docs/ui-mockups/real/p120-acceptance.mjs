/**
 * P120 真机验收：**AI 会话运行时 + 计划执行 + 三角色协作**（ADR-0039）。
 *
 * 用法（仓库根目录；默认端口 **5180**，与 5150–5189 的并行任务不冲突）：
 *
 *   node docs/ui-mockups/real/p120-acceptance.mjs
 *
 * 脚本自起服务（隔离 `/tmp/p120-ai-*` 数据目录、`AI_PROVIDER=fake` + 脚本化
 * 响应），在真 Chromium 里跑：
 *
 *  1. 流式逐字输出（同一段回复的中间态与最终态）；
 *  2. 生成中停止：1.2 s 内没有新 token；已执行的写不回滚并标注；
 *  3. running 中排队 2 条 steer + 1 条 followup：注入位置与后续 turn；
 *  4. 计划模式：产出 → reviewer 复核 → 退回（必填原因）→ 编辑 → 批准；
 *     DAG 顺序执行（读 → 写），写任务真的落到文档；
 *  5. reviewer needs_revision → 修复任务 → 第二轮通过；另一份计划失败暂停；
 *  6. 刷新恢复会话 + 「上次 turn 被中断」标注；重启进程后服务端快照仍可读。
 *
 * 日志：`p120-verify-log.txt`；截图：p120-01…06。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P120_PORT ?? 5180)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p120-ai-runtime-data'
const WORKSPACE_DIR = '/tmp/p120-ai-runtime-workspace'
const SCRIPT_PATH = '/tmp/p120-ai-runtime-fake.json'
const LOG_PATH = resolve(HERE, 'p120-verify-log.txt')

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

const PASS = JSON.stringify({ verdict: 'pass', findings: [] })
const NEEDS_REVISION = JSON.stringify({
  verdict: 'needs_revision',
  findings: [
    {
      id: 'R1',
      severity: 'high',
      problem: '改名的验收标准没有覆盖旧结果过期',
      requiredFix: '补一条"旧结果标记为过期"的验收，并再次改名',
    },
  ],
})

const planA = {
  goal: '计划A：给门式刚架改名并复核',
  assumptions: ['portal-frame 已打开'],
  risks: ['改名会让旧求解结果过期'],
  tasks: [
    {
      id: 'T1',
      title: '计划A读取',
      objective: '读取当前构件清单（计划A）',
      dependsOn: [],
      assignee: 'modeler',
      tools: ['struct.get_document'],
      writes: false,
      acceptance: [],
    },
    {
      id: 'T2',
      title: '计划A改名',
      objective: '把 3 号构件改名为 B2-P120（计划A）',
      dependsOn: ['T1'],
      assignee: 'modeler',
      tools: ['struct.update_member'],
      writes: true,
      acceptance: ['3 号构件名为 B2-P120'],
    },
  ],
  budget: { maxSteps: 20, maxMinutes: 10 },
}

const planB = {
  goal: '计划B：失败暂停演示',
  assumptions: [],
  risks: ['第二个任务会失败'],
  tasks: [
    {
      id: 'T1',
      title: '计划B读取',
      objective: '读取构件清单（计划B）',
      dependsOn: [],
      assignee: 'modeler',
      tools: ['struct.get_document'],
      writes: false,
      acceptance: [],
    },
    {
      id: 'T2',
      title: '计划B失败',
      objective: '这个任务会连续失败两次（计划B）',
      dependsOn: ['T1'],
      assignee: 'modeler',
      tools: ['struct.update_member'],
      writes: true,
      acceptance: ['这个任务永远不会成功'],
    },
  ],
  budget: { maxSteps: 20, maxMinutes: 10 },
}

const fakeScript = {
  delayMs: 8,
  chunkChars: 6,
  rules: [
    // 1. 流式逐字
    {
      match: '逐字输出测试',
      steps: [
        {
          content: '这是一段逐字输出的流式回复，用来验证每个 delta 都会及时出现。',
          chunkChars: 2,
          delayMs: 35,
        },
      ],
    },
    // 2. 生成中停止：先执行一次写，再进入永不结束的生成
    {
      match: '生成中停止',
      steps: [
        {
          delayMs: 80,
          toolCalls: [{ name: 'struct_update_member', arguments: { id: 2, member: { name: 'B1-P120-STOP' } } }],
        },
        { content: '还在生成，不会自己停……', chunkChars: 4, delayMs: 70, neverEnd: true },
      ],
    },
    // 3. 排队：第二条 steer 是第二个 step 的最后一条 user 消息
    { match: '中途补充二', steps: [{ content: '第一步完成（已收到两条中途补充）。' }] },
    {
      match: '排队演示',
      steps: [
        { delayMs: 1500, toolCalls: [{ name: 'struct_get_document', arguments: {} }] },
        { content: '第一步完成（排队演示）。' },
      ],
    },
    { match: '跟随指令', steps: [{ content: '后续 turn 完成（跟随指令）。' }] },
    // 4. 计划A：planner → 两个 modeler 任务 → 复核回路
    { role: 'planner', match: '计划A', steps: [{ content: '```json\n' + JSON.stringify(planA) + '\n```' }] },
    {
      role: 'modeler',
      match: '计划A读取',
      steps: [
        { toolCalls: [{ name: 'struct_get_document', arguments: {} }] },
        { content: '计划A读取完成：4 个构件。' },
      ],
    },
    {
      role: 'modeler',
      match: '计划A改名',
      steps: [
        {
          delayMs: 60,
          toolCalls: [{ name: 'struct_update_member', arguments: { id: 3, member: { name: 'B2-P120' } } }],
        },
        { content: '计划A改名完成：B2 → B2-P120。' },
      ],
    },
    // 5. 复核：计划复核永远 pass；结果复核第一轮 needs_revision、第二轮 pass
    { role: 'reviewer', match: '【计划复核】', steps: [{ content: PASS, delayMs: 120 }, { content: PASS, delayMs: 120 }] },
    {
      role: 'reviewer',
      match: '【结果复核】',
      steps: [
        { content: NEEDS_REVISION, delayMs: 200 },
        { content: PASS, delayMs: 200 },
      ],
    },
    {
      role: 'modeler',
      match: '【修复】',
      steps: [
        {
          delayMs: 60,
          toolCalls: [{ name: 'struct_update_member', arguments: { id: 3, member: { name: 'B2-P120-REPAIRED' } } }],
        },
        { content: '修复完成：补了验收并再次改名。' },
      ],
    },
    // 6. 计划B：第二个任务连续失败
    { role: 'planner', match: '计划B', steps: [{ content: '```json\n' + JSON.stringify(planB) + '\n```' }] },
    { role: 'modeler', match: '计划B读取', steps: [{ content: '计划B读取完成。' }] },
    {
      role: 'modeler',
      match: '计划B失败',
      steps: [{ error: '模拟上游失败：计划B任务失败', delayMs: 60 }],
    },
    // 7. 刷新中断：永不结束的生成
    {
      match: '刷新中断演示',
      steps: [{ content: '刷新中断演示的生成中……', chunkChars: 3, delayMs: 80, neverEnd: true }],
    },
  ],
  default: { content: '（fake）默认回复。' },
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

let serverLines = []
const children = []

function writeFakeScript() {
  writeFileSync(SCRIPT_PATH, JSON.stringify(fakeScript, null, 2), 'utf8')
}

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
  await page.waitForTimeout(320)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

const chatText = (page) => page.locator('.bio-ai-chat').innerText()
const chatHTML = (page) =>
  page.evaluate(() => {
    const chat = document.querySelector('.bio-ai-chat')
    if (chat === null) return ''
    return [...chat.children]
      .map((node) => `${node.className}|${node.innerText ?? node.textContent ?? ''}`)
      .join('\n')
  })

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

async function sessionId(page) {
  return page.evaluate(() => localStorage.getItem('bio-ai.session-id.v1'))
}

async function sessionEvents(page) {
  const id = await sessionId(page)
  if (id === null || id === '') return []
  const result = await api(`api/ai/session/${id}/events?after=0&limit=2000`)
  return Array.isArray(result.body?.events) ? result.body.events : []
}

async function toolCall(name, args) {
  return api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name, arguments: args }),
  })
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
  writeFakeScript()
  serverProc = startServer()

  await waitUntil(async () => {
    const status = await api('api/ai/status')
    return status.body?.configured === true && status.body?.provider === 'fake'
  }, '演示服务就绪（AI_PROVIDER=fake）', 60000)
  note('演示服务已启动：AI_PROVIDER=fake')

  // 打开 portal-frame（页面本身也会打开，这里用 HTTP 先固定住文档归属）
  const state = await api('api/state?workspace=portal-frame')
  expect(state.status === 200 && state.body?.projectDocument !== undefined, '打开工作区 portal-frame 返回完整文档')
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({
      document: state.body.projectDocument,
      mode: 'editable',
      workspace: 'portal-frame',
    }),
  })
  expect(opened.status === 200 && opened.body?.ok !== false, 'POST /api/struct/open 打开可编辑文档')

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
  // 宿主首屏可能有一次延迟刷新（profile/客户端模块加载完成后 reload）。
  // 等主框架 1.2 s 没有新导航再开始操作，否则截图可能拍到刷新后的初始页。
  await waitUntil(async () => Date.now() - lastNavigation > 1200, '页面稳定（无延迟刷新）', 20000)
  await page.waitForSelector('.bio-ai-input', { state: 'visible', timeout: 60000 })
  await waitUntil(async () => (await sessionId(page)) !== null, '会话 id 写入 localStorage', 20000)
  expect((await sessionId(page))?.startsWith('s-'), '会话已创建并持久化 sessionId')
  const statusText = await page.locator('.bio-ai-model').innerText()
  expect(statusText.includes('Fake'), '状态栏显示 Fake（测试）provider', statusText)

  /* ── ① 流式逐字 ── */
  note('── ① 流式逐字 ──')
  await submitText(page, '逐字输出测试')
  const finalStreamText = '这是一段逐字输出的流式回复，用来验证每个 delta 都会及时出现。'
  let sawPartial = false
  let partialLength = 0
  let streamingShot = false
  await waitUntil(async () => {
    const text = await chatText(page)
    const index = text.lastIndexOf('这是一段')
    if (index >= 0) {
      const fragment = text.slice(index)
      if (fragment.length > 0 && fragment.length < finalStreamText.length) {
        sawPartial = true
        partialLength = Math.max(partialLength, fragment.length)
        if (!streamingShot) {
          streamingShot = true
          expect(
            await page.locator('.bio-ai-drawer').isVisible(),
            '流式输出时会话抽屉展开（截图 p120-01 必需）',
          )
          await shot(page, 'p120-01-streaming.png')
        }
      }
      if (fragment.includes(finalStreamText)) return true
    }
    return false
  }, '流式回复完成', 20000)
  expect(sawPartial, '流式过程中出现了"部分正文"（不是一次性返回）', `最大中间长度 ${partialLength}`)
  expect((await chatText(page)).includes(finalStreamText), '最终正文完整显示')
  const eventsAfterStream = await sessionEvents(page)
  expect(
    eventsAfterStream.some((event) => event.type === 'assistant_delta' && event.data?.text?.includes('逐字输出')),
    '服务端会话记录 assistant_delta（按 step 合并）',
  )
  expect(
    eventsAfterStream.some((event) => event.type === 'step_started') &&
      eventsAfterStream.some((event) => event.type === 'step_finished'),
    'step_started / step_finished 事件成对出现',
  )

  /* ── ② 生成中停止 ── */
  note('── ② 生成中停止 ──')
  await submitText(page, '生成中停止')
  await page.waitForSelector('.bio-ai-proposal:not(.is-hidden)', { timeout: 20000 })
  expect(true, '写操作先生成提案卡（不执行）')
  await page.click('[data-act="apply"]')
  await waitChat(page, '还在生成', 20000)
  const stopRow = page.locator('.bio-ai-msg', { hasText: '还在生成' }).last()
  const beforeStop = (await stopRow.innerText()).length
  expect(beforeStop > 0, '停止前已经有增量正文', `长度 ${beforeStop}`)
  await page.click('[data-act="stop"]')
  await waitChat(page, '已停止', 20000)
  // abort 之后可能还有一小段已经到达浏览器的缓冲 delta（网络分片），
  // 先给它 400 ms 排空，再断言 1.2 s 内**不再增长**。
  await wait(400)
  const afterDrain = (await stopRow.innerText().catch(() => '')).length
  await wait(1200)
  const afterStop = (await stopRow.innerText().catch(() => '')).length
  expect(afterStop === afterDrain, '停止后 1.2 s 内没有新 token', `${afterDrain} → ${afterStop}`)
  expect(afterDrain >= beforeStop, '停止前已显示的增量保留', `${beforeStop} → ${afterDrain}`)
  const stoppedChat = await chatText(page)
  expect(stoppedChat.includes('此前 1 项修改已生效'), '界面标注"已停止；此前 1 项修改已生效"')
  expect(
    (await page.locator('[data-act="send"]').innerText()) === '发送',
    '停止后发送按钮恢复「发送」',
  )
  expect(await page.locator('.bio-ai-input').isEnabled(), '停止后输入框立即可用')
  const memberAfterStop = await toolCall('struct.get_member', { id: 2 })
  expect(
    memberAfterStop.body?.ok === true && memberAfterStop.body?.result?.member?.name === 'B1-P120-STOP',
    '已执行的写操作没有回滚（构件 2 名为 B1-P120-STOP）',
    JSON.stringify(memberAfterStop.body?.result?.member?.name ?? null),
  )
  const eventsAfterStop = await sessionEvents(page)
  expect(
    eventsAfterStop.some(
      (event) => event.type === 'tool_result' && event.data?.name === 'struct.update_member' && event.data?.ok === true,
    ),
    '会话事件记录了写工具成功',
  )
  expect(
    eventsAfterStop.some((event) => event.type === 'step_finished' && event.data?.aborted === true),
    '被中止的 step 记录 aborted=true',
  )
  await shot(page, 'p120-02-stopped.png')

  /* ── ③ 队列：2 steer + 1 followup ── */
  note('── ③ 指令队列 ──')
  await submitText(page, '排队演示')
  await page.waitForSelector('[data-act="queue-mode-default"]', { timeout: 10000 })
  await wait(300)
  await page.click('[data-act="queue-mode-default"]') // followup → steer
  await submitText(page, '中途补充一')
  await submitText(page, '中途补充二')
  await page.click('[data-act="queue-mode-default"]') // steer → followup
  await submitText(page, '跟随指令')
  await wait(300)
  await page.waitForFunction(
    () =>
      (document.querySelector('.bio-ai-queue-summary')?.textContent ?? '').includes(
        '排队 3 条（2 条下步注入 / 1 条结束后发送）',
      ),
    null,
    { timeout: 15000 },
  )
  expect(true, '队列摘要显示"排队 3 条（2 条下步注入 / 1 条结束后发送）"')
  const queueItems = await page.locator('.bio-ai-queue-item').count()
  expect(queueItems === 3, '队列条列出 3 条', `实际 ${queueItems}`)
  await shot(page, 'p120-03-queue.png')
  await waitChat(page, '第一步完成（已收到两条中途补充）。', 20000)
  expect(true, 'steer 在下一个 step 边界注入（第二步回复基于补充）')
  await waitChat(page, '后续 turn 完成（跟随指令）。', 20000)
  expect(true, 'followup 在当前 turn 结束后自动开新 turn')
  const queueOrder = await chatHTML(page)
  const steerOne = queueOrder.indexOf('（用户中途补充）中途补充一')
  const steerTwo = queueOrder.indexOf('（用户中途补充）中途补充二')
  const firstDone = queueOrder.indexOf('第一步完成（已收到两条中途补充）')
  const followupBubble = queueOrder.indexOf('跟随指令')
  expect(steerOne >= 0 && steerTwo > steerOne, '两条 steer 按提交顺序出现')
  expect(firstDone > steerTwo, 'steer 出现在第二个 step 的回复之前')
  expect(followupBubble > firstDone, 'followup 在第一步完成之后才作为新 turn 出现')
  expect((await page.locator('.bio-ai-queue-item').count()) === 0, '队列已清空')

  /* ── ④ 计划模式：产出 → 复核 → 退回 → 编辑 → 批准执行 ── */
  note('── ④ 计划模式与审批 ──')
  await waitIdle(page)
  await page.click('[data-act="plan-mode"]')
  await submitText(page, '计划A：给门式刚架改名并复核')
  await page.waitForSelector('[data-role="plan"]:not(.is-hidden)', { timeout: 20000 })
  await page.waitForFunction(
    () => (document.querySelector('.bio-ai-plan-review')?.textContent ?? '').includes('reviewer 复核：pass'),
    null,
    { timeout: 30000 },
  )
  expect(true, '计划面板出现，且 reviewer 完成了计划复核（pass）')
  expect((await page.locator('.bio-ai-plan-task').count()) === 2, '计划面板列出 2 条任务')
  expect((await page.locator('[data-act="plan-approve"]').isEnabled()) === true, '批准按钮可用')
  await shot(page, 'p120-04-plan.png')

  await page.click('[data-act="plan-return"]')
  await waitChat(page, '退回计划必须写原因', 10000)
  expect(true, '退回不写原因会被拒绝（可操作提示）')
  await page.fill('[data-role="plan-return-reason"]', '补一条"旧结果过期"的验收')
  await page.click('[data-act="plan-return"]')
  await waitChat(page, '计划已退回', 10000)
  expect(
    (await page.locator('.bio-ai-plan-status').innerText()) === '已退回',
    '退回后计划状态变为"已退回"',
  )
  await page.fill('.bio-ai-plan-goal', '计划A（用户编辑后）：改名并复核')
  await waitIdle(page)
  await page.click('[data-act="plan-approve"]')
  await waitChat(page, '计划已完成', 40000)
  expect(
    (await page.locator('.bio-ai-plan-status').innerText()) === '已完成',
    '批准并执行后计划状态变为"已完成"',
  )
  const planChat = await chatText(page)
  expect(planChat.includes('计划A读取完成'), 'DAG 第一个任务（读）执行了')
  expect(planChat.includes('计划A改名完成'), 'DAG 第二个任务（写）执行了')
  expect(planChat.includes('复核 第 1 轮：needs_revision'), '结果复核第一轮 needs_revision')
  expect(planChat.includes('复核 第 2 轮：pass'), '修复后第二轮复核 pass')
  expect(planChat.includes('修复完成：补了验收并再次改名。'), '修复任务交回 modeler 并完成')
  const memberAfterPlan = await toolCall('struct.get_member', { id: 3 })
  expect(
    memberAfterPlan.body?.result?.member?.name === 'B2-P120-REPAIRED',
    '写任务与修复任务都真实落到文档（构件 3 名为 B2-P120-REPAIRED）',
    JSON.stringify(memberAfterPlan.body?.result?.member?.name ?? null),
  )
  await shot(page, 'p120-05-review.png')

  /* ── ⑤ 计划失败暂停（不静默改计划） ── */
  note('── ⑤ 计划失败暂停 ──')
  await waitIdle(page)
  await page.click('[data-act="plan-mode"]')
  await submitText(page, '计划B失败演示')
  await page.waitForFunction(
    () => (document.querySelector('.bio-ai-plan-goal')?.value ?? '').includes('计划B'),
    null,
    { timeout: 20000 },
  )
  await page.waitForFunction(
    () => (document.querySelector('.bio-ai-plan-review')?.textContent ?? '').includes('reviewer 复核：pass'),
    null,
    { timeout: 30000 },
  )
  expect(true, '第二份计划也先经 reviewer 复核（pass）再批准')
  await waitIdle(page)
  await page.click('[data-act="plan-approve"]')
  await waitChat(page, '计划B读取完成。', 20000)
  await waitChat(page, '计划已暂停', 40000)
  expect(
    (await page.locator('.bio-ai-plan-status').innerText()) === '已暂停',
    '任务连续失败 2 次后计划暂停（不是静默改计划）',
  )
  const planEvents = await sessionEvents(page)
  const taskStatuses = planEvents
    .filter((event) => event.type === 'task_changed' && event.data?.taskId)
    .map((event) => `${event.data.taskId}:${event.data.status}`)
  expect(taskStatuses.includes('T1:done') && taskStatuses.includes('T2:failed'), '任务事件记录 T1 done / T2 failed')
  expect(taskStatuses.filter((entry) => entry === 'T2:running').length >= 2, '失败任务重试了 1 次（2 次尝试）')
  const resumeEnabled = await page.locator('[data-act="plan-resume"]').isEnabled()
  expect(resumeEnabled === true, '暂停的计划可以显式恢复（继续按钮可用）')

  /* ── ⑥ 刷新恢复 + 中断标注 ── */
  note('── ⑥ 刷新恢复 ──')
  await submitText(page, '刷新中断演示')
  await waitChat(page, '刷新中断演示的生成中', 20000)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-ai-input', { state: 'visible', timeout: 60000 })
  await waitChat(page, '上次 turn 被中断', 30000)
  expect(true, '刷新后显示"上次 turn 被中断"')
  expect((await chatText(page)).includes('刷新中断演示'), '刷新后恢复了被中断 turn 的用户消息')
  expect(
    (await page.locator('[data-role="plan"]').count()) === 1 &&
      (await page.locator('.bio-ai-plan-task').count()) === 2,
    '刷新后计划与任务状态从服务端快照恢复',
  )
  // 恢复后抽屉默认可能保持收起；点折叠条状态区展开，保证截图同时拍到
  // 消息、"上次 turn 被中断"标注与恢复的计划。
  await page.evaluate(() => document.querySelector('[data-role="assistant-state"]')?.click())
  await page.waitForSelector('.bio-ai-drawer:not(.is-hidden)', { state: 'visible', timeout: 10000 })
  expect(await page.locator('.bio-ai-drawer').isVisible(), '刷新恢复后会话抽屉展开')
  await shot(page, 'p120-06-restored.png')
  const restoredId = await sessionId(page)
  const restoredSnapshot = await api(`api/ai/session/${restoredId}`)
  expect(restoredSnapshot.body?.session?.interrupted === true, '服务端快照标记 interrupted=true')
  expect(restoredSnapshot.body?.session?.planStatus === 'paused', '服务端快照保留计划 paused 状态')

  /* ── ⑦ 重启后仍可读（原子落盘） ── */
  note('── ⑦ 进程重启后会话仍可读 ──')
  await context.close()
  await browser.close()
  browser = null
  await stopServer(serverProc)
  serverProc = startServer()
  await waitUntil(async () => {
    const status = await api('api/ai/status')
    return status.body?.configured === true
  }, '服务重启就绪', 60000)
  const afterRestart = await api(`api/ai/session/${restoredId}`)
  expect(afterRestart.status === 200, '重启后 GET /api/ai/session/:id 返回 200')
  expect(
    Array.isArray(afterRestart.body?.session?.messages) &&
      afterRestart.body.session.messages.some((message) => message.content?.includes('刷新中断演示')),
    '重启后消息快照仍包含被中断的指令',
  )
  expect(afterRestart.body?.session?.planStatus === 'paused', '重启后计划状态仍为 paused')
} catch (error) {
  note(`FAIL 未捕获异常：${error instanceof Error ? error.stack : String(error)}`)
  expect(false, '验收流程无未捕获异常', error instanceof Error ? error.message : String(error))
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
  expect(pageErrors.length === 0, '浏览器没有未捕获的页面异常', pageErrors.slice(0, 3).join(' | '))
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.slice(0, 3).join(' | '))
  expect(checks.filter((check) => !check.pass).length === 0, '所有检查项通过')

  const failed = checks.filter((check) => !check.pass)
  const summary = [
    `P120 验收：${checks.length - failed.length}/${checks.length} PASS`,
    failed.length === 0 ? '结论：PASS' : '结论：FAIL',
    '',
    ...log,
    '',
    '── 服务端日志（末尾 80 行）──',
    ...serverLines.slice(-80),
  ].join('\n')
  writeFileSync(LOG_PATH, summary + '\n', 'utf8')
  console.log(`\n${checks.length - failed.length}/${checks.length} PASS；日志 ${LOG_PATH}`)
  if (failed.length > 0) exitCode = 1
  process.exitCode = exitCode
}
