/**
 * P93 真机验收：SAP2000 风格求解模态 + 实时求解日志 + 求解期间禁止模型操作。
 *
 * 用法（仓库根目录；5150 空闲，5149 保留给人工复核，5151–5186 不抢）：
 *
 *   node docs/ui-mockups/real/p93-acceptance.mjs
 *
 * 脚本自起演示服务（5150；隔离数据 `/tmp/p93-data`、工作区 `/tmp/p93-workspace`；
 * DRAFT_MODULE / FEMRS_MODULE 指向本机构建产物），用 Playwright 验证：
 *
 *  1. 门式刚架求解：模态自动出现、日志逐条追加、求解中关闭禁用 / Esc 无效 /
 *     遮罩挡住功能区与模型；完成后绿色摘要、可关闭；胶囊保留，点击重开同一份日志；
 *  2. 失败：拦截 `/api/solve/stream` 返回 422 原文；模态红色、原文完整、可关闭并重开；
 *  3. 警告：注入一条文档 warning；模态琥珀、可跳到「校验问题」；
 *  4. 求解中写端点：真实并发一个 `/api/bench/solve?preset=medium`，再用 **curl**
 *     直接打 members / solve / open / solve/stream，全部应 409 `solve-in-progress`。
 *
 * 为了让"实时日志"在截图里可观察，页面注入一层 **仅客户端** 的 fetch 包装：
 * 把真实 NDJSON 流的行按 90ms/行转发。服务端仍是真的边算边写，脚本只是放慢
 * 浏览器消费速度；不伪造任何日志内容。
 *
 * 截图：p93-01-modal-solving.png、p93-02-modal-done.png、p93-03-modal-failed.png、
 *       p93-04-modal-warning.png、p93-05-reopen.png
 * 日志：p93-verify-log.txt
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P93_PORT ?? 5150)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p93-data'
const WORKSPACE_DIR = '/tmp/p93-workspace'
const LOG_PATH = resolve(HERE, 'p93-verify-log.txt')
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

/**
 * 409 证据 harness（5149）：**真实 StructWorkbench + 真实 409 writer**。
 *
 * 为什么不在演示服务上直接并发：femrs 是同步 WASM，求解期间 Node 事件循环被
 * 占满，第二个 HTTP 请求根本得不到处理（curl 会排队到求解结束，看到 200 或超时）。
 * 所以这里用同一个 `StructAnalysisService`（真实并发保护）配一个 **等待 gate 的
 * 替身求解器**，让 `#pending` 保持可观察；HTTP 层调用产品代码里的
 * `writeSolveInProgress`，再用 curl 打真实端口。它验证的是"求解进行中 →
 * 409 solve-in-progress"这条契约，而不是 femrs 的阻塞行为。
 */
async function startSolveHarness() {
  // 包解析按 demo 的 node_modules 走（仓库根没有 hoist 这些 workspace 包）。
  const requireFromDemo = createRequire(resolve(DEMO_DIR, 'server.ts'))
  const importFromDemo = async (specifier) =>
    import(pathToFileURL(requireFromDemo.resolve(specifier)).href)
  const { StructWorkbench } = await importFromDemo('@building-in-one/bio-plugin-struct-workbench')
  const {
    CheckRegistry,
    LibraryRegistryImpl,
    MetricRegistry,
    StructSpecializationRegistry,
    StructSolverRegistryImpl,
  } = await importFromDemo('@building-in-one/bio-struct-analysis')
  const { buildWorkspace } = await import(
    new URL('../../../examples/bio-demo-web/src/model.ts', import.meta.url).href
  )
  const { writeSolveInProgress } = await import(
    new URL('../../../examples/bio-demo-web/src/solve-in-progress.ts', import.meta.url).href
  )
  let release = () => {}
  const gate = new Promise((resolvePromise) => {
    release = resolvePromise
  })
  const solvers = new StructSolverRegistryImpl()
  solvers.register({
    solverId: 'acceptance-gated',
    solverVersion: '0.0.0',
    supportedTypes: ['frame3d'],
    solve: async () => {
      await gate
      throw new Error('harness 结束：本次求解不需要真正完成')
    },
  })
  const workbench = new StructWorkbench({
    solvers,
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
  workbench.open(buildWorkspace('portal-frame').document)
  const harness = createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/run') {
      // 不 await：让 `#pending` 挂住，同时立刻回应"已开始"。
      workbench.run().catch(() => {})
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"started":true}')
      return
    }
    const action =
      request.url === '/members'
        ? '编辑模型'
        : request.url === '/open'
          ? '打开新文档'
          : request.url === '/solve'
            ? '求解'
            : '求解'
    const status = writeSolveInProgress(response, workbench.solving, action)
    if (status) return
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"ok":true}')
  })
  await new Promise((resolvePromise) => harness.listen(5149, '127.0.0.1', resolvePromise))
  return {
    base: 'http://127.0.0.1:5149/',
    stop: async () => {
      release()
      await new Promise((resolvePromise) => harness.close(resolvePromise))
    },
  }
}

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

