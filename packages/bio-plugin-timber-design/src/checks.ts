/**
 * 木结构构件验算 —— **GB 50005-2017 第 5 章**（受弯、轴心拉压、拉弯/压弯）。
 *
 * 实现的条文与本模块的落点：
 *
 * | 判据 | 条文 | 公式 |
 * |---|---|---|
 * | 轴心受拉 | 5.1.1 | N/An ≤ ft |
 * | 轴心受压强度 | 5.1.2-1 | N/An ≤ fc |
 * | 轴心受压稳定 | 5.1.2-2 | N/(φ·A0) ≤ fc（两主轴分别验算） |
 * | 受弯强度 | 5.2.1-1 | M/Wn ≤ fm |
 * | 受弯侧向稳定 | 5.2.1-2 | M/(φl·Wn) ≤ fm |
 * | 受剪 | 5.2.4 | V·S/(I·b) ≤ fv（矩形 = 1.5V/(b·h)） |
 * | 双向受弯 | 5.2.10-1 | Mx/(Wnx·fmx)+My/(Wny·fmy) ≤ 1 |
 * | 拉弯 | 5.3.1 | N/(An·ft)+M/(Wn·fm) ≤ 1 |
 * | 压弯强度 | 5.3.2-1 | N/(An·fc)+(M0+N·e0)/(Wn·fm) ≤ 1 |
 * | 压弯平面内稳定 | 5.3.2-2~5 | N/(φ·φm·A0) ≤ fc |
 * | 压弯平面外稳定 | 5.3.3 | N/(φy·A0·fc)+(M/(φl·W·fm))² ≤ 1 |
 * | 受压长细比 | 4.3.17 | λ ≤ [λ] |
 * | 挠度 | 5.2.9 / 表 4.3.15 | ω ≤ [ω]（由 `deflection.ts` + design.ts 调用） |
 *
 * ## 首版口径（必须写进报告）
 *
 *  - 构件为矩形实木；`An=A`、`Wn=W`（毛截面），没有螺栓孔等净截面削弱数据——
 *    有削弱时必须另行按净截面复核；
 *  - 双向压弯（同时有 N 与 Mx、My）规范未给直接公式：首版显式跳过 5.3.x，
 *    不按单向公式近似；纯双向受弯按 5.2.10-1 实现；
 *  - 压弯的 M 取该站弯矩绝对值，e0 = ratio·截面高度（缺省 0.05h，5.3.2）；
 *    稳定系数按构件全长的 λ 计算；
 *  - 地震组合按 GB 50005-2017 表 4.2.10：柱、梁 γRE=0.80；各类构件
 *    （偏拉、受剪）γRE=0.85；仅当首选项打开且组合被识别为地震组合时采用；
 *  - 受弯侧向稳定只对绕宽轴 w 的 Mx 分量计算；绕高轴 v 的 My 不产生侧向
 *    稳定问题（取 φl=1）；5.2.3 满足时 φl=1。
 */

import type { LateralBracing, TimberCheckResult, TimberGrade, MemberCategory } from './types.ts'
import {
  LATERAL_BRACING_LABELS,
  LATERAL_SLENDERNESS_LIMIT,
  compressionStabilityCoefficient,
  lateralStabilityCoefficient,
} from './stability.ts'

/** 验算用的单构件上下文（与组合无关）。 */
export interface TimberCheckMember {
  readonly memberId: number
  readonly name: string
  readonly grade: TimberGrade
  readonly gradeGroup: 'A' | 'B'
  readonly sectionLabel: string
  /** 宽（m）。 */
  readonly b: number
  /** 高（m）。 */
  readonly h: number
  readonly A: number
  readonly Wx: number
  readonly Wy: number
  readonly Ix: number
  readonly Iy: number
  /** 强轴回转半径（m）。 */
  readonly ix: number
  /** 弱轴回转半径（m）。 */
  readonly iy: number
  readonly length: number
  readonly l0x: number
  readonly l0y: number
  readonly lambdaX: number
  readonly lambdaY: number
  readonly phiX: number
  readonly phiY: number
  /** 强轴是局部 w（宽轴）还是 v（高轴）；由 Ix/Iy 大小决定。 */
  readonly strongAxis: 'w' | 'v'
  /** 强轴弯曲时的截面高度/宽度（m）：侧向稳定 5.2.2 的 h/b 用。 */
  readonly strongDepth: number
  readonly strongWidth: number
  /** 受弯侧向计算长度 le（m）。 */
  readonly le: number
  readonly lambdaB: number
  /** 绕宽轴 w 的受弯侧向稳定系数（按 5.2.2/5.2.3）。 */
  readonly phiL: number
  readonly lateralBracing: LateralBracing
  readonly lateralSupportSatisfies5_2_3: boolean
  /** 分析用 E（Pa）。 */
  readonly elasticModulus: number
  /** 挠度用调整后 E（Pa）。 */
  readonly designElasticModulus: number
  readonly ft0: number
  readonly fc0: number
  readonly fm: number
  readonly fv: number
  readonly memberCategory: MemberCategory
  readonly deflectionCategory: import('./types.ts').DeflectionCategory
  readonly initialEccentricityRatio: number
  readonly dcLimit: number
}

