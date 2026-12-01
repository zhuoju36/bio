/**
 * P323 真机验收：AI 并发 / 历史 / 撤销。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p323-acceptance.mjs
 *
 * 自起演示服务（端口 5398，隔离 /tmp/p323-arch-*，BIO_PROFILE=arch-scheme），
 * 用 NDJSON 假模型跑真实客户端编排，覆盖：
 *  ① 停止中途：写操作已落地、停止提示如实；停止后的历史里 assistant.tool_calls
 *     与 role:'tool' 仍逐条配对（下一轮请求不会 400），可以继续对话；
 *  ② 并发停止：运行中提交进 followup 队列，followup 自动启动后点 `/stop` 仍能
 *     中止在途请求；停止后再发一条能正常得到回复（busy/abort 没被误清）；
 *  ③ 计划互斥：计划批准按钮被连点两次，只执行一个 DAG（写只落一次），
 *     计划执行完出现「撤销本轮」并能一键回退；
 *  ④ 撤销按钮绑定 turnId：新 turn 开始后旧按钮禁用为「已过期」；
 *  ⑤ compact：等语义摘要期间再次 `/compact` 明确给出「已有压缩在进行」；
 *     压缩完成占用下降、有语义摘要标注；二次压缩不丢旧摘要（后续 prompt 里
 *     两段摘要都在）。
 *
 * 断言 ≥20；0 pageerror / 0 非预期 console error / 0 原生 dialog。
 * 日志写 p323-verify-log.txt（本文件同目录）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P323_PORT ?? 5398)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p323-arch-data'
const WORKSPACE_DIR = '/tmp/p323-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p323-verify-log.txt')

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
      const state = await requestJson('/api/geo/state')
      if (state.status === 200) return state.json
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

/**
 * 供应商协议层面的配对校验：assistant.tool_calls 的每个 id 都必须在**同一份
 * 请求历史**里有 role:'tool' 响应。真实供应商遇到缺口会 400，这里提前判失败。
 */
function pairingIssue(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let index = 0; index < list.length; index += 1) {
    const message = list[index]
    if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue
    for (const call of message.tool_calls) {
      const matched = list
        .slice(index + 1)
        .some((candidate) => candidate?.role === 'tool' && candidate.tool_call_id === call.id)
      if (!matched) return `tool_call ${call.id} 缺少配对的 role:'tool' 响应`
    }
  }
  return null
}

const ndjson = (events) => `${events.map((event) => JSON.stringify(event)).join('\n')}\n`

function textReply(text) {
  return ndjson([
    { type: 'delta', text },
    {
      type: 'done',
      message: { role: 'assistant', content: text },
      finishReason: 'stop',
    },
  ])
}

function toolCallsReply(calls) {
  const toolCalls = calls.map((call, index) => ({
    id: `call_${call.id ?? index}`,
    type: 'function',
    function: {
      name: call.name,
      arguments: JSON.stringify(call.args ?? {}),
    },
  }))
  return ndjson([
    ...toolCalls.map((call) => ({
      type: 'tool_call',
      id: call.id,
      name: call.function.name,
      arguments: call.function.arguments,
    })),
    {
      type: 'done',
      message: { role: 'assistant', content: null, tool_calls: toolCalls },
      finishReason: 'tool_calls',
    },
  ])
}

