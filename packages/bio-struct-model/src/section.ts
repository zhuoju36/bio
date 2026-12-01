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

import { projectMomentOnAxis, rectTorsionConstant } from '@building-in-one/bio-struct-analysis'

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

/** 截面的主惯性矩（相对截面自身的两个主轴 u、v）。 */
export interface PrincipalMoments {
  /** 面积（m²） */
  readonly A: number
  /** 绕 u 轴（宽方向）的惯性矩（m⁴）—— 强轴 */
  readonly Iu: number
  /** 绕 v 轴（高方向）的惯性矩（m⁴）—— 弱轴 */
  readonly Iv: number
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
 * 矩形截面的**主惯性矩**（相对截面自身的两个主轴）。
 *
 * 约定：`u` 沿截面**宽** b 方向，`v` 沿截面**高** h 方向。
 *
 * - `A  = b·h`
 * - `Iu = b·h³/12` —— 绕 **u 轴**（即绕宽方向的轴）= **强轴**弯曲
 * - `Iv = h·b³/12` —— 绕 **v 轴**（即绕高方向的轴）= **弱轴**弯曲
 * - `J  ≈ a·b³/3·(1 − 0.63·b/a)`（矩形 Saint-Venant 近似；`a = max(b,h)`
 *   为长边、`b = min(b,h)` 为短边，因此对 b/h 互换**严格对称**）
 *
 * > ⚠️ 这里给的是**主惯性矩**，不是某个局部坐标系下的 Iy/Iz。
 * > 局部轴是**求解器相关**的（femrs 对水平杆件与竖杆件的局部 y 轴取法不同），
 * > 因此由**求解器适配层**按其局部轴约定投影，见 {@link projectPrincipalMoments}。
 *
 * 验算（300×600 的梁，b=0.3 宽、h=0.6 高）：
 * 强轴 `Iu = 0.3×0.6³/12 = 5.4e-3 m⁴`，弱轴 `Iv = 0.6×0.3³/12 = 1.35e-3 m⁴`；
 * `J ≈ 0.6×0.3³/3×(1−0.63×0.3/0.6) = 3.699e-3 m⁴`。
 * （旧实现写死 `0.229·b·h³`，把长边当成了立方项：300×600 时给出 4 倍偏大的
 * 扭转常数，且 b/h 互换后结果不同。0.229 只是长宽比 2 时的级数首项系数，
 * 不是通用常数。）
 */
export function rectanglePrincipalMoments(dimensions: SectionDimensions): PrincipalMoments {
  const { b, h } = dimensions
  return {
    A: b * h,
    Iu: (b * h ** 3) / 12,
    Iv: (h * b ** 3) / 12,
    J: rectTorsionConstant(b, h),
  }
}

/**
 * 把主惯性矩投影到任意一组正交轴中的**一根轴**上。
 *
 * 截面在主轴 u、v 上的惯性矩为 Iu、Iv，则绕任意轴 n 的惯性矩为
 *
 * ```
 * I(n) = Iu·(n·u)² + Iv·(n·v)²
 * ```
 *
 * 校验：n = u → Iu ✓；n = v → Iv ✓；n = (u+v)/√2 → (Iu+Iv)/2 ✓（垂直轴定理）。
 *
 * 这让适配层可以把自己的局部轴约定与截面的主轴**解耦**——
 * 换求解器只需要换投影，截面数据不变。
 *
 * **实现已迁到 `@building-in-one/bio-struct-analysis` 的 `geometry.ts`**（ADR-0021 §5.4）：
 * 公式原先在本文件与 `stress.ts` 各有一份复制，改一处时另一处没有测试会失败。
 * 这里保留同名导出只是为了不破坏已有调用方（`derive.test.ts` / `model.test.ts`
 * 仍按"单轴、返回 number"调用）；**新代码请直接用 geometry.ts 的
 * `projectPrincipalMoments`（一次给出目标基上的两个分量）**。
 */
export function projectPrincipalMoments(
  moments: PrincipalMoments,
  axes: { readonly u: Vector3; readonly v: Vector3 },
  target: Vector3,
): number {
  return projectMomentOnAxis(moments, axes, target)
}

/** 三维向量。 */
export type Vector3 = readonly [number, number, number]

/** 向量点积。 */
export function dot(a: Vector3, b: Vector3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
