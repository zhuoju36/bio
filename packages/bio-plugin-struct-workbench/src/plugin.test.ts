import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Context, Service } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CONVENTIONS,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  DocumentV8CoordinateSource,
  FrameSection,
  ProjectDocumentV8,
  SolveResult,
  StructMaterial,
  StructSolverService,
} from '@building-in-one/bio-struct-analysis'
import { FemrsSolverPlugin } from '@building-in-one/bio-struct-solver-femrs'

import structWorkbenchPlugin from './index.ts'
import type { AnalysisRun, StructDocumentChangedPayload } from './services.ts'

/**
 * cordis 装配：两个服务槽位、事件通道、femrs 插件的注册与注销。
 *
 * 这一层不重新验证编排语义（见 `workbench.test.ts`），只验证
 * "ctx 那一半"接对了：槽位名、依赖注入、事件载荷、dispose 的注销。
 */

const SECTION: FrameSection = {
  id: 'sec-2',
  name: '梁 300×600',
  family: 'frame',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-3', shape: 'rect', width: 0.3, height: 0.6 }],
}

/** v8 材料定义（id 由夹具给）：E kPa、density kN/m³。 */
const MATERIAL: Omit<StructMaterial, 'id'> = {
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 3.0e7, nu: 0.2, density: 25 },
}

