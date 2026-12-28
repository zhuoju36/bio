import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseResult,
  CoordinateMemberV8,
  DocumentV8CoordinateSource,
  EnvelopeCaseResult,
  Group,
  MetricResult,
  MetricSkip,
  MetricValue,
  Point3,
  ProjectDocumentV8,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'

import {
  STOREY_DISPLACEMENT_RATIO_METRIC_ID,
  storeyDisplacementRatioMetric,
  storeyDisplacementRatios,
  storeyDriftRatios,
  storeyMetricsCsv,
  storeyMetricsReport,
} from './metrics.ts'

const PROVENANCE = {
  solverId: 'test-solver',
  solverVersion: '0.0.0',
  inputHash: 'deadbeef',
  elementTypes: ['frame3d'],
  timestamp: '2026-12-28T00:00:00+08:00',
}

function blankDocument(overrides: Partial<DocumentV8CoordinateSource> = {}): ProjectDocumentV8 {
  const document: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '显式层指标',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: ['multistory'],
    codes: [],
    nextId: 1000,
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
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
  return documentV8FromCoordinates(document).document
}

function frame(id: number, points: readonly Point3[], groupIds?: readonly number[]): CoordinateMemberV8 {
  return { id, kind: 'frame', points, ...(groupIds === undefined ? {} : { groupIds }) }
}

function explicitGroup(
  id: number,
  name: string,
  storey: { elevation: number; height: number; tower?: string },
  kind = 'selection',
): Group {
  return {
    id,
    kind,
    name,
    membership: 'explicit',
    attributes: { storey },
  }
}

function modelOf(doc: ProjectDocumentV8): AnalysisModel {
  return {
    dofs: 6,
    nodes: doc.joints.map((joint) => ({ id: joint.id, coords: joint.coords })),
    elements: [],
  }
}

type DisplacementByCoord = readonly (readonly [x: number, z: number, ux: number, uy: number])[]

function resultFor(model: AnalysisModel, byCoord: DisplacementByCoord): SolveResult {
  const values = new Float64Array(model.nodes.length * model.dofs)
  for (let index = 0; index < model.nodes.length; index += 1) {
    const node = model.nodes[index]
    assert.ok(node)
    const match = byCoord.find(
      ([x, z]) => Math.abs(node.coords[0] - x) < 1e-9 && Math.abs(node.coords[2] - z) < 1e-9,
    )
    if (match === undefined) continue
    values[index * model.dofs] = match[2]
    values[index * model.dofs + 1] = match[3]
  }
  return {
    cases: { 恒载: { kind: 'static', result: { displacements: values } } },
    combinations: {},
    statuses: {},
    problems: {},
    provenance: PROVENANCE,
  }
}

function valuesOf(results: readonly MetricResult[]): readonly MetricValue[] {
  return results.filter((result): result is MetricValue => result.kind === 'value')
}

function skipsOf(results: readonly MetricResult[]): readonly MetricSkip[] {
  return results.filter((result): result is MetricSkip => result.kind === 'skipped')
}

/** 两塔同标高、每塔两根柱（每层层顶 2 个节点，可算位移比）。 */
function twoTowerDoc(): ProjectDocumentV8 {
  return blankDocument({
    members: [
      frame(1, [[0, 0, 0], [0, 0, 4]], [11]),
      frame(2, [[2, 0, 0], [2, 0, 4]], [11]),
      frame(3, [[10, 0, 0], [10, 0, 4]], [12]),
      frame(4, [[12, 0, 0], [12, 0, 4]], [12]),
    ],
    groups: [
      explicitGroup(11, 'T1 首层', { elevation: 0, height: 4, tower: 'T1' }),
      explicitGroup(12, 'T2 首层', { elevation: 0, height: 4, tower: 'T2' }),
    ],
  })
}

function twoTowerResult(model: AnalysisModel): SolveResult {
  return resultFor(model, [
    [0, 0, 0, 0],
    [0, 4, 0.01, 0.02],
    [2, 0, 0, 0],
    [2, 4, 0.03, 0],
    [10, 0, 0, 0],
    [10, 4, 0.05, 0],
    [12, 0, 0, 0],
    [12, 4, 0.05, 0],
  ])
}

