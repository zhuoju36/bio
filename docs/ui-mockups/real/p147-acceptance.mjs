/**
 * P147 真机验收：**变形视图的原始构形开关 + 步/阶次下拉跟随工况类型**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p147-acceptance.mjs
 *
 * 覆盖：
 *   ① 加载三层框架示例（36 节点 / 75 构件 / 10 工况），只求解「时程」工况：
 *      结果页自动切到变形，步下拉出现 **501** 个选项（dt = 0.01 s，t = 0…5 s）；
 *      选第 10 步 → toast「第 10 步（t = 0.09 s）」、画布重绘；
 *   ② 「原始构形」默认未勾选（变形视图不叠加原构架）；点开后勾选、toast 回执，
 *      画布出现未变形线框；
 *   ③ 线性静力工况：步下拉只有 1 项「第 1 步（终态）」；
 *   ④ 自振模态工况：阶次下拉 6 阶（带频率），标题回到「阶次」。
 *
 * 不依赖外部样例（三层框架样本随仓库入库）；服务用临时工作区，退出即清理。
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const PORT = Number(process.env.BIO_P147_PORT ?? 5208)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p147-deform-data'
const WORKSPACE_DIR = '/tmp/p147-deform-workspace'
const PROJECT_DIR = resolve(WORKSPACE_DIR, '三层框架示例')
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p147-verify-log.txt')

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

/* ─────────────────────────── 起服务 ─────────────────────────── */

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}
rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(PROJECT_DIR, { recursive: true })
copyFileSync(PROJECT_SRC, resolve(PROJECT_DIR, 'project.json'))

const serverLines = []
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
let buffer = ''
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