/** 一个站/组合的截面内力（N / N·m）。 */
export interface StationForces {
  readonly station: number
  readonly ratio: number
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vy: number
  readonly Vz: number
}

/** 判据上下文。 */
export interface CheckContext {
  readonly member: TimberCheckMember
  readonly forces: StationForces
  readonly combination: string
  readonly seismic: boolean
  readonly considerSeismic: boolean
}

/** 挠度检查输入（由 design.ts 在组合级积分后传入）。 */
export interface DeflectionCheckInput {
  readonly member: TimberCheckMember
  readonly combination: string
  readonly maxTotal: number
  readonly maxStrong: number
  readonly maxWeak: number
  readonly maxAt: number
  readonly denominator: number
  readonly limit: number
  readonly seismic: boolean
}

/* ───────────────────────────── 抗震调整 γRE ───────────────────────────── */

export type GammaKind = 'compression' | 'bending' | 'tension' | 'shear' | 'none'

export interface GammaResult {
  readonly gammaRE: number
  readonly basis: string
}

/** GB 50005-2017 表 4.2.10 的承载力抗震调整系数。 */
export function gammaREFor(kind: GammaKind, considerSeismic: boolean, seismic: boolean): GammaResult {
  if (kind === 'none') return { gammaRE: 1, basis: '不适用（非承载力判据/非地震组合）' }
  if (!considerSeismic) return { gammaRE: 1, basis: '首选项关闭抗震调整' }
  if (!seismic) return { gammaRE: 1, basis: '组合未被识别为含地震作用' }
  if (kind === 'tension' || kind === 'shear') {
    return {
      gammaRE: 0.85,
      basis: 'GB 50005-2017 表 4.2.10：各类构件（偏拉、受剪）γRE=0.85',
    }
  }
  return {
    gammaRE: 0.8,
    basis:
      kind === 'compression'
        ? 'GB 50005-2017 表 4.2.10：柱、梁（受压/压弯）γRE=0.80'
        : 'GB 50005-2017 表 4.2.10：柱、梁（受弯）γRE=0.80',
  }
}

/* ───────────────────────────── 结果工厂 ───────────────────────────── */

function makeResult(options: {
  readonly id: string
  readonly label: string
  readonly provision: string
  readonly mandatory?: readonly string[]
  readonly demand: number
  readonly capacity: number
  readonly dcLimit: number
  readonly inputs: Readonly<Record<string, unknown>>
  readonly unit?: string
  readonly reasonWhenOver?: string
  readonly capacityNonPositive?: 'skip' | 'fail'
  readonly reasonWhenCapacityNonPositive?: string
  readonly skippedReason?: string
}): TimberCheckResult {
  const unitField = options.unit === undefined ? {} : { unit: options.unit }
  const mandatory = options.mandatory ?? []
  if (options.skippedReason !== undefined) {
    return {
      id: options.id,
      label: options.label,
      provision: options.provision,
      mandatory,
      status: 'skipped',
      dc: null,
      ...unitField,
      inputs: options.inputs,
      reason: options.skippedReason,
    }
  }
  const { demand, capacity, dcLimit } = options
  if (!Number.isFinite(demand)) {
    return {
      id: options.id,
      label: options.label,
      provision: options.provision,
      mandatory,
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
        mandatory,
        status: 'fail',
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
      mandatory,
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
      mandatory,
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
      mandatory,
      status: 'fail',
      dc,
      demand,
      capacity,
      ...unitField,
      inputs: options.inputs,
      reason:
        options.reasonWhenOver ??
        `D/C = ${dc.toFixed(4)} 超过限值 ${dcLimit.toFixed(3)}` +
          (dcLimit < 1 ? '（规范限值 1.0，用户限值更严）' : ''),
    }
  }
  return {
    id: options.id,
    label: options.label,
    provision: options.provision,
    mandatory,
    status: 'pass',
    dc,
    demand,
    capacity,
    ...unitField,
    inputs: options.inputs,
  }
}

