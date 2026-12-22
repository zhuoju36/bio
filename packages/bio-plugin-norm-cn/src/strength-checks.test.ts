import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  combineCaseResultsWithResponseSpectrum,
  CONVENTIONS,
  FORMAT_VERSION_COORDINATE,
  runChecks,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseOutcome,
  CaseResult,
  CheckContext,
  DocumentMember,
  ElementLocalEndForces,
  EnvelopeCaseResult,
  MaterialDef,
  ProjectDocument,
  ProjectDocumentV8,
  FrameSectionDef,
  SpectrumOutcome,
  SurfaceSectionDef,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'

import {
  BENDING_STRENGTH_CHECK_ID,
  PLASTIC_HINGE_CAPACITY_TOLERANCE,
  PLASTIC_HINGE_CHECK_ID,
  plasticHingeConsistencyCheck,
  steelBendingStrengthCheck,
} from './strength-checks.ts'
import { v8Fixture } from './test-support.ts'

/**
 * 判据的决策点（全部经 `runChecks` 执行，顺带验证执行边界）：
 *
 *  - 抗弯：pass / fail（两轴分别取控制方向）/ 边界「≤」/ skipped；
 *  - 塑性铰：用户容量与 `Wpl·fy` 一致 → pass，不一致 → fail（消息含两个数与偏差），
 *    缺数据 → skipped；
 *  - **缺数据绝不能是 pass**：没有端力、非钢材料、牌号查不到、截面坏掉。
 *
 * 单元/端力是手工构造的：这里验判据口径，不验求解器；真机端到端见
 * `strength-e2e.test.ts`。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

const HW300: FrameSectionDef = {
  id: 11,
  name: 'HW300×300',
  shape: 'h',
  params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
}

const Q355: MaterialDef = { id: 2, name: 'Q355', kind: 'steel', E: 2.06e11, nu: 0.3 }
const C30: MaterialDef = { id: 3, name: 'C30', kind: 'concrete', E: 3.0e10 }

/** HW300×300 + Q355 的规范量（手算：WplV/WplW·355、Wv/Ww·305）。 */
const NORMATIVE_MPL_MY = 6.8175e-4 * 3.55e8
const NORMATIVE_MPL_MZ = 1.46475e-3 * 3.55e8
const ELASTIC_CAPACITY_MY = 137295.75
const ELASTIC_CAPACITY_MZ = 405299.25

function steelBeam(overrides: Partial<DocumentMember> = {}): DocumentMember {
  return {
    id: 1,
    kind: 'frame',
    sectionId: 11,
    materialId: 2,
    points: [
      [0, 0, 3],
      [4, 0, 3],
    ],
    ...overrides,
  }
}

