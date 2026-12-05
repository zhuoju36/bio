/**
 * v8 P2-B：SRC / CFST 组合截面的**示例 + 真机对拍**。
 *
 * 覆盖：
 *  - `src-frame` 新算例：validate 0 error、派生成功、静力求解、自重 / 温度工况；
 *  - `cfst-column` 既有算例复核（轴压 + 纯弯解析解）；
 *  - 组合截面悬臂的**模态**频率与"等效单材料"解析解对拍；
 *  - 组合截面**温度**轴力 `ΣE_iA_iα_iΔT` 与梯度弯矩 `E_refI_eqα_fΔT/h`；
 *  - 显式边界：参考材料悬空 / part 材料 kind 错配（文档校验）。
 *
 * 数字来源：手算公式写在 `composite-v8.hand.ts`（不调用派生实现），
 * 本文件只做"文档 → 派生 IR → 真机求解"的端到端对拍。
 *
 * femrs WASM 找不到时相关用例跳过并打印原因（构建物不入库），不假装通过。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { firstOutcomeOfKind, validateProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseOutcome,
  CaseResult,
  FrameSection,
  ProjectDocumentV8,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'
import { deriveAnalysisModel } from '@building-in-one/bio-struct-model'
import type { StructModel } from '@building-in-one/bio-struct-model'
import { FemrsSolver, createNodeLoader } from '@building-in-one/bio-struct-solver-femrs'

import { buildWorkspace } from './model.ts'
import { FEMRS_PATH, FEMRS_SKIP } from './struct-wiring-test-helpers.ts'

const G = 9.80665
const PI = Math.PI
const L = 3.6
/** 悬臂梁一阶弯曲特征值 β₁²（固定-自由）。 */
const CANTILEVER_BETA1_SQ = 1.875104068711961 ** 2

/* ─────────────────────────── 手算公式（独立于派生实现） ─────────────────────────── */

interface HandValues {
  readonly Aeq: number
  readonly Iu: number
  readonly Iv: number
  readonly massPerLength: number
  readonly EA: number
  readonly EIu: number
  readonly EIv: number
  readonly alphaAxial: number
  readonly alphaFlexural: number
}

function cfstHand(Ec: number, Es: number, rhoC: number, rhoS: number, alphaC: number, alphaS: number): HandValues {
  const d = 0.4
  const t = 0.01
  const di = d - 2 * t
  const As = (PI / 4) * (d ** 2 - di ** 2)
  const Ac = (PI / 4) * di ** 2
  const Is = (PI / 64) * (d ** 4 - di ** 4)
  const Ic = (PI / 64) * di ** 4
  const n = Es / Ec
  const Aeq = Ac + n * As
  const I = Ic + n * Is
  const mass = rhoC * Ac + rhoS * As
  return {
    Aeq,
    Iu: I,
    Iv: I,
    massPerLength: mass,
    EA: Ec * Aeq,
    EIu: Ec * I,
    EIv: Ec * I,
    alphaAxial: (Ec * Ac * alphaC + Es * As * alphaS) / (Ec * Ac + Es * As),
    alphaFlexural: (Ec * Ic * alphaC + Es * Is * alphaS) / (Ec * Ic + Es * Is),
  }
}

