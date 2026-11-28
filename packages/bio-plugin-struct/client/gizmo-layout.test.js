/**
 * gizmo 落点纯函数的单元测试（node --test，无 three、无 DOM）。
 *
 * P160 用户验收项是"坐标轴在三维视图**左上角**"，所以这里钉住：
 *
 *  1. 常见画布：CSS 左上角在画面 25% 以内（top < 25% 高、left < 25% 宽）；
 *  2. WebGL 视口原点在左下：`webgl.y + size + top === height`，换算不回退成
 *     右下角或左上角的 CSS 直接当 WebGL 用；
 *  3. 极小画布 / 坏输入：不抛异常、所有坐标 ≥ 0、方块不越出画布。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { GIZMO_MARGIN, GIZMO_SIZE, gizmoLayout } from './gizmo-layout.js'

/** 常见 1600×1000 视口：左上角、边距 14、边长 92。 */
test('1600×1000：gizmo 在 CSS 左上角，边距 14、边长 92', () => {
  const layout = gizmoLayout({ width: 1600, height: 1000 })
  assert.equal(layout.css.left, GIZMO_MARGIN)
  assert.equal(layout.css.top, GIZMO_MARGIN)
  assert.equal(layout.css.size, GIZMO_SIZE)
  assert.ok(layout.css.left < 1600 * 0.25, 'left 必须在画面 25% 以内')
  assert.ok(layout.css.top < 1000 * 0.25, 'top 必须在画面 25% 以内')
  assert.equal(layout.css.right, 14 + 92)
  assert.equal(layout.css.bottom, 14 + 92)
})

test('WebGL 坐标：原点左下，y = 画布高 − 上边距 − 边长', () => {
  const layout = gizmoLayout({ width: 1600, height: 1000 })
  assert.equal(layout.webgl.x, 14)
  assert.equal(layout.webgl.y, 1000 - 14 - 92)
  assert.equal(layout.webgl.width, 92)
  assert.equal(layout.webgl.height, 92)
  // 换算关系：CSS 上边距 + WebGL y + 边长 = 画布高。
  assert.equal(layout.css.top + layout.webgl.y + layout.webgl.height, 1000)
})

test('常见画布档位（1366×768 / 1920×1080 / 1034×659）都在左上 25% 内', () => {
  for (const [width, height] of [
    [1366, 768],
    [1920, 1080],
    [1034, 659],
  ]) {
    const layout = gizmoLayout({ width, height })
    assert.ok(layout.css.top < height * 0.25, `${width}×${height} top 越界`)
    assert.ok(layout.css.left < width * 0.25, `${width}×${height} left 越界`)
    assert.ok(layout.css.right <= width && layout.css.bottom <= height)
  }
})

test('极小画布 120×90：方块收到画布内，所有坐标非负', () => {
  const layout = gizmoLayout({ width: 120, height: 90 })
  assert.equal(layout.css.size, 90, '边长不能超过画布短边')
  assert.ok(layout.css.left >= 0 && layout.css.top >= 0)
  assert.ok(layout.css.right <= 120 && layout.css.bottom <= 90)
  assert.ok(layout.webgl.x >= 0 && layout.webgl.y >= 0)
})

test('0 尺寸画布：返回全 0，不排 NaN', () => {
  const layout = gizmoLayout({ width: 0, height: 0 })
  assert.deepEqual(layout.css, { left: 0, top: 0, right: 0, bottom: 0, size: 0 })
  assert.deepEqual(layout.webgl, { x: 0, y: 0, width: 0, height: 0 })
})

test('坏输入：缺字段 / NaN / Infinity / 负数 / 字符串都兜底，不抛异常', () => {
  for (const input of [
    undefined,
    null,
    {},
    { width: Number.NaN, height: Number.NaN },
    { width: Number.POSITIVE_INFINITY, height: -100 },
    { width: '1600', height: '1000', size: 'x', margin: 'y' },
    { width: 800, height: 600, size: -10, margin: -5 },
  ]) {
    const layout = gizmoLayout(input)
    for (const [name, value] of Object.entries({ ...layout.css, ...layout.webgl })) {
      assert.ok(Number.isFinite(value), `${name} 必须是有限数，输入 ${JSON.stringify(input)}`)
      assert.ok(value >= 0, `${name} 不能为负，输入 ${JSON.stringify(input)}`)
    }
  }
})