function documentWith(
  members: readonly DocumentMember[],
  options: { readonly frameSections?: readonly FrameSectionDef[]
    readonly surfaceSections?: readonly SurfaceSectionDef[]; readonly materials?: readonly MaterialDef[] } = {},
): ProjectDocumentV8 {
  // 夹具仍用 v6 坐标写法（可读性最好），进产品前由构造核心 `v8Fixture` 落成 v7（不经过打开迁移入口）。
  const document: ProjectDocument = {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '强度判据测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members,
    frameSections: options.frameSections ?? [HW300],
    surfaceSections: options.surfaceSections ?? [],
    materials: options.materials ?? [Q355],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  return v8Fixture(document)
}

/** 分析模型：梁 1 → 单元 1（frame3d，两端结点 1/2，sectionId=11）。 */
const MODEL: AnalysisModel = {
  dofs: 6,
  nodes: [
    { id: 1, coords: [0, 0, 3] },
    { id: 2, coords: [4, 0, 3] },
  ],
  elements: [
    {
      id: 1,
      type: 'frame3d',
      nodes: [1, 2],
      material: 'Q355',
      props: { sectionId: 'sec-11' },
    },
  ],
}

interface Moments {
  readonly myI?: number
  readonly myJ?: number
  readonly mzI?: number
  readonly mzJ?: number
}

function endForces(moments: Moments, options: { readonly basis?: 'local' | 'global' } = {}): ElementLocalEndForces {
  const values = new Float64Array(12)
  // 与 stress.ts 同口径：i 端局部 M_y = −values[4]、M_z = −values[5]；
  // j 端 M_y = +values[10]、M_z = +values[11]。
  values[4] = -(moments.myI ?? 0)
  values[10] = moments.myJ ?? 0
  values[5] = -(moments.mzI ?? 0)
  values[11] = moments.mzJ ?? 0
  return {
    values,
    offsets: Uint32Array.from([0, 12]),
    elementIds: Uint32Array.from([1]),
    bases: [options.basis ?? 'local'],
    types: ['frame3d'],
  }
}

/**
 * 多单元端力表（CSR）：`elementIds` / `offsets` / `bases` / `types` 与
 * `CaseResult.localEndForces` 同形状。多段构件的包络测试用它构造"每段各自两端弯矩"。
 */
function endForcesFor(
  entries: readonly (readonly [elementId: number, moments: Moments])[],
  options: { readonly basis?: 'local' | 'global' } = {},
): ElementLocalEndForces {
  const values = new Float64Array(12 * entries.length)
  const offsets = new Uint32Array(entries.length + 1)
  const elementIds = new Uint32Array(entries.length)
  const bases: ('local' | 'global')[] = []
  const types: string[] = []
  for (const [index, [elementId, moments]] of entries.entries()) {
    const start = index * 12
    offsets[index] = start
    offsets[index + 1] = start + 12
    elementIds[index] = elementId
    bases.push(options.basis ?? 'local')
    types.push('frame3d')
    // 与 stress.ts 同口径（见 endForces）：i 端取负、j 端取正。
    values[start + 4] = -(moments.myI ?? 0)
    values[start + 10] = moments.myJ ?? 0
    values[start + 5] = -(moments.mzI ?? 0)
    values[start + 11] = moments.mzJ ?? 0
  }
  return { values, offsets, elementIds, bases, types }
}

interface CaseForces {
  readonly localEndForces?: ElementLocalEndForces
  readonly globalEndForces?: ElementLocalEndForces
}

function resultWith(
  cases: Record<string, CaseForces>,
  combinations: Record<string, CaseForces> = {},
): SolveResult {
  // v4：逐工况结果按 kind 判别；验算只读静力类（endForces）。
  const solved: Record<string, CaseOutcome> = {}
  for (const [name, value] of Object.entries(cases)) {
    solved[name] = { kind: 'static', result: value }
  }
  const combined: Record<string, CaseResult> = {}
  for (const [name, value] of Object.entries(combinations)) {
    combined[name] = value
  }
  return {
    cases: solved,
    combinations: combined,
    statuses: {},
    problems: {},
    provenance: {
      solverId: 'test-solver',
      solverVersion: '0.0.0',
      inputHash: 'deadbeef',
      elementTypes: ['frame3d'],
      timestamp: '2026-11-22T00:00:00+08:00',
    },
  }
}

/**
 * 把结果里的工况名补进 `model.cases`（`elementLoads: []`、无自重）。
 *
 * 判据重建跨内弯矩要读 `AnalysisModel.cases` 的单元分布荷载；手写的测试模型
 * 原本没有工况表，等于"模型没带荷载信息"。补一张**与结果同名、零荷载**的
 * 工况表，夹具才是一份完整可重建的上下文（不是放宽判据：真机路径的工况表
 * 由派生写入）。
 */
function modelWithCases(model: AnalysisModel, result: SolveResult): AnalysisModel {
  const cases = Object.keys(result.cases).map((name) => ({
    name,
    type: 'linear-static' as const,
    spec: { type: 'linear-static' as const },
    elementLoads: [],
  }))
  return { ...model, cases }
}

function contextWith(
  document: ProjectDocumentV8,
  result: SolveResult,
  model: AnalysisModel = MODEL,
  memberElements?: ReadonlyMap<number, readonly number[]>,
): CheckContext {
  return {
    document,
    model: modelWithCases(model, result),
    result,
    // exactOptionalPropertyTypes：缺省时不写这个键，而不是写成 undefined。
    ...(memberElements === undefined ? {} : { memberElements }),
    metric: () => [],
  }
}

/* ─────────────────────────── 抗弯强度：三态 ─────────────────────────── */

test('抗弯：M=3.0e5 < W·f=4.0529925e5 → pass，demand/capacity/单位齐全', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(documentWith([steelBeam()]), resultWith({ 恒载: { localEndForces: endForces({ mzI: 300_000 }) } })),
  )

  assert.ok(result)
  assert.equal(result.checkId, BENDING_STRENGTH_CHECK_ID)
  assert.equal(result.verdict, 'pass', `skipReason=${String(result.skipReason)}`)
  assert.equal(result.demand, 300_000)
  assert.equal(result.capacity, ELASTIC_CAPACITY_MZ)
  assert.equal(result.unit, 'N·m')
  assert.deepEqual(result.target, { kind: 'member', id: 1 })
  assert.equal(result.caseName, '恒载')
  assert.equal(result.inputs['grade'], 'Q355')
  assert.equal(result.inputs['gammaX'], 1)
  assert.equal(result.inputs['controllingAxis'], 'mz')
  assert.equal(result.inputs['demandSource'], 'localEndForces')
})

test('材料名按 strengths.ts 唯一规则解析（与 capacity-proposals 同一张表）', () => {
  // 同一组写法在 `capacity-proposals.test.ts` 的显式 gradeByMaterial 上也必须
  // 得到同一个基牌号；任何一处另写正则，这两条用例会同时失败。
  const spellings: readonly (readonly [input: string, base: string])[] = [
    ['q355b', 'Q355'],
    [' Q355 ', 'Q355'],
    ['Q 355 C', 'Q355'],
    ['Q390D', 'Q390'],
    ['q460e', 'Q460'],
  ]
  for (const [name, base] of spellings) {
    const material: MaterialDef = { ...Q355, name }
    const [result] = runChecks(
      [steelBendingStrengthCheck],
      contextWith(
        documentWith([steelBeam()], { materials: [material] }),
        resultWith({ 恒载: { localEndForces: endForces({ myI: 1 }) } }),
      ),
    )
    assert.equal(result?.verdict, 'pass', `${name} 应可验算`)
    assert.equal(result?.inputs['grade'], base, `${name} 的基牌号`)
  }
})

test('抗弯：M=5.0e5 > W·f → fail（不是"无法判断"）', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(documentWith([steelBeam()]), resultWith({ 恒载: { localEndForces: endForces({ mzI: 500_000 }) } })),
  )

  assert.equal(result?.verdict, 'fail')
  assert.equal(result?.demand, 500_000)
  assert.ok((result?.demand ?? 0) > (result?.capacity ?? 0))
})

