/**
 * 分析模型 IR —— 结构域的求解语义契约。
 *
 * ⚠️ **这里只有求解器认识的东西。**
 * 按 [ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)，
 * 梁、墙、柱、洞口、轴网、层**不得**出现在本文件中——
 * 它们属于**工程模型**（L2 专业模型），通过派生规则映射到这里的单元类型。
 *
 * 术语依 [terminology](../../../docs/terminology.md)：
 * 结点 `node`、单元 `element`、约束 `constraint`、荷载工况 `load case`。
 */

import type {
  AnalysisType,
  CaseSpecFor,
  CaseType,
  DocumentLoadCombination,
  LocalAxes,
  ResponseSpectrumCaseSpec,
  ResponseSpectrumSpec,
  SpectrumDirectionInput,
  SpectrumCombineOptions,
  TimeSeriesPoint,
} from './document.ts'

/**
 * 分析结点。
 *
 * 结点是**求解点**，携带坐标与自由度；它不是工程上的"节点"
 * （构件交汇的物理区域，那是 `joint`）。
 */
export interface AnalysisNode {
  /** 结点编号，模型内唯一。 */
  readonly id: number
  /** 坐标（米）。二维模型用 z = 0。 */
  readonly coords: readonly [number, number, number]
  /**
   * 结点**附加集中质量**（6 分量，kg / kg·m²），来自文档的 `Joint.mass`。
   *
   * 它只对需要质量矩阵的工况有作用；缺省 = 该结点没有附加质量。求解器按
   * 非零分量逐项调用内核 `addNodalMass`，与单元 lumped mass、质量源按荷载
   * 样式转出的节点质量叠加。
   */
  readonly mass?: readonly [number, number, number, number, number, number]
}

/**
 * 端部可释放的**平动**自由度。
 *
 * 名称对应 `frame3d` 局部自由度顺序 `[du, dv, dw, ru, rv, rw]` 中的前三个：
 * `du` 为沿杆轴（轴力），`dv` / `dw` 为局部 v / w 向剪力。
 */
export type TranslationDof = 'du' | 'dv' | 'dw'

/**
 * 端部可释放的**转动**自由度。
 *
 * 名称对应 `frame3d` 局部自由度顺序 `[du, dv, dw, ru, rv, rw]` 中的后三个：
 * `ru` 为扭转，`rv` / `rw` 为绕局部 v / w 轴的弯曲转动。
 */
export type RotationDof = 'ru' | 'rv' | 'rw'

/**
 * 端部可释放的任意自由度（平动 + 转动，共 6 个）。
 *
 * 两端各 6 个独立开关，合计 12 个——与 femrs `frame3d` 的
 * `Releases3D`（每端 6 位掩码）一一对应。`frame3d` 是**唯一**带端部释放入口的
 * 单元类型；其它单元类型带 `releases` 会被校验显式拒绝。
 */
export type ReleaseDof = TranslationDof | RotationDof

/**
 * 单元两端的释放（每端 6 个独立分量，共 12 个）。
 *
 * 「释放」= 该端在该自由度上**不传递**对应的端内力，即该自由度上的端内力为 0。
 * 只列需要释放的分量，未列出的按刚接处理。对应关系（局部坐标）：
 *
 * | 分量 | 自由度 | 释放后恒为 0 的端内力 |
 * |---|---|---|
 * | `du` | 沿杆轴平动 | 轴力 `N` |
 * | `dv` | 局部 v 向平动 | 剪力 `V_v` |
 * | `dw` | 局部 w 向平动 | 剪力 `V_w` |
 * | `ru` | 绕杆轴转动 | 扭矩 `T` |
 * | `rv` | 绕局部 v 转动 | 弯矩 `M_v` |
 * | `rw` | 绕局部 w 转动 | 弯矩 `M_w` |
 *
 * ## 允许 / 禁止组合（机构限制）
 *
 * 内核用静力凝聚消去被释放的自由度；释放后该方向两端都没有力边界，就是机构，
 * 必须在校验层拒绝（`element-release-mechanism`），不能留给求解器报"矩阵奇异"：
 *
 *  - ❌ 两端同时释放**同一平动分量**（`du` / `dv` / `dw`）→ 该方向刚体平移；
 *  - ❌ 两端同时释放**扭转** `ru` → 绕杆轴刚体转动；
 *  - ✅ 两端同时释放**弯曲**（`rv` / `rw`）→ 标准两端铰接；
 *  - ✅ 只释放一端任意分量、或一端平动 + 另一端弯曲 → 只要单元内部 `K_bb` 非奇异。
 *
 * ## 分析类型支持
 *
 *  - ✅ **线性静力**、**模态**、**瞬态**：模型层同一套凝聚后的 `K`，自动支持；
 *    影响线/移动荷载（若后续接通）也走同一 `addFrame3D` 路径；
 *  - ✅ **P-Δ**：线性单元路径可用，但内核 `K_g` 没有做释放凝聚，
 *    **混合释放**（同一结点部分相邻单元释放、部分不释放）fail-closed
 *    （内核报 `INVALID_MODEL`）；全部相邻单元都释放的 `Released` 自由度仍剔除；
 *  - ❌ **几何非线性静力 / 弧长法 / 施工阶段**：适配层显式拒绝任何释放
 *    （共旋/塑性铰单元没有铰参数），请改用线性静力或拆结点。
 *
 * ⚠️ 释放是**构件端**的语义，与「节点交汇处铰接」不是一回事：同一结点上
 * "梁端铰接、柱刚接"是正常的铰接节点，不需要拆结点（内核 `Conflict` 状态允许）。
 * 但简支梁必须用**多个单元**建模——单个两端铰接单元没有横向刚度。
 *
 * > **顺序约定**：同一端内各自由度的**顺序不构成语义**，但派生侧必须按
 * > `ux、uy、uz、rx、ry、rz` 的固定顺序输出。理由：`inputHash` 按原样哈希数组
 * > （不重排，以免重新引入手维护的规范化清单），固定输出顺序才能让等价模型得到
 * > 同一哈希。
 */
export interface ElementReleases {
  /** i 端（{@link AnalysisElement.nodes} 的第一个结点）释放的自由度。 */
  readonly i?: readonly ReleaseDof[]
  /** j 端（{@link AnalysisElement.nodes} 的第二个结点）释放的自由度。 */
  readonly j?: readonly ReleaseDof[]
}

/**
 * 分析单元。
 *
 * 一个单元是**离散化的选择**，不是物理构件。
 * 一根深梁可能被派生为 1 个 `frame3d`、若干 `shell4`，或 `solid8`——
 * 那是建模规则的决定，不是单元类型的属性。
 */
export interface AnalysisElement {
  /** 单元编号，模型内唯一。 */
  readonly id: number
  /**
   * 单元类型标识。
   *
   * 必须在**单元类型注册表**中已登记——否则模型不可解，
   * 校验会显式失败。
   */
  readonly type: string
  /**
   * 连接的结点编号。
   *
   * **顺序有意义**：决定局部坐标轴向与端部（第一结点为 i 端）。
   */
  readonly nodes: readonly number[]
  /** 材料标识，引用共享材料身份。 */
  readonly material?: string
  /**
   * 单元属性（截面等），由单元类型自行解释。
   *
   * ⚠️ 值必须是 **JSON 可序列化的普通数据**（普通对象/数组/数字/字符串/布尔），
   * 禁止塞 `Map`/`Set`/`Date`/类实例——整个 IR 要参与 `inputHash` 计算，
   * 非普通对象无法被规范化，会显式失败（而不是静默折成 `{}`）。
   */
  readonly props?: Readonly<Record<string, unknown>>
  /**
   * 端部释放（每端 6 个分量，共 12 个）。
   *
   * 不提供表示两端刚接。语义、禁止组合与分析类型支持见 {@link ElementReleases}；
   * 只有 `frame3d` 有释放入口，其它单元类型带非空释放会被校验显式拒绝。
   * 求解器表达不了某个释放组合时**必须显式失败**，不得部分忽略。
   */
  readonly releases?: ElementReleases
}

/**
 * **结点局部坐标系**（IR 形态；ADR-0057 §3）。
 *
 * 与文档层 `Joint.csys` / v6 `Support.axes` **同一表示**（不引入第二套）：
 * 三行是局部 x/y/z 轴在全局中的方向余弦，派生原样汇总、不归一化不重构。
 *
 * ## 与 femrs 内核逐条一致的语义
 *
 * 结点出现在本表中时，**约束类量按局部系解释**：
 *  - {@link Restraint.fixed} / {@link Restraint.springs} / {@link Restraint.settlement}；
 *  - `LoadCase.prescribedDisplacements[].values`。
 *
 * 而 **{@link LoadEntry}（结点集中力 / 力矩）恒全局**——内核的结点力入口没有
 * 旋转概念，派生在投影文档时已经把它旋转到全局（ADR-0057 §4）。两层共用同一
 * 口径，适配层不得再旋转一次。
 *
 * 缺省（或结点不在本表中）= 全局坐标轴。同一结点**至多一条**记录：坐标基是
 * 结点属性，两套轴就是两套真相。
 */
export interface NodeLocalAxes {
  /** 结点 id（与 `model.nodes[].id` 同一空间）。 */
  readonly node: number
  /** 局部 x/y/z 轴在全局中的方向余弦（右手单位正交基）。 */
  readonly axes: LocalAxes
}

/**
 * 结点自由度约束。
 *
 * 三条约束来源同属一个结构，而不是拆成 `Restraint[]` + `SupportSpring[]` +
 * `PrescribedDisplacement[]` 三张表：
 *
 *  - 它们作用在**同一个结点、同一组自由度**上，彼此之间还有**互斥关系**
 *    （同一自由度既约束又加弹簧在物理上矛盾，内核会报 `INVALID_MODEL`）；
 *    拆表就要在每个求解器里重新做"按节点+自由度对齐"，迟早会有一处漏掉；
 *  - 三者都是**机械量**（掩码 / 刚度 / 位移值），不是工程层的意图，
 *    一起进 `inputHash` 才能保证"改了沉降就失效旧结果"；
 *  - 派生层的一个 `JointSupport` 正好产出一条 `Restraint`，拆表会让"一个支座"
 *    在 IR 里变成两条互不知情的记录。
 *
 * 三者可以**同时出现**，但同一自由度上不能既是"约束"（`fixed` 位或非零
 * `settlement`）又带非零 `springs`。
 *
 * ## 坐标系
 *
 * 约束分量按**全局**轴解释；若该结点在 {@link AnalysisModel.nodeAxes} 中给出
 * 局部基，则 `fixed` 掩码 / `springs` / `settlement` 的分量改按**该局部系**
 * 解释（与 femrs 内核 `setNodeAxes` 的顺序语义一致：先设轴、再下约束）。
 */
