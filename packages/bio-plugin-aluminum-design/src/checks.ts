/**
 * 铝合金框架构件验算 —— **GB 50429-2007 第 6、7、8 章**。
 *
 * 首版实现的判据（每条可单测、带条文与适用条件）：
 *
 * | 判据 | 条文 | 适用 |
 * |---|---|---|
 * | 轴心受拉强度 | 7.1.1 | N>0 |
 * | 轴心受压强度 | 7.1.2 | N<0 |
 * | 轴心受压整体稳定 | 7.2.1 | N<0（φ 取两主轴较小者，附录 B） |
 * | 受弯强度 | 6.1.1 | N≈0 且受弯 |
 * | 受弯整体稳定 | 6.2.2 | N≈0、绕强轴受弯（H 形按附录 C，闭合截面 φb=1.0） |
 * | 拉弯/压弯强度 | 8.1.1 | N≠0 且有弯矩 |
 * | 压弯平面内稳定（单向） | 8.2.1-1 | N<0、仅绕 x 或仅绕 y 受弯 |
 * | 压弯平面外稳定（绕强轴） | 8.2.1-3 | N<0、仅绕强轴受弯，H/箱形/圆管 |
 * | 双向压弯整体稳定 | 8.2.2-1/-2 | N<0、双向受弯，闭合截面（H 形显式跳过） |
 * | 受压板件全截面有效 | 5.2.1 | 所有站（不满足则整站跳过，要求 5.2.3 有效厚度法） |
 *
 * 不适用（显式跳过，不静默降级）：
 *  - 节点/连接、焊缝、螺栓、热影响区；
 *  - 抗剪、抗扭、疲劳、冷弯、直接分析法二阶、性能化设计；
 *  - 单轴对称/斜主轴/变截面/组合截面；
 *  - 超过表 5.2.1-1 限值的薄壁截面（需 5.2.3 有效厚度法，首版未实现）；
 *  - H 形双向压弯 8.2.2（缺 φby，附录 C 只给绕强轴 φb）；
 *  - 层间位移等体系级验算（不参与构件 D/C）。
 *
 * 符号：N 拉为正；Mx 强轴、My 弱轴；压应力为正用于板件分类。
 */

import { classifyPlates } from './classification.ts'
import type { DesignSectionGeometry } from './sections.ts'
import type { AluminumStrength } from './materials.ts'
import type {
  AluminumCheckResult,
  AluminumGrade,
  DesignSectionShape,
  HardeningClass,
} from './types.ts'
import {
  beamStabilityFactor,
  columnStabilityCoefficient,
  equivalentMomentFactor,
  eta1Of,
  eulerParameter,
  plasticDevelopmentFactors,
  sectionInfluenceEta,
  spanLoadMomentFactor,
} from './stability.ts'

export type MemberRole = 'column' | 'beam'

export interface CheckMember {
  readonly memberId: number
  readonly name: string
  readonly role: MemberRole
  readonly shape: DesignSectionShape
  readonly section: DesignSectionGeometry
  readonly grade: AluminumGrade
  readonly strength: AluminumStrength
  readonly hardening: HardeningClass
  readonly elasticModulus: number
  readonly shearModulus: number
  readonly Kx: number
  readonly Ky: number
  readonly L0x: number
  readonly L0y: number
  readonly lambdaX: number
  readonly lambdaY: number
  /** 梁整体稳定 β1（附录 C 表 C-2）；缺省 1.0。 */
  readonly beta1: number
  readonly betaMx: number | null
  readonly betaMy: number | null
  readonly dcLimit: number
  readonly length: number
}

export interface MomentFactorSet {
  readonly mx: number
  readonly my: number
  readonly source: string
}

export interface StationForces {
  readonly station: number
  readonly ratio: number
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vy: number
  readonly Vz: number
}

export interface CheckContext {
  readonly member: CheckMember
  readonly forces: StationForces
  readonly beta: MomentFactorSet
  readonly combination: string
  readonly spanLoadKind: 'none' | 'uniform'
}

