/**
 * `selection.v1` 消费侧读取器与摘要的单元测试。
 *
 * 钉住的决策点：
 *
 *  - 服务优先：`services.get('bio.selection.v1').get()` 返回的快照**原样**透传；
 *  - 服务坏掉（不存在 / `get` 抛错 / 返回非对象）不能把 AI 面板带崩，退回旧
 *    全局 `__structSelection`；两者都没有才是 `null`；
 *  - 摘要不编造：没有选择/空快照 → `{count:0, summary:''}`；数量以快照
 *    `count` 为准（`ids` 可能被截断）；`items` 缺失时只报数量。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SELECTION_SERVICE_ID,
  createSelectionReader,
  selectionLabels,
  summarizeSelection,
} from '../selection-source.js'

/** 造一个最小 `PluginServices` 形状（只实现消费侧用到的 `get`）。 */
function fakeServices(service) {
  const reads = []
  return {
    reads,
    get(id) {
      reads.push(id)
      return service
    },
  }
}

/** 合法快照夹具：2D 选中 2 个图元。 */
function snapshot2d() {
  return {
    domain: '2d',
    revision: 7,
    count: 2,
    ids: ['rect-3', 'line-5'],
    items: [
      { id: 'rect-3', kind: 'rect', label: '矩形#3' },
      { id: 'line-5', kind: 'line', label: '直线#5' },
    ],
    faces: [],
    summary: '已选中 2 个图元：矩形#3、直线#5',
  }
}

test('读取器：服务命中时返回服务给的快照原对象（不改写形状）', () => {
  const snapshot = snapshot2d()
  const services = fakeServices({ get: () => snapshot })
  const reader = createSelectionReader({ services, globalObject: null })

  const selected = reader()
  assert.equal(selected, snapshot, '必须原样透传，不能 clone / 归一化')
  assert.deepEqual(services.reads, [SELECTION_SERVICE_ID])
  assert.equal(SELECTION_SERVICE_ID, 'bio.selection.v1')
})

test('读取器：服务 get() 抛错 → 退回 __structSelection', () => {
  const legacy = { kind: 'member', id: 2 }
  const services = fakeServices({
    get() {
      throw new Error('内核未就绪')
    },
  })
  const reader = createSelectionReader({ services, globalObject: { __structSelection: legacy } })
  assert.equal(reader(), legacy)
})

test('读取器：服务 get() 返回非对象 → 当作没有服务，继续退回', () => {
  const legacy = [2, 3]
  for (const bad of [42, 'x', null, undefined, true]) {
    const reader = createSelectionReader({
      services: fakeServices({ get: () => bad }),
      globalObject: { __structSelection: legacy },
    })
    assert.equal(reader(), legacy, `非对象快照 ${String(bad)} 不应被当成选择`)
  }
  // 服务对象本身没有 get（只有 subscribe 之类）同样退回。
  const noGet = createSelectionReader({
    services: fakeServices({ subscribe: () => () => {} }),
    globalObject: { __structSelection: legacy },
  })
  assert.equal(noGet(), legacy)
})

test('读取器：没有服务时退回 __structSelection（旧宿主口径）', () => {
  const legacy = { kind: 'member', id: 2 }
  // 宿主没有 api.services（旧宿主）：null
  assert.equal(
    createSelectionReader({ services: null, globalObject: { __structSelection: legacy } })(),
    legacy,
  )
  // services 存在但 get 抛错（注册表自身坏掉）
  const broken = createSelectionReader({
    services: {
      get() {
        throw new Error('registration broken')
      },
    },
    globalObject: { __structSelection: legacy },
  })
  assert.equal(broken(), legacy)
  // services 不是对象
  assert.equal(
    createSelectionReader({ services: 'nope', globalObject: { __structSelection: legacy } })(),
    legacy,
  )
})

