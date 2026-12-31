/**
 * 截面形状族 —— 参数契约、注册表与内置形状的**几何公式**。
 *
 * 背景：`FrameSectionDef` 曾经只能表达 `rect` 的 `b/h`，其余形状（`circle`/`H`/`box`/`T`）
 * 只是名字占位——派生层遇到它们只会报"无法按形状给出尺寸"，库里只好写死
 * `properties` 绕过。本文件把"形状 → 截面特性"变成**可算的、可注册的纯函数**：
 *  - 十个单材料形状（`rect/circle/ring/h/box/tee/channel/angle/zed/polygon`）与
 *    一个多材料形状 `composite`（换算截面法，见 {@link COMPOSITE_SHAPE}）由
 *    {@link createBuiltinSectionShapeRegistry} 一次性登记；
 *  - 派生层只认 `SectionShapeRegistry.get(shape)?.compute(params, context)`，
 *    不再有 `shape === 'rect'` 之类的硬编码分支。
 *
 * 单材料形状与 `composite` 的差别不在"公式难易"，而在**输入与输出**：
 * 单材料形状的输入是 `params`、输出是一种材料的特性；`composite` 的输入是
 * `context.parts`（每块带自己的材料）+ 参考材料 `E_ref`，输出是折算成参考材料的
 * 等效特性。求解器内核仍只吃一个 `E` —— 多材料的能力止步于派生层。
 *
 * ## 坐标约定（全部公式都按这一节推导，改约定必须同步改这里）
 *
 * 截面平面内取 `x` 沿 **b（宽）方向**、`y` 沿 **h（高）方向**，单位米。
 * `x → y` 为**逆时针**（右手系）。与 `SectionProperties` 的轴约定一致：
 *
 *  - `Iu = ∫ y² dA`：绕 u 轴的惯性矩（u 轴沿 b，弯曲发生在 h 方向）；
 *  - `Iv = ∫ x² dA`：绕 v 轴的惯性矩（v 轴沿 h）；
 *  - `Iuv = ∫ x y dA`：惯性积（关于形心轴）。
 *
 * 对 `rect`：`b` 沿 u、`h` 沿 v，于是 `Iu = b·h³/12`（强轴）、`Iv = h·b³/12`。
 * 这与仓库既有约定（`bio-struct-model` 的 `rectanglePrincipalMoments`、
 * 库文件 `hSectionProperties`）完全一致，换了就与前一步的求解结果无法对比。
 *
 * ## 主轴转角 `principalAngle` 的符号约定（**必须看**）
 *
 * 定义：
 *
 * ```
 * principalAngle = 0.5 · atan2(−2·Iuv, Iu − Iv)
 * ```
 *
 * 推导：把**坐标轴**绕形心逆时针转 θ（同一点在新坐标下的坐标为
 * `x' = x·cosθ + y·sinθ`、`y' = −x·sinθ + y·cosθ`），惯性积变为
 *
 * ```
 * Iuv(θ) = (Iu − Iv)/2 · sin2θ + Iuv · cos2θ
 * ```
 *
 * 令 `Iuv(θ) = 0` 得 `tan2θ = −2·Iuv/(Iu − Iv)`，即上式的 θ。所以：
 *
 * > **principalAngle 是从轮廓 b 轴量到主 u 轴、逆时针为正的转角。**
 * > 等价地：把**坐标轴**逆时针转 `principalAngle` 后，惯性积为 0，
 * > 新的 `Iu/Iv` 就是主惯性矩。
 *
 * ⚠️ 若直接拿**轮廓点**去转，方向相反：把轮廓绕形心**顺时针**转
 * `principalAngle`（即逆时针转 `−principalAngle`）才与上面的坐标轴旋转等价。
 * 这是本约定最容易写反的一步——测试里两种转法必须只选一种并写明。
 *
 * 符号约定只影响适配层把转角叠加到 `bDir/hDir` 的方向；`Iuv ≈ 0` 这个可验证事实
 * 与转法无关，测试就是按"坐标轴逆时针转 `principalAngle`"验证的。
 *
 * 双轴对称截面 `Iuv = 0` 且 `Iu ≠ Iv` → 转角 0；单轴对称（tee/channel/h 不等翼缘）
 * 的对称轴本身就是主轴 → 转角 0；`angle`/`zed` 才真的斜。
 *
 * ## 近似口径（不要当成精确解）
 *
 *  - `J`：开口薄壁 `Σ(b·t³)/3`、闭口 `4·Am²·t/s_m`、矩形 Saint-Venant 级数首项；
 *    全部**不含圆角、不计翘曲约束**。扭转常数在工程上本就按近似值用，
 *    但不要拿它做精确对照。
 *  - `h`/`channel`/`zed` 等**忽略圆角（r）**：`A`、`Iu` 比规格表（含圆角）系统性偏小
 *    约 1%–5%，见内置库 `sections.ts` 的对拍说明。
 *  - `WplU/WplV`（塑性截面模量）是**几何量**，与材料无关（`M_p = W_pl·f_y` 里的
 *    `f_y`/γ 属规范插件）。`rect/circle/ring/box` 用闭式；`h/channel/tee/angle/zed`
 *    按矩形并集做 **2000 条切片**数值积分、`polygon` 用 **4000 条**（方法见
 *    {@link plasticModulusBySlices}）。矩形并集对齐宽度跳变点后是**精确**的；
 *    多边形 4000 条时相对误差 <1e-8。**都不是**含圆角的规格表值：与 `A/Iu` 一样
 *    按名义尺寸算。圆角对 `A/Iu` 有 2%–3% 的贡献，但对 `W_pl` 影响 <0.5%——
 *    圆角加在翼缘与腹板交界、紧贴塑性中性轴（见测试里的 HW300×300 对拍）。
 *  - `composite` 的 `WplU/WplV` **显式不给**：多材料截面的塑性中性轴取决于
 *    各材料的强度比（`f_y` 之比），"塑性截面模量"没有单一定义，应由规范插件
 *    按材料分别算（见 {@link COMPOSITE_SHAPE}）。
 *  - `Asu/Asv`（Timoshenko 剪切面积）按薄壁/矩形近似；`W` 按几何轴取
 *    "惯性矩 ÷ 最远纤维距离"，对斜主轴截面（angle/zed）它**不是**主轴截面模量，
 *    验算要用主轴时须先按 `principalAngle` 旋转。**刚度**用的主轴转角已由派生
 *    合成 `sectionAngle` 并写成 `Iy/Iz/Iyz`（v15 起，适配层直接用这组键）；
 *    `Wu/Wv/WplU/WplV` 仍是几何轴值，验算插件按主轴取用时需自己换算。
 *  - **复合截面**（`composite`）的 `I_eq` 是换算截面的精确平行轴结果，但
 *    `J_eq = Σ n_i·J_i` 是近似（见 {@link COMPOSITE_SHAPE}）。**整体开口截面**
 *    （含开口且没有任何闭口/实心分区）直接失败——那条不是精度问题，而是
 *    "没有可靠近似，宁可拒绝"；混合截面按同一近似计算并标记 `jApproximation`。
 *
 * ## 只进 `props`、求解器不读的量
 *
 *  - `centroidOffset`：`tee`/`channel` 的形心不在轮廓包围盒中心。本期约定
 *    "控制点即形心轴"，派生只把偏移写进 `props` 供将来使用，**不传给求解器**
 *    （内核没有单元偏心）。
 *  - `Wu/Wv/WplU/WplV`：验算用，本就不该进刚度矩阵；派生把它们写进 `props`
 *    让验算插件有消费路径。
 *
 * 主轴转角**已经**进求解器：派生把它（与构件 `beta` 合成 `sectionAngle`）换算成
 * 局部系的 `Iy/Iz/Iyz` 写进 `props`，适配层有这组键时直接使用，不再按几何轴
 * 取惯性矩（`beta = principalAngle = 0` 时不写这组键，旧 IR 逐位不变）。
 */

import { createDisposable } from '@building-in-one/bio-core'
import type { Disposable } from '@building-in-one/bio-core'

import type { CompositePart, CompositePartRole, MaterialDef, SectionShape } from './document.ts'

/**
 * 主轴转角的合法区间：`(−π/2, π/2]`。
 *
 * 主轴是无向的，转角超出半圈没有额外含义；而 `(−π/2, π/2]` 恰好覆盖
 * `atan2` 半角能给出的全部值，所以超出这个范围的数一定是填错（或单位错）。
 */
export const PRINCIPAL_ANGLE_RANGE = '(−π/2, π/2]'

/**
 * 校验 `principalAngle` 是否合法（有限数且在 {@link PRINCIPAL_ANGLE_RANGE} 内）。
 *
 * 校验器与库导入共用**同一份判断**：两处各写一份，迟早出现
 * "校验说合法、导入说非法"的分裂结论。
 */
export function isValidPrincipalAngle(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > -Math.PI / 2 &&
    value <= Math.PI / 2
  )
}

/** 参数单位：米 / 弧度。 */
export type SectionParamUnit = 'm' | 'rad'

/**
 * 一个形状参数的元数据。
 *
 * 它同时服务三处：界面按 `label`/`description` 生成输入框与提示、
 * 文档校验按 `required`/`unit` 校验缺参与单位、计算书按 `description` 写口径。
 *
 * **尺寸不许写进 `label`/`description`**（例如"腹板厚（典型 8mm）"）：
 * 工程尺度随截面型号变化，写死会误导用户以为那是规格表默认值。
 * 需要给界面一个**预填建议**时走 {@link SectionParamSpec.defaultValue}，
 * 并明确它只是 UI 建议值、不是文档默认值。
 */
export interface SectionParamSpec {
  /** 界面显示名，如 `'腹板厚'`。 */
  readonly label: string
  /** 参数单位（米 / 弧度）。 */
  readonly unit: SectionParamUnit
  /** 是否必填；可选参数缺省时由形状公式取派生默认值（如 `h` 的 `bb` 缺省 = `b`）。 */
  readonly required: boolean
  /** 界面提示与人读文档：这个参数是什么、量的是哪一段。 */
  readonly description: string
  /**
   * **界面预填建议**（单位与 `unit` 一致，米）：工程上常用量级的尺寸，
   * 不是规格表默认值，也**不参与** `compute()` 的缺省逻辑——
   * `required: false` 的派生默认仍由形状公式自己算（如 `h` 的 `bb` 缺省 = `b`）。
   *
   * 它只用于新建草稿 / 切换形状时把输入框填成可算的一组尺寸，省掉用户
   * "六个框全空、得自己猜"的一步。写进文档时仍是用户在界面上确认过的值；
   * 服务端校验、必填语义、正数要求一律不变。省略表示该参数没有预填建议
   * （`polygon` 的轮廓、`composite` 的分区必须由用户给）。
   */
  readonly defaultValue?: number
}

/**
 * 形状计算的结果（**不可变**，单位 SI）。
 *
 * 必填四项（`A/Iu/Iv/J`）是刚度矩阵的输入；其余按形状能算多少给多少，
 * 算不出来的**省略**而不是填 0——0 会被下游当成"算过且为零"。
 */
export interface ComputedSection {
  /** 面积（m²）。 */
  readonly A: number
  /** 绕第 2 轴 v（高度方向）的惯性矩（m⁴，SAP `I22`）。 */
  readonly Iv: number
  /** 绕第 3 轴 w（宽度方向）的惯性矩（m⁴，SAP `I33`）。 */
  readonly Iw: number
  /** 扭转常数（m⁴，近似值，口径见文件头）。 */
  readonly J: number
  /** 绕第 2 轴 v 的截面模量（m³）。 */
  readonly Wv?: number
  /** 绕第 3 轴 w 的截面模量（m³）。 */
  readonly Ww?: number
  /**
   * 绕第 2 轴 v 的塑性截面模量（m³）：`W_pl,v = ∫_A |w − w_pna| dA`。
   */
  readonly WplV?: number
  /**
   * 绕第 3 轴 w 的**塑性截面模量**（m³）：`W_pl,w = ∫_A |v − v_pna| dA`。
   *
   * 它是**纯几何量、与材料无关**：塑性弯矩 `M_p = W_pl,w·f_y` 里的屈服强度
   * `f_y`（以及抗力分项系数、塑性发展系数 γ）属于**规范插件**，不进几何公式。
   * 这与 `Ww = Iw/(h/2)` 的弹性模量是两回事：`W_pl/W` 就是形状系数
   * （矩形 1.5、圆 1.7、工字钢约 1.1–1.2）。
   *
   * `v_pna` 是**塑性中性轴**（把面积对半分的轴），不是形心轴：
   * 单轴对称截面（`tee`/`channel`）的 PNA 与形心不重合，必须按面积二分求，
   * 不能直接套 `(A/2)·最远纤维距离`——那只对双轴对称截面成立。
   *
   * 各形状的求法（闭式 / 数值积分、精度口径）见文件头"近似口径"；
   * 多材料 `composite` **显式不给**（见 {@link ComputedSection.composite} 的说明）。
   */
  readonly WplW?: number
  /** v 向（沿 h / 高度方向）剪切面积（m²，SAP `AS2`）。 */
  readonly Asv?: number
  /** w 向（沿 b / 宽度方向）剪切面积（m²，SAP `AS3`）。 */
  readonly Asw?: number
  /**
   * 主轴相对轮廓 b 轴的转角（弧度）。
   *
   * 符号约定见文件头：**从 b 轴量到主 u 轴、逆时针为正**；
   * 等价于把坐标轴逆时针转该角后惯性积为 0。
   * 双轴对称/单轴对称截面为 0，省略等同 0。
   */
  readonly principalAngle?: number
  /**
   * 形心相对**轮廓包围盒中心**的偏移（米），`[Δb, Δh]`。
   *
   * 仅在形心不在包围盒中心时给出（`tee`/`channel`/不等翼缘 H/角钢/多边形）。
   * 复合截面给出的则是"组合形心相对**截面参考点**"的偏移（参考点 = 构件控制点，
   * 不一定是包围盒中心）。
   * 本期**不传给求解器**（内核无单元偏心），只写进派生 `props` 备将来使用。
   */
  readonly centroidOffset?: readonly [number, number]
  /**
   * 复合截面的换算明细（仅 `composite` 形状给出），用于追溯每一块的模量比与
   * 自身特性。求解器只吃折算后的 `A/Iu/Iv/J/As`，这份明细只进派生 `props`。
   */
  readonly composite?: CompositeSectionTrace
}

