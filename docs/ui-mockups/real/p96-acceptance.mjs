/**
 * P96 真机验收：模型侧工具函数名规范化（修复供应商 400：名字不能带点）。
 *
 * 用法（仓库根目录，先确认 **5178**（服务）与 **5177**（假模型）空闲）：
 *
 *   node docs/ui-mockups/real/p96-acceptance.mjs
 *
 * 脚本自起两个进程：
 *  - 演示服务（5178，数据 `/tmp/p96-data`，工作区 `/tmp/p96-workspace`）；
 *  - 本地 OpenAI 兼容假模型（5177）。它**按真实供应商规则校验**
 *    `tools[].function.name: ^[a-zA-Z0-9_-]+$` 且长度 ≤ 64：一旦发现点号就
 *    返回与线上一致的 400。假模型只决定"回哪个工具"，链路上其余每一段
 *    （真面板、真 agent、真网关、真文档）都是真的。
 *
 * 验收点：
 *  1. 先复现错误形状：直接给假模型发带点工具名 → 400 原文（修复前就是它）；
 *  2. struct profile（P92 后不含 CAD）：面板 16 个真实带点名，发给模型的 16 个
 *     function 名全部合法、≤64，且描述里保留 canonical 真实名；
 *  3. 模型返回 sanitized 名 `struct_get_document` → 真工具被调用，面板工具行
 *     显示真实名 `struct.get_document`，助手文本可见（截图）；
 *  4. 模型返回 sanitized 名 `struct_update_member` → 提案卡；应用到真实工具，
 *     文档真的改变，面板用真实名；
 *  5. 模型返回未知名 → 可读 tool error（列出可用名），循环继续、不崩；
 *  6. cad-only profile：15 个客户端 CAD 工具同样规范化（cad_get_state /
 *     cad_create_line），面板仍显示 cad.get_state / cad.create_line；
 *  7. 浏览器 console.debug 记录 sanitized → real 映射；
 *  8. 控制台 0 error、页面无意外 4xx/5xx。
 *
 * 说明：`struct` 与 `cad-only` 是当前仅有的两个 profile，任一都不含另一边的
 * 工具，所以"15 客户端 + 16 服务端"分两段验证，不是同一请求的 31 个名字。
 *
 * 截图：p96-01-tool-call-ok.png（必需）、p96-02-proposal-real-name.png、
 *       p96-03-unknown-tool-error.png、p96-04-cad-client-name.png
 * 证据：p96-tools-evidence.json（每个模型请求的 tools 名单 + 校验结果）、
 *       p96-verify-log.txt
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
const PORT = Number(process.env.BIO_P96_PORT ?? 5178)
const MODEL_PORT = Number(process.env.BIO_P96_MODEL_PORT ?? 5177)
const BASE = `http://127.0.0.1:${PORT}/`
const MODEL_BASE = `http://127.0.0.1:${MODEL_PORT}`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p96-data'
const WORKSPACE_DIR = '/tmp/p96-workspace'
const LOG_PATH = resolve(HERE, 'p96-verify-log.txt')
const EVIDENCE_PATH = resolve(HERE, 'p96-tools-evidence.json')

/** 与供应商（DeepSeek / Kimi / OpenAI）一致的 function 名规则。 */
const NAME_PATTERN = /^[a-zA-Z0-9_-]+$/
const NAME_MAX = 64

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

/* ────────────────────────── 本地假模型（严格校验） ────────────────────────── */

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

/** 工具规范值 → 一句中文（脚本只断言它需要的事实）。 */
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
    return `已读取「${value.name}」：${value.counts.members} 个构件，${value.counts.patterns} 个荷载样式。`
  }
  if (typeof value.changed === 'number') {
    return `已修改 ${value.changed} 个对象（字段：${(value.fields ?? []).join('、') || '无'}）。`
  }
  return `工具返回：${JSON.stringify(value).slice(0, 200)}`
}

/**
 * 供应商校验：每个 tools[i].function.name 必须匹配 `^[a-zA-Z0-9_-]+$` 且 ≤ 64。
 * 返回第一条违反项；合法时返回 null。
 */
