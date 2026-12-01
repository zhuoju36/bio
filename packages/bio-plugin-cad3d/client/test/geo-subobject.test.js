/**
 * 子对象选择测试（P200）：三角形→面号映射、三角形顶点、标签与状态机。
 *
 * 没有 `faceOfTriangle` 时“面号”退化成三角形序号（`mapped:false`）；
 * 有映射表时用映射值（真 B-Rep 面）。两种口径都必须能在 UI 上讲清楚。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MESH_EDGE_SUB_SELECTION,
  MESH_FACE_SUB_SELECTION,
  MESH_SUB_MODES,
  MESH_VERTEX_SUB_SELECTION,
  POLY_EDGE_SUB_SELECTION,
  POLY_FACE_SUB_SELECTION,
  SUB_SELECTION_OBJECT_KINDS,
  collectMeshEditTarget,
  createSubSelection,
  formatSubSelectionState,
  meshFaceFromTriangle,
  meshTriangleVertices,
  normalizeSubSelection,
  normalizeSubSelectionList,
  sameSubSelection,
  subSelectionKey,
  subSelectionLabel,
  subSelectionObjectKinds,
} from '../geo-subobject.js'

/** 两个三角形（0–1–2、2–1–3）的扁平坐标。 */
const POSITIONS = new Float32Array([
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
])
const INDICES = new Uint32Array([0, 1, 2, 2, 1, 3])

test('P310 子对象 kind → 允许的对象 kind：poly-* 只住多重曲面，mesh-* 只住网格', () => {
  assert.equal(SUB_SELECTION_OBJECT_KINDS[POLY_FACE_SUB_SELECTION], 'polysurface')
  assert.equal(SUB_SELECTION_OBJECT_KINDS[POLY_EDGE_SUB_SELECTION], 'polysurface')
  assert.equal(SUB_SELECTION_OBJECT_KINDS[MESH_FACE_SUB_SELECTION], 'mesh')
  // 面/边两档的 poly-* 都是同一个对象 kind（Split 面/边共用一份选择计划）。
  assert.deepEqual(
    subSelectionObjectKinds([POLY_FACE_SUB_SELECTION, POLY_EDGE_SUB_SELECTION], 'face'),
    ['polysurface'],
  )
  assert.deepEqual(
    subSelectionObjectKinds([POLY_FACE_SUB_SELECTION, POLY_EDGE_SUB_SELECTION], 'edge'),
    ['polysurface'],
  )
  // 档位不同就只算这一档：面档不会把 mesh-edge 当成允许对象。
  assert.deepEqual(subSelectionObjectKinds([MESH_FACE_SUB_SELECTION], 'face'), ['mesh'])
  assert.deepEqual(subSelectionObjectKinds([MESH_EDGE_SUB_SELECTION], 'edge'), ['mesh'])
  assert.deepEqual(subSelectionObjectKinds([MESH_FACE_SUB_SELECTION], 'edge'), [])
  // 不给档位 = 这些 kind 涉及的全部对象 kind（去重、保持首次出现顺序）。
  assert.deepEqual(
    subSelectionObjectKinds([MESH_FACE_SUB_SELECTION, POLY_FACE_SUB_SELECTION]),
    ['mesh', 'polysurface'],
  )
  // 空/非法输入 = 不过滤（命令层据此保持对象级“最近者优先”）。
  assert.deepEqual(subSelectionObjectKinds(null), [])
  assert.deepEqual(subSelectionObjectKinds([], 'face'), [])
  assert.deepEqual(subSelectionObjectKinds(['unknown-kind'], 'face'), [])
})

test('meshFaceFromTriangle：无映射表回落三角形序号，有映射表用面号', () => {
  assert.deepEqual(meshFaceFromTriangle(undefined, 0), { faceIndex: 0, mapped: false })
  assert.deepEqual(meshFaceFromTriangle(null, 5), { faceIndex: 5, mapped: false })
  // 映射表长度不足/值非法都回落，不抛异常。
  assert.deepEqual(meshFaceFromTriangle([7], 3), { faceIndex: 3, mapped: false })
  assert.deepEqual(meshFaceFromTriangle([7, -1], 1), { faceIndex: 1, mapped: false })
  assert.deepEqual(meshFaceFromTriangle([7, 2], 1), { faceIndex: 2, mapped: true })
  assert.deepEqual(meshFaceFromTriangle(Uint32Array.from([4, 4, 9]), 2), {
    faceIndex: 9,
    mapped: true,
  })
  assert.deepEqual(meshFaceFromTriangle('not-an-array', 1), { faceIndex: 1, mapped: false })
  // 非法三角形序号（负数/小数/NaN）→ null，调用方跳过。
  assert.equal(meshFaceFromTriangle(undefined, -1), null)
  assert.equal(meshFaceFromTriangle(undefined, 1.5), null)
  assert.equal(meshFaceFromTriangle(undefined, Number.NaN), null)
})