export interface Restraint {
  /** 约束作用的结点。 */
  readonly node: number
  /**
   * 固定自由度掩码。
   *
   * 第 `i` 位为 1 表示第 `i` 个自由度被固定（约束值 = 0）。
   * 掩码必须落在模型自由度的位宽内，否则校验失败。
   *
   * 与 {@link Restraint.settlement} 重叠时**指定位移优先**：内核
   * `setConstraint` 直接写值，0 值约束与固定完全等价。
   */
  readonly fixed: number
  /**
   * 弹簧支座刚度，按自由度给出（长度 = 模型自由度）。
   *
   * - 第 `0..2` 个分量是平动刚度，单位 **N/m**；
   * - 第 `3..5` 个分量是转动刚度，单位 **N·m/rad**；
   * - `0` 表示该自由度**没有弹簧**（不是"无穷大刚度"），可整向量原样传给
   *   支持"0 = 不连接"语义的内核；
   * - 刚度必须是非负有限数：负刚度会让结构自激失稳。
   *
   * 弹簧只给该自由度的刚度**对角**加项，不是单元、不产生 `f_int`；
   * 其反力见结果契约的 `CaseResult.springForces`。
   *
   * ⚠️ 同一自由度不能既是约束（`fixed` 位为 1，或 `settlement` 非零）又带
   * 非零弹簧——内核报 `INVALID_MODEL`。这是物理矛盾（被强制的点再挂弹簧没有
   * 意义），文档校验应在打开文档时就报出，而不是等求解。
   */
  readonly springs?: readonly number[]
  /**
   * 指定位移（支座沉降 / 强制位移），按自由度给出（长度 = 模型自由度）。
   *
   * 单位随自由度：平动为 **m**、转动为 **rad**。正方向由**结点局部系**决定
   * （{@link AnalysisModel.nodeAxes}）：结点没有局部基时沿该分量的**全局正方向**，
   * 有局部基时沿对应的**局部轴正方向**；派生**不替用户翻转符号**：
   *
   * > 全局 Z 向上、无局部基时，向下沉降 `δ` 应写 `settlement[2] = -δ`；
   * > 水平沉降沿 +X 写正值。文档层 `JointSupport.settlement` 用的是同一约定，
   * > 派生原样转写。
   *
   * 非零分量表示该自由度的位移被**强约束**为该值（等价于 `fixed` 位 + 指定的
   * 约束值）；`0` 表示"该分量没有指定沉降"，是否固定由 `fixed` 位决定。
   * 与 `fixed` 位重叠时指定位移覆盖 0（内核 `setConstraint` 覆盖旧值）。
   *
   * ⚠️ 模型级沉降是**所有工况共用**的基线。若某条工况的
   * {@link PrescribedDisplacement} 在同一结点同一自由度给了非零值，适配层在
   * 模型级约束之后写 `setConstraint`，**工况值覆盖**模型级值（不是相加）；
   * 工况值给 0 表示"该分量未指定"，不覆盖模型级沉降。
   *
   * 所有分量必须有限：`NaN` / `Infinity` 会让整张位移向量变成 NaN。
   */
  readonly settlement?: readonly number[]
}

/**
 * 结点集中力/力矩。
 *
 * **恒全局**：分量沿全局轴，且**不受** {@link AnalysisModel.nodeAxes} 影响。
 * 这与 femrs 内核一致（结点力入口没有旋转概念）；文档层的结点荷载分量可能在
 * 结点局部系里书写，但派生是唯一换算点——投影进 IR 时已经旋转到全局
 * （ADR-0057 §4）。适配层不得再按 `nodeAxes` 旋转一次，否则方向错两次。
 */
export interface LoadEntry {
  readonly node: number
  /** 作用的自由度序号，从 0 开始（全局自由度基）。 */
  readonly dof: number
  readonly value: number
}

/**
 * **等效端节点力**的溯源记录：一条沿杆轴的分布荷载被折算成两端集中力后，
 * 在这里写清"哪条文档荷载、哪段单元、折算出多少"。
 *
 * ## 为什么需要它（而不是只把 LoadEntry 塞进 `forces`）
 *
 * 竖杆 / 斜杆上的世界重力线荷载在杆轴上有分量，直接丢掉会让结果偏小。
 * 线荷载的 `gravity` / `global-*` 路径目前仍把它折算成**等效端节点力**
 * （`frame3d` 已有真实轴向入口，但该路径尚未切换；`local-u` 线荷载直接写
 * `components[0]`，走内核真实轴向）：
 * 对沿局部 +x、按 `qx(s) = qx1 + (qx2−qx1)·s/L` 线性变化的轴向分布力，
 * 一致节点荷载为
 *
 * ```text
 * F_i = L·(2·qx1 + qx2)/6        F_j = L·(qx1 + 2·qx2)/6
 * ```
 *
 * 均布时两端各 `qx·L/2`。这两个力按单元局部 +x 的方向（`e1` 的全局分量）
 * 写进 {@link LoadCase.forces}——与真实施加的结点力**逐位相同**。
 *
 * ## 这是**等效**，不是内核原生轴向分布荷载
 *
 * 等效端力只保证**节点平衡与总荷载一致**：总合力 `(qx1+qx2)/2·L`、两端节点
 * 受力与一致节点荷载向量相同。它**不**表达沿杆长连续分布的轴向力，所以：
 *
 *  - 杆件自身的轴向内力分布（固定端力那部分）与真实分布荷载不同，内力图 /
 *    应力恢复不包含这部分；
 *  - 端部释放（`ux`）与二阶效应下的荷载路径也不会与原生分布荷载完全一致。
 *
 * 因此 IR 必须明确记录这份等效（而不是让 `forces` 里凭空多出两条力），
 * 结果标签 / 派生信息也说明它。本字段**不参与求解**：适配层只读 `forces`，
 * 求的是"两个端节点各受多少力"；本字段给审计、计算书与 UI 留可追溯的来源。
 *
 * ## 为什么 `nodeForces` 与 `forces` 重复
 *
 * 重复是为了让一条记录**自包含**：读 IR 的人不必再从 `forces` 里按 node/dof
 * 反推"这两条力是哪条荷载折算来的"。IR 校验会核对每个 `nodeForces` 条目都
 * 真实存在于 `forces`（`equivalent-load-force-missing`），两者不会静默漂移。
 *
 * ## 当前范围
 *
 * 只有 `kind: 'line-axial'`（`LineLoad` 的 `direction: 'gravity'` 在竖杆 /
 * 斜杆上的轴向分量）。`frame3d` 之外的单元没有这条路径；`local-x` 线荷载
 * 仍在派生期显式拒绝（用户显式要求轴向分布时不做自动等效，避免把"我就是要
 * 分布"偷换成"两端的集中力"）。
 */
export interface EquivalentNodalLoad {
  /** 等效形式；当前只有沿杆轴分布力的等效端力。 */
  readonly kind: 'line-axial'
  /** 文档构件 id（溯源用；`element` 才是求解空间的 id）。 */
  readonly member: number
  /** 被等效的单元 id（分段构件逐段一条）。 */
  readonly element: number
  /** 该段单元的长度（m）；等效端力按它积分。 */
  readonly length: number
  /** 轴向分布力在 i 端的集度（N/m，沿单元局部 +u；可为负）。 */
  readonly qu1: number
  /** 轴向分布力在 j 端的集度（N/m）；缺省 = 与 `qu1` 相同（均布）。 */
  readonly qu2?: number
  /**
   * 已写进 {@link LoadCase.forces} 的等效端节点力（全局分量，N）。
   *
   * 每个条目的 `node` 必须是该单元的两端点之一、`dof` 是平动自由度；
   * 求和（按 dof 向量）等于总轴向力 `(qx1+qx2)/2·L` 沿单元局部 +x 的向量。
   */
  readonly nodeForces: readonly LoadEntry[]
}

/**
 * 结点上的**时间序列荷载**（时程分析用）。
 *
 * 与 {@link LoadEntry} 的区别是"值随时间变化"：`LoadEntry` 是静力分析的常量值，
 * 时程分析的荷载必须给出时间历程，否则"动力分析"只剩一个常量外载，
 * 解出来的是静力题的暂态过程。
 *
 * 四种时程由内核 `TimeSeries` 原样定义（`femrs/crates/fem-core/src/transient.rs`）：
 *
 * | `kind` | 含义 | 用到哪些字段 |
 * |---|---|---|
 * | `const` | 常量 `a` | `a` |
 * | `linear` | `a + b·t` | `a`、`b`（缺省 0） |
 * | `trig` | `a·sin(2πt/b + c)` | `a`、`b`（周期，必须 > 0）、`c`（相位，缺省 0） |
 * | `table` | 离散表格（线性插值、区间外取端点值） | `points` |
 *
 * 正负号沿用 {@link LoadEntry}：沿自由度正向为正。
 * 单位随自由度：平动为 N、转动为 N·m（表格点 `a` 同）。
 */
export interface TimeSeriesLoad {
  /** 作用的结点编号。 */
  readonly node: number
  /** 作用的自由度序号，从 0 开始。 */
  readonly dof: number
  /** 时程类型。 */
  readonly kind: 'const' | 'linear' | 'trig' | 'table'
  /**
   * `const` 的值 / `linear` 的初值 / `trig` 的幅值。
   *
   * 闭式波形必填；`table` 缺省（用 {@link points}）。
   * 必须有限；`NaN` / `Infinity` 会让整条时程结果变成 NaN，内核不会报错。
   */
  readonly a?: number
  /** `linear` 的斜率（1/s）或 `trig` 的周期（s）。`trig` 时必须 > 0。 */
  readonly b?: number
  /** `trig` 的相位（rad）；缺省 0。 */
  readonly c?: number
  /**
   * 表格采样点（`kind: 'table'`；单位同 {@link a}：N / N·m）。
   *
   * 派生负责校验并规范化（≥ 2 点、时间严格递增、≤ 10000 点）；
   * IR 校验会再查一次，因为 IR 可能由调用方手写。
   */
  readonly points?: readonly TimeSeriesPoint[]
}

/**
 * 地面运动（基底加速度，一致激励；ADR-0026 §②）。
 *
 * 求解时每个时间步的荷载向量是
 *
 * ```text
 * f_eff(t) = f_nodal(t) − M · r · a_g(t)
 * ```
 *
 * 由派生从文档工况的 `spec.groundMotion` 转写而来；缺省 = 没有地面运动，
 * 适配层**不调用**任何地面运动入口（既有行为逐位不变）。
 *
 * ⚠️ 单位：`a` / `points[].a` 是**基底加速度 m/s²**，与 {@link TimeSeriesLoad.a}
 * 的 N / N·m 不同。`dof` 是激励方向，适配层映射成内核的 `comp: 0|1|2`。
 */
export interface GroundMotionLoad {
  /** 激励方向：只允许平动（转动地面运动没有工程含义）。 */
  readonly dof: 'UX' | 'UY' | 'UZ'
  /** 时程类型，与 {@link TimeSeriesLoad.kind} 同一套语义。 */
  readonly kind: 'const' | 'linear' | 'trig' | 'table'
  /** 闭式波形的幅值（**m/s²**）。`table` 缺省。 */
  readonly a?: number
  /** `linear` 的斜率（1/s）或 `trig` 的周期（s）。`trig` 时必须 > 0。 */
  readonly b?: number
  /** `trig` 的相位（rad）；缺省 0。 */
  readonly c?: number
  /** 表格采样点（`kind: 'table'`；`a` 的单位是 m/s²）。 */
  readonly points?: readonly TimeSeriesPoint[]
}

/**
 * `frame3d` 均布荷载的分量名，下标与 {@link ElementLoad.components} 一一对应。
 *
 * 前三个是分布力（N/m），后三个是分布力矩（N·m/m）。
 */
export const FRAME3D_LOAD_COMPONENTS = ['qu', 'qv', 'qw', 'mu', 'mv', 'mw'] as const

/**
 * `link` 单元的属性键，顺序即内核 `addLink(id, n1, n2, k1..k6)` 的参数顺序。
 *
 * 键名取 `k1..k6` 而不是按方向重命名（如 `kx/ky/kz`）：Link 的刚度是
 * **全局坐标**下的 6 个对角分量，`k4..k6` 是绕全局 X/Y/Z 的转动刚度，
 * "kx/ky/kz" 会把转动项误读成平动。与内核逐位同名也让适配层无法"接错位"
 * 而不被测试发现。
 *
 * 单位：`k1..k3` = **N/m**，`k4..k6` = **N·m/rad**；`0` 表示该分量不连接。
 */
export const LINK_STIFFNESS_KEYS = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'] as const

/** `link` 单元属性键。 */
export type LinkStiffnessKey = (typeof LINK_STIFFNESS_KEYS)[number]

