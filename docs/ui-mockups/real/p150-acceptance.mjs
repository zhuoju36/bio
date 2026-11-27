/**
 * P150 真机验收：服务端权威的结果持久化（每工况求解后落盘；重启/重开项目恢复）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p150-acceptance.mjs
 *
 * 覆盖：
 *   ① `BIO_DATA_DIR=/tmp/p150-data` 启动服务，把「三层框架示例」复制到临时工作区；
 *   ② 打开项目、分别求解「恒载」「活载」：结果目录出现 `<guid>/<hash>.bin.gz`；
 *   ③ **重启服务**（同一 data dir / 工作区），只打开项目、不点求解：
 *      `/api/struct/state` 的 `run` 存在、两条工况都在，
 *      `/api/struct/frame-stress?case=恒载` 200；截图；
 *   ④ 删除「恒载」后重启：文件重写、只剩「活载」（已删工况不复活）；
 *   ⑤ 锁定 → 清空结果（客户端解锁确认删除的服务端语义）→ 磁盘文件删除 →
 *      重启后无结果；清空期间锁保持（失败不会静默解锁）；
 *   ⑥ 记录文件大小、保存/恢复耗时、浏览器控制台 0 非预期 error。
 *
 * 服务用 `/tmp/p150-*` 隔离，退出即清理；端口 5212（与 p149 的 5210 错开）。
 */
import { spawn } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const PORT = Number(process.env.BIO_P150_PORT ?? 5212)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p150-data'
const WORKSPACE_DIR = '/tmp/p150-workspace'
const RESULTS_DIR = join(DATA_DIR, 'struct-results')
const WORKSPACE_NAME = '三层框架示例'
const WORKSPACE_ID = `default:${WORKSPACE_NAME}`
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p150-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'p150-01-restored-after-restart.png')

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
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let child = null
let browser = null
let exitCode = 0

/* ─────────────────────────── 服务生命周期 ─────────────────────────── */

const serverLines = []
let buffer = ''
function wireServer(proc) {
  buffer = ''
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      serverLines.push(line)
      if (line.includes('已启动') || line.includes('装配失败') || line.includes('求解结果目录')) {
        note(`SERVER ${line}`)
      }
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) serverLines.push(`[stderr] ${line}`)
  })
}

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error('服务装配失败（见服务端日志）')
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动`)
}

async function startServer() {
  serverLines.length = 0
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
  note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}）`)
  wireServer(child)
  await waitForServer(180_000)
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
  note('演示服务已停止（准备同目录重启）')
  await wait(300)
}

/* ─────────────────────────── HTTP ─────────────────────────── */

async function api(path, options = {}) {
  const init = {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.headers ?? {}),
    },
    ...(options.body === undefined ? {} : { body: options.body }),
  }
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, {
    ...init,
    signal: AbortSignal.timeout(180_000),
  })
  const text = await response.text()
  let body = text
  try {
    body = JSON.parse(text)
  } catch {
    // 非 JSON（静态页/错误页）保留文本。
  }
  return { status: response.status, body, headers: response.headers }
}

function jsonBody(value) {
  return JSON.stringify(value)
}

/* ─────────────────────────── 结果文件 ─────────────────────────── */

function resultFiles() {
  if (!existsSync(RESULTS_DIR)) return []
  const found = []
  for (const guidDir of readdirSync(RESULTS_DIR, { withFileTypes: true })) {
    if (!guidDir.isDirectory()) continue
    const dir = join(RESULTS_DIR, guidDir.name)
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith('.bin.gz')) continue
      const path = join(dir, file.name)
      found.push({ path, size: statSync(path).size, guidDir: guidDir.name, name: file.name })
    }
  }
  return found
}

function latestResultFile() {
  const files = resultFiles()
  return files.length === 0 ? null : files[files.length - 1]
}

function guidSegmentOf(guid) {
  return guid.replace(/[^A-Za-z0-9._-]/g, '_')
}

