/**
 * 非线性逐荷载步结果的**传输边界**测试。
 *
 * 钉住：内核保存的每个收敛步按工况名下发；没有 `stepHistory`（旧内核 /
 * 旧侧车）不伪造；体积超过上限时只保留步数与原因；`/api/solve` 与
 * `/api/struct/state` 两条通道形状一致。
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  CaseOutcome,
  CaseResult,
  NonlinearOutcome,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

import { serializeNonlinearSteps } from './nonlinear-steps.ts'
import { serializeAnalysisRun } from './struct-snapshot.ts'
import type { SerializedCaseOutcome } from './serialized-result.ts'
import { solveRequest } from './solve.ts'
import { fakeAnalysisService, sampleRun } from './struct-wiring-test-helpers.ts'

function nonlinearOutcome(overrides: Partial<NonlinearOutcome> = {}): NonlinearOutcome {
  const final = new Float64Array([0.2, 0.4])
  return {
    loadSteps: 2,
    iterations: 3,
    converged: true,
    loadFactor: 1,
    residualHistory: [[1e-2, 1e-5], [1e-4, 1e-6]],
    stepIterations: [1, 2],
    displacements: final,
    stepHistory: [
      { loadFactor: 0.5, displacements: new Float64Array([0.1, 0.2]), iterations: 1 },
      { loadFactor: 1, displacements: final, iterations: 2 },
    ],
    ...overrides,
  }
}

function nonlinearResult(outcome: NonlinearOutcome = nonlinearOutcome()): SolveResult {
  const caseResult: CaseResult = {
    displacements: outcome.displacements,
    reactions: new Float64Array([0, 0]),
  }
  const cases: Record<string, CaseOutcome> = {
    非线性: { kind: 'nonlinear', result: caseResult, nonlinear: outcome },
  }
  const base = sampleRun()
  return {
    cases,
    combinations: {},
    statuses: {},
    problems: {},
    provenance: base.result.provenance,
  }
}

function nonlinearRun(outcome?: NonlinearOutcome): AnalysisRun {
  return sampleRun({ result: nonlinearResult(outcome) })
}

test('serializeNonlinearSteps：按工况名保留每个成功荷载步的 λ / 位移', () => {
  const steps = serializeNonlinearSteps(nonlinearResult())
  assert.deepEqual(Object.keys(steps ?? {}), ['非线性'])
  const entry = steps?.['非线性']
  assert.equal(entry?.stepCount, 2)
  assert.deepEqual(entry?.steps?.map((step) => step.loadFactor), [0.5, 1])
  assert.deepEqual(entry?.steps?.map((step) => step.iterations), [1, 2])
  assert.deepEqual(entry?.steps?.[0]?.displacements, [0.1, 0.2])
  assert.deepEqual(entry?.steps?.[1]?.displacements, [0.2, 0.4])
})

test('serializeNonlinearSteps：没有 stepHistory 的旧结果不伪造荷载步', () => {
  const { stepHistory: _omitted, ...old } = nonlinearOutcome()
  assert.equal(serializeNonlinearSteps(nonlinearResult(old)), undefined)
})

test('serializeNonlinearSteps：超过体积上限时裁掉位移、保留步数与原因', () => {
  const steps = serializeNonlinearSteps(nonlinearResult(), { maxScalars: 3 })
  const entry = steps?.['非线性']
  assert.equal(entry?.stepCount, 2)
  assert.equal(entry?.steps, undefined)
  assert.equal(entry?.truncated, true)
  assert.match(entry?.truncatedReason ?? '', /超过体积上限 3/)
})

test('solve / snapshot 两条通道都在非线性工况的 stepHistory 里携带逐步结果', async () => {
  const run = nonlinearRun()
  const snapshot = serializeAnalysisRun(run)
  const snapshotCase = snapshot.result.cases['非线性']
  assert.equal(snapshotCase?.kind, 'nonlinear')
  if (snapshotCase?.kind !== 'nonlinear') assert.fail('快照里的非线性工况没有判别联合 kind')
  assert.deepEqual(snapshotCase.stepHistory?.stepCount, 2)
  assert.deepEqual(snapshotCase.stepHistory?.steps?.[0]?.loadFactor, 0.5)

  const service = fakeAnalysisService({ open: () => {}, run: async () => run })
  const response = await solveRequest(service, { workspace: 'portal-frame' })
  const responseCase: SerializedCaseOutcome | undefined = response.cases['非线性']
  assert.equal(responseCase?.kind, 'nonlinear')
  if (responseCase?.kind !== 'nonlinear') assert.fail('响应里的非线性工况没有判别联合 kind')
  assert.deepEqual(responseCase.stepHistory?.stepCount, 2)
  assert.deepEqual(responseCase.stepHistory?.steps?.[1]?.displacements, [0.2, 0.4])
})
