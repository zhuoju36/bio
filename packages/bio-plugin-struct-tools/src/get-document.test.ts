/**
 * `struct.get_document`：v7 文档摘要的分页、过滤、可选块与畸形参数。
 *
 * 这是**纯函数**测试：不给它浏览器、不给它求解器，直接构造 v7 文档。
 * 关键决策点都钉住：大文档不能一次吐完、未知 kind 不当成过滤器、
 * include 缺省不返回 joints/支座/荷载、负 offset / 非整数 limit 不抛错；
 * 构件摘要给 **joint id**（v7 身份），不再给 points / corners。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid, runTool } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import {
  DOCUMENT_INCLUDES,
  MEMBER_PAGE_DEFAULT,
  MEMBER_PAGE_MAX,
  SHORT_LIST_CAP,
  getDocumentTool,
  summarizeDocument,
} from './get-document.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 一根框架 + 一个体块（4 joint）+ 两个荷载样式 + 一个工况 + 一个组合。 */
function document(overrides: Partial<ProjectDocumentV8> = {}): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '门式刚架（get_document 测试）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
    nextJointId: 5,
    joints: [
      // 支座是结点属性（ADR-0057）：文档里没有 supports[]，只有 joint.support。
      { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [0, 0, 1] },
      { id: 4, coords: [0, 1, 1] },
    ],
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'GJ-1',
        sectionId: 'sec-2',
        joints: [1, 2],
      },
      {
        id: 2,
        kind: 'solid',
        name: '基础块',
        joints: [1, 2, 3, 4],
      },
    ],
    frameSections: [
      {
        id: 'sec-2',
        name: 'H400×200',
        family: 'frame',
        kind: 'uniform',
        parts: [
          {
            id: 'part-1',
            role: 'steel',
            materialId: 'mat-3',
            shape: 'I',
            height: 0.4,
            flangeWidth: 0.2,
            webThickness: 0.008,
            flangeThickness: 0.013,
            bottomFlangeWidth: 0.2,
            bottomFlangeThickness: 0.013,
          },
        ],
      },
    ],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [
      {
        id: 'mat-3',
        name: 'Q355',
        kind: 'steel',
        grade: 'Q355',
        elastic: { E: 2.06e8, nu: 0.3, density: 7850 / 9.80665 },
      },
    ],
    groups: [],
    patterns: [
      {
        id: 6,
        name: '恒载',
        kind: 'dead',
        selfWeightMultiplier: 1,
        loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -10_000 }],
      },
      {
        id: 8,
        name: '风载',
        kind: 'wind',
        loads: [{ kind: 'nodal', joint: 1, components: { fx: 20_000 } }],
      },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: '恒载', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [{ name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } }],
    analysisConfig: {
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
    ...overrides,
  }
}

/** 造 n 根框架构件（大文档上限用）；每根占两个独立 joint。 */
function manyMembers(count: number): ProjectDocumentV8 {
  return document({
    joints: Array.from({ length: count * 2 }, (_unused, index) => ({
      id: index + 1,
      coords: [index, 0, 0] as const,
    })),
    members: Array.from({ length: count }, (_unused, index) => ({
      id: index + 1,
      kind: 'frame' as const,
      joints: [index * 2 + 1, index * 2 + 2],
    })),
    nextId: count + 1,
    nextJointId: count * 2 + 1,
  })
}

/* ────────────────────────────── 摘要 ────────────────────────────── */

test('摘要：文档标识、单位、计数与构件清单（joint id，不是坐标）', () => {
  const doc = document()
  const summary = summarizeDocument(doc)

  assert.equal(summary.guid, doc.guid)
  assert.equal(summary.name, '门式刚架（get_document 测试）')
  assert.equal(summary.formatVersion, FORMAT_VERSION)
  assert.equal(summary.units, 'SI')
  assert.equal(summary.counts.members, 2)
  assert.deepEqual(summary.counts.membersByKind, { frame: 1, surface: 0, solid: 1, link: 0, cable: 0 })
  assert.equal(summary.counts.joints, 4)
  assert.equal(summary.counts.supports, 1)
  assert.equal(summary.counts.loads, 2)
  assert.equal(summary.counts.patterns, 2)
  assert.equal(summary.counts.cases, 1)
  assert.equal(summary.counts.combinations, 1)

  assert.equal(summary.members.total, 2)
  assert.equal(summary.members.offset, 0)
  assert.equal(summary.members.limit, MEMBER_PAGE_DEFAULT)
  assert.equal(summary.members.hasMore, false)
  assert.deepEqual(summary.members.items[0], {
    id: 1,
    kind: 'frame',
    name: 'GJ-1',
    sectionId: 'sec-2',
    joints: [1, 2],
  })
  assert.equal('points' in (summary.members.items[0] ?? {}), false)
  assert.equal('corners' in (summary.members.items[0] ?? {}), false)

  assert.deepEqual(summary.patterns, [
    { id: 6, name: '恒载', kind: 'dead', count: 1, selfWeightMultiplier: 1 },
    { id: 8, name: '风载', kind: 'wind', count: 1 },
  ])
  assert.deepEqual(summary.cases, [{ name: '恒载', type: 'linear-static', patternCount: 1 }])
  assert.deepEqual(summary.combinations, [
    { name: '基本组合', kind: 'linear-add', factorCount: 2 },
  ])
})