test('meshTriangleVertices：按三角形取三个顶点；越界/坏索引返回 null', () => {
  assert.deepEqual(meshTriangleVertices(POSITIONS, INDICES, 0), [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ])
  assert.deepEqual(meshTriangleVertices(POSITIONS, INDICES, 1), [
    [1, 1, 0],
    [1, 0, 0],
    [0, 1, 0],
  ])
  assert.equal(meshTriangleVertices(POSITIONS, INDICES, 2), null, '三角形数不足')
  assert.equal(meshTriangleVertices(POSITIONS, INDICES, -1), null)
  assert.equal(meshTriangleVertices(null, INDICES, 0), null)
  assert.equal(meshTriangleVertices(POSITIONS, null, 0), null)
  // 索引指向不存在的顶点。
  assert.equal(meshTriangleVertices(POSITIONS, new Uint32Array([0, 1, 9]), 0), null)
})

test('normalizeSubSelection：只接受合法 mesh-face，triangleIndex 缺省=面号', () => {
  assert.deepEqual(normalizeSubSelection({ objectId: 'ms-1', faceIndex: 12, kind: 'mesh-face' }), {
    objectId: 'ms-1',
    faceIndex: 12,
    triangleIndex: 12,
    kind: MESH_FACE_SUB_SELECTION,
  })
  assert.deepEqual(
    normalizeSubSelection({ objectId: 'ms-1', faceIndex: 12, triangleIndex: 3 }),
    { objectId: 'ms-1', faceIndex: 12, triangleIndex: 3, kind: 'mesh-face' },
  )
  assert.equal(normalizeSubSelection(null), null)
  assert.equal(normalizeSubSelection({ objectId: '', faceIndex: 1 }), null)
  assert.equal(normalizeSubSelection({ objectId: 'ms-1', faceIndex: -1 }), null)
  assert.equal(normalizeSubSelection({ objectId: 'ms-1', faceIndex: 1, kind: 'face' }), null)
})

test('标签与相等判定：「子对象：ms-1 面 12」', () => {
  assert.equal(subSelectionLabel({ objectId: 'ms-1', faceIndex: 12, kind: 'mesh-face' }), '子对象：ms-1 面 12')
  assert.equal(subSelectionLabel(null), '子对象：无')
  assert.equal(subSelectionLabel({ objectId: 'ms-1', faceIndex: Number.NaN }), '子对象：无')
  assert.equal(
    sameSubSelection(
      { objectId: 'ms-1', faceIndex: 12 },
      { objectId: 'ms-1', faceIndex: 12, triangleIndex: 12 },
    ),
    true,
  )
  assert.equal(
    sameSubSelection({ objectId: 'ms-1', faceIndex: 12 }, { objectId: 'ms-1', faceIndex: 13 }),
    false,
  )
  assert.equal(
    sameSubSelection({ objectId: 'ms-1', faceIndex: 12 }, { objectId: 'ms-2', faceIndex: 12 }),
    false,
  )
  assert.equal(sameSubSelection(null, null), false)
})

test('formatSubSelectionState：关 / 开（未选面）/ 已选面', () => {
  assert.equal(formatSubSelectionState({ mode: false, selection: null }), '子对象：关')
  assert.equal(formatSubSelectionState({ mode: true, selection: null }), '子对象：开')
  assert.equal(
    formatSubSelectionState({
      mode: true,
      selection: { objectId: 'ms-1', faceIndex: 12, kind: 'mesh-face' },
    }),
    '子对象：ms-1 面 12',
  )
  assert.equal(formatSubSelectionState(null), '子对象：关')
})

test('状态机：切模式清面、同面 toggle、换面替换、reset 全清', () => {
  const state = createSubSelection()
  assert.deepEqual(state.get(), { mode: false, selection: null, text: '子对象：关' })
  let events = 0
  const unsubscribe = state.subscribe(() => {
    events += 1
  })
  state.setMode(true)
  assert.equal(state.get().mode, true)
  assert.equal(events, 1)
  state.setMode(true)
  assert.equal(events, 1, '同值不通知')

  const first = state.applyFace({ objectId: 'ms-1', faceIndex: 12, triangleIndex: 4 })
  assert.equal(first.toggledOff, false)
  assert.equal(first.selection.faceIndex, 12)
  assert.equal(first.selection.triangleIndex, 4)
  assert.equal(first.text, '子对象：ms-1 面 12')

  // 再点同一面 → 取消。
  const second = state.applyFace({ objectId: 'ms-1', faceIndex: 12, triangleIndex: 4 })
  assert.equal(second.toggledOff, true)
  assert.equal(second.selection, null)
  assert.equal(second.text, '子对象：开')

  // 换一个面 → 替换。
  state.applyFace({ objectId: 'ms-1', faceIndex: 3 })
  assert.equal(state.get().selection.faceIndex, 3)
  state.applyFace({ objectId: 'ms-2', faceIndex: 3 })
  assert.equal(state.get().selection.objectId, 'ms-2')

  // 关模式同时清掉面选择。
  state.setMode(false)
  assert.deepEqual(state.get(), { mode: false, selection: null, text: '子对象：关' })

  // reset 幂等：已经全关时不再发事件。
  const before = events
  state.reset()
  assert.equal(events, before)
  unsubscribe()
  state.setMode(true)
  assert.equal(events, before, '退订后不再回调')
})

