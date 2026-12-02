/**
 * 色标布局纯函数的单元测试（node --test，无 three、无 DOM）。
 *
 * 只钉**决策点**，不冒充真机外观（竖条/刻度的实际像素由 Playwright 截图验收）：
 *
 *  1. 常见画布（1600×900 左右）：条宽 18–22、条高 328（P340 翻倍），刻度在左、条在右；
 *  2. 大值在上：`legendGradientCss` 必须是 `linear-gradient(to top, …)`；
 *  3. P160 后不再给右下角 gizmo 留位：坐标轴在左上角，色标贴右缘且不越下缘；
 *  4. 窄窗口（< 1200）：高度降到 240（P340 翻倍后的窄版）；
 *  5. 极小画布（< 400 宽 / 很矮）：给降级值，**所有坐标 ≥ 0**、不抛异常；
 *  6. 畸形输入（缺字段 / NaN / Infinity / 负数 / null）：兜底为有限数。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LEGEND_BAR_HEIGHT,
  LEGEND_BAR_HEIGHT_NARROW,
  LEGEND_BAR_WIDTH,
  legendGradientCss,
  legendLayout,
} from './legend-layout.js'

/** 常见画布上的一条基线断言：尺寸、贴右、非负、不越下缘。 */
function assertCommonLayout(layout, width, height, { barHeight }) {
  assert.ok(layout.barWidth >= 18 && layout.barWidth <= 22, `条宽越界：${layout.barWidth}`)
  assert.equal(layout.barHeight, barHeight)
  assert.equal(layout.tickSide, 'left', '刻度文字在条左侧、颜色条在右')
  assert.ok(layout.left >= 0 && layout.top >= 0, '左/上坐标不能为负')
  assert.ok(layout.left + layout.barWidth <= width, '竖条不能越出画布右缘')
  assert.ok(layout.barBottom <= height, `色标越过画布下缘：条底 ${layout.barBottom}`)
  assert.equal(layout.degraded, false)
}

test('常见画布 1600×900：竖条 20×328，贴右、刻度在左、不越下缘', () => {
  const layout = legendLayout({ width: 1600, height: 900 })
  assertCommonLayout(layout, 1600, 900, { barHeight: LEGEND_BAR_HEIGHT })
  assert.equal(layout.barWidth, LEGEND_BAR_WIDTH)
  // 块贴在右缘：刻度列（左）+ 间隙 + 条（右）+ 右留白正好吃完宽度。
  assert.equal(
    layout.left + layout.tickWidth + layout.tickGap + layout.barWidth + 12,
    1600,
  )
  assert.equal(layout.barLeft, layout.left + layout.tickWidth + layout.tickGap)
  // 高度预算里给标题与脚注留了空间，标题不会压住条。
  assert.ok(layout.barTop >= layout.top + layout.titleHeight)
})

test('常见画布 1366×768 与 1920×1080：尺寸不变、整块仍在画布内', () => {
  for (const [width, height] of [
    [1366, 768],
    [1920, 1080],
  ]) {
    const layout = legendLayout({ width, height })
    assertCommonLayout(layout, width, height, { barHeight: LEGEND_BAR_HEIGHT })
  }
})

test('窄窗口 1000×700：条高降到 240（仍为翻倍比例），仍在画布内', () => {
  const layout = legendLayout({ width: 1000, height: 700 })
  assertCommonLayout(layout, 1000, 700, { barHeight: LEGEND_BAR_HEIGHT_NARROW })
  assert.equal(layout.barWidth, 18, '窄窗口条宽 18px（仍在 18–22 内）')
  assert.equal(layout.barHeight, 240)
})

test('窄窗口按**整个窗口**判定：1600×1000 窗口里的 1034px 画布仍用 328 高', () => {
  // 真实 1600px 演示页：左右栏吃掉 500 多像素，画布只有 ~1034px。若按画布宽
  // 判窄屏，正常桌面窗口会永远显示 240px 的矮色标。
  const layout = legendLayout({ width: 1034, height: 659, windowWidth: 1600 })
  assertCommonLayout(layout, 1034, 659, { barHeight: LEGEND_BAR_HEIGHT })
  // 标题/脚注可以向左伸展，但绝不能越出画布左缘、也不能伸进右栏。
  assert.ok(layout.labelWidth >= layout.titleWidth)
  assert.ok(layout.left + layout.titleWidth - layout.labelWidth >= 0)
})

