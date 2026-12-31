/**
 * v8 P2-B：组合截面（SRC / CFST）的**换算截面 vs 质量**与温度等效 α。
 *
 * 这组用例钉的是三条容易被"看起来正常"掩盖的链路：
 *
 *  1. 刚度用换算量（A_eq/I_eq，已乘 n_i），质量用几何量（Σρ_iA_i）；
 *     求解器只认 (density, A) 一对数，所以 IR 的 `density` 必须是
 *     `ρ_eq = Σρ_iA_i / A_eq`（而不是参考材料密度）。旧实现按
 *     `ρ_ref·A_eq` 装配质量，偏差随参考材料与 n_i 变化：本夹具（参考混凝土）
 *     CFST 偏大 25.8%、SRC 偏大 13.1%；若参考材料换成钢，方向与幅度都会变。
 *  2. 温度：组合截面的等效 α 按 `ΣE_iA_iα_i`（均匀）/`ΣE_iI_iα_i`（梯度）
 *     加权，不能直接拿参考材料 α；两个等效 α 不同且同时有均匀 + 梯度时，
 *     派生写**双 α**（`alpha` = 轴向、`alphaBending` = 弯曲），由适配层用
 *     "单 α + 缩放温差"表达。
 *  3. 边界：taper / 非线性 / 塑性都不能静默套用换算刚度。
 *
 * 手算公式与数值全部写在这里（不 import 派生实现），容差 1e-9 相对。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import type { FrameSection, ProjectDocumentV8, StructMaterial } from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel, deriveAnalysisModelV8 } from './derive.ts'
import { materialOf } from './test-support.ts'
import type { StructModel } from './model.ts'

const PI = Math.PI

/* ─────────────────────────── 材料（v8 文档：kPa / kN/m³） ─────────────────────────── */

const CONCRETE: StructMaterial = materialOf({
  id: 'mat-c',
  name: 'C40',
  kind: 'concrete',
  E: 32.5e9,
  nu: 0.2,
  density: 2500,
  alphaT: 1e-5,
})
const STEEL: StructMaterial = materialOf({
  id: 'mat-s',
  name: 'Q355',
  kind: 'steel',
  E: 206e9,
  nu: 0.3,
  density: 7850,
  alphaT: 1.2e-5,
})
const REBAR: StructMaterial = materialOf({
  id: 'mat-r',
  name: 'HRB400',
  kind: 'rebar',
  E: 200e9,
  nu: 0.3,
  density: 7850,
  alphaT: 1.2e-5,
})

/** Pa（派生 / IR）；文档存 kPa。 */
const E_C = CONCRETE.elastic.E * 1000
const E_S = STEEL.elastic.E * 1000
const E_R = REBAR.elastic.E * 1000
const RHO_C = 2500
const RHO_S = 7850
const ALPHA_C = 1e-5
const ALPHA_S = 1.2e-5
const NU_C = 0.2

/* ─────────────────────────── 截面 ─────────────────────────── */

const CFST_D = 0.4
const CFST_T = 0.01
const CFST_DI = CFST_D - 2 * CFST_T

function cfstSection(id = 'sec-cfst', referenceMaterialId: string | undefined = CONCRETE.id): FrameSection {
  return {
    id,
    name: 'CFST Φ400×10',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'CFST', ...(referenceMaterialId === undefined ? {} : { referenceMaterialId }) },
    parts: [
      {
        id: 'part-1',
        role: 'tube',
        materialId: STEEL.id,
        shape: 'circle-tube',
        outer: CFST_D,
        thickness: CFST_T,
      },
      { id: 'part-2', role: 'concrete', materialId: CONCRETE.id, shape: 'circle', diameter: CFST_DI },
    ],
  }
}

/** 8Φ25 位置（与 SRC 示例同排布：保护层至钢筋中心 35 mm）。 */
const SRC_REBAR_POSITIONS: readonly (readonly [number, number])[] = [
  [0.265, 0.265],
  [-0.265, 0.265],
  [-0.265, -0.265],
  [0.265, -0.265],
  [0, 0.265],
  [0, -0.265],
  [0.265, 0],
  [-0.265, 0],
]