function srcHand(Ec: number, Es: number, Er: number, rho: number, alphaC: number, alphaS: number): HandValues {
  const Ac = 0.6 * 0.6
  const Icu = (0.6 * 0.6 ** 3) / 12
  const Icv = (0.6 * 0.6 ** 3) / 12
  const h = 0.4
  const b = 0.3
  const tw = 0.01
  const tf = 0.016
  const hw = h - 2 * tf
  const As = 2 * b * tf + hw * tw
  const Isu = 2 * ((b * tf ** 3) / 12 + b * tf * ((h - tf) / 2) ** 2) + (tw * hw ** 3) / 12
  const Isv = (2 * tf * b ** 3 + hw * tw ** 3) / 12
  const db = 0.025
  const Ab = (PI * db ** 2) / 4
  const ownI = (PI * db ** 4) / 64
  const positions: readonly (readonly [number, number])[] = [
    [0.265, 0.265],
    [-0.265, 0.265],
    [-0.265, -0.265],
    [0.265, -0.265],
    [0, 0.265],
    [0, -0.265],
    [0.265, 0],
    [-0.265, 0],
  ]
  let Iru = 0
  let Irv = 0
  for (const [y, z] of positions) {
    Iru += ownI + Ab * z * z
    Irv += ownI + Ab * y * y
  }
  const Ar = Ab * positions.length
  const nS = Es / Ec
  const nR = Er / Ec
  const Aeq = Ac + nS * As + nR * Ar
  const Iu = Icu + nS * Isu + nR * Iru
  const Iv = Icv + nS * Isv + nR * Irv
  const mass = rho * Ac + 7850 * As + 7850 * Ar
  return {
    Aeq,
    Iu,
    Iv,
    massPerLength: mass,
    EA: Ec * Aeq,
    EIu: Ec * Iu,
    EIv: Ec * Iv,
    alphaAxial: (Ec * Ac * alphaC + Es * As * alphaS + Er * Ar * alphaS) / (Ec * Ac + Es * As + Er * Ar),
    alphaFlexural:
      (Ec * Icu * alphaC + Es * Isu * alphaS + Er * Iru * alphaS) / (Ec * Icu + Es * Isu + Er * Iru),
  }
}

/* ─────────────────────────── 断言 / 取值 ─────────────────────────── */

function rel(actual: number, expected: number, tolerance: number, what: string): void {
  const error = Math.abs(actual - expected) / Math.abs(expected)
  assert.ok(error <= tolerance, `${what}: 实际 ${actual}，期望 ${expected}，相对误差 ${error}`)
}

function numberProp(props: Readonly<Record<string, unknown>>, key: string): number {
  const value = props[key]
  assert.equal(typeof value, 'number', `props.${key} 必须是数值，实际 ${String(value)}`)
  return value as number
}

function errorsOf(doc: ProjectDocumentV8): readonly string[] {
  return validateProjectDocumentV8(doc)
    .issues.filter((issue) => issue.severity === 'error')
    .map((issue) => issue.code)
}

function nodeIndex(model: AnalysisModel, nodeId: number): number {
  const index = model.nodes.findIndex((node) => node.id === nodeId)
  assert.ok(index >= 0, `模型里没有结点 ${nodeId}`)
  return index
}

function displacementAt(result: CaseResult, model: AnalysisModel, nodeId: number, dof: number): number {
  const values = result.displacements
  assert.ok(values !== undefined, '静力结果必须有位移')
  return values[nodeIndex(model, nodeId) * (model.dofs ?? 6) + dof] ?? Number.NaN
}

function reactionAt(result: CaseResult, model: AnalysisModel, nodeId: number, dof: number): number {
  const values = result.reactions
  assert.ok(values !== undefined, '静力结果必须有反力')
  return values[nodeIndex(model, nodeId) * (model.dofs ?? 6) + dof] ?? Number.NaN
}

/** 总质量：内核 lumped mass 每个结点三个平动分量相同，只数 X 分量。 */
function totalMassOf(model: AnalysisModel, mass: Float64Array | undefined): number {
  assert.ok(mass !== undefined, '静力 / 模态结果应带 lumped mass')
  let total = 0
  for (let node = 0; node < model.nodes.length; node += 1) {
    const value = mass[node * (model.dofs ?? 6)]
    if (value !== undefined) total += value
  }
  return total
}

function totalMass(model: AnalysisModel, result: CaseResult): number {
  return totalMassOf(model, result.mass)
}

/* ─────────────────────────── 悬臂夹具（同一截面） ─────────────────────────── */

