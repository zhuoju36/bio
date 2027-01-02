import type { AnalysisType, ResponseSpectrumSpec, SpectrumCombineOptions } from './document.ts'
import type { CaseStatus, ContinuationChainClass } from './case-graph.ts'
import {
  DEFAULT_SPECTRUM_DAMPING_RATIO,
  DEFAULT_SPECTRUM_TARGET_MASS_RATIO,
} from './model.ts'
import { caseAnalysisType, supportingModalCaseNames } from './model.ts'
import type { AnalysisModel } from './model.ts'

/**
 * 求解器服务契约。
 *
 * 求解器是**可替换**的：femrs、YJK、自研内核……
 * 因此模型插件只依赖本接口，不依赖任何具体求解器。
 *
 * 服务的 ctx 槽位名见 {@link STRUCT_SOLVER_SLOT}。
 *
 * > **为什么这个接口不在平台核心里？**
 * > 求解的载荷是结构域的分析模型 IR，核心里没有"结点/单元"的概念
 * > （[ADR-0001](../../../../docs/adr/0001-federated-discipline-models.md)）。
 * > 通用机制（服务槽位、依赖注入）由 Cordis 提供，接口本身属结构域。
 */

/** 求解器服务占用的 ctx 槽位名。 */
export const STRUCT_SOLVER_SLOT = 'structSolver'

/** 求解选项。 */
export interface SolveOptions {
  /** 只解指定工况；不指定则解全部工况。 */
  readonly caseName?: string
  /**
   * 批量选择要解的工况；缺省 = 全部工况。
   *
   * 与 {@link caseName} 二选一。请求的工况会按 case-graph 自动纳入前置工况；
   * 工作台 / 求解入口会先把名字校验为当前模型里存在的工况。
   */
  readonly caseNames?: readonly string[]
  /** 超时（毫秒）。超时应当由宿主强制中断，而不是让求解器自己放弃。 */
  readonly timeoutMs?: number
  /**
   * 是否在求解返回前合成荷载组合（缺省 `true`，兼容直接调用求解器的场景）。
   *
   * 工作台/界面路径传 `false`：组合改为按需派生，结果里只带工况，
   * 避免把每条组合的完整位移/端力栅格塞进求解响应、状态快照与结果文件。
   */
  readonly includeCombinations?: boolean
}

/**
 * 结果溯源信息。
 *
 * 进入计算书与图纸的每个数值都必须能说清"从哪来"——
 * 这是工程可追溯性的机器可读形式，也是审查与存档的硬要求。
 */
export interface Provenance {
  /** 求解器标识。 */
  readonly solverId: string
  /** 求解器版本。 */
  readonly solverVersion: string
  /** 内核版本（如 femrs 的 `KERNEL_VERSION`）。 */
  readonly kernelVersion?: string
  /**
   * **实际执行后端**（一次顶层求解只用一个后端，不混内核）。
   *
   * `wasm` = 进程内 / worker 内的 WASM 内核；`native` = 原生 fem-rs 内核
   * （承载进程是 sidecar 是传输细节，不进枚举）；`remote` 预留。
   */
  readonly backend?: 'wasm' | 'native' | 'remote'
  /**
   * 回退记录：本次本可优先用 native，但因握手 / 能力不足在**求解开始前**
   * 回退到 WASM 的原因。`backend='wasm'` 只证明实际是谁算的，这个字段证明
   * 为什么不是 native。
   */
  readonly backendFallback?: {
    readonly from: 'native'
    readonly reason: string
  }
  /** 输入模型的哈希——同样的输入必然得到同样的哈希。 */
  readonly inputHash: string
  /** 派生规则指纹（若模型由工程模型派生而来）。 */
  readonly derivationFingerprint?: string
  /** 本次计算用到的单元类型。 */
  readonly elementTypes: readonly string[]
  /** 收敛残差。 */
  readonly residual?: {
    readonly max: number
    readonly norm: number
  }
  /** 求解器代码的哈希。 */
  readonly codeHash?: string
  /** 求解时刻（ISO-8601）。 */
  readonly timestamp: string
}

/**
 * 一个单元端力分量的坐标口径。
 *
 *  - `'local'`：**单元局部坐标**下的端力/端力矩（frame3d / frame3d-corotational /
 *    truss-corotational / 塑性铰的局部复合元组等，可直接用于应力恢复；共旋
 *    单元的局部轴是**变形后**构形上的轴）；
 *  - `'global'`：**全局节点分量**（壳 / 板 / 膜 / 实体 / 索等没有"局部转角
 *    坐标系"的单元，内核只导出全局分量；元组长度 = 该单元的自由度数）。
 *
 * 口径是**逐单元**的属性，不是整张表的属性——同一份线性结果里可以两种都有。
 */
export type ElementEndForceBasis = 'local' | 'global'

/**
 * 逐单元**端力表**（CSR 式，切段与单元 id 一一对应）。
 *
 * 端力是**结果**，不进文档层、也不参与 `inputHash`：它与位移/反力一样，
 * 按 `Provenance.inputHash` 绑定到那一次输入。
 *
 * ## 每个单元的口径可能不同（**不要假设全表同一口径**）
 *
 * 这张表按单元类型存放各自的内核输出，线性模型里最常见的就是**梁 + 板混合**：
 *
 *  - `frame3d` → `bases[i] = 'local'`，12 元组 `[u,v,w,rx,ry,rz] × 2`；
 *  - `shell4` → `bases[i] = 'global'`，24 元组（4 结点 × 6 全局分量）。
 *
 * 因此**必须逐单元读 {@link bases} 与 {@link types} 再解释数值**；按"整表都是
 * 局部 12 元组"去读壳的段，会得到完全错误的应力且不会报错。这也是消费者
 * （包络 / 应力 / 工具摘要）要显式跳过或拒绝异口径单元、而不是静默按局部读的原因。
 *
 * ## 一致性不变量（由**求解器产出点**保证；消费方仍须校验）
 *
 *  - `offsets.length === elementIds.length + 1`，首元素恒为 0、末元素 = `values.length`；
 *  - `bases.length === elementIds.length` 且 `types.length === elementIds.length`
 *    （四者逐单元一一对应，`bases[i]` / `types[i]` 描述 `elementIds[i]` 那一段）；
 *  - `types[i]` 是该单元的单元类型标识（如 `'frame3d'` / `'shell4'`），
 *    与 `AnalysisElement.type` 一致。
 *
 * 这些不变量由生产端负责（femrs 适配层在拼表时按模型单元逐个填 `bases/types`，
 * 并拒绝内核返回未知单元 id）。消费方仍要校验长度：结果也可能来自外部缓存或
 * 第三方求解器，长度错位的表会把 A 单元的口径标到 B 单元上。
 *
 * ## 符号约定（仅对 `bases[i] === 'local'` 的 frame3d 段成立）
 *
 * 内核的约定是 `local = T · f_int`，其中 `f_int = K·u − f_equiv`，
 * 即 **节点作用在单元上的力/力矩**；单元作用在节点上的力取其相反数。
 *
 * 单元的自由度排布是 `[u, v, w, rx, ry, rz] × 2`（i 端在前、j 端在后），
 * 所以 frame3d 的元组长度是 12。各物理量的取法：
 *
 *  - 轴力 `N = −local[0] = +local[6]`（**拉为正**）；
 *  - 扭矩 `T = −local[3] = +local[9]`；
 *  - `local[1]/[2]`：i 端沿**局部 y / z** 的剪力（分别对应绕 z / y 弯曲）；
 *  - `local[4]/[5]`：i 端绕**局部 y / z** 的端力矩，j 端对应 `local[10]/[11]`。
 *
 * ⚠️ 端弯矩按**局部坐标轴右手定则**理解：不同弯曲平面内"正负"的物理含义不同，
 * 因此本仓的端弯矩摘要按**绝对值**取最大（见工具表），验算时请取绝对值并配合轴力符号。
 * 另外，i / j 两端的**力**分量等值反号（单元力平衡），但两端的**端弯矩**是各自截面的
 * 弯矩值，一般不相等（差一个剪力 × 跨度），不要当成"同一对数取反"。
 *
 * > `bases[i] === 'global'` 的段**没有局部转角坐标**：分量是全局节点力/力矩
 * > （`Σ相邻单元端力 = 外荷载`），不能套用上面的 frame3d 分量表。
 */
export interface ElementLocalEndForces {
  /** 端力按单元顺序拼接；第 `i` 段 = `values[offsets[i]..offsets[i+1])`。 */
  readonly values: Float64Array
  /** CSR 偏移，长度 = 单元数 + 1，首元素恒为 0、末元素 = `values.length`。 */
  readonly offsets: Uint32Array
  /** 第 `i` 段对应的单元 id（顺序与求解器模型中的单元顺序一致）。 */
  readonly elementIds: Uint32Array
  /** 每个单元的端力口径；长度 = `elementIds.length`（与切段一一对应）。 */
  readonly bases: readonly ElementEndForceBasis[]
  /** 每个单元的单元类型（`'frame3d'` / `'shell4'` / …）；长度 = `elementIds.length`。 */
  readonly types: readonly string[]
}

/**
 * 逐单元**端部位移**（CSR 式，与 {@link CaseResult.localEndForces} 共用
 * `elementIds` / `offsets` 的口径）。
 *
 * 为什么需要它：端部释放后，被释放的**节点自由度**不进入方程组，
 * `displacements` 上恒为 0；构件端部的真实转角由单元内部回代
 * `u_b = K_bb⁻¹(f_b − K_ba·u_a)` 得到，只存在于本表。**画变形图/内力图必须用它**，
 * 用节点位移会在铰接处得到"转角为零"的错误图形。
 *
 * 逐段口径：
 *  - `bases[i] === 'local'`（`frame3d`）：局部坐标 12 元组
 *    `[u,v,w,rx,ry,rz] × 2`，释放端是 `u_b` 回代值；
 *  - `bases[i] === 'global'`（壳 / Link / 桁架）：全局节点分量，
 *    元组长度 = 该单元的自由度数（壳是 24）。
 *
 * **缺省**有两种含义，与 `localEndForces` 同一规矩：
 *  1. 求解器没有导出端位移（旧产物 / 替身）；
 *  2. 模型**没有端部释放**时适配层刻意不下发（节点转角就是端位移，
 *     再传一份 12 倍数据只会放大响应载荷）。
 *
 * 因此消费方不能把"缺字段"当成"端位移为零"。
 */
export interface ElementEndDisplacements {
  /** 端位移按单元顺序拼接；第 `i` 段 = `values[offsets[i]..offsets[i+1])`。 */
  readonly values: Float64Array
  /** CSR 偏移，长度 = 单元数 + 1，首元素恒为 0、末元素 = `values.length`。 */
  readonly offsets: Uint32Array
  /** 第 `i` 段对应的单元 id（与 `localEndForces.elementIds` 同序）。 */
  readonly elementIds: Uint32Array
  /** 每段的坐标口径（`'local'` = 构件端部局部坐标；`'global'` = 节点全局分量）。 */
  readonly bases: readonly ElementEndForceBasis[]
  /** 每个单元的单元类型；长度 = `elementIds.length`。 */
  readonly types: readonly string[]
}

/**
 * 组合端力被**整条**跳过的标记。
 *
 * 它不是"端力为零"：出现它意味着这条组合结果**没有** `localEndForces`，
 * 而且原因是某些来源工况根本没有端力。缺端力时按 0 参与叠加会得到
 * "部分真实 + 部分为零"的假端力，看起来完整、实际把"没算"当成了"内力为零"——
 * 因此宁可整条不给，并在这里留下可查询的原因。
 */
export interface LocalEndForcesOmission {
  /** 可操作的原因：缺什么、为什么不能按 0 叠加、下一步该做什么。 */
  readonly reason: string
  /** 缺少局部端力的来源工况名（即组合 `factors` 的键）。 */
  readonly sourceCases: readonly string[]
}

/**
 * 实体单元（hex8 / tet4 / hex8_j2）的一个**应力点**（ADR-0030 D7；P5.2b）。
 *
 * 分量顺序与内核一致：`[σxx, σyy, σzz, τxy, τyz, τzx]`，Pa，**拉为正**。
 * `xi/eta/zeta` 是单元参数坐标（hex8 / hex8_j2 ∈ [-1,1]；tet4 取体积重心
 * `(0.25, 0.25, 0.25)`）。
 *
 * `equivalentPlasticStrain` / `plastic` 只在**材料非线性**（`hex8_j2`）结果里出现：
 *  - 弹性点：`0` / `false`（显式给出，便于表格显示"0 / 弹性"，而不是缺字段）；
 *  - 已屈服点：`εp > 0` / `true`；
 *  - 线性实体（hex8 / tet4）的结果**不带这两个键**——保持既有结果对象逐位不变。
 */
export interface SolidStressPoint {
  readonly xi: number
  readonly eta: number
  readonly zeta: number
  readonly sigma: readonly [number, number, number, number, number, number]
  /** von Mises 等效应力（Pa）。 */
  readonly vonMises: number
  /** 等效塑性应变 εp（无量纲）；只由 {@link ElementSolidStress} 的 `hex8_j2` 给出。 */
  readonly equivalentPlasticStrain?: number
  /** 该积分点是否已进入塑性（`εp > 0`）；只由 `hex8_j2` 给出。 */
  readonly plastic?: boolean
}

/**
 * 一个实体单元**没有**应力恢复结果的原因（P5.2，ADR-0040）。
 *
 * 与"该单元不存在" / "应力为零"不同：内核的 `solidStresses` 对 `hex8-tl`
 * 没有实现（第二 PK / 柯西应力需要 push-forward，内核未接），所以它不会出现在
 * `solidStresses` 里。**不允许**当成 0 或静默跳过——那会让"大变形算完了"与
 * "应力没有恢复"在结果里不可区分。
 */
export interface ElementSolidStressSkip {
  /** 单元编号（与模型 `elements[].id` 一致）。 */
  readonly element: number
  /** 单元类型（当前只有 `hex8-tl` 走这里）。 */
  readonly kind: string
  /** 可读原因：为什么没有应力、替代方案是什么。 */
  readonly reason: string
}

/**
 * 一个实体单元的应力恢复结果。
 *
 * - `hex8`：`points` = 8 个 2×2×2 Gauss 点（与刚度积分同一套点与顺序）；
 * - `tet4`：`points` = 1 个常应变点；
 * - `hex8_j2`：`points` = 8 个 Gauss 点，来自**已提交塑性状态**的返回映射；
 * - `centroid`：参数原点处的代表值（hex8 是中心插值；tet4 与积分点相同）。
 *
 * `maxVonMises` 是**全部积分点与重心**里的最大值，供 UI 表格 / 云图摘要直接消费；
 * 分量明细在 `points` / `centroid` 里，不在适配层做结点平均或等值面（P5.2）。
 *
 * `maxEquivalentPlasticStrain` / `plastic` 只在 `hex8_j2` 结果里出现（P5.2b）：
 * 前者是全部点与重心的最大值，后者是"任一塑性点"。线性实体结果不带这两个键。
 */
export interface ElementSolidStress {
  /** 单元编号（与模型 `elements[].id` 一致）。 */
  readonly element: number
  /** 单元类型（与模型 `elements[].type` 一致：`hex8` / `tet4` / `hex8_j2`）。 */
  readonly kind: 'hex8' | 'tet4' | 'hex8_j2'
  /** 全部积分点与重心中的最大 von Mises（Pa）。 */
  readonly maxVonMises: number
  /** 全部积分点与重心中的最大等效塑性应变（无量纲）；只由 `hex8_j2` 给出。 */
  readonly maxEquivalentPlasticStrain?: number
  /** 是否有任一积分点 / 重心进入塑性；只由 `hex8_j2` 给出。 */
  readonly plastic?: boolean
  /** 积分点应力（hex8 / hex8_j2：8 个；tet4：1 个）。 */
  readonly points: readonly SolidStressPoint[]
  /** 参数原点处的代表应力。 */
  readonly centroid: SolidStressPoint
}

/**
 * 一个**张拉膜单元**的结果（P4-B：只拉 + 预张力 + 几何非线性）。
 *
 * **元素级代表值**：2×2 Gauss 点按 `detJ` 面积加权平均，不是逐点场；
 * 结果面板"每个面一个值"与它一致。
 *
 * ## 单位与口径
 *
 * - `nx` / `ny` / `nxy`：**单位宽度膜力**（N/m），拉为正；
 * - `sigmaX` / `sigmaY` / `tauXY`：平均应力（Pa）；
 * - `principalMax` / `principalMin`：平均应力的主值（Pa）；
 * - 力学口径是 TL 格式的**第二 Piola–Kirchhoff 应力合力**（`S·t`）：
 *   小应变（≤ 1%）下与 Cauchy 膜力相差 O(ε)（≤ 1%）。**不是** Cauchy 膜力。
 *
 * ## 只拉
 *
 * `slack === true` 表示元素级主动集把整块膜判为松弛：所有应力分量与膜力恒为
 * **0**（不产生压力，也不保留预张力）。**元素级松弛，不是褶皱（wrinkle）模型**：
 * 双向拉压混合时受压方向不会被单独卸掉。
 */
export interface ElementTensionMembraneForce {
  /** 单元编号（与模型 `elements[].id` 一致）。 */
  readonly element: number
  /** 单位宽度膜力 Nx（N/m，拉为正；松弛时 0）。 */
  readonly nx: number
  /** 单位宽度膜力 Ny（N/m）。 */
  readonly ny: number
  /** 单位宽度膜力 Nxy（N/m）。 */
  readonly nxy: number
  /** 平均应力 σx（Pa）。 */
  readonly sigmaX: number
  /** 平均应力 σy（Pa）。 */
  readonly sigmaY: number
  /** 平均剪应力 τxy（Pa）。 */
  readonly tauXY: number
  /** 平均主应力 σ₁（Pa）。 */
  readonly principalMax: number
  /** 平均主应力 σ₂（Pa）。 */
  readonly principalMin: number
  /** 是否松弛（`true` = 只拉判据判为松弛，膜力与应力恒为 0）。 */
  readonly slack: boolean
  /** 参考面积（m²）。 */
  readonly area: number
}

/**
 * 一个悬链线索单元（`cable`）的结果（P4-A 升级，femrs `CatenaryCable`）。
 *
 * 与旧直线 `Cable` 的"j 端平动分量范数 = 恒定轴力"不同，悬链线索的张力沿程
 * 变化；这里给两端端力（节点对索的作用力，全局三分量）、两端张力、沿程最小
 * 张力与松弛状态。`slack` 只在无有效分布荷载且弦长 ≤ 无应力长度时为 true。
 */
export interface ElementCatenaryForce {
  /** 单元编号（与模型 `elements[].id` 一致）。 */
  readonly element: number
  /** i 端节点作用在索上的力（全局，N）。 */
  readonly endForce1: readonly [number, number, number]
  /** j 端节点作用在索上的力（全局，N）。 */
  readonly endForce2: readonly [number, number, number]
  /** i 端张力（N，拉为正；松弛为 0）。 */
  readonly tension1: number
  /** j 端张力（N）。 */
  readonly tension2: number
  /** 沿程最小张力（N）。 */
  readonly minTension: number
  /** 是否松弛：仅 `w_eff = 0` 且弦长 ≤ L_s 时内核报 true。 */
  readonly slack: boolean
}

/**
 * 一个悬链线索单元的变形后索形采样点（P4-A 升级）。
 *
 * `points` 沿无应力弧长等距采样（含两端，默认 21 点），坐标是**全局、未放大**
 * 的真实变形坐标；视口按显示放大倍数在参考弦与采样点之间插值。缺省该字段
 * 表示后端没有提供索形（例如原生 sidecar），**不是**"索是直线"。
 */
export interface ElementCatenaryShape {
  readonly element: number
  readonly points: readonly (readonly [number, number, number])[]
}

/**
 * **一个结点的自动局部基**（P4.2：倾斜纯板 / 纯膜）。
 *
 * 内核为倾斜纯板 / 纯膜的每个结点自动生成局部基（用户**无需输入**）：
 * 该结点被抑制的自由度在**这个局部基**下解释（局部 `0/1/2` = 面内 `e1/e2` /
 * 法向）。轴对齐模型不生成基（整个字段缺省/为空），因此旧结果的序列化逐位不变。
 *
 * `axes` 是**行主序**的 9 个数：
 *
 * ```text
 * [e1x, e1y, e1z,  e2x, e2y, e2z,  e3x, e3y, e3z]
 * ```
 *
 * 三行分别是局部 `e1 / e2 / e3` 在全局坐标系中的方向（单位、右手正交基）。
 * 与 `CaseResult.autoConstrained` 配套：倾斜结点的约束分量号 `d % dofs`
 * 要按这里的局部基解释，不能按全局分量读。
 */
