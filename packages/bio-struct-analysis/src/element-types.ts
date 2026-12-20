import { createDisposable } from '@building-in-one/bio-core'
import type { Disposable } from '@building-in-one/bio-core'

import {
  FRAME3D_LOAD_COMPONENTS,
  INITIAL_STRAIN_2D_ELEMENT_TYPES,
  LINK_STIFFNESS_KEYS,
} from './model.ts'
import type { AnalysisModel } from './model.ts'

/**
 * 单元类型描述。
 *
 * 由**求解器插件**登记：它声明"我能处理这种离散化单元"。
 */
export interface ElementTypeSpec {
  /** 类型标识，如 `frame3d`、`shell4`。 */
  readonly id: string
  /** 单元连接的结点个数。 */
  readonly nodeCount: number
  /**
   * 局部均布荷载的分量个数（`frame3d` 为 6：3 力 + 3 力矩；`shell4` 为 3：
   * 局部 `[qx, qy, qz]`——`qx/qy` 是面内牵引、`qz` 是法向压力，单位都是 N/m²，
   * 见 {@link SHELL4_LOAD_COMPONENTS}）。
   */
  readonly loadComponents: number
  /**
   * 该类型**实际支持**的均布荷载分量下标——**必须显式声明**。
   *
   * 由声明方（求解器插件）给出，例如 femrs 的 `frame3d` 为 `[1, 2]`
   * （局部 y/z 两个横向分量）；空数组表示不支持任何分量。
   * 校验器只做机械判断：非零且不在表内的分量一律显式失败，绝不被静默忽略。
   *
   * 下标必须落在 `[0, loadComponents)` 内，否则校验报告
   * `element-load-component-declaration-invalid`。
   *
   * > **不设"缺省=全部支持"**：那等于给未声明的类型留一个静默放行的洞
   * > （任何非零分量都会被接受），与 AGENTS §7「不静默降级」冲突。
   */
  readonly supportedLoadComponents: readonly number[]
  /** 该类型必须具备的属性键；缺失则模型校验失败。 */
  readonly requiredProps?: readonly string[]
  readonly description?: string
}

/**
 * femrs 的 `shell4` 局部均布荷载分量（N/m²）。
 *
 * 顺序与 `ElementLoad.components` 一致，分量个数即 `loadComponents`：
 *
 * ```text
 * 下标：   0     1     2
 * 名称：  qx    qy    qz
 * 单位： N/m²  N/m²  N/m²
 * ```
 *
 * 三个分量**都是面荷载集度**（N/m²），不是线荷载；区别只在方向：
 *
 *  - `[0]` / `[1]`：**面内**牵引（膜荷载），分别沿局部 `e1` / `e2`；
 *    适配层走内核 `setShellMembraneLoad(id, q1, q2)`；
 *  - `[2]`：**法向**压力，沿局部 `e3`（壳法向）；适配层走 `addShell4` 的 `pressure`。
 *
 * 局部轴由内核 `Shell4::local_frame` 定：`e1 = normalize(p2−p1)`、
 * `e3 = normalize((p3−p1)×(p4−p2))`（节点 1→2→3→4 右手定则，与 `pressure`
 * 同一法向）、`e2 = e3×e1`。因此**下标 2 不是"梁的横向 qz"，而是壳的法向压力**。
 *
 * 为什么复用 `ElementLoad.components` 而不是给 IR 加一个 `pressure` 字段：
 * `components` 的语义本来就是"该单元局部坐标下的均布荷载分量"，壳的局部 z 就是
 * 法向——契约已经能完整表达这件事。为一个求解器的标量属性扩 IR 结构，会逼所有
 * 单元类型都解释一个对自己无意义的 `pressure`（见 `derive.ts` 的面荷载分支）。
 */
export const SHELL4_LOAD_COMPONENTS = ['qx', 'qy', 'qz'] as const

/**
 * `shell4` 面内牵引 `q1` 在 `ElementLoad.components` 中的下标（沿局部 `e1`）。
 *
 * `e1` 是节点 1→2 边的单位方向。适配层取它传给内核 `setShellMembraneLoad` 的
 * 第一个参数；派生层把面内荷载折算到这个分量。
 */
export const SHELL4_MEMBRANE_Q1_COMPONENT = 0

/**
 * `shell4` 面内牵引 `q2` 在 `ElementLoad.components` 中的下标（沿局部
 * `e2 = e3×e1`）。
 *
 * ⚠️ `e2` 的方向**依赖角点顺序**：同一块壳把角点顺序反转（1→2→3→4 变成
 * 4→3→2→1）时 `e3` 反号、`e2` 随之反号（`e1` 不变），因此**同一物理方向的
 * 荷载会得到相反的 `q2` 符号**。这不是 bug，是内核的局部系定义（与 `pressure`
 * 随角点顺序翻转同一个机制）。派生层按真实 `corners` 顺序投影，不做"翻转修正"。
 */
export const SHELL4_MEMBRANE_Q2_COMPONENT = 1

/**
 * `shell4` 法向压力在 `ElementLoad.components` 中的下标（局部 z = 壳法向）。
 *
 * 派生层把面荷载折算到这个分量，适配层取它传给 `addShell4` 的 `pressure` 参数。
 * 两处共用同一个常量：否则"派生写 2、适配层读 3"这类漂移不会报错，只会静默丢荷载。
 */
export const SHELL4_PRESSURE_COMPONENT = 2

/**
 * femrs 的 `shell4`（4 结点平壳）能力声明。
 *
 * ## 签名反推
 *
 * 内核入口是 `addShell4(id, nodes[4], e, nu, thickness, density, pressure?)`
 * （`femrs/crates/fem-wasm/src/lib.rs`，映射到 `Shell4::new(id, nodes, e, nu, thickness)`
 * 与 `.with_density(density)` / `.with_pressure(q)`）。因此：
 *  - `nodeCount = 4`：四边形壳，结点按 1→2→3→4 沿周边顺序排列；
 *  - `requiredProps = ['E', 'nu', 'thickness']`：板弯曲刚度
 *    `D = E·t³/(12(1−ν²))` 与剪切模量 `G = E/(2(1+ν))` 都要求这三项必填
 *    （内核 `Shell4::new` 没有缺省 ν，与 `addFrame3D` 不同）；
 *  - `density` **故意不进 `requiredProps`**：它只影响自重，缺省时适配层给内核传 0
 *    （= 不产生自重）；"自重工况 + 材料缺 density"由派生层显式拒绝（见 `derive.ts`
 *    的 `assertSelfWeightMaterials`），不在类型声明里重复裁决。
 *
 * ## 面荷载：法向压力（下标 2）+ 面内牵引（下标 0/1）
 *
 * 内核自 femrs `1c7916e`（`Shell4::pressure` + wasm 尾部 `pressure` 参数）起支持
 * **沿单元法向的标量压力** `q`（N/m²，正 `q` 沿 +n）。一致节点力由内核 2×2 Gauss
 * 积分 `∫ N_i·q·n dA` 算出；矩形/平行四边形退化为 `q·A/4`。
 *
 * 自 `setShellMembraneLoad(id, q1, q2)` 起又支持**面内牵引**（膜荷载，N/m²）：
 * `q1` 沿局部 `e1`（1→2 边）、`q2` 沿 `e2 = e3×e1`。一致节点力
 * `∫ N_i·(q1·e1 + q2·e2) dA`；平面矩形退化为 `(A/4)(q1·e1 + q2·e2)`，
 * 一般四边形用 2×2 Gauss，翘曲单元用**投影面积**。它与 `pressure` **独立、
 * 可同时存在**（等效节点力线性相加）。零荷载与不设逐位一致，`ΣR = −q·A`。
 *
 * 因此：
 *  - `loadComponents = SHELL4_LOAD_COMPONENTS.length = 3`（局部 `[qx,qy,qz]`，单位
 *    一律 **N/m²**：`[0]/[1]` 是面内，`[2]` 是法向）；
 *  - `supportedLoadComponents = [0, 1, 2]`：三个分量都有内核入口。
 *
 * 全局方向由**调用方投影**（内核只收局部量）：
 *  - `global-Z` → `q = p_z·n_z`（派生层按该壳四角点算 `n_z`）；
 *  - `gravity` → 按局部系**完整三维投影**：`q1 = p·e1`、`q2 = p·e2`、
 *    `q3 = p·e3 = p·(−n_z)`（世界重力 `(0,0,−1)`；q > 0 向下）。水平板退化为
 *    向下法向压力；**竖墙的重力落在墙面内**，成为 q1/q2 面内牵引（不再因
 *    q3 ≈ 0 失败）；斜板三个分量都可能非零。面内分量走膜荷载、法向分量走压力；
 *  - `local-z` → `q = p`（局部法向压力）；
 *  - `local-x` / `local-y` → 直接就是 `q1` / `q2`；
 *  - `global-X` / `global-Y` → 投影到**整个局部系**：`q1 = p·e1`、`q2 = p·e2`、
 *    `q3 = p·e3`（法向分量变成压力）。投影用真实 `corners` 的 1→2→3→4 顺序；
 *    角点顺序反转会让 `q2` 与 `q3` 反号、`q1` 不变（见
 *    {@link SHELL4_MEMBRANE_Q2_COMPONENT}）。
 *
 *    > 为什么 `global-X/Y` 也要投影法向分量：水平墙面上 `global-X` 的投影
 *    > `q1 = q2 = 0` 是正常的（荷载全在法向），若只取面内分量就会把整片墙面
 *    > 荷载**静默丢掉**。全局向量的完整分解是"每个分量都落到有内核入口的轴上"。
 *    > `global-Z` 保持历史行为（只取法向），不改已有模型的位移与 `inputHash`。
 */
export const SHELL4_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'shell4',
  nodeCount: 4,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  supportedLoadComponents: [
    SHELL4_MEMBRANE_Q1_COMPONENT,
    SHELL4_MEMBRANE_Q2_COMPONENT,
    SHELL4_PRESSURE_COMPONENT,
  ],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '4 结点平壳（膜 Q4 + MITC4 板弯曲，每结点 6 自由度；面荷载 = 面内牵引 qx/qy（膜荷载） + 局部法向压力 qz）',
}

