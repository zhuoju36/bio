import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CoordinateMemberV8,
  DocumentV8CoordinateSource,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'

import { MULTISTORY_SPECIALIZATION, MultistoryPlugin } from './index.ts'
import { storeyKind } from './storey.ts'

/**
 * cordis 装配：本插件只做两件事——向 workbench 提供的两个注册表登记能力，
 * 并在 dispose 时**真的**注销。
 *
 * 这里不重复验证 `resolve()` / 指标口径（见 `storey.test.ts` 与
 * `metrics.test.ts`），只验证"槽位接对了没有"与"注销是不是真注销"。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

function blankDocument(overrides: Partial<DocumentV8CoordinateSource> = {}): ProjectDocumentV8 {
  // 夹具仍用坐标写法（可读性更好），进产品前由构造核心 `documentV8FromCoordinates` 落成 v8
  // （不经过打开迁移入口）。v8 的截面 / 材料已是 parts / 独立对象口径。
  const document: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '装配测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: ['multistory'],
    codes: [],
    nextId: 1,
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
  return documentV8FromCoordinates(document).document
}

function member(id: number, kind: CoordinateMemberV8['kind'], points: readonly Point3[]): CoordinateMemberV8 {
  return { id, kind, points }
}

function hasMissingSpecialization(ctx: Context): boolean {
  return ctx.structAnalysis.check().issues.some((issue) => issue.code === 'specialization-missing')
}

/* ─────────────────────────── 登记 ─────────────────────────── */

test('装载后：multistory 特化、storey 分组种类与三个指标都可查', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const plugin = await ctx.plugin(MultistoryPlugin)

  assert.deepEqual(
    { id: MULTISTORY_SPECIALIZATION.id, label: MULTISTORY_SPECIALIZATION.label },
    { id: 'multistory', label: '多高层' },
  )
  assert.equal(ctx.structSpecializations.get('multistory')?.label, '多高层')
  // 引用相等：注册表里必须是同一份 storeyKind。复制一份会让文档校验用的 attributes
  // 与实际 resolve() 的实现漂移（两份真相）。
  assert.equal(ctx.structSpecializations.findGroupKind('storey'), storeyKind)
  assert.deepEqual(Object.keys(storeyKind.attributes), ['elevation', 'height'])
  assert.equal(ctx.structMetrics.has('storey.member-count'), true)
  assert.equal(ctx.structMetrics.has('storey.drift-ratio'), true)
  assert.equal(ctx.structMetrics.has('storey.displacement-ratio'), true)

  await plugin.dispose()
  await workbench.dispose()
})

test('dispose 真注销：特化、分组种类、三个指标都消失，且可重新装载', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const plugin = await ctx.plugin(MultistoryPlugin)

  await plugin.dispose()

  assert.equal(ctx.structSpecializations.has('multistory'), false)
  assert.equal(ctx.structSpecializations.findGroupKind('storey'), undefined)
  assert.equal(ctx.structMetrics.has('storey.member-count'), false)
  assert.equal(ctx.structMetrics.has('storey.drift-ratio'), false)
  assert.equal(ctx.structMetrics.has('storey.displacement-ratio'), false)

  // 重新装载不撞"特化已登记/指标已登记"：漏注销会在这里炸出来。
  const again = await ctx.plugin(MultistoryPlugin)
  assert.equal(ctx.structSpecializations.findGroupKind('storey'), storeyKind)
  assert.equal(ctx.structMetrics.has('storey.drift-ratio'), true)
  assert.equal(ctx.structMetrics.has('storey.displacement-ratio'), true)

  await again.dispose()
  await workbench.dispose()
})

test('装载后文档不再报 specialization-missing；注销后如实恢复 warning', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  ctx.structAnalysis.open(blankDocument())
  assert.equal(hasMissingSpecialization(ctx), true, '没装时必须如实报告')

  const plugin = await ctx.plugin(MultistoryPlugin)
  assert.equal(hasMissingSpecialization(ctx), false, '装了之后 check() 立刻看得见（表是活的）')

  await plugin.dispose()
  assert.equal(hasMissingSpecialization(ctx), true, '注销后回到降级状态，不假装还在')

  await workbench.dispose()
})

