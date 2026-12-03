import { CommandStack, DependencyGraph, newGuid } from '@building-in-one/bio-core'
import { defineCommand } from '@building-in-one/bio-core'
import type { CommandEntry } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  COMBINATION_CATEGORIES,
  COMBINATION_KINDS,
  DISPLACEMENT_COMPONENT_KEYS,
  FORMAT_VERSION,
  FORMAT_VERSION_V7,
  isCombinationCategory,
  LOAD_DIRECTIONS,
  MEMBER_ENDS,
  NODE_SNAP_TOLERANCE,
  SUPPORT_AXES_TOLERANCE,
  SUPPORT_PRESETS,
  supportPresetFixed,
  StructSpecializationRegistry,
  allocateEntityId,
  isGroupMembership,
  isMemberJointCountValid,
  inspectSurface,
  isMemberKindV7,
  isSupportAxesShape,
  massSourceDefinitionIssues,
  memberJointCountsOf,
  memberAnchorPoints,
  migrateProjectDocument,
  nodeKey,
  normalizeNodeRefs,
  responseSpectrumDefinitionIssues,
  responseSpectrumReferenceNames,
  rigidLinkDofList,
  supportAxesResiduals,
  sectionCategoryOfMemberKind,
  surfaceBehaviorOf,
  timeFunctionWaveformIssues,
  toV6View,
  validateProjectDocument,
  validateProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisConfig,
  DocumentIssue,
  DocumentLink,
  DocumentLoadCase,
  DocumentRigidLink,
  DocumentLoadCombination,
  DocumentMember,
  DocumentMemberV7,
  DocumentRigidLinkV7,
  DocumentTimeSeriesLoad,
  Group,
  GroupV7,
  Joint,
  Load,
  LoadPattern,
  LoadPatternV7,
  LoadV7,
  MassSourceDef,
  MaterialDef,
  MemberEnd,
  MemberTaper,
  Point3,
  ProjectDocument,
  ProjectDocumentV7,
  ResponseSpectrumDef,
  FrameSectionDef,
  SectionCategory,
  SixDof,
  Support,
  SupportAxes,
  SupportPreset,
  SupportV7,
  SurfaceCorners,
  SurfaceSectionDef,
  TimeFunction,
} from '@building-in-one/bio-struct-analysis'

/**
 * 两个点是否落在同一结点容差内——**与 `nodeKey` 同语义**，但不分配字符串。
 *
 * `nodeKey` 的做法是"逐轴量化后拼字符串"，一次比较要两次
 * `String(round(v/tol))` 分配。批量生成时每根构件都做一次端点重合检查，
 * 8.4 万构件实测 `nodeKey` 占冷启动约 368 ms（1.2 s 里的最大单点）。
 *
 * 这里直接比较量化后的三元组：**判定结果与字符串比较完全一致**
 * （量化规则、容差、边界行为相同），只是省掉分配。
 * `nodeKey` 仍是 Set/Map 键的唯一来源，两者不要混用。
 */
function sameNodePoint(
  a: readonly number[],
  b: readonly number[],
  tolerance: number,
): boolean {
  for (let axis = 0; axis < 3; axis += 1) {
    const left = a[axis]
    const right = b[axis]
    if (left === undefined || right === undefined) return false
    if (Math.round(left / tolerance) !== Math.round(right / tolerance)) return false
  }
  return true
}

import { DEFAULT_RULES, deriveAnalysisModelV7 } from './derive.ts'
import type { DerivationResult, DerivationResultV7, DerivationRules } from './derive.ts'
import { isProjectDocument } from './model.ts'
import type { StructMember, StructModel } from './model.ts'

/**
 * 编组命令可接受的**三类成员对象**（P7.4）。
 *
 * 构件 / 连接是"对象侧存 groupIds"，节点是"组侧存坐标"（见 `Group.nodeRefs`）。
 * 分成三个可选字段而不是一个混合数组：id 空间与坐标空间不能混在同一个数组里，
 * 类型层也不该让调用方去猜"第 3 项是 id 还是点"。
 */
export interface GroupReferenceSelection {
  /** 连接 id（`DocumentLink.id`，正整数）。 */
  readonly linkIds?: readonly number[]
  /** 节点引用坐标（米；写入时按 `nodeKey` 容差量化去重）。 */
  readonly nodeRefs?: readonly Point3[]
}

/**
 * 一次几何移动命令的**受影响对象分类计数**（P7.5）。
 *
 * 计数口径必须写死在类型旁边，否则"移动了 4 个构件"到底数的是构件数还是
 * 端点引用数，会在工具、服务端与界面之间各说各话：
 *
 *  - `members`：几何真的变了的**构件**数（同一根构件多个端点命中只计 1）；
 *  - `points`：被平移的**构件控制点引用**数（`points` / `corners` / `vertices`
 *    各出现一次算一次；面的 `points[0]` 与 `corners[0]` 是同一个物理节点但分属
 *    两个字段，两处都要写，因此计 2）；
 *  - `links` / `rigidLinks`：有端点坐标被平移的连接 / 刚性连接**条数**；
 *  - `isolatedNodes`：被平移的孤立节点条目数（一条 = 一个坐标）。
 *
 * 与"结点数"不是一回事：结点是派生结果，这里数的是文档层对象。
 */
export interface GeometryMoveCounts {
  readonly members: number
  readonly points: number
  readonly links: number
  readonly rigidLinks: number
  readonly isolatedNodes: number
}

/** {@link GeometryMoveCounts} 的全零值（`delta` 为零 / 无对象命中时返回它）。 */
export function emptyMoveCounts(): GeometryMoveCounts {
  return { members: 0, points: 0, links: 0, rigidLinks: 0, isolatedNodes: 0 }
}

/**
 * `moveJoint` 的命令参数（P7.5）。
 *
 * 只接受 `from + delta`（不接受 `to`）：同一件事只有一种写法，工具/服务端
 * 不必在两条语义等价的输入之间做归一，也不会出现"两个都给时以谁为准"。
 */
export interface MoveJointCommand {
  /** 目标节点（joint）的坐标（米）；按 `nodeKey` 容差与文档里的控制点匹配。 */
  readonly from: Point3
  /** 平移量（米，全局坐标）；所有引用该坐标的对象一起平移。 */
  readonly delta: Point3
}

/**
 * `translateMembers` 的命令参数（P7.5）。
 *
 * `ids` **省略 = 整体平移**（全部构件几何 + 全部 link / rigidLink 端点 +
 * 全部孤立节点）；给了 `ids` 就只平移这些构件的几何，连接与孤立节点不动。
 * 空数组不是"什么都不动"而是输入错误：那种调用不该占用一个撤销步。
 */
export interface TranslateMembersCommand {
  /** 要平移的构件 id；省略 = 整个模型。 */
  readonly ids?: readonly number[]
  /** 平移量（米，全局坐标）。 */
  readonly delta: Point3
}

/* ─────────────────────── 三维变换（P7.9） ─────────────────────── */

/**
 * 三维变换的种类（P7.9）。
 *
 * 只有**平移**与**旋转**。镜像**不在本轮**：原地镜像要同时改几何与手性
 * （`frame` 交换 i/j、面角点反向、体块拒绝），而产品里更常见的镜像形式是
 * **镜像复制**（复制一份并反射、生成新 id）；两者共用同一套矩阵与计数，但
 * 复制还牵扯"支座/荷载要不要一起复制"与 id 分配，因此拆到后续任务
 * （见 `docs/adr/0047-geometry-transform-tools.md`、设计文档 §10）。
 */
export type TransformKind = 'translate' | 'rotate'

/**
 * 节点簇的**联动策略**（设计文档 §8.2）。
 *
 * - `auto`（缺省）：按"引用该节点的对象是否**全部**在选中集里"自动决定——
 *   全部在 → 整块刚性移动；只有部分在 → 只改选中对象的引用（拆开共享节点）；
 *   节点被显式选中 → 该坐标上的所有引用一起动；
 * - `linked`：只要选中了该坐标上的任一对象，该坐标上的**所有**引用一起动；
 * - `detach`：只改选中对象的引用，未选中的留在原坐标（强制拆开）。
 *
 * 三种模式都遵守同一条原则（§8.1）：**选构件 = 移动构件本身；选节点 = 移动
 * 节点（其全部引用）**。
 */
export type TransformMode = 'auto' | 'linked' | 'detach'

/**
 * 变换的目标选择（设计文档 §1.1 / §4.2）。
 *
 * 展开单位是**节点簇集合**：构件 → 它的控制点（frame points / surface
 * corners / solid vertices）、连接 → 端点坐标、`points` → 直接给定的坐标簇。
 * `all: true` 表示整个模型。
 *
 * 同一件事只有一种写法：`all` 与具体目标**不能同时给**（否则"以谁为准"
 * 没有答案），`memberIds` / `linkIds` 也不能是空数组（空数组不是"什么都不动"
 * 而是调用方写错了）。
 */
export interface TransformTargets {
  /** 构件 id；省略 = 不按构件选择。 */
  readonly memberIds?: readonly number[]
  /**
   * 连接 id（`DocumentLink` 与 `DocumentRigidLink` 共用 id 空间，按实际类型
   * 各自解析）；省略 = 不按连接选择。
   */
  readonly linkIds?: readonly number[]
  /** 显式选中的节点坐标（米；按 `nodeKey` 容差匹配到坐标簇）。 */
  readonly points?: readonly Point3[]
  /**
   * 显式选中的节点簇键（`nodeKey` 的结果，形如 `"0,0,4000000"`）。
   *
   * 给已经持有键的调用方（工具 / 脚本 / 单测）用；一般调用请用 {@link points}，
   * 坐标更直观也不依赖内部量化口径。
   */
  readonly jointKeys?: readonly string[]
  /** 整个模型：全部构件 / 连接 / 刚性连接 / 孤立锚点。 */
  readonly all?: boolean
}

/**
 * 一次三维变换的**分类计数**（口径写死在类型旁边，理由同
 * {@link GeometryMoveCounts}：同一个"移动了 N 个构件"不能在工具、服务端与
 * 界面之间各说各话）。
 *
 * **节点簇**是坐标（按 {@link NODE_SNAP_TOLERANCE} 合并后的坐标簇），不是
 * 派生结点、也不是文档实体——文档层没有结点实体（见 `isolatedNodes` 的说明）。
 *
 *  - `joints`：坐标真的变了的**节点簇**数（一个坐标簇只计 1，不论被多少对象引用）；
 *  - `members`：几何真的变了的**构件**数（同一根构件多个控制点命中只计 1）；
 *  - `points`：被改写坐标的**构件控制点引用**数（`points` / `corners` / `vertices`
 *    各出现一次算一次；面的 `points[0]` 与 `corners[0]` 是同一物理节点但分属两个
 *    字段，两处都写，因此计 2——与 `GeometryMoveCounts.points` 同一口径）；
 *  - `links` / `rigidLinks`：有端点坐标被改写的连接 / 刚性连接**条数**；
 *  - `isolatedNodes`：被改写的孤立锚点条目数；
 *  - `groupRefs`：被改写的 `Group.nodeRefs` 引用条目数（跨全部组求和）；
 *  - `splitNodes`：被**拆开**的节点簇数（该坐标上部分引用走了、部分留下）；
 *  - `mergedNodes`：变换后与某个**未移动**节点簇重合、按 1e-6 m 容差合并的节点簇数
 *    （合并后写入的是那个已有节点的精确坐标，不再有"两个相差 1e-16 的坐标"）。
 */
export interface TransformCounts {
  readonly joints: number
  readonly members: number
  readonly points: number
  readonly links: number
  readonly rigidLinks: number
  readonly isolatedNodes: number
  readonly groupRefs: number
  readonly splitNodes: number
  readonly mergedNodes: number
}

/** {@link TransformCounts} 的全零值（无对象命中 / 变换后坐标没变时返回它）。 */
export function emptyTransformCounts(): TransformCounts {
  return {
    joints: 0,
    members: 0,
    points: 0,
    links: 0,
    rigidLinks: 0,
    isolatedNodes: 0,
    groupRefs: 0,
    splitNodes: 0,
    mergedNodes: 0,
  }
}

/**
 * `transformSelection` 的命令参数（P7.9）。
 *
 * 变换矩阵由 `kind` 与对应参数唯一确定：
 *
 *  - `translate`：`delta`（米，全局坐标）；
 *  - `rotate`：`angle`（**度**，右手定则为正）绕 `pivot` 与 `axis`。
 *
 * `pivot` 省略 = 选中对象（实际参与变换的节点簇）**包围盒中心**——这是数值面板
 * 的默认选项，也让"绕自己转"在 API / 工具里有一种确定写法。显式给 `[0,0,0]`
 * 才是绕全局原点。
 *
 * 角度用度而不是弧度：UI、API、工具三处都写度（设计文档 §9），只有内部算
 * Rodrigues 时才换算；如果在这层收弧度，"界面填 90"与"接口传 90"会表达
 * 两个完全不同的旋转。
 */
export interface TransformCommand {
  readonly kind: TransformKind
  readonly targets: TransformTargets
  /** 联动策略；缺省 `auto`（见 {@link TransformMode}）。 */
  readonly mode?: TransformMode
  /** `translate` 的平移量（米，全局坐标）。 */
  readonly delta?: Point3
  /** 旋转中心（米）；省略 = 参与变换的节点簇包围盒中心。 */
  readonly pivot?: Point3
  /** 旋转轴（任意非零向量，内部归一化）；`rotate` 必填。 */
  readonly axis?: Point3
  /** 旋转角（度，右手定则为正）；`rotate` 必填。 */
  readonly angle?: number
}

/** 一次成功的变换：分类计数 + 需要用户知道的 warning（不阻断写入）。 */
export interface TransformResult {
  readonly counts: TransformCounts
  readonly warnings: readonly string[]
}

/**
 * 变换的**预览**结果（不写文档）。
 *
 * UI 的"影响预览"必须与真正执行同源：节点共享关系的判定（哪些节点会拆开、
 * 会不会与已有节点合并）由 store 算，客户端自己再写一遍必然漂移（设计文档 §3.2）。
 *
 * `blocked` 是"如果真的应用会被拒绝"的 error 清单（零长度构件 / 几何退化等）；
 * 空数组 = 可以应用。它与 `transformSelection` 抛出的拒绝同源（`introducedErrors`）。
 */
export interface TransformPreview {
  readonly counts: TransformCounts
  readonly warnings: readonly string[]
  readonly blocked: readonly DocumentIssue[]
}

/** 构件几何字段（变换与收集坐标共用一份清单，避免两处漏字段）。 */
const MEMBER_GEOMETRY_FIELDS = ['points', 'corners', 'vertices'] as const

type MemberGeometryField = (typeof MEMBER_GEOMETRY_FIELDS)[number]

/** 替换构件截面引用；`undefined` 表示清除该属性（而不是把键设为 undefined）。 */
function withSection(member: StructMember, sectionId: number | undefined): StructMember {
  const { sectionId: _omitted, ...rest } = member
  return sectionId === undefined ? rest : { ...rest, sectionId }
}

/** 替换构件材料引用；`undefined` 表示清除该属性。 */
function withMaterial(member: StructMember, materialId: number | undefined): StructMember {
  const { materialId: _omitted, ...rest } = member
  return materialId === undefined ? rest : { ...rest, materialId }
}

/**
 * 整体替换文档的 Link 集合；`undefined` 表示**删除该可选字段**。
 *
 * `ProjectDocument.links` 是可选的：撤销"新建第一条 Link"必须回到"没有
 * `links` 键"的状态，而不是留一个空数组，否则 `from(snapshot(store))` 往返
 * 会多出一个字段（与 `withSection` 的理由相同）。
 */
function withLinks(
  document: ProjectDocument,
  links: readonly DocumentLink[] | undefined,
): ProjectDocument {
  const { links: _omitted, ...rest } = document
  return links === undefined ? rest : { ...rest, links }
}

/**
 * 整体替换文档的刚性连接集合；`undefined` 表示**删除该可选字段**。
 *
 * 理由与 {@link withLinks} 完全相同：撤销"新建第一条刚性连接"必须回到
 * "没有 `rigidLinks` 键"的状态，否则 `from(snapshot(store))` 往返会多出字段。
 */
function withRigidLinks(
  document: ProjectDocument,
  rigidLinks: readonly DocumentRigidLink[] | undefined,
): ProjectDocument {
  const { rigidLinks: _omitted, ...rest } = document
  return rigidLinks === undefined ? rest : { ...rest, rigidLinks }
}

/**
 * 把 `updateLink` 的 patch 合并进已有 Link，返回**尚未校验**的完整定义。
 *
 * 返回 `unknown` 而不是 `Omit<DocumentLink, 'id'>`：patch 来自运行时（HTTP /
 * 手写 JSON），字段形状只有 `#assertLinkDefinition` 能确认。先合并、再让入口
 * 守卫校验整条定义，避免"只校验这次改的字段"漏掉旧字段（例如文档里本来就有
 * 一条坏刚度，只改坐标时不该放过它）。
 */
function mergeLinkDefinition(previous: DocumentLink, patch: unknown): unknown {
  if (!isRecord(patch)) {
    throw new Error(
      `updateLink 的 patch 必须是对象（实际 ${describeValue(patch)}）；` +
        "请传入 { name?, positions?, stiffness? }，例如 { stiffness: [0,0,1e6,0,0,0] }。",
    )
  }
  const allowed = new Set(['name', 'positions', 'stiffness'])
  const unknownKeys = Object.keys(patch).filter((key) => !allowed.has(key))
  if (unknownKeys.length > 0) {
    throw new Error(
      `updateLink 的 patch 含未知字段 ${unknownKeys.map((key) => JSON.stringify(key)).join('、')}；` +
        '可改字段只有 name / positions / stiffness。拼错的键不会被静默忽略——' +
        '否则你会以为改成功了，而文档其实没变。',
    )
  }

  let name = previous.name
  if (Object.hasOwn(patch, 'name')) {
    const raw: unknown = patch['name']
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
      // 空串也是"清除"：`exactOptionalPropertyTypes` 下 `Partial` 的可选键不能
      // 显式写 `undefined`，HTTP 层用空串当清除哨兵（见 `parseLinkPatch`）。
      name = undefined
    } else if (typeof raw === 'string') {
      name = raw
    } else {
      throw new Error(
        `updateLink 的 name=${describeValue(raw)} 不是非空字符串；` +
          '要清除名称请传 name: null / 空串（或省略 name 表示不修改）。',
      )
    }
  }

  // 省略（或显式 undefined）= 不修改：`positions` / `stiffness` 是必填字段，
  // "改成 undefined" 本身就是类型错误，把它当作"这次不改"比静默写坏文档安全。
  const positions: unknown = Object.hasOwn(patch, 'positions')
    ? patch['positions'] === undefined
      ? previous.positions
      : patch['positions']
    : previous.positions
  const stiffness: unknown = Object.hasOwn(patch, 'stiffness')
    ? patch['stiffness'] === undefined
      ? previous.stiffness
      : patch['stiffness']
    : previous.stiffness

  return {
    ...(name === undefined ? {} : { name }),
    positions,
    stiffness,
  }
}

/**
 * `updateRigidLink` 的局部补丁。
 *
 * `null` 是**清除哨兵**：`dofs: null` 回到默认（按端点类型定 3 / 6）、
 * `name: null` 清除名称。省略 = 不修改。用哨兵而不是 `undefined`：在
 * `exactOptionalPropertyTypes` 下 `undefined` 无法区分"这次不改"与"改成没值"，
 * 而"把显式掩码改回自动"是用户会做的操作。
 */
export interface RigidLinkPatch {
  readonly name?: string | null
  readonly positions?: readonly [Point3, Point3]
  readonly dofs?: number | null
}

/**
 * 把 `updateRigidLink` 的 patch 合并进已有刚性连接，返回**尚未校验**的完整定义。
 *
 * 与 {@link mergeLinkDefinition} 同一立场：先合并、再让入口守卫校验整条定义，
 * 避免"只校验这次改的字段"漏掉旧字段。
 */
function mergeRigidLinkDefinition(previous: DocumentRigidLink, patch: unknown): unknown {
  if (!isRecord(patch)) {
    throw new Error(
      `updateRigidLink 的 patch 必须是对象（实际 ${describeValue(patch)}）；` +
        '请传入 { name?, positions?, dofs? }，例如 { dofs: 7 }。',
    )
  }
  const allowed = new Set(['name', 'positions', 'dofs'])
  const unknownKeys = Object.keys(patch).filter((key) => !allowed.has(key))
  if (unknownKeys.length > 0) {
    throw new Error(
      `updateRigidLink 的 patch 含未知字段 ${unknownKeys.map((key) => JSON.stringify(key)).join('、')}；` +
        '可改字段只有 name / positions / dofs。拼错的键不会被静默忽略。',
    )
  }

  let name = previous.name
  if (Object.hasOwn(patch, 'name')) {
    const raw: unknown = patch['name']
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
      name = undefined
    } else if (typeof raw === 'string') {
      name = raw
    } else {
      throw new Error(
        `updateRigidLink 的 name=${describeValue(raw)} 不是非空字符串；要清除请传 null / 空串。`,
      )
    }
  }

  const positions: unknown = Object.hasOwn(patch, 'positions')
    ? patch['positions'] === undefined
      ? previous.positions
      : patch['positions']
    : previous.positions

  // dofs：省略 / undefined = 不修改；null = 清除（回到默认）。
  let dofs = previous.dofs
  if (Object.hasOwn(patch, 'dofs')) {
    const raw: unknown = patch['dofs']
    dofs = raw === null || raw === undefined ? undefined : (raw as number)
  }

  return {
    ...(name === undefined ? {} : { name }),
    positions,
    ...(dofs === undefined ? {} : { dofs }),
  }
}

/**
 * 把一批**已经执行过**的命令包装成一条命令（事务提交用）。
 *
 * 关键点是"已经执行过"：`CommandStack.run()` 会立刻调用 `execute()`，
 * 而事务里的子命令在收集阶段就已经执行并推进了文档。若直接把
 * `combineCommands(...)` 交给命令栈，它会再执行一遍，实体就被建了两次。
 *
 * 因此第一次 `execute()` 只翻一个标志、什么都不做；重做时（撤销之后）才
 * 按顺序重新执行每个子命令。子命令的撤销闭包由各自的 `execute()` 重新产生，
 * 与普通命令的撤销/重做语义完全一致。
 */
function appliedCommand(label: string, parts: readonly CommandEntry[]): CommandEntry {
  let alreadyApplied = true
  return {
    label,
    execute() {
      if (alreadyApplied) {
        alreadyApplied = false
        return
      }
      for (const part of parts) part.execute()
    },
    revert() {
      for (let index = parts.length - 1; index >= 0; index--) {
        parts[index]?.revert()
      }
    },
  }
}

/**
 * 批量新建构件的选项。
 *
 * `refresh` 缺省 `true`，与 {@link StructModelStore.addMember} 的"写完立即重建
 * 依赖图"一致；批量生成（轴网 + 楼层 → 整模型）时显式传 `false`：
 * 派生本身是 O(构件数)，十万级模型一次派生就要数秒，而生成器只负责写文档，
 * 派生由下一次 `derive()` / 求解触发（见 `generate-frame.ts` 的说明）。
 */
export interface AddMembersOptions {
  /** 是否在写入后立即重建依赖图（派生一次）。缺省 `true`。 */
  readonly refresh?: boolean
}

/**
 * 单条新建构件的选项。
 *
 * 为什么需要它：3D 点画会先落一个**孤立结点**（`ProjectDocument.isolatedNodes`），
 * 再从这个点连出构件。连上之后该坐标已经由构件端点派生出结点，孤立结点条目只剩
 * 重复。这个开关让"删掉被端点取代的孤立结点"与"新建构件"落在**同一条命令**里，
 * 用户按一次撤销回到"没有构件、结点还在"。
 *
 * 缺省 `false`：轴网生成 / 图纸提取不会因为坐标碰巧重合就改动用户的点画数据。
 */
export interface AddMemberOptions {
  /**
   * 是否把落在新构件端点上的孤立结点一并删除（同一撤销步）。
   *
   * 端点按 `nodeKey`（`NODE_SNAP_TOLERANCE`）判定，与派生层合并结点同一口径——
   * 这里另写一套"距离小于 x"会得出"文档认为删了、派生却当成两个点"的分裂结论。
   */
  readonly consumeIsolatedNodes?: boolean
}

/**
 * 批量更新里的**一条**：整体替换同 id 构件的定义（与 {@link StructModelStore.updateMember}
 * 同形，只是把 N 次替换合成一条命令）。
 *
 * 本批接口只接受**整体替换**（不提供补丁）：`DocumentMember` 的字段大多可选
 * （`beta`、`offsets`、`taper`…），补丁语义下"删除某个可选键"与"没给这个键"
 * 无法区分，调用方只能靠 `undefined` 猜。整体替换让"改完的构件是什么"由
 * 调用方一次说清；需要单字段补丁时用 {@link StructModelStore.updateMember}
 * 的 `'patch'` 模式（它用"键是否存在"表达删除）。
 */
export interface MemberUpdate {
  readonly id: number
  readonly definition: Omit<DocumentMember, 'id'>
}

/**
 * 批量补丁的可选设置。
 *
 * `label` 只影响撤销历史里显示的动作名（"按组赋值 屋面（12 个构件）"），
 * 不参与校验或写入；空白 / 非字符串回退默认文案"批量改 N 个构件"。
 */
export interface MemberPatchesOptions {
  readonly label?: string
}

/**
 * 构件的**部分字段补丁**：只写给出的键（`updateMember(..., 'patch')`）。
 *
 * 与 {@link MemberUpdate} 的"整体替换"不同，这里必须能区分"没给这个键"与
 * "把这个键删掉"——否则界面只改 `sectionId` 时，没传的 `beta` / `offsets`
 * 会被 `{ ...definition }` 静默抹成 `undefined`（数据丢失）。
 *
 * 语义：
 *  - **键不存在** = 保持原值；
 *  - **键存在且为 `undefined`** = 删除该可选字段（等价于整体替换里的"没这个键"）；
 *  - 键存在且为值 = 覆盖。
 *
 * 为什么允许显式 `undefined`：`exactOptionalPropertyTypes` 下 `{ beta: undefined }`
 * 与 `{}` 在类型上可区分，而调用方（HTTP 层）更自然的是"把用户清空的那一项
 * 写成 `undefined`"。合并实现会把这类键真正 `delete`，不把 `undefined` 留在
 * 文档对象上（JSON / 规范化哈希 / 逐字段比较都不该看到一个值为 `undefined` 的键）。
 */
export type MemberDefinitionPatch = {
  readonly [K in keyof Omit<DocumentMember, 'id'>]?: Omit<DocumentMember, 'id'>[K] | undefined
}

/**
 * 把补丁合并到原定义上，产出一份**完整**定义（`id` 除外）。
 *
 * 显式 `undefined` 的键被删掉而不是写成 `undefined`：文档对象应当是
 * "可选字段要么有值、要么没有这个键"，否则 `assert.deepEqual`、`JSON.stringify`
 * 与规范化哈希会看到三种"空"（缺键 / undefined / null）。
 */
function applyMemberPatch(
  previous: StructMember,
  patch: MemberDefinitionPatch,
): Omit<DocumentMember, 'id'> {
  const merged: Record<string, unknown> = { ...previous }
  delete merged['id']
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete merged[key]
    else merged[key] = value
  }
  // 安全断言：补丁的键集由 `MemberDefinitionPatch` 限定为 DocumentMember 的字段，
  // 合并结果的几何/引用随后仍要过 `#assertMemberDefinition`。这里无法在运行时
  // 重建 TS 的字段集（那会变成一份必然漂移的手写清单），所以只在类型层收口。
  return merged as unknown as Omit<DocumentMember, 'id'>
}

/**
 * 构件定义写入前的规范化：`segments: 1` 与省略等价，写出时删除该键。
 *
 * 为什么必须在这里做（而不是派生时忽略）：文档是**可保存的输入**。若
 * `segments: 1` 与省略都留在文档里，同一份物理模型会有两种逐位不同的 JSON，
 * 保存/比较/diff 会把"等价模型"看成改动过。规范化只在写入路径做一次，
 * 读取路径（派生）仍把两者当同一件事——所以旧文档里残留 `segments: 1`
 * 也能正常计算，下一次编辑/保存时自动收敛。
 *
 * 只删字面量 `1`：其它值（含非法值）不在这里裁决，交给校验器/派生报错，
 * 编辑入口不替派生做"猜用户想干嘛"的决定。
 */
function normalizeMemberDefinition(
  definition: Omit<DocumentMember, 'id'>,
): Omit<DocumentMember, 'id'> {
  if (definition.segments !== 1) return definition
  const { segments: _segments, ...rest } = definition
  void _segments
  return rest
}

/** 依赖图中的结点名约定。 */
export const NODES = {
  /** 构件状态：`member:<id>` */
  member: (id: number): string => `member:${id}`,
  /** 派生的分析单元：`element:<id>` */
  element: (id: number): string => `element:${id}`,
  /** 求解结果 */
  result: 'result',
} as const

/**
 * 新建工程模型时的分析设置默认值。
 *
 * 这些默认值一旦随文档存盘就是**输入的一部分**（离散化直接进 `inputHash`），
 * 所以不能藏在派生/求解代码里；这里只给一个保守的起点，由界面或特化改写。
 */
const DEFAULT_ANALYSIS_CONFIG: AnalysisConfig = {
  discretization: {},
  assumptions: {
    rigidDiaphragm: false,
    planeSection: true,
    slabInplaneStiffness: false,
  },
}

/** 顶层集合字段（F1 的最小可开性检查与 `maxEntityId` 共用）。 */
const DOCUMENT_COLLECTIONS = [
  'members',
  'frameSections',
  'surfaceSections',
  'materials',
  'groups',
  'supports',
  'patterns',
  'loadCases',
  'loadCombinations',
] as const

/** 安全地把未知值写成可读文本：`String`/`JSON.stringify` 对畸形对象都可能抛。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON：退回类型名。
  }
  return `<${typeof value}>`
}

/**
 * 数值载荷的可读形式。
 *
 * `JSON.stringify(NaN)` 返回字符串 `"null"`——若用它写错误消息，用户会看到
 * "q=null 不是有限数值"，根本看不出问题在 NaN 还是真的 null。数值一律用
 * `String`（`NaN` / `Infinity` 原样可见），其余退回 {@link describeValue}。
 */
function formatLoadValue(value: unknown): string {
  return typeof value === 'number' ? String(value) : describeValue(value)
}

/** 普通对象守卫（排除 `null` 与数组）——用于文档根。 */function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 三维坐标守卫：恰好 3 个有限数值（与校验器的 `isPoint3` 同口径）。
 *
 * 编辑入口面对的是运行时参数（类型只约束正确输入），`NaN` / 缺分量 /
 * `Infinity` 都会污染整张刚度矩阵，必须在写入文档前挡下。
 */
function isPoint3(value: unknown): value is Point3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/** 6 个分量的有限数值向量（弹簧刚度 / 沉降，与校验器的 `isSpringVector` 同口径）。 */
function isSixVector(value: unknown): value is SixDof {
  return (
    Array.isArray(value) &&
    value.length === 6 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/**
 * 预设名是否是 `SUPPORT_PRESETS` 里已登记的值（运行时可能是任意值）。
 *
 * 不再用 `Object.hasOwn(SUPPORT_PRESET_FIXED, …)`：`custom` 没有默认掩码，
 * 不在那张映射里，但它是合法预设。
 */
function isSupportPreset(value: unknown): value is SupportPreset {
  return typeof value === 'string' && (SUPPORT_PRESETS as readonly string[]).includes(value)
}

/** 数值的紧凑显示（消掉浮点尾差），用于几何相关的错误消息。 */
function formatComponent(value: number): string {
  return String(Number(value.toPrecision(6)))
}

/** 坐标的可读形式（米），用于错误消息。 */
function formatPoint(point: Point3): string {
  return `(${formatComponent(point[0])}, ${formatComponent(point[1])}, ${formatComponent(point[2])}) m`
}

/** 构件端点坐标：`i` 是第一个控制点、`j` 是最后一个；没有合法控制点时返回 undefined。 */
function endpointPointOf(member: StructMember, end: MemberEnd): Point3 | undefined {
  if (!Array.isArray(member.points) || member.points.length === 0) return undefined
  const point = end === 'i' ? member.points[0] : member.points[member.points.length - 1]
  return isPoint3(point) ? point : undefined
}

/**
 * 荷载**条目**种类的可读名，用于"谁引用了这个构件"的提示。
 *
 * 只覆盖 `Load` 联合的五种：`prestress` / `moving` / `seismic` 是荷载**样式**
 * （`LoadCaseKind`），不是荷载条目，不会出现在 `pattern.loads` 里。把它们塞进
 * 这张表会让"样式种类"与"荷载种类"看起来是同一套枚举，后来者按表补值时就会
 * 给一个永远不会出现的分支写文案。
 *
 * 表按 `Load['kind']` 定型：新增一种荷载条目时这里少一项会类型报错，
 * 而不是等到删除构件时才发现提示里写着 `种类为 "xxx" 的荷载`。
 */
const LOAD_KIND_LABELS = {
  nodal: '结点荷载',
  line: '线荷载',
  surface: '面荷载',
  'face-pressure': '实体面压力',
  temperature: '温度荷载',
  strain: '应变荷载',
  displacement: '强制节点位移',
} as const satisfies Record<Load['kind'], string>

function isLoadKind(kind: unknown): kind is Load['kind'] {
  return typeof kind === 'string' && Object.hasOwn(LOAD_KIND_LABELS, kind)
}

/**
 * 结点荷载的六个分量键（与自由度的 6 分量同序：三个力、三个力矩）。
 *
 * 只用于入口校验与提示文案；派生层自己按字段读取，不共享这张表——
 * 那属于 IR 契约，改这里不应该悄悄改变求解语义。
 */
const NODAL_COMPONENT_KEYS = ['fx', 'fy', 'fz', 'mx', 'my', 'mz'] as const

function loadKindLabel(kind: unknown): string {
  // 未知种类（更新版本的文档 / 手工改坏）退回"带原始值"的提示，不抛异常：
  // 删除提示本身不能因为一个畸形字段把用户挡在编辑之外。
  return isLoadKind(kind) ? LOAD_KIND_LABELS[kind] : `种类为 ${describeValue(kind)} 的荷载`
}

/**
 * 一条引用某构件的**荷载行**（挂在荷载样式里）。
 *
 * `collectMemberReferences` 的同一份结果有三个消费方，不允许各算一遍：
 *  - 拒绝删除时的可读消息（`label`）；
 *  - `GET /api/struct/member-references` 的只读清单（界面确认框）；
 *  - 级联删除实际移除了哪些行（`patternId` + `loadIndex`）。
 */
export interface MemberPatternLoadReference {
  readonly patternId: number
  readonly patternName: string
  /** 在 `pattern.loads` 里的下标（**删除前**的下标：级联会一次移走多行）。 */
  readonly loadIndex: number
  /** 荷载条目种类（`nodal` / `line` / …）；畸形文档里可能不是已知值。 */
  readonly kind: string
  /** 结点荷载的端别；其它种类或畸形值缺省。 */
  readonly end?: MemberEnd
  /** 可读描述，例如 `荷载样式 恒载样式（id 10）的结点荷载（j 端）`。 */
  readonly label: string
}

/**
 * 一条引用某构件的**时程荷载**（时程工况 `spec.loads` 里的一行）。
 *
 * 时程荷载锚在构件端点上（`target.member`），所以删构件同样会让它悬空；
 * 它不在荷载样式里，删除入口也必须把它算进引用清单。
 */
export interface MemberTimeSeriesLoadReference {
  readonly caseName: string
  /** 在该工况 `spec.loads` 里的下标（删除前）。 */
  readonly loadIndex: number
  /** 自由度序号 0..5；畸形文档里保留原始值的字符串形式。 */
  readonly dof: number | string
  readonly label: string
}

/** 一条锚在某构件端点上的**支座**。 */
export interface MemberSupportReference {
  readonly supportId: number
  /** 端别（`i` / `j`）；畸形文档里保留原始值的字符串形式。 */
  readonly end: string
  readonly label: string
}

/** "某构件被谁引用"的只读清单（拒绝删除的提示与界面确认框共用）。 */
export interface MemberReferenceReport {
  readonly memberId: number
  readonly supports: readonly MemberSupportReference[]
  readonly patternLoads: readonly MemberPatternLoadReference[]
  readonly timeSeriesLoads: readonly MemberTimeSeriesLoadReference[]
  /** 三类引用之和（拒绝消息里的"仍被 N 处引用"）。 */
  readonly total: number
}

/** 往某个 id 的桶里追加一条引用（首次出现时建桶）。 */
function pushToBucket<T>(buckets: Map<number, T[]>, id: number, value: T): void {
  const bucket = buckets.get(id)
  if (bucket === undefined) buckets.set(id, [value])
  else bucket.push(value)
}

/**
 * 一次遍历文档，把引用按构件 id 分桶——单条与批量的**唯一实现**。
 *
 * 批量删除要同时回答两件事："每根构件被谁引用"（级联汇总 / 拒绝消息）和
 * "删完后哪些行要剥离"。若对每个 id 各调一次收集，1000 根 × 整个文档 =
 * 把 10 万条荷载行扫 1000 遍；这里只扫一遍，按 id 分桶。
 *
 * `bucketOf` 决定"这条引用算在哪个 id 上"，让单条路径保留严格相等语义：
 * 单条删除用 `member === memberId`（`NaN` 永不相等），批量用 id 集合。
 *
 * 桶内保持**文档顺序**（支座按 `supports` 顺序、荷载行按样式 / 行下标顺序、
 * 时程荷载按工况 / 行下标顺序）。这与逐根 `removeMember` 再拼接的顺序逐项一致
 * ——测试用对拍锁住。
 *
 * 畸形输入不抛异常：与 {@link collectMemberReferences} 同一口径（不认识就跳过）。
 */
function collectMemberReferencesFor(
  document: ProjectDocument,
  bucketOf: (member: unknown) => number | undefined,
): Map<number, MemberReferenceReport> {
  const supports = new Map<number, MemberSupportReference[]>()
  for (const support of document.supports) {
    const target: unknown = support.target
    if (!isRecord(target) || target['kind'] !== 'member-end') continue
    const memberId = bucketOf(target['member'])
    if (memberId === undefined) continue
    const rawEnd = target['end']
    const endLabel = rawEnd === 'i' || rawEnd === 'j' ? rawEnd : describeValue(rawEnd)
    pushToBucket(supports, memberId, {
      supportId: support.id,
      end: endLabel,
      label: `支座 ${support.id}（构件 ${memberId} 的 ${endLabel} 端）`,
    })
  }

  const patternLoads = new Map<number, MemberPatternLoadReference[]>()
  for (const pattern of document.patterns) {
    const loads: unknown = pattern.loads
    if (!Array.isArray(loads)) continue
    for (const [loadIndex, load] of loads.entries()) {
      if (!isRecord(load)) continue
      const memberId = bucketOf(load['member'])
      if (memberId === undefined) continue
      const kind = load['kind']
      const rawEnd = load['end']
      // 端别只对结点荷载有意义：线/面/温度荷载没有 `end`，把畸形值也吞进
      // 提示只会让用户去改一个不存在的字段。
      const end = kind === 'nodal' && (rawEnd === 'i' || rawEnd === 'j') ? rawEnd : undefined
      const endHint = end === undefined ? '' : `（${end} 端）`
      pushToBucket(patternLoads, memberId, {
        patternId: pattern.id,
        patternName: pattern.name,
        loadIndex,
        kind: typeof kind === 'string' ? kind : 'unknown',
        ...(end === undefined ? {} : { end }),
        label: `荷载样式 ${pattern.name}（id ${pattern.id}）的${loadKindLabel(kind)}${endHint}`,
      })
    }
  }

  const timeSeriesLoads = new Map<number, MemberTimeSeriesLoadReference[]>()
  for (const loadCase of document.loadCases) {
    const spec: unknown = loadCase.spec
    if (!isRecord(spec) || spec['type'] !== 'time-history') continue
    const loads: unknown = spec['loads']
    if (!Array.isArray(loads)) continue
    for (const [loadIndex, load] of loads.entries()) {
      if (!isRecord(load)) continue
      const target: unknown = load['target']
      if (!isRecord(target)) continue
      const memberId = bucketOf(target['member'])
      if (memberId === undefined) continue
      const dof = load['dof']
      pushToBucket(timeSeriesLoads, memberId, {
        caseName: loadCase.name,
        loadIndex,
        dof: typeof dof === 'number' && Number.isFinite(dof) ? dof : describeValue(dof),
        label:
          `荷载工况「${loadCase.name}」的时程荷载` +
          `（第 ${loadIndex + 1} 条，自由度 ${describeValue(dof)}）`,
      })
    }
  }

  const reports = new Map<number, MemberReferenceReport>()
  for (const [memberId, memberSupports] of supports) {
    const memberPatternLoads = patternLoads.get(memberId) ?? []
    const memberTimeSeriesLoads = timeSeriesLoads.get(memberId) ?? []
    reports.set(memberId, {
      memberId,
      supports: memberSupports,
      patternLoads: memberPatternLoads,
      timeSeriesLoads: memberTimeSeriesLoads,
      total:
        memberSupports.length + memberPatternLoads.length + memberTimeSeriesLoads.length,
    })
  }
  // 只被荷载 / 时程引用、没有支座的构件不会在上面的循环里建报告，这里补齐。
  for (const memberId of [...patternLoads.keys(), ...timeSeriesLoads.keys()]) {
    if (reports.has(memberId)) continue
    const memberPatternLoads = patternLoads.get(memberId) ?? []
    const memberTimeSeriesLoads = timeSeriesLoads.get(memberId) ?? []
    reports.set(memberId, {
      memberId,
      supports: [],
      patternLoads: memberPatternLoads,
      timeSeriesLoads: memberTimeSeriesLoads,
      total: memberPatternLoads.length + memberTimeSeriesLoads.length,
    })
  }
  return reports
}

/** 批量版本：只给 `memberIds` 里的构件建桶（其余构件的引用直接跳过）。 */
function collectMemberReferencesMany(
  document: ProjectDocument,
  memberIds: ReadonlySet<number>,
): Map<number, MemberReferenceReport> {
  return collectMemberReferencesFor(document, (member) =>
    typeof member === 'number' && memberIds.has(member) ? member : undefined,
  )
}

/**
 * 收集"引用某构件"的全部文档实体——**纯函数，不修改文档**。
 *
 * 为什么只给一个函数：删除守卫的消息、`GET /api/struct/member-references`
 * 与级联删除三处如果各扫一遍文档，迟早出现"界面说 2 处、删除只清了 1 处"
 * 这种两套真相。三处都从这里取。
 *
 * 畸形输入不抛异常：外部 JSON / 手工改坏的文档里 `pattern.loads`、`target`
 * 可能不是数组或对象；这里按"不认识就跳过"处理，由校验器负责报文档问题。
 * 删除入口不能被一个坏字段挡死——用户正是要进来修它的。
 */
export function collectMemberReferences(
  document: ProjectDocument,
  memberId: number,
): MemberReferenceReport {
  // 严格相等：`NaN` 不会命中（与旧实现的 `target.member !== memberId` 逐字一致）。
  const report = collectMemberReferencesFor(document, (member) =>
    member === memberId ? memberId : undefined,
  ).get(memberId)
  return (
    report ?? {
      memberId,
      supports: [],
      patternLoads: [],
      timeSeriesLoads: [],
      total: 0,
    }
  )
}

/** 级联删除实际移除了哪些引用（界面据此提示"已一并删除 N 处引用"）。 */
export interface MemberCascadeRemoval {
  readonly supports: readonly number[]
  readonly patternLoads: readonly { readonly patternId: number; readonly loadIndex: number }[]
  readonly timeSeriesLoads: readonly {
    readonly caseName: string
    readonly loadIndex: number
    readonly dof: number | string
  }[]
}

/** {@link StructModelStore.removeMember} 的选项。 */
export interface RemoveMemberOptions {
  /**
   * `true`：在同一条撤销命令里删除构件**和**引用它的支座 / 荷载行（含时程荷载）。
   *
   * 缺省 / `false`：保持原有守卫——有引用时拒绝删除并列出引用者。界面在
   * 用户确认"删除（含引用）"之后才传 `true`；脚本与工具不确认时仍拿不到静默级联。
   */
  readonly cascade?: boolean
}

/**
 * 从荷载样式里移走所有指向这批构件的荷载行；**空样式保留**（删样式是另一个决定）。
 *
 * 批量版本接受 `Set`：批量删除先建一次 id 集合，再对**整个 patterns** 扫一遍，
 * 而不是每个 id 各扫一遍。返回原引用（没有任何行被删时），让调用方能按引用相等
 * 判断"这次没改"。
 */
function stripPatternLoadReferencesForMembers(
  patterns: readonly LoadPattern[],
  memberIds: ReadonlySet<number>,
): readonly LoadPattern[] {
  let changed = false
  const next = patterns.map((pattern) => {
    const loads: unknown = pattern.loads
    if (!Array.isArray(loads)) return pattern
    const kept: readonly Load[] = loads.filter((load) => {
      if (!isRecord(load)) return true
      const memberId = load['member']
      return !(typeof memberId === 'number' && memberIds.has(memberId))
    })
    if (kept.length === loads.length) return pattern
    changed = true
    // 只滤掉条目、不删样式：删样式会让工况对样式的引用一起失效，那是另一个决定。
    return { ...pattern, loads: kept }
  })
  return changed ? next : patterns
}

/** 单条删除路径：语义与 {@link stripPatternLoadReferencesForMembers} 完全一致。 */
function stripPatternLoadReferences(
  patterns: readonly LoadPattern[],
  memberId: number,
): readonly LoadPattern[] {
  return stripPatternLoadReferencesForMembers(patterns, new Set([memberId]))
}

/**
 * 从时程工况的 `spec.loads` 里移走所有指向这批构件的行。
 *
 * 旧文档的时程荷载没有 `target`（回退到派生结点号），无法判断属于哪根构件，
 * 因此**原样保留**：宁可让校验器报 `timeseries-target-missing`，也不按结点号
 * 猜一根构件来删——结点号随几何变化，猜错就是删掉别人的荷载。
 */
function stripTimeSeriesReferencesForMembers(
  loadCases: readonly DocumentLoadCase[],
  memberIds: ReadonlySet<number>,
): readonly DocumentLoadCase[] {
  let changed = false
  const next = loadCases.map((loadCase) => {
    if (loadCase.type !== 'time-history') return loadCase
    const loads: unknown = loadCase.spec.loads
    if (!Array.isArray(loads)) return loadCase
    const kept: readonly DocumentTimeSeriesLoad[] = loads.filter((load) => {
      if (!isRecord(load)) return true
      const target: unknown = load['target']
      if (!isRecord(target)) return true
      const memberId = target['member']
      return !(typeof memberId === 'number' && memberIds.has(memberId))
    })
    if (kept.length === loads.length) return loadCase
    changed = true
    return { ...loadCase, spec: { ...loadCase.spec, loads: kept } }
  })
  return changed ? next : loadCases
}

/** 单条删除路径：语义与 {@link stripTimeSeriesReferencesForMembers} 完全一致。 */
function stripTimeSeriesReferences(
  loadCases: readonly DocumentLoadCase[],
  memberId: number,
): readonly DocumentLoadCase[] {
  return stripTimeSeriesReferencesForMembers(loadCases, new Set([memberId]))
}

/** `support.target` 是否锚在 `memberIds` 里的某根构件端点上。 */
function supportAnchorsMemberIn(support: Support, memberIds: ReadonlySet<number>): boolean {
  const target: unknown = support.target
  if (!isRecord(target) || target['kind'] !== 'member-end') return false
  const memberId = target['member']
  return typeof memberId === 'number' && memberIds.has(memberId)
}

/**
 * 读取一个顶层集合；缺字段/类型不对时**抛可操作错误**。
 *
 * 这是 `maxEntityId` / `normalizeDocument` / 派生共同的前置守卫：
 * 对 `{ members: null }` 这类输入直接 `for...of` 会抛原生 TypeError，
 * 用户看不到"哪个字段坏了"。
 */
function requireCollection<T = unknown>(value: unknown, path: string): readonly T[] {
  if (!Array.isArray(value)) {
    throw new Error(
      `document-malformed: 文档字段 ${path} 必须是数组（实际 ${describeValue(value)}）；` +
        '请修正文档结构后再打开或派生。',
    )
  }
  return value as readonly T[]
}

/** v7 顶层集合 = v6 的集合 + `joints`（`links` 在 v7 并入 members）。 */
const DOCUMENT_COLLECTIONS_V7 = [...DOCUMENT_COLLECTIONS, 'joints'] as const

/**
 * 打开文档前的**最小可开性**检查（不做业务校验）。
 *
 * 只回答"这份数据像不像我们支持的文档"：
 *  - 根必须是对象；
 *  - `formatVersion` 必须是本程序支持的版本（v7 当前版本 / v4|v5|v6 迁移入口；
 *    不支持就显式拒绝，不猜着读）；
 *  - `units` 必须是 SI（把 mm 文档按 SI 算会静默差 1000 倍）；
 *  - 对应版本的顶层集合必须都是数组（v7 多 `joints`）。
 *
 * 业务自洽（重复 id、悬空引用、`nextId` 水位）由 `validateProjectDocument` /
 * `validateProjectDocumentV7` 负责，两者错误码/文案风格一致。**本函数只抛错，
 * 不返回报告**——打开路径需要"要么开、要么给出为什么"。它报的这三种 code 与
 * `FILE_LEVEL_ERROR_CODES` 同一口径，属于文件层不可解释，连 `editable` 也不放宽。
 */
export function assertOpenable(
  document: unknown,
): asserts document is ProjectDocument | ProjectDocumentV7 {
  if (!isRecord(document)) {
    throw new Error(
      `document-malformed: 文档根必须是对象（实际 ${describeValue(document)}）；` +
        '无法解释这份数据，已拒绝打开。',
    )
  }
  const version = document['formatVersion']
  if (version !== FORMAT_VERSION && version !== FORMAT_VERSION_V7) {
    throw new Error(
      `format-version-unsupported: 文档格式版本 ${describeValue(version)} 不受支持` +
        `（当前格式 v${FORMAT_VERSION_V7}，迁移入口可读 v4 | v5 | v6）；已拒绝打开，` +
        '避免按错误结构读取数据后仍然算出结果。' +
        'v4 / v5 / v6 文档请经由 `StructModelStore.open` / `migrateProjectDocument` 迁移；' +
        '更早的版本是破坏性变更（ADR-0024），需要重建。',
    )
  }
  if (document['units'] !== 'SI') {
    throw new Error(
      `units-unsupported: 文档单位制为 ${describeValue(document['units'])}，文档层只接受 SI（米 / N / Pa）；` +
        '混用单位不会报错，只会让刚度与荷载差若干个数量级。已拒绝打开，请先换算或迁移。',
    )
  }
  const collections = version === FORMAT_VERSION_V7 ? DOCUMENT_COLLECTIONS_V7 : DOCUMENT_COLLECTIONS
  for (const field of collections) {
    if (!Array.isArray(document[field])) {
      throw new Error(
        `document-malformed: 文档字段 ${field} 必须是数组（实际 ${describeValue(document[field])}）；` +
          '已拒绝打开，请修正文档结构。',
      )
    }
  }
}

/**
 * 文件层"不可解释"的 error 码白名单。
 *
 * 这三种与其余内容层 error 的区别不是严重程度，而是**修不修得了**：
 * 文档结构缺根字段 / 顶层集合形状不对（`document-malformed`）、格式版本不认识
 * （`format-version-unsupported`）、单位制不是 SI（`units-unsupported`），
 * 都说明这份数据不是本程序能解释的文档，进编辑器也改不了；
 * 其余 error（重复 id、悬空引用、`nextId` 水位…）都是**内容写错了**，
 * 用户必须打开文档才能修。
 *
 * `editable` 打开只放宽后者——**按 code 判断，不按 severity 或数量猜**：
 * 新增一个内容层 error 码时它自动进入可编辑范围；只有显式登记在这里的
 * 三种保持拒绝。
 */
const FILE_LEVEL_ERROR_CODES: ReadonlySet<string> = new Set([
  'document-malformed',
  'format-version-unsupported',
  'units-unsupported',
])

/**
 * 打开路径的文档校验：返回**全部**问题（含 warning），本身不抛异常。
 *
 * 与 `assertOpenable` 分工：那个只回答"这份数据像不像我们的文档"（对象根 /
 * 版本 / 单位 / 集合形状），这里跑业务自洽。注册表与 `from` 的历史行为一致：
 * 内置特化一个都不装，没装配的项目特化只报 warning（ADR-0017 §五）。
 */
/**
 * 打开路径的版本迁移：v4 → v5 → v6（ADR-0028 + ADR-0045），v6 幂等原样返回。
 *
 * 迁移错误（非对象 / 版本不在 4 | 5 | 6）原样抛给调用方：错误码 / 文案与
 * `assertOpenable` 的 `document-malformed` / `format-version-unsupported` 同一口径，
 * 且迁移函数不做业务校验，畸形集合仍由 `validateProjectDocument` 报告。
 */
function migrateOpenDocument(document: unknown): {
  readonly document: unknown
  readonly issues: readonly DocumentIssue[]
} {
  if (!isRecord(document)) return { document, issues: [] }
  const version: unknown = document['formatVersion']
  // 只把"可能是 v4 / v5 / v6"的输入交给迁移；其余版本（含缺失）保持原样，
  // 让 `assertOpenable` 报出与既有行为一致的文件层错误。
  if (version !== 4 && version !== 5 && version !== FORMAT_VERSION) {
    return { document, issues: [] }
  }
  const migrated = migrateProjectDocument(document)
  return { document: migrated.document, issues: migrated.issues }
}

/** 校验问题的稳定签名（去重：v7 与 v6 两个校验器会报同一处内容错误）。 */
function issueKeyOf(issue: DocumentIssue): string {
  return `${issue.code}\u0000${String(issue.subject ?? '')}\u0000${issue.message}`
}

function validateForOpen(
  document: ProjectDocument | ProjectDocumentV7,
): readonly DocumentIssue[] {
  // v6 视图（编辑路径 / 旧快照）走 v6 校验器。
  if ((document as { readonly formatVersion?: unknown }).formatVersion !== FORMAT_VERSION_V7) {
    return validateProjectDocument(document as ProjectDocument, {
      specializations: new StructSpecializationRegistry(),
    }).issues
  }
  const v7 = document as ProjectDocumentV7
  // v7 校验器覆盖的是 joints / 拓扑 / 引用完整性；材料、截面、荷载等**内容层**
  // 校验仍只有 v6 实现。打开 v7 文档时两个都跑：
  //  - v7：joints 一等实体的引用与几何；
  //  - v6 视图：材料 / 截面 / 工况 / 组合等内容层规则（投影只在这里用一次，
  //    打开是**数据边界**，不是显示路径）。
  // 合并后按 signature 去重：同一处错误两个校验器都会报，不能让 issue 数翻倍。
  const issues: DocumentIssue[] = [...validateProjectDocumentV7(v7).issues]
  const seen = new Set(issues.map(issueKeyOf))
  const viewIssues: DocumentIssue[] = []
  let view: ProjectDocument
  try {
    view = toV6View(v7, { onIssue: (issue) => viewIssues.push(issue) })
  } catch {
    // 投影失败（畸形 v7）：v7 校验器已经给出了问题，不再二次爆炸。
    return issues
  }
  for (const issue of [
    ...viewIssues,
    ...validateProjectDocument(view, {
      specializations: new StructSpecializationRegistry(),
    }).issues,
  ]) {
    const key = issueKeyOf(issue)
    if (seen.has(key)) continue
    seen.add(key)
    issues.push(issue)
  }
  return issues
}

/** 严格打开的拒绝消息（`from` 的历史文案，逐字保留）。 */
function consistencyError(errors: readonly DocumentIssue[]): Error {
  return new Error(
    `文档不可自洽，拒绝打开（${errors.length} 项 error）：\n` +
      errors.map((issue) => `- ${issue.code}: ${issue.message}`).join('\n'),
  )
}

/** editable 打开遇到文件层 error 的拒绝消息：说明为什么连编辑也救不了。 */
function fileLevelError(errors: readonly DocumentIssue[]): Error {
  return new Error(
    `文档无法解释，拒绝打开（${errors.length} 项文件层 error）：\n` +
      errors.map((issue) => `- ${issue.code}: ${issue.message}`).join('\n') +
      '\n这些是文件层问题（结构 / 格式版本 / 单位制），不是内容写错，' +
      'editable 模式同样拒绝；请先修好文件本身（补齐文档结构、用对应版本迁移、或换算单位）。',
  )
}

/** 文档中已发出的最大实体 id（跨全部实体类型；没有实体时为 0）。 */
function maxEntityId(model: StructModel): number {
  let max = 0
  const collections = [
    requireCollection(model.members, 'members'),
    model.frameSections === undefined
      ? []
      : requireCollection(model.frameSections, 'frameSections'),
    model.surfaceSections === undefined
      ? []
      : requireCollection(model.surfaceSections, 'surfaceSections'),
    model.materials === undefined
      ? []
      : requireCollection(model.materials, 'materials'),
    model.groups === undefined ? [] : requireCollection(model.groups, 'groups'),
    model.supports === undefined ? [] : requireCollection(model.supports, 'supports'),
    // Link 与支座一样是独立实体，共用文档级 nextId 高水位：漏掉它会让
    // `#assertNextIdFresh` 与 `normalizeDocument` 发出已被 Link 占用的编号。
    model.links === undefined ? [] : requireCollection(model.links, 'links'),
    // 刚性连接与 Link 一样是独立实体、共用文档级 nextId。
    model.rigidLinks === undefined
      ? []
      : requireCollection(model.rigidLinks, 'rigidLinks'),
    model.patterns === undefined ? [] : requireCollection(model.patterns, 'patterns'),
    // 时程函数与样式共用文档级 nextId：漏掉它会让 `#assertNextIdFresh` 与
    // `normalizeDocument` 发出已被函数占用的编号。
    model.timeFunctions === undefined
      ? []
      : requireCollection(model.timeFunctions, 'timeFunctions'),
    // 质量源同样共用文档级 nextId：漏掉它会让后续分配撞上已用的编号。
    model.massSources === undefined
      ? []
      : requireCollection(model.massSources, 'massSources'),
    // 命名反应谱定义与质量源同样共用文档级 nextId：漏掉它会分配出已用的编号。
    model.responseSpectra === undefined
      ? []
      : requireCollection(model.responseSpectra, 'responseSpectra'),
    // 工况与组合在 v4 里**没有实体 id**（ADR-0024 §1/§4）：名字就是身份键，
    // 不参与 nextId 高水位，也不参与 id 查重。
  ] as readonly (readonly { readonly id: number }[])[]
  for (const collection of collections) {
    for (const entity of collection) {
      if (Number.isInteger(entity.id) && entity.id > max) max = entity.id
    }
  }
  return max
}

/**
 * 把"新建"用的最小模型补齐成完整文档。
 *
 * `from(doc)` 打开已有文档时**不走这里**：完整文档必须原样保留
 * （`nextId`、`guid`、约定版本都是它的一部分），否则往返就不再稳定。
 */
function normalizeDocument(model: StructModel): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: model.guid ?? newGuid(),
    name: model.name,
    units: 'SI',
    conventions: model.conventions ?? CONVENTIONS,
    specializations: model.specializations ?? [],
    codes: model.codes ?? [],
    // 新建时把高水位顶到"现有最大 id + 1"，避免第一次分配就撞上已有实体。
    nextId: model.nextId ?? maxEntityId(model) + 1,
    // `segments: 1` 与省略等价：新建最小模型时也按写入路径规范化，保证
    // `snapshot()` 里不会出现两种"等价的空"。
    members: requireCollection<StructMember>(model.members, 'members').map((member) => ({
      ...normalizeMemberDefinition(member),
      id: member.id,
    })),
    // 两类截面是**独立集合**（ADR-0045）：缺省都写空数组，往返不丢字段。
    frameSections:
      model.frameSections === undefined
        ? []
        : requireCollection(model.frameSections, 'frameSections'),
    surfaceSections:
      model.surfaceSections === undefined
        ? []
        : requireCollection(model.surfaceSections, 'surfaceSections'),
    materials:
      model.materials === undefined ? [] : requireCollection(model.materials, 'materials'),
    groups: model.groups === undefined ? [] : requireCollection(model.groups, 'groups'),
    supports: model.supports === undefined ? [] : requireCollection(model.supports, 'supports'),
    // 与 `isolatedNodes` 同一取舍：缺省 = 没有 Link；写进来是为了新建最小模型
    // 也能带初始 Link 且 `snapshot()` 往返不丢字段。
    ...(model.links === undefined ? {} : { links: requireCollection(model.links, 'links') }),
    // 可选字段：缺省 = 没有刚性连接；给了就原样保留（往返不丢）。
    ...(model.rigidLinks === undefined
      ? {}
      : { rigidLinks: requireCollection(model.rigidLinks, 'rigidLinks') }),
    // 可选字段：缺省 = 没有孤立结点。写进来是为了"新建最小模型 → snapshot()"
    // 往返时字段不丢（打开已有文档的路径由 isProjectDocument 分支原样保留）。
    ...(model.isolatedNodes === undefined
      ? {}
      : { isolatedNodes: requireCollection(model.isolatedNodes, 'isolatedNodes') }),
    patterns: model.patterns === undefined ? [] : requireCollection(model.patterns, 'patterns'),
    // 可选字段：缺省 = 没有时程函数。只写"给了"的情况，保持旧文档逐位不变。
    ...(model.timeFunctions === undefined
      ? {}
      : { timeFunctions: requireCollection(model.timeFunctions, 'timeFunctions') }),
    // 可选字段：缺省 = 没有命名质量源（只有材料密度质量），旧文档逐位不变。
    ...(model.massSources === undefined
      ? {}
      : { massSources: requireCollection(model.massSources, 'massSources') }),
    // 可选字段：缺省 = 没有命名反应谱（legacy 内联谱仍可读）。
    ...(model.responseSpectra === undefined
      ? {}
      : { responseSpectra: requireCollection(model.responseSpectra, 'responseSpectra') }),
    loadCases:
      model.loadCases === undefined ? [] : requireCollection(model.loadCases, 'loadCases'),
    loadCombinations:
      model.loadCombinations === undefined
        ? []
        : requireCollection(model.loadCombinations, 'loadCombinations'),
    analysisConfig: model.analysisConfig ?? DEFAULT_ANALYSIS_CONFIG,
  }
}

/** 按 id 替换数组里的一个实体；顺序保持不变。 */
function replaceById<T extends { readonly id: number }>(
  entities: readonly T[],
  entity: T,
): readonly T[] {
  return entities.map((candidate) => (candidate.id === entity.id ? entity : candidate))
}

/** 按 id 删除数组里的一个实体。 */
function removeById<T extends { readonly id: number }>(
  entities: readonly T[],
  id: number,
): readonly T[] {
  return entities.filter((candidate) => candidate.id !== id)
}

/**
 * 打断后第二段的名字：`原名#新id`，与既有名称撞车时再追加序号。
 *
 * 为什么不是 `-2`：名称是用户可见的自由文本，`梁-2` 可能是另一根真实的梁；
 * 用 `#id` 把"这是打断出来的段"与"用户自己起的名字"区分开。原名没有名称时
 * 第二段也不造名字（保持"未命名"的一致性，不凭空给一根构件起名）。
 */
function splitMemberName(
  members: readonly StructMember[],
  member: StructMember,
  newMemberId: number,
): string | undefined {
  const base = typeof member.name === 'string' ? member.name.trim() : ''
  if (base === '') return undefined
  const used = new Set(
    members
      .map((candidate) => (typeof candidate.name === 'string' ? candidate.name : undefined))
      .filter((name): name is string => name !== undefined),
  )
  const stem = `${base}#${String(newMemberId)}`
  let candidate = stem
  let index = 2
  while (used.has(candidate)) {
    candidate = `${stem}-${String(index)}`
    index += 1
  }
  return candidate
}

/**
 * 打断构件时把一个样式里的荷载按位置拆到两段上。
 *
 * - 线荷载：`q` 是 i 端、`q2` 是 j 端，按 `at` 线性插值出断点集度 `q(at)`；
 *   均布（无 `q2`）保持均布，三角形 / 梯形保持线性；
 * - 温度 / 应变：沿杆长的量不随位置变化，两段同值；
 * - 结点荷载 / 强制位移：`i` 端留在原 id 段，`j` 端改锚第二段的 `j` 端；
 * - 其它 kind（面荷载 / 面压力）不锚在框架上，原样保留。
 */
function splitLoadForMember(
  load: Load,
  memberId: number,
  newMemberId: number,
  at: number,
): readonly Load[] {
  if (load.kind === 'nodal' || load.kind === 'displacement') {
    if (load.member !== memberId || load.end !== 'j') return [load]
    return [{ ...load, member: newMemberId }]
  }
  if (load.kind === 'line') {
    if (load.member !== memberId) return [load]
    if (load.q2 === undefined) {
      // 均布：两段都是同一个集度。第一段逐位保持原条目（含"没有 q2"这个形状）。
      return [load, { ...load, member: newMemberId }]
    }
    const q1 = load.q
    const q2 = load.q2
    const qAt = q1 + (q2 - q1) * at
    // 去掉原 `q2` 再按段重写：否则展开会把旧值带进第一段。
    const { q2: _originalQ2, ...rest } = load
    return [
      { ...rest, q: q1, ...(qAt === q1 ? {} : { q2: qAt }) },
      { ...rest, member: newMemberId, q: qAt, ...(q2 === qAt ? {} : { q2 }) },
    ]
  }
  if (load.kind === 'temperature' || load.kind === 'strain') {
    if (load.member !== memberId) return [load]
    return [load, { ...load, member: newMemberId }]
  }
  return [load]
}

/** 把 id 列表里的原构件替换成 `[原 id, 新 id]`（不在列表里时原样返回）。 */
function splitStageIdList(
  ids: readonly number[],
  memberId: number,
  newMemberId: number,
): readonly number[] {
  if (!ids.includes(memberId)) return ids
  const next: number[] = []
  for (const id of ids) {
    if (id === memberId) next.push(memberId, newMemberId)
    else next.push(id)
  }
  return next
}

/**
 * 打断构件时迁移**工况**里对它的引用。
 *
 * 施工阶段：`activates` / `deactivates` 里的原 id 换成两段（否则第二段永远
 * 不进 / 不出阶段模型）；时程荷载（legacy `spec.loads`）的 `j` 端改锚第二段，
 * 与结点荷载同一口径。其它工况类型没有构件引用。
 */
function splitCaseReferences(
  loadCase: DocumentLoadCase,
  memberId: number,
  newMemberId: number,
): DocumentLoadCase {
  if (loadCase.type === 'staged-construction') {
    let changed = false
    const stages = loadCase.spec.stages.map((stage) => {
      const activates =
        stage.activates === undefined ? undefined : splitStageIdList(stage.activates, memberId, newMemberId)
      const deactivates =
        stage.deactivates === undefined
          ? undefined
          : splitStageIdList(stage.deactivates, memberId, newMemberId)
      if (activates === stage.activates && deactivates === stage.deactivates) return stage
      changed = true
      return {
        ...stage,
        ...(activates === undefined ? {} : { activates }),
        ...(deactivates === undefined ? {} : { deactivates }),
      }
    })
    return changed ? { ...loadCase, spec: { ...loadCase.spec, stages } } : loadCase
  }
  if (loadCase.type === 'time-history') {
    const loads = loadCase.spec.loads
    if (loads === undefined) return loadCase
    let changed = false
    const nextLoads = loads.map((load) => {
      const target = load.target
      if (target === undefined || target.member !== memberId || target.end !== 'j') return load
      changed = true
      return { ...load, target: { ...target, member: newMemberId } }
    })
    return changed ? { ...loadCase, spec: { ...loadCase.spec, loads: nextLoads } } : loadCase
  }
  return loadCase
}

/**
 * 过滤掉与构件控制点重合的孤立结点。
 *
 * @returns 过滤后的数组；**没有变化时返回 `undefined`**，让调用方知道不必改文档
 *   （避免每次新建构件都给文档多造一个"内容相同的新数组"，那会让快照签名抖动）。
 */
function withoutIsolatedNodesAt(
  isolatedNodes: readonly Point3[] | undefined,
  controlPoints: readonly Point3[],
): readonly Point3[] | undefined {
  if (isolatedNodes === undefined || isolatedNodes.length === 0) return undefined
  const keys = new Set(controlPoints.map((point) => nodeKey(point)))
  const kept = isolatedNodes.filter((point) => !keys.has(nodeKey(point)))
  return kept.length === isolatedNodes.length ? undefined : kept
}

/** 删除孤立结点数组里的一个下标（保持其余条目顺序）。 */
function removeIsolatedAtIndex(nodes: readonly Point3[], index: number): readonly Point3[] {
  return nodes.filter((_, candidate) => candidate !== index)
}

/* ─────────────────────── 几何移动（P7.5） ─────────────────────── */

/** 结点坐标守卫：3 个有限数（米）；返回独立副本（调用方不会改到入参数组）。 */
function assertJointCoords(coords: unknown, action: string): Point3 {
  if (!isPoint3(coords)) {
    throw new Error(
      `${action}的坐标必须是 3 个有限数（米，全局坐标），实际 ${describeValue(coords)}；` +
        'NaN / Infinity 会让结点合并键（nodeKey）失真，多个坏坐标会被并成同一个结点。',
    )
  }
  return [coords[0], coords[1], coords[2]]
}

/** 平移量守卫：必须是 3 个有限数。`NaN` / 缺分量会把整张刚度矩阵污染成 NaN。 */
function assertMoveDelta(delta: unknown, action: string): asserts delta is Point3 {
  if (!isPoint3(delta)) {
    throw new Error(
      `${action}的平移量 delta 必须是 3 个有限数（米，全局坐标；例如 [0, 0, 1]），` +
        `实际 ${describeValue(delta)}。NaN / Infinity / 缺分量的增量会让所有坐标一起变成不可用值。`,
    );
  }
}

function isZeroDelta(delta: Point3): boolean {
  return delta[0] === 0 && delta[1] === 0 && delta[2] === 0
}

function translatePoint(point: Point3, delta: Point3): Point3 {
  return [point[0] + delta[0], point[1] + delta[1], point[2] + delta[2]]
}

/** 一个控制点是否落在目标节点的 `nodeKey` 上（与派生合并结点同一容差）。 */
function isAtNodeKey(point: Point3, key: string): boolean {
  return nodeKey(point) === key
}

/**
 * 平移一根构件的几何（`points` / `corners` / `vertices`）。
 *
 * @param matchKey 给定时只平移落在该节点上的控制点（`moveJoint`）；省略 = 全平移
 *   （`translateMembers`）。
 * @returns 新构件、命中个数与是否真的变了。没有命中时返回**原对象**，让上层
 *   能按引用相等判断"这一根没动"，避免给快照造无意义的新数组。
 */
function translateMemberGeometry(
  member: StructMember,
  delta: Point3,
  matchKey?: string,
): { readonly member: StructMember; readonly points: number; readonly changed: boolean } {
  let moved = 0
  const mapList = (list: readonly Point3[]): readonly Point3[] =>
    list.map((point) => {
      if (!isPoint3(point)) return point
      if (matchKey !== undefined && !isAtNodeKey(point, matchKey)) return point
      moved += 1
      return translatePoint(point, delta)
    })

  const nextPoints = Array.isArray(member.points) ? mapList(member.points) : member.points
  const nextCorners = Array.isArray(member.corners) ? mapList(member.corners) : member.corners
  const nextVertices = Array.isArray(member.vertices) ? mapList(member.vertices) : member.vertices
  if (moved === 0) return { member, points: 0, changed: false }

  // `corners` 在契约里是 3 / 4 元组；这里只逐项平移**原有数组**、不增删元素，
  // 因此形状与原来一致，`SurfaceCorners` 的收窄是安全的。
  const corners = nextCorners === member.corners ? {} : { corners: nextCorners as SurfaceCorners }
  return {
    member: {
      ...member,
      // 体块的 `points` 可省略（几何来源是 vertices）：不能把省略写成
      // `points: undefined`，否则快照 / 存盘会多出一个键（与 from(snapshot) 往返不一致）。
      ...(Array.isArray(member.points) ? { points: nextPoints as readonly Point3[] } : {}),
      ...(Array.isArray(member.corners) ? corners : {}),
      ...(Array.isArray(member.vertices) ? { vertices: nextVertices } : {}),
    },
    points: moved,
    changed: true,
  }
}

/**
 * 平移一条 Link / 刚性连接的两端坐标。
 *
 * `matchKey` 给定时只平移命中的那一端；两端都不命中返回 `undefined`
 * （调用方据此保留原对象）。整体平移时省略 `matchKey`，两端都加增量。
 */
function translatePositionPair(
  positions: readonly [Point3, Point3],
  delta: Point3,
  matchKey?: string,
): readonly [Point3, Point3] | undefined {
  if (!Array.isArray(positions) || positions.length !== 2) return undefined
  const first = positions[0]
  const second = positions[1]
  if (!isPoint3(first) || !isPoint3(second)) return undefined
  const firstMoved = matchKey === undefined || isAtNodeKey(first, matchKey)
  const secondMoved = matchKey === undefined || isAtNodeKey(second, matchKey)
  if (!firstMoved && !secondMoved) return undefined
  return [
    firstMoved ? translatePoint(first, delta) : first,
    secondMoved ? translatePoint(second, delta) : second,
  ]
}

/**
 * 文档里**全部节点坐标**（joint = 坐标簇）的去重列表，按首次出现顺序。
 *
 * 顺序刻意按对象类型分组（构件 → Link → 刚性连接 → 孤立节点）：错误消息里
 * 列前几个坐标时，用户先看到的是他刚画过的构件端点，而不是某条连接。
 */
function collectJointCoordinates(document: ProjectDocument): readonly Point3[] {
  const seen = new Set<string>()
  const joints: Point3[] = []
  const add = (point: unknown): void => {
    if (!isPoint3(point)) return
    const key = nodeKey(point)
    if (seen.has(key)) return
    seen.add(key)
    joints.push([point[0], point[1], point[2]])
  }
  for (const member of document.members) {
    if (Array.isArray(member.points)) for (const point of member.points) add(point)
    if (Array.isArray(member.corners)) for (const point of member.corners) add(point)
    if (Array.isArray(member.vertices)) for (const point of member.vertices) add(point)
  }
  for (const link of document.links ?? []) {
    if (Array.isArray(link.positions)) for (const point of link.positions) add(point)
  }
  for (const rigidLink of document.rigidLinks ?? []) {
    if (Array.isArray(rigidLink.positions)) for (const point of rigidLink.positions) add(point)
  }
  for (const point of document.isolatedNodes ?? []) add(point)
  return joints
}

/** 节点不存在时的可操作提示：列出前若干个坐标（不是"出错了"）。 */
function jointHint(document: ProjectDocument, limit = 12): string {
  const joints = collectJointCoordinates(document)
  if (joints.length === 0) {
    return '当前文档里还没有任何节点（joint）：请先画构件或点出节点，再移动它。'
  }
  const shown = joints.slice(0, limit).map((point) => formatPoint(point))
  const rest = joints.length > shown.length ? `…（共 ${joints.length} 个节点）` : ''
  return (
    `可用节点坐标（按 nodeKey 容差匹配，前 ${shown.length} 个）：${shown.join('、')}${rest}。` +
    '请先用 struct.list_joints 查准确坐标，不要猜。'
  )
}

/** 校验问题的稳定签名：用于比较"移动前 / 移动后"是不是**新引入**了问题。 */
function issueSignature(candidate: DocumentIssue): string {
  return `${candidate.code}\u0000${String(candidate.subject ?? '')}\u0000${candidate.message}`
}

/**
 * 移动后的文档是否**新引入**了 error。
 *
 * 只比"新增"而不是"全部 error"：editable 打开的文档本来就可能带着内容层
 * error（缺材料、悬空引用），移动几何不该因为**既有**问题被拒绝——那是修不
 * 动模型的死锁。但移动让某根构件退化成零长度、让面共线这类**本次造成**的
 * error 必须拦下，否则文档会从"能修"变成"更坏"。
 */
function introducedErrors(
  before: ProjectDocument,
  after: ProjectDocument,
): readonly DocumentIssue[] {
  const existing = new Set(
    validateForOpen(before)
      .filter((issue) => issue.severity === 'error')
      .map(issueSignature),
  )
  return validateForOpen(after).filter(
    (issue) => issue.severity === 'error' && !existing.has(issueSignature(issue)),
  )
}

/** 新引入 error → 可操作拒绝消息（说明移动被拒、文档与撤销栈没变）。 */
function geometryMoveRejected(action: string, errors: readonly DocumentIssue[]): Error {
  return new Error(
    `${action}被拒绝：移动后文档会新出现 ${errors.length} 个 error（零长度构件 / 几何退化等），` +
      '已整条回滚，文档与撤销栈都没有变化：\n' +
      errors
        .slice(0, 6)
        .map((issue) => `- ${issue.code}: ${issue.message}`)
        .join('\n') +
      (errors.length > 6 ? `\n…另有 ${errors.length - 6} 项。` : '') +
      '\n请换一个平移量 / 移动其它节点，或先修好相关几何再试。',
  )
}

/** 按 id 查找实体。 */
function findBy<T extends { readonly id: number }>(
  entities: readonly T[],
  id: number,
): T | undefined {
  return entities.find((candidate) => candidate.id === id)
}

/* ─────────────── 三维变换：节点簇语义与矩阵（P7.9） ─────────────── */

/** 引用一个节点簇的对象（构件控制点 / 连接端点 / 孤立锚点）。 */
interface TransformNodeRef {
  readonly kind: 'member' | 'link' | 'rigidLink' | 'isolated'
  /** 构件 / 连接 / 刚性连接的 id；孤立锚点用它在 `isolatedNodes` 里的下标。 */
  readonly ownerId: number
  /** 引用在这次变换里的稳定身份（`m:<id>:points:<i>` 等）。 */
  readonly refKey: string
}

/** 一个节点簇：按 {@link nodeKey} 合并后的坐标 + 引用它的全部对象。 */
interface TransformNodeBucket {
  readonly key: string
  readonly point: Point3
  readonly refs: TransformNodeRef[]
}

function memberRefKey(memberId: number, field: MemberGeometryField, index: number): string {
  return `m:${String(memberId)}:${field}:${String(index)}`
}

function linkRefKey(linkId: number, index: number): string {
  return `l:${String(linkId)}:${String(index)}`
}

function rigidLinkRefKey(rigidLinkId: number, index: number): string {
  return `r:${String(rigidLinkId)}:${String(index)}`
}

function isolatedRefKey(index: number): string {
  return `s:${String(index)}`
}

/**
 * 收集文档里的**全部节点簇**（坐标按 `nodeKey` 去重）与各自的引用对象。
 *
 * 顺序刻意按对象类型分组（构件 → Link → 刚性连接 → 孤立锚点），与
 * {@link collectJointCoordinates} 一致：错误消息里先列用户刚画过的构件端点。
 */
function collectTransformNodeBuckets(document: ProjectDocument): TransformNodeBucket[] {
  const byKey = new Map<string, TransformNodeBucket>()
  const add = (point: unknown, ref: TransformNodeRef): void => {
    if (!isPoint3(point)) return
    const key = nodeKey(point)
    const bucket = byKey.get(key)
    if (bucket === undefined) {
      byKey.set(key, { key, point: [point[0], point[1], point[2]], refs: [ref] })
      return
    }
    bucket.refs.push(ref)
  }
  for (const member of document.members) {
    for (const field of MEMBER_GEOMETRY_FIELDS) {
      const list: unknown = member[field]
      if (!Array.isArray(list)) continue
      for (let index = 0; index < list.length; index += 1) {
        add(list[index], {
          kind: 'member',
          ownerId: member.id,
          refKey: memberRefKey(member.id, field, index),
        })
      }
    }
  }
  for (const link of document.links ?? []) {
    const positions: unknown = link.positions
    if (!Array.isArray(positions)) continue
    for (let index = 0; index < positions.length; index += 1) {
      add(positions[index], { kind: 'link', ownerId: link.id, refKey: linkRefKey(link.id, index) })
    }
  }
  for (const rigidLink of document.rigidLinks ?? []) {
    const positions: unknown = rigidLink.positions
    if (!Array.isArray(positions)) continue
    for (let index = 0; index < positions.length; index += 1) {
      add(positions[index], {
        kind: 'rigidLink',
        ownerId: rigidLink.id,
        refKey: rigidLinkRefKey(rigidLink.id, index),
      })
    }
  }
  const isolated: unknown = document.isolatedNodes
  if (Array.isArray(isolated)) {
    for (let index = 0; index < isolated.length; index += 1) {
      add(isolated[index], { kind: 'isolated', ownerId: index, refKey: isolatedRefKey(index) })
    }
  }
  return [...byKey.values()]
}

/** 把未知值读成坐标数组；任何一项不合法就抛可操作错误。 */
function parseTransformPoints(raw: unknown, field: string): readonly Point3[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      `${field} 必须是非空坐标数组（每项 [x,y,z]，米；按 1e-6 m 容差匹配节点簇），` +
        `实际 ${describeValue(raw)}。`,
    )
  }
  const points: Point3[] = []
  for (const [index, candidate] of raw.entries()) {
    if (!isPoint3(candidate)) {
      throw new Error(
        `${field}[${index}]=${describeValue(candidate)} 不是 3 个有限数（米）；` +
          '请先用 struct.list_joints 查当前文档的节点坐标，不要猜。',
      )
    }
    points.push([candidate[0], candidate[1], candidate[2]])
  }
  return points
}

/** 把未知值读成**非空、不重复的正整数 id** 列表；省略返回 `undefined`。 */
function parseTransformIds(raw: unknown, field: string): readonly number[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      `${field} 必须是非空正整数数组，实际 ${describeValue(raw)}；` +
        '省略该字段表示"不按这一类选择"（空数组不是"什么都不动"）。',
    )
  }
  const ids: number[] = []
  for (const [index, candidate] of raw.entries()) {
    if (typeof candidate !== 'number' || !Number.isInteger(candidate) || candidate <= 0) {
      throw new Error(
        `${field}[${index}]=${describeValue(candidate)} 不是正整数 id；` +
          '请先用 struct.get_document 查真实 id。',
      )
    }
    if (ids.includes(candidate)) {
      throw new Error(`${field}[${index}]=${candidate} 与同一批的另一条重复：同一个对象只能出现一次。`)
    }
    ids.push(candidate)
  }
  return ids
}

/** 把未知值读成节点簇键数组（`nodeKey` 的字符串形式）。 */
function parseTransformJointKeys(raw: unknown): readonly string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      `targets.jointKeys 必须是非空字符串数组（nodeKey），实际 ${describeValue(raw)}；` +
        '一般请改用 targets.points（坐标数组）。',
    )
  }
  const keys: string[] = []
  for (const [index, candidate] of raw.entries()) {
    if (typeof candidate !== 'string' || candidate === '') {
      throw new Error(`targets.jointKeys[${index}]=${describeValue(candidate)} 不是非空字符串。`)
    }
    keys.push(candidate)
  }
  return keys
}

/** 解析后的变换命令（目标已经展开成三类 id 集合 + 显式坐标键）。 */
interface ParsedTransform {
  readonly kind: TransformKind
  readonly mode: TransformMode
  readonly all: boolean
  readonly memberIds: ReadonlySet<number>
  readonly linkIds: ReadonlySet<number>
  readonly rigidLinkIds: ReadonlySet<number>
  readonly explicitKeys: ReadonlySet<string>
  readonly delta: Point3 | undefined
  readonly pivot: Point3 | undefined
  readonly axis: Point3 | undefined
  readonly angle: number | undefined
}

/**
 * 校验并解析一次变换命令（**不**读文档结构，只校验命令自身与 id 存在性）。
 *
 * 错误消息一律说明"改哪个字段、改成什么"，因为服务端 / 工具 / 界面共用这一份
 * 消息：错误里出现"出错了"就没人能改对。
 */
function parseTransformCommand(document: ProjectDocument, command: unknown): ParsedTransform {
  if (!isRecord(command)) {
    throw new Error(
      '变换需要 { kind, targets, … } 对象：kind = translate | rotate；' +
        'targets = { memberIds? , linkIds?, points?, all? }。',
    )
  }
  const kind: unknown = command['kind']
  if (kind !== 'translate' && kind !== 'rotate') {
    throw new Error(
      `kind=${describeValue(kind)} 不受支持；可用值：translate（平移）/ rotate（旋转）。` +
        '原地镜像（mirror）本轮未实现：几何反射会改变截面手性与面角点绕向，' +
        '镜像改由后续的"镜像复制"能力提供（ADR-0047）。',
    )
  }
  const rawMode: unknown = command['mode'] ?? 'auto'
  if (rawMode !== 'auto' && rawMode !== 'linked' && rawMode !== 'detach') {
    throw new Error(
      `mode=${describeValue(rawMode)} 不受支持；可用值：` +
        'auto（按"引用该节点的对象是否全选"自动联动 / 拆开）、' +
        'linked（共享节点的全部引用一起动）、detach（只改选中对象的引用）。',
    )
  }

  const targets: unknown = command['targets']
  if (!isRecord(targets)) {
    throw new Error(
      `targets 必须是对象（实际 ${describeValue(targets)}）：` +
        '{ memberIds?: number[], linkIds?: number[], points?: [x,y,z][], all?: true }。',
    )
  }
  const rawAll: unknown = targets['all']
  if (rawAll !== undefined && typeof rawAll !== 'boolean') {
    throw new Error(`targets.all 必须是布尔值，实际 ${describeValue(rawAll)}。`)
  }
  const all = rawAll === true
  const memberIdList = parseTransformIds(targets['memberIds'], 'targets.memberIds')
  const linkIdList = parseTransformIds(targets['linkIds'], 'targets.linkIds')
  const pointList = parseTransformPoints(targets['points'], 'targets.points')
  const jointKeyList = parseTransformJointKeys(targets['jointKeys'])
  const hasConcrete =
    memberIdList !== undefined ||
    linkIdList !== undefined ||
    pointList !== undefined ||
    jointKeyList !== undefined
  if (all && hasConcrete) {
    throw new Error(
      'targets 同时给了 all: true 与具体目标：这是两种互斥的选择方式，' +
        '请只给一种（整个模型用 all: true；部分对象用 memberIds / linkIds / points）。',
    )
  }
  if (!all && !hasConcrete) {
    throw new Error(
      '没有选中任何对象：targets 需要 memberIds / linkIds / points / jointKeys 之一，' +
        '或 all: true（整个模型）。',
    )
  }

  const memberIds = new Set<number>()
  for (const id of memberIdList ?? []) {
    if (findBy(document.members, id) === undefined) {
      throw new Error(
        `targets.memberIds 里有不存在的构件 ${id}（可能已被删除或编号抄错）；` +
          '请先用 struct.get_document 重新定位构件 id。',
      )
    }
    memberIds.add(id)
  }
  const linkIds = new Set<number>()
  const rigidLinkIds = new Set<number>()
  for (const id of linkIdList ?? []) {
    if (findBy(document.links ?? [], id) !== undefined) {
      linkIds.add(id)
      continue
    }
    if (findBy(document.rigidLinks ?? [], id) !== undefined) {
      rigidLinkIds.add(id)
      continue
    }
    throw new Error(
      `targets.linkIds 里有不存在的连接 / 刚性连接 ${id}；` +
        '连接与刚性连接共用 id 空间，请用 struct.get_document 查真实 id。',
    )
  }
  const explicitKeys = new Set<string>()
  for (const point of pointList ?? []) explicitKeys.add(nodeKey(point))
  for (const key of jointKeyList ?? []) explicitKeys.add(key)

  if (kind === 'translate') {
    const delta: unknown = command['delta']
    if (!isPoint3(delta)) {
      throw new Error(
        `平移需要 delta = [dx, dy, dz]（米，全局坐标；Z 向上），实际 ${describeValue(delta)}。`,
      )
    }
    return {
      kind,
      mode: rawMode,
      all,
      memberIds,
      linkIds,
      rigidLinkIds,
      explicitKeys,
      delta: [delta[0], delta[1], delta[2]],
      pivot: undefined,
      axis: undefined,
      angle: undefined,
    }
  }

  const rawAngle: unknown = command['angle']
  if (typeof rawAngle !== 'number' || !Number.isFinite(rawAngle)) {
    throw new Error(
      `旋转需要 angle（度，右手定则为正；例如绕竖轴 90° 写 90），实际 ${describeValue(rawAngle)}。`,
    )
  }
  const rawAxis: unknown = command['axis']
  if (!isPoint3(rawAxis)) {
    throw new Error(
      `旋转需要 axis = [ax, ay, az]（任意非零向量；例如绕竖轴转写 [0,0,1]），` +
        `实际 ${describeValue(rawAxis)}。`,
    )
  }
  const axisLength = Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2])
  if (!(axisLength > 0)) {
    throw new Error(
      '旋转轴 axis 不能是零向量：没有确定的旋转方向。' +
        '绕全局 X / Y / Z 请分别写 [1,0,0] / [0,1,0] / [0,0,1]。',
    )
  }
  const rawPivot: unknown = command['pivot']
  let pivot: Point3 | undefined
  if (rawPivot !== undefined) {
    if (!isPoint3(rawPivot)) {
      throw new Error(
        `pivot 必须是 3 个有限数（米，全局坐标；例如 [0,0,0]），实际 ${describeValue(rawPivot)}；` +
          '省略 pivot = 选中对象包围盒中心。',
      )
    }
    pivot = [rawPivot[0], rawPivot[1], rawPivot[2]]
  }
  return {
    kind,
    mode: rawMode,
    all,
    memberIds,
    linkIds,
    rigidLinkIds,
    explicitKeys,
    delta: undefined,
    pivot,
    axis: [rawAxis[0], rawAxis[1], rawAxis[2]],
    angle: rawAngle,
  }
}

/** 坐标/向量的仿射变换：`point` 用于坐标，`vector` 用于全局向量（旋转轴偏移）。 */
interface TransformMapper {
  readonly point: (point: Point3) => Point3
  /**
   * 旋转时把**全局向量**（构件端部刚臂偏移 `offsets`）一起转；平移不改变偏移。
   *
   * 为什么偏移要跟着转：端面位置是"节点坐标 + 偏移"，刚性旋转构件时端面必须
   * 跟着构件转，否则旋转后刚臂会指向一个与构件无关的方向。
   */
  readonly vector?: (vector: Point3) => Point3
}

function translationMapper(delta: Point3): TransformMapper {
  return {
    point: (point) => [point[0] + delta[0], point[1] + delta[1], point[2] + delta[2]],
  }
}

/** 恒等映射：复制不带 transform 时用（副本与原件完全重合，但几何是独立数组）。 */
const identityMapper: TransformMapper = { point: (point) => [point[0], point[1], point[2]] }

/**
 * 把 `Math.cos/sin` 在 0 / ±1 附近的结果**吸附到精确值**。
 *
 * 结构里的旋转绝大多数是 90° / 180° 的倍数，而这些角的 cos/sin 数学上就是
 * 0 / ±1；JS 的 `Math.cos(Math.PI / 2)` 是 6.1e-17，代进 Rodrigues 会让
 * `(3,0,4)` 变成 `(1.8e-16,3,4)`——坐标在文档里显示成 `1.8e-16`，用户会以为
 * 几何坏了，导出 / diff 也平白多出一处"改了 1e-16"。
 *
 * 阈值 1e-15 远大于双精度在 0 附近的舍入误差（~1e-17）、远小于任何工程角度
 * 的正弦（0.001° 也有 1.7e-5），因此只吸收"本来应该是 0 / ±1"的数值噪声。
 */
function snapTrig(value: number): number {
  if (Math.abs(value) < 1e-15) return 0
  if (Math.abs(value - 1) < 1e-15) return 1
  if (Math.abs(value + 1) < 1e-15) return -1
  return value
}

/** 绕任意轴旋转（Rodrigues 公式）；`axis` 已经过非零校验，这里归一化。 */
function rotationMapper(pivot: Point3, axis: Point3, angleDegrees: number): TransformMapper {
  const length = Math.hypot(axis[0], axis[1], axis[2])
  const k: Point3 = [axis[0] / length, axis[1] / length, axis[2] / length]
  const radians = (angleDegrees * Math.PI) / 180
  const cos = snapTrig(Math.cos(radians))
  const sin = snapTrig(Math.sin(radians))
  const rotate = (vector: Point3): Point3 => {
    const dot = k[0] * vector[0] + k[1] * vector[1] + k[2] * vector[2]
    const crossX = k[1] * vector[2] - k[2] * vector[1]
    const crossY = k[2] * vector[0] - k[0] * vector[2]
    const crossZ = k[0] * vector[1] - k[1] * vector[0]
    const scale = dot * (1 - cos)
    return [
      vector[0] * cos + crossX * sin + k[0] * scale,
      vector[1] * cos + crossY * sin + k[1] * scale,
      vector[2] * cos + crossZ * sin + k[2] * scale,
    ]
  }
  return {
    point: (point) => {
      const rotated = rotate([
        point[0] - pivot[0],
        point[1] - pivot[1],
        point[2] - pivot[2],
      ])
      return [pivot[0] + rotated[0], pivot[1] + rotated[1], pivot[2] + rotated[2]]
    },
    vector: rotate,
  }
}

/**
 * 关于平面的**反射**映射（P7.11）：R(x) = x − 2·((x − p)·n)·n，n 为单位法向。
 *
 * 反射的行列式是 −1（会翻转手性），所以这个映射**只用于镜像复制**的副本几何；
 * 手性后处理（frame 交换 i/j、surface 反转角点序）在 `copyMember` 里单独做，
 * 不在这里偷偷改点序——映射函数只负责几何，端序 / 角点序属于构件语义。
 *
 * `vector` 给出同一线性部分的反射：端部刚臂偏移是**全局向量**，镜像后要跟着
 * 反射（i 端偏移映到 j 端，见 `copyMember` 里的换端）。
 *
 * 轴对齐平面（X=0 / Y=0 / Z=0）的反射是精确的符号翻转；任意法向由上述公式
 * 给出。`−0` 统一归成 `+0`：数值等价，但 JSON / 快照逐位比较会把它当成两个值。
 */
function reflectionMapper(plane: MirrorPlane, normal: Point3): TransformMapper {
  const reflectVector = (vector: Point3): Point3 => {
    const dot = vector[0] * normal[0] + vector[1] * normal[1] + vector[2] * normal[2]
    const twice = 2 * dot
    return [
      canonicalZero(vector[0] - twice * normal[0]),
      canonicalZero(vector[1] - twice * normal[1]),
      canonicalZero(vector[2] - twice * normal[2]),
    ]
  }
  return {
    point: (point) => {
      const distance =
        (point[0] - plane.point[0]) * normal[0] +
        (point[1] - plane.point[1]) * normal[1] +
        (point[2] - plane.point[2]) * normal[2]
      const twice = 2 * distance
      return [
        canonicalZero(point[0] - twice * normal[0]),
        canonicalZero(point[1] - twice * normal[1]),
        canonicalZero(point[2] - twice * normal[2]),
      ]
    },
    vector: reflectVector,
  }
}

/** 把 `-0` 归成 `+0`（数值等价；避免 JSON / 快照出现伪差异）。 */
function canonicalZero(value: number): number {
  return value === 0 ? 0 : value
}

/** 一组点的包围盒中心；没有点时返回 `undefined`（调用方给出可操作错误）。 */
function boundingBoxCenter(points: readonly Point3[]): Point3 | undefined {
  if (points.length === 0) return undefined
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const point of points) {
    minX = Math.min(minX, point[0])
    minY = Math.min(minY, point[1])
    minZ = Math.min(minZ, point[2])
    maxX = Math.max(maxX, point[0])
    maxY = Math.max(maxY, point[1])
    maxZ = Math.max(maxZ, point[2])
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
}

/** 按 `nodeKey` 去重（合并后两个锚点可能落到同一坐标，文档里只保留一条）。 */
function dedupeNodePoints(points: readonly Point3[]): readonly Point3[] {
  const seen = new Set<string>()
  const out: Point3[] = []
  for (const point of points) {
    const key = nodeKey(point)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(point)
  }
  return out
}

/** 构件的全部控制点是否都在这轮变换里改了坐标（= 整根刚性变换）。 */
function memberRigidlyMoved(
  member: StructMember,
  newPointByRef: ReadonlyMap<string, Point3>,
): boolean {
  let occurrences = 0
  for (const field of MEMBER_GEOMETRY_FIELDS) {
    const list: unknown = member[field]
    if (!Array.isArray(list)) continue
    for (let index = 0; index < list.length; index += 1) {
      occurrences += 1
      if (!newPointByRef.has(memberRefKey(member.id, field, index))) return false
    }
  }
  return occurrences > 0
}

/**
 * 重写一根构件的几何（`points` / `corners` / `vertices`），返回新构件与改写的
 * 控制点引用数；没有任何引用命中时返回 `undefined`（保持原对象，避免给快照造
 * 无意义的新数组）。
 */
function rewriteMemberGeometry(
  member: StructMember,
  newPointByRef: ReadonlyMap<string, Point3>,
  mapVector: ((vector: Point3) => Point3) | undefined,
): { readonly member: StructMember; readonly points: number } | undefined {
  let points = 0
  const rewriteList = (field: MemberGeometryField): readonly Point3[] | undefined => {
    const list: unknown = member[field]
    if (!Array.isArray(list)) return undefined
    let touched = 0
    const next = list.map((point, index) => {
      if (!isPoint3(point)) return point
      const replacement = newPointByRef.get(memberRefKey(member.id, field, index))
      if (replacement === undefined) return point
      touched += 1
      return replacement
    })
    if (touched === 0) return undefined
    points += touched
    return next
  }
  const nextPoints = rewriteList('points')
  const nextCorners = rewriteList('corners')
  const nextVertices = rewriteList('vertices')
  if (points === 0) return undefined

  // 只有整根构件刚性变换时端部刚臂才跟着转：只移动一端（拆开共享节点）时构件
  // 形状已被改变，此时旋转偏移会让端面跑到一个与两端几何无关的位置。
  let nextOffsets = member.offsets
  const currentOffsets = member.offsets
  if (mapVector !== undefined && memberRigidlyMoved(member, newPointByRef)) {
    const i = isPoint3(currentOffsets?.i) ? mapVector(currentOffsets.i) : undefined
    const j = isPoint3(currentOffsets?.j) ? mapVector(currentOffsets.j) : undefined
    if (i !== undefined || j !== undefined) {
      nextOffsets = {
        ...(i === undefined ? {} : { i }),
        ...(j === undefined ? {} : { j }),
      }
    }
  }

  return {
    member: {
      ...member,
      // 与 `translateMemberGeometry` 同一立场：可选的 `points` / `corners` /
      // `vertices` 不能在省略时写成 `undefined`，否则快照往返会多出一个键。
      ...(nextPoints === undefined ? {} : { points: nextPoints }),
      // 上面只逐项替换**原有数组**的元素、不增删，因此形状（3 / 4 个角点）不变，
      // 收窄成 `SurfaceCorners` 是安全的。
      ...(nextCorners === undefined ? {} : { corners: nextCorners as SurfaceCorners }),
      ...(nextVertices === undefined ? {} : { vertices: nextVertices }),
      ...(nextOffsets === undefined || nextOffsets === currentOffsets
        ? {}
        : { offsets: nextOffsets }),
    },
    points,
  }
}

/** 重写一条 Link / 刚性连接的两端坐标；两端都没命中返回 `undefined`。 */
function rewriteTransformPositions(
  positions: unknown,
  refKeyOf: (index: number) => string,
  newPointByRef: ReadonlyMap<string, Point3>,
): readonly [Point3, Point3] | undefined {
  if (!Array.isArray(positions) || positions.length !== 2) return undefined
  const first = positions[0]
  const second = positions[1]
  if (!isPoint3(first) || !isPoint3(second)) return undefined
  const nextFirst = newPointByRef.get(refKeyOf(0)) ?? first
  const nextSecond = newPointByRef.get(refKeyOf(1)) ?? second
  if (nextFirst === first && nextSecond === second) return undefined
  return [
    [nextFirst[0], nextFirst[1], nextFirst[2]],
    [nextSecond[0], nextSecond[1], nextSecond[2]],
  ]
}

/** 一次变换的内部计划：文档、计数、warning 与拒绝清单（不写 store）。 */
interface TransformPlanInternal {
  readonly kind: TransformKind
  readonly counts: TransformCounts
  readonly warnings: readonly string[]
  readonly blocked: readonly DocumentIssue[]
  /** 变换后的文档；`changed: false` 时与输入是同一个对象。 */
  readonly document: ProjectDocument
  readonly changedMemberIds: readonly number[]
  readonly changed: boolean
}

/**
 * 三维变换的**核心计划**：展开节点簇 → 按联动策略决定谁动 → 应用矩阵 →
 * 重写文档 → 预检。
 *
 * 纯函数、不碰 store：`previewTransform`（预览）与 `transformSelection`（写入）
 * 共用这一份判定，界面自己再算一遍"会拆开几个节点"必然与执行结果漂移。
 *
 * ## 节点簇的移动判定（设计文档 §8.2）
 *
 * 每个坐标簇只问两个问题：**谁引用了它**、**这些引用里谁被选中**。
 *  - 显式选中该坐标（`points` / `jointKeys`）→ 全部引用一起动；
 *  - `linked`：任一引用被选中 → 全部引用一起动；
 *  - `auto`：全部引用被选中 → 一起动；只有部分 → 只改选中对象的引用（拆开）；
 *  - `detach`：只改选中对象的引用（未选中的留在原坐标）。
 *
 * **孤立锚点**（`isolatedNodes`）不参与"是否全选"的判定，它跟随所在坐标簇：
 * 它不是分析对象、没有独立的选择语义，留一个旧坐标的锚点在原地只会让人以为
 * 那里还有一个结点。
 */
function planTransform(document: ProjectDocument, command: unknown): TransformPlanInternal {
  const parsed = parseTransformCommand(document, command)
  const buckets = collectTransformNodeBuckets(document)
  const bucketByKey = new Map(buckets.map((bucket) => [bucket.key, bucket]))
  for (const key of parsed.explicitKeys) {
    if (bucketByKey.has(key)) continue
    throw new Error(
      `显式选中的节点（${key}）不存在：按 1e-6 m 容差没有匹配到任何坐标簇。` +
        jointHint(document),
    )
  }

  const isSelected = (ref: TransformNodeRef): boolean => {
    if (parsed.all) return true
    if (ref.kind === 'member') return parsed.memberIds.has(ref.ownerId)
    if (ref.kind === 'link') return parsed.linkIds.has(ref.ownerId)
    if (ref.kind === 'rigidLink') return parsed.rigidLinkIds.has(ref.ownerId)
    // 孤立锚点没有独立选择语义（见 planTransform 的说明）。
    return false
  }

  /** 每个坐标簇：是否整体移动、以及部分移动时真正改坐标的引用。 */
  const bucketAllMove = new Map<string, boolean>()
  const bucketSelectedRefs = new Map<string, readonly TransformNodeRef[]>()
  for (const bucket of buckets) {
    const explicit = parsed.explicitKeys.has(bucket.key)
    const governed = bucket.refs.filter((ref) => ref.kind !== 'isolated')
    const selected = governed.filter(isSelected)
    let allMove = false
    if (explicit) allMove = true
    // 只有孤立锚点的坐标簇：它不是分析对象、没有独立选择语义，只有 `all: true`
    // 或显式选中该坐标才移动（`linked` / `auto` 在这里没有"引用对象"可选）。
    else if (governed.length === 0) allMove = parsed.all
    else if (parsed.mode === 'linked') allMove = selected.length > 0
    else if (parsed.mode === 'auto') allMove = selected.length === governed.length
    // detach：无论选中多少，都只改选中的引用（allMove 保持 false）。
    bucketAllMove.set(bucket.key, allMove)
    bucketSelectedRefs.set(bucket.key, selected)
  }

  const candidates = buckets.filter(
    (bucket) =>
      bucketAllMove.get(bucket.key) === true ||
      (bucketSelectedRefs.get(bucket.key)?.length ?? 0) > 0,
  )
  if (candidates.length === 0 && buckets.length > 0) {
    throw new Error(
      '选中对象没有可用的控制点：它们没有几何（`points` / `corners` / `vertices` 都读不到），' +
        '无法确定要移动哪些节点。请先补好几何，或改用 targets.points 指定节点坐标。',
    )
  }

  let pivot = parsed.pivot
  if (parsed.kind === 'rotate' && pivot === undefined) {
    pivot = boundingBoxCenter(candidates.map((bucket) => bucket.point))
    if (pivot === undefined) {
      throw new Error(
        '选中对象没有可用的节点坐标，算不出包围盒中心作为旋转中心；请显式给 pivot（米）。',
      )
    }
  }
  const mapper: TransformMapper =
    parsed.kind === 'translate'
      ? translationMapper(parsed.delta ?? [0, 0, 0])
      : rotationMapper(pivot ?? [0, 0, 0], parsed.axis ?? [0, 0, 1], parsed.angle ?? 0)

  // 坐标簇按 `nodeKey` 判断"是否真的动了"：容差内的微小移动（镜像面内的点、
  // 旋转轴上的点）不写进文档，避免制造 1e-16 级噪声与假的撤销步。
  const actualMoves: { readonly bucket: TransformNodeBucket; readonly next: Point3 }[] = []
  for (const bucket of candidates) {
    const next = mapper.point(bucket.point)
    if (nodeKey(next) === bucket.key) continue
    actualMoves.push({ bucket, next })
  }
  const movedKeys = new Set(actualMoves.map((move) => move.bucket.key))

  // 变换后仍然存在的旧坐标：没动的簇，以及"部分拆开"时留在原处的旧坐标。
  // 新坐标落在这些坐标上 = 与已有节点重合（1e-6 m 容差），合并到已有精确坐标。
  const occupied = new Map<string, Point3>()
  for (const bucket of buckets) {
    if (!movedKeys.has(bucket.key)) {
      occupied.set(bucket.key, bucket.point)
      continue
    }
    if (bucketAllMove.get(bucket.key) === true) continue
    const governed = bucket.refs.filter((ref) => ref.kind !== 'isolated')
    if (governed.some((ref) => !isSelected(ref))) occupied.set(bucket.key, bucket.point)
  }

  let mergedNodes = 0
  const finalPointByKey = new Map<string, Point3>()
  for (const move of actualMoves) {
    const nextKey = nodeKey(move.next)
    const existing = occupied.get(nextKey)
    if (existing !== undefined) {
      mergedNodes += 1
      finalPointByKey.set(move.bucket.key, existing)
      continue
    }
    finalPointByKey.set(move.bucket.key, move.next)
  }

  // 真正改坐标的引用：整体移动 = 全部引用；部分移动 = 选中引用 + 孤立锚点。
  const movingRefKeys = new Set<string>()
  let splitNodes = 0
  for (const move of actualMoves) {
    const allMove = bucketAllMove.get(move.bucket.key) === true
    if (!allMove) {
      const governed = move.bucket.refs.filter((ref) => ref.kind !== 'isolated')
      if (governed.some((ref) => !isSelected(ref))) splitNodes += 1
      for (const ref of bucketSelectedRefs.get(move.bucket.key) ?? []) {
        movingRefKeys.add(ref.refKey)
      }
    } else {
      for (const ref of move.bucket.refs) movingRefKeys.add(ref.refKey)
    }
    for (const ref of move.bucket.refs) {
      if (ref.kind === 'isolated') movingRefKeys.add(ref.refKey)
    }
  }

  const newPointByRef = new Map<string, Point3>()
  for (const move of actualMoves) {
    const next = finalPointByKey.get(move.bucket.key)
    if (next === undefined) continue
    for (const ref of move.bucket.refs) {
      if (movingRefKeys.has(ref.refKey)) newPointByRef.set(ref.refKey, next)
    }
  }

  // ── 重写构件几何 ──
  const changedMemberIds: number[] = []
  let points = 0
  const nextMembers = document.members.map((member) => {
    const rewritten = rewriteMemberGeometry(member, newPointByRef, mapper.vector)
    if (rewritten === undefined) return member
    changedMemberIds.push(member.id)
    points += rewritten.points
    return rewritten.member
  })

  // ── 重写连接 / 刚性连接端点 ──
  let links = 0
  const nextLinks = (document.links ?? []).map((link) => {
    const positions = rewriteTransformPositions(link.positions, (index) =>
      linkRefKey(link.id, index),
    newPointByRef)
    if (positions === undefined) return link
    links += 1
    return { ...link, positions }
  })
  let rigidLinks = 0
  const nextRigidLinks = (document.rigidLinks ?? []).map((rigidLink) => {
    const positions = rewriteTransformPositions(rigidLink.positions, (index) =>
      rigidLinkRefKey(rigidLink.id, index),
    newPointByRef)
    if (positions === undefined) return rigidLink
    rigidLinks += 1
    return { ...rigidLink, positions }
  })

  // ── 重写孤立锚点（跟随所在坐标簇；合并后去重） ──
  let isolatedNodes = 0
  const isolatedSource = document.isolatedNodes ?? []
  const nextIsolated = isolatedSource.map((point, index) => {
    if (!isPoint3(point)) return point
    const replacement = newPointByRef.get(isolatedRefKey(index))
    if (replacement === undefined) return point
    isolatedNodes += 1
    return replacement
  })

  // ── 重写所有组的节点引用（坐标引用必须跟着坐标走，否则悬空） ──
  let groupRefs = 0
  const rewriteGroup = (group: Group): Group => {
    const refs = validNodeRefsOf(group)
    if (refs.length === 0) return group
    let touched = false
    const next = refs.map((point) => {
      const replacement = finalPointByKey.get(nodeKey(point))
      if (replacement === undefined) return point
      touched = true
      groupRefs += 1
      return replacement
    })
    if (!touched) return group
    return withGroupNodeRefs(group, next)
  }
  const nextGroups = document.groups.map(rewriteGroup)
  const groupsChanged = nextGroups.some((group, index) => group !== document.groups[index])

  const nextDocument: ProjectDocument = {
    ...document,
    ...(changedMemberIds.length === 0 ? {} : { members: nextMembers }),
    ...(links === 0 ? {} : { links: nextLinks }),
    ...(rigidLinks === 0 ? {} : { rigidLinks: nextRigidLinks }),
    ...(isolatedNodes === 0 ? {} : { isolatedNodes: dedupeNodePoints(nextIsolated) }),
    ...(groupsChanged ? { groups: nextGroups } : {}),
  }

  const counts: TransformCounts = {
    joints: actualMoves.length,
    members: changedMemberIds.length,
    points,
    links,
    rigidLinks,
    isolatedNodes,
    groupRefs,
    splitNodes,
    mergedNodes,
  }
  const changed = counts.joints > 0
  const warnings: string[] = []
  if (!changed) {
    warnings.push(
      buckets.length === 0
        ? '当前文档里还没有任何节点（joint）：请先画构件或点出节点，再变换。'
        : parsed.kind === 'translate'
          ? '平移后没有节点改变坐标（平移量为 0）：没有对象移动，不占撤销步。'
          : `旋转 ${String(parsed.angle ?? 0)}° 没有改变任何节点坐标` +
              '（角度为 0，或选中对象都落在旋转轴上）：没有对象移动，不占撤销步。',
    )
  }
  if (mergedNodes > 0) {
    warnings.push(
      `变换后有 ${String(mergedNodes)} 个节点与已有节点重合，已按 1e-6 m 容差合并到已有坐标。`,
    )
  }
  if (splitNodes > 0) {
    warnings.push(
      `有 ${String(splitNodes)} 个共享节点被拆开：未选中的对象留在原坐标，` +
        '选中的对象移到新坐标（撤销一步可整体回退）。',
    )
  }
  return {
    kind: parsed.kind,
    counts,
    warnings,
    blocked: changed ? introducedErrors(document, nextDocument) : [],
    document: changed ? nextDocument : document,
    changedMemberIds,
    changed,
  }
}

/**
 * 预览一次三维变换：**不写文档、不占撤销步、不发事件**。
 *
 * 与 `transformSelection` 共用 {@link planTransform}：UI 的"移动 N 构件；拆开 M
 * 处共享节点；与 K 个节点合并"必须与真正执行同源，否则预览与实际结果迟早分叉。
 *
 * @throws 参数非法 / 目标不存在 / 选中对象没有可用几何时抛出（与执行同一条消息）。
 */
export function previewTransform(document: ProjectDocument, command: unknown): TransformPreview {
  const plan = planTransform(document, command)
  return { counts: plan.counts, warnings: plan.warnings, blocked: plan.blocked }
}

/** 变换被拒绝的可操作消息（说明整条回滚、列出新出现的 error）。 */
function transformRejected(action: string, errors: readonly DocumentIssue[]): Error {
  return new Error(
    `${action}被拒绝：变换后文档会新出现 ${String(errors.length)} 个 error` +
      '（零长度构件 / 几何退化等），已整条回滚，文档与撤销栈都没有变化：\n' +
      errors
        .slice(0, 6)
        .map((issue) => `- ${issue.code}: ${issue.message}`)
        .join('\n') +
      (errors.length > 6 ? `\n…另有 ${String(errors.length - 6)} 项。` : '') +
      '\n请换一个位移 / 旋转角 / 选择集，或先修好相关几何再试。',
  )
}

/**
 * 变换命令的中文标签（store 撤销栈与演示历史的**同一份**文案）。
 *
 * 口径与 {@link TransformCounts} 对齐：构件数为 0（只动了连接 / 锚点）时按
 * 节点数说，避免出现"移动 0 个构件"这种看不懂的标签。
 */
export function transformCommandLabel(kind: TransformKind, counts: TransformCounts): string {
  const action = kind === 'rotate' ? '旋转' : '移动'
  const subject =
    counts.members > 0
      ? `${String(counts.members)} 个构件`
      : `${String(counts.joints)} 个节点`
  const split = counts.splitNodes > 0 ? `（拆开 ${String(counts.splitNodes)} 节点）` : ''
  return `${action} ${subject}${split}`
}

/* ─────────────────────── 复制 / 阵列（P7.10） ─────────────────────── */

/**
 * `cloneSelection` 的目标选择（P7.10）。
 *
 * 复制**只接受显式 id**，没有 `all`：复制整个模型是"把模型翻一倍"，
 * 没有对应用户动作，也看不出复制出来的副本要放哪；一次复制必须有明确的目标
 * 集合。`memberIds` / `linkIds` 至少给一个非空数组（空数组不是"什么都不复制"
 * 而是调用方写错了，与 `TransformTargets` 同一口径）。
 *
 * `linkIds` 只接受 `DocumentLink`：刚性连接是 MPC（多结点约束），复制它需要
 * 同时决定从属 / 主结点集合，不在本轮的"连接复制"范围内——传刚性连接 id 会
 * 显式失败并说明，而不是悄悄跳过。
 */
export interface CloneTargets {
  /** 要复制的构件 id；省略 = 不按构件复制。 */
  readonly memberIds?: readonly number[]
  /** 要复制的连接 id（`DocumentLink.id`）；省略 = 不复制连接。 */
  readonly linkIds?: readonly number[]
}

/**
 * 复制时一次性施加在**副本**上的刚体变换（平移 / 旋转）。
 *
 * 与 `transformSelection` 共用同一套矩阵语义（长度米、角度度、轴内部归一化、
 * `pivot` 省略 = 副本源几何的包围盒中心）。**不做反射**：镜像会翻转手性
 * （frame 交换 i/j、面角点反向），是本轮明确不做的事（P7.11 镜像复制）。
 *
 * 变换只作用于副本；原件（源）几何逐位不变——这是"复制"与"原地变换"的分界。
 */
export interface CloneTransform {
  readonly kind: TransformKind
  /** `translate` 的平移量（米，全局坐标）。 */
  readonly delta?: Point3
  /** 旋转中心（米）；省略 = 源几何包围盒中心。 */
  readonly pivot?: Point3
  /** 旋转轴（任意非零向量，内部归一化）；`rotate` 必填。 */
  readonly axis?: Point3
  /** 旋转角（度，右手定则为正）；`rotate` 必填。 */
  readonly angle?: number
}

/**
 * 复制的附属对象策略。
 *
 * 三个开关的缺省值是设计文档 §12.1 的裁决，不是随手取的：
 *  - `copySupports` / `copyLoads` 缺省 **true**：支座与荷载锚在构件端上，
 *    "复制一根带支座的柱"却得到一个没有支座的新柱，用户几乎是必然要手动补；
 *  - `addToGroups` 缺省 **false**：编组是用户显式定义的集合（ADR-0035），
 *    复制几何不等于"我也想把副本算进这个组"，默认加入会让"编组 = 我选的这些"
 *    悄悄失效。
 */
export interface CloneOptions {
  /** 复制锚在副本构件端的支座（默认 true）。 */
  readonly copySupports?: boolean
  /** 把引用副本构件的荷载条目复制到**同一荷载样式**（默认 true）。 */
  readonly copyLoads?: boolean
  /** 副本加入原构件 / 连接所在的编组（默认 false）。 */
  readonly addToGroups?: boolean
}

/**
 * 一次复制 / 阵列的**分类计数**（口径写死在类型旁边，理由同
 * {@link GeometryMoveCounts}：同一个"复制了 N 个"不能在工具、服务端与界面之间
 * 各说各话）。
 *
 *  - `members` / `links` / `supports` / `loads`：**新建**的实体条数；
 *  - `groups`：新增的"副本 — 编组"成员关系数（`addToGroups` 时按每根构件 /
 *    每条连接原有的 `groupIds` 逐条计数，不是编组个数）；
 *  - `mergedNodes`：副本节点坐标与**复制前**文档已有节点坐标重合（1e-6 m 容差）
 *    的**不同坐标数**。重合不是错误（求解本就会把同坐标合并成同一结点），
 *    但必须报出来——"复制了 1 m 却忘了填偏移"会得到一堆完全重合的构件；
 *  - `skipped`：`skippedLinks` / `skippedSupports` / `skippedLoads` 之和，
 *    即**候选但无法安全复制**的条目（不静默丢弃，见各分支说明）。
 */
export interface CloneCounts {
  readonly members: number
  readonly links: number
  readonly supports: number
  readonly loads: number
  readonly groups: number
  readonly mergedNodes: number
  readonly skipped: number
  readonly skippedLinks: number
  readonly skippedSupports: number
  readonly skippedLoads: number
}

/** 只读字段的可变副本（计划过程中累加计数用；对外仍是只读视图）。 */
type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** {@link CloneCounts} 的全零值。 */
export function emptyCloneCounts(): CloneCounts {
  return {
    members: 0,
    links: 0,
    supports: 0,
    loads: 0,
    groups: 0,
    mergedNodes: 0,
    skipped: 0,
    skippedLinks: 0,
    skippedSupports: 0,
    skippedLoads: 0,
  }
}

/** 一次成功的复制：分类计数 + 需要用户知道的 warning（不阻断写入）。 */
/**
 * {@link StructModelStore.splitMember} 的结果。
 *
 * `memberId` 仍是**原 id**（保留 i..split 段），`newMemberId` 是新发号的
 * split..j 段；`point` 是打断点（米，全局坐标），`ratio` 是传入的比例 `at`。
 * 调用方（跨内集中力）用 `point` 在该坐标施加结点荷载——点由 store 算出，
 * 界面上显示的预览坐标与真实写入值因此不会差一个舍入。
 */
export interface SplitMemberResult {
  /** 原构件 id（保留 i..split 段）。 */
  readonly memberId: number
  /** 新建构件 id（split..j 段）。 */
  readonly newMemberId: number
  /** 打断点坐标（米，全局坐标）。 */
  readonly point: Point3
  /** 打断比例 `at`（0–1，i→j）。 */
  readonly ratio: number
}

export interface CloneResult {
  readonly counts: CloneCounts
  readonly warnings: readonly string[]
}

/**
 * 复制的**预览**结果（不写文档、不占撤销步、不发事件）。
 *
 * `blocked` 与执行同源（都来自 `introducedErrors`）：空数组 = 可以应用。
 */
export interface ClonePreview {
  readonly counts: CloneCounts
  readonly warnings: readonly string[]
  readonly blocked: readonly DocumentIssue[]
}

/** `cloneSelection` 的命令参数。 */
export interface CloneCommand {
  readonly targets: CloneTargets
  readonly transform?: CloneTransform
  readonly options?: CloneOptions
}

/** 阵列的种类：线性（方向 + 间距） / 圆形（中心 + 轴 + 总角度）。 */
export type ArrayKind = 'linear' | 'circular'

/**
 * 阵列一次最多生成的**副本份数**（不含原件）。
 *
 * 200 是防误操作的上限而不是性能上限：线性阵列每份都完整复制构件及其支座 /
 * 荷载，200 份 × 若干构件已经是一个需要显式确认的规模；再大请分几次做，
 * 让用户看得见每一步。超限**显式拒绝**（不截断），截断会让"我填了 500"
 * 悄悄变成 200 份。
 */
export const MAX_ARRAY_COPIES = 200

/**
 * `arraySelection` 的命令参数（P7.10）。
 *
 * ## `count` 不含原件（已定口径）
 *
 * `count` = **生成的副本份数**，原件不计入。于是：
 *
 *  - 线性阵列 `count = 3` → 原件 1 份 + 副本 3 份（位于 `spacing × 1,2,3`）；
 *  - 圆形阵列 `count = 4` → 原件 1 份 + 副本 4 份（位于 `totalAngle × 1/4,
 *    2/4, 3/4, 4/4`）。
 *
 * ## 圆形阵列的角度口径
 *
 * **角度步长 = `totalAngle / count`**：总角度从**原件位置**开始、到**最后一个
 * 副本**结束（含首尾），等分成 `count` 段。因此 `totalAngle = 360, count = 3`
 * 得到 0° / 120° / 240° 三份副本（正好绕一圈且不与原件重合）；`totalAngle = 90,
 * count = 3` 得到 30° / 60° / 90°。选择 `/count` 而不是 `/(count-1)` 的理由：
 * "总角度"描述的是排布覆盖的扇区，原件占扇区起点，`/(count-1)` 会让最后一份
 * 副本与原件在 360° 时**重合**，也把"原件也在角度范围内"这件事表达错了。
 */
export interface ArrayCommand {
  /** 要阵列的构件 id（非空、正整数、不重复）。 */
  readonly memberIds: readonly number[]
  /** 可选：一起阵列的连接 id（两端都在每份副本几何内才复制）。 */
  readonly linkIds?: readonly number[]
  readonly kind: ArrayKind
  /** 线性阵列的方向（任意非零向量，内部归一化）。 */
  readonly direction?: Point3
  /** 线性阵列的间距（米；可为负 = 反方向）。 */
  readonly spacing?: number
  /** 圆形阵列的中心（米）。 */
  readonly center?: Point3
  /** 圆形阵列的轴（任意非零向量，内部归一化）。 */
  readonly axis?: Point3
  /** 圆形阵列的总角度（度；步长 = totalAngle / count）。 */
  readonly totalAngle?: number
  /** 生成的副本份数（**不含原件**；1–{@link MAX_ARRAY_COPIES}）。 */
  readonly count?: number
  readonly options?: CloneOptions
}

/** 阵列的计数：复制计数 + 生成的副本份数。 */
export interface ArrayCounts extends CloneCounts {
  /** 实际生成的副本份数（= `count`，每份包含选中的全部构件）。 */
  readonly copies: number
}

/** 一次成功的阵列。 */
export interface ArrayResult {
  readonly counts: ArrayCounts
  readonly warnings: readonly string[]
}

/** 阵列的预览（不写文档）。 */
export interface ArrayPreview {
  readonly counts: ArrayCounts
  readonly warnings: readonly string[]
  readonly blocked: readonly DocumentIssue[]
}

/* ─────────────────────── 镜像复制（P7.11） ─────────────────────── */

/**
 * 镜像平面（P7.11）：过 `point`、法向 `normal`。
 *
 * `normal` 是任意非零向量，内部归一化；平面是 `{ x | (x − point)·n = 0 }`。
 * 快捷平面：X=0 → point [0,0,0] / normal [1,0,0]，Y=0 / Z=0 同理。
 *
 * **镜像只作为复制方式**：反射只作用在**副本**上，原件逐位不动（设计文档 §10）。
 * 不做原地镜像——原地反射要同时改几何与手性，失败会破坏原模型。
 */
export interface MirrorPlane {
  /** 平面上一点（米，全局坐标）。 */
  readonly point: Point3
  /** 平面法向（任意非零向量，内部归一化）。 */
  readonly normal: Point3
}

/**
 * 镜像复制的命令参数（P7.11）：`targets` / `options` 与
 * {@link CloneCommand} **同一份语义**（目标集合 + 支座 / 荷载 / 编组开关），
 * 只把"一次性刚体变换"换成"反射平面"。
 */
export interface MirrorCommand {
  readonly targets: CloneTargets
  readonly plane: MirrorPlane
  readonly options?: CloneOptions
}

/**
 * 镜像复制的计数：复制计数 + 手性 warning 数。
 *
 * `asymmetricMembers` = 镜像副本中截面**不是双对称**（槽钢 / 角钢 / T 形 / Z 形 /
 * 多边形 / 组合截面 / 不等翼缘 H 型 / 无法判定的截面）的构件数。这些截面的
 * 镜像形状无法用"引用原截面"表达——副本仍是原截面（未镜像），所以给 warning
 * （不静默假装镜像正确），建议为副本新建镜像截面定义。
 *
 * 其余计数口径与 {@link CloneCounts} **完全一致**（新建条数 / skipped 等）。
 */
export interface MirrorCounts extends CloneCounts {
  readonly asymmetricMembers: number
}

/** 一次成功的镜像复制。 */
export interface MirrorResult {
  readonly counts: MirrorCounts
  readonly warnings: readonly string[]
}

/** 镜像复制的预览（不写文档、不占撤销步）。 */
export interface MirrorPreview {
  readonly counts: MirrorCounts
  readonly warnings: readonly string[]
  readonly blocked: readonly DocumentIssue[]
}

/** 复制 / 阵列里已经解析完成的选项（缺省值已展开）。 */
interface ResolvedCopyOptions {
  readonly copySupports: boolean
  readonly copyLoads: boolean
  readonly addToGroups: boolean
}

/** 解析完成的目标集合（保持文档顺序，id 分配因此可预测）。 */
interface CopySources {
  readonly members: readonly StructMember[]
  readonly links: readonly DocumentLink[]
  readonly options: ResolvedCopyOptions
}

/** 一次复制计划的内部结果（不写 store）。 */
interface CopyPlanInternal {
  readonly counts: CloneCounts
  readonly warnings: readonly string[]
  readonly blocked: readonly DocumentIssue[]
  readonly document: ProjectDocument
  readonly createdMemberIds: readonly number[]
  readonly changed: boolean
}

/** 一次镜像复制计划的内部结果（计数多一项手性 warning 数）。 */
interface MirrorPlanInternal extends Omit<CopyPlanInternal, 'counts'> {
  readonly counts: MirrorCounts
}

/**
 * `planCopy` 的手性后处理（P7.11）。
 *
 * - `rigid`：复制 / 阵列——刚体变换（行列式 +1），几何与手性原样保留；
 * - `mirror`：镜像复制——先按平面反射几何，再**只对副本**做手性后处理
 *   （frame 交换 i/j、surface 反转角点序、solid 在计划前就拒绝）。
 *
 * 两个字段刻意分开：`plane` 保留用户输入（错误消息回显），`normal` 是
 * 解析后的单位法向（反射矩阵 R = I − 2·n·nᵀ 直接用）。
 */
type CopyChirality =
  | { readonly kind: 'rigid' }
  | { readonly kind: 'mirror'; readonly plane: MirrorPlane; readonly normal: Point3 }

/** 镜像后"原件端 → 副本端"的映射；缺项 = 该端在副本上找不到对应端点（跳过）。 */
type MirrorEndMap = ReadonlyMap<MemberEnd, MemberEnd>


/** id 列表的通用解析：非空、正整数、不重复（消息带字段名与用法）。 */
function parseEntityIdList(
  value: unknown,
  field: string,
  noun: string,
  hint: string,
): readonly number[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new Error(
      `${field} 必须是${noun} id 的数组（正整数），实际 ${describeValue(value)}；` +
        '单条也请写成数组，例如 [3]。',
    )
  }
  if (value.length === 0) {
    throw new Error(
      `${field} 是空数组：空数组不会复制任何对象，不是"什么都不做"的意思。` +
        `请给出至少一个${noun} id，或省略该字段。${hint}`,
    )
  }
  const ids: number[] = []
  for (const [index, candidate] of value.entries()) {
    if (typeof candidate !== 'number' || !Number.isInteger(candidate) || candidate <= 0) {
      throw new Error(
        `${field}[${String(index)}]=${describeValue(candidate)} 不是正整数${noun} id；` +
          '请用文档里的真实编号。' +
          hint,
      )
    }
    if (ids.includes(candidate)) {
      throw new Error(
        `${field}[${String(index)}]=${String(candidate)} 与同一批的另一条重复：` +
          `一次复制里同一个${noun}只能出现一次。`,
      )
    }
    ids.push(candidate)
  }
  return ids
}

/** 构件 id 的可用值提示（错误消息里给出"去哪查、现在有哪些"）。 */
function cloneMemberIdHint(document: ProjectDocument): string {
  const shown = document.members.slice(0, 10).map((member) => `#${String(member.id)}`)
  const rest = document.members.length > shown.length ? ' …' : ''
  return shown.length === 0
    ? '当前文档还没有构件：请先画构件再复制。'
    : `当前构件 id：${shown.join('、')}${rest}（用 struct.get_document 查完整清单）。`
}

/** 连接 id 的可用值提示。 */
function cloneLinkIdHint(document: ProjectDocument): string {
  const links = document.links ?? []
  const shown = links.slice(0, 10).map((link) => `#${String(link.id)}`)
  const rest = links.length > shown.length ? ' …' : ''
  return shown.length === 0
    ? '当前文档还没有连接（Link）：只有 DocumentLink 能被复制。'
    : `当前连接 id：${shown.join('、')}${rest}（用 struct.get_document 查完整清单）。`
}

/** 解析复制选项（缺省值见 {@link CloneOptions}）。 */
function parseCloneOptions(raw: unknown): ResolvedCopyOptions {
  if (raw === undefined) return { copySupports: true, copyLoads: true, addToGroups: false }
  if (!isRecord(raw)) {
    throw new Error(
      '复制选项 options 必须是对象 { copySupports?, copyLoads?, addToGroups? }，' +
        `实际 ${describeValue(raw)}；不复制附属对象就显式写 false。`,
    )
  }
  const booleanOf = (key: string, fallback: boolean): boolean => {
    const value: unknown = raw[key]
    if (value === undefined) return fallback
    if (typeof value !== 'boolean') {
      throw new Error(
        `options.${key} 必须是布尔值 true / false，实际 ${describeValue(value)}；` +
          '字符串 "true" 不会被当成开关。',
      )
    }
    return value
  }
  return {
    copySupports: booleanOf('copySupports', true),
    copyLoads: booleanOf('copyLoads', true),
    addToGroups: booleanOf('addToGroups', false),
  }
}

/** 解析目标集合；错误一次给出可操作原因（未知 id / 空的 id 数组 / 刚性连接）。 */
function resolveCopySources(
  document: ProjectDocument,
  rawTargets: unknown,
  rawOptions: unknown,
  action = '复制',
): CopySources {
  if (!isRecord(rawTargets)) {
    throw new Error(
      `${action}需要 targets = { memberIds?, linkIds? }（至少给一个非空数组），` +
        `实际 ${describeValue(rawTargets)}。`,
    )
  }
  const memberIds = parseEntityIdList(
    rawTargets['memberIds'],
    'targets.memberIds',
    '构件',
    cloneMemberIdHint(document),
  )
  const linkIds = parseEntityIdList(
    rawTargets['linkIds'],
    'targets.linkIds',
    '连接',
    cloneLinkIdHint(document),
  )
  if (memberIds === undefined && linkIds === undefined) {
    throw new Error(
      `${action}需要至少一个目标：targets.memberIds 或 targets.linkIds 至少要给一个非空数组。` +
        '空选择不产生副本，也不该占用一个撤销步。',
    )
  }

  const selectedMembers = new Set(memberIds ?? [])
  const members = document.members.filter((member) => selectedMembers.has(member.id))
  const missingMembers = [...selectedMembers].filter(
    (id) => members.every((member) => member.id !== id),
  )
  if (missingMembers.length > 0) {
    throw new Error(
      `${action}被拒绝：targets.memberIds 里有不存在的构件 ${missingMembers.join('、')}。` +
        '构件可能已被删除、或编号抄错；' +
        cloneMemberIdHint(document),
    )
  }

  const selectedLinks = new Set(linkIds ?? [])
  const links: DocumentLink[] = []
  for (const id of selectedLinks) {
    const link = (document.links ?? []).find((candidate) => candidate.id === id)
    if (link !== undefined) {
      links.push(link)
      continue
    }
    const rigid = (document.rigidLinks ?? []).find((candidate) => candidate.id === id)
    if (rigid !== undefined) {
      throw new Error(
        `连接 #${String(id)} 是**刚性连接**（MPC），本轮${action}只支持半刚性 Link。` +
          '刚性连接复制要同时决定主从结点集合，不在 P7.10 / P7.11 范围；' +
          '请从 targets.linkIds 里去掉它（其余 Link 仍可复制），或先只复制构件。',
      )
    }
    throw new Error(
      `${action}被拒绝：targets.linkIds 里有不存在的连接 ${String(id)}。` +
      cloneLinkIdHint(document),
    )
  }

  return {
    members,
    links,
    options: parseCloneOptions(rawOptions),
  }
}

/** 解析复制变换（与 `transformSelection` 同一套矩阵语义，但不做反射）。 */
function parseCloneTransform(raw: unknown): CloneTransform | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw)) {
    throw new Error(
      'transform 必须是对象 { kind:"translate", delta } 或 ' +
        `{ kind:"rotate", pivot?, axis, angle }，实际 ${describeValue(raw)}；` +
        '不施加变换请省略 transform（副本与原件完全重合）。',
    )
  }
  const kind: unknown = raw['kind']
  if (kind === 'translate') {
    const rawDelta: unknown = raw['delta']
    if (!isPoint3(rawDelta)) {
      throw new Error(
        `平移复制需要 transform.delta = [dx, dy, dz]（米，全局坐标），` +
          `实际 ${describeValue(rawDelta)}。`,
      )
    }
    return { kind, delta: [rawDelta[0], rawDelta[1], rawDelta[2]] }
  }
  if (kind === 'rotate') {
    const rawAngle: unknown = raw['angle']
    if (typeof rawAngle !== 'number' || !Number.isFinite(rawAngle)) {
      throw new Error(
        `旋转复制需要 transform.angle（度，右手定则为正），实际 ${describeValue(rawAngle)}。`,
      )
    }
    const rawAxis: unknown = raw['axis']
    if (!isPoint3(rawAxis)) {
      throw new Error(
        `旋转复制需要 transform.axis = [ax, ay, az]（任意非零向量；绕竖轴写 [0,0,1]），` +
          `实际 ${describeValue(rawAxis)}。`,
      )
    }
    if (!(Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2]) > 0)) {
      throw new Error(
        '旋转轴 axis 不能是零向量：没有确定的旋转方向。' +
          '绕全局 X / Y / Z 请分别写 [1,0,0] / [0,1,0] / [0,0,1]。',
      )
    }
    const rawPivot: unknown = raw['pivot']
    let pivot: Point3 | undefined
    if (rawPivot !== undefined) {
      if (!isPoint3(rawPivot)) {
        throw new Error(
          `pivot 必须是 3 个有限数（米，全局坐标），实际 ${describeValue(rawPivot)}；` +
            '省略 pivot = 源几何包围盒中心。',
        )
      }
      pivot = [rawPivot[0], rawPivot[1], rawPivot[2]]
    }
    return {
      kind,
      axis: [rawAxis[0], rawAxis[1], rawAxis[2]],
      angle: rawAngle,
      ...(pivot === undefined ? {} : { pivot }),
    }
  }
  throw new Error(
    `transform.kind=${describeValue(kind)} 不受支持；可用的复制变换只有 ` +
      'translate（平移）/ rotate（旋转）。**镜像复制**会翻转手性（frame 交换 i/j、' +
      '面角点反向），是后续任务（P7.11），本轮不做。',
  )
}

/**
 * 复制名称：`B1-副本` / 阵列第 k 份 `B1-副本k`，重名时继续加序号。
 *
 * 名称只是显示与溯源（不参与计算），但**两份同名构件**在模型树里无法区分，
 * 所以复制时主动避让：先试 `基础名-副本`，被占用就 `副本2`、`副本3`…
 * 无名的构件保持无名（不硬造一个名字）。
 */
function copyMemberName(
  base: string | undefined,
  takenNames: Set<string>,
  copyNumber: number | undefined,
): string | undefined {
  if (typeof base !== 'string' || base === '') return undefined
  const stem = copyNumber === undefined ? '副本' : `副本${String(copyNumber)}`
  let candidate = `${base}-${stem}`
  let serial = 2
  while (takenNames.has(candidate)) {
    candidate = `${base}-${stem}${String(serial)}`
    serial += 1
  }
  takenNames.add(candidate)
  return candidate
}

/** 文档里已有的全部节点坐标键（合并计数用；只读一次）。 */
function collectDocumentPointKeys(document: ProjectDocument): Set<string> {
  const keys = new Set<string>()
  const add = (point: unknown): void => {
    if (isPoint3(point)) keys.add(nodeKey(point))
  }
  for (const member of document.members) {
    for (const field of MEMBER_GEOMETRY_FIELDS) {
      const list: unknown = member[field]
      if (!Array.isArray(list)) continue
      for (const point of list) add(point)
    }
  }
  for (const link of document.links ?? []) {
    for (const point of link.positions ?? []) add(point)
  }
  for (const rigidLink of document.rigidLinks ?? []) {
    for (const point of rigidLink.positions ?? []) add(point)
  }
  for (const point of document.isolatedNodes ?? []) add(point)
  return keys
}

/**
 * 复制一根构件：换 id / 换名字 / 变换几何，其余字段（kind、截面、材料、beta、
 * 偏移、释放、细分、面行为、变截面、塑性铰、origin …）**原样保留**。
 *
 * 用 `...member` 而不是手抄字段清单：手抄清单每加一个构件字段就漏一次，
 * 而漏掉的字段会让副本"看起来对、算出来不同"。几何与名字是唯一需要重写的东西。
 *
 * ## 镜像复制的手性后处理（`mirror: true`，P7.11）
 *
 * 反射映射本身会翻转手性（行列式 −1）。只对**副本**做后处理：
 *
 *  - `frame`：交换 i/j（`points` 反序）——副本的 i 端是原件 j 端的镜像；
 *    `releases` / `offsets` / `plasticHinge` 跟着换端，`taper` 的桩号反序
 *    （`at' = 1 − at`，保持沿杆长的物理截面分布不变）；`beta` **保持不变**
 *    （截面相对杆件的安装角不被镜像；非对称截面的镜像形状无法用引用表达，
 *    由 warning 显式提示，不静默假装正确）；
 *  - `surface`：反转角点顺序，并以**原 `points[0]` 的镜像**为起点，使
 *    `points = [corners[0], corners[2]]` 的锚点口径继续成立（四角面的两个对角
 *    锚点位置不变；三角面的 j 端锚点无法保持，由端映射跳过相关支座 / 荷载）；
 *  - `solid`：**不进入这里**——镜像计划在分配 id 前就显式拒绝（Jacobian 变负）。
 *
 * 端部刚臂偏移是**全局向量**：镜像时先反射向量，再按换端规则把 i/j 对调
 * （原件 j 端的端面在副本里落到 i 端）。
 */
function copyMember(
  member: StructMember,
  id: number,
  mapper: TransformMapper,
  addToGroups: boolean,
  name: string | undefined,
  mirror = false,
): StructMember {
  const {
    groupIds,
    name: _originalName,
    points,
    corners,
    vertices,
    offsets,
    id: _originalId,
    ...rest
  } = member
  void _originalName
  void _originalId
  const nextPoints = points.map((point) => (isPoint3(point) ? mapper.point(point) : point))
  const nextCorners =
    Array.isArray(corners) && corners.length > 0
      // 断言安全：只逐项替换原有角点、不增删，因此 3 / 4 个角点的形状不变
      // （与 `rewriteMemberGeometry` 同一立场）。
      ? (corners.map((point) => (isPoint3(point) ? mapper.point(point) : point)) as unknown as SurfaceCorners)
      : undefined
  const nextVertices =
    Array.isArray(vertices) && vertices.length > 0
      ? vertices.map((point) => (isPoint3(point) ? mapper.point(point) : point))
      : undefined
  // 端部刚臂是**全局向量**（见 DocumentMember.offsets）：整体刚性复制时跟着旋转，
  // 平移不改变向量。只旋转整根构件才做这一步（复制永远是整根，所以直接跟随）。
  const mapVector = mapper.vector
  const nextOffsets =
    offsets === undefined || mapVector === undefined
      ? offsets
      : {
          ...(isPoint3(offsets.i) ? { i: mapVector(offsets.i) } : {}),
          ...(isPoint3(offsets.j) ? { j: mapVector(offsets.j) } : {}),
        }
  if (mirror) {
    return copyMirroredMember(member, id, nextPoints, nextCorners, nextVertices, nextOffsets, addToGroups, name)
  }
  return {
    ...rest,
    id,
    ...(name === undefined ? {} : { name }),
    points: nextPoints,
    ...(nextCorners === undefined ? {} : { corners: nextCorners }),
    ...(nextVertices === undefined ? {} : { vertices: nextVertices }),
    ...(nextOffsets === undefined ? {} : { offsets: nextOffsets }),
    ...(addToGroups && Array.isArray(groupIds) && groupIds.length > 0
      ? { groupIds: [...groupIds] }
      : {}),
  }
}

/**
 * 镜像副本的手性后处理（`copyMember` 的 `mirror` 分支拆出来，避免把"几何映射"
 * 与"端序 / 角点序语义"混在同一个函数里）。
 *
 * 前提：`planMirror` 已校验构件种类与几何（frame 恰好两个端点、surface 的
 * corners 是 3 / 4 个有限坐标），所以这里不再重复容错。
 */
function copyMirroredMember(
  member: StructMember,
  id: number,
  mappedPoints: readonly Point3[],
  mappedCorners: SurfaceCorners | undefined,
  mappedVertices: readonly Point3[] | undefined,
  reflectedOffsets: DocumentMember['offsets'],
  addToGroups: boolean,
  name: string | undefined,
): StructMember {
  const { groupIds, ...rest } = member
  const groups =
    addToGroups && Array.isArray(groupIds) && groupIds.length > 0
      ? { groupIds: [...groupIds] }
      : {}
  if (member.kind === 'frame') {
    // 交换 i/j：副本的 i 端 = 原件 j 端的镜像。`points` 契约是恰好两个端点，
    // 多/少都已经是文档 error（planMirror 直接拒绝，不会走到这里）。
    const first = mappedPoints[0]
    const second = mappedPoints[1]
    if (first === undefined || second === undefined) {
      throw new Error(
        `镜像复制内部不一致：构件 #${String(member.id)} 的 points 不是两个端点；` +
          '请报告这个缺陷（计划阶段本应已拒绝）。',
      )
    }
    // 偏移：先反射向量，再把 i/j 换端（原件 j 端 → 副本 i 端）。
    const swappedOffsets = swapEnds(reflectedOffsets)
    const swappedReleases = swapEnds(member.releases)
    const swappedHinge = swapEnds(member.plasticHinge)
    const mirroredTaper = mirrorTaper(member.taper)
    return {
      ...rest,
      id,
      ...(name === undefined ? {} : { name }),
      points: [second, first],
      ...(mappedCorners === undefined ? {} : { corners: mappedCorners }),
      ...(mappedVertices === undefined ? {} : { vertices: mappedVertices }),
      ...(swappedOffsets === undefined ? {} : { offsets: swappedOffsets }),
      ...(swappedReleases === undefined ? {} : { releases: swappedReleases }),
      ...(swappedHinge === undefined ? {} : { plasticHinge: swappedHinge }),
      ...(mirroredTaper === undefined ? {} : { taper: mirroredTaper }),
      ...groups,
    }
  }
  if (member.kind === 'surface') {
    if (mappedCorners === undefined) {
      throw new Error(
        `镜像复制内部不一致：面构件 #${String(member.id)} 没有可反转的角点；` +
          '请报告这个缺陷（计划阶段本应已拒绝）。',
      )
    }
    // 反转角点序，并以原 points[0] 的镜像为起点：
    //   [m0, m1, m2, m3] → [m0, m3, m2, m1]（三角面 [m0, m2, m1]）。
    // 这样 corners[0] 仍是 points[0]、corners[2] 仍是 points[last]，四角面的
    // 两个对角锚点位置不变（支座 / 节点荷载的 i/j 语义继续成立）。
    const mapped: readonly Point3[] = mappedCorners
    const reversedRing = [mapped[0], ...mapped.slice(1).reverse()]
    const ringFirst = reversedRing[0]
    const ringThird = reversedRing[2]
    if (ringFirst === undefined || ringThird === undefined) {
      throw new Error(
        `镜像复制内部不一致：面构件 #${String(member.id)} 反转角点后不足 3 个点；` +
          '请报告这个缺陷（计划阶段本应已拒绝）。',
      )
    }
    // 断言安全：输入是 3 / 4 个角点，`[m0, ...rest.reverse()]` 不增删元素。
    const nextCorners = reversedRing as unknown as SurfaceCorners
    return {
      ...rest,
      id,
      ...(name === undefined ? {} : { name }),
      // 面的端点锚点口径：points[0] = corners[0]、points[last] = corners[2]。
      points: [ringFirst, ringThird],
      corners: nextCorners,
      ...(mappedVertices === undefined ? {} : { vertices: mappedVertices }),
      ...(reflectedOffsets === undefined ? {} : { offsets: reflectedOffsets }),
      ...groups,
    }
  }
  throw new Error(
    `镜像复制不支持构件 #${String(member.id)} 的种类 ${JSON.stringify(member.kind)}：` +
      '只支持框架（frame）与面（surface），体块（solid）会翻转 Jacobian，v1 显式拒绝。',
  )
}

/** 面构件的角点（3 / 4 个有限坐标）；畸形时给出可操作错误。 */
function surfaceCornersOf(member: StructMember): readonly Point3[] {
  const raw: unknown = member.corners
  if (!Array.isArray(raw) || (raw.length !== 3 && raw.length !== 4) || !raw.every(isPoint3)) {
    throw new Error(
      `镜像复制被拒绝：面构件 #${String(member.id)} 的 corners 必须是 3 或 4 个角点` +
        '（每个 3 个有限数值，米），镜像需要知道角点顺序才能反转它；' +
        `实际 ${describeValue(raw)}。请先修好该构件的角点，或把它从镜像目标里去掉。`,
    )
  }
  return raw
}

/** 交换 `{ i, j }` 记录的两端（释放 / 偏移 / 塑性铰共用；两端都可省略）。 */
function swapEnds<T>(
  value: { readonly i?: T; readonly j?: T } | undefined,
): { readonly i?: T; readonly j?: T } | undefined {
  if (value === undefined) return undefined
  const swapped: { i?: T; j?: T } = {}
  if (value.j !== undefined) swapped.i = value.j
  if (value.i !== undefined) swapped.j = value.i
  return swapped
}

/**
 * 镜像后变截面桩号反序：`at' = 1 − at`，截面列表同步反序。
 *
 * 交换 i/j 等于把参数轴反向；不反序的话"根部 600、端部 400"的梁镜像后会在
 * **同一物理端**变成 400——副本看起来正常、实际截面分布整个反了。
 */
function mirrorTaper(taper: MemberTaper | undefined): MemberTaper | undefined {
  if (taper === undefined) return undefined
  if (!Array.isArray(taper.stations)) return taper
  const stations = [...taper.stations].reverse().map((station) => ({
    ...station,
    at: canonicalZero(1 - station.at),
  }))
  return { ...taper, stations }
}


/** 复制一条连接：换 id，两端坐标换成副本几何里的对应点。 */
function copyLink(
  link: DocumentLink,
  id: number,
  positions: readonly [Point3, Point3],
  addToGroups: boolean,
): DocumentLink {
  const { groupIds, id: _originalId, positions: _positions, ...rest } = link
  void _positions
  void _originalId
  return {
    ...rest,
    id,
    positions,
    ...(addToGroups && Array.isArray(groupIds) && groupIds.length > 0
      ? { groupIds: [...groupIds] }
      : {}),
  }
}

/** 复制一个支座：换 id、目标构件改成副本 id；`end` 缺省时原样保留（clone 路径）。 */
function copySupport(
  support: Support,
  id: number,
  memberId: number,
  end?: MemberEnd,
): Support {
  const { id: _originalId, target, ...rest } = support
  void _originalId
  return {
    ...rest,
    id,
    target: { ...target, member: memberId, ...(end === undefined ? {} : { end }) },
  }
}

/**
 * 镜像副本的"原件端 → 副本端"映射（P7.11）。
 *
 * 框架交换 i/j，所以原 i → 副本 j、原 j → 副本 i（用锚点坐标核对，不靠猜）；
 * 四角面反转角点后两个对角锚点位置不变（原 i → i、原 j → j）；三角面反转后
 * 原 j 端锚点不再是副本端点 → **不映射**（相关支座 / 端部荷载跳过并计数）。
 *
 * 用 `nodeKey`（1e-6 m）比较而不是 `===`：反射是同一份算式、结果逐位相同，
 * 但容差比较让"几乎重合"的畸形输入也能落到同一个物理端点上，与派生合并结点
 * 同一口径。
 */
function mirrorEndMapFor(
  source: StructMember,
  copy: StructMember,
  mapper: TransformMapper,
): MirrorEndMap {
  const map = new Map<MemberEnd, MemberEnd>()
  const copyAnchors = anchorEndsOf(copy)
  if (copyAnchors === undefined) return map
  for (const end of MEMBER_ENDS) {
    const anchor = memberAnchorPoint(source, end)
    if (anchor === undefined) continue
    const mapped = mapper.point(anchor)
    const mappedKey = nodeKey(mapped)
    if (nodeKey(copyAnchors[0]) === mappedKey) map.set(end, 'i')
    else if (nodeKey(copyAnchors[1]) === mappedKey) map.set(end, 'j')
  }
  return map
}

/** 构件首末锚点（3 个有限数）；解析不出来返回 `undefined`。 */
function anchorEndsOf(member: StructMember): readonly [Point3, Point3] | undefined {
  const anchors = memberAnchorPoints(member)
  if (anchors === undefined || anchors.length < 2) return undefined
  const first = anchors[0]
  const last = anchors[anchors.length - 1]
  if (!isPoint3(first) || !isPoint3(last)) return undefined
  return [first, last]
}


/**
 * 构造一次复制计划（**纯函数**）：展开目标 → 逐份副本分配 id 与几何 →
 * 复制支座 / 荷载 / 连接 → 拼新文档 → 预检新引入的 error。
 *
 * `transforms` 是每份副本的刚体变换（clone 给 1 个；阵列按方向 / 角度生成 N 个）。
 * 一条计划 = 一条撤销命令；任何一份的变换非法或新引入文档 error 都让整条计划被拒。
 *
 * `chirality` 决定几何映射的性质：`rigid`（克隆 / 阵列，行列式 +1）或
 * `mirror`（P7.11 镜像复制，反射行列式 −1，只对副本做手性后处理）。镜像只
 * **替换映射函数 + 换端**，不复制一套 clone 逻辑——两条路径共用同一份 id 分配、
 * 附属对象与预检。
 *
 * ## 为什么不逐份调用 clone
 *
 * 逐份调用会为每份各压一个撤销步（撤销一次只退一份）、各做一次文档校验与依赖
 * 重建；阵列 200 份会把一次用户动作变成 200 步历史。这里一次扫描源集合、
 * 一次拼文档、一次预检——"一条命令 / 一步撤销"是硬约束。
 */
function planCopy(
  document: ProjectDocument,
  sources: CopySources,
  transforms: readonly (CloneTransform | undefined)[],
  copies: number,
  chirality: CopyChirality = { kind: 'rigid' },
): CopyPlanInternal {
  const mirror = chirality.kind === 'mirror' ? chirality : undefined
  // 计数在计划过程中累加；对外返回的 `CloneCounts` 是只读视图。
  const counts: Mutable<CloneCounts> = { ...emptyCloneCounts() }
  const warnings: string[] = []
  const createdMemberIds: number[] = []
  const existingPointKeys = collectDocumentPointKeys(document)
  const mergedPointKeys = new Set<string>()
  const takenNames = new Set<string>()
  for (const member of document.members) {
    if (typeof member.name === 'string' && member.name !== '') takenNames.add(member.name)
  }

  const nextMembers: StructMember[] = [...document.members]
  const nextLinks: DocumentLink[] = [...(document.links ?? [])]
  const nextSupports: Support[] = [...document.supports]
  const nextPatterns = document.patterns.map((pattern) => ({
    ...pattern,
    loads: [...pattern.loads] as Load[],
  }))
  /** 每份副本：源构件 id → 副本构件 id；源坐标键 → 副本坐标；镜像时的端映射。 */
  interface CopyInstance {
    readonly memberIdBySource: ReadonlyMap<number, number>
    readonly pointByKey: ReadonlyMap<string, Point3>
    /** 镜像复制才有：源构件 id → 端映射（frame 交换 i/j；三角面 j 端可能缺失）。 */
    readonly endMapBySource?: ReadonlyMap<number, MirrorEndMap>
  }
  const instances: CopyInstance[] = []
  // 镜像换端造成的跳过单独计数：通用 skipped 文案说"锚点不在副本集合内"，
  // 对"镜像后端点锚点不再存在"是错的，需要一句更准确的说明。
  let mirrorSkippedSupports = 0
  let mirrorSkippedLoads = 0
  let cursor = document.nextId
  const allocate = (): number => {
    if (!Number.isInteger(cursor) || cursor < 1) {
      throw new Error(
        `文档的 id 计数器非法（nextId=${String(cursor)}）：继续分配只会制造重复编号，` +
          '请先修复文档的 nextId（应为正整数且大于现有全部实体 id）。',
      )
    }
    const allocation = allocateEntityId({ nextId: cursor })
    cursor = allocation.nextId
    return allocation.id
  }

  for (const [instanceIndex, transform] of transforms.entries()) {
    // clone 的副本序号从 1 起；阵列的副本序号按份数递增（1..count）。
    const copyNumber = copies === 1 ? undefined : instanceIndex + 1
    const mapper: TransformMapper =
      mirror !== undefined
        ? reflectionMapper(mirror.plane, mirror.normal)
        : transform === undefined
          ? identityMapper
          : transform.kind === 'translate'
            ? translationMapper(transform.delta ?? [0, 0, 0])
            : rotationMapper(
                transform.pivot ?? boundingBoxCenter(copySourcePoints(sources)) ?? [0, 0, 0],
                transform.axis ?? [0, 0, 1],
                transform.angle ?? 0,
              )
    const memberIdBySource = new Map<number, number>()
    const pointByKey = new Map<string, Point3>()
    const endMapBySource = mirror === undefined ? undefined : new Map<number, MirrorEndMap>()
    for (const member of sources.members) {
      const id = allocate()
      memberIdBySource.set(member.id, id)
      const name = copyMemberName(member.name, takenNames, copyNumber)
      const copied = copyMember(
        member,
        id,
        mapper,
        sources.options.addToGroups,
        name,
        mirror !== undefined,
      )
      nextMembers.push(copied)
      createdMemberIds.push(id)
      counts.members += 1
      if (endMapBySource !== undefined) {
        endMapBySource.set(member.id, mirrorEndMapFor(member, copied, mapper))
      }
      if (sources.options.addToGroups && Array.isArray(member.groupIds)) {
        counts.groups += member.groupIds.length
      }
      // 记录源坐标 → 副本坐标（连接两端 / 端点锚点都按同一份映射重定位）；
      // 同时统计"副本坐标与复制前已有节点重合"的不同坐标数。
      for (const field of MEMBER_GEOMETRY_FIELDS) {
        const list: unknown = member[field]
        if (!Array.isArray(list)) continue
        for (const point of list) {
          if (!isPoint3(point)) continue
          const sourceKey = nodeKey(point)
          const mapped = mapper.point(point)
          pointByKey.set(sourceKey, mapped)
          const mappedKey = nodeKey(mapped)
          if (existingPointKeys.has(mappedKey)) mergedPointKeys.add(mappedKey)
        }
      }
    }
    instances.push({ memberIdBySource, pointByKey, ...(endMapBySource === undefined ? {} : { endMapBySource }) })
  }

  // ── 连接：两端都落在该份副本的几何里才复制；单端 → 跳过并计数 ──
  for (const instance of instances) {
    for (const link of sources.links) {
      const positions = link.positions
      if (!Array.isArray(positions) || positions.length !== 2) {
        throw new Error(
          `连接 #${String(link.id)} 的端点几何无法解析（positions 必须是两个坐标），` +
            '复制它需要知道两端落在哪里。请先修好该连接（或从选择中移除）再复制。',
        )
      }
      const first = positions[0]
      const second = positions[1]
      if (!isPoint3(first) || !isPoint3(second)) {
        throw new Error(
          `连接 #${String(link.id)} 的端点几何无法解析（positions 里不是 3 个有限数），` +
            '复制它需要知道两端落在哪里。请先修好该连接（或从选择中移除）再复制。',
        )
      }
      const nextFirst = instance.pointByKey.get(nodeKey(first))
      const nextSecond = instance.pointByKey.get(nodeKey(second))
      if (nextFirst === undefined || nextSecond === undefined) {
        counts.skippedLinks += 1
        continue
      }
      const id = allocate()
      nextLinks.push(copyLink(link, id, [nextFirst, nextSecond], sources.options.addToGroups))
      counts.links += 1
      if (sources.options.addToGroups && Array.isArray(link.groupIds)) {
        counts.groups += link.groupIds.length
      }
    }
  }

  // ── 支座：只复制锚在副本构件上的；锚点解析不出来时跳过并计数 ──
  if (sources.options.copySupports) {
    for (const instance of instances) {
      for (const support of document.supports) {
        // 运行时防御：`SupportTarget` 类型上只有 member-end，但文档来自磁盘 /
        // 外部导入，畸形 target 不能在这里抛 TypeError。
        const rawTarget: unknown = support.target
        if (!isRecord(rawTarget)) continue
        const targetMember = rawTarget['member']
        if (typeof targetMember !== 'number') continue
        const newMemberId = instance.memberIdBySource.get(targetMember)
        if (newMemberId === undefined) continue
        const sourceMember = sources.members.find((member) => member.id === targetMember)
        if (sourceMember === undefined || memberAnchorPoint(sourceMember, rawTarget['end']) === undefined) {
          counts.skippedSupports += 1
          continue
        }
        if (mirror !== undefined) {
          // 镜像换端：原地 i 端在副本里可能变成 j 端；映射不出来（三角面 j 端）
          // 就跳过并计数，不把支座钉到另一个物理端点上。
          const rawEnd = rawTarget['end']
          const endMap = instance.endMapBySource?.get(targetMember)
          const mappedEnd =
            endMap === undefined || (rawEnd !== 'i' && rawEnd !== 'j')
              ? undefined
              : endMap.get(rawEnd)
          if (mappedEnd === undefined) {
            counts.skippedSupports += 1
            mirrorSkippedSupports += 1
            continue
          }
          nextSupports.push(copySupport(support, allocate(), newMemberId, mappedEnd))
          counts.supports += 1
          continue
        }
        nextSupports.push(copySupport(support, allocate(), newMemberId))
        counts.supports += 1
      }
    }
  }

  // ── 荷载：引用副本构件的条目复制到同一荷载样式；pattern 引用不变 ──
  if (sources.options.copyLoads) {
    for (const instance of instances) {
      for (const [patternIndex, pattern] of document.patterns.entries()) {
        const target = nextPatterns[patternIndex]
        if (target === undefined) continue
        for (const load of pattern.loads) {
          const newMemberId = instance.memberIdBySource.get(load.member)
          if (newMemberId === undefined) continue
          // 节点 / 强制位移荷载锚在**构件端**：端部语义由 end 决定，member 换新 id
          // 就够；畸形 end 的条目仍原样复制（文档校验会报错），不在这里猜。
          if (mirror !== undefined && (load.kind === 'nodal' || load.kind === 'displacement')) {
            const endMap = instance.endMapBySource?.get(load.member)
            const mappedEnd = endMap?.get(load.end)
            if (mappedEnd === undefined) {
              counts.skippedLoads += 1
              mirrorSkippedLoads += 1
              continue
            }
            target.loads.push({ ...load, member: newMemberId, end: mappedEnd })
            counts.loads += 1
            continue
          }
          target.loads.push({ ...load, member: newMemberId })
          counts.loads += 1
        }
      }
    }
  }

  counts.mergedNodes = mergedPointKeys.size
  counts.skipped = counts.skippedLinks + counts.skippedSupports + counts.skippedLoads

  const nextDocument: ProjectDocument = {
    ...document,
    nextId: cursor,
    ...(counts.members === 0 ? {} : { members: nextMembers }),
    ...(counts.links === 0 ? {} : { links: nextLinks }),
    ...(counts.supports === 0 ? {} : { supports: nextSupports }),
    ...(counts.loads === 0 ? {} : { patterns: nextPatterns }),
  }
  const changed = counts.members + counts.links > 0
  if (!changed) {
    warnings.push(
      counts.skipped > 0
        ? `没有生成任何副本：${String(counts.skipped)} 个候选条目都因为端点 / 锚点不在副本集合内被跳过。`
        : '没有生成任何副本：目标集合里没有可复制的对象。',
    )
  }
  if (counts.mergedNodes > 0) {
    warnings.push(
      `复制后有 ${String(counts.mergedNodes)} 个副本节点与已有节点重合（1e-6 m 容差内会合并成同一结点）：` +
        (mirror === undefined
          ? '若本意是挪开，请填写非零偏移 / 间距。'
          : '镜像平面上的构件与原件重合——两份几何叠在一起。'),
    )
  }
  if (counts.skipped > 0) {
    const parts: string[] = []
    if (counts.skippedLinks > 0) parts.push(`${String(counts.skippedLinks)} 条连接（只有一端在副本几何内）`)
    const unresolvedSupports = counts.skippedSupports - mirrorSkippedSupports
    const unresolvedLoads = counts.skippedLoads - mirrorSkippedLoads
    if (unresolvedSupports > 0) parts.push(`${String(unresolvedSupports)} 个支座（锚点无法解析）`)
    if (unresolvedLoads > 0) parts.push(`${String(unresolvedLoads)} 条荷载（锚点无法解析）`)
    if (parts.length > 0) {
      warnings.push(`已跳过${parts.join('、')}：这些条目的锚点不在副本集合内，不会复制到副本上。`)
    }
  }
  if (mirrorSkippedSupports + mirrorSkippedLoads > 0) {
    warnings.push(
      `镜像换端后有 ${String(mirrorSkippedSupports)} 个支座、` +
        `${String(mirrorSkippedLoads)} 条锚在构件端的荷载被跳过：` +
        '它们在副本构件上找不到对应端点（多见于三角面——反转角点序后原 j 端不再是端点）。' +
        '请在副本上重新布置这些支座 / 荷载。',
    )
  }
  if (transforms.length > 0 && transforms.every((transform) => transform !== undefined && isZeroCloneTransform(transform))) {
    warnings.push('副本与原件完全重合（变换量为 0）：两份几何叠在一起，求解会把同坐标合并成同一结点。')
  }

  return {
    counts,
    warnings,
    blocked: changed ? introducedErrors(document, nextDocument) : [],
    document: changed ? nextDocument : document,
    createdMemberIds,
    changed,
  }
}


/** 复制变换是否为零增量（平移 delta 全 0，或旋转角 0）。 */
function isZeroCloneTransform(transform: CloneTransform): boolean {
  if (transform.kind === 'rotate') return transform.angle === 0
  const delta = transform.delta
  return delta === undefined || (delta[0] === 0 && delta[1] === 0 && delta[2] === 0)
}

/** 源构件的全部控制点（旋转 pivot 缺省时算包围盒中心用）。 */
function copySourcePoints(sources: CopySources): readonly Point3[] {
  const points: Point3[] = []
  for (const member of sources.members) {
    for (const field of MEMBER_GEOMETRY_FIELDS) {
      const list: unknown = member[field]
      if (!Array.isArray(list)) continue
      for (const point of list) {
        if (isPoint3(point)) points.push(point)
      }
    }
  }
  for (const link of sources.links) {
    const positions = link.positions
    if (!Array.isArray(positions)) continue
    for (const point of positions) {
      if (isPoint3(point)) points.push(point)
    }
  }
  return points
}

/** 构件端（i = 第一个锚点、j = 最后一个锚点）；解析不出来返回 `undefined`。 */
function memberAnchorPoint(member: StructMember, end: unknown): Point3 | undefined {
  if (end !== 'i' && end !== 'j') return undefined
  const anchors = memberAnchorPoints(member)
  if (anchors === undefined) return undefined
  return end === 'i' ? anchors[0] : anchors[anchors.length - 1]
}

/** 复制命令的撤销标签（只数构件；没有构件时退成连接条数）。 */
export function cloneCommandLabel(counts: CloneCounts): string {
  if (counts.members > 0) return `复制 ${String(counts.members)} 个构件`
  if (counts.links > 0) return `复制 ${String(counts.links)} 条连接`
  return '复制'
}

/** 阵列命令的撤销标签（副本份数 = count，不含原件）。 */
export function arrayCommandLabel(kind: ArrayKind, counts: ArrayCounts): string {
  const action = kind === 'circular' ? '圆形阵列' : '线性阵列'
  return `${action} ${String(counts.copies)} 个副本`
}

/** 复制被拒绝的可操作消息（整条回滚、列出新出现的 error）。 */
function copyRejected(action: string, errors: readonly DocumentIssue[]): Error {
  return new Error(
    `${action}被拒绝：复制后文档会新出现 ${String(errors.length)} 个 error` +
      '（零长度构件 / 端点几何退化 / 引用悬空等），已整条回滚，文档与撤销栈都没有变化：\n' +
      errors
        .slice(0, 6)
        .map((issue) => `- ${issue.code}: ${issue.message}`)
        .join('\n') +
      (errors.length > 6 ? `\n…另有 ${String(errors.length - 6)} 项。` : '') +
      '\n请换一个偏移 / 目标集合，或先修好源构件的几何再试。',
  )
}

/** 解析并计划一次复制（纯函数，预览与执行共用）。 */
function planClone(document: ProjectDocument, command: unknown): CopyPlanInternal {
  if (!isRecord(command)) {
    throw new Error(
      '复制需要 { targets: { memberIds?, linkIds? }, transform?, options? } 对象，' +
        `实际 ${describeValue(command)}。`,
    )
  }
  const sources = resolveCopySources(document, command['targets'], command['options'])
  const transform = parseCloneTransform(command['transform'])
  return planCopy(document, sources, [transform], 1)
}

/**
 * 解析并计划一次阵列（纯函数，预览与执行共用）。
 *
 * 阵列 = 同一组源对象、N 份不同刚体变换的复制，**一条命令 / 一步撤销**：
 * 线性沿 `direction` 每份再走 `spacing`；圆形绕 `center`/`axis` 每份转
 * `totalAngle / count`（角度口径见 {@link ArrayCommand}）。
 */
function planArray(document: ProjectDocument, command: unknown): CopyPlanInternal & {
  readonly copies: number
} {
  if (!isRecord(command)) {
    throw new Error(
      '阵列需要 { memberIds, kind:"linear"|"circular", … } 对象，' +
        `实际 ${describeValue(command)}。`,
    )
  }
  const memberIds = parseEntityIdList(
    command['memberIds'],
    'memberIds',
    '构件',
    cloneMemberIdHint(document),
  )
  if (memberIds === undefined) {
    throw new Error(
      '阵列需要 memberIds：要阵列哪些构件必须显式给出（非空正整数数组）。' +
        cloneMemberIdHint(document),
    )
  }
  const sources = resolveCopySources(
    document,
    { memberIds, ...(command['linkIds'] === undefined ? {} : { linkIds: command['linkIds'] }) },
    command['options'],
  )
  const kind: unknown = command['kind']
  if (kind !== 'linear' && kind !== 'circular') {
    throw new Error(
      `阵列种类 kind=${describeValue(kind)} 不被支持；可用值：linear（线性阵列）/ ` +
        'circular（圆形阵列）。"沿路径 / 曲线"的阵列本轮不做。',
    )
  }
  const rawCount: unknown = command['count']
  if (typeof rawCount !== 'number' || !Number.isInteger(rawCount) || rawCount < 1) {
    throw new Error(
      `阵列需要 count = 副本份数（正整数，**不含原件**），实际 ${describeValue(rawCount)}；` +
        '例如线性阵列 3 份副本 + 原件 1 份，请填 count: 3。',
    )
  }
  if (rawCount > MAX_ARRAY_COPIES) {
    throw new Error(
      `阵列副本份数 count=${String(rawCount)} 超过上限 ${String(MAX_ARRAY_COPIES)}：` +
        '一次生成这么多副本既难核对也难撤销。请分批生成（每次 ≤ ' +
        `${String(MAX_ARRAY_COPIES)}），或改用更少的份数。`,
    )
  }

  const transforms: CloneTransform[] = []
  if (kind === 'linear') {
    const rawDirection: unknown = command['direction']
    if (!isPoint3(rawDirection)) {
      throw new Error(
        `线性阵列需要 direction = [dx, dy, dz]（方向向量，例如 [1,0,0]），` +
          `实际 ${describeValue(rawDirection)}。`,
      )
    }
    const length = Math.hypot(rawDirection[0], rawDirection[1], rawDirection[2])
    if (!(length > 0)) {
      throw new Error(
        '线性阵列的 direction 不能是零向量：没有确定的阵列方向。' +
          '沿 X / Y / Z 请分别写 [1,0,0] / [0,1,0] / [0,0,1]。',
      )
    }
    const unit: Point3 = [
      rawDirection[0] / length,
      rawDirection[1] / length,
      rawDirection[2] / length,
    ]
    const rawSpacing: unknown = command['spacing']
    if (typeof rawSpacing !== 'number' || !Number.isFinite(rawSpacing)) {
      throw new Error(
        `线性阵列需要 spacing（间距，米），实际 ${describeValue(rawSpacing)}。`,
      )
    }
    if (rawSpacing === 0) {
      throw new Error(
        '线性阵列的 spacing 不能是 0：所有副本会与原件完全重合，等于复制了 N 份同一位置。' +
          '要精确叠一份请用「复制」并给零偏移（会提示重合）。',
      )
    }
    for (let index = 1; index <= rawCount; index += 1) {
      const step = rawSpacing * index
      transforms.push({
        kind: 'translate',
        delta: [unit[0] * step, unit[1] * step, unit[2] * step],
      })
    }
  } else {
    const rawCenter: unknown = command['center']
    if (!isPoint3(rawCenter)) {
      throw new Error(
        `圆形阵列需要 center = [x, y, z]（旋转中心，米），实际 ${describeValue(rawCenter)}。`,
      )
    }
    const rawAxis: unknown = command['axis']
    if (!isPoint3(rawAxis)) {
      throw new Error(
        `圆形阵列需要 axis = [ax, ay, az]（旋转轴，任意非零向量；绕竖轴写 [0,0,1]），` +
          `实际 ${describeValue(rawAxis)}。`,
      )
    }
    if (!(Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2]) > 0)) {
      throw new Error('圆形阵列的 axis 不能是零向量：没有确定的旋转轴。')
    }
    const rawTotalAngle: unknown = command['totalAngle']
    if (typeof rawTotalAngle !== 'number' || !Number.isFinite(rawTotalAngle)) {
      throw new Error(
        `圆形阵列需要 totalAngle（总角度，度），实际 ${describeValue(rawTotalAngle)}。`,
      )
    }
    if (rawTotalAngle === 0) {
      throw new Error(
        '圆形阵列的 totalAngle 不能是 0：所有副本会与原件完全重合，等于复制了 N 份同一位置。',
      )
    }
    // 角度步长 = totalAngle / count：总角度从原件位置（0°）到最后一个副本。
    const stepAngle = rawTotalAngle / rawCount
    for (let index = 1; index <= rawCount; index += 1) {
      transforms.push({
        kind: 'rotate',
        pivot: [rawCenter[0], rawCenter[1], rawCenter[2]],
        axis: [rawAxis[0], rawAxis[1], rawAxis[2]],
        angle: stepAngle * index,
      })
    }
  }
  const plan = planCopy(document, sources, transforms, rawCount)
  return { ...plan, copies: rawCount }
}

/**
 * 预览一次复制：**不写文档、不占撤销步、不发事件**。
 *
 * 与 `cloneSelection` 共用 {@link planClone}：对话框的"将新建 N 构件、M 支座、
 * K 荷载条目"必须与真正执行同源。
 *
 * @throws 参数非法 / 目标不存在 / 变换非法时抛出（与执行同一条消息）。
 */
export function previewClone(document: ProjectDocument, command: unknown): ClonePreview {
  const plan = planClone(document, command)
  return { counts: plan.counts, warnings: plan.warnings, blocked: plan.blocked }
}

/** 预览一次阵列（不写文档、不占撤销步）；与执行共用 {@link planArray}。 */
export function previewArray(document: ProjectDocument, command: unknown): ArrayPreview {
  const plan = planArray(document, command)
  return {
    counts: { ...plan.counts, copies: plan.copies },
    warnings: plan.warnings,
    blocked: plan.blocked,
  }
}

/* ─────────────────── 镜像复制（P7.11）：反射 + 手性后处理 ─────────────────── */

/**
 * 镜像复制下"引用的原截面就是正确镜像"的内置形状（**双对称**）。
 *
 * 只列确定双对称的：矩形 / 圆 / 圆环 / 箱形。`h` 单独判定（不等翼缘 `bb`/`tb`
 * 时它是单轴对称，不能算）。其余形状（tee / channel / angle / zed / polygon /
 * composite）以及不认识的形状一律按"不是双对称"处理并给 warning。
 */
const MIRROR_DOUBLY_SYMMETRIC_SHAPES: ReadonlySet<string> = new Set([
  'rect',
  'circle',
  'ring',
  'box',
])

/** 读一个有限数参数；缺省 / 非有限返回 `undefined`（不拿 NaN 参与判断）。 */
function finiteParam(params: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = params[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 一个框架截面**能否直接用原截面表达镜像副本**；不能时返回一句可读原因。
 *
 * 判定标准是**双对称**（沿两条截面主轴都对称）：这样的截面在镜像后与原件
 * 形状相同（只差截面内的 180° 旋转），引用原截面就是正确的。单轴对称
 * （槽钢 / T 形 / 不等翼缘 H）与无对称轴（角钢 / Z 形 / 任意多边形 / 组合截面）
 * 镜像后形状不同，不能假装正确。
 */
function frameSectionMirrorUnsafeReason(section: FrameSectionDef): string | undefined {
  const shape = typeof section.shape === 'string' ? section.shape : ''
  if (shape === '') return `截面「${section.name}」（形状缺失，无法判断对称性）`
  if (MIRROR_DOUBLY_SYMMETRIC_SHAPES.has(shape)) return undefined
  if (shape === 'h') {
    const params: Readonly<Record<string, unknown>> = isRecord(section.params) ? section.params : {}
    const b = finiteParam(params, 'b')
    const tf = finiteParam(params, 'tf')
    const bb = params['bb'] === undefined ? b : finiteParam(params, 'bb')
    const tb = params['tb'] === undefined ? tf : finiteParam(params, 'tb')
    const sameFlanges =
      b !== undefined &&
      tf !== undefined &&
      bb !== undefined &&
      tb !== undefined &&
      Math.abs(bb - b) <= 1e-12 * Math.max(1, Math.abs(b)) &&
      Math.abs(tb - tf) <= 1e-12 * Math.max(1, Math.abs(tf))
    return sameFlanges ? undefined : `截面「${section.name}」（H 型不等翼缘，单轴对称）`
  }
  return `截面「${section.name}」（${shape}，非双对称）`
}

/**
 * 收集镜像复制的手性 warning（非双对称截面）。
 *
 * `asymmetricMembers` 按**副本构件数**计（同一截面用在 3 根构件上就是 3）；
 * warning 按**截面去重**列出名字——用户要修的是截面定义，不是逐根构件。
 * 引用缺失截面定义的构件也计入（"无法判断对称性"同样是"不能假装镜像正确"）。
 */
function mirrorChiralityReport(
  document: ProjectDocument,
  members: readonly StructMember[],
): { readonly asymmetricMembers: number; readonly warnings: readonly string[] } {
  const labels = new Set<string>()
  let asymmetricMembers = 0
  for (const member of members) {
    // 面截面对镜像没有"形状/对称性"概念（只有厚度），体块在计划前已拒绝。
    if (member.kind !== 'frame') continue
    const sectionId = member.sectionId
    if (typeof sectionId !== 'number') continue
    const section = document.frameSections.find((candidate) => candidate.id === sectionId)
    const label =
      section === undefined
        ? `截面 #${String(sectionId)}（文档里找不到定义）`
        : frameSectionMirrorUnsafeReason(section)
    if (label === undefined) continue
    asymmetricMembers += 1
    labels.add(label)
  }
  if (asymmetricMembers === 0) return { asymmetricMembers, warnings: [] }
  return {
    asymmetricMembers,
    warnings: [
      `镜像复制：${String(asymmetricMembers)} 根副本构件的截面不是双对称（${[...labels].join('、')}）。` +
        '副本仍引用**原截面定义**，截面形状未被镜像——手性并不真正成立。' +
        '如需真正的镜像截面，请新建一个镜像截面定义，再把副本改引用它（不要默认当前结果就是镜像截面）。',
    ],
  }
}

/** 解析镜像平面：point 三个有限数 + normal 任意非零有限向量（内部归一化）。 */
function parseMirrorPlane(raw: unknown): { readonly plane: MirrorPlane; readonly normal: Point3 } {
  if (!isRecord(raw)) {
    throw new Error(
      '镜像复制需要 plane = { point: [x,y,z], normal: [nx,ny,nz] }（点米 / 方向向量），' +
        `实际 ${describeValue(raw)}；X=0 平面写 { point:[0,0,0], normal:[1,0,0] }。`,
    )
  }
  const rawPoint = raw['point']
  if (!isPoint3(rawPoint)) {
    throw new Error(
      `镜像平面 plane.point 必须是 3 个有限数值（米，全局坐标），实际 ${describeValue(rawPoint)}；` +
        'X=0 / Y=0 / Z=0 请写 [0,0,0]。',
    )
  }
  const rawNormal = raw['normal']
  if (!isPoint3(rawNormal)) {
    throw new Error(
      `镜像平面 plane.normal 必须是 3 个有限数值（方向向量），实际 ${describeValue(rawNormal)}；` +
        'X=0 / Y=0 / Z=0 请分别写 [1,0,0] / [0,1,0] / [0,0,1]。',
    )
  }
  const length = Math.hypot(rawNormal[0], rawNormal[1], rawNormal[2])
  if (!Number.isFinite(length) || !(length > 0)) {
    throw new Error(
      '镜像平面 plane.normal 不能是零向量：没有确定的镜像面。' +
        'X=0 / Y=0 / Z=0 请分别写 [1,0,0] / [0,1,0] / [0,0,1]。',
    )
  }
  const point: Point3 = [rawPoint[0], rawPoint[1], rawPoint[2]]
  return {
    plane: { point, normal: [rawNormal[0], rawNormal[1], rawNormal[2]] },
    normal: [rawNormal[0] / length, rawNormal[1] / length, rawNormal[2] / length],
  }
}

/**
 * 镜像目标的几何前提（在分配任何 id 之前检查，失败时文档与撤销栈都不动）。
 *
 * - `solid`：**显式拒绝**——反射行列式 −1，实体单元的 Jacobian 会变负；
 *   求解器取绝对值、不报错，结果却不可解释，所以 v1 不支持实体镜像复制；
 * - `frame`：必须恰好两个端点（交换 i/j 才有确定含义）；
 * - `surface`：角点必须是 3 / 4 个有限坐标（要反转角点序）。
 */
function assertMirrorableMember(member: StructMember): void {
  if (member.kind === 'solid') {
    throw new Error(
      `镜像复制被拒绝：构件 #${String(member.id)} 是**体块（solid）**，v1 不支持实体镜像复制。` +
        '反射会让单元 Jacobian 变负（femrs 装配取绝对值、不报错，结果却不可解释）；' +
        '请改用「复制」（平移 / 旋转副本），或把体块拆成框架 / 面后再镜像。',
    )
  }
  if (member.kind === 'surface') {
    surfaceCornersOf(member)
    return
  }
  if (member.kind !== 'frame') {
    throw new Error(
      `镜像复制被拒绝：构件 #${String(member.id)} 的种类 ${JSON.stringify(member.kind)} 不被支持；` +
        '只支持 frame / surface（solid 显式拒绝）。请升级程序或从目标里去掉它。',
    )
  }
  const points = member.points
  if (
    !Array.isArray(points) ||
    points.length !== 2 ||
    !isPoint3(points[0]) ||
    !isPoint3(points[1])
  ) {
    throw new Error(
      `镜像复制被拒绝：框架构件 #${String(member.id)} 的 points 必须是**恰好两个端点**` +
        `（每个 3 个有限数值），实际 ${describeValue(points)}；` +
        '镜像要交换 i/j，端点数量不确定时无法定义换端规则。请先修好该构件几何。',
    )
  }
}

/**
 * 解析并计划一次**镜像复制**（纯函数，预览与执行共用）。
 *
 * 反射只作用在副本上：`planCopy` 的映射函数换成 {@link reflectionMapper}，
 * 手性后处理（frame 交换 i/j、surface 反转角点序、solid 拒绝）在
 * {@link copyMember} / {@link assertMirrorableMember} 里完成。
 *
 * `beta` **保持不变**：截面相对杆件的安装角不被镜像；非双对称截面的"镜像形状"
 * 本来就无法用引用原截面表达，由 {@link mirrorChiralityReport} 显式 warning，
 * 不静默假装正确。
 */
function planMirror(document: ProjectDocument, command: unknown): MirrorPlanInternal {
  if (!isRecord(command)) {
    throw new Error(
      '镜像复制需要 { targets: { memberIds?, linkIds? }, plane: { point, normal }, options? } 对象，' +
        `实际 ${describeValue(command)}；镜像只是复制方式（原件不动），不做原地镜像。`,
    )
  }
  const sources = resolveCopySources(document, command['targets'], command['options'], '镜像复制')
  const { plane, normal } = parseMirrorPlane(command['plane'])
  for (const member of sources.members) assertMirrorableMember(member)
  const report = mirrorChiralityReport(document, sources.members)
  const plan = planCopy(document, sources, [undefined], 1, { kind: 'mirror', plane, normal })
  return {
    counts: { ...plan.counts, asymmetricMembers: report.asymmetricMembers },
    warnings: [...report.warnings, ...plan.warnings],
    blocked: plan.blocked,
    document: plan.document,
    createdMemberIds: plan.createdMemberIds,
    changed: plan.changed,
  }
}

/**
 * 预览一次镜像复制：**不写文档、不占撤销步、不发事件**。
 *
 * 与 `mirrorCopySelection` 共用 {@link planMirror}：对话框的"将新建 N 构件、
 * M 个非对称截面 warning"必须与真正执行同源。
 *
 * @throws 参数非法 / 目标不存在 / 平面非法 / 实体内镜像时抛出（与执行同一条消息）。
 */
export function previewMirrorCopy(document: ProjectDocument, command: unknown): MirrorPreview {
  const plan = planMirror(document, command)
  return { counts: plan.counts, warnings: plan.warnings, blocked: plan.blocked }
}

/** 镜像复制命令的撤销标签（只数构件；没有构件时退成连接条数）。 */
export function mirrorCommandLabel(counts: MirrorCounts): string {
  if (counts.members > 0) return `镜像复制 ${String(counts.members)} 个构件`
  if (counts.links > 0) return `镜像复制 ${String(counts.links)} 条连接`
  return '镜像复制'
}

/* ─────────────────── 通用编组成员关系（ADR-0035） ─────────────────── */

/**
 * 组的成员归属语义；缺省 = `resolved`。
 *
 * 与契约包 `groupMembershipOf` 同一判定（不 import 那个函数是为了让 store 的
 * 运行时容错边界集中在本文件：畸形 `membership` 在这里按非法处理，而不是被
 * `?? resolved` 悄悄吞掉）。
 */
function membershipOf(group: Pick<Group, 'membership'>): 'explicit' | 'resolved' {
  return group.membership === 'explicit' ? 'explicit' : 'resolved'
}

/** 组定义写入前的 membership 校验：非法值显式失败，不猜成 resolved。 */
function assertGroupMembership(definition: Omit<Group, 'id'>): void {
  if (definition.membership === undefined) return
  if (!isGroupMembership(definition.membership)) {
    throw new Error(
      `分组 ${definition.name} 的 membership=${JSON.stringify(definition.membership)} 非法：` +
        '只接受 explicit（用户显式选择集）或 resolved（成员由特化规则派生）；省略 = resolved。',
    )
  }
}

/** 两次构件数组是否**逐项同一引用**（`withGroupMembership` 无变化时返回原对象）。 */
function sameEntityArray<T>(before: readonly T[], after: readonly T[]): boolean {
  if (before.length !== after.length) return false
  return before.every((entry, index) => entry === after[index])
}

/** 编组是否已有成员关系（构件 / 连接 / 节点引用任一）；用于 updateGroup 的守卫。 */
function hasGroupReferences(
  members: readonly DocumentMember[],
  links: readonly DocumentLink[],
  nodeRefs: readonly Point3[],
  groupId: number,
): { readonly members: readonly DocumentMember[]; readonly links: readonly DocumentLink[] } {
  return {
    members: members.filter(
      (member) => Array.isArray(member.groupIds) && member.groupIds.includes(groupId),
    ),
    links: links.filter(
      (link) => Array.isArray(link.groupIds) && link.groupIds.includes(groupId),
    ),
  }
}

/**
 * 读一个组的节点引用（**宽容**读：手改文档里的畸形条目跳过）。
 *
 * 写路径（assign / remove）要在"文档可能被手改过"的前提下仍能工作：畸形条目
 * 由校验器报 `group-node-refs-invalid`，store 不替它崩掉整次编辑，也不把它静默
 * 规范化掉——直接跳过，下一次写入会只保留合法项（校验器仍会先报过问题）。
 */
function validNodeRefsOf(group: Group): readonly Point3[] {
  const raw: unknown = group.nodeRefs
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (entry): entry is Point3 =>
      Array.isArray(entry) &&
      entry.length === 3 &&
      entry.every((value) => typeof value === 'number' && Number.isFinite(value)),
  )
}

/**
 * 替换一个组的 `nodeRefs`；`undefined` / 空数组表示**删除该可选字段**。
 *
 * 与 `withLinks` 同理：空数组不能写进文档，否则同一成员集合有两种 JSON，
 * 撤销 / 快照比较会把"空集合"看成一次改动。无变化时返回原对象。
 */
function withGroupNodeRefs(group: Group, nodeRefs: readonly Point3[] | undefined): Group {
  const current = validNodeRefsOf(group)
  const next = nodeRefs === undefined ? [] : normalizeNodeRefs(nodeRefs)
  const unchanged =
    next.length === current.length &&
    next.every(
      (point, index) =>
        point[0] === current[index]?.[0] &&
        point[1] === current[index]?.[1] &&
        point[2] === current[index]?.[2],
    )
  if (unchanged) return group
  if (next.length === 0) {
    const { nodeRefs: _nodeRefs, ...rest } = group
    void _nodeRefs
    return rest
  }
  return { ...group, nodeRefs: next }
}

/** 编组定义写入前的 nodeRefs 守卫：只允许 explicit 组，且每项必须是 3 个有限数。 */
function normalizeGroupNodeRefsDefinition(
  definition: Omit<Group, 'id'>,
): Omit<Group, 'id'> {
  if (definition.nodeRefs === undefined) return definition
  const normalized = normalizeNodeRefs(definition.nodeRefs)
  if (normalized.length === 0) {
    const { nodeRefs: _nodeRefs, ...rest } = definition
    void _nodeRefs
    return rest
  }
  if (definition.membership !== 'explicit') {
    throw new Error(
      `分组 ${definition.name} 的 nodeRefs（节点成员）只允许成员语义为 explicit 的通用编组；` +
        'membership 缺省 = resolved（成员由特化规则派生），不能再叠一套按坐标的显式成员。',
    )
  }
  return { ...definition, nodeRefs: normalized }
}

/**
 * 把 `groupId` 从成员的 `groupIds` 里加上 / 去掉，返回规范化后的新构件。
 *
 * 规范化：去重 + 升序；结果为空时**删除字段**（不写 `groupIds: []`）。这样
 * 同一成员集合只有一种 JSON 表示，撤销/重做与逐位比较不会因为"空数组 vs 缺键"
 * 抖动。无变化时返回原对象（调用方据此判断要不要占用一个撤销步）。
 *
 * 运行时 `groupIds` 可能是畸形值（手改文档）：非数组按"没有成员关系"处理，
 * 下一次写入会把它收敛成规范数组；校验器在打开/编辑前已经报过问题。
 */
function withGroupMembership<T extends { readonly groupIds?: readonly number[] }>(
  member: T,
  groupId: number,
  present: boolean,
): T {
  const current = Array.isArray(member.groupIds) ? member.groupIds : []
  const next = present
    ? [...new Set([...current, groupId])].sort((a, b) => a - b)
    : current.filter((id) => id !== groupId)
  const unchanged =
    next.length === current.length && next.every((id, index) => id === current[index])
  if (unchanged) return member
  if (next.length === 0) {
    const { groupIds: _groupIds, ...rest } = member
    void _groupIds
    // 断言说明：只删除了可选字段 groupIds，剩下的形状仍是 T。
    return rest as T
  }
  return { ...member, groupIds: next }
}

/** 按名字查找实体（工况 / 组合在 v4 里以名字为身份键）。 */
function findByName<T extends { readonly name: string }>(
  entities: readonly T[],
  name: string,
): T | undefined {
  return entities.find((candidate) => candidate.name === name)
}

/** 按名字替换数组里的一个实体；顺序保持不变。 */
function replaceByName<T extends { readonly name: string }>(
  entities: readonly T[],
  entity: T,
): readonly T[] {
  return entities.map((candidate) => (candidate.name === entity.name ? entity : candidate))
}

/**
 * 时程函数被哪些工况引用（用于删除保护与改名时的引用同步）。
 *
 * 新式输入只有两个引用点：`spec.timeHistoryLoads[].function` 与
 * `spec.groundMotionFunction.function`。legacy 内联波形没有函数引用。
 */
function timeFunctionReferenceNames(
  loadCases: readonly DocumentLoadCase[],
  functionName: string,
): readonly string[] {
  const names: string[] = []
  for (const loadCase of loadCases) {
    if (loadCase.type !== 'time-history') continue
    const spec = loadCase.spec
    const referencedByLoads = (spec.timeHistoryLoads ?? []).some(
      (entry) => entry.function === functionName,
    )
    const referencedByGroundMotion =
      spec.groundMotionFunction !== undefined &&
      spec.groundMotionFunction.function === functionName
    if (referencedByLoads || referencedByGroundMotion) names.push(loadCase.name)
  }
  return names
}

/**
 * 整体替换一个工况的**时程函数引用名**（改名时与函数本体同一条撤销命令）。
 *
 * 只改 `time-history` 工况的新式字段；legacy 内联波形不动。
 */
function renameTimeFunctionReference(
  loadCase: DocumentLoadCase,
  from: string,
  to: string,
): DocumentLoadCase {
  if (loadCase.type !== 'time-history') return loadCase
  const spec = loadCase.spec
  let changed = false
  const timeHistoryLoads = spec.timeHistoryLoads?.map((entry) => {
    if (entry.function !== from) return entry
    changed = true
    return { ...entry, function: to }
  })
  const groundMotionFunction =
    spec.groundMotionFunction !== undefined && spec.groundMotionFunction.function === from
      ? { ...spec.groundMotionFunction, function: to }
      : spec.groundMotionFunction
  if (groundMotionFunction !== spec.groundMotionFunction) changed = true
  if (!changed) return loadCase
  return {
    ...loadCase,
    spec: {
      ...spec,
      ...(timeHistoryLoads === undefined ? {} : { timeHistoryLoads }),
      ...(groundMotionFunction === undefined ? {} : { groundMotionFunction }),
    },
  }
}

/**
 * 质量源被哪些工况引用（删除保护与改名时的引用同步）。
 *
 * 引用点是 `spec.massSourceName`（modal / time-history / response-spectrum）。
 * legacy `spec.massSource` 不是对命名质量源的引用，不计入。
 */
function massSourceReferenceNames(
  loadCases: readonly DocumentLoadCase[],
  massSourceName: string,
): readonly string[] {
  const names: string[] = []
  for (const loadCase of loadCases) {
    const spec: unknown = loadCase.spec
    if (!isRecord(spec)) continue
    if (spec['massSourceName'] === massSourceName) names.push(loadCase.name)
  }
  return names
}

/**
 * 整体替换一条工况的**质量源引用名**（改名时与质量源本体同一条撤销命令）。
 *
 * 只改 `spec.massSourceName`；legacy `spec.massSource` 不动（它不是名字引用）。
 */
function renameMassSourceReference(
  loadCase: DocumentLoadCase,
  from: string,
  to: string,
): DocumentLoadCase {
  const spec: unknown = loadCase.spec
  if (!isRecord(spec) || spec['massSourceName'] !== from) return loadCase
  // 断言说明：这里只在一个**已知带 `massSourceName` 的 spec 对象**上改这个可选
  // 字符串字段，`spec.type` 与其它字段原样保留，因此判别联合的分支不变。
  return {
    ...loadCase,
    spec: { ...spec, massSourceName: to },
  } as DocumentLoadCase
}

/** 按名字删除数组里的一个实体。 */
function removeByName<T extends { readonly name: string }>(
  entities: readonly T[],
  name: string,
): readonly T[] {
  return entities.filter((candidate) => candidate.name !== name)
}

/**
 * 打开选项。
 *
 * `mode` 只改**打开**这一道闸门，不改校验规则本身：严格模式沿用
 * `validateProjectDocument` 的 error 判定；editable 模式把内容层 error 降级为
 * "可以打开、禁止分析"。
 */
export interface OpenOptions {
  /**
   * 打开策略：
   * - `'strict'`（缺省）：现有行为，存在 error 级问题时抛错；
   * - `'editable'`：允许打开**有 error 的文档**，用于修复。
   *   该模式下 `derive()` 必须显式失败（见 `StructModelStore.derive`）。
   */
  readonly mode?: 'strict' | 'editable'
}

/**
 * 引用一个 joint 的文档实体（`jointReferences` / 删除守卫共用）。
 *
 * 与 v6 的"坐标簇"不同，v7 的引用是显式的 id：这里逐站点列出，而不是只说
 * "被 N 处引用"——用户必须知道先改哪一条。
 */
export interface JointReferenceSite {
  readonly kind: 'member-endpoint' | 'member-interior' | 'support' | 'load' | 'group' | 'rigid-link'
  /** 构件 / 支座 / 荷载样式 / 编组 / 刚性连接的 id。 */
  readonly ownerId: number
  /** 仅 `kind === 'load'`：荷载在样式里的下标。 */
  readonly loadIndex?: number
  /** 给人看的一行说明（错误消息 / 引用面板直接用）。 */
  readonly label: string
}

/** `open()` 的结果：仓库 + 打开时的问题清单 + 是否禁止分析。 */
export interface OpenResult {
  readonly store: StructModelStore
  /** 打开时发现的全部问题（editable 模式下可能含 error）。 */
  readonly issues: readonly DocumentIssue[]
  /** 是否"只能编辑、不能分析"（editable 且存在 error）。 */
  readonly analysisBlocked: boolean
}

/* ═══════════ v7 内部表示：v6 ↔ v7 换算（Phase 2） ═══════════
 *
 * 仓库从 Phase 2 起以 **v7**（joints 一等实体）为内部文档（{@link ProjectDocumentV7}）。
 * 但派生层（`derive.ts`）、HTTP 层、客户端、AI 工具与 158 个既有测试仍只认 v6 形状，
 * 所以仓库对外仍给 v6 视图：`snapshot()` / `members()` / `supports()` 等读入口返回
 * 由 v7 投影出的 v6 文档（{@link toV6View}），传统编辑入口仍接收 v6 形状的入参。
 *
 * 本段是这两者之间的**唯一换算点**：
 *  - {@link toV7PreservingJoints}：v6 候选文档 → v7，**保留 joint id**（见函数注释）；
 *  - 内部连接点的几何复检（`interiorJoints` 在 v6 形状里没有对应字段）。
 * ═══════════════════════════════════════════════════════════════════════ */

/** 点到线段的参数 t 与距离（米）——与 v7 校验器 `pointOnSegmentResidual` 同一口径。 */
function segmentPlacement(
  point: Point3,
  start: Point3,
  end: Point3,
): { readonly t: number; readonly distance: number } | undefined {
  const abx = end[0] - start[0]
  const aby = end[1] - start[1]
  const abz = end[2] - start[2]
  const lengthSq = abx * abx + aby * aby + abz * abz
  if (!(lengthSq > 0) || !Number.isFinite(lengthSq)) return undefined
  const apx = point[0] - start[0]
  const apy = point[1] - start[1]
  const apz = point[2] - start[2]
  const t = (apx * abx + apy * aby + apz * abz) / lengthSq
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t
  const dx = apx - abx * clamped
  const dy = apy - aby * clamped
  const dz = apz - abz * clamped
  return { t, distance: Math.hypot(dx, dy, dz) }
}

/** 构件 `joints` 里的两端坐标；引用缺失 / 数量不对时返回 `undefined`。 */
function memberEndCoords(
  joints: readonly number[],
  jointCoords: (id: number) => Point3 | undefined,
): readonly [Point3, Point3] | undefined {
  if (joints.length < 2) return undefined
  const first = joints[0]
  const last = joints[joints.length - 1]
  if (first === undefined || last === undefined) return undefined
  const start = jointCoords(first)
  const end = jointCoords(last)
  if (start === undefined || end === undefined) return undefined
  return [start, end]
}

/** 结转内部连接点时复检它的位置：不在线上 / 落在端点 → 可操作错误（整体拒绝）。 */
function interiorJointPlacementError(
  memberId: number,
  joint: Joint,
  start: Point3,
  end: Point3,
  placement: { readonly t: number; readonly distance: number } | undefined,
): Error | undefined {
  const at = formatPoint(joint.coords)
  if (placement === undefined) {
    return new Error(
      `构件 ${memberId} 的几何变更被拒绝：它的内部连接点（joint ${joint.id}，${at}）无法投影到构件直线上` +
        '（构件两端在结点容差内重合，或坐标不是有限数）。' +
        '请先把两端拉开，或移除该内部连接点（removeInteriorJoint）后再改几何。',
    )
  }
  if (placement.t <= 0 || placement.t >= 1) {
    return new Error(
      `构件 ${memberId} 的几何变更被拒绝：内部连接点（joint ${joint.id}，${at}）在变更后落在了构件端点` +
        `（参数 t=${placement.t.toPrecision(6)}）——那等于把构件缩成 0 长度。` +
        '请把它移到两端之间，或移除该内部连接点（removeInteriorJoint）后再改几何。',
    )
  }
  if (!(placement.distance <= NODE_SNAP_TOLERANCE)) {
    return new Error(
      `构件 ${memberId} 的几何变更被拒绝：内部连接点（joint ${joint.id}，${at}）不再落在构件直线段上` +
        `（到线段距离 ${placement.distance.toExponential(3)} m > 容差 ${NODE_SNAP_TOLERANCE} m）。` +
        '内部连接点没有几何自由度：要移动构件端点，请先移除该内部连接点（removeInteriorJoint），' +
        '改完几何后再加回来（addInteriorJoint）；本次改动已整体回滚，文档与撤销栈都没有变化。',
    )
  }
  return undefined
}

/**
 * 把 **v6 候选文档换算成 v7**，同时**保留已有 joint id**。
 *
 * ## 为什么不能直接用 `migrateV6ToV7`
 *
 * 迁移函数按"遍历顺序 + 先到先得"给结点重新发号，对**一次性打开**是正确的；
 * 但对**编辑**它会每隔一次编辑就把所有结点重新编号：撤销栈、结果绑定、
 * 编组、AI 引用里的 joint id 全部失效。编辑路径必须先问"这个坐标以前是哪个
 * joint"，再决定复用旧号还是发新号（删除不复用，与 `nextId` 同一条纪律）。
 *
 * ## 三步定号（顺序即优先级）
 *
 *  1. **同构件同位置**：构件 id 没变、joint 个数没变、逐位坐标相同 → 直接沿用
 *     上一版 v7 里那个 joint 的 id。几何没动，身份就不该动（哪怕同一坐标上
 *     还有别的 joint——`splitJoint` 之后确实会并存）。
 *  2. **同坐标**：剩下的 joint 按坐标（`nodeKey`，1 µm 容差）找还没被认领的旧
 *     joint，复用其 id。孤立结点、未改动的 link / 刚性连接引用走这条。
 *  3. **新坐标**：从 `nextJointId` 发新号。删除过的编号不复用。
 *
 * ## 内部连接点（interiorJoints）
 *
 * v6 形状装不下 `interiorJoints`（`points/corners/vertices` 里没有它的位置），
 * 但传统编辑路径产出的候选文档也没有丢它们——它们只存在于 v7 里。所以这里按
 * **构件 id** 从上一版 v7 结转，并逐点复检"仍在两端连线上、仍在段内、按 t 升序"；
 * 任一点偏离直线就**整体拒绝**这次编辑（`updateMember` 的几何变更不能把 T 形
 * 连接悄悄抹掉）。
 *
 * 删除构件时**不回收**它的 joint：调用方（`removeMember(s)`）把仍被引用的
 * 控制点显式写进候选文档的 `isolatedNodes`（v7 里即"没有构件引用的 joint"），
 * 换算函数不做任何隐式保留——否则"撤销一次新建"也会留下结点。
 *
 * @param candidate 候选 v6 文档（来自一次编辑，或打开时的输入）
 * @param previous  上一版 v7 文档（打开时没有）；只用它做**身份复用**
 * @throws 候选文档不是 v6，或结转的内部连接点偏离直线时抛出（调用方负责回滚）
 */
/**
 * 把 **v6 候选文档换算成 v7**，同时**保留 joint id**（Phase 2 的唯一写入口）。
 *
 * ## 为什么不能直接用 `migrateV6ToV7`
 *
 * 迁移函数按"遍历顺序 + 先到先得"给结点重新发号，对**一次性打开**是正确的；
 * 但对**编辑**它会每隔一次编辑就把所有结点重新编号——撤销栈、结果绑定、编组、
 * AI 引用里的 joint id 全部失效，`splitJoint` 拆出来的同坐标结点也会被按坐标
 * 重新合并。编辑路径必须先问"这个坐标以前是哪个 joint"，再决定复用旧号还是
 * 发新号（删除不复用，与 `nextId` 同一条纪律）。
 *
 * ## 定号规则（按优先级）
 *
 *  1. **同构件同位置同坐标**：构件 id 没变、几何点数没变、第 i 个点的坐标与
 *     上一版该构件第 i 个 joint 相同 → 沿用那个 joint 的 id。几何没动，身份
 *     就不该动（哪怕同一坐标上还有别的 joint——`splitJoint` 之后确实会并存）。
 *  2. **同坐标**：其余引用按坐标（`nodeKey`，1 µm 容差）取该坐标的**规范
 *     joint**：已经在本版文档里出现的同坐标 joint → 直接复用；否则复用上一版
 *     同坐标、还没被本版用掉的 joint id；再否则从 `nextJointId` 发新号。
 *  3. 支座 / 结点荷载锚点：按 v6 的 `{member, end}` 解析到**该构件该端**的
 *     final joint（而不是退化到坐标规范 joint）——否则结点断开后，锚在另一根
 *     构件那一侧的支座会跟着跑到错的 joint 上。
 *
 * ## 内部连接点（interiorJoints）
 *
 * v6 形状装不下 `interiorJoints`（`points/corners/vertices` 里没有它的位置），
 * 但传统编辑路径产出的候选文档也没有丢它们——它们只存在于 v7 里。所以这里按
 * **构件 id** 从上一版 v7 结转，并逐点复检"仍在两端连线上、仍在段内、按 t 升序"；
 * 任一点偏离直线就**整体拒绝**这次编辑（`updateMember` 的几何变更不能把 T 形
 * 连接悄悄抹掉）。
 *
 * 删除构件时**不回收**它的 joint：调用方（`removeMember(s)`）把仍被引用的
 * 控制点显式写进候选文档的 `isolatedNodes`（v7 里即"没有构件引用的 joint"），
 * 换算函数不做任何隐式保留——否则"撤销一次新建"也会留下结点。
 *
 * @param candidate 候选 v6 文档（来自一次编辑，或打开时的输入）
 * @param previous  上一版 v7 文档（打开时没有）；只用它做**身份复用**
 * @throws 结转的内部连接点偏离直线、或构件两端读不出坐标时抛出（调用方负责回滚）
 */
function toV7PreservingJoints(
  candidate: ProjectDocument,
  previous: ProjectDocumentV7 | undefined,
): ProjectDocumentV7 {
  v6EditConversionTotal += 1
  // ── 上一版 v7 的索引（打开 / 新建时为空） ──────────────────────────
  const previousJoints = new Map<number, Joint>()
  const previousByKey = new Map<string, number[]>()
  const previousMembers = new Map<number, DocumentMemberV7>()
  if (previous !== undefined) {
    for (const entry of previous.joints) {
      if (!isRecord(entry)) continue
      const id: unknown = entry['id']
      const coords: unknown = entry['coords']
      if (typeof id !== 'number' || !isPoint3(coords)) continue
      const name: unknown = entry['name']
      const joint: Joint = { id, coords, ...(typeof name === 'string' ? { name } : {}) }
      previousJoints.set(id, joint)
      const key = nodeKey(coords, NODE_SNAP_TOLERANCE)
      const bucket = previousByKey.get(key)
      if (bucket === undefined) previousByKey.set(key, [id])
      else bucket.push(id)
    }
    for (const bucket of previousByKey.values()) bucket.sort((left, right) => left - right)
    for (const entry of previous.members) {
      if (!isRecord(entry)) continue
      const id: unknown = entry['id']
      if (typeof id === 'number') previousMembers.set(id, entry)
    }
  }

  /** 本版文档的 joint 表（引用数决定范围，不整表照搬上一版）。 */
  const finalJoints: Joint[] = []
  const finalById = new Map<number, Joint>()
  /** 每个坐标的**规范** joint（本版第一个出现的）；同坐标的拆分结点不覆盖它。 */
  const finalByCoord = new Map<string, number>()
  let cursor = Math.max(previous?.nextJointId ?? 1, 1)

  const addFinalJoint = (id: number, coords: Point3, name?: string): void => {
    if (finalById.has(id)) return
    const joint: Joint = { id, coords, ...(name === undefined ? {} : { name }) }
    finalJoints.push(joint)
    finalById.set(id, joint)
    const key = nodeKey(coords, NODE_SNAP_TOLERANCE)
    if (!finalByCoord.has(key)) finalByCoord.set(key, id)
  }

  /** 按坐标取"规范 joint"：已有 → 复用；否则复用上一版同坐标 id；再否则发新号。 */
  const jointAtCoords = (coords: Point3): number => {
    const key = nodeKey(coords, NODE_SNAP_TOLERANCE)
    const existing = finalByCoord.get(key)
    if (existing !== undefined) return existing
    for (const oldId of previousByKey.get(key) ?? []) {
      const oldJoint = previousJoints.get(oldId)
      if (oldJoint === undefined) continue
      addFinalJoint(oldId, oldJoint.coords, oldJoint.name)
      return oldId
    }
    const id = cursor
    cursor += 1
    addFinalJoint(id, coords)
    return id
  }

  const memberPositions = new Map<number, readonly number[]>()
  const memberKinds = new Map<number, unknown>()

  /** 构件第 `index` 个几何点对应的 final joint id（身份优先，坐标兜底）。 */
  const resolvePosition = (
    memberId: number,
    index: number,
    count: number,
    coords: Point3,
  ): number => {
    const old = previousMembers.get(memberId)
    if (old !== undefined) {
      const oldJoints: unknown = old['joints']
      if (Array.isArray(oldJoints) && oldJoints.length === count) {
        const oldId = oldJoints[index]
        if (typeof oldId === 'number') {
          const oldJoint = previousJoints.get(oldId)
          if (
            oldJoint !== undefined &&
            nodeKey(oldJoint.coords, NODE_SNAP_TOLERANCE) === nodeKey(coords, NODE_SNAP_TOLERANCE)
          ) {
            addFinalJoint(oldJoint.id, oldJoint.coords, oldJoint.name)
            return oldJoint.id
          }
        }
      }
    }
    return jointAtCoords(coords)
  }

  // ── 1. members：joints 重映射 + interiorJoints 结转与复检 ─────────
  const convertedMembers: DocumentMemberV7[] = []
  for (const raw of candidate.members) {
    if (!isRecord(raw)) {
      convertedMembers.push(raw as unknown as DocumentMemberV7)
      continue
    }
    const rawId: unknown = raw['id']
    const memberId = typeof rawId === 'number' ? rawId : undefined
    const kind: unknown = raw['kind']
    const geometry: unknown = v6GeometryPoints(kind, raw)
    const coords: Point3[] = []
    if (Array.isArray(geometry)) {
      for (const point of geometry) {
        if (isPoint3(point)) coords.push([point[0], point[1], point[2]])
      }
    }
    const joints: number[] = []
    for (const [index, point] of coords.entries()) {
      joints.push(
        memberId === undefined
          ? jointAtCoords(point)
          : resolvePosition(memberId, index, coords.length, point),
      )
    }
    const { points: _points, corners: _corners, vertices: _vertices, ...rest } = raw
    void _points
    void _corners
    void _vertices
    const member: Record<string, unknown> = { ...rest, joints }
    if (memberId !== undefined) {
      memberPositions.set(memberId, joints)
      memberKinds.set(memberId, kind)
      carryInteriorJoints({
        memberId,
        joints,
        previousMembers,
        previousJoints,
        finalById,
        finalByCoord,
        addFinalJoint,
        jointAtCoords,
        target: member,
      })
    }
    convertedMembers.push(member as unknown as DocumentMemberV7)
  }

  // ── 2. links：v6 独立实体 → v7 `kind: 'link'` 构件 ───────────────
  const convertedLinks: DocumentMemberV7[] = []
  for (const raw of candidate.links ?? []) {
    if (!isRecord(raw)) continue
    const positions: unknown = raw['positions']
    if (!Array.isArray(positions) || positions.length !== 2) continue
    const first: unknown = positions[0]
    const second: unknown = positions[1]
    if (!isPoint3(first) || !isPoint3(second)) continue
    const rawId: unknown = raw['id']
    const memberId = typeof rawId === 'number' ? rawId : undefined
    const pair: readonly Point3[] = [first, second]
    const joints: number[] = []
    for (const [index, point] of pair.entries()) {
      joints.push(
        memberId === undefined
          ? jointAtCoords(point)
          : resolvePosition(memberId, index, 2, point),
      )
    }
    if (memberId !== undefined) {
      memberPositions.set(memberId, joints)
      memberKinds.set(memberId, 'link')
    }
    const { positions: _positions, ...rest } = raw
    void _positions
    convertedLinks.push({ ...rest, kind: 'link', joints } as unknown as DocumentMemberV7)
  }

  // ── 3. rigidLinks：positions（坐标）→ master / slave joint ────────
  // 顺序与迁移一致（members → links → rigidLinks → isolatedNodes），
  // 这样打开一份 v6 文档时 joint 编号与 Phase 1 迁移逐位相同。
  const convertedRigidLinks: DocumentRigidLinkV7[] = []
  for (const raw of candidate.rigidLinks ?? []) {
    if (!isRecord(raw)) continue
    const positions: unknown = raw['positions']
    if (!Array.isArray(positions) || positions.length !== 2) continue
    const first: unknown = positions[0]
    const second: unknown = positions[1]
    if (!isPoint3(first) || !isPoint3(second)) continue
    const master = jointAtCoords([first[0], first[1], first[2]])
    const slave = jointAtCoords([second[0], second[1], second[2]])
    const id: unknown = raw['id']
    if (typeof id !== 'number') continue
    const name: unknown = raw['name']
    const dofs: unknown = raw['dofs']
    convertedRigidLinks.push({
      id,
      ...(typeof name === 'string' ? { name } : {}),
      master,
      slave,
      ...(typeof dofs === 'number' ? { dofs } : {}),
    })
  }

  // ── 4. isolatedNodes：没有构件引用的 joint 在 v7 里就是孤立结点 ────
  for (const point of candidate.isolatedNodes ?? []) {
    if (!isPoint3(point)) continue
    jointAtCoords([point[0], point[1], point[2]])
  }

  // ── 5. supports：{kind:'member-end'} → 该构件该端的 joint ─────────
  const convertedSupports: SupportV7[] = []
  for (const raw of candidate.supports) {
    if (!isRecord(raw)) continue
    const joint = resolveMemberEndAnchor(raw['target'], memberPositions, memberKinds)
    if (joint === undefined) continue
    const { target: _target, ...rest } = raw
    void _target
    convertedSupports.push({ ...rest, joint } as unknown as SupportV7)
  }

  // ── 6. patterns：nodal / displacement 的 member+end → joint ───────
  const convertedPatterns: LoadPatternV7[] = []
  for (const raw of candidate.patterns) {
    if (!isRecord(raw)) {
      convertedPatterns.push(raw as unknown as LoadPatternV7)
      continue
    }
    const rawLoads: unknown = raw['loads']
    if (!Array.isArray(rawLoads)) {
      const { loads: _loads, ...rest } = raw
      void _loads
      convertedPatterns.push({ ...rest, loads: [] } as unknown as LoadPatternV7)
      continue
    }
    const loads: unknown[] = []
    for (const load of rawLoads) {
      if (!isRecord(load)) {
        loads.push(load)
        continue
      }
      const kind: unknown = load['kind']
      if (kind !== 'nodal' && kind !== 'displacement') {
        loads.push({ ...load })
        continue
      }
      const joint = resolveMemberEndAnchor(
        { kind: 'member-end', member: load['member'], end: load['end'] },
        memberPositions,
        memberKinds,
      )
      if (joint === undefined) continue // 悬空锚点：不造假 joint（视图仍保留原始条目）
      const { member: _member, end: _end, ...restLoad } = load
      void _member
      void _end
      loads.push({ ...restLoad, joint })
    }
    const { loads: _loads, ...rest } = raw
    void _loads
    convertedPatterns.push({ ...rest, loads } as unknown as LoadPatternV7)
  }

  // ── 7. groups：nodeRefs（坐标）→ jointIds（规范化：去重 + 升序） ───
  const convertedGroups: GroupV7[] = []
  for (const raw of candidate.groups) {
    if (!isRecord(raw)) {
      convertedGroups.push(raw as unknown as GroupV7)
      continue
    }
    const refs: unknown = raw['nodeRefs']
    const ids = new Set<number>()
    if (Array.isArray(refs)) {
      for (const point of refs) {
        if (!isPoint3(point)) continue
        const joint = finalByCoord.get(nodeKey(point, NODE_SNAP_TOLERANCE))
        if (joint === undefined) continue // v6 里就是悬空坐标引用：不造假 joint
        ids.add(joint)
      }
    }
    const jointIds = [...ids].sort((left, right) => left - right)
    const { nodeRefs: _nodeRefs, ...rest } = raw
    void _nodeRefs
    convertedGroups.push({
      ...rest,
      ...(jointIds.length === 0 ? {} : { jointIds }),
    } as unknown as GroupV7)
  }

  // ── 8. id 水位线（entity 口径与 Phase 1 迁移一致） ────────────────
  const originalNextId: unknown = candidate.nextId
  const nextIdCandidate =
    typeof originalNextId === 'number' && Number.isInteger(originalNextId) && originalNextId >= 1
      ? originalNextId
      : 1
  const nextId = Math.max(nextIdCandidate, maxV6EntityId(candidate) + 1)

  const {
    isolatedNodes: _isolated,
    links: _links,
    members: _members,
    groups: _groups,
    supports: _supports,
    patterns: _patterns,
    rigidLinks: _rigidLinks,
    nextId: _nextId,
    ...restDocument
  } = candidate as unknown as Record<string, unknown>
  void _isolated
  void _links
  void _members
  void _groups
  void _supports
  void _patterns
  void _rigidLinks
  void _nextId
  return {
    ...restDocument,
    formatVersion: FORMAT_VERSION_V7,
    nextId,
    nextJointId: cursor,
    joints: finalJoints,
    members: [...convertedMembers, ...convertedLinks],
    groups: convertedGroups,
    supports: convertedSupports,
    patterns: convertedPatterns,
    ...(convertedRigidLinks.length === 0 ? {} : { rigidLinks: convertedRigidLinks }),
  } as unknown as ProjectDocumentV7
}

/** 读 v6 构件的**几何来源点**（顺序即派生落结点的顺序；与 Phase 1 迁移同一口径）。 */
function v6GeometryPoints(kind: unknown, member: Record<string, unknown>): unknown {
  // 面的派生结点来自 corners（`points` 只是两个锚点角点）；体块来自 vertices。
  if (kind === 'surface') {
    return Array.isArray(member['corners']) ? member['corners'] : member['points']
  }
  if (kind === 'solid') return member['vertices']
  return member['points']
}

/** v6 `{kind:'member-end'}` → 该构件该端的 final joint id（解析不到返回 `undefined`）。 */
function resolveMemberEndAnchor(
  target: unknown,
  memberPositions: ReadonlyMap<number, readonly number[]>,
  memberKinds: ReadonlyMap<number, unknown>,
): number | undefined {
  if (!isRecord(target) || target['kind'] !== 'member-end') return undefined
  const memberId: unknown = target['member']
  const end: unknown = target['end']
  if (typeof memberId !== 'number' || (end !== 'i' && end !== 'j')) return undefined
  const positions = memberPositions.get(memberId)
  if (positions === undefined || positions.length === 0) return undefined
  // 面构件的 `end='j'` 对应 `corners[2]`（v6 `points[last]`），与迁移同一口径。
  const index =
    end === 'i'
      ? 0
      : memberKinds.get(memberId) === 'surface'
        ? Math.min(2, positions.length - 1)
        : positions.length - 1
  return positions[index]
}

/** 结转内部连接点所需的上下文（见 `toV7PreservingJoints`）。 */
interface InteriorCarryInput {
  readonly memberId: number
  readonly joints: readonly number[]
  readonly previousMembers: ReadonlyMap<number, DocumentMemberV7>
  readonly previousJoints: ReadonlyMap<number, Joint>
  readonly finalById: ReadonlyMap<number, Joint>
  readonly finalByCoord: ReadonlyMap<string, number>
  readonly addFinalJoint: (id: number, coords: Point3, name?: string) => void
  readonly jointAtCoords: (coords: Point3) => number
  readonly target: Record<string, unknown>
}

/**
 * 把上一版 v7 里该构件的内部连接点结转到新文档（v6 形状装不下它们）。
 *
 * @throws 任一内部点不在新几何的直线段内部时抛出（整体拒绝这次编辑）
 */
function carryInteriorJoints(input: InteriorCarryInput): void {
  const old = input.previousMembers.get(input.memberId)
  const oldInterior: unknown = old === undefined ? undefined : old['interiorJoints']
  if (!Array.isArray(oldInterior) || oldInterior.length === 0) return
  const startJoint = input.joints[0]
  const endJoint = input.joints[input.joints.length - 1]
  const start = startJoint === undefined ? undefined : input.finalById.get(startJoint)?.coords
  const end = endJoint === undefined ? undefined : input.finalById.get(endJoint)?.coords
  if (start === undefined || end === undefined) {
    throw new Error(
      `构件 ${input.memberId} 的几何变更被拒绝：它带有内部连接点，但新几何读不出两端坐标` +
        '（构件两端缺失或 joint 引用非法）。本次改动已整体回滚，文档与撤销栈都没有变化。',
    )
  }
  const carried: { readonly id: number; readonly t: number }[] = []
  for (const entry of oldInterior) {
    if (typeof entry !== 'number') continue
    const previousJoint = input.previousJoints.get(entry)
    if (previousJoint === undefined) continue
    const placement = segmentPlacement(previousJoint.coords, start, end)
    const problem = interiorJointPlacementError(
      input.memberId,
      previousJoint,
      start,
      end,
      placement,
    )
    if (problem !== undefined) throw problem
    // 目标 joint：该坐标已有 final joint 就共用；否则沿用旧 id（没有就复用旧号/发新号）。
    const key = nodeKey(previousJoint.coords, NODE_SNAP_TOLERANCE)
    let jointId = input.finalByCoord.get(key)
    if (jointId === undefined) {
      jointId = previousJoint.id
      input.addFinalJoint(previousJoint.id, previousJoint.coords, previousJoint.name)
    }
    if (carried.some((item) => item.id === jointId)) continue
    carried.push({ id: jointId, t: placement?.t ?? 0 })
  }
  if (carried.length === 0) return
  carried.sort((left, right) => left.t - right.t)
  input.target['interiorJoints'] = carried.map((item) => item.id)
}

/** v6 候选文档里参与 `nextId` 高水位的最大实体 id（与 Phase 1 迁移同一清单）。 */
function maxV6EntityId(document: ProjectDocument): number {
  let max = 0
  const collections: readonly (readonly unknown[] | undefined)[] = [
    document.members,
    document.frameSections,
    document.surfaceSections,
    document.materials,
    document.groups,
    document.supports,
    document.links,
    document.rigidLinks,
    document.patterns,
    document.timeFunctions,
    document.massSources,
    document.responseSpectra,
  ]
  for (const collection of collections) {
    if (!Array.isArray(collection)) continue
    for (const entry of collection) {
      const id: unknown = isRecord(entry) ? entry['id'] : undefined
      if (typeof id === 'number' && Number.isInteger(id) && id > max) max = id
    }
  }
  return max
}

/**
 * 删构件之后**仍要保留的结点坐标**（写进候选文档的 `isolatedNodes`）。
 *
 * v7 的语义是"没有构件引用的 joint 就是孤立结点"：删掉一根梁不应该把它的
 * 结点一起回收——否则再画回来会拿到新 id，编组 / 结果绑定 / AI 引用全部失效。
 * v6 视图只能用 `isolatedNodes` 表达"这里有一个不属于任何构件的结点"，所以
 * 删除入口显式把它们补进去（换算函数不做隐式保留：撤销一次新建构件也不该
 * 留下结点）。
 *
 * @param document  删除**之后**的候选文档（已减去被删构件）
 * @param points    被删构件引用过的坐标（含内部连接点的坐标）
 * @returns 追加后的 `isolatedNodes`；没有可保留的点时返回 `undefined`
 */
function isolatedNodesAfterMemberRemoval(
  document: ProjectDocument,
  points: readonly Point3[],
): readonly Point3[] | undefined {
  if (points.length === 0) return undefined
  const existing = document.isolatedNodes ?? []
  const known = new Set(existing.map((point) => nodeKey(point)))
  // 仍被其它对象引用的坐标不算孤立：留着它会让"这个点已经属于某根构件"变成两处记录。
  const referenced = new Set<string>()
  for (const member of document.members) {
    for (const list of [member.points, member.corners, member.vertices]) {
      if (!Array.isArray(list)) continue
      for (const point of list) if (isPoint3(point)) referenced.add(nodeKey(point))
    }
  }
  for (const link of document.links ?? []) {
    if (!Array.isArray(link.positions)) continue
    for (const point of link.positions) if (isPoint3(point)) referenced.add(nodeKey(point))
  }
  for (const rigidLink of document.rigidLinks ?? []) {
    if (!Array.isArray(rigidLink.positions)) continue
    for (const point of rigidLink.positions) if (isPoint3(point)) referenced.add(nodeKey(point))
  }
  for (const group of document.groups ?? []) {
    if (!Array.isArray(group.nodeRefs)) continue
    for (const point of group.nodeRefs) if (isPoint3(point)) referenced.add(nodeKey(point))
  }

  const next = [...existing]
  for (const point of points) {
    if (!isPoint3(point)) continue
    const key = nodeKey(point)
    if (known.has(key) || referenced.has(key)) continue
    known.add(key)
    next.push([point[0], point[1], point[2]])
  }
  return next.length === existing.length ? undefined : next
}

/** 一根 v6 构件引用过的全部坐标（`points / corners / vertices` 的并集，去重保序）。 */
function memberControlPoints(member: DocumentMember): readonly Point3[] {
  const seen = new Set<string>()
  const points: Point3[] = []
  for (const list of [member.points, member.corners, member.vertices]) {
    if (!Array.isArray(list)) continue
    for (const point of list) {
      if (!isPoint3(point)) continue
      const key = nodeKey(point)
      if (seen.has(key)) continue
      seen.add(key)
      points.push(point)
    }
  }
  return points
}


/**
 * 进程级的修订号发号器。
 *
 * 为什么不是每个仓库从 0 开始：读路径的派生缓存以 `(工作区, revision)` 为键
 * （见 `examples/bio-demo-web/src/derivation-cache.ts`）。**打开 / 撤销 / 重做 /
 * 切换工作区都是"新建一个仓库"**（`StructModelStore.open` 换 store），若每个
 * 仓库的 revision 都从 1 数起，另一份文档在同一个工作区里会拿到相同的键，
 * 缓存就会把旧 IR 当成新文档的答案——这正是必须避免的静默错误。
 *
 * 进程级发号器让任何两个仓库实例的 revision 都不可能相同：同一进程里
 * `revision` 就是"这份文档状态"的全局唯一版本号，跨仓库也不会撞键。
 */
let revisionSequence = 0

/** 下一个全局唯一的修订号（只增不减）。 */
function nextRevision(): number {
  revisionSequence += 1
  return revisionSequence
}

/* ── 诊断计数器（Phase 7） ─────────────────────────────────────────
 *
 * 两个数字让"编辑路径不再整份换算 / 一次编辑只派生一次"成为**可断言的
 * 事实**，而不是注释里的承诺：10 万构件上一次换算约 1 s，回归时用户能感觉
 * 到慢，但测试看不到。计数器只增不减、进程级；生产路径的读者是测试与诊断。
 */
let v6EditConversionTotal = 0
let derivationCallTotal = 0

/** `toV7PreservingJoints`（v6 编辑换算）累计调用次数。 */
export function v6EditConversionCount(): number {
  return v6EditConversionTotal
}

/** `StructModelStore.derive()` 累计调用次数（跨实例）。 */
export function derivationCallCount(): number {
  return derivationCallTotal
}


/* ═══════════════ v7 编辑面：模块级辅助（Phase 7） ═══════════════ */

/** v7 构件定义（`DocumentMemberV7` 去掉 id）：编辑路径只给 joints 引用。 */
export type MemberV7Definition = Omit<DocumentMemberV7, 'id'>

/**
 * v7 构件更新补丁：只给出要改的键。
 *
 * `null` 与 `undefined` 都表示**删除该可选字段**（与 v6 `MemberDefinitionPatch`
 * 的合并规则一致：界面"清空 beta"写 `{ beta: null }`）。
 */
export type MemberV7Patch = {
  readonly [K in keyof MemberV7Definition]?: MemberV7Definition[K] | null
}

/**
 * v7 文档的实体 id 高水位（构件 / 截面 / 材料 / 编组 / 支座 / 刚性连接 /
 * 样式 / 时程函数 / 质量源 / 反应谱）。
 *
 * 与 `maxEntityId` 的区别：v7 把 Link 并进 `members`、没有 `links` 字段，
 * 且支座 / 刚性连接 / 编组都是 v7 形状；这里按 `ProjectDocumentV7` 的实际
 * 集合读，**不经过 v6 视图**（避免发号前先做一次 O(M) 投影）。
 */
function maxV7EntityId(document: ProjectDocumentV7): number {
  const collections: readonly (readonly { readonly id: number }[])[] = [
    document.members,
    document.frameSections,
    document.surfaceSections,
    document.materials,
    document.groups,
    document.supports,
    document.rigidLinks ?? [],
    document.patterns,
    document.timeFunctions ?? [],
    document.massSources ?? [],
    document.responseSpectra ?? [],
  ]
  let max = 0
  for (const collection of collections) {
    for (const entity of collection) {
      if (Number.isInteger(entity.id) && entity.id > max) max = entity.id
    }
  }
  return max
}

/** v7 构件定义写入前的规范化（与 v6 `normalizeMemberDefinition` 同规则）。 */
function normalizeMemberV7Definition(definition: MemberV7Definition): MemberV7Definition {
  let next = definition
  if (next.segments === 1) {
    const { segments: _segments, ...rest } = next
    void _segments
    next = rest
  }
  if (next.interiorJoints !== undefined && next.interiorJoints.length === 0) {
    const { interiorJoints: _interior, ...rest } = next
    void _interior
    next = rest
  }
  return next
}

/**
 * 把补丁合并到 v7 构件上（`null` / `undefined` = 删除可选键）。
 *
 * 合并规则与 v6 `applyMemberPatch` **同一条**：补丁的键集由类型层限定，
 * 合并结果的引用随后仍要过 `#assertMemberV7Definition`，所以这里只做形状合并。
 */
function applyMemberV7Patch(
  previous: DocumentMemberV7,
  patch: MemberV7Patch,
): MemberV7Definition {
  const merged: Record<string, unknown> = { ...previous }
  delete merged['id']
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete merged[key]
    else merged[key] = value
  }
  // 安全断言：键集由 `MemberV7Patch` 限定为 DocumentMemberV7 的字段，
  // 合并结果随后仍过入口守卫（与 v6 `applyMemberPatch` 同一收口方式）。
  return merged as unknown as MemberV7Definition
}

/**
 * 某个 joint 作为**构件端点**的锚点（v6 的 member-end 口径）。
 *
 * 用途：v7 的结点荷载 / 强制位移只给 `joint`，但既有入口守卫
 * （`#assertLoadEntry`）与派生仍按 `(member, end)` 校验荷载语义。这里把
 * joint id 翻译回"引用它的构件端点"——**不复制坐标、不做容差查找**：
 * 两个坐标重合、身份不同的 joint（`splitJoint` 之后）必须落到各自的身份上。
 *
 * 面的 `end: 'j'` 按 v6 的锚点口径取 `corners[2]`（= `joints[2]`），
 * 与 `memberAnchorPoints` / 显示层同一公式。
 */
function memberEndpointOfJoint(
  document: ProjectDocumentV7,
  jointId: number,
  options: { readonly preferFrame?: boolean } = {},
): { readonly member: number; readonly end: MemberEnd } | undefined {
  const candidates =
    options.preferFrame === true
      ? document.members.filter((member) => member.kind === 'frame')
      : document.members
  for (const member of candidates) {
    const first = member.joints[0]
    const last =
      member.kind === 'surface' ? member.joints[2] : member.joints[member.joints.length - 1]
    if (first === jointId) return { member: member.id, end: 'i' }
    if (last === jointId) return { member: member.id, end: 'j' }
  }
  return undefined
}

/**
 * 结构模型仓库。
 *
 * 持有三样东西：
 *  1. **工程模型**（完整 `ProjectDocument`）——资产，长期维护；
 *  2. **纵向依赖图**——"改什么会让什么失效"；
 *  3. **撤销栈**——操作可回滚。
 *
 * 后两者用核心提供的**通用机制**（`DependencyGraph` / `CommandStack`），
 * 而"什么依赖什么""命令是什么"由本包（结构专业）定义。
 * 这正是 [ADR-0006](../../../docs/adr/0006-vertical-recompute-horizontal-reconciliation.md)
 * 的"机制归核心、语义归专业"。
 *
 * ## 文档是唯一真相
 *
 * 仓库内部只保存一份文档：**v7**（`ProjectDocumentV7`，joints 一等实体，
 * 见 `docs/schema-v3-joints-refactor-plan.md` §3）。构件、截面、材料、分组、
 * 荷载样式/工况/组合、`nextId` / `nextJointId` 都从它读、往它写；派生结果（IR）
 * 与求解结果**不进文档**（ADR-0017 §一）：结果过期后仍然"看起来有效"是工程
 * 软件里最危险的一类静默错误。
 *
 * 既有的读/写入口（`members()` / `snapshot()` / 各类 `add*` / `update*`）仍按
 * **v6 形状**工作：`snapshot()` 把 v7 投影回 v6；传统编辑入口把 v6 候选换算回
 * v7（保留 joint id）。两层之间只有 `#v6` 一个换算点（Phase 3 切换派生层时删除）。
 *
 * 注意依赖图是**纵向**的（同专业内部）：改一根梁的截面，
 * 只让这根梁派生的单元与整体结果失效，与别的专业无关。
 */
export class StructModelStore {
  readonly name: string
  readonly rules: DerivationRules
  /** 纵向依赖图。 */
  readonly graph = new DependencyGraph<string>()
  /** 撤销栈。 */
  readonly commands = new CommandStack()

  /**
   * 内部文档：**v7**（joints 一等实体，{@link ProjectDocumentV7}）。
   *
   * Phase 2 起仓库以 v7 为唯一真相：构件只存 `joints` 引用、支座 / 结点荷载 /
   * 编组 / 刚性连接都按 joint id 引用。对外（`snapshot()`、派生层、HTTP 层、
   * 客户端）仍是 v6 形状，见 {@link StructModelStore.snapshot} 与 `#v6` 视图。
   */
  #doc: ProjectDocumentV7
  /**
   * v7 文档的 **v6 视图**（{@link toV6View} 的结果或等价的 v6 候选），按文档状态缓存。
   *
   * 为什么缓存：投影是 O(M)（10 万构件实测约 0.35 s），而 `snapshot()`、
   * `members()`、派生层在**每次编辑**之后都会读到它。没有缓存时，一次编辑会在
   * 投影上多花一份 O(M)；缓存后同一文档状态只投影一次（写入点替换缓存）。
   *
   * 传统编辑路径（`this.#v6 = …`）直接把算好的 v6 候选写进这里：候选本身就是
   * 新 v7 的 v6 编码，省掉一次投影；这也让**打开一份畸形文档后再编辑**时保留
   * v7 装不下的原始条目（例如坏锚点的支座）——它们不会被静默丢掉。
   */
  #view: ProjectDocument | undefined
  #derived: DerivationResult | undefined
  /**
   * 文档状态的单调修订号（见文件头的 {@link nextRevision} 与
   * {@link StructModelStore.revision}）。
   *
   * 只在**文档真的可能变**的地方换号（从进程级发号器取）：
   * 命令执行、撤销、重做、事务提交；新建仓库时也取一个新号。
   * 用发号器而不是仓库内 `+1`，是为了让"另一个仓库编辑后的号"与
   * "新仓库的初始号"也绝不会相同——否则撤销/打开另一份文档会撞上旧缓存键。
   */
  #revision = nextRevision()
  /**
   * 正在收集的事务子命令；`undefined` 表示当前不在事务里。
   *
   * 事务不复制文档、也不新建仓库：它只是把子命令的执行结果收集成一条命令，
   * 因此事务内的所有编辑仍然走与平时**同一套**校验与发号逻辑。
   */
  #batch: CommandEntry[] | undefined
  /** 已登记的依赖图边，重建前要先按它解除（`DependencyGraph` 没有 clear-edges）。 */
  #graphEdges: (readonly [id: string, dependency: string])[] = []
  /**
   * 打开时发现的全部 error（仅 `editable` 且存在 error 时非空）。
   *
   * 保存的是**打开那一刻**的快照：`derive()` 的拒绝消息要逐条列出它们，
   * 而不是每次重新校验（重新校验会得出"编辑后是否已经修好"的第二个结论，
   * 与是否允许分析变成两套真相）。
   */
  #blockedIssues: readonly DocumentIssue[] = []
  /** 是否"只能编辑、不能分析"（editable 且打开时存在 error）。 */
  #analysisBlocked = false

  constructor(model: StructModel, rules: DerivationRules = DEFAULT_RULES) {
    // `StructModel` 是类型层的承诺；运行时的入口仍可能来自手改 JSON / 插件。
    // 先挡掉 `null` 与标量，避免在 `model.members` 上抛原生 TypeError。
    if (!isRecord(model)) {
      throw new Error(
        `document-malformed: 工程模型必须是对象（实际 ${describeValue(model)}）；` +
          '请传入 { name, members, … } 形式的文档或最小模型。',
      )
    }
    // `isProjectDocument` 是 v6 的类型守卫，所以先按运行时字段判版本：
    // v7 输入原样接收（未来的持久化直读 / 测试直接喂 v7），v6 走换算。
    const declaredVersion: unknown = (model as { readonly formatVersion?: unknown }).formatVersion
    if (declaredVersion === FORMAT_VERSION_V7) {
      this.#doc = model as unknown as ProjectDocumentV7
    } else if (isProjectDocument(model)) {
      // 内存里已经是 v6：换算到 v7（没有"上一版"，全部发新号），视图用输入本身。
      this.#view = model
      this.#doc = toV7PreservingJoints(model, undefined)
    } else {
      const normalized = normalizeDocument(model)
      this.#view = normalized
      this.#doc = toV7PreservingJoints(normalized, undefined)
    }
    this.name = this.#doc.name
    this.rules = rules
    // 构造时尝试派生一次，让依赖图立刻可用。
    // 若文档当前不可派生（例如引用不完整），依赖图**保持零边**，但这不是永久状态：
    // `derive()` 成功后会先清边再重建（见 `#rebuildGraph`），
    // 所以修好引用后，下一次成功派生就会恢复 `member → element → result` 的失效链。
    try {
      this.derive()
    } catch {
      // 失败原因保留给显式调用 `derive()` 时的同一条错误；不要在构造器里吞掉提示。
    }
  }

  /**
   * 文档状态的**单调修订号**。
   *
   * 语义：同一个仓库实例内，只要这个数没变，说明**文档一个字节都没变**；
   * 变了一次，就说明文档可能变了。它同时是**进程内全局唯一**的文档状态身份
   * （两个仓库不会拿到同一个号）。读路径的派生缓存以它为键
   * （见 `examples/bio-demo-web/src/derivation-cache.ts`），因此它必须在
   * 每一个改变文档的入口 +1：
   *
   *  - 命令执行（普通编辑）：+1；
   *  - 撤销 / 重做：各 +1（撤销本身也是对"当前文档状态"的修改）；
   *  - 事务提交：整批只 +1（一次用户动作 = 一次文档版本）；
   *  - 打开 / 替换文档：新仓库从进程级发号器取号，绝不会与旧仓库相同。
   *
   * 为什么不复用依赖图 / `derived` 的失效标记：那两者回答的是"哪部分要重算"，
   * 而缓存键需要的是"这份文档状态的身份"，两者粒度不同（改一根梁与整份替换
   * 都可能只让 `result` 失效，但文档版本显然不同）。
   */
  get revision(): number {
    return this.#revision
  }

  /**
   * 打开一份已有文档——**严格模式**，等价于 `open(document, { mode: 'strict' })`。
   *
   * 打开前做两道检查（错误码/文案与 `validateProjectDocument` 一致）：
   *  1. `assertOpenable`：对象根、`formatVersion`、`units: 'SI'`、顶层集合是数组；
   *  2. `validateProjectDocument`：**任何 `error` 级问题都拒绝打开**（重复 id、
   *     悬空引用、`nextId` 水位过小…）。`warning` 不挡——缺特化插件、旧约定版本
   *     仍应能只读查看（ADR-0017 §五）。
   *
   * 与构造函数不同：**不做任何补齐**。文档里的 `guid`、`conventions`、
   * `nextId` 原样保留，`from(snapshot(store))` 才能稳定往返。
   *
   * **拒绝不可自洽的文档**。需要打开**有 error 的文档**以修复时，改用
   * `open(document, { mode: 'editable' })`——它返回的仓库禁止 `derive()`，
   * 但编辑 API 照常可用（理由见 `open` 的 JSDoc：**要修文档必须先能打开**）。
   *
   * @throws 文档不可开或存在 error 级问题时抛出，消息列出全部 error 的 code + message。
   */
  static from(document: unknown, rules: DerivationRules = DEFAULT_RULES): StructModelStore {
    return StructModelStore.#openWith(document, rules, 'strict').store
  }

  /**
   * 打开一份已有文档，可选择**宽松打开**（editable）用于修复坏文档。
   *
   * ## 为什么 error 要"拦算不拦开"
   *
   * 文档里的 error（重复 id、悬空引用、`nextId` 水位…）绝大多数是**内容问题**，
   * 用户必须打开文档才能改。若连打开都拒绝，就形成"文档坏了 → 打不开 →
   * 永远修不了"的死锁（ADR-0017 §五 已确立"降级打开而不是打不开"的方向）。
   * 但带着 error 派生/求解会按错误输入算出结果，属于最危险的静默错误，
   * 所以 editable 的取舍是：**允许打开、禁止分析**——`derive()` 显式失败并列出
   * 全部 error；`addMember` / `updateMember` / `removeX` 等编辑照常可用。
   *
   * 只有**文件层**不可解释的三种 error（`document-malformed` /
   * `format-version-unsupported` / `units-unsupported`）在 editable 下仍拒绝：
   * 那不是"内容写错了"，而是这份数据根本不是本程序能解释的文档，进编辑器
   * 也改不了（见 `FILE_LEVEL_ERROR_CODES`）。判断按 code 白名单，不按 severity
   * 或数量猜——新增内容层 error 码时自动可编辑。
   *
   * 严格模式与 `from` 逐位一致（连拒绝消息都相同）。
   *
   * editable 打开后是否恢复可分析，由**重新打开**决定：修好后用
   * `open(store.snapshot(), { mode: 'editable' })` 重新校验。本入口刻意不做
   * 原地 `revalidate()`：那会让"当前是否可分析"出现两个判定口径。
   *
   * @param document 待打开数据；可以是运行时读入的、类型系统之外的畸形对象
   * @param options 打开策略；缺省 `{ mode: 'strict' }`
   * @throws 文档不可开、文件层 error、或严格模式下存在任何 error 时抛出。
   */
  static open(document: unknown, options: OpenOptions = {}): OpenResult {
    // 第二参数来自运行时调用方，先挡掉 `null` / 标量，避免在 `options.mode` 上抛原生 TypeError。
    if (!isRecord(options)) {
      throw new Error(
        `打开选项必须是对象（实际 ${describeValue(options)}）；` +
          "请传入 { mode: 'strict' | 'editable' }，或省略该参数。",
      )
    }
    const mode: unknown = options['mode'] ?? 'strict'
    if (mode !== 'strict' && mode !== 'editable') {
      throw new Error(
        `打开模式 ${describeValue(mode)} 不受支持；可用值：` +
          "'strict'（缺省，存在 error 时拒绝）与 'editable'（允许打开、禁止分析）。",
      )
    }
    return StructModelStore.#openWith(document, DEFAULT_RULES, mode)
  }

  /**
   * `from` / `open` 的共同实现。
   *
   * 校验只跑一次，严格模式的拒绝消息复用 `from` 的历史文案；`issues` 原样
   * 返回（严格模式下只剩 warning，editable 下可能含 error）。
   */
  static #openWith(
    document: unknown,
    rules: DerivationRules,
    mode: 'strict' | 'editable',
  ): OpenResult {
    // 版本迁移（ADR-0028）：**工作台打开的唯一入口**也是这里（`Workbench.open`
    // → `StructModelStore.open`），所以在进 `assertOpenable` 之前先迁移 v4 文档。
    // v5 幂等原样返回；更早的版本仍由 `assertOpenable` 显式拒绝。
    // 迁移 issue 并进 `issues`，调用方（打开响应 / 问题面板）能看到哪些构件被
    // 改名、哪些 brace/truss 补了只受轴力释放、哪些文档因此需要重算。
    const migrated = migrateOpenDocument(document)
    const migratedDocument: unknown = migrated.document
    assertOpenable(migratedDocument)
    const issues = [...migrated.issues, ...validateForOpen(migratedDocument)]
    const errors = issues.filter((issue) => issue.severity === 'error')

    if (mode === 'strict') {
      if (errors.length > 0) throw consistencyError(errors)
      return {
        // 断言说明：`migratedDocument` 已由 `assertOpenable` 收窄为 v6 / v7 文档；
        // `StructModel` 是 v6 的"最小可开形状"。构造函数自己按 `formatVersion`
        // 分派（v7 直接接收，v6 走 `toV7PreservingJoints`），所以这里的断言只
        // 用于过类型检查，不改变运行时守卫。
        store: new StructModelStore(migratedDocument as unknown as StructModel, rules),
        issues,
        analysisBlocked: false,
      }
    }

    // editable：只放宽内容层 error；文件层 error 说明数据不可解释，照样拒绝。
    const fileLevelErrors = errors.filter((issue) => FILE_LEVEL_ERROR_CODES.has(issue.code))
    if (fileLevelErrors.length > 0) throw fileLevelError(fileLevelErrors)

    // 同 strict 分支：v6 / v7 都已在 `assertOpenable` 里收窄，构造函数按版本分派。
    const store = new StructModelStore(migratedDocument as unknown as StructModel, rules)
    // 构造函数总会尝试派生一次（新建路径需要），这里把那次派生的残留撤掉，
    // 保证"只能编辑"的仓库不带任何看似可用的分析态。
    if (errors.length > 0) store.#enterAnalysisBlocked(errors)
    return { store, issues, analysisBlocked: errors.length > 0 }
  }

  /**
   * 当前文档的 **v6 视图快照**（浅拷贝）——**只含文档层**：没有 IR、没有求解结果、
   * 没有派生缓存。调用方可以把它直接存盘；再 `StructModelStore.from(snapshot)`
   * 打开应得到等价模型。
   *
   * Phase 2 起仓库内部是 v7（joints 一等实体，见 `#doc`）；本方法把同一份状态
   * 以**旧的 v6 形状**交出，让派生层 / HTTP 层 / 客户端 / AI 工具不必同步改造：
   * joints 投影回 `points / corners / vertices`、joint 锚点投影回 `member-end`、
   * `jointIds` 投影回 `nodeRefs`、无构件引用的 joint 投影回 `isolatedNodes`。
   *
   * 投影是 O(M)，所以按**文档状态**缓存（`#view`）：同一文档状态内反复
   * `snapshot()` 复用同一份视图（10 万构件只投影一次，实测约 0.35 s）；
   * 文档一变（编辑 / 撤销 / 重做）缓存立即失效。传统编辑路径更进一步：
   * 候选 v6 文档本身就是新 v7 的 v6 编码，直接作为视图，省掉那次投影。
   *
   * ⚠️ 返回的是新对象，但里面的数组与实体对象仍与仓库共享：
   * 调用方**不得修改**返回对象或其嵌套值（文档层按不可变数据处理）。
   * 需要独立副本时自行 `structuredClone` / JSON 往返。
   *
   * @deprecated Phase 2 的过渡入口：新代码应直接消费 v7（`joints()` /
   * `memberJoints()` / `memberInteriorJoints()`）。Phase 3 切换派生层后删除。
   */
  snapshot(): ProjectDocument {
    return { ...this.#v6 }
  }

  /**
   * 当前文档的 **v7 文档**（joints 一等实体）——**显示路径的唯一出口**。
   *
   * 与 {@link snapshot} 的关系：`snapshot()` 返回 v6 视图（编辑端点 / 派生层
   * 的过渡口径）；本方法直接交出仓库内部的 v7 文档，`/api/state` 的
   * `projectDocument` 与 `/api/struct/state` 的 `document` 都读它。显示路径
   * **不得**再经过 `toV6View` 投影：v7 的 `interiorJoints`、`joints` 一等实体
   * 会在投影里丢失（`toV6View` 自己也会报 `view-interior-joints-unsupported`）。
   *
   * ⚠️ 返回的是内部对象（不是副本）：调用方**只读**，不得修改。需要独立副本
   * 的服务出口（例如工作台 `documentV7()`）自行 `structuredClone`。
   */
  documentV7(): ProjectDocumentV7 {
    return this.#doc
  }

  /* ─────────────── v6 视图（Phase 2 的过渡口径） ─────────────── */

  /**
   * **v6 视图**：仓库里所有既有读写路径（构件 / 支座 / 荷载 / 编组 / 派生 /
   * 撤销栈）看到的口径。
   *
   * 读：命中当前文档状态的缓存直接返回；否则用 {@link toV6View} 从 v7 投影一次
   * （joints → `points / corners / vertices`，joint 锚点 → `member-end`，
   * `jointIds` → `nodeRefs`，无构件引用的 joint → `isolatedNodes`）。
   *
   * 写：把 v6 候选**换算回 v7**（{@link toV7PreservingJoints}，保留 joint id），
   * 并把候选本身作为新视图——候选已经是新 v7 的 v6 编码，省掉一次 O(M) 投影。
   *
   * 为什么要有这层：`derive.ts` / HTTP 层 / 客户端 / 158 个既有测试只认 v6
   * （Phase 3 才切派生层）。这里是**唯一**的 v6 ↔ v7 边界，Phase 6 删除。
   */
  get #v6(): ProjectDocument {
    const cached = this.#view
    if (cached !== undefined) return cached
    const projected = toV6View(this.#doc)
    this.#view = projected
    return projected
  }

  set #v6(next: ProjectDocument) {
    // 先换算（可能因内部连接点偏离直线而拒绝），成功后才改状态：
    // 失败的命令不会留下"文档已改、命令没入栈"的半截状态。
    this.#doc = toV7PreservingJoints(next, this.#doc)
    this.#view = next
  }

  /**
   * 直接写入 v7 文档（joint 操作与 joint → v6 的重投影走这条）。
   *
   * 写入后 v6 视图**失效**：下一次读（`snapshot()` / 派生）会重新
   * {@link toV6View} 投影一次。传统编辑路径不走这里（它自带 v6 候选，见 `#v6`）。
   */
  #setV7(next: ProjectDocumentV7): void {
    this.#doc = next
    this.#view = undefined
  }

  /**
   * 把多条编辑合并成**一条命令 / 一次撤销步**——事务边界。
   *
   * ## 为什么需要它
   *
   * 一次参数化生成会同时改材料、截面、构件、支座与荷载样式，每类实体各有自己的
   * 编辑入口。若直接依次调用，撤销栈里会多出几十上百条命令：用户按一次撤销只退回
   * 最后一步，"生成"这个概念在界面上根本不存在。事务把这一批编辑收进同一条命令，
   * 撤销一次即回到生成前。
   *
   * ## 语义
   *
   * - 子命令**立即执行**（不是先攒后执行）：后续编辑依赖前面分配的 id 与当前文档；
   * - 任一步失败 → 已执行的部分按**逆序回滚**，然后原样抛出该错误；
   * - 全部成功 → 子命令合成一条命令入栈；空事务（一条子命令都没有）**不占撤销步**；
   * - 撤销按逆序、重做按正序，与 {@link CommandStack} 的普通命令一致。
   *
   * 事务只在**本对象**上生效：事务内调用其它仓库实例不受影响。
   * 事务进行中禁止再次调用 `transaction`（嵌套的撤销分组语义不明确），
   * 也禁止 `undo` / `redo`（会把事务外的历史一起翻动）。
   *
   * @throws 事务已在进行中、或 `mutate` 内任一步编辑失败时抛出；失败后文档与
   *         撤销栈都回到调用前。
   */
  transaction(label: string, mutate: (store: StructModelStore) => void): void {
    if (this.#batch !== undefined) {
      throw new Error(
        'transaction 不支持嵌套：当前已经在一个事务里。' +
          '请把内层事务的编辑直接写在外层 mutate 中（撤销分组按最外层一次性提交）。',
      )
    }
    if (typeof label !== 'string' || label.trim().length === 0) {
      throw new Error('事务必须有非空的 label：它会在撤销栈里显示，空描述会让用户不知道撤的是什么。')
    }

    const parts: CommandEntry[] = []
    this.#batch = parts
    try {
      mutate(this)
    } catch (error) {
      for (let index = parts.length - 1; index >= 0; index--) {
        parts[index]?.revert()
      }
      throw error
    } finally {
      this.#batch = undefined
    }

    if (parts.length === 0) return
    this.commands.run(appliedCommand(label, parts))
    // 整批只换一次号：事务是"一次用户动作"，读路径的缓存不能因为内部拆成
    // N 条子命令就认为文档换了 N 个版本（否则一次批量编辑会让派生结果反复失效）。
    this.#revision = nextRevision()
  }

  /**
   * 执行一条编辑命令：普通模式下入撤销栈，事务模式下先执行、收集待提交。
   *
   * 唯一的执行入口，保证"事务里的编辑"与"普通编辑"走完全相同的校验/发号路径——
   * 两套入口迟早会分叉出"事务里少校验一次"这类漏洞。
   */
  #runCommand(entry: CommandEntry): void {
    if (this.#batch === undefined) {
      this.commands.run(entry)
      // 命令已执行并入栈：文档状态换了，读路径的派生缓存必须知道。
      this.#revision = nextRevision()
      return
    }
    entry.execute()
    this.#batch.push(entry)
  }

  /** 全部构件。 */
  members(): readonly StructMember[] {
    return this.#v6.members
  }

  /** 按 id 取构件（`get` 是既有调用点的名字，保留）。 */
  get(id: number): StructMember | undefined {
    return findBy(this.#v6.members, id)
  }

  /** 全部框架截面定义。 */
  frameSections(): readonly FrameSectionDef[] {
    return this.#v6.frameSections
  }

  /** 全部面截面定义。 */
  surfaceSections(): readonly SurfaceSectionDef[] {
    return this.#v6.surfaceSections
  }

  /** 按 id 取框架截面。 */
  getFrameSection(id: number): FrameSectionDef | undefined {
    return findBy(this.#v6.frameSections, id)
  }

  /** 按 id 取面截面。 */
  getSurfaceSection(id: number): SurfaceSectionDef | undefined {
    return findBy(this.#v6.surfaceSections, id)
  }

  /**
   * 按类别 + id 取截面定义。
   *
   * 唯一入口：调用方**必须**先知道要哪一类（通常来自构件 `kind` 或界面上的
   * 两个入口）。给一个不分类别的 `getSection(id)` 会让"框架构件取到面截面"
   * 重新变成可能——那正是拆成两个集合要消灭的错误（ADR-0045）。
   */
  sectionById(category: 'frame', id: number): FrameSectionDef | undefined
  sectionById(category: 'surface', id: number): SurfaceSectionDef | undefined
  sectionById(
    category: SectionCategory,
    id: number,
  ): FrameSectionDef | SurfaceSectionDef | undefined
  sectionById(
    category: SectionCategory,
    id: number,
  ): FrameSectionDef | SurfaceSectionDef | undefined {
    return category === 'frame' ? this.getFrameSection(id) : this.getSurfaceSection(id)
  }

  /** 构件 `kind` 对应的截面类别（`solid` 返回 `undefined`）。 */
  sectionCategoryOf(memberId: number): SectionCategory | undefined {
    const member = this.get(memberId)
    return member === undefined ? undefined : sectionCategoryOfMemberKind(member.kind)
  }

  /** 全部材料定义。 */
  materials(): readonly MaterialDef[] {
    return this.#v6.materials
  }

  /** 按 id 取材料定义。 */
  getMaterial(id: number): MaterialDef | undefined {
    return findBy(this.#v6.materials, id)
  }

  /** 全部分组。 */
  groups(): readonly Group[] {
    return this.#v6.groups
  }

  /** 按 id 取分组。 */
  getGroup(id: number): Group | undefined {
    return findBy(this.#v6.groups, id)
  }

  /** 全部荷载样式（`样式 → 工况 → 组合` 的第一级）。 */
  patterns(): readonly LoadPattern[] {
    return this.#v6.patterns
  }

  /** 按 id 取荷载样式。 */
  getPattern(id: number): LoadPattern | undefined {
    return findBy(this.#v6.patterns, id)
  }

  /** 全部荷载工况（只引用样式，不持有荷载）。 */
  cases(): readonly DocumentLoadCase[] {
    return this.#v6.loadCases
  }

  /** 按**名字**取荷载工况（v4 里工况没有实体 id）。 */
  getCase(name: string): DocumentLoadCase | undefined {
    return findByName(this.#v6.loadCases, name)
  }

  /** 全部荷载组合。 */
  combinations(): readonly DocumentLoadCombination[] {
    return this.#v6.loadCombinations
  }

  /** 按**名字**取荷载组合（v4 里组合没有实体 id）。 */
  getCombination(name: string): DocumentLoadCombination | undefined {
    return findByName(this.#v6.loadCombinations, name)
  }

  /** 全部支座。 */
  supports(): readonly Support[] {
    return this.#v6.supports
  }

  /** 按 id 取支座。 */
  getSupport(id: number): Support | undefined {
    return findBy(this.#v6.supports, id)
  }

  /** 全部 Link（两结点之间的线性连接；不是构件，不派生 frame/shell）。 */
  links(): readonly DocumentLink[] {
    return this.#v6.links ?? []
  }

  /** 按 id 取 Link。 */
  getLink(id: number): DocumentLink | undefined {
    return findBy(this.links(), id)
  }

  /** 全部刚性连接（P5.2；自由度相等约束，不是构件、不派生单元）。 */
  rigidLinks(): readonly DocumentRigidLink[] {
    return this.#v6.rigidLinks ?? []
  }

  /** 按 id 取刚性连接。 */
  getRigidLink(id: number): DocumentRigidLink | undefined {
    return findBy(this.rigidLinks(), id)
  }

  /**
   * 全部**孤立结点**（点画锚点；不参与分析，原因见 `ProjectDocument.isolatedNodes`）。
   *
   * 返回空数组而不是 `undefined`：调用方遍历时不必写 `?? []`，也避免"没有键"与
   * "空数组"两种表示在下游分叉。文档里的可选字段语义仍由快照保留。
   */
  isolatedNodes(): readonly Point3[] {
    return this.#v6.isolatedNodes ?? []
  }

  /* ─────────────────────── 几何移动（P7.5） ─────────────────────── */

  /**
   * 移动一个**节点（joint）**——按坐标定位，把所有引用该坐标的对象一起平移。
   *
   * ## 两种入口：按坐标（本命令）与按 id（{@link updateJoint} / `moveJoint(id, coords)`）
   *
   * 本重载保留 v6 时代的**按坐标**语义：坐标簇 = 当前 v6 视图里落在同一
   * `nodeKey` 上的全部引用。它是 AI 工具与既有验收脚本的入口（它们只知道坐标），
   * 一次调用就是"把这个位置的所有引用一起平移"——只改一根构件的端点会让原本
   * 共享的节点裂成两个，用户看到的是"移动了，但梁和柱脱开了"。
   *
   * Phase 2 起内部已有 joint 实体：精确地"只移动一个结点身份"请用
   * `moveJoint(id, coords)`（等价于 {@link updateJoint}）；坐标入口在它之上按
   * 坐标簇做批量平移，两者都在同一条命令栈上。
   *
   * ## 语义
   *
   *  - 按 `nodeKey`（1e-6 m 容差，与派生合并结点同一口径）找 `from` 对应的节点；
   *  - 平移该坐标上的**全部**引用：构件 `points` 端点、面 `corners` 角点、
   *    体块 `vertices` 顶点、`DocumentLink.positions`、`DocumentRigidLink.positions`、
   *    `isolatedNodes`；支座 / 结点荷载锚在构件端点上，随构件一起移动；
   *  - **一条命令 = 一步撤销**；
   *  - 移动前对候选文档做 `validateProjectDocument` 预检：移动会**新引入**
   *    error（零长度构件 / 面退化等）时整条拒绝，不写坏文档。
   *
   * ## 错误
   *
   *  - `from` / `delta` 不是 3 个有限数：显式错误；
   *  - 节点不存在：显式错误并列出可用节点坐标，提示用 `struct.list_joints`；
   *  - 增量全 0：无变化，返回全零计数、不占撤销步。
   *
   * @returns 受影响对象分类计数（口径见 {@link GeometryMoveCounts}）。
   * @throws 参数非法 / 节点不存在 / 移动后文档新出现 error / 预检读不到文档时抛出。
   */
  moveJoint(command: MoveJointCommand): GeometryMoveCounts
  /**
   * 按 **joint id** 移动到新坐标（等价于 {@link updateJoint}）。
   *
   * 与对象形式（按坐标 + 平移量）的区别：id 形式改的是**一个结点身份**，
   * 不会被"同一坐标上的另一个结点"干扰。
   */
  moveJoint(id: number, coords: Point3): void
  moveJoint(commandOrId: MoveJointCommand | number, coords?: Point3): GeometryMoveCounts | undefined {
    if (typeof commandOrId === 'number') {
      if (coords === undefined) {
        throw new Error(
          `按 id 移动结点需要 (id, coords) 两个参数：id = 结点编号，coords = 新坐标 [x, y, z]（米）；` +
            `实际只给了 id=${commandOrId}。按坐标移动请传 { from, delta } 对象。`,
        )
      }
      this.updateJoint(commandOrId, coords)
      return undefined
    }
    const command = commandOrId
    if (!isRecord(command)) {
      throw new Error(
        '移动节点需要 { from, delta } 对象：from = 节点坐标（米），delta = 平移量（米）。',
      )
    }
    const from: unknown = command.from
    if (!isPoint3(from)) {
      throw new Error(
        `移动节点的 from 必须是节点坐标 [x, y, z]（米），实际 ${describeValue(from)}；` +
          '请先用 struct.list_joints 查当前文档的节点坐标，不要猜。',
      )
    }
    assertMoveDelta(command.delta, '移动节点')
    const delta = command.delta

    const before = this.#v6
    const key = nodeKey(from)

    const nextMembers: StructMember[] = []
    const affectedIds: number[] = []
    let points = 0
    for (const member of before.members) {
      const translated = translateMemberGeometry(member, delta, key)
      if (!translated.changed) {
        nextMembers.push(member)
        continue
      }
      nextMembers.push(translated.member)
      affectedIds.push(member.id)
      points += translated.points
    }

    let links = 0
    const nextLinks = (before.links ?? []).map((link) => {
      const positions = translatePositionPair(link.positions, delta, key)
      if (positions === undefined) return link
      links += 1
      return { ...link, positions }
    })

    let rigidLinks = 0
    const nextRigidLinks = (before.rigidLinks ?? []).map((rigidLink) => {
      const positions = translatePositionPair(rigidLink.positions, delta, key)
      if (positions === undefined) return rigidLink
      rigidLinks += 1
      return { ...rigidLink, positions }
    })

    let isolatedNodes = 0
    const nextIsolated = (before.isolatedNodes ?? []).map((point) => {
      if (!isPoint3(point) || !isAtNodeKey(point, key)) return point
      isolatedNodes += 1
      return translatePoint(point, delta)
    })

    const total =
      affectedIds.length + points + links + rigidLinks + isolatedNodes
    if (total === 0) {
      throw new Error(
        `节点 ${formatPoint(from)} 不存在（按结点容差 ${NODE_SNAP_TOLERANCE} m 没有匹配到任何控制点）。` +
          jointHint(before),
      )
    }

    // 零增量是合法调用（"移动 0 m"），但**不占撤销步**、也没有对象真的移动；
    // 节点是否存在仍要判，否则"移动一个不存在的节点"会因为增量为 0 而静默成功。
    if (isZeroDelta(delta)) return emptyMoveCounts()
    const counts: GeometryMoveCounts = {
      members: affectedIds.length,
      points,
      links,
      rigidLinks,
      isolatedNodes,
    }

    const nextDocument: ProjectDocument = {
      ...before,
      ...(affectedIds.length === 0 ? {} : { members: nextMembers }),
      ...(links === 0 ? {} : { links: nextLinks }),
      ...(rigidLinks === 0 ? {} : { rigidLinks: nextRigidLinks }),
      ...(isolatedNodes === 0 ? {} : { isolatedNodes: nextIsolated }),
    }
    const errors = introducedErrors(before, nextDocument)
    if (errors.length > 0) {
      throw geometryMoveRejected(`移动节点 ${formatPoint(from)}`, errors)
    }

    this.#runCommand(
      defineCommand(`移动节点 ${formatPoint(from)}`, () => {
        this.#v6 = nextDocument
        this.#refreshAfterMemberEdit(affectedIds)
        return () => {
          this.#v6 = before
          this.#refreshAfterMemberEdit(affectedIds)
        }
      }),
    )
    return counts
  }

  /**
   * 平移构件——**可撤销**，给"整个模型向上移动 1 m"这种请求一个原子命令。
   *
   * ## 两种范围（由 `ids` 区分）
   *
   *  - **省略 `ids` = 整体平移**：所有构件几何（`points` / `corners` / `vertices`）
   *    + 所有 `links` / `rigidLinks` 端点 + 所有 `isolatedNodes` 一起加增量。
   *    这是"整个模型移动"的**唯一**正确做法；
   *  - **给定 `ids` = 只平移这些构件**：Link / 刚性连接 / 孤立节点**不动**
   *    （它们没有构件身份，移动它们等于替用户改连接）。
   *
   * ## 为什么需要它
   *
   * `update_members` 是"同一补丁批量"，表达不了"每根构件各自的新坐标"；
   * 逐根 `update_member` 拼整体平移会写出 N 步历史、且中途失败留下半移动的
   * 模型。本命令在一次写入里改完全部几何，一步撤销。
   *
   * ## 校验与回滚
   *
   * 与 {@link moveJoint} 同一套预检：移动后**新引入** error（零长度构件 /
   * 面退化）时整条拒绝，文档与撤销栈都不变。`delta` 全 0 返回全零计数。
   *
   * @throws 参数非法 / ids 为空或含未知构件 / 移动后文档新出现 error 时抛出。
   */
  translateMembers(command: TranslateMembersCommand): GeometryMoveCounts {
    if (!isRecord(command)) {
      throw new Error(
        '平移构件需要 { ids?, delta } 对象：delta = 平移量（米）；省略 ids = 整个模型。',
      )
    }
    assertMoveDelta(command.delta, '平移构件')
    const delta = command.delta

    let selected: ReadonlySet<number> | undefined
    const rawIds: unknown = command.ids
    if (rawIds !== undefined) {
      if (!Array.isArray(rawIds) || rawIds.length === 0) {
        throw new Error(
          `平移构件的 ids 必须是非空正整数数组，实际 ${describeValue(rawIds)}；` +
            '要平移整个模型请**省略** ids（空数组不是"什么都不动"）。',
        )
      }
      const ids: number[] = []
      for (const [index, id] of rawIds.entries()) {
        if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
          throw new Error(
            `ids[${index}]=${describeValue(id)} 不是正整数构件 id；请用 struct.get_document 查真实 id。`,
          )
        }
        if (ids.includes(id)) {
          throw new Error(
            `ids[${index}]=${id} 与同一批的另一条重复：一次平移里同一根构件只能出现一次。`,
          )
        }
        ids.push(id)
      }
      const missing = ids.filter((id) => this.get(id) === undefined)
      if (missing.length > 0) {
        throw new Error(
          `平移被拒绝：ids 里有不存在的构件 ${missing.join('、')}（可能已被删除或编号抄错）；` +
            '请先用 struct.get_document 重新定位构件 id。',
        )
      }
      selected = new Set(ids)
    }

    const before = this.#v6
    const nextMembers: StructMember[] = []
    const affectedIds: number[] = []
    let points = 0
    for (const member of before.members) {
      if (selected !== undefined && !selected.has(member.id)) {
        nextMembers.push(member)
        continue
      }
      const translated = translateMemberGeometry(member, delta)
      if (!translated.changed) {
        nextMembers.push(member)
        continue
      }
      nextMembers.push(translated.member)
      affectedIds.push(member.id)
      points += translated.points
    }

    // 子集平移只改构件几何：连接与孤立节点没有构件身份，不能替用户一起挪。
    let links = 0
    let rigidLinks = 0
    let isolatedNodes = 0
    let nextLinks: readonly DocumentLink[] = before.links ?? []
    let nextRigidLinks: readonly DocumentRigidLink[] = before.rigidLinks ?? []
    let nextIsolated: readonly Point3[] = before.isolatedNodes ?? []
    if (selected === undefined) {
      nextLinks = (before.links ?? []).map((link) => {
        const positions = translatePositionPair(link.positions, delta)
        if (positions === undefined) return link
        links += 1
        return { ...link, positions }
      })
      nextRigidLinks = (before.rigidLinks ?? []).map((rigidLink) => {
        const positions = translatePositionPair(rigidLink.positions, delta)
        if (positions === undefined) return rigidLink
        rigidLinks += 1
        return { ...rigidLink, positions }
      })
      nextIsolated = (before.isolatedNodes ?? []).map((point) => {
        if (!isPoint3(point)) return point
        isolatedNodes += 1
        return translatePoint(point, delta)
      })
    }

    const total = affectedIds.length + points + links + rigidLinks + isolatedNodes
    if (total === 0) return emptyMoveCounts()

    // 零增量不占撤销步、没有对象真的移动（与 moveJoint 同口径）。
    if (isZeroDelta(delta)) return emptyMoveCounts()
    const counts: GeometryMoveCounts = {
      members: affectedIds.length,
      points,
      links,
      rigidLinks,
      isolatedNodes,
    }

    const nextDocument: ProjectDocument = {
      ...before,
      ...(affectedIds.length === 0 ? {} : { members: nextMembers }),
      ...(links === 0 ? {} : { links: nextLinks }),
      ...(rigidLinks === 0 ? {} : { rigidLinks: nextRigidLinks }),
      ...(isolatedNodes === 0 ? {} : { isolatedNodes: nextIsolated }),
    }
    const errors = introducedErrors(before, nextDocument)
    if (errors.length > 0) {
      throw geometryMoveRejected(
        selected === undefined ? '整体平移模型' : `平移 ${affectedIds.length} 个构件`,
        errors,
      )
    }

    const label =
      selected === undefined ? '整体平移模型' : `平移 ${affectedIds.length} 个构件`
    const refreshIds = selected === undefined ? affectedIds : [...(selected ?? [])]
    this.#runCommand(
      defineCommand(label, () => {
        this.#v6 = nextDocument
        this.#refreshAfterMemberEdit(refreshIds)
        return () => {
          this.#v6 = before
          this.#refreshAfterMemberEdit(refreshIds)
        }
      }),
    )
    return counts
  }

  /**
   * **三维变换（P7.9）**：平移 / 旋转选中的构件、节点或连接——一条命令 = 一步撤销。
   *
   * ## 操作单位是节点簇，不是构件
   *
   * **v6 视图**里的节点是按坐标合并出来的坐标簇（内部 v7 已有 joint 实体，
   * 但本命令是 v6 时代的选中语义：`targets` 给的是构件 / 坐标，不是 joint id）。
   * 变换必须先把它**展开成节点簇集合**，再按 `mode` 决定每个坐标
   * 上哪些引用跟着走（{@link TransformMode} / 设计文档 §8.2）：
   *
   *  - `auto`：引用该节点的对象**全部**在选中集 → 整块刚性移动；只有部分 →
   *    只改选中对象的引用（共享节点被拆开）；节点被显式选中 → 全部引用一起动；
   *  - `linked`：任一引用被选中 → 该坐标上的全部引用一起动；
   *  - `detach`：只改选中对象的引用，未选中的留在原坐标。
   *
   * 构件只移动一端时，共享的那个坐标在文档里就分裂成"老坐标（未选对象）"与
   * "新坐标（选中对象）"两簇——这正是"把一根梁从柱顶挪开"想要的结果。
   *
   * ## 会重写什么
   *
   * 构件几何（`points` / `corners` / `vertices`，旋转时还有刚性变换后的端部
   * 刚臂 `offsets`）、`DocumentLink` / `DocumentRigidLink` 的 `positions`、
   * `isolatedNodes`、**所有 `Group.nodeRefs`**（坐标引用不跟着改就会悬空，P7.4
   * 的 warning）。支座与结点荷载锚在**构件端**（`SupportTarget` 只允许
   * `member-end`），构件端随节点走，因此它们自动跟随——不要重复移动。
   *
   * ## 预检与回滚
   *
   * 写前用 `validateProjectDocument` 比较**新引入**的 error（零长度构件 / 几何
   * 退化 / 重复或悬空引用）：有则整条拒绝，文档与撤销栈都不变。只比较"新增"
   * 而不是"全部 error"，是为了让 editable 打开的坏文档也能被移动修好。
   *
   * ## 计数
   *
   * 见 {@link TransformCounts}（节点簇 / 构件 / 控制点引用 / 连接 / 刚性连接 /
   * 孤立锚点 / 组引用 / 拆开 / 合并）。
   *
   * @throws 命令非法 / 目标不存在 / 变换后新出现 error 时抛出（消息可操作）。
   */
  transformSelection(command: TransformCommand): TransformResult {
    const before = this.#v6
    const plan = planTransform(before, command)
    if (plan.blocked.length > 0) {
      throw transformRejected(
        transformCommandLabel(plan.kind, plan.counts),
        plan.blocked,
      )
    }
    // 没有对象真的移动时不占撤销步（与 `moveJoint` / `translateMembers` 同口径）。
    if (!plan.changed) return { counts: plan.counts, warnings: plan.warnings }

    const label = transformCommandLabel(plan.kind, plan.counts)
    const refreshIds = [...plan.changedMemberIds]
    this.#runCommand(
      defineCommand(label, () => {
        this.#v6 = plan.document
        this.#refreshAfterMemberEdit(refreshIds)
        return () => {
          this.#v6 = before
          this.#refreshAfterMemberEdit(refreshIds)
        }
      }),
    )
    return { counts: plan.counts, warnings: plan.warnings }
  }

  /**
   * 预览一次变换（不写文档、不占撤销步、不发 `document-changed`）。
   *
   * UI 的"影响预览"读这一份：哪些节点会拆开、会不会与已有节点合并，都必须由
   * 与执行**同一个**判定给出（见 {@link previewTransform}）。
   */
  previewTransform(command: TransformCommand): TransformPreview {
    return previewTransform(this.#v6, command)
  }

  /**
   * **复制（clone，P7.10）**——选中构件 / 连接生成**新 id** 的副本，原件不动。
   *
   * ## 一条命令 = 一步撤销
   *
   * 整个复制（构件 + 连接 + 支座 + 复制到荷载样式里的荷载条目）拼在一份新文档里、
   * 由**一个** `defineCommand` 写入；撤销整体恢复旧文档（含 `nextId`），
   * 重做重放同一条命令。失败（参数非法 / 新引入文档 error）在写入前抛出，
   * 文档与撤销栈都没有变化。
   *
   * ## 全部走 `nextId` 分配
   *
   * 构件、连接、支座都从文档级 `nextId` 高水位顺序发号（`allocateEntityId`）；
   * **荷载条目没有 id**（`LoadPattern.loads` 按下标寻址，契约如此），副本被
   * 追加到**同一荷载样式**末尾，pattern 引用不变。删除过的编号不复用
   * （与 `addMember` 同一发号器）。
   *
   * ## 会复制什么、跳过什么
   *
   *  - 构件：几何（points / corners / vertices）、kind、截面 / 材料引用、名称
   *    （自动加 `-副本` / `-副本k` 后缀并避让重名）、beta、刚臂偏移、释放、
   *    细分、面行为、变截面、塑性铰、origin 全部原样复制；旋转复制时刚臂偏移
   *    作为全局向量一起转；
   *  - 连接：仅当**两端**都落在该份副本的构件几何上才复制（端点换成副本坐标）；
   *    只有一端 → 跳过并计入 `skippedLinks`（不静默丢弃，warning 会说明）；
   *  - 支座：只复制锚在副本构件端的（`member-end`）；`copySupports` 缺省 true；
   *  - 荷载：引用副本构件的条目复制到同一荷载样式（节点 / 强制位移的 member
   *    重映射、端部不变；线 / 面 / 温度 / 应变 / 实体面压力的 member 重映射）；
   *    `copyLoads` 缺省 true；
   *  - 编组：`addToGroups` 缺省 false；true 时副本保留原 `groupIds`。
   *
   * ## 预检与回滚
   *
   * 写前用 `validateProjectDocument` 比较**新引入**的 error（零长度 / 几何退化 /
   * 引用悬空）：有则整条拒绝。只比较新增，坏文档里既有的 error 不会让复制莫名失败。
   *
   * @throws 参数非法 / 目标不存在 / 变换非法 / 复制后新出现 error 时抛出。
   */
  cloneSelection(command: CloneCommand): CloneResult {
    const before = this.#v6
    const plan = planClone(before, command)
    if (plan.blocked.length > 0) {
      throw copyRejected(cloneCommandLabel(plan.counts), plan.blocked)
    }
    // 没有生成任何对象（例如只选了连接、两端都不在副本集合内）不占撤销步。
    if (!plan.changed) return { counts: plan.counts, warnings: plan.warnings }
    this.#assertNextIdFresh()
    const label = cloneCommandLabel(plan.counts)
    const createdIds = [...plan.createdMemberIds]
    this.#runCommand(
      defineCommand(label, () => {
        this.#v6 = plan.document
        this.#afterMemberBatch(createdIds, true)
        return () => {
          this.#v6 = before
          this.#afterMemberBatch(createdIds, true)
        }
      }),
    )
    return { counts: plan.counts, warnings: plan.warnings }
  }

  /** 预览一次复制（不写文档、不占撤销步、不发事件）。 */
  previewClone(command: CloneCommand): ClonePreview {
    return previewClone(this.#v6, command)
  }

  /**
   * **阵列（P7.10）**：把选中构件按线性方向 / 圆形角度生成 `count` 份副本。
   *
   * `count` **不含原件**；圆形阵列角度步长 = `totalAngle / count`（口径见
   * {@link ArrayCommand}）。每一份都是完整的复制（几何 + 可选支座 / 荷载 /
   * 编组），但**整批一条命令 / 一步撤销**：不存在"撤销一次只退一份"。
   *
   * 数量上限 {@link MAX_ARRAY_COPIES}（200），超限显式拒绝而不是截断。
   *
   * @throws 参数非法 / 目标不存在 / 数量超限 / 阵列后新出现 error 时抛出。
   */
  arraySelection(command: ArrayCommand): ArrayResult {
    const before = this.#v6
    const plan = planArray(before, command)
    if (plan.blocked.length > 0) {
      throw copyRejected(arrayCommandLabel(command.kind, { ...plan.counts, copies: plan.copies }), plan.blocked)
    }
    if (!plan.changed) {
      return { counts: { ...plan.counts, copies: plan.copies }, warnings: plan.warnings }
    }
    this.#assertNextIdFresh()
    const label = arrayCommandLabel(command.kind, { ...plan.counts, copies: plan.copies })
    const createdIds = [...plan.createdMemberIds]
    this.#runCommand(
      defineCommand(label, () => {
        this.#v6 = plan.document
        this.#afterMemberBatch(createdIds, true)
        return () => {
          this.#v6 = before
          this.#afterMemberBatch(createdIds, true)
        }
      }),
    )
    return { counts: { ...plan.counts, copies: plan.copies }, warnings: plan.warnings }
  }

  /** 预览一次阵列（不写文档、不占撤销步、不发事件）。 */
  previewArray(command: ArrayCommand): ArrayPreview {
    return previewArray(this.#v6, command)
  }

  /**
   * **镜像复制（P7.11）**：把选中构件 / 连接按平面反射生成**新 id** 副本，
   * 原件逐位不动。
   *
   * ## 与复制的唯一差别是手性
   *
   * 反射行列式 −1，所以只对副本做后处理：`frame` 交换 i/j（`releases` /
   * `offsets` / `plasticHinge` 换端、`taper` 桩号反序、`beta` 保持）；
   * `surface` 反转角点序（并保持四角面的两个对角锚点位置）；`solid` **拒绝**
   * （Jacobian 变负，内核取绝对值不报错）。非双对称截面给 warning（副本仍引用
   * 原截面，形状未被镜像），在 `counts.asymmetricMembers` 里计数。
   *
   * ## 一条命令 = 一步撤销
   *
   * 与复制共用 `planCopy`：一次扫描源集合、一次拼文档、一次预检；写入前只拦
   * **本次新引入**的 error，失败整条回滚（文档与撤销栈都不变）。
   *
   * @throws 参数非法 / 目标不存在 / 平面非法 / 目标是体块 / 新引入文档 error 时抛出。
   */
  mirrorCopySelection(command: MirrorCommand): MirrorResult {
    const before = this.#v6
    const plan = planMirror(before, command)
    if (plan.blocked.length > 0) {
      throw copyRejected(mirrorCommandLabel(plan.counts), plan.blocked)
    }
    // 没有生成任何对象（例如只选了连接、两端都不在副本集合内）不占撤销步。
    if (!plan.changed) return { counts: plan.counts, warnings: plan.warnings }
    this.#assertNextIdFresh()
    const label = mirrorCommandLabel(plan.counts)
    const createdIds = [...plan.createdMemberIds]
    this.#runCommand(
      defineCommand(label, () => {
        this.#v6 = plan.document
        this.#afterMemberBatch(createdIds, true)
        return () => {
          this.#v6 = before
          this.#afterMemberBatch(createdIds, true)
        }
      }),
    )
    return { counts: plan.counts, warnings: plan.warnings }
  }

  /** 预览一次镜像复制（不写文档、不占撤销步、不发事件）。 */
  previewMirrorCopy(command: MirrorCommand): MirrorPreview {
    return previewMirrorCopy(this.#v6, command)
  }

  /**
   * 修改构件截面引用——**可撤销**。
   *
   * 修改后立即标记该构件失效；受影响集合由依赖图算出。
   * 引用悬空时显式失败：文档校验能查出来，不该等到派生才炸。
   */
  setSection(id: number, sectionId: number | undefined): void {
    const member = this.get(id)
    if (!member) throw new Error(`未知构件: ${id}`)
    if (sectionId !== undefined) {
      // 按构件 `kind` 选集合：把面截面 id 赋给框架构件在这里就被拒绝，
      // 不等校验、更不等求解（ADR-0045 的核心要求）。
      const category = sectionCategoryOfMemberKind(member.kind)
      if (category === undefined) {
        throw new Error(
          `构件 ${id}（${describeValue(member.kind)}）不引用截面；` +
            'solid 的刚度只由材料与顶点几何决定，请删除 sectionId 而不是给它赋值。',
        )
      }
      if (this.sectionById(category, sectionId) === undefined) {
        const other = category === 'frame' ? this.getSurfaceSection(sectionId) : this.getFrameSection(sectionId)
        throw new Error(
          `构件 ${id}（${String(member.kind)}）不能引用` +
            (other === undefined
              ? `不存在的${category === 'frame' ? '框架' : '面'}截面 ${sectionId}`
              : `${category === 'frame' ? '面' : '框架'}截面 ${sectionId}`) +
            `：${category === 'frame' ? '框架构件只能引用框架截面' : '面构件只能引用面截面'}，` +
            '请先创建对应类别的截面定义，或改引用到已有截面。',
        )
      }
    }
    const previous = member.sectionId
    if (previous === sectionId) return

    this.#runCommand(
      defineCommand(`改构件 ${id} 截面`, () => {
        this.#replaceMember(withSection(member, sectionId))
        this.invalidateMember(id)
        return () => {
          this.#replaceMember(withSection(member, previous))
          this.invalidateMember(id)
        }
      }),
    )
  }

  /** 修改构件材料引用——可撤销；引用悬空时显式失败。 */
  setMaterial(id: number, materialId: number | undefined): void {
    const member = this.get(id)
    if (!member) throw new Error(`未知构件: ${id}`)
    if (materialId !== undefined && this.getMaterial(materialId) === undefined) {
      throw new Error(
        `构件 ${id} 不能引用不存在的材料 ${materialId}：请先创建该材料定义，或改引用到已有材料。`,
      )
    }
    const previous = member.materialId
    if (previous === materialId) return

    this.#runCommand(
      defineCommand(`改构件 ${id} 材料`, () => {
        this.#replaceMember(withMaterial(member, materialId))
        this.invalidateMember(id)
        return () => {
          this.#replaceMember(withMaterial(member, previous))
          this.invalidateMember(id)
        }
      }),
    )
  }

  /* ─────────────────────────── 构件 CRUD ─────────────────────────── */

  /**
   * 新建构件，返回分配到的 id。
   *
   * id 走契约包的 `allocateEntityId`（单一 `nextId` 高水位），删除不回退；
   * 一次调用 = 一个撤销步。
   *
   * **增删构件必须重建依赖图**：`element` id 按构件在文档里的顺序分配，
   * 增删一根构件会让后续构件的 `member → element` 边整体挪位。旧边一旦留下，
   * "改 A 的截面却让 B 的单元失效"这类错误不会有任何提示，所以在命令里立即重建；
   * 文档当前不可派生时退化为清空边并标脏结果（下一次成功 `derive()` 会重建）。
   *
   * @param options {@link AddMemberOptions}；`consumeIsolatedNodes` 让"删掉被端点
   *   取代的孤立结点"与新建落在**同一条撤销命令**里（点画流程用）。
   */
  addMember(definition: Omit<DocumentMember, 'id'>, options: AddMemberOptions = {}): number {
    // `segments: 1` 与省略等价：写入前规范化删除（见 normalizeMemberDefinition）。
    const normalized = normalizeMemberDefinition(definition)
    this.#assertMemberDefinition(normalized)
    this.#assertNextIdFresh()
    // 过滤在命令**之前**算好：命令要可重放，不能在闭包里读可能已变化的文档。
    const consumed =
      options.consumeIsolatedNodes === true
        ? withoutIsolatedNodesAt(this.#v6.isolatedNodes, normalized.points)
        : undefined
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建构件 ${normalized.name ?? normalized.kind}`, () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const member: StructMember = { ...normalized, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          members: [...before.members, member],
          ...(consumed === undefined ? {} : { isolatedNodes: consumed }),
        }
        this.#refreshAfterMemberEdit([allocation.id])
        return () => {
          const current = this.#v6
          const { isolatedNodes: _isolated, ...rest } = current
          this.#v6 = {
            ...rest,
            nextId: before.nextId,
            members: removeById(current.members, allocation.id),
            // 撤销必须把孤立结点原样恢复（包括"原本就没有这个键"的情况）：
            // 一次撤销要回到"没有构件、结点还在"。
            ...(before.isolatedNodes === undefined ? {} : { isolatedNodes: before.isolatedNodes }),
          }
          this.#refreshAfterMemberEdit([allocation.id])
        }
      }),
    )
    return createdId
  }

  /**
   * **批量**新建构件——一条命令、一次撤销步。
   *
   * 与逐条 {@link addMember} 的区别不只是省循环（与 `addCombinations` 同一模式）：
   *
   *  - **先全量校验、再写入**：批内任何一条非法（几何缺控制点、首末端点重合、
   *    截面/材料引用悬空）都**一条都不写**，错误一次列全；逐条调用时第 2 条失败
   *    会在文档里留下第 1 条，调用方无法判断当前状态；
   *  - **一次撤销全撤**：N 根构件共用一个撤销步，撤销后 `nextId` 与 `members`
   *    逐字段回到调用前；
   *  - 返回的 id 数组**与入参顺序一致**，调用方可以直接拿它回填支座 / 荷载引用。
   *
   * ## `refresh` 是给批量生成留的
   *
   * 缺省 `true`（与单条 `addMember` 一样立即派生一次、重建依赖图）。十万级模型
   * 一次派生要数秒，而生成器只负责写文档：传 `false` 时跳过派生，只清除旧依赖边
   * 并标记结果失效，下一次 `derive()` 会把 `member → element → result` 重建回来。
   * 缺省的 `true` 保证既有调用方的语义不变。
   *
   * @throws 任意一条非法时抛出（消息列出全部问题）；此时文档与命令栈都没有变化。
   */
  addMembers(
    definitions: readonly Omit<DocumentMember, 'id'>[],
    options: AddMembersOptions = {},
  ): readonly number[] {
    if (!Array.isArray(definitions) || definitions.length === 0) {
      throw new Error(
        '批量新建构件必须至少给出一根构件（definitions 不能是空数组）；' +
          '没有要建的东西就不该占用一个撤销步。',
      )
    }

    // `segments: 1` 与省略等价：先规范化（写出时不保留该键），再统一校验/写入。
    const normalizedDefinitions = definitions.map(normalizeMemberDefinition)

    // ── 1. 全量校验：先收集全部问题，不在第一条就抛 ──────────────────
    const problems: string[] = []
    for (const [index, definition] of normalizedDefinitions.entries()) {
      try {
        this.#assertMemberDefinition(definition)
      } catch (error) {
        problems.push(
          `definitions[${index}] 非法：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
    if (problems.length > 0) {
      throw new Error(
        `批量新建构件被拒绝（${problems.length} 项问题，一条都没有写入）：\n` +
          problems.map((problem) => `- ${problem}`).join('\n') +
          '\n请修正上述定义后重试；文档与撤销栈都没有变化。',
      )
    }
    this.#assertNextIdFresh()
    const refresh = options.refresh !== false

    // ── 2. 一条命令写入：id 顺序分配、nextId 前移 N、撤销整批回滚 ──────
    let createdIds: readonly number[] = []
    this.#runCommand(
      defineCommand(`批量新建 ${normalizedDefinitions.length} 根构件`, () => {
        const before = this.#v6
        const ids: number[] = []
        const added: StructMember[] = []
        let cursor = before.nextId
        for (const definition of normalizedDefinitions) {
          // 用与单条入口同一个发号函数：编号规则只能有一份实现。
          const allocation = allocateEntityId({ nextId: cursor })
          ids.push(allocation.id)
          added.push({ ...definition, id: allocation.id })
          cursor = allocation.nextId
        }
        this.#v6 = {
          ...before,
          nextId: cursor,
          members: [...before.members, ...added],
        }
        this.#afterMemberBatch(ids, refresh)
        createdIds = ids
        return () => {
          // 整体恢复而不是逐条删除：撤销后的文档必须与调用前**逐字段一致**
          // （包括 nextId），逐条删除会留下编号空洞。
          this.#v6 = {
            ...this.#v6,
            nextId: before.nextId,
            members: before.members,
          }
          this.#afterMemberBatch(ids, refresh)
        }
      }),
    )
    return createdIds
  }

  /**
   * 批量增删构件之后的依赖图同步。
   *
   * `refresh: true` 走与单条编辑相同的 `#refreshAfterMemberEdit`；`false` 只清边
   * 并标记结果失效——旧边里的 `element` id 在构件整体重排后可能指向别的构件，
   * 留着比没有更危险。下一次成功 `derive()` 会按当前文档重建全部边。
   */
  #afterMemberBatch(ids: readonly number[], refresh: boolean): void {
    if (refresh) {
      this.#refreshAfterMemberEdit(ids)
      return
    }
    this.#clearGraphEdges()
    // 没有重新派生时必须把派生缓存清掉：留着上一份 IR，`derived` 会在文档已经
    // 变了之后继续返回"看起来有效"的模型——那正是 ADR-0017 §一 要消灭的静默错误。
    // 返回 undefined（"还没派生"）比返回一份对不上的旧 IR 安全。
    this.#derived = undefined
    this.#invalidateResult()
  }

  /**
   * 更新一个构件——可撤销。
   *
   * ## 两种模式
   *
   * - `'replace'`（缺省，既有调用方语义）：`definition` 就是改完的**完整**定义；
   * - `'patch'`：只给出要改的键，其余字段逐字段保留原值；键存在且为 `undefined`
   *   表示删除该可选字段（见 {@link MemberDefinitionPatch}）。界面"只改截面"
   *   必须走这条：整条替换会把用户没动的 `beta` / `offsets` 静默抹掉。
   *
   * 几何或截面/材料引用改完后立即重建依赖图（理由同 `addMember`），
   * 并标记该构件失效；结果通过 `member → element → result` 传递。
   */
  updateMember(
    id: number,
    definition: Omit<DocumentMember, 'id'>,
    mode?: 'replace',
  ): void
  updateMember(id: number, patch: MemberDefinitionPatch, mode: 'patch'): void
  updateMember(
    id: number,
    definitionOrPatch: Omit<DocumentMember, 'id'> | MemberDefinitionPatch,
    mode: 'replace' | 'patch' = 'replace',
  ): void {
    const previous = this.get(id)
    if (!previous) throw new Error(`未知构件: ${id}`)
    const definition = this.#prepareMemberDefinition(previous, definitionOrPatch, mode)
    const next: StructMember = { ...definition, id }

    this.#runCommand(
      defineCommand(`改构件 ${id}`, () => {
        this.#v6 = { ...this.#v6, members: replaceById(this.#v6.members, next) }
        this.#refreshAfterMemberEdit([id])
        return () => {
          this.#v6 = { ...this.#v6, members: replaceById(this.#v6.members, previous) }
          this.#refreshAfterMemberEdit([id])
        }
      }),
    )
  }

  /**
   * **批量**整体替换构件——一条命令、一次撤销步。
   *
   * 与逐条 {@link updateMember} 的区别（与 `addCombinations` 同一模式）：
   *
   *  - **先全量校验、再写入**：批内重复 id、未知构件、非法定义（几何缺控制点、
   *    截面/材料引用悬空）都在写入前一次列全，**一条都不写**；
   *    逐条调用时第 2 条失败会在文档里留下第 1 条，用户无法判断当前状态；
   *  - **一次撤销全撤**：N 个构件共用一个撤销步，撤销后 `members` 逐字段回到
   *    调用前（包括被替换掉的 `plasticHinge` 等可选键）；
   *  - 依赖图只重建一次：`#refreshAfterMemberEdit` 会重新 `derive()` 并让
   *    `member → element → result` 全部失效，语义与逐条更新等价。
   *
   * 这是"按规范回填一批塑性铰容量"需要的事务边界：回填要么整批生效、
   * 要么一条都没发生，否则用户撤销一次只撤掉半套铰。
   *
   * @throws 批内任何一条非法时抛出（消息列出全部问题）；此时文档与命令栈都没有变化。
   */
  updateMembers(updates: readonly MemberUpdate[]): void {
    if (!Array.isArray(updates) || updates.length === 0) {
      throw new Error(
        '批量更新构件必须至少给出一条更新（updates 不能是空数组）；' +
          '没有要改的东西就不该占用一个撤销步。',
      )
    }

    // ── 1. 全量校验：先收集全部问题，不在第一条就抛 ──────────────────
    const problems: string[] = []
    const seen = new Set<number>()
    for (const [index, update] of updates.entries()) {
      const position = `updates[${index}]`
      if (!isRecord(update)) {
        problems.push(`${position} 必须是 { id, definition } 对象（实际 ${describeValue(update)}）。`)
        continue
      }
      const id = update['id']
      if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
        problems.push(`${position}.id=${describeValue(id)} 不是正整数构件 id。`)
        continue
      }
      if (seen.has(id)) {
        problems.push(`${position}.id=${id} 与同一批的另一条重复：同一根构件在一批里只能有一个最终状态。`)
        continue
      }
      seen.add(id)
      if (this.get(id) === undefined) {
        problems.push(`${position}.id=${id} 在文档里找不到对应构件。`)
        continue
      }
      try {
        this.#assertMemberDefinition(
          normalizeMemberDefinition(update['definition'] as Omit<DocumentMember, 'id'>),
        )
      } catch (error) {
        problems.push(
          `${position}.definition 非法：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    if (problems.length > 0) {
      throw new Error(
        `批量更新构件被拒绝（${problems.length} 项问题，一条都没有写入）：\n` +
          problems.map((problem) => `- ${problem}`).join('\n') +
          '\n请修正上述更新后重试；文档与撤销栈都没有变化。',
      )
    }

    // ── 2. 一条命令写入：整体替换、依赖图重建一次、撤销整批回滚 ──────
    const before = this.#v6.members
    const changedIds = updates.map((update) => update.id)
    this.#runCommand(
      defineCommand(`批量改 ${updates.length} 个构件`, () => {
        let members = before
        for (const update of updates) {
          members = replaceById(members, {
            ...normalizeMemberDefinition(update.definition),
            id: update.id,
          })
        }
        this.#v6 = { ...this.#v6, members }
        this.#refreshAfterMemberEdit(changedIds)
        return () => {
          this.#v6 = { ...this.#v6, members: before }
          this.#refreshAfterMemberEdit(changedIds)
        }
      }),
    )
  }

  /**
   * **批量打补丁**（每根一个 {@link MemberDefinitionPatch}）——一条命令、一次撤销步、
   * 一次派生。
   *
   * 为什么不能直接循环 {@link updateMember}：每条 `updateMember` 都会在
   * `#refreshAfterMemberEdit` 里对**整份文档**重新 `derive()`，十万级模型一次派生
   * 约 2 s；"按组给 1000 根赋同一属性"会退化成半小时级别的操作。补丁批量入口把
   * N 次编辑收进一条命令：写一次 `members`、派生一次，撤销时也只派生一次。
   *
   * 语义与 {@link updateMembers} 的"先全量校验、再一条命令写入"一致，只是合并方式
   * 换成补丁（键不存在 = 保持原值，键存在且为 `undefined` = 删除该可选字段，见
   * {@link MemberDefinitionPatch}）：
   *
   *  - 空数组被拒绝（没有要改的不该占撤销步）；
   *  - 批内重复 id 被拒绝（一次编辑里同一根构件只能有一个最终状态）；
   *  - 未知 id / 补丁畸形 / 合并后定义非法（几何退化、截面或材料引用悬空）在写入前
   *    一次列全，**一条都不写**、不产生撤销步；
   *  - 写入只做一次 `members` 映射（不是每根 `replaceById` 复制整表），依赖图与
   *    结果失效只处理一次。
   *
   * @throws 批内任何一条非法时抛出（消息列出全部问题）；此时文档与命令栈都没有变化。
   */
  updateMemberPatches(
    updates: readonly { readonly id: number; readonly patch: MemberDefinitionPatch }[],
    options: MemberPatchesOptions = {},
  ): void {
    if (!Array.isArray(updates) || updates.length === 0) {
      throw new Error(
        '批量更新构件补丁必须至少给出一条更新（updates 不能是空数组）；' +
          '没有要改的东西就不该占用一个撤销步。',
      )
    }
    // 调用方可以给自己的动作命名（例如"按组赋值 屋面（12 个构件）"）：撤销历史
    // 里显示的是用户刚做的事，不是底层原语的默认文案。空白 / 非字符串回退默认。
    const customLabel = options.label
    const label =
      typeof customLabel === 'string' && customLabel.trim() !== ''
        ? customLabel
        : `批量改 ${updates.length} 个构件`

    // ── 1. 全量校验：先收集全部问题，不在第一条就抛 ──────────────────
    // 逐 id 用 Map 而不是 `find`：M 个 id × N 个构件会把批量入口又变回 O(N×M)。
    const byId = new Map<number, StructMember>()
    for (const member of this.#v6.members) byId.set(member.id, member)
    const problems: string[] = []
    const seen = new Set<number>()
    const nextById = new Map<number, StructMember>()
    for (const [index, update] of updates.entries()) {
      const position = `updates[${index}]`
      if (!isRecord(update)) {
        problems.push(
          `${position} 必须是 { id, patch } 对象（实际 ${describeValue(update)}）。`,
        )
        continue
      }
      const id = update['id']
      if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
        problems.push(`${position}.id=${describeValue(id)} 不是正整数构件 id。`)
        continue
      }
      if (seen.has(id)) {
        problems.push(
          `${position}.id=${id} 与同一批的另一条重复：同一根构件在一批里只能有一个最终状态。`,
        )
        continue
      }
      seen.add(id)
      const previous = byId.get(id)
      if (previous === undefined) {
        problems.push(`${position}.id=${id} 在文档里找不到对应构件。`)
        continue
      }
      // 补丁类型由调用方承诺；运行时是否真是对象由共用入口守卫兜住（与单条编辑
      // 同一口径），这里不再自己判定字段集。
      const patch = update['patch'] as MemberDefinitionPatch
      try {
        const definition = this.#prepareMemberDefinition(previous, patch, 'patch')
        nextById.set(id, { ...definition, id })
      } catch (error) {
        problems.push(
          `${position}.patch 非法：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    if (problems.length > 0) {
      throw new Error(
        `批量更新构件补丁被拒绝（${problems.length} 项问题，一条都没有写入）：\n` +
          problems.map((problem) => `- ${problem}`).join('\n') +
          '\n请修正上述更新后重试；文档与撤销栈都没有变化。',
      )
    }

    // ── 2. 一条命令写入：一次映射、派生一次、撤销整批回滚并只再派生一次 ──
    const before = this.#v6.members
    const changedIds = updates.map((update) => update.id)
    this.#runCommand(
      defineCommand(label, () => {
        // 一次 map 替换全部目标：逐根 `replaceById` 会各复制一份 10 万长度的数组。
        this.#v6 = {
          ...this.#v6,
          members: before.map((member) => nextById.get(member.id) ?? member),
        }
        this.#refreshAfterMemberEdit(changedIds)
        return () => {
          this.#v6 = { ...this.#v6, members: before }
          this.#refreshAfterMemberEdit(changedIds)
        }
      }),
    )
  }

  /**
   * 只读：某构件当前被哪些文档实体引用（支座 / 荷载样式里的行 / 时程荷载）。
   *
   * 界面在弹"删除确认框"之前查这里——**先给清单、再让用户确认**，而不是让用户
   * 撞一次拒绝消息再自己去别处找引用者。与拒绝消息、级联删除共用
   * {@link collectMemberReferences}，三处不会各算一套。
   *
   * @throws 构件不存在时抛出（未知 id 是**调用方错误**，不是"零引用"）。
   */
  memberReferences(id: number): MemberReferenceReport {
    if (this.get(id) === undefined) throw new Error(`未知构件: ${id}`)
    return collectMemberReferences(this.#v6, id)
  }

  /**
   * 删除构件——可撤销。
   *
   * ## 两种模式
   *
   * - **缺省（守卫生效）**：仍被支座 / 荷载引用时**拒绝删除**并逐条列出引用者。
   *   级联清理若不在用户确认下发生，支座/荷载会悄悄变成悬空引用，下一次显式
   *   派生才炸，而报告里看不出是谁删的——所以脚本与工具默认拿不到静默级联。
   * - **`{ cascade: true }`**：在同一条命令里删除构件**和**引用它的
   *   支座、荷载样式里的荷载行（`nodal`/`line`/`surface`/`temperature`）、
   *   时程工况 `spec.loads` 里的行。一次 Ctrl+Z 全部恢复。空荷载样式**保留**
   *   （删样式是另一个决定：它会让工况对样式的引用一起失效）。
   *
   * 级联删除先把目标文档整个算好、再进命令栈：算的过程中不写任何字段，
   * 失败也不会留下"删了一半"的文档。界面只有在用户点了「删除（含引用）」
   * 之后才传 `cascade: true`（见 `GET /api/struct/member-references` 的确认框）。
   *
   * @returns `cascade: true` 时返回实际移除了哪些引用；缺省模式返回 `undefined`。
   */
  removeMember(id: number, options: RemoveMemberOptions = {}): MemberCascadeRemoval | undefined {
    const member = this.get(id)
    if (!member) throw new Error(`未知构件: ${id}`)
    const report = collectMemberReferences(this.#v6, id)
    const cascade = options.cascade === true

    if (!cascade) {
      if (report.total > 0) throw new Error(this.#memberReferenceMessage(id, member, report))
      return this.#removeMemberOnly(id)
    }

    // ── 级联：先把"删完的文档"算好，再一条命令写入 ──────────────────
    const before = this.#v6
    const supportIds = new Set(report.supports.map((reference) => reference.supportId))
    // 删除构件**不回收结点**：它们变成孤立结点（v7 的 joint 身份不随后果回收，
    // 否则再画回一根构件会拿到新 id，编组 / 结果绑定 / AI 引用全部失效）。
    const removedPoints = this.#memberReferencedPoints([member])
    const cascadeAfter = (): ProjectDocument => {
      const removed: ProjectDocument = {
        ...before,
        members: removeById(before.members, id),
        supports: before.supports.filter((support) => !supportIds.has(support.id)),
        patterns: stripPatternLoadReferences(before.patterns, id),
        loadCases: stripTimeSeriesReferences(before.loadCases, id),
      }
      const isolated = isolatedNodesAfterMemberRemoval(removed, removedPoints)
      return isolated === undefined ? removed : { ...removed, isolatedNodes: isolated }
    }
    const cascadeSummary: MemberCascadeRemoval = {
      supports: report.supports.map((reference) => reference.supportId),
      patternLoads: report.patternLoads.map((reference) => ({
        patternId: reference.patternId,
        loadIndex: reference.loadIndex,
      })),
      timeSeriesLoads: report.timeSeriesLoads.map((reference) => ({
        caseName: reference.caseName,
        loadIndex: reference.loadIndex,
        dof: reference.dof,
      })),
    }
    const label =
      report.total > 0 ? `删构件 ${id}（含 ${report.total} 处引用）` : `删构件 ${id}`

    this.#runCommand(
      defineCommand(label, () => {
        this.#v6 = cascadeAfter()
        this.#refreshAfterMemberEdit([id])
        return () => {
          // 整体恢复而不是逐项回删：撤销后的文档必须与调用前**逐字段一致**
          // （包括被清空的荷载行下标）。级联动了四个集合，逐项回滚迟早漏一个。
          this.#v6 = before
          this.#refreshAfterMemberEdit([id])
        }
      }),
    )
    return cascadeSummary
  }

  /**
   * 批量删除构件——**一次派生、一步撤销**。
   *
   * 逐根 `removeMember` 的成本是 N 次全量 `derive()`（10 万构件实测约 1.8 s/根），
   * 撤销再逐根 revert 又是一遍；事务里每根还各留一份旧文档快照。批量原语把
   * "算删后文档"（members 一次 filter、supports 一次 filter、patterns / loadCases
   * 各扫一遍）与"写文档"（一条命令）分开，派生只发生在命令执行/撤销各一次。
   *
   * ## 语义与 `removeMember` 保持一致
   *
   * - **归一化**：去重、保序、只认正整数（非整数 / 0 / 负数 / `NaN` 直接忽略）；
   *   归一化后为空 → 返回空汇总，**不占撤销步**。
   * - **缺 id**：任一 id 不在文档里 → 抛错并列出全部缺失 id；文档与撤销栈不变。
   * - **缺省守卫**：任一构件仍有引用 → 抛与单条删除同款错误（按输入顺序报
   *   **第一根**有引用的构件）；文档与撤销栈不变。
   * - **`cascade: true`**：一次构造删后文档——members / supports 各一次 filter，
   *   patterns / loadCases 用 id 集合各扫一遍，剥离指向这批构件的荷载行；
   *   空样式保留（删样式是另一个决定）。
   * - **一步撤销**：整份 `before` / `after` 文档各存一份，撤销一次即逐字段恢复。
   *
   * @returns 汇总的级联清单：按输入 id 顺序拼接，每根内部保持文档顺序——
   *          与"逐根 `removeMember(id, { cascade: true })` 再拼接"逐项一致。
   */
  removeMembers(
    ids: readonly number[],
    options: RemoveMemberOptions = {},
  ): MemberCascadeRemoval {
    // ── 1. 归一化：去重、保序、只认正整数 ───────────────────────────
    const normalized: number[] = []
    const seen = new Set<number>()
    for (const candidate of ids) {
      if (typeof candidate !== 'number' || !Number.isInteger(candidate) || candidate <= 0) continue
      if (seen.has(candidate)) continue
      seen.add(candidate)
      normalized.push(candidate)
    }
    if (normalized.length === 0) {
      return { supports: [], patternLoads: [], timeSeriesLoads: [] }
    }

    // ── 2. 整批校验：任一缺失 / 任一有引用（非级联）都在写入前拒绝 ────
    const memberById = new Map(this.#v6.members.map((member) => [member.id, member] as const))
    const missing = normalized.filter((id) => !memberById.has(id))
    if (missing.length > 0) {
      throw new Error(
        `未知构件: ${missing.join('、')}（批量删除未写入任何构件；` +
          '请从 ids 中去掉已不存在的构件，或刷新文档后重试）。',
      )
    }

    const targetIds = new Set(normalized)
    const reports = collectMemberReferencesMany(this.#v6, targetIds)
    const cascade = options.cascade === true
    let cascadedCount = 0
    for (const id of normalized) {
      const report = reports.get(id)
      if (report === undefined) continue
      if (!cascade && report.total > 0) {
        const member = memberById.get(id)
        if (member === undefined) continue
        throw new Error(this.#memberReferenceMessage(id, member, report))
      }
      cascadedCount += report.total
    }

    // ── 3. 一次构造删后文档（不写任何字段）──────────────────────────
    const before = this.#v6
    // 删除不回收结点：批内每根构件引用过的坐标，删完若不再被任何对象引用，
    // 就作为孤立结点保留（与单条 `removeMember` 同一口径）。
    const removedPoints = this.#memberReferencedPoints(
      normalized
        .map((id) => memberById.get(id))
        .filter((member): member is StructMember => member !== undefined),
    )
    const removedDocument = (): ProjectDocument => {
      const removed: ProjectDocument = {
        ...before,
        members: before.members.filter((member) => !targetIds.has(member.id)),
        ...(cascade
          ? {
              supports: before.supports.filter(
                (support) => !supportAnchorsMemberIn(support, targetIds),
              ),
              patterns: stripPatternLoadReferencesForMembers(before.patterns, targetIds),
              loadCases: stripTimeSeriesReferencesForMembers(before.loadCases, targetIds),
            }
          : {}),
      }
      const isolated = isolatedNodesAfterMemberRemoval(removed, removedPoints)
      return isolated === undefined ? removed : { ...removed, isolatedNodes: isolated }
    }

    // ── 4. 汇总：按输入 id 顺序，每根内部按文档顺序 ───────────────────
    const summary: {
      supports: number[]
      patternLoads: { patternId: number; loadIndex: number }[]
      timeSeriesLoads: { caseName: string; loadIndex: number; dof: number | string }[]
    } = { supports: [], patternLoads: [], timeSeriesLoads: [] }
    for (const id of normalized) {
      const report = reports.get(id)
      if (report === undefined) continue
      summary.supports.push(...report.supports.map((reference) => reference.supportId))
      summary.patternLoads.push(
        ...report.patternLoads.map((reference) => ({
          patternId: reference.patternId,
          loadIndex: reference.loadIndex,
        })),
      )
      summary.timeSeriesLoads.push(
        ...report.timeSeriesLoads.map((reference) => ({
          caseName: reference.caseName,
          loadIndex: reference.loadIndex,
          dof: reference.dof,
        })),
      )
    }

    // ── 5. 一条命令：执行/撤销各一次 derive ──────────────────────────
    const label =
      cascade && cascadedCount > 0
        ? `删构件 ${normalized.length} 根（含 ${cascadedCount} 处引用）`
        : `删构件 ${normalized.length} 根`
    this.#runCommand(
      defineCommand(label, () => {
        this.#v6 = removedDocument()
        // 执行与撤销都只重建一次依赖图（`#refreshAfterMemberEdit([])`）。
        // 不按 id 逐个 `invalidateMember`：那需要每根一次 `findBy(members)` 的
        // 线性查找（1000 根 × 10 万构件），正是本次要消除的逐根成本；派生本身
        // 会清边重建完整图，并已把 `result` 标脏。
        this.#refreshAfterMemberEdit([])
        return () => {
          this.#v6 = before
          this.#refreshAfterMemberEdit([])
        }
      }),
    )
    return summary
  }

  /** 无引用（或调用方已确认级联）时的"只删构件"路径——仍占一个撤销步。 */
  #removeMemberOnly(id: number): MemberCascadeRemoval | undefined {
    const member = this.get(id)
    if (!member) throw new Error(`未知构件: ${id}`)
    const report = collectMemberReferences(this.#v6, id)
    if (report.total > 0) throw new Error(this.#memberReferenceMessage(id, member, report))
    const before = this.#v6
    const removedPoints = this.#memberReferencedPoints([member])
    /** 删后文档：构件消失，结点仍以孤立结点保留（见 `removeMember` 的同款说明）。 */
    const removedDocument = (): ProjectDocument => {
      const removed: ProjectDocument = {
        ...this.#v6,
        members: removeById(this.#v6.members, id),
      }
      const isolated = isolatedNodesAfterMemberRemoval(removed, removedPoints)
      return isolated === undefined ? removed : { ...removed, isolatedNodes: isolated }
    }

    this.#runCommand(
      defineCommand(`删构件 ${id}`, () => {
        this.#v6 = removedDocument()
        this.#refreshAfterMemberEdit([id])
        return () => {
          this.#v6 = before
          this.#refreshAfterMemberEdit([id])
        }
      }),
    )
    return undefined
  }

  /**
   * 拒绝删除时的一条**可操作**消息：列全引用者，并按引用**种类**给出下一步。
   *
   * 旧文案不管引用者是荷载还是支座都写"请先删除这些支座"——用户会在界面里
   * 找不到那个支座（那是荷载），这条路直接走死。这里按实际存在的种类生成建议，
   * 并明确告诉用户还有一次到位的出口：界面里的「删除（含引用）」= 级联删除。
   */
  #memberReferenceMessage(
    id: number,
    member: StructMember,
    report: MemberReferenceReport,
  ): string {
    const labels = [
      ...report.patternLoads.map((reference) => reference.label),
      ...report.timeSeriesLoads.map((reference) => reference.label),
      ...report.supports.map((reference) => reference.label),
    ]
    const hasLoads = report.patternLoads.length + report.timeSeriesLoads.length > 0
    const hasSupports = report.supports.length > 0
    const advice =
      hasLoads && hasSupports
        ? '请先删除这些荷载和支座，或把荷载改到别的构件'
        : hasLoads
          ? '请先删除这些荷载，或把荷载改到别的构件'
          : '请先删除这些支座'
    return (
      `构件 ${id}（${member.name ?? member.kind}）仍被 ${report.total} 处引用：` +
      `${labels.join('、')}。${advice}，再删除该构件；` +
      '也可以在界面里选择「删除（含引用）」，一次删掉构件与这些引用（单步撤销）。'
    )
  }

  /**
   * 一根构件引用过的**全部坐标**（v6 控制点 + v7 内部连接点）。
   *
   * 删除构件后要把这些结点保留成孤立结点：内部连接点没有 v6 字段，
   * 只能从当前 v7 文档里按 member id 取（此时 v7 与 v6 视图是同一份状态）。
   */
  #memberReferencedPoints(members: readonly DocumentMember[]): readonly Point3[] {
    if (members.length === 0) return []
    // 批量删除要一次扫描：逐根调用本函数会为每根重建 20 万条 joint 的 Map，
    // 1000 根 × 10 万构件实测 51 s（O(成员数 × 文档规模)）。
    const targetIds = new Set(members.map((member) => member.id))
    const interiorByMember = new Map<number, readonly number[]>()
    for (const entry of this.#doc.members) {
      if (!targetIds.has(entry.id) || entry.interiorJoints === undefined) continue
      interiorByMember.set(entry.id, entry.interiorJoints)
    }
    const jointById =
      interiorByMember.size === 0
        ? new Map<number, Joint>()
        : new Map(this.#doc.joints.map((joint) => [joint.id, joint] as const))
    const points: Point3[] = []
    const known = new Set<string>()
    const append = (point: Point3): void => {
      const key = nodeKey(point)
      if (known.has(key)) return
      known.add(key)
      points.push(point)
    }
    for (const member of members) {
      for (const point of memberControlPoints(member)) append(point)
      for (const jointId of interiorByMember.get(member.id) ?? []) {
        const joint = jointById.get(jointId)
        if (joint !== undefined) append(joint.coords)
      }
    }
    return points
  }

  /* ─────────────────────────── 打断构件（P6.6） ─────────────────────────── */

  /**
   * 在构件的比例位置 `at`（0–1，i→j）**打断**一根框架构件——一条命令、一步撤销。
   *
   * 这是 P6.6「跨内集中力」的存储底座，也是未来通用「打断」命令的入口：
   * 内核 `frame3d` 没有单元内点荷载，产品变通是在荷载位置把构件一分为二、
   * 再用既有结点荷载表达集中力。因此打断必须**先把所有引用迁移到正确的段**，
   * 否则荷载 / 支座会随几何变化静默跑到另一段上（结果看起来完全正常）。
   *
   * ## 分段口径
   *
   * | 项 | i..split（原 id） | split..j（新 id） |
   * |---|---|---|
   * | 几何 | `[i, split]` | `[split, j]` |
   * | `beta` | 原值 | 原值（两段同向） |
   * | 截面 / 材料 / 面行为 | 原值 | 原值 |
   * | 端部释放 | 原 `releases.i` | 原 `releases.j`；**打断处刚接** |
   * | 端部偏心 | 原 `offsets.i` | 原 `offsets.j`；打断处 0 |
   * | 塑性铰 | 原 `plasticHinge.i` | 原 `plasticHinge.j`；打断处无铰 |
   * | 名称 | 原名 | 原名 + `#新id`（重名时再追加序号） |
   * | 编组 | 原 `groupIds` | 原 `groupIds`（两段同组） |
   *
   * ## 引用迁移
   *
   * - 原 **j 端**的支座 / 结点荷载 / 强制位移 / 时程荷载 → 改锚第二段 j 端；
   *   i 端不动（原 id 的第一段仍以 i 为起点）。
   * - **线荷载**按位置拆分：`q1=q`、`q2=q(at)` 给第一段；`q1=q(at)`、`q2=q2`
   *   给第二段（均布保持均布，三角形 / 梯形保持线性）。温度 / 应变两段同值。
   * - **施工阶段** `activates` / `deactivates` 里的原 id 替换成 `[原 id, 新 id]`：
   *   两段同阶段激活 / 拆除，否则第二段永远不会出现在阶段模型里。
   *
   * ## 显式拒绝（不静默降级）
   *
   * - 变截面 `taper`（截面按桩号变化，打断点处的截面语义要重新定义）；
   * - 构件级细分 `segments > 1`（已有中间结点，与"在比例位置打断"是两套分段机制）；
   * - 非框架构件（面 / 体块没有"沿杆长"的语义）；
   * - `at` 不在 0–1 开区间内，或与端点落在结点容差内（那样得到零长度构件）。
   *
   * @throws 上述任一情形，或构件不存在时抛出可操作错误；失败时文档不变。
   */
  splitMember(memberId: number, at: number): SplitMemberResult {
    const member = this.get(memberId)
    if (member === undefined) {
      throw new Error(
        `构件 #${String(memberId)} 不存在：打断必须作用在已有构件上。` +
          '请先在模型树里选中一根框架构件。',
      )
    }
    if (member.kind !== 'frame') {
      throw new Error(
        `构件 #${String(memberId)} 是${member.kind === 'surface' ? '面' : '体块'}构件，` +
          '不能沿杆长打断：打断只对框架（frame）有"位置"语义。' +
          '面请改角点、体块请改顶点来细分几何。',
      )
    }
    if (member.taper !== undefined) {
      throw new Error(
        `构件 #${String(memberId)} 是变截面构件（taper），不能直接打断：` +
          '截面按桩号变化，打断点处的截面要重新定义。请先删除变截面定义（改为常截面）再打断。',
      )
    }
    if (member.segments !== undefined && member.segments > 1) {
      throw new Error(
        `构件 #${String(memberId)} 已按 segments=${String(member.segments)} 细分，不能直接打断：` +
          '两套分段机制叠加会让"这根构件到底几段"无法解释。请先把 segments 改回 1，再打断。',
      )
    }
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0 || at >= 1) {
      throw new Error(
        `打断位置 at=${describeValue(at)} 必须是 0–1 之间的有限数（i→j 的比例，不含端点）：` +
          '端点位置请直接用端部结点荷载，不要打断。',
      )
    }
    const anchors = memberAnchorPoints(member)
    if (anchors === undefined || anchors.length !== 2) {
      throw new Error(
        `构件 #${String(memberId)} 的控制点不是恰好 2 个，不能按比例打断：` +
          '框架构件的几何必须是 [i, j] 两个端点。请先修正几何。',
      )
    }
    const [start, finish] = anchors
    if (start === undefined || finish === undefined) {
      throw new Error(`构件 #${String(memberId)} 的端点读不出来，无法打断。`)
    }
    const point: Point3 = [
      start[0] + (finish[0] - start[0]) * at,
      start[1] + (finish[1] - start[1]) * at,
      start[2] + (finish[2] - start[2]) * at,
    ]
    if (nodeKey(point) === nodeKey(start) || nodeKey(point) === nodeKey(finish)) {
      throw new Error(
        `打断位置 at=${String(at)} 与构件 #${String(memberId)} 的端点落在结点容差` +
          `（${String(NODE_SNAP_TOLERANCE)} m）内，会得到零长度构件：` +
          '端点处请直接施加端部结点荷载，不要打断。',
      )
    }
    this.#assertNextIdFresh()

    let newMemberId = 0
    this.#runCommand(
      defineCommand(`打断构件 ${String(memberId)}`, () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        newMemberId = allocation.id
        const {
          name: originalName,
          releases,
          offsets,
          plasticHinge,
          ...rest
        } = member
        const secondName = splitMemberName(before.members, member, allocation.id)
        const first: StructMember = {
          ...rest,
          points: [start, point],
          ...(originalName === undefined ? {} : { name: originalName }),
          ...(releases?.i === undefined ? {} : { releases: { i: releases.i } }),
          ...(offsets?.i === undefined ? {} : { offsets: { i: offsets.i } }),
          ...(plasticHinge?.i === undefined
            ? {}
            : {
                plasticHinge: {
                  i: plasticHinge.i,
                  ...(plasticHinge.alpha === undefined ? {} : { alpha: plasticHinge.alpha }),
                },
              }),
        }
        const second: StructMember = {
          ...rest,
          id: allocation.id,
          points: [point, finish],
          ...(secondName === undefined ? {} : { name: secondName }),
          ...(releases?.j === undefined ? {} : { releases: { j: releases.j } }),
          ...(offsets?.j === undefined ? {} : { offsets: { j: offsets.j } }),
          ...(plasticHinge?.j === undefined
            ? {}
            : {
                plasticHinge: {
                  j: plasticHinge.j,
                  ...(plasticHinge.alpha === undefined ? {} : { alpha: plasticHinge.alpha }),
                },
              }),
        }
        /** 原构件位置替换成两段（顺序：i..split 在前，split..j 在后）。 */
        const members: StructMember[] = []
        for (const candidate of before.members) {
          if (candidate.id === memberId) members.push(first, second)
          else members.push(candidate)
        }
        const supports = before.supports.map((support) =>
          support.target.kind === 'member-end' &&
          support.target.member === memberId &&
          support.target.end === 'j'
            ? { ...support, target: { ...support.target, member: allocation.id } }
            : support,
        )
        const patterns = before.patterns.map((pattern) => ({
          ...pattern,
          loads: pattern.loads.flatMap((load) =>
            splitLoadForMember(load, memberId, allocation.id, at),
          ),
        }))
        const loadCases = before.loadCases.map((loadCase) =>
          splitCaseReferences(loadCase, memberId, allocation.id),
        )
        const next: ProjectDocument = {
          ...before,
          nextId: allocation.nextId,
          members,
          supports,
          patterns,
          loadCases,
        }
        this.#v6 = next
        this.#refreshAfterMemberEdit([memberId, allocation.id])
        return () => {
          this.#v6 = before
          this.#refreshAfterMemberEdit([memberId, allocation.id])
        }
      }),
    )
    return { memberId, newMemberId, point, ratio: at }
  }

  /* ─────────────────────────── 孤立结点 CRUD ─────────────────────────── */

  /**
   * 新建**孤立结点**（点画锚点），返回它在 `isolatedNodes` 里的下标。
   *
   * ## 为什么没有 id
   *
   * 孤立结点没有其它实体引用它（支座只认 `member-end`、荷载锚在构件端点上），
   * 身份就是坐标。给它发 id 只会多一套需要持久化、需要在删除后保序的编号，
   * 而没有任何引用方。删除按数组下标（与荷载条目同一取舍：删除会让后面的条目
   * 前移，调用方不要缓存下标）。
   *
   * ## 守卫
   *
   * - 坐标必须是 3 个有限数（米）；
   * - 与**已有构件控制点**重合时拒绝：那个位置已经由构件端点形成结点，再放一个
   *   孤立结点是重复数据（派生也不会多出结点）。提示用户直接画构件；
   * - 与另一个孤立结点重合时拒绝（重复点没有意义）。
   *
   * 孤立结点**不参与派生**，所以这里不重建依赖图、不失效结果——但文档确实变了，
   * 因此仍走同一条命令栈（可撤销、由调用方的 `edit()` 发 `document-changed`）。
   */
  addIsolatedNode(point: Point3): number {
    this.#assertIsolatedNodePoint(point)
    const nodes = this.#v6.isolatedNodes ?? []
    const key = nodeKey(point)
    if (nodes.some((candidate) => nodeKey(candidate) === key)) {
      throw new Error(
        `孤立结点 (${point.join(', ')}) 已经存在（结点容差 ${NODE_SNAP_TOLERANCE} m）：` +
          '同一位置不需要两个孤立结点，请直接使用已有的那个。',
      )
    }
    const owner = this.#memberOwningPoint(point)
    if (owner !== undefined) {
      throw new Error(
        `孤立结点 (${point.join(', ')}) 与构件 ${owner} 的端点重合：` +
          '该位置已经由构件端点形成结点，不需要再建孤立结点。' +
          '若要继续在此处连接新构件，请直接从该结点画构件。',
      )
    }
    let createdIndex = 0
    this.#runCommand(
      defineCommand(`新建孤立结点 (${point.map((value) => value.toFixed(3)).join(', ')})`, () => {
        const before = this.#v6
        const next = [...(before.isolatedNodes ?? []), [point[0], point[1], point[2]] as Point3]
        createdIndex = next.length - 1
        this.#v6 = { ...before, isolatedNodes: next }
        return () => {
          const current = this.#v6
          const rest = removeIsolatedAtIndex(current.isolatedNodes ?? [], createdIndex)
          const { isolatedNodes: _isolated, ...withoutKey } = current
          this.#v6 =
            rest.length === 0 ? withoutKey : { ...withoutKey, isolatedNodes: rest }
        }
      }),
    )
    return createdIndex
  }

  /**
   * 删除一个**孤立结点**（按 `isolatedNodes` 下标）——可撤销。
   *
   * 下标就是用户在列表/画布里点到的那个条目；与荷载条目一样**不缓存**：
   * 删除会让后面的条目前移。撤销把该条目插回原下标，保持原有顺序。
   *
   * ## 删除前必须检查引用
   *
   * 这个**兼容入口**仍按下标寻址（v6 形状的 `isolatedNodes` 数组）；内部它就是一个
   * 没有构件引用的 joint（v7 里有 id，用 `joints()` / `removeJoint(id)`）。
   * 一个坐标簇可能同时被构件控制点 /
   * Link / 刚性连接 / 编组节点引用。此时删掉孤立结点**不会**让那些对象消失，
   * 只会让"这里有一个独立节点"的记录消失：用户以为删干净了，`list_joints`
   * 却仍会列出同一个坐标，求解也照旧在用它。因此有引用时整条拒绝（在
   * `#runCommand` 之前抛错，文档与撤销栈都不变），错误里点名引用方。
   *
   * 与构件删除的默认策略一致：先让用户解除引用，不静默级联。删除构件/连接
   * 时用户已经明确知道自己在删什么，而删一个"点"顺手带走结构对象是危险的。
   */
  removeIsolatedNode(index: number): void {
    const nodes = this.#v6.isolatedNodes ?? []
    if (!Number.isInteger(index) || index < 0 || index >= nodes.length) {
      throw new Error(
        `孤立结点下标 ${String(index)} 越界：当前有 ${nodes.length} 个孤立结点，` +
          `合法下标是 0–${Math.max(0, nodes.length - 1)}。`,
      )
    }
    const removed = nodes[index]
    if (removed === undefined) {
      throw new Error(`孤立结点下标 ${index} 越界：当前有 ${nodes.length} 个孤立结点。`)
    }
    const references = this.#referencesAtPoint(removed)
    if (references.length > 0) {
      throw new Error(
        `孤立结点 (${removed.map((value) => value.toFixed(3)).join(', ')}) 仍被 ` +
          `${references.join('、')} 引用：删除这个结点会让它们的锚点悬空。` +
          '请先删除引用它的连接 / 刚性连接、移动构件，或从编组移除该节点引用后重试；' +
          '本次没有改动文档，也没有占用撤销步。',
      )
    }
    this.#runCommand(
      defineCommand(`删除孤立结点 (${removed.map((value) => value.toFixed(3)).join(', ')})`, () => {
        const before = this.#v6
        const rest = removeIsolatedAtIndex(before.isolatedNodes ?? [], index)
        const { isolatedNodes: _isolated, ...withoutKey } = before
        this.#v6 =
          rest.length === 0 ? withoutKey : { ...withoutKey, isolatedNodes: rest }
        return () => {
          const current = this.#v6
          const restored = [...(current.isolatedNodes ?? [])]
          restored.splice(index, 0, removed)
          this.#v6 = { ...current, isolatedNodes: restored }
        }
      }),
    )
  }

  /** 孤立结点坐标守卫：3 个有限数（米）。 */
  #assertIsolatedNodePoint(point: unknown): asserts point is Point3 {
    if (
      !Array.isArray(point) ||
      point.length !== 3 ||
      !point.every((value) => typeof value === 'number' && Number.isFinite(value))
    ) {
      throw new Error(
        `孤立结点坐标必须是 3 个有限数（米），实际 ${describeValue(point)}；` +
          'NaN / Infinity 会让结点合并键失真，多个坏坐标会并成同一个结点。',
      )
    }
  }

  /** 坐标是否落在某根构件的控制点上；返回构件 id（用于可操作提示）。 */
  #memberOwningPoint(point: Point3): number | undefined {
    const key = nodeKey(point)
    for (const member of this.#v6.members) {
      if (!Array.isArray(member.points)) continue
      for (const candidate of member.points) {
        if (nodeKey(candidate) === key) return member.id
      }
    }
    return undefined
  }

  /**
   * 列出**引用某个坐标簇**的对象（删除孤立结点前的守卫用）。
   *
   * 与 `struct.list_joints` 的"引用"口径一致：构件控制点（`points` /
   * `corners` / `vertices`）、Link / 刚性连接端点、编组 `nodeRefs`。
   * 支座与结点荷载锚在**构件端点**上，因此已经包含在"构件"这一项里，
   * 不再单独列——同一个物理锚点报两次会让用户以为有两类引用要处理。
   *
   * 返回的是**给人看的短标签**（`构件 3` / `连接 12` / `刚性连接 4` /
   * `编组 7`），由调用方拼进可操作错误。畸形条目直接跳过：本函数只服务于
   * 删除守卫，不能因为文档里有一条坏数据就抛 TypeError（校验器会报那个问题）。
   */
  #referencesAtPoint(point: Point3): readonly string[] {
    const matches = (candidate: unknown): boolean =>
      Array.isArray(candidate) &&
      candidate.length >= 3 &&
      sameNodePoint(candidate, point, NODE_SNAP_TOLERANCE)

    const references: string[] = []
    for (const member of this.#v6.members) {
      const controlPoints: readonly unknown[] = [
        ...(Array.isArray(member.points) ? member.points : []),
        ...(Array.isArray(member.corners) ? member.corners : []),
        ...(Array.isArray(member.vertices) ? member.vertices : []),
      ]
      if (controlPoints.some(matches)) references.push(`构件 ${member.id}`)
    }
    for (const link of this.#v6.links ?? []) {
      if (Array.isArray(link.positions) && link.positions.some(matches)) {
        references.push(`连接 ${link.id}`)
      }
    }
    for (const rigidLink of this.#v6.rigidLinks ?? []) {
      if (Array.isArray(rigidLink.positions) && rigidLink.positions.some(matches)) {
        references.push(`刚性连接 ${rigidLink.id}`)
      }
    }
    for (const group of this.#v6.groups ?? []) {
      if (Array.isArray(group.nodeRefs) && group.nodeRefs.some(matches)) {
        references.push(`编组 ${group.id}`)
      }
    }
    return references
  }

  /* ─────────────────────── 结点（joints）一等实体 ─────────────────────── */

  /**
   * 全部结点（v7 的 `joints`，文档顺序）。
   *
   * Phase 2 起结点是**文档实体**：`id` 文档内唯一、删除不复用、独立水位线
   * `nextJointId`。构件只存对它们的引用（`#doc` 的 v7 形状），
   * {@link snapshot} 把同一份状态投影回 v6 形状供既有消费者使用。
   */
  joints(): readonly Joint[] {
    return this.#doc.joints
  }

  /** 按 id 取结点（与 `get(memberId)` 同一约定：不认识就返回 `undefined`）。 */
  getJoint(id: number): Joint | undefined {
    return findBy(this.#doc.joints, id)
  }

  /**
   * 按坐标找结点（`nodeKey` 容差 = 派生合并结点同一口径）。
   *
   * 只读：用来回答"这个坐标上现在有没有结点"，不做任何吸附写入。
   */
  jointAt(point: Point3): Joint | undefined {
    if (!isPoint3(point)) return undefined
    // 逐轴比较量化后的坐标（`sameNodePoint`）而不是先拼 `nodeKey`：
    // 10 万构件（20 万 joint）上逐个 `nodeKey` 要 200 ms，逐轴比较是它的 1/20。
    return this.#doc.joints.find((joint) =>
      sameNodePoint(joint.coords, point, NODE_SNAP_TOLERANCE),
    )
  }

  /**
   * 引用某结点的全部文档实体（构件端点 / 构件内部连接点 / 支座 / 结点荷载 /
   * 编组 / 刚性连接）。
   *
   * 只读、结构化：界面在"删除结点"前先列引用者，`removeJoint` 的拒绝消息与
   * 它共用同一份实现——两处不会出现"界面说 2 处、删除说 3 处"。
   */
  jointReferences(jointId: number): readonly JointReferenceSite[] {
    return this.#jointReferenceSites(jointId)
  }

  /** 构件的**端点** joint id（有序；v7 的 `members[].joints`）。 */
  memberJoints(memberId: number): readonly number[] | undefined {
    return this.#doc.members.find((member) => member.id === memberId)?.joints
  }

  /**
   * 构件的**内部连接点** joint id（按 i→j 的 t 升序；没有时返回空数组）。
   *
   * v6 视图没有这个字段，所以它是从 v7 文档读的唯一口径（界面 / AI 工具用）。
   */
  memberInteriorJoints(memberId: number): readonly number[] {
    const member = this.#doc.members.find((candidate) => candidate.id === memberId)
    return member?.interiorJoints ?? []
  }

  /**
   * 新建结点，返回它的 id（**一步撤销**）。
   *
   * 写入口唯一：同一坐标（1 µm 容差）已有结点时**吸附**到它并返回既有 id，
   * 不产生重复结点——`0.30000000000000004` 与 `0.3` 在 v7 里只能是同一个结点。
   * 需要"同一坐标两个独立结点"（T 形连接断开）时用 {@link splitJoint}。
   *
   * 新结点还没有任何引用：它在 v6 视图里表现为一个**孤立结点**
   * （`snapshot().isolatedNodes`），与点画锚点同一语义。
   */
  addJoint(coords: Point3, name?: string): number {
    const point = assertJointCoords(coords, '新建结点')
    const existing = this.jointAt(point)
    if (existing !== undefined) return existing.id
    const id = this.#doc.nextJointId
    const joint: Joint = {
      id,
      coords: point,
      ...(typeof name === 'string' && name.trim() !== '' ? { name } : {}),
    }
    const next: ProjectDocumentV7 = {
      ...this.#doc,
      joints: [...this.#doc.joints, joint],
      nextJointId: id + 1,
    }
    // 新结点没有任何引用，不可能新引入文档 error：不做 O(M) 的 v7 校验。
    this.#applyJointCommand(`新建结点 ${formatPoint(point)}`, next, [])
    return id
  }

  /**
   * 移动一个结点到新坐标——**按 id**（一步撤销）。
   *
   * 与按坐标的 {@link moveJoint} 的区别：这里移动的是**这一个** joint 身份，
   * 引用它的构件端点 / 支座 / 荷载 / 编组 / 刚性连接自动跟随（它们引用 id，
   * 不复制坐标）。移动后若新坐标与另一个结点重合，**拒绝**而不是静默合并：
   * "合并两个结点"是 {@link joinJoints} 的语义，会重映射引用，不能顺手发生。
   *
   * @throws 结点不存在、坐标非法、目标坐标已有结点、或移动会新引入文档 error
   *         （零长度构件、构件内部连接点偏离直线等）时抛出；文档与撤销栈不变。
   */
  updateJoint(id: number, coords: Point3): void {
    const joint = this.#requireJoint(id, '移动结点')
    const point = assertJointCoords(coords, `移动结点 ${id} 的坐标`)
    if (sameNodePoint(joint.coords, point, NODE_SNAP_TOLERANCE)) return
    const occupied = this.#jointAt(point, id)
    if (occupied !== undefined) {
      throw new Error(
        `结点 ${id} 不能移到 ${formatPoint(point)}：那里已经有结点 ${occupied.id}。` +
          '两个结点重合会让"这个坐标属于哪个 joint"无法回答。' +
          `要合并请用 joinJoints（会把引用全部重映射到其中一个）；本次没有改动文档，也没有占用撤销步。`,
      )
    }
    const next: ProjectDocumentV7 = {
      ...this.#doc,
      joints: this.#doc.joints.map((candidate) =>
        candidate.id === id ? { ...candidate, coords: point } : candidate,
      ),
    }
    const affected = this.#membersReferencingJoint(id)
    // 没有构件引用它（孤立结点 / 只被支座锚定）时，移动不改变任何单元几何。
    if (affected.length > 0) {
      this.#assertNoNewJointErrors(
        next,
        `移动结点 ${id}（${formatPoint(joint.coords)} → ${formatPoint(point)}）`,
      )
    }
    this.#applyJointCommand(`移动结点 ${id}`, next, affected)
  }

  /**
   * 删除一个结点（一步撤销）。
   *
   * 被构件（端点 / 内部连接点）、支座、结点荷载、编组节点成员或刚性连接引用时
   * **整条拒绝**并列出全部引用方——删除会让那些引用悬空。错误消息给出逐类处理
   * 建议（先删引用 / 用 joinJoints 合并 / 用 removeInteriorJoint 断开 T 形连接），
   * 失败时不改文档、不占撤销步。
   */
  removeJoint(id: number): void {
    const joint = this.#requireJoint(id, '删除结点')
    const report = this.#jointReferenceReport(id)
    if (report.total > 0) {
      throw new Error(
        `结点 ${id}（${formatPoint(joint.coords)}）仍被 ${report.total} 处引用：` +
          `${report.labels.join('、')}。删除它会让这些引用悬空。` +
          '请先删除 / 改锚这些引用（构件端点用 joinJoints 合并或改引其它结点，' +
          'T 形连接用 removeInteriorJoint 断开），再删除该结点；' +
          '本次没有改动文档，也没有占用撤销步。',
      )
    }
    const next: ProjectDocumentV7 = {
      ...this.#doc,
      joints: this.#doc.joints.filter((candidate) => candidate.id !== id),
    }
    // 没有任何引用：删除不可能新引入 error。
    this.#applyJointCommand(`删除结点 ${id}`, next, [])
  }

  /**
   * **合并两个结点**：把 `source` 并入 `target`（保留 `target` 的 id 与坐标），
   * 所有对 `source` 的引用改引 `target`，`source` 删除——一条命令、一步撤销。
   *
   * 重映射范围：构件端点（`members[].joints`）、构件内部连接点
   * （`interiorJoints`）、支座、结点荷载 / 强制位移、编组节点成员
   * （`jointIds`）、刚性连接 master / slave。
   *
   * 合并会**新引入文档 error** 时整批拒绝（不写半截文档）：同构件两端合并成
   * 零长度构件、构件内重复 joint、内部连接点落到端点、刚性连接两端变同一个
   * 结点、同一结点上出现两个支座等。错误消息逐条列出原因。
   *
   * @throws `source` / `target` 不存在、相同，或合并后会出现新的 error 时抛出。
   */
  joinJoints(target: number, source: number): void {
    const keep = this.#requireJoint(target, '合并结点')
    const drop = this.#requireJoint(source, '合并结点')
    if (target === source) {
      throw new Error(
        `joinJoints 的两个参数是同一个结点 ${target}：合并是"两个 → 一个"，` +
          '同一个结点不需要合并（也不会占用撤销步）。',
      )
    }
    const remap = (value: number): number => (value === source ? target : value)
    const nextMembers = this.#doc.members.map((member) => {
      const joints = member.joints.map(remap)
      const interior =
        member.interiorJoints === undefined ? undefined : member.interiorJoints.map(remap)
      return {
        ...member,
        joints,
        ...(interior === undefined ? {} : { interiorJoints: interior }),
      }
    })
    const nextSupports = this.#doc.supports.map((support) => ({
      ...support,
      joint: remap(support.joint),
    }))
    const nextGroups = this.#doc.groups.map((group) => {
      const jointIds: unknown = group['jointIds']
      if (!Array.isArray(jointIds)) return group
      const ids = new Set<number>()
      for (const entry of jointIds) {
        if (typeof entry === 'number') ids.add(remap(entry))
      }
      const sorted = [...ids].sort((left, right) => left - right)
      return {
        ...group,
        ...(sorted.length === 0 ? {} : { jointIds: sorted }),
      }
    })
    const nextPatterns = this.#doc.patterns.map((pattern) => ({
      ...pattern,
      loads: pattern.loads.map((load) => {
        if (!isRecord(load)) return load
        if (load['kind'] !== 'nodal' && load['kind'] !== 'displacement') return load
        const joint: unknown = load['joint']
        return typeof joint === 'number' ? { ...load, joint: remap(joint) } : load
      }),
    }))
    const nextRigidLinks =
      this.#doc.rigidLinks === undefined
        ? undefined
        : this.#doc.rigidLinks.map((link) => ({
            ...link,
            master: remap(link.master),
            slave: remap(link.slave),
          }))
    const next: ProjectDocumentV7 = {
      ...this.#doc,
      joints: this.#doc.joints.filter((joint) => joint.id !== source),
      members: nextMembers,
      supports: nextSupports,
      groups: nextGroups,
      patterns: nextPatterns,
      ...(nextRigidLinks === undefined ? {} : { rigidLinks: nextRigidLinks }),
    }
    // 同一结点上出现两个支座：v7 校验器只管锚点存在，但两个约束叠在同一结点上
    // 在工程语义里是"重复约束"（v6 视图会投影成同一 member-end 上的两条支座，
    // v6 校验器报 support-target-duplicate）。这里显式拒绝，让用户先合并支座。
    const supportJoints = new Set<number>()
    for (const support of nextSupports) {
      if (supportJoints.has(support.joint)) {
        throw new Error(
          `合并结点 ${target} ← ${source} 被拒绝：合并后同一结点 ${support.joint} 上会有两个支座` +
            `（结点 ${target} 与 ${source} 各自带着支座）。两个约束叠在同一个结点上是重复约束；` +
            '请先删除其中一个支座（或把两个支座的预设备并成一个），再合并结点；' +
            '本次没有改动文档，也没有占用撤销步。',
        )
      }
      supportJoints.add(support.joint)
    }
    this.#assertNoNewJointErrors(
      next,
      `合并结点 ${target}（${formatPoint(keep.coords)}）← ${source}（${formatPoint(drop.coords)}）`,
    )
    const affected = new Set<number>()
    for (const id of this.#membersReferencingJoint(target)) affected.add(id)
    for (const id of this.#membersReferencingJoint(source)) affected.add(id)
    this.#applyJointCommand(
      `合并结点 ${target} ← ${source}`,
      next,
      [...affected],
    )
  }

  /**
   * **拆分结点**：把"被多个引用点共享的同一个 joint"拆成每个引用点各一个
   * （坐标相同、id 不同），返回新建的 joint id（一步撤销）。
   *
   * 引用点 = 构件的每个端点引用 + 每个内部连接点引用。**第一个**引用点保留原
   * joint（因此支座 / 荷载 / 编组 / 刚性连接仍然指向它）；其余引用点各拿一个新
   * joint。这正是"两根梁在柱顶共用一个结点，现在要把其中一根从这里断开"的语义：
   * 断开后移动一根梁不会带走另一根。
   *
   * 坐标不变、只改身份，所以几何 / 派生结果不变（v6 视图里它们仍然是同一个坐标）。
   * 引用点少于 2 个时没有可拆的东西，返回空数组、不占撤销步。
   *
   * @throws 结点不存在时抛出。
   */
  splitJoint(id: number): readonly number[] {
    const shared = this.#requireJoint(id, '拆分结点')
    const sites: { readonly memberId: number; readonly kind: 'endpoint' | 'interior'; readonly index: number }[] = []
    for (const member of this.#doc.members) {
      for (const [index, jointId] of member.joints.entries()) {
        if (jointId === id) sites.push({ memberId: member.id, kind: 'endpoint', index })
      }
      for (const [index, jointId] of (member.interiorJoints ?? []).entries()) {
        if (jointId === id) sites.push({ memberId: member.id, kind: 'interior', index })
      }
    }
    if (sites.length <= 1) return []

    let cursor = this.#doc.nextJointId
    const newJoints: Joint[] = []
    const created: number[] = []
    /** 每个"引用点"分配到的 joint id（第一个保持原 id）。 */
    const assignment = new Map<string, number>()
    const siteKey = (memberId: number, kind: string, index: number): string =>
      `${String(memberId)}:${kind}:${String(index)}`
    for (const [position, site] of sites.entries()) {
      if (position === 0) {
        assignment.set(siteKey(site.memberId, site.kind, site.index), id)
        continue
      }
      const createdId = cursor
      cursor += 1
      created.push(createdId)
      newJoints.push({ id: createdId, coords: shared.coords })
      assignment.set(siteKey(site.memberId, site.kind, site.index), createdId)
    }

    const nextMembers = this.#doc.members.map((member) => {
      const joints = member.joints.map((jointId, index) =>
        jointId === id ? (assignment.get(siteKey(member.id, 'endpoint', index)) ?? jointId) : jointId,
      )
      if (member.interiorJoints === undefined) return { ...member, joints }
      const interior = member.interiorJoints.map((jointId, index) =>
        jointId === id ? (assignment.get(siteKey(member.id, 'interior', index)) ?? jointId) : jointId,
      )
      return { ...member, joints, interiorJoints: interior }
    })
    const next: ProjectDocumentV7 = {
      ...this.#doc,
      joints: [...this.#doc.joints, ...newJoints],
      members: nextMembers,
      nextJointId: cursor,
    }
    // 拆开只改身份、不改坐标：几何与派生结果都不变，不需要 O(M) 的 v7 校验。
    const affected = new Set<number>()
    for (const site of sites) affected.add(site.memberId)
    this.#applyJointCommand(
      `拆分结点 ${id}（${String(sites.length)} 个引用点）`,
      next,
      [...affected],
    )
    return created
  }

  /**
   * 把一个结点登记为构件 `memberId` 的**内部连接点**（T 形 / 中段交点）——
   * 一步撤销，**不拆分构件**。
   *
   * 内部连接点没有几何自由度：它必须落在构件 i→j 的直线段**内部**
   * （到线段距离 ≤ 1 µm、参数 t ∈ (0,1)），且两端不重合。派生时按 t 切成
   * 多个单元（`member.interiorJoints`，计划 §3.1），截面 / 构件级结果 /
   * 设计验算仍然作用在**这一根**构件上。
   *
   * 已登记过（或就是构件端点）时显式拒绝，不静默重复；按 t 升序保存。
   */
  addInteriorJoint(memberId: number, jointId: number): void {
    const member = this.get(memberId)
    if (member === undefined) throw new Error(`未知构件: ${memberId}`)
    if (member.kind !== 'frame') {
      throw new Error(
        `构件 ${memberId} 是${member.kind === 'surface' ? '面' : member.kind === 'solid' ? '体块' : '连接'}构件，` +
          '不能带内部连接点：内部连接点只对框架（frame）有"沿杆长参数 t"的语义。',
      )
    }
    const joint = this.#requireJoint(jointId, `把结点登记为构件 ${memberId} 的内部连接点`)
    const entry = this.#doc.members.find((candidate) => candidate.id === memberId)
    if (entry === undefined) throw new Error(`未知构件: ${memberId}`)
    if (entry.joints.includes(jointId)) {
      throw new Error(
        `结点 ${jointId} 已经是构件 ${memberId} 的端点：内部连接点必须落在两端之间。` +
          '要在端点上连接请直接用构件端点，或把结点移到构件中间再加。',
      )
    }
    const interior = entry.interiorJoints ?? []
    if (interior.includes(jointId)) {
      throw new Error(
        `结点 ${jointId} 已经是构件 ${memberId} 的内部连接点：同一位置不需要登记两次` +
          '（本次没有改动文档，也没有占用撤销步）。',
      )
    }
    const ends = this.#memberV7EndCoords(entry)
    if (ends === undefined) {
      throw new Error(
        `构件 ${memberId} 的两端引用读不出坐标，无法登记内部连接点；请先修正该构件的 joint 引用。`,
      )
    }
    const [start, end] = ends
    const placement = segmentPlacement(joint.coords, start, end)
    if (placement === undefined) {
      throw new Error(
        `构件 ${memberId} 的两端在结点容差内重合（零长度构件），无法登记内部连接点；请先拉开两端。`,
      )
    }
    if (placement.t <= 0 || placement.t >= 1) {
      throw new Error(
        `结点 ${jointId}（${formatPoint(joint.coords)}）落在构件 ${memberId} 的端点或延长线上` +
          `（参数 t=${placement.t.toPrecision(6)}）：内部连接点必须严格落在两端之间。`,
      )
    }
    if (!(placement.distance <= NODE_SNAP_TOLERANCE)) {
      throw new Error(
        `结点 ${jointId}（${formatPoint(joint.coords)}）不在构件 ${memberId} 的直线段上：` +
          `到 i→j 线段的距离 ${placement.distance.toExponential(3)} m 超过容差 ${NODE_SNAP_TOLERANCE} m。` +
          '内部连接点必须落在构件直线上（将来支持折线 / 曲线构件后再放宽）。',
      )
    }
    // 按 t 升序保存：派生按 t 切分单元，顺序不稳定会让等价模型得到两个不同的文档。
    const ordered = interior
      .map((id) => {
        const candidate = this.#doc.joints.find((item) => item.id === id)
        const placementOf = candidate === undefined
          ? undefined
          : segmentPlacement(candidate.coords, start, end)
        return { id, t: placementOf?.t ?? Number.NEGATIVE_INFINITY }
      })
      .concat([{ id: jointId, t: placement.t }])
      .sort((left, right) => left.t - right.t)
      .map((item) => item.id)
    const nextMembers = this.#doc.members.map((candidate) =>
      candidate.id === memberId ? { ...candidate, interiorJoints: ordered } : candidate,
    )
    const next: ProjectDocumentV7 = { ...this.#doc, members: nextMembers }
    this.#assertNoNewJointErrors(
      next,
      `把结点 ${jointId} 登记为构件 ${memberId} 的内部连接点`,
    )
    this.#applyJointCommand(
      `构件 ${memberId} 加内部连接点 ${jointId}`,
      next,
      [memberId],
    )
  }

  /**
   * 断开一个内部连接点（一步撤销）：从 `interiorJoints` 移除该结点。
   *
   * 该结点**仍被其它构件 / 支座 / 荷载 / 编组 / 刚性连接引用**时保留它；
   * 否则一起删除（它就是为这个 T 形连接而存在的）。两条路都在同一条命令里。
   */
  removeInteriorJoint(memberId: number, jointId: number): void {
    const member = this.get(memberId)
    if (member === undefined) throw new Error(`未知构件: ${memberId}`)
    const entry = this.#doc.members.find((candidate) => candidate.id === memberId)
    if (entry === undefined) throw new Error(`未知构件: ${memberId}`)
    const interior = entry.interiorJoints ?? []
    if (!interior.includes(jointId)) {
      throw new Error(
        `结点 ${jointId} 不是构件 ${memberId} 的内部连接点` +
          (interior.length === 0
            ? '（该构件没有内部连接点）。'
            : `（现有内部连接点：${interior.join('、')}）。`) +
          '本次没有改动文档，也没有占用撤销步。',
      )
    }
    const remaining = interior.filter((id) => id !== jointId)
    const nextMembers = this.#doc.members.map((candidate) => {
      if (candidate.id !== memberId) return candidate
      if (remaining.length === 0) {
        const { interiorJoints: _removed, ...rest } = candidate
        void _removed
        return rest as typeof candidate
      }
      return { ...candidate, interiorJoints: remaining }
    })
    const stillReferenced = this.#jointReferenceReport(jointId, nextMembers).total > 0
    const next: ProjectDocumentV7 = {
      ...this.#doc,
      members: nextMembers,
      ...(stillReferenced
        ? {}
        : { joints: this.#doc.joints.filter((candidate) => candidate.id !== jointId) }),
    }
    // 断开只删引用，不会新引入 error（结点仍被引用时保留）。
    this.#applyJointCommand(
      `构件 ${memberId} 移除内部连接点 ${jointId}`,
      next,
      [memberId],
    )
  }

  /* ── joint 操作的内部支撑 ─────────────────────────────────────── */

  /** 结点必须存在；给出可操作提示（列出当前 id 范围）。 */
  #requireJoint(id: number, action: string): Joint {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
      throw new Error(
        `${action}需要一个正整数结点 id，实际 ${describeValue(id)}；` +
          'joint id 是 v7 的身份键（构件 / 支座 / 荷载 / 编组都按它引用），不能用坐标或下标代替。',
      )
    }
    const joint = this.getJoint(id)
    if (joint === undefined) {
      const ids = this.#doc.joints.map((candidate) => candidate.id)
      const shown = ids.slice(0, 20).join('、')
      throw new Error(
        `结点 ${id} 不存在。` +
          (ids.length === 0
            ? '当前文档里还没有任何结点：请先画构件或新建结点（addJoint）。'
            : `现有结点 id（前 ${Math.min(ids.length, 20)} 个）：${shown}${ids.length > 20 ? '…' : ''}。`),
      )
    }
    return joint
  }

  /** 坐标容差内找结点（`excludeId` 用于"不能移到已有结点上"的守卫）。 */
  #jointAt(point: Point3, excludeId?: number): Joint | undefined {
    return this.#doc.joints.find(
      (joint) =>
        joint.id !== excludeId && sameNodePoint(joint.coords, point, NODE_SNAP_TOLERANCE),
    )
  }

  /** 引用某结点的全部文档实体（删除守卫 / 合并后的引用检查共用一份实现）。 */
  #jointReferenceSites(
    jointId: number,
    members: readonly DocumentMemberV7[] = this.#doc.members,
  ): readonly JointReferenceSite[] {
    const sites: JointReferenceSite[] = []
    for (const member of members) {
      for (const [index, entry] of member.joints.entries()) {
        if (entry !== jointId) continue
        sites.push({
          kind: 'member-endpoint',
          ownerId: member.id,
          label:
            `构件 ${member.id} 的 ${index === 0 ? 'i' : index === member.joints.length - 1 ? 'j' : '中间'} 端点`,
        })
      }
      for (const [index, entry] of (member.interiorJoints ?? []).entries()) {
        if (entry !== jointId) continue
        sites.push({
          kind: 'member-interior',
          ownerId: member.id,
          label: `构件 ${member.id} 的内部连接点[${index}]`,
        })
      }
    }
    for (const support of this.#doc.supports) {
      if (support.joint !== jointId) continue
      sites.push({ kind: 'support', ownerId: support.id, label: `支座 ${support.id}` })
    }
    for (const pattern of this.#doc.patterns) {
      for (const [loadIndex, load] of pattern.loads.entries()) {
        if (!isRecord(load)) continue
        if (load['kind'] !== 'nodal' && load['kind'] !== 'displacement') continue
        if (load['joint'] !== jointId) continue
        sites.push({
          kind: 'load',
          ownerId: pattern.id,
          loadIndex,
          label: `荷载样式「${pattern.name}」的 loads[${loadIndex}]（${String(load['kind'])}）`,
        })
      }
    }
    for (const group of this.#doc.groups) {
      const jointIds: unknown = group['jointIds']
      if (!Array.isArray(jointIds) || !jointIds.includes(jointId)) continue
      sites.push({ kind: 'group', ownerId: group.id, label: `编组 ${group.id}` })
    }
    for (const link of this.#doc.rigidLinks ?? []) {
      if (link.master !== jointId && link.slave !== jointId) continue
      sites.push({ kind: 'rigid-link', ownerId: link.id, label: `刚性连接 ${link.id}` })
    }
    return sites
  }

  #jointReferenceReport(
    jointId: number,
    members: readonly DocumentMemberV7[] = this.#doc.members,
  ): { readonly total: number; readonly labels: readonly string[] } {
    const sites = this.#jointReferenceSites(jointId, members)
    return { total: sites.length, labels: sites.map((site) => site.label) }
  }

  /** 引用某结点（端点 / 内部连接点）的构件 id（去重、保持文档顺序）。 */
  #membersReferencingJoint(jointId: number): readonly number[] {
    const ids: number[] = []
    for (const member of this.#doc.members) {
      if (
        member.joints.includes(jointId) ||
        (member.interiorJoints ?? []).includes(jointId)
      ) {
        ids.push(member.id)
      }
    }
    return ids
  }

  /** v7 构件两端坐标（`joints[0]` / 末位）。 */
  #memberV7EndCoords(member: DocumentMemberV7): readonly [Point3, Point3] | undefined {
    const jointById = new Map(this.#doc.joints.map((joint) => [joint.id, joint] as const))
    return memberEndCoords(member.joints, (id) => jointById.get(id)?.coords)
  }

  /** joint 操作统一预检：只拦**本次新引入**的 v7 error（既有的坏数据不挡编辑）。 */
  #assertNoNewJointErrors(next: ProjectDocumentV7, action: string): void {
    const existing = new Set(
      validateProjectDocumentV7(this.#doc)
        .issues.filter((issue) => issue.severity === 'error')
        .map(issueSignature),
    )
    const introduced = validateProjectDocumentV7(next).issues.filter(
      (issue) => issue.severity === 'error' && !existing.has(issueSignature(issue)),
    )
    if (introduced.length === 0) return
    throw new Error(
      `${action}被拒绝：会产生 ${introduced.length} 个新的文档 error，已整条回滚，` +
        '文档与撤销栈都没有变化：\n' +
        introduced
          .slice(0, 8)
          .map((issue) => `- ${issue.code}: ${issue.message}`)
          .join('\n') +
        (introduced.length > 8 ? `\n…另有 ${introduced.length - 8} 项。` : '') +
        '\n请修正几何 / 引用后重试。',
    )
  }

  /**
   * 写一份新的 v7 文档 = 一条命令 = 一步撤销（joint 操作共用）。
   *
   * 写入后 v6 视图失效（下次读时投影一次）；撤销恢复**原 v7 文档本身**，
   * 因此 joint id 与内部连接点在撤销 / 重做之间逐字段稳定。
   */
  #applyJointCommand(
    label: string,
    next: ProjectDocumentV7,
    affectedMemberIds: readonly number[],
  ): void {
    const before = this.#doc
    // 没有构件受影响（新建 / 删除孤立结点）时 IR 一个字节都不会变：不重派生。
    // 派生是 O(M)（10 万构件约 3 s），而"加一个孤立锚点"不该触发它。
    const refresh = affectedMemberIds.length > 0
    this.#runCommand(
      defineCommand(label, () => {
        this.#setV7(next)
        if (refresh) this.#refreshAfterMemberEdit(affectedMemberIds)
        return () => {
          this.#setV7(before)
          if (refresh) this.#refreshAfterMemberEdit(affectedMemberIds)
        }
      }),
    )
  }


  /* ═══════════ v7 编辑面（joints 硬切，Phase 7） ═══════════
   *
   * Phase 7 起**编辑路径**也直接写 v7：构件定义只给 `joints`，支座只给 `joint`，
   * 结点荷载 / 强制位移只给 `joint`，编组只给 `jointIds`，刚性连接只给
   * `master` / `slave`。这一节的方法都直接改 `#doc`，**不读也不写 v6 视图**，
   * 所以一次编辑不会触发整份 `toV7PreservingJoints` 换算（10 万构件约 1 s）。
   *
   * 与旧入口的关系：`addMember` / `addSupport` / …（v6 形状）是过渡期实现，
   * Phase 8 删除；新代码（HTTP joints 端点、客户端编辑路径）只走这里。
   * ═══════════════════════════════════════════════════════════════════════ */

  /**
   * **批量**新建结点：一条命令 = 一步撤销。
   *
   * `snap !== false` 时按 1 µm 容差复用已有结点（v7 里同一坐标只能有一个身份）；
   * `snap: false` **强制新建**——"同一坐标两个独立结点"只在显式要求时出现
   * （T 形连接断开正是 {@link splitJoint} 的语义，不能靠偶然）。
   *
   * 批内重复坐标：`snap: true` 时第二次复用第一次新建的那个；`snap: false`
   * 时各建各的（两个身份、同一坐标，`splitJoint` 之后的状态）。
   *
   * @returns 与 `coords` 等长、同序的结点（含吸附复用的已有结点）。
   */
  addJoints(
    coords: readonly Point3[],
    options: { readonly snap?: boolean } = {},
  ): readonly Joint[] {
    if (!Array.isArray(coords) || coords.length === 0) {
      throw new Error(
        '批量新建结点必须至少给出一个坐标（coords 不能是空数组）；' +
          '没有要建的东西就不该占用一个撤销步。',
      )
    }
    const snap = options.snap !== false
    const points = coords.map((point, index) =>
      assertJointCoords(point, `批量新建结点 coords[${index}]`),
    )
    const before = this.#doc
    const added: Joint[] = []
    const result: Joint[] = []
    let nextJointId = before.nextJointId
    for (const point of points) {
      const reused = snap
        ? (this.#jointAt(point) ??
          added.find((joint) => sameNodePoint(joint.coords, point, NODE_SNAP_TOLERANCE)))
        : undefined
      if (reused !== undefined) {
        result.push(reused)
        continue
      }
      if (!Number.isInteger(nextJointId) || nextJointId < 1) {
        throw new Error(
          `文档的结点 id 计数器 nextJointId=${describeValue(nextJointId)} 不是正整数；` +
            '据此分配会发出不可用的编号。请把 nextJointId 修成当前最大结点编号 + 1。',
        )
      }
      const joint: Joint = { id: nextJointId, coords: point }
      nextJointId += 1
      added.push(joint)
      result.push(joint)
    }
    if (added.length > 0) {
      this.#applyJointCommand(
        `新建 ${added.length} 个结点`,
        { ...before, joints: [...before.joints, ...added], nextJointId },
        [],
      )
    }
    return result
  }

  /** 全部 v7 构件（joints 拓扑；不经过 v6 投影）。 */
  membersV7(): readonly DocumentMemberV7[] {
    return this.#doc.members
  }

  /** 按 id 取 v7 构件（不认识就返回 `undefined`）。 */
  memberV7(id: number): DocumentMemberV7 | undefined {
    return findBy(this.#doc.members, id)
  }

  /**
   * 用 **joints 引用**新建构件（v7 原生）。
   *
   * 与 {@link addMember} 的区别只在入参形状：这里**没有** `points / corners /
   * vertices`，几何全部来自 `#doc.joints`。写入直接改 v7 文档，不做整份换算。
   *
   * @param options.refresh 缺省 `true`（立即派生一次、重建依赖图）；批量生成
   *   可传 `false` 跳过，语义同 {@link addMembers}。
   */
  addMemberV7(
    definition: MemberV7Definition,
    options: { readonly refresh?: boolean } = {},
  ): number {
    const normalized = normalizeMemberV7Definition(definition)
    this.#assertMemberV7Definition(normalized)
    this.#assertNextIdFreshV7()
    const refresh = options.refresh !== false
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建构件 ${normalized.name ?? normalized.kind}`, () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const member: DocumentMemberV7 = { ...normalized, id: allocation.id }
        this.#setV7({
          ...before,
          nextId: allocation.nextId,
          members: [...before.members, member],
        })
        this.#afterMemberV7Edit([member.id], refresh)
        return () => {
          this.#setV7(before)
          this.#afterMemberV7Edit([member.id], refresh)
        }
      }),
    )
    return createdId
  }

  /**
   * 用 **joints 引用**更新构件（v7 原生）：一条命令 = 一步撤销。
   *
   * `'patch'`（缺省）只改给出的键，`null` 删除可选字段；`'replace'` 用完整定义
   * 替换。合并与校验在 store 内一次完成（与 {@link updateMember} 同一收口原则）。
   */
  updateMemberV7(
    id: number,
    patch: MemberV7Patch,
    mode: 'patch' | 'replace' = 'patch',
  ): void {
    const previous = this.memberV7(id)
    if (previous === undefined) throw new Error(`未知构件: ${id}`)
    if (!isRecord(patch)) {
      throw new Error(
        `构件更新补丁必须是对象（实际 ${describeValue(patch)}）；` +
          '请传入 { joints: [...], sectionId? … } 形式的字段集合。',
      )
    }
    const definition = normalizeMemberV7Definition(
      mode === 'patch'
        ? applyMemberV7Patch(previous, patch)
        : (patch as unknown as MemberV7Definition),
    )
    this.#assertMemberV7Definition(definition)
    const next: DocumentMemberV7 = { ...definition, id }
    this.#runCommand(
      defineCommand(`改构件 ${id}`, () => {
        this.#setV7({
          ...this.#doc,
          members: replaceById(this.#doc.members, next),
        })
        this.#refreshAfterV7MemberEdit([id])
        return () => {
          this.#setV7({
            ...this.#doc,
            members: replaceById(this.#doc.members, previous),
          })
          this.#refreshAfterV7MemberEdit([id])
        }
      }),
    )
  }

  /* ── v7 支座 ─────────────────────────────────────────────── */

  /** 全部 v7 支座（锚 joint id；不经过 v6 投影）。 */
  supportsV7(): readonly SupportV7[] {
    return this.#doc.supports
  }

  /** 新建支座（`{ joint, preset, axes? }`），返回分配到的 id。 */
  addSupportV7(definition: Omit<SupportV7, 'id'>): number {
    this.#assertSupportV7Definition(definition)
    this.#assertNextIdFreshV7()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建支座（${String(definition.preset)}）`, () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const support: SupportV7 = { ...definition, id: allocation.id }
        this.#setV7({
          ...before,
          nextId: allocation.nextId,
          supports: [...before.supports, support],
        })
        this.#invalidateResult()
        return () => {
          this.#setV7(before)
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个支座（锚点仍必须是 joint id）。 */
  updateSupportV7(id: number, definition: Omit<SupportV7, 'id'>): void {
    const previous = findBy(this.#doc.supports, id)
    if (previous === undefined) throw new Error(`未知支座: ${id}`)
    this.#assertSupportV7Definition(definition, id)
    const next: SupportV7 = { ...definition, id }
    this.#runCommand(
      defineCommand(`改支座 ${id}`, () => {
        const before = this.#doc
        this.#setV7({ ...before, supports: replaceById(before.supports, next) })
        this.#invalidateResult()
        return () => {
          this.#setV7(before)
          this.#invalidateResult()
        }
      }),
    )
  }

  /** 删除一个支座（一步撤销）；返回是否真的删掉。 */
  removeSupportV7(id: number): boolean {
    const previous = findBy(this.#doc.supports, id)
    if (previous === undefined) return false
    this.#runCommand(
      defineCommand(`删支座 ${id}`, () => {
        const before = this.#doc
        this.#setV7({ ...before, supports: removeById(before.supports, id) })
        this.#invalidateResult()
        return () => {
          this.#setV7(before)
          this.#invalidateResult()
        }
      }),
    )
    return true
  }

  /* ── v7 编组 ─────────────────────────────────────────────── */

  /** 全部 v7 编组（节点成员是 `jointIds`；不经过 v6 投影）。 */
  groupsV7(): readonly GroupV7[] {
    return this.#doc.groups
  }

  /** 按 id 取 v7 编组。 */
  getGroupV7(id: number): GroupV7 | undefined {
    return findBy(this.#doc.groups, id)
  }

  /** 新建编组（节点成员用 `jointIds`），返回分配到的 id。 */
  addGroupV7(definition: Omit<GroupV7, 'id'>): number {
    const normalized = this.#normalizeGroupV7Definition(definition)
    this.#assertParentExistsV7(normalized.parentId)
    this.#assertNextIdFreshV7()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建分组 ${normalized.name}`, () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const group: GroupV7 = { ...normalized, id: allocation.id }
        this.#setV7({
          ...before,
          nextId: allocation.nextId,
          groups: [...before.groups, group],
        })
        return () => {
          this.#setV7(before)
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个编组（父引用必须存在；不能把自己设为父）。 */
  updateGroupV7(id: number, definition: Omit<GroupV7, 'id'>): void {
    const previous = this.getGroupV7(id)
    if (previous === undefined) throw new Error(`未知分组: ${id}`)
    const normalized = this.#normalizeGroupV7Definition(definition)
    this.#assertParentExistsV7(normalized.parentId)
    if (normalized.parentId === id) {
      throw new Error(`分组 ${id}（${normalized.name}）不能把自己设为父分组；模型树会成环。`)
    }
    this.#assertNoGroupCycleV7(id, normalized.parentId)
    const next: GroupV7 = { ...normalized, id }
    this.#runCommand(
      defineCommand(`改分组 ${id}`, () => {
        const before = this.#doc
        this.#setV7({ ...before, groups: replaceById(before.groups, next) })
        return () => {
          this.#setV7(before)
        }
      }),
    )
  }

  /* ── v7 荷载 ─────────────────────────────────────────────── */

  /** 全部 v7 荷载样式（结点荷载锚 `joint`；不经过 v6 投影）。 */
  patternsV7(): readonly LoadPatternV7[] {
    return this.#doc.patterns
  }

  /** 往指定样式追加一条荷载（v7 形状），返回它在 `loads` 里的下标。 */
  addLoadV7(patternId: number, load: LoadV7): number {
    const pattern = findBy(this.#doc.patterns, patternId)
    if (pattern === undefined) {
      throw new Error(`未知荷载样式: ${patternId}；请先创建样式再施加荷载。`)
    }
    const loads = this.#loadsOfV7(pattern)
    this.#assertLoadEntryV7(load)
    const index = loads.length
    const nextLoads = [...loads, load]
    const label = loadKindLabel(isRecord(load) ? load['kind'] : undefined)
    this.#runCommand(
      defineCommand(`施加${label}`, () => {
        const before = this.#doc
        this.#setV7({
          ...before,
          patterns: replaceById(before.patterns, { ...pattern, loads: nextLoads }),
        })
        this.#invalidateResult()
        return () => {
          this.#setV7(before)
          this.#invalidateResult()
        }
      }),
    )
    return index
  }

  /** 按数组下标替换一条荷载（v7 形状）。 */
  updateLoadV7(patternId: number, loadIndex: number, load: LoadV7): void {
    const pattern = findBy(this.#doc.patterns, patternId)
    if (pattern === undefined) {
      throw new Error(`未知荷载样式: ${patternId}；请先创建样式再施加荷载。`)
    }
    const loads = this.#loadsOfV7(pattern)
    const index = this.#requireLoadIndex(patternId, loads, loadIndex)
    this.#assertLoadEntryV7(load)
    const nextLoads = loads.map((candidate, at) => (at === index ? load : candidate))
    const label = loadKindLabel(isRecord(load) ? load['kind'] : undefined)
    this.#runCommand(
      defineCommand(`改${label}（样式 ${patternId} 第 ${index + 1} 条）`, () => {
        const before = this.#doc
        this.#setV7({
          ...before,
          patterns: replaceById(before.patterns, { ...pattern, loads: nextLoads }),
        })
        this.#invalidateResult()
        return () => {
          this.#setV7(before)
          this.#invalidateResult()
        }
      }),
    )
  }

  /** 按数组下标删除一条荷载（v7 形状）。 */
  removeLoadV7(patternId: number, loadIndex: number): void {
    const pattern = findBy(this.#doc.patterns, patternId)
    if (pattern === undefined) {
      throw new Error(`未知荷载样式: ${patternId}；请先创建样式再删除荷载。`)
    }
    const loads = this.#loadsOfV7(pattern)
    const index = this.#requireLoadIndex(patternId, loads, loadIndex)
    const removed = loads[index]
    if (removed === undefined) {
      throw new Error(
        `荷载下标 ${String(loadIndex)} 处没有荷载条目（该样式有 ${loads.length} 条）。`,
      )
    }
    const nextLoads = loads.filter((_candidate, at) => at !== index)
    this.#runCommand(
      defineCommand(`删一条荷载（样式 ${patternId} 第 ${index + 1} 条）`, () => {
        const before = this.#doc
        this.#setV7({
          ...before,
          patterns: replaceById(before.patterns, { ...pattern, loads: nextLoads }),
        })
        this.#invalidateResult()
        return () => {
          this.#setV7(before)
          this.#invalidateResult()
        }
      }),
    )
  }

  /* ── v7 刚性连接 ─────────────────────────────────────────── */

  /** 全部 v7 刚性连接（master / slave 都是 joint id）。 */
  rigidLinksV7(): readonly DocumentRigidLinkV7[] {
    return this.#doc.rigidLinks ?? []
  }

  /** 新建刚性连接（`{ master, slave, dofs? }`，两端都是 joint id）。 */
  addRigidLinkV7(definition: Omit<DocumentRigidLinkV7, 'id'>): number {
    this.#assertRigidLinkV7Definition(definition)
    this.#assertNextIdFreshV7()
    let createdId = 0
    this.#runCommand(
      defineCommand('新建刚性连接', () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const link: DocumentRigidLinkV7 = { ...definition, id: allocation.id }
        this.#setV7({
          ...before,
          nextId: allocation.nextId,
          rigidLinks: [...(before.rigidLinks ?? []), link],
        })
        this.#invalidateResult()
        return () => {
          this.#setV7(before)
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /** 整体替换一条刚性连接。 */
  updateRigidLinkV7(id: number, definition: Omit<DocumentRigidLinkV7, 'id'>): void {
    const previous = findBy(this.rigidLinksV7(), id)
    if (previous === undefined) throw new Error(`未知刚性连接: ${id}`)
    this.#assertRigidLinkV7Definition(definition, id)
    const next: DocumentRigidLinkV7 = { ...definition, id }
    this.#runCommand(
      defineCommand(`改刚性连接 ${id}`, () => {
        const before = this.#doc
        this.#setV7({ ...before, rigidLinks: replaceById(this.rigidLinksV7(), next) })
        this.#invalidateResult()
        return () => {
          this.#setV7(before)
          this.#invalidateResult()
        }
      }),
    )
  }

  /** 删除一条刚性连接；返回是否真的删掉。 */
  removeRigidLinkV7(id: number): boolean {
    if (findBy(this.rigidLinksV7(), id) === undefined) return false
    this.#runCommand(
      defineCommand(`删刚性连接 ${id}`, () => {
        const before = this.#doc
        this.#setV7({
          ...before,
          rigidLinks: removeById(before.rigidLinks ?? [], id),
        })
        this.#invalidateResult()
        return () => {
          this.#setV7(before)
          this.#invalidateResult()
        }
      }),
    )
    return true
  }

  /* ── v7 编辑面的内部支撑 ─────────────────────────────────── */

  /** 发号前检查 v7 文档的 `nextId` 高水位（理由同 {@link #assertNextIdFresh}）。 */
  #assertNextIdFreshV7(): void {
    const max = maxV7EntityId(this.#doc)
    const nextId = this.#doc.nextId
    if (!Number.isInteger(nextId) || nextId <= max) {
      throw new Error(
        `文档的 id 计数器 nextId=${String(nextId)} 不大于现有最大实体 id ${max}；` +
          `据此分配会发出已占用的编号，新实体会不可达。请把 nextId 提到 ${max + 1} 以上` +
          '（删除实体时不要回退这个计数器）。',
      )
    }
  }

  /**
   * 构件增删改之后的依赖图同步（v7 版本）。
   *
   * 与 {@link #refreshAfterMemberEdit} 的差别只有"查活构件"不经过 v6 视图：
   * 投影一次 10 万构件约 0.35 s，而这里只查 `#doc.members`。
   */
  #refreshAfterV7MemberEdit(changedIds: readonly number[]): void {
    try {
      this.derive()
    } catch {
      this.#clearGraphEdges()
    }
    this.#invalidateResult()
    for (const id of changedIds) {
      if (this.memberV7(id) === undefined) continue
      this.invalidateMember(id)
    }
  }

  /** `refresh: false` 时的同步：只清旧边并标记结果失效（语义同 `#afterMemberBatch`）。 */
  #afterMemberV7Edit(changedIds: readonly number[], refresh: boolean): void {
    if (refresh) {
      this.#refreshAfterV7MemberEdit(changedIds)
      return
    }
    this.#clearGraphEdges()
    this.#derived = undefined
    this.#invalidateResult()
  }

  /**
   * v7 构件定义的入口守卫：**只拦让编辑写出坏 v7 文档**的问题。
   *
   * 与 v6 {@link #assertMemberDefinition} 同口径（拓扑计数、joint 存在与唯一、
   * frame/link 两端不重合、内部连接点落在杆上、截面/材料引用、link 刚度）。
   * 差异是这里不复制坐标、也不做容差查找：joint 是身份，坐标只在复检
   * "两端是否重合 / 内部点是否落在杆上"时读一次。
   */
  #assertMemberV7Definition(definition: MemberV7Definition): void {
    if (!isRecord(definition)) {
      throw new Error(
        `构件定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { kind, joints: [i, j], … } 形式的构件定义。',
      )
    }
    const kind: unknown = definition['kind']
    if (typeof kind !== 'string' || !isMemberKindV7(kind)) {
      throw new Error(
        `构件种类 kind=${describeValue(kind)} 不被识别；` +
          'v7 构件只接受 frame / surface / solid / link（Link 已并入 members）。',
      )
    }
    const rawJoints: unknown = definition['joints']
    if (!Array.isArray(rawJoints)) {
      throw new Error(
        `构件几何 joints 必须是 joint id 数组（实际 ${describeValue(rawJoints)}）；` +
          'v7 的几何唯一来源是文档的 joints 表，构件只存引用。' +
          '坐标入参请先 POST /api/struct/joints 建点，再把返回的 id 填进 joints。',
      )
    }
    if (!isMemberJointCountValid(kind, rawJoints.length)) {
      throw new Error(
        `构件（${kind}）需要 ${memberJointCountsOf(kind).join(' / ')} 个 joint，` +
          `实际 ${rawJoints.length} 个；个数决定派生单元类型，不能静默按最近的形状解释。`,
      )
    }
    const jointById = new Map(this.#doc.joints.map((joint) => [joint.id, joint] as const))
    const seen = new Set<number>()
    for (const [index, entry] of rawJoints.entries()) {
      if (typeof entry !== 'number' || !Number.isInteger(entry) || entry <= 0) {
        throw new Error(
          `构件 joints[${index}]=${describeValue(entry)} 不是正整数 joint id；` +
            '请改用 POST /api/struct/joints 返回的结点编号。',
        )
      }
      if (!jointById.has(entry)) {
        throw new Error(
          `构件引用的 joint ${entry} 不存在；请先创建该结点（POST /api/struct/joints），` +
            '或把引用改成已存在的 joint id。',
        )
      }
      if (seen.has(entry)) {
        throw new Error(
          `构件 joints 里重复引用了 joint ${entry}：同一个结点不能在单元里出现两次` +
            '（会得到零长度单元 / 零面积面）。',
        )
      }
      seen.add(entry)
    }
    const firstId = rawJoints[0]
    const lastId = rawJoints[rawJoints.length - 1]
    const first = typeof firstId === 'number' ? jointById.get(firstId) : undefined
    const last = typeof lastId === 'number' ? jointById.get(lastId) : undefined
    if (
      (kind === 'frame' || kind === 'link') &&
      first !== undefined &&
      last !== undefined &&
      sameNodePoint(first.coords, last.coords, NODE_SNAP_TOLERANCE)
    ) {
      throw new Error(
        `构件的两个端点 joint（${first.id} / ${last.id}）坐标 ${formatPoint(first.coords)} ` +
          `在结点容差（${NODE_SNAP_TOLERANCE} m）内重合：派生会得到零长度单元。` +
          '请把其中一个 joint 移到别处（PATCH /api/struct/joints/:id），或换一个端点。',
      )
    }

    // 面的几何病态（重复角点 / 零面积 / 自交 / 极端夹角）与 v7 校验器同一份
    // `inspectSurface`：写入前就拒绝，不把"存得进去、打不开"留给下一步。
    if (kind === 'surface' && rawJoints.length >= 3) {
      const coords = rawJoints.map((entry) =>
        typeof entry === 'number' ? jointById.get(entry)?.coords : undefined,
      )
      if (coords.every((coords): coords is Point3 => coords !== undefined)) {
        const quality = inspectSurface(coords, { nodeTolerance: NODE_SNAP_TOLERANCE })
        const errors = quality.pathologies.filter((pathology) => pathology.severity === 'error')
        if (errors.length > 0) {
          throw new Error(
            `面构件的几何不合法（${errors.length} 项问题）：\n` +
              errors.map((pathology) => `- ${pathology.code}: ${pathology.message}`).join('\n') +
              '\n请修正角点位置 / 顺序后重试；文档与撤销栈都没有变化。',
          )
        }
      }
    }

    const rawInterior: unknown = definition['interiorJoints']
    if (rawInterior !== undefined) {
      if (kind !== 'frame') {
        throw new Error(
          `interiorJoints 只对 frame 有"沿杆长参数 t"的语义；` +
            `${kind} 构件请删除该字段。`,
        )
      }
      if (!Array.isArray(rawInterior)) {
        throw new Error(
          `构件的 interiorJoints 必须是 joint id 数组（实际 ${describeValue(rawInterior)}）。`,
        )
      }
      if (first === undefined || last === undefined) return
      let previousT = 0
      const used = new Set<number>()
      for (const [index, entry] of rawInterior.entries()) {
        if (typeof entry !== 'number' || !Number.isInteger(entry) || entry <= 0) {
          throw new Error(
            `interiorJoints[${index}]=${describeValue(entry)} 不是正整数 joint id。`,
          )
        }
        if (seen.has(entry)) {
          throw new Error(
            `interiorJoints[${index}] 引用的 joint ${entry} 已经是构件端点：` +
              '内部连接点必须落在两端之间，端点请写在 joints 里。',
          )
        }
        const interiorJoint = jointById.get(entry)
        if (interiorJoint === undefined) {
          throw new Error(`interiorJoints[${index}] 引用的 joint ${entry} 不存在。`)
        }
        if (used.has(entry)) {
          throw new Error(`interiorJoints 里重复引用了 joint ${entry}；每个内部连接点只登记一次。`)
        }
        used.add(entry)
        const placement = segmentPlacement(interiorJoint.coords, first.coords, last.coords)
        if (
          placement === undefined ||
          placement.distance > NODE_SNAP_TOLERANCE ||
          placement.t <= 0 ||
          placement.t >= 1
        ) {
          throw new Error(
            `内部连接点 joint ${entry}（${formatPoint(interiorJoint.coords)}）不在构件 ` +
              `${first.id}→${last.id} 的直线段上（容差 ${NODE_SNAP_TOLERANCE} m）：` +
              '内部连接点会投影成沿杆参数 t 来切分单元，偏离直线就没有定义。' +
              '请把它移到杆上，或改成独立构件。',
          )
        }
        if (placement.t <= previousT) {
          throw new Error(
            `interiorJoints 必须按 i→j 的 t 严格递增保存：joint ${entry} 的 t=${placement.t} ` +
              `不大于它前一个点（t=${previousT}）。`,
          )
        }
        previousT = placement.t
      }
    }

    if (definition.sectionId !== undefined) {
      const category = sectionCategoryOfMemberKind(kind)
      if (category === undefined) {
        throw new Error(
          `构件（${kind}）不引用截面：solid / link 的刚度只由材料与几何决定，请删除 sectionId。`,
        )
      }
      const exists =
        category === 'frame'
          ? this.#doc.frameSections.some((section) => section.id === definition.sectionId)
          : this.#doc.surfaceSections.some((section) => section.id === definition.sectionId)
      if (!exists) {
        throw new Error(
          `构件（${kind}）不能引用` +
            `${category === 'frame' ? '框架' : '面'}截面 ${definition.sectionId}：` +
            '该编号不在对应类别的截面表里，请先创建或改引用到已有截面。',
        )
      }
    }
    if (
      definition.materialId !== undefined &&
      !this.#doc.materials.some((material) => material.id === definition.materialId)
    ) {
      throw new Error(
        `构件不能引用不存在的材料 ${definition.materialId}：请先创建该材料定义，或改引用到已有材料。`,
      )
    }
    if (kind === 'link') {
      const stiffness: unknown = definition['stiffness']
      if (!isSixVector(stiffness)) {
        throw new Error(
          `link 构件必须给 6 个有限非负刚度 stiffness（N/m、N·m/rad），实际 ${describeValue(stiffness)}；` +
            'v7 的 Link 是 members 的一种，没有刚度它既不是弹簧也不是构件。',
        )
      }
      if (stiffness.some((value) => value < 0)) {
        throw new Error(
          `link 刚度 ${describeValue(stiffness)} 含负值：负刚度会让结构自激失稳，分量必须 ≥ 0。`,
        )
      }
      if (stiffness.every((value) => value === 0)) {
        throw new Error(
          'link 的六个刚度全为 0 等于没连：0 表示该分量不连接，六个都 0 对刚度矩阵没有任何贡献。' +
            '请至少给一个非零刚度，或不要新建这条连接。',
        );
      }
    }
  }

  /** v7 支座的入口守卫：joint 存在 + 力学语义（与 v6 共用 `#assertSupportMechanics`）。 */
  #assertSupportV7Definition(definition: Omit<SupportV7, 'id'>, excludeId?: number): void {
    if (!isRecord(definition)) {
      throw new Error(
        `支座定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { joint, preset, … } 形式的支座定义（joint = 结点编号）。',
      )
    }
    const jointId: unknown = definition['joint']
    if (typeof jointId !== 'number' || !Number.isInteger(jointId) || jointId <= 0) {
      throw new Error(
        `支座的 joint ${describeValue(jointId)} 不是正整数结点编号；` +
          'v7 支座锚在结点上（{ joint, preset }），请使用文档里已有的 joint id。',
      )
    }
    if (this.getJoint(jointId) === undefined) {
      throw new Error(
        `支座锚定的结点 ${jointId} 不存在：请先创建该结点（POST /api/struct/joints），` +
          '或把支座改锚到已有结点。',
      )
    }
    this.#assertSupportMechanics(definition)
    const conflict = this.#doc.supports.find(
      (support) => support.id !== excludeId && support.joint === jointId,
    )
    if (conflict !== undefined) {
      throw new Error(
        `结点 ${jointId} 上已有支座 ${conflict.id}；同一结点只允许一个支座` +
          '（多个约束叠在同一个结点上是重复约束，ADR-0017 §七）。' +
          '请删除多余支座，或把它们的预设合并成一个。',
      )
    }
  }

  /** v7 编组定义写入前规范化：jointIds 去重升序、引用必须存在、空数组合并成省略。 */
  #normalizeGroupV7Definition(definition: Omit<GroupV7, 'id'>): Omit<GroupV7, 'id'> {
    if (!isRecord(definition)) {
      throw new Error(
        `编组定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { kind, name, membership?, jointIds? } 形式的编组定义。',
      )
    }
    assertGroupMembership(definition)
    const rawJointIds: unknown = definition['jointIds']
    const jointIds: number[] = []
    if (rawJointIds !== undefined) {
      if (!Array.isArray(rawJointIds)) {
        throw new Error(
          `编组的 jointIds 必须是结点 id 数组（实际 ${describeValue(rawJointIds)}）；` +
            '节点成员在 v7 里按 joint id 引用，不再按坐标（nodeRefs 已删除）。',
        )
      }
      const ids = new Set<number>()
      for (const [index, entry] of rawJointIds.entries()) {
        if (typeof entry !== 'number' || !Number.isInteger(entry) || entry <= 0) {
          throw new Error(
            `编组 jointIds[${index}]=${describeValue(entry)} 不是正整数结点编号；` +
              '请使用文档里已有的 joint id。',
          )
        }
        if (this.getJoint(entry) === undefined) {
          throw new Error(
            `编组 jointIds[${index}] 引用的结点 ${entry} 不存在；` +
              '请先创建该结点，或从 jointIds 里删掉它。',
          )
        }
        ids.add(entry)
      }
      jointIds.push(...[...ids].sort((left, right) => left - right))
    }
    if (jointIds.length > 0 && definition.membership !== 'explicit') {
      throw new Error(
        `编组 ${definition.name} 的 jointIds（节点成员）只允许成员语义为 explicit 的通用编组；` +
          'membership 缺省 = resolved（成员由特化规则派生），不能再叠一套显式成员。',
      )
    }
    const { jointIds: _dropped, ...rest } = definition
    void _dropped
    return jointIds.length === 0 ? rest : { ...rest, jointIds }
  }

  /** 父编组必须存在（v7 版本；不经过 v6 视图）。 */
  #assertParentExistsV7(parentId: number | undefined): void {
    if (parentId === undefined) return
    if (!Number.isInteger(parentId) || parentId <= 0) {
      throw new Error(
        `父分组 parentId=${describeValue(parentId)} 不是正整数分组编号；请省略该字段或改成已有分组。`,
      )
    }
    if (this.getGroupV7(parentId) === undefined) {
      throw new Error(
        `父分组 ${parentId} 不存在：请先创建父分组，或把 parentId 改成已有分组编号。`,
      )
    }
  }

  /** 父链是否成环（v7 版本；口径同 `#assertNoCycle`）。 */
  #assertNoGroupCycleV7(id: number, parentId: number | undefined): void {
    let cursor = parentId
    const guard = new Set<number>()
    while (cursor !== undefined) {
      if (cursor === id) {
        throw new Error(`分组 ${id} 的父链指回自己；模型树会成环，请改 parentId。`)
      }
      if (guard.has(cursor)) return
      guard.add(cursor)
      cursor = this.getGroupV7(cursor)?.parentId
    }
  }

  /** 读 v7 样式持有的荷载数组（畸形 `loads` 给可操作错误，不抛原生 TypeError）。 */
  #loadsOfV7(pattern: LoadPatternV7): readonly LoadV7[] {
    const loads: unknown = pattern.loads
    if (!Array.isArray(loads)) {
      throw new Error(
        `荷载样式 ${pattern.name}（id ${pattern.id}）的 loads 不是数组（实际 ${describeValue(loads)}）；` +
          '请先在文档层把它改成数组（空数组表示该样式还没有荷载），再编辑荷载。',
      )
    }
    return loads as readonly LoadV7[]
  }

  /**
   * v7 荷载条目的入口守卫：结点锚点翻译回 `(member, end)` 后复用 v6 守卫。
   *
   * 为什么翻译而不是重写一套：分量 / 方向 / 温度梯度 / 初应变这些规则与锚点
   * 表示无关，两处各写一遍迟早出现"v6 存得进去、v7 存不进去"的分裂结论。
   * 翻译**按 joint 身份**找端点，不做坐标容差查找。
   */
  #assertLoadEntryV7(load: LoadV7): void {
    if (!isRecord(load)) {
      throw new Error(
        `荷载条目必须是对象（实际 ${describeValue(load)}）：` +
          '请求体应形如 {"kind":"nodal","joint":3,"components":{"fz":-1000}}。',
      )
    }
    const kind = load['kind']
    if (kind !== 'nodal' && kind !== 'displacement') {
      // line / surface / temperature / strain / face-pressure 仍锚构件，形状与 v6 相同。
      this.#assertLoadEntry(load)
      return
    }
    const jointId: unknown = load['joint']
    if (typeof jointId !== 'number' || !Number.isInteger(jointId) || jointId <= 0) {
      throw new Error(
        `${kind === 'nodal' ? '结点荷载' : '强制节点位移'}的 joint ${describeValue(jointId)} ` +
          '不是正整数结点编号；v7 的结点荷载锚在 joint 上（{ joint, components }）。',
      );
    }
    if (this.getJoint(jointId) === undefined) {
      throw new Error(
        `${kind === 'nodal' ? '结点荷载' : '强制节点位移'}锚定的结点 ${jointId} 不存在；` +
          '请先创建该结点，或改锚到已有结点。',
      )
    }
    const anchor = memberEndpointOfJoint(this.#doc, jointId, { preferFrame: kind === 'displacement' })
    if (anchor === undefined) {
      throw new Error(
        `${kind === 'nodal' ? '结点荷载' : '强制节点位移'}锚定的结点 ${jointId} 不是任何构件的端点：` +
          '派生只会给构件上的结点生成分析结点，锚在孤立结点上的荷载不会作用到结构上。' +
          '请改锚到构件端点（构件 joints 里的第一个 / 最后一个结点）。',
      )
    }
    this.#assertLoadEntry({ ...load, member: anchor.member, end: anchor.end })
  }

  /** v7 刚性连接的入口守卫（master / slave 是 joint id）。 */
  #assertRigidLinkV7Definition(
    definition: Omit<DocumentRigidLinkV7, 'id'>,
    excludeId?: number,
  ): void {
    if (!isRecord(definition)) {
      throw new Error(
        `刚性连接定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { master, slave, dofs? } 形式的定义（两端都是结点编号）。',
      )
    }
    const problems: string[] = []
    const master: unknown = definition['master']
    const slave: unknown = definition['slave']
    for (const [label, value] of [
      ['master', master],
      ['slave', slave],
    ] as const) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        problems.push(`${label}=${describeValue(value)} 不是正整数结点编号。`)
        continue
      }
      if (this.getJoint(value) === undefined) {
        problems.push(`${label}=${value} 引用的结点不存在。`)
      }
    }
    if (
      typeof master === 'number' &&
      typeof slave === 'number' &&
      master === slave &&
      !problems.some((problem) => problem.includes('不存在'))
    ) {
      problems.push(
        `master 与 slave 是同一个结点 ${master}：自连接 u = u 恒成立，对结果没有任何作用。` +
          '共用结点本来就是刚接，不需要再写一条刚性连接。',
      )
    }
    if (Object.hasOwn(definition, 'dofs') && definition['dofs'] !== undefined) {
      if (rigidLinkDofList(definition['dofs']) === undefined) {
        problems.push(
          `dofs=${describeValue(definition['dofs'])} 非法：必须是 1–63 的整数` +
            '（六位掩码，bit0 = uX … bit5 = θZ，至少一位、无越界位）。',
        )
      }
    }
    const name: unknown = definition['name']
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) {
      problems.push(`name=${describeValue(name)} 必须是非空字符串（或省略）。`)
    }
    // 同一对结点重复建刚性连接：与 v6 校验器同口径，先在这里挡。
    const duplicate = this.rigidLinksV7().find(
      (link) =>
        link.id !== excludeId &&
        ((link.master === master && link.slave === slave) ||
          (link.master === slave && link.slave === master)),
    )
    if (duplicate !== undefined) {
      problems.push(`结点 ${String(master)} ↔ ${String(slave)} 之间已有刚性连接 ${duplicate.id}。`)
    }
    if (problems.length > 0) {
      throw new Error(
        `刚性连接定义被拒绝（${problems.length} 项问题）：\n` +
          problems.map((problem) => `- ${problem}`).join('\n') +
          '\n请修正后重试；文档与撤销栈都没有变化。',
      )
    }
  }

  /* ─────────────────────────── 支座 CRUD ─────────────────────────── */

  /**
   * 新建支座，返回分配到的 id。
   *
   * 入口守卫与校验器同口径（预设、掩码一致性、锚点、弹簧、同一物理结点唯一），
   * 只拦**会让文档不可重开或不可派生**的问题；一次调用 = 一个撤销步。
   *
   * 支座改变 IR 的 `restraints`，而支座不是构件，不在 `member → element` 链上，
   * 所以显式让**结果**失效（理由同荷载层编辑）。
   */
  addSupport(definition: Omit<Support, 'id'>): number {
    this.#assertSupportDefinition(definition)
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建支座（${definition.preset}）`, () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const support: Support = { ...definition, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          supports: [...before.supports, support],
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            nextId: before.nextId,
            supports: removeById(this.#v6.supports, allocation.id),
          }
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /**
   * **批量**新建支座——一条命令、一次撤销步。
   *
   * 与逐条 {@link addSupport} 同一套入口守卫（预设、掩码一致性、锚点存在、
   * 弹簧/沉降形状、与已有支座抢同一物理结点），并额外检查**批内**
   * 是否两条支座落在同一结点：批内的文档还没写入，单条守卫只看得到文档里的旧支座。
   *
   * 先全量校验、再写入；任一条非法时**一条都不写**，错误一次列全。
   * 返回的 id 数组与入参顺序一致。
   *
   * @throws 任意一条非法时抛出（消息列出全部问题）；此时文档与命令栈都没有变化。
   */
  addSupports(definitions: readonly Omit<Support, 'id'>[]): readonly number[] {
    if (!Array.isArray(definitions) || definitions.length === 0) {
      throw new Error(
        '批量新建支座必须至少给出一条支座（definitions 不能是空数组）；' +
          '没有要建的东西就不该占用一个撤销步。',
      )
    }

    const problems: string[] = []
    const batchNodes = new Map<string, number>()
    for (const [index, definition] of definitions.entries()) {
      try {
        this.#assertSupportDefinition(definition)
      } catch (error) {
        problems.push(
          `definitions[${index}] 非法：${error instanceof Error ? error.message : String(error)}`,
        )
        continue
      }
      const key = this.#supportNodeKeyOf(definition)
      if (key === undefined) continue
      const previous = batchNodes.get(key)
      if (previous !== undefined) {
        problems.push(
          `definitions[${index}] 与本次的 definitions[${previous}] 落在同一物理结点；` +
            '同一结点上的多个支座会约束同一个结点，必须合并成一个预设。',
        )
      } else {
        batchNodes.set(key, index)
      }
    }
    if (problems.length > 0) {
      throw new Error(
        `批量新建支座被拒绝（${problems.length} 项问题，一条都没有写入）：\n` +
          problems.map((problem) => `- ${problem}`).join('\n') +
          '\n请修正上述定义后重试；文档与撤销栈都没有变化。',
      )
    }
    this.#assertNextIdFresh()

    let createdIds: readonly number[] = []
    this.#runCommand(
      defineCommand(`批量新建 ${definitions.length} 个支座`, () => {
        const before = this.#v6
        const ids: number[] = []
        const added: Support[] = []
        let cursor = before.nextId
        for (const definition of definitions) {
          const allocation = allocateEntityId({ nextId: cursor })
          ids.push(allocation.id)
          added.push({ ...definition, id: allocation.id })
          cursor = allocation.nextId
        }
        this.#v6 = {
          ...before,
          nextId: cursor,
          supports: [...before.supports, ...added],
        }
        this.#invalidateResult()
        createdIds = ids
        return () => {
          this.#v6 = {
            ...this.#v6,
            nextId: before.nextId,
            supports: before.supports,
          }
          this.#invalidateResult()
        }
      }),
    )
    return createdIds
  }

  /**
   * 支座定义锚点所在结点的键（批内冲突检测用）。
   *
   * 调用前定义已经过 `#assertSupportDefinition`，所以锚点一定可解析；
   * 用与冲突检测**同一个** `nodeKey` 容差（`NODE_SNAP_TOLERANCE`），
   * 不能自己另写一份比较——两套容差会得出"批内放行、派生合并"的分裂结论。
   */
  #supportNodeKeyOf(definition: Omit<Support, 'id'>): string | undefined {
    const target = definition.target
    if (target === undefined || target.kind !== 'member-end') return undefined
    const member = this.get(target.member)
    if (member === undefined) return undefined
    const point = endpointPointOf(member, target.end)
    return point === undefined ? undefined : nodeKey(point, NODE_SNAP_TOLERANCE)
  }

  /**
   * 整体替换一个支座——可撤销；非法定义（未知预设、掩码不一致、锚点悬空、
   * 与别的支座抢同一结点）在入口就拒绝，失败的编辑不改动文档。
   */
  updateSupport(id: number, definition: Omit<Support, 'id'>): void {
    const previous = this.getSupport(id)
    if (!previous) throw new Error(`未知支座: ${id}`)
    this.#assertSupportDefinition(definition, id)
    const next: Support = { ...definition, id }

    this.#runCommand(
      defineCommand(`改支座 ${id}`, () => {
        this.#v6 = { ...this.#v6, supports: replaceById(this.#v6.supports, next) }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, supports: replaceById(this.#v6.supports, previous) }
          this.#invalidateResult()
        }
      }),
    )
  }

  /** 删除支座——可撤销；支座不被别的实体引用，因此无删除守卫。 */
  removeSupport(id: number): void {
    const support = this.getSupport(id)
    if (!support) throw new Error(`未知支座: ${id}`)
    const before = this.#v6.supports

    this.#runCommand(
      defineCommand(`删支座 ${id}`, () => {
        this.#v6 = { ...this.#v6, supports: removeById(this.#v6.supports, id) }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, supports: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /* ─────────────────────────── Link CRUD ─────────────────────────── */

  /**
   * 新建 Link（两结点之间的线性连接），返回分配到的 id。
   *
   * ## 与支座 / 构件同构，但 Link 不是构件
   *
   * Link 是独立实体：没有截面、材料、自重，派生的是内核 `link` 单元而不是
   * `frame3d` / `shell4`（见 `DocumentLink`）。它改变 IR 的单元集合与整体刚度，
   * 但不在 `member → element` 依赖链上，所以与支座一样显式让**结果**失效。
   *
   * ## 入口守卫
   *
   * 与校验器的 `checkLinks` 同口径，只拦**会让文档不可重开或不可派生**的问题：
   *  - `positions` 必须是两个三维有限点；
   *  - `stiffness` 必须是 6 个有限非负数，且不能全为 0（0 = 该分量不连接，
   *    六个都 0 = 建了一条什么也不连的 Link）。
   *
   * **两个端点量化到同一结点不在入口拦截**：内核接受同结点自连接（刚度贡献
   * 为零），派生会给 `link-self-connection` warning。把它当错误会让"先建、
   * 再挪坐标"的编辑路径永远走不通，而 warning 已说明它不生效。
   *
   * id 走契约包的 `allocateEntityId`（单一 `nextId` 高水位），删除不回退；
   * 一次调用 = 一个撤销步。
   */
  addLink(definition: Omit<DocumentLink, 'id'>): number {
    this.#assertLinkDefinition(definition)
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand('新建 Link', () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const link: DocumentLink = { ...definition, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          links: [...(before.links ?? []), link],
        }
        this.#invalidateResult()
        return () => {
          // 撤销"新建"要把计数器一起退回去（理由同 `addMember`：重做必须复用
          // 同一个 id，而撤销栈里的其它命令仍按旧 id 引用它）。`links` 若原本
          // 不存在，要用 `withLinks(undefined)` 把键**整个删掉**，而不是留一个
          // 空数组——否则 `from(snapshot(store))` 往返会多出一个字段。
          this.#v6 = withLinks(
            {
              ...this.#v6,
              nextId: before.nextId,
            },
            before.links,
          )
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /**
   * **批量**新建 Link——一条命令、一次撤销步，返回的 id 与入参顺序一致。
   *
   * 与逐条 {@link addLink} 同一套入口守卫；先全量校验、再写入，任一条非法时
   * **一条都不写**，错误一次列全。
   *
   * 批内不做"同一对结点"检查：两条端点相同的 Link 是**并联弹簧**，物理上
   * 合法（刚度相加），与"同一结点两个支座"（重复约束）不是一回事。
   *
   * @throws 任意一条非法时抛出（消息列出全部问题）；此时文档与命令栈都没有变化。
   */
  addLinks(definitions: readonly Omit<DocumentLink, 'id'>[]): readonly number[] {
    if (!Array.isArray(definitions) || definitions.length === 0) {
      throw new Error(
        '批量新建 Link 必须至少给出一条 Link（definitions 不能是空数组）；' +
          '没有要建的东西就不该占用一个撤销步。',
      )
    }

    const problems: string[] = []
    for (const [index, definition] of definitions.entries()) {
      try {
        this.#assertLinkDefinition(definition)
      } catch (error) {
        problems.push(
          `definitions[${index}] 非法：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
    if (problems.length > 0) {
      throw new Error(
        `批量新建 Link 被拒绝（${problems.length} 项问题，一条都没有写入）：\n` +
          problems.map((problem) => `- ${problem}`).join('\n') +
          '\n请修正上述定义后重试；文档与撤销栈都没有变化。',
      )
    }
    this.#assertNextIdFresh()

    let createdIds: readonly number[] = []
    this.#runCommand(
      defineCommand(`批量新建 ${definitions.length} 条 Link`, () => {
        const before = this.#v6
        const ids: number[] = []
        const added: DocumentLink[] = []
        let cursor = before.nextId
        for (const definition of definitions) {
          const allocation = allocateEntityId({ nextId: cursor })
          ids.push(allocation.id)
          added.push({ ...definition, id: allocation.id })
          cursor = allocation.nextId
        }
        this.#v6 = {
          ...before,
          nextId: cursor,
          links: [...(before.links ?? []), ...added],
        }
        this.#invalidateResult()
        createdIds = ids
        return () => {
          this.#v6 = withLinks(
            {
              ...this.#v6,
              nextId: before.nextId,
            },
            before.links,
          )
          this.#invalidateResult()
        }
      }),
    )
    return createdIds
  }

  /**
   * 局部修改一条 Link——可撤销。
   *
   * `patch` 语义（与"整体替换"不同，链路是改一条连接而不是重画它）：
   *  - 省略 `positions` / `stiffness` = 不修改；
   *  - `name: undefined`（或 `null`）= 清除名称；`name` 给了就必须是非空字符串；
   *  - 未知字段显式拒绝：拼错的键若被静默忽略，用户会以为改成功了。
   *
   * 合并后的**整条定义**再走一次 `#assertLinkDefinition`：只改坐标也要重新
   * 校验刚度/坐标的形状，只改刚度也要重新校验坐标——按 patch 分字段校验会
   * 让"这次没改的字段"漏检。
   */
  updateLink(id: number, patch: Partial<Omit<DocumentLink, 'id'>>): void {
    const previous = this.getLink(id)
    if (previous === undefined) {
      throw new Error(
        `未知 Link: ${id}；当前文档里没有这个编号的连接。请先刷新模型树，或改用 addLink 新建。`,
      )
    }
    let merged: unknown = mergeLinkDefinition(previous, patch)
    this.#assertLinkDefinition(merged)
    const nextLink: DocumentLink = { ...merged, id }

    this.#runCommand(
      defineCommand(`改 Link ${id}`, () => {
        this.#v6 = { ...this.#v6, links: replaceById(this.links(), nextLink) }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, links: replaceById(this.links(), previous) }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 删除一条 Link——可撤销。
   *
   * Link 不被任何实体引用（构件用坐标、支座锚在构件端点），所以无级联、
   * 无删除守卫；和 `removeSupport` 一样只让结果失效。
   */
  removeLink(id: number): void {
    const link = this.getLink(id)
    if (link === undefined) {
      throw new Error(
        `未知 Link: ${id}；当前文档里没有这个编号的连接，可能已被删除。`,
      )
    }
    const before = this.#v6.links

    this.#runCommand(
      defineCommand(`删 Link ${id}`, () => {
        this.#v6 = withLinks(this.#v6, removeById(this.links(), id))
        this.#invalidateResult()
        return () => {
          this.#v6 = withLinks(this.#v6, before)
          this.#invalidateResult()
        }
      }),
    )
  }

  /* ─────────────────────── 刚性连接 CRUD（P5.2）─────────────────────── */

  /**
   * 新建刚性连接（自由度相等约束），返回分配到的 id。
   *
   * 入口守卫（`#assertRigidLinkDefinition`）只查**形状**：
   *  - `positions` 两个三维有限点；
   *  - `dofs`（若给出）是 1–63 的整数（6 位掩码，位 0–5）；
   *  - 两坐标不落在同一结点（自连接 `u = u` 无作用，文档校验也报 error）。
   *
   * 端点是否落在已有构件上**不在入口拦**：那是"这张图当前有没有那根梁"的
   * 状态问题，用户常在"先建连接、再补构件"的顺序里编辑；文档校验的
   * `rigid-link-anchor-missing` 会明确报出来，派生也不会为孤立端点新建结点。
   */
  addRigidLink(definition: Omit<DocumentRigidLink, 'id'>): number {
    this.#assertRigidLinkDefinition(definition)
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand('新建刚性连接', () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const rigidLink: DocumentRigidLink = { ...definition, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          rigidLinks: [...(before.rigidLinks ?? []), rigidLink],
        }
        this.#invalidateResult()
        return () => {
          // 撤销"新建"要把计数器与可选字段一起退回（理由同 addLink）。
          this.#v6 = withRigidLinks(
            { ...this.#v6, nextId: before.nextId },
            before.rigidLinks,
          )
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /**
   * 修改一条刚性连接——可撤销。
   *
   * `patch` 语义与 `updateLink` 一致：省略 = 不修改；`name: null / 空串` = 清除；
   * `dofs: null` = 回到默认（按端点类型定 3 / 6）。未知字段显式拒绝。
   * 合并后的**整条定义**再校验一次（只改坐标也要重查 dofs 形状）。
   */
  updateRigidLink(id: number, patch: RigidLinkPatch): void {
    const previous = this.getRigidLink(id)
    if (previous === undefined) {
      throw new Error(
        `未知刚性连接: ${id}；当前文档里没有这个编号的刚性连接。请先刷新模型树，或改用 addRigidLink 新建。`,
      )
    }
    let merged: unknown = mergeRigidLinkDefinition(previous, patch)
    this.#assertRigidLinkDefinition(merged)
    const next: DocumentRigidLink = { ...merged, id }
    this.#runCommand(
      defineCommand(`改刚性连接 ${id}`, () => {
        this.#v6 = { ...this.#v6, rigidLinks: replaceById(this.rigidLinks(), next) }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, rigidLinks: replaceById(this.rigidLinks(), previous) }
          this.#invalidateResult()
        }
      }),
    )
  }

  /** 删除一条刚性连接——可撤销；不被任何实体引用，无级联。 */
  removeRigidLink(id: number): void {
    const rigidLink = this.getRigidLink(id)
    if (rigidLink === undefined) {
      throw new Error(`未知刚性连接: ${id}；当前文档里没有这个编号的连接，可能已被删除。`)
    }
    const before = this.#v6.rigidLinks
    this.#runCommand(
      defineCommand(`删刚性连接 ${id}`, () => {
        this.#v6 = withRigidLinks(this.#v6, removeById(this.rigidLinks(), id))
        this.#invalidateResult()
        return () => {
          this.#v6 = withRigidLinks(this.#v6, before)
          this.#invalidateResult()
        }
      }),
    )
  }

  /* ─────────────────── 截面定义 CRUD（框架 / 面两套） ─────────────────── */

  /**
   * 新建框架截面，返回分配到的 id。
   *
   * id 走契约包的 `allocateEntityId`（单一 `nextId` 高水位，两类截面共享，
   * ADR-0045），删除不回退；一次调用 = 一个撤销步。
   */
  addFrameSection(definition: Omit<FrameSectionDef, 'id'>): number {
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建框架截面 ${definition.name}`, () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const section: FrameSectionDef = { ...definition, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          frameSections: [...before.frameSections, section],
        }
        return () => {
          // 撤销"新建"要把计数器也退回去：否则重做会换一个 id，
          // 而撤销栈里其它命令引用的仍是旧 id。注意这与"删除实体不回退"不同——
          // 那条说的是显式删除，撤销一次创建本身应当恢复创建前的状态。
          this.#v6 = {
            ...this.#v6,
            nextId: before.nextId,
            frameSections: removeById(this.#v6.frameSections, allocation.id),
          }
        }
      }),
    )
    return createdId
  }

  /** 新建面截面（只有厚度口径），返回分配到的 id。 */
  addSurfaceSection(definition: Omit<SurfaceSectionDef, 'id'>): number {
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建面截面 ${definition.name}`, () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const section: SurfaceSectionDef = { ...definition, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          surfaceSections: [...before.surfaceSections, section],
        }
        return () => {
          this.#v6 = {
            ...this.#v6,
            nextId: before.nextId,
            surfaceSections: removeById(this.#v6.surfaceSections, allocation.id),
          }
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个框架截面——可撤销；引用了它的框架构件会失效。 */
  updateFrameSection(id: number, definition: Omit<FrameSectionDef, 'id'>): void {
    const previous = this.getFrameSection(id)
    if (!previous) throw new Error(`未知框架截面: ${id}`)
    const next: FrameSectionDef = { ...definition, id }

    this.#runCommand(
      defineCommand(`改框架截面 ${id}`, () => {
        this.#v6 = { ...this.#v6, frameSections: replaceById(this.#v6.frameSections, next) }
        this.#invalidateSectionUsers('frame', id)
        return () => {
          this.#v6 = { ...this.#v6, frameSections: replaceById(this.#v6.frameSections, previous) }
          this.#invalidateSectionUsers('frame', id)
        }
      }),
    )
  }

  /** 整体替换一个面截面——可撤销；引用了它的面构件会失效。 */
  updateSurfaceSection(id: number, definition: Omit<SurfaceSectionDef, 'id'>): void {
    const previous = this.getSurfaceSection(id)
    if (!previous) throw new Error(`未知面截面: ${id}`)
    const next: SurfaceSectionDef = { ...definition, id }

    this.#runCommand(
      defineCommand(`改面截面 ${id}`, () => {
        this.#v6 = { ...this.#v6, surfaceSections: replaceById(this.#v6.surfaceSections, next) }
        this.#invalidateSectionUsers('surface', id)
        return () => {
          this.#v6 = { ...this.#v6, surfaceSections: replaceById(this.#v6.surfaceSections, previous) }
          this.#invalidateSectionUsers('surface', id)
        }
      }),
    )
  }

  /**
   * 删除框架截面——可撤销。
   *
   * **仍被构件引用时拒绝删除**，而不是级联清空引用：级联会让二十根梁悄悄
   * 变成"没有截面"，下一次显式派生才炸，而报告里看不出是谁删的。
   * 错误信息列出引用它的构件，用户先改引用再删。
   */
  removeFrameSection(id: number): void {
    const section = this.getFrameSection(id)
    if (!section) throw new Error(`未知框架截面: ${id}；可能已被删除。`)
    this.#assertSectionUnreferenced('frame', id, section.name)

    this.#runCommand(
      defineCommand(`删框架截面 ${id}`, () => {
        this.#v6 = { ...this.#v6, frameSections: removeById(this.#v6.frameSections, id) }
        return () => {
          this.#v6 = {
            ...this.#v6,
            frameSections: [...this.#v6.frameSections, section],
          }
        }
      }),
    )
  }

  /** 删除面截面——可撤销；被面构件引用时拒绝删除（理由同上）。 */
  removeSurfaceSection(id: number): void {
    const section = this.getSurfaceSection(id)
    if (!section) throw new Error(`未知面截面: ${id}；可能已被删除。`)
    this.#assertSectionUnreferenced('surface', id, section.name)

    this.#runCommand(
      defineCommand(`删面截面 ${id}`, () => {
        this.#v6 = { ...this.#v6, surfaceSections: removeById(this.#v6.surfaceSections, id) }
        return () => {
          this.#v6 = {
            ...this.#v6,
            surfaceSections: [...this.#v6.surfaceSections, section],
          }
        }
      }),
    )
  }

  /** 删除前的引用检查：只查**同类**构件。 */
  #assertSectionUnreferenced(category: SectionCategory, id: number, name: string): void {
    const references = this.#v6.members.filter(
      (member) =>
        member.sectionId === id && sectionCategoryOfMemberKind(member.kind) === category,
    )
    if (references.length === 0) return
    const names = references.map((member) => `${member.id}（${member.name ?? member.kind}）`).join('、')
    const label = category === 'frame' ? '框架截面' : '面截面'
    throw new Error(
      `${label} ${name}（id ${id}）仍被 ${references.length} 个构件引用：${names}。` +
        '请先把这些构件的 sectionId 改到别的截面或清除，再删除该截面定义。',
    )
  }

  /* ─────────────────────────── 分析设置 ─────────────────────────── */

  /**
   * 整体替换 `analysisConfig`——可撤销，且**不改变文档的其它字段**。
   *
   * 为什么需要单独入口：分析设置是文档的一部分（ADR-0017 §四），改它要能
   * Ctrl+Z、要发 `struct/document-changed`、要与求解互斥。这些能力只由
   * `#runCommand` 提供；没有这条入口，端点只能整份 `open(newDoc)` 替换文档，
   * 而 `open` 会清空撤销栈——用户刚生成出来的模型就撤不回去了。
   *
   * 传入的配置**原样写入**：合法性由调用方在 `edit()` 之前校验（派生/求解是
   * 权威入口，坏配置会在那里显式失败）。这里不补默认值——补默认值会让
   * "文档里到底写的是什么"变得不可判定。
   */
  setAnalysisConfig(config: AnalysisConfig): void {
    const previous = this.#v6.analysisConfig
    this.#runCommand(
      defineCommand('改分析设置', () => {
        this.#v6 = { ...this.#v6, analysisConfig: config }
        return () => {
          this.#v6 = { ...this.#v6, analysisConfig: previous }
        }
      }),
    )
  }

  /* ─────────────────────────── 材料定义 CRUD ─────────────────────────── */
  /** 新建材料定义，返回分配到的 id。 */
  addMaterial(definition: Omit<MaterialDef, 'id'>): number {
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建材料 ${definition.name}`, () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const material: MaterialDef = { ...definition, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          materials: [...before.materials, material],
        }
        return () => {
          this.#v6 = {
            ...this.#v6,
            nextId: before.nextId,
            materials: removeById(this.#v6.materials, allocation.id),
          }
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个材料定义——可撤销；引用了它的构件会失效。 */
  updateMaterial(id: number, definition: Omit<MaterialDef, 'id'>): void {
    const previous = this.getMaterial(id)
    if (!previous) throw new Error(`未知材料: ${id}`)
    const next: MaterialDef = { ...definition, id }

    this.#runCommand(
      defineCommand(`改材料 ${id}`, () => {
        this.#v6 = { ...this.#v6, materials: replaceById(this.#v6.materials, next) }
        this.#invalidateMaterialUsers(id)
        return () => {
          this.#v6 = { ...this.#v6, materials: replaceById(this.#v6.materials, previous) }
          this.#invalidateMaterialUsers(id)
        }
      }),
    )
  }

  /** 删除材料定义——可撤销；仍被构件引用时拒绝删除（理由同 `removeSection`）。 */
  removeMaterial(id: number): void {
    const material = this.getMaterial(id)
    if (!material) throw new Error(`未知材料: ${id}`)
    const references = this.#v6.members.filter((member) => member.materialId === id)
    if (references.length > 0) {
      const names = references.map((member) => `${member.id}（${member.name ?? member.kind}）`).join('、')
      throw new Error(
        `材料 ${material.name}（id ${id}）仍被 ${references.length} 个构件引用：${names}。` +
          '请先把这些构件的 materialId 改到别的材料或清除，再删除该材料定义。',
      )
    }
    const before = this.#v6.materials

    this.#runCommand(
      defineCommand(`删材料 ${id}`, () => {
        this.#v6 = { ...this.#v6, materials: removeById(this.#v6.materials, id) }
        return () => {
          this.#v6 = { ...this.#v6, materials: before }
        }
      }),
    )
  }

  /* ─────────────────────────── 分组 CRUD ─────────────────────────── */

  /**
   * 新建分组，返回分配到的 id；父分组必须已存在。
   *
   * `membership` 缺省 = `resolved`（特化分组，旧行为）。`explicit` 是 P7.1 的
   * 通用编组：成员通过 {@link assignMembersToGroup} 等命令写进构件的 `groupIds`，
   * `kind` 只是自由标签（store 不校验是否注册了特化种类，那是契约/校验层的事）。
   */
  addGroup(definition: Omit<Group, 'id'>): number {
    assertGroupMembership(definition)
    const normalized = normalizeGroupNodeRefsDefinition(definition)
    this.#assertParentExists(normalized.parentId)
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建分组 ${normalized.name}`, () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const group: Group = { ...normalized, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          groups: [...before.groups, group],
        }
        return () => {
          this.#v6 = {
            ...this.#v6,
            nextId: before.nextId,
            groups: removeById(this.#v6.groups, allocation.id),
          }
        }
      }),
    )
    return createdId
  }

  /**
   * 整体替换一个分组——可撤销；父引用悬空或成环时显式失败。
   *
   * 改写 `membership` 时守住"两种成员语义不混用"（ADR-0035）：
   *  - `explicit → resolved`：若还有成员挂着该组，拒绝。成员关系只存构件一侧，
   *    若把组改成 resolved，构件的 `groupIds` 会变成"指向特化分组的悬空显式成员"
   *    （校验报 `member-group-not-explicit`），而 store 又不能偷偷替用户清掉成员
   *    （那是数据丢失）。请先移除成员或改回 explicit。
   *  - `resolved → explicit`：允许（把特化分组改成用户显式集合），但已有成员
   *    引用不会被反向"搬"过来——resolved 组本来就不存在成员关系。
   */
  updateGroup(id: number, definition: Omit<Group, 'id'>): void {
    const previous = this.getGroup(id)
    if (!previous) throw new Error(`未知分组: ${id}`)
    assertGroupMembership(definition)
    const normalized = normalizeGroupNodeRefsDefinition(definition)
    this.#assertParentExists(normalized.parentId)
    if (normalized.parentId === id) {
      throw new Error(`分组 ${id}（${normalized.name}）不能把自己设为父分组；模型树会成环。`)
    }
    this.#assertNoCycle(id, normalized.parentId)
    if (membershipOf(previous) === 'explicit' && membershipOf(normalized) !== 'explicit') {
      const references = hasGroupReferences(
        this.#v6.members,
        this.#v6.links ?? [],
        validNodeRefsOf(previous),
        id,
      )
      const nodeCount = validNodeRefsOf(previous).length
      if (references.members.length > 0 || references.links.length > 0 || nodeCount > 0) {
        const labels = references.members
          .slice(0, 5)
          .map((member) => `构件 #${member.id}`)
          .join('、')
        const linkLabels = references.links
          .slice(0, 5)
          .map((link) => `连接 #${link.id}`)
          .join('、')
        const parts = [
          references.members.length > 0
            ? `构件 ${references.members.length} 个（${labels}${references.members.length > 5 ? ' 等' : ''}）`
            : '',
          references.links.length > 0
            ? `连接 ${references.links.length} 条（${linkLabels}${references.links.length > 5 ? ' 等' : ''}）`
            : '',
          nodeCount > 0 ? `节点引用 ${nodeCount} 个` : '',
        ].filter((part) => part !== '')
        throw new Error(
          `分组 ${previous.name}（id ${id}）仍有显式成员：${parts.join(' / ')}。` +
            '改成 resolved（成员由特化规则派生）会把这些显式成员关系留成悬空引用。' +
            '请先清空成员（构件 / 连接用 removeMembersFromGroup / removeLinksFromGroup，' +
            '节点引用用 removeNodesFromGroup），或保持 explicit。',
        )
      }
    }
    const next: Group = { ...normalized, id }

    this.#runCommand(
      defineCommand(`改分组 ${id}`, () => {
        this.#v6 = { ...this.#v6, groups: replaceById(this.#v6.groups, next) }
        return () => {
          this.#v6 = { ...this.#v6, groups: replaceById(this.#v6.groups, previous) }
        }
      }),
    )
  }

  /**
   * 删除分组——可撤销。
   *
   * 仍有子分组时拒绝删除：级联删除会把一整棵子树悄悄从模型树里抹掉，
   * 用户只会看到"楼层少了"却查不到是谁删的。先移走或删掉子分组再删父级。
   *
   * 同一命令里把所有成员 `groupIds` 中的该组去掉（ADR-0035 D3）：成员关系是
   * 单一真相源，删组后留下悬空 id 会让校验报 `member-group-missing`，用户还得
   * 手工去找哪些构件引用了一个已经不存在的组。组成员关系被清理，但**构件本身
   * 保留**——删组不是删构件，这是一条可撤销的编辑命令。
   */
  removeGroup(id: number): void {
    const group = this.getGroup(id)
    if (!group) throw new Error(`未知分组: ${id}`)
    const children = this.#v6.groups.filter((candidate) => candidate.parentId === id)
    if (children.length > 0) {
      const names = children.map((child) => `${child.id}（${child.name}）`).join('、')
      throw new Error(
        `分组 ${group.name}（id ${id}）仍有子分组：${names}。` +
          '请先删除或把子分组的 parentId 改到别处，再删除该分组。',
      )
    }
    const beforeGroups = this.#v6.groups
    const beforeMembers = this.#v6.members
    const beforeLinks = this.#v6.links
    const explicit = membershipOf(group) === 'explicit'
    const nextMembers = explicit
      ? beforeMembers.map((member) => withGroupMembership(member, id, false))
      : beforeMembers
    // 连接同构（P7.4）：删组后连接上的悬空 groupIds 会让校验报
    // `link-group-missing`，所以同一条命令里清掉。节点引用存在组自身上，
    // 组被删除即消失，不需要单独清理。
    // 注意 `links` 是**可选**字段：没有连接时不能顺手写出 `links: []`，否则
    // "删一个组"会让旧文档多一个空数组字段（逐位比较 / 快照往返都会变）。
    const nextLinks =
      explicit && beforeLinks !== undefined
        ? beforeLinks.map((link) => withGroupMembership(link, id, false))
        : beforeLinks

    this.#runCommand(
      defineCommand(`删分组 ${id}`, () => {
        this.#v6 = withLinks(
          {
            ...this.#v6,
            groups: removeById(this.#v6.groups, id),
            members: nextMembers,
          },
          nextLinks,
        )
        return () => {
          this.#v6 = withLinks(
            { ...this.#v6, groups: beforeGroups, members: beforeMembers },
            beforeLinks,
          )
        }
      }),
    )
  }

  /**
   * 把一批**成员对象**加入一个显式编组（一条命令 = 一步撤销，P7.1 / P7.4）。
   *
   * 三类成员：
   *  - 构件（`memberIds`）：成员存在 `DocumentMember.groupIds`；
   *  - 连接（`linkIds`）：成员存在 `DocumentLink.groupIds`，与构件同构；
   *  - 节点（`nodeRefs`）：按坐标引用（`Group.nodeRefs`），是"成员单一真相源在
   *    对象侧"的显式例外——文档层没有结点实体可以挂 id（见 `Group.nodeRefs`）。
   *
   * ## 校验先于写入
   *
   * 组存在且 `membership: explicit`；id 必须是正整数、去重、存在；节点坐标必须是
   * 3 个有限数并按 `nodeKey` 容差量化去重。任一失败时**一个都不写**，文档与撤销栈
   * 都不变。三类可以一起给，也可以只给其中一类。
   *
   * @throws 任一校验失败时抛出可操作错误。
   */
  assignMembersToGroup(
    groupId: number,
    memberIds: readonly number[],
    extra: GroupReferenceSelection = {},
  ): void {
    const group = this.#requireExplicitGroup(groupId, '加入成员')
    const linkIds = this.#normalizeGroupLinkIds(extra.linkIds ?? [], '加入编组')
    const nodeRefs = normalizeNodeRefs(extra.nodeRefs ?? [])
    const ids = this.#normalizeGroupMemberIds(memberIds, '加入编组', {
      allowEmpty: linkIds.length > 0 || nodeRefs.length > 0,
    })
    this.#applyGroupReferenceChange(groupId, group, {
      memberIds: ids,
      linkIds,
      nodeRefs,
      present: true,
    })
  }

  /** 把一批成员对象移出一个显式编组（一条命令 = 一步撤销；P7.4 起含连接 / 节点）。 */
  removeMembersFromGroup(
    groupId: number,
    memberIds: readonly number[],
    extra: GroupReferenceSelection = {},
  ): void {
    const group = this.#requireExplicitGroup(groupId, '移除成员')
    const linkIds = this.#normalizeGroupLinkIds(extra.linkIds ?? [], '移出编组')
    const nodeRefs = normalizeNodeRefs(extra.nodeRefs ?? [])
    const ids = this.#normalizeGroupMemberIds(memberIds, '移出编组', {
      allowEmpty: linkIds.length > 0 || nodeRefs.length > 0,
    })
    this.#applyGroupReferenceChange(groupId, group, {
      memberIds: ids,
      linkIds,
      nodeRefs,
      present: false,
    })
  }

  /**
   * assign / remove 的共同写入路径：一次算出三份新集合，变化时只压**一条**命令。
   *
   * 抽出来是为了保证"加 2 构件 + 1 连接 + 2 节点"只占一个撤销步（任务契约）；
   * 三个独立命令会让 Ctrl+Z 出现"节点没了、连接还在"的中间态。
   */
  #applyGroupReferenceChange(
    groupId: number,
    group: Group,
    change: {
      readonly memberIds: readonly number[]
      readonly linkIds: readonly number[]
      readonly nodeRefs: readonly Point3[]
      readonly present: boolean
    },
  ): void {
    const before = this.#v6
    const wantedMembers = new Set(change.memberIds)
    const wantedLinks = new Set(change.linkIds)
    const nextMembers = before.members.map((member) =>
      wantedMembers.has(member.id)
        ? withGroupMembership(member, groupId, change.present)
        : member,
    )
    const beforeLinks = before.links ?? []
    const nextLinks = beforeLinks.map((link) =>
      wantedLinks.has(link.id) ? withGroupMembership(link, groupId, change.present) : link,
    )
    const existingNodeRefs = validNodeRefsOf(group)
    const nextNodeRefs = change.present
      ? normalizeNodeRefs([...existingNodeRefs, ...change.nodeRefs])
      : existingNodeRefs.filter(
          (ref) => !change.nodeRefs.some((point) => nodeKey(point) === nodeKey(ref)),
        )
    const nextGroup = withGroupNodeRefs(group, nextNodeRefs)
    const membersChanged = !sameEntityArray(before.members, nextMembers)
    const linksChanged = !sameEntityArray(beforeLinks, nextLinks)
    const groupChanged = nextGroup !== group
    if (!membersChanged && !linksChanged && !groupChanged) return

    const parts: string[] = []
    if (change.memberIds.length > 0) parts.push(`${change.memberIds.length} 个构件`)
    if (change.linkIds.length > 0) parts.push(`${change.linkIds.length} 条连接`)
    if (change.nodeRefs.length > 0) parts.push(`${change.nodeRefs.length} 个节点引用`)
    const label = change.present
      ? `把 ${parts.join('、')} 加入编组 ${group.name}`
      : `从编组 ${group.name} 移除 ${parts.join('、')}`

    this.#runCommand(
      defineCommand(label, () => {
        this.#v6 = withLinks(
          {
            ...this.#v6,
            members: membersChanged ? nextMembers : this.#v6.members,
            groups: groupChanged ? replaceById(this.#v6.groups, nextGroup) : this.#v6.groups,
          },
          linksChanged ? nextLinks : this.#v6.links,
        )
        return () => {
          this.#v6 = withLinks(
            {
              ...this.#v6,
              members: before.members,
              groups: before.groups,
            },
            before.links,
          )
        }
      }),
    )
  }

  /**
   * 把编组的**构件成员**整体设为 `memberIds`（一条命令 = 一步撤销）。
   *
   * 与 assign / remove 的差别：调用方给的是"改完后的完整构件集"，因此尚未在组里
   * 的构件被加入、不在名单里的现有构件被移出——适合"按当前选中重建组"以及 P7.2
   * 分步施工按组激活的集合语义。`memberIds` 为空表示清空该组的**构件**成员，
   * 连接与节点引用不受影响（保留，而不是被静默清掉）。组本身保留。
   */
  setGroupMembers(groupId: number, memberIds: readonly number[]): void {
    const group = this.#requireExplicitGroup(groupId, '设置成员')
    const ids = this.#normalizeGroupMemberIds(memberIds, '设置编组成员', { allowEmpty: true })
    const wanted = new Set(ids)
    const beforeMembers = this.#v6.members
    const nextMembers = beforeMembers.map((member) => {
      const id = member.id
      const shouldHave = wanted.has(id)
      const has = Array.isArray(member.groupIds) && member.groupIds.includes(groupId)
      if (shouldHave === has) return member
      return withGroupMembership(member, groupId, shouldHave)
    })
    if (sameEntityArray(beforeMembers, nextMembers)) return
    this.#runCommand(
      defineCommand(`设置编组 ${group.name} 的成员（${ids.length} 个）`, () => {
        this.#v6 = { ...this.#v6, members: nextMembers }
        return () => {
          this.#v6 = { ...this.#v6, members: beforeMembers }
        }
      }),
    )
  }

  /**
   * 规范化一批连接 id：正整数、去重、升序、全部存在。
   *
   * 与构件 id 同一口径（区别只在"存在性"查的是 `links`）。允许空数组：assign /
   * remove 可以只给连接或节点，不必凑一个构件 id。
   */
  #normalizeGroupLinkIds(linkIds: readonly number[], action: string): readonly number[] {
    if (!Array.isArray(linkIds)) {
      throw new Error(`${action}需要连接 id 数组（linkIds），实际 ${typeof linkIds}。`)
    }
    const invalid: number[] = []
    const unique = new Set<number>()
    for (const raw of linkIds) {
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
        invalid.push(Number.NaN)
        continue
      }
      unique.add(raw)
    }
    if (invalid.length > 0) {
      throw new Error(
        `${action}的 linkIds 含 ${invalid.length} 个非法值：必须是正整数连接 id；` +
          '0 / 负数 / 小数 / 字符串 / NaN 都无法定位到连接。',
      )
    }
    const ids = [...unique].sort((a, b) => a - b)
    const missing = ids.filter((id) => this.getLink(id) === undefined)
    if (missing.length > 0) {
      throw new Error(
        `${action}引用了不存在的连接：${missing.map((id) => `#${id}`).join('、')}。` +
          '连接可能已被删除，请刷新后重新选择。',
      )
    }
    return ids
  }

  /** 组必须存在且为显式编组；否则给出可操作错误。 */
  #requireExplicitGroup(groupId: number, action: string): Group {
    const group = this.getGroup(groupId)
    if (group === undefined) {
      throw new Error(
        `无法${action}：编组 ${groupId} 不存在（可能已被删除）。请刷新后重新选择编组。`,
      )
    }
    if (membershipOf(group) !== 'explicit') {
      throw new Error(
        `无法${action}：分组 ${group.name}（id ${groupId}）不是通用编组` +
          '（membership 缺省 = resolved，成员由特化规则派生）。' +
          '显式成员只能挂到 membership: explicit 的编组；请改用通用编组。',
      )
    }
    return group
  }

  /**
   * 规范化一批构件 id：正整数、去重、升序、全部存在。
   *
   * 去重是**归一**（同一 id 给两次等于一次），不报错；非正整数与不存在的构件
   * 是调用方错误，一次列全（HTTP 层据此给 400 / 422）。
   */
  #normalizeGroupMemberIds(
    memberIds: readonly number[],
    action: string,
    options: { readonly allowEmpty?: boolean } = {},
  ): readonly number[] {
    if (!Array.isArray(memberIds)) {
      throw new Error(`${action}需要构件 id 数组（memberIds），实际 ${typeof memberIds}。`)
    }
    if (memberIds.length === 0 && options.allowEmpty !== true) {
      throw new Error(
        `${action}需要至少一个构件 id：没有要改的构件就不该占用一个撤销步。` +
          '要清空成员请用 setGroupMembers(groupId, [])。',
      )
    }
    const invalid: number[] = []
    const unique = new Set<number>()
    for (const raw of memberIds) {
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
        invalid.push(Number.NaN) // 只用于计数与提示，不参与排序
        continue
      }
      unique.add(raw)
    }
    if (invalid.length > 0) {
      throw new Error(
        `${action}的 memberIds 含 ${invalid.length} 个非法值：必须是正整数构件 id；` +
          '0 / 负数 / 小数 / 字符串 / NaN 都无法定位到构件。',
      )
    }
    const ids = [...unique].sort((a, b) => a - b)
    const missing = ids.filter((id) => this.get(id) === undefined)
    if (missing.length > 0) {
      throw new Error(
        `${action}引用了不存在的构件：${missing.map((id) => `#${id}`).join('、')}。` +
          '构件可能已被删除，请刷新后重新选择。',
      )
    }
    return ids
  }

  /* ─────────────────────────── 荷载样式 CRUD ─────────────────────────── */

  /**
   * 新建荷载样式，返回分配到的 id。
   *
   * 样式是**可复用**的：新建本身不改变任何工况；要让它参与计算，
   * 需要再用 `addCase` / `updateCase` 在某条工况里引用它。
   */
  addPattern(definition: Omit<LoadPattern, 'id'>): number {
    this.#assertPatternDefinition(definition)
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建荷载样式 ${definition.name}`, () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const pattern: LoadPattern = { ...definition, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          patterns: [...before.patterns, pattern],
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            nextId: before.nextId,
            patterns: removeById(this.#v6.patterns, allocation.id),
          }
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个荷载样式——可撤销；引用它的工况会一起受到新的荷载。 */
  updatePattern(id: number, definition: Omit<LoadPattern, 'id'>): void {
    const previous = this.getPattern(id)
    if (!previous) throw new Error(`未知荷载样式: ${id}`)
    this.#assertPatternDefinition(definition)
    const next: LoadPattern = { ...definition, id }
    // v4 的工况按**名字**引用样式：改名必须**同一条命令内**把引用一起改掉。
    // 只改样式会让工况引用悬空；先拒绝改名则会逼用户手工逐条改引用（P3 的
    // 重命名对话框同样需要这个原子语义）。
    const renamed = definition.name !== previous.name
    const renamedCases = renamed
      ? this.#v6.loadCases.map((loadCase) =>
          loadCase.loads === undefined
            ? loadCase
            : {
                ...loadCase,
                loads: loadCase.loads.map((ref) =>
                  ref.pattern === previous.name ? { ...ref, pattern: definition.name } : ref,
                ),
              },
        )
      : this.#v6.loadCases
    const previousCases = this.#v6.loadCases

    this.#runCommand(
      defineCommand(`改荷载样式 ${id}`, () => {
        this.#v6 = {
          ...this.#v6,
          patterns: replaceById(this.#v6.patterns, next),
          ...(renamed ? { loadCases: renamedCases } : {}),
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            patterns: replaceById(this.#v6.patterns, previous),
            ...(renamed ? { loadCases: previousCases } : {}),
          }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 删除荷载样式——可撤销。
   *
   * **仍被工况引用时拒绝删除**并列出这些工况：级联删掉引用会让工况悄悄少一组
   * 荷载，算出来的结果偏小却没有任何提示；列出来由用户先改引用再删。
   */
  removePattern(id: number): void {
    const pattern = this.getPattern(id)
    if (!pattern) throw new Error(`未知荷载样式: ${id}`)
    const references = this.#v6.loadCases.filter((loadCase) =>
      (loadCase.loads ?? []).some((ref) => ref.pattern === pattern.name),
    )
    if (references.length > 0) {
      const names = references.map((loadCase) => JSON.stringify(loadCase.name)).join('、')
      throw new Error(
        `荷载样式 ${pattern.name}（id ${id}）仍被 ${references.length} 个荷载工况引用：${names}。` +
          '请先把这些工况的 loads 改到别的样式或删除该引用，再删除这个样式。',
      )
    }
    const before = this.#v6.patterns

    this.#runCommand(
      defineCommand(`删荷载样式 ${id}`, () => {
        this.#v6 = { ...this.#v6, patterns: removeById(this.#v6.patterns, id) }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, patterns: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /* ─────────────────────────── 时程函数 CRUD ─────────────────────────── */

  /** 当前文档的时程函数（只读；缺省 = 空数组）。 */
  timeFunctions(): readonly TimeFunction[] {
    return this.#v6.timeFunctions ?? []
  }

  /** 按 id 取时程函数；不存在返回 `undefined`。 */
  getTimeFunction(id: number): TimeFunction | undefined {
    return (this.#v6.timeFunctions ?? []).find((entry) => entry.id === id)
  }

  /**
   * 新建时程函数，返回分配到的 id。
   *
   * 名字唯一（工况按名字引用，与荷载样式同一约定）；波形参数走
   * `timeFunctionWaveformIssues`——与文档校验、编辑端点**同一份实现**，
   * 不会出现"界面能存、打开文档才报坏"的两套标准。
   */
  addTimeFunction(definition: Omit<TimeFunction, 'id'>): number {
    this.#assertTimeFunctionDefinition(definition, undefined)
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建时程函数 ${definition.name}`, () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const timeFunction: TimeFunction = { ...definition, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          timeFunctions: [...(before.timeFunctions ?? []), timeFunction],
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            nextId: before.nextId,
            timeFunctions: removeById(this.#v6.timeFunctions ?? [], allocation.id),
          }
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /**
   * 整体替换一个时程函数——可撤销。
   *
   * 改名必须**同一条命令内**把引用一起改掉（与荷载样式同一取舍）：只改函数会让
   * 工况引用悬空，先拒绝改名又逼用户手工逐条改引用。
   */
  updateTimeFunction(id: number, definition: Omit<TimeFunction, 'id'>): void {
    const previous = this.getTimeFunction(id)
    if (previous === undefined) throw new Error(`未知时程函数: ${id}`)
    this.#assertTimeFunctionDefinition(definition, id)
    const next: TimeFunction = { ...definition, id }
    const renamed = definition.name !== previous.name
    const renamedCases = renamed
      ? this.#v6.loadCases.map((loadCase) =>
          renameTimeFunctionReference(loadCase, previous.name, definition.name),
        )
      : this.#v6.loadCases
    const previousCases = this.#v6.loadCases
    const before = this.#v6.timeFunctions ?? []

    this.#runCommand(
      defineCommand(`改时程函数 ${id}`, () => {
        this.#v6 = {
          ...this.#v6,
          timeFunctions: replaceById(before, next),
          ...(renamed ? { loadCases: renamedCases } : {}),
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            timeFunctions: replaceById(this.#v6.timeFunctions ?? [], previous),
            ...(renamed ? { loadCases: previousCases } : {}),
          }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 删除时程函数——可撤销；仍被时程工况引用时拒绝并列出工况名。
   *
   * 级联清空引用会让工况悄悄少一条激励，算出来偏小却没有任何提示。
   */
  removeTimeFunction(id: number): void {
    const timeFunction = this.getTimeFunction(id)
    if (timeFunction === undefined) throw new Error(`未知时程函数: ${id}`)
    const references = timeFunctionReferenceNames(this.#v6.loadCases, timeFunction.name)
    if (references.length > 0) {
      throw new Error(
        `时程函数 ${timeFunction.name}（id ${id}）仍被 ${references.length} 个时程工况引用：` +
          `${references.map((name) => JSON.stringify(name)).join('、')}。` +
          '请先把这些工况的时程荷载 / 地面加速度函数改到别的函数，再删除它。',
      )
    }
    const before = this.#v6.timeFunctions ?? []
    this.#runCommand(
      defineCommand(`删时程函数 ${id}`, () => {
        this.#v6 = { ...this.#v6, timeFunctions: removeById(before, id) }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, timeFunctions: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 时程函数定义守卫（名字非空 / 唯一 + 波形参数）。
   *
   * `selfId` 用于更新时排除自己（自己不算重名）。
   */
  #assertTimeFunctionDefinition(
    definition: Omit<TimeFunction, 'id'>,
    selfId: number | undefined,
  ): void {
    const name = definition.name
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new Error(
        `时程函数缺少名字（name 必须是非空字符串，实际 ${String(name)}）：` +
          '工况按名字引用时程函数，名字缺失等于无法被引用。',
      )
    }
    const duplicate = (this.#v6.timeFunctions ?? []).some(
      (entry) => entry.id !== selfId && entry.name === name,
    )
    if (duplicate) {
      throw new Error(
        `时程函数名 ${JSON.stringify(name)} 已存在：工况按名字引用函数，名字必须唯一。请换一个名字。`,
      )
    }
    if (definition.note !== undefined && typeof definition.note !== 'string') {
      throw new Error('时程函数的 note 必须是字符串（备注不参与计算）。')
    }
    const issues = timeFunctionWaveformIssues(
      definition,
      `时程函数 ${JSON.stringify(name)}`,
      'timeFunction',
    )
    const first = issues[0]
    if (first !== undefined) {
      throw new Error(`${first.code}: ${first.message}`)
    }
  }

  /* ─────────────────────────── 质量源 CRUD ─────────────────────────── */

  /** 当前文档的命名质量源（只读；缺省 = 空数组）。 */
  massSources(): readonly MassSourceDef[] {
    return this.#v6.massSources ?? []
  }

  /** 按 id 取质量源；不存在返回 `undefined`。 */
  getMassSource(id: number): MassSourceDef | undefined {
    return (this.#v6.massSources ?? []).find((entry) => entry.id === id)
  }

  /**
   * 新建命名质量源，返回分配到的 id。
   *
   * 名字唯一（工况按 `spec.massSourceName` 引用）；定义内容走
   * {@link massSourceDefinitionIssues}——与文档校验器**同一份实现**。
   */
  addMassSource(definition: Omit<MassSourceDef, 'id'>): number {
    this.#assertMassSourceDefinition(definition, undefined)
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建质量源 ${definition.name}`, () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const massSource: MassSourceDef = { ...definition, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          massSources: [...(before.massSources ?? []), massSource],
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            nextId: before.nextId,
            massSources: removeById(this.#v6.massSources ?? [], allocation.id),
          }
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /**
   * 整体替换一个质量源——可撤销。
   *
   * 改名必须同一条命令内把工况引用一起改掉（与荷载样式 / 时程函数同一取舍）。
   */
  updateMassSource(id: number, definition: Omit<MassSourceDef, 'id'>): void {
    const previous = this.getMassSource(id)
    if (previous === undefined) throw new Error(`未知质量源: ${id}`)
    this.#assertMassSourceDefinition(definition, id)
    const next: MassSourceDef = { ...definition, id }
    const renamed = definition.name !== previous.name
    const renamedCases = renamed
      ? this.#v6.loadCases.map((loadCase) =>
          renameMassSourceReference(loadCase, previous.name, definition.name),
        )
      : this.#v6.loadCases
    const previousCases = this.#v6.loadCases
    const before = this.#v6.massSources ?? []

    this.#runCommand(
      defineCommand(`改质量源 ${id}`, () => {
        this.#v6 = {
          ...this.#v6,
          massSources: replaceById(before, next),
          ...(renamed ? { loadCases: renamedCases } : {}),
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            massSources: replaceById(this.#v6.massSources ?? [], previous),
            ...(renamed ? { loadCases: previousCases } : {}),
          }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 删除质量源——可撤销；仍被工况引用时拒绝并点名工况名。
   *
   * 级联清空引用会让工况悄悄退回"材料密度质量"，频率变化却没有任何提示。
   */
  removeMassSource(id: number): void {
    const massSource = this.getMassSource(id)
    if (massSource === undefined) throw new Error(`未知质量源: ${id}`)
    const references = massSourceReferenceNames(this.#v6.loadCases, massSource.name)
    if (references.length > 0) {
      throw new Error(
        `质量源 ${massSource.name}（id ${id}）仍被 ${references.length} 个工况引用：` +
          `${references.map((name) => JSON.stringify(name)).join('、')}。` +
          '请先把这些工况改到别的质量源（或改回默认材料密度质量），再删除它。',
      )
    }
    const before = this.#v6.massSources ?? []
    this.#runCommand(
      defineCommand(`删质量源 ${id}`, () => {
        this.#v6 = { ...this.#v6, massSources: removeById(before, id) }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, massSources: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /** 质量源定义守卫（名字非空 / 唯一 + 内容）。`selfId` 用于更新时排除自己。 */
  #assertMassSourceDefinition(
    definition: Omit<MassSourceDef, 'id'>,
    selfId: number | undefined,
  ): void {
    const name = definition.name
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new Error(
        `质量源缺少名字（name 必须是非空字符串，实际 ${String(name)}）：` +
          '工况按名字引用质量源，名字缺失等于无法被引用。',
      )
    }
    const duplicate = (this.#v6.massSources ?? []).some(
      (entry) => entry.id !== selfId && entry.name === name,
    )
    if (duplicate) {
      throw new Error(
        `质量源名 ${JSON.stringify(name)} 已存在：工况按名字引用质量源，名字必须唯一。请换一个名字。`,
      )
    }
    const patternByName = new Map<string, LoadPattern>()
    for (const pattern of this.#v6.patterns) {
      if (!patternByName.has(pattern.name)) patternByName.set(pattern.name, pattern)
    }
    const memberIds = new Set(this.#v6.members.map((member) => member.id))
    const issues = massSourceDefinitionIssues(
      { ...definition, id: selfId ?? 0 },
      `质量源 ${JSON.stringify(name)}`,
      'massSource',
      { patternByName, memberIds },
    )
    const first = issues[0]
    if (first !== undefined) throw new Error(`${first.code}: ${first.message}`)
  }

  /* ─────────────────────────── 反应谱 CRUD ─────────────────────────── */

  /** 当前文档的命名反应谱（只读；缺省 = 空数组）。 */
  responseSpectra(): readonly ResponseSpectrumDef[] {
    return this.#v6.responseSpectra ?? []
  }

  /** 按 id 取命名反应谱；不存在返回 `undefined`。 */
  getResponseSpectrum(id: number): ResponseSpectrumDef | undefined {
    return (this.#v6.responseSpectra ?? []).find((entry) => entry.id === id)
  }

  /**
   * 新建命名反应谱，返回分配到的 id。
   *
   * 名字唯一（列表与报告的可读标识）；定义内容走
   * {@link responseSpectrumDefinitionIssues}——与文档校验器、编辑端点
   * **同一份实现**，不会"界面能存、打开才报坏"。
   */
  addResponseSpectrum(definition: Omit<ResponseSpectrumDef, 'id'>): number {
    this.#assertResponseSpectrumDefinition(definition, undefined)
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建反应谱 ${definition.name}`, () => {
        const before = this.#v6
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const responseSpectrum: ResponseSpectrumDef = { ...definition, id: allocation.id }
        this.#v6 = {
          ...before,
          nextId: allocation.nextId,
          responseSpectra: [...(before.responseSpectra ?? []), responseSpectrum],
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            nextId: before.nextId,
            responseSpectra: removeById(this.#v6.responseSpectra ?? [], allocation.id),
          }
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /**
   * 整体替换一条命名反应谱——可撤销。
   *
   * 改名**安全**：工况按 id 引用，`spectrumId` 不会因改名悬空。这也是谱库与
   * 按名字引用的质量源 / 时程函数的关键差别。
   */
  updateResponseSpectrum(id: number, definition: Omit<ResponseSpectrumDef, 'id'>): void {
    const previous = this.getResponseSpectrum(id)
    if (previous === undefined) throw new Error(`未知反应谱: ${id}`)
    this.#assertResponseSpectrumDefinition(definition, id)
    const next: ResponseSpectrumDef = { ...definition, id }
    const before = this.#v6.responseSpectra ?? []
    this.#runCommand(
      defineCommand(`改反应谱 ${id}`, () => {
        this.#v6 = { ...this.#v6, responseSpectra: replaceById(before, next) }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            responseSpectra: replaceById(this.#v6.responseSpectra ?? [], previous),
          }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 删除命名反应谱——可撤销；仍被反应谱工况引用时拒绝并点名工况名。
   *
   * 级联清空 `spectrumId` 会让工况退回 legacy 内联谱路径（然后因缺谱在求解时
   * 才失败）——不如在这里就拦住，并告诉用户是哪些工况在用。
   */
  removeResponseSpectrum(id: number): void {
    const responseSpectrum = this.getResponseSpectrum(id)
    if (responseSpectrum === undefined) throw new Error(`未知反应谱: ${id}`)
    const references = responseSpectrumReferenceNames(this.#v6.loadCases, id)
    if (references.length > 0) {
      throw new Error(
        `反应谱 ${responseSpectrum.name}（id ${id}）仍被 ${references.length} 个工况引用：` +
          `${references.map((name) => JSON.stringify(name)).join('、')}。` +
          '请先把这些工况改到别的谱（或删除工况），再删除它。',
      )
    }
    const before = this.#v6.responseSpectra ?? []
    this.#runCommand(
      defineCommand(`删反应谱 ${id}`, () => {
        this.#v6 = { ...this.#v6, responseSpectra: removeById(before, id) }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, responseSpectra: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /** 反应谱定义守卫（名字非空 / 唯一 + 点列 / 阻尼 / 单位）。 */
  #assertResponseSpectrumDefinition(
    definition: Omit<ResponseSpectrumDef, 'id'>,
    selfId: number | undefined,
  ): void {
    const name = definition.name
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new Error(
        `反应谱缺少名字（name 必须是非空字符串，实际 ${String(name)}）：` +
          '谱名是列表与报告里唯一的可读标识。',
      )
    }
    const duplicate = (this.#v6.responseSpectra ?? []).some(
      (entry) => entry.id !== selfId && entry.name.trim() === name.trim(),
    )
    if (duplicate) {
      throw new Error(
        `反应谱名 ${JSON.stringify(name)} 已存在：谱名必须唯一，否则报告无法指认是哪一条。请换一个名字。`,
      )
    }
    const issues = responseSpectrumDefinitionIssues(
      { ...definition, id: selfId ?? 0 },
      `反应谱 ${JSON.stringify(name)}`,
      'responseSpectrum',
    )
    const first = issues[0]
    if (first !== undefined) throw new Error(`${first.code}: ${first.message}`)
  }

  /**
   * 校验一条荷载条目（**不写文档**）。
   *
   * 给"整体替换样式"的调用方复用同一套入口守卫：`addPattern` / `updatePattern`
   * 按既有语义只校验样式字段、不校验 `loads`；而 HTTP 端点允许一次创建/替换
   * 整个样式，那里的每条荷载必须走与 `addLoad` 完全相同的校验——否则客户端
   * 可以绕过 `addLoad` 写进一条悬空引用的荷载。
   *
   * @throws 目标构件不存在、种类未知、数值非有限、分量全零时抛可操作错误。
   */
  assertLoad(load: Load): void {
    this.#assertLoadEntry(load)
  }

  /* ─────────────────────────── 荷载条目 CRUD ─────────────────────────── */

  /**
   * 往指定样式里**追加**一条荷载，返回它在 `pattern.loads` 里的下标。
   *
   * 荷载没有全局 `id`：位置就是身份（`updateLoad` / `removeLoad` 按下标操作）。
   * 因此本方法只往末尾追加、删除会让后面的条目**前移**——调用方不要缓存下标，
   * 每次编辑都按"当前文档里的位置"重新取。
   *
   * 校验放在写文档之前（与 `addCase` 同一口径）：目标构件、分量数值、荷载种类
   * 都必须在入口就拦下。这些错误若留到派生才爆，用户拿到的是一条指向 IR 的
   * 消息，既不知道是哪个样式、也不知道该改哪一格。
   */
  addLoad(patternId: number, load: Load): number {
    const pattern = this.#requirePattern(patternId)
    const loads = this.#loadsOf(pattern)
    this.#assertLoadEntry(load)
    const index = loads.length
    const nextLoads = [...loads, load]

    this.#runCommand(
      defineCommand(`施加${loadKindLabel(load.kind)}`, () => {
        this.#v6 = {
          ...this.#v6,
          patterns: replaceById(this.#v6.patterns, { ...pattern, loads: nextLoads }),
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            patterns: replaceById(this.#v6.patterns, pattern),
          }
          this.#invalidateResult()
        }
      }),
    )
    return index
  }

  /**
   * 按**数组下标**替换样式里的一条荷载——可撤销。
   *
   * 只动目标下标，其它条目（含顺序）保持不变；校验与 `addLoad` 完全同一套。
   */
  updateLoad(patternId: number, loadIndex: number, load: Load): void {
    const pattern = this.#requirePattern(patternId)
    const loads = this.#loadsOf(pattern)
    const index = this.#requireLoadIndex(patternId, loads, loadIndex)
    this.#assertLoadEntry(load)
    const nextLoads = loads.map((candidate, at) => (at === index ? load : candidate))

    this.#runCommand(
      defineCommand(`改${loadKindLabel(load.kind)}（样式 ${patternId} 第 ${index + 1} 条）`, () => {
        this.#v6 = {
          ...this.#v6,
          patterns: replaceById(this.#v6.patterns, { ...pattern, loads: nextLoads }),
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            patterns: replaceById(this.#v6.patterns, pattern),
          }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 按**数组下标**删除样式里的一条荷载——可撤销。
   *
   * 删除会让后面的条目前移：这是下标寻址的必然结果，不是 bug。撤销恢复的是
   * **整份 loads 数组**，所以撤销后下标与原顺序逐条一致。
   */
  removeLoad(patternId: number, loadIndex: number): void {
    const pattern = this.#requirePattern(patternId)
    const loads = this.#loadsOf(pattern)
    const index = this.#requireLoadIndex(patternId, loads, loadIndex)
    const removed = loads[index]
    if (removed === undefined) {
      // #requireLoadIndex 已经拦过越界；这里只处理"数组里有洞"这种畸形输入。
      throw new Error(`荷载下标 ${String(loadIndex)} 处没有荷载条目（该样式有 ${loads.length} 条）。`)
    }
    const nextLoads = loads.filter((_candidate, at) => at !== index)

    this.#runCommand(
      defineCommand(`删${loadKindLabel(removed.kind)}（样式 ${patternId} 第 ${index + 1} 条）`, () => {
        this.#v6 = {
          ...this.#v6,
          patterns: replaceById(this.#v6.patterns, { ...pattern, loads: nextLoads }),
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            patterns: replaceById(this.#v6.patterns, pattern),
          }
          this.#invalidateResult()
        }
      }),
    )
  }

  /* ─────────────────────────── 荷载工况 CRUD ─────────────────────────── */

  /**
   * 新建荷载工况（v4：按名字识别，**没有实体 id**）。
   *
   * 名字必须唯一：它是依赖图、组合与结果的键。样式引用按名字，必须存在且不重复，
   * 与校验器同口径——在编辑入口就拦下，用户不必等"运行分析"才看到问题。
   */
  addCase(definition: DocumentLoadCase): void {
    const name = definition.name
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new Error('荷载工况必须有非空名字：工况名是结果与依赖图的键，不能为空。')
    }
    if (this.getCase(name) !== undefined) {
      throw new Error(
        `荷载工况 ${JSON.stringify(name)} 已存在：v4 的工况按名字识别，名字必须唯一。` +
          '请换一个名字，或修改已有工况。',
      )
    }
    this.#assertPatternRefs(definition.loads, definition.type)

    this.#runCommand(
      defineCommand(`新建荷载工况 ${name}`, () => {
        const before = this.#v6
        this.#v6 = { ...before, loadCases: [...before.loadCases, definition] }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, loadCases: before.loadCases }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 整体替换一个荷载工况——可撤销；样式引用非法时显式失败。
   *
   * **不支持改名**：工况名是组合、续算链与结果的键，改名必须同时改所有引用
   * （本期没有"改引用"的原子命令）。要改名请新建 + 修正引用 + 删除旧工况，
   * 这样每一步都看得见改了什么。
   */
  updateCase(name: string, definition: DocumentLoadCase): void {
    const previous = this.getCase(name)
    if (!previous) throw new Error(`未知荷载工况: ${JSON.stringify(name)}`)
    if (definition.name !== name) {
      throw new Error(
        `不支持直接改工况名（${JSON.stringify(name)} → ${JSON.stringify(definition.name)}）：` +
          '工况名是组合 / 续算链 / 结果的键，改名必须同时改所有引用。' +
          '请新建一条工况、把引用改过去，再删除旧工况。',
      )
    }
    this.#assertPatternRefs(definition.loads, definition.type)

    this.#runCommand(
      defineCommand(`改荷载工况 ${name}`, () => {
        this.#v6 = { ...this.#v6, loadCases: replaceByName(this.#v6.loadCases, definition) }
        this.#invalidateResult()
        return () => {
          this.#v6 = {
            ...this.#v6,
            loadCases: replaceByName(this.#v6.loadCases, previous),
          }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 删除荷载工况——可撤销。
   *
   * **仍被组合 / 其它工况引用时拒绝删除**并列出这些引用：级联清理会让组合悄悄
   * 少一项分项、续算链悄悄失去初始状态，结果偏小或初始条件错误却没有提示。
   */
  removeCase(name: string): void {
    const loadCase = this.getCase(name)
    if (!loadCase) throw new Error(`未知荷载工况: ${JSON.stringify(name)}`)
    const combinations = this.#v6.loadCombinations.filter(
      (combination) => combination.factors[name] !== undefined,
    )
    const dependents = this.#v6.loadCases.filter((candidate) => {
      if (candidate.name === name) return false
      if (candidate.continuesFrom === name) return true
      const spec: unknown = candidate.spec
      if (!isRecord(spec)) return false
      return (
        spec['modalCase'] === name ||
        spec['referenceCase'] === name ||
        spec['fromCase'] === name
      )
    })
    if (combinations.length > 0 || dependents.length > 0) {
      const parts: string[] = []
      if (combinations.length > 0) {
        parts.push(
          `${combinations.length} 个荷载组合：` +
            combinations.map((combination) => JSON.stringify(combination.name)).join('、'),
        )
      }
      if (dependents.length > 0) {
        parts.push(
          `${dependents.length} 条工况：` +
            dependents.map((candidate) => JSON.stringify(candidate.name)).join('、'),
        )
      }
      throw new Error(
        `荷载工况 ${JSON.stringify(name)} 仍被 ${parts.join('；')} 引用。` +
          '请先把这些引用改到别的工况或删除该项，再删除这个工况。',
      )
    }
    const before = this.#v6.loadCases

    this.#runCommand(
      defineCommand(`删荷载工况 ${name}`, () => {
        this.#v6 = { ...this.#v6, loadCases: removeByName(this.#v6.loadCases, name) }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, loadCases: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /* ─────────────────────────── 荷载组合 CRUD ─────────────────────────── */

  /** 新建荷载组合（v4：按名字识别，没有实体 id）；工况引用与系数先校验再入栈。 */
  addCombination(definition: DocumentLoadCombination): void {
    const name = definition.name
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new Error('荷载组合必须有非空名字：组合名是结果的键。')
    }
    if (this.getCombination(name) !== undefined) {
      throw new Error(`荷载组合 ${JSON.stringify(name)} 已存在：组合按名字识别，名字必须唯一。`)
    }
    if (!(COMBINATION_KINDS as readonly string[]).includes(definition.kind)) {
      throw new Error(
        `荷载组合 ${JSON.stringify(name)} 的种类 ${describeValue(definition.kind)} 不被本程序识别；` +
          `可用值：${COMBINATION_KINDS.join(' / ')}。`,
      )
    }
    this.#assertCombinationCategory(definition)
    this.#assertCombinationFactors(definition.factors)

    this.#runCommand(
      defineCommand(`新建荷载组合 ${name}`, () => {
        const before = this.#v6
        this.#v6 = {
          ...before,
          loadCombinations: [...before.loadCombinations, definition],
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, loadCombinations: before.loadCombinations }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 批量新建荷载组合——**一条命令、一次撤销步**。
   *
   * 与逐条 {@link addCombination} 的区别不只是省循环：
   *
   *  - **先全量校验、再写入**：任何一条非法（名字空、`kind` 未知、分项为空、
   *    工况悬空、系数非有限/为零、批内重名、与文档已有组合重名）都
   *    **一条都不写**，`commands.size` 不变，错误一次列全；
   *  - **一次撤销全撤**：N 条组合共用一个撤销步。
   *
   * 为什么重名在这里是 error：荷载组合在 IR 与结果里按**名字**索引
   * （`LoadCombination.name`），两条同名组合会在结果里互相覆盖——文档层却看起来
   * 有两条。批量入口从第一天就收紧。
   *
   * 返回本次写入的组合名（与入参顺序一致），调用方可以直接拿去展示 / 定位。
   *
   * @throws 任意一条非法时抛出（消息列出全部问题）；此时文档与命令栈都没有变化。
   */
  addCombinations(
    definitions: readonly DocumentLoadCombination[],
  ): readonly string[] {
    if (!Array.isArray(definitions) || definitions.length === 0) {
      throw new Error(
        '批量新建荷载组合必须至少给出一条组合（definitions 不能是空数组）；' +
          '没有要建的东西就不该占用一个撤销步。',
      )
    }

    // ── 1. 全量校验：**先收集全部问题**，不在第一条就抛 ──────────────
    const problems: string[] = []
    const existingNames = new Set(
      this.#v6.loadCombinations.map((combination) => combination.name),
    )
    const batchNames = new Set<string>()

    for (const [index, definition] of definitions.entries()) {
      const position = `definitions[${index}]`
      if (!isRecord(definition)) {
        problems.push(`${position} 必须是荷载组合对象（实际 ${describeValue(definition)}）。`)
        continue
      }

      const name: unknown = definition['name']
      if (typeof name !== 'string' || name.trim().length === 0) {
        problems.push(`${position}.name 必须是非空字符串（实际 ${describeValue(name)}）。`)
      } else {
        if (existingNames.has(name)) {
          problems.push(
            `${position}.name=${JSON.stringify(name)} 与文档已有组合重名；` +
              '同名组合在结果里按名字索引，后写入的会静默覆盖前一条。',
          )
        }
        if (batchNames.has(name)) {
          problems.push(
            `${position}.name=${JSON.stringify(name)} 与本次的其它条目重名；` +
              '同一批里不允许两条同名组合。',
          )
        }
        batchNames.add(name)
      }

      const kind: unknown = definition['kind']
      if (typeof kind !== 'string' || !(COMBINATION_KINDS as readonly string[]).includes(kind)) {
        problems.push(
          `${position}.kind=${describeValue(kind)} 不被本程序识别；` +
            `可用值：${COMBINATION_KINDS.join(' / ')}。`,
        )
      }

      const category: unknown = definition['category']
      if (category !== undefined && !isCombinationCategory(category)) {
        problems.push(
          `${position}.category=${describeValue(category)} 不被本程序识别；` +
            `可用值：${COMBINATION_CATEGORIES.join(' / ')}（不声明类别请省略该字段）。`,
        )
      }

      problems.push(...this.#combinationFactorProblems(definition.factors, position))
    }

    if (problems.length > 0) {
      throw new Error(
        `批量新建荷载组合被拒绝（${problems.length} 项问题，一条都没有写入）：\n` +
          problems.map((problem) => `- ${problem}`).join('\n') +
          '\n请修正上述定义后重试；文档与撤销栈都没有变化。',
      )
    }

    // ── 2. 一次命令写入：撤销整批回滚 ──────────────────────────────
    this.#runCommand(
      defineCommand(`批量新建 ${definitions.length} 条荷载组合`, () => {
        const before = this.#v6
        this.#v6 = {
          ...before,
          loadCombinations: [...before.loadCombinations, ...definitions],
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, loadCombinations: before.loadCombinations }
          this.#invalidateResult()
        }
      }),
    )
    return definitions.map((definition) => definition.name)
  }

  /**
   * 规范类别（P3 新增，**可选**）的入口守卫。
   *
   * 为什么在 store 拦而不是只靠端点：自动组合生成器与脚本也直接调 `addCombination`，
   * 两套标准迟早给出不同答案（AGENTS.md §3）。为什么允许缺省：缺省 = 未分类，
   * 生成器不该替用户猜一个规范类别（见 `DocumentLoadCombination.category` 的注释）。
   */
  #assertCombinationCategory(definition: DocumentLoadCombination): void {
    const category = definition.category
    if (category === undefined) return
    if (!isCombinationCategory(category)) {
      throw new Error(
        `荷载组合 ${JSON.stringify(definition.name)} 的规范类别 ${describeValue(category)} 不被本程序识别；` +
          `可用值：${COMBINATION_CATEGORIES.join(' / ')}。` +
          '不声明类别请省略该字段（= 未分类），不要写空字符串。',
      )
    }
  }

  /** 组合分项的问题清单（批量入口用；单条入口仍走 `#assertCombinationFactors`）。 */
  #combinationFactorProblems(factors: unknown, position: string): readonly string[] {
    if (!isRecord(factors)) {
      return [
        `${position}.factors 必须是"工况名 → 系数"的对象（实际 ${describeValue(factors)}）；` +
          '空组合会在结果里静默消失。',
      ]
    }
    const entries = Object.entries(factors)
    if (entries.length === 0) {
      return [`${position}.factors 必须至少有一个分项；空组合会在结果里静默消失。`]
    }
    const problems: string[] = []
    for (const [caseName, coefficient] of entries) {
      const factorPosition = `${position}.factors[${JSON.stringify(caseName)}]`
      if (this.getCase(caseName) === undefined) {
        problems.push(
          `${factorPosition} 引用了不存在的荷载工况；请先创建该工况，或改引用到已有工况。`,
        )
      }
      if (typeof coefficient !== 'number' || !Number.isFinite(coefficient)) {
        problems.push(
          `${factorPosition} 必须是有限数值（实际 ${describeValue(coefficient)}）；` +
            'NaN 会让整条组合结果失效。',
        )
      } else if (coefficient === 0) {
        problems.push(
          `${factorPosition}=0 等于不参与组合，会在结果里静默消失；` +
            '不参与的工况应当从 factors 里删掉。',
        )
      }
    }
    return problems
  }

  /** 整体替换一个荷载组合——可撤销；工况引用非法时显式失败。 */
  updateCombination(name: string, definition: DocumentLoadCombination): void {
    const previous = this.getCombination(name)
    if (!previous) throw new Error(`未知荷载组合: ${JSON.stringify(name)}`)
    if (!(COMBINATION_KINDS as readonly string[]).includes(definition.kind)) {
      throw new Error(
        `荷载组合 ${JSON.stringify(definition.name)} 的种类 ${describeValue(definition.kind)} 不被本程序识别；` +
          `可用值：${COMBINATION_KINDS.join(' / ')}。`,
      )
    }
    this.#assertCombinationCategory(definition)
    const duplicate = this.getCombination(definition.name)
    if (duplicate !== undefined && definition.name !== name) {
      throw new Error(
        `荷载组合名 ${JSON.stringify(definition.name)} 已被占用：组合按名字识别，名字必须唯一。`,
      )
    }
    this.#assertCombinationFactors(definition.factors)

    this.#runCommand(
      defineCommand(`改荷载组合 ${name}`, () => {
        this.#v6 = {
          ...this.#v6,
          loadCombinations: this.#v6.loadCombinations.map((candidate) =>
            candidate.name === name ? definition : candidate,
          ),
        }
        this.#invalidateResult()
        return () => {
          // 撤销必须按**改写后的名字**定位（允许改名的整体替换）：
          // 按旧名字找会找不到，撤销后旧组合仍然缺席。
          this.#v6 = {
            ...this.#v6,
            loadCombinations: this.#v6.loadCombinations.map((candidate) =>
              candidate.name === definition.name ? previous : candidate,
            ),
          }
          this.#invalidateResult()
        }
      }),
    )
  }

  /** 删除荷载组合——可撤销；没有别的实体引用组合，因此无删除守卫。 */
  removeCombination(name: string): void {
    const combination = this.getCombination(name)
    if (!combination) throw new Error(`未知荷载组合: ${JSON.stringify(name)}`)
    const before = this.#v6.loadCombinations

    this.#runCommand(
      defineCommand(`删荷载组合 ${name}`, () => {
        this.#v6 = {
          ...this.#v6,
          loadCombinations: removeByName(this.#v6.loadCombinations, name),
        }
        this.#invalidateResult()
        return () => {
          this.#v6 = { ...this.#v6, loadCombinations: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 派生分析模型。
   *
   * 派生是**纯计算**：不改文档状态，随时可重新生成。
   * 成功后**重建依赖图**（先清旧边再建新边）：这样"构造时派生失败 → 修好引用 →
   * 重新派生"也能恢复 `member → element → result` 的失效链，而不是永久零边。
   *
   * **editable 打开且文档仍有 error 时显式失败**：带 error 的文档派生出的结果
   * 是按错误输入算的，比"算不出来"危险得多。修好文档后重新 `open`，或换一份
   * 文档；不要绕过这里去读 `derived`（那时它是 undefined）。
   */
  derive(): DerivationResult {
    if (this.#analysisBlocked) throw this.#analysisBlockedError()
    // Phase 3：派生**直接消费内部 v7 文档**（joints 一等实体），不再先
    // `snapshot()` 投影成 v6 再派生——那条路会丢掉 `interiorJoints`，也会把
    // "分析结点编号 == joint id"退化成按坐标容差重新发号。
    // 对外的 IR 形状不变（`DerivationResult`），v7 额外的映射表按子类型可读。
    //
    // `skipValidation`：仓库的写入 / 打开路径已经校验过文档，逐次全量校验会让
    // 每次编辑多付一份 O(M)。而且 v6 迁移出的 v7 在极少数**派生仍然支持**的
    // 语义上会被 v7 校验器判成 error（例如两端同坐标的 Link：v6 明确允许并给
    // `link-self-connection` warning，v7 的 `member-joint-duplicate` 更严），
    // 在派生入口再拦一次会把既有合法模型挡在门外。派生自身的能力检查不受影响。
    const result = deriveAnalysisModelV7(this.#doc, this.rules, { skipValidation: true })
    derivationCallTotal += 1
    this.#derived = result
    this.#rebuildGraph(result)
    return result
  }

  /**
   * **只读派生**：直接用内部 v7 文档算一份 IR，但不写仓库状态。
   *
   * 与 {@link derive} 的区别只有"写不写"：
   *  - 不写 `#derived`（`derived` 仍是上一次 {@link derive} 的结果）；
   *  - 不重建纵向依赖图；
   *  - 不换 revision、不发事件、**不触碰 v6 视图缓存**
   *    （所以既不做 `toV6View` 投影，也不把投影结果留下来）。
   *
   * 为什么需要它：只读读路径（`workbench.derivation()` → `/api/state`、
   * `/api/struct/state`、框架应力、设计插件）只需要一份 IR，不需要"提交一次
   * 派生"。Phase 3 起仓库内部就是 v7，`deriveAnalysisModelV7` 可以直接消费
   * `#doc`；再走 `snapshot()` + v6 `deriveAnalysisModel` 会先做一次整份 v6
   * 投影（10 万构件实测约 0.35 s），然后按坐标容差重新给分析结点发号——
   * 既慢，也丢掉"分析结点编号 == joint id"这个不变量。
   *
   * `skipValidation` 的理由与 {@link derive} 相同：写入 / 打开路径已经校验过
   * 文档，逐次全量校验会让高频读路径多付一份 O(M)。
   *
   * @param rules 派生规则；缺省用仓库自己的 `rules`。
   * @throws 文档处于分析禁令下（与 {@link derive} 同一判据），或派生能力检查失败。
   */
  deriveReadOnly(rules: DerivationRules = this.rules): DerivationResultV7 {
    if (this.#analysisBlocked) throw this.#analysisBlockedError()
    return deriveAnalysisModelV7(this.#doc, rules, { skipValidation: true })
  }

  /** 上次派生的结果（未派生过则为 undefined）。**不进入文档快照。** */
  get derived(): DerivationResult | undefined {
    return this.#derived
  }

  /** 标记构件失效。 */
  invalidateMember(id: number): void {
    this.graph.invalidate(NODES.member(id))
  }

  /**
   * 受影响的量（拓扑序，依赖在前）。
   *
   * 改一根梁的截面 → `['member:5', 'element:3', 'result']`。
   */
  affected(): readonly string[] {
    return this.graph.affected()
  }

  /** 清除失效标记（重算完成后调用）。 */
  clearInvalidation(): void {
    this.graph.clearInvalidation()
  }

  /** 撤销最近一次操作。 */
  undo(): boolean {
    if (this.#batch !== undefined) {
      throw new Error(
        '事务进行中不能撤销：事务里的子命令还没有合成撤销步，此时撤销会翻动事务外的历史。' +
          '请等事务结束后再撤销。',
      )
    }
    if (!this.commands.undo()) return false
    // 撤销改的是"当前文档"，也是新版本：缓存不能把撤销前的 IR 继续当成答案。
    this.#revision = nextRevision()
    return true
  }

  /** 重做最近一次被撤销的操作。 */
  redo(): boolean {
    if (this.#batch !== undefined) {
      throw new Error(
        '事务进行中不能重做：重做会把事务外的一条历史重新执行到当前文档上。' +
          '请等事务结束后再重做。',
      )
    }
    if (!this.commands.redo()) return false
    this.#revision = nextRevision()
    return true
  }

  /** 用新构件替换同 id 构件（保持数组顺序，便于快照 diff）。 */
  #replaceMember(member: StructMember): void {
    this.#v6 = { ...this.#v6, members: replaceById(this.#v6.members, member) }
  }

  /** 引用了某截面的构件全部失效。 */
  #invalidateSectionUsers(category: SectionCategory, sectionId: number): void {
    for (const member of this.#v6.members) {
      if (member.sectionId !== sectionId) continue
      if (sectionCategoryOfMemberKind(member.kind) !== category) continue
      this.invalidateMember(member.id)
    }
  }

  /** 引用了某材料的构件全部失效。 */
  #invalidateMaterialUsers(materialId: number): void {
    for (const member of this.#v6.members) {
      if (member.materialId === materialId) this.invalidateMember(member.id)
    }
  }

  /**
   * 荷载层的编辑一律让**结果**失效。
   *
   * 分析对工况/样式/组合的依赖不经过 `member → element` 那条链（它们不是构件），
   * 所以不能靠 `invalidateMember` 传递到这里；显式标记结果失效，
   * 比"漏标一次、结果过期却仍显示有效"安全。
   */
  #invalidateResult(): void {
    this.graph.invalidate(NODES.result)
  }

  /**
   * 构件增删改之后同步依赖图，并标脏受影响的量。
   *
   * 优先立即重建：`derive()` 成功就拿到了当前文档真实的 `member → element` 映射，
   * 之后的失效链才可信。文档当前**不可派生**（例如缺材料、板墙类构件）时不能让
   * 派生错误冒到编辑入口——编辑本身可能是为了修好它（先加构件再补材料）；
   * 此时清空旧边并显式标脏结果：旧边里的 `element` id 可能已经指向别的构件，
   * 留着比没有更危险。下一次成功 `derive()` 总是先清边再建边，会恢复正确的图。
   */
  #refreshAfterMemberEdit(changedIds: readonly number[]): void {
    try {
      this.derive()
    } catch {
      this.#clearGraphEdges()
    }
    // 增删构件改变了单元集合本身，结果必须重算。被删掉的构件已不在图里，
    // 不能再为它登记失效（否则 affected() 会指向一个不存在的构件）。
    this.#invalidateResult()
    for (const id of changedIds) {
      if (this.get(id) === undefined) continue
      this.invalidateMember(id)
    }
  }

  /** 解除全部已登记的依赖边（节点保留，`DependencyGraph` 没有 clear-edges）。 */
  #clearGraphEdges(): void {
    for (const [id, dependency] of this.#graphEdges) {
      this.graph.undepend(id, dependency)
    }
    this.#graphEdges = []
  }

  /**
   * 把一次构件编辑（整体替换或补丁）算成**校验通过的完整定义**。
   *
   * 单条 {@link updateMember} 与批量 {@link updateMemberPatches} 共用这一条路径：
   * 合并规则（{@link applyMemberPatch}）、规范化（`segments: 1` 删除）与入口守卫
   * （{@link #assertMemberDefinition}）都只在这里写一份，否则"批量少校验一种引用"
   * 这类分叉迟早会出现——而它恰好会写出能存盘、不能派生的文档。
   *
   * @throws 输入不是对象、合并后几何/引用非法时抛出（消息是单条编辑原有的文案）。
   */
  #prepareMemberDefinition(
    previous: StructMember,
    definitionOrPatch: Omit<DocumentMember, 'id'> | MemberDefinitionPatch,
    mode: 'replace' | 'patch',
  ): Omit<DocumentMember, 'id'> {
    if (!isRecord(definitionOrPatch)) {
      throw new Error(
        `构件更新${mode === 'patch' ? '补丁' : '定义'}必须是对象（实际 ` +
          `${describeValue(definitionOrPatch)}）；请传入 { … } 形式的字段集合。`,
      )
    }
    const definition: Omit<DocumentMember, 'id'> = normalizeMemberDefinition(
      mode === 'patch'
        ? applyMemberPatch(previous, definitionOrPatch as MemberDefinitionPatch)
        : (definitionOrPatch as Omit<DocumentMember, 'id'>),
    )
    this.#assertMemberDefinition(definition)
    return definition
  }

  /**
   * 构件定义的入口守卫：与校验器同口径，只拦**会让文档不可重开或不可派生**的问题。
   *
   *  - 几何：`points` 至少 2 个控制点、每点 3 个有限数值、首末端点不重合
   *    （用契约包的 `nodeKey`，与派生/校验共用同一容差）；
   *  - 引用：给出 `sectionId` / `materialId` 时必须指向已存在的定义。
   *
   * `kind` 不在这里裁决：校验器对未知种类只报 warning，而"板/墙暂不支持"是派生
   * 规则的限制，`derive()` 会给出一条明确的错误，编辑入口不替派生规则做决定。
   * `materialId` 缺省也放行（校验器按是否启用自重给 warning/error），派生会显式报错。
   */
  #assertMemberDefinition(definition: Omit<DocumentMember, 'id'>): void {
    if (!isRecord(definition)) {
      throw new Error(
        `构件定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { kind, points, … } 形式的构件定义。',
      )
    }
    const rawPoints: unknown = definition.points
    if (!Array.isArray(rawPoints)) {
      throw new Error(
        `构件几何 points 必须是控制点数组（实际 ${describeValue(rawPoints)}）；` +
          '每点形如 [x, y, z]（米），请修正后再新建或修改构件。',
      )
    }
    if (rawPoints.length < 2) {
      throw new Error(
        `构件至少需要 2 个控制点，实际 ${rawPoints.length} 个：` +
          '一个控制点无法形成单元，派生会失败。请补上另一个端点。',
      )
    }
    const badIndex = rawPoints.findIndex((point) => !isPoint3(point))
    if (badIndex >= 0) {
      throw new Error(
        `构件的第 ${badIndex + 1} 个控制点必须是 3 个有限数值（米），` +
          `实际 ${describeValue(rawPoints[badIndex])}；` +
          'NaN / Infinity / 缺分量的坐标会污染整张刚度矩阵，请修正控制点。',
      )
    }
    const firstPoint = definition.points[0]
    const lastPoint = definition.points[definition.points.length - 1]
    if (
      firstPoint !== undefined &&
      lastPoint !== undefined &&
      sameNodePoint(firstPoint, lastPoint, NODE_SNAP_TOLERANCE)
    ) {
      throw new Error(
        `构件的两个端点 ${formatPoint(firstPoint)} 与 ${formatPoint(lastPoint)} ` +
          `在结点合并容差（${NODE_SNAP_TOLERANCE} m）内重合：派生会得到零长度单元。` +
          '请修正控制点，让首末端点落在不同位置。',
      )
    }
    if (definition.sectionId !== undefined) {
      // 新增/修改构件的引用守卫按 `kind` 选集合（ADR-0045）：
      // 把面截面 id 赋给框架构件在编辑入口就失败，不留下"能存、求解才炸"的文档。
      const category = sectionCategoryOfMemberKind(definition.kind)
      if (category === undefined) {
        throw new Error(
          `构件（${describeValue(definition.kind)}）不引用截面：` +
            'solid 的刚度只由材料与顶点几何决定，请删除 sectionId。',
        )
      }
      if (this.sectionById(category, definition.sectionId) === undefined) {
        const other =
          category === 'frame'
            ? this.getSurfaceSection(definition.sectionId)
            : this.getFrameSection(definition.sectionId)
        throw new Error(
          `构件不能引用${other === undefined ? '不存在的' : '另一类别的'}` +
            `${category === 'frame' ? '框架' : '面'}截面 ${definition.sectionId}：` +
            (other === undefined
              ? '请先创建该截面定义，或改引用到已有截面（批量改截面正是引用化的目的）。'
              : `${category === 'frame' ? '框架构件只能引用框架截面' : '面构件只能引用面截面'}，` +
                '请新建一条对应类别的截面并改指向它。'),
        )
      }
    }
    if (
      definition.materialId !== undefined &&
      this.getMaterial(definition.materialId) === undefined
    ) {
      throw new Error(
        `构件不能引用不存在的材料 ${definition.materialId}：请先创建该材料定义，或改引用到已有材料。`,
      )
    }
  }

  /**
   * 支座定义的入口守卫：预设、掩码一致性、锚点、弹簧/沉降形状、结点唯一性。
   *
   * 同一物理结点只允许一个支座（`support-target-duplicate` 同口径）：派生后它们
   * 约束同一个结点，静默取其一会让支座反力莫名偏小。这里**不提供**逃生口——
   * 有意的多支座需要先扩展文档契约（合并成一个预设或引入组合支座）。
   *
   * @param excludeId 修改支座时排除自身，否则"原地改预设"会被自己判成冲突。
   */
  #assertSupportDefinition(definition: Omit<Support, 'id'>, excludeId?: number): void {
    if (!isRecord(definition)) {
      throw new Error(
        `支座定义必须是对象（实际 ${describeValue(definition)}）；` +
          "请传入 { target: { kind: 'member-end', member, end }, preset, … } 形式的支座定义。",
      )
    }
    const target: unknown = definition.target
    if (!isRecord(target)) {
      throw new Error(
        `支座缺少 target（或不是对象，实际 ${describeValue(target)}）；` +
          "请补上 { kind: 'member-end', member, end }——支座锚在构件端点上（ADR-0017 §七）。",
      )
    }
    if (target['kind'] !== 'member-end') {
      throw new Error(
        `支座的锚定目标种类 ${describeValue(target['kind'])} 不受支持：` +
          '当前契约只支持 member-end（构件端点）。joint 锚定需要先把结点提升为文档层实体，' +
          '属于契约的 major 演进（ADR-0017 §七）。',
      )
    }
    const end: unknown = target['end']
    if (end !== 'i' && end !== 'j') {
      throw new Error(
        `支座的构件端部 end=${describeValue(end)} 不被识别；` +
          `可用值：${MEMBER_ENDS.join(' / ')}（i = 第一个控制点，j = 最后一个控制点）。`,
      )
    }
    const memberId: unknown = target['member']
    if (typeof memberId !== 'number' || !Number.isInteger(memberId) || memberId <= 0) {
      throw new Error(
        `支座的构件引用 ${describeValue(memberId)} 不是正整数 id；` +
          '请改成已有构件的编号（支座必须锚在构件端点上）。',
      )
    }
    const member = this.get(memberId)
    if (member === undefined) {
      throw new Error(
        `支座锚定在不存在的构件 ${memberId} 的 ${end} 端：支座必须锚在构件端点上` +
          '（ADR-0017 §七），请先创建该构件或修正引用。',
      )
    }
    const point = endpointPointOf(member, end)
    if (point === undefined) {
      throw new Error(
        `构件 ${memberId} 没有可用的 ${end} 端控制点，无法锚定支座；` +
          '请先修正该构件的几何（至少 2 个有限数值控制点）。',
      )
    }

    this.#assertSupportMechanics(definition)

    this.#assertNoSupportNodeConflict(
      nodeKey(point, NODE_SNAP_TOLERANCE),
      point,
      { member: memberId, end },
      excludeId,
    )
  }

  /**
   * 支座**力学语义**的入口守卫（预设 / 固定掩码 / 弹簧 / 沉降 / 局部轴）。
   *
   * 为什么抽出来：v6 支座锚构件端点（`Support.target`），v7 锚结点 id
   * （`SupportV7.joint`）——**只有锚点不同**，力学判据必须同一份。两处各写一遍
   * 迟早出现"v6 存得进去、v7 存不进去"或反过来的分裂结论。
   *
   * 与校验器 `support-*` 系列同一口径；调用方负责锚点（构件端点 / joint 是否存在）。
   */
  #assertSupportMechanics(definition: {
    readonly preset: unknown
    readonly fixed?: number | undefined
    readonly springs?: SixDof | undefined
    readonly settlement?: SixDof | undefined
    readonly axes?: SupportAxes | undefined
  }): void {
    const preset: unknown = definition.preset
    if (!isSupportPreset(preset)) {
      throw new Error(
        `支座的预设 ${describeValue(preset)} 不被识别；` +
          `可用值：${SUPPORT_PRESETS.join(' / ')}。请改正该值。`,
      )
    }

    const customPreset = preset === 'custom'
    const fixed = definition.fixed
    if (fixed !== undefined) {
      if (!Number.isInteger(fixed) || fixed < 0 || fixed > 0b111111) {
        throw new Error(
          `支座的固定掩码 fixed=${String(fixed)} 超出 6 位范围（0–63）：` +
            '6 个自由度之外没有位可固定，越界掩码会被当作别的自由度解释。',
        )
      }
      if (!customPreset) {
        const expected = supportPresetFixed(preset)
        if (fixed !== expected) {
          throw new Error(
            `支座的预设是 ${preset}，按唯一映射应为 ${expected}` +
              `（0b${(expected ?? 0).toString(2).padStart(6, '0')}），实际 fixed=${fixed}` +
              `（0b${fixed.toString(2).padStart(6, '0')}）：两套真相会让派生结果取决于读哪一边。` +
              '请改正掩码，或改预设。',
          )
        }
      }
    } else if (customPreset) {
      throw new Error(
        '支座的预设是自定义（custom），但没有给出 fixed 掩码：' +
          '自定义没有预设默认映射，必须显式写出 6 个自由度里哪些被固定（0–63 整数）。' +
          '只加弹簧请写 fixed: 0 并给非零弹簧；只固定部分自由度请按 ' +
          '[uX,uY,uZ,rX,rY,rZ] 位序给掩码（例如只固定 uX 与 rZ = 33）。',
      )
    }

    const springs = definition.springs
    if (springs === undefined) {
      if (preset === 'spring') {
        throw new Error(
          '弹性支座（preset: spring）必须给出弹簧刚度 springs：' +
            'spring 不固定任何自由度，缺刚度等于一个什么都不约束的空支座（模型可能奇异）。' +
            '请补 6 个分量（N/m、N·m/rad），或改用固定类预设。',
        )
      }
    } else if (!isSixVector(springs)) {
      throw new Error(
        `支座的弹簧刚度必须是 6 个有限数值（N/m、N·m/rad），实际 ${describeValue(springs)}；` +
          '长度或类型不对会污染刚度矩阵。',
      )
    } else if (springs.some((value) => value < 0)) {
      throw new Error(
        `支座的弹簧刚度 ${describeValue(springs)} 含负值：` +
          '负刚度会让结构自激失稳，刚度分量必须 ≥ 0。',
      )
    }

    const settlement = definition.settlement
    if (settlement !== undefined && !isSixVector(settlement)) {
      throw new Error(
        `支座的沉降必须是 6 个有限数值（m、rad），实际 ${describeValue(settlement)}；` +
          '非法值会变成无法解释的强制位移。',
      )
    }

    // `custom` 的空组合：固定掩码 0、没有正弹簧、没有非零沉降 = 什么都不约束。
    // 与校验器 `support-custom-empty` 同口径，在**写入前**就拒绝，而不是"存得进去、
    // 打开时报警"或等到求解才发现模型奇异。
    if (customPreset && fixed === 0) {
      const positiveSpring =
        springs !== undefined && isSixVector(springs) && springs.some((value) => value > 0)
      const constrainingSettlement =
        settlement !== undefined &&
        isSixVector(settlement) &&
        settlement.some((value) => value !== 0)
      if (!positiveSpring && !constrainingSettlement) {
        throw new Error(
          '支座的预设是自定义（custom），但 fixed=0 且没有正弹簧 / 非零沉降：' +
            '不约束任何自由度，等于一个空支座（求解时会被当成没有约束，模型可能奇异）。' +
            '请至少勾选一个自由度（fixed > 0），或给出至少一个正弹簧刚度 / 非零沉降。',
        )
      }
    }

    // 同一自由度既被固定掩码（或非零沉降）约束、又挂了弹簧 → 物理矛盾。
    // 与校验器 `support-springs-conflict`、派生同口径：内核会报 INVALID_MODEL，
    // 必须在写入前说清是哪几个自由度，而不是把"文档写错"表现成"软件算不了"。
    // 有效固定掩码：显式 fixed 优先，否则按预设解析（custom 没有默认）。
    const effectiveFixed = fixed ?? (customPreset ? undefined : supportPresetFixed(preset))
    if (
      springs !== undefined &&
      isSixVector(springs) &&
      (effectiveFixed !== undefined || (settlement !== undefined && isSixVector(settlement)))
    ) {
      const conflicts: string[] = []
      for (let dof = 0; dof < 6; dof++) {
        const stiffness = springs[dof] ?? 0
        if (stiffness === 0) continue
        const byMask = effectiveFixed !== undefined && ((effectiveFixed >> dof) & 1) === 1
        const bySettlement =
          settlement !== undefined && isSixVector(settlement) && (settlement[dof] ?? 0) !== 0
        if (!byMask && !bySettlement) continue
        const sources: string[] = []
        if (byMask) sources.push('固定掩码')
        if (bySettlement) sources.push('沉降')
        conflicts.push(`自由度 ${dof}（被${sources.join(' + ')}约束，弹簧 k=${String(stiffness)}）`)
      }
      if (conflicts.length > 0) {
        throw new Error(
          `支座在${conflicts.join('、')}上既约束又加弹簧：` +
            '被强制的自由度再挂弹簧在物理上矛盾（内核会报 INVALID_MODEL），请二选一。' +
            '同一结点的不同自由度可以分别固定 / 加弹簧，例如 pinned + 转动弹簧（半刚性支座）是允许的。',
        )
      }
    }

    // 局部坐标轴（ADR-0027）：与校验器的 `support-axes-*` 用**同一份**判定
    // （`isSupportAxesShape` + `supportAxesResiduals` + `SUPPORT_AXES_TOLERANCE`）。
    // 入口守卫只管"写进文档后能不能通过校验"，几何判定不在这里另写一套——
    // 两层容差不同会造成"存得进去、打不开"或反过来。
    const axes = definition.axes
    if (axes !== undefined) {
      if (!isSupportAxesShape(axes)) {
        throw new Error(
          `支座的局部坐标轴 axes 必须是 { x, y, z } 三个长度为 3 的有限数值向量` +
            `（局部 x/y/z 轴在全局中的方向余弦），实际 ${describeValue(axes)}；` +
            '形状不对无法确定约束方向，请补齐三个分量或删掉 axes（缺省 = 全局轴）。',
        )
      }
      const residuals = supportAxesResiduals(axes)
      const axisNames = ['x', 'y', 'z'] as const
      const nonUnit = axisNames
        .map((name, index) => ({ name, norm: residuals.norms[index] ?? Number.NaN }))
        .filter((row) => Math.abs(row.norm - 1) > SUPPORT_AXES_TOLERANCE)
      if (nonUnit.length > 0) {
        throw new Error(
          `支座的局部轴基不是单位基：` +
            nonUnit
              .map(
                (row) =>
                  `${row.name} 行长度 ${String(row.norm)}（判据 |‖r‖−1| > ${SUPPORT_AXES_TOLERANCE}）`,
              )
              .join('、') +
            '。方向余弦必须归一化：未归一化的轴会按长度比例放大 / 缩小约束，结果量值已偏。',
        )
      }
      const pairNames = ['x·y', 'y·z', 'z·x'] as const
      const nonOrthogonal = pairNames
        .map((pair, index) => ({ pair, dot: residuals.dots[index] ?? Number.NaN }))
        .filter((row) => Math.abs(row.dot) > SUPPORT_AXES_TOLERANCE)
      if (nonOrthogonal.length > 0) {
        throw new Error(
          `支座的局部轴基不是正交基：` +
            nonOrthogonal
              .map(
                (row) =>
                  `${row.pair} = ${String(row.dot)}（判据 |dot| > ${SUPPORT_AXES_TOLERANCE}）`,
              )
              .join('、') +
            '。局部轴必须两两垂直，否则三个局部自由度会互相耦合。',
        )
      }
      if (residuals.determinant <= SUPPORT_AXES_TOLERANCE) {
        throw new Error(
          `支座的局部轴基不是右手基：det = ${String(residuals.determinant)}` +
            `（判据 det ≤ ${SUPPORT_AXES_TOLERANCE}；右手单位基为 +1，左手为 −1）。` +
            '请交换 y / z 两行，或把某一行取反后重新核对正交性。',
        )
      }
    }
  }

  /**
   * 同一物理结点上不允许出现第二个支座（与校验器 `support-target-duplicate` 同口径）。
   *
   * 结点用契约包的 `nodeKey` 归一：逐轴量化与欧氏距离在边界上不等价，
   * 自己再写一份判断迟早会出现"校验说同一结点、派生却合并成两个"的分裂结论。
   * 已存在的畸形支座（缺 target / 悬空构件）跳过：它们的错误由校验器报告，
   * 这里不重复制造噪音。
   */
  #assertNoSupportNodeConflict(
    key: string,
    point: Point3,
    candidate: { readonly member: number; readonly end: MemberEnd },
    excludeId: number | undefined,
  ): void {
    const conflicts: string[] = []
    for (const support of this.#v6.supports) {
      if (support.id === excludeId) continue
      const anchor = this.#supportAnchor(support)
      if (anchor === undefined || anchor.key !== key) continue
      conflicts.push(`支座 ${support.id}（构件 ${anchor.member} 的 ${anchor.end} 端）`)
    }
    if (conflicts.length === 0) return
    throw new Error(
      `结点 ${formatPoint(point)} 上已有支座：${conflicts.join('、')}；` +
        `不能再在构件 ${candidate.member} 的 ${candidate.end} 端加支座。` +
        '同一结点上的多个支座会约束同一个结点，必须报冲突而不是静默取其一' +
        '（ADR-0017 §七）。请删除多余支座，或把它们的预设合并成一个。',
    )
  }

  /** 支座锚点的结点键；畸形支座返回 undefined（只用于冲突检测，不负责报错）。 */
  #supportAnchor(
    support: Support,
  ): { readonly key: string; readonly member: number; readonly end: MemberEnd } | undefined {
    const target: unknown = support.target
    if (!isRecord(target) || target['kind'] !== 'member-end') return undefined
    const end: unknown = target['end']
    if (end !== 'i' && end !== 'j') return undefined
    const memberId: unknown = target['member']
    if (typeof memberId !== 'number' || !Number.isInteger(memberId) || memberId <= 0) {
      return undefined
    }
    const member = this.get(memberId)
    if (member === undefined) return undefined
    const point = endpointPointOf(member, end)
    if (point === undefined) return undefined
    return { key: nodeKey(point, NODE_SNAP_TOLERANCE), member: memberId, end }
  }

  /**
   * Link 定义的入口守卫：坐标形状、6 个刚度（有限 / 非负 / 不全零）。
   *
   * 与校验器的 `checkLinks`、派生的 `assertDocumentLink` 是同一套判定，只是
   * 出口不同（这里抛出、校验器报问题清单、派生抛异常）。**一次列全**全部问题
   * 而不是遇到第一条就返回：新建对话框要一次把红框打在 6 个刚度输入上，
   * 用户改一轮就能成功。
   *
   * 两个端点的坐标**不要求互不重合**：同结点自连接合法（内核接受，刚度贡献为
   * 零），派生会给 `link-self-connection` warning。这里只校验"能不能派生"。
   *
   * @throws 定义不是对象、坐标/刚度形状不对、刚度为负/非有限/全零、名称非法时。
   */
  /**
   * 刚性连接定义的入口守卫（形状层）。
   *
   * 与文档校验 `checkRigidLinks` 同一套判据（掩码范围、自连接），但**不查**端点
   * 是否落在构件上——原因见 {@link addRigidLink} 的说明。
   */
  #assertRigidLinkDefinition(
    definition: unknown,
  ): asserts definition is Omit<DocumentRigidLink, 'id'> {
    if (!isRecord(definition)) {
      throw new Error(
        `刚性连接定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { positions: [[x,y,z],[x,y,z]], dofs? } 形式的定义' +
          '（dofs 是 1–63 的六位掩码：bit0 = uX … bit5 = θZ）。',
      )
    }
    const problems: string[] = []

    const name: unknown = definition['name']
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) {
      problems.push(
        `name=${describeValue(name)} 必须是非空字符串（或省略）：空名称会让模型树里出现一条无法指认的连接。`,
      )
    }

    const positions: unknown = definition['positions']
    let ends: readonly [Point3, Point3] | undefined
    if (!Array.isArray(positions) || positions.length !== 2) {
      problems.push(
        `positions 必须是**两个**坐标 [p1, p2]（米），实际 ${describeValue(positions)}；` +
          '刚性连接用坐标对表达两端（文档层结点是派生产物，没有可引用的结点 id）。',
      )
    } else {
      for (const [index, point] of positions.entries()) {
        if (isPoint3(point)) continue
        problems.push(
          `positions[${index}]=${describeValue(point)} 不是 3 个有限数（米）：` +
            'NaN / Infinity 会让结点合并键失真。',
        )
      }
      const first = positions[0]
      const second = positions[1]
      if (isPoint3(first) && isPoint3(second)) ends = [first, second]
    }

    if (Object.hasOwn(definition, 'dofs') && definition['dofs'] !== undefined) {
      const rawDofs: unknown = definition['dofs']
      if (rigidLinkDofList(rawDofs) === undefined) {
        problems.push(
          `dofs=${describeValue(rawDofs)} 非法：必须是 1–63 的整数（六位掩码，bit0 = uX … bit5 = θZ，至少一位、无越界位）。`,
        )
      }
    }

    if (ends !== undefined && nodeKey(ends[0], NODE_SNAP_TOLERANCE) === nodeKey(ends[1], NODE_SNAP_TOLERANCE)) {
      problems.push(
        '两个坐标落在同一个结点上（结点容差内）：自连接 u = u 恒成立，对结果没有任何作用。' +
          '共用结点本来就是刚接，不需要再写一条刚性连接；要给"错开的两个结点"做刚接，' +
          '请让间距大于结点容差（例如 1 mm）。',
      )
    }

    if (problems.length > 0) {
      throw new Error(
        `刚性连接定义被拒绝（${problems.length} 项问题）：\n` +
          problems.map((problem) => `- ${problem}`).join('\n') +
          '\n请修正后重试；文档与撤销栈都没有变化。',
      )
    }
  }

  #assertLinkDefinition(definition: unknown): asserts definition is Omit<DocumentLink, 'id'> {
    if (!isRecord(definition)) {
      throw new Error(
        `Link 定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { positions: [[x,y,z],[x,y,z]], stiffness: [k1..k6] } 形式的定义' +
          '（刚度单位：k1..k3 N/m、k4..k6 N·m/rad，全局坐标）。',
      )
    }
    const problems: string[] = []

    const name: unknown = definition['name']
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) {
      problems.push(
        `name=${describeValue(name)} 必须是非空字符串（或省略）：名称只用于显示与溯源，` +
          '空字符串会让模型树里出现一条无法指认的连接。',
      )
    }

    const positions: unknown = definition['positions']
    if (!Array.isArray(positions) || positions.length !== 2) {
      problems.push(
        `positions 必须是**两个**坐标 [p1, p2]（米），实际 ${describeValue(positions)}；` +
          'Link 用坐标对表达两个端点（文档层结点是派生产物，没有可引用的结点 id）。',
      )
    } else {
      for (const [index, point] of positions.entries()) {
        if (isPoint3(point)) continue
        problems.push(
          `positions[${index}]=${describeValue(point)} 不是 3 个有限数（米）：` +
            'NaN / Infinity 会让结点合并键失真，多个坏坐标会并成同一个结点。',
        )
      }
    }

    const stiffness: unknown = definition['stiffness']
    if (!Array.isArray(stiffness) || stiffness.length !== 6) {
      problems.push(
        `stiffness 必须恰好是 6 个数（k1..k3 平动 N/m、k4..k6 转动 N·m/rad；0 = 该分量不连接），` +
          `实际 ${describeValue(stiffness)}。`,
      )
    } else {
      for (const [index, value] of stiffness.entries()) {
        const label = `k${index + 1}`
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          problems.push(
            `刚度 ${label}=${describeValue(value)} 不是有限数：NaN / Infinity 会让整体刚度矩阵` +
              '变成 NaN 或无穷；请改成有限非负数（0 = 该分量不连接）。',
          )
        } else if (value < 0) {
          problems.push(
            `刚度 ${label} 不能为负（实际 ${value}）：负刚度会让结构自激失稳` +
              `（${index < 3 ? '平动' : '转动'}方向"越推越走"），6 个分量必须 ≥ 0。`,
          )
        }
      }
      const numeric = stiffness.every((value) => typeof value === 'number')
      if (numeric && stiffness.every((value) => value === 0)) {
        problems.push(
          '六个刚度全为 0 等于没连：0 表示该分量**不连接**（不是无穷大刚度），' +
            '六个都 0 的 Link 对刚度矩阵没有任何贡献，还会让相关自由度报 MATRIX_SINGULAR。' +
            '请至少给一个非零刚度，或不要新建这条连接。',
        )
      }
    }

    if (problems.length > 0) {
      throw new Error(
        `Link 定义被拒绝（${problems.length} 项问题）：\n` +
          problems.map((problem) => `- ${problem}`).join('\n') +
          '\n请修正后重试；文档与撤销栈都没有变化。',
      )
    }
  }

  /**
   * 取一个荷载样式；不存在时给出可操作错误。
   *
   * 荷载条目没有独立集合，必须挂在样式上；样式号拼错时**不能**悄悄新建一个
   * 或落到第一条——用户以为施加到了"风载"，实际进了别的样式，结果偏大偏小
   * 都看不出来。
   */
  #requirePattern(id: number): LoadPattern {
    const pattern = this.getPattern(id)
    if (pattern === undefined) {
      throw new Error(
        `荷载样式 #${String(id)} 不存在：请先在右栏「分析」段新建样式，` +
          '或把荷载施加到已有样式的编号上。',
      )
    }
    return pattern
  }

  /**
   * 读样式持有的荷载数组。
   *
   * 文档可能来自 `editable` 打开的坏文件（`loads` 缺失 / 不是数组）。这种输入
   * 在类型上是非法的、在运行时却真实存在：直接展开会抛原生 TypeError，
   * 用户看不到"哪个样式的哪个字段坏了"。
   */
  #loadsOf(pattern: LoadPattern): readonly Load[] {
    const loads: unknown = pattern.loads
    if (!Array.isArray(loads)) {
      throw new Error(
        `荷载样式 ${pattern.name}（id ${pattern.id}）的 loads 不是数组（实际 ${describeValue(loads)}）；` +
          '请先在文档层把它改成数组（空数组表示该样式还没有荷载），再编辑荷载。',
      )
    }
    return loads as readonly Load[]
  }

  /** 下标必须是 `[0, loads.length)` 的整数；越界消息带上该样式的条数。 */
  #requireLoadIndex(patternId: number, loads: readonly unknown[], loadIndex: number): number {
    if (!Number.isInteger(loadIndex) || loadIndex < 0 || loadIndex >= loads.length) {
      throw new Error(
        `荷载下标 ${String(loadIndex)} 越界（该样式有 ${loads.length} 条）：` +
          `样式 #${String(patternId)} 的荷载下标从 0 开始，最大 ${String(loads.length - 1)}。` +
          '删除后后面的条目会前移，请重新取一次下标再编辑。',
      )
    }
    return loadIndex
  }

  /**
   * 一条荷载条目的入口守卫：目标存在、种类可识别、每个数值分量有限。
   *
   * 与校验器同口径，但只拦**让编辑产生一个坏文档**的那几类 error：
   *  - 目标构件不存在 → 派生会把它静默丢掉，用户看到"施加成功"却毫无作用；
   *  - 数值是 NaN / Infinity → 整条工况的结果变成 NaN，报错点离输入很远；
   *  - 六个分量全零（结点荷载） / 温差与梯度全零（温度荷载） → 这条荷载
   *    "存在但不产生作用"，属于必须当场告诉用户的状态。
   *
   * 消息指出**具体分量**（`components.fz` / `q` / `dtGradient`），错误入口才能
   * 把红框打在对应的输入框上。
   */
  #assertLoadEntry(load: unknown): void {
    if (!isRecord(load)) {
      throw new Error(
        `荷载条目必须是对象（实际 ${describeValue(load)}）：` +
          '请求体应形如 {"kind":"line","member":1,"direction":"local-z","q":-10000}。',
      )
    }
    const kind = load['kind']
    if (kind === 'nodal') {
      this.#assertLoadMember(load['member'], '结点荷载')
      const end = load['end']
      if (end !== 'i' && end !== 'j') {
        throw new Error(
          `结点荷载的端部 end=${describeValue(end)} 必须是 i 或 j：` +
            '结点荷载锚在构件端点，' +
            '其它取值无法定位到任何结点。',
        )
      }
      const direction = load['direction']
      if (direction !== undefined) {
        if (direction !== 'gravity') {
          throw new Error(
            `结点荷载的方向 direction=${describeValue(direction)} 不被支持；` +
              '结点荷载只接受 gravity（力向量 = q × (0,0,-1)，q > 0 向下）。' +
              '要显式给三个分量请用 components（fx / fy / fz / mx / my / mz）。',
          )
        }
        if (load['components'] !== undefined) {
          throw new Error(
            '结点荷载同时给了 components 与 direction: gravity：两种形式互斥，' +
              '同时存在时无法判定以哪个为准。请只保留一种。',
          )
        }
        const q = load['q']
        if (typeof q !== 'number' || !Number.isFinite(q)) {
          throw new Error(
            `重力结点荷载的集度 q=${formatLoadValue(q)} 不是有限数值（N）；` +
              'q > 0 向下。NaN / Infinity 会一路流进求解。',
          )
        }
        if (q === 0) {
          throw new Error(
            '重力结点荷载的集度 q 是 0：这条荷载不产生任何作用，' +
              '却会以"已施加"的身份留在模型里。请给出非零集度，或删除这条荷载。',
          )
        }
        return
      }
      if (load['q'] !== undefined) {
        throw new Error(
          `结点荷载给了 q=${formatLoadValue(load['q'])} 但没有 direction：` +
            'q 只在 direction: gravity 时有意义（q > 0 向下）。' +
            '请改用 components，或同时写 direction: gravity 与 q。',
        )
      }
      const components = load['components']
      if (!isRecord(components)) {
        throw new Error(
          `结点荷载缺少 components（实际 ${describeValue(components)}）：` +
            '至少要给一个非零分量（fx / fy / fz / mx / my / mz）。',
        )
      }
      let hasNonZero = false
      for (const key of NODAL_COMPONENT_KEYS) {
        const value = components[key]
        if (value === undefined) continue
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new Error(
            `结点荷载分量 components.${key}=${formatLoadValue(value)} 不是有限数值；` +
              'NaN / Infinity 会污染整条工况的结果。请改成有限数值，或删掉该分量。',
          )
        }
        if (value !== 0) hasNonZero = true
      }
      if (!hasNonZero) {
        throw new Error(
          '结点荷载的六个分量全为零：这条荷载不产生任何作用，' +
            '却会以"已施加"的身份留在模型里。请给出非零分量，或删除这条荷载。',
        )
      }
      return
    }

    if (kind === 'line' || kind === 'surface') {
      const label = kind === 'line' ? '线荷载' : '面荷载'
      this.#assertLoadMember(load['member'], label)
      const direction = load['direction']
      if (!(LOAD_DIRECTIONS as readonly unknown[]).includes(direction)) {
        throw new Error(
          `${label}的方向 direction=${describeValue(direction)} 不被本程序识别；` +
            `可用值：${LOAD_DIRECTIONS.join(' / ')}。`,
        )
      }
      const q = load['q']
      if (typeof q !== 'number' || !Number.isFinite(q)) {
        throw new Error(
          `${label}的集度 q=${formatLoadValue(q)} 不是有限数值；` +
            'NaN / Infinity 会一路流进求解。请改成有限数值（N/m 或 N/m²，按方向正负号）。',
        )
      }
      // 线荷载的两端集度：q = i 端，q2 = j 端（缺省 = 均布）。面荷载没有 q2。
      if (kind === 'line') {
        const q2 = load['q2']
        if (q2 !== undefined && (typeof q2 !== 'number' || !Number.isFinite(q2))) {
          throw new Error(
            `线荷载的 j 端集度 q2=${formatLoadValue(q2)} 不是有限数值；` +
              'NaN / Infinity 会一路流进求解。均布请省略 q2（缺省 = 与 q 相同），' +
              '三角形 / 梯形请给出有限的两端集度。',
          )
        }
        if (q2 !== undefined && q === 0 && q2 === 0) {
          throw new Error(
            '线荷载两端集度 q 与 q2 都是 0：这条荷载不产生任何作用，' +
              '却会以"已施加"的身份进入模型。请给出非零集度，或删除这条荷载。',
          )
        }
      }
      return
    }

    if (kind === 'strain') {
      // 两种形态共用 kind：frame 标量 eps0 / 面内三分量 eps（二选一）。
      const hasEps0 = load['eps0'] !== undefined
      const hasEps = load['eps'] !== undefined
      if (hasEps0 && hasEps) {
        throw new Error(
          '应变荷载同时给了 eps0 与 eps：两种形态互斥（eps0 = 杆系标量、' +
            'eps = 面内三分量），同时存在时无法判断该施加哪一种。请只保留一种。',
        )
      }
      if (!hasEps0 && !hasEps) {
        throw new Error(
          '应变荷载既没有 eps0 也没有 eps：梁 / 柱请给 eps0（无量纲标量），' +
            '壳 / 板 / 膜请给 eps = [εx, εy, γxy]（无量纲，壳单元局部轴）。',
        )
      }
      if (hasEps) {
        const member = this.#assertLoadMember(load['member'], '应变荷载')
        if (member.kind !== 'surface') {
          throw new Error(
            `面应变荷载（eps）只能施加在面构件（surface）上，构件 #${String(member.id)} 是${member.kind}；` +
              '面内初始应变作用在壳 / 膜的膜自由度上，梁 / 柱请改用标量 eps0。',
          )
        }
        const behavior = surfaceBehaviorOf(member)
        if (behavior === 'plate') {
          throw new Error(
            `面应变荷载的目标构件 #${String(member.id)} 是纯弯板（surface.behavior = plate）：` +
              '纯弯板没有膜自由度，内核 setElementInitialStrain2D 显式拒绝。' +
              '请把该面的刚度行为改成 shell / membrane，或改选别的面。',
          )
        }
        if (behavior === 'none') {
          throw new Error(
            `面应变荷载的目标构件 #${String(member.id)} 是只导荷面（surface.behavior = none）：` +
              '它不派生单元，面内初始应变没有承载它的单元。请改成 shell / membrane。',
          )
        }
        const eps = load['eps']
        if (!Array.isArray(eps) || eps.length !== 3) {
          throw new Error(
            `面应变荷载的 eps=${formatLoadValue(eps)} 必须是 3 个分量 [εx, εy, γxy]` +
              '（无量纲，壳单元局部轴）。',
          )
        }
        let hasNonZero = false
        for (const [index, value] of eps.entries()) {
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            throw new Error(
              `面应变荷载 eps 第 ${index + 1} 个分量=${formatLoadValue(value)} 不是有限数值；` +
                'NaN / Infinity 会让整条工况结果变成 NaN。',
            )
          }
          if (value !== 0) hasNonZero = true
        }
        if (!hasNonZero) {
          throw new Error(
            '面应变荷载 eps 三个分量全是 0：这条荷载不产生任何约束应变，' +
              '却会以"已施加"的身份进入模型。请给出非零分量，或删除这条荷载。',
          )
        }
        return
      }
      const member = this.#assertLoadMember(load['member'], '应变荷载')
      if (member.kind !== 'frame') {
        throw new Error(
          `应变荷载的标量 eps0 只能施加在框架构件（frame）上，构件 #${String(member.id)} 是${member.kind}；` +
            '内核只对线性 frame3d 实现 setElementInitialStrain（均匀初始应变）；' +
            '壳 / 板 / 膜的初始应变要用三分量 eps（setElementInitialStrain2D）。',
        )
      }
      const eps0 = load['eps0']
      if (typeof eps0 !== 'number' || !Number.isFinite(eps0)) {
        throw new Error(
          `应变荷载的初始应变 eps0=${formatLoadValue(eps0)} 必须是有限数值（无量纲）；` +
            'NaN / Infinity 会让整条工况结果变成 NaN。',
        )
      }
      if (eps0 === 0) {
        throw new Error(
          '应变荷载的初始应变 eps0 是 0：这条荷载不产生任何约束应变，' +
            '却会以"已施加"的身份进入模型。请给出非零应变（负值 = 预张），或删除这条荷载。',
        )
      }
      return
    }

    if (kind === 'temperature') {
      this.#assertLoadMember(load['member'], '温度荷载')
      const dtUniform = load['dtUniform']
      if (typeof dtUniform !== 'number' || !Number.isFinite(dtUniform)) {
        throw new Error(
          `温度荷载的均匀升温 dtUniform=${formatLoadValue(dtUniform)} 必须是有限数值（K）；` +
            'NaN / Infinity 会让整条工况结果变成 NaN。',
        )
      }
      const dtGradient = load['dtGradient']
      if (
        dtGradient !== undefined &&
        (typeof dtGradient !== 'number' || !Number.isFinite(dtGradient))
      ) {
        throw new Error(
          `温度荷载的温度梯度 dtGradient=${formatLoadValue(dtGradient)} 必须是有限数值（K）；` +
            '梯度为 NaN / Infinity 会让自由曲率与热弯矩失去意义。',
        )
      }
      if (dtUniform === 0 && (dtGradient === undefined || dtGradient === 0)) {
        throw new Error(
          '温度荷载的 dtUniform 与 dtGradient 都是 0：这条荷载不产生任何约束应变，' +
            '却会以"施加了温度"的身份进入模型。请给出非零升温或梯度，或删除这条荷载。',
        )
      }
      const alpha = load['alpha']
      if (alpha !== undefined && (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha <= 0)) {
        throw new Error(
          `温度荷载的线膨胀系数 alpha=${formatLoadValue(alpha)} 必须是正的有限数（1/K）；` +
            'α ≤ 0 表示温度不产生应变或反向应变，物理上不成立。留空则取构件材料的 alphaT。',
        )
      }
      return
    }

    if (kind === 'displacement') {
      const member = this.#assertLoadMember(load['member'], '强制节点位移')
      if (member.kind !== 'frame') {
        throw new Error(
          `强制节点位移只能施加在框架构件（frame）的端点上，构件 #${String(member.id)} 是${member.kind}；` +
            '壳 / 体块的角点自由度与 frame 的全局平动 / 转动语义不同，' +
            '混用会得到"看着在约束、方向却错了"的结果。请改选一根梁 / 柱。',
        )
      }
      const end = load['end']
      if (end !== 'i' && end !== 'j') {
        throw new Error(
          `强制节点位移的端部 end=${describeValue(end)} 必须是 i 或 j：` +
            '位移锚在构件端点上，其它取值无法定位到任何结点。',
        )
      }
      const components = load['components']
      if (!isRecord(components)) {
        throw new Error(
          `强制节点位移缺少 components（实际 ${describeValue(components)}）：` +
            '至少要给一个非零分量（ux / uy / uz / rx / ry / rz）。',
        )
      }
      let hasNonZero = false
      for (const key of DISPLACEMENT_COMPONENT_KEYS) {
        const value = components[key]
        if (value === undefined) continue
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new Error(
            `强制节点位移分量 components.${key}=${formatLoadValue(value)} 不是有限数值；` +
              'NaN / Infinity 会让整条工况的位移结果变成 NaN。请改成有限数值，或删掉该分量。',
          )
        }
        if (value !== 0) hasNonZero = true
      }
      if (!hasNonZero) {
        throw new Error(
          '强制节点位移的六个分量全为零：这条荷载不产生任何作用，' +
            '却会以"已施加"的身份留在模型里。请给出至少一个非零位移，或删除这条荷载。',
        )
      }
      return
    }

    throw new Error(
      `荷载种类 kind=${describeValue(kind)} 不被本程序识别；` +
        '可用值：nodal（集中力）/ line（线荷载）/ surface（面荷载）/ temperature（温度荷载）/ ' +
        'strain（应变荷载）/ displacement（强制节点位移）。' +
        '荷载**样式**的种类（dead / wind …）不写在荷载条目上。',
    )
  }

  /** 荷载的构件引用：正整数且构件存在；返回构件供调用方做进一步能力检查。 */
  #assertLoadMember(memberId: unknown, owner: string): StructMember {
    if (typeof memberId !== 'number' || !Number.isInteger(memberId) || memberId <= 0) {
      throw new Error(
        `${owner}的构件引用 member=${describeValue(memberId)} 不是正整数；` +
          '请改成已有构件的编号（模型树里能看到构件号）。',
      )
    }
    const member = this.get(memberId)
    if (member === undefined) {
      throw new Error(
        `构件 #${String(memberId)} 不存在：${owner}必须施加在已有构件上，` +
          '请从模型树里选一根构件，或先创建该构件。',
      )
    }
    return member
  }

  /**
   * 样式定义的入口守卫：与校验器同口径，在编辑入口就拦下非法定义。
   *
   * `name` 必须非空、`selfWeightMultiplier` 缺省或有限且 ≥ 0。`kind` 未知**不拦**：
   * 校验器对它只报 warning（不影响派生），新版本写入的枚举不该让编辑失败。
   * 放在这里是为了让用户在下一次 `from()` 之前就看到问题，与 `addCase` 一致。
   */
  #assertPatternDefinition(definition: Omit<LoadPattern, 'id'>): void {
    const name = definition.name
    if (typeof name !== 'string' || name.length === 0) {
      throw new Error(
        `荷载样式缺少名字（name 必须是非空字符串，实际 ${String(name)}）：` +
          '名字用于在工况引用与报告里指认样式，请补一个可区分的名字。',
      )
    }
    const multiplier = definition.selfWeightMultiplier
    if (multiplier !== undefined && (!Number.isFinite(multiplier) || multiplier < 0)) {
      throw new Error(
        `荷载样式 ${name} 的自重系数 selfWeightMultiplier=${String(multiplier)} ` +
          '必须是有限且 ≥ 0 的数值：负值会让自重反向，NaN / Infinity 会让整条工况失去意义。' +
          '不施加自重请删除该字段或置 0。',
      )
    }
  }

  /**
   * 工况的样式引用（v4：按**样式名**）：非空、存在、系数有限且非零、不重复。
   *
   * 模态 / 屈曲 / 反应谱工况可以没有荷载样式（它们不施加静力荷载），
   * 所以"非空"只对线性 / 非线性静力与时程工况强制——与校验器 `case-loads-empty`
   * 同口径；那些"分析参数类"工况传 `undefined`。
   */
  #assertPatternRefs(
    refs: readonly { readonly pattern: string; readonly factor?: number }[] | undefined,
    type?: string,
  ): void {
    // 荷载工况（线性 / 非线性静力）必须有荷载；模态 / 屈曲 / 反应谱 / 施工阶段
    // 可以没有静态荷载（它们不靠静态样式施加外力）。
    const requiresLoads =
      type === undefined || type === 'linear-static' || type === 'nonlinear-static'
    if (refs === undefined || refs.length === 0) {
      if (requiresLoads) {
        throw new Error(
          '荷载工况必须至少引用一个荷载样式（loads 不能为空）：' +
            '空工况算出来是零，却会以"已求解"的身份出现在结果里。',
        )
      }
      return
    }
    if (!Array.isArray(refs)) {
      throw new Error('荷载工况的 loads 必须是数组（每项 { pattern: 样式名, factor?: 系数 }）。')
    }
    const seen = new Set<string>()
    for (const ref of refs) {
      if (typeof ref.pattern !== 'string' || ref.pattern.trim().length === 0) {
        throw new Error(
          `样式引用 pattern=${String(ref.pattern)} 必须是荷载样式名；v4 按名字引用，不能用样式 id。`,
        )
      }
      if (this.#v6.patterns.every((pattern) => pattern.name !== ref.pattern)) {
        const available = this.#v6.patterns.map((pattern) => JSON.stringify(pattern.name))
        throw new Error(
          `工况不能引用不存在的荷载样式 ${JSON.stringify(ref.pattern)}：` +
            (available.length > 0
              ? `现有样式：${available.join('、')}。`
              : '文档里还没有任何荷载样式，请先创建。'),
        )
      }
      const factor = ref.factor ?? 1
      if (!Number.isFinite(factor)) {
        throw new Error(
          `样式 ${JSON.stringify(ref.pattern)} 的参与系数 ${String(ref.factor)} 不是有限数值；` +
            'NaN / Infinity 会污染整条工况。',
        )
      }
      if (factor === 0) {
        throw new Error(
          `样式 ${JSON.stringify(ref.pattern)} 的参与系数是 0：系数 0 等于不引用该样式，` +
            '它会在结果里静默消失。要排除该样式请删除这条引用。',
        )
      }
      if (seen.has(ref.pattern)) {
        throw new Error(
          `工况重复引用样式 ${JSON.stringify(ref.pattern)}：同一批荷载会被静默相加，` +
            '请合并成一条引用（系数相加）或删掉多余的一条。',
        )
      }
      seen.add(ref.pattern)
    }
  }

  /** 组合的工况系数（v4：工况名 → 系数）：非空、工况存在、系数有限且非零。 */
  #assertCombinationFactors(factors: unknown): void {
    if (!isRecord(factors)) {
      throw new Error(
        '荷载组合的 factors 必须是"工况名 → 系数"的对象；' +
          '空组合在求解时不会产出结果、会从结果里静默消失。',
      )
    }
    const entries = Object.entries(factors)
    if (entries.length === 0) {
      throw new Error(
        '荷载组合必须至少有一个工况分项（factors 不能为空）：' +
          '空组合在求解时不会产出结果、会从结果里静默消失。',
      )
    }
    for (const [caseName, coefficient] of entries) {
      if (this.getCase(caseName) === undefined) {
        throw new Error(
          `荷载组合引用了不存在的荷载工况 ${JSON.stringify(caseName)}：` +
            '请先创建该工况，或改引用到已有工况。',
        )
      }
      if (typeof coefficient !== 'number' || !Number.isFinite(coefficient)) {
        throw new Error(
          `荷载组合对工况 ${JSON.stringify(caseName)} 的系数 ${String(coefficient)} 不是有限数值；` +
            'NaN 会让整条组合结果失效。',
        )
      }
      if (coefficient === 0) {
        throw new Error(
          `荷载组合对工况 ${JSON.stringify(caseName)} 的系数是 0：等于不参与组合，` +
            '会在结果里静默消失。不参与的工况应当从 factors 里删掉。',
        )
      }
    }
  }

  /** 父分组必须已存在（`undefined` 表示根分组）。 */
  #assertParentExists(parentId: number | undefined): void {
    if (parentId === undefined) return
    if (this.getGroup(parentId) === undefined) {
      throw new Error(
        `父分组 ${parentId} 不存在：请先创建父分组，或改用根分组（不设 parentId）。`,
      )
    }
  }

  /** 把 `id` 的父分组改为 `parentId` 后不得成环。 */
  #assertNoCycle(id: number, parentId: number | undefined): void {
    let current = parentId
    const seen = new Set<number>()
    while (current !== undefined) {
      if (current === id) {
        throw new Error(
          `把分组 ${id} 的父分组设为 ${parentId} 会形成环（沿父链又回到自己）；` +
            '分组层级必须是一棵树，请改到其它父分组。',
        )
      }
      if (seen.has(current)) return // 文档里已有环：校验器会报，编辑不再叠一层噪音
      seen.add(current)
      current = this.getGroup(current)?.parentId
    }
  }

  /** 重建依赖图的边（构件 → 单元 → 结果）；先解除上一轮登记的边。 */
  #rebuildGraph(derived: DerivationResult): void {
    const previous = this.#graphEdges
    this.#clearGraphEdges()

    const liveMembers = new Set<string>()
    const liveElements = new Set<string>()
    for (const [memberId, elementIds] of derived.memberToElements) {
      const memberNode = NODES.member(memberId)
      liveMembers.add(memberNode)
      // 变截面构件派生多段：每段都是独立单元，依赖边逐段登记，
      // 构件失效时整根构件的所有分段结果都必须一起失效。
      for (const elementId of elementIds) {
        const elementNode = NODES.element(elementId)
        liveElements.add(elementNode)
        this.graph.dependOn(elementNode, memberNode)
        this.graph.dependOn(NODES.result, elementNode)
        this.#graphEdges.push([elementNode, memberNode], [NODES.result, elementNode])
      }
    }

    // 构件与单元编号会随增删整体挪位：上一轮登记过、这一轮不再存在的节点必须移走，
    // 否则它们残留的失效标记会让 `affected()` 指向已经不存在的构件/单元。
    // 只按 `NODES` 的命名约定清理构件/单元节点：`result` 是全局唯一的，不能误删。
    for (const [id, dependency] of previous) {
      for (const node of [id, dependency]) {
        if (node.startsWith('member:')) {
          if (!liveMembers.has(node)) this.graph.remove(node)
        } else if (node.startsWith('element:')) {
          if (!liveElements.has(node)) this.graph.remove(node)
        }
      }
    }
  }

  /**
   * editable 打开时登记"打开时发现的 error"，并撤掉构造函数留下的分析态。
   *
   * 构造函数**总会**尝试派生一次（新建路径靠它让依赖图立刻可用），而 `open`
   * 直到构造完才知道这份文档有哪些 error，所以只能事后清理：派生缓存置空、
   * 依赖图的边与节点全部移除。否则一条"只能编辑"的仓库仍带着看似可用的派生
   * 结果与失效链，调用方只要绕过 `derive()` 读 `derived` 就会拿到脏数据。
   *
   * 清理后依赖图是空图，与"构造时派生失败"是同一状态。之后每次编辑
   * （`#refreshAfterMemberEdit` 会再尝试派生）都被 `#analysisBlocked` 挡下，
   * 图保持为空；编辑 API 本身照常工作——这正是本次要的"能修"。
   */
  #enterAnalysisBlocked(errors: readonly DocumentIssue[]): void {
    this.#analysisBlocked = true
    this.#blockedIssues = errors
    this.#derived = undefined
    for (const [id, dependency] of this.#graphEdges) {
      this.graph.remove(id)
      this.graph.remove(dependency)
    }
    this.#graphEdges = []
  }

  /** `analysisBlocked` 时 `derive()` 的拒绝消息：列出全部 error 的 code + message。 */
  #analysisBlockedError(): Error {
    const errors = this.#blockedIssues
    return new Error(
      `analysis-blocked: 这份文档目前只能编辑；修好后再分析` +
        `（打开时发现 ${errors.length} 项 error）：\n` +
        errors.map((issue) => `- ${issue.code}: ${issue.message}`).join('\n'),
    )
  }

  /**
   * 发号前检查 `nextId` 高水位。
   *
   * 文档里的 `nextId` 若不大于现有最大 id，`allocateEntityId` 会发出已被占用的编号，
   * 新实体会**不可达**（按 id 查找先命中旧实体）。这里显式拒绝，并告诉用户改到多少。
   *
   * `from()` 已由校验器挡住这种文档；构造函数（新建路径）仍可能被显式传入坏水位，
   * 所以每次 `add*` 都再查一次。
   */
  #assertNextIdFresh(): void {
    const max = maxEntityId(this.#v6)
    const nextId = this.#v6.nextId
    if (!Number.isInteger(nextId) || nextId <= max) {
      throw new Error(
        `文档的 id 计数器 nextId=${String(nextId)} 不大于现有最大实体 id ${max}；` +
          `据此分配会发出已占用的编号，新实体会不可达。请把 nextId 提到 ${max + 1} 以上` +
          '（删除实体时不要回退这个计数器）。',
      )
    }
  }
}
