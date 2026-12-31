/**
 * 设计截面 → 几何特性（A / Wx / Wy / ix / iy / Ix / Iy / Iω / It）。
 *
 * 复用 `bio-struct-analysis` 的形状注册表（与求解同一套公式），本模块只做：
 *  1. 统一文档截面与设计截面覆盖项；
 *  2. 推板件宽厚比（GB 50429-2007 表 5.2.1-1 的输入）；
 *  3. 把首版不支持的形状显式拒绝（不按 H 形等效）。
 *
 * 首版只支持双轴对称的 H / 箱形(方管) / 圆管；T 形、槽钢、角钢、Z 形、
 * 组合截面、实心圆等一律拒绝。上下翼缘不等的 H 截面几何特性按真实上下
 * 翼缘计算，但它是单轴对称，设计流程会显式跳过，不会拿上翼缘冒充全截面。
 */

import { createBuiltinSectionShapeRegistry, SECTION_PART_SHAPES } from '@building-in-one/bio-struct-analysis'
import type { FrameSection } from '@building-in-one/bio-struct-analysis'

import type { DesignSectionShape, AluminumSectionSpec } from './types.ts'

const SHAPES = createBuiltinSectionShapeRegistry()

/** 解析后的截面几何。 */
export interface DesignSectionGeometry {
  readonly shape: DesignSectionShape
  readonly sectionForm: 'doubly-symmetric' | 'single-symmetric' | 'asymmetric'
  readonly label: string
  readonly A: number
  readonly Wx: number
  readonly Wy: number
  readonly ix: number
  readonly iy: number
  readonly Ix: number
  readonly Iy: number
  /** 计算点厚度（mm）；用于表 4.3.4 的厚度分组。 */
  readonly thicknessMm: number
  /** 截面全高（m）：H/箱形取 h，圆管取 d。 */
  readonly height: number
  /** 受压翼缘厚（m）：H 取 tf，箱形/圆管取壁厚。 */
  readonly flangeThickness: number
  /** 翼缘宽（m）：H 取 b，箱形取 b，圆管取 d。 */
  readonly width: number
  /** H 形翼缘宽厚比 (b-twc)/tf（外伸半翼缘）；箱形/圆管缺省。 */
  readonly flangeRatio?: number
  /** 腹板高厚比。 */
  readonly webRatio?: number
  /** 圆管径厚比 D/t。 */
  readonly diameterRatio?: number
  /** 闭合截面（箱形/圆管）：整体稳定系数 φb=1.0，不计算弯扭参数。 */
  readonly closed: boolean
  /** 翘曲常数 Iω（m⁶）；仅 H 形使用，闭合截面为 0。 */
  readonly warpingConstant: number
  /** 扭转常数 It（m⁴）；仅 H 形使用，闭合截面为 0。 */
  readonly torsionConstant: number
}

export interface SectionFailure {
  readonly ok: false
  readonly reason: string
}

export type SectionOutcome = ({ readonly ok: true } & DesignSectionGeometry) | SectionFailure

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function requireParam(params: Readonly<Record<string, number>>, key: string, label: string): number | string {
  const value = params[key]
  return positive(value) ? value : `${label} 的 ${key} 必须是正的有限数（实际 ${String(value)}）`
}

/**
 * 文档截面 → 设计截面规格。只接受均匀单 part 的 I / box / rect-tube /
 * circle-tube；组合截面、polygon、T 形、槽钢、角钢、Z 形显式拒绝。
 */
export function sectionSpecOfDocument(section: FrameSection): AluminumSectionSpec | SectionFailure {
  if (section.kind === 'composite' || section.parts.length > 1) {
    return {
      ok: false,
      reason:
        `截面「${section.name}」是组合截面（${section.composite?.type ?? 'SRC'}，${section.parts.length} 个 part）：` +
        'GB 50429-2007 的构件验算只适用于单一铝合金截面；组合截面口径尚未实现，显式不支持。',
    }
  }
  const part = section.parts[0]
  if (part === undefined) return { ok: false, reason: `截面「${section.name}」没有 parts。` }
  if (!(SECTION_PART_SHAPES as readonly string[]).includes(String(part.shape))) {
    return {
      ok: false,
      reason:
        `截面「${section.name}」的 part 形状 ${JSON.stringify(part.shape)} 不在 v8 SectionPart 里` +
        `（可用：${SECTION_PART_SHAPES.join(' / ')}）。`,
    }
  }
  switch (part.shape) {
    case 'I':
      return {
        shape: 'h',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
          bb: part.bottomFlangeWidth,
          tb: part.bottomFlangeThickness,
        },
      }
    case 'box':
      return { shape: 'box', params: { b: part.width, h: part.height, t: part.wallThickness } }
    case 'rect-tube':
      return { shape: 'box', params: { b: part.outer, h: part.height ?? part.outer, t: part.thickness } }
    case 'circle-tube':
      return { shape: 'ring', params: { d: part.outer, t: part.thickness } }
    default:
      return {
        ok: false,
        reason:
          `截面「${section.name}」的 part 形状 ${JSON.stringify(part.shape)} 不在首版范围：` +
          'GB 50429-2007 首版只支持双轴对称 H 形（I）、箱形/方管（box / rect-tube）、圆管（circle-tube）；' +
          'T 形、槽钢、角钢、Z 形、实心圆与组合截面请改用受支持形状，或在构件覆盖项里指定设计截面。',
      }
  }
}

