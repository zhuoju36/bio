/**
 * 一个站/组合的**判据编排**：正截面（梁抗弯 / 柱对称偏压）、斜截面受剪、
 * 以及与规范构造限值的比较。
 *
 * ## D/C 的口径（必须先读）
 *
 * 混凝土构件没有"模型里的实配钢筋"，所以本插件把首选项里的
 * `defaultLongitudinalRatio` / `defaultStirrupRatio` 当作**假定实配**：
 *
 * ```text
 * D/C = 需求 / 能力
 * ```
 *
 *  - 正截面：需求 = 计算所需 As；能力 = 假定实配 As（≥ 最小配筋率）；
 *  - 柱双向偏压（6.2.21）：需求 = NDesign；能力 = 双向偏压承载力 Nu；
 *    这是**承载力复核**口径，不反算所需 As（`asRequired=null`）；
 *  - 斜截面：需求 = 计算所需 Asv/s；能力 = 假定实配 Asv/s；
 *  - 构造：需求 = 规范限值（如 ρmin、Vmax、轴压比限值）；能力 = 实际/假定值。
 *
 * 因此 `D/C > 1` 在不同判据上含义不同：
 *  - 正截面/斜截面：默认配筋率不够（或截面不足）；
 *  - 最大配筋率：超筋/截面不足；
 *  - 最小配筋率：默认配筋率低于构造要求；
 *  - 受剪截面：截面尺寸不足（多配箍筋也过不了）。
 *
 * 这**不是**"实际钢筋已经画在模型里"的利用率；结果表同时给出计算所需 As。
 * 报告与 AI 手册都按这个口径解释，避免把 D/C 误读成"实际配筋应力比"。
 *
 * ## 抗震调整
 *
 * 仅在组合被识别为含地震作用且首选项打开时，对**承载力**需求乘 γRE
 * （GB/T 50011-2010 表 5.4.2）：梁受弯 0.75、柱偏压 0.75/0.80、受剪 0.85。
 * 轴压比、受压区高度比等构造判据用未调整内力。
 *
 * ## 首版显式跳过（不静默近似）
 *
 *  - 梁双向受弯/双向受剪（任一弱轴分量超过强轴 5%）：整站 skipped；
 *  - 梁轴力为显著拉力（>0.1fcA）：skipped；
 *  - 柱轴力为拉/零：skipped（偏心受拉 6.2.23 不做）；
 *  - 节点、抗扭、疲劳、裂缝、挠度、预应力、型钢混凝土：systemChecks skipped。
 *
 * ## 已实现（issue #1 第 2 项）
 *
 *  - 柱构件级 P-δ（6.2.3/6.2.4 的 Cm-ηns）：`design.ts` 在每个组合/包络分支
 *    放大 Mx/My，放大系数与一阶内力写进 `forces.secondOrder`，本文件在
 *    6.2.17/6.2.21 的 inputs 中保留；轴压力与轴压比仍用未放大的 N。
 *  - 柱双向偏压（6.2.21 Nikitin 近似）：按假定实配 As 复核承载力；
 *    弱轴弯矩不再导致柱整站 skipped。
 *  - 柱双向受剪（6.3.12/6.3.1）：强轴 Vz/Mx 用 (b,h0)、弱轴 Vy/My 用 (h,b−as)
 *    分别验算；同配箍筋取两方向较大 Asv/s，受剪截面限制取两方向更严者。
 *    弱轴剪力不再导致柱整站 skipped。
 */

import {
  MIN_COVER_MM,
  alpha1Of,
  beta1Of,
  betaCOf,
  epsilonCuOf,
  xiBOf,
} from './materials.ts'
import type { ConcreteStrength, RebarStrength } from './materials.ts'
import {
  axialCompressionLimit,
  beamMaxAreaByXiB,
  beamMaxLongitudinalRatio,
  beamMinLongitudinalRatio,
  beamMinStirrupRatio,
  beamStirrupLimits,
  beamXiLimit,
  columnMaxLongitudinalRatio,
  columnMinLongitudinalRatio,
  columnMinVolumeRatio,
  columnStirrupLimits,
  gammaREFor,
  isSeismic,
  seismicOrdinal,
} from './codes.ts'
import {
  designRectBeamFlexure,
  designRectColumnSym,
  verifyRectColumnBiaxial,
} from './flexure.ts'
import { recommendStirrups } from './recommend.ts'
import { designShear } from './shear.ts'
import type { SecondOrderApplication } from './secondOrder.ts'
import type { CheckStatus, ConcreteCheckResult, SeismicGrade, StructuralSystem } from './types.ts'

/** 站级内力（设计口径，拉为正）。 */
export interface StationForces {
  readonly station: number
  readonly ratio: number
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vy: number
  readonly Vz: number
  /**
   * 柱构件级 Cm-ηns 放大（由 `design.ts` 在写入站内力前计算并附加）。
   * 此时 `Mx/My` 已是放大后的设计弯矩；一阶项与系数见本对象。梁/无二阶路径缺省。
   */
  readonly secondOrder?: SecondOrderApplication
}

/** 一个构件的固定参数（与组合无关）。 */
export interface CheckMember {
  readonly memberId: number
  readonly name: string
  readonly role: 'beam' | 'column'
  readonly sectionLabel: string
  readonly b: number
  readonly h: number
  readonly h0: number
  readonly asMm: number
  readonly coverMm: number
  readonly concrete: ConcreteStrength
  readonly rebar: RebarStrength
  readonly stirrup: RebarStrength
  readonly seismicGrade: SeismicGrade
  readonly structuralSystem: StructuralSystem
  readonly highRise: boolean
  readonly dcLimit: number
  readonly defaultLongitudinalRatio: number
  readonly defaultStirrupRatio: number
}

/** 一次判据编排的输入。 */
export interface CheckContext {
  readonly member: CheckMember
  readonly forces: StationForces
  readonly combination: string
  readonly seismic: boolean
  readonly considerSeismic: boolean
}

/** 判据编排的输出。 */
export interface StationOutcome {
  readonly checks: readonly ConcreteCheckResult[]
  /** 计算所需纵筋（m²；梁为受拉侧，柱为对称单侧）。 */
  readonly asRequired: number | null
  /** 计算所需全部纵筋（m²）。 */
  readonly asRequiredTotal: number | null
  /** 计算所需 Asv/s（m²/m）。 */
  readonly asvRequired: number | null
  /** 设计配筋率（%）。 */
  readonly rho: number | null
  readonly gammaRE: number
}

function dcOf(demand: number | undefined, capacity: number | undefined): number | null {
  if (demand === undefined || capacity === undefined) return null
  if (!Number.isFinite(demand) || !Number.isFinite(capacity) || capacity <= 0) return null
  return demand / capacity
}

function check(input: {
  readonly id: string
  readonly label: string
  readonly provision: string
  readonly mandatory?: readonly string[]
  readonly status: CheckStatus
  readonly demand?: number
  readonly capacity?: number
  readonly unit?: string
  readonly inputs: Readonly<Record<string, unknown>>
  readonly reason?: string
}): ConcreteCheckResult {
  const dc = input.status === 'skipped' ? null : dcOf(input.demand, input.capacity)
  return {
    id: input.id,
    label: input.label,
    provision: input.provision,
    mandatory: input.mandatory ?? [],
    status: input.status,
    dc,
    ...(input.demand === undefined ? {} : { demand: input.demand }),
    ...(input.capacity === undefined ? {} : { capacity: input.capacity }),
    ...(input.unit === undefined ? {} : { unit: input.unit }),
    inputs: input.inputs,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  }
}

