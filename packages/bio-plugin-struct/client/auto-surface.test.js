/**
 * 自动成面的纯算法契约：只按选中框架构件找 3 / 4 边环，端点用节点身份，
 * 四角面按几何周边排序，退化 / 重复面不进入结果。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { autoSurfaceReversalIndices, findAutoSurfaceCandidates } from './auto-surface.js'
import { structMessages } from './messages.js'

test('自动成面浮窗的确认按钮文案：直接是「生成」', () => {
  assert.equal(structMessages['zh-CN']['struct.viewport.auto-surface.generate'], '生成')
  assert.equal(structMessages['en-US']['struct.viewport.auto-surface.generate'], 'Generate')
})

/**
 * @param {Array<[number, number[]]>} vertices [节点 id, 坐标]
 * @param {Array<[number, number, number, string?]>} edges [构件 id, i, j, kind?]
 */
function makeDocument(vertices, edges) {
  return {
    joints: vertices.map(([id, coords]) => ({ id, coords })),
    members: edges.map(([id, left, right, kind = 'frame']) => ({
      id,
      kind,
      joints: [left, right],
    })),
  }
}

const triangleDocument = () =>
  makeDocument(
    [
      [1, [0, 0, 0]],
      [2, [2, 0, 0]],
      [3, [0, 2, 0]],
    ],
    [
      [1, 1, 2],
      [2, 2, 3],
      [3, 3, 1],
    ],
  )

test('三角形环：三根选中框架 → 一个三角形候选，节点身份保留', () => {
  const document = triangleDocument()
  const result = findAutoSurfaceCandidates(document, [1, 2, 3])
  assert.equal(result.selectedFrameCount, 3)
  assert.equal(result.edgeCount, 3)
  assert.deepEqual(
    result.candidates.map((candidate) => [candidate.shape, candidate.jointIds]),
    [['triangle', [1, 2, 3]]],
  )
  assert.deepEqual(result.candidates[0]?.points, [
    [0, 0, 0],
    [2, 0, 0],
    [0, 2, 0],
  ])
})

test('四边形环：四根选中框架 → 一个四角面，按周边顺序返回', () => {
  const document = makeDocument(
    [
      [1, [0, 0, 0]],
      [2, [2, 0, 0]],
      [3, [2, 2, 0]],
      [4, [0, 2, 0]],
    ],
    [
      [1, 1, 2],
      [2, 2, 3],
      [3, 3, 4],
      [4, 4, 1],
    ],
  )
  const result = findAutoSurfaceCandidates(document, [1, 2, 3, 4])
  assert.equal(result.candidates.length, 1)
  assert.equal(result.candidates[0]?.shape, 'quad')
  assert.deepEqual(result.candidates[0]?.jointIds, [1, 2, 3, 4])
})

test('四角面按几何周边重排：DFS 绕成蝴蝶结的 1-2-3-4 也输出合法周边', () => {
  const document = makeDocument(
    [
      [1, [0, 0, 0]],
      [2, [1, 1, 0]],
      [3, [1, 0, 0]],
      [4, [0, 1, 0]],
    ],
    [
      [1, 1, 2],
      [2, 2, 3],
      [3, 3, 4],
      [4, 4, 1],
    ],
  )
  const result = findAutoSurfaceCandidates(document, [1, 2, 3, 4])
  assert.equal(result.candidates.length, 1)
  assert.equal(result.candidates[0]?.shape, 'quad')
  // 1-2-3-4 是交叉顺序；几何周边从最小节点 1 出发为 1-4-2-3。
  assert.deepEqual(result.candidates[0]?.jointIds, [1, 4, 2, 3])
})

test('同一对节点的并行框架只算一条拓扑边，不会生成重复环', () => {
  const document = makeDocument(
    [
      [1, [0, 0, 0]],
      [2, [2, 0, 0]],
      [3, [0, 2, 0]],
    ],
    [
      [1, 1, 2],
      [2, 1, 2],
      [3, 2, 3],
      [4, 3, 1],
    ],
  )
  const result = findAutoSurfaceCandidates(document, [1, 2, 3, 4])
  assert.equal(result.selectedFrameCount, 4)
  assert.equal(result.edgeCount, 3)
  assert.equal(result.candidates.length, 1)
  assert.deepEqual(result.candidates[0]?.jointIds, [1, 2, 3])
})

