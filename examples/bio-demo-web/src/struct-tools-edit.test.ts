/**
 * 编辑类 AI 工具（构件 / 荷载 / 撤销 / 重做）的契约测试。
 *
 * 这些用例锁的是**用户在界面里能看到**的行为：
 *  - 一次工具调用恰好记 1 步历史（批量也是一步），应用内 Ctrl+Z 撤得掉；
 *  - 失败 / 无变化不记步；锁定态一律拒绝；
 *  - undo / redo 工具走的是**同一份** `DocumentSession` 历史；
 *  - 工具编辑会发 `struct/document-changed`（界面据此刷新、结果失效）；
 *  - 不支持的字段 / 参数形状错误显式报告，不静默忽略。
 *
 * 服务面用真实 `StructWorkbench`（不装求解器）：撤销记账、事件、锁定与
 * 文件系统无关，不需要 wasm。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid, runTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  CONVENTIONS,
  FORMAT_VERSION,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl
} from '@building-in-one/bio-struct-analysis'
import { documentV8FromCoordinates, solidSignedVolume, validateProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type { DocumentV8CoordinateSource, Point3, ProjectDocument, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { toV6View } from '@building-in-one/bio-struct-analysis/test-only'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'

import { DocumentSession } from './current-document.ts'
import { LOAD_PARAM, structEditTools } from './struct-tools-edit.ts'
import { materialOf, rectFrameSection, surfaceSectionOf } from './struct-v8.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

const SECTION_1 = rectFrameSection('sec-1', '300×600', 'mat-1', 0.3, 0.6)
const SECTION_2 = rectFrameSection('sec-2', '400×700', 'mat-1', 0.4, 0.7)
const C30 = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10 })

/** 两根梁 + 一个荷载样式（荷载引用构件 1）。 */
function baseDocument(): DocumentV8CoordinateSource {
  return {
    guid: newGuid(),
    name: 'AI 编辑工具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    // 所有实体 id 的最大值 + 1（样式 #10 也参与水位检查）。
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
    frameSections: [SECTION_1, SECTION_2],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [
      {
        id: 10,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -30_000 }],
      },
    ],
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
  /** `struct/document-changed` 的发出次数（界面刷新 / 结果失效的触发点）。 */
  readonly documentChangedCount: () => number
}

function createHarness(document: DocumentV8CoordinateSource | ProjectDocumentV8 = baseDocument()): Harness {
  let documentChanged = 0
  const workbench = new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {
      documentChanged += 1
    },
    emitResultChanged: () => {},
  })
  // 夹具可能是 v6 坐标形状；打开只接受 v7，先由构造核心落成 joints。
  const opened =
    (document as { readonly formatVersion?: unknown }).formatVersion === FORMAT_VERSION
      ? (document as ProjectDocumentV8)
      : documentV8FromCoordinates(document as DocumentV8CoordinateSource).document
  workbench.open(opened, { mode: 'editable' })
  const session = new DocumentSession()
  return {
    workbench,
    session,
    tools: structEditTools({
      analysis: () => workbench,
      session: () => session,
    }),
    documentChangedCount: () => documentChanged,
  }
}

function toolNamed(harness: Harness, name: string): ToolDescriptor {
  const tool = harness.tools.find((candidate) => candidate.name === name)
  assert.notEqual(tool, undefined, `工具表里应有 ${name}`)
  if (tool === undefined) throw new Error(`缺少工具 ${name}`)
  return tool
}

/** 调一次工具（模拟 AI 面板"应用提案"后的调用：confirmed 由网关置真）。 */
async function call(
  harness: Harness,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; error: string; issues?: readonly string[] }> {
  const outcome = await runTool(toolNamed(harness, name), args, {
    callId: `test-${name}`,
    caller: 'agent',
    confirmed: true,
  })
  if (!outcome.ok) return outcome
  return { ok: true, value: outcome.value as Record<string, unknown> }
}

/**
 * 断言几何时的 v6 只读投影（**仅测试**）。
 *
 * 文档现在是 v7（构件只存 joint id，坐标在 `joints[]`）；这些用例要断言的是
 * "移动 / 复制 / 打断后控制点落在哪里"，用 test-only 投影一次比在每个断言里
 * 手写 joint 查表更接近原意。产品代码不得做这条投影（它只为测试保留）。
 */
function legacyOf(document: ProjectDocumentV8): ProjectDocument {
  return toV6View(document)
}

function memberPointsOf(
  document: ProjectDocumentV8,
  id: number,
): readonly Point3[] | undefined {
  return legacyOf(document).members.find((member) => member.id === id)?.points
}

function memberCornersOf(
  document: ProjectDocumentV8,
  id: number,
): readonly Point3[] | undefined {
  return legacyOf(document).members.find((member) => member.id === id)?.corners
}

function sectionOf(harness: Harness, id: number): string | undefined {
  return harness.workbench.document().members.find((member) => member.id === id)?.sectionId
}

function undoSteps(harness: Harness): number {
  return harness.session.historyState().undoSteps
}

/* ────────────────────────────── 参数 / 只读 ────────────────────────────── */

test('工具表：34 个编辑工具，名字与顺序稳定；三个只读 + 三十一个可逆（含 undo/redo）', () => {
  const harness = createHarness()
  assert.deepEqual(
    harness.tools.map((tool) => `${tool.name}:${tool.impact}`),
    [
      'struct.get_member:read',
      'struct.list_joints:read',
      'struct.list_loads:read',
      'struct.move_joint:reversible',
      'struct.translate_members:reversible',
      'struct.rotate_members:reversible',
      'struct.copy_members:reversible',
      'struct.array_members:reversible',
      'struct.mirror_copy:reversible',
      'struct.update_member:reversible',
      'struct.update_members:reversible',
      'struct.update_surface_member:reversible',
      'struct.delete_members:reversible',
      'struct.add_member:reversible',
      'struct.add_surface_member:reversible',
      'struct.add_solid_member:reversible',
      'struct.add_cable_member:reversible',
      'struct.add_joint:reversible',
      'struct.delete_joint:reversible',
      'struct.delete_joints:reversible',
      'struct.set_joint_support:reversible',
      'struct.set_joint_csys:reversible',
      'struct.set_joint_mass:reversible',
      'struct.rename_joint:reversible',
      'struct.join_joints:reversible',
      'struct.split_joint:reversible',
      'struct.add_link:reversible',
      'struct.update_link:reversible',
      'struct.delete_link:reversible',
      'struct.add_rigid_link:reversible',
      'struct.update_rigid_link:reversible',
      'struct.delete_rigid_link:reversible',
      'struct.add_load:reversible',
      'struct.update_load:reversible',
      'struct.add_span_point_load:reversible',
      'struct.remove_load:reversible',
      'struct.undo:reversible',
      'struct.redo:reversible',
    ],
  )
  for (const tool of harness.tools) {
    assert.equal(tool.execution, 'server')
  }
})

test('只读：get_member 返回完整字段与引用；list_loads 给出 patternId + loadIndex', async () => {
  const harness = createHarness()
  const member = await call(harness, 'struct.get_member', { id: 1 })
  assert.equal(member.ok, true)
  if (member.ok) {
    const value = member.value as {
      member: {
        id: number
        name?: string
        sectionId?: number
        joints: readonly number[]
        jointCoords: readonly { id: number; coords: readonly number[] }[]
      }
      references: { total: number; patternLoads: readonly unknown[] }
      sections: readonly { id: number; category: 'frame' | 'surface' }[]
      materials: readonly { id: number }[]
    }
    assert.equal(value.member.id, 1)
    assert.equal(value.member.name, 'B1')
    assert.equal(value.member.sectionId, 'sec-1')
    assert.deepEqual(value.member.joints, [1, 2], '构件按 joint id 引用，不是坐标')
    assert.deepEqual(
      value.member.jointCoords.map((joint) => joint.coords),
      [
        [0, 0, 0],
        [6, 0, 0],
      ],
    )
    assert.equal('points' in value.member, false, 'v7 摘要不再返回 points')
    assert.equal('corners' in value.member, false, 'v7 摘要不再返回 corners')
    assert.equal(value.references.total, 1)
    assert.equal(value.references.patternLoads.length, 1)
    assert.deepEqual(
      value.sections.map((section) => section.id),
      ['sec-1', 'sec-2'],
    )
    assert.deepEqual(
      value.sections.map((section) => section.category),
      ['frame', 'frame'],
    )
    assert.deepEqual(value.materials.map((material) => material.id), ['mat-1'])
  }

  const loads = await call(harness, 'struct.list_loads')
  assert.equal(loads.ok, true)
  if (loads.ok) {
    const value = loads.value as {
      patterns: readonly { id: number; loads: readonly { index: number; kind: string }[] }[]
    }
    assert.equal(value.patterns[0]?.id, 10)
    assert.deepEqual(value.patterns[0]?.loads, [{ index: 0, kind: 'line', load: { kind: 'line', member: 1, direction: 'local-v', q: -30000 } }])
  }
  assert.equal(undoSteps(harness), 0, '只读工具不记历史')
})

/* ────────────────────────────── 构件编辑 ────────────────────────────── */

test('update_member：改截面 + 细分 + 释放，恰好记 1 步，撤销恢复原值、重做再改回', async () => {
  const harness = createHarness()
  const before = harness.documentChangedCount()

  const result = await call(harness, 'struct.update_member', {
    id: 1,
    member: { sectionId: 'sec-2', segments: 4, releases: { j: ['rv', 'rw'] } },
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (result.ok) {
    assert.equal(result.value['changed'], 1)
    assert.equal(result.value['recorded'], true)
    assert.equal(result.value['canUndo'], true)
    assert.deepEqual(result.value['ids'], [1])
    assert.deepEqual([...((result.value['fields'] as readonly string[]) ?? [])].sort(), [
      'releases',
      'sectionId',
      'segments',
    ])
  }
  assert.equal(sectionOf(harness, 1), 'sec-2')
  const edited = harness.workbench.document().members.find((member) => member.id === 1)
  assert.equal(edited?.segments, 4)
  assert.deepEqual(edited?.releases, { j: ['rv', 'rw'] })
  assert.equal(undoSteps(harness), 1, '一次工具调用 = 一步历史')
  assert.ok(harness.documentChangedCount() > before, '工具编辑必须发 document-changed')

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true, undone.ok ? '' : undone.error)
  if (undone.ok) {
    // 标签复用 `describeOperation` 的单字段优先级：补丁里 segments 最具体。
    assert.equal(undone.value['label'], '修改构件 B1（#1）的细分段数')
    assert.equal(undone.value['members'], 2)
    assert.equal(undone.value['canRedo'], true)
  }
  assert.equal(sectionOf(harness, 1), 'sec-1')
  assert.equal(undoSteps(harness), 0)

  const redone = await call(harness, 'struct.redo')
  assert.equal(redone.ok, true, redone.ok ? '' : redone.error)
  assert.equal(sectionOf(harness, 1), 'sec-2')
  assert.equal(undoSteps(harness), 1)
})

test('update_members：同一补丁批量改，1 步历史，撤销一次全部回退', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.update_members', {
    ids: [1, 2],
    member: { sectionId: 'sec-2' },
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (result.ok) {
    assert.equal(result.value['changed'], 2)
    assert.equal(result.value['recorded'], true)
    assert.deepEqual(result.value['ids'], [1, 2])
  }
  assert.equal(sectionOf(harness, 1), 'sec-2')
  assert.equal(sectionOf(harness, 2), 'sec-2')
  assert.equal(undoSteps(harness), 1, '批量也是一步')

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true)
  assert.equal(sectionOf(harness, 1), 'sec-1')
  assert.equal(sectionOf(harness, 2), 'sec-1')
})