function skipped(
  id: string,
  label: string,
  provision: string,
  reason: string,
  inputs: Readonly<Record<string, unknown>> = {},
): ConcreteCheckResult {
  return check({ id, label, provision, status: 'skipped', inputs, reason })
}

/** 梁弱轴剪力是否超过强轴 5%（柱已按 6.3.12/6.3.1 做双向受剪）。 */
function beamWeakAxisShearReason(forces: StationForces): string | undefined {
  const strongV = Math.abs(forces.Vz)
  const weakV = Math.abs(forces.Vy)
  if (weakV > Math.max(0.05 * strongV, 1e-6)) {
    return (
      `弱轴剪力 |Vy|=${weakV.toExponential(3)} N 超过强轴 |Vz| 的 5%` +
      `（|Vz|=${strongV.toExponential(3)} N）；` +
      '首版梁只做单向受剪，梁双向受剪显式拒绝。'
    )
  }
  return undefined
}

/** 梁是否双向受弯/受剪（首版不做梁双向）。 */
function beamBiaxialReason(forces: StationForces): string | undefined {
  const strongM = Math.abs(forces.Mx)
  const weakM = Math.abs(forces.My)
  if (weakM > Math.max(0.05 * strongM, 1e-6)) {
    return (
      `弱轴弯矩 |My|=${weakM.toExponential(3)} N·m 超过强轴 |Mx| 的 5%` +
      `（|Mx|=${strongM.toExponential(3)} N·m）；` +
      '首版梁只做单向受弯/受剪，梁双向受弯/双向受剪显式拒绝。'
    )
  }
  return beamWeakAxisShearReason(forces)
}

/** 柱是否需按双向偏压复核：弱轴弯矩是否超过强轴 5%。 */
function isColumnBiaxial(forces: StationForces): boolean {
  const strongM = Math.abs(forces.Mx)
  const weakM = Math.abs(forces.My)
  return weakM > Math.max(0.05 * strongM, 1e-6)
}

/** 由二阶放大记录还原一阶弯矩（无记录时即当前弯矩）。 */
function firstOrderMoment(amplified: number, factor: number | undefined): number {
  if (factor === undefined || !Number.isFinite(factor) || factor === 0) return amplified
  return amplified / factor
}

/** 一个方向（强轴/弱轴）的柱受剪输入快照，写入判据 inputs 便于复核。 */
function columnShearAxisSnapshot(input: {
  readonly V: number
  readonly VDesign: number
  readonly M: number
  readonly MDesign: number
  readonly width: number
  readonly h0: number
  readonly shear: ReturnType<typeof designShear>
}): Record<string, unknown> {
  const { V, VDesign, M, MDesign, width, h0, shear } = input
  if (!shear.ok) {
    return { V, VDesign, M, MDesign, width, h0, ok: false, reason: shear.reason }
  }
  return {
    V,
    VDesign,
    M,
    MDesign,
    width,
    h0,
    ok: true,
    Vc: shear.vc,
    Vs: shear.vs,
    lambda: shear.lambda,
    asvRequired: shear.asvPerS,
    vMax: shear.vMax,
    coefficient: shear.coefficient,
    hwRatio: shear.hwRatio,
    sectionInsufficient: shear.sectionInsufficient,
  }
}

/** 混凝土受压区高度比（用于抗震延性判据）。 */
function beamXiOf(input: {
  readonly asDesign: number
  readonly b: number
  readonly h0: number
  readonly fc: number
  readonly fy: number
  readonly alpha1: number
}): number {
  const x = (input.fy * input.asDesign) / (input.alpha1 * input.fc * input.b)
  return x / input.h0
}

