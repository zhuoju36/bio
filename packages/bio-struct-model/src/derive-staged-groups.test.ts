/**
 * 施工阶段**按显式编组**激活 / 拆除的派生（ADR-0036）。
 *
 * 关键判据：同一条阶段序列的两种写法——
 *   A. `activateGroups` / `deactivateGroups`（显式编组 id）
 *   B. 手写展开后的 `activates` / `deactivates`
 * 必须得到**逐位一致**的阶段子 IR、完整 IR 与阶段哈希：展开发生在派生期，
 * 文档里不存第二份成员镜像。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hashAnalysisModel, hashStagedAnalysis } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  Group,
  LoadPattern,
  StructMaterial,
  FrameSection,
  Support,
} from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { DerivedStage } from './derive.ts'
import type { StructMember, StructModel } from './model.ts'
import { materialOf, rectFrameSection, rectSurfaceSection } from './test-support.ts'

const SECTION: FrameSection = rectFrameSection('sec-4', '400×400', 'mat-6', 0.4, 0.4)
const MATERIAL: StructMaterial = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 })

function framesWithGroups(): readonly StructMember[] {
  return [
    { id: 1, kind: 'frame', sectionId: 'sec-4', points: [[0, 0, 0], [3, 0, 0]] },
    { id: 2, kind: 'frame', sectionId: 'sec-4', points: [[3, 0, 0], [6, 0, 0]] },
    { id: 3, kind: 'frame', sectionId: 'sec-4', points: [[6, 0, 0], [9, 0, 0]] },
    { id: 4, kind: 'frame', sectionId: 'sec-4', points: [[9, 0, 0], [12, 0, 0]] },
  ]
}

function supports(): readonly Support[] {
  return [{ id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }]
}

function patterns(): readonly LoadPattern[] {
  return [{ id: 20, name: '自重', kind: 'dead', selfWeightMultiplier: 1, loads: [] }]
}

function explicitGroup(id: number, name: string): Group {
  return { id, kind: 'group', name, membership: 'explicit', attributes: {} }
}

/** 组 A = 构件 1，组 B = 构件 2、3，组 C = 构件 4（供"先拆后建"）。 */
function groups(): readonly Group[] {
  return [explicitGroup(31, '第 1 段组'), explicitGroup(32, '第 2 段组'), explicitGroup(33, '第 4 段组')]
}

/** 给成员挂 groupIds（成员关系只存在构件一侧）。 */
function membersWithGroupIds(): readonly StructMember[] {
  const base = framesWithGroups()
  return base.map((member) => {
    const groupIds =
      member.id === 1 ? [31] : member.id === 2 || member.id === 3 ? [32] : [33]
    return { ...member, groupIds }
  })
}

interface StageLike {
  readonly name: string
  readonly activates?: readonly number[]
  readonly deactivates?: readonly number[]
  readonly activateGroups?: readonly number[]
  readonly deactivateGroups?: readonly number[]
  readonly loads?: readonly { readonly pattern: string; readonly factor?: number }[]
}

function document(
  members: readonly StructMember[],
  groupList: readonly Group[],
  stages: readonly StageLike[],
): StructModel {
  const staged: DocumentLoadCase = {
    name: '施工阶段',
    type: 'staged-construction',
    spec: { type: 'staged-construction', stages: [...stages] },
  }
  return {
    name: '三段悬臂（按组）',
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    materials: [MATERIAL],
    members,
    groups: [...groupList],
    supports: [...supports()],
    patterns: [...patterns()],
    loadCases: [staged],
    loadCombinations: [],
  }
}

const GROUP_STAGES: readonly StageLike[] = [
  { name: '第 1 段', activateGroups: [31], loads: [{ pattern: '自重' }] },
  { name: '第 2 段', activateGroups: [32], loads: [{ pattern: '自重' }] },
  // 先拆后建：第 3 段拆除组 31（当前内核不支持拆除，但派生仍要把它当增量
  // 计划解释；按组与手写两种写法必须得到同一份阶段 IR）。
  { name: '第 3 段', deactivateGroups: [31], loads: [{ pattern: '自重' }] },
  { name: '第 4 段', activateGroups: [33], loads: [{ pattern: '自重' }] },
]

