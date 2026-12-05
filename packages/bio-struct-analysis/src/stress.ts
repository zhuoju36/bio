import type { AnalysisElement, AnalysisModel } from './model.ts'
import {
  IYZ_ZERO_TOLERANCE,
  PRINCIPAL_ANGLE_TOLERANCE,
  RECT_SHEAR_FACTOR,
  frameAxes,
  projectPrincipalMoments,
  projectShearAreas,
  sectionAxesProblem,
} from './geometry.ts'
import type { Vector3 } from './geometry.ts'
import { localBasisEndForces } from './solver.ts'
import type {
  CaseResult,
  ElementLocalEndForces,
  LocalBasisEndForceSkip,
  LocalEndForcesOmission,
} from './solver.ts'

/**
 * 端力 → 截面应力（弹性、线截面假定）的**纯函数结果层**。
 *
 * ## 为什么在 `bio-struct-analysis`，而不是求解器或文档层
 *
 * 应力是**后处理**：输入是求解结果 `CaseResult`（经 {@link localBasisEndForces} 过滤出
 * 逐单元局部端力：线性表的局部段 + 非线性参考工况里塑性铰的局部段）与单元截面属性，
 * 输出不改变 `SolveResult` 的结构。理由与 `element-forces.ts` 的包络相同——
 * 结果层契约（`CaseResult`）住在本包，放在这里不会有第二份定义；
 * `bio-struct-model` 是文档/派生包，不认识求解结果，不能反向依赖它。
 *
 * ## 符号约定：**抄 femrs 内核的**，本文件不重新定义
 *
 * 端力是"**节点作用在单元上的力/力矩**"（`local = T·f_int`，`f_int = K·u − f_equiv`），
 * 约定见 {@link ElementLocalEndForces} 与 femrs 的 `crates/fem-core/src/analysis.rs`。
 * 由此推出的本文件口径（每一条都由测试钉住）：
 *
 *  - **轴力** `N = −local[0] = +local[6]`（拉为正），`σ_a = N / A`；
 *  - **截面内力矩**（用于应力，不是"节点力矩"本身）：
 *    i 端 `M_y = −local[4]`、`M_z = −local[5]`；j 端 `M_y = +local[10]`、`M_z = +local[11]`。
 *    依据是 femrs `analysis.rs` 的 frame2d 对照表（左端 `M₁ = −local[2]`、
 *    右端 `M₂ = +local[5]`）同构搬到 3D；对拍检验（femrs `tests/conventions.rs`：
 *    `fixed_end_moments_are_equal_and_same_sign`）：两端固定梁受竖向均布荷载时
 *    内核给 `local[4] = −wL²/12`、`local[10] = +wL²/12`，按上式两端内力**同号**
 *    （`M_y` 两端都 `+wL²/12`），符合固端梁的受力事实；
 *    ⚠️ 早期注释把这两个原始值的符号写反（整体差一个符号），实测后已改正；
 *    "同号"这个性质当时一直成立，所以错了也没被数值抓出来——见 ADR-0021 §三.2；
 *  - **正应力**（局部 y/z 是 femrs 的局部轴，右手系）：
 *    `σ = N/A + M_y·z/I_y − M_z·y/I_z`（`Iyz = 0` 时）；有惯性积时见
 *    「惯性积 `Iyz`：非对称弯曲」一节。`I_y = I(ey)`、`I_z = I(ez)` 见下；
 *  - **剪力**：i 端 `V_y = local[1]`、`V_z = local[2]`，j 端 `V_y = −local[7]`、`V_z = −local[8]`；
 *    `τ = |V| / A_s`（取绝对值，所以 j 端的符号翻转不影响结果）。
 *
 * > 注意：端力是"节点作用在单元上的力"，与"内力图上的正负"相差一个端的符号，
 * > 直接用 `local[4]` 当弯矩会把受拉/受压纤维**整体对调**——数值看着正常、
 * > 结论完全相反，所以这里显式按端换算。
 *
 * ## `Iu/Iv` 如何投影到局部 y/z
 *
 * props 里的 `Iu/Iv` 是**截面主轴**（`bDir`/`hDir`，即 u/v）下的惯性矩，
 * 而端力与纤维坐标都在 femrs 的局部 y/z 上。绕任意轴 `n` 的惯性矩为
 *
 * ```text
 * I(n) = Iu·(n·u)² + Iv·(n·v)²
 * ```
 *
 * 于是 `I_y = I(ey)`、`I_z = I(ez)`。**与 `bio-struct-solver-femrs` 适配层同式**：
 * 两处都调用 `geometry.ts` 的 {@link projectPrincipalMoments}，不再各写一份。
 * 共享实现放在 analysis 包（依赖方向最低）而不是从求解器复制，见 ADR-0021 §5.4。
 *
 * ## 惯性积 `Iyz`：非对称弯曲（`beta ≠ 0` 或斜主轴截面）
 *
 * 上一条投影暗含 `I_yz = 0`。截面绕杆轴转过（派生 `beta`，或截面本身的
 * `principalAngle ≠ 0`）之后，局部 y/z 系里 `I_yz ≠ 0`，两个弯曲平面**耦合**；
 * 派生层 v16 起直接把局部系的 `Iy/Iz/Iyz` 写进 props（`sectionAngle =
 * beta + principalAngle`，旋转公式见 `bio-struct-model/src/derive.ts` 的
 * `applySectionOrientation`），适配层把 `iyz` 原样传给内核。
 *
 * **符号依据**（改公式前必须核对）：本文件既有的截面内力矩口径是
 *
 * ```text
 *   N  = ∫_A σ dA,   M_y = ∫_A z·σ dA,   M_z = −∫_A y·σ dA
 * ```
 *
 * `Iyz = 0` 时它与 `σ = N/A + M_y·z/I_y − M_z·y/I_z` 完全等价（既有公式即由此来）。
 * 把线性应力分布 `σ = N/A + a·y + b·z` 代入三条定义：
 *
 * ```text
 *   a·I_z  + b·I_yz = −M_z
 *   a·I_yz + b·I_y  =  M_y
 * ```
 *
 * 解得（`K = I_y·I_z − I_yz²` 是截面惯性矩矩阵的行列式，必须 > 0）：
 *
 * ```text
 *   a = −(I_y·M_z + I_yz·M_y) / K
 *   b =  (I_z·M_y + I_yz·M_z) / K
 *
 *   σ(y,z) = N/A + b·z + a·y
 *          = N/A + (I_z·M_y + I_yz·M_z)/K · z
 *                − (I_y·M_z + I_yz·M_y)/K · y
 * ```
 *
 * `Iyz = 0` 时 `K = I_y·I_z`，逐项退化为既有公式——这一条由测试用
 * `assert.deepEqual` 钉住（显式 `Iyz: 0` 与不写该键必须逐位相同）。
 *
 * **`Iyz` 的定义与内核一致**：`+∫_A y·z dA`（femrs `frame3d.rs` 模块文档；
 * 既不是 `−∫yz`，也不是 `∫|yz|`）。符号搞反不会报错，只会让斜交梁的
 * 耦合方向镜像翻转——`bio-struct-model` 的纤维积分对拍与
 * `bio-struct-solver-femrs` 的真机侧移测试共同钉住它。
 *
 * > 任务书里那条公式如果直接代入本文件的 `M_y/M_z`，在 `Iyz = 0` 时会给出
 * > 既有公式的**相反数**（`M_z` 项、`M_y` 项都反号）——那是另一套截面内力矩 /
 * > 坐标符号约定下的写法。本文件按"`Iyz = 0` 必须逐位退化为既有公式"这条
 * > 硬约束重写为上面的形式（推导直接来自三条应力合力定义，不引入新约定）。
 * > 符号是否正确由 `stress.test.ts` 的「斜交悬臂」真机用例对拍：用内核实际
 * > 位移/端力反解 2×2 耦合系统，交叉项符号一错就会立刻失败。
 *
 * `I_y·I_z − I_yz² ≤ 0` 在物理上不可能：惯性矩矩阵非正定，弯曲刚度矩阵退化
 * 或不定，解出来的位移/应力没有意义。出现它说明 props 自相矛盾，**跳过并报
 * 原因**，绝不硬算。
 *
 * ## 四角纤维怎么取
 *
 * 截面最外纤维到形心的距离：
 *
 *  - 有 `Wu/Wv`（派生形状路径都写）：`c_v = Iu/Wu`、`c_u = Iv/Wv`；
 *    `Wu = Iu/最远 v 向距离`、`Wv = Iv/最远 u 向距离` 是 `section-shapes.ts` 的定义；
 *  - 没有 `Wu/Wv`、但有旧版 `b/h`：`c_u = b/2`、`c_v = h/2`；
 *  - 两套都没有 → `skipped`（**不猜**：没有最远纤维距离就算不出 `M·c/I`；
 *    显式 `properties: {A,Iu,Iv,J}` 路径本就不输出 `Wu/Wv` 与 `b/h`，
 *    要用应力恢复请补 `Wu/Wv` 或按矩形补 `b/h`）。
 *
 * 角点取 `(±c_u, ±c_v)` 四个点，按
 * `y = u·(ey·u) + v·(ey·v)`、`z = u·(ez·u) + v·(ez·v)` 换到局部坐标后代入正应力公式，
 * 取 4 个值的 min/max。双轴对称截面这是**精确**的；单轴/不对称截面用
 * "最远距离"拼出的外接矩形包住真实截面，极值是**偏安全的上界**
 * （真实最不利点不会超出它）。`props.centroidOffset` **不参与**：
 * 本期约定"控制点即形心轴"，与派生层口径一致。
 *
 * ⚠️ **纤维位置与 `Iyz` 无关**：`c_u/c_v` 用的是截面**几何轴**下的最远距离
 * （`Iu/Wu`、`Iv/Wv` 或 `b/h`），描述的是"截面外轮廓伸到哪"；惯性积只影响
 * 应力随 `y/z` 的分布，不改变外轮廓。两者混用会把纤维坐标也"转"一遍，
 * 斜交梁的应力极值于是落在错误的点上。
 *
 * `bDir/hDir` 是**设计者摆放后的截面几何基**（`b`/`h` 轴，已叠加 `beta`），
 * 不是主轴方向：`principalAngle = 0` 时两者才重合；`principalAngle ≠ 0` 的
 * 斜主轴截面，其主轴相对几何基的转角已经折进 `Iy/Iz/Iyz`，纤维仍按几何基取。
 * `beta ≠ 0` 时 `bDir/hDir` 随之旋转，角点也跟着转到设计者摆放的位置。
 *
 * ## 输出里的几组数
 *
 *  - `axialMin/axialMax`：轴力单独产生的正应力（两端各一个值，无分布轴力时相等；
 *    min/max 让"两端端力不自洽"可被机器看见）；
 *  - `bending`：**逐主轴**的单向组合 `N/A ± M_axis/W_axis`（轴力 + 该轴弯矩），
 *    **忽略 `Iyz` 耦合**，只用于看两个方向各自的量级、与修复前的数值对照；
 *    它**不能**替代承载力验算要用的总极值；
 *  - `normalMin/normalMax`：**忽略 `Iyz`** 的四角纤维双向组合总应力极值
 *    （既有语义；`Iyz = 0` 时就是真实极值）；
 *  - `normalWithIyz`：**含 `Iyz` 耦合**的四角纤维总应力极值——有转角的截面
 *    承载力验算要用的就是这一对；`Iyz = 0` 时与 `normalMin/normalMax` 逐位相同。
 *    `maxNormalStressByCase` 已按它取控制值。
 *
 * ## 剪应力的口径
 *
 * `τ_max` 是 Timoshenko 梁的**平均**剪应力 `|V|/A_s`，不是截面上的真实峰值
 * （矩形截面的真实峰值是平均值的 1.5 倍）。它只用于量级判断；
 * 承载力验算（特别是混凝土斜截面）不能直接拿它当设计剪应力。
 *
 * ## `skipped` 触发条件（一律可读、可操作，**不产出数值、不当成 0**）
 *
 *  1. 两个端力来源都没有可做局部元组解释的段（`localEndForces` / `globalEndForces`
 *     缺省，或来源结构不可信；组合因缺端力整条跳过也在这里）；
 *  2. **该段的端力口径是全局分量**（`bases[i] === 'global'`）：全局节点力/力矩
 *     没有局部转角坐标，不能套 frame3d 的 12 元组公式；
 *  3. 单元类型不是 `frame3d` / `frame3d-plastic`（壳/实体等的应力恢复是另一套算法）；
 *  4. 端力 CSR / `bases` / `types` 自相矛盾（偏移长度、越界、非有限值、口径或
 *     类型标记长度与 `elementIds` 不一致等）；
 *  5. 端力表里没有该单元，或 frame3d 的段长不是 12；
 *  6. 单元两端结点缺失/坐标非法/长度为零（定不出局部轴）；
 *  7. `props` 缺 `A/Iu/Iv`，或 `bDir/hDir` 缺失/不是单位正交基/不与杆轴垂直；
 *  8. **旧 IR 有转角却没有惯性积**：没有局部系 `Iy/Iz/Iyz`，而
 *     `principalAngle ≠ 0` 或 `sectionAngle ≠ 0`（端力按几何轴投影会丢掉 `Iyz` 耦合，
 *     无法判断截面到底转没转；请重新派生）；
 *  9. **`Iyz` 与 `Iy/Iz` 不成组**：只给 `Iyz` 不给 `Iy/Iz`（无法判定对角项与正定）、
 *     或 `Iy/Iz` 只给一个、或 `Iy/Iz/Iyz` 不是有限数 / `Iy/Iz` 非正；
 * 10. **截面惯性矩矩阵非正定**：`I_y·I_z − I_yz² ≤ 0`（物理上不可能，数据有问题）；
 * 11. 缺最外纤维距离（`Wu/Wv` 与 `b/h` 都没有）；
 * 12. `Asu/Asv` 只给一个或值非法（零/负/NaN）；`Infinity` 合法（该方向忽略剪切，τ 取 0）；
 * 13. 计算过程出现非有限值（端力 × 投影的数值爆炸，宁可跳过也不给假数）。
 *
 * 第 8 条与 femrs 适配层一致：适配层对**没有局部系 `Iy/Iz/Iyz`** 且主轴有转角的
 * 旧 IR 本就拒绝求解（`assertLegacySectionNotTilted`）。`beta` 通道（派生 v16 起）
 * 写的是 `sectionAngle` + `Iy/Iz/Iyz`、**不写** `principalAngle`，所以
 * `principalAngle ≠ 0` **不再是障碍**——只要 props 带了 `Iyz`，就按上面的耦合公式算；
 * 真正的新闸门是"截面有转角、IR 却没有惯性积"。
 */

