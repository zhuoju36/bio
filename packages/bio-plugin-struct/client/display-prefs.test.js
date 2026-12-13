/**
 * 模型着色方式的**显示偏好**测试（P153，取代 P7.3 的布尔开关）。
 *
 * 颜色本身要么是文档内容（`Group.attributes.color`），要么由 `model-color.js`
 * 确定性生成；「怎么着色」是本地显示偏好，与显示模式 / 图层开关同一层：
 * 默认 default、localStorage 往返、旧 `colorByGroup` 迁移、坏值回落、同一值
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

test('显示偏好：colorMode 默认 default，五种方式往返', () => {
  assert.equal(DEFAULT_DISPLAY_SETTINGS.colorMode, 'default')
  for (const mode of ['default', 'material', 'section', 'type', 'group']) {
    assert.equal(normalizeDisplaySettings({ colorMode: mode }).colorMode, mode)
  }
  for (const bad of ['rainbow', 'Group', '', null, 1, {}]) {
    assert.equal(normalizeDisplaySettings({ colorMode: bad }).colorMode, 'default')
  }

  const storage = memoryStorage()
  const persistence = createDisplayPersistence(storage)
  persistence.save({ ...DEFAULT_DISPLAY_SETTINGS, colorMode: 'material' })
  assert.equal(persistence.load().colorMode, 'material')
})

test('显示偏好：体块显示模式默认 show，往返，坏值回落', () => {
  assert.equal(DEFAULT_DISPLAY_SETTINGS.solidDisplayMode, 'show')
  assert.equal(normalizeDisplaySettings({ solidDisplayMode: 'hidden' }).solidDisplayMode, 'hidden')
  for (const bad of ['wire', 'Show', '', null, 1, {}]) {
    assert.equal(normalizeDisplaySettings({ solidDisplayMode: bad }).solidDisplayMode, 'show')
  }
  const storage = memoryStorage()
  const persistence = createDisplayPersistence(storage)
  persistence.save({ ...DEFAULT_DISPLAY_SETTINGS, solidDisplayMode: 'hidden' })
  assert.equal(persistence.load().solidDisplayMode, 'hidden')
})

test('显示偏好：旧 colorByGroup:true 迁移到 colorMode:group；写回只写 colorMode', () => {
  assert.equal(normalizeDisplaySettings({ colorByGroup: true }).colorMode, 'group')
  assert.equal(normalizeDisplaySettings({ colorByGroup: false }).colorMode, 'default')
  // 新字段优先：旧布尔与 colorMode 同时存在时以 colorMode 为准，不形成双来源。
  assert.equal(
    normalizeDisplaySettings({ colorMode: 'section', colorByGroup: true }).colorMode,
    'section',
  )

  const storage = memoryStorage({
    'bio-plugin-struct.display.v1': JSON.stringify({
      displayMode: 'wire',
      colorByGroup: true,
    }),
  })
  const persistence = createDisplayPersistence(storage)
  assert.equal(persistence.load().colorMode, 'group', '旧偏好读取时迁移')
  persistence.save(persistence.load())
  const written = String(storage.raw.get('bio-plugin-struct.display.v1'))
  assert.ok(written.includes('"colorMode":"group"'), written)
  assert.equal(written.includes('colorByGroup'), false, '写回不再保留旧布尔字段')
})

test('显示偏好：端部释放开关 showReleases 默认关、可持久化（需求 8）', () => {
  assert.equal(DEFAULT_DISPLAY_SETTINGS.showReleases, false)
  assert.equal(normalizeDisplaySettings({ showReleases: true }).showReleases, true)
  assert.equal(normalizeDisplaySettings({ showReleases: 'true' }).showReleases, false)

  const storage = memoryStorage()
  const persistence = createDisplayPersistence(storage)
  persistence.save({ ...DEFAULT_DISPLAY_SETTINGS, showReleases: true })
  assert.equal(persistence.load().showReleases, true, '刷新后保持')
  const written = String(storage.raw.get('bio-plugin-struct.display.v1'))
  assert.ok(written.includes('"showReleases":true'), written)
})

test('显示偏好：轴线全局开关 showAxes 默认开、可持久化、坏值回落（ADR-0070 M1）', () => {
  assert.equal(DEFAULT_DISPLAY_SETTINGS.showAxes, true)
  assert.equal(normalizeDisplaySettings({ showAxes: false }).showAxes, false)
  for (const bad of ['false', 0, null, {}, undefined]) {
    // undefined 在 JSON 里等于没写：默认开。
    assert.equal(normalizeDisplaySettings({ showAxes: bad }).showAxes, true)
  }

  const storage = memoryStorage()
  const persistence = createDisplayPersistence(storage)
  persistence.save({ ...DEFAULT_DISPLAY_SETTINGS, showAxes: false })
  assert.equal(persistence.load().showAxes, false, '刷新后保持关闭')
  const written = String(storage.raw.get('bio-plugin-struct.display.v1'))
  assert.ok(written.includes('"showAxes":false'), written)
})

test('store.setShowAxes：默认开、同值不 emit、写 localStorage 偏好', () => {
  const original = store.showAxes
  let events = 0
  const unsubscribe = store.subscribe(() => {
    events += 1
  })
  try {
    if (original !== true) store.setShowAxes(true)
    events = 0
    assert.equal(store.setShowAxes(true), false, '同值不 emit')
    assert.equal(events, 0)
    assert.equal(store.setShowAxes(false), true)
    assert.equal(store.showAxes, false)
    assert.equal(events, 1)
  } finally {
    store.setShowAxes(original)
    unsubscribe()
  }
})

test('store.setColorMode：白名单、同值 / 非法值不 emit、旧开关等价委托', () => {
  const original = store.colorMode
  let events = 0
  const unsubscribe = store.subscribe(() => {
    events += 1
  })
  try {
    store.setColorMode('material')
    assert.equal(store.colorMode, 'material')
    assert.equal(events, 1, '状态真变时才 emit')

    store.setColorMode('material')
    assert.equal(events, 1, '同一值不重复 emit（不重建 10 万构件）')

    store.setColorMode('rainbow')
    assert.equal(store.colorMode, 'material', '非法值不写坏偏好')
    assert.equal(events, 1, '非法值不 emit')

    // 旧命令 / 旧测试仍走 setColorByGroup：开 = 按分组，关 = 默认。
    store.setColorByGroup(true)
    assert.equal(store.colorMode, 'group')
    assert.equal(store.colorByGroup, true, 'getter 是 colorMode 的只读视图')
    assert.equal(events, 2)

    store.setColorByGroup(false)
    assert.equal(store.colorMode, 'default')
    assert.equal(store.colorByGroup, false)
    assert.equal(events, 3)
  } finally {
    unsubscribe()
    store.setColorMode(original)
  }
})

test('显示偏好（P313）：框架隐藏三态 + 点显示开关往返，坏值回落默认', () => {
  assert.equal(DEFAULT_DISPLAY_SETTINGS.showNodes, true, '默认显示结点')
  for (const mode of ['wire', 'solid', 'hidden']) {
    assert.equal(normalizeDisplaySettings({ displayMode: mode }).displayMode, mode)
  }
  assert.equal(normalizeDisplaySettings({ displayMode: 'shaded' }).displayMode, 'wire')
  assert.equal(normalizeDisplaySettings({ showNodes: false }).showNodes, false)
  assert.equal(normalizeDisplaySettings({ showNodes: 'no' }).showNodes, true, '非布尔回落默认')
  const storage = memoryStorage()
  const persistence = createDisplayPersistence(storage)
  persistence.save({ ...normalizeDisplaySettings({}), displayMode: 'hidden', showNodes: false })
  const loaded = persistence.load()
  assert.equal(loaded.displayMode, 'hidden')
  assert.equal(loaded.showNodes, false)
})

test('显示偏好（P361）：四类局部轴开关默认关、持久化往返、四个互相独立', () => {
  const keys = [
    'showNodeLocalAxes',
    'showFrameLocalAxes',
    'showSurfaceLocalAxes',
    'showSolidLocalAxes',
  ]
  for (const key of keys) {
    assert.equal(DEFAULT_DISPLAY_SETTINGS[key], false, `${key} 默认关`)
    assert.equal(normalizeDisplaySettings({ [key]: true })[key], true)
    // 坏值 / 旧偏好缺字段：回落默认关，不把字符串/数字当 true。
    for (const bad of ['yes', 1, {}, null]) {
      assert.equal(normalizeDisplaySettings({ [key]: bad })[key], false)
    }
  }
  // 持久化往返：四个开关各自记住，不会因为写一个把其它三个重置。
  const storage = memoryStorage()
  const persistence = createDisplayPersistence(storage)
  persistence.save({
    ...DEFAULT_DISPLAY_SETTINGS,
    showNodeLocalAxes: true,
    showFrameLocalAxes: false,
    showSurfaceLocalAxes: true,
    showSolidLocalAxes: false,
  })
  const loaded = persistence.load()
  assert.equal(loaded.showNodeLocalAxes, true)
  assert.equal(loaded.showFrameLocalAxes, false)
  assert.equal(loaded.showSurfaceLocalAxes, true)
  assert.equal(loaded.showSolidLocalAxes, false)

  // store 写入：合法类别 / 同值不 emit / 非法类别忽略。
  const original = Object.fromEntries(keys.map((key) => [key, store[key]]))
  let events = 0
  const unsubscribe = store.subscribe(() => {
    events += 1
  })
  try {
    for (const category of ['node', 'frame', 'surface', 'solid']) {
      assert.equal(store.setShowLocalAxes(category, true), true)
    }
    assert.equal(events, 4, '四类各自 emit 一次')
    assert.equal(store.showNodeLocalAxes, true)
    assert.equal(store.showFrameLocalAxes, true)
    assert.equal(store.showSurfaceLocalAxes, true)
    assert.equal(store.showSolidLocalAxes, true)
    assert.equal(store.setShowLocalAxes('frame', true), false, '同值不 emit')
    assert.equal(events, 4)
    assert.equal(store.setShowLocalAxes('roof', true), false, '非法类别忽略')
    assert.equal(store.setShowLocalAxes(null, true), false)
    assert.equal(events, 4)
    // 关一个不影响另外三个：独立开关，不是"总开关"。
    assert.equal(store.setShowLocalAxes('surface', false), true)
    assert.equal(store.showNodeLocalAxes, true)
    assert.equal(store.showFrameLocalAxes, true)
    assert.equal(store.showSurfaceLocalAxes, false)
    assert.equal(store.showSolidLocalAxes, true)
  } finally {
    unsubscribe()
    for (const key of keys) {
      const category = key.replace('show', '').replace('LocalAxes', '').toLowerCase()
      store.setShowLocalAxes(category, original[key])
    }
  }
})

test('显示偏好：投影默认透视、往返持久化、坏值回落，store 同值不 emit', () => {
  assert.equal(DEFAULT_DISPLAY_SETTINGS.projection, 'perspective')
  assert.equal(normalizeDisplaySettings({}).projection, 'perspective', '旧偏好缺字段按默认透视')
  // 默认与显式值
  assert.equal(normalizeDisplaySettings({ projection: 'perspective' }).projection, 'perspective')
  assert.equal(normalizeDisplaySettings({ projection: 'orthographic' }).projection, 'orthographic')
  // 旧偏好缺字段 / 手改坏值：回落默认透视。
  for (const bad of ['axonometric', 'Orthographic', '', null, 1, {}, true]) {
    assert.equal(
      normalizeDisplaySettings({ projection: bad }).projection,
      'perspective',
      `坏投影 ${JSON.stringify(bad)} 应回落透视`,
    )
  }

  // localStorage 往返：save 后 load 仍是轴测。
  const storage = memoryStorage()
  const persistence = createDisplayPersistence(storage)
  persistence.save({ ...DEFAULT_DISPLAY_SETTINGS, projection: 'orthographic' })
  assert.equal(persistence.load().projection, 'orthographic', '刷新后保持轴测')
  const written = String(storage.raw.get('bio-plugin-struct.display.v1'))
  assert.ok(written.includes('"projection":"orthographic"'), written)

  // store：合法值写入并 emit 一次；同值 / 非法值不 emit、不写坏偏好。
  const original = store.projection
  let events = 0
  const unsubscribe = store.subscribe(() => {
    events += 1
  })
  try {
    assert.equal(store.setProjection('orthographic'), true)
    assert.equal(store.projection, 'orthographic')
    assert.equal(events, 1)
    assert.equal(store.setProjection('orthographic'), false, '同值不 emit')
    assert.equal(events, 1)
    assert.equal(store.setProjection('axonometric'), false, '非法值忽略')
    assert.equal(store.projection, 'orthographic')
    assert.equal(events, 1)
  } finally {
    unsubscribe()
    store.setProjection(original)
  }
})
