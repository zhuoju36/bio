/**
 * v8 截面（parts 组合）→ **派生用截面特性**的唯一计算入口。
 *
 * ## 为什么单独成文件
 *
 * ADR-0059 之后，截面属性不再是文档字段（v7 的 `shape/params/properties`），
 * 而是由 `parts[]` 的几何与材料**现场合成**。合成规则同时服务三处：
 *
 *  - 均匀截面：几何 → `SectionShapeSpec.compute()`（与 v7 形状公式同一份实现，
 *    保证"同一截面在 v7 / v8 下算出的 A/Iu/Iv/J 逐位一致"）；
 *  - 组合截面（SRC / CFST）：换算截面法 `n_i = E_i / E_ref`，`A_eq=Σn_iA_i`、
 *    `I_eq=Σn_i(I_i + A_i·d²)`、`J_eq=Σn_iJ_i`、质量 `Σρ_iA_i`；
 *  - 变截面：在两端截面的特性之间插值（尺寸插值优先，形状不同时插特性）。
 *
 * 这三处若各写一份公式，"均匀截面派生量"与"组合截面换算"迟早会得到两套
 * A/Iu/Iv，而求解器只吃其中一套。所以集中在这里。
 *
 * ## 单位链（**必须读完再改**）
 *
 * | 层 | E | density | 说明 |
 * |---|---|---|---|
 * | v8 文档（`StructMaterial.elastic`） | **kPa** | **kN/m³** | ADR-0059 §1 的 TypeScript 块 |
 * | 派生内部 / IR / 求解器 | **Pa** | **kg/m³** | v6 起一直如此，femrs 只认 SI |
 * | 界面 | MPa | kN/m³ | UI 层换算，不进文档 |
 *
 * 换算只发生在**这一层的边界**（{@link resolveStructMaterial}）：
 * `E[Pa] = E[kPa] × 1000`；`density[kg/m³] = density[kN/m³] × 1000 / 9.80665`。
 * 派生内部（{@link SectionGeometryProps}）**不出现 kPa / kN/m³**——混合单位
 * 是"看起来算对了、实际差 1000 倍"的典型来源。
 */

