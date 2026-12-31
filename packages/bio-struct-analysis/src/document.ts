/**
 * 结构**文档层**契约 —— 文档是唯一真相。
 *
 * 三层数据的划分见 [ADR-0017](../../../docs/adr/0017-struct-core-and-specializations.md) §一：
 * 文档（本文件）→ 派生 → 分析模型 IR（`model.ts`）→ 求解 → 结果。
 * **结果不进本文件**：旧结果一旦存进文档，改完模型之后它仍然"看起来有效"，
 * 那是比报错危险得多的静默错误。
 *
 * 本文件只描述"文档里有什么"，不含派生规则、不含求解语义、不含界面单位换算。
 * 全部数值一律 **SI**（米 / N / Pa）；工程单位显示（如 mm）只发生在界面层。
 *
 * **本分支暂不纳入、已明确延后的字段**（数据清单标 ❌ 的项，按
 * [struct-roadmap.md](../../../docs/struct-roadmap.md) 排期）：
 *  - 构件洞口：T2 已在 IR 落 `releases`；文档层端部释放字段已随 T4 落地
 *    （见 {@link DocumentMember.releases}），构件端面相对节点的**刚臂偏移**也
 *    已随 `beta`（绕自身轴转角）一起进入本文档层（见
 *    {@link DocumentMember.offsets}）。洞口本身仍延后（T5）；
 *  - 半刚性节点：**错开坐标**的半刚性连接已可用 {@link DocumentLink} 表达
 *    （两结点线性弹簧）；同坐标的零长度半刚性节点仍无法用一个 Link 表达
 *    （派生按坐标容差合并结点），等数据清单 Q4 定案后再进文档；
 *  - 组合包络：属于结果后处理，延后到 T9（规范验算）；
 *  - 风/地震取值依据：归 T7（特化）与 T8（材料/截面库）；本文件只存施加结果；
 *  - 自由文本 `assumptions`（数据清单 §2⑨）：延后到 T9/T10。
 */

import type { Guid } from '@building-in-one/bio-core'
import type { GeoCurveShape } from '@building-in-one/bio-geo'

import type { Vector3 } from './geometry.ts'
import type { ReleaseDof } from './model.ts'

/**
 * 文档格式版本。
 *
 * 版本号只增不减：读取到不支持的版本时显式拒绝，而不是按当前结构"猜着读"。
 * 猜错的代价是字段错位后仍然能算出数——这种错误没有任何地方会报警。
 *
 * `1 → 2`：荷载从「工况直接持有 `loads` / `kind` / `gravity`」改为
 * 「荷载样式持有荷载与自重系数，工况只按系数引用样式」。
 *
 * `2 → 3`：文档增加可选的 `documentStages`（施工阶段，ADR-0022）。
 *
 * `3 → 4`：**工况即分析**（ADR-0024）。每条工况自带分析类型（{@link CaseType}）、
 * 类型专属参数（{@link CaseSpec}）与初始条件（`continuesFrom`）；模型级
 * `analysisConfig.type` / `.modal` / `.buckling` 删除；施工阶段从模型级
 * `documentStages` 改为 `staged-construction` 工况的 `spec.stages`；
 * 工况与组合改为**按名引用**（不再有实体 id）。
 *
 * **v3 → v4 不提供迁移**（用户明确要求"破坏性重构，不考虑向后兼容"）：
 * 读到旧版本直接显式拒绝，见 `validate-document.ts` 的 `format-version-unsupported`。
 * 迁移会把"我不知道这是什么"（v3 的模型级分析类型）伪装成确定的语义
 * （"全部 linear-static"），那比打不开危险得多——ADR-0024"被否方案"。
 *
 * `4 → 5`：**构件按维度命名**（ADR-0028，术语 P1）。`MEMBER_KINDS` 从 7 个行业
 * 角色（`beam/column/brace/wall/slab/foundation/truss`）收敛为 3 个几何维度
 * （`frame/surface/solid`）；`surface.behavior` 表达面的刚度行为（壳/板/膜/只导荷）；
 * 旧的 `DocumentMember.behavior`（`structural` / `load-only`）删除，`load-only`
 * 并入 `surface.behavior = 'none'`。
 *
 * `5 → 6`：**框架截面与面截面拆成两个独立集合**（P7.8 / ADR-0045）。
 * `ProjectDocument.sections` 删除，改为 {@link ProjectDocument.frameSections} 与
 * {@link ProjectDocument.surfaceSections}；旧的 `SectionDef.kind`（可选、按引用推断）
 * 随之删除——两个集合本身就是用途，编辑期就不可能把面截面挂到框架构件上。
 *
 * `6 → 7`：**结点一等实体**（ADR-0056）。构件只存 `joints` 引用；支座 / 局部轴
 * 挂到结点上（ADR-0057）。
 *
 * `7 → 8`：**材料对象 + 截面 parts 组合**（ADR-0059）。材料从构件字段提升为独立
 * `materials[]`；截面改为 `frameSections[]` / `surfaceSections[]` 的 parts 组合；
 * 构件删除 `materialId`、`sectionId` 改为字符串。**不提供 v7 → v8 迁移**：
 * 读到 v7 及更早版本直接显式拒绝（`format-version-unsupported`）。
 *
 * `9 → 10`：**工字型不等翼缘 + Link 属性库**（ADR-0099 / ADR-0100）。
 * `IShapePart` 增加必填的 `bottomFlangeWidth` / `bottomFlangeThickness`；
 * Link 构件新增 `linkPropertyId` / `linkAxes` / `linkGround`，顶层新增可选的
 * `linkProperties`。**v9 → v10 提供单向无损迁移**（`upgradeV9ToV10` /
 * `migrateDocumentToCurrent`）：v9 的 I part 没有下翼缘信息，等价于上下翼缘相同；
 * v8 及更早仍显式拒绝（`format-version-unsupported`）。
 *
 * **当前打开格式只接受 {@link FORMAT_VERSION}**。上面各段历史只解释字段为什么
 * 长这样；v9 的迁移由迁移入口显式执行，v8 及更早的自动迁移已删除。
 */
export const FORMAT_VERSION_COORDINATE = 6

export const FORMAT_VERSION = 10

/**
 * 文档格式版本（**当前唯一可打开的文件格式**）。
 *
 * v6 {@link ProjectDocument} 只是打开路径内部的坐标构造 / 只读投影形状，
 * 不是可打开的文件版本。
 */
// (v9 removed FORMAT_VERSION_V8; v10 removed the old v8-only naming from messages)

/** 普通对象守卫（外部文档 / 磁盘 JSON 运行时不可信）。 */
function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 当前符号约定版本（坐标系、局部轴、弯矩与荷载正负号）。
 *
 * **不是配置项**（ADR-0017 §八）：可配置的符号约定会让同一份模型算出
 * "看起来都正常、结论相反"的结果，计算书也就无法复现。
 * 要改就升级版本号并迁移数据。
 */
export const CONVENTIONS = 'bio/v2'

/**
 * 文档里允许出现的最小 JSON 值形状。
 *
 * 刻意自行声明而不引第三方 JSON 类型：本包必须零外部运行时依赖、能进浏览器，
 * 而 `Group.attributes` 的解释权属于特化插件，核心只需要装得下、存得住。
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }

/** 三维坐标（米）。 */
export type Point3 = readonly [number, number, number]

/**
 * 面构件的角点序列：**3（三角面）或 4（四角面）**个三维点，沿周边顺序。
 *
 * 用联合类型而不是 `readonly Point3[]`：`shell3` 只要 3 个、`shell4` 只要 4 个，
 * 长度是**契约**而不是运行时检查——类型上写不清，校验器 / 派生 / 界面就得各自
 * 记得"也可能是 5 个"，那种记忆迟早漏掉一处。
 *
 * 三角面与四角面的锚点口径是同一条公式（`points[0]=corners[0]`、
 * `points[last]=corners[2]`）：四角面的"对角角点"就是 `corners[2]`，
 * 三角面的 `corners[2]` 恰好是最后一个角点——旧四角面文档因此逐位不变。
 */
export type SurfaceCorners =
  | readonly [Point3, Point3, Point3]
  | readonly [Point3, Point3, Point3, Point3]

/** 角点个数；畸形输入返回 `undefined`（校验器据此报 `member-corners-missing`）。 */
export function surfaceCornerCount(corners: unknown): 3 | 4 | undefined {
  if (!Array.isArray(corners)) return undefined
  if (corners.length === 3) return 3
  if (corners.length === 4) return 4
  return undefined
}

/**
 * 是否是**三角面**（3 个角点）。
 *
 * 三角面派生 3 结点单元（`shell3` / `plate3` / `membrane3`，按面行为与分析类型）——
 * 把这条判断写成一处，校验器 / 派生 / 界面读同一份事实，避免"校验说 shell3、
 * 派生按 shell4"。
 */
export function isTriangleSurface(corners: unknown): boolean {
  return surfaceCornerCount(corners) === 3
}

/**
 * 三角面**允许**的面刚度行为。
 *
 * P4.2b 起 `plate` / `membrane` 也有三角版本（`plate3` / `membrane3` 与共旋版）；
 * `none`（只导荷）不派生单元，导荷按三角形形心划分 / 单向条带法，也支持三角面。
 * 张拉膜（`tension-membrane`）仍只有四角面 TL 膜，不在此列。
 */
export const TRIANGLE_SURFACE_BEHAVIORS = ['shell', 'plate', 'membrane', 'none'] as const

/**
 * 结点吸附容差（米）。
 *
 * 派生把坐标落在同一容差内的构件端点合并成同一个结点；
 * 文档校验用**同一个容差**判断"两条结点荷载是不是落在同一物理结点"。
 * 1e-6 m（1 µm）远小于工程几何尺度，又足够吸收 CAD 导出的浮点尾差，
 * 与 `DerivationRules.nodeTolerance` 的默认值一致——派生规则若改了容差，这里要同步。
 */
export const NODE_SNAP_TOLERANCE = 1e-6

/**
 * 结点合并键（逐轴量化）。
 *
 * 逐轴量化的规则：欧氏距离与逐轴量化在边界上不等价，两边若各写一份会出现
 * "校验说同一结点、派生却合并成两个"（或相反）的分裂结论。
 *
 * `bio-struct-model` 的 `derive.ts` **已改用它**（T4），全仓库只剩一个实现；
 * 跨包一致性由 `derive.test.ts` 的
 * `DEFAULT_RULES.nodeTolerance === NODE_SNAP_TOLERANCE` 断言保证。
 * 本包不 import `bio-struct-model`（契约不反向依赖实现）。
 *
 * @throws 当容差不是正数时抛出——它说明调用方配置错误，继续算会把所有点合并。
 */
export function nodeKey(point: Point3, tolerance: number = NODE_SNAP_TOLERANCE): string {
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    throw new Error(`结点合并容差必须是正数，实际 ${String(tolerance)}`)
  }
  return [point[0], point[1], point[2]]
    .map((value) => Math.round(value / tolerance))
    .join(',')
}

/**
 * 把一个坐标按 {@link nodeKey} 的同一套容差**量化到网格**（P7.4，`Group.nodeRefs`）。
 *
 * ## 为什么必须量化
 *
 * 编组的节点引用按**坐标**保存（文档层没有结点实体，见 `ProjectDocument.isolatedNodes`
 * 的技术债说明）。坐标是浮点数，同一物理结点经不同路径算出来可能是
 * `0.30000000000000004` 与 `0.3` 这种差一位尾数的值。若原样写进文档：
 *
 *  - 同一输入两次写入会得到逐位不同的 JSON，撤销记账 / 快照比较 / diff 把
 *    "等价的引用"看成改动过；
 *  - 派生结点合并用 {@link nodeKey} 的容差，而引用比较若用严格相等，就会出现
 *    "派生认为同一结点、引用却认为不是"的分裂结论（这正是 `nodeKey` 注释里
 *    说过的坑）。
 *
 * 所以写入路径先量化再比较。量化后的坐标**本身**就是文档里的规范值——读回时
 * 不需要再变换一次（幂等：对已量化的点再量化得到同一个点，因为
 * `round(round(x/δ)·δ / δ) = round(x/δ)` 在 δ 为正数且 `round(x/δ)` 为整数时成立；
 * 浮点乘法/除法的尾差由同一容差吸收）。
 *
 * -0 会被归一成 +0：JSON 把 `-0` 写成 `0`，但 JS 的 `Object.is(-0, 0)` 是假，
 * 不归一会让"读回来再写回去"看似变了。
 */
export function quantizeNodePoint(
  point: Point3,
  tolerance: number = NODE_SNAP_TOLERANCE,
): Point3 {
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    throw new Error(`结点合并容差必须是正数，实际 ${String(tolerance)}`)
  }
  const quantize = (value: number): number => {
    const stepped = Math.round(value / tolerance) * tolerance
    // `stepped === 0` 同时覆盖 +0 与 -0；`Object.is` 只在需要区分时才有意义，
    // 这里明确把 -0 归一成 0（见函数注释）。
    return stepped === 0 ? 0 : stepped
  }
  return [quantize(point[0]), quantize(point[1]), quantize(point[2])]
}

/**
 * 规范化一组节点引用（`Group.nodeRefs` 的写入路径）：量化 → 去重 → 按 (x,y,z)
 * 字典序排序。
 *
 * 排序是**坐标字典序**而不是 `nodeKey` 字符串序：字符串序按量化后的整数排序，
 * 负数与小数的字典序与几何顺序无关（`-1` 会排在 `0` 后面），界面与 diff 里
 * 看不出"从小到大"。坐标字典序让同一组引用在任何环境下只有一种数组顺序。
 *
 * 每一项都必须是 3 个有限数——把畸形项原样写进文档会让校验器只能报
 * `group-node-refs-invalid`，而写入方本可以立刻给出可操作错误。
 *
 * @throws 某一项不是 3 个有限数时抛出（消息含下标与值）。
 */
export function normalizeNodeRefs(
  points: readonly Point3[],
  tolerance: number = NODE_SNAP_TOLERANCE,
): readonly Point3[] {
  if (!Array.isArray(points)) {
    throw new Error(`节点引用必须是坐标数组（group.nodeRefs），实际 ${typeof points}。`)
  }
  const byKey = new Map<string, Point3>()
  for (const [index, point] of points.entries()) {
    if (
      !Array.isArray(point) ||
      point.length !== 3 ||
      point.some((value) => typeof value !== 'number' || !Number.isFinite(value))
    ) {
      throw new Error(
        `节点引用 nodeRefs[${index}] 不是 3 个有限数（米）；` +
          '结点按坐标引用，坐标必须能落到一个真实位置。',
      )
    }
    // 上面的形状检查已经确认是 3 个有限数；收窄成元组只为让类型层也是
    // `Point3`（`Array.isArray` 会把元组收窄成 `any[]`）。
    const tuple: Point3 = [point[0], point[1], point[2]]
    const quantized = quantizeNodePoint(tuple, tolerance)
    byKey.set(nodeKey(quantized, tolerance), quantized)
  }
  return [...byKey.values()].sort(
    (left, right) => left[0] - right[0] || left[1] - right[1] || left[2] - right[2],
  )
}

/**
 * 构件种类：**按几何维度**，不是行业角色（ADR-0028）。
 *
 *  | 值 | 中文 | 默认派生 |
 *  |---|---|---|
 *  | `frame` | 框架（一维） | `frame3d`（几何非线性下 `frame3d-corotational`，设铰时 `frame3d-plastic`） |
 *  | `surface` | 面（二维） | 按 {@link DocumentMember.surface} 的刚度行为：`shell` → `shell4`；`none` 不派生单元 |
 *  | `solid` | 体块（三维） | 4 个 `vertices` → `tet4`；8 个 → `hex8`（P5.1，ADR-0030） |
 *
 * 梁 / 柱 / 支撑 / 墙 / 板是**多高层等特化的角色**，不出现在通用 `kind` 里。
 * 种类决定派生时的离散化方式，但**不是**分析单元类型（ADR-0007）。
 *
 * 旧值（`beam/column/brace/wall/slab/foundation/truss`）**不保留任何别名**：
 * v4 文件已不再支持读取；打开路径只接受当前版本（v10）文档。
 */
export const MEMBER_KINDS = ['frame', 'surface', 'solid'] as const

export type MemberKind = (typeof MEMBER_KINDS)[number]

/**
 * 体块构件（三维）的种类集合：只有 `solid`。
 *
 * 体块与面 / 框架的最大差别不是"几个角点"而是**自由度**：实体单元每结点只有
 * 3 个平动自由度，6 自由度模型里 `rx/ry/rz` 由内核零刚度自动约束隐式固定。
 * 派生 / 校验 / 适配层都需要按这个种类分派，因此判断只写一处。
 */
export const SOLID_KINDS = ['solid'] as const

/** 运行时值是否是体块构件（外部文档的 `kind` 不受类型约束）。 */
export function isSolidKind(kind: unknown): boolean {
  return typeof kind === 'string' && (SOLID_KINDS as readonly string[]).includes(kind)
}

/**
 * 实体单元接受的**顶点个数**：4 → `tet4`，8 → `hex8`（ADR-0030 D2）。
 *
 * 不在集合里的个数是文档错误，不是"另一种实体单元"：楔形（6 结点）、
 * 二次单元（hex20 / tet10）都不在 P5.1，不能静默按四 / 八结点解释。
 */
export const SOLID_VERTEX_COUNTS = [4, 8] as const

/** 实体单元（顶点数决定的离散类型）。 */
export type SolidElementTypeId = 'tet4' | 'hex8'

/**
 * 顶点个数 → 实体单元类型 id；不是 4 / 8 时返回 `undefined`。
 *
 * 派生层用它选 `tet4` / `hex8`，文档校验用它判断"点数是否合法"——同一份映射，
 * 避免两处各写一个三元表达式而漂移成"校验说 8 点、派生按 4 点算"。
 */
export function solidElementTypeForVertexCount(count: number): SolidElementTypeId | undefined {
  if (count === 4) return 'tet4'
  if (count === 8) return 'hex8'
  return undefined
}

/**
 * 实体单元的有符号体积（m³）；顶点数不是 4 / 8 或含非有限坐标时返回 `undefined`。
 *
 * ## 为什么有符号
 *
 * 结点顺序写成反的（左手系）会让 Jacobian 为负。femrs 的装配对 `det` 取绝对值
 * （`continuum.rs` 的 `inv3` + `det.abs()`），**不会**报退化，于是负体积会算成
 * 一个看似正常、实际方向/刚度都不对的结果。文档校验必须自己判符号：
 * 体积为负 = 顺序反了；为零 = 共面 / 共线。这是 ADR-0030 D2 的硬约束。
 *
 * ## 公式
 *
 *  - `tet4`：`V = ((p2−p1)×(p3−p1))·(p4−p1)/6`（基面 1-2-3、顶点 4）；
 *  - `hex8`：`V = ∫ det J dξdηdζ`（参数域 `[-1,1]³`），用 2×2×2 Gauss 求和。
 *    三线性等参映射的 `det J` 在每个方向次数 ≤ 2，2 点 Gauss 精确。这里**不**用
 *    "沿主对角线剖成 6 个四面体"：固定剖分只对标准结点顺序给出正确符号，
 *    结点顺序一变（正是本函数要检测的情形）部分四面体会退化成零、正负相消。
 *    该积分只用于**体积 / 符号判据**，不参与单元刚度。
 */
export function solidSignedVolume(vertices: readonly Point3[]): number | undefined {
  if (vertices.length !== 4 && vertices.length !== 8) return undefined
  for (const point of vertices) {
    if (
      !Array.isArray(point) ||
      point.length !== 3 ||
      point.some((component) => typeof component !== 'number' || !Number.isFinite(component))
    ) {
      return undefined
    }
  }
  const sub = (a: Point3, b: Point3): [number, number, number] => [
    a[0] - b[0],
    a[1] - b[1],
    a[2] - b[2],
  ]
  const cross = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
  ): [number, number, number] => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
  const dot = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
  ): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const [p0, p1, p2, p3] = vertices as readonly [Point3, Point3, Point3, Point3]
  if (vertices.length === 4) {
    return dot(cross(sub(p1, p0), sub(p2, p0)), sub(p3, p0)) / 6
  }
  // hex8：2×2×2 Gauss 精确积分 det J（与内核 HEX_SIGNS 同一套参数坐标顺序）。
  const SIGNS: readonly (readonly [number, number, number])[] = [
    [-1, -1, -1],
    [1, -1, -1],
    [1, 1, -1],
    [-1, 1, -1],
    [-1, -1, 1],
    [1, -1, 1],
    [1, 1, 1],
    [-1, 1, 1],
  ]
  const GP = 1 / Math.sqrt(3)
  let volume = 0
  for (const gx of [-GP, GP]) {
    for (const gy of [-GP, GP]) {
      for (const gz of [-GP, GP]) {
        // J 行主序 [∂x/∂ξ ∂x/∂η ∂x/∂ζ; ∂y/...; ∂z/...]（与内核 Hex8::jacobian 同布局）。
        const j = [0, 0, 0, 0, 0, 0, 0, 0, 0]
        for (const [index, point] of vertices.entries()) {
          const sign = SIGNS[index]
          if (sign === undefined) continue
          const [sx, sy, sz] = sign
          const dxi = (sx * (1 + sy * gy) * (1 + sz * gz)) / 8
          const deta = (sy * (1 + sx * gx) * (1 + sz * gz)) / 8
          const dzeta = (sz * (1 + sx * gx) * (1 + sy * gy)) / 8
          if (point === undefined) continue
          j[0] = j[0]! + dxi * point[0]
          j[1] = j[1]! + deta * point[0]
          j[2] = j[2]! + dzeta * point[0]
          j[3] = j[3]! + dxi * point[1]
          j[4] = j[4]! + deta * point[1]
          j[5] = j[5]! + dzeta * point[1]
          j[6] = j[6]! + dxi * point[2]
          j[7] = j[7]! + deta * point[2]
          j[8] = j[8]! + dzeta * point[2]
        }
        const a = j[0]!
        const b = j[1]!
        const c = j[2]!
        const d = j[3]!
        const e = j[4]!
        const f = j[5]!
        const g = j[6]!
        const h = j[7]!
        const k = j[8]!
        volume += a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g)
      }
    }
  }
  return volume
}

/**
 * 实体几何退化判据：`undefined` = 可用，`'degenerate'` = 零/近零体积，
 * `'inverted'` = 负体积（结点顺序反了）。
 *
 * 容差取"顶点最大间距³ × 1e-12"：完全共面的浮点坐标算出的体积通常不是精确 0，
 * 而是 ~1e-17 量级的残差；用相对容差才不会把"共面"误判成"合法薄片"。
 * 工程上厚度小于最大尺寸 1e-12 的单元没有意义（远低于双精度可分辨的刚度）。
 */
export function solidVolumeIssue(
  vertices: readonly Point3[],
): 'degenerate' | 'inverted' | undefined {
  const volume = solidSignedVolume(vertices)
  if (volume === undefined) return undefined
  let scale = 0
  for (let i = 0; i < vertices.length; i += 1) {
    for (let j = i + 1; j < vertices.length; j += 1) {
      const a = vertices[i]
      const b = vertices[j]
      if (a === undefined || b === undefined) continue
      const distance = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
      if (Number.isFinite(distance) && distance > scale) scale = distance
    }
  }
  if (!Number.isFinite(volume) || scale === 0) return 'degenerate'
  const tolerance = 1e-12 * scale ** 3
  if (Math.abs(volume) <= tolerance) return 'degenerate'
  return volume < 0 ? 'inverted' : undefined
}

/**
 * 构件端部锚点（`i` / `j`）使用的控制点。
 *
 * ## 体块的 `points` 可以省略
 *
 * 面和框架的 `points` 是**几何来源**；体块的几何来源是 {@link DocumentMember.vertices}，
 * `points` 只是"构件端点"这类文档层锚点（支座 / 结点荷载，ADR-0017 §七）。
 * 因此体块缺省时取 `[vertices[0], vertices[last]]`：与面 `points[0]=corners[0]`、
 * `points[last]=corners[2]` 同一口径——锚点必须落在**真实存在的单元结点**上。
 *
 * 显式给出时仍以 `points` 为准（合法性由校验器 / 派生层核对是否与
 * `vertices[0]` / `vertices[last]` 重合）。
 *
 * 返回 `undefined` = 没有可用锚点（调用方负责报错，本函数不裁决）。
 */
export function memberAnchorPoints(member: {
  readonly kind?: unknown
  readonly points?: unknown
  readonly vertices?: unknown
}): readonly Point3[] | undefined {
  if (Array.isArray(member.points) && member.points.length > 0) {
    return member.points as readonly Point3[]
  }
  if (!isSolidKind(member.kind)) return undefined
  const vertices: unknown = member.vertices
  if (!Array.isArray(vertices) || vertices.length === 0) return undefined
  const asPoint = (value: unknown): Point3 | undefined => {
    if (!Array.isArray(value) || value.length !== 3) return undefined
    const [x, y, z] = value
    if (
      typeof x !== 'number' ||
      !Number.isFinite(x) ||
      typeof y !== 'number' ||
      !Number.isFinite(y) ||
      typeof z !== 'number' ||
      !Number.isFinite(z)
    ) {
      return undefined
    }
    return [x, y, z]
  }
  const first = asPoint(vertices[0])
  const last = asPoint(vertices[vertices.length - 1])
  if (first === undefined || last === undefined) return undefined
  return [first, last]
}

/**
 * 一个坐标落在**哪类构件**的锚点上（刚性连接默认掩码 / 转动提示的判据）。
 *
 * - `solid`：体块的**任一顶点**（或 `points` 回退锚点）；
 * - `frame`：框架的 `points` 首末点；
 * - `surface`：面的角点 / 锚点；
 * - `unknown`：不落在任何构件上（是否合法由调用方判：刚性连接端点必须在
 *   已派生结点上；孤立结点 / Link 端点由调用方再补自己的判据）。
 *
 * 同一坐标可能属于多个构件（共结点）：`solid` 优先级最高——它决定刚性连接
 * 默认只绑平动（实体没有转动刚度），宁可比实际更保守，不能反过来。
 *
 * 与派生层"坐标 → 派生结点"用同一套 {@link nodeKey} 容差：两层各写一个
 * 几何相等判断，迟早会出现"文档说是实体、派生落到框架结点"的分裂。
 */
export type MemberAnchorKind = 'solid' | 'frame' | 'surface' | 'unknown'

export function memberAnchorKindAt(
  point: Point3,
  members: readonly DocumentMember[],
  tolerance: number = NODE_SNAP_TOLERANCE,
): MemberAnchorKind {
  const key = nodeKey(point, tolerance)
  let result: MemberAnchorKind = 'unknown'
  for (const member of members) {
    const vertices: unknown = member.vertices
    if (isSolidKind(member.kind) && Array.isArray(vertices)) {
      for (const vertex of vertices) {
        if (
          Array.isArray(vertex) &&
          vertex.length === 3 &&
          vertex.every((component) => typeof component === 'number' && Number.isFinite(component))
        ) {
          // 断言安全：上面逐项确认了 3 个有限数，形状就是 Point3。
          if (nodeKey(vertex as unknown as Point3, tolerance) === key) return 'solid'
        }
      }
    }
    const anchors = memberAnchorPoints(member)
    if (anchors !== undefined) {
      for (const anchor of anchors) {
        if (nodeKey(anchor, tolerance) !== key) continue
        const kind: MemberAnchorKind = isSolidKind(member.kind)
          ? 'solid'
          : isFrameKind(member.kind)
            ? 'frame'
            : 'surface'
        if (kind === 'solid') return 'solid'
        result = kind
      }
    }
    const corners: unknown = member.corners
    if (Array.isArray(corners)) {
      for (const corner of corners) {
        if (
          Array.isArray(corner) &&
          corner.length === 3 &&
          corner.every((component) => typeof component === 'number' && Number.isFinite(component))
        ) {
          if (nodeKey(corner as unknown as Point3, tolerance) === key) result = 'surface'
        }
      }
    }
  }
  return result
}

/**
 * 面构件的**刚度行为**；缺省 `shell`。
 *
 *  - `shell`：壳单元（Q4 膜 + MITC4 板弯曲），派生 `shell4`；
 *  - `plate`：只要板弯曲、不要膜刚度 —— **P1 fail-closed**
 *    （`surface-behavior-plate-not-implemented`，等内核接通）；
 *  - `membrane`：只要膜、不要弯曲 —— **P1 fail-closed**
 *    （`surface-behavior-membrane-not-implemented`，等定向膜单元）；
 *  - `tension-membrane`：**张拉膜（只拉 + 预张力 + 几何非线性）**，派生
 *    `tension-membrane4`（P4-B）。与 `membrane` 的区别：
 *    1. **只拉**：拉为正、受压方向按元素级主动集判松弛（`f_int = 0`，不产生压力）；
 *    2. **预张力**：面截面的 `prestrainX` / `prestrainY`（面内无应力应变，负值 =
 *       预张）给平膜提供横向刚度（几何刚度），因此张拉膜可以承受风压 / 自重；
 *    3. **只有非线性静力**：线性 / 模态 / 屈曲 / P-Δ / 时程 / 弧长都显式拒绝
 *       （`tension-membrane-requires-nonlinear`），不静默按线弹膜算；
 *    4. **元素级松弛，不是褶皱（wrinkle）模型**：拉压混合时受压方向不会被单独
 *       卸掉（真实膜会起皱），结果里以 `slack` 标记 + 报告说明。
 *  - `none`：**不派生任何单元**（不贡献刚度 / 质量），只把面荷载按导荷规则
 *    传到周边框架与节点上。对标 SAP2000 的 `Area property = None` 与
 *    3D3S 的"导荷载虚面"。导荷结果必须成立：导荷路径不成立时派生显式失败，
 *    不会静默丢荷载。
 *
 * `none` 取代了 v4 的 `DocumentMember.behavior: 'load-only'`（字段已删除）。
 * `plate` / `membrane` / `tension-membrane` / `shell` 描述的是**单元刚度构成**，
 * 不是结构角色，属于通用层合法词汇。
 */
export const SURFACE_BEHAVIORS = ['shell', 'plate', 'membrane', 'tension-membrane', 'none'] as const

export type SurfaceBehavior = (typeof SURFACE_BEHAVIORS)[number]

/**
 * **张拉膜**行为（只拉 + 预张力 + 几何非线性，P4-B）。
 *
 * 单独导出而不是让各处写字符串字面量：派生、校验、结果、UI 四处都按它判断
 * "这个面是不是张拉膜"，一处拼错就会让"用户以为选了张拉膜、实际按 shell 算"。
 */
export const TENSION_MEMBRANE_SURFACE_BEHAVIOR = 'tension-membrane' as const

/** 运行时值是否**张拉膜**行为（`surface.behavior === 'tension-membrane'`）。 */
export function isTensionMembraneSurfaceBehavior(value: unknown): boolean {
  return value === TENSION_MEMBRANE_SURFACE_BEHAVIOR
}

/** 面构件没有显式声明行为时的缺省值（不写进文档）。 */
export const DEFAULT_SURFACE_BEHAVIOR: SurfaceBehavior = 'shell'

/** 运行时值是否是已登记的面刚度行为（外部文档的 `surface.behavior` 不受类型约束）。 */
export function isSurfaceBehavior(value: unknown): value is SurfaceBehavior {
  return typeof value === 'string' && (SURFACE_BEHAVIORS as readonly string[]).includes(value)
}

/**
 * 面的刚度行为（缺省 `shell`）。
 *
 * 对非 `surface` 构件也返回 `shell`——调用方应当先用 {@link isSurfaceKind}
 * 判断它是不是面；这里不做"非面就抛错"，因为文档校验器要检查畸形文档、
 * 派生层要给出可操作错误，都不该被一个取值函数抛异常打断。
 */
export function surfaceBehaviorOf(member: {
  readonly kind: unknown
  readonly surface?: unknown
}): SurfaceBehavior {
  const raw: unknown = member.surface
  if (isRecordValue(raw)) {
    const behavior: unknown = raw['behavior']
    if (isSurfaceBehavior(behavior)) return behavior
  }
  return DEFAULT_SURFACE_BEHAVIOR
}

/**
 * 需要 **3 / 4 个角点与面刚度**的构件种类：只有 `surface`。
 *
 * 默认派生规则把 `surface`（`behavior: shell`）离散成 `shell4` / `shell3`；
 * `behavior: none` 不派生单元，但导荷同样要靠 3 / 4 个角点定义边。这也是唯一一处
 * "种类 → 需要角点"的判定，派生层与文档校验器共用，避免两处各写一份而漂移。
 */
export const SURFACE_KINDS = ['surface'] as const

/** 运行时值是否是面构件（外部文档的 `kind` 不受类型约束）。 */
export function isSurfaceKind(kind: unknown): boolean {
  return typeof kind === 'string' && (SURFACE_KINDS as readonly string[]).includes(kind)
}

/**
 * 能落到**杆系单元**的构件种类：只有 `frame`。
 *
 * **所有** frame 构件都可以写端部释放（"只受轴力"由两端释放 `ry`+`rz` 表达，
 * 不再需要支撑/桁架这种角色）。面 / 体块没有"构件端部"这种语义。
 */
export const FRAME_KINDS = ['frame'] as const

/** 运行时值是否是杆系构件（端部释放的适用范围）。 */
export function isFrameKind(kind: unknown): boolean {
  return typeof kind === 'string' && (FRAME_KINDS as readonly string[]).includes(kind)
}

/**
 * **索构件**的种类集合：只有 `cable`。
 *
 * 索与框架构件都是**两结点一维构件**，但力学语义不同：
 *  - 索只受拉；松弛后轴力为零，且带几何非线性（张力刚化），
 *    只能在 `nonlinear-static` 路径求解（P4-A）；
 *  - 索没有 I / J / 释放 / 刚臂 / 变截面 / 塑性铰这些框架专属属性；
 *  - 索的截面是独立的 `CableSection`（材料 + 面积），不是 `FrameSection`。
 *
 * 这些判定只写一处：校验器、派生、界面都从这里取，避免"某个入口把它当成了
 * 只受轴力的框架"。
 */
export const CABLE_KINDS = ['cable'] as const

/** 运行时值是否是索构件（外部文档的 `kind` 不受类型约束）。 */
export function isCableKind(kind: unknown): boolean {
  return typeof kind === 'string' && (CABLE_KINDS as readonly string[]).includes(kind)
}

/**
 * 面构件截面在 `SurfaceSectionDef.params` 里表示**面厚度**的键（米）。
 *
 * 为什么单列一个参数键而不是复用形状尺寸：面的厚度与"截面 b/h"不是同一件事，
 * 按 `rect` 的较小尺寸猜厚度会隐含"面是矩形、且薄的边就是厚度"的假设
 * （见 `derive.ts` 的 `shellThickness`）。约定是**显式**的：
 * 面构件引用的截面必须有 `params.thickness`，缺了就报错，不猜。
 *
 * **`surface.behavior = 'none'` 的面不需要这个键**：它不派生单元，没有厚度
 * 可言，它的面荷载按导荷规则换算成周边框架的线荷载。
 * `plate` / `membrane` 将来接通后同样需要厚度。
 */
export const SHELL_THICKNESS_PARAM = 'thickness'

/**
 * 变截面构件的桩号插值方式。
 *
 *  - `linear`：桩号之间**线性插值**截面参数（真实变截面，SAP2000 nonprismatic 的
 *    `Linear` / MIDAS 变截面组的常见用法）；
 *  - `stepped`：取**下侧桩号**的截面（阶梯柱 / 分段变截面），桩号之间截面不变。
 *
 * `kind` 只决定"相邻桩号之间怎么取截面"，不决定细分策略：细分的份数由
 * {@link DocumentMember.taperSegments} 决定，两种插值方式都要细分——这样两种
 * 插值方式的离散方式一致，收敛性可以直接对比。
 */
export const TAPER_KINDS = ['linear', 'stepped'] as const

export type TaperKind = (typeof TAPER_KINDS)[number]

/** 运行时值是否是已登记的变截面插值方式（外部文档的 `kind` 不受类型约束）。 */
export function isTaperKind(value: unknown): value is TaperKind {
  return typeof value === 'string' && (TAPER_KINDS as readonly string[]).includes(value)
}

/** 变截面构件每两个桩号之间的缺省细分份数。 */
export const TAPER_DEFAULT_SEGMENTS = 4

/** `taperSegments` 的最小值。 */
export const TAPER_MIN_SEGMENTS = 1

/**
 * `taperSegments` 的最大值（**每两个桩号之间**的细分份数）。
 *
 * 它单独**不能**限制总段数：总段数 =（桩号数 − 1）× `taperSegments`，
 * 只限份数时桩号数一多，总段数照样可以到任意大（桩号数本身无上限）。
 * 因此保护性上限拆成三条（都只是保护性上限，不是物理限制）：
 *
 *  - {@link TAPER_STATION_MAX}：桩号数上限；
 *  - {@link TAPER_MAX_SEGMENTS}：每两个桩号之间的份数上限（本常量）；
 *  - {@link TAPER_TOTAL_SEGMENTS_MAX}：单构件总段数上限。
 *
 * 目的是防止一份手改 / 生成错误的文档把单元数与自由度推到内存问题级别，
 * 让"能不能算"退化成资源问题而不是收敛问题。需要更细的离散时，应增加桩号
 * （用桩号表达"哪里要细"），而不是无限拉高份数。
 */
export const TAPER_MAX_SEGMENTS = 64

/**
 * 变截面构件**桩号数**的上限。
 *
 * 与 {@link TAPER_MAX_SEGMENTS} 一起决定总段数上界；只限份数不限桩号数时，
 * "64 上限"可以被"很多桩号 × 64 份"绕过。
 */
export const TAPER_STATION_MAX = 64

/**
 * 单根变截面构件**总段数**的上限（= 结点数 − 1）。
 *
 * 总段数 =（桩号数 − 1）× 每两桩号之间的份数（缺省
 * {@link TAPER_DEFAULT_SEGMENTS}）。两条分项上限的乘积（64 × 64 = 4096）
 * 本身仍可能让一根构件产出数千个单元，所以总段数单独再设一道 256 的上限。
 */
export const TAPER_TOTAL_SEGMENTS_MAX = 256

/** 构件级细分段数 `segments` 的最小值（1 = 不细分，与省略等价）。 */
export const MEMBER_SEGMENTS_MIN = 1

/**
 * 构件级细分段数 `segments` 的最大值。
 *
 * 它是**保护性上限**而不是物理限制：每多一段就多一个结点、一个 `frame3d`
 * 单元与 6 个自由度。100k 构件若都取 64 段会得到 640 万个单元——那已经不是
 * "算得慢"，而是内存与自由度规模问题。需要更细的离散时应在该处拆成多根
 * 构件，或只对局部几根构件做细分。
 *
 * 与变截面的 {@link TAPER_TOTAL_SEGMENTS_MAX}（256）不同：构件级 `segments`
 * 是"一根常截面构件切成 N 段"的唯一倍率，没有叠加项，所以单值上限就是总段数。
 */
export const MEMBER_SEGMENTS_MAX = 64

/**
 * 变截面的一个桩号：沿杆长某个归一化位置上的截面。
 *
 * 位置用**归一化参数** `at ∈ [0, 1]`（0 = i 端，1 = j 端），而不是"距 i 端的米数"：
 * 构件长度是几何量、会随控制点改动而变；归一化桩号在"改长度"时保持相对位置，
 * 这正是设计者表达"根部 600、端部 300"的方式。
 */
