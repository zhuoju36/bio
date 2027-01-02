/**
 * **坐标几何 → v8 文档**的构造核心 + v8 → v6 只读校验视图。
 *
 * ## 为什么还保留坐标形状
 *
 * v8 文档以 `joints[]` 为唯一几何来源，构件只存 joint id。但"新建"（最小工程
 * 模型）与测试夹具仍用坐标描述几何（可读性最好，图纸提取 / 参数化生成也天然
 * 产出坐标）。{@link documentV8FromCoordinates} 是**坐标 → joints 的唯一构造
 * 实现**：最小模型构造、测试夹具都经它落成 v8。
 *
 * **它不是兼容层**：v7 / v6 **文件**的打开路径已删除（打开只接受 v8），构造
 * 输入必须已经是 v8 的材料 / 截面定义；构造只负责把构件几何坐标落成 joint。
 *
 * ## v6 只读视图
 *
 * {@link toV6View} 把 v8 的**拓扑 / 荷载 / 工况**投影回 v6 形状，只用于打开
 * 校验边界补齐仍只有 v6 实现的内容规则。截面 / 材料定义**不投影**：v8 的定义
 * 由 {@link validateProjectDocumentV8} 自己校验；投影里置空可避免 v6 用旧口径
 * 重复报错。产品编辑 / 派生 / 显示路径不得经过它（`scripts/check-no-v6.mjs` 守护）。
 *
 * ## 纯函数
 *
 * 不读文件、不写文件、不改调用方对象：所有数组都是新数组，构件属性按浅拷贝
 * 共享（文档层按不可变数据处理）。
 */

import {
  FORMAT_VERSION,
  FORMAT_VERSION_COORDINATE,
  LINK_DOFS,
  NODE_SNAP_TOLERANCE,
  isLocalAxesShape,
  nodeKey,
  normalizeNodeRefs,
} from './document.ts'
import type {
  DocumentLink,
  DocumentRigidLink,
  DocumentMember,
  DocumentMemberV8,
  DocumentRigidLinkV7,
  Group,
  GroupV7,
  Joint,
  JointSupport,
  LoadPattern,
  LoadPatternV7,
  LocalAxes,
  MemberEnd,
  Point3,
  ProjectDocument,
  ProjectDocumentV8,
  CableSection,
  Support,
  SurfaceCorners,
} from './document.ts'
import type { DocumentIssue } from './validate-document.ts'
import { normalizeLegacyLinkStiffness } from './upgrade-v10.ts'

/**
 * 构造输入里的构件：v8 的构件属性 + v6 风格的坐标几何字段。
 *
 * 只用于"新建 / 测试夹具"这一侧；它**不是**可打开的文件形状，也不接受 v7 构件
 * （v7 的坐标早已落成 joints，没有 points/corners/vertices）。
 */
export type CoordinateMemberV8 = Omit<DocumentMemberV8, 'joints'> & {
  readonly points?: readonly Point3[]
  readonly corners?: readonly Point3[]
  readonly vertices?: readonly Point3[]
}

/**
 * 构造输入文档：材料 / 截面 / 构件属性都已是 v8 定义，只有构件几何用坐标描述。
 *
 * `formatVersion` 省略或为 v6 标记（构造输入，不是文件版本）；构造结果的
 * `formatVersion` 恒为 {@link FORMAT_VERSION}。
 */
export interface DocumentV8CoordinateSource
  extends Omit<
    ProjectDocumentV8,
    | 'formatVersion'
    | 'joints'
    | 'nextJointId'
    | 'members'
    | 'groups'
    | 'patterns'
    | 'rigidLinks'
    // 索截面是 P4-A 新增的可选输入：坐标构造夹具通常只关心正在用的族，
    // 缺省补空数组（与 solidSections 的"构造路径补默认值"同一取舍）。
    | 'cableSections'
  > {
  /** 索截面定义；省略 = 空（构造结果总会写 `cableSections: []`）。 */
  readonly cableSections?: readonly CableSection[]
  readonly formatVersion?: typeof FORMAT_VERSION | typeof FORMAT_VERSION_COORDINATE
  readonly members: readonly CoordinateMemberV8[]
  /** v6 形状的支座（构造时折叠进 `joints[].support` / `csys`）。 */
  readonly supports?: readonly Support[]
  /** v6 形状的两结点连接（构造时并入 `members` 的 `kind: 'link'`）。 */
  readonly links?: readonly DocumentLink[]
  /**
   * v6 形状的刚性连接（`positions`，构造时按坐标落成 v7 的 `master/slave`）。
   *
   * 类型必须写成 v6：构造输入按坐标描述几何，`master/slave`（joint id）在构造
   * 之前还不存在；实现（`documentV8FromCoordinates` §3）也正是读 `positions`。
   * 从 `ProjectDocumentV8` 继承 v7 形状会让**合法输入**类型报错。
   */
  readonly rigidLinks?: readonly DocumentRigidLink[]
  /** v6 的孤立结点坐标（构造后由未被引用的 joint 表达）。 */
  readonly isolatedNodes?: readonly Point3[]
  /** v6 形状的编组（nodeRefs 坐标 → jointIds）。 */
  readonly groups?: readonly Group[]
  /** v6 形状的荷载样式（nodal / displacement 按 member + end 锚定）。 */
  readonly patterns?: readonly LoadPattern[]
}

/** 普通对象守卫（外部 v6 形状文档不可信）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return '<无法格式化的值>'
  }
}

/** 不可信标量 → 字符串（只用于消息；任何输入都不抛）。 */
function formatScalar(value: unknown): string {
  try {
    return String(value)
  } catch {
    return typeof value
  }
}

/**
 * 坐标形状 → v7 构造的计数报告。
 *
 * 这不是"构造报告"：v4 / v5 / v6 文件已不再支持打开，本报告只描述一次**构造**
 * （重复坐标合并、Link 撞号重发）的事实，供夹具与测试复核。
 */
export interface V8ConstructionReport {
  /**
   * 被 1 µm 容差**合并掉**的坐标个数：
   * `全部控制点出现次数 − 唯一 joint 数`。
   *
   * 用户据此确认"构造没有把本应分开的点合在一起"（计划 §6 风险对策）。
   */
  readonly mergedPointCount: number
  /** 构造出的唯一 joint 数。 */
  readonly jointCount: number
  /**
   * Link 并入 `members` 时因 id 已被占用而重发的编号：`{ from, to }`（按输入顺序）。
   *
   * 空数组 = 没有冲突。调用方若需要把旧的外部引用（结果标注 / 脚本里写死的
   * Link id）映射回构造后的构件 id，用这张表；`toV6View` 投影出的 Link 用的是
   * `to`（v7 的唯一身份），`from` 只保留在这里，不写回文档。
   */
  readonly remappedLinkIds: readonly { readonly from: number; readonly to: number }[]
  /** 构造期间发现的问题（汇总型，不逐构件刷屏）。 */
  readonly issues: readonly DocumentIssue[]
}

/** 一次坐标形状 → v7 构造的结果。 */
export interface V8ConstructionResult {
  readonly document: ProjectDocumentV8
  /** 与 `report.issues` 同一份清单。 */
  readonly issues: readonly DocumentIssue[]
  readonly report: V8ConstructionReport
}

/** 结点坐标的运行时守卫（外部 v6 文档不可信）。 */
function isPoint3Value(value: unknown): value is Point3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/** 有限数值守卫（荷载分量 / 坐标基分量都用它）。 */
function isFiniteNumberValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 结点荷载的力 / 力矩分量键（与 `validate-document.ts` 的 `NODAL_COMPONENT_KEYS` 口径一致）。 */
const NODAL_FORCE_KEYS = ['fx', 'fy', 'fz'] as const
const NODAL_MOMENT_KEYS = ['mx', 'my', 'mz'] as const
/** 强制位移的分量键（平动 / 转动）。 */
const DISPLACEMENT_TRANSLATION_KEYS = ['ux', 'uy', 'uz'] as const
const DISPLACEMENT_ROTATION_KEYS = ['rx', 'ry', 'rz'] as const

/**
 * 局部 → 全局：`v_global = Rᵀ·v_local = c_x·x + c_y·y + c_z·z`（ADR-0057 §2）。
 *
 * `axes` 的三行是局部轴在全局中的方向余弦（R 的行 = 局部轴），所以全局第 `i`
 * 个分量是三个局部系数乘各自轴的第 `i` 个分量之和。力与力矩同为向量，右手
 * 单位基（det = +1）下用**同一个**变换。
 */
