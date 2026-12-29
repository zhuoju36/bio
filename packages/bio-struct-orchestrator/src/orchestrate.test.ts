/**
 * 编排层（ADR-0024 §2）的**决策点**测试。
 *
 * 用替身求解器计数器钉住"哪些工况真的被执行"——数值由各求解器自己的测试覆盖，
 * 这里只回答：顺序、前置自动纳入、前置未完成 → 不执行、失败不中断整批、
 * 未实现类型 / 续算链的显式原因、组合只引用已完成工况、级联失效。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  AnalysisCase,
  AnalysisModel,
  CaseOutcome,
  CaseResult,
  ChainSolveInput,
  ChainSolveResult,
  SolveOptions,
  SolveResult,
  SpectrumAmplitude,
  SpectrumOutcome,
  StructSolverService,
} from '@building-in-one/bio-struct-analysis'
import {
  hashAnalysisModel,
  hashCaseAnalysisModel,
  isEnvelopeCaseResult,
} from '@building-in-one/bio-struct-analysis'

import {
  CONTINUATION_UNSUPPORTED_MESSAGE,
  invalidateCaseResults,
  runAnalysis,
  statusTableOf,
} from './orchestrate.ts'

/** 最小 IR：一个结点、没有单元（求解由替身完成，数值无关）。 */
function baseModel(cases: readonly AnalysisCase[], combinations: AnalysisModel['combinations'] = []): AnalysisModel {
  return {
    dofs: 6,
    nodes: [{ id: 1, coords: [0, 0, 0] }],
    elements: [],
    cases,
    combinations,
  }
}

function staticCase(name: string, extra: Partial<AnalysisCase> = {}): AnalysisCase {
  return {
    name,
    type: 'linear-static',
    spec: { type: 'linear-static' },
    forces: [{ node: 1, dof: 2, value: -1000 }],
    ...extra,
  } as AnalysisCase
}

/** 替身求解器：按 `script` 决定每条工况返回 / 抛错，并记录调用顺序。 */
class CountingSolver implements StructSolverService {
  readonly solverId = 'counting'
  readonly solverVersion = '1.0.0'
  readonly supportedTypes: readonly string[] = []
  readonly calls: string[] = []

  readonly #script: (caseName: string) => 'ok' | 'fail'

  constructor(script: (caseName: string) => 'ok' | 'fail' = () => 'ok') {
    this.#script = script
  }

  async solve(): Promise<SolveResult> {
    throw new Error('编排层应调用 solveCase，不应调用 solve()')
  }

  async solveCase(_model: AnalysisModel, caseName: string, _options?: SolveOptions): Promise<CaseOutcome> {
    this.calls.push(caseName)
    if (this.#script(caseName) === 'fail') throw new Error(`替身：${caseName} 失败（原始错误）`)
    const result: CaseResult = {
      displacements: Float64Array.from([0, 0, -0.001]),
      reactions: Float64Array.from([0, 0, 1000]),
    }
    return { kind: 'static', result }
  }
}

/** 替身求解器：返回指定类型的非线性类结果，用来验证组合守卫。 */
class NonlinearOutcomeSolver implements StructSolverService {
  readonly solverId = 'nonlinear-outcome'
  readonly solverVersion = '1.0.0'
  readonly supportedTypes: readonly string[] = []
  readonly #kind: 'nonlinear' | 'p-delta' | 'arc-length'

  constructor(kind: 'nonlinear' | 'p-delta' | 'arc-length') {
    this.#kind = kind
  }

  async solve(): Promise<SolveResult> {
    throw new Error('编排层应调用 solveCase，不应调用 solve()')
  }

  async solveCase(_model: AnalysisModel, caseName: string): Promise<CaseOutcome> {
    const result: CaseResult = {
      displacements: Float64Array.from([0, 0, 0]),
      reactions: Float64Array.from([0, 0, 1000]),
    }
    if (caseName !== 'NL') return { kind: 'static', result }
    if (this.#kind === 'nonlinear') {
      return { kind: 'nonlinear', result, nonlinear: {} as never }
    }
    if (this.#kind === 'p-delta') {
      return { kind: 'p-delta', result, pDelta: {} as never }
    }
    return { kind: 'arc-length', result, arcLength: {} as never }
  }
}

/** 替身求解器：按文档工况类型返回静力 / 模态 / 反应谱结果。 */
class MixedOutcomeSolver implements StructSolverService {
  readonly solverId = 'mixed'
  readonly solverVersion = '1.0.0'
  readonly supportedTypes: readonly string[] = []
  readonly calls: string[] = []
  readonly staticResult: CaseResult
  readonly spectrum: SpectrumOutcome

  constructor(staticResult: CaseResult, spectrum: SpectrumOutcome) {
    this.staticResult = staticResult
    this.spectrum = spectrum
  }

  async solve(): Promise<SolveResult> {
    throw new Error('编排层应调用 solveCase，不应调用 solve()')
  }

