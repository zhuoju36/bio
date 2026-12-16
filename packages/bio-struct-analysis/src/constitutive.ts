/**
 * 截面分析的**材料单轴本构模型**（v8 P3-A）。
 *
 * 这一层只回答一个问题：**给定应变，单轴应力是多少**。它不含截面几何、不含
 * 平衡迭代、不含任何规范条文（[ADR-0059](../../../docs/adr/0059-struct-v8-materials-and-sections.md)
 * 的"本构参数进材料、规范强度进验算插件"）。截面纤维积分在 `fiber-section.ts`，
 * 弯矩-曲率与 PM 相关曲线在 `moment-curvature.ts`。
 *
 * ## 单位（与 v8 文档一致）
 *
 * | 量 | 单位 | 说明 |
 * |---|---|---|
 * | 应变 `ε` | 1（无量纲） | 拉为正、压为负 |
 * | 应力 `σ` | kPa | 拉为正 |
 * | 弹性模量 `E` | kPa | 切线模量，`dσ/dε` |
 * | 强度 `fy/fc/ft/fu` | kPa | 与本构模型配套的**参数**，不是规范设计强度 |
 *
 * 因为长度用米、应力用 kPa（= kN/m²），`应力 × 面积` 直接得到 **kN**，
 * `力 × 力臂（m）` 直接得到 **kN·m**，截面分析全程不需要单位换算。
 *
 * ## 三种本构（`ConstitutiveKind`）
 *
 * ### `elastic` —— 线弹性
 *
 * ```
 * σ(ε) = E·ε
 * ```
 *
 * 没有屈服、没有极限应变。用于"确认弹性刚度"的对拍（纯弹性 M-φ 斜率必须
 * 等于 `E·I`），也用于用户只想看换算截面刚度的场合。
 *
 * ### `steel-plastic` —— 双线性随动强化（钢材 / 钢筋）
 *
 * 参数：`E`（取自材料 `elastic.E`）、`fy`（取自材料 `design.fy`）、
 * `hardeningRatio`（η，缺省 0.01）、`fu`（可选抗拉极限）。
 *
 * ```
 * εy = fy / E
 * |ε| ≤ εy :  σ = E·ε
 * |ε| > εy :  σ = sign(ε) · min( fy + η·E·(|ε| − εy), fu )
 * ```
 *
 * `fu` 给出时把应力截断在 `fu`（此后切线模量为 0）；不给出时按 η 的斜率
 * 无限外推。**这是包络线**：卸载不走这条线（见下节"单调包络"）。
 *
 * 为了给 PM 相关曲线一个有限的扫描上界，模型还带一个**参数化**的极限拉应变
 * `epsU`（缺省 0.05 = 5%）。它**不是**规范值，只用来回答"扫到哪里算完"；
 * 用户可显式覆盖。超限的判定见 {@link ConstitutiveModel.tensileUltimateStrain}。
 *
 * ### `concrete-confined` —— 约束 / 非约束混凝土（Mander 简化，单轴）
 *
 * 参数：`fc`（峰值压应力，取自材料 `design.fc`）、`eps0`（峰值应变，缺省
 * 0.002）、`ecu`（极限压应变，缺省 0.0035）、`residualRatio`（残余强度比 r，
 * 缺省 0.2）、`ft`（抗拉强度，缺省 0.1·fc）、`epsTu`（受拉软化终点应变，
 * 缺省 5·ft/Ec）。
 *
 * 初始切线模量由抛物线本身定义：
 *
 * ```
 * Ec = 2·fc / eps0        （因为 dσ/dε|_{ε=0} = 2fc/eps0）
 * x  = ε / eps0
 * ```
 *
 * 受压（对外 `ε < 0`；下面按**压缩为正**的 `x = −ε/eps0` 写公式，便于核对）：
 *
 * ```
 * 0 ≤ x ≤ 1 :  σ = −fc·(2x − x²)                                  （上升段抛物线）
 * x > 1     :  σ = −fc·[ r + (1−r)·2x/(1+x²) ]                     （Mander 双曲线下降段）
 * ```
 *
 * 两条曲线在 `x = 1` 处**函数值与一阶导数都连续**（抛物线在峰值处切线为 0，
 * 双曲线在 x=1 处导数也是 0），所以不需要人为拼接。`x → ∞` 时 σ → −r·fc，
 * 即 `residualRatio` 就是残余强度比。**这里没有规范条文**：`fc/eps0/ecu/r`
 * 全部是用户可调参数，供科研/参数化对比用。
 *
 * 受拉（`t = −ε > 0`）：
 *
 * ```
 * 0 ≤ t ≤ εcr           :  σ = +Ec·t                       （开裂前线弹性，εcr = ft/Ec）
 * εcr < t ≤ epsTu       :  σ = +ft·(epsTu − t)/(epsTu − εcr)（线性软化到 0）
 * t > epsTu             :  σ = 0                          （已开裂，不传力）
 * ```
 *
 * 受拉软化段是**为让 N=0 的纯弯可解**而加的工程简化：无筋混凝土开裂后若
 * 受拉应力立刻归零，截面在 N=0 下只剩受压区、平衡方程无解（ΣσA=0 只能全零），
 * M-φ 曲线会退化成"开裂即失去承载力"。线性软化让开裂区随曲率收缩，是
 * 混凝土受拉刚化的最简形式。参数 `ft/epsTu` 可调到 0（`epsTu` 不许为负）；
 * 想要"无受拉"的经典口径就取 `ft` 极小，或直接用配筋截面。
 *
 * **受拉不是硬极限**：`epsTu` 之后应力为 0，截面仍可继续平衡（受拉区已开裂），
 * 所以混凝土只提供受压硬极限 `ecu`；钢材的 `epsU` 才是拉/压双向硬极限。
 *
 * ## 单调包络（重要限制）
 *
 * 三个模型都是**无历史的状态函数**：`σ = f(ε)`，同样的应变永远得到同样的应力。
 * 因此：
 *
 *  - 加载与卸载走**同一条包络线**（钢材卸载不会以 E 回弹、混凝土卸载不会
 *    留下残余变形）；
 *  - 截面分析（M-φ / PM）只做**单调加载**，这是教科书截面分析的标准前提；
 *  - 需要循环加载的滞回本构不在本期（那是纤维塑性铰 / 时程分析的事）。
 *
 * 单测里"加卸载"锁的是：包络对称性（`σ(−ε) = −σ(ε)`，混凝土受拉段除外）、
 * 回零（`σ(0) = 0`）、以及同一应变重复求值逐位相同（没有隐藏状态）。
 *
 * ## 与文档 `MaterialConstitutive.kind` 的对应
 *
 * v8 文档里存的是 `'elastic' | 'plastic' | 'damage' | 'confined-concrete'`
 * （`document.ts` 的 `MaterialConstitutive`）。这一层用的名字更贴近本构本身：
 *
 * | 文档 kind | 本构 kind | 说明 |
 * |---|---|---|
 * | `elastic` | `elastic` | 同名 |
 * | `plastic` | `steel-plastic` | 文档里叫 plastic，因为 v8 Phase 1 只预留了钢材塑性 |
 * | `confined-concrete` | `concrete-confined` | 同名不同语序 |
 * | `damage` | — | **显式拒绝**：损伤本构尚未实现，不假装按弹性算 |
 *
 * {@link normalizeConstitutiveKind} 同时接受两套名字（文档名当别名）；
 * {@link constitutiveFromMaterial} 按文档材料对象直接取参数。
 *
 * 材料**没有** `constitutive` 字段时，按材料 `kind` 给缺省本构：混凝土 →
 * `concrete-confined`，钢材/钢筋/铝 → `steel-plastic`，其余 → `elastic`。
 * 这样旧文档（Phase 1 只有 E）也能直接做截面分析，但缺强度参数时**显式报错**，
 * 不拿 0 或默认强度顶上。
 */