import { createBuiltinSectionShapeRegistry } from '@building-in-one/bio-struct-analysis'
import type {
  FrameSection,
  SectionPart,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'

/** 标准重力加速度（与契约包 `STANDARD_GRAVITY` 同一数值；只用于密度换算）。 */
export const DENSITY_KN_PER_M3_TO_KG_PER_M3 = 1000 / 9.80665

/**
 * 截面是不是**组合截面**（多材料分区，换算截面法的适用对象）。
 *
 * 判据只有一条：`kind === 'composite'`，或 `parts` 多于一个。两者任一成立都
 * 意味着"A 已经按 `n_i = E_i / E_ref` 折算过"，下游必须把它当换算截面处理：
 *
 *  - 质量 / 自重**不能**再用参考材料密度 × `A_eq`（那是换算面积，不是几何面积）；
 *  - 温度**不能**只用参考材料的 α（各分区的 `E_i·A_i·α_i` 权重不同）；
 *  - 变截面 / 非线性等"只对单一均质截面成立"的能力要显式拒绝。
 *
 * 注意 `kind: 'uniform'` + 多 part 在文档层是 error，但派生是公开入口、可能
 * 直接拿到未经校验的截面；这里按"多 part 即组合"兜底，避免把折算过的 A 当
 * 几何面积用。
 */
export function isCompositeSection(section: FrameSection): boolean {
  return section.kind === 'composite' || section.parts.length > 1
}

/**
 * 与换算面积配套的**等效质量密度**（kg/m³）。
 *
 * ```text
 *   ρ_eq = Σρ_i·A_i / A_eq
 *   ⇒ ρ_eq · A_eq = Σρ_i·A_i = 真实单位长度质量
 * ```
 *
 * ## 为什么必须有它
 *
 * 求解器对杆件只认一对 `(density, A)`：质量按 `ρ·A·L`、自重按 `ρ·A·g` 装配。
 * 组合截面送进 IR 的 `A` 是**换算面积** `A_eq = Σn_iA_i`，若 `density` 仍写
 * 参考材料密度，质量就变成 `ρ_ref·A_eq = ρ_ref·Σ(E_i/E_ref)A_i`——把钢换成
 * 混凝土模量比倍的"假想面积"再乘一个密度，与 `Σρ_iA_i` 的偏差随参考材料与 n_i 变化（示例为十几个百分点，换参考材料还会变号）。
 *
 * 均匀截面（单 part）下 `Σρ_iA_i / A_eq = ρ`，返回的就是材料自身密度，与
 * 改造前逐位一致。调用方只在 {@link isCompositeSection} 为真时使用本函数。
 */
export function equivalentDensity(
  geometry: Pick<SectionGeometryProps, 'A' | 'massPerLength'>,
): number {
  const { A, massPerLength } = geometry
  if (!(Number.isFinite(A) && A > 0)) {
    throw new Error(`换算截面面积 A=${String(A)} 不是正的有限数，无法给出等效密度。`)
  }
  const density = massPerLength / A
  if (!(Number.isFinite(density) && density >= 0)) {
    throw new Error(
      `等效质量密度 ρ_eq=${String(density)} 不是非负有限数（massPerLength=${String(
        massPerLength,
      )} kg/m，A=${String(A)} m²）；组合截面的分区密度不得为负。`,
    )
  }
  return density
}

/** 内置形状注册表：均匀截面的几何公式只认它（与 v7 派生同一份实现）。 */
const SECTION_SHAPE_REGISTRY = createBuiltinSectionShapeRegistry()

/**
 * 派生内部使用的**SI 材料视图**。
 *
 * v8 文档把 E 存成 kPa、density 存成 kN/m³（ADR-0059 §1 的单位）；IR / 求解器
 * 只认 Pa 与 kg/m³。本视图是唯一换算点：之后的全部派生代码只读这里，
 * 不再看 `material.elastic`。字段命名沿用 v6 的 `MaterialDef`（`E/nu/density/
 * alphaT/fy`），让 v6 时代的派生 / 校验代码可以原样迁移，不必每处判断版本。
 */
export interface ResolvedMaterial {
  readonly id: string
  readonly name: string
  /** 弹性模量（**Pa**）。 */
  readonly E: number
  /** 泊松比；缺省由调用方决定要不要用兼容缺省。 */
  readonly nu: number | undefined
  /** 质量密度（**kg/m³**）；v8 文档必填。 */
  readonly density: number
  /** 线膨胀系数（1/℃ = 1/K）。 */
  readonly alphaT: number | undefined
  /** J2 初始屈服应力（Pa）；来自 `design.fy`（kPa → Pa）。 */
  readonly fy: number | undefined
  /** J2 等向硬化模量（Pa）；来自 `constitutive.params.hardening`（kPa → Pa）。 */
  readonly hardening: number | undefined
}

/**
 * v8 材料对象 → 派生内部 SI 视图。
 *
 * `E`：kPa → Pa（×1000）。`density`：kN/m³ → kg/m³（×1000/9.80665）。
 * `alpha`：1/℃ 与 1/K 数值相同，原样带过（温度**差**不换算）。
 * `design.fy`：kPa → Pa。`constitutive.params.hardening`：Phase 1 未定义的
 * 扩展键，给了就按 kPa → Pa 解释（与 `design` 同一口径）。
 */
export function resolveStructMaterial(material: StructMaterial): ResolvedMaterial {
  const elastic = material.elastic
  if (
    elastic === undefined ||
    typeof elastic.E !== 'number' ||
    typeof elastic.density !== 'number'
  ) {
    throw new Error(
      `材料 ${material.name}（id ${JSON.stringify(material.id)}）缺少 elastic.E / elastic.density：` +
        'v8 的 E 是 kPa、density 是 kN/m³，两者都是必填（ADR-0059 §1）。' +
        '没有它们无法派生刚度与自重，派生不猜默认值。',
    )
  }
  if (!(Number.isFinite(elastic.density) && elastic.density >= 0)) {
    throw new Error(
      `材料 ${material.name}（id ${JSON.stringify(material.id)}）的 density=${String(elastic.density)} ` +
        '不是非负有限数（kN/m³）；负值会让自重反向（0 = 显式无质量）。',
    )
  }
  return {
    id: material.id,
    name: material.name,
    E: elastic.E * 1000,
    nu: elastic.nu,
    density: elastic.density * DENSITY_KN_PER_M3_TO_KG_PER_M3,
    alphaT: elastic.alpha,
    fy: material.design?.fy === undefined ? undefined : material.design.fy * 1000,
    hardening:
      material.constitutive?.params?.['hardening'] === undefined
        ? undefined
        : material.constitutive.params['hardening'] * 1000,
  }
}

/**
 * 单个 part 的**自身**几何特性（未按材料折算、未叠加 offset）。
 *
 * 轴约定与 `section-shapes.ts` 一致（SAP2000 v/w）：
 * `Iv = ∫w²dA`（绕高 v 轴，弱轴）、`Iw = ∫v²dA`（绕宽 w 轴，强轴）；
 * `J` 为 Saint-Venant 近似；`Asv`（沿 v 高）/ `Asw`（沿 w 宽）为 Timoshenko 剪切面积的几何近似。
 */
export interface PartGeometry {
  readonly A: number
  readonly Iv: number
  readonly Iw: number
  readonly J: number
  readonly Asv: number
  readonly Asw: number
}

/** 一个截面的换算后特性（以 `E_ref` 为基准，单位 m² / m⁴；`massPerLength` 为 kg/m）。 */
export interface SectionGeometryProps {
  readonly A: number
  readonly Iv: number
  readonly Iw: number
  readonly J: number
  readonly Asv: number
  readonly Asw: number
  readonly Wv: number | undefined
  readonly Ww: number | undefined
  readonly WplV: number | undefined
  readonly WplW: number | undefined
  /** 主轴转角（弧度）；形状公式给出（v9 各形状围绕 +u 旋转）。 */
  readonly principalAngle: number
  /** 形心相对截面局部原点的偏移（w, v）；全零时省略。 */
  readonly centroidOffset: readonly [number, number] | undefined
  /** 质量线密度（kg/m）= Σρ_i·A_i。 */
  readonly massPerLength: number
  /** 换算明细（仅组合截面给出），只进 props 供追溯。 */
  readonly composite:
    | {
        readonly eRef: number
        readonly jApproximation: 'transformed' | 'includes-open'
        readonly parts: readonly {
          readonly materialId: string
          readonly role: string
          readonly n: number
          readonly A: number
          readonly Iv: number
          readonly Iw: number
          /** 分区**自身形心**在截面局部坐标里的位置（w, v，米）；温度梯度按平行轴项加权要用。 */
          readonly w: number
          readonly v: number
        }[]
      }
    | undefined
}

/**
 * part 的形状 → 内置形状公式的 `kind + params`（ADR-0059 的 P1 映射表）。
 *
 * 映射是**唯一口径**：均匀截面的派生量（A/Iu/Iv/J/As）就是 v7 形状公式在
 * 这组参数下的结果。`rebar-layer` 没有对应的 v7 形状（v7 的 composite 把它当
 * 一块分区处理），走 {@link rebarLayerGeometry} 单独累加。
 */
export function partShapeParams(part: SectionPart):
  | { readonly shape: string; readonly params: Readonly<Record<string, number>> }
  | undefined {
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
          // v10：上下翼缘分别给出。形状公式的 `bb/tb` 就是下翼缘宽/厚，
          // 缺省时才回退到上翼缘；这里显式传入真实下翼缘尺寸（不取平均）。
          bb: part.bottomFlangeWidth,
          tb: part.bottomFlangeThickness,
        },
      }
    // T / 槽钢 / Z 形与 H 共用"翼缘 + 腹板"参数口径（v7 形状注册表的
    // tee / channel / zed），只是字段名按 part 的工程叫法（height / flangeWidth…）。
    // ⚠️ v7 的 `tee` 用 `bf`，`channel` / `zed` 用 `b`——映射表必须按各自参数表来，
    // 不能"看起来一样"就共用一个键。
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
      // 角钢的两肢长度与肢厚：`a` 竖肢（沿 z）、`b` 水平肢（沿 y）、`t` 肢厚。
      return {
        shape: 'angle',
        params: { a: part.legA, b: part.legB, t: part.thickness },
      }
    case 'box':
      return {
        shape: 'box',
        params: { b: part.width, h: part.height, t: part.wallThickness },
      }
    case 'general':
      // 通用截面直接携带 A / J / Iv / Iw，不经过任何内置形状公式。
      return undefined
    case 'rebar-layer':
      return undefined
  }
}

