import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import { StructSolverRegistryImpl } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisModel,
  AnalysisType,
  StructSolverService,
} from '@building-in-one/bio-struct-analysis'
import {
  FEMRS_SUPPORTED_ANALYSIS_TYPES,
  FEMRS_SUPPORTED_TYPES,
  FemrsSolverPlugin,
} from '@building-in-one/bio-struct-solver-femrs'

/**
 * 求解器**插件装配**测试（不是适配层测试，也不是真机求解测试）。
 *
 * 存在的理由：适配层（`FemrsSolver`）与插件（`FemrsSolverPlugin`）都实现
 * `StructSolverService`，但注册表里放的是**插件**。插件若漏转发一个可选字段，
 * 适配层自己的测试全绿、真实装配却选不出求解器。
 *
 * 本任务就踩到了：插件曾经只声明 `supportedTypes`，没有转发
 * `supportedAnalysisTypes`；该字段缺省语义是 `['linear']`，于是真实装配下
 * modal / buckling / time-history / nonlinear-static / p-delta 全部 no-solver。
 * 所有真机测试都直接 `new FemrsSolver(...)` 注册，恰好绕过了插件层。
 *
 * 本文件**不加载/不求解内核**（`femrsModule` 指向不存在的路径也无所谓：
 * `pick` 只读声明，内核是懒加载的），因此无需 WASM 产物。
 */

/** 六类分析类型各一个最小模型；pick 只关心 `analysisType` 与单元类型。 */
const ANALYSIS_TYPES: readonly AnalysisType[] = [
  'linear',
  'nonlinear-static',
  'p-delta',
  'modal',
  'buckling',
  'time-history',
]

/** 按求解能力类型构造一条 IR 工况（v4：类型在工况上）。 */
function caseOf(analysisType: AnalysisType): AnalysisCase {
  switch (analysisType) {
    case 'linear':
      return { name: '工况', type: 'linear-static', spec: { type: 'linear-static' } } as AnalysisCase
    case 'modal':
      return {
        name: '工况',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
      } as AnalysisCase
    case 'buckling':
      return {
        name: '工况',
        type: 'buckling',
        spec: { type: 'buckling', numModes: 3, referenceCase: '参考' },
      } as AnalysisCase
    case 'time-history':
      return {
        name: '工况',
        type: 'time-history',
        spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 10 },
      } as AnalysisCase
    case 'nonlinear-static':
    case 'p-delta':
    case 'arc-length':
    case 'pushover':
      return {
        name: '工况',
        type: 'nonlinear-static',
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 20,
          loadApplication: 'full',
          ...(analysisType === 'nonlinear-static' ? {} : { solution: analysisType }),
        },
      } as AnalysisCase
    default:
      throw new Error(`modelOf 不支持 ${analysisType}`)
  }
}

function modelOf(analysisType: AnalysisType): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 4] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: { E: 3.0e10, bDir: [1, 0, 0], hDir: [0, 1, 0] },
      },
    ],
    cases: [caseOf(analysisType)],
  }
}

/**
 * 用 cordis 装配一次真实插件。
 *
 * `provide('structSolvers')` 必须早于 `plugin()`：`FemrsSolverPlugin.inject`
 * 依赖这个槽位，插件在槽位就绪前不会启动。
 */
async function assemble(): Promise<{
  readonly registry: StructSolverRegistryImpl
  readonly scope: { dispose(): Promise<void> }
}> {
  const ctx = new Context()
  const registry = new StructSolverRegistryImpl()
  ctx.provide('structSolvers', registry)
  // 路径不必存在：本文件只验证声明转发，不调用 solve。
  const scope = await ctx.plugin(FemrsSolverPlugin, {
    femrsModule: '/nonexistent/femrs-plugin-test.js',
  })
  return { registry, scope }
}

test('插件装配：supportedTypes / supportedAnalysisTypes 都转发给注册表（六类全在）', async () => {
  const { registry, scope } = await assemble()
  try {
    const solver = registry.get('femrs')
    assert.ok(solver !== undefined, '插件应把自身登记为 femrs 求解器')

    // 直接钉住两个能力声明：漏转发 supportedAnalysisTypes 时，注册表会按缺省
    // `['linear']` 处理，非静力分析在真实装配下全部 no-solver（本任务踩过的坑）。
    assert.deepEqual(
      [...(solver.supportedAnalysisTypes ?? [])],
      [...FEMRS_SUPPORTED_ANALYSIS_TYPES],
      '插件必须转发全部分析类型；漏一个就有一类分析在真实装配下不可用',
    )
    assert.deepEqual([...solver.supportedTypes], [...FEMRS_SUPPORTED_TYPES])
    assert.ok(solver.supportedAnalysisTypes?.includes('p-delta'), 'P-Δ 必须在转发列表里')
  } finally {
    await scope.dispose()
  }
})

test('插件装配：六类分析各 pick 一次都不返回 no-solver', async () => {
  const { registry, scope } = await assemble()
  try {
    for (const analysisType of ANALYSIS_TYPES) {
      const pick = registry.pick(modelOf(analysisType))
      assert.equal(
        pick.ok,
        true,
        `${analysisType} 应能选中 femrs，实际：${pick.ok ? '' : `${pick.reason} / ${pick.message}`}`,
      )
      if (!pick.ok) continue
      assert.equal(pick.solver.solverId, 'femrs')
    }
  } finally {
    await scope.dispose()
  }
})

test('反例有牙：不声明 supportedAnalysisTypes 的求解器在五类非静力下确实 no-solver', () => {
  // 这条反例与上面两条互补：证明"漏转发"真的会让 pick 失败，
  // 而不是测试本身无论声明如何都会通过。
  const registry = new StructSolverRegistryImpl()
  registry.register({
    solverId: 'static-only',
    solverVersion: '0.0.0-test',
    supportedTypes: ['frame3d'],
    solve: async () => {
      throw new Error('反例求解器不应被调用')
    },
  } satisfies StructSolverService)

  const linear = registry.pick(modelOf('linear'))
  assert.equal(linear.ok, true, '缺省 = linear 是契约，线性模型仍应能选到它')

  for (const analysisType of ANALYSIS_TYPES.filter((type) => type !== 'linear')) {
    const pick = registry.pick(modelOf(analysisType))
    assert.equal(pick.ok, false, `${analysisType} 不应选中只声明 linear 的求解器`)
    if (!pick.ok) assert.equal(pick.reason, 'no-solver')
  }
})