const STRESS_CHECKS = [
  'gb50429-2007.6.1.1',
  'gb50429-2007.6.2.2',
  'gb50429-2007.7.1.1',
  'gb50429-2007.7.1.2',
  'gb50429-2007.7.2.1',
  'gb50429-2007.8.1.1',
  'gb50429-2007.8.2.1',
  'gb50429-2007.8.2.2',
] as const

function unitOfCheck(id: string): string | undefined {
  if (STRESS_CHECKS.some((prefix) => id.startsWith(prefix))) return 'Pa'
  if (id.startsWith('gb50429-2007.5.2.1')) return '1'
  return undefined
}

/** 判据结果工厂：统一处理 D/C 限值与状态。 */
function makeResult(options: {
  readonly id: string
  readonly label: string
  readonly provision: string
  readonly mandatory: readonly string[]
  readonly demand: number
  readonly capacity: number
  readonly dcLimit: number
  readonly inputs: Readonly<Record<string, unknown>>
  readonly unit?: string
  readonly reasonWhenOver?: string
  readonly capacityNonPositive?: 'skip' | 'fail'
}): AluminumCheckResult {
  const { demand, capacity, dcLimit } = options
  const unit = options.unit ?? unitOfCheck(options.id)
  const unitField = unit === undefined ? {} : { unit }
  if (!Number.isFinite(demand)) {
    return {
      id: options.id,
      label: options.label,
      provision: options.provision,
      mandatory: options.mandatory,
      status: 'skipped',
      dc: null,
      ...unitField,
      inputs: options.inputs,
      reason: `需求不是有限数（需求 ${String(demand)}）：规范公式无法给出有意义的 D/C，跳过而不是补 0。`,
    }
  }
  if (!Number.isFinite(capacity) || capacity <= 0) {
    if (options.capacityNonPositive === 'fail' && capacity <= 0) {
      return {
        id: options.id,
        label: options.label,
        provision: options.provision,
        mandatory: options.mandatory,
        status: 'fail',
        dc: Number.MAX_VALUE,
        demand,
        capacity,
        ...unitField,
        inputs: options.inputs,
        reason: `承载力 ${String(capacity)} ≤ 0：规范限值已无法满足，判 fail 而不是跳过。`,
      }
    }
    return {
      id: options.id,
      label: options.label,
      provision: options.provision,
      mandatory: options.mandatory,
      status: 'skipped',
      dc: null,
      ...unitField,
      inputs: options.inputs,
      reason:
        `需求或承载力不是有限正数（需求 ${String(demand)}，承载力 ${String(capacity)}）：` +
        '规范公式无法给出有意义的 D/C，跳过而不是补 0。',
    }
  }
  const dc = demand / capacity
  if (!Number.isFinite(dc)) {
    return {
      id: options.id,
      label: options.label,
      provision: options.provision,
      mandatory: options.mandatory,
      status: 'skipped',
      dc: null,
      ...unitField,
      inputs: options.inputs,
      reason: `D/C 不是有限数（需求 ${demand} / 承载力 ${capacity}）`,
    }
  }
  if (dc > dcLimit) {
    return {
      id: options.id,
      label: options.label,
      provision: options.provision,
      mandatory: options.mandatory,
      status: 'fail',
      dc,
      demand,
      capacity,
      ...unitField,
      inputs: options.inputs,
      reason:
        options.reasonWhenOver ??
        `D/C = ${dc.toFixed(4)} 超过限值 ${dcLimit.toFixed(3)}` +
          (dcLimit < 1 ? '（规范限值 1.0，用户 D/C 限值更严）' : ''),
    }
  }
  return {
    id: options.id,
    label: options.label,
    provision: options.provision,
    mandatory: options.mandatory,
    status: 'pass',
    dc,
    demand,
    capacity,
    ...unitField,
    inputs: options.inputs,
  }
}

const MANDATORY = ['GB 50429-2007 4.1.3'] as const

function gammaOf(member: CheckMember): { readonly gammaX: number; readonly gammaY: number } {
  return plasticDevelopmentFactors(member.shape, member.hardening)
}

