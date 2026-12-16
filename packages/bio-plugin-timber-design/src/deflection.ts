/**
 * 受弯构件挠度（GB 50005-2017 5.2.9 / 表 4.3.15）—— 首版的服务性验算。
 *
 * ## 口径（必须写进报告）
 *
 *  - 只对**标准组合**（组合 `category === 'characteristic'`）验算；其他组合
 *    （基本/准永久/未分类）不在 5.2.9 的"荷载效应标准组合"口径内，不生成挠度判据；
 *  - 取分析结果的一阶弯矩分布，按等效各向同性 E 与矩形截面 I 做曲率积分：
 *    `κ(x) = M(x)/(E·I)`；两端相对位移为零（以构件端弦线为基准）后求跨内最大
 *    相对挠度。**不包含支座位移/整体侧移**；
 *  - 双向弯曲按 5.2.10-2 合成 `w = √(wx² + wy²)`；两方向在同一组采样点上合成；
 *  - 多个派生单元按实际弯矩分布逐段拼接，不假设单单元；
 *  - `E` 用材料 `elastic.E`（kPa→Pa）乘表 4.3.9-1/4.3.9-2 与 4.3.2-3 的调整系数；
 *    `I` 用矩形毛截面。未考虑蠕变/长期刚度折减（首版不适用，见 systemChecks）。
 *
 * ## 为什么不用节点位移直接读
 *
 * 节点位移取决于边界条件且可能包含支座位移；5.2.9 的 [ω] 是构件相对挠度。
 * 由实际弯矩曲率积分得到的相对挠度与支座条件解耦，且与用 E 的等效各向同性
 * 假设一致。代价是不含整体侧移（报告限制中写明）。
 */

import type { SectionEndForces, DistributedLineLoad } from './stations.ts'
import type { DeflectionCategory } from './types.ts'

/** 一段（派生单元）的挠度积分输入。 */
export interface DeflectionSegment {
  readonly length: number
  readonly end: { readonly i: SectionEndForces; readonly j: SectionEndForces }
  readonly load: DistributedLineLoad
}

/** 挠度积分结果（米）。 */
export interface DeflectionOutcome {
  /** 最大总相对挠度（双向合成，按 5.2.10-2）。 */
  readonly maxTotal: number
  /** 最大强轴方向分量（Mx/Mw 产生的相对挠度）。 */
  readonly maxStrong: number
  /** 最大弱轴方向分量（My/Mv 产生的相对挠度）。 */
  readonly maxWeak: number
  /** 总挠度最大值距构件 i 端的距离（m）。 */
  readonly maxAt: number
}

/** 表 4.3.15 的挠度限值分母（[ω]=l/分母）。 */
export function deflectionLimitDenominator(category: DeflectionCategory, spanM: number): number {
  switch (category) {
    case 'purlin':
      return spanM <= 3.3 ? 200 : 250
    case 'rafter':
      return 150
    case 'ceiling-beam':
      return 250
    case 'floor-joist':
      return 250
    case 'wall-stud-rigid':
      return 360
    case 'wall-stud-flexible':
      return 250
    case 'roof-girder-industrial':
      return 120
    case 'roof-girder-civil-no-plaster':
      return 180
    case 'roof-girder-civil-plaster':
      return 240
    default:
      return 250
  }
}

/** 挠度类别中文说明（界面/报告用）。 */
export const DEFLECTION_CATEGORY_LABELS: Readonly<Record<DeflectionCategory, string>> = {
  purlin: '檩条（l≤3.3m 为 l/200，l>3.3m 为 l/250）',
  rafter: '椽条（l/150）',
  'ceiling-beam': '吊顶中的受弯构件（l/250）',
  'floor-joist': '楼盖梁和搁栅（l/250）',
  'wall-stud-rigid': '墙骨柱、墙面为刚性贴面（l/360）',
  'wall-stud-flexible': '墙骨柱、墙面为柔性贴面（l/250）',
  'roof-girder-industrial': '屋盖大梁、工业建筑（l/120）',
  'roof-girder-civil-no-plaster': '屋盖大梁、民用建筑无粉刷吊顶（l/180）',
  'roof-girder-civil-plaster': '屋盖大梁、民用建筑有粉刷吊顶（l/240）',
}

/** 挠度规范出处。 */
export const DEFLECTION_SOURCE = 'GB 50005-2017 5.2.9 / 表 4.3.15'

/** 曲率多项式系数：κ(t) = c0 + c1·t + c2·t² + c3·t³（1/m）。 */
interface Coefficients {
  readonly c0: number
  readonly c1: number
  readonly c2: number
  readonly c3: number
}

/** 一段的累计状态（k0/w0 为该段起点、零初始转角下的累计斜率/挠度）。 */
interface SegmentState {
  readonly length: number
  readonly s0: number
  readonly k0Strong: number
  readonly w0Strong: number
  readonly k0Weak: number
  readonly w0Weak: number
  readonly strong: Coefficients
  readonly weak: Coefficients
}

