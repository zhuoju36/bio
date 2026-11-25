/**
 * p60 验收：功能区勾选态不再改变按钮宽度。
 *
 * 用法：先在本 worktree 起演示服务（5187），再
 *   node docs/ui-mockups/real/p60-acceptance.mjs
 *
 * 端到端走真实 UI（Playwright + 本机缓存里的 Chromium）：
 *  1. 结果页 10 个结果视图按钮逐个点击：按钮宽度、按钮组总宽差 ≤ 0.5px；
 *  2. 视图页 4 个图层开关各开/关一次：同样断言（「自重」不是功能区图层，无此命令）；
 *  3. 建模页「构件」进入/退出绘制：大按钮 56px 宽不变、勾选槽绝对定位、标签不截断；
 *  4. 每类都断言勾选槽 `bio-ribbon-check` 存在、宽度恒为 1em（等于槽 font-size）、
 *     勾选/未勾选只换文字；点击后按钮节点不被重建（dataset 探针还在）。
 *  5. 截图 p60-01…04，逐按钮宽度前后值写 `p60-verify-log.txt`。
 *
 * 用 DOM click（不是 locator.click）触发：locator 会为"滚入视口"改变横向滚动，
 * 那会污染按钮组的位置测量；这里要测的正是"页面不位移"。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5187/'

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

const wait = (ms) => page.waitForTimeout(ms)
const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

const clickCommand = async (id) => {
  const found = await page.evaluate((commandId) => {
    const button = document.querySelector(`button[data-command="${commandId}"]`)
    if (button === null) return false
    button.click()
    return true
  }, id)
  expect(found, `按钮存在且可点击：${id}`)
  await wait(220)
}

/**
 * 读一个按钮的布局与勾选槽状态。
 * rect 用 viewport 坐标；slotWidth 是 computed width（必须恒为 1em，即等于槽的
 * computed font-size；小按钮继承外壳字号，所以具体是 12.5px 而不是 12px）。
 */
const readCommand = (id) =>
  page.evaluate((commandId) => {
    const button = document.querySelector(`button[data-command="${commandId}"]`)
    if (button === null) return null
    const rect = button.getBoundingClientRect()
    const slot = button.querySelector('.bio-ribbon-check')
    const label = button.querySelector('.bio-ribbon-label')
    return {
      width: rect.width,
      left: rect.left,
      top: rect.top,
      height: rect.height,
      slot: slot === null ? null : slot.textContent,
      slotWidth: slot === null ? null : getComputedStyle(slot).width,
      slotFontSize: slot === null ? null : getComputedStyle(slot).fontSize,
      slotPosition: slot === null ? null : getComputedStyle(slot).position,
      label: label === null ? null : label.textContent,
      labelClientWidth: label === null ? null : label.clientWidth,
      labelScrollWidth: label === null ? null : label.scrollWidth,
      checkedClass: button.querySelector('.bio-ribbon-check') !== null,
      probe: button.dataset.p60probe ?? null,
    }
  }, id)

/** 页面当前 tab 里所有按钮的宽度 + 组跨度（max right - min left）。 */
const readTabLayout = (tabId, labelPrefix) =>
  page.evaluate(
    ({ tabId: id, labelPrefix: prefix }) => {
      const panel = document.querySelector(`.bio-shell-ribbon-panel[data-tab="${id}"]`)
      if (panel === null) return null
      const buttons = [...panel.querySelectorAll('button[data-command]')].filter((button) =>
        button.getAttribute('data-command').startsWith(prefix),
      )
      if (buttons.length === 0) return null
      const rects = buttons.map((button) => button.getBoundingClientRect())
      const minLeft = Math.min(...rects.map((rect) => rect.left))
      const maxRight = Math.max(...rects.map((rect) => rect.right))
      return {
        count: buttons.length,
        span: maxRight - minLeft,
        minLeft,
        maxRight,
        widths: rects.map((rect) => rect.width),
      }
    },
    { tabId, labelPrefix },
  )

const widthOf = (command) => (command === null ? Number.NaN : command.width)
const closeTo = (a, b, tolerance = 0.5) => Math.abs(a - b) <= tolerance

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await wait(3500)
note(`打开演示：${BASE}`)

const activeTab = () =>
  page.evaluate(() =>
    document.querySelector('.bio-shell-ribbon-tab.is-active')?.getAttribute('data-tab'),
  )

const switchTab = async (tab) => {
  await page.evaluate((tabId) => {
    document.querySelector(`.bio-shell-ribbon-tab[data-tab="${tabId}"]`)?.click()
  }, tab)
  await wait(400)
  expect((await activeTab()) === tab, `已切到 ${tab} 页`)
}

