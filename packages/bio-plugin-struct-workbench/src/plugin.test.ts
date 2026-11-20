import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import { newGuid } from '@zhuoju36/bio-sdk'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  StructSpecializationRegistry,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisModel,
  MaterialDef,
  ProjectDocument,
  SectionDef,
  SolveResult,
  StructSolverService,
} from '@zhuoju36/bio-struct-analysis'
import { FemrsSolverPlugin } from '@zhuoju36/bio-struct-solver-femrs'

import structWorkbenchPlugin from './index.ts'
import type { AnalysisRun } from './services.ts'

/**
 * cordis 装配：两个服务槽位、事件通道、femrs 插件的注册与注销。
 *
 * 这一层不重新验证编排语义（见 `workbench.test.ts`），只验证
 * "ctx 那一半"接对了：槽位名、依赖注入、事件载荷、dispose 的注销。
 */

const SECTION: SectionDef = {
  id: 2,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

const MATERIAL: MaterialDef = { id: 3, name: 'C30', kind: 'concrete', E: 3.0e10 }

function beamDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '悬臂梁',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 4,
    members: [
      {
        id: 1,
        kind: 'beam',
        name: 'B1',
        sectionId: 2,
        materialId: 3,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    sections: [SECTION],
    materials: [MATERIAL],
    groups: [],
    supports: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      type: 'linear',
      discretization: { segmentsPerMember: 1 },
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
    ...overrides,
  }
}

/** 最小替身求解器：只验证装配，不关心数值。 */
function fakeSolver(): StructSolverService {
  return {
    solverId: 'fake',
    solverVersion: '0.0.0-test',
    supportedTypes: ['frame3d'],
    solve: async (_model: AnalysisModel): Promise<SolveResult> => ({
      cases: {},
      provenance: {
        solverId: 'fake',
        solverVersion: '0.0.0-test',
        inputHash: 'fake',
        elementTypes: ['frame3d'],
        timestamp: new Date(0).toISOString(),
      },
    }),
  }
}

test('默认插件一次装载就提供 ctx.structSolvers 与 ctx.structAnalysis', async () => {
  const ctx = new Context()
  const fiber = await ctx.plugin(structWorkbenchPlugin)

  assert.ok(ctx.structSolvers, '装配根必须创建注册表服务')
  assert.ok(ctx.structAnalysis, '装配根必须暴露编排服务')

  // 注册表是活的：登记 / 查询 / 注销都要经过它。
  const handle = ctx.structSolvers.register(fakeSolver())
  assert.equal(ctx.structSolvers.get('fake')?.solverId, 'fake')
  handle()
  assert.equal(ctx.structSolvers.get('fake'), undefined)

  await fiber.dispose()
})

test('经 ctx 的编排可用，并按契约发 document-changed / result-changed', async () => {
  const ctx = new Context()
  const fiber = await ctx.plugin(structWorkbenchPlugin)
  ctx.structSolvers.register(fakeSolver())

  const invalidatedEvents: (readonly string[])[] = []
  const runs: AnalysisRun[] = []
  ctx.on('struct/document-changed', (payload) => {
    invalidatedEvents.push(payload.invalidated)
  })
  ctx.on('struct/result-changed', (payload) => {
    runs.push(payload.run)
  })

  ctx.structAnalysis.open(beamDocument())
  ctx.structAnalysis.edit((store) => store.setSection(1, undefined))
  assert.ok(
    (invalidatedEvents.at(-1) ?? []).length > 0,
    '编辑后必须经 cordis 发 document-changed，且带失效面',
  )

  // 改回可派生状态后再求解。
  ctx.structAnalysis.edit((store) => store.setSection(1, SECTION.id))
  const run = await ctx.structAnalysis.run()
  assert.equal(runs.length, 1)
  assert.equal(runs[0]?.inputHash, run.inputHash)
  assert.equal(ctx.structAnalysis.result()?.solverId, 'fake')

  await fiber.dispose()
})

test('femrs 插件 inject 注册表后登记自己，dispose 时注销', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)

  // 只给路径、不加载内核：登记发生在启内核之前，路径此时不必存在。
  const femrs = await ctx.plugin(FemrsSolverPlugin, {
    femrsModule: '/nonexistent/femrs.js',
  })
  assert.equal(ctx.structSolvers.get('femrs')?.solverId, 'femrs')
  assert.deepEqual(
    ctx.structSolvers.list().map((solver) => solver.solverId),
    ['femrs'],
  )

  await femrs.dispose()
  assert.equal(
    ctx.structSolvers.get('femrs'),
    undefined,
    'dispose 不注销会让热改配置后的新实例撞上"求解器已登记"',
  )
  assert.equal(ctx.structSolvers.list().length, 0)

  await workbench.dispose()
})

test('femrs 插件缺内核路径时显式失败，而不是静默登记一个算不了的求解器', async () => {
  const saved = process.env['FEMRS_MODULE']
  delete process.env['FEMRS_MODULE']
  try {
    const ctx = new Context()
    const workbench = await ctx.plugin(structWorkbenchPlugin)
    await assert.rejects(
      async () => {
        await ctx.plugin(FemrsSolverPlugin, {})
      },
      /缺少 femrs 的 wasm 路径/,
    )
    assert.equal(ctx.structSolvers.get('femrs'), undefined)
    await workbench.dispose()
  } finally {
    if (saved !== undefined) process.env['FEMRS_MODULE'] = saved
  }
})

test('可选注入点：ctx.structSpecializations 存在时被编排用于文档校验', async () => {
  const ctx = new Context()

  // 槽位由特化插件提供（T7）；这里用 ctx.provide 模拟，验证编排层确实取用了它。
  await ctx.plugin(function provideSpecializations(pluginCtx: Context) {
    const registry = new StructSpecializationRegistry()
    registry.register({ id: 'multistory', label: '多高层' })
    pluginCtx.provide('structSpecializations', registry)
  })

  const workbench = await ctx.plugin(structWorkbenchPlugin)
  ctx.structAnalysis.open(beamDocument({ specializations: ['multistory'] }))

  assert.equal(
    ctx.structAnalysis
      .check()
      .issues.some((issue) => issue.code === 'specialization-missing'),
    false,
    '装配的特化必须被 check() 看到，否则"没装"会被误报',
  )

  await workbench.dispose()
})

test('已提供但不像特化注册表的槽位：显式失败，不静默退回空注册表', async () => {
  const ctx = new Context()
  await ctx.plugin(function provideWrongSlot(pluginCtx: Context) {
    // 一个同名但不符合契约的对象：静默退回空注册表会把"装配错了"伪装成"插件没装"。
    pluginCtx.provide('structSpecializations', { has: () => false })
  })

  await assert.rejects(
    async () => {
      await ctx.plugin(structWorkbenchPlugin)
    },
    /structSpecializations 已提供/,
  )
})

test('已提供但不符合求解器注册表形状的 ctx.structSolvers：装配期显式失败', async () => {
  const ctx = new Context()
  await ctx.plugin(function provideWrongSolvers(pluginCtx: Context) {
    // 只给 list，缺 pick / register / get：不拦的话会装配成功，
    // 直到第一次 run() 才抛 `solvers.pick is not a function`。
    pluginCtx.provide('structSolvers', { list: () => [] })
  })

  await assert.rejects(
    async () => {
      await ctx.plugin(structWorkbenchPlugin)
    },
    /不符合 StructSolverRegistry 形状：缺少 pick \/ register \/ get 方法/,
  )
})
