/**
 * P74 真机验收：顶部统一成平台 `top` 槽位，Ribbon 作为该槽位的平台面板。
 *
 * 用法（需要**两个**服务：本 worktree + 基线 38c2938，二者同视口对比）：
 *
 *   # 本分支（5171）
 *   FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
 *     PORT=5171 BIO_DATA_DIR=/tmp/p74-bio-data node examples/bio-demo-web/server.ts
 *   # 基线 38c2938（5170，独立 worktree）
 *   FEMRS_MODULE=... PORT=5170 BIO_DATA_DIR=/tmp/p74-bio-data-baseline \
 *     node examples/bio-demo-web/server.ts
 *
 *   node docs/ui-mockups/real/p74-acceptance.mjs
 *
 * 断言（与任务验收一一对应）：
 *  1. `.bio-slot-top` 存在，且就是 `.bio-ribbon-host`；内部 body 第一个子节点
 *     是 `.bio-shell-ribbon`；top 内没有 `.bio-slot-head`（不画槽位头）；
 *  2. 功能区外观与基线**逐像素一致**：同视口（1600×1000、DPR 2）截取
 *     功能区条带，PNG 字节完全相同；选项卡/分组/勾选槽/折叠按钮/品牌字标
 *     都仍在；
 *  3. 布局数字与基线一致：功能区 122px、工作行 851px、画布 659px、
 *     状态栏 27px（记录前后值）；
 *  4. 点折叠 → 功能区与 top 槽位都变成 28px（画布 +94px），再展开恢复；
 *     折叠态功能区条带同样与基线逐像素一致；
 *  5. F9/F10/F11 仍分别折叠/展开左栏/底栏/右栏；
 *  6. 切选项卡（文件 → 分析 → 文件）正常，功能区高度不变；
 *  7. 全程控制台 0 错误。
 *
 * 截图：p74-top-slot.png（整页）、p74-top-slot-collapsed.png（折叠态整页）、
 *       p74-ribbon-baseline.png / p74-ribbon-top.png（功能区条带，逐像素证据）。
 * 日志：p74-top-slot-log.txt（每个 PASS/FAIL 与数字）。
 */
import { createHash } from 'node:crypto'
import { statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5171/'
const BASELINE = process.env.BIO_BASELINE_URL ?? 'http://127.0.0.1:5170/'
const VIEWPORT = { width: 1600, height: 1000 }
const DPR = 2

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex')
const samePng = (left, right) => left.equals(right)

async function openPage(url, { collectErrors = false } = {}) {
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: DPR })
  const errors = []
  if (collectErrors) {
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    page.on('pageerror', (error) => errors.push(String(error)))
    page.on('dialog', (dialog) => dialog.accept())
  }
  await page.goto(url, { waitUntil: 'load', timeout: 60000 })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 30000 })
  // 等首屏装配与视口尺寸稳定（workspace/面板由客户端插件异步挂上）
  await page.waitForTimeout(4200)
  return { page, errors }
}

