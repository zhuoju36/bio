/**
 * R4（功能区组名 + 视口图例长说明接进 i18n）的真机验收脚本。
 *
 * 用法（先起演示服务，端口 5305）：
 *
 *   PORT=5305 FEMRS_MODULE=<femrs>/crates/fem-wasm/pkg/femrs.js node examples/bio-demo-web/server.ts
 *   BIO_DEMO_URL=http://127.0.0.1:5305/ node docs/ui-mockups/real/p45-acceptance.mjs
 *
 * ## 断言（与任务验收一一对应）
 *
 * 1. 切英文后功能区 **22 个组名**全英文，且顺序与任务清单一致；
 * 2. 视口图例长说明与色标标题变英文（Deformed contour: 5 joints colored by |u| …）；
 * 3. 切回中文全部恢复（组名、图例、色标）；
 * 4. 连续切 3 次语言：组数恒为 22、组内命令 id 归属不变（防"分组被拆"回归）；
 * 5. 控制台 0 错误；每步截图 `p45-*.png`。
 *
 * ## 为什么组名从 DOM 读而不是读 catalog
 *
 * 组名是**渲染结果**：`groupLabel` 函数在 `refresh()` 时求值，读 catalog 只能
 * 证明词条存在，证明不了功能区真的重画了。这里直接读 `.bio-shell-ribbon-group-label`
 * 与组内 `button[data-command]`，把"显示文本"和"分组归属"一起钉住。
 *
 * ## 为什么点每个选项卡截图
 *
 * 22 个组分散在 8 个选项卡里，一张整页截图只能看到 3 组。逐个选项卡截图是
 * "22 个组名全英文"最直接的证据。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5305/'

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, message) => {
  if (!condition) throw new Error(`断言失败：${message}`)
}
const compact = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

/** 任务清单里的 22 个组（顺序 = 逐个选项卡的 DOM 顺序）。 */
const GROUPS_EN = [
  'File',
  'Import',
  'Export',
  'Members & Slabs',
  'Nodes & Supports',
  'Generate',
  'Materials',
  'Sections',
  'Groups',
  'Cases & Combinations',
  'Load Definitions',
  'Apply',
  'Solve',
  'Check',
  'Deformation & Modes',
  'Internal Forces',
  'Stress',
  'Output',
  'Cases',
  'Display',
  'View',
  'External',
]
const GROUPS_ZH = [
  '文件',
  '导入',
  '导出',
  '构件与板',
  '节点与支座',
  '生成',
  '材料',
  '截面',
  '分组',
  '工况与组合',
  '荷载定义',
  '施加',
  '求解',
  '检查',
  '变形与模态',
  '内力',
  '应力',
  '输出',
  '工况',
  '显示',
  '视图',
  '外部',
]
const TABS = ['file', 'model', 'define', 'load', 'analysis', 'result', 'view', 'tools']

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
  await page.waitForTimeout(800)
  await page
    .locator('.bio-rail-actions button[title="设置"], .bio-rail-actions button[title="Settings"]')
    .first()
    .click()
  await page.waitForTimeout(400)
  // 语言分区在设置导航里，顺序随插件装配变化：逐个点，直到出现语言下拉。
  const navItems = page.locator('.bio-settings-nav-item')
  const count = await navItems.count()
  for (let index = 0; index < count; index += 1) {
    await navItems.nth(index).click()
    if ((await page.locator('select[name="locale"]').count()) > 0) break
  }
  await page.waitForSelector('select[name="locale"]', { timeout: 5000 })
  await page.selectOption('select[name="locale"]', value)
  await page.waitForTimeout(500)
  await page.waitForFunction((probe) => document.body.textContent.includes(probe), expectedProbe, {
    timeout: 5000,
  })
  await page.locator('.bio-settings-close').click()
  await page.waitForTimeout(700)
}

/** 读功能区：每个选项卡里的 { 组名, 组内命令 id }。 */
const readRibbon = () =>
  page.evaluate(() => {
    const panels = [...document.querySelectorAll('.bio-shell-ribbon-panel')]
    return panels.map((panel) => ({
      tab: panel.dataset.tab,
      groups: [...panel.querySelectorAll('.bio-shell-ribbon-group')].map((group) => ({
        label: group.querySelector('.bio-shell-ribbon-group-label')?.textContent ?? '',
        aria: group.getAttribute('aria-label') ?? '',
        ids: [...group.querySelectorAll('button[data-command]')].map(
          (button) => button.dataset.command,
        ),
      })),
    }))
  })

const labelsOf = (ribbon) => ribbon.flatMap((panel) => panel.groups.map((group) => group.label))

/** 组归属签名：只看"每个选项卡、第几组、有哪些命令 id"，与显示语言无关。 */
const membershipOf = (ribbon) =>
  ribbon.map((panel) => ({
    tab: panel.tab,
    groups: panel.groups.map((group) => [...group.ids].sort()),
  }))

const readLegend = () =>
  page.evaluate(() => ({
    hud: document.querySelector('.bio-viewport-hud')?.textContent ?? '',
    notes: document.querySelector('.bio-viewport-notices')?.textContent ?? '',
    colorbar: document.querySelector('.bio-viewport-colorbar')?.textContent ?? '',
  }))

// ── 打开页面（演示工作区自动打开并求解）─────────────────────────
await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForSelector('.bio-results[data-state="ready"]', { timeout: 30000 })
await page.waitForTimeout(800)

