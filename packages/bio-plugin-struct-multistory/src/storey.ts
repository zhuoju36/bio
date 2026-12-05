/**
 * `storey` 分组种类 —— 多高层特化的第一项能力。
 *
 * 按 [ADR-0017](../../../docs/adr/0017-struct-core-and-specializations.md) §三，
 * 通用核不认识"楼层"，只认识"分组"；`kind = 'storey'` 的语义、
 * `attributes` 的解释、成员归属全部由本文件负责。核心只负责存与显示。
 *
 * ## 归属规则（决策点，必须与测试一致）
 *
 * 构件按**最低控制点标高**（`points[].z` 的最小值）归层，落在哪一层的
 * `[elevation, elevation + height)` 带内就属于哪一层：
 *
 *  - **柱归柱底所在层**：柱的两个控制点里 z 最小的是柱底；
 *  - **梁归梁面所在层**：梁的两个控制点同标高，那个标高就是梁所在的楼面，
 *    因此梁属于**以该楼面为层底**的那一层（上一层梁在"下一层"的空间里，
 *    这正是工程上楼面梁属于其上方楼层的习惯）；
 *  - **跨层柱归柱底那一层**：`z = 0 → 8` 的柱只属于架空跨 0–4 与 4–8 的
 *    底层，不会同时出现在两层。跨层归属是"柱属于其柱底所在层"的直接后果。
 *
 * **不是按构件重心、也不是按最高点**：按最高点会让跨层柱同时属于顶层，
 * 按重心会让 0–4 的柱在"层高 4、重心 2"上把 4 m 的梁抢进底层。
 *
 * ## 容差（为什么不是 `NODE_SNAP_TOLERANCE`）
 *
 * 楼层标高是**工程值**：设计图上写 3.600、4.200，来自人的输入与 CAD 导出的
 * 标注；它不像结点坐标那样经过浮点运算的数值积分。CAD 导出/手输在毫米位上
 * 常有抖动（3.5995 与 3.600）。
 *
 * `NODE_SNAP_TOLERANCE = 1e-6 m`（1 µm）是**结点合并**容差，用来吸收浮点尾差；
 * 拿它判楼层会把差 0.5 mm 的两根梁分到两层——这比"合并错了"更危险：
 * 层间位移角会按错误的层高算，而结果看起来完全正常。
 * 楼层间距在工程上远大于 1 mm（常用 3–6 m），1 mm 不会把相邻层并掉。
 *
 * 容差同时用于两处，必须一致：`propose()` 聚类楼层标高、`resolve()` 判断归属。
 * 两处用不同容差会出现"生成的楼层表里明明有一层，构件却归不进去"。
 *
 * ## 边界与容差语义
 *
 * - 层间带是**半开区间** `[elevation - tol, elevation + height - tol)`：
 *   落在下一层楼面附近（±tol）的构件归**下一层**，不归本层——否则相邻两层
 *   会在楼面处重叠，一根梁同时属于两层；
 * - `height > 0` 时按上面的层间带；`height = 0` 时按 **±tol 的标高带**
 *   （见 {@link storeyBandContains}），因为零高度层没有"带"可言，
 *   但单层模型/只有屋面板的模型仍然需要一个能吸附构件的层；
 * - 不在任何层间带内的构件**不归任何楼层**，不强行塞进顶层或底层：
 *   那种构件该由模型检查报告（"该构件不属于任何楼层"），而不是在这里猜。
 *   猜错不会报错，只会让层间指标悄悄算在错误的层上。
 */

