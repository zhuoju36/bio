/**
 * 三维建模视图左上角坐标轴 gizmo 的**落点纯函数**测试（Node，不加载 three/DOM）。
 *
 * 验收/真机脚本依赖 `viewportDiagnostics()`；它与渲染共用这里的 `gizmoLayout`，
 * 因此这些断言等价于"画面里的坐标轴真在左上角、没被裁掉、没跑到右下角"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GIZMO_MARGIN, GIZMO_SIZE, gizmoLayout } from '../gizmo-layout.js'

test('gizmo：与结构视图同尺寸/边距，落在画布左上角', () => {
  assert.equal(GIZMO_SIZE, 92)
  assert.equal(GIZMO_MARGIN, 14)
  const layout = gizmoLayout({ width: 1200, height: 800 })
  assert.deepEqual(layout.css, {
    left: 14,
    top: 14,
    right: 106,
    bottom: 106,
    size: 92,
  })
  // CSS 左上角与 WebGL 左下角互为镜像。
  assert.equal(layout.webgl.y + layout.webgl.height + layout.css.top, 800)
  assert.equal(layout.webgl.x, layout.css.left)
  assert.equal(layout.webgl.width, layout.webgl.height)
})

test('gizmo：极小的画布把方块收回画布内，坐标不为负', () => {
  const tiny = gizmoLayout({ width: 40, height: 30 })
  assert.equal(tiny.css.size, 30)
  assert.equal(tiny.css.left, 10)
  assert.equal(tiny.css.top, 0)
  assert.equal(tiny.webgl.y, 0)
  assert.ok(tiny.webgl.x >= 0 && tiny.webgl.y >= 0)
  // 非负且不越界。
  assert.ok(tiny.css.right <= 40)
  assert.ok(tiny.css.bottom <= 30)
})

test('gizmo：坏输入（NaN/Infinity/负数/缺字段/非对象）回退默认，不把 NaN 写进视口', () => {
  const cases = [
    undefined,
    null,
    'x',
    { width: Number.NaN, height: Number.POSITIVE_INFINITY },
    { width: -100, height: -50 },
    { width: 800, height: 600, size: Number.NaN, margin: -5 },
    { width: 800, height: 600, size: 9999, margin: 9999 },
  ]
  for (const input of cases) {
    const layout = gizmoLayout(input)
    for (const value of [
      layout.css.left,
      layout.css.top,
      layout.css.right,
      layout.css.bottom,
      layout.css.size,
      layout.webgl.x,
      layout.webgl.y,
      layout.webgl.width,
      layout.webgl.height,
    ]) {
      assert.ok(Number.isFinite(value), `input=${JSON.stringify(input)} 出现非有限值 ${value}`)
      assert.ok(value >= 0, `input=${JSON.stringify(input)} 出现负值 ${value}`)
    }
  }
})

test('gizmo：显式尺寸覆盖只在画布容得下时生效', () => {
  const override = gizmoLayout({ width: 800, height: 600, size: 60, margin: 10 })
  assert.equal(override.css.size, 60)
  assert.equal(override.css.left, 10)
  assert.equal(override.css.top, 10)
  const clipped = gizmoLayout({ width: 100, height: 100, size: 200, margin: 10 })
  assert.equal(clipped.css.size, 100)
  assert.equal(clipped.webgl.x, 0)
  assert.equal(clipped.webgl.y, 0)
})