test('同一组四个节点的多个 4 环（K4）只保留一张几何面；三角环照常各自保留', () => {
  const document = makeDocument(
    [
      [1, [0, 0, 0]],
      [2, [2, 0, 0]],
      [3, [2, 2, 0]],
      [4, [0, 2, 0]],
    ],
    [
      [1, 1, 2],
      [2, 2, 3],
      [3, 3, 4],
      [4, 4, 1],
      [5, 1, 3],
      [6, 2, 4],
    ],
  )
  const result = findAutoSurfaceCandidates(document, [1, 2, 3, 4, 5, 6])
  assert.equal(result.edgeCount, 6)
  assert.deepEqual(
    result.candidates.map((candidate) => [candidate.shape, candidate.jointIds]),
    [
      ['triangle', [1, 2, 3]],
      ['triangle', [1, 2, 4]],
      ['triangle', [1, 3, 4]],
      ['triangle', [2, 3, 4]],
      ['quad', [1, 2, 3, 4]],
    ],
  )
})

test('三角环与四边环可以从互不相连的选中框架里同时找到', () => {
  const document = makeDocument(
    [
      [1, [0, 0, 0]],
      [2, [2, 0, 0]],
      [3, [0, 2, 0]],
      [4, [10, 0, 0]],
      [5, [12, 0, 0]],
      [6, [12, 2, 0]],
      [7, [10, 2, 0]],
    ],
    [
      [1, 1, 2],
      [2, 2, 3],
      [3, 3, 1],
      [4, 4, 5],
      [5, 5, 6],
      [6, 6, 7],
      [7, 7, 4],
    ],
  )
  const result = findAutoSurfaceCandidates(document, [1, 2, 3, 4, 5, 6, 7])
  assert.deepEqual(
    result.candidates.map((candidate) => [candidate.shape, candidate.jointIds]),
    [
      ['triangle', [1, 2, 3]],
      ['quad', [4, 5, 6, 7]],
    ],
  )
})

test('退化环（三点共线）与非框架构件均不参与', () => {
  const collinear = makeDocument(
    [
      [1, [0, 0, 0]],
      [2, [1, 0, 0]],
      [3, [2, 0, 0]],
    ],
    [
      [1, 1, 2],
      [2, 2, 3],
      [3, 3, 1],
    ],
  )
  assert.deepEqual(findAutoSurfaceCandidates(collinear, [1, 2, 3]).candidates, [])

  const withSurfaces = makeDocument(
    [
      [1, [0, 0, 0]],
      [2, [2, 0, 0]],
      [3, [0, 2, 0]],
    ],
    [
      [1, 1, 2, 'frame'],
      [2, 2, 3, 'frame'],
      [3, 3, 1, 'frame'],
      [4, 1, 2, 'cable'],
      [5, 2, 3, 'link'],
    ],
  )
  const result = findAutoSurfaceCandidates(withSurfaces, [1, 2, 3, 4, 5])
  assert.equal(result.selectedFrameCount, 3)
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.jointIds),
    [[1, 2, 3]],
  )
})

test('凹四角面保留简单环拓扑序，不按质心极角错连', () => {
  const document = makeDocument(
    [
      [1, [0, 0, 0]],
      [2, [10, 0, 0]],
      [3, [10, 10, 0]],
      [4, [9, 1, 0]],
    ],
    [
      [1, 1, 2],
      [2, 2, 3],
      [3, 3, 4],
      [4, 4, 1],
    ],
  )
  const result = findAutoSurfaceCandidates(document, [1, 2, 3, 4])
  assert.equal(result.candidates.length, 1)
  assert.deepEqual(result.candidates[0]?.jointIds, [1, 2, 3, 4])
})

