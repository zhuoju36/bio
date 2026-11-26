/**
 * 体块没有 `points` 时的锚点回退（P5.1 UI）。
 *
 * P5.1 起体块的几何来源是 `vertices`，`points` 可以省略。浏览器面板不能
 * import 服务端 TS 包，所以 `nodes.js` 保留一份 `memberAnchorPoints` 镜像；
 * 本文件用**契约包的真实实现**交叉比对，钉住"镜像漂移先在这里红"。
 *
 * 另外覆盖三处曾经直接读 `member.points` 的界面入口：
 *  - 派生结点表（模型树"节点"组 / 属性面板的节点归属）；
 *  - 支座锚点（结点上的支座标记）；
 *  - 荷载目标 / 构件表（`endpointPointOf`、`memberLength`）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { memberAnchorPoints as contractAnchorPoints } from '@zhuoju36/bio-struct-analysis'

import { endpointAnchorsAt, endpointPointOf } from '../load-target.js'
import { deriveNodes, memberAnchorPoints, memberPoints } from '../nodes.js'
import { memberLength } from '../tables.js'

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

/** 缺 `points` 的体块：P5.1 的合法写法。 */
const SOLID_NO_POINTS = { id: 1, kind: 'solid', materialId: 1, vertices: HEX_CUBE }

test('锚点镜像：与契约包 memberAnchorPoints 逐输入一致', () => {
  const cases = [
    SOLID_NO_POINTS,
    { id: 2, kind: 'solid', vertices: TET },
    // 显式 points 优先（即使与顶点不一致，契约也以 points 为准）。
    { id: 3, kind: 'solid', vertices: HEX_CUBE, points: [[9, 9, 9], [8, 8, 8]] },
    // 非体块没有 vertices 回退。
    { id: 4, kind: 'frame', points: [[0, 0, 0], [0, 0, 3]] },
    { id: 5, kind: 'frame' },
    // 畸形：vertices 不是数组 / 空 / 含非有限数。
    { id: 6, kind: 'solid', vertices: null },
    { id: 7, kind: 'solid', vertices: [] },
    { id: 8, kind: 'solid', vertices: [[0, 0, 0], [Number.NaN, 0, 1]] },
    { id: 9, kind: 'solid', vertices: [[0, 0, 0], [1, 0]] },
  ]
  for (const member of cases) {
    assert.deepEqual(
      memberAnchorPoints(member),
      contractAnchorPoints(member),
      `锚点必须与契约包一致（${JSON.stringify(member?.id ?? member)}）`,
    )
  }
})

test('缺 points 的体块：锚点 = vertices[0] / vertices[last]，不崩', () => {
  assert.deepEqual(memberAnchorPoints(SOLID_NO_POINTS), [
    [0, 0, 0],
    [0, 1, 1],
  ])
  assert.deepEqual(memberAnchorPoints({ id: 2, kind: 'solid', vertices: TET }), [
    [0, 0, 0],
    [0, 0, 1],
  ])
  // 畸形顶点 / null 输入：返回 undefined（调用方显示"读不到"），不抛异常。
  // 契约包对 null 会抛 TypeError；界面的只读视图不能因为一份坏文档整块崩掉，
  // 所以镜像在这里比契约包更宽（契约包进的是校验器，界面进的是渲染）。
  assert.equal(memberAnchorPoints({ id: 3, kind: 'solid', vertices: [[0, 0, 0], [1, 0]] }), undefined)
  assert.equal(memberAnchorPoints({ id: 4, kind: 'solid' }), undefined)
  assert.equal(memberAnchorPoints(null), undefined)
})

test('派生结点表：缺 points 的体块仍以全部顶点参与结点合并', () => {
  const document = {
    members: [
      SOLID_NO_POINTS,
      // 平移到 +5 使它与立方体不共点（TET 本身与立方体有 4 个重合顶点）。
      {
        id: 2,
        kind: 'solid',
        vertices: TET.map(([x, y, z]) => [x + 5, y, z]),
      },
    ],
  }
  const { nodes } = deriveNodes(document)
  // 立方体 8 点 + 四面体 4 点 = 12 个结点（两体块不共点）。
  assert.equal(nodes.length, 12)
  assert.deepEqual(memberPoints(SOLID_NO_POINTS).length, 8)
  // 结点归属：立方体的 8 个顶点都指向构件 1。
  const owned = nodes.filter((node) => node.memberIds.includes(1))
  assert.equal(owned.length, 8)
})

test('支座锚点：锚在缺 points 的体块端点时落到回退顶点上', () => {
  const document = {
    members: [SOLID_NO_POINTS],
    supports: [
      { id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 8, target: { kind: 'member-end', member: 1, end: 'j' }, preset: 'pinned' },
    ],
  }
  const { nodes } = deriveNodes(document)
  const atOrigin = nodes.find((node) => node.point[0] === 0 && node.point[1] === 0 && node.point[2] === 0)
  const atLast = nodes.find((node) => node.point[0] === 0 && node.point[1] === 1 && node.point[2] === 1)
  assert.deepEqual(atOrigin?.supportIds, [7])
  assert.deepEqual(atLast?.supportIds, [8])
})

test('荷载目标：缺 points 的体块端点可解析（不抛异常，锚点落在真实顶点）', () => {
  assert.deepEqual(endpointPointOf(SOLID_NO_POINTS, 'i'), [0, 0, 0])
  assert.deepEqual(endpointPointOf(SOLID_NO_POINTS, 'j'), [0, 1, 1])
  assert.deepEqual(
    endpointAnchorsAt({ members: [SOLID_NO_POINTS] }, [0, 1, 1]).map(
      (anchor) => `${anchor.member.id}:${anchor.end}`,
    ),
    ['1:j'],
  )
  // 畸形 / 缺 points 的非体块：读不到就返回 undefined，不抛异常。
  assert.equal(endpointPointOf({ id: 9, kind: 'solid' }, 'i'), undefined)
  assert.equal(endpointPointOf({ id: 10, kind: 'frame' }, 'j'), undefined)
})

test('构件表长度列：体块显示 —（对角线不是杆长）', () => {
  assert.equal(memberLength(SOLID_NO_POINTS), undefined)
  assert.equal(memberLength({ id: 2, kind: 'solid', vertices: TET }), undefined)
  // 框架仍按锚点算长度。
  assert.equal(memberLength({ id: 3, kind: 'frame', points: [[0, 0, 0], [0, 0, 3]] }), 3)
})