/**
 * `rebar-layer` 的几何特性：`A = Σπd²/4`，`Iv/Iw` 为各根钢筋绕**自身形心**
 * 的惯性矩 + 平行轴项。
 *
 * `positions` 是每根钢筋的截面局部坐标 [w, v]（米，width 沿 w、height 沿 v）；
 * `Iv = Σ(ownI + A·Δw²)`、`Iw = Σ(ownI + A·Δv²)`。`J` 用极惯性矩近似。
 */
export function rebarLayerGeometry(
  part: Extract<SectionPart, { readonly shape: 'rebar-layer' }>,
): { readonly geometry: PartGeometry; readonly centroid: readonly [number, number] } {
  const barArea = (Math.PI * part.barDiameter ** 2) / 4
  const A = barArea * part.barCount
  if (A <= 0) return { geometry: zeroPartGeometry(), centroid: [0, 0] }
  let sw = 0
  let sv = 0
  for (const position of part.positions) {
    sw += position[0]
    sv += position[1]
  }
  const wBar = sw / part.barCount
  const vBar = sv / part.barCount
  const ownI = (Math.PI * part.barDiameter ** 4) / 64
  const ownJ = (Math.PI * part.barDiameter ** 4) / 32
  let Iv = 0
  let Iw = 0
  let J = 0
  for (const position of part.positions) {
    const dw = position[0] - wBar
    const dv = position[1] - vBar
    Iv += ownI + barArea * dw ** 2
    Iw += ownI + barArea * dv ** 2
    J += ownJ + barArea * (dw ** 2 + dv ** 2)
  }
  return {
    geometry: { A, Iv, Iw, J, Asv: A, Asw: A },
    centroid: [wBar, vBar],
  }
}