export interface AutoLocalAxis {
  /** 结点 id（与模型 `nodes[].id` 一致）。 */
  readonly node: number
  /** 行主序 9 个数：`e1` / `e2` / `e3` 在全局坐标系中的方向（单位向量）。 */
  readonly axes: readonly number[]
}

/** 单个工况或组合的求解结果。 */
export interface CaseResult {
  /** 全局位移。 */
  readonly displacements?: Float64Array
  /** 支座反力。 */
  readonly reactions?: Float64Array
  /**
   * **弹簧支座反力**（按模型自由度排列的全局数组）。
   *
   * 口径（抄自 femrs 内核 rustdoc，不是本仓自创）：
   *  - `springForces[d] = k·u`：**结构作用在弹簧/地面上的力**，与位移同号；
   *  - 它出现在 `reactions` 里时是 `−k·u`（地面经弹簧作用在结构上的力，
   *    与固定支座反力同口径）；两者**反号**，设计上取哪个必须写明；
   *  - 只有挂了弹簧的自由度非零，其余分量恒为 0。
   *
   * 单位随自由度：平动 N、转动 N·m。
   *
   * **缺省 = 求解器没有导出该字段**（旧产物 / 替身模块），不是"弹簧力为零"。
   * 线性静力（及其组合结果）、P-Δ、几何非线性静力、弧长法**末态**都会给出
   * 它——内核自 `ffa6890` 起这些装配全部包含节点弹簧（弧长法读
   * `finalSpringForces`，适配层映射到本字段）。
   */
  readonly springForces?: Float64Array
  /**
   * **集中质量数组**（femrs 的 `lumped_mass`：材料密度 × 体积；每个结点的
   * 每个平动方向各存一份，转动分量为 0）。
   *
   * ## 质量**不参与组合的线性叠加**
   *
   * 质量是模型的**固有属性**，与施加了哪些荷载、组合系数是多少都无关：同一个
   * 模型的所有工况、所有组合，`mass` 必须逐分量相同。因此组合结果的 `mass`
   * 直接取来源工况的那一份，**不是** `Σ 系数 × mass`——按系数叠加会把
   * `1.2×恒载 + 1.4×风载` 的 5900 kg 报成 2.6 × 5900 kg 的假质量。
   *
   * 组合时的三条规矩（由求解器在 `#superpose` 里执行）：
   *
   *  - 各来源 `mass` 不一致 → **显式失败**（同一模型不同工况的质量不一致，
   *    说明求解器或模型有问题，或这些结果不是同一模型的同一次求解）；
   *  - 所有来源都缺 `mass` → 组合也**不给** `mass`（缺省，不补 0）；
   *  - 只有部分来源缺 `mass` → **显式失败**：无法确认组合的质量与其余来源
   *    同属一个模型，不拿有值的那一份凑合。
   *
   * 缺省 = 求解器没有导出该字段，**不是"模型没有质量"**（数组全 0 才表示
   * 模型没有赋质量）。消费方若用质量做后续判断，必须先区分这两件事。
   */
  readonly mass?: Float64Array
  /**
   * 逐单元**端力表**（与单元 id 一一对应；名字里的"local"是历史命名）。
   *
   * ⚠️ 表内**逐单元**带口径：每段用 `bases[i]` / `types[i]` 判断，
   * **禁止假设整表都是局部 12 元组**。线性模型里梁 + 板混合时：
   *  - `frame3d` 段 = 局部坐标（`bases[i] = 'local'`，12 元组）；
   *  - `shell4` 段 = **全局节点分量**（`bases[i] = 'global'`，24 元组）。
   *
   * 壳端力仍留在这张表内（而不是挪进 {@link CaseResult.globalEndForces}），
   * 是因为它们属于**同一次线性求解、同一套可叠加的工况结果**；区分它们是
   * **单元口径**问题，由 `bases/types` 表达，消费者按单元跳过即可。
   * 这与非线性参考工况的 `globalEndForces` 不是同一个概念——后者的整条结果
   * 都产生在另一条分析路径上，不能按工况叠加（见该字段的说明）。
   *
   * **缺省 = 没有端力，不是端力为零**。旧求解器（或早于端力导出的缓存）不会返回它；
   * 组合结果若因来源缺端力而整条跳过，会同时带 {@link CaseResult.localEndForcesOmission}。
   */
  readonly localEndForces?: ElementLocalEndForces
  /**
   * 逐单元**端部位移**（含释放端回代的 `u_b`；CSR 与 `elementIds` 对齐）。
   *
   * **只在模型确实有端部释放、且走线性静力路径时下发**：没有释放时节点位移就是
   * 端位移，适配层刻意省略这一份 12×单元数 的数据以控制响应体积。
   * 组合结果遵守同一省略规则：来源全都有该字段时按组合系数线性合成
   * （CSR 布局须逐项一致，否则显式失败）；来源全都没有时不引入该字段；
   * 部分来源有、部分没有时显式失败（不按 0 补，见 `combineCaseResults`）。
   *
   * 口径：`frame3d` 段是局部 12 元组，被释放分量上是 `u_b` 回代值；
   * 壳 / Link / 桁架段是全局节点分量。下游必须逐段读 `bases` / `types`。
   *
   * 缺省还有一层常见含义：求解器（旧 femrs 产物 / 替身）没有导出端位移。
   * 两种缺省都**不是**"端位移为零"，画变形图时缺字段应显式退化为节点位移或提示。
   */
  readonly elementEndDisplacements?: ElementEndDisplacements
  /**
   * **几何非线性参考工况**的逐单元端力（口径由**逐单元**的 `bases` / `types` 给出：
   * 共旋梁柱/桁架为**变形后局部**端力、壳/板/膜/实体/索为全局节点分量、
   * 集中塑性铰为局部 12 元组，**不是整表一律全局**）。
   *
   * 为什么它必须是**另一套字段**，而不是并进 {@link CaseResult.localEndForces}：
   *
   *  1. **非线性不按工况叠加**：结果是"参考荷载从 0 加载到 1"的终态，没有
   *     "逐工况线性组合"这回事；混进线性端力表会让组合叠加按错误的语义使用它；
   *  2. **共旋局部系随构形变**：共旋梁柱/桁架的局部坐标系在变形后的构形上，
   *     内核按 `local_end_forces` 导出**变形后局部**端力（不是全局节点分量）。
   *     用未变形的局部轴去解释这些分量会给出错误的应力；下游若需要全局节点
   *     分量，必须按单元的变形后局部轴再旋转一次。
   *
   * 因此本字段的 `bases` **逐单元**给出（`types` 同）：
   * - 共旋梁柱/桁架 → `'local'`（变形后局部系）；
   * - 壳 / 板 / 膜 / 实体 / 索 → `'global'`（全局节点分量）；
   * - **集中塑性铰单元（`frame3d-plastic`）→ `'local'`**：它是小位移材料非线性，
   *   局部坐标与线性的 `frame3d` 同口径（12 元组），可以做局部元组解释与应力恢复。
   *
   * ⚠️ 所以**不要**假设"非线性结果的端力一定全是全局"——必须逐单元读 `bases`
   * （与线性表同一规矩）。**缺省 = 求解器没有导出非线性端力**（旧产物/替身），
   * 不是"端力为零"。
   *
   * ⚠️ 与线性结果里的壳端力区分清楚：线性的壳端力是
   * `localEndForces` 表内 `bases[i] = 'global'` 的**段**（同一次可叠加的求解），
   * 本字段是**整条非线性参考工况**的端力。二者都叫"全局分量"，但所属分析路径、
   * 能否叠加、能否做组合都不同，不要合并成一个概念。
   */
  readonly globalEndForces?: ElementLocalEndForces
  /**
   * 组合叠加时端力被整条跳过的可查询标记；只有"该有端力却没给成"时出现。
   *
   * 单独看一个工况时不会出现它（那个工况压根没有端力，缺省就够表达了）；
   * 它存在的意义是让"组合没有端力"与"组合端力恰好全为 0"可被机器区分。
   */
  readonly localEndForcesOmission?: LocalEndForcesOmission
  /**
   * **被内核零刚度自动约束的全局自由度编号**（升序；P4.1 纯板 / 纯膜）。
   *
   * 这些**不是**用户显式加的支座：它们是相邻 `plate4` / `membrane4` 声明无刚度、
   * 装配后 `diag(K) == 0`、无弹簧/MPC、且没有外荷载/等效荷载的全局分量。
   * 内核按隐式固定为 0 处理，反力口径与显式支座相同；必须让用户看见，
   * 否则"模型算出来了"会掩盖"某片纯板的面内自由度被悄悄固定"这件事。
   *
   * 编号 `d = nodeIndex * dofs + comp`（`nodeIndex` 从 **0** 开始，按
   * `AnalysisModel.nodes` 的顺序；`comp` 是每结点自由度序号）。
   *
   * **缺省 = 没有自动约束，或求解器没有导出该字段**（旧产物 / 替身）。
   * 空数组与缺省在诊断上同义（都是"没有需要提示的自由度"），适配层只在
   * 非空时写这个字段，避免给既有 shell/frame 结果平白增加一个键。
   */
  readonly autoConstrained?: readonly number[]
  /**
   * **倾斜纯板 / 纯膜的自动结点局部基**（P4.2；与 {@link autoConstrained} 同一位置/语义）。
   *
   * 只有**倾斜**纯板 / 纯膜的结点会出现在这里：内核按面几何自动生成局部基，
   * 该结点被隐式固定的自由度（{@link autoConstrained}）按**这个局部基**的分量解释。
   * 轴对齐模型不生成基，本字段**缺省**（不写空数组——旧结果的序列化逐位不变）。
   *
   * 缺省还有一层含义：**求解器没有导出该字段**（早于 P4.2 的产物 / 替身模块），
   * 或该分析路径没有导出（内核只在 `solveStatic` / `solveModal` 结果里给自动局部基；
   * 非线性 / 弧长的共旋板膜基在装配内部使用、结果里不暴露）。
   * 缺省**不是**"没有倾斜面"——模型里有没有倾斜面请自行按几何判断。
   */
  readonly autoLocalAxes?: readonly AutoLocalAxis[]
  /**
   * **实体单元应力恢复**（hex8 / tet4；ADR-0030 D7）。
   *
   * 逐单元给出积分点 + 参数原点（重心）的分量 `[σxx,σyy,σzz,τxy,τyz,τzx]`
   * （Pa，拉为正）与 von Mises；`maxVonMises` 是全部点的最大值。
   *
   * ## 出现范围
   *
   * - 在线性静力结果的工况里出现（内核 `solidStresses(disp)` 由位移恢复）；
   * - **材料非线性**（`hex8-j2`）的非线性静力 / 弧长末态也输出它（P5.2b）：
   *   σ 来自已提交塑性状态的返回映射，并带 `equivalentPlasticStrain` / `plastic`；
   * - 模型里没有实体单元时**缺省**（不给既有模型平白增加一个空键、干扰逐位回归）；
   * - 模态 / 屈曲 / 时程 / 反应谱 / 几何非线性 / P-Δ 等路径**不输出**该字段：
   *   模态振型不是位移状态；几何非线性（`hex8-tl`）的应力恢复内核未接，
   *   由 {@link solidStressesSkipped} 显式说明。
   * - 组合结果**不叠加应力**（`CaseResult` 的组合只叠加位移 / 反力 / 端力）：
   *   缺省 = 没有该结果，不是"应力为零"。需要组合应力时请按来源工况分别取。
   *
   * **缺省 = 求解器没有导出该字段**（旧内核产物 / 替身模块），不是"应力为零"。
   */
  readonly solidStresses?: readonly ElementSolidStress[]
  /**
   * **没有应力恢复结果**的实体单元（P5.2；当前 = `hex8-tl`）。
   *
   * 与 {@link solidStresses} **同时出现**：`solidStresses` 覆盖全部**能**恢复
   * 应力的实体单元（`hex8` / `tet4` / `hex8_j2`），本字段列出不能恢复的那些并给出原因。
   *
   * - 模型里没有这类单元时**缺省**（不引入空键，逐位回归不变）；
   * - 缺省**不是**"应力为零"：它表示"没有该结果"。
   *
   * 为什么不让 `ElementSolidStress` 变成判别联合：那是结果契约的破坏性变更，
   * 所有既有消费方（表格 / 云图 / 计算书）都要处理第二支；独立字段让"要应力"的
   * 消费方按需读，也让"有结果"与"被跳过"在类型上不可混淆。
   */
  readonly solidStressesSkipped?: readonly ElementSolidStressSkip[]
  /**
   * **张拉膜单元结果**（P4-B：只拉 + 预张力 + 几何非线性）。
   *
   * 逐单元给出元素级代表值 `Nx / Ny / Nxy`（N/m，第二 Piola 应力合力）+ 松弛标记；
   * **不输出弯矩 / 剪力**（张拉膜没有弯曲刚度，M / Q 不存在，给 0 会被误读成"算出来是 0"）。
   *
   * ## 出现范围
   *
   * - 只在**几何非线性静力**（`nonlinear-static`）的参考工况里出现：
   *   张拉膜只有这一条分析路径（线性 / 模态 / 屈曲 / P-Δ / 时程 / 弧长都显式拒绝）；
   * - 模型里没有张拉膜时**缺省**（不给既有模型平白增加一个空键）；
   * - 组合结果**不叠加膜力**（与实体应力同一规则）：缺省 = 没有该结果，
   *   不是"膜力为零"。松弛单元的膜力恒为 0，用 `slack` 区分。
   *
   * **缺省 = 求解器没有导出该字段**（旧内核产物 / 替身模块），不是"没有张拉膜"。
   */
  readonly tensionMembraneForces?: readonly ElementTensionMembraneForce[]
  /**
   * **悬链线索结果**（当前 Bio 的 `cable` 构件）。
   *
   * 只在几何非线性静力的参考工况里出现（cable 对其余路径和施工阶段均被拒绝）。
   * 与 {@link tensionMembraneForces} 同一取舍：模型里没有 cable 时缺省；组合不
   * 叠加，缺省不是"索力为零"。
   */
  readonly catenaryForces?: readonly ElementCatenaryForce[]
  /**
   * 悬链线索的变形后真实索形采样点；与 {@link catenaryForces} 同时出现。
   * 缺省可能是后端不提供索形，不表示索没有变形。
   */
  readonly catenaryShapes?: readonly ElementCatenaryShape[]
}

/* ─────────────────── 统一端力入口（局部元组解释） ─────────────────── */

/** 被 {@link localBasisEndForces} 过滤掉的一段端力：是哪一段、口径是什么、为什么不能用。 */
export interface LocalBasisEndForceSkip {
  /** 单元 id。 */
  readonly elementId: number
  /** 该段的端力口径（`'global'` 表示全局节点分量；冲突段为被忽略的那一段的口径）。 */
  readonly basis: string
  /** 该段的单元类型（取自端力表的 `types`，不是从模型猜的）。 */
  readonly type: string
  /** 可读原因：为什么不能做局部元组解释。 */
  readonly reason: string
}

/** {@link localBasisEndForces} 的结果。 */
export interface LocalBasisEndForcesResult {
  /**
   * 过滤并重写 CSR 后的端力表：只含 `bases[i] === 'local'` 的段。
   *
   * 有任一**结构自洽**的来源时给出（即使过滤后一个段都不剩，也会给一张空表：
   * `elementIds` 为空、`offsets = [0]`）——这样调用方能区分"来源存在但全是全局
   * 分量"与"来源根本不存在"。
   */
  readonly table?: ElementLocalEndForces
  /** 被过滤掉的段及原因（异口径、两表冲突、同表重复段……），供诊断文案使用。 */
  readonly skipped: readonly LocalBasisEndForceSkip[]
  /**
   * 没有任何可用来源时的说明（两个字段都缺省，或仅有的来源结构不可信）。
   *
   * 有任一结构自洽的来源时为 `undefined`。
   */
  readonly missing?: string
}

/**
 * 取"可做局部元组解释"的端力表——下游（应力 / 包络 / 工具摘要）的**唯一入口**。
 *
 * 为什么需要它：端力有**两个来源**，消费方各读一个字段是审计出的真实缺陷——
 *  - {@link CaseResult.localEndForces}：线性路径。表内 `bases` **逐单元**可能是
 *    `local`（frame3d）或 `global`（shell4/link）；
 *  - {@link CaseResult.globalEndForces}：非线性参考工况。共旋单元是 `global`，
 *    **集中塑性铰（`frame3d-plastic`）是 `local`**（局部 12 元组，与 frame3d 同口径）。
 *
 * 只读 `localEndForces` 会让塑性铰结果拿不到端力，而且报出来的原因还是错的
 * （"求解器没返回"——事实是返回了，只是在另一个字段）。把"取哪张表、怎么合并、
 * 哪些段不能用"收在一个函数里，消费方就不会各自漂移。
 *
 * ## 合并与过滤规则（每条都有测试钉住）
 *
 *  1. 逐来源校验结构（`offsets` 长度与首末、`bases/types` 与 `elementIds` 等长且取值合法、
 *     段边界不越界）。**结构不可信的来源整张跳过**，不按下标硬读；
 *  2. 只保留 `bases[i] === 'local'` 的段；`global` 段连同原因进 `skipped`
 *     （全局节点分量没有局部转角坐标，套 12 元组下标会得到错误内力且不报错）；
 *  3. 两表都存在时**按 elementId 合并**：同一 id 以 `localEndForces` 为准
 *     （它属于可叠加的线性结果），`globalEndForces` 的冲突段进 `skipped`；
 *  4. 过滤后**重写 CSR**：`offsets` 按保留下来的段重新累计，不能沿用原偏移，
 *     否则第一段被过滤后所有下标都会错位。
 *
 * 数值本身（NaN / Infinity）不在这里判：包络/应力需要各自给出领域内的原因。
 */
export function localBasisEndForces(caseResult: CaseResult): LocalBasisEndForcesResult {
  const skipped: LocalBasisEndForceSkip[] = []
  const problems: string[] = []
  const sources: { readonly field: string; readonly table: ElementLocalEndForces }[] = []

  // 顺序即优先级：localEndForces 在前，冲突时它赢。
  const candidates: readonly (readonly [string, ElementLocalEndForces | undefined])[] = [
    ['CaseResult.localEndForces', caseResult.localEndForces],
    ['CaseResult.globalEndForces', caseResult.globalEndForces],
  ]
  for (const [field, table] of candidates) {
    if (table === undefined) continue
    const problem = describeEndForceSourceProblem(field, table)
    if (problem !== undefined) {
      problems.push(problem)
      continue
    }
    sources.push({ field, table })
  }

  if (sources.length === 0) {
    return {
      skipped,
      missing:
        problems.length > 0
          ? problems.join('；')
          : 'CaseResult.localEndForces 与 CaseResult.globalEndForces 都缺省：' +
            '该结果没有端力（缺省 = 没有端力，不是端力为零）。',
    }
  }

  interface LocalSegment {
    readonly field: string
    readonly values: Float64Array
    readonly elementId: number
    readonly start: number
    readonly end: number
    readonly basis: ElementEndForceBasis
    readonly type: string
  }

  const keptById = new Map<number, LocalSegment>()
  const kept: LocalSegment[] = []

  for (const { field, table } of sources) {
    // 结构已校验：offsets.length === elementIds.length + 1，两次下标都在界内；
    // `!` 只为收窄 noUncheckedIndexedAccess。
    const count = table.elementIds.length
    for (let index = 0; index < count; index++) {
      const elementId = table.elementIds[index]!
      const start = table.offsets[index]!
      const end = table.offsets[index + 1]!
      const basis = table.bases[index]!
      const type = table.types[index]!
      if (basis !== 'local') {
        skipped.push({
          elementId,
          basis,
          type,
          reason: describeGlobalBasisSkip(elementId, basis, type),
        })
        continue
      }
      const previous = keptById.get(elementId)
      if (previous !== undefined) {
        skipped.push({
          elementId,
          basis,
          type,
          reason: describeConflictSkip(elementId, previous, { field, basis, type }),
        })
        continue
      }
      const segment: LocalSegment = { field, values: table.values, elementId, start, end, basis, type }
      keptById.set(elementId, segment)
      kept.push(segment)
    }
  }

  // 重写 CSR：过滤掉一段后，原 offsets 的绝对下标不再对应保留段。
  let total = 0
  for (const segment of kept) total += segment.end - segment.start
  const values = new Float64Array(total)
  const offsets = new Uint32Array(kept.length + 1)
  const elementIds = new Uint32Array(kept.length)
  const bases: ElementEndForceBasis[] = []
  const types: string[] = []
  let cursor = 0
  for (let index = 0; index < kept.length; index++) {
    const segment = kept[index]!
    offsets[index] = cursor
    elementIds[index] = segment.elementId
    bases.push(segment.basis)
    types.push(segment.type)
    for (let position = segment.start; position < segment.end; position++) {
      values[cursor] = segment.values[position]!
      cursor++
    }
  }
  offsets[kept.length] = cursor

  return { table: { values, offsets, elementIds, bases, types }, skipped }
}