test('update_members：批内一根不存在 → 整批拒绝、不写、不记步', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.update_members', {
    ids: [1, 999],
    member: { sectionId: 'sec-2' },
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /999/)
  assert.equal(sectionOf(harness, 1), 'sec-1', '失败不能留下半套修改')
  assert.equal(undoSteps(harness), 0)
})

test('delete_members：缺省自动修正引用；cascade:false 才拒绝；批量一步历史', async () => {
  const harness = createHarness()
  const rejected = await call(harness, 'struct.delete_members', { ids: [1], cascade: false })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.match(rejected.error, /引用|荷载/)
  assert.equal(harness.workbench.document().members.length, 2)
  assert.equal(undoSteps(harness), 0)

  // 缺省 = 自动修正（本次行为变更）：构件与引用它的荷载行一起删，响应带 cascaded。
  const removed = await call(harness, 'struct.delete_members', { ids: [1, 2] })
  assert.equal(removed.ok, true, removed.ok ? '' : removed.error)
  if (removed.ok) {
    assert.equal(removed.value['changed'], 2)
    assert.equal(removed.value['recorded'], true)
    const cascaded = removed.value['cascaded'] as
      | { patternLoads: number; timeSeriesLoads: number; groups: number; rigidLinks: number }
      | undefined
    assert.equal(cascaded?.patternLoads, 1, '响应必须列出顺带删除的荷载行')
  }
  assert.equal(harness.workbench.document().members.length, 0)
  // 样式里引用构件 1 的荷载行也随自动修正删除。
  assert.deepEqual(harness.workbench.document().patterns[0]?.loads, [])
  assert.equal(undoSteps(harness), 1)

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true)
  assert.equal(harness.workbench.document().members.length, 2)
})

test('delete_joints：批量删节点 = 一步历史；缺省自动修正刚性连接 / 节点荷载并给 cascaded', async () => {
  const harness = createHarness()

  const first = await call(harness, 'struct.add_joint', { point: [10, 0, 0] })
  const second = await call(harness, 'struct.add_joint', { point: [12, 0, 0] })
  assert.equal(first.ok, true, first.ok ? '' : first.error)
  assert.equal(second.ok, true, second.ok ? '' : second.error)
  if (!first.ok || !second.ok) return
  const firstId = Number(first.value['id'])
  const secondId = Number(second.value['id'])

  // 节点荷载的入口守卫要求锚点是构件端点：先用一根临时构件把两个节点接上
  // （写节点荷载），再删构件——荷载留在 joint 上，正是删节点要自动修正的场景。
  const temporary = await call(harness, 'struct.add_member', {
    member: {
      kind: 'frame',
      points: [
        [10, 0, 0],
        [12, 0, 0],
      ],
      sectionId: 'sec-1',
    },
  })
  assert.equal(temporary.ok, true, temporary.ok ? '' : temporary.error)
  if (!temporary.ok) return
  const temporaryMemberId = Number(temporary.value['id'])

  const link = await call(harness, 'struct.add_rigid_link', {
    rigidLink: { masterJoint: firstId, slaveJoint: secondId, dofs: 7 },
  })
  assert.equal(link.ok, true, link.ok ? '' : link.error)
  const load = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: { kind: 'nodal', joint: firstId, components: { fz: -1000 } },
  })
  assert.equal(load.ok, true, load.ok ? '' : load.error)
  const removedMember = await call(harness, 'struct.delete_members', { ids: [temporaryMemberId] })
  assert.equal(removedMember.ok, true, removedMember.ok ? '' : removedMember.error)
  const stepsBeforeDelete = undoSteps(harness)

  const removed = await call(harness, 'struct.delete_joints', { joints: [firstId, secondId] })
  assert.equal(removed.ok, true, removed.ok ? '' : removed.error)
  if (!removed.ok) return
  assert.equal(removed.value['changed'], 2)
  assert.equal(removed.value['recorded'], true)
  const cascaded = removed.value['cascaded'] as
    | { patternLoads: number; timeSeriesLoads: number; groups: number; rigidLinks: number; notes: readonly string[] }
    | undefined
  assert.equal(cascaded?.patternLoads, 1, '锚在节点上的节点荷载行随节点删除')
  assert.equal(cascaded?.rigidLinks, 1, '一端不存在的刚性连接整条删除')
  assert.ok((cascaded?.notes.length ?? 0) >= 1, 'notes 说明删了哪条刚性连接')

  const document = harness.workbench.document()
  assert.equal(document.joints.some((joint) => joint.id === firstId || joint.id === secondId), false)
  assert.equal(document.rigidLinks?.length ?? 0, 0)
  assert.deepEqual(document.patterns[0]?.loads.map((entry) => entry.kind), ['line'], '只剩原夹具的线荷载')
  assert.equal(undoSteps(harness), stepsBeforeDelete + 1, '两个节点 + 引用修正 = 一步撤销')

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true, undone.ok ? '' : undone.error)
  const restored = harness.workbench.document()
  assert.equal(restored.joints.some((joint) => joint.id === firstId), true)
  assert.equal(restored.rigidLinks?.length ?? 0, 1)
  assert.equal(undoSteps(harness), stepsBeforeDelete, '撤销删除这一步，前面建点 / 连接 / 荷载的历史仍在')
})

