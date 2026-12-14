/**
 * **重启后自动打开上次工作区**真机验收。
 *
 * 演示服务的文档会话在服务端内存里（重启即丢）。本脚本用真实 Chromium 证明：
 *
 *  1. 首屏（无 `?workspace=`、无本地记录）仍按现有默认打开列表第一项；
 *  2. 在右侧「工作区」面板**手动切换**到 `space-truss`（非默认项），确认
 *     `localStorage['bio.lastWorkspace.v1'] = 'space-truss'`；再手动切回
 *     `portal-frame`、最后回到 `space-truss`（两种手动打开都写记录，最终记录
 *     仍是重启要恢复的目标）；
 *  3. 关闭浏览器上下文（保存 storageState）→ **重启同一个服务** → 新上下文
 *     加载页面：`/api/struct/state` 的 `document` 从 `null` 恢复为「大跨度网架」，
 *     `window.__structAxes` 可用，0 pageerror；
 *  4. 坏 id：把记录改成不存在的工作区 → 加载 → 记录被清除、不卡死、出现
 *     持久横幅（可读原因），并且仍能手动切换其它工作区；
 *  5. URL 优先：本地记录是 `space-truss` 时用 `?workspace=plate` 打开 → 打开
 *     的是 `plate`（URL 压过记录）。
 *
 * 自起服务：端口默认 5944（**不碰 5199**），`BIO_DATA_DIR` / `BIO_WORKSPACE_DIR`
 * 全部在 `/tmp/auto-open-workspace-*`，与现有环境隔离。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/auto-open-workspace-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/auto-open-workspace-verify-log.txt`
 * 截图：`docs/ui-mockups/real/auto-open-workspace.png`
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { LAST_WORKSPACE_STORAGE_KEY } from '../../../examples/bio-demo-web/public/struct-workspace-open.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_AUTO_OPEN_PORT ?? 5944)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/auto-open-workspace-data'
const WORKSPACE_DIR = '/tmp/auto-open-workspace-workspace'
const LOG_PATH = resolve(HERE, 'auto-open-workspace-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'auto-open-workspace.png')

const STORED_WORKSPACE = 'space-truss'
const STORED_WORKSPACE_NAME = '大跨度网架'
const DEFAULT_WORKSPACE = 'portal-frame'
const DEFAULT_WORKSPACE_NAME = '门式刚架'
const URL_WORKSPACE = 'plate'
const URL_WORKSPACE_NAME = '四边简支方板'
const BAD_WORKSPACE = 'missing-workspace-for-acceptance'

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

async function waitUntil(run, label, timeoutMs = 90000, intervalMs = 200) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面 / 服务可能正在切换或请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

let BASE = ''
async function requestJson(path, init) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

async function pickPort() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = PORT + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${PORT} 起连续 8 个端口都被占用，无法起验收服务。`)
}

if (!existsSync(CHROME)) {
  console.error(`缺少 Chromium：${CHROME}`)
  process.exit(2)
}

const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`

/* ─────────────────────────── 演示服务（可重启） ─────────────────────────── */

let child = null
let serverLines = []
let buffer = ''

function startServer() {
  serverLines = []
  buffer = ''
  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(ACTUAL_PORT),
      BIO_PROFILE: 'struct',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  note(`演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}，数据 ${DATA_DIR}）`)
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      serverLines.push(line)
      if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) serverLines.push(`[stderr] ${line}`)
  })
}

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child !== null && child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

async function stopServer() {
  if (child === null) return
  const exiting = child
  child = null
  const done = new Promise((resolveExit) => {
    exiting.once('exit', resolveExit)
    setTimeout(resolveExit, 8000)
  })
  try {
    exiting.kill('SIGTERM')
  } catch {
    // 已退出。
  }
  await done
  await wait(500)
}

/** 当前服务端工作台文档（重启后应为 null，证明会话不持久化）。 */
async function structDocument() {
  const state = await requestJson('/api/struct/state')
  return state.status === 200 ? (state.json?.document ?? null) : null
}

/** 打开页面并等待外壳 / 首屏文档就绪。 */
async function loadPage(context, url = BASE) {
  const page = await context.newPage()
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    60000,
  )
  return page
}