function localVectorToGlobal(
  axes: LocalAxes,
  components: readonly [number, number, number],
): [number, number, number] {
  const [cx, cy, cz] = components
  return [
    cx * axes.x[0] + cy * axes.y[0] + cz * axes.z[0],
    cx * axes.x[1] + cy * axes.y[1] + cz * axes.z[1],
    cx * axes.x[2] + cy * axes.y[2] + cz * axes.z[2],
  ]
}

/**
 * 把 v7 荷载的分量按结点 `csys` **旋转回全局**，供 v6 视图使用。
 *
 * v6 的结点荷载 / 强制位移分量是**全局**语义，而 v7 在结点有 `csys` 时是局部
 * 语义（ADR-0057 §2）；视图必须完成这次换算，否则 v6 校验器（含
 * `nodal-load-conflict` 的合力求和）会按错误方向累加。
 *
 * 规则：
 *  - 没有 `csys` / 分量不是对象 → 原样返回；
 *  - 某一轴（平动 / 转动）有过至少一个分量、且所有已写分量都是有限数 → 写回
 *    **三个**全局分量（缺失分量按 0 参与旋转：局部 `fz` 在倾斜基下确实有全局
 *    `fx/fy`，只写 `fz` 会让合力方向错）；
 *  - 已写分量里有非有限数 → 原样返回，把坏值留给 v6 校验器按原值报错，不在
 *    视图层把它悄悄变成 0。
 */
function componentsToGlobal(
  raw: unknown,
  axes: LocalAxes | undefined,
  translationKeys: readonly [string, string, string],
  rotationKeys: readonly [string, string, string],
): unknown {
  if (axes === undefined || !isRecord(raw)) return raw
  const next: Record<string, unknown> = { ...raw }
  const rotateTriple = (keys: readonly [string, string, string]): void => {
    const present = keys.map((key) => raw[key]).filter((value) => value !== undefined)
    if (present.length === 0) return
    if (!present.every(isFiniteNumberValue)) return
    const values = keys.map((key) => {
      const value = raw[key]
      return isFiniteNumberValue(value) ? value : 0
    }) as [number, number, number]
    const global = localVectorToGlobal(axes, values)
    for (const [index, key] of keys.entries()) next[key] = global[index]
  }
  rotateTriple(translationKeys)
  rotateTriple(rotationKeys)
  return next
}

interface JointTableBuilder {
  readonly joints: Joint[]
  readonly byKey: Map<string, number>
  /** 所有控制点出现次数（含被合并的重复点）。 */
  occurrences: number
}

/**
 * 把一个坐标并入 joint 表：1 µm 内已有结点则复用，否则新建。
 *
 * **id 按调用顺序从 1 递增**，与 `bio-struct-model/src/derive.ts` 的
 * `nodeOf`（`id = nodes.length + 1`）同一口径。调用顺序必须复刻派生的遍历顺序
 * （见 {@link documentV8FromCoordinates}），否则 joint id 会与旧结果里的结点编号错位。
 */
function addJoint(builder: JointTableBuilder, point: Point3): number {
  builder.occurrences += 1
  const key = nodeKey(point, NODE_SNAP_TOLERANCE)
  const existing = builder.byKey.get(key)
  if (existing !== undefined) return existing
  const id = builder.joints.length + 1
  builder.byKey.set(key, id)
  builder.joints.push({ id, coords: [point[0], point[1], point[2]] })
  return id
}

/** 读 v6 构件的**几何来源点**（顺序即派生落结点的顺序）。 */
function v6MemberGeometryPoints(kind: unknown, member: Record<string, unknown>): unknown {
  // 面（含 load-only 虚面）的派生结点来自 corners：`points` 只是两个锚点角点，
  // 若先按 points 落结点会让 id 顺序变成 c0、c2、c1、c3（与派生不同）。
  if (kind === 'surface') {
    return Array.isArray(member['corners']) ? member['corners'] : member['points']
  }
  if (kind === 'solid') return member['vertices']
  return member['points']
}

/**
 * 解析 v6 `{member, end}` 锚点对应的 v7 joint id。
 *
 * 与派生层 `memberAnchorPoints` 同一口径：
 *  - frame：`points[0]` / `points[last]`；
 *  - surface：`points[0] = corners[0]`、`points[last] = corners[2]`；
 *  - solid：`points` 可省略，锚点回退到 `vertices[0]` / `vertices[last]`。
 *
 * 返回 `undefined` 表示锚点无法解析（构件不存在 / 几何缺失），调用方必须报
 * issue 而不是造一个假 joint。
 */
function resolveV6AnchorJoint(
  target: unknown,
  memberById: ReadonlyMap<number, Record<string, unknown>>,
  jointsByMember: ReadonlyMap<number, readonly number[]>,
): number | undefined {
  if (!isRecord(target)) return undefined
  if (target['kind'] !== 'member-end') return undefined
  const memberId: unknown = target['member']
  const end: unknown = target['end']
  if (typeof memberId !== 'number' || (end !== 'i' && end !== 'j')) return undefined
  const member = memberById.get(memberId)
  const joints = jointsByMember.get(memberId)
  if (member === undefined || joints === undefined || joints.length === 0) return undefined
  if (end === 'i') return joints[0]
  if (member['kind'] === 'surface') return joints[2] ?? joints[joints.length - 1]
  return joints[joints.length - 1]
}

/** v6 实体里参与 `nextId` 高水位的最大 id（含非法条目时忽略）。 */
function maxV6EntityId(document: Record<string, unknown>): number {
  const collections = [
    'members',
    'frameSections',
    'surfaceSections',
    'materials',
    'groups',
    'supports',
    'links',
    'rigidLinks',
    'patterns',
    'timeFunctions',
    'massSources',
    'responseSpectra',
  ] as const
  let max = 0
  for (const key of collections) {
    const collection: unknown = document[key]
    if (!Array.isArray(collection)) continue
    for (const entry of collection) {
      if (!isRecord(entry)) continue
      const id: unknown = entry['id']
      if (typeof id === 'number' && Number.isInteger(id) && id > max) max = id
    }
  }
  return max
}

/**
 * 构造路径对 v10 工字型 part 的兼容：输入没给下翼缘尺寸时按**等翼缘**补
 * （`bottomFlangeWidth = flangeWidth`、`bottomFlangeThickness = flangeThickness`）。
 *
 * 构造输入常是"新建 / 测试夹具"，只关心上翼缘；文件打开路径不走这里，
 * v10 文件缺下翼缘字段仍由校验器报错（不猜）。只补 `undefined` 的字段：
 * 显式给了 0 / 负数等坏值原样保留，交给校验器报 `part-geometry-invalid`。
 */
function fillMissingIShapeBottomFlanges(frameSections: unknown): unknown {
  if (!Array.isArray(frameSections)) return frameSections
  return frameSections.map((section) => {
    if (!isRecord(section)) return section
    const parts: unknown = section['parts']
    if (!Array.isArray(parts)) return section
    let changed = false
    const nextParts = parts.map((part) => {
      if (!isRecord(part) || part['shape'] !== 'I') return part
      const width: unknown = part['bottomFlangeWidth']
      const thickness: unknown = part['bottomFlangeThickness']
      if (width !== undefined && thickness !== undefined) return part
      changed = true
      return {
        ...part,
        ...(width === undefined ? { bottomFlangeWidth: part['flangeWidth'] } : {}),
        ...(thickness === undefined
          ? { bottomFlangeThickness: part['flangeThickness'] }
          : {}),
      }
    })
    return changed ? { ...section, parts: nextParts } : section
  })
}

