/**
 * 钢框架压弯 / 拉弯验算 —— **GB 50017-2017 第 8 章**。
 *
 * ## 首版实现的判据（每条都可单测、带条文与适用条件）
 *
 * | 判据 | 条文 | 适用 |
 * |---|---|---|
 * | 拉弯/压弯截面强度（非圆管） | 8.1.1-1 | 任意双轴对称截面 |
 * | 拉弯/压弯截面强度（圆管） | 8.1.1-2 | 圆管 |
 * | 压弯平面内稳定 | 8.2.1-1 | H/箱形/圆管单向压弯 |
 * | 压弯平面外稳定 | 8.2.1-3 | H/箱形/圆管单向压弯 |
 * | 双向压弯稳定 | 8.2.5-1 / -2 | 双轴对称 H/箱形 |
 * | 轴压局部稳定（构造） | 7.3.1 | 弯矩很小的轴压构件 |
 * | 抗震宽厚比构造 | GB 50011-2010 8.3.2 / JGJ 99-2015 7.4.1 | 抗震等级 ≠ 非抗震 |
 * | 高层柱长细比 | JGJ 99-2015 7.3.9 | `highRise` 且为柱 |
 * | 层间位移（体系） | JGJ 99-2015 / GB 55002-2021 表 4.0.9 | **首版不验算，显式 skipped** |
 *
 * ## 不适用（显式拒绝，不静默降级）
 *
 *  - 节点 / 连接（焊缝、螺栓、节点板、节点域）；
 *  - 抗剪 / 抗扭 / 疲劳 / 冷弯 / 直接分析法二阶 / 性能化设计；
 *  - 单轴对称截面（8.2.1-4 补充验算）、斜主轴截面、变截面；
 *  - S5 薄壁截面（8.4.2 有效截面法）；
 *  - 圆管双向压弯（8.2.4 回归公式）。
 *
 * 这些在 `design.ts` 的构件入口或对应判据里给可操作原因，**不做近似替代**。
 *
 * ## 符号
 *
 * 端力 → 截面内力的口径抄 `bio-struct-analysis/src/stress.ts`：
 * `N = −local[0]`（拉为正）、`Mx`（强轴）= `My_local`、`My`（弱轴）= `Mz_local`。
 * 本文件只接收已换算好的 N/Mx/My（N 拉为正），不再碰端力下标。
 */

import type { DesignSectionGeometry } from './sections.ts'
import type { SteelStrength } from './materials.ts'
import type { DesignSectionShape, SectionClass, SeismicGrade, StabilityCurve } from './types.ts'
import type { SteelCheckResult } from './types.ts'
import {
  eulerParameter,
  equivalentMomentFactor,
  gammaREFor,
  phiBOf,
  spanLoadMomentFactor,
  stabilityCoefficient,
} from './stability.ts'

/** 构件角色：柱（竖向压弯）或梁（其余）。 */
export type MemberRole = 'column' | 'beam'

/** 一条判据的输入（与 UI/报告无关的纯数据）。 */
export interface CheckMember {
  readonly memberId: number
  readonly name: string
  readonly role: MemberRole
  readonly shape: DesignSectionShape
  readonly section: DesignSectionGeometry
  readonly grade: string
  readonly strength: SteelStrength
  readonly elasticModulus: number
  readonly sectionClass: SectionClass
  readonly curveX: StabilityCurve
  readonly curveY: StabilityCurve
  readonly Kx: number
  readonly Ky: number
  /** 计算长度（m）。 */
  readonly L0x: number
  readonly L0y: number
  readonly lambdaX: number
  readonly lambdaY: number
  readonly Cb: number
  /** 覆盖的 βmx/βmy/βt；null = 自动。 */
  readonly betaMx: number | null
  readonly betaMy: number | null
  readonly betaT: number | null
  readonly seismicGrade: SeismicGrade
  readonly dcLimit: number
  readonly highRise: boolean
  /** 构件几何长度（m），JGJ 99 长细比/宽厚比用。 */
  readonly length: number
}

/** 自动等效弯矩系数的结果（写进 inputs，报告可复算）。 */
export interface MomentFactorSet {
  readonly mx: number
  readonly my: number
  readonly tx: number
  readonly ty: number
  /** 自动来源说明（覆盖值会写 `user`）。 */
  readonly source: string
}

/** 一组截面内力。 */
export interface StationForces {
  /** 距 i 端（m）。 */
  readonly station: number
  /** 0–1。 */
  readonly ratio: number
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vy: number
  readonly Vz: number
}

/** 一条判据的上下文。 */
export interface CheckContext {
  readonly member: CheckMember
  readonly forces: StationForces
  readonly beta: MomentFactorSet
  readonly combination: string
  readonly seismic: boolean
  readonly considerSeismic: boolean
  /** 该组合是否按均布线荷载处理（仅用于 βmx 的 8.2.1-7 分支）。 */
  readonly spanLoadKind: 'none' | 'uniform'
}

/**
 * 判据的量纲（P340）：按条文号归类，避免十几处 `makeResult` 各写一遍。
 *
 *  - 8.1.1 / 8.2.x：应力（Pa），界面按当前单位系统换算；
 *  - 7.3.1 / 8.3.2 / 7.3.9 / 5.5.1：宽厚比、长细比、位移角，无量纲（`1`）。
 *
 * 未知条文返回 `undefined`：界面显示 `—`，不猜一个单位。
 */
