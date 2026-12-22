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
  GroupV7,
  MetricResult,
  MetricSkip,
  MetricValue,
  Point3,
  ProjectDocumentV8,
  Provenance,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'

import {
  STOREY_DRIFT_RATIO_METRIC_ID,
  STOREY_MEMBER_COUNT_METRIC_ID,
  storeyDriftRatioMetric,
  storeyDriftRatios,
  storeyMemberCountMetric,
} from './metrics.ts'
import { STOREY_ELEVATION_TOLERANCE } from './storey.ts'

/**
 * 两个层指标的决策点：归属（楼层构件数）与 dof→结点→楼层的映射
 * （层间位移角），以及"算不出来必须 skipped、不许省略"。
 *
 * 位移数组全部**手工构造**：这里验证的是指标口径与边界，不是求解器。
 * 下标约定：结点 i 的分量从 `i * dofs` 开始，`[uX, uY, uZ, rX, rY, rZ]`。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

const PROVENANCE: Provenance = {
  solverId: 'test-solver',
  solverVersion: '0.0.0',
  inputHash: 'deadbeef',
  elementTypes: ['frame3d'],
  timestamp: '2026-11-20T00:00:00+08:00',
}

function blankDocument(overrides: Partial<DocumentV8CoordinateSource> = {}): ProjectDocumentV8 {
  // 夹具仍用坐标写法（可读性最好），进产品前由构造核心 `documentV8FromCoordinates` 落成 v8
  // （不经过打开迁移入口）。
  const document: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '层指标测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: ['multistory'],
    codes: [],
    nextId: 100,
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

function member(id: number, kind: CoordinateMemberV8['kind'], points: readonly Point3[]): CoordinateMemberV8 {
  return { id, kind, points }
}

function storey(id: number, elevation: number, height: number): GroupV7 {
  return { id, kind: 'storey', name: `${id}层`, order: elevation, attributes: { elevation, height } }
}

/** 只含结点、无单元的 IR：指标不需要单元。 */
function analysisModel(dofs: number, coords: readonly Point3[]): AnalysisModel {
  return {
    dofs,
    nodes: coords.map((nodeCoords, index) => ({ id: index + 1, coords: nodeCoords })),
    elements: [],
  }
}

/** 按"工况名 → 扁平位移数组"造结果。 */
function solveResult(cases: Readonly<Record<string, readonly number[]>>): SolveResult {
  // v4：每条工况是一份按 kind 判别的 CaseOutcome（ADR-0024 §1）；指标只读静力类。
  const entries = Object.entries(cases).map(
    ([name, values]) =>
      [name, { kind: 'static' as const, result: { displacements: new Float64Array(values) } }] as const,
  )
  return {
    cases: Object.fromEntries(entries),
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

const EMPTY_MODEL: AnalysisModel = { dofs: 6, nodes: [], elements: [] }
const EMPTY_RESULT: SolveResult = solveResult({})

/** 6 自由度、两层（0–4 / 4–8）的最小模型与文档。 */
function twoStoreyDoc(members: readonly CoordinateMemberV8[], groups: readonly GroupV7[] = [storey(11, 0, 4), storey(12, 4, 4)]): ProjectDocumentV8 {
  return blankDocument({ members, groups })
}

/* ─────────────────────────── 楼层构件数 ─────────────────────────── */

test('member-count：每层一条 value，指向楼层分组、不填 caseName', () => {
  const doc = twoStoreyDoc([
    member(1, 'frame', [[0, 0, 0], [0, 0, 4]]),
    member(2, 'frame', [[0, 0, 4], [0, 0, 8]]),
    member(3, 'frame', [[0, 0, 4], [6, 0, 4]]),
  ])

  assert.deepEqual(storeyMemberCountMetric.compute(doc, EMPTY_MODEL, EMPTY_RESULT), [
    { kind: 'value', target: { kind: 'group', id: 11 }, value: 1 },
    { kind: 'value', target: { kind: 'group', id: 12 }, value: 2 },
  ])
})

test('member-count：无构件的楼层给 value 0，而不是省略', () => {
  const doc = twoStoreyDoc([member(1, 'frame', [[0, 0, 0], [0, 0, 4]])])

  assert.deepEqual(
    valuesOf(storeyMemberCountMetric.compute(doc, EMPTY_MODEL, EMPTY_RESULT)).map(
      (value) => value.value,
    ),
    [1, 0],
    '0 表示"这一层确实没有构件"，与"这层没算"是两件事',
  )
})

test('member-count：只统计 storey 分组，别的分组种类不混进来', () => {
  const doc = twoStoreyDoc(
    [member(1, 'frame', [[0, 0, 0], [0, 0, 4]])],
    [storey(11, 0, 4), { id: 99, kind: 'span', name: '跨', attributes: {} }],
  )

  assert.deepEqual(
    storeyMemberCountMetric.compute(doc, EMPTY_MODEL, EMPTY_RESULT).map((result) => result.target.id),
    [11],
  )
})

test('member-count：attributes 非法时给 skipped，不把 0 伪装成"这层没构件"', () => {
  const doc = twoStoreyDoc(
    [member(1, 'frame', [[0, 0, 0], [0, 0, 4]])],
    [{ ...storey(11, 0, 4), attributes: { height: 4 } }],
  )

  assert.deepEqual(storeyMemberCountMetric.compute(doc, EMPTY_MODEL, EMPTY_RESULT), [
    {
      kind: 'skipped',
      target: { kind: 'group', id: 11 },
      reason:
        '楼层 attributes 非法：缺 elevation/height、不是有限数值，或层高为负；无法判断该层包含哪些构件',
    },
  ])
})

test('member-count：不依赖求解结果，空文档返回空数组', () => {
  assert.deepEqual(storeyMemberCountMetric.compute(blankDocument(), EMPTY_MODEL, EMPTY_RESULT), [])
})

/* ─────────────────────────── 层间位移角 ─────────────────────────── */

test('drift-ratio：单层手算 = 顶底水平合位移模长之差 / 层高', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4],
  ])
  // 底结点 0；顶结点 uX = 0.01、uY = 0.02，其余分量非零也必须被忽略。
  const result = solveResult({
    恒载: [0, 0, 0, 0.9, 0.8, 0.7, 0.01, 0.02, 0.5, 0.4, 0.3, 0.2],
  })

  const [value] = valuesOf(storeyDriftRatios(doc, model, result))
  assert.ok(value)
  assert.deepEqual(value.target, { kind: 'group', id: 11 })
  assert.equal(value.caseName, '恒载')
  assert.equal(value.value, Math.hypot(0.01, 0.02) / 4)
})