/** 板件全截面有效判定（5.2.1）；不满足时返回整站跳过结果。 */
function plateCheck(context: CheckContext): AluminumCheckResult | undefined {
  const { member, forces, combination } = context
  const A = member.section.A
  const axialCompression = -forces.N / A
  const bendingX = Math.abs(forces.Mx) / member.section.Wx
  const bendingY = Math.abs(forces.My) / member.section.Wy
  const sigmaMax = axialCompression + bendingX + bendingY
  const sigmaMin = axialCompression + bendingY - bendingX
  const classification = classifyPlates({
    shape: member.shape,
    hardening: member.hardening,
    f02: member.strength.f02,
    ...(member.section.flangeRatio === undefined ? {} : { flangeRatio: member.section.flangeRatio }),
    ...(member.section.webRatio === undefined ? {} : { webRatio: member.section.webRatio }),
    ...(member.section.diameterRatio === undefined ? {} : { diameterRatio: member.section.diameterRatio }),
    stress: { sigmaMax, sigmaMin },
  })
  if (classification.fullyEffective) return undefined
  return {
    id: 'gb50429-2007.5.2.1',
    label: '受压板件全截面有效（5.2.1）',
    provision: 'GB 50429-2007 5.2.1 / 表 5.2.1-1、表 5.2.1-2',
    mandatory: [],
    status: 'skipped',
    dc: null,
    inputs: {
      combination,
      epsilon: classification.epsilon,
      plates: classification.plates,
      sigmaMax,
      sigmaMin,
      f02: member.strength.f02,
    },
    reason:
      classification.reason ??
      '受压板件不满足表 5.2.1-1 全截面有效限值，且首版未实现 5.2.3 有效厚度法；已跳过该站/组合。',
  }
}

/** 轴心受拉强度（7.1.1）。 */
function axialTensionStrength(context: CheckContext): AluminumCheckResult {
  const { member, forces, combination } = context
  return makeResult({
    id: 'gb50429-2007.7.1.1',
    label: '轴心受拉强度',
    provision: 'GB 50429-2007 7.1.1',
    mandatory: MANDATORY,
    demand: forces.N / member.section.A,
    capacity: member.strength.f,
    dcLimit: member.dcLimit,
    inputs: {
      combination,
      N: forces.N,
      A: member.section.A,
      Aen: member.section.A,
      f: member.strength.f,
      formula: 'N/Aen ≤ f',
      netSectionNote:
        '首版按毛截面 Aen=A（不模拟孔洞）；有螺栓孔等净截面削弱时须另行按净截面复核。',
    },
  })
}

/** 轴心受压强度（7.1.2）。 */
function axialCompressionStrength(context: CheckContext): AluminumCheckResult {
  const { member, forces, combination } = context
  return makeResult({
    id: 'gb50429-2007.7.1.2',
    label: '轴心受压强度',
    provision: 'GB 50429-2007 7.1.2',
    mandatory: MANDATORY,
    demand: -forces.N / member.section.A,
    capacity: member.strength.f,
    dcLimit: member.dcLimit,
    inputs: {
      combination,
      N: forces.N,
      A: member.section.A,
      Aen: member.section.A,
      f: member.strength.f,
      formula: 'N/Aen ≤ f',
      netSectionNote: '首版按毛截面 Aen=A；孔洞与有效厚度法未计入。',
    },
  })
}

/** 轴心受压整体稳定（7.2.1，双轴对称 7.2.2）。 */
function axialCompressionStability(context: CheckContext): AluminumCheckResult {
  const { member, forces, combination } = context
  const { phi: phiX, lambdaBar: lambdaBarX } = columnStabilityCoefficient(
    member.lambdaX,
    member.strength.f02,
    member.elasticModulus,
    member.hardening,
  )
  const { phi: phiY, lambdaBar: lambdaBarY } = columnStabilityCoefficient(
    member.lambdaY,
    member.strength.f02,
    member.elasticModulus,
    member.hardening,
  )
  const phi = Math.min(phiX, phiY)
  const axis = phiX <= phiY ? 'x' : 'y'
  return makeResult({
    id: 'gb50429-2007.7.2.1',
    label: '轴心受压整体稳定',
    provision: 'GB 50429-2007 7.2.1 / 7.2.2',
    mandatory: MANDATORY,
    demand: -forces.N / (phi * member.section.A),
    capacity: member.strength.f,
    dcLimit: member.dcLimit,
    inputs: {
      combination,
      N: forces.N,
      A: member.section.A,
      phi,
      governingAxis: axis,
      phiX,
      phiY,
      lambdaX: member.lambdaX,
      lambdaY: member.lambdaY,
      lambdaBarX,
      lambdaBarY,
      hardening: member.hardening,
      alpha: member.hardening === 'weak' ? 0.2 : 0.35,
      lambda0: member.hardening === 'weak' ? 0.15 : 0.1,
      f02: member.strength.f02,
      E: member.elasticModulus,
      etaE: 1,
      etaHz: 1,
      formula: 'N/(φbar·A) ≤ f，φbar=ηe·ηhaz·φ；本构件全截面有效、非焊接，ηe=ηhaz=1',
    },
  })
}

