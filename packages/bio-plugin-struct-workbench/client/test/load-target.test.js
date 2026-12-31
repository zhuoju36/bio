/**
 * 荷载目标解析的纯函数测试（`load-target.js`）。
 *
 * 钉住几条施加入口共享的**决策点**，而不是内部实现：
 *
 *  - 选中构件：同类型直接预填；不兼容选中落到第一根可施加构件并说明原因；
 *  - 选中节点：节点荷载 / 强制位移的目标就是 **joint id**（ADR-0057），
 *    没有"构件 + 端部"的位置概念；中间控制点 / 孤立节点 / 连接端点如实说
 *    "不能施加"，不伪造目标；
 *  - 节点荷载 / 强制位移对构件选择**显式拒绝**（没有位置概念）；
 *  - 端点锚点集合按 member id 排序（规范化规则唯一来源，仅用于显示定位）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  compatibleMembers,
  countCompatibleSelection,
  endpointAnchorsAt,
  loadTypeLabel,
  memberAcceptsLoad,
  memberAcceptsScopedLoad,
  noCompatibleSelectionText,
  resolveLoadTarget,
  resolveNodeTarget,
  resolveSelectionTargets,
} from '../load-target.js'
import { documentNodesOf, jointIdAtPoint } from '../nodes.js'
import { sampleDocument, sampleDocumentV6, v7Fixture } from './fixtures.js'

/** 一个 6×4 m 的四角面（节点荷载只认角点上的构件端点）。 */
const SURFACE = {
  id: 9,
  kind: 'surface',
  name: 'S1',
  sectionId: 10,
  materialId: 20,
  points: [
    [0, 0, 0],
    [6, 0, 4],
  ],
  corners: [
    [0, 0, 0],
    [6, 0, 0],
    [6, 0, 4],
    [0, 0, 4],
  ],
}

/**
 * 用给定的 v6 形状构件替换文档成员（其余定义 / 工况保留）。
 *
 * 不能把 `sampleDocument()`（已是 v7）的 members 再塞回 `sampleDocument({...})`：
 * 那个 v7 成员的 `joints` 属于另一份文档，外层文档不会重新分配 joint。
 */
function documentWithMembers(members) {
  const v6 = sampleDocumentV6()
  return v7Fixture({ ...v6, members })
}

function documentWithSurface() {
  const v6 = sampleDocumentV6()
  return v7Fixture({ ...v6, members: [...v6.members, SURFACE] })
}

test('类型显示名统一为节点 / 框架 / 温度 / 应变 / 面荷载', () => {
  assert.equal(loadTypeLabel('nodal'), '节点荷载')
  assert.equal(loadTypeLabel('line'), '框架荷载')
  assert.equal(loadTypeLabel('temperature'), '温度荷载')
  assert.equal(loadTypeLabel('strain'), '应变荷载')
  assert.equal(loadTypeLabel('surface'), '面荷载')
  assert.equal(loadTypeLabel('displacement'), '强制节点位移')
  // 构件兼容性仍按文档层的 kind 判定：面只吃面荷载；框架吃框架 / 温度 / 应变 /
  // 温度同时接受面（壳 / 板 / 膜的温度内核已实现）与体块（均匀升温）。
  assert.equal(memberAcceptsLoad('frame', 'line'), true)
  assert.equal(memberAcceptsLoad('frame', 'temperature'), true)
  assert.equal(memberAcceptsLoad('frame', 'strain'), true)
  assert.equal(memberAcceptsLoad('surface', 'line'), false)
  assert.equal(memberAcceptsLoad('surface', 'temperature'), true)
  // 应变：框架收标量 eps0，壳 / 膜面收面内三分量（内核 setElementInitialStrain2D）。
  assert.equal(memberAcceptsLoad('surface', 'strain'), true)
  assert.equal(
    memberAcceptsLoad('surface', 'strain', { kind: 'surface', surface: { behavior: 'plate' } }),
    false,
    '纯弯板没有膜自由度',
  )
  assert.equal(
    memberAcceptsLoad('surface', 'strain', { kind: 'surface', surface: { behavior: 'none' } }),
    false,
    '只导荷面不派生单元',
  )
  // 节点荷载 / 强制位移只锚 joint：不是构件目标（ADR-0057）。
  assert.equal(memberAcceptsLoad('frame', 'nodal'), false)
  assert.equal(memberAcceptsLoad('surface', 'nodal'), false)
  assert.equal(memberAcceptsLoad('solid', 'nodal'), false)
  assert.equal(memberAcceptsLoad('solid', 'temperature'), true)
  assert.equal(memberAcceptsLoad('solid', 'strain'), false)
  assert.equal(memberAcceptsLoad('frame', 'displacement'), false)
  assert.equal(memberAcceptsLoad('surface', 'displacement'), false)
  assert.equal(memberAcceptsLoad('solid', 'displacement'), false)
  assert.deepEqual(
    compatibleMembers(documentWithSurface(), 'surface').map((member) => member.id),
    [9],
  )
  assert.deepEqual(
    compatibleMembers(documentWithSurface(), 'temperature').map((member) => member.id),
    [1, 2, 3, 4, 9],
    '温度目标 = 框架 + 面',
  )
  assert.deepEqual(
    compatibleMembers(documentWithSurface(), 'strain').map((member) => member.id),
    [1, 2, 3, 4, 9],
    '应变目标 = 框架 + 壳 / 膜面',
  )
  assert.deepEqual(
    compatibleMembers(documentWithSurface(), 'displacement'),
    [],
    '节点荷载 / 强制位移没有构件目标',
  )
})

