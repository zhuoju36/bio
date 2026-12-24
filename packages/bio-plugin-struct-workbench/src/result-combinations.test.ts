/**
 * 组合补算的重验语义（B-03 审计修订）。
 *
 * 合并后已有组合不一定还成立：来源工况可能失败，或已被重新求解出新数值。
 * 补算必须按**当前来源状态**重验 / 重算已有组合；非叠加分析类型的旧 problem
 * 也要在重跑成功后清掉。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AnalysisModel, CaseOutcome, SolveResult } from '@building-in-one/bio-struct-analysis'

import type { AnalysisRun } from './services.ts'
import { recomputeRunCombinations } from './result-combinations.ts'

const staticCase = (value: number): CaseOutcome => ({
  kind: 'static',
  result: { displacements: new Float64Array([value]) },
})

function run(
  cases: Record<string, CaseOutcome>,
  options: {
    readonly analysisType?: AnalysisRun['analysisType']
    readonly result?: Partial<Omit<SolveResult, 'provenance'>>
  } = {},
): AnalysisRun {
  return {
    solverId: 'test-solver',
    inputHash: 'same',
    dofs: 3,
    derivedFingerprint: 'test/v1',
    ...(options.analysisType === undefined ? {} : { analysisType: options.analysisType }),
    result: {
      cases,
      combinations: {},
      statuses: {},
      problems: {},
      provenance: {
        solverId: 'test-solver',
        solverVersion: '1.0.0',
        inputHash: 'same',
        elementTypes: ['frame3d'],
        timestamp: '2026-01-01T00:00:00.000Z',
      },
      ...(options.result ?? {}),
    },
    elapsedMs: 1,
    ranAt: '2026-01-01T00:00:01.000Z',
  }
}

/**
 * 补算只读 `model.combinations`；这里按最小形状构造，避免为纯函数测试搭整份 IR。
 * 断言说明：除 combinations 外的字段不被 `recomputeRunCombinations` 读取。
 */
function modelWith(combinations: AnalysisModel['combinations']): AnalysisModel {
  return { combinations } as unknown as AnalysisModel
}

test('非叠加分析类型：重跑成功后清理旧 problem（提前 return 之前）', () => {
  const previous = run(
    {},
    {
      analysisType: 'modal',
      result: {
        statuses: { 模态: 'finished' },
        problems: {
          模态: { status: 'not-finished', code: 'solve-failed', message: '上一轮失败' },
        },
      },
    },
  )
  const model = modelWith([])
  const first = recomputeRunCombinations(previous, model)
  assert.equal(first.changed, true)
  assert.equal(first.run.result.problems['模态'], undefined)
  const second = recomputeRunCombinations(first.run, model)
  assert.equal(second.changed, false, '清理后再次调用不应重复变化')
})

test('已完成的来源工况被重新求解：已有组合按新 cases 重算', () => {
  const previous = run(
    { A: staticCase(1), B: staticCase(2) },
    {
      result: {
        statuses: { A: 'finished', B: 'finished' },
        combinations: {
          组合: { displacements: new Float64Array([999]) },
        },
      },
    },
  )
  const model = modelWith([{ name: '组合', kind: 'linear-add', factors: { A: 1, B: 1 } }])
  const result = recomputeRunCombinations(previous, model)
  assert.equal(result.changed, true)
  assert.deepEqual(result.added, [], '已有组合更新不算新增')
  const combination = result.run.result.combinations['组合']
  assert.ok(combination !== undefined)
  if (combination === undefined || 'kind' in combination) {
    assert.fail('linear-add 组合应是普通 CaseResult，不是包络')
  }
  assert.deepEqual([...(combination.displacements ?? [])], [3])
  const again = recomputeRunCombinations(result.run, model)
  assert.equal(again.changed, false, '同值重算不应产生变化')
})

test('来源工况失败：已有组合被移除并写 combination-skipped', () => {
  const previous = run(
    { B: staticCase(2) },
    {
      result: {
        statuses: { A: 'not-finished', B: 'finished' },
        combinations: {
          组合: { displacements: new Float64Array([3]) },
        },
      },
    },
  )
  const model = modelWith([{ name: '组合', kind: 'linear-add', factors: { A: 1, B: 1 } }])
  const result = recomputeRunCombinations(previous, model)
  assert.equal(result.changed, true)
  assert.deepEqual(Object.keys(result.run.result.combinations), [])
  assert.equal(result.run.result.problems['组合']?.code, 'combination-skipped')
  assert.deepEqual(
    result.skipped.map((item) => item.name),
    ['组合'],
  )
})

test('增量重算：changedCases 之外的已有组合不访问来源 case（不重复合成）', () => {
  let readA = 0
  let readB = 0
  const counting = (value: number, onRead: () => void): CaseOutcome => {
    const result: { displacements?: Float64Array } = {}
    Object.defineProperty(result, 'displacements', {
      enumerable: true,
      get() {
        onRead()
        return new Float64Array([value])
      },
    })
    return { kind: 'static', result }
  }
  const base = run(
    { A: counting(1, () => (readA += 1)), B: counting(2, () => (readB += 1)) },
    {
      result: {
        statuses: { A: 'finished', B: 'finished' },
        combinations: {
          C1: { displacements: new Float64Array([1]) },
          C2: { displacements: new Float64Array([2]) },
        },
      },
    },
  )
  const model = modelWith([
    { name: 'C1', kind: 'linear-add', factors: { A: 1 } },
    { name: 'C2', kind: 'linear-add', factors: { B: 1 } },
  ])
  // 先全量重算一次得到"已接受"的组合结果（含端力省略说明等字段），再清计数，
  // 验证增量模式只会触碰 A 对应的 C1。
  const normalized = recomputeRunCombinations(base, model)
  readA = 0
  readB = 0
  const result = recomputeRunCombinations(normalized.run, model, { changedCases: ['A'] })
  assert.ok(readA > 0, '来源 A 变了，C1 需要重算')
  assert.equal(readB, 0, '来源 B 没变，C2 必须被信任、不读取其 case 结果')
  assert.equal(result.changed, false, 'C1 重算结果同值、C2 跳过 → 无变化')
})

test('首次无合并（changedCases 为空）：已有组合信任，只补缺失组合', () => {
  let readA = 0
  let readB = 0
  const counting = (value: number, onRead: () => void): CaseOutcome => {
    const result: { displacements?: Float64Array } = {}
    Object.defineProperty(result, 'displacements', {
      enumerable: true,
      get() {
        onRead()
        return new Float64Array([value])
      },
    })
    return { kind: 'static', result }
  }
  const base = run(
    { A: counting(1, () => (readA += 1)), B: counting(2, () => (readB += 1)) },
    {
      result: {
        statuses: { A: 'finished', B: 'finished' },
        combinations: { C1: { displacements: new Float64Array([1]) } },
      },
    },
  )
  const model = modelWith([
    { name: 'C1', kind: 'linear-add', factors: { A: 1 } },
    { name: 'C2', kind: 'linear-add', factors: { B: 1 } },
  ])
  const result = recomputeRunCombinations(base, model, { changedCases: [] })
  assert.equal(readA, 0, '已有组合 C1 被信任，不读来源 A')
  assert.ok(readB > 0, '缺失的 C2 必须补算')
  assert.deepEqual(result.added, ['C2'])
  assert.equal(result.changed, true)
})