/** 读功能区 / 布局几何与 top 槽位契约。 */
async function readMetrics(page) {
  return page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector)
      if (element === null) return null
      const box = element.getBoundingClientRect()
      return {
        x: Math.round(box.x * 100) / 100,
        y: Math.round(box.y * 100) / 100,
        width: Math.round(box.width * 100) / 100,
        height: Math.round(box.height * 100) / 100,
      }
    }
    const shell = document.querySelector('.bio-shell')
    const top = document.querySelector('.bio-slot-top')
    const topHead = top?.querySelector('.bio-slot-head') ?? null
    return {
      top: rect('.bio-slot-top'),
      ribbonHost: rect('.bio-ribbon-host'),
      ribbon: rect('.bio-shell-ribbon'),
      workRow: rect('.bio-work-row'),
      main: rect('.bio-slot-main'),
      canvas: rect('.bio-slot-main canvas'),
      status: rect('.bio-status'),
      shellFirstSlot: shell?.children[0]?.getAttribute('data-slot') ?? null,
      topIsHost: top !== null && top.classList.contains('bio-ribbon-host'),
      topHasRibbon: (top?.querySelectorAll('.bio-shell-ribbon').length ?? 0) === 1,
      topFirstChildIsBody:
        top?.children[0]?.classList.contains('bio-slot-body') ?? false,
      topHeadPresent: topHead !== null,
      topHeadDisplay: topHead === null ? null : getComputedStyle(topHead).display,
      ribbonTabCount: document.querySelectorAll('.bio-shell-ribbon-tab').length,
      ribbonGroupCount: document.querySelectorAll('.bio-shell-ribbon-group').length,
      ribbonCheckCount: document.querySelectorAll('.bio-ribbon-check').length,
      brand: document.querySelector('.bio-shell-ribbon-brand')?.textContent?.trim() ?? '',
      collapseButton: document.querySelector('.bio-shell-ribbon-collapse') !== null,
      activeTab: document.querySelector('.bio-shell-ribbon-tab.is-active')?.textContent?.trim() ?? '',
      leftWidth: Math.round((document.querySelector('.bio-col.is-left')?.getBoundingClientRect().width ?? 0) * 100) / 100,
      rightWidth: Math.round((document.querySelector('.bio-col.is-right')?.getBoundingClientRect().width ?? 0) * 100) / 100,
      bottomHeight: Math.round((document.querySelector('.bio-slot-bottom')?.getBoundingClientRect().height ?? 0) * 100) / 100,
      leftHidden: document.querySelector('.bio-col.is-left')?.classList.contains('is-hidden') ?? true,
      rightHidden: document.querySelector('.bio-col.is-right')?.classList.contains('is-hidden') ?? true,
      bottomHidden: document.querySelector('.bio-slot-bottom')?.classList.contains('is-hidden') ?? true,
    }
  })
}

const ribbonShot = async (page) => {
  const metrics = await readMetrics(page)
  const height = Math.ceil(metrics.ribbon?.height ?? 0)
  return page.screenshot({ clip: { x: 0, y: 0, width: VIEWPORT.width, height } })
}
const scrollY = (page) => page.evaluate(() => window.scrollY)
const screenshot = async (page, name) => {
  // 截整页前确保只滚到顶部：整页截图与视口滚动无关，但保持可复现
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: resolve(SHOT, `${name}.png`) })
  note(`SHOT ${name}.png（${statSync(resolve(SHOT, `${name}.png`)).size} 字节）`)
}

/* ───────────────────────── 0. 打开两页 ───────────────────────── */

const baseline = await openPage(BASELINE)
const current = await openPage(BASE, { collectErrors: true })
const baseBefore = await readMetrics(baseline.page)
const topBefore = await readMetrics(current.page)
note(`基线功能区：${JSON.stringify(baseBefore.ribbon)}`)
note(`本分支功能区：${JSON.stringify(topBefore.ribbon)}`)
note(`基线画布：${JSON.stringify(baseBefore.canvas)}；本分支画布：${JSON.stringify(topBefore.canvas)}`)
note(`滚动位置：基线 ${await scrollY(baseline.page)}，本分支 ${await scrollY(current.page)}`)

/* ───────────────────────── 1. DOM 契约 ───────────────────────── */