test('非共面四角环超过 5e-10 平面度容差，不进入候选', () => {
  const document = makeDocument(
    [
      [1, [0, 0, 0]],
      [2, [2, 0, 0]],
      [3, [2, 2, 0]],
      [4, [0, 2, 1e-5]],
    ],
    [
      [1, 1, 2],
      [2, 2, 3],
      [3, 3, 4],
      [4, 4, 1],
    ],
  )
  assert.deepEqual(findAutoSurfaceCandidates(document, [1, 2, 3, 4]).candidates, [])
})

test('已有同节点集的 surface 构件不重复生成候选', () => {
  const document = makeDocument(
    [
      [1, [0, 0, 0]],
      [2, [2, 0, 0]],
      [3, [2, 2, 0]],
      [4, [0, 2, 0]],
    ],
    [
      [1, 1, 2],
      [2, 2, 3],
      [3, 3, 4],
      [4, 4, 1],
    ],
  )
  document.members.push({ id: 9, kind: 'surface', joints: [3, 2, 1, 4] })
  assert.deepEqual(findAutoSurfaceCandidates(document, [1, 2, 3, 4]).candidates, [])
})

test('缺少端点、非选中边或坏输入时不抛异常，也不乱生成面', () => {
  const document = triangleDocument()
  // 只选两根边：没有环。
  assert.deepEqual(findAutoSurfaceCandidates(document, [1, 2]).candidates, [])
  // 不存在的选中构件 / 坏文档 / 缺失选择。
  assert.deepEqual(findAutoSurfaceCandidates(document, [99]).candidates, [])
  assert.deepEqual(findAutoSurfaceCandidates(null, [1, 2, 3]).candidates, [])
  assert.deepEqual(findAutoSurfaceCandidates(document, undefined).candidates, [])
  assert.deepEqual(findAutoSurfaceCandidates(document, 7).candidates, [])
  assert.deepEqual(findAutoSurfaceCandidates(document, []).candidates, [])
})

test('自动成面的局部轴方向：w_z<0 反转，竖直面朝 +X，法向 ±Y 保持原绕序', () => {
  const candidate = (points) => ({ shape: 'triangle', jointIds: [], points })
  const candidates = [
    // 水平面：w 向下（-Z）→ 反转。
    candidate([
      [0, 0, 0],
      [0, 1, 0],
      [1, 0, 0],
    ]),
    // 水平面：w 向上（+Z）→ 不反转。
    candidate([
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
    ]),
    // 竖直面：w 沿 -X → 按"尽量朝 +X"反转。
    candidate([
      [0, 0, 0],
      [0, 0, 1],
      [0, 1, 0],
    ]),
    // 竖直面：w 沿 +X → 不反转。
    candidate([
      [0, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]),
    // 竖直面：w 沿 -Y / +Y，w_x 恰好为 0，两个方向与 X 都成 90°，保持原绕序。
    candidate([
      [0, 0, 0],
      [1, 0, 0],
      [0, 0, 1],
    ]),
    candidate([
      [0, 0, 0],
      [0, 0, 1],
      [1, 0, 0],
    ]),
  ]
  assert.deepEqual(autoSurfaceReversalIndices(candidates), [0, 2])
})

test('方向检查忽略无点/退化候选，且不修改候选角点', () => {
  const degenerate = {
    shape: 'triangle',
    jointIds: [],
    points: [
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0],
    ],
  }
  const downward = {
    shape: 'triangle',
    jointIds: [],
    points: [
      [0, 0, 0],
      [0, 1, 0],
      [1, 0, 0],
    ],
  }
  const before = JSON.stringify(downward.points)
  assert.deepEqual(autoSurfaceReversalIndices([degenerate, undefined, { points: null }, downward]), [3])
  assert.equal(JSON.stringify(downward.points), before)
  assert.deepEqual(autoSurfaceReversalIndices(undefined), [])
  assert.deepEqual(autoSurfaceReversalIndices(null), [])
  assert.deepEqual(autoSurfaceReversalIndices([]), [])
})