function strongCoefficients(segment: DeflectionSegment, E: number, I: number): Coefficients | string {
  const { end, load, length } = segment
  const i = end.i
  if (!(length > 0) || !Number.isFinite(length)) return `单元长度非法（${String(length)}）`
  if (!(E > 0) || !(I > 0)) return `E/I 必须为正的有限数（E=${String(E)}, I=${String(I)}）`
  // Mw(t) = i.Mw + i.Vv·t + qv1·t²/2 + (qv2−qv1)·t³/(6L)  （stations.ts 同式）
  const ei = E * I
  return {
    c0: i.Mw / ei,
    c1: i.Vv / ei,
    c2: load.qv1 / 2 / ei,
    c3: (load.qv2 - load.qv1) / (6 * length) / ei,
  }
}

function weakCoefficients(segment: DeflectionSegment, E: number, I: number): Coefficients | string {
  const { end, load, length } = segment
  const i = end.i
  if (!(E > 0) || !(I > 0)) return `E/I 必须为正的有限数（E=${String(E)}, I=${String(I)}）`
  // Mv(t) = i.Mv − (i.Vw·t + qw1·t²/2 + (qw2−qw1)·t³/(6L))  （stations.ts 同式）
  const ei = E * I
  return {
    c0: i.Mv / ei,
    c1: -i.Vw / ei,
    c2: -load.qw1 / 2 / ei,
    c3: -(load.qw2 - load.qw1) / (6 * length) / ei,
  }
}

/** ∫0^t κ du（斜率增量）。 */
function integrateSlope(c: Coefficients, t: number): number {
  return c.c0 * t + (c.c1 * t ** 2) / 2 + (c.c2 * t ** 3) / 3 + (c.c3 * t ** 4) / 4
}

/** ∫0^t (t−u)κ(u)du（零初始转角下的挠度增量）。 */
function integrateDeflection(c: Coefficients, t: number): number {
  return (
    (c.c0 * t ** 2) / 2 +
    (c.c1 * t ** 3) / 6 +
    (c.c2 * t ** 4) / 12 +
    (c.c3 * t ** 5) / 20
  )
}

const SAMPLES_PER_SEGMENT = 41

interface BuildOutcome {
  readonly states: readonly SegmentState[]
  readonly totalLength: number
  readonly wEndStrong: number
  readonly wEndWeak: number
}

function buildStates(
  segments: readonly DeflectionSegment[],
  E: number,
  Ix: number,
  Iy: number,
): BuildOutcome | string {
  const states: SegmentState[] = []
  let s0 = 0
  let kStrong = 0
  let wStrong = 0
  let kWeak = 0
  let wWeak = 0
  for (const segment of segments) {
    const strong = strongCoefficients(segment, E, Ix)
    if (typeof strong === 'string') return strong
    const weak = weakCoefficients(segment, E, Iy)
    if (typeof weak === 'string') return weak
    states.push({
      length: segment.length,
      s0,
      k0Strong: kStrong,
      w0Strong: wStrong,
      k0Weak: kWeak,
      w0Weak: wWeak,
      strong,
      weak,
    })
    wStrong += kStrong * segment.length + integrateDeflection(strong, segment.length)
    kStrong += integrateSlope(strong, segment.length)
    wWeak += kWeak * segment.length + integrateDeflection(weak, segment.length)
    kWeak += integrateSlope(weak, segment.length)
    s0 += segment.length
  }
  return { states, totalLength: s0, wEndStrong: wStrong, wEndWeak: wWeak }
}

/**
 * 计算一根构件的最大相对挠度（两端相对位移为零）。
 *
 * @returns 成功时返回各方向最大挠度；输入非法时返回 `{ok:false, reason}`。
 */
export function maxRelativeDeflection(options: {
  readonly segments: readonly DeflectionSegment[]
  readonly E: number
  readonly Ix: number
  readonly Iy: number
}): ({ readonly ok: true } & DeflectionOutcome) | { readonly ok: false; readonly reason: string } {
  const { segments, E, Ix, Iy } = options
  if (segments.length === 0) return { ok: false, reason: '没有可用于挠度积分的单元弯矩段' }
  if (!(E > 0) || !Number.isFinite(E)) {
    return { ok: false, reason: `弹性模量 E 必须是正的有限数（${String(E)} Pa）` }
  }
  const built = buildStates(segments, E, Ix, Iy)
  if (typeof built === 'string') return { ok: false, reason: built }
  const totalLength = built.totalLength
  if (!(totalLength > 0)) return { ok: false, reason: `构件挠度积分长度非法（${String(totalLength)}）` }
  const thetaStrong = -built.wEndStrong / totalLength
  const thetaWeak = -built.wEndWeak / totalLength
  let maxTotal = 0
  let maxStrong = 0
  let maxWeak = 0
  let maxAt = 0
  for (const state of built.states) {
    for (let index = 0; index <= SAMPLES_PER_SEGMENT; index++) {
      const t = (index / SAMPLES_PER_SEGMENT) * state.length
      const s = state.s0 + t
      const strong =
        state.w0Strong + state.k0Strong * t + integrateDeflection(state.strong, t) + thetaStrong * s
      const weak =
        state.w0Weak + state.k0Weak * t + integrateDeflection(state.weak, t) + thetaWeak * s
      const total = Math.hypot(strong, weak)
      if (Math.abs(strong) > maxStrong) maxStrong = Math.abs(strong)
      if (Math.abs(weak) > maxWeak) maxWeak = Math.abs(weak)
      if (total > maxTotal) {
        maxTotal = total
        maxAt = s
      }
    }
  }
  return { ok: true, maxTotal, maxStrong, maxWeak, maxAt }
}
