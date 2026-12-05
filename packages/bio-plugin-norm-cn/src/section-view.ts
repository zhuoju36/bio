/**
 * **v8 截面 parts → 规范验算用的几何视图**。
 *
 * ADR-0059 之后，文档里没有 `{shape, params, properties}` 这种"截面形状对象"了：
 * 截面是 `FrameSection.parts` 的组合。规范插件（GB 50017 钢框架）需要的只是
 * `W / Wpl / As / 厚度 / 主轴转角`，因此这里做一次**单向投影**：
 *
 * - 均匀截面（恰好 1 个 part，`kind: 'uniform'`）→ 与形状注册表同名的一组参数；
 * - 组合截面（SRC / CFST，≥2 part）→ 标记为 `composite`，**不猜**单一强度；
 * - `rebar-layer` → 不是钢截面，规范钢验算显式不支持。
 *
 * 为什么不让容量函数直接读 parts：那会把"哪个 part 算 W"的口径散到每个公式里，
 * 而组合截面的换算截面（E·I）与**承载力**的塑性中和轴不是一回事（后者需要材料
 * 强度比）。集中在这里，组合截面只输出"能识别、不误算"。
 *
 * ## 单位
 *
 * 文档 parts 的几何是**米**；`params` 直接给米（形状注册表与派生层同一口径）。
 * 厚度（GB 50017 表 4.4.1 的分组）是**毫米**，只在这一层换算一次。
 */

import { SECTION_PART_SHAPES } from '@building-in-one/bio-struct-analysis'
import type { FrameSection, SectionPart } from '@building-in-one/bio-struct-analysis'

/** 规范验算可用的截面形状（形状注册表内的名字）。 */
export type NormSectionShape = 'rect' | 'circle' | 'ring' | 'box' | 'h'

/** 形状参数（米）；键名与形状注册表一致。 */
export type NormSectionParams = Readonly<Record<string, number>>

/** 一个可交给规范公式的截面视图。 */
export interface NormSection {
  readonly id: string
  readonly name: string
  readonly shape: NormSectionShape
  readonly params: NormSectionParams
  /** 主轴转角（rad）；v8 的 parts 全是轴对齐几何，恒为 0。 */
  readonly principalAngle: number
  /** 计算点厚度（mm）与取值依据；推不出时省略。 */
  readonly thicknessMm?: number
  readonly thicknessBasis?: string
  /** 组合截面标识：只用于"显式不支持"，不给任何承载力。 */
  readonly composite?: { readonly type: 'SRC' | 'CFST' }
}

/** 截面视图解析结果：成功给几何，失败给可操作原因 + 稳定错误码。 */
export type NormSectionViewOutcome =
  | { readonly ok: true; readonly section: NormSection; readonly materialIds: readonly string[] }
  | { readonly ok: false; readonly code: string; readonly reason: string }

function partThickness(part: SectionPart): { readonly mm: number; readonly basis: string } {
  switch (part.shape) {
    case 'rect':
      return {
        mm: Math.min(part.width, part.height) * 1000,
        basis: '矩形截面较小边 min(b, h)',
      }
    case 'circle':
      return { mm: part.diameter * 1000, basis: '圆截面直径 d' }
    case 'circle-tube':
      return { mm: part.thickness * 1000, basis: '圆管壁厚 t' }
    case 'rect-tube':
      return { mm: part.thickness * 1000, basis: '方管壁厚 t' }
    case 'I':
      return {
        mm: Math.max(part.flangeThickness, part.webThickness) * 1000,
        basis: 'H 型钢较厚板件 max(tf, tw)',
      }
    case 'box':
      return { mm: part.wallThickness * 1000, basis: '箱形截面壁厚 t' }
    case 'rebar-layer':
      return { mm: part.barDiameter * 1000, basis: '钢筋直径 d' }
  }
}

function partView(part: SectionPart): { readonly shape: NormSectionShape; readonly params: NormSectionParams } {
  switch (part.shape) {
    case 'rect':
      return { shape: 'rect', params: { b: part.width, h: part.height } }
    case 'circle':
      return { shape: 'circle', params: { d: part.diameter } }
    case 'circle-tube':
      return { shape: 'ring', params: { d: part.outer, t: part.thickness } }
    case 'rect-tube':
      return {
        shape: 'box',
        params: { b: part.outer, h: part.height ?? part.outer, t: part.thickness },
      }
    case 'I':
      return {
        shape: 'h',
        params: {
          h: part.height,
          b: part.flangeWidth,
          tw: part.webThickness,
          tf: part.flangeThickness,
        },
      }
    case 'box':
      return { shape: 'box', params: { b: part.width, h: part.height, t: part.wallThickness } }
    case 'rebar-layer': {
      // 钢筋层不是钢截面。形状注册表没有这个"形状"；这里以不可用的形态占位，
      // 由调用方按 `rebar` 显式拒绝（不会算出 W）。
      return {
        shape: 'circle',
        params: { d: part.barDiameter },
      }
    }
  }
}

