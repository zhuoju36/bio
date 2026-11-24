/**
 * UI 冗余清理（feat-ui-dedup）的验收脚本。
 *
 * 用法（先起演示服务，端口 5299）：
 *
 * ```bash
 * # 改前：在 a8ff767 上跑
 * BIO_DEDUP_PHASE=before node docs/ui-mockups/real/p43-acceptance.mjs
 * # 改后：回到 feat-ui-dedup 跑
 * BIO_DEDUP_PHASE=after  node docs/ui-mockups/real/p43-acceptance.mjs
 * ```
 *
 * ## 两个阶段各做什么
 *
 * - `before` 只**记录**（DOM 文本 + 截图），不断言新契约——改前必然不满足；
 * - `after` 在记录之外逐条断言七条验收（状态栏无哈希 / 底栏标签无数字 /
 *   右栏不重复段标题 / 构件表无内力列且结果表仍有 / 荷载全空只一句提示 /
 *   AI chip 无派生 / 结果面板「结点 · 分量」）。
 *
 * ## 空荷载数据怎么来
 *
 * 演示工作区都带荷载。脚本从 `/api/state` 取完整 `projectDocument`，把
 * `patterns` / `loadCases` / `loadCombinations` 清空后 `POST /api/struct/open`
 * （editable：打开与能不能算分开），面板经 SSE 自己重读快照后再截图。
 *
 * ## 截图
 *
 * 整页 + 三个关键区块（结果段 / 分析段 / 底栏表格）各一张，改前改后同名
 * 不同前缀，方便并排看。控制台错误落盘为 `p43-console-errors-<phase>.txt`。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5299/'
const PHASE = process.env.BIO_DEDUP_PHASE === 'before' ? 'before' : 'after'

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, message) => {
  if (!condition) throw new Error(`断言失败：${message}`)
}
const compact = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))
page.on('dialog', (dialog) => dialog.accept())

const screenshot = async (locator, name) => {
  const target = locator === null ? page : page.locator(locator)
  await target.screenshot({ path: resolve(SHOT, `${name}.png`) })
  note(`SHOT ${name}.png`)
}

// ── 打开页面（演示工作区自动打开并求解）─────────────────────────
await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForSelector('.bio-results[data-state="ready"]', { timeout: 30000 })
await page.waitForTimeout(500)

const readState = () =>
  page.evaluate(() => {
    const text = (element) => (element === null ? '' : (element.textContent ?? '').replace(/\s+/g, ' ').trim())
    const section = (key) => document.querySelector(`.bio-stack-section[data-section="${key}"]`)
    const headings = (root) =>
      root === null ? [] : [...root.querySelectorAll('h3, h4')].map((element) => element.textContent.trim())
    const tableHeaders = () =>
      [...document.querySelectorAll('.bio-table thead th')].map((element) => element.textContent.trim())
    return {
      status: text(document.querySelector('.bio-status-text')),
      tabs: [...document.querySelectorAll('.bio-table-tab')].map((element) => text(element)),
      sections: [...document.querySelectorAll('.bio-stack-section')].map((element) => ({
        title: text(element.querySelector('.bio-stack-section-title')),
        headings: headings(element.querySelector('.bio-stack-section-body')),
      })),
      memberHeaders: tableHeaders(),
      chips: [...document.querySelectorAll('.bio-ai-chip')].map((element) => text(element)),
      resultText: text(document.querySelector('.bio-stack-section[data-section="results"]')),
      resultValues: [...document.querySelectorAll('.bio-stack-section[data-section="results"] .bio-kv dd')].map(
        (element) => text(element),
      ),
      loadsText: text(section('analysis')),
    }
  })

// ── 状态栏：刚求解完（插件状态窗口）与 7 秒后（工作台状态）各取一次 ──
const immediate = await readState()
note(`[${PHASE}] 状态栏（求解后立即）：${immediate.status}`)
await page.waitForTimeout(7000)
const settled = await readState()
note(`[${PHASE}] 状态栏（7 秒后）：${settled.status}`)

// 结果段 / 分析段 / 底栏表格 + 整页
await screenshot(null, `p43-${PHASE}-overview`)
await screenshot('.bio-stack-section[data-section="results"]', `p43-${PHASE}-results`)
await screenshot('.bio-stack-section[data-section="analysis"]', `p43-${PHASE}-analysis`)
await screenshot('.bio-bottom-tables', `p43-${PHASE}-tables`)

// 结果表：点「结果表」标签后再量表头（构件表与结果表是两张表）
await page.locator('.bio-table-tab[data-tab="results"]').click()
await page.waitForTimeout(300)
const resultsTable = await page.evaluate(() => ({
  headers: [...document.querySelectorAll('.bio-table thead th')].map((element) => element.textContent.trim()),
  text: (document.querySelector('.bio-bottom-tables')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
}))
note(`[${PHASE}] 结果表头：${resultsTable.headers.join(' | ')}`)
await screenshot('.bio-bottom-tables', `p43-${PHASE}-results-table`)

// ── 空荷载数据：清空三级后打开，数"几段空态" ───────────────────
const opened = await page.evaluate(async () => {
  const state = await (await fetch('/api/state?workspace=portal-frame')).json()
  const document = state.projectDocument
  const stripped = { ...document, patterns: [], loadCases: [], loadCombinations: [] }
  const response = await fetch('/api/struct/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ document: stripped, mode: 'editable' }),
  })
  const body = await response.json()
  return { status: response.status, ok: body.ok === true }
})
note(`[${PHASE}] 打开空荷载文档：HTTP ${opened.status} ok=${String(opened.ok)}`)
await page.waitForTimeout(1500)
const emptyLoads = await page.evaluate(() => ({
  text: (document.querySelector('.bio-loads')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
  buttons: [...document.querySelectorAll('.bio-loads button')].map((element) =>
    (element.textContent ?? '').trim(),
  ),
}))
note(`[${PHASE}] 空荷载面板：${emptyLoads.text}`)
note(`[${PHASE}] 空荷载按钮：${JSON.stringify(emptyLoads.buttons)}`)
await screenshot('.bio-stack-section[data-section="analysis"]', `p43-${PHASE}-loads-empty`)

// ══════════════════════════ 改后断言 ══════════════════════════
if (PHASE === 'after') {
  // ① 状态栏只报耗时与提示数：两个采样点都不许出现哈希。
  for (const [when, status] of [
    ['求解后立即', immediate.status],
    ['7 秒后', settled.status],
  ]) {
    expect(!status.includes('输入哈希'), `状态栏（${when}）不应包含输入哈希：${status}`)
  }
  expect(/\d+ ms/.test(settled.status), `状态栏应保留耗时：${settled.status}`)

  // ② 底栏标签无数字。
  for (const tab of immediate.tabs) {
    expect(!/\d/.test(tab), `底栏标签不应含数字：「${tab}」`)
  }
  expect(immediate.tabs.includes('校验问题'), '底栏标签仍应是入口名「校验问题」')
  expect(immediate.tabs.includes('消息'), '底栏标签仍应是入口名「消息」')

  // ③ 右栏内容区不再重复段标题（属性面板在禁改文件里，本次跳过，故只断言
  //    「分析」「结果」两段；报告里写明跳过的原因）。
  const analysis = immediate.sections.find((item) => item.title === '分析')
  const results = immediate.sections.find((item) => item.title === '结果')
  expect(analysis !== undefined, '右栏应有「分析」段')
  expect(results !== undefined, '右栏应有「结果」段')
  expect(analysis.headings[0] !== '分析', '分析段内容区不应再以标题「分析」开头')
  expect(analysis.headings[0] !== '荷载', '分析段内容区不应再重复面板名「荷载」')
  expect(results.headings[0] !== '结果', '结果段内容区不应再以标题「结果」开头')
  expect(!results.headings.includes('结果'), '结果段内容区不应出现 h3「结果」')

  // ④ 构件表无内力列；结果表仍有内力（最大弯矩）与反力。
  const forceColumnPattern = /^(N|V_y|V_z|T|M_y|M_z) \/ kN/
  expect(
    !immediate.memberHeaders.some((label) => forceColumnPattern.test(label)),
    `构件表不应再有内力列：${immediate.memberHeaders.join(' | ')}`,
  )
  expect(immediate.memberHeaders.includes('编号'), '构件表应保留编号列')
  expect(immediate.memberHeaders.includes('β'), '构件表应保留 β 列')
  expect(
    resultsTable.headers.some((label) => label.includes('最大弯矩')),
    `结果表应仍显示内力（最大弯矩）：${resultsTable.headers.join(' | ')}`,
  )
  expect(
    resultsTable.headers.some((label) => label.includes('支座反力')),
    '结果表应仍有支座反力',
  )

  // ⑤ 荷载三级全空：只有一句提示 + 一个「+ 新建样式」。
  expect(opened.ok, '空荷载文档应能打开')
  expect(emptyLoads.text.includes('还没有荷载数据'), `空荷载应有一句提示：${emptyLoads.text}`)
  expect(!/[①②③]/.test(emptyLoads.text), `空荷载不应再分三段：${emptyLoads.text}`)
  expect(
    emptyLoads.buttons.filter((label) => label.includes('新建样式')).length === 1,
    `空荷载应只有一个「+ 新建样式」：${JSON.stringify(emptyLoads.buttons)}`,
  )

  // ⑥ AI 底栏 chip 不再复述派生指纹。
  expect(
    !immediate.chips.some((chip) => chip.includes('派生')),
    `AI chips 不应再有派生：${JSON.stringify(immediate.chips)}`,
  )

  // ⑦ 结果面板显示「结点 3 · uZ」而不是「分量下标 14」。
  const resultValuesText = [...immediate.resultValues, settled.resultText].join(' ')
  expect(resultValuesText.includes('结点 3 · uZ'), `结果面板应显示「结点 3 · uZ」：${resultValuesText}`)
  expect(!resultValuesText.includes('分量下标 14'), '结果面板不应再有「分量下标 14」')
  expect(immediate.resultValues.some((value) => value.includes('uZ')), '分量名 uZ 应出现在结果值里')

  note('[after] 七条验收断言全部通过')
}

note(`[${PHASE}] 控制台错误：${JSON.stringify(consoleErrors)}`)
writeFileSync(resolve(SHOT, `p43-console-errors-${PHASE}.txt`), JSON.stringify(consoleErrors, null, 2))
writeFileSync(
  resolve(SHOT, `p43-state-${PHASE}.json`),
  JSON.stringify({ phase: PHASE, immediate, settled, resultsTable, emptyLoads, consoleErrors }, null, 2),
)
writeFileSync(resolve(SHOT, `p43-verify-${PHASE}.txt`), log.join('\n') + '\n')
expect(consoleErrors.length === 0, `控制台应有 0 条错误，实际 ${JSON.stringify(consoleErrors)}`)

await browser.close()
note(`[${PHASE}] 完成。`)