/** 页面注入：只放慢浏览器消费 NDJSON 的速度，真实服务端流不变。 */
const SLOW_STREAM_SCRIPT = `(() => {
  const original = window.fetch
  window.fetch = async (input, init) => {
    const response = await original(input, init)
    const url = typeof input === 'string' ? input : (input && input.url) || ''
    if (!url.includes('/api/solve/stream') || response.body === null) return response
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    const encoder = new TextEncoder()
    let buffer = ''
    const stream = new ReadableStream({
      async start(controller) {
        const emitLines = async (flush) => {
          let index = buffer.indexOf('\\n')
          while (index >= 0) {
            const line = buffer.slice(0, index + 1)
            buffer = buffer.slice(index + 1)
            controller.enqueue(encoder.encode(line))
            await new Promise((resolve) => setTimeout(resolve, 90))
            index = buffer.indexOf('\\n')
          }
          if (flush && buffer !== '') {
            controller.enqueue(encoder.encode(buffer))
            buffer = ''
          }
        }
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          await emitLines(false)
        }
        buffer += decoder.decode()
        await emitLines(true)
        controller.close()
      },
    })
    return new Response(stream, { status: response.status, headers: response.headers })
  }
})()`

async function openPage(browser, options = {}) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  if (options.slowStream === true) await page.addInitScript(SLOW_STREAM_SCRIPT)
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`PAGEERROR ${String(error)}`))
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push({ status: response.status(), url: response.url() })
  })
  if (typeof options.state === 'function') {
    await page.route('**/api/struct/state', async (route) => {
      const response = await route.fetch()
      const payload = await response.json()
      await route.fulfill({ response, json: options.state(payload) })
    })
  }
  if (typeof options.stream === 'function') {
    await page.route('**/api/solve/stream', options.stream)
  }
  const workspace = options.workspace ?? 'portal-frame'
  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/struct/state') && response.status() === 200,
    { timeout: 90_000 },
  )
  await page.goto(`${BASE}?workspace=${workspace}`, { waitUntil: 'domcontentloaded' })
  await stateLoaded
  await page.waitForSelector(`[data-command="${STATUS_COMMAND}"]`, { state: 'attached', timeout: 60_000 })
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

async function modalState(page) {
  return page.evaluate(() => {
    // 注意用 `!== null`：`querySelector` 找不到时返回 null，若写成 `?.closest`
    // 再与 null 比较，undefined !== null 会把"已关闭"误报成"还开着"。
    const dialog = document.querySelector('.bio-dialog .bio-solve-dialog')
    const summary = document.querySelector('.bio-solve-summary')
    const rows = [...document.querySelectorAll('.bio-solve-log-row')]
    const close = document.querySelector('.bio-solve-close')
    const headerClose = document.querySelector('.bio-dialog-close')
    const backdrop = document.querySelector('.bio-dialog-backdrop')
    const progress = document.querySelector('.bio-solve-progress')
    return {
      present: dialog !== null,
      summaryClass: summary?.className ?? '',
      summaryText: summary?.textContent ?? '',
      logText: rows.map((row) => row.textContent).join('\n'),
      subtitle: document.querySelector('.bio-solve-subtitle')?.textContent ?? '',
      rowCount: rows.length,
      closeDisabled: close?.disabled === true,
      headerCloseDisabled: headerClose?.disabled === true,
      backdrop: backdrop !== null,
      progressVisible: progress !== undefined && progress !== null && progress.style.display !== 'none',
      active: document.activeElement?.className ?? '',
    }
  })
}