/** 异口径段的可读原因。 */
function describeGlobalBasisSkip(elementId: number, basis: string, type: string): string {
  const label = `单元 ${elementId}（类型「${type}」，端力表 bases='${basis}'）`
  if (basis === 'global') {
    return (
      `${label} 的端力是**全局节点分量**，不是局部端力元组：` +
      '局部元组解释（12 元组下标 4/5/10/11 是端弯矩、6 是轴力）要求局部转角坐标，' +
      '全局节点力/力矩没有这层坐标；按局部 12 元组读会得到错误的内力且不会报错。' +
      '要局部内力，需要求解器按单元局部坐标（或变形后构形）给出端力。'
    )
  }
  return `${label} 的端力口径不可识别：只允许 'local' / 'global'。`
}

/** 两表冲突 / 同表重复段的可读原因（保留的是同 id 先出现的那一段）。 */
function describeConflictSkip(
  elementId: number,
  kept: { readonly field: string },
  ignored: { readonly field: string; readonly basis: string; readonly type: string },
): string {
  if (kept.field === ignored.field) {
    return (
      `单元 ${elementId} 在 ${ignored.field} 里出现多次（类型「${ignored.type}」）：` +
      'CSR 表要求每个单元恰好一段，重复段被忽略（保留先出现的一段）。'
    )
  }
  return (
    `单元 ${elementId} 同时出现在 ${kept.field} 与 ${ignored.field}（类型「${ignored.type}」）：` +
    '两表按 elementId 合并时以 CaseResult.localEndForces 为准，' +
    `${ignored.field} 的这一段被忽略。`
  )
}

/** 运行期可能来自外部缓存：字段可能缺失或不是数组，先做类型守卫再读。 */
interface RawEndForceTable {
  readonly values?: unknown
  readonly offsets?: unknown
  readonly elementIds?: unknown
  readonly bases?: unknown
  readonly types?: unknown
}

/** 是否为可按 length/下标读取的数值数组（`Float64Array` / `Uint32Array` / 普通数组）。 */
function isNumberArrayLike(value: unknown): value is ArrayLike<number> {
  // 只认"真的数值容器"：任意带 length 的对象（如 `{ length: 12 }`）读出来全是
  // undefined，写进 `Float64Array` 会变成 NaN——那比整表跳过更糟（看起来有值）。
  if (Array.isArray(value)) return true
  if (!ArrayBuffer.isView(value) || value instanceof DataView) return false
  // BigInt 端的 TypedArray 元素不是 number：按数值表解释会抛 TypeError。
  return !(value instanceof BigInt64Array) && !(value instanceof BigUint64Array)
}

/**
 * 一张端力表的结构自洽性；不可信时返回可读原因。
 *
 * 这里**不抛异常**：结果层要能带着原因继续（`missing`），而不是把一张外部缓存的
 * 坏表变成 TypeError。长度错位的 `bases/types` 最危险——它会把 A 单元的口径
 * 标到 B 单元上，所以整张表都不能用。
 */
function describeEndForceSourceProblem(
  field: string,
  table: ElementLocalEndForces,
): string | undefined {
  const raw = table as unknown as RawEndForceTable
  const { values, offsets, elementIds } = raw
  // 口径/类型必须是**数组**（旧缓存/第三方结果可能根本没有这两个字段）；
  // 先收窄成数组，后面才能按 elementIds 的下标逐个读。
  const bases = Array.isArray(raw.bases) ? raw.bases : undefined
  const types = Array.isArray(raw.types) ? raw.types : undefined
  if (!isNumberArrayLike(values) || !isNumberArrayLike(offsets) || !isNumberArrayLike(elementIds)) {
    return `${field} 的 values / offsets / elementIds 缺失或不是数值数组：无法解读端力表`
  }
  const elementCount = elementIds.length
  if (offsets.length !== elementCount + 1) {
    return (
      `${field} 的端力偏移长度 ${offsets.length} 与单元数 ${elementCount} 不符` +
      '（CSR 偏移长度必须是「单元数 + 1」）'
    )
  }
  if (bases === undefined || bases.length !== elementCount) {
    return (
      `${field} 的 bases 长度 ${String(bases?.length)} 与 elementIds 长度 ${elementCount} 不符` +
      "（每个单元必须恰好有一个口径标记（'local' / 'global'））"
    )
  }
  if (types === undefined || types.length !== elementCount) {
    return (
      `${field} 的 types 长度 ${String(types?.length)} 与 elementIds 长度 ${elementCount} 不符` +
      '（每个单元必须恰好有一个类型标记）'
    )
  }
  if (offsets[0] !== 0) {
    return `${field} 的端力偏移首元素为 ${String(offsets[0])}，应恒为 0`
  }
  for (let index = 0; index < elementCount; index++) {
    const basis: unknown = bases[index]
    if (basis !== 'local' && basis !== 'global') {
      return (
        `${field} 的 bases[${index}] = ${String(basis)} 非法：只允许 'local' / 'global'`
      )
    }
    const type: unknown = types[index]
    if (typeof type !== 'string' || type.length === 0) {
      return `${field} 的 types[${index}] 不是非空字符串（实际 ${String(type)}）`
    }
    const start = offsets[index]!
    const end = offsets[index + 1]!
    if (start > end) {
      return (
        `${field} 的端力偏移在单元 ${String(elementIds[index])} 处不单调` +
        `（${start} > ${end}）`
      )
    }
    if (end > values.length) {
      return (
        `${field} 的端力在单元 ${String(elementIds[index])} 处越界` +
        `（偏移 ${end} 超过端力数组长度 ${values.length}）`
      )
    }
  }
  if (offsets[elementCount] !== values.length) {
    return (
      `${field} 的端力数组长度 ${values.length} 与偏移末元素 ` +
      `${String(offsets[elementCount])} 不符`
    )
  }
  return undefined
}

/**
 * 模态参与系数（内核 `solveModal().participation` 的镜像）。
 *
 * ## 为什么必须由求解器给，而不是本层自己算
 *
 * `Γ = φᵀMr` 需要**质量矩阵** `M`；本层只有振型与频率，没有 M。用"质量参与
 * 系数 = 单位阵"之类的近似去凑，得到的 truncation 判据会静默错——而它决定的
 * 恰恰是"结果够不够"，错了不会报错，只会让答案偏小。
 *
 * ## 布局与不变量（均由内核保证）
 *
 *  - `factors` / `effectiveMass` / `cumulativeRatios` 都按 **`[mode][dir]` 展平**，
 *    长度 = `numModes × numDirs`；`dir: 0=X, 1=Y, 2=Z`；
 *  - `cumulativeRatio` / `totalMass` 长度 = 3（逐方向）；
 *  - `cumulativeRatios[k*3+d]` = **前 k+1 阶**在方向 d 上的累计质量参与比；
 *  - `effectiveMass[k*3+d] = (Γ_k^d)²`（质量归一化下），故 `Σ_k m_eff = totalMass`
 *    （内核实测守恒到 2.2e-16）；
 *  - ⚠️ **振型整体符号任意**：`Γ` 会随内核给的符号变号，因此组合只能用 `Γ²`
 *    或"带符号 q 的双线性型"（`q_j q_k` 对单阶变号不变）。任何把 `Γ` 线性相加
 *    的写法都会给出随符号跳变的结果。
 */
export interface ModalParticipation {
  /** 每阶每方向参与系数 `Γ`，展平 `[mode][dir]`。 */
  readonly factors: Float64Array
  /** 每阶每方向有效模态质量 `Γ²`（kg），布局同上。 */
  readonly effectiveMass: Float64Array
  /** 各方向累计质量参与比（长度 3，当前返回阶数下的最终值）。 */
  readonly cumulativeRatio: Float64Array
  /** **逐阶**累计质量参与比 `[mode][dir]`，用于判断"取多少阶够"。 */
  readonly cumulativeRatios: Float64Array
  /** 各方向总质量（kg，长度 3）。 */
  readonly totalMass: Float64Array
  /** 返回的模态阶数（可能小于请求值：内核只返回 `rank(M)` 阶）。 */
  readonly numModes: number
  /** 方向数（恒为 3：X / Y / Z）。 */
  readonly numDirs: number
}

/**
 * 模态分析结果。
 *
 * 频率与特征值、振型**同源同序**（第 k 阶一一对应，按特征值升序）。
 * 振型长度 = 模型总自由度数（`sum(nodes × dofs)`；被约束自由度为 0），
 * 每个振型已按质量归一化（`φᵀMφ = 1`，内核约定）。
 *
 * 这些是**结果**，不进文档、不参与 `inputHash`（与位移/反力一样按 provenance 绑定）。
 */
export interface ModalOutcome {
  /** 固有频率（Hz），升序。 */
  readonly frequencies: readonly number[]
  /** 特征值 `λ = ω²`（rad²/s²），与 {@link frequencies} 一一对应。 */
  readonly eigenvalues: readonly number[]
  /** 每阶振型（长度 = 总自由度数）。 */
  readonly modes: readonly Float64Array[]
  /**
   * 质量参与系数（各方向 `ratios` 与模态一一对应）。
   *
   * `ratios[k]` = 第 k 阶在 `direction` 方向的有效模态质量 ÷ 该方向总质量
   * （由 {@link participation} 归一化而来）。缺省 = 求解器没有给出，不是"全为 0"。
   *
   * 判"多少阶够"请用 {@link participation}.cumulativeRatios（它已经把前缀和算好），
   * 不要在这个数组上再累加——两处各算一遍必然漂移。
   */
  readonly massParticipation?: readonly {
    readonly direction: 0 | 1 | 2
    readonly ratios: readonly number[]
  }[]
  /**
   * 参与系数原始数据（反应谱需要 `Γ` 与逐阶累计参与比）。
   *
   * 缺省 = 求解器没有导出（旧内核 / 替身模块）。反应谱分析**必须**有它：
   * 没有 `Γ` 就无法把谱值换成模态响应，本层不会用近似值顶替。
   */
  readonly participation?: ModalParticipation
  /**
   * **被内核零刚度自动约束的全局自由度编号**（P4.1 纯板 / 纯膜）。
   *
   * 与 {@link CaseResult.autoConstrained} 同一口径。模态里这些自由度不进入
   * 特征值问题，其上的集中质量随自由度一起消去（零刚度 + 有质量 = 无限频率
   * 方向，本来就不应参与有限模态）。
   *
   * 缺省 = 没有自动约束或求解器没有导出；适配层只在非空时写这个字段。
   */
  readonly autoConstrained?: readonly number[]
  /**
   * **倾斜纯板 / 纯膜的自动结点局部基**（P4.2；与 {@link CaseResult.autoLocalAxes}
   * 同一口径）。
   *
   * 模态求解在局部基下进行、振型在返回前旋回全局；频率与水平参照一致（内核保证）。
   * 缺省 = 没有倾斜纯板 / 纯膜，或求解器没有导出该字段（旧产物）。
   */
  readonly autoLocalAxes?: readonly AutoLocalAxis[]
  /** 是否收敛。 */
  readonly converged: boolean
}

/**
 * 反应谱的**正幅值**端力表（ADR-0075）。
 *
 * 字段与 {@link ElementLocalEndForces} 同形（CSR `offsets` / `elementIds`，
 * 逐段 `bases` / `types`），但类型独立：`values` 是模态组合后的**幅值**，
 * 不能当作带符号的静力端力参与普通叠加。缺省 = 没有该结果（原因见
 * {@link SpectrumAmplitude.omissions}），**不是**端力为零。
 */
export interface SpectrumAmplitudeEndForces {
  /** 端力幅值按单元顺序拼接；第 `i` 段 = `values[offsets[i]..offsets[i+1])`。 */
  readonly values: Float64Array
  /** CSR 偏移，长度 = 单元数 + 1，首元素恒为 0、末元素 = `values.length`。 */
  readonly offsets: Uint32Array
  /** 第 `i` 段对应的单元 id（顺序与求解器模型中的单元顺序一致）。 */
  readonly elementIds: Uint32Array
  /** 每个单元的端力口径；长度 = `elementIds.length`。 */
  readonly bases: readonly ElementEndForceBasis[]
  /** 每个单元的单元类型；长度 = `elementIds.length`。 */
  readonly types: readonly string[]
}

/**
 * 反应谱幅值结果里**显式未提供**的一项（ADR-0075）。
 *
 * `quantity` 是稳定量名：`end-forces`（端力幅值）/ `reactions`（支座反力幅值）。
 * 缺省不是零：调用方必须展示这里的原因，不能补空数组或零向量。
 */
export interface SpectrumAmplitudeOmission {
  readonly quantity: 'end-forces' | 'reactions'
  readonly reason: string
  /** 某类单元无法恢复时给出单元 id；整量缺失时省略。 */
  readonly elementId?: number
  /** 某类单元无法恢复时给出单元类型；整量缺失时省略。 */
  readonly type?: string
}

/**
 * 反应谱的逐方向 / 多方向合成**正幅值**结果（端力 + 支座反力）。
 *
 * `omissions` 为空数组表示内核把这两类幅值都完整给出；空量（缺 `endForces`
 * 或 `reactions`）必须由 `omissions` 说明原因。`reactionDofs` 是有效反力自由度；
 * `omittedReactionDofs` 中的自由度在反力表里为 0，但**不代表反力为 0**。
 */
export interface SpectrumAmplitude {
  /** 正幅值端力表；缺省 = 未提供（原因见 {@link omissions}）。 */
  readonly endForces?: SpectrumAmplitudeEndForces
  /** 正幅值支座反力（长度 = 总自由度数；只有 {@link reactionDofs} 有效）。 */
  readonly reactions?: Float64Array
  /** 反力有效自由度；缺省 = 整数组按模型自由度解释。 */
  readonly reactionDofs?: Uint32Array
  /** 未恢复的支座反力自由度（如弹簧支座）；表中 0 不代表反力为 0。 */
  readonly omittedReactionDofs?: Uint32Array
  /** 未提供的量及原因；空数组 = 完整。 */
  readonly omissions: readonly SpectrumAmplitudeOmission[]
}

/**
 * 由内核恢复的**未缩放**逐模端力 / 支座反力（ADR-0075）。
 *
 * 内核只给 `K_t(u_ref)·φ_j`（以及约束反力）；本模块按 `q_j = Γ_j·S_a/ω²`
 * 缩放后再做 SRSS / CQC / ABS 模态组合与方向组合。`endForces[j]` 是第 j 阶的
 * 未缩放端力表（CSR 布局与静力结果同口径）；`reactions[j]` 是第 j 阶的未缩放
 * 反力（长度 = 总自由度数）。**不做谱组合**是内核与该输入契约的边界。
 */
export interface SpectrumModeForces {
  /** 逐模未缩放端力表；长度不足 `modesUsed` 表示覆盖不完整。缺省 = 未提供。 */
  readonly endForces?: readonly ElementLocalEndForces[]
  /** 逐模未缩放支座反力；长度不足 `modesUsed` 表示覆盖不完整。缺省 = 未提供。 */
  readonly reactions?: readonly Float64Array[]
  readonly reactionDofs?: Uint32Array
  readonly omittedReactionDofs?: Uint32Array
  /** 内核显式报告的缺项原因（适配层原样传入；缺省 = 没有额外说明）。 */
  readonly omissions?: readonly SpectrumAmplitudeOmission[]
}

/**
 * 单个方向的反应谱组合结果。
 *
 * 都是**位移量纲**（m）：模态响应经 `q_j = Γ_j·S_a(T_j)/ω_j²` 换算过，
 * 逐自由度响应是 `φ_j[i]·q_j` 的模态组合。
 *
 * ⚠️ 组合结果都是**幅值（非负）**：振型整体符号任意，而 SRSS / CQC / ABS
 * 都对单阶变号不变（平方或双线性型），所以这里给不出"正负号"。需要方向性时
 * 由调用方另行约定（本平台不做符号恢复）。
 */
export interface SpectrumDirectionOutcome {
  /** 激励方向：0 = X，1 = Y，2 = Z。 */
  readonly dir: 0 | 1 | 2
  /** 该方向在多方向合成里使用的系数（用户给；缺省 1）。 */
  readonly factor: number
  /** 该方向实际用到的模态阶数（= 全局 `modesUsed`）。 */
  readonly modesUsed: number
  /** 用 `modesUsed` 阶时该方向的累计质量参与比。 */
  readonly massRatio: number
  /**
   * 所用谱点在**谱的原口径**（`kind`）下的最大值。
   *
   * 它是"这条谱在结构周期段上有多猛"的核对用数字，不是响应；响应见
   * {@link combos} / {@link combinedScalar}。
   */
  readonly spectrumMax: number
  /**
   * 逐模态标量响应 `q_j = Γ_j·S_a(T_j)/ω_j²`（位移量纲，带符号），升序模态。
   *
   * 带符号是为了让 CQC 的双线性型 `q_j q_k` 有意义；单独看某一阶时其符号
   * 没有物理含义（振型整体符号任意）。
   */
  readonly modalResponses: readonly number[]
  /**
   * 对 {@link modalResponses} 按所选方法组合出的**标量** `R`。
   *
   * 口径按任务约定：`SRSS = √Σq_j²`、`CQC = √ΣΣρ_jk q_j q_k`、`ABS = Σ|q_j|`。
   * 注意它是"模态广义响应的组合"，不是某个自由度的位移（广义坐标无权直接
   * 对应某个物理分量）；逐自由度位移见 {@link combos}。
   */
  readonly combinedScalar: number
  /**
   * 逐自由度组合响应（长度 = 模型总自由度数，位移量纲，非负）。
   *
   * 第 i 个分量 = 把各阶的 `φ_j[i]·q_j` 按所选方法组合。这就是"结构在这条谱
   * 下的峰值位移幅值"，可直接与静力位移比较量级。
   */
  readonly combos: Float64Array
  /** `combos` 的最大绝对值（m）。 */
  readonly maxDisplacement: number
  /**
   * 该方向的**正幅值**端力 / 反力（ADR-0075）。
   *
   * 缺少逐模力/反力能力或覆盖不完整时，对应字段缺省且 `omissions` 给出原因；
   * 不能把缺省当成零。位移幅值始终在 {@link combos}。
   */
  readonly amplitude: SpectrumAmplitude
}

/**
 * 反应谱分析结果（`analysisType: 'response-spectrum'`）。
 *
 * ## 做了什么 / 没做什么
 *
 * 本平台只做**模态组合**：谱是用户/规范插件给的**数据**，平台不认识"特征周期"
 * "地震影响系数最大值"这类条文参数。因此结果的可比性来自输入端——想复现某规范的
 * 谱，就给出该规范谱的数据点列。
 *
 * ## 与模态 / 静力的关系
 *
 * 反应谱分析在一次求解里做两步：先解特征值（与 `modal` 同一内核入口），再按
 * 谱在**每个方向**上把模态响应组合起来。它本身不是荷载工况（不按荷载乘系数
 * 求解），但 ADR-0075 起 RSA 结果可以作为 `linear-add` 组合的来源，形成逐分量
 * `min = S − R`、`max = S + R` 的双值包络；其它组合 kind 引用 RSA 显式拒绝。
 *
 * ## 输出为什么都是幅值
 *
 * 峰值响应没有符号：振型整体符号任意（内核不固定），SRSS/CQC/ABS 都对单阶
 * 变号不变。给出带符号的结果会让人误以为那是"方向"。
 */
