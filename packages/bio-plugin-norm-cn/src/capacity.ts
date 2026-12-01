/**
 * 截面承载力**纯函数**：`(截面几何, 材料, 规范牌号) → 承载力`。
 *
 * 这一层只做三件被规范条文与塑性铰单元共用的事：
 *
 *  - 从 `FrameSectionDef` 解析**几何量**（`WplU/WplV`、`Wu/Wv`、`Asu/Asv`）；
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
 * `WplU/WplV` 由 `bio-struct-analysis` 的形状注册表计算（v19 起
 * `ComputedSection` 有这两个字段，复合截面显式不给）。本文件**不重写**形状公式：
 * 按 `section.shape` 调 `createBuiltinSectionShapeRegistry()`，与派生层用同一份
 * 几何实现。显式 `properties` 是权威值：给了 `properties` 就**不再**按 params
 * 重算 `Wu/Wv/Asu/Asv`，只在 `properties` 里缺 `WplU/WplV` 时明确说"给不出"。
 */

import { createBuiltinSectionShapeRegistry } from '@building-in-one/bio-struct-analysis'
import type {
  ComputedSection,
  MaterialDef,
  FrameSectionDef,
  SectionProperties,
} from '@building-in-one/bio-struct-analysis'

import {
  listSteelGrades,
  STEEL_STRENGTH_TABLE_SOURCE,
  steelStrength,
  steelStrengthConservative,
} from './strengths.ts'
import type { SteelStrength } from './strengths.ts'

/** 双轴弯矩承载力（N·m）。 */
export interface MomentCapacity {
  /** 绕截面 u 轴（强轴，通常对应单元局部 y）的塑性/弹性弯矩容量。 */
  readonly my: number
  /** 绕截面 v 轴（弱轴，通常对应单元局部 z）的弯矩容量。 */
  readonly mz: number
}

/** 双轴抗剪承载力（N）。 */
export interface ShearCapacity {
  readonly vu: number
  readonly vv: number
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
}

/** 判别联合：有值或说明原因，不存在"有值但原因为空"的非法状态。 */
export type CapacityOutcome<T> = CapacitySuccess<T> | CapacityFailure

/* ─────────────────────────── 截面几何解析 ─────────────────────────── */

/** 形状注册表（内置形状，无状态、可安全共享）。 */
const SECTION_SHAPES = createBuiltinSectionShapeRegistry()

/**
 * 从 `FrameSectionDef` 解析出的几何量。
 *
 * 字段全部可选：`shape: 'composite'` 不给 `Wpl`，显式 `properties` 可能只给
 * `A/Iu/Iv/J`。具体某个承载力需要哪几个字段，由对应函数自己检查并解释。
 */
interface SectionGeometry {
  readonly Wu?: number
  readonly Wv?: number
  readonly WplU?: number
  readonly WplV?: number
  readonly Asu?: number
  readonly Asv?: number
  /** 主轴转角（rad）；判据用它判断"主轴是否与单元局部轴重合"。 */
  readonly principalAngle: number
  /** 可推出的计算点厚度（mm）；推不出为 undefined。 */
  readonly thicknessMm?: number
  /** 厚度取值的依据（人读，进计算书）。 */
  readonly thicknessBasis?: string
  /** 几何来源：显式 properties 还是形状公式。 */
  readonly source: 'properties' | 'shape'
  readonly shape: string
}

type SectionResolution =
  | { readonly ok: true; readonly geometry: SectionGeometry }
  | { readonly ok: false; readonly reason: string }

/**
 * 解析截面几何；**不抛异常**（畸形文档也是合法输入，见文件头）。
 *
 * 显式 `properties` 路径：只读文档里实际写下的键，缺的键保持 `undefined`，
 * 不回退到形状公式（properties 是权威值，混用两套几何会静默改变承载力来源）。
 * 形状路径：走与派生层同一个注册表；`compute()` 的参数错误消息原样带出。
 */
