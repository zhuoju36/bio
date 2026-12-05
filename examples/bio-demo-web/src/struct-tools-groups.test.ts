/**
 * **编组 / 施工阶段 AI 工具**的契约、真实夹具与 store/HTTP 集成测试。
 *
 * 锁的是用户与模型共同依赖的决策点：
 *
 *  - 9 个工具的名字 / 顺序 / 影响面稳定，只有 `struct.list_groups` 只读；
 *  - schema 覆盖三类成员（构件 / 连接 / 节点引用）、按组赋值的四个字段、
 *    阶段的激活 / 拆除 / 按组引用 / 荷载（不是"能调就行"的空壳）；
 *  - 每次写**恰好 1 步历史**（失败 / 无变化不记），撤销走应用内同一份会话历史；
 *  - 引用保护：删组仍被施工阶段按组引用时拒绝；改 parentId 成环拒绝；
 *  - 空组：按组赋值对空组拒绝；阶段引用空组由文档校验显式拒绝；
 *  - 真实夹具 `two-story-staged`（两层框架 + 3 个施工阶段）上的增改删、
 *    undo、非法引用；直接调用 `stageRequest` / `groupsRequest` + 真 store，
 *    确认工具与 HTTP 是同一套校验 / 撤销语义，而不是两条写路径。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import {
  CheckRegistry,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { StructWorkbench, stageRequest } from '@building-in-one/bio-plugin-struct-workbench'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { DocumentSession } from './current-document.ts'
import { buildWorkspace } from './model.ts'
import { undoRequest } from './struct-undo.ts'
import { projectV6 } from './test-support.ts'
import { materialOf } from './struct-v8.ts'
import { groupsRequest } from './struct-edit.ts'
import type { StructEditService } from './struct-edit.ts'
import {
  STRUCT_GROUP_STAGE_TOOL_NAMES,
  structGroupStageTools,
} from './struct-tools-groups.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/**
 * 真实工作区夹具：`two-story-staged`（两层框架 + 3 个施工阶段）。
 *
 * 额外补一条 Link（id 90）与一条材料（id 80），用于验证编组的三类成员与
 * 按组赋值"跳过连接 / 节点"的真实语义——不是把所有对象都当成构件。
 */
function stagedDocument(): ProjectDocumentV8 {
  const document = structuredClone(buildWorkspace('two-story-staged').document)
  return {
    ...document,
    // 让后续 addGroup / addStage 分配的 id 与夹具里手工补的 90 / 80 不冲突。
    nextId: 100,
    materials: [
      ...document.materials,
      materialOf({ id: 'mat-80', name: 'C40', kind: 'concrete', E: 3.25e10, density: 2500 }),
    ],
    // v7：Link 并入 members（kind:'link'），几何按 joint id 引用。
    members: [
      ...document.members,
      (() => {
        const start = document.joints.find(
          (joint) => joint.coords[0] === 0 && joint.coords[1] === 0 && joint.coords[2] === 3,
        )
        const end = document.joints.find(
          (joint) => joint.coords[0] === 0 && joint.coords[1] === 0 && joint.coords[2] === 6,
        )
        assert.ok(start !== undefined && end !== undefined, '夹具缺少 Link 端点 joint')
        return {
          id: 90,
          kind: 'link' as const,
          name: '顶层连梁弹簧',
          joints: [start.id, end.id],
          stiffness: [1_000_000, 0, 0, 0, 0, 0] as const,
        }
      })(),
    ],
  }
}

interface Harness {
  readonly workbench: StructWorkbench
  readonly session: DocumentSession
  readonly tools: readonly ToolDescriptor[]
  readonly documentChangedCount: () => number
}

