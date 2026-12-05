import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type {
  CoordinateMemberV8,
  DocumentV8CoordinateSource,
  GroupV7,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import {
  PROPOSED_STOREY_ID,
  STOREY_ELEVATION_TOLERANCE,
  lowestControlPointElevation,
  proposeStoreys,
  storeyBandContains,
  storeyKind,
  storeyMembers,
} from './storey.ts'

/**
 * `storey` 分组种类：归属规则、容差边界与楼层表生成。
 *
 * 这里的每个用例都对应文件头里的一条**决策**（最低控制点归层、半开区间、
 * 零高度层、顶层高度策略、簇首比较），不是行覆盖。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

function blankDocument(overrides: Partial<DocumentV8CoordinateSource> = {}): ProjectDocumentV8 {
  // 夹具仍用坐标写法（可读性最好），进产品前由构造核心 `documentV8FromCoordinates` 落成 v8
  // （不经过打开迁移入口）。
  const document: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '楼层测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: ['multistory'],
    codes: [],
    nextId: 100,
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
  return documentV8FromCoordinates(document).document
}

function member(id: number, kind: CoordinateMemberV8['kind'], points: readonly Point3[]): CoordinateMemberV8 {
  return { id, kind, points }
}

function storey(id: number, elevation: number, height: number): GroupV7 {
  return {
    id,
    kind: 'storey',
    name: `${id}层`,
    order: elevation,
    attributes: { elevation, height },
  }
}

/** 取分组并断言存在：`noUncheckedIndexedAccess` 下 `doc.groups[0]` 可能是 undefined。 */
function groupAt(doc: ProjectDocumentV8, index: number): GroupV7 {
  const group = doc.groups[index]
  assert.ok(group, `缺少第 ${index} 个分组`)
  return group
}

/* ─────────────────────────── 分组种类声明 ─────────────────────────── */

test('storey 种类声明：attributes 用 ValueSpec 描述 elevation / height', () => {
  assert.equal(storeyKind.kind, 'storey')
  assert.equal(storeyKind.label, '楼层')
  assert.deepEqual(storeyKind.attributes, {
    elevation: { type: 'number', required: true, description: '层底标高（米）' },
    height: { type: 'number', required: true, description: '层高（米）' },
  })
  assert.equal(typeof storeyKind.resolve, 'function')
  assert.equal(typeof storeyKind.propose, 'function')
})

/* ─────────────────────────── 归属规则 ─────────────────────────── */

test('柱归柱底所在层（不是柱顶、不是重心）', () => {
  const doc = blankDocument({
    members: [member(1, 'frame', [[0, 0, 0], [0, 0, 4]])],
    groups: [storey(10, 0, 4), storey(11, 4, 4)],
  })

  assert.deepEqual(storeyMembers(doc, groupAt(doc, 0)), [1], '4 m 柱的柱底在 0，属于首层')
  assert.deepEqual(storeyMembers(doc, groupAt(doc, 1)), [], '不属于以柱顶为层底的二层')
})

test('梁归梁面所在层（梁面标高即该层层底）', () => {
  const doc = blankDocument({
    members: [member(2, 'frame', [[0, 0, 4], [6, 0, 4]])],
    groups: [storey(10, 0, 4), storey(11, 4, 4)],
  })

  assert.deepEqual(storeyMembers(doc, groupAt(doc, 0)), [], '标高 4 的梁不属于 0–4 的首层')
  assert.deepEqual(storeyMembers(doc, groupAt(doc, 1)), [2], '梁面 4 是二层层底')
})

test('跨层柱只归柱底那一层，不在两层重复出现', () => {
  const doc = blankDocument({
    members: [member(3, 'frame', [[0, 0, 0], [0, 0, 8]])],
    groups: [storey(10, 0, 4), storey(11, 4, 4)],
  })

  assert.deepEqual(storeyMembers(doc, groupAt(doc, 0)), [3])
  assert.deepEqual(storeyMembers(doc, groupAt(doc, 1)), [], '跨层柱不重复计入上层')
})

test('不在任何层间带内的构件不归任何楼层（不强行塞进顶层/底层）', () => {
  const doc = blankDocument({
    members: [member(4, 'frame', [[0, 0, 6], [6, 0, 6]])],
    groups: [storey(10, 0, 4)],
  })

  assert.deepEqual(storeyMembers(doc, groupAt(doc, 0)), [], '6 m 的梁在 0–4 之外，无层可归')
})

test('最低控制点取全部控制点的最小 z；无有效点返回 undefined', () => {
  const elevationOf = (points: readonly Point3[]): number | undefined => {
    const doc = blankDocument({ members: [member(1, 'frame', points)] })
    const first = doc.members[0]
    assert.ok(first)
    const joints = new Map(doc.joints.map((joint) => [joint.id, joint.coords] as const))
    return lowestControlPointElevation(joints, first)
  }
  assert.equal(elevationOf([[0, 0, 8], [0, 0, 0]]), 0)
  assert.equal(elevationOf([[0, 0, 4]]), 4)
  assert.equal(elevationOf([]), undefined)
  // NaN 坐标不参与：畸形点由文档校验器报，不在归层时抛异常。
  assert.equal(elevationOf([[0, 0, Number.NaN], [0, 0, 3]]), 3)
})

/* ─────────────────────────── 容差边界 ─────────────────────────── */

test('±容差边界：楼面附近（tol 内）归上一层，超出 tol 归下一层', () => {
  const tol = STOREY_ELEVATION_TOLERANCE
  const onFloor = blankDocument({
    // 3.999 = 楼面 4 往下 1 mm：按半开区间 [0, 4 - tol) 应归二层。
    members: [member(20, 'frame', [[0, 0, 4 - tol], [6, 0, 4 - tol]])],
    groups: [storey(10, 0, 4), storey(11, 4, 4)],
  })
  assert.deepEqual(storeyMembers(onFloor, groupAt(onFloor, 0)), [])
  assert.deepEqual(storeyMembers(onFloor, groupAt(onFloor, 1)), [20])

  const belowFloor = blankDocument({
    // 3.998 = 楼面 4 往下 2 mm：已经落在首层层间带内。
    members: [member(21, 'frame', [[0, 0, 4 - 2 * tol], [6, 0, 4 - 2 * tol]])],
    groups: [storey(10, 0, 4), storey(11, 4, 4)],
  })
  assert.deepEqual(storeyMembers(belowFloor, groupAt(belowFloor, 0)), [21])
  assert.deepEqual(storeyMembers(belowFloor, groupAt(belowFloor, 1)), [])
})

test('层底以下 tol 内仍算本层（半开区间的下界是 elevation - tol）', () => {
  const tol = STOREY_ELEVATION_TOLERANCE
  const doc = blankDocument({
    members: [
      member(30, 'frame', [[0, 0, -tol], [6, 0, -tol]]),
      member(31, 'frame', [[0, 0, -2 * tol], [6, 0, -2 * tol]]),
    ],
    groups: [storey(10, 0, 4)],
  })

  assert.deepEqual(storeyMembers(doc, groupAt(doc, 0)), [30], '恰好 -tol 在带内，-2tol 在外')
})

test('零高度层按 ±tol 的标高带吸附（否则单层模型整层构件无处归属）', () => {
  const tol = STOREY_ELEVATION_TOLERANCE
  const doc = blankDocument({
    members: [
      member(40, 'surface', [[0, 0, tol / 2], [6, 0, tol / 2]]),
      member(41, 'surface', [[0, 0, 2 * tol], [6, 0, 2 * tol]]),
    ],
    groups: [storey(10, 0, 0)],
  })

  assert.deepEqual(storeyMembers(doc, groupAt(doc, 0)), [40])
})

test('storeyBandContains 对非法标高/层高返回 false，不抛异常', () => {
  assert.equal(storeyBandContains(0, 4, 2), true)
  assert.equal(storeyBandContains(0, 4, 4.0005), false)
  assert.equal(storeyBandContains(0, -1, 0), false)
  assert.equal(storeyBandContains(Number.NaN, 4, 0), false)
  assert.equal(storeyBandContains(0, 4, Number.POSITIVE_INFINITY), false)
})

/* ─────────────────────────── 畸形属性 ─────────────────────────── */

test('attributes 缺失 / 非数值 / 负数层高：resolve 返回空且不抛', () => {
  const doc = blankDocument({
    members: [member(1, 'frame', [[0, 0, 0], [0, 0, 4]])],
  })

  const cases: GroupV7[] = [
    { ...storey(10, 0, 4), attributes: {} },
    { ...storey(10, 0, 4), attributes: { elevation: '0', height: 4 } },
    { ...storey(10, 0, 4), attributes: { elevation: Number.NaN, height: 4 } },
    { ...storey(10, 0, 4), attributes: { elevation: 0, height: -1 } },
  ]
  for (const group of cases) {
    assert.deepEqual(storeyMembers(doc, group), [], `属性非法时应返回空：${JSON.stringify(group.attributes)}`)
  }
})

test('空文档 / 空构件表：resolve 与 propose 都返回空，不抛', () => {
  const doc = blankDocument()

  assert.deepEqual(storeyMembers(doc, storey(10, 0, 4)), [])
  assert.deepEqual(proposeStoreys(doc), [])
})

/* ─────────────────────────── propose：楼层表 ─────────────────────────── */

test('propose 两层：层底标高升序，顶层高度取上一层层高', () => {
  const doc = blankDocument({
    members: [
      member(1, 'frame', [[0, 0, 0], [0, 0, 4]]),
      member(2, 'frame', [[0, 0, 4], [6, 0, 4]]),
    ],
  })

  assert.deepEqual(proposeStoreys(doc), [
    {
      id: PROPOSED_STOREY_ID,
      kind: 'storey',
      name: '1层',
      order: 0,
      attributes: { elevation: 0, height: 4 },
    },
    {
      id: PROPOSED_STOREY_ID,
      kind: 'storey',
      name: '2层',
      order: 4,
      attributes: { elevation: 4, height: 4 },
    },
  ])
})

test('propose 三层：中间层层高由下一簇减本簇，顶层沿用上一层层高', () => {
  const doc = blankDocument({
    members: [
      member(1, 'frame', [[0, 0, 0], [0, 0, 4.2]]),
      member(2, 'frame', [[0, 0, 4.2], [0, 0, 7]]),
    ],
  })

  const storeys = proposeStoreys(doc)
  assert.deepEqual(
    storeys.map((group) => group.attributes['elevation']),
    [0, 4.2, 7],
  )
  assert.deepEqual(
    storeys.map((group) => group.attributes['height']),
    [4.2, 2.8, 2.8],
    '顶层没有下一簇可参照，取上一层（2.8）而不是 0',
  )
})

test('propose 单层：没有上一层可参照，顶层高度为 0（零高度层）', () => {
  const doc = blankDocument({
    members: [member(1, 'frame', [[0, 0, 0], [6, 0, 0]])],
  })

  assert.deepEqual(
    proposeStoreys(doc).map((group) => group.attributes['height']),
    [0],
  )
})

test('propose 乱序端点：楼层表按标高升序，不按构件顺序', () => {
  const doc = blankDocument({
    members: [
      member(1, 'frame', [[0, 0, 8], [0, 0, 12]]),
      member(2, 'frame', [[0, 0, 0], [0, 0, 4]]),
      member(3, 'frame', [[0, 0, 4], [0, 0, 8]]),
    ],
  })

  assert.deepEqual(
    proposeStoreys(doc).map((group) => group.attributes['elevation']),
    [0, 4, 8, 12],
  )
  assert.deepEqual(
    proposeStoreys(doc).map((group) => group.order),
    [0, 4, 8, 12],
    'order 取标高，模型树排序不依赖数组顺序',
  )
})

test('propose 聚类容差：容差内合并、容差外新建，且与簇首比较不链式合并', () => {
  const tol = STOREY_ELEVATION_TOLERANCE
  const inside = blankDocument({
    members: [
      member(1, 'frame', [[0, 0, 0], [0, 0, 4]]),
      member(2, 'frame', [[0, 0, 4], [6, 0, 4]]),
      member(3, 'frame', [[0, 0, 4 + tol / 2], [6, 0, 4 + tol / 2]]),
    ],
  })
  assert.deepEqual(
    proposeStoreys(inside).map((group) => group.attributes['elevation']),
    [0, 4],
    '4 与 4.0005 在 1 mm 容差内，是同一楼面',
  )

  const outside = blankDocument({
    members: [
      member(1, 'frame', [[0, 0, 0], [0, 0, 4]]),
      member(2, 'frame', [[0, 0, 4 + 2 * tol], [6, 0, 4 + 2 * tol]]),
    ],
  })
  assert.deepEqual(
    proposeStoreys(outside).map((group) => group.attributes['elevation']),
    [0, 4, 4 + 2 * tol],
    '超出容差就是两个楼面',
  )

  // 链式比较会得到 [0]（0.0006 并进 0，1.2 mm 再并进 0.0006）；
  // 与簇首比较才得到 [0, 0.0012]。
  const chain = blankDocument({
    members: [
      member(1, 'frame', [[0, 0, 0], [6, 0, 0]]),
      member(2, 'frame', [[0, 0, 0.0006], [6, 0, 0.0006]]),
      member(3, 'frame', [[0, 0, 0.0012], [6, 0, 0.0012]]),
    ],
  })
  assert.deepEqual(
    proposeStoreys(chain).map((group) => group.attributes['elevation']),
    [0, 0.0012],
  )
})

test('propose 基础不参与楼层表（基础标高不是楼面）', () => {
  const doc = blankDocument({
    members: [
      member(1, 'solid', [[0, 0, -1.5], [3, 0, -1.5]]),
      member(2, 'frame', [[0, 0, 0], [0, 0, 4]]),
    ],
  })

  assert.deepEqual(
    proposeStoreys(doc).map((group) => group.attributes['elevation']),
    [0, 4],
  )
})

test('propose 返回的 id 是占位值：调用方必须重新分配', () => {
  const doc = blankDocument({
    members: [member(1, 'frame', [[0, 0, 0], [0, 0, 4]])],
  })

  const storeys = proposeStoreys(doc)
  assert.ok(storeys.length > 0)
  for (const group of storeys) {
    assert.equal(group.id, PROPOSED_STOREY_ID)
    assert.equal(group.id, 0, '合法实体 id 从 1 开始，0 一眼可辨是占位')
  }
})

test('propose 生成的楼层表能被 resolve 反过来解析成员（闭环）', () => {
  const doc = blankDocument({
    members: [
      member(1, 'frame', [[0, 0, 0], [0, 0, 4]]),
      member(2, 'frame', [[0, 0, 4], [6, 0, 4]]),
    ],
  })

  const [first, second] = proposeStoreys(doc).map((group, index) => ({ ...group, id: index + 1 }))
  assert.ok(first)
  assert.ok(second)
  assert.deepEqual(storeyMembers(doc, first), [1], '首层：柱底 0')
  assert.deepEqual(storeyMembers(doc, second), [2], '二层：梁面 4')
})