function cantileverModel(options: {
  readonly section: FrameSection
  readonly materials: readonly StructMaterial[]
  readonly segments?: number
}): StructModel {
  return {
    name: '组合截面悬臂',
    materials: options.materials,
    frameSections: [options.section],
    surfaceSections: [],
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'M1',
        sectionId: options.section.id,
        points: [[0, 0, 0], [0, 0, L]],
        ...(options.segments === undefined ? {} : { segments: options.segments }),
      },
    ],
  }
}

function staticSolver(derived: ReturnType<typeof deriveAnalysisModel>): FemrsSolver {
  const path = FEMRS_PATH
  assert.ok(path !== undefined, 'FEMRS_SKIP 为 false 时模块路径必须存在')
  return new FemrsSolver({
    load: createNodeLoader({ modulePath: path }),
    derivationFingerprint: derived.fingerprint,
  })
}

/* ─────────────────────────── 示例：SRC 门式刚架 ─────────────────────────── */

test('SRC 算例：validate 0 error、派生成功、换算截面 / 质量与手算逐项一致（1e-9）', () => {
  const workspace = buildWorkspace('src-frame')
  const doc = workspace.document
  assert.deepEqual(errorsOf(doc), [], 'src-frame 不应有校验 error')
  assert.equal(workspace.derived.warnings.length, 0, 'SRC 示例不应有派生 warning')

  const materials = doc.materials
  const concrete = materials.find((m) => m.name === 'C40')
  const steel = materials.find((m) => m.name === 'Q355')
  const rebar = materials.find((m) => m.name === 'HRB400')
  assert.ok(concrete && steel && rebar)
  const hand = srcHand(
    concrete.elastic.E * 1000,
    steel.elastic.E * 1000,
    rebar.elastic.E * 1000,
    2500,
    1e-5,
    1.2e-5,
  )

  for (const element of workspace.analysis.elements) {
    const props = element.props ?? {}
    rel(numberProp(props, 'A'), hand.Aeq, 1e-9, `单元 ${element.id} A_eq`)
    rel(numberProp(props, 'Iu'), hand.Iu, 1e-9, `单元 ${element.id} Iu_eq`)
    rel(numberProp(props, 'Iv'), hand.Iv, 1e-9, `单元 ${element.id} Iv_eq`)
    rel(numberProp(props, 'E') * numberProp(props, 'A'), hand.EA, 1e-9, `单元 ${element.id} EA`)
    rel(numberProp(props, 'E') * numberProp(props, 'Iu'), hand.EIu, 1e-9, `单元 ${element.id} EIu`)
    rel(numberProp(props, 'massPerLength'), hand.massPerLength, 1e-9, `单元 ${element.id} 线质量`)
    rel(
      numberProp(props, 'density') * numberProp(props, 'A'),
      hand.massPerLength,
      1e-9,
      `单元 ${element.id} ρ_eq·A_eq`,
    )
  }

  // 温度工况：三根构件都应拿到组合截面的等效 α（均匀升温 → 轴力权重）。
  const temperatureCase = workspace.analysis.cases?.find((entry) => entry.name === '温度')
  assert.ok(temperatureCase)
  const temperatures = temperatureCase.temperatureLoads ?? []
  assert.equal(temperatures.length, 3)
  for (const load of temperatures) rel(load.alpha, hand.alphaAxial, 1e-12, 'SRC 示例等效 α')
})

