/**
 * 子对象选择测试（P200）：三角形→面号映射、三角形顶点、标签与状态机。
 *
 * 没有 `faceOfTriangle` 时“面号”退化成三角形序号（`mapped:false`）；
 * 有映射表时用映射值（真 B-Rep 面）。两种口径都必须能在 UI 上讲清楚。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MESH_FACE_SUB_SELECTION,
  createSubSelection,
  formatSubSelectionState,
  meshFaceFromTriangle,
  meshTriangleVertices,
  normalizeSubSelection,
  sameSubSelection,
  subSelectionLabel,
} from '../geo-subobject.js'

/** 两个三角形（0–1–2、2–1–3）的扁平坐标。 */
const POSITIONS = new Float32Array([
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
])
const INDICES = new Uint32Array([0, 1, 2, 2, 1, 3])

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