test('drift-ratio：同一楼层在风载/地震下是两个观测值，target 不变、caseName 区分', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4],
  ])
  const result = solveResult({
    风载: [0, 0, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, 0],
    地震: [0, 0, 0, 0, 0, 0, 0.04, 0, 0, 0, 0, 0],
  })

  const values = valuesOf(storeyDriftRatios(doc, model, result))
  assert.deepEqual(
    values.map((value) => ({ target: value.target, caseName: value.caseName, value: value.value })),
    [
      { target: { kind: 'group', id: 11 }, caseName: '风载', value: 0.005 },
      { target: { kind: 'group', id: 11 }, caseName: '地震', value: 0.01 },
    ],
  )
  assert.deepEqual(values[0]?.target, values[1]?.target, '两维不是两个楼层实体')
})

test('drift-ratio：层顶没有结点 → 该层 skipped，其它层照常给值', () => {
  const doc = twoStoreyDoc(
    [],
    [storey(11, 0, 4), storey(12, 4, 4)],
  )
  const model = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4],
  ])
  const result = solveResult({
    恒载: [0, 0, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, 0],
  })

  const results = storeyDriftRatios(doc, model, result)
  assert.equal(results.length, 2)
  const [value] = valuesOf(results)
  assert.equal(value?.target.id, 11)
  const [skip] = skipsOf(results)
  assert.equal(skip?.target.id, 12)
  assert.match(skip?.reason ?? '', /层顶标高 8 m 附近/)
  assert.equal(skip?.caseName, '恒载')
})

test('drift-ratio：层底没有结点 → skipped 说明缺的是层底', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(6, [[0, 0, 4]])
  const result = solveResult({ 恒载: [0.02, 0, 0, 0, 0, 0] })

  const [skip] = skipsOf(storeyDriftRatios(doc, model, result))
  assert.match(skip?.reason ?? '', /层底标高 0 m 附近/)
  assert.equal(skip?.caseName, '恒载')
})

test('drift-ratio：某工况没有位移结果 → 每层一条 skipped，带工况名', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4), storey(12, 4, 4)])
  const model = analysisModel(6, [[0, 0, 0]])
  // 工况存在、但它的静力结果里没有位移场（不是"这条工况不是静力类"）。
  const result: SolveResult = {
    cases: { 风载: { kind: 'static', result: {} } },
    combinations: {},
    statuses: {},
    problems: {},
    provenance: PROVENANCE,
  }

  const results = storeyDriftRatios(doc, model, result)
  assert.equal(valuesOf(results).length, 0)
  assert.deepEqual(
    skipsOf(results).map((skip) => ({ id: skip.target.id, caseName: skip.caseName, reason: skip.reason })),
    [
      { id: 11, caseName: '风载', reason: '该工况没有位移结果' },
      { id: 12, caseName: '风载', reason: '该工况没有位移结果' },
    ],
  )
})

