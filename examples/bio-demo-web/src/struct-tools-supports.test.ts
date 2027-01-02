/**
 * **节点 / 支座 / Link / 刚性连接的 AI 工具**契约测试（P277）。
 *
 * 这些用例锁的是用户真正会撞到的行为：
 *
 *  - 节点是**坐标簇**：`delete_joint` 只删孤立节点，被构件 / Link / 刚性连接 /
 *    编组引用时整条拒绝，错误里点名引用方；
 *  - 结点支座 / 局部系 / Link / 刚性连接的增改删各占**恰好一步**历史，
 *    失败不写文档、不占步；支座是结点属性（ADR-0057），没有支座 id；
 *  - 非法自由度掩码、内联 Link 刚度（含旧的全 0 / 负刚度输入）、缺 Link 属性、
 *    缺弹簧、自连接等都由服务端显式拒绝，不是工具层悄悄放行；
 *  - 同一能力在 **HTTP 请求层**（`jointPatchRequest` / `linksRequest` /
 *    `rigidLinksRequest` / `nodesRequest`）与工具层给出同一结论。
 *
 * 服务面用真的 `StructWorkbench`（不装求解器）：撤销记账、文档校验与派生
 * warning 都走生产代码；HTTP 请求函数与 `POST /api/struct/*` 是同一份入口。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid, runTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  CONVENTIONS,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl
} from '@building-in-one/bio-struct-analysis'
import { documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type { DocumentV8CoordinateSource, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'

import { DocumentSession } from './current-document.ts'
import {
  jointPatchRequest,
  linksRequest,
  nodesRequest,
  rigidLinksRequest,
} from './struct-edit.ts'
import { structEditTools } from './struct-tools-edit.ts'
import { materialOf, rectFrameSection } from './struct-v8.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

const SECTION_1 = rectFrameSection('sec-1', '300×600', 'mat-1', 0.3, 0.6)
const C30 = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10 })

/** 两根梁（共享 6 个节点中的两个）+ 空支座/连接；可直接派生。 */
function baseDocument(): DocumentV8CoordinateSource {
  return baseDocumentV6()
}

function baseDocumentV6(): DocumentV8CoordinateSource {
  return {
    guid: newGuid(),
    name: 'AI 边界条件工具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    // 所有实体 id 的最大值 + 1；新建实体从这里分配。
    nextId: 11,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'B1',
        sectionId: SECTION_1.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'B2',
        sectionId: SECTION_1.id,
        points: [
          [0, 4, 0],
          [6, 4, 0],
        ],
      },
    ],
    frameSections: [SECTION_1],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

interface Harness {
  readonly workbench: StructWorkbench
  readonly session: DocumentSession
  readonly tools: readonly ToolDescriptor[]
}

function createHarness(document: DocumentV8CoordinateSource = baseDocument()): Harness {
  const workbench = new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
  workbench.open(documentV8FromCoordinates(document).document, { mode: 'editable' })
  const session = new DocumentSession()
  return {
    workbench,
    session,
    tools: structEditTools({ analysis: () => workbench, session: () => session }),
  }
}

function toolNamed(harness: Harness, name: string): ToolDescriptor {
  const tool = harness.tools.find((candidate) => candidate.name === name)
  assert.notEqual(tool, undefined, `工具表里应有 ${name}`)
  if (tool === undefined) throw new Error(`缺少工具 ${name}`)
  return tool
}

type ToolResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string; readonly issues?: readonly string[] }