test(
  'SRC 门式刚架：静力 / 自重 / 温度真机求解与手算平衡对拍',
  { skip: FEMRS_SKIP },
  async (t) => {
    const workspace = buildWorkspace('src-frame')
    const model = workspace.analysis
    const solver = staticSolver(workspace.derived)
    const result = await solver.solve(model)

    const props = model.elements[0]!.props ?? {}
    const massPerLength = numberProp(props, 'massPerLength')
    const totalLength = 3.6 + 6 + 3.6
    const selfWeight = massPerLength * totalLength * G
    const lineLoad = 20_000 * 6
    const expectedDeadVertical = lineLoad + selfWeight

    const dead = firstStatic(result.cases['恒载'])
    const deadVertical = model.nodes.reduce(
      (sum, node) => sum + reactionAt(dead, model, node.id, 2),
      0,
    )
    const deadHorizontal = model.nodes.reduce(
      (sum, node) => sum + reactionAt(dead, model, node.id, 0),
      0,
    )
    t.diagnostic(
      `SRC 恒载：ΣFz=${deadVertical.toExponential(9)} N（线荷载 ${lineLoad} + 自重 ${selfWeight.toExponential(9)}），` +
        `ΣFx=${deadHorizontal.toExponential(3)} N`,
    )
    rel(deadVertical, expectedDeadVertical, 1e-9, 'SRC 恒载竖向反力 = 线荷载 + 自重')
    assert.ok(Math.abs(deadHorizontal) <= 1e-6 * expectedDeadVertical, '恒载水平反力应自平衡')

    // 自重 / 质量：内核 lumped mass 总量必须是 Σρ_iA_i·L。
    rel(totalMass(model, dead), massPerLength * totalLength, 1e-9, 'SRC 总质量 = ΣρA·L')

    // 风载：ΣFx = −40 kN；对 Y 轴倾覆弯矩 = −40 kN × 3.6 m。
    const wind = firstStatic(result.cases['风载'])
    let windFx = 0
    let windMy = 0
    for (const node of model.nodes) {
      const fx = reactionAt(wind, model, node.id, 0)
      const my = reactionAt(wind, model, node.id, 4)
      windFx += fx
      windMy += my + node.coords[2] * fx - node.coords[0] * reactionAt(wind, model, node.id, 2)
    }
    t.diagnostic(`SRC 风载：ΣFx=${windFx} N，ΣM_y=${windMy} N·m`)
    rel(windFx, -40_000, 1e-9, 'SRC 风载水平反力')
    rel(windMy, -40_000 * 3.6, 1e-9, 'SRC 风载倾覆弯矩')

    // 温度：整体自平衡（没有外力，升温只产生内力）。
    const temperature = firstStatic(result.cases['温度'])
    let tempFx = 0
    let tempFz = 0
    for (const node of model.nodes) {
      tempFx += reactionAt(temperature, model, node.id, 0)
      tempFz += reactionAt(temperature, model, node.id, 2)
    }
    t.diagnostic(`SRC 温度：ΣFx=${tempFx.toExponential(3)} N，ΣFz=${tempFz.toExponential(3)} N`)
    assert.ok(Math.abs(tempFx) <= 1e-6 * selfWeight, '温度工况水平反力应自平衡')
    assert.ok(Math.abs(tempFz) <= 1e-6 * selfWeight, '温度工况竖向反力应自平衡')
  },
)

/* ─────────────────────────── 示例：CFST 柱复核 ─────────────────────────── */

test('CFST 算例：validate 0 error、派生量与手算逐项一致（1e-9）', () => {
  const workspace = buildWorkspace('cfst-column')
  const doc = workspace.document
  assert.deepEqual(errorsOf(doc), [])
  const concrete = doc.materials.find((m) => m.name === 'C40')
  const steel = doc.materials.find((m) => m.name === 'Q355')
  assert.ok(concrete && steel)
  const hand = cfstHand(concrete.elastic.E * 1000, steel.elastic.E * 1000, 2500, 7850, 1e-5, 1.2e-5)
  const props = workspace.analysis.elements[0]!.props ?? {}
  rel(numberProp(props, 'A'), hand.Aeq, 1e-9, 'CFST A_eq')
  rel(numberProp(props, 'Iu'), hand.Iu, 1e-9, 'CFST Iu_eq')
  rel(numberProp(props, 'E') * numberProp(props, 'A'), hand.EA, 1e-9, 'CFST EA')
  rel(numberProp(props, 'massPerLength'), hand.massPerLength, 1e-9, 'CFST 线质量')
  rel(numberProp(props, 'density') * numberProp(props, 'A'), hand.massPerLength, 1e-9, 'CFST ρ_eq·A_eq')
})