test('B-09 摘要：组合的 responseSpectrumRule 与 frequent 类别原样带出', () => {
  const summary = summarizeDocument(
    document({
      loadCombinations: [
        {
          name: '双向地震',
          kind: 'linear-add',
          category: 'frequent',
          responseSpectrumRule: 'srss-0.85',
          factors: { 恒载: 1.4 },
        },
        { name: '默认组合', kind: 'linear-add', factors: { 恒载: 1 } },
      ],
    }),
  )
  assert.deepEqual(summary.combinations, [
    {
      name: '双向地震',
      kind: 'linear-add',
      category: 'frequent',
      responseSpectrumRule: 'srss-0.85',
      factorCount: 1,
    },
    { name: '默认组合', kind: 'linear-add', factorCount: 1 },
  ])
})

test('摘要：缺省不返回 joints / 支座 / 荷载明细（各自按 include 请求）', () => {
  const summary = summarizeDocument(document())
  assert.equal(summary.joints, undefined)
  assert.equal(summary.supports, undefined)
  assert.equal(summary.loads, undefined)
})

test('摘要：include 返回 joints（id + 坐标）、支座（joint id）与按 kind/pattern 的荷载计数', () => {
  const summary = summarizeDocument(document(), {
    include: ['joints', 'supports', 'loads'],
  })

  assert.deepEqual(summary.joints, {
    total: 4,
    returned: 4,
    truncated: false,
    items: [
      // 支座 / 局部坐标系是结点属性：有才输出，自由结点不多带字段。
      { id: 1, coords: [0, 0, 0], support: 'fixed' },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [0, 0, 1] },
      { id: 4, coords: [0, 1, 1] },
    ],
  })
  assert.deepEqual(summary.supports?.items, [{ joint: 1, preset: 'fixed' }])
  assert.equal(summary.loads?.total, 2)
  assert.deepEqual(summary.loads?.byKind, { dead: 1, wind: 1 })
  assert.deepEqual(summary.loads?.byPattern, [
    { id: 6, name: '恒载', kind: 'dead', count: 1 },
    { id: 8, name: '风载', kind: 'wind', count: 1 },
  ])
})

test('摘要：分页 offset/limit 与 hasMore', () => {
  const doc = document({
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [2, 0, 0] },
      { id: 4, coords: [3, 0, 0] },
    ],
    members: [
      { id: 1, kind: 'frame', joints: [1, 2] },
      { id: 2, kind: 'frame', joints: [2, 3] },
      { id: 3, kind: 'frame', joints: [3, 4] },
    ],
  })

  const first = summarizeDocument(doc, { limit: 2 })
  assert.deepEqual(first.members.items.map((item) => item.id), [1, 2])
  assert.equal(first.members.hasMore, true)

  const second = summarizeDocument(doc, { limit: 2, offset: 2 })
  assert.deepEqual(second.members.items.map((item) => item.id), [3])
  assert.equal(second.members.hasMore, false)
  assert.equal(second.members.offset, 2)
})

test('摘要：kind 过滤只影响构件清单，不影响总计数', () => {
  const summary = summarizeDocument(document(), { kind: 'solid' })
  assert.deepEqual(summary.members.items.map((item) => item.id), [2])
  assert.equal(summary.members.total, 1)
  assert.equal(summary.counts.members, 2)
  assert.equal(summary.members.kind, 'solid')
})

test('摘要：大文档只吐一页（默认 100 / 上限 500）', () => {
  const doc = manyMembers(9_800)

  const defaultPage = summarizeDocument(doc)
  assert.equal(defaultPage.counts.members, 9_800)
  assert.equal(defaultPage.counts.joints, 19_600)
  assert.equal(defaultPage.members.items.length, MEMBER_PAGE_DEFAULT)
  assert.equal(defaultPage.members.hasMore, true)

  const capped = summarizeDocument(doc, { limit: MEMBER_PAGE_MAX + 1 })
  assert.equal(capped.members.limit, MEMBER_PAGE_MAX)
  assert.equal(capped.members.items.length, MEMBER_PAGE_MAX)
})