test('add_member：按端点/截面/材料新建 frame，1 步历史，undo 移除', async () => {
  const harness = createHarness()
  const created = await call(harness, 'struct.add_member', {
    member: {
      kind: 'frame',
      points: [
        [0, 8, 0],
        [6, 8, 0],
      ],
      sectionId: 'sec-1',
      name: 'B3',
    },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  let createdId = 0
  if (created.ok) {
    createdId = Number(created.value['id'])
    assert.ok(createdId > 2)
    assert.equal(created.value['recorded'], true)
  }
  assert.equal(harness.workbench.document().members.length, 3)
  assert.equal(undoSteps(harness), 1)

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true)
  assert.equal(harness.workbench.document().members.length, 2)
  assert.equal(
    harness.workbench.document().members.some((member) => member.id === createdId),
    false,
  )
})

/* ────────────────────────────── 复制 / 阵列 ────────────────────────────── */

test('copy_members：新 id、原件不动、荷载随副本复制，恰好记 1 步', async () => {
  const harness = createHarness()
  const before = harness.workbench.document()
  const stepsBefore = undoSteps(harness)

  const result = await call(harness, 'struct.copy_members', {
    memberIds: [1],
    dx: 0,
    dy: 2,
    dz: 0,
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (result.ok) {
    const counts = result.value.counts as {
      members: number
      loads: number
      supports: number
      skipped: number
    }
    assert.equal(counts.members, 1)
    assert.equal(counts.loads, 1, '引用构件 1 的线荷载复制到同一样式')
    assert.equal(counts.supports, 0)
    assert.equal(result.value.changed, 2, 'changed = 构件 + 荷载条目')
  }
  assert.equal(undoSteps(harness), stepsBefore + 1, '一次复制 = 一步历史')
  const after = harness.workbench.document()
  assert.equal(after.members.length, before.members.length + 1)
  // 原件逐位不动。
  assert.deepEqual(after.members[0], before.members[0])
  const copy = after.members.find((member) => member.id === 11)
  assert.ok(copy !== undefined, '副本拿文档 nextId（11）')
  assert.deepEqual(memberPointsOf(after, 11), [
    [0, 2, 0],
    [6, 2, 0],
  ])
  assert.equal(copy.name, 'B1-副本')
  assert.equal(after.patterns[0]?.loads.length, 2)
  assert.equal(harness.documentChangedCount() > 0, true, '复制发 document-changed')

  // 撤销一步整体回退（含荷载与 nextId）。
  assert.equal(harness.session.historyState().undoLabel, '复制 1 个构件')
  // 模拟 HTTP 层撤销（与 /api/struct/undo 同一个函数）。
  const { undoRequest } = await import('./struct-undo.ts')
  assert.equal(undoRequest(harness.workbench, harness.session).ok, true)
  assert.equal(harness.workbench.document().members.length, before.members.length)
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 1)
})

test('copy_members：options 控制支座 / 荷载 / 编组；偏移非法时不给确认也不记步', async () => {
  const harness = createHarness()
  const stepsBefore = undoSteps(harness)

  const noLoads = await call(harness, 'struct.copy_members', {
    memberIds: [2],
    dx: 1,
    dy: 0,
    dz: 0,
    copyLoads: false,
  })
  assert.equal(noLoads.ok, true, noLoads.ok ? '' : noLoads.error)
  if (noLoads.ok) {
    assert.equal((noLoads.value.counts as { loads: number }).loads, 0)
  }
  assert.equal(undoSteps(harness), stepsBefore + 1)

  const emptyIds = await call(harness, 'struct.copy_members', {
    memberIds: [],
    dx: 1,
    dy: 0,
    dz: 0,
  })
  assert.equal(emptyIds.ok, false)
  if (!emptyIds.ok) assert.match(emptyIds.error, /memberIds 不能为空/)

  const nanOffset = await call(harness, 'struct.copy_members', {
    memberIds: [1],
    dx: Number.NaN,
    dy: 0,
    dz: 0,
  })
  assert.equal(nanOffset.ok, false)
  assert.equal(undoSteps(harness), stepsBefore + 1, '失败不记步')
})

test('copy_members：预览与执行同源（偏移 / 计数 / 一条命令一步撤销）', () => {
  const harness = createHarness()
  const tool = toolNamed(harness, 'struct.copy_members')
  const preview = tool.preview?.({ memberIds: [1], dx: 0, dy: 1, dz: 0 })
  assert.ok(preview !== undefined)
  assert.match(String(preview.changes?.map((change) => change.to).join(' ')), /新建 1 个构件/)
  assert.match(String(preview.impact ?? ''), /新建 1 个构件/)
  assert.match(String(preview.impact ?? ''), /一条命令 = 一步撤销/)
})

test('mirror_copy：新 id、原件不动、反射几何、荷载随副本复制，恰好记 1 步', async () => {
  const harness = createHarness()
  const before = harness.workbench.document()
  const stepsBefore = undoSteps(harness)
  const result = await call(harness, 'struct.mirror_copy', {
    memberIds: [1],
    plane: { point: [0, 0, 0], normal: [1, 0, 0] },
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (result.ok) {
    const counts = result.value.counts as {
      members: number
      loads: number
      supports: number
      asymmetricMembers: number
    }
    assert.equal(counts.members, 1)
    assert.equal(counts.supports, 0)
    assert.equal(counts.loads, 1, '引用构件 1 的线荷载复制到同一样式')
    assert.equal(counts.asymmetricMembers, 0, '矩形截面是双对称，不报 warning')
    assert.equal(result.value.changed, 2, 'changed = 构件 + 荷载条目')
  }
  assert.equal(undoSteps(harness), stepsBefore + 1, '一次镜像复制 = 一步历史')
  const after = harness.workbench.document()
  assert.equal(after.members.length, before.members.length + 1)
  assert.deepEqual(after.members[0], before.members[0], '原件逐位不动')
  const copy = after.members.find((member) => member.id === 11)
  assert.ok(copy !== undefined, '副本拿文档 nextId（11）')
  // 反射 + 交换 i/j：原件 (0,0,0)–(6,0,0) → 副本 i/j 交换 → (−6,0,0)–(0,0,0)。
  assert.deepEqual(memberPointsOf(after, 11), [
    [-6, 0, 0],
    [0, 0, 0],
  ])
  assert.equal(copy.name, 'B1-副本')
  assert.equal(harness.documentChangedCount() > 0, true, '镜像复制发 document-changed')
  assert.equal(harness.session.historyState().undoLabel, '镜像复制 1 个构件')

  const { undoRequest } = await import('./struct-undo.ts')
  assert.equal(undoRequest(harness.workbench, harness.session).ok, true)
  assert.equal(harness.workbench.document().members.length, before.members.length)
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 1)
})

test('mirror_copy：空 memberIds / 零法向 / 实体拒绝都给可操作错误且不记步', async () => {
  const harness = createHarness()
  const stepsBefore = undoSteps(harness)

  const emptyIds = await call(harness, 'struct.mirror_copy', {
    memberIds: [],
    plane: { point: [0, 0, 0], normal: [1, 0, 0] },
  })
  assert.equal(emptyIds.ok, false)
  if (!emptyIds.ok) assert.match(emptyIds.error, /memberIds 不能为空/)

  const zeroNormal = await call(harness, 'struct.mirror_copy', {
    memberIds: [1],
    plane: { point: [0, 0, 0], normal: [0, 0, 0] },
  })
  assert.equal(zeroNormal.ok, false)
  if (!zeroNormal.ok) assert.match(zeroNormal.error, /零向量/)

  const badPoint = await call(harness, 'struct.mirror_copy', {
    memberIds: [1],
    plane: { point: [0, 0], normal: [1, 0, 0] },
  })
  assert.equal(badPoint.ok, false)
  if (!badPoint.ok) assert.match(badPoint.error, /plane\.point|3 个数/)

  assert.equal(undoSteps(harness), stepsBefore, '失败不记步')
})

test('mirror_copy：预览写明镜像平面 / 计数 / 一条命令一步撤销', () => {
  const harness = createHarness()
  const tool = toolNamed(harness, 'struct.mirror_copy')
  const preview = tool.preview?.({
    memberIds: [1],
    plane: { point: [0, 0, 0], normal: [0, 0, 1] },
  })
  assert.ok(preview !== undefined)
  const text = preview.changes?.map((change) => `${change.field}：${String(change.to)}`).join(' ')
  assert.match(String(text), /镜像平面/)
  assert.match(String(text), /法向 \[0, 0, 1\]/)
  assert.match(String(preview.impact ?? ''), /新建 1 个构件/)
  assert.match(String(preview.impact ?? ''), /一条命令 = 一步撤销/)
})

test('array_members：线性 3 份副本 = 一步历史，count 不含原件', async () => {
  const harness = createHarness()
  const before = harness.workbench.document()
  const stepsBefore = undoSteps(harness)

  const result = await call(harness, 'struct.array_members', {
    memberIds: [1],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 2,
    count: 3,
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (result.ok) {
    const counts = result.value.counts as {
      copies: number
      members: number
      loads: number
    }
    assert.equal(counts.copies, 3)
    assert.equal(counts.members, 3)
    assert.equal(counts.loads, 3, '每份副本各复制 1 条荷载')
  }
  assert.equal(undoSteps(harness), stepsBefore + 1, '整批一条命令')
  assert.equal(harness.workbench.document().members.length, before.members.length + 3)
  assert.equal(harness.session.historyState().undoLabel, '线性阵列 3 个副本')

  const { undoRequest } = await import('./struct-undo.ts')
  assert.equal(undoRequest(harness.workbench, harness.session).ok, true)
  assert.equal(harness.workbench.document().members.length, before.members.length, '一次撤销回退整批')
})

test('array_members：圆形总角度 / 上限 200 / 空选择都给可操作错误，不记步', async () => {
  const harness = createHarness()
  const stepsBefore = undoSteps(harness)

  const circular = await call(harness, 'struct.array_members', {
    memberIds: [1],
    kind: 'circular',
    center: [0, 0, 0],
    axis: [0, 0, 1],
    totalAngle: 90,
    count: 3,
    copyLoads: false,
  })
  assert.equal(circular.ok, true, circular.ok ? '' : circular.error)
  if (circular.ok) {
    const counts = circular.value.counts as { copies: number; members: number }
    assert.equal(counts.copies, 3)
    assert.equal(counts.members, 3)
  }
  assert.equal(undoSteps(harness), stepsBefore + 1)
  assert.equal(harness.session.historyState().undoLabel, '圆形阵列 3 个副本')

  const tooMany = await call(harness, 'struct.array_members', {
    memberIds: [1],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 1,
    count: 201,
  })
  assert.equal(tooMany.ok, false)
  if (!tooMany.ok) assert.match(tooMany.error, /上限 200/)

  const zeroSpacing = await call(harness, 'struct.array_members', {
    memberIds: [1],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 0,
    count: 2,
  })
  assert.equal(zeroSpacing.ok, false)
  if (!zeroSpacing.ok) assert.match(zeroSpacing.error, /spacing 不能是 0|不能是 0/)

  const emptyIds = await call(harness, 'struct.array_members', {
    memberIds: [],
    kind: 'linear',
    count: 2,
  })
  assert.equal(emptyIds.ok, false)
  if (!emptyIds.ok) assert.match(emptyIds.error, /memberIds 不能为空/)
  assert.equal(undoSteps(harness), stepsBefore + 1, '拒绝的阵列不记步')
})

test('array_members：预览写明"count 不含原件"与整批一步撤销', () => {
  const harness = createHarness()
  const tool = toolNamed(harness, 'struct.array_members')
  const preview = tool.preview?.({
    memberIds: [1],
    kind: 'circular',
    center: [0, 0, 0],
    axis: [0, 0, 1],
    totalAngle: 360,
    count: 4,
  })
  assert.ok(preview !== undefined)
  const changes = preview.changes?.map((change) => `${change.field}：${change.to}`).join(' ') ?? ''
  assert.match(changes, /4 份（不含原件）/)
  assert.match(String(preview.impact ?? ''), /将生成 4 份副本/)
  assert.match(String(preview.impact ?? ''), /整批一条命令 = 一步撤销/)
})

/* ────────────────────────────── 荷载编辑 ────────────────────────────── */

test('add_load：追加到指定样式，1 步历史；remove_load 按 pattern+index 删除并可撤销', async () => {
  const harness = createHarness()
  const added = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: { kind: 'line', member: 2, direction: 'local-v', q: -5000 },
  })
  assert.equal(added.ok, true, added.ok ? '' : added.error)
  if (added.ok) {
    assert.equal(added.value['patternId'], 10)
    assert.equal(added.value['loadIndex'], 1, '追加在末尾')
    assert.equal(added.value['kind'], 'line')
    assert.equal(added.value['recorded'], true)
  }
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 2)
  assert.equal(undoSteps(harness), 1)

  const removed = await call(harness, 'struct.remove_load', { patternId: 10, loadIndex: 0 })
  assert.equal(removed.ok, true, removed.ok ? '' : removed.error)
  if (removed.ok) {
    assert.equal(removed.value['kind'], 'line')
    assert.equal(removed.value['recorded'], true)
  }
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 1)
  assert.equal(undoSteps(harness), 2, 'add 与 remove 各一步')

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true)
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 2)
  assert.deepEqual(harness.workbench.document().patterns[0]?.loads[0], {
    kind: 'line',
    member: 1,
    direction: 'local-v',
    q: -30000,
  })
})

test('add_load：load schema 的 direction enum 含 gravity，说明 q>0 向下', () => {
  const direction = LOAD_PARAM.properties.direction
  assert.ok(direction !== undefined)
  assert.ok(direction.enum.includes('gravity'), 'gravity 必须进 AI 参数 enum')
  const enumValues = direction.enum as readonly string[]
  for (const value of ['local-u', 'local-v', 'local-w', 'global-X', 'global-Y', 'global-Z']) {
    assert.ok(enumValues.includes(value), `${value} 不能被丢掉`)
  }
  assert.match(LOAD_PARAM.description, /q > 0 向下/)
  assert.match(LOAD_PARAM.description, /不是别名/)
  // P286 边界：竖杆 / 斜杆不再拒绝，轴向按等效端节点力；面荷载完整三维投影。
  assert.match(LOAD_PARAM.description, /等效端节点力/)
  assert.match(LOAD_PARAM.description, /equivalentLoads/)
  assert.match(LOAD_PARAM.description, /完整投影/)
  assert.match(LOAD_PARAM.description, /plate 仍拒绝面内/)
})

test('add_load：ignored 参数在 AI schema 中可见，仅温度 / 应变荷载使用', () => {
  const ignored = LOAD_PARAM.properties.ignored
  assert.ok(ignored !== undefined, 'ignored 字段要能写给 AI')
  assert.equal(ignored.type, 'boolean')
  assert.match(ignored.description, /temperature/)
  assert.match(ignored.description, /strain/)
  assert.match(ignored.description, /设计/)
  assert.match(LOAD_PARAM.description, /ignored=true/)
})

test('add_load：gravity 线荷载 / 结点重力写入文档，方向与 q 原样保留', async () => {
  const harness = createHarness()
  const line = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: { kind: 'line', member: 1, direction: 'gravity', q: 10_000 },
  })
  assert.equal(line.ok, true, line.ok ? '' : line.error)
  if (line.ok) assert.equal(line.value['kind'], 'line')

  // 节点荷载只接受 joint（ADR-0057：它没有位置概念）。
  const member2Joint = harness.workbench
    .document()
    .members.find((member) => member.id === 2)?.joints[0]
  assert.notEqual(member2Joint, undefined)
  const nodal = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: { kind: 'nodal', joint: member2Joint, direction: 'gravity', q: 5000 },
  })
  assert.equal(nodal.ok, true, nodal.ok ? '' : nodal.error)

  const document = harness.workbench.document()
  const loads = document.patterns[0]?.loads ?? []
  assert.deepEqual(loads.at(-2), { kind: 'line', member: 1, direction: 'gravity', q: 10_000 })
  assert.deepEqual(loads.at(-1), {
    kind: 'nodal',
    joint: member2Joint,
    direction: 'gravity',
    q: 5000,
  })
  assert.equal(undoSteps(harness), 2, '两次 add 各一步历史')
})

test('add_load：节点荷载 / 强制位移带 member / end / at / position 被显式拒绝', async () => {
  const harness = createHarness()
  const stepsBefore = undoSteps(harness)
  for (const load of [
    { kind: 'nodal', member: 2, end: 'i', direction: 'gravity', q: 5000 },
    { kind: 'nodal', member: 2, at: 0.5, components: { fz: -1 } },
    { kind: 'displacement', member: 2, end: 'j', components: { ux: 0.01 } },
    { kind: 'displacement', position: 0.25, components: { ux: 0.01 } },
  ]) {
    const rejected = await call(harness, 'struct.add_load', { patternId: 10, load })
    assert.equal(rejected.ok, false, `${load.kind} 带位置字段必须拒绝`)
    if (!rejected.ok) assert.match(rejected.error, /没有位置概念/)
  }
  // 只给 joint 而完全不给位置字段时正常写入。
  const joint = harness.workbench.document().members[0]?.joints[0]
  assert.notEqual(joint, undefined)
  const ok = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: { kind: 'nodal', joint, components: { fz: -1 } },
  })
  assert.equal(ok.ok, true, ok.ok ? '' : ok.error)
  assert.equal(undoSteps(harness), stepsBefore + 1)
  assert.equal(harness.workbench.document().patterns[0]?.loads.at(-1)?.kind, 'nodal')
})

test('add_load：目标构件不存在 → 领域失败、不写、不记步', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: { kind: 'line', member: 999, direction: 'local-v', q: -1 },
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /999|构件/)
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 1)
  assert.equal(undoSteps(harness), 0)
})

