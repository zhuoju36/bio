/**
 * P94 真机验收：AI 助手发送后的可见反馈（发送展开 / 工具行 / 完成标记 / 失败 / 未读）。
 *
 * 用法（仓库根目录，先确认 **5150**（服务）与 **5149**（假模型）空闲；
 * 5151–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p94-acceptance.mjs
 *
 * 脚本自起两个进程：
 *  - 演示服务（5150，数据 `/tmp/p94-data`，工作区 `/tmp/p94-workspace`，
 *    DRAFT_MODULE / FEMRS_MODULE 指向本机构建产物，**不带**任何 API Key 环境变量）；
 *  - 本地假模型（5149，OpenAI 兼容 `/chat/completions`）：链路上每一段都是真的
 *    （真网关、真工具、真文档、真会话），只有"模型回什么"是脚本定的。
 *
 * 验收点：
 *  1. 发送即展开抽屉：用户气泡立刻出现，工具行带「只读，未修改模型」，助手最终文本可见；
 *  2. busy 时输入框禁用、折叠条显示「思考中…」spinner；
 *  3. 工具失败保留「失败」标签；模型 502 时红色错误气泡 + 折叠条「✕ 失败」+ 原文可读；
 *  4. 模型只调工具、不写正文时补「✓ 已完成（N 个工具调用）」；
 *  5. 收起抽屉后仍能看到 spinner；结果到达后留未读点，点状态区展开并清除未读；
 *  6. `configured:false`（真实无 Key）时不发 `/api/ai/chat`，显示「AI 未配置」+「去设置」。
 *
 * 截图：p94-01-send-expanded.png、p94-02-tool-success.png、p94-03-error-visible.png、
 *       p94-04-collapsed-busy.png、p94-05-unconfigured.png
 * 日志：p94-verify-log.txt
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
const PORT = Number(process.env.BIO_P94_PORT ?? 5150)
const MODEL_PORT = Number(process.env.BIO_P94_MODEL_PORT ?? 5149)
const BASE = `http://127.0.0.1:${PORT}/`
const MODEL_BASE = `http://127.0.0.1:${MODEL_PORT}`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p94-data'
const WORKSPACE_DIR = '/tmp/p94-workspace'
const LOG_PATH = resolve(HERE, 'p94-verify-log.txt')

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

/**
 * 假的 OpenAI 兼容响应。`delayMs` 用来验证"抽屉收起时仍能看到进度"。
 */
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
  return `工具返回：${JSON.stringify(value).slice(0, 160)}`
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
      const userText =
        [...messages].reverse().find((message) => message.role === 'user')?.content ?? ''

      const reply = () => {
        // ① 模型接口 502：错误必须原样出现在可见区
        if (userText.includes('故意失败')) {
          response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ error: { message: '上游模型不可用（脚本注入的 502）' } }))
          return
        }

        let message
        if (last?.role === 'tool') {
          if (userText.includes('只调工具')) {
            // ② 只调工具、不写正文：面板必须补完成标记
            message = modelReply({ content: null })
          } else {
            const assistant = [...messages]
              .reverse()
              .find((entry) => entry.role === 'assistant' && Array.isArray(entry.tool_calls))
            const toolName = assistant?.tool_calls?.[0]?.function?.name ?? '工具'
            message = modelReply({ content: `${toolName} → ${summarizeOutcome(String(last.content ?? ''))}` })
          }
        } else if (userText.includes('只调工具') || userText.includes('读取')) {
          message = modelReply({ toolCall: { name: 'struct.get_document', args: {} } })
        } else if (userText.includes('失败工具') || userText.includes('会失败的工具')) {
          // 工具层失败（200 + {ok:false}）：工具行要保留「失败」标签
          message = modelReply({ toolCall: { name: 'struct.get_member', args: { id: 999999 } } })
        } else if (userText.includes('慢')) {
          message = modelReply({ content: '慢回答：已完成。' })
        } else {
          message = modelReply({ content: '我只会按要求调用工具。' })
        }

        const text = JSON.stringify(message)
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        response.end(text)
      }

      // 「慢」场景：延迟 2000 ms，留出"收起抽屉 / 看 spinner"的窗口
      if (userText.includes('慢')) setTimeout(reply, 2000)
      else reply()
    })
  })
  return { server, requests }
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

let serverLines = []
let child = null