export interface TaperStation {
  /** 沿杆长的归一化位置，0 = i 端，1 = j 端。 */
  readonly at: number
  /** 该位置处的截面定义 id（必须指向文档中存在的框架截面定义 `FrameSectionDef`）。 */
  readonly sectionId: number
}

/**
 * 构件的变截面定义（nonprismatic member）。
 *
 * ## 为什么放在文档层、而不是派生规则里
 *
 * 变截面是**设计意图**（这根梁根部 600、跨中 400），不是离散化策略；派生规则
 * 只决定"怎么把它切成单元"。把它放进文档，才能被保存、被计算书引用、被
 * `inputHash` 覆盖（改桩号必须让旧结果过期）。
 *
 * ## 与 `sectionId` 的关系
 *
 * `taper` 与构件的 `sectionId` **互斥**：同时给出时以 `taper` 为准，
 * `sectionId` 被忽略——文档校验器报 warning 提醒用户删掉那个不生效的引用。
 * 一个构件若只有 `taper` 没有 `sectionId`，是完全合法的（它的截面来自桩号）。
 *
 * ## 只对框架有意义
 *
 * 面派生为 `shell4` 或只导荷，不存在"沿杆长变截面"；体块在 P1 是 fail-closed
 * 占位。对其它构件种类写 `taper` 会被校验器报 error，派生层也会显式拒绝——
 * 静默忽略会让用户以为变截面已经生效，实际用的是常截面。
 */
export interface MemberTaper {
  /** linear：桩号之间线性插值；stepped：取下侧桩号的截面。 */
  readonly kind: 'linear' | 'stepped'
  /**
   * 至少 2 个桩号，按 `at` **严格升序**，必须包含 `at=0` 与 `at=1`。
   *
   * 为什么必须含两端：不含 `at=0` / `at=1` 时，i / j 端的截面只能靠外推或
   * "取最近桩号"决定，两种都合理、但都不该由程序悄悄替用户选——那会让一根
   * 端部截面靠猜的梁看起来完全正常。显式写出两端桩号即可，没有额外成本。
   *
   * 为什么严格升序（不含重复 `at`）：同一位置两个截面是不确定的（取哪个？），
   * 而"取后一个"这类规则一旦写进派生，用户就再也无法从文档看出实际用了哪个。
   */
  readonly stations: readonly TaperStation[]
}

/**
 * 面构件的刚度行为（嵌套在 {@link DocumentMember.surface} 上）。
 *
 * 只有 `kind === 'surface'` 的构件允许出现；缺省等价于 `{ behavior: 'shell' }`
 * （不写进文档，避免"显式抄缺省值"与"省略"派生出不同 JSON）。
 */
export interface DocumentMemberSurface {
  /** 刚度行为；缺省 `shell`。见 {@link SURFACE_BEHAVIORS}。 */
  readonly behavior?: SurfaceBehavior
}

/**
 * 文档层的构件。
 *
 * 字段与 `bio-struct-model` 的 `StructMember` 同形，但这里必须独立声明：
 * 契约包只能依赖 `@building-in-one/bio-core`，不能反向依赖实现包。
 * **合并后 `bio-struct-model` 的 `StructMember` 应废弃、改用本类型**——
 * 否则将来一定会出现两份构件定义，改一处漏一处。
 *
 * `sectionId` / `materialId` 是**定义引用**而非字面量（ADR-0017 §六）：
 * 改一处截面定义、相关构件一起变；验算与配筋需要的截面属性
 * （`W`、剪切面积等）也只能挂在定义上，字面量无处安放。
 */
export interface DocumentMember {
  /** 构件编号，文档内（同一类实体中）唯一，删除不复用。 */
  readonly id: number
  /** 几何维度：框架（一维）/ 面（二维）/ 体块（三维）；见 {@link MEMBER_KINDS}。 */
  readonly kind: MemberKind
  readonly name?: string
  /**
   * 控制点（米）。
   *
   * 框架（`frame`）：**恰好两个**端点（`frame3d` 的 i / j 结点）。
   * 面（`surface`）：两个**对角角点**——`points[0]` 必须与 `corners[0]` 重合、
   * `points[last]` 必须与 `corners[2]` 重合（结点合并容差内）。
   * 面的四个结点来自 {@link corners}，`points` 只为"构件端点"这类文档层锚点
   * （支座 / 结点荷载，ADR-0017 §七）保留可引用的身份，并保证这些锚点落在
   * **真实存在的面结点**上，而不是悬空坐标。
   * 体块（`solid`）：**可省略**。体块的几何来源是 {@link vertices}；省略时
   * 端部锚点自动取 `[vertices[0], vertices[last]]`（见
   * {@link memberAnchorPoints}）。显式给出时必须是**恰好两个**点，且与这两个
   * 顶点在结点合并容差内重合——否则支座 / 结点荷载会锚到不存在的结点上，
   * 文档校验报 `member-points-vertices-mismatch`。
   */
  readonly points: readonly Point3[]
  /**
   * 面构件的**角点**（米，沿周边顺序，不重复首点）：**3 个或 4 个**。
   *
   *  - 4 个 → 四角面，派生 `shell4` / `plate4` / `membrane4`（P4.1 起）；
   *  - 3 个 → **三角面**，派生 `shell3`（ADR-0038）。
   *
   * ## 为什么是显式角点（而不是两个角点 + 宽度方向）
   *
   * 面单元需要 3 / 4 个结点，而构件的 `points` 契约只有两个角点。备选方案是用
   * "两个角点 + 一个宽度方向 / 宽度值"推出其余点——那会**隐含矩形假设**，
   * 并且把"宽度方向"变成一个新的文档字段；一旦面不是矩形（梯形面、
   * 缺口处的小面、图纸三角化出来的三角面），推出来的角点是错的，而且没有
   * 任何地方会报错。所以这里选**显式角点**：几何由用户（或图纸提取）给出，
   * 派生不做猜测。
   *
   * ## 锚点口径（`points`）
   *
   * `points[0] = corners[0]`、`points[last] = corners[2]`（结点容差内）。
   * 对四角面 `corners[2]` 就是**对角角点**（P1 起的既有口径，旧文档逐位不变）；
   * 对三角面 `corners[2]` 恰好是最后一个角点。两者是同一条公式——不新增"三角面
   * 锚点规则"，否则同一种几何在界面锚定与单元结点上会出现两套身份。
   *
   * ## 顺序与几何要求
   *
   *  - 顺序沿多边形周边。正反（逆时针/顺时针）都接受：
   *    内核按对角线叉积 / Newell 法向定局部系，方向只影响局部 z 的正负，
   *    不影响刚度；
   *  - 角点必须两两不同、面积非零、四边形不自交（共线 / 自交会被内核当退化
   *    单元或给出不可解释的 Jacobian；文档校验提前报
   *    `member-corners-duplicate` / `member-corners-degenerate` /
   *    `member-corners-self-intersecting`）；
   *  - **共面**按单位法向方向余弦 `|e1·e3|` 判（与 femrs `shell4.rs` 同式）：
   *    建模 5e-10、派生 / 求解 1e-9（`surface-quality.ts` 单一来源）。完整壳
   *    允许翘曲（内核把结点投影到自己的局部平面，是近似），文档校验在超 1e-9 时
   *    给 `member-corners-non-planar` warning；**纯板 / 纯膜**超 1e-9 是 error
   *    （它们不投影，派生 / 内核都会拒绝）。三角面三点自然共面，没有这条检查。
   *
   * ## 三角面的行为
   *
   * 三角面派生 3 结点单元：`shell` → `shell3`、`plate` → `plate3`、`membrane` →
   * `membrane3`（分析类型是非线性静力 / 弧长时板 / 膜派共旋三角版）；`none`
   * （只导荷）不派生单元，按三角形形心划分 / 单向条带把面荷载传给周边框架或角点。
   * 张拉膜只支持四角面，三角面仍拒绝。
   *
   * 非面构件**忽略**本字段（校验器报 `member-corners-ignored` warning）：
   * 让一根框架带着无关的角点静默通过，等于给"它可能是面"留下歧义。
   */
  readonly corners?: SurfaceCorners
  /**
   * 体块（`solid`）的**顶点**（米）：4 个 → `tet4`，8 个 → `hex8`（ADR-0030 D2）。
   *
   * ## 顺序就是内核结点顺序（不是"任意点集"）
   *
   * - `hex8`：底面 `1-2-3-4` **自外法向看逆时针**，顶面 `5-6-7-8` 与底面同名
   *   结点沿厚度方向一一对应（5 在 1 正上方、6 在 2 正上方……），底面在前、
   *   顶面在后；
   * - `tet4`：基面 `1-2-3` **自顶点 4 看逆时针**（基面外法向背离顶点 4），
   *   顶点 4 与基面构成右手四面体。
   *
   * 顺序反了会得到**负体积**：femrs 的装配对 Jacobian 取绝对值、不会报错，
   * 结果却不可解释。文档校验提前报 `member-vertices-degenerate` 并提示按
   * 右手法则重排，派生层也会再挡一次。
   *
   * ## 几何要求
   *
   * - 顶点必须两两不同（结点合并容差内重合会被合并成同一结点、单元退化）；
   * - 体积非零（4 点共面 / 8 点共线都不可用）；
   * - 三个平动方向都在全局坐标系：体块的**朝向由顶点顺序表达**，没有 `beta` /
   *   `offsets` / `corners` 这些面 / 框架字段。
   *
   * ## 哪些构件可以写
   *
   * - `solid`：**必须**写（4 或 8 点）；缺了报 `member-vertices-required`；
   * - 非 `solid`：忽略并报 `member-vertices-ignored` warning（与 `corners` 同口径），
   *   静默带着一组不会被使用的顶点会让用户以为体块已经生效。
   *
   * > 不做自动网格剖分：几何由用户 / 图纸给出，派生不猜。楔形（6 结点）、
   * > 二次单元（hex20 / tet10）都不在 P5.1，不能按 4/8 点静默解释。
   */
  readonly vertices?: readonly Point3[]
  /**
   * 面的**刚度行为**；缺省 `shell`。
   *
   * - `shell`：派生 `shell4`，面荷载由壳承担；
   * - `plate` / `membrane`：P1 fail-closed（等内核接通纯板 / 定向膜单元）；
   * - `none`：**不派生任何单元**（不参与刚度），面荷载按导荷规则换算成周边
   *   `frame` 上的线荷载——即"只导荷的面 / 虚面"。
   *
   * ## 为什么需要这个字段
   *
   * 楼面导荷是建筑结构设计的关键能力（恒载 / 活载从楼面传到框架）。如果面既派生
   * `shell4` 又把面荷载换算成框架线荷载，同一份荷载会被算两次；所以两种用法必须
   * **互斥且显式**。`none` 表达"这个面不参与刚度，只做荷载传递"，
   * 对标 SAP2000 的 `Area property = None` 与 3D3S 的"导荷载虚面"。
   *
   * ## 约束
   *
   * - **只允许出现在 `kind === 'surface'` 上**：框架 / 体块写了会被文档校验报
   *   `member-surface-behavior-not-applicable`（error），派生也会显式失败；
   * - `none` 需要 3 / 4 个角点 {@link corners} 来定义边（导荷必须知道每条边在
   *   哪里），但**不要求**截面 `params.thickness`：它不派生单元，不需要厚度；
   * - 导荷支持平面凸三角 / 四角面（矩形、非矩形、三角形均可）；非凸 / 翘曲
   *   仍有各自约束，会在派生阶段显式失败，不套错的面积公式；
   * - 导荷路径不成立（边上没有框架、覆盖不连续、斜边不受支持等）时派生显式
   *   失败，**不静默丢荷载**。
   *
   * ## 与自重
   *
   * `none` 不派生单元，因此求解器不会自动施加它的**自重**（没有 `density`
   * 进入 IR）。若需要把面自重计入，请在荷载样式里以显式面荷载给出。
   *
   * ## 命名冲突
   *
   * v4 的 `DocumentMember.behavior`（`structural` / `load-only`）已删除，
   * 面的刚度行为收进本对象。之所以用嵌套对象而不是扁平 `behavior`：
   * 同一字段不能同时表示"壳/板/膜"与"是否参与刚度"，而 `surface.behavior`
   * 让"这个字段只对面有意义"在类型上可见。
   */
  readonly surface?: DocumentMemberSurface
  /** 截面定义 id；缺省表示尚未指定，派生时按默认截面处理。 */
  readonly sectionId?: number
  /** 材料定义 id；缺省表示尚未指定。 */
  readonly materialId?: number
  /**
   * 该构件所属的**通用编组**（`Group.membership === 'explicit'`）id 列表（ADR-0035）。
   *
   * ## 为什么成员挂在构件上，而不是 `Group.memberIds`
   *
   * 这是**单一真相源**：成员关系只有一份。删构件时不会在组里留下悬空 id；
   * 删除组时由 store 在同一条命令里把所有构件的该组去掉（校验再兜底报悬空）。
   * 反过来用 `Group.memberIds` 就得在两条路径（删构件 / 删组）上都维护一份
   * 镜像，任何一处漏改都会让"组里有几根"与"构件属于哪个组"永久分叉。
   *
   * ## 规范化
   *
   * 写入时（store 命令）必须是**去重、升序**的正整数数组；空数组合并成省略
   * 字段（不写 `groupIds: []`，否则同一模型有两种逐位不同的 JSON）。校验器
   * 对不满足的输入报 `member-group-ids-*`，而不是替调用方排序。
   *
   * 省略 = 不属于任何通用编组（旧文档逐位不变）。
   */
  readonly groupIds?: readonly number[]
  /**
   * 变截面定义（nonprismatic）；省略 = 常截面。
   *
   * 给出时 `sectionId` 被忽略（校验器报 warning）。派生层按
   * {@link taperSegments} 把杆件切成若干**常截面** `frame3d` 单元，每段取段
   * 中点处的截面——这是"派生细分 + 阶梯化截面"方案：自重（体积）、端力、应力、
   * 模态质量都由常截面单元自动算对，且将来有了常截面塑性单元即可免费获得
   * 材料非线性（原生变截面单元在集中塑性铰前提下走不通）。
   *
   * 只对 `frame` 有意义；派生层与校验器都会显式拒绝其它种类。
   */
  readonly taper?: MemberTaper
  /**
   * 变截面构件**每两个桩号之间**的细分份数；缺省
   * {@link TAPER_DEFAULT_SEGMENTS}（4）。
   *
   * 总段数 = (桩号数 − 1) × taperSegments。必须同时给出 `taper` 才有意义：
   * 没有变截面定义时这个字段不参与任何计算（校验器报 warning 提醒）。
   * 取值范围是 `[TAPER_MIN_SEGMENTS, TAPER_MAX_SEGMENTS]` 的整数。
   *
   * ## 为什么需要用户控制
   *
   * 阶梯化截面的刚度误差随份数单调收敛，但收敛速度取决于截面变化的剧烈程度：
   * 一根根部 800、端部 300 的柱，4 份误差约 1%，16 份约 0.05%。份数写进文档
   * 而不是由派生层按"看起来差不多"自动定，是为了让"这个结果用了多细的离散"
   * 可追溯、可复算——也是收敛性验收（2/4/8/16 份对参照解）能成立的前提。
   */
  readonly taperSegments?: number
  /**
   * 构件级**细分段数**：沿杆长等分成 N 段、每段一个常截面 `frame3d` 单元。
   *
   * 缺省 / `1` = 不细分（与没有这个字段逐位等价；写出时会规范化删除）。
   * 合法值：`[MEMBER_SEGMENTS_MIN, MEMBER_SEGMENTS_MAX]` 内的整数，即 1–64。
   *
   * ## 为什么是构件级，而不是模型级
   *
   * 需要细分的是**个别**构件（中间集中荷载、需要看跨内挠度、与其它构件
   * 连接点不在端部），而不是整模型。模型级 `segmentsPerMember` 已在 v5 删除：
   * 它强迫 100k 根构件一起放大几十倍，却无法只细分一根梁。本字段让
   * "哪根构件切几段"成为可保存、可复算的设计意图。
   *
   * ## 派生语义
   *
   *  - 沿杆长等分，**建中间结点**（结点容差内复用已有结点；段长必须大于
   *    结点容差，否则派生显式失败）；
   *  - 每段一个 `frame3d`（非线性 / 弧长分析同样按段数派生共旋单元）；
   *  - 端部释放与刚臂偏移只落**首段 i 端 / 末段 j 端**，中间段刚接、无偏心
   *    （释放与偏心是构件端语义，不是每段各来一份）；
   *  - 自重、分布荷载、质量按段分配（一根构件 N 个单元，`memberToElements`
   *    一对多）。
   *
   * ## 与其它多段机制的关系（本期边界，fail-closed）
   *
   * `taper`（变截面按桩号细分）和**双向板虚面导荷切分**（按 45° 屈服线折点
   * 把梁切 2–3 段）都已经自带分段。本期**不支持**再叠加 `segments`：
   * 同时出现时文档校验报 error、派生也显式失败，而不是把段数相乘 /
   * 把用户设置的段数静默丢掉。请只保留一种分段方式。
   *
   * ## 只允许 frame
   *
   * 面（shell4 / 只导荷）与体块没有"沿杆长"的语义；写了会被文档校验报
   * error，派生也会失败。
   */
  readonly segments?: number
  /**
   * 绕构件**自身轴**的转角（弧度，右手定则，正方向 `i → j`）。
   *
   * 与截面的 {@link FrameSectionDef.principalAngle} **相加**：后者是截面主轴相对
   * 轮廓轴的转角（截面自身的几何属性），`beta` 是把截面装到构件上时的额外
   * 转动。派生把两者合成为 `props.sectionAngle`（可追溯的总转角），并由此
   * 算出局部 `Iy/Iz/Iyz`（惯性积）——非零 `Iyz` 让两个弯曲平面耦合。
   *
   * 缺省 0（= 截面方向由 {@link FrameSectionDef} 与构件几何决定）。
   *
   * ## 为什么必须进文档
   *
   * 截面绕自身轴转 90°（把 H 形钢"立起来"、把槽钢口朝上）是**设计意图**，
   * 会改变强轴方向；不写进文档就只能靠界面状态记住它，重开文档后结果会变。
   * 它同样进 `inputHash`（哈希用规范化序列化，自动覆盖）。
   *
   * ## 约束
   *
   * - 只对框架（`frame`）有意义；面请用 `corners` 的角点顺序表达朝向
   *   （校验器对非 frame 报错）；
   * - `beta ≠ 0` 与几何非线性（`nonlinear-static`）**不兼容**：共旋单元没有
   *   惯性积耦合，派生出的 `Iyz ≠ 0` 会被内核报 `NOT_IMPLEMENTED`。校验器在
   *   派生前就拦住，而不是等求解时失败。
   */
  readonly beta?: number
  /**
   * 构件**端面相对节点的刚臂偏移**（米，**全局坐标**）。
   *
   * 与 femrs 的 `offI/offJ` 同口径：构件端面位于 `节点坐标 + 偏移`，
   * 刚度按 `K_node = Aᵀ·K_member·A` 装配（刚臂是刚体，内部不输出内力）。
   * 缺省（或该端省略）= 控制点即端面。
   *
   * ## 为什么用全局坐标
   *
   * 局部系随几何转动；若偏移按局部坐标解释，改变截面朝向 / 杆件方位时偏移会
   * "跟着转"，同样的输入描述的是不同的构件。`offsets.i = [e, 0, 0]` 永远是
   * 全局 `+x` 方向。
   *
   * ## 约束
   *
   * - 只对框架有意义；面 / 体块没有"端面"（校验器报错）；
   * - 与几何非线性（`nonlinear-static`）不兼容（共旋单元显式拒绝偏移）；
   * - **偏移不缩短构件**：构件弹性长度仍是两节点间距，要建真实缩短的构件请在
   *   偏移点建节点；
   * - 与变截面（`taper`）**允许**同时使用：刚臂只作用于整根构件的两端，
   *   中间的细分段不带刚臂（派生按段剥离，见 `derive.ts`）；
   * - 刚臂内部不输出内力，`localEndForces` 报的是**构件端面**的力；节点弯矩
   *   还要叠加 `r × F`（偏心带来的附加节点弯矩）。
   */
  readonly offsets?: MemberEndOffsets
  /**
   * 端部释放（每端 6 个分量，共 12 个）；省略 = 两端刚接。
   *
   * 语义、禁止组合、适用构件种类与格式兼容策略见 {@link DocumentMemberReleases}。
   * 只对 `frame` 有意义（**所有**框架构件都可写释放）；面 / 体块写了会被文档校验
   * 报 error，派生层也会显式失败——静默忽略会让用户以为铰接已经生效，
   * 实际仍按刚接计算（多出本不存在的弯矩）。
   *
   * **"只受轴力"用它表达**：两端都释放 `ry` + `rz` 即两端铰接、不传弯矩，
   * 派生为 `frame3d` 后只承受轴力（规范插件据此不做抗弯验算）。
   *
   * 与其它影响结果的字段一样，它最终进入 `AnalysisElement.releases` 并参与
   * `inputHash`（哈希用规范化序列化，自动覆盖）。
   */
  readonly releases?: DocumentMemberReleases
  /**
   * 集中塑性铰（材料非线性）：两端各自的塑性弯矩容量与硬化比。
   *
   * **只在 `analysisConfig.type === 'nonlinear-static'` 时生效**；
   * 其它分析类型下派生回普通单元并在派生结果里给出"塑性铰被忽略"的 warning。
   * 语义、容量口径与能力边界见 {@link DocumentPlasticHinge}。
   *
   * 只对框架（`frame`）有意义：面派生 `shell4` 或只导荷，体块 P1 fail-closed，
   * 它们都没有集中塑性铰。
   *
   * 本字段是**容量**（结果量），不是材料或截面属性：请由规范插件按
   * `W_pl·f_y` 算好后写入，或由用户显式给出。
   */
  readonly plasticHinge?: DocumentPlasticHinge
}

/**
 * 构件两端的刚臂偏移（米，**全局坐标**）。
 *
 * 两端可各自省略；省略 = 该端控制点即端面。分量必须都是有限数
 * （校验器对 `NaN` / `Infinity` 报错）。语义见 {@link DocumentMember.offsets}。
 */
export interface MemberEndOffsets {
  /** i 端端面相对节点（第一个控制点）的偏移（米，全局坐标）。 */
  readonly i?: Point3
  /** j 端端面相对节点（最后一个控制点）的偏移（米，全局坐标）。 */
  readonly j?: Point3
}

/**
 * 构件两端的**端部释放**（每端 6 个分量，共 12 个）。
 *
 * 「释放」= 该端在该自由度上**不传递**对应的端内力（该自由度端内力为 0）。
 * 分量名与 `frame3d` 局部自由度 `[u, v, w, rx, ry, rz]` 一一对应，语义与
 * 分析模型 IR 的 `ElementReleases` **同一份契约**（见 `model.ts` 的同名类型）——
 * 字符串只定义一次，文档层与 IR 层不会出现两套写法。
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
 * ## 允许 / 禁止组合
 *
 *  - ❌ 两端同时释放**同一平动分量**（`du` / `dv` / `dw`）→ 该方向刚体平移；
 *  - ❌ 两端同时释放**扭转** `ru` → 绕杆轴刚体转动；
 *  - ✅ 两端同时释放**弯曲**（`rv` / `rw`）→ 标准两端铰接；
 *  - ✅ 只释放一端任意分量，或一端平动 + 另一端弯曲。
 *
 * 机构组合在文档校验（`member-release-mechanism`）与派生层都会**显式失败**，
 * 不留给求解器报"矩阵奇异"。
 *
 * ## 只允许 frame 构件
 *
 * 只有 `kind === 'frame'` 有端部释放入口（**所有**框架构件都可写释放；
 * 术语重构后不再区分梁 / 柱 / 支撑 / 桁架）。面派生 `shell4` 或只导荷、体块
 * P1 fail-closed，都没有"构件端部"语义；写了就是文档校验 error
 * （`member-release-type-unsupported`），派生层再失败一次。
 *
 * **"只受轴力"的通用表达**：两端都释放 `rv` + `rw`（两端铰接、不传弯矩），
 * 规范插件据此把它当作只受轴力构件、不做抗弯验算。
 *
 * ## 顺序与空值
 *
 * 同一端内分量顺序不构成语义，派生时按 `du、dv、dw、ru、rv、rw` 固定顺序输出
 * （等价模型要得到同一 `inputHash`）。空数组、只给 `{}`、或整字段省略都表示
 * **没有释放**；只写一端、另一端省略表示只有该端释放。
 *
 * ## 格式兼容
 *
 * `releases` 自 v4 起是可选字段：老文档没有 `releases` = 两端刚接，读取行为与
 * 引入之前逐位一致。v5 沿用同一形状（v4 → v5 迁移只可能**新增**它，见
 * `construct-document-v8.ts`）。写出时只为**确实有释放**的构件写这个键
 * （`i` / `j` 各自只在非空时写出），不补空对象 / 空数组——否则"没有释放"与
 * "释放了零个分量"在 JSON 里看起来不同，diff 也会被无意义的空字段淹没。
 */
export interface DocumentMemberReleases {
  /** i 端（`points[0]`）释放的自由度；省略 / 空数组 = 该端刚接。 */
  readonly i?: readonly ReleaseDof[]
  /** j 端（`points[last]`）释放的自由度；省略 / 空数组 = 该端刚接。 */
  readonly j?: readonly ReleaseDof[]
}

/**
 * 集中塑性铰（材料非线性，小位移）的文档层声明。
 *
 * ## 物理模型
 *
 * 构件两端各一个塑性铰，每个铰含绕局部 y / z 的两个**独立**标量铰（共 4 个），
 * 弹性部分仍是 Timoshenko 梁柱，骨架为双线性随动硬化：
 *
 * ```text
 *   |M| ≤ M_y         ：铰刚性（θ_p = 0），单元与线性 frame3d 完全一致；
 *   |M| > M_y         ：M = s·M_y + H·θ_p，硬化刚度 H = α·K_e。
 * ```
 *
 * ## 容量是"结果量"，不是材料 / 截面属性
 *
 * `my` / `mz` 是 **`M_y = W_pl · f_y` 算出来的一个数**（N·m）：`W_pl` 依赖截面
 * 形状、`f_y` 与分项系数依赖规范。规范插件按自己的条文算好后写入这里，
 * 或由用户显式给出——文档层只承载这个几何/力学量，不重复实现任何规范公式
 * （[ADR-0018](../../../docs/adr/0018-norm-checks-as-plugins.md)）。
 *
 * ## 只在 `nonlinear-static` 下生效
 *
 * 塑性铰走的是材料非线性（`solveNonlinear` 的 Newton 迭代），与本项目的
 * `nonlinear-static`（几何非线性静力）**共用同一条求解路径**。因此：
 *
 *  - `analysisConfig.type === 'nonlinear-static'`：梁/柱派生 `frame3d-plastic`；
 *  - 其它类型（linear / p-delta / modal / …）：派生回普通单元，**塑性铰被忽略**，
 *    文档校验器报 warning（不是静默忽略——warning 会随派生结果一起返回）。
 *
 * ## 本字段不支持的情形（派生/内核显式失败，不静默降级）
 *
 *  - `Iyz ≠ 0`（即 `beta ≠ 0` 或截面主轴倾斜）：内核只做主轴弯曲；
 *  - 端部刚臂偏移 `offsets`：内核报 `NOT_IMPLEMENTED`；
 *  - 同一端的**端部释放**与塑性铰互斥：释放端弯矩恒为零，铰不可能屈服
 *    （内核报 `INVALID_MODEL`）。塑性铰只在 `nonlinear-static` 下派生
 *    `frame3d-plastic`，而该路径的端部释放已由文档校验报
 *    `member-release-in-nonlinear`、派生层也会显式失败；
 *  - 分布荷载 / 自重 / 质量：该单元一律返回 0，非线性路径本来就不施加它们；
 *  - 共旋 / 大位移：本单元是**小位移**材料非线性，不做几何非线性；
 *  - 变截面 `taper`：变截面要切成多段常截面单元，而容量只定义在整根构件两端。
 */
export interface DocumentPlasticHinge {
  /**
   * 构件 **i 端**的塑性弯矩容量（N·m）：`my` 绕局部 y、`mz` 绕局部 z。
   * 省略 = 该端不设铰（容量无穷大，永不屈服）。
   *
   * ⚠️ 两个分量都是**容量**（结果量），请由规范插件按 `W_pl·f_y` 算好后写入，
   * 或由用户显式给出；它不是材料强度，也不是截面模量。
   */
  readonly i?: { readonly my: number; readonly mz: number }
  /**
   * 构件 **j 端**的塑性弯矩容量（N·m）：`my` 绕局部 y、`mz` 绕局部 z。
   * 省略 = 该端不设铰（容量无穷大，永不屈服）。
   */
  readonly j?: { readonly my: number; readonly mz: number }
  /**
   * 硬化比 `α`（屈服后刚度 `H = α·K_e`，无量纲）。
   *
   * 允许区间 `[0, 0.5)`：`0` 表示理想弹塑（内核用 1e-6 的残余硬化比避免
   * 机构切线奇异），工程常用 0.02–0.05；`≥ 0.5` 意味着屈服后刚度超过弹性刚度，
   * 物理上不成立。**`0` 与缺省等价**（wasm 绑定层把 0 解释为缺省 0.02）。
   */
  readonly alpha?: number
}

/**
 * 截面形状。
 *
 * 形状决定 `params` 里有哪些键、以及由哪条公式算截面特性
 * （见 `section-shapes.ts` 的 `SectionShapeSpec`）。本契约只负责存，
 * 参数解释权在派生/验算层。
 *
 * 命名约定（**全词、避免与参数名撞车**）：
 *  - 一律小写：`h` 不再写 `H`——参数 `h` 就是截面高，形状再叫 `H`
 *    会在 `shape: 'H'` 与 `params.h` 之间制造"大小写靠人记"的隐性错误；
 *  - `T` → `tee`：`T` 与厚度 `t` 在视觉与输入上无法区分；
 *  - `composite` 是**唯一一个不描述单一几何、而描述"多个分区"**的形状：
 *    它的构成不放在 `params`，而是放在 `FrameSectionDef.parts`（见 {@link CompositePart}）。
 *    它不进截面库的 `SECTION_SHAPES` 清单——库条目没有 `parts` 字段，
 *    导入一条没有分区的组合截面等于一张空壳。
 */
export type SectionShape =
  | 'rect'
  | 'circle'
  | 'ring'
  | 'h'
  | 'box'
  | 'tee'
  | 'channel'
  | 'angle'
  | 'zed'
  | 'polygon'
  | 'composite'

/**
 * 截面特性。
 *
 * `A/Iv/Iw/J` 是刚度矩阵必需的，给出 `properties` 时四项必须齐全且为正；
 * 其余是验算用的（数据清单 §2② 的"截面模量 / 剪切面积 / 塑性发展系数"）。
 * 单位：`A/Asv/Asw` m²，`Iv/Iw/J` m⁴，`Wv/Ww/WplV/WplW` m³，
 * `gammaV/gammaW` 无量纲。
 */
export interface SectionProperties {
  /** 截面面积（m²）。 */
  readonly A: number
  /** 绕第 2 轴 v（高度方向）惯性矩（m⁴，SAP `I22`）。 */
  readonly Iv: number
  /** 绕第 3 轴 w（宽度方向）惯性矩（m⁴，SAP `I33`）。 */
  readonly Iw: number
  /** 扭转常数（m⁴）。 */
  readonly J: number
  /** 绕第 2 轴 v 截面模量（m³）。 */
  readonly Wv?: number
  /** 绕第 3 轴 w 截面模量（m³）。 */
  readonly Ww?: number
  /**
   * 绕第 2 轴 v 的**塑性截面模量**（m³）：`W_pl,v = ∫|w − w_pna| dA`。
   */
  readonly WplV?: number
  /**
   * 绕第 3 轴 w 的**塑性截面模量**（m³）：`W_pl,w = ∫|v − v_pna| dA`，即塑性中性轴两侧
   * 面积矩之和。`M_p = W_pl·f_y` 里的几何因子。
   *
   * 它是**几何量、与材料无关**（强度 `f_y` / 分项系数属于规范插件，ADR-0018）：
   * 单材料截面由形状注册表算出（见 `section-shapes.ts` 的 `WplV/WplW`）；
   * 组合截面的"塑性中性轴"取决于各材料强度比，没有单一定义，注册表显式不给。
   * 给出时必须是正的有限数；派生把它原样写进 `props.WplV/WplW`（显式特性路径下
   * `properties` 权威），验算插件从这里取，**不再自己按 `W·γ` 猜**。
   *
   * **不进任何单元类型的 `requiredProps`**：求解器不读 `Wpl`（它不进刚度矩阵），
   * 缺了 `WplV/WplW` 不影响分析，只影响规范验算（验算应报 `skipped` + 缺什么）。
   */
  readonly WplW?: number
  /** v 向（高度方向）剪切面积（m²，SAP `AS2`）。 */
  readonly Asv?: number
  /** w 向（宽度方向）剪切面积（m²，SAP `AS3`）。 */
  readonly Asw?: number
  /** 绕 v 轴塑性发展系数。 */
  readonly gammaV?: number
  /** 绕 w 轴塑性发展系数。 */
  readonly gammaW?: number
  /**
   * 截面**高度**（m，沿 h 方向 = 单元局部 v）：**温度梯度**用。
   *
   * 不是刚度量：它不参与 `A/Iv/Iw/J`，也不进刚度矩阵；只在温度梯度的自由曲率
   * `κ = −α·ΔT/h` 里充当"截面高度"。因此它与 `properties` 里其它项不同，
   * **允许在不给形状、只给显式特性的截面上单独出现**。
   *
   * 读取顺序见 {@link sectionHeight}：`properties.h` 优先；没有它时，形状参数能
   * 算出高度的截面（`rect` 的 `params.h`、`circle` 的 `params.d` 等）也可以用。
   * 两者都没有、却给了温度梯度 → 派生显式失败（**不**按矩形等效
   * `h = sqrt(12·Iw/A)` 反算：H 型钢、箱形、圆管都会得到错误的高度，进而把
   * 温度内力静默放大/缩小）。
   */
  readonly h?: number
}

/**
 * 材料与截面的来源：手填，或从某个库导入（ADR-0019 §二）。
 *
 * 两者**成对**使用同一个形状：材料库与截面库是并列的两类插件，但"导入即快照"
 * 的语义完全相同——物理量/截面参数完整写入文档，不是引用。
 *
 * **导入即快照**：从库选一条后，`MaterialDef` 的 `E/nu/density/alphaT`、
 * `FrameSectionDef` 的 `shape/params/properties` **完整写入文档**，不是引用。
 * 库升级不改已有项目——项目要能独立存盘，几年后打开还是同样的数。
 *
 * `origin` 只用于溯源与去重，**不驱动任何计算**。
 * 省略 `origin` 视为 `{ kind: 'manual' }`。
 */
export type DefinitionOrigin =
  | {
      readonly kind: 'manual'
      /** 手填来源的说明（如规范表号）；仅溯源。 */
      readonly note?: string
    }
  | {
      readonly kind: 'library'
      /** 库标识，如 `gb-basic`（材料库与截面库各自命名空间）。 */
      readonly libraryId: string
      /** 导入时的库版本，如 `2024-11`；用于回答"这份数据从哪版库来"。 */
      readonly libraryVersion: string
      /** 库内条目标识，如 `C30` / `HW300x300`。 */
      readonly entryId: string
    }

/** 组合截面分区的角色。只用于验算取用与计算书表述，**不参与刚度折算**。 */
export type CompositePartRole = 'steel' | 'concrete' | 'liner' | 'other'

/**
 * 复合截面的一个分区：一块几何 + 一种材料。
 *
 * 这是 SAP2000 Section Designer / MIDAS 组合截面模板的同一套架构：
 * **几何构成（分区）与力学折算（换算截面）分开**。求解器内核每个单元只吃一个
 * `E`，所以派生层把各分区按模量比 `n_i = E_i / E_ref` 折算成参考材料的等效截面
 * （`A_eq / I_eq / J_eq / As_eq`），内核看到的是单材料的 `E_ref`。
 *
 * 分区的几何与材料都**引用文档里的定义**（ADR-0017 §六），不是字面量：
 *  - `materialId` 必须指向文档中的 `MaterialDef`；
 *  - `shape` 必须是**非 composite** 的已注册形状——不允许嵌套复合截面：
 *    嵌套会让"参考材料"的语义套娃（内层换算用哪个 E_ref？）且换算截面
 *    不再满足"一次性折算"的不变式，本期直接禁止。
 */
export interface CompositePart {
  /** 分区材料 id；必须指向文档中存在的 `MaterialDef`（E 决定模量比）。 */
  readonly materialId: number
  /** 分区形状；必须是**非 composite** 的已注册形状（不允许嵌套复合）。 */
  readonly shape: SectionShape
  /** 形状参数（米），语义与该形状 `params` 完全一致（见 `section-shapes.ts` 参数表）。 */
  readonly params: Readonly<Record<string, number>>
  /**
   * 分区**形心**相对截面参考点（构件控制点所在的点）的偏移（米），`[Δb, Δh]`：
   * 第一项沿 b（局部 u）方向、第二项沿 h（局部 v）方向。缺省 `[0, 0]`。
   *
   * 注意它是**形心**偏移，不是"轮廓包围盒中心"偏移：钢骨偏心、多腔钢管的分腔
   * 都是直接给形心位置，形状自身的形心偏移（如 T 形）由该形状的公式内部处理，
   * 这里不必也不该再加一次。
   */
  readonly offset?: readonly [number, number]
  /** 分区角色，用于验算取用与计算书表述；缺省按 `'other'` 处理。 */
  readonly role?: CompositePartRole
  /** 轮廓点列（米，逆时针，首尾不必重复）；`shape: 'polygon'` 时用，语义同 `FrameSectionDef.outline`。 */
  readonly outline?: readonly (readonly [number, number])[]
}

/**
 * 截面类别：**框架截面**还是**面截面**。
 *
 * ## 为什么拆成两个集合（P7.8 / ADR-0045）
 *
 * 拆之前框架截面与面截面混在 `document.sections` 里，用途靠可选的 `kind` 字段
 * 或"谁引用它"推断。两条路都能在编辑期写出"框架构件引用面截面"的文档——
 * 用户改一处 `kind` 就能让一个原本能算的模型在**求解时**才失败，报错点离
 * 出错点隔了半张模型的编辑历史。
 *
 * 现在用途由**存放位置**决定：{@link ProjectDocument.frameSections} 只装
 * {@link FrameSectionDef}，{@link ProjectDocument.surfaceSections} 只装
 * {@link SurfaceSectionDef}。编辑期就不可能把面截面挂到框架构件上——
 * 类型系统与校验器同时保证，不依赖用户记得改 `kind`。
 *
 * ## 共享 id 空间
 *
 * `nextId` 仍跨全部实体发号，`sectionId` 在两类截面之间也**唯一**：
 * 引用字段只带数字 id（`member.sectionId` / `taper.stations[].sectionId`），
 * 两类各自编号会让同一个数字在"框架"与"面"里指向两条不同定义，
 * 而校验器只看 id 根本分不出用户想指哪一条。因此删除截面同样不回退计数器，
 * 与其它实体一致。校验器对**两组合并**查重。
 */
export const SECTION_CATEGORIES = ['frame', 'surface'] as const

/** 截面类别（运行时值来自外部文档，不受类型约束）。 */
export type SectionCategory = (typeof SECTION_CATEGORIES)[number]

