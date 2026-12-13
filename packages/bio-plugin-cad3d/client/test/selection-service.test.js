/**
 * 三维选择服务（`bio.selection.v1`）的纯逻辑测试。
 *
 * 覆盖契约与三维特有语义：
 *  - 对象级选择 0/1/N（label 优先对象名，再 kind）；
 *  - 实体选择与 B-Rep 面级 `faces: [{ bodyId, faceIds }]` 的组装；
 *  - 没有 bodyId 时面号不编造（`faces: []`）；
 *  - 通知合并到一次微任务（先清几何、再写实体，只推最终帧）；
 *  - 同值不重复、revision 单调、dispose 后不再通知；
 *  - 取状态函数抛错时 `get()` 仍返回空快照。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BIO_SELECTION_SERVICE_ID,
  SELECTION_DOMAIN,
  createSelectionService,
} from '../selection-service.js'

/** 两份会话状态的可变替身。 */
function createStates() {
  return {
    geo: { document: null, selectedIds: [] },
    solid: { selectedBodyIds: [], selectedBodyId: null, selectedFaceIds: [] },
  }
}

function serviceOf(states) {
  return createSelectionService({
    getGeoState: () => states.geo,
    getSolidState: () => states.solid,
  })
}

/** 让合并通知的微任务跑完。 */
async function flush() {
  await Promise.resolve()
}

function documentOf(objects) {
  return { format: 'bio-arch', version: 1, objects }
}

test('服务 id 与领域：bio.selection.v1 / 3d', () => {
  assert.equal(BIO_SELECTION_SERVICE_ID, 'bio.selection.v1')
  assert.equal(SELECTION_DOMAIN, '3d')
})

test('无选择：固定空快照（faces 也是空数组）', () => {
  const service = serviceOf(createStates())
  assert.deepEqual(service.get(), {
    domain: '3d',
    revision: 0,
    count: 0,
    ids: [],
    items: [],
    faces: [],
    summary: '未选中任何对象',
  })
})

test('对象选择 1 个：label = kind 中文 + id', () => {
  const states = createStates()
  states.geo = {
    document: documentOf([{ id: 'pt-1', kind: 'point' }]),
    selectedIds: ['pt-1'],
  }
  const snapshot = serviceOf(states).get()
  assert.equal(snapshot.count, 1)
  assert.deepEqual(snapshot.ids, ['pt-1'])
  assert.deepEqual(snapshot.items, [{ id: 'pt-1', kind: 'point', label: '点#pt-1' }])
  assert.equal(snapshot.summary, '已选中 1 个对象：点#pt-1')
})

test('对象选择 N 个：保持选择顺序，summary 超过 3 条用“等 N 个”', () => {
  const states = createStates()
  states.geo = {
    document: documentOf([
      { id: 'pt-1', kind: 'point' },
      { id: 'cv-1', kind: 'line' },
      { id: 'sf-1', kind: 'planar-surface' },
      { id: 'br-1', kind: 'brep' },
    ]),
    selectedIds: ['pt-1', 'cv-1', 'sf-1', 'br-1'],
  }
  const snapshot = serviceOf(states).get()
  assert.equal(snapshot.count, 4)
  assert.deepEqual(snapshot.ids, ['pt-1', 'cv-1', 'sf-1', 'br-1'])
  assert.deepEqual(
    snapshot.items.map((item) => item.label),
    ['点#pt-1', '直线#cv-1', '矩形面#sf-1', '中性 B-Rep#br-1'],
  )
  assert.equal(
    snapshot.summary,
    '已选中 4 个对象：点#pt-1、直线#cv-1、矩形面#sf-1等 4 个',
  )
})