test('窄窗口判定用 windowWidth：窗口 1100 时即使画布很宽也用 240 高', () => {
  // 窗口宽 1100 时画布不可能真有 1000+，这里用超宽画布钉住"判定依据是窗口"。
  assert.equal(
    legendLayout({ width: 1600, height: 900, windowWidth: 1100 }).barHeight,
    LEGEND_BAR_HEIGHT_NARROW,
  )
  assert.equal(
    legendLayout({ width: 1600, height: 900, windowWidth: 1200 }).barHeight,
    LEGEND_BAR_HEIGHT,
  )
})

test('1200 是分界：1199 降级为窄版，1200 用正常高度（P340 翻倍后 240/328）', () => {
  assert.equal(legendLayout({ width: 1199, height: 800 }).barHeight, LEGEND_BAR_HEIGHT_NARROW)
  assert.equal(legendLayout({ width: 1200, height: 800 }).barHeight, LEGEND_BAR_HEIGHT)
})

test('大值在上：竖直色标的渐变方向固定为 to top', () => {
  const css = legendGradientCss({ min: 0, max: 1.074, mode: 'magnitude' })
  assert.match(css, /^linear-gradient\(to top,/)
  // 停靠点从 min 排到 max：首个 rgb(...) 是 min 的颜色，最后一个是 max 的颜色，
  // 而在 `to top` 下后者位于顶端 —— 这就是"大值在上"。
  assert.equal(css.split(',').length >= 5, true)
  // 退化范围不抛异常，仍是竖直方向。
  assert.match(legendGradientCss({ min: 0, max: 0, degenerate: true }), /^linear-gradient\(to top,/)
  assert.match(legendGradientCss(null), /^linear-gradient\(to top,/)
})

test('P160：色标只贴右缘，不再给右下角 gizmo 留位（gizmo 已移到左上）', () => {
  // 同一画布高度下，色标不再被右下角 gizmo 挤短：328 能放下就用满。
  const layout = legendLayout({ width: 1600, height: 900 })
  assert.equal(layout.barHeight, LEGEND_BAR_HEIGHT)
  // 竖直居中偏下，但整块不越过下缘；顶端仍留 12px。
  assert.ok(layout.top >= 12)
  assert.ok(layout.barBottom + 12 <= 900)
})

test('极小画布 320×200（< 400）：给降级值，所有坐标非负、不抛异常', () => {
  const layout = legendLayout({ width: 320, height: 200 })
  assert.equal(layout.degraded, true)
  for (const [name, value] of Object.entries({
    left: layout.left,
    top: layout.top,
    barWidth: layout.barWidth,
    barHeight: layout.barHeight,
    barTop: layout.barTop,
    barBottom: layout.barBottom,
  })) {
    assert.ok(Number.isFinite(value) && value >= 0, `${name} 不能为负/NaN：${value}`)
  }
  assert.ok(layout.barWidth >= 18 && layout.barWidth <= 22)
  assert.ok(layout.left + layout.barWidth <= 320, '画布再小也不能越出右缘')
  assert.ok(layout.barBottom <= 200, '画布再小也不能越出下缘')
})

test('极小画布 300×500（只有宽度退化）：条仍能放，坐标非负', () => {
  const layout = legendLayout({ width: 300, height: 500 })
  assert.equal(layout.degraded, true)
  assert.ok(layout.left >= 0 && layout.top >= 0)
  assert.ok(layout.barHeight > 0)
  assert.ok(layout.barBottom <= 500)
})

test('畸形输入：缺字段 / NaN / Infinity / 负数 / null 都兜底成有限非负数', () => {
  for (const input of [
    undefined,
    null,
    {},
    { width: Number.NaN, height: Number.NaN },
    { width: Number.POSITIVE_INFINITY, height: -100 },
    { width: '1600', height: '900', windowWidth: 'x' },
  ]) {
    const layout = legendLayout(input)
    for (const [name, value] of Object.entries(layout)) {
      if (name === 'tickSide' || name === 'degraded') continue
      assert.ok(Number.isFinite(value), `${name} 必须是有限数，输入 ${JSON.stringify(input)}`)
      assert.ok(value >= 0, `${name} 不能为负，输入 ${JSON.stringify(input)}`)
    }
    assert.equal(layout.tickSide, 'left')
  }
})