test('抗弯：两个方向都算，取比值更大的方向作为控制值（my 控制）', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()]),
      resultWith({ 恒载: { localEndForces: endForces({ myI: 200_000, mzI: 100_000 }) } }),
    ),
  )

  assert.equal(result?.verdict, 'fail')
  assert.equal(result?.inputs['controllingAxis'], 'my')
  assert.equal(result?.demand, 200_000)
  assert.equal(result?.capacity, ELASTIC_CAPACITY_MY)
  // 两轴比值都留痕，计算书可逐项复核。
  assert.equal(result?.inputs['ratioMy'], 200_000 / ELASTIC_CAPACITY_MY)
  assert.equal(result?.inputs['ratioMz'], 100_000 / ELASTIC_CAPACITY_MZ)
})

test('抗弯边界是「≤」：恰好 M = W·f 判 pass', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()]),
      resultWith({ 恒载: { localEndForces: endForces({ mzI: ELASTIC_CAPACITY_MZ }) } }),
    ),
  )
  assert.equal(result?.verdict, 'pass')
  assert.equal(result?.demand, result?.capacity)
})

test('抗弯：两个工况各一条，caseName 原样取自 result.cases 的键', () => {
  const results = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()]),
      resultWith({
        恒载: { localEndForces: endForces({ mzI: 100_000 }) },
        风载: { localEndForces: endForces({ mzI: 500_000 }) },
      }),
    ),
  )

  assert.deepEqual(
    results.map((result) => [result.caseName, result.verdict]),
    [['恒载', 'pass'], ['风载', 'fail']],
  )
})

test('抗弯：非线性塑性铰结果（globalEndForces，bases=local）也能读', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()]),
      resultWith({ 推覆: { globalEndForces: endForces({ mzI: 500_000 }) } }),
    ),
  )
  assert.equal(result?.verdict, 'fail')
  assert.equal(result?.inputs['demandSource'], 'globalEndForces')
})

/* ─────────────────────────── 抗弯：缺数据 → skipped ─────────────────────────── */

test('抗弯：结果没有端力 → skipped（不能当成弯矩为零而通过）', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(documentWith([steelBeam()]), resultWith({ 恒载: {} })),
  )

  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /端力/)
  assert.equal('demand' in (result ?? {}), false)
})

test('抗弯：端力是全局分量 → skipped，并说明不能用未变形局部轴解释', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()]),
      resultWith({ 恒载: { localEndForces: endForces({ myI: 500_000 }, { basis: 'global' }) } }),
    ),
  )

  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /全局/)
})

test('抗弯：混凝土梁 → skipped（GB 50017 只管钢构件）', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam({ materialId: 3 })], { materials: [C30] }),
      resultWith({ 恒载: { localEndForces: endForces({ myI: 1 }) } }),
    ),
  )

  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /GB 50010-2010/)
})

test('抗弯：材料名不是表内牌号 → skipped，原因列出可用牌号', () => {
  const material: MaterialDef = { ...Q355, name: 'Q999' }
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()], { materials: [material] }),
      resultWith({ 恒载: { localEndForces: endForces({ myI: 1 }) } }),
    ),
  )

  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /Q999/)
  assert.match(result?.skipReason ?? '', /Q235 \/ Q345 \/ Q355/)
})

test('抗弯：文档没有任何框架 → 一条整体 skipped（不是空数组），面 / 体块显式说明范围 外', () => {
  const slab: DocumentMember = {
    id: 7,
    kind: 'surface',
    sectionId: 11,
    materialId: 2,
    points: [
      [0, 0, 0],
      [4, 0, 0],
    ],
    corners: [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]],
  }
  const results = runChecks(
    [steelBendingStrengthCheck],
    contextWith(documentWith([slab]), resultWith({})),
  )

  assert.equal(results.length, 1)
  assert.equal(results[0]?.verdict, 'skipped')
  assert.match(results[0]?.skipReason ?? '', /没有任何框架构件/)
  assert.match(results[0]?.skipReason ?? '', /不在本插件/)
})

test('抗弯：两端释放 ry+rz 的框架 → skipped + 只受轴力原因（不是"通过"）', () => {
  const brace = steelBeam({ releases: { i: ['rv', 'rw'], j: ['rv', 'rw'] } })
  const results = runChecks(
    [steelBendingStrengthCheck],
    contextWith(documentWith([brace]), resultWith({})),
  )

  assert.equal(results.length, 1)
  assert.equal(results[0]?.verdict, 'skipped')
  assert.match(results[0]?.skipReason ?? '', /只受轴力/)
  assert.match(results[0]?.skipReason ?? '', /不是"通过"/)
})

test('抗弯：结果没有任何工况 → skipped，说明没有可验算的端力', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(documentWith([steelBeam()]), resultWith({})),
  )
  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /没有任何工况/)
})

test('抗弯：截面参数是 NaN → skipped 且点名 params（判据不抛异常）', () => {
  const broken: FrameSectionDef = { ...HW300, params: { h: 0.3, b: Number.NaN, tw: 0.01, tf: 0.015 } }
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()], { frameSections: [broken] }),
      resultWith({ 恒载: { localEndForces: endForces({ myI: 1 }) } }),
    ),
  )
  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /b=.*不是正的有限数/)
})