test('摘要：joints/支座列表有硬上限，超出时显式 truncated', () => {
  // 支座是结点属性：要造 N 个支座就得有 N 个带 support 的结点。
  const supportedJoints = Array.from({ length: SHORT_LIST_CAP + 5 }, (_unused, index) => ({
    id: index + 1,
    coords: [index, 0, 0] as const,
    support: { preset: 'fixed' as const },
  }))
  const summary = summarizeDocument(
    document({ joints: supportedJoints, nextJointId: SHORT_LIST_CAP + 6 }),
    { include: ['supports'] },
  )

  assert.equal(summary.supports?.total, SHORT_LIST_CAP + 5)
  assert.equal(summary.supports?.returned, SHORT_LIST_CAP)
  assert.equal(summary.supports?.truncated, true)
})

test('摘要：畸形参数退回缺省并继续，不抛 TypeError', () => {
  const doc = document()
  const summary = summarizeDocument(doc, {
    limit: -5,
    offset: Number.NaN,
    kind: 'beam' as never,
    include: ['joints', '不存在的块'] as never,
  })

  assert.equal(summary.members.limit, MEMBER_PAGE_DEFAULT)
  assert.equal(summary.members.offset, 0)
  assert.equal(summary.members.kind, undefined)
  assert.equal(summary.counts.members, 2)
  // 未知 include 被忽略，已知的那个照常返回
  assert.notEqual(summary.joints, undefined)
})

test('工具：注册名/影响面/参数 schema，调用走 analysis.document()', async () => {
  const doc = document()
  // 只需服务面里的 document()；本用例不触发编排/求解，所以断言是安全的。
  const analysis = { document: () => doc } as unknown as StructAnalysisService
  const tool = getDocumentTool({ analysis })

  assert.equal(tool.name, 'struct.get_document')
  assert.equal(tool.execution, 'server')
  assert.equal(tool.impact, 'read')
  assert.deepEqual(Object.keys(tool.parameters), ['limit', 'offset', 'kind', 'include'])
  assert.deepEqual(tool.parameters['include']?.type, 'array')
  assert.deepEqual(DOCUMENT_INCLUDES, ['joints', 'supports', 'loads'])

  const outcome = await runTool(tool, { limit: 1, kind: 'frame' }, {
    callId: 'test-get-document',
    caller: 'agent',
  })
  assert.equal(outcome.ok, true, outcome.ok === false ? outcome.error : '')
  if (outcome.ok) {
    const value = outcome.value as { readonly name: string; readonly members: { readonly returned: number } }
    assert.equal(value.name, doc.name)
    assert.equal(value.members.returned, 1)
    assert.match(outcome.content[0]?.text ?? '', /v9 摘要/)
  }
})

test('工具：未打开文档时把编排层的错误原样回给模型', async () => {
  const analysis = {
    document: () => {
      throw new Error('还没有打开文档：请先打开一个项目')
    },
  } as unknown as StructAnalysisService
  const outcome = await runTool(getDocumentTool({ analysis }), {}, {
    callId: 'test-get-document-missing',
    caller: 'agent',
  })
  assert.equal(outcome.ok, false)
  if (!outcome.ok) assert.match(outcome.error, /还没有打开文档/)
})

test('摘面构件：joints 与 surfaceBehavior 一起返回，AI 不用再猜几何', () => {
  const base = document()
  const doc: ProjectDocumentV8 = {
    ...base,
    nextJointId: 8,
    joints: [
      ...base.joints,
      { id: 5, coords: [0, 0, 0] },
      { id: 6, coords: [4, 0, 0] },
      { id: 7, coords: [4, 3, 0] },
    ],
    members: [
      ...base.members,
      {
        id: 5,
        kind: 'surface',
        name: '板 B1',
        sectionId: 'sec-9',
        joints: [5, 6, 7],
        surface: { behavior: 'plate' },
      },
    ],
    surfaceSections: [
      {
        id: 'sec-9',
        name: '板 150',
        family: 'surface',
        kind: 'uniform',
        parts: [
          { id: 'part-1', role: 'concrete', materialId: 'mat-3', shape: 'rect', width: 0.15, height: 0.15 },
        ],
        thickness: 0.15,
      },
    ],
  }
  const summary = summarizeDocument(doc, { kind: 'surface' })
  assert.equal(summary.members.items.length, 1)
  assert.deepEqual(summary.members.items[0]?.joints, [5, 6, 7])
  assert.equal(summary.members.items[0]?.surfaceBehavior, 'plate')
  assert.equal('points' in (summary.members.items[0] ?? {}), false)
  assert.equal('corners' in (summary.members.items[0] ?? {}), false)
})

test('documentCounts：统计包含 cable 类型构件', () => {
  const base = document()
  const doc: ProjectDocumentV8 = {
    ...base,
    members: [
      ...base.members,
      {
        id: 10,
        kind: 'cable',
        name: '拉索 C1',
        sectionId: 'sec-cable',
        joints: [1, 2],
      },
    ],
  }
  const summary = summarizeDocument(doc, {})
  assert.equal(summary.counts.membersByKind.cable, 1)
})
