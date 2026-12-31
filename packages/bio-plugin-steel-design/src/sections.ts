/**
 * 设计截面 → 几何特性（A / Wx / Wy / ix / iy）与板件宽厚比。
 *
 * ## 为什么复用 `bio-struct-analysis` 的形状注册表
 *
 * H / 箱形 / 圆管的面积、惯性矩、截面模量公式已经在
 * `section-shapes.ts` 里实现并被派生层、应力层、规范插件共用。再抄一份
 * 必然漂移（同一根 H 型钢在求解与验算里得到两个 `Wx`，而且不会有报错）。
 * 本模块只做三件注册表不负责的事：
 *
 *  1. 把**设计截面覆盖项**（`SteelSectionSpec`）与文档截面统一成同一形状；
 *  2. 从参数表推**板件宽厚比**（GB 50017-2017 表 3.5.1 的输入）；
 *  3. 把「首版不适用」的形状/构造显式拒绝（不静默按矩形等效）。
 *
 * ## 坐标口径（与派生层一致）
 *
 * `Iw` 绕 w 轴（沿 b 方向）= 强轴；`Iv` 绕 v 轴（沿 h 方向）= 弱轴。
 * 对双轴对称截面 `W1x = Ww = Iw/(h/2)`、`W1y = Wv = Iv/(b/2)`。
 * 本插件只接受**双轴对称**截面（H 等翼缘、箱形、圆管）；单轴对称/斜主轴
 * 截面（含上下翼缘不等的 I 截面）在 `memberDesign` 之前显式拒绝，因为
 * 8.2.1-4（单轴对称补充验算）与主轴投影不在首版范围。几何特性仍按真实的
 * 上下翼缘计算，绝不用上翼缘冒充下翼缘。
 */

import { createBuiltinSectionShapeRegistry } from '@building-in-one/bio-struct-analysis'
import { SECTION_PART_SHAPES } from '@building-in-one/bio-struct-analysis'
import type { FrameSection, SectionPart } from '@building-in-one/bio-struct-analysis'

import type { DesignSectionShape, SteelSectionSpec } from './types.ts'

/** 形状注册表（无状态、可安全共享；与派生层同一份公式）。 */
const SHAPES = createBuiltinSectionShapeRegistry()

/** 解析后的截面几何。 */
export interface DesignSectionGeometry {
  readonly shape: DesignSectionShape
  /**
   * 截面形式：双轴对称 / 单轴对称 / 无对称轴。
   *
   * GB 50017 首版的截面分类（表 3.5.1）、压弯稳定（8.2.5）、抗震构造宽厚比
   * （8.3.2）都只对双轴对称截面实现；设计入口用这个字段**显式**拦下后三类，
   * 不按 H 形套公式。
   */
  readonly sectionForm: 'doubly-symmetric' | 'single-symmetric' | 'asymmetric'
  readonly label: string
  /** 面积（m²）。 */
  readonly A: number
  /** 强轴（u）弹性截面模量（m³）。 */
  readonly Wx: number
  /** 弱轴（v）弹性截面模量（m³）。 */
  readonly Wy: number
  /** 强轴回转半径（m）。 */
  readonly ix: number
  /** 弱轴回转半径（m）。 */
  readonly iy: number
  /** 绕强轴惯性矩（m⁴）。 */
  readonly Ix: number
  /** 绕弱轴惯性矩（m⁴）。 */
  readonly Iy: number
  /** 计算点厚度（mm）；用于 GB 50017-2017 表 4.4.1 的厚度分组。 */
  readonly thicknessMm: number
  /** 截面全高（m）：H/箱形取 h，圆管取 d。 */
  readonly height: number
  /** 受压翼缘厚（m）：H 取 tf，箱形/圆管取壁厚（φb 只对 H 用）。 */
  readonly flangeThickness: number
  /** 板件宽厚比（表 3.5.1 的输入）。 */
  readonly flangeRatio?: number
  readonly webRatio?: number
  /** 圆管径厚比 D/t。 */
  readonly diameterRatio?: number
  /** 塑性截面模量绕强轴（m³）；H 型钢由形状公式按真实上下翼缘给出。 */
  readonly plasticModulusW?: number
  /** 塑性截面模量绕弱轴（m³）；H 型钢由形状公式按真实上下翼缘给出。 */
  readonly plasticModulusV?: number
}

/** 截面解析失败：可操作原因（缺什么、支持什么）。 */
export interface SectionFailure {
  readonly ok: false
  readonly reason: string
}