/* ───────────────── 抗弯：多段构件沿杆长包络（segments / taper） ───────────────── */

/** 4 m 常截面梁等分 3 段：结点 0 / 4/3 / 8/3 / 4，单元 1/2/3 按 i→j。 */
const SEGMENTED_MODEL: AnalysisModel = {
  dofs: 6,
  nodes: [
    { id: 1, coords: [0, 0, 3] },
    { id: 2, coords: [4 / 3, 0, 3] },
    { id: 3, coords: [8 / 3, 0, 3] },
    { id: 4, coords: [4, 0, 3] },
  ],
  elements: [
    { id: 1, type: 'frame3d', nodes: [1, 2], material: 'Q355', props: { sectionId: 'sec-11' } },
    { id: 2, type: 'frame3d', nodes: [2, 3], material: 'Q355', props: { sectionId: 'sec-11' } },
    { id: 3, type: 'frame3d', nodes: [3, 4], material: 'Q355', props: { sectionId: 'sec-11' } },
  ],
}

const SEGMENTS_MAP = new Map<number, readonly number[]>([[1, [1, 2, 3]]])

function closeTo(actual: number | undefined, expected: number, label: string, tolerance = 1e-9): void {
  assert.ok(actual !== undefined && Number.isFinite(actual), `${label}：实际 ${String(actual)} 不是有限数`)
  const error = Math.abs((actual - expected) / expected)
  assert.ok(error <= tolerance, `${label}：实际 ${actual}、期望 ${expected}，相对误差 ${error.toExponential(3)} > ${tolerance}`)
}

test('抗弯多段（segments=3）：包络取每段两端 |M| 的较大者，控制段/区间/截面写进 inputs', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam({ segments: 3 })]),
      resultWith({
        恒载: {
          localEndForces: endForcesFor([
            [1, { mzI: 10_000, mzJ: 20_000 }],
            [2, { mzI: 20_000, mzJ: 120_000 }],
            [3, { mzI: 120_000, mzJ: 0 }],
          ]),
        },
      }),
      SEGMENTED_MODEL,
      SEGMENTS_MAP,
    ),
  )

  assert.equal(result?.verdict, 'pass', '120 kN·m < W·f = 405.3 kN·m；这里验的是"取到正确的最大值"')
  assert.equal(result?.demand, 120_000, '取每段两端较大者后，再取包络最大段；i 端 10k 不应被漏成 0')
  assert.equal(result?.capacity, ELASTIC_CAPACITY_MZ)
  assert.equal(result?.inputs['segmentCount'], 3)
  assert.equal(result?.inputs['controllingSegmentIndex'], 1, '控制段是第 2 段（0 基）',)
  assert.equal(result?.inputs['controllingSegmentElementId'], 2)
  assert.equal(result?.inputs['controllingSegmentSectionId'], 'sec-11')
  assert.equal(result?.inputs['controllingSegmentSectionSource'], 'member-section')
  closeTo(result?.inputs['controllingSegmentStartAt'] as number | undefined, 1 / 3, '控制段起点 at')
  closeTo(result?.inputs['controllingSegmentEndAt'] as number | undefined, 2 / 3, '控制段终点 at')
  closeTo(result?.inputs['controllingSegmentAt'] as number | undefined, 0.5, '控制段中点 at')
  closeTo(result?.inputs['controllingSegmentRatio'] as number | undefined, 120_000 / ELASTIC_CAPACITY_MZ, '控制段利用率')
})

test('抗弯多段：与把控制段单独按单段验算的 demand/capacity/结论一致', () => {
  const [multi] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam({ segments: 3 })]),
      resultWith({
        恒载: {
          localEndForces: endForcesFor([
            [1, { mzI: 10_000, mzJ: 20_000 }],
            [2, { mzI: 20_000, mzJ: 120_000 }],
            [3, { mzI: 120_000, mzJ: 0 }],
          ]),
        },
      }),
      SEGMENTED_MODEL,
      SEGMENTS_MAP,
    ),
  )
  const [single] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()]),
      resultWith({ 恒载: { localEndForces: endForces({ mzI: 120_000 }) } }),
    ),
  )

  assert.equal(multi?.demand, single?.demand)
  assert.equal(multi?.capacity, single?.capacity)
  assert.equal(multi?.verdict, single?.verdict)
  assert.equal(single?.inputs['segmentCount'], 1, '单段构件也写 segmentCount=1，前端不需要两套读取逻辑')
  assert.equal(single?.inputs['controllingSegmentIndex'], 0)
})

test('抗弯多段：每个工况/组合各自取自己的控制段（组合与工况同权）', () => {
  const results = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam({ segments: 3 })]),
      resultWith(
        {
          恒载: {
            localEndForces: endForcesFor([
              [1, { mzI: 0, mzJ: 100_000 }],
              [2, { mzI: 100_000, mzJ: 0 }],
              [3, { mzI: 0, mzJ: 0 }],
            ]),
          },
          风载: {
            localEndForces: endForcesFor([
              [1, { mzI: 0, mzJ: 0 }],
              [2, { mzI: 0, mzJ: 0 }],
              [3, { mzI: 90_000, mzJ: 0 }],
            ]),
          },
        },
        {
          基本组合: {
            localEndForces: endForcesFor([
              [1, { mzI: 0, mzJ: 0 }],
              [2, { mzI: 50_000, mzJ: 200_000 }],
              [3, { mzI: 0, mzJ: 0 }],
            ]),
          },
        },
      ),
      SEGMENTED_MODEL,
      SEGMENTS_MAP,
    ),
  )

  assert.deepEqual(
    results.map((result) => [result.caseName, result.inputs['controllingSegmentIndex'], result.demand]),
    [
      ['恒载', 0, 100_000],
      ['风载', 2, 90_000],
      ['基本组合', 1, 200_000],
    ],
    '组合结果与工况同权（caseEntries 合并两张表），不能漏掉组合那一半',
  )
})

