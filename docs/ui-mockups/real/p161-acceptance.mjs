/**
 * P161 真机验收：AI 入口不复述项目名 + 状态栏常驻「模型单位」。
 *
 * 端口 5223，数据 / 工作区在 `/tmp/p161-*`；夹具
 * `examples/bio-demo-web/examples/three-story-frame.project.json`（三层框架）。
 *
 * 验收点（任务书 1–4）：
 *  ① AI 入口 chip 行**不含**项目/工作区名；单位 chip 仍在，工作区名保留在
 *    上下文抽屉的「工作区」行（只收入口，不动抽屉）；
 *  ② 状态栏常驻 `struct-workbench.units`，文案「单位：m · kN」；启动、求解后、
 *    切工况后、锁定/解锁后都在，且恰好一条；
 *  ③ 语言切到英文后文案变 `Units: m · kN`，切回中文恢复（状态项文案是函数）；
 *  ④ 两张截图（AI 入口 / 状态栏）+ 浏览器 console 0 非预期 error。
 *
 * 用法（仓库根目录，先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p161-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const PORT = Number(process.env.BIO_P161_PORT ?? 5223)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p161-data'
const WORKSPACE_DIR = '/tmp/p161-workspace'
const WORKSPACE_NAME = '三层框架示例'
const WORKSPACE_ID = `default:${WORKSPACE_NAME}`
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p161-verify-log.txt')
const UNITS_COMMAND = 'struct-workbench.units'
const STATUS_COMMAND = 'struct.analysis.status'
const LOCK_COMMAND = 'struct.model.toggle-lock'

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let child = null
let browser = null
let exitCode = 0
const serverLines = []
let buffer = ''

function wire(proc) {
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
    })
  }
}

async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error('服务装配失败（见服务端日志）')
    }
    await wait(200)
  }
  throw new Error('服务 180s 内未启动')
}

async function stopServer() {
  const proc = child
  child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      done()
    }
    proc.once('exit', finish)
    try {
      proc.kill('SIGTERM')
    } catch {
      finish()
      return
    }
    setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // 已经退出。
      }
      finish()
    }, 5000)
  })
}

/* ─────────────────────────── HTTP ─────────────────────────── */

async function api(path, options = {}) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.headers ?? {}),
    },
    ...(options.body === undefined ? {} : { body: options.body }),
    signal: AbortSignal.timeout(300_000),
  })
  const text = await response.text()
  let body = text
  try {
    body = JSON.parse(text)
  } catch {
    // 非 JSON 保留原文。
  }
  return { status: response.status, body }
}

async function structState() {
  const response = await api('/api/struct/state')
  if (response.status !== 200) {
    throw new Error(`GET /api/struct/state → HTTP ${response.status}`)
  }
  return response.body
}