test('读取器：既没有服务也没有旧全局 → null（不编造空选择）', () => {
  const reader = createSelectionReader({ services: null, globalObject: {} })
  assert.equal(reader(), null)
  // 旧全局 getter 抛错同样按"没有"处理。
  const throwingGlobal = {
    get __structSelection() {
      throw new Error('bridge broken')
    },
  }
  assert.equal(createSelectionReader({ globalObject: throwingGlobal })(), null)
})

test('读取器：每次调用都重新读服务（选择变化后下一轮立即生效）', () => {
  let current = snapshot2d()
  const reader = createSelectionReader({
    services: fakeServices({ get: () => current }),
    globalObject: null,
  })
  assert.equal(reader(), current)
  current = { ...snapshot2d(), revision: 8, count: 0, ids: [], items: [], summary: '未选中任何对象' }
  assert.equal(reader(), current, 'reader 不能缓存首轮快照')
})

test('摘要：快照自带 summary 优先（生产者最懂本专业叫法）', () => {
  assert.deepEqual(summarizeSelection(snapshot2d()), {
    count: 2,
    summary: '已选中 2 个图元：矩形#3、直线#5',
  })
})

test('摘要：没有 summary 时用 items[].label 拼接（超过数量才补“等”）', () => {
  assert.deepEqual(
    summarizeSelection({
      count: 3,
      ids: ['a', 'b', 'c'],
      items: [
        { id: 'a', label: '梁#1' },
        { id: 'b', label: '梁#2' },
        { id: 'c', label: '梁#3' },
      ],
    }),
    { count: 3, summary: '已选中 3 个：梁#1、梁#2、梁#3' },
  )
  assert.deepEqual(
    summarizeSelection({
      count: 5,
      ids: ['a', 'b', 'c', 'd', 'e'],
      items: [{ id: 'a', label: '梁#1' }, { id: 'b', label: '梁#2' }, { id: 'c', label: '梁#3' }],
    }),
    { count: 5, summary: '已选中 5 个：梁#1、梁#2、梁#3 等' },
  )
})

test('摘要：items 缺失 / label 全空时只报数量（不编造对象名）', () => {
  assert.deepEqual(summarizeSelection({ count: 2, ids: ['a', 'b'] }), {
    count: 2,
    summary: '已选中 2 个',
  })
  assert.deepEqual(
    summarizeSelection({
      count: 2,
      ids: ['a', 'b'],
      items: [{ id: 'a' }, { id: 'b', label: '   ' }, 'not-an-item'],
    }),
    { count: 2, summary: '已选中 2 个' },
  )
})

test('摘要：count 与 ids 矛盾时以 count 为准（ids 可能被截断到 500）', () => {
  // 契约允许 ids 截断，因此数量只能信 count；这里 ids 有 3 条但 count=2，
  // 摘要必须报 2，不能拿 ids.length 反推成 3。
  const summarized = summarizeSelection({
    count: 2,
    ids: ['a', 'b', 'c'],
    items: [{ id: 'a', label: '矩形#3' }, { id: 'b', label: '直线#5' }],
  })
  assert.equal(summarized.count, 2, 'count 是权威计数')
  assert.equal(summarized.summary, '已选中 2 个：矩形#3、直线#5')
})

test('摘要：count===0 / 无快照 → 空摘要（不编造“未选中任何对象”）', () => {
  for (const empty of [
    null,
    undefined,
    'not-a-snapshot',
    [],
    { count: 0, ids: [], items: [], faces: [], summary: '未选中任何对象' },
    { count: -1 },
    { count: Number.NaN },
    { count: '2' },
  ]) {
    assert.deepEqual(
      summarizeSelection(empty),
      { count: 0, summary: '' },
      `${JSON.stringify(empty)} 不应产生摘要`,
    )
  }
})

test('摘要：items[].label 最多取 5 个（提示词不被对象名撑爆）', () => {
  const snapshot = {
    count: 8,
    items: Array.from({ length: 8 }, (_, index) => ({ id: index, label: `对象#${index}` })),
  }
  assert.equal(selectionLabels(snapshot).length, 5)
  assert.match(summarizeSelection(snapshot).summary, /对象#4 等$/)
})