async function call(
  harness: Harness,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult> {
  const outcome = await runTool(toolNamed(harness, name), args, {
    callId: `test-${name}`,
    caller: 'agent',
    confirmed: true,
  })
  if (!outcome.ok) return outcome
  return { ok: true, value: outcome.value as Record<string, unknown> }
}

function documentOf(harness: Harness): ProjectDocumentV8 {
  return harness.workbench.document()
}

function isolatedJointCoords(document: ProjectDocumentV8) {
  const referenced = new Set<number>()
  for (const member of document.members) for (const id of member.joints) referenced.add(id)
  for (const group of document.groups) for (const id of group.jointIds ?? []) referenced.add(id)
  const isolated = document.joints.filter((joint) => !referenced.has(joint.id))
  return isolated.length === 0 ? undefined : isolated.map((joint) => joint.coords)
}

function linksOf(document: ProjectDocumentV8) {
  return document.members.filter((member) => member.kind === 'link')
}

function undoSteps(harness: Harness): number {
  return harness.session.historyState().undoSteps
}

/** 为 Link 建一条 linear 属性（v10 Link 必须通过 linkPropertyId 引用）。 */
function addLinearLinkProperty(harness: Harness, name = '连接属性'): string {
  let propertyId = ''
  harness.workbench.edit((store) => {
    propertyId = store.addLinkProperty({
      id: '',
      name,
      type: 'linear',
      directions: { U3: { effectiveStiffness: 1e6 } },
    })
  })
  return propertyId
}

function numberField(value: Record<string, unknown>, key: string): number {
  const field = value[key]
  assert.equal(typeof field, 'number', `${key} 应为数字`)
  if (typeof field !== 'number') throw new Error(`${key} 不是数字`)
  return field
}

/* ────────────────────────────── 工具表 ────────────────────────────── */

test('工具表：15 个节点/支座/连接写工具全部 reversible 且服务端执行', () => {
  const harness = createHarness()
  for (const name of [
    'struct.add_joint',
    'struct.delete_joint',
    'struct.delete_joints',
    'struct.set_joint_support',
    'struct.set_joint_csys',
    'struct.set_joint_mass',
    'struct.rename_joint',
    'struct.join_joints',
    'struct.split_joint',
    'struct.add_link',
    'struct.update_link',
    'struct.delete_link',
    'struct.add_rigid_link',
    'struct.update_rigid_link',
    'struct.delete_rigid_link',
  ]) {
    const tool = toolNamed(harness, name)
    assert.equal(tool.impact, 'reversible', `${name} 必须可一步撤销`)
    assert.equal(tool.execution, 'server', `${name} 必须在服务端执行`)
  }
})

/** 按构件端读 joint id（v7：支座 / 荷载 / 连接都按 joint 身份）。 */
function memberJointId(harness: Harness, memberId: number, end: 'i' | 'j'): number {
  const member = harness.workbench
    .document()
    .members.find((candidate) => candidate.id === memberId)
  assert.notEqual(member, undefined, `构件 ${memberId} 应存在`)
  if (member === undefined) throw new Error(`缺少构件 ${memberId}`)
  const joint =
    end === 'i' ? member.joints[0] : member.joints[member.joints.length - 1]
  assert.notEqual(joint, undefined, `构件 ${memberId} 应有 ${end} 端 joint`)
  if (joint === undefined) throw new Error('缺少 joint')
  return joint
}

/* ────────────────────────────── 节点 ────────────────────────────── */

test('add_joint：写入节点并返回 joint id；同坐标复用同一个身份、不重复记步', async () => {
  const harness = createHarness()
  const before = undoSteps(harness)

  const created = await call(harness, 'struct.add_joint', { point: [3, 0, 2] })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  let jointId = 0
  if (created.ok) {
    jointId = numberField(created.value, 'id')
    assert.ok(jointId > 0)
    assert.equal(created.value.recorded, true)
    assert.equal(created.value.canUndo, true)
  }
  assert.deepEqual(isolatedJointCoords(documentOf(harness)), [[3, 0, 2]])
  assert.equal(undoSteps(harness), before + 1, '一次成功新建 = 一步历史')

  // v7：同坐标 / 构件端点都**复用已有 joint 身份**，不会产生重复结点，也不记步。
  const duplicate = await call(harness, 'struct.add_joint', { point: [3, 0, 2] })
  assert.equal(duplicate.ok, true, duplicate.ok ? '' : duplicate.error)
  if (duplicate.ok) assert.equal(duplicate.value.id, jointId)
  const onMemberEnd = await call(harness, 'struct.add_joint', { point: [0, 0, 0] })
  assert.equal(onMemberEnd.ok, true, onMemberEnd.ok ? '' : onMemberEnd.error)
  if (onMemberEnd.ok) assert.equal(onMemberEnd.value.id, memberJointId(harness, 1, 'i'))
  assert.equal(undoSteps(harness), before + 1, '复用不占撤销步')
})

test('delete_joint：被 Link 引用时整条拒绝；解除引用后删除并可 undo', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_joint', { point: [3, 3, 0] })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  const jointId = created.ok ? numberField(created.value, 'id') : 0
  const propertyId = addLinearLinkProperty(harness)
  const linked = await call(harness, 'struct.add_link', {
    link: {
      joints: [jointId, memberJointId(harness, 2, 'j')],
      linkPropertyId: propertyId,
    },
  })
  assert.equal(linked.ok, true, linked.ok ? '' : linked.error)
  const linkId = linked.ok ? numberField(linked.value, 'id') : 0

  const before = documentOf(harness)
  const blocked = await call(harness, 'struct.delete_joint', { id: jointId })
  assert.equal(blocked.ok, false, '仍被连接引用时必须拒绝')
  if (!blocked.ok) assert.match(blocked.error, /引用|连接/)
  assert.deepEqual(documentOf(harness), before, '失败的删除不改文档')
  const stepsAfterBlocked = undoSteps(harness)

  const removedLink = await call(harness, 'struct.delete_link', { id: linkId })
  assert.equal(removedLink.ok, true, removedLink.ok ? '' : removedLink.error)
  const removed = await call(harness, 'struct.delete_joint', { id: jointId })
  assert.equal(removed.ok, true, removed.ok ? '' : removed.error)
  if (removed.ok) {
    assert.equal(removed.value.id, jointId)
    assert.equal(removed.value.recorded, true)
  }
  assert.equal(isolatedJointCoords(documentOf(harness)), undefined, '最后一个孤立节点删除后键一起消失')
  assert.equal(undoSteps(harness), stepsAfterBlocked + 2, '删连接 + 删节点各一步')

  const undo = await call(harness, 'struct.undo')
  assert.equal(undo.ok, true, undo.ok ? '' : undo.error)
  assert.deepEqual(isolatedJointCoords(documentOf(harness)), [[3, 3, 0]], '撤销恢复节点')

  const missing = await call(harness, 'struct.delete_joint', { id: memberJointId(harness, 1, 'i') })
  assert.equal(missing.ok, false, '构件端点 joint 被构件引用，不能单独删')
  if (!missing.ok) assert.match(missing.error, /引用/)
})

