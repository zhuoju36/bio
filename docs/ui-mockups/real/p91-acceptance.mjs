/**
 * P91 真机验收：求解状态收窄为**功能区唯一胶囊**。
 *
 * 用法（仓库根目录，先确认 **5152** 空闲；5153–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p91-acceptance.mjs
 *
 * 脚本自起演示服务（5152，隔离数据 `/tmp/p91-data`、工作区
 * `/tmp/p91-workspace`；DRAFT_MODULE / FEMRS_MODULE 指向本机构建产物），
 * 用 Playwright 逐态验证：
 *
 *  1. 求解中：胶囊 = info/蓝，标题「求解中…」，带不确定进度（不伪造百分比）；
 *  2. 完成：胶囊 = ok/绿，标题「✓ 求解完成 · 用时」；点击打开结果面板；
 *  3. 失败：拦截 `/api/solve` 返回服务端 422 原文（不动后端），胶囊 = error/红，
 *     标题「✕ 求解失败」；点击打开结果面板并定位错误原文；约 4.5s 后 toast 已消失但
 *     胶囊仍在（无重复 banner / 底栏状态条）；
 *  4. 警告：拦截 `/api/struct/state` 注入一条 warning（不动后端），胶囊 = warn/琥珀，
 *     标题「⚠ N 条警告」；点击打开底栏「校验问题」；
 *  5. 过期：正常求解后通过真实 `/api/struct/members` 编辑模型，胶囊立即 = muted/灰，
 *     标题「结果已过期」，不展示旧耗时。
 *
 * 截图：p91-01-solving.png、p91-02-done.png、p91-03-failed.png、
 *       p91-04-warning.png、p91-05-stale.png
 * 日志：p91-verify-log.txt
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P91_PORT ?? 5152)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p91-data'
const WORKSPACE_DIR = '/tmp/p91-workspace'
const LOG_PATH = resolve(HERE, 'p91-verify-log.txt')
const STATUS_COMMAND = 'struct.analysis.status'
const SOLVE_COMMAND = 'struct.analysis.solve'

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

async function startServer() {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  const serverLines = []
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_PROFILE: 'struct',
      DRAFT_MODULE,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
  })

  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}api/profile`)
      if (response.ok) return { proc, serverLines }
    } catch {
      // 还没起来
    }
    await wait(400)
  }
  throw new Error(`演示服务 60s 内未就绪：\n${serverLines.join('\n')}`)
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

/** 打开一个结构工作区页面；`routes` 里可挂 /api/struct/state 或 /api/solve 拦截。 */
async function openPage(browser, routes = {}) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`PAGEERROR ${String(error)}`))
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push({ status: response.status(), url: response.url() })
  })

  if (typeof routes.state === 'function') {
    await page.route('**/api/struct/state', async (route) => {
      const response = await route.fetch()
      const payload = await response.json()
      await route.fulfill({ response, json: routes.state(payload) })
    })
  }
  if (typeof routes.solve === 'function') {
    await page.route('**/api/solve', routes.solve)
  }

  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/struct/state') && response.status() === 200,
    { timeout: 90_000 },
  )
  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'domcontentloaded' })
  await stateLoaded
  await page.waitForSelector(`[data-command="${STATUS_COMMAND}"]`, { state: 'attached', timeout: 60_000 })
  await wait(900)
  return { page, consoleErrors, failedResponses }
}

async function capsule(page) {
  return page.evaluate((id) => {
    const button = document.querySelector(`[data-command="${id}"]`)
    if (button === null) return null
    return {
      title: button.title,
      text: button.textContent,
      tone: button.dataset.tone ?? null,
      disabled: button.getAttribute('aria-disabled') === 'true',
    }
  }, STATUS_COMMAND)
}

async function openAnalysisTab(page) {
  await page.locator('.bio-shell-ribbon-tab', { hasText: '分析' }).click()
  await wait(200)
}

async function clickSolve(page) {
  await page.locator(`[data-command="${SOLVE_COMMAND}"]`).click()
}