async function solveAll() {
  const response = await fetch(`${BASE}api/solve/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspace: WORKSPACE_ID }),
    signal: AbortSignal.timeout(300_000),
  })
  const text = await response.text()
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return { type: 'unparsed', line }
      }
    })
  const error = lines.find((line) => line.type === 'error')
  const result = lines.find((line) => line.type === 'result')
  return { ok: result !== undefined, error, result: result?.result, lines }
}

async function waitUntil(predicate, label, timeout = 30_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await predicate()) return
    await wait(150)
  }
  throw new Error(`等待超时：${label}`)
}

/* ───────────────────── AI 入口 / 上下文抽屉 ───────────────────── */

const chipTexts = (page) =>
  page
    .locator('.bio-ai-chips .bio-ai-chip')
    .evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? '').trim()))

async function openContextDrawer(page) {
  // Ctrl+L 是面板自己的快捷键（与真实键盘事件同一条监听路径）；直接对
  // document 派发可以避开 headless 浏览器对地址栏快捷键的占用。
  await page.evaluate(() => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true }),
    )
  })
  await page.waitForFunction(
    () => {
      const drawer = document.querySelector('.bio-ai-drawer')
      return drawer !== null && !drawer.classList.contains('is-hidden')
    },
    null,
    { timeout: 10_000 },
  )
}

/* ───────────────────── 状态栏 / 语言 ───────────────────── */

const statusSelector = (commandId) =>
  `.bio-status .bio-status-item[data-command="${commandId}"]`
const statusCount = (page, commandId) => page.locator(statusSelector(commandId)).count()
const statusText = (page, commandId) =>
  page.locator(statusSelector(commandId)).first().innerText()

/** 打开设置抽屉 → 选语言 → 等状态项文案真的换掉。 */
async function switchLocale(page, value, expectedText) {
  // 设置入口自 P95 起是 Ribbon「文件」页最后的系统大按钮，不再是左栏小图标。
  await page.locator('[role="tab"]', { hasText: /文件|File/ }).first().click()
  await wait(250)
  await page.locator('[data-command="bio.file.settings"]').first().click()
  await page.waitForTimeout(400)
  const navItems = page.locator('.bio-settings-nav-item')
  const navCount = await navItems.count()
  for (let index = 0; index < navCount; index += 1) {
    await navItems.nth(index).click()
    if ((await page.locator('select[name="locale"]').count()) > 0) break
  }
  await page.waitForSelector('select[name="locale"]', { timeout: 5000 })
  await page.selectOption('select[name="locale"]', value)
  await waitUntil(
    async () => (await statusText(page, UNITS_COMMAND)) === expectedText,
    `语言 ${value} 后单位项文案为「${expectedText}」`,
    10_000,
  )
  await page.locator('.bio-settings-close').click()
  await wait(500)
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(PROJECT_DIR, { recursive: true })
  copyFileSync(PROJECT_SRC, join(PROJECT_DIR, 'project.json'))
  note(`夹具 ${PROJECT_SRC} → ${PROJECT_DIR}/project.json`)

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`服务 PID=${child.pid} 端口 ${PORT}`)

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))

  await page.goto(`${BASE}?workspace=portal-frame`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 60_000 })
  await wait(1200)

  // 切到包含三层框架项目的工作区（与 P158 同一夹具口径）。
  const projectState = page.waitForResponse(
    (response) =>
      response.url().includes('/api/state') &&
      response.status() === 200 &&
      decodeURIComponent(response.url()).includes(WORKSPACE_NAME),
    { timeout: 60_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
  await projectState.catch(() => {})
  await wait(3000)

  /* ── ① AI 入口 chip 行：没有项目名，单位 chip 仍在 ── */
  await page.waitForSelector('.bio-ai-chips', { timeout: 60_000 })
  await openContextDrawer(page)
  await page.waitForFunction(
    (name) => {
      const pane = document.querySelector('.bio-ai-ctx')
      return pane !== null && (pane.textContent ?? '').includes(name)
    },
    WORKSPACE_NAME,
    { timeout: 30_000 },
  )
  const contextText = await page.locator('.bio-ai-ctx').innerText()
  expect(
    /工作区/.test(contextText) && contextText.includes(WORKSPACE_NAME),
    '上下文抽屉的「工作区」行保留项目名（只收入口，不动抽屉）',
    contextText.replace(/\s+/g, ' ').slice(0, 140),
  )

  const chips = await chipTexts(page)
  note(`AI 入口 chip：${JSON.stringify(chips)}`)
  expect(
    chips.length > 0 && !chips.some((text) => text.includes(WORKSPACE_NAME)),
    'AI 入口 chip 行不含项目/工作区名',
    JSON.stringify(chips),
  )
  expect(chips.includes('m·kN'), 'AI 入口仍显示单位 chip', JSON.stringify(chips))
  await page.locator('.bio-ai-assistant').screenshot({
    path: resolve(HERE, 'p161-01-ai-entry.png'),
  })
  note('截图 p161-01-ai-entry.png')

  /* ── ② 状态栏单位项：启动时恰好一条 ── */
  await page.waitForSelector(statusSelector(UNITS_COMMAND), { timeout: 30_000 })
  const startupUnits = await statusText(page, UNITS_COMMAND)
  expect(startupUnits === '单位：m · kN', '启动时状态栏显示「单位：m · kN」', startupUnits)
  expect(
    (await statusCount(page, UNITS_COMMAND)) === 1,
    '启动时单位状态项恰好一条',
    String(await statusCount(page, UNITS_COMMAND)),
  )
  const statusLine = await page.locator('.bio-status-text').innerText()
  expect(
    !/单位：|m · kN/.test(statusLine),
    '状态文本不复述单位（单位由独立状态项表达，不重复）',
    statusLine.replace(/\s+/g, ' ').slice(0, 120),
  )

  /* 锁定 / 解锁不影响单位项 */
  await page.waitForSelector(statusSelector(LOCK_COMMAND), { timeout: 30_000 })
  await page.locator(statusSelector(LOCK_COMMAND)).first().click()
  await waitUntil(
    async () => (await statusText(page, LOCK_COMMAND)).includes('解锁'),
    '点击锁定后状态项变为「解锁」',
    20_000,
  )
  expect(
    (await statusCount(page, UNITS_COMMAND)) === 1 &&
      (await statusText(page, UNITS_COMMAND)) === '单位：m · kN',
    '锁定后单位状态项仍在且文案不变',
  )
  await page.locator(statusSelector(LOCK_COMMAND)).first().click()
  await waitUntil(
    async () => (await statusText(page, LOCK_COMMAND)).includes('锁定'),
    '再次点击后状态项恢复「锁定」',
    20_000,
  )
  expect(
    (await statusCount(page, UNITS_COMMAND)) === 1,
    '解锁后单位状态项仍在',
  )

  /* ── 求解：状态项在求解后仍只有一条 ── */
  const solved = await solveAll()
  if (!solved.ok) {
    throw new Error(`求解失败：${JSON.stringify(solved.error ?? solved.lines?.slice(-2))}`)
  }
  note(
    `求解完成：${solved.result?.cases?.length ?? '?'} 个静力工况，` +
      `${solved.result?.dofs ?? '?'} dof，${solved.result?.elapsedMs ?? '?'} ms`,
  )
  await page.waitForFunction(
    async () => {
      const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
      return store.state.run !== undefined && store.state.stale === false
    },
    null,
    { timeout: 120_000 },
  )
  const state = await structState()
  expect(state.run !== undefined && state.stale === false, '求解结果已到达浏览器')
  expect(
    (await statusCount(page, UNITS_COMMAND)) === 1 &&
      (await statusText(page, UNITS_COMMAND)) === '单位：m · kN',
    '求解后单位状态项仍在（未因状态刷新被替换/重复）',
  )

  /* 切工况：仍只有一条 */
  const cases = Object.keys(state.run?.result?.cases ?? {})
  expect(cases.includes('恒载') && cases.includes('活载'), '结果含可切换的恒载/活载', cases.join(','))
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
    store.setResultCase('活载')
  })
  await page.waitForFunction(
    async () => {
      const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
      return store.state.resultCase === '活载'
    },
    null,
    { timeout: 30_000 },
  )
  expect(
    (await statusCount(page, UNITS_COMMAND)) === 1 &&
      (await statusText(page, UNITS_COMMAND)) === '单位：m · kN',
    '切到活载后单位状态项仍在且只有一条',
  )
  await page.locator('.bio-status').screenshot({
    path: resolve(HERE, 'p161-02-status-units.png'),
  })
  note('截图 p161-02-status-units.png')

  /* ── ③ 语言切换：文案函数跟着重刷 ── */
  await switchLocale(page, 'en-US', 'Units: m · kN')
  expect((await statusText(page, UNITS_COMMAND)) === 'Units: m · kN', '英文下文案为 Units: m · kN')
  expect(
    (await statusCount(page, UNITS_COMMAND)) === 1,
    '切语言后单位状态项仍恰好一条',
  )
  await switchLocale(page, 'zh-CN', '单位：m · kN')
  expect((await statusText(page, UNITS_COMMAND)) === '单位：m · kN', '切回中文恢复「单位：m · kN」')

  /* ── ④ 控制台 0 非预期 error ── */
  expect(errors.length === 0, '浏览器 console / pageerror 0 error', errors.slice(0, 3).join(' | '))
} catch (error) {
  exitCode = 1
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论。
  }
  browser = null
  await stopServer().catch(() => {})
  try {
    rmSync(DATA_DIR, { recursive: true, force: true })
    rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  } catch {
    // 清理失败不改变验收结论。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note(`\nP161 验收：${passed}/${checks.length} 通过${failed === 0 ? '' : `，${failed} 失败`}`)
writeFileSync(
  LOG_PATH,
  [
    '# P161 验收日志（AI 入口去掉项目名 + 状态栏模型单位）',
    '',
    ...log,
    '',
    '## 检查清单',
    ...checks.map(
      (check) =>
        `- [${check.pass ? 'x' : ' '}] ${check.label}${check.detail ? `：${check.detail}` : ''}`,
    ),
    '',
  ].join('\n'),
  'utf8',
)
if (failed > 0) exitCode = 1
process.exitCode = exitCode