test('displacement-ratio：两塔同标高按各自显式作用域计算（不串塔），主值 = max/avg', () => {
  const doc = twoTowerDoc()
  const model = modelOf(doc)
  const result = twoTowerResult(model)
  const values = valuesOf(storeyDisplacementRatios(doc, model, result))
  assert.equal(values.length, 2)
  const t1 = values.find((value) => value.target.id === 11)
  const t2 = values.find((value) => value.target.id === 12)
  assert.ok(t1 && t2)
  // T1 top: combined (0.01,0.02) 与 (0.03,0)；max=0.03，avg=(0.02236068+0.03)/2。
  const expectedT1 = 0.03 / ((Math.hypot(0.01, 0.02) + 0.03) / 2)
  assert.ok(Math.abs(t1.value - expectedT1) < 1e-12)
  // T2 top 两个节点都是 0.05：比值 1.0；若串入 T1 就绝不可能恰好 1.0。
  assert.equal(t2.value, 1)
  assert.equal(t1.caseName, '恒载')
  assert.equal(t2.caseName, '恒载')
})

test('drift-ratio：显式楼层也只在自己的节点作用域内取顶/底（两塔同标高不混）', () => {
  const doc = twoTowerDoc()
  const model = modelOf(doc)
  const values = valuesOf(storeyDriftRatios(doc, model, twoTowerResult(model)))
  const t1 = values.find((value) => value.target.id === 11)
  const t2 = values.find((value) => value.target.id === 12)
  assert.ok(t1 && t2)
  assert.equal(t1.value, 0.03 / 4)
  assert.equal(t2.value, 0.05 / 4)
})

test('storeyMetricsReport：结构化详情含合向 + X/Y 分向位移、位移比、层间位移角与 1/θ', () => {
  const doc = twoTowerDoc()
  const model = modelOf(doc)
  const report = storeyMetricsReport(doc, model, twoTowerResult(model))
  assert.deepEqual(
    report.storeys.map((storey) => ({ id: storey.groupId, tower: storey.tower, form: storey.form })),
    [
      { id: 11, tower: 'T1', form: 'explicit' },
      { id: 12, tower: 'T2', form: 'explicit' },
    ],
  )
  assert.equal(report.cases.length, 1)
  const caseEntry = report.cases[0]
  assert.ok(caseEntry)
  assert.equal(caseEntry.kind, 'static')
  const t1 = caseEntry.rows.find((row) => row.groupId === 11)
  const t2 = caseEntry.rows.find((row) => row.groupId === 12)
  assert.ok(t1 && t2)
  assert.equal(t1.memberCount, 2)
  assert.equal(t1.topNodeCount, 2)
  assert.ok(t1.displacement !== null)
  // T1 X 分向：max .03 / avg .02 = 1.5；Y 分向 max .02 / avg .01 = 2。
  assert.ok(Math.abs((t1.displacement?.x.ratio ?? 0) - 1.5) < 1e-12)
  assert.ok(Math.abs((t1.displacement?.y.ratio ?? 0) - 2) < 1e-12)
  // T2 Y 分向平均位移为 0：ratio 不可定义（null），不能拿 0 或 1 冒充。
  assert.equal(t2.displacement?.y.ratio, null)
  assert.equal(t1.displacementSkip, null)
  assert.equal(t1.driftRatio, 0.03 / 4)
  assert.ok(Math.abs((t1.driftAngle ?? 0) - 4 / 0.03) < 1e-9)
})