test('登记进注册表的指标可经 ctx 直接计算（吃到 doc / model / result）', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const plugin = await ctx.plugin(MultistoryPlugin)

  const doc = blankDocument({
    members: [member(1, 'frame', [[0, 0, 0], [0, 0, 4]])],
    groups: [{ id: 11, kind: 'storey', name: '1层', order: 0, attributes: { elevation: 0, height: 4 } }],
    nextId: 12,
  })
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 4] },
    ],
    elements: [],
  }
  const result = {
    cases: {
      恒载: {
        kind: 'static' as const,
        result: { displacements: new Float64Array([0, 0, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, 0]) },
      },
    },
    combinations: {},
    statuses: {},
    problems: {},
    provenance: {
      solverId: 'test',
      solverVersion: '0.0.0',
      inputHash: 'deadbeef',
      elementTypes: ['frame3d'],
      timestamp: new Date(0).toISOString(),
    },
  }

  assert.deepEqual(ctx.structMetrics.get('storey.member-count')?.compute(doc, model, result), [
    { kind: 'value', target: { kind: 'group', id: 11 }, value: 1 },
  ])
  assert.deepEqual(ctx.structMetrics.get('storey.drift-ratio')?.compute(doc, model, result), [
    {
      kind: 'value',
      target: { kind: 'group', id: 11 },
      caseName: '恒载',
      value: 0.02 / 4,
    },
  ])

  await plugin.dispose()
  await workbench.dispose()
})

/* ─────────────────────────── 半登记回滚 ─────────────────────────── */

test('指标登记失败时回滚已登记的特化，不留"特化在、指标不在"的半登记状态', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)

  // 占住一个指标 id，让插件里的第二次 register 必然失败。
  const blocker = ctx.structMetrics.register({
    id: 'storey.member-count',
    label: '占位',
    compute: () => [],
  })

  await assert.rejects(async () => {
    await ctx.plugin(MultistoryPlugin)
  }, /指标已登记/)

  // 特化先登记、指标后登记：指标失败时必须把特化撤回，否则 check() 会以为
  // 插件装过，而验算永远缺 storey.drift-ratio。
  assert.equal(ctx.structSpecializations.has('multistory'), false)
  assert.equal(ctx.structSpecializations.findGroupKind('storey'), undefined)
  assert.equal(ctx.structMetrics.has('storey.member-count'), true, '占位指标属于调用方，不能被顺手注销')
  assert.equal(ctx.structMetrics.has('storey.drift-ratio'), false)
  assert.equal(ctx.structMetrics.has('storey.displacement-ratio'), false)

  blocker()
  await workbench.dispose()
})


test('装载后向 bio 门面登记四条 AI 工具与 /api/struct/multistory 路由，dispose 全部移除', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const tools: { name: string }[] = []
  const routes: { prefixes: readonly string[] }[] = []
  const toolActive = new Set()
  const routeActive = new Set()
  ctx.provide('bio', {
    tools: {
      register(tool: { name: string }) {
        tools.push(tool)
        const entry = { name: tool.name }
        toolActive.add(entry)
        return () => toolActive.delete(entry)
      },
    },
    http: {
      register(descriptor: { prefixes: readonly string[] }) {
        routes.push(descriptor)
        routeActive.add(descriptor)
        return () => routeActive.delete(descriptor)
      },
    },
  })
  const plugin = await ctx.plugin(MultistoryPlugin)
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      'struct.list_storeys',
      'struct.set_storey_groups',
      'struct.propose_storeys',
      'struct.storey_metrics',
    ],
  )
  assert.equal(routes.length, 1)
  assert.deepEqual(routes[0]?.prefixes, ['/api/struct/multistory'])
  assert.equal(toolActive.size, 4)
  assert.equal(routeActive.size, 1)

  await plugin.dispose()
  assert.equal(toolActive.size, 0, '工具必须随插件注销')
  assert.equal(routeActive.size, 0, 'HTTP 路由必须随插件注销')

  const again = await ctx.plugin(MultistoryPlugin)
  assert.equal(toolActive.size, 4)
  assert.equal(routeActive.size, 1)
  await again.dispose()
  await workbench.dispose()
})
