import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION_V8 } from './document.ts'
import type { ProjectDocumentV8 } from './document.ts'
import { MetricRegistry, checkMetricAvailability } from './metrics.ts'
import type { MetricSpec } from './metrics.ts'
import type { AnalysisModel } from './model.ts'
import { caseResultOf } from './solver.ts'
import type { SolveResult } from './solver.ts'

/** 只用于验证签名的最简文档；指标测试不依赖具体模型内容。 */
function blankDocument(): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION_V8,
    guid: encodeIfcGuid('00000000-0000-4000-8000-000000000001'),
    name: '指标测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1,
    nextJointId: 1,
    joints: [],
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
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: true },
    },
  }
}

function solveResult(): SolveResult {
  return {
    cases: {},
    combinations: {},
    statuses: {},
    problems: {},
    provenance: {
      solverId: 'test-solver',
      solverVersion: '0.0.0',
      inputHash: 'deadbeef',
      elementTypes: [],
      timestamp: '2026-11-20T00:00:00+08:00',
    },
  }
}

/** 只用于验证签名的空 IR；指标测试不依赖具体模型内容。 */
function blankModel(): AnalysisModel {
  return { dofs: 6, nodes: [], elements: [] }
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

test('计算指标时传入文档、IR 与求解结果，并返回带归属的指标值', () => {
  const registry = new MetricRegistry()
  const calls: { doc: ProjectDocumentV8; model: AnalysisModel; result: SolveResult }[] = []
  registry.register({
    id: 'storey.drift-ratio',
    label: '层间位移角',
    compute(doc, model, result) {
      calls.push({ doc, model, result })
      return [
        {
          kind: 'value',
          target: { kind: 'group', id: 1 },
          caseName: '风载',
          value: doc.groups.length + Object.keys(result.cases).length + model.nodes.length,
        },
      ]
    },
  })

  const doc = blankDocument()
  const model = blankModel()
  const result = solveResult()
  const spec = registry.get('storey.drift-ratio')
  assert.ok(spec)
  const values = spec.compute(doc, model, result)

  assert.deepEqual(values, [
    { kind: 'value', target: { kind: 'group', id: 1 }, caseName: '风载', value: 0 },
  ])
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.doc, doc)
  assert.equal(calls[0]?.model, model, 'IR 必须是同一份、原样传入，不能被重新派生一份')
  assert.equal(calls[0]?.result, result)
})

test('IR 是必需的：用 model.nodes 与 dofs 才能把扁平位移下标映射回结点', () => {
  const registry = new MetricRegistry()
  registry.register({
    id: 'storey.top-displacement',
    label: '顶点位移',
    compute(_doc, model, result) {
      // 位移按 [结点0 的 dofs 个分量, 结点1 的 dofs 个分量, …] 排；
      // 没有 IR 就不知道每个结点几个分量、也不知道哪个下标对应哪个结点。
      const displacements = caseResultOf(result, '恒载')?.displacements
      if (displacements === undefined) return []
      const top = model.nodes.at(-1)
      if (top === undefined) return []
      const index = (top.id - 1) * model.dofs
      const ux = displacements[index]
      return [
        {
          kind: 'value',
          target: { kind: 'member', id: 7 },
          value: ux === undefined ? 0 : ux,
        },
      ]
    },
  })

  const model: AnalysisModel = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 3] },
    ],
    elements: [],
  }
  const result: SolveResult = {
    cases: {
      恒载: {
        kind: 'static',
        result: { displacements: new Float64Array([0, 0, 0, 0.012, 0, -0.002]) },
      },
    },
    combinations: {},
    statuses: {},
    problems: {},
    provenance: solveResult().provenance,
  }

  const values = registry.get('storey.top-displacement')?.compute(blankDocument(), model, result)
  assert.deepEqual(values, [{ kind: 'value', target: { kind: 'member', id: 7 }, value: 0.012 }])
})

test('算不出来的指标用 skipped 显式标注，而不是从结果里省略', () => {
  const registry = new MetricRegistry()
  registry.register({
    id: 'storey.drift-ratio',
    label: '层间位移角',
    compute(_doc, _model, result) {
      // 该工况没有位移结果：有值的那种返回不了，但**必须**有一条 skipped——
      // 少一条和"该层不存在"在数据上无法区分。
      if (caseResultOf(result, '风载')?.displacements === undefined) {
        return [
          {
            kind: 'skipped',
            target: { kind: 'group', id: 3 },
            caseName: '风载',
            reason: '该工况没有位移结果',
          },
        ]
      }
      return []
    },
  })

  const values = registry.get('storey.drift-ratio')?.compute(blankDocument(), blankModel(), solveResult())
  assert.deepEqual(values, [
    {
      kind: 'skipped',
      target: { kind: 'group', id: 3 },
      caseName: '风载',
      reason: '该工况没有位移结果',
    },
  ])
  // 可辨识联合：kind 一判，两种形态的字段就各自收窄。
  assert.equal(values?.[0]?.kind, 'skipped')
})

test('与工况无关的指标不填 caseName（"没有工况维度"不是空串）', () => {
  const registry = new MetricRegistry()
  registry.register({
    id: 'storey.member-count',
    label: '楼层构件数',
    compute(doc) {
      return doc.groups.map((group) => ({
        kind: 'value' as const,
        target: { kind: 'group' as const, id: group.id },
        value: doc.members.length,
      }))
    },
  })

  const doc: ProjectDocumentV8 = {
    ...blankDocument(),
    groups: [{ id: 1, kind: 'storey', name: '1层', attributes: { elevation: 0 } }],
  }
  const values = registry.get('storey.member-count')?.compute(doc, blankModel(), solveResult())

  assert.deepEqual(values, [{ kind: 'value', target: { kind: 'group', id: 1 }, value: 0 }])
  assert.equal(values?.[0] !== undefined && 'caseName' in values[0], false)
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