export type SectionOutcome =
  | ({ readonly ok: true } & DesignSectionGeometry)
  | SectionFailure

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
 * 只接受 h / box / ring 三种形状；`circle`（实心圆）不是钢结构常用截面，
 * 也不在任务书范围，显式拒绝而不是当圆管算。
 */
export function sectionSpecOfDocument(section: FrameSection): SteelSectionSpec | SectionFailure {
  // v8：截面是 parts 组合。首版设计只接受**均匀单 part** 的三种双轴对称形状；
  // 组合截面（SRC/CFST）的塑性/稳定验算需要各 part 的强度与几何，尚未实现，
  // 显式拒绝而不是"取主材"算一个均质截面。
  if (section.kind === 'composite' || section.parts.length > 1) {
    return {
      ok: false,
      reason:
        `截面「${section.name}」是组合截面（${section.composite?.type ?? 'SRC'}，${section.parts.length} 个 part）：` +
        'GB 50017-2017 的压弯 / 拉弯 / 稳定验算只适用于单一钢材截面；' +
        '组合截面的验算口径尚未实现，本插件显式不支持（不会按主材当均质截面算）。',
    }
  }
  const part = section.parts[0]
  if (part === undefined) {
    return { ok: false, reason: `截面「${section.name}」没有 parts：v8 截面至少要有一个 part。` }
  }
  if ((part as { readonly shape?: unknown }).shape === 'polygon') {
    return {
      ok: false,
      reason:
        `截面「${section.name}」的 part 形状是 polygon（v7 自定义轮廓）：` +
        'v8 当前不支持 polygon part，钢设计的 A / W / 宽厚比无据可取；' +
        '已显式不支持，不会静默按矩形或箱形计算。请改用已注册的 part 形状，' +
        '或在构件覆盖项里指定设计截面。',
    }
  }
  if (!(SECTION_PART_SHAPES as readonly string[]).includes(String(part.shape))) {
    return {
      ok: false,
      reason:
        `截面「${section.name}」的 part 形状 ${JSON.stringify(part.shape)} 不在 v8 的 SectionPart 里` +
        `（可用：${SECTION_PART_SHAPES.join(' / ')}）。`,
    }
  }
  return specOfPart(part, section.name)
}