function createHarness(document: ProjectDocument | ProjectDocumentV8 = stagedDocument()): Harness {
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
  workbench.open(document, { mode: 'editable' })
  const session = new DocumentSession()
  return {
    workbench,
    session,
    tools: structGroupStageTools({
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

async function call(
  harness: Harness,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; error: string }> {
  const outcome = await runTool(toolNamed(harness, name), args, {
    callId: `test-${name}`,
    caller: 'agent',
    confirmed: true,
  })
  if (!outcome.ok) return outcome
  return { ok: true, value: outcome.value as Record<string, unknown> }
}

function expectOk(
  outcome: { ok: true; value: Record<string, unknown> } | { ok: false; error: string },
): Record<string, unknown> {
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  return outcome.value
}

function expectFailure(
  outcome: { ok: true; value: Record<string, unknown> } | { ok: false; error: string },
  pattern: RegExp,
): string {
  assert.equal(outcome.ok, false, '应当被拒绝，实际成功')
  if (outcome.ok) throw new Error('应当被拒绝')
  assert.match(outcome.error, pattern)
  return outcome.error
}

function linksOf(document: ProjectDocumentV8) {
  return document.members.filter((member) => member.kind === 'link')
}

function documentOf(harness: Harness): ProjectDocumentV8 {
  return harness.workbench.document()
}

/** 按坐标取 joint id（v7：编组的节点成员是 joint id，不是坐标）。 */
function jointIdAt(harness: Harness, point: readonly [number, number, number]): number {
  const joint = harness.workbench
    .document()
    .joints.find(
      (candidate) =>
        candidate.coords[0] === point[0] &&
        candidate.coords[1] === point[1] &&
        candidate.coords[2] === point[2],
    )
  assert.notEqual(joint, undefined, `坐标 ${point.join(',')} 上应有 joint`)
  if (joint === undefined) throw new Error('缺少 joint')
  return joint.id
}

function undoSteps(harness: Harness): number {
  return harness.session.historyState().undoSteps
}

/** 走与 `/api/struct/undo` 同一个函数，确认工具写的就是应用内那份历史。 */
function undo(harness: Harness): void {
  const attempt = undoRequest(harness.workbench, harness.session)
  assert.equal(attempt.ok, true)
}

function stageCountOf(document: ProjectDocument | ProjectDocumentV8): number {
  const spec: unknown = document.loadCases[0]?.spec
  const stages =
    spec !== null && typeof spec === 'object' && !Array.isArray(spec)
      ? (spec as Record<string, unknown>)['stages']
      : undefined
  return Array.isArray(stages) ? stages.length : 0
}

function stagedStages(document: ProjectDocument | ProjectDocumentV8): readonly {
  readonly name: string
  readonly activates?: readonly number[]
  readonly activateGroups?: readonly number[]
  readonly loads?: readonly { readonly pattern: string; readonly factor?: number }[]
}[] {
  const loadCase = document.loadCases.find((candidate) => candidate.type === 'staged-construction')
  assert.notEqual(loadCase, undefined, '夹具应有施工阶段工况')
  const spec: unknown = loadCase?.spec
  const stages =
    spec !== null && typeof spec === 'object' && !Array.isArray(spec)
      ? (spec as Record<string, unknown>)['stages']
      : undefined
  assert.ok(Array.isArray(stages), 'spec.stages 应是数组')
  return stages as never
}

/* ─────────────────────── 1. 工具表 / schema ─────────────────────── */

test('工具表：9 个编组 / 阶段工具，顺序稳定；1 个只读 + 8 个可逆', () => {
  const harness = createHarness()
  assert.deepEqual(
    harness.tools.map((tool) => tool.name),
    [...STRUCT_GROUP_STAGE_TOOL_NAMES],
  )
  assert.equal(harness.tools.length, 9)
  assert.deepEqual(
    harness.tools.map((tool) => tool.impact),
    ['read', ...Array.from({ length: 8 }, () => 'reversible' as const)],
  )
  for (const tool of harness.tools) assert.equal(tool.execution, 'server')
  // 任务书要求的固定名（发布前不允许悄悄改名）。
  for (const name of [
    'struct.add_group',
    'struct.update_group',
    'struct.delete_group',
    'struct.add_stage',
    'struct.update_stage',
    'struct.delete_stage',
  ]) {
    assert.ok(
      harness.tools.some((tool) => tool.name === name),
      `缺少固定名工具 ${name}`,
    )
  }
})

test('schema：编组三类成员 / 按组赋值四字段 / 阶段的激活与按组引用都在参数表里', () => {
  const harness = createHarness()
  const addGroup = toolNamed(harness, 'struct.add_group').parameters
  assert.ok(Object.hasOwn(addGroup, 'memberIds'), 'add_group 应能直接加构件成员')
  assert.ok(Object.hasOwn(addGroup, 'linkIds'), 'add_group 应能直接加连接成员')
  assert.ok(Object.hasOwn(addGroup, 'jointIds'), 'add_group 应能直接加节点成员（joint id）')

  const assign = toolNamed(harness, 'struct.assign_group').parameters
  const modeSpec = assign['mode']
  assert.equal(modeSpec?.type, 'string')
  if (modeSpec?.type === 'string') assert.deepEqual(modeSpec.enum, ['add', 'remove'])
  assert.ok(Object.hasOwn(assign, 'jointIds'))

  const batch = toolNamed(harness, 'struct.batch_assign_group').parameters
  const fieldSpec = batch['field']
  assert.equal(fieldSpec?.type, 'string')
  if (fieldSpec?.type === 'string') {
    assert.deepEqual(fieldSpec.enum, ['sectionId', 'releases', 'surface'])
  }

  const stageDefinition = toolNamed(harness, 'struct.add_stage').parameters['stage']
  assert.equal(stageDefinition?.type, 'object')
  if (stageDefinition?.type !== 'object') return
  assert.ok(Object.hasOwn(stageDefinition.properties, 'activates'))
  assert.ok(Object.hasOwn(stageDefinition.properties, 'deactivates'))
  assert.ok(Object.hasOwn(stageDefinition.properties, 'activateGroups'))
  assert.ok(Object.hasOwn(stageDefinition.properties, 'deactivateGroups'))
  assert.ok(Object.hasOwn(stageDefinition.properties, 'loads'))

  const stagePatch = toolNamed(harness, 'struct.update_stage').parameters['stage']
  assert.equal(stagePatch?.type, 'object')
  if (stagePatch?.type !== 'object') return
  assert.ok(Object.hasOwn(stagePatch.properties, 'activateGroups'))
  assert.ok(Object.hasOwn(stagePatch.properties, 'loads'))
})

/* ─────────────────────── 2. list_groups ─────────────────────── */

test('list_groups：真实夹具给出组 id / 三类计数与 3 个施工阶段', async () => {
  const harness = createHarness()
  const created = expectOk(
    await call(harness, 'struct.add_group', {
      name: '首层构件',
      memberIds: [1, 2, 3],
      linkIds: [90],
      jointIds: [jointIdAt(harness, [0, 0, 6])],
    }),
  )
  const groupId = created['groupId'] as number

  const listed = expectOk(await call(harness, 'struct.list_groups'))
  assert.equal(listed['explicitGroupCount'], 1)
  const groups = listed['groups'] as {
    id: number
    name: string
    membership: string
    memberCount: number
    linkCount: number
    nodeCount: number
  }[]
  assert.equal(groups.length, 1)
  assert.equal(groups[0]?.id, groupId)
  assert.equal(groups[0]?.membership, 'explicit')
  assert.equal(groups[0]?.memberCount, 3)
  assert.equal(groups[0]?.linkCount, 1)
  assert.equal(groups[0]?.nodeCount, 1)

  const stagedCases = listed['stagedCases'] as { caseName: string; stages: { name: string }[] }[]
  assert.equal(stagedCases.length, 1)
  assert.equal(stagedCases[0]?.caseName, '三阶段施工')
  assert.deepEqual(
    stagedCases[0]?.stages.map((stage) => stage.name),
    ['一层施工', '二层施工', '楼面梁格与板自重'],
  )
  // 只读工具不写历史。
  assert.equal(undoSteps(harness), 1)
})

/* ─────────────────────── 3. add_group ─────────────────────── */

test('add_group：建组 + 三类成员 = 一个用户动作；一步撤销全部回退', async () => {
  const harness = createHarness()
  assert.equal(undoSteps(harness), 0)
  const created = expectOk(
    await call(harness, 'struct.add_group', {
      name: '混合组',
      kind: 'zone',
      attributes: { color: '#4cc2ff', note: '自由属性' },
      memberIds: [3, 1, 1],
      linkIds: [90],
      jointIds: [jointIdAt(harness, [0, 0, 3])],
    }),
  )
  const groupId = created['groupId'] as number
  assert.equal(created['recorded'], true)
  assert.equal(created['canUndo'], true)
  assert.deepEqual(created['counts'], { members: 2, links: 1, nodes: 1 })
  assert.equal(undoSteps(harness), 1)

  const document = documentOf(harness)
  const group = document.groups.find((candidate) => candidate.id === groupId)
  assert.equal(group?.membership, 'explicit')
  assert.equal(group?.kind, 'zone')
  assert.deepEqual(group?.attributes['color'], '#4cc2ff')
  assert.deepEqual(document.members.find((member) => member.id === 1)?.groupIds, [groupId])
  assert.deepEqual(document.members.find((member) => member.id === 2)?.groupIds, undefined)
  assert.deepEqual(linksOf(document)[0]?.groupIds, [groupId])
  assert.deepEqual(harness.workbench.document().groups.find((g) => g.id === groupId)?.jointIds, [
    jointIdAt(harness, [0, 0, 3]),
  ])

  undo(harness)
  assert.equal(documentOf(harness).groups.some((candidate) => candidate.id === groupId), false)
  assert.equal(documentOf(harness).members.find((member) => member.id === 1)?.groupIds, undefined)
  assert.equal(linksOf(documentOf(harness))[0]?.groupIds, undefined)
})

test('add_group：父组不存在 / 构件不存在 / 坏节点坐标 → 拒绝且零写入', async () => {
  const harness = createHarness()
  const before = documentOf(harness)
  const beforeUndo = undoSteps(harness)

  expectFailure(
    await call(harness, 'struct.add_group', { name: '坏父组', parentId: 999 }),
    /group-parent-failed|不存在|未知分组/,
  )
  expectFailure(
    await call(harness, 'struct.add_group', { name: '坏构件', memberIds: [999] }),
    /group-assign-failed|不存在|未知构件/,
  )
  expectFailure(
    await call(harness, 'struct.add_group', { name: '坏节点', jointIds: [999] }),
    /joint-not-found|节点 999|group-joint/,
  )
  assert.deepEqual(documentOf(harness), before, '失败路径一个字节都不写')
  assert.equal(undoSteps(harness), beforeUndo, '失败不记历史')
})

/* ─────────────────────── 4. update_group / 成环 ─────────────────────── */

test('update_group：改名 / 清空可选字段；parentId 成环被拒绝', async () => {
  const harness = createHarness()
  const parent = expectOk(await call(harness, 'struct.add_group', { name: 'A 组' }))
  const child = expectOk(
    await call(harness, 'struct.add_group', {
      name: 'B 组',
      parentId: parent['groupId'] as number,
      order: 2,
      attributes: { color: '#ffffff' },
    }),
  )
  assert.equal(
    documentOf(harness).groups.find((group) => group.id === child['groupId'])?.parentId,
    parent['groupId'],
  )

  const updated = expectOk(
    await call(harness, 'struct.update_group', {
      id: parent['groupId'] as number,
      group: { name: 'A 组（改）' },
      clear: ['order'],
    }),
  )
  assert.equal(updated['groupId'], parent['groupId'])
  assert.equal(
    documentOf(harness).groups.find((group) => group.id === parent['groupId'])?.name,
    'A 组（改）',
  )

  // 成环：把 A 挂到它的子组 B 下。
  const before = documentOf(harness)
  const beforeUndo = undoSteps(harness)
  expectFailure(
    await call(harness, 'struct.update_group', {
      id: parent['groupId'] as number,
      group: { parentId: child['groupId'] as number },
    }),
    /group-update-failed|成环/,
  )
  assert.deepEqual(documentOf(harness), before, '成环失败零写入')
  assert.equal(undoSteps(harness), beforeUndo)

  // clear parentId：B 回到根层级。
  expectOk(
    await call(harness, 'struct.update_group', {
      id: child['groupId'] as number,
      group: {},
      clear: ['parentId', 'attributes'],
    }),
  )
  const after = documentOf(harness).groups.find((group) => group.id === child['groupId'])
  assert.equal(after?.parentId, undefined)
  assert.deepEqual(after?.attributes, {})
  undo(harness)
  assert.equal(
    documentOf(harness).groups.find((group) => group.id === child['groupId'])?.parentId,
    parent['groupId'],
    '撤销 clear 应恢复父组',
  )
})

/* ─────────────────────── 5. assign_group ─────────────────────── */

test('assign_group：三类成员加入 / 移出，一条命令一步撤销；全空被拒绝', async () => {
  const harness = createHarness()
  const created = expectOk(await call(harness, 'struct.add_group', { name: '成员组' }))
  const groupId = created['groupId'] as number

  const assigned = expectOk(
    await call(harness, 'struct.assign_group', {
      id: groupId,
      mode: 'add',
      memberIds: [4, 5],
      linkIds: [90],
      jointIds: [jointIdAt(harness, [0, 0, 6])],
    }),
  )
  assert.deepEqual(assigned['counts'], { members: 2, links: 1, nodes: 1 })
  assert.equal(assigned['recorded'], true)
  assert.equal(undoSteps(harness), 2, '建组 1 步 + 加入成员 1 步')

  const removed = expectOk(
    await call(harness, 'struct.assign_group', {
      id: groupId,
      mode: 'remove',
      memberIds: [4],
      linkIds: [90],
    }),
  )
  assert.deepEqual(removed['counts'], { members: 1, links: 0, nodes: 1 })

  const before = documentOf(harness)
  const beforeUndo = undoSteps(harness)
  expectFailure(
    await call(harness, 'struct.assign_group', { id: groupId, mode: 'add' }),
    /group-member-ids-empty/,
  )
  assert.deepEqual(documentOf(harness), before)
  assert.equal(undoSteps(harness), beforeUndo)

  undo(harness)
  assert.deepEqual(linksOf(documentOf(harness))[0]?.groupIds, [groupId], '撤销移出应恢复连接成员')
  undo(harness)
  assert.equal(linksOf(documentOf(harness))[0]?.groupIds, undefined)
})

/* ─────────────────────── 6. batch_assign_group ─────────────────────── */

test('batch_assign_group：真实夹具按组改截面；连接 / 节点逐项 skipped；一步撤销', async () => {
  const harness = createHarness()
  const created = expectOk(
    await call(harness, 'struct.add_group', {
      name: '赋值组',
      memberIds: [1, 2],
      linkIds: [90],
      jointIds: [jointIdAt(harness, [0, 0, 3])],
    }),
  )
  const groupId = created['groupId'] as number
  const targetSectionId = documentOf(harness).frameSections[1]?.id
  assert.ok(targetSectionId !== undefined, '夹具应有第二条框架截面')
  const originalSectionId = documentOf(harness).members.find((member) => member.id === 1)?.sectionId
  const batch = expectOk(
    await call(harness, 'struct.batch_assign_group', {
      groupId,
      field: 'sectionId',
      sectionId: targetSectionId,
    }),
  )
  assert.equal(batch['updated'], 2)
  assert.equal(batch['recorded'], true)
  const skipped = batch['skipped'] as { target?: string; kind: string }[]
  assert.equal(skipped.length, 2, '连接与节点引用各跳过一项')
  assert.deepEqual(
    skipped.map((item) => item.target).sort(),
    ['link', 'node'],
  )
  assert.equal(documentOf(harness).members.find((member) => member.id === 1)?.sectionId, targetSectionId)
  assert.equal(documentOf(harness).members.find((member) => member.id === 2)?.sectionId, targetSectionId)

  undo(harness)
  assert.equal(
    documentOf(harness).members.find((member) => member.id === 1)?.sectionId,
    originalSectionId,
  )
})

test('batch_assign_group：空组 / 坏截面 id / resolved 组 → 拒绝且零写入', async () => {
  const harness = createHarness()
  const empty = expectOk(await call(harness, 'struct.add_group', { name: '空组' }))
  const emptyId = empty['groupId'] as number
  const filled = expectOk(
    await call(harness, 'struct.add_group', { name: '有成员的组', memberIds: [1] }),
  )
  const filledId = filled['groupId'] as number
  const before = documentOf(harness)
  const beforeUndo = undoSteps(harness)

  expectFailure(
    await call(harness, 'struct.batch_assign_group', {
      groupId: emptyId,
      field: 'sectionId',
      sectionId: 'sec-999',
    }),
    /group-empty|没有成员/,
  )
  expectFailure(
    await call(harness, 'struct.batch_assign_group', {
      groupId: filledId,
      field: 'sectionId',
      sectionId: 'sec-999',
    }),
    /batch-value-invalid|不是当前文档里的截面/,
  )

  // resolved 组（特化分组）不能按组赋值：成员由规则派生。
  let resolvedId = 0
  harness.workbench.edit((store) => {
    resolvedId = store.addGroupV8({
      kind: 'storey',
      name: '楼层组',
      membership: 'resolved',
      attributes: {},
    })
  })
  expectFailure(
    await call(harness, 'struct.batch_assign_group', {
      groupId: resolvedId,
      field: 'sectionId',
      sectionId: 'sec-999',
    }),
    /group-not-explicit|特化分组/,
  )
  assert.equal(undoSteps(harness), beforeUndo, '失败不记历史')
  const after = documentOf(harness)
  assert.deepEqual(
    after.members.map((member) => member.sectionId),
    before.members.map((member) => member.sectionId),
    '失败不改任何构件',
  )
})

/* ─────────────────────── 7. 施工阶段增改删 ─────────────────────── */

test('add_stage：按显式编组激活（真实夹具），一步撤销；非法组 / 空组 / 含连接组被拒绝', async () => {
  const harness = createHarness()
  // 先删最后一个阶段，把 21–24 号构件留给组激活。
  expectOk(await call(harness, 'struct.delete_stage', { stageName: '楼面梁格与板自重' }))
  assert.equal(stagedStages(documentOf(harness)).length, 2)

  const group = expectOk(
    await call(harness, 'struct.add_group', {
      name: '楼面梁格组',
      memberIds: [21, 22, 23, 24],
    }),
  )
  const groupId = group['groupId'] as number

  const added = expectOk(
    await call(harness, 'struct.add_stage', {
      stage: {
        name: '楼面梁格（按组）',
        activateGroups: [groupId],
        loads: [{ pattern: '板自重折算', factor: 1 }],
      },
    }),
  )
  assert.equal(added['caseName'], '三阶段施工')
  assert.equal(added['stageIndex'], 2)
  assert.equal(added['stageCount'], 3)
  assert.equal(added['createdCase'], false)
  assert.deepEqual(added['activateGroups'], [groupId])
  assert.equal(added['loadCount'], 1)
  assert.equal(added['recorded'], true)
  const last = stagedStages(documentOf(harness))[2]
  assert.deepEqual(last?.activateGroups, [groupId])
  assert.equal(last?.activates, undefined)

  // 非法组 id：候选文档校验拒绝，阶段序列不变、不记历史。
  const before = documentOf(harness)
  const beforeUndo = undoSteps(harness)
  expectFailure(
    await call(harness, 'struct.add_stage', {
      stage: { name: '坏组阶段', activateGroups: [999] },
    }),
    /stage-group-missing/,
  )
  assert.deepEqual(documentOf(harness), before)
  assert.equal(undoSteps(harness), beforeUndo)

  // 空组：阶段静默少激活一批构件，必须拒绝。
  const empty = expectOk(await call(harness, 'struct.add_group', { name: '空组' }))
  expectFailure(
    await call(harness, 'struct.add_stage', {
      stage: { name: '空组阶段', activateGroups: [empty['groupId'] as number] },
    }),
    /stage-group-empty/,
  )

  // 含连接的组：阶段只展开构件，含连接 / 节点引用必须显式拒绝。
  const mixed = expectOk(
    await call(harness, 'struct.add_group', {
      name: '混合组',
      memberIds: [15],
      linkIds: [90],
    }),
  )
  // 15 号构件已经在阶段 2 激活，先用空 activates 的纯阶段验证组过滤前，
  // 校验器会先报 stage-group-non-member-references（再报重复激活）。
  expectFailure(
    await call(harness, 'struct.add_stage', {
      stage: { name: '混合组阶段', activateGroups: [mixed['groupId'] as number] },
    }),
    /stage-group-non-member-references/,
  )

  // 依次撤销：混合组、空组、新增阶段、楼面组、删阶段 → 回到 3 个阶段。
  for (let step = 0; step < 5; step += 1) undo(harness)
  assert.equal(stagedStages(documentOf(harness)).length, 3)
})

test('update_stage：改名 / 替换荷载 / 按组引用；未知组与重名被拒绝', async () => {
  const harness = createHarness()
  const updated = expectOk(
    await call(harness, 'struct.update_stage', {
      stageName: '一层施工',
      stage: {
        name: '一层施工（改）',
        loads: [{ pattern: '一层恒载', factor: 1.2 }],
      },
    }),
  )
  assert.equal(updated['stageName'], '一层施工（改）')
  assert.equal(updated['stageIndex'], 0)
  const first = stagedStages(documentOf(harness))[0]
  assert.equal(first?.name, '一层施工（改）')
  assert.deepEqual(first?.loads, [{ pattern: '一层恒载', factor: 1.2 }])
  assert.deepEqual(first?.activates, [1, 2, 3, 4, 5, 6, 7, 8], '未给的 activates 保留')

  const before = documentOf(harness)
  const beforeUndo = undoSteps(harness)
  expectFailure(
    await call(harness, 'struct.update_stage', {
      stageName: '一层施工（改）',
      stage: { activateGroups: [999] },
    }),
    /stage-group-missing/,
  )
  expectFailure(
    await call(harness, 'struct.update_stage', {
      stageName: '一层施工（改）',
      stage: { name: '二层施工' },
    }),
    /stage-name-duplicate|已经叫/,
  )
  assert.deepEqual(documentOf(harness), before)
  assert.equal(undoSteps(harness), beforeUndo)
})

test('delete_stage：删阶段一步撤销；拒绝删最后一个阶段（不能把序列清空）', async () => {
  const harness = createHarness()
  const before = documentOf(harness)
  const removed = expectOk(
    await call(harness, 'struct.delete_stage', { stageName: '楼面梁格与板自重' }),
  )
  assert.equal(removed['stageCount'], 2)
  assert.equal(removed['stageName'], '楼面梁格与板自重')
  assert.equal(removed['recorded'], true)
  assert.equal(stagedStages(documentOf(harness)).length, 2)

  undo(harness)
  assert.deepEqual(documentOf(harness), before, '撤销删阶段恢复整条序列')

  // 删到只剩 1 个阶段，再删最后一个 → 拒绝（否则 staged-empty）。
  expectOk(await call(harness, 'struct.delete_stage', { stageName: '二层施工' }))
  expectOk(await call(harness, 'struct.delete_stage', { stageName: '一层施工' }))
  assert.equal(stagedStages(documentOf(harness)).length, 1)
  const beforeUndo = undoSteps(harness)
  expectFailure(
    await call(harness, 'struct.delete_stage', { stageName: '楼面梁格与板自重' }),
    /stage-last-cannot-remove/,
  )
  assert.equal(undoSteps(harness), beforeUndo, '拒绝不记历史')
})

test('delete_group：仍被施工阶段按组引用时拒绝；去掉引用后才能删', async () => {
  const harness = createHarness()
  expectOk(await call(harness, 'struct.delete_stage', { stageName: '楼面梁格与板自重' }))
  const group = expectOk(
    await call(harness, 'struct.add_group', {
      name: '被阶段引用的组',
      memberIds: [21, 22, 23, 24],
    }),
  )
  const groupId = group['groupId'] as number
  expectOk(
    await call(harness, 'struct.add_stage', {
      stage: { name: '按组阶段', activateGroups: [groupId] },
    }),
  )

  const before = documentOf(harness)
  const beforeUndo = undoSteps(harness)
  const error = expectFailure(
    await call(harness, 'struct.delete_group', { id: groupId }),
    /group-in-use-by-stage/,
  )
  assert.match(error, /update_stage|activates/, '错误必须给出改法')
  assert.deepEqual(documentOf(harness), before, '引用保护失败零写入')
  assert.equal(undoSteps(harness), beforeUndo)

  // 从阶段里去掉组引用后，删组成功。
  expectOk(
    await call(harness, 'struct.update_stage', {
      stageName: '按组阶段',
      stage: { activateGroups: [] },
    }),
  )
  expectOk(await call(harness, 'struct.delete_group', { id: groupId }))
  assert.equal(documentOf(harness).groups.some((candidate) => candidate.id === groupId), false)
})

/* ─────────────────── 8. HTTP / store 集成（同一套语义） ─────────────────── */

function createStoreService(document: ProjectDocument | ProjectDocumentV8): {
  readonly service: StructEditService
  readonly store: StructModelStore
} {
  const store = StructModelStore.from(document)
  return {
    store,
    service: {
      document: () => store.documentV8(),
      edit: (mutate) => {
        mutate(store)
      },
    },
  }
}

test('stageRequest（HTTP 纯函数）+ 真 store：增改删、非法引用与 undo 同源', () => {
  const { service, store } = createStoreService(stagedDocument())

  const removed = stageRequest(service, { action: 'remove', stageName: '楼面梁格与板自重' })
  assert.equal(removed.ok, true, removed.ok ? '' : removed.error.message)
  if (!removed.ok) return
  assert.equal(removed.stageCount, 2)
  assert.equal(projectV6(store).loadCases[0]?.type, 'staged-construction')
  assert.equal(store.undo(), true)
  assert.equal(stageCountOf(projectV6(store)), 3)

  const added = stageRequest(service, {
    action: 'add',
    stage: { name: '收尾阶段', activates: [], loads: [{ pattern: '一层恒载', factor: 1 }] },
  })
  assert.equal(added.ok, true, added.ok ? '' : added.error.message)
  if (!added.ok) return
  assert.equal(added.stageCount, 4)
  assert.equal(added.createdCase, false)
  assert.equal(store.undo(), true)

  const invalid = stageRequest(service, {
    action: 'add',
    stage: { name: '非法组', activateGroups: [999] },
  })
  assert.equal(invalid.ok, false)
  if (!invalid.ok) {
    assert.equal(invalid.error.code, 'stage-invalid')
    assert.match(invalid.error.message, /stage-group-missing|不存在/)
  }
  assert.equal(stageCountOf(projectV6(store)), 3, '非法引用零写入')

  const badName = stageRequest(service, { action: 'remove', stageName: '不存在的阶段' })
  assert.equal(badName.ok, false)
  if (!badName.ok) assert.equal(badName.error.code, 'stage-missing')
})

test('groupsRequest（HTTP 纯函数）+ 真 store：删组前检查施工阶段反向引用', () => {
  const { service, store } = createStoreService(stagedDocument())
  const created = groupsRequest(service, {
    action: 'create',
    group: { name: '阶段引用组' },
    memberIds: [21, 22, 23, 24],
  })
  assert.equal(created.ok, true, created.ok ? '' : created.issues.map((item) => item.message).join())
  if (!created.ok) return

  // 先删掉第 3 阶段（它占用了 21–24），再让新阶段按组激活同样的构件。
  const removed = stageRequest(service, { action: 'remove', stageName: '楼面梁格与板自重' })
  assert.equal(removed.ok, true)
  const added = stageRequest(service, {
    action: 'add',
    stage: { name: '按组阶段', activateGroups: [created.id] },
  })
  assert.equal(added.ok, true, added.ok ? '' : added.error.message)

  const blocked = groupsRequest(service, { action: 'remove', id: created.id })
  assert.equal(blocked.ok, false)
  if (!blocked.ok) {
    assert.ok(
      blocked.issues.some((issue) => issue.code === 'group-in-use-by-stage'),
      blocked.issues.map((issue) => issue.code).join(', '),
    )
  }
  assert.notEqual(store.getGroupV8(created.id), undefined, '拒绝时组仍在')
})
