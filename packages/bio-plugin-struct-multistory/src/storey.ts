/**
 * `storey` 分组种类与楼层编组模型 —— 多高层特化的第一项能力。
 *
 * 按 [ADR-0017](../../../docs/adr/0017-struct-core-and-specializations.md) §三，
 * 通用核不认识"楼层"，只认识"分组"；`kind = 'storey'` 的语义、
 * `attributes` 的解释、成员归属全部由本文件负责。核心只负责存与显示。
 *
 * ## 两种楼层编组形态（ADR-0085）
 *
 * 1. **显式楼层编组**（推荐）：`membership: 'explicit'` 的通用编组，保留原有
 *    `kind`（如 `selection`）与其它属性，只额外写入命名空间字段
 *    `attributes.storey = { elevation, height, tower?, order? }`。成员来自该组
 *    自身显式关联的构件/连接与 `jointIds`，几何显式给出（可由对话框自动推算）。
 * 2. **规则楼层编组**（兼容）：旧 `kind = 'storey'` 且 `membership` 省略 /
 *    `resolved` 的组，几何在 `attributes.elevation / height`，成员由标高带规则
 *    在全模型派生。行为保持 100% 兼容。
 *
 * 取消楼层指定只删除 `attributes.storey`，组名、成员、颜色与施工阶段引用全部
 * 无损保留；未安装本 Addon 时通用校验器对 explicit 组不报 `group-kind-unknown`。
 *
 * ## 规则楼层的归属规则（决策点，必须与测试一致）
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
 *
 * ## 节点作用域（多塔防串层，ADR-0085 §3.3）
 *
 * 显式楼层编组的节点集合**只**来自该编组自身：`jointIds` ∪ 该组构件的端点
 * `joints`，再按 `NODE_SNAP_TOLERANCE` 映射到 `AnalysisModel.nodes`。层顶节点
 * 是该集合中 `|z - (elevation + height)| <= tol` 的节点；层底节点优先取集合中
 * `|z - elevation| <= tol` 的节点。若仅选了楼面构件、缺少层底节点，只在
 * **同一 tower** 内找紧邻下一层的层顶节点作底参照；找不到就显式 skipped，
 * **绝不退回全模型扫描**，防止多塔同标高互串。旧 resolved 楼层仍保持全模型
 * 标高带扫描（历史文档与测试 100% 兼容）。
 */