/** 受弯强度（6.1.1）。 */
function flexuralStrength(context: CheckContext): AluminumCheckResult {
  const { member, forces, combination } = context
  const { gammaX, gammaY } = gammaOf(member)
  const demand =
    Math.abs(forces.Mx) / (gammaX * member.section.Wx) +
    Math.abs(forces.My) / (gammaY * member.section.Wy)
  return makeResult({
    id: 'gb50429-2007.6.1.1',
    label: '受弯强度',
    provision: 'GB 50429-2007 6.1.1',
    mandatory: MANDATORY,
    demand,
    capacity: member.strength.f,
    dcLimit: member.dcLimit,
    inputs: {
      combination,
      Mx: forces.Mx,
      My: forces.My,
      Wx: member.section.Wx,
      Wy: member.section.Wy,
      gammaX,
      gammaY,
      f: member.strength.f,
      formula: '|Mx|/(γx·Wenx) + |My|/(γy·Weny) ≤ f',
      sectionModulusNote: '首版按毛截面（Wen=W）；有效厚度法与焊接热影响区未计入。',
    },
  })
}

/** 受弯整体稳定（6.2.2）。 */
function beamOverallStability(context: CheckContext): AluminumCheckResult | undefined {
  const { member, forces, combination } = context
  if (Math.abs(forces.Mx) <= 1e-9) return undefined
  let phiB: number
  let mcr: number
  let lambdaBar: number
  try {
    const stability = beamStabilityFactor({
      closed: member.section.closed,
      hardening: member.hardening,
      wx: member.section.Wx,
      f: member.strength.f,
      iy: member.section.Iy,
      warpingConstant: member.section.warpingConstant,
      torsionConstant: member.section.torsionConstant,
      lateralLength: member.length,
      torsionLength: member.length,
      elasticModulus: member.elasticModulus,
      shearModulus: member.shearModulus,
      beta1: member.beta1,
    })
    phiB = stability.phiB
    mcr = stability.mcr
    lambdaBar = stability.lambdaBar
  } catch (error) {
    return {
      id: 'gb50429-2007.6.2.2',
      label: '受弯整体稳定',
      provision: 'GB 50429-2007 6.2.2 / 附录 C',
      mandatory: MANDATORY,
      status: 'skipped',
      dc: null,
      unit: 'Pa',
      inputs: { combination, Mx: forces.Mx, beta1: member.beta1 },
      reason:
        'φb 算不出来：' +
        (error instanceof Error ? error.message : String(error)) +
        '；6.2.2 无法给出可信 D/C，已跳过。',
    }
  }
  return makeResult({
    id: 'gb50429-2007.6.2.2',
    label: '受弯整体稳定',
    provision: 'GB 50429-2007 6.2.2 / 附录 C',
    mandatory: MANDATORY,
    demand: Math.abs(forces.Mx) / (phiB * member.section.Wx),
    capacity: member.strength.f,
    dcLimit: member.dcLimit,
    inputs: {
      combination,
      Mx: forces.Mx,
      Wex: member.section.Wx,
      phiB,
      lambdaBar,
      Mcr: mcr,
      beta1: member.beta1,
      closed: member.section.closed,
      hardening: member.hardening,
      lateralLength: member.length,
      torsionLength: member.length,
      f: member.strength.f,
      E: member.elasticModulus,
      G: member.shearModulus,
      Iy: member.section.Iy,
      Iw: member.section.warpingConstant,
      It: member.section.torsionConstant,
      formula: '|Mx|/(φb·Wex) ≤ f；闭合截面 φb=1.0',
      supportNote:
        '首版按跨间无侧向支承（ly=lω=构件几何长度）、荷载作用于剪心、β1 缺省 1.0；有侧向支承时请在覆盖项里按表 C-2 给出 β1 或等待后续版本建模侧向支承。',
    },
  })
}