function specOfPart(part: SectionPart, sectionName: string): SteelSectionSpec | SectionFailure {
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
      return {
        shape: 'box',
        params: { b: part.width, h: part.height, t: part.wallThickness },
      }
    case 'rect-tube':
      return {
        shape: 'box',
        params: { b: part.outer, h: part.height ?? part.outer, t: part.thickness },
      }
    case 'circle-tube':
      return { shape: 'ring', params: { d: part.outer, t: part.thickness } }
    case 'tee':
      return {
        shape: 'tee',
        params: {
          h: part.height,
          bf: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
      }
    case 'channel':
    case 'zed':
      return {
        shape: part.shape,
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
      }
    case 'angle':
      return { shape: 'angle', params: { a: part.legA, b: part.legB, t: part.thickness } }
    default:
      return {
        ok: false,
        reason:
          `截面「${sectionName}」的 part 形状 ${JSON.stringify(part.shape)} 不在首版范围：` +
          '钢结构设计首版支持 H 型钢（I）、箱形/方管（box / rect-tube）、圆管（circle-tube）、' +
          'T 形（tee）、槽钢（channel）、角钢（angle）、Z 形（zed）；' +
          '实心圆、钢筋层、组合截面请改用受支持的形状，或在构件覆盖项里指定设计截面。' +
          'v7 的 polygon（自定义轮廓）在 v8 没有 part，显式不支持，不会按矩形等效。',
      }
  }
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

/** 把设计截面规格算成几何特性。 */
export function computeDesignSection(spec: SteelSectionSpec): SectionOutcome {
  const shape = SHAPES.get(spec.shape)
  if (shape === undefined) {
    return { ok: false, reason: `没有内置形状 ${JSON.stringify(spec.shape)} 的公式` }
  }
  const params = spec.params
  let geometry: {
    readonly sectionForm: 'doubly-symmetric' | 'single-symmetric' | 'asymmetric'
    readonly label: string
    readonly thicknessMm: number
    readonly height: number
    readonly flangeThickness: number
    readonly flangeRatio?: number
    readonly webRatio?: number
    readonly diameterRatio?: number
    readonly paramsForCompute: Readonly<Record<string, number>>
  }
  if (spec.shape === 'h') {
    const h = requireParam(params, 'h', 'H 型钢')
    if (typeof h === 'string') return { ok: false, reason: h }
    const b = requireParam(params, 'b', 'H 型钢')
    if (typeof b === 'string') return { ok: false, reason: b }
    const tw = requireParam(params, 'tw', 'H 型钢')
    if (typeof tw === 'string') return { ok: false, reason: tw }
    const tf = requireParam(params, 'tf', 'H 型钢')
    if (typeof tf === 'string') return { ok: false, reason: tf }
    const bb = params['bb']
    const tb = params['tb']
    if (bb !== undefined && !positive(bb)) {
      return { ok: false, reason: `H 型钢下翼缘宽 bb 必须是正的有限数（实际 ${String(bb)}）` }
    }
    if (tb !== undefined && !positive(tb)) {
      return { ok: false, reason: `H 型钢下翼缘厚 tb 必须是正的有限数（实际 ${String(tb)}）` }
    }
    const bottomWidth = bb ?? b
    const bottomThickness = tb ?? tf
    const singleSymmetric = bottomWidth !== b || bottomThickness !== tf
    if (tw >= b || tw >= bottomWidth) {
      return {
        ok: false,
        reason:
          `H 型钢腹板厚 tw=${tw} m 不小于翼缘宽 b=${b} m / 下翼缘宽 bb=${bottomWidth} m，几何非法`,
      }
    }
    if (tf + bottomThickness >= h) {
      return {
        ok: false,
        reason:
          `H 型钢上、下翼缘厚之和 ${tf + bottomThickness} m 不小于截面高 h=${h} m，几何非法`,
      }
    }
    geometry = {
      sectionForm: singleSymmetric ? 'single-symmetric' : 'doubly-symmetric',
      label: singleSymmetric
        ? `H ${(h * 1000).toFixed(0)}×上${(b * 1000).toFixed(0)}×${(tw * 1000).toFixed(1)}×${(tf * 1000).toFixed(1)}` +
          ` / 下${(bottomWidth * 1000).toFixed(0)}×${(bottomThickness * 1000).toFixed(1)}`
        : `H ${(h * 1000).toFixed(0)}×${(b * 1000).toFixed(0)}×${(tw * 1000).toFixed(1)}×${(tf * 1000).toFixed(1)}`,
      thicknessMm: Math.max(tf, bottomThickness, tw) * 1000,
      height: h,
      flangeThickness: tf,
      // 单轴对称时上下翼缘宽厚比不同；整根构件会被显式跳过，这里给出两者较大值，
      // 避免任何下游用上翼缘冒充受压翼缘。
      flangeRatio: Math.max((b - tw) / 2 / tf, (bottomWidth - tw) / 2 / bottomThickness),
      webRatio: (h - tf - bottomThickness) / tw,
      paramsForCompute: { h, b, tw, tf, bb: bottomWidth, tb: bottomThickness },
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
      label: square
        ? `方管 ${(b * 1000).toFixed(0)}×${(t * 1000).toFixed(1)}`
        : `箱形 ${(h * 1000).toFixed(0)}×${(b * 1000).toFixed(0)}×${(t * 1000).toFixed(1)}`,
      thicknessMm: t * 1000,
      height: h,
      flangeThickness: t,
      flangeRatio: (b - 2 * t) / t,
      webRatio: (h - 2 * t) / t,
      paramsForCompute: { b, h, t },
    }
  } else if (spec.shape === 'ring') {
    const d = requireParam(params, 'd', '圆管')
    if (typeof d === 'string') return { ok: false, reason: d }
    const t = requireParam(params, 't', '圆管')
    if (typeof t === 'string') return { ok: false, reason: t }
    if (2 * t >= d) {
      return { ok: false, reason: `圆管壁厚 t=${t} m 过大：2t 必须小于外径 d=${d} m` }
    }
    geometry = {
      sectionForm: 'doubly-symmetric',
      label: `圆管 ${(d * 1000).toFixed(0)}×${(t * 1000).toFixed(1)}`,
      thicknessMm: t * 1000,
      height: d,
      flangeThickness: t,
      diameterRatio: d / t,
      paramsForCompute: { d, t },
    }
  } else if (spec.shape === 'tee' || spec.shape === 'channel' || spec.shape === 'zed') {
    const shapeName = spec.shape === 'tee' ? 'T 形' : spec.shape === 'channel' ? '槽钢' : 'Z 形'
    const h = requireParam(params, 'h', shapeName)
    if (typeof h === 'string') return { ok: false, reason: h }
    const bKey = spec.shape === 'tee' ? 'bf' : 'b'
    const b = requireParam(params, bKey, shapeName)
    if (typeof b === 'string') return { ok: false, reason: b }
    const tw = requireParam(params, 'tw', shapeName)
    if (typeof tw === 'string') return { ok: false, reason: tw }
    const tf = requireParam(params, 'tf', shapeName)
    if (typeof tf === 'string') return { ok: false, reason: tf }
    if (tw > b) {
      return { ok: false, reason: `${shapeName}腹板厚 tw=${tw} m 大于翼缘宽 ${bKey}=${b} m，翼缘伸不出腹板` }
    }
    const webNet = spec.shape === 'tee' ? h - tf : h - 2 * tf
    if (!(webNet > 0)) {
      return {
        ok: false,
        reason: `${shapeName}翼缘厚 ${spec.shape === 'tee' ? 'tf' : '2·tf'}=${spec.shape === 'tee' ? tf : 2 * tf} m 不小于截面高 h=${h} m，腹板净高为 0 / 负`,
      }
    }
    const flangeOutstand = spec.shape === 'tee' ? (b - tw) / 2 : b - tw
    geometry = {
      sectionForm: 'single-symmetric',
      label:
        `${shapeName} ${(h * 1000).toFixed(0)}×${(b * 1000).toFixed(0)}×` +
        `${(tw * 1000).toFixed(1)}×${(tf * 1000).toFixed(1)}`,
      thicknessMm: Math.max(tf, tw) * 1000,
      height: h,
      flangeThickness: tf,
      flangeRatio: flangeOutstand / tf,
      webRatio: webNet / tw,
      paramsForCompute: { h, [bKey]: b, tw, tf },
    }
  } else {
    const a = requireParam(params, 'a', '角钢')
    if (typeof a === 'string') return { ok: false, reason: a }
    const b = requireParam(params, 'b', '角钢')
    if (typeof b === 'string') return { ok: false, reason: b }
    const t = requireParam(params, 't', '角钢')
    if (typeof t === 'string') return { ok: false, reason: t }
    if (!(t <= a && t <= b)) {
      return { ok: false, reason: `角钢肢厚 t=${t} m 必须不大于两肢长（a=${a}、b=${b}）` }
    }
    geometry = {
      sectionForm: 'asymmetric',
      label: `角钢 L${(a * 1000).toFixed(0)}×${(b * 1000).toFixed(0)}×${(t * 1000).toFixed(1)}`,
      thicknessMm: t * 1000,
      height: a,
      flangeThickness: t,
      paramsForCompute: { a, b, t },
    }
  }

  let computed
  try {
    computed = shape.compute(geometry.paramsForCompute)
  } catch (error) {
    return {
      ok: false,
      reason:
        `按形状 ${spec.shape} 算不出截面特性：` +
        (error instanceof Error ? error.message : String(error)),
    }
  }
  const A = computed.A
  const Ix = computed.Iw
  const Iy = computed.Iv
  const Wx = computed.Ww
  const Wy = computed.Wv
  const plasticModulusW =
    spec.shape === 'h' && typeof computed.WplW === 'number' && Number.isFinite(computed.WplW)
      ? computed.WplW
      : undefined
  const plasticModulusV =
    spec.shape === 'h' && typeof computed.WplV === 'number' && Number.isFinite(computed.WplV)
      ? computed.WplV
      : undefined
  if (!positive(A) || !positive(Ix) || !positive(Iy) || !positive(Wx) || !positive(Wy)) {
    return {
      ok: false,
      reason:
        '截面特性 A/Iw/Iv/Ww/Wv 必须是正的有限数；形状公式返回了非法值，' +
        '请检查截面参数是否物理可行。',
    }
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
    flangeThickness: geometry.flangeThickness,
    ...(geometry.flangeRatio === undefined ? {} : { flangeRatio: geometry.flangeRatio }),
    ...(geometry.webRatio === undefined ? {} : { webRatio: geometry.webRatio }),
    ...(geometry.diameterRatio === undefined ? {} : { diameterRatio: geometry.diameterRatio }),
    ...(plasticModulusW === undefined ? {} : { plasticModulusW }),
    ...(plasticModulusV === undefined ? {} : { plasticModulusV }),
  }
}