function installFakeModel(page, state) {
  page.route('**/api/ai/status', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        configured: true,
        provider: 'deepseek',
        providerLabel: 'DeepSeek',
        model: 'fake-model',
      }),
    })
  })
  page.route('**/api/ai/chat/stream', async (route) => {
    let payload = {}
    try {
      payload = JSON.parse(route.request().postData() ?? '{}')
    } catch {
      payload = {}
    }
    const messages = Array.isArray(payload.messages) ? payload.messages : []
    const system = String(messages.find((message) => message?.role === 'system')?.content ?? '')
    const lastUser = [...messages].reverse().find((message) => message?.role === 'user')
    const userText = typeof lastUser?.content === 'string' ? lastUser.content : ''
    const last = messages.at(-1)

    // `/compact` 的语义摘要请求：系统提示固定为压缩助手（P273 语义压缩路径）。
    if (system.includes('上下文压缩助手')) {
      state.compactCalls += 1
      const sequence = state.compactCalls
      if (state.compactDelayMs > 0) await wait(state.compactDelayMs)
      try {
        await route.fulfill({
          status: 200,
          contentType: 'application/x-ndjson',
          body: textReply(`压缩摘要 ${sequence}：保留 H400x200 与 DEAD。`),
        })
      } catch {
        // 客户端可能在摘要回来前已经取消（例如并发压缩被拒绝），忽略。
      }
      return
    }

    state.calls += 1
    state.requests.push(payload)
    const role = payload.role

    if (role === 'planner') {
      await route.fulfill({
        status: 200,
        contentType: 'application/x-ndjson',
        body: textReply('```json\n' + JSON.stringify(state.planDoc) + '\n```'),
      })
      return
    }
    if (role === 'reviewer') {
      await route.fulfill({
        status: 200,
        contentType: 'application/x-ndjson',
        body: textReply(JSON.stringify({ verdict: 'pass', findings: [] })),
      })
      return
    }
    if (role === 'modeler') {
      state.modelerCalls += 1
      if (state.modelerDelayMs > 0) await wait(state.modelerDelayMs)
      const body = last?.role === 'tool' ? textReply('任务完成。') : toolCallsReply([{ name: 'cad_create_point', args: { point: [7, 0, 0] } }])
      await route.fulfill({ status: 200, contentType: 'application/x-ndjson', body })
      return
    }

    // 普通对话：先按计划回 tool_calls，收到 tool 结果后再回 final text。
    if (Array.isArray(state.plan) && state.plan.length > 0 && last?.role !== 'tool') {
      const calls = state.plan.map((item, index) => ({ ...item, id: `plan_${state.calls}_${index}` }))
      await route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: toolCallsReply(calls) })
      return
    }
    if (userText.includes('followup 慢')) state.followupStarted = true
    if (state.delayFinalMs > 0) await wait(state.delayFinalMs)
    const text = `收到：${userText.slice(0, 80)}`
    try {
      await route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: textReply(text) })
    } catch {
      // 客户端中止（/stop）后 fulfill 可能失败，这正是停止生效的证明。
      state.abortedReply = true
    }
  })
}