/**
 * `link` 单元在 {@link AnalysisElement.props} 里的形状。
 *
 * 只描述形状与单位，不做数值校验：负/非有限刚度由 IR 校验与适配层显式拒绝
 * （IR 是求解器的权威输入，可能由调用方手写，不能假设它来自文档校验）。
 */
export type LinkProps = Readonly<Record<LinkStiffnessKey, number>>

/**
 * 单元上的分布荷载：**均布**（缺省）或**沿杆长线性变化**（梯形 / 三角形）。
 *
 * `components` 是 **i 端**（`element.nodes[0]`）的集度，可选的 {@link ramp} 是
 * **j 端**（`element.nodes[1]`）的集度；中间按 `q(s) = q1 + (q2 − q1)·s/L`
 * 线性变化。缺省 `ramp` = 两端相同 = 均布，因此旧 IR 逐位不变。
 */
export interface ElementLoad {
  readonly element: number
  /**
   * 局部坐标系下的分量，**个数与顺序由单元类型定死**。
   *
   * 对 `frame3d` 固定为 6 个分量：
   *
   * ```text
   * 下标：  0    1    2    3    4    5
   * 名称： qu   qv   qw   mu    mv    mw
   * 单位： N/m  N/m  N/m  N·m/m N·m/m N·m/m
   * ```
   *
   * - `qx/qy/qz`：沿单元局部 x/y/z 轴的分布力（缺省均布，见 {@link ramp}）；
   * - `mx/my/mz`：绕单元局部 x/y/z 轴的分布力矩。
   *
   * **正号即局部轴正方向**（SAP2000 `(u, v, w)` 局部轴，见 `geometry.frameAxes`）。
   * 对一根沿全局 +X 的水平梁，局部 `v = +Z`、`w = -Y`，重力方向（−Z）对应 `qv < 0`。
   *
   * 对 `shell4` 固定为 **3 个分量，单位一律 N/m²（面积荷载）**，且没有 `ramp`
   * （内核的膜荷载与压力都是均布）：
   *
   * ```text
   * 下标：   0          1          2
   * 名称：  q1         q2         q3
   * 方向： 局部 e1    局部 e2    局部 e3（法向）
   * 含义： 面内牵引   面内牵引   法向压力
   * ```
   *
   * - `[0]` / `[1]`：面内牵引（膜荷载），适配层走内核
   *   `setShellMembraneLoad(id, q1, q2)`；`e1` 沿 1→2 边、`e2 = e3×e1`；
   * - `[2]`：法向压力，走 `addShell4` 的 `pressure`（与 `e3` 同一法向）；
   * - 两个入口**独立、可同时存在**，等效节点力线性相加；
   * - 正号沿该局部轴正向。⚠️ `e2` 与 `e3` 的方向**依赖角点顺序**：同一块壳反转
   *   1→2→3→4 时 `e1` 不变、`e3/e2` 反号，因此 `q2`（与压力）反号。
   *
   * > **多条荷载的合并规则**：同一单元上的多条 `ElementLoad` 按分量**线性叠加**。
   * > 这不是实现细节：IR 允许把一个物理荷载拆成多条表达（例如恒载与活载各一条），
   * > 求解前必须合并——求解器只能看到合并后的分量，不得取其中一条或互相覆盖。
   * > 带 `ramp` 时按**两端分别**叠加（`q1` 与 `q1` 加、`q2` 与 `q2` 加）：
   * > 均布 + 梯形仍是梯形，`ramp` 缺省按"另一端 = components"参与叠加。
   *
   * > **支持范围由单元类型声明**：`ElementTypeSpec.supportedLoadComponents`
   * > 给出该类型实际支持的分量下标（femrs 的 `frame3d` 为 `[0, 1, 2]`（qx/qy/qz）、
   * > `shell4` 为 `[0, 1, 2]`（面内 q1/q2 + 法向 q3））。
   * > 非零且未声明的分量由 `validateAnalysisModel` 显式拒绝，**不静默忽略**。
   */
  readonly components: readonly number[]
  /**
   * 各分量在 **j 端**（`element.nodes[1]`）的集度；缺省 = 与 {@link components}
   * 相同的均布荷载。
   *
   * - 长度必须与 {@link components} 相同（按分量一一对应）；
   * - 值必须有限；`ramp[i] === components[i]` 与缺省等价；
   * - 只对**有梯形荷载入口**的单元类型有效。femrs 目前只有线性 `frame3d` 通过
   *   `setFrameLoad(id, "y"|"z", q1, q2)` 提供该入口；其它类型（共旋 / 塑性铰 /
   *   壳 / Link）没有，`validateAnalysisModel` 会显式拒绝而不是静默退化成均布。
   *
   * > **为什么是"同一分量的另一端"而不是新的荷载结构**：梯形荷载与均布荷载
   * > 只差"另一端集度"这一个自由度，`components` 已经是"这一端集度"的自然载体；
   * > 可选 `ramp` 让"缺省 = 均布"成为零成本兼容（旧 IR 形状与哈希都不变），
   * > 而新增一个 `ElementTrapezoidLoad` 会逼所有消费方同时处理两种结构，
   * > 并让"全零均布"与"三角形荷载的一端"更难区分。
   */
  readonly ramp?: readonly number[]
}

/**
 * 悬链线索**索内集中荷载**：作用于无应力弧长参数位置（`atFraction ∈ (0,1)`），
 * 而不是节点。当前只对 `cable` 单元有意义。
 *
 * 与 {@link ElementLoad} 并列而不是合并：ElementLoad 是沿杆长的分布荷载
 *（N/m，两端集度），集中荷载是 N 且带位置参数；把两者塞进同一个结构会让
 * "分布 / 集中"与"分量长度 / 端集度"的判别散落到每个消费方。
 *
 * 内核 `setCatenaryPointLoads` / `addCatenaryPointLoad` 的分段数值积分会在
 * 荷载位置切开悬链线平衡区间，因此不会把集中力静默折算成端部节点力。
 */
export interface ElementPointLoad {
  /** 目标单元 id（必须是 cable / CatenaryCable）。 */
  readonly element: number
  /** 作用点占无应力原长的比例 `s/L_s`，必须满足 `0 < atFraction < 1`。 */
  readonly atFraction: number
  /**
   * 三分量力（N）。缺省 `frame = 'global'` 时为全局 `[Fx,Fy,Fz]`；
   * `frame = 'local'` 时为参考弦线局部基 `[e1,e2,e3]` 下的分量。
   */
  readonly components: readonly number[]
  /**
   * 分量坐标系，缺省 `'global'`。`'local'` 的局部基与内核悬链线单元一致：
   * `e1` 沿节点 1→2 参考弦线；二维 `e2` 在 XY 内逆时针 90°；三维 `e2` 取
   * `+Z`（若弦线几乎平行 `+Z` 则 `+Y`）在垂直于 `e1` 平面内的投影，`e3=e1×e2`。
   */
  readonly frame?: 'global' | 'local'
}

/**
 * 实体单元的**面压力**（P5.2，ADR-0040）：作用在单元的某一个面上，正 `q` 沿外法向。
 *
 * ## 为什么是独立字段，而不是 {@link ElementLoad.components}
 *
 * `components` 的语义是"该单元局部坐标下的均布荷载分量"，个数与含义由
 * `ElementTypeSpec.loadComponents` 定死；实体单元没有局部均布荷载入口，
 * 它的面压力由**面编号**决定方向（`setHex8FacePressure(id, face, q)`），
 * 既没有分量下标、也没有 j 端集度。把它塞进 `components` 会让校验器以为
 * 它是一组 N/m 的分布力，还会让 `supportedLoadComponents` 的机械判断失效。
 *
 * ## 合并规则
 *
 * 同一单元同一面可以有多条（不同样式 / 工况系数），IR 里**按
 * `(element, face)` 线性叠加**；派生层已按工况合并成一条。适配层遇到重复
 * 时按 `q` 求和（不是"后一条覆盖前一条"）。
 *
 * ## 面编号
 *
 * 从 **1** 开始，合法范围由单元类型决定：`hex8` / `hex8-tl` 1–6，`tet4` 1–4
 * （顺序见 femrs `docs/solid-elements.md` §2.3 与文档层 `FacePressureLoad`）。
 */
export interface ElementFacePressure {
  readonly element: number
  /** 面编号，从 1 开始（hex8 / hex8-tl：1–6；tet4：1–4）。 */
  readonly face: number
  /** 面压力集度（N/m²），正 `q` 沿该面**外法向**。 */
  readonly q: number
}

/**
 * 分析模型的**一条多点约束（MPC）**：`u_slave = Σ coef_i · u_master_i + rhs`。
 *
 * ## 为什么 IR 只做"刚性连接"这一种形式
 *
 * 内核 `addMPC` 是通用线性约束，但 BiO 文档层只有"刚性连接"（自由度相等）
 * 这一种用户可表达的连接语义（`DocumentRigidLink`）。把通用 `coefs` 暴露到 IR
 * 会让"谁写了这条 MPC、它对应文档里的什么"无法追溯；等出现"多点耦合（如
 * 刚性楼板 / 支座反力耦合）"需求时再扩字段。
 *
 * 语义：`u[slave][dof] = u[master][dof]`，`dof` 取 0–5（`uX,uY,uZ,θX,θY,θZ`）。
 * 同一对结点有多个自由度时**拆成多条**（每个自由度一条），与内核
 * `addRigidLink` 内部等价的 6 条 `addMPC` 一致；这样掩码（只绑 3 个平动）也能表达。
 *
 * ## 支持范围
 *
 * 只在**线性静力 / 模态 / 屈曲 / 时程**等"线性约束装配"路径生效（内核
 * `addMPC` 的同一限制）；非线性静力 / 弧长 / P-Δ / 施工阶段显式拒绝
 * （内核 MPC 与 Newton 路径互斥）。IR 校验按分析类型报 error。
 */
export interface AnalysisMpc {
  /** master 结点（被依附端）；`u_slave = u_master`。 */
  readonly master: number
  /** slave 结点（被绑定端，其方程被替换成约束）。 */
  readonly slave: number
  /**
   * 绑定的自由度下标（0–5，升序、不重复、非空）。
   *
   * 用**下标数组**而不是第二套位掩码：IR 的自由度已经用 0 基下标（`LoadEntry.dof`、
   * `Restraint.fixed` 的位序），再引一种编码只会让适配层多一层翻译。
   */
  readonly dofs: readonly number[]
}

/**
 * 能承受温度荷载的单元类型（内核 `set_temperature` 有实现的类型）。
 *
 * 内核按单元类型分派：`frame2d` / `frame3d` / `shell4` / `plate4` /
 * `membrane4` / 线性实体 `hex8` / `tet4` 实现温度；其它类型走 trait 默认实现、
 * 显式报 `NOT_IMPLEMENTED`（共旋 / 集中塑性铰 / Link / 桁架 / `hex8-tl` 都没有
 * 温度状态量）。
 *
 * ⚠️ **这个清单只说"有没有温度状态量"，不区分均匀 / 梯度分量**：纯板只接受
 * 梯度、纯膜只接受均匀升温（见 `temperatureCapabilityOf`）。分量能力由
 * `element-types.ts` 的同一个函数集中给出，派生与 IR 校验共用。
 *
 * ⚠️ 这是**能力清单**，不是"分析类型支持"：温度只在 `linear` / `p-delta`
 * 分析里施加（见 `validate.ts`），模态 / 屈曲 / 时程 / 非线性 / 弧长都不支持。
 *
 * 它没有放进 `ElementTypeSpec`：那需要元素类型注册表在登记时声明"支不支持温度"，
 * 属于契约演进；当前求解器只有一个（femrs），能力清单在这里集中一份即可。
 */