/* ─────────────────────────── 常量 ─────────────────────────── */

/** femrs `frame3d` 的单元类型标识。 */
const FRAME3D_TYPE = 'frame3d'

/** femrs 集中塑性铰的单元类型标识。 */
const FRAME3D_PLASTIC_TYPE = 'frame3d-plastic'

/**
 * 能否按局部 12 元组公式做应力恢复。
 *
 * 集中塑性铰是**小位移材料非线性**，端力与线性 `frame3d` 完全同口径
 * （局部端面力、12 元组 `[u,v,w,rx,ry,rz]×2`），只是来源字段不同
 * （在 `CaseResult.globalEndForces` 里，`bases` 标 `local`）。
 * 因此它和 `frame3d` 共用同一套应力恢复，不需要第二套算法。
 */
function isFrame3dLocalType(type: string): boolean {
  return type === FRAME3D_TYPE || type === FRAME3D_PLASTIC_TYPE
}

/** frame3d 的局部端力元组长度（`[u,v,w,rx,ry,rz]` × 2）。 */
const FRAME3D_END_FORCE_COUNT = 12

/** 单元端标号。 */
type ElementEnd = 'i' | 'j'

/* ─────────────────────────── 契约 ─────────────────────────── */

/**
 * 一个主方向（主惯性轴）上的外纤维正应力极值。
 *
 * `axis` 是**弯曲所绕的主轴**：`axis: 'u'` 用 `M_u/W_u`、`axis: 'v'` 用 `M_v/W_v`。
 * `min`/`max` 已叠加轴力（`N/A ± M_axis/W_axis`）。
 *
 * ⚠️ 这是**逐轴单向**的组合，**忽略 `Iyz` 耦合**；双向弯矩同时存在时，
 * 承载力验算请用 {@link ElementStressComplete.normalWithIyz}（四角纤维含耦合的总极值）。
 * 保留本字段是为了对照"两向各自多大、耦合又改变了多少"，不是设计值来源。
 */
export interface ElementStressBending {
  /** 弯曲所绕的截面主轴。 */
  readonly axis: 'u' | 'v'
  /** 该轴单向组合后最外纤维的最小总正应力（Pa，压为负）。 */
  readonly min: number
  /** 该轴单向组合后最外纤维的最大总正应力（Pa，拉为正）。 */
  readonly max: number
  /** 取到 `min` 的端。 */
  readonly minEnd: ElementEnd
  /** 取到 `max` 的端。 */
  readonly maxEnd: ElementEnd
}

/** 应力恢复成功的一条结果（数值齐全）。 */
export interface ElementStressComplete {
  /** 单元 id。 */
  readonly elementId: number
  /** 轴向正应力极值（Pa，拉为正）。无分布轴力时两端相等。 */
  readonly axialMin: number
  readonly axialMax: number
  /**
   * 弯曲正应力极值（Pa，含轴力叠加后的总正应力）：按两个主方向分别给
   * "最外纤维"的应力，并给出该值所在端。固定顺序 `['u', 'v']`。
   *
   * ⚠️ **忽略 `Iyz` 耦合**：只表示"这个方向单独作用时有多大"，
   * 用于与修复前对照，**不能**当承载力验算的设计值（用 {@link normalWithIyz}）。
   */
  readonly bending: readonly ElementStressBending[]
  /**
   * 四角纤维**同时组合双向弯矩、但忽略 `Iyz` 耦合**后的总正应力最小值（Pa）。
   *
   * 这是既有语义（修复前就是这个值）：`Iyz = 0` 时它就是真实极值。
   * 截面有转角（`Iyz ≠ 0`）时真实极值在 {@link normalWithIyz}——**设计要用后者**。
   * 保留这一对是为了让"耦合改变了多少"可被机器对照。
   */
  readonly normalMin: number
  /** 四角纤维合总正应力最大值（Pa，拉为正）；`Iyz ≠ 0` 时不含耦合项。 */
  readonly normalMax: number
  /** 取到 `normalMin` 的端。 */
  readonly normalMinEnd: ElementEnd
  /** 取到 `normalMax` 的端。 */
  readonly normalMaxEnd: ElementEnd
  /**
   * 非对称弯曲下四角纤维的总正应力极值（**含 `Iyz` 耦合**）。
   *
   * 这就是本文件「惯性积 `Iyz`：非对称弯曲」一节那条公式的结果：
   *
   * ```text
   *   σ = N/A + (I_z·M_y + I_yz·M_z)/K · z − (I_y·M_z + I_yz·M_y)/K · y
   * ```
   *
   * 成功时**恒出现**；`Iyz = 0`（缺省 / 显式 0 / 浮点残差）时与
   * {@link normalMin}/`normalMax` **逐位相同**。承载力验算用这一对：
   * 用 `normalMin/normalMax` 会把斜交梁的耦合项漏掉，应力看起来正常却是错的。
   */
  readonly normalWithIyz?: {
    /** 含 `Iyz` 耦合的四角纤维最小总正应力（Pa，压为负）。 */
    readonly min: number
    /** 含 `Iyz` 耦合的四角纤维最大总正应力（Pa，拉为正）。 */
    readonly max: number
    /** 取到 `min` 的端。 */
    readonly minEnd: ElementEnd
    /** 取到 `max` 的端。 */
    readonly maxEnd: ElementEnd
  }
  /** 剪应力极值（Pa）：`|V|/A_s` 的绝对值最大者（Timoshenko 平均剪应力）。 */
  readonly shearMax: number
  /** 取到 `shearMax` 的端。 */
  readonly shearMaxEnd: ElementEnd
  /**
   * 本次结果用到的近似（例如缺 `Asu/Asv` 时按 `5/6·A` 兜底）。
   *
   * 只在确实用了近似时出现；空数组省略。计算书应把这里的内容一并写出。
   */
  readonly approximations?: readonly string[]
  /** 成功时不出现（判别联合见 {@link ElementStressSkipped}）。 */
  readonly skipped?: undefined
}