/* ────────────────────────────── 结点支座 / 局部系 ────────────────────────────── */

test('支座：set_joint_support 设 / 改 / 移除各一步 undo；预设-掩码冲突与缺 joint 拒绝', async () => {
  const harness = createHarness()
  const before = undoSteps(harness)
  const joint = memberJointId(harness, 1, 'i')

  const added = await call(harness, 'struct.set_joint_support', {
    joint,
    support: { preset: 'pinned', settlement: [0, 0, -0.01, 0, 0, 0] },
  })
  assert.equal(added.ok, true, added.ok ? '' : added.error)
  if (added.ok) assert.equal(added.value.id, joint, '输出用 joint id（支座没有独立 id）')
  const afterAdd = documentOf(harness).joints.find((candidate) => candidate.id === joint)
  assert.equal(afterAdd?.support?.preset, 'pinned')
  assert.deepEqual(afterAdd?.support?.settlement, [0, 0, -0.01, 0, 0, 0])
  assert.equal(undoSteps(harness), before + 1)

  const updated = await call(harness, 'struct.set_joint_support', {
    joint,
    support: { preset: 'fixed' },
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error)
  assert.equal(
    documentOf(harness).joints.find((candidate) => candidate.id === joint)?.support?.settlement,
    undefined,
    '整条定义替换：旧的 settlement 不残留',
  )
  assert.equal(undoSteps(harness), before + 2)

  const mismatch = await call(harness, 'struct.set_joint_support', {
    joint,
    support: { preset: 'pinned', fixed: 63 },
  })
  assert.equal(mismatch.ok, false, '预设与掩码不一致必须拒绝')
  if (!mismatch.ok) assert.match(mismatch.error, /唯一映射|两套真相/)
  assert.equal(undoSteps(harness), before + 2, '失败不占撤销步')

  const missingJoint = await call(harness, 'struct.set_joint_support', {
    joint: 99,
    support: { preset: 'fixed' },
  })
  assert.equal(missingJoint.ok, false)
  if (!missingJoint.ok) assert.match(missingJoint.error, /joint-not-found|节点 99/)

  const springWithoutStiffness = await call(harness, 'struct.set_joint_support', {
    joint: memberJointId(harness, 2, 'i'),
    support: { preset: 'spring' },
  })
  assert.equal(springWithoutStiffness.ok, false, '弹性支座必须给刚度')
  if (!springWithoutStiffness.ok) assert.match(springWithoutStiffness.error, /弹簧/)

  const removed = await call(harness, 'struct.set_joint_support', { joint, remove: true })
  assert.equal(removed.ok, true, removed.ok ? '' : removed.error)
  assert.equal(documentOf(harness).joints.find((candidate) => candidate.id === joint)?.support, undefined)
  assert.equal(undoSteps(harness), before + 3)

  const undo = await call(harness, 'struct.undo')
  assert.equal(undo.ok, true, undo.ok ? '' : undo.error)
  assert.equal(
    documentOf(harness).joints.find((candidate) => candidate.id === joint)?.support?.preset,
    'fixed',
    '撤销恢复被移除的支座',
  )
})

test('局部系：set_joint_csys 写入 / 清除；非法轴基拒绝且不写', async () => {
  const harness = createHarness()
  const joint = memberJointId(harness, 1, 'j')
  const before = undoSteps(harness)
  const axes = { x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] }

  const set = await call(harness, 'struct.set_joint_csys', { joint, csys: axes })
  assert.equal(set.ok, true, set.ok ? '' : set.error)
  assert.deepEqual(documentOf(harness).joints.find((candidate) => candidate.id === joint)?.csys, axes)
  assert.equal(undoSteps(harness), before + 1)

  const bad = await call(harness, 'struct.set_joint_csys', {
    joint,
    csys: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 0] },
  })
  assert.equal(bad.ok, false, '零向量不是单位基')
  if (!bad.ok) assert.match(bad.error, /joint-csys/)
  assert.equal(undoSteps(harness), before + 1, '失败不占撤销步')

  const cleared = await call(harness, 'struct.set_joint_csys', { joint, remove: true })
  assert.equal(cleared.ok, true, cleared.ok ? '' : cleared.error)
  assert.equal(documentOf(harness).joints.find((candidate) => candidate.id === joint)?.csys, undefined)
})