  async solveCase(model: AnalysisModel, caseName: string, _options?: SolveOptions): Promise<CaseOutcome> {
    this.calls.push(caseName)
    const loadCase = model.cases?.find((item) => item.name === caseName)
    if (loadCase?.type === 'modal') {
      return {
        kind: 'modal',
        modal: {
          frequencies: [1],
          eigenvalues: [4 * Math.PI ** 2],
          modes: [
            Float64Array.from([1, 0, 0, 0, 0, 0]),
            Float64Array.from([0, 1, 0, 0, 0, 0]),
          ],
          converged: true,
        },
      }
    }
    if (loadCase?.type === 'response-spectrum') {
      return { kind: 'response-spectrum', responseSpectrum: this.spectrum }
    }
    return { kind: 'static', result: this.staticResult }
  }
}

function responseSpectrumCase(name: string, modalCase: string): AnalysisCase {
  return {
    name,
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase,
      spectrum: {
        kind: 'inline',
        points: [{ period: 0.5, value: 0.2 }],
        valueKind: 'acceleration',
      },
      combination: 'srss',
      damping: 0.05,
    },
  } as AnalysisCase
}

function modalCase(name: string): AnalysisCase {
  return {
    name,
    type: 'modal',
    spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
  } as AnalysisCase
}

function nonlinearCase(name: string): AnalysisCase {
  return {
    name,
    type: 'nonlinear-static',
    spec: {
      type: 'nonlinear-static',
      numSteps: 10,
      tolerance: 1e-6,
      maxIterations: 20,
      loadApplication: 'full',
    },
  } as AnalysisCase
}

function forceTable(values: readonly number[]): NonNullable<CaseResult['localEndForces']> {
  return {
    values: Float64Array.from(values),
    offsets: Uint32Array.from([0, values.length]),
    elementIds: Uint32Array.from([7]),
    bases: ['local'],
    types: ['frame3d'],
  }
}

function makeSpectrumOutcome(overrides: {
  readonly combined?: readonly number[]
  readonly amplitude?: SpectrumAmplitude
} = {}): SpectrumOutcome {
  return {
    method: 'SRSS',
    dampingRatio: 0.05,
    modesUsed: 1,
    massRatioByDir: [1, 0, 0],
    targetMassRatio: 0.9,
    periodRange: { min: 1, max: 1 },
    byDirection: [],
    combined: Float64Array.from(overrides.combined ?? [0, 0, 0, 0, 0, 0]),
    directionalFactors: [{ dir: 0, factor: 1 }],
    warnings: [],
    amplitude: overrides.amplitude ?? { omissions: [] },
  }
}

test('编排：请求结果谱工况时自动纳入它依赖的模态工况，顺序是前置在前', async () => {
  const modal: AnalysisCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
  }
  const spectrum: AnalysisCase = {
    name: '反应谱',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      spectrum: { kind: 'inline', points: [{ period: 0.5, value: 0.2 }], valueKind: 'acceleration' },
      combination: 'srss',
      damping: 0.05,
    },
  }
  const solver = new CountingSolver((name) =>
    name === '模态'
      ? 'ok'
      : 'ok',
  )
  // 反应谱的返回类型由 kind 决定；这里让替身只对模态返回 static 会与 spec 不符，
  // 但编排层不校验结果与 spec 的一致性（那是求解器契约），所以仍然可测"顺序"。
  const result = await runAnalysis(solver, baseModel([modal, spectrum]), {
    cases: ['反应谱'],
  })
  assert.deepEqual(solver.calls, ['模态', '反应谱'], '前置自动纳入，且模态先执行')
  assert.equal(result.statuses['模态'], 'finished')
  assert.equal(result.statuses['反应谱'], 'finished')
})

test('编排：求解器没有 solveChain → 续算链全链 could-not-start，且绝不逐工况从零算', async () => {
  const solver = new CountingSolver()
  const model = baseModel([
    staticCase('A'),
    { ...staticCase('B'), continuesFrom: 'A' } as AnalysisCase,
  ])
  const result = await runAnalysis(solver, model, { cases: ['A', 'B'] })
  // A 是链的一部分：不能先单独解 A（那解不出 B 需要的末态，等于给 B 一个假的前置）。
  assert.deepEqual(solver.calls, [], '链上任何一步都不允许逐工况执行（更不能从零算）')
  assert.equal(result.statuses['A'], 'could-not-start')
  assert.equal(result.statuses['B'], 'could-not-start')
  assert.equal(result.problems['A']?.code, 'continuation-unsupported')
  assert.equal(result.problems['B']?.code, 'continuation-unsupported')
  assert.ok(
    result.problems['B']?.message.includes(CONTINUATION_UNSUPPORTED_MESSAGE),
    '原因码的固定文案必须出现（界面/测试按它识别"求解器不支持链"）',
  )
  assert.equal(result.cases['A'], undefined, '"没算"不能伪装成"算完了"')
})