import type { MaterialConstitutive, StructMaterial } from './document.ts'

/** 本构模型种类（本模块的规范名；文档名是别名，见文件头映射表）。 */
export const CONSTITUTIVE_KINDS = ['elastic', 'steel-plastic', 'concrete-confined'] as const

export type ConstitutiveKind = (typeof CONSTITUTIVE_KINDS)[number]

/** 文档 `MaterialConstitutive.kind` 与本构规范名的对应（含本模块自身的名字）。 */
const KIND_ALIASES: Readonly<Record<string, ConstitutiveKind>> = {
  elastic: 'elastic',
  'steel-plastic': 'steel-plastic',
  plastic: 'steel-plastic',
  'concrete-confined': 'concrete-confined',
  'confined-concrete': 'concrete-confined',
}

/** 安全地写出未知值（不依赖可能抛错 ToPrimitive），供错误消息使用。 */
function describeValue(value: unknown): string {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : Number.isNaN(value) ? 'NaN' : String(value)
  }
  if (typeof value === 'string') return `'${value}'`
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (Array.isArray(value)) return `数组(${value.length})`
  if (typeof value === 'object') return '对象'
  return String(value)
}

/**
 * 把文档 / 调用方给的本构种类折成规范名。
 *
 * @throws 未知 kind（含尚未实现的 `damage`）显式拒绝——**不静默按弹性算**，
 *   那会让"选了损伤本构"的结果悄悄变成线弹性。
 */