test(
  'CFST 悬臂柱：轴压 + 纯弯与解析解对拍（相对 1e-9）',
  { skip: FEMRS_SKIP },
  async (t) => {
    const workspace = buildWorkspace('cfst-column')
    const model = workspace.analysis
    const solver = staticSolver(workspace.derived)
    const result = await solver.solve(model)
    const props = model.elements[0]!.props ?? {}
    const E = numberProp(props, 'E')
    const A = numberProp(props, 'A')
    const I = numberProp(props, 'Iv')
    const As = numberProp(props, 'Asu')
    const nu = numberProp(props, 'nu')
    const Gmod = E / (2 * (1 + nu))

    // 恒载：柱顶轴力 −800 kN（结点 2、自由度 2）。
    const axial = firstStatic(result.cases['恒载'])
    const axialDisp = displacementAt(axial, model, 2, 2)
    const axialAnalytic = (-800_000 * 3.6) / (E * A)
    t.diagnostic(`CFST 轴向位移：计算 ${axialDisp.toExponential(9)} m，解析 ${axialAnalytic.toExponential(9)} m`)
    rel(axialDisp, axialAnalytic, 1e-9, 'CFST 轴向位移')

    // 风载：柱顶水平力 60 kN（结点 2、自由度 0）。
    const lateral = firstStatic(result.cases['风载'])
    const lateralDisp = displacementAt(lateral, model, 2, 0)
    const bending = (60_000 * 3.6 ** 3) / (3 * E * I)
    const shear = (60_000 * 3.6) / (Gmod * As)
    t.diagnostic(
      `CFST 悬臂侧移：计算 ${lateralDisp.toExponential(9)} m，解析 ${(bending + shear).toExponential(9)} m` +
        `（弯曲 ${bending.toExponential(6)} + 剪切 ${shear.toExponential(6)}）`,
    )
    rel(lateralDisp, bending + shear, 1e-9, 'CFST 悬臂侧移（Timoshenko + 剪切）')
  },
)

/* ─────────────────────────── 模态：等效单材料解析 ─────────────────────────── */

