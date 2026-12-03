/**
 * 荷载目标解析的纯函数测试（`load-target.js`）。
 *
 * 钉住三条施加入口共享的**决策点**，而不是内部实现：
 *
 *  - 选中构件：同类型直接预填；不兼容选中落到第一根可施加构件并说明原因；
 *  - 选中节点：按文档规则（member id 最小）规范化到 `(member, end)`；
 *    中间控制点 / 孤立节点 / 连接端点如实说"不能施加"，不伪造目标；
 *  - 选中支座：节点荷载沿用支座的 `(member, end)`；
 *  - 端点锚点集合按 member id 排序（规范化规则唯一来源）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  compatibleMembers,
  endpointAnchorsAt,
  loadTypeLabel,
  memberAcceptsLoad,
  noCompatibleSelectionText,
  resolveLoadTarget,
  resolveNodeAnchor,
  resolveSelectionTargets,
} from '../load-target.js'
import { jointIdAtPoint } from '../nodes.js'
import { sampleDocument, sampleDocumentV6, v7Fixture } from './fixtures.js'

/** 一个 6×4 m 的四角面（节点荷载只认 points[0] / points[last]）。 */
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
  // 节点荷载；温度同时接受面（壳 / 板 / 膜的温度内核已实现）与体块（均匀升温）。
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
  assert.equal(memberAcceptsLoad('surface', 'nodal'), true)
  assert.equal(memberAcceptsLoad('solid', 'nodal'), false)
  assert.equal(memberAcceptsLoad('solid', 'temperature'), true)
  assert.equal(memberAcceptsLoad('solid', 'strain'), false)
  // 强制节点位移只碰 frame 端点的全局自由度：面 / 体块显式拒绝。
  assert.equal(memberAcceptsLoad('frame', 'displacement'), true)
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
    compatibleMembers(documentWithSurface(), 'displacement').map((member) => member.id),
    [1, 2, 3, 4],
    '强制位移与节点荷载共用端点锚定，但只列框架',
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

test('温度目标：只导荷面 / 三角壳不算可施加（避免"点了才报派生错误"）', () => {
  // 只导荷面（behavior: 'none'）不派生单元：温度是单元级约束应变。
  const loadOnly = documentWithMembers([
    { ...SURFACE, id: 9, surface: { behavior: 'none' } },
  ])
  const loadOnlyMember = loadOnly.members.find((member) => member.id === 9)
  assert.equal(memberAcceptsLoad('surface', 'temperature', loadOnlyMember), false)
  assert.deepEqual(compatibleMembers(loadOnly, 'temperature'), [])

  // 三角壳：内核 setShellTemperature 走默认实现、报 NOT_IMPLEMENTED。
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
  assert.equal(memberAcceptsLoad('surface', 'temperature', triangleMember), false)
  assert.deepEqual(compatibleMembers(triangle, 'temperature'), [])

  // 四角壳仍是温度目标（正常入口不能被上面两条过滤器误伤）。
  const square = documentWithMembers([SURFACE])
  assert.deepEqual(compatibleMembers(square, 'temperature').map((member) => member.id), [9])
})

test('选中节点 + 强制位移：与节点荷载同一套规范化，但只落到框架端点', () => {
  const document = documentWithSurface()
  // [0,0,4]：构件 1 的 j 端、构件 3 的 i 端（都是框架）→ member id 最小 = 1，i 优先不适用于
  // 不同构件；这里 1:j 是唯一最小 member 的端点。
  const target = resolveLoadTarget(document, { kind: 'node', id: 2 }, 'displacement')
  assert.equal(target.memberId, 1)
  assert.equal(target.end, 'j')
  assert.match(target.note, /构件 #1/)

  // 只有面构件的节点（面角点）不能施加位移：如实说没有可施加的框架。
  const surfaceOnly = documentWithMembers([SURFACE])
  const rejected = resolveLoadTarget(surfaceOnly, { kind: 'node', id: 1 }, 'displacement')
  assert.equal(rejected.memberId, '')
  assert.ok(rejected.problem.length > 0, '面构件节点必须给出可读原因')

  // 选中面构件：不给错类型目标；预选第一根框架并说明不兼容。
  const memberTarget = resolveLoadTarget(document, { kind: 'member', id: 9 }, 'displacement')
  assert.equal(memberTarget.memberId, 1, '落到第一根可施加的框架')
  assert.match(memberTarget.note, /不能施加强制节点位移/)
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
    end: 'i',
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

test('选中节点：共结点按 member id 最小规范化到 i/j，并在说明里给出节点与数量', () => {
  const document = sampleDocument()
  const anchor = resolveNodeAnchor(document, 2) // [0,0,4]
  assert.equal(anchor.ok, true)
  if (anchor.ok) {
    assert.equal(anchor.memberId, 1)
    assert.equal(anchor.end, 'j')
    assert.equal(anchor.anchors.length, 2)
  }
  const target = resolveLoadTarget(document, { kind: 'node', id: 2 }, 'nodal')
  assert.equal(target.memberId, 1)
  assert.equal(target.end, 'j')
  assert.match(target.note, /节点 #2/)
  assert.match(target.note, /member id 最小/)
  assert.match(target.note, /构件 #1 的 终点 j 端/)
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
  assert.equal(middle.memberId, '')
  assert.match(middle.problem, /中间控制点或非端点角点/)
  assert.match(middle.problem, /构件 #5/)

  const link = resolveLoadTarget(sampleDocument(), { kind: 'link', id: 3 }, 'nodal')
  assert.equal(link.memberId, '')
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

test('选中支座：节点荷载沿用支座的 member + end', () => {
  const document = sampleDocument({
    supports: [
      { id: 8, target: { kind: 'member-end', member: 4, end: 'j' }, preset: 'fixed' },
    ],
  })
  const target = resolveLoadTarget(document, { kind: 'support', id: 8 }, 'nodal')
  assert.equal(target.memberId, 4)
  assert.equal(target.end, 'j')
  assert.equal(target.note, '')
  assert.equal(target.problem, '')
})