test('面荷载 transfer：LOAD_PARAM 声明 target / distribution 枚举并说明 auto 仅旧文档兼容', () => {
  const transfer = LOAD_PARAM.properties.transfer
  assert.ok(transfer !== undefined, 'load 参数必须声明 transfer')
  assert.deepEqual(transfer.properties.target.enum, ['shell', 'frames', 'joints'])
  assert.deepEqual(transfer.properties.distribution.enum, ['one-way', 'two-way', 'auto'])
  assert.match(transfer.description, /旧文档默认/)
  assert.match(LOAD_PARAM.description, /transfer/)
  assert.match(LOAD_PARAM.description, /只导荷虚面/)
  assert.match(LOAD_PARAM.description, /auto 只用于旧文档兼容/)
})

test('面荷载 transfer：add_load 写显式导荷；update_load 补丁改分布、clear 清回旧默认', async () => {
  const harness = createHarness(aiSurfaceDocument())
  const created = await call(harness, 'struct.add_surface_member', {
    points: AI_SURFACE_QUAD,
    surfaceSectionId: 'sec-11',
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  if (!created.ok) return
  const memberId = Number(created.value['id'])

  const added = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: {
      kind: 'surface',
      member: memberId,
      direction: 'gravity',
      q: -10_000,
      transfer: { target: 'frames', distribution: 'one-way' },
    },
  })
  assert.equal(added.ok, true, added.ok ? '' : added.error)
  if (!added.ok) return
  const loadIndex = Number(added.value['loadIndex'])
  assert.equal(loadIndex, 1, '追加在既有线荷载之后')
  assert.deepEqual(harness.workbench.document().patterns[0]?.loads[loadIndex], {
    kind: 'surface',
    member: memberId,
    direction: 'gravity',
    q: -10_000,
    transfer: { target: 'frames', distribution: 'one-way' },
  })
  const stepsAfterAdd = undoSteps(harness)

  const updated = await call(harness, 'struct.update_load', {
    patternId: 10,
    loadIndex,
    load: { transfer: { target: 'frames', distribution: 'two-way' } },
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error)
  assert.deepEqual(harness.workbench.document().patterns[0]?.loads[loadIndex], {
    kind: 'surface',
    member: memberId,
    direction: 'gravity',
    q: -10_000,
    transfer: { target: 'frames', distribution: 'two-way' },
  })
  assert.equal(undoSteps(harness), stepsAfterAdd + 1, '一次 update = 一步历史')

  const cleared = await call(harness, 'struct.update_load', {
    patternId: 10,
    loadIndex,
    load: {},
    clear: ['transfer'],
  })
  assert.equal(cleared.ok, true, cleared.ok ? '' : cleared.error)
  assert.deepEqual(harness.workbench.document().patterns[0]?.loads[loadIndex], {
    kind: 'surface',
    member: memberId,
    direction: 'gravity',
    q: -10_000,
  })
})

test('面荷载 transfer：只导荷虚面 target=shell 被拒绝；update_load 不能改 kind', async () => {
  const harness = createHarness(aiSurfaceDocument())
  const created = await call(harness, 'struct.add_surface_member', {
    points: AI_SURFACE_QUAD,
    surfaceSectionId: 'sec-11',
    surface: { behavior: 'none' },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  if (!created.ok) return
  const memberId = Number(created.value['id'])
  const stepsBefore = undoSteps(harness)
  const rejected = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: {
      kind: 'surface',
      member: memberId,
      direction: 'gravity',
      q: -10_000,
      transfer: { target: 'shell' },
    },
  })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.match(rejected.error, /只导荷|shell|transfer/)
  assert.equal(undoSteps(harness), stepsBefore, '拒绝不记步')
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 1, '没有写入')

  const changeKind = await call(harness, 'struct.update_load', {
    patternId: 10,
    loadIndex: 0,
    load: { kind: 'surface' },
  })
  assert.equal(changeKind.ok, false)
  if (!changeKind.ok) assert.match(changeKind.error, /kind|不可/)
})

test('ignored：纯弯板应变加 ignored 可写；取消忽略后重新被拒绝', async () => {
  const harness = createHarness(aiSurfaceDocument())
  const created = await call(harness, 'struct.add_surface_member', {
    points: AI_SURFACE_QUAD,
    surfaceSectionId: 'sec-11',
    surface: { behavior: 'plate' },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  if (!created.ok) return
  const memberId = Number(created.value['id'])

  const rejected = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: { kind: 'strain', member: memberId, eps: [1e-3, 0, 0] },
  })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.match(rejected.error, /纯弯板/)

  const added = await call(harness, 'struct.add_load', {
    patternId: 10,
    load: { kind: 'strain', member: memberId, eps: [1e-3, 0, 0], ignored: true },
  })
  assert.equal(added.ok, true, added.ok ? '' : added.error)
  if (!added.ok) return
  const loadIndex = Number(added.value['loadIndex'])
  const stored = harness.workbench.document().patterns[0]?.loads[loadIndex]
  assert.equal(stored?.kind, 'strain')
  if (stored?.kind === 'strain') assert.equal(stored.ignored, true)

  const cleared = await call(harness, 'struct.update_load', {
    patternId: 10,
    loadIndex,
    load: {},
    clear: ['ignored'],
  })
  assert.equal(cleared.ok, false, '取消忽略后纯弯板应变必须重新被 store 拒绝')
  if (!cleared.ok) assert.match(cleared.error, /纯弯板/)
})

test('add_span_point_load：跨内集中力自动打断，打断 + 荷载一步撤销', async () => {
  const harness = createHarness()
  const before = harness.workbench.document()
  const result = await call(harness, 'struct.add_span_point_load', {
    patternId: 10,
    memberIds: [1],
    at: 0.5,
    components: { fz: -20_000 },
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  const after = harness.workbench.document()
  if (result.ok) {
    assert.equal(result.value['applied'], 1)
    assert.equal(result.value['split'], 1)
    assert.equal(result.value['created'], 1)
    assert.equal(result.value['recorded'], true)
    const newMemberIds = result.value['newMemberIds'] as number[]
    assert.equal(newMemberIds.length, 1)
    assert.equal(after.members.length, before.members.length + 1)
    const splitMember = after.members.find((member) => member.id === newMemberIds[0])
    assert.deepEqual(splitMember === undefined ? undefined : memberPointsOf(after, splitMember.id)?.[0], [3, 0, 0])
  }
  // 打断点节点荷载：v7 锚在新建的 joint 上（打断段共享该结点）。
  const splitNewMember = after.members.find(
    (member) => member.id === (result.ok ? (result.value['newMemberIds'] as number[])[0] : undefined),
  )
  assert.ok(splitNewMember !== undefined)
  assert.deepEqual(after.patterns[0]?.loads.at(-1), {
    kind: 'nodal',
    joint: splitNewMember.joints[0],
    components: { fz: -20_000 },
  })
  assert.equal(undoSteps(harness), 1, '打断 + 荷载只记 1 步')

  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true)
  assert.equal(harness.workbench.document().members.length, before.members.length)
  assert.equal(harness.workbench.document().patterns[0]?.loads.length, 1)
})

test('add_span_point_load：端点位置不打断；replace / 空分量 / 变截面显式拒绝', async () => {
  const harness = createHarness()
  const endpoint = await call(harness, 'struct.add_span_point_load', {
    patternId: 10,
    memberIds: [1],
    at: 0,
    components: { fz: -1_000 },
  })
  assert.equal(endpoint.ok, true, endpoint.ok ? '' : endpoint.error)
  assert.equal(harness.workbench.document().members.length, 2, '端点不打断')
  if (endpoint.ok) assert.equal(endpoint.value['split'], 0)

  const steps = undoSteps(harness)
  const empty = await call(harness, 'struct.add_span_point_load', {
    patternId: 10,
    memberIds: [1],
    at: 0.5,
    components: { fz: 0 },
  })
  assert.equal(empty.ok, false)
  assert.equal(undoSteps(harness), steps, '失败不记步')
})

/* ────────────────────────────── 失败 / 无变化 / 锁定 ────────────────────────────── */

test('update_member：不支持的字段显式拒绝，不写、不记步', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.update_member', {
    id: 1,
    member: { sectionId: 'sec-2', taper: { i: 0.5 } },
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /taper/)
  assert.equal(sectionOf(harness, 1), 'sec-1')
  assert.equal(undoSteps(harness), 0)
})

test('update_member / update_members：kind 不可修改 → 专用错误（提示删后重建）', async () => {
  const harness = createHarness()
  const single = await call(harness, 'struct.update_member', {
    id: 1,
    member: { kind: 'surface' },
  })
  assert.equal(single.ok, false)
  if (!single.ok) assert.match(single.error, /构件种类（kind）不可修改|删除该构件后按新种类重建/)
  const batch = await call(harness, 'struct.update_members', {
    ids: [1, 2],
    member: { kind: 'frame' },
  })
  assert.equal(batch.ok, false)
  if (!batch.ok) assert.match(batch.error, /构件种类（kind）不可修改|删除该构件后按新种类重建/)
  assert.equal(undoSteps(harness), 0, '被拒绝的 kind 变更不记步')
})

test('update_member：改成原值（无变化）不记步', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.update_member', {
    id: 1,
    member: { sectionId: 'sec-1' },
  })
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.value['recorded'], false)
    assert.equal(result.value['changed'], 0)
  }
  assert.equal(undoSteps(harness), 0, '文档逐字节没变就不该占一步历史')
})

test('参数校验：缺少 id / ids 为空 → 失败且不记步（runTool 的 issues 可读）', async () => {
  const harness = createHarness()
  const missing = await call(harness, 'struct.update_member', { member: { sectionId: 'sec-2' } })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.ok((missing.issues ?? []).some((issue) => issue.includes('id')))
  const empty = await call(harness, 'struct.update_members', { ids: [], member: { beta: 0.1 } })
  assert.equal(empty.ok, false)
  assert.equal(undoSteps(harness), 0)
})

test('锁定：服务端锁定时修改类工具 / undo 拒绝，只读仍可用，文档与历史都不变', async () => {
  const harness = createHarness()
  harness.session.setLocked(true)
  const edit = await call(harness, 'struct.update_member', { id: 1, member: { sectionId: 'sec-2' } })
  assert.equal(edit.ok, false)
  if (!edit.ok) assert.match(edit.error, /已锁定/)
  const undo = await call(harness, 'struct.undo')
  assert.equal(undo.ok, false)
  if (!undo.ok) assert.match(undo.error, /已锁定/)
  assert.equal(sectionOf(harness, 1), 'sec-1')
  assert.equal(undoSteps(harness), 0)

  const read = await call(harness, 'struct.list_loads')
  assert.equal(read.ok, true, '只读不受锁影响')

  harness.session.setLocked(false)
  const unlocked = await call(harness, 'struct.update_member', { id: 1, member: { sectionId: 'sec-2' } })
  assert.equal(unlocked.ok, true)
  assert.equal(sectionOf(harness, 1), 'sec-2')
})

test('undo / redo：没有可撤销 / 可重做的一步时给出可操作失败，不改文档', async () => {
  const harness = createHarness()
  const undo = await call(harness, 'struct.undo')
  assert.equal(undo.ok, false)
  if (!undo.ok) assert.match(undo.error, /没有可撤销/)
  const redo = await call(harness, 'struct.redo')
  assert.equal(redo.ok, false)
  if (!redo.ok) assert.match(redo.error, /没有可重做/)
})