function casesOf(stateBody) {
  const run = stateBody?.run
  return run === undefined || run === null ? [] : Object.keys(run.result?.cases ?? {})
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}
try {
rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(PROJECT_DIR, { recursive: true })
copyFileSync(PROJECT_SRC, resolve(PROJECT_DIR, 'project.json'))
const document = JSON.parse(readFileSync(PROJECT_SRC, 'utf8'))
note(`项目：${document.name}（guid ${document.guid}，${document.loadCases.length} 个工况）`)

await startServer()

/* ① 打开项目 */
const opened = await api('/api/struct/open', {
  method: 'POST',
  body: jsonBody({ document, workspace: WORKSPACE_ID }),
})
expect(opened.status === 200 && opened.body?.ok === true, '打开三层框架示例成功', `${opened.status}`)

/* ② 分别求解恒载、活载；每次响应返回时结果已经落盘 */
async function solveCase(name) {
  const started = Date.now()
  // 真实 UI（solve-dialog）走**流式**端点；验收必须覆盖这条路径，否则
  // "界面求解成功、重启结果丢失"这种漏接线不会被发现（p150 首版就漏过）。
  const response = await fetch(`${BASE}api/solve/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: jsonBody({ document, workspace: WORKSPACE_ID, caseName: name }),
    signal: AbortSignal.timeout(180_000),
  })
  const text = await response.text()
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line))
  const resultLine = lines.find((line) => line.type === 'result')
  const errorLine = lines.find((line) => line.type === 'error')
  const elapsed = Date.now() - started
  expect(
    response.status === 200 && resultLine !== undefined && errorLine === undefined,
    `流式求解「${name}」200 + result 行`,
    `${response.status}${errorLine === undefined ? '' : ` ${JSON.stringify(errorLine.error).slice(0, 160)}`}`,
  )
  return { elapsed, body: resultLine?.result }
}

const solveHeng = await solveCase('恒载')
expect(resultFiles().length === 1, '求解恒载后结果目录有 1 个 .bin.gz', `files=${resultFiles().length}`)
const solveHuo = await solveCase('活载')
const resultFile = latestResultFile()
expect(resultFile !== null && resultFiles().length === 1, '两个工况合并在同一个 .bin.gz', JSON.stringify(resultFiles().map((file) => file.name)))
if (resultFile === null) throw new Error('求解后没有结果文件')
expect(
  dirname(resultFile.path) === join(RESULTS_DIR, guidSegmentOf(document.guid)),
  '结果路径 = <resultsRoot>/<guidSafe>/<inputHash>.bin.gz',
  resultFile.path,
)
const hashFromFile = resultFile.name.replace(/\.bin\.gz$/, '')
note(
  `保存：恒载 ${solveHeng.elapsed} ms、活载 ${solveHuo.elapsed} ms；` +
    `文件 ${resultFile.path}（${resultFile.size} 字节，inputHash ${hashFromFile}）`,
)

/* ③ 重启：只打开项目，不求解 */
await stopServer()
await startServer()
const reopenStarted = Date.now()
const reopened = await api('/api/struct/open', {
  method: 'POST',
  body: jsonBody({ document, workspace: WORKSPACE_ID }),
})
const restoreMs = Date.now() - reopenStarted
expect(reopened.status === 200 && reopened.body?.ok === true, '重启后打开项目成功', `${reopened.status}`)

const stateStarted = Date.now()
const state = await api('/api/struct/state')
const stateMs = Date.now() - stateStarted
expect(state.status === 200, '重启后 /api/struct/state 200', `${state.status}`)
const restoredRun = state.body?.run
expect(restoredRun !== undefined && restoredRun !== null, '重启后不求解也有 run', JSON.stringify(state.body?.resultError ?? ''))
const restoredCases = casesOf(state.body)
expect(
  restoredCases.includes('恒载') && restoredCases.includes('活载'),
  '恢复后两条工况都在',
  `cases=${restoredCases.join(',')}`,
)
expect(
  restoredRun?.inputHash === hashFromFile,
  '恢复的 run.inputHash 与磁盘文件名一致',
  `${restoredRun?.inputHash}`,
)
expect(
  restoredRun?.result?.statuses?.['恒载'] === 'finished' &&
    restoredRun?.result?.statuses?.['活载'] === 'finished',
  '恢复后两条工况状态都是 finished',
  `恒载=${restoredRun?.result?.statuses?.['恒载']}、活载=${restoredRun?.result?.statuses?.['活载']}`,
)
note(
  `恢复：open ${restoreMs} ms（含 load + adoptRun）、state ${stateMs} ms；` +
    `cases=${restoredCases.join(',')}、文件 ${resultFile.size} 字节`,
)

const stress = await api(`/api/struct/frame-stress?case=${encodeURIComponent('恒载')}`)
expect(stress.status === 200 && stress.body?.ok === true, '恢复后 frame-stress?case=恒载 200', `${stress.status}`)

/* 截图：浏览器里重新打开同一工作区（UI 也走 open → restore） */
try {
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`)
  })
  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/state') && response.status() === 200,
    { timeout: 180_000 },
  )
  await page.goto(`${BASE}?workspace=portal-frame`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  })
  await stateLoaded.catch(() => {})
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 180_000 })
  await wait(1200)
  const projectState = page.waitForResponse(
    (response) =>
      response.url().includes('/api/state') &&
      response.status() === 200 &&
      decodeURIComponent(response.url()).includes(WORKSPACE_NAME),
    { timeout: 120_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
  await projectState.catch(() => {})
  await wait(2500)
  const pageText = await page.locator('body').innerText().catch(() => '')
  expect(/恒载/.test(pageText) && /活载/.test(pageText), 'UI 工况树里能看到恒载与活载', pageText.slice(0, 80).replace(/\n/g, ' '))
  // 只检查工况树文字不够：服务端有 run、客户端 store 仍是 null 的话，画布/
  // 结果面板依然显示“尚未求解”（P150 首版就漏了这层）。这里直接读视口 store。
  const restoredStore = await page.evaluate(async () => {
    const module = await import('/plugins/bio-plugin-struct/store.js')
    const store = module.store
    return {
      solution: store.solution !== null,
      cases: (store.solution?.cases ?? []).map((item) => item.name),
      caseName: store.caseName,
    }
  })
  expect(restoredStore.solution === true, 'UI 视口 store 已恢复 solution（不只是服务端有 run）', JSON.stringify(restoredStore))
  expect(
    restoredStore.cases.includes('恒载') && restoredStore.cases.includes('活载'),
    'UI 视口 store 恢复两条工况',
    JSON.stringify(restoredStore.cases),
  )
  await page.screenshot({ path: SCREENSHOT_PATH })
  note(`截图：${SCREENSHOT_PATH}`)
  const unexpectedConsole = consoleErrors.filter(
    (line) => !line.includes('favicon') && !line.includes('Download the React DevTools'),
  )
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.slice(0, 3).join(' | '))
  expect(failedResponses.length === 0, '页面无意外 4xx/5xx', failedResponses.slice(0, 3).join(' | '))
  await browser.close()
  browser = null
} catch (error) {
  note(`浏览器验收失败：${error instanceof Error ? error.message : String(error)}`)
  throw error
}

