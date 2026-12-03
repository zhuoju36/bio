/**
 * `state-members.js` 的单测（node --test，无 DOM、无 three）。
 *
 * 钉住的是 Phase 7a 的**对外契约**：`/api/state` 的构件行不再带 `from`/`to`，
 * 客户端必须在几何入口用 `nodes` 把坐标补回。补水结果必须与"服务端旧输出"
 * 逐字段一致——否则视口会画出错的端点，而这在真机上只表现为"某几根斜了"。
 *
 * 旧输出（改造前 `buildStateMembers`）的规则写在 `expectedFrom`/`expectedTo`：
 * 结点按 id 查表，缺结点时给空数组。边界用例覆盖缺 nodeId、重复 id、空数组、
 * 非法坐标四种坏数据。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { hydrateStateMembers } from './state-members.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

const NODES = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [3, 0, 0] },
  { id: 3, coords: [3, 0, 2.5] },
  { id: 4, coords: [0.125, -0.5, 1] },
]

/** 与 `/api/state` 同形的构件行（不含 from/to，坐标只随 nodes 走）。 */
const MEMBERS = [
  { id: 1, elementId: 1, type: 'frame3d', section: 'H400', material: 'Q355', nodeIds: [1, 2], b: 0.2, h: 0.4, bDir: [] },
  { id: 2, elementId: 2, type: 'frame3d', section: 'H400', material: 'Q355', nodeIds: [2, 3], b: 0.2, h: 0.4, bDir: [0, 1, 0] },
  { id: 3, elementId: 3, type: 'frame3d', section: 'H400', material: 'Q355', nodeIds: [4, 1], b: 0.2, h: 0.4, bDir: [] },
]

/** 深拷贝：每个用例独立一份，避免用例间互相污染。 */
const clone = (value) => JSON.parse(JSON.stringify(value))

/** 服务端旧输出的 `from`：`nodes[i]?.coords ?? []`（按 id 查表）。 */
function expectedFrom(nodes, nodeIds) {
  if (!Array.isArray(nodeIds)) return []
  const node = nodes.find((candidate) => candidate?.id === nodeIds[0])
  return Array.isArray(node?.coords) ? node.coords : []
}

/** 服务端旧输出的 `to`。 */
function expectedTo(nodes, nodeIds) {
  if (!Array.isArray(nodeIds)) return []
  const node = nodes.find((candidate) => candidate?.id === nodeIds[1])
  return Array.isArray(node?.coords) ? node.coords : []
}

/* ─────────────────────── 主路径：与旧输出一致 ─────────────────────── */

test('补水结果与服务端旧输出逐字段一致', () => {
  const geometry = clone({ nodes: NODES, members: MEMBERS })
  const returned = hydrateStateMembers(geometry)

  assert.equal(returned, geometry, '原地补水，返回同一个几何对象（缓存按对象身份失效）')
  assert.equal(geometry.members.length, MEMBERS.length)
  for (const [index, row] of geometry.members.entries()) {
    const source = MEMBERS[index]
    // 其它字段原样保留——补水只加坐标，不改传输投影。
    assert.equal(row.id, source.id)
    assert.equal(row.elementId, source.elementId)
    assert.equal(row.type, source.type)
    assert.equal(row.section, source.section)
    assert.equal(row.material, source.material)
    assert.deepEqual(row.nodeIds, source.nodeIds)
    assert.equal(row.b, source.b)
    assert.equal(row.h, source.h)
    assert.deepEqual(row.bDir, source.bDir)
    // 坐标与旧服务端输出逐位相同（引用 nodes[].coords 也可以，值必须一致）。
    assert.deepEqual(row.from, expectedFrom(NODES, source.nodeIds), `构件 ${source.id} 的 i 端`)
    assert.deepEqual(row.to, expectedTo(NODES, source.nodeIds), `构件 ${source.id} 的 j 端`)
  }
})

test('共享结点：多根构件引用同一结点时得到同一份坐标', () => {
  const geometry = clone({ nodes: NODES, members: MEMBERS })
  hydrateStateMembers(geometry)
  // 构件 2 的 i 端与构件 1 的 j 端都是结点 2。
  assert.deepEqual(geometry.members[1].from, geometry.members[0].to)
  assert.deepEqual(geometry.members[1].from, [3, 0, 0])
})

test('幂等：同一份几何补两次结果不变', () => {
  const geometry = clone({ nodes: NODES, members: MEMBERS })
  hydrateStateMembers(geometry)
  const once = clone(geometry)
  hydrateStateMembers(geometry)
  assert.deepEqual(geometry, once)
})