/** 该单元给不出应力时的说明（**不产出数值**：缺端力 ≠ 应力为零）。 */
export interface ElementStressSkipped {
  /** 单元 id。 */
  readonly elementId: number
  /** 可操作的原因：缺什么、为什么不能当 0、下一步该做什么。 */
  readonly skipped: string
}

/**
 * 一个单元在某工况下的应力极值（弹性、线截面假定）。
 *
 * 判别联合：有 `skipped` 时**没有**任何数值字段——把"没算"当成"应力为零"
 * 会让下游包络/验算看起来完整而实际偏低，所以类型层面就不给数值。
 */
export type ElementStressExtremes = ElementStressComplete | ElementStressSkipped

/**
 * 一个单元两端的一对标量（i / j 端）。
 *
 * 为什么用固定字段而不是数组：分量图例/表格按名字读（`.i` / `.j`），
 * 数组下标 0/1 与"第几个单元"混在一起时极易读错端。
 */
export interface FrameStressEndValues {
  readonly i: number
  readonly j: number
}

/**
 * 一个框架单元在**某工况下的截面应力分量**（Pa，弹性、线截面假定）。
 *
 * 口径逐字固定（图例/文档与 `docs/frame-stress.md` 同源）：
 *
 *  - `axial`：`N/A`，**拉为正、压为负**；i 端 `−local[0]/A`、j 端 `+local[6]/A`；
 *  - `shearY`：`|V_y|/As2`（Timoshenko **平均**剪应力；i 端 `|local[1]|/As2`、
 *    j 端 `|local[7]|/As2`），取绝对值；
 *  - `shearZ`：`|V_z|/As3`（i 端 `|local[2]|/As3`、j 端 `|local[8]|/As3`），取绝对值；
 *  - `vonMises`：该端**四角纤维正应力中 |σ| 最大者**（轴力 + 双向弯矩，含 `Iyz`
 *    耦合）与同端两个剪应力分量合成：`σ_vm = sqrt(σ² + 3·(τ_y² + τ_z²))`。
 *    不含扭转剪应力、不含翼缘局部剪应力。
 *
 * 剪应力与 `elementStressExtremes` 的 `shearMax` 同口径（`|V|/A_s`），只是这里
 * 保留**分量**与**端**，供云图按构件两端着色。
 */
export interface FrameStressComponentValues {
  /** 单元 id。 */
  readonly elementId: number
  /** 轴向正应力（Pa，拉正压负）。 */
  readonly axial: FrameStressEndValues
  /** 局部 y 向剪应力（Pa，取绝对值）。 */
  readonly shearY: FrameStressEndValues
  /** 局部 z 向剪应力（Pa，取绝对值）。 */
  readonly shearZ: FrameStressEndValues
  /** 冯米斯应力（Pa，非负）。 */
  readonly vonMises: FrameStressEndValues
  /** 本次用到的近似（例如缺 `Asu/Asv` 时按 `5/6·A` 兜底）；空数组省略。 */
  readonly approximations?: readonly string[]
  /** 成功时不出现（判别联合见 {@link FrameStressComponentSkipped}）。 */
  readonly skipped?: undefined
}

/** 该单元给不出分量时应说明原因（**不产出数值**：缺端力 ≠ 应力为零）。 */
export interface FrameStressComponentSkipped {
  /** 单元 id。 */
  readonly elementId: number
  /** 可操作的原因（与 `elementStressExtremes` 同一套判定）。 */
  readonly skipped: string
}

/** 框架单元应力分量的逐单元结果。 */
export type FrameStressComponents = FrameStressComponentValues | FrameStressComponentSkipped

/** `maxNormalStressByCase` 的一项：某工况里绝对值最大的合总正应力。 */
export interface CaseMaxNormalStress {
  /** 工况/组合名（原样取自结果键）。 */
  readonly caseName: string
  /** 控制单元 id。 */
  readonly elementId: number
  /** 正应力极值（Pa）：**保留符号**（正 = 拉，负 = 压），取绝对值最大者。 */
  readonly value: number
  /** 该值所在的端。 */
  readonly end: ElementEnd
}

/* ─────────────────────────── 主函数 ─────────────────────────── */

/**
 * 组合截面（SRC / CFST）下，某分区材料的真实应力 = **换算名义应力 × n_i**。
 *
 * ## 口径（P2-B 明确化，UI 与计算书都按这条读）
 *
 * IR props 的 `A/Iu/Iv` 是**换算截面** `A_eq = Σn_iA_i`、`I_eq = Σn_iI_i`，
 * `E` 是参考材料 `E_ref`。本模块算出的 `σ = N/A_eq ± M·z/I_eq` 因此是**以
 * 参考材料为基准的换算名义应力**，不是任一分区的真实应力：
 *
 * ```text
 *   ε   = N/(E_ref·A_eq) ± M·z/(E_ref·I_eq)     ← 截面应变（各分区相同）
 *   σ_i = E_i·ε = n_i · σ_nominal              ← 第 i 块的真实应力
 *   n_i = E_i/E_ref                            ← props.composite.parts[i].n
 * ```
 *
 * 也就是说：**应力云图显示的是换算名义应力**（数值上等于参考材料若占满整个
 * 换算截面时的应力）；要看钢材 / 混凝土各自的实际应力，按 `n_i` 缩放
 * （钢 ~6.3、混凝土 1）。这是换算截面法的标准解释，不是近似——线弹性、平截面
 * 假定下 `n_i` 缩放是精确的。
 *
 * 返回 `undefined` 表示该单元不是组合截面（或 props 没有可追溯的明细）：
 * 此时名义应力就是该单一材料的真实应力，不需要缩放。
 *
 * @param props 单元 props（IR）
 * @param materialId 分区材料 id（与 `props.composite.parts[].materialId` 对应）
 */
export function compositeStressScaleOf(
  props: Readonly<Record<string, unknown>> | undefined,
  materialId: string,
): number | undefined {
  const composite = props?.['composite']
  if (!isPlainRecord(composite)) return undefined
  const parts = composite['parts']
  if (!Array.isArray(parts)) return undefined
  for (const part of parts) {
    if (!isPlainRecord(part)) continue
    if (part['materialId'] !== materialId) continue
    const n = part['n']
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined
  }
  return undefined
}

/** 本地普通对象守卫（结果层不 import 其它包的私有工具）。 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 逐单元恢复截面应力极值（弹性、线截面假定）。
 *
 * 输入：分析模型（只读结点坐标与单元 props）+ 一个工况/组合的求解结果。
 * 输出按 `model.elements` 顺序逐单元给出：能给数值的给 {@link ElementStressComplete}，
 * 给不出的给 {@link ElementStressSkipped} 并说明原因。
 *
 * 纯函数，不抛异常（结果层要能处理不完整/第三方结果），触发 `skipped` 的条件
 * 见文件头。**不做规范判据**：强度设计值、稳定系数、构造要求属规范插件。
 *
 * ## 组合截面（SRC / CFST）
 *
 * `A/Iu/Iv` 是换算截面、`E` 是参考材料 E，所以本函数给出的是**换算名义应力**
 * （`N/A_eq ± M/I_eq`）。每块材料的真实应力 = 名义应力 × `n_i`
 * （`n_i = E_i/E_ref`，见 {@link compositeStressScaleOf}）。弹性 + 平截面假定下
 * 这是精确关系；**显示层不应把名义应力直接标成"钢材应力 / 混凝土应力"**，
 * 需要分区应力时乘 `n_i`（或在 P3 的截面模块里按分区输出）。
 */
export function elementStressExtremes(
  model: AnalysisModel,
  caseResult: CaseResult,
): readonly ElementStressExtremes[] {
  const access = frameElementAccess(model, caseResult)
  if (!access.ok) {
    return model.elements.map((element) => skipped(element.id, access.reason))
  }
  return model.elements.map((element) =>
    elementStress(
      element,
      access.endForces,
      access.segmentByElementId,
      access.nodeById,
      access.filteredSegments,
    ),
  )
}