/**
 * 把 **v6 形状（坐标几何）的文档构造为 v7**（joints 一等实体）。
 *
 * 这是"坐标形状 → joints"的**唯一构造核心**：最小模型新建（`normalizeDocumentV7`）
 * 与测试夹具都调用它。旧文件格式（v4 / v5 / v6）的打开路径已删除，本函数只接受
 * 内存里已经补齐成 v6 形状的文档；v8 文档不需要再构造。
 *
 * 纯函数、确定性：同一输入永远得到逐位相同的输出（重复调用幂等）；不改调用方
 * 对象，所有数组都是新数组，属性对象按 v6 的浅拷贝共享（文档层按不可变数据
 * 处理）。
 *
 * ## id 顺序为什么重要
 *
 * 派生结点 id 是"构件遍历顺序 + 每个构件控制点顺序 + 先到先得"分配的。
 * 构造必须**复刻同一遍历顺序**（members 原序 → 每个构件的几何来源点 → links
 * 原序 → rigidLinks → isolatedNodes），否则同一个物理结点在 v7 里会拿到不同
 * 编号，Phase 3 的"文档 joint id == 结果结点编号"不变量就不成立。这里调用
 * `addJoint` 的顺序与 `derive.ts` 的 `nodeOf` 调用顺序逐点对应：
 *
 * ```text
 * members 循环（surface 用 corners、solid 用 vertices、frame 用 points）
 *   → links 循环（positions[0]、positions[1]）
 *   → 刚性连接两端（派生不建结点，只追加在末尾，不影响前缀编号）
 *   → isolatedNodes（派生不建结点，只追加在末尾）
 * ```
 *
 * 已知边界：`segments` / `taper` / 虚面导荷切分会在派生期插入**内部结点**，
 * 它们没有文档身份，不会进入 joints；因此这些模型里"joint id 与派生结点号
 * 逐位一致"只在文档控制点范围内成立（Phase 3 用 `an:<n>` 命名空间处理内部
 * 结点）。构造后的 v6 视图仍逐位还原原始文档，所以 IR 对拍不受影响。
 *
 * ## Link 并入 members 时的 id 撞号
 *
 * v6 的 `links[]` 与 `members[]` 是两类实体，但共用 `nextId` 高水位线；手写
 * 文档常把它们当成两套命名空间、各自从 1 排号，于是 `link.id` 可能与某个
 * `member.id` 相同。并入 v7 `members` 后这就是 `member-duplicate`，文档直接
 * 打不开。构造在这里**从 `nextId` 水位线重新发号**（而不是报错让人手工改）：
 *  - `nextId` 先按既有口径归一成 `max(声明值, 现有最大 id + 1)`，新号从它起发；
 *  - 每条撞号 Link 的新号是 `nextId`、`nextId + 1`……，并把最终水位线写回文档；
 *  - 重映射表放进 `report.remappedLinkIds`，同时写一条 `link-id-remapped`
 *    warning，用户能追溯"旧 Link 3 → 新构件 12"。
 *
 * v6 文档里**没有反向引用 Link id 的字段**：编组成员关系存在对象侧
 * （`Link.groupIds`，引用的是组 id，不受影响），支座 / 结点荷载锚构件端点、
 * 刚性连接锚坐标，因此除 Link 自己的身份外没有别的引用需要改写。Link 的
 * `positions` 已经在前一步并入 joint 表，重发号不改变几何或派生结果。
 *
 * ## 构造报告
 *
 * `mergedPointCount` 与 `joints` 让用户复核"有没有把本应分开的点合并"
 * （计划 §6）。引用不到的坐标（悬空 `Group.nodeRefs`、坏支座锚点、坏荷载锚点）
 * 不猜、不造假实体，逐条写进 `issues`。
 *
 * @throws 文档不是对象、或 `formatVersion` 是当前已构造版本时。
 */