export interface SpectrumOutcome {
  /** 使用的组合方法（原样回写，便于结果自解释）。 */
  readonly method: 'SRSS' | 'CQC' | 'ABS'
  /** CQC 实际使用的模态阻尼比（其它方法下只是回写配置，不参与计算）。 */
  readonly dampingRatio: number
  /** 实际使用的模态阶数（所有已分析方向共用同一批模态）。 */
  readonly modesUsed: number
  /**
   * 用 `modesUsed` 阶时**三个方向**的累计质量参与比（长度恒为 3，X/Y/Z）。
   *
   * 即使只分析了部分方向也照给：知道"用这批模态时 Y 方向的参与比是多少"
   * 对判断截断是否合理有用。目标是 `targetMassRatio`。
   */
  readonly massRatioByDir: readonly number[]
  /** 目标的累计质量参与比（缺省 0.9；显式值原样回写）。 */
  readonly targetMassRatio: number
  /** 所用模态的周期范围（s）。 */
  readonly periodRange: { readonly min: number; readonly max: number }
  /** 每个被分析方向的结果，按 `directions` 的原顺序。 */
  readonly byDirection: readonly SpectrumDirectionOutcome[]
  /**
   * 多方向合成后的逐自由度位移响应（长度 = 模型总自由度数，m）。
   *
   * `combined[i] = Σ_d factor_d · combos_d[i]`——**系数由用户给**，平台不内置
   * 任何规范组合（1.0X+0.3Y+0.3Z 之类）。只有一个方向且未给系数时，
   * 它就等于该方向的 {@link SpectrumDirectionOutcome.combos}。
   *
   * 方向系数必须非负（ADR-0075），因此 `combined` 也是**幅值**；负系数在输入
   * 校验与 `computeSpectrumResponse` 入口都会显式拒绝，不再按有符号叠加。
   */
  readonly combined: Float64Array
  /** 每个方向使用的合成系数（原样回写，便于计算书引用）。 */
  readonly directionalFactors: readonly { readonly dir: 0 | 1 | 2; readonly factor: number }[]
  /** 非致命警告（累计参与比未达目标、谱未覆盖某周期、多方向缺系数等）。 */
  readonly warnings: readonly string[]
  /**
   * 多方向合成后的**正幅值**端力 / 反力（ADR-0075）。
   *
   * `endForces` / `reactions` 使用与位移相同的方向系数逐分量叠加；任一方向
   * 缺少该量时整量省略并进入 `omissions`，不按 0 补。
   */
  readonly amplitude: SpectrumAmplitude
}

/** 包络结果里未形成的某个响应量及原因（ADR-0075）。 */
export interface EnvelopeOmission {
  readonly quantity: 'displacements' | 'reactions' | 'end-forces'
  readonly reason: string
  /** 导致该量缺失的工况名（如缺逐模力的 RSA 来源）。 */
  readonly source?: string
}

/**
 * 含 RSA 来源的 `linear-add` 组合结果：逐分量 `min = S − R`、`max = S + R`（ADR-0075）。
 *
 * `min` / `max` / `governing` 是**平铺**的 {@link CaseResult} 形状（不是再套一层
 * 结果类型）。`governing` 对每个分量取绝对值较大的一支，绝对值相等时取 `max`；
 * 它只供显示 / 变形 / 内力图使用，不代表某个真实时刻。
 *
 * 判别键 `kind: 'envelope'` 让它与普通（静力-only）组合的 `CaseResult` 区分开。
 */
export interface EnvelopeCaseResult {
  readonly kind: 'envelope'
  readonly min: CaseResult
  readonly max: CaseResult
  readonly governing: CaseResult
  /** 组合的分项来源（按 factors 顺序）；静态 / 反应谱分别标明。 */
  readonly sources: readonly {
    readonly name: string
    readonly factor: number
    readonly kind: 'static' | 'response-spectrum'
  }[]
  /** 未形成的分量及原因；空数组 = 各参与量都形成了包络。 */
  readonly omissions: readonly EnvelopeOmission[]
}

/**
 * 线性特征值屈曲结果。
 *
 * `factors[k]` 是第 k 阶屈曲因子：临界荷载 = 因子 × **参考工况**荷载。
 * 参考工况由求解器按 `SolveOptions.caseName`（或模型里唯一的工况）确定；
 * 多工况又没指定参考工况时必须显式失败，不能挑一个算。
 */
export interface BucklingOutcome {
  /** 屈曲因子（升序，只含正值）。 */
  readonly factors: readonly number[]
  /** 屈曲模态（长度 = 总自由度数；被约束自由度为 0）。 */
  readonly modes: readonly Float64Array[]
}

/**
 * 时程分析结果。
 *
 * 按**时间步**给出全局位移（及速度 / 加速度）历史，并附带一份逐自由度的
 * 峰值摘要。历史数组很大（步数 × 总自由度），只适合程序化后处理；
 * **工具表 / 界面摘要必须只读 {@link peak}**，不能把整条历史塞进上下文
 * （几万个数既读不出结论，也会挤掉真正有用的信息）。
 *
 * 历史是**结果**，不进文档、不参与 `inputHash`（与位移/反力一样按 provenance 绑定）。
 */
export interface TimeHistoryOutcome {
  /** 时间步长（s）。 */
  readonly dt: number
  /** 步数；历史长度 = `steps + 1`（含 t = 0）。 */
  readonly steps: number
  /** 每个时间点的时刻（s，升序，首项为 0）。 */
  readonly times: readonly number[]
  /**
   * 每个时间点的**全局位移**，`displacements[s].length = 模型总自由度数`。
   *
   * 被约束自由度的值恒为 0（全局数组按自由度扁平排列，与静力结果一致）。
   */
  readonly displacements: readonly Float64Array[]
  /** 每个时间点的全局速度；求解器不导出时缺省（缺省 ≠ 全为 0）。 */
  readonly velocities?: readonly Float64Array[]
  /** 每个时间点的全局加速度；求解器不导出时缺省。 */
  readonly accelerations?: readonly Float64Array[]
  /**
   * 能量摘要。
   *
   * ⚠️ 当前**不提供**：femrs 内核只导出每一步的**总**能量
   * （½u̇ᵀMu̇ + ½uᵀKu），既不拆分动能 / 应变能，也没有 Rayleigh 阻尼的耗散项；
   * JS 侧也没有 M / K 矩阵可自行拆分。编一组"看起来像"的拆分违反
   * "缺省 = 求解器没有给出，不是 0"的原则——宁可缺省。
   */
  readonly energy?: { kinetic: number; strain: number; damping: number }
  /**
   * 各自由度的**峰值位移**与出现时刻（工具摘要用）。
   *
   * 逐自由度取位移历史中**绝对值最大**的那一步；`value` 是**带符号**的位移值
   * （不是绝对值），`time` 是该步的时刻。被约束自由度恒为 `value = 0, time = 0`。
   *
   * 顺序按自由度序号升序（`dof = 0 … 总自由度数 − 1`），与
   * {@link displacements} 的分量排列一一对应；分量的物理含义（平动 / 转动）
   * 取决于模型的每结点自由度数与结点顺序。
   */
  readonly peak: readonly { dof: number; value: number; time: number }[]
  /**
   * 本次时程**实际参与的地面运动**（ADR-0026 §②）；缺省 = 没有地面运动。
   *
   * 界面需要知道"这条时程结果里地面运动是否生效、激励的是哪个方向、什么波形"——
   * 只看位移历史分不出"地面运动"与"等效结点力"两种输入。
   * 缺省不是"参与了但为 0"，而是根本没有设置地面运动（结果与引入该特性前一致）。
   */
  readonly groundMotion?: {
    /** 激励方向（IR 的 UX/UY/UZ）。 */
    readonly dof: 'UX' | 'UY' | 'UZ'
    /** 波形类型。 */
    readonly kind: 'const' | 'linear' | 'trig' | 'table'
    /** 表格点数（仅 `kind: 'table'`；其余波形缺省）。 */
    readonly pointCount?: number
  }
}

/**
 * 一个**已收敛**的非线性荷载增量步快照。
 *
 * 来自内核 `NonlinearResult::step_history`（只含成功收敛步；折半失败试探步不
 * 在其中）。`displacements` 是**总自由度**位移向量，行宽与最终结果相同。
 */
export interface NonlinearStepSnapshot {
  /** 该步收敛后的荷载因子 λ。 */
  readonly loadFactor: number
  /** 该步收敛后的总自由度位移（长度 = 模型总自由度数）。 */
  readonly displacements: Float64Array
  /** 该步的 Newton 迭代次数（与 `stepIterations[i]` 同值）。 */
  readonly iterations: number
}

/**
 * 几何非线性静力结果（`analysisType: 'nonlinear-static'`）。
 *
 * 非线性求解是**加载路径**问题：结果对应的是"参考荷载从 0 按 λ 加载到 1"的
 * 终态，而不是一次线性叠加。因此它**不按工况叠加**：`cases` 里只放一条
 * （参考工况），组合与叠加原理在这里不成立。
 *
 * 位移的物理含义：**最终构形**下的全局位移（`loadFactor = 1` 时就是完整荷载下的解）。
 * ⚠️ 转动自由度是**旋转向量**（弧度，不是小角度线性化量），大转动下可达 O(1)；
 * 共旋单元还有"向支座方向内缩"的轴向位移——这两点由内核约定，不是本适配层自创。
 *
 * 收敛标记 `converged === false` 时结果**仍然返回**（有位移与残差可供诊断），
 * 但调用方不得把它当成有效解：工作台 `run()` 会因此抛错，工具表如实返回标记。
 */
export interface NonlinearOutcome {
  /**
   * **实际完成**的载荷增量步数（= 内核 `steps`）。
   *
   * 正常情况下等于请求的 `loadSteps`；内核发生载荷增量折半重试时会**更多**。
   * 与 {@link stepIterations} / {@link residualHistory} 的条数一一对应。
   *
   * ⚠️ **续算链的步**是一个例外：内核的阶段入口（`solve_staged_nonlinear`，P4）
   * 只给"该阶段迭代总次数"，不逐步导出。那种结果里本字段是**请求**的增量步数，
   * 而下面两个诊断数组为空（见 {@link stepIterations}）。
   */
  readonly loadSteps: number
  /** Newton 迭代总次数（所有增量步之和）。 */
  readonly iterations: number
  /** 是否收敛到 `loadFactor = 1`。 */
  readonly converged: boolean
  /**
   * 最终达到的载荷因子。
   *
   * 力控制下收敛时恒为 1（内核约定：不足 1 时求解器先报错）；
   * 出现其它值说明结果来自不收敛的替身/异常路径，应结合 `converged` 判断。
   */
  readonly loadFactor: number
  /**
   * 每个增量步的**相对残差序列** `‖R‖/‖λF‖`（长度 = `loadSteps`）。
   *
   * 第 i 个序列的长度 = `stepIterations[i] + 1`：首项是该步加载后的初始残差，
   * 末项是最后一次迭代开始时的残差（残差判据触发时即收敛残差）。
   * 它是**诊断**数据：`Math.log10` 相邻两项之差就是每步的下降量级。
   *
   * ⚠️ **空数组 = 未知**（续算链的步，见 {@link loadSteps}），不是"每步零个残差"。
   * 消费方应把它当"求解器没提供逐步诊断"，不要当成收敛质量结论。
   */
  readonly residualHistory: readonly (readonly number[])[]
  /**
   * 每个增量步的 Newton 迭代次数（长度 = {@link loadSteps}）。
   *
   * ⚠️ 续算链的步里为空：内核阶段入口只给该阶段**总**迭代数
   * （在 {@link iterations}），不给逐步分布。空 = 未知，不是"迭代 0 次"。
   */
  readonly stepIterations: readonly number[]
  /** 最终构型的位移；载荷因子达到 1 时就是完整荷载下的解。 */
  readonly displacements: Float64Array
  /**
   * **逐荷载增量步的总位移路径**（按求解顺序；只含成功收敛步）。
   *
   * 缺省 = 当前内核 / 后端没有导出逐步位移（旧产物、续算链的阶段入口等）；
   * 此时界面只能显示最终构形，不能根据 `loadSteps` 伪造多步。提供时每步
   * 都带该步的荷载因子、总位移与迭代数，界面可逐荷载步查看变形。
   *
   * 与 {@link loadSteps} 的关系：正常一次性求解时长度一致；折半重试会令
   * 成功步数多于请求值，仍以本数组为准。
   */
  readonly stepHistory?: readonly NonlinearStepSnapshot[]
  /** 支座反力；求解器不导出时缺省（缺省 ≠ 全为 0）。 */
  readonly reactions?: Float64Array
  /**
   * 每个增量步收敛后的**切线刚度负主元数**（长度 = {@link loadSteps}）。
   *
   * 对每个收敛构型做 `LDLᵀ` 分解、统计 `D` 的负元素个数，即切线刚度的
   * 负特征值个数（口径抄自 femrs 内核 `NonlinearResult::negative_pivots`）：
   *
   *  - 全 `0`：加载全程稳定；
   *  - 由 `0` 变为 `≥ 1`：路径跨过了极限点/失稳；
   *  - 跳支步可能只在某一个步点上非零（求解器一步跨过了整个不稳定区间）。
   *
   * 从 `0` 变 `≥ 1` 的步号（下标 + 1）就是失稳发生的增量步。它是**诊断**数据，
   * 用来定位"哪一步开始失稳"，不能单独用来判定结果可用性——那要看
   * {@link snapThroughSuspected} 与 {@link instabilityDetected}。
   *
   * **缺省 = 求解器没有提供稳定性诊断**（旧内核 / 替身模块），**不是**"全程稳定"。
   */
  readonly negativePivots?: readonly number[]
  /**
   * 加载过程中**负主元数增加过** → 跨过了切线刚度奇异点（极限点/失稳）。
   *
   * 载荷控制与位移控制都会置位；它本身**不区分**"结果是否落在跳跃后的分支"
   * （那看 {@link snapThroughSuspected}）。
   *
   * **缺省 = 未知**（旧内核不提供稳定性诊断），不是 `false`、更不能当成"稳定"。
   */
  readonly instabilityDetected?: boolean
  /**
   * **疑似跳支**：结果可能落在跳跃后的平衡分支上。
   *
   * 载荷控制下给定荷载超过结构极限荷载时，主平衡路径上不存在解；Newton 可能
   * 静默收敛到**跳跃后**的另一条分支并返回 `converged === true`。此时本字段为
   * `true`，结果**不是**该荷载下的静力设计结果：
   *
   *  1. **不得**把位移 / 内力 / 应力当作有效的静力设计结果（不出云图、
   *     不用于配筋、不进计算书）；
   *  2. 必须明确提示用户"结果落在跳跃后的分支"，并建议改用位移控制 / 弧长法
   *     复核，或先做屈曲分析确认临界荷载、减小荷载后重算；
   *  3. 工作台 `run()` 对 `true` 直接抛错，不缓存、不发 `result-changed`。
   *
   * 位移控制下路径连续、没有换支，因此只有"位移增量突跳"才会置位。
   *
   * **缺省 = 未知**（旧内核不提供稳定性诊断）。未知时必须显式提示"无法确认
   * 结果是否落在跳跃后分支"，**不得**静默当成安全。
   */
  readonly snapThroughSuspected?: boolean
  /**
   * 内核给出的人读稳定性警告（首次失稳步号等）；`undefined` = 内核没有给。
   *
   * 它是**补充说明**，不能替代上面三个机器可读标志——调用方必须先按
   * `snapThroughSuspected` / `instabilityDetected` 做判定，再决定是否把这段
   * 文案展示给用户。缺省不代表"没有失稳"，只代表"内核没写文案"。
   */
  readonly instabilityWarning?: string
}

/**
 * P-Δ（二阶）分析结果（`analysisType: 'p-delta'`）。
 *
 * P-Δ 的力学假定是**线性单元 + 几何刚度 `K_g` 迭代**（平衡写在未变形构形上），
 * 与 `nonlinear-static`（共旋单元 + Newton，平衡写在变形后构形上）是两条路径，
 * 不能互相替代。位移 / 反力 / 端力与线性静力**同口径**（端力是 frame3d 的
 * 局部 12 元组），只是端力里多了 `K_g·u` 的二阶项。
 *
 * 它和几何非线性一样是"一次加载到参考荷载"的结果，**不按工况组合叠加**：
 * `cases` 里只放一条参考工况（与 `nonlinear-static` 一致）。
 *
 * `converged === false` 时结果**仍然返回**（位移与迭代史有诊断价值），
 * 由编排层决定是否当作失败（工作台 `run()` 会抛错）。
 */
export interface PDeltaOutcome {
  /** 实际执行的几何刚度回代轮数（线性解是第 0 轮起点）。 */
  readonly iterations: number
  /** 是否收敛（自由自由度位移的相对变化小于容差）。 */
  readonly converged: boolean
  /**
   * 接近临界荷载：位移放大异常大或迭代不收敛。
   *
   * 为 `true` 时结果**不可作为设计依据**：P-Δ 的迭代在 `P/P_cr → 1` 时必然恶化，
   * 越过临界值后切线刚度不再正定，迭代格式失去意义。必须对同一工况做屈曲分析
   * 确认临界荷载，或降低轴压后重算。
   */
  readonly nearCritical: boolean
  /**
   * 每轮迭代的位移相对变化 `‖u_k − u_{k−1}‖/‖u_k‖`（诊断，长度 = {@link iterations}）。
   *
   * 第 1 项天然可以很大（那是相对线性解的一次 P-Δ 修正，量级 ≈ `P/P_cr`），
   * **收敛性看最后一项**。整条历史只适合程序化诊断，工具摘要只给末 3 个。
   */
  readonly iterationHistory?: readonly number[]
}

/**
 * 弧长法结果（`analysisType: 'arc-length'`）。
 *
 * 弧长法把载荷因子 λ 也当未知量、用球面弧长约束补一个方程，因此结果是
 * **一整条平衡路径**而不是"某个荷载下的终态"：λ 可以下降甚至反号，能连续
 * 跟踪极限点、下降段与二次上升段（不会像力控制那样跳到远分支）。
 *
 * ## 与 `nonlinear-static` 的形状差异（不是同一个契约换字段）
 *
 * - `nonlinear-static`：力控制，必须走到 λ=1；结果是一个**终态**（`displacements`）。
 * - `arc-length`：没有目标 λ；结果是一条路径（{@link path}），末态只是路径的
 *   最后一点（{@link finalDisplacements}），**不对应设计荷载**。
 *
 * ## 整条路径不进摘要
 *
 * `path` 的长度 = `steps + 1`（含 λ=0 的初始点），每条 2 个数；真正的位移路径是
 * `(steps+1) × ndof`，几万到几十万个数，只适合程序化后处理。工具的 `struct.run`
 * 摘要只给步骤数、极限点与末态（见 `bio-plugin-struct-tools`），不吐整条路径。
 */
export interface ArcLengthOutcome {
  /**
   * 成功完成的增量步数（= 路径点数 − 1）。
   *
   * 它是**实际完成**的步数，不一定等于请求的 `maxSteps`：某步折半重试仍不收敛时
   * 内核提前结束并置 `converged = false`；此时已收敛的路径**仍然有效**
   * （这正是弧长法的价值——路径可以停在半路，而不是整份结果作废）。
   */
  readonly steps: number
  /**
   * 是否完成了请求的 `maxSteps` 步。
   *
   * ⚠️ **不是**"收敛到 λ=1"：弧长法没有目标载荷因子。`false` 只表示某步重试后
   * 仍未收敛而提前结束；已走过的路径依然有效。编排层把 `false` 当失败
   * （末态不完整、无法作为设计依据），工具层如实报告标记。
   */
  readonly converged: boolean
  /**
   * 每个路径点：载荷因子与位移范数（`‖u‖`，整条自由度向量）。
   *
   * 首点恒为 `{ loadFactor: 0, displacementNorm: 0 }`（未变形状态）。
   * 越过极限点后 `loadFactor` 会下降/反号——这是"没有换支"的直接证据。
   * 这是**摘要用**的投影，完整位移路径在求解器内部（不跨层传输）。
   */
  readonly path: readonly { readonly loadFactor: number; readonly displacementNorm: number }[]
  /**
   * **末态**位移（长度 = 总自由度数）。
   *
   * 它对应路径的**最后一个**路径点，通常**不是** λ=1 的静力解：可能落在峰后段、
   * 也可能还远未加载到设计荷载。供应力 / 验算使用时必须同时看
   * {@link limitPointDetected} 与末态载荷因子。
   */
  readonly finalDisplacements: Float64Array
  /**
   * **末态**支座反力（长度 = 总自由度数，仅被约束自由度非零）。
   *
   * 同上：它属于末态路径点，不是"设计荷载下的反力"。
   */
  readonly finalReactions?: Float64Array
  /**
   * 是否检测到**载荷极限点**（路径上 λ 出现局部极大）。
   *
   * `true` 表示路径已经跨过极限点（或至少进入了它的邻域），此后结构处于
   * 峰后/软化段。`false` **不**证明结构没有极限点——可能只是 `maxSteps`
   * 不够、路径还没走到。
   */
  readonly limitPointDetected?: boolean
  /**
   * 极限点位置（**首个**局部极大的载荷因子与位移范数）。
   *
   * 载荷极限点的意义：λ 的局部极大值就是"该加载方向下的极限荷载系数"
   * （极限荷载 = `limitPoint.loadFactor × 参考荷载`）。`limitPointDetected`
   * 为 `true` 时给出，否则缺省——缺省 = "没有检测到"，不是"极限点为零"。
   */
  readonly limitPoint?: {
    readonly loadFactor: number
    readonly displacementNorm: number
  }
}

