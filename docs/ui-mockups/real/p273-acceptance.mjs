/**
 * P273 真机验收：上下文对齐 DSH、写操作自动应用（无提案/确认卡/工具卡）、
 * 只文档层可 undo、轮末只显示按对象类型统计的数量、动态上下文与历史预算。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p273-acceptance.mjs
 *
 * 自起演示服务（端口 5399，隔离 /tmp/p273-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 初始文档加载、工具表可用；
 *  ② 一轮创建两个点：自动落地、无提案卡/确认卡/工具卡，摘要「已创建：点 2」，
 *     文档 store 恰好 +2 条 undo；
 *  ③ 用已有点 id 创建直线：摘要「已创建：直线 1」；
 *  ④ 修改图层颜色：摘要「已修改：图层 1」；
 *  ⑤ 创建圆（含圆心点）：自动创建点与圆，摘要数量正确；
 *  ⑥ 删除圆（声明 irreversible 但可 undo）：自动应用，摘要「已删除：圆 1」；
 *  ⑦ 导出/导入/script/选择：全部被安全边界拒绝，文档零变化、无确认卡；
 *  ⑧ undo 一条回退删除；深度/对象数回到删除前；
 *  ⑨ 上下文：动态上下文每步刷新、工具结果 >8k 被裁剪成合法 JSON、
 *     长历史被按轮省略并在系统提示里留【历史压缩】、模型历史保留 tool 消息；
 *  ⑩ `/plan` 斜杠命令仍可用（P265 兼容），不把斜杠文本发给模型；
 *  ⑪ 运行中状态显示「处理中…」；0 pageerror / 0 非预期 console error / 0 dialog。
 *
 * 断言 ≥30。日志写 p273-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P273_PORT ?? 5399)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p273-arch-data'
const WORKSPACE_DIR = '/tmp/p273-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p273-verify-log.txt')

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
 * 假模型（NDJSON）：按 `plan` 发 tool_calls；收到 tool 结果后的下一步回 finalText。
 * 这是供应商协议层面的假模型，不解析业务语义——验收检查的是客户端编排与文档事实。
 */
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
    state.requests.push(payload)
    const messages = Array.isArray(payload.messages) ? payload.messages : []
    const last = messages.at(-1)
    const finalStep = last?.role === 'tool'
    const plan = Array.isArray(state.plan) ? state.plan : []
    const toolCalls = !finalStep && plan.length > 0
      ? plan.map((item, index) => ({
          id: `call_${state.calls}_${index}`,
          type: 'function',
          function: {
            name: item.name,
            arguments: JSON.stringify(item.args ?? {}),
          },
        }))
      : []
    const content = toolCalls.length === 0 ? (state.finalText ?? '完成。') : null
    if (toolCalls.length === 0 && state.delayFinalMs > 0) {
      await wait(state.delayFinalMs)
    }
    const events = []
    for (const call of toolCalls) {
      events.push({ type: 'tool_call', id: call.id, name: call.function.name, arguments: call.function.arguments })
    }
    events.push({
      type: 'done',
      message: {
        role: 'assistant',
        content,
        ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
      },
      finishReason: toolCalls.length === 0 ? 'stop' : 'tool_calls',
    })
    state.calls += 1
    await route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: `${events.map((event) => JSON.stringify(event)).join('\n')}\n`,
    })
  })
}