test('历史共享：工具编辑后 DocumentSession.undoLabel 与 HTTP 撤销读到的是同一步', async () => {
  const harness = createHarness()
  await call(harness, 'struct.update_member', { id: 1, member: { name: 'AI 改名' } })
  assert.equal(harness.session.historyState().undoLabel, '修改构件 B1（#1）的名称')
  // 模拟 HTTP 层撤销：直接调用 `undoRequest`（与 `/api/struct/undo` 同一个函数）。
  const { undoRequest } = await import('./struct-undo.ts')
  const attempt = undoRequest(harness.workbench, harness.session)
  assert.equal(attempt.ok, true)
  if (attempt.ok) assert.equal(attempt.label, '修改构件 B1（#1）的名称')
  assert.equal(harness.workbench.document().members[0]?.name, 'B1')
})

/* ────────────────────── 几何移动工具（P7.5） ────────────────────── */

test('工具 schema：move_joint / translate_members / list_joints 的必填参数与影响面正确', () => {
  const harness = createHarness()
  const move = toolNamed(harness, 'struct.move_joint')
  const translate = toolNamed(harness, 'struct.translate_members')
  const rotate = toolNamed(harness, 'struct.rotate_members')
  const list = toolNamed(harness, 'struct.list_joints')

  assert.equal(move.impact, 'reversible')
  assert.equal(translate.impact, 'reversible')
  assert.equal(list.impact, 'read')
  // 项目 schema 用属性上的 `required: true`：客户端按它拦空参调用。
  assert.equal(move.parameters['from']?.required, true)
  assert.equal(move.parameters['delta']?.required, true)
  assert.equal(translate.parameters['dx']?.required, true)
  assert.equal(translate.parameters['dy']?.required, true)
  assert.equal(translate.parameters['dz']?.required, true)
  assert.notEqual(translate.parameters['ids']?.required, true, 'ids 省略 = 整个模型')
  assert.match(move.description, /节点/)
  assert.match(move.description, /实体/)
  assert.match(move.description, /joint id/)
  assert.match(move.description, /struct\.list_joints/)
  assert.doesNotMatch(move.description, /坐标簇/)
  assert.doesNotMatch(move.description, /不是实体/)
  assert.doesNotMatch(move.description, /结点/)
  assert.match(translate.description, /整体平移/)
  assert.match(translate.description, /省略 ids/)
  // 旋转工具（P7.9）：轴与角度必填，pivot / mode 可选；描述写明单位、pivot 默认
  // 与"本轮不做镜像"。
  assert.equal(rotate.impact, 'reversible')
  assert.equal(rotate.parameters['axis']?.required, true)
  assert.equal(rotate.parameters['angle']?.required, true)
  assert.notEqual(rotate.parameters['pivot']?.required, true, 'pivot 省略 = 包围盒中心')
  assert.notEqual(rotate.parameters['mode']?.required, true)
  assert.match(rotate.description, /度/)
  assert.match(rotate.description, /包围盒中心/)
  assert.match(rotate.description, /镜像/)
  assert.match(rotate.description, /共享节点/)
  assert.doesNotMatch(rotate.description, /结点/)
  assert.notEqual(translate.parameters['mode']?.required, true, 'translate 的 mode 可选')
})

test('preview：translate_members 省略 ids 给出"将平移 N 个构件、…"的可读摘要', () => {
  const harness = createHarness()
  const preview = toolNamed(harness, 'struct.translate_members').preview?.({
    dx: 0,
    dy: 0,
    dz: 1,
  })
  assert.ok(preview)
  assert.equal(preview.target, '整个模型')
  assert.match(preview.impact ?? '', /2 个构件/)
  assert.match(preview.impact ?? '', /一步撤销/)
  assert.match(preview.impact ?? '', /过期/)
  assert.ok(preview.changes?.some((change) => change.field === '平移'))
})

test('preview：move_joint 给出节点坐标与受影响对象；不存在的节点明确警告', () => {
  const harness = createHarness()
  const tool = toolNamed(harness, 'struct.move_joint')
  const preview = tool.preview?.({ from: [0, 0, 0], delta: [0, 0, 1] })
  assert.ok(preview)
  assert.match(preview.target ?? '', /节点 #1 \(0, 0, 0\)/)
  assert.match(preview.impact ?? '', /1 个构件/)
  const missing = tool.preview?.({ from: [1, 2, 3], delta: [0, 0, 1] })
  assert.ok(missing)
  assert.match(missing.warning ?? '', /struct\.list_joints/)
})

test('list_joints：列出 joint id + 坐标 + 引用对象，分页与上限生效', async () => {
  const harness = createHarness()
  const all = await call(harness, 'struct.list_joints')
  assert.equal(all.ok, true, all.ok ? '' : all.error)
  if (!all.ok) return
  assert.equal(all.value['total'], 4, '两根梁共 4 个节点')
  assert.equal(all.value['returned'], 4)
  const joints = all.value['joints'] as Array<Record<string, unknown>>
  assert.equal(joints[0]?.['id'], 1, 'joint 是实体：必须返回持久 id')
  assert.deepEqual(joints[0]?.['coords'], [0, 0, 0])
  assert.equal('point' in (joints[0] ?? {}), false)
  const members = joints[0]?.['members'] as Array<Record<string, unknown>>
  assert.equal(members[0]?.['id'], 1)
  assert.deepEqual(members[0]?.['jointIndexes'], [0])
  assert.deepEqual(members[0]?.['ends'], ['i'])

  const page = await call(harness, 'struct.list_joints', { limit: 2, offset: 2 })
  assert.equal(page.ok, true, page.ok ? '' : page.error)
  if (!page.ok) return
  assert.equal(page.value['returned'], 2)
  assert.equal(page.value['offset'], 2)
  assert.equal((page.value['joints'] as unknown[]).length, 2)
})

test('list_joints：支座 / 结点荷载按 joint id 归到节点（AI 移动前能看到锚了什么）', async () => {
  const migrated = documentV8FromCoordinates(baseDocument()).document
  const withAnchors: ProjectDocumentV8 = {
    ...migrated,
    // ADR-0057：支座是结点属性，不是独立实体。
    joints: migrated.joints.map((joint) =>
      joint.id === 1 ? { ...joint, support: { preset: 'fixed' } } : joint,
    ),
    patterns: [
      {
        id: 10,
        name: '恒载',
        kind: 'dead',
        loads: [{ kind: 'nodal', joint: 2, components: { fz: -1000 } }],
      },
    ],
  }
  const harness = createHarness(withAnchors)
  const result = await call(harness, 'struct.list_joints')
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (!result.ok) return
  const joints = result.value['joints'] as Array<Record<string, unknown>>
  const start = joints.find((joint) => joint['id'] === 1)
  assert.ok(start)
  assert.deepEqual(start['coords'], [0, 0, 0])
  assert.equal((start['support'] as { preset?: unknown } | undefined)?.preset, 'fixed')
  const end = joints.find((joint) => joint['id'] === 2)
  assert.ok(end)
  assert.deepEqual(end['coords'], [6, 0, 0])
  assert.equal((end['nodalLoads'] as unknown[]).length, 1)
})

test('execute：translate_members dz=1 整体平移、一步撤销、结果过期', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.translate_members', { dx: 0, dy: 0, dz: 1 })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result))
  if (!result.ok) return
  assert.deepEqual(result.value['counts'], {
    members: 2,
    points: 4,
    links: 0,
    rigidLinks: 0,
    isolatedNodes: 0,
  })
  assert.equal(result.value['recorded'], true)
  assert.match(String(result.value['note']), /已记 1 步历史/)
  assert.equal(undoSteps(harness), 1)
  assert.equal(harness.session.historyState().undoLabel, '整体平移模型')
  const document = harness.workbench.document()
  assert.deepEqual(memberPointsOf(document, 1), [
    [0, 0, 1],
    [6, 0, 1],
  ])
  assert.deepEqual(memberPointsOf(document, 2), [
    [0, 4, 1],
    [6, 4, 1],
  ])
})

