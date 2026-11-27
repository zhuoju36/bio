/**
 * 「按组着色」的**显示偏好**测试（P7.3）。
 *
 * 颜色本身是文档内容（`Group.attributes.color`）；开关是本地显示偏好，与
 * 显示模式 / 图层开关同一层：默认关、localStorage 往返、坏值回落、同一值
 * 不重复 emit（视口重建 10 万构件不是免费的）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_DISPLAY_SETTINGS,
  createDisplayPersistence,
  normalizeDisplaySettings,
} from './persist.js'
import { store } from './store.js'

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    raw: data,
  }
}

test('显示偏好：colorByGroup 默认关，布尔值往返持久化', () => {
  assert.equal(DEFAULT_DISPLAY_SETTINGS.colorByGroup, false)
  assert.equal(normalizeDisplaySettings({ colorByGroup: true }).colorByGroup, true)
  assert.equal(normalizeDisplaySettings({ colorByGroup: 'yes' }).colorByGroup, false)
  assert.equal(normalizeDisplaySettings({ colorByGroup: 1 }).colorByGroup, false)

  const storage = memoryStorage()
  const persistence = createDisplayPersistence(storage)
  persistence.save({ ...DEFAULT_DISPLAY_SETTINGS, colorByGroup: true })
  assert.equal(persistence.load().colorByGroup, true)
  assert.ok(String(storage.raw.get('bio-plugin-struct.display.v1')).includes('"colorByGroup":true'))
})

test('store.setColorByGroup：写偏好、emit 一次；同一值不 emit', () => {
  const original = store.colorByGroup
  let events = 0
  const unsubscribe = store.subscribe(() => {
    events += 1
  })
  try {
    store.setColorByGroup(original !== true)
    assert.equal(events, 1, '状态真变时才 emit')
    store.setColorByGroup(original !== true)
    assert.equal(events, 1, '同一值不重复 emit（不重建 10 万构件）')
  } finally {
    unsubscribe()
    store.colorByGroup = original
  }
})
