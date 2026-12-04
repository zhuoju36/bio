/**
 * 构件端点锚（v7：joints 是一等实体）。
 *
 * v6 的锚点从 `points` / `vertices` 的坐标合并里来；v7 的构件只存
 * `members[].joints` 引用，端点坐标必须经 `document.joints` 解析。这里钉住：
 *
 *  - `i` / `j` 仍按 **v6 锚点口径**（面 `joints[0]` / `joints[2]`）——编辑端点
 *    本阶段仍收 `{member,end}`，口径不一致会让荷载落到另一个角点；
 *  - 体块 / 面 / 框架的端点都从 joint 取，不读已删除的 `points` / `vertices`；
 *  - 结点视图以 `document.joints` 为准，支座按 `support.joint` 归属；
 *  - 畸形输入不抛异常（只读打开坏文档时界面不能崩）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { endpointAnchorsAt, endpointPointOf } from '../load-target.js'
import {
  documentNodesOf,
  endpointPointOf as nodesEndpointPointOf,
  findNode,
  jointIdAtPoint,
  memberEndpointPoints,
  memberEndJointIds,
  readPoint,
} from '../nodes.js'
import { v7Fixture } from './fixtures.js'

const HEX_CUBE = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

const TET = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]

function jointOf(document, point) {
  const id = jointIdAtPoint(document, point)
  return id
}

function node(point, document) {
  const id = jointOf(document, point)
  return id === undefined ? undefined : findNode(documentNodesOf(document).nodes, id)
}

test('构件端点：体块取 joints[0] / joints[last]，面取 corners[0] / corners[2]', () => {
  const document = v7Fixture({
    members: [
      { id: 1, kind: 'solid', vertices: HEX_CUBE },
      { id: 2, kind: 'solid', vertices: TET },
      { id: 3, kind: 'frame', points: [[0, 0, 0], [0, 0, 3]] },
      {
        id: 4,
        kind: 'surface',
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [6, 0, 4],
          [0, 0, 4],
        ],
      },
    ],
  })
  const member = (id) => document.members.find((candidate) => candidate.id === id)
  assert.deepEqual(memberEndpointPoints(document, member(1)), [
    [0, 0, 0],
    [0, 1, 1],
  ])
  assert.deepEqual(memberEndJointIds(member(2)), [member(2).joints[0], member(2).joints[3]])
  assert.deepEqual(endpointPointOf(document, member(1), 'i'), [0, 0, 0])
  assert.deepEqual(endpointPointOf(document, member(1), 'j'), [0, 1, 1])
  // 面：j 端是 corners[2]，不是 corners[3]（与 v6 的 points = [c0, c2] 一致）。
  assert.deepEqual(endpointPointOf(document, member(4), 'i'), [0, 0, 0])
  assert.deepEqual(endpointPointOf(document, member(4), 'j'), [6, 0, 4])
})

test('构件端点：畸形 / 缺 joint 时返回 undefined，不抛异常', () => {
  const document = v7Fixture({ members: [{ id: 1, kind: 'frame' }] })
  const member = document.members[0]
  assert.equal(memberEndJointIds(member), undefined)
  assert.equal(endpointPointOf(document, member, 'i'), undefined)
  assert.equal(nodesEndpointPointOf(document, null, 'i'), undefined)
  assert.deepEqual(memberEndpointPoints(document, { id: 9, kind: 'frame', joints: [] }), undefined)
  // 引用不存在的 joint：坐标读不到，返回 undefined 而不是 [0,0,0]。
  assert.equal(endpointPointOf(document, { id: 9, kind: 'frame', joints: [404, 405] }, 'i'), undefined)
})

test('结点视图：全部顶点参与（体块 8 点 + 四面体 4 点），归属正确', () => {
  const document = v7Fixture({
    members: [
      { id: 1, kind: 'solid', vertices: HEX_CUBE },
      // 平移到 +5 使它与立方体不共点（TET 本身与立方体有 4 个重合顶点）。
      { id: 2, kind: 'solid', vertices: TET.map(([x, y, z]) => [x + 5, y, z]) },
    ],
  })
  const { nodes } = documentNodesOf(document)
  assert.equal(nodes.length, 12)
  const owned = nodes.filter((item) => item.memberIds.includes(1))
  assert.equal(owned.length, 8)
})

test('支座：结点属性，节点视图给出 support / hasSupport（无支座实体 id）', () => {
  const document = v7Fixture({
    members: [
      {
        id: 1,
        kind: 'solid',
        vertices: HEX_CUBE,
        // v7 的支座按 joint 引用；这里在 v6 夹具里用 member-end 表达，转换器落 joint。
      },
    ],
    supports: [
      { id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 8, target: { kind: 'member-end', member: 1, end: 'j' }, preset: 'pinned' },
    ],
  })
  const origin = node([0, 0, 0], document)
  const last = node([0, 1, 1], document)
  assert.equal(origin?.hasSupport, true)
  assert.equal(origin?.support?.preset, 'fixed')
  assert.equal(last?.hasSupport, true)
  assert.equal(last?.support?.preset, 'pinned')
})

test('荷载目标：体块端点可解析（joint → 坐标），不抛异常', () => {
  const document = v7Fixture({ members: [{ id: 1, kind: 'solid', vertices: HEX_CUBE }] })
  const member = document.members[0]
  assert.deepEqual(endpointPointOf(document, member, 'i'), [0, 0, 0])
  assert.deepEqual(endpointPointOf(document, member, 'j'), [0, 1, 1])
  const last = jointOf(document, [0, 1, 1])
  assert.deepEqual(
    endpointAnchorsAt(document, last).map((anchor) => `${anchor.member.id}:${anchor.end}`),
    ['1:j'],
  )
  assert.deepEqual(endpointAnchorsAt(document, 99999), [])
})

test('坐标 → joint：1 µm 容差内复用；读不到坐标返回 undefined', () => {
  const document = v7Fixture({ members: [{ id: 1, kind: 'frame', points: [[0, 0, 0], [0, 0, 4]] }] })
  const id = jointOf(document, [0, 0, 0])
  assert.equal(jointOf(document, [4e-7, 0, 0]), id)
  assert.equal(jointOf(document, [9, 9, 9]), undefined)
  assert.equal(jointOf(document, null), undefined)
  assert.equal(readPoint([Number.NaN, 0, 0]), undefined)
})
