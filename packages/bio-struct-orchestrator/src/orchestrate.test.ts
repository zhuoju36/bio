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
  SolveOptions,
  SolveResult,
  StructSolverService,
} from '@zhuoju36/bio-struct-analysis'

import {
  CONTINUATION_REQUIRES_P4_MESSAGE,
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

test('编排：带 continuesFrom 的工况是 could-not-start，原因含 P4，且绝不执行', async () => {
  const solver = new CountingSolver()
  const model = baseModel([
    staticCase('A'),
    { ...staticCase('B'), continuesFrom: 'A' } as AnalysisCase,
  ])
  const result = await runAnalysis(solver, model, { cases: ['A', 'B'] })
  assert.deepEqual(solver.calls, ['A'], '续算工况不允许被执行（更不能从零算）')
  assert.equal(result.statuses['A'], 'finished')
  assert.equal(result.statuses['B'], 'could-not-start')
  assert.equal(result.problems['B']?.code, 'continuation-requires-p4')
  assert.ok(result.problems['B']?.message.includes('P4'))
  assert.equal(result.problems['B']?.message, CONTINUATION_REQUIRES_P4_MESSAGE)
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
  // 替身给 A/B 相同的位移 -0.001；1.2 + 1.4 = 2.6 → -0.0026。
  assert.equal(combined.displacements?.[2], -0.0026)
  assert.equal(combined.reactions?.[2], 2600)
  assert.equal(result.combinations['SRSS'], undefined)
  assert.equal(result.problems['SRSS']?.code, 'combination-skipped')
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