export function normalizeConstitutiveKind(kind: unknown): ConstitutiveKind {
  if (typeof kind !== 'string' || kind === '') {
    throw new Error(
      `本构 kind 必须是非空字符串（可用：${CONSTITUTIVE_KINDS.join(' / ')}），` +
        `实际 ${describeValue(kind)}。`,
    )
  }
  const normalized = KIND_ALIASES[kind]
  if (normalized === undefined) {
    const hint =
      kind === 'damage'
        ? '；损伤本构（damage）尚未实现，请改用 elastic / steel-plastic / concrete-confined'
        : ''
    throw new Error(
      `未知本构 kind=${describeValue(kind)}（可用：${CONSTITUTIVE_KINDS.join(' / ')}）${hint}。`,
    )
  }
  return normalized
}

/* ─────────────────────────── 参数校验 ─────────────────────────── */

/** 必填正数参数：缺失 / 非有限 / ≤ 0 都显式报错（消息指出参数名与补法）。 */
function requirePositive(label: string, name: string, value: unknown): number {
  if (value === undefined || value === null) {
    throw new Error(`${label} 缺少参数 ${name}（必须是有限正数，单位 kPa / 米制应变）。`)
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(
      `${label} 的参数 ${name}=${describeValue(value)} 非法：必须是有限正数。`,
    )
  }
  return value
}

/** 可选正数参数：缺省返回 `undefined`；给出但非法时报错。 */
function optionalPositive(
  label: string,
  name: string,
  value: unknown,
): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(
      `${label} 的参数 ${name}=${describeValue(value)} 非法：给出时必须是有限正数。`,
    )
  }
  return value
}

/** 可选非负参数：缺省用 `fallback`；给出但非法时报错。 */
function optionalNonNegative(
  label: string,
  name: string,
  value: unknown,
  fallback: number,
): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(
      `${label} 的参数 ${name}=${describeValue(value)} 非法：给出时必须是有限非负数。`,
    )
  }
  return value
}

/** 应变入参必须是有限数：`NaN` / `Infinity` 会让平衡迭代静默失败。 */
function requireFiniteStrain(label: string, strain: number): number {
  if (typeof strain !== 'number' || !Number.isFinite(strain)) {
    throw new Error(
      `${label} 的应变=${describeValue(strain)} 非法：必须是有限数（拉正压负）。`,
    )
  }
  return strain
}

/* ─────────────────────────── 模型接口 ─────────────────────────── */

/**
 * 一个单轴本构模型：应力函数 + 切线模量 + 判定用特征点。
 *
 * 特征点全部是**可选**的：`elastic` 没有屈服与极限，`steel-plastic` 没有
 * 受压峰值，`concrete-confined` 没有屈服应变（只有峰值应变）。截面分析按
 * "给了才用"读它们，缺省表示"这个模型不提供该判定"，而不是填 0。
 */
