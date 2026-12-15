/**
 * 截面承载力**纯函数**：`(截面几何, 材料, 规范牌号) → 承载力`。
 *
 * 这一层只做三件被规范条文与塑性铰单元共用的事：
 *
 *  - 从 `FrameSectionDef` 解析**几何量**（`WplV/WplW`、`Wv/Ww`、`Asv/Asw`）；
 *  - 从 `strengths.ts` 取**规范强度设计值**（按截面可推出的板厚分组）；
 *  - 相乘，返回 SI 单位（N·m / N）的承载力，或**说明为什么给不出**。
 *
 * ## 为什么返回 `undefined` 而不是抛异常
 *
 * 调用方是规范判据（`checks.ts`）与工具/计算书。判据面对的是**用户打开的文档**，
 * 缺字段、`NaN`、未知形状都是正常输入，必须变成一条可读的 `skipped`，
 * 而不是让整个验算崩掉（AGENTS §3）。因此这里用判别联合
 * {@link CapacityOutcome} 给出**可操作的原因**，窄包装函数再折成
 * `undefined`（`undefined = 不猜`，不是"承载力为 0"）。
 *
 * ## 不引入分项系数以外的隐含假定
 *
 * 这里只做乘法：`M_pl = Wpl·fy`、`M_e = W·f`、`V = fv·As`。
 * 塑性发展系数 γ、稳定系数 φ、混凝土正截面受压区高度等**属于条文**，
 * 由判据显式写出并记录在 `inputs` 里；本文件不替它们选值。
 *
 * ## 与派生层的关系
 *
 * `WplV/WplW` 由 `bio-struct-analysis` 的形状注册表计算（v19 起
 * `ComputedSection` 有这两个字段，复合截面显式不给）。本文件**不重写**形状公式：
 * 按 `section.shape` 调 `createBuiltinSectionShapeRegistry()`，与派生层用同一份
 * 几何实现。显式 `properties` 是权威值：给了 `properties` 就**不再**按 params
 * 重算 `Wv/Ww/Asv/Asw`，只在 `properties` 里缺 `WplV/WplW` 时明确说"给不出"。
 */

import { createBuiltinSectionShapeRegistry } from '@building-in-one/bio-struct-analysis'
import type { FrameSection, StructMaterial } from '@building-in-one/bio-struct-analysis'

import { normSectionOf } from './section-view.ts'
import type { NormSection } from './section-view.ts'
import {
  listSteelGrades,
  normalizeSteelGrade,
  STEEL_STRENGTH_TABLE_SOURCE,
  steelStrength,
  steelStrengthConservative,
} from './strengths.ts'
import type { SteelStrength } from './strengths.ts'

/** 双轴弯矩承载力（N·m，与局部 (u, v, w) / plasticHinge { my, mz } 口径对齐）。 */
export interface MomentCapacity {
  /** 绕局部 v 轴（SAP 2，高轴/弱轴）的塑性/弹性弯矩容量。 */
  readonly my: number
  /** 绕局部 w 轴（SAP 3，宽轴/强轴）的弯矩容量。 */
  readonly mz: number
}

/** 双轴抗剪承载力（N）。 */
export interface ShearCapacity {
  readonly vv: number
  readonly vw: number
}

/** 可选的强度分组输入。 */
export interface CapacityOptions {
  /**
   * 计算点厚度（mm），用于选 GB 50017-2017 表 4.4.1 的厚度分组。
   *
   * 省略时按截面几何自动推（见 {@link sectionThicknessMm}）；推不出时
   * 用**最厚一档**（强度最低，保守），并在输入快照里记录 `thicknessAssumed`。
   */
  readonly thicknessMm?: number
}

/** 成功：值 + 可写进计算书的输入快照。 */
export interface CapacitySuccess<T> {
  readonly available: true
  readonly value: T
  /** 影响结论的输入（规范表号、牌号、厚度分组、强度、截面模量）。 */
  readonly inputs: Readonly<Record<string, unknown>>
}

/** 失败：可操作的原因（缺什么、怎么补），**没有**数值。 */
export interface CapacityFailure {
  readonly available: false
  readonly reason: string
  /**
   * 稳定错误码（给工具 / 计算书按类别处理，不依赖中文字案）。
   *
   * 组合截面是 `composite-section-unsupported`、钢筋层是
   * `rebar-section-unsupported`；其余缺数据路径暂不设码。
   */
  readonly code?: string
}

