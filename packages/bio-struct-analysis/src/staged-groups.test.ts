/**
 * 施工阶段**按显式编组**激活 / 拆除的文档校验（ADR-0036）。
 *
 * 锁的决策点：
 *  - 只接受 `membership: 'explicit'`：resolved 组的成员是派生规则，不能当显式集合；
 *  - 未知组 / 空组 / 同阶段激活与拆除冲突 / 跨阶段重复激活 / 拆除未激活成员
 *    都显式失败，消息点名**编组**（用户要知道去改哪个组）；
 *  - 展开后含壳 / 实体 → 派生前置 fail-closed，给替代方案（P5.2 / 一次成型）；
 *  - 畸形输入（非数组 / 非正整数）报问题并继续，不抛 TypeError。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION_COORDINATE, StructSpecializationRegistry } from './index.ts'
import type {
  DocumentLoadCase,
  DocumentValidationReport,
  Group,
  ProjectDocument,
} from './index.ts'
import { validateForAnalysis, validateProjectDocument } from './validate-document.ts'

const REGISTRIES = { specializations: new StructSpecializationRegistry() }

function frame(id: number, z0: number, z1: number): ProjectDocument['members'][number] {
  return {
    id,
    kind: 'frame',
    name: `F${id}`,
    sectionId: 2,
    materialId: 3,
    points: [
      [0, 0, z0],
      [0, 0, z1],
    ],
  }
}

function shell(id: number): ProjectDocument['members'][number] {
  return {
    id,
    kind: 'surface',
    name: 'S1',
    sectionId: 4,
    materialId: 3,
    surface: { behavior: 'shell' },
    points: [
      [0, 0, 0],
      [3, 0, 4],
    ],
    corners: [
      [0, 0, 0],
      [3, 0, 0],
      [3, 0, 4],
      [0, 0, 4],
    ],
  }
}

function solid(id: number): ProjectDocument['members'][number] {
  return {
    id,
    kind: 'solid',
    name: 'V1',
    materialId: 3,
    points: [
      [0, 0, 0],
      [1, 0, 1],
    ],
    vertices: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ],
  }
}

interface StageFields {
  readonly name: string
  readonly activates?: readonly number[]
  readonly deactivates?: readonly number[]
  readonly activateGroups?: readonly number[]
  readonly deactivateGroups?: readonly number[]
  readonly loads?: readonly { readonly pattern: string; readonly factor?: number }[]
}

function stagedCase(name: string, stages: readonly StageFields[]): DocumentLoadCase {
  return {
    name,
    type: 'staged-construction',
    spec: { type: 'staged-construction', stages },
  }
}

function stage(name: string, fields: Omit<StageFields, 'name'>): DocumentLoadCase {
  return stagedCase(name, [{ name, ...fields }])
}

function baseDocument(args: {
  readonly members?: readonly ProjectDocument['members'][number][]
  readonly groups?: readonly Group[]
  readonly cases: readonly DocumentLoadCase[]
}): ProjectDocument {
  const members = args.members ?? [frame(1, 0, 4), frame(2, 4, 8)]
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '施工阶段按组校验夹具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members,
    frameSections: [
      { id: 2, name: '柱 400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } },
    ],
    surfaceSections: [{ id: 4, name: '板 150', params: { thickness: 0.15 } }],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 }],
    groups: args.groups ?? [],
    supports: [],
    patterns: [],
    loadCases: args.cases,
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function explicitGroup(id: number, name: string): Group {
  return { id, kind: 'group', name, membership: 'explicit', attributes: {} }
}

function reportOf(doc: ProjectDocument): DocumentValidationReport {
  return validateProjectDocument(doc, REGISTRIES)
}

function codes(report: DocumentValidationReport): string[] {
  return report.issues.map((issue) => issue.code)
}

function assertError(report: DocumentValidationReport, code: string, mustMention: readonly string[] = []): void {
  assert.equal(report.ok, false, `应当被拒绝；实际问题：${codes(report).join('、')}`)
  const issue = report.issues.find((candidate) => candidate.code === code)
  assert.ok(issue !== undefined, `应报 ${code}，实际 ${codes(report).join('、')}`)
  for (const text of mustMention) {
    assert.ok(issue.message.includes(text), `${code} 文案应包含「${text}」；实际：${issue.message}`)
  }
}

/* ─────────────────── 正例 ─────────────────── */

test('按组激活：合法显式编组 + 成员非空 → 不报问题；展开结果不写进文档', () => {
  const doc = baseDocument({
    members: [frame(1, 0, 4), frame(2, 4, 8), { ...frame(3, 0, 4), groupIds: [12] }, { ...frame(4, 4, 8), groupIds: [12] }],
    groups: [explicitGroup(12, '二层柱')],
    cases: [stage('第 1 段', { activateGroups: [12] })],
  })
  const report = reportOf(doc)
  assert.equal(report.ok, true, codes(report).join('、'))
  // 文档里**没有**展开后的成员列表：阶段只有组 id，成员关系只在构件一侧。
  const spec = doc.loadCases[0]?.spec
  assert.equal(spec?.type, 'staged-construction')
  if (spec?.type === 'staged-construction') {
    assert.deepEqual(spec.stages[0]?.activateGroups, [12])
    assert.equal('activates' in (spec.stages[0] ?? {}), false)
  }
})

/* ─────────────────── 未知 / resolved / 空组 ─────────────────── */