/** 一张端力表的逐单元访问结构；失败时给整表同一原因。 */
type FrameElementAccess =
  | {
      readonly ok: true
      readonly endForces: ElementLocalEndForces
      readonly segmentByElementId: ReadonlyMap<number, number>
      readonly nodeById: ReadonlyMap<number, Vector3>
      readonly filteredSegments: readonly LocalBasisEndForceSkip[]
    }
  | { readonly ok: false; readonly reason: string }

/**
 * 把 `CaseResult` 变成"逐单元怎么取端力"的只读访问结构。
 *
 * 两个结果出口（{@link elementStressExtremes} / {@link frameStressComponents}）
 * 都从这里进；缺端力或 CSR 不自洽时**整表**给同一原因——一处坏掉就是整表不可信，
 * 逐单元再编不同的理由只会让读者以为是个别单元的问题。
 */
function frameElementAccess(model: AnalysisModel, caseResult: CaseResult): FrameElementAccess {
  // 统一入口：线性表的局部段 + 非线性参考工况里塑性铰的局部段，两表合并、过滤全局段。
  // 只读 localEndForces 会让塑性铰（端力在 globalEndForces、bases=local）拿不到端力。
  const access = localBasisEndForces(caseResult)
  const endForces = access.table
  if (endForces === undefined) {
    return {
      ok: false,
      reason: describeMissingEndForces(caseResult.localEndForcesOmission, access.missing),
    }
  }

  // CSR 全局自洽：一处坏掉就整表不可信，逐单元再报同一原因（与包络的判定口径一致）。
  const layoutProblem = describeEndForceLayoutProblem(endForces)
  if (layoutProblem !== undefined) return { ok: false, reason: layoutProblem }

  // 单元 id → 切段下标。求解器按模型单元顺序导出，但这里按 id 查找：
  // 混合单元类型的模型里"第几个单元"与"第几段"不一定同序，按下标硬套会张冠李戴。
  const segmentByElementId = new Map<number, number>()
  for (let i = 0; i < endForces.elementIds.length; i++) {
    const id = endForces.elementIds[i]!
    if (!segmentByElementId.has(id)) segmentByElementId.set(id, i)
  }

  const nodeById = new Map<number, Vector3>()
  for (const node of model.nodes) {
    if (isVector3(node.coords)) nodeById.set(node.id, node.coords)
  }
  return { ok: true, endForces, segmentByElementId, nodeById, filteredSegments: access.skipped }
}

/**
 * 每个工况/组合里绝对值最大的合总正应力（四角纤维、双向弯矩已组合、
 * **含 `Iyz` 耦合**）。
 *
 * 用途：包络/工具摘要只需一个"控制值 + 位置"。选取规则：
 *
 *  - 取 `normalWithIyz.min` 与 `normalWithIyz.max` 中**绝对值更大**者
 *    （同等绝对值时取拉应力，便于有符号输出可复现）；
 *  - `value` **保留符号**（负 = 压），不取绝对值——绝对值留给调用方自己判断；
 *  - `skipped` 的单元不参与（不补 0）；某工况所有单元都 skipped 时**省略该工况**，
 *    原因用 {@link elementStressExtremes} 查（不在这里编一个数）。
 *
 * 为什么用 `normalWithIyz` 而不是 `normalMin/normalMax`：后者忽略耦合，
 * 斜交梁会算小（或算错方向），而"控制值"正是要拿去做验算的那个数——
 * 在这里退化解耦等于把修复过的错误又引入一处。
 *
 * 工况顺序 = 结果键序（与 `Object.keys` 一致，可复现）。
 */
export function maxNormalStressByCase(
  model: AnalysisModel,
  cases: Readonly<Record<string, CaseResult>>,
): readonly CaseMaxNormalStress[] {
  const results: CaseMaxNormalStress[] = []
  for (const [caseName, caseResult] of Object.entries(cases)) {
    let best: CaseMaxNormalStress | undefined
    for (const stress of elementStressExtremes(model, caseResult)) {
      if (stress.skipped !== undefined) continue
      // normalWithIyz 成功时恒出现；这里仍显式兜底，避免将来"可选"变成缺省时静默退回解耦值。
      const totals = stress.normalWithIyz ?? {
        min: stress.normalMin,
        max: stress.normalMax,
        minEnd: stress.normalMinEnd,
        maxEnd: stress.normalMaxEnd,
      }
      const candidates: readonly { value: number; end: ElementEnd }[] = [
        { value: totals.min, end: totals.minEnd },
        { value: totals.max, end: totals.maxEnd },
      ]
      for (const candidate of candidates) {
        if (best === undefined || isMoreSevere(candidate.value, best.value)) {
          best = { caseName, elementId: stress.elementId, value: candidate.value, end: candidate.end }
        }
      }
    }
    if (best !== undefined) results.push(best)
  }
  return results
}

/** 候选值是否比当前控制值更不利：先比绝对值，平局取拉应力（正号）。 */
function isMoreSevere(candidate: number, current: number): boolean {
  const candidateMagnitude = Math.abs(candidate)
  const currentMagnitude = Math.abs(current)
  if (candidateMagnitude !== currentMagnitude) return candidateMagnitude > currentMagnitude
  return candidate > current
}

/* ─────────────────────────── 单单元 ─────────────────────────── */

/** 单单元应力恢复所需的几何 / 截面 / 端力读取器（极值与分量两个出口共用）。 */
interface FrameStressInputs {
  readonly section: StressSection
  readonly iy: number
  readonly iz: number
  readonly iyz: number
  readonly det: number
  readonly asY: number
  readonly asZ: number
  readonly local: (offset: number) => number
  /** 截面几何基（`bDir/hDir`，单位正交、垂直于杆轴）。 */
  readonly u: Vector3
  readonly v: Vector3
  /** femrs 局部轴 `ey/ez`（逐主轴单向组合的投影用）。 */
  readonly ey: Vector3
  readonly ez: Vector3
  /** `bDir/hDir` 与局部 y/z 的方向余弦（四角纤维坐标用）。 */
  readonly dotEyU: number
  readonly dotEyV: number
  readonly dotEzU: number
  readonly dotEzV: number
}

type FrameStressInputsResult =
  | { readonly ok: true; readonly inputs: FrameStressInputs }
  | { readonly ok: false; readonly reason: string }

/**
 * 解析一个单元的应力恢复输入；不满足条件时返回**可读原因**（不抛异常）。
 *
 * 这里是所有 `skipped` 判定的**唯一实现**：类型、端力布局、结点与局部轴、
 * 截面特性、投影惯性矩/惯性积、投影剪切面积。{@link elementStressExtremes}
 * 与 {@link frameStressComponents} 都从这里拿输入，所以同一份结果不可能
 * 出现"极值跳过、分量却给出数值"的两套判定。
 */
