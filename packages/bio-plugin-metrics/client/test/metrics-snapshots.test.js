/**
 * 会话内指标快照存储（`metrics-snapshots.js`）单测（ADR-0067 **M2 §3**）。
 *
 * 钉住的口径：
 *
 *  - `save()` 产出 `{id, takenAt, label, metrics:{totals,site,byUseType}, source}`，
 *    **只存数字**：没有网格、没有几何、没有 footprint；
 *  - 上限 **10**，第 11 个把最旧的挤出去，并把被挤掉的 id 放在 `evicted`；
 *  - `list()` 新→旧；`remove()` / `clear()` 幂等且返回条数；
 *  - storage 抛错（额度满/隐私模式）→ `{ok:false, reason}`，**不静默丢**；
 *  - 坏 JSON / 非数组 / 混入坏条目 → 恢复为空清单（或合法子集）+ `status().loadError`
 *    说明原因，**不抛**；
 *  - 没有 storage 的宿主（Node / 隐私模式）→ save 返回可读原因。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeMetrics } from '../metrics/index.js'
import {
  MAX_SNAPSHOT_COUNT,
  SNAPSHOT_STORAGE_KEY,
  createSnapshotStore,
  isValidSnapshot,
  snapshotFromResult,
  snapshotLabel,
} from '../metrics-snapshots.js'

/** 内存 storage（与 `localStorage` 同形：getItem / setItem）。 */
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
    removeItem(key) {
      map.delete(key)
    },
    raw(key) {
      return map.get(key)
    },
    keys() {
      return [...map.keys()]
    },
  }
}

/** 10 m × 10 m × 6 m 的盒子 + 200 m² 净用地：FAR 1.00、密度 50.0%。 */
function sampleResult(overrides = {}) {
  const result = computeMetrics({
    buildings: [
      {
        id: 'body-1',
        height: 6000,
        footprint: [
          [0, 0],
          [10000, 0],
          [10000, 10000],
          [0, 10000],
        ],
      },
    ],
    site: {
      netArea: 200e6,
      constraints: { maxFar: 2, maxDensity: 0.6, maxHeight: 10000 },
    },
  })
  assert.equal(result.ok, true)
  return Object.assign(result, overrides)
}

test('save：返回完整快照记录，只存指标数字（没有几何/网格）', () => {
  const storage = memoryStorage()
  const store = createSnapshotStore({ storage, now: () => 1_700_000_000_000 })
  const result = sampleResult()

  const outcome = store.save(result, '  方案 A  ')
  assert.equal(outcome.ok, true)
  assert.equal(outcome.evicted, null)

  const snapshot = outcome.snapshot
  assert.match(snapshot.id, /^snap-1700000000000-\d+$/)
  assert.equal(snapshot.takenAt, new Date(1_700_000_000_000).toISOString())
  assert.equal(snapshot.label, '方案 A', 'label 两端空白被修剪')
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'id',
    'label',
    'metrics',
    'source',
    'takenAt',
  ])
  assert.deepEqual(Object.keys(snapshot.metrics).sort(), ['byUseType', 'site', 'totals'])
  assert.equal(snapshot.metrics.totals.grossArea, 200)
  assert.equal(snapshot.metrics.totals.countedArea, 200)
  assert.equal(snapshot.metrics.totals.baseArea, 100)
  assert.equal(snapshot.metrics.site.netArea, 200)
  assert.equal(snapshot.metrics.site.far, 1)
  assert.equal(snapshot.metrics.site.density, 0.5)
  assert.deepEqual(snapshot.metrics.site.constraints, {
    maxFar: 2,
    maxDensity: 0.6,
    maxHeight: 10000,
  })
  assert.equal(snapshot.metrics.byUseType.length, 1)
  assert.equal(snapshot.metrics.byUseType[0].useType, '未分类')

  // 口径自述：没有场地服务时不会假装已绑定。
  assert.equal(snapshot.source.kind, 'session')
  assert.equal(snapshot.source.netAreaSource, 'site')
  assert.equal(snapshot.source.footprintMethod, 'aabb-bbox')
  assert.equal(snapshot.source.methods.exact, false)
  assert.equal(snapshot.source.referenceFloorHeight, 3000)

  // 只存数字：序列化后不出现网格/轮廓字段。
  const serialized = JSON.stringify(snapshot)
  assert.doesNotMatch(serialized, /"positions"|"indices"|"meshes"|"polygon"|"footprint"/i)
  // 落盘的是同一份 JSON（数组，新→旧）。
  const persisted = JSON.parse(storage.raw(SNAPSHOT_STORAGE_KEY))
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].id, snapshot.id)
})