import {
  NODE_SNAP_TOLERANCE,
  groupMembershipOf,
  nodeKey,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  DocumentMemberV8,
  GroupKindSpec,
  GroupV7,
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

/** 显式楼层编组的 `attributes.storey` 契约（ADR-0085 §3.1）。 */
export interface StoreyAttribute extends StoreyGeometry {
  /** 可选塔号（如 "T1"、"主楼"），缺省视为默认单塔。 */
  readonly tower?: string
  /** 可选层序（用于展示排序；缺省按 tower + elevation 升序）。 */
  readonly order?: number
}

/** 解析 `attributes.storey` / 规则楼层属性的结果（不抛异常）。 */
export type StoreyAttributeParse =
  | { readonly ok: true; readonly value: StoreyAttribute }
  | { readonly ok: false; readonly reason: string }

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 安全读取 `attributes`：坏文档（null / 非对象）退化成空属性，不抛 TypeError。 */
function attributesOf(group: GroupV7): Readonly<Record<string, unknown>> {
  return isRecord(group.attributes) ? group.attributes : {}
}

/** 解析一个楼层属性对象（显式 `attributes.storey` 的值或规则楼层的 attributes）。 */
export function parseStoreyAttribute(raw: unknown): StoreyAttributeParse {
  if (!isRecord(raw)) {
    return {
      ok: false,
      reason:
        '缺少楼层属性对象：需要 elevation（层底标高，m）与 height（层高，m，>= 0），' +
        '可选 tower（塔号）与 order（层序）。',
    }
  }
  const elevation = raw['elevation']
  const height = raw['height']
  if (typeof elevation !== 'number' || !Number.isFinite(elevation)) {
    return { ok: false, reason: `elevation 必须是有限数值（m），实际 ${describe(raw['elevation'])}。` }
  }
  if (typeof height !== 'number' || !Number.isFinite(height)) {
    return { ok: false, reason: `height 必须是有限数值（m），实际 ${describe(raw['height'])}。` }
  }
  if (height < 0) {
    return { ok: false, reason: `height=${height} m 为负；层高必须 >= 0。` }
  }
  const towerRaw = raw['tower']
  let tower: string | undefined
  if (towerRaw !== undefined) {
    if (typeof towerRaw !== 'string') {
      return { ok: false, reason: `tower 必须是字符串塔号，实际 ${describe(towerRaw)}。` }
    }
    if (towerRaw.trim() === '') {
      return { ok: false, reason: 'tower 不能是空字符串；不需要塔号时省略该字段。' }
    }
    tower = towerRaw.trim()
  }
  const orderRaw = raw['order']
  let order: number | undefined
  if (orderRaw !== undefined) {
    if (typeof orderRaw !== 'number' || !Number.isFinite(orderRaw)) {
      return { ok: false, reason: `order 必须是有限数值，实际 ${describe(orderRaw)}。` }
    }
    order = orderRaw
  }
  return {
    ok: true,
    value: {
      elevation,
      height,
      ...(tower === undefined ? {} : { tower }),
      ...(order === undefined ? {} : { order }),
    },
  }
}

function describe(value: unknown): string {
  if (value === undefined) return '未给出'
  if (typeof value === 'number' && Number.isNaN(value)) return 'NaN'
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

/** 是否是显式楼层编组：explicit 且带有 `attributes.storey` 键（合法或待校验）。 */
export function isExplicitStoreyGroup(group: GroupV7): boolean {
  if (group === null || typeof group !== 'object') return false
  if (groupMembershipOf(group) !== 'explicit') return false
  return Object.hasOwn(attributesOf(group), 'storey')
}

/**
 * 读取一个楼层编组的属性；显式与规则两种形态统一到这里。
 *
 * - explicit：必须带 `attributes.storey` 对象；
 * - resolved（旧规则组）：`attributes.elevation / height`，没有 tower/order。
 */
export function storeyAttributeOf(group: GroupV7): StoreyAttributeParse {
  const attributes = attributesOf(group)
  if (groupMembershipOf(group) === 'explicit') {
    if (!Object.hasOwn(attributes, 'storey')) {
      return {
        ok: false,
        reason:
          '显式编组没有 attributes.storey（尚未指定为楼层编组）；请先在「多高层 → 指定楼层」中指定。',
      }
    }
    return parseStoreyAttribute(attributes['storey'])
  }
  const parsed = parseStoreyAttribute({
    elevation: attributes['elevation'],
    height: attributes['height'],
  })
  return parsed
}

/** 楼层属性非法时的可操作原因（已带"楼层 attributes 非法"前缀）。 */
export function storeyAttributeProblem(group: GroupV7): string {
  const parsed = storeyAttributeOf(group)
  return parsed.ok ? '' : `楼层 attributes 非法：${parsed.reason}`
}

/** 楼层形态：explicit 或 resolved（旧规则组）。 */
export function storeyFormOf(group: GroupV7): 'explicit' | 'resolved' {
  return groupMembershipOf(group) === 'explicit' ? 'explicit' : 'resolved'
}

/**
 * 读出楼层的层底标高与层高；缺字段或非有限数值时返回 `undefined`。
 *
 * 兼容显式与规则两种形态。`height` 可以是 0（零高度层，表示"只有一根标高线"）；
 * 负数视为非法。
 */
export function storeyGeometry(group: GroupV7): StoreyGeometry | undefined {
  const parsed = storeyAttributeOf(group)
  return parsed.ok ? { elevation: parsed.value.elevation, height: parsed.value.height } : undefined
}

/** 楼层塔号；缺省（含规则组）返回 `undefined`。 */
export function storeyTowerOf(group: GroupV7): string | undefined {
  const parsed = storeyAttributeOf(group)
  return parsed.ok ? parsed.value.tower : undefined
}

/** 用于同塔判定的键：缺省塔号与显式塔号不相等，但所有缺省组彼此同塔。 */
export function storeyTowerKeyOf(group: GroupV7): string {
  return storeyTowerOf(group) ?? ''
}

/** 展示排序值：显式 `storey.order` → 组 order → 标高。 */
export function storeyDisplayOrder(group: GroupV7): number {
  const parsed = storeyAttributeOf(group)
  if (parsed.ok && parsed.value.order !== undefined) return parsed.value.order
  if (typeof group.order === 'number' && Number.isFinite(group.order)) return group.order
  const geometry = storeyGeometry(group)
  return geometry?.elevation ?? 0
}

/**
 * 文档里的楼层分组（ADR-0085）：显式带 `attributes.storey` 的组与旧规则
 * `kind === 'storey'` 组，保持文档顺序（排序由调用方/模型树负责）。
 */
export function storeyGroups(doc: ProjectDocumentV8): readonly GroupV7[] {
  const groups = Array.isArray(doc.groups) ? doc.groups : []
  return groups.filter((group) =>
    groupMembershipOf(group) === 'explicit'
      ? isExplicitStoreyGroup(group)
      : group.kind === 'storey',
  )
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

/** 显式楼层编组显式关联的构件 id（`member.groupIds.includes(group.id)`，含 link）。 */
export function explicitStoreyMemberIds(
  doc: ProjectDocumentV8,
  group: GroupV7,
): readonly number[] {
  if (!Array.isArray(doc.members)) return []
  const ids: number[] = []
  for (const member of doc.members) {
    if (Array.isArray(member.groupIds) && member.groupIds.includes(group.id)) ids.push(member.id)
  }
  return ids
}

/**
 * 显式楼层编组的节点集合：`group.jointIds` ∪ 该组构件/连接端点 `joints`。
 *
 * 不扫描全模型——这是多塔同标高防串层的基础（ADR-0085 §3.3）。
 */
export function explicitStoreyJointIds(
  doc: ProjectDocumentV8,
  group: GroupV7,
): readonly number[] {
  const ids = new Set<number>()
  if (Array.isArray(group.jointIds)) {
    for (const jointId of group.jointIds) {
      if (typeof jointId === 'number' && Number.isInteger(jointId) && jointId > 0) ids.add(jointId)
    }
  }
  if (Array.isArray(doc.members)) {
    for (const member of doc.members) {
      if (!Array.isArray(member.groupIds) || !member.groupIds.includes(group.id)) continue
      if (!Array.isArray(member.joints)) continue
      for (const jointId of member.joints) {
        if (typeof jointId === 'number' && Number.isInteger(jointId) && jointId > 0) ids.add(jointId)
      }
    }
  }
  return [...ids].sort((left, right) => left - right)
}

/**
 * 由编组包含的所有 joint（含成员端点）的 z 坐标推算楼层几何：
 * `elevation = min(z)`、`height = max(z) - min(z)`。
 *
 * 只对显式/通用编组有意义（规则组本身已有 elevation/height）。没有有限 z 的
 * 节点时返回 `undefined`；纯楼面编组会得到 `height = 0`，由用户在对话框中填层高。
 */
export function suggestStoreyGeometry(
  doc: ProjectDocumentV8,
  group: GroupV7,
): StoreyGeometry | undefined {
  const joints = jointCoordinatesOf(doc)
  const jointIds = explicitStoreyJointIds(doc, group)
  let minimum: number | undefined
  let maximum: number | undefined
  for (const jointId of jointIds) {
    const point = joints.get(jointId)
    if (point === undefined) continue
    const z = point[2]
    if (!Number.isFinite(z)) continue
    if (minimum === undefined || z < minimum) minimum = z
    if (maximum === undefined || z > maximum) maximum = z
  }
  if (minimum === undefined || maximum === undefined) return undefined
  return { elevation: minimum, height: maximum - minimum }
}

/**
 * 某一层的构件 id（按文档顺序）。
 *
 * 显式楼层：成员取自该组显式关联的构件；规则楼层：由标高带在全模型派生。
 * 这是 `GroupKindSpec.resolve` 的实现，也被层构件数指标复用——两处必须走同一套
 * 规则，否则"模型树里这一层有 12 个构件、指标却说 11 个"。
 */
export function storeyMembers(doc: ProjectDocumentV8, group: GroupV7): readonly number[] {
  const geometry = storeyGeometry(group)
  if (geometry === undefined) return []
  if (groupMembershipOf(group) === 'explicit') {
    if (!isExplicitStoreyGroup(group)) return []
    return explicitStoreyMemberIds(doc, group)
  }
  const joints = jointCoordinatesOf(doc)
  const members: number[] = []
  if (!Array.isArray(doc.members)) return members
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

/** 显式楼层编组的自动划层方案（ADR-0085 §4，纯数据）。 */
export interface ExplicitStoreyProposalOptions {
  /** 标高聚类/归属容差（m）；缺省 1 mm，非法值回退缺省。 */
  readonly tolerance?: number
  /** 塔号（可选）；写入 `attributes.storey.tower` 并参与默认命名。 */
  readonly tower?: string
  /** 命名前缀（可选）；缺省：有塔号用 `${tower}-`，否则无前缀。 */
  readonly namePrefix?: string
}

export interface ProposedExplicitStorey {
  readonly name: string
  readonly geometry: StoreyGeometry
  readonly order: number
  readonly tower?: string
  readonly memberIds: readonly number[]
  readonly jointIds: readonly number[]
}

/**
 * 按模型控制点标高聚类生成**显式**楼层编组方案。
 *
 * 与旧 `proposeStoreys` 同一套标高带归属规则，但产物可直接落成 explicit 组：
 * 写入成员/节点与 `attributes.storey`，后续指标走显式作用域（多塔防串层）。
 * 纯函数，不写文档；调用方在一条事务里创建组并分配 id。
 */
export function proposeExplicitStoreys(
  doc: ProjectDocumentV8,
  options: ExplicitStoreyProposalOptions = {},
): readonly ProposedExplicitStorey[] {
  const tolerance =
    typeof options.tolerance === 'number' &&
    Number.isFinite(options.tolerance) &&
    options.tolerance >= 0
      ? options.tolerance
      : STOREY_ELEVATION_TOLERANCE
  const towerRaw = typeof options.tower === 'string' ? options.tower.trim() : ''
  const tower = towerRaw === '' ? undefined : towerRaw
  const levels = proposedLevels(doc, tolerance)
  if (levels.length === 0) return []
  const joints = jointCoordinatesOf(doc)
  const prefix =
    typeof options.namePrefix === 'string' && options.namePrefix.trim() !== ''
      ? options.namePrefix
      : tower === undefined
        ? ''
        : `${tower}-`
  const proposals: ProposedExplicitStorey[] = []
  for (let index = 0; index < levels.length; index += 1) {
    const elevation = levels[index]
    if (elevation === undefined) continue
    const height = proposedHeight(levels, index)
    const memberIds: number[] = []
    const jointIdSet = new Set<number>()
    if (Array.isArray(doc.members)) {
      for (const member of doc.members) {
        const z = lowestControlPointElevation(joints, member)
        if (z === undefined) continue
        if (!storeyBandContains(elevation, height, z, tolerance)) continue
        memberIds.push(member.id)
        if (Array.isArray(member.joints)) {
          for (const jointId of member.joints) {
            if (typeof jointId === 'number' && Number.isInteger(jointId) && jointId > 0) {
              jointIdSet.add(jointId)
            }
          }
        }
      }
    }
    proposals.push({
      name: `${prefix}${index + 1}层`,
      geometry: { elevation, height },
      order: index + 1,
      ...(tower === undefined ? {} : { tower }),
      memberIds,
      jointIds: [...jointIdSet].sort((left, right) => left - right),
    })
  }
  return proposals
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
function proposedLevels(
  doc: ProjectDocumentV8,
  tolerance: number = STOREY_ELEVATION_TOLERANCE,
): readonly number[] {
  const elevations: number[] = []
  const joints = jointCoordinatesOf(doc)
  if (!Array.isArray(doc.members)) return []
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
    if (first === undefined || z - first > tolerance) levels.push(z)
  }
  return levels
}

/* ─────────────────────────── 分析节点作用域 ─────────────────────────── */

/** 节点集合（按 AnalysisModel node id）与缺项原因。 */
export interface StoreyNodeSets {
  readonly form: 'explicit' | 'resolved'
  readonly geometry: StoreyGeometry
  readonly tower?: string
  readonly topNodeIds: readonly number[]
  readonly bottomNodeIds: readonly number[]
  /** 显式楼层缺层顶节点时的原因；resolved 恒 undefined（调用方按旧文案）。 */
  readonly topProblem?: string
  /** 显式楼层缺层底节点时的原因；resolved 恒 undefined（调用方按旧文案）。 */
  readonly bottomProblem?: string
  /** 显式楼层底节点来自哪个参照；用于诊断/测试。 */
  readonly bottomSource?: 'own' | 'previous-storey' | 'support'
}

function modelNodesByKey(model: AnalysisModel): ReadonlyMap<string, readonly number[]> {
  const map = new Map<string, number[]>()
  if (!Array.isArray(model.nodes)) return map
  for (const node of model.nodes) {
    if (node === null || typeof node !== 'object' || !Array.isArray(node.coords)) continue
    const coords = node.coords
    if (!Number.isFinite(coords[0]) || !Number.isFinite(coords[1]) || !Number.isFinite(coords[2])) {
      continue
    }
    const key = nodeKey(coords, NODE_SNAP_TOLERANCE)
    const bucket = map.get(key)
    if (bucket === undefined) map.set(key, [node.id])
    else if (!bucket.includes(node.id)) bucket.push(node.id)
  }
  return map
}

/** 把文档 joint id 按 `NODE_SNAP_TOLERANCE` 映射到模型节点 id。 */
export function modelNodeIdsForJoints(
  doc: ProjectDocumentV8,
  model: AnalysisModel,
  jointIds: readonly number[],
): readonly number[] {
  const joints = jointCoordinatesOf(doc)
  const byKey = modelNodesByKey(model)
  const result = new Set<number>()
  for (const jointId of jointIds) {
    const point = joints.get(jointId)
    if (point === undefined) continue
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[2])) {
      continue
    }
    const matches = byKey.get(nodeKey(point, NODE_SNAP_TOLERANCE))
    if (matches === undefined) continue
    for (const nodeId of matches) result.add(nodeId)
  }
  return [...result].sort((left, right) => left - right)
}

function modelNodeZById(model: AnalysisModel): ReadonlyMap<number, number> {
  const map = new Map<number, number>()
  if (!Array.isArray(model.nodes)) return map
  for (const node of model.nodes) {
    if (node === null || typeof node !== 'object' || !Array.isArray(node.coords)) continue
    map.set(node.id, node.coords[2])
  }
  return map
}

function nodeIdsAtElevation(
  nodeZById: ReadonlyMap<number, number>,
  nodeIds: readonly number[],
  elevation: number,
  tolerance: number,
): readonly number[] {
  const result: number[] = []
  for (const nodeId of nodeIds) {
    const z = nodeZById.get(nodeId)
    if (z === undefined || !Number.isFinite(z)) continue
    if (Math.abs(z - elevation) <= tolerance) result.push(nodeId)
  }
  return result
}

/** 所有模型节点中，标高接近 `elevation` 的节点 id（旧 resolved 口径）。 */
function allModelNodeIdsAtElevation(
  model: AnalysisModel,
  elevation: number,
  tolerance: number,
): readonly number[] {
  const result: number[] = []
  if (!Array.isArray(model.nodes)) return result
  for (const node of model.nodes) {
    if (node === null || typeof node !== 'object' || !Array.isArray(node.coords)) continue
    const z = node.coords[2]
    if (!Number.isFinite(z)) continue
    if (Math.abs(z - elevation) <= tolerance) result.push(node.id)
  }
  return result
}

/**
 * 计算一个楼层编组的层顶/层底模型节点集合。
 *
 * 几何非法返回 `undefined`（调用方用 {@link storeyAttributeProblem} 给出原因）。
 * 显式楼层严格限定在自身节点作用域内；只有层底缺失时才在同塔更低楼层找参照。
 */
export function storeyNodeSets(
  doc: ProjectDocumentV8,
  model: AnalysisModel,
  group: GroupV7,
  allStoreys: readonly GroupV7[],
  tolerance: number = STOREY_ELEVATION_TOLERANCE,
): StoreyNodeSets | undefined {
  const parsed = storeyAttributeOf(group)
  if (!parsed.ok) return undefined
  const geometry = { elevation: parsed.value.elevation, height: parsed.value.height }
  if (groupMembershipOf(group) !== 'explicit') {
    const topElevation = geometry.elevation + geometry.height
    return {
      form: 'resolved',
      geometry,
      topNodeIds: allModelNodeIdsAtElevation(model, topElevation, tolerance),
      bottomNodeIds: allModelNodeIdsAtElevation(model, geometry.elevation, tolerance),
    }
  }

  const tower = parsed.value.tower
  const nodeZById = modelNodeZById(model)
  const scopeJointIds = explicitStoreyJointIds(doc, group)
  const scopeNodeIds = modelNodeIdsForJoints(doc, model, scopeJointIds)
  const topElevation = geometry.elevation + geometry.height
  const topNodeIds = nodeIdsAtElevation(nodeZById, scopeNodeIds, topElevation, tolerance)
  let bottomNodeIds = nodeIdsAtElevation(nodeZById, scopeNodeIds, geometry.elevation, tolerance)
  let bottomSource: 'own' | 'previous-storey' | 'support' = 'own'
  if (bottomNodeIds.length === 0) {
    // 同塔更低楼层：层顶标高必须与本层层底吻合（ADR-0085 §3.3），再取层顶
    // 标高最近的一层；错层/缺层不能拿别的标高当层底，否则会按错误层高除。
    const towerKey = storeyTowerKeyOf(group)
    const sameTowerLower = (Array.isArray(allStoreys) ? allStoreys : [])
      .filter(
        (candidate) =>
          candidate.id !== group.id &&
          isExplicitStoreyGroup(candidate) &&
          storeyTowerKeyOf(candidate) === towerKey &&
          storeyGeometry(candidate) !== undefined,
      )
      .map((candidate) => {
        const candidateGeometry = storeyGeometry(candidate) as StoreyGeometry
        return {
          group: candidate,
          geometry: candidateGeometry,
          topElevation: candidateGeometry.elevation + candidateGeometry.height,
        }
      })
      .filter(
        (entry) =>
          entry.geometry.elevation < geometry.elevation &&
          Math.abs(entry.topElevation - geometry.elevation) <= tolerance,
      )
      .sort(
        (left, right) =>
          Math.abs(left.topElevation - geometry.elevation) -
            Math.abs(right.topElevation - geometry.elevation) ||
          right.geometry.elevation - left.geometry.elevation,
      )
    for (const candidate of sameTowerLower) {
      const candidateTopElevation = candidate.topElevation
      const candidateScope = modelNodeIdsForJoints(
        doc,
        model,
        explicitStoreyJointIds(doc, candidate.group),
      )
      const candidateTop = nodeIdsAtElevation(
        nodeZById,
        candidateScope,
        candidateTopElevation,
        tolerance,
      )
      if (candidateTop.length > 0) {
        bottomNodeIds = candidateTop
        bottomSource = 'previous-storey'
        break
      }
    }
    // 最底层且没有更低楼层：只有在**单塔**（所有楼层都没有/同一塔号）时才允许
    // 用标高处的支座节点作底参照；多塔下全局扫描会串塔，宁可不给。
    if (bottomNodeIds.length === 0) {
      const storeys = Array.isArray(allStoreys) ? allStoreys : []
      const singleTower =
        storeys.length > 0 && storeys.every((candidate) => storeyTowerKeyOf(candidate) === towerKey)
      if (singleTower) {
        const supportJointIds = (Array.isArray(doc.joints) ? doc.joints : [])
          .filter((joint) => joint.support !== undefined)
          .map((joint) => joint.id)
        const supportNodeIds = modelNodeIdsForJoints(doc, model, supportJointIds)
        const supportBottom = nodeIdsAtElevation(
          nodeZById,
          supportNodeIds,
          geometry.elevation,
          tolerance,
        )
        if (supportBottom.length > 0) {
          bottomNodeIds = supportBottom
          bottomSource = 'support'
        }
      }
    }
  }

  const base = {
    form: 'explicit' as const,
    geometry,
    ...(tower === undefined ? {} : { tower }),
    topNodeIds,
    bottomNodeIds,
    bottomSource,
  }
  if (topNodeIds.length === 0) {
    return {
      ...base,
      topProblem:
        `显式楼层编组「${group.name}」缺少层顶节点：组内节点中没有标高 ` +
        `${topElevation} m（±${tolerance} m）的节点；请把该层竖向构件（柱/墙）或层顶节点` +
        '加入编组，或检查 elevation / height 属性。',
    }
  }
  if (bottomNodeIds.length === 0) {
    return {
      ...base,
      bottomProblem:
        `显式楼层编组「${group.name}」缺少层底节点：组内节点中没有标高 ` +
        `${geometry.elevation} m（±${tolerance} m）的节点，同塔` +
        `${tower === undefined ? '（默认塔）' : `「${tower}」`}内也没有更低楼层的层顶可作底参照；` +
        '请补充柱/墙等竖向构件、把层底节点加入编组，或检查同塔更低楼层是否已指定。',
    }
  }
  return base
}

/* ─────────────────────────── 分组种类声明 ─────────────────────────── */

/**
 * `storey` 分组种类。
 *
 * `attributes` 用平台既有的 `ValueSpec` 描述，文档校验器据此校验
 * （`group-attributes-invalid`），界面据此渲染属性表——同一份声明两处用。
 * `height` 没有设 `minimum: 0`：ValueSpec 表达不了"开区间"，
 * 0 在这里是合法值（零高度层），负数由 {@link storeyGeometry} 拒绝。
 *
 * 显式楼层编组的 `attributes.storey` 不走本 schema：explicit 组的 attributes
 * 是通用层自由键值袋（ADR-0035），本插件用 {@link parseStoreyAttribute} 校验。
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