/** 复合截面扭转常数的来源标记（`composite.jApproximation`）。 */
export type CompositeTorsionApproximation =
  /** 全部分区都是闭口/实心：`J_eq = Σ n_i·J_i` 是标准的换算截面近似。 */
  | 'transformed'
  /**
   * 含开口分区，但**至少有一块闭口/实心分区**：扭转主要由闭口/实心块承担，
   * 开口块的 `n_i·J_i` 只是小量（例如埋在混凝土里的 H 型钢）。
   * `J_eq` 仍按 `Σ n_i·J_i` 计算，但这个标记告诉下游"J 含开口分区的贡献"。
   */
  | 'includes-open'

/** 一个分区的换算明细（`composite` 形状专用）。 */
export interface CompositePartTrace {
  readonly materialId: number
  /** 分区角色；未给 `role` 时按 `'other'`。 */
  readonly role: CompositePartRole
  /** 模量比 `n = E_i / E_ref`。 */
  readonly n: number
  /** 分区自身面积（m²，未折算）。 */
  readonly A: number
  /** 分区自身绕形心第 2 轴 v（高）的惯性矩（m⁴，未折算）。 */
  readonly Iv: number
  /** 分区自身绕形心第 3 轴 w（宽）的惯性矩（m⁴，未折算）。 */
  readonly Iw: number
}

/** 复合截面的换算明细：参考材料 E 与各分区的模量比/自身特性。 */
export interface CompositeSectionTrace {
  /** 参考材料弹性模量（Pa）。 */
  readonly eRef: number
  /**
   * 扭转常数 `J_eq` 的来源标记，见 {@link CompositeTorsionApproximation}。
   *
   * 下游（验算/计算书）据此判断这个 J 是"全闭口/实心的标准换算近似"
   * 还是"含开口分区的混合截面近似"——后者对扭转敏感的验算应更谨慎，
   * 或改用 `properties` 直接给 J。
   */
  readonly jApproximation: CompositeTorsionApproximation
  readonly parts: readonly CompositePartTrace[]
}

/**
 * `compute` 的附加输入：放不进 `Record<string, number>` 的几何与材料。
 *
 *  - `outline`：`polygon` 的轮廓点列（`FrameSectionDef.outline`）。参数表刻意保持
 *    "名字 → 数值"，点列单独放在 `FrameSectionDef.outline` 上——把点列塞进
 *    `params` 的若干 `p0x/p0y/...` 键既难校验、也无法表达点数的变化。
 *  - `parts` / `materials` / `referenceModulus`：`composite` 的分区、材料表与
 *    参考材料 E。单材料形状一律忽略这三项。
 */
export interface SectionComputeContext {
  /** 轮廓点列（米，逆时针），`polygon` 使用；其它形状忽略。 */
  readonly outline?: readonly (readonly [number, number])[]
  /**
   * 文档的材料表（id → `MaterialDef`），`composite` 按分区的 `materialId` 查 `E`。
   * 单材料形状忽略。
   */
  readonly materials?: ReadonlyMap<number, MaterialDef>
  /** 组合截面的分区（`FrameSectionDef.parts`）；单材料形状忽略。 */
  readonly parts?: readonly CompositePart[]
  /**
   * 参考材料弹性模量 `E_ref`（Pa），组合截面换算的基准。
   *
   * `compute` 拿不到 `member`（形状公式只认参数，这是刻意的：公式不该知道
   * 构件、约束和荷载），所以由派生层用 `member.materialId` 解析出参考材料后
   * 传进来。**复合截面缺它必须显式失败**——没有基准就不知道该把钢折成几倍混凝土，
   * 猜一个只会在刚度上错一个量级且不报错。
   */
  readonly referenceModulus?: number
}

/**
 * 一个可注册的截面形状。
 *
 * `params` 是**数据**（驱动界面与校验），`compute` 是**纯函数**（驱动派生）。
 * 两者写在同一个 spec 里，是为了让"界面上能填的参数"与"公式真正用到的参数"
 * 不可能漂移成两套。
 */
export interface SectionShapeSpec {
  /** 形状标识；与 `SectionShape` 联合类型逐一对应。 */
  readonly kind: SectionShape
  /** 人读的显示名，如 `'H 型钢'`。 */
  readonly label: string
  /** 参数表：键名即 `FrameSectionDef.params` 的键。 */
  readonly params: Readonly<Record<string, SectionParamSpec>>
  /**
   * 由参数计算截面特性（纯函数，单位米 → 米、m²、m⁴）。
   *
   * @param params 形状参数；必填项缺失/非正时**抛错**（消息指出缺哪个、怎么补），
   *               不做默认值猜测。
   * @param context 放不进参数表的几何（`polygon` 的轮廓点列）。
   * @throws 参数缺失/非正、几何自相矛盾（如腹板净高 ≤ 0、多边形少于 3 点）时抛出。
   */
  compute(
    params: Readonly<Record<string, number>>,
    context?: SectionComputeContext,
  ): ComputedSection
}

/**
 * 形状注册表。
 *
 * 与 `LibraryRegistry` / `CheckRegistry` 同构：注册返回 `Disposable`，
 * `list()` 按登记顺序（界面展示顺序），`get()` 查不到返回 `undefined`（查询不是断言）。
 */
export interface SectionShapeRegistry {
  /**
   * 登记一个形状。
   *
   * @throws 同一 `kind` 已登记、或 spec 的形状不合法（缺 label、`params` 不是对象、
   *         `compute` 不是函数、参数元数据不完整）时抛出——那是插件实现错误，
   *         装配期就该失败，而不是等到派生一根梁时才炸。
   */
  register(spec: SectionShapeSpec): Disposable
  /** 全部已登记形状，**按登记顺序**。 */
  list(): readonly SectionShapeSpec[]
  /** 按 `kind` 取形状；不存在返回 `undefined`。 */
  get(kind: string): SectionShapeSpec | undefined
  /** 是否登记了该 `kind`。 */
  has(kind: string): boolean
}

/* ─────────────────────────── 参数与数值工具 ─────────────────────────── */

/** 安全地写出未知值，供错误消息使用（不依赖可能抛错的 ToPrimitive）。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON。
  }
  return `<${typeof value}>`
}

/**
 * 取一个**必填**的正数参数。
 *
 * 消息里带上形状名、参数键与参数表里的中文名：派生报错时用户需要知道
 * "缺的是腹板厚还是翼缘厚"，只说 `params.tw` 等于让他去翻代码。
 */
function requireParam(
  shape: string,
  params: Readonly<Record<string, number>>,
  paramsMeta: Readonly<Record<string, SectionParamSpec>>,
  key: string,
): number {
  const value = params[key]
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    const meta = paramsMeta[key]
    // 消息里同时给 params 键与中文名：下游（workbench 的"派生失败"包装）按 `params`
    // 定位字段，人按"腹板厚"定位；只给其中一种，总有一边要翻代码。
    const label = meta === undefined ? `params.${key}` : `params.${key}（${meta.label}）`
    throw new Error(
      `截面形状 ${shape} 的参数 ${label} 缺失或不是正的有限数（${meta?.unit ?? 'm'}），` +
        `实际 ${describeValue(value)}；` +
        '请补上该尺寸，或直接给出 properties（A/Iu/Iv/J）。派生不猜截面尺寸。',
    )
  }
  return value
}

/** 取一个**可选**的正数参数；给了就必须是正的有限数，没给返回 `undefined`。 */
function optionalParam(
  shape: string,
  params: Readonly<Record<string, number>>,
  paramsMeta: Readonly<Record<string, SectionParamSpec>>,
  key: string,
): number | undefined {
  const value = params[key]
  if (value === undefined) return undefined
  return requireParam(shape, params, paramsMeta, key)
}

/** 几何自相矛盾时的统一报错（例如腹板净高算出来 ≤ 0）。 */
function invalidGeometry(shape: string, detail: string): Error {
  return new Error(
    `截面形状 ${shape} 的尺寸自相矛盾：${detail}；` +
      '请检查 params 是否填岔（例如把高填进了厚），或直接给出 properties（A/Iu/Iv/J）。',
  )
}

/**
 * 由惯性矩/惯性积求主轴转角（弧度）。
 *
 * 公式与符号约定见文件头。两个数值边界在这里显式处理：
 *  - `Iuv` 相对量级可忽略 → 转角 0，避免 `atan2` 把 1e-20 的噪声放大成 90°；
 *  - `Iu ≈ Iv` → 主轴与 b 轴成 ±45°，此时 `atan2` 的符号由浮点噪声决定
 *    （等边角钢就是这种情况），直接用 `Iuv` 的符号给出稳定结果。
 */
/**
 * 由截面几何惯性张量 `(Iw, Iv, Ivw)` 计算主轴相对轮廓轴 `(v, w)` 绕 `+u` 的旋转角（弧度）。
 *
 * 在右手系 `(u, v, w)` 下（`v` 沿高 `h`、`w` 沿宽 `b`），旋转角 `+θ` 把 `v` 转向 `+w`：
 * `v' = v·cosθ + w·sinθ`、`w' = −v·sinθ + w·cosθ`，令 `Ivw' = 0` 得
 * `principalAngle = 0.5 · atan2(2 · Ivw, Iw − Iv)`（当 `Iw ≈ Iv` 时取 `±π/4`）。
 */
function principalAngleFrom(Iw: number, Iv: number, Ivw: number): number {
  const scale = Math.max(Math.abs(Iw), Math.abs(Iv), Number.MIN_VALUE)
  if (Math.abs(Ivw) <= 1e-15 * scale) return 0
  const delta = Iw - Iv
  if (Math.abs(delta) <= 1e-12 * scale) {
    return Ivw > 0 ? Math.PI / 4 : -Math.PI / 4
  }
  const halfPi = Math.PI / 2
  let angle = 0.5 * Math.atan2(2 * Ivw, delta)
  if (angle <= -halfPi) angle += Math.PI
  if (angle > halfPi) angle -= Math.PI
  return angle
}

/** 只有真的偏离包围盒中心才给出偏移；居中形状省略该字段（省略等同 0）。 */
function offsetOrUndefined(
  du: number,
  dv: number,
  scale: number,
): readonly [number, number] | undefined {
  if (Math.abs(du) <= 1e-12 * scale && Math.abs(dv) <= 1e-12 * scale) return undefined
  return [du, dv]
}

/** 正的有限数守卫（换算截面的内部检查用）。 */
function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * 分区特性的正值守卫。
 *
 * 分区特性来自分区形状公式；公式本身有参数守卫，但组合截面还要拿它们做
 * 模量比与平行轴运算——一旦某个公式返回 NaN，会在 `A_eq/I_eq` 里被放大成
 * 整张刚度矩阵的 NaN，而那时已经离开出错的分区很远。在这里挡住并点名分区。
 */
function assertPositivePartProperty(partLabel: string, key: string, value: unknown): void {
  if (!isPositiveNumber(value)) {
    throw new Error(
      `${partLabel} 的形状公式给出的 ${key}=${describeValue(value)} 不是正的有限数；` +
        '分区特性必须为正，否则组合截面的刚度矩阵会退化或变成 NaN。请检查该分区的 params（米）。',
    )
  }
}

/** 矩形绕自身水平轴的惯性矩（局部小工具，供多个形状复用）。 */
function rectMomentOfInertia(width: number, height: number): number {
  return (width * height ** 3) / 12
}

/**
 * 矩形 Saint-Venant 扭转常数（近似）。
 *
 * 标准近似 `J = a·b³/3·(1 − 0.63·b/a)` 里 `a` 必须是**长边**、`b` 是短边。
 * 直接照抄 `b·h³/3·(1 − 0.63b/h)` 在 `h < b`（扁梁）时会把长边当短边，
 * 扭转刚度偏小一半以上，所以这里先排序。
 *
 * 导出给 `bio-struct-model` 的 `rectanglePrincipalMoments` 复用：矩形截面的
 * `J` 只有这一份公式，避免"按 b/h 手算"与"截面 registry"两个入口分叉。
 */
export function rectTorsionConstant(b: number, h: number): number {
  const long = Math.max(b, h)
  const short = Math.min(b, h)
  return (long * short ** 3 / 3) * (1 - 0.63 * (short / long))
}

/** 开口薄壁自由扭转：`J ≈ Σ(b_i·t_i³)/3`。 */
function openSectionTorsionConstant(segments: readonly (readonly [number, number])[]): number {
  let sum = 0
  for (const [length, thickness] of segments) sum += length * thickness ** 3
  return sum / 3
}

/* ─────────────────── 塑性截面模量（数值积分） ─────────────────── */

/**
 * 形状的**轴对齐矩形分解**（米）：`x ∈ [x0,x1]`、`y ∈ [y0,y1]`。
 *
 * 各矩形**互不重叠**（相邻块可以共边）。薄壁形状本来就是矩形拼成的，
 * 这里只是把它们显式写出来，供 {@link plasticModulusBySlices} 取"某高度处的总宽度"。
 * 形状公式本身仍按闭式算 `A/Iu/Iv`；本分解**只**用于塑性截面模量。
 */
interface SectionBand {
  readonly x0: number
  readonly x1: number
  readonly y0: number
  readonly y1: number
}

/** 切片方向：沿 `y` 切片算绕 u 轴（水平塑性中性轴），沿 `x` 切片算绕 v 轴。 */
type PlasticSliceAxis = 'y' | 'x'

/** {@link plasticModulusBySlices} 的结果（面积同时返回，便于调用方自检）。 */
export interface PlasticSectionResult {
  /** 切片积出的面积（m²）；对矩形并集/多边形应与形状闭式的 `A` 一致。 */
  readonly area: number
  /** 塑性截面模量（m³）。 */
  readonly plasticModulus: number
  /** 面积二分得到的塑性中性轴位置（米，落在切片坐标上）。 */
  readonly plasticNeutralAxis: number
}

/** 复杂形状的切片数；选择理由与精度见 {@link plasticModulusBySlices}。 */
const PLASTIC_SLICE_COUNT = 2000

/** 任意多边形的切片数：斜边让被积函数变成二次，需要更多切片达到同一精度。 */
const POLYGON_PLASTIC_SLICE_COUNT = 4000

