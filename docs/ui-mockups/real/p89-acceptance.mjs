/**
 * P89 真机验收：结构编辑类 AI 工具（可逆编辑 + 荷载 + 撤销/重做）与同一份历史。
 *
 * 用法（仓库根目录，先确认 **5155** 空闲；5156–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p89-acceptance.mjs
 *
 * 脚本自起两个进程：
 *  - 演示服务（5155，数据 `/tmp/p89-data`，工作区 `/tmp/p89-workspace`，
 *    DRAFT_MODULE / FEMRS_MODULE 指向本机构建产物）；
 *  - **本地假模型**（5311，OpenAI 兼容 `/chat/completions`）：验证的是
 *    "工具表 → 模型 tool_calls → 提案确认 → 网关 → 编辑 → 历史 → 结果回模型"
 *    这条链路，不是模型智能。假模型按用户最后一句话选择工具；链路上每一段
 *    都是真的（真网关、真求解器、真文档、真历史），只有"调哪个工具"是脚本定的。
 *
 * 验收点：
 *  1. struct profile：AI 面板 = 15 CAD + 16 struct（原 6 只读 + 新 10）；网关
 *     列表 16 条（8 read + 8 reversible）；cad-only = 15 CAD、网关 0 条；
 *  2. 经 AI 真调 get_document → update_member（截面/细分/释放）→ 应用确认；
 *  3. 应用内 Ctrl+Z / Ctrl+Y 与工具撤销共用同一份历史（文档真的回退再恢复）；
 *  4. 经 AI 调 add_load → run → check；
 *  5. 经 AI 调 struct.undo → 荷载回退；struct.redo → 恢复；
 *  6. 服务端锁：POST /api/struct/lock 后工具调用 / HTTP 撤销 / 编辑路由被拒，
 *     解锁后恢复；
 *  7. 网关：reversible 缺 confirmed:true → 403；写进 arguments 不算；
 *  8. 控制台 0 error（切换/锁定期间的预期 4xx 与 503 除外）。
 *
 * 截图：p89-01-tool-list.png、p89-02-update-member.png、
 *       p89-03-add-load-run.png、p89-04-undo.png
 * 日志：p89-verify-log.txt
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
const PORT = Number(process.env.BIO_P89_PORT ?? 5155)
const MODEL_PORT = Number(process.env.BIO_P89_MODEL_PORT ?? 5311)
const BASE = `http://127.0.0.1:${PORT}/`
const MODEL_BASE = `http://127.0.0.1:${MODEL_PORT}`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p89-data'
const WORKSPACE_DIR = '/tmp/p89-workspace'
const LOG_PATH = resolve(HERE, 'p89-verify-log.txt')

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
  if (value.direction === 'undo' || value.direction === 'redo') {
    return `${value.direction === 'undo' ? '已撤销' : '已重做'}「${value.label}」；` +
      `可撤销 ${value.canUndo}，可重做 ${value.canRedo}。`
  }
  if (typeof value.loadIndex === 'number') {
    return `已写入荷载：样式 #${value.patternId}，下标 ${value.loadIndex}（${value.kind}）。`
  }
  if (typeof value.id === 'number' && typeof value.kind === 'string') {
    return `已新建构件 #${value.id}（${value.kind}）。`
  }
  if (typeof value.changed === 'number') {
    return `已修改 ${value.changed} 个构件/对象（字段：${(value.fields ?? []).join('、') || '无'}）。`
  }
  if (Array.isArray(value.cases)) {
    return `求解完成：${value.cases.length} 个工况。`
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
        reply = modelReply({ content: `${toolName} → ${summarizeOutcome(String(last.content ?? ''))}` })
      } else {
        const text = String(last?.content ?? '')
        if (text.includes('读取') || text.includes('文档')) {
          reply = modelReply({ toolCall: { name: 'struct.get_document', args: {} } })
        } else if (text.includes('截面')) {
          // B1（#2）改 6 号截面（400×400）+ 4 段细分 + j 端释放 ry/rz。
          reply = modelReply({
            toolCall: {
              name: 'struct.update_member',
              args: {
                id: 2,
                member: { sectionId: 6, segments: 4, releases: { j: ['ry', 'rz'] } },
              },
            },
          })
        } else if (text.includes('结点荷载')) {
          // 往风载样式（#11）加一条跨中竖向 -5 kN 结点荷载。
          reply = modelReply({
            toolCall: {
              name: 'struct.add_load',
              args: {
                patternId: 11,
                load: { kind: 'nodal', member: 2, end: 'j', components: { fz: -5000 } },
              },
            },
          })
        } else if (text.includes('求解')) {
          reply = modelReply({ toolCall: { name: 'struct.run', args: {} } })
        } else if (text.includes('验算') || text.includes('检查')) {
          reply = modelReply({ toolCall: { name: 'struct.check', args: {} } })
        } else if (text.includes('重做')) {
          // 必须先判「重做」：'重做刚才的撤销' 里也含「撤销」。
          reply = modelReply({ toolCall: { name: 'struct.redo', args: {} } })
        } else if (text.includes('撤销')) {
          reply = modelReply({ toolCall: { name: 'struct.undo', args: {} } })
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

/** profile 切换：有并发 /api 请求时服务端返回 409，重试到成功（切换是用户显式动作）。 */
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
  'struct.get_member',
  'struct.list_loads',
  'struct.update_member',
  'struct.update_members',
  'struct.delete_members',
  'struct.add_member',
  'struct.add_load',
  'struct.remove_load',
  'struct.undo',
  'struct.redo',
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
  await openDrawer(page)
  // 工具清单截图：右侧上下文面板内部可滚动，向下滚一点让 16 个 struct 工具
  // 进入可视区（否则 950/1200 高的视口只露出前几行 CAD 工具）。
  if (name.includes('tool-list')) {
    await page.evaluate(() => {
      const pane = document.querySelector('.bio-ai-ctx')
      if (pane instanceof HTMLElement) pane.scrollTop = 120
    })
    await page.waitForTimeout(200)
  }
  await page.waitForTimeout(250)
  const path = resolve(HERE, name)
  await page.screenshot({ path })
  note(`截图 ${name}`)
  // 补充图：工具清单后半段（新增的 10 个编辑工具），交付清单之外但便于审计。
  if (name === 'p89-01-tool-list.png') {
    await page.evaluate(() => {
      const pane = document.querySelector('.bio-ai-ctx')
      if (pane instanceof HTMLElement) pane.scrollTop = pane.scrollHeight
    })
    await page.waitForTimeout(200)
    const extra = resolve(HERE, 'p89-01b-tool-list-server.png')
    await page.screenshot({ path: extra })
    note('截图 p89-01b-tool-list-server.png')
  }
}

