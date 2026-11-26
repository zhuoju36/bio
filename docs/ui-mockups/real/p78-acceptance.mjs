/**
 * P78 真机验收：模型锁 + 轴网生成的 Proxy 不变量 bug。
 *
 * 用法（仓库根目录）：
 *
 *   node docs/ui-mockups/real/p78-acceptance.mjs
 *
 * 脚本自己起演示服务（端口 5167，隔离数据目录 `/tmp/bio-p78-data`），用
 * Playwright Chromium 真机打开默认的门式刚架：
 *
 *  - 未锁定点「轴网生成」：对话框必须打开（旧实现读 `source.generate` 时抛
 *    `'get' on proxy: property 'generate' is a read-only and non-configurable
 *    data property ...`，命令直接失败）；
 *  - 对话框开着时点「锁定模型」：窗口不关（生成对话框是非模态的），截
 *    `p78-01-locked-grid-dialog.png`；
 *  - 锁定态点对话框里的「生成」：被 `withModelLock` 兜底闸门拦住，底部给出
 *    可操作原因，且不发出 `POST /api/struct/generate`；
 *  - 关闭窗口、在锁定态点功能区「轴网生成」：按现有锁定语义在入口提示，
 *    不打开窗口（点击按钮不是"把界面弄坏"，而是给一句可读原因）；
 *  - 解锁后再点「轴网生成」：对话框再次打开，截
 *    `p78-02-unlocked-grid.png`；
 *  - 全流程控制台 0 error，尤其不能出现 Proxy 不变量 TypeError。
 *
 * 截图：p78-01-locked-grid-dialog.png、p78-02-unlocked-grid.png
 * 日志：p78-verify-log.txt（本脚本写）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P78_PORT ?? 5167)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/bio-p78-data'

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

/* ─────────────────────────── 起演示服务 ─────────────────────────── */

mkdirSync(DATA_DIR, { recursive: true })

// 端口 5167 是本次验收专用；被占用时不抢别人的进程（5168–5186 是并行任务），
// 直接失败并让人处理。
try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：请先按 PID 停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: REPO,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据目录 ${DATA_DIR}）`)

let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`演示服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

let browser = null
let failed = null