/* ── 1. 结果页：10 个结果视图按钮逐个点击 ─────────────────── */
const RESULT_VIEW_IDS = [
  'struct.result.none',
  'struct.result.deformation',
  'struct.result.moment-my',
  'struct.result.moment-mz',
  'struct.result.shear-y',
  'struct.result.shear-z',
  'struct.result.axial',
  'struct.result.torsion',
  'struct.result.stress',
  'struct.result.mode',
]

await switchTab('result')
for (const id of RESULT_VIEW_IDS) {
  await page.evaluate((commandId) => {
    const button = document.querySelector(`button[data-command="${commandId}"]`)
    if (button !== null) button.dataset.p60probe = 'kept'
  }, id)
}
const resultButtonsBefore = await page.evaluate(() =>
  [...document.querySelectorAll('.bio-shell-ribbon-panel[data-tab="result"] button[data-command]')]
    .filter((button) => button.getAttribute('data-command').startsWith('struct.result.'))
    .map((button) => button.getAttribute('data-command')),
)
expect(
  RESULT_VIEW_IDS.every((id) => resultButtonsBefore.includes(id)),
  '结果页 10 个结果视图按钮都在（9 视图 + 振型）',
  resultButtonsBefore.join(' | '),
)

let maxResultDiff = 0
let maxResultSpanDiff = 0
let maxResultLeftDiff = 0
for (const id of RESULT_VIEW_IDS) {
  await page.evaluate((commandId) => {
    const button = document.querySelector(`button[data-command="${commandId}"]`)
    if (button !== null) button.dataset.p60probe = 'kept'
  }, id)
  const before = await readCommand(id)
  const layoutBefore = await readTabLayout('result', 'struct.result.')
  await clickCommand(id)
  const after = await readCommand(id)
  const layoutAfter = await readTabLayout('result', 'struct.result.')

  const widthDiff = Math.abs(widthOf(after) - widthOf(before))
  const spanDiff = Math.abs(layoutAfter.span - layoutBefore.span)
  const leftDiff = Math.abs(layoutAfter.minLeft - layoutBefore.minLeft)
  maxResultDiff = Math.max(maxResultDiff, widthDiff)
  maxResultSpanDiff = Math.max(maxResultSpanDiff, spanDiff)
  maxResultLeftDiff = Math.max(maxResultLeftDiff, leftDiff)
  note(
    `  结果视图 ${id}：宽 ${widthOf(before).toFixed(2)} → ${widthOf(after).toFixed(2)}` +
      `（Δ ${widthDiff.toFixed(2)} px），组跨度 ${layoutBefore.span.toFixed(2)} → ${layoutAfter.span.toFixed(2)}` +
      `（Δ ${spanDiff.toFixed(2)} px），组左沿 ${layoutBefore.minLeft.toFixed(2)} → ${layoutAfter.minLeft.toFixed(2)}` +
      `（Δ ${leftDiff.toFixed(2)} px），槽 ${JSON.stringify(before.slot)} → ${JSON.stringify(after.slot)}（${after.slotWidth}）`,
  )
  expect(widthDiff <= 0.5, `${id} 点击前后按钮宽度差 ≤ 0.5px`, `${widthDiff.toFixed(2)}px`)
  expect(spanDiff <= 0.5, `${id} 点击前后按钮组总宽不变`, `${spanDiff.toFixed(2)}px`)
  expect(leftDiff <= 0.5, `${id} 点击前后按钮组不位移（左沿不变）`, `${leftDiff.toFixed(2)}px`)
  expect(after.slot === '✓', `${id} 点击后勾选槽显示 ✓`, JSON.stringify(after.slot))
  expect(
    before.slotWidth === before.slotFontSize && after.slotWidth === after.slotFontSize,
    `${id} 勾选槽宽恒为 1em（= font-size）`,
    `${before.slotWidth}/${before.slotFontSize} → ${after.slotWidth}/${after.slotFontSize}`,
  )
  expect(before.slotWidth === after.slotWidth, `${id} 勾选前后槽宽完全相同`, `${before.slotWidth} → ${after.slotWidth}`)
  expect(after.probe === 'kept', `${id} 点击后按钮节点未被重建（不重注册）`, String(after.probe))
  // 同一时刻只有当前视图一个 ✓。
  const checkedCount = await page.evaluate(() =>
    [...document.querySelectorAll('.bio-shell-ribbon-panel[data-tab="result"] .bio-ribbon-check')].filter(
      (slot) => slot.textContent === '✓',
    ).length,
  )
  expect(checkedCount === 1, `${id} 点击后结果页恰好一个勾选`, String(checkedCount))
}