test('execute：move_joint 移动共享节点时同时改多根构件，历史标签可读', async () => {
  const document = baseDocument()
  const shared: DocumentV8CoordinateSource = {
    ...document,
    members: [
      document.members[0] as DocumentV8CoordinateSource['members'][number],
      {
        id: 2,
        kind: 'frame',
        name: 'B2',
        sectionId: SECTION_1.id,
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
    ],
    nextId: 11,
  }
  const harness = createHarness(shared)
  const result = await call(harness, 'struct.move_joint', {
    from: [6, 0, 0],
    delta: [0, 0, 1],
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (!result.ok) return
  assert.deepEqual(result.value['counts'], {
    members: 2,
    points: 2,
    links: 0,
    rigidLinks: 0,
    isolatedNodes: 0,
  })
  const moved = harness.workbench.document()
  assert.deepEqual(memberPointsOf(moved, 1)?.[1], [6, 0, 1])
  assert.deepEqual(memberPointsOf(moved, 2)?.[0], [6, 0, 1])
  assert.match(harness.session.historyState().undoLabel ?? '', /移动节点 \(6, 0, 0\)/)
})

test('execute：ids 只平移指定构件；空 ids / 未知节点 / 未知构件都显式失败', async () => {
  const harness = createHarness()
  const subset = await call(harness, 'struct.translate_members', {
    ids: [1],
    dx: 0,
    dy: 0,
    dz: 2,
  })
  assert.equal(subset.ok, true, subset.ok ? '' : subset.error)
  const document = harness.workbench.document()
  assert.deepEqual(memberPointsOf(document, 1), [
    [0, 0, 2],
    [6, 0, 2],
  ])
  assert.deepEqual(memberPointsOf(document, 2), [
    [0, 4, 0],
    [6, 4, 0],
  ])

  const empty = await call(harness, 'struct.translate_members', {
    ids: [],
    dx: 0,
    dy: 0,
    dz: 1,
  })
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.match(empty.error, /省略/)

  const missingJoint = await call(harness, 'struct.move_joint', {
    from: [9, 9, 9],
    delta: [0, 0, 1],
  })
  assert.equal(missingJoint.ok, false)
  if (!missingJoint.ok) assert.match(missingJoint.error, /struct\.list_joints/)

  const missingMember = await call(harness, 'struct.translate_members', {
    ids: [99],
    dx: 0,
    dy: 0,
    dz: 1,
  })
  assert.equal(missingMember.ok, false)
  if (!missingMember.ok) assert.match(missingMember.error, /不存在的构件 99/)
})

test('preview：rotate_members 给出角度 / 轴 / 旋转中心与拆开计数', () => {
  const harness = createHarness()
  const preview = toolNamed(harness, 'struct.rotate_members').preview?.({
    ids: [1],
    axis: [0, 0, 1],
    angle: 90,
  })
  assert.ok(preview)
  assert.equal(preview.target, '构件 #1')
  assert.ok(preview.changes?.some((change) => change.field === '角度' && change.to === '90°'))
  assert.ok(preview.changes?.some((change) => change.field === '旋转轴'))
  assert.ok(
    preview.changes?.some(
      (change) => change.field === '旋转中心' && /包围盒中心/.test(String(change.to ?? '')),
    ),
  )
  assert.match(preview.impact ?? '', /旋转 1 个构件/)
  assert.match(preview.impact ?? '', /一步撤销/)
  assert.match(preview.impact ?? '', /过期/)
})

test('execute：rotate_members 绕竖轴 90°（度），保长、1 步历史、标签可读', async () => {
  const harness = createHarness()
  const result = await call(harness, 'struct.rotate_members', {
    ids: [1],
    axis: [0, 0, 1],
    angle: 90,
    pivot: [0, 0, 0],
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result))
  if (!result.ok) return
  const counts = result.value['counts'] as Record<string, number>
  assert.equal(counts['members'], 1)
  assert.equal(counts['joints'], 1, '(0,0,0) 落在旋转轴上不动，只有远端改坐标')
  assert.equal(counts['splitNodes'], 0, '两根梁不共享节点，旋转不拆开任何节点')
  assert.equal(result.value['recorded'], true)
  assert.equal(undoSteps(harness), 1)
  assert.equal(harness.session.historyState().undoLabel, '旋转 1 个构件')
  const document = harness.workbench.document()
  // 绕 Z 轴 90°：(x,y) → (−y,x)；三角函数吸附到精确值，坐标里不出现 1e-16。
  assert.deepEqual(memberPointsOf(document, 1), [
    [0, 0, 0],
    [0, 6, 0],
  ])
  assert.deepEqual(memberPointsOf(document, 2), [
    [0, 4, 0],
    [6, 4, 0],
  ])
  const undone = await call(harness, 'struct.undo', {})
  assert.equal(undone.ok, true)
  assert.deepEqual(memberPointsOf(harness.workbench.document(), 1), [
    [0, 0, 0],
    [6, 0, 0],
  ])
})

test('rotate_members：空 ids / 零轴 / 不存在的构件 → 领域失败，不写不记步', async () => {
  const harness = createHarness()
  const before = harness.workbench.document()
  const empty = await call(harness, 'struct.rotate_members', {
    ids: [],
    axis: [0, 0, 1],
    angle: 90,
  })
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.match(empty.error, /省略/)

  const zeroAxis = await call(harness, 'struct.rotate_members', {
    axis: [0, 0, 0],
    angle: 90,
  })
  assert.equal(zeroAxis.ok, false)
  if (!zeroAxis.ok) assert.match(zeroAxis.error, /零向量/)

  const missing = await call(harness, 'struct.rotate_members', {
    ids: [99],
    axis: [0, 0, 1],
    angle: 90,
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.match(missing.error, /不存在的构件 99/)

  assert.equal(undoSteps(harness), 0, '失败的调用不占历史')
  assert.deepEqual(harness.workbench.document(), before)
})

/** 两根柱 + 一根梁共享 (0,0,4)：给"联动 / 拆开"两种语义用。 */
function sharedNodeDocument(): DocumentV8CoordinateSource {
  const document = baseDocument()
  return {
    ...document,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: SECTION_1.id,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'B1',
        sectionId: SECTION_1.id,
        points: [
          [0, 0, 4],
          [3, 0, 4],
        ],
      },
    ],
    patterns: [],
  }
}

test('translate_members + mode：不带 mode = 旧语义（只改这些构件，连接/锚点不动）', async () => {
  const harness = createHarness(sharedNodeDocument())
  const result = await call(harness, 'struct.translate_members', {
    ids: [2],
    dx: 0,
    dy: 0,
    dz: 1,
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (!result.ok) return
  const counts = result.value['counts'] as Record<string, number>
  assert.equal(counts['members'], 1)
  assert.equal(counts['joints'], undefined, '旧语义没有节点簇计数')
  assert.equal(harness.session.historyState().undoLabel, '平移 1 个构件')
  assert.deepEqual(memberPointsOf(harness.workbench.document(), 1), [
    [0, 0, 0],
    [0, 0, 4],
  ])
})

test('translate_members + mode=auto：只改选中对象并用拆开计数如实报告', async () => {
  const harness = createHarness(sharedNodeDocument())
  const result = await call(harness, 'struct.translate_members', {
    ids: [2],
    dx: 0,
    dy: 0,
    dz: 1,
    mode: 'auto',
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (!result.ok) return
  const counts = result.value['counts'] as Record<string, number>
  assert.equal(counts['members'], 1)
  assert.equal(counts['joints'], 2, '梁的两个端点坐标都变了')
  assert.equal(counts['splitNodes'], 1, '梁端从柱顶拆开')
  assert.equal(harness.session.historyState().undoLabel, '移动 1 个构件（拆开 1 节点）')
  assert.deepEqual(memberPointsOf(harness.workbench.document(), 2), [
    [0, 0, 5],
    [3, 0, 5],
  ])
  assert.deepEqual(memberPointsOf(harness.workbench.document(), 1), [
    [0, 0, 0],
    [0, 0, 4],
  ])
})

test('translate_members + mode=linked：共享坐标上的全部引用一起跟随（柱被拉长）', async () => {
  const harness = createHarness(sharedNodeDocument())
  const result = await call(harness, 'struct.translate_members', {
    ids: [2],
    dx: 0,
    dy: 0,
    dz: 1,
    mode: 'linked',
  })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  if (!result.ok) return
  const counts = result.value['counts'] as Record<string, number>
  assert.equal(counts['members'], 2)
  assert.equal(counts['splitNodes'], 0)
  assert.equal(harness.session.historyState().undoLabel, '移动 2 个构件')
  assert.deepEqual(memberPointsOf(harness.workbench.document(), 1), [
    [0, 0, 0],
    [0, 0, 5],
  ])
})

test('锁定：几何移动工具被拒，list_joints 只读仍可用', async () => {
  const harness = createHarness()
  harness.session.setLocked(true)
  const move = await call(harness, 'struct.move_joint', { from: [0, 0, 0], delta: [0, 0, 1] })
  assert.equal(move.ok, false)
  if (!move.ok) assert.match(move.error, /已锁定/)
  const list = await call(harness, 'struct.list_joints', { limit: 1 })
  assert.equal(list.ok, true)
  harness.session.setLocked(false)
})

/* ───────────────────── 面构件 AI 工具（add / update） ───────────────────── */

const AI_SURFACE_SECTION = surfaceSectionOf('sec-11', '板 150', 'mat-1', 0.15)
const AI_SURFACE_TRIANGLE = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 3, 0],
]
const AI_SURFACE_QUAD = [
  [0, 0, 3],
  [5, 0, 3],
  [5, 4, 3],
  [0, 4, 3],
]

function aiSurfaceDocument(): DocumentV8CoordinateSource {
  return { ...baseDocument(), nextId: 12, surfaceSections: [AI_SURFACE_SECTION] }
}

test('struct.add_surface_member：建三角面、一条 undo、get_member 返回 joints / surface', async () => {
  const harness = createHarness(aiSurfaceDocument())
  const beforeUndo = undoSteps(harness)
  const created = await call(harness, 'struct.add_surface_member', {
    points: AI_SURFACE_TRIANGLE,
    surfaceSectionId: 'sec-11',
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const value = created.value
  assert.equal(value.kind, 'surface')
  assert.equal(value.cornerCount, 3)
  assert.equal(value.triangle, true)
  assert.equal(value.recorded, true)
  assert.equal(value.canUndo, true)
  assert.equal(undoSteps(harness), beforeUndo + 1, '一次调用恰好一条历史')
  const id = Number(value.id)
  const member = harness.workbench.document().members.find((candidate) => candidate.id === id)
  assert.equal(member?.kind, 'surface')
  assert.equal(memberCornersOf(harness.workbench.document(), id)?.length, 3)
  assert.deepEqual(memberPointsOf(harness.workbench.document(), id), [
    [0, 0, 0],
    [4, 3, 0],
  ])
  assert.equal(harness.documentChangedCount() > 0, true, '工具编辑必须发 document-changed')

  const read = await call(harness, 'struct.get_member', { id })
  assert.equal(read.ok, true)
  if (!read.ok) return
  const readMember = read.value['member'] as Record<string, unknown>
  assert.equal((readMember['joints'] as unknown[]).length, 3)
  assert.deepEqual(
    (readMember['jointCoords'] as Array<{ coords: readonly number[] }>).map((joint) => joint.coords),
    AI_SURFACE_TRIANGLE,
  )
  assert.equal('corners' in readMember, false, 'v7 摘要不再返回 corners')
  assert.equal(readMember['surface'], undefined, '缺省 shell 不是文档字段')
})

test('struct.add_surface_member：三角面可建只导荷（surface.behavior=none）', async () => {
  const harness = createHarness(aiSurfaceDocument())
  const created = await call(harness, 'struct.add_surface_member', {
    points: AI_SURFACE_TRIANGLE,
    surfaceSectionId: 'sec-11',
    surface: { behavior: 'none' },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const id = Number(created.value.id)
  const member = harness.workbench.document().members.find((candidate) => candidate.id === id)
  assert.equal(member?.surface?.behavior, 'none')
  assert.equal(created.value.triangle, true)
  assert.equal(created.value.cornerCount, 3)
})

test('struct.add_surface_member：四角面 + plate；退化 / 非共面 / 错误截面零写入不记步', async () => {
  const harness = createHarness(aiSurfaceDocument())
  const created = await call(harness, 'struct.add_surface_member', {
    points: AI_SURFACE_QUAD,
    surfaceSectionId: 'sec-11',
    name: 'AI 楼板',
    surface: { behavior: 'plate' },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const id = Number(created.value.id)
  assert.equal(created.value.cornerCount, 4)
  assert.equal(created.value.triangle, false)
  const member = harness.workbench.document().members.find((candidate) => candidate.id === id)
  assert.equal(member?.surface?.behavior, 'plate')
  assert.equal(member?.name, 'AI 楼板')

  const before = harness.workbench.document()
  const beforeUndo = undoSteps(harness)
  for (const args of [
    { points: [[0, 0, 0], [4, 0, 0], [4, 0, 0]], surfaceSectionId: 'sec-11'},
    { points: [[0, 0, 0], [4, 0, 0], [4, 4, 1], [0, 4, 0]], surfaceSectionId: 'sec-11'},
    { points: AI_SURFACE_TRIANGLE, surfaceSectionId: 'sec-1'},
    { points: [[0, 0, 0], [1, 0, 0]], surfaceSectionId: 'sec-11'},
  ]) {
    const rejected = await call(harness, 'struct.add_surface_member', args)
    assert.equal(rejected.ok, false)
    assert.deepEqual(harness.workbench.document(), before, '失败零写入')
    assert.equal(undoSteps(harness), beforeUndo, '失败不记步')
  }
})

test('struct.update_surface_member：改截面 / 材料 / 名称 / 角点 / 面行为，一条 undo', async () => {
  const harness = createHarness(aiSurfaceDocument())
  const created = await call(harness, 'struct.add_surface_member', {
    points: AI_SURFACE_TRIANGLE,
    surfaceSectionId: 'sec-11',
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const id = Number(created.value.id)
  const beforeUndo = undoSteps(harness)
  const updated = await call(harness, 'struct.update_surface_member', {
    id,
    points: AI_SURFACE_QUAD,
    surfaceSectionId: 'sec-11',
    name: '改名面',
    surface: { behavior: 'membrane' },
  })
  assert.equal(updated.ok, true)
  if (!updated.ok) return
  assert.equal(updated.value.cornerCount, 4)
  assert.equal(updated.value.triangle, false)
  assert.equal(undoSteps(harness), beforeUndo + 1)
  const member = harness.workbench.document().members.find((candidate) => candidate.id === id)
  assert.equal(memberCornersOf(harness.workbench.document(), id)?.length, 4)
  assert.equal(member?.name, '改名面')
  assert.equal(member?.surface?.behavior, 'membrane')
  assert.deepEqual(memberPointsOf(harness.workbench.document(), id), [
    [0, 0, 3],
    [5, 4, 3],
  ])

  // 空补丁 / 不存在的 id / 退化角点都显式失败且不记步。
  const afterUndo = undoSteps(harness)
  const after = harness.workbench.document()
  for (const args of [
    { id },
    { id: 999, surfaceSectionId: 'sec-11' },
    { id, points: [[0, 0, 0], [1, 0, 0]] },
  ]) {
    const rejected = await call(harness, 'struct.update_surface_member', args)
    assert.equal(rejected.ok, false)
    assert.deepEqual(harness.workbench.document(), after)
    assert.equal(undoSteps(harness), afterUndo)
  }
})

test('struct.delete_members：删除面构件回归（一条 undo）', async () => {
  const harness = createHarness(aiSurfaceDocument())
  const created = await call(harness, 'struct.add_surface_member', {
    points: AI_SURFACE_TRIANGLE,
    surfaceSectionId: 'sec-11',
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const id = Number(created.value.id)
  const beforeUndo = undoSteps(harness)
  const removed = await call(harness, 'struct.delete_members', { ids: [id] })
  assert.equal(removed.ok, true)
  assert.equal(undoSteps(harness), beforeUndo + 1)
  assert.equal(
    harness.workbench.document().members.some((member) => member.id === id),
    false,
  )
  const undone = await call(harness, 'struct.undo')
  assert.equal(undone.ok, true)
  assert.equal(
    harness.workbench.document().members.some((member) => member.id === id),
    true,
  )
})

/* ───────────────────── 体块（solid）与索（cable）AI 工具（阶段 4） ───────────────────── */

const AI_SOLID_SECTION = {
  id: 'sec-21',
  name: '体块 C30',
  family: 'solid',
  materialId: 'mat-1',
} as const

const AI_CABLE_SECTION = {
  id: 'sec-22',
  name: '索 Φ15',
  family: 'cable',
  materialId: 'mat-1',
  area: 0.00014,
} as const

/** 4 顶点四面体 / 8 顶点六面体，顶点顺序按核右手法则（正体积）。 */
const AI_TET_VERTICES = [
  [10, 0, 0],
  [11, 0, 0],
  [10, 1, 0],
  [10, 0, 1],
]
const AI_HEX_VERTICES = [
  [0, 0, 5],
  [1, 0, 5],
  [1, 1, 5],
  [0, 1, 5],
  [0, 0, 6],
  [1, 0, 6],
  [1, 1, 6],
  [0, 1, 6],
]

function aiSolidCableDocument(): DocumentV8CoordinateSource {
  return {
    ...baseDocument(),
    nextId: 20,
    surfaceSections: [AI_SURFACE_SECTION],
    solidSections: [AI_SOLID_SECTION],
    cableSections: [AI_CABLE_SECTION],
  }
}

/** 用 `struct.add_joint` 逐点建节点，返回持久 joint id（失败直接抛）。 */
async function addJoints(harness: Harness, points: readonly (readonly number[])[]): Promise<number[]> {
  const ids: number[] = []
  for (const point of points) {
    const created = await call(harness, 'struct.add_joint', { point })
    assert.equal(created.ok, true, JSON.stringify(created))
    if (!created.ok) throw new Error('建点失败')
    ids.push(Number(created.value.id))
  }
  return ids
}

/** 构件引用 → 顶点坐标（顺序即 document.members[].joints 顺序）。 */
function memberVertexCoords(harness: Harness, memberId: number): readonly (readonly number[])[] {
  const document = harness.workbench.document()
  const member = document.members.find((candidate) => candidate.id === memberId)
  assert.ok(member !== undefined, `构件 ${memberId} 应该在文档里`)
  return member.joints.map((jointId) => {
    const joint = document.joints.find((candidate) => candidate.id === jointId)
    assert.ok(joint !== undefined, `joint ${jointId} 应该在文档里`)
    return joint.coords
  })
}

test('struct.add_solid_member：4 顶点 → tet4，派生成功且体积 / 弹性模量为有限数值', async () => {
  const harness = createHarness(aiSolidCableDocument())
  const joints = await addJoints(harness, AI_TET_VERTICES)
  const beforeUndo = undoSteps(harness)
  const created = await call(harness, 'struct.add_solid_member', {
    joints,
    solidSectionId: 'sec-21',
    name: 'AI 体块 tet',
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  assert.equal(created.value.kind, 'solid')
  assert.equal(created.value.vertexCount, 4)
  assert.equal(created.value.recorded, true)
  assert.deepEqual(created.value.joints, joints, '返回的 joints 顺序 = 输入顶点顺序')
  assert.equal(undoSteps(harness), beforeUndo + 1, '一次调用恰好一条历史')

  const id = Number((created.value.ids as readonly number[])[0])
  const member = harness.workbench.document().members.find((candidate) => candidate.id === id)
  assert.equal(member?.kind, 'solid')
  assert.equal(member?.sectionId, 'sec-21')
  assert.equal(member?.name, 'AI 体块 tet')
  assert.deepEqual(member?.joints, joints)
  assert.equal(Object.hasOwn(member as object, 'vertices'), false, 'v7 文档没有 vertices 字段（几何只在 joints 里）')

  // 派生：tet4 + 有限刚度；体积 = 1/6 m³（不是 NaN、也不为 0）。
  const derivation = harness.workbench.derivation()
  const element = derivation.model.elements.find((candidate) => candidate.type === 'tet4')
  assert.ok(element !== undefined, '体块必须派生为 tet4')
  assert.equal(element.nodes.length, 4)
  const props = element.props as Record<string, unknown>
  assert.equal(typeof props['E'], 'number')
  assert.equal(Number.isFinite(props['E']), true, 'E 必须是有限数')
  assert.equal(Number.isFinite(props['nu']), true, 'ν 必须是有限数')
  assert.equal(Number.isFinite(props['density']), true, 'ρ 必须是有限数')

  const volume = solidSignedVolume(memberVertexCoords(harness, id) as unknown as Point3[])
  assert.equal(typeof volume, 'number')
  assert.equal(Number.isFinite(volume), true, '体积必须是有限数（不是 NaN）')
  assert.ok(Math.abs((volume ?? 0) - 1 / 6) < 1e-12, `tet4 体积应为 1/6，实际 ${volume}`)
  assert.deepEqual(
    validateProjectDocumentV8(harness.workbench.document()).issues,
    [],
    '体块写入后文档必须 0 问题',
  )
})

test('struct.add_solid_member：8 顶点 → hex8，派生成功且体积 / 刚度为有限数值', async () => {
  const harness = createHarness(aiSolidCableDocument())
  const joints = await addJoints(harness, AI_HEX_VERTICES)
  const beforeUndo = undoSteps(harness)
  const created = await call(harness, 'struct.add_solid_member', {
    joints,
    solidSectionId: 'sec-21',
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  assert.equal(created.value.vertexCount, 8)
  assert.equal(undoSteps(harness), beforeUndo + 1)
  const id = Number((created.value.ids as readonly number[])[0])

  const derivation = harness.workbench.derivation()
  const element = derivation.model.elements.find((candidate) => candidate.type === 'hex8')
  assert.ok(element !== undefined, '8 顶点体块必须派生为 hex8')
  assert.equal(element.nodes.length, 8)
  const props = element.props as Record<string, unknown>
  assert.equal(Number.isFinite(props['E']), true)
  assert.equal(Number.isFinite(props['nu']), true)

  const volume = solidSignedVolume(memberVertexCoords(harness, id) as unknown as Point3[])
  assert.equal(Number.isFinite(volume), true, '体积必须是有限数（不是 NaN）')
  assert.ok(Math.abs((volume ?? 0) - 1) < 1e-12, `hex8 体积应为 1，实际 ${volume}`)
  assert.deepEqual(validateProjectDocumentV8(harness.workbench.document()).issues, [])
})

test('struct.add_solid_member：3 / 5 / 6 顶点、面截面、重复 / 悬空 joint 各自错误码且零写入', async () => {
  const harness = createHarness(aiSolidCableDocument())
  const joints = await addJoints(harness, AI_TET_VERTICES)
  const extra = await addJoints(harness, [
    [12, 0, 0],
    [13, 0, 0],
  ])
  const before = harness.workbench.document()
  const beforeUndo = undoSteps(harness)
  const cases: readonly { args: Record<string, unknown>; code: string }[] = [
    { args: { joints: joints.slice(0, 3), solidSectionId: 'sec-21' }, code: 'member-joints-count-invalid' },
    { args: { joints: [...joints, joints[0]], solidSectionId: 'sec-21' }, code: 'member-joints-count-invalid' },
    // 6 顶点楔形是文档预留、派生未接通：创建入口也只放行能派生的 4 / 8。
    { args: { joints: [...joints, ...extra], solidSectionId: 'sec-21' }, code: 'member-joints-count-invalid' },
    { args: { joints, solidSectionId: 'sec-11' }, code: 'section-kind-mismatch' },
    { args: { joints: [joints[0], joints[0], joints[1], joints[2]], solidSectionId: 'sec-21' }, code: 'member-joints-duplicate' },
    { args: { joints: [joints[0], joints[1], joints[2], 999_999], solidSectionId: 'sec-21' }, code: 'member-joint-missing' },
    { args: { joints, solidSectionId: 'sec-404' }, code: 'member-section-missing' },
    // 顶点顺序反了（负体积）在写入前就拒绝：store 只查 id，派生失败会被刷新吞掉。
    { args: { joints: [joints[0], joints[1], joints[3], joints[2]], solidSectionId: 'sec-21' }, code: 'member-vertices-degenerate' },
  ]
  for (const { args, code } of cases) {
    const rejected = await call(harness, 'struct.add_solid_member', args)
    assert.equal(rejected.ok, false, `${JSON.stringify(args)} 应被拒绝`)
    if (rejected.ok) continue
    assert.match(rejected.error, new RegExp(code), `${JSON.stringify(args)} 应报 ${code}`)
    assert.deepEqual(harness.workbench.document(), before, '失败零写入')
    assert.equal(undoSteps(harness), beforeUndo, '失败不记步')
  }
  // frame 专属字段显式拒绝并说明体块没有该语义。
  const withBeta = await call(harness, 'struct.add_solid_member', {
    joints,
    solidSectionId: 'sec-21',
    beta: 0.3,
  })
  assert.equal(withBeta.ok, false)
  if (!withBeta.ok) {
    assert.match(withBeta.error, /solid-field-not-applicable/)
    assert.match(withBeta.error, /beta/)
  }
  assert.deepEqual(harness.workbench.document(), before)
  assert.equal(undoSteps(harness), beforeUndo)
})

test('struct.add_cable_member：2 节点 + 索截面 + prestrain=-0.002 → 派生 cable 单元，ε0 生效', async () => {
  const harness = createHarness(aiSolidCableDocument())
  const joints = await addJoints(harness, [
    [10, 5, 0],
    [13, 5, 0],
  ])
  const beforeUndo = undoSteps(harness)
  const created = await call(harness, 'struct.add_cable_member', {
    joints,
    cableSectionId: 'sec-22',
    name: 'AI 索 1',
    prestrain: -0.002,
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  assert.equal(created.value.kind, 'cable')
  assert.equal(created.value.recorded, true)
  assert.equal(created.value.prestrain, -0.002)
  assert.deepEqual(created.value.joints, joints)
  assert.equal(undoSteps(harness), beforeUndo + 1, '一次调用恰好一条历史')

  const id = Number((created.value.ids as readonly number[])[0])
  const member = harness.workbench.document().members.find((candidate) => candidate.id === id)
  assert.equal(member?.kind, 'cable')
  assert.equal(member?.sectionId, 'sec-22')
  assert.equal(member?.prestrain, -0.002)
  assert.deepEqual(member?.joints, joints)

  const derivation = harness.workbench.derivation()
  const element = derivation.model.elements.find((candidate) => candidate.type === 'cable')
  assert.ok(element !== undefined, '索必须派生为 cable 单元')
  assert.equal(element.nodes.length, 2)
  const props = element.props as Record<string, unknown>
  assert.equal(props['A'], 0.00014, 'A 来自索截面 area（m²）')
  assert.equal(props['prestrain'], -0.002, 'ε0 必须逐位进 IR（负 = 预张）')
  assert.equal(Number.isFinite(props['E']), true)
  assert.equal(props['sectionId'], 'sec-22')
  assert.deepEqual(validateProjectDocumentV8(harness.workbench.document()).issues, [])
})

test('struct.add_cable_member：3 节点 / 框架截面 / prestrain 越界 / beta 各自错误码且零写入', async () => {
  const harness = createHarness(aiSolidCableDocument())
  const joints = await addJoints(harness, [
    [20, 0, 0],
    [20, 3, 0],
    [20, 6, 0],
  ])
  const before = harness.workbench.document()
  const beforeUndo = undoSteps(harness)
  const twoJoints = joints.slice(0, 2)

  const three = await call(harness, 'struct.add_cable_member', {
    joints,
    cableSectionId: 'sec-22',
  })
  assert.equal(three.ok, false)
  if (!three.ok) assert.match(three.error, /member-joints-count-invalid/)
  assert.deepEqual(harness.workbench.document(), before)
  assert.equal(undoSteps(harness), beforeUndo)

  const frameSection = await call(harness, 'struct.add_cable_member', {
    joints: twoJoints,
    cableSectionId: 'sec-1',
  })
  assert.equal(frameSection.ok, false)
  if (!frameSection.ok) assert.match(frameSection.error, /section-kind-mismatch/)
  assert.deepEqual(harness.workbench.document(), before)
  assert.equal(undoSteps(harness), beforeUndo)

  const outOfRange = await call(harness, 'struct.add_cable_member', {
    joints: twoJoints,
    cableSectionId: 'sec-22',
    prestrain: -1,
  })
  assert.equal(outOfRange.ok, false)
  if (!outOfRange.ok) assert.match(outOfRange.error, /cable-prestrain-out-of-range/)
  assert.deepEqual(harness.workbench.document(), before)
  assert.equal(undoSteps(harness), beforeUndo)

  // NaN 在工具参数校验层就被拒（JSON 无法表达 NaN；域层的
  // `cable-prestrain-invalid` 只对直接调用 / HTTP 生效）。
  const notANumber = await call(harness, 'struct.add_cable_member', {
    joints: twoJoints,
    cableSectionId: 'sec-22',
    prestrain: Number.NaN,
  })
  assert.equal(notANumber.ok, false)
  if (!notANumber.ok) assert.match(notANumber.error, /参数不合法/)
  assert.deepEqual(harness.workbench.document(), before)
  assert.equal(undoSteps(harness), beforeUndo)

  const withBeta = await call(harness, 'struct.add_cable_member', {
    joints: twoJoints,
    cableSectionId: 'sec-22',
    beta: 0.1,
  })
  assert.equal(withBeta.ok, false)
  if (!withBeta.ok) {
    assert.match(withBeta.error, /cable-field-not-applicable/)
    assert.match(withBeta.error, /只受拉/)
  }
  assert.deepEqual(harness.workbench.document(), before)
  assert.equal(undoSteps(harness), beforeUndo)

  // 合法调用仍可写（上面的拒绝没有留下半成品 / 脏历史）。
  const ok = await call(harness, 'struct.add_cable_member', {
    joints: twoJoints,
    cableSectionId: 'sec-22',
  })
  assert.equal(ok.ok, true, JSON.stringify(ok))
  assert.equal(undoSteps(harness), beforeUndo + 1)
})

test('Link v10 工具：add_link 走 linkPropertyId + beta / linkAxes；get_member 返回 Link 字段；update_link clear', async () => {
  const harness = createHarness()
  let propertyId = ''
  harness.workbench.edit((store) => {
    propertyId = store.addLinkProperty({
      id: '',
      name: '隔震垫',
      type: 'linear',
      directions: { U2: { effectiveStiffness: 1e6 } },
    })
  })
  const beforeUndo = undoSteps(harness)

  const first = await call(harness, 'struct.add_joint', { point: [9, 0, 0] })
  assert.equal(first.ok, true, first.ok ? '' : first.error)
  if (!first.ok) return
  const second = await call(harness, 'struct.add_joint', { point: [9, 1, 0] })
  assert.equal(second.ok, true, second.ok ? '' : second.error)
  if (!second.ok) return
  const joints = [first.value.id as number, second.value.id as number]

  const created = await call(harness, 'struct.add_link', {
    link: {
      kind: 'link',
      joints,
      linkPropertyId: propertyId,
      beta: 0.2,
      linkAxes: { x: [1, 0, 0], y: [0, 1, 0] },
      name: '属性 Link',
    },
  })
  assert.equal(created.ok, true, created.ok ? '' : created.error)
  if (!created.ok) return
  const linkId = created.value.id as number
  assert.equal(undoSteps(harness), beforeUndo + 3, '两个节点 + 一条 Link 各一步')

  const member = await call(harness, 'struct.get_member', { id: linkId })
  assert.equal(member.ok, true, member.ok ? '' : member.error)
  if (!member.ok) return
  const info = member.value.member as Record<string, unknown>
  assert.equal(info['linkPropertyId'], propertyId)
  assert.equal(info['linkPropertyType'], 'linear')
  assert.equal(info['stiffness'], undefined, 'get_member 不再返回成员级内联刚度')
  assert.equal(info['beta'], 0.2)
  assert.deepEqual(info['linkAxes'], { x: [1, 0, 0], y: [0, 1, 0] })

  const updated = await call(harness, 'struct.update_link', {
    id: linkId,
    patch: { beta: 0.5 },
    clear: ['linkAxes'],
  })
  assert.equal(updated.ok, true, updated.ok ? '' : updated.error)
  if (!updated.ok) return
  const afterUpdate = await call(harness, 'struct.get_member', { id: linkId })
  assert.equal(afterUpdate.ok, true)
  if (!afterUpdate.ok) return
  const updatedInfo = afterUpdate.value.member as Record<string, unknown>
  assert.equal(updatedInfo['beta'], 0.5)
  assert.equal(updatedInfo['linkAxes'], undefined, 'clear:["linkAxes"] 应删掉 linkAxes')

  // 清掉唯一的 linkPropertyId → 工具执行路径到达请求层时拒绝、不记历史
  // （schema 的 clear 枚举里已经不再提供 linkPropertyId）。
  const undoBeforeReject = undoSteps(harness)
  const updateTool = toolNamed(harness, 'struct.update_link')
  let rejected: unknown
  try {
    await updateTool.execute(
      { id: linkId, patch: {}, clear: ['linkPropertyId'] },
      { callId: 'reject-clear-link-property', caller: 'agent', confirmed: true },
    )
  } catch (error) {
    rejected = error
  }
  assert.ok(rejected instanceof Error, '清掉 linkPropertyId 必须被拒绝')
  if (rejected instanceof Error) assert.match(rejected.message, /link-property-required/)
  assert.equal(undoSteps(harness), undoBeforeReject)

  // 1-joint 落地 Link 通过同一工具可建。
  const grounded = await call(harness, 'struct.add_link', {
    link: {
      kind: 'link',
      joints: [joints[0]],
      linkPropertyId: propertyId,
      linkGround: true,
    },
  })
  assert.equal(grounded.ok, true, grounded.ok ? '' : grounded.error)
  if (!grounded.ok) return
  const groundedMember = await call(harness, 'struct.get_member', {
    id: grounded.value.id as number,
  })
  assert.equal(groundedMember.ok, true)
  if (!groundedMember.ok) return
  assert.equal((groundedMember.value.member as Record<string, unknown>)['linkGround'], true)
})

test('Link 工具 schema：必须 linkPropertyId、不再有 stiffness；执行路径实际拒绝内联刚度与缺失引用', async () => {
  const harness = createHarness()
  type ObjectSpec = {
    readonly required?: boolean
    readonly description?: string
    readonly properties: Readonly<Record<string, { readonly required?: boolean }>>
  }
  const add = toolNamed(harness, 'struct.add_link')
  const update = toolNamed(harness, 'struct.update_link')
  const addLink = add.parameters['link'] as ObjectSpec
  const updatePatch = update.parameters['patch'] as ObjectSpec
  const updateClear = update.parameters['clear'] as {
    readonly items: { readonly enum?: readonly string[] }
  }
  assert.equal(addLink.required, true)
  assert.equal(addLink.properties['linkPropertyId']?.required, true, 'add_link 的 linkPropertyId 必须必填')
  assert.equal(addLink.properties['stiffness'], undefined, 'add_link schema 不得再声明 stiffness')
  assert.match(addLink.description ?? '', /必须提供 linkPropertyId/)
  assert.doesNotMatch(addLink.description ?? '', /至少给一个|并存时/)
  assert.equal(updatePatch.properties['stiffness'], undefined, 'update_link patch 不得再声明 stiffness')
  assert.notEqual(
    updatePatch.properties['linkPropertyId']?.required,
    true,
    'update 的 linkPropertyId 省略 = 不改，不是必填新值',
  )
  const clearEnum = updateClear.items.enum ?? []
  assert.equal(clearEnum.includes('stiffness'), false, 'clear 枚举不得再提供 stiffness')
  assert.equal(clearEnum.includes('linkPropertyId'), false, 'clear 枚举不得提供清除必需引用')
  assert.match(update.description, /linkPropertyId 是必需引用/)
  assert.doesNotMatch(update.description, /clear:\["stiffness"\]/)
  const getMember = toolNamed(harness, 'struct.get_member')
  const memberOutput = getMember.output?.schema as
    | { readonly properties?: Readonly<Record<string, { readonly properties?: Readonly<Record<string, unknown>> }>> }
    | undefined
  assert.equal(
    memberOutput?.properties?.['member']?.properties?.['stiffness'],
    undefined,
    'get_member 输出 schema 不得再声明兼容简写 stiffness',
  )

  const first = await call(harness, 'struct.add_joint', { point: [14, 0, 0] })
  const second = await call(harness, 'struct.add_joint', { point: [14, 1, 0] })
  assert.equal(first.ok && second.ok, true)
  if (!first.ok || !second.ok) return
  const joints = [first.value.id as number, second.value.id as number]
  let propertyId = ''
  harness.workbench.edit((store) => {
    propertyId = store.addLinkProperty({
      id: '',
      name: '工具拒绝测试属性',
      type: 'linear',
      directions: { U2: { effectiveStiffness: 1e6 } },
    })
  })
  const beforeUndo = undoSteps(harness)
  const context = { callId: 'link-stiffness-rejected', caller: 'agent' as const, confirmed: true }

  let stiffnessError: unknown
  try {
    await add.execute(
      { link: { joints, linkPropertyId: propertyId, stiffness: [0, 0, 1e6, 0, 0, 0] } },
      context,
    )
  } catch (error) {
    stiffnessError = error
  }
  assert.ok(stiffnessError instanceof Error, '工具执行路径必须拒绝绕过 schema 传进来的 stiffness')
  if (stiffnessError instanceof Error) {
    assert.match(stiffnessError.message, /link-stiffness-not-supported/)
  }

  let missingError: unknown
  try {
    await add.execute({ link: { joints } }, context)
  } catch (error) {
    missingError = error
  }
  assert.ok(missingError instanceof Error, '工具执行路径必须拒绝缺少 linkPropertyId 的 Link')
  if (missingError instanceof Error) {
    assert.match(missingError.message, /link-property-required/)
  }
  assert.equal(undoSteps(harness), beforeUndo, '被拒绝的工具调用不改文档、不占撤销步')
})