/** 运行时值是否是已登记的截面类别。 */
export function isSectionCategory(value: unknown): value is SectionCategory {
  return typeof value === 'string' && (SECTION_CATEGORIES as readonly string[]).includes(value)
}

/**
 * 构件种类 → 它引用的截面类别。
 *
 * `solid` 不引用截面（刚度只由材料与顶点几何决定），返回 `undefined`。
 * 这张映射是**唯一口径**：校验器、派生、store、界面都从这里取，不各自写一遍
 * "frame 用这个、surface 用那个"——那样迟早有一处漏掉 `solid`。
 */
export function sectionCategoryOfMemberKind(kind: unknown): SectionCategory | undefined {
  if (isFrameKind(kind)) return 'frame'
  if (isSurfaceKind(kind)) return 'surface'
  return undefined
}

/**
 * 框架截面定义（梁 / 柱 / 任意一维构件用）。
 *
 * 口径：**形状 + 参数 → `A/Iu/Iv/J`**（或直接给 `properties`）。
 *
 * ⚠️ **全部尺寸存米（SI）**。界面按工程习惯显示为 mm，但换算只发生在 UI 层：
 * 文档里若混进 mm，一处定义会让二十根梁的刚度差 1000 倍，而且不会有任何报错。
 */
export interface FrameSectionDef {
  /** 截面编号，跨框架/面两类截面唯一，删除不复用。 */
  readonly id: number
  /** 显示名，如 `KL-1 300×600`。 */
  readonly name: string
  readonly shape: SectionShape
  /**
   * 形状参数（米）。
   *
   * 键名由 `shape` 决定，例如 `rect`: `b`/`h`，`circle`: `d`，
   * `h`: `h`/`b`/`tw`/`tf`（不等翼缘另给 `bb`/`tb`）。
   * **参数表与校验口径的唯一来源**是 `section-shapes.ts` 的 `SectionShapeSpec.params`，
   * 这里不重复列清单（两处手维护必然漂移）。
   *
   * 面厚度不在这里：面截面是另一个集合（{@link SurfaceSectionDef}），
   * 它只用 `params.thickness`，不走形状公式。
   */
  readonly params: Readonly<Record<string, number>>
  /**
   * 截面特性。
   *
   * 可缺省：只给了形状与尺寸时，由派生层按形状公式计算
   * （`section-shapes.ts` 的内置形状）。
   * 一旦给出，`A/Iu/Iv/J` 必须齐全且为正，否则刚度矩阵无据可依。
   * 给定时它是**权威值**：派生不再按 `params` 重算，也不再输出尺寸。
   */
  readonly properties?: SectionProperties
  /**
   * 主轴转角（弧度）：截面主 u 轴相对轮廓 b 轴的转角。缺省 0。
   *
   * 角钢 / 冷弯 Z 形这类**无对称轴**的截面，主轴是斜的；不写这个字段会让
   * 弯曲刚度被分配到错误的方向，**而且不会有任何报错**——这正是它必须
   * 进文档、进 `inputHash` 的原因（哈希用规范化序列化，自动覆盖本字段）。
   *
   * 符号约定见 `section-shapes.ts` 文件头：从轮廓 b 轴量到主 u 轴、
   * **逆时针为正**（等价于把坐标轴逆时针转该角后惯性积为 0）。
   * 给出时必须是有限数且在 `(−π/2, π/2]` 内。
   *
   * 仅对缺少该信息的形状有意义（`angle`/`zed`/`polygon`）：
   * 缺省时派生采用形状公式算出的几何转角；显式给出时以用户值为准。
   */
  readonly principalAngle?: number
  /**
   * 轮廓点列（米，逆时针，首尾不必重复）。
   *
   * 只对 `shape: 'polygon'` 有意义：点列放不进
   * `params: Record<string, number>`（键数随点数变化、每个点两个坐标），
   * 所以单列一个字段。其它形状忽略本字段。
   *
   * 选它而不是"把点序列化成 params 里的一串数字"：后者既无法表达点数变化，
   * 也无法给出"第几个点错了"的可操作报错，界面还得自己反序列化。
   */
  readonly outline?: readonly (readonly [number, number])[]
  /**
   * 组合截面的分区（`shape === 'composite'` 时**必填**，至少 2 个）。
   *
   * **参考材料**就是 `DocumentMember.materialId` 指向的那个材料——不是这里某个分区
   * 的材料，也不是新加的字段。CFST 里通常引用混凝土：钢壳按 `n = E_steel / E_concrete`
   * 折算成混凝土，等效截面用混凝土的 `E_ref` 进刚度矩阵；把参考材料换成钢
   * （构件引用钢）会得到另一组 `n` 与 `A_eq/I_eq`，但 `E_ref·A_eq`、`E_ref·I_eq`
   * **不变**——这是换算截面的核心不变式，也是换参考材料不会改结构响应的保证。
   *
   * 为什么参考材料挂在**构件**而不是截面上：同一个组合截面定义可以被不同材料的
   * 构件引用，而"用哪种材料作基准"对同一根构件是唯一的（它的 `E` 由 `materialId`
   * 决定）。把参考材料放进截面，会出现"截面说用钢、构件材料是混凝土"的分裂。
   *
   * 非 `composite` 形状给出 `parts` 是**错误**（校验器报 error）：那会让用户以为
   * 分区参与了计算，实际派生只按单材料形状算，分区被静默忽略。
   */
  readonly parts?: readonly CompositePart[]
  /** 截面来源；省略视为手工填写。只用于溯源/去重，不驱动计算（ADR-0019 §二）。 */
  readonly origin?: DefinitionOrigin
}

/**
 * 面截面定义（壳体 / 板 / 膜 / 只导荷面用）。
 *
 * 口径：**只认厚度**（`params.thickness`，米）。膜刚度 `E·t`、
 * 弯曲刚度 `E·t³/(12(1−ν²))` 都只需要厚度，不需要 `A/Iu/Iv/J`，
 * 也不需要形状的 `b/h`。
 *
 * 为什么把形状/特性**整个拿掉**：留在类型里会让用户以为"填了 b/h 的面截面
 * 能当框架截面用"或反过来；派生根本不会读它们，静默忽略是比报错更坏的结果。
 * 需要矩形尺寸时请建一条框架截面。
 *
 * **`surface.behavior = 'none'` 的面同样可以有面截面**：它不派生单元、
 * 不需要厚度，但截面 id 仍是构件溯源信息；校验器只对**参与刚度**的面要求
 * 厚度（见 `validate-document.ts`）。
 */
export interface SurfaceSectionDef {
  /** 截面编号，跨框架/面两类截面唯一，删除不复用。 */
  readonly id: number
  /** 显示名，如 `板 120` / `墙 200`（界面按 mm 习惯命名，存储仍是米）。 */
  readonly name: string
  /**
   * 面参数（米）。唯一有语义的键是 `thickness`（{@link SHELL_THICKNESS_PARAM}）；
   * 其它键不参与计算，校验器按"不认识的键"报 warning。
   */
  readonly params: Readonly<Record<string, number>>
  /** 截面来源；省略视为手工填写。只用于溯源/去重，不驱动计算（ADR-0019 §二）。 */
  readonly origin?: DefinitionOrigin
}

/**
 * 运行时判别：一条截面定义属于框架截面还是面截面。
 *
 * 判别依据是 `shape` 字段是否存在——框架截面必须有形状，面截面**根本没有**这个
 * 字段（不是可选）。派生在拿到 `DerivationRules` 传入的联合类型截面时用它窄化；
 * 不要用 `'shape' in section` 直接窄化：TS 把它推成 `SurfaceSectionDef & {shape: unknown}`，
 * 不是 `FrameSectionDef`。
 */
export function isFrameSectionDefinition(
  section: FrameSectionDef | SurfaceSectionDef,
): section is FrameSectionDef {
  return 'shape' in section
}

/** 运行时判别：这条截面定义是面截面（见 {@link isFrameSectionDefinition}）。 */
export function isSurfaceSectionDefinition(
  section: FrameSectionDef | SurfaceSectionDef,
): section is SurfaceSectionDef {
  return !('shape' in section)
}

/** 两个截面集合（按类别查询时的最小输入）。 */
export type SectionCollections = Pick<ProjectDocument, 'frameSections' | 'surfaceSections'>

/** 按 id 取框架截面；畸形集合返回 `undefined`（校验器另有报告）。 */
export function frameSectionById(
  doc: SectionCollections,
  id: number,
): FrameSectionDef | undefined {
  const list: unknown = doc.frameSections
  if (!Array.isArray(list)) return undefined
  return list.find(
    (candidate): candidate is FrameSectionDef =>
      isRecordValue(candidate) && candidate['id'] === id,
  )
}

/** 按 id 取面截面；畸形集合返回 `undefined`（校验器另有报告）。 */
export function surfaceSectionById(
  doc: SectionCollections,
  id: number,
): SurfaceSectionDef | undefined {
  const list: unknown = doc.surfaceSections
  if (!Array.isArray(list)) return undefined
  return list.find(
    (candidate): candidate is SurfaceSectionDef =>
      isRecordValue(candidate) && candidate['id'] === id,
  )
}

/** 按类别 + id 取截面定义（重载让调用方拿到具体类型，不必自己断言）。 */
export function sectionById(
  doc: SectionCollections,
  category: 'frame',
  id: number,
): FrameSectionDef | undefined
export function sectionById(
  doc: SectionCollections,
  category: 'surface',
  id: number,
): SurfaceSectionDef | undefined
export function sectionById(
  doc: SectionCollections,
  category: SectionCategory,
  id: number,
): FrameSectionDef | SurfaceSectionDef | undefined
export function sectionById(
  doc: SectionCollections,
  category: SectionCategory,
  id: number,
): FrameSectionDef | SurfaceSectionDef | undefined {
  return category === 'frame' ? frameSectionById(doc, id) : surfaceSectionById(doc, id)
}

/**
 * 截面**高度**（m，沿 h 方向 = 单元局部 z）参数名：形状 → `params` 键。
 *
 * 只有"截面沿 h 方向有一个天然外廓尺寸"的形状才有名字：
 *  - `circle` / `ring` 的高度就是外径 `d`；
 *  - `angle` 的高度是**竖肢长** `a`（见 `section-shapes.ts` 的 `ANGLE_PARAMS`）；
 *  - `composite` 的构成在 `parts`，没有单一外廓，显式不给（需要时用
 *    `properties.h`）。`polygon` 从轮廓包围盒算，见 {@link sectionHeight}。
 *
 * ⚠️ 这张表是**形状参数名**的知识；参数表本身仍以 `section-shapes.ts` 的
 * `SectionShapeSpec.params` 为唯一来源。这里只取"哪一个键代表高度"，不复制
 * 参数的类型/单位/必填性。新增形状时两处要一起改——`sectionHeight` 对未知
 * 形状返回 `undefined`（而不是猜），所以漏改会显式失败，不会静默算错。
 */
const SECTION_HEIGHT_PARAM: Readonly<Record<SectionShape, string | undefined>> = {
  rect: 'h',
  circle: 'd',
  ring: 'd',
  h: 'h',
  box: 'h',
  tee: 'h',
  channel: 'h',
  angle: 'a',
  zed: 'h',
  polygon: undefined,
  composite: undefined,
}

/**
 * 温度梯度所需的**截面高度** `h`（m，沿截面 h 方向 = 单元局部 z）。
 *
 * 读取顺序：
 *  1. `SectionProperties.h`（显式特性路径的唯一来源；`properties` 权威）；
 *  2. 形状参数：见 {@link SECTION_HEIGHT_PARAM}；
 *  3. `polygon`：轮廓点列的 h 方向包围盒高度（`max h − min h`）。
 *
 * 都拿不到 → 返回 `undefined`，由调用方（派生层）显式失败并给出出路。
 * **不**用 `sqrt(12·Iu/A)`（矩形等效）反算：那对矩形精确，对 H 型钢 / 箱形 /
 * 圆管都会得到偏小的高度，温度梯度 `κ = α·ΔT/h` 随之偏大——结果看起来正常，
 * 实际内力被静默放大。宁可拒绝，不给错数（与截面形状公式同一立场）。
 *
 * 本函数**不抛异常**：畸形输入（`properties` 不是对象、`params` 缺键/NaN、
 * `outline` 不是点列）统一返回 `undefined`；具体哪一处坏了由文档校验器报告。
 */
export function sectionHeight(section: FrameSectionDef): number | undefined {
  const properties: unknown = section.properties
  if (isRecordValue(properties)) {
    const explicit = properties['h']
    if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
      return explicit
    }
  }

  if (section.shape === 'polygon') {
    const outline: unknown = section.outline
    if (!Array.isArray(outline) || outline.length === 0) return undefined
    let min = Number.POSITIVE_INFINITY
    let max = Number.NEGATIVE_INFINITY
    for (const point of outline) {
      if (!Array.isArray(point) || point.length !== 2) return undefined
      const h = point[1]
      if (typeof h !== 'number' || !Number.isFinite(h)) return undefined
      if (h < min) min = h
      if (h > max) max = h
    }
    const extent = max - min
    return Number.isFinite(extent) && extent > 0 ? extent : undefined
  }

  const key = SECTION_HEIGHT_PARAM[section.shape]
  if (key === undefined) return undefined
  const params: unknown = section.params
  if (!isRecordValue(params)) return undefined
  const value = params[key]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** 材料种类。取数据清单 §2② 的集合。 */
export const MATERIAL_KINDS = ['concrete', 'steel', 'composite'] as const

export type MaterialKind = (typeof MATERIAL_KINDS)[number]

/**
 * 材料定义。
 *
 * 这里只存**材料自身的物理属性**：弹性模量、泊松比、密度、线膨胀系数，以及
 * 本构塑性参数 `fy` / `hardening`（见下）。
 * 单位一律 SI：`E` Pa、`density` kg/m³、`alphaT` 1/K、`fy` / `hardening` Pa。
 *
 * **《规范》强度不在材料里**（`fck/fcd/ftk/ftd/fyd` 仍不存）：
 * 规范强度是**规范对材料的解读**，不是材料的属性——同一个 `C30` 在 GB 与 EN 下
 * `fck`/`fcd` 不同，钢材 `fy` 还随板厚分组变。把规范强度存进材料定义，
 * 等于把规范钉进数据，换规范就要改材料表。规范强度由规范验算插件在验算时按
 * `codeId` 提供（`CheckResult.inputs` 记录实际数值）。
 *
 * ## `fy` / `hardening` 为什么可以进材料（P5.2b，ADR-0049）
 *
 * 这两个字段是**本构模型参数**，不是规范强度：
 *  - `fy` 是 J2 等向硬化模型的**初始屈服应力**（Pa），只被 `hex8-j2` 单元读取；
 *  - `hardening` 是等向硬化模量 `H`（Pa，缺省 0 = 理想塑性），屈服面
 *    `q ≤ fy + H·εp`。
 *
 * 规范强度是"验算时按规范条文选哪个数"；本构 `fy` 是"材料在增量塑性里何时
 * 开始屈服"。两者可以数值相同，但语义与所有权不同——本构参数是求解输入，
 * 必须随文档保存并进 `inputHash`，否则改屈服强度不会让旧结果过期。
 *
 * **只在材料被 J2 实体引用时才要求 `fy`**：普通弹性材料（框架 / 面 / 线性实体）
 * 不需要填，否则所有材料都被迫提供与自身分析无关的参数。`hardening` 更宽松，
 * 缺省按 0 解释（理想塑性），但显式给出时必须是有限非负数。
 */
export interface MaterialDef {
  /** 材料编号，同一类实体中唯一，删除不复用。 */
  readonly id: number
  /** 材料名，如 `C30`、`Q355`——用户给的名字，不是对规范的承诺。 */
  readonly name: string
  readonly kind: MaterialKind
  /** 弹性模量（Pa），必填：没有 E 的材料没有意义。 */
  readonly E: number
  /** 泊松比；给出时应在 (0, 0.5)。 */
  readonly nu?: number
  /** 质量密度（kg/m³）；有 selfWeightMultiplier ≠ 0 的荷载样式且被构件引用时必填。 */
  readonly density?: number
  /** 线膨胀系数（1/K）；给出时应 > 0。 */
  readonly alphaT?: number
  /**
   * J2 初始屈服应力 `fy`（Pa）；被实体材料非线性引用时必填，且必须是有限正数。
   *
   * 这是**本构参数**，不是规范强度（见上方说明）。只有 `hex8-j2` 读取它；
   * 未参与材料非线性分析的材料可以不填。
   */
  readonly fy?: number
  /**
   * J2 等向硬化模量 `H`（Pa）；缺省 0（理想塑性），给出时必须有限且 ≥ 0。
   *
   * 屈服面 `q ≤ fy + H·εp`（`εp` 为等效塑性应变）。只支持各向同性线性硬化；
   * 随动硬化 / 混合硬化不在本期（ADR-0049）。
   */
  readonly hardening?: number
  /** 材料来源；省略视为手工填写。只用于溯源/去重，不驱动计算（ADR-0019 §二）。 */
  readonly origin?: DefinitionOrigin
}

/* ═══════════════════════════════════════════════════════════════════════
 * v8 材料对象 + 截面 parts 组合（ADR-0059）
 *
 * v7 的"截面只存几何形状 + 材料挂在构件上"无法表达 SRC / CFST：
 * 那些截面是**同一截面里的多个材料分区**，不是一个材料。
 *
 * v8 把材料提升为独立对象（{@link StructMaterial}），把截面改成
 * **parts 组合**（{@link FrameSection} / {@link SurfaceSection}），构件只引用
 * 截面（{@link DocumentMemberV8.sectionId}）。几何即 part，材料即 part 引用的
 * 材料对象——不存在"截面绑一个材料"的单指针，也不存在构件级材料覆盖。
 *
 * 这些类型与 v6 的 {@link MaterialDef} / {@link FrameSectionDef} /
 * {@link SurfaceSectionDef} **同时存在**：v6 形状仍是打开路径内部内容校验的
 * 只读投影形状（见 `construct-document-v8.ts`），不是可打开的文件版本。
 * ═══════════════════════════════════════════════════════════════════════ */

/** v8 材料种类。 */
export const STRUCT_MATERIAL_KINDS = [
  'concrete',
  'steel',
  'rebar',
  'aluminum',
  'timber',
  'other',
] as const

export type StructMaterialKind = (typeof STRUCT_MATERIAL_KINDS)[number]

/**
 * 材料本构模型（ADR-0059 §1）。
 *
 * **文档里只存"用哪种本构 + 参数"，公式在 `constitutive.ts`**。两者用不同的
 * 名字，映射表写在 `constitutive.ts` 文件头：
 *
 * | 文档 `kind` | 本构模块 kind | `params` 可写字段 |
 * |---|---|---|
 * | `elastic` | `elastic` | 无（用 `elastic.E`） |
 * | `plastic` | `steel-plastic` | `hardeningRatio`、`epsU`、`fu`、`fy`（缺省取 `design.fy`） |
 * | `confined-concrete` | `concrete-confined` | `fc`、`eps0`、`ecu`、`residualRatio`、`ft`、`epsTu`（`fc` 缺省取 `design.fc`） |
 * | `damage` | —（**未实现**） | 截面分析遇到时显式拒绝，不按弹性算 |
 *
 * `params` 的值一律是**数值**（不是字符串），单位与 `StructMaterial` 一致
 * （应力 kPa、应变无量纲）。缺省值见 `constitutive.ts` 的工厂函数：钢材
 * `hardeningRatio=0.01`、`epsU=0.05`；混凝土 `eps0=0.002`、`ecu=0.0035`、
 * `residualRatio=0.2`、`ft=0.1·fc`、`epsTu=5·ft/Ec`。
 *
 * Phase 1（v8 建立）只实现过 `elastic`；P3-A 补上钢材双线性与约束混凝土单轴
 * 本构，供**截面分析**（`fiber-section.ts` / `moment-curvature.ts`）使用。
 * 整体求解器仍不读本构（非线性求解不在本期）。
 */
export interface MaterialConstitutive {
  readonly kind: 'elastic' | 'plastic' | 'damage' | 'confined-concrete'
  /**
   * 与 kind 对应的参数（数值，应力 kPa / 应变无量纲）。
   *
   * 字段清单见上方映射表；未列出的键会被忽略（不报错），这样插件可以先带
   * 自己的参数而不阻塞文档校验。
   */
  readonly params?: Readonly<Record<string, number>>
}

/**
 * v8 材料对象：材料是**唯一**存放 `E/ν/ρ/α/design/constitutive` 的地方。
 *
 * 单位一律 SI：`E` kPa、`density` kN/m³、`alpha` 1/℃、`design` 强度 kPa。
 * （v6 {@link MaterialDef} 用 Pa / kg/m³；v8 按 ADR-0059 的 TypeScript 块用
 * kPa / kN/m³。界面显示工程单位，存储仍以这里为准。）
 */
export interface StructMaterial {
  /** 材料 id，如 `mat-1`；文档内唯一。 */
  readonly id: string
  readonly name: string
  readonly kind: StructMaterialKind
  /** 规范牌号（C30 / Q355 / HRB400）；只作标注与设计映射，不参与弹性刚度。 */
  readonly grade?: string
  readonly elastic: {
    /** 弹性模量（kPa）。 */
    readonly E: number
    /** 泊松比。 */
    readonly nu: number
    /** 质量密度（kN/m³，自重/质量源）。 */
    readonly density: number
    /** 线膨胀系数（1/℃）。 */
    readonly alpha?: number
  }
  /** 设计强度（规范验算用；弹性求解不读）。 */
  readonly design?: {
    /** 混凝土轴心抗压（kPa）。 */
    readonly fc?: number
    /** 混凝土轴心抗拉（kPa）。 */
    readonly ft?: number
    /** 钢材 / 钢筋屈服（kPa）。 */
    readonly fy?: number
    /** 钢材 / 钢筋抗拉极限（kPa）。 */
    readonly fu?: number
    /** 混凝土立方体抗压（kPa）。 */
    readonly fcu?: number
    /**
     * 木材顺纹抗拉强度设计值（kPa，GB 50005-2017）。
     *
     * 木材是各向异性材料，`ft0` 的 `0` 表示**顺纹方向**；与 `fm` / `fv` 一起
     * 供后续木结构设计插件按牌号复核。弹性求解只读 `elastic`，不读这些值。
     */
    readonly ft0?: number
    /** 木材顺纹抗压强度设计值（kPa，GB 50005-2017）。 */
    readonly fc0?: number
    /** 木材抗弯强度设计值（kPa，GB 50005-2017）。 */
    readonly fm?: number
    /** 木材顺纹抗剪强度设计值（kPa，GB 50005-2017）。 */
    readonly fv?: number
  }
  readonly constitutive?: MaterialConstitutive
  readonly color?: string
  /**
   * 材料来源；省略视为手工填写。
   *
   * 与 v6 {@link MaterialDef.origin} 同一语义（ADR-0019 §二）：只用于溯源与
   * 从库导入的去重，**不驱动任何计算**。v8 把材料提升为独立对象后它仍是
   * "这份 E/grade 从哪版库来"的唯一答案；删掉它，库导入就只剩"按名字猜"。
   */
  readonly origin?: DefinitionOrigin
}

/** 截面 part 的角色：设计规范按角色取材料强度与几何（配钢率 / 套箍指标 / 保护层）。 */
export const SECTION_ROLES = ['concrete', 'steel', 'tube', 'rebar', 'other'] as const

export type SectionRole = (typeof SECTION_ROLES)[number]

/** 所有 part 共有的字段。 */
export interface SectionPartBase {
  /** part id，截面内唯一，如 `part-1`。 */
  readonly id: string
  readonly role: SectionRole
  readonly materialId: string
  /**
   * 截面局部坐标下的位置 `[Δb, Δh]`（宽、高），单位米；缺省 `[0, 0]`。
   *
   * 语义是"**该 part 自身形心的位置**"（part 几何在自己的坐标系里以自身形心
   * 为原点，见 `fiber-section.ts` 的带分解）。注意方向顺序：`offset[0]` 是
   * **宽（b / z）**、`offset[1]` 是**高（h / y）**——与纤维的 `{y, z}` 顺序相反，
   * 适配时写反会让组合截面整体平移错方向。
   */
  readonly offset?: readonly [number, number]
  /** 纤维离散密度覆盖；缺省按 `fiber-section.ts` 的 40 层 × 2 格。 */
  readonly fiber?: FiberDiscretization
}

/**
 * 纤维离散密度（ADR-0059 §5；P3-A 已实现，见 `fiber-section.ts`）。
 *
 * - `nY`：沿**高度**方向的层数（每条子带再取 2 个 Gauss 点，实际 2·nY 个应变水平）；
 * - `nZ`：沿**宽度**方向的格子数（每格 2 个 Gauss 点）。
 *
 * 两者都必须给定为正整数；缺省 40 / 2。它们只影响**非线性应力**的分辨率与
 * 纤维数量，**不改变** `A / Iu / Iv`（保矩离散，见 `fiber-section.ts` 文件头）。
 */
export interface FiberDiscretization {
  /** 沿高度方向的层数（正整数）；缺省 40。 */
  readonly nY?: number
  /** 沿宽度方向的格子数（正整数）；缺省 2。 */
  readonly nZ?: number
}

export interface RectPart extends SectionPartBase {
  readonly shape: 'rect'
  /** 宽（米，截面局部 y 方向）。 */
  readonly width: number
  /** 高（米，截面局部 z 方向）。 */
  readonly height: number
}

export interface CirclePart extends SectionPartBase {
  readonly shape: 'circle'
  /** 直径（米）。 */
  readonly diameter: number
}

export interface TubePart extends SectionPartBase {
  readonly shape: 'circle-tube' | 'rect-tube'
  /** 圆管直径 / 方管外宽（米）。 */
  readonly outer: number
  /** 壁厚（米）。 */
  readonly thickness: number
  /** rect-tube 的外高（缺省 = outer）。 */
  readonly height?: number
}

export interface IShapePart extends SectionPartBase {
  readonly shape: 'I'
  readonly height: number
  /** **上翼缘宽**（= SAP `t2`），单位米。 */
  readonly flangeWidth: number
  /** **上翼缘厚**（= SAP `tf`），单位米。 */
  readonly flangeThickness: number
  readonly webThickness: number
  /** **下翼缘宽**（= SAP `t2b`），单位米；v10 起必填。 */
  readonly bottomFlangeWidth: number
  /** **下翼缘厚**（= SAP `tfb`），单位米；v10 起必填。 */
  readonly bottomFlangeThickness: number
}

/**
 * T 形 part（单轴对称，形心在腹板内、不在轮廓包围盒中心）。
 *
 * 参数口径与 v7 `SectionShapeSpec` 的 `tee` 一致：`height=h`、`flangeWidth=bf`、
 * `webThickness=tw`、`flangeThickness=tf`（单位米）。几何约束：
 * `0 < tf < h`（腹板净高 `h − tf > 0`，上下翼缘与腹板不重叠）。
 */
export interface TeePart extends SectionPartBase {
  readonly shape: 'tee'
  /** 截面总高 h（米）。 */
  readonly height: number
  /** 翼缘宽 bf（米）。 */
  readonly flangeWidth: number
  /** 腹板厚 tw（米）。 */
  readonly webThickness: number
  /** 翼缘厚 tf（米）。 */
  readonly flangeThickness: number
}

/**
 * 槽钢（C 形）part：单轴对称（关于水平轴），形心偏向腹板。
 *
 * 参数口径与 v7 `channel` 一致：`height=h`、`flangeWidth=b`、`webThickness=tw`、
 * `flangeThickness=tf`（单位米）。几何约束：`0 < 2·tf < h`（上下翼缘不相交）、
 * `0 < tw ≤ b`（翼缘能自腹板伸出）。
 */
export interface ChannelPart extends SectionPartBase {
  readonly shape: 'channel'
  /** 截面总高 h（米）。 */
  readonly height: number
  /** 翼缘宽 b（米，自腹板外表面量起）。 */
  readonly flangeWidth: number
  /** 腹板厚 tw（米）。 */
  readonly webThickness: number
  /** 翼缘厚 tf（米）。 */
  readonly flangeThickness: number
}

/**
 * 角钢（L 形）part：**无对称轴**，主轴斜、形心偏向外角内侧。
 *
 * 参数口径与 v7 `angle` 一致：`legA=a`（竖肢）、`legB=b`（水平肢）、
 * `thickness=t`（两肢共同厚度，米）。几何约束：`t ≤ a`、`t ≤ b`（肢长不短于肢厚）。
 */
export interface AnglePart extends SectionPartBase {
  readonly shape: 'angle'
  /** 竖肢（沿 z / h 方向）外伸长度 a（米）。 */
  readonly legA: number
  /** 水平肢（沿 y / b 方向）外伸长度 b（米）。 */
  readonly legB: number
  /** 两肢共同厚度 t（米）。 */
  readonly thickness: number
}

/**
 * Z 形（冷弯檩条常用）part：**点对称**，形心在轮廓中心但主轴斜。
 *
 * 参数口径与 v7 `zed` 一致：`height=h`、`flangeWidth=b`、`webThickness=tw`、
 * `flangeThickness=tf`（单位米）。几何约束：`0 < 2·tf < h`（上下翼缘不相交）、
 * `0 < tw ≤ b`（翼缘能自腹板伸出）。不含卷边（与 v7 公式同一约定）。
 */
export interface ZedPart extends SectionPartBase {
  readonly shape: 'zed'
  /** 截面总高 h（米）。 */
  readonly height: number
  /** 翼缘宽 b（米，自腹板外表面量起）。 */
  readonly flangeWidth: number
  /** 腹板厚 tw（米）。 */
  readonly webThickness: number
  /** 翼缘厚 tf（米）。 */
  readonly flangeThickness: number
}

export interface BoxPart extends SectionPartBase {
  readonly shape: 'box'
  readonly width: number
  readonly height: number
  readonly wallThickness: number
}

/**
 * 通用/等效截面 part：只存显式 A/J/Iu/Iv，不依赖某个内置形状公式。
 *
 * 用于 SAP2000 的 `General` 截面，以及把 Section Designer 组合按截面参数
 * 等效成一条可分析的截面（导入层负责声明这是等效值并给出 warning）。
 * 这里只承载力学特性；截面轮廓不可由这些数反推时，显示层用等效外观兜底，
 * 不把等效轮廓当成真实几何。
 */
export interface GeneralPart extends SectionPartBase, SectionProperties {
  readonly shape: 'general'
}

export interface RebarLayerPart extends SectionPartBase {
  readonly shape: 'rebar-layer'
  /** 单根钢筋直径（米）。 */
  readonly barDiameter: number
  /** 钢筋根数（正整数）。 */
  readonly barCount: number
  /** 每根钢筋的截面局部坐标（米）；长度必须 = barCount。 */
  readonly positions: readonly (readonly [number, number])[]
}

/** 截面 part 联合：几何即形状，不再有独立的 `SectionShapeSpec` 文档字段。 */
export type SectionPart =
  | RectPart
  | CirclePart
  | TubePart
  | IShapePart
  | TeePart
  | ChannelPart
  | AnglePart
  | ZedPart
  | BoxPart
  | GeneralPart
  | RebarLayerPart

/**
 * part 形状的运行时清单（校验器与模板共用）。
 *
 * **不含 `polygon`**：v7 的自定义轮廓在 v8 的 part 里没有本文档阶段的支持
 * （轮廓点列放不进 part 的固定几何字段，且组合/纤维映射需要明确的部件语义）。
 * v8 文档里出现 `shape: 'polygon'` 时，校验器与设计插件都给出可读错误，
 * 不静默按矩形或箱形处理。
 */
export const SECTION_PART_SHAPES = [
  'rect',
  'circle',
  'circle-tube',
  'rect-tube',
  'I',
  'tee',
  'channel',
  'angle',
  'zed',
  'box',
  'general',
  'rebar-layer',
] as const

export type SectionPartShape = (typeof SECTION_PART_SHAPES)[number]

/** 组合类型：SRC / CFST；只影响规范验算与默认模板，不影响 parts 的通用语义。 */
export interface SectionCompositeMeta {
  readonly type: 'SRC' | 'CFST'
  /** 参考材料：换算截面以它的 E 为基准（缺省 = parts[0].materialId）。 */
  readonly referenceMaterialId?: string
  /** 约束模型（CFST）/ 组合作用或滑移模型（SRC）的规范参数。 */
  readonly code?: string
  readonly confinement?: string
  readonly slip?: string
}

/**
 * 框架截面（v8）：parts 组合。
 *
 * uniform = 恰好 1 个 part（普通均质截面，UI 的"形状 + 尺寸 + 材料"三步）；
 * composite = ≥2 个 part（SRC / CFST）。
 */
export interface FrameSection {
  /** 截面 id，如 `sec-1`；文档内唯一。 */
  readonly id: string
  readonly name: string
  readonly family: 'frame'
  readonly kind: 'uniform' | 'composite'
  readonly parts: readonly SectionPart[]
  readonly composite?: SectionCompositeMeta
  /**
   * 截面来源；省略视为手工填写。语义与 {@link StructMaterial.origin} 相同：
   * 只用于溯源与库导入去重，不驱动计算（ADR-0019 §二）。
   */
  readonly origin?: DefinitionOrigin
}

/**
 * 面截面（v8）：恰好 1 个 rect / circle part，`thickness` 与几何一致。
 *
 * 面刚度只需要 `E·t` / `E·t³/(12(1−ν²))`；part 的几何在这里只是**厚度来源**
 * 与材料归属，不是可当框架截面用的 `A/Iu/Iv/J`。
 *
 * ## 张拉膜预张力（`prestrainX` / `prestrainY`，P4-B）
 *
 * 只有 `surface.behavior = 'tension-membrane'` 的构件会读这两个字段；其它行为
 * 引用带预张力的面截面是**校验错误**（`surface-prestrain-requires-tension-membrane`），
 * 不静默忽略——否则用户以为设置了预张力、实际按零预张的壳/膜算。
 *
 * **口径（必须与内核一致）**：
 *
 *  - 它们是**面内初始（无应力）应变**，无量纲，沿面截面局部坐标 `x / y`
 *    （派生到单元后是单元局部 `e1 / e2`）；
 *  - **负值 = 预张**（与 `cable` 构件的 `prestrain` 同号）：无应力尺寸比几何
 *    尺寸短，受约束时产生拉应力；
 *  - 预张力（单位宽度，N/m）按材料弹性换算：
 *    等双轴预张 `εx₀ = εy₀ = −ε` 时 `N₀ = E·t·ε/(1−ν)`；
 *    单轴预张（`εy₀ = 0`）时 `N₀x = E·t·ε/(1−ν²)`。
 *    其中 `E` / `ν` 取 part 的 `materialId` 指向的材料，`t` 是 `thickness`；
 *  - 省略 = 0（无预张力）。缺省时文档逐位不变（不写键）。
 *  - 每一个分量必须有限且 `> −1`（`−1` 对应零尺寸的无应力长度）。
 */
export interface SurfaceSection {
  readonly id: string
  readonly name: string
  readonly family: 'surface'
  readonly kind: 'uniform'
  readonly parts: readonly SectionPart[]
  /** 板厚（米），必须与 part 几何一致。 */
  readonly thickness: number
  /**
   * 面内**初始（无应力）应变 x 分量**（无量纲，**负值 = 预张**）。
   *
   * 只有 `surface.behavior = 'tension-membrane'` 的构件会读它；见接口文档
   * "张拉膜预张力"的换算口径。省略 = 0。
   */
  readonly prestrainX?: number
  /**
   * 面内**初始（无应力）应变 y 分量**（无量纲，**负值 = 预张**）。省略 = 0。
   */
  readonly prestrainY?: number
}

/** 派生截面特性（ADR-0059 §4）。**不是文档真值**：加载 / 保存时由 parts 重算。 */
export interface DerivedSectionProperties {
  readonly A: number
  readonly centroid: readonly [number, number]
  /** 绕第 2 轴 v（高度方向）惯性矩（m⁴，SAP `I22`）。 */
  readonly Iv: number
  /** 绕第 3 轴 w（宽度方向）惯性矩（m⁴，SAP `I33`）。 */
  readonly Iw: number
  /** 扭转常数（近似，按组成）。 */
  readonly J: number
  readonly EA: number
  readonly EIv: number
  readonly EIw: number
  readonly GJ: number
  /** ρA 求和（kN/m，按 v9 的 density 单位）。 */
  readonly massPerLength: number
  readonly Asv: number
  readonly Asw: number
}

/**
 * 体块截面（v8）：体块没有 A/Iu/Iv 截面特性，但**仍然需要材料**。
 *
 * v7 的体块通过 `member.materialId` 取 E / ν / ρ；v8 删掉构件级材料后，
 * 体块的刚度来源必须也有一个"可引用的对象"。{@link FrameSection} 的
 * A/Iu/Iv/J 对三维实体没有意义，{@link SurfaceSection} 只表达厚度，两者都不
 * 服务体块——所以单列一族 `solid`：**只有一个 materialId**（见 ADR-0059 的
 * 体块口径与 P1-B 契约缺口裁决）。
 *
 * 它**不是**"体块截面特性"：不存几何、不存 A / I。体块的刚度只由材料 E/ν
 * 与 `vertices` 几何决定；这条定义存在的唯一目的是让"材料引用"有地方落，从而
 * 保持 `member` 只有 `sectionId` 一个定义引用（不把 `materialId` 加回构件）。
 */
export interface SolidSection {
  /** 截面 id，如 `sec-1`；与 frame / surface 截面共享一个 id 空间。 */
  readonly id: string
  readonly name: string
  readonly family: 'solid'
  /** 体块材料的引用（E / ν / density）；体块刚度只由它与顶点几何决定。 */
  readonly materialId: string
}

/**
 * v8 **索截面**：材料 + 面积，**不存 I / J**（索不传递弯矩与扭矩）。
 *
 * 索的力学参数只有两个几何 / 材料量：
 *  - `materialId` → `E`（轴向刚度）与 `density`（自重 / 质量）；
 *  - `area` → `A`（m²，必须 > 0）。
 *
 * 为什么单列一族而不是复用 `FrameSection`：
 *  - 框架截面的 `Iu/Iv/J` 对索没有意义，若借用框架截面，用户会被迫填一组假
 *    I/J，规范验算插件也可能把索当成受弯构件；
 *  - 索只需要"材料 + 面积"，分族能让校验器在打开文档时就拒绝
 *    "索构件引用了框架截面"这类错配，而不是到求解器才发现。
 *
 * 预应变（`prestrain`）是**构件级**属性（见 `DocumentMemberV8.prestrain`），
 * 不进截面：同一根索截面可以用于不同张拉力的索。
 */
export interface CableSection {
  /** 截面 id，如 `sec-1`；与 frame / surface / solid 截面共享一个 id 空间。 */
  readonly id: string
  readonly name: string
  readonly family: 'cable'
  /**
   * 材料引用（`StructMaterial`）；E / density 从这里取。
   *
   * 材料种类不限制为 steel：索也可以用其它材料（碳纤维索、铝绞线），
   * 但 E / density 必须是有效正数。
   */
  readonly materialId: string
  /** 截面面积（m²），必须 > 0。界面按 mm² / cm² 显示，存储仍是 m²。 */
  readonly area: number
}

/** 一条 v8 截面定义（四族）。 */
export type AnySection = FrameSection | SurfaceSection | SolidSection | CableSection

/** 运行时判别：一条截面定义是框架截面（按 `family` 字段，而不是字段存在性）。 */
export function isFrameSection(section: AnySection): section is FrameSection {
  return section.family === 'frame'
}

