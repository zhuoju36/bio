/**
 * 木结构设计截面 —— **矩形实木（方木）单 part** 的几何特性。
 *
 * ## 坐标口径（与 `bio-struct-analysis` 的 rect part 一致）
 *
 * 矩形 `b`（宽）× `h`（高），`b` 沿截面局部 y/宽方向，`h` 沿局部 z/高方向。
 * 与 `section-shapes.ts` 的矩形同一口径：
 *
 *  - `Ix = Iw = b·h³/12`：绕宽轴 w 的惯性矩（强轴，对应分析里的 Mx / Mw）；
 *  - `Iy = Iv = h·b³/12`：绕高轴 v 的惯性矩（弱轴，对应 My / Mv）；
 *  - `Wx = Ix/(h/2) = b·h²/6`、`Wy = Iy/(b/2) = h·b²/6`；
 *  - `ix = √(Ix/A) = h/√12`、`iy = √(Iy/A) = b/√12`。
 *
 * ## 首版范围
 *
 * 只接受**均匀、单 part、形状 rect** 的截面；组合截面（多 part）、圆、工字、
 * 箱形、T/槽/角/Z、polygon 等一律显式拒绝并给原因（不按矩形等效）。设计截面
 * 覆盖项也必须是 rect。
 *
 * 本模块不 import 截面形状注册表：矩形公式是闭式，独立实现可按 `I=bh³/12`
 * 逐位核对（设计插件不依赖分析包的内部实现）。
 */

import type { FrameSection } from '@building-in-one/bio-struct-analysis'

import type { DesignSectionShape, TimberSectionSpec } from './types.ts'

/** 解析后的矩形截面几何。 */
export interface TimberSectionGeometry {
  readonly shape: DesignSectionShape
  readonly label: string
  /** 宽（m）。 */
  readonly b: number
  /** 高（m）。 */
  readonly h: number
  /** 面积（m²）。 */
  readonly A: number
  /** 强轴（绕宽轴 w）弹性截面模量（m³）。 */
  readonly Wx: number
  /** 弱轴（绕高轴 v）弹性截面模量（m³）。 */
  readonly Wy: number
  /** 强轴惯性矩（m⁴）。 */
  readonly Ix: number
  /** 弱轴惯性矩（m⁴）。 */
  readonly Iy: number
  /** 强轴回转半径（m）。 */
  readonly ix: number
  /** 弱轴回转半径（m）。 */
  readonly iy: number
  /** 矩形短边（m）；4.3.2-2 的 150mm 门槛用。 */
  readonly shortSide: number
}

/** 截面解析失败：可操作原因（缺什么、支持什么）。 */
export interface SectionFailure {
  readonly ok: false
  readonly reason: string
}

export type SectionOutcome = ({ readonly ok: true } & TimberSectionGeometry) | SectionFailure

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function requireParam(
  params: Readonly<Record<string, number>>,
  key: string,
  label: string,
): number | string {
  const value = params[key]
  return positive(value) ? value : `${label} 的 ${key} 必须是正的有限数（实际 ${String(value)}）`
}

/**
 * 文档截面 → 设计截面规格。
 *
 * 只接受 `kind === 'uniform'`、恰好 1 个 part、part.shape === 'rect'。
 * 材料角色 `other` 是木材默认角色；这里不按 role 拒绝（材料种类由 design.ts
 * 判断）。缺尺寸/尺寸非法都显式失败。
 */
export function sectionSpecOfDocument(section: FrameSection): TimberSectionSpec | SectionFailure {
  if (section.kind === 'composite' || section.parts.length > 1) {
    return {
      ok: false,
      reason:
        `截面「${section.name}」是组合截面（${section.parts.length} 个 part）：` +
        'GB 50005-2017 首版只验算单一矩形实木截面；组合截面（胶合木/CLT/钢木组合等）' +
        '尚未实现，本插件显式跳过，不会按其中一块矩形等效。',
    }
  }
  const part = section.parts[0]
  if (part === undefined) {
    return { ok: false, reason: `截面「${section.name}」没有 parts：无法确定矩形尺寸。` }
  }
  if ((part as { readonly shape?: unknown }).shape === 'polygon') {
    return {
      ok: false,
      reason:
        `截面「${section.name}」的 part 形状是 polygon（自定义轮廓）：` +
        '首版只接受矩形实木（rect），不按矩形等效。请改用矩形截面，或在构件覆盖项里指定设计截面。',
    }
  }
  if (part.shape !== 'rect') {
    return {
      ok: false,
      reason:
        `截面「${section.name}」的 part 形状是 ${JSON.stringify(part.shape)}：` +
        'GB 50005-2017 首版只实现矩形实木（rect）截面；' +
        '圆形原木、工字形、箱形、T/槽/角/Z 形及组合截面均不在首版范围，已显式跳过。',
    }
  }
  const width = part.width
  const height = part.height
  if (!positive(width) || !positive(height)) {
    return {
      ok: false,
      reason: `截面「${section.name}」的矩形尺寸非法（b=${String(width)} m，h=${String(height)} m），需要正的有限数。`,
    }
  }
  return { shape: 'rect', params: { b: width, h: height } }
}

/** 判断一个值是不是 {@link SectionFailure}。 */
export function isSectionFailure(value: unknown): value is SectionFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { readonly ok?: unknown }).ok === false &&
    typeof (value as { readonly reason?: unknown }).reason === 'string'
  )
}

/** 把设计截面规格算成矩形几何特性；非矩形/尺寸非法显式失败。 */
export function computeDesignSection(spec: TimberSectionSpec): SectionOutcome {
  if (spec.shape !== 'rect') {
    return {
      ok: false,
      reason:
        `设计截面形状 ${JSON.stringify(spec.shape)} 不在首版范围：` +
        '木结构设计首版只支持矩形实木（rect，参数 b/h，单位米）。',
    }
  }
  const b = requireParam(spec.params, 'b', '矩形截面')
  if (typeof b === 'string') return { ok: false, reason: b }
  const h = requireParam(spec.params, 'h', '矩形截面')
  if (typeof h === 'string') return { ok: false, reason: h }
  const A = b * h
  const Ix = (b * h ** 3) / 12
  const Iy = (h * b ** 3) / 12
  const Wx = Ix / (h / 2)
  const Wy = Iy / (b / 2)
  const ix = Math.sqrt(Ix / A)
  const iy = Math.sqrt(Iy / A)
  if (
    ![A, Ix, Iy, Wx, Wy, ix, iy].every((value) => Number.isFinite(value) && value > 0)
  ) {
    return { ok: false, reason: `矩形截面 b=${b} m、h=${h} m 的几何特性不是有限正数` }
  }
  return {
    ok: true,
    shape: 'rect',
    label: `矩形 ${(b * 1000).toFixed(0)}×${(h * 1000).toFixed(0)}`,
    b,
    h,
    A,
    Wx,
    Wy,
    Ix,
    Iy,
    ix,
    iy,
    shortSide: Math.min(b, h),
  }
}
