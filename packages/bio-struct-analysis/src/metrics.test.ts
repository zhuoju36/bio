import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@zhuoju36/bio-core'

import { CONVENTIONS, FORMAT_VERSION } from './document.ts'
import type { ProjectDocument } from './document.ts'
import { MetricRegistry, checkMetricAvailability } from './metrics.ts'
import type { MetricSpec } from './metrics.ts'
import type { SolveResult } from './solver.ts'

/** 只用于验证签名的最简文档；指标测试不依赖具体模型内容。 */
function blankDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: encodeIfcGuid('00000000-0000-4000-8000-000000000001'),
    name: '指标测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1,
    members: [],
    sections: [],
    materials: [],
    groups: [],
    supports: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      type: 'linear',
      discretization: { segmentsPerMember: 1 },
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: true },
    },
  }
}

function solveResult(): SolveResult {
  return {
    cases: {},
    provenance: {
      solverId: 'test-solver',
      solverVersion: '0.0.0',
      inputHash: 'deadbeef',
      elementTypes: [],
      timestamp: '2026-11-20T00:00:00+08:00',
    },
  }
}

function metric(id: string): MetricSpec {
  return { id, label: id, compute: () => [] }
}

test('登记后可按 id 查到，并出现在 list 中', () => {
  const registry = new MetricRegistry()
  registry.register(metric('storey.drift-ratio'))

  assert.equal(registry.has('storey.drift-ratio'), true)
  assert.equal(registry.list().length, 1)
})

test('重复 id 登记失败，且原提供者不被替换', () => {
  const registry = new MetricRegistry()
  registry.register(metric('storey.drift-ratio'))

  assert.throws(() => registry.register(metric('storey.drift-ratio')), /指标已登记/)
  assert.equal(registry.list().length, 1)
})

test('注销后指标消失，可重新登记同一 id', () => {
  const registry = new MetricRegistry()
  const handle = registry.register(metric('storey.drift-ratio'))

  handle.dispose()
  assert.equal(registry.has('storey.drift-ratio'), false)
  registry.register(metric('storey.drift-ratio'))
  assert.equal(registry.has('storey.drift-ratio'), true)
})

test('计算指标时传入文档与求解结果，并返回带归属的指标值', () => {
  const registry = new MetricRegistry()
  const calls: { doc: ProjectDocument; result: SolveResult }[] = []
  registry.register({
    id: 'storey.drift-ratio',
    label: '层间位移角',
    compute(doc, result) {
      calls.push({ doc, result })
      return [
        {
          target: { kind: 'group', id: 1 },
          value: doc.groups.length + Object.keys(result.cases).length,
        },
      ]
    },
  })

  const doc = blankDocument()
  const result = solveResult()
  const spec = registry.get('storey.drift-ratio')
  assert.ok(spec)
  const values = spec.compute(doc, result)

  assert.deepEqual(values, [{ target: { kind: 'group', id: 1 }, value: 0 }])
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.doc, doc)
  assert.equal(calls[0]?.result, result)
})

test('指标匹配：全部有提供者时 ok，requirement 去重保序', () => {
  const registry = new MetricRegistry()
  registry.register(metric('storey.drift-ratio'))
  registry.register(metric('storey.weight-ratio'))

  const availability = checkMetricAvailability(
    ['storey.drift-ratio', 'storey.weight-ratio', 'storey.drift-ratio'],
    registry,
  )

  assert.equal(availability.ok, true)
  assert.deepEqual(availability.required, ['storey.drift-ratio', 'storey.weight-ratio'])
  assert.deepEqual(availability.missing, [])
})

test('指标匹配：缺提供者时列出缺失 id，不静默通过', () => {
  const registry = new MetricRegistry()
  registry.register(metric('storey.drift-ratio'))

  const availability = checkMetricAvailability(
    ['storey.drift-ratio', 'bridge.deflection', 'bridge.deflection'],
    registry,
  )

  assert.equal(availability.ok, false)
  assert.deepEqual(availability.required, ['storey.drift-ratio', 'bridge.deflection'])
  assert.deepEqual(availability.missing, ['bridge.deflection'])
})

test('指标匹配：空需求视为满足', () => {
  const availability = checkMetricAvailability([], new MetricRegistry())

  assert.equal(availability.ok, true)
  assert.deepEqual(availability.required, [])
  assert.deepEqual(availability.missing, [])
})
