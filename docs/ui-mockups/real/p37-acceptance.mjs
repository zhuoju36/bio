/**
 * 三项 UI 优化（右侧竖色标 / 结果页分组 / 深色滚动条）的**真实浏览器**验收脚本（p37）。
 *
 * 用法：先起演示服务（本分支代码，5299），再
 *   node docs/ui-mockups/real/p37-acceptance.mjs
 *
 * 本机没有系统 Chrome，Chromium 来自 Playwright 缓存（显式 executablePath）。
 *
 * 两个启动参数是**为截图服务的**，不影响被测代码：
 *  - `ignoreDefaultArgs: ['--hide-scrollbars']`：Playwright 默认给 Chromium
 *    加 `--hide-scrollbars`，否则"滚动条样式"这一项根本截不到；
 *  - `--disable-features=OverlayScrollbar`：避免 Linux 的 overlay 滚动条在
 *    静止时自动隐藏。
 *
 * 断言只读真实 UI（DOM 几何 / 计算样式 / 按钮文字），不直接改 store 或文档。
 */
import assertStrict from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5299/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox', '--disable-features=OverlayScrollbar'],
  ignoreDefaultArgs: ['--hide-scrollbars'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}

const assert = (condition, message) => {
  if (!condition) throw new Error(`验收失败：${message}`)
}

const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

/**
 * 读取当前色标几何（全部相对 `.bio-viewport` 左上角，单位 CSS 像素）。
 *
 * 返回 `null` 表示色标没显示——那本身就是失败，由调用方断言。
 */
const colorbarGeometry = () =>
  page.evaluate(() => {
    const viewport = document.querySelector('.bio-viewport')
    if (viewport === null) return null
    const box = viewport.getBoundingClientRect()
    const colorbar = [...viewport.children].find(
      (child) => child.style.display === 'block' && child.innerHTML.includes('linear-gradient'),
    )
    if (colorbar === undefined) return null
    const bar = [...colorbar.querySelectorAll('div')].find((element) => {
      const style = getComputedStyle(element)
      return style.backgroundImage.includes('linear-gradient') && element.getBoundingClientRect().width <= 30
    })
    if (bar === undefined) return null
    const ticksBox = bar.nextElementSibling
    const spans = [...ticksBox.querySelectorAll('span')]
    const rect = (element) => {
      const r = element.getBoundingClientRect()
      return { left: r.left - box.left, top: r.top - box.top, right: r.right - box.left, bottom: r.bottom - box.top, width: r.width, height: r.height }
    }
    const barRect = rect(bar)
    const colorbarRect = rect(colorbar)
    const title = colorbar.querySelector('div')
    const tickList = spans.map((span) => ({ text: span.textContent, ...rect(span) }))
    const gizmoLeft = box.width - 14 - 92
    return {
      viewport: { width: box.width, height: box.height },
      colorbar: colorbarRect,
      title: { text: title?.textContent ?? '', ...(title === null ? {} : rect(title)) },
      bar: { ...barRect, background: getComputedStyle(bar).backgroundImage },
      ticks: tickList,
      tickLeft: Math.min(...tickList.map((tick) => tick.left)),
      gizmoTop: box.height - 14 - 92,
      gizmoLeft,
    }
  })

/** 结果页分组：组名、成员按钮文字、边框、按钮是否同一行。 */
const resultGroups = () =>
  page.evaluate(() => {
    const panel = document.querySelector('.bio-shell-ribbon-panel[data-tab="result"]')
    if (panel === null || panel.hidden) return null
    const groups = [...panel.querySelectorAll('.bio-shell-ribbon-group')].map((group) => {
      const items = group.querySelector('.bio-shell-ribbon-items')
      const buttons = [...group.querySelectorAll('button')]
      return {
        label: group.querySelector('.bio-shell-ribbon-group-label')?.textContent ?? '',
        commands: buttons.map((button) => button.dataset.command ?? ''),
        titles: buttons.map((button) => button.querySelector('.bio-shell-ribbon-title')?.textContent ?? ''),
        borderRight: getComputedStyle(group).borderRightWidth,
        rows: new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top))).size,
        itemsWidth: items?.getBoundingClientRect().width ?? 0,
      }
    })
    const body = document.querySelector('.bio-shell-ribbon-body')
    return {
      groups,
      scrollWidth: body?.scrollWidth ?? 0,
      clientWidth: body?.clientWidth ?? 0,
    }
  })

// ── 打开演示并等模型就绪 ────────────────────────────────────
await page.goto(BASE, { waitUntil: 'domcontentloaded' })
await page.waitForFunction(
  () => {
    const viewport = document.querySelector('.bio-viewport')
    return viewport !== null && viewport.textContent.includes('原始构架')
  },
  { timeout: 30000 },
)
await page.waitForTimeout(2500)