test('save：label 省略/空白 → 自动命名「方案 N」；没有结果 → 可读失败', () => {
  const storage = memoryStorage()
  const store = createSnapshotStore({ storage })
  const first = store.save(sampleResult())
  assert.equal(first.ok, true)
  assert.equal(first.snapshot.label, '方案 1')

  const second = store.save(sampleResult(), '   ')
  assert.equal(second.snapshot.label, '方案 2', '空白 label 也走自动命名')

  const nullResult = store.save(null)
  assert.equal(nullResult.ok, false)
  assert.match(nullResult.reason, /没有可保存的指标结果/)

  const failed = store.save({ ok: false, reason: 'boom' })
  assert.equal(failed.ok, false)
  assert.match(failed.reason, /没有可保存的指标结果/)
})

test('list：新→旧；get 取单条；remove 删除；clear 清空', () => {
  const storage = memoryStorage()
  let clock = 1_700_000_000_000
  const store = createSnapshotStore({ storage, now: () => (clock += 1000) })

  store.save(sampleResult(), 'A')
  store.save(sampleResult(), 'B')
  store.save(sampleResult(), 'C')

  const list = store.list()
  assert.deepEqual(
    list.map((snapshot) => snapshot.label),
    ['C', 'B', 'A'],
    '最新的排最前',
  )
  assert.equal(store.status().count, 3)

  const target = list[1]
  assert.equal(store.get(target.id).label, 'B')
  assert.equal(store.get('snap-missing'), null)
  assert.equal(store.get(''), null)

  assert.deepEqual(store.remove(target.id), { ok: true, removed: true })
  assert.equal(store.list().length, 2)
  assert.deepEqual(store.remove(target.id), { ok: true, removed: false }, '删不存在的 id 不报错')

  const cleared = store.clear()
  assert.deepEqual(cleared, { ok: true, cleared: 2 })
  assert.deepEqual(store.list(), [])
  assert.equal(store.status().count, 0)
})

test('上限 10：第 11 个把最旧的挤出去，evicted 说明丢了哪个 id', () => {
  const storage = memoryStorage()
  let clock = 1_700_000_000_000
  const store = createSnapshotStore({ storage, now: () => (clock += 1000) })

  const saved = []
  for (let index = 1; index <= MAX_SNAPSHOT_COUNT + 1; index += 1) {
    saved.push(store.save(sampleResult(), `方案 ${index}`))
  }
  const last = saved.at(-1)
  assert.equal(last.ok, true)
  assert.equal(last.evicted, saved[0].snapshot.id, '被挤掉的是最旧那条')

  const list = store.list()
  assert.equal(list.length, MAX_SNAPSHOT_COUNT)
  assert.equal(list[0].label, '方案 11')
  assert.equal(list.at(-1).label, '方案 2')
  assert.equal(
    list.some((snapshot) => snapshot.id === saved[0].snapshot.id),
    false,
  )
})