test('节点附加质量：set_joint_mass 写入 / 清除；非法分量拒绝且不占撤销步', async () => {
  const harness = createHarness()
  const joint = memberJointId(harness, 1, 'j')
  const before = undoSteps(harness)
  const mass = [1000, 0, 0, 0, 5, 0]
  const set = await call(harness, 'struct.set_joint_mass', { joint, mass })
  assert.equal(set.ok, true, set.ok ? '' : set.error)
  assert.deepEqual(documentOf(harness).joints.find((candidate) => candidate.id === joint)?.mass, mass)
  assert.equal(undoSteps(harness), before + 1)

  const bad = await call(harness, 'struct.set_joint_mass', {
    joint,
    mass: [1, -1, 0, 0, 0, 0],
  })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.match(bad.error, /joint-mass/)
  assert.equal(undoSteps(harness), before + 1, '失败不占撤销步')

  const cleared = await call(harness, 'struct.set_joint_mass', { joint, remove: true })
  assert.equal(cleared.ok, true, cleared.ok ? '' : cleared.error)
  assert.equal(documentOf(harness).joints.find((candidate) => candidate.id === joint)?.mass, undefined)
})

test('节点名称：rename_joint 设置 / 清除；同名不占步、不让结果过期', async () => {
  const harness = createHarness()
  const joint = memberJointId(harness, 1, 'j')
  const before = undoSteps(harness)

  const set = await call(harness, 'struct.rename_joint', { joint, name: '柱顶' })
  assert.equal(set.ok, true, set.ok ? '' : set.error)
  assert.equal(documentOf(harness).joints.find((candidate) => candidate.id === joint)?.name, '柱顶')
  assert.equal(undoSteps(harness), before + 1, '改名是一步撤销')
  if (set.ok) assert.equal((set.value as { resultStale?: boolean }).resultStale, false, '改名不让结果过期')

  const same = await call(harness, 'struct.rename_joint', { joint, name: '柱顶' })
  assert.equal(same.ok, true, same.ok ? '' : same.error)
  assert.equal(undoSteps(harness), before + 1, '同名重复提交不占撤销步')

  const cleared = await call(harness, 'struct.rename_joint', { joint, name: '' })
  assert.equal(cleared.ok, true, cleared.ok ? '' : cleared.error)
  assert.equal(documentOf(harness).joints.find((candidate) => candidate.id === joint)?.name, undefined)

  const missing = await call(harness, 'struct.rename_joint', { joint: 99999, name: '不存在' })
  assert.equal(missing.ok, false, '不存在的 joint 必须拒绝')
})