function zeroPartGeometry(): PartGeometry {
  return { A: 0, Iv: 0, Iw: 0, J: 0, Asv: 0, Asw: 0 }
}

/** 单个 part 的自身几何（形状公式；rebar 走累加）。缺形状公式时显式失败。 */
export function partGeometry(part: SectionPart): {
  readonly geometry: PartGeometry
  readonly centroid: readonly [number, number]
} {
  if (part.shape === 'rebar-layer') return rebarLayerGeometry(part)
  if (part.shape === 'general') {
    const { A, Iv, Iw, J } = part
    if (
      !(
        Number.isFinite(A) &&
        A > 0 &&
        Number.isFinite(Iv) &&
        Iv > 0 &&
        Number.isFinite(Iw) &&
        Iw > 0 &&
        Number.isFinite(J) &&
        J > 0
      )
    ) {
      throw new Error(
        `截面 part ${part.id} 的通用截面特性必须为有限正数：` +
          `A=${String(A)}、Iv=${String(Iv)}、Iw=${String(Iw)}、J=${String(J)}。`,
      )
    }
    return {
      geometry: {
        A,
        Iv,
        Iw,
        J,
        Asv: part.Asv ?? (5 / 6) * A,
        Asw: part.Asw ?? (5 / 6) * A,
      },
      centroid: [0, 0],
    }
  }
  const mapped = partShapeParams(part)
  if (mapped === undefined) {
    throw new Error(
      `截面 part ${part.id} 的 shape 无法映射到形状公式（实际 ${String(
        (part as { readonly shape?: unknown }).shape,
      )}）；请报告这个缺陷。`,
    )
  }
  const spec = SECTION_SHAPE_REGISTRY.get(mapped.shape)
  if (spec === undefined) {
    throw new Error(
      `截面 part ${part.id} 的形状 ${mapped.shape} 没有内置公式（可用：` +
        `${SECTION_SHAPE_REGISTRY.list()
          .map((entry) => entry.kind)
          .join(' / ')}）；请报告这个缺陷。`,
    )
  }
  const computed = spec.compute(mapped.params)
  // 形状公式的形心偏移（`h` 的 `bb/tb` 不等翼缘）按真实上下翼缘计算后叠加，
  // 不能当成 0：v10 的 I part 显式给出下翼缘尺寸。
  const centroid = computed.centroidOffset ?? [0, 0]
  return {
    geometry: {
      A: computed.A,
      Iv: computed.Iv,
      Iw: computed.Iw,
      J: computed.J,
      Asv: computed.Asv ?? (5 / 6) * computed.A,
      Asw: computed.Asw ?? (5 / 6) * computed.A,
    },
    centroid,
  }
}

