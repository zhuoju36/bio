/**
 * P265 真机验收：AI 输入框只留输入框，`/` 斜杠命令取代右侧按钮。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p265-acceptance.mjs
 *
 * 自起演示服务（端口 5299，隔离 /tmp/p265-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 输入条只有输入框：发送/停止/计划模式/队列模式/状态/上下文 chip/`/` 提示
 *     全部消失，form 里除斜杠下拉外没有别的控件；
 *  ② Enter 发送；running 时 Enter 仍按 composeMode 入队（本脚本走 steer）；
 *  ③ 首字符 `/` 打开 role=listbox 下拉，继续输入过滤，↑↓ 移动 aria-selected，
 *     Enter 执行、Esc 只关下拉；
 *  ④ `/plan` 切换计划模式并在对话里显示状态；`/steer` 切换入队模式；
 *     `/stop` 停止当前 turn；`/clear` 清空会话与模型上下文；`/help` 列出命令；
 *  ⑤ 输入框 height/font/padding/border 与命令输入框（.bio-cmd-dock-input）
 *     一致；AI 输入行与命令输入行同高，AI/命令标签内容区同高；
 *  ⑥ 无障碍：aria-label/combobox、listbox/option、aria-expanded/activedescendant；
 *  ⑦ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p265-01…04。
 *
 * 断言 ≥25。日志写 p265-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P265_PORT ?? 5299)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p265-arch-data'
const WORKSPACE_DIR = '/tmp/p265-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p265-verify-log.txt')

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
 * 假模型（NDJSON 流）：普通轮直接回显；包含「慢」的轮先挂起，
 * 用来验证 running 时 Enter 仍按队列语义提交、以及 `/stop` 能中止。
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
    state.requests.push(payload)
    const messages = Array.isArray(payload.messages) ? payload.messages : []
    const lastUser = [...messages].reverse().find((message) => message.role === 'user')
    const userText = typeof lastUser?.content === 'string' ? lastUser.content : ''
    if (userText.includes('慢')) {
      state.slowStarted = true
      await new Promise((release) => {
        state.releaseSlow = release
      })
    }
    const text = `收到：${userText}`
    const lines = [
      JSON.stringify({ type: 'delta', text }),
      JSON.stringify({
        type: 'done',
        message: { role: 'assistant', content: text },
        finishReason: 'stop',
      }),
    ]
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
const modelState = { calls: 0, requests: [], slowStarted: false, releaseSlow: null }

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
  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const chatText = () => page.locator('.bio-ai-chat').innerText()
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const openAi = async () => {
    await tabButton('ai').click()
    await wait(250)
  }
  const openCommand = async () => {
    await tabButton('command').click()
    await wait(250)
  }
  const fillAi = async (text) => {
    const input = aiInput()
    await input.click()
    await input.fill(text)
    await wait(120)
  }
  const pressEnter = async () => {
    await aiInput().press('Enter')
    await wait(250)
  }
  const slashOptionTexts = async () =>
    (await page.locator('.bio-ai-slash-option').allInnerTexts()).map((text) =>
      text.replace(/\s+/g, ''),
    )
  /** 读输入框 + 命令输入行的计算样式（对比 P265 第 5 条）。 */
  const inputMetrics = async (selector) =>
    page.evaluate((query) => {
      const element = document.querySelector(query)
      if (element === null) return null
      const style = getComputedStyle(element)
      const rect = element.getBoundingClientRect()
      return {
        height: rect.height,
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        padding: style.padding,
        borderWidth: style.borderWidth,
        borderStyle: style.borderStyle,
        fontFamily: style.fontFamily,
      }
    }, selector)

  await openAi()
  await wait(300)

  /* ───────── ① 布局：输入条只留输入框 ───────── */
  expect((await page.locator('.bio-ai-assistant.is-dock').count()) === 1, 'AI 面板在 dock 的 AI 标签里')
  expect((await aiInput().count()) === 1, '输入框可见')
  const formLayout = await page.evaluate(() => {
    const form = document.querySelector('.bio-ai-form')
    const children = [...form.children].map((node) => ({
      tag: node.tagName,
      cls: node.className,
      hidden: node.className.split(/\s+/).includes('is-hidden'),
    }))
    return {
      children,
      buttons: form.querySelectorAll('button').length,
      chips: form.querySelectorAll('.bio-ai-chip, .bio-ai-chips').length,
      state: form.querySelectorAll('.bio-ai-state').length,
      slashHint: form.querySelectorAll('.bio-ai-slash').length,
      text: form.textContent ?? '',
    }
  })
  // P311：输入行 = ✦ 前缀 + 输入框 + 右侧模型信息（仍没有任何按钮/chip）。
  const visibleChildren = formLayout.children.filter((child) => child.hidden !== true)
  expect(
    visibleChildren.length === 3 &&
      String(visibleChildren[0]?.cls ?? '').includes('bio-ai-sign') &&
      visibleChildren[1]?.tag === 'INPUT' &&
      String(visibleChildren[2]?.cls ?? '').includes('bio-ai-model'),
    '输入行可见内容：✦ 前缀 + 输入框 + 模型信息',
    JSON.stringify(visibleChildren),
  )
  expect(formLayout.buttons === 0, '没有发送/停止/计划模式/队列模式/状态按钮', String(formLayout.buttons))
  expect(formLayout.chips === 0, '没有上下文 chip / 单位提示', String(formLayout.chips))
  expect(formLayout.state === 0, '没有折叠条状态按钮')
  expect(formLayout.slashHint === 0, '没有斜杠提示文案')
  expect(!formLayout.text.includes('计划模式'), '输入条不残留计划模式按钮文案')
  expect(
    (await aiInput().getAttribute('aria-label')) === '用自然语言操作模型',
    '输入框有 aria-label',
    await aiInput().getAttribute('aria-label'),
  )
  expect(
    (await aiInput().getAttribute('role')) === 'combobox' &&
      (await aiInput().getAttribute('aria-expanded')) === 'false',
    '输入框是 combobox 且下拉初始收起',
  )
  expect((await page.locator('.bio-ai-slash-menu').getAttribute('role')) === 'listbox', '下拉 role=listbox')

  /* ───────── ② `/` 触发 / 过滤 / 键盘选择 ───────── */
  await fillAi('/')
  await waitUntil(async () => (await page.locator('.bio-ai-slash-option').count()) === 6, '下拉打开')
  expect(await page.locator('.bio-ai-slash-menu').isVisible(), '首字符 / 立即打开下拉')
  expect((await aiInput().getAttribute('aria-expanded')) === 'true', '/ 打开时 aria-expanded=true')
  const commands = await page.evaluate(() =>
    [...document.querySelectorAll('.bio-ai-slash-option')].map((option) => option.dataset.command),
  )
  expect(
    JSON.stringify(commands) ===
      JSON.stringify(['/plan', '/steer', '/stop', '/clear', '/compact', '/help']),
    '六条命令（P311 加 /compact）',
    JSON.stringify(commands),
  )
  const optionRoles = await page.evaluate(() =>
    [...document.querySelectorAll('.bio-ai-slash-option')].map((option) => option.getAttribute('role')),
  )
  expect(optionRoles.every((role) => role === 'option'), '每个命令项 role=option')
  expect(
    (await page.locator('.bio-ai-slash-option[aria-selected="true"]').getAttribute('data-command')) ===
      '/plan',
    '默认高亮第一项 /plan',
  )
  expect(
    (await aiInput().getAttribute('aria-activedescendant')) ===
      (await page.locator('.bio-ai-slash-option').first().getAttribute('id')),
    'aria-activedescendant 指向高亮项',
  )
  await page.keyboard.press('ArrowDown')
  await wait(100)
  expect(
    (await page.locator('.bio-ai-slash-option[aria-selected="true"]').getAttribute('data-command')) ===
      '/steer',
    '↓ 把高亮移到 /steer',
  )
  await page.keyboard.press('ArrowUp')
  await wait(100)
  expect(
    (await page.locator('.bio-ai-slash-option[aria-selected="true"]').getAttribute('data-command')) ===
      '/plan',
    '↑ 把高亮移回 /plan',
  )
  await fillAi('/pl')
  await wait(120)
  const filtered = await slashOptionTexts()
  expect(filtered.length === 1 && filtered[0].startsWith('/plan'), '/pl 过滤到唯一 /plan', JSON.stringify(filtered))

  /* ───────── ③ `/plan`：切换 + 显示状态；不发给模型 ───────── */
  const callsBeforeSlash = modelState.calls
  await pressEnter()
  expect((await page.locator('.bio-ai-slash-menu').isVisible()) === false, 'Enter 执行后下拉关闭')
  expect((await aiInput().inputValue()) === '', '执行命令后输入框清空')
  expect((await aiInput().getAttribute('data-plan-mode')) === 'on', '/plan 打开计划模式')
  expect((await chatText()).includes('计划模式已开启'), '对话区显示计划模式状态')
  expect(modelState.calls === callsBeforeSlash, '斜杠命令没有进入模型上下文')
  await fillAi('/')
  await wait(120)
  const planOption = await slashOptionTexts()
  expect(
    planOption.find((text) => text.startsWith('/plan'))?.includes('当前：已开启') === true,
    '再次打开下拉显示计划模式当前状态',
  )
  await fillAi('/plan')
  await pressEnter()
  expect((await aiInput().getAttribute('data-plan-mode')) === 'off', '/plan 再执行一次关闭计划模式')
  expect((await chatText()).includes('计划模式已关闭'), '关闭状态也写进对话')

  /* ───────── ④ /steer、/help、Esc、未知命令 ───────── */
  await fillAi('/steer')
  await pressEnter()
  expect((await aiInput().getAttribute('data-queue-mode')) === 'steer', '/steer 切换入队模式为下一步注入')
  expect((await chatText()).includes('入队模式：下一步注入'), '对话区显示入队模式状态')
  await fillAi('/help')
  await pressEnter()
  const helpText = await chatText()
  expect(
    ['/plan 计划模式', '/steer 入队模式', '/stop 停止', '/clear 清空', '/compact 压缩上下文', '/help 帮助'].every((line) =>
      helpText.includes(line),
    ),
    '/help 列出全部命令',
  )

  await fillAi('/')
  expect(await page.locator('.bio-ai-slash-menu').isVisible(), 'Esc 前下拉已打开')
  await page.keyboard.press('Escape')
  await wait(120)
  expect((await page.locator('.bio-ai-slash-menu').isVisible()) === false, 'Esc 关闭下拉')
  expect((await aiInput().inputValue()) === '/', 'Esc 不清空输入内容')
  expect(!(await chatText()).includes('已停止'), 'Esc 不取消 turn')
  expect(await page.locator('.bio-ai-drawer').isVisible(), 'Esc 不收起会话抽屉')

  const callsBeforeUnknown = modelState.calls
  await fillAi('/nope')
  await pressEnter()
  expect((await chatText()).includes('未知命令'), '未知斜杠命令给出提示')
  expect((await aiInput().inputValue()) === '', '未知命令不会留在输入框误发')
  expect(modelState.calls === callsBeforeUnknown, '未知命令没有发给模型')

  /* ───────── ⑤ Enter 发送 ───────── */
  await fillAi('你好')
  await pressEnter()
  await waitUntil(async () => (await chatText()).includes('收到：你好'), 'Enter 发送后收到回复')
  expect((await aiInput().inputValue()) === '', '发送后输入框清空')
  expect((await chatText()).includes('你好'), '用户气泡可见')
  expect(modelState.calls === callsBeforeUnknown + 1, 'Enter 只发一次模型请求')
  const lastRequest = modelState.requests.at(-1)
  const lastUser = [...(lastRequest?.messages ?? [])].reverse().find((message) => message.role === 'user')
  expect(lastUser?.content === '你好', '模型请求里的 user 文本是自然语言，不是斜杠命令')

  /* ───────── ⑥ 输入框/标签高度与命令输入框一致 ───────── */
  const aiMetrics = await inputMetrics('.bio-ai-input')
  const aiFormHeight = await page.evaluate(
    () => document.querySelector('.bio-ai-form').getBoundingClientRect().height,
  )
  const aiPanelHeight = await page.evaluate(
    () => document.querySelector('.bio-dock-panel[data-dock-tab="ai"]').getBoundingClientRect().height,
  )
  await openCommand()
  const cmdMetrics = await inputMetrics('.bio-cmd-dock-input')
  const cmdRowHeight = await page.evaluate(
    () => document.querySelector('.bio-cmd-dock-input-row').getBoundingClientRect().height,
  )
  const cmdPanelHeight = await page.evaluate(
    () => document.querySelector('.bio-dock-panel[data-dock-tab="command"]').getBoundingClientRect().height,
  )
  await openAi()
  expect(
    aiMetrics !== null && cmdMetrics !== null && aiMetrics.fontSize === cmdMetrics.fontSize,
    '字号与命令输入框一致',
    `${aiMetrics?.fontSize} vs ${cmdMetrics?.fontSize}`,
  )
  expect(aiMetrics?.lineHeight === cmdMetrics?.lineHeight, '行高与命令输入框一致', `${aiMetrics?.lineHeight} vs ${cmdMetrics?.lineHeight}`)
  expect(aiMetrics?.padding === cmdMetrics?.padding, '内边距与命令输入框一致', `${aiMetrics?.padding} vs ${cmdMetrics?.padding}`)
  expect(
    aiMetrics?.borderWidth === cmdMetrics?.borderWidth &&
      aiMetrics?.borderStyle === cmdMetrics?.borderStyle,
    '边框与命令输入框一致',
    `${aiMetrics?.borderWidth}/${aiMetrics?.borderStyle} vs ${cmdMetrics?.borderWidth}/${cmdMetrics?.borderStyle}`,
  )
  expect(aiMetrics?.fontFamily === cmdMetrics?.fontFamily, '字体族与命令输入框一致')
  expect(
    Math.abs((aiMetrics?.height ?? 0) - (cmdMetrics?.height ?? 0)) <= 0.5,
    '输入框高度与命令输入框一致',
    `${aiMetrics?.height} vs ${cmdMetrics?.height}`,
  )
  expect(
    Math.abs(aiFormHeight - cmdRowHeight) <= 0.5,
    'AI 输入行与命令输入行同高',
    `${aiFormHeight} vs ${cmdRowHeight}`,
  )
  expect(
    Math.abs(aiPanelHeight - cmdPanelHeight) <= 0.5,
    'AI 标签与命令标签内容区同高',
    `${aiPanelHeight} vs ${cmdPanelHeight}`,
  )

  /* ───────── ⑦ running：Enter 仍入队（steer）+ /stop ───────── */
  await fillAi('慢一点')
  await pressEnter()
  await waitUntil(() => modelState.slowStarted, '慢请求已开始', 15000)
  expect((await aiInput().getAttribute('aria-busy')) === 'true', 'running 时 aria-busy=true')
  await fillAi('排队补充')
  await pressEnter()
  await waitUntil(async () => (await page.locator('.bio-ai-queue-summary').innerText()).includes('排队 1 条'), 'running 中 Enter 入队')
  const queueSummary = await page.locator('.bio-ai-queue-summary').innerText()
  expect(queueSummary.includes('1 条下步注入'), 'Enter 入队遵循 /steer 的下一步注入语义', queueSummary)
  expect(!(await page.locator('.bio-ai-send-btn').count()), 'running 时也没有停止按钮')

  await fillAi('/stop')
  await pressEnter()
  await waitUntil(async () => (await chatText()).includes('已停止'), '停止当前 turn', 15000)
  expect((await chatText()).includes('已停止'), '/stop 中止当前 turn')
  modelState.releaseSlow?.()
  await wait(400)
  await waitUntil(async () => (await aiInput().getAttribute('aria-busy')) === 'false', '停止后输入框空闲', 15000)

  /* ───────── ⑧ /clear 清空会话与模型上下文 ───────── */
  await fillAi('/clear')
  await pressEnter()
  await waitUntil(async () => (await page.locator('.bio-ai-chat').innerText()) === '', '/clear 清空对话')
  expect((await page.locator('.bio-ai-chat').innerText()) === '', '/clear 后对话区为空')
  expect((await page.locator('.bio-ai-queue-item').count()) === 0, '/clear 同时清空队列')
  expect((await page.locator('.bio-ai-status').innerText()) === '已清空会话', '/clear 状态行显示已清空')

  await fillAi('清空后新消息')
  await pressEnter()
  await waitUntil(async () => (await chatText()).includes('收到：清空后新消息'), '清空后仍可发送')
  const clearedRequest = modelState.requests.at(-1)
  const clearedConversation = (clearedRequest?.messages ?? [])
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => message.content)
    // P273 起每轮会注入一条动态上下文 user 消息；它不是用户输入，
    // /clear 的语义只约束真实对话。
    .filter((content) => !String(content).startsWith('【动态上下文】'))
  expect(
    JSON.stringify(clearedConversation) === JSON.stringify(['清空后新消息']),
    '/clear 后模型上下文只含新消息',
    JSON.stringify(clearedConversation),
  )

  await shot('p265-01-ai-input-only.png')
  await fillAi('/')
  await wait(150)
  await shot('p265-02-slash-menu.png')
  await page.keyboard.press('Escape')
  await openCommand()
  await shot('p265-03-command-input.png')
  await openAi()
  await shot('p265-04-ai-after-clear.png')
  note('截图 p265-01…04')

  /* ───────── ⑨ 错误面 ───────── */
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409|ERR_ABORTED)/i.test(text) &&
      !/status of (503|409)/i.test(text),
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
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p265-fatal.png') })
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
  note('# P265 验收日志（AI 输入框只留输入框 + 斜杠命令）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme，假模型）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