/** 梁的判据。 */
function beamChecks(context: CheckContext): StationOutcome {
  const { member, forces, combination } = context
  const { b, h, h0, coverMm, concrete, rebar, stirrup, seismicGrade } = member
  const fc = concrete.fc
  const ft = concrete.ft
  const fy = rebar.fy
  const fyv = stirrup.fy
  const alpha1 = alpha1Of(concrete.fcuK)
  const beta1 = beta1Of(concrete.fcuK)
  const betaC = betaCOf(concrete.fcuK)
  const epsilonCu = epsilonCuOf(concrete.fcuK)
  const xiB = xiBOf(fy, rebar.Es, epsilonCu, beta1)
  const area = b * h
  const tensionN = forces.N
  if (tensionN > 0.1 * fc * area) {
    return {
      checks: [
        skipped(
          'concrete.beam-axial-tension',
          '梁轴力显著',
          'GB 50010-2010 6.2.10（纯弯）/ 6.2.23（偏心受拉）',
          `梁轴力 N=+${(tensionN / 1000).toFixed(1)} kN 超过 0.1fcA=+${((0.1 * fc * area) / 1000).toFixed(1)} kN；` +
            '纯弯公式不适用，首版不做偏心受拉，已显式跳过该站。',
          { N: tensionN, '0.1fcA': 0.1 * fc * area },
        ),
      ],
      asRequired: null,
      asRequiredTotal: null,
      asvRequired: null,
      rho: null,
      gammaRE: 1,
    }
  }
  const biaxial = beamBiaxialReason(forces)
  if (biaxial !== undefined) {
    return {
      checks: [skipped('concrete.biaxial', '双向受力', 'GB 50010-2010 6.2.10 / 6.3.4', biaxial)],
      asRequired: null,
      asRequiredTotal: null,
      asvRequired: null,
      rho: null,
      gammaRE: 1,
    }
  }

  const M = Math.abs(forces.Mx)
  const V = Math.abs(forces.Vz)
  const axialRatio = 0 // 梁受弯的 γRE 与轴压比无关
  const gammaFlexure = context.seismic && context.considerSeismic ? gammaREFor({ role: 'beam', action: 'flexure', axialRatio }) : 1
  const gammaShear = context.seismic && context.considerSeismic ? gammaREFor({ role: 'beam', action: 'shear', axialRatio }) : 1
  const MDesign = gammaFlexure * M
  const VDesign = gammaShear * V
  const effectiveN = Math.max(0, -tensionN) // 压力为正；梁的压力被忽略（偏安全）
  const flexure = designRectBeamFlexure({ M: MDesign, b, h0, fc, fy, alpha1, xiB })
  const asMaxStrength = beamMaxAreaByXiB(alpha1, fc, b, xiB, h0, fy)
  const rhoMin = beamMinLongitudinalRatio(seismicGrade, ft, fy)
  const asMin = (rhoMin / 100) * b * h
  const rhoMaxCode = beamMaxLongitudinalRatio(seismicGrade)
  const asMaxCode = rhoMaxCode === undefined ? asMaxStrength : (rhoMaxCode / 100) * b * h0
  const asMax = Math.min(asMaxStrength, asMaxCode)
  const providedRatio = Math.max(rhoMin / 100, member.defaultLongitudinalRatio / 100)
  const asProvided = providedRatio * b * h0
  const asRequired = flexure.ok ? flexure.asRequired : asMaxStrength
  const asDesign = Math.max(asRequired, asMin)
  const minGoverns = flexure.ok && flexure.asRequired < asMin
  const rhoDesign = (asDesign / (b * h0)) * 100
  const checks: ConcreteCheckResult[] = []

  // ① 正截面抗弯
  if (flexure.ok) {
    checks.push(
      check({
        id: 'gb50010-2010.6.2.10',
        label: '矩形梁正截面受弯',
        provision: 'GB 50010-2010 6.2.10',
        mandatory: ['GB 55008-2021 4.4.2', 'GB 55008-2021 4.4.8'],
        status: asRequired <= asProvided * (1 + 1e-9) ? 'pass' : 'fail',
        demand: asRequired,
        capacity: asProvided,
        unit: 'mm²',
        inputs: {
          combination,
          M: M,
          gammaRE: gammaFlexure,
          MDesign,
          fc,
          fy,
          alpha1,
          beta1,
          xiB,
          alphaS: flexure.alphaS,
          alphaSMax: flexure.alphaSMax,
          xi: flexure.xi,
          gammaS: flexure.gammaS,
          asRequired,
          asProvided,
          asMin,
          asMax,
          rhoMin,
          rhoMax: rhoMaxCode ?? Number.NaN,
          minGoverns,
        },
        ...(asRequired > asProvided * (1 + 1e-9)
          ? {
              reason:
                `计算需要 As=${(asRequired * 1e6).toFixed(0)} mm² > 假定配筋 ` +
                `${(asProvided * 1e6).toFixed(0)} mm²（默认配筋率 ` +
                `${member.defaultLongitudinalRatio.toFixed(2)}%，且已不低于 ρmin=` +
                `${rhoMin.toFixed(2)}%）。建议提高首选项默认配筋率或按结果表所需 As 实配。`,
            }
          : {}),
      }),
    )
  } else {
    checks.push(
      check({
        id: 'gb50010-2010.6.2.10',
        label: '矩形梁正截面受弯',
        provision: 'GB 50010-2010 6.2.10',
        mandatory: ['GB 55008-2021 4.4.2', 'GB 55008-2021 4.4.8'],
        status: 'fail',
        demand: asMaxStrength,
        capacity: asProvided,
        unit: 'mm²',
        inputs: { combination, M, gammaRE: gammaFlexure, MDesign, fc, fy, xiB, asMaxStrength },
        reason: flexure.reason,
      }),
    )
  }

  // ② 最小配筋率
  checks.push(
    check({
      id: 'gb50010-2010.8.5.1-min',
      label: '纵筋最小配筋率',
      provision:
        isSeismic(seismicGrade)
          ? 'GB/T 50011-2010 6.3.7-1 / JGJ 3-2010 6.3.2-1（梁采用 JGJ 3 表 6.3.2-1）'
          : 'GB 50010-2010 8.5.1',
      mandatory: ['GB 55008-2021 4.4.6', 'GB 55008-2021 4.4.8'],
      status: asProvided + 1e-12 >= asMin ? 'pass' : 'fail',
      inputs: { combination, rhoMin, asMin, asProvided, minGoverns },
      ...(asProvided + 1e-12 < asMin
        ? {
            reason:
              `假定配筋 As=${(asProvided * 1e6).toFixed(0)} mm² < 最小配筋 ` +
              `${(asMin * 1e6).toFixed(0)} mm²（ρmin=${rhoMin.toFixed(3)}%）；` +
              '请提高默认纵筋配筋率或按 ρmin 实配。',
          }
        : {}),
    }),
  )

  // ③ 最大配筋率 / 单筋超筋
  checks.push(
    check({
      id: 'concrete.beam-max-ratio',
      label: '纵筋最大配筋率/超筋',
      provision: isSeismic(seismicGrade)
        ? 'GB/T 50011-2010 6.3.4-1 / JGJ 3-2010 6.3.3-1 / GB 50010-2010 6.2.10-3'
        : 'GB 50010-2010 6.2.10-3（ξ≤ξb）',
      mandatory: ['GB 55008-2021 4.4.8'],
      status: asDesign <= asMax * (1 + 1e-9) ? 'pass' : 'fail',
      demand: asDesign,
      capacity: asMax,
      unit: 'mm²',
      inputs: {
        combination,
        rhoDesign,
        rhoMax: rhoMaxCode ?? Number.NaN,
        asMaxStrength,
        asMaxCode,
        asDesign,
        asMax,
      },
      ...(asDesign > asMax * (1 + 1e-9)
        ? {
            reason:
              `设计配筋 As=${(asDesign * 1e6).toFixed(0)} mm² 超过最大可用 ` +
              `${(asMax * 1e6).toFixed(0)} mm²（单筋 ξb 上限 / 抗震 2.5%）；` +
              '属于超筋或截面不足，请配置受压钢筋或加大截面。首版不自动按双筋设计。',
          }
        : {}),
    }),
  )

  // ④ 抗震受压区高度比
  const xiLimit = beamXiLimit(seismicGrade)
  if (xiLimit === undefined) {
    checks.push(
      skipped(
        'gb50011-2010.6.3.3-xi',
        '梁端受压区高度比',
        'GB/T 50011-2010 6.3.3-1 / GB 55008-2021 4.4.8-1',
        '非抗震或四级：规范未给梁端 x/h0 限值，本判据不适用。',
      ),
    )
  } else {
    const xi = beamXiOf({ asDesign, b, h0, fc, fy, alpha1 })
    checks.push(
      check({
        id: 'gb50011-2010.6.3.3-xi',
        label: '梁端受压区高度比 x/h0',
        provision: 'GB/T 50011-2010 6.3.3-1 / GB 55008-2021 4.4.8-1 / JGJ 3-2010 6.3.2-1',
        mandatory: ['GB 55008-2021 4.4.8'],
        status: xi <= xiLimit * (1 + 1e-9) ? 'pass' : 'fail',
        demand: xi,
        capacity: xiLimit,
        unit: '-',
        inputs: { combination, xi, xiLimit, asDesign, seismicGrade },
        ...(xi > xiLimit * (1 + 1e-9)
          ? {
              reason:
                `按单筋设计 x/h0=${xi.toFixed(4)} > 限值 ${xiLimit.toFixed(2)}（${seismicGrade}）；` +
                '需配置受压钢筋（首版不自动设计双筋）或加大截面。',
            }
          : {}),
      }),
    )
  }

  // ⑤ 斜截面受剪
  const shear = designShear({
    role: 'beam',
    V: VDesign,
    M: MDesign,
    N: effectiveN,
    b,
    h0,
    A: area,
    fc,
    ft,
    fyv,
    betaC,
  })
  const rhoSvMin = beamMinStirrupRatio(seismicGrade, ft, fyv)
  const asvMin = (rhoSvMin / 100) * b
  const asvProvided = Math.max(member.defaultStirrupRatio / 100, rhoSvMin / 100) * b
  let asvRequired = 0
  if (shear.ok) {
    asvRequired = shear.asvPerS
    checks.push(
      check({
        id: 'gb50010-2010.6.3.4-shear',
        label: '矩形梁斜截面受剪',
        provision: 'GB 50010-2010 6.3.4-2',
        mandatory: ['GB 55008-2021 4.4.1'],
        status: asvRequired <= asvProvided * (1 + 1e-9) ? 'pass' : 'fail',
        demand: asvRequired,
        capacity: asvProvided,
        unit: 'm²/m',
        inputs: {
          combination,
          V,
          gammaRE: gammaShear,
          VDesign,
          Vc: shear.vc,
          Vs: shear.vs,
          fyv,
          asvRequired,
          asvProvided,
          rhoSvMin,
        },
        ...(asvRequired > asvProvided * (1 + 1e-9)
          ? {
              reason:
                `计算需要 Asv/s=${(asvRequired * 1e6).toFixed(0)} mm²/m > 假定 ` +
                `${(asvProvided * 1e6).toFixed(0)} mm²/m；请提高默认箍筋配筋率或按结果表实配。`,
            }
          : {}),
      }),
    )
    checks.push(
      check({
        id: 'gb50010-2010.6.3.1-section',
        label: '受剪截面限制',
        provision: 'GB 50010-2010 6.3.1',
        mandatory: ['GB 55008-2021 4.4.1'],
        status: shear.sectionInsufficient ? 'fail' : 'pass',
        demand: VDesign,
        capacity: shear.vMax,
        unit: 'N',
        inputs: {
          combination,
          V,
          gammaRE: gammaShear,
          VDesign,
          vMax: shear.vMax,
          coefficient: shear.coefficient,
          hwRatio: shear.hwRatio,
          betaC,
        },
        ...(shear.sectionInsufficient
          ? {
              reason:
                `V=${(VDesign / 1000).toFixed(1)} kN 超过受剪截面限制 ` +
                `${(shear.vMax / 1000).toFixed(1)} kN（hw/b=${shear.hwRatio.toFixed(2)}，` +
                `系数 ${shear.coefficient.toFixed(3)}）；截面尺寸不足，增加箍筋不能解决。`,
            }
          : {}),
      }),
    )
  } else {
    asvRequired = asvMin
    checks.push(
      check({
        id: 'gb50010-2010.6.3.4-shear',
        label: '矩形梁斜截面受剪',
        provision: 'GB 50010-2010 6.3.4-2',
        mandatory: ['GB 55008-2021 4.4.1'],
        status: 'fail',
        demand: asvMin,
        capacity: asvProvided,
        unit: 'm²/m',
        inputs: { combination, V, VDesign, gammaRE: gammaShear },
        reason: shear.reason,
      }),
    )
  }

  // ⑥ 箍筋最小配筋率
  checks.push(
    check({
      id: 'concrete.stirrup-min',
      label: '箍筋最小配筋率',
      provision: isSeismic(seismicGrade)
        ? 'JGJ 3-2010 6.3.5-1 / GB/T 50011-2010 6.3.3'
        : 'GB 50010-2010 9.2.9（V>0.7ftbh0 时 ρsv≥0.24ft/fyv）',
      mandatory: ['GB 55008-2021 4.4.8-4'],
      status: asvProvided + 1e-12 >= asvMin ? 'pass' : 'fail',
      inputs: { combination, rhoSvMin, asvMin, asvProvided, note: 'ρsv = Asv/(b·s)' },
      ...(asvProvided + 1e-12 < asvMin
        ? {
            reason:
              `假定箍筋 Asv/s=${(asvProvided * 1e6).toFixed(0)} mm²/m < 最小 ` +
              `${(asvMin * 1e6).toFixed(0)} mm²/m（ρsv,min=${rhoSvMin.toFixed(3)}%）。`,
          }
        : {}),
    }),
  )

  // ⑦ 箍筋直径/间距（用建议方案反算）
  const longDia = 20 // 纵筋直径未知，取常用值估算 6d/8d；结果 note 说明
  const stirrupLimits = beamStirrupLimits({
    grade: seismicGrade,
    hMm: h * 1000,
    longitudinalDiameterMm: longDia,
    vExceedsConcrete: shear.ok ? VDesign > 0.7 * ft * b * h0 : true,
  })
  const stirrupRecommendation = recommendStirrups({
    asvPerSRequired: Math.max(asvRequired, asvMin),
    bMm: b * 1000,
    maxSpacingMm: stirrupLimits.maxSpacingMm,
    minDiameterMm: stirrupLimits.minDiameterMm,
    role: 'beam',
  })
  checks.push(
    check({
      id: 'concrete.stirrup-detail',
      label: '箍筋直径/间距',
      provision: stirrupLimits.note,
      mandatory: ['GB 55008-2021 4.4.8-4'],
      status:
        stirrupRecommendation !== null &&
        stirrupRecommendation.spacingMm <= stirrupLimits.maxSpacingMm + 1e-9 &&
        stirrupRecommendation.diameterMm >= stirrupLimits.minDiameterMm
          ? 'pass'
          : 'fail',
      inputs: {
        combination,
        minDiameterMm: stirrupLimits.minDiameterMm,
        maxSpacingMm: stirrupLimits.maxSpacingMm,
        assumedLongitudinalDiameterMm: longDia,
        recommendation: stirrupRecommendation,
      },
      ...(stirrupRecommendation === null
        ? {
            reason:
              '按所需 Asv/s 与构造最大间距找不到满足的箍筋方案（间距会小于 50mm）；' +
              '请加大截面或调整箍筋牌号/肢数。首版不自动设计复合箍分肢。',
          }
        : {}),
    }),
  )

  // ⑧ 保护层
  checks.push(
    check({
      id: 'concrete.cover',
      label: '混凝土保护层',
      provision: 'GB 50010-2010 8.2.1（一类环境梁柱 20mm；首版不采集环境类别）',
      mandatory: [],
      status: coverMm + 1e-9 >= MIN_COVER_MM ? 'pass' : 'fail',
      inputs: { combination, coverMm, minCoverMm: MIN_COVER_MM, environment: '未采集（按一类环境梁柱 20mm）' },
      ...(coverMm + 1e-9 < MIN_COVER_MM
        ? {
            reason:
              `保护层 ${coverMm}mm < 下限 ${MIN_COVER_MM}mm；` +
              '请按实际环境类别查 GB 50010-2010 表 8.2.1 后修正首选项/覆盖项。',
          }
        : {}),
    }),
  )

  return {
    checks,
    asRequired,
    asRequiredTotal: asRequired,
    asvRequired,
    rho: rhoDesign,
    gammaRE: gammaFlexure,
  }
}

