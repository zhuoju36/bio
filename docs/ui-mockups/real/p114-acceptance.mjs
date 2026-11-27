/**
 * P114 真机验收：求解搬进 worker 线程——长任务不阻塞事件循环、可取消、
 * 并发 409 真可观测、无 wasm 时可操作失败。
 *
 * 用法（仓库根目录）：
 *
 *   node docs/ui-mockups/real/p114-acceptance.mjs
 *
 * 脚本自起**两个**演示服务：
 *
 *  - `5179`：正常服务（`FEMRS_MODULE` 指向本机 nodejs 产物）；
 *  - `5169`：**坏内核**服务（`FEMRS_MODULE` 指向不存在的路径）——用来验证
 *    "缺 wasm 时必须给可操作错误"，而不是静默 500 / 一句 Cannot find module。
 *
 * 两个实例各自隔离 `/tmp/p114-*` 数据目录与工作区目录；不碰用户的 `~/.bio`。
 *
 * 验收项（对应任务书 ①–⑤）：
 *
 *  ① 正常求解：流式日志逐条到达、摘要"求解完成"、结果可看、`/api/struct/state`
 *     里登记了这次结果（worker 结果回到主线程工作台）；
 *  ② 大模型（space-truss，9800 构件）求解中点「取消求解」：服务端 terminate
 *     worker、流内 `cancelled`、UI 解除阻塞、日志停止增长、状态显示"已取消"；
 *  ③ 两个并发请求：第一个在算时第二个 `/api/solve` 立即 409 `solve-in-progress`
 *     （P9 之前事件循环被阻塞，这个 409 实际不可观测）；
 *  ④ 求解期间主线程仍能响应 `/api/state`（逐次计时，远小于求解本身）；
 *  ⑤ 坏内核服务：`/api/solve` 503 `wasm-missing`，UI 里给出"缺哪个文件、怎么补"。
 *
 * 截图：p114-01-normal-done.png、p114-02-solving-cancel.png、p114-03-cancelled.png、
 *       p114-04-concurrent-409.png、p114-05-wasm-missing.png
 * 日志：p114-verify-log.txt
 *
 * 说明：p114-04 里那块深色证据面板是**验收脚本注入的**（把真实 409 响应体与
 * `/api/state` 计时显示出来供截图，见 `#p114-evidence`），不是产品 UI。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P114_PORT ?? 5179)
const BAD_PORT = Number(process.env.BIO_P114_BAD_PORT ?? 5169)
const BASE = `http://127.0.0.1:${PORT}/`
const BAD_BASE = `http://127.0.0.1:${BAD_PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p114-verify-log.txt')
const SOLVE_COMMAND = 'struct.analysis.solve'
const STATUS_COMMAND = 'struct.analysis.status'
const CANCEL_BUTTON = '.bio-solve-actions button[data-solve-action="cancel"]'
const CLOSE_BUTTON = '.bio-solve-actions button[data-solve-action="close"]'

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

/**
 * 起一个演示服务。
 *
 * @param {{ port: number, dataDir: string, workspaceDir: string, femrsModule: string }} options
 */