test('纯楼面/顶层编组：缺层底时同塔借用下层顶；位移比只看层顶，漂移角缺底则显式跳过', () => {
  const doc = blankDocument({
    members: [
      frame(1, [[0, 0, 0], [0, 0, 4]], [21]),
      frame(2, [[2, 0, 0], [2, 0, 4]], [21]),
      // T1 上层只有标高 8 的楼面水平构件（缺层底）
      frame(3, [[0, 0, 8], [2, 0, 8]], [22]),
      // T2 同标高纯楼面（没有同塔更低楼层）
      frame(4, [[10, 0, 8], [12, 0, 8]], [23]),
    ],
    groups: [
      explicitGroup(21, 'T1 首层', { elevation: 0, height: 4, tower: 'T1' }),
      explicitGroup(22, 'T1 二层', { elevation: 4, height: 4, tower: 'T1' }),
      explicitGroup(23, 'T2 二层', { elevation: 4, height: 4, tower: 'T2' }),
    ],
  })
  const model = modelOf(doc)
  const result = resultFor(model, [
    [0, 0, 0, 0],
    [0, 4, 0, 0],
    [2, 0, 0, 0],
    [2, 4, 0, 0],
    [0, 8, 0.01, 0],
    [2, 8, 0.02, 0],
    [10, 8, 0.04, 0],
    [12, 8, 0.08, 0],
  ])
  const drifts = storeyDriftRatios(doc, model, result)
  const t1UpperDrift = valuesOf(drifts).find((value) => value.target.id === 22)
  assert.equal(t1UpperDrift?.value, 0.02 / 4, '底参照取同塔下层顶（位移 0）')
  const t2UpperSkip = skipsOf(drifts).find((skip) => skip.target.id === 23)
  assert.ok(t2UpperSkip)
  assert.match(t2UpperSkip.reason, /缺少层底节点/)
  assert.match(t2UpperSkip.reason, /同塔/)

  const ratios = storeyDisplacementRatios(doc, model, result)
  const t1UpperRatio = valuesOf(ratios).find((value) => value.target.id === 22)
  assert.ok(t1UpperRatio)
  assert.ok(Math.abs(t1UpperRatio.value - 0.02 / 0.015) < 1e-12)
  const t2UpperRatio = valuesOf(ratios).find((value) => value.target.id === 23)
  assert.ok(t2UpperRatio, '位移比只看层顶节点，缺层底不应阻止位移比')
  assert.ok(Math.abs(t2UpperRatio.value - 0.08 / 0.06) < 1e-12)
  // 首层上层节点位移为 0：位移比不得给误导性的 1.0，必须 skipped。
  const firstSkip = skipsOf(ratios).find((skip) => skip.target.id === 21)
  assert.ok(firstSkip)
  assert.match(firstSkip.reason, /1e-12|无明显水平位移/)
})

test('非法 attributes：两个指标都显式 skipped 并说明具体非法字段', () => {
  const doc = blankDocument({
    members: [frame(1, [[0, 0, 0], [0, 0, 4]], [11])],
    groups: [explicitGroup(11, '坏层', { elevation: 0, height: -1 })],
  })
  const model = modelOf(doc)
  const result = resultFor(model, [
    [0, 0, 0, 0],
    [0, 4, 0.01, 0],
  ])
  const driftSkip = skipsOf(storeyDriftRatios(doc, model, result))[0]
  const ratioSkip = skipsOf(storeyDisplacementRatios(doc, model, result))[0]
  assert.match(driftSkip?.reason ?? '', /attributes 非法/)
  assert.match(driftSkip?.reason ?? '', /height=-1/)
  assert.match(ratioSkip?.reason ?? '', /attributes 非法/)
  assert.match(ratioSkip?.reason ?? '', /height=-1/)
})

test('未收敛非线性结果：位移比显式 skipped，不产出数值', () => {
  const doc = twoTowerDoc()
  const model = modelOf(doc)
  const base = twoTowerResult(model)
  const values = new Float64Array(model.nodes.length * 6)
  const cases = {
    ...base.cases,
    'NL-未收敛': {
      kind: 'nonlinear',
      result: { displacements: values },
      nonlinear: { converged: false, snapThroughSuspected: false },
    },
  } as unknown as SolveResult['cases']
  const result: SolveResult = { ...base, cases }
  const results = storeyDisplacementRatios(doc, model, result)
  assert.equal(valuesOf(results).some((value) => value.caseName === 'NL-未收敛'), false)
  for (const skip of skipsOf(results).filter((entry) => entry.caseName === 'NL-未收敛')) {
    assert.match(skip.reason, /非线性|未收敛/)
  }
  assert.equal(valuesOf(results).filter((value) => value.caseName === '恒载').length, 2)
})