export const TEMPERATURE_ELEMENT_TYPES = [
  'frame3d',
  // 悬链线索：均匀温度变化通过内核 setCatenaryTemperature 改成自由热应变
  // ε_T=αΔT（等效无应力长度 L_s(1+αΔT)），仅支持均匀升温，不支持沿截面梯度。
  'cable',
  'shell4',
  // P6.2：完整三角壳与 shell4 同口径（均匀升温 + 梯度）。
  'shell3',
  'plate4',
  'membrane4',
  // P4.2b：三角纯板 / 纯膜与四边形版同一套温度分量规则（板只梯度、膜只均匀）。
  'plate3',
  'membrane3',
  // P5.2：线性实体只支持**均匀升温**（`setSolidTemperature`）；`hex8-tl` 没有
  // 温度入口、不在清单里。分量能力（均匀 / 梯度）由 `temperatureCapabilityOf`
  // 集中给出（实体只有 uniform）。
  'hex8',
  'tet4',
] as const

/**
 * 内核**均匀初始应变**（`setElementInitialStrain`）支持的单元类型。
 *
 * 内核实现：`Frame2D` / `Frame3D` / `Truss` / `Cable`（见
 * `femrs/crates/fem-core/src/element/mod.rs` 的 `Element::set_initial_strain`）。
 * BiO 当前派生出的单元里只有**线性** `frame3d` 属于这一类；共旋 / 集中塑性铰 /
 * 壳 / Link 都走默认实现、显式 `NOT_IMPLEMENTED`。
 *
 * 与 {@link TEMPERATURE_ELEMENT_TYPES} 分开：温度另有线性 shell4 分支，而初应变
 * 没有壳的实现——把两者合成一个清单会让 `shell4` 误收应变荷载。
 */
export const INITIAL_STRAIN_ELEMENT_TYPES = ['frame3d', 'cable'] as const

/**
 * 内核**面内初始应变**（`setElementInitialStrain2D`）支持的单元类型。
 *
 * 内核实现：完整壳 `Shell4` / `Shell3`（膜 + 弯）与纯膜 `Membrane4` /
 * `Membrane3`；**纯弯板** `Plate4` / `Plate3` 没有膜自由度，显式
 * `INVALID_MODEL`（消息点名"纯弯板"）。共旋壳 / 膜没有本入口。
 *
 * 与 {@link INITIAL_STRAIN_ELEMENT_TYPES} 分开：标量 `eps0` 只对杆系，
 * 面内三分量只对壳 / 膜——把两者合表会让壳收到 `eps0`、杆收到三分量。
 */
export const INITIAL_STRAIN_2D_ELEMENT_TYPES = [
  'shell4',
  'shell3',
  'membrane4',
  'membrane3',
] as const

/**
 * 单元**温度荷载**：均匀升温 + 温度梯度 + 线膨胀系数。
 *
 * ## 温度不是外力
 *
 * 它**不**进 {@link ElementLoad.components}：`components` 是局部坐标系下的
 * 分布力/力矩（N/m、N·m/m），把 α 或温差混进去会让下游把 α 当成 N/m。
 * 温度产生的是**约束应变（初应变）**：自由时内力为零，被约束时才有内力；
 * 求解器有专门的入口（femrs `setElementTemperature`）。
 *
 * ## 梯度方向
 *
 * `dtGradient = T(+z) − T(−z)`：
 *  - `frame3d`：沿截面高度（单元局部 +z，绕 y 弯曲）；
 *  - `shell4`：沿板厚（单元法向 +n）。
 *
 * 正值 = 正侧更热；自由曲率 `κ = −α·ΔT/h`（frame）/ `κ = α·ΔT/t`（shell）。
 *
 * ## `sectionDepth`（截面高度）
 *
 * frame3d 的梯度需要截面高度 `h`（m）。IR 必须显式携带它：
 * 内核在拿不到显式高度时按矩形等效 `h = sqrt(12·Iy/A)` 反算，那只对矩形精确，
 * H 型钢 / 箱形 / 圆管会得到错误高度，热弯矩被静默放大或缩小。
 * 派生层从 `SectionProperties.h` 或形状参数算好后写进这里；
 * `dtGradient ≠ 0` 的 frame3d 缺它 → IR 校验显式失败。
 *
 * `shell4` **不需要** `sectionDepth`：内核用 `addShell4` 的 `thickness`。
 *
 * ## 双线膨胀系数（轴向 / 弯曲）
 *
 * 组合截面（SRC / CFST）的均匀升温轴力权重是 `ΣE_iA_iα_i`、梯度自由曲率权重
 * 是 `ΣE_iI_iα_i`，两个**等效 α 一般不同**。内核 `setElementTemperature` 只有
 * 一个 α，但温度效应对 α 与温差都是线性的（轴力 `EA·α·Δt`、弯矩
 * `EI·α·ΔT/h`），所以适配层用"单 α + 缩放温差"精确表达双 α（见
 * `bio-struct-solver-femrs` 的 `resolveThermalScaling`）：内核 α 取轴向值，
 * 梯度按 `α_bend/α_ax` 缩放；轴向为 0 时改用弯曲 α、均匀温差置 0。
 *
 * 字段语义：
 *  - `alpha`：**轴向**线膨胀系数，必填，兼容所有旧 IR；
 *  - `alphaAxial`：轴向 α 的显式值，缺省 = `alpha`（给出时覆盖它）；
 *  - `alphaBending`：弯曲 α，缺省 = `alpha`（单 α 时两者共用同一个值）。
 *
 * `alphaAxial` / `alphaBending` 允许为 **0**：表示该分量没有热应变（例如用户
 * 显式关闭弯曲热效应）。适配层对 0 走显式分支，绝不做 0/0 除法；两者都为 0
 * 时温度荷载整体为零，适配层不调用内核。负值 / 非有限数一律非法。
 *
 * ## 缩放与合并
 *
 * - 工况对样式的参与系数已经乘进 `dtUniform` / `dtGradient`（温度效应对温差线性），
 *   α 不缩放；
 * - 同一工况同一单元**只能有一条**：内核 `setElementTemperature` 是覆盖语义，
 *   多条会让后一条静默覆盖前一条，IR 校验显式拒绝。
 */
export interface ElementTemperature {
  readonly element: number
  /** 均匀升温 Δt（K）；负值为降温。 */
  readonly dtUniform: number
  /** 温度梯度 ΔT（K），缺省 0；方向见接口说明。 */
  readonly dtGradient?: number
  /** 轴向线膨胀系数 α（1/K），必须是正的有限数；旧 IR 的唯一 α。 */
  readonly alpha: number
  /**
   * 轴向线膨胀系数 α_ax（1/K）的显式值，缺省 = `alpha`。
   *
   * 组合截面的均匀升温轴力 `ΣE_iA_iα_iΔt` 由 `E_eq·A_eq·α_ax·Δt` 表达。
   * 允许 0（均匀项无热应变）；负值 / 非有限数非法。
   */
  readonly alphaAxial?: number
  /**
   * 弯曲线膨胀系数 α_bend（1/K），缺省 = `alpha`。
   *
   * 组合截面的梯度弯矩 `ΣE_iI_iα_iΔT/h` 由 `E_eq·I_eq·α_bend·ΔT/h` 表达。
   * 允许 0（梯度项无热应变）；负值 / 非有限数非法。
   */
  readonly alphaBending?: number
  /**
   * 截面高度（m，沿 frame3d 局部 v）；`frame3d` 且 `dtGradient ≠ 0` 时必填。
   *
   * `shell4` 不使用（梯度沿板厚，厚度由 `props.thickness` 给出）。
   */
  readonly sectionDepth?: number
}

/**
 * 单元**均匀初始应变**（等效预应力）。
 *
 * ## 为什么单独一个字段，不并进 {@link ElementTemperature}
 *
 * 两者在内核里数学等价（`ε0 ↔ α·Δt`），但量纲与来源不同：`eps0` 是无量纲的
 * 无应力应变，不经过线膨胀系数。把它们合成一个字段会让下游无法区分"温度工况"
 * 与"预应力工况"，也会逼调用方在温度为零时伪造一个 α。内核允许两者**共存**
 * （一致节点荷载相加），所以 IR 也保留两个独立字段、互不覆盖。
 *
 * ## 缩放与合并
 *
 * - 工况对样式的参与系数已经乘进 `eps0`；
 * - 同一工况同一单元**只能有一条**：内核 `setElementInitialStrain` 是**覆盖**
 *   语义，多条会让后一条静默覆盖前一条，IR 校验显式拒绝；
 * - 只支持沿杆长常数；沿截面高度的梯度是曲率，走 `temperatureLoads.dtGradient`。
 */
export interface ElementInitialStrain {
  readonly element: number
  /**
   * 沿杆长均匀的初始（无应力）应变，无量纲。
   *
   * 符号与内核一致：`ε0 < 0` = 预张（无应力长度更短，受约束时轴力 `N > 0`）；
   * `ε0 > 0` = 预压；两端固定、`u = 0` 时 `N = −E·A·ε0`。
   */
  readonly eps0: number
}

/**
 * 壳 / 膜单元的**面内（膜）初始应变**（无应力应变，等效面内预应力）。
 *
 * ## 分量与坐标系
 *
 * `ex / ey / gxy` 是**单元局部轴**下的量（与 {@link ElementLoad.components} 的
 * 壳面内牵引 `q1/q2` 同一套 `e1/e2`）：`ex` 沿局部 `e1`、`ey` 沿局部 `e2`、
 * `gxy` 是工程剪应变，全部无量纲。适配层原样传给内核
 * `setElementInitialStrain2D(element, ex, ey, gxy)`，**不做旋转**。
 *
 * ## 为什么与 {@link ElementInitialStrain} 并列而不是复用一个字段
 *
 * 杆系的 `eps0` 是沿杆长的单轴应变；面内初始应变是三分量张量。把它们合成一个
 * 可变长度字段会让"单轴 / 面内"的判别散落在每个调用点，量纲与局部轴定义也说不清。
 *
 * ## 缩放与合并
 *
 * - 工况对样式的参与系数已经乘进三个分量；
 * - 同一工况同一单元**只能有一条**（内核入口是覆盖语义）；
 * - 只对 {@link INITIAL_STRAIN_2D_ELEMENT_TYPES} 生效；纯弯板 / 共旋壳 /
 *   杆系 / 实体（实体的初应变归 P5.2）由 IR 校验显式拒绝。
 */
export interface ElementInitialStrain2D {
  readonly element: number
  /** 局部 `e1` 方向的面内初始应变（无量纲）。 */
  readonly ex: number
  /** 局部 `e2` 方向的面内初始应变（无量纲）。 */
  readonly ey: number
  /** 局部 `e1`–`e2` 的**工程剪应变**（无量纲）。 */
  readonly gxy: number
}