/** 柱的判据。 */
function columnChecks(context: CheckContext): StationOutcome {
  const { member, forces, combination } = context
  const { b, h, h0, coverMm, concrete, rebar, stirrup, seismicGrade, structuralSystem, highRise } = member
  const fc = concrete.fc
  const ft = concrete.ft
  const fy = rebar.fy
  const fyv = stirrup.fy
  const alpha1 = alpha1Of(concrete.fcuK)
  const beta1 = beta1Of(concrete.fcuK)
  const betaC = betaCOf(concrete.fcuK)
  const epsilonCu = epsilonCuOf(concrete.fcuK)
  const xiB = xiBOf(fy, rebar.Es, epsilonCu, beta1)
  const area = b * h
  const NCompression = -forces.N
  if (!(NCompression > 0)) {
    return {
      checks: [
        skipped(
          'concrete.column-tension',
          '柱轴力为拉/零',
          'GB 50010-2010 6.2.17（偏心受压）/ 6.2.23（偏心受拉）',
          `柱轴力 N=${forces.N.toFixed(1)} N（压为正）不是压力；` +
            '首版柱只做偏心受压（对称配筋），偏心受拉/轴心受拉显式跳过。',
          { N: forces.N },
        ),
      ],
      asRequired: null,
      asRequiredTotal: null,
      asvRequired: null,
      rho: null,
      gammaRE: 1,
    }
  }
  const Mx = Math.abs(forces.Mx)
  const My = Math.abs(forces.My)
  const M = Mx
  const V = Math.abs(forces.Vz)
  const Vy = Math.abs(forces.Vy)
  const biaxialMoment = isColumnBiaxial(forces)
  const axialRatio = NCompression / (fc * area)
  const gammaCompression =
    context.seismic && context.considerSeismic
      ? gammaREFor({ role: 'column', action: 'compression', axialRatio })
      : 1
  const gammaShear = context.seismic && context.considerSeismic ? gammaREFor({ role: 'column', action: 'shear', axialRatio }) : 1
  const NDesign = gammaCompression * NCompression
  const MxDesign = gammaCompression * Mx
  const MyDesign = gammaCompression * My
  const MDesign = MxDesign
  const VDesign = gammaShear * V
  const VyDesign = gammaShear * Vy
  const rhoMin = columnMinLongitudinalRatio({
    grade: seismicGrade,
    fyk: rebar.fyk,
    concreteGradeNumber: concrete.fcuK,
    structuralSystem,
    highRise,
    steelIsHrb400: rebar.grade === 'HRB400',
  })
  const rhoMax = columnMaxLongitudinalRatio(seismicGrade)
  const asMin = (rhoMin / 100) * area
  const asMax = (rhoMax / 100) * area
  const providedRatio = Math.max(rhoMin / 100, member.defaultLongitudinalRatio / 100)
  const asProvided = providedRatio * area
  const checks: ConcreteCheckResult[] = []
  const secondOrder = forces.secondOrder
  const MxFirstOrder = firstOrderMoment(Mx, secondOrder?.strong.factor)
  const MyFirstOrder = firstOrderMoment(My, secondOrder?.weak.factor)
  let asRequired: number | null
  let asRequiredTotal: number | null
  let asDesign: number
  let minGoverns = false
  let rhoDesign: number

  if (biaxialMoment) {
    // 双向偏压：以假定实配 As 按 6.2.21 复核承载力，不反算所需 As。
    asRequired = null
    asRequiredTotal = null
    asDesign = asProvided
    rhoDesign = (asProvided / area) * 100
    const capacity = verifyRectColumnBiaxial({
      N: NDesign,
      Mx: MxDesign,
      My: MyDesign,
      asProvided,
      b,
      h,
      asMm: member.asMm,
      fc,
      fy,
      alpha1,
      beta1,
      xiB,
    })
    const baseInputs = {
      combination,
      N: NCompression,
      Mx,
      My,
      MxDesign,
      MyDesign,
      MxFirstOrder,
      MyFirstOrder,
      gammaRE: gammaCompression,
      NDesign,
      fc,
      fy,
      alpha1,
      beta1,
      xiB,
      b,
      h,
      asMm: member.asMm,
      area,
      asProvided,
      asRequired: null,
      asRequiredTotal: null,
      asMin,
      asMax,
      rhoMin,
      rhoMax,
      capacityDefinition: 'GB 50010-2010 6.2.21（Nikitin 近似式），以假定实配 As 复核；D/C=NDesign/Nu',
      secondOrder: secondOrder ?? null,
    }
    if (capacity.ok) {
      const status = NDesign <= capacity.Nu * (1 + 1e-9) ? 'pass' : 'fail'
      const dc = NDesign / capacity.Nu
      checks.push(
        check({
          id: 'gb50010-2010.6.2.21',
          label: '矩形柱双向偏压承载力（Nikitin 近似）',
          provision: 'GB 50010-2010 6.2.21（双向偏压近似式，Nikitin）/ GB 50010-2010 6.2.17（单向偏心受压）',
          mandatory: ['GB 55008-2021 4.4.2', 'GB 55008-2021 4.4.9'],
          status,
          demand: NDesign,
          capacity: capacity.Nu,
          unit: 'N',
          inputs: {
            ...baseInputs,
            dc: NDesign / capacity.Nu,
            Nu0: capacity.Nu0,
            Nux: capacity.Nux,
            Nuy: capacity.Nuy,
            Nu: capacity.Nu,
            e0x: capacity.e0x,
            e0y: capacity.e0y,
            eax: capacity.eax,
            eay: capacity.eay,
            eix: capacity.eix,
            eiy: capacity.eiy,
            asProvidedCapacity: capacity.asProvided,
            note:
              '双向偏压采用承载力复核口径：asRequired/asRequiredTotal 为 null，' +
              'D/C=NDesign/Nu，不是"As 需求比"；Nux/Nuy 按 6.2.17 在固定 e0 下用假定实配 As 反算。' +
              '注：GB 50010 6.2.21 假定全部纵筋对称集中于两对边，四周均匀配筋柱应按 GB 50010 6.2.19 复核。',
          },
          ...(status === 'fail'
            ? {
                reason:
                  `双向偏压承载力 Nu=${(capacity.Nu / 1000).toFixed(1)} kN < NDesign=${(NDesign / 1000).toFixed(1)} kN` +
                  `（D/C=${dc.toFixed(3)}）；按假定实配 As=${(asProvided * 1e6).toFixed(0)} mm² 复核不满足，` +
                  '请提高默认纵筋配筋率或加大截面。',
              }
            : {}),
        }),
      )
    } else {
      checks.push(
        check({
          id: 'gb50010-2010.6.2.21',
          label: '矩形柱双向偏压承载力（Nikitin 近似）',
          provision: 'GB 50010-2010 6.2.21（双向偏压近似式，Nikitin）/ GB 50010-2010 6.2.17（单向偏心受压）',
          mandatory: ['GB 55008-2021 4.4.2', 'GB 55008-2021 4.4.9'],
          status: 'skipped',
          inputs: { ...baseInputs, dc: null },
          reason: `无法按 6.2.21 得到双向偏压承载力：${capacity.reason}；该判据不给通过结论。`,
        }),
      )
    }
  } else {
    const column = designRectColumnSym({
      N: NDesign,
      M: MDesign,
      b,
      h,
      asMm: member.asMm,
      fc,
      fy,
      alpha1,
      beta1,
      xiB,
    })
    const requiredTotal = column.ok ? column.asTotal : asMax
    asRequiredTotal = requiredTotal
    asRequired = requiredTotal / 2
    asDesign = Math.max(requiredTotal, asMin)
    minGoverns = column.ok && column.asTotal < asMin
    rhoDesign = (asDesign / area) * 100
    if (column.ok) {
      checks.push(
        check({
          id: 'gb50010-2010.6.2.17',
          label: '矩形柱对称配筋偏心受压',
          provision: 'GB 50010-2010 6.2.17（对称配筋近似式 6.2.17-7/-8）',
          mandatory: ['GB 55008-2021 4.4.2', 'GB 55008-2021 4.4.9'],
          status: requiredTotal <= asProvided * (1 + 1e-9) ? 'pass' : 'fail',
          demand: requiredTotal,
          capacity: asProvided,
          unit: 'mm²',
          inputs: {
            combination,
            N: NCompression,
            M,
            MFirstOrder: MxFirstOrder,
            My,
            MyFirstOrder,
            gammaRE: gammaCompression,
            NDesign,
            MDesign,
            fc,
            fy,
            alpha1,
            beta1,
            xiB,
            mode: column.mode,
            e0: column.e0,
            ea: column.ea,
            ei: column.ei,
            e: column.e,
            xi: column.xi,
            x: column.x,
            xiCapped: column.xiCapped,
            asRequiredEach: asRequired,
            asRequiredTotal,
            asProvided,
            asMin,
            asMax,
            rhoMin,
            rhoMax,
            minGoverns,
            secondOrder: secondOrder ?? null,
          },
          ...(requiredTotal > asProvided * (1 + 1e-9)
            ? {
                reason:
                  `对称配筋计算需要全部纵筋 As=${(requiredTotal * 1e6).toFixed(0)} mm² > 假定 ` +
                  `${(asProvided * 1e6).toFixed(0)} mm²（默认配筋率 ` +
                  `${member.defaultLongitudinalRatio.toFixed(2)}%，且已不低于 ρmin=` +
                  `${rhoMin.toFixed(2)}%）。建议提高首选项默认配筋率或按结果表所需 As 实配。`,
              }
            : {}),
        }),
      )
    } else {
      checks.push(
        check({
          id: 'gb50010-2010.6.2.17',
          label: '矩形柱对称配筋偏心受压',
          provision: 'GB 50010-2010 6.2.17',
          mandatory: ['GB 55008-2021 4.4.2', 'GB 55008-2021 4.4.9'],
          status: 'fail',
          demand: asMax,
          capacity: asProvided,
          unit: 'mm²',
          inputs: {
            combination,
            NCompression,
            N: NCompression,
            M,
            MFirstOrder: MxFirstOrder,
            My,
            MyFirstOrder,
            gammaRE: gammaCompression,
            NDesign,
            MDesign,
            fc,
            fy,
            xiB,
            secondOrder: secondOrder ?? null,
          },
          reason: column.reason,
        }),
      )
    }
  }

  checks.push(
    check({
      id: 'gb50010-2010.8.5.1-min',
      label: '柱纵筋最小配筋率',
      provision: isSeismic(seismicGrade)
        ? 'GB/T 50011-2010 6.3.7-1 / JGJ 3-2010 6.4.3-1'
        : 'GB 50010-2010 8.5.1',
      mandatory: ['GB 55008-2021 4.4.6', 'GB 55008-2021 4.4.9'],
      status: asProvided + 1e-12 >= asMin ? 'pass' : 'fail',
      inputs: { combination, rhoMin, asMin, asProvided, minGoverns, steelFyk: rebar.fyk },
      ...(asProvided + 1e-12 < asMin
        ? {
            reason:
              `假定配筋 As=${(asProvided * 1e6).toFixed(0)} mm² < 最小配筋 ` +
              `${(asMin * 1e6).toFixed(0)} mm²（ρmin=${rhoMin.toFixed(3)}%）；` +
              '请提高默认纵筋配筋率或按 ρmin 实配。',
          }
        : {}),
    }),
  )

  checks.push(
    check({
      id: 'concrete.column-max-ratio',
      label: '柱纵筋最大配筋率',
      provision: isSeismic(seismicGrade)
        ? 'GB/T 50011-2010 6.3.8-3 / JGJ 3-2010 6.4.4-3'
        : 'JGJ 3-2010 6.4.4-3（非抗震不宜大于 5%、不应大于 6%）',
      mandatory: ['GB 55008-2021 4.4.9'],
      status: asDesign <= asMax * (1 + 1e-9) ? 'pass' : 'fail',
      demand: asDesign,
      capacity: asMax,
      unit: 'mm²',
      inputs: { combination, rhoDesign, rhoMax, asDesign, asMax },
      ...(asDesign > asMax * (1 + 1e-9)
        ? {
            reason:
              `设计配筋 As=${(asDesign * 1e6).toFixed(0)} mm² 超过最大配筋率 ` +
              `${rhoMax.toFixed(1)}%（As,max=${(asMax * 1e6).toFixed(0)} mm²）；` +
              '请加大截面或提高混凝土/钢筋强度。',
          }
        : {}),
    }),
  )

  // 轴压比
  const muLimit = axialCompressionLimit({ grade: seismicGrade, structuralSystem, highRise })
  if (muLimit === undefined) {
    checks.push(
      skipped(
        'gb50011-2010.6.3.6-axial',
        '柱轴压比',
        'GB/T 50011-2010 6.3.6 / JGJ 3-2010 6.4.2',
        '非抗震：规范未给轴压比限值，本判据不适用。',
        { combination, axialRatio },
      ),
    )
  } else {
    checks.push(
      check({
        id: 'gb50011-2010.6.3.6-axial',
        label: '柱轴压比',
        provision: 'GB/T 50011-2010 6.3.6 / JGJ 3-2010 6.4.2',
        mandatory: [],
        status: axialRatio <= muLimit * (1 + 1e-9) ? 'pass' : 'fail',
        demand: axialRatio,
        capacity: muLimit,
        unit: '-',
        inputs: {
          combination,
          N: NCompression,
          fc,
          area,
          axialRatio,
          muLimit,
          structuralSystem,
          highRise,
          seismicGrade,
          note: 'µ = N/(fc·A)；限值按 GB/T 50011 与 JGJ 3 取严',
        },
        ...(axialRatio > muLimit * (1 + 1e-9)
          ? {
              reason:
                `轴压比 µ=${axialRatio.toFixed(3)} > 限值 ${muLimit.toFixed(3)}（${seismicGrade}，` +
                `${structuralSystem}${highRise ? '，高层取 GB/T 50011 与 JGJ 3 较严者' : ''}）；` +
                '请加大柱截面或提高混凝土强度。',
            }
          : {}),
      }),
    )
  }

  // 斜截面受剪（6.3.12）：强轴 Vz/Mx 用 (b,h0)，弱轴 Vy/My 用 (h,b−as)。
  // 柱不再因弱轴剪力 > 强轴 5% 整站 skipped；两个方向都要真实计算，
  // 同配箍筋取两方向较大 Asv/s，受剪截面 6.3.1 取两方向更严者。
  const as = member.asMm / 1000
  const h0Weak = b - as
  const strongShear = designShear({
    role: 'column',
    V: VDesign,
    // 剪跨比 λ = M/(V·h0) 必须用同一套承载力抗震调整系数，防止混用 γRE,comp(0.75/0.80) 与 γRE,shear(0.85) 人为缩小 λ（ADR-0079 A-25）。
    M: gammaShear * Math.abs(Mx),
    N: NCompression,
    b,
    h0,
    A: area,
    fc,
    ft,
    fyv,
    betaC,
  })
  const weakShear: ReturnType<typeof designShear> =
    h0Weak > 0
      ? designShear({
          role: 'column',
          V: VyDesign,
          M: gammaShear * Math.abs(My),
          N: NCompression,
          b: h,
          h0: h0Weak,
          A: area,
          fc,
          ft,
          fyv,
          betaC,
        })
      : {
          ok: false as const,
          reason: `弱轴有效高度 b−as=${h0Weak.toFixed(3)} m 非正，无法按 6.3.12 验算弱轴受剪`,
        }
  const strongShearSnapshot = columnShearAxisSnapshot({
    V,
    VDesign,
    M: Mx,
    MDesign: MxDesign,
    width: b,
    h0,
    shear: strongShear,
  })
  const weakShearSnapshot = columnShearAxisSnapshot({
    V: Vy,
    VDesign: VyDesign,
    M: My,
    MDesign: MyDesign,
    width: h,
    h0: h0Weak,
    shear: weakShear,
  })
  const volume = isSeismic(seismicGrade)
    ? columnMinVolumeRatio({ grade: seismicGrade, axialRatio, fc, fyv })
    : undefined
  const bc = Math.max(0, b - (2 * coverMm) / 1000)
  const hc = Math.max(0, h - (2 * coverMm) / 1000)
  const asvFromVolume =
    volume === undefined ? 0 : (volume.ratioPercent / 100) * ((bc * hc) / (bc + hc))
  const asvProvided = Math.max(member.defaultStirrupRatio / 100, 0) * b
  const asvMin = Math.max(asvFromVolume, 0)
  let asvRequired = 0
  if (strongShear.ok && weakShear.ok) {
    const strong = strongShear
    const weak = weakShear
    const strongDemand = strong.asvPerS
    const weakDemand = weak.asvPerS
    const shearGoverningDirection: 'strong' | 'weak' =
      strongDemand >= weakDemand ? 'strong' : 'weak'
    const governingShear = shearGoverningDirection === 'strong' ? strong : weak
    const governingV = shearGoverningDirection === 'strong' ? V : Vy
    const governingVDesign = shearGoverningDirection === 'strong' ? VDesign : VyDesign
    const governingM = shearGoverningDirection === 'strong' ? Mx : My
    const governingMDesign = shearGoverningDirection === 'strong' ? MxDesign : MyDesign
    asvRequired = Math.max(strongDemand, weakDemand)
    checks.push(
      check({
        id: 'gb50010-2010.6.3.12-shear',
        label: '矩形柱斜截面受剪（强轴/弱轴）',
        provision: 'GB 50010-2010 6.3.12（强轴、弱轴分别按对应 M/V/h0 验算）',
        mandatory: ['GB 55008-2021 4.4.1'],
        status: asvRequired <= asvProvided * (1 + 1e-9) ? 'pass' : 'fail',
        demand: asvRequired,
        capacity: asvProvided,
        unit: 'm²/m',
        inputs: {
          combination,
          gammaRE: gammaShear,
          fyv,
          asvRequired,
          asvProvided,
          governingDirection: shearGoverningDirection,
          governing: shearGoverningDirection,
          // 控制方向（保留旧字段名，便于读取）
          V: governingV,
          VDesign: governingVDesign,
          M: governingM,
          MDesign: governingMDesign,
          Vc: governingShear.vc,
          Vs: governingShear.vs,
          lambda: governingShear.lambda,
          vMax: governingShear.vMax,
          // 两个方向
          VStrong: V,
          VWeak: Vy,
          Vz: V,
          Vy: Vy,
          VDesignStrong: VDesign,
          VDesignWeak: VyDesign,
          VzDesign: VDesign,
          VyDesign: VyDesign,
          MStrong: Mx,
          MWeak: My,
          Mx: Mx,
          My: My,
          MDesignStrong: MxDesign,
          MDesignWeak: MyDesign,
          MxDesign: MxDesign,
          MyDesign: MyDesign,
          lambdaStrong: strong.lambda,
          lambdaWeak: weak.lambda,
          asvRequiredStrong: strongDemand,
          asvRequiredWeak: weakDemand,
          vMaxStrong: strong.vMax,
          vMaxWeak: weak.vMax,
          strongAxis: strongShearSnapshot,
          weakAxis: weakShearSnapshot,
          note:
            '强轴 Vz/Mx 用 (b,h0)；弱轴 Vy/My 用 (h,b−as)。' +
            '同配箍筋取两方向较大 Asv/s；受剪截面 6.3.1 在下一判据按两方向更严者校核。',
        },
        ...(asvRequired > asvProvided * (1 + 1e-9)
          ? {
              reason:
                `计算需要 Asv/s=${(asvRequired * 1e6).toFixed(0)} mm²/m（${shearGoverningDirection === 'strong' ? '强轴' : '弱轴'}控制）> 假定 ` +
                `${(asvProvided * 1e6).toFixed(0)} mm²/m；请提高默认箍筋配筋率或按结果表实配。`,
            }
          : {}),
      }),
    )
    const strongSectionDc = VDesign / strong.vMax
    const weakSectionDc = VyDesign / weak.vMax
    const sectionGoverningDirection: 'strong' | 'weak' =
      strongSectionDc >= weakSectionDc ? 'strong' : 'weak'
    const sectionV = sectionGoverningDirection === 'strong' ? V : Vy
    const sectionVDesign = sectionGoverningDirection === 'strong' ? VDesign : VyDesign
    const sectionShear = sectionGoverningDirection === 'strong' ? strong : weak
    const sectionInsufficient = strong.sectionInsufficient || weak.sectionInsufficient
    checks.push(
      check({
        id: 'gb50010-2010.6.3.1-section',
        label: '受剪截面限制（强轴/弱轴）',
        provision: 'GB 50010-2010 6.3.1',
        mandatory: ['GB 55008-2021 4.4.1'],
        status: sectionInsufficient ? 'fail' : 'pass',
        demand: sectionVDesign,
        capacity: sectionShear.vMax,
        unit: 'N',
        inputs: {
          combination,
          gammaRE: gammaShear,
          betaC,
          governingDirection: sectionGoverningDirection,
          governing: sectionGoverningDirection,
          V: sectionV,
          VDesign: sectionVDesign,
          vMax: sectionShear.vMax,
          coefficient: sectionShear.coefficient,
          hwRatio: sectionShear.hwRatio,
          VStrong: V,
          VWeak: Vy,
          Vz: V,
          Vy: Vy,
          VDesignStrong: VDesign,
          VDesignWeak: VyDesign,
          VzDesign: VDesign,
          VyDesign: VyDesign,
          vMaxStrong: strong.vMax,
          vMaxWeak: weak.vMax,
          coefficientStrong: strong.coefficient,
          coefficientWeak: weak.coefficient,
          hwRatioStrong: strong.hwRatio,
          hwRatioWeak: weak.hwRatio,
          sectionInsufficientStrong: strong.sectionInsufficient,
          sectionInsufficientWeak: weak.sectionInsufficient,
          strongAxis: strongShearSnapshot,
          weakAxis: weakShearSnapshot,
          note: '强/弱轴分别按 6.3.1 验算；两方向取 D/C 更严者，任一方向超限即 fail。',
        },
        ...(sectionInsufficient
          ? {
              reason:
                `${sectionGoverningDirection === 'strong' ? '强轴' : '弱轴'} V=${(sectionVDesign / 1000).toFixed(1)} kN 超过受剪截面限制 ` +
                `${(sectionShear.vMax / 1000).toFixed(1)} kN；截面尺寸不足，增加箍筋不能解决。`,
            }
          : {}),
      }),
    )
  } else {
    asvRequired = asvMin
    const strongReason = strongShear.ok ? undefined : strongShear.reason
    const weakReason = weakShear.ok ? undefined : weakShear.reason
    const reasons = [
      strongReason === undefined ? undefined : `强轴：${strongReason}`,
      weakReason === undefined ? undefined : `弱轴：${weakReason}`,
    ].filter((value): value is string => value !== undefined)
    checks.push(
      check({
        id: 'gb50010-2010.6.3.12-shear',
        label: '矩形柱斜截面受剪（强轴/弱轴）',
        provision: 'GB 50010-2010 6.3.12（强轴、弱轴分别按对应 M/V/h0 验算）',
        mandatory: ['GB 55008-2021 4.4.1'],
        status: 'fail',
        demand: asvMin,
        capacity: asvProvided,
        unit: 'm²/m',
        inputs: {
          combination,
          gammaRE: gammaShear,
          fyv,
          asvMin,
          asvProvided,
          V,
          Vy,
          VDesign,
          VyDesign,
          Mx,
          My,
          MxDesign,
          MyDesign,
          h0,
          h0Weak,
          strongAxis: strongShearSnapshot,
          weakAxis: weakShearSnapshot,
        },
        reason: reasons.length === 0 ? '强/弱轴斜截面受剪验算失败' : reasons.join('；'),
      }),
    )
  }

  // 体积配箍率（抗震）
  if (volume === undefined) {
    checks.push(
      skipped(
        'gb50011-2010.6.3.9-volume',
        '柱箍筋体积配箍率',
        'GB/T 50011-2010 6.3.9-3 / JGJ 3-2010 6.4.7',
        '非抗震：规范未给柱箍筋加密区体积配箍率要求。',
        { combination },
      ),
    )
  } else {
    checks.push(
      check({
        id: 'gb50011-2010.6.3.9-volume',
        label: '柱箍筋体积配箍率',
        provision: 'GB/T 50011-2010 6.3.9-3 / JGJ 3-2010 6.4.7',
        mandatory: [],
        status: asvProvided + 1e-12 >= asvFromVolume ? 'pass' : 'fail',
        inputs: {
          combination,
          volumeRatioPercent: volume.ratioPercent,
          lambdaV: volume.lambdaV,
          axialRatio,
          fc,
          fyv,
          coreB: bc,
          coreH: hc,
          equivalentAsvPerS: asvFromVolume,
          asvProvided,
          note: volume.note,
        },
        ...(asvProvided + 1e-12 < asvFromVolume
          ? {
              reason:
                `假定箍筋等效 Asv/s=${(asvProvided * 1e6).toFixed(0)} mm²/m < 体积配箍率要求 ` +
                `${(asvFromVolume * 1e6).toFixed(0)} mm²/m（ρv=${volume.ratioPercent.toFixed(2)}%）；` +
                '请加密箍筋或加大箍筋直径。',
            }
          : {}),
      }),
    )
  }

  // 箍筋直径/间距
  const longDia = 20
  const stirrupLimits = columnStirrupLimits({
    grade: seismicGrade,
    shortSideMm: Math.min(b, h) * 1000,
    longitudinalDiameterMm: longDia,
  })
  const stirrupRecommendation = recommendStirrups({
    asvPerSRequired: Math.max(asvRequired, asvMin),
    bMm: b * 1000,
    maxSpacingMm: stirrupLimits.maxSpacingMm,
    minDiameterMm: stirrupLimits.minDiameterMm,
    role: 'column',
  })
  checks.push(
    check({
      id: 'concrete.stirrup-detail',
      label: '箍筋直径/间距',
      provision: stirrupLimits.note,
      mandatory: ['GB 55008-2021 4.4.9-2'],
      status:
        stirrupRecommendation !== null &&
        stirrupRecommendation.spacingMm <= stirrupLimits.maxSpacingMm + 1e-9 &&
        stirrupRecommendation.diameterMm >= stirrupLimits.minDiameterMm
          ? 'pass'
          : 'fail',
      inputs: {
        combination,
        minDiameterMm: stirrupLimits.minDiameterMm,
        maxSpacingMm: stirrupLimits.maxSpacingMm,
        assumedLongitudinalDiameterMm: longDia,
        recommendation: stirrupRecommendation,
      },
      ...(stirrupRecommendation === null
        ? {
            reason:
              '按所需 Asv/s 与构造最大间距找不到满足的箍筋方案（间距会小于 50mm）；' +
              '请加大截面或调整箍筋牌号/肢数。首版不自动设计复合箍分肢。',
          }
        : {}),
    }),
  )

  checks.push(
    check({
      id: 'concrete.cover',
      label: '混凝土保护层',
      provision: 'GB 50010-2010 8.2.1（一类环境梁柱 20mm；首版不采集环境类别）',
      mandatory: [],
      status: coverMm + 1e-9 >= MIN_COVER_MM ? 'pass' : 'fail',
      inputs: { combination, coverMm, minCoverMm: MIN_COVER_MM, environment: '未采集（按一类环境梁柱 20mm）' },
      ...(coverMm + 1e-9 < MIN_COVER_MM
        ? {
            reason:
              `保护层 ${coverMm}mm < 下限 ${MIN_COVER_MM}mm；` +
              '请按实际环境类别查 GB 50010-2010 表 8.2.1 后修正首选项/覆盖项。',
          }
        : {}),
    }),
  )

  return {
    checks,
    asRequired,
    asRequiredTotal,
    asvRequired,
    rho: rhoDesign,
    gammaRE: gammaCompression,
  }
}