/* ───────────────────────────── 判据 ───────────────────────────── */

/** 判定一个量是否在数值上可忽略（避免组合判据被 1e-15 的噪声触发）。 */
function meaningful(value: number, scale: number): boolean {
  if (!Number.isFinite(value) || !Number.isFinite(scale) || scale <= 0) return false
  return Math.abs(value) > 1e-9 * scale
}

/** 组合验算。返回该站/组合适用判据（不适用的不生成；跳过的带原因）。 */
export function runChecksForStation(context: CheckContext): TimberCheckResult[] {
  const { member, forces, combination, seismic, considerSeismic } = context
  const checks: TimberCheckResult[] = []
  const N = forces.N
  const Mx = forces.Mx
  const My = forces.My
  const Nc = Math.max(0, -N)
  const Nt = Math.max(0, N)
  const momentW = Math.abs(Mx)
  const momentV = Math.abs(My)
  const wPresent = meaningful(momentW, member.Wx * member.fm)
  const vPresent = meaningful(momentV, member.Wy * member.fm)
  const bendingPresent = wPresent || vPresent
  const axialPresent = meaningful(N, member.A * Math.min(member.ft0, member.fc0))
  const strongMoment = member.strongAxis === 'w' ? momentW : momentV
  const strongPresent = member.strongAxis === 'w' ? wPresent : vPresent
  const Wstrong = member.strongAxis === 'w' ? member.Wx : member.Wy

  const gammaCompression = gammaREFor('compression', considerSeismic, seismic)
  const gammaBending = gammaREFor('bending', considerSeismic, seismic)
  const gammaTension = gammaREFor('tension', considerSeismic, seismic)
  const gammaShear = gammaREFor('shear', considerSeismic, seismic)

  /* 5.1.1 轴心受拉 */
  if (Nt > 0 && meaningful(Nt, member.A * member.ft0)) {
    checks.push(
      makeResult({
        id: 'gb50005-2017.5.1.1',
        label: '轴心受拉强度',
        provision: 'GB 50005-2017 5.1.1',
        mandatory: ['GB 50005-2017 5.1.1'],
        demand: Nt / member.A,
        capacity: member.ft0 / gammaTension.gammaRE,
        dcLimit: member.dcLimit,
        unit: 'Pa',
        inputs: {
          combination,
          N: Nt,
          An: member.A,
          ft: member.ft0,
          gammaRE: gammaTension.gammaRE,
          gammaREBasis: gammaTension.basis,
          formula: 'N/An ≤ ft',
          netSectionNote: '首版按毛截面 An=A；有螺栓孔/齿槽削弱时须按净截面复核',
        },
      }),
    )
  }

  /* 5.1.2-1 轴心受压强度 */
  if (Nc > 0 && meaningful(Nc, member.A * member.fc0)) {
    checks.push(
      makeResult({
        id: 'gb50005-2017.5.1.2-1',
        label: '轴心受压强度',
        provision: 'GB 50005-2017 5.1.2-1',
        mandatory: ['GB 50005-2017 5.1.2-1'],
        demand: Nc / member.A,
        capacity: member.fc0 / gammaCompression.gammaRE,
        dcLimit: member.dcLimit,
        unit: 'Pa',
        inputs: {
          combination,
          N: Nc,
          An: member.A,
          fc: member.fc0,
          gammaRE: gammaCompression.gammaRE,
          gammaREBasis: gammaCompression.basis,
          formula: 'N/An ≤ fc',
          netSectionNote: '首版按毛截面 An=A；有缺口时按 5.1.3 取 A0/An',
        },
      }),
    )
  }

  /* 5.1.2-2 轴心受压稳定：两主轴 */
  if (Nc > 0 && meaningful(Nc, member.A * member.fc0)) {
    for (const axis of [
      { key: 'strong', label: '强轴（绕宽轴 w）', lambda: member.lambdaX, phi: member.phiX, l0: member.l0x },
      { key: 'weak', label: '弱轴（绕高轴 v）', lambda: member.lambdaY, phi: member.phiY, l0: member.l0y },
    ] as const) {
      checks.push(
        makeResult({
          id: `gb50005-2017.5.1.2-2.${axis.key}`,
          label: `轴心受压稳定（${axis.label}）`,
          provision: 'GB 50005-2017 5.1.2-2 / 5.1.4',
          mandatory: ['GB 50005-2017 5.1.2-2'],
          demand: Nc / (axis.phi * member.A),
          capacity: member.fc0 / gammaCompression.gammaRE,
          dcLimit: member.dcLimit,
          unit: 'Pa',
          inputs: {
            combination,
            N: Nc,
            A0: member.A,
            lambda: axis.lambda,
            l0: axis.l0,
            i: axis.key === 'strong' ? member.ix : member.iy,
            phi: axis.phi,
            fc: member.fc0,
            gammaRE: gammaCompression.gammaRE,
            gammaREBasis: gammaCompression.basis,
            formula: 'N/(φ·A0) ≤ fc；φ 按 GB 50005-2017 5.1.4 与表 5.1.4（方木原木）',
            a0Note: '首版无缺口：A0=A（5.1.3-1）；有缺口时按 5.1.3 取 A0',
          },
        }),
      )
    }
  }

  /* 4.3.17 受压构件长细比限值 */
  if (Nc > 0 && meaningful(Nc, member.A * member.fc0)) {
    const limit =
      member.memberCategory === 'main' ? 120 : member.memberCategory === 'bracing' ? 200 : 150
    const lambdaMax = Math.max(member.lambdaX, member.lambdaY)
    checks.push(
      makeResult({
        id: 'gb50005-2017.4.3.17',
        label: '受压构件长细比限值',
        provision: 'GB 50005-2017 4.3.17 / 表 4.3.17',
        mandatory: ['GB 50005-2017 4.3.17'],
        demand: lambdaMax,
        capacity: limit,
        dcLimit: member.dcLimit,
        unit: '1',
        inputs: {
          combination,
          lambdaX: member.lambdaX,
          lambdaY: member.lambdaY,
          memberCategory: member.memberCategory,
          limit,
          formula: 'λ=l0/i ≤ [λ]',
        },
      }),
    )
  }

  /* 5.2.1-1 + 5.2.10-1 受弯强度 */
  if (wPresent && vPresent) {
    checks.push(
      makeResult({
        id: 'gb50005-2017.5.2.10-1',
        label: '双向受弯强度',
        provision: 'GB 50005-2017 5.2.10-1',
        mandatory: ['GB 50005-2017 5.2.1-1', 'GB 50005-2017 5.2.10-1'],
        demand:
          momentW / (member.Wx * (member.fm / gammaBending.gammaRE)) +
          momentV / (member.Wy * (member.fm / gammaBending.gammaRE)),
        capacity: 1,
        dcLimit: member.dcLimit,
        unit: '1',
        inputs: {
          combination,
          Mx: momentW,
          My: momentV,
          Wx: member.Wx,
          Wy: member.Wy,
          fm: member.fm,
          gammaRE: gammaBending.gammaRE,
          gammaREBasis: gammaBending.basis,
          formula: 'Mx/(Wnx·fmx)+My/(Wny·fmy) ≤ 1',
          netSectionNote: '首版按毛截面 Wn=W',
        },
      }),
    )
  } else if (wPresent || vPresent) {
    const useStrong = wPresent
    const moment = useStrong ? momentW : momentV
    const W = useStrong ? member.Wx : member.Wy
    const axisLabel = useStrong ? '绕宽轴 w（Mx）' : '绕高轴 v（My）'
    checks.push(
      makeResult({
        id: 'gb50005-2017.5.2.1-1',
        label: `受弯强度（${axisLabel}）`,
        provision: 'GB 50005-2017 5.2.1-1',
        mandatory: ['GB 50005-2017 5.2.1-1'],
        demand: moment / W,
        capacity: member.fm / gammaBending.gammaRE,
        dcLimit: member.dcLimit,
        unit: 'Pa',
        inputs: {
          combination,
          M: moment,
          Wn: W,
          fm: member.fm,
          gammaRE: gammaBending.gammaRE,
          gammaREBasis: gammaBending.basis,
          axis: useStrong ? 'w' : 'v',
          formula: 'M/Wn ≤ fm',
          netSectionNote: '首版按毛截面 Wn=W',
        },
      }),
    )
  }

  /* 5.2.1-2 受弯侧向稳定（绕截面强轴的弯矩分量） */
  if (strongPresent) {
    if (!member.lateralSupportSatisfies5_2_3 && !(member.lambdaB <= LATERAL_SLENDERNESS_LIMIT)) {
      checks.push(
        makeResult({
          id: 'gb50005-2017.5.2.1-2',
          label: '受弯侧向稳定',
          provision: 'GB 50005-2017 5.2.1-2 / 5.2.2 / 5.2.3',
          mandatory: ['GB 50005-2017 5.2.1-2'],
          demand: 0,
          capacity: 1,
          dcLimit: member.dcLimit,
          inputs: {
            combination,
            M: strongMoment,
            lambdaB: member.lambdaB,
            limit: LATERAL_SLENDERNESS_LIMIT,
            le: member.le,
            b: member.strongWidth,
            h: member.strongDepth,
            strongAxis: member.strongAxis,
            lateralBracing: member.lateralBracing,
            lateralBracingLabel: LATERAL_BRACING_LABELS[member.lateralBracing],
          },
          skippedReason:
            `受弯长细比 λB=${member.lambdaB.toFixed(2)} 超过 GB 50005-2017 5.2.2 的上限 ` +
            `${LATERAL_SLENDERNESS_LIMIT}：不能按 5.2.2 公式计算 φl，也不按 φl=1 冒险取用。` +
            '请设置侧向支承（5.2.3）或减小 le，然后重新运行。',
        }),
      )
    } else {
      const phiL = member.phiL
      checks.push(
        makeResult({
          id: 'gb50005-2017.5.2.1-2',
          label: '受弯侧向稳定',
          provision: 'GB 50005-2017 5.2.1-2 / 5.2.2 / 5.2.3',
          mandatory: ['GB 50005-2017 5.2.1-2'],
          demand: strongMoment / (phiL * Wstrong),
          capacity: member.fm / gammaBending.gammaRE,
          dcLimit: member.dcLimit,
          unit: 'Pa',
          inputs: {
            combination,
            M: strongMoment,
            Wn: Wstrong,
            strongAxis: member.strongAxis,
            phiL,
            lambdaB: member.lambdaB,
            le: member.le,
            b: member.strongWidth,
            h: member.strongDepth,
            fm: member.fm,
            lateralBracing: member.lateralBracing,
            lateralBracingLabel: LATERAL_BRACING_LABELS[member.lateralBracing],
            phiLBy5_2_3: member.lateralSupportSatisfies5_2_3,
            gammaRE: gammaBending.gammaRE,
            gammaREBasis: gammaBending.basis,
            formula: 'M/(φl·Wn) ≤ fm；φl 按 GB 50005-2017 5.2.2/5.2.3',
          },
        }),
      )
    }
  }

  /* 5.2.4 受剪：两个方向分别按矩形 τmax=1.5V/(b·h) */
  for (const shear of [
    { key: 'z', label: 'Vz（强轴弯曲剪力）', V: Math.abs(forces.Vz) },
    { key: 'y', label: 'Vy（弱轴弯曲剪力）', V: Math.abs(forces.Vy) },
  ] as const) {
    if (!meaningful(shear.V, member.fv * member.A)) continue
    checks.push(
      makeResult({
        id: `gb50005-2017.5.2.4.${shear.key}`,
        label: `受剪（${shear.label}）`,
        provision: 'GB 50005-2017 5.2.4',
        mandatory: ['GB 50005-2017 5.2.4'],
        demand: (1.5 * shear.V) / (member.b * member.h),
        capacity: member.fv / gammaShear.gammaRE,
        dcLimit: member.dcLimit,
        unit: 'Pa',
        inputs: {
          combination,
          V: shear.V,
          b: member.b,
          h: member.h,
          S: (member.b * member.h ** 2) / 8,
          I: member.Ix,
          fv: member.fv,
          gammaRE: gammaShear.gammaRE,
          gammaREBasis: gammaShear.basis,
          formula: 'V·S/(I·b) ≤ fv；矩形截面 τmax=3V/(2b·h)=1.5V/(b·h)',
        },
      }),
    )
  }

  /* 5.3.1 拉弯（单向弯曲） */
  if (Nt > 0 && bendingPresent && axialPresent) {
    if (wPresent && vPresent) {
      checks.push(
        makeResult({
          id: 'gb50005-2017.5.3.1',
          label: '拉弯强度（双向）',
          provision: 'GB 50005-2017 5.3.1',
          mandatory: ['GB 50005-2017 5.3.1'],
          demand: 0,
          capacity: 1,
          dcLimit: member.dcLimit,
          inputs: {
            combination,
            N: Nt,
            Mx: momentW,
            My: momentV,
            formula: 'GB 50005-2017 5.3.1 仅给单向弯曲公式',
          },
          skippedReason:
            '双向弯矩 + 轴拉：GB 50005-2017 5.3.1 只给出单向弯曲的拉弯公式，首版不把双向弯矩' +
            '合并成单向近似。请拆分为单向受力构件，或由设计人员另行复核双轴拉弯。',
        }),
      )
    } else {
      const useStrong = wPresent
      const moment = useStrong ? momentW : momentV
      const W = useStrong ? member.Wx : member.Wy
      checks.push(
        makeResult({
          id: 'gb50005-2017.5.3.1',
          label: '拉弯强度',
          provision: 'GB 50005-2017 5.3.1',
          mandatory: ['GB 50005-2017 5.3.1'],
          demand:
            Nt / (member.A * (member.ft0 / gammaTension.gammaRE)) +
            moment / (W * (member.fm / gammaTension.gammaRE)),
          capacity: 1,
          dcLimit: member.dcLimit,
          unit: '1',
          inputs: {
            combination,
            N: Nt,
            M: moment,
            An: member.A,
            Wn: W,
            ft: member.ft0,
            fm: member.fm,
            gammaRE: gammaTension.gammaRE,
            gammaREBasis: gammaTension.basis,
            axis: useStrong ? 'w' : 'v',
            formula: 'N/(An·ft)+M/(Wn·fm) ≤ 1',
            netSectionNote: '首版按毛截面 An=A、Wn=W',
          },
        }),
      )
    }
  }

  /* 5.3.2 + 5.3.3 压弯（单向弯曲） */
  if (Nc > 0 && bendingPresent && axialPresent) {
    if (wPresent && vPresent) {
      for (const [suffix, label] of [
        ['5.3.2-1', '压弯强度（双向）'],
        ['5.3.2-2', '压弯平面内稳定（双向）'],
        ['5.3.3', '压弯平面外稳定（双向）'],
      ] as const) {
        checks.push(
          makeResult({
            id: `gb50005-2017.${suffix}`,
            label,
            provision: `GB 50005-2017 ${suffix}`,
            mandatory: ['GB 50005-2017 5.3.2', 'GB 50005-2017 5.3.3'],
            demand: 0,
            capacity: 1,
            dcLimit: member.dcLimit,
            inputs: {
              combination,
              N: Nc,
              Mx: momentW,
              My: momentV,
              formula: 'GB 50005-2017 5.3 只给单向弯曲公式',
            },
            skippedReason:
              '双向压弯未在 GB 50005-2017 5.3 给出直接公式：首版显式跳过压弯强度/稳定判据，' +
              '不按单向公式近似。请拆分为单向受力，或由设计人员另行复核双向压弯。',
          }),
        )
      }
    } else {
      const useStrong = wPresent
      const moment = useStrong ? momentW : momentV
      const W = useStrong ? member.Wx : member.Wy
      const phiInPlane = useStrong ? member.phiX : member.phiY
      const phiOutPlane = useStrong ? member.phiY : member.phiX
      const bendingIsStrongAxis =
        (useStrong && member.strongAxis === 'w') || (!useStrong && member.strongAxis === 'v')
      const phiLForAxis = bendingIsStrongAxis ? member.phiL : 1
      const depthForE0 = useStrong ? member.h : member.b
      const e0 = member.initialEccentricityRatio * depthForE0
      const axisLabel = useStrong ? '绕宽轴 w（Mx）' : '绕高轴 v（My）'
      const fmEff = member.fm / gammaCompression.gammaRE
      const fcEff = member.fc0 / gammaCompression.gammaRE
      const strengthInputs = {
        combination,
        N: Nc,
        M: moment,
        An: member.A,
        Wn: W,
        fc: member.fc0,
        fm: member.fm,
        e0,
        axis: useStrong ? 'w' : 'v',
        gammaRE: gammaCompression.gammaRE,
        gammaREBasis: gammaCompression.basis,
        formula: 'N/(An·fc)+(M0+N·e0)/(Wn·fm) ≤ 1',
        netSectionNote: '首版按毛截面 An=A、Wn=W',
      }
      checks.push(
        makeResult({
          id: 'gb50005-2017.5.3.2-1',
          label: `压弯强度（${axisLabel}）`,
          provision: 'GB 50005-2017 5.3.2-1',
          mandatory: ['GB 50005-2017 5.3.2-1'],
          demand: Nc / (member.A * fcEff) + (moment + Nc * e0) / (W * fmEff),
          capacity: 1,
          dcLimit: member.dcLimit,
          unit: '1',
          inputs: strengthInputs,
        }),
      )
      const kDenom = W * member.fm * (1 + Math.sqrt(Nc / (member.A * member.fc0)))
      const k = kDenom > 0 ? (Nc * e0 + moment) / kDenom : Number.NaN
      const k0 = kDenom > 0 ? (Nc * e0) / kDenom : Number.NaN
      const phiM = Number.isFinite(k) && Number.isFinite(k0) ? (1 - k) ** 2 * (1 - k0) : Number.NaN
      const stabilityInputs = {
        combination,
        N: Nc,
        M: moment,
        A0: member.A,
        W: W,
        e0,
        k,
        k0,
        phiM,
        phi: phiInPlane,
        phiOutPlane,
        lambda: useStrong ? member.lambdaX : member.lambdaY,
        lambdaOutPlane: useStrong ? member.lambdaY : member.lambdaX,
        axis: useStrong ? 'w' : 'v',
        fc: member.fc0,
        fm: member.fm,
        gammaRE: gammaCompression.gammaRE,
        gammaREBasis: gammaCompression.basis,
        formula: 'N/(φ·φm·A0) ≤ fc；φm=(1−k)²(1−k0)，k/k0 按 5.3.2-4/-5',
        note: 'M0 取该站弯矩绝对值；e0 按首选项/覆盖项的 e0/h 系数',
      }
      if (!(phiM > 0) || !Number.isFinite(phiM)) {
        checks.push(
          makeResult({
            id: 'gb50005-2017.5.3.2-2',
            label: `压弯平面内稳定（${axisLabel}）`,
            provision: 'GB 50005-2017 5.3.2-2 / 5.3.2-3',
            mandatory: ['GB 50005-2017 5.3.2-2'],
            demand: Nc,
            capacity: 0,
            dcLimit: member.dcLimit,
            unit: 'Pa',
            inputs: stabilityInputs,
            capacityNonPositive: 'fail',
            reasonWhenCapacityNonPositive:
              'φm ≤ 0（k、k0 已使 5.3.2 稳定公式失效）：轴力与弯矩组合超出规范公式适用范围，' +
              '判为不通过而不是跳过。请减小轴力/弯矩或增大截面。',
          }),
        )
      } else {
        checks.push(
          makeResult({
            id: 'gb50005-2017.5.3.2-2',
            label: `压弯平面内稳定（${axisLabel}）`,
            provision: 'GB 50005-2017 5.3.2-2 / 5.3.2-3 / 5.3.2-4 / 5.3.2-5',
            mandatory: ['GB 50005-2017 5.3.2-2'],
            demand: Nc / (phiInPlane * phiM * member.A),
            capacity: member.fc0 / gammaCompression.gammaRE,
            dcLimit: member.dcLimit,
            unit: 'Pa',
            inputs: stabilityInputs,
          }),
        )
      }
      const outPlaneDemand =
        Nc / (phiOutPlane * member.A * (member.fc0 / gammaCompression.gammaRE)) +
        (moment / (phiLForAxis * W * (member.fm / gammaCompression.gammaRE))) ** 2
      checks.push(
        makeResult({
          id: 'gb50005-2017.5.3.3',
          label: `压弯平面外稳定（${axisLabel}）`,
          provision: 'GB 50005-2017 5.3.3',
          mandatory: ['GB 50005-2017 5.3.3'],
          demand: outPlaneDemand,
          capacity: 1,
          dcLimit: member.dcLimit,
          unit: '1',
          inputs: {
            combination,
            N: Nc,
            M: moment,
            A0: member.A,
            W,
            phiOutPlane,
            phiL: phiLForAxis,
            fc: member.fc0,
            fm: member.fm,
            gammaRE: gammaCompression.gammaRE,
            gammaREBasis: gammaCompression.basis,
            axis: useStrong ? 'w' : 'v',
            phiLNote: bendingIsStrongAxis
              ? '弯矩绕截面强轴：φl 按 5.2.2/5.2.3；φout 为另一主轴的轴压稳定系数'
              : '弯矩绕截面弱轴：不产生侧向稳定问题，取 φl=1；φout 为另一主轴的轴压稳定系数',
            formula: 'N/(φy·A0·fc)+(M/(φl·W·fm))² ≤ 1',
          },
        }),
      )
    }
  }

  return checks
}