// ═══ 验收 1：变形视图的右侧竖色标 ═════════════════════════════
note('\n① 变形视图：色标在右侧竖直、大值在上、刻度在条右侧、不压 gizmo')
const deform = await colorbarGeometry()
assert(deform !== null, '变形视图没有显示色标')
assert(deform.title.text.includes('位移 |u| (mm)'), `色标标题不对：${deform.title.text}`)
assert(deform.bar.background.startsWith('linear-gradient(to top'), `色标不是竖直方向：${deform.bar.background}`)
assert(deform.bar.width >= 18 && deform.bar.width <= 22, `竖条宽度越界：${deform.bar.width}`)
assert(deform.bar.height >= 140 && deform.bar.height <= 180, `竖条高度越界：${deform.bar.height}`)
assert(deform.tickLeft > deform.bar.right, '刻度文字不在竖条右侧')
assert(deform.ticks.length >= 3, `刻度少于 3 档：${deform.ticks.map((tick) => tick.text)}`)
// 上→下 = max → min；文本与纵坐标同时确认"大值在上"。
assertStrict.equal(deform.ticks[0].text, '1.074')
assertStrict.equal(deform.ticks.at(-1).text, '0.000')
for (let index = 1; index < deform.ticks.length; index += 1) {
  assert(deform.ticks[index].top > deform.ticks[index - 1].top, '刻度没有按上大下小排列')
}
assert(deform.colorbar.right <= deform.viewport.width + 0.5, '色标越出画布右缘')
assert(deform.bar.bottom + 12 <= deform.gizmoTop, `色标压住 gizmo：条底 ${deform.bar.bottom}，gizmo 上沿 ${deform.gizmoTop}`)
note(`  标题「${deform.title.text}」 条 ${deform.bar.width}×${deform.bar.height} @ (${deform.colorbar.left}, ${deform.colorbar.top})`)
note(`  刻度（上→下）：${deform.ticks.map((tick) => tick.text).join(' / ')}；条底到 gizmo 上沿 ${(deform.gizmoTop - deform.bar.bottom).toFixed(1)}px`)
await screenshot('p37-01-deformation-vertical-colorbar.png')

// ═══ 验收 2：结果页三个分组 + 1600px 不折行 ═══════════════════
note('\n② 结果页：变形与模态 / 内力 / 应力 三组清楚可见，1600px 不折行')
await page.getByText('结果', { exact: true }).first().click()
await page.waitForTimeout(500)
const groups = await resultGroups()
assert(groups !== null, '结果选项卡没有可见的功能区面板')
assert(
  JSON.stringify(groups.groups.map((group) => group.label)) ===
    JSON.stringify(['变形与模态', '内力', '应力', '输出', '工况']),
  `分组顺序不对：${groups.groups.map((group) => group.label).join(' / ')}`,
)
const expected = new Map([
  ['变形与模态', ['struct.result.deformation', 'struct.result.mode', 'struct.result.mode-order']],
  ['内力', ['struct.result.moment-my', 'struct.result.moment-mz', 'struct.result.shear-y', 'struct.result.shear-z', 'struct.result.axial', 'struct.result.torsion']],
  ['应力', ['struct.result.stress']],
  ['输出', ['struct.result.table', 'struct.result.report']],
  ['工况', ['struct.result.case']],
])
for (const group of groups.groups) {
  const want = expected.get(group.label)
  assert(want !== undefined, `出现未知分组 ${group.label}`)
  assert(
    JSON.stringify(group.commands) === JSON.stringify(want),
    `${group.label} 的成员不对：${group.commands.join(', ')}`,
  )
  assertStrict.equal(group.rows, 1, `${group.label} 组按钮折行了（按钮 top 不止一行）`)
  if (group.label !== '工况') {
    assertStrict.notEqual(group.borderRight, '0px', `${group.label} 组缺少右侧分界线`)
  }
}
assert(groups.scrollWidth <= groups.clientWidth, `1600px 下功能区分组超宽（${groups.scrollWidth} > ${groups.clientWidth}）`)
note(`  分组：${groups.groups.map((group) => `${group.label}(${group.commands.length})`).join(' · ')}`)
note(`  功能区内容宽 ${groups.scrollWidth}px / 可用 ${groups.clientWidth}px；每组按钮均单行`)
await screenshot('p37-02-result-groups-1600.png')

// ═══ 验收 3：左栏模型树 / 底栏表格的深色细滚动条 ═══════════════
note('\n③ 滚动条：左栏模型树与底栏表格都是深色细条')
// 展开树的全部组，制造纵向溢出（真实 UI 操作：点组标题）。
const headers = page.locator('.bio-tree-group-header')
for (let index = 0; index < (await headers.count()); index += 1) {
  const header = headers.nth(index)
  if ((await header.innerText()).startsWith('▸')) {
    await header.click()
    await page.waitForTimeout(80)
  }
}
const tree = await page.evaluate(() => {
  const element = document.querySelector('.bio-tree-scroll')
  const style = getComputedStyle(element)
  return { scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, scrollbarWidth: style.scrollbarWidth, scrollbarColor: style.scrollbarColor }
})
assert(tree.scrollHeight > tree.clientHeight, '左栏模型树没有溢出，截不到滚动条')
assertStrict.equal(tree.scrollbarWidth, 'thin', `左栏滚动条不是 thin：${tree.scrollbarWidth}`)
assert(tree.scrollbarColor.includes('rgb(38, 49, 61)'), `左栏滑块颜色不是 --bio-line：${tree.scrollbarColor}`)
await page.locator('.bio-tree-scroll').evaluate((element) => {
  element.scrollTop = 120
})
await page.waitForTimeout(120)
await page.locator('.bio-slot-left').screenshot({ path: resolve(SHOT, 'p37-03a-tree-scrollbar.png') })
note('SHOT p37-03a-tree-scrollbar.png')