/** 判别联合：有值或说明原因，不存在"有值但原因为空"的非法状态。 */
export type CapacityOutcome<T> = CapacitySuccess<T> | CapacityFailure

/* ─────────────────────────── 截面几何解析 ─────────────────────────── */

/** 形状注册表（内置形状，无状态、可安全共享）。 */
const SECTION_SHAPES = createBuiltinSectionShapeRegistry()

/**
 * 从 v8 截面视图解析出的几何量。
 *
 * 字段全部可选：形状公式可能给不出某个模量（例如圆管的 Wpl），由具体承载力
 * 函数自己检查并解释。v8 起**没有**"显式 properties"覆盖路径（ADR-0059 把
 * 截面特性改为由 parts 现算），几何只有一个来源：形状公式。
 */
interface SectionGeometry {
  readonly Wv?: number
  readonly Ww?: number
  readonly WplV?: number
  readonly WplW?: number
  readonly Asv?: number
  readonly Asw?: number
  /** 主轴转角（rad）；v8 的 parts 都是轴对齐几何，通常为 0。 */
  readonly principalAngle: number
  /** 可推出的计算点厚度（mm）；推不出为 undefined。 */
  readonly thicknessMm?: number
  /** 厚度取值的依据（人读，进计算书）。 */
  readonly thicknessBasis?: string
  readonly shape: string
}

type SectionResolution =
  | { readonly ok: true; readonly geometry: SectionGeometry }
  | { readonly ok: false; readonly reason: string }

/**
 * 验算入参：文档里的 v8 截面，或变截面插值出的内部几何视图。
 *
 * 插值段**不是**文档里的某条截面，把它强行构造成 parts 会伪造一个不存在的
 * 材料引用；所以内部视图直接带 `shape/params`（米），由同一套形状公式算 W。
 */
type SectionInput = FrameSection | NormSection

function normalizeSectionInput(
  section: SectionInput,
): { readonly ok: true; readonly section: NormSection } | { readonly ok: false; readonly reason: string; readonly code?: string } {
  return 'parts' in section ? normSectionOf(section) : { ok: true, section }
}

/**
 * 解析截面几何；**不抛异常**（畸形文档也是合法输入，见文件头）。
 *
 * 走与派生层同一个形状注册表；`compute()` 的参数错误消息原样带出。
 */
function resolveSectionGeometry(section: NormSection): SectionResolution {
  const spec = SECTION_SHAPES.get(section.shape)
  if (spec === undefined) {
    return {
      ok: false,
      reason:
        `截面 ${describeSection(section)} 的形状 ${JSON.stringify(section.shape)} 没有内置计算公式：` +
        `可用形状：${SECTION_SHAPES.list()
          .map((candidate) => candidate.kind)
          .join(' / ')}。`,
    }
  }
  let computed
  try {
    computed = spec.compute(section.params)
  } catch (error) {
    return {
      ok: false,
      reason:
        `截面 ${describeSection(section)} 按形状 ${section.shape} 算不出特性：` +
        `${error instanceof Error ? error.message : String(error)}`,
    }
  }
  const computedAngle =
    typeof computed.principalAngle === 'number' && Number.isFinite(computed.principalAngle)
      ? computed.principalAngle
      : 0
  const Wv = positiveNumber(computed.Wv)
  const Ww = positiveNumber(computed.Ww)
  const WplV = positiveNumber(computed.WplV)
  const WplW = positiveNumber(computed.WplW)
  const Asv = positiveNumber(computed.Asv)
  const Asw = positiveNumber(computed.Asw)
  return {
    ok: true,
    geometry: {
      ...(Wv === undefined ? {} : { Wv }),
      ...(Ww === undefined ? {} : { Ww }),
      ...(WplV === undefined ? {} : { WplV }),
      ...(WplW === undefined ? {} : { WplW }),
      ...(Asv === undefined ? {} : { Asv }),
      ...(Asw === undefined ? {} : { Asw }),
      principalAngle: section.principalAngle ?? computedAngle,
      ...(section.thicknessMm === undefined
        ? {}
        : { thicknessMm: section.thicknessMm, thicknessBasis: section.thicknessBasis ?? '截面几何' }),
      shape: section.shape,
    },
  }
}

/**
 * 从 v8 截面（parts）推**计算点厚度**（mm），用于 GB 50017-2017 表 4.4.1 的分组。
 *
 * 口径按表注 1："厚度系指计算点的钢材或钢管壁厚度，对轴心受拉和轴心受压
 * 构件系指截面中较厚板件的厚度"。具体口径在 `section-view.ts#partThickness`
 * 一处定义（H 型钢 max(tf, tw)、矩形 min(b,h)、管壁 t、圆棒直径 d）。
 *
 * 组合截面 / 钢筋层截面不参与钢构件验算，返回 undefined（调用方走显式不支持）。
 */