test('编排：链类别内核不支持（时程续算）→ could-not-start + continuation-unsupported，不调用 solveChain', async () => {
  const solver = new ChainSolver()
  const model = baseModel([
    staticCase('A'),
    {
      name: 'B',
      type: 'time-history',
      spec: {
        type: 'time-history',
        linearity: 'nonlinear',
        method: 'direct',
        dt: 0.01,
        steps: 10,
        loads: [{ node: 1, dof: 2, kind: 'const', a: -1000 }],
      },
      continuesFrom: 'A',
    } as AnalysisCase,
  ])
  const result = await runAnalysis(solver, model, { cases: ['A', 'B'] })
  assert.deepEqual(solver.chainCalls, [], '类别不支持时不该把链交给求解器（那是运行期才报错）')
  assert.equal(result.statuses['A'], 'could-not-start')
  assert.equal(result.statuses['B'], 'could-not-start')
  assert.equal(result.problems['B']?.code, 'continuation-unsupported')
  assert.match(result.problems['B']?.message ?? '', /没有"从某工况末态继续加载"的内核入口/)
})

test('编排：线性 ↔ 非线性混链 → could-not-start + continuation-unsupported（不是续算）', async () => {
  const solver = new ChainSolver()
  const model = baseModel([
    staticCase('A'),
    {
      name: 'B',
      type: 'nonlinear-static',
      spec: {
        type: 'nonlinear-static',
        numSteps: 10,
        tolerance: 1e-6,
        maxIterations: 20,
        loadApplication: 'full',
      },
      continuesFrom: 'A',
    } as AnalysisCase,
  ])
  const result = await runAnalysis(solver, model, { cases: ['A', 'B'] })
  assert.deepEqual(solver.chainCalls, [], '混链不交给求解器（那是链结构问题，不是数值问题）')
  assert.equal(result.statuses['A'], 'could-not-start')
  assert.equal(result.statuses['B'], 'could-not-start')
  assert.equal(result.problems['B']?.code, 'continuation-unsupported')
  assert.match(result.problems['B']?.message ?? '', /混了不同类别/)
})

/** 替身：实现了 `solveChain`，记录单工况调用与整链调用。 */
class ChainSolver implements StructSolverService {
  readonly solverId = 'chain-counting'
  readonly solverVersion = '1.0.0'
  readonly supportedTypes: readonly string[] = []
  readonly calls: string[] = []
  readonly chainCalls: (readonly string[])[] = []

  readonly #failAt: string | undefined
  readonly #chainLevelFailure: boolean

  constructor(options: { readonly failAt?: string; readonly chainLevelFailure?: boolean } = {}) {
    this.#failAt = options.failAt
    this.#chainLevelFailure = options.chainLevelFailure === true
  }

  async solve(): Promise<SolveResult> {
    throw new Error('编排层应调用 solveCase / solveChain，不应调用 solve()')
  }

  async solveCase(_model: AnalysisModel, caseName: string, _options?: SolveOptions): Promise<CaseOutcome> {
    this.calls.push(caseName)
    return { kind: 'static', result: caseResultOfValue() }
  }

  async solveChain(input: ChainSolveInput, _options?: SolveOptions): Promise<ChainSolveResult> {
    this.chainCalls.push(input.caseNames)
    if (this.#chainLevelFailure) {
      return {
        cases: Object.create(null) as Record<string, CaseOutcome>,
        failure: { code: 'solve-failed', message: '替身：整条链一起失败（内核不指出哪一步）' },
        provenance: fakeProvenance(),
      }
    }
    const cases: Record<string, CaseOutcome> = Object.create(null) as Record<string, CaseOutcome>
    for (const name of input.caseNames) {
      if (name === this.#failAt) {
        return {
          cases,
          failure: { caseName: name, code: 'solve-failed', message: `替身：${name} 求解失败` },
          provenance: fakeProvenance(),
        }
      }
      cases[name] = { kind: 'static', result: caseResultOfValue() }
    }
    return { cases, provenance: fakeProvenance() }
  }
}

function caseResultOfValue(): CaseResult {
  return {
    displacements: Float64Array.from([0, 0, -0.001]),
    reactions: Float64Array.from([0, 0, 1000]),
  }
}

function fakeProvenance(): SolveResult['provenance'] {
  return {
    solverId: 'chain-counting',
    solverVersion: '1.0.0',
    kernelVersion: '1.0.0',
    inputHash: 'deadbeef',
    elementTypes: [],
    timestamp: '2026-01-01T00:00:00.000Z',
  }
}

test('编排：续算链整条只执行一次，链上每一步都有结果（不再逐工况重复求解）', async () => {
  const solver = new ChainSolver()
  const model = baseModel([
    staticCase('A'),
    { ...staticCase('B'), continuesFrom: 'A' } as AnalysisCase,
    { ...staticCase('C'), continuesFrom: 'B' } as AnalysisCase,
  ])
  const result = await runAnalysis(solver, model, { cases: ['C'] })
  assert.deepEqual(solver.calls, [], '链成员不能走单工况入口')
  assert.deepEqual(solver.chainCalls, [['A', 'B', 'C']], '整条链只交给求解器一次（前置自动纳入）')
  for (const name of ['A', 'B', 'C']) {
    assert.equal(result.statuses[name], 'finished')
    assert.equal(result.cases[name]?.kind, 'static')
  }
})

