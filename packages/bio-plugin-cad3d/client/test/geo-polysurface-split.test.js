/**
 * P266 多重曲面**面级分割/重建**的纯函数测试（不加载 DOM / three）。
 *
 * 钉住决策点，而不是行数：
 *  - `splitFaceGroupsByFace`：选中面一组 + 其余面一组；选全部面/0 张面被拒；
 *    越界面号丢弃并回传数量（不静默当合法面号用）；
 *  - `splitFaceGroupsByEdges`：把边当"剪开"，按面邻接图取连通分量；
 *    只连 1 个分量 = 没切开，拒绝；非流形边（>2 面）两两断开；
 *  - `buildSplitPolySurfacePayload`：结果**不写 sources**（同一事务要删原对象），
 *    溯源写 `editHistory`；缺 B-Rep/拓扑/网格给出可操作原因；
 *  - `checkPolySurfaceRebuild`：面数变化如实报告（重建是刷新，不是改设计）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildSplitPolySurfacePayload,
  checkPolySurfaceRebuild,
  splitFaceGroupsByEdges,
  splitFaceGroupsByFace,
} from '../geo-polysurface-subobject.js'

/** 两张面、一条共边的平面多重曲面（与 P261 集成测试同一几何）。 */
function twoFacePolySurface(overrides = {}) {
  return {
    kind: 'polysurface',
    id: 'sf-1',
    topology: {
      solid: false,
      faces: [
        { area: 16, triangleCount: 2 },
        { area: 16, triangleCount: 2 },
      ],
      edges: [
        { points: [[4, 0, 0], [4, 4, 0]], faceIndices: [0, 1] },
        { points: [[0, 0, 0], [0, 4, 0]], faceIndices: [0] },
        { points: [[8, 0, 0], [8, 4, 0]], faceIndices: [1] },
      ],
    },
    ...overrides,
  }
}

function snapshot(faceCount = 1) {
  return {
    brep: { codec: 'occt-brep@1', dataBase64: 'AAAA' },
    topology: {
      solid: false,
      faces: Array.from({ length: faceCount }, () => ({ area: 16, triangleCount: 2 })),
      edges: [],
    },
    mesh: { positionsBase64: 'AA==', indicesBase64: 'AA==', triangleCount: faceCount * 2, vertexCount: 4 },
    area: 16 * faceCount,
    bounds: { min: [0, 0, 0], max: [8, 4, 0] },
    valid: true,
  }
}

test('P266 splitFaceGroupsByFace：选中面 + 其余面两块，顺序稳定', () => {
  const result = splitFaceGroupsByFace(twoFacePolySurface(), [0])
  assert.equal(result.ok, true)
  assert.deepEqual(result.groups, [{ faceIndices: [0] }, { faceIndices: [1] }])
  assert.deepEqual(result.rejected, [])
})

test('P266 splitFaceGroupsByFace：选全部面/0 张面/空参数都被拒（有可读原因）', () => {
  const all = splitFaceGroupsByFace(twoFacePolySurface(), [0, 1])
  assert.equal(all.ok, false)
  assert.match(all.message, /全部 2 张面/)

  const none = splitFaceGroupsByFace(twoFacePolySurface(), [])
  assert.equal(none.ok, false)
  assert.match(none.message, /至少 1 张面/)

  const missing = splitFaceGroupsByFace(undefined, [0])
  assert.equal(missing.ok, false)
  assert.match(missing.message, /不是多重曲面/)
})

test('P266 splitFaceGroupsByFace：越界面号被丢弃并回传（不静默当合法面号）', () => {
  const result = splitFaceGroupsByFace(twoFacePolySurface(), [0, 5, 9])
  assert.equal(result.ok, true)
  assert.deepEqual(result.groups[0], { faceIndices: [0] })
  assert.deepEqual(result.rejected, [5, 9])
  // 只选越界面号：没有合法输入，必须拒绝。
  const onlyBad = splitFaceGroupsByFace(twoFacePolySurface(), [5])
  assert.equal(onlyBad.ok, false)
  assert.match(onlyBad.message, /越界/)
})

test('P266 splitFaceGroupsByEdges：剪开共边 → 按连通分量分成两块', () => {
  const result = splitFaceGroupsByEdges(twoFacePolySurface(), [0])
  assert.equal(result.ok, true)
  assert.deepEqual(result.groups, [{ faceIndices: [0] }, { faceIndices: [1] }])
})

test('P266 splitFaceGroupsByEdges：剪开放边界不改变连通性 → 拒绝（否则产出一份重复对象）', () => {
  // 边 1 只相邻面 0：剪它不会把对象分开。
  const result = splitFaceGroupsByEdges(twoFacePolySurface(), [1])
  assert.equal(result.ok, false)
  assert.match(result.message, /没有把对象分成两块/)
})

