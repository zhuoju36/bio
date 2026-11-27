/**
 * P124 真实 provider 冒烟：**流式 + 工具调用 + 计划 JSON 可解析**。
 *
 * 这是一个"有 Key 才跑"的守门脚本：没有 `DEEPSEEK_API_KEY` 时自动 SKIP
 * （exit 0 + 说明），因此可以放进日常验证而不让无密钥环境变红。
 *
 * 用法（Key 只从环境变量读，脚本不碰任何密钥文件）：
 *
 *   set -a; . /tmp/ai-key.env; set +a
 *   node docs/ui-mockups/real/p124-real-ai-smoke.mjs
 *
 * 自起隔离服务（端口默认 **5498**、`/tmp/p124-smoke-*` 数据目录），跑 3 个
 * 最小用例后关掉：
 *
 *  1. 流式：`start / delta / step_end / done` 齐全，正文非空；
 *  2. 工具调用：真实模型返回 `tool_call`，名字能反解、arguments 是合法 JSON，
 *     按工具表真实名执行成功；
 *  3. 计划 JSON：planner 在只读工具循环之后产出可解析的计划，工具名能反解成
 *     真实名（真实模型习惯照抄模型侧下划线名，这是最常见的兼容性坑）。
 *
 * 依赖 `pnpm run build`（读 `packages/bio-core/dist` 的参数 schema 投影）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P124_SMOKE_PORT ?? 5498)
const BASE = `http://127.0.0.1:${PORT}/`
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p124-smoke-data'
const WORKSPACE_DIR = '/tmp/p124-smoke-workspace'

const hasKey = typeof process.env.DEEPSEEK_API_KEY === 'string' && process.env.DEEPSEEK_API_KEY !== ''
if (!hasKey) {
  console.log('SKIP p124-real-ai-smoke：没有 DEEPSEEK_API_KEY（真实 provider 冒烟需要密钥）。')
  console.log('用法：set -a; . /tmp/ai-key.env; set +a; node docs/ui-mockups/real/p124-real-ai-smoke.mjs')
  process.exit(0)
}

/* ── 依赖 -- 构建产物与客户端纯逻辑（不在 docs 下装包，用文件路径 import） ── */
async function loadWorkspaceModules() {
  const core = await import(pathToFileURL(resolve(REPO, 'packages/bio-core/dist/tools.js')).href)
  const agent = await import(pathToFileURL(resolve(REPO, 'packages/bio-plugin-ai/client/agent.js')).href)
  const plan = await import(pathToFileURL(resolve(REPO, 'packages/bio-plugin-ai/client/plan.js')).href)
  const roles = await import(pathToFileURL(resolve(REPO, 'packages/bio-plugin-ai/client/roles.js')).href)
  const i18n = await import(pathToFileURL(resolve(REPO, 'packages/bio-plugin-ai/client/i18n.js')).href)
  return { argsJsonSchema: core.argsJsonSchema, buildToolNameMap: agent.buildToolNameMap, parsePlanFromText: plan.parsePlanFromText, ROLE_PROMPTS: roles.ROLE_PROMPTS, buildPlanUserMessage: roles.buildPlanUserMessage, t: i18n.t }
}

const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 200) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 服务还没起来
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时：${label}（${timeoutMs} ms）`)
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

/** 发一条流式请求，返回聚合后的事件与正文。 */
async function postStream(body) {
  const response = await fetch(`${BASE}api/ai/chat/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
    body: JSON.stringify(body),
  })
  if (response.ok !== true) {
    throw new Error(`/api/ai/chat/stream 返回 HTTP ${response.status}：${(await response.text()).slice(0, 400)}`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const events = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let boundary = buffer.indexOf('\n')
    while (boundary >= 0) {
      const line = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 1)
      if (line.trim() !== '') events.push(JSON.parse(line))
      boundary = buffer.indexOf('\n')
    }
  }
  const text = events.filter((event) => event.type === 'delta').map((event) => event.text).join('')
  const errorEvent = events.find((event) => event.type === 'error')
  if (errorEvent !== undefined) {
    throw new Error(`流式请求失败：${String(errorEvent.error).slice(0, 400)}`)
  }
  return { events, text }
}

/**
 * 工具表 → OpenAI function schema（与服务端 JSON Schema 投影同一实现）。
 *
 * 工具名必须规范化为 `^[a-zA-Z0-9_-]+$`（点号 → 下划线）：真实 DeepSeek 对带点
 * 的函数名直接 400（实测错误：Invalid 'tools[0].function.name'）。面板里的
 * `agent.js` 已经做这一步；冒烟脚本要复刻同一规则，否则测的是一份供应商
 * 根本不会接受的 schema。
 */