/**
 * 跑一个站/组合的全部判据。
 *
 * 不抛异常：畸形输入转成 `skipped`/`fail` + 可操作原因。
 */
export function runChecksForStation(context: CheckContext): StationOutcome {
  try {
    return context.member.role === 'beam' ? beamChecks(context) : columnChecks(context)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      checks: [
        skipped(
          'concrete.check-error',
          '判据编排异常',
          'GB 50010-2010 / GB 55008-2021',
          `判据编排抛出异常：${message}；该站不给出通过结论。`,
          { memberId: context.member.memberId, combination: context.combination },
        ),
      ],
      asRequired: null,
      asRequiredTotal: null,
      asvRequired: null,
      rho: null,
      gammaRE: 1,
    }
  }
}

/** 供测试/报告：把 check 折成 D/C 与控制判据。 */
export function foldChecks(checks: readonly ConcreteCheckResult[]): {
  readonly dc: number | null
  readonly governingCheckId: string | null
} {
  let dc: number | null = null
  let governingCheckId: string | null = null
  for (const item of checks) {
    if (item.dc === null || !Number.isFinite(item.dc)) continue
    if (dc === null || item.dc > dc) {
      dc = item.dc
      governingCheckId = item.id
    }
  }
  return { dc, governingCheckId }
}