/**
 * femrs **共旋 MITC4 壳**（几何非线性：大位移 / 大转动、小应变）的能力声明。
 *
 * 内核入口 `addShell4Corotational(id, nodes[4], e, nu, thickness, density, pressure?)`
 * （`femrs/crates/fem-wasm/src/lib.rs`，映射到
 * `Shell4Corotational::new(id, nodes, e, nu, thickness)` + `.with_density` /
 * `.with_pressure`）。**参数与 `addShell4` 逐位对齐**，所以本声明与
 * {@link SHELL4_ELEMENT_TYPE} 的 `nodeCount` / `loadComponents` /
 * `supportedLoadComponents` / `requiredProps` 完全一致：
 *
 *  - `nodeCount = 4`：与线性壳同一套 1→2→3→4 周边顺序与局部系
 *    （`e1 = normalize(p2−p1)`、`e3 = normalize((p3−p1)×(p4−p2))`、`e2 = e3×e1`）；
 *  - `loadComponents = 3` / `supportedLoadComponents = [0, 1, 2]`：膜荷载走
 *    `setShellMembraneLoad`（与 `shell4` 同一入口、同一 `q1/q2` 约定），
 *    法向压力走 `addShell4Corotational` 的 `pressure`（与 `addShell4` 同一符号约定，
 *    死荷载、按**初始**构形计算）；
 *  - `requiredProps = ['E', 'nu', 'thickness']`：共旋框架内层就是 MITC4 线性壳，
 *    刚度只由 `E/ν/t` 与几何决定；
 *  - `density` 同样**故意不放进 `requiredProps`**：它只影响自重/质量，缺省传 0。
 *
 * ## 与线性 `shell4` 的差异（能力边界）
 *
 * | 能力 | `shell4` | `shell4-corotational` |
 * |---|---|---|
 * | 几何非线性（变形后构形平衡） | ❌ | ✅（唯一差别） |
 * | 面荷载（膜 + 压力） | ✅ | ✅（同一套入口） |
 * | 温度 `setElementTemperature` | ✅ | ❌ 内核显式 `NOT_IMPLEMENTED`（共旋框架下温度自由曲率的客观性未实现） |
 * | 自重 / 质量 | ✅ | ✅（`with_density`，与线性同口径） |
 * | 求解入口 | `solveStatic` / `solvePDelta` / … | **必须** `solveNonlinear`（或 `solveArcLength`）—— `solveStatic` 在零构形取一次切线，等价于线性壳 |
 * | `solveBuckling` | ✅ | ❌ `NOT_IMPLEMENTED`（几何刚度已含在一致切线里） |
 * | 端力口径 | 全局 24 分量（4 节点 × 6） | **全局 24 分量**（同布局：共旋单元没有独立局部转角坐标） |
 *
 * ## 为什么温度不进 `TEMPERATURE_ELEMENT_TYPES`
 *
 * 温度是**约束应变（初应变）**：自由膨胀内力为零、被约束才有内力。共旋框架
 * 需要把自由曲率/自由应变**旋转到当前构形**才客观（内核文档的原话是"温度自由
 * 曲率的客观性未实现"），所以内核在 `setShellTemperature` /
 * `setElementTemperature` 上对它显式报 `NOT_IMPLEMENTED`。
 * 能力声明里不做"能接受、到内核再报错"的假承诺：派生层在出 IR 之前就按本类型
 * 拒绝温度荷载（见 `derive.ts` 的 `appendTemperatureLoad`），IR 校验也按同一份
 * 事实拒绝（见 `validate.ts` 的 `checkTemperatureLoads`）。
 */
export const SHELL4_COROTATIONAL_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'shell4-corotational',
  nodeCount: 4,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  supportedLoadComponents: [
    SHELL4_MEMBRANE_Q1_COMPONENT,
    SHELL4_MEMBRANE_Q2_COMPONENT,
    SHELL4_PRESSURE_COMPONENT,
  ],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '共旋 MITC4 壳（几何非线性：大位移/大转动、小应变；每节点 6 自由度，' +
    '面荷载 = 面内牵引 qx/qy（膜荷载） + 局部法向压力 qz；不支持温度，且必须用非线性/弧长入口求解）',
}

/**
 * 是否是一款**壳**（4 结点、每结点 6 自由度、面荷载三分量）单元。
 *
 * 线性壳与共旋壳需要**同一套**派生逻辑：4 个结点来自 `corners`、
 * 面荷载按局部 `e1/e2/e3` 投影成 `[q1,q2,q3]`、`points` 是两个对角角点。
 * 差别只在"用哪个内核入口构造单元、允许出现在哪条分析路径"。
 *
 * 把"哪些类型算壳"写成一处，是因为这些判断散落在派生层（面荷载 / 温度 /
 * 角点）、IR 校验层（温度 / 非线性单元荷载）与适配层（构造 / 端力口径）：
 * 每处各写一个 `type === 'shell4' || type === 'shell4-corotational'` 迟早漂移，
 * 而漂移的后果是"面荷载静默丢掉"或"温度静默忽略"这类不报错的错。
 */
export function isShellElementType(type: string): boolean {
  return type === SHELL4_ELEMENT_TYPE.id || type === SHELL4_COROTATIONAL_ELEMENT_TYPE.id
}

/**
 * femrs **P4.1 纯板单元 `plate4`**（4 结点、每结点 6 自由度）的能力声明。
 *
 * 内核入口 `addPlate4(id, nodes[4], e, nu, thickness, density, pressure?)`
 * （`femrs/crates/fem-wasm/src/lib.rs`，映射到
 * `Shell4::new(..).with_behavior(ShellBehavior::Plate)` 的同一套刚度积分）。
 * 纯板**只有弯曲 + 横向剪切**：局部 `u/v` 与 `θz` 刚度精确为 0。
 *
 * ## 能力边界（ADR-0029 / P4.1 + P4.2 倾斜面）
 *
 * | 能力 | plate4 | 处理 |
 * |---|---|---|
 * | 面朝向 | **任意平面**（P4.2 自动结点局部基；轴对齐面 P4.1 逐位不变） | 翘曲（非平面）四边形仍显式拒绝 |
 * | 法向压力 `q3` | ✅ | `addPlate4` 的 `pressure` 参数 |
 * | 面内牵引 `q1/q2` | ❌ | 纯板没有膜刚度，面内牵引无传力路径；IR 校验按 `supportedLoadComponents` 机械拒绝 |
 * | 温度均匀 `Δt` | ❌ | 无膜刚度，均匀升温不产生应力；显式拒绝 |
 * | 温度梯度 `ΔT` | ✅ | 自由曲率 → 弯曲 |
 * | 分析路径 | 仅线性静力 / 模态 | 非线性 / 弧长 → 共旋版 {@link PLATE4_COROTATIONAL_ELEMENT_TYPE}；屈曲 / P-Δ / 时程 / 阶段显式拒绝 |
 * | 质量 | 平动集中质量（同 shell4） | `density > 0` 时参与质量与自重 |
 *
 * `loadComponents` 仍声明 3：分量**语义**与 `shell4` 完全相同（局部
 * `[qx,qy,qz]`，N/m²），只是本类型只支持下标 2。这样同一份 `ElementLoad`
 * 结构能被所有面单元复用，而"支持哪些分量"由 `supportedLoadComponents`
 * 表达——校验器只做机械判断，不静默忽略非零的未声明分量。
 */
export const PLATE4_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'plate4',
  nodeCount: 4,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  // 只有法向压力（局部 q3）。面内牵引 q1/q2 无传力路径。
  supportedLoadComponents: [SHELL4_PRESSURE_COMPONENT],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '4 结点纯板（MITC4 弯曲 + 横向剪切，无膜刚度，每结点 6 自由度；' +
    '任意平面（倾斜面由内核自动结点局部基约束，翘曲面拒绝）；' +
    '只接受局部法向压力 qz 与温度梯度；仅线性静力 / 模态）',
}

/**
 * femrs **P4.2 共旋纯板 `plate4-corotational`**（4 结点、每结点 6 自由度）。
 *
 * 内核入口 `addPlate4Corotational(id, nodes[4], e, nu, thickness, density, pressure?)`
 * （`femrs/crates/fem-wasm/src/lib.rs`，映射到
 * `Plate4Corotational::new(...)`：外层是 `Shell4Corotational` 的共旋框架，内层是
 * `ShellBehavior::Plate` 的局部刚度）。参数与线性 `addPlate4` **逐位对齐**。
 *
 * ## 能力边界（P4.2 / ADR-0041）
 *
 * | 能力 | plate4-corotational | 说明 |
 * |---|---|---|
 * | 非线性静力 / 弧长 | ✅ | **唯一**能进这两条路径的纯板类型（几何非线性） |
 * | 线性静力 `solveStatic` | ✅ | 零构形切线 = 线性 `plate4`（内核文档原话） |
 * | 面朝向 | **任意平面** | 与线性纯板同一套自动结点局部基 |
 * | 法向压力 `q3` | ✅ | **死荷载**（按参考构形、初始局部法向） |
 * | 面内牵引 `q1/q2` | ❌ | 纯板没有膜刚度，无传力路径 |
 * | 温度 | ❌ | 共旋下温度自由应变的客观性未实现（内核 `NOT_IMPLEMENTED`） |
 * | 模态 / 屈曲 / P-Δ / 时程 / 施工阶段 | ❌ | 入口显式 `NOT_IMPLEMENTED` |
 * | 质量 | 平动集中质量 | 同 `shell4`（参考投影面积） |
 *
 * 为什么是**独立类型**而不是给 `plate4` 加一个 `geometric: true`：单元类型是
 * 求解路径的声明——适配层按类型选内核入口、IR 校验按类型判"能不能进非线性"、
 * 派生按分析类型选型。布尔属性会让"属性缺失 = 线性"成为一条静默降级通道。
 */
export const PLATE4_COROTATIONAL_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'plate4-corotational',
  nodeCount: 4,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  // 与线性纯板同一套分量语义：只有法向压力（局部 q3）。
  supportedLoadComponents: [SHELL4_PRESSURE_COMPONENT],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '共旋 4 结点纯板（几何非线性：大位移 / 大转动、小应变；MITC4 弯曲 + 横向剪切，' +
    '无膜刚度；任意平面；只接受局部法向压力 qz；不支持温度；' +
    '必须用非线性静力 / 弧长入口求解）',
}

/**
 * femrs **P4.1 纯膜单元 `membrane4`**（4 结点、每结点 6 自由度）的能力声明。
 *
 * 内核入口 `addMembrane4(id, nodes[4], e, nu, thickness, density)`
 * （`femrs/crates/fem-wasm/src/lib.rs`，映射到
 * `Shell4::new(..).with_behavior(ShellBehavior::Membrane)`）。
 * 纯膜**只有面内（膜）刚度**：局部 `w/θx/θy/θz` 刚度精确为 0。
 *
 * ## 能力边界（ADR-0029 / P4.1 + P4.2 倾斜面）
 *
 * | 能力 | membrane4 | 处理 |
 * |---|---|---|
 * | 面朝向 | **任意平面**（P4.2 自动结点局部基） | 翘曲面显式拒绝（方向约束只对平面有定义） |
 * | 面内牵引 `q1/q2` | ✅ | `setShellMembraneLoad(id, q1, q2)` |
 * | 法向压力 `q3` | ❌ | 纯膜无横向刚度，压力无传力路径；IR 校验机械拒绝 |
 * | 温度均匀 `Δt` | ✅ | 自由膨胀 / 约束应力 |
 * | 温度梯度 `ΔT` | ❌ | 无弯曲刚度，梯度不产生曲率；显式拒绝 |
 * | 分析路径 | 仅线性静力 / 模态 | 非线性 / 弧长 → 共旋版 {@link MEMBRANE4_COROTATIONAL_ELEMENT_TYPE}；屈曲 / P-Δ / 时程 / 阶段显式拒绝 |
 * | 质量 | 平动集中质量（同 shell4） | `density > 0` 时参与质量与自重 |
 */