test('编排：只请求链头时不走链（没有下游要传状态），链头仍是普通单工况', async () => {
  const solver = new ChainSolver()
  const model = baseModel([
    staticCase('A'),
    { ...staticCase('B'), continuesFrom: 'A' } as AnalysisCase,
  ])
  const result = await runAnalysis(solver, model, { cases: ['A'] })
  assert.deepEqual(solver.calls, ['A'])
  assert.deepEqual(solver.chainCalls, [], '下游没被请求，不需要为它推进状态')
  assert.equal(result.statuses['A'], 'finished')
})

test('编排：链上某步失败 → 该步 not-finished，其后的步 could-not-start + 前置未完成', async () => {
  const solver = new ChainSolver({ failAt: 'B' })
  const model = baseModel([
    staticCase('A'),
    { ...staticCase('B'), continuesFrom: 'A' } as AnalysisCase,
    { ...staticCase('C'), continuesFrom: 'B' } as AnalysisCase,
  ])
  const result = await runAnalysis(solver, model, { cases: ['A', 'B', 'C'] })
  assert.equal(result.statuses['A'], 'finished', '失败前的步有结果')
  assert.ok(result.cases['A'] !== undefined)
  assert.equal(result.statuses['B'], 'not-finished')
  assert.equal(result.problems['B']?.code, 'solve-failed')
  assert.match(result.problems['B']?.message ?? '', /求解失败/, '错误原文必须保留')
  assert.equal(result.statuses['C'], 'could-not-start', '下游不能从零算')
  assert.equal(result.problems['C']?.code, 'predecessor-not-finished')
  assert.equal(result.cases['C'], undefined)
})

test('编排：链级失败（内核不指出哪一步）→ 链上全部 not-finished，不指定替罪工况', async () => {
  const solver = new ChainSolver({ chainLevelFailure: true })
  const model = baseModel([
    staticCase('A'),
    { ...staticCase('B'), continuesFrom: 'A' } as AnalysisCase,
  ])
  const result = await runAnalysis(solver, model, { cases: ['A', 'B'] })
  assert.equal(result.statuses['A'], 'not-finished')
  assert.equal(result.statuses['B'], 'not-finished')
  assert.equal(result.problems['A']?.code, 'solve-failed')
  assert.equal(result.problems['B']?.code, 'solve-failed')
})

test('编排：分叉（A→B、A→C）是两条链，各自执行一次链头', async () => {
  const solver = new ChainSolver()
  const model = baseModel([
    staticCase('A'),
    { ...staticCase('B'), continuesFrom: 'A' } as AnalysisCase,
    { ...staticCase('C'), continuesFrom: 'A' } as AnalysisCase,
  ])
  const result = await runAnalysis(solver, model, { cases: ['B', 'C'] })
  assert.deepEqual(
    [...solver.chainCalls].sort(),
    [
      ['A', 'B'],
      ['A', 'C'],
    ],
    '内核只有"上一阶段末"一份状态，没有状态分叉：两条链各自从 A 推进',
  )
  for (const name of ['A', 'B', 'C']) assert.equal(result.statuses[name], 'finished')
})

test('编排：自指 / 悬空续算不会被当成"可执行链"——拓扑排序与悬空引用先把它拦下', async () => {
  // 自指：依赖图上 A→A 是环，`planRun` 直接判 cycle（不猜顺序）。
  const selfSolver = new ChainSolver()
  const selfReference = await runAnalysis(
    selfSolver,
    baseModel([{ ...staticCase('A'), continuesFrom: 'A' } as AnalysisCase]),
    { cases: ['A'] },
  )
  assert.deepEqual(selfSolver.calls, [])
  assert.deepEqual(selfSolver.chainCalls, [])
  assert.equal(selfReference.statuses['A'], 'could-not-start')
  assert.equal(selfReference.problems['A']?.code, 'cycle')

  // 悬空：前置工况不存在 = case-missing，同样不提交换算链。
  const danglingSolver = new ChainSolver()
  const dangling = await runAnalysis(
    danglingSolver,
    baseModel([{ ...staticCase('B'), continuesFrom: '不存在' } as AnalysisCase, staticCase('A')]),
    { cases: ['B', 'A'] },
  )
  assert.deepEqual(danglingSolver.chainCalls, [])
  assert.equal(dangling.statuses['B'], 'could-not-start')
  assert.equal(dangling.problems['B']?.code, 'case-missing')
  assert.equal(dangling.statuses['A'], 'finished', '无关工况照常执行')
})