/** 一次切片采样的结果（内部结构，不导出）。 */
interface SliceSampling {
  readonly midpoints: readonly number[]
  readonly slabAreas: readonly number[]
  readonly leftEdges: readonly number[]
  readonly slabWidths: readonly number[]
  readonly totalArea: number
}

/**
 * 把 `[min, max]` 按折点切成若干区间，并按长度比例给每个区间分配切片数。
 *
 * 折点对齐是精度的关键：h/channel/tee 的腹板与翼缘在固定高度处宽度跳变，
 * 一条切片若跨过跳变处，中点宽度既不是左侧宽度也不是右侧宽度，
 * 面积与 W_pl 都会只有 O(h) 精度。把切片边界钉在跳变处后，
 * 每条切片内的宽度是常数，中点法对分段常宽截面是**精确**的。
 */
function sliceBounds(
  min: number,
  max: number,
  breakpoints: readonly number[],
): readonly number[] {
  const inner: number[] = []
  for (const point of breakpoints) {
    if (Number.isFinite(point) && point > min && point < max) inner.push(point)
  }
  inner.sort((left, right) => left - right)
  const bounds: number[] = [min]
  for (const point of inner) {
    // 重复折点（共边的两块贡献同一个坐标）只保留一次；相等即去重。
    if (point > bounds[bounds.length - 1]!) bounds.push(point)
  }
  bounds.push(max)
  return bounds
}

/** 按区间长度比例分配切片数，每个区间至少 1 条；总条数允许与请求值略有出入。 */
function sliceCounts(bounds: readonly number[], strips: number): readonly number[] {
  const totalLength = bounds[bounds.length - 1]! - bounds[0]!
  const counts: number[] = []
  for (let index = 0; index + 1 < bounds.length; index++) {
    const length = bounds[index + 1]! - bounds[index]!
    counts.push(Math.max(1, Math.round((strips * length) / totalLength)))
  }
  return counts
}

/**
 * 在每条切片中点采样宽度，得到切片面积与中点坐标。
 *
 * `widthAt` 允许返回 0（切片落在轮廓外，例如非凸多边形的凹口），
 * 但不允许 NaN/Infinity/负数——那说明宽度函数本身写错了。
 */
function sampleSlices(
  widthAt: (slice: number) => number,
  bounds: readonly number[],
  counts: readonly number[],
): SliceSampling {
  const midpoints: number[] = []
  const slabAreas: number[] = []
  const leftEdges: number[] = []
  const slabWidths: number[] = []
  let totalArea = 0
  for (let index = 0; index < counts.length; index++) {
    const left = bounds[index]!
    const right = bounds[index + 1]!
    const count = counts[index]!
    const step = (right - left) / count
    for (let slice = 0; slice < count; slice++) {
      const midpoint = left + (slice + 0.5) * step
      const width = widthAt(midpoint)
      if (!Number.isFinite(width) || width < 0) {
        throw new Error(
          `塑性截面模量的切片积分取到非法宽度 ${describeValue(width)}（切片坐标 ${midpoint.toFixed(9)} m）；` +
            '宽度函数必须返回有限的非负数，NaN/Infinity/负数会污染整个 W_pl。',
        )
      }
      const slabLeft = left + slice * step
      const area = width * step
      midpoints.push(midpoint)
      slabAreas.push(area)
      leftEdges.push(slabLeft)
      slabWidths.push(step)
      totalArea += area
    }
  }
  return { midpoints, slabAreas, leftEdges, slabWidths, totalArea }
}

/**
 * 面积二分求**塑性中性轴**：从下往上累积面积，首次达到 `A/2` 的那条切片内
 * 按面积线性插值。不能用形心代替——`tee`/`channel`/`angle` 的 PNA 与形心不重合。
 */
function areaBisector(sampling: SliceSampling): number {
  const half = sampling.totalArea / 2
  let cumulative = 0
  for (let index = 0; index < sampling.slabAreas.length; index++) {
    const slabArea = sampling.slabAreas[index]!
    if (cumulative + slabArea >= half) {
      const fraction = slabArea > 0 ? (half - cumulative) / slabArea : 0
      const clamped = Math.min(Math.max(fraction, 0), 1)
      return sampling.leftEdges[index]! + clamped * sampling.slabWidths[index]!
    }
    cumulative += slabArea
  }
  // 只有 totalArea = 0 才会走到这里，而调用方已拒绝非正面积。
  return sampling.leftEdges[sampling.leftEdges.length - 1] ?? 0
}

/**
 * 用**切片数值积分**算塑性截面模量 `W_pl = ∫_A |t − t_pna| dA`。
 *
 * ## 方法（两遍切片）
 *
 * 1. 把 `[min, max]` 按 `breakpoints`（宽度跳变/折点）切段，按长度比例分配
 *    共 `strips` 条切片（每段至少 1 条）；
 * 2. 第一遍在每条切片中点采样宽度，得 `A = Σ w_i·h_i`，再用累计面积二分求
 *    `t_pna`（面积平分点，切片内线性插值）；
 * 3. 第二遍把 `t_pna` 也作为切片边界重新切段，累加 `Σ a_i·|t_i − t_pna|`。
 *
 * 为什么要第二遍：`|t − t_pna|` 在 `t_pna` 处有折点。把折点对齐到切片边界后，
 * **分段常宽**截面（h/channel/tee/angle/zed 都是矩形并集）每条切片内的
 * 被积函数是线性的，中点法**精确**；**分段线性宽度**截面（多边形斜边）是二次的，
 * 中点法误差 O(h²)。
 *
 * ## 精度声明（这是数值近似，不要当成精确解）
 *
 * | 输入 | `strips` | 相对误差（实测） |
 * |---|---|---|
 * | 矩形并集（h/channel/tee/angle/zed） | 2000 | ~1e-12（仅浮点） |
 * | 直线边多边形（含非凸） | 4000 | <1e-8 |
 * | 解析圆宽度（仅供测试校验积分器） | 2000 | ~8e-6（√ 端部奇异，O(strips^-3/2)） |
 *
 * 曲边截面（圆/圆环）在生产代码里走**闭式**，不走这条路径——切片法在曲边端部
 * 只有 O(N^-3/2) 收敛，2000 条到不了 1e-6。
 *
 * 导出这个函数是为了让测试直接对矩形/圆做解析对拍，也方便自定义形状插件复用；
 * 生产内的 h/tee/channel/angle/zed/polygon 都通过它计算。
 *
 * @param widthAt 切片坐标 `t` 处的**总宽度**（多个分离部分之和），必须 ≥ 0。
 * @param range 切片坐标的包围范围 `[min, max]`，要求 `max > min`。
 * @param strips 期望切片数（正整数）；实际总条数按 `breakpoints` 分段后略有出入。
 * @param breakpoints 宽度函数的跳变/折点，切片边界会先对齐到它们；可省略。
 */
export function plasticModulusBySlices(
  widthAt: (slice: number) => number,
  range: readonly [number, number],
  strips: number,
  breakpoints: readonly number[] = [],
): PlasticSectionResult {
  const [min, max] = range
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    throw new Error(
      `塑性截面模量的切片范围必须是 [min, max] 且 max > min，实际 [${describeValue(min)}, ${describeValue(max)}]；` +
        '尺寸非正/非有限会让 W_pl 没有物理意义。',
    )
  }
  if (!Number.isInteger(strips) || strips < 1) {
    throw new Error(
      `塑性截面模量的切片数必须是正整数，实际 ${describeValue(strips)}；` +
        '0 或负数积不出面积，非整数切片没有意义。',
    )
  }

  const firstBounds = sliceBounds(min, max, breakpoints)
  const first = sampleSlices(widthAt, firstBounds, sliceCounts(firstBounds, strips))
  if (!Number.isFinite(first.totalArea) || first.totalArea <= 0) {
    throw new Error(
      `塑性截面模量的切片积出面积 ${describeValue(first.totalArea)} m²，必须为正；` +
        '请检查宽度函数与切片范围是否对得上（宽度全为 0 说明范围切错了）。',
    )
  }
  const plasticNeutralAxis = areaBisector(first)

  // 第二遍把 PNA 作为切片边界：矩形并集从此是精确的，多边形是 O(h²)。
  const secondBounds = sliceBounds(min, max, [...breakpoints, plasticNeutralAxis])
  const second = sampleSlices(widthAt, secondBounds, sliceCounts(secondBounds, strips))
  let plasticModulus = 0
  for (let index = 0; index < second.midpoints.length; index++) {
    plasticModulus +=
      second.slabAreas[index]! * Math.abs(second.midpoints[index]! - plasticNeutralAxis)
  }
  return { area: first.totalArea, plasticModulus, plasticNeutralAxis }
}

/** 矩形并集在切片方向上的包围范围。 */
function bandSliceRange(
  bands: readonly SectionBand[],
  axis: PlasticSliceAxis,
): readonly [number, number] {
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const band of bands) {
    const lower = axis === 'y' ? band.y0 : band.x0
    const upper = axis === 'y' ? band.y1 : band.x1
    min = Math.min(min, lower)
    max = Math.max(max, upper)
  }
  return [min, max]
}

/** 矩形并集的全部切片边界（每条带的上下/左右边）；重复坐标由积分器去重。 */
function bandSliceBreakpoints(
  bands: readonly SectionBand[],
  axis: PlasticSliceAxis,
): readonly number[] {
  const points: number[] = []
  for (const band of bands) {
    points.push(axis === 'y' ? band.y0 : band.x0, axis === 'y' ? band.y1 : band.x1)
  }
  return points
}

/** 矩形并集在切片坐标 `t` 处的总宽度（与切片方向垂直）。 */
function bandWidthAt(
  bands: readonly SectionBand[],
  axis: PlasticSliceAxis,
): (slice: number) => number {
  return (slice) => {
    let total = 0
    for (const band of bands) {
      if (axis === 'y') {
        if (slice >= band.y0 && slice <= band.y1) total += band.x1 - band.x0
      } else if (slice >= band.x0 && slice <= band.x1) {
        total += band.y1 - band.y0
      }
    }
    return total
  }
}

/** 由矩形并集算 `WplW/WplV`（2000 条切片；对分段常宽截面是精确的）。 */
function plasticModulusForBands(bands: readonly SectionBand[]): {
  readonly WplW: number
  readonly WplV: number
} {
  const w = plasticModulusBySlices(
    bandWidthAt(bands, 'y'),
    bandSliceRange(bands, 'y'),
    PLASTIC_SLICE_COUNT,
    bandSliceBreakpoints(bands, 'y'),
  )
  const v = plasticModulusBySlices(
    bandWidthAt(bands, 'x'),
    bandSliceRange(bands, 'x'),
    PLASTIC_SLICE_COUNT,
    bandSliceBreakpoints(bands, 'x'),
  )
  return { WplW: w.plasticModulus, WplV: v.plasticModulus }
}

/** 多边形顶点在切片方向上的坐标（宽度函数的折点/跳点）。 */
function polygonSliceBreakpoints(
  outline: readonly (readonly [number, number])[],
  axis: PlasticSliceAxis,
): readonly number[] {
  return outline.map((point) => (axis === 'y' ? point[1] : point[0]))
}

/**
 * 多边形在切片坐标 `t` 处的总宽度（扫描线 + 奇偶规则）。
 *
 * 与矩形并集不同，多边形可以**非凸**：一条扫描线可能与轮廓相交多次。
 * 把所有交点排序后按 (0,1)、(2,3)… 配对，长度和就是该处的总宽度——
 * 这同时支持凹口与"多个分离块"（配对本身就把它们分开又相加了）。
 */
function polygonWidthAt(
  outline: readonly (readonly [number, number])[],
  axis: PlasticSliceAxis,
): (slice: number) => number {
  return (slice) => {
    const crossings: number[] = []
    for (let index = 0; index < outline.length; index++) {
      const start = outline[index]!
      const end = outline[(index + 1) % outline.length]!
      const startSlice = axis === 'y' ? start[1] : start[0]
      const endSlice = axis === 'y' ? end[1] : end[0]
      // 半开区间判据：顶点恰好落在扫描线上时只算一次，避免重复计数。
      if ((startSlice <= slice && endSlice > slice) || (endSlice <= slice && startSlice > slice)) {
        const startOffset = axis === 'y' ? start[0] : start[1]
        const endOffset = axis === 'y' ? end[0] : end[1]
        crossings.push(
          startOffset + ((slice - startSlice) / (endSlice - startSlice)) * (endOffset - startOffset),
        )
      }
    }
    crossings.sort((left, right) => left - right)
    let total = 0
    for (let index = 0; index + 1 < crossings.length; index += 2) {
      total += crossings[index + 1]! - crossings[index]!
    }
    return total
  }
}

/** 任意多边形的 `WplW/WplV`（4000 条切片；斜边被积函数是二次的，误差 O(h²)）。 */
function plasticModulusForPolygon(
  outline: readonly (readonly [number, number])[],
  bounds: readonly [number, number, number, number],
): { readonly WplW: number; readonly WplV: number } {
  const [minX, maxX, minY, maxY] = bounds
  const w = plasticModulusBySlices(
    polygonWidthAt(outline, 'y'),
    [minY, maxY],
    POLYGON_PLASTIC_SLICE_COUNT,
    polygonSliceBreakpoints(outline, 'y'),
  )
  const v = plasticModulusBySlices(
    polygonWidthAt(outline, 'x'),
    [minX, maxX],
    POLYGON_PLASTIC_SLICE_COUNT,
    polygonSliceBreakpoints(outline, 'x'),
  )
  return { WplW: w.plasticModulus, WplV: v.plasticModulus }
}

/* ─────────────────────────── 内置形状 ─────────────────────────── */

const RECT_PARAMS = {
  b: {
    label: '宽',
    unit: 'm',
    required: true,
    description: '截面宽（b 方向，即局部第 3 轴 w）',
    defaultValue: 0.3,
  },
  h: {
    label: '高',
    unit: 'm',
    required: true,
    description: '截面高（h 方向，即局部第 2 轴 v）',
    defaultValue: 0.6,
  },
} as const satisfies Record<string, SectionParamSpec>