function firstInvalidTool(tools) {
  if (!Array.isArray(tools)) return null
  for (let index = 0; index < tools.length; index += 1) {
    const name = tools[index]?.function?.name
    if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
      return {
        index,
        name: typeof name === 'string' ? name : String(name),
        reason: 'pattern',
        message: `Invalid 'tools[${index}].function.name': string does not match pattern. Expected a string that matches the pattern '^[a-zA-Z0-9_-]+$'.`,
      }
    }
    if (name.length > NAME_MAX) {
      return {
        index,
        name,
        reason: 'length',
        message: `Invalid 'tools[${index}].function.name': string is too long (max ${NAME_MAX}).`,
      }
    }
  }
  return null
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
      const tools = Array.isArray(payload.tools) ? payload.tools : []
      const invalid = firstInvalidTool(tools)
      const record = {
        at: new Date().toISOString(),
        toolNames: tools.map((tool) => tool?.function?.name ?? null),
        toolDescriptions: Object.fromEntries(
          tools.map((tool) => [tool?.function?.name ?? '', tool?.function?.description ?? '']),
        ),
        invalid,
        messages,
      }
      requests.push(record)

      // ① 真实的供应商校验：名字带点就 400（修复前 agent.js 发的就是这种请求）
      if (invalid !== null) {
        response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        response.end(
          JSON.stringify({
            error: {
              message: invalid.message,
              type: 'invalid_request_error',
              param: `tools[${invalid.index}].function.name`,
              code: 'invalid_request_error',
            },
          }),
        )
        return
      }

      const last = messages.at(-1)
      const userText =
        [...messages].reverse().find((message) => message.role === 'user')?.content ?? ''
      let reply
      if (last?.role === 'tool') {
        const assistant = [...messages]
          .reverse()
          .find((message) => message.role === 'assistant' && Array.isArray(message.tool_calls))
        const modelName = assistant?.tool_calls?.[0]?.function?.name ?? '工具'
        reply = modelReply({
          content: `${modelName} → ${summarizeOutcome(String(last.content ?? ''))}`,
        })
      } else if (userText.includes('图纸') || userText.includes('CAD')) {
        reply = modelReply({ toolCall: { name: 'cad_get_state', args: {} } })
      } else if (userText.includes('读取') || userText.includes('文档')) {
        // 关键：模型只看得见合法名，所以它返回的是 sanitized 名。
        reply = modelReply({ toolCall: { name: 'struct_get_document', args: {} } })
      } else if (userText.includes('截面')) {
        reply = modelReply({
          toolCall: { name: 'struct_update_member', args: { id: 2, member: { sectionId: 6 } } },
        })
      } else if (userText.includes('未知') || userText.includes('不存在')) {
        reply = modelReply({ toolCall: { name: 'struct_bogus_tool', args: {} } })
      } else {
        reply = modelReply({ content: '我只会按要求调用工具。' })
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
  const env = { ...process.env }
  for (const key of ['DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'KIMI_API_KEY', 'BIO_AI_API_KEY']) {
    delete env[key]
  }
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_PROFILE: 'struct',
      DRAFT_MODULE,
      DRAFT_GEOM_MODULE,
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

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 200) {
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

/** profile 切换：有并发 /api 请求时服务端返回 409，重试到成功。 */
async function switchProfile(profileId) {
  return waitUntil(
    async () => {
      const response = await api('api/profile/switch', {
        method: 'POST',
        body: JSON.stringify({ profileId, confirm: true }),
      })
      if (response.status === 409) return false
      return response
    },
    `切换到 ${profileId}`,
    60000,
    500,
  )
}

/* ─────────────────────────── 浏览器动作 ─────────────────────────── */

const stateVisible = (page) => page.locator('.bio-ai-state:not(.is-hidden)').last()
const drawerVisible = (page) => page.locator('.bio-ai-drawer:not(.is-hidden)')
const bubbleTexts = async (page) =>
  (await page.locator('.bio-ai-msg .bio-ai-bubble').allInnerTexts()).map((text) => text.trim())

async function shot(page, name) {
  await page.waitForTimeout(300)
  const path = resolve(HERE, name)
  await page.screenshot({ path })
  note(`截图 ${name}`)
}

/** 打开 AI 会话抽屉（工具清单可见）；Ctrl+L 与键盘事件双路径，避免焦点差异。 */
async function openDrawer(page) {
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
    if (
      !chipVisible &&
      (await page.locator('.bio-ai-tool-chip').first().isVisible().catch(() => false))
    ) {
      return
    }
    await page.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true }))
    })
    await page.waitForTimeout(400)
  }
  throw new Error('AI 会话抽屉打不开：工具清单不可见')
}