test('编排：未实现类型 → could-not-start + NOT_IMPLEMENTED，不调用求解器', async () => {
  const solver = new CountingSolver()
  const model = baseModel([
    { name: '移动', type: 'moving-load', spec: { type: 'moving-load' } } as AnalysisCase,
    staticCase('恒载'),
  ])
  const result = await runAnalysis(solver, model)
  assert.deepEqual(solver.calls, ['恒载'])
  assert.equal(result.statuses['移动'], 'could-not-start')
  assert.equal(result.problems['移动']?.code, 'not-implemented')
  assert.match(result.problems['移动']?.message ?? '', /NOT_IMPLEMENTED|尚未实现/)
  assert.equal(result.statuses['恒载'], 'finished')
})

test('编排：失败不中断整批；无依赖工况继续，依赖它的下游 could-not-start', async () => {
  const solver = new CountingSolver((name) => (name === 'A' ? 'fail' : 'ok'))
  const model = baseModel([
    staticCase('A'),
    staticCase('独立'),
    {
      name: '屈曲',
      type: 'buckling',
      spec: { type: 'buckling', numModes: 2, referenceCase: 'A' },
    } as AnalysisCase,
  ])
  const result = await runAnalysis(solver, model)
  assert.deepEqual([...solver.calls].sort(), ['A', '屈曲', '独立'].sort().filter((n) => n !== '屈曲'))
  assert.equal(result.statuses['A'], 'not-finished')
  assert.equal(result.problems['A']?.code, 'solve-failed')
  assert.match(result.problems['A']?.message ?? '', /原始错误/, '错误原文必须保留')
  assert.equal(result.statuses['独立'], 'finished', '无依赖工况继续执行')
  assert.equal(result.statuses['屈曲'], 'could-not-start')
  assert.equal(result.problems['屈曲']?.code, 'predecessor-not-finished')
})

test('编排：组合只引用已完成工况；linear-add 叠加、srss 显式跳过', async () => {
  const solver = new CountingSolver()
  const model = baseModel(
    [staticCase('A'), staticCase('B')],
    [
      { name: '基本组合', kind: 'linear-add', factors: { A: 1.2, B: 1.4 } },
      { name: 'SRSS', kind: 'srss', factors: { A: 1 } },
    ],
  )
  const result = await runAnalysis(solver, model)
  const combined = result.combinations['基本组合']
  assert.ok(combined !== undefined)
  if (combined === undefined || isEnvelopeCaseResult(combined)) {
    throw new Error('静力-only linear-add 组合应是普通 CaseResult')
  }
  // 替身给 A/B 相同的位移 -0.001；1.2 + 1.4 = 2.6 → -0.0026。
  assert.equal(combined.displacements?.[2], -0.0026)
  assert.equal(combined.reactions?.[2], 2600)
  assert.equal(result.combinations['SRSS'], undefined)
  assert.equal(result.problems['SRSS']?.code, 'combination-skipped')
})

test('编排：includeCombinations=false 只产工况，provenance 绑定工况哈希', async () => {
  const model = baseModel(
    [staticCase('A'), staticCase('B')],
    [
      { name: '基本组合', kind: 'linear-add', factors: { A: 1.2, B: 1.4 } },
      { name: 'SRSS', kind: 'srss', factors: { A: 1 } },
    ],
  )
  const solver = new CountingSolver()
  const result = await runAnalysis(solver, model, { includeCombinations: false })

  assert.deepEqual(solver.calls, ['A', 'B'])
  assert.deepEqual(Object.keys(result.cases), ['A', 'B'])
  assert.deepEqual(
    Object.keys(result.combinations),
    [],
    '跳过的只是组合；求解阶段不合成任何组合',
  )
  assert.equal(result.problems['SRSS'], undefined, '组合诊断不在求解阶段产生')
  assert.equal(
    result.provenance.inputHash,
    hashCaseAnalysisModel(model),
    '按需模式的 provenance 哈希不含组合定义',
  )
  assert.notEqual(result.provenance.inputHash, hashAnalysisModel(model))

  // 缺省（直接调用求解器 / 旧调用方）仍保持完整语义，避免破坏兼容。
  const eager = await runAnalysis(new CountingSolver(), model)
  assert.ok(eager.combinations['基本组合'] !== undefined, '缺省仍按完整 IR 合成组合')
  assert.equal(eager.provenance.inputHash, hashAnalysisModel(model))
})

test('编排：引用了失败工况的组合被跳过并说明原因（不是静默少算）', async () => {
  const solver = new CountingSolver((name) => (name === 'A' ? 'fail' : 'ok'))
  const model = baseModel(
    [staticCase('A'), staticCase('B')],
    [{ name: '基本组合', kind: 'linear-add', factors: { A: 1.2, B: 1.4 } }],
  )
  const result = await runAnalysis(solver, model)
  assert.equal(result.combinations['基本组合'], undefined)
  assert.equal(result.problems['基本组合']?.code, 'combination-skipped')
  assert.match(result.problems['基本组合']?.message ?? '', /没有完成/)
})