function resolveFrameStressInputs(
  element: AnalysisElement,
  endForces: ElementLocalEndForces,
  segmentByElementId: ReadonlyMap<number, number>,
  nodeById: ReadonlyMap<number, Vector3>,
  filteredSegments: readonly LocalBasisEndForceSkip[],
): FrameStressInputsResult {
  const segment = segmentByElementId.get(element.id)
  if (segment === undefined) {
    // 统一入口已把异口径段（全局节点分量等）滤掉并留下原因：优先用它，
    // 否则会退化成"端力表里没有这个单元"，读的人会误以为模型对不上。
    const filtered = filteredSegments.find((item) => item.elementId === element.id)
    if (filtered !== undefined) return { ok: false, reason: filtered.reason }
    return {
      ok: false,
      reason:
        `端力表里没有单元 ${element.id}：` +
        'localEndForces / globalEndForces 的局部段都不含该单元。' +
        '端力与模型的单元集合必须一致——缺一段说明这不是同一份模型的解，' +
        '按下标读会读到别的单元的端力。请用同一模型重算，或检查结果缓存是否过期。',
    }
  }

  // 口径已由统一入口过滤（这里只会有 local 段）；类型仍决定公式是否适用。
  // 布局自洽性已在调用方校验，这里的下标都在界内。
  const tableType = endForces.types[segment]!
  if (!isFrame3dLocalType(tableType) || !isFrame3dLocalType(element.type)) {
    const modelHint =
      element.type === tableType ? '' : `（模型单元类型是「${element.type}」，与端力表不一致）`
    return {
      ok: false,
      reason:
        `未支持该单元类型的应力恢复：单元 ${element.id} 的类型是「${element.type}」，` +
        `端力表标注为「${tableType}」${modelHint}；` +
        '当前只支持 frame3d / frame3d-plastic（12 元组局部端力）。' +
        '壳/实体等单元的应力恢复需要各自的形函数与材料矩阵，是另一套算法；' +
        '不要用杆件的 12 元组公式硬套。',
    }
  }

  const start = endForces.offsets[segment]!
  const end = endForces.offsets[segment + 1]!
  const length = end - start
  if (length !== FRAME3D_END_FORCE_COUNT) {
    return {
      ok: false,
      reason:
        `单元 ${element.id} 是 frame3d / frame3d-plastic，但端力段长是 ${length} 而不是 12：` +
        '12 元组对应 [u,v,w,rx,ry,rz]×2。段长不对说明端力不是 frame3d 的局部元组，' +
        '按 0–11 取分量会读出别的物理量。',
    }
  }

  // ── 两端结点与 femrs 局部轴 ──────────────────────────────
  const firstNode = element.nodes[0]
  const secondNode = element.nodes[1]
  if (firstNode === undefined || secondNode === undefined) {
    return {
      ok: false,
      reason:
        `单元 ${element.id} 的结点不足两个（nodes = [${element.nodes.join(', ')}]）：` +
        'frame3d 必须连接 i / j 两个结点才能定义局部轴。',
    }
  }
  const p1 = nodeById.get(firstNode)
  const p2 = nodeById.get(secondNode)
  if (p1 === undefined || p2 === undefined) {
    return {
      ok: false,
      reason:
        `单元 ${element.id} 引用的结点（${firstNode} / ${secondNode}）在模型里找不到或坐标非法：` +
        '定不出局部轴，端力的局部 y/z 分量没有意义。',
    }
  }
  // 结点坐标在上面的 `nodeById` 构建时已保证是有限数（`isVector3`），
  // 所以逐分量相等就是长度为零。结果层不能抛异常，先转成 skipped；
  // 其余情形交给共享的 `frameAxes`（与 femrs 内核逐位同式）。
  if (p1[0] === p2[0] && p1[1] === p2[1] && p1[2] === p2[2]) {
    return {
      ok: false,
      reason: `单元 ${element.id} 的两端结点重合（长度为零）：定不出局部轴，端力不可能有物理意义。`,
    }
  }
  const axes = frameAxes(p1, p2)
  const { e2: ey, e3: ez } = axes

  // ── 截面特性（A/Iu/Iv + 纤维距离 + 剪切面积） ──────────────
  const section = stressSection(element, axes.e1)
  if (typeof section === 'string') return { ok: false, reason: section }

  // ── 局部 y/z 系惯性矩与惯性积 ─────────────────────────────
  const { u, v } = section
  // 四角纤维的局部 y/z 坐标（与投影共用同一组方向余弦）。
  const dotEyU = dot(ey, u)
  const dotEyV = dot(ey, v)
  const dotEzU = dot(ez, u)
  const dotEzV = dot(ez, v)
  // 新 IR（派生 v16 起）直接把**局部 y/z 系**的 Iy/Iz 写进 props：直接用，
  // 与 femrs 适配层同一组几何——否则刚度与应力恢复来自两套惯性矩。
  // 旧 IR 没有这组键：按主方向投影（与适配层共用 `geometry.ts` 的同一实现）。
  const projectedMoments = projectPrincipalMoments(
    { Iu: section.Iu, Iv: section.Iv },
    { u, v },
    { e2: ey, e3: ez },
  )
  const iy = section.Iy ?? projectedMoments.I2
  const iz = section.Iz ?? projectedMoments.I3
  if (!(iy > 0) || !(iz > 0)) {
    return {
      ok: false,
      reason:
        `单元 ${element.id} 的局部 y/z 系惯性矩为 Iy=${formatNumber(iy)}、Iz=${formatNumber(iz)}：` +
        '必须为正的有限数（新 IR 直接用 props 的 Iy/Iz；旧 IR 由 Iu/Iv 按 bDir/hDir 投影）。' +
        '截面方向 bDir/hDir 必须与杆轴垂直、并张成垂直于杆轴的平面，否则弯曲应力无从谈起。',
    }
  }

  // 惯性积：缺省 = 0；显式 0 与浮点残差（例如 beta=90° 的 cos(π/2)）同样按 0 处理，
  // 走**与修复前逐位一致**的解耦公式。`Iyz = 0` 与不写该键必须 deepEqual。
  const iyz =
    section.Iyz === undefined ||
    Math.abs(section.Iyz) <= IYZ_ZERO_TOLERANCE * Math.sqrt(iy * iz)
      ? 0
      : section.Iyz
  // K = Iy·Iz − Iyz² 是截面惯性矩矩阵的行列式；非正定 ⇒ 弯曲刚度矩阵退化/不定。
  const det = iyz === 0 ? iy * iz : iy * iz - iyz * iyz
  if (!(det > 0) || !Number.isFinite(det)) {
    return {
      ok: false,
      reason:
        `单元 ${element.id} 的截面惯性矩矩阵退化或非正定：Iy·Iz − Iyz² = ${formatNumber(det)}` +
        `（Iy=${formatNumber(iy)}、Iz=${formatNumber(iz)}、Iyz=${formatNumber(iyz)}）。` +
        '物理上必须 Iy·Iz > Iyz² 且两者都是正的有限数，否则两个弯曲平面耦合后的' +
        '刚度矩阵退化或不定，解出来的位移与应力都没有意义。出现它说明 props 的 ' +
        'Iy/Iz/Iyz（或 Iu/Iv 与 sectionAngle）自相矛盾，请检查派生结果或外部 IR。',
    }
  }

  const projectedShear = projectShearAreas(
    { Asu: section.Asu, Asv: section.Asv },
    { u, v },
    { e2: ey, e3: ez },
  )
  const asY = projectedShear.As2
  const asZ = projectedShear.As3
  if (!(asY > 0) || !(asZ > 0)) {
    return {
      ok: false,
      reason:
        `单元 ${element.id} 的 Asu/Asv 投影到 femrs 局部轴后为 ${formatNumber(asY)} / ${formatNumber(asZ)}：` +
        '投影后的剪切面积必须为正（或 Infinity）。为 0 说明 bDir/hDir 与杆轴的关系不成立。',
    }
  }

  const local = (offset: number): number => endForces.values[start + offset]!
  return {
    ok: true,
    inputs: {
      section,
      iy,
      iz,
      iyz,
      det,
      asY,
      asZ,
      local,
      u,
      v,
      ey,
      ez,
      dotEyU,
      dotEyV,
      dotEzU,
      dotEzV,
    },
  }
}

/** 一端的轴向正应力（Pa，拉正压负）：i 端 `−local[0]/A`、j 端 `+local[6]/A`。 */
function axialStressAt(inputs: FrameStressInputs, end: ElementEnd): number {
  return (end === 'i' ? -inputs.local(0) : inputs.local(6)) / inputs.section.A
}

/** 一端的截面内力矩（不是节点力矩本身；符号见文件头）。 */
function sectionMomentAt(
  inputs: FrameStressInputs,
  end: ElementEnd,
): { readonly my: number; readonly mz: number } {
  return end === 'i'
    ? { my: -inputs.local(4), mz: -inputs.local(5) }
    : { my: inputs.local(10), mz: inputs.local(11) }
}

/**
 * 一端的四角纤维正应力（顺序固定：`(+cU,+cV)`、`(+cU,−cV)`、`(−cU,+cV)`、`(−cU,−cV)`）。
 *
 * `coupled=false` 是既有语义（忽略 `Iyz`），`true` 是含耦合的完整公式；
 * 两者在 `Iyz = 0` 时逐位相同（由 `stress.test.ts` 的 deepEqual 钉住）。
 */
function cornerStressesAt(
  inputs: FrameStressInputs,
  end: ElementEnd,
  coupled: boolean,
): readonly number[] {
  const { section, iy, iz, iyz, det, dotEyU, dotEyV, dotEzU, dotEzV } = inputs
  const moment = sectionMomentAt(inputs, end)
  const axialStress = axialStressAt(inputs, end)
  const values: number[] = []
  for (const signU of [1, -1] as const) {
    for (const signV of [1, -1] as const) {
      const uCoord = signU * section.cU
      const vCoord = signV * section.cV
      const y = uCoord * dotEyU + vCoord * dotEyV
      const z = uCoord * dotEzU + vCoord * dotEzV
      values.push(
        coupled
          ? axialStress +
              ((iz * moment.my + iyz * moment.mz) * z) / det -
              ((iy * moment.mz + iyz * moment.my) * y) / det
          : axialStress + (moment.my * z) / iy - (moment.mz * y) / iz,
      )
    }
  }
  return values
}

/**
 * 单个单元的应力恢复（极值口径）。
 *
 * 顺序是刻意的：**先判单元类型与端力布局，再碰 props**——
 * 前者决定"这套公式是否适用"，后者只在适用时才需要。
 * 判定与截面解析已抽到 {@link resolveFrameStressInputs}，与分量出口
 * {@link frameStressComponents} 共用同一份，避免两处各判一遍。
 */