test('drift-ratio：位移数组长度与 IR 不符 → 整工况 skipped，不错位读别的结点', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4],
  ])
  // 长度 6 不够 2 × 6 = 12；若按 dof 下标硬读，会把不存在的数据当位移。
  const result = solveResult({ 恒载: [0, 0, 0, 0, 0, 0] })

  const [skip] = skipsOf(storeyDriftRatios(doc, model, result))
  assert.equal(skip?.caseName, '恒载')
  assert.match(skip?.reason ?? '', /位移数组长度 6 与 IR 不符（结点数 2 × 自由度 6 = 12）/)
})

test('drift-ratio：二维模型（dofs < 3）没有水平/竖向划分 → skipped，不带工况名', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(2, [
    [0, 0, 0],
    [0, 0, 4],
  ])
  const result = solveResult({ 恒载: [0, 0, 0, 0] })

  const results = storeyDriftRatios(doc, model, result)
  assert.equal(valuesOf(results).length, 0)
  const [skip] = skipsOf(results)
  assert.match(skip?.reason ?? '', /dofs=2/)
  assert.equal(skip !== undefined && 'caseName' in skip, false)
})

test('drift-ratio：零高度层没有层间带 → skipped', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 0)])
  const model = analysisModel(6, [[0, 0, 0]])
  const result = solveResult({ 恒载: [0, 0, 0, 0, 0, 0] })

  const [skip] = skipsOf(storeyDriftRatios(doc, model, result))
  assert.match(skip?.reason ?? '', /层高 0 m 不为正/)
})

test('drift-ratio：负层高视为非法 attributes → skipped', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, -1)])
  const model = analysisModel(6, [[0, 0, 0]])
  const result = solveResult({ 恒载: [0, 0, 0, 0, 0, 0] })

  const [skip] = skipsOf(storeyDriftRatios(doc, model, result))
  assert.match(skip?.reason ?? '', /attributes 非法/)
})

test('drift-ratio：楼层标高匹配带 ±tol（0.5 mm 内算，2 mm 外算空层）', () => {
  const tol = STOREY_ELEVATION_TOLERANCE
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])

  const near = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4 - tol / 2],
  ])
  const nearResult = solveResult({ 恒载: [0, 0, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, 0] })
  assert.equal(valuesOf(storeyDriftRatios(doc, near, nearResult)).length, 1, '差 0.5 mm 仍算同一楼面')

  const far = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4 - 2 * tol],
  ])
  const farResult = solveResult({ 恒载: [0, 0, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, 0] })
  const [skip] = skipsOf(storeyDriftRatios(doc, far, farResult))
  assert.match(skip?.reason ?? '', /层顶标高 4 m 附近/)
})

test('drift-ratio：同层多结点取最大水平合位移，不取平均（安全方向）', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4],
    [5, 0, 4],
  ])
  const result = solveResult({
    恒载: [
      0, 0, 0, 0, 0, 0,
      0.01, 0, 0, 0, 0, 0,
      0.03, 0, 0, 0, 0, 0,
    ],
  })

  const [value] = valuesOf(storeyDriftRatios(doc, model, result))
  assert.equal(value?.value, 0.03 / 4, '角点 0.03 控制，不是 (0.01+0.03)/2')
})

test('drift-ratio：结果里没有任何工况 → 每层 skipped，且不带工况名', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const results = storeyDriftRatios(doc, EMPTY_MODEL, EMPTY_RESULT)

  assert.equal(valuesOf(results).length, 0)
  const [skip] = skipsOf(results)
  assert.match(skip?.reason ?? '', /没有任何工况/)
  assert.equal(skip !== undefined && 'caseName' in skip, false)
})

test('drift-ratio：空文档/无楼层分组 → 空数组', () => {
  assert.deepEqual(storeyDriftRatios(blankDocument(), EMPTY_MODEL, EMPTY_RESULT), [])
})

test('drift-ratio：caseName 原样保留（不改名、不翻译、不去空格）', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4],
  ])
  const result = solveResult({
    '风载 0.5kN/m²': [0, 0, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, 0],
  })

  assert.equal(valuesOf(storeyDriftRatios(doc, model, result))[0]?.caseName, '风载 0.5kN/m²')
})