expect(topBefore.top !== null, '`.bio-slot-top` 存在')
expect(topBefore.topIsHost === true, '`.bio-slot-top` 同时是 `.bio-ribbon-host`')
expect(topBefore.topHasRibbon === true, 'top 槽位内含唯一功能区根节点 `.bio-shell-ribbon`')
expect(topBefore.topFirstChildIsBody === true, 'top 槽位第一个子节点是 `.bio-slot-body`')
expect(topBefore.shellFirstSlot === 'top', '.bio-shell 第一行是 top 槽位', String(topBefore.shellFirstSlot))
expect(topBefore.topHeadPresent === false, 'top 不建 `.bio-slot-head`（不是隐藏，是不存在）')
expect(
  topBefore.ribbon?.height === topBefore.top?.height,
  'top 槽位高度 = 功能区高度（没有多余外壳行）',
  `${topBefore.ribbon?.height} vs ${topBefore.top?.height}`,
)
expect(topBefore.ribbonTabCount === 8, '功能区 8 个选项卡仍在', String(topBefore.ribbonTabCount))
expect(topBefore.ribbonGroupCount > 0, '功能区分组仍在', String(topBefore.ribbonGroupCount))
expect(topBefore.ribbonCheckCount > 0, '勾选槽 `.bio-ribbon-check` 仍在', String(topBefore.ribbonCheckCount))
expect(topBefore.brand === 'bio', '品牌字标仍在功能区选项卡条最左', topBefore.brand)
expect(topBefore.collapseButton === true, '功能区折叠按钮仍在')
expect(topBefore.activeTab === '文件', '默认选项卡仍是「文件」', topBefore.activeTab)

/* ───────────────────────── 2. 外观与布局对比 ───────────────────────── */

const baseRibbon = await ribbonShot(baseline.page)
const topRibbon = await ribbonShot(current.page)
writeFileSync(resolve(SHOT, 'p74-ribbon-baseline.png'), baseRibbon)
writeFileSync(resolve(SHOT, 'p74-ribbon-top.png'), topRibbon)
note(`功能区条带 sha256：基线 ${sha(baseRibbon)}；本分支 ${sha(topRibbon)}`)
expect(samePng(baseRibbon, topRibbon), '功能区外观与基线逐像素一致（条带 PNG 字节相同）')

expect(topBefore.ribbon?.height === baseBefore.ribbon?.height, '功能区高度与基线一致', `${baseBefore.ribbon?.height} vs ${topBefore.ribbon?.height}`)
expect(topBefore.workRow?.height === baseBefore.workRow?.height, '工作行高度与基线一致', `${baseBefore.workRow?.height} vs ${topBefore.workRow?.height}`)
expect(topBefore.main?.height === baseBefore.main?.height, '主画布槽位高度与基线一致', `${baseBefore.main?.height} vs ${topBefore.main?.height}`)
expect(topBefore.canvas?.height === baseBefore.canvas?.height, 'canvas 高度与基线一致', `${baseBefore.canvas?.height} vs ${topBefore.canvas?.height}`)
expect(topBefore.status?.height === baseBefore.status?.height, '状态栏高度与基线一致', `${baseBefore.status?.height} vs ${topBefore.status?.height}`)
expect(topBefore.ribbon?.height === 122, '功能区展开高度 122px（ribbon.ts 的实际值）', String(topBefore.ribbon?.height))
expect(topBefore.canvas?.height === 659, '画布高度 659px', String(topBefore.canvas?.height))

await screenshot(current.page, 'p74-top-slot')

/* ───────────────────────── 3. 折叠 / 展开 ───────────────────────── */

await current.page.click('.bio-shell-ribbon-collapse')
await current.page.waitForTimeout(250)
const collapsed = await readMetrics(current.page)
const baseCollapsed = await (async () => {
  await baseline.page.click('.bio-shell-ribbon-collapse')
  await baseline.page.waitForTimeout(250)
  return readMetrics(baseline.page)
})()
note(`折叠后：功能区 ${collapsed.ribbon?.height}px，top ${collapsed.top?.height}px，画布 ${collapsed.canvas?.height}px`)
expect(collapsed.ribbon?.height === 28, '折叠后功能区高度 28px', String(collapsed.ribbon?.height))
expect(collapsed.top?.height === 28, '折叠后 top 槽位高度同步 28px', String(collapsed.top?.height))
expect(collapsed.canvas?.height === (topBefore.canvas?.height ?? 0) + 94, '折叠后画布增高 94px', `${topBefore.canvas?.height} → ${collapsed.canvas?.height}`)
expect(baseCollapsed.ribbon?.height === 28, '基线折叠后功能区也是 28px', String(baseCollapsed.ribbon?.height))
const collapsedBaseRibbon = await ribbonShot(baseline.page)
const collapsedTopRibbon = await ribbonShot(current.page)
expect(samePng(collapsedBaseRibbon, collapsedTopRibbon), '折叠态功能区外观与基线逐像素一致')
await screenshot(current.page, 'p74-top-slot-collapsed')