/* ────────────────────────── 边界：坏数据 ────────────────────────── */

test('缺结点 / 缺 nodeIds：保持空数组，不猜坐标', () => {
  const geometry = {
    nodes: clone(NODES),
    members: [
      { id: 1, elementId: 1, nodeIds: [1, 99] }, // j 端结点不存在
      { id: 2, elementId: 2, nodeIds: [99, 2] }, // i 端结点不存在
      { id: 3, elementId: 3, nodeIds: [1] }, // 只有一个结点
      { id: 4, elementId: 4 }, // 完全没有 nodeIds
      { id: 5, elementId: 5, nodeIds: '1,2' }, // 坏形状
    ],
  }
  hydrateStateMembers(geometry)
  assert.deepEqual(geometry.members[0].from, [0, 0, 0])
  assert.deepEqual(geometry.members[0].to, [])
  assert.deepEqual(geometry.members[1].from, [])
  assert.deepEqual(geometry.members[1].to, [3, 0, 0])
  assert.deepEqual(geometry.members[2].from, [0, 0, 0])
  assert.deepEqual(geometry.members[2].to, [])
  assert.deepEqual(geometry.members[3].from, [])
  assert.deepEqual(geometry.members[3].to, [])
  assert.deepEqual(geometry.members[4].from, [])
  assert.deepEqual(geometry.members[4].to, [])
})

test('重复结点 id：后者覆盖前者（与服务端 indexNodeById 的 Map.set 顺序一致）', () => {
  const geometry = {
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 1, coords: [9, 9, 9] },
      { id: 2, coords: [1, 0, 0] },
    ],
    members: [{ id: 1, elementId: 1, nodeIds: [1, 2] }],
  }
  hydrateStateMembers(geometry)
  assert.deepEqual(geometry.members[0].from, [9, 9, 9], '重复 id 取后一个（与旧服务端同口径）')
  assert.deepEqual(geometry.members[0].to, [1, 0, 0])
})

test('非法坐标：不是有限三元组时给空数组', () => {
  const geometry = {
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0] }, // 少一个分量
      { id: 3, coords: [1, Number.NaN, 0] }, // NaN
      { id: 4, coords: [1, Infinity, 0] }, // Infinity
      { id: 5, coords: 'x' }, // 不是数组
      { id: 6 }, // 没有 coords
      { id: 'x', coords: [7, 7, 7] }, // 非数字 id 不可命中
    ],
    members: [
      { id: 1, elementId: 1, nodeIds: [1, 2] },
      { id: 2, elementId: 2, nodeIds: [3, 4] },
      { id: 3, elementId: 3, nodeIds: [5, 6] },
      { id: 4, elementId: 4, nodeIds: ['x', 1] },
    ],
  }
  hydrateStateMembers(geometry)
  assert.deepEqual(geometry.members[0].from, [0, 0, 0])
  assert.deepEqual(geometry.members[0].to, [])
  assert.deepEqual(geometry.members[1].from, [])
  assert.deepEqual(geometry.members[1].to, [])
  assert.deepEqual(geometry.members[2].from, [])
  assert.deepEqual(geometry.members[2].to, [])
  assert.deepEqual(geometry.members[3].from, [])
  assert.deepEqual(geometry.members[3].to, [0, 0, 0])
})

test('空 / 畸形几何不抛异常，且原样返回', () => {
  for (const geometry of [null, undefined, 0, 'x', {}, { members: null }, { members: 'x' }, { members: [] }]) {
    assert.equal(hydrateStateMembers(geometry), geometry)
  }
  // `members` 里混入 null / 非对象 / 无 nodeIds 的行也不能抛。
  const geometry = { nodes: clone(NODES), members: [null, 1, 'x', { id: 1, elementId: 1, nodeIds: [1, 2] }] }
  hydrateStateMembers(geometry)
  assert.deepEqual(geometry.members[3].from, [0, 0, 0])
  assert.deepEqual(geometry.members[3].to, [3, 0, 0])
})

test('没有 nodes 时清空旧坐标，不保留上一份响应的值', () => {
  const geometry = { members: [{ id: 1, elementId: 1, nodeIds: [1, 2], from: [9, 9, 9], to: [8, 8, 8] }] }
  hydrateStateMembers(geometry)
  assert.deepEqual(geometry.members[0].from, [])
  assert.deepEqual(geometry.members[0].to, [])
})