/** part 在截面局部坐标里的形心（自身形心 + `offset`）。 */
function partCentroid(part: SectionPart): readonly [number, number] {
  const offset = part.offset ?? [0, 0]
  if (part.shape === 'rebar-layer') {
    const { centroid } = rebarLayerGeometry(part)
    return [centroid[0] + offset[0], centroid[1] + offset[1]]
  }
  const { centroid } = partGeometry(part)
  return [centroid[0] + offset[0], centroid[1] + offset[1]]
}

/**
 * part 是否是**开口薄壁**（扭转近似 `Σb·t³/3` 的那类）。
 *
 * 只有 H / T / 槽钢 / 角钢 / Z 形是开口薄壁；rect / circle 是实心，
 * circle-tube / rect-tube / box 是闭口，rebar-layer 是分离钢筋（按实心小圆累加）。
 * 判断只服务扭转常数的来源标记与"整体开口组合"拒绝，不参与 A / I 计算。
 */
function isOpenPart(part: SectionPart): boolean {
  return (
    part.shape === 'I' ||
    part.shape === 'tee' ||
    part.shape === 'channel' ||
    part.shape === 'angle' ||
    part.shape === 'zed'
  )
}

/**
 * 框架截面 → 换算截面特性（ADR-0059 §4）。
 *
 * ## 换算截面法
 *
 * `n_i = E_i / E_ref`，`E_ref` 取 `composite.referenceMaterialId ?? parts[0].materialId`：
 *
 * ```
 * A_eq   = Σ n_i·A_i
 * y_bar  = Σ n_i·A_i·y_i / A_eq      （z_bar 同理）
 * Iu_eq  = Σ n_i·(Iu_i + A_i·(z_i − z_bar)²)     ← 平行轴定理
 * Iv_eq  = Σ n_i·(Iv_i + A_i·(y_i − y_bar)²)
 * J_eq   = Σ n_i·J_i                             ← 近似（见 ADR §4）
 * As_eq  = Σ n_i·As_i
 * M      = Σ ρ_i·A_i                             ← 质量，**不**折算
 * ```
 *
 * 均匀截面是 `n = 1` 的退化情形，结果与 v7 形状公式逐位一致。
 *
 * ## 质量与刚度的两条独立链路（**改这里必须读**）
 *
 * 刚度用**换算**量（`A_eq/I_eq/J_eq`，已乘 `n_i`），质量用**几何**量
 * （`massPerLength = Σρ_iA_i`，没有乘 `n_i`）。两者混用是组合截面最典型的
 * 静默错误：
 *
 *  - 求解器对杆件只认 `(density, A)` 一对数，`A` 进 IR 时已经是 `A_eq`；
 *  - 若 `density` 继续写参考材料密度，质量 = `ρ_ref·A_eq` ≠ `Σρ_iA_i`；
 *  - 正确做法是 IR 的 `density` 写**等效密度** `ρ_eq = M / A_eq`
 *    （{@link equivalentDensity}），使 `ρ_eq·A_eq = M` 恰好成立；真实线质量
 *    `M` 另写 `props.massPerLength` 供追溯 / 计算书核对。
 *
 * ## `J` 的 ν 限制（显式记录，不静默）
 *
 * `J_eq` 按**弹性模量比** `n_i = E_i/E_ref` 折算，求解器用参考材料的
 * `G_ref = E_ref/(2(1+ν_ref))` 得到 `GJ = G_ref·J_eq = Σ E_iJ_i/(2(1+ν_ref))`。
 * 严格值应是 `Σ G_iJ_i = Σ E_iJ_i/(2(1+ν_i))`：各分区泊松比不同时，本式对
 * 第 i 块的扭转贡献相差 `(1+ν_ref)/(1+ν_i)`（钢材 ν=0.3、混凝土 ν=0.2 时约
 * 7.7% 的**该块贡献**误差）。这是"换算截面法 + 单一 G"的模型假定，不是数值
 * 缺陷；P2 不做规范验算，扭转刚度只用于整体分析。需要精确 GJ 时请把各分区
 * 的 ν 取同一个值（或在 P3 的截面模块里按 G 加权单独折算）。
 *
 * ## 显式失败
 *
 * `parts` 为空、材料缺失、E 非正、参考材料悬空都抛错——不猜一个 E_ref，
 * 也不静默退回"按第一块材料算"。
 */
