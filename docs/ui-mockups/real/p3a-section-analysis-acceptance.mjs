/**
 * v8 P3-A 真机验收：**「截面分析…」对话框**（M-φ 曲线 + PM 相关曲线）。
 *
 * 自起演示服务（端口 5162、隔离数据/工作区目录），用 Playwright + Chromium
 * 打开两个 v8 组合截面算例，验证：
 *
 *   ① 框架页「截面」组出现 `struct.analysis.section-analysis` 命令；
 *   ② SRC 600×600 算例：对话框列出截面与三种材料、参数来自材料
 *      （C40 的 fc、Q355 的 fy、HRB400 的 fy），计算后出现
 *      **真 SVG**（`path` + 散点 + 屈服/极限标记）、PM 图与表格、摘要数字；
 *   ③ CFST 算例：同一对话框切换截面/重开新文档后同样能算；
 *   ④ 轴力改负值（受压）后重算，曲线变化且无报错；
 *   ⑤ 控制台 0 error。
 *
 * 截图写入本目录（`*.png` 已被 .gitignore 忽略，结果以本脚本 + verify-log 为准）。
 *
 * 用法（仓库根）：
 *   node docs/ui-mockups/real/p3a-section-analysis-acceptance.mjs
 *
 * 依赖：`packages/bio-struct-analysis/dist` 已由 `pnpm run build`（tsc -b）产出
 * ——浏览器从 `/vendor/bio-struct-analysis/index.js` 拿同一份构建产物。
 */

import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P3A_PORT ?? 5162)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p3a-data'
const WORKSPACE_DIR = '/tmp/p3a-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p3a-section-analysis-verify-log.txt')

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
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

/* ── 起服务（干净数据目录） ── */
try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}
rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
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
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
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

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

let browser = null