test('选择快照：温度与应变都接受面构件（应变走面内三分量）', () => {
  const document = documentWithSurface()
  // 面 9 + 框架 3 混选：温度目标应同时含面与框架（服务端按 member / surface 合并）。
  const temperature = resolveSelectionTargets(document, { members: [9, 3], nodes: [] }, 'temperature')
  assert.deepEqual(temperature.targets.surfaceIds, [9])
  assert.deepEqual(temperature.targets.memberIds, [3])
  assert.equal(temperature.compatible, 2)

  // 应变：面 9 与框架 3 都兼容（面走面内三分量、框架走标量）。
  const strain = resolveSelectionTargets(document, { members: [9, 3], nodes: [] }, 'strain')
  assert.deepEqual(strain.targets.surfaceIds, [9])
  assert.deepEqual(strain.targets.memberIds, [3])
  assert.equal(strain.compatible, 2)
  assert.equal(strain.skipped, 0)

  // 只选面也有应变目标：不再是"点了才报内核未实现"。
  const surfaceOnly = resolveSelectionTargets(document, { members: [9], nodes: [] }, 'strain')
  assert.equal(surfaceOnly.compatible, 1)
  assert.equal(surfaceOnly.reason, '')
  assert.match(noCompatibleSelectionText('strain'), /壳/)
})

test('温度目标：只导荷面不可施加，三角壳可施加（线性 shell3 温度已接通）', () => {
  // 只导荷面（behavior: 'none'）不派生单元：温度是单元级约束应变。
  const loadOnly = documentWithMembers([
    { ...SURFACE, id: 9, surface: { behavior: 'none' } },
  ])
  const loadOnlyMember = loadOnly.members.find((member) => member.id === 9)
  assert.equal(memberAcceptsLoad('surface', 'temperature', loadOnlyMember), false)
  assert.deepEqual(compatibleMembers(loadOnly, 'temperature'), [])

  // 三角壳的线性温度已接通：UI 不再按角点数提前拦截；纯板 / 纯膜的分量限制
  // 仍由派生层按单元类型判断。
  const triangle = documentWithMembers([
    {
      ...SURFACE,
      id: 9,
      corners: [
        [0, 0, 0],
        [6, 0, 0],
        [6, 0, 4],
      ],
    },
  ])
  const triangleMember = triangle.members.find((member) => member.id === 9)
  assert.equal(memberAcceptsLoad('surface', 'temperature', triangleMember), true)
  assert.deepEqual(compatibleMembers(triangle, 'temperature').map((member) => member.id), [9])

  // 四角壳仍是温度目标（正常入口不能被上面两条过滤器误伤）。
  const square = documentWithMembers([SURFACE])
  assert.deepEqual(compatibleMembers(square, 'temperature').map((member) => member.id), [9])
})