export function frameSectionGeometry(
  section: FrameSection,
  materialById: ReadonlyMap<string, ResolvedMaterial>,
): SectionGeometryProps {
  const parts = section.parts
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new Error(
      `截面「${section.name}」（id ${section.id}）的 parts 为空：v8 截面必须由至少一个 ` +
        'part 组成（几何即 part）；没有几何就算不出 A / Iu / Iv / J。',
    )
  }
  const materialOf = (part: SectionPart): ResolvedMaterial => {
    const material = materialById.get(part.materialId)
    if (material === undefined) {
      throw new Error(
        `截面「${section.name}」（id ${section.id}）的 part ${part.id} 引用了不存在的材料 ` +
          `${JSON.stringify(part.materialId)}；派生取不到 E。请补上材料定义或改引用，` +
          '绝不猜一个弹性模量。',
      )
    }
    return material
  }
  const referenceId =
    section.composite?.referenceMaterialId ?? parts[0]!.materialId
  const reference = materialById.get(referenceId)
  if (reference === undefined) {
    throw new Error(
      `截面「${section.name}」（id ${section.id}）的参考材料 ${JSON.stringify(referenceId)} ` +
        '不存在：组合截面的换算截面以它的 E 为基准，缺基准就不该算。请补上该材料定义。',
    )
  }
  if (!(Number.isFinite(reference.E) && reference.E > 0)) {
    throw new Error(
      `截面「${section.name}」（id ${section.id}）的参考材料 ${JSON.stringify(referenceId)} ` +
        `缺少有效的弹性模量 E（Pa），实际 ${String(reference.E)}；换算截面没有基准。`,
    )
  }

  let sumNA = 0
  let sumNAw = 0
  let sumNAv = 0
  let sumNIv = 0
  let sumNIw = 0
  let sumNJ = 0
  let sumNAsv = 0
  let sumNAsw = 0
  let mass = 0
  const traces: {
    materialId: string
    role: string
    n: number
    A: number
    Iv: number
    Iw: number
    w: number
    v: number
  }[] = []
  /** 均匀单 part 的额外特性（Wv/Ww/WplV/WplW/主轴转角）；组合截面没有唯一定义。 */
  let uniformExtras:
    | {
        readonly Wv: number | undefined
        readonly Ww: number | undefined
        readonly WplV: number | undefined
        readonly WplW: number | undefined
        readonly principalAngle: number
      }
    | undefined
  for (const part of parts) {
    const material = materialOf(part)
    const n = material.E / reference.E
    const { geometry } = partGeometry(part)
    if (parts.length === 1 && part.shape === 'general') {
      uniformExtras = {
        Wv: part.Wv,
        Ww: part.Ww,
        WplV: part.WplV,
        WplW: part.WplW,
        principalAngle: 0,
      }
    } else if (parts.length === 1 && part.shape !== 'rebar-layer') {
      const mapped = partShapeParams(part)
      const spec = mapped === undefined ? undefined : SECTION_SHAPE_REGISTRY.get(mapped.shape)
      if (mapped !== undefined && spec !== undefined) {
        const computed = spec.compute(mapped.params)
        uniformExtras = {
          Wv: computed.Wv,
          Ww: computed.Ww,
          WplV: computed.WplV,
          WplW: computed.WplW,
          principalAngle: computed.principalAngle ?? 0,
        }
      }
    }
    const [w, v] = partCentroid(part)
    sumNA += n * geometry.A
    sumNAw += n * geometry.A * w
    sumNAv += n * geometry.A * v
    // 先累加自身惯性矩与面积×坐标²，形心项在下面减去（ΣnA·d² 展开）。
    sumNIv += n * geometry.Iv + n * geometry.A * w ** 2
    sumNIw += n * geometry.Iw + n * geometry.A * v ** 2
    sumNJ += n * geometry.J
    sumNAsv += n * geometry.Asv
    sumNAsw += n * geometry.Asw
    mass += material.density * geometry.A
    traces.push({
      materialId: material.id,
      role: part.role,
      n,
      A: geometry.A,
      Iv: geometry.Iv,
      Iw: geometry.Iw,
      w,
      v,
    })
  }
  if (!(sumNA > 0)) {
    throw new Error(
      `截面「${section.name}」（id ${section.id}）的 parts 换算后面积为 0；` +
        '几何尺寸必须为正，无法派生 A / Iv / Iw / J。',
    )
  }
  const wBar = sumNAw / sumNA
  const vBar = sumNAv / sumNA
  // 平行轴定理：I = Σn(I_i + A_i·d_i²) = Σn(I_i + A_i·c_i²) − ΣnA·c_bar²。
  const Iv = sumNIv - sumNA * wBar ** 2
  const Iw = sumNIw - sumNA * vBar ** 2

  const isComposite = section.kind === 'composite' || parts.length > 1
  const openParts = parts.filter((part) => isOpenPart(part)).length
  if (isComposite && openParts === parts.length) {
    throw new Error(
      `composite-section-all-open: 截面「${section.name}」（id ${section.id}）的所有 part 都是开口截面` +
        '（H 型钢）。整体开口组合没有可靠的扭转常数近似（不是精度问题，是"没有可用的公式"）；' +
        '请至少加入一块闭口 / 实心 part（混凝土、钢管、箱形），或改用单材料 H 截面。',
    )
  }
  const jApproximation = openParts > 0 ? 'includes-open' : 'transformed'
  const centroidTolerance = 1e-12
  const centroidOffset: readonly [number, number] | undefined =
    Math.abs(wBar) <= centroidTolerance && Math.abs(vBar) <= centroidTolerance
      ? undefined
      : [wBar, vBar]

  return {
    A: sumNA,
    Iv,
    Iw,
    J: sumNJ,
    Asv: sumNAsv,
    Asw: sumNAsw,
    // 弹性 / 塑性截面模量只对单材料（均匀）截面有唯一几何定义；组合截面的
    // 塑性中性轴取决于各材料强度比，不给（见 section-shapes.ts 的 composite）。
    Wv: isComposite ? undefined : uniformExtras?.Wv,
    Ww: isComposite ? undefined : uniformExtras?.Ww,
    WplV: isComposite ? undefined : uniformExtras?.WplV,
    WplW: isComposite ? undefined : uniformExtras?.WplW,
    principalAngle: isComposite ? 0 : (uniformExtras?.principalAngle ?? 0),
    centroidOffset,
    massPerLength: mass,
    composite: isComposite
      ? {
          eRef: reference.E,
          jApproximation,
          parts: traces,
        }
      : undefined,
  }
}