function startServer(label) {
  note(`启动演示服务（${label}）：端口 ${PORT}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}`)
  // 明确不带任何 API Key：第五个场景要验证"真实未配置"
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

/* ─────────────────────────── 浏览器动作 ─────────────────────────── */

const stateVisible = (page) => page.locator('.bio-ai-state:not(.is-hidden)').last()
const drawerVisible = (page) => page.locator('.bio-ai-drawer:not(.is-hidden)')
const bubbleTexts = async (page) =>
  (await page.locator('.bio-ai-msg .bio-ai-bubble').allInnerTexts()).map((text) => text.trim())

async function shot(page, name) {
  await page.waitForTimeout(250)
  const path = resolve(HERE, name)
  await page.screenshot({ path })
  note(`截图 ${name}`)
}

/** 只截会话抽屉（工具行/气泡的细节证据）。 */
async function shotDrawer(page, name) {
  await page.waitForTimeout(250)
  const path = resolve(HERE, name)
  await page.locator('.bio-ai-drawer').screenshot({ path })
  note(`截图 ${name}`)
}

/** 发一条消息，并等到"抽屉展开 + 用户气泡出现"（不等待模型回复）。 */
async function send(page, text) {
  await page.fill('.bio-ai-input', text)
  await page.press('.bio-ai-input', 'Enter')
  await drawerVisible(page).waitFor({ state: 'attached', timeout: 15000 })
  await waitUntil(
    async () => {
      const texts = await bubbleTexts(page)
      return texts.some((entry) => entry.includes(text))
    },
    `用户气泡「${text}」`,
    15000,
  )
  note(`发送「${text}」：抽屉已展开、用户气泡已出现`)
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
  note(`假模型监听 ${MODEL_BASE}`)

  child = startServer('P94 struct')
  await waitForServer(180000)

  const patched = await api('api/settings/update', {
    method: 'POST',
    body: JSON.stringify({
      ns: 'bio-plugin-ai',
      patch: { provider: 'deepseek', baseUrl: MODEL_BASE, apiKey: 'sk-p94-test', model: 'fake-model' },
    }),
  })
  expect(patched.status === 200, 'AI 设置热更新成功（指向假模型）', `HTTP ${patched.status}`)
  const aiStatus = await waitUntil(async () => {
    const status = await api('api/ai/status')
    return status.body?.configured === true ? status.body : false
  }, 'AI 服务已配置（指向假模型）')
  expect(aiStatus.model === 'fake-model', 'AI 使用假模型', String(aiStatus.model))

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1500, height: 1200 } })
  const page = await context.newPage()
  const consoleErrors = []
  const httpErrors = []
  let chatRequests = 0
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/ai/chat') chatRequests += 1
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

  // ── 1. 发送即展开 + 工具成功 + 助手文本 ────────────────────
  expect(
    (await page.locator('.bio-ai-drawer.is-hidden').count()) === 1,
    '初始抽屉收起（发送前看不到对话）',
  )
  await send(page, '读取当前结构文档')
  expect(
    (await page.locator('.bio-ai-drawer.is-hidden').count()) === 0,
    '发送后抽屉自动展开（不需要手动 Ctrl+L）',
  )
  expect(
    (await page.locator('.bio-ai-msg .bio-ai-bubble').first().innerText()).includes('读取当前结构文档'),
    '用户气泡出现在对话里',
  )

  const toolRow = await waitUntil(async () => {
    const rows = page.locator('.bio-ai-tool')
    if ((await rows.count()) === 0) return false
    const text = await rows.last().innerText()
    return text.includes('struct.get_document') ? text : false
  }, '工具行 struct.get_document')
  expect(toolRow.includes('只读，未修改模型'), '工具行标签「只读，未修改模型」可见', toolRow.slice(0, 120))
  expect(!toolRow.includes('失败'), '只读工具成功，没有失败标签')

  const assistantText = await waitUntil(async () => {
    const texts = await bubbleTexts(page)
    return texts.find((text) => text.includes('已读取') && text.includes('门式刚架')) ?? false
  }, '助手最终文本')
  expect(assistantText.includes('4 个构件'), '助手最终文本显示「4 个构件」', assistantText.slice(0, 120))
  const doneState = stateVisible(page)
  expect((await doneState.count()) === 1, '折叠条显示完成状态')
  expect((await doneState.innerText()).includes('已完成'), '完成状态文案「✓ 已完成」', await doneState.innerText())
  await shot(page, 'p94-01-send-expanded.png')

  await page.locator('.bio-ai-tool').last().scrollIntoViewIfNeeded()
  await shotDrawer(page, 'p94-02-tool-success.png')

  // ── 2. 工具层失败：工具行保留「失败」标签 ───────────────────
  await send(page, '调用一个会失败的工具')
  const failedToolRow = await waitUntil(async () => {
    const rows = page.locator('.bio-ai-tool')
    const text = await rows.last().innerText()
    return text.includes('struct.get_member') ? text : false
  }, '工具行 struct.get_member')
  expect(failedToolRow.includes('失败'), '工具失败行有「失败」标签', failedToolRow.slice(0, 140))

  // ── 3. 只调工具、无正文：完成标记 ──────────────────────────
  await send(page, '只调工具，不要写正文')
  const marker = await waitUntil(async () => {
    const rows = page.locator('.bio-ai-msg.is-done')
    if ((await rows.count()) === 0) return false
    return rows.last().innerText()
  }, '完成标记')
  expect(marker.includes('✓ 已完成（1 个工具调用）'), '无正文时补「✓ 已完成（1 个工具调用）」', marker.slice(0, 120))
  expect(
    (await page.locator('.bio-ai-msg .bio-ai-bubble').last().innerText()).includes('已完成'),
    '完成标记是最后一条可见消息',
  )

  // ── 4. 模型 502：红色错误气泡 + 折叠条 ✕ 失败 ─────────────
  await send(page, '请故意失败，返回 502')
  const errorText = await waitUntil(async () => {
    const rows = page.locator('.bio-ai-msg.is-error')
    if ((await rows.count()) === 0) return false
    return rows.last().innerText()
  }, '红色错误气泡')
  expect(errorText.includes('模型接口返回 502'), '错误气泡保留服务端原文「模型接口返回 502」', errorText.slice(0, 160))
  const errorState = stateVisible(page)
  expect((await errorState.innerText()).includes('失败'), '折叠条显示「✕ 失败」', await errorState.innerText())
  expect(
    (await errorState.getAttribute('class')).includes('is-failed'),
    '折叠条失败状态是红色样式（is-failed）',
  )
  expect(
    (await errorState.getAttribute('title')).includes('模型接口返回 502'),
    '折叠条悬停能看到错误原文',
  )
  await shot(page, 'p94-03-error-visible.png')

  // ── 5. 收起抽屉：spinner → 未读点 → 点开清除 ────────────────
  await page.fill('.bio-ai-input', '慢一点回答')
  await page.press('.bio-ai-input', 'Enter')
  await drawerVisible(page).waitFor({ state: 'attached', timeout: 15000 })
  expect(await page.locator('.bio-ai-input').isDisabled(), 'busy 时输入框禁用（避免重复发送）', '')
  await page.locator('.bio-ai-drawer-head button', { hasText: '收起 ▾' }).click()
  expect(
    (await page.locator('.bio-ai-drawer.is-hidden').count()) === 1,
    '用户收起抽屉',
  )
  const busyState = stateVisible(page)
  await busyState.waitFor({ state: 'visible', timeout: 5000 })
  expect(
    (await busyState.getAttribute('class')).includes('is-busy'),
    '收起后折叠条仍显示「思考中…」',
    await busyState.innerText(),
  )
  expect(
    !(await page.locator('.bio-ai-state-spinner').getAttribute('class')).includes('is-hidden'),
    '折叠条 spinner 可见',
  )
  await shot(page, 'p94-04-collapsed-busy.png')

  const unreadState = await waitUntil(async () => {
    const locator = page.locator('.bio-ai-state.is-unread:not(.is-hidden)')
    return (await locator.count()) > 0 ? locator.last() : false
  }, '未读点（结果在抽屉收起期间到达）', 20000)
  expect(
    (await page.locator('.bio-ai-drawer.is-hidden').count()) === 1,
    '结果到达不会擅自弹开抽屉（留未读点）',
  )
  expect(
    !(await page.locator('.bio-ai-state-unread').getAttribute('class')).includes('is-hidden'),
    '折叠条出现未读圆点',
  )
  await unreadState.click()
  await page.waitForTimeout(300)
  expect(
    (await page.locator('.bio-ai-drawer.is-hidden').count()) === 0,
    '点状态区展开抽屉',
  )
  expect(
    (await page.locator('.bio-ai-state-unread').getAttribute('class')).includes('is-hidden'),
    '展开后未读点清除',
  )
  const slowReply = await waitUntil(async () => {
    const texts = await bubbleTexts(page)
    return texts.find((text) => text.includes('慢回答：已完成。')) ?? false
  }, '慢场景的助手回复')
  expect(slowReply !== false, '展开后能看到完整对话（含收起期间到达的回复）')
  expect(!(await page.locator('.bio-ai-input').isDisabled()), '这一轮结束后输入框恢复可用')

  // ── 6. 真实未配置：不发请求，显示设置指引 ──────────────────
  const reset = await api('api/settings/reset', {
    method: 'POST',
    body: JSON.stringify({ ns: 'bio-plugin-ai' }),
  })
  expect(reset.status === 200, '重置 AI 设置为默认（移除测试 Key）', `HTTP ${reset.status}`)
  const statusAfterReset = await api('api/ai/status')
  expect(
    statusAfterReset.body?.configured === false,
    '/api/ai/status 真的回到 configured:false（环境里也没有 Key）',
    JSON.stringify(statusAfterReset.body),
  )

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 180000 })
  // 首屏打开工作区时外壳会重挂各槽位的面板（`setActiveWorkspace` → remountActive）。
  // 等树与文档都就绪、再给重挂一点时间，否则发送完的抽屉会被新实例的"默认收起"覆盖。
  await page.waitForSelector('.bio-tree-group-header', { timeout: 180000 })
  await waitUntil(async () => {
    const state = await api('api/struct/state')
    return state.status === 200 && state.body?.document != null ? state.body : null
  }, '重载后工作台打开门式刚架')
  await page.waitForTimeout(3000)
  await waitUntil(async () => {
    const label = await page.locator('.bio-ai-model').first().innerText()
    return label.includes('未配置') ? label : false
  }, '面板显示「未配置 API Key」')
  await page.waitForTimeout(1500)

  const chatBefore = chatRequests
  // 工作区收尾偶尔仍会重挂面板：以"抽屉真的展开且错误还在"为准重试，
  // 重试不会产生 chat 请求（未配置路径在发送前就停下）。
  let unconfiguredText = ''
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await page.fill('.bio-ai-input', '帮我算一下这条梁')
    await page.press('.bio-ai-input', 'Enter')
    unconfiguredText = await waitUntil(async () => {
      const rows = page.locator('.bio-ai-msg.is-error')
      if ((await rows.count()) === 0) return false
      return rows.last().innerText()
    }, '未配置的可操作文案', 15000)
    await page.waitForTimeout(500)
    const drawerStillOpen = (await page.locator('.bio-ai-drawer.is-hidden').count()) === 0
    const errorStillThere = (await page.locator('.bio-ai-msg.is-error').count()) > 0
    const inputStillFilled = (await page.inputValue('.bio-ai-input')) !== ''
    if (drawerStillOpen && errorStillThere && inputStillFilled) break
    note(`未配置场景第 ${attempt} 次发送后面板被重挂，等待后重试`)
    await page.waitForTimeout(1500)
  }
  expect(unconfiguredText.includes('AI 未配置'), '抽屉显示「AI 未配置」', unconfiguredText.slice(0, 120))
  expect(
    unconfiguredText.includes('设置 → AI 助手'),
    '文案给出明确路径「设置 → AI 助手」',
    unconfiguredText.slice(0, 160),
  )
  expect(chatRequests === chatBefore, '未配置时不发 /api/ai/chat 请求', `请求增量 ${chatRequests - chatBefore}`)
  expect(
    (await page.locator('.bio-ai-msg.is-error button', { hasText: '去设置' }).count()) === 1,
    '提供「去设置」真按钮（不是假按钮）',
  )
  expect(
    (await page.locator('.bio-ai-drawer.is-hidden').count()) === 0,
    '未配置时抽屉展开显示原因',
  )
  await shot(page, 'p94-05-unconfigured.png')

  await page.locator('.bio-ai-msg.is-error button', { hasText: '去设置' }).click()
  await page.waitForTimeout(400)
  expect(
    (await page.locator('.bio-settings.is-open').count()) === 1,
    '「去设置」真的打开平台设置页',
  )
  await waitUntil(async () => {
    const active = await page.locator('.bio-settings-nav-item.is-active').allInnerTexts()
    return active.some((text) => text.includes('AI 助手')) ? active : false
  }, '设置页定位到 AI 助手分区', 15000).then(() => {
    expect(true, '设置页定位到「AI 助手」分区')
  }).catch(() => {
    expect(false, '设置页定位到「AI 助手」分区（分区可能尚未加载）')
  })
  await page.locator('.bio-settings-close').click()

  // ── 控制台 / HTTP 错误 ─────────────────────────────────────
  // 502 是脚本故意注入的（案例 4），503 是既有 profile 能力缺失的降级响应；
  // 除此之外不允许出现 error。
  const unexpectedConsole = consoleErrors.filter(
    (text) => !/status of (?:502|503)/.test(text) && !/Failed to load resource/.test(text),
  )
  expect(unexpectedConsole.length === 0, '控制台 0 error（故意 502 与既有 503 除外）', unexpectedConsole.join(' | '))
  const unexpectedHttp = httpErrors.filter(
    (line) => !line.startsWith('502 ') && !line.startsWith('503 '),
  )
  expect(unexpectedHttp.length === 0, '页面无意外 4xx/5xx（502/503 为预期）', unexpectedHttp.join(' | '))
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
  note(`演示服务 stderr / stdout 摘要：\n${serverLines.slice(-20).join('\n')}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  note(`日志写入 ${LOG_PATH}`)
  if (checks.some((check) => !check.pass)) exitCode = 1
  process.exitCode = exitCode
}
