/**
 * P125 真实 provider 冒烟：**几何移动工具在真实模型上被正确调用**（P7.5）。
 *
 * 没有 `DEEPSEEK_API_KEY` 时自动 SKIP（exit 0 + 说明）。Key 只从
 * `/tmp/ai-key.env` 或环境变量读取；**绝不**写入仓库 / 日志 / 文档，读完即删。
 *
 * 用法：
 *   node docs/ui-mockups/real/p125-real-smoke.mjs
 *
 * 自起隔离服务（端口默认 **5497**、`/tmp/p125-real-*`），跑两个最小用例：
 *
 *  1. “整个模型向上移动 1m” → 真实模型调用 `struct.translate_members`
 *     （dx=0,dy=0,dz=1）→ 执行 → 4 根构件 z +1 → 一步撤销恢复；
 *  2. “把节点 (0,0,4) 向上移 1m” → 真实模型调用 `struct.move_joint`
 *     （from=[0,0,4], delta=[0,0,1]）→ 执行 → 共享该节点的构件端点一起移动
 *     → 一步撤销恢复。
 *
 * 依赖 `pnpm run build`（读 `packages/bio-core/dist` 的参数 schema 投影）。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P125_SMOKE_PORT ?? 5497)
const BASE = `http://127.0.0.1:${PORT}/`
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p125-real-data'
const WORKSPACE_DIR = '/tmp/p125-real-workspace'
const KEY_FILE = '/tmp/ai-key.env'

/** 从 `/tmp/ai-key.env` 读 Key（只认 DEEPSEEK_API_KEY=... 行）；读不到返回 undefined。 */
function keyFromFile() {
  if (!existsSync(KEY_FILE)) return undefined
  try {
    const text = readFileSync(KEY_FILE, 'utf8')
    for (const raw of text.split('\n')) {
      const line = raw.trim()
      if (line === '' || line.startsWith('#')) continue
      const match = /^(?:export\s+)?DEEPSEEK_API_KEY\s*=\s*(.*)$/.exec(line)
      if (match === null) continue
      const value = match[1].trim().replace(/^['"]|['"]$/g, '')
      if (value !== '') return { key: value, fromFile: true }
    }
  } catch {
    return undefined
  }
  return undefined
}

const envKey =
  typeof process.env.DEEPSEEK_API_KEY === 'string' && process.env.DEEPSEEK_API_KEY !== ''
    ? { key: process.env.DEEPSEEK_API_KEY, fromFile: false }
    : undefined
const resolvedKey = envKey ?? keyFromFile()

if (resolvedKey === undefined) {
  console.log('SKIP p125-real-smoke：没有 DEEPSEEK_API_KEY（环境变量与 /tmp/ai-key.env 都没有）。')
  console.log('用法：在 /tmp/ai-key.env 写 DEEPSEEK_API_KEY=... 后重跑；脚本不会把 Key 写进仓库/日志。')
  process.exit(0)
}

/* ── 依赖：构建产物与客户端纯逻辑（不在 docs 下装包，用文件路径 import） ── */
async function loadWorkspaceModules() {
  const core = await import(pathToFileURL(resolve(REPO, 'packages/bio-core/dist/tools.js')).href)
  const agent = await import(pathToFileURL(resolve(REPO, 'packages/bio-plugin-ai/client/agent.js')).href)
  const prompt = await import(
    pathToFileURL(resolve(REPO, 'packages/bio-plugin-ai/client/prompts/struct-domain.js')).href
  )
  const i18n = await import(pathToFileURL(resolve(REPO, 'packages/bio-plugin-ai/client/i18n.js')).href)
  return {
    argsJsonSchema: core.argsJsonSchema,
    buildToolNameMap: agent.buildToolNameMap,
    DEFAULT_SYSTEM_PROMPT: agent.DEFAULT_SYSTEM_PROMPT,
    STRUCT_DOMAIN_PROMPT: prompt.STRUCT_DOMAIN_PROMPT,
    buildStructSystemPrompt: prompt.buildStructSystemPrompt,
    buildDynamicContext: prompt.buildDynamicContext,
    t: i18n.t,
  }
}

const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

async function waitUntil(run, label, timeoutMs = 90000, intervalMs = 200) {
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
  if (errorEvent !== undefined) throw new Error(`流式请求失败：${String(errorEvent.error).slice(0, 400)}`)
  return { events, text }
}

function toSchemas(tools, argsJsonSchema, modelNameOf) {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: modelNameOf(tool.name),
      description: tool.description,
      parameters: argsJsonSchema(tool.parameters),
    },
  }))
}

