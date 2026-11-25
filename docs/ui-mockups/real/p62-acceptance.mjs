/**
 * p62 真机验收：勾选指示改成 icon 前的 6px 圆点 + 分组首末外侧分隔线。
 *
 * 用法：先在本 worktree 起演示服务（5185），再
 *   node docs/ui-mockups/real/p62-acceptance.mjs
 *
 * 覆盖：
 *  1. 结果页 10 个结果视图按钮逐个点击：按钮宽 / 组跨度 / 组左沿 Δ=0.00px；
 *     勾选态是 6px 实心圆点、在 icon 左侧、槽内无 ✓ 字形、aria-pressed 同步；
 *  2. 视图页 4 个图层开关：勾选圆点 + 宽度不变；
 *  3. 建模页 4 条大按钮（构件/节点/支座/连接）进入/退出绘制：56px 宽不变、
 *     圆点在 icon 左上角（绝对定位）、标签 scrollWidth ≤ clientWidth；
 *  4. 分组面板：定义/结果/建模三个标签页的首组左侧、末组右侧各有 1px 线，
 *     与组间线同高同色；用运行时临时去掉两条新边框量出改造前后组宽；
 *  5. 窄窗口滚到最右：末组右侧线仍可见（截图 07）。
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
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5185/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
// deviceScaleFactor 2：截图（尤其 p62-01 的放大裁切）能看清 6px 圆点。
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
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

/** 功能区（选项卡条 + 内容区）的裁切截图，坐标用 viewport 像素。 */
const screenshotRibbon = async (name) => {
  const rect = await page.evaluate(() => {
    const root = document.querySelector('.bio-shell-ribbon')
    if (root === null) return null
    const box = root.getBoundingClientRect()
    return { x: box.x, y: box.y, width: box.width, height: box.height }
  })
  if (rect === null) throw new Error('找不到 .bio-shell-ribbon')
  await page.screenshot({ path: resolve(SHOT, name), clip: rect })
  note(`SHOT ${name}（功能区 ${rect.width.toFixed(0)}×${rect.height.toFixed(0)} css px @2x）`)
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

/**
 * 读一个按钮的布局、勾选槽与 CSS 圆点。
 * 圆点尺寸/颜色来自 getComputedStyle(slot, '::before')：这是渲染后的真实样式，
 * 而不是 RIBBON_STYLES 里的字符串。accent 色用临时探针把 CSS 变量解析成 rgb。
 */
const readCommand = (id) =>
  page.evaluate((commandId) => {
    const button = document.querySelector(`button[data-command="${commandId}"]`)
    if (button === null) return null
    const rect = button.getBoundingClientRect()
    const icon = button.querySelector('.bio-shell-ribbon-icon')
    const iconRect = icon === null ? null : icon.getBoundingClientRect()
    const label = button.querySelector('.bio-ribbon-label')
    const slot = button.querySelector('.bio-ribbon-check')
    if (slot === null) {
      return { width: rect.width, left: rect.left, height: rect.height, slot: null }
    }
    const slotRect = slot.getBoundingClientRect()
    const slotStyle = getComputedStyle(slot)
    const dot = getComputedStyle(slot, '::before')
    const ribbon = button.closest('.bio-shell-ribbon')
    let accent = ''
    if (ribbon !== null) {
      const probe = document.createElement('span')
      probe.style.color = 'var(--bio-ribbon-accent)'
      ribbon.append(probe)
      accent = getComputedStyle(probe).color
      probe.remove()
    }
    const center = (box) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
    return {
      width: rect.width,
      left: rect.left,
      height: rect.height,
      label: label === null ? null : label.textContent,
      labelClientWidth: label === null ? null : label.clientWidth,
      labelScrollWidth: label === null ? null : label.scrollWidth,
      icon:
        iconRect === null
          ? null
          : {
              left: iconRect.left,
              top: iconRect.top,
              right: iconRect.right,
              bottom: iconRect.bottom,
              ...center(iconRect),
            },
      slot: {
        text: slot.textContent,
        isOn: slot.classList.contains('is-on'),
        width: parseFloat(slotStyle.width),
        fontSize: parseFloat(slotStyle.fontSize),
        position: slotStyle.position,
        rect: {
          left: slotRect.left,
          top: slotRect.top,
          right: slotRect.right,
          bottom: slotRect.bottom,
          ...center(slotRect),
        },
        dot: {
          width: parseFloat(dot.width),
          height: parseFloat(dot.height),
          borderRadius: dot.borderRadius,
          background: dot.backgroundColor,
          opacity: dot.opacity,
        },
        accent,
      },
      pressed: button.getAttribute('aria-pressed'),
      probe: button.dataset.p62probe ?? null,
    }
  }, id)

/** 页面当前 tab 里某前缀按钮的宽度 + 组跨度（max right - min left）。 */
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
      return { count: buttons.length, span: maxRight - minLeft, minLeft, maxRight }
    },
    { tabId, labelPrefix },
  )

