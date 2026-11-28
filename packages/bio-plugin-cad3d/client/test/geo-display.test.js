/**
 * 显示模式状态机测试（M7）。
 *
 * 钉住的契约：
 *  - 循环顺序固定：着色 → 线框 → 半透明 → 着色；
 *  - 未知/缺省值归一到着色，循环从着色开始，不抛异常；
 *  - 标签与状态栏文案唯一来源，半透明透明度是固定 0.25。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DISPLAY_GHOST_OPACITY,
  DISPLAY_MODES,
  DISPLAY_MODE_LABELS,
  displayModeLabel,
  formatDisplayState,
  isDisplayMode,
  nextDisplayMode,
  normalizeDisplayMode,
} from '../geo-display.js'

test('模式表：三个模式、顺序固定、常量冻结', () => {
  assert.deepEqual([...DISPLAY_MODES], ['shaded', 'wireframe', 'ghost'])
  assert.ok(Object.isFrozen(DISPLAY_MODES))
  assert.ok(Object.isFrozen(DISPLAY_MODE_LABELS))
  assert.equal(DISPLAY_MODE_LABELS.shaded, '着色')
  assert.equal(DISPLAY_MODE_LABELS.wireframe, '线框')
  assert.equal(DISPLAY_MODE_LABELS.ghost, '半透明')
  assert.equal(DISPLAY_GHOST_OPACITY, 0.25)
})

test('nextDisplayMode：着色 → 线框 → 半透明 → 着色', () => {
  assert.equal(nextDisplayMode('shaded'), 'wireframe')
  assert.equal(nextDisplayMode('wireframe'), 'ghost')
  assert.equal(nextDisplayMode('ghost'), 'shaded')
  // 连续循环两次回到终点，且中间不漏模式。
  const visited = []
  let mode = 'shaded'
  for (let step = 0; step < 6; step += 1) {
    mode = nextDisplayMode(mode)
    visited.push(mode)
  }
  assert.deepEqual(visited, ['wireframe', 'ghost', 'shaded', 'wireframe', 'ghost', 'shaded'])
})

test('未知值：归一到着色再循环，不抛异常', () => {
  assert.equal(isDisplayMode('shaded'), true)
  assert.equal(isDisplayMode('ghost'), true)
  assert.equal(isDisplayMode('wireframe'), true)
  assert.equal(isDisplayMode('hidden'), false)
  assert.equal(isDisplayMode(undefined), false)
  assert.equal(isDisplayMode(null), false)

  assert.equal(normalizeDisplayMode('???'), 'shaded')
  assert.equal(normalizeDisplayMode(undefined), 'shaded')
  assert.equal(normalizeDisplayMode(42), 'shaded')
  assert.equal(nextDisplayMode('???'), 'wireframe')
  assert.equal(nextDisplayMode(undefined), 'wireframe')
  assert.equal(nextDisplayMode(null), 'wireframe')
})

test('标签与状态栏文案', () => {
  assert.equal(displayModeLabel('shaded'), '着色')
  assert.equal(displayModeLabel('wireframe'), '线框')
  assert.equal(displayModeLabel('ghost'), '半透明')
  assert.equal(displayModeLabel('unknown'), '着色')
  assert.equal(formatDisplayState('shaded'), '显示：着色')
  assert.equal(formatDisplayState('wireframe'), '显示：线框')
  assert.equal(formatDisplayState('ghost'), '显示：半透明')
  assert.equal(formatDisplayState('unknown'), '显示：着色')
})