test('clearSelection 只清面、不改模式；set 对非法值等价于清空', () => {
  const state = createSubSelection({ mode: true, selection: { objectId: 'ms-1', faceIndex: 7 } })
  assert.equal(state.get().text, '子对象：ms-1 面 7')
  state.clearSelection()
  assert.equal(state.get().mode, true)
  assert.equal(state.get().selection, null)
  state.set({ objectId: 'ms-2', faceIndex: 9, kind: 'mesh-face' })
  assert.equal(state.get().selection.objectId, 'ms-2')
  state.set({ objectId: 'ms-2', faceIndex: -1 })
  assert.equal(state.get().selection, null, '非法子选择按清空处理')
})

/* ───────── P240：顶点 / 边 / 面三档 + 多选 ───────── */

test('normalizeSubSelection：顶点/边/面三种 kind 与坏输入', () => {
  assert.deepEqual(
    normalizeSubSelection({ objectId: 'ms-1', kind: MESH_VERTEX_SUB_SELECTION, vertexIndex: 3 }),
    { objectId: 'ms-1', vertexIndex: 3, kind: MESH_VERTEX_SUB_SELECTION },
  )
  assert.equal(normalizeSubSelection({ objectId: 'ms-1', kind: 'mesh-vertex' }), null)
  assert.equal(
    normalizeSubSelection({ objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: -1 }),
    null,
  )
  assert.deepEqual(
    normalizeSubSelection({
      objectId: 'ms-1',
      kind: MESH_EDGE_SUB_SELECTION,
      edgeIndex: 5,
      vertexA: 1,
      vertexB: 4,
    }),
    {
      objectId: 'ms-1',
      kind: MESH_EDGE_SUB_SELECTION,
      edgeIndex: 5,
      vertexA: 1,
      vertexB: 4,
    },
  )
  // 只有 edgeIndex 也能定位；只有一端/什么都没有则非法。
  assert.deepEqual(
    normalizeSubSelection({ objectId: 'ms-1', kind: 'mesh-edge', edgeIndex: 2 }),
    { objectId: 'ms-1', kind: 'mesh-edge', edgeIndex: 2 },
  )
  assert.equal(normalizeSubSelection({ objectId: 'ms-1', kind: 'mesh-edge', vertexA: 1 }), null)
  assert.equal(normalizeSubSelection({ objectId: 'ms-1', kind: 'mesh-edge' }), null)
  // 旧形状：kind 缺省=面，不接受未知 kind。
  assert.equal(normalizeSubSelection({ objectId: 'ms-1', faceIndex: 2, kind: 'edge' }), null)
})

test('选择键/相等判定/标签：三种 kind 不互相混淆', () => {
  const vertex = { objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 2 }
  const edge = { objectId: 'ms-1', kind: 'mesh-edge', edgeIndex: 7, vertexA: 2, vertexB: 5 }
  const face = { objectId: 'ms-1', kind: 'mesh-face', faceIndex: 3, triangleIndex: 3 }
  assert.notEqual(subSelectionKey(vertex), subSelectionKey(edge))
  assert.notEqual(subSelectionKey(edge), subSelectionKey(face))
  assert.equal(sameSubSelection(vertex, { ...vertex }), true)
  assert.equal(sameSubSelection(edge, { ...edge, edgeIndex: 8, vertexA: 2, vertexB: 5 }), false)
  // 没有 edgeIndex 时按端点判定（与 edgeIndex 版本不同键，但同类端点相等）。
  assert.equal(
    sameSubSelection(
      { objectId: 'ms-1', kind: 'mesh-edge', vertexA: 2, vertexB: 5 },
      { objectId: 'ms-1', kind: 'mesh-edge', vertexA: 5, vertexB: 2 },
    ),
    true,
  )
  assert.equal(subSelectionLabel(vertex), '子对象：ms-1 顶点 2')
  assert.equal(subSelectionLabel(edge), '子对象：ms-1 边 7（2-5）')
  assert.equal(subSelectionLabel(face), '子对象：ms-1 面 3')
  assert.equal(normalizeSubSelectionList([vertex, vertex, face]).length, 2)
})