export function sectionThicknessMm(
  section: SectionInput,
): { readonly mm: number; readonly basis: string } | undefined {
  if ('parts' in section) {
    const view = normSectionOf(section)
    if (!view.ok) return undefined
    const candidate = view.section
    return candidate.thicknessMm === undefined
      ? undefined
      : { mm: candidate.thicknessMm, basis: candidate.thicknessBasis ?? '截面几何' }
  }
  return section.thicknessMm === undefined
    ? undefined
    : { mm: section.thicknessMm, basis: section.thicknessBasis ?? '截面几何' }
}

/* ─────────────────────────── 强度解析 ─────────────────────────── */

interface StrengthResolution {
  readonly strength: SteelStrength
  readonly thicknessMm?: number
  readonly thicknessBasis: string
  /** 厚度来源：实际给出 / 默认 ≤16 档 / 推不出时取保守厚档。 */
  readonly thicknessChoice: 'given' | 'section' | 'conservative'
}

type StrengthResult =
  | { readonly ok: true; readonly resolved: StrengthResolution }
  | { readonly ok: false; readonly reason: string }

/**
 * 取钢构件强度：**只认钢材料**。
 *
 * 混凝土走 GB 50010 的正截面计算（受压区高度、钢筋），不是 `W·f` / `Wpl·fy`；
 * 复合材料更不是单一强度。这两种情况在这里显式拒绝，而不是拿 `fc` 凑一个数。
 */
function resolveSteelStrength(
  section: NormSection,
  material: StructMaterial,
  grade: string | undefined,
  options: CapacityOptions | undefined,
): StrengthResult {
  if (material.kind !== 'steel') {
    return {
      ok: false,
      reason:
        `材料 ${describeMaterial(material)} 的种类是 ${JSON.stringify(material.kind)}，不是钢：` +
        'GB 50017-2017 的强度设计值与 M_pl = Wpl·fy / M_e = W·f 只适用于钢构件；' +
        '混凝土构件应按 GB 50010-2010 做正截面承载力计算（本插件尚未实现该判据），' +
        '复合材料截面也没有单一强度设计值。不会用 fc 或分区强度凑一个钢构件的承载力。',
    }
  }

  const fromSection =
    section.thicknessMm === undefined
      ? undefined
      : { mm: section.thicknessMm, basis: section.thicknessBasis ?? '截面几何' }
  const explicitThickness = options?.thicknessMm

  if (explicitThickness !== undefined && (!Number.isFinite(explicitThickness) || explicitThickness <= 0)) {
    return {
      ok: false,
      reason:
        `传入的厚度 thicknessMm=${String(explicitThickness)} 不是正的有限数（mm）：` +
        '厚度直接决定 GB 50017-2017 表 4.4.1 的分组，不能忽略这个非法值。',
    }
  }

  const thicknessMm = explicitThickness ?? fromSection?.mm
  const thicknessBasis = explicitThickness !== undefined
    ? '调用方显式给出'
    : fromSection?.basis ?? '截面给不出厚度'

  const resolvedGrade = resolveGrade(material, grade)
  if (resolvedGrade === undefined) {
    return {
      ok: false,
      reason:
        `材料 ${describeMaterial(material)} 没有规范牌号（grade）：` +
        'v8 材料对象用 `grade` 标注规范牌号（Q355 / Q235…），规范强度表只认它；' +
        '不从材料名猜牌号（改文案不应改变承载力）。请给材料补 grade，或显式传入 grade。',
    }
  }
  if (thicknessMm !== undefined) {
    const strength = steelStrength(resolvedGrade, thicknessMm)
    if (strength === undefined) {
      // 分清两种原因：牌号不在表里 vs 厚度超范围。两者的修法完全不同。
      const base = steelStrength(resolvedGrade)
      if (base === undefined) {
        return { ok: false, reason: unknownSteelGradeReason(resolvedGrade) }
      }
      return {
        ok: false,
        reason:
          `牌号 ${resolvedGrade} 有表值，但厚度 ${formatNumber(thicknessMm)} mm 超出 GB 50017-2017 表 4.4.1 的` +
          '覆盖范围（≤100 mm）：表外厚度不能内插/外推强度设计值。' +
          '请核对截面尺寸，或在验算中显式给出合适的强度分组依据。',
      }
    }
    return {
      ok: true,
      resolved: {
        strength,
        thicknessMm,
        thicknessBasis,
        thicknessChoice: explicitThickness === undefined ? 'section' : 'given',
      },
    }
  }

  // 截面推不出厚度 → 取最厚一档（强度最低，保守），而不是默认的 ≤16 mm 档。
  const conservative = steelStrengthConservative(resolvedGrade)
  if (conservative === undefined) {
    return { ok: false, reason: unknownSteelGradeReason(resolvedGrade) }
  }
  return {
    ok: true,
    resolved: {
      strength: conservative,
      thicknessBasis: `${thicknessBasis}；按最厚一档取值（未区分厚度，保守）`,
      thicknessChoice: 'conservative',
    },
  }
}

