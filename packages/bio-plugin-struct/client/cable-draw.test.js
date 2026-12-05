/**
 * P4-A：「索」绘制命令复用框架的两点状态机，但落点是 `kind:'cable'`。
 *
 * 纯状态机测试（不碰视口 / DOM）：toggle → click → confirm-member，effect 里
 * 带 `mode: 'cable'`，视口据此创建索而不是框架。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DRAW_MODES,
  clickDraw,
  createDrawState,
  drawCommandTitle,
  drawPreview,
  toggleDrawMode,
} from './draw.js'

function snap(point, ref) {
  return { kind: 'grid', point, ref }
}

test('索是合法绘制模式：toggle 后 mode=cable，按钮标题是「索」', () => {
  const { state, changed } = toggleDrawMode(createDrawState(), DRAW_MODES.cable)
  assert.equal(changed, true)
  assert.equal(state.mode, 'cable')
  assert.equal(drawCommandTitle(DRAW_MODES.cable, state), '✓ 绘制中')
  assert.equal(drawCommandTitle(DRAW_MODES.cable, createDrawState()), '索')
})

test('两点绘制：confirm-member 的 effect.mode=cable（视口据此创建索）', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.cable)
  const first = clickDraw(state, snap([0, 0, 0]))
  state = first.state
  assert.equal(first.effect.type, 'start-member')
  const second = clickDraw(state, snap([10, 0, 0]))
  assert.equal(second.effect.type, 'confirm-member')
  assert.equal(second.effect.mode, 'cable')
  assert.deepEqual(second.effect.start, [0, 0, 0])
  assert.deepEqual(second.effect.end, [10, 0, 0])
})

test('框架与索共用橡皮筋；零长度仍拒绝', () => {
  let { state } = toggleDrawMode(createDrawState(), DRAW_MODES.cable)
  state = clickDraw(state, snap([1, 2, 3])).state
  const preview = drawPreview({ ...state, cursor: snap([4, 6, 8]) })
  assert.ok(preview.length > 0)
  const same = clickDraw(state, snap([1, 2, 3]))
  assert.equal(same.effect.type, 'reject')
})