const widthOf = (command) => (command === null ? Number.NaN : command.width)
const closeTo = (a, b, tolerance = 0.01) => Math.abs(a - b) <= tolerance

/** 圆点的通用断言：6×6、50% 圆、accent 色、槽内无字形。 */
const expectDot = (command, id, kind) => {
  const slot = command === null ? null : command.slot
  expect(slot !== null && slot !== undefined, `${id} 有勾选槽`)
  if (slot === null || slot === undefined) return
  expect(slot.text === '', `${id} 槽内没有 ✓/● 字形文字`, JSON.stringify(slot.text))
  expect(
    slot.dot.width === 6 && slot.dot.height === 6,
    `${id} 圆点实测 6×6px`,
    `${slot.dot.width}×${slot.dot.height}`,
  )
  expect(slot.dot.borderRadius === '50%', `${id} 圆点是圆形`, slot.dot.borderRadius)
  expect(slot.dot.background === slot.accent, `${id} 圆点用 --bio-ribbon-accent`, `${slot.dot.background} vs ${slot.accent}`)
  expect(slot.dot.opacity === '1', `${id} 勾选时圆点 opacity=1`, slot.dot.opacity)
  expect(slot.width === slot.fontSize, `${id} 槽宽恒为 1em（= font-size）`, `${slot.width}/${slot.fontSize}`)
  expect(command.icon !== null, `${id} 有图标可比较位置`)
  if (command.icon === null) return
  if (kind === 'small') {
    expect(
      slot.rect.x < command.icon.left,
      `${id} 圆点在图标左侧（DOM 顺序在 icon 前）`,
      `dot.cx ${slot.rect.x.toFixed(2)} < icon.left ${command.icon.left.toFixed(2)}`,
    )
    expect(
      Math.abs(slot.rect.y - command.icon.y) <= 1,
      `${id} 圆点与图标垂直居中对齐`,
      `Δy ${Math.abs(slot.rect.y - command.icon.y).toFixed(2)}px`,
    )
  } else {
    expect(
      slot.rect.x < command.icon.left,
      `${id} 大按钮圆点在图标左上角（x）`,
      `dot.cx ${slot.rect.x.toFixed(2)} < icon.left ${command.icon.left.toFixed(2)}`,
    )
    expect(
      slot.rect.y < command.icon.top,
      `${id} 大按钮圆点在图标左上角（y）`,
      `dot.cy ${slot.rect.y.toFixed(2)} < icon.top ${command.icon.top.toFixed(2)}`,
    )
    expect(slot.position === 'absolute', `${id} 大按钮槽绝对定位（不占标签宽度）`, slot.position)
  }
}