function beamDocument(overrides: Partial<DocumentV8CoordinateSource> = {}): ProjectDocumentV8 {
  const source: DocumentV8CoordinateSource = {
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
        kind: 'frame',
        name: 'B1',
        sectionId: SECTION.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [{ ...MATERIAL, id: 'mat-3' }],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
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
  return documentV8FromCoordinates(source).document
}

/** 最小替身求解器：只验证装配，不关心数值。 */
function fakeSolver(): StructSolverService {
  return {
    solverId: 'fake',
    solverVersion: '0.0.0-test',
    supportedTypes: ['frame3d'],
    solve: async (_model: AnalysisModel): Promise<SolveResult> => ({
      cases: {},
      combinations: {},
      statuses: {},
      problems: {},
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

/**
 * 替身特化插件：**后装载**也能生效——它 inject 两个注册表，登记一种分组种类与一个指标。
 *
 * 这是给 T7 铺路的用例：如果注册表是"装配根读一次的快照"，
 * 晚装的特化注册完也不会被 `check()` 看见。
 */
class StoreySpecializationsPlugin extends Service {
  static inject = ['structSpecializations', 'structMetrics']

  constructor(ctx: Context) {
    super(ctx, 'fakeMultistory')

    const specialization = ctx.structSpecializations.register({
      id: 'multistory',
      label: '多高层',
      groupKinds: [{ kind: 'storey', label: '楼层', attributes: {}, resolve: () => [] }],
    })
    ctx.effect(() => () => specialization())

    const metric = ctx.structMetrics.register({
      id: 'storey.drift-ratio',
      label: '层间位移角',
      compute: () => [],
    })
    ctx.effect(() => () => metric())
  }
}

test('默认插件一次装载就提供 ctx.structSolvers / structSpecializations / structMetrics / structChecks / structLibraries / structAnalysis', async () => {
  const ctx = new Context()
  const fiber = await ctx.plugin(structWorkbenchPlugin)

  assert.ok(ctx.structSolvers, '装配根必须创建求解器注册表')
  assert.ok(ctx.structSpecializations, '装配根必须创建特化注册表')
  assert.ok(ctx.structMetrics, '装配根必须创建指标注册表')
  assert.ok(ctx.structChecks, '装配根必须创建验算注册表')
  assert.ok(ctx.structLibraries, '装配根必须创建材料/截面库注册表')
  assert.ok(ctx.structAnalysis, '装配根必须暴露编排服务')

  // 五个注册表都是活的：登记 / 查询 / 注销都要经过它们。
  const solver = ctx.structSolvers.register(fakeSolver())
  assert.equal(ctx.structSolvers.get('fake')?.solverId, 'fake')
  solver()
  assert.equal(ctx.structSolvers.get('fake'), undefined)

  assert.equal(typeof ctx.structSolvers.pick, 'function', '求解器注册表形状可用')
  assert.equal(typeof ctx.structSpecializations.findGroupKind, 'function', '特化注册表形状可用')
  assert.equal(typeof ctx.structMetrics.has, 'function', '指标注册表形状可用')
  assert.equal(typeof ctx.structChecks.has, 'function', '验算注册表形状可用')
  assert.equal(typeof ctx.structLibraries.has, 'function', '库注册表形状可用')
  assert.deepEqual(ctx.structAnalysis.checkSpecs(), [], '没装规范插件时没有已登记的验算')

  const specialization = ctx.structSpecializations.register({ id: 'probe', label: '探针' })
  assert.equal(ctx.structSpecializations.has('probe'), true)
  specialization()
  assert.equal(ctx.structSpecializations.has('probe'), false)

  const metric = ctx.structMetrics.register({
    id: 'probe.metric',
    label: '探针指标',
    compute: () => [],
  })
  assert.equal(ctx.structMetrics.has('probe.metric'), true)
  metric()
  assert.equal(ctx.structMetrics.has('probe.metric'), false)

  const check = ctx.structChecks.register({
    id: 'probe.check',
    label: '探针验算',
    code: 'TEST',
    codeVersion: 'v1',
    requiresMetrics: [],
    evaluate: () => [],
  })
  assert.equal(ctx.structChecks.has('probe.check'), true)
  check()
  assert.equal(ctx.structChecks.has('probe.check'), false)

  await fiber.dispose()
})

test('经 ctx 的编排可用，并按契约发 document-changed / result-changed', async () => {
  const ctx = new Context()
  const fiber = await ctx.plugin(structWorkbenchPlugin)
  ctx.structSolvers.register(fakeSolver())

  const documentEvents: StructDocumentChangedPayload[] = []
  const runs: AnalysisRun[] = []
  ctx.on('struct/document-changed', (payload) => {
    documentEvents.push(payload)
  })
  ctx.on('struct/result-changed', (payload) => {
    runs.push(payload.run)
  })

  ctx.structAnalysis.open(beamDocument())
  assert.deepEqual(
    documentEvents.at(-1),
    { invalidated: [], issues: [], analysisBlocked: false },
    '打开也要发同一形状的事件，issues 是打开后的校验结果',
  )
  ctx.structAnalysis.edit((store) =>
    store.updateMaterial('mat-3', {
      name: 'C30',
      kind: 'concrete',
      elastic: { E: -1, nu: 0.2, density: 25 },
    }),
  )
  const edited = documentEvents.at(-1)
  assert.ok((edited?.invalidated ?? []).length > 0, '编辑后必须经 cordis 发 document-changed，且带失效面')
  assert.ok(
    edited?.issues.some((issue) => issue.code === 'material-elastic-invalid'),
    '经 ctx 的事件同样要带上编辑后的文档问题（v8 材料对象：elastic.E 非法）',
  )
  assert.deepEqual(
    ctx.structAnalysis.documentIssues(),
    edited?.issues,
    '服务面 documentIssues() 与最近一次事件同源',
  )

  // 修回来再求解：错误级问题会拦住 run()，这也是"编辑成功 ≠ 能算"的实证。
  ctx.structAnalysis.edit((store) => store.updateMaterial('mat-3', MATERIAL))
  assert.deepEqual(documentEvents.at(-1)?.issues, [], '修回后事件应恢复"文档自洽"')
  const run = await ctx.structAnalysis.run()
  assert.equal(runs.length, 1)
  assert.equal(runs[0]?.inputHash, run.inputHash)
  assert.equal(ctx.structAnalysis.result()?.solverId, 'fake')

  await fiber.dispose()
})

test('经 ctx：open(editable) 把模式与 analysisBlocked 一并带到服务面与事件', async () => {
  const ctx = new Context()
  const fiber = await ctx.plugin(structWorkbenchPlugin)
  const documentEvents: StructDocumentChangedPayload[] = []
  ctx.on('struct/document-changed', (payload) => {
    documentEvents.push(payload)
  })

  const base = beamDocument()
  // 重复 id：内容层 error（不是文件层），editable 可以打开、但禁止分析。
  const member = base.members[0]
  assert.ok(member !== undefined)
  const duplicated = { ...base, members: [member, member] }
  ctx.structAnalysis.open(duplicated, { mode: 'editable' })

  assert.equal(ctx.structAnalysis.analysisBlocked(), true, '服务面要答得出"只能编辑"')
  assert.equal(documentEvents.at(-1)?.analysisBlocked, true, '事件订阅方也要拿到同一个判定')
  assert.equal(ctx.structAnalysis.result(), undefined)
  assert.equal(ctx.structAnalysis.stale, false, '打开即禁止分析：没有可过期的结果')
  assert.throws(() => ctx.structAnalysis.runChecks(), /只能编辑/)
  await assert.rejects(ctx.structAnalysis.run(), /只能编辑/)

  // 重新以 strict 打开同一份文档仍然拒绝：宽松模式不能污染严格路径。
  assert.throws(() => ctx.structAnalysis.open(duplicated))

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
  // 缺内核路径必须**显式**失败。本机可能已经安装/缓存了 femrs sidecar（例如
  // ~/.bio/runtime/femrs/femrs），直接跑会把"检测到原生内核"当成测试失败；
  // 用临时 HOME/APPDATA 隔离本机缓存，同时清掉显式路径环境变量，保证本用例
  // 真正测试"没有任何内核"的分支。
  const home = mkdtempSync(join(tmpdir(), 'bio-femrs-missing-'))
  const names = ['FEMRS_MODULE', 'FEMRS_SIDECAR_BIN', 'HOME', 'APPDATA', 'USERPROFILE'] as const
  const saved = new Map(names.map((name) => [name, process.env[name]]))
  try {
    for (const name of names.slice(0, 2)) delete process.env[name]
    for (const name of names.slice(2)) process.env[name] = home
    const ctx = new Context()
    const workbench = await ctx.plugin(structWorkbenchPlugin)
    await assert.rejects(
      async () => {
        await ctx.plugin(FemrsSolverPlugin, {})
      },
      /缺少求解内核/,
    )
    assert.equal(ctx.structSolvers.get('femrs'), undefined)
    await workbench.dispose()
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    rmSync(home, { recursive: true, force: true })
  }
})

test('特化后装载也能生效：注册表是活的，装载顺序不再是坑', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)

  ctx.structAnalysis.open(beamDocument({ specializations: ['multistory'] }))
  assert.equal(
    ctx.structAnalysis
      .check()
      .issues.some((issue) => issue.code === 'specialization-missing'),
    true,
    '没装特化时必须如实报告，而不是静默当成已装',
  )

  // **后**装载特化插件：它 inject 两个注册表并登记。
  const specializationFiber = await ctx.plugin(StoreySpecializationsPlugin)

  assert.equal(ctx.structSpecializations.findGroupKind('storey')?.label, '楼层')
  assert.ok(ctx.structMetrics.has('storey.drift-ratio'))
  assert.equal(
    ctx.structAnalysis
      .check()
      .issues.some((issue) => issue.code === 'specialization-missing'),
    false,
    '后装载的特化必须立即被 check() 看见（表是活的，不是快照）',
  )

  // 注销回到 warning：注册表可撤销，不是一次性快照。
  await specializationFiber.dispose()
  assert.equal(ctx.structSpecializations.findGroupKind('storey'), undefined)
  assert.equal(
    ctx.structAnalysis
      .check()
      .issues.some((issue) => issue.code === 'specialization-missing'),
    true,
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
    /structSpecializations 已提供，但不符合 StructSpecializationRegistry 形状/,
  )
})

test('已提供但不符合指标注册表形状的 ctx.structMetrics：装配期显式失败', async () => {
  const ctx = new Context()
  await ctx.plugin(function provideWrongMetrics(pluginCtx: Context) {
    pluginCtx.provide('structMetrics', { has: () => false })
  })

  await assert.rejects(
    async () => {
      await ctx.plugin(structWorkbenchPlugin)
    },
    /structMetrics 已提供，但不符合 MetricRegistry 形状/,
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

/**
 * 替身规范插件：**只** inject `structChecks`。
 *
 * 指标是运行时按 id 取的，规范插件不需要注入指标注册表——这正是 ADR-0018 §四
 * 要的"依赖是数据而不是代码"：本替身完全不认识提供指标的插件。
 */
class ProbeNormPlugin extends Service {
  static inject = ['structChecks']

  constructor(ctx: Context) {
    super(ctx, 'probeNorm')

    const check = ctx.structChecks.register({
      id: 'probe.1',
      label: '探针条文',
      code: 'TEST-CODE',
      codeVersion: 'v1',
      requiresMetrics: [],
      evaluate: () => [
        {
          checkId: 'probe.1',
          verdict: 'pass',
          criterion: '探针判据',
          inputs: { probe: true },
          codeVersion: 'v1',
        },
      ],
    })
    ctx.effect(() => () => check())
  }
}

test('规范插件后装载也生效：checkSpecs 立即可见，runChecks 经 ctx 产出带 inputHash 的判据', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  ctx.structSolvers.register(fakeSolver())
  ctx.structAnalysis.open(beamDocument())

  assert.deepEqual(ctx.structAnalysis.checkSpecs(), [], '没装规范插件时没有已登记的验算')

  // **后**装载规范插件：编排服务先构造，也必须看得到它。
  const norm = await ctx.plugin(ProbeNormPlugin)
  assert.deepEqual(
    ctx.structAnalysis.checkSpecs().map((spec) => spec.id),
    ['probe.1'],
  )

  const run = await ctx.structAnalysis.run()
  const results = ctx.structAnalysis.runChecks()
  assert.equal(results.length, 1)
  assert.equal(results[0]?.checkId, 'probe.1')
  assert.equal(results[0]?.inputs['inputHash'], run.inputHash, '判据绑定到这一次求解')
  assert.equal(results[0]?.inputs['probe'], true, 'spec 自己的输入保留')

  // 注销回到"一条验算都没有"（不是静默通过：checkSpecs 会如实为空）。
  await norm.dispose()
  assert.deepEqual(ctx.structAnalysis.checkSpecs(), [])
  assert.deepEqual(ctx.structAnalysis.runChecks(), [])

  await workbench.dispose()
})

test('已提供但不符合验算注册表形状的 ctx.structChecks：装配期显式失败', async () => {
  const ctx = new Context()
  await ctx.plugin(function provideWrongChecks(pluginCtx: Context) {
    // 只给 has：不拦的话会装配成功，直到第一次 runChecks() 才因为找不到规格而
    // 表现为"一条判据都没有"——把装配错误伪装成"这个项目不需要验算"。
    pluginCtx.provide('structChecks', { has: () => false })
  })

  await assert.rejects(
    async () => {
      await ctx.plugin(structWorkbenchPlugin)
    },
    /structChecks 已提供，但不符合 CheckRegistry 形状/,
  )
})

test('已提供但不符合库注册表形状的 ctx.structLibraries：装配期显式失败', async () => {
  const ctx = new Context()
  await ctx.plugin(function provideWrongLibraries(pluginCtx: Context) {
    // 只给 has：不拦的话会装配成功，直到 importMaterial() 时把"装配错了"
    // 说成"这个 profile 没装库"（未登记），用户会去装一个其实已经装了的插件。
    pluginCtx.provide('structLibraries', { has: () => false })
  })

  await assert.rejects(
    async () => {
      await ctx.plugin(structWorkbenchPlugin)
    },
    /structLibraries 已提供，但不符合 LibraryRegistry 形状/,
  )
})

test('插件壳转发：generateCombinations dryRun、recomputeCombinations、runSummary（审计修订）', async () => {
  const ctx = new Context()
  const fiber = await ctx.plugin(structWorkbenchPlugin)
  const solver: StructSolverService = {
    ...fakeSolver(),
    solve: async (): Promise<SolveResult> => ({
      cases: { 恒载: { kind: 'static', result: { displacements: new Float64Array([0]) } } },
      combinations: {},
      statuses: { 恒载: 'finished' },
      problems: {},
      provenance: {
        solverId: 'fake',
        solverVersion: '0.0.0-test',
        inputHash: 'fake',
        elementTypes: ['frame3d'],
        timestamp: new Date(0).toISOString(),
      },
    }),
  }
  ctx.structSolvers.register(solver)
  const generator = ctx.structCombinationGenerators.register({
    id: 'probe-gen',
    label: '测试生成器',
    code: 'TEST-1',
    codeVersion: '1',
    generate: () => ({
      combinations: [{ name: '生成组合', kind: 'linear-add', factors: { 恒载: 1 } }],
      notes: [],
      problems: [],
    }),
  })
  ctx.structAnalysis.open(
    beamDocument({
      patterns: [{ id: 5, name: '恒载', kind: 'dead', loads: [] }],
      loadCases: [
        {
          name: '恒载',
          type: 'linear-static',
          loads: [{ pattern: '恒载', factor: 1 }],
          spec: { type: 'linear-static' },
        },
      ],
      loadCombinations: [],
    }),
  )

  // 插件壳必须把 options 透传给工作台：dryRun 只预览、不能写文档。
  const preview = ctx.structAnalysis.generateCombinations('probe-gen', { dryRun: true })
  assert.deepEqual(preview.added, ['生成组合'])
  assert.equal(preview.dryRun, true)
  assert.deepEqual(
    ctx.structAnalysis.document().loadCombinations.map((item) => item.name),
    [],
    '插件壳丢了 options 会让 dryRun 真的写入',
  )

  ctx.structAnalysis.generateCombinations('probe-gen')
  assert.deepEqual(
    ctx.structAnalysis.document().loadCombinations.map((item) => item.name),
    ['生成组合'],
  )

  const run = await ctx.structAnalysis.run()
  assert.equal(run.result.statuses['恒载'], 'finished')
  const summary = ctx.structAnalysis.runSummary?.()
  assert.ok(summary !== undefined, '插件壳必须转发 runSummary()')
  assert.equal(summary.totalCases, 1)
  assert.equal(summary.solvedCases, 1)
  assert.equal(summary.complete, true)
  assert.equal(typeof ctx.structAnalysis.recomputeCombinations, 'function')
  const recomputed = ctx.structAnalysis.recomputeCombinations?.()
  assert.ok(recomputed !== undefined, '插件壳必须转发 recomputeCombinations()')
  // 求解只产工况；显式全量补算才会把组合合成并写回结果缓存。
  assert.equal(recomputed.changed, true, 'run() 不再自动补算，首次显式补算应产生变化')
  assert.ok(
    Object.hasOwn(recomputed.run.result.combinations, '生成组合'),
    'recomputeCombinations 应合成当前模型声明的组合',
  )

  generator()
  await fiber.dispose()
})