function resolveSectionGeometry(section: FrameSectionDef, material: MaterialDef): SectionResolution {
  const shape = typeof section.shape === 'string' ? section.shape : '<非字符串>'
  const explicitAngle = explicitPrincipalAngle(section)

  if (section.properties !== undefined) {
    // 类型上是 SectionProperties，但外部文档运行时不可信：先按对象校验再读键。
    const properties = section.properties as unknown
    if (!isRecord(properties)) {
      return {
        ok: false,
        reason:
          `截面 ${describeSection(section)} 的 properties 不是对象：` +
          '显式特性必须是 `{ A, Iu, Iv, J }`（m²、m⁴）的普通对象。请改正，或删除 properties 让形状公式计算。',
      }
    }
    const A = positiveNumber(properties['A'])
    const Iu = positiveNumber(properties['Iu'])
    const Iv = positiveNumber(properties['Iv'])
    const J = positiveNumber(properties['J'])
    if (A === undefined || Iu === undefined || Iv === undefined || J === undefined) {
      return {
        ok: false,
        reason:
          `截面 ${describeSection(section)} 的 properties 缺 A/Iu/Iv/J 或不是正的有限数：` +
          '显式特性路径要求四项齐全（m²、m⁴）。请补齐，或删除 properties 让形状公式计算。',
      }
    }
    const thickness = sectionThicknessMm(section)
    const Wu = positiveNumber(properties['Wu'])
    const Wv = positiveNumber(properties['Wv'])
    // ⚠️ `SectionProperties` 目前没有声明 WplU/WplV；但文档契约允许
    // properties 带额外键（JSON 普通对象），且塑性模量是几何量，显式给出
    // 是合理覆盖。这里按"未知键 + typeof 校验"读取，不把类型放宽到 any。
    const WplU = extraPositiveNumber(properties as unknown as SectionProperties, 'WplU')
    const WplV = extraPositiveNumber(properties as unknown as SectionProperties, 'WplV')
    const Asu = positiveNumber(properties['Asu'])
    const Asv = positiveNumber(properties['Asv'])
    return {
      ok: true,
      geometry: {
        ...(Wu === undefined ? {} : { Wu }),
        ...(Wv === undefined ? {} : { Wv }),
        ...(WplU === undefined ? {} : { WplU }),
        ...(WplV === undefined ? {} : { WplV }),
        ...(Asu === undefined ? {} : { Asu }),
        ...(Asv === undefined ? {} : { Asv }),
        principalAngle: explicitAngle ?? 0,
        ...(thickness === undefined ? {} : { thicknessMm: thickness.mm, thicknessBasis: thickness.basis }),
        source: 'properties',
        shape,
      },
    }
  }

  const spec = SECTION_SHAPES.get(shape)
  if (spec === undefined) {
    return {
      ok: false,
      reason:
        `截面 ${describeSection(section)} 的形状 ${JSON.stringify(shape)} 没有内置计算公式：` +
        `可用形状：${SECTION_SHAPES.list()
          .map((candidate) => candidate.kind)
          .join(' / ')}。请改正 shape，或直接给出 properties（A/Iu/Iv/J）。`,
    }
  }

  const paramsResult = finiteParams(section)
  if (!paramsResult.ok) return paramsResult
  const materials =
    typeof material.id === 'number' && isRecord(material) ? new Map([[material.id, material]]) : new Map()

  let computed: ComputedSection
  try {
    computed = spec.compute(paramsResult.params, {
      materials,
      ...(section.outline === undefined ? {} : { outline: section.outline }),
      ...(section.parts === undefined ? {} : { parts: section.parts }),
    })
  } catch (error) {
    return {
      ok: false,
      reason:
        `截面 ${describeSection(section)} 按形状 ${shape} 算不出特性：` +
        `${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const computedAngle =
    typeof computed.principalAngle === 'number' && Number.isFinite(computed.principalAngle)
      ? computed.principalAngle
      : 0
  const thickness = sectionThicknessMm(section)
  const Wu = positiveNumber(computed.Wu)
  const Wv = positiveNumber(computed.Wv)
  const WplU = positiveNumber(computed.WplU)
  const WplV = positiveNumber(computed.WplV)
  const Asu = positiveNumber(computed.Asu)
  const Asv = positiveNumber(computed.Asv)
  return {
    ok: true,
    geometry: {
      ...(Wu === undefined ? {} : { Wu }),
      ...(Wv === undefined ? {} : { Wv }),
      ...(WplU === undefined ? {} : { WplU }),
      ...(WplV === undefined ? {} : { WplV }),
      ...(Asu === undefined ? {} : { Asu }),
      ...(Asv === undefined ? {} : { Asv }),
      principalAngle: explicitAngle ?? computedAngle,
      ...(thickness === undefined ? {} : { thicknessMm: thickness.mm, thicknessBasis: thickness.basis }),
      source: 'shape',
      shape,
    },
  }
}

/** 文档显式给出的截面主轴转角；缺省或非有限数返回 undefined（由形状公式补）。 */
function explicitPrincipalAngle(section: FrameSectionDef): number | undefined {
  const value = section.principalAngle
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 从截面参数表推**计算点厚度**（mm），用于 GB 50017-2017 表 4.4.1 的分组。
 *
 * 口径按表注 1："厚度系指计算点的钢材或钢管壁厚度，对轴心受拉和轴心受压
 * 构件系指截面中较厚板件的厚度"。弯曲验算的计算点在**最外纤维**，所以：
 *
 *  - `h`：`max(tf, tb)`（上下翼缘都可能是最外纤维；取厚者 → 强度档更低，保守）；
 *  - `tee`：`max(tf, tw)`（上翼缘与腹板端部是最外纤维）；
 *  - `channel` / `zed`：翼缘厚 `tf`；
 *  - `box`：壁厚 `t`；`ring`：管壁厚 `t`；`circle`：直径 `d`（表注"直径指实芯棒材"）；
 *  - `rect`：`min(b, h)`（板/矩形棒的厚度是较小边）；
 *  - `angle`：肢厚 `t`；`polygon`：可选壁厚 `t`；
 *  - `composite`：多材料截面，强度设计值取决于各分区材料，不能用一个厚度代表 → undefined。
 *
 * 推不出 → undefined（调用方走保守档），**不猜**。
 */
export function sectionThicknessMm(section: FrameSectionDef): { readonly mm: number; readonly basis: string } | undefined {
  const params = isRecord(section.params) ? section.params : undefined
  if (params === undefined) return undefined
  const param = (key: string): number | undefined => positiveNumber(params[key])
  const mm = (meters: number): { mm: number; basis: string } | undefined => {
    const value = meters * 1000
    return Number.isFinite(value) && value > 0 ? { mm: value, basis: '' } : undefined
  }

  const shape = typeof section.shape === 'string' ? section.shape : ''
  switch (shape) {
    case 'rect': {
      const b = param('b')
      const h = param('h')
      if (b === undefined || h === undefined) return undefined
      const result = mm(Math.min(b, h))
      return result === undefined ? undefined : { mm: result.mm, basis: '矩形截面较小边 min(b, h)' }
    }
    case 'circle': {
      const d = param('d')
      if (d === undefined) return undefined
      const result = mm(d)
      return result === undefined ? undefined : { mm: result.mm, basis: '实心圆直径 d' }
    }
    case 'ring': {
      const t = param('t')
      if (t === undefined) return undefined
      const result = mm(t)
      return result === undefined ? undefined : { mm: result.mm, basis: '圆管壁厚 t' }
    }
    case 'h': {
      const tf = param('tf')
      if (tf === undefined) return undefined
      const tb = param('tb') ?? tf
      const result = mm(Math.max(tf, tb))
      return result === undefined ? undefined : { mm: result.mm, basis: 'H 型钢较厚翼缘 max(tf, tb)' }
    }
    case 'box': {
      const t = param('t')
      if (t === undefined) return undefined
      const result = mm(t)
      return result === undefined ? undefined : { mm: result.mm, basis: '箱形壁厚 t' }
    }
    case 'tee': {
      const tf = param('tf')
      const tw = param('tw')
      if (tf === undefined || tw === undefined) return undefined
      const result = mm(Math.max(tf, tw))
      return result === undefined ? undefined : { mm: result.mm, basis: 'T 形较厚板件 max(tf, tw)' }
    }
    case 'channel':
    case 'zed': {
      const tf = param('tf')
      if (tf === undefined) return undefined
      const result = mm(tf)
      return result === undefined ? undefined : { mm: result.mm, basis: '翼缘厚 tf' }
    }
    case 'angle': {
      const t = param('t')
      if (t === undefined) return undefined
      const result = mm(t)
      return result === undefined ? undefined : { mm: result.mm, basis: '角钢肢厚 t' }
    }
    case 'polygon': {
      const t = param('t')
      if (t === undefined) return undefined
      const result = mm(t)
      return result === undefined ? undefined : { mm: result.mm, basis: '多边形壁厚 t（显式给出）' }
    }
    default:
      // 复合截面不给 Wpl，且强度按分区材料；用单一厚度代表会误导，直接不给。
      return undefined
  }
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
  section: FrameSectionDef,
  material: MaterialDef,
  grade: string,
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

  const fromSection = sectionThicknessMm(section)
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

  if (thicknessMm !== undefined) {
    const strength = steelStrength(grade, thicknessMm)
    if (strength === undefined) {
      // 分清两种原因：牌号不在表里 vs 厚度超范围。两者的修法完全不同。
      const base = steelStrength(grade)
      if (base === undefined) {
        return { ok: false, reason: unknownSteelGradeReason(grade) }
      }
      return {
        ok: false,
        reason:
          `牌号 ${grade} 有表值，但厚度 ${formatNumber(thicknessMm)} mm 超出 GB 50017-2017 表 4.4.1 的` +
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
  const conservative = steelStrengthConservative(grade)
  if (conservative === undefined) {
    return { ok: false, reason: unknownSteelGradeReason(grade) }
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
    '请把材料名改成表内牌号（' + listSteelGrades().join(' / ') + '，可带 A–E 质量等级），' +
    '或扩展 strengths.ts 的表并注明表号。'
  )
}

function strengthInputs(
  section: FrameSectionDef,
  material: MaterialDef,
  resolved: StrengthResolution,
  extra: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const strength = resolved.strength
  return {
    code: 'GB 50017-2017',
    strengthTable: STEEL_STRENGTH_TABLE_SOURCE,
    grade: strength.grade,
    materialId: material.id,
    materialName: material.name,
    sectionId: section.id,
    sectionName: section.name,
    sectionShape: String(section.shape),
    thicknessGroup: strength.thicknessRange,
    thicknessAssumed: strength.thicknessAssumed,
    thicknessChoice: resolved.thicknessChoice,
    thicknessBasis: resolved.thicknessBasis,
    ...(resolved.thicknessMm === undefined ? {} : { thicknessMm: resolved.thicknessMm }),
    fy: strength.fy,
    f: strength.f,
    fv: strength.fv,
    ...extra,
  }
}

/* ─────────────────────────── 承载力 ─────────────────────────── */

/** 塑性弯矩容量（N·m），缺失时 `undefined`（不猜）。 */
export function plasticMomentCapacity(
  section: FrameSectionDef,
  material: MaterialDef,
  grade: string,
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
  section: FrameSectionDef,
  material: MaterialDef,
  grade: string,
  options?: CapacityOptions,
): CapacityOutcome<MomentCapacity> {
  const strength = resolveSteelStrength(section, material, grade, options)
  if (!strength.ok) return { available: false, reason: strength.reason }
  const geometry = resolveSectionGeometry(section, material)
  if (!geometry.ok) return { available: false, reason: geometry.reason }

  const { WplU, WplV } = geometry.geometry
  if (WplU === undefined || WplV === undefined) {
    return {
      available: false,
      reason: missingPlasticModulusReason(section, geometry.geometry),
    }
  }

  const my = WplU * strength.resolved.strength.fy
  const mz = WplV * strength.resolved.strength.fy
  if (!isPositiveFinite(my) || !isPositiveFinite(mz)) {
    return {
      available: false,
      reason:
        `截面 ${describeSection(section)} 的塑性弯矩算出非正/非有限值（my=${formatNumber(my)}、` +
        `mz=${formatNumber(mz)} N·m）：Wpl 或 fy 数据异常，不能返回一个"看起来算过"的数。`,
    }
  }
  return {
    available: true,
    value: { my, mz },
    inputs: strengthInputs(section, material, strength.resolved, {
      WplU,
      WplV,
      principalAngle: geometry.geometry.principalAngle,
      my,
      mz,
      formula: 'M_pl,u = WplU·fy；M_pl,v = WplV·fy',
      ...(geometry.geometry.source === 'properties' ? { geometrySource: 'properties' } : { geometrySource: 'shape' }),
    }),
  }
}

/** 弹性抗弯承载力（N·m），缺失时 `undefined`（不猜）。 */
export function elasticMomentCapacity(
  section: FrameSectionDef,
  material: MaterialDef,
  grade: string,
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
  section: FrameSectionDef,
  material: MaterialDef,
  grade: string,
  options?: CapacityOptions,
): CapacityOutcome<MomentCapacity> {
  const strength = resolveSteelStrength(section, material, grade, options)
  if (!strength.ok) return { available: false, reason: strength.reason }
  const geometry = resolveSectionGeometry(section, material)
  if (!geometry.ok) return { available: false, reason: geometry.reason }

  const { Wu, Wv } = geometry.geometry
  if (Wu === undefined || Wv === undefined) {
    return {
      available: false,
      reason:
        `截面 ${describeSection(section)} 给不出弹性截面模量 ${Wu === undefined ? 'Wu' : 'Wv'}` +
        `（来源：${geometry.geometry.source === 'properties' ? '显式 properties' : `形状 ${geometry.geometry.shape}`}）：` +
        '弹性抗弯承载力需要 W；显式 properties 路径请在 properties 里补 Wu/Wv，' +
        '形状路径请核对 shape/params 是否能算出截面模量。不会用 Iu/(h/2) 之类隐含假定替它补一个值。',
    }
  }

  const f = strength.resolved.strength.f
  const my = Wu * f
  const mz = Wv * f
  if (!isPositiveFinite(my) || !isPositiveFinite(mz)) {
    return {
      available: false,
      reason:
        `截面 ${describeSection(section)} 的弹性弯矩算出非正/非有限值（my=${formatNumber(my)}、` +
        `mz=${formatNumber(mz)} N·m）：W 或 f 数据异常。`,
    }
  }
  return {
    available: true,
    value: { my, mz },
    inputs: strengthInputs(section, material, strength.resolved, {
      Wu,
      Wv,
      principalAngle: geometry.geometry.principalAngle,
      my,
      mz,
      formula: 'M_e,u = Wu·f；M_e,v = Wv·f',
      ...(geometry.geometry.source === 'properties' ? { geometrySource: 'properties' } : { geometrySource: 'shape' }),
    }),
  }
}

/**
 * 抗剪承载力（N）：两个主方向中的**较小者**（保守）。
 *
 * 需要某个方向的容量时用 {@link shearCapacityOutcome} 取 `{ vu, vv }`。
 */
export function shearCapacity(
  section: FrameSectionDef,
  material: MaterialDef,
  grade: string,
  options?: CapacityOptions,
): number | undefined {
  const outcome = shearCapacityOutcome(section, material, grade, options)
  return outcome.available ? Math.min(outcome.value.vu, outcome.value.vv) : undefined
}

/**
 * {@link shearCapacity} 的**可诊断**版本：`V = fv·As`。
 *
 * `Asu/Asv` 是形状注册表给出的**主方向剪切面积**（H 型钢：`Asu` = 翼缘面积、
 * `Asv` = 腹板面积；矩形：`5/6·A`），不是"腹板面积"的重新定义。显式 `properties`
 * 没给 `Asu/Asv` 时**返回 undefined**，不按 `5/6·A` 兜底——那会把用户的显式
 * 截面悄悄换成另一套假设（与派生层的显式特性语义一致）。
 */
export function shearCapacityOutcome(
  section: FrameSectionDef,
  material: MaterialDef,
  grade: string,
  options?: CapacityOptions,
): CapacityOutcome<ShearCapacity> {
  const strength = resolveSteelStrength(section, material, grade, options)
  if (!strength.ok) return { available: false, reason: strength.reason }
  const geometry = resolveSectionGeometry(section, material)
  if (!geometry.ok) return { available: false, reason: geometry.reason }

  const { Asu, Asv } = geometry.geometry
  if (Asu === undefined || Asv === undefined) {
    return {
      available: false,
      reason:
        `截面 ${describeSection(section)} 给不出剪切面积 ${Asu === undefined ? 'Asu' : 'Asv'}` +
        `（来源：${geometry.geometry.source === 'properties' ? '显式 properties' : `形状 ${geometry.geometry.shape}`}）：` +
        '抗剪承载力需要腹板/剪切面积；显式 properties 路径请补 Asu/Asv，' +
        '形状路径请核对 shape/params。不会按 5/6·A 兜底——那是另一套截面假定。',
    }
  }

  const fv = strength.resolved.strength.fv
  const vu = fv * Asu
  const vv = fv * Asv
  if (!isPositiveFinite(vu) || !isPositiveFinite(vv)) {
    return {
      available: false,
      reason:
        `截面 ${describeSection(section)} 的抗剪承载力算出非正/非有限值（vu=${formatNumber(vu)}、` +
        `vv=${formatNumber(vv)} N）：As 或 fv 数据异常。`,
    }
  }
  return {
    available: true,
    value: { vu, vv },
    inputs: strengthInputs(section, material, strength.resolved, {
      Asu,
      Asv,
      principalAngle: geometry.geometry.principalAngle,
      vu,
      vv,
      formula: 'V_u = fv·Asu；V_v = fv·Asv',
      ...(geometry.geometry.source === 'properties' ? { geometrySource: 'properties' } : { geometrySource: 'shape' }),
    }),
  }
}

function missingPlasticModulusReason(section: FrameSectionDef, geometry: SectionGeometry): string {
  const missing = geometry.WplU === undefined && geometry.WplV === undefined
    ? 'WplU/WplV'
    : geometry.WplU === undefined
      ? 'WplU'
      : 'WplV'
  const source =
    geometry.source === 'properties'
      ? '显式 properties 里没有给出 ' + missing + '（properties 是权威值，不会退回形状公式重算）'
      : `形状 ${geometry.shape} 不提供 ${missing}（复合截面因塑性中性轴取决于各分区材料而显式不给）`
  return (
    `截面 ${describeSection(section)} 给不出塑性截面模量 ${missing}：${source}。` +
    '塑性弯矩容量 M_pl = Wpl·fy 需要两个主方向的 Wpl；' +
    '请在 properties 里补 WplU/WplV（m³），或改用能算 Wpl 的单材料形状。不会用弹性 W 代替。'
  )
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

/**
 * 从普通对象里读一个**未在类型里声明**的正数键（目前是 properties.WplU/WplV）。
 *
 * 用 `Object.entries` 而不是 `as Record<string, unknown>` 断言：遍历得到的值
 * 仍是 `unknown`/`any`，经 `typeof` 收窄后才使用；不给类型系统留一个
 * "这个对象有任意键"的假承诺。
 */
function extraPositiveNumber(source: SectionProperties, key: string): number | undefined {
  for (const [name, value] of Object.entries(source)) {
    if (name === key) return positiveNumber(value)
  }
  return undefined
}

function finiteParams(section: FrameSectionDef): { readonly ok: true; readonly params: Record<string, number> } | { readonly ok: false; readonly reason: string } {
  const raw: unknown = section.params
  if (!isRecord(raw)) {
    return {
      ok: false,
      reason: `截面 ${describeSection(section)} 的 params 不是对象：形状公式需要参数表（键名见 section-shapes.ts）。`,
    }
  }
  const params: Record<string, number> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return {
        ok: false,
        reason:
          `截面 ${describeSection(section)} 的 params.${key}=${describeValue(value)} 不是有限数值（米）：` +
          'NaN / Infinity 会让截面特性失去物理意义，不能进入承载力计算。',
      }
    }
    params[key] = value
  }
  return { ok: true, params }
}

function describeSection(section: FrameSectionDef): string {
  const name = typeof section.name === 'string' ? section.name : '<无名>'
  const id = typeof section.id === 'number' ? String(section.id) : '<无 id>'
  return `${name}（id ${id}）`
}

function describeMaterial(material: MaterialDef): string {
  const name = typeof material.name === 'string' ? material.name : '<无名>'
  const id = typeof material.id === 'number' ? String(material.id) : '<无 id>'
  return `${name}（id ${id}）`
}

function describeValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value)
  if (value === undefined) return 'undefined'
  return `<${typeof value}>`
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  // 保留 10 位有效数字再转回普通数：既能去掉 519986.25000000006 这类浮点尾巴，
  // 又不会像 toPrecision(6) 那样把 519986.25 显示成 520000（计算书要能对得上）。
  return String(Number(value.toPrecision(10)))
}