const expectDotOff = (command, id) => {
  const slot = command === null ? null : command.slot
  expect(slot !== null && slot !== undefined, `${id} 有勾选槽`)
  if (slot === null || slot === undefined) return
  expect(slot.isOn === false, `${id} 未勾选时没有 is-on`, String(slot.isOn))
  expect(slot.dot.opacity === '0', `${id} 未勾选时圆点不可见（opacity 0）`, slot.dot.opacity)
  expect(slot.text === '', `${id} 未勾选槽内无文字`, JSON.stringify(slot.text))
}

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await wait(3500)
note(`打开演示：${BASE}`)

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
    if (button !== null) button.dataset.p62probe = 'kept'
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
      `（Δ ${leftDiff.toFixed(2)} px），槽 ${JSON.stringify(before.slot.text)} → ${JSON.stringify(after.slot.text)}，` +
      `is-on ${before.slot.isOn} → ${after.slot.isOn}，圆点 ${after.slot.dot.width}×${after.slot.dot.height}px`,
    )
  expect(widthDiff <= 0.01, `${id} 点击前后按钮宽度差 ≤ 0.01px`, `${widthDiff.toFixed(2)}px`)
  expect(spanDiff <= 0.01, `${id} 点击前后按钮组总宽不变`, `${spanDiff.toFixed(2)}px`)
  expect(leftDiff <= 0.01, `${id} 点击前后按钮组不位移（左沿不变）`, `${leftDiff.toFixed(2)}px`)
  expectDotOff(before, id)
  expectDot(after, id, 'small')
  expect(after.pressed === 'true', `${id} 勾选时 aria-pressed=true`, String(after.pressed))
  expect(before.pressed === 'false', `${id} 未勾选时 aria-pressed=false`, String(before.pressed))
  expect(
    before.slot.width === after.slot.width,
    `${id} 勾选前后槽宽完全相同`,
    `${before.slot.width} → ${after.slot.width}`,
  )
  expect(after.probe === 'kept', `${id} 点击后按钮节点未被重建（不重注册）`, String(after.probe))
  const checkedCount = await page.evaluate(() =>
    [...document.querySelectorAll('.bio-shell-ribbon-panel[data-tab="result"] .bio-ribbon-check')].filter(
      (slot) => slot.classList.contains('is-on'),
    ).length,
  )
  expect(checkedCount === 1, `${id} 点击后结果页恰好一个圆点显示`, String(checkedCount))
}

note(
  `结果页最大按钮宽度差：${maxResultDiff.toFixed(2)} px；最大组跨度差：${maxResultSpanDiff.toFixed(2)} px；` +
    `最大组左沿差：${maxResultLeftDiff.toFixed(2)} px`,
)
expect(maxResultDiff <= 0.01, '结果页 10 个按钮的最大宽度差 ≤ 0.01px', `${maxResultDiff.toFixed(2)}px`)
expect(maxResultSpanDiff <= 0.01, '结果页按钮组最大总宽差 ≤ 0.01px', `${maxResultSpanDiff.toFixed(2)}px`)
expect(maxResultLeftDiff <= 0.01, '结果页按钮组最大左沿差 ≤ 0.01px（页面不位移）', `${maxResultLeftDiff.toFixed(2)}px`)