function unknownSteelGradeReason(grade: string): string {
  return (
    `牌号 ${JSON.stringify(grade)} 不在 GB 50017-2017 表 4.4.1 的强度设计值表里：` +
    '查不到就返回 undefined，不按"最接近的牌号"猜。' +
    '请把材料的 grade 改成表内牌号（' + listSteelGrades().join(' / ') + '，可带 A–E 质量等级），' +
    '或扩展 strengths.ts 的表并注明表号。'
  )
}

/** 规范牌号：显式参数优先，其次 v8 材料的 `grade`；都没有返回 undefined。 */
function resolveGrade(material: StructMaterial, explicit: string | undefined): string | undefined {
  const raw = explicit ?? material.grade
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  return normalizeSteelGrade(raw) ?? raw.trim()
}

/**
 * 有效屈服强度：v8 材料对象的 `design.fy`（kPa → Pa）优先，缺省回落到规范表。
 *
 * ADR-0059 把"规范强度"放进材料对象；材料显式给了 `design.fy` 时它就是设计
 * 强度来源（计算书输入快照记录 `fySource: 'material'`）。表值仍是默认来源，
 * 因为同一牌号在不同厚度分组下强度不同，而 `design.fy` 只有一个数。
 */
function effectiveYield(material: StructMaterial, strength: SteelStrength): {
  readonly fy: number
  readonly source: 'material' | 'table'
} {
  const design = material.design?.fy
  return typeof design === 'number' && Number.isFinite(design) && design > 0
    ? { fy: design * 1000, source: 'material' }
    : { fy: strength.fy, source: 'table' }
}

function strengthInputs(
  section: NormSection,
  material: StructMaterial,
  resolved: StrengthResolution,
  extra: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const strength = resolved.strength
  const yieldStrength = effectiveYield(material, strength)
  return {
    code: 'GB 50017-2017',
    strengthTable: STEEL_STRENGTH_TABLE_SOURCE,
    grade: strength.grade,
    materialId: material.id,
    materialName: material.name,
    sectionId: section.id,
    sectionName: section.name,
    sectionShape: section.shape,
    thicknessGroup: strength.thicknessRange,
    thicknessAssumed: strength.thicknessAssumed,
    thicknessChoice: resolved.thicknessChoice,
    thicknessBasis: resolved.thicknessBasis,
    ...(resolved.thicknessMm === undefined ? {} : { thicknessMm: resolved.thicknessMm }),
    fy: yieldStrength.fy,
    fySource: yieldStrength.source,
    f: strength.f,
    fv: strength.fv,
    ...extra,
  }
}

/* ─────────────────────────── 承载力 ─────────────────────────── */

/** 塑性弯矩容量（N·m），缺失时 `undefined`（不猜）。 */
export function plasticMomentCapacity(
  section: SectionInput,
  material: StructMaterial,
  grade?: string,
  options?: CapacityOptions,
): MomentCapacity | undefined {
  const outcome = plasticMomentCapacityOutcome(section, material, grade, options)
  return outcome.available ? outcome.value : undefined
}

/**
 * {@link plasticMomentCapacity} 的**可诊断**版本：带失败原因与输入快照。
 *
 * `M_pl = Wpl·fy`（u/v 两个方向各一个）。`fy` 是 `strengths.ts` 的规范屈服强度，
 * **不再乘分项系数、不乘塑性发展系数**——这是文档层 `DocumentPlasticHinge`
 * 约定的容量口径（见 `document.ts` 的 `DocumentPlasticHinge`）。
 */