/**
 * 挠度判据（5.2.9 / 表 4.3.15）。只在标准组合上生成；γRE 不用于正常使用极限状态。
 */
export function deflectionCheck(input: DeflectionCheckInput): TimberCheckResult {
  const { member, combination, maxTotal, maxStrong, maxWeak, maxAt, denominator, limit } = input
  return makeResult({
    id: 'gb50005-2017.5.2.9',
    label: '受弯挠度（标准组合）',
    provision: 'GB 50005-2017 5.2.9 / 表 4.3.15',
    mandatory: [],
    demand: maxTotal,
    capacity: limit,
    dcLimit: member.dcLimit,
    unit: 'm',
    inputs: {
      combination,
      omega: maxTotal,
      omegaStrong: maxStrong,
      omegaWeak: maxWeak,
      maxAt,
      limit,
      deflectionCategory: member.deflectionCategory,
      limitDenominator: denominator,
      formula: 'ω ≤ [ω]；ω 按荷载效应标准组合，双向按 √(ωx²+ωy²)',
      E: member.designElasticModulus,
      Ix: member.Ix,
      Iy: member.Iy,
      note:
        '按分析弯矩曲率积分求构件相对挠度（两端弦线为零），不含支座位移/整体侧移；' +
        '不含长期蠕变折减（首版不适用）。',
    },
  })
}