export interface ConstitutiveModel {
  readonly kind: ConstitutiveKind
  /** 人读标签（错误消息 / 界面用）。 */
  readonly label: string
  /** 模型的全部参数（已填缺省值），用于报告与回溯。 */
  readonly params: Readonly<Record<string, number>>
  /** 初始切线模量（kPa）。 */
  readonly E: number
  /** 应力（kPa），应变拉正压负。 */
  stress(strain: number): number
  /** 切线模量 dσ/dε（kPa），平衡迭代的 Newton 备用。 */
  tangent(strain: number): number
  /** 屈服应变（绝对值）：钢材 `fy/E`；混凝土不提供。 */
  readonly yieldStrain?: number
  /** 受压峰值应变（绝对值）：混凝土 `eps0`；钢材不提供。 */
  readonly peakCompressionStrain?: number
  /** 受拉开裂应变（绝对值）：混凝土 `ft/Ec`；钢材不提供。 */
  readonly tensileCrackStrain?: number
  /** 受压极限应变（绝对值）：超过即判定材料超限。 */
  readonly compressiveUltimateStrain?: number
  /**
   * 受拉极限应变（绝对值）：**硬极限**，超过即判定材料/截面超限并停止扫描。
   *
   * 只有钢材给（`epsU`）。混凝土受拉在 `epsTu` 之后应力为 0（已开裂），
   * 继续加载仍可平衡，因此**不是**硬极限，走
   * {@link ConstitutiveModel.tensileSofteningEndStrain}。
   */
  readonly tensileUltimateStrain?: number
  /** 受拉软化终点应变（混凝土 `epsTu`；科研/报告用，不是失败判据）。 */
  readonly tensileSofteningEndStrain?: number
  /** 抗压强度（kPa，正数）：PM 曲线的轴压上界估算用。 */
  readonly compressiveStrength?: number
  /** 抗拉强度（kPa，正数）：PM 曲线的轴拉上界估算用。 */
  readonly tensileStrength?: number
}

/* ─────────────────────────── elastic ─────────────────────────── */

/** 线弹性本构的选项。 */
export interface ElasticOptions {
  readonly kind?: 'elastic' | string
  /** 弹性模量（kPa）。 */
  readonly E: number
}

/**
 * 线弹性本构：`σ = E·ε`。
 *
 * 没有屈服、没有极限应变——所以它只回答"刚度对不对"，不回答"承载力多大"。
 * PM 相关曲线需要每种材料有强度参数（{@link ConstitutiveModel.compressiveStrength}），
 * 混入弹性本构时 `pmInteraction` 会显式拒绝。
 */
export function createElasticModel(options: ElasticOptions): ConstitutiveModel {
  const label = '线弹性（elastic）'
  const E = requirePositive(label, 'E', options.E)
  return {
    kind: 'elastic',
    label,
    params: { E },
    E,
    stress(strain) {
      return E * requireFiniteStrain(label, strain)
    },
    tangent(strain) {
      requireFiniteStrain(label, strain)
      return E
    },
  }
}

/* ─────────────────────── steel-plastic ─────────────────────── */

/** 双线性钢材本构的选项（`E/fy` 通常来自材料对象的 `elastic.E` / `design.fy`）。 */
export interface SteelPlasticOptions {
  readonly kind?: 'steel-plastic' | 'plastic' | string
  /** 弹性模量（kPa）。 */
  readonly E: number
  /** 屈服强度（kPa）。 */
  readonly fy: number
  /** 抗拉极限（kPa，可选）；给出时应力不超过它。 */
  readonly fu?: number
  /** 硬化比 η（缺省 0.01）：塑性段切线模量 = η·E。 */
  readonly hardeningRatio?: number
  /** 参数化极限拉应变（缺省 0.05，仅用于扫描上界，不是规范值）。 */
  readonly epsU?: number
}

