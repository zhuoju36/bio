/**
 * P88 真机验收：AI 工具接线（P1 客户端注册表 + P2 服务端网关 + 只读结构工具）。
 *
 * 用法（仓库根目录，先确认 **5156** 空闲；5157–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p88-acceptance.mjs
 *
 * 脚本自起两个进程：
 *  - 演示服务（5156，数据 /tmp/p88-data，工作区 /tmp/p88-workspace，
 *    DRAFT_MODULE / FEMRS_MODULE 指向本机构建产物）；
 *  - **本地假模型**（5310，OpenAI 兼容 `/chat/completions`）：环境里没有真实
 *    API Key，验收要验证的是"工具表 → 模型 tool_calls → 网关 → 结果回模型"
 *    这条链路，而不是模型本身的智能。假模型按用户最后一句话选择工具，
 *    再把工具返回的 JSON 摘要成中文——因此链路上每一段都是真的（真网关、
 *    真求解器、真文档），只有"模型想调哪个工具"是脚本决定的。
 *
 * 验收点：
 *  1. struct profile：AI 面板工具 = 15 个 CAD（客户端）+ 6 个 struct（服务端）；
 *     工具来源数量显示正确；`/api/tools` 无 store、不含 cad.*；
 *  2. 经 AI 调 `struct.get_document` → 模型收到门式刚架构件清单并回述；
 *  3. 经 AI 调 `struct.run` 求解、`struct.check` 验算；
 *  4. 切 cad-only：结构工具消失、CAD 工具保留；切回 struct 恢复；
 *  5. 控制台 0 error（切换期间的 503 除外）。
 *
 * 截图：p88-01-tool-list.png、p88-02-get-document.png、
 *       p88-03-run-check.png、p88-04-cad-only-tools.png
 * 日志：p88-verify-log.txt
 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P88_PORT ?? 5156)
const MODEL_PORT = Number(process.env.BIO_P88_MODEL_PORT ?? 5310)
const BASE = `http://127.0.0.1:${PORT}/`
const MODEL_BASE = `http://127.0.0.1:${MODEL_PORT}`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p88-data'
const WORKSPACE_DIR = '/tmp/p88-workspace'
const LOG_PATH = resolve(HERE, 'p88-verify-log.txt')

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

/* ────────────────────────── 本地假模型 ────────────────────────── */

/** OpenAI 兼容响应：一条 tool_calls 或一段文本。 */
function modelReply({ content = null, toolCall = null }) {
  return {
    id: `fake-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'fake-model',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content,
          ...(toolCall === null
            ? {}
            : {
                tool_calls: [
                  {
                    id: `call-${toolCall.name}-${Date.now()}`,
                    type: 'function',
                    function: { name: toolCall.name, arguments: JSON.stringify(toolCall.args ?? {}) },
                  },
                ],
              }),
        },
        finish_reason: toolCall === null ? 'stop' : 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0 },
  }
}

/** 把工具结果摘要成一句中文（脚本只看它需要断言的事实）。 */
function summarizeOutcome(content) {
  let payload
  try {
    payload = JSON.parse(content)
  } catch {
    return '工具返回了无法解析的内容'
  }
  if (payload?.ok !== true) return `工具失败：${payload?.error ?? '未知原因'}`
  const value = payload.result ?? {}
  if (typeof value.name === 'string' && value.counts) {
    const names = (value.members?.items ?? [])
      .map((member) => member.name ?? `#${member.id}`)
      .slice(0, 6)
      .join('、')
    return (
      `已读取「${value.name}」：${value.counts.members} 个构件（${names}），` +
      `${value.counts.cases} 个工况，${value.counts.combinations} 个组合。`
    )
  }
  if (Array.isArray(value.cases)) {
    const names = value.cases.map((item) => item.caseName ?? item.name ?? '?').join('、')
    return `求解完成：${value.cases.length} 个工况（${names}）。`
  }
  if (value.verdict !== undefined) {
    return `验算完成：结论 ${value.verdict}，共 ${value.checks?.length ?? 0} 条。`
  }
  return `工具返回：${JSON.stringify(value).slice(0, 240)}`
}