note(
  `结果页最大按钮宽度差：${maxResultDiff.toFixed(2)} px；最大组跨度差：${maxResultSpanDiff.toFixed(2)} px；` +
    `最大组左沿差：${maxResultLeftDiff.toFixed(2)} px`,
)
expect(maxResultDiff <= 0.5, '结果页 10 个按钮的最大宽度差 ≤ 0.5px', `${maxResultDiff.toFixed(2)}px`)
expect(maxResultSpanDiff <= 0.5, '结果页按钮组最大总宽差 ≤ 0.5px', `${maxResultSpanDiff.toFixed(2)}px`)
expect(maxResultLeftDiff <= 0.5, '结果页按钮组最大左沿差 ≤ 0.5px（页面不位移）', `${maxResultLeftDiff.toFixed(2)}px`)

// 截图 01：弯矩 M_z 为当前视图（勾选）；02：切到「变形」后 M_z 未勾选。
await clickCommand('struct.result.moment-mz')
await switchTab('result')
const checkedShot = await readCommand('struct.result.moment-mz')
note(`截图 01：M_z 勾选槽=${JSON.stringify(checkedShot.slot)}，宽=${checkedShot.width.toFixed(2)}`)
expect(checkedShot.slot === '✓', '截图 01 的当前视图按钮处于勾选态')
await screenshot('p60-01-result-checked.png')

await clickCommand('struct.result.deformation')
const unchecked = await readCommand('struct.result.moment-mz')
note(`截图 02：切到变形后 M_z 勾选槽=${JSON.stringify(unchecked.slot)}，宽=${unchecked.width.toFixed(2)}`)
expect(unchecked.slot === '', '截图 02 的 M_z 已取消勾选（槽清空但仍占位）')
expect(
  closeTo(unchecked.width, checkedShot.width),
  'M_z 勾选/未勾选两种状态宽度一致',
  `${checkedShot.width.toFixed(2)} vs ${unchecked.width.toFixed(2)}`,
)
await screenshot('p60-02-result-unchecked.png')

/* ── 2. 视图页：图层开关开/关 ─────────────────────────────── */
const LAYER_IDS = [
  'struct.view.loads',
  'struct.view.labels',
  'struct.view.supports',
  'struct.view.grid',
]
note('说明：功能区图层只有 显示荷载/标签/支座/网格（+显示模式）；「自重」不是功能区图层，故无此命令。')
await switchTab('view')
let maxLayerDiff = 0
let maxLayerSpanDiff = 0
let maxLayerLeftDiff = 0
for (const id of LAYER_IDS) {
  for (const round of ['开', '关']) {
    const before = await readCommand(id)
    const layoutBefore = await readTabLayout('view', 'struct.view.')
    await clickCommand(id)
    const after = await readCommand(id)
    const layoutAfter = await readTabLayout('view', 'struct.view.')
    const widthDiff = Math.abs(widthOf(after) - widthOf(before))
    const spanDiff = Math.abs(layoutAfter.span - layoutBefore.span)
    const leftDiff = Math.abs(layoutAfter.minLeft - layoutBefore.minLeft)
    maxLayerDiff = Math.max(maxLayerDiff, widthDiff)
    maxLayerSpanDiff = Math.max(maxLayerSpanDiff, spanDiff)
    maxLayerLeftDiff = Math.max(maxLayerLeftDiff, leftDiff)
    note(
      `  图层 ${id}（${round}）：宽 ${widthOf(before).toFixed(2)} → ${widthOf(after).toFixed(2)}（Δ ${widthDiff.toFixed(2)} px），` +
        `组跨度 Δ ${spanDiff.toFixed(2)} px，组左沿 Δ ${leftDiff.toFixed(2)} px，` +
        `槽 ${JSON.stringify(before.slot)} → ${JSON.stringify(after.slot)}（${after.slotWidth}）`,
    )
    expect(widthDiff <= 0.5, `${id} ${round}：按钮宽度差 ≤ 0.5px`, `${widthDiff.toFixed(2)}px`)
    expect(spanDiff <= 0.5, `${id} ${round}：按钮组总宽不变`, `${spanDiff.toFixed(2)}px`)
    expect(leftDiff <= 0.5, `${id} ${round}：按钮组不位移（左沿不变）`, `${leftDiff.toFixed(2)}px`)
    expect(
      after.slotWidth === after.slotFontSize && before.slotWidth === after.slotWidth,
      `${id} 勾选槽宽恒为 1em（= font-size，前后不变）`,
      `${before.slotWidth}/${after.slotWidth}（font ${after.slotFontSize}）`,
    )
    // grid 初始就是开的：用"翻转"断言，别把初始值写死。
    expect(
      after.slot === (before.slot === '✓' ? '' : '✓'),
      `${id} ${round}：勾选槽文字翻转正确`,
      `${JSON.stringify(before.slot)} → ${JSON.stringify(after.slot)}`,
    )
  }
}
note(
  `图层开关最大按钮宽度差：${maxLayerDiff.toFixed(2)} px；最大组跨度差：${maxLayerSpanDiff.toFixed(2)} px；` +
    `最大组左沿差：${maxLayerLeftDiff.toFixed(2)} px`,
)
expect(maxLayerDiff <= 0.5, '图层开关最大宽度差 ≤ 0.5px', `${maxLayerDiff.toFixed(2)}px`)
expect(maxLayerSpanDiff <= 0.5, '图层开关最大组总宽差 ≤ 0.5px', `${maxLayerSpanDiff.toFixed(2)}px`)
expect(maxLayerLeftDiff <= 0.5, '图层开关最大组左沿差 ≤ 0.5px（页面不位移）', `${maxLayerLeftDiff.toFixed(2)}px`)

