/**
 * P235 真机验收：底部双标签 dock（命令 / AI 共享一条底栏）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p235-acceptance.mjs
 *
 * 自起演示服务（端口 5291，隔离 /tmp/p235-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 两个标签「命令 / AI」、默认激活 AI、AI 面板整体搬进 AI 标签；
 *     状态栏在最底部（P264 已移除「法律声明」常驻条，底部不再多一行）；
 *  ② 底栏高度拖动 / 收起 / F2 最大化；每标签高度/宽度写 localStorage 并刷新恢复；
 *  ③ Ctrl+1/Ctrl+2/Ctrl+~，视口普通字符自动切命令并写入；输入框/对话框不抢；
 *  ④ 命令历史（回显/提示/错误/结果，最近 100 条）、补全/Tab/↑/Space/Ctrl+L、
 *     历史折叠、「提示/选项」chips；为 P236 预留 setPrompt 且可点击；
 *  ⑤ AI 写操作自动应用（P273，假模型）：无提案卡/应用按钮，轮末摘要进对话与命令历史；
 *  ⑥ AI 写与命令 undo 共用文档 store：每条写一条 undo；命令 undo 后 AI 再写不串状态；
 *  ⑦ 命令运行中切 AI 不取消命令；状态栏/标签徽标显示运行中/未读；
 *  ⑧ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p235-01…07。
 *
 * 断言 ≥30。日志写 p235-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P235_PORT ?? 5291)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p235-arch-data'
const WORKSPACE_DIR = '/tmp/p235-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p235-verify-log.txt')
const DOCK_STORAGE_KEY = 'bio-ui.dock.v1'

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

async function fetchText(path) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`)
  return response.ok ? response.text() : ''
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
 * 假模型（NDJSON 流）：每个新 user 轮返回一个 `cad.create_point` 工具调用；
 * 工具结果回送后返回纯文本收尾。用户说「你好」时只回纯文本，用来测未读徽标。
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
    state.calls += 1
    let payload = {}
    try {
      payload = JSON.parse(route.request().postData() ?? '{}')
    } catch {
      payload = {}
    }
    const messages = Array.isArray(payload.messages) ? payload.messages : []
    const last = messages[messages.length - 1]
    const lastUser = [...messages].reverse().find((message) => message.role === 'user')
    const userText = typeof lastUser?.content === 'string' ? lastUser.content : ''
    const plainOnly = userText.includes('你好')
    const toolContinuation = last?.role === 'tool'
    const toolCall = {
      id: 'call-p235',
      type: 'function',
      function: {
        name: 'cad.create_point',
        arguments: JSON.stringify({ point: [state.calls, state.calls + 1, 0] }),
      },
    }
    let lines
    if (plainOnly || toolContinuation) {
      lines = [
        JSON.stringify({ type: 'delta', text: '好的。' }),
        JSON.stringify({
          type: 'done',
          message: { role: 'assistant', content: '好的。' },
          finishReason: 'stop',
        }),
      ]
    } else {
      lines = [
        JSON.stringify({ type: 'delta', text: '我创建一个点。' }),
        JSON.stringify({
          type: 'tool_call',
          id: toolCall.id,
          name: toolCall.function.name,
          arguments: toolCall.function.arguments,
        }),
        JSON.stringify({
          type: 'done',
          message: { role: 'assistant', content: null, tool_calls: [toolCall] },
          finishReason: 'tool_calls',
        }),
      ]
    }
    // 纯文本轮稍慢一点，便于"发送后立刻切走 → 未读"的验收。
    if (plainOnly) await wait(450)
    await route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: `${lines.join('\n')}\n`,
    })
  })
}

let browser = null
let page = null
let server = null
let fatal = null
const nativeDialogs = []
const modelState = { calls: 0 }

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

  // 服务端托管的是 packages/bio-ui/dist：没重新 build 会拿到旧外壳。
  const dockBundle = await fetchText('/vendor/bio-ui/dock.js')
  if (!dockBundle.includes('bio-dock')) {
    throw new Error('bio-ui 构建产物过旧（缺少 P235 dock）：请先运行 `pnpm run build`。')
  }
  expect(true, 'bio-ui dist 含 P235 dock 模块')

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
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(async () => (await page.evaluate(() => window.__cad3dGeo.state().loaded)) === true, '几何文档加载')
  await wait(800)

  const dock = () => page.locator('[data-role="bottom-dock"]')
  const tabButton = (key) => page.locator(`[data-role="dock-tab"][data-dock-tab="${key}"]`)
  const badge = (key) => page.locator(`[data-role="dock-badge"][data-dock-tab="${key}"]`)
  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const historyText = () => page.locator('[data-role="command-history"]').innerText()
  const dockState = () =>
    page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{}'), DOCK_STORAGE_KEY)
  const pointCount = () =>
    page.evaluate(
      () => window.__cad3dGeo.state().document.objects.filter((object) => object.kind === 'point').length,
    )
  const dockStatusText = async () => {
    const item = page.locator('[data-command="platform.dock"]')
    return (await item.count()) === 0 ? '' : (await item.innerText()).trim()
  }
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  async function typeCommand(text) {
    if (!(await commandInput().isVisible())) {
      await page.locator('[data-role="dock-tab"][data-dock-tab="command"]').click()
    }
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(250)
  }
  async function openAi() {
    await tabButton('ai').click()
    await wait(250)
  }
  async function askAi(text) {
    await openAi()
    const input = page.locator('.bio-ai-input')
    const before = modelState.calls
    await input.fill(text)
    await input.press('Enter')
    // P273：没有“等待确认”的提案暂停；等输入框恢复 + 假模型至少回了一步。
    await waitUntil(async () => {
      const disabled = await input.isDisabled()
      return disabled === false && modelState.calls > before
    }, `AI 轮结束：${text}`, 30000)
    await wait(200)
  }

  /* ───────── ① 布局：双标签、默认命令、状态栏在最底（无常驻条） ───────── */
  const tabLabels = (await page.locator('[data-role="dock-tab"]').allInnerTexts()).map((text) =>
    text.replace(/\s+/g, ''),
  )
  expect(tabLabels.length === 2, '底部只有两个共享标签', JSON.stringify(tabLabels))
  expect(tabLabels[0].includes('AI') && tabLabels[1].includes('命令'), '标签依次为 AI / 命令', JSON.stringify(tabLabels))
  expect((await tabButton('ai').getAttribute('aria-selected')) === 'true', '默认激活 AI 标签')
  expect((await page.locator('.bio-ai-assistant.is-dock').count()) === 1, 'AI 面板整体在 dock 的 AI 标签里')
  expect((await page.locator('[data-role="dock-panel"][data-dock-tab="command"]').count()) === 1, '命令标签有自己的内容区')

  const geometry = await page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector)
      if (element === null) return null
      const box = element.getBoundingClientRect()
      return { top: box.top, bottom: box.bottom, height: box.height }
    }
    return {
      dock: rect('[data-role="bottom-dock"]'),
      status: rect('.bio-status'),
      aiBar: rect('.bio-slot-ai'),
      bottomPanel: rect('.bio-slot-bottom'),
      viewportHeight: window.innerHeight,
    }
  })
  expect(geometry.dock !== null && geometry.dock.height > 100, '底栏默认展开且高度 > 100px', JSON.stringify(geometry.dock))
  expect(geometry.status !== null && geometry.status.top >= geometry.dock.bottom - 1, '状态栏在 dock 下方', `${geometry.dock?.bottom} / ${geometry.status?.top}`)
  expect(
    geometry.status !== null && geometry.status.bottom >= geometry.viewportHeight - 1,
    '状态栏在最底部（P264 移除常驻条后不再有 24px 的附加条）',
    `${geometry.status?.bottom} / ${geometry.viewportHeight}`,
  )
  expect((await page.locator('[data-role="legal-banner"]').count()) === 0, '底部不再有法律声明常驻条')
  expect(
    (await page.locator('.bio-slot-ai').evaluate((element) => getComputedStyle(element).display)) === 'none',
    '原来的 38px AI 条不再占高（让位给 dock）',
  )
  expect((await commandInput().count()) === 1, '命令标签有可输入的命令栏')
  const promptChipCount = await page.locator('[data-role="command-prompt-chip"]').count()
  expect(promptChipCount >= 3, '提示/选项行有可点击 chips', String(promptChipCount))

  /* ───────── ② 命令历史：回显/结果/帮助/错误、补全/历史/重复/清屏/折叠 ───────── */
  await typeCommand('cp')
  const historyAfterCp = await historyText()
  expect(historyAfterCp.includes('> cp'), '命令回显进历史区', historyAfterCp.split('\n').slice(-2).join(' | '))
  expect(historyAfterCp.includes('工作平面：'), '命令结果进历史区', historyAfterCp.split('\n').slice(-2).join(' | '))

  await commandInput().fill('?')
  await commandInput().press('Enter')
  await wait(250)
  expect((await historyText()).includes('命令（共'), '? 帮助列出全部命令')

  await typeCommand('zzz-not-a-command')
  expect((await historyText()).includes('未知命令'), '未知命令的错误进历史区')
  await wait(700)
  expect((await badge('command').innerText()) === '错误', '错误徽标显示在命令标签')

  await commandInput().fill('cp')
  await wait(150)
  const dropdownCount = await page.locator('[data-role="cad3d-commandline-completion"] [data-role="cad3d-commandline-choice"]').count()
  expect(dropdownCount >= 1, '输入 cp 弹出补全候选', String(dropdownCount))
  const firstChoice = page.locator('[data-role="cad3d-commandline-choice"]').first()
  expect((await firstChoice.innerText()).includes('cad3d.cplane.status'), 'cp 精确别名排第一')
  await commandInput().press('Tab')
  await wait(120)
  expect((await commandInput().inputValue()) === 'cp', 'Tab 回填当前候选')
  await commandInput().fill('')
  await commandInput().press('ArrowUp')
  await wait(120)
  expect((await commandInput().inputValue()).length > 0, '↑ 从历史召回上一条命令')
  await commandInput().fill('')
  const beforeRepeat = await page.locator('[data-role="command-message"]').count()
  await commandInput().press(' ')
  await wait(700)
  expect(
    (await page.locator('[data-role="command-message"]').count()) > beforeRepeat,
    '空格重复上一命令（历史区新增回显）',
  )

  await openAi()
  await page.keyboard.press('Control+2')
  await wait(200)
  await commandInput().press('End')
  await commandInput().fill('')
  await page.locator('[data-role="command-prompt-chip"]').first().click()
  await wait(150)
  expect((await commandInput().inputValue()).includes('?'), '提示/选项 chip 可点击并写入输入框')
  await commandInput().fill('')

  /* P236 预留：setPrompt 自定义提示行 + 选项，点击选项写入输入。 */
  await page.evaluate(() => {
    window.__cad3dGeo.commandLine.setPrompt({
      text: 'P236 预留：选择起点方式',
      options: [
        { label: '端点', value: 'end' },
        { label: '中点', value: 'mid' },
      ],
    })
  })
  await wait(150)
  expect((await page.locator('[data-role="command-prompt-text"]').innerText()).includes('P236 预留'), 'setPrompt 改写当前提示行')
  expect((await page.locator('[data-role="command-prompt-chip"]').count()) === 2, 'setPrompt 选项成为可点击 chips')
  await page.locator('[data-role="command-prompt-chip"]').nth(1).click()
  await wait(150)
  expect((await commandInput().inputValue()).includes('mid'), '点击 P236 选项 chip 写入输入框')
  await page.evaluate(() => window.__cad3dGeo.commandLine.clearPrompt())
  await commandInput().fill('')

  await page.locator('[data-role="command-history-toggle"]').click()
  await wait(150)
  expect((await page.locator('[data-role="command-history"]').isVisible()) === false, '历史区可折叠')
  await page.locator('[data-role="command-history-toggle"]').click()
  await wait(150)
  expect((await page.locator('[data-role="command-history"]').isVisible()) === true, '历史区可重新展开')

  await commandInput().click()
  await page.keyboard.press('Control+l')
  await wait(250)
  const cleared = await historyText()
  expect(cleared.includes('命令历史已清空'), 'Ctrl+L 清屏并留下提示', cleared.split('\n').slice(-1).join(''))
  expect((await page.locator('[data-role="command-message"]').count()) <= 2, 'Ctrl+L 后只剩提示行')

  /* ───────── ③ 命令运行中：徽标 + 状态栏 + 切 AI 不取消命令 ───────── */
  await page.evaluate(() => window.__cad3dGeo.callAiTool('cad.create_point', { point: [9, 9, 0] }))
  await waitUntil(async () => (await pointCount()) === 1, '夹具点创建完成')
  await commandInput().click()
  await commandInput().fill('u')
  await commandInput().press('Enter')
  const runningBadge = await badge('command').innerText()
  expect(runningBadge === '运行中', '命令运行中徽标可见', runningBadge)
  await page.keyboard.press('Control+2')
  await wait(20)
  expect((await tabButton('ai').getAttribute('aria-selected')) === 'true', '命令运行中可切到 AI 标签')
  expect((await badge('command').innerText()) === '运行中', '切到 AI 后命令仍在运行（徽标未消失）')
  const runningStatus = await dockStatusText()
  expect(runningStatus.includes('命令运行中'), '状态栏显示「命令运行中」', runningStatus)
  await wait(800)
  expect((await pointCount()) === 0, '切换标签没有取消命令（undo 已生效）')

  /* ───────── ④ 高度拖动 / 每标签宽高持久化 / 收起 / F2 ───────── */
  await page.keyboard.press('Control+1')
  await wait(200)
  const splitter = page.locator('[data-role="dock-splitter"]')
  const splitterBox = await splitter.boundingBox()
  await page.mouse.move(splitterBox.x + 300, splitterBox.y + 2)
  await page.mouse.down()
  await page.mouse.move(splitterBox.x + 300, splitterBox.y - 60, { steps: 5 })
  await page.mouse.up()
  await wait(300)
  let saved = await dockState()
  expect(saved.heights?.command > 240, '拖动底栏分隔条写入每标签高度', JSON.stringify(saved.heights))
  const commandHeight = saved.heights.command

  await openAi()
  const ctxSplitter = page.locator('[data-role="ai-ctx-splitter"]')
  const ctxBox = await ctxSplitter.boundingBox()
  await page.mouse.move(ctxBox.x + 1, ctxBox.y + 20)
  await page.mouse.down()
  await page.mouse.move(ctxBox.x + 80, ctxBox.y + 20, { steps: 5 })
  await page.mouse.up()
  await wait(250)
  saved = await dockState()
  expect(saved.widths?.ai >= 160, '拖动 AI 上下文分隔条写入每标签宽度', JSON.stringify(saved.widths))
  const savedAiWidth = saved.widths.ai
  expect(saved.active === 'ai', '切到 AI 后 persisted active=ai', String(saved.active))

  await page.locator('[data-role="dock-collapse"]').click()
  await wait(250)
  expect((await page.locator('[data-role="dock-content"]').isVisible()) === false, '收起后内容区隐藏')
  saved = await dockState()
  expect(saved.collapsed === true, '收起状态写 localStorage')

  await page.locator('[data-role="dock-collapse"]').click()
  await wait(250)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 120000 })
  await waitUntil(async () => (await page.evaluate(() => window.__cad3dGeo?.state?.().loaded)) === true, '刷新后文档加载')
  await wait(500)
  saved = await dockState()
  expect(saved.collapsed === false, '刷新后仍展开（收起状态已恢复为展开）')
  expect((await tabButton('ai').getAttribute('aria-selected')) === 'true', '刷新后恢复上次激活的 AI 标签')
  const restoredHeight = await dock().evaluate((element) => Number.parseFloat(getComputedStyle(element).height))
  // ca713410 起命令与 AI 共用同一高度（拖动后一起写回）；P265 延续该契约。
  expect(
    Math.abs(restoredHeight - commandHeight) <= 6,
    'AI 标签与命令标签共用同一持久化高度',
    `${restoredHeight} vs ${commandHeight}`,
  )
  const restoredAiWidth = await page.locator('.bio-ai-ctx').evaluate((element) => Number.parseFloat(getComputedStyle(element).width))
  expect(Math.abs(restoredAiWidth - savedAiWidth) <= 6, 'AI 上下文栏宽度刷新后恢复', `${restoredAiWidth} vs ${savedAiWidth}`)

  /* ───────── ⑤ AI 自动应用（P273）：无提案/确认卡，摘要进对话与命令历史 ───────── */
  await page.keyboard.press('Control+1')
  await wait(200)
  await askAi('创建一个点')
  await waitUntil(async () => (await pointCount()) === 1, 'AI 自动应用创建点')
  expect((await pointCount()) === 1, 'AI 写操作自动落文档（无需点应用）')
  expect(
    (await page.locator('[data-role="proposal"]').count()) === 0 &&
      (await page.locator('[data-act="apply"], [data-act="cancel"]').count()) === 0,
    'AI 标签没有提案卡/应用/取消按钮',
  )
  expect((await page.locator('.bio-ai-tool').count()) === 0, 'AI 不渲染逐个工具卡')
  const aiSummary = (await page.locator('.bio-ai-msg.is-summary .bio-ai-bubble').last().innerText()).trim()
  expect(aiSummary === '已创建：点 1；可用 undo 撤销。', '轮末只显示按对象类型统计的数量', aiSummary)
  expect((await page.locator('[data-role="ai-legal-note"]').count()) === 1, 'AI 标签保留合规提示')
  await page.keyboard.press('Control+1')
  await wait(250)
  expect((await historyText()).includes('AI 已完成'), 'AI 结果摘要写进命令历史', (await historyText()).split('\n').slice(-1).join(''))
  expect((await historyText()).includes('撤销'), 'AI 摘要提示可撤销')

  /* ───────── ⑥ AI 写与命令 undo 共用文档 store：每条写一条 undo ───────── */
  await page.keyboard.press('Control+2')
  await wait(150)
  const depthBeforeSecond = await page.evaluate(() => window.__cad3dGeo.state().history.depth)
  await askAi('再创建一个点')
  await waitUntil(async () => (await pointCount()) === 2, '第二次 AI 写自动应用')
  const depthAfterSecond = await page.evaluate(() => window.__cad3dGeo.state().history.depth)
  expect(depthAfterSecond === depthBeforeSecond + 1, 'AI 写恰好产生一条 undo（写入前后深度 +1）')
  expect(
    (await page.locator('.bio-ai-msg.is-summary .bio-ai-bubble').last().innerText()).includes('已创建：点 1'),
    '第二轮摘要数量正确',
  )
  await page.keyboard.press('Control+1')
  await wait(200)
  await commandInput().click()
  await commandInput().fill('u')
  await commandInput().press('Enter')
  await waitUntil(async () => (await pointCount()) === 1, '命令 undo 回退 AI 的写')
  expect((await pointCount()) === 1, '命令 undo 与 AI 写共用同一条文档 store 历史')
  await page.keyboard.press('Control+2')
  await wait(150)
  await askAi('再创建一个点')
  await waitUntil(async () => (await pointCount()) === 2, 'undo 后 AI 仍可继续写')
  expect((await pointCount()) === 2, '命令 undo 后 AI 再次写不串状态')
  expect(
    (await page.locator('.bio-ai-msg.is-summary .bio-ai-bubble').count()) >= 3,
    '每次写轮都留下一条摘要（不贴工具流水）',
  )

  /* ───────── ⑦ AI 未读徽标 + 两标签状态互不丢失 ───────── */
  await openAi()
  const aiInput = page.locator('.bio-ai-input')
  await aiInput.fill('保留文本')
  await page.keyboard.press('Control+1')
  await wait(150)
  await page.keyboard.press('Control+2')
  await wait(150)
  expect((await aiInput.inputValue()) === '保留文本', '切走再回来 AI 输入内容不丢失')
  await aiInput.fill('你好')
  await aiInput.press('Enter')
  await wait(120)
  expect((await badge('ai').innerText()) === '运行中', 'AI 回复中有运行中徽标')
  await page.keyboard.press('Control+2')
  await wait(900)
  expect((await badge('ai').innerText()) === '未读', '切走后 AI 结果标记未读', await badge('ai').innerText())
  await page.keyboard.press('Control+1')
  await wait(250)
  expect((await badge('ai').innerText()) === '', '切回 AI 后未读清除', await badge('ai').innerText())

  /* ───────── ⑧ 键盘：Ctrl+1/2、Ctrl+~、视口输入自动切命令 ───────── */
  await page.keyboard.press('Control+2')
  await wait(150)
  expect((await tabButton('command').getAttribute('aria-selected')) === 'true', 'Ctrl+2 切到命令')
  await page.keyboard.press('Control+1')
  await wait(150)
  expect((await tabButton('ai').getAttribute('aria-selected')) === 'true', 'Ctrl+1 切到 AI')
  await page.evaluate(() => document.querySelector('[data-role="dock-collapse"]').click())
  await wait(150)
  await page.keyboard.press('Control+3')
  await wait(150)
  expect((await tabButton('ai').getAttribute('aria-selected')) === 'true', 'Ctrl+3 无对应标签时不切走')
  await page.keyboard.press('Control+`')
  await wait(150)
  expect((await page.locator('[data-role="dock-content"]').isVisible()) === true, 'Ctrl+~ 展开并聚焦 dock')
  await page.locator('canvas.bio-cad3d-canvas').click({ position: { x: 10, y: 10 } })
  await page.keyboard.press('Control+1')
  await wait(100)
  await page.keyboard.type('l')
  await wait(200)
  expect((await tabButton('command').getAttribute('aria-selected')) === 'true', '视口输入普通字符切到命令')
  expect((await commandInput().inputValue()).includes('l'), '普通字符被写进命令输入框')
  await commandInput().fill('')
  await openAi()
  await aiInput.click()
  await page.keyboard.type('x')
  await wait(150)
  expect((await tabButton('ai').getAttribute('aria-selected')) === 'true', 'AI 输入框里的普通字符不切命令')
  expect((await aiInput.inputValue()).includes('x'), 'AI 输入框收到普通字符')
  await aiInput.fill('')

  /* ───────── ⑨ 截图 + 控制台 / 原生弹窗 ───────── */
  await page.keyboard.press('Control+1')
  await wait(200)
  await commandInput().click()
  await page.keyboard.type('cp')
  await wait(150)
  await shot('p235-01-dock-command.png')
  await commandInput().fill('')
  await page.keyboard.type('?')
  await commandInput().press('Enter')
  await wait(250)
  await shot('p235-02-command-history.png')
  await page.keyboard.press('Control+2')
  await wait(200)
  await shot('p235-03-ai-tab.png')
  await aiInput.fill('创建一个点')
  await aiInput.press('Enter')
  await page.waitForSelector('.bio-ai-msg.is-summary', { timeout: 15000 })
  await wait(250)
  await shot('p235-04-ai-summary.png')
  await wait(300)
  await page.keyboard.press('Control+1')
  await wait(150)
  await page.keyboard.press('Control+`')
  await wait(150)
  await page.locator('[data-role="command-history-toggle"]').click()
  await wait(150)
  await shot('p235-05-history-collapsed.png')
  await page.locator('[data-role="command-history-toggle"]').click()
  await wait(150)
  await page.locator('[data-role="dock-collapse"]').click()
  await wait(200)
  await shot('p235-06-dock-collapsed.png')
  await page.locator('[data-role="dock-collapse"]').click()
  await wait(200)
  await shot('p235-07-dock-expanded.png')
  note('截图 p235-01…07')

  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))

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
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p235-fatal.png') })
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
  note('# P235 验收日志（底部双标签 dock：命令 / AI）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme，假模型）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