test('目标范围：框架 / 面 / 体块入口只收对应构件，面导荷入口接受只导荷面', () => {
  const document = {
    members: [
      { id: 1, kind: 'frame', name: 'F1' },
      { id: 2, kind: 'surface', name: 'S1' },
      { id: 3, kind: 'surface', name: 'S2', surface: { behavior: 'none' } },
      { id: 4, kind: 'solid', name: 'T1' },
      { id: 5, kind: 'surface', name: 'S3', surface: { behavior: 'plate' } },
    ],
    joints: [],
  }
  const selectionSet = { members: [1, 2, 3, 4, 5], nodes: [] }

  const frameTemperature = resolveSelectionTargets(document, selectionSet, 'temperature', {
    targetScope: 'frame',
  })
  assert.deepEqual(frameTemperature.targets.memberIds, [1])
  assert.deepEqual(frameTemperature.targets.surfaceIds, [])
  assert.equal(frameTemperature.compatible, 1)
  assert.equal(frameTemperature.skipped, 4)

  const surfaceTemperature = resolveSelectionTargets(document, selectionSet, 'temperature', {
    targetScope: 'surface',
  })
  assert.deepEqual(surfaceTemperature.targets.surfaceIds, [2, 5])
  assert.deepEqual(surfaceTemperature.targets.memberIds, [])
  assert.equal(surfaceTemperature.compatible, 2)
  assert.equal(surfaceTemperature.skipped, 3)

  const solidTemperature = resolveSelectionTargets(document, selectionSet, 'temperature', {
    targetScope: 'solid',
  })
  assert.deepEqual(solidTemperature.targets.memberIds, [4])
  assert.deepEqual(solidTemperature.targets.surfaceIds, [])
  assert.equal(solidTemperature.compatible, 1)

  const frameStrain = resolveSelectionTargets(document, selectionSet, 'strain', {
    targetScope: 'frame',
  })
  assert.deepEqual(frameStrain.targets.memberIds, [1])
  assert.equal(frameStrain.compatible, 1)

  const surfaceStrain = resolveSelectionTargets(document, selectionSet, 'strain', {
    targetScope: 'surface',
  })
  assert.deepEqual(surfaceStrain.targets.surfaceIds, [2])
  assert.equal(surfaceStrain.compatible, 1, '纯弯板与只导荷面不接受面应变')

  const shellSurface = resolveSelectionTargets(document, selectionSet, 'surface', {
    targetScope: 'surface',
    surfaceTransferMode: 'shell',
  })
  assert.deepEqual(shellSurface.targets.surfaceIds, [2, 5])
  assert.equal(shellSurface.compatible, 2, '只导荷面没有壳单元，面荷载排除它')

  const transferSurface = resolveSelectionTargets(document, selectionSet, 'surface', {
    targetScope: 'surface',
    surfaceTransferMode: 'frames-or-joints',
  })
  assert.deepEqual(transferSurface.targets.surfaceIds, [2, 3, 5])
  assert.equal(transferSurface.compatible, 3, '面导荷载接受只导荷面')

  // 旧调用不带 options 时行为不变：温度仍同时接受框架与面（不含只导荷面）。
  const legacyTemperature = resolveSelectionTargets(document, selectionSet, 'temperature')
  assert.deepEqual(legacyTemperature.targets.memberIds, [1, 4])
  assert.deepEqual(legacyTemperature.targets.surfaceIds, [2, 5])
  assert.equal(legacyTemperature.compatible, 4)

  // 直接判定也遵循同样的目标范围。
  assert.equal(
    memberAcceptsScopedLoad(document.members[1], 'temperature', { targetScope: 'frame' }),
    false,
  )
  assert.equal(
    memberAcceptsScopedLoad(document.members[1], 'surface', {
      targetScope: 'surface',
      surfaceTransferMode: 'shell',
    }),
    true,
  )
  assert.equal(
    memberAcceptsScopedLoad(document.members[2], 'surface', {
      targetScope: 'surface',
      surfaceTransferMode: 'shell',
    }),
    false,
    '只导荷面没有壳单元',
  )
  assert.equal(
    memberAcceptsScopedLoad(document.members[2], 'surface', {
      targetScope: 'surface',
      surfaceTransferMode: 'frames-or-joints',
    }),
    true,
  )
})

test('目标范围的无兼容文案：按入口给可操作提示', () => {
  assert.match(noCompatibleSelectionText('surface', { surfaceTransferMode: 'shell' }), /只导荷面/)
  assert.match(
    noCompatibleSelectionText('surface', { surfaceTransferMode: 'frames-or-joints' }),
    /面构件/,
  )
  assert.match(noCompatibleSelectionText('temperature', { targetScope: 'frame' }), /框架温度/)
  assert.match(noCompatibleSelectionText('temperature', { targetScope: 'surface' }), /面温度/)
  assert.match(noCompatibleSelectionText('temperature', { targetScope: 'solid' }), /体块温度/)
  assert.match(noCompatibleSelectionText('strain', { targetScope: 'frame' }), /框架应变/)
  assert.match(noCompatibleSelectionText('strain', { targetScope: 'surface' }), /面应变/)
  // 不带 options 的旧文案保持原样，避免破坏既有调用方。
  assert.match(noCompatibleSelectionText('temperature'), /框架 \/ 面构件/)
})