export const MEMBRANE4_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'membrane4',
  nodeCount: 4,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  // 只有面内牵引（局部 q1/q2）。法向压力无横向刚度。
  supportedLoadComponents: [SHELL4_MEMBRANE_Q1_COMPONENT, SHELL4_MEMBRANE_Q2_COMPONENT],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '4 结点纯膜（Q4 面内平面应力，无弯曲刚度，每结点 6 自由度；' +
    '任意平面（倾斜面由内核自动结点局部基约束，翘曲面拒绝）；' +
    '只接受面内牵引 qx/qy 与均匀升温；仅线性静力 / 模态）',
}

/**
 * femrs **P4.2 共旋纯膜 `membrane4-corotational`**（4 结点、每结点 6 自由度）。
 *
 * 内核入口 `addMembrane4Corotational(id, nodes[4], e, nu, thickness, density)`：
 * 外层共旋框架 + `ShellBehavior::Membrane` 局部刚度。面内牵引走
 * `setShellMembraneLoad(id, q1, q2)`（与线性纯膜同一入口，**死荷载**）。
 *
 * ## 能力边界（P4.2 / ADR-0041）
 *
 * | 能力 | membrane4-corotational | 说明 |
 * |---|---|---|
 * | 非线性静力 / 弧长 | ✅ | 面内大位移（小应变）；**大转动**请用 shell4-corotational（纯膜转动自由度无物理刚度、被自动约束） |
 * | 线性静力 `solveStatic` | ✅ | 零构形切线 = 线性 `membrane4` |
 * | 面朝向 | **任意平面** | 同线性纯膜 |
 * | 面内牵引 `q1/q2` | ✅ | `setShellMembraneLoad`，死荷载 |
 * | 法向压力 `q3` | ❌ | 纯膜无横向刚度 |
 * | 温度 | ❌ | 共旋版温度未实现（内核 `NOT_IMPLEMENTED`） |
 * | 模态 / 屈曲 / P-Δ / 时程 / 施工阶段 | ❌ | 入口显式 `NOT_IMPLEMENTED` |
 */
export const MEMBRANE4_COROTATIONAL_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'membrane4-corotational',
  nodeCount: 4,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  // 与线性纯膜同一套分量语义：只有面内牵引（局部 q1/q2）。
  supportedLoadComponents: [SHELL4_MEMBRANE_Q1_COMPONENT, SHELL4_MEMBRANE_Q2_COMPONENT],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '共旋 4 结点纯膜（几何非线性：面内大位移、小应变；Q4 面内平面应力，' +
    '无弯曲刚度；任意平面；只接受面内牵引 qx/qy；不支持温度；' +
    '必须用非线性静力 / 弧长入口求解）',
}

/**
 * femrs **P4-B 张拉膜 `tension-membrane4`**（4 结点、每结点 **3 个平动**自由度）。
 *
 * 内核入口 `addTensionMembrane4(id, nodes[4], e, nu, thickness, density,
 * pressure?, prestrainX?, prestrainY?, prestrainXY?)`
 * （`femrs/crates/fem-wasm/src/lib.rs`，映射到
 * `TensionMembrane4::new(..).with_density(..).with_prestrain(..).with_pressure(..)`）。
 *
 * ## 与 `membrane4-corotational` 的区别（这就是 P4-B 的全部理由）
 *
 * | 能力 | `membrane4-corotational` | `tension-membrane4` |
 * |---|---|---|
 * | 自由度 | 6 / 结点（含转动，转动被隐式固定） | **3 平动 / 结点**（无转动） |
 * | 法向压力 `q3` | ❌ 纯膜无横向刚度 | ✅ 预张力几何刚度承载（风压 / 自重） |
 * | 面内牵引 `q1/q2` | ✅ | ✅ |
 * | 只拉 | ❌ 面内也按双向线弹算 | ✅ 元素级主动集（松弛时内力 0） |
 * | 预张力 | ❌ | ✅ `prestrainX/Y`（无应力应变，负值 = 预张） |
 * | 温度 | ❌ | ❌（TL 下温度自由应变未实现） |
 * | 分析路径 | 非线性静力 / 弧长 | **只有非线性静力**（线性 / 模态 / 屈曲 / P-Δ / 时程 / 弧长显式拒绝） |
 * | 质量 | 6 自由度集中质量 | 3 平动集中质量 `ρtA/4` |
 *
 * ## 只拉口径（元素级，**不是褶皱模型**）
 *
 * 每个 2×2 Gauss 点算 `S = D(E − E₀)` 与主应力；**所有**积分点最大主应力都 ≤ 0
 * 时整块膜判松弛：`f_int = 0`、切线退化（避免奇异）。只要还有一个积分点在拉就
 * 按张紧处理 —— 双向拉压混合时受压方向**不会**被单独卸掉（真实膜会起皱），
 * 结果里用 `slack` 标记暴露，文档 / UI / 报告都写明这一近似。
 *
 * ## 荷载分量
 *
 * 与 `shell4` **同一套**局部 `[qx, qy, qz]`（N/m²）：`q1/q2` 面内牵引、
 * `q3` 法向压力。三者都可用（surface load 的派生路径原样复用）。
 */
export const TENSION_MEMBRANE4_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'tension-membrane4',
  nodeCount: 4,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  // 面内牵引 + 法向压力都支持（张拉膜的横向刚度来自预张力几何刚度）。
  supportedLoadComponents: [
    SHELL4_MEMBRANE_Q1_COMPONENT,
    SHELL4_MEMBRANE_Q2_COMPONENT,
    SHELL4_PRESSURE_COMPONENT,
  ],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '张拉膜（只拉 + 预张力 + 几何非线性；TL 4 结点膜，3 平动 / 结点；' +
    '预张力几何刚度承载法向压力；元素级松弛、不是褶皱模型；' +
    '只允许非线性静力）',
}

/** 是否是 **P4-B 张拉膜**类型（`tension-membrane4`）。 */
export function isTensionMembrane4ElementType(type: string): boolean {
  return type === TENSION_MEMBRANE4_ELEMENT_TYPE.id
}

/**
 * 是否是**张拉膜**（P4-B）。语义同 {@link isTensionMembrane4ElementType}，
 * 保留独立名字供"按行为判断"的调用方使用（避免把元素类型 id 写死在各处）。
 */
export function isTensionMembraneElementType(type: string): boolean {
  return isTensionMembrane4ElementType(type)
}

/**
 * femrs **P4.2b 纯三角板 `plate3`**（3 结点、每结点 6 自由度）的能力声明。
 *
 * 内核入口 `addPlate3(id, nodes[3], e, nu, thickness, density, pressure?)`
 * （`femrs/crates/fem-wasm/src/lib.rs`，复用 `Shell3` 的 DKT 弯曲 + 把 CST 膜与
 * 钻孔项**排除出积分**——被抑制分量为精确 0）。与 P4.1 的 `Plate4` 同构，只是
 * 三角（DKT / CST）而非四边形（MITC4 / Q4）。
 *
 * ## 能力边界（P4.2b，与 plate4 同一套规则）
 *
 * | 能力 | plate3 | 处理 |
 * |---|---|---|
 * | 面朝向 | **任意平面**（三角形三点必共面，没有"翘曲"这一情形） | 零面积 / 共线显式拒绝 |
 * | 法向压力 `q3` | ✅ | `addPlate3` 的 `pressure` 参数（一致节点力 `(A/3)·q·e3`） |
 * | 面内牵引 `q1/q2` | ❌ | 纯板没有膜刚度；IR 校验按 `supportedLoadComponents` 机械拒绝 |
 * | 温度均匀 `Δt` | ❌ | 无膜刚度，均匀升温不产生应力；显式拒绝 |
 * | 温度梯度 `ΔT` | ✅ | 自由曲率 `κ0 = α·ΔT/t` → 弯曲 |
 * | 分析路径 | 仅线性静力 / 模态 | 非线性 / 弧长 → 共旋版 {@link PLATE3_COROTATIONAL_ELEMENT_TYPE}；屈曲 / P-Δ / 时程 / 阶段显式拒绝 |
 * | 质量 | 平动集中质量 `ρtA/3` | `density > 0` 时参与质量与自重 |
 *
 * `loadComponents` 与 `supportedLoadComponents` 的语义与 `plate4` 完全一致
 * （局部 `[qx,qy,qz]`，N/m²；只支持下标 2）——同一份 `ElementLoad` 结构能被所有
 * 面单元复用，"支持哪些分量"由声明表达。
 */
export const PLATE3_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'plate3',
  nodeCount: 3,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  // 只有法向压力（局部 q3）。面内牵引无传力路径。
  supportedLoadComponents: [SHELL4_PRESSURE_COMPONENT],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '3 结点纯三角板（DKT 弯曲，无膜刚度，每结点 6 自由度；' +
    '任意平面（三角形恒平面，零面积拒绝）；' +
    '只接受局部法向压力 qz 与温度梯度；仅线性静力 / 模态）',
}

/**
 * femrs **P4.2b 纯三角膜 `membrane3`**（3 结点、每结点 6 自由度）的能力声明。
 *
 * 内核入口 `addMembrane3(id, nodes[3], e, nu, thickness, density)`（复用 `Shell3`
 * 的 CST 面内刚度，DKT 弯曲与钻孔项**排除出积分**，被抑制分量为精确 0）。
 * 面内牵引走 `setShellMembraneLoad(id, q1, q2)`（与纯膜 `membrane4` 同一入口）。
 *
 * ## 能力边界（P4.2b，与 membrane4 同一套规则）
 *
 * | 能力 | membrane3 | 处理 |
 * |---|---|---|
 * | 面朝向 | **任意平面**（自动结点局部基） | 零面积 / 共线显式拒绝 |
 * | 面内牵引 `q1/q2` | ✅ | `setShellMembraneLoad` |
 * | 法向压力 `q3` | ❌ | 纯膜无横向刚度；IR 校验机械拒绝 |
 * | 温度均匀 `Δt` | ✅ | 自由膨胀 / 约束应力 |
 * | 温度梯度 `ΔT` | ❌ | 无弯曲刚度，梯度不产生曲率；显式拒绝 |
 * | 分析路径 | 仅线性静力 / 模态 | 非线性 / 弧长 → {@link MEMBRANE3_COROTATIONAL_ELEMENT_TYPE}；其余显式拒绝 |
 * | 质量 | 平动集中质量 `ρtA/3` | `density > 0` 时参与质量与自重 |
 */
export const MEMBRANE3_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'membrane3',
  nodeCount: 3,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  // 只有面内牵引（局部 q1/q2）。法向压力无横向刚度。
  supportedLoadComponents: [SHELL4_MEMBRANE_Q1_COMPONENT, SHELL4_MEMBRANE_Q2_COMPONENT],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '3 结点纯三角膜（CST 面内平面应力，无弯曲刚度，每结点 6 自由度；' +
    '任意平面（自动结点局部基，零面积拒绝）；' +
    '只接受面内牵引 qx/qy 与均匀升温；仅线性静力 / 模态）',
}