async function startServer(options) {
  rmSync(options.dataDir, { recursive: true, force: true })
  rmSync(options.workspaceDir, { recursive: true, force: true })
  mkdirSync(options.workspaceDir, { recursive: true })
  const lines = []
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(options.port),
      BIO_DATA_DIR: options.dataDir,
      BIO_WORKSPACE_DIR: options.workspaceDir,
      BIO_PROFILE: 'struct',
      FEMRS_MODULE: options.femrsModule,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') lines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') lines.push(`[stderr] ${line}`)
  })

  const base = `http://127.0.0.1:${options.port}/`
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}api/profile`)
      if (response.ok) return { proc, lines, base }
    } catch {
      // 还没起来
    }
    await wait(400)
  }
  throw new Error(`演示服务 60s 内未就绪（:${options.port}）：\n${lines.join('\n')}`)
}

function stopServer(proc) {
  return new Promise((resolvePromise) => {
    if (proc === null || proc.exitCode !== null) return resolvePromise()
    proc.once('exit', () => resolvePromise())
    proc.kill('SIGTERM')
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }, 5_000).unref()
  })
}

/** 打开一个工作区页面，等首屏快照就绪，收集控制台 error 与 4xx/5xx。 */
async function openPage(browser, base, workspace) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`PAGEERROR ${String(error)}`))
  page.on('response', (response) => {
    if (response.status() >= 400) {
      failedResponses.push({ status: response.status(), url: response.url() })
    }
  })
  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/struct/state') && response.status() === 200,
    { timeout: 90_000 },
  )
  await page.goto(`${base}?workspace=${workspace}`, { waitUntil: 'domcontentloaded' })
  await stateLoaded
  await page.waitForSelector(`[data-command="${STATUS_COMMAND}"]`, {
    state: 'attached',
    timeout: 60_000,
  })
  await wait(900)
  return { page, consoleErrors, failedResponses }
}

async function openAnalysisTab(page) {
  await page.locator('.bio-shell-ribbon-tab', { hasText: '分析' }).click()
  await wait(200)
}

async function clickSolve(page) {
  await page.locator(`[data-command="${SOLVE_COMMAND}"]`).click()
}

/** 求解模态的可观测状态（截图断言与证据都读这一份）。 */
async function modalState(page) {
  return page.evaluate(() => {
    const button = (role) =>
      document.querySelector(`.bio-solve-actions button[data-solve-action="${role}"]`)
    const rows = [...document.querySelectorAll('.bio-solve-log-row')]
    return {
      present: document.querySelector('.bio-solve-dialog') !== null,
      summaryClass: document.querySelector('.bio-solve-summary')?.className ?? '',
      summaryText: document.querySelector('.bio-solve-summary')?.textContent ?? '',
      rows: rows.length,
      logText: rows.map((row) => row.textContent).join('\n'),
      progressVisible: (() => {
        const progress = document.querySelector('.bio-solve-progress')
        return progress !== null && progress.hidden !== true
      })(),
      closeDisabled: button('close')?.disabled === true,
      cancelVisible: (() => {
        const cancel = button('cancel')
        return cancel !== null && cancel.hidden !== true && cancel.offsetParent !== null
      })(),
      cancelDisabled: button('cancel')?.disabled === true,
      subtitle: document.querySelector('.bio-solve-subtitle')?.textContent ?? '',
      statusChip:
        document.querySelector('[data-role="solve-status"]')?.textContent ?? '',
      statusChipClass: document.querySelector('[data-role="solve-status"]')?.className ?? '',
      ribbon: document.querySelector('[data-command="struct.analysis.status"]')?.textContent ?? '',
    }
  })
}

async function waitForSummary(page, wantedClass, timeout = 60_000) {
  await page.waitForFunction(
    (className) => {
      const summary = document.querySelector('.bio-solve-summary')
      return summary !== null && summary.className.includes(className)
    },
    wantedClass,
    { timeout },
  )
}

async function waitForRows(page, min, timeout = 60_000) {
  await page.waitForFunction(
    (count) => document.querySelectorAll('.bio-solve-log-row').length >= count,
    min,
    { timeout },
  )
}

/** 发一次求解请求并读回 NDJSON 首行（start），返回 solveId 与继续读流的函数。 */
async function startStreamSolve(base, workspace) {
  const response = await fetch(`${base}api/solve/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
    body: JSON.stringify({ workspace }),
  })
  if (!response.ok) {
    throw new Error(`求解流写头之前就失败了：HTTP ${response.status} ${await response.text()}`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let finished = false
  const lines = []
  /** 读取直到有换行（首行 start）或流结束。 */
  const readSome = async () => {
    const { done, value } = await reader.read()
    if (done) {
      finished = true
      buffer += decoder.decode()
      if (buffer !== '') {
        lines.push(buffer)
        buffer = ''
      }
      return
    }
    buffer += decoder.decode(value, { stream: true })
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      lines.push(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
    }
  }
  while (lines.length === 0 && !finished) await readSome()
  const first = JSON.parse(lines[0] ?? '{}')
  return {
    solveId: typeof first.solveId === 'string' ? first.solveId : '',
    lines,
    /** 一直读到流结束（取消后服务端会 end 流）。 */
    readRest: async () => {
      while (!finished) await readSome()
      return lines
    },
  }
}

/** `/api/state` 计时（求解期间主线程是否仍能响应）。 */
async function timeStateRequest(base) {
  const startedAt = performance.now()
  const response = await fetch(`${base}api/state`)
  await response.arrayBuffer()
  return { ms: performance.now() - startedAt, status: response.status }
}

async function main() {
  if (!FEMRS_MODULE.startsWith('/')) throw new Error('FEMRS_MODULE 必须是绝对路径')
  note(`仓库：${REPO}`)
  note(`正常服务：${BASE}；坏内核服务：${BAD_BASE}`)
  note(`femrs：${FEMRS_MODULE}`)

  const good = await startServer({
    port: PORT,
    dataDir: '/tmp/p114-data',
    workspaceDir: '/tmp/p114-workspace',
    femrsModule: FEMRS_MODULE,
  })
  const bad = await startServer({
    port: BAD_PORT,
    dataDir: '/tmp/p114-data-bad',
    workspaceDir: '/tmp/p114-workspace-bad',
    femrsModule: '/tmp/p114-missing-femrs.js',
  })
  expect(good.proc.exitCode === null, '正常演示服务已启动（:5179）')
  expect(bad.proc.exitCode === null, '坏内核演示服务已启动（:5169，FEMRS_MODULE 指向不存在文件）')

  let browser
  const pageErrors = []
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: true })

    /* ─────────────── ① 正常求解（portal-frame） ─────────────── */
    note('\n── ① 正常求解：worker 执行 + 实时日志 ──')
    const normal = await openPage(browser, BASE, 'portal-frame')
    await openAnalysisTab(normal.page)
    await clickSolve(normal.page)
    await normal.page.waitForSelector('.bio-solve-dialog', { timeout: 30_000 })
    // P7.15：无 warning/error 的常规求解成功后对话框**自动关闭**、切「结果」
    // 页并显示变形。这里等"摘要 is-ok 或对话框已关"，再从状态栏项重开本次
    // 日志继续断言流式日志/摘要（P93 的日志缓存仍在）。
    await normal.page.waitForFunction(
      () => {
        const dialog = document.querySelector('.bio-solve-dialog')
        if (dialog === null) return true
        const summary = document.querySelector('.bio-solve-summary')
        return summary !== null && summary.className.includes('is-ok')
      },
      null,
      { timeout: 120_000 },
    )
    const autoClosed = await normal.page.evaluate(
      () => document.querySelector('.bio-solve-dialog') === null,
    )
    expect(autoClosed, '① 无 warning 求解成功后对话框自动关闭（P7.15）')
    if (autoClosed) {
      // 状态栏项点击 = 重开本次求解日志（activateStatus 的既有语义）。
      await normal.page.locator('[data-command="struct.analysis.status"]').click()
      await normal.page.waitForSelector('.bio-solve-dialog', { timeout: 15_000 })
    }
    await waitForSummary(normal.page, 'is-ok')
    const normalState = await modalState(normal.page)
    expect(normalState.present, '① 求解模态打开')
    expect(normalState.rows >= 5, '① 日志逐条到达（≥5 行）', `实际 ${normalState.rows} 行`)
    expect(normalState.summaryText.includes('求解完成'), '① 摘要显示「求解完成」', normalState.summaryText)
    expect(normalState.progressVisible === false, '① 完成后进度条隐藏')
    expect(normalState.closeDisabled === false, '① 完成后可关闭')
    expect(normalState.logText.includes('开始求解'), '① 日志含「开始求解」')
    expect(normalState.logText.includes('求解完成'), '① 日志含「求解完成」')
    expect(
      normalState.subtitle.includes('femrs'),
      '① 完成后副标题带求解器名（femrs）',
      normalState.subtitle,
    )
    const stateAfterSolve = await (await fetch(`${BASE}api/struct/state`)).json()
    expect(
      stateAfterSolve.run !== undefined && stateAfterSolve.run !== null,
      '① worker 结果已登记进主线程工作台（/api/struct/state.run 非空）',
    )
    expect(stateAfterSolve.stale !== true, '① 登记的结果不过期（inputHash 与当前文档一致）')
    expect(normal.consoleErrors.length === 0, '① 控制台无 error', normal.consoleErrors.join(' | '))
    await normal.page.screenshot({ path: resolve(HERE, 'p114-01-normal-done.png') })
    await normal.page.locator(CLOSE_BUTTON).click()
    await normal.page.close()

    /* ─────────────── ② 大模型求解中取消 ─────────────── */
    note('\n── ② 大模型（space-truss，9800 构件）求解中取消 ──')
    const big = await openPage(browser, BASE, 'space-truss')
    await openAnalysisTab(big.page)
    await clickSolve(big.page)
    await big.page.waitForSelector('.bio-solve-dialog', { timeout: 30_000 })
    // 取消按钮要等首行 solveId；它出现即说明流已开始。
    await big.page.waitForSelector(`${CANCEL_BUTTON}:not([hidden])`, { timeout: 30_000 })
    await waitForRows(big.page, 3)
    const solvingState = await modalState(big.page)
    expect(solvingState.cancelVisible, '② 求解中显示「取消求解」按钮')
    expect(solvingState.cancelDisabled === false, '② 取消按钮可点')
    expect(solvingState.progressVisible, '② 求解中显示不确定进度条')
    expect(solvingState.closeDisabled === true, '② 求解中不能关闭（模态仍在阻塞）')
    expect(solvingState.summaryClass.includes('is-info'), '② 求解中摘要为 info', solvingState.summaryClass)
    await big.page.screenshot({ path: resolve(HERE, 'p114-02-solving-cancel.png') })

    await big.page.locator(CANCEL_BUTTON).click()
    await waitForSummary(big.page, 'is-warn', 30_000)
    const cancelledState = await modalState(big.page)
    const rowsAtCancel = cancelledState.rows
    await wait(1_500)
    const afterCancel = await modalState(big.page)
    expect(cancelledState.summaryText.includes('已取消'), '② 取消后摘要显示「已取消」', cancelledState.summaryText)
    expect(
      cancelledState.statusChip.includes('已取消'),
      '② 状态 chip 显示「已取消」',
      cancelledState.statusChip,
    )
    expect(afterCancel.cancelVisible === false, '② 取消后按钮复位（隐藏/禁用）')
    expect(afterCancel.closeDisabled === false, '② 取消后界面解除阻塞（可关闭）')
    expect(afterCancel.progressVisible === false, '② 取消后进度条停止')
    expect(afterCancel.rows === rowsAtCancel, '② 取消后日志不再增长（worker 已停）', `${rowsAtCancel} → ${afterCancel.rows}`)
    expect(afterCancel.logText.includes('正在取消求解'), '② 日志含「正在取消求解…」')
    expect(afterCancel.logText.includes('求解已取消'), '② 日志含「求解已取消」')
    expect(
      afterCancel.ribbon.includes('已取消'),
      '② 功能区求解状态胶囊显示「已取消」',
      afterCancel.ribbon,
    )
    await big.page.screenshot({ path: resolve(HERE, 'p114-03-cancelled.png') })

    // 取消后 worker 必须已释放：新请求不能还是 409。
    const afterCancelSolve = await fetch(`${BASE}api/solve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace: 'portal-frame' }),
    })
    expect(afterCancelSolve.status === 200, '② 取消后可以立刻重新求解（无遗留 worker）', `HTTP ${afterCancelSolve.status}`)
    await afterCancelSolve.arrayBuffer()
    // 收掉大模型页面：③ 会用一张**新**页面截图，避免②里的 API 求解把页面状态
    // 改成"文档已被替换"（那是验收脚本混用 API 与 UI 的副作用，不是产品问题）。
    await big.page.locator(CLOSE_BUTTON).click().catch(() => {})
    await big.page.close()

    /* ─────────────── ③④ 并发 409 + 主线程响应 ─────────────── */
    note('\n── ③ 两个并发请求：第二个 409；④ 求解期间 /api/state 仍可响应 ──')
    const concurrent = await openPage(browser, BASE, 'space-truss')
    const stream = await startStreamSolve(BASE, 'space-truss')
    expect(stream.solveId !== '', '③ 求解流首行给出 solveId', stream.solveId)

    const second = await fetch(`${BASE}api/solve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace: 'portal-frame' }),
    })
    const secondBody = await second.json()
    expect(second.status === 409, '③ 并发第二个 /api/solve 被拒绝（HTTP 409）', `HTTP ${second.status}`)
    expect(
      secondBody?.error?.code === 'solve-in-progress',
      '③ 409 错误码是稳定标识 solve-in-progress',
      String(secondBody?.error?.code),
    )
    expect(
      typeof secondBody?.error?.message === 'string' && secondBody.error.message.includes('取消求解'),
      '③ 409 文案说明现在可以取消求解（不再说"刷新页面"）',
      String(secondBody?.error?.message).slice(0, 80),
    )
    const streamSecond = await startStreamSolve(BASE, 'space-truss').catch((error) => ({ error }))
    expect(
      streamSecond.error !== undefined,
      '③ 并发的第二个 /api/solve/stream 在写流头前被拒绝（409，不可观测问题已消除）',
    )

    const stateTimes = []
    for (let index = 0; index < 3; index += 1) stateTimes.push(await timeStateRequest(BASE))
    const worstStateMs = Math.max(...stateTimes.map((item) => item.ms))
    expect(
      stateTimes.every((item) => item.status === 200),
      '④ 求解期间 /api/state 全部 200',
      stateTimes.map((item) => `${item.status}@${Math.round(item.ms)}ms`).join(' '),
    )
    expect(
      worstStateMs < 2_000,
      '④ 求解期间主线程仍能响应 /api/state（最慢 < 2s）',
      `最慢 ${Math.round(worstStateMs)} ms`,
    )

    // 截图证据：把真实 409 响应体与 /api/state 计时显示在页面上（脚本注入，非产品 UI）。
    await concurrent.page.evaluate(
      (text) => {
        document.getElementById('p114-evidence')?.remove()
        const panel = document.createElement('div')
        panel.id = 'p114-evidence'
        panel.style.cssText =
          'position:fixed;left:24px;top:150px;z-index:99999;max-width:820px;padding:16px 18px;' +
          'background:#0b1020;color:#e6edf7;border:1px solid #4c8bf5;border-radius:8px;' +
          'font:12px/1.6 ui-monospace,monospace;white-space:pre-wrap;box-shadow:0 8px 30px #0008'
        panel.textContent = text
        document.body.append(panel)
      },
      [
        'P114 并发 / 非阻塞证据（脚本从真实 HTTP 响应抄写，非产品 UI）',
        `POST /api/solve（第 1 个请求在算）  → HTTP ${second.status}`,
        JSON.stringify(secondBody, null, 2),
        '',
        `GET /api/state ×3 计时（worker 求解期间）：${stateTimes
          .map((item) => `${Math.round(item.ms)} ms`)
          .join(' / ')}`,
      ].join('\n'),
    )
    await concurrent.page.screenshot({ path: resolve(HERE, 'p114-04-concurrent-409.png') })

    const cancelledByApi = await fetch(`${BASE}api/solve/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ solveId: stream.solveId }),
    })
    expect(cancelledByApi.status === 200, '③ POST /api/solve/cancel 返回 200', `HTTP ${cancelledByApi.status}`)
    const streamLines = await stream.readRest()
    const streamTypes = streamLines.map((line) => {
      try {
        return JSON.parse(line).type
      } catch {
        return 'bad-json'
      }
    })
    expect(streamTypes.includes('cancelled'), '③ 求解流以 {type:"cancelled"} 结束', streamTypes.join(','))
    expect(streamTypes.includes('result') === false, '③ 取消后不写 result（没有部分结果）')

    const unknownCancel = await fetch(`${BASE}api/solve/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ solveId: 'solve-does-not-exist' }),
    })
    expect(unknownCancel.status === 404, '③ 未知 solveId 的取消返回 404（可操作）', `HTTP ${unknownCancel.status}`)
    const afterApiCancel = await fetch(`${BASE}api/solve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace: 'portal-frame' }),
    })
    expect(afterApiCancel.status === 200, '③ 取消后登记表归零（下一次求解 200）', `HTTP ${afterApiCancel.status}`)
    await afterApiCancel.arrayBuffer()
    expect(
      big.consoleErrors.length === 0 && concurrent.consoleErrors.length === 0,
      '③④ 控制台无 error',
      [...big.consoleErrors, ...concurrent.consoleErrors].join(' | '),
    )
    await concurrent.page.close()

    /* ─────────────── ⑤ 无 wasm 的服务 ─────────────── */
    note('\n── ⑤ 坏内核服务：可操作的 503 / 流内 wasm-missing ──')
    const badSolve = await fetch(`${BAD_BASE}api/solve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace: 'portal-frame' }),
    })
    const badBody = await badSolve.json()
    expect(badSolve.status === 503, '⑤ 缺内核时 /api/solve 返回 503（不是 500）', `HTTP ${badSolve.status}`)
    expect(badBody?.error?.code === 'wasm-missing', '⑤ 错误码 wasm-missing', String(badBody?.error?.code))
    expect(
      typeof badBody?.error?.message === 'string' &&
        badBody.error.message.includes('/tmp/p114-missing-femrs.js'),
      '⑤ 错误消息点名缺的文件',
    )
    expect(
      typeof badBody?.error?.message === 'string' && badBody.error.message.includes('FEMRS_MODULE'),
      '⑤ 错误消息给出补救方式（FEMRS_MODULE / wasm-bindgen）',
    )

    const badPage = await openPage(browser, BAD_BASE, 'portal-frame')
    await openAnalysisTab(badPage.page)
    await clickSolve(badPage.page)
    await badPage.page.waitForSelector('.bio-solve-dialog', { timeout: 30_000 })
    await waitForSummary(badPage.page, 'is-error')
    const badDialog = await modalState(badPage.page)
    expect(badDialog.summaryText.includes('求解失败'), '⑤ UI 摘要显示「求解失败」', badDialog.summaryText)
    expect(
      badDialog.summaryText.includes('FEMRS_MODULE') || badDialog.logText.includes('FEMRS_MODULE'),
      '⑤ UI 里能看到可操作补救说明（FEMRS_MODULE）',
    )
    expect(badDialog.closeDisabled === false, '⑤ 失败后可关闭对话框')
    expect(badDialog.progressVisible === false, '⑤ 失败后进度条停止')
    await badPage.page.screenshot({ path: resolve(HERE, 'p114-05-wasm-missing.png') })
    expect(badPage.consoleErrors.length === 0, '⑤ 控制台无 error（失败经流内 error 行呈现）', badPage.consoleErrors.join(' | '))
    await badPage.page.locator(CLOSE_BUTTON).click().catch(() => {})
    await badPage.page.close()

    pageErrors.push(
      ...normal.consoleErrors,
      ...big.consoleErrors,
      ...concurrent.consoleErrors,
      ...badPage.consoleErrors,
    )
  } finally {
    if (browser !== undefined) await browser.close()
    await stopServer(good.proc)
    await stopServer(bad.proc)
  }

  /* ─────────────── 汇总 ─────────────── */
  expect(pageErrors.length === 0, '控制台 / pageerror 全部为空', pageErrors.join(' | '))
  const failed = checks.filter((check) => check.pass !== true)
  note('\n── 服务端日志（正常服务，尾部 30 行） ──')
  for (const line of good.lines.slice(-30)) note(`  ${line}`)
  note('\n── 服务端日志（坏内核服务，尾部 10 行） ──')
  for (const line of bad.lines.slice(-10)) note(`  ${line}`)

  const passCount = checks.filter((check) => check.pass === true).length
  note(`\n检查项 ${checks.length}：PASS ${passCount}，FAIL ${checks.length - passCount}`)
  note(`截图：p114-01-normal-done.png / p114-02-solving-cancel.png / p114-03-cancelled.png / p114-04-concurrent-409.png / p114-05-wasm-missing.png`)
  if (failed.length > 0) {
    note('失败项：')
    for (const check of failed) note(`  FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = failed.length === 0 && checks.length >= 30 ? 0 : 1
}

await main()