/** 体系级/超范围项（不参与构件 D/C，但必须显示）。 */
export function systemChecks(): readonly ConcreteCheckResult[] {
  return [
    skipped(
      'concrete.system.second-order',
      '体系侧移二阶效应（P-Δ）',
      'GB 50010-2010 附录 B',
      '构件偏心受压的 P-δ 二阶效应已按 6.2.3/6.2.4 的 Cm-ηns 在构件级考虑，' +
        '放大系数与一阶内力见各站 6.2.17/6.2.21 判据的 inputs.secondOrder；' +
        '体系侧移二阶效应（P-Δ，附录 B）需要整体二阶分析，本插件不做，此条保留为体系级提示。',
    ),
    skipped(
      'concrete.system.crack-deflection',
      '裂缝宽度 / 挠度',
      'GB 50010-2010 7.1 / 7.2',
      '正常使用极限状态（裂缝、挠度）首版未实现；本插件只做承载能力极限状态。',
    ),
    skipped(
      'concrete.system.joint',
      '节点/连接',
      'GB 50010-2010 9.3 / GB 55008-2021 4.1.5',
      '梁柱节点核芯区、锚固、搭接、牛腿首版未验算。',
    ),
    skipped(
      'concrete.system.torsion',
      '抗扭 / 抗冲切 / 局部受压',
      'GB 50010-2010 6.4 / 6.5 / 6.6',
      '首版只做正截面受弯/偏压与斜截面受剪，抗扭、抗冲切、局部受压未实现。',
    ),
    skipped(
      'concrete.system.fatigue',
      '疲劳 / 动力循环',
      'GB 55008-2021 4.4.1',
      '承受动力循环作用的构件需疲劳验算，首版未实现。',
    ),
    skipped(
      'concrete.system.prestress-composite',
      '预应力 / 型钢混凝土 / 组合截面',
      'GB 50010-2010 第 6.2 节（预应力）/ 第 11 章（型钢混凝土）',
      '首版只做普通钢筋混凝土矩形截面；预应力、型钢混凝土、组合截面显式拒绝。',
    ),
  ]
}

/** 抗震等级序号（报告/UI 用）。 */
export function seismicOrder(grade: SeismicGrade): number {
  return seismicOrdinal(grade)
}