/**
 * 工况级的**强制节点位移**（指定位移 / 支座移动）。
 *
 * ## 为什么按工况，而不是并进 `Restraint.settlement`
 *
 * `Restraint.settlement` 是**模型级**边条件：该支座在所有工况里都移动了同样的
 * 距离（沉降、支座安装误差）。"本工况把柱顶推到 0.01 m"是**加载过程**，
 * 不同工况的位移不同，必须随工况走。两者可以同时存在：同一结点同一自由度上
 * **工况值覆盖模型级沉降**（内核 `setConstraint` 是覆盖语义，不是相加）。
 *
 * ## 为什么用整条 `values` 向量
 *
 * 与 `Restraint.settlement` 同一口径：长度 = `model.dofs`，平动 m、转动 rad，
 * 每个自由度一个值。不拆成 `[{dof, value}]` 是因为"缺省 = 0"必须无歧义——
 * 拆成稀疏条目后"没列出的自由度"与"列了但值为 0"在 IR 里没有区别，
 * 而未来若要表达"取消某个模型级沉降"就需要这个区别（当前统一按覆盖处理）。
 *
 * ## 合并规则
 *
 * **同一工况同一 `node` 的多条记录按自由度线性累加**（派生已按样式系数合并，
 * IR 允许重复是为了让手写 IR / 第三方工具不必自己合并）。适配层先按
 * `(node, dof)` 求和再 `setConstraint`，**不是**"后一条覆盖前一条"——
 * 覆盖会让 0.01 + 0.005 只剩 0.005，结果偏小且不报错。
 *
 * ## 支持范围（IR 校验显式拒绝）
 *
 * - `values.length === model.dofs`、全部有限；`dofs = 3` 时转动分量非零 →
 *   显式错误（模型没有转动自由度，静默截断会少施加约束）；
 * - 只支持 `linear` / `p-delta`：其它分析类型的内核入口没有"按工况指定位移"
 *   的位置（模态 / 屈曲 / 时程 / 反应谱根本不消费约束位移，非线性 / 弧长 /
 *   阶段有自己的路径），静默忽略会让"加了位移"与"没加"结果一样；
 * - 同一自由度既有非零弹簧又有强制位移 → 显式错误（内核 `INVALID_MODEL`）。
 */
export interface PrescribedDisplacement {
  /** 派生后的结点 id（`model.nodes` 的下标空间）。 */
  readonly node: number
  /**
   * 每个自由度的指定位移，长度 = `model.dofs`；平动 m、转动 rad。
   *
   * 方向由**结点局部系**决定（与 `Restraint.settlement` 同一约定）：
   * 结点在 {@link AnalysisModel.nodeAxes} 中给出局部基时，分量沿**局部轴**
   * 解释（内核 `setConstraint` 按结点旋转换算到全局）；否则沿**全局**正方向 /
   * 右手定则。派生**原样透传**，不提前旋转——提前转一次、内核再转一次就错了。
   */
  readonly values: readonly number[]
}

/**
 * 荷载工况。
 *
 * 工况是**求解层面**的概念；取值依据（风荷载、雪荷载、地震作用）
 * 来自规范插件，不在本契约内。
 */
export interface LoadCase {
  readonly name: string
  /** 结点集中力/力矩。 */
  readonly forces?: readonly LoadEntry[]
  /** 单元均布荷载。 */
  readonly elementLoads?: readonly ElementLoad[]
  /**
   * 悬链线索**索内集中荷载**（按无应力弧长位置）。
   *
   * 空数组/缺省 = 没有索内集中荷载。只允许作用于 `cable` 单元；其它单元类型
   * 由 IR 校验显式拒绝（不会静默折算成节点力）。
   */
  readonly elementPointLoads?: readonly ElementPointLoad[]
  /**
   * **等效端节点力**的溯源（当前只有 `line-axial`：重力线荷载在竖杆 / 斜杆上的
   * 轴向分量折算成两端集中力）。
   *
   * 求解**不读**本字段——等效出来的力已经逐条写进 {@link forces}，适配层只施加
   * 那些结点力。它存在是为了让 IR 自己说清"那两条力不是用户写的结点荷载，而是
   * 一条轴向分布荷载的等效"，并给出 `(构件, 单元, 长度, qx1, qx2, nodeForces)`。
   *
   * 空数组/缺省 = 本工况没有等效折算。给出时进 `inputHash`（换等效形式就是换
   * 输入，旧结果必须失效）。
   */
  readonly equivalentLoads?: readonly EquivalentNodalLoad[]
  /**
   * 实体单元的**面压力**（P5.2）。
   *
   * 与 {@link elementLoads} 并列：面压力由**面编号**定方向，没有局部三分量 /
   * 分量个数语义，混进 `components` 会让 `supportedLoadComponents` 的机械判断
   * 与"面压力是不是 N/m²"都失去可读性。语义见 {@link ElementFacePressure}。
   *
   * 空数组/缺省 = 本工况没有面压力（不是"施加了 0 压力"）。
   */
  readonly facePressures?: readonly ElementFacePressure[]
  /**
   * 单元**温度荷载**（均匀升温 / 梯度）。
   *
   * 与 {@link elementLoads} **并列而不是合并**：温度是约束应变、不是外力，
   * 混进 `components` 会让下游把 α 当成 N/m。语义见 {@link ElementTemperature}。
   *
   * 空数组/缺省 = 没有温度荷载；求解器**不施加**任何温度状态
   * （不是"施加了一个 0 温度"）。
   */
  readonly temperatureLoads?: readonly ElementTemperature[]
  /**
   * 单元**均匀初始应变**（等效预应力）。
   *
   * 与 {@link temperatureLoads} 并列：两者都是约束应变、都不是外力，内核把它们
   * 各自的一致节点荷载相加（`ε_eff = α·Δt + ε0`），所以字段互不覆盖。
   *
   * 空数组/缺省 = 没有初始应变；求解器**不调用**任何初应变入口
   * （不是"施加了 0 应变"）。
   */
  readonly initialStrainLoads?: readonly ElementInitialStrain[]
  /**
   * 单元**面内初始应变**（壳 / 膜的等效面内预应力）。
   *
   * 与 {@link initialStrainLoads} 并列：标量 `eps0` 只给杆系单元，面内三分量
   * 只给壳 / 膜（{@link INITIAL_STRAIN_2D_ELEMENT_TYPES}），两条路互不覆盖。
   * 与 {@link temperatureLoads} 也独立累加（内核把温度自由应变与 ε0 相加）。
   *
   * 空数组/缺省 = 没有面内初始应变；求解器**不调用**
   * `setElementInitialStrain2D`（不是"施加了 0 应变"）。
   */
  readonly initialStrain2DLoads?: readonly ElementInitialStrain2D[]
  /**
   * 工况级**强制节点位移**（指定位移 / 支座移动）。
   *
   * 与模型级 `Restraint.settlement` **并列**：模型级是所有工况共用的基线，
   * 这里的值只在本工况生效；同一结点同一自由度同时存在时**工况值覆盖**模型级值。
   *
   * 空数组/缺省 = 本工况没有强制位移；求解器**不调用**任何 `setConstraint`
   * （不是"把每个自由度都固定到 0"）。
   *
   * 语义与支持范围见 {@link PrescribedDisplacement}。
   */
  readonly prescribedDisplacements?: readonly PrescribedDisplacement[]
  /**
   * 结点**时间序列荷载**；只在 `analysisType: 'time-history'` 时使用。
   *
   * ⚠️ 时程分析**一次只跑一个工况**：多条工况带 `timeSeries` 时求解器显式失败，
   * 不会替调用方挑一条。同时给出静态 {@link forces} 时校验报 warning
   * （时程分析只认时程序列，静态值被忽略）——绝不静默把两者相加。
   */
  readonly timeSeries?: readonly TimeSeriesLoad[]
  /**
   * **地面运动**（基底加速度时程）；只在 `type: 'time-history'` 的工况上使用。
   *
   * 与 {@link timeSeries} **同时生效**（`f_eff = f_nodal − M·r·a_g`），因此
   * 只有地面运动、没有结点力时程也是合法的地震工况。缺省 = 没有地面运动，
   * 适配层不调用任何地面运动入口（既有运动方程的右端项逐位不变）。
   */
  readonly groundMotion?: GroundMotionLoad
  /**
   * 自重系数。
   *
   * `1.0` 表示按材料容重施加；`0` 表示不施加自重。
   */
  readonly gravity?: number
  /**
   * 自重作用的**单元范围**；缺省 = 全部单元（本字段引入前的行为逐位不变）。
   *
   * 为什么必须进 IR，而不是在派生层折算成 `ElementLoad`：
   *
   *  - 施工阶段（ADR-0022 §二④）的阶段子模型为了刚度必须包含**全部已建单元**，
   *    而阶段自重只能作用于**本阶段新增**的构件；若自重仍是模型级/全单元，
   *    已建部分的自重会被**重复施加一遍**，轴力整体翻倍且看起来完全正常；
   *  - 把范围写进 IR（而不是让求解器猜"这个工况是不是阶段工况"），才能让
   *    "影响结果的字段进哈希"成立、让第三方求解器要么支持要么显式拒绝；
   *  - 装配留在求解侧：自重是**体积力**（密度 × 截面 / 厚度，壳还是体积分），
   *    派生层重写一遍必然与内核漂移（ADR-0022 §二"被否"最后一行）。
   *
   * 约束：给出时必须是**非空**的单元 id 数组（正整数、不重复、引用模型里真实
   * 存在的单元），且与 `gravity ≠ 0` 同时出现才有意义——空数组等于"没有任何
   * 构件自重"，会静默把自重丢掉，所以校验器对空数组显式报错；
   * "不施加自重"请置 `gravity: 0`（或省略 `gravity`）。
   *
   * 它是通用能力（"只施加部分构件的自重"本身有用），不只服务施工阶段。
   */
  readonly gravityElements?: readonly number[]
}

/**
 * 分析模型里的**一条工况**：既是分析单元（ADR-0024 §1），也携带解析后的荷载。
 *
 * ## 为什么把"类型 / 参数"和"荷载"放在同一个对象上
 *
 * v3 的 IR 有**两个**表述工况的地方：模型的 `analysisType` 说明"整个模型算什么"，
 * `loadCases` 说明"施加了哪些荷载"。两者是模型级与工况级混在一起的：
 *  - 一个模型只能有一种分析；
 *  - "模态工况有多少阶""屈曲参考哪条工况"只能挂在模型上，等于假设只有一条；
 *  - 改一条工况的参数会静默影响全部工况。
 *
 * 重构后每个工况自带类型与专属参数（`spec` 原样来自文档，ADR-0024 §1），
 * 荷载仍就是同一个对象上的 `forces` / `elementLoads` / …（`LoadCase` 的字段）。
 * 合在一起表达"这条工况算的是什么、作用在哪"——没有第二份需要同步的清单。
 *
 * `spec` 原样保留文档层的判别联合：求解器按 `type` 分派、按 `spec` 取参数，
 * 不需要再维护一张"文档字段 → IR 字段"的映射表（那种表必然漂移）。
 */
interface AnalysisCaseBase extends LoadCase {
  /**
   * 初始条件：缺省 = 从零。给出时 = 继承该工况末态，本工况荷载是**增量**。
   *
   * ⚠️ 这类工况**不能**走单工况入口（`solveCase`）：从零算会把"继承末态"偷换成
   * "独立加载"。整条链由编排层交给 `solveChain` 执行（ADR-0024 §5 / P4），
   * 材料状态（塑性铰）由内核跨步传递；链不合法或求解器不支持时，
   * 该工况是 `could-not-start` + `continuation-unsupported`，**不是**从零算。
   */
  readonly continuesFrom?: string
  /**
   * **本工况的质量源**（派生已解析：自重开关 + 节点集中质量）。
   *
   * 缺省 = 只取材料密度质量（femrs lumped mass）与 {@link AnalysisNode.mass}
   * （结点附加质量是模型级输入，不依赖本字段）。
   * 它只对**模态 / 时程 / 反应谱**有意义：这几类分析要装配质量矩阵。
   * 静力 / 屈曲不读它（静力结果不由质量决定），IR 校验对其它类型报 warning。
   *
   * 为什么放在 IR 而不是求解器自己读文档：派生把"荷载样式 → 质量"的换算
   * （单位 g、结点锚定、同结点求和）集中做一次，求解器只按 `node/values`
   * 调内核 `addNodalMass`；否则两个求解器各写一套换算必然漂移。
   */
  readonly massSource?: CaseMassSource
}

/**
 * 一条工况解析后的质量源（IR）。
 *
 * `selfWeight === false` 时求解器**按工况**把单元密度清零（不改共享 IR），
 * 质量来自本工况 {@link nodalMasses} 与模型级 {@link AnalysisNode.mass}。
 * `nodalMasses` 是**按结点求和后**的结果，并按结点号升序排列（哈希稳定）。
 */
