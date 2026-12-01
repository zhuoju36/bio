/**
 * 体块显示开关（P315）的纯函数契约。
 *
 * 关键点只有一条：非法值必须回落到**显示**（`show`），不能把模型藏掉；
 * 这个判定同时被视口的几何构建与结果层使用，两处必须同一口径。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_SOLID_DISPLAY_MODE,
  SOLID_DISPLAY_MODES,
  isSolidDisplayMode,
  solidDisplayPath,
} from './solid-display.js'

test('体块显示模式：show / hidden 白名单，缺省 show', () => {
  assert.deepEqual([...SOLID_DISPLAY_MODES], ['show', 'hidden'])
  assert.equal(DEFAULT_SOLID_DISPLAY_MODE, 'show')
  assert.equal(isSolidDisplayMode('show'), true)
  assert.equal(isSolidDisplayMode('hidden'), true)
  assert.equal(isSolidDisplayMode('wire'), false)
  assert.equal(isSolidDisplayMode(undefined), false)
})

test('solidDisplayPath：非法值按显示处理，只有显式 hidden 才隐藏', () => {
  assert.equal(solidDisplayPath('show'), 'show')
  assert.equal(solidDisplayPath('hidden'), 'hidden')
  for (const bad of [undefined, null, 'wire', '', 0, {}]) {
    assert.equal(solidDisplayPath(bad), 'show', `${String(bad)} 必须回落到显示`)
  }
})