test('编排：linear-add 拒绝非线性 / P-Δ / 弧长结果，写入 combination-skipped', async () => {
  for (const kind of ['nonlinear', 'p-delta', 'arc-length'] as const) {
    const result = await runAnalysis(
      new NonlinearOutcomeSolver(kind),
      baseModel(
        [staticCase('A'), nonlinearCase('NL')],
        [{ name: '组合', kind: 'linear-add', factors: { A: 1, NL: 1 } }],
      ),
    )
    assert.equal(result.statuses['A'], 'finished')
    assert.equal(result.statuses['NL'], 'finished')
    assert.equal(result.combinations['组合'], undefined, `${kind} 不得进入线性组合结果`)
    const problem = result.problems['组合']
    assert.equal(problem?.code, 'combination-skipped', `${kind} 必须给出跳过诊断`)
    assert.match(problem?.message ?? '', /linear-add/)
  }
})

test('编排：已完成工况清理同名问题时不能删掉组合诊断', async () => {
  const result = await runAnalysis(
    new CountingSolver(),
    baseModel(
      [staticCase('同名')],
      [{ name: '同名', kind: 'srss', factors: { 同名: 1 } }],
    ),
  )
  assert.equal(result.statuses['同名'], 'finished')
  assert.equal(result.problems['同名']?.code, 'combination-skipped')
  assert.match(result.problems['同名']?.message ?? '', /srss|SRSS/)
})

test('编排：静力 + RSA 的 linear-add 生成包络并保留 S±R / 端力 / 反力', async () => {
  const staticResult: CaseResult = {
    displacements: Float64Array.from([10, 20, 30, 40, 50, 60]),
    reactions: Float64Array.from([100, 200, 300, 400, 500, 600]),
    localEndForces: forceTable([-5, 6]),
  }
  const spectrum = makeSpectrumOutcome({
    combined: [1, 2, 3, 4, 5, 6],
    amplitude: {
      endForces: forceTable([3, 4]),
      reactions: Float64Array.from([7, 8, 9, 10, 11, 12]),
      omissions: [],
    },
  })
  const solver = new MixedOutcomeSolver(staticResult, spectrum)
  const model = baseModel(
    [staticCase('恒载'), modalCase('模态'), responseSpectrumCase('反应谱', '模态')],
    [{ name: '基本组合', kind: 'linear-add', factors: { 恒载: 1, 反应谱: 1 } }],
  )
  const result = await runAnalysis(solver, model)
  const combined = result.combinations['基本组合']
  assert.ok(combined !== undefined, '组合应产出结果')
  if (combined === undefined || !isEnvelopeCaseResult(combined)) {
    throw new Error('含 RSA 的 linear-add 组合应是 EnvelopeCaseResult')
  }
  assert.equal(result.problems['基本组合'], undefined)
  assert.equal(combined.kind, 'envelope')
  assert.deepEqual(Array.from(combined.min.displacements ?? []).slice(0, 2), [9, 18])
  assert.deepEqual(Array.from(combined.max.displacements ?? []).slice(0, 2), [11, 22])
  assert.deepEqual(Array.from(combined.governing.displacements ?? []).slice(0, 2), [11, 22])
  assert.deepEqual(Array.from(combined.min.reactions ?? []).slice(0, 2), [93, 192])
  assert.deepEqual(Array.from(combined.max.reactions ?? []).slice(0, 2), [107, 208])
  assert.deepEqual(Array.from(combined.min.localEndForces?.values ?? []), [-8, 2])
  assert.deepEqual(Array.from(combined.max.localEndForces?.values ?? []), [-2, 10])
  assert.deepEqual(Array.from(combined.governing.localEndForces?.values ?? []), [-8, 10])
  assert.deepEqual(
    combined.sources.map((source) => [source.name, source.kind]),
    [
      ['恒载', 'static'],
      ['反应谱', 'response-spectrum'],
    ],
  )
})

test('编排：RSA-only linear-add 走 −R / +R，且不伪造逐模力', async () => {
  const spectrum = makeSpectrumOutcome({ combined: [1, 2, 3, 4, 5, 6] })
  const solver = new MixedOutcomeSolver(
    { displacements: Float64Array.from([0, 0, 0, 0, 0, 0]) },
    spectrum,
  )
  const model = baseModel(
    [modalCase('模态'), responseSpectrumCase('反应谱', '模态')],
    [{ name: '仅谱', kind: 'linear-add', factors: { 反应谱: 1 } }],
  )
  const result = await runAnalysis(solver, model)
  const combined = result.combinations['仅谱']
  if (combined === undefined || !isEnvelopeCaseResult(combined)) {
    throw new Error('RSA-only linear-add 组合应是 EnvelopeCaseResult')
  }
  assert.deepEqual(Array.from(combined.min.displacements ?? []), [-1, -2, -3, -4, -5, -6])
  assert.deepEqual(Array.from(combined.max.displacements ?? []), [1, 2, 3, 4, 5, 6])
  assert.deepEqual(Array.from(combined.governing.displacements ?? []), [1, 2, 3, 4, 5, 6])
  assert.equal(combined.min.localEndForces, undefined)
  assert.equal(combined.min.reactions, undefined)
  assert.ok(combined.omissions.some((item) => item.quantity === 'end-forces'))
  assert.ok(combined.omissions.some((item) => item.quantity === 'reactions'))
})