/* ───────────────── 抗弯：变截面（taper）逐段手算 ───────────────── */

/**
 * 变截面梁：矩形 10 mm 宽，高度 600 → 300 mm，linear、每桩号区间 2 段。
 *
 * 手算（Q355，矩形 min(b,h)=10 mm → ≤16 档，f=305 MPa）：
 *  - 段 0 中点 at=0.25 → h = 0.6 + (0.3−0.6)×0.25 = 0.525 m
 *    W = 0.01×0.525²/6 = 4.59375e-4 m³，M_e = W·f = 140 109.375 N·m；
 *  - 段 1 中点 at=0.75 → h = 0.6 + (0.3−0.6)×0.75 = 0.375 m
 *    W = 0.01×0.375²/6 = 2.34375e-4 m³，M_e = W·f = 71 484.375 N·m。
 */
const TAPER_ROOT: FrameSectionDef = {
  id: 21,
  name: '变截面根部',
  shape: 'rect',
  params: { b: 0.01, h: 0.6 },
}
const TAPER_TIP: FrameSectionDef = {
  id: 22,
  name: '变截面端部',
  shape: 'rect',
  params: { b: 0.01, h: 0.3 },
}
const TAPER_SECTIONS: readonly FrameSectionDef[] = [TAPER_ROOT, TAPER_TIP]

function taperBeam(kind: 'linear' | 'stepped'): DocumentMember {
  return {
    id: 1,
    kind: 'frame',
    materialId: 2,
    points: [
      [0, 0, 3],
      [4, 0, 3],
    ],
    taper: {
      kind,
      stations: [
        { at: 0, sectionId: 21 },
        { at: 1, sectionId: 22 },
      ],
    },
    taperSegments: 2,
  }
}

/** 两段变截面梁：结点 0 / 2 / 4 m，单元 1/2 按 i→j。 */
const TAPER_MODEL: AnalysisModel = {
  dofs: 6,
  nodes: [
    { id: 1, coords: [0, 0, 3] },
    { id: 2, coords: [2, 0, 3] },
    { id: 3, coords: [4, 0, 3] },
  ],
  elements: [
    { id: 1, type: 'frame3d', nodes: [1, 2], material: 'Q355', props: { sectionId: 'sec-21' } },
    { id: 2, type: 'frame3d', nodes: [2, 3], material: 'Q355', props: { sectionId: 'sec-21' } },
  ],
}
const TAPER_MAP = new Map<number, readonly number[]>([[1, [1, 2]]])

const TAPER_CAPACITY_SEGMENT_0 = 140_109.375
const TAPER_CAPACITY_SEGMENT_1 = 71_484.375

test('抗弯变截面（linear）：段截面按段中点插值尺寸，控制段落在弯矩最大且截面较小处', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([taperBeam('linear')], { frameSections: TAPER_SECTIONS }),
      resultWith({
        恒载: {
          localEndForces: endForcesFor([
            [1, { mzI: 20_000, mzJ: 120_000 }],
            [2, { mzI: 120_000, mzJ: 0 }],
          ]),
        },
      }),
      TAPER_MODEL,
      TAPER_MAP,
    ),
  )

  assert.equal(result?.verdict, 'fail')
  // 两段弯矩包络都是 120 kN·m；段 1 的 W 更小 → 控制段是段 1。
  assert.equal(result?.demand, 120_000)
  closeTo(result?.capacity, TAPER_CAPACITY_SEGMENT_1, '段 1 的 M_e = W·f')
  assert.equal(result?.inputs['segmentCount'], 2)
  assert.equal(result?.inputs['controllingSegmentIndex'], 1)
  assert.equal(result?.inputs['controllingSegmentSectionSource'], 'taper-linear')
  assert.equal(result?.inputs['controllingSegmentSectionId'], 'sec-21', 'linear 段截面沿用下侧桩号 id（与派生同口径）')
  assert.match(String(result?.inputs['controllingSegmentSectionName']), /变截面根部 → 变截面端部/)
  assert.equal(result?.inputs['controllingSegmentStartAt'], 0.5)
  assert.equal(result?.inputs['controllingSegmentEndAt'], 1)
  closeTo(result?.inputs['Ww'] as number | undefined, 2.34375e-4, '段 1 的弹性截面模量')
  closeTo(
    result?.inputs['controllingSegmentRatio'] as number | undefined,
    120_000 / TAPER_CAPACITY_SEGMENT_1,
    '段 1 利用率',
  )
  // 段 0 只是对照：同样的弯矩在更大截面上利用率更低（不是控制段）。
  assert.ok(120_000 / TAPER_CAPACITY_SEGMENT_0 < (result?.inputs['controllingSegmentRatio'] as number))
})