// 勾选「弯矩 M_z」，裁切放大截图 01：圆点在 icon 左侧、6px 实心点。
await clickCommand('struct.result.moment-mz')
const checkedButton = await readCommand('struct.result.moment-mz')
expectDot(checkedButton, 'struct.result.moment-mz（截图）', 'small')
const crop = await page.evaluate(() => {
  const button = document.querySelector('button[data-command="struct.result.moment-mz"]')
  if (button === null) return null
  const rect = button.getBoundingClientRect()
  return {
    x: Math.max(0, rect.left - 18),
    y: Math.max(0, rect.top - 10),
    width: rect.width + 36,
    height: rect.height + 20,
  }
})
if (crop === null) throw new Error('找不到 M_z 按钮')
await page.screenshot({ path: resolve(SHOT, 'p62-01-dot-before-icon.png'), clip: crop })
note(
  `SHOT p62-01-dot-before-icon.png（M_z 按钮裁切放大 @2x：圆点 ${checkedButton.slot.dot.width}px，` +
    `槽 left ${checkedButton.slot.rect.left.toFixed(2)} < icon left ${checkedButton.icon.left.toFixed(2)}）`,
)
await screenshot('p62-04-width-stable.png')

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
        `is-on ${before.slot.isOn} → ${after.slot.isOn}，圆点 ${after.slot.dot.width}px`,
    )
    expect(widthDiff <= 0.01, `${id} ${round}：按钮宽度差 ≤ 0.01px`, `${widthDiff.toFixed(2)}px`)
    expect(spanDiff <= 0.01, `${id} ${round}：按钮组总宽不变`, `${spanDiff.toFixed(2)}px`)
    expect(leftDiff <= 0.01, `${id} ${round}：按钮组不位移（左沿不变）`, `${leftDiff.toFixed(2)}px`)
    expect(after.slot.isOn === !before.slot.isOn, `${id} ${round}：圆点显示状态翻转`, `${before.slot.isOn} → ${after.slot.isOn}`)
    if (after.slot.isOn) expectDot(after, id, 'small')
    else expectDotOff(after, id)
    expect(after.pressed === String(after.slot.isOn), `${id} ${round}：aria-pressed 同步`, String(after.pressed))
  }
}
note(
  `图层开关最大按钮宽度差：${maxLayerDiff.toFixed(2)} px；最大组跨度差：${maxLayerSpanDiff.toFixed(2)} px；` +
    `最大组左沿差：${maxLayerLeftDiff.toFixed(2)} px`,
)
expect(maxLayerDiff <= 0.01, '图层开关最大宽度差 ≤ 0.01px', `${maxLayerDiff.toFixed(2)}px`)
expect(maxLayerSpanDiff <= 0.01, '图层开关最大组总宽差 ≤ 0.01px', `${maxLayerSpanDiff.toFixed(2)}px`)
expect(maxLayerLeftDiff <= 0.01, '图层开关最大组左沿差 ≤ 0.01px（页面不位移）', `${maxLayerLeftDiff.toFixed(2)}px`)

// 让「显示荷载」保持勾选，截 02。
const loadsNow = await readCommand('struct.view.loads')
if (loadsNow.slot.isOn !== true) await clickCommand('struct.view.loads')
await screenshotRibbon('p62-02-small-toggle.png')

/* ── 3. 建模页：4 条大按钮进入/退出绘制 ──────────────────── */
await switchTab('model')
const LARGE_IDS = [
  'struct.model.member',
  'struct.model.node',
  'struct.model.support',
  'struct.model.link',
]
let maxLargeWidthDiff = 0
for (const id of LARGE_IDS) {
  const before = await readCommand(id)
  expect(before !== null, `${id} 存在`)
  expect(before.width >= 55.5 && before.width <= 56.5, `${id} 大按钮宽度是 56px`, String(before.width))
  expect(before.slot.position === 'absolute', `${id} 勾选槽绝对定位（不占标签宽度）`, before.slot.position)
  expect(
    before.labelScrollWidth <= before.labelClientWidth + 1,
    `${id} 标签未被截断（绘制前）`,
    `${before.labelScrollWidth} <= ${before.labelClientWidth}`,
  )
  await clickCommand(id)
  const drawing = await readCommand(id)
  const widthDiff = Math.abs(drawing.width - before.width)
  maxLargeWidthDiff = Math.max(maxLargeWidthDiff, widthDiff)
  expect(drawing.slot.isOn === true, `${id} 进入绘制后 is-on`, String(drawing.slot.isOn))
  expect(drawing.pressed === 'true', `${id} 绘制中 aria-pressed=true`, String(drawing.pressed))
  expect(closeTo(drawing.width, before.width), `${id} 进入绘制态按钮宽度不变（56px）`, `${before.width.toFixed(2)} → ${drawing.width.toFixed(2)}`)
  expect(
    drawing.labelScrollWidth <= drawing.labelClientWidth + 1,
    `${id} 标签未被截断（绘制中）`,
    `${drawing.labelScrollWidth} <= ${drawing.labelClientWidth}`,
  )
  expectDot(drawing, id, 'large')
  if (id === 'struct.model.member') {
    await screenshotRibbon('p62-03-large-draw.png')
  }
  await clickCommand(id)
  const exited = await readCommand(id)
  expect(exited.slot.isOn === false, `${id} 退出绘制后 is-on 去掉`, String(exited.slot.isOn))
  expect(closeTo(exited.width, before.width), `${id} 退出绘制按钮宽度不变`, String(exited.width))
  note(`  大按钮 ${id}：宽 ${before.width.toFixed(2)} → ${drawing.width.toFixed(2)} → ${exited.width.toFixed(2)} px，槽 ${drawing.slot.position}`)
}
expect(maxLargeWidthDiff <= 0.01, '建模页 4 条大按钮进入/退出绘制最大宽度差 ≤ 0.01px', `${maxLargeWidthDiff.toFixed(2)}px`)