const ID_STAGES: readonly StageLike[] = [
  { name: '第 1 段', activates: [1], loads: [{ pattern: '自重' }] },
  { name: '第 2 段', activates: [2, 3], loads: [{ pattern: '自重' }] },
  { name: '第 3 段', deactivates: [1], loads: [{ pattern: '自重' }] },
  { name: '第 4 段', activates: [4], loads: [{ pattern: '自重' }] },
]

/* ─────────────────── 逐位一致 ─────────────────── */

test('按组 vs 手写 id：阶段 IR / 完整 IR / 阶段哈希逐位一致（含先拆后建）', () => {
  const viaGroups = deriveAnalysisModel(document(membersWithGroupIds(), groups(), GROUP_STAGES))
  // 手写 id 的文档**不**给 groups / groupIds（否则 IR 里多出的分组与成员引用
  // 会进入完整模型哈希，比较的就不再是"同一条阶段序列的两种写法"）。
  const viaIds = deriveAnalysisModel(document(framesWithGroups(), [], ID_STAGES))

  const groupStages = viaGroups.stages
  const idStages = viaIds.stages
  if (groupStages === undefined || idStages === undefined) throw new Error('派生没有阶段')
  assert.equal(groupStages.length, 4)
  assert.equal(idStages.length, 4)

  // 完整 IR：由于派生把编组展开后写回 `staged-construction` 的 spec，两种写法
  // 的完整模型也逐位一致（不是"只比较阶段子模型"）。
  assert.equal(hashAnalysisModel(viaGroups.model), hashAnalysisModel(viaIds.model))
  assert.equal(hashStagedAnalysis(groupStages), hashStagedAnalysis(idStages))

  for (const [index, left] of groupStages.entries()) {
    const right: DerivedStage | undefined = idStages[index]
    if (right === undefined) throw new Error(`手写 id 文档缺第 ${index + 1} 阶段`)
    assert.equal(left.name, right.name)
    assert.deepEqual(left.members, right.members, `第 ${index + 1} 阶段新增构件`)
    assert.deepEqual(left.elements, right.elements, `第 ${index + 1} 阶段新增单元`)
    assert.deepEqual(left.model, right.model, `第 ${index + 1} 阶段子 IR 必须逐位一致`)
  }

  // IR 里只保留展开后的构件 id；编组字段不泄漏到 IR。
  const stagedCase = viaGroups.model.cases?.find((candidate) => candidate.type === 'staged-construction')
  assert.ok(stagedCase !== undefined)
  const stages = (stagedCase.spec as unknown as { stages: unknown[] }).stages
  assert.deepEqual(stages[0], {
    name: '第 1 段',
    activates: [1],
    loads: [{ pattern: '自重' }],
  })
  assert.equal(JSON.stringify(stages).includes('activateGroups'), false)
})

test('派生结果保留阶段来源信息（activatedByGroups），但它不进阶段哈希', () => {
  const viaGroups = deriveAnalysisModel(document(membersWithGroupIds(), groups(), GROUP_STAGES))
  const viaIds = deriveAnalysisModel(document(framesWithGroups(), [], ID_STAGES))
  assert.deepEqual(
    viaGroups.stages?.map((stage) => stage.activatedByGroups),
    [[31], [32], undefined, [33]],
  )
  assert.deepEqual(
    viaIds.stages?.map((stage) => stage.activatedByGroups),
    [undefined, undefined, undefined, undefined],
  )
  // 来源标签不参与哈希：两份阶段子模型哈希相同。
  assert.equal(
    hashStagedAnalysis(viaGroups.stages ?? []),
    hashStagedAnalysis(viaIds.stages ?? []),
  )
})

/* ─────────────────── 失败路径 ─────────────────── */

function failDocument(
  members: readonly StructMember[],
  groupList: readonly Group[],
  stages: readonly StageLike[],
): StructModel {
  return document(members, groupList, stages)
}

