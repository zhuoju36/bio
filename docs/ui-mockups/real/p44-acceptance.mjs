/**
 * R3（i18n 面板/对话框/错误文案接线）的验收截图与断言脚本。
 *
 * 用法（先起演示服务，端口 5304）：
 *
 *   PORT=5304 FEMRS_MODULE=<femrs>/crates/fem-wasm/pkg/femrs.js node examples/bio-demo-web/server.ts
 *   BIO_DEMO_URL=http://127.0.0.1:5304/ node docs/ui-mockups/real/p44-acceptance.mjs
 *
 * ## 断言（与任务验收一一对应）
 *
 * 1. 切到英文后：模型树分组名/摘要、属性字段名、结果面板、荷载面板、表头、
 *    工况树都变成英文；
 * 2. 单位符号（m、β、L / m、mm）与组件符号不翻译；
 * 3. 切回中文全部恢复；
 * 4. 刷新后语言保持（localStorage `bio-ui.locale.v1`）；
 * 5. 控制台 0 错误。
 *
 * 时程视图的英文渲染由 `test/i18n-render.test.js` 钉住（演示夹具没有时程结果，
 * 不在这里硬造一条时程分析）。
 *
 * ## 为什么用设置抽屉里的下拉，而不是直接改 localStorage
 *
 * 语言切换本身（写持久化 + setLocale + 全界面重画）是验收的一部分；
 * 直接改存储再刷新会绕过这条路径，只验证到"读取持久化值"。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5304/'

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

/** 打开设置抽屉 → 选语言 → 等界面重画。 */
async function switchLocale(value, expectedProbe) {
  await page.waitForTimeout(1200)
  await page.locator('.bio-rail-actions button[title="设置"], .bio-rail-actions button[title="Settings"]').first().click()
  await page.waitForTimeout(400)
  // 默认落点是被插件注册的“显示”分区；语言分区要自己点开（顺序随插件装配变化，
  // 所以逐个点导航项、直到语言下拉出现，不写死第几项）。
  const navItems = page.locator('.bio-settings-nav-item')
  const navCount = await navItems.count()
  for (let index = 0; index < navCount; index += 1) {
    await navItems.nth(index).click()
    if ((await page.locator('select[name="locale"]').count()) > 0) break
  }
  await page.waitForSelector('select[name="locale"]', { timeout: 5000 })
  await page.selectOption('select[name="locale"]', value)
  await page.waitForTimeout(400)
  await page.waitForFunction(
    (probe) => document.body.textContent.includes(probe),
    expectedProbe,
    { timeout: 5000 },
  )
  await page.locator('.bio-settings-close').click()
  await page.waitForTimeout(600)
}