test(
  '组合截面模态：SRC 悬臂一阶 / 二阶弯曲频率与 EI/ΣρA 解析解对拍（<2%）',
  { skip: FEMRS_SKIP },
  async (t) => {
    const workspace = buildWorkspace('src-frame')
    const doc = workspace.document
    const concrete = doc.materials.find((m) => m.name === 'C40')!
    const steel = doc.materials.find((m) => m.name === 'Q355')!
    const rebar = doc.materials.find((m) => m.name === 'HRB400')!
    const hand = srcHand(
      concrete.elastic.E * 1000,
      steel.elastic.E * 1000,
      rebar.elastic.E * 1000,
      2500,
      1e-5,
      1.2e-5,
    )
    const section = doc.frameSections[0]!
    const derived = deriveAnalysisModel(
      cantileverModel({ section, materials: doc.materials, segments: 20 }),
    )
    const model: AnalysisModel = {
      ...derived.model,
      restraints: [{ node: 1, fixed: 0b111111 }],
      cases: [
        { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 4, massSource: 'dead', method: 'eigen' } },
      ],
    }
    const solver = staticSolver(derived)
    const result = await solver.solve(model)
    const modal = firstOutcomeOfKind(result, 'modal')?.modal
    assert.ok(modal)
    const frequencies = [...modal.frequencies]
    const analyticWeak = (CANTILEVER_BETA1_SQ / (2 * Math.PI)) * Math.sqrt(hand.EIv / (hand.massPerLength * L ** 4))
    const analyticStrong = (CANTILEVER_BETA1_SQ / (2 * Math.PI)) * Math.sqrt(hand.EIu / (hand.massPerLength * L ** 4))
    t.diagnostic(
      `SRC 模态：f1=${frequencies[0]?.toFixed(4)} Hz（弱轴解析 ${analyticWeak.toFixed(4)}），` +
        `f2=${frequencies[1]?.toFixed(4)} Hz（强轴解析 ${analyticStrong.toFixed(4)}）`,
    )
    assert.ok(frequencies.length >= 2)
    assert.ok(
      Math.abs(frequencies[0]! - analyticWeak) / analyticWeak < 0.02,
      `SRC 一阶弯曲频率误差超 2%：${frequencies[0]} vs ${analyticWeak}`,
    )
    assert.ok(
      Math.abs(frequencies[1]! - analyticStrong) / analyticStrong < 0.02,
      `SRC 二阶弯曲频率误差超 2%：${frequencies[1]} vs ${analyticStrong}`,
    )

    // 质量矩阵必须来自真实质量 ΣρA；否则频率按 √(质量) 整体偏移。
    // 用同一截面的单段悬臂做一次自重求解读 lumped mass（模态结果的总质量
    // 口径随内核实现有折减，不宜作为质量链的唯一证据）。
    const massDerived = deriveAnalysisModel(cantileverModel({ section, materials: doc.materials }))
    const massModel: AnalysisModel = {
      ...massDerived.model,
      restraints: [{ node: 1, fixed: 0b111111 }],
      cases: [
        { name: '自重', type: 'linear-static', spec: { type: 'linear-static' }, gravity: 1 },
      ],
    }
    const massResult = await staticSolver(massDerived).solve(massModel)
    rel(
      totalMass(massModel, firstStatic(massResult.cases['自重'])),
      hand.massPerLength * L,
      1e-9,
      'SRC 模态质量 = ΣρA·L',
    )
  },
)