async function callTool(realName, args, confirmed = false) {
  const response = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({
      name: realName,
      arguments: args,
      ...(confirmed ? { confirmed: true } : {}),
    }),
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
    DEEPSEEK_API_KEY: resolvedKey.key,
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

/** 让真实模型在只读工具循环之后调用**指定的写工具**（最多 4 个 step）。 */
async function runModelUntilTool(mod, { taskText, allowedTools, expectedTool }) {
  const realTools = allowedTools
  const nameMap = mod.buildToolNameMap(realTools.map((tool) => tool.name))
  const modelNameOf = (realName) => nameMap.modelNameByReal.get(realName) ?? realName
  const realByModel = new Map(realTools.map((tool) => [modelNameOf(tool.name), tool.name]))
  const schemas = toSchemas(realTools, mod.argsJsonSchema, modelNameOf)
  const system = mod.buildStructSystemPrompt({
    basePrompt: mod.DEFAULT_SYSTEM_PROMPT,
    dynamicContext: mod.buildDynamicContext({
      tools: realTools.map((tool) => ({ name: tool.name, impact: tool.impact })),
      locked: false,
    }),
  })
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: taskText },
  ]
  for (let step = 1; step <= 4; step += 1) {
    const run = await postStream({ messages, tools: schemas })
    const calls = run.events.filter((event) => event.type === 'tool_call')
    const assistant = run.events.find((event) => event.type === 'done')?.message
    if (calls.length === 0) {
      note(`模型第 ${step} 步没有调用工具，正文：${run.text.slice(0, 160).replace(/\s+/g, ' ')}`)
      messages.push({ role: 'assistant', content: assistant?.content ?? run.text ?? null })
      messages.push({
        role: 'user',
        content: `请**只调用 ${expectedTool} 工具**，不要先写解释；参数按任务给的值。`,
      })
      continue
    }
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
      const realName = realByModel.get(call.name)
      let args = {}
      try {
        args = JSON.parse(call.arguments || '{}')
      } catch {
        args = {}
      }
      if (realName === expectedTool) {
        return { realName, args, modelName: call.name, rawArguments: call.arguments, step }
      }
      // 只读工具：执行后把结果喂回模型；写工具不在本轮允许集里。
      const result =
        realName === undefined || realTools.find((tool) => tool.name === realName)?.impact !== 'read'
          ? { ok: false, error: `本轮不允许该工具：${call.name}` }
          : await callTool(realName, args)
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(
          result?.ok === true ? { ok: true, result: result.result } : { ok: false, error: result?.error ?? '失败' },
        ),
      })
    }
  }
  return null
}