const table = await page.evaluate(() => {
  const element = document.querySelector('.bio-table-content')
  const style = getComputedStyle(element)
  return { scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, scrollbarWidth: style.scrollbarWidth, scrollbarColor: style.scrollbarColor }
})
assert(table.scrollHeight > table.clientHeight, '底栏表格没有纵向溢出')
assertStrict.equal(table.scrollbarWidth, 'thin', `底栏滚动条不是 thin：${table.scrollbarWidth}`)
assert(table.scrollbarColor.includes('rgb(38, 49, 61)'), `底栏滑块颜色不是 --bio-line：${table.scrollbarColor}`)
await page.locator('.bio-table-content').evaluate((element) => {
  element.scrollTop = 24
  element.scrollLeft = 80
})
await page.waitForTimeout(120)
await page.locator('.bio-slot-bottom').screenshot({ path: resolve(SHOT, 'p37-03b-table-scrollbar.png') })
note('SHOT p37-03b-table-scrollbar.png')
// 放大截一张右下角：8px 细条在整图里容易被压成 1px，放大后便于对照。
await page.screenshot({
  path: resolve(SHOT, 'p37-03c-scrollbar-zoom.png'),
  clip: { x: 1130, y: 780, width: 320, height: 180 },
})
note('SHOT p37-03c-scrollbar-zoom.png')

// ═══ 验收 4：窄窗口 1200×800（以及 <1200 的 120px 降级） ═══════
note('\n④ 窄窗口：色标不重叠右栏、不越界')
await page.setViewportSize({ width: 1200, height: 800 })
await page.waitForTimeout(700)
await page.evaluate(() => window.scrollTo(0, 0))
const narrow = await colorbarGeometry()
assert(narrow !== null, '窄窗口下色标消失了')
assert(narrow.bar.left >= 0 && narrow.bar.right <= narrow.viewport.width, '窄窗口下色标越界')
assert(narrow.colorbar.left >= 0, '窄窗口下色标标题越出左缘')
assert(narrow.bar.bottom + 12 <= narrow.gizmoTop, '窄窗口下色标压住 gizmo')
const viewportBox = await page.locator('.bio-viewport').boundingBox()
const rightColBox = await page.locator('.bio-col.is-right').boundingBox()
assert(viewportBox !== null && rightColBox !== null, '窄窗口下取不到画布/右栏矩形')
assert(viewportBox.x + viewportBox.width <= rightColBox.x + 0.5, '画布与右栏重叠')
note(`  1200×800：条 ${narrow.bar.width}×${narrow.bar.height}，右缘 ${narrow.bar.right.toFixed(0)} / 画布宽 ${narrow.viewport.width.toFixed(0)}，条底到 gizmo ${(narrow.gizmoTop - narrow.bar.bottom).toFixed(1)}px`)
await screenshot('p37-04a-narrow-1200x800.png')

await page.setViewportSize({ width: 1100, height: 800 })
await page.waitForTimeout(700)
const narrower = await colorbarGeometry()
assert(narrower !== null, '1100px 下色标消失了')
assertStrict.equal(narrower.bar.height, 120, `<1200px 窗口色标应降到 120px，实际 ${narrower.bar.height}`)
assert(narrower.bar.left >= 0 && narrower.bar.right <= narrower.viewport.width, '1100px 下色标越界')
assert(narrower.bar.bottom + 12 <= narrower.gizmoTop, '1100px 下色标压住 gizmo')
note(`  1100×800：条 ${narrower.bar.width}×${narrower.bar.height}（窄屏降级 120px），不越界、不压 gizmo`)
await screenshot('p37-04b-narrow-1100x800.png')

// ═══ 验收 5：控制台 0 错误 ═════════════════════════════════
note('\n⑤ 控制台错误')
writeFileSync(resolve(SHOT, 'p37-console-errors.txt'), `${JSON.stringify(consoleErrors, null, 2)}\n`)
assert(consoleErrors.length === 0, `控制台有 ${consoleErrors.length} 条错误：${consoleErrors[0] ?? ''}`)
note('  ✓ 控制台 0 错误')

writeFileSync(resolve(SHOT, 'p37-verify-log.txt'), `${log.join('\n')}\n`)
note(`\n验收日志：${resolve(SHOT, 'p37-verify-log.txt')}`)
await browser.close()
