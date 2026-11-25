import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@zhuoju36/bio-sdk'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  runChecks,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseOutcome,
  CheckContext,
  DocumentMember,
  ElementLocalEndForces,
  MaterialDef,
  ProjectDocument,
  SectionDef,
  SolveResult,
} from '@zhuoju36/bio-struct-analysis'

import {
  BENDING_STRENGTH_CHECK_ID,
  PLASTIC_HINGE_CAPACITY_TOLERANCE,
  PLASTIC_HINGE_CHECK_ID,
  plasticHingeConsistencyCheck,
  steelBendingStrengthCheck,
} from './strength-checks.ts'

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

const HW300: SectionDef = {
  id: 11,
  name: 'HW300×300',
  shape: 'h',
  params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
}

const Q355: MaterialDef = { id: 2, name: 'Q355', kind: 'steel', E: 2.06e11, nu: 0.3 }
const C30: MaterialDef = { id: 3, name: 'C30', kind: 'concrete', E: 3.0e10 }

/** HW300×300 + Q355 的规范量（手算：WplU·355、Wu·305）。 */
const NORMATIVE_MPL_MY = 1.46475e-3 * 3.55e8
const NORMATIVE_MPL_MZ = 6.8175e-4 * 3.55e8
const ELASTIC_CAPACITY_MY = 405299.25
const ELASTIC_CAPACITY_MZ = 137295.75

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
  options: { readonly sections?: readonly SectionDef[]; readonly materials?: readonly MaterialDef[] } = {},
): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '强度判据测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members,
    sections: options.sections ?? [HW300],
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
      props: { sectionId: 11 },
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

function resultWith(
  cases: Record<
    string,
    { readonly localEndForces?: ElementLocalEndForces; readonly globalEndForces?: ElementLocalEndForces }
  >,
): SolveResult {
  // v4：逐工况结果按 kind 判别；验算只读静力类（endForces）。
  const solved: Record<string, CaseOutcome> = {}
  for (const [name, value] of Object.entries(cases)) {
    solved[name] = { kind: 'static', result: value }
  }
  return {
    cases: solved,
    combinations: {},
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

function contextWith(
  document: ProjectDocument,
  result: SolveResult,
  model: AnalysisModel = MODEL,
): CheckContext {
  return { document, model, result, metric: () => [] }
}

/* ─────────────────────────── 抗弯强度：三态 ─────────────────────────── */

test('抗弯：M=3.0e5 < W·f=4.0529925e5 → pass，demand/capacity/单位齐全', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(documentWith([steelBeam()]), resultWith({ 恒载: { localEndForces: endForces({ myI: 300_000 }) } })),
  )

  assert.ok(result)
  assert.equal(result.checkId, BENDING_STRENGTH_CHECK_ID)
  assert.equal(result.verdict, 'pass')
  assert.equal(result.demand, 300_000)
  assert.equal(result.capacity, ELASTIC_CAPACITY_MY)
  assert.equal(result.unit, 'N·m')
  assert.deepEqual(result.target, { kind: 'member', id: 1 })
  assert.equal(result.caseName, '恒载')
  assert.equal(result.inputs['grade'], 'Q355')
  assert.equal(result.inputs['gammaX'], 1)
  assert.equal(result.inputs['controllingAxis'], 'my')
  assert.equal(result.inputs['demandSource'], 'localEndForces')
})

test('抗弯：M=5.0e5 > W·f → fail（不是"无法判断"）', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(documentWith([steelBeam()]), resultWith({ 恒载: { localEndForces: endForces({ myI: 500_000 }) } })),
  )

  assert.equal(result?.verdict, 'fail')
  assert.equal(result?.demand, 500_000)
  assert.ok((result?.demand ?? 0) > (result?.capacity ?? 0))
})

test('抗弯：两个方向都算，取比值更大的方向作为控制值（mz 控制）', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()]),
      resultWith({ 恒载: { localEndForces: endForces({ myI: 100_000, mzI: 200_000 }) } }),
    ),
  )

  assert.equal(result?.verdict, 'fail')
  assert.equal(result?.inputs['controllingAxis'], 'mz')
  assert.equal(result?.demand, 200_000)
  assert.equal(result?.capacity, ELASTIC_CAPACITY_MZ)
  // 两轴比值都留痕，计算书可逐项复核。
  assert.equal(result?.inputs['ratioMy'], 100_000 / ELASTIC_CAPACITY_MY)
  assert.equal(result?.inputs['ratioMz'], 200_000 / ELASTIC_CAPACITY_MZ)
})

test('抗弯边界是「≤」：恰好 M = W·f 判 pass', () => {
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()]),
      resultWith({ 恒载: { localEndForces: endForces({ myI: ELASTIC_CAPACITY_MY }) } }),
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
        恒载: { localEndForces: endForces({ myI: 100_000 }) },
        风载: { localEndForces: endForces({ myI: 500_000 }) },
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
      resultWith({ 推覆: { globalEndForces: endForces({ myI: 500_000 }) } }),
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
  const brace = steelBeam({ releases: { i: ['ry', 'rz'], j: ['ry', 'rz'] } })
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
  const broken: SectionDef = { ...HW300, params: { h: 0.3, b: Number.NaN, tw: 0.01, tf: 0.015 } }
  const [result] = runChecks(
    [steelBendingStrengthCheck],
    contextWith(
      documentWith([steelBeam()], { sections: [broken] }),
      resultWith({ 恒载: { localEndForces: endForces({ myI: 1 }) } }),
    ),
  )
  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /params\.b/)
})

/* ─────────────────────────── 塑性铰复核：pass / fail ─────────────────────────── */

function hingedDocument(hinge: NonNullable<DocumentMember['plasticHinge']>): ProjectDocument {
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

test('塑性铰：三位有效数字的舍入（5.20e5 / 2.42e5）仍判一致', () => {
  const [result] = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(hingedDocument({ i: { my: 5.2e5, mz: 2.42e5 } }), resultWith({})),
  )
  assert.equal(result?.verdict, 'pass')
  assert.equal(result?.inputs['tolerance'], PLASTIC_HINGE_CAPACITY_TOLERANCE)
})

test('塑性铰：用户容量与规范值差 23% → fail，消息给出两个数与差额百分比', () => {
  const [result] = runChecks(
    [plasticHingeConsistencyCheck],
    contextWith(
      hingedDocument({ i: { my: 4.0e5, mz: NORMATIVE_MPL_MZ } }),
      resultWith({}),
    ),
  )

  assert.equal(result?.verdict, 'fail')
  assert.match(result?.criterion ?? '', /不一致/)
  assert.match(result?.criterion ?? '', /my 用户 400000/)
  assert.match(result?.criterion ?? '', /规范 519986\.25/)
  assert.match(result?.criterion ?? '', /偏差 23\./)
  assert.equal(result?.inputs['userMy'], 4.0e5)
  assert.ok(Math.abs((result?.inputs['normativeMy'] as number) - NORMATIVE_MPL_MY) < 1e-6)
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