test('P266 splitFaceGroupsByEdges：同一几何边的重复拓扑边一起剪（OCCT 逐面导边）', () => {
  // 两张面共享同一条几何边，但拓扑里是两条边（各面一条，端点相同）：
  // 只剪其中一条时两张面仍连通；用户点的是"一条看得见的边"。
  const object = {
    kind: 'polysurface',
    id: 'sf-3',
    topology: {
      solid: false,
      faces: [{ area: 16 }, { area: 16 }],
      edges: [
        // 面 0 的边界边
        { points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] },
        // 共边（面 0 侧）
        { points: [[4, 0, 0], [4, 4, 0]], faceIndices: [0, 1] },
        // 共边（面 1 侧，几何同一条）
        { points: [[4, 4, 0], [4, 0, 0]], faceIndices: [0, 1] },
        { points: [[8, 0, 0], [8, 4, 0]], faceIndices: [1] },
      ],
    },
  }
  const result = splitFaceGroupsByEdges(object, [1])
  assert.equal(result.ok, true)
  assert.deepEqual(result.groups, [{ faceIndices: [0] }, { faceIndices: [1] }])
})

test('P266 splitFaceGroupsByEdges：非流形边（3 面同边）剪开 → 各自独立成块', () => {
  // 唯一一条边同时相邻 3 张面（非流形）；剪它以后三张面互不连通。
  const object = {
    kind: 'polysurface',
    id: 'sf-2',
    topology: {
      solid: false,
      faces: [{ area: 1 }, { area: 1 }, { area: 1 }],
      edges: [{ points: [[0, 0, 0], [1, 0, 0]], faceIndices: [0, 1, 2] }],
    },
  }
  const result = splitFaceGroupsByEdges(object, [0])
  assert.equal(result.ok, true)
  assert.deepEqual(result.groups, [
    { faceIndices: [0] },
    { faceIndices: [1] },
    { faceIndices: [2] },
  ])
})

test('P266 splitFaceGroupsByEdges：越界边号丢弃并回传；空选择被拒', () => {
  const result = splitFaceGroupsByEdges(twoFacePolySurface(), [0, 7])
  assert.equal(result.ok, true)
  assert.deepEqual(result.rejected, [7])
  const empty = splitFaceGroupsByEdges(twoFacePolySurface(), [])
  assert.equal(empty.ok, false)
  assert.match(empty.message, /至少 1 条边/)
})

test('P266 buildSplitPolySurfacePayload：不写 sources、溯源写 editHistory', () => {
  const built = buildSplitPolySurfacePayload(
    { sourceId: 'sf-1', op: 'split' },
    [3, 1],
    snapshot(2),
  )
  assert.equal(built.ok, true)
  assert.deepEqual(built.payload.sources, [])
  assert.deepEqual(built.payload.editHistory, [{ op: 'split', sourceId: 'sf-1', faces: [1, 3] }])
  assert.equal(built.payload.kind, 'polysurface')
  assert.equal(built.payload.area, 32)
})

test('P266 buildSplitPolySurfacePayload：缺 B-Rep/拓扑/网格/面积都给出可操作原因', () => {
  const cases = [
    [{}, snapshot()],
    [{ sourceId: '', op: 'split' }, snapshot()],
    [{ sourceId: 'sf-1', op: 'split' }, { ...snapshot(), brep: { codec: 'occt-brep@1', dataBase64: '' } }],
    [{ sourceId: 'sf-1', op: 'split' }, { ...snapshot(), topology: {} }],
    [{ sourceId: 'sf-1', op: 'split' }, { ...snapshot(), mesh: {} }],
    [{ sourceId: 'sf-1', op: 'split' }, { ...snapshot(), area: Number.NaN }],
  ]
  for (const [options, snap] of cases) {
    const built = buildSplitPolySurfacePayload(options, [0], snap)
    assert.equal(built.ok, false, JSON.stringify(options))
    assert.ok(built.message.length > 0)
  }
})

test('P266 checkPolySurfaceRebuild：面数/面积如实报告，坏快照给原因', () => {
  const object = { kind: 'polysurface', id: 'sf-1', topology: { faces: [{ area: 16 }, { area: 16 }] }, area: 32 }
  const same = checkPolySurfaceRebuild(object, snapshot(2))
  assert.equal(same.ok, true)
  assert.equal(same.faceCountChanged, false)
  assert.equal(same.nextFaceCount, 2)

  const changed = checkPolySurfaceRebuild(object, { ...snapshot(1), area: 16 })
  assert.equal(changed.ok, true)
  assert.equal(changed.faceCountChanged, true)
  assert.equal(changed.previousFaceCount, 2)
  assert.equal(changed.nextFaceCount, 1)

  assert.equal(checkPolySurfaceRebuild({ kind: 'point' }, snapshot()).ok, false)
  assert.equal(checkPolySurfaceRebuild(object, { ...snapshot(), brep: { codec: 'occt-brep@1', dataBase64: '' } }).ok, false)
  assert.equal(checkPolySurfaceRebuild(object, { ...snapshot(), area: Number.POSITIVE_INFINITY }).ok, false)
})