/**
 * 双线性钢材本构（理想弹塑性 + 线性硬化 + 可选抗拉截断）。
 *
 * 公式见文件头。要点：
 *  - 屈服前 `E`，屈服后 `η·E`；`η = 0` 即理想弹塑性；
 *  - `fu` 给出时在 `(fu − fy)/(η·E)` 处进入平台（切线 0），不给出则无限外推；
 *  - `epsU` 只是扫描上界：`tensileUltimateStrain = compressiveUltimateStrain = epsU`，
 *    超过后截面分析判"材料超限"，不静默外推。
 */
export function createSteelPlasticModel(options: SteelPlasticOptions): ConstitutiveModel {
  const label = '钢材双线性（steel-plastic）'
  const E = requirePositive(label, 'E', options.E)
  const fy = requirePositive(label, 'fy', options.fy)
  const fu = optionalPositive(label, 'fu', options.fu)
  if (fu !== undefined && fu < fy) {
    throw new Error(
      `${label} 的参数 fu=${describeValue(fu)} 小于 fy=${describeValue(fy)}：` +
        '抗拉极限不能低于屈服强度（检查单位是否一致，两者都应是 kPa）。',
    )
  }
  const eta = optionalNonNegative(label, 'hardeningRatio', options.hardeningRatio, 0.01)
  const epsU = optionalPositive(label, 'epsU', options.epsU) ?? 0.05
  const epsY = fy / E
  if (epsY >= epsU) {
    throw new Error(
      `${label} 的屈服应变 fy/E=${describeValue(epsY)} 不小于极限应变 epsU=${describeValue(epsU)}：` +
        '屈服用尽全部应变范围，塑性段无从体现；请检查 fy/E/epsU（单位：kPa）。',
    )
  }
  const plasticModulus = eta * E
  /** 应力截断点：fu 给出且硬化能到 fu 时的应变；否则 Infinity。 */
  const strainAtFu =
    fu === undefined || plasticModulus === 0 ? Number.POSITIVE_INFINITY : epsY + (fu - fy) / plasticModulus

  return {
    kind: 'steel-plastic',
    label,
    params: {
      E,
      fy,
      ...(fu === undefined ? {} : { fu }),
      hardeningRatio: eta,
      epsU,
      epsY,
    },
    E,
    stress(strain) {
      const value = requireFiniteStrain(label, strain)
      const magnitude = Math.abs(value)
      if (magnitude <= epsY) return E * value
      const plastic = fy + plasticModulus * (magnitude - epsY)
      const capped = fu === undefined ? plastic : Math.min(plastic, fu)
      return value < 0 ? -capped : capped
    },
    tangent(strain) {
      const value = requireFiniteStrain(label, strain)
      if (Math.abs(value) <= epsY) return E
      if (Math.abs(value) > strainAtFu) return 0
      return plasticModulus
    },
    yieldStrain: epsY,
    compressiveUltimateStrain: epsU,
    tensileUltimateStrain: epsU,
    compressiveStrength: fy,
    tensileStrength: fu ?? fy,
  }
}

/* ─────────────────────── concrete-confined ─────────────────────── */

/** 约束 / 非约束混凝土单轴本构的选项。 */
export interface ConcreteConfinedOptions {
  readonly kind?: 'concrete-confined' | 'confined-concrete' | string
  /** 峰值压应力 fc（kPa，正数）。 */
  readonly fc: number
  /** 峰值应变 eps0（缺省 0.002）。 */
  readonly eps0?: number
  /** 极限压应变 ecu（缺省 0.0035，必须大于 eps0）。 */
  readonly ecu?: number
  /** 残余强度比 r（缺省 0.2，取值 [0,1]）。 */
  readonly residualRatio?: number
  /** 抗拉强度 ft（缺省 0.1·fc）。 */
  readonly ft?: number
  /** 受拉软化终点应变 epsTu（缺省 5·ft/Ec）。 */
  readonly epsTu?: number
}

/** 混凝土受压上升段峰值应变缺省值（Mander 常用 0.002）。 */
export const DEFAULT_CONCRETE_PEAK_STRAIN = 0.002
/** 混凝土极限压应变缺省值（Mander 约束/非约束常用量级 0.0035–0.004）。 */
export const DEFAULT_CONCRETE_ULTIMATE_STRAIN = 0.0035
/** 混凝土残余强度比缺省值（Mander 曲线在大应变下的渐近水平）。 */
export const DEFAULT_CONCRETE_RESIDUAL_RATIO = 0.2

