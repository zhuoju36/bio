/**
 * `struct.get_document`：文档摘要的分页、过滤、可选块与畸形参数。
 *
 * 这是**纯函数**测试：不给它浏览器、不给它求解器，直接构造文档。
 * 关键决策点都钉住：大文档不能一次吐完、未知 kind 不当成过滤器、
 * include 缺省不返回节点/支座/荷载、负 offset / 非整数 limit 不抛错。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid, runTool } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument } from '@building-in-one/bio-struct-analysis'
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

/** 一根框架 + 一个体块 + 两个荷载样式 + 一个工况 + 一个组合。 */
function document(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '门式刚架（get_document 测试）',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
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
        kind: 'solid',
        name: '基础块',
        points: [
          [0, 0, 0],
          [0, 0, 1],
        ],
      },
    ],
    frameSections: [{ id: 2, name: 'H400×200', shape: 'h', params: { h: 0.4, b: 0.2 } }],
    surfaceSections: [],
    materials: [{ id: 3, name: 'Q355', kind: 'steel', E: 2.06e11 }],
    groups: [],
    supports: [
      {
        id: 4,
        target: { kind: 'member-end', member: 1, end: 'i' },
        preset: 'fixed',
      },
    ],
    isolatedNodes: [
      [0, 0, 0],
      [6, 0, 0],
    ],
    patterns: [
      {
        id: 6,
        name: '恒载',
        kind: 'dead',
        selfWeightMultiplier: 1,
        loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -10_000 }],
      },
      {
        id: 8,
        name: '风载',
        kind: 'wind',
        loads: [{ kind: 'nodal', member: 1, end: 'i', components: { fx: 20_000 } }],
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

/** 造 n 根框架构件（大文档上限用）。 */
function manyMembers(count: number): ProjectDocument {
  return document({
    members: Array.from({ length: count }, (_unused, index) => ({
      id: index + 1,
      kind: 'frame' as const,
      points: [
        [index, 0, 0],
        [index + 1, 0, 0],
      ] as const,
    })),
    nextId: count + 1,
  })
}

/* ────────────────────────────── 摘要 ────────────────────────────── */

test('摘要：文档标识、单位、计数与构件清单', () => {
  const doc = document()
  const summary = summarizeDocument(doc)

  assert.equal(summary.guid, doc.guid)
  assert.equal(summary.name, '门式刚架（get_document 测试）')
  assert.equal(summary.formatVersion, FORMAT_VERSION)
  assert.equal(summary.units, 'SI')
  assert.equal(summary.counts.members, 2)
  assert.deepEqual(summary.counts.membersByKind, { frame: 1, surface: 0, solid: 1 })
  assert.equal(summary.counts.nodes, 2)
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
    sectionId: 2,
    materialId: 3,
    points: [
      [0, 0, 0],
      [6, 0, 0],
    ],
  })

  assert.deepEqual(summary.patterns, [
    { id: 6, name: '恒载', kind: 'dead', count: 1, selfWeightMultiplier: 1 },
    { id: 8, name: '风载', kind: 'wind', count: 1 },
  ])
  assert.deepEqual(summary.cases, [{ name: '恒载', type: 'linear-static', patternCount: 1 }])
  assert.deepEqual(summary.combinations, [
    { name: '基本组合', kind: 'linear-add', factorCount: 2 },
  ])
})

test('摘要：缺省不返回节点 / 支座 / 荷载明细（各自按 include 请求）', () => {
  const summary = summarizeDocument(document())
  assert.equal(summary.nodes, undefined)
  assert.equal(summary.supports, undefined)
  assert.equal(summary.loads, undefined)
})