test('未知组 → error，文案点名组 id 与"不存在"', () => {
  const report = reportOf(
    baseDocument({ cases: [stage('第 1 段', { activateGroups: [999] })] }),
  )
  assertError(report, 'stage-group-missing', ['999', '不存在'])
})

test('resolved 组 → error，文案点名组名与 ADR-0035（特化归属是派生规则）', () => {
  const report = reportOf(
    baseDocument({
      groups: [{ id: 5, kind: 'storey', name: '楼层 1', attributes: {} }],
      cases: [stage('第 1 段', { activateGroups: [5] })],
    }),
  )
  assertError(report, 'stage-group-not-explicit', ['楼层 1', 'ADR-0035', '派生规则'])
})

test('空组 → error，文案点名组并提示"先给该组加构件"', () => {
  const report = reportOf(
    baseDocument({
      groups: [explicitGroup(12, '空组')],
      cases: [stage('第 1 段', { activateGroups: [12] })],
    }),
  )
  assertError(report, 'stage-group-empty', ['空组', '先给该组加构件'])
})

/* ─────────────────── 同阶段 / 跨阶段集合规则 ─────────────────── */

test('同一阶段激活 ∩ 拆除 ≠ ∅ → error（组展开后与手写 id 一起判）', () => {
  const report = reportOf(
    baseDocument({
      members: [
        { ...frame(1, 0, 4), groupIds: [12] },
        { ...frame(2, 4, 8), groupIds: [12] },
      ],
      groups: [explicitGroup(12, '首层')],
      cases: [stage('第 1 段', { activateGroups: [12], deactivates: [2] })],
    }),
  )
  assertError(report, 'stage-member-both', ['2'])
})

test('跨阶段重复激活（第二次来自编组）→ error，文案点明"来自编组"', () => {
  const report = reportOf(
    baseDocument({
      members: [frame(1, 0, 4), { ...frame(2, 4, 8), groupIds: [12] }],
      groups: [explicitGroup(12, '二层柱')],
      cases: [
        stagedCase('施工', [
          { name: '第 1 段', activates: [1, 2] },
          { name: '第 2 段', activateGroups: [12] },
        ]),
      ],
    }),
  )
  assertError(report, 'stage-member-duplicate', ['2', '来自', '二层柱'])
})

test('拆除未激活成员（来自编组）→ error，文案点名编组', () => {
  const report = reportOf(
    baseDocument({
      members: [frame(1, 0, 4), { ...frame(2, 4, 8), groupIds: [12] }],
      groups: [explicitGroup(12, '未装组')],
      cases: [
        stagedCase('施工', [
          { name: '第 1 段', activates: [1] },
          { name: '第 2 段', deactivateGroups: [12] },
        ]),
      ],
    }),
  )
  assertError(report, 'stage-deactivate-inactive-member', ['2', '未装组'])
})

/* ─────────────────── 壳 / 实体：派生前置 fail-closed ─────────────────── */

test('编组含壳 → 允许（阶段求解器按线性壳处理，不再作为 2 结点前置拒绝）', () => {
  const report = reportOf(
    baseDocument({
      members: [{ ...shell(1), groupIds: [9] }, { ...frame(2, 4, 8), groupIds: [9] }],
      groups: [explicitGroup(9, '板组')],
      cases: [stage('第 1 段', { activateGroups: [9] })],
    }),
  )
  assert.equal(report.ok, true, codes(report).join('、'))
  assert.ok(!report.issues.some((issue) => issue.code === 'stage-group-non-2node'))
})

test('编组含实体 → error（同样的 fail-closed 口径）', () => {
  const report = reportOf(
    baseDocument({
      members: [{ ...solid(1), groupIds: [9] }],
      groups: [explicitGroup(9, '体块组')],
      cases: [stage('第 1 段', { activateGroups: [9] })],
    }),
  )
  assertError(report, 'stage-group-non-2node', ['体块组', 'solid', '2 结点单元'])
})

/* ─────────────────── 分析级：按组拆除也走"未实现" ─────────────────── */

test('分析级：deactivateGroups 与 deactivates 同口径 → case-stage-deactivation-not-implemented', () => {
  const doc = baseDocument({
    members: [{ ...frame(1, 0, 4), groupIds: [12] }, frame(2, 4, 8)],
    groups: [explicitGroup(12, '首层')],
    cases: [
      stagedCase('施工', [
        { name: '第 1 段', activates: [1, 2] },
        { name: '第 2 段', deactivateGroups: [12] },
      ]),
    ],
  })
  const report = validateForAnalysis(doc, REGISTRIES)
  assertError(report, 'case-stage-deactivation-not-implemented', ['deactivateGroups', '单调增长'])
})

/* ─────────────────── 畸形输入：报问题、不抛 ─────────────────── */

test('畸形输入：activateGroups 不是数组 / 含非正整数 → 报问题并继续，不抛 TypeError', () => {
  const malformed = {
    ...baseDocument({ cases: [] }),
    loadCases: [
      {
        name: '坏阶段',
        type: 'staged-construction',
        spec: {
          type: 'staged-construction',
          stages: [
            { name: 's1', activates: [1], activateGroups: 'not-an-array' },
            { name: 's2', activates: [2], activateGroups: [0, Number.NaN, 1.5] },
          ],
        },
      },
    ],
  } as unknown as ProjectDocument
  const report = reportOf(malformed)
  assert.equal(report.ok, false)
  assert.ok(
    report.issues.some((issue) => issue.code === 'stage-groups-malformed') &&
      report.issues.some((issue) => issue.code === 'stage-group-id-invalid'),
    codes(report).join('、'),
  )
})