/**
 * femrs **P4.2b 共旋纯三角板 `plate3-corotational`**（3 结点、每结点 6 自由度）。
 *
 * 内核入口 `addPlate3Corotational(id, nodes[3], e, nu, thickness, density, pressure?)`：
 * 外层是与 P4.2 共旋四边形壳**同一套**的共旋框架（参考局部系、节点旋转四元数
 * 平均、矩阵对数），内层是 DKT 弯曲刚度。参数与线性 `addPlate3` 逐位对齐。
 *
 * ## 能力边界（P4.2b，与 plate4-corotational 同一套规则）
 *
 * | 能力 | plate3-corotational | 说明 |
 * |---|---|---|
 * | 非线性静力 / 弧长 | ✅ | 唯一能进这两条路径的纯三角板 |
 * | 线性静力 `solveStatic` | ✅ | 零构形切线 = 线性 `plate3`（内核实测相对差 5.3e-14） |
 * | 面朝向 | **任意平面** | 与线性版同一套自动结点局部基 |
 * | 法向压力 `q3` | ✅ | **死荷载**（按参考构形、初始局部法向） |
 * | 面内牵引 `q1/q2` | ❌ | 纯板没有膜刚度 |
 * | 温度 | ❌ | 共旋下温度自由应变的客观性未实现（内核 `NOT_IMPLEMENTED`） |
 * | 模态 / 屈曲 / P-Δ / 时程 / 施工阶段 | ❌ | 入口显式 `NOT_IMPLEMENTED` |
 * | 质量 | 平动集中质量 | `ρtA/3`（参考投影面积） |
 */
export const PLATE3_COROTATIONAL_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'plate3-corotational',
  nodeCount: 3,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  // 与线性纯三角板同一套分量语义：只有法向压力（局部 q3）。
  supportedLoadComponents: [SHELL4_PRESSURE_COMPONENT],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '共旋 3 结点纯三角板（几何非线性：大位移 / 大转动、小应变；DKT 弯曲，' +
    '无膜刚度；任意平面；只接受局部法向压力 qz；不支持温度；' +
    '必须用非线性静力 / 弧长入口求解）',
}

/**
 * femrs **P4.2b 共旋纯三角膜 `membrane3-corotational`**（3 结点、每结点 6 自由度）。
 *
 * 内核入口 `addMembrane3Corotational(id, nodes[3], e, nu, thickness, density)`：
 * 外层共旋框架 + `Shell3` 的 CST 局部刚度。面内牵引走
 * `setShellMembraneLoad`（与线性纯三角膜同一入口，**死荷载**）。
 *
 * 能力边界与 `membrane4-corotational` 相同：非线性静力 / 弧长可用（面内大位移、
 * 小应变），线性静力等价于线性版；模态 / 屈曲 / P-Δ / 时程 / 阶段与温度都显式拒绝。
 */
export const MEMBRANE3_COROTATIONAL_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'membrane3-corotational',
  nodeCount: 3,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  // 与线性纯三角膜同一套分量语义：只有面内牵引（局部 q1/q2）。
  supportedLoadComponents: [SHELL4_MEMBRANE_Q1_COMPONENT, SHELL4_MEMBRANE_Q2_COMPONENT],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '共旋 3 结点纯三角膜（几何非线性：面内大位移、小应变；CST 面内平面应力，' +
    '无弯曲刚度；任意平面；只接受面内牵引 qx/qy；不支持温度；' +
    '必须用非线性静力 / 弧长入口求解）',
}

/** 是否是 P4.1 的**线性**纯板类型（`plate4`）。 */
export function isPlate4ElementType(type: string): boolean {
  return type === PLATE4_ELEMENT_TYPE.id
}

/** 是否是 P4.2b 的**线性**纯三角板类型（`plate3`）。 */
export function isPlate3ElementType(type: string): boolean {
  return type === PLATE3_ELEMENT_TYPE.id
}

/** 是否是 P4.2b 的**线性**纯三角膜类型（`membrane3`）。 */
export function isMembrane3ElementType(type: string): boolean {
  return type === MEMBRANE3_ELEMENT_TYPE.id
}

/** 是否是 P4.2b 的**共旋**纯三角板类型（`plate3-corotational`）。 */
export function isPlate3CorotationalElementType(type: string): boolean {
  return type === PLATE3_COROTATIONAL_ELEMENT_TYPE.id
}

/** 是否是 P4.2b 的**共旋**纯三角膜类型（`membrane3-corotational`）。 */
export function isMembrane3CorotationalElementType(type: string): boolean {
  return type === MEMBRANE3_COROTATIONAL_ELEMENT_TYPE.id
}

/**
 * 是否是**三角**纯板 / 纯膜（3 结点，线性 + 共旋）。
 *
 * 与四边形纯板 / 纯膜的差别只有**结点数**（3 vs 4）与对应的内核入口：
 * 面荷载 / 温度 / 路径 / 自动局部基**规则完全相同**。把"是不是三角"写成一处，
 * 是为了让"按几个结点取几何、用哪个内核入口"这类判断只维护一份。
 */
export function isTrianglePlateMembraneElementType(type: string): boolean {
  return (
    isPlate3ElementType(type) ||
    isMembrane3ElementType(type) ||
    isPlate3CorotationalElementType(type) ||
    isMembrane3CorotationalElementType(type)
  )
}

/** 是否是 P4.1 的**线性**纯膜类型（`membrane4`）。 */
export function isMembrane4ElementType(type: string): boolean {
  return type === MEMBRANE4_ELEMENT_TYPE.id
}

/** 是否是 P4.2 的**共旋**纯板类型（`plate4-corotational`）。 */
export function isPlate4CorotationalElementType(type: string): boolean {
  return type === PLATE4_COROTATIONAL_ELEMENT_TYPE.id
}

/** 是否是 P4.2 的**共旋**纯膜类型（`membrane4-corotational`）。 */
export function isMembrane4CorotationalElementType(type: string): boolean {
  return type === MEMBRANE4_COROTATIONAL_ELEMENT_TYPE.id
}

/**
 * 是否是任何一种纯板（线性 / 共旋 × 三角 / 四边形）。
 *
 * ⚠️ 三角与四边形的**内核入口与几何**不同（`addPlate3` vs `addPlate4`，
 * 3 vs 4 个结点），但荷载 / 温度 / 路径 / 自动局部基的**规则**相同。
 * 需要"按几个结点取几何"时必须再用 {@link isTrianglePlateMembraneElementType}
 * 分开，不能只靠这一个判断。
 */
export function isPlateElementType(type: string): boolean {
  return (
    isPlate4ElementType(type) ||
    isPlate4CorotationalElementType(type) ||
    isPlate3ElementType(type) ||
    isPlate3CorotationalElementType(type)
  )
}

/** 是否是任何一种纯膜（线性 / 共旋 × 三角 / 四边形）。 */
export function isMembraneElementType(type: string): boolean {
  return (
    isMembrane4ElementType(type) ||
    isMembrane4CorotationalElementType(type) ||
    isMembrane3ElementType(type) ||
    isMembrane3CorotationalElementType(type)
  )
}

/**
 * 是否是任何一种纯板 / 纯膜类型（线性 / 共旋 × 三角 / 四边形）。
 *
 * 它们共享一整套**荷载 / 温度 / 路径**约束：荷载分量受限、由内核零刚度自动约束、
 * 与用户结点局部轴互斥；几何上三角恒平面（无翘曲判定）、四边形任意平面但翘曲拒绝。
 * 把判断写成一处，派生 / 校验 / 适配层就不会各写一份而漂移（漂移的后果是某条
 * 路径静默按 shell4 算）。
 *
 * ⚠️ **不要**用它做"只允许线性静力 / 模态"的门禁：那要按
 * {@link isLinearPlateMembraneElementType} 与
 * {@link isCorotationalPlateMembraneElementType} 分开判——共旋版本恰恰
 * **不能**进线性静力路径以外的模态 / 屈曲，而线性版本不能进非线性。
 * 也**不要**用它判断"是不是 4 个结点"：那要用
 * {@link isQuadSurfaceElementType} / {@link isTrianglePlateMembraneElementType}。
 */
export function isPlateMembraneElementType(type: string): boolean {
  return isPlateElementType(type) || isMembraneElementType(type)
}

/** 是否是**线性**纯板 / 纯膜（三角 + 四边形；只允许线性静力 + 模态）。 */
export function isLinearPlateMembraneElementType(type: string): boolean {
  return (
    isPlate4ElementType(type) ||
    isMembrane4ElementType(type) ||
    isPlate3ElementType(type) ||
    isMembrane3ElementType(type)
  )
}

/** 是否是**共旋**纯板 / 纯膜（三角 + 四边形；只允许非线性静力 + 弧长）。 */
export function isCorotationalPlateMembraneElementType(type: string): boolean {
  return (
    isPlate4CorotationalElementType(type) ||
    isMembrane4CorotationalElementType(type) ||
    isPlate3CorotationalElementType(type) ||
    isMembrane3CorotationalElementType(type)
  )
}

/**
 * 是否是**四边形面单元**：完整壳（线性 / 共旋）+ 四边形纯板 + 四边形纯膜。
 *
 * 它们需要同一套派生几何（4 个 `corners`、壳 props、局部 `e1/e2/e3` 投影）
 * 与同一套端力口径（全局节点分量）。差异只在"刚度含哪些项、允许哪些荷载 /
 * 温度 / 分析路径"——那些由类型声明与适配层分别把关，不能混进几何判断。
 *
 * **三角单元不在其中**：三角壳 `shell3` / 三角板 `plate3` / 三角膜 `membrane3`
 * 只有 3 个结点、内核入口是另一套（`addShell3` / `addPlate3` / `addMembrane3`），
 * 用本判断决定"要不要按 4 角点取几何"的地方必须让它们走自己的分支
 * （见 {@link isTrianglePlateMembraneElementType} 与
 * {@link isShell3ElementType}）。
 */
export function isQuadSurfaceElementType(type: string): boolean {
  return (
    isShellElementType(type) ||
    isPlate4ElementType(type) ||
    isPlate4CorotationalElementType(type) ||
    isMembrane4ElementType(type) ||
    isMembrane4CorotationalElementType(type) ||
    // P4-B 张拉膜：4 结点、同一套面几何与面荷载分量（q1/q2/q3）。
    isTensionMembrane4ElementType(type)
  )
}