import type {
  DocumentMemberV8,
  GroupKindSpec,
  GroupV7,
  JsonValue,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

/**
 * 楼层标高容差（米）。
 *
 * 取 1 mm：吸收 CAD 导出与手工输入的毫米位抖动，同时远小于工程层高。
 * 为什么不直接用契约包的 `NODE_SNAP_TOLERANCE`（1 µm）：那是**结点合并**容差，
 * 不是**楼层归类**容差——两者混用会把 0.5 mm 的标高差判成不同楼层，
 * 而层间指标会静默按错误层高计算。详细理由见文件头。
 *
 * 与 `NODE_SNAP_TOLERANCE` 的关系只应停留在"数量级不同、用途不同"这一句：
 * 这里**刻意不**写成 `NODE_SNAP_TOLERANCE * 1000` 之类的推导，否则将来有人
 * 调结点容差时，楼层归类会跟着动，而且是无声的。
 */
export const STOREY_ELEVATION_TOLERANCE = 1e-3

/**
 * `propose()` 返回的分组的占位 id。
 *
 * `Group.id` 是必填的，而 `propose()` 无权发号（发号要动文档的 `nextId`，
 * 属调用方的可撤销命令）。用 **0** 而不是 1、2、3：合法实体 id 是正整数，
 * 占位值一眼可辨；若占用 1、2、3，调用方忘了重新分配就会与真实分组撞号。
 */
export const PROPOSED_STOREY_ID = 0

/** 楼层几何：层底标高与层高（米）。 */
export interface StoreyGeometry {
  readonly elevation: number
  readonly height: number
}

/**
 * 从 `Group.attributes` 取一个有限数值。
 *
 * 缺失、`null`、`NaN`、`Infinity`、字符串一律视为"没有"——**不抛异常**。
 * 理由：`resolve()` 会在模型树渲染时被调用，而用户可能正以只读方式打开一份
 * 坏文档（ADR-0017 §五）。属性非法这件事由文档校验器报
 * `group-attributes-invalid`（error，阻止进入计算），这里只负责让界面别崩。
 */
function attributeNumber(group: GroupV7, key: string): number | undefined {
  // 类型上 attributes 不可为 null，但磁盘/网络来的文档不保证；`?? {}` 让坏值退化成
  // "没有属性"（→ 不归任何构件），而不是 TypeError。
  const attributes: Readonly<Record<string, JsonValue>> = group.attributes ?? {}
  const value = attributes[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 读出楼层的层底标高与层高；缺字段或非有限数值时返回 `undefined`。
 *
 * `height` 可以是 0（零高度层，表示"只有一根标高线"）；负数视为非法。
 */
export function storeyGeometry(group: GroupV7): StoreyGeometry | undefined {
  const elevation = attributeNumber(group, 'elevation')
  const height = attributeNumber(group, 'height')
  if (elevation === undefined || height === undefined) return undefined
  if (height < 0) return undefined
  return { elevation, height }
}

/**
 * v7 文档里 joint id → 坐标（唯一几何来源）。
 *
 * 楼层归属只关心"控制点的 z"，但 v7 的几何在 `joints[]` 里、构件只存
 * `joints` 引用；这里在插件内建一次表，避免每根构件各扫一遍整份结点集合。
 */
type JointCoordinates = ReadonlyMap<number, Point3>

function jointCoordinatesOf(document: ProjectDocumentV8): JointCoordinates {
  const coords = new Map<number, Point3>()
  // 运行时文档可能来自手改 JSON：`joints` 不是数组时退化成"没有几何"，
  // 楼层归属返回空集，不抛 TypeError（坏文档由校验器报）。
  if (!Array.isArray(document.joints)) return coords
  for (const joint of document.joints) coords.set(joint.id, joint.coords)
  return coords
}

/** 构件两端 / 控制点的坐标；拓扑引用悬空时跳过坏引用（不抛）。 */
function memberControlPoints(
  joints: JointCoordinates,
  member: DocumentMemberV8,
): readonly Point3[] {
  const points: Point3[] = []
  if (!Array.isArray(member.joints)) return points
  for (const jointId of member.joints) {
    const point = joints.get(jointId)
    if (point !== undefined) points.push(point)
  }
  return points
}

/**
 * 构件的最低控制点标高（米）。
 *
 * 构件没有任何有限 z 坐标时返回 `undefined`（该构件不参与楼层归属）——
 * 畸形坐标由文档校验器报 `member-joint-*` / `joint-coords-invalid`，这里不抛。
 */
export function lowestControlPointElevation(
  joints: JointCoordinates,
  member: DocumentMemberV8,
): number | undefined {
  const points = memberControlPoints(joints, member)
  let lowest: number | undefined
  for (const point of points) {
    const z = point[2]
    if (!Number.isFinite(z)) continue
    if (lowest === undefined || z < lowest) lowest = z
  }
  return lowest
}

/**
 * 标高 `z` 是否落在某一层里。
 *
 * - `height > 0`：`[elevation - tol, elevation + height - tol)`。
 *   上界减 `tol` 是刻意的：距下一层楼面 ±tol 内的构件归**下一层**，
 *   相邻两层的区间不重叠。若写成 `elevation + height`，楼面上的梁会同时属于
 *   上下两层——"同一根梁在两层"没有正确答案，只能靠约定消灭；
 * - `height = 0`：`|z - elevation| <= tol` 的标高带。零高度层没有层间带，
 *   若不特殊处理，它的 `[elevation - tol, elevation - tol)` 恒为空集，
 *   单层模型的全部构件都会无处归属；
 * - `height < 0` 或任一值非有限：`false`（非法数据不参与归属）。
 */
export function storeyBandContains(
  elevation: number,
  height: number,
  z: number,
  tolerance: number = STOREY_ELEVATION_TOLERANCE,
): boolean {
  if (!Number.isFinite(elevation) || !Number.isFinite(height) || !Number.isFinite(z)) return false
  if (height < 0) return false
  if (height === 0) return Math.abs(z - elevation) <= tolerance
  return z >= elevation - tolerance && z < elevation + height - tolerance
}

/**
 * 某一层的构件 id（按文档顺序）。
 *
 * 这是 `GroupKindSpec.resolve` 的实现，也被层构件数指标复用——两处必须走同一套
 * 规则，否则"模型树里这一层有 12 个构件、指标却说 11 个"。
 */
export function storeyMembers(doc: ProjectDocumentV8, group: GroupV7): readonly number[] {
  const geometry = storeyGeometry(group)
  if (geometry === undefined) return []
  const joints = jointCoordinatesOf(doc)
  const members: number[] = []
  for (const member of doc.members) {
    const z = lowestControlPointElevation(joints, member)
    if (z === undefined) continue
    if (storeyBandContains(geometry.elevation, geometry.height, z)) members.push(member.id)
  }
  return members
}

/**
 * 按已有构件标高生成楼层表。
 *
 * 规则（ADR-0017 §三"成员归属不存、由特化现算"的配套建议值）：
 *
 *  1. 取**所有构件控制点**的 z（不是每根构件的最低点）：柱顶/梁面同样是楼面；
 *  2. 按 {@link STOREY_ELEVATION_TOLERANCE} 聚类：与**簇首值**比较，不滚动比较。
 *     滚动比较会把 0、0.6 mm、1.2 mm 三个点链式并成一簇（容差被偷偷放大）；
 *  3. 每簇一个楼层：`elevation` 取簇首值（模型里真实存在的标高，不取均值——
 *     均值会造出一个谁也没画过的标高），`height` 取下一簇减本簇；
 *  4. **顶层高度取上一层高度**（`levels[n-1] - levels[n-2]`）。取 0 会让顶层
 *     变成零高度层，顶层梁/屋面板虽然还能靠 ±tol 吸附，但层间位移角没有层高
 *     可除，顶层指标会整层消失；沿用上一层层高是工程上最常用的默认值，
 *     也让"顶层也是一个层间带"这一假设在数据上可见。
 *  5. **只有一个标高时高度为 0**：没有上一层可参照，如实给 0（零高度层语义
 *     见 `storeyBandContains`），不凭空造一个层高。
 *
 * **体块（`solid`，如基础）不参与楼层表**：体块底/顶标高不是楼面，把它算进去会在
 * 地下凭空多出一层。其余种类（柱、梁、墙、板、支撑…）的端点都参与。
 *
 * 返回的 `Group.id` 是占位值 {@link PROPOSED_STOREY_ID}；调用方必须用
 * `allocateEntityId` 重新分配并写回 `nextId`。`order` 直接取标高，让模型树
 * 按标高排序而不依赖数组顺序。
 *
 * 空文档返回空数组——"没有构件"就是"提不出楼层表"，不是错误。
 */
export function proposeStoreys(doc: ProjectDocumentV8): readonly GroupV7[] {
  const levels = proposedLevels(doc)
  if (levels.length === 0) return []
  return levels.map((elevation, index) => ({
    id: PROPOSED_STOREY_ID,
    kind: storeyKind.kind,
    name: `${index + 1}层`,
    order: elevation,
    attributes: { elevation, height: proposedHeight(levels, index) },
  }))
}

/** 顶层沿用上一层层高；只有一层时给 0。 */
function proposedHeight(levels: readonly number[], index: number): number {
  const elevation = levels[index]
  const next = levels[index + 1]
  const previous = levels[index - 1]
  if (elevation === undefined) return 0
  if (next !== undefined) return next - elevation
  if (previous !== undefined) return elevation - previous
  return 0
}

/** 聚类后的标高表（升序、去重、容差内合并）。 */
function proposedLevels(doc: ProjectDocumentV8): readonly number[] {
  const elevations: number[] = []
  const joints = jointCoordinatesOf(doc)
  for (const member of doc.members) {
    if (member.kind === 'solid') continue
    // 同 storeyMembers：畸形 / 悬空引用退化成"没有控制点"，不抛。
    for (const point of memberControlPoints(joints, member)) {
      const z = point[2]
      if (Number.isFinite(z)) elevations.push(z)
    }
  }
  elevations.sort((a, b) => a - b)

  const levels: number[] = []
  for (const z of elevations) {
    const first = levels.at(-1)
    // 与簇首比较而不是与前一个点比较：后者会链式合并（0 / 0.6 / 1.2 mm → 一簇）。
    if (first === undefined || z - first > STOREY_ELEVATION_TOLERANCE) levels.push(z)
  }
  return levels
}

/**
 * `storey` 分组种类。
 *
 * `attributes` 用平台既有的 `ValueSpec` 描述，文档校验器据此校验
 * （`group-attributes-invalid`），界面据此渲染属性表——同一份声明两处用。
 * `height` 没有设 `minimum: 0`：ValueSpec 表达不了"开区间"，
 * 0 在这里是合法值（零高度层），负数由 {@link storeyGeometry} 拒绝。
 */
export const storeyKind: GroupKindSpec = {
  kind: 'storey',
  label: '楼层',
  attributes: {
    elevation: { type: 'number', required: true, description: '层底标高（米）' },
    height: { type: 'number', required: true, description: '层高（米）' },
  },
  resolve: (group, doc) => storeyMembers(doc, group),
  propose: (doc) => proposeStoreys(doc),
}