test('摘要：include 返回节点、支座与按 kind/pattern 的荷载计数', () => {
  const summary = summarizeDocument(document(), {
    include: ['nodes', 'supports', 'loads'],
  })

  assert.deepEqual(summary.nodes, {
    total: 2,
    returned: 2,
    truncated: false,
    items: [
      [0, 0, 0],
      [6, 0, 0],
    ],
  })
  assert.deepEqual(summary.supports?.items, [
    { id: 4, preset: 'fixed', target: { kind: 'member-end', member: 1, end: 'i' } },
  ])
  assert.equal(summary.loads?.total, 2)
  assert.deepEqual(summary.loads?.byKind, { dead: 1, wind: 1 })
  assert.deepEqual(summary.loads?.byPattern, [
    { id: 6, name: '恒载', kind: 'dead', count: 1 },
    { id: 8, name: '风载', kind: 'wind', count: 1 },
  ])
})

test('摘要：分页 offset/limit 与 hasMore', () => {
  const doc = document({
    members: [
      { id: 1, kind: 'frame', points: [[0, 0, 0], [1, 0, 0]] },
      { id: 2, kind: 'frame', points: [[1, 0, 0], [2, 0, 0]] },
      { id: 3, kind: 'frame', points: [[2, 0, 0], [3, 0, 0]] },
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
  assert.equal(defaultPage.members.items.length, MEMBER_PAGE_DEFAULT)
  assert.equal(defaultPage.members.hasMore, true)

  const capped = summarizeDocument(doc, { limit: MEMBER_PAGE_MAX + 1 })
  assert.equal(capped.members.limit, MEMBER_PAGE_MAX)
  assert.equal(capped.members.items.length, MEMBER_PAGE_MAX)
})

test('摘要：节点/支座列表有硬上限，超出时显式 truncated', () => {
  const supports = Array.from({ length: SHORT_LIST_CAP + 5 }, (_unused, index) => ({
    id: index + 1,
    target: { kind: 'member-end' as const, member: 1, end: 'i' as const },
    preset: 'fixed' as const,
  }))
  const summary = summarizeDocument(document({ supports }), { include: ['supports'] })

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
    include: ['nodes', '不存在的块'] as never,
  })

  assert.equal(summary.members.limit, MEMBER_PAGE_DEFAULT)
  assert.equal(summary.members.offset, 0)
  assert.equal(summary.members.kind, undefined)
  assert.equal(summary.counts.members, 2)
  // 未知 include 被忽略，已知的那个照常返回
  assert.notEqual(summary.nodes, undefined)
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
  assert.deepEqual(DOCUMENT_INCLUDES, ['nodes', 'supports', 'loads'])

  const outcome = await runTool(tool, { limit: 1, kind: 'frame' }, {
    callId: 'test-get-document',
    caller: 'agent',
  })
  assert.equal(outcome.ok, true, outcome.ok === false ? outcome.error : '')
  if (outcome.ok) {
    const value = outcome.value as { readonly name: string; readonly members: { readonly returned: number } }
    assert.equal(value.name, doc.name)
    assert.equal(value.members.returned, 1)
    assert.match(outcome.content[0]?.text ?? '', /已读取当前结构文档摘要/)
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

test('摘面构件：corners 与 surfaceBehavior 一起返回，AI 不用再猜几何', () => {
  const base = document()
  const surface = {
    id: 5,
    kind: 'surface' as const,
    name: '板 B1',
    sectionId: 9,
    materialId: 3,
    points: [[0, 0, 0], [4, 3, 0]] as const,
    corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0]] as const,
    surface: { behavior: 'plate' as const },
  }
  const doc: ProjectDocument = {
    ...base,
    nextId: 21,
    members: [...base.members, surface],
    surfaceSections: [{ id: 9, name: '板 150', params: { thickness: 0.15 } }],
  }
  const summary = summarizeDocument(doc, { kind: 'surface' })
  assert.equal(summary.members.items.length, 1)
  assert.deepEqual(summary.members.items[0]?.corners, [
    [0, 0, 0],
    [4, 0, 0],
    [4, 3, 0],
  ])
  assert.equal(summary.members.items[0]?.surfaceBehavior, 'plate')
  assert.deepEqual(summary.members.items[0]?.points, [
    [0, 0, 0],
    [4, 3, 0],
  ])
})