/**
 * femrs **三角壳 `shell3`**（CST 膜 + DKT 弯曲 + 钻孔，3 结点 6 自由度）的能力声明。
 *
 * 内核入口 `addShell3(id, nodes[3], e, nu, thickness, density, pressure?)`
 * （`femrs/crates/fem-wasm/src/lib.rs`，映射到 `fem_core::element::shell3::Shell3::new`），
 * 自 ADR-0025 起在内核里存在，**P6.2 才把它接进 BiO**（面导入需要三角面）。
 *
 * ## 与 `addShell4` 对齐的荷载能力
 *
 * `addShell3` 与 `addShell4` 使用同一套荷载参数（`density`、`pressure` 与
 * `setShellMembraneLoad`），三角面与四角面在荷载语义上一致：
 *
 * | 能力 | `addShell4` | `addShell3` | 后果 |
 * |---|---|---|---|
 * | 线性刚度（膜 + 弯曲） | ✅ | ✅ | 可求解 |
 * | 法向压力 `pressure` | ✅ 参数 | ✅ 参数 | 一致节点力 |
 * | 面内牵引 `setShellMembraneLoad` | ✅ | ✅ | 一致节点力 |
 * | 材料密度 `density` | ✅ 参数 | ✅ 参数 | 自重 / 质量走同一口径 |
 * | 温度 `setShellTemperature` | ✅ | ❌ trait 默认实现报 `NOT_IMPLEMENTED` | 温度**没有**入口 |
 * | 几何刚度 `K_g`（屈曲 / P-Δ） | ✅ | ❌ trait 默认实现报 `NOT_IMPLEMENTED` | 屈曲 / P-Δ **不可用** |
 * | 共旋（大位移） | ✅ 另一入口 | ❌ | 非线性 / 弧长**不可用** |
 *
 * 因此：
 *  - `nodeCount = 3`：结点按 1→2→3 沿周边顺序（与 `corners` 顺序一致）；
 *  - `requiredProps = ['E', 'nu', 'thickness']`：与壳同一套刚度参数；
 *  - `loadComponents = 3` / `supportedLoadComponents = [0, 1, 2]`：分量**语义**
 *    与 `shell4` 完全相同（局部 `[qx,qy,qz]`，N/m²），压力 / 面内牵引都有内核入口。
 *  - 密度与 `shell4` 同口径：不是 `requiredProps`（缺省传 0），派生层按材料
 *    写进 props，自重 / 模态质量由内核按 `ρ·t·A` 装配。
 *
 * ## 能力边界
 *
 * | 能力 | shell3 | 处理 |
 * |---|---|---|
 * | 线性静力 `solveStatic` / 模态 / 屈曲 / P-Δ / 时程 / 反应谱 | ✅ | 与 `shell4` 同口径（密度质量 + 膜内力几何刚度 `K_g`） |
 * | 结点荷载（平动 / 转动各 6 分量） | ✅ | 由派生层折算成 IR `forces` |
 * | 面荷载（压力 / 膜荷载） | ✅ | 与四角面同一套 `components` 语义 |
 * | 自重 / 质量 | ✅ | 按材料 `density` 写进 props |
 * | 温度 / 面内初应变 | ✅ | 与 `shell4` 同口径；均匀升温 + 梯度 |
 * | 非线性 / 弧长 | ✅ | 派生为 `shell3-corotational`（见 {@link SHELL3_COROTATIONAL_ELEMENT_TYPE}） |
 * | 端力输出 | ✅ | 全局 18 分量（3 结点 × 6），`bases = 'global'`（与壳同口径） |
 */
export const SHELL3_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'shell3',
  nodeCount: 3,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  supportedLoadComponents: [
    SHELL4_MEMBRANE_Q1_COMPONENT,
    SHELL4_MEMBRANE_Q2_COMPONENT,
    SHELL4_PRESSURE_COMPONENT,
  ],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '3 结点三角壳（CST 膜 + DKT 弯曲 + 钻孔，每结点 6 自由度；' +
    '线性静力 / 模态 / 屈曲 / P-Δ / 时程 / 反应谱；支持压力 / 膜荷载 / ' +
    '自重 / 温度 / 面内初应变（与 shell4 同口径）；非线性 / 弧长用 shell3-corotational）',
}

/**
 * femrs **共旋三角壳 `shell3-corotational`**（几何非线性：大位移 / 大转动、
 * 小应变；CST 膜 + DKT 弯曲 + 钻孔，3 结点 6 自由度）的能力声明。
 *
 * 内核入口 `addShell3Corotational(id, nodes[3], e, nu, thickness, density,
 * pressure?)`。参数、局部系、荷载三分量与线性 `shell3` 逐位一致；差别只有
 * 几何非线性与**必须走 nonlinear-static / arc-length 入口**。与
 * `shell4-corotational` 一样：温度与面内初应变不支持（共旋下温度自由应变的
 * 客观性未实现，内核显式 `NOT_IMPLEMENTED`）。
 */
export const SHELL3_COROTATIONAL_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'shell3-corotational',
  nodeCount: 3,
  loadComponents: SHELL4_LOAD_COMPONENTS.length,
  supportedLoadComponents: [
    SHELL4_MEMBRANE_Q1_COMPONENT,
    SHELL4_MEMBRANE_Q2_COMPONENT,
    SHELL4_PRESSURE_COMPONENT,
  ],
  requiredProps: ['E', 'nu', 'thickness'],
  description:
    '共旋 DKT 三角壳（几何非线性：大位移/大转动、小应变；每节点 6 自由度，' +
    '面荷载 = 面内牵引 qx/qy + 局部法向压力 qz；不支持温度，必须用非线性/弧长入口）',
}

/** 是否是三角壳（线性 `shell3` 或共旋 `shell3-corotational`）。 */
export function isShell3ElementType(type: string): boolean {
  return type === SHELL3_ELEMENT_TYPE.id || type === SHELL3_COROTATIONAL_ELEMENT_TYPE.id
}

/** 是否是**共旋**三角壳 `shell3-corotational`。 */
export function isShell3CorotationalElementType(type: string): boolean {
  return type === SHELL3_COROTATIONAL_ELEMENT_TYPE.id
}

/**
 * 是否支持**面内初始应变**（内核 `setElementInitialStrain2D`）的单元类型。
 *
 * 内核实现：`Shell4` / `Shell3`（完整壳）、`Membrane4` / `Membrane3`（纯膜）。
 * **纯弯板 `Plate4` / `Plate3` 不在其中**：它们没有膜自由度，内核显式
 * `INVALID_MODEL`；共旋壳 / 膜也没有本入口。判断集中在这里（而不是
 * 派生 / IR 校验 / 适配层各写一张清单），新增面单元类型时只改一处。
 */
export function isInitialStrain2DElementType(type: string): boolean {
  return (INITIAL_STRAIN_2D_ELEMENT_TYPES as readonly string[]).includes(type)
}

/**
 * 是否是**任何一种面单元**（三角壳 / 四边形壳 / 三角板 / 三角膜 / 四边形板膜）。
 *
 * 把"面"写成一个判断，是为了让"面荷载只能作用于面单元"这类跨类型规则只
 * 维护一处——`shell3` / `plate3` / `membrane3` 加入后，任何
 * `isQuadSurfaceElementType(...)` 的地方都要重新想一遍"三角面怎么办"，
 * 而这正是本节要消灭的漂移点。
 */
export function isSurfaceElementType(type: string): boolean {
  return (
    isQuadSurfaceElementType(type) ||
    isShell3ElementType(type) ||
    isTrianglePlateMembraneElementType(type)
  )
}

/**
 * femrs **P5.1 六面体实体单元 `hex8`**（8 结点三线性，2×2×2 Gauss）的能力声明。
 *
 * 内核入口 `addHex8(id, nodes[8], e, nu, density)`（`femrs/crates/fem-wasm/src/lib.rs`，
 * 映射到 `Hex8::new(id, nodes, e, nu).with_density(density)`）。因此：
 *  - `nodeCount = 8`：结点顺序**即内核结点顺序**（见 {@link HEX8_NODE_ORDER}）；
 *  - `requiredProps = ['E', 'nu']`：三维弹性矩阵 `D(E, ν)` 与 `G = E/(2(1+ν))`
 *    都只由这两项决定（3D 实体没有厚度、截面等参数）；
 *  - `density` **故意不进 `requiredProps`**：它只影响自重与集中质量，缺省时
 *    适配层给内核传 0（= 无质量）；"需要质量却缺密度"由派生层显式拒绝
 *    （见 `derive.ts` 的 `assertSolidMassMaterials`），不在类型声明里重复裁决；
 *  - `loadComponents = 0` / `supportedLoadComponents = []`：内核 `Hex8` **没有**
 *    任何分布荷载入口（没有面压力、没有温度、没有初应变）。声明成 0 个分量让
 *    IR 校验在"给实体挂单元荷载"时立刻失败，而不是静默丢掉。
 *
 * ## 能力边界（ADR-0030 / P5.1）
 *
 * | 能力 | hex8 | 处理 |
 * |---|---|---|
 * | 线性静力 `solveStatic` | ✅ | 每结点 3 个平动自由度；6 DOF 模型里转动分量零刚度自动约束 |
 * | 模态 `solveModal` | ✅ | 质量来自材料密度（集中质量 `ρV/8`/结点） |
 * | 自重 `solveStaticWithGravity` | ✅ | `density > 0`，`ρVg` 均分结点 |
 * | 应力恢复 `solidStresses(disp)` | ✅ | 8 个 Gauss 点 + 重心，Pa，拉为正 |
 * | 结点平动荷载 | ✅ | 由派生层折算成 IR `forces` |
 * | 结点转动分量 | ❌ | 实体结点无转动刚度，有荷载时内核 `INVALID_MODEL`；派生层 fail-closed |
 * | 线 / 面荷载指向体块 | ❌ | 无分布荷载入口（P5.2 面压力）；派生 / IR 校验 fail-closed |
 * | 温度 / 初应变 | ❌ | 内核 trait 默认实现 `NOT_IMPLEMENTED`（P5.2） |
 * | 几何非线性 | ❌ | 本单元是**线性**单元；`hex8_tl` 归 P5.2 |
 * | 材料非线性 | ❌ | `Hex8J2` 归 P5b |
 * | 非线性静力 / 弧长 / 屈曲 / P-Δ / 时程 / 施工阶段 | ❌ | 入口显式 `NOT_IMPLEMENTED`（P5.2） |
 *
 * ## 实体-框架共结点 = 铰接（不是刚接）
 *
 * 实体结点没有转动自由度。6 自由度模型里，未连接框架/壳的实体结点，
 * 其 `rx/ry/rz` 由内核按 P4.1 规则**隐式固定**并列入 `autoConstrained`；
 * 一旦该结点同时连接框架，框架提供转动刚度 ⇒ 不自动约束 ⇒ 二者**铰接**
 * （实体不传递弯矩）。刚接需要刚性连接 / MPC，归 P5.2——
 * 用共结点近似刚接会少传弯矩，且没有任何提示。
 */
export const HEX8_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'hex8',
  nodeCount: 8,
  // 内核没有分布荷载 / 面压力入口：0 个分量让 IR 校验机械拒绝。
  loadComponents: 0,
  supportedLoadComponents: [],
  requiredProps: ['E', 'nu'],
  description:
    '8 结点六面体实体（三线性等参，2×2×2 Gauss，每结点 3 平动自由度；' +
    '线性静力 / 模态；应力恢复 solidStresses；无分布荷载 / 温度 / 几何非线性）',
}