/**
 * 约束 / 非约束混凝土单轴本构（Mander 简化的参数化形式）。
 *
 * 公式见文件头。要点：
 *  - 初始模量 `Ec = 2·fc/eps0`，**不读材料 `elastic.E`**——抛物线自带模量，
 *    两套模量并存只会让"峰值应变"和"E"互相矛盾；
 *  - 受压上升段是抛物线、下降段是 Mander 双曲线，`x=1` 处 C¹ 连续，
 *    大应变渐近到 `residualRatio·fc`；
 *  - 受拉是"线弹性 → 线性软化 → 0"（受拉刚化最简形式，见文件头说明）。
 */
export function createConcreteConfinedModel(
  options: ConcreteConfinedOptions,
): ConstitutiveModel {
  const label = '混凝土约束单轴（concrete-confined）'
  const fc = requirePositive(label, 'fc', options.fc)
  const eps0 = optionalPositive(label, 'eps0', options.eps0) ?? DEFAULT_CONCRETE_PEAK_STRAIN
  const ecu = optionalPositive(label, 'ecu', options.ecu) ?? DEFAULT_CONCRETE_ULTIMATE_STRAIN
  if (!(ecu > eps0)) {
    throw new Error(
      `${label} 的极限压应变 ecu=${describeValue(ecu)} 必须大于峰值应变 eps0=${describeValue(eps0)}：` +
        '否则下降段不存在、极限状态与峰值状态重合。',
    )
  }
  const residualRaw = options.residualRatio
  const residualRatio =
    residualRaw === undefined || residualRaw === null
      ? DEFAULT_CONCRETE_RESIDUAL_RATIO
      : residualRaw
  if (
    typeof residualRatio !== 'number' ||
    !Number.isFinite(residualRatio) ||
    residualRatio < 0 ||
    residualRatio > 1
  ) {
    throw new Error(
      `${label} 的残余强度比 residualRatio=${describeValue(residualRatio)} 非法：` +
        '必须在 [0, 1] 内（0 = 下降段到零，1 = 峰值后不软化）。',
    )
  }
  const Ec = (2 * fc) / eps0
  const ft = optionalPositive(label, 'ft', options.ft) ?? 0.1 * fc
  const epsCr = ft / Ec
  const epsTu = optionalPositive(label, 'epsTu', options.epsTu) ?? 5 * epsCr
  if (!(epsTu > epsCr)) {
    throw new Error(
      `${label} 的受拉软化终点 epsTu=${describeValue(epsTu)} 必须大于开裂应变 ft/Ec=${describeValue(epsCr)}：` +
        '否则受拉软化段长度为负。',
    )
  }

  /** 受压应力（kPa），`epsilon ≥ 0` 表示压缩。 */
  const compressionStress = (epsilon: number): number => {
    const x = epsilon / eps0
    if (x <= 1) return fc * (2 * x - x * x)
    const descending = residualRatio + ((1 - residualRatio) * 2 * x) / (1 + x * x)
    return fc * descending
  }

  /** 受压切线（kPa），`dσ/dε`（压缩为正的坐标）。 */
  const compressionTangent = (epsilon: number): number => {
    const x = epsilon / eps0
    if (x <= 1) return ((2 * fc) / eps0) * (1 - x)
    const descending = ((1 - residualRatio) * 2 * (1 - x * x)) / (1 + x * x) ** 2
    return ((2 * fc) / eps0) * descending
  }

  /** 受拉应力（kPa，返回**正数**），`epsilon ≥ 0` 表示拉伸。 */
  const tensionStress = (epsilon: number): number => {
    if (epsilon <= epsCr) return Ec * epsilon
    if (epsilon >= epsTu) return 0
    return (ft * (epsTu - epsilon)) / (epsTu - epsCr)
  }

  return {
    kind: 'concrete-confined',
    label,
    params: {
      fc,
      ft,
      eps0,
      ecu,
      residualRatio,
      epsCr,
      epsTu,
      Ec,
    },
    E: Ec,
    stress(strain) {
      const value = requireFiniteStrain(label, strain)
      // 拉正压负：value < 0 是受压，正值是受拉。
      if (value < 0) return -compressionStress(-value)
      return tensionStress(value)
    },
    tangent(strain) {
      const value = requireFiniteStrain(label, strain)
      if (value < 0) {
        // σ = −σc(c)、ε = −c ⇒ dσ/dε = dσc/dc。
        return compressionTangent(-value)
      }
      if (value < epsCr) return Ec
      if (value >= epsTu) return 0
      return -ft / (epsTu - epsCr)
    },
    peakCompressionStrain: eps0,
    tensileCrackStrain: epsCr,
    compressiveUltimateStrain: ecu,
    tensileSofteningEndStrain: epsTu,
    compressiveStrength: fc,
    tensileStrength: ft,
  }
}