test('RSA 包络组合：位移比按组合名显式 skipped 并说明缺同步相位，不捏造比值', () => {
  const doc = twoTowerDoc()
  const model = modelOf(doc)
  const base = twoTowerResult(model)
  const caseOutcome = base.cases['恒载'] as { kind: 'static'; result: { displacements: Float64Array } }
  const displacement: CaseResult = { displacements: caseOutcome.result.displacements }
  const envelope: EnvelopeCaseResult = {
    kind: 'envelope',
    min: displacement,
    max: displacement,
    governing: displacement,
    sources: [
      { name: '恒载', factor: 1, kind: 'static' },
      { name: 'RSA1', factor: 1, kind: 'response-spectrum' },
    ],
    omissions: [],
  }
  const result: SolveResult = { ...base, combinations: { E1: envelope } }
  const results = storeyDisplacementRatios(doc, model, result)
  const envelopeResults = results.filter((result) => 'caseName' in result && result.caseName === 'E1')
  assert.equal(envelopeResults.length, 2)
  for (const entry of envelopeResults) {
    assert.equal(entry.kind, 'skipped')
    if (entry.kind === 'skipped') assert.match(entry.reason, /包络|同步相位/)
  }
  assert.equal(valuesOf(results).filter((value) => value.caseName === 'E1').length, 0)

  const report = storeyMetricsReport(doc, model, result)
  const envelopeCase = report.cases.find((entry) => entry.kind === 'envelope')
  assert.ok(envelopeCase)
  for (const row of envelopeCase.rows) {
    assert.equal(row.displacement, null)
    assert.match(row.displacementSkip ?? '', /包络|同步相位/)
    // 层间位移角仍按保守上界给出数值（不是被包络跳过连带吃掉）。
    assert.notEqual(row.driftRatio, null)
    assert.equal(row.driftSkip, null)
  }
})

test('storeyMetricsReport + CSV：按塔号/工况组织，列含 X/Y 分向与 1/θ，CSV 正确转义', () => {
  const doc = blankDocument({
    members: [frame(1, [[0, 0, 0], [0, 0, 4]], [11])],
    groups: [explicitGroup(11, '1层, "A"', { elevation: 0, height: 4 })],
  })
  const model = modelOf(doc)
  const result = resultFor(model, [
    [0, 0, 0, 0],
    [0, 4, 0.01, 0.02],
  ])
  const report = storeyMetricsReport(doc, model, result)
  const csv = storeyMetricsCsv(report)
  assert.ok(csv.startsWith('\uFEFF'))
  const header = csv.split('\n')[0] ?? ''
  for (const column of ['塔号', '楼层', '位移比', 'X位移比', 'Y位移比', '层间位移角', '1/θ', '跳过原因']) {
    assert.ok(header.includes(column), `CSV 缺少列 ${column}`)
  }
  assert.ok(csv.includes('"1层, ""A"""'), '带逗号/引号的楼层名必须 CSV 转义')
  assert.ok(csv.includes('恒载'))
  // 只有 1 个层顶节点：位移比 skipped（节点数 < 2），但层间位移角仍可给值。
  const row = report.cases[0]?.rows[0]
  assert.ok(row)
  assert.equal(row.displacementSkip !== null, true)
  assert.match(row.displacementSkip ?? '', /层顶节点数 1 < 2/)
  assert.ok(Math.abs((row.driftRatio ?? 0) - Math.hypot(0.01, 0.02) / 4) < 1e-12)
})

test('displacement-ratio 指标 id/label 稳定，且 MetricSpec 与纯函数同口径', () => {
  assert.equal(STOREY_DISPLACEMENT_RATIO_METRIC_ID, 'storey.displacement-ratio')
  assert.equal(storeyDisplacementRatioMetric.id, 'storey.displacement-ratio')
  assert.equal(storeyDisplacementRatioMetric.label, '层位移比')
  const doc = twoTowerDoc()
  const model = modelOf(doc)
  const result = twoTowerResult(model)
  assert.deepEqual(
    storeyDisplacementRatioMetric.compute(doc, model, result),
    storeyDisplacementRatios(doc, model, result),
  )
})

test('storeyMetricsReport：没有楼层或没有工况时给可读 notes，不抛异常', () => {
  const empty = blankDocument()
  const noStoreys = storeyMetricsReport(empty, { dofs: 6, nodes: [], elements: [] }, resultFor({ dofs: 6, nodes: [], elements: [] }, []))
  assert.deepEqual(noStoreys.storeys, [])
  assert.ok(noStoreys.notes.join(' ').includes('没有楼层编组'))

  const doc = twoTowerDoc()
  const model = modelOf(doc)
  const noCases: SolveResult = { ...resultFor(model, []), cases: {} }
  const report = storeyMetricsReport(doc, model, noCases)
  assert.equal(report.cases.length, 0)
  assert.match(report.notes.join(' '), /没有任何工况/)
  assert.equal(report.storeys.length, 2)
})