function elementStress(
  element: AnalysisElement,
  endForces: ElementLocalEndForces,
  segmentByElementId: ReadonlyMap<number, number>,
  nodeById: ReadonlyMap<number, Vector3>,
  filteredSegments: readonly LocalBasisEndForceSkip[],
): ElementStressExtremes {
  const resolved = resolveFrameStressInputs(
    element,
    endForces,
    segmentByElementId,
    nodeById,
    filteredSegments,
  )
  if (!resolved.ok) return skipped(element.id, resolved.reason)
  const inputs = resolved.inputs
  const { section, iyz, asY, asZ, local } = inputs
  const { u, v, ey, ez } = inputs

  // ── 端力取值 ────────────────────────────────────────────
  const axialAt = (end: ElementEnd): number => axialStressAt(inputs, end)
  const momentAt = (end: ElementEnd): { readonly my: number; readonly mz: number } =>
    sectionMomentAt(inputs, end)

  const ends: readonly ElementEnd[] = ['i', 'j']
  const axialCandidates: readonly { readonly value: number; readonly end: ElementEnd }[] =
    ends.map((end) => ({ value: axialAt(end), end }))
  const axial = extremesOf(axialCandidates)

  // ── 逐主轴单向组合：N/A ± M_axis/W_axis ──────────────────
  const bending: ElementStressBending[] = []
  for (const axis of ['u', 'v'] as const) {
    const inertia = axis === 'u' ? section.Iu : section.Iv
    const fiberDistance = axis === 'u' ? section.cV : section.cU
    const axisDirection = axis === 'u' ? u : v
    const values: { readonly value: number; readonly end: ElementEnd }[] = []
    for (const end of ends) {
      const moment = momentAt(end)
      // M_axis = M · axis；M = M_y·ey + M_z·ez。
      const mAxis = moment.my * dot(ey, axisDirection) + moment.mz * dot(ez, axisDirection)
      const axialStress = axialAt(end)
      const outer = (mAxis * fiberDistance) / inertia
      // 两个纤维（+c 与 −c）都取：结果与 u–v–x 的手性无关，也不会漏掉受压侧。
      values.push({ value: axialStress + outer, end })
      values.push({ value: axialStress - outer, end })
    }
    const axisExtremes = extremesOf(values)
    bending.push({
      axis,
      min: axisExtremes.min,
      max: axisExtremes.max,
      minEnd: axisExtremes.minEnd,
      maxEnd: axisExtremes.maxEnd,
    })
  }

  // ── 四角纤维：双向弯矩同时组合 ───────────────────────────
  // 第一组是**忽略 Iyz** 的既有语义（normalMin/normalMax 保留它作对照）；
  // 第二组含耦合项，进 normalWithIyz。iyz = 0 时第二组直接复用第一组，
  // 结果与修复前逐位一致。
  const corners: { readonly value: number; readonly end: ElementEnd }[] = []
  const cornersWithIyz: { readonly value: number; readonly end: ElementEnd }[] = []
  for (const end of ends) {
    for (const value of cornerStressesAt(inputs, end, false)) corners.push({ value, end })
    // 见文件头「惯性积 Iyz」一节：由 ∫σ=N、∫zσ=M_y、−∫yσ=M_z 解出的
    // a、b 代回 σ = N/A + a·y + b·z。
    if (iyz !== 0) {
      for (const value of cornerStressesAt(inputs, end, true)) cornersWithIyz.push({ value, end })
    }
  }
  const normal = extremesOf(corners)
  const normalWithIyz = iyz === 0 ? normal : extremesOf(cornersWithIyz)

  // ── 剪力：|V|/A_s ───────────────────────────────────────
  // j 端的剪力分量与 i 端等值反号（V_y(j) = −local[7]、V_z(j) = −local[8]），
  // 这里取绝对值，所以直接读各端分量即可。
  const shearCandidates: { readonly value: number; readonly end: ElementEnd }[] = [
    { value: Math.abs(local(1)) / asY, end: 'i' },
    { value: Math.abs(local(2)) / asZ, end: 'i' },
    { value: Math.abs(local(7)) / asY, end: 'j' },
    { value: Math.abs(local(8)) / asZ, end: 'j' },
  ]
  const shear = extremesOf(shearCandidates)

  // ── 非有限值兜底：结果层宁可跳过，也不给假数 ──────────────
  const numbers = [
    axial.min,
    axial.max,
    normal.min,
    normal.max,
    normalWithIyz.min,
    normalWithIyz.max,
    shear.max,
    ...bending.flatMap((item) => [item.min, item.max]),
  ]
  if (!numbers.every((value) => Number.isFinite(value))) {
    return skipped(
      element.id,
      `单元 ${element.id} 的应力计算出现非有限值（端力或截面特性里可能有未校验的极端数）。` +
        '结果不可信时不给应力——跳过坏值再报一个"看起来正常"的极值等于把坏结果洗白。',
    )
  }

  return {
    elementId: element.id,
    axialMin: axial.min,
    axialMax: axial.max,
    bending,
    normalMin: normal.min,
    normalMax: normal.max,
    normalMinEnd: normal.minEnd,
    normalMaxEnd: normal.maxEnd,
    normalWithIyz: {
      min: normalWithIyz.min,
      max: normalWithIyz.max,
      minEnd: normalWithIyz.minEnd,
      maxEnd: normalWithIyz.maxEnd,
    },
    shearMax: shear.max,
    shearMaxEnd: shear.maxEnd,
    ...(section.approximations.length === 0
      ? {}
      : { approximations: section.approximations }),
  }
}

/* ─────────────────────────── 框架应力分量 ─────────────────────────── */

/**
 * 逐 **frame 单元**恢复截面应力分量（Pa；轴向保留符号，剪应力/冯米斯非负）。
 *
 * 与 {@link elementStressExtremes} 共用 {@link frameElementAccess} +
 * {@link resolveFrameStressInputs}：同一套 `skipped` 判定、同一组截面特性与
 * 投影惯性矩（含 `Iyz` 耦合）。差别只在**输出形状**——极值出口给 min/max，
 * 这里给两端的四分量，供演示服务端聚合成构件云图。
 *
 * 纯函数，不抛异常；单位 Pa（文档层 SI），客户端显示时才换算 MPa。
 */
export function frameStressComponents(
  model: AnalysisModel,
  caseResult: CaseResult,
): readonly FrameStressComponents[] {
  const access = frameElementAccess(model, caseResult)
  if (!access.ok) {
    return model.elements.map((element) => ({
      elementId: element.id,
      skipped: access.reason,
    }))
  }
  return model.elements.map((element) => {
    const resolved = resolveFrameStressInputs(
      element,
      access.endForces,
      access.segmentByElementId,
      access.nodeById,
      access.filteredSegments,
    )
    if (!resolved.ok) return { elementId: element.id, skipped: resolved.reason }
    return frameStressOfElement(element.id, resolved.inputs)
  })
}

/** 一端的四个应力分量。 */
interface FrameStressAtEnd {
  readonly axial: number
  readonly shearY: number
  readonly shearZ: number
  readonly vonMises: number
}

/**
 * 一端的四分量：轴力 `N/A`、两向平均剪应力 `|V|/A_s`、以及由**四角纤维
 * |σ| 最大者**与两个剪应力合成的冯米斯应力。
 *
 * 「|σ| 最大者」取的是**有符号**的 σ（再平方进 vm），所以受拉/受压侧的选择
 * 不影响 vm 的数值——但保留符号能让单测直接对拍四角公式。
 */
function frameStressAtEnd(inputs: FrameStressInputs, end: ElementEnd): FrameStressAtEnd {
  const { asY, asZ, iyz } = inputs
  const axial = axialStressAt(inputs, end)
  const shearY = Math.abs(inputs.local(end === 'i' ? 1 : 7)) / asY
  const shearZ = Math.abs(inputs.local(end === 'i' ? 2 : 8)) / asZ
  let sigma = 0
  let hasCorner = false
  for (const value of cornerStressesAt(inputs, end, iyz !== 0)) {
    if (!hasCorner || Math.abs(value) > Math.abs(sigma)) {
      sigma = value
      hasCorner = true
    }
  }
  const vonMises = Math.sqrt(sigma * sigma + 3 * (shearY * shearY + shearZ * shearZ))
  return { axial, shearY, shearZ, vonMises }
}

/** 把一端的四分量装成单元级结果；非有限值一律跳过（不给假数）。 */
function frameStressOfElement(
  elementId: number,
  inputs: FrameStressInputs,
): FrameStressComponents {
  const i = frameStressAtEnd(inputs, 'i')
  const j = frameStressAtEnd(inputs, 'j')
  const values = [i.axial, i.shearY, i.shearZ, i.vonMises, j.axial, j.shearY, j.shearZ, j.vonMises]
  if (!values.every((value) => Number.isFinite(value))) {
    return {
      elementId,
      skipped:
        `单元 ${elementId} 的框架应力分量出现非有限值（端力或截面特性里可能有未校验的极端数）。` +
        '结果不可信时不给应力——跳过坏值再报一个"看起来正常"的分量等于把坏结果洗白。',
    }
  }
  return {
    elementId,
    axial: { i: i.axial, j: j.axial },
    shearY: { i: i.shearY, j: j.shearY },
    shearZ: { i: i.shearZ, j: j.shearZ },
    vonMises: { i: i.vonMises, j: j.vonMises },
    ...(inputs.section.approximations.length === 0
      ? {}
      : { approximations: inputs.section.approximations }),
  }
}

/* ─────────────────────────── 截面解析 ─────────────────────────── */

/** `stressSection` 成功时的截面量。 */
interface StressSection {
  readonly A: number
  readonly Iu: number
  readonly Iv: number
  /**
   * 局部 y/z 系惯性矩；`undefined` = 旧 IR，由 `Iu/Iv` 按 `bDir/hDir` 投影。
   *
   * 新 IR（派生 v16 起）直接给出这两个值，与 femrs 适配层同一组几何。
   */
  readonly Iy: number | undefined
  readonly Iz: number | undefined
  /** 惯性积 `+∫y·z dA`；`undefined` = 缺省 0（解耦）。 */
  readonly Iyz: number | undefined
  /** u 向最远纤维距离（= Iv/Wv 或 b/2）。 */
  readonly cU: number
  /** v 向最远纤维距离（= Iu/Wu 或 h/2）。 */
  readonly cV: number
  /** u 向剪切面积（可为 Infinity，表示该方向忽略剪切）。 */
  readonly Asu: number
  /** v 向剪切面积（可为 Infinity）。 */
  readonly Asv: number
  /**
   * 截面几何基方向（`bDir/hDir`，单位、与杆轴垂直、互相正交、已叠加 `beta`）。
   *
   * 它不是主轴方向：主轴相对几何基的转角（`principalAngle`）已经折进
   * `Iy/Iz/Iyz`。这里用它取四角纤维坐标与投影剪切面积。
   */
  readonly u: Vector3
  readonly v: Vector3
  /** 本次用到的近似说明（空 = 全是确切值）。 */
  readonly approximations: readonly string[]
}