test('选中节点 + 强制位移：目标是 joint id；面角点 / 构件选择如实拒绝', () => {
  const document = documentWithSurface()
  // [0,0,4]：构件 1 的 j 端、构件 3 的 i 端 → 同一个 joint #2。
  const target = resolveLoadTarget(document, { kind: 'node', id: 2 }, 'displacement')
  assert.equal(target.jointId, 2)
  assert.equal(target.memberId, '')
  assert.equal(target.note, '', '节点荷载没有位置锚点，不需要"规范化"说明')

  // 只有面构件的节点（面角点）不能施加强制位移：frame 端点的自由度语义不同。
  const surfaceOnly = documentWithMembers([SURFACE])
  const rejected = resolveLoadTarget(surfaceOnly, { kind: 'node', id: 1 }, 'displacement')
  assert.equal(rejected.jointId, '')
  assert.ok(rejected.problem.length > 0, '面构件节点必须给出可读原因')

  // 选中面构件：节点荷载没有位置概念，显式拒绝（不换锚到面角点）。
  const memberTarget = resolveLoadTarget(document, { kind: 'member', id: 9 }, 'displacement')
  assert.equal(memberTarget.jointId, '')
  assert.match(memberTarget.problem, /没有位置概念/)
})

test('端点锚点：同一坐标上的全部 (member, end) 按 member id 升序', () => {
  const document = sampleDocument()
  // v7：按 joint 身份查；[0,0,4] 是构件 1 的 j 端、构件 3 的 i 端。
  const sharedJoint = jointIdAtPoint(document, [0, 0, 4])
  assert.deepEqual(
    endpointAnchorsAt(document, sharedJoint).map((anchor) => `${anchor.member.id}:${anchor.end}`),
    ['1:j', '3:i'],
  )
  assert.deepEqual(endpointAnchorsAt(document, undefined), [])
  assert.deepEqual(endpointAnchorsAt(document, Number.NaN), [])
})

test('选中构件：同类型直接预填；不兼容选中落到第一根可施加构件并给提示', () => {
  const document = documentWithSurface()
  assert.deepEqual(resolveLoadTarget(document, { kind: 'member', id: 2 }, 'line'), {
    memberId: 2,
    jointId: '',
    note: '',
    problem: '',
  })

  const frameToSurface = resolveLoadTarget(document, { kind: 'member', id: 1 }, 'surface')
  assert.equal(frameToSurface.memberId, 9, '面荷载落到唯一的面上')
  assert.match(frameToSurface.note, /不能施加面荷载/)
  assert.equal(frameToSurface.problem, '')

  const missing = resolveLoadTarget(document, { kind: 'member', id: 999 }, 'line')
  assert.equal(missing.memberId, 1, '坏选中不编造目标，退回第一根可用构件')
  assert.match(missing.problem, /已不在当前文档/)
})

test('选中节点：节点荷载的目标就是 joint id（没有 member / end）', () => {
  const document = sampleDocument()
  const resolved = resolveNodeTarget(document, 2)
  assert.equal(resolved.ok, true)
  if (resolved.ok) assert.equal(resolved.nodeId, 2)

  const target = resolveLoadTarget(document, { kind: 'node', id: 2 }, 'nodal')
  assert.equal(target.jointId, 2)
  assert.equal(target.memberId, '')
  assert.equal(target.note, '')
  assert.equal(target.problem, '')
})

