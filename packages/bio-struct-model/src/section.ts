/**
 * 截面几何特性。
 *
 * ⚠️ **惯性矩必须相对局部轴给定。**
 *
 * 一根梁在整体坐标系里的"惯性矩"是没有意义的——刚度矩阵要的是
 * 绕**单元局部轴**的惯性矩。而局部轴的约定是**求解器相关**的
 * （femrs 对水平杆件取局部 y = 全局 y，对竖杆件则不同）。
 *
 * 因此本模块只提供**与坐标无关的截面自身数据**（宽 b、高 h），
 * 由**求解器适配层**按其局部轴约定换算成 Iy / Iz / J。
 * 把这一步放在适配层，是为了避免"看起来算对了、其实局部轴反了"的静默错误。
 */

import { rectTorsionConstant } from '@building-in-one/bio-struct-analysis'

/** 截面尺寸：宽 b、高 h（截面自身的两个方向，与全局坐标无关）。 */
export interface SectionDimensions {
  /** 宽（**米**） */
  readonly b: number
  /** 高（**米**） */
  readonly h: number
}

/**
 * 截面记号的长度单位：**毫米**。
 *
 * 国内结构习惯把截面写作 `400x400`（毫米），而平台的长度单位是**米**。
 * 换算在解析处一次性完成，之后一律用米——混用是灾难级 bug。
 */
export const SECTION_TEXT_UNIT = 'mm'

/** 截面的主惯性矩（相对 SAP2000 截面主轴 v、w）。 */
export interface PrincipalMoments {
  /** 面积（m²） */
  readonly A: number
  /** 绕 v 轴（高方向，SAP 第 2 轴）的惯性矩（m⁴）—— 弱轴 `I22 = h·b³/12` */
  readonly Iv: number
  /** 绕 w 轴（宽方向，SAP 第 3 轴）的惯性矩（m⁴）—— 强轴 `I33 = b·h³/12` */
  readonly Iw: number
  /** 扭转常数（m⁴），与方向无关 */
  readonly J: number
}

/**
 * 解析截面记号，**毫米 → 米**。
 *
 * 支持 `400x400`、`400×400`、`400X400`（忽略空白）。
 *
 * @throws 格式非法或尺寸非正时抛出——绝不猜一个尺寸。
 */
export function parseSection(text: string): SectionDimensions {
  const normalized = text.replace(/[×xX]/g, 'x').replace(/\s+/g, '')
  const parts = normalized.split('x')
  if (parts.length !== 2) {
    throw new Error(`无法解析截面记号: ${JSON.stringify(text)}（期望形如 400x400，单位毫米）`)
  }
  const bMillimetres = Number(parts[0])
  const hMillimetres = Number(parts[1])
  if (
    !Number.isFinite(bMillimetres) ||
    !Number.isFinite(hMillimetres) ||
    bMillimetres <= 0 ||
    hMillimetres <= 0
  ) {
    throw new Error(`截面尺寸必须为正数: ${JSON.stringify(text)}`)
  }
  return { b: bMillimetres / 1000, h: hMillimetres / 1000 }
}

/**
 * 矩形截面的**主惯性矩**（相对 SAP2000 截面主轴 `(v, w)`）。
 *
 * 约定：`v` 沿截面**高** h 方向（SAP 第 2 轴），`w` 沿截面**宽** b 方向（SAP 第 3 轴）。
 *
 * - `A  = b·h`
 * - `Iv = h·b³/12` —— 绕 **v 轴**（绕高方向的轴，SAP `I22`）= **弱轴**弯曲
 * - `Iw = b·h³/12` —— 绕 **w 轴**（绕宽方向的轴，SAP `I33`）= **强轴**弯曲
 * - `J  ≈ a·b³/3·(1 − 0.63·b/a)`（矩形 Saint-Venant 近似）。
 */
export function rectanglePrincipalMoments(dimensions: SectionDimensions): PrincipalMoments {
  const { b, h } = dimensions
  return {
    A: b * h,
    Iv: (h * b ** 3) / 12,
    Iw: (b * h ** 3) / 12,
    J: rectTorsionConstant(b, h),
  }
}

/**
 * 把主惯性矩投影到任意一根截面轴 `target` 上：
 * `I(target) = Iv·(target·v)² + Iw·(target·w)²`。
 *
 * **新代码请直接用 `bio-struct-analysis` 的 `projectPrincipalMoments`**。
 */
export function projectPrincipalMoments(
  moments: PrincipalMoments,
  axes: { readonly v: Vector3; readonly w: Vector3 },
  target: Vector3,
): number {
  const cv = dot(target, axes.v)
  const cw = dot(target, axes.w)
  return moments.Iv * cv * cv + moments.Iw * cw * cw
}

/** 三维向量。 */
export type Vector3 = readonly [number, number, number]

/** 向量点积。 */
export function dot(a: Vector3, b: Vector3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