/* ─────────────────────── 工厂与材料映射 ─────────────────────── */

/**
 * 构造选项：把三套本构的参数摊平在一个字面量里（`kind` 决定用哪些）。
 *
 * 摊平而不是做成联合类型，是为了让**文档材料 → 本构**的适配层能直接展开
 * `design` / `elastic` / `constitutive.params`，不用按 kind 写三段 switch。
 */
export interface ConstitutiveOptions {
  /** 本构 kind（接受文档别名，见文件头映射表）。 */
  readonly kind: unknown
  /** 弹性模量（kPa）。`elastic` / `steel-plastic` 必填；混凝土忽略。 */
  readonly E?: number
  /** 屈服强度（kPa）。`steel-plastic` 必填。 */
  readonly fy?: number
  /** 抗拉极限（kPa）。 */
  readonly fu?: number
  /** 硬化比 η。 */
  readonly hardeningRatio?: number
  /** 钢材极限拉应变（扫描上界）。 */
  readonly epsU?: number
  /** 混凝土峰值压应力（kPa）。 */
  readonly fc?: number
  /** 混凝土峰值应变。 */
  readonly eps0?: number
  /** 混凝土极限压应变。 */
  readonly ecu?: number
  /** 混凝土残余强度比。 */
  readonly residualRatio?: number
  /** 混凝土抗拉强度（kPa）。 */
  readonly ft?: number
  /** 混凝土受拉软化终点应变。 */
  readonly epsTu?: number
}

/**
 * 按 kind 构造本构模型（唯一的统一入口）。
 *
 * @throws 未知 kind / 缺必要参数 / 参数非法时抛错（消息指出缺哪个、怎么补）。
 */
export function createConstitutive(options: ConstitutiveOptions): ConstitutiveModel {
  const kind = normalizeConstitutiveKind(options.kind)
  switch (kind) {
    case 'elastic':
      return createElasticModel({ E: requirePositive('线弹性（elastic）', 'E', options.E) })
    case 'steel-plastic':
      return createSteelPlasticModel({
        E: requirePositive('钢材双线性（steel-plastic）', 'E', options.E),
        fy: requirePositive('钢材双线性（steel-plastic）', 'fy', options.fy),
        ...(options.fu === undefined ? {} : { fu: options.fu }),
        ...(options.hardeningRatio === undefined
          ? {}
          : { hardeningRatio: options.hardeningRatio }),
        ...(options.epsU === undefined ? {} : { epsU: options.epsU }),
      })
    case 'concrete-confined':
      return createConcreteConfinedModel({
        fc: requirePositive('混凝土约束单轴（concrete-confined）', 'fc', options.fc),
        ...(options.eps0 === undefined ? {} : { eps0: options.eps0 }),
        ...(options.ecu === undefined ? {} : { ecu: options.ecu }),
        ...(options.residualRatio === undefined ? {} : { residualRatio: options.residualRatio }),
        ...(options.ft === undefined ? {} : { ft: options.ft }),
        ...(options.epsTu === undefined ? {} : { epsTu: options.epsTu }),
      })
  }
}