let exitCode = 0
let serverProc = null
let keyFileDeleted = false
try {
  for (const dir of [DATA_DIR, WORKSPACE_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  const mod = await loadWorkspaceModules()
  serverProc = startServer()
  const status = await waitUntil(async () => {
    const result = await api('api/ai/status')
    return result.body?.configured === true ? result.body : null
  }, '隔离服务就绪（真实 provider）')
  record('隔离服务使用真实 provider（不是 fake）', status.provider === 'deepseek', `${status.providerLabel} / ${status.model}`)

  const state = await api('api/state?workspace=portal-frame')
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: state.body.projectDocument, mode: 'editable', workspace: 'portal-frame' }),
  })
  record('打开 portal-frame 可编辑文档', opened.body?.ok !== false)
  const toolsBody = await api('api/tools')
  const allTools = Array.isArray(toolsBody.body?.tools) ? toolsBody.body.tools : []
  record('工具表含 struct.translate_members / struct.move_joint / struct.list_joints', ['struct.translate_members', 'struct.move_joint', 'struct.list_joints'].every((name) => allTools.some((tool) => tool.name === name)))

  const translateTools = allTools.filter((tool) =>
    ['struct.translate_members', 'struct.list_joints', 'struct.get_document'].includes(tool.name),
  )
  const moveTools = allTools.filter((tool) =>
    ['struct.move_joint', 'struct.list_joints', 'struct.get_document'].includes(tool.name),
  )

  /* ── 用例 1：整个模型向上移动 1m ── */
  note('── 用例 1：整个模型向上移动 1m ──')
  const before = await api('api/struct/state')
  const beforeMembers = before.body?.document?.members ?? []
  const translateCall = await runModelUntilTool(mod, {
    taskText:
      '当前打开的是门式刚架。请调用 struct.translate_members 工具，把**整个模型**向上移动 1 m：' +
      'dx=0、dy=0、dz=1，并且**不要**传 ids（省略 ids 才是整个模型）。',
    allowedTools: translateTools,
    expectedTool: 'struct.translate_members',
  })
  record('真实模型调用了 struct.translate_members', translateCall !== null, translateCall?.modelName ?? '(4 步都没有)')
  if (translateCall !== null) {
    record(
      '参数为 dx=0 / dy=0 / dz=1',
      translateCall.args?.dx === 0 && translateCall.args?.dy === 0 && translateCall.args?.dz === 1,
      JSON.stringify(translateCall.args),
    )
    record('省略 ids（整个模型）', translateCall.args?.ids === undefined, JSON.stringify(translateCall.args?.ids))
    const result = await callTool('struct.translate_members', translateCall.args, true)
    record('执行成功且返回分类计数', result?.ok === true && result?.result?.counts?.members === 4, JSON.stringify(result?.result?.counts ?? result?.error))
    const after = await api('api/struct/state')
    const afterMembers = after.body?.document?.members ?? []
    const moved =
      afterMembers.length === beforeMembers.length &&
      afterMembers.every((member, index) => {
        const beforePoints = beforeMembers[index]?.points ?? []
        const points = member.points ?? []
        return (
          points.length === beforePoints.length &&
          points.every(
            (point, pointIndex) =>
              point[0] === beforePoints[pointIndex]?.[0] &&
              point[1] === beforePoints[pointIndex]?.[1] &&
              Math.abs(point[2] - (beforePoints[pointIndex]?.[2] + 1)) < 1e-9,
          )
        )
      })
    record('执行后 4 根构件整体 +1 m', moved, JSON.stringify(afterMembers[0]?.points))
    const undo = await api('api/struct/undo', { method: 'POST', body: '{}' })
    record('一步撤销整体平移', undo.body?.ok === true && undo.body?.label === '整体平移模型', String(undo.body?.label))
    const restored = await api('api/struct/state')
    record(
      '撤销后几何恢复',
      JSON.stringify(restored.body?.document?.members) === JSON.stringify(beforeMembers),
    )
  }

  /* ── 用例 2：把节点 (0,0,4) 向上移 1m ── */
  note('── 用例 2：把节点 (0,0,4) 向上移 1m ──')
  const beforeNode = await api('api/struct/state')
  const beforeNodeMembers = beforeNode.body?.document?.members ?? []
  const moveCall = await runModelUntilTool(mod, {
    taskText:
      '当前打开的是门式刚架。请先调用 struct.list_joints 查节点坐标，' +
      '然后调用 struct.move_joint 把节点 (0, 0, 4) 向上移动 1 m：from=[0,0,4]、delta=[0,0,1]。',
    allowedTools: moveTools,
    expectedTool: 'struct.move_joint',
  })
  record('真实模型调用了 struct.move_joint', moveCall !== null, moveCall?.modelName ?? '(4 步都没有)')
  if (moveCall !== null) {
    const from = moveCall.args?.from
    const delta = moveCall.args?.delta
    record(
      'from=[0,0,4] / delta=[0,0,1]',
      JSON.stringify(from) === JSON.stringify([0, 0, 4]) && JSON.stringify(delta) === JSON.stringify([0, 0, 1]),
      JSON.stringify({ from, delta }),
    )
    const result = await callTool('struct.move_joint', moveCall.args, true)
    record('执行成功且返回分类计数', result?.ok === true && result?.result?.counts?.members === 2, JSON.stringify(result?.result?.counts ?? result?.error))
    const after = await api('api/struct/state')
    const members = after.body?.document?.members ?? []
    const c1 = members.find((member) => member.id === 1)
    const b1 = members.find((member) => member.id === 2)
    record(
      'C1 j 端与 B1 i 端一起上移',
      JSON.stringify(c1?.points) === JSON.stringify([[0, 0, 0], [0, 0, 5]]) &&
        JSON.stringify(b1?.points) === JSON.stringify([[0, 0, 5], [3, 0, 4]]),
      JSON.stringify({ c1: c1?.points, b1: b1?.points }),
    )
    const undo = await api('api/struct/undo', { method: 'POST', body: '{}' })
    record('一步撤销节点移动', undo.body?.ok === true && undo.body?.label === '移动节点 (0, 0, 4)', String(undo.body?.label))
    const restored = await api('api/struct/state')
    record(
      '撤销后节点移动恢复',
      JSON.stringify(restored.body?.document?.members) === JSON.stringify(beforeNodeMembers),
    )
  }
} catch (error) {
  note(`FAIL 未捕获异常：${error instanceof Error ? error.stack : String(error)}`)
  record('冒烟脚本无未捕获异常', false, error instanceof Error ? error.message : String(error))
  exitCode = 1
} finally {
  await stopServer(serverProc)
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGKILL')
  }
  // Key 文件按任务要求**用完即删**（脚本从不在日志 / 仓库 / 文档里出现 Key）。
  if (resolvedKey.fromFile && !keyFileDeleted) {
    try {
      unlinkSync(KEY_FILE)
      keyFileDeleted = true
      note('已删除临时 Key 文件 /tmp/ai-key.env（未写入任何日志/仓库）')
    } catch {
      note('清理临时 Key 文件失败（请手动删除 /tmp/ai-key.env）')
    }
  }
  const failed = checks.filter((check) => !check.pass)
  console.log(`\nP125 真实冒烟：${checks.length - failed.length}/${checks.length} PASS`)
  if (failed.length > 0) exitCode = 1
  process.exitCode = exitCode
}