/**
 * 体系级/超范围项。不参与构件 D/C，但必须显示（UI 的「体系/限制」页签和报告）。
 */
export function systemChecks(): readonly TimberCheckResult[] {
  const skipped = (id: string, label: string, provision: string, reason: string): TimberCheckResult => ({
    id,
    label,
    provision,
    mandatory: [],
    status: 'skipped',
    dc: null,
    inputs: { implemented: false },
    reason,
  })
  return [
    skipped(
      'gb50005-2017.6',
      '连接与紧固件',
      'GB 50005-2017 第 6 章',
      '首版不验算齿连接、销连接、齿板连接、螺栓/钉等连接与紧固件；需要时请按第 6 章另行设计。',
    ),
    skipped(
      'gb50005-2017.10',
      '防火设计',
      'GB 50005-2017 第 10 章',
      '首版不验算防火构造与耐火极限；木构件防火需按第 10 章另行设计。',
    ),
    skipped(
      'gb50005-2017.Q',
      '楼盖振动',
      'GB 50005-2017 附录 Q',
      '首版不验算楼盖搁栅振动；需要时按附录 Q 另行复核。',
    ),
    skipped(
      'gb50005-2017.creep',
      '长期变形/蠕变',
      'GB 50005-2017 4.3.2 / 5.2.9（长期荷载）',
      '首版挠度按等效弹性 E 与标准组合计算，未实现长期荷载/蠕变刚度折减；长期变形需另行复核。',
    ),
    skipped(
      'gb50005-2017.glulam',
      '胶合木/CLT 专项',
      'GB 50005-2017 第 8 章 / 附录 G',
      '首版只做矩形实木（方木）构件；胶合木、CLT、规格材及进口结构材的专项指标与构造不在首版。',
    ),
    skipped(
      'gb50005-2017.nonrect',
      '非矩形截面行为',
      'GB 50005-2017 第 5 章',
      '首版只做矩形实木；原木圆形、工字形、箱形、T/槽/角/Z 形及组合截面的验算不适用。',
    ),
    skipped(
      'gb50005-2017.second-order',
      '二阶效应',
      'GB 50005-2017 4.1 / 5.3',
      '首版只用分析结果的一阶内力；几何非线性/二阶分析及 P-Δ 效应不在首版（请用分析端的结果并在设计端理解为线性内力）。',
    ),
    skipped(
      'gb50005-2017.biaxial-beam-column',
      '双向压弯（5.3）',
      'GB 50005-2017 5.3',
      'GB 50005-2017 5.3 只给单向弯曲公式；同时存在轴力与双向弯矩的构件在结果中显式跳过，不按单向近似。',
    ),
    skipped(
      'gb50005-2017.local-compression',
      '局部承压/切口',
      'GB 50005-2017 5.2.6 / 5.2.7 / 5.2.8',
      '首版不验算切口、支座切口和局部横纹承压；需要时按 5.2.6–5.2.8 另行复核（含斜纹承压 4.3.3）。',
    ),
    skipped(
      'gb50005-2017.torsion',
      '扭转',
      'GB 50005-2017 第 5 章',
      '首版不验算扭转；分析结果里的 T 仅随结果展示，不参与木构件承载力判据。',
    ),
  ]
}

/** 供测试：计算轴向稳定系数的便捷转出。 */
export { compressionStabilityCoefficient, lateralStabilityCoefficient }

/** 挠度判据的显式跳过（不适用/数据不足时使用，带可操作原因）。 */
export function skippedDeflectionCheck(
  member: TimberCheckMember,
  combination: string,
  reason: string,
): TimberCheckResult {
  return {
    id: 'gb50005-2017.5.2.9',
    label: '受弯挠度（标准组合）',
    provision: 'GB 50005-2017 5.2.9 / 表 4.3.15',
    mandatory: [],
    status: 'skipped',
    dc: null,
    unit: 'm',
    inputs: {
      combination,
      deflectionCategory: member.deflectionCategory,
      E: member.designElasticModulus,
    },
    reason,
  }
}