/**
 * femrs **P5.1 四面体实体单元 `tet4`**（4 结点常应变，1 点积分）的能力声明。
 *
 * 内核入口 `addTet4(id, nodes[4], e, nu, density)`（映射到
 * `Tet4::new(id, nodes, e, nu).with_density(density)`）：
 *  - `nodeCount = 4`：结点顺序**即内核结点顺序**（见 {@link TET4_NODE_ORDER}）；
 *  - `requiredProps = ['E', 'nu']` / `density` 的处理与 {@link HEX8_ELEMENT_TYPE} 完全相同；
 *  - `loadComponents = 0` / `supportedLoadComponents = []`：实体没有分布荷载入口。
 *
 * ## 能力边界（ADR-0030 / P5.1）
 *
 * 与 hex8 相同的支持范围（线性静力 / 模态 / 自重 / 应力恢复；结点平动荷载），
 * 相同的拒绝范围（转动分量 / 线面荷载 / 温度 / 应变 / 全部非线性与动力路径）。
 * 差别只在**离散精度**：tet4 是**常应变**单元（1 点积分），弯曲问题需要足够
 * 密的网格；它没有沙漏模式（不是减缩积分），但同样**不是**不可压缩单元——
 * ν → 0.5 时体积自锁，P5.1 不做说明之外的修正。
 */
export const TET4_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'tet4',
  nodeCount: 4,
  loadComponents: 0,
  supportedLoadComponents: [],
  requiredProps: ['E', 'nu'],
  description:
    '4 结点四面体实体（常应变，1 点积分，每结点 3 平动自由度；' +
    '线性静力 / 模态；应力恢复 solidStresses；无分布荷载 / 温度 / 几何非线性）',
}

/**
 * 是否是 P5.1 的**实体单元**（`hex8` / `tet4`）。
 *
 * 派生 / IR 校验 / 适配层 / 文档校验都读这一份判断：实体与面 / 框架的
 * 能力边界完全不同（无转动自由度、只允许部分分析路径），
 * 各处各写一份 `type === 'hex8' || type === 'tet4'` 必然漂移，而漂移的后果是
 * "某条路径静默按面单元算"。
 *
 * ⚠️ **不含** `hex8-tl`：P5.1 的这组判断到处被用来做"拒绝非线性 / 拒绝应力恢复"
 * 的门禁，把几何非线性单元混进来会让那些门禁**反向失效**（本该拒绝的路径被放行）。
 * 需要"任何一种实体"时用 {@link isAnySolidElementType}。
 */
export function isSolidElementType(type: string): boolean {
  return type === HEX8_ELEMENT_TYPE.id || type === TET4_ELEMENT_TYPE.id
}

/**
 * femrs **P5.2 几何非线性六面体实体 `hex8-tl`**（总 Lagrangian）的能力声明。
 *
 * 内核入口 `addHex8TL(id, nodes[8], e, nu, density)`（`femrs/crates/fem-wasm/src/lib.rs`，
 * 映射到 `Hex8TL::new(id, nodes, e, nu).with_density(density)`）：
 *  - `nodeCount = 8` / 结点顺序：与线性 `hex8` **完全相同**（同一套参考构形、
 *    同一套 `B_L`）；参数见 {@link HEX8_NODE_ORDER}；
 *  - `requiredProps = ['E', 'nu']`：与 `hex8` 同形；`density` 只影响自重与集中质量；
 *  - `loadComponents = 0` / `supportedLoadComponents = []`：内核没有"单元均布荷载
 *    分量"入口；面压力走**独立的 IR 字段** `facePressures`（见 `model.ts` 的
 *    `ElementFacePressure`），不占用 `components`。
 *
 * ## 能力边界（P5.2 / ADR-0040）
 *
 * | 能力 | hex8-tl | 说明 |
 * |---|---|---|
 * | 线性静力 `solveStatic` | ✅ | 零构形切线 = 线性 `hex8`（实测位移一致 < 1e-11） |
 * | 非线性静力 / 弧长 | ✅ | **唯一**能进这两条路径的实体单元（总 Lagrangian，有限应变） |
 * | 模态 | ❌ | 内核没有 TL 一致质量 / 预应力模态语义，派生/IR/适配三层显式拒绝 |
 * | 屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段 | ❌ | 入口显式 `NOT_IMPLEMENTED` |
 * | 面压力 | ✅ | 6 个面，正 q 沿外法向；按**初始构形**面积（死荷载） |
 * | 温度 | ❌ | `setSolidTemperature` 不含 `hex8_tl`（TL 温度自由应变未接） |
 * | 应力恢复 `solidStresses` | ❌ | 第二 PK / 柯西应力 push-forward 未接；结果里给 `skipped` + 原因 |
 * | 材料非线性（J2） | ❌ | `Hex8J2` 未接线（P5b） |
 *
 * ## 为什么单独一种单元类型，而不是给 `hex8` 加 `geometric: true`
 *
 * 单元类型是**求解路径的声明**：适配层按类型选内核入口（`addHex8` vs
 * `addHex8TL`）、IR 校验按类型判"能不能进非线性"、派生按分析类型选型。
 * 一个布尔属性会逼所有消费方在"类型 + 属性"两处判断，且属性缺失时的缺省
 * （= 线性）会让"本该用 TL 的模型静默按线性算"。
 */
export const HEX8_TL_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'hex8-tl',
  nodeCount: 8,
  // 面压力走 IR 独立字段 facePressures，不占 ElementLoad 分量。
  loadComponents: 0,
  supportedLoadComponents: [],
  requiredProps: ['E', 'nu'],
  description:
    '8 结点六面体实体（总 Lagrangian 几何非线性：大位移 / 大转动 / 有限应变，' +
    '每结点 3 平动自由度；非线性静力 / 弧长 + 线性静力；6 面面压力；' +
    '无模态 / 屈曲 / P-Δ / 时程 / 施工阶段 / 温度 / 应力恢复）',
}

/** 是否是几何非线性实体 `hex8-tl`。 */
export function isHex8TlElementType(type: string): boolean {
  return type === HEX8_TL_ELEMENT_TYPE.id
}

/**
 * femrs **P5.2b 材料非线性六面体实体 `hex8-j2`**（J2 等向硬化弹塑性）的能力声明。
 *
 * 内核入口 `addHex8J2(id, nodes[8], e, nu, fy, h?, density?)`（P5.2b）：
 *  - `nodeCount = 8` / 结点顺序：与 `hex8` / `hex8-tl` **完全相同**（同一套参考构形、
 *    同一套 2×2×2 Gauss 点）；
 *  - `requiredProps = ['E', 'nu', 'fy']`：`fy`（Pa，初始屈服应力）是 J2 模型必需；
 *    `hardening`（H，Pa）**故意不进 `requiredProps`**：缺省 0 = 理想塑性，
 *    与内核 `h` 参数的缺省一致；
 *  - `loadComponents = 0` / `supportedLoadComponents = []`：内核没有分布荷载入口。
 *
 * ## 能力边界（P5.2b / ADR-0049）
 *
 * | 能力 | hex8-j2 | 说明 |
 * |---|---|---|
 * | 非线性静力 `solveNonlinear` | ✅ | Newton + 载荷增量；每步 commit/rollback 塑性状态 |
 * | 弧长法 `solveArcLength` | ✅ | 越过极限点跟踪完整路径 |
 * | 应力恢复 `solidStresses` | ✅ | 已提交塑性状态 + von Mises + `equivalentPlasticStrain` |
 * | 线性静力 `solveStatic` | ❌ | 内核显式 `NOT_IMPLEMENTED`；必须走非线性入口 |
 * | 模态 / 屈曲 / P-Δ / 时程 / 施工阶段 / 响应谱 | ❌ | 内核入口显式拒绝 |
 * | 面压力 / 温度 / 初应变 | ❌ | 无对应入口（需要时用 hex8 / hex8-tl） |
 * | 与 `hex8-tl` 混用 | ❌ | 几何 + 材料耦合未实现，派生 / IR / 适配三层拒绝 |
 *
 * ## 为什么 IR 类型是 `hex8-j2`，内核 kind 是 `hex8_j2`
 *
 * IR 的单元类型 id 统一用连字符（`hex8-tl`、`frame3d-corotational`）；内核
 * `solidStresses` 的 `kind` 用下划线（Rust 标识符风格）。适配层负责两者映射，
 * 结果契约 `ElementSolidStress.kind` 保留**内核口径** `'hex8_j2'`，让"结果来自
 * 哪个内核单元"可直接追溯。
 */
export const HEX8_J2_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'hex8-j2',
  nodeCount: 8,
  loadComponents: 0,
  supportedLoadComponents: [],
  requiredProps: ['E', 'nu', 'fy'],
  description:
    '8 结点六面体实体（J2 等向硬化弹塑性，小应变；每结点 3 平动自由度；' +
    '非线性静力 / 弧长；应力恢复含等效塑性应变；无线性静力 / 模态 / 面压力 / 温度）',
}

/** 是否是材料非线性实体 `hex8-j2`。 */
export function isHex8J2ElementType(type: string): boolean {
  return type === HEX8_J2_ELEMENT_TYPE.id
}

/**
 * 是否是**任何一种实体单元**（线性 `hex8` / `tet4` + 几何非线性 `hex8-tl` +
 * 材料非线性 `hex8-j2`）。
 *
 * 用于"实体专属"的通用规则：结点只有平动（零刚度自动约束）、转动荷载无传力路径、
 * 面压力面编号、实体结点局部轴互斥等。**不要**用它做"拒绝非线性路径"的门禁——
 * 那要按 {@link isSolidElementType}（线性实体）、{@link isHex8TlElementType} 与
 * {@link isHex8J2ElementType} 分开判。
 */
export function isAnySolidElementType(type: string): boolean {
  return isSolidElementType(type) || isHex8TlElementType(type) || isHex8J2ElementType(type)
}

/**
 * 实体单元的**面压力面数**（从 1 开始的合法面编号是 `1..=count`）。
 *
 * 返回 `undefined` = 该类型没有面压力入口。文档校验按体块顶点数（4 → tet4、
 * 8 → hex8）判范围，派生按**派生出的单元类型**判，IR 校验再判一次：三层共用
 * 本函数，避免"文档按 6 面、派生按 4 面"这类分裂结论。
 */
export function solidFaceCountOf(type: string): number | undefined {
  if (type === HEX8_ELEMENT_TYPE.id || type === HEX8_TL_ELEMENT_TYPE.id) return 6
  if (type === TET4_ELEMENT_TYPE.id) return 4
  return undefined
}

/**
 * 实体单元的温度能力（均匀升温 / 梯度）。
 *
 * 内核只对**线性** `hex8` / `tet4` 实现 `setSolidTemperature(id, dtUniform, alpha)`
 * （均匀升温，自由应变 `ε0 = α·Δt·[1,1,1,0,0,0]`）；温度梯度对实体没有唯一的
 * "方向 / 截面高度"定义，`setElementTemperature` 给非零梯度显式报 `INVALID_MODEL`。
 * `hex8-tl` 没有温度入口（TL 温度自由应变未接）。
 */
export function solidTemperatureCapabilityOf(
  type: string,
): TemperatureCapability | undefined {
  if (isSolidElementType(type)) return { uniform: true, gradient: false }
  return undefined
}

/**
 * hex8 的结点顺序（**即内核 `HEX_SIGNS` 的参数坐标顺序**，ADR-0030 D2）。
 *
 * 结点 1–4 是**底面**、5–8 是**顶面**，顶面与底面同名结点沿厚度方向一一对应。
 * 顺序必须让 `(p2−p1)×(p3−p1)·(p4−p1) > 0`（右手坐标系的 Jacobian 为正）；
 * 反过来会得到负体积，文档校验报 `member-vertices-degenerate`。
 *
 * ```text
 *   底面（ζ = −1）：1(−,−) 2(+,−) 3(+,+) 4(−,+)
 *   顶面（ζ = +1）：5(−,−) 6(+,−) 7(+,+) 8(−,+)
 * ```
 */