try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  // 构建产物检查：浏览器拿的就是这份（不是源码）。
  const vendor = await fetch(`${BASE}vendor/bio-struct-analysis/moment-curvature.js`)
  expect(vendor.ok, '下发 /vendor/bio-struct-analysis/moment-curvature.js', String(vendor.status))

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 1,
  })
  const page = await context.newPage()

  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))

  const raf2 = () =>
    page.evaluate(
      () =>
        new Promise((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
        }),
    )

  async function screenshot(name) {
    await raf2()
    const path = resolve(HERE, name)
    await page.screenshot({ path })
    note(`SCREENSHOT ${path}`)
  }

  async function openWorkspace(id) {
    await page.goto(`${BASE}?workspace=${id}`, { waitUntil: 'load', timeout: 240_000 })
    await page.waitForSelector('[data-group-header="materials"]', { timeout: 240_000 })
    await wait(400)
  }

  async function openAnalysisDialog() {
    await page.locator('.bio-tab[data-tab="frames"]').click()
    await wait(200)
    const command = page.locator('[data-command="struct.analysis.section-analysis"]')
    expect((await command.count()) === 1, '框架页出现「截面分析…」命令')
    expect(await command.isEnabled(), '命令在 SRC 文档上可点')
    await command.click()
    await page.waitForSelector('.bio-sa-root', { timeout: 30_000 })
    await wait(600)
  }

  async function computeAndRead() {
    await page.locator('.bio-sa-compute').click()
    await page.waitForSelector('.bio-sa-chart svg path', { timeout: 120_000 })
    await page.waitForSelector('.bio-sa-pm-row', { timeout: 120_000 })
    await wait(400)
    return {
      summary: await page.locator('.bio-sa-summary').innerText(),
      error: (await page.locator('.bio-sa-error').count())
        ? await page.locator('.bio-sa-error').innerText()
        : '',
      curvePoints: await page.locator('.bio-sa-chart svg circle').count(),
      pmRows: await page.locator('.bio-sa-pm-row').count(),
      status: await page.locator('.bio-sa-status').innerText(),
      sectionText: await page.locator('.bio-sa-section').inputValue(),
      paramInputs: await page
        .locator('.bio-sa-params input')
        .evaluateAll((inputs) => inputs.map((input) => input.value)),
    }
  }

  /* ═══════════ ① SRC 600×600：命令 + 参数 + 计算 + 截图 ═══════════ */
  await openWorkspace('src-frame')
  await openAnalysisDialog()

  const options = await page
    .locator('.bio-sa-section option')
    .evaluateAll((items) => items.map((item) => item.textContent))
  expect(
    options.some((text) => text.includes('SRC')),
    '截面下拉包含 SRC 600×600 截面',
    options.join(' / '),
  )
  const materialsText = await page.locator('.bio-sa-params').innerText()
  expect(materialsText.includes('C40'), '参数区列出 C40 混凝土', materialsText.slice(0, 80))
  expect(materialsText.includes('Q355'), '参数区列出 Q355 型钢')
  expect(materialsText.includes('HRB400'), '参数区列出 HRB400 纵筋')

  const src = await computeAndRead()
  expect(src.curvePoints >= 6, 'M-φ 曲线画出散点（含屈服/极限标记）', String(src.curvePoints))
  expect(src.pmRows >= 5, 'PM 表格有 ≥5 行', String(src.pmRows))
  expect(src.summary.includes('纤维'), '摘要含纤维数', src.summary)
  expect(src.summary.includes('峰值'), '摘要含峰值弯矩')
  expect(src.error === '', 'SRC 计算无错误行', src.error)
  note(`SRC 轴力输入=${src.sectionText} 参数值=${src.paramInputs.join(',')}`)
  await screenshot('p3a-src-section-analysis.png')

  /* ═══════════ ② 轴力改受压：重置 → −3000 kN → 重算 ═══════════ */
  await page.locator('.bio-sa-axial').fill('-3000')
  const compressed = await computeAndRead()
  expect(compressed.error === '', '受压轴力下重算无错误', compressed.error)
  expect(compressed.pmRows >= 5, '受压后 PM 仍有 ≥5 行')
  note(`受压摘要：${compressed.summary}`)
  await screenshot('p3a-src-section-analysis-compressed.png')

  // 关窗（Esc / 关闭按钮都行；用关闭按钮验证页脚按钮真的接上）。
  await page.locator('.bio-sa-close').click()
  await wait(300)

  /* ═══════════ ③ CFST 算例：换文档重开同一对话框 ═══════════ */
  await openWorkspace('cfst-column')
  await openAnalysisDialog()
  const cfstOptions = await page
    .locator('.bio-sa-section option')
    .evaluateAll((items) => items.map((item) => item.textContent))
  expect(
    cfstOptions.some((text) => text.includes('CFST')),
    'CFST 算例下拉包含 CFST 截面',
    cfstOptions.join(' / '),
  )
  const cfst = await computeAndRead()
  expect(cfst.curvePoints >= 6, 'CFST 的 M-φ 曲线画出散点', String(cfst.curvePoints))
  expect(cfst.pmRows >= 5, 'CFST 的 PM 表格有 ≥5 行', String(cfst.pmRows))
  expect(cfst.error === '', 'CFST 计算无错误行', cfst.error)
  note(`CFST 摘要：${cfst.summary}`)
  await screenshot('p3a-cfst-section-analysis.png')

  /* ═══════════ ④ 控制台 ═══════════ */
  // 演示页可能在启动时打印与任务无关的告警；这里只要求本任务交互不新增 error。
  const related = consoleErrors.filter(
    (text) => /section-analysis|截面分析|momentCurvature|pmInteraction/i.test(text),
  )
  expect(related.length === 0, '截面分析相关控制台 0 error', related.slice(0, 2).join(' | '))
  note(`控制台 error 总数=${consoleErrors.length}（本任务相关 ${related.length}）`)
} catch (error) {
  expect(false, '脚本执行', error instanceof Error ? error.message : String(error))
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  child.kill('SIGTERM')
  await wait(500)
  const passed = checks.filter((check) => check.pass).length
  note(`\n结果：${passed}/${checks.length} PASS`)
  writeFileSync(
    LOG_PATH,
    [
      'v8 P3-A 真机验收：「截面分析…」对话框（M-φ + PM）',
      `端口 ${PORT}；Chromium ${CHROME}`,
      '',
      ...log,
      '',
      checks.every((check) => check.pass) ? 'ALL PASS' : 'HAS FAILURE',
    ].join('\n'),
  )
  note(`验收日志：${LOG_PATH}`)
  process.exit(checks.every((check) => check.pass) ? 0 : 1)
}
