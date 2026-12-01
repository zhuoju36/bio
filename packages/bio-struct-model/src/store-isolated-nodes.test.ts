/**
 * 孤立结点（点画锚点）在**模型仓库**里的生命周期。
 *
 * 这些断言锁的是用户按撤销时看到的顺序与粒度：
 *
 *  - 新建 / 删除孤立结点各是一条命令，撤销回到命令前；
 *  - 删除后撤销要**插回原下标**（结点列表的顺序对用户可见）；
 *  - 新建构件时"删掉被端点取代的孤立结点"必须与新建落在**同一条命令**里：
 *    按一次撤销 → 构件消失、孤立结点回来；
 *  - `snapshot()` → `from()` 往返不能丢字段（丢了会在存盘/打开后消失）。
 *
 * 孤立结点**不进派生 IR**：这里同时钉住"加了结点之后 `derive().model.nodes`
 * 不变"，避免有人顺手把它塞进 IR 让求解器矩阵奇异。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument } from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'

const SECTION = { id: 1, name: '300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10 }

/** 一根梁 (0,0,0)–(6,0,0)，可派生。 */
function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '点画',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 2,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function storeWith(nodes: readonly (readonly [number, number, number])[]): StructModelStore {
  return StructModelStore.from({ ...baseDocument(), isolatedNodes: nodes })
}

test('addIsolatedNode：写入文档、返回下标，一次 undo 回到没有该字段', () => {
  const store = StructModelStore.from(baseDocument())
  assert.deepEqual(store.isolatedNodes(), [])

  const index = store.addIsolatedNode([0, 3, 0])
  assert.equal(index, 0)
  assert.deepEqual(store.isolatedNodes(), [[0, 3, 0]])
  assert.deepEqual(store.snapshot().isolatedNodes, [[0, 3, 0]])

  assert.equal(store.undo(), true)
  // 撤销后连**键**一起消失：文档与调用前逐字段一致，而不是留一个 `isolatedNodes: []`。
  assert.equal(Object.hasOwn(store.snapshot(), 'isolatedNodes'), false)

  assert.equal(store.redo(), true)
  assert.deepEqual(store.isolatedNodes(), [[0, 3, 0]])
})

test('addIsolatedNode：同一位置重复 / 与构件端点重合都在入口拒绝（可操作消息）', () => {
  const store = storeWith([[0, 3, 0]])

  // 容差内（1e-7 m）视为同一结点。
  assert.throws(() => store.addIsolatedNode([0, 3, 0.0000001]), /已经存在/)
  // 与梁的 i 端 (0,0,0) 重合：应提示直接用构件端点。
  assert.throws(() => store.addIsolatedNode([0, 0, 0]), /构件 1 的端点重合/)
  assert.throws(() => store.addIsolatedNode([Number.NaN, 0, 0]), /3 个有限数/)
  assert.deepEqual(store.isolatedNodes(), [[0, 3, 0]], '失败的调用不改文档')
})

test('removeIsolatedNode：按下标删除；撤销插回原下标（顺序可见）', () => {
  const store = storeWith([
    [0, 3, 0],
    [3, 3, 0],
    [6, 3, 0],
  ])
  store.removeIsolatedNode(1)
  assert.deepEqual(store.isolatedNodes(), [
    [0, 3, 0],
    [6, 3, 0],
  ])
  store.undo()
  assert.deepEqual(
    store.isolatedNodes(),
    [
      [0, 3, 0],
      [3, 3, 0],
      [6, 3, 0],
    ],
    '撤销必须插回原下标，不能追加到末尾',
  )
  assert.throws(() => store.removeIsolatedNode(9), /越界/)
  assert.throws(() => store.removeIsolatedNode(-1), /越界/)
})