test('派生前置：壳编组允许进入阶段（不再按 2 结点前置拒绝）', () => {
  const surfaceMember: StructMember = {
    id: 1,
    kind: 'surface',
    sectionId: 'sec-5',
    surface: { behavior: 'shell' },
    points: [[0, 0, 0], [3, 0, 4]],
    corners: [[0, 0, 0], [3, 0, 0], [3, 0, 4], [0, 0, 4]],
    groupIds: [9],
  }
  const doc: StructModel = {
    ...failDocument(
      [surfaceMember],
      [explicitGroup(9, '板组')],
      [{ name: '第 1 段', activateGroups: [9] }],
    ),
    frameSections: [],
    surfaceSections: [rectSurfaceSection('sec-5', '板 t=150', 'mat-6', 0.15)],
    supports: [],
  }
  const derived = deriveAnalysisModel(doc)
  const stage = derived.stages?.[0]
  assert.ok(stage !== undefined)
  assert.equal(stage.model.elements[0]?.type, 'shell4')
  assert.equal(stage.model.elements[0]?.nodes.length, 4)
})

test('派生兜底：未知组 / resolved 组 / 空组 / 同阶段激活拆除冲突都显式失败', () => {
  const members = framesWithGroups()
  assert.throws(
    () =>
      deriveAnalysisModel(
        failDocument(members, [], [{ name: '第 1 段', activateGroups: [999] }]),
      ),
    /stage-group-missing/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        failDocument(
          members,
          [{ id: 9, kind: 'storey', name: '楼层', attributes: {} }],
          [{ name: '第 1 段', activateGroups: [9] }],
        ),
      ),
    /stage-group-not-explicit/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        failDocument(members, [explicitGroup(9, '空组')], [
          { name: '第 1 段', activateGroups: [9] },
        ]),
      ),
    /stage-group-empty/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        failDocument(membersWithGroupIds(), groups(), [
          { name: '第 1 段', activateGroups: [31], deactivates: [1] },
        ]),
      ),
    /stage-member-both/,
  )
})

test('畸形输入：activateGroups 不是数组 → document-malformed（不静默当空集）', () => {
  const malformed = document(framesWithGroups(), [], []) as unknown as Record<string, unknown>
  malformed['loadCases'] = [
    {
      name: '施工阶段',
      type: 'staged-construction',
      spec: {
        type: 'staged-construction',
        stages: [{ name: '第 1 段', activateGroups: 'not-an-array' }],
      },
    },
  ]
  assert.throws(() => deriveAnalysisModel(malformed as unknown as StructModel), /document-malformed/)
})

/* ───────────────── P7.4：含连接 / 节点的组不能用于施工阶段 ───────────────── */

function deriveErrorOf(model: StructModel): string {
  try {
    deriveAnalysisModel(model)
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

test('施工阶段按组：组里有连接 → 显式拒绝（stage-group-non-member-references，点名组与计数）', () => {
  const model: StructModel = {
    ...document(membersWithGroupIds(), groups(), GROUP_STAGES),
    // 连接挂在组 32 上（该组第 2 阶段按组激活）。
    links: [
      {
        id: 41,
        positions: [
          [3, 0, 0],
          [3, 1, 0],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
        groupIds: [32],
      },
    ],
  }
  const message = deriveErrorOf(model)
  assert.match(message, /stage-group-non-member-references/)
  assert.match(message, /编组 32（第 2 段组）/)
  assert.match(message, /连接 1 条/)
  assert.match(message, /节点引用 0 个/)
})

test('施工阶段按组：组里有 nodeRefs → 显式拒绝并点名节点数', () => {
  const groupList = groups().map((group) =>
    group.id === 31 ? { ...group, nodeRefs: [[0, 0, 0]] } : group,
  ) as unknown as readonly Group[]
  const model = document(membersWithGroupIds(), groupList, GROUP_STAGES)
  const message = deriveErrorOf(model)
  assert.match(message, /stage-group-non-member-references/)
  assert.match(message, /编组 31（第 1 段组）/)
  assert.match(message, /节点引用 1 个/)
})

test('施工阶段按组：只含构件的组不受影响（连接/节点规则不扩大到普通场景）', () => {
  const model: StructModel = {
    ...document(membersWithGroupIds(), groups(), GROUP_STAGES),
    // 连接存在但不在任何组里：阶段展开只看组内成员，不应误报。
    links: [
      {
        id: 41,
        positions: [
          [0, 0, 0],
          [3, 0, 0],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
      },
    ],
  }
  const derived = deriveAnalysisModel(model)
  assert.equal(derived.stages?.length, 4, '按组阶段仍然能派生')
})