test('编排：absolute-add / envelope / srss 引用 RSA 显式拒绝（写入 problems）', async () => {
  const solver = new MixedOutcomeSolver(
    { displacements: Float64Array.from([0, 0, 0, 0, 0, 0]) },
    makeSpectrumOutcome(),
  )
  const model = baseModel(
    [modalCase('模态'), responseSpectrumCase('反应谱', '模态')],
    [
      { name: '绝对值和', kind: 'absolute-add', factors: { 反应谱: 1 } },
      { name: '包络', kind: 'envelope', factors: { 反应谱: 1 } },
      { name: '平方和', kind: 'srss', factors: { 反应谱: 1 } },
    ],
  )
  const result = await runAnalysis(solver, model)
  for (const name of ['绝对值和', '包络', '平方和']) {
    assert.equal(result.combinations[name], undefined, `${name} 不应产生结果`)
    assert.equal(result.problems[name]?.code, 'combination-skipped')
    assert.match(result.problems[name]?.message ?? '', /反应谱|RSA|linear-add/)
  }
})

test('编排：RSA 缺逐模力/反力时不产生假包络，缺项进入 omissions', async () => {
  const staticResult: CaseResult = {
    displacements: Float64Array.from([10, 20, 30, 40, 50, 60]),
    reactions: Float64Array.from([100, 200, 300, 400, 500, 600]),
    localEndForces: forceTable([-5, 6]),
  }
  const spectrum = makeSpectrumOutcome({
    combined: [1, 2, 3, 4, 5, 6],
    amplitude: {
      omissions: [
        { quantity: 'end-forces', reason: '内核未提供逐模端力' },
        { quantity: 'reactions', reason: '内核未提供逐模反力' },
      ],
    },
  })
  const solver = new MixedOutcomeSolver(staticResult, spectrum)
  const model = baseModel(
    [staticCase('恒载'), modalCase('模态'), responseSpectrumCase('反应谱', '模态')],
    [{ name: '基本组合', kind: 'linear-add', factors: { 恒载: 1, 反应谱: 1 } }],
  )
  const result = await runAnalysis(solver, model)
  const combined = result.combinations['基本组合']
  if (combined === undefined || !isEnvelopeCaseResult(combined)) {
    throw new Error('应返回 EnvelopeCaseResult')
  }
  assert.ok(combined.min.displacements, '位移包络仍应生成')
  assert.equal(combined.min.localEndForces, undefined)
  assert.equal(combined.min.reactions, undefined)
  assert.ok(combined.omissions.some((item) => item.quantity === 'end-forces'))
  assert.ok(combined.omissions.some((item) => item.quantity === 'reactions'))
})

test('编排：级联失效把改变工况的全部下游置 not-run（含多级）', () => {
  const model = baseModel([
    staticCase('A'),
    { ...staticCase('B'), continuesFrom: 'A' } as AnalysisCase,
    {
      name: 'C',
      type: 'buckling',
      spec: { type: 'buckling', numModes: 1, referenceCase: 'B' },
    } as AnalysisCase,
    staticCase('D'),
  ])
  const statuses = { A: 'finished', B: 'finished', C: 'finished', D: 'finished' } as const
  const next = invalidateCaseResults(model, statuses, ['A'])
  assert.equal(next['A'], 'not-run')
  assert.equal(next['B'], 'not-run', '直接下游失效')
  assert.equal(next['C'], 'not-run', '多级下游也失效')
  assert.equal(next['D'], 'finished', '无关工况保持')
})

test('编排：请求不存在的工况显式失败（不返回空结果）', async () => {
  const solver = new CountingSolver()
  await assert.rejects(
    () => runAnalysis(solver, baseModel([staticCase('A')]), { cases: ['不存在'] }),
    /请求的工况不存在/,
  )
})

test('编排：caseNames 批量选择只执行所选工况，且与 caseName 互斥、空数组显式失败', async () => {
  const solver = new CountingSolver()
  const model = baseModel([staticCase('A'), staticCase('B'), staticCase('C')])
  const result = await runAnalysis(solver, model, { caseNames: ['A', 'C'] })
  assert.deepEqual(solver.calls, ['A', 'C'])
  assert.equal(result.statuses.A, 'finished')
  assert.equal(result.statuses.C, 'finished')
  assert.equal(result.statuses.B, 'not-run', '未选工况不应被本次批量请求执行')

  await assert.rejects(
    () => runAnalysis(solver, model, { caseName: 'A', caseNames: ['B'] }),
    /不能同时指定 caseName 和 caseNames/,
  )
  await assert.rejects(
    () => runAnalysis(solver, model, { caseNames: [] }),
    /caseNames 不能为空/,
  )
  await assert.rejects(
    () => runAnalysis(solver, model, { caseNames: ['A', 'A'] }),
    /重复工况/,
  )
  assert.deepEqual(solver.calls, ['A', 'C'], '参数错误时不调用求解器')
})

