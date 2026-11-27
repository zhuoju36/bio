/**
 * P102 真机验收：项目级 AI 工具（保存 / 打开 / 导出）+ 网关不可逆确认。
 *
 * 用法（仓库根目录，先确认 **5148**（演示服务）与 **5149**（假模型）空闲；
 * 5150–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p102-acceptance.mjs
 *
 * 脚本自起两个进程：
 *  - 演示服务（5148，数据 `/tmp/p102-data`，工作区 `/tmp/p102-workspace`，
 *    `BIO_PROFILE=struct`，FEMRS_MODULE / DRAFT_MODULE 指向本机构建产物）；
 *  - 本地假模型（5149，OpenAI 兼容 `/chat/completions`）：链路上每一段都是真的
 *    （真网关、真工具、真磁盘、真会话），只有"模型下一步调哪个工具"是脚本定的。
 *
 * 验收点（真面板 + 真磁盘，不 mock 工具）：
 *  1. 保存：打开磁盘项目 → 改构件 → `struct.save` → `project.json` 真的变化，
 *     工具行显示相对路径，且不可逆操作有**二次确认**（截图 p102-04）；
 *  2. 打开：当前有未保存修改时 `struct.open` 被拒（服务端要求 discard:true），
 *     带 discard 后切到另一项目：`/api/struct/state` 与模型树都换成新文档；
 *  3. 导出：求解后 `struct.export_results` 把 CSV 写进**当前项目目录**；
 *     `path: '../escape.csv'` 被拒且项目外没有文件；
 *  4. 网关：缺顶层 confirmed 一律 403 `tool-confirmation-required`；把 confirmed
 *     写进 arguments 不算确认；
 *  5. cad-only：`/api/tools` 不列这些工具，经网关调用得到 403 tool-not-in-profile；
 *  6. 控制台 0 error（预期内的 403 确认探测与既有 503 除外）。
 *
 * 截图：p102-01-save.png、p102-02-open.png、p102-03-export.png、p102-04-confirm.png
 * 日志：p102-verify-log.txt；说明：p102-acceptance.md
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P102_PORT ?? 5148)
const MODEL_PORT = Number(process.env.BIO_P102_MODEL_PORT ?? 5149)
const BASE = `http://127.0.0.1:${PORT}/`
const MODEL_BASE = `http://127.0.0.1:${MODEL_PORT}`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p102-data'
const WORKSPACE_DIR = '/tmp/p102-workspace'
const LOG_PATH = resolve(HERE, 'p102-verify-log.txt')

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

/** 项目级不可逆工具的真实名（提案证据里是真实名）。 */
const IRREVERSIBLE = new Set([
  'struct.open',
  'struct.save',
  'struct.export_results',
  'struct.export_model',
])

/**
 * 每个用户回合的脚本化工具序列（模型侧名字是 sanitized：点 → 下划线）。
 *
 * 唯一被脚本决定的是"模型下一步调什么"；工具本身、网关、磁盘、会话全是真的。
 */
const SCENARIOS = {
  save: [
    { name: 'struct_open', args: { workspace: 'default:proj-a' } },
    { name: 'struct_update_member', args: { id: 2, member: { name: 'B1-AI保存' } } },
    { name: 'struct_save', args: {} },
  ],
  open: [
    { name: 'struct_update_member', args: { id: 2, member: { name: 'B1-未保存' } } },
    { name: 'struct_open', args: { workspace: 'default:proj-b' } },
    { name: 'struct_open', args: { workspace: 'default:proj-b', discard: true } },
  ],
  export: [
    { name: 'struct_export_results', args: {} },
    { name: 'struct_export_results', args: { path: '../escape.csv' } },
  ],
}

function scenarioOf(userText) {
  if (userText.includes('保存')) return { key: 'save', steps: SCENARIOS.save, done: '保存流程完成' }
  if (userText.includes('打开')) return { key: 'open', steps: SCENARIOS.open, done: '打开流程完成' }
  if (userText.includes('导出')) return { key: 'export', steps: SCENARIOS.export, done: '导出流程完成' }
  return null
}

/** 一条假的 OpenAI 兼容响应：要么纯文本，要么一个 tool_call。 */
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
                    function: {
                      name: toolCall.name,
                      arguments: JSON.stringify(toolCall.args ?? {}),
                    },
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