test('状态机：三档模式 + 数量文案；换档清空旧选择', () => {
  const state = createSubSelection()
  state.setMode(true)
  assert.equal(state.snapshot().subMode, 'face')
  assert.equal(state.snapshot().text, '子对象：面 0 个')

  state.setSubMode('vertex')
  assert.equal(state.snapshot().subMode, 'vertex')
  state.applySubSelection({ objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 1 })
  state.applySubSelection(
    { objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 2 },
    { append: true },
  )
  const snapshot = state.snapshot()
  assert.equal(snapshot.count, 2)
  assert.deepEqual(snapshot.counts, { vertex: 2, edge: 0, face: 0 })
  assert.equal(snapshot.text, '子对象：ms-1 顶点 2 个')
  assert.equal(state.get().selection.vertexIndex, 2, '旧口径 selection 是最后加入的子选择')

  // Ctrl 切换掉一个。
  const toggled = state.applySubSelection(
    { objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 1 },
    { additive: true },
  )
  assert.equal(toggled.toggledOff, true)
  assert.equal(toggled.count, 1)

  // 换档清空：顶点高亮不能带到边档。
  state.setSubMode('edge')
  assert.equal(state.snapshot().count, 0)
  assert.equal(state.snapshot().text, '子对象：边 0 个')
  assert.deepEqual(MESH_SUB_MODES, ['vertex', 'edge', 'face'])
})

test('状态机：框选替换/追加/删除，混合档位给数量明细', () => {
  const state = createSubSelection({ mode: true, subMode: 'vertex' })
  state.setSelections([
    { objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 0 },
    { objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 1 },
  ])
  assert.equal(state.snapshot().count, 2)
  state.addSelections([{ objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 2 }])
  assert.equal(state.snapshot().count, 3)
  // 重复追加不重复计数。
  state.addSelections([{ objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 2 }])
  assert.equal(state.snapshot().count, 3)
  // 替换语义：框选 0 命中 = 清空。
  state.setSelections([])
  assert.equal(state.snapshot().count, 0)

  // 混合档位（直接构造）：文案给数量明细。
  const mixed = createSubSelection({
    mode: true,
    selections: [
      { objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 0 },
      { objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 1 },
      { objectId: 'ms-1', kind: 'mesh-edge', edgeIndex: 3, vertexA: 0, vertexB: 2 },
    ],
  })
  assert.equal(mixed.snapshot().text, '子对象：ms-1 3 个（顶点 2、边 1）')
  mixed.removeSelections([{ objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 0 }])
  assert.equal(mixed.snapshot().count, 2)
})

test('M1 预留：collectMeshEditTarget 按对象分组顶点/边/三角索引', () => {
  const target = collectMeshEditTarget([
    { objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 2 },
    { objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 4 },
    { objectId: 'ms-1', kind: 'mesh-edge', edgeIndex: 7, vertexA: 2, vertexB: 4 },
    { objectId: 'ms-1', kind: 'mesh-face', faceIndex: 3, triangleIndex: 5 },
    { objectId: 'ms-2', kind: 'mesh-vertex', vertexIndex: 1 },
  ])
  assert.equal(target.ok, true)
  assert.equal(target.count, 5)
  assert.deepEqual(target.objectIds, ['ms-1', 'ms-2'])
  assert.deepEqual(target.byObject[0].vertexIndices, [2, 4])
  assert.deepEqual(target.byObject[0].edgeIndices, [7])
  assert.deepEqual(target.byObject[0].triangleIndices, [5])
  assert.deepEqual(target.byObject[1].vertexIndices, [1])
  assert.deepEqual(target.edges[0], {
    objectId: 'ms-1',
    edgeIndex: 7,
    vertexA: 2,
    vertexB: 4,
  })
  assert.deepEqual(collectMeshEditTarget(null).count, 0)
})

test('Shift 命中已选项只加不减（Ctrl 才切换；无修饰点唯一已选项才取消）', () => {
  const state = createSubSelection({ mode: true, subMode: 'vertex' })
  const first = { objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 1 }
  state.applySubSelection(first)
  // Shift 再点同一项：保持 1 个。
  const kept = state.applySubSelection(first, { append: true })
  assert.equal(kept.count, 1)
  assert.equal(kept.toggledOff, false)
  // Ctrl 再点同一项：切换掉。
  const toggled = state.applySubSelection(first, { additive: true })
  assert.equal(toggled.count, 0)
  assert.equal(toggled.toggledOff, true)
  // 无修饰点唯一已选项：取消（P200 语义）。
  state.applySubSelection(first)
  const cleared = state.applySubSelection(first)
  assert.equal(cleared.count, 0)
  assert.equal(cleared.toggledOff, true)
})