let browser = null
let page = null
let server = null
let fatal = null
const nativeDialogs = []
const modelState = {
  calls: 0,
  requests: [],
  plan: [],
  planDoc: null,
  finalText: '',
  delayFinalMs: 0,
  modelerDelayMs: 0,
  modelerCalls: 0,
  compactDelayMs: 0,
  compactCalls: 0,
  followupStarted: false,
  abortedReply: false,
}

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

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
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
  installFakeModel(page, modelState)

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo?.state?.().loaded)) === true,
    '几何文档加载',
  )
  await wait(800)

  const tabButton = (key) => page.locator(`[data-role="dock-tab"][data-dock-tab="${key}"]`)
  const aiInput = () => page.locator('.bio-ai-input')
  const chatText = () => page.locator('.bio-ai-chat').innerText()
  const statusText = () => page.locator('.bio-ai-status').innerText()
  const meterPercent = async () => {
    const text = (await page.locator('[data-role="ai-context-meter"]').innerText()).trim()
    const match = /(\d+)%/.exec(text)
    return match === null ? null : Number(match[1])
  }
  const docState = () =>
    page.evaluate(() => {
      const state = globalThis.__cad3dGeo?.state?.() ?? null
      const document = state?.document ?? null
      return {
        loaded: state?.loaded === true,
        objects: (document?.objects ?? []).map((object) => ({ id: object.id, kind: object.kind })),
        depth: state?.history?.depth ?? 0,
      }
    })
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const sendAi = async (text) => {
    await aiInput().click()
    await aiInput().fill(text)
    await wait(120)
    await aiInput().press('Enter')
    await wait(200)
  }
  const chatHas = (text, timeoutMs = 60000) =>
    waitUntil(async () => (await chatText()).includes(text), `聊天区出现：${text}`, timeoutMs)
  const undoButtons = () => page.locator('.bio-ai-turn-actions button')
  const enabledUndoCount = () =>
    page.evaluate(
      () => [...document.querySelectorAll('.bio-ai-turn-actions button')].filter((button) => !button.disabled).length,
    )
  const disabledUndoCount = () =>
    page.evaluate(
      () => [...document.querySelectorAll('.bio-ai-turn-actions button')].filter((button) => button.disabled).length,
    )

  await tabButton('ai').click()
  await wait(400)
  const initial = await docState()
  expect(initial.loaded === true, '几何文档加载完成')
  expect((await page.locator('.bio-ai-input').count()) === 1, 'AI 输入行可用')
  await shot('p323-01-initial.png')

  /* ───────── ① 停止中途：写已落地、历史配对、可继续对话 ───────── */
  modelState.plan = [
    { name: 'cad_create_point', args: { point: [0, 0, 0] } },
    { name: 'cad_create_point', args: { point: [1, 0, 0] } },
  ]
  modelState.delayFinalMs = 1500
  await sendAi('创建两个点后停住')
  await waitUntil(async () => (await docState()).depth >= initial.depth + 2, '两个写已自动落地', 30000)
  await sendAi('/stop')
  await chatHas('已停止', 30000)
  const afterStop = await docState()
  expect(afterStop.depth === initial.depth + 2, '停止不回滚已执行的写（深度 +2）', String(afterStop.depth))
  expect((await chatText()).includes('2 项修改已生效'), '停止提示如实说明已生效的写')
  const stopRequest = modelState.requests.at(-1)
  expect(pairingIssue(stopRequest?.messages ?? []) === null, '停止后的请求历史 tool_calls 全配对', String(pairingIssue(stopRequest?.messages ?? [])))
  expect(
    (stopRequest?.messages ?? []).some(
      (message) =>
        message?.role === 'tool' &&
        (() => {
          try {
            return JSON.parse(message.content)?.ok === true
          } catch {
            return false
          }
        })(),
    ),
    '停止前执行的写仍以成功 tool 结果留在历史里',
  )
  modelState.plan = []
  modelState.delayFinalMs = 0
  await waitUntil(async () => (await undoButtons().count()) > 0, '停止轮也出现撤销按钮', 20000)
  const stopUndoButton = undoButtons().last()
  expect((await stopUndoButton.count()) === 1, '停止轮撤销按钮可定位')
  await shot('p323-02-stopped.png')

  // 停止之后继续对话：不能因为历史缺 tool 响应而 400。
  await sendAi('停止后继续')
  await chatHas('收到：停止后继续')
  expect(pairingIssue(modelState.requests.at(-1)?.messages ?? []) === null, '停止后继续对话的请求历史仍配对')
  expect((await chatText()).includes('收到：停止后继续'), '停止后可以正常开始下一轮')

  /* ───────── ② followup 并发停止 ───────── */
  modelState.plan = []
  modelState.delayFinalMs = 1500
  modelState.followupStarted = false
  await sendAi('第一轮慢')
  await waitUntil(async () => (await statusText()).includes('思考中'), '第一轮运行中')
  await sendAi('followup 慢任务')
  expect((await page.locator('.bio-ai-queue-item').count()) === 1, '运行中提交进入 followup 队列')
  await waitUntil(() => modelState.followupStarted === true, 'followup 自动启动为新一轮', 30000)
  await sendAi('/stop')
  await waitUntil(async () => (await statusText()).includes('已停止'), 'followup 期间 /stop 生效', 30000)
  await wait(1800)
  expect(
    !(await chatText()).includes('收到：followup 慢任务'),
    '被停止的 followup 回复不再写入对话（abort 生效，不等它自然结束）',
  )
  modelState.delayFinalMs = 0
  await sendAi('followup 停止后继续')
  await chatHas('收到：followup 停止后继续')
  expect((await page.locator('.bio-ai-queue-item').count()) === 0, '停止后队列不会偷偷补发 followup')
  await shot('p323-03-followup-stop.png')

  /* ───────── ③ 计划双击批准只执行一个 DAG ───────── */
  modelState.planDoc = {
    goal: '给门式刚架加一个点',
    assumptions: ['portal-frame 已打开'],
    risks: [],
    tasks: [
      {
        id: 'T1',
        title: '创建一个点',
        objective: '创建一个坐标点',
        dependsOn: [],
        assignee: 'modeler',
        tools: ['cad.create_point'],
        writes: true,
        acceptance: ['点已创建'],
      },
    ],
    budget: { maxSteps: 20, maxMinutes: 10 },
  }
  modelState.modelerDelayMs = 700
  modelState.modelerCalls = 0
  await sendAi('/plan')
  await chatHas('计划模式已开启')
  await sendAi('计划：给模型加一个点')
  const approveButton = page.locator('[data-act="plan-approve"]')
  await waitUntil(async () => (await approveButton.count()) === 1 && (await approveButton.isEnabled()), '计划批准按钮可用', 60000)
  const depthBeforePlan = (await docState()).depth
  // 同一个任务里连点两次：面板在途守卫 + 运行时 planExecutionLock 都不得
  // 起第二个 DAG。用 dispatchEvent 绕过 Playwright 对 disabled 的等待。
  await page.evaluate(() => {
    const button = document.querySelector('[data-act="plan-approve"]')
    if (button === null) return
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await chatHas('计划已完成', 90000)
  await waitUntil(async () => (await docState()).depth === depthBeforePlan + 1, '计划写完文档', 30000)
  const afterPlan = await docState()
  expect(afterPlan.depth === depthBeforePlan + 1, '双击批准只落一次写（没有并起两个 DAG）', String(afterPlan.depth - depthBeforePlan))
  expect(modelState.modelerCalls === 2, '只有一个 modeler 任务执行（工具步 + 收尾步）', String(modelState.modelerCalls))
  expect((await chatText()).includes('计划已完成'), '计划执行到 done')
  expect((await page.locator('[data-act="plan-approve"]').isDisabled()) === true, '计划完成后批准按钮不可再点')
  await shot('p323-04-plan-locked.png')

  // 计划执行也记 lastTurnUndo：轮末按钮可一键回退本轮所有写。
  await waitUntil(async () => (await undoButtons().count()) > 0, '计划执行后出现撤销按钮', 20000)
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('.bio-ai-turn-actions button')].find((item) => !item.disabled)
    button?.click()
  })
  await chatHas('已撤销本轮')
  await waitUntil(async () => (await docState()).depth === depthBeforePlan, '计划写被轮级撤销', 30000)
  expect((await docState()).depth === depthBeforePlan, '撤销本轮把计划写一次性回退')
  /* ───────── ④ 撤销按钮随新轮次过期 ───────── */
  modelState.plan = [{ name: 'cad_create_point', args: { point: [3, 0, 0] } }]
  modelState.delayFinalMs = 0
  await sendAi('再创建一个点')
  await waitUntil(async () => (await docState()).depth === depthBeforePlan + 1, '新一轮写入', 30000)
  await waitUntil(async () => (await enabledUndoCount()) >= 1, '新轮撤销按钮可用', 20000)
  const activeUndoBefore = await enabledUndoCount()
  modelState.plan = []
  await sendAi('新的一轮')
  await chatHas('收到：新的一轮')
  const expiredCount = await disabledUndoCount()
  expect(expiredCount >= 1, '新 turn 开始后旧撤销按钮被禁用为过期', String(expiredCount))
  expect(activeUndoBefore >= 1, '过期前存在可用的本轮撤销按钮')

  /* ───────── ⑤ compact：互斥、占用下降、二次压缩保留旧摘要 ───────── */
  await sendAi('/clear')
  await waitUntil(async () => (await chatText()).trim() === '', '/clear 清空对话区', 15000)
  expect((await chatText()).trim() === '', '/clear 清空本地会话')
  modelState.plan = []
  modelState.delayFinalMs = 0
  for (let index = 1; index <= 4; index += 1) {
    await sendAi(`长历史 ${index} ${'x'.repeat(9000)}`)
    await chatHas(`收到：长历史 ${index}`)
  }
  const beforeCompactPercent = await meterPercent()
  expect(
    typeof beforeCompactPercent === 'number' && beforeCompactPercent >= 100,
    '长历史达到/超过 24k 预算（压缩前）',
    String(beforeCompactPercent),
  )
  modelState.compactDelayMs = 900
  const compactCallsBefore = modelState.compactCalls
  await sendAi('/compact')
  await wait(150)
  await sendAi('/compact')
  await chatHas('已有上下文压缩在进行', 15000)
  expect((await chatText()).includes('已有上下文压缩在进行'), '等摘要期间再次 /compact 被互斥拒绝')
  await chatHas('已压缩上下文', 30000)
  const afterCompactPercent = await meterPercent()
  expect(
    typeof afterCompactPercent === 'number' && afterCompactPercent < beforeCompactPercent,
    '压缩后占用百分比下降',
    `${beforeCompactPercent}% → ${afterCompactPercent}%`,
  )
  expect((await chatText()).includes('已生成语义摘要'), '/compact 生成了语义摘要标注')
  expect((await chatText()).includes('会话快照已同步'), '/compact 说明会话快照已同步')
  expect(modelState.compactCalls === compactCallsBefore + 1, '被互斥拒绝的第二次 /compact 没有额外摘要请求')

  // 再多一轮长历史后二次压缩：旧摘要不能被覆盖（后续 prompt 里两段都在）。
  await sendAi(`长历史 5 ${'y'.repeat(9000)}`)
  await chatHas('收到：长历史 5')
  modelState.compactDelayMs = 0
  await sendAi('/compact')
  await waitUntil(
    async () => ((await chatText()).match(/已压缩上下文/g) ?? []).length >= 2,
    '第二次 /compact 完成',
    30000,
  )
  expect(((await chatText()).match(/已压缩上下文/g) ?? []).length >= 2, '二次压缩仍能正常完成')
  await sendAi('压缩后继续')
  await chatHas('收到：压缩后继续')
  const mergedPrompt = (modelState.requests.at(-1)?.messages ?? [])
    .map((message) => (typeof message.content === 'string' ? message.content : ''))
    .join('\n')
  expect(mergedPrompt.includes('压缩摘要 1'), '二次压缩后仍保留第一次摘要')
  expect(mergedPrompt.includes('压缩摘要 2'), '二次压缩追加了第二次摘要')
  await shot('p323-05-compact.png')

  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 2).join(' | '))
  const unexpectedConsoleErrors = consoleErrors.filter(
    (text) => !/Failed to load resource|ERR_ABORTED|net::ERR/.test(text),
  )
  expect(unexpectedConsoleErrors.length === 0, '0 非预期 console error', unexpectedConsoleErrors.slice(0, 2).join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (page !== null) {
    try {
      await page.close()
    } catch {
      // 页面可能已经崩溃
    }
  }
  if (browser !== null) {
    try {
      await browser.close()
    } catch {
      // ignore
    }
  }
  if (server !== null) {
    try {
      server.child.kill('SIGTERM')
    } catch {
      // ignore
    }
  }
  const failed = checks.filter((check) => check.pass !== true)
  const passed = checks.length - failed.length
  note('')
  note(`# P323 验收日志（AI 并发 / 历史配对 / 轮级撤销 / compact）`)
  note(`断言 ${checks.length} 项：通过 ${passed}，失败 ${failed.length}${fatal === null ? '' : '，运行时异常'}`)
  if (fatal !== null) note(`运行时异常：${fatal instanceof Error ? fatal.message : String(fatal)}`)
  for (const check of failed) note(`FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  note(`结果：${fatal === null && failed.length === 0 ? 'PASS' : 'FAIL'}`)
  try {
    writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  } catch {
    // 日志写失败不影响退出码
  }
  if (fatal !== null || failed.length > 0) process.exitCode = 1
}