/** 拉弯/压弯强度（8.1.1）。 */
function combinedStrength(context: CheckContext): AluminumCheckResult {
  const { member, forces, combination } = context
  const { gammaX, gammaY } = gammaOf(member)
  const demand =
    Math.abs(forces.N) / member.section.A +
    Math.abs(forces.Mx) / (gammaX * member.section.Wx) +
    Math.abs(forces.My) / (gammaY * member.section.Wy)
  return makeResult({
    id: 'gb50429-2007.8.1.1',
    label: '拉弯/压弯强度',
    provision: 'GB 50429-2007 8.1.1',
    mandatory: MANDATORY,
    demand,
    capacity: member.strength.f,
    dcLimit: member.dcLimit,
    inputs: {
      combination,
      N: forces.N,
      Mx: forces.Mx,
      My: forces.My,
      A: member.section.A,
      Aen: member.section.A,
      Wx: member.section.Wx,
      Wy: member.section.Wy,
      gammaX,
      gammaY,
      f: member.strength.f,
      formula: '|N|/Aen + |Mx|/(γx·Wenx) + |My|/(γy·Weny) ≤ f',
      netSectionNote: '首版按毛截面（Aen=A、Wen=W）；孔洞与有效厚度法未计入。',
    },
  })
}

/** 取两主轴稳定系数。 */
function stabilityPair(member: CheckMember): {
  readonly phiX: number
  readonly phiY: number
  readonly lambdaBarX: number
  readonly lambdaBarY: number
} {
  const x = columnStabilityCoefficient(member.lambdaX, member.strength.f02, member.elasticModulus, member.hardening)
  const y = columnStabilityCoefficient(member.lambdaY, member.strength.f02, member.elasticModulus, member.hardening)
  return { phiX: x.phi, phiY: y.phi, lambdaBarX: x.lambdaBar, lambdaBarY: y.lambdaBar }
}

/** 8.2.1-1 平面内稳定（可绕 x 或 y）。 */
function inPlaneStability(
  context: CheckContext,
  axis: 'x' | 'y',
  phi: number,
  lambda: number,
  l0: number,
): AluminumCheckResult {
  const { member, forces, combination } = context
  const { gammaX, gammaY } = gammaOf(member)
  const Nc = -forces.N
  const moment = axis === 'x' ? Math.abs(forces.Mx) : Math.abs(forces.My)
  const W = axis === 'x' ? member.section.Wx : member.section.Wy
  const gamma = axis === 'x' ? gammaX : gammaY
  const betaM = axis === 'x' ? context.beta.mx : context.beta.my
  const eta1 = eta1Of(member.hardening)
  const euler = eulerParameter(lambda, member.elasticModulus, member.section.A)
  const denominator = 1 - (eta1 * Nc) / euler
  const inputs = {
    combination,
    N: forces.N,
    M: moment,
    axis: axis === 'x' ? '强轴 x' : '弱轴 y',
    lambda,
    l0,
    phi,
    NEuler: euler,
    eta1,
    denominator,
    betaM,
    gamma,
    W,
    f: member.strength.f,
    formula: 'N/(φbar·A) + βm·M/[γ·W·(1−η1·N/N\'E)] ≤ f',
    hardening: member.hardening,
  }
  if (!(denominator > 0)) {
    return {
      id: 'gb50429-2007.8.2.1-1',
      label: `压弯平面内稳定（${axis === 'x' ? '强轴' : '弱轴'}）`,
      provision: 'GB 50429-2007 8.2.1-1',
      mandatory: MANDATORY,
      status: 'fail',
      dc: Number.MAX_VALUE,
      demand: Number.NaN,
      unit: 'Pa',
      inputs,
      reason:
        `N=${Nc.toFixed(1)} N 过大，1−η1·N/N'E ≤ 0（η1=${eta1}，N'E=${euler.toFixed(1)} N）：` +
        '8.2.1-1 公式分母不适用，按不稳定处理（D/C=∞）。',
    }
  }
  const demand = Nc / (phi * member.section.A) + (betaM * moment) / (gamma * W * denominator)
  return makeResult({
    id: 'gb50429-2007.8.2.1-1',
    label: `压弯平面内稳定（${axis === 'x' ? '强轴' : '弱轴'}）`,
    provision: 'GB 50429-2007 8.2.1-1',
    mandatory: MANDATORY,
    demand,
    capacity: member.strength.f,
    dcLimit: member.dcLimit,
    inputs,
  })
}

