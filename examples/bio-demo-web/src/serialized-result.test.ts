/**
 * 求解结果序列化的诊断字段 / 原型污染防护契约（ADR-0076 F-20）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  ArcLengthOutcome,
  CaseOutcome,
  CaseResult,
  ModalOutcome,
  NonlinearOutcome,
  PDeltaOutcome,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'

import { serializeCaseOutcomeMaps } from './result-case-maps.ts'
import { serializeSolveResult } from './serialized-result.ts'
import { sampleRun } from './struct-wiring-test-helpers.ts'

function caseResult(): CaseResult {
  return {
    displacements: new Float64Array([0, 0]),
    reactions: new Float64Array([0, 0]),
  }
}

function solveResult(
  cases: Record<string, CaseOutcome>,
  combinations: SolveResult['combinations'] = {},
): SolveResult {
  return {
    cases,
    combinations,
    statuses: {},
    problems: {},
    provenance: sampleRun().result.provenance,
  }
}

test('serializeSolveResult：非线性工况保留收敛 / 残差 / 失稳诊断', () => {
  const nonlinear: NonlinearOutcome = {
    loadSteps: 2,
    iterations: 3,
    converged: false,
    loadFactor: 0.8,
    residualHistory: [
      [1e-2, 1e-5],
      [1e-4, 1e-6],
    ],
    stepIterations: [1, 2],
    negativePivots: [0, 1],
    instabilityDetected: true,
    snapThroughSuspected: true,
    instabilityWarning: '第 2 步切线刚度出现负主元',
    displacements: new Float64Array([0.1, 0.2]),
  }
  const result = solveResult({
    非线性: { kind: 'nonlinear', result: caseResult(), nonlinear },
  })
  const serialized = serializeSolveResult(result).cases['非线性']
  assert.equal(serialized?.kind, 'nonlinear')
  if (serialized?.kind !== 'nonlinear') assert.fail('应保留 nonlinear 判别联合')
  assert.equal(serialized.nonlinear?.converged, false)
  assert.equal(serialized.nonlinear?.loadFactor, 0.8)
  assert.deepEqual(serialized.nonlinear?.residualHistory, [
    [1e-2, 1e-5],
    [1e-4, 1e-6],
  ])
  assert.deepEqual(serialized.nonlinear?.stepIterations, [1, 2])
  assert.deepEqual(serialized.nonlinear?.negativePivots, [0, 1])
  assert.equal(serialized.nonlinear?.instabilityDetected, true)
  assert.equal(serialized.nonlinear?.snapThroughSuspected, true)
  assert.match(serialized.nonlinear?.instabilityWarning ?? '', /负主元/)
})

test('serializeSolveResult：P-Δ 近临界与弧长极限点诊断保留', () => {
  const pDelta: PDeltaOutcome = {
    iterations: 4,
    converged: true,
    nearCritical: true,
    iterationHistory: [0.1, 0.01, 0.001],
  }
  const arcLength: ArcLengthOutcome = {
    steps: 2,
    converged: false,
    path: [
      { loadFactor: 0, displacementNorm: 0 },
      { loadFactor: 1.2, displacementNorm: 0.3 },
    ],
    finalDisplacements: new Float64Array([0.1, 0.2]),
    limitPointDetected: true,
    limitPoint: { loadFactor: 1.25, displacementNorm: 0.32 },
  }
  const result = solveResult({
    P: { kind: 'p-delta', result: caseResult(), pDelta },
    弧长: { kind: 'arc-length', result: caseResult(), arcLength },
  })
  const serialized = serializeSolveResult(result).cases
  const p = serialized['P']
  assert.equal(p?.kind, 'p-delta')
  if (p?.kind !== 'p-delta') assert.fail('应保留 p-delta 判别联合')
  assert.equal(p.pDelta?.nearCritical, true)
  assert.equal(p.pDelta?.converged, true)
  assert.deepEqual(p.pDelta?.iterationHistory, [0.1, 0.01, 0.001])
  const a = serialized['弧长']
  assert.equal(a?.kind, 'arc-length')
  if (a?.kind !== 'arc-length') assert.fail('应保留 arc-length 判别联合')
  assert.equal(a.arcLength?.converged, false)
  assert.equal(a.arcLength?.limitPointDetected, true)
  assert.deepEqual(a.arcLength?.limitPoint, { loadFactor: 1.25, displacementNorm: 0.32 })
  assert.deepEqual(a.arcLength?.path, [
    { loadFactor: 0, displacementNorm: 0 },
    { loadFactor: 1.2, displacementNorm: 0.3 },
  ])
})

test('serializeCaseResult：保留 localEndForcesOmission 的整条省略原因', () => {
  const omission = {
    reason: '来源工况未导出端力，不能按 0 叠加',
    sourceCases: ['恒载'],
  }
  const result = solveResult({}, {
    组合: { ...caseResult(), localEndForcesOmission: omission },
  })
  const serialized = serializeSolveResult(result).combinations['组合']
  assert.deepEqual(
    (serialized as { localEndForcesOmission?: unknown } | undefined)?.localEndForcesOmission,
    omission,
  )
})

test('结果映射：__proto__ 工况名不污染原型且仍是自有键', () => {
  const modal: ModalOutcome = {
    frequencies: [1],
    eigenvalues: [1],
    modes: [new Float64Array([1])],
    converged: true,
  }
  const cases: Record<string, CaseOutcome> = {}
  Object.defineProperty(cases, '__proto__', {
    value: { kind: 'modal', modal },
    enumerable: true,
    configurable: true,
    writable: true,
  })
  const maps = serializeCaseOutcomeMaps(solveResult(cases), undefined)
  assert.equal(Object.getPrototypeOf(maps.modalCases), null)
  assert.equal(Object.hasOwn(maps.modalCases, '__proto__'), true)
  assert.equal(Object.getPrototypeOf({}), Object.prototype)
})