// ── 中文基线 ────────────────────────────────────────────────────
const zhBaseline = await readRibbon()
expect(labelsOf(zhBaseline).length === 22, `中文基线应有 22 个组，实际 ${labelsOf(zhBaseline).length}`)
expect(
  JSON.stringify(labelsOf(zhBaseline)) === JSON.stringify(GROUPS_ZH),
  `中文组名/顺序与任务清单不一致：${labelsOf(zhBaseline).join(' / ')}`,
)
const zhMembership = JSON.stringify(membershipOf(zhBaseline))
const zhLegend = await readLegend()
expect(zhLegend.notes.includes('变形云图：5 个结点按 |u| 着色'), `中文图例说明：${zhLegend.notes}`)
expect(zhLegend.colorbar.includes('位移 |u| (mm)'), `中文色标标题：${zhLegend.colorbar}`)
note(`[zh] 22 个组：${labelsOf(zhBaseline).join(' / ')}`)
note(`[zh] 图例：${compact(zhLegend.notes)}`)

// ── 第 1 次切换：英文 ───────────────────────────────────────────
await switchLocale('en-US', 'Construction stages')
const en1 = await readRibbon()
const enLabels = labelsOf(en1)
expect(enLabels.length === 22, `英文组数应为 22，实际 ${enLabels.length}`)
expect(
  JSON.stringify(enLabels) === JSON.stringify(GROUPS_EN),
  `英文组名/顺序不符：${enLabels.join(' / ')}`,
)
expect(
  JSON.stringify(membershipOf(en1)) === zhMembership,
  '切英文后组内命令归属变了（分组被拆/串组）',
)
const enLegend = await readLegend()
expect(
  enLegend.notes.includes('Deformed contour: 5 joints colored by |u|'),
  `英文图例说明：${enLegend.notes}`,
)
expect(
  enLegend.notes.includes('amplification does not affect color'),
  `英文图例应说明放大倍数不影响颜色：${enLegend.notes}`,
)
expect(enLegend.colorbar.includes('Displacement |u| (mm)'), `英文色标标题：${enLegend.colorbar}`)
expect(enLegend.hud.includes('Original frame'), `英文 HUD：${enLegend.hud}`)
// 视口图例/HUD/色标与状态栏都是界面文案（不含模型名），英文下不应残留中文。
const CJK = /[\u4e00-\u9fff]/
for (const [label, text] of [
  ['HUD', enLegend.hud],
  ['图例说明', enLegend.notes],
  ['色标', enLegend.colorbar],
]) {
  expect(!CJK.test(text), `英文${label}不应含中文：${compact(text)}`)
}
const statusText = await page.evaluate(
  () => document.querySelector('.bio-status-text')?.textContent ?? '',
)
expect(!CJK.test(statusText), `英文状态栏不应含中文：${compact(statusText)}`)
note(`[en] 状态栏：${compact(statusText)}`)
note(`[en] 22 个组：${enLabels.join(' / ')}`)
note(`[en] 图例：${compact(enLegend.notes)}`)
note(`[en] 色标：${compact(enLegend.colorbar)}`)

// ── 英文截图：整页 + 每个选项卡的功能区 ─────────────────────────
await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').click()
await page.waitForTimeout(200)
await screenshot(null, 'p45-en-overview')
await screenshot('.bio-viewport', 'p45-en-legend')
for (const tab of TABS) {
  await page.locator(`.bio-shell-ribbon-tab[data-tab="${tab}"]`).click()
  await page.waitForTimeout(150)
  await screenshot('.bio-shell-ribbon', `p45-en-ribbon-${tab}`)
}

// ── 第 2 次切换：中文（全部恢复）────────────────────────────────
await switchLocale('zh-CN', '构件')
const zh2 = await readRibbon()
expect(
  JSON.stringify(labelsOf(zh2)) === JSON.stringify(GROUPS_ZH),
  `切回中文后组名没有全部恢复：${labelsOf(zh2).join(' / ')}`,
)
expect(JSON.stringify(membershipOf(zh2)) === zhMembership, '切回中文后组内命令归属变了')
const zhLegend2 = await readLegend()
expect(zhLegend2.notes.includes('变形云图：5 个结点按 |u| 着色'), `中文图例未恢复：${zhLegend2.notes}`)
expect(zhLegend2.colorbar.includes('位移 |u| (mm)'), `中文色标未恢复：${zhLegend2.colorbar}`)
note('[zh] 切回中文：组名 / 图例 / 色标全部恢复')

// ── 第 3 次切换：再回英文（组数/归属仍稳定）─────────────────────
await switchLocale('en-US', 'Construction stages')
const en2 = await readRibbon()
expect(labelsOf(en2).length === 22, `第 3 次切换后组数应为 22，实际 ${labelsOf(en2).length}`)
expect(
  JSON.stringify(labelsOf(en2)) === JSON.stringify(GROUPS_EN),
  `第 3 次切换后组名不符：${labelsOf(en2).join(' / ')}`,
)
expect(JSON.stringify(membershipOf(en2)) === zhMembership, '第 3 次切换后组内命令归属变了')
note(`[en] 第 3 次切换后仍是 22 组，组内命令归属与中文基线一致`)

// ── 收尾：切回中文并截图 ────────────────────────────────────────
await switchLocale('zh-CN', '构件')
const zh3 = await readRibbon()
expect(labelsOf(zh3).length === 22, '收尾切回中文后仍应有 22 组')
await page.locator('.bio-shell-ribbon-tab[data-tab="file"]').click()
await page.waitForTimeout(200)
await screenshot(null, 'p45-zh-restored')

// ── 控制台 ──────────────────────────────────────────────────────
writeFileSync(resolve(SHOT, 'p45-console-errors.txt'), consoleErrors.join('\n'))
expect(consoleErrors.length === 0, `控制台应为 0 错误，实际 ${consoleErrors.length} 条：${consoleErrors.join(' | ')}`)
note(`控制台错误：${consoleErrors.length}`)

await browser.close()
note('PASS')
writeFileSync(resolve(SHOT, 'p45-verify.txt'), log.join('\n'))