/** part 沿某方向的几何总尺寸（用于高度 / 最远纤维）；给不出时返回 0。 */
function partExtent(part: SectionPart, axis: 'y' | 'z'): number {
  switch (part.shape) {
    case 'rect':
      return axis === 'y' ? part.width : part.height
    case 'circle':
      return part.diameter
    case 'circle-tube':
      return part.outer
    case 'rect-tube':
      return axis === 'y' ? part.outer : (part.height ?? part.outer)
    case 'I':
      // 宽度包络取上下翼缘的较大者（温度梯度 / 绘图都按真实包络）。
      return axis === 'y'
        ? Math.max(part.flangeWidth, part.bottomFlangeWidth)
        : part.height
    case 'tee':
    case 'channel':
    case 'zed':
      return axis === 'y' ? part.flangeWidth : part.height
    case 'angle':
      // 角钢：竖肢沿 z、水平肢沿 y（与形状公式的 a/b 口径一致）。
      return axis === 'y' ? part.legB : part.legA
    case 'box':
      return axis === 'y' ? part.width : part.height
    case 'general':
      // 通用截面只保留可选的高度（温度梯度用），没有可反推的宽度。
      return axis === 'z' && typeof part.h === 'number' && Number.isFinite(part.h) && part.h > 0
        ? part.h
        : 0
    case 'rebar-layer': {
      const { centroid } = rebarLayerGeometry(part)
      let min = Number.POSITIVE_INFINITY
      let max = Number.NEGATIVE_INFINITY
      for (const position of part.positions) {
        const value = axis === 'y' ? position[0] - centroid[0] : position[1] - centroid[1]
        if (value < min) min = value
        if (value > max) max = value
      }
      return Number.isFinite(min) && Number.isFinite(max) ? max - min : 0
    }
  }
}