function startFakeModel() {
  const requests = []
  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', () => {
      const payload = body === '' ? {} : JSON.parse(body)
      const messages = Array.isArray(payload.messages) ? payload.messages : []
      requests.push({ messages, tools: payload.tools })
      const last = messages.at(-1)
      let reply
      if (last?.role === 'tool') {
        const assistant = [...messages]
          .reverse()
          .find((message) => message.role === 'assistant' && Array.isArray(message.tool_calls))
        const toolName = assistant?.tool_calls?.[0]?.function?.name ?? '工具'
        const text = summarizeOutcome(String(last.content ?? ''))
        reply = modelReply({ content: `${toolName} → ${text}` })
      } else {
        const text = String(last?.content ?? '')
        if (text.includes('文档') || text.includes('读取')) {
          reply = modelReply({ toolCall: { name: 'struct.get_document', args: {} } })
        } else if (text.includes('求解')) {
          reply = modelReply({ toolCall: { name: 'struct.run', args: {} } })
        } else if (text.includes('验算') || text.includes('检查')) {
          reply = modelReply({ toolCall: { name: 'struct.check', args: {} } })
        } else {
          reply = modelReply({ content: '我只会按要求调用工具。' })
        }
      }
      const text = JSON.stringify(reply)
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(text)
    })
  })
  return { server, requests }
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

let serverLines = []
let child = null

function startServer(label) {
  note(`启动演示服务（${label}）：端口 ${PORT}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}`)
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_PROFILE: 'struct',
      DRAFT_MODULE,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (line.trim() === '') continue
      serverLines.push(line)
      if (line.includes('已启动') || line.includes('装配失败') || line.includes('profile')) {
        note(`SERVER ${line}`)
      }
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
  })
  return proc
}

async function stopServer(proc) {
  if (proc === null || proc.exitCode !== null) return
  proc.kill('SIGTERM')
  const exited = await Promise.race([
    new Promise((resolvePromise) => proc.once('exit', () => resolvePromise(true))),
    wait(8000).then(() => false),
  ])
  if (!exited) {
    note(`  PID ${proc.pid} 未在 8 s 内退出，SIGKILL`)
    proc.kill('SIGKILL')
    await new Promise((resolvePromise) => proc.once('exit', resolvePromise))
  }
}

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(2000) })
      if (response.ok) return
    } catch {
      // 还没起来
    }
    if (child !== null && child.exitCode !== null) {
      throw new Error(`演示服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务在 ${timeoutMs} ms 内没有就绪`)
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
  return { status: response.status, body, text, headers: response.headers }
}

/** 轮询直到条件成立。 */
async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 250) {
  const started = Date.now()
  let last = null
  while (Date.now() - started < timeoutMs) {
    try {
      last = await run()
      if (last) return last
    } catch {
      // 页面可能正在重载
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── 浏览器动作 ─────────────────────────── */

const STRUCT_TOOL_NAMES = [
  'struct.get_document',
  'struct.run',
  'struct.check',
  'struct.query_result',
  'struct.capacity',
  'struct.run_staged',
]

const CAD_TOOL_NAMES = [
  'cad.get_state',
  'cad.query_entities',
  'cad.select',
  'cad.move',
  'cad.copy',
  'cad.rotate',
  'cad.scale',
  'cad.mirror',
  'cad.delete',
  'cad.array_rect',
  'cad.array_polar',
  'cad.create_line',
  'cad.undo',
  'cad.redo',
  'cad.fit_view',
]

async function readToolChips(page) {
  const chips = await page.locator('.bio-ai-tool-chip').allInnerTexts()
  const header = (await page.locator('.bio-ai-ctx h5').allInnerTexts()).find((line) =>
    line.includes('可调用工具'),
  )
  return { chips: chips.map((text) => text.trim()), header: header ?? '' }
}

async function openDrawer(page) {
  // Ctrl+L 展开会话抽屉（面板的快捷键）。
  //
  // 首屏打开工作区时，AI 面板可能因为设置/工作区事件**重挂一次**：抽屉刚展开就被
  // 新实例的"默认收起"覆盖。所以以"抽屉 + 工具 chip 都真的可见"为准循环重试，
  // 而不是按一次键就当成功。
  await page.waitForSelector('.bio-ai-tool-chip', { state: 'attached', timeout: 120000 })
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const drawer = page.locator('.bio-ai-drawer:not(.is-hidden)')
    const chipVisible = await page.locator('.bio-ai-tool-chip').first().isVisible().catch(() => false)
    if ((await drawer.count()) > 0 && chipVisible) {
      await page.waitForTimeout(300)
      return
    }
    await page.keyboard.press('Control+l')
    await page.waitForTimeout(500)
    if (!(await chipVisible) && (await page.locator('.bio-ai-tool-chip').first().isVisible().catch(() => false))) {
      return
    }
    await page.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true }))
    })
    await page.waitForTimeout(400)
  }
  throw new Error('AI 会话抽屉打不开：工具清单不可见')
}