export function documentV8FromCoordinates(
  document: DocumentV8CoordinateSource,
): V8ConstructionResult {
  if (!isRecord(document)) {
    throw new Error(
      `document-malformed: 文档必须是对象（实际 ${describeValue(document)}）；无法构造 v8 文档，请检查输入。`,
    )
  }
  if (document['formatVersion'] === FORMAT_VERSION) {
    throw new Error(
      `format-version-unsupported: documentV8FromCoordinates 只接受坐标几何输入，不接受已构造好的 v${FORMAT_VERSION} 文档（它的 members 已含 joints）。` +
        '若要校验持久化文档，请直接调用 validateProjectDocumentV8。',
    )
  }

  const raw = document as unknown as Record<string, unknown>
  const issues: DocumentIssue[] = []
  const builder: JointTableBuilder = { joints: [], byKey: new Map(), occurrences: 0 }

  // ── 1. members：几何来源点 → joints ─────────────────────────────
  const rawMembers: unknown = raw['members']
  const v6Members: readonly unknown[] = Array.isArray(rawMembers) ? rawMembers : []
  if (!Array.isArray(rawMembers)) {
    issues.push({
      code: 'document-malformed',
      severity: 'error',
      message: 'v6 文档的 members 不是数组；构造按空构件集合继续，v7 校验会报同类问题。',
      subject: 'members',
    })
  }
  const membersById = new Map<number, Record<string, unknown>>()
  const jointsByMember = new Map<number, readonly number[]>()
  const membersV7: Record<string, unknown>[] = []
  /**
   * 已被构件占用的 id（含畸形构件里的合法正整数）。
   *
   * Link 并入 `members` 时按这张表判撞号：v6 允许 `links[].id` 与 `members[].id`
   * 落在同一个数字上（两类实体分数组存放），v7 只有一个 `members` 数组，
   * 同号会变成 `member-duplicate`。
   */
  const usedMemberIds = new Set<number>()
  /** 撞号 Link 的重映射（按输入顺序），进报告供外部引用追溯。 */
  const remappedLinkIds: { readonly from: number; readonly to: number }[] = []

  for (const [index, entry] of v6Members.entries()) {
    if (!isRecord(entry)) {
      // 畸形条目原样保留（转成空对象形状会掩盖问题），交给 v7 校验的 members 检查。
      membersV7.push(entry as unknown as Record<string, unknown>)
      continue
    }
    const id: unknown = entry['id']
    const memberLabel =
      typeof id === 'number' ? `构件 ${id}` : `members[${index}]`
    if (typeof id === 'number' && Number.isInteger(id)) {
      membersById.set(id, entry)
      usedMemberIds.add(id)
    }
    const kind: unknown = entry['kind']
    const geometry: unknown = v6MemberGeometryPoints(kind, entry)
    const joints: number[] = []
    if (!Array.isArray(geometry)) {
      issues.push({
        code: 'member-joints-missing',
        severity: 'error',
        message:
          `${memberLabel}（${formatScalar(kind)}）没有可构造的几何来源点：` +
          (kind === 'solid' ? 'solid 需要 vertices（4 / 8 个顶点）' : '需要 points / corners 数组') +
          '。构造不会猜几何；该构件在 v7 里 joints 为空，请先修正 v6 文档再构造。',
        subject: typeof id === 'number' ? id : `members[${index}]`,
      })
    } else {
      for (const [pointIndex, point] of geometry.entries()) {
        if (!isPoint3Value(point)) {
          issues.push({
            code: 'member-point-invalid',
            severity: 'error',
            message:
              `${memberLabel} 的第 ${pointIndex + 1} 个控制点=${describeValue(point)} 不是 3 个有限数（米）；` +
              '已跳过该点，请修正几何后再构造。',
            subject: typeof id === 'number' ? id : `members[${index}]`,
          })
          continue
        }
        joints.push(addJoint(builder, point))
      }
    }
    if (typeof id === 'number' && Number.isInteger(id)) jointsByMember.set(id, joints)

    const { points: _points, corners: _corners, vertices: _vertices, ...rest } = entry
    void _points
    void _corners
    void _vertices
    membersV7.push({ ...rest, joints })
  }

  // ── 2. links：v6 独立实体 → v7 `kind: 'link'` 构件 ─────────────
  //
  // 发号水位线提前算好：Link 与构件撞号时要从这里发新号（见文件头"Link 并入
  // members 时的 id 撞号"）。口径与文末归一 `nextId` 完全一致——声明值非法时
  // 按 1 起，且必须大于任何现有实体 id，否则新号会撞上别的集合。
  const originalNextId: unknown = raw['nextId']
  const nextIdCandidate =
    typeof originalNextId === 'number' && Number.isInteger(originalNextId) && originalNextId >= 1
      ? originalNextId
      : 1
  const maxEntityId = maxV6EntityId(raw)
  let nextEntityId = Math.max(nextIdCandidate, maxEntityId + 1)
  const rawLinks: unknown = raw['links']
  const v6Links: readonly unknown[] = Array.isArray(rawLinks) ? rawLinks : []
  for (const [index, link] of v6Links.entries()) {
    if (!isRecord(link)) {
      issues.push({
        code: 'link-malformed',
        severity: 'error',
        message: `links[${index}] 不是对象；构造按空几何继续，v7 校验会报。`,
        subject: `links[${index}]`,
      })
      continue
    }
    const id: unknown = link['id']
    let memberId: unknown = id
    // 只有合法正整数才参与撞号判定；畸形 id 原样保留，交给 v7 校验报
    // `member-id-invalid`（构造不在这里替用户猜编号）。
    if (typeof id === 'number' && Number.isInteger(id) && id > 0 && usedMemberIds.has(id)) {
      const replacement = nextEntityId
      nextEntityId += 1
      memberId = replacement
      remappedLinkIds.push({ from: id, to: replacement })
    } else if (typeof id === 'number' && Number.isInteger(id) && id > 0) {
      usedMemberIds.add(id)
    }
    const positions: unknown = link['positions']
    const joints: number[] = []
    if (!Array.isArray(positions) || positions.length !== 2) {
      issues.push({
        code: 'link-positions-missing',
        severity: 'error',
        message:
          `连接 ${formatScalar(id)} 的 positions 必须是两个坐标（米）；实际 ${describeValue(positions)}。` +
          'v7 的 link 也是构件，必须给出两个 joint。',
        subject: typeof id === 'number' ? id : `links[${index}]`,
      })
    } else {
      for (const point of positions) {
        if (!isPoint3Value(point)) {
          issues.push({
            code: 'link-position-invalid',
            severity: 'error',
            message: `连接 ${formatScalar(id)} 有一个端点坐标=${describeValue(point)} 不是 3 个有限数（米）。`,
            subject: typeof id === 'number' ? id : `links[${index}]`,
          })
          continue
        }
        joints.push(addJoint(builder, point))
      }
    }
    const { positions: _positions, id: _id, ...rest } = link
    void _positions
    void _id
    membersV7.push({
      ...rest,
      // 未撞号时写回原 id（保持"构造不改动已有编号"）；撞号时用新号。
      ...(memberId === undefined ? {} : { id: memberId }),
      kind: 'link',
      joints,
    })
  }

  if (remappedLinkIds.length > 0) {
    issues.push({
      code: 'link-id-remapped',
      severity: 'warning',
      message:
        `v6 的 Link 与构件各自记号，有 ${remappedLinkIds.length} 条 Link 的 id 已被构件或前面的 Link 占用；` +
        '并入 v7 members 后同号会让文档打开失败（member-duplicate）。' +
        '构造已从 nextId 水位线重新发号并同步更新文档里的引用：' +
        remappedLinkIds.map((entry) => `${entry.from} → ${entry.to}`).join('、') +
        '。Link 的几何 / 刚度 / 编组成员关系原样保留；' +
        '外部若保存过旧 Link id，请按这里列出的映射更新。',
      subject: 'links',
    })
  }

  // ── 3. rigidLinks：positions → master / slave joint ───────────
  const rawRigidLinks: unknown = raw['rigidLinks']
  const v6RigidLinks: readonly unknown[] = Array.isArray(rawRigidLinks) ? rawRigidLinks : []
  const rigidLinksV7: DocumentRigidLinkV7[] = []
  for (const [index, link] of v6RigidLinks.entries()) {
    if (!isRecord(link)) continue
    const id: unknown = link['id']
    const positions: unknown = link['positions']
    if (!Array.isArray(positions) || positions.length !== 2) {
      issues.push({
        code: 'rigid-link-positions-missing',
        severity: 'error',
        message:
          `刚性连接 ${formatScalar(id)} 的 positions 必须是两个坐标（米）；实际 ${describeValue(positions)}。` +
          'v7 的刚性连接直接引用 master / slave joint，坐标无法解析。',
        subject: typeof id === 'number' ? id : `rigidLinks[${index}]`,
      })
      continue
    }
    const resolved: number[] = []
    for (const point of positions) {
      if (!isPoint3Value(point)) continue
      resolved.push(addJoint(builder, point))
    }
    const master = resolved[0]
    const slave = resolved[1]
    if (master === undefined || slave === undefined || typeof id !== 'number') {
      issues.push({
        code: 'rigid-link-position-invalid',
        severity: 'error',
        message: `刚性连接 ${formatScalar(id)} 的端点坐标非法；已跳过该连接。`,
        subject: typeof id === 'number' ? id : `rigidLinks[${index}]`,
      })
      continue
    }
    rigidLinksV7.push({
      id,
      ...(typeof link['name'] === 'string' ? { name: link['name'] } : {}),
      master,
      slave,
      ...(typeof link['dofs'] === 'number' ? { dofs: link['dofs'] } : {}),
    })
  }

  // ── 4. isolatedNodes：没有构件引用的点；派生不建结点，追加在末尾 ──
  const rawIsolated: unknown = raw['isolatedNodes']
  const isolatedNodes: readonly unknown[] = Array.isArray(rawIsolated) ? rawIsolated : []
  for (const [index, point] of isolatedNodes.entries()) {
    if (!isPoint3Value(point)) {
      issues.push({
        code: 'node-malformed',
        severity: 'error',
        message: `isolatedNodes[${index}]=${describeValue(point)} 不是 3 个有限数（米）；已跳过该条。`,
        subject: `isolatedNodes[${index}]`,
      })
      continue
    }
    addJoint(builder, point)
  }

  // ── 5. supports：{kind:'member-end'} → 目标 joint 的 support / csys ──
  //
  // ADR-0057 §8：支座不再是独立实体。v6 的 `axes` 上移成目标结点的 `csys`，
  // 其余力学字段原样折成 `joints[].support`。同一 joint 出现多条 v6 支座时
  // **显式报错**（不静默取其一）：两条支座的掩码 / 弹簧 / 沉降可能不同，静默
  // 合并成一条等于替用户删掉一份约束。
  const rawSupports: unknown = raw['supports']
  const v6Supports: readonly unknown[] = Array.isArray(rawSupports) ? rawSupports : []
  const jointSupportById = new Map<number, JointSupport>()
  const jointCsysById = new Map<number, LocalAxes>()
  /** 每个 joint 已经折叠过的 v6 支座 id，用于重复报错文案。 */
  const supportIdsByJoint = new Map<number, number[]>()
  for (const support of v6Supports) {
    if (!isRecord(support)) continue
    const id: unknown = support['id']
    const joint = resolveV6AnchorJoint(support['target'], membersById, jointsByMember)
    if (joint === undefined) {
      issues.push({
        code: 'support-target-migration-unsupported',
        severity: 'error',
        message:
          `支座 ${formatScalar(id)} 的 target=${describeValue(support['target'])} 无法解析成 joint；` +
          'v7 的支座只能锚在已有结点上。已跳过该支座——请先把它的构件端点 / 几何补全，' +
          '或删除这条支座（构造不会为了让它通过而造一个假锚点）。',
        ...(typeof id === 'number' ? { subject: id } : {}),
      })
      continue
    }
    const previous = jointSupportById.get(joint)
    if (previous !== undefined) {
      supportIdsByJoint.get(joint)?.push(typeof id === 'number' ? id : 0)
      issues.push({
        code: 'support-target-duplicate',
        severity: 'error',
        message:
          `结点 ${joint} 上有多个 v6 支座声明（${(supportIdsByJoint.get(joint) ?? [])
            .filter((supportId) => supportId > 0)
            .map((supportId) => `支座 ${supportId}`)
            .join('、')}）：v7 的支座是结点属性，一个结点只能有一条；` +
          '构造保留了先出现的一条并**显式报告**，另一条的掩码 / 弹簧 / 沉降 / 局部轴不会被静默合并。' +
          '请在 v6 文档里把两条合并成一条（或分到不同构件端点）后重新构造。',
        ...(typeof id === 'number' ? { subject: id } : { subject: joint }),
      })
      continue
    }
    supportIdsByJoint.set(joint, typeof id === 'number' ? [id] : [])
    const { id: _id, target: _target, axes: rawAxes, ...mechanics } = support
    void _id
    void _target
    jointSupportById.set(joint, mechanics as unknown as JointSupport)
    // 轴基不在这里校验：构造不是校验器，坏形状也原样折进去，由
    // `validateProjectDocumentV8` 的 `joint-csys-*` 逐条报出（丢弃会让用户
    // 看不出"文件里本来有轴"）。
    if (rawAxes !== undefined) jointCsysById.set(joint, rawAxes as LocalAxes)
  }

  // ── 6. groups：nodeRefs（坐标）→ jointIds ────────────────────
  const rawGroups: unknown = raw['groups']
  const v6Groups: readonly unknown[] = Array.isArray(rawGroups) ? rawGroups : []
  const groupsV7: GroupV7[] = []
  for (const group of v6Groups) {
    if (!isRecord(group)) {
      groupsV7.push(group as unknown as GroupV7)
      continue
    }
    const groupId: unknown = group['id']
    const refs: unknown = group['nodeRefs']
    const jointIds: number[] = []
    if (refs !== undefined) {
      if (!Array.isArray(refs)) {
        issues.push({
          code: 'group-node-refs-invalid',
          severity: 'error',
          message:
            `编组 ${formatScalar(groupId)} 的 nodeRefs=${describeValue(refs)} 不是坐标数组；` +
            'v6 的节点成员只能按坐标引用，坐标缺失时无法构造。',
          ...(typeof groupId === 'number' ? { subject: groupId } : {}),
        })
      } else {
        for (const [index, point] of refs.entries()) {
          if (!isPoint3Value(point)) {
            issues.push({
              code: 'group-node-refs-invalid',
              severity: 'error',
              message: `编组 ${formatScalar(groupId)} 的 nodeRefs[${index}]=${describeValue(point)} 不是 3 个有限数（米）。`,
              ...(typeof groupId === 'number' ? { subject: groupId } : {}),
            })
            continue
          }
          const joint = builder.byKey.get(nodeKey(point, NODE_SNAP_TOLERANCE))
          if (joint === undefined) {
            issues.push({
              code: 'group-node-ref-missing',
              severity: 'warning',
              message:
                `编组 ${formatScalar(groupId)} 的 nodeRefs[${index}] 坐标 ${formatPointValue(point)} 在构造出的 joint 表里找不到；` +
                'v6 里它本来就是悬空引用（几何改动后没有清理）。构造会丢弃这一项，' +
                '请在 v7 里重新把结点加入该组。',
              ...(typeof groupId === 'number' ? { subject: groupId } : {}),
            })
            continue
          }
          jointIds.push(joint)
        }
      }
    }
    jointIds.sort((left, right) => left - right)
    const { nodeRefs: _nodeRefs, ...rest } = group
    void _nodeRefs
    groupsV7.push({
      ...rest,
      ...(jointIds.length === 0 ? {} : { jointIds }),
    } as unknown as GroupV7)
  }

  // ── 7. patterns：nodal / displacement 的 member+end → joint ────
  const rawPatterns: unknown = raw['patterns']
  const v6Patterns: readonly unknown[] = Array.isArray(rawPatterns) ? rawPatterns : []
  const patternsV7: LoadPatternV7[] = []
  for (const pattern of v6Patterns) {
    if (!isRecord(pattern)) {
      patternsV7.push(pattern as unknown as LoadPatternV7)
      continue
    }
    const patternId: unknown = pattern['id']
    const rawLoads: unknown = pattern['loads']
    if (!Array.isArray(rawLoads)) {
      const { loads: _loads, ...rest } = pattern
      void _loads
      patternsV7.push({ ...rest, loads: [] } as unknown as LoadPatternV7)
      continue
    }
    const loadsV7: Record<string, unknown>[] = []
    for (const [index, load] of rawLoads.entries()) {
      if (!isRecord(load)) {
        loadsV7.push(load as unknown as Record<string, unknown>)
        continue
      }
      const kind: unknown = load['kind']
      if (kind === 'strain') {
        // v6 格式只定义 frame 标量 eps0；面内三分量 eps 是 v7 新增形态。
        // 构造**保留**该条（v7 能表达，丢弃等于静默删掉用户数据），但必须报告，
        // 让"v6 文件里为什么会有面应变"有据可查。
        const memberId: unknown = load['member']
        const targetMember =
          typeof memberId === 'number' ? membersById.get(memberId) : undefined
        if (load['eps'] !== undefined || targetMember?.['kind'] === 'surface') {
          issues.push({
            code: 'strain-surface-in-v6',
            severity: 'warning',
            message:
              `荷载样式 ${formatScalar(patternId)} 的 loads[${index}] 是面应变荷载` +
              `（member=${describeValue(memberId)}，${load['eps'] === undefined ? '没有 eps' : '带 eps'}）：` +
              'v6 格式不定义这种形态（v6 只有 frame 标量 eps0，且只接受 frame 构件）。' +
              '构造按 v7 形态**原样保留**（三分量 [εx, εy, γxy] 按壳单元局部轴解释）；' +
              '若它来自旧编辑器，说明数据被手工改过，请确认目标构件与分量。',
            ...(typeof patternId === 'number' ? { subject: patternId } : {}),
          })
        }
        loadsV7.push({ ...load })
        continue
      }
      if (kind !== 'nodal' && kind !== 'displacement') {
        loadsV7.push({ ...load })
        continue
      }
      const target = { kind: 'member-end', member: load['member'], end: load['end'] }
      const joint = resolveV6AnchorJoint(target, membersById, jointsByMember)
      if (joint === undefined) {
        issues.push({
          code: 'load-anchor-unresolvable',
          severity: 'error',
          message:
            `荷载样式 ${formatScalar(patternId)} 的 loads[${index}]（${formatScalar(kind)}）` +
            `锚点 member=${describeValue(load['member'])}、end=${describeValue(load['end'])} 无法解析成 joint；` +
            'v7 的结点荷载 / 强制位移必须锚在已有 joint 上。已丢弃该条荷载——' +
            '请先修正它指向的构件端点（构造不会为了让它通过而造一个假锚点）。',
          ...(typeof patternId === 'number' ? { subject: patternId } : {}),
        })
        continue
      }
      const { member: _member, end: _end, ...restLoad } = load
      void _member
      void _end
      loadsV7.push({ ...restLoad, joint })
    }
    const { loads: _loads, ...rest } = pattern
    void _loads
    patternsV7.push({ ...rest, loads: loadsV7 } as unknown as LoadPatternV7)
  }

  // ── 8. 双 id 水位线 ────────────────────────────────────────────
  // `nextEntityId` 在 Link 重发号时已经推进过；取三者最大值，保证重发的新号
  // 不会被后续分配再次使用。`nextJointId` 与 `nextId` 独立（§7.0 D1）。
  const nextId = Math.max(nextIdCandidate, maxEntityId + 1, nextEntityId)
  const nextJointId = builder.joints.length + 1

  const mergedPointCount = builder.occurrences - builder.joints.length

  const {
    isolatedNodes: _removedIsolated,
    links: _removedLinks,
    members: _removedMembers,
    groups: _removedGroups,
    supports: _removedSupports,
    patterns: _removedPatterns,
    rigidLinks: _removedRigidLinks,
    nextId: _removedNextId,
    ...restDocument
  } = raw
  void _removedIsolated
  void _removedLinks
  void _removedMembers
  void _removedGroups
  void _removedSupports
  void _removedPatterns
  void _removedRigidLinks
  void _removedNextId
  // 支座 / 局部轴是**结点属性**（ADR-0057）：把第 5 步折叠进两张表的记录
  // 合并回 joints。没有属性的结点保持原对象，让"缺省 = 自由结点 / 全局轴"
  // 的文档形状逐位不变。
  const jointsV7: Joint[] = builder.joints.map((joint) => {
    const support = jointSupportById.get(joint.id)
    const csys = jointCsysById.get(joint.id)
    if (support === undefined && csys === undefined) return joint
    return {
      ...joint,
      ...(csys === undefined ? {} : { csys }),
      ...(support === undefined ? {} : { support }),
    }
  })

  const frameSectionsV10 = fillMissingIShapeBottomFlanges(restDocument['frameSections'])
  const documentV8 = {
    // 截面字段齐全才是一份 v8 文档（ADR-0059 / P4-A）：坐标构造输入常只关心
    // 正在使用的族，缺省补空数组；**文件打开路径不补默认值**（校验器仍报
    // `document-malformed`），只有"新建 / 夹具"这条构造路径这么做。
    ...(restDocument['solidSections'] === undefined ? { solidSections: [] } : {}),
    ...(restDocument['cableSections'] === undefined ? { cableSections: [] } : {}),
    ...restDocument,
    ...(frameSectionsV10 === undefined ? {} : { frameSections: frameSectionsV10 }),
    formatVersion: FORMAT_VERSION,
    nextId,
    nextJointId,
    joints: jointsV7,
    members: membersV7,
    groups: groupsV7,
    patterns: patternsV7,
    ...(rigidLinksV7.length === 0 ? {} : { rigidLinks: rigidLinksV7 }),
  } as unknown as ProjectDocumentV8

  // 最小模型 / 测试夹具里的 `links` 仍以坐标 + 六刚度描述（构造输入，不是
  // 落盘格式）。产出当前 v10 文档前一次性转换成连接属性，保证所有 Link
  // 都通过 linkPropertyId 引用定义，不再写出成员级 stiffness。
  const normalized = normalizeLegacyLinkStiffness(
    documentV8 as unknown as Record<string, unknown>,
  )
  return {
    document: normalized.document as unknown as ProjectDocumentV8,
    issues,
    report: { mergedPointCount, jointCount: builder.joints.length, remappedLinkIds, issues },
  }
}