function srcSection(id = 'sec-src'): FrameSection {
  return {
    id,
    name: 'SRC 600×600 + H400×300 + 8Φ25',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'SRC', referenceMaterialId: CONCRETE.id },
    parts: [
      { id: 'part-1', role: 'concrete', materialId: CONCRETE.id, shape: 'rect', width: 0.6, height: 0.6 },
      {
        id: 'part-2',
        role: 'steel',
        materialId: STEEL.id,
        shape: 'I',
        height: 0.4,
        flangeWidth: 0.3,
        webThickness: 0.01,
        flangeThickness: 0.016,
        bottomFlangeWidth: 0.3,
        bottomFlangeThickness: 0.016,
      },
      {
        id: 'part-3',
        role: 'rebar',
        materialId: REBAR.id,
        shape: 'rebar-layer',
        barDiameter: 0.025,
        barCount: SRC_REBAR_POSITIONS.length,
        positions: SRC_REBAR_POSITIONS,
      },
    ],
  }
}

/* ─────────────────────────── 手算（独立公式，不调派生实现） ─────────────────────────── */

interface HandValues {
  readonly Aeq: number
  readonly Iw: number
  readonly Iv: number
  readonly J: number
  readonly massPerLength: number
  readonly rhoEq: number
  readonly EA: number
  readonly EIw: number
  readonly EIv: number
  readonly GJ: number
  readonly alphaAxial: number
  readonly alphaFlexural: number
}

/** CFST 手算：参考材料 = 混凝土。 */
function handCfst(): HandValues {
  const As = (PI / 4) * (CFST_D ** 2 - CFST_DI ** 2)
  const Ac = (PI / 4) * CFST_DI ** 2
  const Is = (PI / 64) * (CFST_D ** 4 - CFST_DI ** 4)
  const Ic = (PI / 64) * CFST_DI ** 4
  const Js = (PI / 32) * (CFST_D ** 4 - CFST_DI ** 4)
  const Jc = (PI / 32) * CFST_DI ** 4
  const n = E_S / E_C
  const Aeq = Ac + n * As
  const Iw = Ic + n * Is
  const J = Jc + n * Js
  const mass = RHO_C * Ac + RHO_S * As
  return {
    Aeq,
    Iw,
    Iv: Iw,
    J,
    massPerLength: mass,
    rhoEq: mass / Aeq,
    EA: E_C * Aeq,
    EIw: E_C * Iw,
    EIv: E_C * Iw,
    GJ: (E_C / (2 * (1 + NU_C))) * J,
    alphaAxial: (E_C * Ac * ALPHA_C + E_S * As * ALPHA_S) / (E_C * Ac + E_S * As),
    alphaFlexural: (E_C * Ic * ALPHA_C + E_S * Is * ALPHA_S) / (E_C * Ic + E_S * Is),
  }
}

/** SRC 手算：600×600 + H400×300×10×16 + 8Φ25，参考材料 = 混凝土。 */
function handSrc(): HandValues {
  const Ac = 0.6 * 0.6
  const Icw = (0.6 * 0.6 ** 3) / 12
  const Icv = (0.6 * 0.6 ** 3) / 12
  const Jc = ((0.6 * 0.6 ** 3) / 3) * (1 - 0.63 * (0.6 / 0.6))
  const h = 0.4
  const b = 0.3
  const tw = 0.01
  const tf = 0.016
  const hw = h - 2 * tf
  const As = 2 * b * tf + hw * tw
  const Isw = 2 * ((b * tf ** 3) / 12 + b * tf * ((h - tf) / 2) ** 2) + (tw * hw ** 3) / 12
  const Isv = (2 * tf * b ** 3 + hw * tw ** 3) / 12
  const Js = (2 * b * tf ** 3 + hw * tw ** 3) / 3
  const db = 0.025
  const Ab = (PI * db ** 2) / 4
  const ownI = (PI * db ** 4) / 64
  const ownJ = (PI * db ** 4) / 32
  let Irw = 0
  let Irv = 0
  let Jr = 0
  for (const [w, v] of SRC_REBAR_POSITIONS) {
    Irw += ownI + Ab * v * v
    Irv += ownI + Ab * w * w
    Jr += ownJ + Ab * (w * w + v * v)
  }
  const Ar = Ab * SRC_REBAR_POSITIONS.length
  const nS = E_S / E_C
  const nR = E_R / E_C
  const Aeq = Ac + nS * As + nR * Ar
  const Iw = Icw + nS * Isw + nR * Irw
  const Iv = Icv + nS * Isv + nR * Irv
  const J = Jc + nS * Js + nR * Jr
  const mass = RHO_C * Ac + RHO_S * As + RHO_S * Ar
  return {
    Aeq,
    Iw,
    Iv,
    J,
    massPerLength: mass,
    rhoEq: mass / Aeq,
    EA: E_C * Aeq,
    EIw: E_C * Iw,
    EIv: E_C * Iv,
    GJ: (E_C / (2 * (1 + NU_C))) * J,
    alphaAxial:
      (E_C * Ac * ALPHA_C + E_S * As * ALPHA_S + E_R * Ar * ALPHA_S) /
      (E_C * Ac + E_S * As + E_R * Ar),
    alphaFlexural:
      (E_C * Icw * ALPHA_C + E_S * Isw * ALPHA_S + E_R * Irw * ALPHA_S) /
      (E_C * Icw + E_S * Isw + E_R * Irw),
  }
}