test('编排：状态表初始为全 not-run', () => {
  // 状态表是**空原型**对象（防 `__proto__` 污染），所以不能用 deepEqual 比字面量
  // （Node 的 deepStrictEqual 会比较原型）。按自有键的值比较。
  const statuses = statusTableOf(baseModel([staticCase('A'), staticCase('B')]))
  assert.deepEqual(Object.entries(statuses), [
    ['A', 'not-run'],
    ['B', 'not-run'],
  ])
  assert.equal(Object.getPrototypeOf(statuses), null)
})


test('编排：工况名是 `__proto__` 时按数据对待，不污染原型、不丢条目', async () => {
  // 实测踩过：statusTableOf 用普通赋值写工况名，`__proto__` 会改原型而不是建自有键，
  // 表现为"结果表里少了这条工况"。工况名来自文档（用户可写），必须当数据处理。
  const model = baseModel([staticCase('__proto__'), staticCase('正常工况')])
  const statuses = statusTableOf(model)
  assert.ok(Object.hasOwn(statuses, '__proto__'), '`__proto__` 工况必须有自有键')
  assert.equal(statuses['__proto__'], 'not-run')
  assert.equal(Object.getPrototypeOf(statuses), null, '状态表原型应为空，不能是 Object.prototype')

  const result = await runAnalysis(new CountingSolver(), model, {})
  assert.ok(Object.hasOwn(result.statuses, '__proto__'))
  assert.equal(Object.getPrototypeOf(result.statuses), null)
  // 没有任何一条把 Object.prototype 改坏
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined)
})

/* ────────── 时程结果的地面运动标记（ADR-0026）────────── */

/**
 * 替身求解器：只回一条时程结果，`groundMotion` 原样取自构造参数。
 *
 * 编排层**不做数值计算**，这里验证的是"求解器报了什么，编排层就原样交给
 * 界面 / 工具表"——它不得过滤、补默认值或把缺省当成 0。
 */
class TimeHistorySolver implements StructSolverService {
  readonly solverId = 'time-history-stub'
  readonly solverVersion = '1.0.0'
  readonly supportedTypes: readonly string[] = []
  readonly #groundMotion: Extract<CaseOutcome, { kind: 'time-history' }>['timeHistory']['groundMotion']

  constructor(
    groundMotion: Extract<CaseOutcome, { kind: 'time-history' }>['timeHistory']['groundMotion'],
  ) {
    this.#groundMotion = groundMotion
  }

  async solve(): Promise<SolveResult> {
    throw new Error('编排层应调用 solveCase，不应调用 solve()')
  }

  async solveCase(_model: AnalysisModel, _caseName: string, _options?: SolveOptions): Promise<CaseOutcome> {
    return {
      kind: 'time-history',
      timeHistory: {
        dt: 0.01,
        steps: 1,
        times: [0, 0.01],
        displacements: [Float64Array.from([0, 0, 0]), Float64Array.from([0, 0, -0.001])],
        peak: [{ dof: 2, value: -0.001, time: 0.01 }],
        ...(this.#groundMotion === undefined ? {} : { groundMotion: this.#groundMotion }),
      },
    }
  }
}

function timeHistoryCase(name: string): AnalysisCase {
  return {
    name,
    type: 'time-history',
    spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 1 },
    timeSeries: [{ node: 1, dof: 2, kind: 'const', a: -1000 }],
  } as AnalysisCase
}

test('编排：时程结果的地面运动标记原样保留（界面据此显示"地面运动参与"）', async () => {
  const withMotion = await runAnalysis(
    new TimeHistorySolver({ dof: 'UZ', kind: 'table', pointCount: 3 }),
    baseModel([timeHistoryCase('地震')]),
  )
  const outcome = withMotion.cases['地震']
  assert.equal(outcome?.kind, 'time-history')
  assert.deepEqual(
    outcome?.kind === 'time-history' ? outcome.timeHistory.groundMotion : undefined,
    { dof: 'UZ', kind: 'table', pointCount: 3 },
    '编排层不得过滤 / 改写求解器给出的 groundMotion',
  )
  assert.equal(withMotion.statuses['地震'], 'finished')
})

test('编排：没有地面运动的时程结果不凭空补字段（缺省 ≠ 参与了但为 0）', async () => {
  const without = await runAnalysis(
    new TimeHistorySolver(undefined),
    baseModel([timeHistoryCase('地震')]),
  )
  const outcome = without.cases['地震']
  assert.ok(outcome?.kind === 'time-history')
  assert.ok(
    !('groundMotion' in outcome.timeHistory),
    '求解器没给 groundMotion 时，编排层不应补 undefined / false',
  )
})