export function plasticMomentCapacityOutcome(
  section: SectionInput,
  material: StructMaterial,
  grade?: string,
  options?: CapacityOptions,
): CapacityOutcome<MomentCapacity> {
  const view = normalizeSectionInput(section)
  if (!view.ok) return {
    available: false,
    reason: view.reason,
    ...(view.code === undefined ? {} : { code: view.code }),
  }
  const strength = resolveSteelStrength(view.section, material, grade, options)
  if (!strength.ok) return { available: false, reason: strength.reason }
  const geometry = resolveSectionGeometry(view.section)
  if (!geometry.ok) return { available: false, reason: geometry.reason }

  const { WplV, WplW } = geometry.geometry
  if (WplV === undefined || WplW === undefined) {
    return {
      available: false,
      reason: missingPlasticModulusReason(view.section, geometry.geometry),
    }
  }

  const yieldStrength = effectiveYield(material, strength.resolved.strength)
  const my = WplV * yieldStrength.fy
  const mz = WplW * yieldStrength.fy
  if (!isPositiveFinite(my) || !isPositiveFinite(mz)) {
    return {
      available: false,
      reason:
        `截面 ${describeSection(view.section)} 的塑性弯矩算出非正/非有限值（my=${formatNumber(my)}、` +
        `mz=${formatNumber(mz)} N·m）：Wpl 或 fy 数据异常，不能返回一个"看起来算过"的数。`,
    }
  }
  return {
    available: true,
    value: { my, mz },
    inputs: strengthInputs(view.section, material, strength.resolved, {
      WplV,
      WplW,
      principalAngle: geometry.geometry.principalAngle,
      my,
      mz,
      formula: 'M_pl,v = WplV·fy；M_pl,w = WplW·fy',
      geometrySource: 'shape',
    }),
  }
}

/** 弹性抗弯承载力（N·m），缺失时 `undefined`（不猜）。 */
export function elasticMomentCapacity(
  section: SectionInput,
  material: StructMaterial,
  grade?: string,
  options?: CapacityOptions,
): MomentCapacity | undefined {
  const outcome = elasticMomentCapacityOutcome(section, material, grade, options)
  return outcome.available ? outcome.value : undefined
}

/**
 * {@link elasticMomentCapacity} 的**可诊断**版本。
 *
 * `M_e = W·f`（W 为毛截面弹性模量，f 为抗弯强度设计值）。用途是
 * "是否需要塑性验算"的初判，**不是** GB 50017-2017 6.1.1 的完整验算
 * （后者有塑性发展系数 γx、净截面、稳定等；判据在 `checks.ts` 里显式取 γx = 1.0）。
 */
export function elasticMomentCapacityOutcome(
  section: SectionInput,
  material: StructMaterial,
  grade?: string,
  options?: CapacityOptions,
): CapacityOutcome<MomentCapacity> {
  const view = normalizeSectionInput(section)
  if (!view.ok) return {
    available: false,
    reason: view.reason,
    ...(view.code === undefined ? {} : { code: view.code }),
  }
  const strength = resolveSteelStrength(view.section, material, grade, options)
  if (!strength.ok) return { available: false, reason: strength.reason }
  const geometry = resolveSectionGeometry(view.section)
  if (!geometry.ok) return { available: false, reason: geometry.reason }

  const { Wv, Ww } = geometry.geometry
  if (Wv === undefined || Ww === undefined) {
    return {
      available: false,
      reason:
        `截面 ${describeSection(view.section)} 给不出弹性截面模量 ${Wv === undefined ? 'Wv' : 'Ww'}` +
        `（形状 ${geometry.geometry.shape}）：` +
        '弹性抗弯承载力需要 W；请核对 v8 parts 的几何是否完整。' +
        '不会用 Iv/(b/2) 之类隐含假定替它补一个值。',
    }
  }

  const f = strength.resolved.strength.f
  const my = Wv * f
  const mz = Ww * f
  if (!isPositiveFinite(my) || !isPositiveFinite(mz)) {
    return {
      available: false,
      reason:
        `截面 ${describeSection(view.section)} 的弹性弯矩算出非正/非有限值（my=${formatNumber(my)}、` +
        `mz=${formatNumber(mz)} N·m）：W 或 f 数据异常。`,
    }
  }
  return {
    available: true,
    value: { my, mz },
    inputs: strengthInputs(view.section, material, strength.resolved, {
      Wv,
      Ww,
      principalAngle: geometry.geometry.principalAngle,
      my,
      mz,
      formula: 'M_e,v = Wv·f；M_e,w = Ww·f',
      geometrySource: 'shape',
    }),
  }
}

