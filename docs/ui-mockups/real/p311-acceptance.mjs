/**
 * P311 真机验收：AI 输入区 5 项优化。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p311-acceptance.mjs
 *
 * 自起演示服务（端口 5397，隔离 /tmp/p311-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 无 drawer head：不再有「会话」标题行 /「● 写操作自动应用…」/ 状态 / 模型 /
 *     「清空」「收起」按钮；输入框下方仍是斜杠命令 + 合规说明，右端是上下文占用；
 *  ② 模型信息（DeepSeek · fake-model）在输入框同一行右侧；输入框前有与命令
 *     输入框 `>` 同款的 ✦ 前缀；AI 输入行与命令输入行等高（37px / 28px 输入框）；
 *  ③ 法律说明改为：「/显示斜杠命令，AI输出可能错误，需人工复核；对话会发送给模型提供方」；
 *  ④ 输入框下方右端显示 `12.3k / 24k · 51%`；发送后百分比上升；不可用显示 `—`；
 *  ⑤ `/compact` 在斜杠菜单可见；无历史 / 运行中给明确提示；超过 24k 预算后
 *     保留最近 2 轮、压缩最旧一轮，输出 before/after 字符与估算 tokens，
 *     压缩后百分比下降、不调用模型；
 *  ⑥ 压缩会同步会话快照：刷新后对话区只恢复保留的轮次（最旧一轮不再回来）；
 *  ⑦ `/clear` 后占用回落，`/compact` 回到「没有可压缩的历史」；
 *  ⑧ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p311-01…03。
 *
 * 断言 ≥25。日志写 p311-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P311_PORT ?? 5397)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p311-arch-data'
const WORKSPACE_DIR = '/tmp/p311-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p311-verify-log.txt')
const LEGAL_TEXT = '/显示斜杠命令，AI输出可能错误，需人工复核；对话会发送给模型提供方'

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
const near = (value, expected, tolerance = 0.5) =>
  typeof value === 'number' && Math.abs(value - expected) <= tolerance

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
 * 假模型（NDJSON 流）：普通轮回显；包含「慢」的轮先挂起，用来验证
 * 运行中 `/compact` 会被拒绝。不伪造 token 统计：上下文占用由客户端
 * 按字符数估算（见 context-budget.js）。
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
    const systemText = String(
      (Array.isArray(payload.messages) ? payload.messages : []).find(
        (message) => message?.role === 'system',
      )?.content ?? '',
    )
    // P273 起 `/compact` 会额外发一次「上下文压缩助手」语义摘要请求：
    // 它不属于普通对话 turn，单独计数，别混进 state.calls。
    if (systemText.includes('上下文压缩助手')) {
      state.compactCalls += 1
      await route.fulfill({
        status: 200,
        contentType: 'application/x-ndjson',
        body: `${JSON.stringify({ type: 'done', message: { role: 'assistant', content: '压缩摘要：保留 H400x200。' }, finishReason: 'stop' })}\n`,
      })
      return
    }
    state.calls += 1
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
const modelState = { calls: 0, compactCalls: 0, requests: [], slowStarted: false, releaseSlow: null }

/** 按 P273 的 24k 字符预算读百分比；读不到返回 null。 */
const meterTextOf = async () =>
  (await page.locator('[data-role="ai-context-meter"]').innerText()).trim()