/** 材料没有显式 `constitutive` 时按材料种类给的缺省本构。 */
export function defaultConstitutiveKindForMaterial(material: StructMaterial): ConstitutiveKind {
  switch (material.kind) {
    case 'concrete':
      return 'concrete-confined'
    case 'steel':
    case 'rebar':
    case 'aluminum':
      return 'steel-plastic'
    case 'timber':
      // 木材暂按等效各向同性弹性材料（用户口径）；本构不参与木结构验算。
      return 'elastic'
    default:
      return 'elastic'
  }
}

/** 从材料对象的 `constitutive.params` 里读一个数值参数；读不到返回 `undefined`。 */
function paramOf(
  constitutive: MaterialConstitutive | undefined,
  key: string,
): number | undefined {
  const params = constitutive?.params
  if (params === undefined) return undefined
  const value = params[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 文档材料对象 → 本构模型。
 *
 * 参数来源（**优先级从高到低**）：
 *
 * | 本构参数 | 来源 |
 * |---|---|
 * | 弹性模量 `E` | `material.elastic.E` |
 * | 屈服强度 `fy` | `material.design.fy` → `constitutive.params.fy` |
 * | 抗拉极限 `fu` | `constitutive.params.fu` → `material.design.fu` |
 * | `hardeningRatio` / `epsU` | `constitutive.params`（缺省见工厂） |
 * | 混凝土 `fc` | `material.design.fc` → `constitutive.params.fc` |
 * | `eps0` / `ecu` / `residualRatio` / `ft` / `epsTu` | `constitutive.params`（缺省见工厂） |
 *
 * 注意 `design.fy` 在 v8 里是"设计强度（规范验算用）"，本模块把它当**本构参数**
 * 读取。这是本期刻意的简化：截面分析需要一个屈服强度，文档里唯一可用的就是它；
 * 以后本构参数与规范强度分家时，只改这张表的来源，不动模型公式。
 *
 * @throws 未知 kind（含 `damage`）/ 缺必要参数时抛错。
 */
export function constitutiveFromMaterial(
  material: StructMaterial,
  options: { readonly kind?: unknown } = {},
): ConstitutiveModel {
  const materialLabel = `材料 ${material.name}（${material.id}）`
  const constitutive = material.constitutive
  const kind = options.kind ?? constitutive?.kind ?? defaultConstitutiveKindForMaterial(material)
  const normalized = normalizeConstitutiveKind(kind)
  const E = material.elastic?.E
  const fy = material.design?.fy ?? paramOf(constitutive, 'fy')
  const fu = paramOf(constitutive, 'fu') ?? material.design?.fu
  const fc = material.design?.fc ?? paramOf(constitutive, 'fc')
  const withMaterials = (error: unknown): never => {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`${materialLabel}：${message}`)
  }
  // 先读出所有参数再展开：`exactOptionalPropertyTypes` 下不能在同一处
  // 既判断 `paramOf(...) === undefined` 又把 `paramOf(...)` 当 `number` 用。
  const hardeningRatio = paramOf(constitutive, 'hardeningRatio')
  const epsU = paramOf(constitutive, 'epsU')
  const eps0 = paramOf(constitutive, 'eps0')
  const ecu = paramOf(constitutive, 'ecu')
  const residualRatio = paramOf(constitutive, 'residualRatio')
  const ft = paramOf(constitutive, 'ft')
  const epsTu = paramOf(constitutive, 'epsTu')
  try {
    return createConstitutive({
      kind: normalized,
      ...(E === undefined ? {} : { E }),
      ...(fy === undefined ? {} : { fy }),
      ...(fu === undefined ? {} : { fu }),
      ...(hardeningRatio === undefined ? {} : { hardeningRatio }),
      ...(epsU === undefined ? {} : { epsU }),
      ...(fc === undefined ? {} : { fc }),
      ...(eps0 === undefined ? {} : { eps0 }),
      ...(ecu === undefined ? {} : { ecu }),
      ...(residualRatio === undefined ? {} : { residualRatio }),
      ...(ft === undefined ? {} : { ft }),
      ...(epsTu === undefined ? {} : { epsTu }),
    })
  } catch (error) {
    return withMaterials(error)
  }
}