try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 2,
  })
  const page = await context.newPage()

  /* ─────────────────────────── 网络 / 控制台 ─────────────────────────── */

  const requests = []
  const generateRequests = []
  const previewRequests = []
  page.on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(BASE)) return
    requests.push({ method: request.method(), url: url.replace(BASE, '/') })
    if (request.method() !== 'POST') return
    if (url.includes('/api/struct/generate')) generateRequests.push(url)
    if (url.includes('/api/struct/preview-generate')) previewRequests.push(url)
  })
  const previewResponses = []
  page.on('response', (response) => {
    const url = response.url()
    if (url.startsWith(BASE) && url.includes('/api/struct/preview-generate')) {
      previewResponses.push(response.status())
    }
  })

  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))

  /* ───────────────────────────── 工具 ───────────────────────────── */

  const raf2 = () =>
    page.evaluate(
      () =>
        new Promise((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
        }),
    )

  const statusText = () =>
    page.evaluate(() => {
      const node = document.querySelector('.bio-status-text') ?? document.querySelector('.bio-status')
      return node?.textContent?.trim() ?? ''
    })

  const toastTexts = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.bio-toast')].map((node) => node.textContent?.trim() ?? ''),
    )

  const lockButtonText = () =>
    page.evaluate(() => {
      const node = document.querySelector('button[data-command="struct.model.toggle-lock"]')
      return node?.textContent?.trim() ?? ''
    })

  const world = () =>
    page.evaluate(() => {
      const dialog = document.querySelector('.bio-dialog .gen-root')
      const title = document.querySelector('.bio-dialog .bio-dialog-title')
      const footerError = document.querySelector('.bio-dialog .gen-footer-error')
      return {
        gridDialogOpen: dialog !== null,
        dialogTitle: title?.textContent?.trim() ?? '',
        footerError: footerError?.textContent?.trim() ?? '',
      }
    })

  async function clickCommand(commandId) {
    return page.evaluate((id) => {
      const button = document.querySelector(`button[data-command="${id}"]`)
      if (button === null) throw new Error(`找不到命令按钮 ${id}`)
      button.click()
      return button.textContent?.trim() ?? ''
    }, commandId)
  }

  async function clickTab(tab) {
    await page.evaluate((tabId) => {
      const button = document.querySelector(`.bio-shell-ribbon-tab[data-tab="${tabId}"]`)
      if (button === null) throw new Error(`找不到功能区选项卡 ${tabId}`)
      button.click()
    }, tab)
    await raf2()
  }

  async function clickInDialog(selector) {
    await page.evaluate((target) => {
      const button = document.querySelector(target)
      if (button === null) throw new Error(`找不到对话框控件 ${target}`)
      button.click()
    }, selector)
  }

  async function waitDialog(open, timeout = 30_000) {
    await page.waitForFunction(
      (expected) => (document.querySelector('.bio-dialog .gen-root') !== null) === expected,
      open,
      { timeout, polling: 100 },
    )
  }

  /**
   * 等启动阶段的错误 toast 自己消失，避免截图里混进与本 bug 无关的告警
   * （演示 profile 的 `bio-plugin-cad` 装配失败会留一条红色 toast）。
   * 锁定提示是 info 级，不受影响。
   */
  async function waitForNoErrorToasts(timeout = 12_000) {
    try {
      await page.waitForFunction(
        () => document.querySelectorAll('.bio-toast-error').length === 0,
        null,
        { timeout, polling: 100 },
      )
    } catch {
      // 有持续错误 toast 也不阻断验收：控制台错误在最后统一断言。
    }
  }

  /* ───────────────────────── 打开门式刚架 ───────────────────────── */

  await page.goto(BASE, { waitUntil: 'load', timeout: 240_000 })
  await page.waitForFunction(
    () => {
      // 不绑定分组 key / 文案：P2 会把 members→frames、slabs→surfaces。
      // 组头的计数徽标仍是最可靠的“树已就绪”信号。
      const header = [...document.querySelectorAll('.bio-tree-group-header')].find((row) =>
        (row.textContent ?? '').includes('4'),
      )
      const hud = document.querySelector('.bio-viewport-hud')
      return (
        header !== undefined &&
        hud !== null &&
        hud.textContent.includes('原始构架') &&
        !hud.textContent.includes('正在加载模型')
      )
    },
    null,
    { timeout: 240_000, polling: 100 },
  )
  await raf2()
  await clickTab('model')
  await page.waitForFunction(
    () => document.querySelector('button[data-command="struct.model.grid"]') !== null,
    null,
    { timeout: 30_000, polling: 100 },
  )
  expect(true, '门式刚架打开（4 构件）且「模型」页命令已注册')
  const initialStatus = await statusText()
  expect(!initialStatus.includes('模型已锁定'), '首屏未锁定（未自动求解）', initialStatus)
  expect((await lockButtonText()).includes('锁定模型'), '锁定命令存在', await lockButtonText())

  /* ───────────── 1. 未锁定：点「轴网生成」必须打开对话框 ───────────── */

  await clickCommand('struct.model.grid')
  await waitDialog(true)
  await raf2()
  let view = await world()
  expect(view.gridDialogOpen, '未锁定点「轴网生成」：对话框打开（旧实现在此抛 Proxy TypeError）')
  expect(view.dialogTitle.includes('轴网生成'), '对话框标题正确', view.dialogTitle)

  // 打开即自动预演一次（读 previewGeneration，锁定与否都不该被写闸门拦）。
  const previewStart = Date.now()
  while (Date.now() - previewStart < 15_000 && previewResponses.length === 0) await wait(150)
  expect(previewRequests.length > 0, '打开对话框触发只读预演请求', `POST × ${previewRequests.length}`)
  expect(
    previewResponses.length > 0 && previewResponses.every((status) => status === 200),
    '预演 HTTP 200（previewGeneration 未被写闸门影响）',
    previewResponses.join(','),
  )

  /* ───────────── 2. 对话框开着时锁定 → p78-01 ───────────── */

  await clickCommand('struct.model.toggle-lock')
  await wait(600)
  await raf2()
  const lockedStatus = await statusText()
  const lockedButton = await lockButtonText()
  view = await world()
  expect(lockedStatus.includes('模型已锁定'), '点「锁定模型」后状态栏显示已锁定', lockedStatus)
  expect(lockedButton.includes('解锁模型'), '锁定后命令标题变「解锁模型」', lockedButton)
  expect(view.gridDialogOpen, '锁定模型不会关闭已打开的轴网生成对话框（非模态）')
  await waitForNoErrorToasts()
  note(`SCREENSHOT ${resolve(HERE, 'p78-01-locked-grid-dialog.png')}`)
  await page.screenshot({ path: resolve(HERE, 'p78-01-locked-grid-dialog.png') })

  /* ───────────── 3. 锁定态点对话框「生成」：被拦、无写请求 ───────────── */

  await clickInDialog('.bio-dialog .gen-generate')
  const errorStart = Date.now()
  let footerError = ''
  while (Date.now() - errorStart < 15_000) {
    footerError = (await world()).footerError
    if (footerError !== '') break
    await wait(100)
  }
  view = await world()
  expect(view.gridDialogOpen, '锁定态生成失败后对话框保持打开（可改参数重试）')
  expect(footerError.includes('模型已锁定'), '底部给出锁定原因', footerError)
  expect(footerError.includes('解锁'), '原因里写明解锁路径', footerError)
  expect(generateRequests.length === 0, '锁定态点「生成」零写请求', `POST × ${generateRequests.length}`)

  /* ───────────── 4. 关闭窗口；锁定态点功能区命令 → 入口提示 ───────────── */

  await clickInDialog('.bio-dialog .gen-cancel')
  await waitDialog(false)
  await wait(200)
  await clickCommand('struct.model.grid')
  await wait(600)
  await raf2()
  view = await world()
  const lockedToasts = await toastTexts()
  expect(!view.gridDialogOpen, '锁定态点功能区「轴网生成」不打开窗口（现有锁定语义）')
  expect(
    lockedToasts.some((text) => text.includes('模型已锁定') && text.includes('解锁')),
    '锁定态点击得到可操作提示，而不是 Proxy 报错',
    lockedToasts.at(-1) ?? '（无 toast）',
  )
  expect(generateRequests.length === 0, '锁定态全程零 POST /api/struct/generate')

  /* ───────────── 5. 解锁 → 再点「轴网生成」→ p78-02 ───────────── */

  await clickCommand('struct.model.toggle-lock')
  await wait(600)
  await raf2()
  const unlockedStatus = await statusText()
  expect(unlockedStatus.includes('模型已解锁'), '点「解锁模型」后状态栏显示已解锁', unlockedStatus)
  // 等锁定阶段的提示 toast 自己退场，截图只留"已解锁 + 对话框能打开"。
  await wait(3200)

  await clickCommand('struct.model.grid')
  await waitDialog(true)
  await raf2()
  view = await world()
  expect(view.gridDialogOpen, '解锁后再点「轴网生成」对话框仍能打开')
  expect(view.dialogTitle.includes('轴网生成'), '解锁后对话框标题正确', view.dialogTitle)
  await waitForNoErrorToasts()
  note(`SCREENSHOT ${resolve(HERE, 'p78-02-unlocked-grid.png')}`)
  await page.screenshot({ path: resolve(HERE, 'p78-02-unlocked-grid.png') })

  await clickInDialog('.bio-dialog .gen-cancel')
  await waitDialog(false)

  /* ───────────── 6. 控制台 / 网络总结 ───────────── */

  const proxyErrors = consoleErrors.filter(
    (text) => text.includes("'get' on proxy") || text.includes('non-configurable'),
  )
  expect(proxyErrors.length === 0, '控制台无 Proxy 不变量 TypeError', proxyErrors[0] ?? '')
  expect(consoleErrors.length === 0, '全流程控制台 0 error', consoleErrors[0] ?? '')
  expect(generateRequests.length === 0, '全流程零 POST /api/struct/generate', `× ${generateRequests.length}`)
  expect(previewRequests.length >= 2, '锁定/解锁两个阶段预演都能发', `× ${previewRequests.length}`)

  const passCount = checks.filter((check) => check.pass).length
  note(`\n结论：${passCount === checks.length ? 'PASS' : 'FAIL'}（${passCount}/${checks.length}）`)
  failed = passCount !== checks.length
} catch (error) {
  failed = true
  note(`\n异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (browser !== null) {
    try {
      await browser.close()
    } catch {
      // 浏览器已退出：无需处理。
    }
  }
  // 只杀本脚本起的那个 PID（不按端口/进程名扫，避免误伤并行任务）。
  if (child.exitCode === null) {
    note(`按 PID 停止演示服务：${child.pid}`)
    child.kill('SIGTERM')
    const stopped = Date.now()
    while (child.exitCode === null && Date.now() - stopped < 5000) await wait(100)
    if (child.exitCode === null) child.kill('SIGKILL')
  }
  writeFileSync(resolve(HERE, 'p78-verify-log.txt'), `${log.join('\n')}\n`)
  if (failed) process.exitCode = 1
}