const percentOf = (text) => {
  const match = /(\d+)%/.exec(text ?? '')
  return match === null ? null : Number(match[1])
}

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
    await aiInput().click()
    await aiInput().fill(text)
    await wait(120)
  }
  const pressEnter = async () => {
    await aiInput().press('Enter')
    await wait(250)
  }
  const sendAi = async (text) => {
    await fillAi(text)
    await pressEnter()
  }

  await openAi()
  await wait(400)

  /* ───────── ① 无 drawer head / ✦ 前缀 / 模型右置 / 说明 / 百分比 ───────── */
  expect((await page.locator('.bio-ai-drawer-head').count()) === 0, '无 drawer head（整行移除）')
  expect((await page.locator('.bio-ai-legend').count()) === 0, '无「● 写操作自动应用…」说明行')
  expect((await page.locator('.bio-ai-head-btn').count()) === 0, '无「清空」「收起」按钮')
  expect(!(await chatText().catch(() => '')).includes('会话'), '对话区不含旧的「会话」标题')
  expect((await page.locator('.bio-ai-form button').count()) === 0, '输入行没有发送/停止/模式按钮')

  const layout = await page.evaluate(() => {
    const form = document.querySelector('.bio-ai-form')
    const input = form?.querySelector('.bio-ai-input') ?? null
    const sign = form?.querySelector('.bio-ai-sign') ?? null
    const model = form?.querySelector('.bio-ai-model') ?? null
    const box = (element) => {
      if (element === null) return null
      const rect = element.getBoundingClientRect()
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, height: rect.height }
    }
    return {
      signText: sign?.textContent ?? '',
      modelText: model?.textContent ?? '',
      sign: box(sign),
      input: box(input),
      model: box(model),
      inputInForm: input !== null,
      modelInForm: model !== null,
    }
  })
  expect(layout.signText === '✦', '输入框前有 AI 四角星 ✦ 前缀', layout.signText)
  expect(
    layout.sign !== null && layout.input !== null && layout.sign.left < layout.input.left,
    '✦ 前缀在输入框左侧（与命令输入框 `>` 同款）',
  )
  expect(layout.modelText === 'DeepSeek · fake-model', '模型信息 = DeepSeek · fake-model', layout.modelText)
  expect(
    layout.model !== null && layout.input !== null && layout.model.left > layout.input.left,
    '模型信息在同一行右侧（x 大于输入框）',
  )
  expect(
    layout.model !== null && layout.input !== null &&
      Math.abs(layout.model.top - layout.input.top) < 24,
    '模型信息与输入框同一行（top 接近）',
    `${layout.model?.top} vs ${layout.input?.top}`,
  )
  expect(layout.inputInForm && layout.modelInForm, '模型与输入框同在 .bio-ai-form 里')

  const legalText = (await page.locator('[data-role="ai-legal-note"]').innerText()).trim()
  expect(legalText === LEGAL_TEXT, '法律说明改为一句话（/ 前缀）', legalText)
  expect(legalText.startsWith('/显示斜杠命令'), '法律说明以 /显示斜杠命令 开头')

  const foot = await page.evaluate(() => {
    const row = document.querySelector('.bio-ai-input-foot')
    const legal = document.querySelector('[data-role="ai-legal-note"]')
    const meter = document.querySelector('[data-role="ai-context-meter"]')
    const box = (element) => {
      if (element === null) return null
      const rect = element.getBoundingClientRect()
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
    }
    return { row: box(row), legal: box(legal), meter: box(meter) }
  })
  expect(foot.meter !== null, '输入框下方有上下文占用')
  expect(foot.meter !== null && foot.legal !== null && foot.meter.left > foot.legal.left, '占用在脚注右端（legal 左 / meter 右）')
  expect(
    foot.meter !== null && foot.row !== null && Math.abs(foot.row.right - foot.meter.right) < 40,
    '占用贴近输入行右端',
  )
  const meterText = await meterTextOf()
  expect(/^[\d.]+k? \/ 24k · \d+%$/.test(meterText), '占用格式 `12.3k / 24k · 51%`', meterText)
  const meterBefore = percentOf(meterText)
  expect(meterBefore !== null && meterBefore >= 0 && meterBefore <= 100, '初始占用百分比在 0–100% 内', String(meterBefore))
  const meterSignalBefore = await page.evaluate(() => {
    const meter = document.querySelector('[data-role="ai-context-meter"]')
    return {
      className: meter?.className ?? '',
      color: meter === null ? '' : getComputedStyle(meter).color,
    }
  })
  expect(!meterSignalBefore.className.includes('is-danger'), '未超阈值时不用错误色', meterSignalBefore.className)
  const inputBox = await aiInput().boundingBox()
  const meterBox = await page.locator('[data-role="ai-context-meter"]').boundingBox()
  expect(
    inputBox !== null && meterBox !== null && meterBox.y >= inputBox.y + inputBox.height - 2,
    '占用在输入框下方',
    `${meterBox?.y} vs ${inputBox?.y}+${inputBox?.height}`,
  )

  /* ───────── ② AI / 命令输入行等高 ───────── */
  const aiRow = await page.evaluate(() => {
    const form = document.querySelector('.bio-ai-form')
    const input = document.querySelector('.bio-ai-input')
    return {
      formHeight: form?.getBoundingClientRect().height ?? null,
      inputHeight: input?.getBoundingClientRect().height ?? null,
    }
  })
  await openCommand()
  const cmdRow = await page.evaluate(() => {
    const row = document.querySelector('.bio-cmd-dock-input-row')
    const input = document.querySelector('.bio-cmd-dock-input')
    return {
      rowHeight: row?.getBoundingClientRect().height ?? null,
      inputHeight: input?.getBoundingClientRect().height ?? null,
    }
  })
  await openAi()
  expect(
    aiRow.formHeight !== null && cmdRow.rowHeight !== null && near(aiRow.formHeight, cmdRow.rowHeight),
    'AI 输入行与命令输入行等高',
    `${aiRow.formHeight} vs ${cmdRow.rowHeight}`,
  )
  expect(near(aiRow.inputHeight, 28) && near(cmdRow.inputHeight, 28), '两个输入框可见高度都是 28px', `${aiRow.inputHeight} / ${cmdRow.inputHeight}`)

  /* ───────── ③ /compact 在菜单里可见；无历史给明确提示 ───────── */
  const slashNames = async () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.bio-ai-slash-option')].map((option) => option.dataset.command),
    )
  await fillAi('/')
  await waitUntil(async () => (await page.locator('.bio-ai-slash-option').count()) === 6, '下拉打开（6 条命令）')
  expect((await slashNames()).includes('/compact'), '/compact 在斜杠菜单可见', (await slashNames()).join(','))
  expect((await page.locator('.bio-ai-slash-option[data-command="/compact"]').count()) === 1, '/compact 选项可定位')
  const callsBeforeEmptyCompact = modelState.calls
  await sendAi('/compact')
  await waitUntil(async () => (await chatText()).includes('当前没有可压缩的对话历史'), '无历史 /compact 提示')
  expect((await chatText()).includes('0 轮'), '/compact 无历史时说明 0 轮')
  expect(modelState.calls === callsBeforeEmptyCompact, '/compact 不调用模型（本地命令）')
  await shot('p311-01-input-row.png')

  /* ───────── ④ 发送后百分比刷新（字符估算，不是 tokenizer） ───────── */
  await sendAi('请记住这个标记：百分之三')
  await waitUntil(async () => (await chatText()).includes('收到：请记住这个标记：百分之三'), 'AI 轮完成')
  const meterAfterOne = await meterTextOf()
  expect(
    percentOf(meterAfterOne) === null || meterBefore === null || percentOf(meterAfterOne) >= meterBefore,
    '发送后占用百分比不下降（刷新自真实字符数）',
    `${meterText} → ${meterAfterOne}`,
  )

  /* ───────── ⑤ 超过 24k 预算后 /compact 前后与失败 ───────── */
  const longMessages = ['甲', '乙', '丙']
  for (const prefix of longMessages) {
    await sendAi(`${prefix}${'上下文预算'.repeat(1800)}`)
    await waitUntil(async () => (await chatText()).includes(`收到：${prefix}`), `${prefix} 轮完成`, 90000)
  }
  const meterBeforeCompact = await meterTextOf()
  expect(
    (percentOf(meterBeforeCompact) ?? 0) >= 100,
    '压缩前占用达到/超过 100%（超过 24k 预算）',
    meterBeforeCompact,
  )
  const meterSignalOver = await page.evaluate(() => {
    const meter = document.querySelector('[data-role="ai-context-meter"]')
    return {
      className: meter?.className ?? '',
      color: meter === null ? '' : getComputedStyle(meter).color,
    }
  })
  expect(meterSignalOver.className.includes('is-danger'), '超阈值时占用变色（is-danger）', meterSignalOver.className)
  expect(
    meterSignalOver.color !== meterSignalBefore.color,
    '超阈值时文字颜色真的变化（不是只有 class）',
    `${meterSignalBefore.color} → ${meterSignalOver.color}`,
  )
  const callsBeforeCompact = modelState.calls
  const compactCallsBefore = modelState.compactCalls
  await sendAi('/compact')
  await waitUntil(async () => (await chatText()).includes('已压缩上下文'), '/compact 完成并输出结果', 30000)
  const chatAfterCompact = await chatText()
  expect(chatAfterCompact.includes('保留最近 2 轮'), '/compact 输出保留轮次（2 轮）')
  expect(/压缩 \d+ 轮/.test(chatAfterCompact), '/compact 输出压缩条数（轮数）', /压缩 \d+ 轮/.exec(chatAfterCompact)?.[0] ?? '')
  expect(/估算 \d+ → \d+ tokens/.test(chatAfterCompact), '/compact 输出估算 tokens 的前后值')
  expect(chatAfterCompact.includes('会话快照已同步'), '/compact 说明会话快照同步')
  const meterAfterCompact = await meterTextOf()
  expect(
    (percentOf(meterAfterCompact) ?? 1000) < (percentOf(meterBeforeCompact) ?? 0),
    '/compact 后占用百分比下降',
    `${meterBeforeCompact} → ${meterAfterCompact}`,
  )
  expect(modelState.calls === callsBeforeCompact, '/compact 不发起普通对话 turn、不写文档')
  expect(
    modelState.compactCalls === compactCallsBefore + 1,
    '/compact 只发一次语义摘要请求（不重复压缩）',
    `${compactCallsBefore} → ${modelState.compactCalls}`,
  )
  await shot('p311-02-context-compacted.png')

  /* ───────── ⑥ 压缩同步会话快照：刷新后只恢复保留轮次 ───────── */
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo?.state?.().loaded)) === true,
    '刷新后几何文档加载',
  )
  await wait(600)
  await openAi()
  await waitUntil(async () => (await chatText()).includes('收到：乙'), '刷新后恢复保留轮次', 30000)
  const restoredChat = await chatText()
  expect(restoredChat.includes('收到：乙'), '刷新后恢复第 2 轮（乙）')
  expect(restoredChat.includes('收到：丙'), '刷新后恢复第 3 轮（丙）')
  expect(!restoredChat.includes('收到：甲'), '被压缩的最旧一轮（甲）不再恢复')
  expect((await page.locator('.bio-ai-drawer-head').count()) === 0, '刷新后仍无 drawer head')

  /* ───────── ⑦ 运行中 /compact 给明确提示 ───────── */
  const callsBeforeSlow = modelState.calls
  await fillAi('慢：开始长回答')
  await pressEnter()
  await waitUntil(async () => modelState.slowStarted === true, '慢轮挂起（running）', 30000)
  await sendAi('/compact')
  await waitUntil(async () => (await chatText()).includes('运行中不能压缩上下文'), '运行中 /compact 拒绝提示')
  expect((await chatText()).includes('先输入 /stop'), '运行中提示下一步（/stop）')
  expect(modelState.calls === callsBeforeSlow + 1, '运行中 /compact 没有额外模型请求', String(modelState.calls))
  const release = modelState.releaseSlow
  if (typeof release === 'function') release()
  await waitUntil(async () => (await chatText()).includes('收到：慢：开始长回答'), '慢轮完成', 30000)

  /* ───────── ⑧ /clear：状态与占用回落，再 /compact 回到无历史 ───────── */
  await sendAi('/clear')
  await waitUntil(async () => (await statusText()).includes('已清空会话'), '/clear 状态行')
  expect((await statusText()).includes('已清空会话'), '/clear 后状态行显示已清空会话')
  expect((await chatText()).trim() === '', '/clear 后对话区清空')
  const meterAfterClear = await meterTextOf()
  expect(
    (percentOf(meterAfterClear) ?? 100) < 100,
    '/clear 后占用回落到 100% 以下',
    meterAfterClear,
  )
  await sendAi('/compact')
  await waitUntil(async () => (await chatText()).includes('当前没有可压缩的对话历史'), '/clear 后 /compact 无历史提示')
  expect((await chatText()).includes('当前没有可压缩的对话历史'), '/clear 后 /compact 明确提示没有历史')
  await shot('p311-03-after-clear.png')

  /* ───────── ⑨ 页面健康 ───────── */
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
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p311-fatal.png') })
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
  note('# P311 验收日志（AI 输入区：无 head / ✦ 前缀 / 模型右置 / 法律说明 / 上下文占用 / compact）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme，假模型）`)
  note('- 占用口径：字符（Unicode code point）估算，system + 保存中的历史 / 24k；token 按 4 字符 ≈ 1 token 粗估，不是 tokenizer')
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