/**
 * v8 框架截面 → 规范几何视图。
 *
 * **显式失败**而不是猜：
 * - 组合截面（SRC/CFST）→ `composite-section-unsupported`（规范验算没有覆盖）；
 * - `rebar-layer` → `rebar-section-unsupported`（GB 50017 不按钢筋层截面验算）；
 * - parts 为空 / 多 part 但 kind 写 uniform → `section-parts-inconsistent`。
 */
export function normSectionOf(section: FrameSection): NormSectionViewOutcome {
  const parts = section.parts
  if (!Array.isArray(parts) || parts.length === 0) {
    return {
      ok: false,
      code: 'section-parts-empty',
      reason:
        `截面「${section.name}」（id ${section.id}）的 parts 为空：v8 截面必须由至少一个 part 组成，` +
        '没有几何就算不出 W / Wpl / As。',
    }
  }
  const materialIds = [...new Set(parts.map((part) => part.materialId))]
  if (section.kind === 'composite' || parts.length > 1) {
    const type = section.composite?.type ?? 'SRC'
    return {
      ok: false,
      code: 'composite-section-unsupported',
      reason:
        `截面「${section.name}」（id ${section.id}）是组合截面（${type}，${parts.length} 个 part）：` +
        'GB 50017-2017 的 M_pl = Wpl·fy / M_e = W·f 只适用于单一钢材截面；' +
        '组合截面（SRC/CFST）的塑性中和轴取决于各 part 的材料强度比，本插件尚未实现该验算口径。' +
        '已显式不支持，不会用均质截面公式或"取主材"凑一个承载力。',
    }
  }
  const part = parts[0]!
  if (!(SECTION_PART_SHAPES as readonly string[]).includes(String(part.shape))) {
    return {
      ok: false,
      code: 'section-shape-unknown',
      reason:
        `截面「${section.name}」（id ${section.id}）的 part ${part.id} 形状 ` +
        `${JSON.stringify((part as { readonly shape?: unknown }).shape)} 不在 v8 的 SectionPart 里` +
        `（可用：${SECTION_PART_SHAPES.join(' / ')}）。`,
    }
  }
  if (part.shape === 'rebar-layer') {
    return {
      ok: false,
      code: 'rebar-section-unsupported',
      reason:
        `截面「${section.name}」（id ${section.id}）是钢筋层截面：` +
        'GB 50017-2017 的钢构件抗弯验算不适用于钢筋层（它不是型钢截面），本插件显式不支持。',
    }
  }
  const view = partView(part)
  for (const [key, value] of Object.entries(view.params)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return {
        ok: false,
        code: 'section-params-invalid',
        reason:
          `截面「${section.name}」（id ${section.id}）的 part ${part.id} 尺寸 ${key}=${String(value)} ` +
          '不是正的有限数（米）：NaN / 非正尺寸会让截面特性失去物理意义，不能进入承载力计算。',
      }
    }
  }
  const thickness = partThickness(part)
  return {
    ok: true,
    materialIds,
    section: {
      id: section.id,
      name: section.name,
      shape: view.shape,
      params: view.params,
      principalAngle: 0,
      thicknessMm: thickness.mm,
      thicknessBasis: thickness.basis,
    },
  }
}

/**
 * 形状参数（米）→ 计算点厚度（mm）；变截面插值段用。
 *
 * 口径与 {@link partThickness} 完全一致（同一张表），只是输入从 part 换成
 * `shape + params`。
 */
export function normThicknessOf(
  shape: NormSectionShape,
  params: NormSectionParams,
): { readonly mm: number; readonly basis: string } | undefined {
  const value = (key: string): number | undefined => {
    const raw = params[key]
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : undefined
  }
  switch (shape) {
    case 'rect': {
      const b = value('b')
      const h = value('h')
      if (b === undefined || h === undefined) return undefined
      return { mm: Math.min(b, h) * 1000, basis: '矩形截面较小边 min(b, h)' }
    }
    case 'circle': {
      const d = value('d')
      return d === undefined ? undefined : { mm: d * 1000, basis: '圆截面直径 d' }
    }
    case 'ring': {
      const t = value('t')
      return t === undefined ? undefined : { mm: t * 1000, basis: '圆管壁厚 t' }
    }
    case 'box': {
      const t = value('t')
      return t === undefined ? undefined : { mm: t * 1000, basis: '箱形截面壁厚 t' }
    }
    case 'h': {
      const tf = value('tf')
      const tw = value('tw')
      if (tf === undefined && tw === undefined) return undefined
      return {
        mm: Math.max(tf ?? 0, tw ?? 0) * 1000,
        basis: 'H 型钢较厚板件 max(tf, tw)',
      }
    }
  }
}

/**
 * 组合截面识别（用于"显式不支持"的错误码与跳过原因，不参与承载力）。
 *
 * 与 {@link normSectionOf} 的区别：这里对**任意**截面都能回答"是不是组合"，
 * 供材料解析先判断——组合截面在取材料表之前就要拒绝，而不是先猜主材。
 */
export function compositeTypeOf(section: FrameSection): 'SRC' | 'CFST' | undefined {
  if (section.kind !== 'composite' && section.parts.length <= 1) return undefined
  return section.composite?.type ?? 'SRC'
}