/** 发一条消息；若是变更工具，点「应用」让提案真正执行，再等这一轮结束。 */
async function chat(page, text, expectedTool, timeoutMs = 240000) {
  const beforeTools = await page.locator('.bio-ai-tool').count()
  const beforeBubbles = await page.locator('.bio-ai-msg .bio-ai-bubble').count()
  await page.fill('.bio-ai-input', text)
  await page.press('.bio-ai-input', 'Enter')
  note(`发送「${text}」，等待 ${expectedTool}`)

  // 变更类工具会先出提案卡（一次工具都不调）；点击「应用」才执行。
  const proposal = page.locator('.bio-ai-proposal:not(.is-hidden)').last()
  const proposalVisible = await waitUntil(
    async () => {
      if ((await proposal.count()) > 0 && (await proposal.isVisible())) return true
      const rows = await page.locator('.bio-ai-tool').count()
      return rows > beforeTools
    },
    `提案卡或工具行（${expectedTool}）`,
    timeoutMs,
  ).catch(() => false)
  if (proposalVisible && (await proposal.isVisible().catch(() => false))) {
    const cardText = await proposal.innerText()
    // 提案卡只显示字段旧值→新值，不重复工具名；有「应用」按钮才是可执行的变更卡。
    expect(cardText.includes('应用'), `变更工具 ${expectedTool} 弹出可应用的提案卡`, cardText.slice(0, 120))
    await proposal.locator('button[data-act="apply"]').click()
    note(`应用提案 ${expectedTool}`)
  }

  await waitUntil(
    async () => {
      const rows = page.locator('.bio-ai-tool')
      if ((await rows.count()) <= beforeTools) return false
      return (await rows.last().innerText()).includes(expectedTool)
    },
    `工具行出现 ${expectedTool}`,
    timeoutMs,
  )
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
}