/** 运行时判别：一条截面定义是面截面（见 {@link isFrameSection}）。 */
export function isSurfaceSection(section: AnySection): section is SurfaceSection {
  return section.family === 'surface'
}

/** 运行时判别：一条截面定义是体块截面（见 {@link SolidSection}）。 */
export function isSolidSection(section: AnySection): section is SolidSection {
  return section.family === 'solid'
}

/** 运行时判别：一条截面定义是索截面（见 {@link CableSection}）。 */
export function isCableSection(section: AnySection): section is CableSection {
  return section.family === 'cable'
}

/** 构件端部标识：`i` = 第一个控制点，`j` = 最后一个控制点。 */
export const MEMBER_ENDS = ['i', 'j'] as const

export type MemberEnd = (typeof MEMBER_ENDS)[number]

/**
 * 支座锚定目标。
 *
 * 支座在力学上作用于**结点**，但结点是派生产物、编号随几何变化，
 * 工程层不能直接引用它。改用构件端点做锚，派生时自然落到共享结点上——
 * 语义等价于引入 joint 实体，成本低一个量级（ADR-0017 §七）。
 *
 * 将来可加 `{ readonly kind: 'joint'; readonly joint: number }`：
 * 那需要先让节点成为文档层一等实体，属于契约的 major 演进。
 */
export type SupportTarget = {
  readonly kind: 'member-end'
  readonly member: number
  readonly end: MemberEnd
}

/** 支座预设。 */
export const SUPPORT_PRESETS = [
  'fixed',
  'pinned',
  'roller',
  'spring',
  'one-way',
  'custom',
] as const

export type SupportPreset = (typeof SUPPORT_PRESETS)[number]

/**
 * 预设 → 固定自由度掩码的**唯一**映射（文档层与派生层共用）。
 *
 * 位序与 IR 一致：`[uX, uY, uZ, rX, rY, rZ]`。掩码本身只表达"哪些自由度被约束"，
 * **方向**由 {@link Support.axes} 决定：缺省时位序对应全局 `uX/uY/uZ/rX/rY/rZ`；
 * 给了局部轴时对应局部的三个平动 / 三个转动。
 *
 *  - `fixed` 六个自由度全固定；
 *  - `pinned` 只固定三个平动（转动自由，故掩码是 `0b111` 而非 `0b111111`）；
 *  - `roller` / `one-way` 只约束**第 3 个平动分量**（全局轴下是全局 Z；局部轴下
 *    是局部 z，即"沿斜面的法向"——45° 滚动支座的表达方式，ADR-0027）；
 *  - `spring` 不固定任何自由度，刚度由 `springs` 表达；
 *  - `custom` **没有默认掩码**：六个自由度由 `fixed` 显式给出（位序同上），
 *    因此本映射的类型是 `Exclude<SupportPreset, 'custom'>`，不是全量 Record。
 *    这是"两套真相"规则的唯一例外——自定义预设的掩码本身就是意图，
 *    没有可对照的唯一映射；校验器改为要求 `fixed` 必须给出且非空。
 *
 * TODO(方向性支座): **方向表示已由 ADR-0027 定案**（局部轴挂在支座上，
 * 见 {@link Support.axes}）；此处仍保留 TODO 只为记录未完成部分——单向受压
 * （`one-way` 的符号 / 受压判定）的数据字段尚未定义，v1 的 `one-way` 仍按
 * 双向约束解释，解除条件是对应字段进入本文档契约。
 */
export const SUPPORT_PRESET_FIXED: Readonly<
  Record<Exclude<SupportPreset, 'custom'>, number>
> = {
  fixed: 0b111111,
  pinned: 0b111,
  roller: 0b100,
  'one-way': 0b100,
  spring: 0,
}

/**
 * 预设的默认固定掩码；`custom` 返回 `undefined`（必须由文档显式给 `fixed`）。
 *
 * 供校验器 / store / 派生共用：三处都靠它区分"预设唯一映射"与"自定义掩码"，
 * 不再各写一份 `SUPPORT_PRESET_FIXED[preset]` 的类型收窄。
 */
export function supportPresetFixed(preset: SupportPreset): number | undefined {
  if (preset === 'custom') return undefined
  return SUPPORT_PRESET_FIXED[preset]
}

/**
 * 按自由度顺序排列的 6 个分量：`uX, uY, uZ, θX, θY, θZ`。
 *
 * 给弹簧刚度（N/m、N·m/rad）与沉降（m、rad）共用。
 */
export type SixDof = readonly [number, number, number, number, number, number]

/* ─────────────────────────── Link 属性库（v10 / ADR-0100） ─────────────────────────── */

/**
 * Link 属性类型枚举（SAP `LinkType` 的全套映射）。
 *
 * `linear` / `coupled-linear` 是线性类型；其余为非线性本构类型：
 * 线性分析 / 模态 / 反应谱 / 线性时程按 SAP 规则使用 `effectiveStiffness` 与
 * `effectiveDamping`，非线性分析（`nonlinear: true`）使用非线性参数。
 */
export const LINK_PROPERTY_TYPES = [
  'linear',
  'coupled-linear',
  'multi-linear-elastic',
  'multi-linear-plastic',
  'gap',
  'hook',
  'damper',
  'plastic-wen',
  'rubber-isolator',
  'high-damping-rubber-isolator',
  'friction-isolator',
  'tc-friction-isolator',
] as const

export type LinkPropertyType = (typeof LINK_PROPERTY_TYPES)[number]

/** Link 的 6 个局部自由度（SAP 的 U1/U2/U3/R1/R2/R3 顺序）。 */
export const LINK_DOFS = ['U1', 'U2', 'U3', 'R1', 'R2', 'R3'] as const

export type LinkDof = (typeof LINK_DOFS)[number]

/** 多线性力-位移曲线的一个点（位移 m / rad，力 N / N·m）。 */
export interface LinkCurvePoint {
  readonly displacement: number
  readonly force: number
}

/**
 * 单个局部自由度上的 Link 方向属性（SAP `01 - GENERAL` / `02 - LINEAR` 等表）。
 *
 * `effectiveStiffness` 必填：线性分析 / 模态 / 反应谱 / 线性时程一律使用它；
 * `effectiveDamping` 缺省 0。`nonlinear: true` 时非线性分析使用 `stiffness` /
 * `damping` / `curve` 等非线性参数（线性分析仍用 `effective*`）。
 */
export interface LinkDirectionalProps {
  /** SAP Fixed=Yes：该自由度相对变形被固结（内核按强约束实现，不能假装 k=0）。 */
  readonly fixed?: boolean
  /** 线性有效刚度（SAP Effective Stiffness；线性分析/模态/反应谱/线性时程使用）。 */
  readonly effectiveStiffness: number
  /** 线性有效阻尼（SAP Effective Damping；缺省 0）。 */
  readonly effectiveDamping?: number
  /** SAP Nonlinear=Yes：非线性分析使用非线性本构（线性分析仍用 effective*）。 */
  readonly nonlinear?: boolean
  /** 非线性初始/弹性刚度 k（缺省取 effectiveStiffness）。 */
  readonly stiffness?: number
  /** Damper 黏滞系数 C（N·(s/m)^α 或 N·m·(s/rad)^α）。 */
  readonly damping?: number
  /** Damper 速度指数 α（缺省 1）。 */
  readonly dampingExponent?: number
  /** multi-linear-elastic / multi-linear-plastic 曲线点列（位移严格升序）。 */
  readonly curve?: readonly LinkCurvePoint[]
  /** multi-linear-plastic 滞回模型。 */
  readonly hysteresis?: 'kinematic' | 'takeda' | 'pivot'
  /** Gap / Hook 初始开口（U: m；R: rad）。 */
  readonly opening?: number
  /** 塑性类型：屈服强度 Fy（N 或 N·m）。 */
  readonly yieldStrength?: number
  /** 塑性类型：屈服后刚度比 α。 */
  readonly postYieldStiffnessRatio?: number
  /** Plastic (Wen)：屈服指数 n（缺省 1）。 */
  readonly yieldExponent?: number
  /** 滞回退化参数（缺省 0/1，按类型文档）。 */
  readonly stiffnessDegradation?: number
  readonly strengthDegradation?: number
  /** 摩擦摆隔震参数（friction-isolator / tc-friction-isolator）。 */
  readonly radius?: number
  readonly frictionCoefficientSlow?: number
  readonly frictionCoefficientFast?: number
  readonly rateParameter?: number
  readonly uplift?: boolean
  readonly upliftClearance?: number
  /** T/C 摩擦摆 / 抗拉参数。 */
  readonly tensionStiffness?: number
  readonly tensionYieldStrength?: number
}

/** 频变属性（steady-state 使用）：频率严格升序，每个频率给 6×6 行主序矩阵。 */
export interface LinkFrequencyDependentProps {
  readonly frequencies: readonly number[]
  readonly stiffness: readonly (readonly number[])[]
  readonly damping: readonly (readonly number[])[]
}

/**
 * 一条 Link 属性定义（顶层 `linkProperties` 的元素）。
 *
 * `id` / `name` 文档内唯一；`directions` 按 {@link LINK_DOFS} 的 6 个局部自由度
 * 写方向属性。`coupled-linear` 使用 6×6 对称刚度 / 阻尼矩阵（行主序 36 个数）。
 */
export interface LinkPropertyDef {
  readonly id: string
  readonly name: string
  readonly type: LinkPropertyType
  /** 平动质量 kg（SAP Mass）。缺省 0。 */
  readonly mass?: number
  /** 自重 N（SAP Weight）。缺省 0。 */
  readonly weight?: number
  /** 转动惯量 [rx, ry, rz] kg·m²。缺省 [0,0,0]。 */
  readonly rotInertia?: readonly [number, number, number]
  /** 剪切变形参考长度 DefLength（m）。 */
  readonly defLength?: number
  /** 参考面积 DefArea（m²）。 */
  readonly defArea?: number
  /** P-Delta 参数 [PDM2I, PDM2J, PDM3I, PDM3J]。 */
  readonly pDelta?: readonly [number, number, number, number]
  /** 6 个局部自由度上的方向属性。 */
  readonly directions: Partial<Record<LinkDof, LinkDirectionalProps>>
  /** coupled-linear：6×6 对称刚度矩阵（行主序 36 个数，局部系）。 */
  readonly coupledStiffness?: readonly number[]
  /** coupled-linear：6×6 对称阻尼矩阵（行主序 36 个数）。 */
  readonly coupledDamping?: readonly number[]
  /** 频变属性（steady-state 使用）。 */
  readonly frequencyDependent?: LinkFrequencyDependentProps
}

/**
 * Link 构件的显式局部轴（零长 / 落地 Link）：给局部 x、y 方向向量，
 * 右手 z = x × y（内核负责正交化）。
 */
export interface LinkLocalAxes {
  /** 局部 1（u）轴方向向量（非零）。 */
  readonly x: Point3
  /** 局部 2（v）轴方向向量（非零，且与 x 不平行）。 */
  readonly y: Point3
}

/**
 * 局部轴基的判定容差：单位性、正交性、右手性**共用同一个** 1e-9。
 *
 * 1e-9 远大于单次浮点运算的舍入（~1e-16），又远小于工程上有意义的几何偏差；
 * **与 femrs 内核同口径**——两层用不同容差会出现"文档校验通过、内核拒绝"或
 * 反过来"内核接受、文档报错"，用户无法判断该信哪一层。
 *
 * 边界约定：残差**恰好等于** 1e-9 视为通过（判据写 `> 容差` 才报错）；
 * 行列式判据是 `≤ 容差`（+1e-9）视为退化 / 左手，因为合法右手基的行列式是 +1。
 */
export const LOCAL_AXES_TOLERANCE = 1e-9

/**
 * **结点局部坐标系**（ADR-0027 / ADR-0057）。
 *
 * 三行分别是**局部 x / y / z 轴在全局中的方向余弦**（旋转矩阵 R 的行 = 局部轴），
 * 因此三行必须是右手单位正交基：`x × y = z`、`|x| = |y| = |z| = 1`、两两点积为 0。
 *
 * 它挂在**结点**上（`Joint.csys`），同时决定三组分量的含义（ADR-0057 §2）：
 *  - `Joint.support.fixed / springs / settlement`；
 *  - `NodalLoadV7.components`（`direction: 'gravity'` 例外，恒全局）；
 *  - `DisplacementLoadV7.components`。
 *
 * 缺省 = 全局坐标轴。例：局部 x 取 45° 方向、`roller` 固定第 3 个平动，
 * 表达的就是"45° 斜面滚动支座"。
 *
 * 旋转口径：`v_global = Rᵀ·v_local` = `c_x·x + c_y·y + c_z·z`；力与力矩同为向量，
 * 右手单位基（det = +1）下力矩按同一变换旋转。
 *
 * 本类型**不引入第二套表示**：派生原样汇总成 IR 的 `AnalysisModel.nodeAxes`，
 * 适配层交给内核的结点旋转，任何一层都不重新构造 / 归一化轴基。
 */
export interface LocalAxes {
  /** 局部 x 轴在全局中的方向余弦。 */
  readonly x: Vector3
  /** 局部 y 轴在全局中的方向余弦。 */
  readonly y: Vector3
  /** 局部 z 轴在全局中的方向余弦。 */
  readonly z: Vector3
}

/** 三个有限数（长度恰为 3 的数组）。 */
function isFiniteTriple(value: unknown): value is Vector3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/**
 * 运行时形状守卫：`{ x, y, z }` 三个键都是长度 3 的有限数。
 *
 * **只查形状**，不查单位性 / 正交性 / 右手性——几何判据见
 * {@link localAxesResiduals}，两层（校验器与 store 入口守卫）共用同一份判定。
 */
export function isLocalAxesShape(value: unknown): value is LocalAxes {
  return (
    isRecordValue(value) &&
    isFiniteTriple(value['x']) &&
    isFiniteTriple(value['y']) &&
    isFiniteTriple(value['z'])
  )
}