test('label 优先对象名（style.name），再 kind', () => {
  const states = createStates()
  states.geo = {
    document: documentOf([
      { id: 'br-2', kind: 'brep', style: { name: 'brep 结果' } },
      { id: 'blk-1', kind: 'block-definition', name: '标准层' },
      { id: 'cv-2', kind: 'line', style: { name: '轴线-A' } },
    ]),
    selectedIds: ['br-2', 'blk-1', 'cv-2'],
  }
  const snapshot = serviceOf(states).get()
  assert.deepEqual(
    snapshot.items.map((item) => item.label),
    ['brep 结果#br-2', '标准层#blk-1', '轴线-A#cv-2'],
  )
})

test('实体选择：selectedBodyId/selectedBodyIds 进入 ids，faces 为空', () => {
  const states = createStates()
  states.solid = {
    selectedBodyIds: ['br-2'],
    selectedBodyId: 'br-2',
    selectedFaceIds: [],
  }
  const snapshot = serviceOf(states).get()
  assert.equal(snapshot.count, 1)
  assert.deepEqual(snapshot.ids, ['br-2'])
  assert.deepEqual(snapshot.items, [{ id: 'br-2', kind: 'body', label: '三维体#br-2' }])
  assert.deepEqual(snapshot.faces, [])
  assert.equal(snapshot.summary, '已选中 1 个对象：三维体#br-2')
})

test('faces 组装：selectedFaceIds + 主选中体，面号排序', () => {
  const states = createStates()
  states.solid = {
    selectedBodyIds: ['br-2'],
    selectedBodyId: 'br-2',
    selectedFaceIds: [7, 3],
  }
  const snapshot = serviceOf(states).get()
  assert.deepEqual(snapshot.faces, [{ bodyId: 'br-2', faceIds: [3, 7] }])
  assert.equal(snapshot.summary, '已选中 1 个对象，面级 2 个面：三维体#br-2')
})

test('faces：没有 bodyId 关联时不编造（faces: []）', () => {
  const states = createStates()
  states.solid = { selectedBodyIds: [], selectedBodyId: null, selectedFaceIds: [1, 2] }
  const snapshot = serviceOf(states).get()
  assert.deepEqual(snapshot.faces, [])
  assert.equal(snapshot.count, 0)
  assert.equal(snapshot.summary, '未选中任何对象')
})

test('对象选择 + 实体面级可同时出现；重复 id 只算一次', () => {
  const states = createStates()
  states.geo = {
    document: documentOf([{ id: 'br-2', kind: 'brep', style: { name: 'brep 结果' } }]),
    selectedIds: ['br-2'],
  }
  states.solid = {
    selectedBodyIds: ['br-2'],
    selectedBodyId: 'br-2',
    selectedFaceIds: [4],
  }
  const snapshot = serviceOf(states).get()
  assert.equal(snapshot.count, 1, '几何对象与实体是同一个 id 时只算一次')
  assert.deepEqual(snapshot.ids, ['br-2'])
  assert.deepEqual(snapshot.items, [{ id: 'br-2', kind: 'brep', label: 'brep 结果#br-2' }])
  assert.deepEqual(snapshot.faces, [{ bodyId: 'br-2', faceIds: [4] }])
})

test('同值不重复：内容不变 revision 不动，变化才 +1', async () => {
  const states = createStates()
  const service = serviceOf(states)
  const received = []
  service.subscribe((snapshot) => received.push(snapshot))

  await flush()
  assert.equal(received.length, 0, '没有 notify 时不会自己派发')

  service.notifyChanged()
  await flush()
  assert.equal(received.length, 0, '空 → 空不应通知')

  states.solid = { selectedBodyIds: ['br-2'], selectedBodyId: 'br-2', selectedFaceIds: [] }
  service.notifyChanged()
  await flush()
  assert.equal(received.length, 1)
  assert.equal(received[0].revision, 1)

  service.notifyChanged()
  await flush()
  assert.equal(received.length, 1, '同值不重复')
  assert.equal(service.get().revision, 1)

  states.solid = { selectedBodyIds: ['br-2'], selectedBodyId: 'br-2', selectedFaceIds: [2] }
  service.notifyChanged()
  await flush()
  assert.equal(received.length, 2)
  assert.equal(received[1].revision, 2)
})