/** 矩形截面：双轴对称，形心 = 轮廓中心。 */
const RECT_SHAPE: SectionShapeSpec = {
  kind: 'rect',
  label: '矩形',
  params: RECT_PARAMS,
  compute(params) {
    const b = requireParam('rect（矩形）', params, RECT_PARAMS, 'b')
    const h = requireParam('rect（矩形）', params, RECT_PARAMS, 'h')
    const A = b * h
    const Iw = rectMomentOfInertia(b, h)
    const Iv = rectMomentOfInertia(h, b)
    return {
      A,
      Iv,
      Iw,
      J: rectTorsionConstant(b, h),
      Wv: Iv / (b / 2),
      Ww: Iw / (h / 2),
      // 矩形塑性模量闭式：W_pl,w = b·h²/4（PNA 在 h/2），W_pl,v = h·b²/4。
      // 形状系数恒为 1.5——这是最好用的自检基准。
      WplV: (h * b ** 2) / 4,
      WplW: (b * h ** 2) / 4,
      // 矩形截面的 Timoshenko 剪切修正系数 5/6（与 femrs/常见梁理论口径一致）。
      Asv: (5 / 6) * A,
      Asw: (5 / 6) * A,
    }
  },
}

const CIRCLE_PARAMS = {
  d: {
    label: '直径',
    unit: 'm',
    required: true,
    description: '圆直径 d',
    defaultValue: 0.3,
  },
} as const satisfies Record<string, SectionParamSpec>

/** 实心圆：双轴对称，`J = 2·I`（极惯性矩）。 */
const CIRCLE_SHAPE: SectionShapeSpec = {
  kind: 'circle',
  label: '实心圆',
  params: CIRCLE_PARAMS,
  compute(params) {
    const d = requireParam('circle（实心圆）', params, CIRCLE_PARAMS, 'd')
    const A = (Math.PI * d ** 2) / 4
    const I = (Math.PI * d ** 4) / 64
    return {
      A,
      Iv: I,
      Iw: I,
      J: (Math.PI * d ** 4) / 32,
      Wv: (Math.PI * d ** 3) / 32,
      Ww: (Math.PI * d ** 3) / 32,
      // 实心圆塑性模量：W_pl = d³/6；形状系数 = (d³/6)/(πd³/32) = 16/(3π) ≈ 1.6977。
      WplV: d ** 3 / 6,
      WplW: d ** 3 / 6,
      // 实心圆 Timoshenko 剪切系数约 0.9（教材常用值）；薄壁圆管另算。
      Asv: 0.9 * A,
      Asw: 0.9 * A,
    }
  },
}

const RING_PARAMS = {
  d: {
    label: '外径',
    unit: 'm',
    required: true,
    description: '圆管外径 d',
    defaultValue: 0.3,
  },
  t: {
    label: '壁厚',
    unit: 'm',
    required: true,
    description: '圆管壁厚 t（内径 = d − 2t）',
    defaultValue: 0.01,
  },
} as const satisfies Record<string, SectionParamSpec>

/** 圆管（环形）：双轴对称，闭口截面 `J = 2·Iu`（圆管扭转是精确的极惯性矩）。 */
const RING_SHAPE: SectionShapeSpec = {
  kind: 'ring',
  label: '圆管（环形）',
  params: RING_PARAMS,
  compute(params) {
    const d = requireParam('ring（圆管）', params, RING_PARAMS, 'd')
    const t = requireParam('ring（圆管）', params, RING_PARAMS, 't')
    const di = d - 2 * t
    if (di < 0) {
      throw invalidGeometry('ring（圆管）', `内径 d − 2t = ${di.toFixed(6)} m < 0，壁厚超过半径`)
    }
    const A = (Math.PI * (d ** 2 - di ** 2)) / 4
    const I = (Math.PI * (d ** 4 - di ** 4)) / 64
    return {
      A,
      Iv: I,
      Iw: I,
      // 圆管的极惯性矩 Ip = 2I，闭口圆管 J = Ip（不受翘曲影响）。
      J: (Math.PI * (d ** 4 - di ** 4)) / 32,
      Wv: I / (d / 2),
      Ww: I / (d / 2),
      // 圆环塑性模量：W_pl = 2·(4/3)·[(d/2)³ − (di/2)³] = (d³ − di³)/6。
      // di = 0 时退化为实心圆的 d³/6，口径与 circle 一致。
      // 薄壁圆管形状系数趋近 4/π ≈ 1.273（远小于实心圆的 1.70，符合"薄壁省材料"）。
      WplV: (d ** 3 - di ** 3) / 6,
      WplW: (d ** 3 - di ** 3) / 6,
      // 薄壁闭口截面的 Timoshenko 剪切面积 ≈ A/2（剪切沿壁厚方向近似均匀）。
      Asv: 0.5 * A,
      Asw: 0.5 * A,
    }
  },
}

const H_PARAMS = {
  h: {
    label: '截面高',
    unit: 'm',
    required: true,
    description: 'H 型钢总高 h（含上下翼缘）',
    defaultValue: 0.3,
  },
  b: {
    label: '上翼缘宽',
    unit: 'm',
    required: true,
    description: '上翼缘宽 b；下翼缘宽默认相同（不等翼缘见 bb）',
    defaultValue: 0.3,
  },
  tw: {
    label: '腹板厚',
    unit: 'm',
    required: true,
    description: '腹板厚 tw',
    defaultValue: 0.01,
  },
  tf: {
    label: '上翼缘厚',
    unit: 'm',
    required: true,
    description: '上翼缘厚 tf；下翼缘厚默认相同（不等翼缘见 tb）',
    defaultValue: 0.015,
  },
  bb: {
    label: '下翼缘宽',
    unit: 'm',
    required: false,
    description: '下翼缘宽 bb（可选，缺省 = b）；用于不等翼缘 H 型钢',
    // 预填值 = 上翼缘宽：既让界面一打开就是可算的等翼缘 H，
    // 也与 compute() 的缺省语义（bb 缺省 = b）一致，清空后结果不变。
    defaultValue: 0.3,
  },
  tb: {
    label: '下翼缘厚',
    unit: 'm',
    required: false,
    description: '下翼缘厚 tb（可选，缺省 = tf）；用于不等翼缘 H 型钢',
    // 预填值 = 上翼缘厚（理由同 bb）。
    defaultValue: 0.015,
  },
} as const satisfies Record<string, SectionParamSpec>

/**
 * H 型钢（可不等翼缘）。
 *
 * 轴约定沿用库文件 `hSectionProperties`：`u` 沿翼缘宽 `b`（强轴）、`v` 沿高 `h`。
 *
 * 推导（名义尺寸、**忽略圆角**，与规格表的差异见 `sections.ts` 文件头）：
 *
 * - 腹板净高 `hw = h − tf − tb`
 * - `A = b·tf + bb·tb + hw·tw`
 * - 形心（自底边）`yc = [b·tf·(h − tf/2) + bb·tb·(tb/2) + hw·tw·(tb + hw/2)] / A`
 * - `Iu = Σ[自惯性矩 + 面积·(形心距)²]`（平行轴定理）
 * - `Iv = [tf·b³ + tb·bb³ + hw·tw³]/12`（两翼缘与腹板都关于竖向中心线对称）
 * - `J ≈ [b·tf³ + bb·tb³ + hw·tw³]/3`（开口薄壁自由扭转）
 * - `Asu ≈ b·tf + bb·tb`（翼缘受 u 向剪）、`Asv ≈ hw·tw`（腹板受 v 向剪）
 * - `WplU/WplV`：把三块矩形按名义尺寸做 2000 条切片数值积分；PNA 由**面积二分**
 *   求（不等翼缘时不在 `h/2`，这里是相对形心的独立量）。线段对齐宽度跳变点后，
 *   对分段常宽截面该积分是精确的；**不含圆角**。圆角紧贴塑性中性轴，对 `W_pl`
 *   的影响 <0.5%（对 `A/Iu` 才是 2%–3%，见 `sections.ts` 的对拍说明）。
 *
 * 翼缘宽度不同时形心沿 v 偏移，但截面仍关于竖向轴对称（翼缘居中），
 * 所以 `Iuv = 0`、主轴不斜；偏移只影响 `centroidOffset`。
 */
const H_SHAPE: SectionShapeSpec = {
  kind: 'h',
  label: 'H 型钢',
  params: H_PARAMS,
  compute(params) {
    const shape = 'h（H 型钢）'
    const h = requireParam(shape, params, H_PARAMS, 'h')
    const b = requireParam(shape, params, H_PARAMS, 'b')
    const tw = requireParam(shape, params, H_PARAMS, 'tw')
    const tf = requireParam(shape, params, H_PARAMS, 'tf')
    const bb = optionalParam(shape, params, H_PARAMS, 'bb') ?? b
    const tb = optionalParam(shape, params, H_PARAMS, 'tb') ?? tf
    const hw = h - tf - tb
    if (hw <= 0) {
      throw invalidGeometry(shape, `腹板净高 h − tf − tb = ${hw.toFixed(6)} m ≤ 0，翼缘厚超过截面高`)
    }
    if (b < tw) {
      throw invalidGeometry(shape, `上翼缘宽 b = ${b.toFixed(6)} m < 腹板厚 tw = ${tw.toFixed(6)} m`)
    }
    if (bb < tw) {
      throw invalidGeometry(shape, `下翼缘宽 bb = ${bb.toFixed(6)} m < 腹板厚 tw = ${tw.toFixed(6)} m`)
    }

    const topFlange = b * tf
    const bottomFlange = bb * tb
    const web = hw * tw
    const A = topFlange + bottomFlange + web

    const yTop = h - tf / 2
    const yBottom = tb / 2
    const yWeb = tb + hw / 2
    const yc = (topFlange * yTop + bottomFlange * yBottom + web * yWeb) / A

    const Iw =
      rectMomentOfInertia(b, tf) +
      topFlange * (yTop - yc) ** 2 +
      rectMomentOfInertia(bb, tb) +
      bottomFlange * (yBottom - yc) ** 2 +
      rectMomentOfInertia(tw, hw) +
      web * (yWeb - yc) ** 2
    const Iv = (tf * b ** 3 + tb * bb ** 3 + hw * tw ** 3) / 12
    const J = openSectionTorsionConstant([
      [b, tf],
      [bb, tb],
      [hw, tw],
    ])

    const maxY = Math.max(yc, h - yc)
    const maxX = Math.max(b, bb) / 2
    const centroidOffset = offsetOrUndefined(0, yc - h / 2, Math.max(h, b, bb))
    // 塑性模量的矩形分解（与上面的名义尺寸同一几何，忽略圆角）：
    // 上翼缘 y∈[h−tf, h]、下翼缘 y∈[0, tb]、腹板 y∈[tb, h−tf]。
    const plastic = plasticModulusForBands([
      { x0: -b / 2, x1: b / 2, y0: h - tf, y1: h },
      { x0: -bb / 2, x1: bb / 2, y0: 0, y1: tb },
      { x0: -tw / 2, x1: tw / 2, y0: tb, y1: h - tf },
    ])
    return {
      A,
      Iv,
      Iw,
      J,
      Wv: Iv / maxX,
      Ww: Iw / maxY,
      WplV: plastic.WplV,
      WplW: plastic.WplW,
      Asv: web,
      Asw: topFlange + bottomFlange,
      ...(centroidOffset === undefined ? {} : { centroidOffset }),
    }
  },
}

const BOX_PARAMS = {
  b: {
    label: '外廓宽',
    unit: 'm',
    required: true,
    description: '箱形外廓宽 b（b 方向）',
    defaultValue: 0.3,
  },
  h: {
    label: '外廓高',
    unit: 'm',
    required: true,
    description: '箱形外廓高 h（h 方向）',
    defaultValue: 0.3,
  },
  t: {
    label: '壁厚',
    unit: 'm',
    required: true,
    description: '四周壁厚 t（内外轮廓同心）',
    defaultValue: 0.01,
  },
} as const satisfies Record<string, SectionParamSpec>

/**
 * 箱形（闭口空心矩形）。
 *
 * - 内净 `bi = b − 2t`、`hi = h − 2t`；
 * - `A = b·h − bi·hi`，`Iu = [b·h³ − bi·hi³]/12`，`Iv = [h·b³ − hi·bi³]/12`；
 * - 闭口薄壁扭转 `J = 4·Am²·t/s_m`，`Am = (b−t)(h−t)`（中线围成面积）、
 *   `s_m = 2[(b−t) + (h−t)]`（中线周长）；
 * - 塑性模量（双轴对称，PNA 即中线）：
 *   `WplU = [b·h² − bi·hi²]/4`、`WplV = [h·b² − hi·bi²]/4`；
 * - `Asu ≈ 2·b·t`（上下翼缘受 u 向剪）、`Asv ≈ 2·h·t`（两侧腹板受 v 向剪）。
 */
const BOX_SHAPE: SectionShapeSpec = {
  kind: 'box',
  label: '箱形（空心矩形）',
  params: BOX_PARAMS,
  compute(params) {
    const shape = 'box（箱形）'
    const b = requireParam(shape, params, BOX_PARAMS, 'b')
    const h = requireParam(shape, params, BOX_PARAMS, 'h')
    const t = requireParam(shape, params, BOX_PARAMS, 't')
    const innerB = b - 2 * t
    const innerH = h - 2 * t
    if (innerB <= 0 || innerH <= 0) {
      throw invalidGeometry(
        shape,
        `内净尺寸 b−2t = ${innerB.toFixed(6)}、h−2t = ${innerH.toFixed(6)} m 必须 > 0`,
      )
    }
    const meanB = b - t
    const meanH = h - t
    const meanArea = meanB * meanH
    const meanPerimeter = 2 * (meanB + meanH)
    return {
      A: b * h - innerB * innerH,
      Iv: (h * b ** 3 - innerH * innerB ** 3) / 12,
      Iw: (b * h ** 3 - innerB * innerH ** 3) / 12,
      J: (4 * meanArea ** 2 * t) / meanPerimeter,
      Wv: ((h * b ** 3 - innerH * innerB ** 3) / 12) / (b / 2),
      Ww: ((b * h ** 3 - innerB * innerH ** 3) / 12) / (h / 2),
      // 双轴对称：两个方向的 PNA 都在中线。
      WplV: (h * b ** 2 - innerH * innerB ** 2) / 4,
      WplW: (b * h ** 2 - innerB * innerH ** 2) / 4,
      Asv: 2 * h * t,
      Asw: 2 * b * t,
    }
  },
}