/* ─────────────────────────── 断言 / 取数 ─────────────────────────── */

function rel(actual: number, expected: number, tolerance: number, what: string): void {
  const error = Math.abs(actual - expected) / Math.abs(expected)
  assert.ok(error <= tolerance, `${what}: 实际 ${actual}，期望 ${expected}，相对误差 ${error}`)
}

function numberProp(props: Readonly<Record<string, unknown>>, key: string): number {
  const value = props[key]
  assert.equal(typeof value, 'number', `props.${key} 必须是数值，实际 ${String(value)}`)
  return value as number
}

interface CantileverOptions {
  readonly section: FrameSection
  readonly materials: readonly StructMaterial[]
  readonly temperature?:
    | { readonly dtUniform: number; readonly dtGradient?: number; readonly alpha?: number }
    | undefined
}

/** 3.6 m 竖直悬臂（沿 +Z），可带一条温度工况。 */
function cantileverModel(options: CantileverOptions): StructModel {
  const L = 3.6
  const temperature = options.temperature
  return {
    name: '组合截面悬臂',
    materials: options.materials,
    frameSections: [options.section],
    surfaceSections: [],
    members: [
      { id: 1, kind: 'frame', name: 'M1', sectionId: options.section.id, points: [[0, 0, 0], [0, 0, L]] },
    ],
    patterns:
      temperature === undefined
        ? []
        : [
            {
              id: 10,
              name: '温度',
              kind: 'temperature',
              loads: [
                {
                  kind: 'temperature',
                  member: 1,
                  dtUniform: temperature.dtUniform,
                  ...(temperature.dtGradient === undefined ? {} : { dtGradient: temperature.dtGradient }),
                  ...(temperature.alpha === undefined ? {} : { alpha: temperature.alpha }),
                },
              ],
            },
          ],
    loadCases:
      temperature === undefined
        ? []
        : [{ name: '温度', type: 'linear-static', loads: [{ pattern: '温度', factor: 1 }], spec: { type: 'linear-static' } }],
  }
}

/* ─────────────────────────── 派生量对拍 ─────────────────────────── */