const waitForServer = async (timeoutMs) => {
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
await waitForServer(180_000)

/* ─────────────────────────── 浏览器 ─────────────────────────── */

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
  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await stateLoaded
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 180_000 })
  await wait(1500)

  // 切到三层框架示例（项目工作区）
  const projectState = page.waitForResponse(
    (response) =>
      response.url().includes('/api/state') &&
      response.status() === 200 &&
      decodeURIComponent(response.url()).includes('三层框架示例'),
    { timeout: 60_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label: '三层框架示例' })
  await projectState.catch(() => {})
  await wait(3000)
  const treeText = await page.locator('.bio-panel-body').first().innerText().catch(() => '')
  expect(/节点\s*36/.test(treeText), '三层框架已加载（节点 36）', treeText.slice(0, 40).replace(/\n/g, ' '))

  const closeDialog = async () => {
    const close = page.locator('.bio-dialog .bio-dialog-close').first()
    if ((await close.count()) > 0) await close.click()
    await wait(300)
  }
  const solveCase = async (name) => {
    await page.locator('.bio-case-node', { hasText: name }).first().click()
    await wait(500)
    await closeDialog()
    await page.locator('.bio-shell-ribbon-tab', { hasText: '分析' }).first().click()
    await wait(300)
    const command = page.locator('[data-command="struct.analysis.solve-case"]').first()
    expect(await command.isEnabled(), `「${name}」选中后「求解选中工况」可用`)
    await command.click()
    for (let index = 0; index < 80; index += 1) {
      await wait(500)
      if (/求解完成/.test(await page.locator('body').innerText())) return true
    }
    return false
  }
  const storeState = () =>
    page.evaluate(async () => {
      const module = await import('/plugins/bio-plugin-struct/store.js')
      const store = module.store
      return {
        caseName: store.caseName,
        view: store.resultView,
        availability: store.stepAvailability(),
        frames: store.timeHistoryFrames()?.length ?? null,
        showUndeformed: store.showUndeformed === true,
        resultStep: store.resultStep,
      }
    })
  const orderButton = () => page.locator('[data-command="struct.result.mode-order"]').first()
  const openOrderOptions = async () => {
    await orderButton().click()
    await wait(400)
    return page.locator('[role="option"]').allInnerTexts()
  }

  /* ── ① 时程：501 步 ── */
  expect(await solveCase('时程'), '时程工况求解完成')
  await wait(1200)
  let state = await storeState()
  expect(state.caseName === '时程', '求解选中工况后视口自动跟到「时程」', String(state.caseName))
  expect(state.view === 'deformation', '干净求解后自动切变形视图', state.view)
  expect(state.availability.kind === 'time' && state.availability.count === 501, '时程步数 = 501', `${state.availability.kind}/${state.availability.count}`)
  const timeTitle = (await orderButton().innerText()).replace(/\n/g, ' ')
  expect(/第 1 步 · t = 0 s/.test(timeTitle), '步下拉显示第 1 步与时刻', timeTitle)
  const timeOptions = await openOrderOptions()
  expect(timeOptions.length === 501, '步下拉有 501 个选项', String(timeOptions.length))
  expect(timeOptions[0].includes('第 1 步') && timeOptions[0].includes('0 s'), '第 1 步 t = 0 s', timeOptions[0])
  expect(timeOptions.at(-1).includes('第 501 步') && timeOptions.at(-1).includes('5 s'), '第 501 步 t = 5 s', String(timeOptions.at(-1)))
  await page.locator('[role="option"]').nth(9).click()
  await wait(700)
  const toast = (await page.locator('[class*="toast"], .bio-toast').allInnerTexts()).join(' | ')
  expect(toast.includes('第 10 步（t = 0.09 s）'), '选第 10 步有回执', toast.slice(-80))
  expect((await storeState()).resultStep === 10, 'store.resultStep = 10')
  await page.screenshot({ path: resolve(HERE, 'p147-01-time-step10.png') })

  /* ── ② 原始构形开关（默认关） ── */
  const undeformed = page.locator('[data-command="struct.result.undeformed"]').first()
  expect((await undeformed.getAttribute('aria-pressed')) !== 'true', '原始构形默认未勾选（变形视图不叠加原构架）')
  await undeformed.click()
  await wait(600)
  expect((await undeformed.getAttribute('aria-pressed')) === 'true', '点开后勾选')
  const undeformedToast = (await page.locator('[class*="toast"], .bio-toast').allInnerTexts()).join(' | ')
  expect(undeformedToast.includes('已显示原始构形'), '原始构形开关有回执', undeformedToast.slice(-60))
  expect((await storeState()).showUndeformed === true, 'store.showUndeformed = true')
  await page.screenshot({ path: resolve(HERE, 'p147-02-undeformed-on.png') })
  await undeformed.click()
  await wait(400)
  expect((await storeState()).showUndeformed === false, '再次点击关闭')

  /* ── ③ 线性静力：1 步 ── */
  expect(await solveCase('恒载'), '恒载工况求解完成')
  await wait(1000)
  state = await storeState()
  expect(state.caseName === '恒载', '视口跟到「恒载」', String(state.caseName))
  expect(state.availability.kind === 'static' && state.availability.count === 1, '静力步数 = 1', `${state.availability.kind}/${state.availability.count}`)
  const staticOptions = await openOrderOptions()
  expect(staticOptions.length === 1 && staticOptions[0].includes('第 1 步（终态）'), '静力只有「第 1 步（终态）」', staticOptions.join(' | '))
  await page.keyboard.press('Escape')
  await page.screenshot({ path: resolve(HERE, 'p147-03-static-single.png') })

  /* ── ④ 模态：6 阶 ── */
  expect(await solveCase('模态'), '模态工况求解完成')
  await wait(1200)
  await page.locator('.bio-shell-ribbon-tab', { hasText: '结果' }).first().click()
  await wait(300)
  await page.locator('[data-command="struct.result.mode"]').first().click()
  await wait(800)
  state = await storeState()
  expect(state.view === 'mode', '切到振型视图', state.view)
  expect(state.availability.kind === 'mode' && state.availability.count === 6, '模态阶数 = 6', `${state.availability.kind}/${state.availability.count}`)
  const modeOptions = await openOrderOptions()
  expect(modeOptions.length === 6, '阶次下拉 6 项', String(modeOptions.length))
  expect(/第 1 阶 · .+ Hz/.test(modeOptions[0]), '阶次选项带频率', modeOptions[0])
  await page.keyboard.press('Escape')
  await page.screenshot({ path: resolve(HERE, 'p147-04-modal-orders.png') })

  /* ── ⑤ 全部求解：工况下拉仍可选，默认文档第一条（恒载） ── */
  await page.locator('.bio-shell-ribbon-tab', { hasText: '分析' }).first().click()
  await wait(300)
  await page.locator('[data-command="struct.analysis.solve"]').first().click()
  let solvedAll = false
  for (let index = 0; index < 90; index += 1) {
    await wait(500)
    if (/求解完成/.test(await page.locator('body').innerText())) {
      solvedAll = true
      break
    }
  }
  expect(solvedAll, '全部求解完成')
  await wait(800)
  const caseButton = page.locator('[data-command="struct.result.case"]').first()
  expect(await caseButton.isEnabled(), '全部求解后工况/组合下拉仍可用（静力工况没被 modal/buckling 误禁用）')
  const caseTitle = (await caseButton.innerText()).replace(/\n/g, ' ')
  expect(caseTitle.includes('恒载'), '默认工况是文档第一条（恒载），不是屈曲参考', caseTitle)
  await caseButton.click()
  await wait(400)
  const caseOptions = await page.locator('[role="option"]').allInnerTexts()
  expect(caseOptions[0].includes('恒载'), '选项按文档顺序，恒载在第一位', caseOptions[0])
  expect(caseOptions.some((label) => label.includes('时程')), '时程工况也在下拉里')
  const windIndex = caseOptions.findIndex((label) => label.includes('风X'))
  expect(windIndex > 0, '风X 可选择', String(windIndex))
  await page.locator('[role="option"]').nth(windIndex).click()
  await wait(800)
  state = await storeState()
  expect(state.caseName === '风X', '切换工况后视口跟到风X', String(state.caseName))
  await page.locator('[data-command="struct.result.deformation"]').first().click()
  await wait(600)
  const orderText = (await orderButton().innerText()).replace(/\n/g, ' ')
  expect(orderText.includes('第 1 步'), '风X 是线性静力：步下拉只有 1 步', orderText)
  await page.screenshot({ path: resolve(HERE, 'p147-05-solve-all-case-selector.png') })

  const unexpectedConsole = consoleErrors.filter(
    (line) => !line.includes('favicon') && !line.includes('Download the React DevTools'),
  )
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.slice(0, 3).join(' | '))
  expect(failedResponses.length === 0, '页面无意外 4xx/5xx', failedResponses.slice(0, 3).join(' | '))

  note(`服务端日志末尾：\n${serverLines.slice(-6).join('\n')}`)
} catch (error) {
  exitCode = 1
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 忽略关闭失败。
  }
  try {
    child?.kill('SIGTERM')
  } catch {
    // 忽略。
  }
  await wait(600)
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