await current.page.click('.bio-shell-ribbon-collapse')
await current.page.waitForTimeout(250)
const expanded = await readMetrics(current.page)
expect(expanded.ribbon?.height === 122, '再展开恢复 122px', String(expanded.ribbon?.height))
expect(expanded.canvas?.height === topBefore.canvas?.height, '展开后画布高度恢复 659px', String(expanded.canvas?.height))
// 把基线也展开，避免后续对比受折叠状态影响
await baseline.page.click('.bio-shell-ribbon-collapse')

/* ───────────────────────── 4. F9 / F10 / F11 ───────────────────────── */

const pressAndRead = async (key) => {
  await current.page.keyboard.press(key)
  await current.page.waitForTimeout(120)
  return readMetrics(current.page)
}

const leftCollapsed = await pressAndRead('F9')
expect(leftCollapsed.leftHidden === true, 'F9 折叠左栏', String(leftCollapsed.leftHidden))
const leftRestored = await pressAndRead('F9')
expect(leftRestored.leftHidden === false, 'F9 再按展开左栏', String(leftRestored.leftHidden))

const bottomCollapsed = await pressAndRead('F10')
expect(bottomCollapsed.bottomHidden === true, 'F10 折叠底栏', String(bottomCollapsed.bottomHidden))
const bottomRestored = await pressAndRead('F10')
expect(bottomRestored.bottomHidden === false, 'F10 再按展开底栏', String(bottomRestored.bottomHidden))

const rightCollapsed = await pressAndRead('F11')
expect(rightCollapsed.rightHidden === true, 'F11 折叠右栏', String(rightCollapsed.rightHidden))
const rightRestored = await pressAndRead('F11')
expect(rightRestored.rightHidden === false, 'F11 再按展开右栏', String(rightRestored.rightHidden))

/* ───────────────────────── 5. 切选项卡 ───────────────────────── */

await current.page.locator('.bio-shell-ribbon-tab', { hasText: '分析' }).first().click()
await current.page.waitForTimeout(200)
const analysisTab = await readMetrics(current.page)
expect(analysisTab.activeTab === '分析', '点「分析」选项卡生效', analysisTab.activeTab)
expect(analysisTab.ribbon?.height === 122, '切选项卡不改变功能区高度', String(analysisTab.ribbon?.height))

await current.page.locator('.bio-shell-ribbon-tab', { hasText: '文件' }).first().click()
await current.page.waitForTimeout(200)
const fileTab = await readMetrics(current.page)
expect(fileTab.activeTab === '文件', '切回「文件」选项卡生效', fileTab.activeTab)

/* ───────────────────────── 6. 控制台 ───────────────────────── */

expect(current.errors.length === 0, '全程控制台 0 错误', current.errors.join(' | '))

/* ───────────────────────── 结果 ───────────────────────── */

const failed = checks.filter((check) => !check.pass)
note('')
note(`结果：${checks.length - failed.length} / ${checks.length} 通过`)
if (failed.length > 0) {
  note(`失败项：${failed.map((check) => check.label).join('；')}`)
  process.exitCode = 1
}
writeFileSync(resolve(SHOT, 'p74-top-slot-log.txt'), `${log.join('\n')}\n`)

await baseline.page.close()
await current.page.close()
await browser.close()