function toSchemas(tools, argsJsonSchema, mapToolName) {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: mapToolName(tool.name),
      description: tool.description,
      parameters: argsJsonSchema(tool.parameters),
    },
  }))
}

/** 读一个只读工具的结果（冒烟只执行 read，绝不写模型）。 */
async function callReadTool(realName, args) {
  const response = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: realName, arguments: args }),
  })
  return response.body
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

const checks = []
const note = (line) => console.log(line)
const record = (label, condition, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}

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
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(proc)
  proc.stdout.resume()
  proc.stderr.resume()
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

let exitCode = 0
let serverProc = null
try {
  for (const dir of [DATA_DIR, WORKSPACE_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  const { argsJsonSchema, buildToolNameMap, parsePlanFromText, ROLE_PROMPTS, buildPlanUserMessage, t } =
    await loadWorkspaceModules()

  serverProc = startServer()
  const status = await waitUntil(async () => {
    const result = await api('api/ai/status')
    return result.body?.configured === true ? result.body : null
  }, '隔离服务就绪', 90000)
  record('隔离服务使用真实 provider（不是 fake）', status.provider === 'deepseek', `${status.providerLabel} / ${status.model}`)
  note(`provider=${status.provider} model=${status.model} port=${PORT}`)

  // 打开一个可读文档：工具调用需要真实的当前文档
  const state = await api('api/state?workspace=portal-frame')
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: state.body.projectDocument, mode: 'editable', workspace: 'portal-frame' }),
  })
  record('打开 portal-frame 可编辑文档', opened.body?.ok !== false)
  const toolsBody = await api('api/tools')
  const allTools = Array.isArray(toolsBody.body?.tools) ? toolsBody.body.tools : []
  record('工具表非空（含只读与写工具）', allTools.length > 0 && allTools.some((tool) => tool.impact === 'read'), `${allTools.length} 个`)

  /* ── 用例 1：普通流式 ── */
  note('── 用例 1：普通对话流式 ──')
  const stream = await postStream({
    messages: [
      { role: 'system', content: '你是 bio 的模型助手。' },
      { role: 'user', content: '用一句话说明结构模型里"模型"和"结果"为什么要分开。' },
    ],
  })
  const types = new Set(stream.events.map((event) => event.type))
  record('流事件含 start / delta / step_end / done', ['start', 'delta', 'step_end', 'done'].every((type) => types.has(type)), [...types].join(','))
  record('流式正文非空', stream.text.trim().length > 0, `${stream.text.length} 字符`)
  const doneEvent = stream.events.find((event) => event.type === 'done')
  record(
    'done.message 与非流式同形（assistant + content）',
    doneEvent?.message?.role === 'assistant' && typeof doneEvent?.message?.content === 'string',
  )

  /* ── 用例 2：工具调用 ── */
  note('── 用例 2：工具调用 ──')
  const readTools = allTools.filter((tool) => tool.impact === 'read')
  const nameMap = buildToolNameMap(readTools.map((tool) => tool.name))
  const modelNameOf = (realName) => nameMap.modelNameByReal.get(realName) ?? realName
  const realByModel = new Map(readTools.map((tool) => [modelNameOf(tool.name), tool.name]))
  const toolMessages = [
    {
      role: 'system',
      content:
        '你是 bio 的模型助手。**你必须通过工具读取文档，不允许直接回答**：收到读文档请求时，先调用 struct.get_document。',
    },
    { role: 'user', content: '必须调用 struct.get_document（只读工具）读取当前结构模型，然后用一句话告诉我构件总数。' },
  ]
  let toolRun = await postStream({ messages: toolMessages, tools: toSchemas(readTools, argsJsonSchema, modelNameOf) })
  let callEvent = toolRun.events.find((event) => event.type === 'tool_call')
  if (callEvent === undefined) {
    // 真实模型偶尔会"直接回答"而不是调工具；补一句更明确的指令再试一次。
    const firstReply = toolRun.events.find((event) => event.type === 'done')?.message
    toolMessages.push({ role: 'assistant', content: firstReply?.content ?? null })
    toolMessages.push({ role: 'user', content: '请现在调用 struct.get_document 工具读取文档，不要直接回答。' })
    toolRun = await postStream({ messages: toolMessages, tools: toSchemas(readTools, argsJsonSchema, modelNameOf) })
    callEvent = toolRun.events.find((event) => event.type === 'tool_call')
  }
  record('真实模型返回了 tool_call', callEvent !== undefined, callEvent?.name ?? '(两次都没有)')
  if (callEvent !== undefined) {
    record('tool_call 名字能反解到真实工具', realByModel.has(callEvent.name), callEvent.name)
    let args = null
    try {
      args = JSON.parse(callEvent.arguments || '{}')
    } catch {
      args = null
    }
    record('tool_call arguments 是合法 JSON 对象', args !== null && typeof args === 'object' && !Array.isArray(args), String(callEvent.arguments).slice(0, 120))
    const realName = realByModel.get(callEvent.name)
    if (realName !== undefined && args !== null) {
      const result = await callReadTool(realName, args)
      record('按真实工具名执行成功（模型侧名字 → 真实名映射可用）', result?.ok === true, result?.ok === true ? '' : JSON.stringify(result).slice(0, 300))
    }
  }

  /* ── 用例 3：计划 JSON 可解析 ── */
  note('── 用例 3：计划 JSON（planner 只读循环） ──')
  // planner 只有**只读工具**（物理隔离），但计划里要能写 modeler 的写工具名，
  // 所以提示词给的目录是**全量工具表**（与 runtime 的 toolCatalog 同口径）。
  const catalog = allTools.map((tool) => ({ name: tool.name, impact: tool.impact }))
  const realNameByModel = realByModel
  const messages = [
    { role: 'system', content: `${ROLE_PROMPTS.planner}\n\n${t('ai.prompt.tool-names')}` },
    { role: 'user', content: buildPlanUserMessage('把 3 号构件改名为 B2-SMOKE，并说明怎么验证改名生效。', catalog) },
  ]
  let planText = ''
  let producedPlan = false
  for (let step = 1; step <= 4; step += 1) {
    const run = await postStream({ messages, tools: toSchemas(readTools, argsJsonSchema, modelNameOf) })
    const calls = run.events.filter((event) => event.type === 'tool_call')
    if (calls.length === 0) {
      planText = run.text
      producedPlan = true
      break
    }
    const assistant = run.events.find((event) => event.type === 'done')?.message
    messages.push({
      role: 'assistant',
      content: assistant?.content ?? null,
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
      })),
    })
    for (const call of calls) {
      const realName = realNameByModel.get(call.name)
      let args = {}
      try {
        args = JSON.parse(call.arguments || '{}')
      } catch {
        args = {}
      }
      const result = realName === undefined ? { ok: false, error: `未知工具 ${call.name}` } : await callReadTool(realName, args)
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result?.ok === true ? { ok: true, result: result.result } : { ok: false, error: result?.error }),
      })
    }
  }
  // 真实模型偶尔在工具回合后返回空正文（JSON 模式 / finish_reason 差异）。
  // 空正文不算"产出"，补一条"只输出 JSON"的收尾请求再判。
  if (planText.trim() === '') {
    const finalMessages = [
      ...messages,
      { role: 'user', content: '请**只输出计划 JSON**，不要再调用任何工具，也不要写解释。' },
    ]
    const finalRun = await postStream({ messages: finalMessages })
    planText = finalRun.text
    producedPlan = planText.trim() !== ''
  }
  record('planner 最终产出了文本（没有死循环在工具里）', producedPlan, planText.slice(0, 80))
  const parsed = producedPlan ? parsePlanFromText(planText, catalog) : { ok: false, error: '没有计划文本' }
  record('计划 JSON 可解析成 Plan', parsed.ok === true, parsed.ok ? '' : parsed.error)
  if (parsed.ok) {
    record('计划至少一条任务', parsed.plan.tasks.length > 0, `${parsed.plan.tasks.length} 条`)
    const validNames = new Set(catalog.map((tool) => tool.name))
    const referenced = parsed.plan.tasks.flatMap((task) => task.tools)
    const canonical = referenced.every((name) => validNames.has(name))
    record('计划里的工具名都是工具表真实名（下划线名已反解）', canonical, referenced.join(',') || '(未列工具)')
    // 预校验是"可执行性"信号而不是协议信号：模型可能给出语义上更严格 / 更
    // 啰嗦的计划，让面板提示问题属于产品正常反馈，不让冒烟脚本因它变红。
    note(
      `计划预校验：${parsed.validation.ok === true ? '通过' : '有问题'} ${JSON.stringify(parsed.validation.issues)},`
    )
  }
  note(`计划摘要：${producedPlan ? planText.slice(0, 300).replace(/\s+/g, ' ') : '(无)'}`)
} catch (error) {
  note(`FAIL 未捕获异常：${error instanceof Error ? error.stack : String(error)}`)
  record('冒烟脚本无未捕获异常', false, error instanceof Error ? error.message : String(error))
  exitCode = 1
} finally {
  await stopServer(serverProc)
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGKILL')
  }
  const failed = checks.filter((check) => !check.pass)
  console.log(`\nP124 真实冒烟：${checks.length - failed.length}/${checks.length} PASS`)
  if (failed.length > 0) exitCode = 1
  process.exitCode = exitCode
}