test('removeIsolatedNode：仍被构件 / Link / 刚性连接 / 编组引用时整条拒绝（不占撤销步）', () => {
  const point: readonly [number, number, number] = [0, 3, 0]
  const store = StructModelStore.from({
    ...baseDocument(),
    nextId: 11,
    isolatedNodes: [point],
    links: [{ id: 8, positions: [point, [6, 3, 0]], stiffness: [0, 0, 1e6, 0, 0, 0] }],
    rigidLinks: [{ id: 9, positions: [point, [6, 0, 0]], dofs: 7 }],
    groups: [
      {
        id: 10,
        kind: 'point',
        name: '锚点组',
        membership: 'explicit',
        nodeRefs: [point],
        attributes: {},
      },
    ],
  })
  const before = store.snapshot()
  assert.throws(
    () => store.removeIsolatedNode(0),
    (error: unknown) =>
      error instanceof Error &&
      /连接 8/.test(error.message) &&
      /刚性连接 9/.test(error.message) &&
      /编组 10/.test(error.message),
    '错误里必须点名全部引用方，用户才知道先删什么',
  )
  assert.deepEqual(store.snapshot(), before, '失败的删除不改文档')
  assert.equal(store.undo(), false, '失败的删除不占撤销步')

  // 解除引用后同一个结点可以删除；删除仍然可撤销。
  store.removeLink(8)
  store.removeRigidLink(9)
  store.removeGroup(10)
  store.removeIsolatedNode(0)
  assert.deepEqual(store.isolatedNodes(), [])
  store.undo()
  assert.deepEqual(store.isolatedNodes(), [point], '撤销把结点按原下标插回')
})

test('addMember(consumeIsolatedNodes)：新建构件与被端点取代的孤立结点同一步撤销', () => {
  const store = storeWith([
    [0, 3, 0],
    [0, 3, 6],
  ])
  // 从 (0,3,0) 画一根梁到 (0,3,6)：两端各有一个孤立结点，都该被端点取代。
  const created = store.addMember(
    {
      kind: 'frame',
      sectionId: SECTION.id,
      materialId: C30.id,
      points: [
        [0, 3, 0],
        [0, 3, 6],
      ],
    },
    { consumeIsolatedNodes: true },
  )
  assert.equal(created, 2)
  assert.deepEqual(store.isolatedNodes(), [], '两端都被端点取代')
  assert.equal(store.snapshot().members.length, 2)

  assert.equal(store.undo(), true)
  assert.deepEqual(
    store.isolatedNodes(),
    [
      [0, 3, 0],
      [0, 3, 6],
    ],
    '一次撤销：构件消失、孤立结点原样回来',
  )
  assert.equal(store.snapshot().members.length, 1)
})

test('addMember(consumeIsolatedNodes)：不重合的孤立结点保留；缺省不消费', () => {
  const store = storeWith([
    [0, 3, 0],
    [3, 5, 0],
  ])
  store.addMember(
    {
      kind: 'frame',
      sectionId: SECTION.id,
      materialId: C30.id,
      points: [
        [0, 3, 0],
        [0, 3, 6],
      ],
    },
    { consumeIsolatedNodes: true },
  )
  assert.deepEqual(store.isolatedNodes(), [[3, 5, 0]], '只删被端点取代的那一个')

  // 缺省不消费：轴网生成 / 图纸提取不会因为坐标碰巧重合就改点画数据。
  const other = storeWith([[0, 3, 0]])
  other.addMember({
    kind: 'frame',
    sectionId: SECTION.id,
    materialId: C30.id,
    points: [
      [0, 3, 0],
      [0, 6, 0],
    ],
  })
  assert.deepEqual(other.isolatedNodes(), [[0, 3, 0]])
})

test('孤立结点不进派生 IR：derive().model.nodes 不变（否则求解矩阵奇异）', () => {
  const without = StructModelStore.from(baseDocument())
  const withNodes = storeWith([[0, 3, 0]])
  const a = without.derive()
  const b = withNodes.derive()
  assert.equal(b.model.nodes.length, a.model.nodes.length)
  assert.deepEqual(b.model.elements, a.model.elements)
  assert.equal(b.model.nodes.length, 2, '一根梁只有两个结点')
})

test('snapshot → from 往返保留 isolatedNodes（存盘/打开后不丢）', () => {
  const store = storeWith([
    [0, 3, 0],
    [1.5, 0, 0],
  ])
  const roundTrip = StructModelStore.from(store.snapshot())
  assert.deepEqual(roundTrip.isolatedNodes(), [
    [0, 3, 0],
    [1.5, 0, 0],
  ])
  assert.deepEqual(
    StructModelStore.from(roundTrip.snapshot()).isolatedNodes(),
    roundTrip.isolatedNodes(),
    '二次往返仍然稳定',
  )
})

test('isProjectDocument 之外的"最小模型"也能带 isolatedNodes（normalize 保留）', () => {
  const store = new StructModelStore({
    name: '最小模型',
    members: baseDocument().members,
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    isolatedNodes: [[0, 3, 0]],
  })
  assert.deepEqual(store.snapshot().isolatedNodes, [[0, 3, 0]])
})