test(
  '组合截面模态：CFST 悬臂一阶弯曲频率与等效单材料解析解对拍（<2%）',
  { skip: FEMRS_SKIP },
  async (t) => {
    const workspace = buildWorkspace('cfst-column')
    const doc = workspace.document
    const concrete = doc.materials.find((m) => m.name === 'C40')!
    const steel = doc.materials.find((m) => m.name === 'Q355')!
    const hand = cfstHand(concrete.elastic.E * 1000, steel.elastic.E * 1000, 2500, 7850, 1e-5, 1.2e-5)
    const section = doc.frameSections[0]!
    const derived = deriveAnalysisModel(
      cantileverModel({ section, materials: doc.materials, segments: 20 }),
    )
    const model: AnalysisModel = {
      ...derived.model,
      restraints: [{ node: 1, fixed: 0b111111 }],
      cases: [
        { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' } },
      ],
    }
    const solver = staticSolver(derived)
    const result = await solver.solve(model)
    const modal = firstOutcomeOfKind(result, 'modal')?.modal
    assert.ok(modal)
    const f1 = modal.frequencies[0]!
    const analytic = (CANTILEVER_BETA1_SQ / (2 * Math.PI)) * Math.sqrt(hand.EIu / (hand.massPerLength * L ** 4))
    t.diagnostic(`CFST 模态：f1=${f1.toFixed(4)} Hz，解析 ${analytic.toFixed(4)} Hz`)
    assert.ok(Math.abs(f1 - analytic) / analytic < 0.02, `CFST 一阶频率误差超 2%：${f1} vs ${analytic}`)
  },
)

/* ─────────────────────────── 温度：ΣE_iA_iα_iΔT / 梯度弯矩 ─────────────────────────── */

function temperatureModel(section: FrameSection, materials: readonly StructMaterial[], dt: {
  dtUniform: number
  dtGradient?: number
}): StructModel {
  return {
    ...cantileverModel({ section, materials }),
    patterns: [
      {
        id: 10,
        name: '温度',
        kind: 'temperature',
        loads: [
          {
            kind: 'temperature',
            member: 1,
            dtUniform: dt.dtUniform,
            ...(dt.dtGradient === undefined ? {} : { dtGradient: dt.dtGradient }),
          },
        ],
      },
    ],
    loadCases: [{ name: '温度', type: 'linear-static', loads: [{ pattern: '温度', factor: 1 }], spec: { type: 'linear-static' } }],
  }
}

test(
  '组合截面温度：均匀升温轴力 = ΣE_iA_iα_iΔT；梯度弯矩 = E_refI_eqα_fΔT/h',
  { skip: FEMRS_SKIP },
  async (t) => {
    const srcDoc = buildWorkspace('src-frame').document
    const cfstDoc = buildWorkspace('cfst-column').document

    const cases: {
      readonly name: string
      readonly section: FrameSection
      readonly materials: readonly StructMaterial[]
      readonly hand: HandValues
      readonly dtUniform: number
      readonly dtGradient: number
      readonly height: number
      readonly mode: 'uniform' | 'gradient'
    }[] = []

    {
      const concrete = srcDoc.materials.find((m) => m.name === 'C40')!
      const steel = srcDoc.materials.find((m) => m.name === 'Q355')!
      const rebar = srcDoc.materials.find((m) => m.name === 'HRB400')!
      cases.push({
        name: 'SRC',
        section: srcDoc.frameSections[0]!,
        materials: srcDoc.materials,
        hand: srcHand(
          concrete.elastic.E * 1000,
          steel.elastic.E * 1000,
          rebar.elastic.E * 1000,
          2500,
          1e-5,
          1.2e-5,
        ),
        dtUniform: 30,
        dtGradient: 0,
        height: 0.6,
        mode: 'uniform',
      })
      cases.push({
        name: 'SRC',
        section: srcDoc.frameSections[0]!,
        materials: srcDoc.materials,
        hand: srcHand(
          concrete.elastic.E * 1000,
          steel.elastic.E * 1000,
          rebar.elastic.E * 1000,
          2500,
          1e-5,
          1.2e-5,
        ),
        dtUniform: 0,
        dtGradient: 30,
        height: 0.6,
        mode: 'gradient',
      })
    }
    {
      const concrete = cfstDoc.materials.find((m) => m.name === 'C40')!
      const steel = cfstDoc.materials.find((m) => m.name === 'Q355')!
      const hand = cfstHand(concrete.elastic.E * 1000, steel.elastic.E * 1000, 2500, 7850, 1e-5, 1.2e-5)
      cases.push({
        name: 'CFST',
        section: cfstDoc.frameSections[0]!,
        materials: cfstDoc.materials,
        hand,
        dtUniform: 30,
        dtGradient: 0,
        height: 0.4,
        mode: 'uniform',
      })
      cases.push({
        name: 'CFST',
        section: cfstDoc.frameSections[0]!,
        materials: cfstDoc.materials,
        hand,
        dtUniform: 0,
        dtGradient: 30,
        height: 0.4,
        mode: 'gradient',
      })
    }

    for (const entry of cases) {
      const derived = deriveAnalysisModel(
        temperatureModel(entry.section, entry.materials, {
          dtUniform: entry.dtUniform,
          ...(entry.dtGradient === 0 ? {} : { dtGradient: entry.dtGradient }),
        }),
      )
      const temperature = derived.model.cases?.[0]?.temperatureLoads?.[0]
      assert.ok(temperature)
      const restraintTop = entry.mode === 'gradient' ? 0b111111 : 0b100
      const model: AnalysisModel = {
        ...derived.model,
        restraints: [
          { node: 1, fixed: 0b111111 },
          { node: 2, fixed: restraintTop },
        ],
      }
      const solver = staticSolver(derived)
      const result = await solver.solve(model)
      const caseResult = firstStatic(result.cases['温度'])
      if (entry.mode === 'uniform') {
        const expected = handAxialForce(entry.hand, entry.dtUniform)
        const computed = Math.abs(reactionAt(caseResult, model, 1, 2))
        t.diagnostic(`${entry.name} 均匀升温 ${entry.dtUniform} K：N=${computed.toExponential(9)} N，手算 ${expected.toExponential(9)} N`)
        rel(computed, expected, 1e-9, `${entry.name} 均匀升温轴力 ΣEAαΔT`)
        rel(temperature.alpha, entry.hand.alphaAxial, 1e-12, `${entry.name} 均匀 α`)
      } else {
        const expected = handGradientMoment(entry.hand, entry.dtGradient, entry.height)
        const computed = Math.abs(reactionAt(caseResult, model, 1, 3))
        t.diagnostic(`${entry.name} 梯度 ${entry.dtGradient} K：M=${computed.toExponential(9)} N·m，手算 ${expected.toExponential(9)} N·m`)
        rel(computed, expected, 1e-9, `${entry.name} 梯度弯矩 E_refI_eqα_fΔT/h`)
        rel(temperature.alpha, entry.hand.alphaFlexural, 1e-12, `${entry.name} 梯度 α`)
      }
    }
  },
)

function handAxialForce(hand: HandValues, dt: number): number {
  return hand.EA * hand.alphaAxial * dt
}

function handGradientMoment(hand: HandValues, dt: number, height: number): number {
  return (hand.EIu * hand.alphaFlexural * dt) / height
}

/* ─────────────────────────── 文档校验边界 ─────────────────────────── */

test('边界（文档校验）：参考材料悬空 → error；省略 → warning；part 材料 kind 错配 → error', () => {
  const base = buildWorkspace('src-frame').document
  const section = base.frameSections[0]!
  const composite = section.composite
  assert.ok(composite?.referenceMaterialId)

  // 悬空参考材料：换算基准不存在。
  const dangling: ProjectDocumentV8 = {
    ...base,
    frameSections: [
      {
        ...section,
        composite: { ...composite, referenceMaterialId: 'mat-999' },
      },
    ],
  }
  assert.ok(errorsOf(dangling).includes('section-reference-material-missing'))

  // 省略 referenceMaterialId：类型契约允许回退 parts[0]，但必须给 warning。
  const defaulted: ProjectDocumentV8 = {
    ...base,
    frameSections: [{ ...section, composite: { type: 'SRC' } }],
  }
  const report = validateProjectDocumentV8(defaulted)
  assert.deepEqual(
    report.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code),
    [],
  )
  const defaultedIssue = report.issues.find((issue) => issue.code === 'section-reference-material-defaulted')
  assert.ok(defaultedIssue)
  assert.equal(defaultedIssue.severity, 'warning')

  // part 材料 kind 错配：role=concrete 指向钢材料（会取错 E 与强度）。
  const concretePart = section.parts[0]!
  const steelId = base.materials.find((m) => m.name === 'Q355')!.id
  const wrongKind: ProjectDocumentV8 = {
    ...base,
    frameSections: [
      {
        ...section,
        parts: [{ ...concretePart, materialId: steelId }, ...section.parts.slice(1)],
      },
    ],
  }
  assert.ok(errorsOf(wrongKind).includes('part-role-material-mismatch'))
})

/** 取静力结果；没有静力结果说明夹具/求解路径不对，直接失败。 */
function firstStatic(outcome: CaseOutcome | undefined): CaseResult {
  assert.ok(outcome, '缺少工况结果')
  assert.equal(outcome.kind, 'static', `工况结果不是静力：${outcome.kind}`)
  return (outcome as Extract<CaseOutcome, { kind: 'static' }>).result
}