export interface CaseMassSource {
  /** 是否计入材料密度（自重）质量。 */
  readonly selfWeight: boolean
  /** 附加节点质量（6 分量，kg / kg·m²）；已按结点 / 分量求和。 */
  readonly nodalMasses: readonly NodalMass[]
}

/** 一个结点的 6 分量集中质量（`[mX,mY,mZ,rX,rY,rZ]`，kg / kg·m²）。 */
export interface NodalMass {
  /** 派生结点号（文档层锚点解析而来）。 */
  readonly node: number
  /** 6 个分量；长度必须为 6，且至少一个非零。 */
  readonly values: readonly number[]
}


/**
 * 一条分析工况（判别联合：`type` 与 `spec` 成对）。
 *
 * 为什么用映射联合而不是"`type: CaseType` + `spec: CaseSpec` 两个独立字段"：
 * 后者在 `if (c.type === 'modal')` 里**不会**把 `c.spec` 收窄成 `ModalCaseSpec`
 * （TypeScript 不跨两个字段做相关收窄），求解器就得写 `as` 断言读参数，
 * 而断言会让"读错字段"变成运行期的 `undefined`——正是要消灭的静默错误。
 */
export type AnalysisCase = {
  [T in CaseType]: AnalysisCaseBase & {
    /** 工况类型（ADR-0024 §1）。与 `spec.type` 必须一致。 */
    readonly type: T
    /** 类型专属参数（来自文档，原样）。 */
    readonly spec: CaseSpecFor<T>
  }
}[CaseType]

/**
 * 把一条 IR 工况映射回**求解器能力类型**（`AnalysisType`）。
 *
 * 为什么需要这层映射：`CaseType` 是文档层的工况种类（SAP 心智模型），
 * `AnalysisType` 是求解器的能力声明（`supportedAnalysisTypes` / 内核入口）。
 * 两者不是一一对应——`nonlinear-static` 的四种 `solution` 对应四个不同的内核入口，
 * 而 `staged-construction` 没有独立的求解入口（按阶段逐个子模型求解）。
 *
 * 映射是**纯函数**，派生、校验、求解器分派共用一份：三处各写一张表必然分叉。
 */
export function caseAnalysisType(loadCase: AnalysisCase): AnalysisType {
  switch (loadCase.type) {
    case 'linear-static':
      return 'linear'
    case 'nonlinear-static':
      switch (loadCase.spec.solution ?? 'standard') {
        case 'p-delta':
          return 'p-delta'
        case 'arc-length':
          return 'arc-length'
        case 'displacement-control':
          return 'pushover'
        case 'standard':
          return 'nonlinear-static'
      }
    // eslint-disable-next-line no-fallthrough -- 判别联合已穷尽，下面只为可读性。
    case 'staged-construction':
      // 阶段子模型按"一次线性增量"求解；非线性阶段由编排层走 `solveStaged`。
      return 'linear'
    case 'modal':
      return 'modal'
    case 'response-spectrum':
      return 'response-spectrum'
    case 'buckling':
      return 'buckling'
    case 'time-history':
      return 'time-history'
    case 'moving-load':
    case 'steady-state':
    case 'psd':
    case 'hyperstatic':
      // 未实现的类型不会被执行；给 `linear` 只是为了让类型映射完整，
      // 调用方必须先按 `NOT_IMPLEMENTED_CASE_TYPES` 拦下（编排层就是这么做的）。
      return 'linear'
  }
}

/**
 * 被别的工况当作**振型来源**引用的模态工况名。
 *
 * 反应谱 / 模态法时程在依赖图上有"模态"这一条边（ADR-0024 §2），但它是
 * **求解器内部的中间量**：候选筛选与"主导类型"都应按终端分析（反应谱 / 时程）
 * 判断，而不是要求求解器额外声明 modal 能力、或把文档误判成混合分析。
 */
export function supportingModalCaseNames(cases: readonly AnalysisCase[]): ReadonlySet<string> {
  const names = new Set<string>()
  for (const loadCase of cases) {
    if (loadCase.type === 'response-spectrum') {
      names.add(loadCase.spec.modalCase)
    } else if (loadCase.type === 'time-history' && loadCase.spec.method === 'modal') {
      if (loadCase.spec.modalCase !== undefined) names.add(loadCase.spec.modalCase)
    }
  }
  return names
}

/**
 * 一条 IR 工况的类型专属参数 → 求解器参数（`AnalysisOptions`）。
 *
 * 这是**唯一**的"`CaseSpec` → 求解参数"映射点：派生、IR 校验、适配层都调它。
 * 若各处各写一遍，`numModes` / `dt` / `solution` 迟早会在某一处漏掉，
 * 而漏掉的后果是"参数没生效、结果看起来正常"。
 *
 * `response-spectrum` 的具名谱引用（`spectrum.kind === 'reference'`）需要谱函数
 * 注册表；注册表落地前派生层会显式拒绝这种文档（见 `deriveAnalysisModel`），
 * 所以这里不会遇到它——真遇到时返回 `undefined` 的 `responseSpectrum`，
 * 由求解器显式失败，而不是猜一条谱。
 *
 * @param cases 可选：模型里的全部工况。给出时，`response-spectrum` 在
 *   `spec.maxModes` 缺省下会沿用所引用 `spec.modalCase` 的 `numModes` 作为
 *   请求阶数（不会落回 {@link DEFAULT_MODAL_COUNT}）。文档派生 / 求解入口与
 *   校验器都传完整工况表；不传只影响这一条继承。
 */
export function analysisOptionsOf(
  loadCase: AnalysisCase,
  cases?: readonly AnalysisCase[],
): AnalysisOptions {
  switch (loadCase.type) {
    case 'modal': {
      const modalOptions = modalSolverOptionsOf(loadCase.spec)
      return {
        numModes: loadCase.spec.numModes,
        ...(modalOptions === undefined ? {} : { modal: modalOptions }),
      }
    }
    case 'buckling':
      return { numModes: loadCase.spec.numModes }
    case 'nonlinear-static': {
      const spec = loadCase.spec
      return {
        nonlinear: {
          loadSteps: spec.numSteps,
          maxIter: spec.maxIterations,
          tolerance: spec.tolerance,
        },
        ...(spec.pDelta === undefined
          ? {}
          : {
              pDelta: {
                maxIter: spec.pDelta.maxIterations,
                tolerance: spec.pDelta.tolerance,
              },
            }),
        ...(spec.arcLength === undefined
          ? {}
          : {
              arcLength: {
                maxSteps: spec.arcLength.steps,
                maxIter: spec.arcLength.maxIterations,
                tolerance: spec.arcLength.tolerance,
                psi: spec.arcLength.firstLambda,
              },
            }),
      }
    }
    case 'time-history': {
      const spec = loadCase.spec
      const [rayleighMass, rayleighStiffness] = spec.rayleigh ?? []
      return {
        timeHistory: {
          dt: spec.dt,
          steps: spec.steps,
          ...(rayleighMass === undefined ? {} : { rayleighMass }),
          ...(rayleighStiffness === undefined ? {} : { rayleighStiffness }),
        },
      }
    }
    case 'response-spectrum': {
      const spec = loadCase.spec
      const spectrum = spec.spectrum
      if (spectrum === undefined || spectrum.kind !== 'inline') {
        // 派生层在把工况放进 IR 之前已经把 `spec.spectrumId` 解析成内联谱；
        // 走到这里只能是"绕过派生"的调用方（或 legacy 具名谱引用）。
        // 返回空参数让求解器显式失败，而不是在这里猜一条谱。
        return {}
      }
      const inline = {
        points: spectrum.points,
        kind: spectrum.valueKind,
        ...(spectrum.interpolation === undefined
          ? {}
          : { interpolation: spectrum.interpolation }),
      }
      // `maxModes` 缺省时，请求阶数沿用所引用模态工况的 `numModes`。否则
      // `analysisOptions.numModes` 缺省 = 10，用户引用 20 阶模态来算反应谱，
      // 却只提取 10 阶——数据看起来正常，覆盖面却被静默截断。显式 `maxModes`
      // 时不再写 `numModes`，避免校验器报"两个阶数来源不一致"。
      const modalNumModes =
        spec.maxModes === undefined
          ? referencedModalNumModes(cases, spec.modalCase)
          : undefined
      // 反应谱的模态求解必须和它所引用模态工况用**同一组**收敛参数：
      // 模态工况是参数的唯一声明处，反应谱 spec 不重复这些字段，统一从
      // modalCase 继承进 IR（进而进 inputHash、进求解调用）。参数不同时
      // 两条路径的频率/振型会不同，因此绝不能把"缺省参数"当成与
      // "模态工况显式参数"等价。
      const referencedModal = referencedModalCase(cases, spec.modalCase)
      const modalOptions =
        referencedModal === undefined ? undefined : modalSolverOptionsOf(referencedModal.spec)
      return {
        ...(modalNumModes === undefined ? {} : { numModes: modalNumModes }),
        ...(modalOptions === undefined ? {} : { modal: modalOptions }),
        responseSpectrum: {
          method:
            spec.combination === 'cqc' ? 'CQC' : spec.combination === 'abs' ? 'ABS' : 'SRSS',
          // `damping` 在 v4 的 spec 里是**必填**（判别联合不允许缺），但只有 CQC 用得到。
          // 无条件写进 IR 会让每条 SRSS / ABS 工况都触发
          // `analysis-options-response-spectrum-damping-unused` 警告——那是"给了没用"
          // 的提示，而"没给"在 v4 里根本表达不出来。所以只在实际生效的组合方式下转写，
          // 数值语义不变（求解器对 SRSS / ABS 不读它）。
          ...(spec.combination === 'cqc' ? { dampingRatio: spec.damping } : {}),
          directions: responseSpectrumDirectionsOf(spec, inline),
          // v4 的文档 spec 把这两个"谱用了多少阶"的输入还给了工况（它们决定结果）：
          // 只在实际给出时转写，缺省由求解器按 maxModes ?? 模态阶数 / 0.90 截断。
          ...(spec.maxModes === undefined ? {} : { maxModes: spec.maxModes }),
          ...(spec.targetMassRatio === undefined
            ? {}
            : { targetMassRatio: spec.targetMassRatio }),
        },
      }
    }
    case 'linear-static':
    case 'staged-construction':
    case 'moving-load':
    case 'steady-state':
    case 'psd':
    case 'hyperstatic':
      return {}
  }
}

/**
 * 把文档层反应谱方向表规范成 IR 方向表。
 *
 * 为什么必须在这里补全而不是让 IR 校验兜底：文档允许 `directions[].spectrum`
 * 省略（继承顶层谱来源：新式文档的 `spectrumId` 命名谱，或 legacy v6 文档的
 * 顶层 inline `spec.spectrum`），而 IR / 求解器只认带谱的方向。
 * 若把省略项原样透传，文档校验会通过、求解前 IR 校验才报
 * `analysis-options-response-spectrum-spec-invalid`——正是 ADR-0024 要消灭的
 * "校验通过、求解才失败"。显式 `spectrum` 优先于顶层谱：同一工况可以给 X 向
 * 换一条不同的内联谱，不能因为顶层有 `spectrumId` 就把它覆盖掉。
 *
 * `directions` 整段省略时保持既有行为：只生成 dir=0（X 向）的一条方向。
 */