test('storage 抛错（额度满/被禁用）→ {ok:false, reason}，不假装保存成功', () => {
  const store = createSnapshotStore({
    storage: {
      getItem: () => null,
      setItem() {
        throw new Error('QuotaExceededError: The quota has been exceeded.')
      },
    },
  })
  const outcome = store.save(sampleResult())
  assert.equal(outcome.ok, false)
  assert.match(outcome.reason, /写入快照存储失败/)
  assert.match(outcome.reason, /额度|QuotaExceededError/)

  // 删不存在的 id 不需要写盘，所以仍然 ok；但任何真实写入都必须报失败。
  assert.deepEqual(store.remove('any'), { ok: true, removed: false })
  const clear = store.clear()
  assert.equal(clear.ok, false)
  assert.match(clear.reason, /写入快照存储失败/)
})

test('没有 storage 的宿主（Node/隐私模式）→ save 给可读原因', () => {
  // storage: null 表示"按宿主默认（globalThis.localStorage）找"；Node 里没有。
  const store = createSnapshotStore({ storage: null })
  assert.equal(store.status().ok, false)
  assert.match(store.status().reason, /localStorage/)

  const outcome = store.save(sampleResult())
  assert.equal(outcome.ok, false)
  assert.match(outcome.reason, /localStorage/)
  assert.deepEqual(store.list(), [])
})

test('坏 JSON：恢复为空清单 + status().loadError 说明原因，不崩', () => {
  const storage = memoryStorage({ [SNAPSHOT_STORAGE_KEY]: '{这不是 JSON' })
  const store = createSnapshotStore({ storage })

  assert.deepEqual(store.list(), [])
  const status = store.status()
  assert.equal(status.ok, true, 'storage 本身可用')
  assert.match(status.loadError, /不是合法 JSON/)
  assert.match(status.loadError, /恢复为空清单/)
  assert.match(status.loadError, /原数据无法恢复/)

  // 坏数据之后仍然能保存：新清单覆盖坏值（并如实报告已恢复）。
  const outcome = store.save(sampleResult(), '恢复后')
  assert.equal(outcome.ok, true)
  assert.equal(store.list().length, 1)
  assert.equal(store.list()[0].label, '恢复后')
})

test('坏数组：非数组 / 混入结构非法条目 → 过滤并说明丢了条数', () => {
  const notArray = memoryStorage({ [SNAPSHOT_STORAGE_KEY]: '{"foo":1}' })
  const first = createSnapshotStore({ storage: notArray })
  assert.deepEqual(first.list(), [])
  assert.match(first.status().loadError, /不是数组/)

  const mixed = memoryStorage({
    [SNAPSHOT_STORAGE_KEY]: JSON.stringify([
      { id: 'a', takenAt: '2026-12-13T00:00:00.000Z', metrics: { totals: {}, site: {}, byUseType: [] } },
      { id: '', takenAt: '2026-12-13T00:00:00.000Z', metrics: { totals: {}, site: {}, byUseType: [] } },
      { id: 'b' },
      'not-an-object',
    ]),
  })
  const second = createSnapshotStore({ storage: mixed })
  const list = second.list()
  assert.equal(list.length, 1)
  assert.equal(list[0].id, 'a')
  assert.match(second.status().loadError, /3 条结构非法被丢弃/)
})

test('snapshotFromResult / isValidSnapshot / snapshotLabel 的契约', () => {
  const result = sampleResult()
  const snapshot = snapshotFromResult(result, { takenAt: 1_700_000_000_000, id: 'snap-x' })
  assert.equal(snapshot.id, 'snap-x')
  assert.equal(isValidSnapshot(snapshot), true)
  assert.equal(isValidSnapshot(null), false)
  assert.equal(isValidSnapshot({ ...snapshot, id: '' }), false)
  assert.equal(isValidSnapshot({ ...snapshot, metrics: null }), false)

  assert.equal(snapshotLabel({ label: '  方案 A  ' }), '方案 A')
  assert.equal(snapshotLabel({ label: '' }), '（未命名）')
  assert.equal(snapshotLabel(null), '（未命名）')

  assert.equal(snapshotFromResult(null), null)
  assert.equal(snapshotFromResult({ ok: false }), null)
  assert.equal(snapshotFromResult({ ok: true, totals: {} }), null)
})