test('join/split：工具接线正确——非共享节点拆分是空操作、合并查无此点显式拒绝', async () => {
  const harness = createHarness()
  const joint = memberJointId(harness, 1, 'j')
  const before = undoSteps(harness)

  // 拆分只在**共享节点**（≥2 个引用点）上有意义。夹具里的构件端点不共享，
  // 所以这里验证的是"空操作必须如实说明且不占撤销步"这条边界；
  // 正向拓扑往返（拆出同坐标身份、原节点保留支座/局部系、新节点不继承）
  // 由 bio-struct-model 的 store-split-member / store-v7-edit 测试锁住。
  const split = await call(harness, 'struct.split_joint', { joint })
  assert.equal(split.ok, true, split.ok ? '' : split.error)
  const created = split.ok ? (split.value as { created: readonly number[] }).created : []
  assert.deepEqual(created, [], '非共享节点没有可拆的引用点')
  assert.equal(undoSteps(harness), before, '空操作不占撤销步')
  if (split.ok) assert.match(String((split.value as { note?: string }).note), /引用点/)

  const joined = await call(harness, 'struct.join_joints', { target: joint, source: 99999 })
  assert.equal(joined.ok, false, '不存在的 source 必须拒绝')
  if (!joined.ok) assert.match(joined.error, /不存在|unknown|joint/i)

  // 合并同一构件的两端会把构件缩成零长度：store 会整条拒绝并说清原因，
  // 工具必须把这条可操作错误原样透出（而不是吞成成功）。
  const other = memberJointId(harness, 1, 'i')
  const merged = await call(harness, 'struct.join_joints', { target: joint, source: other })
  assert.equal(merged.ok, false, '同构件两端合并必须拒绝')
  if (!merged.ok) assert.match(merged.error, /零长度|重复|member-joint-duplicate/)
  assert.equal(
    documentOf(harness).joints.some((entry) => entry.id === other),
    true,
    '拒绝后文档不变（source 仍在）',
  )
})