// 让「显示荷载」保持勾选，截图层开关图。
const loadsNow = await readCommand('struct.view.loads')
if (loadsNow.slot !== '✓') await clickCommand('struct.view.loads')
const viewLayout = await readTabLayout('view', 'struct.view.')
note(`截图 03：显示荷载勾选=${(await readCommand('struct.view.loads')).slot}，视图页按钮 ${viewLayout.count} 个`)
await screenshot('p60-03-layer-toggle.png')

/* ── 3. 建模页：进入/退出绘制（大按钮 56px） ──────────────── */
await switchTab('model')
const MEMBER_ID = 'struct.model.member'
const memberBefore = await readCommand(MEMBER_ID)
note(`大按钮 ${MEMBER_ID}：宽=${memberBefore.width.toFixed(2)}，标签=${JSON.stringify(memberBefore.label)}，槽=${JSON.stringify(memberBefore.slot)}，槽定位=${memberBefore.slotPosition}`)
expect(memberBefore.width >= 55.5 && memberBefore.width <= 56.5, '大按钮宽度是 56px', String(memberBefore.width))
expect(memberBefore.slotPosition === 'absolute', '大按钮勾选槽绝对定位（不占标签宽度）', String(memberBefore.slotPosition))
expect(memberBefore.label === '构件', '大按钮标题是纯工具名（无 ✓）', String(memberBefore.label))
expect(
  memberBefore.labelScrollWidth <= memberBefore.labelClientWidth + 1,
  '大按钮标签未被截断（加槽前）',
  `${memberBefore.labelScrollWidth} <= ${memberBefore.labelClientWidth}`,
)

await clickCommand(MEMBER_ID)
const memberDrawing = await readCommand(MEMBER_ID)
expect(memberDrawing.slot === '✓', '进入绘制后勾选槽显示 ✓', JSON.stringify(memberDrawing.slot))
expect(
  closeTo(memberDrawing.width, memberBefore.width),
  '进入绘制态按钮宽度不变（56px）',
  `${memberBefore.width.toFixed(2)} → ${memberDrawing.width.toFixed(2)}`,
)
expect(
  memberDrawing.labelScrollWidth <= memberDrawing.labelClientWidth + 1,
  '大按钮标签未被截断（加槽后、绘制中）',
  `${memberDrawing.labelScrollWidth} <= ${memberDrawing.labelClientWidth}`,
)
await screenshot('p60-04-draw-state.png')

await clickCommand(MEMBER_ID)
const memberExited = await readCommand(MEMBER_ID)
expect(memberExited.slot === '', '退出绘制后勾选槽清空', JSON.stringify(memberExited.slot))
expect(closeTo(memberExited.width, memberBefore.width), '退出绘制按钮宽度不变', String(memberExited.width))
note(`绘制态宽度：${memberBefore.width.toFixed(2)} / ${memberDrawing.width.toFixed(2)} / ${memberExited.width.toFixed(2)} px`)

/* ── 汇总 ─────────────────────────────────────────────────── */
expect(consoleErrors.length === 0, '控制台 0 错误', consoleErrors.join(' | '))

const failed = checks.filter((check) => !check.pass)
note('')
note(
  `最大值汇总：结果页按钮 Δ=${maxResultDiff.toFixed(2)}px、组宽 Δ=${maxResultSpanDiff.toFixed(2)}px、组左沿 Δ=${maxResultLeftDiff.toFixed(2)}px；` +
    `图层开关按钮 Δ=${maxLayerDiff.toFixed(2)}px、组宽 Δ=${maxLayerSpanDiff.toFixed(2)}px、组左沿 Δ=${maxLayerLeftDiff.toFixed(2)}px；` +
    `绘制大按钮 Δ=${Math.abs(memberDrawing.width - memberBefore.width).toFixed(2)}px`,
)
writeFileSync(resolve(SHOT, 'p60-verify-log.txt'), `${log.join('\n')}\n`)
note(`${checks.length - failed.length}/${checks.length} 条断言通过；控制台错误 ${consoleErrors.length} 条`)
if (failed.length > 0) process.exitCode = 1

await browser.close()