test('组合截面（CFST）：A_eq/I/EA/EI/GJ/质量/等效密度与手算逐项一致（1e-9）', () => {
  const hand = handCfst()
  const props = deriveAnalysisModel(cantileverModel({ section: cfstSection(), materials: [CONCRETE, STEEL] }))
    .model.elements[0]!.props ?? {}
  rel(numberProp(props, 'A'), hand.Aeq, 1e-9, 'CFST A_eq')
  rel(numberProp(props, 'Iw'), hand.Iw, 1e-9, 'CFST Iw_eq')
  rel(numberProp(props, 'Iv'), hand.Iv, 1e-9, 'CFST Iv_eq')
  rel(numberProp(props, 'J'), hand.J, 1e-9, 'CFST J_eq')
  rel(numberProp(props, 'E') * numberProp(props, 'A'), hand.EA, 1e-9, 'CFST EA')
  rel(numberProp(props, 'E') * numberProp(props, 'Iw'), hand.EIw, 1e-9, 'CFST EIw')
  rel(numberProp(props, 'massPerLength'), hand.massPerLength, 1e-9, 'CFST 线质量 ΣρA')
  // 质量密度必须是等效密度：ρ_eq·A_eq = Σρ_iA_i，而不是参考材料密度。
  rel(numberProp(props, 'density'), hand.rhoEq, 1e-9, 'CFST 等效密度 ρ_eq')
  assert.notEqual(numberProp(props, 'density'), 2500, 'CFST 的 density 不能还是混凝土密度')
  rel(
    numberProp(props, 'density') * numberProp(props, 'A'),
    hand.massPerLength,
    1e-9,
    'CFST ρ_eq·A_eq = ΣρA',
  )
  // GJ：内核用参考材料 G 乘换算 J（ν 不同只是模型假定，见 section-props 的 J 说明）。
  const nu = numberProp(props, 'nu')
  rel((numberProp(props, 'E') / (2 * (1 + nu))) * numberProp(props, 'J'), hand.GJ, 1e-9, 'CFST GJ')
})

test('组合截面（SRC）：600×600 + H400×300 + 8Φ25 的手算对拍（1e-9）', () => {
  const hand = handSrc()
  const props = deriveAnalysisModel(
    cantileverModel({ section: srcSection(), materials: [CONCRETE, STEEL, REBAR] }),
  ).model.elements[0]!.props ?? {}
  rel(numberProp(props, 'A'), hand.Aeq, 1e-9, 'SRC A_eq')
  rel(numberProp(props, 'Iw'), hand.Iw, 1e-9, 'SRC Iw_eq（强轴）')
  rel(numberProp(props, 'Iv'), hand.Iv, 1e-9, 'SRC Iv_eq（弱轴）')
  rel(numberProp(props, 'J'), hand.J, 1e-9, 'SRC J_eq')
  rel(numberProp(props, 'E') * numberProp(props, 'A'), hand.EA, 1e-9, 'SRC EA')
  rel(numberProp(props, 'E') * numberProp(props, 'Iw'), hand.EIw, 1e-9, 'SRC EIw')
  rel(numberProp(props, 'E') * numberProp(props, 'Iv'), hand.EIv, 1e-9, 'SRC EIv')
  rel(numberProp(props, 'massPerLength'), hand.massPerLength, 1e-9, 'SRC 线质量 ΣρA')
  rel(numberProp(props, 'density'), hand.rhoEq, 1e-9, 'SRC 等效密度 ρ_eq')
  assert.equal(props['densityBasis'], 'composite-mass-equivalent', 'IR 必须标明 density 是等效值')
})

test('组合截面：改参考材料不改 E_ref·A_eq / E_ref·I_eq；密度也不该变（质量是几何量）', () => {
  const asConcrete = deriveAnalysisModel(
    cantileverModel({ section: cfstSection('sec-1', CONCRETE.id), materials: [CONCRETE, STEEL] }),
  ).model.elements[0]!.props ?? {}
  const asSteel = deriveAnalysisModel(
    cantileverModel({ section: cfstSection('sec-1', STEEL.id), materials: [CONCRETE, STEEL] }),
  ).model.elements[0]!.props ?? {}
  rel(
    numberProp(asConcrete, 'E') * numberProp(asConcrete, 'A'),
    numberProp(asSteel, 'E') * numberProp(asSteel, 'A'),
    1e-12,
    'E_ref·A_eq',
  )
  rel(
    numberProp(asConcrete, 'E') * numberProp(asConcrete, 'Iw'),
    numberProp(asSteel, 'E') * numberProp(asSteel, 'Iw'),
    1e-12,
    'E_ref·I_eq',
  )
  rel(
    numberProp(asConcrete, 'massPerLength'),
    numberProp(asSteel, 'massPerLength'),
    1e-12,
    '质量与参考材料无关',
  )
  rel(
    numberProp(asConcrete, 'density') * numberProp(asConcrete, 'A'),
    numberProp(asSteel, 'density') * numberProp(asSteel, 'A'),
    1e-12,
    'ρ_eq·A_eq 与参考材料无关',
  )
})