let browser = null
let page = null
let server = null
let fatal = null
const nativeDialogs = []
const modelState = { calls: 0, requests: [], plan: [], finalText: '完成。', delayFinalMs: 0 }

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
  const summaryText = async () => {
    const summary = page.locator('.bio-ai-msg.is-summary .bio-ai-bubble')
    if ((await summary.count()) === 0) return null
    return (await summary.last().innerText()).trim()
  }
  const docState = () =>
    page.evaluate(() => {
      const state = globalThis.__cad3dGeo?.state?.() ?? null
      const document = state?.document ?? null
      return {
        loaded: state?.loaded === true,
        objects: (document?.objects ?? []).map((object) => ({
          id: object.id,
          kind: object.kind,
          layerId: object.layerId,
        })),
        layers: (document?.layers ?? []).map((layer) => ({
          id: layer.id,
          name: layer.name,
          color: layer.color,
        })),
        currentLayerId: document?.currentLayerId ?? null,
        depth: state?.history?.depth ?? 0,
      }
    })
  const openAi = async () => {
    await tabButton('ai').click()
    await wait(250)
  }
  /** 发送一条指令并等到这一轮真正结束（输入框恢复可用 + 模型 final 已出现）。 */
  const askAi = async (text, { expectSummary = null, timeoutMs = 60000 } = {}) => {
    const before = modelState.calls
    await aiInput().click()
    await aiInput().fill(text)
    await wait(80)
    await aiInput().press('Enter')
    await waitUntil(async () => {
      const disabled = await aiInput().isDisabled()
      const calls = modelState.calls
      if (disabled || calls <= before) return false
      if (expectSummary !== null) {
        const summary = await summaryText()
        if (summary === null || !summary.includes(expectSummary)) return false
      }
      return true
    }, `等待轮末：${text}`, timeoutMs)
    await wait(150)
  }
  const chatHas = (text) => waitUntil(async () => (await chatText()).includes(text), `聊天区出现：${text}`)

  await openAi()
  await wait(300)
  // 「处理中」只存在于工具执行到下一步模型调用之间，轮询很容易错过。
  // 用 MutationObserver 记录状态行出现过的所有文本，断言"曾经显示过"。
  await page.evaluate(() => {
    const element = document.querySelector('.bio-ai-status')
    if (element === null) return
    globalThis.__aiStatusLog = [element.textContent ?? '']
    new MutationObserver(() => {
      globalThis.__aiStatusLog.push(element.textContent ?? '')
    }).observe(element, { childList: true, subtree: true, characterData: true })
  })

  /* ───────── ① 初始状态 ───────── */
  let doc = await docState()
  expect(doc.loaded === true, '几何文档加载完成')
  const initialObjectCount = doc.objects.length
  const initialDepth = doc.depth
  const initialLayerId = doc.currentLayerId
  expect(typeof initialLayerId === 'string' && initialLayerId !== '', '当前图层可用', String(initialLayerId))
  const toolNames = await page.evaluate(() =>
    (globalThis.__cad3dGeo?.aiTools?.() ?? []).map((tool) => tool.name),
  )
  expect(toolNames.includes('cad.create_point'), '工具表含 cad.create_point')
  expect(toolNames.includes('cad.delete_objects'), '工具表含 cad.delete_objects')
  expect(toolNames.includes('cad.export_3dm'), '工具表含 cad.export_3dm（供拒绝用例）')
  expect(
    (await page.locator('.bio-ai-tool').count()) === 0 &&
      (await page.locator('[data-role="proposal"]').count()) === 0,
    '初始没有工具卡/提案卡',
  )

  /* ───────── ② 一轮创建两个点：自动应用 + 摘要 ───────── */
  modelState.plan = [
    { name: 'cad_create_point', args: { point: [0, 0, 0] } },
    { name: 'cad_create_point', args: { point: [1, 0, 0] } },
  ]
  modelState.finalText = '两个点已创建。'
  modelState.delayFinalMs = 600
  const beforePoints = await docState()
  await aiInput().click()
  await aiInput().fill('创建两个点')
  await aiInput().press('Enter')
  await waitUntil(
    async () =>
      await page.evaluate(() =>
        (globalThis.__aiStatusLog ?? []).some((text) => String(text).includes('处理中')),
      ),
    '工具执行中状态「处理中」',
    20000,
  )
  expect(
    await page.evaluate(() =>
      (globalThis.__aiStatusLog ?? []).some((text) => String(text).includes('处理中')),
    ),
    '运行中显示过「处理中」，不画工具卡',
  )
  await waitUntil(async () => (await summaryText()) !== null, '第一轮摘要出现')
  await wait(250)
  modelState.delayFinalMs = 0
  doc = await docState()
  expect(
    (await summaryText()) === '已创建：点 2；可用 undo 撤销。',
    '摘要：只按对象类型给数量',
    String(await summaryText()),
  )
  expect(doc.objects.length === beforePoints.objects.length + 2, '两个点已写入文档（自动应用）')
  expect(doc.depth === beforePoints.depth + 2, '每个写各产生一条 undo（深度 +2）')
  expect((await page.locator('.bio-ai-tool').count()) === 0, '不渲染逐个工具卡/工具事件')
  expect((await page.locator('[data-role="proposal"]').count()) === 0, '没有提案卡')
  expect(
    (await page.locator('[data-act="apply"], [data-act="cancel"]').count()) === 0,
    '没有应用/取消确认按钮',
  )
  expect(nativeDialogs.length === 0, '没有原生确认 dialog')
  const pointIds = doc.objects.filter((object) => object.kind === 'point').map((object) => object.id)
  expect(pointIds.length >= 2, '文档里至少有 2 个点可引用', pointIds.join(','))

  /* ───────── ③ 用已有点 id 建线 ───────── */
  modelState.plan = [
    { name: 'cad_create_line', args: { start: pointIds.at(-2), end: pointIds.at(-1) } },
  ]
  modelState.finalText = '直线已创建。'
  const beforeLine = await docState()
  await askAi('用这两个点画一条直线', { expectSummary: '已创建：直线' })
  doc = await docState()
  expect((await summaryText()) === '已创建：直线 1；可用 undo 撤销。', '直线摘要数量正确', String(await summaryText()))
  expect(doc.objects.length === beforeLine.objects.length + 1, '直线写入（端点复用，没有新建点）')
  expect(doc.depth === beforeLine.depth + 1, '建线一条 undo')

  /* ───────── ④ 修改图层 ───────── */
  modelState.plan = [
    { name: 'cad_update_layer', args: { id: initialLayerId, patch: { color: '#ff0000' } } },
  ]
  modelState.finalText = '图层颜色已改。'
  const beforeLayer = await docState()
  await askAi('把当前图层改成红色', { expectSummary: '已修改：图层' })
  doc = await docState()
  expect((await summaryText()) === '已修改：图层 1；可用 undo 撤销。', '图层摘要数量正确', String(await summaryText()))
  expect(
    doc.layers.find((layer) => layer.id === initialLayerId)?.color === '#ff0000',
    '图层颜色真实写入文档',
  )
  expect(doc.depth === beforeLayer.depth + 1, '改图层一条 undo')

  /* ───────── ⑤ 创建圆（自动带圆心点） ───────── */
  modelState.plan = [{ name: 'cad_create_circle', args: { center: [5, 5, 0], radius: 1 } }]
  modelState.finalText = '圆已创建。'
  const beforeCircle = await docState()
  await askAi('画一个半径 1 米的圆', { expectSummary: '已创建：' })
  doc = await docState()
  expect(
    (await summaryText()) === '已创建：圆 1；可用 undo 撤销。',
    '建圆摘要数量正确（v3 曲线自带圆心坐标，不新建点）',
    String(await summaryText()),
  )
  expect(doc.objects.length === beforeCircle.objects.length + 1, '圆写入文档（圆心坐标内联）')
  expect(doc.depth === beforeCircle.depth + 1, '建圆（含点）只有一条 undo')
  const circle = doc.objects.find((object) => object.kind === 'circle')
  expect(circle !== undefined, '文档里能找到圆', circle?.id ?? '')

  /* ───────── ⑥ 删除圆（irreversible 声明，但可 undo） ───────── */
  modelState.plan = [{ name: 'cad_delete_objects', args: { ids: [circle.id] } }]
  modelState.finalText = '圆已删除。'
  const beforeDelete = await docState()
  await askAi('删掉这个圆', { expectSummary: '已删除：圆' })
  doc = await docState()
  expect((await summaryText()) === '已删除：圆 1；可用 undo 撤销。', '删除摘要数量正确', String(await summaryText()))
  expect(!doc.objects.some((object) => object.id === circle.id), '圆已从文档删除')
  expect(doc.depth === beforeDelete.depth + 1, '删除一条 undo')

  /* ───────── ⑦ 安全边界：导出/导入/脚本/选择全部拒绝 ───────── */
  modelState.plan = [
    { name: 'cad_export_3dm', args: {} },
    { name: 'cad_import_3dm', args: { data: 'AAAA' } },
    { name: 'cad_run_script', args: { actions: [] } },
    { name: 'cad_select_objects', args: { ids: [circle.id] } },
  ]
  modelState.finalText = '已拒绝：导出/导入/脚本/选择都不在允许范围。'
  const beforeReject = await docState()
  const summaryBefore = await page.locator('.bio-ai-msg.is-summary').count()
  const requestBeforeReject = modelState.requests.length
  await askAi('导出并清空', { timeoutMs: 60000 })
  await chatHas('已拒绝')
  doc = await docState()
  const rejectRequest = modelState.requests.at(-1)
  // 请求历史里还有前几轮的 tool 消息；只看这一轮新增的“被拒绝”载荷。
  const rejectionPayloads = (rejectRequest?.messages ?? [])
    .filter((message) => message.role === 'tool')
    .map((message) => {
      try {
        return JSON.parse(message.content)
      } catch {
        return null
      }
    })
    .filter((payload) => payload !== null && payload.rejected === true)
  expect(doc.objects.length === beforeReject.objects.length, '被拒绝的操作不改文档')
  expect(doc.depth === beforeReject.depth, '被拒绝的操作不产生 undo')
  expect(
    (await page.locator('.bio-ai-msg.is-summary').count()) === summaryBefore,
    '没有文档变化时不写摘要行',
  )
  expect(rejectionPayloads.length === 4, '四个被拒绝的调用都有配对的 tool 消息', String(rejectionPayloads.length))
  expect(
    rejectionPayloads.every((payload) => payload.ok === false),
    '四个调用都被安全边界拒绝（rejected:true）',
    JSON.stringify(rejectionPayloads.map((payload) => payload.error).slice(0, 2)),
  )
  expect(
    rejectionPayloads.some((payload) => /导出|导入|run_script|会话态|文档层|拒绝/.test(payload?.error ?? '')),
    '拒绝原因是可操作的中文说明',
  )
  expect(
    (await page.locator('[data-role="proposal"]').count()) === 0,
    '拒绝时也不弹确认/提案卡',
  )
  expect(modelState.requests.length > requestBeforeReject, '拒绝轮仍与模型完成了一次对话')

  /* ───────── ⑧ undo 一条：回退删除 ───────── */
  const depthBeforeUndo = doc.depth
  await page.evaluate(() => globalThis.__cad3dGeo?.session?.undo?.())
  await wait(500)
  doc = await docState()
  expect(doc.depth === depthBeforeUndo - 1, 'undo 一条：undo 栈深度 -1')
  expect(doc.objects.some((object) => object.id === circle.id), 'undo 后圆回来了')
  expect((await summaryText())?.includes('可用 undo 撤销'), '摘要明确提示可用 undo 撤销')

  /* ───────── ⑨ 上下文：动态刷新 / 工具结果裁剪 / 历史预算 ───────── */
  const beforeContext = modelState.requests.length
  modelState.plan = []
  modelState.finalText = '好的。'
  await askAi('现在文档里有多少对象？')
  const contextRequest = modelState.requests.at(-1)
  const previousRequest = modelState.requests.at(-2)
  const systemText = String(contextRequest?.messages?.[0]?.content ?? '')
  const tailMessage = (contextRequest?.messages ?? []).find(
    (message) => message.role === 'user' && String(message.content ?? '').includes('【动态上下文】'),
  )
  const tailText = String(tailMessage?.content ?? '')
  // 静态领域提示里本来就有「每次回答前先读【动态上下文】」这句规则文本；
  // 要断言的是**注入的数据块**不在静态前缀里（【动态上下文】+ untrusted 区块）。
  expect(
    !/【动态上下文】\s*<untrusted_context>/.test(systemText),
    'KV-Cache 优化：动态上下文数据块不写进静态系统提示前缀',
  )
  if (previousRequest) {
    expect(
      systemText === String(previousRequest?.messages?.[0]?.content ?? ''),
      'KV-Cache 优化：相邻请求的系统提示前缀逐字一致',
    )
  }
  expect(tailText.includes('【动态上下文】'), '尾随上下文带【动态上下文】段')
  expect(/对象 \d+/.test(tailText), '动态上下文按当前文档给对象数量', tailText.match(/对象 \d+[^\n]*/)?.[0] ?? '')
  expect(
    tailText.includes(`对象 ${doc.objects.length}`),
    '动态上下文与轮末文档一致（每步刷新，不是旧快照）',
    `期望 对象 ${doc.objects.length}`,
  )
  expect(
    tailText.includes('图层'),
    '动态上下文包含图层摘要',
  )
  expect(
    (contextRequest?.messages ?? []).some((message) => message.role === 'tool'),
    '模型内部仍保留上一轮必要的 tool 消息',
  )
  expect(modelState.requests.length > beforeContext, '上下文轮完成了一次真实模型请求')

  // 工具结果截断：先批量种 260 个点（绕过 AI，直接走 session，一条 undo），
  // 再让模型调用 cad.list_objects——结果超过 8192 字符，必须被预算化。
  await page.evaluate(async () => {
    const session = globalThis.__cad3dGeo.session
    const objects = Array.from({ length: 260 }, (_, index) => ({
      kind: 'point',
      point: [index, 2, 0],
    }))
    await session.createBatch(objects)
  })
  await wait(500)
  modelState.plan = [{ name: 'cad_list_objects', args: {} }]
  modelState.finalText = '对象列表已读取。'
  await askAi('列出全部对象', { timeoutMs: 90000 })
  const listRequest = modelState.requests.at(-1)
  const listToolMessages = (listRequest?.messages ?? []).filter((message) => message.role === 'tool')
  const listPayloadText = listToolMessages.at(-1)?.content ?? ''
  expect(listPayloadText.length < 8192, '工具结果长度在预算内（< 8192）', String(listPayloadText.length))
  let listPayload = null
  try {
    listPayload = JSON.parse(listPayloadText)
  } catch {
    listPayload = null
  }
  expect(listPayload?.truncated === true, '工具结果被截断（合法 JSON 包装）')
  expect(
    typeof listPayload?.head === 'string' && typeof listPayload?.tail === 'string',
    '截断保留头/尾与说明',
  )
  expect(
    (listPayload?.originalChars ?? 0) > 8192,
    '原始工具结果确实超预算',
    String(listPayload?.originalChars),
  )
  expect(!listPayloadText.includes('"name":"pt-130"'), '中间大段 JSON 不进入历史')

  // 历史预算：一个超长回复 + 两轮小对话后，最旧轮必须被省略且留摘要。
  modelState.plan = []
  modelState.finalText = `长回答：${'上下文预算'.repeat(8000)}`
  await askAi('给我一段很长很长的回答')
  modelState.finalText = '知道了。'
  await askAi('收到')
  const hugeRequest = modelState.requests.at(-1)
  expect(
    (hugeRequest?.messages ?? []).some((message) => (message.content ?? '').length > 20000),
    '超长回复确实进入了下一轮历史（用于预算测试）',
    String((hugeRequest?.messages ?? []).map((message) => (message.content ?? '').length).join(',')),
  )
  await askAi('再说一句')
  const trimmedRequest = modelState.requests.at(-1)
  const trimmedSystem = String(trimmedRequest?.messages?.[0]?.content ?? '')
  const tailContextMessage =
    (trimmedRequest?.messages ?? []).find(
      (message) => message.role === 'user' && String(message.content ?? '').includes('【动态上下文】'),
    ) ?? null
  const nonSystem = (trimmedRequest?.messages ?? []).filter(
    (message) => message.role !== 'system' && message !== tailContextMessage,
  )
  const summaryHost = String(tailContextMessage?.content ?? trimmedSystem)
  const chars = nonSystem.reduce((sum, message) => {
    const content = typeof message.content === 'string' ? message.content : ''
    return sum + content.length
  }, 0)
  expect(summaryHost.includes('【历史压缩】'), '长历史被省略并在尾随上下文留【历史压缩】')
  expect(chars <= 24000, '裁剪后的历史不超过预算（24000 字符）', String(chars))
  expect(
    /较早的 \d+ 轮对话已按上下文预算省略/.test(summaryHost),
    '历史摘要说明省略了多少轮',
    summaryHost.match(/【历史压缩】[^\n]*/)?.[0] ?? '',
  )
  expect(
    nonSystem.length > 0 && nonSystem[0].role === 'user',
    '裁剪以整轮为单位：历史首条是 user，不出现孤立 tool 消息',
    nonSystem.map((message) => message.role).join(','),
  )
  // 工具消息在“工具轮之后的下一请求”里保留（上面已断言）；这里再确认
  // 裁剪不会把 assistant tool_calls 与 tool 拆开。
  let pairingOk = true
  for (let index = 0; index < nonSystem.length; index += 1) {
    const message = nonSystem[index]
    if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue
    if (nonSystem[index + 1]?.role !== 'tool') pairingOk = false
  }
  expect(pairingOk, '裁剪后 assistant tool_calls 与 tool 消息仍配对')

  /* ───────── ⑩ /plan 兼容（P265） ───────── */
  const requestsBeforePlan = modelState.requests.length
  await aiInput().click()
  await aiInput().fill('/plan')
  await wait(120)
  await aiInput().press('Enter')
  await wait(300)
  expect((await chatText()).includes('计划模式已开启'), '/plan 仍可用（斜杠命令兼容）')
  expect(modelState.requests.length === requestsBeforePlan, '/plan 不把斜杠文本发给模型')
  await aiInput().click()
  await aiInput().fill('/plan')
  await wait(120)
  await aiInput().press('Enter')
  await wait(300)
  expect((await chatText()).includes('计划模式已关闭'), '/plan 再次执行可关闭计划模式')

  /* ───────── ⑪ AI 会话按 profile 隔离（P273 补充要求） ───────── */
  const archSessionKey = 'bio.ai.session.arch-scheme'
  const structSessionKey = 'bio.ai.session.struct'
  const archSessionId = await page.evaluate((key) => localStorage.getItem(key), archSessionKey)
  expect(
    typeof archSessionId === 'string' && archSessionId.startsWith('s-arch-scheme-'),
    'arch 会话 id 带 profile 段并存在专属 key',
    String(archSessionId),
  )
  const archStorageBefore = await page.evaluate((key) => localStorage.getItem(key), archSessionKey)
  const archHistoryHasText = await chatText()
  expect(archHistoryHasText.includes('创建两个点'), '切换前 arch 对话历史非空')

  // 服务端拒绝跨专业读取：用 arch 的 id + struct 的 profileId 必须 404。
  const crossProfile = await requestJson(
    `/api/ai/session/${encodeURIComponent(archSessionId)}?profileId=struct`,
  )
  expect(crossProfile.status === 404, '服务端拒绝跨专业读取会话（404）', String(crossProfile.status))

  const switchProfile = async (profileId) => {
    const switched = await requestJson('/api/profile/switch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId, confirm: true }),
    })
    expect(switched.status === 200, `切换到 ${profileId}`, switched.text.slice(0, 120))
    await page.goto(BASE, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
    await page.waitForSelector('.bio-ai-assistant', { timeout: 180000 })
    await openAi()
    await wait(900)
  }

  await switchProfile('struct')
  const structProfile = await page.evaluate(async () => {
    const response = await fetch('/api/profile')
    return response.ok ? response.json() : null
  })
  expect(structProfile?.profile?.id === 'struct', '页面已按 struct 重新装配')
  expect((await chatText()).trim() === '', '切到 struct 后对话历史为空（不继承 arch）')
  expect(
    (await page.locator('.bio-ai-msg').count()) === 0 &&
      (await page.locator('[data-role="plan"]:not(.is-hidden)').count()) === 0,
    '切到 struct 后没有 arch 的消息/计划',
  )
  const structSessionId = await waitUntil(
    async () => page.evaluate((key) => localStorage.getItem(key), structSessionKey),
    'struct 会话创建',
    30000,
  )
  expect(
    typeof structSessionId === 'string' && structSessionId.startsWith('s-struct-'),
    'struct 会话 id 带 profile 段，与 arch 的 key/id 分开',
    String(structSessionId),
  )
  expect(structSessionId !== archSessionId, '两个专业的 sessionId 不同')
  expect(
    (await page.evaluate((key) => localStorage.getItem(key), archSessionKey)) === archStorageBefore,
    '切到 struct 不会覆盖 arch 的会话 id',
  )

  modelState.plan = []
  modelState.finalText = '收到结构你好。'
  const structRequestBefore = modelState.requests.length
  await askAi('结构你好')
  await chatHas('收到结构你好。')
  const structRequest = modelState.requests.at(-1)
  const structSystem = String(structRequest?.messages?.[0]?.content ?? '')
  const structToolNames = (structRequest?.tools ?? []).map((tool) => tool.function?.name ?? '')
  expect(
    (structRequest?.messages ?? []).every(
      (message) => !String(message.content ?? '').includes('创建两个点'),
    ),
    'struct 请求不继承 arch 的对话历史',
  )
  expect(structSystem.includes('结构建模与分析助手'), 'struct 注入结构领域段')
  expect(!structSystem.includes('建筑方案三维设计助手'), 'struct 不注入 arch 领域段')
  expect(
    structToolNames.length > 0 && structToolNames.every((name) => !name.startsWith('cad_')),
    'struct 工具表没有 cad.*（与 arch 不同）',
    structToolNames.slice(0, 6).join(','),
  )
  expect(
    !structSystem.includes('cad.create_line') && !structSystem.includes('cad.create_circle'),
    'struct 动态上下文不注入 CAD 工具',
  )
  expect(modelState.requests.length > structRequestBefore, 'struct 轮真实调用模型')

  await switchProfile('arch-scheme')
  await waitUntil(
    async () => (await chatText()).includes('创建两个点'),
    '切回 arch 恢复自己的历史',
    30000,
  )
  expect((await chatText()).includes('创建两个点'), '切回 arch 后历史仍在')
  expect(!(await chatText()).includes('结构你好'), '切回 arch 不显示 struct 的消息')
  expect(
    (await page.evaluate((key) => localStorage.getItem(key), archSessionKey)) === archSessionId,
    'arch 会话 id 未被 struct 覆盖',
  )

  await switchProfile('struct')
  await waitUntil(
    async () => (await chatText()).includes('结构你好'),
    '再次切到 struct 恢复自己的历史',
    30000,
  )
  expect((await chatText()).includes('结构你好'), '切回 struct 后历史仍在')
  expect(!(await chatText()).includes('创建两个点'), 'struct 不显示 arch 的消息')
  expect((await page.locator('[data-role="plan"]:not(.is-hidden)').count()) === 0, 'struct 没有继承 arch 的计划')
  expect((await page.locator('.bio-ai-queue-item').count()) === 0, 'struct 没有继承 arch 的队列')

  /* ───────── ⑫ 页面健康 ───────── */
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p273-01-summary-no-cards.png') })
  note(`截图 ${resolve(SCREENSHOT_DIR, 'p273-01-summary-no-cards.png')}`)
  expect((await page.locator('.bio-ai-tool').count()) === 0, '整轮结束后仍没有工具卡')
  expect((await page.locator('[data-role="proposal"]').count()) === 0, '整轮结束后仍没有提案卡')
  expect(nativeDialogs.length === 0, '整个验收 0 原生 dialog', nativeDialogs.join(' | '))
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409|ERR_ABORTED)/i.test(text) &&
      !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' | '))

  const failed = checks.filter((check) => check.pass !== true)
  note('')
  note(`断言：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    fatal = `${failed.length} 条断言失败`
  }
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
  try {
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p273-fatal.png') })
  } catch {
    // 截图失败不覆盖原始错误。
  }
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 浏览器已退出。
  }
  try {
    if (server !== null) {
      server.child.kill('SIGTERM')
      await wait(500)
      if (server.child.exitCode === null) server.child.kill('SIGKILL')
    }
  } catch {
    // 服务已退出。
  }
  const passed = checks.filter((check) => check.pass === true).length
  const failed = checks.length - passed
  note('')
  note('# P273 验收日志（上下文对齐 DSH + 自动应用 + 无提案/工具卡 + 文档层 undo）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme，假模型）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