function responseSpectrumDirectionsOf(
  spec: ResponseSpectrumCaseSpec,
  inline: ResponseSpectrumSpec,
): readonly SpectrumDirectionInput[] {
  // IR 可能来自手改 JSON：`directions` 不是数组时保留原值，让 IR 校验器报
  // `analysis-options-response-spectrum-directions-invalid`，不在映射层抛 TypeError。
  const rawDirections: unknown = spec.directions
  if (rawDirections === undefined) return [{ dir: 0, spectrum: inline }]
  if (!Array.isArray(rawDirections)) {
    return rawDirections as unknown as readonly SpectrumDirectionInput[]
  }
  return rawDirections.map((rawEntry) => {
    if (typeof rawEntry !== 'object' || rawEntry === null || Array.isArray(rawEntry)) {
      // 非对象条目同理留给 IR 校验报 `direction-invalid`。
      return rawEntry as unknown as SpectrumDirectionInput
    }
    const entry: Record<string, unknown> = { ...(rawEntry as Record<string, unknown>) }
    const explicit = entry['spectrum']
    entry['spectrum'] = explicit === undefined ? inline : toIrResponseSpectrumSpec(explicit)
    // 断言说明：`dir` / `factor` 的合法性由 IR 校验器逐项报告；这里只搬运形状，
    // 保留坏值（不猜默认值）才能让坏输入继续被显式拒绝。
    return entry as unknown as SpectrumDirectionInput
  })
}

/**
 * 文档层方向谱 → IR 谱。
 *
 * IR 形状直接透传；legacy 文档内联谱（`kind: 'inline'` + `valueKind`）转成
 * IR 的 `{ points, kind, interpolation? }`，与顶层 `spec.spectrum` 的规范化
 * 同一口径。`reference` 需要谱函数注册表（尚未落地），文档校验会先报
 * `case-spectrum-direction-reference-unsupported`；这里保留原值，使绕过文档
 * 校验的手改 IR 在 IR 校验时显式报 kind 非法，而不是被猜成另一条谱。
 */
function toIrResponseSpectrumSpec(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw
  const record: Record<string, unknown> = raw as Record<string, unknown>
  const kind = record['kind']
  if (kind === 'acceleration' || kind === 'displacement') return raw
  if (kind === 'inline') {
    // legacy 文档谱（`kind:'inline'` + `valueKind`）→ IR 形状，与顶层
    // `spec.spectrum` 的规范化同一口径。
    return {
      points: record['points'],
      kind: record['valueKind'],
      ...(record['interpolation'] === undefined
        ? {}
        : { interpolation: record['interpolation'] }),
    }
  }
  // `reference` 需要谱函数注册表（尚未落地），文档校验会先拒绝；这里原样透传，
  // 让绕过文档校验的手改 IR 在 IR 校验时显式报 kind 非法，不猜另一条谱。
  return raw
}

/**
 * 取反应谱所引用模态工况的 `numModes`。
 *
 * 只在 `response-spectrum.spec.maxModes` 缺省时调用。IR 可能来自手改 JSON，
 * 所以找不到、类型不符、或 `numModes` 本身非法时返回 `undefined`，由调用方
 * 落回缺省；引用缺失 / 类型错误由依赖图与文档校验器显式报错，不在这里猜。
 */
function referencedModalNumModes(
  cases: readonly AnalysisCase[] | undefined,
  modalCaseName: string,
): number | undefined {
  const modalCase = referencedModalCase(cases, modalCaseName)
  if (modalCase === undefined) return undefined
  const spec: unknown = modalCase.spec
  if (typeof spec !== 'object' || spec === null) return undefined
  const numModes = (spec as { readonly numModes?: unknown }).numModes
  return typeof numModes === 'number' && Number.isInteger(numModes) && numModes >= 1
    ? numModes
    : undefined
}

/**
 * 取工况表里被引用的模态工况。
 *
 * IR 可能来自手改 JSON，`cases` 的条目不一定都是对象；类型不符 / 找不到
 * 时返回 `undefined`，由依赖图与文档校验器显式报错，不在这里猜。
 */
function referencedModalCase(
  cases: readonly AnalysisCase[] | undefined,
  modalCaseName: string,
): AnalysisCase | undefined {
  // 外部 IR 的 `cases` 可能是手改 JSON，条目不一定都是对象；逐项守卫。
  const modalCase = cases?.find(
    (item) => typeof item === 'object' && item !== null && item.name === modalCaseName,
  )
  return modalCase === undefined || modalCase.type !== 'modal' ? undefined : modalCase
}

/** 模态数缺省值（`modal` / `buckling` / `response-spectrum`）。内核 `ModalOptions::default()` 也是 10。 */
export const DEFAULT_MODAL_COUNT = 10

/**
 * 模态子空间迭代参数的缺省值。
 *
 * 与 femrs 内核 `ModalOptions::default()` 对齐：`tol = 1e-10`、`maxIter = 100`、
 * `subspaceExtra = 8`。**不要在这里悄悄改容差**：默认值必须与"不传这些字段"
 * 时内核实际使用的值一致，否则同一份文档在"显式写默认"与"省略"之间会算出
 * 不同结果，而用户看不出差别。
 */
export const DEFAULT_MODAL_OPTIONS = {
  tolerance: 1e-10,
  maxIter: 100,
  subspaceExtra: 8,
} as const

/**
 * 从模态工况 spec 取显式给出的收敛参数（只搬运**实际出现**的字段）。
 *
 * 缺省字段不补值：IR 里"省略"与"显式写默认"是两种输入声明。求解器用
 * {@link DEFAULT_MODAL_OPTIONS} 解释省略值；这里保留原始出现集合，才能让
 * 哈希区分它们，也才能判断"旧内核是否被要求了某项参数"。
 *
 * 坏值原样透传（不猜默认值），由 IR 校验器逐项报告；畸形 spec 不抛异常。
 */
function modalSolverOptionsOf(raw: unknown): AnalysisOptions['modal'] {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as {
    readonly tolerance?: unknown
    readonly maxIter?: unknown
    readonly subspaceExtra?: unknown
  }
  if (
    record.tolerance === undefined &&
    record.maxIter === undefined &&
    record.subspaceExtra === undefined
  ) {
    return undefined
  }
  return {
    ...(record.tolerance === undefined
      ? {}
      : { tolerance: record.tolerance as number }),
    ...(record.maxIter === undefined ? {} : { maxIter: record.maxIter as number }),
    ...(record.subspaceExtra === undefined
      ? {}
      : { subspaceExtra: record.subspaceExtra as number }),
  }
}

/**
 * CQC 的缺省模态阻尼比。
 *
 * 取 0.05 是"常见建筑结构"的经验量级，**不是任何规范的强制值**：阻尼比是
 * 结构/材料属性，最终要由用户或规范插件按结构类型给出。CQC 只用到它来算
 * 相邻模态相关系数 `ρ_jk`——`ζ → 0` 时 CQC 退化为 SRSS，所以即使取错量级，
 * 结果也会朝"更接近 SRSS"的方向变化，不会凭空放大。
 */
export const DEFAULT_SPECTRUM_DAMPING_RATIO = 0.05

/**
 * 反应谱的缺省累计质量参与比目标。
 *
 * 0.90 是工程上常用的"模态截断够了"的经验阈值（ASCE 7 / GB 50011 均以 90%
 * 为量级参照），**但它只是本平台的缺省值**，不是内置的规范条文：目标值可由
 * `targetMassRatio` 显式覆盖。未达到目标时结果是"精度不足"而不是失败，
 * 所以只给 warning。
 */
export const DEFAULT_SPECTRUM_TARGET_MASS_RATIO = 0.9

/**
 * 几何非线性静力的增量 / 收敛参数（`analysisType: 'nonlinear-static'`）。
 *
 * 三项都**决定结果**（载荷步数影响是否跨过失稳点、迭代上限与容差影响是否收敛、
 * 收敛到什么程度），因此必须进 IR、进 `inputHash`：否则"用哪组参数算的"会
 * 变成藏在代码里的默认值，同一份文档半年后算不出同样的结果。
 *
 * 三项**全部可缺省**，缺省值抄自内核 `NonlinearOptions`（见 {@link DEFAULT_NONLINEAR}）：
 * 派生层目前不往 IR 里写它们（文档层 `AnalysisConfig` 尚无对应字段），
 * 求解器读缺省值——这与"调用方显式给一组默认值"在语义上等价，
 * 但不会让所有非线性文档的 IR 无谓地多出三个字段。
 */
export interface NonlinearSettings {
  /**
   * 载荷增量步数，必须是 ≥ 1 的整数；缺省 {@link DEFAULT_NONLINEAR}.loadSteps（10）。
   *
   * 荷载按 `λ = 1/loadSteps, 2/loadSteps, …, 1` 线性加载。步数太少时
   * Newton 可能跨过极值点而不收敛（内核会折半重试，重试也失败则报不收敛）。
   */
  readonly loadSteps?: number
  /** 每个增量步的 Newton 迭代上限，必须是 ≥ 1 的整数；缺省 50。 */
  readonly maxIter?: number
  /**
   * 残差**相对**容差，必须是正的有限数；缺省 1e-8。
   *
   * 基准是当前载荷水平 `‖λF‖`；实际门槛还会抬高到内核估算的机器精度地板。
   */
  readonly tolerance?: number
}

/**
 * 几何非线性静力参数的缺省值。
 *
 * 与内核 `fem-core/src/nonlinear.rs` 的 `NonlinearOptions::default()` 对齐；
 * 例外是 `maxIter` 取 50（wasm 入口 `solveNonlinear` 的 `max_iter = 0 → 50` 约定），
 * 目的是让"BiO 缺省"与"直接调内核缺省"给出同一条加载路径。
 */
export const DEFAULT_NONLINEAR = {
  loadSteps: 10,
  maxIter: 50,
  tolerance: 1e-8,
} as const

/**
 * P-Δ（二阶）分析的迭代参数缺省值。
 *
 * 与内核 `fem-core/src/pdelta.rs` 的 `PDeltaOptions::default()` 对齐
 * （wasm 入口 `solvePDelta` 也按 `max_iter = 0 → 20`、`tolerance ≤ 0 → 1e-6`
 * 解释），目的是让"BiO 缺省"与"直接调内核缺省"给出同一轮迭代序列。
 */
export const DEFAULT_PDELTA = {
  maxIter: 20,
  tolerance: 1e-6,
} as const

/**
 * 弧长法参数的缺省值。
 *
 * 与内核 `fem-core/src/arclength.rs` 的 `ArcLengthOptions::default()` 对齐
 * （wasm 入口 `solveArcLength` 也按 `max_steps = 0 → 100`、`max_iter = 0 → 50`、
 * `tolerance = 0 → 1e-8`、`psi ≤ 0 或非有限 → 0.1` 解释），目的是让
 * "BiO 缺省"与"直接调内核缺省"走出同一条路径。
 */
export const DEFAULT_ARCLENGTH = {
  maxSteps: 100,
  maxIter: 50,
  tolerance: 1e-8,
  psi: 0.1,
} as const

/**
 * 分析类型相关的参数。
 *
 * 模态 / 屈曲用得到模态数、时程分析用得到积分参数、几何非线性静力用得到
 * 增量与收敛参数、P-Δ 用得到几何刚度回代参数、反应谱用得到谱数据与组合方法；
 * 线性静力没有参数。
 *
 * ⚠️ 它必须进 **IR**（而不是只存在文档层）：模态阶数与积分步长会改变结果，
 * 按 `hashAnalysisModel` 的口径它们就该改变输入哈希，否则"多算两阶 / 少算两阶"、
 * "步长 0.01 / 0.02"会被当成同一份输入，旧结果被误认为没过期。
 */