/**
 * 单个工况的求解结果（**按工况类型判别**，ADR-0024 §1）。
 *
 * ## 为什么必须是判别联合，而不是"`cases` 只装静力、其余挂顶层字段"
 *
 * 旧形状（P1 之前）把"模态 / 屈曲 / 时程 / 反应谱"放在 `SolveResult` 的**顶层**
 * 字段上。那正是模型级分析类型的产物：一个模型只能有一种分析，所以顶层只要
 * 一个 `modal` / 一个 `buckling` 就够了。v4 允许同一模型里模态与静力共存，
 * 顶层单值字段已经无法表达"这三条工况各自是什么结果"——把它保留下来，
 * 第二个模态工况的结果就只能覆盖第一个，而调用方看不出来。
 *
 * 因此每个工况名对应**一个** {@link CaseOutcome}，靠 `kind` 判别。
 */
export type CaseOutcome =
  | { readonly kind: 'static'; readonly result: CaseResult }
  | { readonly kind: 'modal'; readonly modal: ModalOutcome }
  | { readonly kind: 'buckling'; readonly buckling: BucklingOutcome }
  | { readonly kind: 'time-history'; readonly timeHistory: TimeHistoryOutcome }
  | { readonly kind: 'response-spectrum'; readonly responseSpectrum: SpectrumOutcome }
  /**
   * 几何非线性静力（`solution: 'standard'`）：结果仍带一条参考工况的
   * 位移 / 反力（`result`，端力在 `globalEndForces`），诊断在 `nonlinear`。
   */
  | {
      readonly kind: 'nonlinear'
      readonly result: CaseResult
      readonly nonlinear: NonlinearOutcome
    }
  /** P-Δ（二阶）：`result` 与线性静力同口径（局部端力），诊断在 `pDelta`。 */
  | { readonly kind: 'p-delta'; readonly result: CaseResult; readonly pDelta: PDeltaOutcome }
  /** 弧长法：`result` 是**末态**（不对应设计荷载），整条路径在 `arcLength`。 */
  | {
      readonly kind: 'arc-length'
      readonly result: CaseResult
      readonly arcLength: ArcLengthOutcome
    }
  /**
   * 施工阶段工况（按阶段序列求解）。
   *
   * 只由 `solveStaged` 产出；一次性 `run()` 不执行阶段工况（那是另一个入口）。
   */
  | { readonly kind: 'staged'; readonly staged: StagedSolveResult }

/** 无法执行 / 未完成的工况原因（编排层写进 {@link SolveResult.statuses}）。 */
export const CASE_PROBLEM_CODES = [
  /** 前置工况未 `finished`（失败 / 未跑），本工况按规则**不执行**。 */
  'predecessor-not-finished',
  /** 工况类型已声明、求解器尚未实现（`moving-load` / `steady-state` / `psd` / `hyperstatic`）。 */
  'not-implemented',
  /**
   * 这条续算链**当前无法执行**：求解器没有 `solveChain`，或链的类型不在
   * {@link CONTINUATION_CHAIN_CLASSES} 里（时程 / p-Δ / 弧长 / 模态 … 没有续算语义）。
   *
   * P4 之前这里用 `continuation-requires-p4`；P4 落地后静力续算链已可算，该码
   * **已删除**（用户裁决：连旧结果文件一起清掉）。现在的语义只有一种：
   * "这个求解器 / 这条链的类型做不了"——消息里必须点名缺什么，**绝不**从零算。
   */
  'continuation-unsupported',
  /** 求解抛出错误（错误原文保留在 `message`）。 */
  'solve-failed',
  /** 非收敛 / 未达终态（结果可能返回，但不得当作有效设计结果）。 */
  'not-converged',
  /** 组合引用了未完成的工况 / 不支持该 `kind` / 结果不可叠加。 */
  'combination-skipped',
  /** 文档里没有这条工况（悬空引用）。 */
  'case-missing',
  /** 依赖图有环 / 无法排序。 */
  'cycle',
] as const

export type CaseProblemCode = (typeof CASE_PROBLEM_CODES)[number]

/** 一条工况的状态说明：状态 + 机器可读原因 + 人读消息。 */
export interface CaseProblem {
  readonly status: CaseStatus
  readonly code: CaseProblemCode
  readonly message: string
}

/**
 * 求解结果。
 *
 * ## 形状（ADR-0024 §2 / §4）
 *
 * - {@link cases}：**每条工况一份**按类型判别的结果（静力 / 模态 / 屈曲 / 时程 /
 *   反应谱 / 非线性 / 弧长 / 阶段）。不再有顶层 `modal` / `buckling` 字段；
 * - {@link combinations}：只装**可叠加**的组合结果（`linear-add` / `absolute-add` /
 *   `envelope`）。组合不进 `cases`——它没有"工况状态"，也不能被其它工况续算；
 * - {@link statuses}：每条工况的状态机（ADR-0024 §2 的 Not Run / Could Not Start /
 *   Not Finished / Finished）。失败不中断整批，所以"结果里没有某条工况"必须能从
 *   状态表解释，而不是靠猜；
 * - {@link problems}：`could-not-start` / `not-finished` 的**原因**（含原文错误消息）。
 */
export interface SolveResult {
  readonly cases: Readonly<Record<string, CaseOutcome>>
  /**
   * 组合结果。静力-only 组合是 {@link CaseResult}；含 RSA 来源的 `linear-add`
   * 组合是 {@link EnvelopeCaseResult}（ADR-0075）。
   */
  readonly combinations: Readonly<Record<string, CaseResult | EnvelopeCaseResult>>
  readonly provenance: Provenance
  readonly statuses: Readonly<Record<string, CaseStatus>>
  /** 只对未完成 / 未启动的工况给出；`finished` 的不出现在这里。 */
  readonly problems: Readonly<Record<string, CaseProblem>>
}

/**
 * 取一条工况的**静力类**结果（`displacements` / `reactions` / 端力）。
 *
 * 哪些 `kind` 带 `CaseResult`：`static` / `nonlinear` / `p-delta` / `arc-length`
 * （后三者各有一条参考工况的位移与反力）。模态 / 屈曲 / 时程 / 反应谱 / 阶段
 * 没有"某条工况的位移场"，返回 `undefined`——不是"位移全为零"。
 */
export function staticResultOf(outcome: CaseOutcome | undefined): CaseResult | undefined {
  if (outcome === undefined) return undefined
  switch (outcome.kind) {
    case 'static':
    case 'nonlinear':
    case 'p-delta':
    case 'arc-length':
      return outcome.result
    case 'modal':
    case 'buckling':
    case 'time-history':
    case 'response-spectrum':
    case 'staged':
      return undefined
  }
}

/**
 * 按工况名取静力结果；`SolveResult` 可能来自第三方求解器（形状按运行时数据对待）。
 */
export function caseResultOf(
  result: SolveResult,
  caseName: string,
): CaseResult | undefined {
  return staticResultOf(result.cases[caseName])
}

/**
 * 取**任意一条**指定 kind 的工况结果。
 *
 * 用于"这次运行的主结果是什么"——例如工具摘要要展示模态频率时，需要在
 * `cases` 里找模态工况，而不是假设它挂在某个顶层字段上。多条同 kind 时按键序
 * 取第一条（稳定）；调用方若关心具体工况，请按名字用 `modalOf` / `bucklingOf` /
 * `responseSpectrumOf` 取。
 */
export function firstOutcomeOfKind<K extends CaseOutcome['kind']>(
  result: SolveResult,
  kind: K,
): Extract<CaseOutcome, { kind: K }> | undefined {
  for (const outcome of Object.values(result.cases)) {
    if (outcome.kind === kind) return outcome as Extract<CaseOutcome, { kind: K }>
  }
  return undefined
}

/**
 * 模型里**主导的分析能力类型**（多工况模型的"这次分析算什么"）。
 *
 * 规则：
 *  - 全是线性静力 → `'linear'`；
 *  - 只有一种非线性的能力类型 → 它（modal / buckling / …；nonlinear-static 的
 *    `solution` 也在这里收敛成 p-delta / arc-length）；
 *  - 多种非线性能力类型共存 → `undefined`（模型确实是混合分析，没有"主导"可言）；
 *  - **被反应谱 / 模态法时程引用的模态工况不算主导**：它只是依赖图上的振型来源，
 *    真正的分析是引用它的那条（否则每份反应谱文档都会因为"模态 + 反应谱"两条
 *    工况而被判成"混合分析"，摘要只能报 linear——ADR-0024 §2 的依赖边不是混合分析）。
 *
 * 这是**面向摘要/装配**的辅助函数，不是 IR 语义：IR 里每条工况各自带类型，
 * 求解器按 `caseAnalysisType` 逐条分派，不读这个"主导类型"。
 */
export function primaryAnalysisTypeOf(model: AnalysisModel): AnalysisType | undefined {
  const cases = model.cases ?? []
  const supportingModalCases = supportingModalCaseNames(cases)

  const types = new Set<AnalysisType>()
  for (const loadCase of cases) {
    try {
      const type = caseAnalysisType(loadCase)
      if (type === 'linear') continue
      if (type === 'modal' && supportingModalCases.has(loadCase.name)) continue
      types.add(type)
    } catch {
      // 畸形工况：IR 校验会报，不在这里抛。
    }
  }
  if (types.size === 0) return 'linear'
  if (types.size === 1) return [...types][0]
  return undefined
}

/** 取反应谱结果（按工况名）；不是反应谱工况时缺省。 */
export function responseSpectrumOf(
  result: SolveResult,
  caseName: string,
): SpectrumOutcome | undefined {
  const outcome = result.cases[caseName]
  return outcome?.kind === 'response-spectrum' ? outcome.responseSpectrum : undefined
}

/** 取模态结果（按工况名）；不是模态工况时缺省。 */
export function modalOf(result: SolveResult, caseName: string): ModalOutcome | undefined {
  const outcome = result.cases[caseName]
  return outcome?.kind === 'modal' ? outcome.modal : undefined
}

/** 取屈曲结果（按工况名）；不是屈曲工况时缺省。 */
export function bucklingOf(
  result: SolveResult,
  caseName: string,
): BucklingOutcome | undefined {
  const outcome = result.cases[caseName]
  return outcome?.kind === 'buckling' ? outcome.buckling : undefined
}

/**
 * **阶段化求解**的一个阶段（ADR-0022 §二/§三，T3）。
 *
 * 与 T2 的线性阶段化不同：线性是编排层逐阶段调 `solve` 再累加（叠加原理成立），
 * 非线性必须把**整个阶段序列**交给求解器一次算完——"增量续算 + 单元出生 +
 * 状态跨阶段"是内核 `solve_staged_nonlinear` 的入口语义，拆成多次 `solve`
 * 会丢掉 `u_act`（安装构形）与塑性铰状态（ADR-0022 §六）。
 */
export interface StagedSolveStage {
  /** 阶段名（= 该阶段增量工况名，也是结果里 `cases` 的键）。 */
  readonly name: string
  /**
   * 该阶段的**活动子模型**：包含"截至本阶段"的全部单元与结点（不是只含新增的）。
   *
   * 内核要求每个阶段模型都按同一套参数重建旧单元（截面 / 分布荷载 / …），
   * 否则反力与端力会少掉旧单元那一份 `f_equiv`；子模型由派生层产出，求解器
   * 只负责搬运。增量荷载写在该子模型的工况里（`loadCases`），不是"累计荷载"。
   */
  readonly model: AnalysisModel
}

/** 阶段化求解的输入。 */
export interface StagedSolveInput {
  /**
   * **完整模型**（一次性模型）。
   *
   * 阶段子模型是它的子集，但求解器需要完整模型来固定两件东西：
   *  - **全局自由度布局**：内核要求每阶段模型的 `ndf` / 结点表 / `n_dofs` /
   *    结点 id 顺序**完全一致**，而派生出的阶段子模型只含已激活结点；
   *  - **求解参数**：`analysisOptions.nonlinear`（缺省 {@link DEFAULT_NONLINEAR}）。
   *
   * 它还提供约束（支座）——阶段化 v1 要求支座从第 1 阶段起生效且不变。
   */
  readonly model: AnalysisModel
  /** 按**施工顺序**排列的阶段（数组顺序 = 施工顺序，不是 `id` 顺序）。 */
  readonly stages: readonly StagedSolveStage[]
}

/** 一个阶段的阶段化求解结果（**累计量**，按完整模型的自由度布局）。 */
export interface StagedSolveStageOutcome {
  /** 阶段名（与输入一一对应）。 */
  readonly name: string
  /**
   * 该阶段末的**累计**位移（完整模型布局，长度 = 完整模型结点数 × dofs）。
   *
   * 非线性路径下这是**构形**（含新结点的安装位移 `u_act`），不是"相对上一阶段的增量"；
   * 增量请由编排层相减。与 T2 线性路径的 `cases[name].displacements`（增量）**不同**，
   * 原因见 {@link StagedSolveResult}。
   */
  readonly displacements: Float64Array
  /** 该阶段末的**累计**支座反力；求解器不导出时缺省（缺省 ≠ 0）。 */
  readonly reactions?: Float64Array
  /**
   * 该阶段末的**累计**逐单元端力表；内核产物没导出端力时缺省（缺省 ≠ 端力为 0）。
   *
   * 口径与 {@link CaseResult.globalEndForces} 同类问题：非线性阶段解的端力
   * 由单元的 `u_act` 与塑性状态决定，**无法**在外部按位移复算，必须由求解器给。
   * 逐单元口径仍由 `bases` / `types` 标注（共旋梁柱/桁架是变形后局部端力，
   * 壳/索/实体是全局节点分量，塑性铰是局部 12 元组）。
   */
  readonly endForces?: ElementLocalEndForces
  /** 本阶段**新激活**的单元 id（相对上一阶段新增；内核 `activated`）。 */
  readonly activated: readonly number[]
  /** 本阶段 Newton 迭代总次数（含自动折半重试，内核口径）。 */
  readonly iterations: number
}

/** 阶段化求解的结果。 */
export interface StagedSolveResult {
  /** 逐阶段结果，顺序与输入一致。 */
  readonly stages: readonly StagedSolveStageOutcome[]
  /** 所有阶段是否都收敛（成功返回时恒为 `true`；不收敛应抛错，不该返回假结果）。 */
  readonly converged: boolean
  /** 溯源信息；`inputHash` 绑定**有序阶段序列**（{@link hashStagedAnalysis}）。 */
  readonly provenance: Provenance
}

/**
 * **续算链**（ADR-0024 §3 / §5，P4）的求解输入。
 *
 * 一条链 = 从"无 `continuesFrom` 的链头"沿 `continuesFrom` 走到底的一条**线性**
 * 路径（分叉算两条链，见 `continuationChainsFrom`）。链**必须整体交给求解器**：
 * 状态只存在于推进过程里，拆成多次单工况调用会丢掉材料内部状态（塑性 / 损伤），
 * 那正是 ADR §5 被否方案里"最危险的一类错误"。
 */
export interface ChainSolveInput {
  readonly model: AnalysisModel
  /**
   * 链上的工况名，**按拓扑序**（链头在前）。
   *
   * 约束（求解器必须校验，不满足就显式失败）：
   *  - `caseNames[0]` 不带 `continuesFrom`（链头从零开始）；
   *  - `caseNames[i].continuesFrom === caseNames[i-1]`（相邻两条真的接上）；
   *  - 全链同一类别（{@link ContinuationChainClass}），不混线性 / 非线性。
   */
  readonly caseNames: readonly string[]
}

/**
 * 续算链上**第一个**失败的工况。
 *
 * `cases` 里它之前的成员仍然有结果（链是增量推进的，前面的步已经完成）；
 * 它自己与它之后的成员没有结果——编排层把下游置 `could-not-start`。
 */
export interface ChainSolveFailure {
  /**
   * 失败的工况名。
   *
   * **缺省** = 整条链一起失败、求解器无法指出是哪一步（非线性链由内核一次推进，
   * 内核的错误不带"第几步"）。此时链上一个结果都没有，编排层必须把整条链
   * 置 `not-finished` 并保留错误原文，而不是猜一个工况背锅。
   */
  readonly caseName?: string
  /** 失败类别。本仓的 femrs 适配层目前只产生 `solve-failed`。 */
  readonly code: 'solve-failed'
  /** 错误原文 + 链上下文（不统一改写成"求解失败"）。 */
  readonly message: string
}

/** 续算链的求解结果：**逐工况**结果 + 第一个失败。 */
export interface ChainSolveResult {
  /**
   * 已完成的工况 → 该步的结果（`static` / `nonlinear`）。
   *
   * 每个 `CaseOutcome` 的位移 / 反力 / 端力是**累计量**（该步末态相对全局零状态），
   * 与一次性求解同口径：增量 = 相邻两步相减，由调用方做。这样"链上第 k 步"
   * 与"一次性加载到第 k 步的总荷载"可以直接对拍（ADR-0024 §5 对拍 ①②）。
   */
  readonly cases: Readonly<Record<string, CaseOutcome>>
  /** 第一个失败的工况；缺省 = 整条链完成。 */
  readonly failure?: ChainSolveFailure
  /** 溯源信息；`inputHash` 绑定**整条链的 IR**（含各步 `spec` / `continuesFrom`）。 */
  readonly provenance: Provenance
}

