/**
 * 大文档工具：sample / stats / query 的纯函数与工具边界。
 *
 * 钉住的是"AI 不能一上来读整份文档"这条产品约束：
 *  - 超过 500 构件 / 1000 荷载，`struct.get_document` 必须拒绝并指向三个新工具；
 *  - sample 永远只回前 N 个（上限 20），v7 下 joint 样本同样受这个上限；
 *  - stats 给分组/范围/异常聚合（包围盒来自 joints）；
 *  - query 只回一页 + 总数，joints 集合返回 id + 坐标，参数畸形不抛异常；
 *  - 三个工具都是只读、服务端执行，直接消费 v7 文档。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid, runTool } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { DocumentIssue, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import {
  LARGE_DOCUMENT_LIMITS,
  documentScale,
  getDocumentTool,
  summarizeDocument,
} from './get-document.ts'
import {
  SAMPLE_COUNT_MAX,
  SAMPLE_FIELDS,
  getDocumentSampleTool,
  getDocumentStatsTool,
  queryDocument,
  queryDocumentTool,
  sampleDocument,
  statsDocument,
} from './document-queries.ts'

function baseDocument(overrides: Partial<ProjectDocumentV8> = {}): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '大文档工具测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    nextJointId: 4,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [6, 3, 0] },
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
        kind: 'frame',
        name: 'GJ-2',
        sectionId: 'sec-999',
        joints: [2, 3],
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
        loads: [
          { kind: 'line', member: 1, direction: 'local-v', q: -10_000 },
          { kind: 'line', member: 2, direction: 'local-v', q: -20_000 },
        ],
      },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: '不存在的样式', factor: 1 }],
        spec: { type: 'linear-static' },
      },
      {
        name: '恒载',
        type: 'linear-static',
        loads: [],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 不存在工况: 1.4 } },
      { name: '基本组合', kind: 'envelope', factors: {} },
    ],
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

function manyMembers(count: number): ProjectDocumentV8 {
  return baseDocument({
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
    patterns: [
      {
        id: 1000,
        name: '大恒载',
        kind: 'dead',
        loads: Array.from({ length: 1_500 }, (_unused, index) => ({
          kind: 'nodal' as const,
          joint: index + 1,
          components: { fz: -1000 },
        })),
      },
    ],
  })
}

test('阈值：500 构件 / 1000 荷载是 get_document 的硬边界', () => {
  assert.deepEqual(LARGE_DOCUMENT_LIMITS, { members: 500, loads: 1000 })
  const small = documentScale(baseDocument())
  assert.equal(small.tooLarge, false)
  assert.equal(small.members, 2)
  assert.equal(small.loads, 2)

  const bigMembers = documentScale(manyMembers(501))
  assert.equal(bigMembers.tooLarge, true)
  assert.equal(bigMembers.members, 501)
  assert.equal(bigMembers.loads, 1_500)
})

test('get_document：大文档拒绝整份摘要，并指向 sample/stats/query', async () => {
  const doc = manyMembers(501)
  const analysis = { document: () => doc } as unknown as StructAnalysisService
  const outcome = await runTool(getDocumentTool({ analysis }), {}, {
    callId: 'large-get-document',
    caller: 'agent',
  })
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.match(outcome.error, /文档过大/)
    assert.match(outcome.error, /struct\.get_document_sample/)
    assert.match(outcome.error, /struct\.get_document_stats/)
    assert.match(outcome.error, /struct\.query_document/)
  }

  // 小文档照常给摘要（政策只拦规模，不拦正常使用）。
  const small = await runTool(getDocumentTool({ analysis: { document: () => baseDocument() } as unknown as StructAnalysisService }), {}, {
    callId: 'small-get-document',
    caller: 'agent',
  })
  assert.equal(small.ok, true)
})

test('sample：只回前 N 个样本（上限 20），含计数/规模/字段特征/荷载规模', () => {
  const doc = manyMembers(2_000)
  const sample = sampleDocument(doc, { count: 999 })
  assert.equal(sample.samples.members.length, SAMPLE_COUNT_MAX)
  assert.equal(sample.samples.joints.length, SAMPLE_COUNT_MAX)
  assert.equal(sample.counts.members, 2_000)
  assert.equal(sample.counts.joints, 4_000)
  assert.equal(sample.counts.loads, 1_500)
  assert.equal(sample.scale.tooLarge, true)
  assert.equal(sample.loadScale.largestPatternCount, 1_500)
  assert.ok(sample.fields.members.includes('joints'))
  assert.ok(sample.fields.joints.includes('id'))
  assert.equal((sample.fields.members as readonly string[]).includes('points'), false)
  assert.match(sample.hint, /不是全量/)
  // 没有把整个构件数组塞进返回。
  assert.ok(sample.samples.members.length < sample.counts.members)
})

test('stats：分组计数、长度范围、包围盒（joints）、缺失引用与 issues 聚合', () => {
  const issues: readonly DocumentIssue[] = [
    { code: 'member-degenerate', message: '构件 2 退化', severity: 'error', subject: 2 },
    { code: 'member-degenerate', message: '构件 3 退化', severity: 'error', subject: 3 },
    { code: 'section-missing', message: '截面缺失', severity: 'warning', subject: 2 },
  ]
  const stats = statsDocument(baseDocument(), issues)
  assert.equal(stats.counts.joints, 3)
  assert.equal(stats.members.byKind.frame, 2)
  assert.equal(stats.members.byKind.link, 0)
  assert.equal(stats.members.missingSection, 1)
  assert.equal(stats.members.missingMaterial, 1)
  assert.equal(stats.members.length.min, 3)
  assert.equal(stats.members.length.max, 6)
  assert.deepEqual(stats.members.bbox?.min, [0, 0, 0])
  assert.deepEqual(stats.members.bbox?.max, [6, 3, 0])
  assert.equal(stats.loads.byKind.line, 2)
  assert.equal(stats.loads.qRange?.min, -20_000)
  assert.equal(stats.cases.duplicateNames[0], '恒载')
  assert.equal(stats.cases.missingPatternRefs, 1)
  assert.equal(stats.combinations.byKind['linear-add'], 1)
  assert.equal(stats.combinations.missingCaseRefs, 1)
  assert.equal(stats.issues.errorCount, 2)
  assert.equal(stats.issues.warningCount, 1)
  assert.equal(stats.anomalies[0]?.code, 'member-degenerate')
  assert.equal(stats.anomalies[0]?.count, 2)
})

test('query：members 筛选/分页，joints 给 id + 坐标，loads 按样式定位，排序 desc 生效', () => {
  const doc = baseDocument()
  const members = queryDocument(doc, {
    collection: 'members',
    where: { kind: 'frame' },
    limit: 1,
    offset: 1,
    sortBy: 'id',
  })
  assert.equal(members.total, 2)
  assert.equal(members.returned, 1)
  assert.equal(members.hasMore, false)
  assert.equal((members.items[0] as { id: number }).id, 2)
  assert.deepEqual((members.items[0] as { joints: number[] }).joints, [2, 3])
  assert.equal('points' in (members.items[0] as object), false)

  const joints = queryDocument(doc, { collection: 'joints', sortBy: 'id', limit: 2 })
  assert.equal(joints.total, 3)
  assert.equal(joints.returned, 2)
  assert.deepEqual(joints.items[0], { id: 1, coords: [0, 0, 0] })
  assert.deepEqual(joints.items[1], { id: 2, coords: [6, 0, 0] })

  const loads = queryDocument(doc, {
    collection: 'loads',
    where: { patternId: 6 },
    limit: 10,
  })
  assert.equal(loads.total, 2)
  assert.equal((loads.items[0] as { patternName: string }).patternName, '恒载')

  const desc = queryDocument(doc, {
    collection: 'members',
    sortBy: 'id',
    order: 'desc',
    limit: 1,
  })
  assert.equal((desc.items[0] as { id: number }).id, 2)
})

test('B-09 query/sample：组合 responseSpectrumRule 可见、可按它筛选，stats 按规则聚合', () => {
  const doc = baseDocument({
    loadCombinations: [
      {
        name: '双向',
        kind: 'linear-add',
        category: 'frequent',
        responseSpectrumRule: 'srss-0.85',
        factors: { 恒载: 1.4 },
      },
      { name: '正交', kind: 'linear-add', responseSpectrumRule: 'srss', factors: { 恒载: 1 } },
      { name: '默认', kind: 'linear-add', factors: { 恒载: 1 } },
    ],
  })
  assert.ok(SAMPLE_FIELDS.combinations.includes('responseSpectrumRule'))
  const sample = sampleDocument(doc)
  assert.equal(
    sample.samples.combinations.find((item) => item.name === '双向')?.responseSpectrumRule,
    'srss-0.85',
  )
  const summary = summarizeDocument(doc)
  assert.equal(
    summary.combinations.find((item) => item.name === '双向')?.responseSpectrumRule,
    'srss-0.85',
  )
  assert.equal(summary.combinations.find((item) => item.name === '双向')?.category, 'frequent')

  const stats = statsDocument(doc)
  assert.equal(stats.combinations.byResponseSpectrumRule['srss-0.85'], 1)
  assert.equal(stats.combinations.byResponseSpectrumRule['srss'], 1)
  assert.equal(stats.combinations.byCategory['frequent'], 1)

  const filtered = queryDocument(doc, {
    collection: 'combinations',
    where: { responseSpectrumRule: 'srss-0.85' },
  })
  assert.equal(filtered.total, 1)
  assert.equal((filtered.items[0] as { name: string }).name, '双向')
  assert.equal(
    (filtered.items[0] as { responseSpectrumRule?: string }).responseSpectrumRule,
    'srss-0.85',
  )
  const all = queryDocument(doc, { collection: 'combinations' })
  assert.equal(all.total, 3)
  assert.equal(
    (all.items.find((item) => (item as { name: string }).name === '默认') as {
      responseSpectrumRule?: string
    }).responseSpectrumRule,
    undefined,
  )
})

test('query：supports 从结点属性读（无支座 id），rigid-links 给 joint id，不再有 nodes 集合', () => {
  const doc = baseDocument({
    joints: [
      { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
      { id: 2, coords: [6, 0, 0], support: { preset: 'pinned' } },
      { id: 3, coords: [6, 3, 0] },
    ],
    rigidLinks: [{ id: 9, master: 1, slave: 3, dofs: 63 }],
  })
  // 排序键是 joint（没有支座 id）；一行 = 一个带支座的结点。
  const supports = queryDocument(doc, { collection: 'supports', sortBy: 'joint' })
  assert.deepEqual(supports.items, [
    { joint: 1, preset: 'fixed' },
    { joint: 2, preset: 'pinned' },
  ])
  const rigidLinks = queryDocument(doc, { collection: 'rigid-links' })
  assert.deepEqual(rigidLinks.items, [{ id: 9, master: 1, slave: 3, dofs: 63 }])

  // 旧集合名 `nodes` 已退役：退回缺省集合 members，而不是抛异常。
  const fallback = queryDocument(doc, { collection: 'nodes' as never, limit: 1 })
  assert.equal(fallback.collection, 'members')
  assert.equal(fallback.returned, 1)
})

test('query：畸形参数退回默认值，不抛异常', () => {
  const doc = baseDocument()
  assert.doesNotThrow(() =>
    queryDocument(doc, {
      collection: '不存在的集合' as never,
      limit: Number.NaN,
      offset: -5,
      where: { kind: 'frame', nameContains: 'GJ' },
      sortBy: 'id',
      order: 'sideways' as never,
    }),
  )
  const page = queryDocument(doc, { collection: 'members', limit: 1 })
  assert.equal(page.collection, 'members')
  assert.equal(page.returned, 1)
  assert.match(page.hint, /一页样本/)
})

test('工具：三个新工具都是 read/server，名字稳定', () => {
  const analysis = {
    document: () => baseDocument(),
    documentIssues: () => [],
  } as unknown as StructAnalysisService
  for (const [tool, name] of [
    [getDocumentSampleTool({ analysis }), 'struct.get_document_sample'],
    [getDocumentStatsTool({ analysis }), 'struct.get_document_stats'],
    [queryDocumentTool({ analysis }), 'struct.query_document'],
  ] as const) {
    assert.equal(tool.name, name)
    assert.equal(tool.impact, 'read')
    assert.equal(tool.execution, 'server')
    assert.ok(tool.output !== undefined)
  }
})

test('工具：sample/stats/query 在大文档上仍可调用并返回一页/计数', async () => {
  const doc = manyMembers(501)
  const analysis = {
    document: () => doc,
    documentIssues: () => [],
  } as unknown as StructAnalysisService
  const sample = await runTool(getDocumentSampleTool({ analysis }), { count: 3 }, {
    callId: 'sample',
    caller: 'agent',
  })
  assert.equal(sample.ok, true)
  if (sample.ok) assert.equal((sample.value as { samples: { members: unknown[] } }).samples.members.length, 3)

  const stats = await runTool(getDocumentStatsTool({ analysis }), {}, {
    callId: 'stats',
    caller: 'agent',
  })
  assert.equal(stats.ok, true)

  const query = await runTool(
    queryDocumentTool({ analysis }),
    { collection: 'members', limit: 2, where: { kind: 'frame' } },
    { callId: 'query', caller: 'agent' },
  )
  assert.equal(query.ok, true)
  if (query.ok) assert.equal((query.value as { returned: number }).returned, 2)

  // 对照：同一个文档走 get_document 会被拒绝。
  const full = await runTool(getDocumentTool({ analysis }), {}, {
    callId: 'full',
    caller: 'agent',
  })
  assert.equal(full.ok, false)
})

test('摘要：大文档的分页纯函数行为不因新阈值而改变（阈值只在 tools 层拦）', () => {
  const summary = summarizeDocument(manyMembers(9_800), { limit: 5 })
  assert.equal(summary.counts.members, 9_800)
  assert.equal(summary.members.returned, 5)
})