export interface AnalysisOptions {
  /**
   * 要提取的模态数（`modal` / `buckling` / `response-spectrum`）。
   *
   * 缺省 {@link DEFAULT_MODAL_COUNT}（10）。给出时必须是 ≥ 1 的整数。
   *
   * ⚠️ 文档层的 `AnalysisConfig` 没有模态数字段；模态 / 屈曲工况的 `numModes`
   * 由工况自己的 `spec` 表达。调用方仍可直接构造 IR 并给出不同的 `numModes`——
   * IR 是求解器的权威输入。
   *
   * 反应谱下的口径：**请求阶数 = `responseSpectrum.maxModes ?? numModes`**。
   * 当 `maxModes` 缺省时，`analysisOptionsOf` 会取所引用模态工况的 `numModes`
   * 作为 `numModes`（引用 20 阶模态就请求 20 阶）；连它也缺失时才落回
   * {@link DEFAULT_MODAL_COUNT}。直接构造 IR 时若同时给出两者且不一致，
   * 校验会 warning（以 `maxModes` 为准）。
   */
  readonly numModes?: number
  /**
   * 模态子空间迭代的收敛参数（`modal` / `response-spectrum`）。
   *
   * 三项都**决定结果**，因此必须进 IR、进 `inputHash`：容差决定迭代收敛到
   * 哪一步、迭代上限决定会不会提前放弃、子空间额外维数改变迭代路径。
   * 省略的字段按内核缺省解释（{@link DEFAULT_MODAL_OPTIONS}：1e-10 / 100 / 8），
   * 与 femrs `ModalOptions::default()` 一致。
   *
   * 文档层这些字段写在模态工况的 `spec` 上；`response-spectrum` 不重复声明，
   * `analysisOptionsOf` 从它引用的 `modalCase` 继承同一组参数。
   */
  readonly modal?: {
    /** 特征值相对收敛容差，正的有限数；缺省 1e-10。 */
    readonly tolerance?: number
    /** 最大子空间迭代次数，1–10000 的整数；缺省 100。 */
    readonly maxIter?: number
    /** 子空间额外维数（`p = q + extra`），0–1000 的整数；缺省 8。 */
    readonly subspaceExtra?: number
  }
  /**
   * 几何非线性静力的增量 / 收敛参数；只在 `analysisType: 'nonlinear-static'` 时生效。
   *
   * 给出但分析类型不是 nonlinear-static 时，校验报 warning（无意义，不阻断）。
   * 类型是 nonlinear-static 却整个缺省时**合法**：用 {@link DEFAULT_NONLINEAR} 的缺省值，
   * 但**参数本身非法**（步数非正整数、容差非正）是 error——那会让内核迭代出
   * 看起来"跑完了"的结果，实际没有收敛到应有精度。
   */
  readonly nonlinear?: NonlinearSettings
  /**
   * P-Δ（二阶）分析的几何刚度回代参数；只在 `analysisType: 'p-delta'` 时生效。
   *
   * 两项都**决定结果**（迭代上限决定会不会提前放弃、容差决定收敛到哪一轮），
   * 因此必须进 IR、进 `inputHash`：否则"用哪组参数算的"会变成藏在代码里的默认值。
   *
   * 整个字段缺省**合法**：用 {@link DEFAULT_PDELTA}（20 / 1e-6），与内核
   * `PDeltaOptions::default()` 同口径。但**参数本身非法**（`maxIter` 非正整数、
   * `tolerance` 非正/非有限）是 error——那会让内核少迭代或按 NaN 判收敛，
   * 返回一份"看起来跑完了"的结果。
   *
   * 给出但分析类型不是 p-delta 时，校验报 warning（无意义，不阻断）。
   */
  readonly pDelta?: {
    /** 几何刚度回代的最大迭代轮数，必须是 ≥ 1 的整数；缺省 {@link DEFAULT_PDELTA}.maxIter。 */
    readonly maxIter?: number
    /** 相对位移收敛容差 `‖u_k − u_{k−1}‖/‖u_k‖`，必须是正的有限数；缺省 1e-6。 */
    readonly tolerance?: number
  }
  /**
   * 弧长法分析的路径参数；只在 `analysisType: 'arc-length'` 时生效。
   *
   * 四项都**决定路径本身**：步数决定能追多远、迭代上限决定极限点附近会不会提前
   * 放弃、容差决定每个路径点的平衡精度、`psi` 决定首步 Δλ（进而决定自适应弧长
   * 半径的起点）。因此必须进 IR、进 `inputHash`："用哪组参数算的"不能藏在代码里。
   *
   * 给出但分析类型不是 arc-length 时，校验报 warning（无意义，不阻断）。
   * 类型是 arc-length 却整个缺省时**合法**（用 {@link DEFAULT_ARCLENGTH}），
   * 但**参数本身非法**是 error：内核收到 0 / 负数会**静默退回缺省**，
   * 用户以为改过的参数实际没生效，路径却看起来算完了。
   */
  readonly arcLength?: {
    /**
     * 最大增量步数，必须是 ≥ 1 的整数；缺省 {@link DEFAULT_ARCLENGTH}.maxSteps（100）。
     *
     * 注意它**不是**"要走到 λ=1"：弧长法没有目标载荷因子。步数不够只意味着
     * 路径在极限点前/后被截断，`converged` 仍是 `true`（完成请求步数）——
     * 所以"极限点没出现"也可能只是步数不够。
     */
    readonly maxSteps?: number
    /** 每步 Newton 迭代上限，必须是 ≥ 1 的整数；缺省 50。 */
    readonly maxIter?: number
    /** 残差**相对**容差，必须是正的有限数；缺省 1e-8。 */
    readonly tolerance?: number
    /**
     * 首个增量步的载荷因子 Δλ，必须是正的有限数；缺省 0.1（经验值 0.05–0.2）。
     *
     * 初始弧长 `Δs₀ = psi·ψ·√2`（`ψ = ‖K₀⁻¹F_ref‖`），因此首步预测恰好
     * `Δλ = psi`、`‖Δu‖ = psi·ψ`。过大容易在极限点附近一步跨过整段路径。
     */
    readonly psi?: number
  }
  /**
   * 时程分析的积分参数；`analysisType: 'time-history'` 时**必填**。
   *
   * 给出但分析类型不是 time-history 时，校验报 warning（无意义，不阻断）。
   *
   * ⚠️ 参数直接决定结果（步长影响精度、步数影响总时长），因此必须进 IR、进哈希；
   * "用哪组积分参数"不能是藏在代码里的默认值，否则同一份文档半年后算不出同样的结果。
   */
  readonly timeHistory?: {
    /** 时间步长（s），必须 > 0。 */
    readonly dt: number
    /** 步数，必须是 ≥ 1 的整数；总时长 = `dt × steps`。 */
    readonly steps: number
    /**
     * Rayleigh 质量阻尼系数 α（N·s/m 量纲随自由度；`C = αM + βK`）。
     *
     * 缺省 0 = 无质量比例阻尼。必须有限且 ≥ 0。
     */
    readonly rayleighMass?: number
    /**
     * Rayleigh 刚度阻尼系数 β（s）。
     *
     * 缺省 0 = 无刚度比例阻尼。必须有限且 ≥ 0。
     */
    readonly rayleighStiffness?: number
  }
  /**
   * 反应谱分析的组合设置；`analysisType: 'response-spectrum'` 时**必填**。
   *
   * 给出但分析类型不是 response-spectrum 时，校验报 warning（无意义，不阻断）。
   *
   * ⚠️ 谱数据与组合方法**都直接决定结果**，因此必须进 IR、进 `inputHash`：
   * 换一条谱、把 SRSS 改成 CQC、改一个多方向合成系数，都会改变响应。
   * 它们不能是藏在代码里的默认值——那会让"同一份输入"在半年后算出另一个结果。
   *
   * 语义（为什么是"用户给数据"而不是"平台内置规范谱"）见
   * {@link SpectrumCombineOptions}。
   */
  readonly responseSpectrum?: SpectrumCombineOptions
}

/**
 * 分析模型。
 *
 * 这是工程模型**派生**出来的求解输入，可随时重新生成。
 *
 * ⚠️ **必须是 JSON 可序列化的普通数据**：只允许普通对象、数组、数字、字符串、布尔。
 * 它要参与 `inputHash` 计算（结果按哈希绑定输入）、被缓存、跨进程传输；
 * 塞入 `Map`/`Set`/`Date`/类实例会在哈希时**显式失败**——不静默折成 `{}`
 * （那会让两个不同模型得到同一哈希，过期结果被当成有效）。
 */
export interface AnalysisModel {
  /**
   * 每结点的自由度数（**全模型统一**）。
   *
   * 2 = 二维桁架；3 = 三维桁架/刚架（仅平动）；6 = 三维刚架（平动 + 转动）。
   *
   * > **已知限制**：全模型统一自由度，无法表达"同一模型里既有 3 自由度杆件
   * > 又有 6 自由度梁柱"的混合情形。这与 femrs 当前的 `ndf` 一致。
   * > 混合模型待后续扩展（届时需引入结点自由度映射）。
   */
  readonly dofs: number
  readonly nodes: readonly AnalysisNode[]
  readonly elements: readonly AnalysisElement[]
  readonly restraints?: readonly Restraint[]
  /**
   * **结点局部坐标系**（ADR-0057 §3）：每个结点至多一条，缺省 = 全局轴。
   *
   * 语义与 femrs 内核**逐条一致**（不引入第二套换算）：
   *  - {@link Restraint.fixed} / {@link Restraint.springs} /
   *    {@link Restraint.settlement} 与 `PrescribedDisplacement.values`
   *    ——结点出现在本表中时按**局部系**解释，否则全局；
   *  - {@link LoadEntry}（结点集中力 / 力矩）——**恒全局**，本表不影响它。
   *
   * 派生是唯一换算点：v7 的 `joints[].csys` 原样汇总到这里，提供给内核的
   * `setNodeAxes`；适配层**不**旋转结点荷载、也不重构轴基。
   *
   * 进 `inputHash`：整个 IR 由 `canonicalizeIr` 规范化序列化，**换轴 = 换输入**，
   * 旧结果（按全局轴算出来的反力 / 位移）必须失效。
   */
  readonly nodeAxes?: readonly NodeLocalAxes[]
  /**
   * **多点约束（MPC）**：刚性连接的自由度相等约束（P5.2，ADR-0040）。
   *
   * 每条给出 `u_slave = u_master`（一个自由度），同一对结点 6 个自由度时是
   * 6 条。内核入口是 `addMPC`（等价于逐条 `addRigidLink`），只在**线性约束
   * 装配**路径生效；非线性 / 弧长 / P-Δ / 施工阶段在 IR 校验与适配层显式拒绝。
   *
   * 空数组/缺省 = 没有刚性连接（不是"连接刚度为零"——刚度为零是 Link 的语义）。
   * 进 `inputHash`：改一个自由度掩码 = 换输入，旧结果必须失效。
   */
  readonly mpcs?: readonly AnalysisMpc[]
  /**
   * 分析模型的工况表：**每条工况自带类型、专属参数与初始条件**（ADR-0024 §1）。
   *
   * 不再有模型级 `analysisType` / `analysisOptions` / `loadCases`：
   * 一个模型里可以同时有线性静力、模态、时程……（SAP 的心智模型）。
   * 缺省 = 没有工况（派生"零荷载模型"时会出现，求解器把它当空分析）。
   */
  readonly cases?: readonly AnalysisCase[]
  /**
   * 荷载组合（ADR-0024 §4）：`kind` 决定**怎么叠加**，`factors` 按工况名索引。
   *
   * 与 v3 的 `LoadCombination`（只有 name + factors）不同，`kind` 是求解语义：
   * `linear-add` 不能引用非线性 / 时程工况；`envelope` / `absolute-add` 可以跨静力类型。
   * 反应谱（RSA）当前只能参与 `linear-add`（ADR-0075 双值包络），其它 kind 显式拒绝。
   * 因为它是**输入语义**而不是展示信息，所以必须进 IR、进 `inputHash`。
   */
  readonly combinations?: readonly DocumentLoadCombination[]
}