const TEE_PARAMS = {
  bf: {
    label: '翼缘宽',
    unit: 'm',
    required: true,
    description: '上翼缘宽 bf（沿 b 方向）',
    defaultValue: 0.2,
  },
  tf: {
    label: '翼缘厚',
    unit: 'm',
    required: true,
    description: '上翼缘厚 tf',
    defaultValue: 0.015,
  },
  h: {
    label: '截面总高',
    unit: 'm',
    required: true,
    description: 'T 形总高 h（含翼缘）',
    defaultValue: 0.3,
  },
  tw: {
    label: '腹板厚',
    unit: 'm',
    required: true,
    description: '腹板厚 tw',
    defaultValue: 0.01,
  },
} as const satisfies Record<string, SectionParamSpec>

/**
 * T 形（单轴对称，翼缘在上）。
 *
 * 形心不在轮廓中心：自底边 `yc = [bf·tf·(h − tf/2) + hw·tw·(hw/2)] / A`，
 * `hw = h − tf`。`Iu`/`Iv` 用平行轴定理；`Iuv = 0`（关于竖向轴对称），
 * 所以主轴不斜、`principalAngle = 0`，但 `centroidOffset` 沿 v 非零。
 *
 * - `Iu = bf·tf³/12 + bf·tf·(h − tf/2 − yc)² + tw·hw³/12 + hw·tw·(hw/2 − yc)²`
 * - `Iv = [tf·bf³ + hw·tw³]/12`
 * - `J ≈ [bf·tf³ + hw·tw³]/3`
 * - `WplU`：**PNA 不在形心**（翼缘重的一侧更近），必须按面积二分求；用 2000 条
 *   切片对"翼缘 + 腹板"两块矩形做数值积分。`WplV` 关于竖向轴对称，PNA 就是
 *   竖轴，但同样走切片积分（同一套代码，不另写闭式）。
 */
const TEE_SHAPE: SectionShapeSpec = {
  kind: 'tee',
  label: 'T 形',
  params: TEE_PARAMS,
  compute(params) {
    const shape = 'tee（T 形）'
    const bf = requireParam(shape, params, TEE_PARAMS, 'bf')
    const tf = requireParam(shape, params, TEE_PARAMS, 'tf')
    const h = requireParam(shape, params, TEE_PARAMS, 'h')
    const tw = requireParam(shape, params, TEE_PARAMS, 'tw')
    const hw = h - tf
    if (hw <= 0) {
      throw invalidGeometry(shape, `腹板净高 h − tf = ${hw.toFixed(6)} m ≤ 0，翼缘厚超过截面高`)
    }
    const flange = bf * tf
    const web = hw * tw
    const A = flange + web
    const yFlange = h - tf / 2
    const yWeb = hw / 2
    const yc = (flange * yFlange + web * yWeb) / A

    const Iw =
      rectMomentOfInertia(bf, tf) +
      flange * (yFlange - yc) ** 2 +
      rectMomentOfInertia(tw, hw) +
      web * (yWeb - yc) ** 2
    const Iv = (tf * bf ** 3 + hw * tw ** 3) / 12
    const J = openSectionTorsionConstant([
      [bf, tf],
      [hw, tw],
    ])
    const plastic = plasticModulusForBands([
      { x0: -bf / 2, x1: bf / 2, y0: hw, y1: h },
      { x0: -tw / 2, x1: tw / 2, y0: 0, y1: hw },
    ])
    return {
      A,
      Iv,
      Iw,
      J,
      Wv: Iv / (bf / 2),
      Ww: Iw / Math.max(yc, h - yc),
      WplV: plastic.WplV,
      WplW: plastic.WplW,
      Asv: web,
      Asw: flange,
      centroidOffset: [0, yc - h / 2],
    }
  },
}

const CHANNEL_PARAMS = {
  h: {
    label: '截面高',
    unit: 'm',
    required: true,
    description: '槽钢总高 h',
    defaultValue: 0.3,
  },
  b: {
    label: '翼缘宽',
    unit: 'm',
    required: true,
    description: '翼缘宽 b（自腹板外表面量起）',
    defaultValue: 0.1,
  },
  tw: {
    label: '腹板厚',
    unit: 'm',
    required: true,
    description: '腹板厚 tw',
    defaultValue: 0.01,
  },
  tf: {
    label: '翼缘厚',
    unit: 'm',
    required: true,
    description: '上下翼缘厚 tf',
    defaultValue: 0.015,
  },
} as const satisfies Record<string, SectionParamSpec>

/**
 * 槽钢（C 形，单轴对称：关于水平轴）。
 *
 * 取腹板在左、翼缘向 +x 伸出：腹板 `x ∈ [0, tw]`、翼缘 `x ∈ [0, b]`。
 * 形心 `xc = [tw·hw·(tw/2) + 2·b·tf·(b/2)] / A`，`hw = h − 2tf`；
 * 偏移方向沿 u（指向腹板），`Iuv = 0`（关于水平轴对称）→ 主轴不斜。
 *
 * - `Iu = tw·hw³/12 + 2·[b·tf³/12 + b·tf·(h/2 − tf/2)²]`
 * - `Iv = hw·tw³/12 + hw·tw·(tw/2 − xc)² + 2·[tf·b³/12 + b·tf·(b/2 − xc)²]`
 * - `J ≈ [2·b·tf³ + hw·tw³]/3`
 * - `WplU`：关于水平轴对称，PNA 在中线、可用闭式 `b·tf(h−tf) + tw·hw²/4`；
 *   `WplV`：**PNA 不在形心竖轴上**（翼缘偏向 +x），必须面积二分。
 *   两者都走 2000 条切片数值积分（与 h/tee/zed 同一套代码）。
 */
const CHANNEL_SHAPE: SectionShapeSpec = {
  kind: 'channel',
  label: '槽钢（C 形）',
  params: CHANNEL_PARAMS,
  compute(params) {
    const shape = 'channel（槽钢）'
    const h = requireParam(shape, params, CHANNEL_PARAMS, 'h')
    const b = requireParam(shape, params, CHANNEL_PARAMS, 'b')
    const tw = requireParam(shape, params, CHANNEL_PARAMS, 'tw')
    const tf = requireParam(shape, params, CHANNEL_PARAMS, 'tf')
    const hw = h - 2 * tf
    if (hw <= 0) {
      throw invalidGeometry(shape, `腹板净高 h − 2tf = ${hw.toFixed(6)} m ≤ 0，翼缘厚过大`)
    }
    const web = hw * tw
    const flanges = b * tf
    const A = web + 2 * flanges
    const xc = (web * (tw / 2) + 2 * flanges * (b / 2)) / A

    const flangeArm = h / 2 - tf / 2
    const Iw = rectMomentOfInertia(tw, hw) + 2 * (rectMomentOfInertia(b, tf) + flanges * flangeArm ** 2)
    const Iv =
      rectMomentOfInertia(hw, tw) +
      web * (tw / 2 - xc) ** 2 +
      2 * (rectMomentOfInertia(tf, b) + flanges * (b / 2 - xc) ** 2)
    const J = openSectionTorsionConstant([
      [b, tf],
      [b, tf],
      [hw, tw],
    ])
    const plastic = plasticModulusForBands([
      { x0: 0, x1: b, y0: 0, y1: tf },
      { x0: 0, x1: b, y0: h - tf, y1: h },
      { x0: 0, x1: tw, y0: tf, y1: h - tf },
    ])
    return {
      A,
      Iv,
      Iw,
      J,
      Wv: Iv / Math.max(xc, b - xc),
      Ww: Iw / (h / 2),
      WplV: plastic.WplV,
      WplW: plastic.WplW,
      Asv: web,
      Asw: 2 * flanges,
      centroidOffset: [xc - b / 2, 0],
    }
  },
}

const ANGLE_PARAMS = {
  a: {
    label: '竖肢长',
    unit: 'm',
    required: true,
    description: '竖肢（沿 h 方向）的外伸长度 a',
    defaultValue: 0.1,
  },
  b: {
    label: '水平肢长',
    unit: 'm',
    required: true,
    description: '水平肢（沿 b 方向）的外伸长度 b；等边角钢取 a = b',
    defaultValue: 0.1,
  },
  t: {
    label: '肢厚',
    unit: 'm',
    required: true,
    description: '两肢的共同厚度 t',
    defaultValue: 0.01,
  },
} as const satisfies Record<string, SectionParamSpec>

/**
 * 角钢（L 形，**无对称轴**，主轴斜）。
 *
 * 轮廓：`(0,0) → (b,0) → (b,t) → (t,t) → (t,a) → (0,a)`，原点在两肢外角。
 * 关于**外角轴**（x=0、y=0）的积分：
 *
 * - `A = t·(a + b − t)`
 * - `∫y² = t·a³/3 + (b−t)·t³/3`、`∫x² = t·b³/3 + (a−t)·t³/3`
 * - `∫xy = t²·(a² + b² − t²)/4`
 *
 * 再用平行轴定理移到形心：`Iu = ∫y² − A·yc²`、`Iv = ∫x² − A·xc²`、
 * `Iuv = ∫xy − A·xc·yc`。`principalAngle` 由 `Iuv` 按文件头公式求；
 * 等边角钢恒为 −45°（`Iu = Iv`，数值边界在 {@link principalAngleFrom} 里处理）。
 *
 * `WplU/WplV`：角钢**两条轴都不对称**，PNA 既不是形心轴也不是角平分线；
 * 用 2000 条切片对"水平肢 + 竖肢"两块矩形做数值积分（面积二分求 PNA）。
 * 等边角钢的 `WplU = WplV`（关于 45° 线对称）可作为自检。
 */
const ANGLE_SHAPE: SectionShapeSpec = {
  kind: 'angle',
  label: '角钢（L 形）',
  params: ANGLE_PARAMS,
  compute(params) {
    const shape = 'angle（角钢）'
    const a = requireParam(shape, params, ANGLE_PARAMS, 'a')
    const b = requireParam(shape, params, ANGLE_PARAMS, 'b')
    const t = requireParam(shape, params, ANGLE_PARAMS, 't')
    if (a < t || b < t) {
      throw invalidGeometry(shape, `肢长 a=${a}、b=${b} 必须不小于肢厚 t=${t}`)
    }
    const A = t * (a + b - t)
    const xc = (a * t * (t / 2) + (b - t) * t * ((b + t) / 2)) / A
    const yc = (a * t * (a / 2) + (b - t) * t * (t / 2)) / A

    const IwAboutCorner = (t * a ** 3) / 3 + ((b - t) * t ** 3) / 3
    const IvAboutCorner = (t * b ** 3) / 3 + ((a - t) * t ** 3) / 3
    const IvwAboutCorner = (t ** 2 * (a ** 2 + b ** 2 - t ** 2)) / 4

    const Iw = IwAboutCorner - A * yc ** 2
    const Iv = IvAboutCorner - A * xc ** 2
    const Ivw = IvwAboutCorner - A * xc * yc
    // 两肢的矩形分解（**互不重叠**）：水平肢 y∈[0,t]、竖肢 y∈[t,a]。
    // 外角重叠区 [0,t]×[0,t] 归水平肢，避免重复计面积。
    const plastic = plasticModulusForBands([
      { x0: 0, x1: b, y0: 0, y1: t },
      { x0: 0, x1: t, y0: t, y1: a },
    ])
    return {
      A,
      Iv,
      Iw,
      // 开口薄壁：两肢各 b_i·t³/3，外角重叠部分忽略（薄壁近似本就这样用）。
      J: openSectionTorsionConstant([
        [a, t],
        [b, t],
      ]),
      Wv: Iv / Math.max(xc, b - xc),
      Ww: Iw / Math.max(yc, a - yc),
      WplV: plastic.WplV,
      WplW: plastic.WplW,
      // v 向（高度）剪力由竖肢承担；w 向（宽度）剪力由水平肢承担。
      Asv: a * t,
      Asw: b * t,
      principalAngle: principalAngleFrom(Iw, Iv, Ivw),
      centroidOffset: [xc - b / 2, yc - a / 2],
    }
  },
}

const ZED_PARAMS = {
  h: {
    label: '截面高',
    unit: 'm',
    required: true,
    description: 'Z 形总高 h',
    defaultValue: 0.3,
  },
  b: {
    label: '翼缘宽',
    unit: 'm',
    required: true,
    description: '翼缘宽 b（自腹板外表面量起）',
    defaultValue: 0.1,
  },
  tw: {
    label: '腹板厚',
    unit: 'm',
    required: true,
    description: '腹板厚 tw',
    defaultValue: 0.008,
  },
  tf: {
    label: '翼缘厚',
    unit: 'm',
    required: true,
    description: '上下翼缘厚 tf',
    defaultValue: 0.012,
  },
} as const satisfies Record<string, SectionParamSpec>

/**
 * Z 形（冷弯檩条常用，**点对称**，形心在中心但主轴斜）。
 *
 * 几何：腹板居中（`x ∈ [−tw/2, tw/2]`、高 `hw = h − 2tf`），
 * 上翼缘向 +x（`x ∈ [−tw/2, b − tw/2]`），下翼缘向 −x（点对称）。
 * 形心与轮廓中心重合（180° 旋转对称），所以**没有** `centroidOffset`；但
 * 上下翼缘对惯性积的贡献同号叠加，`Iuv ≠ 0` → 主轴斜。
 *
 * - `Iu = tw·hw³/12 + 2·[b·tf³/12 + b·tf·(h/2 − tf/2)²]`
 * - 翼缘形心距腹板中心 `(b − tw)/2`：
 *   `Iv = hw·tw³/12 + 2·[tf·b³/12 + b·tf·((b − tw)/2)²]`
 * - 腹板关于两轴对称，`∫xy = 0`；上翼缘 `∫x` 为 `(b² − b·tw)/2`、
 *   `∫y` 为 `tf·(h − tf)/2`，下翼缘两者同号，故
 *   `Iuv = b·tf·(h − tf)·(b − tw)/2`
 *
 * `WplU/WplV`：点对称 ⇒ 形心即两个方向的面积平分点（PNA 过中心），
 * 但 `WplU` 仍用 2000 条切片对三块矩形数值积分（与 h/tee/channel 同一套代码）。
 * 注意 `WplV/Wv > 1` 但明显小于 1.5：弱轴最远纤维只在翼缘尖端，
 * 弹性模量被 `1/x_max` 压得较小，形状系数不能拿强轴的经验值套。
 *
 * 本库的 `zed` **不含卷边（lip）**：带卷边的冷弯 Z 型钢截面特性会略高，
 * 需要精确值请直接给 `properties`。
 */
