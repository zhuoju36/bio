/**
 * P285 真机验收：AI 助手 / 命令底栏 / 三维 CAD 对话框统一 11.5px，输入框 28px。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p285-acceptance.mjs
 *
 * 自起演示服务（端口 5398，隔离 /tmp/p285-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① AI 面板 P311 起无 drawer head；以输入行 ✦ 前缀与右侧模型信息
 *     计算字号 11.5px（基准）；
 *  ② AI 输入框字号 11.5px、可见高度 28px（box-sizing:border-box），
 *     与命令输入框逐项一致；
 *  ③ AI 正文（用户/助手气泡）、合规提示、斜杠菜单选项字号 11.5px；
 *     合规提示 11.5px/1.5；
 *  ④ 命令底栏历史/说明/输入/侧栏字号 11.5px；输入框 28px；说明行 11.5/1.5；
 *  ⑤ AI 输入行与命令输入行同高、AI/命令标签内容区同高，来回切标签 dock
 *     高度不跳变；
 *  ⑥ 三维 CAD「创建圆」对话框：窗口标题/说明、表单说明行/字段标签/输入框/
 *     底部按钮字号 11.5px，输入框高度 28px；
 *  ⑦ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p285-01…03。
 *
 * 断言 ≥30。日志写 p285-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { clickCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P285_PORT ?? 5398)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p285-arch-data'
const WORKSPACE_DIR = '/tmp/p285-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p285-verify-log.txt')
const EXPECTED_FONT = 11.5
const EXPECTED_INPUT_HEIGHT = 28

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

async function postJson(path, body) {
  return requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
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

/** 假模型：任何 user 轮都回一段纯文本，用来造出助手气泡（不写文档）。 */
function installFakeModel(page) {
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
    await route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: `${[
        JSON.stringify({ type: 'delta', text: '收到，字号检查。' }),
        JSON.stringify({
          type: 'done',
          message: { role: 'assistant', content: '收到，字号检查。' },
          finishReason: 'stop',
        }),
      ].join('\n')}\n`,
    })
  })
}