/** 8.2.1-3 平面外稳定（绕强轴 Mx）。 */
function outOfPlaneStability(
  context: CheckContext,
  phiY: number,
  lambdaBarY: number,
): AluminumCheckResult {
  const { member, forces, combination } = context
  const Nc = -forces.N
  const eta = sectionInfluenceEta(member.section.closed)
  let phiB = 1
  let mcr = Number.POSITIVE_INFINITY
  let lambdaBar = 0
  if (!member.section.closed) {
    try {
      const stability = beamStabilityFactor({
        closed: false,
        hardening: member.hardening,
        wx: member.section.Wx,
        f: member.strength.f,
        iy: member.section.Iy,
        warpingConstant: member.section.warpingConstant,
        torsionConstant: member.section.torsionConstant,
        lateralLength: member.length,
        torsionLength: member.length,
        elasticModulus: member.elasticModulus,
        shearModulus: member.shearModulus,
        beta1: member.beta1,
      })
      phiB = stability.phiB
      mcr = stability.mcr
      lambdaBar = stability.lambdaBar
    } catch (error) {
      return {
        id: 'gb50429-2007.8.2.1-3',
        label: '压弯平面外稳定（绕强轴）',
        provision: 'GB 50429-2007 8.2.1-3',
        mandatory: MANDATORY,
        status: 'skipped',
        dc: null,
        unit: 'Pa',
        inputs: { combination, Mx: forces.Mx, N: forces.N },
        reason:
          'φb 算不出来：' +
          (error instanceof Error ? error.message : String(error)) +
          '；8.2.1-3 无法给出可信 D/C，已跳过。',
      }
    }
  }
  const demand = Nc / (phiY * member.section.A) + (eta * Math.abs(forces.Mx)) / (phiB * member.section.Wx)
  return makeResult({
    id: 'gb50429-2007.8.2.1-3',
    label: '压弯平面外稳定（绕强轴）',
    provision: 'GB 50429-2007 8.2.1-3',
    mandatory: MANDATORY,
    demand,
    capacity: member.strength.f,
    dcLimit: member.dcLimit,
    inputs: {
      combination,
      N: forces.N,
      Mx: forces.Mx,
      phiY,
      lambdaBarY,
      phiB,
      Mcr: mcr,
      lambdaBar,
      eta,
      sectionClosed: member.section.closed,
      f: member.strength.f,
      formula: 'N/(φbar_y·A) + η·|Mx|/(φb·Wex) ≤ f；闭口截面 φb=1.0',
      supportNote:
        '首版按跨间无侧向支承（ly=lω=构件几何长度）、荷载作用于剪心、β1 缺省 1.0；未模拟跨间侧向支承。',
    },
  })
}