async function chat(page, text, expectedTool, options = {}) {
  const timeoutMs = options.timeoutMs ?? 240000
  const beforeTools = await page.locator('.bio-ai-tool').count()
  const beforeBubbles = await page.locator('.bio-ai-msg .bio-ai-bubble').count()
  await page.fill('.bio-ai-input', text)
  await page.press('.bio-ai-input', 'Enter')
  note(`发送「${text}」，等待 ${expectedTool}`)

  // 变更类工具先出提案卡（一次工具都不调）；点「应用」才执行。
  const proposal = page.locator('.bio-ai-proposal:not(.is-hidden)').last()
  const proposalVisible = await waitUntil(
    async () => {
      if ((await proposal.count()) > 0 && (await proposal.isVisible())) return true
      return (await page.locator('.bio-ai-tool').count()) > beforeTools
    },
    `提案卡或工具行（${expectedTool}）`,
    timeoutMs,
  ).catch(() => false)
  if (proposalVisible && (await proposal.isVisible().catch(() => false))) {
    const cardText = await proposal.innerText()
    expect(cardText.includes('应用'), `变更工具 ${expectedTool} 弹出可应用的提案卡`, cardText.slice(0, 100))
    if (typeof options.onProposal === 'function') await options.onProposal(page, cardText)
    await proposal.locator('button[data-act="apply"]').click()
    note(`应用提案 ${expectedTool}`)
  }

  let toolRow
  try {
    toolRow = await waitUntil(
      async () => {
        const rows = page.locator('.bio-ai-tool')
        if ((await rows.count()) <= beforeTools) return false
        const text = await rows.last().innerText()
        return text.includes(expectedTool) ? text : false
      },
      `工具行出现 ${expectedTool}`,
      timeoutMs,
    )
  } catch (error) {
    // 失败时把模型请求与可见区一起落到日志，避免只看到一句"等待超时"。
    const lastRequest = fake?.requests.at(-1)
    note(`DEBUG 工具行未出现：模型请求 ${fake?.requests.length ?? 0} 次`)
    note(`DEBUG 最后一次请求（最后 4 条消息）：${JSON.stringify((lastRequest?.messages ?? []).slice(-4))}`)
    note(`DEBUG 最后一次 tools 数量：${lastRequest?.toolNames?.length ?? 0}`)
    note(`DEBUG 气泡：${JSON.stringify(await bubbleTexts(page))}`)
    note(`DEBUG 错误气泡：${JSON.stringify(await page.locator('.bio-ai-msg.is-error').allInnerTexts())}`)
    note(`DEBUG 工具行：${JSON.stringify(await page.locator('.bio-ai-tool').allInnerTexts())}`)
    await shot(page, 'p96-debug-tool-row-missing.png')
    throw error
  }
  await waitUntil(
    async () => {
      const bubbles = page.locator('.bio-ai-msg .bio-ai-bubble')
      const count = await bubbles.count()
      return count >= beforeBubbles + 2 ? bubbles.last().innerText() : false
    },
    `assistant 回复（${expectedTool}）`,
    90000,
  )
  await page.waitForTimeout(300)
  return toolRow
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let fake = null
let browser = null
let exitCode = 0

try {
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
  note(`假模型监听 ${MODEL_BASE}（严格校验 function 名）`)

  // ── 0. 先复现线上错误：带点的 function 名 → 400 ─────────────
  const toolSchema = (name) => ({
    type: 'function',
    function: { name, description: '', parameters: { type: 'object', properties: {} } },
  })
  const buggyRequest = (name) =>
    fetch(`${MODEL_BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'fake-model',
        messages: [{ role: 'user', content: '读文档' }],
        tools: [toolSchema(name)],
      }),
    })
  const beforeFix = await buggyRequest('struct.get_document')
  const beforeFixBody = await beforeFix.json()
  expect(beforeFix.status === 400, '修复前形状：带点工具名被供应商 400 拒绝', `HTTP ${beforeFix.status}`)
  expect(
    /Invalid 'tools\[0\]\.function\.name'/.test(beforeFixBody?.error?.message ?? ''),
    '400 原文与线上一致（Invalid tools[0].function.name pattern）',
    beforeFixBody?.error?.message ?? '',
  )
  const afterFixControl = await buggyRequest('struct_get_document')
  expect(afterFixControl.status === 200, '同一请求改用下划线名即通过供应商校验', `HTTP ${afterFixControl.status}`)
  const cadBeforeFix = await buggyRequest('cad.create_line')
  expect(cadBeforeFix.status === 400, '客户端工具带点名同样会被 400（cad.create_line）', `HTTP ${cadBeforeFix.status}`)

  child = startServer('P96 struct')
  await waitForServer(180000)

  const patched = await api('api/settings/update', {
    method: 'POST',
    body: JSON.stringify({
      ns: 'bio-plugin-ai',
      patch: { provider: 'deepseek', baseUrl: MODEL_BASE, apiKey: 'sk-p96-test', model: 'fake-model' },
    }),
  })
  expect(patched.status === 200, 'AI 设置热更新成功（指向假模型）', `HTTP ${patched.status}`)
  const aiStatus = await waitUntil(async () => {
    const status = await api('api/ai/status')
    return status.body?.configured === true ? status.body : false
  }, 'AI 服务已配置（指向假模型）')
  expect(aiStatus.model === 'fake-model', 'AI 使用假模型', String(aiStatus.model))

  // 服务端网关仍是 16 条真实带点工具名：规范化只发生在模型侧。
  const gatewayTools = await api('api/tools')
  const gatewayNames = (gatewayTools.body?.tools ?? []).map((tool) => tool.name)
  expect(
    gatewayNames.length === 16 && gatewayNames.includes('struct.get_document'),
    '服务端 /api/tools 仍用 16 个真实带点名（不受影响）',
    gatewayNames.join(', '),
  )

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1500, height: 1200 } })
  const page = await context.newPage()
  const consoleErrors = []
  const debugLines = []
  const httpErrors = []
  const chatRequests = []
  page.on('console', (message) => {
    const text = message.text()
    if (message.type() === 'error') consoleErrors.push(text)
    if (message.type() === 'debug' && text.includes('工具函数名映射')) debugLines.push(text)
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/ai/chat') chatRequests.push(request)
  })
  page.on('response', (response) => {
    if (response.status() >= 400) httpErrors.push(`${response.status()} ${response.url()}`)
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 180000 })
  await page.waitForSelector('.bio-tree-group-header', { timeout: 180000 })
  await waitUntil(async () => {
    const state = await api('api/struct/state')
    return state.status === 200 && state.body?.document != null ? state.body : null
  }, '首屏工作台打开门式刚架')
  await page.waitForTimeout(3000)

  // 面板里仍然是用户能认的真实名（点号），与模型侧无关。
  // 注意：P92 之后 struct profile **不装 CAD**，所以这里是 16 个服务端工具；
  // 15 个 CAD 工具在 cad-only profile 里单独验证（见 §3b）。
  await openDrawer(page)
  const chips = (await page.locator('.bio-ai-tool-chip').allInnerTexts()).map((text) => text.trim())
  expect(chips.length === 16, 'struct profile：AI 面板 16 个服务端工具（P92 后不含 CAD）', `${chips.length} 个`)
  expect(
    chips.includes('struct.get_document'),
    '面板工具清单显示真实带点名 struct.get_document',
    chips.slice(0, 6).join(', '),
  )

  // ── 1. 只读工具：模型侧 sanitized 名 → 真工具 + 面板真实名 ──
  const readRow = await chat(page, '读取当前结构文档', 'struct.get_document')
  expect(readRow.includes('只读，未修改模型'), '只读工具行标签可见', readRow.slice(0, 100))
  const assistantText = await waitUntil(async () => {
    const texts = await bubbleTexts(page)
    return texts.find((text) => text.includes('已读取') && text.includes('门式刚架')) ?? false
  }, '助手最终文本（已读取门式刚架）')
  expect(assistantText.includes('4 个构件'), '助手文本显示「4 个构件」', assistantText.slice(0, 100))
  await shot(page, 'p96-01-tool-call-ok.png')

  // ── 2. 模型侧请求证据：16 个服务端名字全部合法、无点号、≤64 ──
  const toolRequests = fake.requests.filter((request) => request.toolNames.length > 0)
  expect(toolRequests.length >= 1, '收到带 tools 的模型请求', `${toolRequests.length} 次`)
  // buggyRequest / 对照请求是单工具 direct 调用，从证据里排除。
  const structAppRequests = toolRequests.filter((request) => request.toolNames.length === 16)
  expect(structAppRequests.length >= 1, 'struct profile 请求包含 16 个 function 名', `${structAppRequests.length} 次`)
  const names = structAppRequests.at(-1).toolNames
  const illegal = names.filter((name) => typeof name !== 'string' || !NAME_PATTERN.test(name))
  const tooLong = names.filter((name) => typeof name === 'string' && name.length > NAME_MAX)
  expect(illegal.length === 0, '模型侧 tools[].function.name 全部匹配 ^[a-zA-Z0-9_-]+$', illegal.join(', '))
  expect(tooLong.length === 0, '模型侧 function 名全部 ≤ 64', tooLong.join(', '))
  expect(
    names.includes('struct_get_document') && names.includes('struct_update_member'),
    'sanitized 名包含 struct_get_document / struct_update_member',
    names.filter((name) => name.startsWith('struct_')).slice(0, 8).join(', '),
  )
  expect(
    !names.some((name) => name.includes('.')),
    'struct profile 发给模型的 16 个名字里没有任何点号',
    names.filter((name) => name.includes('.')).join(', '),
  )
  // 真实名仍以 canonical 形式留在描述里（模型可读、用户可认）
  const descriptions = structAppRequests.at(-1).toolDescriptions
  expect(
    (descriptions['struct_get_document'] ?? '').includes('canonical: struct.get_document'),
    'struct_get_document 的描述保留 canonical 真实名',
    (descriptions['struct_get_document'] ?? '').slice(0, 120),
  )

  // ── 3. 可逆变更：sanitized 提案 → 真实工具执行 ─────────────────
  const updateRow = await chat(page, '把 B1 的截面改成 6 号', 'struct.update_member', {
    onProposal: async () => {
      // 提案卡显示的是真实工具名 / 字段，不是模型侧的 struct_update_member。
      const card = page.locator('.bio-ai-proposal:not(.is-hidden)').last()
      expect((await card.innerText()).includes('应用'), '提案卡可用', (await card.innerText()).slice(0, 100))
      // 展开「查看证据」：里面的 tool 字段必须是真实名（模型名只存在于请求里）。
      await card.locator('button[data-act="evidence"]').click()
      await page.waitForTimeout(300)
      const evidenceText = await card.locator('.bio-ai-proposal-evidence').innerText()
      expect(
        evidenceText.includes('"tool": "struct.update_member"'),
        '提案证据里 tool 是真实名 struct.update_member',
        evidenceText.slice(0, 160),
      )
      await shot(page, 'p96-02-proposal-real-name.png')
    },
  })
  expect(updateRow.includes('struct.update_member'), '提案应用后工具行显示真实名', updateRow.slice(0, 120))
  const afterUpdate = await api('api/struct/state')
  const b1 = (afterUpdate.body?.document?.members ?? []).find((member) => member.id === 2)
  expect(b1?.sectionId === 6, 'B1 截面真的被改成 #6（模型侧名字没有丢失映射）', String(b1?.sectionId))

  // ── 4. 未知工具名：可读错误、循环继续 ─────────────────────────
  const unknownRow = await chat(page, '调用一个不存在的工具', 'struct_bogus_tool')
  expect(unknownRow.includes('未知工具'), '未知工具行显示可读错误「未知工具」', unknownRow.slice(0, 160))
  expect(unknownRow.includes('可用工具'), '错误里列出可用模型名，便于自我修正', unknownRow.slice(0, 160))
  const assistantAfterUnknown = await waitUntil(async () => {
    const texts = await bubbleTexts(page)
    return texts.find((text) => text.includes('struct_bogus_tool')) ?? false
  }, '未知工具之后助手仍能继续回复')
  expect(assistantAfterUnknown !== false, '未知工具不中断循环：模型看到错误后继续回话')
  await shot(page, 'p96-03-unknown-tool-error.png')

  // ── 5. 调试日志记录映射 ───────────────────────────────────────
  expect(debugLines.length >= 1, 'console.debug 记录 sanitized → real 映射', debugLines[0]?.slice(0, 160) ?? '无')
  expect(
    debugLines.some((line) => line.includes('struct_get_document') && line.includes('struct.get_document')),
    '映射日志包含 struct_get_document → struct.get_document',
    debugLines[0]?.slice(0, 200) ?? '',
  )

  // ── 5b. cad-only：15 个客户端工具也走同一套规范化 ─────────────
  // P92 之后 struct 不装 CAD，因此"15 客户端 + 16 服务端"无法在同一 profile
  // 同时出现；这里切到 cad-only 单独验证客户端工具的模型侧名字。
  const switched = await switchProfile('cad-only')
  expect(switched.status === 200, '切换到 cad-only profile', `HTTP ${switched.status}`)
  // profile 切换会重建插件运行时；设置文件还在，但内存里的 AI 配置要再落一次，
  // 否则面板重挂后会显示"未配置"（这是切换的既有行为，不是本任务要改的）。
  const repatched = await api('api/settings/update', {
    method: 'POST',
    body: JSON.stringify({
      ns: 'bio-plugin-ai',
      patch: { provider: 'deepseek', baseUrl: MODEL_BASE, apiKey: 'sk-p96-test', model: 'fake-model' },
    }),
  })
  expect(repatched.status === 200, 'cad-only 下重新指向假模型', `HTTP ${repatched.status}`)
  await waitUntil(async () => {
    const status = await api('api/ai/status')
    return status.body?.configured === true ? status.body : false
  }, 'cad-only 下 AI 已配置（指向假模型）')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 180000 })
  await page.waitForTimeout(2500)
  await openDrawer(page)
  const cadChips = (await page.locator('.bio-ai-tool-chip').allInnerTexts()).map((text) => text.trim())
  expect(cadChips.length === 15, 'cad-only：AI 面板 15 个客户端 CAD 工具', `${cadChips.length} 个`)
  expect(
    cadChips.includes('cad.get_state') && cadChips.includes('cad.create_line'),
    'cad-only 面板显示真实带点名（cad.get_state / cad.create_line）',
    cadChips.slice(0, 4).join(', '),
  )

  const cadRow = await chat(page, '读取图纸状态', 'cad.get_state')
  expect(cadRow.includes('cad.get_state'), 'CAD 工具行显示真实名 cad.get_state', cadRow.slice(0, 120))
  const cadAssistant = await waitUntil(async () => {
    const texts = await bubbleTexts(page)
    return texts.find((text) => text.includes('cad_get_state')) ?? false
  }, 'CAD 工具之后的助手文本')
  expect(cadAssistant !== false, 'CAD 只读调用完成，助手继续回话')
  await shot(page, 'p96-04-cad-client-name.png')

  const cadAppRequests = fake.requests.filter((request) => request.toolNames.length === 15)
  expect(cadAppRequests.length >= 1, 'cad-only 请求包含 15 个 function 名', `${cadAppRequests.length} 次`)
  const cadNames = cadAppRequests.at(-1).toolNames
  const cadDescriptions = cadAppRequests.at(-1).toolDescriptions
  expect(
    cadNames.filter((name) => typeof name !== 'string' || !NAME_PATTERN.test(name)).length === 0,
    'cad-only 模型侧 function 名全部匹配 pattern',
    cadNames.join(', '),
  )
  expect(
    cadNames.includes('cad_get_state') && cadNames.includes('cad_create_line'),
    'CAD sanitized 名包含 cad_get_state / cad_create_line',
    cadNames.slice(0, 6).join(', '),
  )
  expect(!cadNames.some((name) => name.includes('.')), 'cad-only 名字里没有任何点号')
  expect(
    (cadDescriptions['cad_get_state'] ?? '').includes('canonical: cad.get_state'),
    'cad_get_state 的描述保留 canonical 真实名',
    (cadDescriptions['cad_get_state'] ?? '').slice(0, 120),
  )
  expect(
    debugLines.some((line) => line.includes('cad_get_state') && line.includes('cad.get_state')),
    '映射日志也包含 cad_get_state → cad.get_state',
    debugLines.at(-1)?.slice(0, 200) ?? '',
  )

  // ── 6. 控制台 / HTTP 错误 ────────────────────────────────────
  const unexpectedConsole = consoleErrors.filter(
    (text) => !/status of (?:400|503)/.test(text) && !/Failed to load resource/.test(text),
  )
  expect(unexpectedConsole.length === 0, '控制台 0 error（故意的 400/既有 503 除外）', unexpectedConsole.join(' | '))
  const unexpectedHttp = httpErrors.filter((line) => !line.startsWith('400 ') && !line.startsWith('503 '))
  expect(unexpectedHttp.length === 0, '页面无意外 4xx/5xx（400/503 为预期）', unexpectedHttp.join(' | '))

  // ── 证据落盘：每个模型请求的 tools 名单 + 校验结果 ─────────────
  const evidence = {
    generatedAt: new Date().toISOString(),
    pattern: '^[a-zA-Z0-9_-]+$',
    maxLength: NAME_MAX,
    beforeFix: {
      requestToolName: 'struct.get_document',
      status: beforeFix.status,
      error: beforeFixBody?.error ?? null,
    },
    afterFix: {
      controlToolName: 'struct_get_document',
      status: afterFixControl.status,
    },
    structProfile: {
      count: names.length,
      toolNames: names,
      allLegal: illegal.length === 0 && tooLong.length === 0,
    },
    cadOnlyProfile: {
      count: cadNames.length,
      toolNames: cadNames,
      allLegal: cadNames.every((name) => typeof name === 'string' && NAME_PATTERN.test(name) && name.length <= NAME_MAX),
    },
    requests: fake.requests.map((request) => ({
      toolNames: request.toolNames,
      invalid: request.invalid,
    })),
  }
  writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8')
  note(`证据写入 ${EVIDENCE_PATH}`)
  note(`struct profile 模型侧 tools（${names.length}）：${names.join(', ')}`)
  note(`cad-only profile 模型侧 tools（${cadNames.length}）：${cadNames.join(', ')}`)
} catch (error) {
  exitCode = 1
  note(`FATAL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (fake !== null) {
    await new Promise((resolvePromise) => fake.server.close(() => resolvePromise()))
  }
  await stopServer(child)
  const passed = checks.filter((check) => check.pass).length
  note(`\n结果：${passed} / ${checks.length} PASS`)
  for (const check of checks.filter((entry) => !entry.pass)) {
    note(`未通过：${check.label}${check.detail === '' ? '' : `（${check.detail}）`}`)
  }
  note(`演示服务 stdout/stderr 摘要：\n${serverLines.slice(-20).join('\n')}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  note(`日志写入 ${LOG_PATH}`)
  if (checks.some((check) => !check.pass)) exitCode = 1
  process.exitCode = exitCode
}