let browser = null
let page = null
let server = null
let fatal = null
const nativeDialogs = []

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
  installFakeModel(page)

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await page.waitForSelector('.bio-ai-assistant.is-dock', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().loaded)) === true,
    '几何文档加载',
  )
  await wait(600)

  const tabButton = (key) => page.locator(`[data-role="dock-tab"][data-dock-tab="${key}"]`)
  const aiInput = () => page.locator('.bio-ai-input')
  const openAi = async () => {
    await tabButton('ai').click()
    await wait(250)
  }
  const openCommand = async () => {
    await tabButton('command').click()
    await wait(250)
  }
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }

  /** 读一个元素的计算字号/行高/可见高度（P285 断言统一用这组值）。 */
  const metrics = async (selector) =>
    page.evaluate((query) => {
      const element = document.querySelector(query)
      if (element === null) return null
      const style = getComputedStyle(element)
      const rect = element.getBoundingClientRect()
      return {
        text: (element.textContent ?? '').trim().slice(0, 40),
        fontSize: Number.parseFloat(style.fontSize),
        lineHeight: Number.parseFloat(style.lineHeight),
        height: Math.round(rect.height * 100) / 100,
        backgroundColor: style.backgroundColor,
      }
    }, selector)

  const expectFont = async (selector, label) => {
    const value = await metrics(selector)
    expect(
      value !== null && near(value.fontSize, EXPECTED_FONT),
      label,
      value === null ? '元素不存在' : `${value.fontSize}px`,
    )
    return value
  }

  /* ───────── ① AI 标签：字号基准 11.5px（P311 起 head 移除） ───────── */
  expect(
    (await page.locator('.bio-ai-drawer-head').count()) === 0,
    'P311：drawer head 已移除（不再是字号基准）',
  )
  const sign = await metrics('.bio-ai-sign')
  expect(sign !== null && sign.text === '✦', 'AI 输入行 ✦ 前缀可见', sign?.text ?? '元素不存在')
  expectFont('.bio-ai-sign', 'AI 输入行 ✦ 前缀字号 11.5px')
  expectFont('.bio-ai-model', 'AI 模型信息（输入行右侧）字号 11.5px')
  const aiInputMetrics = await metrics('.bio-ai-input')
  expect(
    aiInputMetrics !== null && near(aiInputMetrics.fontSize, EXPECTED_FONT),
    'AI 输入框字号 11.5px',
    String(aiInputMetrics?.fontSize),
  )
  expect(
    aiInputMetrics !== null && near(aiInputMetrics.height, EXPECTED_INPUT_HEIGHT),
    'AI 输入框可见高度 28px',
    String(aiInputMetrics?.height),
  )
  const aiInputBox = await page.locator('.bio-ai-input').boundingBox()
  expect(
    aiInputBox !== null && near(aiInputBox.height, EXPECTED_INPUT_HEIGHT),
    'AI 输入框 boundingBox 高度 28px',
    String(aiInputBox?.height),
  )

  /* 合规提示：11.5px / 1.5，与命令说明行同一套 */
  const legal = await metrics('[data-role="ai-legal-note"]')
  expect(
    legal !== null && near(legal.fontSize, EXPECTED_FONT),
    'AI 合规提示字号 11.5px',
    String(legal?.fontSize),
  )
  expect(
    legal !== null && near(legal.lineHeight, EXPECTED_FONT * 1.5, 0.6),
    'AI 合规提示行高 1.5（17.25px）',
    String(legal?.lineHeight),
  )

  /* 斜杠菜单选项：正文同样 11.5px */
  await aiInput().click()
  await aiInput().fill('/')
  await page.waitForSelector('.bio-ai-slash-option', { timeout: 10000 })
  await expectFont('.bio-ai-slash-option', '斜杠菜单选项字号 11.5px')
  await aiInput().press('Escape')
  await wait(150)
  await aiInput().fill('')
  await shot('p285-01-ai-panel.png')

  /* 发一轮，造出正文气泡（假模型回纯文本） */
  const bubblesBefore = await page.locator('.bio-ai-bubble').count()
  await aiInput().click()
  await aiInput().fill('你好')
  await aiInput().press('Enter')
  await waitUntil(
    async () => (await page.locator('.bio-ai-bubble').count()) >= bubblesBefore + 2,
    'AI 轮结束（用户 + 助手气泡）',
    30000,
  )
  await wait(200)
  const bubbleCount = await page.locator('.bio-ai-bubble').count()
  expect(bubbleCount >= 2, '对话里同时有用户气泡与助手正文', String(bubbleCount))
  await expectFont('.bio-ai-bubble', 'AI 会话正文气泡字号 11.5px')
  const lastBubble = await page.locator('.bio-ai-bubble').last().innerText()
  expect(lastBubble.includes('收到'), '助手正文已渲染', lastBubble.slice(0, 40))

  const dockHeight = () =>
    page.evaluate(() => document.querySelector('[data-role="bottom-dock"]')?.getBoundingClientRect().height ?? null)
  const panelHeight = (key) =>
    page.evaluate(
      (tabKey) =>
        document.querySelector(`.bio-dock-panel[data-dock-tab="${tabKey}"]`)?.getBoundingClientRect().height ??
        null,
      key,
    )
  const aiFormHeight = await page.evaluate(
    () => document.querySelector('.bio-ai-form')?.getBoundingClientRect().height ?? null,
  )
  const dockBefore = await dockHeight()
  const aiPanelFirst = await panelHeight('ai')

  /* ───────── ② 命令底栏：同一档字号 / 28px 输入框 ───────── */
  await openCommand()
  const commandInput = await metrics('.bio-cmd-dock-input')
  expect(
    commandInput !== null && near(commandInput.fontSize, EXPECTED_FONT),
    '命令输入框字号 11.5px',
    String(commandInput?.fontSize),
  )
  expect(
    commandInput !== null && near(commandInput.height, EXPECTED_INPUT_HEIGHT),
    '命令输入框可见高度 28px',
    String(commandInput?.height),
  )
  const commandInputBox = await page.locator('.bio-cmd-dock-input').boundingBox()
  expect(
    commandInputBox !== null && near(commandInputBox.height, EXPECTED_INPUT_HEIGHT),
    '命令输入框 boundingBox 高度 28px',
    String(commandInputBox?.height),
  )
  const hint = await metrics('[data-role="command-input-hint"]')
  expect(
    hint !== null && near(hint.fontSize, EXPECTED_FONT),
    '命令说明行字号 11.5px',
    String(hint?.fontSize),
  )
  expect(
    hint !== null && near(hint.lineHeight, EXPECTED_FONT * 1.5, 0.6),
    '命令说明行行高 1.5（17.25px）',
    String(hint?.lineHeight),
  )
  await expectFont('.bio-cmd-dock-history', '命令历史正文字号 11.5px')
  await expectFont('.bio-cmd-dock-side', '命令侧栏字号 11.5px')
  // P289/P302 起命令底栏的默认提示行已移除（源码里只剩历史/说明/输入/侧栏）；
  // 这里不再断言不存在的 .bio-cmd-dock-prompt。
  await shot('p285-02-command-dock.png')

  /* ───────── ③ AI/命令两行同高、切标签不跳 ───────── */
  const commandRowHeight = await page.evaluate(
    () => document.querySelector('.bio-cmd-dock-input-row')?.getBoundingClientRect().height ?? null,
  )
  expect(
    near(aiFormHeight, commandRowHeight),
    'AI 输入行与命令输入行同高',
    `${aiFormHeight} vs ${commandRowHeight}`,
  )
  expect(
    near(aiInputMetrics.fontSize, commandInput?.fontSize),
    'AI 与命令输入框字号一致',
    `${aiInputMetrics.fontSize} vs ${commandInput?.fontSize}`,
  )
  expect(
    near(aiInputMetrics.height, commandInput?.height),
    'AI 与命令输入框高度一致',
    `${aiInputMetrics.height} vs ${commandInput?.height}`,
  )
  expect(
    near(legal?.height, hint?.height),
    'AI 合规提示与命令说明行同高',
    `${legal?.height} vs ${hint?.height}`,
  )

  const commandPanel = await panelHeight('command')
  await openAi()
  const aiPanelBack = await panelHeight('ai')
  const dockAfter = await dockHeight()
  expect(
    near(aiPanelFirst, commandPanel),
    'AI 标签与命令标签内容区同高',
    `${aiPanelFirst} vs ${commandPanel}`,
  )
  expect(near(aiPanelFirst, aiPanelBack), '切回 AI 标签内容区高度不跳变', `${aiPanelFirst} vs ${aiPanelBack}`)
  expect(near(dockBefore, dockAfter), 'AI/命令来回切换 dock 总高不跳变', `${dockBefore} vs ${dockAfter}`)
  await shot('p285-03-ai-panel-after-switch.png')

  /* ───────── ④ 三维 CAD 对话框：标题/说明/正文/按钮 11.5px ───────── */
  const point = await postJson('/api/geo/objects', { kind: 'point', point: [0, 0, 0] })
  expect(point.status === 200, 'API 创建圆心点', String(point.status))
  const pointId = point.json?.id
  expect(typeof pointId === 'string' && pointId !== '', '圆心点 id 可用', String(pointId))
  const circle = await postJson('/api/geo/objects', {
    kind: 'circle',
    center: pointId,
    normal: [0, 0, 1],
    radius: 2,
  })
  expect(circle.status === 200, 'API 创建圆（曲线偏移的源曲线）', String(circle.status))
  const circleId = circle.json?.id
  expect(typeof circleId === 'string' && circleId !== '', '圆 id 可用', String(circleId))
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(
    async () =>
      (await page.evaluate(() => window.__cad3dGeo.state().document.objects.length)) >= 2,
    'UI 同步圆与圆心点',
  )
  await page.evaluate((id) => window.__cad3dGeo.select(id), circleId)
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().selectedId)) === circleId,
    '选中圆',
  )
  const offsetDisabled = await page
    .locator('[data-command="cad3d.geo.curve-offset"]')
    .getAttribute('aria-disabled')
  expect(offsetDisabled !== 'true', '选中 1 条曲线时偏移命令可用', String(offsetDisabled))
  await clickCommand(page, 'cad3d.geo.curve-offset')
  await page.waitForSelector('[data-geo-dialog="curve-offset"]', { timeout: 20000 })
  await wait(250)

  const dialogTitle = await metrics('.bio-geo-dialog .bio-dialog-title')
  expect(
    dialogTitle !== null && near(dialogTitle.fontSize, EXPECTED_FONT),
    'CAD 对话框标题字号 11.5px',
    String(dialogTitle?.fontSize),
  )
  const dialogDescription = await metrics('.bio-geo-dialog .bio-dialog-description')
  expect(
    dialogDescription !== null && near(dialogDescription.fontSize, EXPECTED_FONT),
    'CAD 对话框标题下说明字号 11.5px',
    String(dialogDescription?.fontSize),
  )
  const dialogHint = await metrics('.bio-geo-dialog-hint')
  expect(
    dialogHint !== null && near(dialogHint.fontSize, EXPECTED_FONT),
    'CAD 对话框说明行字号 11.5px',
    String(dialogHint?.fontSize),
  )
  expect(
    dialogHint !== null && near(dialogHint.lineHeight, EXPECTED_FONT * 1.5, 0.6),
    'CAD 对话框说明行行高 1.5（17.25px）',
    String(dialogHint?.lineHeight),
  )
  await expectFont('.bio-geo-field-label', 'CAD 对话框字段标签字号 11.5px')
  const geoInput = await metrics('.bio-geo-input')
  expect(
    geoInput !== null && near(geoInput.fontSize, EXPECTED_FONT),
    'CAD 对话框输入框字号 11.5px',
    String(geoInput?.fontSize),
  )
  expect(
    geoInput !== null && near(geoInput.height, EXPECTED_INPUT_HEIGHT),
    'CAD 对话框输入框可见高度 28px',
    String(geoInput?.height),
  )
  const geoButton = await metrics('.bio-geo-dialog-footer [data-action="submit"]')
  expect(
    geoButton !== null && near(geoButton.fontSize, EXPECTED_FONT),
    'CAD 对话框底部按钮字号 11.5px',
    String(geoButton?.fontSize),
  )
  const geoCancel = await metrics('.bio-geo-dialog-footer [data-action="cancel"]')
  expect(
    geoCancel !== null && near(geoCancel.fontSize, EXPECTED_FONT),
    'CAD 对话框取消按钮字号 11.5px',
    String(geoCancel?.fontSize),
  )
  await shot('p285-04-cad-dialog.png')
  await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
  await wait(300)
  expect(
    (await page.locator('[data-geo-dialog="curve-offset"]').count()) === 0,
    'CAD 对话框可正常关闭',
  )

  /* ───────── ⑤ 控制台干净（503/409 是原生 OCCT sidecar 探测，按 P235 口径忽略） ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
  )
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
  try {
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p285-fatal.png') })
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
  note('# P285 验收日志（AI / 命令 / CAD 对话框字号统一）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme，假模型）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