/* ④ 删除单工况：磁盘重写，重启后只剩未删的工况 */
const remove = await api('/api/struct/case-results', {
  method: 'POST',
  body: jsonBody({ action: 'remove', caseName: '恒载' }),
})
expect(remove.status === 200 && remove.body?.ok === true, '删除工况「恒载」200', `${remove.status}`)
const afterRemove = resultFiles()
expect(afterRemove.length === 1, '删除恒载后结果文件仍在（活载）', `files=${afterRemove.length}`)
expect(afterRemove[0]?.size > 0, '重写后的文件非空', `${afterRemove[0]?.size ?? 0} 字节`)

await stopServer()
await startServer()
const reopenedAfterDelete = await api('/api/struct/open', {
  method: 'POST',
  body: jsonBody({ document, workspace: WORKSPACE_ID }),
})
expect(reopenedAfterDelete.status === 200, '删除后重启并打开项目成功', `${reopenedAfterDelete.status}`)
const afterDeleteState = await api('/api/struct/state')
const afterDeleteCases = casesOf(afterDeleteState.body)
expect(
  afterDeleteCases.includes('活载') && !afterDeleteCases.includes('恒载'),
  '重启后只剩活载（已删工况不复活）',
  `cases=${afterDeleteCases.join(',')}`,
)
expect(
  afterDeleteState.body?.run?.result?.statuses?.['恒载'] === 'not-run',
  '恒载状态为 not-run（删除被持久化）',
  `${afterDeleteState.body?.run?.result?.statuses?.['恒载']}`,
)

/* ⑤ 锁定 → 清空结果（客户端解锁确认删除的服务端语义）→ 解锁 */
const locked = await api('/api/struct/lock', { method: 'POST', body: jsonBody({ locked: true }) })
expect(locked.status === 200 && locked.body?.locked === true, '锁定模型成功', `${locked.status}`)
const clearStarted = Date.now()
const cleared = await api('/api/struct/results/clear', { method: 'POST', body: jsonBody({}) })
const clearMs = Date.now() - clearStarted
expect(cleared.status === 200 && cleared.body?.ok === true, '清空结果 200', `${cleared.status}`)
const lockWhileClear = await api('/api/struct/lock')
expect(lockWhileClear.body?.locked === true, '清空成功后模型锁仍在（随后才由客户端解锁）')
expect(resultFiles().length === 0, '清空结果后磁盘 .bin.gz 已删除', `files=${resultFiles().length}`)
const unlocked = await api('/api/struct/lock', { method: 'POST', body: jsonBody({ locked: false }) })
expect(unlocked.status === 200 && unlocked.body?.locked === false, '解锁成功', `${unlocked.status}`)

await stopServer()
await startServer()
const reopenedAfterClear = await api('/api/struct/open', {
  method: 'POST',
  body: jsonBody({ document, workspace: WORKSPACE_ID }),
})
expect(reopenedAfterClear.status === 200, '清空后重启并打开项目成功', `${reopenedAfterClear.status}`)
const afterClearState = await api('/api/struct/state')
expect(
  afterClearState.body?.run === undefined || afterClearState.body?.run === null,
  '清空后重启无结果（不复活）',
  JSON.stringify(afterClearState.body?.run?.inputHash ?? null),
)

note(
  `清空：${clearMs} ms；最终结果目录 ${resultFiles().length} 个文件；` +
    `保存耗时（求解响应内）恒载 ${solveHeng.elapsed} ms / 活载 ${solveHuo.elapsed} ms`,
)
note(`服务端日志末尾：\n${serverLines.slice(-8).join('\n')}`)
} catch (error) {
  exitCode = 1
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 忽略关闭失败。
  }
  await stopServer()
  const passed = checks.filter((check) => check.pass).length
  note(`\n合计：${passed}/${checks.length} PASS`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\nFAILED:\n${
      checks
        .filter((check) => !check.pass)
        .map((check) => `- ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
        .join('\n') || '（无）'
    }\n`,
    'utf8',
  )
  note(`日志：${LOG_PATH}`)
  process.exit(exitCode === 0 && checks.every((check) => check.pass) ? 0 : 1)
}