test('工具 execute 同时容忍 HTTP 契约的 null（绕过 runTool schema 校验的脚本路径）', async () => {
  const harness = createHarness()
  const joint = memberJointId(harness, 1, 'i')
  const tool = toolNamed(harness, 'struct.set_joint_support')
  await tool.execute(
    { joint, support: { preset: 'fixed' } },
    { callId: 'null-contract-set', caller: 'agent', confirmed: true },
  )
  assert.equal(documentOf(harness).joints.find((candidate) => candidate.id === joint)?.support?.preset, 'fixed')
  // HTTP 契约写 support:null；工具 DSL 用 remove:true，但 execute 两条路都接。
  await tool.execute(
    { joint, support: null as unknown as undefined },
    { callId: 'null-contract-clear', caller: 'agent', confirmed: true },
  )
  assert.equal(documentOf(harness).joints.find((candidate) => candidate.id === joint)?.support, undefined)
})

/* ────────────────────────────── Link ────────────────────────────── */

test('Link：add/update/delete 走 linkPropertyId；内联 stiffness（含 null）拒绝且不写', async () => {
  const harness = createHarness()
  const propertyId = addLinearLinkProperty(harness, '主连接属性')
  const nextPropertyId = addLinearLinkProperty(harness, '新连接属性')
  const before = undoSteps(harness)

  const added = await call(harness, 'struct.add_link', {
    link: {
      joints: [memberJointId(harness, 1, 'i'), memberJointId(harness, 1, 'j')],
      linkPropertyId: propertyId,
    },
  })
  assert.equal(added.ok, true, added.ok ? '' : added.error)
  const linkId = added.ok ? numberField(added.value, 'id') : 0
  assert.equal(linksOf(documentOf(harness))?.length, 1)
  assert.equal(linksOf(documentOf(harness))?.[0]?.linkPropertyId, propertyId)
  assert.equal(undoSteps(harness), before + 1)

  const updated = await call(harness, 'struct.update_link', {
    id: linkId,
    patch: { linkPropertyId: nextPropertyId, name: 'K1' },
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error)
  assert.equal(linksOf(documentOf(harness))?.[0]?.name, 'K1')
  assert.equal(linksOf(documentOf(harness))?.[0]?.linkPropertyId, nextPropertyId)

  const cleared = await call(harness, 'struct.update_link', {
    id: linkId,
    patch: {},
    clear: ['name'],
  })
  assert.equal(cleared.ok, true, cleared.ok ? '' : cleared.error)
  assert.equal(linksOf(documentOf(harness))?.[0]?.name, undefined, 'clear:name 清掉名称')
  assert.equal(undoSteps(harness), before + 3)

  for (const stiffness of [
    [0, 0, 0, 0, 0, 0],
    [0, -1, 0, 0, 0, 0],
    [0, 0, 1e6, 0, 0],
    null,
  ]) {
    const rejected = await call(harness, 'struct.update_link', {
      id: linkId,
      patch: { stiffness },
    })
    assert.equal(rejected.ok, false, `内联 stiffness ${JSON.stringify(stiffness)} 必须拒绝`)
    if (!rejected.ok) assert.match(rejected.error, /link-stiffness-not-supported/)
  }
  assert.equal(undoSteps(harness), before + 3, '非法刚度不占撤销步，也不改文档')

  const removed = await call(harness, 'struct.delete_link', { id: linkId })
  assert.equal(removed.ok, true, removed.ok ? '' : removed.error)
  assert.equal(linksOf(documentOf(harness))?.length ?? 0, 0)
  const undo = await call(harness, 'struct.undo')
  assert.equal(undo.ok, true, undo.ok ? '' : undo.error)
  assert.equal(linksOf(documentOf(harness))?.[0]?.linkPropertyId, nextPropertyId, '撤销恢复改后的连接')
})

test('Link 派生 warning：悬空端点随成功响应返回，不静默', async () => {
  const harness = createHarness()
  const first = await call(harness, 'struct.add_joint', { point: [20, 0, 0] })
  const second = await call(harness, 'struct.add_joint', { point: [21, 0, 0] })
  assert.equal(first.ok && second.ok, true)
  if (!first.ok || !second.ok) return
  const propertyId = addLinearLinkProperty(harness, '悬空端点连接属性')
  const added = await call(harness, 'struct.add_link', {
    link: {
      joints: [numberField(first.value, 'id'), numberField(second.value, 'id')],
      linkPropertyId: propertyId,
    },
  })
  assert.equal(added.ok, true, added.ok ? '' : added.error)
  if (added.ok) {
    assert.equal(Array.isArray(added.value.warnings), true, '警告必须是数组')
    const warnings = added.value.warnings
    assert.equal(Array.isArray(warnings), true)
    if (Array.isArray(warnings)) {
      assert.ok(warnings.length > 0, '悬空端点必须产生 warning')
      assert.ok(
        warnings.some((warning) => (warning as { code?: string }).code === 'link-dangling-endpoint'),
        'warning 里应包含 link-dangling-endpoint',
      )
    }
  }
})

/* ────────────────────────────── 刚性连接 ────────────────────────────── */

test('刚性连接：add/update/delete；非法自由度 / 自连接拒绝；clear:dofs 回到自动', async () => {
  const harness = createHarness()
  const before = undoSteps(harness)
  const master = memberJointId(harness, 1, 'j')
  const slave = memberJointId(harness, 2, 'j')

  const added = await call(harness, 'struct.add_rigid_link', {
    rigidLink: { masterJoint: master, slaveJoint: slave, dofs: 7 },
  })
  assert.equal(added.ok, true, added.ok ? '' : added.error)
  const rigidId = added.ok ? numberField(added.value, 'id') : 0
  if (added.ok) assert.deepEqual(added.value.joints, [master, slave], '输出带两端 joint id')
  assert.equal(documentOf(harness).rigidLinks?.length, 1)
  assert.equal(documentOf(harness).rigidLinks?.[0]?.dofs, 7)
  assert.equal(undoSteps(harness), before + 1)

  const updated = await call(harness, 'struct.update_rigid_link', {
    id: rigidId,
    patch: { dofs: 63, name: 'MPC1' },
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error)
  assert.equal(documentOf(harness).rigidLinks?.[0]?.dofs, 63)
  assert.equal(documentOf(harness).rigidLinks?.[0]?.name, 'MPC1')

  const auto = await call(harness, 'struct.update_rigid_link', {
    id: rigidId,
    patch: {},
    clear: ['dofs'],
  })
  assert.equal(auto.ok, true, auto.ok ? '' : auto.error)
  assert.equal(documentOf(harness).rigidLinks?.[0]?.dofs, undefined, 'clear:dofs 回到自动')
  assert.equal(undoSteps(harness), before + 3)

  const illegalDofs = await call(harness, 'struct.add_rigid_link', {
    rigidLink: { masterJoint: master, slaveJoint: slave, dofs: 64 },
  })
  assert.equal(illegalDofs.ok, false, 'dofs 超出 1–63 必须拒绝')

  const selfConnection = await call(harness, 'struct.add_rigid_link', {
    rigidLink: { masterJoint: master, slaveJoint: master, dofs: 7 },
  })
  assert.equal(selfConnection.ok, false, '自连接必须拒绝')
  if (!selfConnection.ok) assert.match(selfConnection.error, /自连接|同一个|self/i)
  assert.equal(undoSteps(harness), before + 3, '非法自由度 / 自连接都不占撤销步')

  const removed = await call(harness, 'struct.delete_rigid_link', { id: rigidId })
  assert.equal(removed.ok, true, removed.ok ? '' : removed.error)
  assert.equal(documentOf(harness).rigidLinks?.length ?? 0, 0)
})

/* ────────────────────────────── HTTP 请求层 ────────────────────────────── */

test('HTTP 同一能力：nodes 删除被引用拒绝；supports/links/rigid-links 增改删一致', () => {
  const harness = createHarness()
  const propertyId = addLinearLinkProperty(harness, 'HTTP 连接属性')
  const nextPropertyId = addLinearLinkProperty(harness, 'HTTP 新连接属性')
  const created = nodesRequest(harness.workbench, { action: 'create', point: [3, 3, 0] })
  assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.issues))
  const jointId = created.ok ? created.id ?? 0 : 0
  const linked = linksRequest(harness.workbench, {
    action: 'create',
    link: {
      joints: [jointId, memberJointId(harness, 2, 'j')],
      linkPropertyId: propertyId,
    },
  })
  assert.equal(linked.ok, true, linked.ok ? '' : JSON.stringify(linked.issues))

  const before = documentOf(harness)
  const blocked = nodesRequest(harness.workbench, { action: 'remove', id: jointId })
  assert.equal(blocked.ok, false, 'HTTP 层也必须检查引用')
  if (!blocked.ok) {
    assert.equal(blocked.issues[0]?.code, 'joint-remove-failed')
    assert.match(blocked.issues[0]?.message ?? '', /引用/)
  }
  assert.deepEqual(documentOf(harness), before, '被拒绝的 HTTP 删除不改文档')

  const supportJoint = memberJointId(harness, 1, 'j')
  const support = jointPatchRequest(harness.workbench, supportJoint, {
    support: { preset: 'fixed' },
  })
  assert.equal(support.ok, true, support.ok ? '' : JSON.stringify(support.issues))
  const supportUpdated = jointPatchRequest(harness.workbench, supportJoint, {
    support: { preset: 'pinned' },
  })
  assert.equal(supportUpdated.ok, true, supportUpdated.ok ? '' : JSON.stringify(supportUpdated.issues))
  const supportRemoved = jointPatchRequest(harness.workbench, supportJoint, { support: null })
  assert.equal(supportRemoved.ok, true, 'HTTP 支座移除应成功')
  assert.equal(
    documentOf(harness).joints.filter((candidate) => candidate.support !== undefined).length,
    0,
  )

  const linkId = linked.ok ? linked.id ?? 0 : 0
  const linkUpdated = linksRequest(harness.workbench, {
    action: 'update',
    id: linkId,
    patch: { linkPropertyId: nextPropertyId },
  })
  assert.equal(linkUpdated.ok, true, linkUpdated.ok ? '' : JSON.stringify(linkUpdated.issues))
  const linkRemoved = linksRequest(harness.workbench, { action: 'remove', id: linkId })
  assert.equal(linkRemoved.ok, true)

  // 网络层删除所有连接后，孤立节点才允许删。
  const nodeRemoved = nodesRequest(harness.workbench, { action: 'remove', id: jointId })
  assert.equal(nodeRemoved.ok, true, nodeRemoved.ok ? '' : JSON.stringify(nodeRemoved.issues))

  const rigid = rigidLinksRequest(harness.workbench, {
    action: 'create',
    rigidLink: {
      masterJoint: memberJointId(harness, 1, 'j'),
      slaveJoint: memberJointId(harness, 2, 'j'),
      dofs: 7,
    },
  })
  assert.equal(rigid.ok, true, rigid.ok ? '' : JSON.stringify(rigid.issues))
  const rigidId = rigid.ok ? rigid.id ?? 0 : 0
  const rigidUpdated = rigidLinksRequest(harness.workbench, {
    action: 'update',
    id: rigidId,
    patch: { dofs: 63 },
  })
  assert.equal(rigidUpdated.ok, true, rigidUpdated.ok ? '' : JSON.stringify(rigidUpdated.issues))
  const rigidRemoved = rigidLinksRequest(harness.workbench, { action: 'remove', id: rigidId })
  assert.equal(rigidRemoved.ok, true)
  assert.equal(documentOf(harness).rigidLinks?.length ?? 0, 0)
})