/** 三维叉积。 */
function crossTriple(a: Vector3, b: Vector3): Vector3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** 三维点积。 */
function dotTriple(a: Vector3, b: Vector3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/**
 * 局部轴基的几何残差，供文档校验器写可操作文案、供 store 入口守卫拒绝。
 *
 * - `norms`：三行的长度（合法 ≈ 1）；
 * - `dots`：两两点积 `[x·y, y·z, z·x]`（合法 ≈ 0）；
 * - `determinant`：`x·(y×z)`（合法右手基 = +1，左手 = −1，退化 ≈ 0）。
 *
 * 调用方必须先过 {@link isLocalAxesShape}：非有限数会让残差变成 NaN，
 * 而 NaN 比较恒假会把坏轴基静默放行。
 */
export interface LocalAxesResiduals {
  readonly norms: Vector3
  readonly dots: Vector3
  readonly determinant: number
}

/** 计算局部轴基的几何残差（判定容差见 {@link LOCAL_AXES_TOLERANCE}）。 */
export function localAxesResiduals(axes: LocalAxes): LocalAxesResiduals {
  const { x, y, z } = axes
  return {
    norms: [Math.hypot(...x), Math.hypot(...y), Math.hypot(...z)],
    dots: [dotTriple(x, y), dotTriple(y, z), dotTriple(z, x)],
    determinant: dotTriple(x, crossTriple(y, z)),
  }
}

/**
 * 支座。
 *
 * `fixed` / `springs` 是 IR 层面的机械量；`preset` 是工程层的意图。
 * 两者都存是因为：预设让用户改得动，掩码让派生无歧义。
 * 掩码缺省时按 `SUPPORT_PRESET_FIXED` 由 `preset` 解析；**给了就必须与它一致**，
 * 否则校验器报 `support-mask-preset-mismatch`——两套真相会让派生结果
 * 取决于实现读了哪一边。`preset: 'custom'` 是唯一例外：它没有默认映射，
 * `fixed` 必填；校验器只要求掩码非空（`support-custom-empty`）。
 */
export interface Support {
  /** 支座编号，同一类实体中唯一，删除不复用。 */
  readonly id: number
  readonly target: SupportTarget
  readonly preset: SupportPreset
  /**
   * 固定自由度掩码（6 位，`0b111111` = 固接）。
   *
   * 缺省时由 `preset` 决定（`custom` **必须**给出）；给出时必须是 0–63 的整数。
   * `custom` 下可任意组合：仅转动、仅单个平动、混合都可以，只要非空
   * （至少一位被固定、或至少一个正弹簧、或非零沉降）。
   */
  readonly fixed?: number
  /** 弹簧刚度，6 个分量；`preset: 'spring'` 时必须给出。 */
  readonly springs?: SixDof
  /**
   * 支座沉降，6 个分量（m / rad），按 `uX, uY, uZ, θX, θY, θZ` 顺序。
   *
   * 正方向随 {@link Support.axes}：缺省（无局部轴）时沿该分量的**全局正方向**；
   * 给了 axes 时沿对应的**局部轴正方向**。向下沉降（全局 Z 向上、无 axes 时）
   * 请写 `-δ`。
   * 派生原样转写进 IR 的 `Restraint.settlement`，适配层再原样交给内核
   * `setConstraint`（内核按结点旋转把局部分量转成全局）——任何一层擅自翻转
   * 符号，反力都会变成反号。
   *
   * ⚠️ 这是**模型级**基线：所有工况共用。要按工况指定位移，请用荷载样式里的
   * {@link DisplacementLoad}（派生进 `LoadCase.prescribedDisplacements`）；
   * 同一结点同一自由度同时存在时，**工况值覆盖**模型级沉降（不是相加）。
   */
  readonly settlement?: SixDof
  /**
   * 约束方向的局部坐标轴（ADR-0027）；缺省 = 全局坐标轴。
   *
   * 给出后本支座的 `fixed` 掩码 / `springs` / `settlement` 分量含义全部变成
   * 该局部系（位序不变）。三行必须是右手单位正交基，校验器对形状、单位性、
   * 正交性、右手性分别报 `support-axes-invalid` / `-not-unit` /
   * `-not-orthogonal` / `-left-handed`，容差见 {@link LOCAL_AXES_TOLERANCE}。
   *
   * v6 形状里局部轴挂在**支座**上；v7 把它上移到结点（`Joint.csys`），
   * `documentV8FromCoordinates` 折叠时写进目标 joint 的 `csys`。
   */
  readonly axes?: LocalAxes
}

/**
 * 两个结点之间的**线性连接**（半刚性节点、隔震垫、阻尼器的弹性部分、垫块等）。
 *
 * ## 它不是构件
 *
 * Link 是**独立实体**，不是 `DocumentMember` 的一种 `kind`：
 *  - 没有截面、材料、自重、质量，也不参与"沿杆长离散"；
 *  - 不派生 `frame3d` / `shell4`，而是内核的 `link` 单元（零长度、全局坐标 6 个
 *    对角刚度、两个结点等值反号耦合）；
 *  - 不锚在构件端点上，而是**直接给两个坐标**（见 {@link DocumentLink.positions}）。
 *
 * 与 {@link Support.springs} 的区别：那是**结点到地面**的弹簧，Link 是**两个结点
 * 之间**的连接。同一对坐标既可用"一个结点 + 落地弹簧"表达，也可用"两个结点 +
 * Link"表达，两者在单自由度上给出等价结果（见求解器真机测试）。
 *
 * ## 它不能做什么（能力边界，必须与适配层同步）
 *
 *  - **不承受任何分布荷载**：内核 Link 没有 udl 入口，单元类型声明
 *    `loadComponents = 0` / `supportedLoadComponents = []`；派生不会给它挂单元荷载。
 *  - **不能模拟只受压/只受拉连接**：6 个刚度都是**线性双向**弹簧，正负位移都按
 *    `k·Δ` 传力，没有"间隙/压溃/单向"参数。需要单向行为时当前只有
 *    `Support.preset = 'one-way'`（且它本身也只是竖向约束掩码，不是非线性接触）。
 *  - **不能模拟摩擦/滞回**：没有屈服力、阻尼系数、间隙等参数。
 *  - **不能改变质量与自重**：Link 无质量、不产生自重，模态/时程的质量矩阵不受影响。
 *
 * ## 数值提示
 *
 * 用 `1e15` 之类的大刚度模拟刚接会恶化整体条件数（与相邻构件刚度量级差过大）。
 * 经验上弹性连接刚度与相邻构件刚度的量级差**不建议超过 3 个数量级**；真正的刚接
 * 请直接**共用结点**（构件端点坐标重合即自动合并），不要用大刚度 Link 冒充。
 */
export interface DocumentLink {
  /** Link 编号，同一类实体中唯一，删除不复用（与其它实体共用 `nextId` 高水位线）。 */
  readonly id: number
  /** 可选名称，只用于显示与溯源，不参与计算。 */
  readonly name?: string
  /**
   * 两个端点的坐标（米），顺序有意义：内核 `Δ = u₂ − u₁`，端力在两端等值反号。
   *
   * **为什么是坐标而不是结点 id**：文档层的结点是**派生产物**（构件的 `points` /
   * 板墙的 `corners` 按 `nodeKey` 合并），文档里没有独立的"结点实体"可供引用。
   * 用坐标对与现有"构件用 `points`、按容差合并结点"的机制一致：
   *  - 两个坐标各自按容差与既有结点合并：落在一根梁端点上就复用那个结点；
   *  - 都不重合时各自新建结点（隔离垫的两端通常就是这种"有距离"的情形）；
   *  - 两个坐标**量化到同一个结点**时，Link 派生成"同结点自连接"（内核允许，
   *    但刚度贡献为零——派生会给 warning 说明，见 `derive.ts`）。
   *
   * ⚠️ 因此**零长度半刚性节点**（梁端与柱端同坐标、只释放转动）当前**无法**用
   * 一个 Link 表达：两端会被合并成同一结点。变通做法是让两个坐标错开一个
   * 显著大于结点容差（默认 1e-6 m）的距离（例如 1 mm），内核不使用坐标，
   * 结果与严格零长度一致（见 `validate.ts` 对非线性铰接的同类建议）。
   */
  readonly positions: readonly [Point3, Point3]
  /**
   * **全局坐标**下 6 个对角刚度，顺序与分量：
   *
   * ```text
   * 下标：  0    1    2    3     4     5
   * 分量：  k1   k2   k3   k4    k5    k6
   * 方向：  X    Y    Z    绕X   绕Y   绕Z
   * 单位： N/m  N/m  N/m  N·m/rad N·m/rad N·m/rad
   * ```
   *
   * - `0` 表示该分量**不连接**（不是无穷大刚度）；
   * - 必须**有限且非负**：负刚度会让结构自激失稳，所以校验器报 error；
   * - 六个都 0 等于"建了一个什么都不连接的 Link"，校验器报 error；
   * - 刚度与两结点的相对位置**无关**（内核不使用坐标），所以不会因为坐标舍入
   *   导致"局部轴翻转"；代价是 `k4..k6` 是绕**全局** X/Y/Z 的转动刚度，
   *   不是绕杆轴/截面轴。
   *
   * ⚠️ 某个自由度只有 Link 刚度、没有其它构件/约束提供刚度时，整体矩阵会奇异
   * （内核报 `MATRIX_SINGULAR`）——这正是"`k = 0` = 不连接"的直接后果。
   */
  readonly stiffness: SixDof
  /**
   * 该连接所属的**通用编组**（`Group.membership === 'explicit'`）id 列表（P7.4）。
   *
   * ## 与构件同构，挂在**对象侧**
   *
   * 成员关系的单一真相源仍然是对象自身（ADR-0035 D2）：连接被删除时这一份
   * 引用随之消失，不需要任何"从组里清 id"的级联；删组时由 store 在同一条命令
   * 里把所有连接的该组去掉（校验再兜底报 `link-group-missing`）。若改成
   * `Group.linkIds`，删连接 / 删组两条路径就都要维护镜像，任何一处漏改都会让
   * "组里有几条连接"与"连接属于哪个组"永久分叉。
   *
   * ## 规范化与约束
   *
   * 写入时去重、升序、空数组合并成省略字段（与 `DocumentMember.groupIds` 同
   * 一口径，否则同一模型有两种逐位不同的 JSON）。引用的组必须存在且
   * `membership: 'explicit'`——把连接挂到 `resolved` 组上会让"成员到底存在
   * 哪里"出现两种解释。省略 = 不属于任何通用编组（旧文档逐位不变）。
   *
   * ## 边界：不参与施工阶段
   *
   * 连接不是可激活的单元：施工阶段按组展开只可能激活构件（ADR-0036）。
   * 含连接的组被 `activateGroups` / `deactivateGroups` 引用时，校验与派生都
   * **显式拒绝**并点名组与成员类型计数，而不是静默忽略这些连接。
   */
  readonly groupIds?: readonly number[]
}

/**
 * 刚性连接的**自由度顺序**：与内核 `addRigidLink` / `addMPC` 的分量顺序一致
 * （`uX,uY,uZ,θX,θY,θZ`），也是 6 位掩码的位序（bit0 = uX … bit5 = θZ）。
 *
 * 文档层只存**掩码**，不存自由度名数组：掩码与 IR / 内核逐位对应，少一层
 * "名字 → 位序"的翻译就不可能漂移；UI 把掩码展开成 6 个勾选框显示。
 */
export const RIGID_LINK_DOF_KEYS = ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'] as const

export type RigidLinkDof = (typeof RIGID_LINK_DOF_KEYS)[number]

/** 6 个自由度全绑定（`0b111111` = 63）：框架-框架刚接的默认值。 */
export const RIGID_LINK_DOFS_ALL = 0b111111

/** 只绑定 3 个平动（`0b111` = 7）：任一端是实体时的默认值（实体没有转动刚度）。 */
export const RIGID_LINK_DOFS_TRANSLATION = 0b111

/**
 * 刚性连接的**默认**自由度掩码。
 *
 * - 两端都是框架 / 面：6 个自由度（`u_slave = u_master`，含转动）；
 * - **任一端落在体块（实体）上**：3 个平动。实体结点没有转动自由度，把它的
 *   转动与框架转动绑在一起既没有物理意义、也不会传递弯矩（ADR-0030 D4 /
 *   ADR-0040 §4）；要"看起来有转动"必须显式给掩码，且仍不产生弯矩传递。
 *
 * 为什么允许"该默认值由几何决定"而不是让用户必须显式写：默认 6 用在
 * 实体-框架连接上会让用户以为已经刚接（实际只是把无刚度的转动自由度绑到框架上），
 * 这是**静默高估**连接刚度；默认 3 是保守且可解释的。
 */
export function defaultRigidLinkDofs(touchesSolid: boolean): number {
  return touchesSolid ? RIGID_LINK_DOFS_TRANSLATION : RIGID_LINK_DOFS_ALL
}

/**
 * 掩码 → 自由度下标数组（升序）。
 *
 * 只接受 1–63 的整数（位 0–5）：越界位、0、非整数都返回 `undefined`，
 * 由调用方（文档校验 / IR 校验 / store 入口）报错，不静默截断。
 */
export function rigidLinkDofList(mask: unknown): readonly number[] | undefined {
  if (typeof mask !== 'number' || !Number.isInteger(mask)) return undefined
  if (mask <= 0 || mask > RIGID_LINK_DOFS_ALL) return undefined
  const dofs: number[] = []
  for (let bit = 0; bit < RIGID_LINK_DOF_KEYS.length; bit += 1) {
    if ((mask & (1 << bit)) !== 0) dofs.push(bit)
  }
  return dofs
}

/**
 * 自由度下标数组 → 掩码（{@link rigidLinkDofList} 的逆）；非法下标抛异常。
 *
 * 供 IR（`AnalysisMpc.dofs` 是下标数组，避免再给 IR 定义第二套位序）与
 * 内核调用之间转换；派生层写 IR 用下标、文档层存掩码，两边靠这一对函数对齐。
 */
export function rigidLinkMaskOf(dofs: readonly number[]): number {
  let mask = 0
  for (const dof of dofs) {
    if (!Number.isInteger(dof) || dof < 0 || dof >= RIGID_LINK_DOF_KEYS.length) {
      throw new Error(
        `刚性连接的自由度下标 ${String(dof)} 非法：只接受 0–5（${RIGID_LINK_DOF_KEYS.join('/')}）。`,
      )
    }
    mask |= 1 << dof
  }
  return mask
}

/**
 * **刚性连接**（P5.2，ADR-0040）：把两个已派生结点上的自由度绑成相等
 * （`u_slave = u_master`），内部等价于每个自由度一条 MPC。
 *
 * ## 与 {@link DocumentLink} 的分工
 *
 * - Link 是**物理弹簧**（有刚度、参与刚度矩阵、可任意大小）；
 * - 刚性连接是**约束**（刚度无穷大、由内核 `addMPC` 表达），用来表达
 *   铰接 / 刚接 / 平动绑定这类运动学条件。
 *
 * 用大刚度 Link 冒充刚接会恶化整体条件数（见 {@link DocumentLink} 的说明），
 * 所以刚接必须走刚性连接。
 *
 * ## 为什么两端给**坐标**而不是构件端点
 *
 * 文档层的结点是派生产物；一个刚性连接的两端可能落在构件端点、体块顶点、
 * 或 Link 的某个端点上——用"构件 + 端"只能表达前一种。坐标是这些锚点的
 * **共同表示**，派生时按 {@link nodeKey} 容差落到**已派生结点**上。
 *
 * ## 零长度刚接：两坐标必须错开
 *
 * 两个坐标落在**同一个结点**上时它就是自连接（`u = u`，无意义），文档校验
 * 直接报 error。这与"两段框架共用结点"是同一件事——共结点即刚性连接，
 * 不需要再写一条刚性连接。
 *
 * 反过来，**同坐标的两个独立结点在当前文档层表达不出来**（结点按坐标合并）。
 * 要做"框架-实体平动刚接"，请让框架端点与实体顶点**错开一个大于结点容差**
 * （默认 1e-6 m）的距离（例如 1 mm），再用刚性连接把两个结点绑起来：
 * 内核的 `addMPC` 不使用坐标，误差只来自那 1 mm 的几何偏移（可以忽略，
 * 也可以在验收里显式给出理论值）。
 *
 * ## 两端结构类型与默认掩码
 *
 * 派生层按坐标判定每一端落在哪类构件上（体块 / 框架 / 面 / 未知）。
 * {@link DocumentRigidLink.dofs} 省略时：
 *  - 任一端落在**体块**上 → 3 个平动（实体没有转动刚度）；
 *  - 否则 → 6 个自由度。
 */
export interface DocumentRigidLink {
  /** 编号，与其它实体共用 `nextId` 高水位线；删除不复用。 */
  readonly id: number
  /** 可选名称，只用于显示与溯源。 */
  readonly name?: string
  /**
   * 两端坐标（米），顺序有意义：`positions[0]` = **master**（被依附端），
   * `positions[1]` = **slave**（被绑定端，其自由度 = master 同名自由度）。
   *
   * 内核的 MPC 以 slave 行为准（slave 方程被替换成约束）。两端都产生相同效果时
   * 顺序无关；但"从端已被支座固定"这类冲突只有 slave 端会报错（见校验文案），
   * 所以顺序在诊断上有意义。
   */
  readonly positions: readonly [Point3, Point3]
  /**
   * 6 位自由度掩码（bit0 = uX … bit5 = θZ），必须是 1–63 的整数；省略 = 默认。
   *
   * 只给 3 个平动（`0b111`）表达"平动刚接、转动释放"；给 6 个（`0b111111`）
   * 表达完整刚接。**实体端没有转动刚度**：给实体-框架连接包含转动位只会把
   * 框架转动绑到一个无刚度的自由度上，不会传递弯矩（文档校验给 warning）。
   */
  readonly dofs?: number
}

/**
 * **世界重力方向的单位向量**：力向量 = `q × GRAVITY_VECTOR`（`q > 0` 向下）。
 *
 * 这是 `direction: 'gravity'` 的**唯一符号来源**：nodal / line / surface 三条
 * 派生路径都从这里取方向，不在各自的 switch 里各写一遍 `-1`——三份符号必然
 * 漂移成"点荷载向下、面荷载向上"这种最难发现的错误。
 *
 * 约定：全局 `+Z` 向上（ADR-0021 §二），所以重力是 `(0, 0, -1)`。`global-Z` 的
 * 正向是 `+Z`（向上），两者**不是别名**：`global-Z, q = −W` 与
 * `gravity, q = +W` 表达同一个向下荷载，但文档语义不同。新文档应优先写
 * `gravity`，让"向下"由方向承担，而不是靠用户/AI 记住负号。
 */
export const GRAVITY_VECTOR = [0, 0, -1] as const

/**
 * 荷载方向。
 *
 * 数据清单 §2④ 对线荷载只列了 `local-y` / `local-z` / `global-Z`
 * （重力与竖向配重）；面荷载还要表达风压等水平作用，故这里统一给全六个方向，
 * 另加一个**派生型**方向 `gravity`。
 * 局部轴取向由派生规则按 ADR-0017 §八 的固定约定确定，不在文档里配置。
 *
 * ## `gravity`：方向由世界重力给出，不靠正负号
 *
 * `gravity` 的荷载向量恒为 `q × GRAVITY_VECTOR = (0, 0, −q)`，`q > 0` 向下、
 * 与全局 `+X/+Y` 无关。它**不是** `global-Z` 的别名：`global-Z` 的正向是
 * `+Z`（向上），要表达向下必须写负值；`gravity` 让方向本身携带符号，避免
 * 用户 / AI 猜 `q` 的正负。`temperature` / `strain` / `displacement` /
 * `face-pressure` **没有**方向字段，不适用 `gravity`（校验层对畸形输入报
 * `load-direction-kind-unsupported`）。
 *
 * ## 派生现状（必须与派生层同步）
 *
 *  - 结点荷载：分量形式直接写全局坐标分量（→ IR 结点力）；`direction: 'gravity'`
 *    形式由派生算出 `(0, 0, −q)`，与显式写 `fz = −q` 的 IR 逐位一致；
 *  - 线荷载：`local-x` / `local-y` / `local-z` 分别映射到单元荷载的分量 0/1/2；
 *    `global-*` 显式拒绝（派生层拿不到适配层的单元局部轴，折算不了）。
 *    `gravity` 按**共享的局部轴实现**（`frameAxes`，与内核 `frame3d::transform`
 *    同式）**完整分解**为 `qx/qy/qz`：横向 `qy/qz` 写进 `ElementLoad`；杆轴方向
 *    的分量（竖杆、斜杆）折算成**等效端节点力**（一致节点荷载；均布时两端各
 *    `qx·L/2`），写进 IR `forces` 并在 `LoadCase.equivalentLoads` 逐段记录
 *    `kind: 'line-axial'`。这是**静力等效**：节点平衡 / 总荷载一致，但杆件
 *    轴向内力分布是近似值（派生 `warnings` 以 `line-load-gravity-axial-equivalent`
 *    说明）。水平杆 `qx = 0`，IR 与 P283 逐位一致。注意 `frame3d` 适配层只声明
 *    支持分量 `[local-y, local-z]`，显式 `local-x` 仍会被拒绝（不自动等效）；
 *  - 面荷载（作用于板/墙 → `shell4`）：**七个方向全部接通**，单位一律 N/m²：
 *    - `local-x` / `local-y` → 面内牵引（膜荷载，分量 0/1），沿壳局部 `e1` / `e2`；
 *    - `local-z` → 法向压力（分量 2），`q = p`；
 *    - `global-Z` → 只取法向分量 `q = p_z·n_z`（竖向荷载的历史语义；竖墙投影为零
 *      时显式失败）；
 *    - `gravity` → 按壳局部系**完整三维投影**：`q1 = p·e1`、`q2 = p·e2`、
 *      `q3 = p·e3`（即 `q3 = −p·n_z`）。水平板 `q1 = q2 = 0`、`q > 0` 产生**向下**
 *      法向压力；**竖墙的重力全部落在墙面内**→ `q1/q2` 面内牵引，不再因
 *      `q3 ≈ 0` 失败；斜板三个分量都可能非零。plate / membrane 的能力边界不变
 *      （见下），投影出它们不能承受的分量时仍显式失败；
 *    - `global-X` / `global-Y` → 按壳局部系**完整投影**：`q1 = p·e1`、
 *      `q2 = p·e2`、`q3 = p·e3`。面内分量进膜荷载、法向分量进压力——只取面内会
 *      让"垂直于墙面的全局荷载"投影成 (0,0) 后静默消失。
 *
 *    壳的局部系与内核 `Shell4::local_frame` 同一算法：`e1` 沿 1→2 边、
 *    `e3 = normalize((p3−p1)×(p4−p2))`（节点 1→2→3→4 右手定则）、`e2 = e3×e1`。
 *    ⚠️ **`local-y` / `global-Y` 的方向依赖角点顺序**：同一块壳反转角点顺序时
 *    `e1` 不变、`e3/e2` 反号，于是 `q2`（与法向压力）反号。这是内核约定，
 *    派生层按真实 `corners` 顺序投影、不做"统一翻转"。
 *  - `load-only` 虚面导荷支持 `global-Z` / `local-z` / `gravity`：虚面不派生单元，
 *    面内牵引没有可施加的对象，派生层对它显式失败（与板/墙不是同一套能力）。
 *
 * 派生层遇到未接通的方向组合必须**显式拒绝**（报错或 `skipped` + 原因），
 * 不许静默丢弃——少施加一组荷载的结果会"看起来正常"却偏小。
 */
export const LOAD_DIRECTIONS = [
  'local-u',
  'local-v',
  'local-w',
  'global-X',
  'global-Y',
  'global-Z',
  'gravity',
] as const

export type LoadDirection = (typeof LOAD_DIRECTIONS)[number]

/**
 * 结点荷载（数据清单里的"点荷载"）。
 *
 * 锚在**构件端点**上：`member + end`，与支座用同一套锚定机制。
 * 派生时按端点坐标合并到共享结点，再映射成 IR 的结点力。
 *
 * 曾经考虑过把荷载锚在世界坐标上（"荷载跟位置、支座跟几何"），这个不对称是错的：
 * 坐标是**值**，构件一编辑就悬空——那正是坐标锚定支座被否掉的失败模式。
 * 文档层的引用必须指向**有身份的实体**，所以荷载与支座都锚构件端点，理由相同。
 *
 * 同一样式内、合并容差（`NODE_SNAP_TOLERANCE`）内落在同一物理结点的多条声明，
 * 会被校验器报 `nodal-load-conflict`，message 给出合并后的合力与涉及的
 * `(member, end)`。**校验器负责在派生前列出冲突；派生遇到冲突必须显式失败**，
 * 不静默累加、也不静默取其一。跨样式/跨工况重复（恒载一条、活载一条）是正常用法；
 * 但同一工况展开后若两个样式撞在同一结点，派生同样会显式失败——那是真实的重复施荷。
 *
 * 结点上的唯一性靠**创建时规范化**：UI / 工具在结点施荷时应选 `member id`
 * 最小的那个端点。文档层允许写任意端点，由校验器兜底报冲突。
 */
export interface NodalLoad {
  readonly kind: 'nodal'
  /** 施加所在的构件。 */
  readonly member: number
  /** 施加在构件的哪一端；`i` 是第一个控制点，`j` 是最后一个控制点。 */
  readonly end: MemberEnd
  /**
   * **分量形式**：全局坐标下的分量（N / N·m）；至少一个非零。
   *
   * 与 `direction: 'gravity'` **二选一**：同时给出是坏文档
   * （校验报 `nodal-load-form-conflict`）。两种形式都只描述"力向量是什么"，
   * 派生把它们统一成同一个 IR 结点力。
   */
  readonly components?: NodalLoadComponents
  /**
   * **重力方向形式**：力向量 = `q × GRAVITY_VECTOR` = `(0, 0, −q)`。
   *
   * 只允许 `'gravity'`；其它方向对结点荷载没有意义（结点力本来就是三个全局
   * 分量，不需要坐标系选择）。`q > 0` 向下，用户/AI 不必再猜 `fz` 的正负号。
   * 与 `components` 互斥：同时出现时校验显式失败，不猜"哪个优先"。
   */
  readonly direction?: 'gravity'
  /** 重力形式的荷载大小（N）；`q > 0` 向下。仅在 `direction: 'gravity'` 时有效。 */
  readonly q?: number
}

/**
 * 结点荷载的分量形式（全局坐标，N / N·m）。
 *
 * 单独命名而不是内联：`NodalLoad['components']` 在可选字段后会带上
 * `undefined`，消费方（导出的 CSV / 演示模型构造）需要这个不含 `undefined`
 * 的精确类型。
 */
export interface NodalLoadComponents {
  /** X 向力（N）。 */
  readonly fx?: number
  /** Y 向力（N）。 */
  readonly fy?: number
  /** Z 向力（N）。 */
  readonly fz?: number
  /** 绕 X 轴力矩（N·m）。 */
  readonly mx?: number
  /** 绕 Y 轴力矩（N·m）。 */
  readonly my?: number
  /** 绕 Z 轴力矩（N·m）。 */
  readonly mz?: number
}

/**
 * 线荷载（梁上分布荷载：均布 / 三角形 / 梯形）。
 *
 * ## 为什么是 `q` + 可选 `q2`，而不是 `q1` + `q2`
 *
 * `q` 是 v1 起的均布集度，历史文档、hash、既有测试与所有消费方都按这个键读。
 * 把 `q` 改名为 `q1` 会让旧文档静默变成"缺少集度"，必须做迁移；而迁移会改
 * 输入哈希、让所有已算结果过期——这类"纯改名"的代价不该由用户承担。
 * 所以约定 **`q` = i 端集度（`q1` 的兼容别名）**，`q2` 可选（缺省 = 均布）。
 *
 * ## 分布形式
 *
 * | 形式 | 写法 | 派生 |
 * |---|---|---|
 * | 均布 | `{ q }`（旧文档）或 `{ q, q2: q }` | IR `components` 一个值，无 `ramp` |
 * | 三角形 | `{ q: 0, q2: q }` / `{ q, q2: 0 }` | IR `components` + `ramp` |
 * | 梯形 | `{ q, q2 }`（`q ≠ q2`） | IR `components` + `ramp` |
 *
 * `q2` 缺省走**既有均布路径**（逐位兼容：旧 IR 形状、旧哈希、旧结果都不变）；
 * 给了 `q2` 时两条集度线性变化（i → j），适配层按内核
 * `setFrameLoad(id, axis, q1, q2)` 的梯形闭式施加。
 *
 * 方向允许 `local-y` / `local-z` 与 `gravity`；`global-*` 与 `local-x` 由派生层
 * 显式拒绝（`global-*` 拿不到适配层的单元局部轴；`local-x` 是轴向分布，frame3d
 * 没有该入口，且用户显式要"分布"时不自动等效）。`gravity` 对**任意方向**的杆件
 * 都可写：派生把世界重力完整分解 `qx/qy/qz`，横向进 `ElementLoad`，竖杆 / 斜杆
 * 的轴向分量折算成**等效端节点力**并写进 IR `equivalentLoads`（静力等效，杆件
 * 轴向内力分布是近似值）。水平杆 `qx = 0`，与旧行为逐位一致。
 */
export interface LineLoad {
  readonly kind: 'line'
  /** 作用构件 id。 */
  readonly member: number
  readonly direction: LoadDirection
  /**
   * **i 端**集度（N/m）。`direction: 'gravity'` 时 `q > 0` 向下；其余方向沿
   * `direction` 正向为正。
   *
   * 名字保持 `q` 而不是 `q1`：见接口说明，避免旧文档迁移与结果失效。
   */
  readonly q: number
  /**
   * **j 端**集度（N/m）；缺省 = `q`（均布）。
   *
   * 给出时与 `q` 线性变化（i → j）。派生层把 `q` 写入 IR `ElementLoad.components`、
   * `q2` 写入 `ElementLoad.ramp`，适配层据此调用内核 `setFrameLoad`。
   * 与 `q` 相同在语义上等价于均布，但**不会**被规范化删除——文档逐位保留用户
   * 输入，只有派生层把 `q2 === q` 当均布处理。
   */
  readonly q2?: number
}

/**
 * 面荷载的导荷目标（ADR-0077）。
 *
 * - `shell`：施加到面本身的壳 / 板 / 膜单元（缺省用于参与刚度的面）；
 * - `frames`：按单向 / 双向分配折成周边框架的线荷载；
 * - `joints`：按角点一致节点力直接作用到面角点（只产生三向力，不产生力矩）。
 */
export type SurfaceLoadTarget = 'shell' | 'frames' | 'joints'

/**
 * `target: 'frames'` 时的面荷载分配方式。
 *
 * - `one-way`：沿面积局部 1 轴按条带导荷（SAP 单向板语义）；
 * - `two-way`：按 SAP 双向板语义分配到各边（矩形 45°、三角形形心划分，
 *   其它四边形按最近边 / 角平分线推广）；
 * - `auto`：只用于旧文档的矩形自动单 / 双向兼容，新写入必须显式给出
 *   `one-way` 或 `two-way`。
 */
export type SurfaceLoadDistribution = 'one-way' | 'two-way' | 'auto'

/**
 * 面荷载的导荷设置；省略时保留旧文档默认：
 * `behavior='none'` → 到框架（`auto`），参与刚度的面 → 到壳。
 */
export const SURFACE_LOAD_TRANSFER_METHODS = ['perimeter', 'u2f'] as const
export type SurfaceLoadTransferMethod = (typeof SURFACE_LOAD_TRANSFER_METHODS)[number]

export interface SurfaceLoadTransfer {
  readonly target: SurfaceLoadTarget
  /** 仅 `target='frames'` 允许；`auto` 仅用于旧文档兼容。 */
  readonly distribution?: SurfaceLoadDistribution
  /**
   * 导荷算法（ADR-0098），可选，缺省等价 `'perimeter'`：
   *  - `'perimeter'`：ADR-0077 包边共线梁导荷（`target: 'frames'`）；
   *  - `'u2f'`：SAP 式导荷网格 U2F 节点等效导荷（配 `target: 'frames'`），把面压力
   *    按三角剖分精确守恒权重 + 孤儿移轴力偶折算为承载节点力，不要求虚面边共线包边梁，
   *    也不参与包边切分预检与切分细分。
   */
  readonly method?: SurfaceLoadTransferMethod
}

/** 面荷载（楼面 / 墙面）。 */
export interface SurfaceLoad {
  readonly kind: 'surface'
  /** 作用构件 id（板 / 墙）。 */
  readonly member: number
  readonly direction: LoadDirection
  /**
   * 面荷载集度（N/m²）。`direction: 'gravity'` 时 `q > 0` 向下，由派生按壳局部系
   * **完整三维投影** `q1/q2/q3`：水平板产生向下法向压力；竖墙的重力落在墙面内，
   * 成为面内牵引（q1/q2），不再因法向分量为 0 失败；斜板三个分量都可能非零。
   * 其余方向沿 `direction` 正向为正。
   */
  readonly q: number
  /**
   * 该条荷载的导荷目标 / 分布（ADR-0077，按荷载指派而不是按面行为）。
   *
   * 省略 = 旧文档默认（`behavior='none'` 到框架 / `auto`，其余到壳）。
   * 同一块面可以按不同荷载样式分别选择到壳、到框架或到角点：
   *  - `target='shell'` 要求面参与刚度（`behavior='none'` 时显式失败）；
   *  - `target='frames'` 可按 `distribution` 显式指定 `one-way` / `two-way`；
   *  - `target='joints'` 不接收 `distribution`，按角点一致节点力施加。
   */
  readonly transfer?: SurfaceLoadTransfer
}

/**
 * **温度荷载**（均匀升温 / 温度梯度）。
 *
 * ## 为什么单独一个条目，而不是复用 `LineLoad`
 *
 * 温度产生的不是"力"，而是**约束应变（初应变）**：自由时内力为零、被约束时才
 * 有内力。`LineLoad.q` 的单位是 N/m，混进来会让每个消费方（派生、适配层、
 * 计算书、导荷）都要分支判断"这条线荷载的 q 到底是集度还是温差"——同一个类型
 * 两种语义，必然有一处忘记分支，把温差当 N/m 加进外力。所以它是独立的 `kind`。
 *
 * ## 单位与字段
 *
 * - `dtUniform`：**均匀升温**（K），沿截面高度 / 板厚为常数；负值表示降温。
 * - `dtGradient`：**温度梯度**（K），缺省 0。方向是**单元局部 +z**（3D frame）
 *   或**壳法向 +n**（shell4）：`dtGradient = T(+z) − T(−z)`，正值表示 +z 侧更热。
 *
 *   ⚠️ 文档层不暴露局部轴，**故意不使用 `T_top` / `T_bottom`**：对水平梁"上侧"
 *   还能理解，但对斜杆、竖柱、绕轴转过的截面（`member.beta` / `principalAngle`），
 *   "上侧"到底指截面高度方向还是杆轴方向会产生歧义。这里直接采用内核的局部轴
 *   语义，并由派生层在使用处提示方向；用户需要保证自己对局部 +z 的理解与模型一致。
 *
 * - `alpha`：线膨胀系数（1/K）。**缺省取构件材料 `MaterialDef.alphaT`**；
 *   两者都给时以这里的显式值为准（见派生层，附 warning 说明覆盖）。
 *   两者都没有 → 派生显式失败，不猜一个 α。
 *
 * ## 参与系数
 *
 * 工况对样式引用时的 `factor` **会乘到 `dtUniform` / `dtGradient` 上**（温度效应
 * 对温差线性，等价于缩放温差），不乘到 `alpha` 上。负系数等于整体反向。
 *
 * ## 支持范围（派生层显式拒绝，不静默忽略）
 *
 * - 只有 **梁 / 柱 → frame3d** 与 **板 / 墙 → shell4** 能承受温度荷载；
 * - 温度梯度对 frame 需要**截面高度**（`SectionProperties.h`，或形状参数可算出的
 *   高度）；壳的梯度沿板厚，用 `params.thickness`；
 * - 截面相对单元轴转过一个角（`beta + principalAngle ≠ 0`）时，名义高度不再是沿
 *   局部 +z 的深度，派生显式拒绝温度梯度；
 * - 同一工况里同一单元只能有一条温度荷载（`setElementTemperature` 是覆盖语义），
 *   重复会让后一条静默覆盖前一条，派生显式失败并要求合并。
 *
 * 这些规则都落在**派生层**（不是文档校验层）的执行路径上：文档校验只负责
 * "字段本身是否可解释"，"这个截面/单元能不能算"由派生给出可操作的失败原因。
 */
export interface TemperatureLoad {
  readonly kind: 'temperature'
  /** 施加所在的构件 id（梁 / 柱 / 板 / 墙）。 */
  readonly member: number
  /**
   * **显式忽略**：`true` 时这条温度荷载不参与任何工况派生 / 求解。
   *
   * 只影响温度 / 应变荷载；缺省 = 正常参与。该字段用于把"当前单元无法承受
   * 这条荷载"从阻断性的派生错误降级为用户明确选择的可恢复状态，而不是
   * 自动静默丢弃：文档校验会给出 warning，界面显示"已忽略"，结果不再包含
   * 该条荷载；设计验算仍按其余有效荷载结果进行，由用户判断是否接受少算。
   *
   * 取消忽略（删除字段或置 `false`）后重新按正常规则校验 / 派生。
   */
  readonly ignored?: boolean
  /** 均匀升温 Δt（K）；负值为降温。 */
  readonly dtUniform: number
  /**
   * 温度梯度 ΔT（K）：`T(局部 +z) − T(局部 −z)`，缺省 0（无梯度）。
   *
   * frame3d 沿截面高度（局部 +z，绕 y 弯曲）；shell4 沿板厚（法向）。
   * 正值 = +z / 法向正侧更热。方向语义见接口说明。
   */
  readonly dtGradient?: number
  /**
   * 线膨胀系数 α（1/K）；缺省取构件材料的 `alphaT`。
   *
   * 显式给出时必须是正的有限数；与材料值不同会覆盖材料值（派生报告 warning）。
   */
  readonly alpha?: number
}

/**
 * **应变荷载**（均匀初始应变 / 等效预应力）。
 *
 * ## 为什么是独立条目
 *
 * 与温度荷载同一个理由：`ε0` 是**无应力初始应变**（无量纲），不是外力。
 * 它产生的是约束应变，自由时无应力、受约束时才有轴力；把它折成结点力需要
 * 先算固端力，等于在派生层重做一遍内核的初应变本构，"自由伸长"会直接算错。
 *
 * ## 单位与符号
 *
 * - `eps0`：沿杆长**均匀**的初始应变（无量纲），负值 = 无应力长度更短（预张），
 *   正值 = 预压；与内核 `Frame3D::with_initial_strain` 的约定一致；
 * - 只支持**沿杆长常数**：沿截面高度的梯度是曲率，不属于初始应变（那由
 *   {@link TemperatureLoad} 的 `dtGradient` 表达）。
 *
 * ## 参与系数
 *
 * 工况对样式引用时的 `factor` **会乘到 `eps0` 上**（应变对初应变线性），
 * 负系数等于整体反向。
 *
 * ## 支持范围（派生层显式拒绝，不静默忽略）
 *
 * - 本类型（标量 `eps0`）只给派生为线性 `frame3d` 的梁 / 柱；共旋 / 集中塑性铰 /
 *   Link / 桁架 / 实体都显式失败（内核 `setElementInitialStrain` 只对
 *   Frame2D / Frame3D / Truss / Cable 实现）。壳 / 膜的面内初始应变是另一个形态
 *   {@link SurfaceStrainLoad}（`eps` 三分量，内核 `setElementInitialStrain2D`）；
 * - 同一工况里同一单元只能有一条应变荷载（内核 `setElementInitialStrain` 是
 *   **覆盖**语义），重复会让后一条静默覆盖前一条，派生显式失败并要求合并；
 * - `eps0 = 0` 不产生任何作用，作为"存在但不生效"的状态显式拒绝。
 *
 * 与温度荷载**可共存**：内核把两者各自的一致节点荷载相加
 * （`ε_eff = α·Δt + ε0`），IR 也放在两个独立字段里，互不覆盖。
 */
export interface StrainLoad {
  readonly kind: 'strain'
  /** 施加所在的构件 id（梁 / 柱）。 */
  readonly member: number
  /**
   * **显式忽略**：`true` 时这条应变荷载不参与任何工况派生 / 求解。
   *
   * 与 {@link TemperatureLoad.ignored} 同口径；只影响温度 / 应变荷载。
   * 取消忽略后重新按正常规则校验 / 派生。
   */
  readonly ignored?: boolean
  /** 沿杆长均匀的初始（无应力）应变，无量纲；负值 = 预张，正值 = 预压。 */
  readonly eps0: number
}

/**
 * **面应变荷载**：面 / 壳单元的**膜内初始（无应力）应变**（v7）。
 *
 * 与 frame 的 {@link StrainLoad} **共用 `kind: 'strain'`**、二选一：
 *  - frame 只给标量 `eps0`（沿杆长均匀）；
 *  - 面 / 壳只给三分量 `eps`（面内膜应变场），没有 `eps0`。
 *
 * 共用 kind 而不是新增 `kind: 'surface-strain'`：两者是**同一个物理量**
 * （无应力初始应变）在两类单元上的不同表示，分样式 / 分工况 / 分组合时应当
 * 一起选、一起删；拆成两个 kind 会让"把预应力从梁改到板上"变成换类型。
 *
 * ## 分量与局部轴
 *
 * `eps = [εx, εy, γxy]`，**全部无量纲**（`γxy` 是工程剪应变）：
 *  - 分量在**壳单元局部轴**上：`εx` 沿 `e1`、`εy` 沿 `e2`、`γxy` 是 `e1`–`e2`
 *    的工程剪应变；
 *  - `e1` / `e2` / `e3` 由内核按单元结点顺序定（`e1 = normalize(p2−p1)`、
 *    `e3 = normalize((p3−p1)×(p4−p2))`、`e2 = e3×e1`），与面荷载 / 温度荷载
 *    的局部系**同一套**；
 *  - 求解时按**单元局部轴**原样交给内核
 *    `setElementInitialStrain2D(element, εx, εy, γxy)`，派生层不做任何投影 / 旋转。
 *
 * 这是**无应力应变**：自由面只产生 `u = ε0·x` 式的自由变形、应力为零；
 * 受约束时才有内力。与温度荷载数学等价（`ε0 ↔ α·Δt`）但独立累加、互不覆盖。
 *
 * ## 支持范围（派生 / IR 校验 / 适配层显式拒绝，不静默忽略）
 *
 * 内核 `setElementInitialStrain2D` 只对 `shell4` / `shell3` / `membrane4` /
 * `membrane3` 实现；**纯弯板**（`plate4` / `plate3`，没有膜自由度）显式拒绝并
 * 说明原因。只导荷面（`behavior: 'none'`）不派生单元，同样拒绝。
 *
 * ## 重复与变化
 *
 * 同一工况同一单元只能有一条（内核入口是**覆盖**语义）；同一构件的多个壳 / 膜
 * 单元各收到一份**相同**的应变（原样展开，不做面积 / 长度折算）。工况对样式的
 * 系数会乘到三个分量上。
 */
export interface SurfaceStrainLoad {
  readonly kind: 'strain'
  /** 施加所在的面构件 id（壳 / 板 / 膜）。 */
  readonly member: number
  /**
   * **显式忽略**：`true` 时这条面内初始应变不参与任何工况派生 / 求解。
   *
   * 与 {@link TemperatureLoad.ignored} 同口径；只影响温度 / 应变荷载。
   * 取消忽略后重新按正常规则校验 / 派生。
   */
  readonly ignored?: boolean
  /** 面内初始应变 `[εx, εy, γxy]`（无量纲），分量在壳单元局部轴。 */
  readonly eps: readonly [number, number, number]
}

/**
 * 强制节点位移（指定位移 / 支座移动）六个分量的键，顺序与 IR 自由度一致。
 *
 * 前三个是平动（m），后三个是转动（rad）。与 {@link NodalLoad} 的六个分量
 * **键名不同**（`ux…` 而不是 `fx…`）是刻意的：位移与力是两种物理量，
 * 共用一个结构会让"把 0.01 m 写成 0.01 N"这种错在类型层面看不出来。
 */
export const DISPLACEMENT_COMPONENT_KEYS = ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'] as const

/**
 * **强制节点位移**（指定位移 / 支座移动）。
 *
 * ## 为什么挂在构件端点上
 *
 * 与 {@link NodalLoad} 完全相同：文档层没有结点实体，结点号是派生产物。
 * 荷载锚在 `member + end`，派生时按端点坐标落到共享结点（同坐标多构件按
 * **member id 最小、`i` 优先**规范化，与结点荷载的约定一致）。
 *
 * ## 为什么按工况而不是模型级
 *
 * 模型级 `Support.settlement` 是"这个支座永久移动了"，所有工况共用；
 * 而"本工况把柱顶推到 0.01 m"是**加载过程**，不同工况的位移不同。
 * 因此它是荷载样式里的一条 `Load`，随样式 → 工况的 `factor` 缩放，
 * 派生进每条工况自己的 `prescribedDisplacements`，**不写进模型级 restraints**。
 *
 * ## 单位与符号
 *
 * - 平动 `ux / uy / uz`：m，沿**全局**坐标正方向（与 `NodalLoad` 同一套全局约定）；
 * - 转动 `rx / ry / rz`：rad，绕全局 X / Y / Z 轴正方向（右手定则）。
 *
 * 转动自由度只在 `dofs = 6` 的模型里存在；`dofs = 3` 时给出非零转动分量
 * 派生显式失败（不做静默截断）。
 *
 * ## 参与系数
 *
 * 工况对样式引用时的 `factor` **会乘到六个分量上**（位移对系数线性）。
 * 同一工况内同一结点同一自由度上的多来源位移**按系数线性累加**——
 * 这与结点荷载"重复即冲突"不同：指定位移是线性边条件，代数相加有明确
 * 物理意义（0.01 + 0.005 = 0.015 m），而两份结点力相加只是"合力"。
 *
 * ## 与模型级沉降的关系
 *
 * 同一结点同一自由度同时有 `Support.settlement` 与工况强制位移时，
 * **工况值覆盖**该自由度（内核 `setConstraint` 是覆盖语义，不是叠加）。
 * 模型级沉降仍是"所有工况的基线"，工况值只在该工况里改写它。
 *
 * ## 支持范围（派生层显式拒绝，不静默忽略）
 *
 * - 只允许**框架构件**（`frame`）的端点：面 / 体块的角点自由度语义不同
 *   （壳的转动自由度是法向转角，与 frame 的全局转角不是一回事），
 *   混用会得到"看起来在约束、实际约束错了方向"的结果；
 * - 只有 `linear-static`（以及同为线性单元的 `p-delta`）支持；
 *   非线性 / 弧长 / 模态 / 时程 / 阶段 / 反应谱显式拒绝（见派生层与 IR 校验）；
 * - 同一结点同一自由度既挂**非零弹簧**又给强制位移 → 显式失败（内核会报
 *   `INVALID_MODEL`，适配层给出可读原因）；
 * - `components` 至少一个非零；未给的分量 = 0。
 */
export interface DisplacementLoad {
  readonly kind: 'displacement'
  /** 构件 id（锚在该构件的 i / j 端）。 */
  readonly member: number
  /** 构件端部：`i` = 第一个控制点，`j` = 最后一个控制点。 */
  readonly end: MemberEnd
  /**
   * 全局坐标下的位移分量：平动 m、转动 rad。至少一个非零；未给 = 0。
   */
  readonly components: {
    /** 全局 X 向平动（m）。 */
    readonly ux?: number
    /** 全局 Y 向平动（m）。 */
    readonly uy?: number
    /** 全局 Z 向平动（m）。 */
    readonly uz?: number
    /** 绕全局 X 轴转动（rad）。 */
    readonly rx?: number
    /** 绕全局 Y 轴转动（rad）。 */
    readonly ry?: number
    /** 绕全局 Z 轴转动（rad）。 */
    readonly rz?: number
  }
}

/**
 * **实体面压力荷载**（P5.2，ADR-0040）：作用在体块的一个**面**上，正 `q` 沿外法向。
 *
 * ## 为什么是独立 `kind`，而不是扩展 {@link SurfaceLoad}
 *
 * 面荷载（`kind: 'surface'`）的语义是"沿某个方向的面集度"（`direction: global-Z` 等），
 * 由派生层投影成壳的局部三分量；而实体面压力是**沿该面外法向**的标量，面编号本身
 * 就是方向（内核 `setHex8FacePressure(id, face, q)` / `setTet4FacePressure`），
 * 没有第二个方向字段。把两者并进一个结构会出现"给实体填 `direction: 'local-x'`
 * 是什么意思"这类无法回答的状态；而给 `SurfaceLoad` 加一个"面号"又会让壳的
 * 消费方都要判断"这条面荷载是壳还是实体"。
 *
 * ## 面编号与结点顺序
 *
 * 面编号从 **1** 开始，顺序**即内核约定**（见 femrs `docs/solid-elements.md` §2.3）：
 *
 * ```text
 * hex8 / hex8_tl（6 个面）
 *   1: ζ=−1 [1,4,3,2]   2: ζ=+1 [5,6,7,8]   3: η=−1 [1,2,6,5]
 *   4: η=+1 [4,8,7,3]   5: ξ=−1 [1,5,8,4]   6: ξ=+1 [2,3,7,6]
 * tet4（4 个面；面 i 的对顶点是顶点 i）
 *   1: 对顶点 1 [2,3,4]  2: 对顶点 2 [1,4,3]  3: 对顶点 3 [1,2,4]  4: 对顶点 4 [1,3,2]
 * ```
 *
 * 结点顺序满足右手定则指向**外法向**，因此 `q > 0` 恒为把该面向外推（拉为正的口径）。
 * 面编号的合法范围由**派生出的单元类型**决定（hex8 / hex8-tl：1–6；tet4：1–4），
 * 文档校验按体块的顶点数（4 → tet4、8 → hex8）判定；派生与 IR 校验再各挡一次。
 *
 * ## 分析范围
 *
 * 面压力是**死荷载**（按初始构形面积，方向与大小不随变形改变）：
 *  - 线性静力 / 非线性静力 / 弧长：✅（`hex8` / `hex8-tl` / `tet4`）；
 *  - 模态：面压力的等效节点力是静力荷载，模态不消费它——文档校验显式拒绝
 *    （不让"加了压力"与"没加"的频率结果相同却不报错）；
 *  - 屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段：实体本身就在这些路径被拒绝，
 *    面压力随之一并拒绝。
 *
 * ## 单位
 *
 * `q` 是**面集度** N/m²（不是线荷载）；界面层显示 kN/m² 时自行换算。
 */
export interface FacePressureLoad {
  readonly kind: 'face-pressure'
  /** 作用体块构件 id（必须 `kind === 'solid'`）。 */
  readonly member: number
  /** 面编号，从 **1** 开始；范围由顶点数决定（8 → 1–6，4 → 1–4）。 */
  readonly face: number
  /** 面压力集度（N/m²），正 `q` 沿该面**外法向**（拉为正）。 */
  readonly q: number
}

/**
 * 荷载条目的可辨识联合。
 *
 * 每种荷载只携带**施加结果**；取值依据（基本风压、场地类别……）不是荷载条目，
 * 归特化/规范插件，生成时写进 provenance（数据清单 §4.2）。
 *
 * 温度荷载、应变荷载与强制节点位移虽然也是"施加结果"，但它们不是外力，
 * 因此各自单独一支（见 {@link TemperatureLoad} / {@link StrainLoad} /
 * {@link DisplacementLoad}），不混进 `components` / `q`。
 *
 * 实体面压力同样单独一支（见 {@link FacePressureLoad}）：它的方向由**面编号**
 * 决定，没有 `direction` 字段，塞进 `SurfaceLoad` 会造出无法解释的状态。
 */
export type Load =
  | NodalLoad
  | LineLoad
  | SurfaceLoad
  | FacePressureLoad
  | TemperatureLoad
  | StrainLoad
  | SurfaceStrainLoad
  | DisplacementLoad

/**
 * 荷载种类。取数据清单 §2④ 的集合。
 *
 * 种类属于**荷载样式**而不是工况：`dead` / `live` / `wind` 描述的是
 * "这组荷载本身是什么"，同一组恒载样式可以在恒载工况、标准组合工况里
 * 按不同系数复用（SAP2000/ETABS 的 `Load Pattern → Load Case → Combination`）。
 *
 * ## 当前实现状态
 *
 * 八种 kind **全部保留**：未实现的两种是未来能力的占位，删掉会让文档无法表达
 * "我要做预应力 / 移动荷载但还没做"。拒绝**分两层**，不在类型层——类型层删值
 * 等于连"记录意图"都做不到：
 *
 *  - **文档校验层**（`validateProjectDocument`）只报 warning：文档仍可打开、可编辑，
 *    用户能进界面把 kind 改成 `dead` 来修复。若这里报 error，
 *    `StructModelStore.from()` 会拒绝打开，用户永远进不去改——"要修文档必须先打开"；
 *  - **派生层**（`derive.ts`）报 error：任何求解路径都拒绝，绝不把未实现的种类
 *    当外力算。派生不依赖文档校验，这是最后一道闸。
 *
 * 一句话：**error 拦"算"，warning 拦"信"。**
 *
 * | `kind` | 派生机制 | 被工况引用时 |
 * |---|---|---|
 * | `dead` / `live` / `wind` / `snow` | 有：结点力 / 线荷载 / 面荷载 | 正常参与计算 |
 * | `seismic` | 仅等效：可用 `NodalLoad` 手动施加等效地震力（如底部剪力法） | **warning** `pattern-kind-seismic-manual-only`（没有反应谱 / 时程地面运动） |
 * | `temperature` | 有：`TemperatureLoad` → IR `temperatureLoads`（约束应变，不是外力） | 正常参与计算（均匀升温 / 梯度；α 与截面高度的规则见派生层） |
 * | 任意样式（`StrainLoad` / `SurfaceStrainLoad` 与样式 kind 无关） | 有：杆系 `StrainLoad` → IR `initialStrainLoads`；面 `SurfaceStrainLoad` → IR `initialStrain2DLoads`（都是初应变，不是外力） | 正常参与计算（杆系仅线性 frame3d、面仅壳 / 膜；重复与单元类型由派生层拒绝） |
 * | `prestress` | 无：需要初应变 / 索单元 | **warning** `pattern-kind-not-implemented` + **派生期 error** |
 * | `moving` | 无：需要影响线 / 移动荷载工况 | **warning** `pattern-kind-not-implemented` + **派生期 error** |
 *
 * **未被任何工况引用的样式不报**：它不进入派生，用户可以先建样式、后接工况；
 * 拦下来只会让"正在编辑"的文档无谓地打不开。
 */
export const LOAD_CASE_KINDS = [
  'dead',
  'live',
  'wind',
  'snow',
  'seismic',
  'temperature',
  'prestress',
  'moving',
] as const

export type LoadCaseKind = (typeof LOAD_CASE_KINDS)[number]

/**
 * 有枚举、但**当前没有荷载机制**的 kind。
 *
 * 两种都不是"参数还没填"，而是**物理模型不同**：预应力需要初应变 / 索单元，
 * 移动荷载需要影响线。把它们当外力施加不会报错，只会算出一个"看起来正常、
 * 物理是错的"结果——所以必须拦住，但**拦在哪一层决定了用户能不能自己修好**：
 *
 *  - 文档校验层（`validate-document.ts`）报 **warning**：能打开、能编辑，
 *    用户可以把 kind 改成 `dead`；
 *  - 派生层（`derive.ts`）报 **error**：任何求解路径都拒绝。
 *
 * 清单放在这里（而不是各自复制一份）是为了让两层共用同一个来源：新增一个
 * "有词无实现"的 kind 时只改这一处，不会出现"校验放行、派生当外力算"的缺口。
 *
 * `temperature` **已不在清单里**：它有独立荷载条目 {@link TemperatureLoad}，
 * 派生写进 IR 的 `temperatureLoads`，由内核按约束应变求解（不再当外力）。
 * 应变荷载 {@link StrainLoad} 同理写进 `initialStrainLoads`，它也不是外力。
 */
export const NOT_IMPLEMENTED_PATTERN_KINDS = ['prestress', 'moving'] as const

export type NotImplementedPatternKind = (typeof NOT_IMPLEMENTED_PATTERN_KINDS)[number]

/**
 * 荷载样式：**一组可复用的荷载**。
 *
 * 样式是文档层的第三级：`样式 → 工况 → 组合`。
 *  - 样式持有实际荷载（`loads`）与自重系数（`selfWeightMultiplier`）以及种类；
 *  - 工况只表达"引用哪些样式、各乘多少系数"；
 *  - 组合仍是"工况的线性加权"。
 *
 * 为什么必须拆出这一层：同一批风荷载要在「风载工况」「标准组合」「施工工况」
 * 里以不同折减系数出现。把荷载写在工况里，就只能复制多份工况，
 * 改一处漏一处；复制出来的几份迟早会漂移成不同的荷载。
 *
 * `loads` 与 v1 的 `DocumentLoadCase.loads` 完全同形、同语义；
 * 派生时按工况的 {@link LoadPatternRef.factor} 缩放后展开到 IR。
 */
export interface LoadPattern {
  /** 样式编号，同一类实体中唯一，删除不复用。 */
  readonly id: number
  readonly name: string
  /** 这组荷载是恒载 / 活载 / 风载……（v1 里这个字段在工况上）。 */
  readonly kind: LoadCaseKind
  /**
   * 自重系数（v1 里是工况的 `gravity`）。
   *
   * `1` = 按材料容重自动施加；`0` / 缺省 = 不施加。
   * 派生到 IR 的 `LoadCase.gravity` 时按
   * `Σ(selfWeightMultiplier × ref.factor)` 累加——同一个自重样式
   * 在不同工况里可以取不同系数（例如恒载工况 1.0、施工工况 0.5）。
   *
   * **必须 ≥ 0 且有限**：负值会让自重反向，NaN 会产出一组无法解释的反力。
   */
  readonly selfWeightMultiplier?: number
  readonly loads: readonly Load[]
}

/**
 * 工况对样式的引用。
 *
 * 用数组而不是 `Record<number, number>`，理由与 {@link LoadFactor} 相同：
 * JSON 对象键只能是字符串，数组还能让"同一工况重复引用同一样式"
 * 被校验出来（重复会被静默相加）。
 */
export interface LoadPatternRef {
  /** 引用的样式 id。 */
  readonly patternId: number
  /**
   * 参与系数，缺省 `1`。
   *
   * 用于"同一批荷载在不同工况里取不同折减"。
   * **必须有限且非零**：`0` 等于不引用，会在结果里静默消失；
   * NaN / Infinity 会污染整条工况。
   */
  readonly factor?: number
}

/**
 * 表格波形的一个采样点（ADR-0026 §①）。
 *
 * - `t` 严格递增，单位 **s**；
 * - `a` 的单位取决于用途：结点力时程是 **N / N·m**（随自由度），
 *   地面运动是 **m/s²**。两者都按 SI 原样交给内核，派生/适配层不换单位。
 */
export interface TimeSeriesPoint {
  readonly t: number
  readonly a: number
}

/**
 * 时间序列荷载的时程类型。
 *
 * 四种时程由内核 `TimeSeries` 原样定义（`femrs/crates/fem-core/src/transient.rs`）：
 *
 * | `kind` | 含义 | 用到哪些字段 |
 * |---|---|---|
 * | `const` | 常量 `a` | `a` |
 * | `linear` | `a + b·t` | `a`、`b`（缺省 0） |
 * | `trig` | `a·sin(2πt/b + c)` | `a`、`b`（周期，必须 > 0）、`c`（相位，缺省 0） |
 * | `table` | 离散表格，线性插值、区间外取端点值 | `points`（≥ 2 点，时间严格递增） |
 *
 * `table` **不看 `a` / `b` / `c`**：混填会被校验与派生显式拒绝（ADR-0026 §①）。
 */
export const TIME_SERIES_KINDS = ['const', 'linear', 'trig', 'table'] as const

export type TimeSeriesKind = (typeof TIME_SERIES_KINDS)[number]

/**
 * 表格波形的点数上限。
 *
 * 表格逐点跨 wasm 边界传给内核，点数直接决定传参成本；首版取 **10,000** 点
 * （ADR-0026「后果」）。超出时校验器**显式拒绝并提示重采样**，而不是截断——
 * 截断会让分析窗内的一段波形静默变成别的东西。
 */
export const MAX_TIME_SERIES_POINTS = 10_000

/**
 * 运行时值是否是已登记的时程类型（外部文档的 `kind` 不受类型约束）。
 */
export function isTimeSeriesKind(value: unknown): value is TimeSeriesKind {
  return typeof value === 'string' && (TIME_SERIES_KINDS as readonly string[]).includes(value)
}

/**
 * 时程荷载的**施加点**：构件端点（与支座 / 结点荷载同一套锚定机制，ADR-0017 §七）。
 *
 * `i` = 构件的第一个控制点、`j` = 最后一个控制点；派生时按端点坐标合并到
 * 分析结点。**施加点必须锚在文档实体（构件）上**，因为结点号是派生值：
 * 增删构件会改变结点合并顺序，按结点号锚定的荷载会悄悄换一根构件。
 */
export interface DocumentTimeSeriesTarget {
  /** 施加所在的构件 id。 */
  readonly member: number
  /** 施加在构件的哪一端；`i` 是第一个控制点，`j` 是最后一个控制点。 */
  readonly end: MemberEnd
}

/**
 * 文档层的**时间序列荷载**（时程分析用）。
 *
 * ## 施加点为什么是构件端点，而不是结点号
 *
 * 早期版本用 `node`（**派生后**分析模型的结点号）作为施加点。结点号不是文档
 * 实体：它由"构件 → 控制点 → 坐标合并"的**顺序**决定，增删构件会让同一批
 * 结点整体重新编号，旧荷载于是悄悄指到另一根构件上——没有任何报错，结果
 * 看起来完整却是另一份模型的响应。所以施加点改为稳定的 `target`（构件端点），
 * `node` 只保留两个用途：
 *
 *  - **旧文档的兼容读入口**：没有 `target` 时派生回退到 `node`（校验器报
 *    `timeseries-target-missing`，提示改成构件端点）；
 *  - **映射备忘**：新文档同时写 `node` 时，派生把它当作"上一次解析到的结点号"。
 *    若这次 `target` 解析出的结点号与它不同，派生在
 *    `DerivationResult.infos` 里记一条 info（"由 X 变为 Y"），用户能发现
 *    "我改了构件，这条荷载的作用点跟着变了"。
 *
 * ## 自由度
 *
 * `dof` 是**每结点**自由度序号 0..5（`ux/uy/uz/rx/ry/rz`），与 IR 一致；
 * 它在派生时统一换算成全局自由度下标 `(结点 − 1) × dofs + dof`。
 */
export interface DocumentTimeSeriesLoad {
  /**
   * 施加点：构件端点（**新文档必填**；缺省时按旧文档回退到 {@link node}）。
   *
   * 类型上写成可选是因为文档来自外部 JSON：旧文档确实没有这个字段，
   * 而"兼容读入口"意味着派生仍要能读它。**校验器与界面一律要求 `target`**
   * （缺了就报 `timeseries-target-missing`，不是 warning）。
   */
  readonly target?: DocumentTimeSeriesTarget
  /**
   * 派生后分析模型的结点编号（旧文档的锚点 / 新文档的映射备忘）。
   *
   * 新文档不应把它当施加点使用：它随结点合并顺序变化。见上。
   */
  readonly node?: number
  /** 作用的自由度序号，0..5（与 IR 一致）。 */
  readonly dof: number
  /** 时程类型；语义见 {@link TIME_SERIES_KINDS}。 */
  readonly kind: TimeSeriesKind
  /**
   * `const` 的值 / `linear` 的初值 / `trig` 的幅值（N 或 N·m，随自由度）。
   *
   * **闭式波形（const / linear / trig）必填**；`table` 不看它（用 {@link points}）。
   * 必须有限；`NaN` / `Infinity` 会让整条时程历史变成 NaN，内核不会报错。
   */
  readonly a?: number
  /** `linear` 的斜率（1/s）或 `trig` 的周期（s）。`trig` 时必须 > 0。 */
  readonly b?: number
  /** `trig` 的相位（rad）；缺省 0。 */
  readonly c?: number
  /**
   * 表格波形的采样点（**仅 `kind: 'table'` 使用**）。
   *
   * 至少 2 点、时间严格递增、至多 {@link MAX_TIME_SERIES_POINTS} 点；
   * 内核对区间外取端点值（不外推，ADR-0026 §①）。
   */
  readonly points?: readonly TimeSeriesPoint[]
}

/**
 * 地面运动只允许**平动**方向（ADR-0026 §②）。
 *
 * 转动地面运动没有工程含义，内核显式拒绝，文档层同样显式拒绝，
 * 不让用户在"能存盘但算不了"的状态里猜。
 */
export const GROUND_MOTION_DOFS = ['UX', 'UY', 'UZ'] as const

export type GroundMotionDof = (typeof GROUND_MOTION_DOFS)[number]

/** 运行时值是否是合法的地面运动方向（外部文档的 `dof` 不受类型约束）。 */
export function isGroundMotionDof(value: unknown): value is GroundMotionDof {
  return typeof value === 'string' && (GROUND_MOTION_DOFS as readonly string[]).includes(value)
}

/**
 * 文档层的**地面运动**（基底加速度时程，一致激励；ADR-0026 §②）。
 *
 * ## 语义
 *
 * 每个时间步的荷载向量是
 *
 * ```text
 * f_eff(t) = f_nodal(t) − M · r · a_g(t)
 * ```
 *
 * 即"结点力时程"与"地面运动"**同时生效**（荷载是外力、地面运动是惯性效应，
 * 二者含义不同，不互斥）。`dof` 是激励方向（UX/UY/UZ），`r` 是该方向平动
 * 自由度为 1 的影响向量。
 *
 * ## 单位（很容易混）
 *
 * `a` / `points[].a` 是**基底加速度**，单位 **m/s²**；
 * 与结点力时程的 **N / N·m** 不是一回事。派生原样转写（SI），
 * 不在这里乘质量、也不做任何换算——`−M·r·a_g` 由内核用求解器实际使用的
 * 质量矩阵完成。
 *
 * ## 质量
 *
 * 需要质量矩阵（材料密度）。**校验期不拦无密度**（材料可能稍后补），
 * 由派生/求解期给出与内核同口径的显式错误。
 *
 * 波形与 {@link DocumentTimeSeriesLoad} 同一套 `kind` 与参数规则：
 * 闭式用 `a`（+ `b` / `c`），表格用 `points` 且不看 `a` / `b` / `c`。
 */
export interface DocumentGroundMotion {
  /** 激励方向：只允许平动（{@link GROUND_MOTION_DOFS}）。 */
  readonly dof: GroundMotionDof
  /** 时程类型；语义与单位约定见 {@link TIME_SERIES_KINDS}。 */
  readonly kind: TimeSeriesKind
  /** 闭式波形的幅值（**m/s²**）。`table` 不看它。 */
  readonly a?: number
  /** `linear` 的斜率（1/s）或 `trig` 的周期（s）。`trig` 时必须 > 0。 */
  readonly b?: number
  /** `trig` 的相位（rad）；缺省 0。 */
  readonly c?: number
  /** 表格波形的采样点（**仅 `kind: 'table'`**；`a` 的单位是 m/s²）。 */
  readonly points?: readonly TimeSeriesPoint[]
}

/**
 * 文档层的**时程函数**（SAP2000 风格的 "time history function"）。
 *
 * ## 为什么把波形从工况里拆出来
 *
 * 此前波形内联在每条时程荷载 / 地面运动里：同一段 El Centro 记录要在五条工况里
 * 各贴一遍，改一处漏四处。时程函数是**可复用的波形定义**，工况只按名字引用；
 * 改函数即改所有引用它的工况，与"荷载样式"是同一个设计取舍（ADR-0024 §1）。
 *
 * ## 与内核 `TimeSeries` 对齐
 *
 * `kind` / `a` / `b` / `c` / `points` 的语义与 {@link DocumentTimeSeriesLoad}
 * **逐字段相同**（`const` / `linear` / `trig` / `table`），直接由内核
 * `TimeSeries` 求值；这里不引入新的波形类型。差别只在**幅值含义由引用处决定**：
 *  - 被 `timeHistoryLoads` 引用时，函数是无量纲波形，乘荷载分量（N / N·m）；
 *  - 被 `groundMotionFunction` 引用时，函数幅值是**基底加速度（m/s²）**。
 * 因此函数本身不写单位，单位写在引用处——这正是 SAP2000 的做法。
 *
 * ## 身份
 *
 * `id` 全局唯一、删除不复用（与其它实体共用 `nextId`）；`name` 是工况引用的
 * **身份键**（与荷载样式同一约定），必须唯一。
 */
export interface TimeFunction {
  /** 实体 id，文档内唯一；删除不复用。 */
  readonly id: number
  /** 函数名，文档内唯一；工况按名字引用。 */
  readonly name: string
  /** 时程类型；语义见 {@link TIME_SERIES_KINDS}。 */
  readonly kind: TimeSeriesKind
  /** `const` 的值 / `linear` 的初值 / `trig` 的幅值。闭式波形必填。 */
  readonly a?: number
  /** `linear` 的斜率（1/s）或 `trig` 的周期（s）。`trig` 时必须 > 0。 */
  readonly b?: number
  /** `trig` 的相位（rad）；缺省 0。 */
  readonly c?: number
  /** 表格波形的采样点（**仅 `kind: 'table'`**）。 */
  readonly points?: readonly TimeSeriesPoint[]
  /** 备注（不影响计算，不参与输入哈希以外的任何语义）。 */
  readonly note?: string
}

/**
 * 质量源里的**附加节点质量**：锚在构件端点上（与 `NodalLoad` 同一套锚定），
 * 派生时按端点坐标落到分析结点（同坐标按 member id 最小、`i` 优先规范化）。
 *
 * `components` 是 6 个分量 `[mX, mY, mZ, rX, rY, rZ]`：
 * 前三个是**平动质量**（kg），后三个是**转动惯量**（kg·m²）。至少一个非零。
 * 同一结点同一分量被多条附加质量命中时**求和**，不静默覆盖。
 */
export interface AddedNodalMass {
  /** 施加点：构件端点（i = 第一个控制点，j = 最后一个控制点）。 */
  readonly target: {
    /** 构件 id。 */
    readonly member: number
    /** 构件端部。 */
    readonly end: MemberEnd
  }
  /** 6 分量质量 `[mX, mY, mZ, rX, rY, rZ]`，kg / kg·m²；必须有限非负、至少一个非零。 */
  readonly components: SixDof
}

/**
 * 质量源对荷载样式的引用。
 *
 * `factor` 乘到该样式转出的质量上（缺省 `1`，必须有限非负）。
 */
export interface MassSourcePatternRef {
  /** 引用的荷载样式名（必须存在于 `document.patterns`）。 */
  readonly pattern: string
  /** 质量缩放系数，缺省 `1`；必须有限非负。 */
  readonly factor?: number
}

/**
 * **命名质量源**（模态 / 时程 / 反应谱的「质量从哪来」）。
 *
 * ## 为什么要有它
 *
 * 在它之前，动力分析的质量**只来自材料密度 × 体积**（femrs 的 lumped mass），
 * 工况上的 `spec.massSource: 'dead' | 'dead+live'` 只被校验 / 哈希 / UI 使用，
 * 派生与求解器都不读——选 dead 与 dead+live 得到完全相同的频率。命名质量源
 * 真正改变质量矩阵：
 *
 *  - {@link selfWeight}：是否计入材料密度（自重）质量；缺省 `true`；
 *  - {@link loadPatterns}：按荷载样式转质量（节点荷载取全局竖向 `fz`；
 *    线 / 面荷载只接受 `global-Z`，分别按长度 / 面积合力均分到端点 / 角点）；
 *  - {@link addedMasses}：直接给节点附加质量 / 转动惯量（如设备、水箱）。
 *
 * ## legacy 兼容
 *
 * 工况上的 `spec.massSource: 'dead' | 'dead+live'` 是旧语义：**两者都只取
 * 材料密度质量**（`dead+live` 也不会把活载转质量）。旧文档行为逐位不变；
 * 新界面默认写 `spec.massSourceName`，两者同时给是校验错误——
 * 两套质量源并存会让"到底按哪个算"无法从文档看出来。
 */
export interface MassSourceDef {
  /** 实体 id，文档内唯一；删除不复用。 */
  readonly id: number
  /** 质量源名称，文档内唯一；工况按名字引用。 */
  readonly name: string
  /**
   * 是否计入材料密度（自重）质量；缺省 `true`。
   *
   * `false` 时该工况的单元密度在适配层**按工况**清零（不改共享 IR），
   * 因此质量只剩 `loadPatterns` 转来的质量与 `addedMasses`。
   */
  readonly selfWeight?: boolean
  /**
   * 按荷载样式转质量的引用；缺省 `[]`。
   *
   * 支持范围（全部**显式**，其它种类 / 方向报错，不静默忽略）：
   *
   *  - {@link NodalLoad}：取**全局 Z 分量 fz（N）**，质量 `m = |fz| × factor / g`
   *    加到该结点，**三个平动分量都加同一个 m**（与 SAP2000 的节点质量在三个
   *    平动方向都生效一致），转动不加密；
   *  - {@link LineLoad}：仅 `direction: 'global-Z'`（正负取绝对值）。
   *    `m = |q| × 构件长度 / g`，**两端各一半**（i / j 端点 → 共享结点）；
   *  - {@link SurfaceLoad}：仅 `direction: 'global-Z'`。
   *    `m = |q| × 面积 / g`，**各角点均分**（面有 n 个角点则每点 1/n）。
   *
   * 线 / 面的长度 / 面积均分是**简化规则**，不是 SAP2000 的 tributary 精确分配：
   * 它只保证合力守恒（Σ 分配质量 = |q|×长度/面积/g），不表达楼板导荷的屈服线 /
   * 从属面积。需要精确分配时请用附加节点质量。
   *
   * 温度 / 应变 / 强制位移不是"重量"，local-* 与 global-X/Y 也不是重力方向，
   * 一律显式拒绝。
   */
  readonly loadPatterns?: readonly MassSourcePatternRef[]
  /** 附加节点质量（6 分量）；缺省 `[]`。 */
  readonly addedMasses?: readonly AddedNodalMass[]
}

/**
 * legacy 质量源取值（`spec.massSource`）。
 *
 * 保留读取与求解能力，但语义**固定为材料密度质量**：`dead+live` 不会把活载
 * 转成质量（本字段引入时就是这个行为）。新文档请用 `spec.massSourceName`。
 */
export const LEGACY_MASS_SOURCE_VALUES = ['dead', 'dead+live'] as const

/** 保留的质量源名：与 legacy 取值歧义，禁止用作命名质量源。 */
export const RESERVED_MASS_SOURCE_NAMES: readonly string[] = LEGACY_MASS_SOURCE_VALUES

/** 重力加速度（m/s²），荷载 → 质量换算用；与求解器缺省一致。 */
export const STANDARD_GRAVITY = 9.80665

/**
 * 时程工况里的一条「荷载样式 + 时程函数」绑定（SAP2000 风格）。
 *
 * 语义：对 `pattern` 里的**每一条节点荷载**（`NodalLoad`），按它的自由度把
 * `函数波形 × 荷载分量 × scale` 作为该结点的时程外力；同一结点 / 自由度被多条
 * 绑定命中时**叠加**（内核 `addPattern` 是模型级叠加语义）。
 *
 * 只支持节点荷载样式：线 / 面 / 温度 / 应变 / 强制位移一旦出现就**显式失败**
 * （校验与派生各报一次），绝不静默忽略——漏施加一类荷载会得到"看起来算完、
 * 实际偏小"的结果，正是时程分析最危险的错误。
 */
export interface TimeHistoryPatternLoad {
  /** 引用的荷载样式名（必须存在于 `document.patterns`）。 */
  readonly pattern: string
  /** 引用的时程函数名（必须存在于 `document.timeFunctions`）。 */
  readonly function: string
  /** 幅值系数，缺省 `1`；乘到函数幅值 / 表格点上。 */
  readonly scale?: number
}

/**
 * 时程工况的**地面加速度函数**绑定（一致激励；ADR-0026 §②）。
 *
 * `dof` 是激励方向（UX/UY/UZ），`function` 是波形，`scale` 乘到函数幅值上。
 * 与 `timeHistoryLoads` **可以同时存在**（荷载是外力、地面运动是惯性效应）。
 */
export interface GroundMotionFunctionRef {
  /** 激励方向：只允许平动。 */
  readonly dof: GroundMotionDof
  /** 引用的时程函数名（必须存在于 `document.timeFunctions`）。 */
  readonly function: string
  /** 基底加速度幅值系数，缺省 `1`。 */
  readonly scale?: number
}

/**
 * 工况对**荷载样式**的引用。
 *
 * 按**名字**引用（ADR-0024 §1）：工况与组合在 v4 里不再有实体 id，名字就是身份键。
 * 这与 IR 层一致——IR 的 `LoadCase.name` / `LoadCombination.factors` 一直按名字索引；
 * v3 的"文档按 id 引用、IR 按名字索引"是两套身份，改名 / 删改顺序都容易错位。
 *
 * 名字必须**唯一**（校验器报 `pattern-name-duplicate`）：重名让引用指向不确定的一条，
 * 而"引用哪条样式"直接决定荷载。
 */
export interface CaseLoadRef {
  /** 引用的荷载样式名（必须存在于 `document.patterns`）。 */
  readonly pattern: string
  /**
   * 参与系数，缺省 `1`。
   *
   * **必须有限且非零**：`0` 等于不引用，会在结果里静默消失；
   * NaN / Infinity 会污染整条工况。
   */
  readonly factor?: number
}

/**
 * 工况类型（ADR-0024 §1）。
 *
 * 与 v3 的模型级 `AnalysisType` 是**两件事**：
 *  - `AnalysisType` 是**求解器**的能力声明（IR 层仍用它分派，见 `model.ts`）；
 *  - `CaseType` 是**文档层**的工况种类，一种工况类型对应一组专属参数
 *    （{@link CaseSpec}）与一套续算合法性规则。
 *
 * `p-delta` / `arc-length` / `pushover` 不在 v4 的工况类型里：P-Δ 是
 * `nonlinear-static` 的数值手段而不是一种分析，弧长法同理；pushover 需要
 * 侧向力模式与目标位移，不在本期。它们仍在 IR 的 `AnalysisType` 里，
 * 供既有求解器适配层（P2 重写）继续识别。
 */
export const CASE_TYPES = [
  'linear-static',
  'nonlinear-static',
  'staged-construction',
  'modal',
  'response-spectrum',
  'buckling',
  'time-history',
  // 已声明但 NOT_IMPLEMENTED：**保存时允许、分析时拒绝**
  // （见 `validate-document.ts` 的 `validateForAnalysis`）。显式拒绝而不是
  // 静默降级——"选了移动荷载、实际只做了静力"是最危险的一类错误。
  'moving-load',
  'steady-state',
  'psd',
  'hyperstatic',
] as const

export type CaseType = (typeof CASE_TYPES)[number]

/** 只有类型、还没有求解实现的工况类型（ADR-0024 §1）。 */
export const NOT_IMPLEMENTED_CASE_TYPES = [
  'moving-load',
  'steady-state',
  'psd',
  'hyperstatic',
] as const

export type NotImplementedCaseType = (typeof NOT_IMPLEMENTED_CASE_TYPES)[number]

/** 运行时值是否已登记的工况类型（外部文档的 `type` 不受类型约束）。 */
export function isCaseType(value: unknown): value is CaseType {
  return typeof value === 'string' && (CASE_TYPES as readonly string[]).includes(value)
}

/** 运行时值是否是"已声明但未实现"的工况类型。 */
export function isNotImplementedCaseType(value: unknown): value is NotImplementedCaseType {
  return (
    typeof value === 'string' &&
    (NOT_IMPLEMENTED_CASE_TYPES as readonly string[]).includes(value)
  )
}

/**
 * 荷载施加方式（非线性静力）。
 *
 * `full` = 一步施加全部荷载（求解器按 `numSteps` 自动分级）；
 * `incremental` = 荷载是相对前置工况末态的**增量**（ADR-0024 §3）。
 */
export const LOAD_APPLICATION_MODES = ['full', 'incremental'] as const

export type LoadApplication = (typeof LOAD_APPLICATION_MODES)[number]

/** 模态提取方法。 */
export const MODAL_METHODS = ['eigen', 'ritz'] as const

export type ModalMethod = (typeof MODAL_METHODS)[number]

/** 反应谱模态组合方式（小写，与 ADR-0024 §1 的表一致）。 */
export const CASE_SPECTRUM_COMBINATIONS = ['cqc', 'srss', 'abs'] as const

export type CaseSpectrumCombination = (typeof CASE_SPECTRUM_COMBINATIONS)[number]

/** 时程积分方法：模态叠加 / 直接积分。 */
export const TIME_HISTORY_METHODS = ['modal', 'direct'] as const

export type TimeHistoryMethod = (typeof TIME_HISTORY_METHODS)[number]

/**
 * 时程的线性 / 非线性（ADR-0024 §3）。
 *
 * 这不是可选项而是**续算合法性的判据**：
 *  - `'linear'`：从零状态开始，**禁止** `continuesFrom`；
 *  - `'nonlinear'`：可以续算（模态叠加时即 FNA，只能接同一 `modalCase` 的 FNA）。
 *
 * v3 没有这个字段，靠"是否带 continuesFrom"隐式区分；那等于让同一个字段
 * 有两种解释。显式写进 spec 之后，校验错误是可测的、界面也能如实展示。
 */
export const TIME_HISTORY_LINEARITIES = ['linear', 'nonlinear'] as const

export type TimeHistoryLinearity = (typeof TIME_HISTORY_LINEARITIES)[number]

/** 线性静力：没有专属参数，`loads` 足够。 */
export interface LinearStaticCaseSpec {
  readonly type: 'linear-static'
}

/**
 * 非线性静力的**求解策略**（P1 增补，ADR-0024 的后续裁决）。
 *
 * 这四个策略是内核**已实现且有对拍**的能力，区别不是"参数开关"：
 *  - `standard`：力控制 Newton 增量（目标 λ=1，给一个终态）；
 *  - `p-delta`：线性 `frame3d` + 几何刚度 `K_g` 回代，把小转角二阶效应压缩成
 *    "轴力对横向刚度的折减"；
 *  - `arc-length`：共旋单元 + Crisfield 球面弧长约束，能跟踪越过极限点之后的
 *    完整平衡路径（λ 可以下降甚至反号）；
 *  - `displacement-control`：位移控制（pushover），按目标位移推进。
 *
 * 为什么写进 `nonlinear-static` 的 spec 而不是恢复 v3 的独立 `AnalysisType`：
 * 它们共享同一套非线性静力输入（荷载、增量、收敛），差别只在**路径推进方式**；
 * 恢复模型级类型会让"同一模型只能有一种分析"，正是 ADR-0024 要消灭的。
 */
export const NONLINEAR_SOLUTIONS = [
  'standard',
  'p-delta',
  'arc-length',
  'displacement-control',
] as const

export type NonlinearSolution = (typeof NONLINEAR_SOLUTIONS)[number]

/**
 * 非线性静力的**非线性类型**（P5.2b，ADR-0049）。
 *
 * `'geometric'`（缺省）= 几何非线性：体块派生 `hex8-tl`（总 Lagrangian），
 * 框架 / 面派生共旋单元。这是 P5.2 已交付的路径，也是**旧文档的语义**——
 * 省略该字段时行为逐位不变。
 *
 * `'material'` = 材料非线性：实体按 J2 等向硬化弹塑性派生 `hex8-j2`，
 * 要求材料给出 `fy > 0`。本期只支持**实体**（hex8）；框架 / 面的材料非线性
 * （分布塑性 / 纤维截面）没有交付，显式拒绝而不会退回几何非线性。
 *
 * 为什么写在 `nonlinear-static` 的 spec 里而不是给 `AnalysisType` 加一种：
 * 两条路径共用 `solveNonlinear` / `solveArcLength` 内核入口（单元切线不同），
 * IR 的 `analysisType` 仍然是 `nonlinear-static` / `arc-length`；区别在
 * **派生出的单元类型**与材料参数。若新增 AnalysisType，求解器分派、IR 校验、
 * 结果语义全都要多一档，而它们其实完全一样。
 */
export const NONLINEARITY_MODES = ['geometric', 'material'] as const

export type NonlinearityMode = (typeof NONLINEARITY_MODES)[number]

/** 运行时值是否是非线性类型（外部文档的字段不受类型约束）。 */
export function isNonlinearityMode(value: unknown): value is NonlinearityMode {
  return typeof value === 'string' && (NONLINEARITY_MODES as readonly string[]).includes(value)
}

/** P-Δ 迭代参数（`solution: 'p-delta'`）。缺省由 IR 契约给（20 / 1e-6）。 */
export interface PDeltaCaseOptions {
  /** 几何刚度回代的最大迭代轮数，≥1 的整数。 */
  readonly maxIterations: number
  /** 相对位移收敛容差，正的有限数。 */
  readonly tolerance: number
}

/**
 * 弧长法路径参数（`solution: 'arc-length'`）。
 *
 * 四项都有 IR 缺省值（100 / 50 / 1e-8 / 0.1）；这里给出时**必须是有效值**：
 * 内核会把非法值静默退回缺省，那等于丢掉用户写下的配置，所以校验器报 error。
 */
export interface ArcLengthCaseOptions {
  /** 最大增量步数，≥1 的整数。 */
  readonly steps: number
  /** 每步 Newton 迭代上限，≥1 的整数。 */
  readonly maxIterations: number
  /** 残差相对容差，正的有限数。 */
  readonly tolerance: number
  /** 首个增量步的载荷因子 Δλ，正的有限数（经验值 0.05–0.2）。 */
  readonly firstLambda: number
}

/** 位移控制（pushover）参数（`solution: 'displacement-control'`）。 */
export interface DisplacementControlCaseOptions {
  /** 目标位移（m），正的有限数。 */
  readonly targetDisplacement: number
  /** 加载步数，≥1 的整数。 */
  readonly steps: number
}

/** 非线性静力（材料/几何非线性）的增量、收敛与**求解策略**参数。 */
export interface NonlinearStaticCaseSpec {
  readonly type: 'nonlinear-static'
  /**
   * 加载步数，≥1 的整数。
   *
   * 决定"荷载分几步加上去"：步数影响能不能跨过失稳点，是**求解输入**，
   * 因此必须进文档、进 `inputHash`。
   */
  readonly numSteps: number
  /** 每步 Newton 迭代的收敛容差，> 0 的有限数。 */
  readonly tolerance: number
  /** 每步 Newton 迭代上限，≥1 的整数。 */
  readonly maxIterations: number
  /** 荷载施加方式，见 {@link LoadApplication}。 */
  readonly loadApplication: LoadApplication
  /**
   * 求解策略；缺省 `'standard'`（力控制 Newton 增量）。
   *
   * 选 `'p-delta'` / `'arc-length'` / `'displacement-control'` 时，对应的
   * 参数块给出则覆盖 IR 缺省值，省略则用契约缺省——与 P2 之前的归一化口径一致
   * （"没特别要求"与"显式抄一遍缺省值"不应产生两个输入哈希）。
   */
  readonly solution?: NonlinearSolution
  /** P-Δ 迭代参数；只在 `solution: 'p-delta'` 时生效。 */
  readonly pDelta?: PDeltaCaseOptions
  /** 弧长法路径参数；只在 `solution: 'arc-length'` 时生效。 */
  readonly arcLength?: ArcLengthCaseOptions
  /** 位移控制参数；只在 `solution: 'displacement-control'` 时生效。 */
  readonly displacementControl?: DisplacementControlCaseOptions
  /**
   * 非线性类型；缺省 `'geometric'`（旧文档逐位不变）。
   *
   * 只在 `solution` 缺省 / `'standard'` / `'arc-length'` 时有效：
   * `'material'` 派生 `hex8-j2`（要求实体 8 顶点与材料 `fy > 0`），
   * `'geometric'` 派生 `hex8-tl`（既有行为）。P-Δ / 位移控制没有实体入口，
   * 材料非线性与它们组合是文档错误（校验器与派生都显式拒绝）。
   */
  readonly nonlinearity?: NonlinearityMode
}

/**
 * 施工阶段的一个阶段步（`staged-construction` 的 `spec.stages[]`）。
 *
 * 阶段**只写增量**：`activates` 是本阶段新增激活的构件，`loads` 是本阶段新增的
 * 荷载样式（第 k 阶段末的总荷载 = 前 k 个阶段之和）。数组顺序 = 施工顺序。
 *
 * 与 v3 的 `documentStages` 相比：去掉了实体 id（阶段只做顺序与名字身份）、
 * 增加了 `deactivates`（拆除 / 钝化，ADR-0024 §5 的"工况步"需要它）。
 *
 * ## 按组激活 / 拆除（ADR-0036，P7.2）
 *
 * `activateGroups` / `deactivateGroups` 是**显式编组 id**（`Group.membership ===
 * 'explicit'`，ADR-0035），不是特化分组：特化分组的成员由 `resolve()` 规则派生，
 * 同一份文档在不同插件版本 / 几何改动后可能得到不同集合——把它当显式集合写进
 * 施工阶段，会让"这一阶段到底装了什么"随派生规则漂移。
 *
 * **展开发生在派生期**（`bio-struct-model` 的 `stages` 展开），文档里**不**存
 * 展开后的成员列表：
 *  - 成员关系的单一真相源仍是 `DocumentMember.groupIds`（ADR-0035 D2）；
 *  - 在文档里另存一份展开结果会立刻出现"组改了、阶段没改"的第二份真值；
 *  - 展开后的成员与同阶段手写的 `activates` / `deactivates` 取**并集**、去重、
 *    按升序归一；IR 里只有展开后的构件 id（求解器与报告看到的都是真实构件）。
 *
 * 两个字段与 `activates` / `deactivates` 一样是**输入哈希**的一部分：文档的规范化
 * 序列化自动覆盖它们，改名 / 改组 / 改阶段都会让旧结果过期。若组为空、组不存在、
 * 引用 `resolved` 组，或展开后含壳 / 实体等非 2 结点单元，校验与派生都显式失败。
 */
export interface StagedConstructionStage {
  /** 阶段名，本工况内唯一；阶段结果的键。 */
  readonly name: string
  /** 本阶段**新增激活**的构件 id（文档层构件 id）。 */
  readonly activates?: readonly number[]
  /** 本阶段**拆除**的构件 id；不得与已激活集合冲突（校验器报错）。 */
  readonly deactivates?: readonly number[]
  /**
   * 本阶段**新增激活**的**显式编组** id；展开成成员后与 {@link activates} 取并集。
   *
   * 只接受 `membership: 'explicit'` 的通用编组（ADR-0035 / ADR-0036）。
   */
  readonly activateGroups?: readonly number[]
  /**
   * 本阶段**拆除**的**显式编组** id；展开成成员后与 {@link deactivates} 取并集。
   *
   * 只接受 `membership: 'explicit'` 的通用编组（ADR-0035 / ADR-0036）。
   */
  readonly deactivateGroups?: readonly number[]
  /** 本阶段**增量**施加的荷载样式及系数。 */
  readonly loads?: readonly CaseLoadRef[]
}

/** 施工阶段工况：阶段序列是这份工况的专属参数。 */
export interface StagedConstructionCaseSpec {
  readonly type: 'staged-construction'
  /** 阶段序列；**至少一个**，数组顺序 = 施工顺序。 */
  readonly stages: readonly StagedConstructionStage[]
}

/** 模态工况：阶数、质量源与提取方法。 */
export interface ModalCaseSpec {
  readonly type: 'modal'
  /** 提取阶数，≥1 的整数且 ≤ {@link MAX_MODAL_COUNT}。 */
  readonly numModes: number
  /**
   * 子空间迭代的特征值相对收敛容差（可选，正的有限数；缺省 `1e-10`）。
   *
   * 缺省值与 femrs 内核 `ModalOptions::default()` 一致，**不在这里悄悄放宽**。
   * 密集模态的大模型可按工程精度要求显式放宽（例如 `1e-6 ~ 1e-8`）；它直接
   * 决定迭代停在哪一步，因此进文档输入哈希 / IR（`analysisOptions.modal`），
   * 改它会让旧模态 / 反应谱结果过期。
   */
  readonly tolerance?: number
  /**
   * 最大子空间迭代次数（可选，1–{@link MAX_MODAL_ITER} 的整数；缺省 `100`）。
   *
   * 迭代次数用尽时内核返回最后一轮结果并置 `converged = false`，不会报错；
   * 因此它同样是结果口径的一部分，进输入哈希 / IR。
   */
  readonly maxIter?: number
  /**
   * 子空间额外维数（可选，0–{@link MAX_MODAL_SUBSPACE_EXTRA} 的整数；缺省 `8`，即 `p = q + extra`）。
   *
   * 越大每步越贵、通常收敛越快；只有显式给出时才下发。进输入哈希 / IR。
   */
  readonly subspaceExtra?: number
  /**
   * **legacy** 质量源：只取恒载 / 恒载 + 活载。
   *
   * 保留旧文档的读入口；语义固定为**材料密度质量**（`dead+live` 也不额外转
   * 质量）。新文档请写 {@link massSourceName}，两者不得同时给出。
   */
  readonly massSource?: MassSource
  /**
   * **命名质量源**：引用 {@link ProjectDocument.massSources} 里的名字。
   *
   * 给出时必须存在；与 legacy {@link massSource} 互斥。省略两者 = 材料密度质量。
   */
  readonly massSourceName?: string
  /** 提取方法。 */
  readonly method: ModalMethod
}

/**
 * 反应谱的谱数据来源。
 *
 * `inline` = 文档内直接给点列；`reference` = 引用一个具名谱函数
 * （谱函数注册表属于 P2；本期只校验名字非空，不校验"能不能解析到"）。
 * 两者都进 `inputHash`：换一条谱必须让旧结果过期。
 */
export type SpectrumInput =
  | {
      readonly kind: 'inline'
      readonly points: readonly ResponseSpectrumPoint[]
      readonly interpolation?: ResponseSpectrumInterpolation
      /** 谱值量纲，语义同 {@link ResponseSpectrumSpec.kind}。 */
      readonly valueKind: 'acceleration' | 'displacement'
    }
  | {
      readonly kind: 'reference'
      /** 谱函数名（P2 注册表按它解析）。 */
      readonly name: string
    }

/**
 * 反应谱工况。
 *
 * `modalCase` 必须存在且类型为 `modal`（ADR-0024 §2 的依赖边）：
 * 反应谱按模态结果组合，没有模态工况就没有可组合的量。
 */
export interface ResponseSpectrumCaseSpec {
  readonly type: 'response-spectrum'
  /** 提供振型的模态工况名（必须存在且 `type === 'modal'`）。 */
  readonly modalCase: string
  /**
   * **命名质量源**（可选）：引用 {@link ProjectDocument.massSources} 里的名字。
   *
   * 给出时必须存在。省略 = 材料密度质量（与模态工况各自的源相互独立：
   * 反应谱在自己的求解里重新装配质量矩阵，不能假设与模态工况一致）。
   */
  readonly massSourceName?: string
  /**
   * 谱数据（内联点列或具名谱函数引用）。
   *
   * **legacy**：v8 文档不再接受本字段——打开时由 v8 校验器报
   * `case-spectrum-legacy-unsupported`，请改用 {@link spectrumId}。类型保留只是
   * 因为 IR / 求解器仍用同一套内联谱形状（`SpectrumInput`）。与
   * {@link spectrumId} 互斥。
   */
  readonly spectrum?: SpectrumInput
  /**
   * 引用 {@link ProjectDocument.responseSpectra} 里的一条**命名反应谱**。
   *
   * 这是新文档的**唯一**谱输入方式：谱库是定义、工况只引用 id。与内联
   * {@link spectrum} **互斥**——同时给出会让"到底按哪条谱算"无法从文档看出来，
   * 校验器报 `case-spectrum-conflict`。
   *
   * legacy 内联 `spectrum`（见 {@link spectrum}）不再被 v8 文档接受：打开时
   * v8 校验器显式拒绝，求解路径只会看到引用。
   */
  readonly spectrumId?: number
  /** 振型组合方式。 */
  readonly combination: CaseSpectrumCombination
  /** 模态阻尼比，`0 ≤ ζ < 1`；CQC 的相关性系数用它。 */
  readonly damping: number
  /**
   * 多方向合成（可选）；同一方向不得重复。
   *
   * 每个方向可以不写 `spectrum`：此时由顶层谱来源补全（派生转 IR 时完成）——
   * 新式文档取 {@link spectrumId} 解析出的命名谱，legacy v6 文档取顶层
   * inline {@link spectrum}。显式给了 `spectrum` 时按显式值优先——允许同一
   * 条工况里"X 向用命名谱、Y 向用另一条内联谱"。若顶层没有可继承的谱来源、
   * 某个方向也没有 `spectrum`，校验器报 `case-spectrum-direction-missing`，
   * 不静默生成空谱。
   */
  readonly directions?: readonly DocumentSpectrumDirectionInput[]
  /**
   * 最多用多少阶（可选）。显式给出时就是**请求阶数**，且不再按参与比自动截断。
   *
   * 与模态工况的 `numModes` 是两件事：`numModes` 是"提取几阶"，
   * `maxModes` 是"这条谱最多用几阶"。缺省时按 {@link targetMassRatio} 自动截断，
   * 此时提取阶数沿用所引用模态工况的 `numModes`（不会在缺省的 10 阶处静默截断）。
   * 它决定结果（用了几阶参与组合），因此进 spec、进 `inputHash`。
   *
   * 模态求解的收敛参数（`tolerance` / `maxIter` / `subspaceExtra`）不在这里
   * 重复声明：反应谱始终继承所引用 `modalCase` 的那一组参数（包括它自行
   * 求解模态时），否则"模态工况按 A 参数、反应谱按 B 参数"会让频率与组合
   * 结果不可比。
   */
  readonly maxModes?: number
  /**
   * 累计质量参与比目标（缺省 0.90）。
   *
   * 未达到目标时结果是"精度不足"（warning），不是失败。它是**输入**：
   * 同一份结构、同一个目标换一个值，用到的阶数与合成结果都会变。
   */
  readonly targetMassRatio?: number
}

/** 弹性屈曲工况：阶数 + 参考工况。 */
export interface BucklingCaseSpec {
  readonly type: 'buckling'
  /** 屈曲模态阶数，≥1 的整数且 ≤ {@link MAX_MODAL_COUNT}。 */
  readonly numModes: number
  /**
   * 参考工况名（必须存在）。
   *
   * 屈曲因子 = 临界荷载 ÷ 参考工况荷载，所以参考工况本身就是输入；
   * 不存在时校验器报 error，不静默取第一条。
   */
  readonly referenceCase: string
}

/** 时程工况的积分参数、线性与初始条件。 */
export interface TimeHistoryCaseSpec {
  readonly type: 'time-history'
  /** 线性 / 非线性；决定是否允许续算（ADR-0024 §3）。 */
  readonly linearity: TimeHistoryLinearity
  /** 积分方法：模态叠加 / 直接积分。 */
  readonly method: TimeHistoryMethod
  /** 模态叠加法使用的模态工况名（`method: 'modal'` 时**必填**）。 */
  readonly modalCase?: string
  /**
   * **命名质量源**（可选）：引用 {@link ProjectDocument.massSources} 里的名字。
   *
   * 给出时必须存在。省略 = 材料密度质量（legacy 行为逐位不变）。
   */
  readonly massSourceName?: string
  /** 时间步长（s），> 0。 */
  readonly dt: number
  /** 步数，≥1 的整数；总时长 = `dt × steps`。 */
  readonly steps: number
  /** Rayleigh 阻尼系数 `(α, β)`（`C = αM + βK`）；缺省 = 无阻尼。 */
  readonly rayleigh?: readonly [number, number]
  /** 结点时间序列荷载（时程分析的外载）。 */
  readonly loads?: readonly DocumentTimeSeriesLoad[]
  /**
   * 基底加速度时程（地面运动，一致激励；ADR-0026 §②）。
   *
   * 与 {@link loads} **同时生效**：`f_eff(t) = f_nodal(t) − M·r·a_g(t)`。
   * 因此"只给地面运动、不给结点力"是合法的地震工况；反过来只给结点力
   * 也仍是既有的时程行为。缺省 = 没有地面运动，求解结果与引入该字段前**逐位一致**。
   *
   * ⚠️ `a` / `points[].a` 的单位是 **m/s²**（基底加速度），不是 N / N·m。
   *
   * **legacy**：这是逐点内联输入，保留读取与求解能力（旧文档仍能算），
   * 但新界面不再暴露逐点编辑；新文档请用 {@link timeHistoryLoads} +
   * {@link groundMotionFunction}。两者**互斥**：同一工况同时给新旧字段会
   * 被文档校验与派生双重拒绝（否则荷载被双倍施加，结果直接错）。
   */
  readonly groundMotion?: DocumentGroundMotion
  /**
   * 「荷载样式 + 时程函数」的时程荷载绑定（SAP2000 风格，替代逐点输入）。
   *
   * 与 legacy {@link loads} 互斥。至少一条绑定（或 {@link groundMotionFunction}），
   * 否则工况没有任何激励；具体的样式 / 函数解析与错误码见
   * {@link TimeHistoryPatternLoad}。
   */
  readonly timeHistoryLoads?: readonly TimeHistoryPatternLoad[]
  /**
   * 地面加速度的函数绑定（替代内联 {@link groundMotion}）。
   *
   * 与 legacy {@link groundMotion} 互斥；可与 {@link timeHistoryLoads} 同时存在。
   */
  readonly groundMotionFunction?: GroundMotionFunctionRef
}

/**
 * 超静定（一次性加载路径上的内力重分布）工况。
 *
 * ⚠️ **NOT_IMPLEMENTED**：类型与参数已按 ADR-0024 §1 声明，
 * `validateForAnalysis` 显式拒绝；本期只允许存盘。
 */
export interface HyperstaticCaseSpec {
  readonly type: 'hyperstatic'
  /** 承接哪一个工况的末态。 */
  readonly fromCase: string
}

/** 移动荷载工况（NOT_IMPLEMENTED：需要影响线 / 车辆荷载定义）。 */
export interface MovingLoadCaseSpec {
  readonly type: 'moving-load'
  /** P2 的参考工况（影响线所基于的静力工况）。 */
  readonly referenceCase?: string
}

/** 稳态（频域）分析工况（NOT_IMPLEMENTED：需要频率扫描定义）。 */
export interface SteadyStateCaseSpec {
  readonly type: 'steady-state'
  readonly frequencyFrom?: number
  readonly frequencyTo?: number
  readonly frequencyCount?: number
}

/** 功率谱密度（PSD）分析工况（NOT_IMPLEMENTED：需要随机振动谱定义）。 */
export interface PsdCaseSpec {
  readonly type: 'psd'
  readonly modalCase?: string
}

/**
 * 工况类型 → 专属参数（判别联合）。
 *
 * 判别式是 `spec.type`，必须与 `DocumentLoadCase.type` 一致
 * （校验器报 `case-spec-type-mismatch`）：两个字段分开写是为了让
 * "工况类型"这一身份在文档顶层可见（列表 / 树 / 过滤都直接读它），
 * 同时让 `spec` 的字段由类型检查保证。
 */
export interface CaseSpecByType {
  'linear-static': LinearStaticCaseSpec
  'nonlinear-static': NonlinearStaticCaseSpec
  'staged-construction': StagedConstructionCaseSpec
  modal: ModalCaseSpec
  'response-spectrum': ResponseSpectrumCaseSpec
  buckling: BucklingCaseSpec
  'time-history': TimeHistoryCaseSpec
  'moving-load': MovingLoadCaseSpec
  'steady-state': SteadyStateCaseSpec
  psd: PsdCaseSpec
  hyperstatic: HyperstaticCaseSpec
}

export type CaseSpec = CaseSpecByType[CaseType]

/** 某一工况类型对应的参数类型（用例：`CaseSpecFor<'modal'>`）。 */
export type CaseSpecFor<T extends CaseType> = CaseSpecByType[T]

/** 工况的公共字段。 */
interface DocumentLoadCaseBase<T extends CaseType> {
  /**
   * 工况名，文档内唯一；**身份键**（结果、组合、依赖图都按名字索引）。
   *
   * 改名等于换一条工况：所有引用它名字的地方都会变成悬空（校验器报错），
   * 这正是"显式"要的——不让引用静默跟随改名漂移。
   */
  readonly name: string
  /** 工况类型；与 `spec.type` 必须一致。 */
  readonly type: T
  /** 施加哪些荷载样式；按系数。缺省 = 空（模态 / 屈曲可为空）。 */
  readonly loads?: readonly CaseLoadRef[]
  /**
   * 初始条件：缺省 = 从零（无应力）。
   *
   * 给出时 = 继承该工况末态（位移 / 应力 / 内力 / 非线性历史），
   * 本工况荷载是**增量**（ADR-0024 §3）。
   */
  readonly continuesFrom?: string
  /** 按类型的专属参数。 */
  readonly spec: CaseSpecFor<T>
}

/**
 * 荷载工况：**分析单元**（ADR-0024 §1）。
 *
 * 每条工况自带类型、专属参数与初始条件——同一个模型里可以同时有线性静力、
 * 模态、时程……（SAP2000 的心智模型）。v3 的模型级 `analysisConfig.type`
 * 已被删除。
 *
 * **按名字引用、没有实体 id**：工况是"分析计划"的一部分，不是有生命周期的实体；
 * 名字由用户起、校验唯一，改名 = 换一条工况。
 *
 * 判别联合的做法：{@link DocumentLoadCaseBase} 对每种 `type` 分布展开成
 * `{ type: 'modal', spec: ModalCaseSpec } | …`，于是 `if (c.type === 'modal')`
 * 会自动把 `c.spec` 收窄成 `ModalCaseSpec`，不需要 `as` 断言。
 */
export type DocumentLoadCase = { [T in CaseType]: DocumentLoadCaseBase<T> }[CaseType]

/**
 * 组合的**数学**种类（ADR-0024 §4）。
 *
 * 与 v3 的 `fundamental / characteristic / quasi-permanent / accidental`
 * （**规范**分类）不是一回事：后者决定"分项系数怎么取"，属于规范插件；
 * 这里决定"算出来的数怎么叠加"，属于求解语义，必须由文档显式声明。
 */
export const COMBINATION_KINDS = ['linear-add', 'envelope', 'absolute-add', 'srss'] as const

export type CombinationKind = (typeof COMBINATION_KINDS)[number]

/** 运行时值是否是已登记的组合种类。 */
export function isCombinationKind(value: unknown): value is CombinationKind {
  return typeof value === 'string' && (COMBINATION_KINDS as readonly string[]).includes(value)
}

/**
 * 组合的**规范类别**（P3 新增，与 `kind` 并列）。
 *
 * 为什么 `kind` 之外还要一个类别：ADR-0024 §4 已经把 `kind` 定成**数学**种类
 * （怎么叠加），它不回答"这条组合在规范里算哪一档"。规范类别决定的是另一件事：
 * 分项系数怎么取、允许应力 / 挠度限值用哪一档、计算书按哪一章出。把两者合成
 * 一个字段，就会出现"选了 envelope 就丢掉了'标准组合'的身份"这类信息损失。
 *
 * 用固定枚举而不是自由文本：规范插件要按类别分派条文，自由文本会让
 * "基本组合 / 承载能力极限状态组合 / 基本组合（新）"变成三种互不认识的类别。
 *
 * ## 为什么是**可选**字段（迁移说明）
 *
 * 本轮**不做 v3→v4 迁移**（ADR-0024 §1），但也不给旧 v4 文档补默认类别：
 *
 *  - 缺省 = **未分类**（界面显示「未分类」），不是偷偷归成 `other`；
 *  - 自动组合生成器（`bio-plugin-norm-cn`）目前只产出 `kind`，不声张规范类别；
 *    把它设成必填会逼着生成器替用户猜一个类别——比"未分类"更危险；
 *  - 因此打开旧 v4 文档、运行旧生成器都仍然可用；新写的组合由对话框显式选择。
 *
 * 影响面：`AnalysisModel.combinations` 直接复用本接口，`hashAnalysisModel`
 * 用规范化序列化覆盖整个 IR，所以**给出 `category` 就会进 `inputHash`**
 * （见 `case-spec-hash.test.ts` 的"组合 category 参与哈希"）。
 */
export const COMBINATION_CATEGORIES = [
  'fundamental',
  'characteristic',
  'frequent',
  'quasi-permanent',
  'other',
] as const

export type CombinationCategory = (typeof COMBINATION_CATEGORIES)[number]

/** 运行时值是否是已登记的规范类别。 */
export function isCombinationCategory(value: unknown): value is CombinationCategory {
  return typeof value === 'string' && (COMBINATION_CATEGORIES as readonly string[]).includes(value)
}

/**
 * 含反应谱来源的 `linear-add` 组合如何合成**多个 RSA 来源的幅值半径**。
 *
 * - `linear-sum-abs`（缺省，兼容既有结果）：`R = Σ |f_i| · a_i`；
 * - `srss`：`R = sqrt(Σ (|f_i| · a_i)²)`，逐分量应用；要求每个 RSA 来源
 *   只含**一个**方向（X / Y / Z 任选），由多个单方向 RSA 工况做正交 SRSS；
 * - `srss-0.85`：GB/T 50011 双向水平地震的 0.85 组合，要求**恰好两个** RSA
 *   来源、各自只有一个水平方向（一个 X、一个 Y）。令 `A = |f_x|·a_x`、
 *   `B = |f_y|·a_y`，`R = max(sqrt(A² + (0.85B)²), sqrt(B² + (0.85A)²))`。
 *
 * 规则只对 `kind: 'linear-add'` 且至少含一个 RSA 来源的组合有效；其它组合
 * 若显式写了本字段，校验器与运行时都显式拒绝（不静默退化）。缺省字段等价于
 * `linear-sum-abs`，旧文档与旧结果的数值逐位不变；规则本身进 IR 与 inputHash。
 *
 * 为什么把"多方向"拆成多个 RSA 工况，而不是在单个 RSA 工况内部直接做 SRSS：
 * 单个 RSA 工况的 `combined` 是各方向按 `spec.directions[].factor` 的 L1
 * 线性叠加（ADR-0075）；用它的幅值再与别的来源做 srss / 0.85 会得到
 * "先 L1 再 SRSS"的错误范数。因此 `srss` / `srss-0.85` 只接受单方向来源，
 * 多方向来源会给出可操作错误，提示把方向拆成独立 RSA 工况。
 */
export const COMBINATION_RESPONSE_SPECTRUM_RULES = [
  'linear-sum-abs',
  'srss',
  'srss-0.85',
] as const

export type CombinationResponseSpectrumRule =
  (typeof COMBINATION_RESPONSE_SPECTRUM_RULES)[number]

/** 运行时值是否是已登记的反应谱合成规则。 */
export function isCombinationResponseSpectrumRule(
  value: unknown,
): value is CombinationResponseSpectrumRule {
  return (
    typeof value === 'string' &&
    (COMBINATION_RESPONSE_SPECTRUM_RULES as readonly string[]).includes(value)
  )
}

/**
 * 荷载组合：工况结果的**组合方式** + 规范类别 + 系数。
 *
 * - `linear-add` / `absolute-add` / `envelope` 可以跨静力工况类型叠加 / 取包络；
 * - `linear-add` 引用**非线性 / 时程**工况是 **error**：叠加在物理上无效，
 *   必须串联（`continuesFrom`）而不是相加（ADR-0024 §4）；
 * - 反应谱（RSA）当前**只能**参与 `linear-add`（ADR-0075 的 S±R 包络）；
 *   `absolute-add` / `envelope` / `srss` 引用 RSA 是 **error**；
 * - `srss` 只对模态结果有意义（RSA 的 srss 语义尚未定义）。
 *
 * `factors` 用 `Record<string, number>`（工况**名** → 系数）：JSON 对象键只能是
 * 字符串，名字本来就是字符串，不会再出现 v3 那种"数字键被静默 String() 化"。
 * 重复键在 JSON 里就会被解析器合并掉，校验层**检查不到**——所以组合的
 * "同名工况给两次系数"这一旧问题在新格式下不存在。
 */
export interface DocumentLoadCombination {
  /** 组合名，文档内唯一（结果按名字索引）。 */
  readonly name: string
  /** 组合的数学种类，见 {@link CombinationKind}。 */
  readonly kind: CombinationKind
  /**
   * 规范类别，见 {@link CombinationCategory}；缺省 = 未分类（**不**猜成 `other`）。
   *
   * 与 `kind` 并列而不是派生：同一条 `envelope` 组合既可能是标准组合，也可能是
   * 准永久组合，叠加方式相同、规范口径不同。
   */
  readonly category?: CombinationCategory
  /**
   * 含 RSA 来源的 `linear-add` 组合的幅值合成规则（可选）。
   *
   * 缺省 = `linear-sum-abs`（既有 L1 幅值和，旧文档与旧结果兼容）；取值与
   * 约束见 {@link COMBINATION_RESPONSE_SPECTRUM_RULES}。规则只对含 RSA 的
   * `linear-add` 组合有效；显式写在其它组合上是校验错误，不会静默忽略。
   * 它决定结果的数值，因此必须进 IR 与 `inputHash`。
   */
  readonly responseSpectrumRule?: CombinationResponseSpectrumRule
  /** 工况名 → 系数；**至少一项**，名字必须存在于 `loadCases`。 */
  readonly factors: Readonly<Record<string, number>>
}


/**
 * 分组成员归属的两种语义（ADR-0035）。
 *
 * - `resolved`（**缺省**）：成员归属不存，由声明该 `kind` 的特化在查询时用
 *   `GroupKindSpec.resolve()` 按几何/属性规则算。旧文档没有本字段，行为不变。
 * - `explicit`：成员是**用户显式选择集**，存在 `DocumentMember.groupIds` 里；
 *   `kind` 只是自由标签，不要求任何特化注册，也不由特化派生成员。
 *
 * 两种语义**不混用**：一个组只能是其中一种，构件不能挂到 `resolved` 组上
 * （校验报 `member-group-not-explicit`）。
 */
export const GROUP_MEMBERSHIPS = ['explicit', 'resolved'] as const

export type GroupMembership = (typeof GROUP_MEMBERSHIPS)[number]

/** 运行时值是否是合法的成员归属语义（外部文档的字段不受类型约束）。 */
export function isGroupMembership(value: unknown): value is GroupMembership {
  return typeof value === 'string' && (GROUP_MEMBERSHIPS as readonly string[]).includes(value)
}

/**
 * 取一个组的成员归属语义；缺省 = `resolved`（旧文档行为，ADR-0035 D1）。
 *
 * 用 `?? resolved` 而不是按 `kind` 猜：`membership` 缺失只有一个含义——
 * "这是本字段引入之前的组，按旧语义（特化规则派生）解释"。
 */
export function groupMembershipOf(group: Group): GroupMembership {
  return group.membership ?? 'resolved'
}

/**
 * 显式编组的**显示颜色**契约（`Group.attributes.color`）。
 *
 * ## 为什么颜色存在 `attributes` 而不是新增 `Group.color`
 *
 * ADR-0035 D3 已经固定：`explicit` 组的 `attributes` 是"存与显示"的自由键值袋，
 * 通用层不解释其语义。颜色就是这样一个键——它不参与成员归属、不参与派生、
 * 不参与求解，只是显示偏好。新增一个顶层 `color` 字段会让"通用分组是不透明
 * 容器"的契约出现一个结构层特例，而它恰好只需要存与读。
 *
 * ## 只影响显示
 *
 * `groupColorOf` 只被客户端着色与图例读取；分析输入哈希走 `AnalysisModel`，
 * 编组本身不进 IR（只有施工阶段按组展开时才按 `groupIds` 读成员），因此
 * **改颜色不会让已算结果过期**——这正是"颜色只影响显示，不影响分析/结果"的
 * 落地方式。文档级规范化序列化（键排序 + 数字 toPrecision）自动覆盖
 * `attributes`，撤销记账 / 快照比较 / diff 都能看到颜色变化。
 *
 * ## 为什么 resolved 组不参与
 *
 * `resolved`（特化分组）的 `attributes` 字段语义由声明该 `kind` 的特化解释
 * （校验走 `GroupKindSpec.attributes` schema）。通用层再从里面取 `color`
 * 会让"通用编组颜色"与"特化属性"共用一个键名却语义不同；按组着色只属于
 * 用户显式定义的构件集合（ADR-0035 D1）。
 *
 * 大小写敏感地**保留用户输入**（`#4CC2FF` 不改成小写）：颜色是用户看到的值，
 * 静默改写在 diff 里会显示成一次无意义的编辑。
 */
export const GROUP_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

/**
 * 运行时值是否是合法的编组显示颜色。
 *
 * 只接受 `#rrggbb`（6 位十六进制，大小写均可）：3 位缩写 / 8 位带 alpha /
 * 颜色名都不接受——界面色板与自定义输入都写 `#rrggbb`，两种写法会让
 * "同一份文档里的颜色"出现两种序列化。
 */
export function isGroupColor(value: unknown): value is string {
  return typeof value === 'string' && GROUP_COLOR_PATTERN.test(value)
}

/**
 * 读一个组的**显示颜色**；缺失 / 非法 / `resolved` 组一律返回 `undefined`。
 *
 * 非法值不抛、也不回退成默认色：调用方（树色块 / 视口着色 / 图例）据此
 * 显示"这个组没有有效颜色"，而不是把一个坏字符串当成颜色画出来。非法值的
 * **报错**责任在校验器（`group-color-invalid`），读函数只做宽容读取。
 */
export function groupColorOf(group: Group | null | undefined): string | undefined {
  if (group === null || typeof group !== 'object') return undefined
  if (groupMembershipOf(group) !== 'explicit') return undefined
  const attributes: unknown = group.attributes
  if (attributes === null || typeof attributes !== 'object' || Array.isArray(attributes)) {
    return undefined
  }
  const raw: unknown = (attributes as Readonly<Record<string, unknown>>)['color']
  return isGroupColor(raw) ? raw : undefined
}

/**
 * 通用分组：**不透明容器**。
 *
 * 核心不定义任何具体种类的语义：`kind` 与 `attributes` 的含义、成员如何归属，
 * 全部由**声明该种类的特化**解释（ADR-0017 §三、ADR-0033）。新增一种组织轴
 * 不需要动通用文档结构。
 *
 * 成员归属有两种语义（ADR-0035）：
 *  - 缺省 / `resolved`：不存成员，由特化在查询时用 `GroupKindSpec.resolve()` 算；
 *    这样归属不会在几何/属性改动后过期；
 *  - `explicit`：**用户显式定义的构件集合**（管理与选择、批量操作、后续分步
 *    施工按组），成员存在 `DocumentMember.groupIds`（单一真相源，见该字段）。
 *
 * 通用编组与特化分组在文档字段上就分开，不混用（ADR-0033 D3）。
 */
export interface Group {
  /** 分组编号，同一类实体中唯一，删除不复用。 */
  readonly id: number
  /** 分组种类标识：由提供它的特化声明、跨特化全局唯一；核心不解释其语义。 */
  readonly kind: string
  readonly name: string
  /** 父分组 id（层级由特化定义）。 */
  readonly parentId?: number
  /** 排序值：排序口径由特化定义。 */
  readonly order?: number
  /**
   * 成员归属语义；**缺省 = `resolved`**（旧文档逐位不变，见 {@link GROUP_MEMBERSHIPS}）。
   *
   * `explicit` 是 P7.1 通用编组：成员存 `DocumentMember.groupIds`，`kind` 是自由
   * 标签（不要求注册特化种类），不能被 `resolve()` 派生。
   */
  readonly membership?: GroupMembership
  /**
   * 编组的**节点成员**：按坐标引用的结点列表（P7.4）。
   *
   * ## 为什么成员单一真相源在这里要开一个例外
   *
   * ADR-0035 D2 规定成员关系只存在对象侧（`DocumentMember.groupIds` /
   * `DocumentLink.groupIds`）。但**文档层没有结点实体**：结点是构件控制点 /
   * 板墙角点 / 体块顶点 / Link 端点按 {@link nodeKey} 合并出来的**派生产物**
   * （`ProjectDocument.isolatedNodes` 只是绘图锚点，也没有持久 id）。派生结点
   * 的 id 只是"本次视图里的顺序号"，写进文档会在增删构件后指向另一个结点。
   *
   * 因此节点成员只能**按坐标引用**，而坐标只能存在组这一侧——这是对"成员单一
   * 真相源在对象侧"的**显式例外**，不是遗忘：它的代价是几何改动后引用可能悬空，
   * 所以悬空只报 warning（`group-node-ref-dangling`），不挡文档打开。架构级正解
   * 是结点实体化（`nodes` + 构件 `nodeIds` 引用），另立 ADR，本轮不做。
   *
   * ## 规范化
   *
   * 写入路径（store / 服务端）必须先经 {@link normalizeNodeRefs}：按
   * {@link nodeKey} 容差量化到网格、按 `nodeKey` 去重、按 (x,y,z) 字典序排序。
   * 这样同一组坐标只有一种逐位表示（撤销记账 / 快照比较 / diff 不会把等价值
   * 看成改动）。空数组合并成省略字段；省略 = 没有节点成员（旧文档逐位不变）。
   *
   * ## 约束
   *
   * - 只允许出现在 `membership: 'explicit'` 的组上（resolved 组的成员由特化
   *   规则派生，不允许再有第二套显式成员来源）；
   * - 每项必须是 3 个有限数（坐标可以为 0，负坐标也合法）；
   * - 派生结点集合与 `isolatedNodes` 里都找不到该坐标时是 **warning**
   *   （`group-node-ref-dangling`），不是 error：几何改了不该让文档打不开；
   *   组面板显示"节点 N（其中 M 悬空）"。
   *
   * ## 边界：不参与施工阶段 / 按组赋值
   *
   * 结点不是可激活的单元，也没有可批量赋值的属性。含 `nodeRefs` 的组被施工
   * 阶段引用时显式拒绝；按组批量赋值把节点计入 `skipped` 并说明原因。
   */
  readonly nodeRefs?: readonly Point3[]
  /** 特化自己的属性；核心只负责存与显示。 */
  readonly attributes: Readonly<Record<string, JsonValue>>
}

/**
 * 派生值：自动值与人工覆盖并存。
 *
 * 配筋、截面选型这类数据工艺上必须允许设计师手改，但直接改会破坏"可重算"前提，
 * 所以统一成这个形状（ADR-0017 §九、数据清单 §5）。
 *
 * 规则：
 *  - **展示** `manual`（有则用），没有则展示 `auto`；
 *  - **保留** `auto` 永不丢弃；
 *  - **重算**只更新 `auto`，**不清除** `manual`；若自动值已变，
 *    界面必须提示"自动值已变，人工值可能已过期"；
 *  - **出书**两者都出并注明来源，这样一年后能回答"这根梁为什么配 4Φ25"。
 */
export interface DerivedValue<T> {
  /** 自动计算值；任何情况下都保留。 */
  readonly auto: T
  /**
   * 人工覆盖值；有它时展示它。
   *
   * `null` 与省略同义：**未覆盖**。JSON 存盘很自然会把"没有值"写成 `null`；
   * 若把 `null` 当覆盖，就会出现"展示 auto、却标记为已人工修改"的自相矛盾。
   */
  readonly manual?: T | null
  /** 谁、何时覆盖的（写进计算书与审计记录）。 */
  readonly overriddenBy?: string
}

/**
 * 取展示值：有 `manual` 时用 `manual`，否则用 `auto`。
 *
 * 用 `??` 而非 `||`：`manual` 可能是 `0` 或 `''` 这类合法值，
 * 用真值判断会把它们误当成"没有覆盖"；`null` 也被 `??` 正确归入未覆盖。
 */
export function displayValue<T>(value: DerivedValue<T>): T {
  return value.manual ?? value.auto
}

/** 是否已被人工覆盖；`undefined` 与 `null` 都算未覆盖。 */
export function isDerivedValueOverridden<T>(value: DerivedValue<T>): boolean {
  return value.manual !== undefined && value.manual !== null
}

/**
 * 重算：只替换 `auto`，`manual` 与 `overriddenBy` 原样保留。
 *
 * 这里返回新对象而不是原地改，是因为文档层是不可变数据（要能进撤销栈与 diff）。
 */
export function recomputeDerivedValue<T>(value: DerivedValue<T>, auto: T): DerivedValue<T> {
  return { ...value, auto }
}

/**
 * 分析类型。取数据清单 §2⑤ 的集合。
 *
 * 各类型的**实现状态**不在这里表达：文档层只记录"用户声明了什么"，
 * 能不能算由 IR 校验（`IMPLEMENTED_ANALYSIS_TYPES`）与求解器声明决定。
 * 这样读到一份用了新类型、但本程序还没实现的文档时，能如实报告"未实现"，
 * 而不是在解析期就把数据判为非法。
 *
 * `nonlinear-static` = **几何非线性静力**（共旋单元 + Newton 增量加载），
 * `p-delta` = **二阶分析**（线性 `frame3d` + 几何刚度 `K_g` 迭代）。两者是不同假定：
 * 前者在变形后构形上迭代，后者把小转角下的二阶效应压缩成"轴力对横向刚度的折减"。
 * `arc-length` = **弧长法**（共旋单元 + Crisfield 球面弧长约束）。它把载荷因子 λ
 * 也当作未知量，因此能连续跟踪**越过极限点之后**的完整平衡路径（λ 可以下降、
 * 甚至反号）。与 `nonlinear-static` 的关键差别不是"参数开关"：
 *  - 输入：弧长法需要 `analysisOptions.arcLength`（步数 / 迭代 / 容差 / 首步 λ），
 *    而 nonlinear-static 是 `loadSteps`（力控制、目标 λ=1）；
 *  - 输出：非线性静力给**一个终态**（λ=1 的位移/内力）；弧长法给**整条路径**
 *    （每个路径点的 λ 与位移范数），末态只是路径的最后一点、不对应设计荷载。
 * 因此它必须是**独立的分析类型**，而不是 nonlinear-static 加一个开关——
 * 否则工具/结果层会以为拿到的是"设计荷载下的静力解"，把峰后构形当有效结果。
 */
export const ANALYSIS_TYPES = [
  'linear',
  'nonlinear-static',
  'arc-length',
  'p-delta',
  'modal',
  'response-spectrum',
  'time-history',
  'buckling',
  'pushover',
] as const

export type AnalysisType = (typeof ANALYSIS_TYPES)[number]

/**
 * 模态阶数上限（`modal.numModes` / `buckling.numModes`）。
 *
 * 取 200：模态提取的成本随阶数上升，而工程上判断"取多少阶够"用的是**累计质量
 * 参与比**（90% 量级）——200 阶已经远超常见建筑结构的需求量级。上限的作用是
 * 挡住"手滑填 10000 阶"把一次求解变成几分钟/几 GB，而不是替用户判断够不够。
 */
export const MAX_MODAL_COUNT = 200

/**
 * 模态子空间迭代参数的上限（B-06）。
 *
 * 与 {@link MAX_MODAL_COUNT} 同口径：上限是挡住"手滑填一个天文数字"把一次
 * 求解变成无限循环 / 几 GB 子空间，而不是替用户判断参数够不够。两者都远
 * 小于 WASM / sidecar 的 u32 / usize 表示范围，避免跨后端截断或回绕。
 */
export const MAX_MODAL_ITER = 10_000
/** `subspaceExtra` 的上限（`p = q + extra`，q ≤ {@link MAX_MODAL_COUNT}）。 */
export const MAX_MODAL_SUBSPACE_EXTRA = 1_000

/** 质量源。模态 / 地震分析要用。 */
export type MassSource = 'dead' | 'dead+live'

/**
 * 模态分析设置（`analysisConfig.type === 'modal'` 时生效）。
 *
 * 这是**用户的求解参数**，不是派生默认值：换阶数必须改变 `inputHash` 并让旧结果
 * 过期（"半年后算不出同样的结果"是最难查的一类问题）。
 */
export interface ModalSettings {
  /** 要提取的模态阶数，≥1 的整数且 ≤ {@link MAX_MODAL_COUNT}。 */
  readonly numModes: number
}

/**
 * 弹性屈曲设置（`analysisConfig.type === 'buckling'` 时生效）。
 *
 * 屈曲因子 = 临界荷载 ÷ **参考工况荷载**，所以参考工况本身就是输入的一部分：
 * 换一条参考工况，同一结构会得到不同的因子。它必须进文档、进 `inputHash`。
 */
export interface BucklingSettings {
  /** 要提取的屈曲阶数，≥1 的整数且 ≤ {@link MAX_MODAL_COUNT}。 */
  readonly numModes: number
  /**
   * 参考工况名（必须存在于 `document.loadCases`）。
   *
   * 缺省时屈曲求解要求模型**恰好一个**工况；多工况又没指定参考工况会显式失败，
   * 平台不替用户在"第一条"与"最不利"之间做选择。
   */
  readonly referenceCase?: string
}

/**
 * 离散化设置。
 *
 * ⚠️ **`segmentsPerMember` 已从 v5 删除**（2026-11 用户裁决）：构件细分将来是
 * **构件级**设置，不是模型级。v4 文档若带该字段，迁移时丢弃并给 warning
 * （见 `construct-document-v8.ts`）；校验器对 v5 文档里残留的该字段同样给 warning。
 * **P1 不新增构件级细分字段/派生**——那是有字段但不生效的假功能，
 * 留到后续任务实现（届时细分真正参与派生与 inputHash）。
 *
 * 模型级只保留**与构件无关**的壳网格目标边长：它描述"整个模型的壳离散精度"，
 * 不按构件各自配置。
 */
export interface DiscretizationSettings {
  /** 壳单元的目标边长（米）；不适用时缺省。 */
  readonly shellTargetSize?: number
}

/**
 * 分析假定。
 *
 * 每条都要能勾选、能进计算书：假定是结论的一部分，不能藏在代码默认值里。
 */
export interface AnalysisAssumptions {
  readonly rigidDiaphragm: boolean
  readonly planeSection: boolean
  readonly slabInplaneStiffness: boolean
}

/** 阻尼设置（动力分析用）。 */
export interface DampingSettings {
  /** 阻尼比。 */
  readonly ratio: number
  /** Rayleigh 阻尼系数（α, β）。 */
  readonly rayleigh?: readonly [number, number]
}

/** 收敛设置（非线性用）。 */
export interface ConvergenceSettings {
  /** 最大迭代次数。 */
  readonly maxIterations: number
  /** 收敛容差。 */
  readonly tolerance: number
}

/**
 * 时程分析的积分参数（文档层）。
 *
 * 参数直接决定结果（步长影响精度、步数影响总时长），所以必须存在文档里、
 * 进 `inputHash`；"用哪组积分参数"不能是藏在代码里的默认值，否则同一份文档
 * 半年后算不出同样的结果。`analysisConfig.type === 'time-history'` 时必填。
 *
 * Rayleigh 系数在这里与 {@link DampingSettings.rayleigh} 是**两处来源**：
 * 前者是时程分析的直接输入（优先），后者是通用阻尼设置（缺省时才用）。
 * 单给阻尼比 `ratio` 仍无法用于时程——ζ → (α, β) 需要频率，派生阶段拿不到。
 */
export interface TimeHistorySettings {
  /** 时间步长（s），必须 > 0。 */
  readonly dt: number
  /** 步数，必须是 ≥ 1 的整数；总时长 = `dt × steps`。 */
  readonly steps: number
  /**
   * Rayleigh 质量阻尼系数 α（`C = αM + βK`）。
   *
   * 给出时优先于 `damping.rayleigh[0]`；必须有限且 ≥ 0，缺省 0 = 无质量比例阻尼。
   */
  readonly rayleighMass?: number
  /**
   * Rayleigh 刚度阻尼系数 β（`C = αM + βK`）。
   *
   * 给出时优先于 `damping.rayleigh[1]`；必须有限且 ≥ 0，缺省 0 = 无刚度比例阻尼。
   */
  readonly rayleighStiffness?: number
}

/**
 * P-Δ（二阶）分析的迭代参数（文档层）。
 *
 * 内核 `solvePDelta(max_iter, tolerance)` 用它们控制几何刚度回代：
 * 迭代上限决定会不会提前放弃、容差决定收敛到哪一轮，两者都**直接改变结果**，
 * 所以必须存在文档里、进 `inputHash`；"用哪组参数算的"不能是藏在代码里的默认值。
 *
 * 两项都可缺省，缺省值由 IR 契约给出（`DEFAULT_PDELTA`：20 / 1e-6，与内核缺省同口径）。
 * 只给其中一项时，另一项仍按缺省——派生**不会**替用户补一个显式值进 IR，
 * 这样"没特别要求"与"显式写了缺省值"在输入哈希上保持一致。
 */
export interface PDeltaSettings {
  /** 几何刚度回代的最大迭代轮数，必须是 ≥ 1 的整数；缺省 20。 */
  readonly maxIter?: number
  /** 相对位移收敛容差，必须是正的有限数；缺省 1e-6。 */
  readonly tolerance?: number
}

/**
 * 弧长法分析参数（文档层，`type: 'arc-length'`）。
 *
 * 与 {@link PDeltaSettings} 同一立场：这些参数**直接决定路径**（步子跨多大、
 * 极限点附近能不能收敛、首步 λ 多大），所以必须存在文档里、进 `inputHash`；
 * "用哪组参数算的"不能藏在代码默认值里。
 *
 * 四项都可缺省，缺省值由 IR 契约给出（`DEFAULT_ARCLENGTH`：100 / 50 / 1e-8 / 0.1，
 * 与内核 `ArcLengthOptions::default()` 同口径）。只给其中几项时其余仍按缺省——
 * 派生**不会**替用户补显式值进 IR（"没特别要求"与"显式写缺省值"得到同一份输入）。
 *
 * ⚠️ `psi` 是**首个增量步的载荷因子**（经验值 0.05–0.2），不是收敛参数：
 * 它决定第一个路径点的 Δλ，进而影响自适应弧长半径的起点。给 0 / 负数 / 非有限数
 * 会被内核当作"未指定"而退回缺省 0.1——那等于静默丢掉用户写下的配置，所以文档层
 * 直接报 error，不替它解释。
 */
export interface ArcLengthSettings {
  /** 最大增量步数，必须是 ≥ 1 的整数；缺省 100。 */
  readonly maxSteps?: number
  /** 每步 Newton 迭代上限，必须是 ≥ 1 的整数；缺省 50。 */
  readonly maxIter?: number
  /** 残差相对容差，必须是正的有限数；缺省 1e-8。 */
  readonly tolerance?: number
  /** 首个增量步的载荷因子 Δλ，必须是正的有限数（经验值 0.05–0.2）；缺省 0.1。 */
  readonly psi?: number
}

/* ─────────────────────── 反应谱：谱数据 + 组合设置 ───────────────────────
 *
 * 平台**不内置任何规范谱**（ADR-0018：条文属于规范插件）。反应谱分析在这里
 * 只承载两类东西：
 *
 *  1. **谱数据本身**（周期-谱值点列）——由用户或规范插件以数据形式给出；
 *  2. **组合规则**——SRSS / CQC / ABS，以及多方向合成系数。
 *
 * 两者都进文档、进 `inputHash`："用哪条谱、按什么系数合成"直接决定结果，
 * 不能是藏在代码里的默认值。规范插件将来产出的谱也只是"填进这个字段的数据"，
 * 本平台不判断它对应哪条条文。
 */

/** 反应谱的插值方式。 */
export type ResponseSpectrumInterpolation = 'linear' | 'log-log'

/**
 * 谱上的一个数据点。
 *
 * `period` 单位 s、`value` 的量纲由 {@link ResponseSpectrumSpec.kind} 决定。
 * 点列**必须按周期严格升序**：插值是"找左右相邻两点"，乱序点列会让同一周期
 * 落在不同的区间里（不同实现给出不同结果，却都不报错）。
 */
export interface ResponseSpectrumPoint {
  /** 周期（s）；`log-log` 插值要求 > 0。 */
  readonly period: number
  /** 谱值：`kind: 'acceleration'` 时 m/s²（伪加速度），`'displacement'` 时 m。 */
  readonly value: number
}

/**
 * 一条反应谱。
 *
 * ⚠️ 这里**没有"规范谱参数"**（特征周期、地震影响系数最大值、场地类别……）：
 * 那些是规范插件的事。本平台只认"点列 + 插值方式 + 值的量纲"这一层，
 * 因此同一个反应谱引擎对 GB / EC8 / ASCE 的谱都成立。
 *
 * `kind: 'displacement'` 给的是**位移谱** `S_d(T)`；内部按伪加速度口径
 * `S_a = ω²S_d` 使用（与加速度谱统一到同一条计算路径），不再假定 `S_a` 与
 * `S_d` 是两条独立数据。
 */
export interface ResponseSpectrumSpec {
  /** 周期-谱值点列，按周期严格升序。 */
  readonly points: readonly ResponseSpectrumPoint[]
  /**
   * 插值方式；缺省 `'linear'`（周期-谱值在原始坐标下线性插值）。
   *
   * 缺省取 `'linear'` 是为了**不替用户假设数据来自对数坐标**：多数规范的谱是
   * 按锚点（周期, 谱值）分段折线给出的，锚点之间线性插值就是该谱的定义；
   * 而在长周期段系统性地用 log-log 会**低估**谱值、用错方向。
   *
   * 若数据本身定义在**对数坐标**上（周期轴与谱值轴都取 log，地震工程里常见的
   * 数字谱 / 平滑谱），请显式写 `'log-log'`：此时对数插值才与原曲线一致，
   * 双线性插值会在区间内系统性地高估谱值。
   */
  readonly interpolation?: ResponseSpectrumInterpolation
  /**
   * 谱值的量纲：
   *  - `'acceleration'`：伪加速度谱（m/s²）；
   *  - `'displacement'`：位移谱（m），与伪加速度谱互相换算 `S_a = ω²S_d`。
   */
  readonly kind: 'acceleration' | 'displacement'
}

/**
 * 命名反应谱的**谱值单位**。
 *
 * 只允许两种：`'m/s²'` = 伪加速度谱 `S_a`，`'m'` = 位移谱 `S_d`。
 * 把量纲写进数据而不是只写"加速度/位移"两个字：文档里 0.5 到底是 0.5 m/s²
 * 还是 0.5 m，直接决定响应差一个 ω² 因子，不能靠字段名的语义去猜。
 */
export const RESPONSE_SPECTRUM_UNITS = ['m/s²', 'm'] as const

export type ResponseSpectrumUnit = (typeof RESPONSE_SPECTRUM_UNITS)[number]

/**
 * **命名反应谱库**里的一条谱（`ProjectDocument.responseSpectra[]`）。
 *
 * 它与 {@link ResponseSpectrumSpec} 是两种东西：
 *  - `ResponseSpectrumSpec` 是**分析输入**（IR / 工况内联谱）：点列 + 插值 + 量纲；
 *  - `ResponseSpectrumDef` 是**可复用定义**：多一个 id / name / damping / 描述，
 *    工况按 `spec.spectrumId` 引用它。
 *
 * 为什么要拆成定义：同一条规范谱会被多条工况（多方向、多方案）引用。
 * 内联在工况里时，"改谱"必须逐条工况改一遍，漏一条就会算出两套不一致的结果，
 * 而且没有任何报错。定义库让"改一处、所有引用一起变"成为默认行为。
 *
 * `id` 与其它实体共用文档级 `nextId`（删除不复用）；`name` 是给人看的标签，
 * 工况引用走 `id`（改名不会让引用悬空，与按名字引用的荷载样式不同）。
 */
export interface ResponseSpectrumDef {
  /** 实体 id，文档内唯一；删除不复用。 */
  readonly id: number
  /** 谱名，文档内唯一（只用于列表 / 报告，引用走 id）。 */
  readonly name: string
  /** 周期-谱值点列，按周期**严格升序**；至少一个点。 */
  readonly points: readonly ResponseSpectrumPoint[]
  /**
   * 该谱的阻尼比（`0 ≤ ζ < 1`）。
   *
   * 它是**定义级默认值**：新建反应谱工况时界面用它预填 `spec.damping`，
   * 求解仍以工况上的 `spec.damping` 为准（同一结构可以有不同阻尼假设的工况）。
   */
  readonly damping: number
  /** 谱值单位；决定 {@link points} 的 `value` 是 m/s² 还是 m。 */
  readonly unit: ResponseSpectrumUnit
  /**
   * 插值方式；缺省 `'linear'`。语义同 {@link ResponseSpectrumSpec.interpolation}。
   */
  readonly interpolation?: ResponseSpectrumInterpolation
  /** 备注（只做标注，不参与计算）。 */
  readonly description?: string
}

/** 谱值单位 → IR / 求解器使用的量纲判别式。 */
export function spectrumValueKindOfUnit(unit: ResponseSpectrumUnit): 'acceleration' | 'displacement' {
  return unit === 'm' ? 'displacement' : 'acceleration'
}

/** 模态组合方法。 */
export type SpectrumMethod = 'SRSS' | 'CQC' | 'ABS'

/** 全部组合方法（校验器与工具表共用一份，避免各写一遍字面量）。 */
export const SPECTRUM_METHODS = ['SRSS', 'CQC', 'ABS'] as const

/**
 * 一个方向的谱与它在多方向合成里的系数。
 *
 * `factor` 是**用户给定的多方向合成系数**（例如 1.0X + 0.3Y + 0.3Z 里的 1.0 / 0.3）。
 * 平台**不内置任何规范值**：不同规范的系数、以及"是否取绝对值/平方和"完全不同，
 * 强行替用户选一个就是替他做了规范决定。缺省 1.0 = 该方向按原值参与合成；
 * 多方向都没给系数时校验器会给 warning（提示"这多半不是你想要的规范组合"）。
 */
export interface SpectrumDirectionInput {
  /** 激励方向：0 = X，1 = Y，2 = Z。 */
  readonly dir: 0 | 1 | 2
  /** 该方向的反应谱。 */
  readonly spectrum: ResponseSpectrumSpec
  /**
   * 多方向合成系数；缺省 1（不改变该方向的量值）。
   *
   * 必须是 **≥ 0 的有限数**（ADR-0075）：反应谱结果按正幅值合成，负系数会让
   * "幅值"变成有符号量，无法与含 RSA 组合的 ± 包络一致。需要方向性 ± 包络时，
   * 请显式建立含该 RSA 工况的 `linear-add` 组合。
   *
   * 用绝对值无法表达的规则（如"主方向 ±30% 交替取包络"）不在这里表达：
   * 那是规范后处理，属于规范插件。
   */
  readonly factor?: number
}

/**
 * 文档层的一个方向谱（`ResponseSpectrumCaseSpec.directions[]`）。
 *
 * 与 IR 层 {@link SpectrumDirectionInput} 的区别只有 `spectrum` 可省略：
 * 文档里省略时由顶层 `spec.spectrumId` 解析出的命名谱补全；派生转 IR 时
 * 必须变成带谱的 {@link SpectrumDirectionInput}，IR / 求解器不接受空谱。
 *
 * `spectrum` 同时接受两种内联写法，避免历史文档打开时"校验能过、求解才报"：
 *  - IR 形状 `{ points, kind: 'acceleration' | 'displacement', interpolation? }`
 *    （`SpectrumDirectionInput` 的类型定义，新文档推荐）；
 *  - legacy 文档谱 `{ kind: 'inline', valueKind, points, interpolation? }`
 *    （与顶层 `spec.spectrum` 同形，派生转 IR 时规范化）。
 */
export interface DocumentSpectrumDirectionInput {
  /** 激励方向：0 = X，1 = Y，2 = Z。 */
  readonly dir: 0 | 1 | 2
  /**
   * 该方向的谱；省略时继承顶层谱来源（`spec.spectrumId` 解析出的命名谱，
   * 或 legacy v6 文档的顶层 inline `spec.spectrum`）。
   *
   * 顶层 `spectrumId` 与方向 `spectrum` 同时存在时显式 `spectrum` 优先；
   * 两者都没有、且顶层也没有 legacy inline `spec.spectrum` 时，文档校验报
   * `case-spectrum-direction-missing`。
   */
  readonly spectrum?: ResponseSpectrumSpec | SpectrumInput
  /**
   * 多方向合成系数；缺省 1（不改变该方向的量值）。
   *
   * 与 IR 层同一语义：必须 ≥ 0（ADR-0075）。文档层允许省略，IR 层按 1 处理。
   */
  readonly factor?: number
}

/**
 * 反应谱分析的组合设置。
 *
 * 既是文档层 `analysisConfig.responseSpectrum`，也是 IR 层
 * `analysisOptions.responseSpectrum`：它在两侧是同一份语义（"怎么组合"是输入），
 * 派生层只做校验与转写、不改写数值——否则"文档里写的"与"实际算的"会分叉。
 */
export interface SpectrumCombineOptions {
  /**
   * 组合方法：
   *  - `'SRSS'`：平方和开方 `√Σq_j²`（各阶视为互不相关）；
   *  - `'CQC'`：完全二次组合 `√ΣΣρ_jk q_j q_k`（考虑相邻模态相关性）；
   *  - `'ABS'`：绝对值求和 `Σ|q_j|`（最保守，用于需要包络的场合）。
   */
  readonly method: SpectrumMethod
  /**
   * CQC 用的模态阻尼比（**与模态阻尼一致**）；缺省 0.05。
   *
   * 只影响 CQC：`ζ → 0` 时 CQC 退化为 SRSS（相邻模态不相干）。
   * 必须是 `0 ≤ ζ < 1`；`ζ = 0` 合法（即"不做相关"），`ζ ≥ 1` 没有物理意义。
   */
  readonly dampingRatio?: number
  /**
   * 各方向的谱。**至少一个**（没有谱就没有反应谱分析可言）。
   *
   * 同一个 `dir` 不能重复出现：两个谱同一方向既不是"叠加"也不是"取大"，
   * 语义只能由调用方决定，平台不替它猜。
   */
  readonly directions?: readonly SpectrumDirectionInput[]
  /**
   * 最多用多少阶（显式给出时即**使用**这么多阶，受 `rank(M)` 限制）。
   *
   * 缺省时按 {@link targetMassRatio} 自动截断；可用于截断的模态数由该反应谱
   * 所引用模态工况的 `numModes` 决定（求解器按它提取模态）。
   * 显式给出时不再自动截断：想多留几阶看高阶贡献，就必须能真正用上它们；
   * 若这个阶数下累计参与比仍未达目标，结果里给 warning（不报错）。
   */
  readonly maxModes?: number
  /**
   * 累计质量参与比目标；缺省 0.90。
   *
   * 未达到时**给 warning 而不是报错**："阶数不够"是精度问题，不是求解失败；
   * 但用户必须看到"这份结果没覆盖到目标的模态质量"。
   */
  readonly targetMassRatio?: number
}

/**
 * 分析设置——**模型级只剩"怎么算"无关的公共设置**（ADR-0024 §1）。
 *
 * v3 的 `type` / `modal` / `buckling` / `timeHistory` / `pDelta` / `arcLength` /
 * `responseSpectrum` / `convergence` / `massSource` / `damping` **全部删除**：
 * 它们都是"这条工况怎么算"，已按类型搬进 {@link CaseSpecByType}。
 * 留在模型级会让同一模型只能有一种分析，并让"换阶数/换谱"这类输入无法按工况
 * 过期——这正是 ADR-0024 要消灭的东西。
 *
 * 这里保留的是**与具体分析无关**、且**影响派生几何**的设置：
 * 离散化（划分多少段）与分析假定（刚性楼板 / 平截面 / 板面内刚度）。
 */
export interface AnalysisConfig {
  readonly discretization: DiscretizationSettings
  readonly assumptions: AnalysisAssumptions
}

/**
 * 结构项目文档。
 *
 * 这是**唯一可信的存储形态**：可存盘、可撤销、可 diff。
 * 分析模型 IR、求解结果都由它派生，不反过来写回。
 */
export interface ProjectDocument {
  /** 坐标中间形状版本（`6`）；持久化文件请用 `ProjectDocumentV8`（`v9`）。 */
  readonly formatVersion: typeof FORMAT_VERSION_COORDINATE
  /** 文档标识；跨专业引用用 `{ docGuid, entityId }` 复合键，不给每个实体发 Guid。 */
  readonly guid: Guid
  readonly name: string
  /** 单位制。文档层固定 SI，界面负责显示换算。 */
  readonly units: 'SI'
  /**
   * 符号约定版本。
   *
   * 类型是 `string` 而不是字面量 `typeof CONVENTIONS`，因为要能**读入**旧版本文档
   * 并如实报告不一致；这不是让用户选约定，计算只接受当前版本。
   */
  readonly conventions: string
  /**
   * 本项目用到的特化插件 id。
   *
   * 缺插件时降级而不是失败：显式提示"需要装配哪个插件"，并允许只读打开，
   * 让用户能看见数据（ADR-0017 §五）。
   */
  readonly specializations: readonly string[]
  /** 本项目按哪些规范设计（ADR-0018 §五）；多规范可并存。 */
  readonly codes: readonly string[]
  /**
   * 下一个可用实体 id（持久化的高水位线）。
   *
   * 删除实体**不回退**这个计数器，所以已删除的 id 不会被重新发出——
   * 撤销、外部引用与计算结果里的 `member:12` 才能始终指向同一根构件。
   *
   * 单一计数器给所有实体类型发号，实际分配不会跨类重号；
   * 校验按集合分别查重复，因为引用字段本身带类型（`member` / `sectionId` …），
   * 跨类同号不会造成引用歧义。
   *
   * **例外：两类截面共享同一个 id 空间**（ADR-0045）。`sectionId` 只有一个数字，
   * 框架截面与面截面各自编号会让同一个数字指向两条定义，而引用字段分不出用户
   * 想指哪一条；所以 {@link frameSections} 与 {@link surfaceSections} 的 id
   * 必须**合并查重**。
   */
  readonly nextId: number
  readonly members: readonly DocumentMember[]
  /**
   * 框架截面（梁 / 柱 / 一维构件引用的截面）。
   *
   * 与 {@link surfaceSections} 是**两个物理独立**的集合（ADR-0045）：
   * 构件按 `kind` 决定去哪个集合解析 `sectionId`，不存在"一条截面两用"。
   * 两类共享 id 空间（见 {@link nextId}）。
   */
  readonly frameSections: readonly FrameSectionDef[]
  /**
   * 面截面（壳 / 板 / 膜 / 只导荷面引用的截面），口径只有厚度。
   *
   * 与 {@link frameSections} 分开存放：面截面只有 `params.thickness`，
   * 框架截面只有形状参数（或 `properties`）。混在一个数组里靠可选 `kind`
   * 推断用途，正是"改错用途要到求解才失败"的根源（ADR-0045）。
   */
  readonly surfaceSections: readonly SurfaceSectionDef[]
  readonly materials: readonly MaterialDef[]
  readonly groups: readonly Group[]
  readonly supports: readonly Support[]
  /**
   * 两结点之间的线性连接（半刚性节点 / 隔震垫 / 垫块等）。
   *
   * **可选**：本字段引入之前的文档没有它，缺省等价于"没有任何 Link"，
   * 不改变已有模型的派生结果与输入哈希。Link 不是构件、不派生 `frame3d`，
   * 也不会出现在 `memberToElements` 里（见 `derive.ts`）。
   */
  readonly links?: readonly DocumentLink[]
  /**
   * **刚性连接**（P5.2，ADR-0040）：两个坐标之间的自由度相等约束（MPC）。
   *
   * 与 {@link links} 同为可选字段：本字段引入之前的文档缺省 = 没有刚性连接，
   * 不改变已有模型的派生结果与输入哈希。
   *
   * 它不是构件、不派生单元；派生时两端坐标按容差落到**已派生结点**上，
   * IR 用 `mpcs`（每个自由度一条 MPC）表达，适配层调内核 `addMPC`。
   */
  readonly rigidLinks?: readonly DocumentRigidLink[]
  /**
   * **孤立结点**（绘图锚点）：只有坐标、没有构件连接的点。
   *
   * ## 它不是分析实体
   *
   * 文档层的结点是**派生产物**：构件的 `points` / 板墙的 `corners` / Link 的
   * `positions` 按 {@link nodeKey} 容差合并成分析结点（ADR-0017 §一）。本字段
   * 是给 3D 点画用的**锚点**，让用户先点出结点、再连构件。它
   *  - **不参与分析**：派生不会把它写进 IR（没有单元支撑的结点会让刚度矩阵奇异，
   *    `derive.ts` 末尾本来就会剔除孤立结点），因此也不进输入哈希；
   *  - **不能直接加支座 / 荷载**：`SupportTarget` 只允许 `member-end`，荷载同样
   *    只锚在构件端点上（ADR-0017 §七）。要给一个点加支座，请先连一根构件；
   *    连上之后该坐标会被派生结点取代，同一个点上的孤立结点条目应当删除
   *    （建构件的端点由调用方在同一撤销单元里清掉）；
   *  - 不占 `nextId`：没有其它实体引用它，身份就是坐标（与 `LoadPattern.loads`
   *    的"下标即身份"同一取舍）。
   *
   * 与 `links` 一样是**可选**字段：本字段引入之前的文档没有它，缺省等价于
   * "没有孤立结点"，不改变任何已有模型的派生结果与输入哈希。
   *
   * ## 技术债：结点实体化
   *
   * 当前设计里"结点是派生产物 + 孤立结点只是锚点"。SAP2000 的做法相反：
   * joint 是一等实体，构件用 `nodeIds` 引用它。提升结点为文档实体（`nodes` +
   * 构件引用）能让支座 / 荷载直接锚在结点上、孤立结点成为合法分析实体，代价是
   * schema 再升版 + 派生层重写。本轮不做（ADR 排期另定）。
   */
  readonly isolatedNodes?: readonly Point3[]
  /**
   * 荷载样式（可复用的荷载组）。
   *
   * 与 `loadCases` 是**两类**实体：样式存"施加什么"，工况存"用哪些样式、系数多少"。
   * 同一批荷载可以被多个工况引用，改样式即改所有引用它的工况——
   * 这正是把它从工况里拆出来的目的。
   */
  readonly patterns: readonly LoadPattern[]
  /**
   * 时程函数（可复用的波形定义；SAP2000 风格）。
   *
   * **可选**：本字段引入之前的文档没有它，缺省等价于"没有时程函数"，不改变
   * 已有模型的派生结果与输入哈希（时程工况的 legacy 内联波形仍然可算）。
   * 只有新式 `spec.timeHistoryLoads` / `spec.groundMotionFunction` 按名字引用它。
   */
  readonly timeFunctions?: readonly TimeFunction[]
  /**
   * 命名质量源（模态 / 时程 / 反应谱的「质量从哪来」）。
   *
   * **可选**：本字段引入之前的文档没有它，缺省等价于"只有材料密度质量"，
   * 旧文档的派生结果与输入哈希逐位不变。工况按 `spec.massSourceName` 引用。
   */
  readonly massSources?: readonly MassSourceDef[]
  /**
   * **命名反应谱库**：工况按 `spec.spectrumId` 引用这里的一条谱。
   *
   * **可选**：缺省等价于"没有命名谱"；v7 只接受 `spec.spectrumId` 引用，
   * legacy 内联谱会被 v8 校验器拒绝。谱点列不再内联在工况里。
   */
  readonly responseSpectra?: readonly ResponseSpectrumDef[]
  readonly loadCases: readonly DocumentLoadCase[]
  readonly loadCombinations: readonly DocumentLoadCombination[]
  // v3 的 `documentStages` 已删除：施工阶段是 `staged-construction` 工况的
  // `spec.stages`（ADR-0024 §1/§5）。模型级不再有"阶段"这一独立机制。
  readonly analysisConfig: AnalysisConfig
}

/** 一次实体 id 分配的结果。 */
export interface IdAllocation {
  /** 本次发出的 id。 */
  readonly id: number
  /** 分配之后的计数器值；调用方必须把它写回文档。 */
  readonly nextId: number
}

/**
 * 从文档计数器里取出下一个实体 id。
 *
 * 只依赖 `nextId`，因为**删除实体不参与分配**：已删除的编号永远不再出现。
 * 这是 `member:12` 能长期指向同一根构件、撤销与外部引用不会串号的前提。
 *
 * 返回新的 `nextId` 而不是原地修改：文档是可变数据的不可变视图，
 * 写回由调用方（模型 store）在同一个可撤销命令里完成。
 *
 * @throws 当文档的计数器不是正整数时抛出——它说明文档已被破坏，
 *         继续分配只会制造重复编号，不如立刻失败。
 */
export function allocateEntityId(document: Pick<ProjectDocument, 'nextId'>): IdAllocation {
  const id = document.nextId
  if (!Number.isInteger(id) || id < 1) {
    throw new Error(`文档的 id 计数器非法: ${String(id)}`)
  }
  return { id, nextId: id + 1 }
}

/* ═══════════════════════════════════════════════════════════════════════
 * v7 契约：joints 一等实体（Phase 1 只增不改）
 *
 * 目标形状见 `docs/schema-v3-joints-refactor-plan.md` §3。本段**不修改**
 * 上面的 v6 类型：`ProjectDocument` / `DocumentMember` / `Support` / `Group`
 * 仍是当前仓库、派生层与测试的输入。v7 只作为下一阶段的契约与迁移目标存在。
 * ═══════════════════════════════════════════════════════════════════════ */

/**
 * 结点上的**支座属性**（ADR-0057 §1）；缺省 = 自由结点。
 *
 * 支座不再是独立实体：它只是结点的一个属性，**删除结点即删除支座**。
 * 力学字段与 v6 `Support` / v7 曾经的 `SupportV7` 逐项相同，唯一被移走的是
 * 局部轴——它上移成了结点的 `csys`（一个结点只有一套坐标系，支座 / 节点荷载 /
 * 强制位移共用它）。
 *
 * 分量含义：结点有 `csys` → `fixed` / `springs` / `settlement` 的分量沿**局部轴**；
 * 否则沿全局轴。
 */
export interface JointSupport {
  readonly preset: SupportPreset
  /**
   * 固定自由度掩码（6 位，`0b111111` = 固接）。
   *
   * 缺省时由 `preset` 决定（`custom` **必须**给出）；给出时必须是 0–63 的整数。
   */
  readonly fixed?: number
  /** 弹簧刚度，6 个分量；`preset: 'spring'` 时必须给出。 */
  readonly springs?: SixDof
  /** 支座沉降，6 个分量（m / rad），按 `uX, uY, uZ, θX, θY, θZ` 顺序。 */
  readonly settlement?: SixDof
}

/**
 * v7 的**结点**：唯一几何来源。
 *
 * v6 的结点是派生产物（构件控制点按 {@link nodeKey} 合并），文档里没有身份；
 * v7 把它提升为一等实体后，构件只存拓扑、支座 / 结点荷载 / 编组都引用它，
 * `0.30000000000000004` 与 `0.3` 不再需要每处各写一遍容差比较。
 *
 * `id` 与**派生结点编号**同序（构造按派生遍历顺序分配，见
 * `documentV8FromCoordinates`），这样"文档 joint id == 结果结点编号"成为可依赖的不变量。
 */
export interface Joint {
  /** 结点编号，文档内唯一，删除不复用（独立水位线 {@link ProjectDocumentV8.nextJointId}）。 */
  readonly id: number
  /** 唯一几何来源（米）。 */
  readonly coords: Point3
  /** 可选名称，只用于显示与溯源，不参与计算。 */
  readonly name?: string
  /**
   * 结点局部坐标系；缺省 = 全局坐标轴。
   *
   * 它同时决定本结点上三组分量的含义：支座（`support`）、节点荷载
   * （`NodalLoadV7.components`）、强制节点位移（`DisplacementLoadV7.components`）。
   * 三行必须是右手单位正交基；校验器对形状 / 单位 / 正交 / 右手分别报
   * `joint-csys-invalid` / `-not-unit` / `-not-orthogonal` / `-left-handed`。
   */
  readonly csys?: LocalAxes
  /** 支座；缺省 = 自由结点。删除结点即删除支座。 */
  readonly support?: JointSupport
}

/**
 * v7/v8 的构件种类：在 v6 的 frame / surface / solid 之外把 Link 并入 `members`，
 * P4-A 再并入索（`kind: 'cable'`，两结点、只受拉、只能非线性静力求解）。
 *
 * v6 里 Link 是独立实体（{@link DocumentLink}），因为它"不是构件"（没有截面、
 * 材料、自重）。v7 把几何统一收进 `joints` 后，Link 与其它构件只剩"拓扑 +
 * 属性"这一共同形态，单独一个实体数组只会让"所有几何引用的校验"多一条路径；
 * 因此 v7 用 `kind: 'link'` 表达它，`stiffness` 是它独有的属性字段。
 *
 * 索与框架同为两结点一维构件，但力学语义不同（只受拉 + 几何非线性），
 * 因此是**独立 kind**，截面走独立的 `cableSections`（见 {@link CableSection}）。
 */
export const MEMBER_KINDS_V7 = ['frame', 'surface', 'solid', 'link', 'cable'] as const

export type MemberKindV7 = (typeof MEMBER_KINDS_V7)[number]

/**
 * v8 构件种类的**正式别名**（P4-A 起含 `cable`）。
 *
 * `MEMBER_KINDS_V7` 这个名字是 v7 结点化时留下的；从 ADR-0059 起它就是
 * v8 文档的 `members[].kind` 联合。为了不再让新调用方以为"v8 还有另一套
 * 种类表"，这里给出 v8 命名的别名（**同一份常量引用**，不是第二张表）。
 */
export const MEMBER_KINDS_V8 = MEMBER_KINDS_V7

export type MemberKindV8 = MemberKindV7

/**
 * 每种构件允许的 joint 个数。
 *
 * 与 v6 的几何字段一一对应：frame `points` 2 个；surface `corners` 3 / 4 个；
 * solid `vertices` 4（tet4）/ 8（hex8），**6 是计划 §3 预留的楔形顶点数**
 * （当前派生层尚未接通，见 `SOLID_VERTEX_COUNTS`）；link 2 个（零长 / 两结点），
 * 或 1 个（落地 Link，仅当 `linkGround === true`）；cable 2 个（与 frame 同拓扑、
 * 不同单元）。
 *
 * 写成一张表而不是散落在校验器 / 迁移 / 视图里的三元表达式：个数漂移会变成
 * "校验说 4 点、视图按 8 点投影"这种两侧都自洽、合起来错的结果。
 */
export const MEMBER_JOINT_COUNTS_V7: Readonly<Record<MemberKindV7, readonly number[]>> = {
  frame: [2],
  surface: [3, 4],
  solid: [4, 6, 8],
  link: [1, 2],
  cable: [2],
}

/** 运行时值是否是 v7 构件种类（外部文档 / 迁移输入不可信）。 */
export function isMemberKindV7(value: unknown): value is MemberKindV7 {
  return typeof value === 'string' && (MEMBER_KINDS_V7 as readonly string[]).includes(value)
}

/** 某种构件允许的 joint 个数（**引用同一张表**，不在调用点各写一份）。 */
export function memberJointCountsOf(kind: MemberKindV7): readonly number[] {
  return MEMBER_JOINT_COUNTS_V7[kind]
}

/** 该构件种类的 joint 个数是否合法。 */
export function isMemberJointCountValid(kind: MemberKindV7, count: number): boolean {
  return (MEMBER_JOINT_COUNTS_V7[kind] as readonly number[]).includes(count)
}

/**
 * v8 变截面桩号：截面引用改为 **字符串 id**（`sec-N`），与 v8 截面口径一致。
 *
 * 位置 / 排序 / 必须含两端等约束与 v6 {@link TaperStation} 完全相同。
 */
export interface TaperStationV8 {
  /** 沿杆长的归一化位置，0 = i 端，1 = j 端。 */
  readonly at: number
  /** 该位置处的框架截面 id（必须指向 `frameSections` 里的定义）。 */
  readonly sectionId: string
}

/** v8 变截面定义（nonprismatic member）；语义与 v6 {@link MemberTaper} 相同。 */
export interface MemberTaperV8 {
  readonly kind: 'linear' | 'stepped'
  readonly stations: readonly TaperStationV8[]
}

/**
 * v8 的构件：只存**拓扑引用**与属性，几何全部来自 {@link ProjectDocumentV8.joints}。
 *
 * 与 v6 {@link DocumentMember} 的差别：
 *  - `points` / `corners` / `vertices` 删除，改为 `joints`（顺序沿用原字段顺序）；
 *  - frame 增加 `interiorJoints`（T 形 / 中段交点，见 §3.1）；
 *  - `kind` 增加 `link`，用 `stiffness` 表达两结点之间的 6 个对角刚度；
 *  - `kind` 增加 `cable`（P4-A），两结点、只受拉、只能非线性静力求解；
 *  - **`materialId` 删除**：材料由截面 parts 承载（ADR-0059 §3）；
 *  - `sectionId` 改为字符串 id，并同时覆盖 frame / surface / cable 等各族截面。
 *
 * 其余属性字段（`beta` / `offsets` / `releases` / `segments` / `taper` /
 * `surface` / `plasticHinge` / `groupIds` / `prestrain`）按构件种类分派：
 * 框架专属字段出现在索上会被校验器显式拒绝，**不静默忽略**。
 */
export interface DocumentMemberV8 {
  /** 构件编号，文档内唯一，删除不复用（水位线 {@link ProjectDocumentV8.nextId}）。 */
  readonly id: number
  readonly kind: MemberKindV7
  readonly name?: string
  /**
   * 构件结点的**有序**引用（见 {@link MEMBER_JOINT_COUNTS_V7}）。
   *
   * 顺序就是原 v6 字段的顺序：frame 是 `points`（i→j）；surface 是 `corners`
   * 的周边顺序（三角面 3 / 四角面 4，**不新增绕向规则**，§7.0 D2）；
   * solid 是 `vertices`（4 → tet4、8 → hex8，顺序即内核结点顺序）；
   * link 是 `positions`（`[0]` = master、`[1]` = slave，与
   * {@link DocumentRigidLink.positions} 同序）；cable 是 i→j 两端。
   *
   * v10 起 link 允许 1 个 joint（落地 Link）：该 joint 是 i 端、j 端接地，
   * 此时必须 `linkGround === true`（见 {@link DocumentMemberV8.linkGround}）。
   */
  readonly joints: readonly number[]
  /**
   * 落在构件直线段**内部**的连接点（只对 frame 有意义）：
   * T 形接头、中段交叉点，按沿杆顺序（i → j）保存。
   *
   * 文档层**不把被穿过的构件拆成两根**：工程对象的身份（截面赋值、构件级结果
   * 包络、设计验算、构件荷载）仍作用在这一根构件上。派生时把每个内部连接点
   * 投影成参数 t，与 `segments` 的等分点一起切分单元（`memberToElements`
   * 一对多已支持）。约束（校验器负责）：
   *  - 引用的 joint 必须存在，且落在 `joints[0]`→`joints[1]` 的直线段上
   *    （容差 1 µm，`member-interior-joint-not-on-member`）；
   *  - 不得与端点重合（否则等于把构件缩成 0 长度）；
   *  - 必须按 t 严格递增保存，确定性迁移 / 撤销比较才能成立。
   */
  readonly interiorJoints?: readonly number[]
  /** 面的刚度行为；只有 `kind: 'surface'` 允许出现。 */
  readonly surface?: DocumentMemberSurface
  /**
   * 截面 id（frame → `frameSections`，surface → `surfaceSections`，
   * solid → `solidSections`，cable → `cableSections`；link 不用）。
   *
   * v8 的构件**不再有 `materialId`**：材料由截面承载（frame / surface 在 parts
   * 里，solid 是 {@link SolidSection.materialId}，cable 是
   * {@link CableSection.materialId}）。需要"同形状换材料"时复制截面
   * （同一几何、不同 materialId），而不是在构件上挂覆盖字段。
   */
  readonly sectionId?: string
  /**
   * Link 的两结点之间 6 个对角刚度（**全局坐标**，N/m / N·m/rad）；
   * 只有 `kind: 'link'` 允许出现，语义与 {@link DocumentLink.stiffness} 相同。
   *
   * **v10 兼容简写**：仅为没有 `linkPropertyId` 的 Link 保留（手写 / 测试输入）。
   * 规范写盘使用 `linkPropertyId` + `linkProperties`；若两者同时存在，以
   * `linkPropertyId` 为准、忽略 `stiffness` 并给 warning（校验器与派生同口径）。
   */
  readonly stiffness?: SixDof
  /**
   * 引用的 Link 属性（`linkProperties[].id`）；只有 `kind: 'link'` 允许出现。
   *
   * 与 `stiffness` 相比它是 v10 的规范方式：可表达非线性 / 耦合 / 隔震属性，
   * 并由多个 Link 共享。迁移把旧的 `stiffness` 包装成一条 `linear` 属性。
   */
  readonly linkPropertyId?: string
  /**
   * Link 的显式局部轴（零长 / 落地 Link）：给局部 x、y 方向向量，右手
   * z = x × y。2 结点非零长 Link 忽略它（局部轴由杆轴确定）。
   */
  readonly linkAxes?: LinkLocalAxes
  /**
   * 1 结点落地 Link：`joints` 长度 1（该 joint 为 i 端，j 端接地）。
   * 只有 `kind: 'link'` 允许出现；1 个 joint 时必须为 true，2 个 joint 时不能为 true。
   */
  readonly linkGround?: boolean
  /**
   * 索的**均匀初始（无应力）应变** `ε0`（无量纲）；只有 `kind: 'cable'` 允许出现。
   *
   * 符号与内核 `Cable::eps0` 一致：**负值 = 预张**（无应力长度
   * `L0·(1+ε0)` 比几何长度短，索被拉紧、轴力 `N > 0`）；正值 = 预压
   * （索会立即松弛，轴力 0）；省略 = 0（无预应力）。
   * 必须有限且 `ε0 > −1`（否则无应力长度 ≤ 0，索无法定义）。
   */
  readonly prestrain?: number
  readonly groupIds?: readonly number[]
  readonly taper?: MemberTaperV8
  readonly taperSegments?: number
  readonly segments?: number
  /**
   * 绕构件自身轴的转角（弧度，右手定则、正方向 i→j）。
   *
   * 框架与 Link 都生效：框架按截面朝向旋转；Link 在局部 1 轴旋转
   * （2 结点非零长：local 1 = unit(p2−p1)；零长 / 落地：local 1 由 {@link linkAxes}
   * 给出，缺省全局 X）。
   */
  readonly beta?: number
  readonly offsets?: MemberEndOffsets
  readonly releases?: DocumentMemberReleases
  readonly plasticHinge?: DocumentPlasticHinge
}

/**
 * v8 构件的别名（ADR-0059 的用语）。
 *
 * 与 {@link DocumentMemberV8} 是**同一类型**，只为让上游按 ADR 的
 * `StructMember` 名字消费；字段口径以 `DocumentMemberV8` 为准。
 */
export type StructMember = DocumentMemberV8

/**
 * v7 结点荷载：锚 joint，**没有位置概念**（ADR-0057 §1）。
 *
 * 节点荷载作用在**结点**上，不是构件上的某个点：v6 的 `member + end` 只是"没有
 * 结点实体"时的妥协锚点。任何 `member` / `end` / `at` / `t` / `position` 语义
 * 在 v7 一律不存在——带着这些键的文档会被校验器与 store 入口守卫**显式拒绝**
 * （不静默丢弃：丢一条荷载的结果会看起来正常却偏小）。
 *
 * 分量含义：
 *  - `components`（fx…mz）：结点有 `csys` → **局部系**；否则全局。派生在投影时
 *    把它们旋转到全局（IR / 内核的结点力恒全局）。
 *  - `direction: 'gravity'` + `q`：**恒全局**（重力方向与坐标系无关）。
 */
export interface NodalLoadV7 {
  readonly kind: 'nodal'
  /** 施加所在的 joint id。 */
  readonly joint: number
  readonly components?: NodalLoadComponents
  readonly direction?: 'gravity'
  readonly q?: number
}

/**
 * v7 强制节点位移：锚 joint，**没有位置概念**（语义同 {@link DisplacementLoad}）。
 *
 * 分量含义：结点有 `csys` → **局部系**；否则全局。派生**原样透传**（局部语义
 * 交给内核：`setConstraint` 的分量按结点局部系解释），因此派生是唯一换算点。
 */
export interface DisplacementLoadV7 {
  readonly kind: 'displacement'
  readonly joint: number
  readonly components: DisplacementLoad['components']
}

/** v7 线荷载：仍锚构件（几何在构件上，锚点不需要拆到 joint）。 */
export type LineLoadV7 = LineLoad
/** v7 面荷载：仍锚构件。 */
export type SurfaceLoadV7 = SurfaceLoad
/** v7 实体面压力：仍锚构件（面编号本身带方向）。 */
export type FacePressureLoadV7 = FacePressureLoad
/** v7 温度荷载：仍锚构件（约束应变作用在单元上）。 */
export type TemperatureLoadV7 = TemperatureLoad
/**
 * v7 应变荷载：仍锚构件，两种形态（frame 标量 `eps0` / 面三分量 `eps`）。
 *
 * 面形态是 **v7 起**才允许写入的（v6 编辑器只产生 frame 标量；坐标形状构造
 * 遇到面形态会报告 `strain-surface-in-v6`，但保留该条，见
 * `construct-document-v8.ts`）。
 */
export type StrainLoadV7 = StrainLoad | SurfaceStrainLoad

/** v7 荷载条目联合。 */
export type LoadV7 =
  | NodalLoadV7
  | LineLoadV7
  | SurfaceLoadV7
  | FacePressureLoadV7
  | TemperatureLoadV7
  | StrainLoadV7
  | DisplacementLoadV7

/** v7 荷载样式：荷载条目的锚点换成 v7 形状，其余字段与 v6 相同。 */
export interface LoadPatternV7 {
  readonly id: number
  readonly name: string
  readonly kind: LoadCaseKind
  readonly selfWeightMultiplier?: number
  readonly loads: readonly LoadV7[]
}

/**
 * v7 分组：节点成员从**坐标**（`nodeRefs`）改为 **joint id**（`jointIds`）。
 *
 * v6 只能按坐标引用节点，因为结点没有持久身份；坐标必须量化后存盘，几何一改
 * 就可能悬空。v7 有 joint 实体后，成员关系就是 id 集合，与其他成员关系同构。
 */
export interface GroupV7 {
  readonly id: number
  readonly kind: string
  readonly name: string
  readonly parentId?: number
  readonly order?: number
  readonly membership?: GroupMembership
  /**
   * 组的节点成员（joint id）。规范化要求：去重、**升序**、引用必须存在；
   * 空数组合并成省略字段。
   */
  readonly jointIds?: readonly number[]
  readonly attributes: Readonly<Record<string, JsonValue>>
}

/**
 * v7 刚性连接：两端从**坐标**改为 joint id。
 *
 * v6 的 rigid link 按坐标锚到已派生结点上；v7 有 joint 实体后直接引用。
 * `master` / `slave` 的顺序语义与 {@link DocumentRigidLink.positions} 相同
 * （master = 被依附端，slave = 被绑定端）。
 */
export interface DocumentRigidLinkV7 {
  readonly id: number
  readonly name?: string
  /** 被依附端（master）的 joint id。 */
  readonly master: number
  /** 被绑定端（slave）的 joint id。 */
  readonly slave: number
  /** 6 位自由度掩码（bit0 = uX … bit5 = θZ），1–63；省略 = 默认。 */
  readonly dofs?: number
}

/**
 * **v8 一等轴线对象**（ADR-0070 M0）。
 *
 * 轴线是**定位参照**，不是构件：它不参与派生 / 求解 / 规范验算，也不进输入哈希。
 * 曲线几何**直接复用**三维建模的 {@link GeoCurveShape}（`@building-in-one/bio-geo`
 * 的公开类型）——不允许结构侧另建一套曲线类型，否则"与建模完全一致"只能靠
 * 两份代码各自维护。坐标是世界坐标（米、Z 向上），与 {@link Joint.coords} 同一空间。
 *
 * 支持形式与三维建模逐项一致：`line` / `polyline`（含闭合）/ `arc` / `ellipse` /
 * `nurbs-curve` / `polycurve`。
 */
export interface StructAxis {
  /** 文档内唯一、删除不复用（独立水位线 {@link ProjectDocumentV8.nextAxisId}）。 */
  readonly id: number
  /** 仅显示与溯源，不参与计算。 */
  readonly name?: string
  /** 世界坐标曲线；与三维建模同一套 `GeoCurveShape`。 */
  readonly curve: GeoCurveShape
  /** 缺省 `true`；只影响显示，不影响捕捉配置（ADR-0070 §4）。 */
  readonly visible?: boolean
}

/**
 * **v8 结构项目文档**：joints 一等实体 + 材料对象 / 截面 parts 组合。
 *
 * 与 v6 {@link ProjectDocument} 的差异（见计划 §3 / ADR-0059）：
 *  - 新增 `joints` 与独立水位线 `nextJointId`（v6 `nextId` 继续给构件 /
 *    连接 / 组 / 截面 / 材料 / 荷载样式等发号，§7.0 D1）；
 *  - `members[].points / corners / vertices` 删除，改为 `joints`；
 *  - `supports[]` **整体删除**：支座是结点属性（`joints[].support`），局部轴是
 *    `joints[].csys`（ADR-0057）；仍带 `supports` 字段的文档会被校验器以
 *    `joint-support-attribute-required` 拒绝（绝不静默忽略——那会悄悄丢掉约束）；
 *  - `groups[].nodeRefs` 删除，改为 `jointIds`；
 *  - `isolatedNodes` 取消：**没有被任何构件引用的 joint 就是孤立结点**；
 *  - v6 的 `links` 并入 `members`（`kind: 'link'`）；
 *  - `frameSections` / `surfaceSections` / `solidSections` / `materials` 改成 v8 定义
 *    （{@link FrameSection} / {@link SurfaceSection} / {@link SolidSection} /
 *    {@link StructMaterial}）；截面的材料由 parts（或 solid 的 materialId）引用，
 *    构件不再有 `materialId`。
 *
 * 字段的物理含义、单位与约束直接沿用 v6（同一份 ADR-0017/0028/0045），
 * 这里不重复抄写。类型名 `ProjectDocumentV8` 是历史遗留，当前持久化版本为
 * {@link FORMAT_VERSION}（v10）；v9 经迁移入口单向升级，v8 及更早文件在打开
 * 边界直接拒绝（不做迁移）。v6 类型只作为坐标形状构造 / 只读投影的输入形状保留。
 */
export interface ProjectDocumentV8 {
  readonly formatVersion: typeof FORMAT_VERSION
  readonly guid: Guid
  readonly name: string
  readonly units: 'SI'
  readonly conventions: string
  readonly specializations: readonly string[]
  readonly codes: readonly string[]
  /**
   * 构件 / 编组 / 荷载样式 / 时程函数等**数字 id 实体**的下一个可用 id。
   *
   * v8 的截面 / 材料 id 是字符串（`sec-N` / `mat-N`），不参与这个水位线。
   */
  readonly nextId: number
  /**
   * 下一个可用 **joint** id（独立水位线，§7.0 D1）。
   *
   * 与 `nextId` 分开的理由：结点是几何实体，增删几何不应消耗构件编号；
   * 两者合用会让"移动一个结点"推高构件编号，外部引用与结果绑定无谓变化。
   */
  readonly nextJointId: number
  readonly joints: readonly Joint[]
  readonly members: readonly DocumentMemberV8[]
  readonly frameSections: readonly FrameSection[]
  readonly surfaceSections: readonly SurfaceSection[]
  /**
   * 体块截面：`family: 'solid'`，只有一个 materialId。
   *
   * 体块没有截面特性（A/Iu/Iv），但必须有材料来源；v8 删掉构件级 materialId
   * 后，这一族让 `member.sectionId` 继续是唯一引用（见 {@link SolidSection}）。
   */
  readonly solidSections: readonly SolidSection[]
  /**
   * 索截面：`family: 'cable'`，材料 + 面积（无 I / J）。
   *
   * 与 frame / surface / solid 共享一个 id 空间（`member.sectionId` 只有一个
   * 字符串，同一个 id 不能同时指向两条定义）。`kind: 'cable'` 的构件只能引用
   * 这一族；引用其它族由校验器报 `section-kind-mismatch`。
   */
  readonly cableSections: readonly CableSection[]
  readonly materials: readonly StructMaterial[]
  /**
   * Link 属性定义（v10 / ADR-0100）。**可选**：没有 Link 属性的旧文档仍可打开
   * （缺省 = 没有属性定义）；`kind: 'link'` 构件用 {@link DocumentMemberV8.linkPropertyId}
   * 引用它。`id` / `name` 文档内唯一。
   */
  readonly linkProperties?: readonly LinkPropertyDef[]
  readonly groups: readonly GroupV7[]
  /** 刚性连接（可选；缺省 = 没有）。 */
  readonly rigidLinks?: readonly DocumentRigidLinkV7[]
  readonly patterns: readonly LoadPatternV7[]
  readonly timeFunctions?: readonly TimeFunction[]
  readonly massSources?: readonly MassSourceDef[]
  readonly responseSpectra?: readonly ResponseSpectrumDef[]
  readonly loadCases: readonly DocumentLoadCase[]
  readonly loadCombinations: readonly DocumentLoadCombination[]
  readonly analysisConfig: AnalysisConfig
  /**
   * **一等轴线对象**（ADR-0070 M0）。
   *
   * **可选**：本字段引入之前的文档没有它，缺省等价于"没有任何轴线"——旧 v8
   * 文档零迁移即可打开，派生 / 求解 / 输入哈希逐位不变（轴线不参与分析）。
   *
   * 打开时逐条校验（`axis-id-invalid` / `axis-curve-unsupported` /
   * `axis-curve-invalid` / `axis-name-invalid`），任何 error 都拒绝整份文档，
   * 不静默丢弃条目（见 `axis.ts`）。
   */
  readonly axes?: readonly StructAxis[]
  /**
   * 下一个可用 **axis id**（独立水位线，ADR-0070 §1）。
   *
   * 与 `nextId` / `nextJointId` 分开：删除轴线不回退水位线，否则撤销 / 外部
   * 引用里的 `axis:12` 会指向另一条线。缺省时按现有 `axes` 的最大 id + 1 推导
   * （旧文档没有该字段也合法）；存在时必须是 ≥ 1 的整数，且**大于**全部 axis id。
   */
  readonly nextAxisId?: number
}