function unitOfCheck(id: string): string | undefined {
  if (id.startsWith('gb50017-2017.8.1.') || id.startsWith('gb50017-2017.8.2.')) return 'Pa'
  if (id.startsWith('gb50017-2017.7.3.1')) return '1'
  if (id.startsWith('gb50011-2010.8.3.2')) return '1'
  if (id.startsWith('jgj99-2015.7.3.9')) return '1'
  if (id.startsWith('gb50011-2010.5.5.1')) return '1'
  return undefined
}

/**
 * 判据结果工厂：统一处理 D/C 限值与状态。
 */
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
  /**
   * 承载力 ≤ 0 时的处置：缺省 `skip`（公式失效、无法给出有意义 D/C）。
   *
   * 抗震构造宽厚比必须传 `fail`：限值 `(β − η·ρ)·εk ≤ 0` 不是"算不出来"，
   * 而是**这条构造要求已经无法满足**（轴压比超出公式适用范围）。跳过会让
   * 一条构造强条静默消失，构件看起来仍然通过。
   */
  readonly capacityNonPositive?: 'skip' | 'fail'
  /** `capacity ≤ 0` 转 fail 时的可操作原因（不传则用通用文案）。 */
  readonly reasonWhenCapacityNonPositive?: string
}): SteelCheckResult {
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
        // 有限的大数而不是 Infinity：Infinity 经 JSON 会变成 null，界面/报告
        // 会把"明确不满足"退化成"没有 D/C"，这里必须保住它参与控制项比较。
        dc: Number.MAX_VALUE,
        demand,
        capacity,
        ...unitField,
        inputs: options.inputs,
        reason:
          options.reasonWhenCapacityNonPositive ??
          `承载力 ${String(capacity)} ≤ 0：规范限值已无法满足，判 fail 而不是跳过。`,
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
          (dcLimit < 1 ? `（规范限值 1.0，用户 D/C 限值更严）` : ''),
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

/** 强度验算（拉弯；N ≥ 0）。 */
export function strengthCheck(context: CheckContext): SteelCheckResult {
  const { member, forces, combination, seismic, considerSeismic } = context
  const gamma = gammaREFor('strength', considerSeismic, seismic)
  const strength = member.strength
  const capacity = strength.f / gamma.gammaRE
  if (member.shape === 'ring') {
    const gammaM = member.sectionClass === 'S1' || member.sectionClass === 'S2' || member.sectionClass === 'S3'
      ? 1.15
      : 1
    const stress =
      forces.N / member.section.A +
      Math.hypot(forces.Mx, forces.My) / (gammaM * member.section.Wx)
    return makeResult({
      id: 'gb50017-2017.8.1.1-2',
      label: '拉弯/压弯截面强度（圆管）',
      provision: 'GB 50017-2017 8.1.1-2',
      mandatory: ['GB 55006-2021 4.1.5', 'GB 55002-2021 4.0.5'],
      demand: stress,
      capacity,
      dcLimit: member.dcLimit,
      inputs: {
        combination,
        N: forces.N,
        Mx: forces.Mx,
        My: forces.My,
        A: member.section.A,
        W: member.section.Wx,
        gammaM,
        f: strength.f,
        gammaRE: gamma.gammaRE,
        gammaREBasis: gamma.basis,
        sectionClass: member.sectionClass,
        formula: 'N/An + √(Mx²+My²)/(γm·Wn)',
        netSectionNote: '首版按毛截面（An=A、Wn=W）；有螺栓孔削弱时须按净截面复核（GB 55006-2021 4.1.5）',
      },
    })
  }
  const gammaX =
    member.sectionClass === 'S1' || member.sectionClass === 'S2' || member.sectionClass === 'S3' ? 1.05 : 1
  const gammaY =
    member.sectionClass === 'S1' || member.sectionClass === 'S2' || member.sectionClass === 'S3' ? 1.2 : 1
  const stress =
    forces.N / member.section.A +
    Math.abs(forces.Mx) / (gammaX * member.section.Wx) +
    Math.abs(forces.My) / (gammaY * member.section.Wy)
  return makeResult({
    id: 'gb50017-2017.8.1.1-1',
    label: '拉弯/压弯截面强度',
    provision: 'GB 50017-2017 8.1.1-1',
    mandatory: ['GB 55006-2021 4.1.5', 'GB 55002-2021 4.0.5'],
    demand: stress,
    capacity,
    dcLimit: member.dcLimit,
    inputs: {
      combination,
      N: forces.N,
      Mx: forces.Mx,
      My: forces.My,
      A: member.section.A,
      Wx: member.section.Wx,
      Wy: member.section.Wy,
      gammaX,
      gammaY,
      f: strength.f,
      gammaRE: gamma.gammaRE,
      gammaREBasis: gamma.basis,
      sectionClass: member.sectionClass,
      formula: 'N/An ± Mx/(γx·Wnx) ± My/(γy·Wny)',
      netSectionNote: '首版按毛截面（An=A、Wn=W）；有螺栓孔削弱时须按净截面复核（GB 55006-2021 4.1.5）',
    },
  })
}

/** 压弯平面内/外稳定（8.2.1）。返回一条或两条。 */
function circularCompressionBendingChecks(context: CheckContext): SteelCheckResult[] {
  const { member, forces, combination, seismic, considerSeismic } = context
  const gamma = gammaREFor('stability', considerSeismic, seismic)
  const strength = member.strength
  const Nc = -forces.N
  if (Nc <= 0) return []
  const biaxial = Math.abs(forces.Mx) > 1e-9 && Math.abs(forces.My) > 1e-9
  if (biaxial) {
    return [
      {
        id: 'gb50017-2017.8.2.4',
        label: '圆管双向压弯整体稳定',
        provision: 'GB 50017-2017 8.2.4',
        mandatory: ['GB 55006-2021 4.1.6'],
        status: 'skipped',
        dc: null,
        inputs: { combination, N: forces.N, Mx: forces.Mx, My: forces.My },
        reason:
          '圆管双向压弯应按 GB 50017-2017 8.2.4 的回归公式（M = max(√(MxA²+MyA²), √(MxB²+MyB²)) 等），' +
          '首版未实现该条文；已显式跳过，不按单向公式近似（那样会低估双向弯矩）。' +
          '请拆分为单向压弯，或等后续版本实现 8.2.4。',
      },
    ]
  }
  const useX = Math.abs(forces.Mx) >= Math.abs(forces.My)
  const moment = useX ? forces.Mx : forces.My
  const phiCurve = useX ? member.curveX : member.curveY
  const lambda = useX ? member.lambdaX : member.lambdaY
  const l0 = useX ? member.L0x : member.L0y
  const phi = stabilityCoefficient(lambda, strength.fy, member.elasticModulus, phiCurve)
  const euler = eulerParameter(lambda, member.elasticModulus, member.section.A)
  const gammaM =
    member.sectionClass === 'S1' || member.sectionClass === 'S2' || member.sectionClass === 'S3' ? 1.15 : 1
  const betaM = useX ? context.beta.mx : context.beta.my
  const betaT = context.beta.tx
  const outPhi = stabilityCoefficient(
    useX ? member.lambdaY : member.lambdaX,
    strength.fy,
    member.elasticModulus,
    useX ? member.curveY : member.curveX,
  )
  const denominator = 1 - 0.8 * (Nc / euler)
  const inputs = {
    combination,
    N: forces.N,
    M: moment,
    axis: useX ? '强轴 x' : '弱轴 y',
    lambda,
    l0,
    phi: phi.phi,
    lambdaN: phi.lambdaN,
    curve: phiCurve,
    NEuler: euler,
    denominator,
    betaM,
    betaT,
    gammaM,
    W: member.section.Wx,
    f: strength.f,
    gammaRE: gamma.gammaRE,
    gammaREBasis: gamma.basis,
    formulaIn: 'N/(φ·A·f) + βm·M/[γm·W·(1−0.8N/N\'E)·f] ≤ 1',
    formulaOut: 'N/(φy·A·f) + η·βt·M/(φb·W1·f) ≤ 1（φb=1.0，η=0.7）',
  }
  if (!(denominator > 0)) {
    return [
      {
        id: 'gb50017-2017.8.2.1-1',
        label: '压弯平面内稳定（圆管）',
        provision: 'GB 50017-2017 8.2.1-1',
        mandatory: ['GB 55006-2021 4.1.6'],
        status: 'fail',
        dc: Number.POSITIVE_INFINITY,
        inputs,
        reason:
          `N=${Nc.toFixed(1)} N ≥ 1.25·N'Ex（N'Ex=${euler.toFixed(1)} N）：` +
          '1−0.8N/N\'Ex ≤ 0，8.2.1-1 已不适用；弹性临界力被超过，按不稳定处理（D/C=∞）。',
      },
    ]
  }
  const inPlane =
    Nc / (phi.phi * member.section.A) + (betaM * Math.abs(moment)) / (gammaM * member.section.Wx * denominator)
  const outOfPlane =
    Nc / (outPhi.phi * member.section.A) +
    (0.7 * betaT * Math.abs(moment)) / (1 * member.section.Wx)
  return [
    makeResult({
      id: 'gb50017-2017.8.2.1-1',
      label: '压弯平面内稳定（圆管）',
      provision: 'GB 50017-2017 8.2.1-1',
      mandatory: ['GB 55006-2021 4.1.6', 'GB 55002-2021 4.0.5'],
      demand: inPlane,
      capacity: strength.f / gamma.gammaRE,
      dcLimit: member.dcLimit,
      inputs,
    }),
    makeResult({
      id: 'gb50017-2017.8.2.1-3',
      label: '压弯平面外稳定（圆管）',
      provision: 'GB 50017-2017 8.2.1-3',
      mandatory: ['GB 55006-2021 4.1.6', 'GB 55002-2021 4.0.5'],
      demand: outOfPlane,
      capacity: strength.f / gamma.gammaRE,
      dcLimit: member.dcLimit,
      inputs,
    }),
  ]
}

/** H/箱形压弯：8.2.5-1 / -2（双向；单向时另一项为 0）。 */
function biaxialCompressionBendingChecks(context: CheckContext): SteelCheckResult[] {
  const { member, forces, combination, seismic, considerSeismic } = context
  const gamma = gammaREFor('stability', considerSeismic, seismic)
  const strength = member.strength
  const Nc = -forces.N
  if (Nc <= 0) return []
  const phiX = stabilityCoefficient(member.lambdaX, strength.fy, member.elasticModulus, member.curveX)
  const phiY = stabilityCoefficient(member.lambdaY, strength.fy, member.elasticModulus, member.curveY)
  const eulerX = eulerParameter(member.lambdaX, member.elasticModulus, member.section.A)
  const eulerY = eulerParameter(member.lambdaY, member.elasticModulus, member.section.A)
  const gammaX =
    member.sectionClass === 'S1' || member.sectionClass === 'S2' || member.sectionClass === 'S3' ? 1.05 : 1
  const gammaY =
    member.sectionClass === 'S1' || member.sectionClass === 'S2' || member.sectionClass === 'S3' ? 1.2 : 1
  let phiB: ReturnType<typeof phiBOf>
  try {
    phiB = phiBOf({
      shape: member.shape,
      lambdaY: member.lambdaY,
      epsilonK: Math.sqrt((235e6) / strength.fy),
      area: member.section.A,
      height: sectionHeight(member.section),
      wx: member.section.Wx,
      flangeThickness: flangeThicknessOf(member.section),
      cb: member.Cb,
    })
  } catch (error) {
    return [
      {
        id: 'gb50017-2017.8.2.5-1',
        label: '双向压弯整体稳定',
        provision: 'GB 50017-2017 8.2.5',
        mandatory: ['GB 55006-2021 4.1.6'],
        status: 'skipped',
        dc: null,
        inputs: { combination },
        reason:
          'φb 算不出来：' + (error instanceof Error ? error.message : String(error)) +
          '；8.2.5 无法给出可信 D/C，已跳过。',
      },
    ]
  }
  const eta = member.shape === 'box' ? 0.7 : 1
  const denominatorX = 1 - 0.8 * (Nc / eulerX)
  const denominatorY = 1 - 0.8 * (Nc / eulerY)
  const commonInputs = {
    combination,
    N: forces.N,
    Mx: forces.Mx,
    My: forces.My,
    lambdaX: member.lambdaX,
    lambdaY: member.lambdaY,
    l0x: member.L0x,
    l0y: member.L0y,
    phiX: phiX.phi,
    phiY: phiY.phi,
    lambdaNX: phiX.lambdaN,
    lambdaNY: phiY.lambdaN,
    curveX: member.curveX,
    curveY: member.curveY,
    NEulerX: eulerX,
    NEulerY: eulerY,
    denominatorX,
    denominatorY,
    phiB: phiB.phiB,
    phiBFormula: phiB.formula,
    phiBCorrection: phiB.correction,
    betaMx: context.beta.mx,
    betaMy: context.beta.my,
    betaTx: context.beta.tx,
    betaTy: context.beta.ty,
    gammaX,
    gammaY,
    eta,
    Wx: member.section.Wx,
    Wy: member.section.Wy,
    f: strength.f,
    gammaRE: gamma.gammaRE,
    gammaREBasis: gamma.basis,
    sectionClass: member.sectionClass,
    formula1:
      'N/(φx·A·f) + βmx·Mx/[γx·Wx·(1−0.8N/N\'Ex)·f] + η·βty·My/(φby·Wy·f) ≤ 1',
    formula2:
      'N/(φy·A·f) + η·βtx·Mx/(φbx·Wx·f) + βmy·My/[γy·Wy·(1−0.8N/N\'Ey)·f] ≤ 1',
  }
  if (!(denominatorX > 0) || !(denominatorY > 0)) {
    return [
      {
        id: 'gb50017-2017.8.2.5-1',
        label: '双向压弯整体稳定（平面内）',
        provision: 'GB 50017-2017 8.2.5-1',
        mandatory: ['GB 55006-2021 4.1.6'],
        status: 'fail',
        dc: Number.POSITIVE_INFINITY,
        inputs: commonInputs,
        reason:
          `N=${Nc.toFixed(1)} N 已超过 1.25·N'Ex（${(1.25 * eulerX).toFixed(1)} N）或 ` +
          `1.25·N'Ey（${(1.25 * eulerY).toFixed(1)} N）：8.2.5 的分母 ≤ 0，公式不适用，按不稳定处理（D/C=∞）。`,
      },
    ]
  }
  const demand1 =
    Nc / (phiX.phi * member.section.A) +
    (context.beta.mx * Math.abs(forces.Mx)) / (gammaX * member.section.Wx * denominatorX) +
    (eta * context.beta.ty * Math.abs(forces.My)) / (1 * member.section.Wy)
  const demand2 =
    Nc / (phiY.phi * member.section.A) +
    (eta * context.beta.tx * Math.abs(forces.Mx)) / (phiB.phiB * member.section.Wx) +
    (context.beta.my * Math.abs(forces.My)) / (gammaY * member.section.Wy * denominatorY)
  return [
    makeResult({
      id: 'gb50017-2017.8.2.5-1',
      label: '双向压弯整体稳定（平面内）',
      provision: 'GB 50017-2017 8.2.5-1',
      mandatory: ['GB 55006-2021 4.1.6', 'GB 55002-2021 4.0.5'],
      demand: demand1,
      capacity: strength.f / gamma.gammaRE,
      dcLimit: member.dcLimit,
      inputs: commonInputs,
    }),
    makeResult({
      id: 'gb50017-2017.8.2.5-2',
      label: '双向压弯整体稳定（平面外）',
      provision: 'GB 50017-2017 8.2.5-2',
      mandatory: ['GB 55006-2021 4.1.6', 'GB 55002-2021 4.0.5'],
      demand: demand2,
      capacity: strength.f / gamma.gammaRE,
      dcLimit: member.dcLimit,
      inputs: commonInputs,
    }),
  ]
}

/** 截面全高（m）：H/箱形取 h；圆管取 d。φb 的 C.0.1-1 需要它。 */
function sectionHeight(section: DesignSectionGeometry): number {
  return section.height
}

/** 受压翼缘厚（m）：H 取翼缘厚；箱形/圆管取壁厚（C.0.1-1 只对 H 使用）。 */
function flangeThicknessOf(section: DesignSectionGeometry): number {
  return section.flangeThickness
}

/** 压弯稳定：按截面形式分派。 */
export function compressionBendingChecks(context: CheckContext): SteelCheckResult[] {
  if (context.forces.N >= 0) return []
  if (context.member.shape === 'ring') return circularCompressionBendingChecks(context)
  return biaxialCompressionBendingChecks(context)
}

/** 轴压局部稳定（GB 50017-2017 7.3.1）：只在弯矩很小时作为构造判据。 */
export function axialLocalStabilityCheck(context: CheckContext): SteelCheckResult | undefined {
  const { member, forces, combination } = context
  if (forces.N >= 0) return undefined
  const bendingStress =
    Math.abs(forces.Mx) / member.section.Wx + Math.abs(forces.My) / member.section.Wy
  const axialStress = -forces.N / member.section.A
  if (axialStress <= 0) return undefined
  // 只在弯曲应力小于轴向应力的 5% 时按「轴压构件」套 7.3.1；否则 8.4.1 的
  // S4 截面要求才是适用条文（压弯构件）。
  if (bendingStress > 0.05 * axialStress) return undefined
  const epsilon = Math.sqrt((235e6) / member.strength.fy)
  const lambda = Math.min(100, Math.max(30, Math.max(member.lambdaX, member.lambdaY)))
  const inputs = {
    combination,
    lambdaForLimit: lambda,
    flangeRatio: member.section.flangeRatio,
    webRatio: member.section.webRatio,
    epsilonK: epsilon,
    formulaHWeb: 'h0/tw ≤ (25 + 0.5λ)·εk',
    formulaHFlange: 'b/t ≤ (10 + 0.1λ)·εk',
    formulaBox: 'b/t ≤ 40·εk',
  }
  if (member.shape === 'ring') {
    return {
      id: 'gb50017-2017.7.3.1',
      label: '轴压局部稳定（圆管）',
      provision: 'GB 50017-2017 7.3.1',
      mandatory: ['GB 55006-2021 4.1.1'],
      status: 'skipped',
      dc: null,
      inputs,
      reason:
        'GB 50017-2017 7.3.1 的局部稳定限值只给出 H 形、箱形、T 形截面；' +
        '圆管按表 3.5.1 的径厚比 S 级控制（本构件已单独判定），不再套 7.3.1。',
    }
  }
  const flangeLimit = (10 + 0.1 * lambda) * epsilon
  const webLimit = (25 + 0.5 * lambda) * epsilon
  const boxLimit = 40 * epsilon
  let demand: number
  let limit: number
  let ratioName: string
  if (member.shape === 'box') {
    demand = Math.max(member.section.flangeRatio ?? 0, member.section.webRatio ?? 0)
    limit = boxLimit
    ratioName = '箱形壁板 b/t（取翼缘/腹板较大者）'
  } else {
    const flange = member.section.flangeRatio ?? 0
    const web = member.section.webRatio ?? 0
    const flangeDc = flange / flangeLimit
    const webDc = web / webLimit
    demand = flangeDc >= webDc ? flange : web
    limit = flangeDc >= webDc ? flangeLimit : webLimit
    ratioName = flangeDc >= webDc ? 'H 形翼缘 b/t' : 'H 形腹板 h0/tw'
  }
  return makeResult({
    id: 'gb50017-2017.7.3.1',
    label: '轴压局部稳定（构造）',
    provision: 'GB 50017-2017 7.3.1',
    mandatory: ['GB 55006-2021 4.1.1'],
    demand,
    capacity: limit,
    dcLimit: member.dcLimit,
    inputs: { ...inputs, governingRatio: ratioName },
    reasonWhenOver:
      `${ratioName} = ${demand.toFixed(2)} 超过 GB 50017-2017 7.3.1 的限值 ${limit.toFixed(2)}` +
      `（λ 取 ${lambda.toFixed(1)}，εk=${epsilon.toFixed(3)}）。`,
  })
}

/**
 * 翼缘 / 腹板抗震宽厚比：**分别判定**，取控制者写进一条结果。
 *
 * 为什么要分别算而不是先比 `flangeDc >= webDc` 再取：
 *  - 腹板限值 `(β − η·ρ)·εk` 随轴压比 ρ 减小，ρ 足够大时会变成 **0 或负数**；
 *    旧实现把 `web / webLimit` 先算出负数，再与正的 `flangeDc` 比较，
 *    于是"腹板必然不满足"被当成"翼缘控制、腹板通过"静默放行。
 *  - 分别判定后，任一部分超限即 fail；`inputs` 同时保留 `flangeDc`/`webDc`
 *    与两部分各自的超限标记，报告可复核，不是只留一个"控制项"。
 *
 * 限值 ≤ 0 交给 {@link makeResult} 的 `capacityNonPositive: 'fail'`：构造要求
 * 无法满足是 fail，不是 skipped。
 */
function flangeWebSeismicWidthThickness(options: {
  readonly context: CheckContext
  readonly label: string
  readonly flangePart: string
  readonly webPart: string
  readonly flange: number
  readonly web: number
  readonly flangeLimit: number
  readonly webLimit: number
  readonly inputs: Readonly<Record<string, unknown>>
  readonly capacityReason: string
}): SteelCheckResult {
  const { context, flange, web, flangeLimit, webLimit } = options
  const { member } = context
  // 限值 ≤ 0 时 D/C 记为 MAX_VALUE（有限大数）：Infinity 经 JSON 变 null，
  // 会让报告里"明确不满足"退化成"没有 D/C"。
  const flangeDc = flangeLimit > 0 ? flange / flangeLimit : Number.MAX_VALUE
  const webDc = webLimit > 0 ? web / webLimit : Number.MAX_VALUE
  const webGoverns = webDc >= flangeDc
  const governingPart = webGoverns ? options.webPart : options.flangePart
  const demand = webGoverns ? web : flange
  const capacity = webGoverns ? webLimit : flangeLimit
  const flangeOver = flangeDc > member.dcLimit
  const webOver = webDc > member.dcLimit
  const overParts = [flangeOver ? options.flangePart : undefined, webOver ? options.webPart : undefined]
    .filter((part): part is string => part !== undefined)
    .join('、')
  return makeResult({
    id: 'gb50011-2010.8.3.2',
    label: options.label,
    provision: 'GB 50011-2010 8.3.2 / JGJ 99-2015 7.4.1',
    mandatory: ['GB 55002-2021 9.0.3'],
    demand,
    capacity,
    dcLimit: member.dcLimit,
    inputs: {
      ...options.inputs,
      governingRatio: governingPart,
      flangeDc,
      webDc,
      flangeOver,
      webOver,
    },
    reasonWhenOver:
      `${overParts || governingPart} 超过 ${member.seismicGrade} 的限值` +
      '（GB 50011-2010 表 8.3.2 / JGJ 99-2015 表 7.4.1）。',
    capacityNonPositive: 'fail',
    reasonWhenCapacityNonPositive: options.capacityReason,
  })
}

/** 抗震构造宽厚比（GB 50011-2010 8.3.2 / JGJ 99-2015 7.4.1）。 */
export function seismicWidthThicknessCheck(context: CheckContext): SteelCheckResult | undefined {
  const { member, forces, combination } = context
  if (member.seismicGrade === '非抗震') return undefined
  const gradeIndex = (['一级', '二级', '三级', '四级'] as const).indexOf(
    member.seismicGrade as '一级' | '二级' | '三级' | '四级',
  )
  if (gradeIndex < 0) return undefined
  const epsilon = Math.sqrt((235e6) / member.strength.fy)
  const isColumn = member.role === 'column'
  const inputs: Record<string, unknown> = {
    combination,
    seismicGrade: member.seismicGrade,
    epsilonK: epsilon,
    provisionBasis: 'GB 50011-2010 表 8.3.2 / JGJ 99-2015 表 7.4.1',
  }
  if (member.shape === 'ring') {
    const limits = [50, 55, 60, 70] as const
    const limit = limits[gradeIndex]! * epsilon
    const ratio = member.section.diameterRatio ?? 0
    return makeResult({
      id: 'gb50011-2010.8.3.2',
      label: '抗震构造宽厚比（圆管径厚比）',
      provision: 'GB 50011-2010 8.3.2 / JGJ 99-2015 7.4.1',
      mandatory: ['GB 55002-2021 9.0.3'],
      demand: ratio,
      capacity: limit,
      dcLimit: member.dcLimit,
      inputs: { ...inputs, ratio: 'D/t', limit },
      reasonWhenOver:
        `圆管 D/t = ${ratio.toFixed(2)} 超过 ${member.seismicGrade} 的限值 ${limit.toFixed(2)}` +
        '（GB 50011-2010 表 8.3.2 / JGJ 99-2015 表 7.4.1）。',
      capacityNonPositive: 'fail',
      reasonWhenCapacityNonPositive:
        `圆管径厚比限值 ${limit.toFixed(2)} ≤ 0（εk=${epsilon.toFixed(3)}）：` +
        '抗震构造要求已无法满足，按 fail 处理而不是跳过。',
    })
  }
  if (isColumn) {
    const hFlange = [10, 11, 12, 13] as const
    const hWeb = [43, 45, 48, 52] as const
    const boxWall = [33, 36, 38, 40] as const
    if (member.shape === 'h') {
      const flange = member.section.flangeRatio ?? 0
      const web = member.section.webRatio ?? 0
      const flangeLimit = hFlange[gradeIndex]! * epsilon
      const webLimit = hWeb[gradeIndex]! * epsilon
      return flangeWebSeismicWidthThickness({
        context,
        label: '抗震构造宽厚比（H 柱）',
        flangePart: 'H 柱翼缘 b/t',
        webPart: 'H 柱腹板 h0/tw',
        flange,
        web,
        flangeLimit,
        webLimit,
        inputs: {
          ...inputs,
          flangeLimit,
          webLimit,
        },
        capacityReason:
          `H 柱腹板 h0/tw 的限值 ${webLimit.toFixed(2)} ≤ 0（εk=${epsilon.toFixed(3)}）：` +
          '抗震构造宽厚比公式给不出正限值，按不满足处理（fail），不是跳过。',
      })
    }
    const flange = member.section.flangeRatio ?? 0
    const web = member.section.webRatio ?? 0
    const demand = Math.max(flange, web)
    const limit = boxWall[gradeIndex]! * epsilon
    return makeResult({
      id: 'gb50011-2010.8.3.2',
      label: '抗震构造宽厚比（箱形柱壁板）',
      provision: 'GB 50011-2010 8.3.2 / JGJ 99-2015 7.4.1',
      mandatory: ['GB 55002-2021 9.0.3'],
      demand,
      capacity: limit,
      dcLimit: member.dcLimit,
      inputs: { ...inputs, ratio: '箱形柱壁板 b/t（取翼缘/腹板较大者）', limit, flangeRatio: flange, webRatio: web },
      reasonWhenOver: `箱形柱壁板 b/t = ${demand.toFixed(2)} 超过限值 ${limit.toFixed(2)}。`,
      capacityNonPositive: 'fail',
      reasonWhenCapacityNonPositive:
        `箱形柱壁板限值 ${limit.toFixed(2)} ≤ 0（εk=${epsilon.toFixed(3)}）：` +
        '抗震构造要求已无法满足，按 fail 处理而不是跳过。',
    })
  }
  // 梁
  const rho = Math.max(0, -forces.N / (member.section.A * member.strength.f))
  const webFactors: readonly (readonly [number, number])[] = [
    [72, 120],
    [72, 100],
    [80, 110],
    [85, 120],
  ]
  const [base, coefficient] = webFactors[gradeIndex]!
  const webLimit = (base - coefficient * rho) * epsilon
  const web = member.section.webRatio ?? 0
  if (member.shape === 'h') {
    const flange = member.section.flangeRatio ?? 0
    const flangeLimit = [9, 9, 10, 11][gradeIndex]! * epsilon
    return flangeWebSeismicWidthThickness({
      context,
      label: '抗震构造宽厚比（H 梁）',
      flangePart: 'H 梁翼缘 b/t',
      webPart: 'H 梁腹板 h0/tw',
      flange,
      web,
      flangeLimit,
      webLimit,
      inputs: {
        ...inputs,
        axialRatioRho: rho,
        axialRatioLimit: `${base} − ${coefficient}·ρ`,
        flangeLimit,
        webLimit,
      },
      capacityReason:
        `H 梁腹板 h0/tw 的限值 (${base} − ${coefficient}·ρ)·εk = ${webLimit.toFixed(2)} ≤ 0` +
        `（ρ=${rho.toFixed(4)}，εk=${epsilon.toFixed(3)}）：` +
        '轴压比已超出 GB 50011-2010 表 8.3.2 公式的适用范围，抗震构造宽厚比无法满足，' +
        '按 fail 处理（不是跳过）。请减小轴压比或改用更有利的截面。',
    })
  }
  const boxFlange = [30, 30, 32, 36][gradeIndex]! * epsilon
  const flange = member.section.flangeRatio ?? 0
  return flangeWebSeismicWidthThickness({
    context,
    label: '抗震构造宽厚比（箱形梁）',
    flangePart: '箱形梁翼缘 b/t',
    webPart: '箱形梁腹板 h0/tw',
    flange,
    web,
    flangeLimit: boxFlange,
    webLimit,
    inputs: {
      ...inputs,
      axialRatioRho: rho,
      axialRatioLimit: `${base} − ${coefficient}·ρ`,
      flangeLimit: boxFlange,
      webLimit,
    },
    capacityReason:
      `箱形梁腹板 h0/tw 的限值 (${base} − ${coefficient}·ρ)·εk = ${webLimit.toFixed(2)} ≤ 0` +
      `（ρ=${rho.toFixed(4)}，εk=${epsilon.toFixed(3)}）：` +
      '轴压比已超出 GB 50011-2010 表 8.3.2 公式的适用范围，抗震构造宽厚比无法满足，' +
      '按 fail 处理（不是跳过）。请减小轴压比或改用更有利的截面。',
  })
}

/** 高层柱长细比（JGJ 99-2015 7.3.9）：只在 `highRise` 且为柱时执行。 */
export function highRiseColumnSlendernessCheck(context: CheckContext): SteelCheckResult | undefined {
  const { member, combination } = context
  if (!member.highRise || member.role !== 'column') return undefined
  if (member.seismicGrade === '非抗震') {
    const limit = 100 * Math.sqrt(235e6 / member.strength.fy)
    const lambda = Math.max(member.lambdaX, member.lambdaY)
    return makeResult({
      id: 'jgj99-2015.7.3.9',
      label: '高层框架柱长细比',
      provision: 'JGJ 99-2015 7.3.9',
      mandatory: [],
      demand: lambda,
      capacity: limit,
      dcLimit: member.dcLimit,
      inputs: {
        combination,
        seismicGrade: member.seismicGrade,
        lambda,
        limit,
        formula: '非抗震设计 λ ≤ 100·√(235/fy)',
      },
      reasonWhenOver: `高层框架柱 λ = ${lambda.toFixed(1)} 超过非抗震限值 ${limit.toFixed(1)}。`,
    })
  }
  const gradeIndex = (['一级', '二级', '三级', '四级'] as const).indexOf(
    member.seismicGrade as '一级' | '二级' | '三级' | '四级',
  )
  if (gradeIndex < 0) return undefined
  const base = [60, 70, 80, 100][gradeIndex]!
  const limit = base * Math.sqrt(235e6 / member.strength.fy)
  const lambda = Math.max(member.lambdaX, member.lambdaY)
  return makeResult({
    id: 'jgj99-2015.7.3.9',
    label: '高层框架柱长细比',
    provision: 'JGJ 99-2015 7.3.9',
    mandatory: [],
    demand: lambda,
    capacity: limit,
    dcLimit: member.dcLimit,
    inputs: {
      combination,
      seismicGrade: member.seismicGrade,
      lambda,
      limit,
      formula: `${member.seismicGrade}：λ ≤ ${base}·√(235/fy)`,
    },
    reasonWhenOver:
      `高层框架柱 λ = ${lambda.toFixed(1)} 超过 ${member.seismicGrade} 限值 ${limit.toFixed(1)}` +
      '（JGJ 99-2015 7.3.9）。',
  })
}

/** 层间位移（体系）提示：首版不验算，显式 skipped。每条构件只报一次（调用方去重）。 */
export function driftNotice(highRise: boolean): SteelCheckResult {
  if (!highRise) {
    return {
      id: 'gb50011-2010.5.5.1-drift',
      label: '层间位移（体系）',
      provision: 'GB 55002-2021 表 4.0.9 / JGJ 99-2015',
      mandatory: ['GB 55002-2021 4.0.8'],
      status: 'skipped',
      dc: null,
      inputs: {},
      reason:
        '层间位移是**体系级**验算（需要楼层、层高、层间位移），不属于单构件设计站；' +
        '本插件首版不做，明确告知而不是假装通过。限值：钢结构弹性层间位移角 1/250' +
        '（GB 55002-2021 表 4.0.9；JGJ 99-2015 同类）。请在结构分析结果层另行验算。',
    }
  }
  return {
    id: 'gb50011-2010.5.5.1-drift',
    label: '层间位移（体系，高层）',
    provision: 'JGJ 99-2015 3.5 / GB 55002-2021 表 4.0.9',
    mandatory: ['GB 55002-2021 4.0.8'],
    status: 'skipped',
    dc: null,
    inputs: {},
    reason:
      '高层钢结构层间位移角需按体系整体指标验算（JGJ 99-2015 3.5；GB 55002-2021 ' +
      '表 4.0.9 钢结构弹性限值 1/250）。首版不做体系验算，明确 skipped。',
  }
}

/** 把一条站的全部适用判据跑一遍（顺序即结果表与报告顺序）。 */
export function runChecksForStation(context: CheckContext): SteelCheckResult[] {
  const results: SteelCheckResult[] = []
  if (context.forces.N >= 0) {
    results.push(strengthCheck(context))
  } else {
    results.push(...compressionBendingChecks(context))
    const local = axialLocalStabilityCheck(context)
    if (local !== undefined) results.push(local)
  }
  const seismic = seismicWidthThicknessCheck(context)
  if (seismic !== undefined) results.push(seismic)
  const highRise = highRiseColumnSlendernessCheck(context)
  if (highRise !== undefined) results.push(highRise)
  return results
}

/** 由端弯矩自动算 β（8.2.1-5 / -12）；覆盖值优先。 */
export function momentFactorsOf(options: {
  readonly mxi: number
  readonly mxj: number
  readonly myi: number
  readonly myj: number
  readonly betaMx: number | null
  readonly betaMy: number | null
  readonly betaT: number | null
  readonly hasSpanLoad: boolean
  readonly nRatioX: number
  readonly nRatioY: number
}): MomentFactorSet {
  const bigger = (a: number, b: number): readonly [number, number] =>
    Math.abs(a) >= Math.abs(b) ? [a, b] : [b, a]
  const [m1x, m2x] = bigger(options.mxi, options.mxj)
  const [m1y, m2y] = bigger(options.myi, options.myj)
  const autoMx =
    Math.abs(m1x) <= 1e-9 && options.hasSpanLoad
      ? spanLoadMomentFactor(options.nRatioX, 'uniform')
      : equivalentMomentFactor(m1x, m2x, 'mx')
  const autoMy =
    Math.abs(m1y) <= 1e-9 && options.hasSpanLoad
      ? spanLoadMomentFactor(options.nRatioY, 'uniform')
      : equivalentMomentFactor(m1y, m2y, 'mx')
  const tx =
    options.betaT ?? equivalentMomentFactor(m1x, m2x, 'tx')
  const ty =
    options.betaT ?? equivalentMomentFactor(m1y, m2y, 'tx')
  const mx = options.betaMx ?? autoMx
  const my = options.betaMy ?? autoMy
  const source =
    options.betaMx !== null || options.betaMy !== null || options.betaT !== null
      ? '用户覆盖（βmx/βmy/βt）优先，其余按 8.2.1-5 / -12 自动'
      : '按端弯矩自动（8.2.1-5 / -12）；端弯矩≈0 且有跨间线荷载时按 8.2.1-7'
  return { mx, my, tx, ty, source }
}