const ZED_SHAPE: SectionShapeSpec = {
  kind: 'zed',
  label: 'Z 形（冷弯）',
  params: ZED_PARAMS,
  compute(params) {
    const shape = 'zed（Z 形）'
    const h = requireParam(shape, params, ZED_PARAMS, 'h')
    const b = requireParam(shape, params, ZED_PARAMS, 'b')
    const tw = requireParam(shape, params, ZED_PARAMS, 'tw')
    const tf = requireParam(shape, params, ZED_PARAMS, 'tf')
    const hw = h - 2 * tf
    if (hw <= 0) {
      throw invalidGeometry(shape, `腹板净高 h − 2tf = ${hw.toFixed(6)} m ≤ 0，翼缘厚过大`)
    }
    if (b < tw) {
      throw invalidGeometry(shape, `翼缘宽 b=${b} 小于腹板厚 tw=${tw}，翼缘伸不出腹板`)
    }
    const web = hw * tw
    const flanges = b * tf
    const A = 2 * flanges + web
    const flangeArm = h / 2 - tf / 2
    const Iw = rectMomentOfInertia(tw, hw) + 2 * (rectMomentOfInertia(b, tf) + flanges * flangeArm ** 2)
    const flangeCentroidX = (b - tw) / 2
    const Iv =
      rectMomentOfInertia(hw, tw) + 2 * (rectMomentOfInertia(tf, b) + flanges * flangeCentroidX ** 2)
    // 上下翼缘的 ∫vw 同号，直接相加。
    const Ivw = (b * tf * (h - tf) * (b - tw)) / 2
    // 三块矩形（互不重叠）：腹板居中、上翼缘向 +w、下翼缘向 −w。
    const plastic = plasticModulusForBands([
      { x0: -tw / 2, x1: tw / 2, y0: -hw / 2, y1: hw / 2 },
      { x0: -tw / 2, x1: b - tw / 2, y0: hw / 2, y1: h / 2 },
      { x0: tw / 2 - b, x1: tw / 2, y0: -h / 2, y1: -hw / 2 },
    ])
    return {
      A,
      Iv,
      Iw,
      J: openSectionTorsionConstant([
        [b, tf],
        [b, tf],
        [hw, tw],
      ]),
      Wv: Iv / Math.max(tw / 2, b - tw / 2),
      Ww: Iw / (h / 2),
      WplV: plastic.WplV,
      WplW: plastic.WplW,
      Asv: web,
      Asw: 2 * flanges,
      principalAngle: principalAngleFrom(Iw, Iv, Ivw),
    }
  },
}

const POLYGON_PARAMS = {
  t: {
    label: '壁厚',
    unit: 'm',
    required: false,
    description:
      '薄壁闭口截面的壁厚（可选）：给出时按闭口薄壁公式算 J；' +
      '缺省时按实心截面近似 J。任意多边形的 J 都是近似值，精确值请直接给 properties',
  },
} as const satisfies Record<string, SectionParamSpec>

/** 多边形轮廓的几何积分结果（形心轴）。 */
interface PolygonGeometry {
  readonly area: number
  readonly centroid: readonly [number, number]
  readonly Iv: number
  readonly Iw: number
  readonly Ivw: number
  readonly perimeter: number
  readonly bounds: readonly [number, number, number, number]
  /** 形心到轮廓最远点的 |x| / |y| 距离（截面模量用）。 */
  readonly maxDx: number
  readonly maxDy: number
  /** 统一成逆时针后的轮廓点列（塑性模量的扫描线积分复用，避免重复判断方向）。 */
  readonly points: readonly (readonly [number, number])[]
}

/**
 * 两条线段是否相交/接触（含端点落在另一条边上）。
 *
 * 用于多边形自交检查：轮廓一旦自交，格林公式会把重叠区域按代数重数
 * 计入（可能得到负惯性矩或看似正常的错误结果），必须显式失败而不是
 * 把一张"8 字形"当成截面。
 */
function segmentsTouch(
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
  d: readonly [number, number],
  distanceTolerance: number,
  crossTolerance: number,
): boolean {
  const cross = (
    p: readonly [number, number],
    q: readonly [number, number],
    r: readonly [number, number],
  ): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  const same = (
    p: readonly [number, number],
    q: readonly [number, number],
  ): boolean => Math.hypot(p[0] - q[0], p[1] - q[1]) <= distanceTolerance
  if (same(a, c) || same(a, d) || same(b, c) || same(b, d)) return true

  const o1 = cross(a, b, c)
  const o2 = cross(a, b, d)
  const o3 = cross(c, d, a)
  const o4 = cross(c, d, b)
  const opposite = (left: number, right: number): boolean =>
    (left > crossTolerance && right < -crossTolerance) ||
    (left < -crossTolerance && right > crossTolerance)
  if (opposite(o1, o2) && opposite(o3, o4)) return true

  const onSegment = (
    p: readonly [number, number],
    q: readonly [number, number],
    r: readonly [number, number],
    orientation: number,
  ): boolean =>
    Math.abs(orientation) <= crossTolerance &&
    r[0] >= Math.min(p[0], q[0]) - distanceTolerance &&
    r[0] <= Math.max(p[0], q[0]) + distanceTolerance &&
    r[1] >= Math.min(p[1], q[1]) - distanceTolerance &&
    r[1] <= Math.max(p[1], q[1]) + distanceTolerance
  return (
    onSegment(a, b, c, o1) ||
    onSegment(a, b, d, o2) ||
    onSegment(c, d, a, o3) ||
    onSegment(c, d, b, o4)
  )
}

/** 多边形轮廓必须是**简单多边形**：边不自交、非相邻顶点不重合。 */
function assertSimpleOutline(
  outline: readonly (readonly [number, number])[],
  shape: string,
): void {
  let scale = 0
  for (const point of outline) scale = Math.max(scale, Math.abs(point[0]), Math.abs(point[1]))
  const distanceTolerance = Math.max(1, scale) * 1e-12
  const crossTolerance = Math.max(1, scale) * distanceTolerance
  const edgeCount = outline.length
  for (let index = 0; index < edgeCount; index += 1) {
    const a = outline[index]!
    const b = outline[(index + 1) % edgeCount]!
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= distanceTolerance) {
      throw invalidGeometry(
        shape,
        `第 ${index + 1} 条边长度为 0（相邻轮廓点重复）；请去掉重复点`,
      )
    }
    for (let other = index + 1; other < edgeCount; other += 1) {
      // 相邻边共享一个端点，属于正常拓扑；首尾边同理。
      if (other === index + 1 || (index === 0 && other === edgeCount - 1)) continue
      const c = outline[other]!
      const d = outline[(other + 1) % edgeCount]!
      if (segmentsTouch(a, b, c, d, distanceTolerance, crossTolerance)) {
        throw invalidGeometry(
          shape,
          `轮廓自交：第 ${index + 1} 条边（点 ${index + 1}→${index + 2}）与第 ${other + 1} 条边（点 ${other + 1}→${other + 2}）相交/重合。` +
            '自交轮廓没有唯一的截面特性；请按顺时针或逆时针给出一圈不自交的边界',
        )
      }
    }
  }
}

/**
 * 用格林公式对多边形做精确的一次/二次矩积分。
 *
 * 公式（对逆时针轮廓；顺时针会先反向）：
 *
 * - `A = ½·Σ cross_i`，`cross_i = x_i·y_{i+1} − x_{i+1}·y_i`
 * - `Sx = ∫x dA = ⅙·Σ (x_i + x_{i+1})·cross_i`（`Sy` 同理）
 * - `∫y² dA = 1/12·Σ (y_i² + y_i·y_{i+1} + y_{i+1}²)·cross_i`
 * - `∫xy dA = 1/24·Σ (2x_i·y_i + x_i·y_{i+1} + x_{i+1}·y_i + 2x_{i+1}·y_{i+1})·cross_i`
 *
 * 方向无关：顺时针时所有 `cross_i` 反号，先反转点序即可复用同一组公式。
 * 退化（面积为 0、点少于 3 个、含非有限数、自交、非正惯性矩）显式失败——
 * 静默算出一组 0/负值会让刚度矩阵奇异或反号，而原因早已离开现场。
 */
function polygonGeometry(
  outline: readonly (readonly [number, number])[] | undefined,
): PolygonGeometry {
  const shape = 'polygon（多边形）'
  if (!Array.isArray(outline) || outline.length < 3) {
    throw new Error(
      `截面形状 ${shape} 需要至少 3 个轮廓点（FrameSectionDef.outline，单位米），` +
        `实际 ${describeValue(outline)}；` +
        '多边形放不进 params（参数表是"名字 → 数值"），轮廓点请写在 outline 上。',
    )
  }
  for (const [index, point] of outline.entries()) {
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      !point.every((value) => typeof value === 'number' && Number.isFinite(value))
    ) {
      throw new Error(
        `截面形状 ${shape} 的第 ${index + 1} 个轮廓点必须是 2 个有限数值（米），` +
          `实际 ${describeValue(point)}；NaN / Infinity 会污染整张刚度矩阵。`,
      )
    }
  }

  // 有些调用方会把首点再写一次作为闭合标记：这不是自交，先去重；
  // 其余相邻重复点仍然报错（零长度边没有几何意义）。
  let normalized: readonly (readonly [number, number])[] = outline
  const firstPoint = normalized[0]!
  const lastPoint = normalized[normalized.length - 1]!
  let scale = 0
  for (const point of normalized) scale = Math.max(scale, Math.abs(point[0]), Math.abs(point[1]))
  const closeTolerance = Math.max(1, scale) * 1e-12
  if (Math.hypot(firstPoint[0] - lastPoint[0], firstPoint[1] - lastPoint[1]) <= closeTolerance) {
    normalized = normalized.slice(0, -1)
  }
  if (normalized.length < 3) {
    throw invalidGeometry(shape, '去重闭合点后不足 3 个轮廓点，无法定义截面')
  }
  assertSimpleOutline(normalized, shape)

  let signedDoubleArea = 0
  for (const [index, point] of normalized.entries()) {
    const next = normalized[(index + 1) % normalized.length]!
    signedDoubleArea += point[0] * next[1] - next[0] * point[1]
  }
  if (signedDoubleArea === 0) {
    throw invalidGeometry(shape, '轮廓面积为 0（点共线或重复），无法定义截面')
  }
  // 顺时针时反转点序，使所有 cross_i 为正，公式只写一份。
  const points = signedDoubleArea > 0 ? normalized : [...normalized].reverse()

  let cxSum = 0
  let cySum = 0
  let ixSum = 0
  let iySum = 0
  let ixySum = 0
  let perimeter = 0
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const [index, point] of points.entries()) {
    const next = points[(index + 1) % points.length]!
    const cross = point[0] * next[1] - next[0] * point[1]
    cxSum += (point[0] + next[0]) * cross
    cySum += (point[1] + next[1]) * cross
    ixSum += (point[1] ** 2 + point[1] * next[1] + next[1] ** 2) * cross
    iySum += (point[0] ** 2 + point[0] * next[0] + next[0] ** 2) * cross
    ixySum +=
      (2 * point[0] * point[1] +
        point[0] * next[1] +
        next[0] * point[1] +
        2 * next[0] * next[1]) *
      cross
    perimeter += Math.hypot(next[0] - point[0], next[1] - point[1])
    minX = Math.min(minX, point[0])
    maxX = Math.max(maxX, point[0])
    minY = Math.min(minY, point[1])
    maxY = Math.max(maxY, point[1])
  }

  const area = Math.abs(signedDoubleArea) / 2
  const cx = cxSum / (6 * area)
  const cy = cySum / (6 * area)
  // 关于原点的二次矩，再用平行轴定理移到形心。
  const Iw = ixSum / 12 - area * cy ** 2
  const Iv = iySum / 12 - area * cx ** 2
  const Ivw = ixySum / 24 - area * cx * cy
  if (!Number.isFinite(area) || !(area > 0)) {
    throw invalidGeometry(shape, `轮廓面积 ${describeValue(area)} 不是正的有限数`)
  }
  if (!Number.isFinite(Iw) || !(Iw > 0) || !Number.isFinite(Iv) || !(Iv > 0)) {
    throw invalidGeometry(
      shape,
      `截面惯性矩 Iv=${describeValue(Iv)}、Iw=${describeValue(Iw)} 必须为正的有限数（非正截面）`,
    )
  }
  if (!Number.isFinite(Ivw)) {
    throw invalidGeometry(shape, `截面惯性积 Ivw=${describeValue(Ivw)} 不是有限数`)
  }
  if (!Number.isFinite(perimeter) || !(perimeter > 0)) {
    throw invalidGeometry(shape, `轮廓周长 ${describeValue(perimeter)} 必须为正的有限数`)
  }

  let maxDx = 0
  let maxDy = 0
  for (const point of points) {
    maxDx = Math.max(maxDx, Math.abs(point[0] - cx))
    maxDy = Math.max(maxDy, Math.abs(point[1] - cy))
  }
  if (!Number.isFinite(maxDx) || !(maxDx > 0) || !Number.isFinite(maxDy) || !(maxDy > 0)) {
    throw invalidGeometry(
      shape,
      `形心到轮廓的 maxDx=${describeValue(maxDx)}、maxDy=${describeValue(maxDy)} 必须为正的有限数`,
    )
  }
  return {
    area,
    centroid: [cx, cy],
    Iv,
    Iw,
    Ivw,
    perimeter,
    bounds: [minX, maxX, minY, maxY],
    maxDx,
    maxDy,
    points,
  }
}