/**
 * 解析应力恢复需要的截面量；不满足条件时返回**可读原因**（不抛异常）。
 *
 * 与求解器适配层保持同一组前提（`A/Iu/Iv` 正有限、`bDir/hDir` 单位正交且垂直于杆轴、
 * 新 IR 的 `Iy/Iz/Iyz` 合法且正定、旧 IR 的 `principalAngle` 放行），
 * 这样"能算出端力"与"能恢复应力"面对的是同一套几何；
 * 唯一多要求的是**最外纤维距离**（`Wu/Wv` 或 `b/h`），因为它不在刚度里、求解器不需要。
 *
 * 惯性矩来源两条互斥路径（与适配层 `localFrameMoments` 同一套判据）：
 *
 *  1. 有 `Iy/Iz`（新 IR）：直接用；`Iyz` 可缺省（= 0），给出时必须有限；
 *  2. 没有 `Iy/Iz`（旧 IR）：由 `Iu/Iv` 按 `bDir/hDir` 投影；此时截面有转角
 *     （`principalAngle ≠ 0` 或 `sectionAngle ≠ 0`）就**无法表达耦合**，跳过。
 */
function stressSection(element: AnalysisElement, ex: Vector3): StressSection | string {
  const props = element.props ?? {}

  const missingMoments = (['A', 'Iu', 'Iv'] as const).filter(
    (key) => positiveNumber(props[key]) === undefined,
  )
  if (missingMoments.length > 0) {
    return (
      `单元 ${element.id} 无法恢复应力：props 缺 ${missingMoments.join(' / ')}` +
      '（面积与主惯性矩，须为正的有限数；A 用 m²、Iu/Iv 用 m⁴）。' +
      '没有它们就算不出 σ = N/A 与 M·c/I。' +
      `实际 props 键：[${Object.keys(props).sort().join(', ')}]。` +
      '请用派生规则生成截面属性，或补全 properties.A/Iu/Iv。'
    )
  }
  const A = positiveNumber(props['A'])!
  const Iu = positiveNumber(props['Iu'])!
  const Iv = positiveNumber(props['Iv'])!

  // ── 局部 y/z 系惯性矩与惯性积（新 IR；旧 IR 没有这组键） ─────
  //
  // 派生 v16 起成组写 Iy/Iz（可带 Iyz）；`Iyz = +∫y·z dA`，与内核同一定义。
  // 这组键出现时适配层直接把它交给内核、不再按 bDir/hDir 投影，所以应力层
  // 也必须直接用——否则刚度与应力恢复来自两套惯性矩。
  const rawIy = props['Iy']
  const rawIz = props['Iz']
  const rawIyz = props['Iyz']
  const hasIy = rawIy !== undefined
  const hasIz = rawIz !== undefined
  const hasIyz = rawIyz !== undefined
  let Iy: number | undefined
  let Iz: number | undefined
  let Iyz: number | undefined
  if (hasIy || hasIz) {
    if (!hasIy || !hasIz) {
      return (
        `单元 ${element.id} 的 props 只给了局部系 Iy 或 Iz 之一` +
        `（Iy=${formatValue(rawIy)}、Iz=${formatValue(rawIz)}）：` +
        '两者是同一组局部轴上的对角量，必须成组给出。缺一个就无法判断另一个该用什么，' +
        '静默补一个等于混进两套假设。'
      )
    }
    const iyValue = positiveNumber(rawIy)
    const izValue = positiveNumber(rawIz)
    if (iyValue === undefined || izValue === undefined) {
      return (
        `单元 ${element.id} 的局部系截面特性不合法（Iy=${formatValue(rawIy)}、` +
        `Iz=${formatValue(rawIz)}）：必须是正的有限数（m⁴）。` +
        '派生层写出的 Iy/Iz 由 Iu/Iv 与 sectionAngle 按旋转公式算出；' +
        '出现 0 / 负数 / NaN 说明派生或外部 IR 已经坏了。'
      )
    }
    Iy = iyValue
    Iz = izValue
  }
  if (hasIyz) {
    if (!hasIy || !hasIz) {
      return (
        `单元 ${element.id} 的 props 给了惯性积 Iyz=${formatValue(rawIyz)} 却没有局部系 ` +
        'Iy/Iz：Iyz 与 Iy/Iz 必须成组给出（同一组局部轴）。只有 Iyz 无法判断对角项、' +
        '也无法校验 Iy·Iz > Iyz²（正定），请重新派生或补全 Iy/Iz。'
      )
    }
    if (typeof rawIyz !== 'number' || !Number.isFinite(rawIyz)) {
      return (
        `单元 ${element.id} 的惯性积 Iyz=${formatValue(rawIyz)} 非法：` +
        '必须是有限数（m⁴，内核约定 +∫y·z dA）；NaN / Infinity 会让弯曲刚度矩阵失效。'
      )
    }
    Iyz = rawIyz
  }

  // 旧 IR 的转角闸门：没有局部系 Iy/Iz 时，Iu/Iv 只能按 bDir/hDir 投影，
  // 截面一有转角就会把主轴放到错误方向、并丢掉 Iyz 耦合。
  if (!hasIy) {
    const angle = props['principalAngle']
    if (angle !== undefined) {
      if (typeof angle !== 'number' || !Number.isFinite(angle)) {
        return (
          `单元 ${element.id} 的 principalAngle=${formatValue(angle)} 非法：` +
          '主轴转角必须是有限数（弧度）。无法确认它是 0 时不能按几何轴恢复应力；' +
          '请删除该键（缺省等同 0）或给出正确数值。'
        )
      }
      if (Math.abs(angle) > PRINCIPAL_ANGLE_TOLERANCE) {
        return (
          `单元 ${element.id} 的截面主轴相对几何轴有转角 principalAngle=${angle} rad，` +
          '但 props 没有局部系的 Iy/Iz/Iyz：端力按 bDir/hDir 几何轴投影会算错纤维方向与' +
          '惯性矩，并丢掉 Iyz 耦合项。femrs 适配层对这类旧 IR 本就拒绝求解；' +
          '请重新派生（v16 起会写出 Iy/Iz/Iyz/sectionAngle），或把主轴转角折进 bDir/hDir。'
        )
      }
    }
  }

  // `sectionAngle` 是 beta + principalAngle 的合成角，派生 v16 起与 Iy/Iz/Iyz
  // 一起写。出现非零 sectionAngle 却没有 Iyz 说明 IR 不完整：无法判断截面
  // 到底转没转，"按 Iyz = 0 硬算"会静默丢掉耦合项。
  const sectionAngle = props['sectionAngle']
  if (sectionAngle !== undefined) {
    if (typeof sectionAngle !== 'number' || !Number.isFinite(sectionAngle)) {
      return (
        `单元 ${element.id} 的 sectionAngle=${formatValue(sectionAngle)} 非法：` +
        '必须是有限数（弧度，beta + principalAngle 的合成角）。'
      )
    }
    if (!hasIyz && Math.abs(sectionAngle) > PRINCIPAL_ANGLE_TOLERANCE) {
      return (
        `单元 ${element.id} 的截面有转角 sectionAngle=${sectionAngle} rad` +
        '（来自 beta + principalAngle），但 props 没有惯性积 Iyz：' +
        '无法判断两个弯曲平面是否耦合，按 Iyz = 0 算会丢掉耦合项且不报错。' +
        '派生 v16 起会同时写出 Iy/Iz/Iyz/sectionAngle；请重新派生该单元。'
      )
    }
  }

  const u = props['bDir']
  const v = props['hDir']
  if (!isVector3(u) || !isVector3(v)) {
    return (
      `单元 ${element.id} 缺少截面方向 bDir / hDir（或不是三元数组）：` +
      'femrs 的局部 y/z 由杆件坐标决定，必须把截面主方向投影过去；' +
      '没有方向就分不清 Iu/Iv 哪个绕哪根轴。实际 props 键：' +
      `[${Object.keys(props).sort().join(', ')}]。`
    )
  }
  const axesProblem = sectionAxesProblem(u, v, ex)
  if (axesProblem !== undefined) {
    return (
      `单元 ${element.id}：${axesProblem}` +
      '请重新派生该单元（bDir/hDir 必须是垂直于杆轴的单位正交基）。'
    )
  }

  // 最外纤维距离：优先 Wu/Wv（形状路径都写，且编码了不对称截面的最远距离），
  // 其次旧版 b/h；两者都没有就跳过——绝不猜一个 c。
  const Wu = positiveNumber(props['Wu'])
  const Wv = positiveNumber(props['Wv'])
  let cU: number
  let cV: number
  if (Wu !== undefined && Wv !== undefined) {
    cU = Iv / Wv
    cV = Iu / Wu
  } else {
    const b = positiveNumber(props['b'])
    const h = positiveNumber(props['h'])
    if (b === undefined || h === undefined) {
      return (
        `单元 ${element.id} 缺最外纤维距离：props 没有成对的 Wu/Wv，也没有矩形 b/h。` +
        '四角纤维要算 M·c/I，c 是截面最远纤维到形心的距离，不能凭空假定；' +
        '显式 properties（A/Iu/Iv/J）路径不输出 Wu/Wv 与 b/h，' +
        '要用应力恢复请补 Wu/Wv，或按矩形补 b/h（米）。' +
        `实际 props 键：[${Object.keys(props).sort().join(', ')}]。`
      )
    }
    cU = b / 2
    cV = h / 2
  }
  if (!Number.isFinite(cU) || !Number.isFinite(cV) || !(cU > 0) || !(cV > 0)) {
    return (
      `单元 ${element.id} 换算出的最外纤维距离为 cU=${formatNumber(cU)}、cV=${formatNumber(cV)}：` +
      '必须为正的有限数（Wu/Wv 与 Iu/Iv 的数值可能到了极端量级）。'
    )
  }

  // 剪切面积：成对给或成对缺省；Infinity 合法（该主方向忽略剪切）。
  const approximations: string[] = []
  const rawAsu = props['Asu']
  const rawAsv = props['Asv']
  let Asu: number
  let Asv: number
  if (rawAsu === undefined && rawAsv === undefined) {
    Asu = RECT_SHEAR_FACTOR * A
    Asv = RECT_SHEAR_FACTOR * A
    approximations.push(
      '剪切面积：props 未给 Asu/Asv，按 5/6·A 近似（矩形截面口径；' +
        'H / 箱形 / 圆管的真实剪切面积主要由腹板或管壁承担，与 5/6·A 可能差数倍）。',
    )
  } else if (rawAsu === undefined || rawAsv === undefined) {
    return (
      `单元 ${element.id} 只给出了一个主方向剪切面积（Asu=${formatValue(rawAsu)}、` +
      `Asv=${formatValue(rawAsv)}）：两者是同一对主轴上的剪切面积，必须成对给出` +
      '（m²，可为 Infinity 表示该方向忽略剪切）。两项都不给则按 5/6·A 兜底。'
    )
  } else {
    const asuProblem = describeShearArea(element.id, 'Asu', rawAsu)
    if (asuProblem !== undefined) return asuProblem
    const asvProblem = describeShearArea(element.id, 'Asv', rawAsv)
    if (asvProblem !== undefined) return asvProblem
    // 上面的检查保证是 number（正有限数或 Infinity）；断言只为收窄 unknown。
    Asu = rawAsu as number
    Asv = rawAsv as number
  }

  return { A, Iu, Iv, Iy, Iz, Iyz, cU, cV, Asu, Asv, u, v, approximations }
}