test('均匀截面：不写 massPerLength / densityBasis，density 仍是材料密度（IR 逐位不变）', () => {
  const uniform: FrameSection = {
    id: 'sec-u',
    name: '400×400',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'concrete', materialId: CONCRETE.id, shape: 'rect', width: 0.4, height: 0.4 }],
  }
  const props = deriveAnalysisModel(cantileverModel({ section: uniform, materials: [CONCRETE] })).model
    .elements[0]!.props ?? {}
  assert.equal(props['massPerLength'], undefined, '均匀截面不写 massPerLength')
  assert.equal(props['densityBasis'], undefined, '均匀截面不写 densityBasis')
  rel(numberProp(props, 'density'), 2500, 1e-12, '均匀截面 density 仍为材料密度')
})

/* ─────────────────────────── 温度：等效 α ─────────────────────────── */

test('温度（组合截面）：均匀升温的等效 α = ΣE_iA_iα_i / ΣE_iA_i', () => {
  const hand = handCfst()
  const derived = deriveAnalysisModel(
    cantileverModel({ section: cfstSection(), materials: [CONCRETE, STEEL], temperature: { dtUniform: 30 } }),
  )
  const load = derived.model.cases?.[0]?.temperatureLoads?.[0]
  assert.ok(load, '组合截面温度必须写进 IR')
  rel(load.alpha, hand.alphaAxial, 1e-12, '均匀升温的等效 α')
  assert.equal(load.dtUniform, 30)
  assert.equal(load.dtGradient, undefined)
})

test('温度（组合截面）：梯度的等效 α = ΣE_iI_iα_i / ΣE_iI_i，并与轴力 α 不同', () => {
  const hand = handCfst()
  const derived = deriveAnalysisModel(
    cantileverModel({
      section: cfstSection(),
      materials: [CONCRETE, STEEL],
      temperature: { dtUniform: 0, dtGradient: 30 },
    }),
  )
  const load = derived.model.cases?.[0]?.temperatureLoads?.[0]
  assert.ok(load)
  rel(load.alpha, hand.alphaFlexural, 1e-12, '梯度升温的等效 α')
  rel(load.sectionDepth ?? Number.NaN, 0.4, 1e-12, 'CFST 截面高度（梯度用）')
  assert.notEqual(hand.alphaAxial, hand.alphaFlexural, '本例两种权重必须给出不同 α（否则测不到分支）')
})

test('温度（组合截面）：均匀 + 梯度同时存在 → 写双 α（轴向 / 弯曲），不再失败', () => {
  const hand = handCfst()
  const derived = deriveAnalysisModel(
    cantileverModel({
      section: cfstSection(),
      materials: [CONCRETE, STEEL],
      temperature: { dtUniform: 30, dtGradient: 30 },
    }),
  )
  const load = derived.model.cases?.[0]?.temperatureLoads?.[0]
  assert.ok(load, '组合截面温度必须写进 IR')
  rel(load.alpha, hand.alphaAxial, 1e-12, 'alpha = 轴向等效 α（兼容字段）')
  rel(load.alphaAxial ?? Number.NaN, hand.alphaAxial, 1e-12, 'alphaAxial = 轴向等效 α')
  rel(load.alphaBending ?? Number.NaN, hand.alphaFlexural, 1e-12, 'alphaBending = 弯曲等效 α')
  assert.equal(load.dtUniform, 30)
  assert.equal(load.dtGradient, 30)
  rel(load.sectionDepth ?? Number.NaN, 0.4, 1e-12, 'CFST 截面高度（梯度用）')
  assert.notEqual(hand.alphaAxial, hand.alphaFlexural, '本例两种权重必须给出不同 α（否则测不到双 α）')
})