/** `toV6View` 的选项。 */
export interface ToV6ViewOptions {
  /**
   * 视图投影中发现的问题（drop 掉的支座 / 荷载 / 悬空引用）。
   *
   * 不传时问题会**丢失**——`toV6View` 返回的是 v6 文档本身（调用方通常紧接着
   * 跑 `validateProjectDocument`，那里还能看到投影后的坏文档）。需要逐条原因
   * 时请传 callback；测试用它断言"没有造假锚点"。
   */
  readonly onIssue?: (issue: DocumentIssue) => void
}

/**
 * 把 v8 文档**投影回 v6 形状**（只读视图）。
 *
 * 产品编辑 / 派生 / 显示路径不得经过它（`scripts/check-no-v6.mjs` 守护）：它只
 * 服务**打开校验边界**——v8 校验器之外的荷载 / 工况 / 定义级内容规则仍只有 v6
 * 实现，打开一份 v8 文档时投影一次补齐内容层规则。
 *
 * 投影规则（几何上无损；**截面 / 材料不投影**，见下）：
 *  - `members[].joints` → `points / corners / vertices`（frame 两端、
 *    surface 3/4 角点、solid vertices、link positions）；
 *  - `joints[].support` → `supports[]`（`{kind:'member-end', member, end}`）：
 *    `id` 从 `nextId` 起顺序发号（视图水位线同步抬高）；在引用该 joint 的构件
 *    端点里按"**member id 最小、end 优先 i**"选一个（v6 对同坐标多构件的既有
 *    规范化规则）；找不到构件端点时**报 error issue 并丢弃该支座**，不造假锚点；
 *  - `joints[].csys` → 该支座的 `axes`；**有 csys 但无 support** 的 joint 报
 *    `view-joint-csys-not-representable`（warning：v6 形状无处安放，派生仍按 v8 用）；
 *  - 结点荷载 / 强制位移在视图里**旋转回全局**（v6 语义是全局，ADR-0057 §2）；
 *  - `groups[].jointIds` → `nodeRefs` 坐标（经 `normalizeNodeRefs` 量化 + 排序）；
 *  - 无构件引用的 joint → `isolatedNodes`（坐标）；
 *  - v8 的 `frameSections` / `surfaceSections` / `materials` **置空**：v8 定义由
 *    v8 校验器自己校验，v6 不认识 parts / 材料对象；
 *  - `formatVersion` 写回 6。
 *
 */