/**
 * 任意多边形（轮廓点列在 `FrameSectionDef.outline`）。
 *
 * - `A/Iu/Iv/Iuv` 用格林公式**精确积分**（见 {@link polygonGeometry}）；
 * - `WplU/WplV`：**4000 条切片**的扫描线数值积分（非凸轮廓按奇偶规则求每层总宽度），
 *   面积二分求 PNA。斜边的被积函数是二次的，误差 O(h²)；对直线边轮廓 4000 条时
 *   相对误差 <1e-8。**不是**精确值，薄壁多边形请直接给 `properties` 做权威对照；
 * - `J`：给出壁厚 `t` 时按闭口薄壁 `4·Am²·t/s_m`（`Am` 取轮廓面积、`s_m` 取周长）；
 *   否则按实心截面近似 `A⁴/(40·(Iu+Iv))`（对紧凑截面约 2%–10% 误差：
 *   正方形约 7%、0.3×0.6 扁矩形约 5%，**对薄壁轮廓没有意义**——
 *   薄壁请给 `t` 或直接给 properties）。
 *   任意形状的扭转常数本来就没有闭式解，这是工程上常用的量级近似。
 * - `Asu/Asv` 省略：任意多边形的 Timoshenko 剪切面积没有可靠近似，
 *   填个"5/6A"只会让下游以为算过。
 */
const POLYGON_SHAPE: SectionShapeSpec = {
  kind: 'polygon',
  label: '任意多边形',
  params: POLYGON_PARAMS,
  compute(params, context) {
    const shape = 'polygon（多边形）'
    const geometry = polygonGeometry(context?.outline)
    const thickness = optionalParam(shape, params, POLYGON_PARAMS, 't')
    const [minX, maxX, minY, maxY] = geometry.bounds
    const polarMoment = geometry.Iw + geometry.Iv
    const J =
      thickness !== undefined
        ? (4 * geometry.area ** 2 * thickness) / geometry.perimeter
        : geometry.area ** 4 / (40 * polarMoment)
    const centroidOffset = offsetOrUndefined(
      geometry.centroid[0] - (minX + maxX) / 2,
      geometry.centroid[1] - (minY + maxY) / 2,
      Math.max(maxX - minX, maxY - minY, Number.MIN_VALUE),
    )
    const plastic = plasticModulusForPolygon(geometry.points, geometry.bounds)
    return {
      A: geometry.area,
      Iv: geometry.Iv,
      Iw: geometry.Iw,
      J,
      Wv: geometry.Iv / geometry.maxDx,
      Ww: geometry.Iw / geometry.maxDy,
      WplV: plastic.WplV,
      WplW: plastic.WplW,
      principalAngle: principalAngleFrom(geometry.Iw, geometry.Iv, geometry.Ivw),
      ...(centroidOffset === undefined ? {} : { centroidOffset }),
    }
  },
}

/**
 * 内置**单材料几何形状**清单（**顺序即库清单与界面展示顺序**）。
 *
 * 组合截面 `composite` 不在其中：库条目（`SectionLibraryEntry`）没有 `parts`
 * 字段，导入一条没有分区的组合截面等于一张空壳，只会让用户以为能算。
 * 复合截面走 `FrameSectionDef`（构造在文档里，不从库导入），见 {@link COMPOSITE_SHAPE}。
 */
export const SINGLE_MATERIAL_SECTION_SHAPES: readonly SectionShapeSpec[] = [
  RECT_SHAPE,
  CIRCLE_SHAPE,
  RING_SHAPE,
  H_SHAPE,
  BOX_SHAPE,
  TEE_SHAPE,
  CHANNEL_SHAPE,
  ANGLE_SHAPE,
  ZED_SHAPE,
  POLYGON_SHAPE,
]

/* ─────────────────────────── 复合（换算）截面 ─────────────────────────── */

/** 角色守卫：TS 类型在运行时不存在，文档又可能来自手改 JSON。 */
function isCompositePartRole(value: unknown): value is CompositePartRole {
  return (
    value === 'steel' || value === 'concrete' || value === 'liner' || value === 'other'
  )
}

/**
 * **开口**薄壁形状：它们的自由扭转常数按 `Σ(b·t³)/3` 算，折算到复合截面里
 * 没有可靠近似（见 {@link COMPOSITE_SHAPE} 的 J 口径）。
 */
const OPEN_SECTION_SHAPES: ReadonlySet<string> = new Set([
  'h',
  'channel',
  'tee',
  'angle',
  'zed',
])

/** 单个分区折算后的贡献量（内部结构，不导出）。 */
interface CompositePartContribution {
  readonly materialId: number
  readonly role: CompositePartRole
  /** 分区形状；用于开口分区的扭转口径判定。 */
  readonly shape: SectionShape
  /**
   * 该分区能否作为"由它承担扭转"的锚点（闭口/实心）。
   *
   * 判据是 `rect`/`circle`/`ring`/`box`/带壁厚 `t` 的 `polygon`；
   * `polygon` 没给 `t` 时虽然自身 J 也是实心近似，但**不算锚点**（保守）。
   */
  readonly isTorsionAnchor: boolean
  /** 模量比 `n = E_i / E_ref`。 */
  readonly n: number
  readonly A: number
  readonly Iv: number
  readonly Iw: number
  /** 分区形心相对参考点的坐标（米），`x` 沿 b（宽 w）、`y` 沿 h（高 v）。 */
  readonly x: number
  readonly y: number
  readonly J: number
  readonly Asv: number | undefined
  readonly Asw: number | undefined
}

/** 闭口/实心的单材料形状：它们是"承担扭转"的锚点（`polygon` 另看壁厚 `t`）。 */
const CLOSED_OR_SOLID_SHAPES: ReadonlySet<string> = new Set(['rect', 'circle', 'ring', 'box'])

/** 组合截面换算用的分区形状查找：只认单材料内置形状（拒绝嵌套复合）。 */
function singleMaterialShapeSpec(kind: string): SectionShapeSpec | undefined {
  return SINGLE_MATERIAL_SECTION_SHAPES.find((spec) => spec.kind === kind)
}

/**
 * 组合截面（**换算截面法**）—— `shape: 'composite'`。
 *
 * 这是 SAP2000 Section Designer / MIDAS 组合截面模板的同一套架构：
 * **几何构成（`parts`，每块带自己的材料）与力学折算（换算截面 → 单材料等效刚度）
 * 分开**。求解器内核每个单元只吃一个 `E`，所以这里把各分区折算成
 * **参考材料**（`FrameSectionDef` 所在构件的 `member.materialId`）的等效截面：
 *
 * ```
 * E_ref = 参考材料 E（context.referenceModulus）
 * n_i   = E_i / E_ref
 * A_eq  = Σ n_i·A_i
 * 组合形心：x̄ = Σ n_i·A_i·x_i / A_eq（面积矩加权；y 同理）
 * I_eq  = Σ n_i·(I_i + A_i·d_i²)      // d_i = 分区形心到组合形心距离（平行轴）
 * J_eq  = Σ n_i·J_i                   // 口径见下：纯开口才拒绝，混合截面标记为近似
 * As_eq = Σ n_i·As_i                  // 各分区自身的剪切面积按同一比例折算
 * ```
 *
 * 核心不变式：**`E_ref·A_eq` 与 `E_ref·I_eq` 与参考材料的选择无关**
 * （都等于 `Σ E_i·A_i`、`Σ E_i·(I_i + A_i·d_i²)`）。换参考材料只改变 `n` 与
 * 等效量的刻度，不改变结构响应——这是换算截面法成立的前提，测试里两个方向都锁定。
 *
 * ## 扭转 `J_eq` 的口径（**必须按这一节理解，不要当成精确解**）
 *
 * 判定表（"闭口/实心"指 `rect`/`circle`/`ring`/`box`/带壁厚 `t` 的 `polygon`）：
 *
 * | 分区构成 | `J_eq` 处理 | `composite.jApproximation` |
 * |---|---|---|
 * | 全部闭口/实心 | `Σ n_i·J_i` 换算近似 | `'transformed'` |
 * | 含开口 **且** 有闭口/实心 | `Σ n_i·J_i`（开口块的贡献是小量） | `'includes-open'` |
 * | 含开口 **且没有任何**闭口/实心（整体开口截面） | **显式失败** | — |
 *
 * 为什么混合截面放行：**"整体开口"才有量级错误**。空心 H 型钢受扭时 J 小、
 * 翘曲主导，薄壁近似会差一个数量级；但 SRC 里 H 型钢埋在混凝土里，扭转主要由
 * 闭合/实心的混凝土承担，`n_s·J_H` 只是 `Σ n_i·J_i` 里的小量（测试实测钢的贡献
 * 占比 < 0.1%）。此时把开口块的自由扭转刚度直接相加，误差可忽略；纯开口组合
 * （例如两块 H 拼成十字）则没有"承担扭转的闭合/实心块"，必须拒绝。
 *
 * 所有 `Σ n_i·J_i` 都是**近似**而不是精确解：CFST 的钢壳蒙皮扭转会被混凝土芯增强，
 * `Σ n_i·J_i` 相当于把各块各自自由扭转的刚度直接相加、忽略两者之间的约束，
 * 结果通常**偏刚**（J 偏大）。工程上可接受，但不要拿它做精确对照。
 * `polygon` **没给 `t`** 时，它自身的 J 本来就是实心近似（见 `POLYGON_SHAPE`），
 * 复合口径不额外降低精度要求；但它**不算**判定表里的"闭口/实心"锚点
 * （保守：宁可多拒绝，不给错数）。
 *
 * 纯开口组合被拒绝时，请在 `FrameSectionDef.properties` 里直接给出 `A/Iu/Iv/J`
 * （权威值），派生会走显式特性路径、不做换算。
 *
 * ## 主轴转角：本期假定**双轴对称**
 *
 * 组合截面本期要求主轴不斜（`principalAngle = 0`）：公式按"组合形心即参考点、
 * 弯扭解耦"推导，斜主轴需要同时给惯性积 `Iuv`，而本换算公式只产出形心量、
 * 没有 `Iuv` 的输出位置。限制在**换算公式本身**——适配层自 v15 起已能消费
 * 非零主轴（派生写 `Iy/Iz/Iyz`，见 `bio-struct-solver-femrs`）。
 *
 * **本期不检测**分区布局是否真的双轴对称（几何判定复杂，且典型 CFST/SRC 都是
 * 双轴对称）：**非对称组合请自行用 `properties` 给特性**，不要指望这里报错。
 *
 * ## 其它口径
 *
 * - `Wu/Wv` **不给**：组合截面的最远纤维距离取决于各分区的轮廓位置，而
 *   `ComputedSection` 只有形心量、没有轮廓包围盒；编一个数会让验算拿到假的截面模量。
 * - `WplU/WplV` **显式不给（返回 undefined）**：多材料截面的塑性中性轴取决于
 *   各材料的**强度比**（钢的 `f_y` 与混凝土的 `f_c` 不同，"全截面屈服"的假设本身
 *   就不成立），所以"换算截面的塑性模量"没有单一定义。硬算一个几何 `W_pl` 再乘
 *   某个 `f_y` 会得到一个**没有规范依据**的塑性弯矩。正确做法是由规范插件按材料
 *   （如钢骨、混凝土各自的中性轴与抗力）分别算，或直接给出权威 `properties`。
 * - `Asu/Asv`：只要有一个分区算不出剪切面积（`polygon` 就不给），**整项省略**，
 *   由派生层退回 `κ·A_eq` 近似——不把"部分分区的和"冒充成总剪切面积。
 * - `centroidOffset`：组合形心相对**截面参考点**的偏移（不是包围盒中心）；
 *   双轴对称时省略。本期不传给求解器，只进派生 `props` 供追溯。
 */