async function shot(page, name) {
  // 截图前确认抽屉可见：首屏工作区装载的收尾偶尔会让面板重挂（新实例默认收起），
  // 证据图必须显示"工具清单/工具调用行"，而不是一条收起的输入条。
  await openDrawer(page)
  await page.waitForTimeout(250)
  const path = resolve(HERE, name)
  await page.screenshot({ path })
  note(`截图 ${name}`)
}

/** 发一条消息并等这一轮结束（工具行 + assistant 文本）。 */
async function chat(page, text, expectedTool, timeoutMs = 180000) {
  const beforeTools = await page.locator('.bio-ai-tool').count()
  const beforeBubbles = await page.locator('.bio-ai-msg .bio-ai-bubble').count()
  await page.fill('.bio-ai-input', text)
  await page.press('.bio-ai-input', 'Enter')
  note(`发送「${text}」，等待 ${expectedTool}`)
  await waitUntil(
    async () => {
      const rows = page.locator('.bio-ai-tool')
      const count = await rows.count()
      if (count <= beforeTools) return false
      const last = await rows.last().innerText()
      return last.includes(expectedTool)
    },
    `工具行出现 ${expectedTool}`,
    timeoutMs,
  )
  await waitUntil(
    async () => {
      const bubbles = page.locator('.bio-ai-msg .bio-ai-bubble')
      const count = await bubbles.count()
      // 用户气泡先加一条；assistant 回复是第二条新增
      return count >= beforeBubbles + 2 ? bubbles.last().innerText() : false
    },
    `assistant 回复（${expectedTool}）`,
    60000,
  )
  await page.waitForTimeout(300)
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let fake = null
let browser = null
let exitCode = 0

try {
  // 端口占用检查：不抢别人的进程。
  for (const [label, url] of [
    ['演示服务', BASE],
    ['假模型', `${MODEL_BASE}/models`],
  ]) {
    try {
      const probe = await fetch(url, { signal: AbortSignal.timeout(1200) })
      if (probe.ok) throw new Error(`${label}端口已被占用：${url}`)
    } catch (error) {
      if (error instanceof Error && error.message.includes('已被占用')) throw error
    }
  }

  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  fake = startFakeModel()
  await new Promise((resolvePromise) => fake.server.listen(MODEL_PORT, '127.0.0.1', resolvePromise))
  note(`假模型监听 ${MODEL_BASE}`)

  child = startServer('P88 struct')
  await waitForServer(180000)

  // AI 设置热更新：真实环境没有 Key，这里把 baseUrl 指到假模型。
  const patched = await api('api/settings/update', {
    method: 'POST',
    body: JSON.stringify({
      ns: 'bio-plugin-ai',
      patch: {
        provider: 'deepseek',
        baseUrl: MODEL_BASE,
        apiKey: 'sk-p88-test',
        model: 'fake-model',
      },
    }),
  })
  expect(patched.status === 200, 'AI 设置热更新成功', `HTTP ${patched.status}`)
  const aiStatus = await waitUntil(async () => {
    const status = await api('api/ai/status')
    return status.body?.configured === true ? status.body : false
  }, 'AI 服务已配置（指向假模型）')
  expect(aiStatus.model === 'fake-model', 'AI 使用假模型', String(aiStatus.model))

  // ── 服务端工具网关 ──────────────────────────────────────────
  const toolsResponse = await api('api/tools')
  const toolNames = (toolsResponse.body?.tools ?? []).map((tool) => tool.name)
  expect(toolsResponse.status === 200, '/api/tools = 200', `HTTP ${toolsResponse.status}`)
  expect(
    toolsResponse.headers.get('cache-control') === 'no-store',
    '/api/tools 响应 cache-control: no-store',
    String(toolsResponse.headers.get('cache-control')),
  )
  expect(
    STRUCT_TOOL_NAMES.every((name) => toolNames.includes(name)),
    '/api/tools 含 6 个 struct 只读工具',
    toolNames.join(', '),
  )
  expect(
    !toolNames.some((name) => name.startsWith('cad.')),
    '/api/tools 不混入 cad.*（客户端/无头图纸都不在网关）',
    toolNames.join(', '),
  )
  for (const tool of toolsResponse.body?.tools ?? []) {
    expect(tool.source === 'server' && tool.owner === 'struct', `${tool.name} 来源/归属正确`, `${tool.source}/${tool.owner}`)
    expect(tool.impact === 'read', `${tool.name} 影响面 = read`, String(tool.impact))
  }

  const beforeDoc = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'struct.get_document', arguments: {} }),
  })
  expect(
    beforeDoc.status === 200 && beforeDoc.body?.ok === false && beforeDoc.body?.error?.code === 'tool-failed',
    '未打开文档时 get_document 返回结构化失败（200 + {ok:false}）',
    JSON.stringify(beforeDoc.body?.error),
  )
  const unknown = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'struct.nope', arguments: {} }),
  })
  expect(unknown.status === 404 && unknown.body?.error?.code === 'tool-unknown', '未知工具 = 404 tool-unknown', `HTTP ${unknown.status}`)
  // 客户端工具在服务端注册表里不存在（它只登记在浏览器），所以网关按未知工具
  // 拒掉；如果将来某个客户端工具被误登记进服务端表，`resolveToolCall` 会用
  // 403 tool-client-only 拦住（单测覆盖了那条分支）。
  const clientTool = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'cad.get_state', arguments: {} }),
  })
  expect(
    clientTool.status === 404 ||
      (clientTool.status === 403 && clientTool.body?.error?.code === 'tool-client-only'),
    '客户端工具不能经网关调用（404 未登记 / 403 tool-client-only）',
    `HTTP ${clientTool.status} ${clientTool.body?.error?.code ?? ''}`,
  )
  const badArgs = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'struct.get_document', arguments: [] }),
  })
  expect(
    badArgs.status === 400 && badArgs.body?.error?.code === 'tool-arguments-invalid',
    '参数不是对象 = 400 tool-arguments-invalid',
    `HTTP ${badArgs.status}`,
  )

  // ── 浏览器：工具清单 ────────────────────────────────────────
  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1500, height: 950 } })
  const page = await context.newPage()
  const consoleErrors = []
  const httpErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400) httpErrors.push(`${response.status()} ${response.url()}`)
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 180000 })
  await page.waitForSelector('.bio-tree-group-header', { timeout: 180000 })

  // 首屏自动打开门式刚架：等工作台真的拿到文档。
  const opened = await waitUntil(async () => {
    const state = await api('api/struct/state')
    return state.status === 200 && state.body?.document != null ? state.body : null
  }, '首屏工作台打开门式刚架')
  expect(opened.document.members.length > 0, '门式刚架文档已打开', `${opened.document.members.length} 构件`)
  // 等首屏工作区装载/面板重挂收尾，再断言工具清单。
  await page.waitForTimeout(3000)

  await openDrawer(page)
  const structChips = await readToolChips(page)
  expect(structChips.chips.length === 21, 'AI 面板工具 = 15 CAD + 6 struct', `${structChips.chips.length} 个`)
  expect(
    CAD_TOOL_NAMES.every((name) => structChips.chips.includes(name)),
    '15 个 CAD 客户端工具都在列表里',
  )
  expect(
    STRUCT_TOOL_NAMES.every((name) => structChips.chips.includes(name)),
    '6 个结构服务端工具都在列表里',
  )
  expect(
    structChips.header.includes('客户端 15') && structChips.header.includes('服务端 6'),
    '工具来源数量：客户端 15 · 服务端 6',
    structChips.header,
  )
  expect(
    (await page.evaluate(() => window.__draftTools?.list?.().length)) === 15,
    '__draftTools 兼容层仍为 15 个 CAD 工具',
  )
  await shot(page, 'p88-01-tool-list.png')

  // ── AI 调 struct.get_document ──────────────────────────────
  await chat(page, '读取当前结构文档', 'struct.get_document')
  const getDocBubble = await page.locator('.bio-ai-msg .bio-ai-bubble').last().innerText()
  expect(
    getDocBubble.includes('门式刚架') && getDocBubble.includes('4 个构件'),
    'AI 通过 get_document 看到门式刚架构件清单',
    getDocBubble.slice(0, 200),
  )
  expect(
    getDocBubble.includes('C1') || getDocBubble.includes('B1'),
    '回复里带真实构件名（C1/B1…）',
    getDocBubble.slice(0, 200),
  )
  await shot(page, 'p88-02-get-document.png')

  // ── AI 调 struct.run + struct.check ────────────────────────
  await chat(page, '求解当前模型', 'struct.run')
  const runRow = await page.locator('.bio-ai-tool').last().innerText()
  expect(runRow.includes('只读，未修改模型'), 'struct.run 标为只读、未修改模型', runRow)
  await chat(page, '做规范验算', 'struct.check')
  const checkRow = await page.locator('.bio-ai-tool').last().innerText()
  expect(checkRow.includes('struct.check'), 'struct.check 调用完成', checkRow)
  await shot(page, 'p88-03-run-check.png')

  // 通过网关直接验证求解结果真的落到了编排服务。
  const query = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'struct.query_result', arguments: {} }),
  })
  expect(query.status === 200 && query.body?.ok === true, 'struct.query_result 经网关调用成功', JSON.stringify(query.body?.error ?? ''))
  expect(
    query.body?.result?.hasResult === true,
    '求解后 query_result 给出可用结果',
    JSON.stringify(query.body?.result?.hasResult),
  )

  // ── 切 cad-only：结构工具消失 ──────────────────────────────
  const switched = await api('api/profile/switch', {
    method: 'POST',
    body: JSON.stringify({ profileId: 'cad-only', confirm: true }),
  })
  expect(switched.status === 200, '切换到 cad-only 成功', `HTTP ${switched.status}`)
  const cadOnlyTools = await waitUntil(async () => {
    const response = await api('api/tools')
    if (response.status === 503) return false
    return response
  }, 'cad-only 下 /api/tools 可读')
  expect(
    cadOnlyTools.status === 200 && (cadOnlyTools.body?.tools ?? []).length === 0,
    'cad-only 下 /api/tools 为空（不含 struct 工具）',
    JSON.stringify(cadOnlyTools.body?.tools),
  )
  const cadOnlyCall = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'struct.run', arguments: {} }),
  })
  expect(
    cadOnlyCall.status === 404 || cadOnlyCall.status === 403,
    'cad-only 下调用 struct.run 被拒（404/403）',
    `HTTP ${cadOnlyCall.status}`,
  )

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 180000 })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 180000 })
  await openDrawer(page)
  const cadOnlyChips = await readToolChips(page)
  expect(
    cadOnlyChips.chips.length === 15 && CAD_TOOL_NAMES.every((name) => cadOnlyChips.chips.includes(name)),
    'cad-only：AI 面板只剩 15 个 CAD 工具',
    `${cadOnlyChips.chips.length} 个`,
  )
  expect(
    !cadOnlyChips.chips.some((name) => name.startsWith('struct.')),
    'cad-only：结构工具全部消失',
    cadOnlyChips.chips.filter((name) => name.startsWith('struct.')).join(', '),
  )
  expect(
    cadOnlyChips.header.includes('客户端 15') && cadOnlyChips.header.includes('服务端 0'),
    'cad-only：来源数量 = 客户端 15 · 服务端 0',
    cadOnlyChips.header,
  )
  await shot(page, 'p88-04-cad-only-tools.png')

  // ── 切回 struct：工具恢复 ─────────────────────────────────
  const restored = await api('api/profile/switch', {
    method: 'POST',
    body: JSON.stringify({ profileId: 'struct', confirm: true }),
  })
  expect(restored.status === 200, '切回 struct 成功', `HTTP ${restored.status}`)
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 180000 })
  await page.waitForSelector('.bio-tree-group-header', { timeout: 180000 })
  await openDrawer(page)
  const restoredChips = await readToolChips(page)
  expect(
    STRUCT_TOOL_NAMES.every((name) => restoredChips.chips.includes(name)),
    '切回 struct：结构工具恢复',
    `${restoredChips.chips.length} 个`,
  )

  // ── 控制台 ────────────────────────────────────────────────
  const expected503 = (line) => line.includes('503') && line.includes('/api/')
  const unexpectedHttp = httpErrors.filter((line) => !expected503(line))
  const unexpectedConsole = consoleErrors.filter((line) => !/503|profile-switching|Failed to load resource/.test(line))
  expect(unexpectedConsole.length === 0, '控制台 0 error（503 除外）', unexpectedConsole.slice(0, 5).join(' | '))
  expect(unexpectedHttp.length === 0, '无意外 HTTP 4xx/5xx（503 除外）', unexpectedHttp.slice(0, 5).join(' | '))

  // 假模型确实收到了工具 schema（不是"客户端自己执行完再告诉模型"）。
  const requestsWithTools = fake.requests.filter((entry) => Array.isArray(entry.tools) && entry.tools.length > 0)
  expect(requestsWithTools.length >= 3, '模型每轮都收到合并后的 function 表', `${requestsWithTools.length} 轮`)
  const toolNamesSent = new Set(
    requestsWithTools.flatMap((entry) => entry.tools.map((tool) => tool.function?.name)),
  )
  expect(
    STRUCT_TOOL_NAMES.every((name) => toolNamesSent.has(name)) &&
      CAD_TOOL_NAMES.every((name) => toolNamesSent.has(name)),
    '模型侧 function 表同时包含客户端与服务端工具',
    `${toolNamesSent.size} 个`,
  )
} catch (error) {
  exitCode = 1
  note(`FAIL 验收中断：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  await stopServer(child)
  if (fake !== null) await new Promise((resolvePromise) => fake.server.close(resolvePromise))
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.filter((check) => !check.pass).length
  note(`\n结果：${passed}/${checks.length} PASS，${failed} FAIL；进程退出码 ${exitCode}`)
  writeFileSync(
    LOG_PATH,
    [
      `P88 真机验收日志（${new Date().toISOString()}）`,
      '',
      ...checks.map((check) => `${check.pass ? 'PASS' : 'FAIL'} ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`),
      '',
      `合计：${passed}/${checks.length} PASS，${failed} FAIL`,
      '',
      '服务端日志：',
      ...serverLines.map((line) => `  ${line}`),
      '',
    ].join('\n'),
    'utf8',
  )
  note(`日志：${LOG_PATH}`)
  if (failed > 0) exitCode = 1
}
process.exit(exitCode)