test('drift-ratio：dofs = 3 的模型按 3 个分量排下标', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 3)])
  const model = analysisModel(3, [
    [0, 0, 0],
    [0, 0, 3],
  ])
  const result = solveResult({ 恒载: [0, 0, 0, 0.003, 0.004, 0] })

  const [value] = valuesOf(storeyDriftRatios(doc, model, result))
  assert.equal(value?.value, 0.005 / 3)
})

/* ─────────────────────────── 畸形结果 / 畸形 IR ─────────────────────────── */

/** 运行时边界：`SolveResult`/`AnalysisModel` 是类型承诺，第三方适配层的数据不保证。 */
function malformed<T>(value: unknown): T {
  return value as T
}

test('drift-ratio：标高为 NaN 的结点不参与任何楼层（否则会污染每一层的最大值）', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      // NaN 标高：`NaN > tol` 为 false，不挡就会被算进每一层。
      { id: 2, coords: [0, 0, Number.NaN] },
      { id: 3, coords: [0, 0, 4] },
    ],
    elements: [],
  }
  const result = solveResult({
    恒载: [
      0, 0, 0, 0, 0, 0,
      100, 0, 0, 0, 0, 0,
      0.02, 0, 0, 0, 0, 0,
    ],
  })

  const [value] = valuesOf(storeyDriftRatios(doc, model, result))
  assert.equal(value?.value, 0.02 / 4, 'NaN 结点的 100 m 位移必须被忽略')
})

test('drift-ratio：cases 为 null（畸形结果）不抛，按"没有工况"给 skipped', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const result = malformed<SolveResult>({ cases: null, provenance: PROVENANCE })

  const [skip] = skipsOf(storeyDriftRatios(doc, EMPTY_MODEL, result))
  assert.match(skip?.reason ?? '', /没有任何工况/)
})

test('drift-ratio：某工况 displacements 为 null 不抛，按"没有位移结果"给 skipped', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const result = malformed<SolveResult>({
    cases: {
      // 断言说明：本用例故意传 null 模拟畸形结果，校验的是指标不抛异常。
      恒载: { kind: 'static', result: { displacements: null } as unknown as CaseResult },
    },
    combinations: {},
    statuses: {},
    problems: {},
    provenance: PROVENANCE,
  })

  const [skip] = skipsOf(storeyDriftRatios(doc, EMPTY_MODEL, result))
  assert.equal(skip?.reason, '该工况没有位移结果')
})

/* ─────────────────────────── 指标身份 ─────────────────────────── */

test('指标 id / label 是跨插件匹配的稳定契约（不能随手改名）', () => {
  assert.equal(storeyMemberCountMetric.id, 'storey.member-count')
  assert.equal(storeyMemberCountMetric.label, '楼层构件数')
  assert.equal(storeyDriftRatioMetric.id, 'storey.drift-ratio')
  assert.equal(storeyDriftRatioMetric.label, '层间位移角')
  assert.equal(STOREY_MEMBER_COUNT_METRIC_ID, 'storey.member-count')
  assert.equal(STOREY_DRIFT_RATIO_METRIC_ID, 'storey.drift-ratio')
})

test('drift-ratio 的 MetricSpec 与纯函数同一口径（注册表里拿到的就是它）', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4],
  ])
  const result = solveResult({ 恒载: [0, 0, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, 0] })

  assert.deepEqual(
    storeyDriftRatioMetric.compute(doc, model, result),
    storeyDriftRatios(doc, model, result),
  )
})


/* ─────────── ADR-0075/0076：含反应谱的包络组合（均值 + 非负幅值保守上界） ─────────── */

function displacementsOf(xBottom: number, xTop: number): Float64Array {
  return new Float64Array([xBottom, 0, 0, 0, 0, 0, xTop, 0, 0, 0, 0, 0])
}

function envelopeOf(min: CaseResult, max: CaseResult): EnvelopeCaseResult {
  return {
    kind: 'envelope',
    min,
    max,
    governing: max,
    sources: [
      { name: '恒载', factor: 1, kind: 'static' },
      { name: 'RSA1', factor: 1, kind: 'response-spectrum' },
    ],
    omissions: [],
  }
}