/** 结构求解器服务。 */
export interface StructSolverService {
  /** 求解器标识，如 `femrs`。 */
  readonly solverId: string
  /** 求解器版本。 */
  readonly solverVersion: string
  /** 支持的单元类型标识。 */
  readonly supportedTypes: readonly string[]
  /**
   * 支持的**分析类型**。
   *
   * **缺省（不声明）= 只支持 `['linear']`**：本字段引入之前，求解器契约只有静力。
   * 写"缺省支持全部"会让本字段出现之前登记的静力求解器被选中去算模态，
   * 而它只能返回静力结果或抛错——那正是静默降级/难以理解的失败。
   *
   * `pick` 只把模型交给声明支持**其工况类型**的求解器；求解器自己仍必须在
   * `solveCase` 里对不支持的工况类型**显式失败**（`pick` 可能被绕过）。
   */
  readonly supportedAnalysisTypes?: readonly AnalysisType[]
  /**
   * 跑**全部请求工况**的便捷入口（编排层 + 组合）。
   *
   * 实现必须：
   *  - 按 `model.cases` 里每条工况的 `type` 分派；不认识的类型显式失败；
   *  - 在求解前检查模型用到的单元类型是否全部被支持，不支持则**显式失败**；
   *  - 返回带完整 {@link Provenance} 的结果，以及每条工况的状态 / 原因。
   */
  solve(model: AnalysisModel, options?: SolveOptions): Promise<SolveResult>
  /**
   * **单工况求解**（ADR-0024 §2 的编排单元）。
   *
   * 编排层（`bio-struct-orchestrator`）在跑完依赖图、确认某条工况可启动后，
   * 用它执行**一条**工况；{@link solve} 是"跑全部请求工况"的便捷入口，内部
   * 就是按这条入口逐工况调用 + 组合。
   *
   * 实现必须：
   *  - 按 `model.cases` 里该工况的 `type` 分派（不是模型级类型）；
   *  - `inputHash` **包含该工况的 `spec`**（换 `numModes` / `referenceCase` /
   *    `dt` 必须变哈希，否则旧结果不会过期）；
   *  - 不认识的类型 / 表达不了的参数**显式失败**（错误原文保留，不统一改写成
   *    "求解失败"）；
   *  - **带 `continuesFrom` 的工况必须拒绝**：单工况入口拿不到前置末态，从零算会
   *    把"继承末态"偷换成"独立加载"。续算链一律走 {@link StructSolverService.solveChain}
   *    （P4），编排层也只对链的**链头**（无 `continuesFrom`）单独调 `solveCase`。
   *
   * 缺省（不实现）的求解器不能被编排层选中做多工况分析——编排层会显式失败，
   * 不会退回 `solve()` 把一条结果复制给所有工况。
   */
  solveCase?(model: AnalysisModel, caseName: string, options?: SolveOptions): Promise<CaseOutcome>
  /**
   * **阶段化求解**（可选能力；ADR-0022 §三 / §六，T3）。
   *
   * 只有"非线性阶段"需要它：线性阶段化由编排层逐阶段调 {@link solve} 再累加
   * （叠加原理成立，`K(E_k)·Δu_k = ΔF_k`）。非线性下阶段之间**不满足叠加**，
   * 必须由求解器一次推进整条路径（单元出生 + 状态跨阶段）。
   *
   * 不声明本方法的求解器**不能**被选中做非线性阶段化——编排层会显式失败，
   * 不会退回逐阶段 `solve`（那会丢掉 `u_act`，得到"新构件一出生就带着前期变形"的结果）。
   *
   * 实现必须：
   *  - 只接受有阶段语义的分析类型（当前只有 `nonlinear-static`），其余显式失败；
   *  - 检查每个阶段子模型的单元类型是否被支持，不支持则显式失败并点名能力边界
   *    （壳 / Link / 节点弹簧 / MPC / 支座移动在阶段化里是内核 NOT_IMPLEMENTED）；
   *  - 返回**累计**量（阶段末状态），不做"增量"折算——那是编排层的职责。
   */
  solveStaged?(input: StagedSolveInput, options?: SolveOptions): Promise<StagedSolveResult>
  /**
   * **续算链求解**（可选能力；ADR-0024 §3 / §5，P4）。
   *
   * 编排层在依赖图上确认"链结构合法、链头可启动"之后，用它把**整条链**一次算完。
   * 分叉（两条工况都从同一条续算）是两条链：内核只有"上一阶段末"一份状态，
   * 没有状态分叉，硬塞成一条链会让第二条继承错的前置。
   *
   * ## 为什么必须可选
   *
   * 不支持续算的求解器（旧适配层 / 只做线性的第三方求解器）**必须显式缺席**：
   * 编排层据此把整条链置 `could-not-start` + `continuation-unsupported`。
   * 声明了却退回"逐工况 `solveCase`"会更糟——那会把"继承末态"偷换成"从零加载"，
   * 结果看起来完整却答非所问（ADR-0024 §5 被否方案）。
   *
   * ## 实现必须
   *
   *  - 校验链结构（链头不带 `continuesFrom`、相邻两条真的接上）与链类别；
   *    不合法 / 类别不支持 → **显式失败**，错误原文可操作；
   *  - 每一步的结果作为**累计量**返回（位移 / 反力 / 端力 = 该步末态相对全局零状态），
   *    与一次性求解同口径——这样"链上第 k 步"可以直接与"一次加载到第 k 步总荷载"
   *    对拍（ADR-0024 §5 出口判据 ①②）；
   *  - 状态传递由内核完成：**材料内部变量**（塑性铰）/ 损伤必须跨步保留，
   *    只传位移是错的（同一份 ADR 的"被否方案"最后一行）；
   *  - 某一步数值失败时**不要**抛出整个调用：返回已完成前缀的 `cases` +
   *    `failure`（第一个失败及其错误原文），由编排层把下游置 `could-not-start`。
   */
  solveChain?(input: ChainSolveInput, options?: SolveOptions): Promise<ChainSolveResult>
}

/**
 * 计算分析模型的**确定性哈希**。
 *
 * 同样的模型必然得到同样的哈希——它是 provenance 的基础，
 * 让"这次结果对应的是哪一份输入"可被机器核对。
 *
 * **覆盖整个 IR，而不是一份手维护的字段清单。**
 * IR 按 [ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)
 * 只含求解语义、不含展示数据或时间戳，所以"整个 IR 参与哈希"是正确的默认；
 * 将来给 IR 加任何**影响结果**的字段，本函数都无需改动。
 * 反过来，手维护清单一定会漂移：`releases`、`restraint.springs`
 * 就曾漏在哈希之外，导致"不同输入、相同 inputHash"——
 * 错误的结果会被当成没过期，这是最危险的一类静默错误。
 *
 * **IR 必须是 JSON 可序列化的普通数据。** 值里出现 `Map`/`Set`/`Date`/类实例时
 * 本函数**抛错**，而不是把它们折成 `{}`——那会让两个不同模型得到同一哈希。
 *
 * 规范化规则（见 {@link canonicalizeIr}）：对象键排序、数字 `toPrecision(12)`、
 * `-0` 归一为 `0`、数组保持顺序。输出再过 FNV-1a 32 位，得到 8 位十六进制。
 *
 * > 求解器应在**开始求解前**调用一次本函数（早失败，并复用于 provenance），
 * > 而不是算完才拼 provenance 时才发现模型不能哈希。
 */
export function hashAnalysisModel(model: AnalysisModel): string {
  return fnv1a(canonicalizeIr(model))
}

/**
 * 计算**仅工况结果**的有效性哈希。
 *
 * 与 {@link hashAnalysisModel} 的差别只有一处：不包含 `model.combinations`。
 * 组合是按需派生的后处理结果；生成 / 编辑组合不应让已经算好的工况结果过期，
 * 否则"只改组合"会迫使全部工况重算。工况、荷载、约束、单元及工况参数仍然
 * 全部参与哈希，改变它们仍会正确使结果过期。
 *
 * 完整 IR 的哈希仍由 {@link hashAnalysisModel} 提供，用于求解 provenance；
 * 本函数只用于**工况结果缓存的有效性判定**，不替代 provenance。
 */
export function hashCaseAnalysisModel(model: AnalysisModel): string {
  const { combinations: _combinations, ...caseModel } = model
  return hashAnalysisModel(caseModel)
}

/**
 * 施工阶段（ADR-0022）的输入哈希：**有序**阶段子模型的再哈希。
 *
 * ```text
 * hashStagedAnalysis(stages)
 *   = fnv1a(canonicalize(stages.map(({ name, model }) => ({ name, hash: hashAnalysisModel(model) }))))
 * ```
 *
 * 与 {@link hashAnalysisModel} 同一套规范化 + FNV-1a，**不另写一份"阶段专用"
 * 规范化**：手维护的规范化/字段清单必然漂移（AGENTS.md §6）。
 *
 * 进哈希的东西（ADR-0022 §五「`inputHash` 具体怎么变」）：
 *  - **阶段顺序**：数组顺序即施工顺序，交换两个阶段 → 顺序变 → 哈希变；
 *  - **激活集合**：阶段子 IR 的 `nodes` / `elements` 就是激活集，移一根梁到
 *    后一个阶段会让两份子 IR 的哈希都变；
 *  - **每阶段荷载引用**：子 IR 的 `loadCases`（含 `gravity` / `gravityElements`）
 *    是 IR 的一部分，系数 / 样式 / 自重范围一变，该阶段哈希变；
 *  - **阶段名**：同时是子 IR 的工况名与元组的 `name`，改名 = 哈希变
 *    （偏保守，与"工况名进 IR 哈希"同口径）。
 *
 * **不进**哈希：阶段 `id`（只做身份，改编号不应让结果失效）、`nextId`、
 * 文档 `guid`、编辑历史——它们不影响求解结果。
 *
 * **一次性 vs 阶段化是两份不同的输入**：调用方必须把阶段结果与
 * `hashAnalysisModel(完整模型)` 分开缓存（ADR-0022 §五"结果缓存"），
 * 用同一个槽位会让两种运行模式互相顶替结果。
 *
 * 空数组是合法输入（"没有阶段"），但它**不是**一次性分析的哈希；不要拿它
 * 与 `hashAnalysisModel(model)` 比较是否相等——两者含义本就不同。
 */
/**
 * {@link hashStagedAnalysis} 接受的最小阶段形状。
 *
 * 只要求"名字 + 一份完整子 IR"：派生结果里的阶段（`DerivedStage`）还有
 * `members` / `elements` / `stage` 等仅供界面与报告使用的字段，它们要么已经
 * 包含在 IR 里，要么不影响求解结果，所以**不参与哈希**（多传字段不会被哈希，
 * 这由本函数按 `{name, hash}` 元组重建输入保证）。
 */
export interface StagedAnalysisStage {
  /** 阶段名（= 子 IR 的增量工况名）；进哈希。 */
  readonly name: string
  /** 该阶段的完整子 IR；其 `hashAnalysisModel` 进哈希。 */
  readonly model: AnalysisModel
}

/**
 * 施工阶段（ADR-0022）的输入哈希：**有序**阶段子模型的再哈希。
 *
 * ```text
 * hashStagedAnalysis(stages)
 *   = fnv1a(canonicalize(stages.map(({ name, model }) => ({ name, hash: hashAnalysisModel(model) }))))
 * ```
 *
 * 与 {@link hashAnalysisModel} 同一套规范化 + FNV-1a，**不另写一份"阶段专用"
 * 规范化**：手维护的规范化/字段清单必然漂移（AGENTS.md §6）。
 *
 * 进哈希的东西（ADR-0022 §五「`inputHash` 具体怎么变」）：
 *  - **阶段顺序**：数组顺序即施工顺序，交换两个阶段 → 顺序变 → 哈希变；
 *  - **激活集合**：阶段子 IR 的 `nodes` / `elements` 就是激活集，移一根梁到
 *    后一个阶段会让两份子 IR 的哈希都变；
 *  - **每阶段荷载引用**：子 IR 的 `loadCases`（含 `gravity` / `gravityElements`）
 *    是 IR 的一部分，系数 / 样式 / 自重范围一变，该阶段哈希变；
 *  - **阶段名**：同时是子 IR 的工况名与元组的 `name`，改名 = 哈希变
 *    （偏保守，与"工况名进 IR 哈希"同口径）。
 *
 * **不进**哈希：阶段 `id`（只做身份，改编号不应让结果失效）、`nextId`、
 * 文档 `guid`、编辑历史——它们不影响求解结果。
 *
 * **一次性 vs 阶段化是两份不同的输入**：调用方必须把阶段结果与
 * `hashAnalysisModel(完整模型)` 分开缓存（ADR-0022 §五"结果缓存"），
 * 用同一个槽位会让两种运行模式互相顶替结果。
 *
 * 空数组是合法输入（"没有阶段"），但它**不是**一次性分析的哈希；不要拿它
 * 与 `hashAnalysisModel(model)` 比较是否相等——两者含义本就不同。
 */
export function hashStagedAnalysis(
  stages: readonly StagedAnalysisStage[],
): string {
  // 阶段名与子模型哈希组成一个有字段名的元组：把 name 显式并入规范化输入，
  // 而不是只拼子模型哈希（否则改名不改变哈希）。
  return fnv1a(
    canonicalizeIr(
      stages.map(({ name, model }) => ({ name, hash: hashAnalysisModel(model) })),
    ),
  )
}

/**
 * 把 IR 规范化成稳定的字符串。
 *
 * **公开导出是为了让阶段哈希复用同一份实现**（{@link hashStagedAnalysis}，
 * ADR-0022 §五）：另写一份"阶段专用"的规范化就是 AGENTS.md §6 禁止的手维护清单，
 * 两份实现迟早分叉成"同一输入、两个哈希"。
 *
 * - **对象键排序**：字面量、JSON、插件产出的键顺序可能不同，但语义相同；
 * - **数字 `toPrecision(12)`，`-0` 归一为 `0`**：消除浮点末位噪声与 `-0`/`0` 的伪差异；
 * - **数组保持顺序**：数组顺序一律参与哈希；其中只有 `elements[].nodes` 的顺序有语义
 *   （定 i/j 端），其余数组顺序变化只会多一次失效——这是安全方向，故不做重排，
 *   避免重新引入"手维护规范化清单"那类漂移；
 * - **值为 `undefined` 的键视为不存在的键**：IR 的可选字段"缺省"与"显式 undefined"
 *   语义相同，不应算出两个哈希；
 * - **非普通对象直接抛错**：`Map`/`Set`/`Date`/类实例只有自有可枚举字段（通常为空），
 *   折成 `{}` 会让两个不同模型同哈希。IR 契约要求 JSON 可序列化，这里不做静默降级。
 */
