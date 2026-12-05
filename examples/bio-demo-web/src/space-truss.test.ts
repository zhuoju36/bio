/**
 * `space-truss`：约一万构件的大跨度网架（前端性能夹具）的**数据契约**测试。
 *
 * 这个工作区不是工程算例，唯一的用途是给前端 3D 视口 / 左树 / 结果视图
 * 一份"约 9800 根构件"的真实文档。所以这里钉的不是力学正确性，而是：
 *
 *  - 规模必须精确（9800 构件 / 2521 结点）：性能验收的数字以它为前提，
 *    几何循环写错一格就会静默变成另一个算例；
 *  - 每个构件都真的派生出单元（`members → elements` 一一对应），
 *    否则"9800 根"只是文档里的数字、画布上并没有那么多；
 *  - 文档能过现有校验（0 error），且 JSON 大小可以接受；
 *  - 生成是确定性的：连续两次装配的构件 id / 坐标 / 截面逐位相同。
 *    性能验收要复现同一份输入，随机 id 或随机选锚点会让两次测量不可比。
 *
 * 不在这里求解：9800 根 frame3d 的真机耗时属于前端验收（`p65-*`），
 * 求解器产物也不入仓库。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { validateDocumentForOpen } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import { buildWorkspace, listWorkspaces } from './model.ts'

/** 几何规模：与 `model.ts` 的 `TRUSS_*` 常量独立写一遍，改几何必须同时改测试。 */
const MEMBER_COUNT = 9800
const LOWER_MEMBER_COUNT = 2520
const UPPER_MEMBER_COUNT = 2380
const WEB_MEMBER_COUNT = 4900
const NODE_COUNT = 2521
const UPPER_NODE_COUNT = 1225
const SUPPORT_COUNT = 4

/** 校验口径与工作台打开时一致：空特化注册表（本算例没有特化分组）。 */
function validate(document: ProjectDocumentV8) {
  const issues = validateDocumentForOpen(document)
  return { ok: !issues.some((issue) => issue.severity === 'error'), issues }
}

/* ───────────────────────────── 工作区列表 ───────────────────────────── */

test('工作区列表包含 space-truss，description 说清规模与"仅性能检查"', () => {
  const workspace = listWorkspaces().find((item) => item.id === 'space-truss')
  assert.ok(workspace !== undefined, '列表里必须有 space-truss')
  assert.equal(workspace.name, '大跨度网架')
  assert.match(workspace.description, /9800/, 'description 要给出构件规模')
  assert.match(workspace.description, /2521/, 'description 要给出结点数')
  assert.match(workspace.description, /52\.5/, 'description 要给出跨度')
  assert.match(workspace.description, /性能检查/, 'description 要说明是性能夹具')
  assert.match(
    workspace.description,
    /刚接|框架单元/,
    'description 必须说明杆件按刚接框架单元建模，不能假装是桁架',
  )
  assert.match(workspace.description, /不含自重/, 'description 要说明未建自重')
})

/* ─────────────────────────── 规模与派生 ─────────────────────────── */

test('space-truss：9800 根构件全部派生为 frame3d，2521 个结点', () => {
  const workspace = buildWorkspace('space-truss')

  assert.equal(workspace.analysis.elements.length, MEMBER_COUNT, '构件数必须是 9800')
  assert.equal(workspace.analysis.nodes.length, NODE_COUNT, '结点数必须是 2521')

  // 构件族数量：下弦 2520 / 上弦 2380 / 腹杆 4900。
  const members = workspace.document.members
  const countByName = (prefix: string): number =>
    members.filter((member) => (member.name ?? '').startsWith(prefix)).length
  assert.equal(countByName('下弦'), LOWER_MEMBER_COUNT, '下弦杆必须是 2520 根')
  assert.equal(countByName('上弦'), UPPER_MEMBER_COUNT, '上弦杆必须是 2380 根')
  assert.equal(countByName('腹杆'), WEB_MEMBER_COUNT, '腹杆必须是 4900 根')
  assert.equal(members.length, MEMBER_COUNT)

  // 所有构件都是 frame（只受轴力需两端 ry+rz 释放；本夹具不补，派生仍是 frame3d）。
  assert.ok(
    members.every((member) => member.kind === 'frame'),
    '本算例的构件必须是一维框架（kind=frame）',
  )
  assert.equal(
    workspace.analysis.elements.filter((element) => element.type === 'frame3d').length,
    MEMBER_COUNT,
  )

  // members → elements 一一对应：每个构件都有且只有一个单元，单元 id 不重复。
  assert.equal(workspace.derived.memberToElements.size, MEMBER_COUNT)
  const elementIds = new Set<number>()
  for (let memberId = 1; memberId <= MEMBER_COUNT; memberId += 1) {
    const ids = workspace.derived.memberToElements.get(memberId)
    assert.ok(ids !== undefined, `构件 ${memberId} 必须派生出单元`)
    assert.equal(ids.length, 1, `构件的每个构件在常截面下只派生 1 个单元（构件 ${memberId}）`)
    const elementId = ids[0]
    assert.ok(elementId !== undefined)
    assert.ok(!elementIds.has(elementId), `单元 id ${elementId} 不得重复`)
    elementIds.add(elementId)
  }
  assert.equal(elementIds.size, MEMBER_COUNT, '9800 个单元 id 全部唯一')
  assert.equal(
    workspace.analysis.nodes.filter((node) => node.coords[2] === 0).length,
    (35 + 1) ** 2,
    'z = 0 的下弦结点必须是 36×36 = 1296 个',
  )
  assert.equal(
    workspace.analysis.nodes.filter((node) => node.coords[2] === 2).length,
    UPPER_NODE_COUNT,
    'z = 2 的上弦结点必须是 35×35 = 1225 个',
  )
})