test('抗弯变截面（stepped）：每段取下侧桩号截面，W 不插值', () => {
  // stepped 只在**桩号处**换截面：三个桩号（0 / 0.5 / 1）、每区间 1 段，
  // 得到 [0,0.5] 用根部、[0.5,1] 用中间截面（高度 0.45 m）。
  const steppedBeam: DocumentMember = {
    ...taperBeam('stepped'),
    taper: {
      kind: 'stepped',
      stations: [
        { at: 0, sectionId: 21 },
        { at: 0.5, sectionId: 23 },
        { at: 1, sectionId: 22 },
      ],
    },
    taperSegments: 1,
  }
  const mid: FrameSectionDef = { id: 23, name: '变截面中部', shape: 'rect', params: { b: 0.01, h: 0.45 } }
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steppedBeam], { frameSections: [...TAPER_SECTIONS, mid] }),
      resultWith({
        恒载: {
          localEndForces: endForcesFor([
            [1, { mzI: 0, mzJ: 120_000 }],
            [2, { mzI: 120_000, mzJ: 0 }],
          ]),
        },
      }),
      TAPER_MODEL,
      TAPER_MAP,
    ),
  )

  assert.equal(result?.verdict, 'fail')
  assert.equal(result?.inputs['controllingSegmentIndex'], 1)
  assert.equal(result?.inputs['controllingSegmentSectionSource'], 'taper-stepped')
  assert.equal(result?.inputs['controllingSegmentSectionId'], 'sec-23')
  // 段 1 用桩号 0.5 的 10×450 mm 截面：W = 0.01×0.45²/6 = 3.375e-4，M_e = 102 937.5 N·m。
  closeTo(result?.capacity, 102_937.5, 'stepped 段 1 的 M_e = W·f')
  assert.equal(result?.demand, 120_000)
})

test('抗弯多段：派生 props.Wv/Ww 与重建段截面不一致 → skipped（不拿错误抗力比端力）', () => {
  const mismatchedProps: AnalysisModel = {
    ...TAPER_MODEL,
    elements: [
      { id: 1, type: 'frame3d', nodes: [1, 2], material: 'Q355', props: { sectionId: 'sec-21', Wv: 1, Ww: 1 } },
      { id: 2, type: 'frame3d', nodes: [2, 3], material: 'Q355', props: { sectionId: 'sec-21', Wv: 1, Ww: 1 } },
    ],
  }
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([taperBeam('linear')], { frameSections: TAPER_SECTIONS }),
      resultWith({
        恒载: {
          localEndForces: endForcesFor([
            [1, { mzI: 0, mzJ: 1 }],
            [2, { mzI: 1, mzJ: 0 }],
          ]),
        },
      }),
      mismatchedProps,
      TAPER_MAP,
    ),
  )

  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /props\.W[vw]/)
  assert.match(result?.skipReason ?? '', /不一致/)
})

/* ───────────────── 抗弯：缺 memberElements / 段数据 → skipped ───────────────── */

test('抗弯多段：CheckContext 没有 memberElements → 显式 skipped，不退回"只验首段"', () => {
  const segmented = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam({ segments: 3 })]),
      resultWith({ 恒载: { localEndForces: endForcesFor([[1, { myI: 1 }]]) } }),
      SEGMENTED_MODEL,
    ),
  )
  assert.equal(segmented[0]?.verdict, 'skipped')
  assert.match(segmented[0]?.skipReason ?? '', /segments=3/)
  assert.match(segmented[0]?.skipReason ?? '', /memberElements/)
  assert.match(segmented[0]?.skipReason ?? '', /memberToElements/)

  const tapered = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([taperBeam('linear')], { frameSections: TAPER_SECTIONS }),
      resultWith({ 恒载: {} }),
      TAPER_MODEL,
    ),
  )
  assert.equal(tapered[0]?.verdict, 'skipped')
  assert.match(tapered[0]?.skipReason ?? '', /taper/)
  assert.match(tapered[0]?.skipReason ?? '', /memberElements/)
})

test('抗弯多段：memberElements 指向不存在的单元 → skipped，说明映射与模型不是同一份派生', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()]),
      resultWith({ 恒载: { localEndForces: endForces({ myI: 1 }) } }),
      MODEL,
      new Map<number, readonly number[]>([[1, [99]]]),
    ),
  )

  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /单元 99/)
  assert.match(result?.skipReason ?? '', /没有它/)
})

test('抗弯多段：包络缺一段端力 → 该工况 skipped（不能拿剩下的段冒充最大值）', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam({ segments: 3 })]),
      resultWith({
        恒载: {
          localEndForces: endForcesFor([
            [1, { myI: 0, myJ: 1 }],
            [2, { myI: 1, myJ: 0 }],
          ]),
        },
      }),
      SEGMENTED_MODEL,
      SEGMENTS_MAP,
    ),
  )

  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /第 3 段/)
  assert.match(result?.skipReason ?? '', /端力/)
})

/* ─────────────────────────── 塑性铰复核：pass / fail ─────────────────────────── */

function hingedDocument(hinge: NonNullable<DocumentMember['plasticHinge']>): ProjectDocumentV8 {
  return documentWith([steelBeam({ plasticHinge: hinge })])
}