test('选中节点：中间控制点 / 孤立节点 / 连接端点如实说不支持，且不伪造目标', () => {
  const polyline = documentWithMembers([
    {
      id: 5,
      kind: 'frame',
      name: '折线',
      sectionId: 10,
      materialId: 20,
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [2, 0, 0],
      ],
    },
  ])
  // 只有这一根构件时：[0,0,0] = 1、[1,0,0] = 2（中间控制点）、[2,0,0] = 3。
  const middle = resolveLoadTarget(polyline, { kind: 'node', id: 2 }, 'nodal')
  assert.equal(middle.jointId, '')
  assert.match(middle.problem, /中间控制点或非端点角点/)
  assert.match(middle.problem, /构件 #5/)

  const link = resolveLoadTarget(sampleDocument(), { kind: 'link', id: 3 }, 'nodal')
  assert.equal(link.jointId, '')
  assert.match(link.problem, /连接（Link） #3/)
})

test('选中节点：框架荷载取该结点所属的可施加框架（member id 最小）', () => {
  const document = sampleDocument()
  const target = resolveLoadTarget(document, { kind: 'node', id: 2 }, 'line')
  assert.equal(target.memberId, 1)
  assert.match(target.note, /节点 #2 属于构件 #1/)
})

test('选中只有面的节点 + 框架荷载：不给错类型目标，说明该节点没有可施加的框架', () => {
  const surfaceOnly = documentWithMembers([SURFACE])
  const target = resolveLoadTarget(surfaceOnly, { kind: 'node', id: 1 }, 'line')
  assert.equal(target.memberId, '')
  assert.match(target.problem, /只属于不能施加框架荷载的构件/)
  assert.match(target.problem, /（#9）/)
})

test('混选构件 + 节点：节点荷载只取 jointIds，构件目标显式拒绝并计入跳过', () => {
  const document = sampleDocument()
  const resolved = resolveSelectionTargets(document, { members: [1], nodes: [2] }, 'nodal')
  assert.deepEqual(resolved.targets, { memberIds: [], surfaceIds: [], jointIds: [2] })
  assert.equal(resolved.compatible, 1)
  assert.equal(resolved.skipped, 1)
  assert.match(resolved.skippedReasons.join(' '), /没有位置概念/)
})

test('节点荷载的目标只能是结点：孤立节点计入跳过并给出可读原因', () => {
  const document = sampleDocumentV6({
    ...sampleDocumentV6(),
    isolatedNodes: [[9, 9, 9]],
  })
  const v7 = v7Fixture(document)
  const isolated = v7.joints.find((joint) => joint.coords[0] === 9)
  assert.ok(isolated)
  const resolved = resolveSelectionTargets(v7, { members: [], nodes: [isolated.id] }, 'nodal')
  assert.equal(resolved.compatible, 0)
  assert.equal(resolved.isolated, 1)
  assert.match(resolved.skippedReasons.join(' '), /孤立节点/)
})

test('countCompatibleSelection：与 resolveSelectionTargets 的 compatible 完全同值', () => {
  const document = documentWithSurface()
  const allMemberIds = document.members.map((member) => member.id)
  const allNodeIds = documentNodesOf(document).nodes.map((node) => node.id)
  // 大选集形态：重复 id、缺失 id、非法值、重复结点都要与完整解析同口径。
  const selectionSet = {
    members: [...allMemberIds, 999, 0, -1, 'x', Number.NaN, ...allMemberIds],
    nodes: [...allNodeIds, allNodeIds[0], 9999, 0, -1, 'x', ...allNodeIds],
  }
  for (const type of [
    'nodal',
    'displacement',
    'line',
    'temperature',
    'strain',
    'span-point',
    'surface',
    'face-pressure',
  ]) {
    const resolved = resolveSelectionTargets(document, selectionSet, type)
    assert.equal(
      countCompatibleSelection(document, selectionSet, type),
      resolved.compatible,
      `${type} 的兼容目标数必须与完整解析一致`,
    )
  }
  const scopedCases = [
    ['temperature', { targetScope: 'frame' }],
    ['temperature', { targetScope: 'surface' }],
    ['temperature', { targetScope: 'solid' }],
    ['strain', { targetScope: 'frame' }],
    ['strain', { targetScope: 'surface' }],
    ['surface', { targetScope: 'surface', surfaceTransferMode: 'shell' }],
    ['surface', { targetScope: 'surface', surfaceTransferMode: 'frames-or-joints' }],
  ]
  for (const [type, options] of scopedCases) {
    const resolved = resolveSelectionTargets(document, selectionSet, type, options)
    assert.equal(
      countCompatibleSelection(document, selectionSet, type, options),
      resolved.compatible,
      `${type} ${JSON.stringify(options)} 的兼容目标数必须与完整解析一致`,
    )
  }
  // 畸形输入不抛：与完整解析返回 0 一致。
  assert.equal(countCompatibleSelection(null, null, 'nodal'), 0)
  assert.equal(
    countCompatibleSelection(
      { members: [null, 1], joints: [] },
      { members: [null, 1], nodes: [null] },
      'line',
    ),
    0,
  )
})