export const HEX8_NODE_ORDER =
  '底面 1-2-3-4 自外法向看逆时针，顶面 5-6-7-8 与底面同名结点沿厚度方向一一对应'

/**
 * tet4 的结点顺序（**即内核 `Tet4` 的约定**，ADR-0030 D2）。
 *
 * 基面 1-2-3 自顶点 4 看逆时针（基面外法向背离顶点），顶点 4 与基面构成右手
 * 四面体（体积为正）。反过来会得到负体积，文档校验报 `member-vertices-degenerate`。
 */
export const TET4_NODE_ORDER =
  '基面 1-2-3 自顶点 4 看逆时针（基面外法向背离顶点 4），顶点 4 与基面构成右手四面体'

/**
 * 单元类型的**温度分量能力**（均匀升温 / 温度梯度）。
 *
 * 返回 `undefined` = 该类型没有温度状态量（内核 `set_temperature` 默认实现
 * 报 `NOT_IMPLEMENTED`）。这里集中一份，派生层（`derive.ts` 的
 * `appendTemperatureLoad`）与 IR 校验（`validate.ts` 的 `checkTemperatureLoads`）
 * 引用同一个判断：两处各写一份清单必然漂移成"派生接受、校验拒绝"。
 *
 * 纯板 / 纯膜的"不支持的另一个分量"不是"忽略"，而是**显式拒绝**：
 * 板没有膜刚度，均匀升温不产生应力；膜没有弯曲刚度，梯度不产生曲率。
 * 接受但算出零内力会让用户以为"温度已经施加"。
 */
export interface TemperatureCapability {
  readonly uniform: boolean
  readonly gradient: boolean
}

export function temperatureCapabilityOf(type: string): TemperatureCapability | undefined {
  switch (type) {
    case CABLE_ELEMENT_TYPE.id:
      // 悬链线索：只有均匀温度（自由热应变 ε_T=αΔT），没有沿截面高度的梯度。
      return { uniform: true, gradient: false }
    case FRAME3D_ELEMENT_TYPE.id:
      return { uniform: true, gradient: true }
    case SHELL4_ELEMENT_TYPE.id:
      return { uniform: true, gradient: true }
    case SHELL3_ELEMENT_TYPE.id:
      return { uniform: true, gradient: true }
    case PLATE4_ELEMENT_TYPE.id:
    case PLATE3_ELEMENT_TYPE.id:
      // 纯板无膜刚度：均匀升温不产生应力，只接受沿板厚的梯度。
      return { uniform: false, gradient: true }
    case MEMBRANE4_ELEMENT_TYPE.id:
    case MEMBRANE3_ELEMENT_TYPE.id:
      // 纯膜无弯曲刚度：温度梯度不产生曲率，只接受均匀升温。
      return { uniform: true, gradient: false }
    case PLATE4_COROTATIONAL_ELEMENT_TYPE.id:
    case MEMBRANE4_COROTATIONAL_ELEMENT_TYPE.id:
    case PLATE3_COROTATIONAL_ELEMENT_TYPE.id:
    case MEMBRANE3_COROTATIONAL_ELEMENT_TYPE.id:
      // P4.2 共旋板 / 膜：**任何温度分量都不支持**。共旋框架要把自由曲率 /
      // 自由应变旋转到当前构形才客观，内核文档明确"温度自由曲率的客观性未实现"
      // （setElementTemperature 对共旋框架报 NOT_IMPLEMENTED）。
      // 这里与"没有温度状态量"的单元（Link / 桁架 / shell3-corotational）走同一个 undefined，
      // 但派生 / IR 校验会按 `isCorotationalPlateMembraneElementType` 给出
      // 点名"共旋版温度未实现"的可操作消息（不能只说"该类型没有温度"）。
      return undefined
    case HEX8_ELEMENT_TYPE.id:
    case TET4_ELEMENT_TYPE.id:
      // P5.2：线性实体只支持**均匀升温**；梯度对实体没有唯一的"方向 / 高度"定义。
      return solidTemperatureCapabilityOf(type)
    default:
      return undefined
  }
}

/**
 * femrs **线性空间刚架单元**（2 结点，每结点 6 自由度）的能力声明。
 *
 * 这是最常用的单元类型，派生层（梁 / 柱 → `frame3d`）与适配层都消费它。
 *
 * ## 荷载分量：只接通局部横向
 *
 * 内核只有两个横向分布荷载入口：`addFrame3D` 的 `udlY/udlZ`（均布）与
 * `setFrameLoad`（两端集度，梯形/三角形）；qx 与 mx/my/mz 未接通。
 * 这是**声明方**的能力声明，校验器只做机械判断（见 {@link ElementTypeSpec}）。
 *
 * ## 为什么 `requiredProps` 不声明 `b` / `h`
 *
 * ⚠️ 这里**故意不声明 `b`/`h`**：截面特性有两条互斥来源（显式
 * `A/Iv/Iw/J` 或矩形尺寸 `b/h`），而 `requiredProps` 是**扁平字符串数组**，
 * 只能表达"这些键都必须有"，表达不了"二选一"。把它扩成组合语义要为
 * 一个适配层的实现细节修改 `ElementTypeSpec` 契约（还要牵动 IR 校验器），
 * 而"二选一 + 两条都不成立就失败"本来就是这个适配层对属性的解释权
 * （`#sectionProperties`）。所以契约只声明**两条路径都一定需要**的键：
 * 材料模量 E（算刚度）与截面主轴方向 bDir/hDir（定局部轴方向，
 * 与特性来源无关）。缺 b/h 且缺 A/Iv/Iw/J 的情形由适配层显式拒绝。
 *
 * ## 一份来源
 *
 * 派生层的 `local-u` 早失败守卫（`bio-struct-model/src/derive.ts`）与
 * femrs 适配层都读这一份声明。迁移前它内联在适配层、派生层不能反向 import，
 * 只能镜像一份 `[1, 2]`——同一事实两份来源，靠一条双向对拍测试兜着。
 * 现在声明留在契约包里，两边引用同一个常量（ADR-0021）。
 */
export const FRAME3D_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'frame3d',
  nodeCount: 2,
  loadComponents: 6,
  supportedLoadComponents: [1, 2],
  requiredProps: ['E', 'bDir', 'hDir'],
  description: '空间刚架单元（2 节点，每节点 6 自由度）',
}

/**
 * femrs **共旋 3D 梁柱单元**（几何非线性：大位移 / 大转动、小应变）的能力声明。
 *
 * ## 与线性 `frame3d` 的差异（内核 `addFrame3DCorotational` 的签名事实）
 *
 * 签名与 `addFrame3D` 逐位一致（`id, n1, n2, e, a, iy, iz, j, hinge1, hinge2,
 * udl_y, udl_z, density, nu, as_y, as_z`），但**能力不同**：
 *
 * | 参数 | 共旋 | 本声明的处理 |
 * |---|---|---|
 * | `nu` | ✅（只进扭转刚度 `G`） | 与 frame3d 一样从 props 读 |
 * | `hinge1/2` | ❌ 非 false 报 `NOT_IMPLEMENTED` | `IR` 校验对 nonlinear-static 显式拒绝端部释放 |
 * | `udl_y/z` | ❌ 非零报 `NOT_IMPLEMENTED` | `IR` 校验对 nonlinear-static 显式拒绝 elementLoads |
 * | `density` | ❌ 非零报 `NOT_IMPLEMENTED` | `IR` 校验对 nonlinear-static 显式拒绝 gravity |
 * | `as_y/z` | ⚠️ 只接受省略 / `Infinity`（局部刚度是 Euler–Bernoulli） | 适配层**不传** `Asv/Asw` |
 *
 * ## 为什么 `supportedLoadComponents` 仍声明 `[1, 2]`
 *
 * 这个字段的语义是"**该单元类型的 IR 均布荷载分量语义**"：共旋单元的分量定义
 * 与 frame3d 完全相同（局部 `[qu,qv,qw,mu,mv,mw]`），派生与 IR 校验据此判断
 * 分量个数。**能不能在非线性分析里施加 udl** 由**分析类型**决定，
 * 不由单元类型声明决定——非线性路径在 `validateAnalysisModel` 里
 * 对任何 `elementLoads` 都报 error（`loadcase-element-loads-in-nonlinear`）。
 *
 * 如果这里声明 `[]`，一份 nonlinear-static 的 IR 会在"分量个数/分量下标"层面
 * 报 `element-load-component-unsupported`，把用户引向"换分量"这个错误方向，
 * 而真正的原因是"非线性静力根本不支持 udl"。职责分开：类型声明表达分量语义，
 * 分析类型表达能力边界。
 */
export const FRAME3D_COROTATIONAL_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'frame3d-corotational',
  nodeCount: 2,
  // 与 frame3d 共用同一套 6 分量语义（局部 [qu,qv,qw,mu,mv,mw]）。
  loadComponents: FRAME3D_LOAD_COMPONENTS.length,
  supportedLoadComponents: [1, 2],
  requiredProps: ['E', 'bDir', 'hDir'],
  description:
    '共旋空间梁柱单元（2 节点，每节点 6 自由度；几何非线性：大位移/大转动、Euler–Bernoulli。' +
    '不支持 udl / 端部释放 / 自重，需要在非线性分析里用等效结点力或拆结点）',
}

/**
 * femrs **集中塑性铰空间梁柱单元**（材料非线性、小位移）的能力声明。
 *
 * 内核入口 `addFrame3DPlastic(id, n1, n2, e, a, iy, iz, j, nu,
 * myI, mzI, myJ, mzJ, alpha)`（`femrs/crates/fem-wasm/src/lib.rs`，映射到
 * `Frame3DPlastic::new(...).with_hinges(...).with_hardening(...)`）。因此：
 *
 *  - `nodeCount = 2`：与 `frame3d` 相同的两结点梁柱；
 *  - `requiredProps = ['E', 'bDir', 'hDir', 'plastic']`：前三个与线性的
 *    `frame3d` 同义；`plastic` 是 4 个铰容量 + 硬化比
 *    `{ myI, mzI, myJ, mzJ, alpha }`（N·m、无量纲），由派生层写入；
 *  - `loadComponents = 6` / `supportedLoadComponents = [1, 2]`：分量语义与
 *    `frame3d` 完全相同（局部 `[qu,qv,qw,mu,mv,mw]`）。但**这个单元根本没有
 *    分布荷载入口**，且它只在 `nonlinear-static` 下使用，而 IR 校验对任何
 *    `elementLoads` 都报 error——所以这是一项"类型声明的分量语义"，不是
 *    "非线性里可以施加 udl"的许可（与 `frame3d-corotational` 同一个立场）。
 *
 * ## 能力边界（内核显式报错，BiO 在派生/校验/适配层提前拦）
 *
 * | 能力 | 状态 | BiO 侧处理 |
 * |---|---|---|
 * | `Ivw ≠ 0` | ❌ `NOT_IMPLEMENTED` | 派生层拒绝 `beta≠0` / 斜主轴截面 |
 * | 端部刚域偏移 | ❌（wasm 不暴露参数，内核报 `NOT_IMPLEMENTED`） | 文档校验 + 适配层拒绝 |
 * | 端部释放 + 塑性铰 | ❌ `INVALID_MODEL` | IR 校验（非线性拒绝任何释放）+ 适配层再挡 |
 * | 分布荷载 / 自重 / 质量 | ❌（返回 0） | 非线性路径本就不施加，IR 校验已拒绝 |
 * | 共旋 / 大位移 / P-Δ | ❌ | 只在 `nonlinear-static` 下派生；P-Δ 适配层显式拒绝 |
 * | 剪切面积 `Asv/Asw` | ❌（wasm 签名无该参数，固定 `κ·A`） | 适配层比对，非矩形截面显式失败 |
 *
 * ## 弹性阶段与 `frame3d` 的关系
 *
 * 未屈服时内核直接复用 `Frame3D` 的刚度与内力（femrs 自己的验收测试按**位级**
 * 对拍），所以弹性阶段的位移/内力与等价 `frame3d` 模型一致（经全局求解器后
 * 只剩舍入量级的差异）。
 */