test('塑性铰：i 端容量恰为 Wpl·fy → pass，criterion 给出两个数与偏差', () => {
  const [result] = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(
      hingedDocument({ i: { my: NORMATIVE_MPL_MY, mz: NORMATIVE_MPL_MZ } }),
      resultWith({}),
    ),
  )

  assert.ok(result)
  assert.equal(result.checkId, PLASTIC_HINGE_CHECK_ID)
  assert.equal(result.verdict, 'pass')
  assert.deepEqual(result.target, { kind: 'member', id: 1 })
  assert.equal(result.inputs['end'], 'i')
  assert.match(result.criterion, /my 用户/)
  assert.match(result.criterion, /规范/)
  assert.match(result.criterion, /一致/)
})

test('塑性铰：三位有效数字的舍入（2.42e5 / 5.20e5）仍判一致', () => {
  const [result] = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(hingedDocument({ i: { my: 2.42e5, mz: 5.2e5 } }), resultWith({})),
  )
  assert.equal(result?.verdict, 'pass')
  assert.equal(result?.inputs['tolerance'], PLASTIC_HINGE_CAPACITY_TOLERANCE)
})

test('塑性铰：用户容量与规范值差 23% → fail，消息给出两个数与差额百分比', () => {
  const [result] = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(
      hingedDocument({ i: { my: NORMATIVE_MPL_MY, mz: 4.0e5 } }),
      resultWith({}),
    ),
  )

  assert.equal(result?.verdict, 'fail')
  assert.match(result?.criterion ?? '', /不一致/)
  assert.match(result?.criterion ?? '', /mz 用户 400000/)
  assert.match(result?.criterion ?? '', /规范 519986\.25/)
  assert.match(result?.criterion ?? '', /偏差 23\./)
  assert.equal(result?.inputs['userMz'], 4.0e5)
  assert.ok(Math.abs((result?.inputs['normativeMz'] as number) - NORMATIVE_MPL_MZ) < 1e-6)
})

test('塑性铰：只声明 j 端 → 只产出一条（target 仍是整根构件）', () => {
  const results = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(
      hingedDocument({ j: { my: NORMATIVE_MPL_MY, mz: NORMATIVE_MPL_MZ } }),
      resultWith({}),
    ),
  )
  assert.equal(results.length, 1)
  assert.equal(results[0]?.inputs['end'], 'j')
  assert.equal(results[0]?.verdict, 'pass')
})

test('塑性铰：两端都声明 → i、j 各一条；mz 填错时该端 fail', () => {
  const results = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(
      hingedDocument({
        i: { my: NORMATIVE_MPL_MY, mz: NORMATIVE_MPL_MZ },
        j: { my: NORMATIVE_MPL_MY, mz: 1e5 },
      }),
      resultWith({}),
    ),
  )

  assert.deepEqual(results.map((result) => [result.inputs['end'], result.verdict]), [
    ['i', 'pass'],
    ['j', 'fail'],
  ])
  assert.equal(results[1]?.inputs['governingAxis'], 'mz')
})

/* ─────────────────────────── 塑性铰：缺数据 → skipped ─────────────────────────── */

test('塑性铰：没有任何构件声明 plasticHinge → 一条整体 skipped', () => {
  const results = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(documentWith([steelBeam()]), resultWith({})),
  )
  assert.equal(results.length, 1)
  assert.equal(results[0]?.verdict, 'skipped')
  assert.match(results[0]?.skipReason ?? '', /plasticHinge/)
})

test('塑性铰：容量是 NaN → skipped（不能拿 NaN 比较成 pass）', () => {
  const malformed = { i: { my: Number.NaN, mz: NORMATIVE_MPL_MZ } } as unknown as NonNullable<DocumentMember['plasticHinge']>
  const [result] = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(hingedDocument(malformed), resultWith({})),
  )
  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /不是正的有限数|NaN/)
})

test('塑性铰：声明了 plasticHinge 但两端都省略 → skipped，说明"省略端 = 不设铰"', () => {
  const [result] = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(hingedDocument({}), resultWith({})),
  )
  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /两端都没有容量/)
})

test('塑性铰：非梁柱构件声明 plasticHinge → skipped', () => {
  const slab: DocumentMember = {
    id: 9,
    kind: 'surface',
    sectionId: 11,
    materialId: 2,
    points: [
      [0, 0, 3],
      [4, 0, 3],
    ],
    plasticHinge: { i: { my: NORMATIVE_MPL_MY, mz: NORMATIVE_MPL_MZ } },
  }
  const [result] = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(documentWith([slab]), resultWith({})),
  )
  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /塑性铰只对框架（kind=frame）有意义/)
})

test('塑性铰：混凝土构件声明 plasticHinge → skipped，说明 Wpl·fy 是钢口径', () => {
  const [result] = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(
      documentWith([steelBeam({ materialId: 3, plasticHinge: { i: { my: 1e5, mz: 1e5 } } })], {
        materials: [C30],
      }),
      resultWith({}),
    ),
  )
  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /GB 50010-2010/)
})

test('塑性铰：斜杆 → skipped，说明主轴与单元局部轴不重合', () => {
  const sloped: DocumentMember = {
    ...steelBeam({ plasticHinge: { i: { my: NORMATIVE_MPL_MY, mz: NORMATIVE_MPL_MZ } } }),
    points: [
      [0, 0, 0],
      [4, 0, 3],
    ],
  }
  const [result] = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(documentWith([sloped]), resultWith({})),
  )
  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /斜杆/)
})