export function isSectionFailure(value: unknown): value is SectionFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { readonly ok?: unknown }).ok === false &&
    typeof (value as { readonly reason?: unknown }).reason === 'string'
  )
}

/** 把设计截面规格算成几何特性。 */
export function computeDesignSection(spec: AluminumSectionSpec): SectionOutcome {
  const shape = SHAPES.get(spec.shape)
  if (shape === undefined) return { ok: false, reason: `没有内置形状 ${JSON.stringify(spec.shape)} 的公式` }
  const params = spec.params
  let geometry: {
    readonly sectionForm: 'doubly-symmetric' | 'single-symmetric'
    readonly label: string
    readonly thicknessMm: number
    readonly height: number
    readonly width: number
    readonly flangeThickness: number
    readonly flangeRatio?: number
    readonly webRatio?: number
    readonly diameterRatio?: number
    readonly paramsForCompute: Readonly<Record<string, number>>
    readonly closed: boolean
    readonly warpingConstant: number
    readonly torsionConstant: number
  }
  if (spec.shape === 'h') {
    const h = requireParam(params, 'h', 'H 形铝合金')
    if (typeof h === 'string') return { ok: false, reason: h }
    const b = requireParam(params, 'b', 'H 形铝合金')
    if (typeof b === 'string') return { ok: false, reason: b }
    const tw = requireParam(params, 'tw', 'H 形铝合金')
    if (typeof tw === 'string') return { ok: false, reason: tw }
    const tf = requireParam(params, 'tf', 'H 形铝合金')
    if (typeof tf === 'string') return { ok: false, reason: tf }
    const bb = params['bb']
    const tb = params['tb']
    if (bb !== undefined && !positive(bb)) {
      return { ok: false, reason: `H 形铝合金下翼缘宽 bb 必须是正的有限数（实际 ${String(bb)}）` }
    }
    if (tb !== undefined && !positive(tb)) {
      return { ok: false, reason: `H 形铝合金下翼缘厚 tb 必须是正的有限数（实际 ${String(tb)}）` }
    }
    const bottomWidth = bb ?? b
    const bottomThickness = tb ?? tf
    const singleSymmetric = bottomWidth !== b || bottomThickness !== tf
    if (tw >= b || tw >= bottomWidth) {
      return {
        ok: false,
        reason:
          `H 形铝合金腹板厚 tw=${tw} m 不小于翼缘宽 b=${b} m / 下翼缘宽 bb=${bottomWidth} m，几何非法`,
      }
    }
    if (tf + bottomThickness >= h) {
      return {
        ok: false,
        reason:
          `H 形铝合金上下翼缘厚之和 ${tf + bottomThickness} m 不小于截面高 h=${h} m，几何非法`,
      }
    }
    const hw = h - tf - bottomThickness
    const h0 = h - (tf + bottomThickness) / 2
    // 单轴对称 I 的翘曲常数：Iω = (I_top·I_bottom)/(I_top+I_bottom)·h0²；
    // 等翼缘时退化为 b³·tf·h0²/24，与首版公式一致。
    const topFlangeIy = (b ** 3 * tf) / 12
    const bottomFlangeIy = (bottomWidth ** 3 * bottomThickness) / 12
    const warpingConstant =
      ((topFlangeIy * bottomFlangeIy) / (topFlangeIy + bottomFlangeIy)) * h0 * h0
    const torsionConstant =
      (b * tf ** 3 + bottomWidth * bottomThickness ** 3 + hw * tw ** 3) / 3
    geometry = {
      sectionForm: singleSymmetric ? 'single-symmetric' : 'doubly-symmetric',
      label: singleSymmetric
        ? `H ${(h * 1000).toFixed(0)}×上${(b * 1000).toFixed(0)}×${(tw * 1000).toFixed(1)}×${(tf * 1000).toFixed(1)}` +
          ` / 下${(bottomWidth * 1000).toFixed(0)}×${(bottomThickness * 1000).toFixed(1)}`
        : `H ${(h * 1000).toFixed(0)}×${(b * 1000).toFixed(0)}×${(tw * 1000).toFixed(1)}×${(tf * 1000).toFixed(1)}`,
      thicknessMm: Math.max(tf, bottomThickness, tw) * 1000,
      height: h,
      width: b,
      flangeThickness: tf,
      flangeRatio: Math.max((b - tw) / 2 / tf, (bottomWidth - tw) / 2 / bottomThickness),
      webRatio: hw / tw,
      paramsForCompute: { h, b, tw, tf, bb: bottomWidth, tb: bottomThickness },
      closed: false,
      warpingConstant,
      torsionConstant,
    }
  } else if (spec.shape === 'box') {
    const b = requireParam(params, 'b', '箱形')
    if (typeof b === 'string') return { ok: false, reason: b }
    const h = requireParam(params, 'h', '箱形')
    if (typeof h === 'string') return { ok: false, reason: h }
    const t = requireParam(params, 't', '箱形')
    if (typeof t === 'string') return { ok: false, reason: t }
    if (2 * t >= b || 2 * t >= h) {
      return { ok: false, reason: `箱形壁厚 t=${t} m 过大：2t 必须小于 b=${b} 与 h=${h}` }
    }
    const square = Math.abs(b - h) <= 1e-9
    geometry = {
      sectionForm: 'doubly-symmetric',
      label: square ? `方管 ${(b * 1000).toFixed(0)}×${(t * 1000).toFixed(1)}` : `箱形 ${(h * 1000).toFixed(0)}×${(b * 1000).toFixed(0)}×${(t * 1000).toFixed(1)}`,
      thicknessMm: t * 1000,
      height: h,
      width: b,
      flangeThickness: t,
      flangeRatio: (b - 2 * t) / t,
      webRatio: (h - 2 * t) / t,
      paramsForCompute: { b, h, t },
      closed: true,
      warpingConstant: 0,
      torsionConstant: 0,
    }
  } else {
    const d = requireParam(params, 'd', '圆管')
    if (typeof d === 'string') return { ok: false, reason: d }
    const t = requireParam(params, 't', '圆管')
    if (typeof t === 'string') return { ok: false, reason: t }
    if (2 * t >= d) return { ok: false, reason: `圆管壁厚 t=${t} m 过大：2t 必须小于外径 d=${d} m` }
    geometry = {
      sectionForm: 'doubly-symmetric',
      label: `圆管 ${(d * 1000).toFixed(0)}×${(t * 1000).toFixed(1)}`,
      thicknessMm: t * 1000,
      height: d,
      width: d,
      flangeThickness: t,
      diameterRatio: d / t,
      paramsForCompute: { d, t },
      closed: true,
      warpingConstant: 0,
      torsionConstant: 0,
    }
  }

  let computed
  try {
    computed = shape.compute(geometry.paramsForCompute)
  } catch (error) {
    return { ok: false, reason: `按形状 ${spec.shape} 算不出截面特性：${error instanceof Error ? error.message : String(error)}` }
  }
  const A = computed.A
  const Ix = computed.Iw
  const Iy = computed.Iv
  const Wx = computed.Ww
  const Wy = computed.Wv
  if (!positive(A) || !positive(Ix) || !positive(Iy) || !positive(Wx) || !positive(Wy)) {
    return { ok: false, reason: '截面特性 A/Iw/Iv/Ww/Wv 必须是正的有限数；请检查截面参数。' }
  }
  return {
    ok: true,
    shape: spec.shape,
    sectionForm: geometry.sectionForm,
    label: geometry.label,
    A,
    Wx,
    Wy,
    ix: Math.sqrt(Ix / A),
    iy: Math.sqrt(Iy / A),
    Ix,
    Iy,
    thicknessMm: geometry.thicknessMm,
    height: geometry.height,
    width: geometry.width,
    flangeThickness: geometry.flangeThickness,
    ...(geometry.flangeRatio === undefined ? {} : { flangeRatio: geometry.flangeRatio }),
    ...(geometry.webRatio === undefined ? {} : { webRatio: geometry.webRatio }),
    ...(geometry.diameterRatio === undefined ? {} : { diameterRatio: geometry.diameterRatio }),
    closed: geometry.closed,
    warpingConstant: geometry.warpingConstant,
    torsionConstant: geometry.torsionConstant,
  }
}