const COMPOSITE_SHAPE: SectionShapeSpec = {
  kind: 'composite',
  label: '组合截面（多材料分区）',
  // 组合截面的"尺寸"不在 params，而在 FrameSectionDef.parts：每块有各自的形状与参数。
  params: {},
  compute(_params, context) {
    const shape = 'composite（组合截面）'

    const parts = context?.parts
    if (!Array.isArray(parts) || parts.length < 2) {
      const actual = Array.isArray(parts) ? `${parts.length} 个` : describeValue(parts)
      throw new Error(
        `截面形状 ${shape} 至少需要 2 个分区（FrameSectionDef.parts），实际 ${actual}；` +
          '每个分区要给出 materialId / shape / params（米），几何与特性由分区自身的形状公式算。' +
          '组合截面的尺寸不放 params；单块截面请直接用对应形状（rect / ring / h …）。',
      )
    }

    const eRef = context?.referenceModulus
    if (typeof eRef !== 'number' || !Number.isFinite(eRef) || eRef <= 0) {
      throw new Error(
        `截面形状 ${shape} 需要参考材料 E（context.referenceModulus，Pa），实际 ${describeValue(eRef)}；` +
          '参考材料就是构件 materialId 指向的那个材料（CFST 通常是混凝土），' +
          '各分区按 n = E_i / E_ref 折算成它。没有基准就不知道该把钢折成几倍混凝土，派生不猜。',
      )
    }

    const materials = context?.materials
    const contributions: CompositePartContribution[] = []
    for (const [index, part] of parts.entries()) {
      const partLabel = `${shape} 的第 ${index + 1} 个分区`

      if (typeof part !== 'object' || part === null || Array.isArray(part)) {
        throw new Error(
          `${partLabel} 必须是对象（含 materialId / shape / params），实际 ${describeValue(part)}；` +
            '分区来自外部文档，不能假设它一定是 FrameSectionDef.parts 的类型。',
        )
      }
      if (part.shape === 'composite') {
        throw new Error(
          `${partLabel} 的形状不能是 composite：**不允许嵌套复合截面**。` +
            '嵌套会让"参考材料"的语义套娃（内层按哪个 E_ref 折算？），' +
            '换算截面的一次性折算不变式也不再成立。请把内层分区摊平到外层 parts 里。',
        )
      }
      const spec = singleMaterialShapeSpec(part.shape)
      if (spec === undefined) {
        throw new Error(
          `${partLabel} 的形状 ${describeValue(part.shape)} 没有内置计算公式；` +
            `分区只能使用单材料形状：${SINGLE_MATERIAL_SECTION_SHAPES.map((candidate) => candidate.kind).join(' / ')}。` +
            '组合截面不允许嵌套（不要再用 composite）。',
        )
      }

      const material = materials?.get(part.materialId)
      if (material === undefined) {
        throw new Error(
          `${partLabel} 的材料 ${describeValue(part.materialId)} 在材料表里不存在；` +
            '分区必须引用文档中的 MaterialDef（materialId），否则取不到 E、算不出模量比 n。' +
            (materials === undefined
              ? '本次调用没有提供材料表（context.materials）。'
              : `可用材料 id：${[...materials.keys()].join(' / ') || '（空）'}。`),
        )
      }
      if (!isPositiveNumber(material.E)) {
        throw new Error(
          `${partLabel} 的材料 ${material.name}（id ${material.id}）缺少正的有限弹性模量 E（Pa），` +
            `实际 ${describeValue(material.E)}；没有 E 就折不出模量比 n = E_i / E_ref。`,
        )
      }

      if (typeof part.params !== 'object' || part.params === null || Array.isArray(part.params)) {
        throw new Error(
          `${partLabel} 的 params 必须是对象（键名由形状 ${spec.kind} 决定，单位米），` +
            `实际 ${describeValue(part.params)}；没有尺寸就算不出分区特性。`,
        )
      }

      const computed = spec.compute(
        part.params,
        part.outline === undefined ? {} : { outline: part.outline },
      )
      assertPositivePartProperty(partLabel, 'A', computed.A)
      assertPositivePartProperty(partLabel, 'Iv', computed.Iv)
      assertPositivePartProperty(partLabel, 'Iw', computed.Iw)
      assertPositivePartProperty(partLabel, 'J', computed.J)

      // 形心偏移：缺省 [0, 0]（形心即参考点）。它是**形心**位置，不是包围盒中心，
      // 所以分区自身的 centroidOffset（tee/channel 等）不再叠加——那会重复计算。
      const offset = part.offset ?? [0, 0]
      if (
        !Array.isArray(offset) ||
        offset.length !== 2 ||
        !offset.every((value) => typeof value === 'number' && Number.isFinite(value))
      ) {
        throw new Error(
          `${partLabel} 的 offset 必须是 2 个有限数值 [Δb, Δh]（米），实际 ${describeValue(offset)}；` +
            '偏移为 NaN / Infinity 会让组合形心与平行轴项一起失去物理意义。',
        )
      }

      // 扭转锚点：闭口/实心形状，或**带壁厚 t** 的 polygon。
      // 没给 t 的 polygon 自身 J 是实心近似，但不作为锚点（保守，见 JSDoc 判定表）。
      const isTorsionAnchor =
        CLOSED_OR_SOLID_SHAPES.has(spec.kind) ||
        (spec.kind === 'polygon' &&
          typeof part.params['t'] === 'number' &&
          Number.isFinite(part.params['t']) &&
          part.params['t'] > 0)

      contributions.push({
        materialId: material.id,
        role: isCompositePartRole(part.role) ? part.role : 'other',
        shape: spec.kind,
        isTorsionAnchor,
        n: material.E / eRef,
        A: computed.A,
        Iv: computed.Iv,
        Iw: computed.Iw,
        x: offset[0],
        y: offset[1],
        J: computed.J,
        Asv: computed.Asv,
        Asw: computed.Asw,
      })
    }

    // J 口径判定表（见 COMPOSITE_SHAPE JSDoc）：
    //  - 含开口分区且**没有任何**闭口/实心分区（整体开口截面）→ 拒绝：
    //    空心 H/槽钢受扭时 J 小、翘曲主导，薄壁近似会差一个数量级，没有可靠近似；
    //  - 混合截面（有闭口/实心块承担扭转）→ Σ n_i·J_i 可接受，开口块贡献是小量，
    //    用 `jApproximation = 'includes-open'` 把"J 含开口分区贡献"标出来；
    //  - 全闭口/实心 → 标准换算近似，`jApproximation = 'transformed'`。
    const openParts = contributions
      .map((contribution, index) => ({ contribution, index }))
      .filter(({ contribution }) => OPEN_SECTION_SHAPES.has(contribution.shape))
    const hasTorsionAnchor = contributions.some((contribution) => contribution.isTorsionAnchor)
    if (openParts.length > 0 && !hasTorsionAnchor) {
      const names = openParts
        .map(({ contribution, index }) => `${index + 1}（${contribution.shape}）`)
        .join('、')
      throw new Error(
        `截面形状 ${shape} 是**整体开口截面**（开口分区：${names}），没有任何闭口/实心分区` +
          '承担扭转，无法给出可靠的复合扭转常数：' +
          '开口薄壁的 J 按 Σ(b·t³)/3 算、翘曲主导，量级可能差一个数量级——' +
          '**宁可拒绝，不给错数**。请改用闭口/实心分区，或直接在 FrameSectionDef.properties ' +
          '给出 A/Iu/Iv/J（权威值），派生会走显式特性路径、不做换算。',
      )
    }
    const jApproximation: CompositeTorsionApproximation =
      openParts.length > 0 ? 'includes-open' : 'transformed'

    // 组合形心用**换算面积矩**求：n 是同一比例因子，换参考材料时形心不变。
    let transformedArea = 0
    let firstMomentX = 0
    let firstMomentY = 0
    for (const contribution of contributions) {
      const effectiveArea = contribution.n * contribution.A
      transformedArea += effectiveArea
      firstMomentX += effectiveArea * contribution.x
      firstMomentY += effectiveArea * contribution.y
    }
    if (!isPositiveNumber(transformedArea)) {
      throw new Error(
        `截面形状 ${shape} 的换算面积 A_eq = ${describeValue(transformedArea)} m² 不是正数；` +
          '分区面积或模量比不可能同时为正却得到非正的换算面积，请检查材料 E 与分区尺寸。',
      )
    }
    const centroidX = firstMomentX / transformedArea
    const centroidY = firstMomentY / transformedArea

    let Iw = 0
    let Iv = 0
    let J = 0
    let Asw = 0
    let Asv = 0
    let hasAllShearAreas = true
    for (const contribution of contributions) {
      // 平行轴定理：d 是分区形心到组合形心的距离，x 对应 b（Iv）、y 对应 h（Iw）。
      // 注意 A 是**几何面积**，折算由外面的 n 完成，不能把 n·A 再乘一次。
      Iw += contribution.n * (contribution.Iw + contribution.A * (contribution.y - centroidY) ** 2)
      Iv += contribution.n * (contribution.Iv + contribution.A * (contribution.x - centroidX) ** 2)
      J += contribution.n * contribution.J
      if (contribution.Asw === undefined || contribution.Asv === undefined) {
        hasAllShearAreas = false
      } else {
        Asw += contribution.n * contribution.Asw
        Asv += contribution.n * contribution.Asv
      }
    }

    const centroidOffset = offsetOrUndefined(
      centroidX,
      centroidY,
      Math.max(Math.sqrt(transformedArea), Number.MIN_VALUE),
    )
    return {
      A: transformedArea,
      Iv,
      Iw,
      J,
      ...(hasAllShearAreas ? { Asv, Asw } : {}),
      // 本期假定组合截面双轴对称（见 JSDoc）：斜主轴不检测、不支持。
      principalAngle: 0,
      ...(centroidOffset === undefined ? {} : { centroidOffset }),
      composite: {
        eRef,
        jApproximation,
        parts: contributions.map((contribution) => ({
          materialId: contribution.materialId,
          role: contribution.role,
          n: contribution.n,
          A: contribution.A,
          Iv: contribution.Iv,
          Iw: contribution.Iw,
        })),
      },
    }
  },
}

/**
 * 全部内置形状（**注册表用**，顺序即 `list()` 与界面展示顺序）：
 * 十个单材料几何形状 + `composite`。
 *
 * 增删形状时必须同步：
 *  - `document.ts` 的 `SectionShape` 联合类型；
 *  - `SECTION_SHAPE_KINDS`（库可用形状，**不含 composite**，理由见
 *    {@link SINGLE_MATERIAL_SECTION_SHAPES}）；
 *  - 派生层与适配层的轴约定注释。
 */
export const BUILTIN_SECTION_SHAPES: readonly SectionShapeSpec[] = [
  ...SINGLE_MATERIAL_SECTION_SHAPES,
  COMPOSITE_SHAPE,
]

/**
 * 单材料形状的运行时标识清单（**不含 composite**）。
 *
 * 组合截面的分区只允许这些形状：它们各自是一块几何、一种材料，能直接按
 * `params` 算出 `A/Iu/Iv/J`。`composite` 不允许嵌套。
 */
export const SINGLE_MATERIAL_SHAPE_KINDS: readonly SectionShape[] =
  SINGLE_MATERIAL_SECTION_SHAPES.map((shape) => shape.kind)

/**
 * 形状标识的运行时清单（与 `SectionShape` 联合类型逐项对应，**不含 composite**）。
 *
 * 类型在运行时不存在，而库条目/文档可能来自插件或手改 JSON，
 * 因此校验必须有一份**运行时**清单。它由单材料形状表派生，避免两处手维护漂移。
 *
 * `composite` 刻意不在其中：它需要 `parts`，而库条目 `SectionLibraryEntry`
 * 没有这个字段；放进库清单会让"导入一条组合截面"变成没有分区的空壳。
 */
export const SECTION_SHAPE_KINDS: readonly SectionShape[] = SINGLE_MATERIAL_SHAPE_KINDS

/* ─────────────────────────── 注册表实现 ─────────────────────────── */

/** 参数元数据守卫：缺 `label`/`unit`/`description` 是插件错误，装配期就该失败。 */
function assertParamSpec(kind: string, key: string, spec: unknown): void {
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) {
    throw new Error(`截面形状 ${kind} 的参数 ${key} 元数据必须是对象（实际 ${describeValue(spec)}）`)
  }
  const record = spec as Record<string, unknown>
  const problems: string[] = []
  if (typeof record['label'] !== 'string' || record['label'].length === 0) {
    problems.push('label 必须是非空字符串')
  }
  if (record['unit'] !== 'm' && record['unit'] !== 'rad') {
    problems.push(`unit 必须是 m 或 rad（实际 ${describeValue(record['unit'])}）`)
  }
  if (typeof record['required'] !== 'boolean') problems.push('required 必须是布尔值')
  if (typeof record['description'] !== 'string' || record['description'].length === 0) {
    problems.push('description 必须是非空字符串（界面提示与人读文档都靠它）')
  }
  // defaultValue 是 UI 预填建议：给了就必须是正的有限数，否则界面会预填一个
  // 算不出来的尺寸（NaN / 负数 / 0）。省略是合法状态（polygon/composite）。
  if (record['defaultValue'] !== undefined) {
    const defaultValue = record['defaultValue']
    if (
      typeof defaultValue !== 'number' ||
      !Number.isFinite(defaultValue) ||
      defaultValue <= 0
    ) {
      problems.push(
        `defaultValue 必须是正的有限数（单位与 unit 一致），` +
          `实际 ${describeValue(defaultValue)}；它是界面预填建议，不能预填一个算不出来的尺寸`,
      )
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `截面形状 ${kind} 的参数 ${key} 元数据不符合 SectionParamSpec：` +
        problems.join('；') +
        '。请修正形状插件的登记数据。',
    )
  }
}

/** 形状 spec 的守卫：缺什么一次说清，而不是派生时才 `spec.compute is not a function`。 */
function assertSectionShapeSpec(spec: unknown): asserts spec is SectionShapeSpec {
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) {
    throw new Error(`截面形状必须是对象（实际 ${describeValue(spec)}）；请检查形状插件的登记代码。`)
  }
  const record = spec as Record<string, unknown>
  const problems: string[] = []
  const kind = record['kind']
  if (typeof kind !== 'string' || kind.length === 0) {
    problems.push('kind 必须是非空字符串')
  }
  if (typeof record['label'] !== 'string' || record['label'].length === 0) {
    problems.push('label 必须是非空字符串')
  }
  const params = record['params']
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    problems.push('params 必须是参数表对象（键名即 FrameSectionDef.params 的键）')
  } else {
    for (const [key, value] of Object.entries(params)) assertParamSpec(String(kind), key, value)
  }
  if (typeof record['compute'] !== 'function') problems.push('compute 必须是函数')
  if (problems.length > 0) {
    throw new Error(
      `截面形状 ${describeValue(kind)} 不符合 SectionShapeSpec 契约：\n` +
        problems.map((problem) => `- ${problem}`).join('\n'),
    )
  }
}

/**
 * 形状注册表实现。
 *
 * 用普通类而不是 cordis `Service`：注册表是**纯数据 + 纯函数**的容器，
 * 不依赖 cordis，浏览器/CLI/Node 都能直接 new（与 `LibraryRegistryImpl` 同一做法）。
 */
class SectionShapeRegistryImpl implements SectionShapeRegistry {
  readonly #specs = new Map<string, SectionShapeSpec>()

  register(spec: SectionShapeSpec): Disposable {
    assertSectionShapeSpec(spec)
    if (this.#specs.has(spec.kind)) {
      throw new Error(
        `截面形状已登记：${JSON.stringify(spec.kind)}（${spec.label}）。` +
          '同一 kind 只能有一份公式：两份会让"同一份文档换台机器算出不同截面特性"，' +
          '而且不会有任何报错。热重载时请先注销旧形状（沿用 register 返回的 Disposable），' +
          '或换一个 kind。',
      )
    }
    this.#specs.set(spec.kind, spec)
    return createDisposable(() => {
      // 幂等由 createDisposable 保证；这里再比一次，防止"注销旧句柄删掉新形状"。
      if (this.#specs.get(spec.kind) === spec) this.#specs.delete(spec.kind)
    })
  }

  list(): readonly SectionShapeSpec[] {
    return [...this.#specs.values()]
  }

  get(kind: string): SectionShapeSpec | undefined {
    return this.#specs.get(kind)
  }

  has(kind: string): boolean {
    return this.#specs.has(kind)
  }
}

/** 创建**空**注册表（测试与自定义形状装配用）。 */
export function createSectionShapeRegistry(): SectionShapeRegistry {
  return new SectionShapeRegistryImpl()
}

/**
 * 创建装好全部内置形状的注册表。
 *
 * 每次调用返回独立实例：派生/校验各自持有一份，互不影响；
 * 内置形状是纯数据，重复创建没有成本。**不导出共享单例**——
 * 共享单例一旦被某个调用方 `register` 覆盖，全进程的派生结果都会跟着变。
 */
export function createBuiltinSectionShapeRegistry(): SectionShapeRegistry {
  const registry = createSectionShapeRegistry()
  for (const spec of BUILTIN_SECTION_SHAPES) registry.register(spec)
  return registry
}
