/**
 * 索引吸附与全量吸附的**逐位一致**。
 *
 * `snapToScreen` 的语义是"优先级优先、距离次之、等距取先出现者"。索引路径
 * 先按屏幕距离粗筛，再对候选重新投影、用**同一个**比较循环选最优；这里用
 * 3000 候选 + 一批包含阈值边界的光标位置断言两边 `deepEqual`——返回的
 * `screen` / `distance` 也一致，不只是"选中同一个点"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { collectSnapCandidates, snapDrawPoint } from './draw.js'
import { buildScreenPointIndex } from '@building-in-one/bio-viewport'

/** 可复现的伪随机（LCG）。 */
function makeRandom(seed = 0x1234abcd) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

/** 与视口 `projectToCanvas` 同形：世界点 → 画布 CSS 像素（+ 深度）。 */
function project(point) {
  const x = point[0] * 55 + point[1] * 9 + 320
  const y = point[2] * 47 - point[1] * 5 + 380
  return [x, y, point[1]]
}

const PLANE = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] }

/** 造 3000 个候选：1500 结点 + 孤立节点 + 构件的两端点。 */
function buildCandidates() {
  const random = makeRandom(0x51a7)
  const nodes = []
  for (let index = 0; index < 1200; index += 1) {
    nodes.push({
      id: index + 1,
      coords: [random() * 8, random() * 2, random() * 6],
    })
  }
  const joints = []
  let nextJointId = 1
  for (let index = 0; index < 300; index += 1) {
    joints.push({
      id: nextJointId++,
      coords: [random() * 8, random() * 2, random() * 6],
    })
  }
  const members = []
  for (let index = 0; index < 750; index += 1) {
    const x = random() * 8
    const y = random() * 2
    const z = random() * 6
    const first = nextJointId++
    const second = nextJointId++
    joints.push({ id: first, coords: [x, y, z] })
    joints.push({ id: second, coords: [x + random(), y, z + random()] })
    members.push({ id: index + 1, kind: 'frame', joints: [first, second] })
  }
  const candidates = collectSnapCandidates({ nodes, document: { joints, members } })
  return candidates
}

test('索引吸附与全量吸附：同一组光标位置输出逐位一致', () => {
  const candidates = buildCandidates()
  assert.ok(candidates.length >= 3000, `候选数应 ≥3000（实际 ${candidates.length}）`)
  const index = buildScreenPointIndex(candidates, project)

  const random = makeRandom(0x77aa)
  const cursors = []
  for (let index = 0; index < 200; index += 1) {
    cursors.push([random() * 1200, random() * 900])
  }
  // 阈值边界：把光标放在候选投影点的正右/正上方，分别为 10px、10+1e-6、9.999999。
  for (let cursor = 0; cursor < 30; cursor += 1) {
    const candidate = candidates[cursor * 7]
    const screen = project(candidate.point)
    cursors.push([screen[0] + 10, screen[1]], [screen[0], screen[1] + 10])
    cursors.push([screen[0] + 10 + 1e-6, screen[1]], [screen[0], screen[1] - 9.999999])
  }

  for (const [offset, cursor] of cursors.entries()) {
    const planePoint = [cursor[0] / 120, cursor[1] / 120, 0]
    const legacy = snapDrawPoint({
      cursor,
      candidates,
      project,
      plane: PLANE,
      planePoint,
      gridSpacing: 1,
    })
    const indexed = snapDrawPoint({
      cursor,
      candidates,
      project,
      plane: PLANE,
      planePoint,
      gridSpacing: 1,
      screenIndex: index,
    })
    assert.deepEqual(indexed, legacy, `第 ${offset} 个光标 ${cursor.join(',')}`)
  }
})

test('等距候选：节点优先于构件端点，索引保持原顺序（先出现者赢）', () => {
  // 两个候选投影到完全相同的像素；结点排在端点前面。
  const candidates = [
    { kind: 'endpoint', point: [0, 0, 0], ref: { kind: 'endpoint', memberId: 1, end: 'i' } },
    { kind: 'node', point: [0, 0, 0], ref: { kind: 'node', id: 7 } },
    { kind: 'endpoint', point: [0, 0, 0], ref: { kind: 'endpoint', memberId: 2, end: 'j' } },
  ]
  const index = buildScreenPointIndex(candidates, project)
  const legacy = snapDrawPoint({ cursor: [320, 380], candidates, project, plane: PLANE, planePoint: [0, 0, 0] })
  const indexed = snapDrawPoint({
    cursor: [320, 380],
    candidates,
    project,
    plane: PLANE,
    planePoint: [0, 0, 0],
    screenIndex: index,
  })
  assert.deepEqual(indexed, legacy)
  assert.equal(indexed.kind, 'node')
  // 同优先级端点：原始下标更小的赢。
  const endpointsOnly = candidates.filter((candidate) => candidate.kind === 'endpoint')
  const endpointIndex = buildScreenPointIndex(endpointsOnly, project)
  const endpointHit = snapDrawPoint({
    cursor: [320, 380],
    candidates: endpointsOnly,
    project,
    plane: PLANE,
    planePoint: [0, 0, 0],
    screenIndex: endpointIndex,
  })
  assert.equal(endpointHit.ref.memberId, 1)
})

test('索引查询不到候选时仍落到网格点（与全量路径一致）', () => {
  const candidates = [{ kind: 'node', point: [0, 0, 0], ref: { kind: 'node', id: 1 } }]
  const index = buildScreenPointIndex(candidates, project)
  const cursor = [1000, 800]
  const planePoint = [2.3, 4.7, 0]
  const legacy = snapDrawPoint({ cursor, candidates, project, plane: PLANE, planePoint, gridSpacing: 1 })
  const indexed = snapDrawPoint({
    cursor,
    candidates,
    project,
    plane: PLANE,
    planePoint,
    gridSpacing: 1,
    screenIndex: index,
  })
  assert.deepEqual(indexed, legacy)
  assert.equal(indexed.kind, 'grid')
})
