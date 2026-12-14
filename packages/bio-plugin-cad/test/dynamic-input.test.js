/**
 * ADR-0068 M3：动态输入 HUD 的纯逻辑与状态栏开关测试。
 *
 * 只测纯函数契约（格式化/可见性/定位/偏好读写）与状态栏项的点击语义，
 * DOM 与视口接线在 viewport.smoke.test.js 里覆盖。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DYNAMIC_INPUT_PREFERENCE_KEY,
  buildDynamicInputText,
  formatAngleDegrees,
  formatDraftEcho,
  formatLength,
  formatMeasurement,
  measureReference,
  placeDynamicInput,
  readDynamicInputPreference,
  shouldShowDynamicInput,
  writeDynamicInputPreference,
} from '../client/dynamic-input.js'
import { createCadStatusItems } from '../client/status.js'

test('动态输入：长度/角度按世界坐标格式化，角度归一到 0–360°', () => {
  assert.equal(formatLength(1234.5), '1234.5')
  assert.equal(formatLength(0), '0.0')
  assert.equal(formatLength(Number.NaN), null)

  assert.equal(formatAngleDegrees(45), '45.0')
  assert.equal(formatAngleDegrees(-90), '270.0')
  assert.equal(formatAngleDegrees(360), '0.0')
  assert.equal(formatAngleDegrees(359.96), '0.0', '四舍五入到 360 也显示 0.0')
  assert.equal(formatAngleDegrees(Number.POSITIVE_INFINITY), null)

  const measured = measureReference([0, 0], [3, 4])
  assert.ok(Math.abs(measured.distance - 5) < 1e-9)
  assert.ok(Math.abs(measured.angle - Math.atan2(4, 3) * (180 / Math.PI)) < 1e-9)
  assert.equal(measureReference([0, 0], null), null)
  assert.equal(measureReference('bad', [1, 2]), null)
})

test('动态输入：长度/角度文本与输入回显按行拼接', () => {
  assert.equal(formatMeasurement([0, 0], [1234.5, 0]), '长 1234.5 · 角 0.0°')
  assert.equal(formatMeasurement([0, 0], [100, 100]), '长 141.4 · 角 45.0°')
  assert.equal(formatMeasurement([0, 0], [0, -100]), '长 100.0 · 角 270.0°')
  assert.equal(formatMeasurement(null, [100, 100]), null)

  assert.equal(formatDraftEcho('5000'), '输入 5000')
  assert.equal(formatDraftEcho('  屋面 层 '), '输入 屋面 层')
  assert.equal(formatDraftEcho('   '), null)
  assert.equal(formatDraftEcho(null), null)

  assert.deepEqual(
    buildDynamicInputText({
      reference: [0, 0],
      cursor: [100, 100],
      draft: '5000',
    }),
    '长 141.4 · 角 45.0°\n输入 5000',
  )
  assert.equal(
    buildDynamicInputText({ reference: null, cursor: [100, 100], draft: '5000' }),
    '输入 5000',
  )
  assert.equal(
    buildDynamicInputText({ reference: [0, 0], cursor: [100, 100], draft: '' }),
    '长 141.4 · 角 45.0°',
  )
  assert.equal(buildDynamicInputText({ reference: null, cursor: null, draft: '' }), '')
})

test('动态输入：只有开启、指针在画布内、模型空间且提示活动时才显示', () => {
  const base = { enabled: true, inside: true, space: 'model', promptActive: true }
  assert.equal(shouldShowDynamicInput(base), true)
  assert.equal(shouldShowDynamicInput({ ...base, enabled: false }), false)
  assert.equal(shouldShowDynamicInput({ ...base, inside: false }), false)
  assert.equal(shouldShowDynamicInput({ ...base, space: 'layout' }), false)
  assert.equal(shouldShowDynamicInput({ ...base, promptActive: false }), false)
  assert.equal(shouldShowDynamicInput({}), false)
})

test('动态输入：气泡默认在光标右下，越界翻边并夹在画布内', () => {
  assert.deepEqual(
    placeDynamicInput({
      pointerX: 100,
      pointerY: 100,
      bubbleWidth: 120,
      bubbleHeight: 40,
      viewportWidth: 800,
      viewportHeight: 600,
    }),
    { left: 114, top: 114 },
  )
  // 右下角：翻到光标左上，不贴出画布。
  assert.deepEqual(
    placeDynamicInput({
      pointerX: 780,
      pointerY: 590,
      bubbleWidth: 120,
      bubbleHeight: 40,
      viewportWidth: 800,
      viewportHeight: 600,
    }),
    { left: 646, top: 536 },
  )
  // 小画布：至少从 margin 开始，不出现负坐标。
  const clamped = placeDynamicInput({
    pointerX: 90,
    pointerY: 40,
    bubbleWidth: 80,
    bubbleHeight: 20,
    viewportWidth: 100,
    viewportHeight: 50,
  })
  assert.deepEqual(clamped, { left: 8, top: 8 })
  // 气泡比画布还大：仍从 margin 起，交给 overflow 裁剪。
  assert.deepEqual(
    placeDynamicInput({
      pointerX: 10,
      pointerY: 10,
      bubbleWidth: 80,
      bubbleHeight: 20,
      viewportWidth: 20,
      viewportHeight: 20,
    }),
    { left: 8, top: 8 },
  )
})

test('动态输入：偏好默认开启，localStorage 不可用/抛错时安静降级', () => {
  const memory = new Map()
  const storage = {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, value),
  }
  assert.equal(readDynamicInputPreference(null), true)
  assert.equal(readDynamicInputPreference(storage), true)
  assert.equal(writeDynamicInputPreference(storage, false), true)
  assert.equal(memory.get(DYNAMIC_INPUT_PREFERENCE_KEY), 'off')
  assert.equal(readDynamicInputPreference(storage), false)
  assert.equal(writeDynamicInputPreference(storage, true), true)
  assert.equal(readDynamicInputPreference(storage), true)

  assert.equal(
    readDynamicInputPreference({
      getItem() {
        throw new Error('storage disabled')
      },
    }),
    true,
  )
  assert.equal(
    writeDynamicInputPreference(
      {
        setItem() {
          throw new Error('quota')
        },
      },
      false,
    ),
    false,
  )
  assert.equal(writeDynamicInputPreference(null, true), false)
})

test('动态输入：状态栏项显示开关并透传 setDynamicInput，视口缺失时可读提示', () => {
  let enabled = true
  const toggles = []
  const viewport = {
    commandState: () => ({
      dynamicInputEnabled: enabled,
      orthoEnabled: false,
      gridEnabled: false,
      snapEnabled: true,
      space: 'model',
    }),
    setDynamicInput(value) {
      toggles.push(value)
      enabled = value === true
      return { ok: true }
    },
  }
  const item = createCadStatusItems({ viewportOf: () => viewport }).find(
    (entry) => entry.commandId === 'cad.status.dynamic',
  )
  assert.ok(item !== undefined)
  assert.equal(item.text(), '动态输入 开')
  item.onClick()
  assert.deepEqual(toggles, [false])
  assert.equal(item.text(), '动态输入 关')
  item.onClick()
  assert.deepEqual(toggles, [false, true])
  assert.equal(item.text(), '动态输入 开')

  const notices = []
  const missing = createCadStatusItems({
    viewportOf: () => null,
    notify: (message, kind) => notices.push({ message, kind }),
  }).find((entry) => entry.commandId === 'cad.status.dynamic')
  missing.onClick()
  assert.equal(notices.length, 1)
  assert.equal(notices[0].kind, 'error')
  assert.match(notices[0].message, /图纸视口尚未就绪/u)
})