test('温度（组合截面）：手算轴力 ΣEA_iα_iΔt 与弯矩 ΣEI_iα_iΔT/h 由双 α 表达', () => {
  const hand = handCfst()
  const dtUniform = 30
  const dtGradient = 30
  const h = 0.4
  const derived = deriveAnalysisModel(
    cantileverModel({
      section: cfstSection(),
      materials: [CONCRETE, STEEL],
      temperature: { dtUniform, dtGradient },
    }),
  )
  const load = derived.model.cases?.[0]?.temperatureLoads?.[0]
  assert.ok(load)
  // 内核按 E_ref·A_eq·α_ax·Δt 算轴力、按 E_ref·I_eq·α_bend·ΔT/h 算弯矩；
  // 代入双 α 必须等于按分区积分的 ΣEA_iα_iΔt / ΣEI_iα_iΔT/h。
  const axialByKernel = hand.EA * (load.alphaAxial ?? Number.NaN) * dtUniform
  const momentByKernel = (hand.EIw * (load.alphaBending ?? Number.NaN) * dtGradient) / h
  const axialByParts = E_C * hand.Aeq * hand.alphaAxial * dtUniform
  const momentByParts = E_C * hand.Iw * hand.alphaFlexural * (dtGradient / h)
  rel(axialByKernel, axialByParts, 1e-12, '均匀升温轴力')
  rel(momentByKernel, momentByParts, 1e-12, '梯度升温弯矩')
})

test('温度（组合截面）：双 α 都算不出（分区缺 alphaT）→ temperature-composite-alpha-missing', () => {
  const concreteNoAlpha = materialOf({
    id: CONCRETE.id,
    name: 'C40',
    kind: 'concrete',
    E: 32.5e9,
    nu: 0.2,
    density: 2500,
  })
  assert.throws(
    () =>
      deriveAnalysisModel(
        cantileverModel({
          section: cfstSection(),
          materials: [concreteNoAlpha, STEEL],
          temperature: { dtUniform: 30, dtGradient: 30 },
        }),
      ),
    /temperature-composite-alpha-missing/,
  )
})

test('温度（均匀截面）：只写单个 alpha（不写双 α 字段），旧 IR 逐位不变', () => {
  const uniform: FrameSection = {
    id: 'sec-u-temp',
    name: '400×400',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'concrete', materialId: CONCRETE.id, shape: 'rect', width: 0.4, height: 0.4 }],
  }
  const derived = deriveAnalysisModel(
    cantileverModel({ section: uniform, materials: [CONCRETE], temperature: { dtUniform: 20 } }),
  )
  const load = derived.model.cases?.[0]?.temperatureLoads?.[0]
  assert.ok(load)
  assert.equal(load.alpha, ALPHA_C)
  assert.equal(load.alphaAxial, undefined, '均匀截面不写 alphaAxial')
  assert.equal(load.alphaBending, undefined, '均匀截面不写 alphaBending')
})

test('温度（组合截面）：分区材料没有 alphaT 且荷载未给 alpha → 显式失败（不拿参考材料顶替）', () => {
  const concreteNoAlpha = materialOf({
    id: CONCRETE.id,
    name: 'C40',
    kind: 'concrete',
    E: 32.5e9,
    nu: 0.2,
    density: 2500,
  })
  assert.throws(
    () =>
      deriveAnalysisModel(
        cantileverModel({
          section: cfstSection(),
          materials: [concreteNoAlpha, STEEL],
          temperature: { dtUniform: 30 },
        }),
      ),
    /temperature-composite-alpha-missing/,
  )
})

test('温度（组合截面）：荷载显式 alpha 视为整个截面的等效 α（不再按分区重算）', () => {
  const derived = deriveAnalysisModel(
    cantileverModel({
      section: cfstSection(),
      materials: [CONCRETE, STEEL],
      temperature: { dtUniform: 30, alpha: 1.05e-5 },
    }),
  )
  assert.equal(derived.model.cases?.[0]?.temperatureLoads?.[0]?.alpha, 1.05e-5)
})

/* ─────────────────────────── 边界显式化 ─────────────────────────── */

test('边界：组合截面 taper 显式拒绝（taper-composite-unsupported）', () => {
  const a = cfstSection('sec-a')
  const b = { ...cfstSection('sec-b'), name: 'CFST Φ400×8' }
  const model: StructModel = {
    name: '组合变截面',
    materials: [CONCRETE, STEEL],
    frameSections: [a, b],
    surfaceSections: [],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: a.id,
        points: [[0, 0, 0], [0, 0, 4]],
        taper: { kind: 'linear', stations: [{ at: 0, sectionId: a.id }, { at: 1, sectionId: b.id }] },
      },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /taper-composite-unsupported/)
})