async function waitForTone(page, tone, timeout = 30_000) {
  await page.waitForFunction(
    ({ id, wanted }) => {
      const button = document.querySelector(`[data-command="${id}"]`)
      return button?.dataset.tone === wanted
    },
    { id: STATUS_COMMAND, wanted: tone },
    { timeout },
  )
}

async function clickStatus(page) {
  await page.locator(`[data-command="${STATUS_COMMAND}"]`).click()
}

let server = null
let browser = null
const allConsoleErrors = []
const allFailedResponses = []

try {
  const started = await startServer()
  server = started.proc
  note(`SERVER 已启动：${BASE}（struct，数据 ${DATA_DIR}）`)

  browser = await chromium.launch({ executablePath: CHROME, headless: true })

  /* ── 1+2. 求解中 / 完成 ─────────────────────────────────── */
  {
    let releaseSolve
    const gate = new Promise((resolvePromise) => {
      releaseSolve = resolvePromise
    })
    const opened = await openPage(browser, {
      solve: async (route) => {
        await gate
        await route.continue()
      },
    })
    const { page } = opened
    allConsoleErrors.push(...opened.consoleErrors)
    allFailedResponses.push(...opened.failedResponses)

    await openAnalysisTab(page)
    await clickSolve(page)
    await waitForTone(page, 'info')
    const solving = await capsule(page)
    note(`SOLVING ${JSON.stringify(solving)}`)
    expect(solving.tone === 'info', '求解中胶囊 = info（蓝）', String(solving.tone))
    expect(/求解中/.test(solving.text), '求解中按钮文字写「求解中…」', solving.text)
    await page.screenshot({ path: resolve(HERE, 'p91-01-solving.png') })
    releaseSolve()

    await waitForTone(page, 'ok')
    const done = await capsule(page)
    note(`DONE ${JSON.stringify(done)}`)
    expect(done.tone === 'ok', '完成后胶囊 = ok（绿）', String(done.tone))
    expect(/✓ 求解完成/.test(done.title), '完成标题带 ✓ 与用时', done.title)
    expect(/\d/.test(done.title), '完成标题含实际用时数字', done.title)
    await page.screenshot({ path: resolve(HERE, 'p91-02-done.png') })

    await clickStatus(page)
    await page.waitForSelector('.bio-results', { timeout: 10_000 })
    expect(true, '完成后点胶囊打开结果面板')
    await page.close()
  }

  /* ── 3. 失败（服务端 422 原文） ─────────────────────────── */
  {
    const message = '构件 #7 的截面不存在：请先在「定义 → 截面」补上'
    const opened = await openPage(browser, {
      solve: async (route) => {
        await route.fulfill({
          status: 422,
          contentType: 'application/json',
          body: JSON.stringify({ error: message }),
        })
      },
    })
    const { page } = opened
    allConsoleErrors.push(...opened.consoleErrors)
    allFailedResponses.push(...opened.failedResponses)

    await openAnalysisTab(page)
    await clickSolve(page)
    await waitForTone(page, 'error')
    const failed = await capsule(page)
    note(`FAILED ${JSON.stringify(failed)}`)
    expect(failed.tone === 'error', '失败胶囊 = error（红）', String(failed.tone))
    expect(/✕ 求解失败/.test(failed.title), '失败标题写「✕ 求解失败」', failed.title)

    // P160：平台 toast hold 4200 + fade 240；等待要覆盖完整生命周期。
    await wait(4_600)
    expect((await page.locator('.bio-toast').count()) === 0, '4.6s 后 toast 已消失')
    const still = await capsule(page)
    expect(still.tone === 'error', 'toast 消失后失败胶囊仍在', String(still.tone))

    await clickStatus(page)
    await page.waitForSelector('.bio-results', { timeout: 10_000 })
    const errorText = await page.locator('.bio-result-solve-error').first().textContent()
    expect(
      typeof errorText === 'string' && errorText.includes(message),
      '点胶囊后结果面板显示服务端原文（不改写）',
      errorText ?? '',
    )
    await page.screenshot({ path: resolve(HERE, 'p91-03-failed.png') })
    await page.close()
  }

  /* ── 4. 警告（注入一条 warning） ─────────────────────────── */
  {
    const opened = await openPage(browser, {
      state: (payload) => {
        const issues = Array.isArray(payload.documentIssues) ? payload.documentIssues : []
        return {
          ...payload,
          documentIssues: [
            ...issues,
            {
              code: 'p91-demo-warning',
              severity: 'warning',
              message: 'P91 验收注入的 warning：核对材料/文档问题后重算。',
            },
          ],
        }
      },
    })
    const { page } = opened
    allConsoleErrors.push(...opened.consoleErrors)
    allFailedResponses.push(...opened.failedResponses)

    await openAnalysisTab(page)
    await clickSolve(page)
    await waitForTone(page, 'warn')
    const warning = await capsule(page)
    note(`WARNING ${JSON.stringify(warning)}`)
    expect(warning.tone === 'warn', '警告胶囊 = warn（琥珀）', String(warning.tone))
    expect(/⚠ \d+ 条警告/.test(warning.title), '警告标题写「⚠ N 条警告」', warning.title)
    await page.screenshot({ path: resolve(HERE, 'p91-04-warning.png') })

    await clickStatus(page)
    await page.waitForSelector('.bio-bottom-tables', { timeout: 10_000 })
    const tab = await page.locator('.bio-bottom-tables').getAttribute('data-tab')
    expect(tab === 'issues', '警告胶囊点击后底栏切到「校验问题」', String(tab))
    await page.close()
  }

  /* ── 5. 过期（真实编辑模型） ─────────────────────────────── */
  {
    const opened = await openPage(browser)
    const { page } = opened
    allConsoleErrors.push(...opened.consoleErrors)
    allFailedResponses.push(...opened.failedResponses)

    await openAnalysisTab(page)
    await clickSolve(page)
    await waitForTone(page, 'ok')

    const edited = await page.evaluate(async () => {
      const response = await fetch('/api/struct/members', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'update', id: 1, member: { beta: 0.05 } }),
      })
      return { status: response.status, body: await response.json().catch(() => null) }
    })
    note(`EDIT /api/struct/members → HTTP ${edited.status}`)
    expect(edited.status === 200 && edited.body?.ok !== false, '编辑接口接受了构件 1 的 beta 补丁')

    await waitForTone(page, 'muted', 20_000)
    const stale = await capsule(page)
    note(`STALE ${JSON.stringify(stale)}`)
    expect(stale.tone === 'muted', '过期胶囊 = muted（灰）', String(stale.tone))
    expect(/结果已过期/.test(stale.title), '过期标题写「结果已过期」', stale.title)
    expect(!/ms/.test(stale.title), '过期标题不展示旧耗时', stale.title)
    await page.screenshot({ path: resolve(HERE, 'p91-05-stale.png') })
    await page.close()
  }

  /* ── 6. 控制台与网络 ─────────────────────────────────────── */
  const unexpected = allConsoleErrors.filter(
    (message) => !/503/.test(message) && !/Failed to load resource.*503/.test(message),
  )
  expect(unexpected.length === 0, '控制台 0 error（预期 503 除外）', JSON.stringify(unexpected))
  const bad = allFailedResponses.filter(
    (item) =>
      item.status !== 503 &&
      item.status !== 422 &&
      !item.url.includes('/api/solve'),
  )
  expect(bad.length === 0, '没有预期外的 4xx/5xx', JSON.stringify(bad))
} catch (error) {
  note(`FAIL 验收脚本异常：${error instanceof Error ? error.stack : String(error)}`)
  checks.push({ label: '验收脚本异常', pass: false, detail: String(error) })
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) await stopServer(server)
  const passed = checks.filter((item) => item.pass).length
  note(`SUMMARY ${passed}/${checks.length} checks passed`)
  writeFileSync(
    LOG_PATH,
    [
      '# P91 求解状态胶囊真机验收',
      '',
      `时间：${new Date().toISOString()}`,
      `基线：${process.env.GIT_BASELINE ?? 'main@862401c'}`,
      '',
      ...log,
      '',
      ...checks.map(
        (item) => `${item.pass ? 'PASS' : 'FAIL'} ${item.label}${item.detail ? `：${item.detail}` : ''}`,
      ),
      '',
    ].join('\n'),
  )
  if (passed !== checks.length) process.exitCode = 1
}