/** 8.2.2 双向压弯整体稳定（仅闭合截面；H 形由调用方显式跳过）。 */
function biaxialStability(
  context: CheckContext,
  phiX: number,
  phiY: number,
  lambdaBarX: number,
  lambdaBarY: number,
): AluminumCheckResult[] {
  const { member, forces, combination } = context
  const { gammaX, gammaY } = gammaOf(member)
  const Nc = -forces.N
  const eta1 = eta1Of(member.hardening)
  const eta = sectionInfluenceEta(member.section.closed)
  const eulerX = eulerParameter(member.lambdaX, member.elasticModulus, member.section.A)
  const eulerY = eulerParameter(member.lambdaY, member.elasticModulus, member.section.A)
  const denomX = 1 - (eta1 * Nc) / eulerX
  const denomY = 1 - (eta1 * Nc) / eulerY
  const commonInputs = {
    combination,
    N: forces.N,
    Mx: forces.Mx,
    My: forces.My,
    lambdaX: member.lambdaX,
    lambdaY: member.lambdaY,
    lambdaBarX,
    lambdaBarY,
    phiX,
    phiY,
    phiBx: 1,
    phiBy: 1,
    eta,
    eta1,
    eulerX,
    eulerY,
    denomX,
    denomY,
    betaMx: context.beta.mx,
    betaMy: context.beta.my,
    gammaX,
    gammaY,
    Wx: member.section.Wx,
    Wy: member.section.Wy,
    f: member.strength.f,
    sectionClosed: member.section.closed,
    formula1: 'N/(φx·A) + βmx·|Mx|/[γx·Wx·(1−η1·N/N\'Ex)] + η·βmy·|My|/(φby·Wy) ≤ f',
    formula2: 'N/(φy·A) + η·βmx·|Mx|/(φbx·Wx) + βmy·|My|/[γy·Wy·(1−η1·N/N\'Ey)] ≤ f',
    note: '本构件为闭合截面，按 8.2.2 取 φbx=φby=1.0。',
  }
  if (!(denomX > 0) || !(denomY > 0)) {
    return [
      {
        id: 'gb50429-2007.8.2.2',
        label: '双向压弯整体稳定',
        provision: 'GB 50429-2007 8.2.2-1 / -2',
        mandatory: MANDATORY,
        status: 'fail',
        dc: Number.MAX_VALUE,
        unit: 'Pa',
        inputs: commonInputs,
        reason:
          `1−η1·N/N'Ex 或 1−η1·N/N'Ey ≤ 0（N'Ex=${eulerX.toFixed(1)} N，N'Ey=${eulerY.toFixed(1)} N）：` +
          '8.2.2 的分母不适用，按不稳定处理（D/C=∞）。',
      },
    ]
  }
  const demand1 =
    Nc / (phiX * member.section.A) +
    (context.beta.mx * Math.abs(forces.Mx)) / (gammaX * member.section.Wx * denomX) +
    (eta * context.beta.my * Math.abs(forces.My)) / (1 * member.section.Wy)
  const demand2 =
    Nc / (phiY * member.section.A) +
    (eta * context.beta.mx * Math.abs(forces.Mx)) / (1 * member.section.Wx) +
    (context.beta.my * Math.abs(forces.My)) / (gammaY * member.section.Wy * denomY)
  return [
    makeResult({
      id: 'gb50429-2007.8.2.2-1',
      label: '双向压弯整体稳定（式 8.2.2-1）',
      provision: 'GB 50429-2007 8.2.2-1',
      mandatory: MANDATORY,
      demand: demand1,
      capacity: member.strength.f,
      dcLimit: member.dcLimit,
      inputs: commonInputs,
    }),
    makeResult({
      id: 'gb50429-2007.8.2.2-2',
      label: '双向压弯整体稳定（式 8.2.2-2）',
      provision: 'GB 50429-2007 8.2.2-2',
      mandatory: MANDATORY,
      demand: demand2,
      capacity: member.strength.f,
      dcLimit: member.dcLimit,
      inputs: commonInputs,
    }),
  ]
}

function isMomentNegligible(value: number): boolean {
  return Math.abs(value) <= 1e-9
}

