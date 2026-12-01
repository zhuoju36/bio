/**
 * 大文档工具：sample / stats / query 的纯函数与工具边界。
 *
 * 钉住的是"AI 不能一上来读整份文档"这条产品约束：
 *  - 超过 500 构件 / 1000 荷载，`struct.get_document` 必须拒绝并指向三个新工具；
 *  - sample 永远只回前 N 个（上限 20）；
 *  - stats 给分组/范围/异常聚合；
 *  - query 只回一页 + 总数，参数畸形不抛异常；
 *  - 三个工具都是只读、服务端执行。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid, runTool } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { DocumentIssue, ProjectDocument } from '@building-in-one/bio-struct-analysis'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import {
  LARGE_DOCUMENT_LIMITS,
  documentScale,
  getDocumentTool,
  summarizeDocument,
} from './get-document.ts'
import {
  SAMPLE_COUNT_MAX,
  getDocumentSampleTool,
  getDocumentStatsTool,
  queryDocument,
  queryDocumentTool,
  sampleDocument,
  statsDocument,
} from './document-queries.ts'

function baseDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '大文档工具测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'GJ-1',
        sectionId: 2,
        materialId: 3,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'GJ-2',
        sectionId: 999,
        materialId: 888,
        points: [
          [6, 0, 0],
          [6, 3, 0],
        ],
      },
    ],
    frameSections: [{ id: 2, name: 'H400×200', shape: 'h', params: { h: 0.4, b: 0.2 } }],
    surfaceSections: [],
    materials: [{ id: 3, name: 'Q355', kind: 'steel', E: 2.06e11 }],
    groups: [],
    supports: [],
    isolatedNodes: [[0, 0, 0]],
    patterns: [
      {
        id: 6,
        name: '恒载',
        kind: 'dead',
        loads: [
          { kind: 'line', member: 1, direction: 'local-z', q: -10_000 },
          { kind: 'line', member: 2, direction: 'local-z', q: -20_000 },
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

function manyMembers(count: number): ProjectDocument {
  return baseDocument({
    members: Array.from({ length: count }, (_unused, index) => ({
      id: index + 1,
      kind: 'frame' as const,
      points: [
        [index, 0, 0],
        [index + 1, 0, 0],
      ] as const,
    })),
    patterns: [
      {
        id: 1000,
        name: '大恒载',
        kind: 'dead',
        loads: Array.from({ length: 1_500 }, (_unused, index) => ({
          kind: 'nodal' as const,
          member: index + 1,
          end: 'i' as const,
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
  assert.equal(sample.counts.members, 2_000)
  assert.equal(sample.counts.loads, 1_500)
  assert.equal(sample.scale.tooLarge, true)
  assert.equal(sample.loadScale.largestPatternCount, 1_500)
  assert.ok(sample.fields.members.includes('points'))
  assert.match(sample.hint, /不是全量/)
  // 没有把整个构件数组塞进返回。
  assert.ok(sample.samples.members.length < sample.counts.members)
})

test('stats：分组计数、长度范围、包围盒、缺失引用与 issues 聚合', () => {
  const issues: readonly DocumentIssue[] = [
    { code: 'member-degenerate', message: '构件 2 退化', severity: 'error', subject: 2 },
    { code: 'member-degenerate', message: '构件 3 退化', severity: 'error', subject: 3 },
    { code: 'section-missing', message: '截面缺失', severity: 'warning', subject: 2 },
  ]
  const stats = statsDocument(baseDocument(), issues)
  assert.equal(stats.members.byKind.frame, 2)
  assert.equal(stats.members.missingSection, 1)
  assert.equal(stats.members.missingMaterial, 1)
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

test('query：members 筛选/分页，loads 按样式定位，排序 desc 生效', () => {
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