const readPanels = () =>
  page.evaluate(() => {
    const text = (selector) =>
      (document.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim()
    return {
      modelTree: text('.bio-model-tree'),
      modelTreeLabels: [...document.querySelectorAll('.bio-model-tree .bio-tree-row')]
        .map((row) => row.querySelectorAll('span')[1]?.textContent?.trim() ?? '')
        .filter((label) => label !== ''),
      properties: text('.bio-properties'),
      results: text('.bio-results'),
      analysis: text('.bio-stack-section[data-section="analysis"]'),
      tables: text('.bio-bottom-tables'),
      tableHeaders: [...document.querySelectorAll('.bio-table thead th')].map((th) =>
        th.textContent.trim(),
      ),
      caseTree: text('.bio-case-tree'),
      locale: document.querySelector('select[name="locale"]')?.value ?? null,
      storedLocale: window.localStorage.getItem('bio-ui.locale.v1'),
    }
  })

// ── 打开页面（演示工作区自动打开并求解）─────────────────────────
await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForSelector('.bio-results[data-state="ready"]', { timeout: 30000 })
await page.waitForTimeout(600)

// ── 中文基线 ────────────────────────────────────────────────────
const zh = await readPanels()
note(`[zh] 模型树：${compact(zh.modelTree).slice(0, 160)}`)
expect(zh.modelTree.includes('构件'), '中文下模型树应显示“构件”')

// ── 切英文 ──────────────────────────────────────────────────────
await switchLocale('en-US', 'Construction stages')
const en = await readPanels()

for (const word of ['Nodes', 'Members', 'Slabs / Walls', 'Supports', 'Constraints', 'Loads', 'Construction stages']) {
  expect(en.modelTree.includes(word), `英文模型树应含 “${word}”：${compact(en.modelTree).slice(0, 200)}`)
}
expect(/members|supports|nodes/.test(en.modelTree), '英文模型树摘要应含英文计数词')
expect(!en.modelTree.includes('文档'), `英文下模型树不应再出现中文“文档”：${compact(en.modelTree)}`)

// 先选中一根构件：属性面板的字段名只在有选中实体时出现。
const memberRow = page.locator('.bio-model-tree .bio-tree-row', { hasText: /Beam #|Column #/ }).first()
await memberRow.click()
await page.waitForTimeout(500)
const selectedEn = await readPanels()
for (const word of ['Section', 'Material', 'Behavior']) {
  expect(selectedEn.properties.includes(word), `英文属性面板应含 “${word}”：${compact(selectedEn.properties).slice(0, 160)}`)
}

for (const word of ['Max translation', 'Max reaction', 'Code checks']) {
  expect(en.results.includes(word), `英文结果面板应含 “${word}”：${compact(en.results).slice(0, 200)}`)
}

for (const word of ['Load patterns', 'New pattern', 'Load cases', 'Load combinations']) {
  expect(en.analysis.includes(word), `英文荷载面板应含 “${word}”`)
}

for (const word of ['ID', 'Type', 'Section', 'Material', 'Status']) {
  expect(en.tableHeaders.includes(word), `英文表头应含 “${word}”：${en.tableHeaders.join(' | ')}`)
}
expect(en.tableHeaders.includes('β'), 'β 不翻译')
expect(en.tableHeaders.includes('L / m'), 'L / m 不翻译')

// 工况树与荷载面板同属「分析」段，一次只显示一个：切到工况树再读。
await page.selectOption(
  '.bio-stack-section[data-section="analysis"] .bio-stack-section-selector select',
  'struct-workbench.case-tree',
)
await page.waitForTimeout(500)
const caseTreeEn = await readPanels()
expect(
  caseTreeEn.caseTree.includes('Case tree') || caseTreeEn.caseTree.includes('Finished'),
  `英文工况树应含英文标题/状态：${compact(caseTreeEn.caseTree).slice(0, 180)}`,
)
await screenshot('.bio-stack-section[data-section="analysis"]', 'p44-en-case-tree')
await page.selectOption(
  '.bio-stack-section[data-section="analysis"] .bio-stack-section-selector select',
  'struct-workbench.loads',
)
await page.waitForTimeout(300)

note(`[en] 表头：${en.tableHeaders.join(' | ')}`)
note(`[en] 模型树：${compact(en.modelTree).slice(0, 200)}`)

await screenshot(null, 'p44-en-overview')
await screenshot('.bio-model-tree', 'p44-en-model-tree')
await screenshot('.bio-properties', 'p44-en-properties')
await screenshot('.bio-stack-section[data-section="results"]', 'p44-en-results')
await screenshot('.bio-stack-section[data-section="analysis"]', 'p44-en-loads')
await screenshot('.bio-bottom-tables', 'p44-en-tables')

await screenshot('.bio-properties', 'p44-en-properties-selected')

// ── 刷新后语言保持 ─────────────────────────────────────────────
await page.reload({ waitUntil: 'load' })
await page.waitForSelector('.bio-results[data-state="ready"]', { timeout: 30000 })
await page.waitForTimeout(500)
const afterReload = await readPanels()
expect(afterReload.storedLocale === 'en-US', '刷新后持久化值仍是 en-US')
expect(afterReload.modelTree.includes('Members'), '刷新后界面仍是英文')
note('[en] 刷新后语言保持')
await screenshot(null, 'p44-en-after-reload')

// ── 切回中文 ────────────────────────────────────────────────────
await switchLocale('zh-CN', '构件')
const zhAgain = await readPanels()
expect(zhAgain.modelTree.includes('构件'), '切回中文后模型树恢复“构件”')
expect(!zhAgain.modelTree.includes('Construction stages'), '切回中文后不再有英文组名')
expect(zhAgain.properties.includes('属性'), '切回中文后属性面板恢复“属性”')
await screenshot(null, 'p44-zh-restored')

// ── 控制台 ──────────────────────────────────────────────────────
writeFileSync(resolve(SHOT, 'p44-console-errors.txt'), consoleErrors.join('\n'))
expect(consoleErrors.length === 0, `控制台应为 0 错误，实际 ${consoleErrors.length} 条：${consoleErrors.join(' | ')}`)
note(`控制台错误：${consoleErrors.length}`)

await browser.close()
note('PASS')
writeFileSync(resolve(SHOT, 'p44-verify.txt'), log.join('\n'))