export function toV6View(
  documentV8: ProjectDocumentV8,
  options: ToV6ViewOptions = {},
): ProjectDocument {
  const emit = (issue: DocumentIssue): void => {
    options.onIssue?.(issue)
  }
  const joints = Array.isArray(documentV8.joints) ? documentV8.joints : []
  const jointById = new Map<number, Point3>()
  /** 结点的局部坐标系（只有形状合法的才参与旋转；坏形状交给 v8 校验器报）。 */
  const jointAxesById = new Map<number, LocalAxes>()
  for (const joint of joints) {
    if (!isRecord(joint)) continue
    const id: unknown = joint['id']
    const coords: unknown = joint['coords']
    if (typeof id !== 'number' || !Number.isInteger(id) || !isPoint3Value(coords)) continue
    if (!jointById.has(id)) jointById.set(id, coords)
    const rawCsys: unknown = joint['csys']
    if (isLocalAxesShape(rawCsys) && !jointAxesById.has(id)) jointAxesById.set(id, rawCsys)
  }

  /** 某构件的 joint 坐标；任一引用缺失时返回 `undefined`。 */
  const memberCoords = (member: DocumentMemberV8): readonly Point3[] | undefined => {
    const raw: unknown = member['joints']
    if (!Array.isArray(raw)) return undefined
    const result: Point3[] = []
    for (const entry of raw) {
      if (typeof entry !== 'number') return undefined
      const point = jointById.get(entry)
      if (point === undefined) return undefined
      result.push(point)
    }
    return result
  }

  // ── 构件：joints → points / corners / vertices；link → links ─────
  const membersV6: DocumentMember[] = []
  const linksV6: DocumentLink[] = []
  /** 每个 joint 可用的 v6 构件端点锚（member id 最小、end 优先 i）。 */
  const anchorByJoint = new Map<number, { readonly member: number; readonly end: MemberEnd }>()
  const considerAnchor = (joint: number, member: number, end: MemberEnd): void => {
    const previous = anchorByJoint.get(joint)
    if (
      previous === undefined ||
      member < previous.member ||
      (member === previous.member && end === 'i' && previous.end === 'j')
    ) {
      anchorByJoint.set(joint, { member, end })
    }
  }

  const rawMembers: unknown = documentV8.members
  const membersV7: readonly unknown[] = Array.isArray(rawMembers) ? rawMembers : []
  for (const [index, rawMember] of membersV7.entries()) {
    if (!isRecord(rawMember)) continue
    const member = rawMember as unknown as DocumentMemberV8
    const id: unknown = member['id']
    const kind: unknown = member['kind']
    const coords = memberCoords(member)
    const memberLabel = typeof id === 'number' ? `构件 ${id}` : `members[${index}]`
    if (coords === undefined) {
      emit({
        code: 'view-member-joints-invalid',
        severity: 'error',
        message:
          `${memberLabel} 的 joints 引用了不存在 / 非法的 joint；无法投影回 v6 几何，已丢弃该构件。` +
          '请先跑 validateProjectDocumentV8 修正引用。',
        ...(typeof id === 'number' ? { subject: id } : {}),
      })
      continue
    }
    const interior: unknown = member['interiorJoints']
    if (Array.isArray(interior) && interior.length > 0) {
      emit({
        code: 'view-interior-joints-unsupported',
        severity: 'warning',
        message:
          `${memberLabel} 有 ${interior.length} 个内部连接点（interiorJoints）：v6 形状没有这个字段，` +
          '只读视图无法表达它们（派生会少切几段）。完整能力请直接消费 v7。',
        ...(typeof id === 'number' ? { subject: id } : {}),
      })
    }
    // v6 视图**不投影 v8 的截面 / 材料引用**：v8 的定义形状（parts / 材料对象）
    // 与 v6（shape + params / E + density）不是同一种数据，投影会制造一份假定义；
    // v8 校验器自己校验它们。这里删掉这些键，让 v6 内容规则只校验它懂的部分
    // （几何 / 荷载 / 工况 / 编组）。`sectionId` / `taper` 同理。
    const rest: Record<string, unknown> = { ...(rawMember as Record<string, unknown>) }
    delete rest['joints']
    delete rest['interiorJoints']
    delete rest['sectionId']
    delete rest['materialId']
    delete rest['taper']
    delete rest['taperSegments']
    if (kind === 'link') {
      if (coords.length === 1) {
        emit({
          code: 'view-link-ground-unsupported',
          severity: 'warning',
          message:
            `${memberLabel} 是 1 个 joint 的落地 Link（linkGround）：v6 的 Link 必须有 2 个坐标端点` +
            '（i / j），只读视图无法表达 j 端接地，已跳过该连接。完整能力请直接消费 v7 文档。',
          ...(typeof id === 'number' ? { subject: id } : {}),
        })
        continue
      }
      // 当前 v10 只从连接属性取对角有效刚度；成员级 stiffness 已不在契约里。
      let stiffness: unknown
      const linkPropertyId: unknown = member['linkPropertyId']
      if (linkPropertyId !== undefined) {
        // v6 的 Link 只有 6 个对角刚度：用 Link 属性的 effectiveStiffness 对角分量
        // 近似，并明确 warning（非线性 / 耦合 / 隔震语义在 v6 视图不表达）。
        const property = (
          Array.isArray(documentV8.linkProperties) ? documentV8.linkProperties : []
        ).find((candidate) => isRecord(candidate) && candidate['id'] === linkPropertyId)
        const directions = isRecord(property) ? property['directions'] : undefined
        if (isRecord(directions)) {
          const diagonal = LINK_DOFS.map((dof) => {
            const direction: unknown = directions[dof]
            const effective: unknown = isRecord(direction) ? direction['effectiveStiffness'] : undefined
            return typeof effective === 'number' && Number.isFinite(effective) ? effective : 0
          })
          stiffness = diagonal
          emit({
            code: 'view-link-property-not-expressible',
            severity: 'warning',
            message:
              `${memberLabel}（link）使用 Link 属性 ${JSON.stringify(linkPropertyId)}：` +
              'v6 视图只能表达 6 个对角刚度，已用各方向 effectiveStiffness 近似；' +
              '非线性 / 耦合 / 隔震属性在只读 v6 视图中不表达。完整能力请直接消费 v7 文档。',
            ...(typeof id === 'number' ? { subject: id } : {}),
          })
        }
      }
      delete rest['linkPropertyId']
      delete rest['linkAxes']
      delete rest['linkGround']
      if (!Array.isArray(stiffness) || stiffness.length !== 6) {
        emit({
          code: 'view-link-stiffness-missing',
          severity: 'error',
          message:
            `${memberLabel}（link）缺少 6 分量 stiffness；v6 的 Link 必须有刚度，` +
            '投影会写零刚度（v6 校验器会报 link-stiffness-invalid）。',
          ...(typeof id === 'number' ? { subject: id } : {}),
        })
      }
      if (coords.length !== 2) {
        emit({
          code: 'view-link-joints-invalid',
          severity: 'error',
          message: `${memberLabel}（link）的 joints 不是 2 个；已丢弃该连接。`,
          ...(typeof id === 'number' ? { subject: id } : {}),
        })
        continue
      }
      const first = coords[0]
      const last = coords[1]
      if (first === undefined || last === undefined) continue
      // `rest` 里还带着 v7 的 kind:'link'；v6 的 DocumentLink 没有 kind 字段，
      // 多写一个属性会让文档里出现无意义的键（快照 / diff 噪声），这里显式去掉。
      const { kind: _linkKind, ...linkRest } = rest
      void _linkKind
      linksV6.push({
        ...(linkRest as unknown as Omit<DocumentLink, 'positions' | 'stiffness'>),
        positions: [first, last],
        stiffness: (Array.isArray(stiffness) && stiffness.length === 6
          ? stiffness
          : [0, 0, 0, 0, 0, 0]) as unknown as DocumentLink['stiffness'],
      })
      continue
    }
    if (kind === 'surface') {
      if (coords.length !== 3 && coords.length !== 4) {
        emit({
          code: 'view-surface-joints-invalid',
          severity: 'error',
          message: `${memberLabel}（surface）的 joints 个数是 ${coords.length}，v6 只接受 3 / 4 个角点；已丢弃。`,
          ...(typeof id === 'number' ? { subject: id } : {}),
        })
        continue
      }
      const corners = coords as unknown as SurfaceCorners
      const first = coords[0]
      const third = coords[2]
      if (first === undefined || third === undefined) continue
      // v6 面构件的 points 是两个锚点角点：`points[0] = corners[0]`、
      // `points[last] = corners[2]`（同一条公式，三角面 / 四角面一致）。
      membersV6.push({
        ...(rest as unknown as Omit<DocumentMember, 'points' | 'corners'>),
        points: [first, third],
        corners,
      } as unknown as DocumentMember)
      const jointIds = member.joints
      const startJoint = jointIds[0]
      const endJoint = jointIds[2]
      if (typeof startJoint === 'number' && typeof endJoint === 'number') {
        considerAnchor(startJoint, member.id, 'i')
        considerAnchor(endJoint, member.id, 'j')
      }
      continue
    }
    if (kind === 'solid') {
      if (coords.length !== 4 && coords.length !== 8) {
        emit({
          code: 'view-solid-joints-invalid',
          severity: 'error',
          message:
            `${memberLabel}（solid）的 joints 个数是 ${coords.length}，v6 只接受 4 / 8 个顶点；已丢弃。` +
            '（6 点是计划预留的楔形顶点数，当前派生层与 v6 都表达不了。）',
          ...(typeof id === 'number' ? { subject: id } : {}),
        })
        continue
      }
      const first = coords[0]
      const last = coords[coords.length - 1]
      if (first === undefined || last === undefined) continue
      // v6 的 solid `points` 可省略；显式写 [vertices[0], vertices[last]] 与省略
      // 在派生里等价（`memberAnchorPoints` 的同一口径），但让投影后的文档不自相矛盾。
      membersV6.push({
        ...(rest as unknown as Omit<DocumentMember, 'points' | 'vertices'>),
        points: [first, last],
        vertices: coords,
      } as unknown as DocumentMember)
      const jointIds = member.joints
      const startJoint = jointIds[0]
      const endJoint = jointIds[jointIds.length - 1]
      if (typeof startJoint === 'number' && typeof endJoint === 'number') {
        considerAnchor(startJoint, member.id, 'i')
        considerAnchor(endJoint, member.id, 'j')
      }
      continue
    }
    // frame（或未知 kind：按 frame 的形状投影，让 v6 校验器报未知 kind）。
    if (coords.length < 2) {
      emit({
        code: 'view-frame-joints-invalid',
        severity: 'error',
        message: `${memberLabel}（frame）的 joints 少于 2 个；已丢弃该构件。`,
        ...(typeof id === 'number' ? { subject: id } : {}),
      })
      continue
    }
    const first = coords[0]
    const last = coords[coords.length - 1]
    if (first === undefined || last === undefined) continue
    membersV6.push({
      ...(rest as unknown as Omit<DocumentMember, 'points'>),
      points: [first, last],
    } as unknown as DocumentMember)
    const jointIds = member.joints
    const startJoint = jointIds[0]
    const endJoint = jointIds[jointIds.length - 1]
    if (typeof startJoint === 'number' && typeof endJoint === 'number') {
      considerAnchor(startJoint, member.id, 'i')
      considerAnchor(endJoint, member.id, 'j')
    }
  }

  // ── 支座：joints[].support → {kind:'member-end'}；找不到端点不造假锚点 ──
  //
  // ADR-0057 §8：支座是结点属性，v6 视图必须把它重新展开成独立实体（v6 的
  // 内容层规则仍按 `Support[]` 写）。`id` 从 `documentV8.nextId` 起顺序发号，
  // 视图 `nextId` 同步抬到新号之上，否则 v6 校验器会报 `next-id-too-small`。
  // 结点 `csys` 写进该支座的 `axes`；**有 csys 但无 support** 的结点在 v6 形状
  // 里无处安放 → warning（派生仍按 v7 用它，视图只是少了这份信息）。
  const supportsV6: Support[] = []
  let nextSupportId = documentV8.nextId
  const jointsWithId = joints.filter(
    (joint): joint is Record<string, unknown> =>
      isRecord(joint) && typeof joint['id'] === 'number' && Number.isInteger(joint['id']),
  )
  jointsWithId.sort((left, right) => (left['id'] as number) - (right['id'] as number))
  for (const joint of jointsWithId) {
    const jointId = joint['id'] as number
    const rawSupport: unknown = joint['support']
    const axes = jointAxesById.get(jointId)
    if (rawSupport === undefined) {
      if (axes !== undefined) {
        emit({
          code: 'view-joint-csys-not-representable',
          severity: 'warning',
          message:
            `结点 ${jointId} 有局部坐标系（csys）但没有支座：v6 形状把局部轴挂在支座（axes）上，` +
            '没有支座的结点存不下这套轴。视图会丢弃该信息（派生仍按 v7 的 csys 使用它，' +
            '结果不受影响）；需要保留时请直接消费 v8 文档。',
          subject: jointId,
        })
      }
      continue
    }
    if (!isRecord(rawSupport)) {
      emit({
        code: 'view-joint-support-invalid',
        severity: 'error',
        message:
          `结点 ${jointId} 的 support=${describeValue(rawSupport)} 不是对象；v6 视图无法展开该支座，已丢弃。` +
          '请先跑 validateProjectDocumentV8 修正结点属性。',
        subject: jointId,
      })
      continue
    }
    const anchor = anchorByJoint.get(jointId)
    if (anchor === undefined) {
      emit({
        code: 'view-support-anchor-missing',
        severity: 'warning',
        message:
          `结点 ${jointId} 的支座在 v6 视图里找不到构件端点锚：v6 的支座只能锚在构件端点上；` +
          '视图已丢弃该支座（不造假锚点）。v7 派生会把这条支座**跳过并给出警告**：' +
          '该结点不属于任何构件（孤立 / 只被内部连接点引用），没有自由度可约束；' +
          '给该结点接一根构件后支座自动生效，文档里的支座没有被删除。',
        subject: jointId,
      })
      continue
    }
    supportsV6.push({
      ...(rawSupport as unknown as JointSupport),
      id: nextSupportId,
      target: { kind: 'member-end', member: anchor.member, end: anchor.end },
      ...(axes === undefined ? {} : { axes }),
    })
    nextSupportId += 1
  }

  // ── 编组：jointIds → nodeRefs 坐标（规范化，v6 校验要求有序）────
  const groupsV6: Group[] = []
  const rawGroups: unknown = documentV8.groups
  const groupsV7: readonly unknown[] = Array.isArray(rawGroups) ? rawGroups : []
  for (const rawGroup of groupsV7) {
    if (!isRecord(rawGroup)) continue
    const group = rawGroup as unknown as GroupV7
    const rawJointIds: unknown = group['jointIds']
    const points: Point3[] = []
    if (Array.isArray(rawJointIds)) {
      for (const jointId of rawJointIds) {
        if (typeof jointId !== 'number') continue
        const point = jointById.get(jointId)
        if (point === undefined) {
          emit({
            code: 'view-group-joint-missing',
            severity: 'warning',
            message:
              `编组 ${formatScalar(group.id)} 的 jointIds 引用不存在的 joint ${jointId}；` +
              'v6 视图只能按坐标保存节点成员，已丢弃该引用。',
            ...(typeof group.id === 'number' ? { subject: group.id } : {}),
          })
          continue
        }
        points.push(point)
      }
    }
    const nodeRefs = points.length === 0 ? [] : normalizeNodeRefs(points)
    const { jointIds: _jointIds, ...rest } = group
    void _jointIds
    groupsV6.push({ ...rest, ...(nodeRefs.length === 0 ? {} : { nodeRefs }) } as unknown as Group)
  }

  // ── 荷载样式：nodal / displacement 的 joint → member-end ──────
  const patternsV6: unknown[] = []
  const rawPatterns: unknown = documentV8.patterns
  const patternsV7: readonly unknown[] = Array.isArray(rawPatterns) ? rawPatterns : []
  for (const rawPattern of patternsV7) {
    if (!isRecord(rawPattern)) continue
    const pattern = rawPattern as unknown as LoadPatternV7
    const rawLoads: unknown = pattern['loads']
    if (!Array.isArray(rawLoads)) {
      patternsV6.push({ ...pattern, loads: [] })
      continue
    }
    const loadsV6: unknown[] = []
    for (const [index, rawLoad] of rawLoads.entries()) {
      if (!isRecord(rawLoad)) continue
      const load = rawLoad
      const kind: unknown = load['kind']
      if (kind !== 'nodal' && kind !== 'displacement') {
        loadsV6.push({ ...load })
        continue
      }
      const joint: unknown = load['joint']
      const anchor =
        typeof joint === 'number' ? anchorByJoint.get(joint) : undefined
      if (anchor === undefined) {
        emit({
          code: 'view-load-anchor-missing',
          severity: 'warning',
          message:
            `荷载样式 ${formatScalar(pattern.id)} 的 loads[${index}]（${formatScalar(kind)}）锚定的 joint ` +
            `${formatScalar(joint)} 不是任何构件的端点：v6 的结点荷载只能锚在构件端点上；` +
            '视图已丢弃该条（不造假锚点）。v7 派生会跳过它并给出警告——' +
            '给该结点接一根构件后这条荷载自动生效，文档里的荷载行没有被删除。',
          ...(typeof pattern.id === 'number' ? { subject: pattern.id } : {}),
        })
        continue
      }
      const { joint: _joint, ...restLoad } = load
      void _joint
      // v6 的分量是**全局**语义；v7 在结点有 csys 时是局部语义，所以视图要
      // 旋转回全局（ADR-0057 §8）。`direction:'gravity'` 没有分量为局部语义，
      // 原样透传。`nodal-load-conflict` 的合力求和因此按全局方向累加。
      const axes = typeof joint === 'number' ? jointAxesById.get(joint) : undefined
      const components =
        kind === 'nodal'
          ? componentsToGlobal(restLoad['components'], axes, NODAL_FORCE_KEYS, NODAL_MOMENT_KEYS)
          : componentsToGlobal(
              restLoad['components'],
              axes,
              DISPLACEMENT_TRANSLATION_KEYS,
              DISPLACEMENT_ROTATION_KEYS,
            )
      loadsV6.push({
        ...restLoad,
        ...(components === undefined ? {} : { components }),
        member: anchor.member,
        end: anchor.end,
      })
    }
    const { loads: _loads, ...rest } = pattern
    void _loads
    patternsV6.push({ ...rest, loads: loadsV6 })
  }

  // ── 刚性连接：master / slave joint → positions ─────────────────
  const rigidLinksV6: unknown[] = []
  const rawRigidLinks: unknown = documentV8.rigidLinks
  const rigidLinksV7: readonly unknown[] = Array.isArray(rawRigidLinks) ? rawRigidLinks : []
  for (const rawLink of rigidLinksV7) {
    if (!isRecord(rawLink)) continue
    const masterPoint = typeof rawLink['master'] === 'number'
      ? jointById.get(rawLink['master'])
      : undefined
    const slavePoint = typeof rawLink['slave'] === 'number'
      ? jointById.get(rawLink['slave'])
      : undefined
    const id: unknown = rawLink['id']
    if (masterPoint === undefined || slavePoint === undefined) {
      emit({
        code: 'view-rigid-link-joint-missing',
        severity: 'error',
        message: `刚性连接 ${formatScalar(id)} 的 master / slave joint 不存在；已丢弃该连接。`,
        ...(typeof id === 'number' ? { subject: id } : {}),
      })
      continue
    }
    const { master: _master, slave: _slave, ...restLink } = rawLink
    void _master
    void _slave
    rigidLinksV6.push({ ...restLink, positions: [masterPoint, slavePoint] })
  }

  // ── isolatedNodes：没有被任何构件（含 link / 内部连接点）引用的 joint ──
  const referencedJoints = new Set<number>()
  for (const rawMember of membersV7) {
    if (!isRecord(rawMember)) continue
    for (const key of ['joints', 'interiorJoints'] as const) {
      const list: unknown = rawMember[key]
      if (!Array.isArray(list)) continue
      for (const entry of list) {
        if (typeof entry === 'number') referencedJoints.add(entry)
      }
    }
  }
  const isolatedPoints: Point3[] = []
  for (const joint of joints) {
    if (!isRecord(joint)) continue
    const id: unknown = joint['id']
    const coords: unknown = joint['coords']
    if (typeof id !== 'number' || !isPoint3Value(coords)) continue
    if (!referencedJoints.has(id)) isolatedPoints.push(coords)
  }
  isolatedPoints.sort(
    (left, right) => left[0] - right[0] || left[1] - right[1] || left[2] - right[2],
  )

  const {
    joints: _removedJoints,
    nextJointId: _removedNextJointId,
    members: _removedMembers,
    groups: _removedGroups,
    supports: _removedSupports,
    patterns: _removedPatterns,
    rigidLinks: _removedRigidLinks,
    ...restDocument
  } = documentV8 as unknown as Record<string, unknown>
  void _removedJoints
  void _removedNextJointId
  void _removedMembers
  void _removedGroups
  void _removedSupports
  void _removedPatterns
  void _removedRigidLinks
  return {
    ...restDocument,
    formatVersion: FORMAT_VERSION_COORDINATE,
    // 视图里新展开的支座占用了 `documentV8.nextId` 起的编号，水位线必须同步
    // 抬高；否则 v6 校验器会报 `next-id-too-small`（删实体不回退计数器）。
    nextId: Math.max(documentV8.nextId, nextSupportId),
    // 截面 / 材料**不投影**：v8 的定义由 validateProjectDocumentV8 校验；
    // 投影里置空避免 v6 用旧口径（shape + params / E + density）重复报错。
    frameSections: [],
    surfaceSections: [],
    materials: [],
    members: membersV6,
    groups: groupsV6,
    supports: supportsV6,
    patterns: patternsV6 as DocumentLoadPattern[],
    ...(linksV6.length === 0 ? {} : { links: linksV6 }),
    ...(rigidLinksV6.length === 0 ? {} : { rigidLinks: rigidLinksV6 }),
    ...(isolatedPoints.length === 0 ? {} : { isolatedNodes: isolatedPoints }),
  } as unknown as ProjectDocument
}

/** `formatPoint` 的构造侧副本（不 import validate-document 的私有函数）。 */
function formatPointValue(point: Point3): string {
  return `(${point[0]}, ${point[1]}, ${point[2]}) m`
}

/** v6 `patterns` 的精确类型（只在投影结果里用作断言目标）。 */
type DocumentLoadPattern = ProjectDocument['patterns'][number]