/** 应用内快捷键：先把焦点移出输入框（Ctrl+Z 在输入框里属于文本编辑）。 */
async function pressShortcut(page, key) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
  await page.keyboard.press(key)
  await page.waitForTimeout(300)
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

  child = startServer('P89 struct')
  await waitForServer(180000)

  const patched = await api('api/settings/update', {
    method: 'POST',
    body: JSON.stringify({
      ns: 'bio-plugin-ai',
      patch: {
        provider: 'deepseek',
        baseUrl: MODEL_BASE,
        apiKey: 'sk-p89-test',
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

  // ── 服务端工具网关：数量与影响面 ─────────────────────────
  const toolsResponse = await api('api/tools')
  const serverTools = toolsResponse.body?.tools ?? []
  const toolNames = serverTools.map((tool) => tool.name)
  expect(toolsResponse.status === 200, '/api/tools = 200', `HTTP ${toolsResponse.status}`)
  expect(serverTools.length === 16, '/api/tools 共 16 条 struct 服务端工具', `${serverTools.length} 条`)
  expect(
    STRUCT_TOOL_NAMES.every((name) => toolNames.includes(name)),
    '新增 10 个工具都在网关列表里',
    toolNames.join(', '),
  )
  expect(
    serverTools.filter((tool) => tool.impact === 'read').length === 8 &&
      serverTools.filter((tool) => tool.impact === 'reversible').length === 8,
    '影响面：8 read + 8 reversible',
    JSON.stringify(serverTools.map((tool) => `${tool.name}:${tool.impact}`)),
  )
  expect(
    !toolNames.some((name) => name.startsWith('cad.')),
    '/api/tools 不混入 cad.*（客户端工具不在网关）',
  )

  // reversible 未确认 403；写进 arguments 不算确认。
  const noConfirm = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'struct.update_member', arguments: { id: 2, member: { sectionId: 6 } } }),
  })
  expect(
    noConfirm.status === 403 && noConfirm.body?.error?.code === 'tool-confirmation-required',
    'reversible 缺 confirmed:true → 403',
    `HTTP ${noConfirm.status} ${noConfirm.body?.error?.code ?? ''}`,
  )
  const argsConfirm = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({
      name: 'struct.update_member',
      arguments: { id: 2, member: { sectionId: 6 }, confirmed: true },
    }),
  })
  expect(
    argsConfirm.status === 403,
    'confirmed 写进 arguments 不算确认（仍 403）',
    `HTTP ${argsConfirm.status}`,
  )

  // ── 浏览器：工具清单 ──────────────────────────────────────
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
  await page.waitForSelector('.bio-tree-group-header', { timeout: 180000 })

  const opened = await waitUntil(async () => {
    const state = await api('api/struct/state')
    return state.status === 200 && state.body?.document != null ? state.body : null
  }, '首屏工作台打开门式刚架')
  expect(opened.document.members.length === 4, '门式刚架文档已打开（4 构件）', `${opened.document.members.length} 构件`)
  expect(opened.locked === false, '/api/struct/state 下发 locked=false（服务端锁初始态）')
  await page.waitForTimeout(3000)

  await openDrawer(page)
  const structChips = await readToolChips(page)
  expect(structChips.chips.length === 31, 'AI 面板工具 = 15 CAD + 16 struct', `${structChips.chips.length} 个`)
  expect(
    CAD_TOOL_NAMES.every((name) => structChips.chips.includes(name)),
    '15 个 CAD 客户端工具都在列表里',
  )
  expect(
    STRUCT_TOOL_NAMES.every((name) => structChips.chips.includes(name)),
    '16 个结构服务端工具都在列表里',
  )
  expect(
    structChips.header.includes('客户端 15') && structChips.header.includes('服务端 16'),
    '工具来源数量：客户端 15 · 服务端 16',
    structChips.header,
  )
  await shot(page, 'p89-01-tool-list.png')

  // ── get_document → update_member（真提案 + 确认） ──────────
  await chat(page, '读取当前结构文档', 'struct.get_document')
  const getDocBubble = await page.locator('.bio-ai-msg .bio-ai-bubble').last().innerText()
  expect(
    getDocBubble.includes('门式刚架') && getDocBubble.includes('4 个构件'),
    'AI 通过 get_document 看到门式刚架',
    getDocBubble.slice(0, 160),
  )

  await chat(page, '把 B1 的截面改成 6 号、细分 4 段、释放 j 端 ry rz', 'struct.update_member')
  const updateRow = await page.locator('.bio-ai-tool').last().innerText()
  expect(updateRow.includes('struct.update_member'), 'update_member 工具行已出现', updateRow.slice(0, 160))
  const afterUpdate = await api('api/struct/state')
  const b1 = afterUpdate.body.document.members.find((member) => member.id === 2)
  expect(b1?.sectionId === 6, 'B1 截面真的改成 #6', String(b1?.sectionId))
  expect(b1?.segments === 4, 'B1 细分真的改成 4 段', String(b1?.segments))
  expect(
    JSON.stringify(b1?.releases) === JSON.stringify({ j: ['ry', 'rz'] }),
    'B1 j 端释放真的写入 ry/rz',
    JSON.stringify(b1?.releases),
  )
  expect(afterUpdate.body.history?.undoSteps === 1, '工具编辑恰好记 1 步历史', String(afterUpdate.body.history?.undoSteps))
  expect(
    afterUpdate.body.history?.undoLabel === '修改构件 B1（#2）的细分段数',
    '历史标签复用 HTTP 的 describeOperation',
    String(afterUpdate.body.history?.undoLabel),
  )
  await shot(page, 'p89-02-update-member.png')

  // ── 应用内 Ctrl+Z / Ctrl+Y 与工具同一份历史 ────────────────
  await pressShortcut(page, 'Control+z')
  const afterCtrlZ = await waitUntil(async () => {
    const state = await api('api/struct/state')
    const member = state.body?.document?.members?.find((item) => item.id === 2)
    return member?.sectionId === 7 && state.body?.history?.canRedo === true ? state.body : false
  }, 'Ctrl+Z 后 B1 截面回到 #7')
  expect(afterCtrlZ.history.undoSteps === 0, 'Ctrl+Z 撤掉了工具那一步（栈空）', String(afterCtrlZ.history.undoSteps))

  await pressShortcut(page, 'Control+y')
  const afterCtrlY = await waitUntil(async () => {
    const state = await api('api/struct/state')
    const member = state.body?.document?.members?.find((item) => item.id === 2)
    return member?.sectionId === 6 && state.body?.history?.undoSteps === 1 ? state.body : false
  }, 'Ctrl+Y 后 B1 截面回到 #6')
  expect(afterCtrlY.history.canRedo === false, 'Ctrl+Y 之后重做栈清空')
  note('应用内 Ctrl+Z / Ctrl+Y 与工具编辑共享同一份 DocumentSession 历史')

  // ── add_load → run → check ────────────────────────────────
  await chat(page, '给风载样式加一条跨中结点荷载', 'struct.add_load')
  const afterLoad = await api('api/struct/state')
  const windPattern = afterLoad.body.document.patterns.find((pattern) => pattern.id === 11)
  expect(windPattern?.loads.length === 2, '风载样式真的多了一条荷载', `${windPattern?.loads.length} 条`)
  expect(afterLoad.body.history.undoSteps === 2, 'add_load 又记 1 步（共 2 步）', String(afterLoad.body.history.undoSteps))

  await chat(page, '求解当前模型', 'struct.run')
  const runRow = await page.locator('.bio-ai-tool').last().innerText()
  expect(runRow.includes('只读，未修改模型'), 'struct.run 标为只读、未修改模型', runRow.slice(0, 120))
  const afterRun = await api('api/struct/state')
  expect(
    afterRun.body?.result != null || afterRun.body?.run != null,
    '求解结果已落到编排服务',
    JSON.stringify(Object.keys(afterRun.body ?? {})),
  )

  await chat(page, '做规范验算', 'struct.check')
  const afterCheck = await api('api/struct/state')
  expect(
    afterCheck.body.history.undoSteps === 2,
    'run / check 不产生历史步（仍 2 步）',
    String(afterCheck.body.history.undoSteps),
  )
  expect(afterCheck.body.locked === false, '服务端锁仍为 false（界面自动锁没有冒充服务端锁）')
  await shot(page, 'p89-03-add-load-run.png')

  // ── struct.undo / struct.redo（工具级，服务端历史） ─────────
  await chat(page, '撤销上一次修改', 'struct.undo')
  const afterUndo = await api('api/struct/state')
  const windAfterUndo = afterUndo.body.document.patterns.find((pattern) => pattern.id === 11)
  expect(windAfterUndo?.loads.length === 1, 'struct.undo 后荷载回退（风载样式 1 条）', `${windAfterUndo?.loads.length} 条`)
  expect(afterUndo.body.history?.canRedo === true, 'struct.undo 之后可重做')
  expect(
    afterUndo.body.document.members.find((member) => member.id === 2)?.sectionId === 6,
    'undo 只回退荷载那一步，构件修改仍在',
  )
  const undoRow = await page.locator('.bio-ai-tool').last().innerText()
  expect(undoRow.includes('struct.undo'), 'undo 工具行已出现', undoRow.slice(0, 160))
  await shot(page, 'p89-04-undo.png')

  await chat(page, '重做刚才那一步', 'struct.redo')
  const afterRedo = await api('api/struct/state')
  const windAfterRedo = afterRedo.body.document.patterns.find((pattern) => pattern.id === 11)
  expect(windAfterRedo?.loads.length === 2, 'struct.redo 后荷载恢复（风载样式 2 条）', `${windAfterRedo?.loads.length} 条`)

  // ── 服务端锁：工具 / HTTP 撤销 / 编辑路由全被拒 ───────────
  const lockOn = await api('api/struct/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: true }),
  })
  expect(lockOn.status === 200 && lockOn.body?.locked === true, 'POST /api/struct/lock 锁定成功', JSON.stringify(lockOn.body))
  const toolLocked = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({
      name: 'struct.update_member',
      arguments: { id: 2, member: { sectionId: 6 } },
      confirmed: true,
    }),
  })
  expect(
    toolLocked.status === 200 &&
      toolLocked.body?.ok === false &&
      String(toolLocked.body?.error?.message ?? '').includes('已锁定'),
    '锁定态：修改类工具被拒（200 + {ok:false}）',
    JSON.stringify(toolLocked.body?.error),
  )
  const undoLocked = await api('api/struct/undo', { method: 'POST', body: '{}' })
  expect(
    undoLocked.status === 409 && undoLocked.body?.error?.code === 'model-locked',
    '锁定态：HTTP 撤销 409 model-locked',
    `HTTP ${undoLocked.status}`,
  )
  const editLocked = await api('api/struct/members', {
    method: 'POST',
    body: JSON.stringify({ action: 'update', id: 2, member: { sectionId: 6 } }),
  })
  expect(
    editLocked.status === 409 && editLocked.body?.error?.code === 'model-locked',
    '锁定态：HTTP 编辑路由 409（服务端兜底）',
    `HTTP ${editLocked.status}`,
  )
  const stateLocked = await api('api/struct/state')
  expect(stateLocked.body?.locked === true, '/api/struct/state 如实下发 locked=true')
  const lockOff = await api('api/struct/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: false }),
  })
  expect(lockOff.body?.locked === false, '解锁成功', JSON.stringify(lockOff.body))
  const afterUnlock = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({
      name: 'struct.update_member',
      arguments: { id: 2, member: { sectionId: 6 } },
      confirmed: true,
    }),
  })
  expect(
    afterUnlock.status === 200 && afterUnlock.body?.ok === true,
    '解锁后同一工具调用成功',
    JSON.stringify(afterUnlock.body?.error ?? ''),
  )

  // ── cad-only：结构工具全部不可见 / 不可调 ─────────────────
  const switched = await switchProfile('cad-only')
  expect(switched.status === 200, '切换到 cad-only 成功', `HTTP ${switched.status}`)
  const cadOnlyTools = await waitUntil(async () => {
    const response = await api('api/tools')
    if (response.status === 503) return false
    return response
  }, 'cad-only 下 /api/tools 可读')
  expect(
    cadOnlyTools.status === 200 && (cadOnlyTools.body?.tools ?? []).length === 0,
    'cad-only 下 /api/tools 为空（0 条服务端工具）',
    `${(cadOnlyTools.body?.tools ?? []).length} 条`,
  )
  const cadOnlyCall = await api('api/tools/call', {
    method: 'POST',
    body: JSON.stringify({ name: 'struct.update_member', arguments: {}, confirmed: true }),
  })
  expect(
    cadOnlyCall.status === 404 || cadOnlyCall.status === 403,
    'cad-only 下调用 struct.update_member 被拒（404/403）',
    `HTTP ${cadOnlyCall.status}`,
  )

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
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
    'cad-only：16 个结构工具全部消失',
    cadOnlyChips.chips.filter((name) => name.startsWith('struct.')).join(', '),
  )
  expect(
    cadOnlyChips.header.includes('客户端 15') && cadOnlyChips.header.includes('服务端 0'),
    'cad-only：来源数量 = 客户端 15 · 服务端 0',
    cadOnlyChips.header,
  )

  const restored = await switchProfile('struct')
  expect(restored.status === 200, '切回 struct 成功', `HTTP ${restored.status}`)

  // ── 控制台 / HTTP ─────────────────────────────────────────
  const unexpectedHttp = httpErrors.filter((line) => !(line.includes('503') && line.includes('/api/')))
  const unexpectedConsole = consoleErrors.filter((line) => !/503|profile-switching|Failed to load resource/.test(line))
  expect(unexpectedConsole.length === 0, '控制台 0 error（503 除外）', unexpectedConsole.slice(0, 5).join(' | '))
  expect(unexpectedHttp.length === 0, '页面无意外 4xx/5xx（503 除外）', unexpectedHttp.slice(0, 5).join(' | '))

  const requestsWithTools = fake.requests.filter((entry) => Array.isArray(entry.tools) && entry.tools.length > 0)
  expect(requestsWithTools.length >= 5, '模型每轮都收到合并后的 function 表', `${requestsWithTools.length} 轮`)
  const toolNamesSent = new Set(
    requestsWithTools.flatMap((entry) => entry.tools.map((tool) => tool.function?.name)),
  )
  expect(
    STRUCT_TOOL_NAMES.every((name) => toolNamesSent.has(name)) &&
      CAD_TOOL_NAMES.every((name) => toolNamesSent.has(name)),
    '模型侧 function 表同时包含客户端与服务端（新增 10 个也在）',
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
  if (failed > 0) exitCode = 1
  note(`\n结果：${passed}/${checks.length} PASS，${failed} FAIL；进程退出码 ${exitCode}`)
  writeFileSync(
    LOG_PATH,
    [
      `P89 真机验收日志（${new Date().toISOString()}）`,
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
}
process.exit(exitCode)
