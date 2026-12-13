/**
 * 对象捕捉（2026-12-05）的**显示偏好**契约：默认值、localStorage 往返、
 * 坏偏好回落、store setter 的校验与 emit 语义。
 *
 * 为什么单独一个文件：捕捉设置跨 `persist.js`（归一化/持久化）、`store.js`
 * （状态与事件）、`snap-source.js`（换算成内核 `SnapSettings`）三处；
 * 任何一处口径漂移都会让"设置页显示 10 px、视口按 20 px 吸"这种问题重新出现。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_DISPLAY_SETTINGS,
  createDisplayPersistence,
  normalizeDisplaySettings,
  normalizeSnapGridSpacing,
  normalizeSnapKinds,
  normalizeSnapRadius,
} from './persist.js'
import { SNAP_DEFAULT_KINDS, snapSettingsFromPrefs } from './snap-source.js'
import { store } from './store.js'

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    raw: data,
  }
}

test('捕捉偏好默认值：开启、网格关、半径 10、间距 1 m、六类几何捕捉全开', () => {
  assert.equal(DEFAULT_DISPLAY_SETTINGS.snapEnabled, true)
  assert.equal(DEFAULT_DISPLAY_SETTINGS.snapGrid, false)
  assert.equal(DEFAULT_DISPLAY_SETTINGS.snapRadius, 10)
  assert.equal(DEFAULT_DISPLAY_SETTINGS.snapGridSpacing, 1)
  assert.deepEqual(DEFAULT_DISPLAY_SETTINGS.snapKinds, [...SNAP_DEFAULT_KINDS])

  const loaded = normalizeDisplaySettings({})
  assert.equal(loaded.snapEnabled, true)
  assert.equal(loaded.snapGrid, false)
  assert.equal(loaded.snapRadius, 10)
  assert.deepEqual(loaded.snapKinds, [...SNAP_DEFAULT_KINDS])
})

test('捕捉偏好：半径 clamp 5–30、间距只认 0.1/1、类型去重且过滤未知值', () => {
  assert.equal(normalizeSnapRadius(1000), 30)
  assert.equal(normalizeSnapRadius(1), 5)
  assert.equal(normalizeSnapRadius('bad'), 10)
  assert.equal(normalizeSnapRadius(undefined), 10)

  assert.equal(normalizeSnapGridSpacing(0.1), 0.1)
  assert.equal(normalizeSnapGridSpacing('1'), 1)
  assert.equal(normalizeSnapGridSpacing(0.5), 1, '非白名单间距回落 1 m')
  assert.equal(normalizeSnapGridSpacing('bad'), 1)

  assert.deepEqual(normalizeSnapKinds(['midpoint', 'tangent', 'node', 'midpoint']), [
    'midpoint',
    'node',
  ])
  assert.deepEqual(normalizeSnapKinds([]), [], '空集合是合法配置（几何全关）')
  assert.deepEqual(normalizeSnapKinds('nope'), [...SNAP_DEFAULT_KINDS])
})

test('捕捉偏好持久化：localStorage 往返，坏字段各自回落', () => {
  const storage = memoryStorage()
  const persistence = createDisplayPersistence(storage)
  persistence.save({
    ...DEFAULT_DISPLAY_SETTINGS,
    snapEnabled: false,
    snapGrid: true,
    snapRadius: 20,
    snapGridSpacing: 0.1,
    snapKinds: ['node'],
  })
  const loaded = persistence.load()
  assert.equal(loaded.snapEnabled, false)
  assert.equal(loaded.snapGrid, true)
  assert.equal(loaded.snapRadius, 20)
  assert.equal(loaded.snapGridSpacing, 0.1)
  assert.deepEqual(loaded.snapKinds, ['node'])

  const written = String(storage.raw.get('bio-plugin-struct.display.v1'))
  assert.ok(written.includes('"snapRadius":20'), written)
  assert.ok(written.includes('"snapGridSpacing":0.1'), written)

  // 手改坏的偏好：只有坏字段回落，合法字段继续生效。
  const broken = normalizeDisplaySettings({
    snapEnabled: 'yes',
    snapGrid: 1,
    snapRadius: 999,
    snapGridSpacing: 0.25,
    snapKinds: ['tangent'],
  })
  assert.equal(broken.snapEnabled, true)
  assert.equal(broken.snapGrid, false)
  assert.equal(broken.snapRadius, 30)
  assert.equal(broken.snapGridSpacing, 1)
  assert.deepEqual(broken.snapKinds, [])
})

test('store.setSnap*：同值不 emit、非法值不写坏、逐类型开关独立', () => {
  const original = {
    enabled: store.snapEnabled,
    grid: store.snapGrid,
    radius: store.snapRadius,
    spacing: store.snapGridSpacing,
    kinds: [...store.snapKinds],
  }
  let events = 0
  const unsubscribe = store.subscribe(() => {
    events += 1
  })
  try {
    assert.equal(store.setSnapEnabled(!original.enabled), true, '状态真变才返回 true')
    assert.equal(events, 1, '状态真变才 emit')
    assert.equal(store.setSnapEnabled(!original.enabled), false, '同值不 emit')
    assert.equal(events, 1)

    assert.equal(store.setSnapRadius(1000), true)
    assert.equal(store.snapRadius, 30)
    assert.equal(events, 2)

    assert.equal(store.setSnapGridSpacing(0.1), true)
    assert.equal(store.snapGridSpacing, 0.1)
    assert.equal(store.setSnapGridSpacing(0.5), true, '非法值回落默认 1 m 也是一次变化')
    assert.equal(store.snapGridSpacing, 1)

    // 逐类型：关闭中点不影响其他类型，顺序保持稳定（ADR-0070 M2 六类）。
    assert.equal(store.setSnapKind('midpoint', false), true)
    assert.deepEqual(
      store.snapKinds,
      SNAP_DEFAULT_KINDS.filter((kind) => kind !== 'midpoint'),
    )
    assert.equal(store.setSnapKind('midpoint', false), false, '同值不 emit')
    assert.equal(store.setSnapKind('tangent', true), false, '未知类型忽略')
    assert.equal(store.toggleSnapKind('midpoint'), true)
    assert.deepEqual(store.snapKinds, [...SNAP_DEFAULT_KINDS])
  } finally {
    unsubscribe()
    store.snapEnabled = original.enabled
    store.snapGrid = original.grid
    store.snapRadius = original.radius
    store.snapGridSpacing = original.spacing
    store.snapKinds = original.kinds
    store.persistDisplay()
  }
})

test('store 字段 → 内核 SnapSettings：网格是独立开关，类型/半径同源', () => {
  const settings = snapSettingsFromPrefs({
    enabled: store.snapEnabled,
    grid: store.snapGrid,
    radiusPx: store.snapRadius,
    kinds: store.snapKinds,
  })
  assert.equal(settings.radiusPx, store.snapRadius)
  for (const kind of store.snapKinds) assert.equal(settings.kinds.has(kind), true)
  assert.equal(settings.kinds.has('grid'), false, '默认网格关')
})