/* ── 4. 分组面板首/末外侧分隔线 ───────────────────────────── */
const readGroupLayout = (tabId) =>
  page.evaluate((id) => {
    const panel = document.querySelector(`.bio-shell-ribbon-panel[data-tab="${id}"]`)
    const body = document.querySelector('.bio-shell-ribbon-body')
    if (panel === null || body === null) return null
    const groups = [...panel.children].filter((element) =>
      element.classList.contains('bio-shell-ribbon-group'),
    )
    if (groups.length === 0) return null
    const bodyRect = body.getBoundingClientRect()
    const bodyStyle = getComputedStyle(body)
    const read = (group) => {
      const rect = group.getBoundingClientRect()
      const style = getComputedStyle(group)
      const label = group.querySelector('.bio-shell-ribbon-group-label')
      const button = group.querySelector('button[data-command]')
      return {
        label: label === null ? '' : label.textContent,
        left: rect.left,
        right: rect.right,
        width: rect.width,
        height: rect.height,
        borderLeftWidth: parseFloat(style.borderLeftWidth),
        borderRightWidth: parseFloat(style.borderRightWidth),
        borderLeftColor: style.borderLeftColor,
        borderRightColor: style.borderRightColor,
        buttonWidth: button === null ? null : button.getBoundingClientRect().width,
        buttonCount: group.querySelectorAll('button[data-command]').length,
      }
    }
    const current = groups.map(read)
    const panelWidth = panel.getBoundingClientRect().width
    // 运行时还原"改造前"：首组去掉刚加的 border-left、末组去掉保留的 border-right。
    const first = groups[0]
    const last = groups[groups.length - 1]
    first.style.borderLeftWidth = '0px'
    last.style.borderRightWidth = '0px'
    void panel.offsetWidth
    const old = groups.map(read)
    const oldPanelWidth = panel.getBoundingClientRect().width
    first.style.borderLeftWidth = ''
    last.style.borderRightWidth = ''
    void panel.offsetWidth
    return {
      count: groups.length,
      current,
      old,
      panelWidth,
      oldPanelWidth,
      body: {
        left: bodyRect.left,
        right: bodyRect.right,
        borderLeftWidth: parseFloat(bodyStyle.borderLeftWidth),
        borderRightWidth: parseFloat(bodyStyle.borderRightWidth),
        scrollWidth: body.scrollWidth,
        clientWidth: body.clientWidth,
      },
    }
  }, tabId)