export const FRAME3D_PLASTIC_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'frame3d-plastic',
  nodeCount: 2,
  loadComponents: FRAME3D_LOAD_COMPONENTS.length,
  supportedLoadComponents: [1, 2],
  requiredProps: ['E', 'bDir', 'hDir', 'plastic'],
  description:
    '集中塑性铰空间梁柱单元（2 节点，每节点 6 自由度；双线性随动硬化，4 个标量铰。' +
    '材料非线性、小位移：只用于 nonlinear-static；不支持 Iyz / 刚臂偏移 / 端部释放 / ' +
    '分布荷载 / 自重 / 质量 / 共旋）',
}

/**
 * femrs **共旋桁架单元**（几何非线性：大位移、小应变）的能力声明。
 *
 * 内核入口 `addTrussCorotational(id, n1, n2, e, a, density?)`：
 *  - `nodeCount = 2`：两结点杆；
 *  - 自由度取 `min(模型 dofs, 3)` 个**平动**分量——6 自由度模型里也能与共旋梁柱混用；
 *  - `loadComponents = 3`：与 3 自由度杆件一致（`[qx, qy, qz]`，沿局部坐标的分布力），
 *    但 `supportedLoadComponents = []`：内核共旋桁架**没有**任何分布荷载入口
 *    （连报 `NOT_IMPLEMENTED` 的机会都没有，它压根没有 udl 参数）；
 *  - `density` 不支持（非零报 `NOT_IMPLEMENTED`），与共旋梁柱同一个原因：
 *    非线性求解没有重力项。
 *
 * `requiredProps` 只要求 `E`（弹性模量）与 `A`（截面积）：桁架不传递弯矩，
 * 不需要 `Iu/Iv/J`，也不需要 `bDir/hDir` 定弯曲方向。派生层当前**不**把
 * 支撑 / 桁架杆映射到它（默认规则对 `brace`/`truss` 仍显式拒绝，因为
 * "什么时候该用只受轴力的杆件"是工程判断）；本声明供自定义派生规则或手写 IR 使用。
 */
export const TRUSS_COROTATIONAL_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'truss-corotational',
  nodeCount: 2,
  loadComponents: 3,
  supportedLoadComponents: [],
  requiredProps: ['E', 'A'],
  description:
    '共旋桁架单元（2 节点，只受轴力；几何非线性：大位移、小应变。' +
    '不支持 udl / 自重，节点数由模型 dofs 决定平动分量）',
}

/**
 * femrs **线性 Link 单元**（两结点、全局坐标 6 个对角刚度）的能力声明。
 *
 * 内核入口 `addLink(id, n1, n2, k1..k6)`（`femrs/crates/fem-wasm/src/lib.rs`，
 * 映射到 `fem_core::element::link::Link::new`）：
 *  - `nodeCount = 2`：两个结点，顺序决定 `Δ = u₂ − u₁` 的符号；
 *  - `requiredProps = ['k1'..'k6']`：6 个**全局坐标**对角刚度，`k1..k3` 平动
 *    （N/m）、`k4..k6` 转动（N·m/rad）；`0` = 该分量不连接；
 *  - `loadComponents = 0` / `supportedLoadComponents = []`：内核 Link **没有**
 *    任何分布荷载入口（既没有 udl 参数，也没有「接受后报 NOT_IMPLEMENTED」这一步）。
 *    声明成 0 个分量让 IR 校验在"给 Link 挂单元荷载"时立刻失败，而不是静默丢掉；
 *  - 没有质量、不产生自重（`lumped_mass` / `self_weight` 走默认实现返回 0），
 *    因此模态/时程的质量矩阵不受影响；
 *  - 端力是 **12 元组全局节点分量**（`local_end_forces` 默认实现），
 *    适配层据此把 `bases` 标成 `'global'`。
 */
export const LINK_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'link',
  nodeCount: 2,
  loadComponents: 0,
  supportedLoadComponents: [],
  requiredProps: [...LINK_STIFFNESS_KEYS],
  description:
    '线性连接单元（2 节点，全局坐标 6 个对角刚度：k1..k3 平动 N/m、k4..k6 转动 N·m/rad；' +
    '0 = 该分量不连接；无质量/自重，不承受分布荷载，不能表达只压/只拉）',
}

/**
 * femrs **弹性悬链线索单元**（2 结点、几何非线性、可带均匀初始应变与分布荷载）。
 *
 * 内核入口 `addCatenaryCableFromStrain(id, n1, n2, e, a, eps0, density, wx, wy, wz)`
 * 与 `setCatenaryDistributedLoad`（`femrs/crates/fem-wasm/src/lib.rs`，
 * 对应内核 `CatenaryCable`，见 fem-rs ADR-0001）。Bio 的 `cable` 构件现在
 * 统一映射到这个悬链线单元；旧直线 `Cable` 不再用于新模型。
 *
 *  - `nodeCount = 2`：与 frame 同一套两端拓扑，但**只取平动自由度**
 *    （`comps = 0..ndim`，2D 模型里不碰 `θz`）；
 *  - `requiredProps = ['E', 'A']`：轴向刚度只需要弹性模量与面积；
 *    `prestrain`（ε0，无量纲，`L_s = L0·(1+ε0)`）与 `density`（kg/m³，只进质量）
 *    都可选；
 *  - `loadComponents = 3` / `supportedLoadComponents = [0, 1, 2]`：IR 里仍用
 *    全局 `[wx, wy, wz]`（N/m，沿无应力弧长）表达**已解析到全局的**线荷载；
 *    文档层的 gravity / global-X/Y/Z / local-u/v/w 在派生时按悬链线参考局部基
 *    解析到全局。支持 `ramp`（j 端集度，梯形 / 三角形），适配层通过
 *    `setCatenaryLineLoads` 交给内核分段积分。材料自重由适配层以**恒定 dead load**
 *    单独施加；显式线荷载走比例荷载。密度本身不会自动产生自重。
 *  - 支持 `elementPointLoads`（索内集中荷载，按 atFraction）与 `temperatureLoads`
 *    （仅均匀升温）/ `initialStrainLoads`（标量初应变荷载，区别于 prestrain）。
 *  - **分析路径**：nonlinear-static、linear-static、modal、response-spectrum、
 *    buckling、p-delta、time-history、arc-length 均在悬链线预加载平衡构形上
 *    线性化（内核 `solve_preload_equilibrium`）；staged-construction 仍要求
 *    同一模型存在 nonlinear-static 工况。更早版本的旧内核会显式拒绝。
 *  - 端力是悬链线单元的一致端力（全局节点分量）；沿程张力/松弛状态与真实
 *    索形由适配层通过 `catenaryResults` / `sampleCatenaryPoints` 恢复。
 */
export const CABLE_ELEMENT_TYPE: ElementTypeSpec = {
  id: 'cable',
  nodeCount: 2,
  loadComponents: 3,
  supportedLoadComponents: [0, 1, 2],
  requiredProps: ['E', 'A'],
  description:
    '弹性悬链线索单元（2 节点、平动自由度；几何非线性 + 均匀初始应变 ε0；' +
    '沿无应力弧长的均布 / 梯形 / 局部线荷载与索内集中荷载；温度与独立初应变；' +
    '非线性静力与在预加载平衡上的线性化路径）',
}

/** 是否是只受拉索单元（结果口径 / 路径门禁共用）。 */
export function isCableElementType(type: string): boolean {
  return type === CABLE_ELEMENT_TYPE.id
}

/**
 * 单元类型注册表。
 *
 * **模型声明"我需要什么"，求解器声明"我支持什么"**，
 * 两者一比就知道这个模型能不能用那个求解器算。
 *
 * 求解器插件把支持的类型登记进来；
 * 模型（或调用方）用 {@link checkTypeSupport} 做匹配。
 */
export class ElementTypeRegistry {
  readonly #types = new Map<string, ElementTypeSpec>()

  /**
   * 登记一个单元类型。
   *
   * @throws 当同一 id 重复登记时抛出——两个不同的定义用同一个 id，
   *         求解时会被其中之一静默接管，结果不可预期。
   */
  register(spec: ElementTypeSpec): Disposable {
    if (this.#types.has(spec.id)) {
      throw new Error(`单元类型已登记: ${spec.id}`)
    }
    this.#types.set(spec.id, spec)
    return createDisposable(() => {
      this.#types.delete(spec.id)
    })
  }

  get(id: string): ElementTypeSpec | undefined {
    return this.#types.get(id)
  }

  has(id: string): boolean {
    return this.#types.has(id)
  }

  list(): readonly ElementTypeSpec[] {
    return [...this.#types.values()]
  }
}

/** 模型用到的单元类型（去重，保持首次出现顺序）。 */
export function collectRequiredTypes(model: AnalysisModel): readonly string[] {
  const seen = new Set<string>()
  for (const element of model.elements) {
    if (!seen.has(element.type)) seen.add(element.type)
  }
  return [...seen]
}

/** 单元类型支持性检查结果。 */
export interface TypeSupportReport {
  /** 模型所需的类型是否全部被支持。 */
  readonly ok: boolean
  /** 模型用到的全部单元类型。 */
  readonly required: readonly string[]
  /** 求解器不支持的类型。 */
  readonly missing: readonly string[]
}

/**
 * 检查求解器是否支持模型用到的全部单元类型。
 *
 * 这是"换求解器"这件事的**机器可判定**前提：
 * 换 femrs → YJK → 自研时，先跑这个检查，
 * 而不是建完模才发现算不了。
 *
 * 不匹配时**显式失败**，不做降级——悄悄按别的单元类型算出来的结果
 * 是静默错误，比报错危险得多。
 */
export function checkTypeSupport(
  model: AnalysisModel,
  supported: ElementTypeRegistry,
): TypeSupportReport {
  const required = collectRequiredTypes(model)
  const missing = required.filter((type) => !supported.has(type))
  return { ok: missing.length === 0, required, missing }
}