test('space-truss：4 个角点铰支座、1225 条屋面恒载 + 1225 条屋面活载', () => {
  const workspace = buildWorkspace('space-truss')
  const document = workspace.document

  const supportedJoints = document.joints.filter((joint) => joint.support !== undefined)
  assert.equal(supportedJoints.length, SUPPORT_COUNT)
  assert.ok(
    supportedJoints.every((joint) => joint.support?.preset === 'pinned'),
    '四个支座都是 pinned（三向平动固定）',
  )
  assert.equal(workspace.analysis.restraints?.length, SUPPORT_COUNT)

  const patterns = new Map(document.patterns.map((pattern) => [pattern.name, pattern]))
  const dead = patterns.get('屋面恒载')
  const live = patterns.get('屋面活载')
  assert.ok(dead !== undefined && live !== undefined)
  assert.equal(dead.kind, 'dead')
  assert.equal(live.kind, 'live')
  assert.equal(dead.loads.length, UPPER_NODE_COUNT, '恒载样式必须覆盖每个上弦结点一次')
  assert.equal(live.loads.length, UPPER_NODE_COUNT, '活载样式必须覆盖每个上弦结点一次')
  for (const load of dead.loads) {
    assert.equal(load.kind, 'nodal')
    if (load.kind !== 'nodal') return
    assert.equal(load.components?.fz, -3375, '恒载 1.5 kN/m² × 2.25 m² = 3375 N 向下')
  }
  for (const load of live.loads) {
    assert.equal(load.kind, 'nodal')
    if (load.kind !== 'nodal') return
    assert.equal(load.components?.fz, -1125, '活载 0.5 kN/m² × 2.25 m² = 1125 N 向下')
  }

  // 工况与组合按名字引用；组合是 1.2 恒 + 1.4 活。
  assert.deepEqual(
    document.loadCases.map((loadCase) => loadCase.name),
    ['恒载', '活载'],
  )
  assert.deepEqual(document.loadCombinations, [
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4 } },
  ])

  // 不建自重：样式没有 selfWeightMultiplier，IR 也不应有重力荷载。
  assert.ok(
    document.patterns.every((pattern) => pattern.selfWeightMultiplier === undefined),
    '不建自重：样式不得设置 selfWeightMultiplier',
  )
  assert.ok(
    workspace.analysis.cases?.every(
      (analysisCase) => analysisCase.gravity === undefined && analysisCase.gravityElements === undefined,
    ),
    'IR 不应有自重（每工况的 gravity 都缺省）',
  )
})

/* ─────────────────────────── 文档校验与大小 ─────────────────────────── */

test('space-truss：文档 0 error，JSON 大小打印出来', (t) => {
  const workspace = buildWorkspace('space-truss')
  const report = validate(workspace.document)
  const errors = report.issues.filter((issue) => issue.severity === 'error')
  assert.deepEqual(errors, [], `文档不得有 error：${JSON.stringify(errors)}`)
  assert.equal(report.ok, true)

  const json = JSON.stringify(workspace.document)
  const bytes = Buffer.byteLength(json, 'utf8')
  t.diagnostic(
    `space-truss 文档 JSON：${bytes} bytes（${(bytes / 1024 / 1024).toFixed(2)} MiB），` +
      `构件 ${workspace.document.members.length}、结点 ${workspace.analysis.nodes.length}、` +
      `单元 ${workspace.analysis.elements.length}`,
  )
  // 只拦"失控"：一份 9800 构件的文档应在个位数 MiB 内（实测见验收报告）。
  assert.ok(bytes < 8 * 1024 * 1024, `文档 JSON 不应超过 8 MiB（实际 ${bytes} bytes）`)

  // 派生警告必须是空的：有警告说明几何/荷载生成了非预期形状。
  assert.deepEqual(workspace.derived.warnings, [], '该夹具不应产生派生警告')
})

/* ───────────────────────────── 确定性 ───────────────────────────── */

test('space-truss：连续 build 两次，构件 id / 坐标 / 截面逐位一致', () => {
  const first = buildWorkspace('space-truss')
  const second = buildWorkspace('space-truss')

  // 文档 guid 每次新建都不同（"两份文档"不能变成同一份），比较的是内容。
  const project = (workspace: ReturnType<typeof buildWorkspace>) => ({
    members: workspace.document.members.map((member) => ({
      id: member.id,
      kind: member.kind,
      name: member.name,
      sectionId: member.sectionId,
      materialId: member.materialId,
      joints: member.joints,
    })),
    joints: workspace.document.joints,
    patterns: workspace.document.patterns,
  })

  assert.equal(
    JSON.stringify(project(first)),
    JSON.stringify(project(second)),
    '连续两次装配的构件 / 支座 / 荷载必须逐位一致',
  )
  assert.deepEqual(first.analysis.nodes, second.analysis.nodes, '结点坐标必须一致')
  assert.deepEqual(first.analysis.elements, second.analysis.elements, '派生单元必须一致')

  // id 从 1 连续到 9800：不允许跳号或重复。
  assert.deepEqual(
    first.document.members.map((member) => member.id),
    Array.from({ length: MEMBER_COUNT }, (_value, index) => index + 1),
  )
})