test('合并通知：一次动作里两个会话都变，只派发最终帧', async () => {
  const states = createStates()
  const service = serviceOf(states)
  const received = []
  service.subscribe((snapshot) => received.push(snapshot))

  // 模拟"点实体 → 先清几何选择，再写实体选择"：两次同步 notify。
  states.geo = { document: null, selectedIds: [] }
  service.notifyChanged()
  states.solid = { selectedBodyIds: ['br-2'], selectedBodyId: 'br-2', selectedFaceIds: [] }
  service.notifyChanged()
  assert.equal(received.length, 0, '微任务合并前不派发中间帧')

  await flush()
  assert.equal(received.length, 1)
  assert.deepEqual(received[0].ids, ['br-2'])
  assert.equal(received[0].summary, '已选中 1 个对象：三维体#br-2')
})

test('dispose：清空监听；已排队的微任务与后续 notify 都是 no-op', async () => {
  const states = createStates()
  const service = serviceOf(states)
  let calls = 0
  service.subscribe(() => {
    calls += 1
  })

  states.solid = { selectedBodyIds: ['br-2'], selectedBodyId: 'br-2', selectedFaceIds: [] }
  service.notifyChanged()
  service.dispose()
  await flush()
  assert.equal(calls, 0)

  service.notifyChanged()
  await flush()
  assert.equal(calls, 0)
})

test('退订后不再收到通知', async () => {
  const states = createStates()
  const service = serviceOf(states)
  let calls = 0
  const off = service.subscribe(() => {
    calls += 1
  })
  states.solid = { selectedBodyIds: ['br-2'], selectedBodyId: 'br-2', selectedFaceIds: [] }
  service.notifyChanged()
  await flush()
  assert.equal(calls, 1)
  off()
  off() // 幂等
  states.solid = { selectedBodyIds: [], selectedBodyId: null, selectedFaceIds: [] }
  service.notifyChanged()
  await flush()
  assert.equal(calls, 1)
})

test('get() 永不抛：取状态函数抛错 / 返回非对象 → 空快照', () => {
  for (const service of [
    createSelectionService({
      getGeoState: () => {
        throw new Error('geo 未就绪')
      },
      getSolidState: () => {
        throw new Error('solid 未就绪')
      },
    }),
    createSelectionService({ getGeoState: () => 42, getSolidState: () => 'x' }),
  ]) {
    assert.deepEqual(service.get(), {
      domain: '3d',
      revision: 0,
      count: 0,
      ids: [],
      items: [],
      faces: [],
      summary: '未选中任何对象',
    })
  }
})

test('截断：ids ≤ 500、items ≤ 50、truncated:true，count 与 ids 一致', () => {
  const states = createStates()
  const objects = []
  const selectedIds = []
  for (let index = 1; index <= 600; index += 1) {
    objects.push({ id: `pt-${index}`, kind: 'point' })
    selectedIds.push(`pt-${index}`)
  }
  states.geo = { document: documentOf(objects), selectedIds }
  const snapshot = serviceOf(states).get()
  assert.equal(snapshot.ids.length, 500)
  assert.equal(snapshot.items.length, 50)
  assert.equal(snapshot.count, snapshot.ids.length)
  assert.equal(snapshot.truncated, true)
  assert.equal(snapshot.ids[0], 'pt-1')
  assert.equal(snapshot.ids[499], 'pt-500')
  assert.match(snapshot.summary, /等 500 个$/)
})

test('get() 现算：会话状态改变后无需 notify 也能读到新值', () => {
  const states = createStates()
  const service = serviceOf(states)
  assert.equal(service.get().count, 0)
  states.solid = { selectedBodyIds: ['br-2'], selectedBodyId: 'br-2', selectedFaceIds: [] }
  assert.equal(service.get().count, 1)
  assert.equal(service.get().revision, 0, '没 notify 时 revision 不自己跳')
})