/**
 * 假模型：按"最后一条 user 消息属于哪个场景 + 本回合已经调过几个工具"决定下一步。
 *
 * 只读链路之外的一切都真实：工具名映射、网关、确认、磁盘写。
 */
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
      requests.push({ messages, tools })

      const lastUserIndex = messages.findLastIndex((message) => message.role === 'user')
      const userText = lastUserIndex < 0 ? '' : String(messages[lastUserIndex].content ?? '')
      const scenario = scenarioOf(userText)
      const step = messages
        .slice(lastUserIndex + 1)
        .filter((message) => message.role === 'assistant' && Array.isArray(message.tool_calls))
        .length

      let message
      if (scenario !== null && step < scenario.steps.length) {
        message = modelReply({ toolCall: scenario.steps[step] })
      } else if (scenario !== null) {
        message = modelReply({ content: `${scenario.done}（脚本化的模型回复）。` })
      } else {
        message = modelReply({ content: '我只会按脚本调用工具。' })
      }
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(message))
    })
  })
  return { server, requests }
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

let serverLines = []
let child = null

function baseEnv() {
  const env = { ...process.env }
  for (const key of ['DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'KIMI_API_KEY', 'BIO_AI_API_KEY']) {
    delete env[key]
  }
  return {
    ...env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    DRAFT_MODULE,
    DRAFT_GEOM_MODULE,
    FEMRS_MODULE,
  }
}

function startServer({ profile, label }) {
  note(`启动演示服务（${label}）：端口 ${PORT}，profile ${profile}，数据 ${DATA_DIR}`)
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: { ...baseEnv(), BIO_PROFILE: profile },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  serverLines = []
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
  return { status: response.status, body, text }
}

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 150) {
  const started = Date.now()
  let last = null
  while (Date.now() - started < timeoutMs) {
    try {
      last = await run()
      if (last) return last
    } catch {
      // 页面可能正在重绘 / 请求在重连
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── 浏览器动作 ─────────────────────────── */

const stateVisible = (page) => page.locator('.bio-ai-state:not(.is-hidden)').last()
const drawerVisible = (page) => page.locator('.bio-ai-drawer:not(.is-hidden)')
const proposalVisible = async (page) =>
  (await page.locator('.bio-ai-proposal:not(.is-hidden)').count()) > 0

async function stateText(page) {
  const state = stateVisible(page)
  if ((await state.count()) === 0) return ''
  return (await state.innerText()).trim()
}

async function bubbleTexts(page) {
  return (await page.locator('.bio-ai-msg .bio-ai-bubble').allInnerTexts()).map((text) => text.trim())
}

async function shot(page, name) {
  await page.waitForTimeout(250)
  const path = resolve(HERE, name)
  await page.screenshot({ path })
  note(`截图 ${name}`)
}

/** 发一条消息，并等到"抽屉展开 + 用户气泡出现"（不等待模型回复）。 */
async function send(page, text) {
  await page.fill('.bio-ai-input', text)
  await page.press('.bio-ai-input', 'Enter')
  await drawerVisible(page).waitFor({ state: 'attached', timeout: 15000 })
  await waitUntil(async () => {
    const texts = await bubbleTexts(page)
    return texts.some((entry) => entry.includes(text))
  }, `用户气泡「${text}」`, 15000)
  note(`发送「${text}」：抽屉已展开、用户气泡已出现`)
}

/** 当前提案卡里的真实工具名与参数（evidence 是模型当时发出的调用，不加工）。 */
async function currentProposal(page) {
  const text = await page.locator('.bio-ai-proposal-evidence').textContent()
  try {
    const payload = JSON.parse(text ?? '{}')
    return {
      tool: typeof payload.tool === 'string' ? payload.tool : '',
      arguments: payload.arguments ?? {},
    }
  } catch {
    return { tool: '', arguments: {} }
  }
}

/** 工具行文本（最新的在最后）。 */
async function toolRows(page) {
  return (await page.locator('.bio-ai-tool').allInnerTexts()).map((text) => text.trim())
}

/**
 * 跑一个完整回合：等提案 → 应用（不可逆再确认一次）→ 等下一个提案或完成。
 *
 * @param options.onConfirm 每次二次确认弹出时调用（截图 / 断言用），返回后脚本
 *        才点「确认执行」。
 */
async function runTurn(page, text, options = {}) {
  await send(page, text)
  // 旧回合的「已完成」还在折叠条上：先等本回合真的开始（提案 / 思考 / 执行）。
  await waitUntil(async () => {
    if (await proposalVisible(page)) return true
    const state = await stateText(page)
    return (
      state.includes('思考中') ||
      state.includes('执行中') ||
      state.includes('等待确认') ||
      state.includes('失败')
    )
  }, `回合开始（${text}）`, 30000)

  const applied = []
  for (let round = 0; round < 12; round += 1) {
    const phase = await waitUntil(async () => {
      if (await proposalVisible(page)) return 'proposal'
      const state = await stateText(page)
      if (state.includes('已完成') || state.includes('失败')) return 'done'
      return false
    }, `提案或完成（${text}）`, 180000)
    if (phase === 'done') break

    const proposal = await currentProposal(page)
    expect(proposal.tool !== '', `提案卡带真实工具名（${text} 第 ${round + 1} 步）`, proposal.tool)
    await page
      .locator('.bio-ai-proposal:not(.is-hidden) button[data-act="apply"]')
      .click()
    if (IRREVERSIBLE.has(proposal.tool)) {
      const confirmRow = page.locator('.bio-ai-confirm')
      await confirmRow.waitFor({ state: 'visible', timeout: 30000 })
      const confirmText = await confirmRow.innerText()
      expect(
        confirmText.includes('不可撤销') && confirmText.includes('确认执行'),
        `不可逆操作弹出二次确认（${proposal.tool}）`,
        confirmText.replace(/\s+/gu, ' ').slice(0, 120),
      )
      if (typeof options.onConfirm === 'function') {
        await options.onConfirm({ page, proposal })
      }
      await confirmRow.locator('button', { hasText: '确认执行' }).click()
    }
    applied.push(proposal.tool)
    await page.waitForTimeout(400)
  }

  await waitUntil(async () => {
    const state = await stateText(page)
    return state.includes('已完成') || state.includes('失败')
  }, `回合完成（${text}）`, 180000)
  note(`回合「${text}」应用的工具：${applied.join(' → ')}`)
  return applied
}

/* ───────────────────────────── 磁盘夹具 ───────────────────────────── */

function writeProject(name, document, extraDirs = []) {
  const dir = join(WORKSPACE_DIR, name)
  mkdirSync(dir, { recursive: true })
  for (const extra of extraDirs) mkdirSync(join(dir, extra), { recursive: true })
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  return dir
}

function readProjectDocument(name) {
  return JSON.parse(readFileSync(join(WORKSPACE_DIR, name, 'project.json'), 'utf8'))
}

function memberNamed(document, name) {
  return Array.isArray(document.members)
    ? document.members.find((member) => member?.name === name)
    : undefined
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let fake = null
let browser = null
let exitCode = 0

try {
  // 任何 HTTP 响应（包括 404）都说明端口已被占用；只有连接被拒才算空闲。
  for (const [label, url] of [
    ['演示服务', `${BASE}api/profile`],
    ['假模型', `${MODEL_BASE}/models`],
  ]) {
    let occupied = false
    try {
      await fetch(url, { signal: AbortSignal.timeout(1200) })
      occupied = true
    } catch {
      occupied = false
    }
    if (occupied) throw new Error(`${label}端口已被占用：${url}`)
  }
  if (!existsSync(FEMRS_MODULE)) {
    throw new Error(
      `找不到 femrs 产物：${FEMRS_MODULE}（请先构建 wasm，或用 FEMRS_MODULE 指定）`,
    )
  }
  if (!existsSync(CHROME)) throw new Error(`找不到 Chromium：${CHROME}`)

  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  fake = startFakeModel()
  await new Promise((resolvePromise) => fake.server.listen(MODEL_PORT, '127.0.0.1', resolvePromise))
  note(`假模型监听 ${MODEL_BASE}`)

  child = startServer({ profile: 'struct', label: 'P102 struct' })
  await waitForServer(180000)

  const profile = await api('api/profile')
  expect(
    profile.body?.profile?.id === 'struct',
    '启动 profile = struct',
    String(profile.body?.profile?.id),
  )

  // ── 服务端工具表：16 + 4 = 20 ───────────────────────────────
  const tools = await api('api/tools')
  const toolNames = Array.isArray(tools.body?.tools)
    ? tools.body.tools.map((tool) => tool.name)
    : []
  for (const name of ['struct.save', 'struct.open', 'struct.export_results', 'struct.export_model']) {
    expect(toolNames.includes(name), `/api/tools 暴露 ${name}`)
  }
  expect(
    toolNames.length === 20,
    'struct profile 服务端工具 20 个（基线 16 + 项目级 4）',
    String(toolNames.length),
  )
  for (const tool of tools.body?.tools ?? []) {
    if (!['struct.save', 'struct.open', 'struct.export_results', 'struct.export_model'].includes(tool.name)) {
      continue
    }
    expect(tool.impact === 'irreversible', `${tool.name} 的 impact = irreversible`, String(tool.impact))
  }

  // ── 网关：缺顶层 confirmed 一律 403；arguments 里的 confirmed 不算 ──
  const noConfirm = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'struct.save' }),
  })
  expect(
    noConfirm.status === 403 && noConfirm.body?.error?.code === 'tool-confirmation-required',
    '缺 confirmed 的 struct.save → 403 tool-confirmation-required',
    `${noConfirm.status} ${noConfirm.body?.error?.code ?? ''}`,
  )
  const argsConfirm = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'struct.save', arguments: { confirmed: true } }),
  })
  expect(
    argsConfirm.status === 403 && argsConfirm.body?.error?.code === 'tool-confirmation-required',
    'confirmed 写进 arguments 不算确认（仍 403）',
    `${argsConfirm.status} ${argsConfirm.body?.error?.code ?? ''}`,
  )

  // ── 两个磁盘项目（内容来自真实夹具，保证可打开 / 可派生） ──
  const portal = await api('api/state?workspace=portal-frame')
  const cantilever = await api('api/state?workspace=cantilever')
  const portalDoc = portal.body?.projectDocument
  const cantileverDoc = cantilever.body?.projectDocument
  if (portalDoc === undefined || cantileverDoc === undefined) {
    throw new Error('无法从 /api/state 取到夹具文档；演示服务可能没有装配结构工作台')
  }
  const projectA = { ...portalDoc, guid: randomUUID() }
  const projectB = { ...cantileverDoc, guid: randomUUID() }
  const projADir = writeProject('proj-a', projectA)
  const projBDir = writeProject('proj-b', projectB, ['exports'])
  note(`写入磁盘项目：${projADir}（${projectA.members.length} 构件）、${projBDir}（${projectB.members.length} 构件）`)

  // ── 配置 AI 指向假模型 ─────────────────────────────────────
  const patched = await api('api/settings/update', {
    method: 'POST',
    body: JSON.stringify({
      ns: 'bio-plugin-ai',
      patch: {
        provider: 'deepseek',
        baseUrl: MODEL_BASE,
        apiKey: 'sk-p102-test',
        model: 'fake-model',
      },
    }),
  })
  expect(patched.status === 200, 'AI 设置热更新成功（指向假模型）', `HTTP ${patched.status}`)
  await waitUntil(async () => {
    const status = await api('api/ai/status')
    return status.body?.configured === true
  }, 'AI 服务已配置（指向假模型）')

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1500, height: 1200 } })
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
  await waitUntil(async () => {
    const headers = await page.locator('.bio-tree-group-header').allInnerTexts()
    return headers.length > 0
  }, '模型树出现组头', 180000)
  await waitUntil(async () => {
    const state = await api('api/struct/state')
    return state.status === 200 && state.body?.document != null
  }, '首屏工作台打开门式刚架')
  await page.waitForTimeout(3000)

  const treeBefore = (await page.locator('.bio-tree-group-header').allInnerTexts()).join(' | ')
  note(`初始模型树组头：${treeBefore}`)

  // ── 1. 保存：打开磁盘项目 → 改构件 → 保存（含二次确认） ───────
  const saveApplied = await runTurn(page, '按流程保存项目', {
    onConfirm: async ({ page: current, proposal }) => {
      if (proposal.tool === 'struct.save') {
        await shot(current, 'p102-04-confirm.png')
        expect(
          (await current.locator('.bio-ai-confirm-text').innerText()).includes('不可撤销'),
          '确认行说明这次操作不可撤销',
        )
      }
    },
  })
  expect(
    saveApplied.join(',') === 'struct.open,struct.update_member,struct.save',
    '保存回合按 open → 改构件 → save 执行',
    saveApplied.join(' → '),
  )

  const savedDocument = readProjectDocument('proj-a')
  expect(
    memberNamed(savedDocument, 'B1-AI保存') !== undefined || savedDocument.members?.[1]?.name === 'B1-AI保存',
    'struct.save 把构件改名的修改写进磁盘 project.json',
    JSON.stringify(savedDocument.members?.map((member) => member.name)),
  )
  expect(
    existsSync(join(projADir, 'project.json')) && readProjectDocument('proj-a').guid === projectA.guid,
    '保存目标是当前项目的 project.json（guid 未变）',
  )
  const saveRows = await toolRows(page)
  const saveRow = [...saveRows].reverse().find((text) => text.includes('struct.save')) ?? ''
  expect(
    saveRow.includes('proj-a/project.json') && !saveRow.includes('失败'),
    '保存工具行显示相对路径且成功',
    saveRow.replace(/\s+/gu, ' ').slice(0, 140),
  )
  await shot(page, 'p102-01-save.png')

  // ── 2. 打开：未保存保护 → discard 后切项目 ──────────────────
  const openApplied = await runTurn(page, '打开另一个项目')
  expect(
    openApplied.join(',') === 'struct.update_member,struct.open,struct.open',
    '打开回合：先改构件 → 无 discard 被拒 → 带 discard 成功',
    openApplied.join(' → '),
  )
  const openRows = await toolRows(page)
  const refusedRow = openRows.find((text) => text.includes('struct.open') && text.includes('失败')) ?? ''
  expect(
    refusedRow.includes('discard:true') && refusedRow.includes('未保存'),
    '未保存时 struct.open 被拒，工具行给出 discard:true 修法',
    refusedRow.replace(/\s+/gu, ' ').slice(0, 200),
  )
  const stateAfterOpen = await api('api/struct/state')
  expect(
    stateAfterOpen.body?.document?.name === '悬臂梁',
    'struct.open 后工作台文档切到 proj-b（悬臂梁）',
    String(stateAfterOpen.body?.document?.name),
  )
  expect(
    stateAfterOpen.body?.document?.members?.length === projectB.members.length,
    '工作台构件数与 proj-b 一致',
    `${stateAfterOpen.body?.document?.members?.length} vs ${projectB.members.length}`,
  )
  const treeAfter = await waitUntil(async () => {
    const headers = (await page.locator('.bio-tree-group-header').allInnerTexts()).join(' | ')
    return headers !== treeBefore ? headers : false
  }, '模型树随 struct.open 变化', 60000).catch(() => '')
  expect(treeAfter !== '' && treeAfter !== treeBefore, '模型树随 struct.open 变化', String(treeAfter).slice(0, 200))
  await shot(page, 'p102-02-open.png')

  // ── 3. 导出：先求解当前文档，再导出结果 / 越界路径被拒 ──────
  // 必须显式给 workspace：缺省值 'portal-frame' 会把工作台换回夹具（求解入口
  // 会按工作区解析并回写归属），那样导出的是另一份文档的结果。
  const solved = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: 'default:proj-b' }),
  })
  expect(solved.status === 200, '当前文档求解成功（导出前置）', `HTTP ${solved.status}`)
  const stateWithResult = await waitUntil(async () => {
    const state = await api('api/struct/state')
    const cases = state.body?.run?.result?.cases
    return cases !== undefined && Object.keys(cases).length > 0 ? state.body : false
  }, '求解结果进入工作台快照')

  const exportApplied = await runTurn(page, '导出结果')
  expect(
    exportApplied.join(',') === 'struct.export_results,struct.export_results',
    '导出回合：先导出成功 → 再导出越界路径',
    exportApplied.join(' → '),
  )

  const exportedFiles = readdirSync(projBDir).filter(
    (name) => /^results-\d{14}-\d{3}\.csv$/u.test(name),
  )
  expect(exportedFiles.length === 1, '默认文件名 results-<时间戳>.csv 写进当前项目目录', exportedFiles.join(','))
  const exportedPath = join(projBDir, exportedFiles[0] ?? '')
  const exportedText = exportedFiles.length === 1 ? readFileSync(exportedPath, 'utf8') : ''
  expect(exportedText.includes('# 结点位移'), '导出内容是真结果 CSV（有位移表）', exportedText.slice(0, 40))
  expect(
    exportedText.includes('# 支座反力') && exportedText.includes('# 平衡'),
    '导出内容包含反力 / 平衡表',
  )
  expect(existsSync(join(WORKSPACE_DIR, 'escape.csv')) === false, '越界路径没有在项目外创建文件')
  expect(
    readdirSync(projBDir).includes('escape.csv') === false,
    '越界路径没有被写进项目目录',
  )
  const exportRows = await toolRows(page)
  const failedExport = exportRows.find(
    (text) => text.includes('struct.export_results') && text.includes('失败'),
  ) ?? ''
  expect(
    failedExport.includes('逃出') || failedExport.includes('不允许'),
    '越界 path 被服务端拒绝，工具行可见原因',
    failedExport.replace(/\s+/gu, ' ').slice(0, 200),
  )
  const okExport = [...exportRows]
    .reverse()
    .find((text) => text.includes('struct.export_results') && !text.includes('失败')) ?? ''
  expect(
    okExport.includes(exportedFiles[0] ?? 'results-'),
    '导出成功行显示相对路径',
    okExport.replace(/\s+/gu, ' ').slice(0, 160),
  )
  await shot(page, 'p102-03-export.png')

  // 求解结果确实属于当前文档（不是上一份项目的旧结果）。
  // `stateWithResult` 是 waitUntil 里返回的响应体本身，不是 { body } 包装。
  expect(
    Object.keys(stateWithResult.run?.result?.cases ?? {}).length > 0,
    '导出用的结果属于 struct.open 后的文档',
    Object.keys(stateWithResult.run?.result?.cases ?? {}).join(','),
  )

  // ── 4. cad-only：工具表不暴露、网关 403 ─────────────────────
  // 先关页面：SSE 是长连接，带着它 SIGTERM 时 server.close() 等不到退出。
  await context.close()
  await stopServer(child)
  child = startServer({ profile: 'cad-only', label: 'P102 cad-only' })
  await waitForServer(180000)
  const cadProfile = await api('api/profile')
  expect(
    cadProfile.body?.profile?.id === 'cad-only',
    '第二段启动 profile = cad-only',
    String(cadProfile.body?.profile?.id),
  )
  const cadTools = await api('api/tools')
  const cadNames = Array.isArray(cadTools.body?.tools)
    ? cadTools.body.tools.map((tool) => tool.name)
    : []
  expect(
    cadNames.every((name) => !name.startsWith('struct.')),
    'cad-only 的 /api/tools 不列任何 struct 工具',
    cadNames.join(','),
  )
  for (const name of ['struct.save', 'struct.open', 'struct.export_results', 'struct.export_model']) {
    expect(!cadNames.includes(name), `cad-only 不可见 ${name}`)
  }
  const cadCall = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'struct.save', confirmed: true }),
  })
  expect(
    cadCall.status === 403 && cadCall.body?.error?.code === 'tool-not-in-profile',
    'cad-only 经网关调 struct.save → 403 tool-not-in-profile',
    `${cadCall.status} ${cadCall.body?.error?.code ?? ''}`,
  )

  // ── 控制台 / 网络错误 ─────────────────────────────────────
  // 每个不可逆工具都会先被网关 403 拒一次（这是"先拒绝、等确认"的信号），
  // 客户端随后才弹确认并带 confirmed 重试；Chromium 会为 403 记一条
  // "Failed to load resource"。除此之外不允许出现 error。
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/status of (?:403|503)/.test(text) &&
      !/Failed to load resource/.test(text),
  )
  expect(
    unexpectedConsole.length === 0,
    '控制台 0 error（预期内的 403 确认探测与既有 503 除外）',
    unexpectedConsole.join(' | '),
  )
  const unexpectedHttp = httpErrors.filter((line) => !line.startsWith('403 ') && !line.startsWith('503 '))
  expect(unexpectedHttp.length === 0, '页面无意外 4xx/5xx（403 确认探测除外）', unexpectedHttp.join(' | '))
  const confirmProbes = httpErrors.filter(
    (line) => line.startsWith('403 ') && line.includes('/api/tools/call'),
  ).length
  note(`网关确认探测 403 次数：${confirmProbes}（每个不可逆调用一次，属预期）`)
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