test('drift-ratio 包络：用静力均值 + 非负幅值上界，不能把无相位幅值直接相减', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4],
  ])
  const base = solveResult({
    恒载: [0.01, 0, 0, 0, 0, 0, 0.04, 0, 0, 0, 0, 0],
  })
  const result = {
    ...base,
    combinations: {
      C1: { displacements: displacementsOf(0.01, 0.04) },
      E1: envelopeOf(
        { displacements: displacementsOf(0.005, 0.02) },
        { displacements: displacementsOf(0.015, 0.06) },
      ),
    },
  }
  const values = valuesOf(storeyDriftRatios(doc, model, result))
  assert.deepEqual(
    values.map((value) => value.caseName),
    ['恒载', 'C1', 'E1（包络上界）'],
  )
  const envelope = values.find((value) => value.caseName === 'E1（包络上界）')
  assert.ok(envelope !== undefined)
  // S=(0.01, 0.04)，R=(0.005, 0.02)：
  // |0.04-0.01| + 0.02 + 0.005 = 0.055；/4 = 0.01375。
  // 旧的 min/max 两支直接相减只会得到 0.01125，低估幅值。
  assert.ok(Math.abs(envelope.value - 0.01375) < 1e-12)
  assert.equal(values.some((value) => value.caseName === 'E1'), false)
})

test('drift-ratio 包络：相反相位的层间幅值不能相消为 0', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4],
  ])
  const base = solveResult({})
  const result = {
    ...base,
    combinations: {
      E1: envelopeOf(
        { displacements: displacementsOf(-1, -1) },
        { displacements: displacementsOf(1, 1) },
      ),
    },
  }
  const values = valuesOf(storeyDriftRatios(doc, model, result))
  const envelope = values.find((value) => value.caseName === 'E1（包络上界）')
  assert.ok(envelope !== undefined)
  // S=0、R=1 的顶层和底层各自都有幅值；旧做法用两支位移场相减，
  // 顶层与底层同值会得到 0。保守上界 = 0 + 1 + 1 = 2；/4 = 0.5。
  assert.equal(envelope.value, 0.5)
})

test('drift-ratio 包络缺支位移：显式 skipped 并说明是哪一支缺失，不补零、不只用另一支', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4],
  ])
  const base = solveResult({
    恒载: [0, 0, 0, 0, 0, 0, 0.01, 0, 0, 0, 0, 0],
  })
  const result = {
    ...base,
    combinations: {
      E1: envelopeOf(
        {},
        { displacements: new Float64Array([0, 0, 0, 0, 0, 0, 0.06, 0, 0, 0, 0, 0]) },
      ),
    },
  }
  const results = storeyDriftRatios(doc, model, result)
  const envelopeValues = valuesOf(results).filter(
    (value) => value.caseName === 'E1（包络上界）',
  )
  assert.equal(envelopeValues.length, 0)
  const skip = skipsOf(results).find((entry) => entry.caseName === 'E1（包络上界）')
  assert.ok(skip !== undefined)
  assert.match(skip.reason, /min 支没有位移结果/)
  assert.match(skip.reason, /包络/)
  // 普通工况不受影响。
  assert.ok(valuesOf(results).some((value) => value.caseName === '恒载'))
})

test('drift-ratio F-19：未收敛 / 跳支 / 近临界 / 弧长结果显式 skipped', () => {
  const doc = twoStoreyDoc([], [storey(11, 0, 4)])
  const model = analysisModel(6, [
    [0, 0, 0],
    [0, 0, 4],
  ])
  const base = solveResult({
    正常: [0, 0, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, 0],
  })
  const displacements = new Float64Array([0, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0])
  const cases = {
    ...base.cases,
    'NL-未收敛': {
      kind: 'nonlinear',
      result: { displacements },
      nonlinear: { converged: false, snapThroughSuspected: false },
    },
    'NL-跳支': {
      kind: 'nonlinear',
      result: { displacements },
      nonlinear: { converged: true, snapThroughSuspected: true },
    },
    'PD-近临界': {
      kind: 'p-delta',
      result: { displacements },
      pDelta: { converged: true, nearCritical: true },
    },
    弧长: {
      kind: 'arc-length',
      result: { displacements },
      arcLength: { converged: true, limitPointDetected: true },
    },
  } as unknown as SolveResult['cases']
  const result: SolveResult = { ...base, cases }
  const results = storeyDriftRatios(doc, model, result)

  assert.deepEqual(
    valuesOf(results).map((value) => value.caseName),
    ['正常'],
  )
  for (const name of ['NL-未收敛', 'NL-跳支', 'PD-近临界', '弧长']) {
    const skip = skipsOf(results).find((entry) => entry.caseName === name)
    assert.ok(skip !== undefined, `${name} 应显式 skipped`)
    assert.match(skip.reason, /非线性|P-Δ|弧长|跳支|近临界|未收敛/)
    assert.equal(
      valuesOf(results).some((value) => value.caseName === name),
      false,
      `${name} 不得产生层间位移角数值`,
    )
  }
})