/** 单个主方向剪切面积的合法性：正的有限数，或 `Infinity`（忽略该方向剪切）。 */
function describeShearArea(
  elementId: number,
  key: 'Asu' | 'Asv',
  value: unknown,
): string | undefined {
  if (value === Number.POSITIVE_INFINITY) return undefined
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return undefined
  return (
    `单元 ${elementId} 的 ${key}=${formatValue(value)} 非法：剪切面积必须是正的有限数（m²），` +
    '或 Infinity 表示该方向忽略剪切变形。零/负/NaN 会让 τ = V/A_s 变成 Infinity 或负值。'
  )
}

/* ─────────────────────────── 端力布局 ─────────────────────────── */

/**
 * 两个端力来源都没有可解释段时的可读原因（含组合整条跳过的标记）。
 *
 * 措辞刻意**不写"求解器未返回端力"**：端力可能在另一个字段（`globalEndForces`），
 * 也可能来源结构不可信。把 `missing` 的逐条事实透出来，读的人才知道下一步查什么。
 */
function describeMissingEndForces(
  omission: LocalEndForcesOmission | undefined,
  missing: string | undefined,
): string {
  const detail = missing === undefined ? '' : `具体原因：${missing}。`
  const base =
    '没有局部端力（CaseResult.localEndForces 与 CaseResult.globalEndForces 里' +
    '都没有可做局部元组解释的段）：应力恢复需要局部 12 元组端力，' +
    '而"没有端力"不等于"端力为零"——按 0 出应力会把没算当成全截面零应力。'
  if (omission === undefined) {
    return (
      `${base}${detail}请用提供局部端力的求解器（或较新版本）重算该工况，` +
      '并确认结果里的端力口径标记（bases/types）完整。'
    )
  }
  return (
    `${base}${detail}组合叠加时的原因：${omission.reason}` +
    `（缺端力的来源工况：${omission.sourceCases.join('、') || '未列出'}）。` +
    '请先用提供端力的求解器重算这些来源工况，再重做组合。'
  )
}

/**
 * CSR 端力表自洽性；有问题返回可读原因，没问题返回 `undefined`。
 *
 * 与 `element-forces.ts` 的 `assertSelfConsistent` 同一套不变量，但这里**不抛**
 * （结果层要能带着原因继续），且额外查非有限值。
 */
function describeEndForceLayoutProblem(endForces: ElementLocalEndForces): string | undefined {
  const { values, offsets, elementIds, bases, types } = endForces
  const elementCount = elementIds.length

  // 口径/类型是逐单元的权威解释：长度错位会让"这一段的 basis"标到别的单元上，
  // 从而按错误口径解释数值。整表不可信，逐单元报同一原因。
  // 先判"是不是数组"：旧缓存/第三方结果可能根本没有这两个字段（契约是新加的），
  // 结果层不能在读 `.length` 时抛 TypeError，而要给出可读原因。
  const basesLength = Array.isArray(bases) ? bases.length : undefined
  const typesLength = Array.isArray(types) ? types.length : undefined
  if (basesLength !== elementCount) {
    return (
      `端力表的口径标记与单元数不符：bases 长度 ${String(basesLength)}、` +
      `elementIds 长度 ${elementCount}（字段缺失也按不符处理）。` +
      "每个单元必须恰好有一个 'local' / 'global' 标记；" +
      '无法判断哪一段是局部坐标时，整表都不能用于应力恢复。'
    )
  }
  if (typesLength !== elementCount) {
    return (
      `端力表的类型标记与单元数不符：types 长度 ${String(typesLength)}、` +
      `elementIds 长度 ${elementCount}（字段缺失也按不符处理）。` +
      '每个单元必须恰好有一个类型标记；缺类型时无法套用任何一套公式。'
    )
  }
  for (let i = 0; i < elementCount; i++) {
    const basis: unknown = bases[i]
    if (basis !== 'local' && basis !== 'global') {
      return (
        `端力表在单元 ${String(elementIds[i])} 处的 bases[${i}] = ${String(basis)} 非法：` +
        "只允许 'local' / 'global'。口径不可判定时不出应力——猜一个会把全局分量当局部元组读。"
      )
    }
    if (typeof types[i] !== 'string' || types[i]!.length === 0) {
      return (
        `端力表在单元 ${String(elementIds[i])} 处的 types[${i}] 不是非空字符串` +
        `（实际 ${String(types[i])}）：没有单元类型就无法判断该套端力公式是否适用。`
      )
    }
  }

  if (offsets.length !== elementCount + 1) {
    return (
      `端力 CSR 不自洽：偏移长度 ${offsets.length} 与单元数 ${elementCount} 不符` +
      '（偏移长度必须是「单元数 + 1」）。整表都不可信，无法恢复应力。'
    )
  }
  if (offsets[0] !== 0) {
    return `端力 CSR 不自洽：偏移首元素为 ${String(offsets[0])}，应恒为 0。整表都不可信。`
  }
  for (let i = 0; i < elementCount; i++) {
    const start = offsets[i]!
    const end = offsets[i + 1]!
    if (start > end) {
      return (
        `端力 CSR 不自洽：单元 ${String(elementIds[i])} 处偏移不单调（${start} > ${end}）。` +
        '整表都不可信，无法恢复应力。'
      )
    }
    if (end > values.length) {
      return (
        `端力 CSR 不自洽：单元 ${String(elementIds[i])} 的结束偏移 ${end} 越过端力数组长度 ` +
        `${values.length}。整表都不可信。`
      )
    }
  }
  if (offsets[elementCount] !== values.length) {
    return (
      `端力 CSR 不自洽：端力数组长度 ${values.length} 与偏移末元素 ` +
      `${String(offsets[elementCount])} 不符（会有单元读不到端力或尾部多余数据）。`
    )
  }
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    if (value !== undefined && !Number.isFinite(value)) {
      return (
        `端力含非有限值（values[${i}] = ${String(value)}）：结果本身不可信时不给应力——` +
        '跳过坏值再报一个"看起来正常"的极值等于把坏结果洗白。'
      )
    }
  }
  return undefined
}

/* ─────────────────────────── 极值 ─────────────────────────── */

/** 逐项极值及其来源端（候选顺序决定并列时的胜者：先出现者优先）。 */
interface Extremes {
  readonly min: number
  readonly minEnd: ElementEnd
  readonly max: number
  readonly maxEnd: ElementEnd
}

/**
 * 取候选值的 min/max 与来源端。
 *
 * 用严格 `<` / `>`：并列时保留**先出现**的候选。候选顺序由调用方固定
 * （i 端在前、+c 在 −c 前、y 向在 z 向前），所以同一输入永远给同样的端标号。
 */
function extremesOf(
  candidates: readonly { readonly value: number; readonly end: ElementEnd }[],
): Extremes {
  const first = candidates[0]
  if (first === undefined) {
    throw new Error('extremesOf: 候选集不能为空（调用方保证至少一个端力分量）')
  }
  let min = first.value
  let minEnd = first.end
  let max = first.value
  let maxEnd = first.end
  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i]!
    if (candidate.value < min) {
      min = candidate.value
      minEnd = candidate.end
    }
    if (candidate.value > max) {
      max = candidate.value
      maxEnd = candidate.end
    }
  }
  return { min, minEnd, max, maxEnd }
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

/** 三维向量点积。 */
function dot(a: Vector3, b: Vector3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** 是否为三个有限数组成的数组（props 来自外部，必须当未知值检查）。 */
function isVector3(value: unknown): value is Vector3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/** props 里的正有限数；其它情况（缺失、字符串、NaN、0、负数）一律 `undefined`。 */
function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** 造一条 `skipped`（集中构造，避免各处字段写漏）。 */
function skipped(elementId: number, reason: string): ElementStressSkipped {
  return { elementId, skipped: reason }
}

/** 数字的可读格式（用于原因文本，不用于结果）。 */
function formatNumber(value: number): string {
  return Number.isFinite(value) ? value.toExponential(6) : String(value)
}

/** 未知值的可读格式（用于原因文本）。 */
function formatValue(value: unknown): string {
  if (typeof value === 'number') return formatNumber(value)
  if (typeof value === 'string') return JSON.stringify(value)
  return String(value)
}