/** 把一条站的全部适用判据跑一遍（顺序即结果表与报告顺序）。 */
export function runChecksForStation(context: CheckContext): AluminumCheckResult[] {
  const { member, forces } = context
  if (member.section.sectionForm !== 'doubly-symmetric') {
    return [
      {
        id: 'gb50429-2007.section-form-unsupported',
        label: '截面形式（单轴对称 / 斜主轴）',
        provision: 'GB 50429-2007 5.2.1',
        mandatory: MANDATORY,
        status: 'skipped',
        dc: null,
        inputs: {
          combination: context.combination,
          sectionForm: member.section.sectionForm,
          label: member.section.label,
        },
        reason:
          `截面「${member.section.label}」为` +
          (member.section.sectionForm === 'single-symmetric' ? '单轴对称' : '无对称轴（斜主轴）') +
          '截面：GB 50429-2007 首版的稳定 / 板件有效宽度公式只对双轴对称截面实现，' +
          '已显式跳过该站判据（几何特性仍按真实几何计算，不会用上翼缘冒充全截面）。',
      },
    ]
  }
  const plate = plateCheck(context)
  if (plate !== undefined) return [plate]

  const results: AluminumCheckResult[] = []
  const hasMx = !isMomentNegligible(forces.Mx)
  const hasMy = !isMomentNegligible(forces.My)
  const hasMoment = hasMx || hasMy

  if (forces.N > 0) {
    results.push(axialTensionStrength(context))
    if (hasMoment) results.push(combinedStrength(context))
  } else if (forces.N < 0) {
    const { phiX, phiY, lambdaBarX, lambdaBarY } = stabilityPair(member)
    results.push(axialCompressionStrength(context))
    results.push(axialCompressionStability(context))
    if (hasMoment) {
      results.push(combinedStrength(context))
      if (hasMx && hasMy) {
        if (member.section.closed) {
          results.push(...biaxialStability(context, phiX, phiY, lambdaBarX, lambdaBarY))
        } else {
          results.push({
            id: 'gb50429-2007.8.2.2',
            label: '双向压弯整体稳定（H 形）',
            provision: 'GB 50429-2007 8.2.2',
            mandatory: MANDATORY,
            status: 'skipped',
            dc: null,
            unit: 'Pa',
            inputs: { combination: context.combination, N: forces.N, Mx: forces.Mx, My: forces.My },
            reason:
              'H 形双轴对称截面双向压弯应按 8.2.2-1/-2 计算，其中 φby 按附录 C 确定；' +
              '附录 C 的 Mcr/φb 公式只针对绕强轴弯曲，未给出绕弱轴 φby。首版不向外推，' +
              '已显式跳过该双向稳定判据（强度、轴压稳定与单向 8.2.1 仍按实际存在的分量另计）。' +
              '请拆分为单向压弯，或改用闭合截面，或等后续版本实现。',
          })
        }
      } else if (hasMx) {
        results.push(inPlaneStability(context, 'x', phiX, member.lambdaX, member.L0x))
        results.push(outOfPlaneStability(context, phiY, lambdaBarY))
      } else if (hasMy) {
        results.push(inPlaneStability(context, 'y', phiY, member.lambdaY, member.L0y))
      }
    }
  } else {
    // N≈0：受弯构件
    results.push(flexuralStrength(context))
    if (hasMx) {
      const stability = beamOverallStability(context)
      if (stability !== undefined) results.push(stability)
    }
  }
  return results
}

/** 由端弯矩自动算 βmx/βmy（8.2.1-2）；覆盖值优先。 */
export function momentFactorsOf(options: {
  readonly mxi: number
  readonly mxj: number
  readonly myi: number
  readonly myj: number
  readonly betaMx: number | null
  readonly betaMy: number | null
  readonly hasSpanLoad: boolean
}): MomentFactorSet {
  const bigger = (a: number, b: number): readonly [number, number] =>
    Math.abs(a) >= Math.abs(b) ? [a, b] : [b, a]
  const [m1x, m2x] = bigger(options.mxi, options.mxj)
  const [m1y, m2y] = bigger(options.myi, options.myj)
  const autoMx = options.hasSpanLoad ? spanLoadMomentFactor() : equivalentMomentFactor(m1x, m2x)
  const autoMy = options.hasSpanLoad ? spanLoadMomentFactor() : equivalentMomentFactor(m1y, m2y)
  const mx = options.betaMx ?? autoMx
  const my = options.betaMy ?? autoMy
  const source =
    options.betaMx !== null || options.betaMy !== null
      ? '用户覆盖 βmx/βmy 优先，其余按 8.2.1-2 自动'
      : options.hasSpanLoad
        ? '无端弯矩但有跨间横向荷载，按 8.2.1-2 1) c 取 βm=1.0'
        : '按端弯矩自动（8.2.1-2 1) a：βm=0.65+0.35·M2/M1）'
  return { mx, my, source }
}