/* ─────────── ADR-0076：含反应谱包络组合的强度验算（真实 S±R） ─────────── */

function spectrumOutcome(amplitude: ElementLocalEndForces): SpectrumOutcome {
  return {
    method: 'SRSS',
    dampingRatio: 0.05,
    modesUsed: 1,
    massRatioByDir: [1, 0, 0],
    targetMassRatio: 0.9,
    periodRange: { min: 1, max: 1 },
    byDirection: [],
    combined: Float64Array.from(Array.from(amplitude.values)),
    directionalFactors: [{ dir: 0, factor: 1 }],
    warnings: [],
    amplitude: { endForces: amplitude, omissions: [] },
  }
}

/** 手写 min/max 包络（仅用于缺支端力的显式跳过用例，不用于 S±R 数值回归）。 */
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

test('抗弯包络（真实 S±R）：只对静力均值 S 做跨内平衡重建，再叠加 |M| 幅值 R', () => {
  const staticResult: CaseResult = { localEndForces: endForces({ mzI: 300_000 }) }
  // 幅值表要求逐分量非负：mzI 的原始元组下标 5 取 +200 kN·m。
  const amplitude = endForces({ mzI: -200_000 })
  const envelope = combineCaseResultsWithResponseSpectrum(
    { name: 'E1', kind: 'linear-add', factors: { 恒载: 1, RSA1: 1 } },
    { staticResults: { 恒载: staticResult }, spectra: { RSA1: spectrumOutcome(amplitude) } },
  )
  const base = resultWith({ 恒载: staticResult })
  const result: SolveResult = {
    ...base,
    combinations: { ...base.combinations, E1: envelope },
  }
  const results = runChecks(
    [steelBendingStrengthCheck],
    contextWith(documentWith([steelBeam()]), result),
  )
  const byCase = new Map(results.map((item) => [item.caseName, item]))
  const envelopeResult = byCase.get('E1（包络最不利）')
  assert.ok(envelopeResult !== undefined, '应产出带包络标签的结果')
  assert.equal(envelopeResult.verdict, 'fail')
  // S 的 |M|=300 kN·m + R 的 |M| 幅值 200 kN·m = 500 kN·m。
  assert.equal(envelopeResult.demand, 500_000)
  const meta = envelopeResult.inputs['envelope'] as
    | {
        readonly combination?: string
        readonly method?: string
        readonly branches?: readonly string[]
        readonly governingBranch?: string | null
      }
    | undefined
  assert.equal(meta?.combination, 'E1')
  assert.equal(meta?.method, 'S±R')
  assert.deepEqual(meta?.branches, ['min', 'max'])
  assert.equal(meta?.governingBranch, null)
})

test('F-19 工况过滤：未收敛 / 跳支 / P-Δ 近临界 / 弧长末态显式 skipped', () => {
  const base = resultWith({})
  const caseResult: CaseResult = { localEndForces: endForces({ mzI: 300_000 }) }
  const result: SolveResult = {
    ...base,
    cases: {
      非线性未收敛: {
        kind: 'nonlinear',
        result: caseResult,
        nonlinear: { converged: false, loadFactor: 0.4 },
      },
      非线性跳支: {
        kind: 'nonlinear',
        result: caseResult,
        nonlinear: { converged: true, loadFactor: 1, snapThroughSuspected: true },
      },
      PDelta近临界: {
        kind: 'p-delta',
        result: caseResult,
        pDelta: { converged: true, nearCritical: true },
      },
      弧长末态: {
        kind: 'arc-length',
        result: caseResult,
        arcLength: {},
      },
    } as unknown as SolveResult['cases'],
  }
  const results = runChecks(
    [steelBendingStrengthCheck],
    contextWith(documentWith([steelBeam()]), result),
  )
  const expectations: readonly (readonly [string, RegExp])[] = [
    ['非线性未收敛', /未收敛/],
    ['非线性跳支', /疑似跳支/],
    ['PDelta近临界', /接近临界荷载/],
    ['弧长末态', /弧长法/],
  ]
  for (const [name, pattern] of expectations) {
    const found = results.find((item) => item.caseName === name)
    assert.ok(found !== undefined, `工况「${name}」应有显式结论`)
    assert.equal(found.verdict, 'skipped')
    assert.match(found.skipReason ?? '', pattern)
    assert.equal(found.demand, undefined, '不可用结果不得给出 demand')
  }
})

test('抗弯包络缺支端力：显式 skipped 并说明是 min/max 哪一支缺失，不补零、不取另一支', () => {
  const base = resultWith({ 恒载: { localEndForces: endForces({ mzI: 100_000 }) } })
  const result = {
    ...base,
    combinations: {
      ...base.combinations,
      E1: envelopeOf(
        {},
        { localEndForces: endForces({ mzI: 500_000 }) },
      ),
    },
  }
  const results = runChecks(
    [steelBendingStrengthCheck],
    contextWith(documentWith([steelBeam()]), result),
  )
  const envelope = results.find((item) => item.caseName === 'E1（包络最不利）')
  assert.ok(envelope !== undefined)
  assert.equal(envelope.verdict, 'skipped')
  assert.match(envelope.skipReason ?? '', /min 支/)
  assert.match(envelope.skipReason ?? '', /包络/)
  assert.equal(envelope.demand, undefined)
})