export function canonicalizeIr(value: unknown): string {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'number': {
      // -0 与 0 数值语义相同，但 toPrecision 会输出不同文本，必须归一。
      const normalized = Object.is(value, -0) ? 0 : value
      // 非有限数（NaN/Infinity）不合法，但哈希函数不该因此崩溃：给稳定文本。
      return Number.isFinite(normalized) ? normalized.toPrecision(12) : String(normalized)
    }
    case 'string':
      return JSON.stringify(value)
    case 'boolean':
      return value ? 'true' : 'false'
    case 'undefined':
      return 'undefined'
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(canonicalizeIr).join(',')}]`
      const proto: unknown = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) {
        throw new Error(
          `hashAnalysisModel: 值里出现无法规范化的对象（${constructorName(proto)}）；` +
            `IR 只允许 JSON 可序列化的普通对象 / 数组 / 数字 / 字符串 / 布尔。` +
            `请把该对象展开成扁平字段。`,
        )
      }
      const record = value as Readonly<Record<string, unknown>>
      const entries = Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => `${JSON.stringify(key)}:${canonicalizeIr(record[key])}`)
      return `{${entries.join(',')}}`
    }
    default:
      return String(value)
  }
}

/** 取原型上的构造器名，仅用于错误信息。 */
function constructorName(proto: unknown): string {
  if (typeof proto !== 'object' || proto === null) return 'unknown'
  // 只为拼错误信息读取 constructor.name；任意对象都可能没有该字段，故按可选处理。
  const ctor = (proto as { constructor?: unknown }).constructor
  if (typeof ctor === 'function' && ctor.name.length > 0) return ctor.name
  return 'unknown'
}

/** FNV-1a 32 位哈希。 */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/* ───────────────────────────── 反应谱：模态组合 ─────────────────────────────
 *
 * 这一段是**纯数值**：给定模态（频率、振型、参与系数）与用户给的谱，
 * 算出峰值位移响应。它放在契约包里、而不是 femrs 适配层，有两个原因：
 *
 *  1. **与内核无关**：谱插值与 SRSS / CQC / ABS 都是通用数学，任何求解器
 *     解出的模态都能用同一份实现组合——两套实现必然在边界条件上分叉；
 *  2. **可无内核测试**：对拍不需要 wasm，手算与实现可以直接逐位比。
 *
 * ## 约定（与内核一致，必须写清而不是隐含）
 *
 *  - 振型质量归一化 `φᵀMφ = 1`，因此广义坐标 `q` 的量纲是**长度**：
 *    `u = Σ_j φ_j q_j` 直接就是位移；
 *  - 模态响应 `q_j = Γ_j·S_a(T_j)/ω_j²`；`kind: 'displacement'` 的谱先换算
 *    `S_a = ω²S_d`（结果与直接用 `q_j = Γ_j S_d(T_j)` 相同）；
 *  - `Γ` 的符号随内核给的振型整体符号变，所以组合只用"平方 / 双线性型"；
 *    逐自由度响应 `Σφ q` 也按同样的口径组合。
 */

/** 方向标签，仅用于警告与错误文案。 */
const SPECTRUM_DIR_LABELS = ['X', 'Y', 'Z'] as const

/** 归一化后的谱（点列已校验、插值方式已定）。 */
interface NormalizedSpectrum {
  readonly points: readonly { readonly period: number; readonly value: number }[]
  readonly interpolation: 'linear' | 'log-log'
  readonly kind: 'acceleration' | 'displacement'
}

/** 从任意下标容器取值；越界时给出可操作的错误，而不是让 `undefined` 流进计算。 */
function spectrumNumberAt(
  values: { readonly [index: number]: number | undefined },
  index: number,
  what: string,
): number {
  const value = values[index]
  if (value === undefined) {
    throw new Error(`${what} 的下标 ${index} 越界：结果数组长度与模态阶数不一致，拒绝用残缺数据组合。`)
  }
  return value
}

/**
 * 校验并归一化一条谱。
 *
 * 这里**再校验一遍**（IR 校验器已经查过）：`computeSpectrumResponse` 是导出函数，
 * 调用方可以绕过 `validateAnalysisModel` 直接构造 IR。此时宁可抛一条说清"哪里坏"
 * 的错误，也不要用乱序点列插出一个看似正常的值。
 */
function normalizeSpectrum(spec: ResponseSpectrumSpec, label: string): NormalizedSpectrum {
  if (typeof spec !== 'object' || spec === null) {
    throw new Error(`${label} 的谱不是对象：需要 { points, interpolation?, kind }。`)
  }
  const rawPoints: unknown = spec.points
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) {
    throw new Error(`${label} 的谱没有数据点：points 必须是非空数组（至少一个周期-谱值点）。`)
  }
  const points: { period: number; value: number }[] = []
  for (let index = 0; index < rawPoints.length; index++) {
    const raw: unknown = rawPoints[index]
    if (typeof raw !== 'object' || raw === null) {
      throw new Error(`${label} 的谱第 ${index + 1} 个点不是对象：需要 { period, value }。`)
    }
    const point = raw as { readonly period?: unknown; readonly value?: unknown }
    const period = point.period
    const value = point.value
    if (typeof period !== 'number' || !Number.isFinite(period) || period < 0) {
      throw new Error(
        `${label} 的谱第 ${index + 1} 个点周期非法（${String(period)}）：必须是 ≥ 0 的有限数（单位 s）。`,
      )
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(
        `${label} 的谱第 ${index + 1} 个点谱值非法（${String(value)}）：必须是有限非负数` +
          '（谱值是幅值，负值没有物理意义）。',
      )
    }
    const previous = points.at(-1)
    if (previous !== undefined && !(period > previous.period)) {
      throw new Error(
        `${label} 的谱周期必须严格升序：第 ${index + 1} 个点 period=${String(period)} ` +
          `不大于前一个 ${String(previous.period)}。乱序点列会让同一周期落在不同插值区间，` +
          '不同实现给出不同结果却都不报错。',
      )
    }
    points.push({ period, value })
  }
  const interpolation = spec.interpolation ?? 'linear'
  if (interpolation !== 'linear' && interpolation !== 'log-log') {
    throw new Error(
      `${label} 的插值方式 ${String(interpolation)} 不支持：只接受 'linear' 或 'log-log'。`,
    )
  }
  if (interpolation === 'log-log') {
    for (let index = 0; index < points.length; index++) {
      const point = points[index]
      // points 由上面的循环构造，index 必然有效；拆开取值避免非空断言。
      if (point === undefined) continue
      if (!(point.period > 0) || !(point.value > 0)) {
        throw new Error(
          `${label} 使用 'log-log' 插值，但第 ${index + 1} 个点 period=${String(point.period)}、` +
            `value=${String(point.value)}：对数插值要求周期与谱值都 > 0。` +
            '若谱确实在 0 处有值（如 T=0 的 PGA），请改用 \'linear\' 插值，或把该点从数据中去掉。',
        )
      }
    }
  }
  const kind = spec.kind
  if (kind !== 'acceleration' && kind !== 'displacement') {
    throw new Error(
      `${label} 的谱值量纲 ${String(kind)} 不支持：只接受 'acceleration'（m/s²）或 'displacement'（m）。`,
    )
  }
  return { points, interpolation, kind }
}

/**
 * 在谱上取值；区间外按**端点值常数外推**。
 *
 * 外推策略是显式的：谱数据没覆盖到的周期不"猜"一条延伸曲线（不同规范对
 * `T > T_L` 的处理不同：常数、按 `1/T` 衰减、按 `1/T²` 衰减……那是规范条文），
 * 因此取最近端点值并**报警告**，让调用方去补数据。
 */
function interpolateSpectrum(
  spectrum: NormalizedSpectrum,
  period: number,
): { readonly value: number; readonly outside: boolean } {
  const points = spectrum.points
  const first = points[0]
  const last = points.at(-1)
  if (first === undefined || last === undefined) {
    throw new Error('谱没有数据点：无法插值。')
  }
  if (period <= first.period) {
    return { value: first.value, outside: period < first.period }
  }
  if (period >= last.period) {
    return { value: last.value, outside: period > last.period }
  }
  // 二分找"period 落在 [points[lo], points[hi]]"。
  let lo = 0
  let hi = points.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    const probe = points[mid]
    if (probe === undefined) break
    if (probe.period <= period) lo = mid
    else hi = mid
  }
  const p0 = points[lo]
  const p1 = points[hi]
  if (p0 === undefined || p1 === undefined) {
    throw new Error('谱插值区间下标越界：点列结构异常。')
  }
  if (spectrum.interpolation === 'linear') {
    const t = (period - p0.period) / (p1.period - p0.period)
    return { value: p0.value + (p1.value - p0.value) * t, outside: false }
  }
  // log-log：在 (ln T, ln S) 坐标下线性插值（谱值 > 0 已由校验保证）。
  const lnT0 = Math.log(p0.period)
  const lnT1 = Math.log(p1.period)
  const lnS0 = Math.log(p0.value)
  const lnS1 = Math.log(p1.value)
  const t = (Math.log(period) - lnT0) / (lnT1 - lnT0)
  return { value: Math.exp(lnS0 + (lnS1 - lnS0) * t), outside: false }
}

/**
 * CQC 相关系数 `ρ_jk`（Der Kiureghian / Chopra 口径）：
 *
 * ```
 * ρ_jk = 8ζ²(1+r)r^{3/2} / [ (1−r²)² + 4ζ²r(1+r)² ],  r = ω_k/ω_j
 * ```
 *
 * ⚠️ **分母是 `(1−r²)²`，不是 `(1+r²)²`**。写成 `(1+r²)²` 会让 `ρ_jj = 4ζ²/(1+4ζ²)`
 * （ζ=0.05 时约 0.01），即连"自己和自己"都不相关——组合结果会趋近 0 而不是 SRSS，
 * 与 `ζ→0 时 CQC→SRSS` 这个必须成立的性质直接冲突。`j = k` 时 `(1−r²)=0`，
 * 分子分母同阶，极限为 1，这里直接取 1。
 *
 * `ζ = 0` 时相邻模态不相干（`ρ = 0`），CQC 逐位退化为 SRSS。
 */
export function cqcRho(
  omegaJ: number,
  omegaK: number,
  dampingRatio: number,
  sameMode: boolean,
): number {
  if (sameMode) return 1
  if (dampingRatio === 0) return 0
  // ADR-0076 F-18：ρ 对 (j,k) 对称，公式只依赖频率比。先取 min/max
  // 把 r 放进 (0, 1]，避免极端频率比下 r³/²、r² 等中间量溢出成 Infinity
  // 导致 0/Infinity 或 NaN。
  const larger = Math.max(omegaJ, omegaK)
  const smaller = Math.min(omegaJ, omegaK)
  const r = larger > 0 ? smaller / larger : 0
  const numerator = 8 * dampingRatio * dampingRatio * (1 + r) * r * Math.sqrt(r)
  const oneMinusR2 = 1 - r * r
  const denominator =
    oneMinusR2 * oneMinusR2 +
    4 * dampingRatio * dampingRatio * r * (1 + r) * (1 + r)
  if (!(denominator > 0)) {
    // 只有 r = 1（同频不同阶）且 ζ 小到平方下溢时才会走到这里；极限值是 1。
    return 1
  }
  return numerator / denominator
}

/** 组合结果里，CQC 二次型允许的相对负值下限（低于它才算数值异常）。 */
const CQC_NEGATIVE_TOLERANCE = 1e-12

/** 逐模端力 / 反力输入的校验结果（未缩放；只保留可用的表）。 */
interface PreparedSpectrumModeForces {
  readonly endForces?: readonly ElementLocalEndForces[]
  readonly reactions?: readonly Float64Array[]
  readonly reactionDofs?: Uint32Array
  readonly omittedReactionDofs?: Uint32Array
  readonly omissions: readonly SpectrumAmplitudeOmission[]
}

/** 去重追加一条幅值缺项（同一 quantity/reason/单元 只保留一份）。 */
function pushSpectrumAmplitudeOmission(
  target: SpectrumAmplitudeOmission[],
  omission: SpectrumAmplitudeOmission,
): void {
  const exists = target.some(
    (existing) =>
      existing.quantity === omission.quantity &&
      existing.reason === omission.reason &&
      existing.elementId === omission.elementId &&
      existing.type === omission.type,
  )
  if (!exists) target.push(omission)
}

/**
 * 追加一条整量缺失的 fallback omission。调用方可能已经从内核/上游带了一条
 * 同 quantity 的缺项（例如 `modeForces.omitted`）；这里只补自己推导出的
 * 通用说明，不重复追加同一 quantity（ADR-0076 F-18）。
 */
function pushFallbackSpectrumAmplitudeOmission(
  target: SpectrumAmplitudeOmission[],
  quantity: SpectrumAmplitudeOmission['quantity'],
  reason: string,
): void {
  if (target.some((existing) => existing.quantity === quantity)) return
  pushSpectrumAmplitudeOmission(target, { quantity, reason })
}

/** 校验一阶未缩放端力表的 CSR 基本不变量（坏表显式失败，不按错位下标读）。 */
function assertModeForceTable(table: ElementLocalEndForces, modeIndex: number): void {
  const label = `逐模端力第 ${modeIndex + 1} 阶`
  const elementCount = table.elementIds.length
  if (table.offsets.length !== elementCount + 1) {
    throw new Error(
      `${label} 的 offsets 长度 ${table.offsets.length} 与单元数 ${elementCount} 不符：` +
        'CSR 偏移长度必须是「单元数 + 1」。',
    )
  }
  if (table.offsets[0] !== 0) {
    throw new Error(`${label} 的 offsets 首元素为 ${String(table.offsets[0])}，应恒为 0。`)
  }
  for (let index = 0; index < elementCount; index++) {
    const start = table.offsets[index]
    const end = table.offsets[index + 1]
    if (start === undefined || end === undefined) {
      throw new Error(`${label} 的 offsets 在单元 ${String(table.elementIds[index])} 处越界。`)
    }
    if (start > end || end > table.values.length) {
      throw new Error(
        `${label} 的端力偏移在单元 ${String(table.elementIds[index])} 处不合法：` +
          `${String(start)}..${String(end)}（values 长度 ${table.values.length}）。`,
      )
    }
  }
  if (table.offsets[elementCount] !== table.values.length) {
    throw new Error(
      `${label} 的 values 长度 ${table.values.length} 与 offsets 末元素 ` +
        `${String(table.offsets[elementCount])} 不符。`,
    )
  }
  if (table.bases.length !== elementCount || table.types.length !== elementCount) {
    throw new Error(
      `${label} 的 bases/types 长度必须等于 elementIds 长度 ${elementCount}。`,
    )
  }
}

/** 各阶端力表的 CSR 布局 / 单元顺序 / 口径必须一致，才能逐分量组合。 */
function assertSameModeForceLayout(
  reference: ElementLocalEndForces,
  other: ElementLocalEndForces,
  modeIndex: number,
): void {
  const label = `逐模端力第 ${modeIndex + 1} 阶`
  if (other.values.length !== reference.values.length) {
    throw new Error(
      `${label} 的端力长度 ${other.values.length} 与第 1 阶 ${reference.values.length} 不一致：` +
        '无法逐分量组合。',
    )
  }
  if (other.elementIds.length !== reference.elementIds.length) {
    throw new Error(
      `${label} 的单元数 ${other.elementIds.length} 与第 1 阶 ${reference.elementIds.length} 不一致。`,
    )
  }
  for (let index = 0; index < reference.elementIds.length; index++) {
    if (other.elementIds[index] !== reference.elementIds[index]) {
      throw new Error(
        `${label} 第 ${index + 1} 个单元 id ${String(other.elementIds[index])} 与第 1 阶 ` +
          `${String(reference.elementIds[index])} 不一致：无法按同一 CSR 布局组合。`,
      )
    }
    if (
      other.offsets[index] !== reference.offsets[index] ||
      other.offsets[index + 1] !== reference.offsets[index + 1]
    ) {
      throw new Error(`${label} 的 CSR 偏移与第 1 阶不一致：无法按下标组合。`)
    }
    if (other.bases[index] !== reference.bases[index] || other.types[index] !== reference.types[index]) {
      throw new Error(
        `${label} 第 ${index + 1} 段的口径/类型与第 1 阶不一致：无法按下标组合。`,
      )
    }
  }
}

/**
 * 校验并整理逐模端力 / 反力输入（ADR-0075）。
 *
 * 缺省或覆盖不完整时只产生 omissions，不把缺的表补零；布局错位（各阶/表之间
 * 对不上）是契约错误，直接抛出，避免按错位下标组合出看似正常的力。
 */
function prepareSpectrumModeForces(
  modeForces: SpectrumModeForces | undefined,
  modesUsed: number,
  ndof: number,
): PreparedSpectrumModeForces {
  const omissions: SpectrumAmplitudeOmission[] = []
  for (const omission of modeForces?.omissions ?? []) {
    pushSpectrumAmplitudeOmission(omissions, { ...omission })
  }

  let endForces: readonly ElementLocalEndForces[] | undefined
  const rawEndForces = modeForces?.endForces
  if (rawEndForces === undefined) {
    pushFallbackSpectrumAmplitudeOmission(
      omissions,
      'end-forces',
        '内核未提供逐模端力恢复（或调用方未传入未缩放逐模端力）：' +
        '不能由位移幅值反推端力幅值，端力幅值整量省略。',
    )
  } else if (rawEndForces.length < modesUsed) {
    pushFallbackSpectrumAmplitudeOmission(
      omissions,
      'end-forces',
        `逐模端力只覆盖 ${rawEndForces.length} 阶，少于本次使用的 ${modesUsed} 阶：` +
        '端力幅值整量省略，不按 0 补。',
    )
  } else {
    const tables: ElementLocalEndForces[] = []
    let complete = true
    for (let mode = 0; mode < modesUsed; mode++) {
      const table = rawEndForces[mode]
      if (table === undefined) {
        complete = false
        break
      }
      assertModeForceTable(table, mode)
      const previous = tables[0]
      if (previous !== undefined) assertSameModeForceLayout(previous, table, mode)
      tables.push(table)
    }
    if (complete) {
      endForces = tables
    } else {
      pushFallbackSpectrumAmplitudeOmission(
        omissions,
        'end-forces',
          `逐模端力在前 ${modesUsed} 阶内有缺项：端力幅值整量省略，不按 0 补。`,
      )
    }
  }

  let reactions: readonly Float64Array[] | undefined
  let reactionDofs: Uint32Array | undefined
  let omittedReactionDofs: Uint32Array | undefined
  const rawReactions = modeForces?.reactions
  if (rawReactions === undefined) {
    pushFallbackSpectrumAmplitudeOmission(
      omissions,
      'reactions',
        '内核未提供逐模支座反力恢复（或调用方未传入）：' +
        '不能由位移幅值反推支座反力幅值，反力幅值整量省略。',
    )
  } else if (rawReactions.length < modesUsed) {
    pushFallbackSpectrumAmplitudeOmission(
      omissions,
      'reactions',
        `逐模支座反力只覆盖 ${rawReactions.length} 阶，少于本次使用的 ${modesUsed} 阶：` +
        '反力幅值整量省略，不按 0 补。',
    )
  } else {
    const vectors: Float64Array[] = []
    let complete = true
    for (let mode = 0; mode < modesUsed; mode++) {
      const vector = rawReactions[mode]
      if (vector === undefined) {
        complete = false
        break
      }
      if (vector.length !== ndof) {
        throw new Error(
          `逐模支座反力第 ${mode + 1} 阶长度 ${vector.length} 与总自由度数 ${ndof} 不一致：` +
            '拒绝按错位数据组合反力幅值。',
        )
      }
      vectors.push(vector)
    }
    if (complete) {
      reactions = vectors
      reactionDofs = modeForces?.reactionDofs
      omittedReactionDofs = modeForces?.omittedReactionDofs
      if (omittedReactionDofs !== undefined && omittedReactionDofs.length > 0) {
        pushSpectrumAmplitudeOmission(omissions, {
          quantity: 'reactions',
          reason:
            '部分支座反力自由度（如弹簧支座）未纳入逐模反力恢复：' +
            '这些分量在反力表里为 0 只是省略值，不代表反力为 0。',
        })
      }
    } else {
      pushFallbackSpectrumAmplitudeOmission(
        omissions,
        'reactions',
          `逐模支座反力在前 ${modesUsed} 阶内有缺项：反力幅值整量省略，不按 0 补。`,
      )
    }
  }

  return {
    omissions,
    ...(endForces === undefined ? {} : { endForces }),
    ...(reactions === undefined
      ? {}
      : {
          reactions,
          ...(reactionDofs === undefined ? {} : { reactionDofs }),
          ...(omittedReactionDofs === undefined ? {} : { omittedReactionDofs }),
        }),
  }
}

/**
 * 反应谱分析：把模态结果按用户给的谱与组合方法算成峰值位移响应。
 *
 * ## 输入契约
 *
 * - `modal.participation` **必须存在**：没有 `Γ` 就无法把谱值换成模态响应。
 *   缺省时**抛错**而不是用 `Γ=1` 近似——那会把"质量参与"整条链路悄悄去掉；
 * - `options.directions` 至少一条，`dir` 不得重复；
 * - 阶数：`maxModes` 显式给出时用它（受内核返回的 `rank(M)` 限制），
 *   否则按 `targetMassRatio` 自动截断（取"所有已分析方向都达到目标"的最小阶数）；
 * - 累计参与比不足目标：**返回结果 + warning**（"阶数不够"是精度问题，不是失败）。
 *
 * ## 输出口径
 *
 * 逐自由度组合响应是位移（m）；组合结果是**幅值**（非负）。逐自由度分量
 * `φ_j[i]·q_j` 在组合前带符号（CQC 的双线性型需要），组合后取幅值。
 */
export function computeSpectrumResponse(
  modal: ModalOutcome,
  options: SpectrumCombineOptions,
  modeForces?: SpectrumModeForces,
): SpectrumOutcome {
  const participation = modal.participation
  if (participation === undefined) {
    throw new Error(
      '反应谱分析需要模态参与系数（求解器没有返回 modal.participation）：' +
        '没有参与系数 Γ 就无法把谱值换算成模态响应。' +
        '不会用 Γ=1 之类的近似顶替——那会让质量参与与模态截断判断整体失真。' +
        '请升级内核 / 求解器，或改用 modal 分析自行组合。',
    )
  }
  const numDirs = participation.numDirs
  if (numDirs !== 3) {
    throw new Error(
      `模态参与系数的方向数是 ${String(numDirs)}，但反应谱按 X/Y/Z 三个方向定义（应为 3）：` +
        '无法把谱对应到正确的方向分量。',
    )
  }
  const availableModes = Math.min(
    participation.numModes,
    modal.frequencies.length,
    modal.modes.length,
  )
  if (availableModes < 1) {
    throw new Error(
      '模态结果里没有任何可用阶（频率或振型为空）：反应谱分析至少需要一阶模态。',
    )
  }

  const method = options.method
  if (method !== 'SRSS' && method !== 'CQC' && method !== 'ABS') {
    throw new Error(
      `组合方法 ${String(method)} 不支持：只接受 'SRSS'、'CQC'、'ABS'。`,
    )
  }
  const dampingRatio = options.dampingRatio ?? DEFAULT_SPECTRUM_DAMPING_RATIO
  if (!Number.isFinite(dampingRatio) || dampingRatio < 0 || dampingRatio >= 1) {
    throw new Error(
      `CQC 的阻尼比 dampingRatio=${String(dampingRatio)} 非法：必须是 0 ≤ ζ < 1 的有限数` +
        '（缺省 0.05）。ζ ≥ 1 没有物理意义。',
    )
  }
  const targetMassRatio = options.targetMassRatio ?? DEFAULT_SPECTRUM_TARGET_MASS_RATIO
  if (!Number.isFinite(targetMassRatio) || targetMassRatio <= 0 || targetMassRatio > 1) {
    throw new Error(
      `targetMassRatio=${String(targetMassRatio)} 非法：必须是 0 < 目标 ≤ 1 的有限数（缺省 0.9）。`,
    )
  }

  const directions = options.directions
  if (directions === undefined || directions.length === 0) {
    throw new Error(
      '反应谱分析没有给任何方向（responseSpectrum.directions 缺失或为空）：' +
        '谱是本次分析的输入，至少要给一条 { dir, spectrum }。' +
        '本平台不内置任何规范谱，不会替你挑一条。',
    )
  }
  const seenDirs = new Set<number>()
  for (const entry of directions) {
    if (entry.dir !== 0 && entry.dir !== 1 && entry.dir !== 2) {
      throw new Error(
        `方向的 dir=${String(entry.dir)} 非法：只接受 0（X）/ 1（Y）/ 2（Z）。`,
      )
    }
    if (seenDirs.has(entry.dir)) {
      throw new Error(
        `方向 ${SPECTRUM_DIR_LABELS[entry.dir] ?? String(entry.dir)} 出现了多条谱：` +
          '同一方向的多个谱既不是叠加也不是取大，语义只能由调用方决定；' +
          '请合并成一条谱（或分两次分析），不要让平台替你猜。',
      )
    }
    seenDirs.add(entry.dir)
  }

  const warnings: string[] = []
  const requestedDirs = [...seenDirs].sort((a, b) => a - b)

  // ── 阶数：显式 maxModes 优先，否则按累计参与比自动截断 ─────────────
  let modesUsed: number
  if (options.maxModes !== undefined) {
    const maxModes = options.maxModes
    if (!Number.isInteger(maxModes) || maxModes < 1) {
      throw new Error(
        `maxModes=${String(maxModes)} 非法：必须是 ≥ 1 的整数（它决定实际使用多少阶模态）。`,
      )
    }
    if (maxModes > availableModes) {
      modesUsed = availableModes
      warnings.push(
        `maxModes=${maxModes} 超过内核返回的模态阶数 ${availableModes}（rank(M) 的上限）：` +
          `只用了 ${availableModes} 阶。要真正用更多阶，需要更多有质量的自由度或更细的离散化，` +
          '而不是调大这个数字。',
      )
    } else {
      modesUsed = maxModes
    }
  } else {
    // 自动截断：取"所有已分析方向都达到目标"的最小阶数（对多方向偏保守）。
    let needed = 0
    for (let mode = 0; mode < availableModes && needed === 0; mode++) {
      let allReached = true
      for (const dir of requestedDirs) {
        const cumulative = numberAtOrUndefined(
          participation.cumulativeRatios,
          mode * numDirs + dir,
        )
        if (cumulative === undefined || !(cumulative >= targetMassRatio)) {
          allReached = false
          break
        }
      }
      if (allReached) needed = mode + 1
    }
    modesUsed = needed === 0 ? availableModes : needed
  }

  // ── 三个方向的累计参与比（用同一批模态）───────────────────────────
  const massRatioByDir: number[] = []
  for (let dir = 0; dir < 3; dir++) {
    const cumulative = numberAtOrUndefined(
      participation.cumulativeRatios,
      (modesUsed - 1) * numDirs + dir,
    )
    if (cumulative === undefined) {
      throw new Error(
        `模态参与系数的逐阶累计表缺少 [${modesUsed - 1}][${dir}]：` +
          `长度与 ${modesUsed} 阶 × 3 方向不一致，拒绝用残缺数据判断模态截断。`,
      )
    }
    massRatioByDir.push(cumulative)
  }
  for (const dir of requestedDirs) {
    const ratio = massRatioByDir[dir] ?? 0
    if (!(ratio >= targetMassRatio)) {
      warnings.push(
        `方向 ${SPECTRUM_DIR_LABELS[dir] ?? String(dir)} 用 ${modesUsed} 阶的累计质量参与比 ` +
          `${formatRatio(ratio)} < 目标 ${formatRatio(targetMassRatio)}：` +
          '结果可能明显偏小（高阶模态的贡献没被计入）。' +
          '请增大反应谱所引用模态工况的 numModes（或在该反应谱工况上显式给出更大的 maxModes）后重算；' +
          '若已到 rank(M) 仍达不到，模型需要更细的离散化。这是精度警告，不是求解失败。',
      )
    }
  }

  // ── 周期 / 频率（ω = 2πf）───────────────────────────────────────
  const omegas: number[] = []
  const periods: number[] = []
  for (let mode = 0; mode < modesUsed; mode++) {
    const frequency = spectrumNumberAt(
      modal.frequencies,
      mode,
      '频率数组',
    )
    if (!(frequency > 0) || !Number.isFinite(frequency)) {
      throw new Error(
        `第 ${mode + 1} 阶频率 ${String(frequency)} Hz 不能用于反应谱：` +
          '反应谱按周期 T=1/f 取谱值，零频（刚体模态）或非有限频率都没有定义。' +
          '请检查约束是否足够（是否存在自由刚体运动），或减少使用阶数。',
      )
    }
    const omega = 2 * Math.PI * frequency
    omegas.push(omega)
    periods.push(1 / frequency)
  }
  const periodRange = {
    min: Math.min(...periods),
    max: Math.max(...periods),
  }

  // CQC 的相关系数矩阵只依赖频率与 ζ，所有方向共用一份。
  const rho: readonly (readonly number[])[] =
    method === 'CQC'
      ? omegas.map((omegaJ, j) =>
          omegas.map((omegaK, k) => cqcRho(omegaJ, omegaK, dampingRatio, j === k)),
        )
      : []
  let worstNegativeRatio = 0
  const reportNegativeRatio = (relative: number): void => {
    if (relative > worstNegativeRatio) worstNegativeRatio = relative
  }

  const firstModeShape = modal.modes[0]
  if (firstModeShape === undefined) {
    throw new Error('模态结果里没有振型数组：无法计算逐自由度响应。')
  }
  const ndof = firstModeShape.length
  const preparedForces = prepareSpectrumModeForces(modeForces, modesUsed, ndof)

  const byDirection: SpectrumDirectionOutcome[] = []
  for (const entry of directions) {
    const label = `方向 ${SPECTRUM_DIR_LABELS[entry.dir] ?? String(entry.dir)}`
    const spectrum = normalizeSpectrum(entry.spectrum, label)
    const factor = entry.factor ?? 1
    if (!Number.isFinite(factor)) {
      throw new Error(
        `${label} 的多方向合成系数 factor=${String(entry.factor)} 非法：必须是有限数。`,
      )
    }
    if (factor < 0) {
      throw new Error(
        `${label} 的多方向合成系数 factor=${String(factor)} 非法：反应谱结果按正幅值合成，` +
          '方向系数必须 ≥ 0（ADR-0075）。负系数不再支持有符号多方向叠加；' +
          '如需要方向性包络，请显式建立含该 RSA 工况的 linear-add 组合。',
      )
    }
    if (entry.factor === undefined && directions.length > 1) {
      warnings.push(
        `${label} 没有给多方向合成系数（factor），按 1.0 参与合成：` +
          '规范组合系数（例如主方向 + 0.3×次方向）必须由你显式给出——' +
          '平台不内置任何规范值。若本来就该按 1.0，请显式写 factor: 1 以表明这是有意的。',
      )
    }

    const modalResponses: number[] = []
    const spectrumValues: number[] = []
    let outsideCount = 0
    let outsideMin = Infinity
    let outsideMax = -Infinity
    for (let mode = 0; mode < modesUsed; mode++) {
      const period = periods[mode]
      const omega = omegas[mode]
      if (period === undefined || omega === undefined) {
        throw new Error('周期 / 频率数组的下标越界：模态数据不完整。')
      }
      const sampled = interpolateSpectrum(spectrum, period)
      if (sampled.outside) {
        outsideCount++
        outsideMin = Math.min(outsideMin, period)
        outsideMax = Math.max(outsideMax, period)
      }
      const gamma = spectrumNumberAt(
        participation.factors,
        mode * numDirs + entry.dir,
        '参与系数数组',
      )
      // 伪加速度谱 → 模态广义位移（长度量纲）；位移谱直接乘 Γ。
      const q =
        spectrum.kind === 'displacement'
          ? gamma * sampled.value
          : (gamma * sampled.value) / (omega * omega)
      modalResponses.push(q)
      spectrumValues.push(sampled.value)
    }
    const firstPoint = spectrum.points[0]
    const lastPoint = spectrum.points.at(-1)
    if (outsideCount > 0 && firstPoint !== undefined && lastPoint !== undefined) {
      warnings.push(
        `${label}：${outsideCount} 阶的周期落在谱覆盖范围 ` +
          `[${formatSeconds(firstPoint.period)}, ${formatSeconds(lastPoint.period)}] 之外` +
          `（${formatSeconds(outsideMin)} … ${formatSeconds(outsideMax)}），` +
          '已按最近端点值常数外推。谱数据没有覆盖那些周期，结果只在"外推等于真值"的前提下成立；' +
          '请补齐谱数据（或减少使用阶数）后重算。',
      )
    }

    // 标量组合（对 q_j 直接组合，任务口径）。
    const scalarForm =
      method === 'CQC' ? cqcForm(rho, modalResponses) : 0
    if (method === 'CQC') {
      const scale = modalResponses.reduce((sum, value) => sum + value * value, 0)
      const relative = scale > 0 ? -scalarForm / scale : 0
      if (relative > worstNegativeRatio) worstNegativeRatio = relative
    }

    // 逐自由度组合：先取每个振型在该自由度的模态位移 φ_j[i]·q_j，再按方法组合。
    const combos = combinePerDof(
      method,
      rho,
      modal.modes,
      modalResponses,
      modesUsed,
      ndof,
      reportNegativeRatio,
    )
    let maxDisplacement = 0
    for (const value of combos) {
      const magnitude = Math.abs(value)
      if (magnitude > maxDisplacement) maxDisplacement = magnitude
    }

    // 正幅值端力 / 反力：与位移完全同一套模态组合与方向系数（ADR-0075）。
    let endForceAmplitude: SpectrumAmplitudeEndForces | undefined
    if (preparedForces.endForces !== undefined) {
      const reference = preparedForces.endForces[0]
      if (reference === undefined) {
        throw new Error('逐模端力缺少第 1 阶：无法形成端力幅值。')
      }
      const values = combinePerComponent(
        method,
        rho,
        preparedForces.endForces.map((table) => table.values),
        modalResponses,
        modesUsed,
        reference.values.length,
        '逐模端力',
        reportNegativeRatio,
      )
      endForceAmplitude = {
        values,
        offsets: reference.offsets,
        elementIds: reference.elementIds,
        bases: reference.bases,
        types: reference.types,
      }
    }
    let reactionAmplitude: Float64Array | undefined
    if (preparedForces.reactions !== undefined) {
      reactionAmplitude = combinePerComponent(
        method,
        rho,
        preparedForces.reactions,
        modalResponses,
        modesUsed,
        ndof,
        '逐模支座反力',
        reportNegativeRatio,
      )
    }
    const directionAmplitude: SpectrumAmplitude = {
      omissions: preparedForces.omissions,
      ...(endForceAmplitude === undefined ? {} : { endForces: endForceAmplitude }),
      ...(reactionAmplitude === undefined ? {} : { reactions: reactionAmplitude }),
      ...(preparedForces.reactionDofs === undefined
        ? {}
        : { reactionDofs: preparedForces.reactionDofs }),
      ...(preparedForces.omittedReactionDofs === undefined
        ? {}
        : { omittedReactionDofs: preparedForces.omittedReactionDofs }),
    }

    byDirection.push({
      dir: entry.dir,
      factor,
      modesUsed,
      massRatio: massRatioByDir[entry.dir] ?? 0,
      spectrumMax: Math.max(...spectrumValues),
      modalResponses,
      combinedScalar:
        method === 'ABS'
          ? modalResponses.reduce((sum, value) => sum + Math.abs(value), 0)
          : method === 'CQC'
            ? Math.sqrt(Math.max(scalarForm, 0))
            : Math.sqrt(
                modalResponses.reduce((sum, value) => sum + value * value, 0),
              ),
      combos,
      maxDisplacement,
      amplitude: directionAmplitude,
    })
  }

  if (worstNegativeRatio > CQC_NEGATIVE_TOLERANCE) {
    warnings.push(
      'CQC 组合的二次型在数值上出现负值（相对偏差 ' +
        `${worstNegativeRatio.toExponential(2)}，已按 0 处理）：` +
        '相关系数矩阵理论上半正定，出现明显负值说明模态频率/阻尼数据异常' +
        '（例如近简并模态与极小阻尼）。这份结果应按"近似 SRSS"看待，' +
        '并核对模态频率与阻尼比。',
    )
  }

  // ── 多方向合成：combined = Σ factor_d · combos_d（系数由用户给）────────
  const combined = new Float64Array(ndof)
  for (const direction of byDirection) {
    const scale = direction.factor
    for (let index = 0; index < ndof; index++) {
      const contribution = direction.combos[index]
      if (contribution === undefined) {
        throw new Error(
          `方向 ${SPECTRUM_DIR_LABELS[direction.dir] ?? String(direction.dir)} 的逐自由度响应 ` +
            `长度不足（下标 ${index}）：各方向响应长度必须一致（= 总自由度数 ${ndof}）。`,
        )
      }
      combined[index] = (combined[index] ?? 0) + scale * contribution
    }
  }

  // ── 多方向合成正幅值端力 / 反力：与位移共用同一组方向系数 ─────────────
  const combinedOmissions: SpectrumAmplitudeOmission[] = [...preparedForces.omissions]
  let combinedEndForces: SpectrumAmplitudeEndForces | undefined
  const endForceTables = byDirection.map((direction) => direction.amplitude.endForces)
  const endForceCount = endForceTables.filter((table) => table !== undefined).length
  if (endForceCount === byDirection.length) {
    const reference = endForceTables[0]
    if (reference === undefined) {
      throw new Error('逐方向端力幅值缺少第 1 个方向：无法形成多方向合成端力。')
    }
    const values = new Float64Array(reference.values.length)
    for (let directionIndex = 0; directionIndex < byDirection.length; directionIndex++) {
      const direction = byDirection[directionIndex]
      const table = endForceTables[directionIndex]
      if (direction === undefined || table === undefined) {
        throw new Error('逐方向端力幅值不完整：无法形成多方向合成端力。')
      }
      if (
        table.values.length !== reference.values.length ||
        table.elementIds.length !== reference.elementIds.length ||
        table.offsets.length !== reference.offsets.length
      ) {
        throw new Error('各方向的端力幅值表长度/CSR 布局不一致：无法形成多方向合成端力。')
      }
      for (let index = 0; index < values.length; index++) {
        values[index] =
          (values[index] ?? 0) + direction.factor * (table.values[index] ?? 0)
      }
    }
    combinedEndForces = {
      values,
      offsets: reference.offsets,
      elementIds: reference.elementIds,
      bases: reference.bases,
      types: reference.types,
    }
  } else if (endForceCount > 0) {
    pushSpectrumAmplitudeOmission(combinedOmissions, {
      quantity: 'end-forces',
      reason: '并非所有已分析方向都提供端力幅值：无法形成多方向合成端力，整量省略。',
    })
  }

  let combinedReactions: Float64Array | undefined
  const reactionVectors = byDirection.map((direction) => direction.amplitude.reactions)
  const reactionCount = reactionVectors.filter((vector) => vector !== undefined).length
  if (reactionCount === byDirection.length) {
    const reference = reactionVectors[0]
    if (reference === undefined) {
      throw new Error('逐方向反力幅值缺少第 1 个方向：无法形成多方向合成反力。')
    }
    const values = new Float64Array(reference.length)
    for (let directionIndex = 0; directionIndex < byDirection.length; directionIndex++) {
      const direction = byDirection[directionIndex]
      const vector = reactionVectors[directionIndex]
      if (direction === undefined || vector === undefined) {
        throw new Error('逐方向反力幅值不完整：无法形成多方向合成反力。')
      }
      if (vector.length !== reference.length) {
        throw new Error('各方向的反力幅值长度不一致：无法形成多方向合成反力。')
      }
      for (let index = 0; index < values.length; index++) {
        values[index] = (values[index] ?? 0) + direction.factor * (vector[index] ?? 0)
      }
    }
    combinedReactions = values
  } else if (reactionCount > 0) {
    pushSpectrumAmplitudeOmission(combinedOmissions, {
      quantity: 'reactions',
      reason: '并非所有已分析方向都提供反力幅值：无法形成多方向合成反力，整量省略。',
    })
  }

  const combinedAmplitude: SpectrumAmplitude = {
    omissions: combinedOmissions,
    ...(combinedEndForces === undefined ? {} : { endForces: combinedEndForces }),
    ...(combinedReactions === undefined ? {} : { reactions: combinedReactions }),
    ...(combinedReactions === undefined || preparedForces.reactionDofs === undefined
      ? {}
      : { reactionDofs: preparedForces.reactionDofs }),
    ...(combinedReactions === undefined || preparedForces.omittedReactionDofs === undefined
      ? {}
      : { omittedReactionDofs: preparedForces.omittedReactionDofs }),
  }

  return {
    method,
    dampingRatio,
    modesUsed,
    massRatioByDir,
    targetMassRatio,
    periodRange,
    byDirection,
    combined,
    directionalFactors: directions.map((entry) => ({
      dir: entry.dir,
      factor: entry.factor ?? 1,
    })),
    warnings,
    amplitude: combinedAmplitude,
  }
}

/** 越界时返回 `undefined`（用于"数据缺项"与"数值为 0"必须区分的判断）。 */
function numberAtOrUndefined(
  values: { readonly [index: number]: number | undefined },
  index: number,
): number | undefined {
  return values[index]
}

/** `ρ` 的二次型 `ΣΣρ_jk q_j q_k`（CQC 专用；调用方保证 method 是 CQC）。 */
function cqcForm(rho: readonly (readonly number[])[], values: readonly number[]): number {
  let total = 0
  for (let j = 0; j < values.length; j++) {
    const qj = values[j] ?? 0
    const row = rho[j]
    if (row === undefined) continue
    for (let k = 0; k < values.length; k++) {
      const qk = values[k] ?? 0
      const coefficient = row[k] ?? 0
      total += coefficient * qj * qk
    }
  }
  return total
}

/**
 * 逐分量组合 `r_i`：把 `m_j[i]·q_j` 按方法组合。
 *
 * - SRSS：`√Σ(m_j[i]q_j)²`；
 * - ABS：`Σ|m_j[i]q_j|`；
 * - CQC：`√ΣΣρ_jk m_j[i]q_j m_k[i]q_k`。
 *
 * 位移用 `m_j = φ_j`；端力/反力幅值用内核恢复的未缩放逐模量。三者共用这一份
 * 公式，避免第二套 SRSS/CQC/ABS 实现。
 */
export function combinePerComponent(
  method: 'SRSS' | 'CQC' | 'ABS',
  rho: readonly (readonly number[])[],
  modeVectors: readonly Float64Array[],
  modalResponses: readonly number[],
  modesUsed: number,
  componentCount: number,
  label: string,
  reportNegative?: (relative: number) => void,
): Float64Array {
  const out = new Float64Array(componentCount)
  if (method === 'CQC') {
    // 先取 m_j·q_j，避免在内层循环里重复乘同一个标量。
    const scaled: number[][] = []
    for (let mode = 0; mode < modesUsed; mode++) {
      const vector = modeVectors[mode]
      if (vector === undefined) {
        throw new Error(`缺少第 ${mode + 1} 阶${label}：无法计算逐分量组合响应。`)
      }
      if (vector.length !== componentCount) {
        throw new Error(
          `第 ${mode + 1} 阶${label}长度 ${vector.length} 与分量数 ${componentCount} 不一致：` +
            '拒绝按错位的数据组合响应。',
        )
      }
      const qRaw = modalResponses[mode]
      if (qRaw === undefined || !Number.isFinite(qRaw)) {
        throw new Error(
          `第 ${mode + 1} 阶${label}的模态响应 ${String(qRaw)} 不是有限数值：` +
            '拒绝组合出 NaN / Infinity。',
        )
      }
      for (let index = 0; index < componentCount; index++) {
        const value = vector[index]
        if (value === undefined || !Number.isFinite(value)) {
          throw new Error(
            `第 ${mode + 1} 阶${label}在下标 ${index} 的值 ${String(value)} 不是有限数值：` +
              '拒绝组合出 NaN / Infinity。',
          )
        }
      }
      const q = qRaw
      const row = new Array<number>(componentCount)
      for (let index = 0; index < componentCount; index++) {
        row[index] = (vector[index] ?? 0) * q
      }
      scaled.push(row)
    }
    for (let j = 0; j < modesUsed; j++) {
      const rowJ = scaled[j]
      if (rowJ === undefined) continue
      for (let k = 0; k < modesUsed; k++) {
        const rowK = scaled[k]
        if (rowK === undefined) continue
        const coefficient = rho[j]?.[k] ?? 0
        if (coefficient === 0) continue
        for (let index = 0; index < componentCount; index++) {
          const current = out[index] ?? 0
          out[index] = current + coefficient * (rowJ[index] ?? 0) * (rowK[index] ?? 0)
        }
      }
    }
    if (reportNegative !== undefined) {
      for (let index = 0; index < componentCount; index++) {
        const raw = out[index] ?? 0
        if (raw >= 0) continue
        let scale = 0
        for (let mode = 0; mode < modesUsed; mode++) {
          const value = scaled[mode]?.[index] ?? 0
          scale += value * value
        }
        if (scale > 0) reportNegative(-raw / scale)
      }
    }
    for (let index = 0; index < componentCount; index++) {
      out[index] = Math.sqrt(Math.max(out[index] ?? 0, 0))
    }
    return out
  }

  if (method === 'ABS') {
    for (let mode = 0; mode < modesUsed; mode++) {
      const vector = modeVectors[mode]
      if (vector === undefined) throw new Error(`缺少第 ${mode + 1} 阶${label}。`)
      if (vector.length !== componentCount) {
        throw new Error(
          `第 ${mode + 1} 阶${label}长度 ${vector.length} 与分量数 ${componentCount} 不一致。`,
        )
      }
      const qRaw = modalResponses[mode]
      if (qRaw === undefined || !Number.isFinite(qRaw)) {
        throw new Error(
          `第 ${mode + 1} 阶${label}的模态响应 ${String(qRaw)} 不是有限数值：` +
            '拒绝组合出 NaN / Infinity。',
        )
      }
      for (let index = 0; index < componentCount; index++) {
        const value = vector[index]
        if (value === undefined || !Number.isFinite(value)) {
          throw new Error(
            `第 ${mode + 1} 阶${label}在下标 ${index} 的值 ${String(value)} 不是有限数值：` +
              '拒绝组合出 NaN / Infinity。',
          )
        }
      }
      const q = qRaw
      for (let index = 0; index < componentCount; index++) {
        const current = out[index] ?? 0
        out[index] = current + Math.abs((vector[index] ?? 0) * q)
      }
    }
    return out
  }

  // SRSS
  for (let mode = 0; mode < modesUsed; mode++) {
    const vector = modeVectors[mode]
    if (vector === undefined) throw new Error(`缺少第 ${mode + 1} 阶${label}。`)
    if (vector.length !== componentCount) {
      throw new Error(
        `第 ${mode + 1} 阶${label}长度 ${vector.length} 与分量数 ${componentCount} 不一致。`,
      )
    }
    const qRaw = modalResponses[mode]
    if (qRaw === undefined || !Number.isFinite(qRaw)) {
      throw new Error(
        `第 ${mode + 1} 阶${label}的模态响应 ${String(qRaw)} 不是有限数值：` +
          '拒绝组合出 NaN / Infinity。',
      )
    }
    for (let index = 0; index < componentCount; index++) {
      const value = vector[index]
      if (value === undefined || !Number.isFinite(value)) {
        throw new Error(
          `第 ${mode + 1} 阶${label}在下标 ${index} 的值 ${String(value)} 不是有限数值：` +
            '拒绝组合出 NaN / Infinity。',
        )
      }
    }
    const q = qRaw
    for (let index = 0; index < componentCount; index++) {
      const component = (vector[index] ?? 0) * q
      const current = out[index] ?? 0
      out[index] = current + component * component
    }
  }
  for (let index = 0; index < componentCount; index++) out[index] = Math.sqrt(out[index] ?? 0)
  return out
}

/**
 * 逐自由度位移组合：把 `φ_j[i]·q_j` 按方法组合。
 *
 * 保留旧入口名，内部复用 {@link combinePerComponent}，与端力/反力幅值使用同一份
 * SRSS / CQC / ABS 公式。
 */
function combinePerDof(
  method: 'SRSS' | 'CQC' | 'ABS',
  rho: readonly (readonly number[])[],
  modes: readonly Float64Array[],
  modalResponses: readonly number[],
  modesUsed: number,
  ndof: number,
  reportNegative?: (relative: number) => void,
): Float64Array {
  return combinePerComponent(
    method,
    rho,
    modes,
    modalResponses,
    modesUsed,
    ndof,
    '振型',
    reportNegative,
  )
}

/** 参与比的展示文本（保留 4 位有效数字即可判断"差多少"）。 */
function formatRatio(value: number): string {
  return Number.isFinite(value) ? value.toFixed(4) : String(value)
}

/** 秒的展示文本（谱点常用 0.01–10 s，保留 4 位小数足够）。 */
function formatSeconds(value: number): string {
  return `${value.toFixed(4)} s`
}