/**
 * 抗剪承载力（N）：两个主方向中的**较小者**（保守）。
 *
 * 需要某个方向的容量时用 {@link shearCapacityOutcome} 取 `{ vv, vw }`。
 */
export function shearCapacity(
  section: SectionInput,
  material: StructMaterial,
  grade?: string,
  options?: CapacityOptions,
): number | undefined {
  const outcome = shearCapacityOutcome(section, material, grade, options)
  return outcome.available ? Math.min(outcome.value.vv, outcome.value.vw) : undefined
}

/**
 * {@link shearCapacity} 的**可诊断**版本：`V = fv·As`。
 *
 * `Asv/Asw` 是形状注册表给出的**主方向剪切面积**（H 型钢：`Asv` = 腹板面积、
 * `Asw` = 翼缘面积；矩形：`5/6·A`），不是"腹板面积"的重新定义。显式 `properties`
 * 没给 `Asv/Asw` 时**返回 undefined**，不按 `5/6·A` 兜底——那会把用户的显式
 * 截面悄悄换成另一套假设（与派生层的显式特性语义一致）。
 */
export function shearCapacityOutcome(
  section: SectionInput,
  material: StructMaterial,
  grade?: string,
  options?: CapacityOptions,
): CapacityOutcome<ShearCapacity> {
  const view = normalizeSectionInput(section)
  if (!view.ok) return {
    available: false,
    reason: view.reason,
    ...(view.code === undefined ? {} : { code: view.code }),
  }
  const strength = resolveSteelStrength(view.section, material, grade, options)
  if (!strength.ok) return { available: false, reason: strength.reason }
  const geometry = resolveSectionGeometry(view.section)
  if (!geometry.ok) return { available: false, reason: geometry.reason }

  const { Asv, Asw } = geometry.geometry
  if (Asv === undefined || Asw === undefined) {
    return {
      available: false,
      reason:
        `截面 ${describeSection(view.section)} 给不出剪切面积 ${Asv === undefined ? 'Asv' : 'Asw'}` +
        `（形状 ${geometry.geometry.shape}）：抗剪承载力需要腹板/剪切面积；` +
        '请核对 v8 parts 的几何是否完整。不会按 5/6·A 兜底——那是另一套截面假定。',
    }
  }

  const fv = strength.resolved.strength.fv
  const vv = fv * Asv
  const vw = fv * Asw
  if (!isPositiveFinite(vv) || !isPositiveFinite(vw)) {
    return {
      available: false,
      reason:
        `截面 ${describeSection(view.section)} 的抗剪承载力算出非正/非有限值（vv=${formatNumber(vv)}、` +
        `vw=${formatNumber(vw)} N）：As 或 fv 数据异常。`,
    }
  }
  return {
    available: true,
    value: { vv, vw },
    inputs: strengthInputs(view.section, material, strength.resolved, {
      Asv,
      Asw,
      principalAngle: geometry.geometry.principalAngle,
      vv,
      vw,
      formula: 'V_v = fv·Asv；V_w = fv·Asw',
      geometrySource: 'shape',
    }),
  }
}

function missingPlasticModulusReason(section: NormSection, geometry: SectionGeometry): string {
  const missing = geometry.WplV === undefined && geometry.WplW === undefined
    ? 'WplV/WplW'
    : geometry.WplV === undefined
      ? 'WplV'
      : 'WplW'
  const source = `形状 ${geometry.shape} 不提供 ${missing}（组合截面因塑性中性轴取决于各分区材料而显式不给）`
  return (
    `截面 ${describeSection(section)} 给不出塑性截面模量 ${missing}：${source}。` +
    '塑性弯矩容量 M_pl = Wpl·fy 需要两个主方向的 Wpl；' +
    '请在 properties 里补 WplV/WplW（m³），或改用能算 Wpl 的单材料形状。不会用弹性 W 代替。'
  )
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

function describeSection(section: NormSection): string {
  const name = typeof section.name === 'string' ? section.name : '<无名>'
  const id = typeof section.id === 'string' ? section.id : '<无 id>'
  return `${name}（id ${id}）`
}

function describeMaterial(material: StructMaterial): string {
  const name = typeof material.name === 'string' ? material.name : '<无名>'
  const id = typeof material.id === 'string' ? material.id : '<无 id>'
  return `${name}（id ${id}）`
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  // 保留 10 位有效数字再转回普通数：既能去掉 519986.25000000006 这类浮点尾巴，
  // 又不会像 toPrecision(6) 那样把 519986.25 显示成 520000（计算书要能对得上）。
  return String(Number(value.toPrecision(10)))
}