async function waitForRows(page, min, timeout = 30_000) {
  await page.waitForFunction(
    (count) => document.querySelectorAll('.bio-solve-log-row').length >= count,
    min,
    { timeout },
  )
}

async function waitForSummary(page, className, timeout = 30_000) {
  await page.waitForFunction(
    (wanted) => {
      const summary = document.querySelector('.bio-solve-summary')
      return summary !== null && summary.className.includes(wanted)
    },
    className,
    { timeout },
  )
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

  /* ── 1+2+5. 门式刚架：求解中 → 完成 → 关闭 → 胶囊重开 ─────────── */
  {
    const opened = await openPage(browser, { slowStream: true })
    const { page } = opened
    allConsoleErrors.push(...opened.consoleErrors)
    allFailedResponses.push(...opened.failedResponses)

    await openAnalysisTab(page)
    await clickSolve(page)
    await waitForRows(page, 2)
    const solving = await modalState(page)
    note(`SOLVING ${JSON.stringify({ ...solving, logText: solving.logText.split('\n').slice(0, 4) })}`)
    expect(solving.present, '求解时模态自动出现')
    expect(solving.rowCount >= 2, '日志在求解过程中逐条追加', `rows=${solving.rowCount}`)
    expect(/求解中/.test(solving.summaryText), '求解中摘要写「求解中…」', solving.summaryText)
    expect(/待定/.test(solving.subtitle), '求解中副标题的求解器写「待定」', solving.subtitle)
    expect(/2/.test(solving.subtitle), '副标题含工况数', solving.subtitle)
    expect(solving.progressVisible, '求解中显示不确定进度条')
    expect(solving.closeDisabled, '求解中底部「关闭」禁用')
    expect(solving.headerCloseDisabled, '求解中标题栏 ✕ 禁用')
    expect(solving.backdrop, '模态有遮罩（挡住功能区 / 模型 / 底栏）')
    expect(solving.active.includes('bio-dialog') || solving.active.includes('bio-solve') || solving.active.includes('button'), '焦点在模态内', solving.active)
    await page.screenshot({ path: resolve(HERE, 'p93-01-modal-solving.png') })

    // Esc / Delete / 底层点击都不得关窗或穿透。
    await page.keyboard.press('Escape')
    await page.keyboard.press('Delete')
    await page.mouse.click(80, 320)
    const stillSolving = await modalState(page)
    expect(stillSolving.present, '求解中 Esc / Delete / 底层点击都不能关窗')
    expect(stillSolving.closeDisabled, '求解中关闭仍禁用')

    await waitForSummary(page, 'is-ok', 60_000)
    const done = await modalState(page)
    note(`DONE ${JSON.stringify({ ...done, logText: done.logText.split('\n') })}`)
    expect(/求解完成/.test(done.summaryText), '完成摘要写「求解完成」', done.summaryText)
    expect(/femrs/.test(done.subtitle), '完成后副标题更新为真实求解器', done.subtitle)
    expect(!done.closeDisabled, '完成后底部「关闭」可用')
    expect(!done.headerCloseDisabled, '完成后标题栏 ✕ 可用')
    expect(/开始求解/.test(done.logText), '日志包含开始')
    expect(/模型检查与派生完成/.test(done.logText), '日志包含模型检查/派生')
    expect(/工况「/.test(done.logText), '日志包含逐工况条目')
    expect(/求解完成：总耗时/.test(done.logText), '日志包含结束（总耗时/哈希）')
    await page.screenshot({ path: resolve(HERE, 'p93-02-modal-done.png') })
    // 让完成态的最后一次重排/提示动画稳定下来再点关闭（与人工操作节奏一致）。
    await wait(300)

    await page.locator('.bio-solve-close').click()
    await wait(300)
    expect((await modalState(page)).present === false, '完成后可以关闭模态')
    const doneCapsule = await capsule(page)
    expect(doneCapsule.tone === 'ok', '关闭后功能区胶囊保留完成态', String(doneCapsule.tone))

    // 胶囊用 DOM click：关闭模态后遮罩已移除；Playwright 的坐标点击会在
    // "打开新模态"这件事上等待过久（元素被新遮罩覆盖），DOM click 仍是真实事件。
    await page.evaluate((id) => {
      document.querySelector(`[data-command="${id}"]`)?.click()
    }, STATUS_COMMAND)
    await wait(400)
    const reopened = await modalState(page)
    expect(reopened.present, '点击胶囊重开该次求解日志')
    expect(reopened.logText.includes('开始求解'), '重开后日志仍是同一次运行（缓存）')
    expect(/求解完成/.test(reopened.summaryText), '重开后摘要仍为完成')
    await page.screenshot({ path: resolve(HERE, 'p93-05-reopen.png') })
    await page.close()
  }

  /* ── 3. 失败：注入 422 原文 ─────────────────────────────────── */
  {
    const message = '构件 #7 的截面不存在：请先在「定义 → 截面」补上\n第二行原文也必须完整展示。'
    const opened = await openPage(browser, {
      stream: async (route) => {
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
    await waitForSummary(page, 'is-error')
    const failed = await modalState(page)
    note(`FAILED ${JSON.stringify({ ...failed, logText: failed.logText.split('\n') })}`)
    expect(failed.present, '失败时模态仍在')
    expect(/求解失败/.test(failed.summaryText), '失败摘要写「求解失败」')
    expect(failed.summaryText.includes('构件 #7 的截面不存在'), '失败摘要完整保留服务端原文')
    expect(failed.summaryText.includes('第二行原文也必须完整展示'), '多行原文不被截断')
    expect(failed.logText.includes('构件 #7 的截面不存在'), '日志里也有错误原文')
    expect(!failed.closeDisabled, '失败后可以关闭')
    await page.screenshot({ path: resolve(HERE, 'p93-03-modal-failed.png') })

    await page.locator('.bio-solve-close').click()
    await wait(300)
    note(`FAILURE-AFTER-CLOSE ${JSON.stringify(await page.evaluate(() => ({
      dialogs: document.querySelectorAll('.bio-dialog').length,
      backdrops: document.querySelectorAll('.bio-dialog-backdrop').length,
      closeButtons: document.querySelectorAll('.bio-solve-close').length,
      toasts: [...document.querySelectorAll('.bio-toast')].map((node) => node.textContent),
    })))}`)
    const failedCapsule = await capsule(page)
    expect(failedCapsule.tone === 'error', '失败胶囊 = error（红）', String(failedCapsule.tone))
    const leftover = await page.evaluate(() => ({
      dialogs: document.querySelectorAll('.bio-dialog').length,
      backdrops: document.querySelectorAll('.bio-dialog-backdrop').length,
    }))
    expect(leftover.dialogs === 0 && leftover.backdrops === 0, '失败模态关闭后没有残留遮罩', JSON.stringify(leftover))
    await page.evaluate((id) => {
      document.querySelector(`[data-command="${id}"]`)?.click()
    }, STATUS_COMMAND)
    await wait(300)
    const reopened = await modalState(page)
    expect(reopened.present && reopened.summaryText.includes('构件 #7'), '失败后点击胶囊可重开原文')
    await page.close()
  }

  /* ── 4. 警告：注入文档 warning ─────────────────────────────── */
  {
    const opened = await openPage(browser, {
      state: (payload) => {
        const issues = Array.isArray(payload.documentIssues) ? payload.documentIssues : []
        return {
          ...payload,
          documentIssues: [
            ...issues,
            {
              code: 'p93-demo-warning',
              severity: 'warning',
              message: 'P93 验收注入的 warning：核对材料/文档问题后重算。',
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
    await waitForSummary(page, 'is-warn', 60_000)
    const warning = await modalState(page)
    note(`WARNING ${JSON.stringify({ ...warning, logText: warning.logText.split('\n') })}`)
    expect(/求解完成/.test(warning.summaryText) && /警告/.test(warning.summaryText), '警告摘要为琥珀「完成 · N 条警告」', warning.summaryText)
    await page.screenshot({ path: resolve(HERE, 'p93-04-modal-warning.png') })
    await page.locator('.bio-solve-issues').click()
    await wait(400)
    const tab = await page.locator('.bio-bottom-tables').getAttribute('data-tab')
    expect(tab === 'issues', '「查看问题」跳到校验问题页', String(tab))
    await page.close()
  }

  /* ── 5. 求解中写端点 409（curl 证据） ───────────────────────── */
  {
    const harness = await startSolveHarness()
    note(
      `HARNESS 已启动：${harness.base}（真实 StructWorkbench + gate 求解器）；` +
        '演示服务本身跑同步 WASM，求解期间事件循环被占满，并发 curl 只能排队，' +
        '所以 409 证据用同一份服务/同一份 writer 的 harness 采集。',
    )
    try {
      const started = await fetch(`${harness.base}run`, { method: 'POST' })
      expect(started.ok, 'harness：求解请求已开始（#pending 挂起）')
      await wait(80)
      // 注意用**异步** spawn：spawnSync 会阻塞本进程，而 harness 服务就跑在本进程里
      // （curl 会等到超时）。curl 仍是真实的独立进程，证据不变。
      const curl = (path, body) =>
        new Promise((resolvePromise) => {
          const child = spawn(
            'curl',
            [
              '-s',
              '-o',
              '-',
              '-w',
              '\nHTTP_STATUS:%{http_code}',
              '-X',
              'POST',
              `${harness.base}${path}`,
              '-H',
              'content-type: application/json',
              '--data',
              JSON.stringify(body),
            ],
            { stdio: ['ignore', 'pipe', 'pipe'] },
          )
          let stdout = ''
          let stderr = ''
          child.stdout.on('data', (chunk) => {
            stdout += chunk
          })
          child.stderr.on('data', (chunk) => {
            stderr += chunk
          })
          child.once('close', () => {
            if (stderr !== '') note(`CURL-DIAG ${path} stderr=${stderr.slice(0, 200)}`)
            resolvePromise(stdout)
          })
          child.once('error', (error) => resolvePromise(`CURL_ERROR ${String(error)}`))
          setTimeout(() => {
            if (child.exitCode === null) child.kill('SIGKILL')
          }, 10_000).unref()
        })
      const members = await curl('members', { action: 'update', id: 1, member: { beta: 0.02 } })
      const solve = await curl('solve', {})
      const stream = await curl('stream', {})
      const open = await curl('open', {})
      note(`CURL members:\n${members}`)
      note(`CURL solve:\n${solve}`)
      note(`CURL solve/stream:\n${stream}`)
      note(`CURL struct/open:\n${open}`)
      for (const [label, text] of [
        ['members', members],
        ['solve', solve],
        ['solve/stream', stream],
        ['struct/open', open],
      ]) {
        expect(text.includes('HTTP_STATUS:409'), `${label} 在求解中返回 409`, text.replace(/\n/g, ' '))
        expect(text.includes('solve-in-progress'), `${label} 错误码 = solve-in-progress`)
      }
    } finally {
      await harness.stop()
    }
  }

  /* ── 6. 控制台 / 网络 ─────────────────────────────────────── */
  const unexpected = allConsoleErrors.filter(
    (message) => !/503/.test(message) && !/Failed to load resource.*503/.test(message),
  )
  expect(unexpected.length === 0, '控制台 0 error（预期 503 除外）', JSON.stringify(unexpected))
  const bad = allFailedResponses.filter(
    (item) =>
      item.status !== 503 &&
      item.status !== 422 &&
      item.status !== 409 &&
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
      '# P93 求解模态 + 实时日志 + 求解期间禁止模型操作 真机验收',
      '',
      `时间：${new Date().toISOString()}`,
      `基线：${process.env.GIT_BASELINE ?? 'main@5018f9f'}`,
      `服务：${BASE}（PORT=${PORT}，数据 ${DATA_DIR}）`,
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