const SEPARATOR_TABS = [
  ['define', '定义'],
  ['result', '结果'],
  ['model', '建模'],
]
for (const [tabId, tabName] of SEPARATOR_TABS) {
  await switchTab(tabId)
  const layout = await readGroupLayout(tabId)
  expect(layout !== null, `${tabName}页有分组`)
  if (layout === null) continue
  const { current, old, count } = layout
  const first = current[0]
  const last = current[current.length - 1]
  const interior = current[1] ?? last
  note(
    `  ${tabName}页：${count} 个分组；首组宽 ${old[0].width.toFixed(2)} → ${first.width.toFixed(2)}，` +
      `末组宽 ${old[old.length - 1].width.toFixed(2)} → ${last.width.toFixed(2)}；` +
      `面板宽 ${layout.oldPanelWidth.toFixed(2)} → ${layout.panelWidth.toFixed(2)}`,
  )
  expect(count >= 2, `${tabName}页至少 2 个分组（首/末线才可区分）`, String(count))
  expect(
    first.borderLeftWidth === 1,
    `${tabName}页首组左侧有 1px 分隔线`,
    `${first.borderLeftWidth}px`,
  )
  expect(
    last.borderRightWidth === 1,
    `${tabName}页末组右侧有 1px 分隔线（不再被 :last-child 抑制）`,
    `${last.borderRightWidth}px`,
  )
  expect(
    interior.borderRightWidth === 1,
    `${tabName}页组间线仍是 1px`,
    `${interior.borderRightWidth}px`,
  )
  expect(
    first.borderLeftColor === interior.borderRightColor,
    `${tabName}页首组左线与组间线同色`,
    `${first.borderLeftColor} vs ${interior.borderRightColor}`,
  )
  expect(
    last.borderRightColor === interior.borderRightColor,
    `${tabName}页末组右线与组间线同色`,
    `${last.borderRightColor} vs ${interior.borderRightColor}`,
  )
  const heights = current.map((group) => group.height)
  expect(
    Math.max(...heights) - Math.min(...heights) <= 0.01,
    `${tabName}页所有组的线同高（组高一致）`,
    heights.map((value) => value.toFixed(2)).join(' / '),
  )
  expect(
    layout.body.borderLeftWidth === 0 && layout.body.borderRightWidth === 0,
    `${tabName}页容器没有左右边框（首/末线不会与容器双线）`,
    `${layout.body.borderLeftWidth}/${layout.body.borderRightWidth}`,
  )
  // 改造前后：首组 +1px（左）、末组 +1px（右），按钮宽度不受影响。
  expect(
    Math.abs(first.width - old[0].width - 1) <= 0.01,
    `${tabName}页首组因左侧线 +1px`,
    `${old[0].width.toFixed(2)} → ${first.width.toFixed(2)}`,
  )
  expect(
    Math.abs(last.width - old[old.length - 1].width - 1) <= 0.01,
    `${tabName}页末组因右侧线 +1px`,
    `${old[old.length - 1].width.toFixed(2)} → ${last.width.toFixed(2)}`,
  )
  expect(
    first.buttonWidth === old[0].buttonWidth &&
      last.buttonWidth === old[old.length - 1].buttonWidth,
    `${tabName}页首/末组按钮宽度不受外侧线影响`,
    `${first.buttonWidth} / ${last.buttonWidth}`,
  )
  expect(
    Math.abs(layout.panelWidth - layout.oldPanelWidth - 2) <= 0.01,
    `${tabName}页面板总宽只因两条外侧线 +2px`,
    `${layout.oldPanelWidth.toFixed(2)} → ${layout.panelWidth.toFixed(2)}`,
  )
  // 线在可见区域内：首组左沿 ≥ 内容区左沿（不贴容器外框、不双线）。
  const firstBorderX = first.left
  expect(
    firstBorderX >= layout.body.left && firstBorderX <= layout.body.right,
    `${tabName}页首组左线在内容区内`,
    `${firstBorderX.toFixed(2)} ∈ [${layout.body.left.toFixed(2)}, ${layout.body.right.toFixed(2)}]`,
  )
  expect(
    last.right <= layout.body.right + 0.01,
    `${tabName}页末组右线在内容区内`,
    `${last.right.toFixed(2)} ≤ ${layout.body.right.toFixed(2)}`,
  )
  note(
    `  线位置：首组 left ${first.left.toFixed(2)}（body left ${layout.body.left.toFixed(2)}），` +
      `末组 right ${last.right.toFixed(2)}（body right ${layout.body.right.toFixed(2)}）`,
  )

  if (tabId === 'define') await screenshotRibbon('p62-05-group-outer-separators.png')
  if (tabId === 'result') await screenshotRibbon('p62-06-result-separators.png')
}