/** 打开右侧「工作区」面板并选择某个项目（用户手动路径）。 */
async function selectWorkspaceInUi(page, workspaceId) {
  const tab = page.locator(
    '.bio-slot-right .bio-slot-tabs button[data-panel="bio-plugin-files.workspace"]',
  )
  // 「工作区」页签由 files 客户端插件在装载后才注册：先等它出现，再点开面板
  // （外壳功能区更早出现，不能拿它当插件就绪的信号）。
  await waitUntil(async () => (await tab.count()) > 0, '右侧「工作区」页签注册', 60000)
  const isActive = await tab.evaluate((node) => node.classList.contains('is-active'))
  if (!isActive) await tab.click()
  const select = page.locator('.bio-workspace-select')
  await select.waitFor({ state: 'visible', timeout: 60000 })
  await select.selectOption(workspaceId)
}

async function waitDocumentName(name, timeoutMs = 90000) {
  return waitUntil(
    async () => (await structDocument())?.name === name,
    `工作台文档变为「${name}」`,
    timeoutMs,
  )
}

/* ─────────────────────────── 启动与清理 ─────────────────────────── */

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

let browser = null
let exitCode = 1
try {
  startServer()
  await waitForServer()
  note(`演示服务已启动：${BASE}`)
  expect((await requestJson('/api/profile')).status === 200, 'A0 /api/profile 200')

  /* ─────────── A. 首屏：默认工作区 + 手动打开 space-truss ─────────── */
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  let context = await browser.newContext()
  let page = await loadPage(context)
  await waitDocumentName(DEFAULT_WORKSPACE_NAME)
  await waitUntil(
    async () =>
      (await page.evaluate((key) => localStorage.getItem(key), LAST_WORKSPACE_STORAGE_KEY)) ===
      DEFAULT_WORKSPACE,
    '首屏默认工作区写入本地记录',
    30000,
  )
  expect(true, 'A1 首屏默认打开列表第一项，并写入本地记录', DEFAULT_WORKSPACE)

  await selectWorkspaceInUi(page, STORED_WORKSPACE)
  await waitDocumentName(STORED_WORKSPACE_NAME)
  // 文档在 POST /api/struct/open 时就已可读，而"记录"在整条打开流程（快照重读
  // + 状态栏）结束后才写：必须等记录本身，不能只等文档。
  const storedAfterManual = await waitUntil(
    async () => {
      const value = await page.evaluate(
        (key) => localStorage.getItem(key),
        LAST_WORKSPACE_STORAGE_KEY,
      )
      return value === STORED_WORKSPACE ? value : null
    },
    '手动打开后 localStorage 记录更新',
    60000,
  )
  expect(true, 'A2 手动打开 space-truss 后 localStorage 记录更新', String(storedAfterManual))

  // 也不漏默认项：手动切回 portal-frame（此时它不是"启动默认"，而是用户选择）
  // 同样写记录；再切回 space-truss，作为重启恢复的目标。
  await selectWorkspaceInUi(page, DEFAULT_WORKSPACE)
  await waitDocumentName(DEFAULT_WORKSPACE_NAME)
  await waitUntil(
    async () =>
      (await page.evaluate((key) => localStorage.getItem(key), LAST_WORKSPACE_STORAGE_KEY)) ===
      DEFAULT_WORKSPACE,
    '手动打开 portal-frame 后记录更新',
    60000,
  )
  expect(true, 'A3 手动打开默认项 portal-frame 也覆盖记录')

  await selectWorkspaceInUi(page, STORED_WORKSPACE)
  await waitDocumentName(STORED_WORKSPACE_NAME)
  await waitUntil(
    async () =>
      (await page.evaluate((key) => localStorage.getItem(key), LAST_WORKSPACE_STORAGE_KEY)) ===
      STORED_WORKSPACE,
    '再次打开 space-truss 后记录更新',
    60000,
  )
  expect(true, 'A4 再次打开 space-truss，记录指向重启要恢复的目标')

  const contextState = await context.storageState()
  await context.close()
  note('浏览器上下文已关闭（storageState 已保存，模拟同一浏览器下次启动）')

  /* ─────────── B. 重启服务 → 自动恢复 space-truss ─────────── */
  await stopServer()
  startServer()
  await waitForServer()
  const docAfterRestart = await structDocument()
  expect(
    docAfterRestart === null,
    'B0 重启后服务端 document=null（会话不持久化，问题存在）',
    String(docAfterRestart),
  )

  context = await browser.newContext({ storageState: contextState })
  page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '重启后功能区装配',
    60000,
  )
  await waitDocumentName(STORED_WORKSPACE_NAME)
  const restoredDocument = await structDocument()
  expect(
    restoredDocument !== null && restoredDocument.name === STORED_WORKSPACE_NAME,
    'B1 加载页面后 /api/struct/state 的 document 非空且是上次工作区',
    restoredDocument?.name ?? 'null',
  )
  await waitUntil(
    async () =>
      (await page.evaluate(() => typeof window.__structAxes)) === 'function',
    'window.__structAxes 挂载',
    60000,
  )
  expect(true, 'B2 window.__structAxes 可用（结构视口真的装配完成）')
  const restoredStored = await page.evaluate(
    (key) => localStorage.getItem(key),
    LAST_WORKSPACE_STORAGE_KEY,
  )
  expect(restoredStored === STORED_WORKSPACE, 'B3 恢复后记录保持不变', String(restoredStored))
  const bannerAfterRestore = await page.evaluate(
    () => document.getElementById('bio-workbench-banner')?.textContent ?? null,
  )
  expect(bannerAfterRestore === null, 'B4 恢复成功不显示失败横幅', String(bannerAfterRestore))
  expect(pageErrors.length === 0, 'B5 重启恢复阶段 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)

  /* ─────────── C. 坏 id：清记录 + 可读提示 + 不卡死 ─────────── */
  await page.evaluate(
    ([key, value]) => localStorage.setItem(key, value),
    [LAST_WORKSPACE_STORAGE_KEY, BAD_WORKSPACE],
  )
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '坏 id 重载后功能区装配',
    60000,
  )
  await waitUntil(
    async () => (await page.evaluate((key) => localStorage.getItem(key), LAST_WORKSPACE_STORAGE_KEY)) === null,
    '坏 id 记录被清除',
    60000,
  )
  expect(true, 'C1 不存在的工作区：本地记录被清除')
  await waitDocumentName(DEFAULT_WORKSPACE_NAME)
  expect(true, 'C2 回退到默认工作区，页面不卡死、文档可打开')
  const bannerAfterBad = await waitUntil(
    async () => {
      const text = await page.evaluate(
        () => document.getElementById('bio-workbench-banner')?.textContent ?? null,
      )
      return typeof text === 'string' && text.includes('上次打开的工作区') ? text : null
    },
    '持久横幅显示上次工作区失败原因',
    60000,
  )
  expect(true, 'C3 持久横幅显示可读的失败原因 / 请重新打开工作区', String(bannerAfterBad))
  expect(pageErrors.length === 0, 'C4 坏 id 阶段仍 0 pageerror', pageErrors.join(' | ').slice(0, 300))

  // 仍然可以从界面切换到别的工作区（不是"卡死"）。
  await selectWorkspaceInUi(page, 'cable-suspension')
  await waitDocumentName('悬索（非线性）')
  expect(true, 'C5 失败后仍可从右侧「工作区」手动打开其它项目')

  /* ─────────── D. URL 优先 ─────────── */
  await page.evaluate(
    ([key, value]) => localStorage.setItem(key, value),
    [LAST_WORKSPACE_STORAGE_KEY, STORED_WORKSPACE],
  )
  await page.goto(`${BASE}?workspace=${URL_WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    'URL 优先阶段功能区装配',
    60000,
  )
  await waitDocumentName(URL_WORKSPACE_NAME)
  expect(true, 'D1 带 ?workspace= 时 URL 压过本地记录（打开 plate）')
  const recordedAfterUrl = await page.evaluate(
    (key) => localStorage.getItem(key),
    LAST_WORKSPACE_STORAGE_KEY,
  )
  expect(
    recordedAfterUrl === URL_WORKSPACE,
    'D2 URL 打开成功后记录跟随本次成功打开的工作区',
    String(recordedAfterUrl),
  )
  expect(pageErrors.length === 0, 'D3 URL 阶段 0 pageerror', pageErrors.join(' | ').slice(0, 300))

  const unexpectedConsoleErrors = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/i.test(text),
  )
  note(
    `console error（非预期，仅供记录）：${unexpectedConsoleErrors.length === 0 ? '0' : unexpectedConsoleErrors.slice(0, 5).join(' | ')}`,
  )
  exitCode = 0
} catch (error) {
  note(`FAIL 验收中断：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
  exitCode = 1
} finally {
  try {
    await browser?.close()
  } catch {
    // 已关闭。
  }
  await stopServer()
  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`结果：${passed}/${checks.length} PASS`)
  note(exitCode === 0 && passed === checks.length ? 'ALL_OK' : 'NOT_OK')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`日志：${LOG_PATH}`)
  process.exitCode = exitCode
}