/**
 * 框架截面的**高度**（米，沿截面 z / 局部 v 方向）——温度梯度用。
 *
 * 组合截面按各 part 的 z 包络取总高（含 offset）；`rebar-layer` 不提供高度。
 * 拿不到高度时返回 `undefined`，由派生层显式失败（不按 `sqrt(12I/A)` 反算：
 * 那对矩形精确，对组合截面会得到偏小高度、把温度梯度 `κ=αΔT/h` 静默放大）。
 */
export function frameSectionHeight(section: FrameSection): number | undefined {
  let min: number | undefined
  let max: number | undefined
  for (const part of section.parts) {
    if (part.shape === 'rebar-layer') continue
    // `part.offset` 是 part 几何包络中心在截面局部坐标里的位置；
    // 不能用 `partCentroid(part)`（它叠加了非对称形状相对包络中心的自身形心偏移，
    // 再加减 extent/2 会把非对称 I / T 的上下边缘整体错移 |yc - h/2|）。
    const z = part.offset?.[1] ?? 0
    const extent = partExtent(part, 'z')
    if (!(extent > 0)) continue
    const bottom = z - extent / 2
    const top = z + extent / 2
    min = min === undefined ? bottom : Math.min(min, bottom)
    max = max === undefined ? top : Math.max(max, top)
  }
  if (min === undefined || max === undefined) return undefined
  const height = max - min
  return Number.isFinite(height) && height > 0 ? height : undefined
}