test('边界：组合截面 + 非线性 / 弧长 / pushover 显式拒绝', () => {
  const section = srcSection()
  for (const type of ['nonlinear-static', 'arc-length', 'pushover'] as const) {
    const doc: ProjectDocumentV8 = {
      formatVersion: 10,
      guid: newGuid(),
      name: '组合截面非线性',
      units: 'SI',
      conventions: 'bio/v2',
      specializations: [],
      codes: [],
      groups: [],
      nextId: 10,
      nextJointId: 3,
      joints: [
        { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
        { id: 2, coords: [0, 0, 3] },
      ],
      members: [{ id: 1, kind: 'frame', name: 'M1', sectionId: section.id, joints: [1, 2] }],
      frameSections: [section],
      surfaceSections: [],
      solidSections: [],
      cableSections: [],
      materials: [CONCRETE, STEEL, REBAR],
      patterns: [],
      loadCases: [
        {
          name: '非线性',
          type: 'nonlinear-static',
          loads: [],
          spec:
            type === 'nonlinear-static'
              ? ({ type: 'nonlinear-static', numSteps: 10, tolerance: 1e-6, maxIterations: 20, loadApplication: 'full' } as never)
              : ({ type: 'nonlinear-static', numSteps: 10, tolerance: 1e-6, maxIterations: 20, loadApplication: 'full', solution: type === 'arc-length' ? 'arc-length' : 'displacement-control' } as never),
        },
      ],
      loadCombinations: [],
      analysisConfig: { discretization: {}, assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false } },
    }
    assert.throws(
      () => deriveAnalysisModelV8(doc, undefined, { skipValidation: true }),
      /composite-section-nonlinear-unsupported/,
      `${type} 必须显式拒绝组合截面`,
    )
  }
})

test('边界：组合截面引用不存在的参考材料 / part 材料 → 派生显式失败并点名', () => {
  const danglingReference = cfstSection('sec-1', 'mat-does-not-exist')
  assert.throws(
    () => deriveAnalysisModel(cantileverModel({ section: danglingReference, materials: [CONCRETE, STEEL] })),
    /不存在的材料/,
  )
  const danglingPart = cfstSection()
  const badPartSection: FrameSection = {
    ...danglingPart,
    parts: [{ ...danglingPart.parts[0]!, materialId: 'mat-missing' }, danglingPart.parts[1]!],
  }
  assert.throws(
    () => deriveAnalysisModel(cantileverModel({ section: badPartSection, materials: [CONCRETE, STEEL] })),
    /引用了不存在的材料/,
  )
})

test('温度（组合截面）：分区有偏移时梯度 α 必含平行轴项 E_i(I_i+A_i·d_i²)', () => {
  const section: FrameSection = {
    id: 'sec-asym',
    name: '非对称组合（偏移）',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'SRC', referenceMaterialId: CONCRETE.id },
    parts: [
      {
        id: 'part-1',
        role: 'concrete',
        materialId: CONCRETE.id,
        shape: 'rect',
        width: 0.4,
        height: 0.4,
        offset: [0, 0.1],
      },
      {
        id: 'part-2',
        role: 'steel',
        materialId: STEEL.id,
        shape: 'rect',
        width: 0.2,
        height: 0.2,
        offset: [0, -0.1],
      },
    ],
  }
  const derived = deriveAnalysisModel(
    cantileverModel({
      section,
      materials: [CONCRETE, STEEL],
      temperature: { dtUniform: 0, dtGradient: 30 },
    }),
  )
  const load = derived.model.cases?.[0]?.temperatureLoads?.[0]
  assert.ok(load)
  const Ac = 0.4 * 0.4
  const As = 0.2 * 0.2
  const Icu = (0.4 * 0.4 ** 3) / 12
  const Isu = (0.2 * 0.2 ** 3) / 12
  const nS = E_S / E_C
  const zc = 0.1
  const zs = -0.1
  const zbar = (Ac * zc + nS * As * zs) / (Ac + nS * As)
  const wc = Icu + Ac * (zc - zbar) ** 2
  const ws = Isu + As * (zs - zbar) ** 2
  const expected = (E_C * wc * ALPHA_C + E_S * ws * ALPHA_S) / (E_C * wc + E_S * ws)
  rel(load.alpha, expected, 1e-12, '偏移组合截面的梯度等效 α（含平行轴项）')
})