/* ── 5. 窄窗口横滚到最右：末组右线仍可见 ─────────────────── */
await page.setViewportSize({ width: 640, height: 900 })
await switchTab('define')
await wait(400)
const scrollInfo = await page.evaluate(() => {
  const body = document.querySelector('.bio-shell-ribbon-body')
  if (body === null) return null
  body.scrollLeft = body.scrollWidth
  return {
    scrollWidth: body.scrollWidth,
    clientWidth: body.clientWidth,
    scrollLeft: body.scrollLeft,
  }
})
await wait(250)
expect(scrollInfo !== null, '窄窗口下找到内容区')
if (scrollInfo !== null) {
  expect(
    scrollInfo.scrollWidth > scrollInfo.clientWidth,
    '640px 窗口下功能区确实横向溢出',
    `${scrollInfo.scrollWidth} > ${scrollInfo.clientWidth}`,
  )
  const endInfo = await page.evaluate(() => {
    const body = document.querySelector('.bio-shell-ribbon-body')
    const panel = document.querySelector('.bio-shell-ribbon-panel[data-tab="define"]')
    if (body === null || panel === null) return null
    const groups = [...panel.children].filter((element) =>
      element.classList.contains('bio-shell-ribbon-group'),
    )
    const last = groups[groups.length - 1]
    if (last === undefined) return null
    const bodyRect = body.getBoundingClientRect()
    const lastRect = last.getBoundingClientRect()
    const style = getComputedStyle(last)
    return {
      scrollLeft: body.scrollLeft,
      maxScroll: body.scrollWidth - body.clientWidth,
      bodyLeft: bodyRect.left,
      bodyRight: bodyRect.right,
      lastLeft: lastRect.left,
      lastRight: lastRect.right,
      lastBorderRightWidth: parseFloat(style.borderRightWidth),
      lastBorderRightColor: style.borderRightColor,
    }
  })
  expect(endInfo !== null, '能读到末组位置')
  if (endInfo !== null) {
    note(
      `  横滚到最右：scrollLeft ${endInfo.scrollLeft.toFixed(2)} / max ${endInfo.maxScroll.toFixed(2)}；` +
        `末组 right ${endInfo.lastRight.toFixed(2)}，内容区 right ${endInfo.bodyRight.toFixed(2)}`,
    )
    expect(Math.abs(endInfo.scrollLeft - endInfo.maxScroll) <= 1, '已滚到最右', `${endInfo.scrollLeft}/${endInfo.maxScroll}`)
    expect(endInfo.lastBorderRightWidth === 1, '最右端末组右线仍是 1px', `${endInfo.lastBorderRightWidth}px`)
    expect(
      endInfo.lastRight <= endInfo.bodyRight + 0.01 && endInfo.lastRight >= endInfo.bodyRight - 24,
      '最右端末组右线仍可见（在内容区可见范围内）',
      `${endInfo.lastRight.toFixed(2)} vs body right ${endInfo.bodyRight.toFixed(2)}`,
    )
    expect(
      endInfo.lastLeft < endInfo.bodyRight,
      '末组整体在最右端可见',
      `${endInfo.lastLeft.toFixed(2)} < ${endInfo.bodyRight.toFixed(2)}`,
    )
    await screenshotRibbon('p62-07-ribbon-scrolled-end.png')
  }
}
await page.setViewportSize({ width: 1600, height: 1000 })
await wait(250)

/* ── 汇总 ─────────────────────────────────────────────────── */
expect(consoleErrors.length === 0, '控制台 0 错误', consoleErrors.join(' | '))

const failed = checks.filter((check) => !check.pass)
note('')
note(
  `最大值汇总：结果页按钮 Δ=${maxResultDiff.toFixed(2)}px、组宽 Δ=${maxResultSpanDiff.toFixed(2)}px、` +
    `组左沿 Δ=${maxResultLeftDiff.toFixed(2)}px；图层开关按钮 Δ=${maxLayerDiff.toFixed(2)}px、` +
    `组宽 Δ=${maxLayerSpanDiff.toFixed(2)}px、组左沿 Δ=${maxLayerLeftDiff.toFixed(2)}px；` +
    `大按钮绘制态 Δ=${maxLargeWidthDiff.toFixed(2)}px`,
)
writeFileSync(resolve(SHOT, 'p62-verify-log.txt'), `${log.join('\n')}\n`)
note(`${checks.length - failed.length}/${checks.length} 条断言通过；控制台错误 ${consoleErrors.length} 条`)
if (failed.length > 0) process.exitCode = 1

await browser.close()
