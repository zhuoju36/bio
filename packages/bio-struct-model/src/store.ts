import { CommandStack, DependencyGraph } from '@building-in-one/bio-core'
import { defineCommand } from '@building-in-one/bio-core'
import type { CommandEntry } from '@building-in-one/bio-core'
import {
  COMBINATION_CATEGORIES,
  COMBINATION_KINDS,
  COMBINATION_RESPONSE_SPECTRUM_RULES,
  CONVENTIONS,
  FORMAT_VERSION,
  isCombinationCategory,
  isCombinationResponseSpectrumRule,
  documentResponseSpectrumCaseDirections,
  responseSpectrumRuleIssues,
  NODE_SNAP_TOLERANCE,
  SUPPORT_PRESETS,
  supportPresetFixed,
  allocateEntityId,
  isGroupMembership,
  isMemberJointCountValid,
  inspectSurface,
  isMemberKindV7,
  isCableKind,
  LOAD_DIRECTIONS,
  DISPLACEMENT_COMPONENT_KEYS,
  LOCAL_AXES_TOLERANCE,
  isLocalAxesShape,
  localAxesResiduals,
  massSourceDefinitionIssues,
  jointMassIssues,
  memberJointCountsOf,
  migrateDocumentToCurrent,
  nodeKey,
  responseSpectrumDefinitionIssues,
  responseSpectrumReferenceNames,
  rigidLinkDofList,
  surfaceBehaviorOf,
  timeFunctionWaveformIssues,
  axesOf,
  nextAxisIdOf,
  validateAxes,
  validateDocumentForOpen,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisConfig,
  AxisIssue,
  DocumentIssue,
  DocumentRegistries,
  DocumentLoadCase,
  DocumentLoadCombination,
  DocumentMemberV8,
  DocumentRigidLinkV7,
  DocumentTimeSeriesLoad,
  Group,
  GroupV7,
  Joint,
  Load,
  LoadPatternV7,
  LoadV7,
  MassSourceDef,
  MemberEnd,
  MemberTaperV8,
  Point3,
  ProjectDocumentV8,
  ResponseSpectrumDef,
  FrameSection,
  CableSection,
  SixDof,
  SolidSection,
  StructAxis,
  StructMaterial,
  SupportPreset,
  JointSupport,
  LinkPropertyDef,
  LocalAxes,
  SurfaceSection,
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

import { DEFAULT_RULES, deriveAnalysisModelV8 } from './derive.ts'
import type { DerivationResult, DerivationRules } from './derive.ts'
import { parseEntityIdList } from './entity-ids.ts'
import { isProjectDocument } from './model.ts'
import type { StructMember, StructModel } from './model.ts'
import { describeValue, normalizeDocumentV8 } from './document-build.ts'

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
 * `addAxis` 的输入（ADR-0070 M0）：id 由仓库从水位线分配，调用方只给内容。
 *
 * `curve` 直接复用 `StructAxis['curve']`（即 `@building-in-one/bio-geo` 的
 * `GeoCurveShape`）——结构侧不另立曲线类型，写入前用同一份 `validateAxes`
 * 校验（与打开文档同一判据）。
 */
export interface AxisDefinition {
  /** 仅显示与溯源；缺省不写该字段。 */
  readonly name?: string
  readonly curve: StructAxis['curve']
  /** 缺省 `true`；只影响显示。 */
  readonly visible?: boolean
}

/**
 * `updateAxis` 的补丁：只改给出的字段。
 *
 * 三个字段都可缺省；全缺省不是"什么都不做"而是输入错误——那种调用不该占用
 * 一个撤销步。
 */
export interface AxisPatch {
  readonly name?: string
  readonly curve?: StructAxis['curve']
  readonly visible?: boolean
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
 * joint 的**联动策略**（设计文档 §8.2）。
 *
 * - `auto`（缺省）：按"引用该 joint 的对象是否**全部**在选中集里"自动决定——
 *   全部在 → 整块刚性移动；只有部分在 → 只改选中对象的引用（拆开共享 joint）；
 *   joint 被显式选中 → 它上面的所有引用一起动；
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
 * 展开单位是 **joint 集合**：构件 → 它引用的全部 joint（端点 + 内部连接点）、
 * 连接 → 两端 joint、`jointIds` → 直接给定的结点、`points` / `jointKeys` →
 * 按坐标（1e-6 m 容差）匹配到的 joint。`all: true` 表示整个模型。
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
  /**
   * 显式选中的 **joint id**（v7 一等实体）。
   *
   * 与 `memberIds` / `linkIds` 并列：按 id 选中节点时**不经过坐标换算**，
   * 因此拆开后的同坐标结点（`splitJoint` 的结果）也能被精确选中。显式选中
   * 一个 joint = 它上面的**全部引用**一起移动（与 `points` 的坐标簇语义一致）。
   *
   * 编辑端点（HTTP / 客户端）优先发 `jointIds`；`points` / `jointKeys` 保留给
   * 只持有坐标的旧调用方（按 1e-6 m 容差解析成 joint 集合）。
   */
  readonly jointIds?: readonly number[]
  /** 显式选中的节点坐标（米；按 `nodeKey` 容差匹配到 joint 的坐标）。 */
  readonly points?: readonly Point3[]
  /**
   * 显式选中的结点坐标键（`nodeKey` 的结果，形如 `"0,0,4000000"`）。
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
 * 计数口径以 **v7 的 joint 身份**为准（joint id 稳定、拆开后的同坐标结点
 * 是两个身份）：
 *
 *  - `joints`：坐标真的变了的 **joint 数**（整体移动改它的坐标；拆开时源 joint
 *    留给未选中引用、选中引用拿新 joint，仍只计 1）；
 *  - `members`：几何真的变了的**结构构件**数（不含 Link）；
 *  - `points`：坐标真的变了的**构件端点 joint 引用**数（内部连接点不算 points）；
 *  - `links` / `rigidLinks`：有端点被改写的 **Link 构件** / 刚性连接**条数**；
 *  - `isolatedNodes`：被移动的、**没有任何构件引用**的 joint 数；
 *  - `groupRefs`：跟随移动的 `Group.jointIds` 引用条目数（跨全部组求和）；
 *  - `splitNodes`：被**拆开**的 joint 数（未选中引用保留原 joint id，选中引用
 *    拿新 joint id）；
 *  - `mergedNodes`：变换后与某个**仍然存活**的 joint 坐标重合、按 1e-6 m 容差
 *    合并到它的 joint 数（写入的是那个已有 joint 的精确坐标）。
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
 * `pivot` 省略 = 选中对象（实际参与变换的 joint）**包围盒中心**——这是数值面板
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
  /** 旋转中心（米）；省略 = 参与变换的 joint 包围盒中心。 */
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
  /** 坐标形状的 v8 构件（几何用 points / corners / vertices，落成 joints 后写入）。 */
  readonly definition: Omit<StructMember, 'id'>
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
  readonly [K in keyof Omit<StructMember, 'id'>]?: Omit<StructMember, 'id'>[K] | undefined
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

/** 顶层集合字段（F1 的最小可开性检查与 `maxEntityId` 共用）。 */
const DOCUMENT_COLLECTIONS = [
  'members',
  'frameSections',
  'surfaceSections',
  'materials',
  'groups',
  'patterns',
  'loadCases',
  'loadCombinations',
] as const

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

/**
 * 面荷载导荷目标 / 分布的合法枚举（ADR-0077）。
 *
 * 只用于写入守卫；真正的几何分配在派生层。工作台端点与 AI 工具都走
 * `assertLoadV7`，所以这里必须和文档校验 / 派生层用同一组取值，
 * 否则会出现"界面上能存、求解前才失败"的两套标准。
 */
const SURFACE_TRANSFER_TARGETS = ['shell', 'frames', 'joints'] as const
const SURFACE_TRANSFER_DISTRIBUTIONS = ['one-way', 'two-way', 'auto'] as const

/**
 * 结点荷载 / 强制节点位移上**不允许**出现的位置键（ADR-0057 §1）。
 *
 * 节点荷载锚的是结点，没有"构件上哪一点"的概念。这五个键是 v6 形状
 * （`member` + `end`）与工作台早期的表达留下的，v7 一律显式拒绝——静默忽略
 * 会让用户以为荷载作用在端部某处，或者以为它被完整保留了。
 *
 * `position` 是预留的"任意位置"形态（`LoadAnchorV7` 已随 ADR-0057 删除），
 * 列出来是为了让外部 JSON 里的旧字段也被同一句错误挡住。
 */
const NODE_LOAD_POSITION_KEYS = ['member', 'end', 'at', 't', 'position'] as const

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

/** "某构件被谁引用"的只读清单（拒绝删除的提示与界面确认框共用）。 */
export interface MemberReferenceReport {
  readonly memberId: number
  readonly patternLoads: readonly MemberPatternLoadReference[]
  readonly timeSeriesLoads: readonly MemberTimeSeriesLoadReference[]
  /** 两类引用之和（拒绝消息里的"仍被 N 处引用"）。 */
  readonly total: number
}

/** 往某个 id 的桶里追加一条引用（首次出现时建桶）。 */
function pushToBucket<T>(buckets: Map<number, T[]>, id: number, value: T): void {
  const bucket = buckets.get(id)
  if (bucket === undefined) buckets.set(id, [value])
  else bucket.push(value)
}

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

/**
 * 一次遍历 v7 文档，把"引用某构件"的条目按构件 id 分桶——单条与批量的**唯一实现**。
 *
 * v7 里引用构件 id 的只有两类：
 *  - 荷载样式里的**构件级荷载行**（`line` / `surface` / `temperature` / `strain`）；
 *  - 时程工况 `spec.loads[].target.member`（时程锚点仍是构件端点，契约未改）。
 *
 * **支座不再算作构件引用**：v7 的支座锚在 joint 上，删构件不会让支座悬空
 * （joint 身份保留）。因此引用清单里**没有支座一类**：删构件不会连带删支座，
 * 也不需要在响应里保留一个恒空数组（ADR-0057 后已删除该字段）。
 *
 * 畸形输入不抛异常：外部 JSON / 手工改坏的文档里 `pattern.loads`、`target`
 * 可能不是数组或对象；这里按"不认识就跳过"处理，由校验器负责报文档问题。
 */
function collectMemberReferencesFor(
  document: ProjectDocumentV8,
  bucketOf: (member: unknown) => number | undefined,
): Map<number, MemberReferenceReport> {
  const patternLoads = new Map<number, MemberPatternLoadReference[]>()
  for (const pattern of document.patterns) {
    const loads: unknown = pattern.loads
    if (!Array.isArray(loads)) continue
    for (const [loadIndex, load] of loads.entries()) {
      if (!isRecord(load)) continue
      const memberId = bucketOf(load['member'])
      if (memberId === undefined) continue
      const kind = load['kind']
      pushToBucket(patternLoads, memberId, {
        patternId: pattern.id,
        patternName: pattern.name,
        loadIndex,
        kind: typeof kind === 'string' ? kind : 'unknown',
        label: `荷载样式 ${pattern.name}（id ${pattern.id}）的${loadKindLabel(kind)}`,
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
  for (const [memberId, memberPatternLoads] of patternLoads) {
    const memberTimeSeriesLoads = timeSeriesLoads.get(memberId) ?? []
    reports.set(memberId, {
      memberId,
      patternLoads: memberPatternLoads,
      timeSeriesLoads: memberTimeSeriesLoads,
      total: memberPatternLoads.length + memberTimeSeriesLoads.length,
    })
  }
  // 只被时程引用、没有荷载行的构件不会在上面的循环里建报告，这里补齐。
  for (const [memberId, memberTimeSeriesLoads] of timeSeriesLoads) {
    if (reports.has(memberId)) continue
    reports.set(memberId, {
      memberId,
      patternLoads: [],
      timeSeriesLoads: memberTimeSeriesLoads,
      total: memberTimeSeriesLoads.length,
    })
  }
  return reports
}

/**
 * 批量版本：只给 `memberIds` 里的构件建桶（其余构件的引用直接跳过）。
 *
 * 一次遍历文档、按目标集合过滤：批量引用查询 / 批量删除用这一份，避免对
 * 每个 id 各扫一遍全部荷载样式与时程工况（O(ids × 文档)）。
 */
export function collectMemberReferencesMany(
  document: ProjectDocumentV8,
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
 * @param document v7 文档（仓库内部只有这一种表示）
 */
export function collectMemberReferences(
  document: ProjectDocumentV8,
  memberId: number,
): MemberReferenceReport {
  const report = collectMemberReferencesFor(document, (member) =>
    member === memberId ? memberId : undefined,
  ).get(memberId)
  return (
    report ?? {
      memberId,
      patternLoads: [],
      timeSeriesLoads: [],
      total: 0,
    }
  )
}

/**
 * 一次删除**顺带修正**了哪些引用（`removeMember(s)` / `removeJoint(s)` 共用形状）。
 *
 * 字段是"逐条清单"而不是一个总数：界面要能说清"顺带删了哪几行荷载 / 解除了哪个
 * 编组成员 / 删掉了哪条刚性连接"。`patternLoads` / `timeSeriesLoads` 沿用 P52 的
 * 形状；`groups` / `rigidLinks` / `notes` 是本次"自动修正引用"新增的两类，
 * **为空时整个字段省略**——没有级联的删除响应里不会多出空数组，旧调用方
 * （按 `{patternLoads, timeSeriesLoads}` 读）逐字段比较仍然成立。
 */
export interface MemberCascadeRemoval {
  readonly patternLoads: readonly { readonly patternId: number; readonly loadIndex: number }[]
  readonly timeSeriesLoads: readonly {
    readonly caseName: string
    readonly loadIndex: number
    readonly dof: number | string
  }[]
  /**
   * 被顺带解除的**编组**关系（组 id，升序去重）。
   *
   * 两类来源同一个字段：删构件时是构件侧 `members[].groupIds`（v7 的成员关系
   * 只存在构件一侧，删构件即消失）；删结点时是组侧 `groups[].jointIds` 里被移除
   * 的那个 id。界面只用"哪些组变了"，不需要区分——组 id 在两种删除里都唯一。
   */
  readonly groups?: readonly number[]
  /** 因一端结点被删除而**整条删除**的刚性连接 id（升序；只可能出现在删结点时）。 */
  readonly rigidLinks?: readonly number[]
  /** 人可读的逐条说明（目前用于"删了哪条刚性连接"）；响应里的 `notes` 原样透出。 */
  readonly notes?: readonly string[]
}

/** 结点删除与构件删除共用同一份级联汇总形状（HTTP 响应的 `cascaded` 直接透出）。 */
export type JointCascadeRemoval = MemberCascadeRemoval

/**
 * {@link StructModelStore.removeMember} / `removeMembers` 的选项。
 *
 * ## 默认值在本次需求里**翻转**
 *
 * 旧语义：缺省拒绝带引用的删除，`cascade: true` 才连带删荷载行。用户明确要求
 * "删除时同时修正编组 / 荷载样式等对象对它的引用"，因此缺省改为**自动修正**：
 * 同一条撤销命令里删构件 **和**引用它的荷载行、时程荷载；构件的编组成员关系
 * 随构件一起消失（v7 的成员关系存在构件侧）。
 *
 * `cascade: false` 保留旧的确认对话框语义：先列引用、有引用就整批拒绝、不写文档。
 */
export interface RemoveMemberOptions {
  /**
   * `false`：显式拒绝模式——任一目标仍有引用时整批拒绝并列出引用者（不写文档、
   * 不占撤销步）。供"先看清单、用户确认后再删"的对话框使用。
   *
   * 缺省 / `true`：**自动修正引用**（本次行为变更）。构件级荷载行 / 时程荷载行
   * 在同一条命令里删除；构件侧的编组成员关系随构件消失并计入汇总。
   */
  readonly cascade?: boolean
}

/** {@link StructModelStore.removeJoint} / `removeJoints` 的选项（语义同构件删除）。 */
export type RemoveJointOptions = RemoveMemberOptions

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

/** v7 荷载样式：从构件级荷载行里移走指向这批构件的条目（空样式保留）。 */
function stripPatternLoadReferencesForMembersV8(
  patterns: readonly LoadPatternV7[],
  memberIds: ReadonlySet<number>,
): readonly LoadPatternV7[] {
  let changed = false
  const next = patterns.map((pattern) => {
    const loads: unknown = pattern.loads
    if (!Array.isArray(loads)) return pattern
    const kept = loads.filter((load) => {
      if (!isRecord(load)) return true
      const memberId = load['member']
      return !(typeof memberId === 'number' && memberIds.has(memberId))
    })
    if (kept.length === loads.length) return pattern
    changed = true
    return { ...pattern, loads: kept as readonly LoadV7[] }
  })
  return changed ? next : patterns
}

/* ───────────── 删除时的"自动修正引用"：批量删除共用的纯函数 ─────────────
 *
 * 这些函数只回答"删掉这批 id 后，文档里还有哪些地方在引用它们"，**一次遍历**
 * 各集合，不再对每个 id 重扫全文。批量删除 1000 个结点时逐 id 调
 * `#jointReferenceSites` 是 O(ids × (M+L+G))（10 万构件下不可接受），而这里
 * 每个集合只扫一遍：O(M + L + G + R)。
 */

/** 归一化"批量删除"的 id 列表：去重、保序、只认正整数（非整数 / 0 / 负数 / NaN 忽略）。 */
function normalizeRemovalIds(ids: readonly number[]): number[] {
  const normalized: number[] = []
  const seen = new Set<number>()
  for (const candidate of ids) {
    if (typeof candidate !== 'number' || !Number.isInteger(candidate) || candidate <= 0) continue
    if (seen.has(candidate)) continue
    seen.add(candidate)
    normalized.push(candidate)
  }
  return normalized
}

/** 升序去重：汇总里的组 / 刚性连接 id 顺序不应取决于文档顺序或输入顺序。 */
function sortedUniqueIds(ids: Iterable<number>): number[] {
  return [...new Set(ids)].sort((left, right) => left - right)
}

/** 没有级联时的空汇总（字段形状与旧响应逐一相同，见 {@link MemberCascadeRemoval}）。 */
function emptyCascadeRemoval(): MemberCascadeRemoval {
  return { patternLoads: [], timeSeriesLoads: [] }
}

/**
 * 批量删除构件时顺带消失的**编组成员关系**（组 id 升序去重）。
 *
 * v7 的成员关系只存在构件一侧（`members[].groupIds`），组里没有 `memberIds`
 * 可清：删构件后这些组的关系自然不存在了。这里把它们列进汇总，是为了让界面
 * 能说清"顺带从哪些组里移除了成员"，而不是静默改变组的成员计数。
 */
function memberGroupIdsOf(members: readonly DocumentMemberV8[]): number[] {
  const ids: number[] = []
  for (const member of members) {
    for (const groupId of member.groupIds ?? []) ids.push(groupId)
  }
  return sortedUniqueIds(ids)
}

/**
 * 从 `groups[].jointIds` 里移除这批结点 id（空成员数组合并成省略字段）。
 *
 * 组是 v7 里**唯一**把结点成员关系存在组侧的地方（ADR-0057 之后组没有
 * `memberIds`），所以删结点必须显式改写组；否则组会稳定指向一个不存在的
 * joint，校验器报 `group-joint-dangling`，而用户看不出是哪次删除造成的。
 */
function stripGroupJointReferences(
  groups: readonly GroupV7[],
  jointIds: ReadonlySet<number>,
): { readonly groups: readonly GroupV7[]; readonly touched: readonly number[] } {
  const touched: number[] = []
  let changed = false
  const next = groups.map((group) => {
    const jointIdsField: unknown = group['jointIds']
    if (!Array.isArray(jointIdsField)) return group
    let removed = false
    const kept: unknown[] = []
    for (const entry of jointIdsField) {
      if (typeof entry === 'number' && jointIds.has(entry)) {
        removed = true
        continue
      }
      kept.push(entry)
    }
    if (!removed) return group
    changed = true
    touched.push(group.id)
    if (kept.length === 0) {
      // 规范化：空数组合并成省略字段（与 store 写组的规则同口径）。
      const { jointIds: _removed, ...rest } = group
      void _removed
      return rest as GroupV7
    }
    return { ...group, jointIds: kept as number[] }
  })
  return { groups: changed ? next : groups, touched }
}

/**
 * 从荷载样式里移除锚在这批结点上的**节点荷载 / 强制位移**行。
 *
 * 只认 `kind === 'nodal' | 'displacement'` 且 `joint` 命中目标：线 / 面 /
 * 温度 / 应变 / 实体面压力锚在构件上，删结点不会让它们悬空（它们由删构件的
 * 级联负责）。空的荷载样式**保留**——删样式是另一个决定（工况还在引用它）。
 */
function stripJointLoadReferences(
  patterns: readonly LoadPatternV7[],
  jointIds: ReadonlySet<number>,
): {
  readonly patterns: readonly LoadPatternV7[]
  readonly removed: readonly { readonly patternId: number; readonly loadIndex: number }[]
} {
  const removed: { patternId: number; loadIndex: number }[] = []
  let changed = false
  const next = patterns.map((pattern) => {
    const loads: unknown = pattern.loads
    if (!Array.isArray(loads)) return pattern
    let patternChanged = false
    const kept: LoadV7[] = []
    for (const [loadIndex, load] of loads.entries()) {
      if (isRecord(load) && (load['kind'] === 'nodal' || load['kind'] === 'displacement')) {
        const joint = load['joint']
        if (typeof joint === 'number' && jointIds.has(joint)) {
          removed.push({ patternId: pattern.id, loadIndex })
          patternChanged = true
          continue
        }
      }
      kept.push(load as LoadV7)
    }
    if (!patternChanged) return pattern
    changed = true
    return { ...pattern, loads: kept }
  })
  return { patterns: changed ? next : patterns, removed }
}

/**
 * 删除一端已不存在结点的**刚性连接**（整条）。
 *
 * 刚性连接不是"引用清单里的一条备注"：`master` / `slave` 任一不存在，约束
 * 就无法成立（派生会报 `rigid-link-joint-missing`）。删结点时保留半条连接只会
 * 让文档变成"打不开 / 算不了"的状态，所以整条删除，并在 `notes` 里说明删的是
 * 哪条、哪一端——用户才能判断"这条 MPC 是不是本来就该删"。
 */
function stripRigidLinksForJoints(
  rigidLinks: readonly DocumentRigidLinkV7[],
  jointIds: ReadonlySet<number>,
): {
  readonly rigidLinks: readonly DocumentRigidLinkV7[]
  readonly removed: readonly number[]
  readonly notes: readonly string[]
} {
  const removed: number[] = []
  const notes: string[] = []
  const kept: DocumentRigidLinkV7[] = []
  for (const link of rigidLinks) {
    const masterGone = jointIds.has(link.master)
    const slaveGone = jointIds.has(link.slave)
    if (!masterGone && !slaveGone) {
      kept.push(link)
      continue
    }
    removed.push(link.id)
    const end = masterGone ? 'master' : 'slave'
    const joint = masterGone ? link.master : link.slave
    notes.push(
      `删除刚性连接 ${link.id}：它的 ${end} 端结点 ${joint} 被删除，` +
        '一端不存在即无法成立（保留半条只会让文档校验报刚性连接悬空）。',
    )
  }
  return { rigidLinks: removed.length === 0 ? rigidLinks : kept, removed, notes }
}

/**
 * 防御性清理时程荷载里**把施加点写成 joint** 的行。
 *
 * 当前文档契约里 `spec.loads[].target` 是 `{ member, end }`（施加点是构件端点，
 * 没有 joint 字段），所以删结点**不会**命中任何正常行。这里仍按 `target.joint`
 * 过滤，是为了覆盖手工改坏 / 未来形状的外部文档：那种行在删结点后会指向一个
 * 不存在的施加点，而校验器未必报得出来。正常文档只付一次数组遍历，返回原数组。
 */
function stripTimeSeriesJointReferences(
  loadCases: readonly DocumentLoadCase[],
  jointIds: ReadonlySet<number>,
): {
  readonly loadCases: readonly DocumentLoadCase[]
  readonly removed: readonly { caseName: string; loadIndex: number; dof: number | string }[]
} {
  const removed: { caseName: string; loadIndex: number; dof: number | string }[] = []
  let changed = false
  const next = loadCases.map((loadCase) => {
    if (loadCase.type !== 'time-history') return loadCase
    const loads: unknown = loadCase.spec.loads
    if (!Array.isArray(loads)) return loadCase
    let caseChanged = false
    const kept: unknown[] = []
    for (const [loadIndex, load] of loads.entries()) {
      if (isRecord(load)) {
        const target: unknown = load['target']
        if (isRecord(target)) {
          const joint = target['joint']
          if (typeof joint === 'number' && jointIds.has(joint)) {
            const dof = load['dof']
            removed.push({
              caseName: loadCase.name,
              loadIndex,
              dof: typeof dof === 'number' && Number.isFinite(dof) ? dof : describeValue(dof),
            })
            caseChanged = true
            continue
          }
        }
      }
      kept.push(load)
    }
    if (!caseChanged) return loadCase
    changed = true
    return { ...loadCase, spec: { ...loadCase.spec, loads: kept as readonly DocumentTimeSeriesLoad[] } }
  })
  return { loadCases: changed ? next : loadCases, removed }
}

/**
 * 删构件后，清掉这批被删构件新留下的**无约束孤立节点**。
 *
 * 只处理本次被删构件引用过、且删后没有任何构件（含 Link / 内部连接点）
 * 再引用的 joint。已有孤立节点（点画锚点）不碰；带支座 / 刚性连接 /
 * 局部坐标系 / 名称的 joint 也不算"没有约束的孤立节点"，保留给用户。
 *
 * 被清掉的 joint 若是编组节点成员或挂着节点荷载，按删结点同一口径把
 * 这些引用一起剥离——否则会留下悬空引用。构件删除本身仍是一条命令、
 * 一步撤销，清理节点也在这条命令内。
 */
function pruneOrphanJointsAfterMemberRemoval(
  after: ProjectDocumentV8,
  removedMembers: readonly DocumentMemberV8[],
): { readonly document: ProjectDocumentV8; readonly joints: readonly number[] } {
  const touched = new Set<number>()
  const addJoint = (value: unknown): void => {
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) touched.add(value)
  }
  for (const member of removedMembers) {
    // Link 是"连接"不是模型构件：删连接不自动回收端点 joint（用户可能接着
    // 在节点上建支座 / 再连接，节点身份保留）。只有删 frame / surface / solid /
    // cable 这类构件才做孤立节点清理。
    if (member.kind === 'link') continue
    for (const joint of member.joints) addJoint(joint)
    for (const joint of member.interiorJoints ?? []) addJoint(joint)
  }
  if (touched.size === 0) return { document: after, joints: [] }

  // 仍被其它构件（Link 也在 members 里）引用的节点不是孤立节点。
  const referenced = new Set<number>()
  const collect = (member: DocumentMemberV8): void => {
    for (const joint of member.joints) addJointTo(referenced, joint)
    for (const joint of member.interiorJoints ?? []) addJointTo(referenced, joint)
  }
  for (const member of after.members) collect(member)

  const candidateIds = new Set<number>()
  for (const id of touched) if (!referenced.has(id)) candidateIds.add(id)
  if (candidateIds.size === 0) return { document: after, joints: [] }

  // 支座 / 局部坐标系 / 名称是 joint 的用户属性；刚性连接是一条约束。
  // 保留这些节点，避免"清理"顺手删掉用户明确配置或身份信息。
  const retained = new Set<number>()
  for (const joint of after.joints) {
    if (!candidateIds.has(joint.id)) continue
    if (
      joint.support !== undefined ||
      joint.csys !== undefined ||
      joint.mass !== undefined ||
      (typeof joint.name === 'string' && joint.name !== '')
    ) {
      retained.add(joint.id)
    }
  }
  for (const link of after.rigidLinks ?? []) {
    if (candidateIds.has(link.master)) retained.add(link.master)
    if (candidateIds.has(link.slave)) retained.add(link.slave)
  }
  const removeIds = new Set<number>()
  for (const id of candidateIds) if (!retained.has(id)) removeIds.add(id)
  if (removeIds.size === 0) return { document: after, joints: [] }

  const groupStrip = stripGroupJointReferences(after.groups, removeIds)
  const loadStrip = stripJointLoadReferences(after.patterns, removeIds)
  const caseStrip = stripTimeSeriesJointReferences(after.loadCases, removeIds)
  return {
    document: {
      ...after,
      joints: after.joints.filter((joint) => !removeIds.has(joint.id)),
      groups: groupStrip.groups,
      patterns: loadStrip.patterns,
      loadCases: caseStrip.loadCases,
    },
    joints: sortedUniqueIds(removeIds),
  }
}

/** helper: 把正整数 joint id 放进集合（脏数据静默忽略）。 */
function addJointTo(set: Set<number>, value: unknown): void {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) set.add(value)
}

/** 汇总里"顺带移除了多少处"（只用于命令标签的括号说明，不参与语义）。 */
function cascadeRemovalCount(summary: MemberCascadeRemoval): number {
  return (
    summary.patternLoads.length +
    summary.timeSeriesLoads.length +
    (summary.groups?.length ?? 0) +
    (summary.rigidLinks?.length ?? 0)
  )
}

/** v7 顶层集合 = v6 的集合 + `joints`（`links` 在 v7 并入 members）。 */
const DOCUMENT_COLLECTIONS_V7 = [...DOCUMENT_COLLECTIONS, 'joints'] as const

/**
 * 打开文档前的**最小可开性**检查（不做业务校验）。
 *
 * 只回答"这份数据像不像我们支持的文档"：
 *  - 根必须是对象；
 *  - `formatVersion` 必须正好是 v7（v4 / v5 / v6 文件已不再支持读取；不支持就
 *    显式拒绝，不猜着读）；
 *  - `units` 必须是 SI（把 mm 文档按 SI 算会静默差 1000 倍）；
 *  - v7 的顶层集合必须都是数组（多 `joints`）。
 *
 * 业务自洽（重复 id、悬空引用、`nextId` 水位）由 `validateDocumentForOpen`
 * 负责。**本函数只抛错，不返回报告**——打开路径需要"要么开、要么给出为什么"。
 * 它报的这三种 code 与 `FILE_LEVEL_ERROR_CODES` 同一口径，属于文件层不可解释，
 * 连 `editable` 也不放宽。
 */
export function assertOpenable(
  document: unknown,
): asserts document is ProjectDocumentV8 {
  if (!isRecord(document)) {
    throw new Error(
      `document-malformed: 文档根必须是对象（实际 ${describeValue(document)}）；` +
        '无法解释这份数据，已拒绝打开。',
    )
  }
  const version = document['formatVersion']
  if (version !== FORMAT_VERSION) {
    throw new Error(
      `format-version-unsupported: 文档格式版本 ${describeValue(version)} 不受支持；` +
        `打开只接受 v${FORMAT_VERSION}（v9 经 migrateDocumentToCurrent 单向无损迁移；` +
        'v8 及更早版本已废弃，ADR-0021 不做迁移）。' +
        `请把旧文档按 v${FORMAT_VERSION}（conventions=${CONVENTIONS}）重建后再打开。` +
        '已拒绝打开，避免按错误结构读取数据后仍然算出结果。',
    )
  }
  if (document['conventions'] === 'bio/v1') {
    throw new Error(
      `conventions-mismatch: 文档约定版本 ${describeValue(document['conventions'])} 已废弃` +
        `（ADR-0021：不再兼容 bio/v1）；请按 v${FORMAT_VERSION}（${CONVENTIONS}）重建文档。`,
    )
  }
  if (document['units'] !== 'SI') {
    throw new Error(
      `units-unsupported: 文档单位制为 ${describeValue(document['units'])}，文档层只接受 SI（米 / N / Pa）；` +
        '混用单位不会报错，只会让刚度与荷载差若干个数量级。已拒绝打开，请先换算或迁移。',
    )
  }
  const collections = DOCUMENT_COLLECTIONS_V7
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
 * 打开入口的**统一版本门**：把 v9 文档经核心纯函数无损迁移到 v10，v10 原样
 * 通过；其余版本原样返回，由 {@link assertOpenable} 用既有文案拒绝。
 *
 * 迁移只发生在内存里（ADR-0099）：用户保存时由保存路径写回 v10。这里不吞
 * 迁移错误——版本号 / 根对象问题必须原样冒泡，不能让打开路径以为得到了 v10。
 */
function openDocumentAtCurrentVersion(document: unknown): unknown {
  if (!isRecord(document)) return document
  const version = document['formatVersion']
  if (version === FORMAT_VERSION || version === 9) {
    return migrateDocumentToCurrent(document)
  }
  return document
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

/** 按 **字符串 id** 替换数组里的一个实体（v8 截面 / 材料）。 */
function replaceByStringId<T extends { readonly id: string }>(
  entities: readonly T[],
  entity: T,
): readonly T[] {
  return entities.map((candidate) => (candidate.id === entity.id ? entity : candidate))
}

/** 按 **字符串 id** 删除数组里的一个实体（v8 截面 / 材料）。 */
function removeByStringId<T extends { readonly id: string }>(
  entities: readonly T[],
  id: string,
): readonly T[] {
  return entities.filter((candidate) => candidate.id !== id)
}

/** 按 **字符串 id** 查一个实体（v8 截面 / 材料）。 */
function findByStringId<T extends { readonly id: string }>(
  entities: readonly T[],
  id: string,
): T | undefined {
  return entities.find((candidate) => candidate.id === id)
}

/**
 * v8 字符串 id 发号：`sec-N` / `mat-N`。
 *
 * v8 把截面 / 材料从数字 id 改成字符串（`sec-1` / `mat-1`，ADR-0059），它们
 * **不参与**文档级 `nextId` 水位线（那个水位线只给构件 / 编组 / 荷载样式等数字
 * id 实体发号）。发号规则：扫描同前缀的现有 id，取最大 N + 1。
 *
 * ⚠️ v8 的文档里**没有**字符串 id 独立水位线（`nextId` 只给数字实体），所以
 * 删掉当前最大编号后，下一次会重新用到它——这与数字 id 的"删除不复用"不同。
 * 需要稳定外部引用时，请把 `sec-N` 映射到结果 / 计算书里再引用（P1 口径）。
 */
function allocatePrefixedId(existing: readonly string[], prefix: 'sec' | 'mat'): string {
  let max = 0
  const pattern = new RegExp(`^${prefix}-(\\d+)$`, 'u')
  for (const id of existing) {
    const match = pattern.exec(id)
    if (match === null) continue
    const value = Number(match[1])
    if (Number.isSafeInteger(value) && value > max) max = value
  }
  return `${prefix}-${max + 1}`
}

/**
 * Link 属性 id 的发号（`linkprop-N`）：与迁移规则 §1 的 `linkprop-<memberId>`
 * 同一前缀。调用方未给 id（缺省 / 空串）时按现有最大 `linkprop-N` + 1 分配；
 * 与 v8 字符串 id 同一取舍：删除最大编号后会被复用，需要稳定外部引用时由
 * 调用方显式给出 id。
 */
function allocateLinkPropertyId(existing: readonly LinkPropertyDef[]): string {
  let max = 0
  const pattern = /^linkprop-(\d+)$/u
  for (const property of existing) {
    const match = pattern.exec(property.id)
    if (match === null) continue
    const value = Number(match[1])
    if (Number.isSafeInteger(value) && value > max) max = value
  }
  return `linkprop-${max + 1}`
}

/**
 * 构件种类 → 它读取的截面族（frame / surface / solid）。
 *
 * 与契约包 `sectionCategoryOfMemberKind` 同一口径，另加 `solid`：v8 的体块
 * 通过 `SolidSection` 取材料（ADR-0059 的 P1-B 契约缺口）。`link` 不读截面。
 */
type SectionFamilyName = 'frame' | 'surface' | 'solid' | 'cable'

function sectionFamilyOfMemberKind(kind: unknown): SectionFamilyName | undefined {
  if (kind === 'frame') return 'frame'
  if (kind === 'surface') return 'surface'
  if (kind === 'solid') return 'solid'
  if (isCableKind(kind)) return 'cable'
  return undefined
}

/**
 * 一条截面定义是否引用了某材料。
 *
 * frame / surface：parts 的 `materialId`（以及组合截面的参考材料）；solid：
 * 唯一的 `materialId`。派生 / 材料失效 / "删材料前查引用"三处共用这一份判断。
 */
function sectionUsesMaterial(
  section: FrameSection | SurfaceSection | SolidSection | CableSection,
  materialId: string,
): boolean {
  if (section.family === 'solid' || section.family === 'cable') {
    return section.materialId === materialId
  }
  if (section.family === 'frame' && section.composite?.referenceMaterialId === materialId) return true
  return section.parts.some((part) => part.materialId === materialId)
}

/**
 * 打断后第二段的名字：`原名#新id`，与既有名称撞车时再追加序号。
 *
 * 为什么不是 `-2`：名称是用户可见的自由文本，`梁-2` 可能是另一根真实的梁；
 * 用 `#id` 把"这是打断出来的段"与"用户自己起的名字"区分开。原名没有名称时
 * 第二段也不造名字（保持"未命名"的一致性，不凭空给一根构件起名）。
 */
function splitMemberName(
  members: readonly DocumentMemberV8[],
  member: DocumentMemberV8,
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
 * 打断构件时把一个样式里的**构件级荷载**按位置拆到两段上（v7）。
 *
 * - 线荷载：`q` 是 i 端、`q2` 是 j 端，按 `at` 线性插值出断点集度 `q(at)`；
 *   均布（无 `q2`）保持均布，三角形 / 梯形保持线性；
 * - 温度 / 应变：沿杆长的量不随位置变化，两段同值；
 * - 结点荷载 / 强制位移在 v7 锚 joint，不引用构件，原样保留；
 * - 其它 kind（面荷载 / 面压力）不锚在框架上，原样保留。
 */
function splitLoadForMemberV8(
  load: LoadV7,
  memberId: number,
  newMemberId: number,
  at: number,
): readonly LoadV7[] {
  if (load.kind === 'line') {
    if (load.member !== memberId) return [load]
    if (load.q2 === undefined) {
      // 均布：两段都是同一个集度。第一段逐位保持原条目（含"没有 q2"这个形状）。
      return [load, { ...load, member: newMemberId }]
    }
    const q1 = load.q
    const q2 = load.q2
    const qAt = q1 + (q2 - q1) * at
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

/**
 * 结点属性（`csys` / `support` / `mass`）的**键序无关**比较键。
 *
 * 为什么不用 `JSON.stringify`：JSON 保留键序，而键序不是数据的一部分——
 * `{ preset, fixed }` 与 `{ fixed, preset }` 是同一个支座（从磁盘读回的文档
 * 与界面新建的对象键序可能不同）。用它判"是否同一个"，会把等价属性当成冲突，
 * `joinJoints` 因此拒绝一次本来合法的合并。这里按键名排序后拼，并忽略值为
 * `undefined` 的键（文档里可选字段的"没有"只有"缺键"一种形态）。
 */
function jointAttributeKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jointAttributeKey).join(',')}]`
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
    return `{${keys.map((key) => `${key}:${jointAttributeKey(value[key])}`).join(',')}}`
  }
  return String(value)
}

/**
 * 两个结点的**属性**（`csys` / `support` / `mass`）合并成 `keep` 的新版本（ADR-0057 §6）。
 *
 * 规则（`joinJoints` 的契约，写在这里让"继承 / 都相等 / 冲突"只有一份实现）：
 *  - `keep` 没有 → 继承 `drop` 的；
 *  - 两者都有且**逐字段相同** → 视为同一个，保留 `keep` 的（引用身份不变）；
 *  - 两者都有且不同 → 抛错，**整批拒绝**：合并会丢掉一条物理上不同的约束。
 *
 * 为什么冲突要拒绝而不是"保留 keep"：支座 / 局部系决定模型的约束方向，
 * 两个不同支座谁留下会让结果完全不同；替用户选一个等于**静默改模型**。
 * 比较用 {@link jointAttributeKey}（键序无关）：这两个类型的字段是纯数据
 * （数字 / 数组 / 枚举），"同一个值"不能因为键序不同被判成冲突。
 */
function mergeJointAttributes(keep: Joint, drop: Joint): Joint {
  const supportConflict =
    keep.support !== undefined &&
    drop.support !== undefined &&
    jointAttributeKey(keep.support) !== jointAttributeKey(drop.support)
  const csysConflict =
    keep.csys !== undefined &&
    drop.csys !== undefined &&
    jointAttributeKey(keep.csys) !== jointAttributeKey(drop.csys)
  const massConflict =
    keep.mass !== undefined &&
    drop.mass !== undefined &&
    jointAttributeKey(keep.mass) !== jointAttributeKey(drop.mass)
  if (supportConflict || csysConflict || massConflict) {
    const parts: string[] = []
    if (supportConflict) parts.push(`支座（${String(keep.support?.preset)} vs ${String(drop.support?.preset)}）`)
    if (csysConflict) parts.push('局部坐标系 csys')
    if (massConflict) parts.push('附加质量 mass')
    throw new Error(
      `合并结点 ${keep.id} ← ${drop.id} 被拒绝：两个结点都有${parts.join(' 与 ')}且不一致——` +
        '合并会丢掉一个支座 / 一套局部坐标系 / 一份附加质量。两个不同的约束或质量谁留下会让结果完全不同，' +
        '不能由合并替你决定。请先清掉其中一个（setJointSupport(id, null) / ' +
        'setJointCsys(id, null) / setJointMass(id, null)）或把两者改成一致，再合并；' +
        '本次没有改动文档，也没有占用撤销步。',
    )
  }
  const support = keep.support ?? drop.support
  const csys = keep.csys ?? drop.csys
  const mass = keep.mass ?? drop.mass
  return {
    id: keep.id,
    coords: keep.coords,
    ...(keep.name === undefined ? {} : { name: keep.name }),
    ...(csys === undefined ? {} : { csys }),
    ...(support === undefined ? {} : { support }),
    ...(mass === undefined ? {} : { mass }),
  }
}

/**
 * 节点不存在时的可操作提示：列出前若干个 joint 坐标（不是"出错了"）。
 *
 * v7 的结点是文档实体：错误消息里的候选直接读 `document.joints`，不再从
 * 构件控制点反推坐标簇。
 */
function jointHint(document: ProjectDocumentV8, limit = 12): string {
  const joints = document.joints.map((joint) => joint.coords)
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

/**
 * 轴线问题签名：与 {@link issueSignature} 同一口径（code + subject + message）。
 *
 * 写入口只拒绝**本次新引入**的轴线 error：editable 打开允许文档带着旧的坏轴线
 * 进入编辑器（否则"文档坏了 → 打不开 → 永远修不了"），编辑别处时不能被它挡住。
 */
function axisIssueSignature(candidate: AxisIssue): string {
  return `${candidate.code}\u0000${candidate.subject}\u0000${candidate.message}`
}

/** 按 id 查找实体。 */
function findBy<T extends { readonly id: number }>(
  entities: readonly T[],
  id: number,
): T | undefined {
  return entities.find((candidate) => candidate.id === id)
}

/* ═══════════════ 三维变换：joints 一等实体语义与矩阵（P7.9 / P20） ═══════════════ */

/** 引用一个 joint 的构件控制点（端点 / 内部连接点）。 */
interface JointMemberRef {
  readonly memberId: number
  /** true = Link 构件（v7 的 `kind:'link'`）。 */
  readonly link: boolean
  /** true = 构件的内部连接点（`interiorJoints`），不是端点。 */
  readonly interior: boolean
}

/** 一个 joint 的引用汇总（构件控制点 + 刚性连接）。 */
interface JointReferenceEntry {
  readonly memberRefs: JointMemberRef[]
  readonly rigidLinkIds: number[]
}

/**
 * 收集 `joint id → 引用它的构件控制点 / 刚性连接`。
 *
 * v7 的几何只有一份来源（`joints`），构件存的是引用。变换的"谁在动"因此
 * 只需读引用关系，不再按坐标合并出节点簇：**joint id 就是身份**，拆开后的
 * 同坐标结点也能被区分。
 */
function collectJointReferences(document: ProjectDocumentV8): Map<number, JointReferenceEntry> {
  const byJoint = new Map<number, JointReferenceEntry>()
  const ensure = (jointId: number): JointReferenceEntry => {
    let entry = byJoint.get(jointId)
    if (entry === undefined) {
      entry = { memberRefs: [], rigidLinkIds: [] }
      byJoint.set(jointId, entry)
    }
    return entry
  }
  for (const member of document.members) {
    const link = member.kind === 'link'
    for (const jointId of member.joints) {
      if (typeof jointId !== 'number') continue
      ensure(jointId).memberRefs.push({ memberId: member.id, link, interior: false })
    }
    for (const jointId of member.interiorJoints ?? []) {
      if (typeof jointId !== 'number') continue
      ensure(jointId).memberRefs.push({ memberId: member.id, link, interior: true })
    }
  }
  for (const rigidLink of document.rigidLinks ?? []) {
    for (const jointId of [rigidLink.master, rigidLink.slave]) {
      if (typeof jointId !== 'number') continue
      ensure(jointId).rigidLinkIds.push(rigidLink.id)
    }
  }
  return byJoint
}

/** joint 不存在时的可操作提示（列出前若干个 id + 坐标）。 */
function jointIdHint(document: ProjectDocumentV8, limit = 12): string {
  if (document.joints.length === 0) {
    return '当前文档里还没有任何结点（joint）：请先画构件或点出结点，再变换它。'
  }
  const shown = document.joints
    .slice(0, limit)
    .map((joint) => `#${String(joint.id)} ${formatPoint(joint.coords)}`)
  const rest =
    document.joints.length > shown.length ? `…（共 ${String(document.joints.length)} 个结点）` : ''
  return (
    `可用结点（前 ${String(shown.length)} 个）：${shown.join('、')}${rest}。` +
    '请先用 struct.list_joints 查准确 id，不要猜。'
  )
}

/** 把未知值读成坐标数组；任何一项不合法就抛可操作错误。 */
function parseTransformPoints(raw: unknown, field: string): readonly Point3[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      `${field} 必须是非空坐标数组（每项 [x,y,z]，米；按 1e-6 m 容差匹配 joint），` +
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

/**
 * 把未知值读成**非空、不重复的正整数 id** 列表；省略返回 `undefined`。
 *
 * 扫描骨架与 demo 的 `parseJointIds` / `parseGroupJointIds` 共用
 * `parseEntityIdList`（见该函数头）；这里保留"变换目标一个对象只能出现一次"的
 * 拒绝语义与原有错误文案。
 */
function parseTransformIds(raw: unknown, field: string): readonly number[] | undefined {
  if (raw === undefined) return undefined
  const parsed = parseEntityIdList<Error>(raw, {
    field,
    duplicates: 'reject',
    onNotArray: (value) =>
      new Error(
        `${field} 必须是非空正整数数组，实际 ${describeValue(value)}；` +
          '省略该字段表示"不按这一类选择"（空数组不是"什么都不动"）。',
      ),
    onInvalid: (value, index) =>
      new Error(
        `${field}[${index}]=${describeValue(value)} 不是正整数 id；` +
          '请先用 struct.get_document 查真实 id。',
      ),
    onDuplicate: (id, index) =>
      new Error(`${field}[${index}]=${id} 与同一批的另一条重复：同一个对象只能出现一次。`),
  })
  if (!parsed.ok) throw parsed.issues[0]
  return parsed.ids
}

/** 把未知值读成结点坐标键数组（`nodeKey` 的字符串形式）。 */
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

/** 解析后的变换命令（目标已经展开成四类 id 集合 + 待解析的坐标键）。 */
interface ParsedTransform {
  readonly kind: TransformKind
  readonly mode: TransformMode
  readonly all: boolean
  readonly memberIds: ReadonlySet<number>
  readonly linkIds: ReadonlySet<number>
  readonly rigidLinkIds: ReadonlySet<number>
  readonly jointIds: ReadonlySet<number>
  readonly explicitKeys: ReadonlySet<string>
  readonly delta: Point3 | undefined
  readonly pivot: Point3 | undefined
  readonly axis: Point3 | undefined
  readonly angle: number | undefined
}

/**
 * 校验并解析一次变换命令（v7：目标可以是 `memberIds` / `linkIds` /
 * `jointIds` / `points` / `jointKeys` / `all`）。
 *
 * 错误消息一律说明"改哪个字段、改成什么"，因为服务端 / 工具 / 界面共用这一份
 * 消息：错误里出现"出错了"就没人能改对。
 */
function parseTransformCommandV8(document: ProjectDocumentV8, command: unknown): ParsedTransform {
  if (!isRecord(command)) {
    throw new Error(
      '变换需要 { kind, targets, … } 对象：kind = translate | rotate；' +
        'targets = { memberIds?, linkIds?, jointIds?, points?, all? }。',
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
        'auto（按"引用该结点的对象是否全选"自动联动 / 拆开）、' +
        'linked（共享结点的全部引用一起动）、detach（只改选中对象的引用）。',
    )
  }

  const targets: unknown = command['targets']
  if (!isRecord(targets)) {
    throw new Error(
      `targets 必须是对象（实际 ${describeValue(targets)}）：` +
        '{ memberIds?: number[], linkIds?: number[], jointIds?: number[], points?: [x,y,z][], all?: true }。',
    )
  }
  const rawAll: unknown = targets['all']
  if (rawAll !== undefined && typeof rawAll !== 'boolean') {
    throw new Error(`targets.all 必须是布尔值，实际 ${describeValue(rawAll)}。`)
  }
  const all = rawAll === true
  const memberIdList = parseTransformIds(targets['memberIds'], 'targets.memberIds')
  const linkIdList = parseTransformIds(targets['linkIds'], 'targets.linkIds')
  const jointIdList = parseTransformIds(targets['jointIds'], 'targets.jointIds')
  const pointList = parseTransformPoints(targets['points'], 'targets.points')
  const jointKeyList = parseTransformJointKeys(targets['jointKeys'])
  const hasConcrete =
    memberIdList !== undefined ||
    linkIdList !== undefined ||
    jointIdList !== undefined ||
    pointList !== undefined ||
    jointKeyList !== undefined
  if (all && hasConcrete) {
    throw new Error(
      'targets 同时给了 all: true 与具体目标：这是两种互斥的选择方式，' +
        '请只给一种（整个模型用 all: true；部分对象用 memberIds / linkIds / jointIds / points）。',
    )
  }
  if (!all && !hasConcrete) {
    throw new Error(
      '没有选中任何对象：targets 需要 memberIds / linkIds / jointIds / points / jointKeys 之一，' +
        '或 all: true（整个模型）。',
    )
  }

  const memberIds = new Set<number>()
  for (const id of memberIdList ?? []) {
    const member = findBy(document.members, id)
    if (member === undefined) {
      throw new Error(
        `targets.memberIds 里有不存在的构件 ${String(id)}（可能已被删除或编号抄错）；` +
          '请先用 struct.get_document 重新定位构件 id。' +
          memberIdHintV8(document),
      )
    }
    if (member.kind === 'link') {
      throw new Error(
        `targets.memberIds 里的 ${String(id)} 是连接（Link，v7 的 members[].kind='link'）：` +
          '连接请用 targets.linkIds 选中。',
      )
    }
    memberIds.add(id)
  }
  const linkIds = new Set<number>()
  const rigidLinkIds = new Set<number>()
  for (const id of linkIdList ?? []) {
    const member = document.members.find((candidate) => candidate.id === id)
    if (member !== undefined && member.kind === 'link') {
      linkIds.add(id)
      continue
    }
    if (findBy(document.rigidLinks ?? [], id) !== undefined) {
      rigidLinkIds.add(id)
      continue
    }
    throw new Error(
      `targets.linkIds 里有不存在的连接 / 刚性连接 ${String(id)}；` +
        '连接与刚性连接共用 id 空间，请用 struct.get_document 查真实 id。',
    )
  }
  const jointIds = new Set<number>()
  for (const id of jointIdList ?? []) {
    if (document.joints.some((joint) => joint.id === id)) {
      jointIds.add(id)
      continue
    }
    throw new Error(
      `targets.jointIds 里有不存在的结点 ${String(id)}；` + jointIdHint(document),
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
      jointIds,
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
    jointIds,
    explicitKeys,
    delta: undefined,
    pivot,
    axis: [rawAxis[0], rawAxis[1], rawAxis[2]],
    angle: rawAngle,
  }
}

/** 构件 id 的可用值提示（v7：连接是 members 里 kind='link' 的条目）。 */
function memberIdHintV8(document: ProjectDocumentV8, limit = 10): string {
  const members = document.members.filter((member) => member.kind !== 'link')
  const shown = members.slice(0, limit).map((member) => `#${String(member.id)}`)
  const rest = members.length > shown.length ? ' …' : ''
  return shown.length === 0
    ? '当前文档还没有构件：请先画构件再变换。'
    : `当前构件 id：${shown.join('、')}${rest}（用 struct.get_document 查完整清单）。`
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
  /**
   * 结点局部坐标系（`Joint.csys`）在同一次变换下的新轴基；缺省 = 轴基不变。
   *
   * 为什么必须有单独一项而不是复用 `vector`：`csys` 的**三行**是局部轴在全局中
   * 的方向，旋转时逐行转即可；但**镜像**（反射，det = −1）除了逐行反射还要把
   * z 行取反才恢复右手性（det = +1）——那是反射映射的语义，不能塞进 `vector`，
   * 否则构件端部刚臂也会被"取反 z"，端面跑到镜像的另一侧。
   */
  readonly axes?: (axes: LocalAxes) => LocalAxes
}

/**
 * 把局部轴基按映射变换；平移 / 恒等映射没有线性部分，轴基原样保留。
 *
 * `undefined`（结点没有定义 `csys`）继续是 `undefined`：凭空给一个全局轴基会
 * 让"没定义局部系"变成"定义了全局系"，两者在文档里是可区分的两种状态。
 */
function mapLocalAxes(
  axes: LocalAxes | undefined,
  mapper: TransformMapper,
): LocalAxes | undefined {
  if (axes === undefined) return undefined
  return mapper.axes === undefined ? axes : mapper.axes(axes)
}

function translationMapper(delta: Point3): TransformMapper {
  return {
    point: (point) => [point[0] + delta[0], point[1] + delta[1], point[2] + delta[2]],
  }
}

/** 恒等映射：复制不带 transform 时用（副本与原件坐标重合，但 joint 身份独立）。 */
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
      const rotated = rotate([point[0] - pivot[0], point[1] - pivot[1], point[2] - pivot[2]])
      return [pivot[0] + rotated[0], pivot[1] + rotated[1], pivot[2] + rotated[2]]
    },
    vector: rotate,
    // 轴基三行是方向余弦（向量），逐行过同一旋转即可：右手单位基旋转后仍是
    // 右手单位基（det 不变），不需要再取反任何一行。三元组统一把 `-0` 归成
    // `+0`（`-1 * 0` 在 JS 里是 `-0`）：轴基要写进文档，`-0` 与 `+0` 数值等价
    // 但逐位比较 / 快照会把它当成"改了一个值"。
    axes: (axes) => ({
      x: canonicalTriple(rotate(axes.x)),
      y: canonicalTriple(rotate(axes.y)),
      z: canonicalTriple(rotate(axes.z)),
    }),
  }
}

/** 三元组逐分量把 `-0` 归成 `+0`（理由见 {@link canonicalZero}）。 */
function canonicalTriple(vector: Point3): Point3 {
  return [canonicalZero(vector[0]), canonicalZero(vector[1]), canonicalZero(vector[2])]
}

/**
 * 关于平面的**反射**映射（P7.11）：R(x) = x − 2·((x − p)·n)·n，n 为单位法向。
 *
 * 反射的行列式是 −1（会翻转手性），所以这个映射**只用于镜像复制**的副本几何；
 * 手性后处理（frame 交换 i/j、surface 反转角点序）在复制路径里单独做，不在这里
 * 偷偷改点序——映射函数只负责几何，端序 / 角点序属于构件语义。
 *
 * `vector` 给出同一线性部分的反射：端部刚臂偏移是**全局向量**，镜像后要跟着
 * 反射（i 端偏移映到 j 端，见复制路径里的换端）。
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
    // 镜像 = 反射（det = −1）：逐行反射后 x × y ≠ z 而是 −z，局部系变成左手基。
    // 右手单位基是内核与校验器的硬要求（det ≤ 容差就报 left-handed），所以把
    // z 行取反恢复 det = +1。代价是局部 z 轴指向与原件的"镜像 z"相反，这一点
    // 必须在 warning 里说清（否则用户会以为局部 z 方向的约束也镜像对了）。
    axes: (axes) => ({
      x: reflectVector(axes.x),
      y: reflectVector(axes.y),
      z: negateTriple(reflectVector(axes.z)),
    }),
  }
}

/** 三元组逐分量取反（`-0` 归成 `+0`，理由同 {@link canonicalZero}）。 */
function negateTriple(vector: Point3): Point3 {
  return [canonicalZero(-vector[0]), canonicalZero(-vector[1]), canonicalZero(-vector[2])]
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

/**
 * 把构件端部刚臂偏移当作**全局向量**做映射（旋转 / 镜像时用）。
 *
 * 平移不改变向量（`mapVector` 缺省），此时返回原对象，调用方据此避免写一个
 * 无变化的新字段。没有任何可读端时也返回原对象（畸形偏移交给校验器）。
 */
function mappedMemberOffsets(
  offsets: DocumentMemberV8['offsets'],
  mapVector: ((vector: Point3) => Point3) | undefined,
): DocumentMemberV8['offsets'] {
  if (offsets === undefined || mapVector === undefined) return offsets
  const i = isPoint3(offsets.i) ? mapVector(offsets.i) : undefined
  const j = isPoint3(offsets.j) ? mapVector(offsets.j) : undefined
  if (i === undefined && j === undefined) return offsets
  return {
    ...(i === undefined ? {} : { i }),
    ...(j === undefined ? {} : { j }),
  }
}

/** 一次变换的内部计划：文档、计数、warning 与拒绝清单（不写 store）。 */
interface TransformPlanInternal {
  readonly kind: TransformKind
  readonly counts: TransformCounts
  readonly warnings: readonly string[]
  readonly blocked: readonly DocumentIssue[]
  /** 变换后的文档；`changed: false` 时与输入是同一个对象。 */
  readonly document: ProjectDocumentV8
  readonly changedMemberIds: readonly number[]
  readonly changed: boolean
}

/** 一次变换里真的会移动的 joint（`allMove` = 该 joint 的全部引用一起走）。 */
interface TransformMove {
  readonly candidate: TransformCandidate
  readonly point: Point3
}

/** 候选 joint：是否整体移动 + 哪些引用被选中。 */
interface TransformCandidate {
  readonly jointId: number
  readonly allMove: boolean
  readonly selectedMemberRefs: readonly JointMemberRef[]
  readonly selectedRigidLinkIds: readonly number[]
}

/** 一个 joint 移动后落到哪里（已有 / 新建 / 合并到别的 joint）。 */
interface TransformTarget {
  readonly jointId: number
  readonly point: Point3
}

/**
 * v7 文档上比较"变换前 / 变换后"是否**新引入** error（只比新增）。
 *
 * 用 v7 校验器而不是 `validateDocumentForOpen`：截面 / 材料引用规则已经搬进
 * `validateProjectDocumentV8`，而编辑写入路径只消费 v7 文档——再投影一次 v6
 * （10 万构件约 0.35 s）既慢，也会把"投影能力缺口"（`view-*`）混进编辑判定。
 * 只比"新增"而不是"全部 error"，是为了让 editable 打开的坏文档也能被编辑修好。
 */
function introducedErrorsV8(
  before: ProjectDocumentV8,
  after: ProjectDocumentV8,
): readonly DocumentIssue[] {
  const contentErrors = (document: ProjectDocumentV8): readonly DocumentIssue[] =>
    validateProjectDocumentV8(document).issues.filter((issue) => issue.severity === 'error')
  const existing = new Set(contentErrors(before).map(issueSignature))
  return contentErrors(after).filter((issue) => !existing.has(issueSignature(issue)))
}

/**
 * 三维变换的**核心计划**（v7 joints 原生）：选中目标 → 展开成 joint 集合 →
 * 按联动策略决定每个 joint 是整体移动还是拆开 → 直接改 `joints` / 引用 → 预检。
 *
 * 纯函数、不碰 store：`previewTransform`（预览）与 `transformSelection`（写入）
 * 共用这一份判定，界面自己再算一遍"会拆开几个节点"必然与执行结果漂移。
 *
 * ## 为什么不再按坐标合并节点簇
 *
 * v6 的文档没有结点实体，编辑只能先把坐标合并成"节点簇"。v7 的 `joints` 是
 * 身份实体：**joint id 就是"谁是谁"**。直接按 id 判定，
 *  - 非共享 joint 移动后 id 不变（撤销 / 结果绑定 / AI 引用继续有效）；
 *  - 共享 joint 的未选中引用保留原 joint，选中引用拿**新 joint**（`splitJoint`
 *    的语义：断开的只是被移动的那一侧，未选中构件不被拖动）；
 *  - 同坐标的两个独立 joint（拆分后的状态）可以分别选中，不会互相吸附。
 *
 * ## 联动策略（设计文档 §8.2）
 *
 *  - 显式选中 joint（`jointIds` / `points` / `jointKeys`）→ 它上面的全部引用一起动；
 *  - `linked`：任一引用被选中 → 全部引用一起动；
 *  - `auto`：全部引用被选中 → 一起动；只有部分 → 只改选中引用（拆开）；
 *  - `detach`：只改选中引用（未选中的留在原 joint）。
 *
 * ## 会重写什么
 *
 * 构件的 `joints` / `interiorJoints`、Link 构件的 `joints`、
 * `rigidLinks.master/slave`、结点荷载 / 强制位移的 `joint`、编组的 `jointIds`，
 * 以及构件的端部刚臂偏移（整根刚性旋转时）。
 * 支座 / 局部坐标系是**结点自己的属性**：整体移动的结点连属性一起走（旋转时
 * 局部轴三行一起转），被拆开的新结点不继承它们（见 {@link splitJoint}）。
 *
 * ## 预检与回滚
 *
 * 写前用 v7 校验器比较**新引入**的 error（零长度构件 / 面退化 / 内部连接点
 * 偏离直线）：有则整条拒绝，文档与撤销栈都不变。只比较"新增"而不是"全部
 * error"，是为了让 editable 打开的坏文档也能被移动修好。
 */
function planTransformV8(document: ProjectDocumentV8, command: unknown): TransformPlanInternal {
  const parsed = parseTransformCommandV8(document, command)
  const references = collectJointReferences(document)
  const jointById = new Map(document.joints.map((joint) => [joint.id, joint] as const))

  // ── 显式选中的 joint：jointIds 直接可用；points / jointKeys 按坐标解析 ──
  const explicitJointIds = new Set<number>(parsed.jointIds)
  for (const key of parsed.explicitKeys) {
    let matched = false
    for (const joint of document.joints) {
      if (nodeKey(joint.coords) !== key) continue
      explicitJointIds.add(joint.id)
      matched = true
    }
    if (!matched) {
      throw new Error(
        `显式选中的节点（${key}）不存在：按 1e-6 m 容差没有匹配到任何结点。` +
          jointIdHint(document),
      )
    }
  }

  const isSelectedMemberRef = (ref: JointMemberRef): boolean =>
    ref.link ? parsed.linkIds.has(ref.memberId) : parsed.memberIds.has(ref.memberId)
  const isSelectedRigidLink = (id: number): boolean => parsed.rigidLinkIds.has(id)

  // ── 每个 joint：整体移动还是拆开 ──
  const candidates: TransformCandidate[] = []
  for (const joint of document.joints) {
    const entry = references.get(joint.id)
    const memberRefs = entry?.memberRefs ?? []
    const rigidRefs = entry?.rigidLinkIds ?? []
    const governed = memberRefs.length + rigidRefs.length
    const explicit = explicitJointIds.has(joint.id)
    const selectedMemberRefs = memberRefs.filter(isSelectedMemberRef)
    const selectedRigidLinkIds = rigidRefs.filter(isSelectedRigidLink)
    const selectedCount = selectedMemberRefs.length + selectedRigidLinkIds.length
    let allMove = false
    if (parsed.all) allMove = true
    else if (explicit) allMove = true
    else if (governed === 0) allMove = false
    else if (parsed.mode === 'linked') allMove = selectedCount > 0
    else if (parsed.mode === 'auto') allMove = selectedCount === governed
    // detach：无论选中多少，都只改选中引用（allMove 保持 false）。
    if (!allMove && selectedCount === 0) continue
    candidates.push({
      jointId: joint.id,
      allMove,
      selectedMemberRefs,
      selectedRigidLinkIds,
    })
  }
  if (candidates.length === 0 && document.joints.length > 0) {
    throw new Error(
      '选中对象没有可用的节点：它们没有几何（构件的 joints 都读不到），' +
        '无法确定要移动哪些结点。请先补好几何，或改用 targets.jointIds 指定结点。',
    )
  }

  let pivot = parsed.pivot
  if (parsed.kind === 'rotate' && pivot === undefined) {
    pivot = boundingBoxCenter(
      candidates
        .map((candidate) => jointById.get(candidate.jointId)?.coords)
        .filter((point): point is Point3 => point !== undefined),
    )
    if (pivot === undefined) {
      throw new Error(
        '选中对象没有可用的结点坐标，算不出包围盒中心作为旋转中心；请显式给 pivot（米）。',
      )
    }
  }
  const mapper: TransformMapper =
    parsed.kind === 'translate'
      ? translationMapper(parsed.delta ?? [0, 0, 0])
      : rotationMapper(pivot ?? [0, 0, 0], parsed.axis ?? [0, 0, 1], parsed.angle ?? 0)

  // 容差内不动的 joint（旋转轴上的点等）不写进文档，避免假的撤销步。
  // 代价与构件端部刚臂偏移相同：正好落在旋转轴上的结点连局部坐标系一起不动
  // （"结点没动"就不该改写它的任何字段）；需要那些轴基也转时请把轴挪开，或
  // 事后显式 `setJointCsys` 重写一次。
  const actualMoves: TransformMove[] = []
  for (const candidate of candidates) {
    const joint = jointById.get(candidate.jointId)
    if (joint === undefined) continue
    const next = mapper.point(joint.coords)
    if (nodeKey(next) === nodeKey(joint.coords)) continue
    actualMoves.push({ candidate, point: next })
  }
  const moveByJoint = new Map<number, TransformMove>()
  for (const move of actualMoves) moveByJoint.set(move.candidate.jointId, move)

  // ── 变换后仍然占着旧坐标的 joint：没动的，以及"拆开"时未选中引用留下的 ──
  const survivingByKey = new Map<string, { readonly jointId: number; readonly point: Point3 }>()
  for (const joint of document.joints) {
    const move = moveByJoint.get(joint.id)
    if (move !== undefined && move.candidate.allMove) continue
    survivingByKey.set(nodeKey(joint.coords), { jointId: joint.id, point: joint.coords })
  }

  // ── 目标 joint：与存量重合 → 合并；与同批其它移动重合 → 复用；否则新建 / 保留 id ──
  const targetByJoint = new Map<number, TransformTarget>()
  const targetByKey = new Map<string, TransformTarget>()
  const createdJoints: Joint[] = []
  const createdJointIds = new Set<number>()
  let nextJointId = document.nextJointId
  let mergedNodes = 0
  const orderedMoves = [
    ...actualMoves.filter((move) => move.candidate.allMove),
    ...actualMoves.filter((move) => !move.candidate.allMove),
  ]
  for (const move of orderedMoves) {
    const nextKey = nodeKey(move.point)
    const survivor = survivingByKey.get(nextKey)
    if (survivor !== undefined && survivor.jointId !== move.candidate.jointId) {
      mergedNodes += 1
      targetByJoint.set(move.candidate.jointId, { jointId: survivor.jointId, point: survivor.point })
      continue
    }
    const existingTarget = targetByKey.get(nextKey)
    if (existingTarget !== undefined) {
      targetByJoint.set(move.candidate.jointId, existingTarget)
      continue
    }
    if (move.candidate.allMove) {
      const target: TransformTarget = { jointId: move.candidate.jointId, point: move.point }
      targetByJoint.set(move.candidate.jointId, target)
      targetByKey.set(nextKey, target)
      continue
    }
    if (!Number.isInteger(nextJointId) || nextJointId < 1) {
      throw new Error(
        `文档的结点 id 计数器 nextJointId=${describeValue(nextJointId)} 不是正整数；` +
          '据此分配会发出不可用的编号。请把 nextJointId 修成当前最大结点编号 + 1。',
      )
    }
    const id = nextJointId
    nextJointId += 1
    // 拆开时新建的 joint 是**新身份**：只拿变换后的坐标，不继承 `csys` /
    // `support`。理由与 `splitJoint` 相同——支座 / 局部系仍留在原 joint 上
    // （`auxiliaryTarget` 让支座 / 荷载 / 刚性连接不随选中对象走），在新坐标上
    // 凭空多一个支座是错的；局部系是"解释那条支座 / 荷载分量"的坐标系，它跟着
    // 那条支座留在原地。
    createdJoints.push({ id, coords: [move.point[0], move.point[1], move.point[2]] })
    createdJointIds.add(id)
    const target: TransformTarget = { jointId: id, point: move.point }
    targetByJoint.set(move.candidate.jointId, target)
    targetByKey.set(nextKey, target)
  }

  // ── 写回 joints：整体移动改坐标 / 合并后删除；拆开时原 joint 留给未选中引用 ──
  const jointCoordsUpdate = new Map<number, Point3>()
  const jointAxesUpdate = new Map<number, LocalAxes>()
  const deletedJoints = new Set<number>()
  /** 合并到已有结点时被丢掉的支座 / 局部系（warning 用，不静默吞掉）。 */
  let droppedOnMerge = 0
  for (const move of actualMoves) {
    if (!move.candidate.allMove) continue
    const target = targetByJoint.get(move.candidate.jointId)
    if (target === undefined) continue
    if (target.jointId === move.candidate.jointId) {
      jointCoordsUpdate.set(target.jointId, target.point)
      // 旋转：局部轴三行跟着转（行 = 局部轴在全局的方向）；平移不改轴基。
      const source = jointById.get(move.candidate.jointId)
      const axes = mapLocalAxes(source?.csys, mapper)
      if (axes !== undefined && axes !== source?.csys) jointAxesUpdate.set(target.jointId, axes)
      continue
    }
    deletedJoints.add(move.candidate.jointId)
    const source = jointById.get(move.candidate.jointId)
    // 合并到已有结点：**不覆盖**目标结点的属性（与复制合并同一规则）。源结点
    // 自带的支座 / 局部系随它的身份一起消失，必须报出来——"合并顺手把支座弄
    // 没了"不能是静默副作用。
    if (
      source !== undefined &&
      (source.support !== undefined || source.csys !== undefined || source.mass !== undefined)
    ) {
      droppedOnMerge += 1
    }
  }
  const nextJoints: Joint[] = []
  for (const joint of document.joints) {
    if (deletedJoints.has(joint.id)) continue
    const coords = jointCoordsUpdate.get(joint.id)
    const axes = jointAxesUpdate.get(joint.id)
    if (coords === undefined && axes === undefined) {
      nextJoints.push(joint)
      continue
    }
    nextJoints.push({
      ...joint,
      ...(coords === undefined ? {} : { coords }),
      ...(axes === undefined ? {} : { csys: axes }),
    })
  }
  nextJoints.push(...createdJoints)

  /** 构件端点 / 内部点：拆开时只有选中的引用改到目标 joint。 */
  const memberRefTarget = (jointId: number, ref: JointMemberRef): number => {
    const move = moveByJoint.get(jointId)
    if (move === undefined) return jointId
    const target = targetByJoint.get(jointId)
    if (target === undefined) return jointId
    if (move.candidate.allMove) return target.jointId
    return isSelectedMemberRef(ref) ? target.jointId : jointId
  }
  /** 支座 / 结点荷载 / 刚性连接：拆开时留在原 joint（身份不随选中对象走）。 */
  const auxiliaryTarget = (jointId: number): number => {
    const move = moveByJoint.get(jointId)
    if (move === undefined || !move.candidate.allMove) return jointId
    return targetByJoint.get(jointId)?.jointId ?? jointId
  }
  /** 编组节点成员：跟随"被移动的那一侧"（与 v6 的 nodeRefs 重写同语义）。 */
  const groupTarget = (jointId: number): number => {
    const move = moveByJoint.get(jointId)
    if (move === undefined) return jointId
    return targetByJoint.get(jointId)?.jointId ?? jointId
  }
  const refChanged = (jointId: number, target: number): boolean =>
    target !== jointId || jointCoordsUpdate.has(target)

  // ── 构件（含 Link 端点 / 内部连接点） ──
  const changedMemberIds: number[] = []
  let members = 0
  let links = 0
  let points = 0
  const nextMembers = document.members.map((member) => {
    let changed = false
    let memberPoints = 0
    const nextJointsOfMember = member.joints.map((jointId) => {
      if (typeof jointId !== 'number') return jointId
      const ref: JointMemberRef = {
        memberId: member.id,
        link: member.kind === 'link',
        interior: false,
      }
      const target = memberRefTarget(jointId, ref)
      if (refChanged(jointId, target)) {
        changed = true
        if (member.kind !== 'link') memberPoints += 1
      }
      return target
    })
    let nextInterior: readonly number[] | undefined
    if (member.interiorJoints !== undefined) {
      let interiorChanged = false
      const mapped = member.interiorJoints.map((jointId) => {
        if (typeof jointId !== 'number') return jointId
        const target = memberRefTarget(jointId, {
          memberId: member.id,
          link: member.kind === 'link',
          interior: true,
        })
        if (refChanged(jointId, target)) interiorChanged = true
        return target
      })
      if (interiorChanged) {
        changed = true
        nextInterior = mapped
      }
    }
    if (!changed) return member
    changedMemberIds.push(member.id)
    points += memberPoints
    if (member.kind === 'link') links += 1
    else members += 1
    // 端部刚臂是**全局向量**：只有整根构件刚性变换（每个控制点都整体移动）时
    // 才跟着转。只移动一端时构件形状已被改变，旋转偏移会让端面跑到一个与
    // 两端几何无关的位置（与 v6 的 `memberRigidlyMoved` 同一判定）。
    let rigidlyMoved = member.joints.length > 0
    if (rigidlyMoved) {
      rigidlyMoved = [...member.joints, ...(member.interiorJoints ?? [])].every((jointId) => {
        if (typeof jointId !== 'number') return false
        const move = moveByJoint.get(jointId)
        return move !== undefined && move.candidate.allMove
      })
    }
    const nextOffsets = rigidlyMoved ? mappedMemberOffsets(member.offsets, mapper.vector) : member.offsets
    return {
      ...member,
      joints: nextJointsOfMember,
      ...(nextInterior === undefined ? {} : { interiorJoints: nextInterior }),
      ...(nextOffsets === member.offsets || nextOffsets === undefined ? {} : { offsets: nextOffsets }),
    }
  })

  // ── 刚性连接 / 支座 / 结点荷载 / 编组 ──
  let rigidLinks = 0
  const nextRigidLinks = (document.rigidLinks ?? []).map((rigidLink) => {
    const master = auxiliaryTarget(rigidLink.master)
    const slave = auxiliaryTarget(rigidLink.slave)
    if (!refChanged(rigidLink.master, master) && !refChanged(rigidLink.slave, slave)) {
      return rigidLink
    }
    rigidLinks += 1
    return { ...rigidLink, master, slave }
  })
  // 支座 / 局部坐标系不再需要重映射：它们是 `Joint` 自己的属性，结点对象的
  // 移动 / 合并 / 删除已经处理完（ADR-0057 §6）。留一段 `document.supports`
  // 的映射只会在一个已经不存在的数组上做无操作。
  let patternsChanged = false
  const nextPatterns = document.patterns.map((pattern) => {
    let patternChanged = false
    const loads = pattern.loads.map((load) => {
      if (!isRecord(load)) return load
      if (load['kind'] !== 'nodal' && load['kind'] !== 'displacement') return load
      const joint: unknown = load['joint']
      if (typeof joint !== 'number') return load
      const target = auxiliaryTarget(joint)
      if (target === joint) return load
      patternChanged = true
      return { ...load, joint: target }
    })
    if (!patternChanged) return pattern
    patternsChanged = true
    return { ...pattern, loads }
  })
  let groupRefs = 0
  let groupsChanged = false
  const nextGroups = document.groups.map((group) => {
    const raw: unknown = group['jointIds']
    if (!Array.isArray(raw)) return group
    let changed = false
    const ids: number[] = []
    for (const entry of raw) {
      if (typeof entry !== 'number') continue
      const target = groupTarget(entry)
      if (moveByJoint.has(entry)) {
        groupRefs += 1
        if (target !== entry) changed = true
      }
      ids.push(target)
    }
    if (!changed) return group
    groupsChanged = true
    const unique = [...new Set(ids)].sort((left, right) => left - right)
    if (unique.length === 0) {
      const { jointIds: _jointIds, ...rest } = group
      void _jointIds
      return rest
    }
    return { ...group, jointIds: unique }
  })

  // ── 孤立结点计数（没有任何构件引用、被移动的 joint） ──
  let isolatedNodes = 0
  for (const move of actualMoves) {
    const entry = references.get(move.candidate.jointId)
    if ((entry?.memberRefs.length ?? 0) === 0) isolatedNodes += 1
  }
  const splitNodes = actualMoves.filter((move) => !move.candidate.allMove).length

  const nextDocument: ProjectDocumentV8 = {
    ...document,
    joints: nextJoints,
    nextJointId,
    ...(changedMemberIds.length === 0 ? {} : { members: nextMembers }),
    ...(rigidLinks === 0 ? {} : { rigidLinks: nextRigidLinks }),
    ...(patternsChanged ? { patterns: nextPatterns } : {}),
    ...(groupsChanged ? { groups: nextGroups } : {}),
  }

  const counts: TransformCounts = {
    joints: actualMoves.length,
    members,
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
      document.joints.length === 0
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
  if (droppedOnMerge > 0) {
    warnings.push(
      `有 ${String(droppedOnMerge)} 个被合并的节点带着支座 / 局部坐标系 / 附加质量：合并**不覆盖**已有` +
        '节点的属性，这些属性随被合并的节点身份一起消失。若那个支座本应保留，' +
        '请先把两个节点分开（或直接改吸附目标节点的属性）。',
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
    blocked: changed ? introducedErrorsV8(document, nextDocument) : [],
    document: changed ? nextDocument : document,
    changedMemberIds,
    changed,
  }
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

/** 变换被拒绝的可操作消息（说明整条回滚、列出新出现的 error）。 */
function transformRejected(action: string, errors: readonly DocumentIssue[]): Error {
  return new Error(
    `${action}被拒绝：变换后文档会新出现 ${String(errors.length)} 个 error` +
      '（零长度构件 / 几何退化 / 内部连接点偏离直线等），已整条回滚，文档与撤销栈都没有变化：\n' +
      errors
        .slice(0, 6)
        .map((issue) => `- ${issue.code}: ${issue.message}`)
        .join('\n') +
      (errors.length > 6 ? `\n…另有 ${String(errors.length - 6)} 项。` : '') +
      '\n请换一个位移 / 旋转角 / 选择集，或先修好相关几何再试。',
  )
}

/**
 * 预览一次三维变换：**不写文档、不占撤销步、不发事件**。
 *
 * 与 `transformSelection` 共用 {@link planTransformV8}：UI 的"移动 N 构件；拆开
 * M 处共享节点；与 K 个节点合并"必须与真正执行同源，否则预览与实际结果迟早分叉。
 *
 * `document` 必须是 v7：仓库内部只有这一种文档表示，旧格式已不再支持打开。
 *
 * @throws 参数非法 / 目标不存在 / 选中对象没有可用几何时抛出（与执行同一条消息）。
 */
export function previewTransform(
  document: ProjectDocumentV8,
  command: unknown,
): TransformPreview {
  const plan = planTransformV8(document, command)
  return { counts: plan.counts, warnings: plan.warnings, blocked: plan.blocked }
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
 *  - `copySupports` / `copyLoads` 缺省 **true**：支座是结点属性、荷载锚在结点 /
 *    构件上，"复制一根带支座的柱"却得到一个没有支座的新柱，用户几乎是必然要手动补；
 *  - `addToGroups` 缺省 **false**：编组是用户显式定义的集合（ADR-0035），
 *    复制几何不等于"我也想把副本算进这个组"，默认加入会让"编组 = 我选的这些"
 *    悄悄失效。
 */
export interface CloneOptions {
  /** 复制副本结点上的**支座属性**与**附加质量**（默认 true；结点局部系 `csys` 不受它控制）。 */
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
 *  - `members` / `links` / `loads`：**新建**的实体条数；
 *  - `supports`：复制的**带支座结点数**（ADR-0057 起支座是结点属性，不再是独立
 *    实体条数）。一个结点至多一个支座，因此它同时是"复制了几个支座属性"。
 *    `copySupports: false` 时恒 0；
 *  - `groups`：新增的"副本 — 编组"成员关系数（`addToGroups` 时按每根构件 /
 *    每条连接原有的 `groupIds` 逐条计数，不是编组个数）；
 *  - `mergedNodes`：副本节点坐标与**复制前**文档已有节点坐标重合（1e-6 m 容差）
 *    的**不同坐标数**。重合不是错误（求解本就会把同坐标合并成同一结点），
 *    但必须报出来——"复制了 1 m 却忘了填偏移"会得到一堆完全重合的构件；
 *  - `skipped`：`skippedLinks` / `skippedSupports` / `skippedLoads` 之和，
 *    即**候选但无法安全复制**的条目（不静默丢弃，见各分支说明）。
 *  - `skippedSupports`：**恒 0**。支座挂在 joint 对象上，不存在"悬空锚点"，
 *    留着这个字段只是让计数形状稳定（客户端不用为"v6 里可能非零、v7 里恒零"
 *    写两套解析）。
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
  /** 打断点新建的 joint id（两段共用这个结点）。 */
  readonly newJointId: number
  /** 打断点坐标（米，全局坐标）。 */
  readonly point: Point3
  /** 打断比例 `at`（0–1，i→j）。 */
  readonly ratio: number
}

/**
 * {@link StructModelStore.splitJoint} 的结果。
 *
 * 返回对象而不是裸 id 数组，是因为拆分对**结点属性**做了一个用户看不见但会
 * 影响结果的裁决：原结点保留 `support` / `csys`，新结点**不继承**（ADR-0057 §6）。
 * 裸数组没有地方写这件事，用户只会看到"拆完以后其中一个结点没有支座了"。
 */
export interface SplitJointResult {
  /** 新建的 joint id（按引用点顺序；第一个引用点保留原 joint）。无可拆引用点时为空。 */
  readonly created: readonly number[]
  /** 这条命令对属性的处置说明（恒有内容：空操作也会说明原因）。 */
  readonly notes: readonly string[]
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
  readonly members: readonly DocumentMemberV8[]
  readonly links: readonly DocumentMemberV8[]
  readonly options: ResolvedCopyOptions
}

/** 一次复制计划的内部结果（不写 store）。 */
interface CopyPlanInternal {
  readonly counts: CloneCounts
  readonly warnings: readonly string[]
  readonly blocked: readonly DocumentIssue[]
  readonly document: ProjectDocumentV8
  readonly createdMemberIds: readonly number[]
  readonly changed: boolean
}

/** 一次镜像复制计划的内部结果（计数多一项手性 warning 数）。 */
interface MirrorPlanInternal extends Omit<CopyPlanInternal, 'counts'> {
  readonly counts: MirrorCounts
}

/**
 * `planCopyV8` 的手性后处理（P7.11）。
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

/**
 * 复制 / 阵列 / 镜像目标的 id 列表：非空、正整数、不重复（消息带字段名与用法）。
 *
 * 扫描骨架与变换目标（{@link parseTransformIds}）共用 `parseEntityIdList`；
 * 这条入口的 `noun` / `hint` 是给用户看的领域措辞，原样保留。
 */
function parseCopyEntityIdList(
  value: unknown,
  field: string,
  noun: string,
  hint: string,
): readonly number[] | undefined {
  if (value === undefined) return undefined
  const parsed = parseEntityIdList<Error>(value, {
    field,
    duplicates: 'reject',
    onNotArray: (raw) =>
      new Error(
        `${field} 必须是${noun} id 的非空数组（正整数），实际 ${describeValue(raw)}；` +
          '单条也请写成数组，例如 [3]。',
      ),
    onInvalid: (candidate, index) =>
      new Error(
        `${field}[${index}]=${describeValue(candidate)} 不是正整数${noun} id；` +
          '请用文档里的真实编号。' +
          hint,
      ),
    onDuplicate: (id, index) =>
      new Error(
        `${field}[${index}]=${String(id)} 与同一批的另一条重复：` +
          `一次复制里同一个${noun}只能出现一次。`,
      ),
  })
  if (!parsed.ok) throw parsed.issues[0]
  return parsed.ids
}

/** 结构构件 id 的可用值提示（v7：Link 在 members 里但走 linkIds）。 */
function cloneMemberIdHint(document: ProjectDocumentV8): string {
  const members = document.members.filter((member) => member.kind !== 'link')
  const shown = members.slice(0, 10).map((member) => `#${String(member.id)}`)
  const rest = members.length > shown.length ? ' …' : ''
  return shown.length === 0
    ? '当前文档还没有构件：请先画构件再复制。'
    : `当前构件 id：${shown.join('、')}${rest}（用 struct.get_document 查完整清单）。`
}

/** 连接（v7 的 `members[].kind='link'`）id 的可用值提示。 */
function cloneLinkIdHint(document: ProjectDocumentV8): string {
  const links = document.members.filter((member) => member.kind === 'link')
  const shown = links.slice(0, 10).map((link) => `#${String(link.id)}`)
  const rest = links.length > shown.length ? ' …' : ''
  return shown.length === 0
    ? '当前文档还没有连接（Link）：只有 kind=\'link\' 的构件能被复制。'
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

/**
 * 解析目标集合（v7：结构构件走 `memberIds`，Link 构件走 `linkIds`）。
 *
 * 错误一次给出可操作原因（未知 id / 空的 id 数组 / 把 Link 当成构件 / 刚性连接）。
 */
function resolveCopySources(
  document: ProjectDocumentV8,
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
  const memberIds = parseCopyEntityIdList(
    rawTargets['memberIds'],
    'targets.memberIds',
    '构件',
    cloneMemberIdHint(document),
  )
  const linkIds = parseCopyEntityIdList(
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

  const members: DocumentMemberV8[] = []
  const missingMembers: number[] = []
  for (const id of memberIds ?? []) {
    const member = document.members.find((candidate) => candidate.id === id)
    if (member === undefined) {
      missingMembers.push(id)
      continue
    }
    if (member.kind === 'link') {
      throw new Error(
        `${action}被拒绝：targets.memberIds 里的 ${String(id)} 是**连接（Link）**，` +
          '连接请从 targets.linkIds 里给出。',
      )
    }
    members.push(member)
  }
  if (missingMembers.length > 0) {
    throw new Error(
      `${action}被拒绝：targets.memberIds 里有不存在的构件 ${missingMembers.join('、')}。` +
        '构件可能已被删除、或编号抄错；' +
        cloneMemberIdHint(document),
    )
  }

  const links: DocumentMemberV8[] = []
  for (const id of linkIds ?? []) {
    const link = document.members.find(
      (candidate) => candidate.id === id && candidate.kind === 'link',
    )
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
      '面角点反向），请用 mirrorCopySelection。',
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

/** 复制变换是否为零增量（平移 delta 全 0，或旋转角 0）。 */
function isZeroCloneTransform(transform: CloneTransform): boolean {
  if (transform.kind === 'rotate') return transform.angle === 0
  const delta = transform.delta
  return delta === undefined || (delta[0] === 0 && delta[1] === 0 && delta[2] === 0)
}

/** 源构件的全部 joint id（端点 + 内部连接点；Link 只有两个端点）。 */
function sourceMemberJointIds(member: DocumentMemberV8): readonly number[] {
  return [...member.joints, ...(member.interiorJoints ?? [])]
}

/** 源对象的全部结点坐标（旋转 pivot 缺省时算包围盒中心用）。 */
function copySourcePoints(
  document: ProjectDocumentV8,
  sources: CopySources,
): readonly Point3[] {
  const jointById = new Map(document.joints.map((joint) => [joint.id, joint] as const))
  const points: Point3[] = []
  for (const member of [...sources.members, ...sources.links]) {
    for (const jointId of sourceMemberJointIds(member)) {
      const joint = jointById.get(jointId)
      if (joint === undefined) continue
      points.push(joint.coords)
    }
  }
  return points
}

/**
 * 交换 `{ i, j }` 记录的两端（释放 / 偏移 / 塑性铰共用；两端都可省略）。
 *
 * 保留除 i / j 外的字段：塑性铰还带 `alpha`，只抄 i/j 会把它静默丢掉。
 */
function swapEnds<T extends { readonly i?: unknown; readonly j?: unknown }>(
  value: T | undefined,
): T | undefined {
  if (value === undefined) return undefined
  const { i, j, ...rest } = value
  return {
    ...rest,
    ...(j === undefined ? {} : { i: j }),
    ...(i === undefined ? {} : { j: i }),
  } as T
}

/**
 * 反转参数轴：`at' = 1 − at`，截面列表同步反序。
 *
 * 交换 i/j 等于把参数轴反向；镜像复制和原地反向连接都会遇到。不反序的话
 * "根部 600、端部 400"的梁换向后会在**同一物理端**变成 400——看起来正常、
 * 实际截面分布整个反了。
 */
function reverseTaperStations(taper: MemberTaperV8 | undefined): MemberTaperV8 | undefined {
  if (taper === undefined) return undefined
  if (!Array.isArray(taper.stations)) return taper
  const stations = [...taper.stations].reverse().map((station) => ({
    ...station,
    at: canonicalZero(1 - station.at),
  }))
  return { ...taper, stations }
}

/**
 * 复制一根构件：换 id / 换名字 / 换 joint 引用，其余字段（kind、截面、材料、
 * beta、偏移、释放、细分、面行为、变截面、塑性铰、groupIds …）**原样保留**。
 *
 * 用 `...member` 而不是手抄字段清单：手抄清单每加一个构件字段就漏一次，
 * 而漏掉的字段会让副本"看起来对、算出来不同"。几何、名字与换端规则是唯一
 * 需要重写的东西。
 *
 * `joints` / `interiorJoints` 由调用方按最终顺序给入（镜像时已经反序）。
 */
function copyMemberV8(
  member: DocumentMemberV8,
  id: number,
  joints: readonly number[],
  interiorJoints: readonly number[] | undefined,
  addToGroups: boolean,
  name: string | undefined,
  mapVector: ((vector: Point3) => Point3) | undefined,
  mirrored: boolean,
): DocumentMemberV8 {
  const { id: _originalId, name: _originalName, joints: _joints, interiorJoints: _interior, groupIds, ...rest } =
    member
  void _originalId
  void _originalName
  void _joints
  void _interior
  const groups =
    addToGroups && Array.isArray(groupIds) && groupIds.length > 0 ? { groupIds: [...groupIds] } : {}
  // 端部刚臂是**全局向量**：整体刚性复制（旋转）时跟着转，平移不改变向量。
  const mappedOffsets = mappedMemberOffsets(member.offsets, mapVector)
  if (!mirrored) {
    return {
      ...rest,
      id,
      ...(name === undefined ? {} : { name }),
      joints: [...joints],
      ...(interiorJoints === undefined ? {} : { interiorJoints: [...interiorJoints] }),
      ...(mappedOffsets === undefined ? {} : { offsets: mappedOffsets }),
      ...groups,
    }
  }
  // ── 镜像：反射会翻转手性，只对副本做后处理 ──
  // frame：调用方已经把 joints 反序（副本的 i 端 = 原件 j 端的镜像），
  // 这里把放端语义的字段一起换端；taper 的桩号反序；beta 保持不变
  // （截面相对杆件的安装角不被镜像，非双对称截面由 warning 显式提示）。
  const swappedOffsets = swapEnds(mappedOffsets)
  const swappedReleases = swapEnds(member.releases)
  const swappedHinge = swapEnds(member.plasticHinge)
  const mirroredTaper = reverseTaperStations(member.taper)
  return {
    ...rest,
    id,
    ...(name === undefined ? {} : { name }),
    joints: [...joints],
    ...(interiorJoints === undefined ? {} : { interiorJoints: [...interiorJoints] }),
    ...(swappedOffsets === undefined ? {} : { offsets: swappedOffsets }),
    ...(swappedReleases === undefined ? {} : { releases: swappedReleases }),
    ...(swappedHinge === undefined ? {} : { plasticHinge: swappedHinge }),
    ...(mirroredTaper === undefined ? {} : { taper: mirroredTaper }),
    ...groups,
  }
}

/** 复制一条 Link 构件：换 id / 名字 / 两端 joint，其余（刚度、groupIds）原样保留。 */
function copyLinkMemberV8(
  link: DocumentMemberV8,
  id: number,
  joints: readonly number[],
  addToGroups: boolean,
  name: string | undefined,
): DocumentMemberV8 {
  const { id: _originalId, name: _originalName, joints: _joints, groupIds, ...rest } = link
  void _originalId
  void _originalName
  void _joints
  return {
    ...rest,
    id,
    ...(name === undefined ? {} : { name }),
    joints: [...joints],
    ...(addToGroups && Array.isArray(groupIds) && groupIds.length > 0
      ? { groupIds: [...groupIds] }
      : {}),
  }
}

/** 镜像复制下"引用的原截面就是正确镜像"的内置形状（**双对称**）。 */

/**
 * 一个框架截面**能否直接用原截面表达镜像副本**；不能时返回一句可读原因。
 *
 * 判定标准是**双对称**（沿两条截面主轴都对称）：这样的截面在镜像后与原件
 * 形状相同（只差截面内的 180° 旋转），引用原截面就是正确的。单轴 / 无对称轴
 * （偏移 part、钢筋层、不对称组合）镜像后形状不同，不能假装正确。
 *
 * v8 的截面是 parts 组合：只有"所有 part 都是双对称形状、且没有偏移"才判双对称。
 */
function frameSectionMirrorUnsafeReason(section: FrameSection): string | undefined {
  if (section.parts.length === 0) {
    return `截面「${section.name}」（没有 part，无法判断对称性）`
  }
  for (const part of section.parts) {
    const offset = part.offset
    if (offset !== undefined && (offset[0] !== 0 || offset[1] !== 0)) {
      return `截面「${section.name}」（part ${part.id} 有偏移，非双对称）`
    }
    if (part.shape === 'rebar-layer') {
      return `截面「${section.name}」（含钢筋层 part，镜像后位置不保证对称）`
    }
    // 单轴对称 / 点对称形状：镜像后形状与原件不同，不能直接复用原截面。
    // （v7 的 `SectionShape` 判定在 v8 要落到 part.shape 上，否则槽钢 / 角钢
    // 这类最常镜像的截面会被静默当成对称。）
    if (part.shape === 'channel' || part.shape === 'tee' || part.shape === 'angle' || part.shape === 'zed') {
      return `截面「${section.name}」（part ${part.id} 是 ${part.shape}，非双对称）`
    }
  }
  return undefined
}

/**
 * 收集镜像复制的手性 warning（非双对称截面）。
 *
 * `asymmetricMembers` 按**副本构件数**计（同一截面用在 3 根构件上就是 3）；
 * warning 按**截面去重**列出名字——用户要修的是截面定义，不是逐根构件。
 * 引用缺失截面定义的构件也计入（"无法判断对称性"同样是"不能假装镜像正确"）。
 */
function mirrorChiralityReport(
  document: ProjectDocumentV8,
  members: readonly DocumentMemberV8[],
): { readonly asymmetricMembers: number; readonly warnings: readonly string[] } {
  const labels = new Set<string>()
  let asymmetricMembers = 0
  for (const member of members) {
    // 面截面对镜像没有"形状/对称性"概念（只有厚度），体块在计划前已拒绝。
    if (member.kind !== 'frame') continue
    const sectionId = member.sectionId
    if (typeof sectionId !== 'string') continue
    const section = document.frameSections.find((candidate) => candidate.id === sectionId)
    const label =
      section === undefined
        ? `截面 ${JSON.stringify(sectionId)}（文档里找不到定义）`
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
 * - `surface`：角点必须是 3 / 4 个（要反转角点序）。
 */
function assertMirrorableMember(member: DocumentMemberV8): void {
  if (member.kind === 'solid') {
    throw new Error(
      `镜像复制被拒绝：构件 #${String(member.id)} 是**体块（solid）**，v1 不支持实体镜像复制。` +
        '反射会让单元 Jacobian 变负（femrs 装配取绝对值、不报错，结果却不可解释）；' +
        '请改用「复制」（平移 / 旋转副本），或把体块拆成框架 / 面后再镜像。',
    )
  }
  if (member.kind === 'surface') {
    if (member.joints.length !== 3 && member.joints.length !== 4) {
      throw new Error(
        `镜像复制被拒绝：面构件 #${String(member.id)} 的 joints 必须是 3 或 4 个角点，` +
          `实际 ${String(member.joints.length)} 个；镜像需要知道角点顺序才能反转它。` +
          '请先修好该构件的角点，或把它从镜像目标里去掉。',
      )
    }
    return
  }
  if (member.kind !== 'frame') {
    throw new Error(
      `镜像复制被拒绝：构件 #${String(member.id)} 的种类 ${JSON.stringify(member.kind)} 不被支持；` +
        '只支持 frame / surface（solid 显式拒绝）。请升级程序或从目标里去掉它。',
    )
  }
  if (member.joints.length !== 2) {
    throw new Error(
      `镜像复制被拒绝：框架构件 #${String(member.id)} 的 joints 必须是**恰好两个端点**，` +
        `实际 ${String(member.joints.length)} 个；` +
        '镜像要交换 i/j，端点数量不确定时无法定义换端规则。请先修好该构件几何。',
    )
  }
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

/**
 * 构造一次复制计划（**纯函数**，v7 joints 原生）：展开目标 → 逐份副本分配
 * 构件 / 结点 id 与几何 → 复制支座 / 荷载 / 连接 → 拼新文档 → 预检。
 *
 * ## 结点身份（与 v6 换算路径的差别）
 *
 * 每份副本的每个（不同的）映射坐标都从 `nextJointId` 发**新** joint id；
 * 只有**同一批复制内**完全重合（1 µm 容差）的坐标复用已经发出去的那个新
 * joint（共享端点的多根构件必须继续共享身份）。副本**不会复用原文档的
 * joint**——否则零偏移复制会让副本与原件的端点变成同一个结点，移动其中一个
 * 就会拖动另一个。坐标重合仍然计入 `mergedNodes` warning（求解会把同坐标
 * 合并成同一结点，用户必须知道）。
 *
 * ## 为什么不逐份调用 clone
 *
 * 逐份调用会为每份各压一个撤销步（撤销一次只退一份）、各做一次文档校验与依赖
 * 重建；阵列 200 份会把一次用户动作变成 200 步历史。这里一次扫描源集合、
 * 一次拼文档、一次预检——"一条命令 / 一步撤销"是硬约束。
 */
function planCopyV8(
  document: ProjectDocumentV8,
  sources: CopySources,
  transforms: readonly (CloneTransform | undefined)[],
  copies: number,
  chirality: CopyChirality = { kind: 'rigid' },
): CopyPlanInternal {
  const mirror = chirality.kind === 'mirror' ? chirality : undefined
  const counts: Mutable<CloneCounts> = { ...emptyCloneCounts() }
  const warnings: string[] = []
  const createdMemberIds: number[] = []
  const jointById = new Map(document.joints.map((joint) => [joint.id, joint] as const))
  const existingPointKeys = new Set(document.joints.map((joint) => nodeKey(joint.coords)))
  const mergedPointKeys = new Set<string>()
  const takenNames = new Set<string>()
  for (const member of document.members) {
    if (typeof member.name === 'string' && member.name !== '') takenNames.add(member.name)
  }

  const nextMembers: DocumentMemberV8[] = [...document.members]
  const nextPatterns = document.patterns.map((pattern) => ({
    ...pattern,
    loads: [...pattern.loads] as LoadV7[],
  }))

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
  /** 本批复制新建的 joint：坐标键 → 新 joint id（批内共享端点复用同一身份）。 */
  const createdJointByKey = new Map<string, number>()
  const createdJoints: Joint[] = []
  let nextJointId = document.nextJointId
  /** 带局部坐标系被镜像的副本结点数（镜像 warning 用）。 */
  let mirroredCsys = 0
  /**
   * 给副本分配一个新 joint；`source` 提供**随结点走**的属性（`csys` / `support`）。
   *
   * 属性随结点走（ADR-0057 §6）：复制一根带局部系的柱，副本必须仍然有同一个
   * 局部系（否则副本上的斜支座 / 局部方向荷载会按全局解释）；支座同理。
   *
   * 同一坐标在本批内第二次出现时复用已发出的 joint，**不改它的属性**：
   * 两个源结点坐标重合（1e-6 m 内）只可能是一个物理结点，属性取先到的那一份。
   * 覆盖会让"谁赢"取决于遍历顺序，而不是用户能说清的任何规则。
   */
  const allocateJoint = (point: Point3, source: Joint | undefined, mapper: TransformMapper): number => {
    const key = nodeKey(point)
    const existing = createdJointByKey.get(key)
    if (existing !== undefined) return existing
    if (!Number.isInteger(nextJointId) || nextJointId < 1) {
      throw new Error(
        `文档的结点 id 计数器 nextJointId=${describeValue(nextJointId)} 不是正整数；` +
          '据此分配会发出不可用的编号。请把 nextJointId 修成当前最大结点编号 + 1。',
      )
    }
    const id = nextJointId
    nextJointId += 1
    const csys = mapLocalAxes(source?.csys, mapper)
    if (mirror !== undefined && csys !== undefined) mirroredCsys += 1
    // 支座复制由 `copySupports` 控制：关掉时副本必须是一个自由结点，否则
    // "只复制几何"会悄悄带上约束、结果与原件的边界条件不一致。
    const support = sources.options.copySupports ? source?.support : undefined
    const mass = sources.options.copySupports ? source?.mass : undefined
    const joint: Joint = {
      id,
      coords: [point[0], point[1], point[2]],
      ...(csys === undefined ? {} : { csys }),
      ...(support === undefined ? {} : { support }),
      ...(mass === undefined ? {} : { mass }),
    }
    createdJoints.push(joint)
    createdJointByKey.set(key, id)
    if (existingPointKeys.has(key)) mergedPointKeys.add(key)
    if (support !== undefined) counts.supports += 1
    return id
  }

  /** 每份副本：源构件 id → 副本 id；源 joint id → 副本 joint id。 */
  interface CopyInstance {
    readonly memberIdBySource: ReadonlyMap<number, number>
    readonly jointIdBySource: ReadonlyMap<number, number>
    /** 源几何里出现过的 joint id（连接端点 / 支座 / 结点荷载按它判断"是否在副本内"）。 */
    readonly sourceJointsInGeometry: ReadonlySet<number>
  }
  const instances: CopyInstance[] = []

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
                transform.pivot ??
                  boundingBoxCenter(copySourcePoints(document, sources)) ??
                  [0, 0, 0],
                transform.axis ?? [0, 0, 1],
                transform.angle ?? 0,
              )
    const memberIdBySource = new Map<number, number>()
    const jointIdBySource = new Map<number, number>()
    const sourceJointsInGeometry = new Set<number>()
    for (const member of sources.members) {
      const id = allocate()
      memberIdBySource.set(member.id, id)
      const name = copyMemberName(member.name, takenNames, copyNumber)
      const mapJoint = (sourceJointId: number): number => {
        const cached = jointIdBySource.get(sourceJointId)
        if (cached !== undefined) return cached
        const joint = jointById.get(sourceJointId)
        if (joint === undefined) {
          throw new Error(
            `构件 #${String(member.id)} 引用了不存在的 joint ${String(sourceJointId)}；` +
              '复制需要先修好几何引用（或从目标里去掉该构件）。',
          )
        }
        const mapped = allocateJoint(mapper.point(joint.coords), joint, mapper)
        jointIdBySource.set(sourceJointId, mapped)
        sourceJointsInGeometry.add(sourceJointId)
        return mapped
      }
      const mappedJoints = member.joints.map(mapJoint)
      const mappedInterior =
        member.interiorJoints === undefined ? undefined : member.interiorJoints.map(mapJoint)
      // 手性后处理只改**引用顺序**：joint 本身已经按物理坐标反射好了。
      let finalJoints: readonly number[] = mappedJoints
      let finalInterior: readonly number[] | undefined = mappedInterior
      if (mirror !== undefined) {
        if (member.kind === 'frame') {
          finalJoints = [...mappedJoints].reverse()
          if (mappedInterior !== undefined) finalInterior = [...mappedInterior].reverse()
        } else if (member.kind === 'surface') {
          const first = mappedJoints[0]
          finalJoints =
            first === undefined ? mappedJoints : [first, ...[...mappedJoints.slice(1)].reverse()]
        }
      }
      const copied = copyMemberV8(
        member,
        id,
        finalJoints,
        finalInterior,
        sources.options.addToGroups,
        name,
        mapper.vector,
        mirror !== undefined,
      )
      nextMembers.push(copied)
      createdMemberIds.push(id)
      counts.members += 1
      if (sources.options.addToGroups && Array.isArray(member.groupIds)) {
        counts.groups += member.groupIds.length
      }
    }

    // ── 连接：两端都在该份副本几何里才复制；单端 → 跳过并计数 ──
    for (const link of sources.links) {
      const first = link.joints[0]
      const second = link.joints[1]
      if (first === undefined || second === undefined) {
        throw new Error(
          `连接 #${String(link.id)} 的端点几何无法解析（joints 必须是两个结点引用），` +
            '复制它需要知道两端落在哪里。请先修好该连接（或从选择中移除）再复制。',
        )
      }
      if (!sourceJointsInGeometry.has(first) || !sourceJointsInGeometry.has(second)) {
        counts.skippedLinks += 1
        continue
      }
      const id = allocate()
      const copiedLink = copyLinkMemberV8(
        link,
        id,
        [jointIdBySource.get(first) ?? first, jointIdBySource.get(second) ?? second],
        sources.options.addToGroups,
        copyMemberName(link.name, takenNames, copyNumber),
      )
      nextMembers.push(copiedLink)
      createdMemberIds.push(id)
      counts.links += 1
      if (sources.options.addToGroups && Array.isArray(link.groupIds)) {
        counts.groups += link.groupIds.length
      }
    }

    instances.push({ memberIdBySource, jointIdBySource, sourceJointsInGeometry })
  }

  // ── 支座：**不单独复制**（ADR-0057 §6） ──
  // 支座是结点属性，已经在 `allocateJoint` 里随副本结点一起复制（`copySupports`
  // 关掉时写空）。这里不再有"锚点无法解析"的支座可跳过——`support` 挂在 joint
  // 对象上，不存在悬空锚点，因此 `skippedSupports` 恒为 0。

  // ── 荷载：引用副本构件的条目复制到同一荷载样式；pattern 引用不变 ──
  if (sources.options.copyLoads) {
    const knownMemberIds = new Set(document.members.map((member) => member.id))
    const knownJointIds = new Set(document.joints.map((joint) => joint.id))
    for (const instance of instances) {
      for (const [patternIndex, pattern] of document.patterns.entries()) {
        const target = nextPatterns[patternIndex]
        if (target === undefined) continue
        for (const load of pattern.loads) {
          if (!isRecord(load)) continue
          const kind: unknown = load['kind']
          if (kind === 'nodal' || kind === 'displacement') {
            const sourceJoint: unknown = load['joint']
            if (typeof sourceJoint !== 'number' || !knownJointIds.has(sourceJoint)) {
              counts.skippedLoads += 1
              continue
            }
            const mapped = instance.jointIdBySource.get(sourceJoint)
            if (mapped === undefined) continue
            target.loads.push({ ...load, joint: mapped } as unknown as LoadV7)
            counts.loads += 1
            continue
          }
          const sourceMember: unknown = load['member']
          if (typeof sourceMember !== 'number' || !knownMemberIds.has(sourceMember)) {
            counts.skippedLoads += 1
            continue
          }
          const newMemberId = instance.memberIdBySource.get(sourceMember)
          if (newMemberId === undefined) continue
          target.loads.push({ ...load, member: newMemberId } as unknown as LoadV7)
          counts.loads += 1
        }
      }
    }
  }

  counts.mergedNodes = mergedPointKeys.size
  counts.skipped = counts.skippedLinks + counts.skippedSupports + counts.skippedLoads

  const nextDocument: ProjectDocumentV8 = {
    ...document,
    nextId: cursor,
    nextJointId,
    ...(createdJoints.length === 0 ? {} : { joints: [...document.joints, ...createdJoints] }),
    ...(counts.members + counts.links === 0 ? {} : { members: nextMembers }),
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
  if (mirroredCsys > 0) {
    warnings.push(
      `镜像后 ${String(mirroredCsys)} 个副本结点的局部坐标系已按"三行反射 + 局部 z 行取反"` +
        '重建以保持右手性（det = +1）：副本的局部 x / y 与原件镜像一致，但**局部 z 分量' +
        '符号与原件相反**。若副本上的局部 z 方向约束 / 荷载本应按原件镜像解释，' +
        '请显式核对（不静默按某一边解释）。',
    )
  }
  if (counts.skipped > 0) {
    const parts: string[] = []
    if (counts.skippedLinks > 0) {
      parts.push(`${String(counts.skippedLinks)} 条连接（只有一端在副本几何内）`)
    }
    if (counts.skippedLoads > 0) parts.push(`${String(counts.skippedLoads)} 条荷载（锚点无法解析）`)
    if (parts.length > 0) {
      warnings.push(`已跳过${parts.join('、')}：这些条目的锚点不在副本集合内，不会复制到副本上。`)
    }
  }
  if (
    transforms.length > 0 &&
    transforms.every((transform) => transform !== undefined && isZeroCloneTransform(transform))
  ) {
    warnings.push('副本与原件完全重合（变换量为 0）：两份几何叠在一起，求解会把同坐标合并成同一结点。')
  }

  return {
    counts,
    warnings,
    blocked: changed ? introducedErrorsV8(document, nextDocument) : [],
    document: changed ? nextDocument : document,
    createdMemberIds,
    changed,
  }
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

/** 解析并计划一次复制（纯函数，预览与执行共用；v7 原生）。 */
function planCloneV7(document: ProjectDocumentV8, command: unknown): CopyPlanInternal {
  if (!isRecord(command)) {
    throw new Error(
      '复制需要 { targets: { memberIds?, linkIds? }, transform?, options? } 对象，' +
        `实际 ${describeValue(command)}。`,
    )
  }
  const sources = resolveCopySources(document, command['targets'], command['options'])
  const transform = parseCloneTransform(command['transform'])
  return planCopyV8(document, sources, [transform], 1)
}

/**
 * 解析并计划一次阵列（纯函数，预览与执行共用；v7 原生）。
 *
 * 阵列 = 同一组源对象、N 份不同刚体变换的复制，**一条命令 / 一步撤销**：
 * 线性沿 `direction` 每份再走 `spacing`；圆形绕 `center`/`axis` 每份转
 * `totalAngle / count`（角度口径见 {@link ArrayCommand}）。
 */
function planArrayV7(
  document: ProjectDocumentV8,
  command: unknown,
): CopyPlanInternal & { readonly copies: number } {
  if (!isRecord(command)) {
    throw new Error(
      '阵列需要 { memberIds, kind:"linear"|"circular", … } 对象，' +
        `实际 ${describeValue(command)}。`,
    )
  }
  const memberIds = parseCopyEntityIdList(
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
  const plan = planCopyV8(document, sources, transforms, rawCount)
  return { ...plan, copies: rawCount }
}

/**
 * 预览一次复制：**不写文档、不占撤销步、不发事件**。
 *
 * 与 `cloneSelection` 共用 {@link planCloneV7}：对话框的"将新建 N 构件、M 个带
 * 支座的结点、K 荷载条目"必须与真正执行同源。
 *
 * @throws 参数非法 / 目标不存在 / 变换非法时抛出（与执行同一条消息）。
 */
export function previewClone(
  document: ProjectDocumentV8,
  command: unknown,
): ClonePreview {
  const plan = planCloneV7(document, command)
  return { counts: plan.counts, warnings: plan.warnings, blocked: plan.blocked }
}

/** 预览一次阵列（不写文档、不占撤销步）；与执行共用 {@link planArrayV7}。 */
export function previewArray(
  document: ProjectDocumentV8,
  command: unknown,
): ArrayPreview {
  const plan = planArrayV7(document, command)
  return {
    counts: { ...plan.counts, copies: plan.copies },
    warnings: plan.warnings,
    blocked: plan.blocked,
  }
}

/**
 * 解析并计划一次**镜像复制**（纯函数，预览与执行共用；v7 原生）。
 *
 * 反射只作用在副本上：`planCopyV8` 的映射函数换成 {@link reflectionMapper}，
 * 手性后处理（frame 交换 i/j、surface 反转角点序、solid 拒绝）在
 * {@link copyMemberV8} / {@link assertMirrorableMember} 里完成。
 *
 * `beta` **保持不变**：截面相对杆件的安装角不被镜像；非双对称截面的"镜像形状"
 * 本来就无法用引用原截面表达，由 {@link mirrorChiralityReport} 显式 warning，
 * 不静默假装正确。
 */
function planMirrorV7(document: ProjectDocumentV8, command: unknown): MirrorPlanInternal {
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
  const plan = planCopyV8(document, sources, [undefined], 1, { kind: 'mirror', plane, normal })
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
 * 与 `mirrorCopySelection` 共用 {@link planMirrorV7}：对话框的"将新建 N 构件、
 * M 个非对称截面 warning"必须与真正执行同源。
 *
 * @throws 参数非法 / 目标不存在 / 平面非法 / 实体内镜像时抛出（与执行同一条消息）。
 */
export function previewMirrorCopy(
  document: ProjectDocumentV8,
  command: unknown,
): MirrorPreview {
  const plan = planMirrorV7(document, command)
  return { counts: plan.counts, warnings: plan.warnings, blocked: plan.blocked }
}

/** 镜像复制命令的撤销标签（只数构件；没有构件时退成连接条数）。 */
export function mirrorCommandLabel(counts: MirrorCounts): string {
  if (counts.members > 0) return `镜像复制 ${String(counts.members)} 个构件`
  if (counts.links > 0) return `镜像复制 ${String(counts.links)} 条连接`
  return '镜像复制'
}

/* ─────────────────── 通用编组成员关系（ADR-0035） ─────────────────── */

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

/** 只改引用项上的样式名；没有命中的项保持原对象。 */
function renamePatternRefs<T extends { readonly pattern: string }>(
  refs: readonly T[],
  from: string,
  to: string,
): { readonly refs: readonly T[]; readonly changed: boolean } {
  let changed = false
  const next = refs.map((ref) => {
    if (ref.pattern !== from) return ref
    changed = true
    // 断言说明：只替换 pattern 字符串，引用项上的系数 / 时程函数等其它字段原样保留。
    return { ...ref, pattern: to } as T
  })
  return { refs: changed ? next : refs, changed }
}

/**
 * 样式改名时同步一条工况里的全部按名引用。
 *
 * 除了顶层 `loads`，施工阶段增量荷载与时程「样式 + 函数」绑定也按名字
 * 引用样式；漏掉任一处都会让改名后的文档出现悬空引用。
 */
function renamePatternReferencesInCase(
  loadCase: DocumentLoadCase,
  from: string,
  to: string,
): DocumentLoadCase {
  let next: DocumentLoadCase = loadCase
  if (next.loads !== undefined) {
    const renamed = renamePatternRefs(next.loads, from, to)
    if (renamed.changed) next = { ...next, loads: renamed.refs }
  }
  if (next.type === 'staged-construction') {
    const spec = next.spec
    let stagesChanged = false
    const stages = spec.stages.map((stage) => {
      if (stage.loads === undefined) return stage
      const renamed = renamePatternRefs(stage.loads, from, to)
      if (!renamed.changed) return stage
      stagesChanged = true
      return { ...stage, loads: renamed.refs }
    })
    if (stagesChanged) next = { ...next, spec: { ...spec, stages } }
  }
  if (next.type === 'time-history') {
    const spec = next.spec
    if (spec.timeHistoryLoads !== undefined) {
      const renamed = renamePatternRefs(spec.timeHistoryLoads, from, to)
      if (renamed.changed) {
        next = { ...next, spec: { ...spec, timeHistoryLoads: renamed.refs } }
      }
    }
  }
  return next
}

/** 样式改名时同步质量源对它的引用。 */
function renamePatternReferencesInMassSources(
  sources: readonly MassSourceDef[],
  from: string,
  to: string,
): { readonly sources: readonly MassSourceDef[]; readonly changed: boolean } {
  let changed = false
  const next = sources.map((source) => {
    if (source.loadPatterns === undefined) return source
    const renamed = renamePatternRefs(source.loadPatterns, from, to)
    if (!renamed.changed) return source
    changed = true
    return { ...source, loadPatterns: renamed.refs }
  })
  return { sources: changed ? next : sources, changed }
}

/**
 * 列出所有按名字引用该样式的位置。
 *
 * 删除保护必须与改名同步用同一套覆盖范围，否则会出现
 * “改名会同步、删除却放行”的不一致。
 */
function patternReferenceLabels(
  document_: ProjectDocumentV8,
  patternName: string,
): readonly string[] {
  const labels = new Set<string>()
  const referenced = (refs: readonly { readonly pattern: string }[] | undefined): boolean =>
    refs?.some((ref) => ref.pattern === patternName) === true
  for (const loadCase of document_.loadCases) {
    if (referenced(loadCase.loads)) labels.add(`工况「${loadCase.name}」`)
    if (loadCase.type === 'staged-construction') {
      for (const stage of loadCase.spec.stages) {
        if (referenced(stage.loads)) {
          labels.add(`施工阶段工况「${loadCase.name}」的阶段「${stage.name}」`)
        }
      }
    }
    if (loadCase.type === 'time-history' && referenced(loadCase.spec.timeHistoryLoads)) {
      labels.add(`时程工况「${loadCase.name}」`)
    }
  }
  for (const source of document_.massSources ?? []) {
    if (referenced(source.loadPatterns)) labels.add(`质量源「${source.name}」`)
  }
  return [...labels]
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
  /**
   * 打开校验用的注册表（特化插件等）。
   *
   * 不传时沿用 `validateDocumentForOpen` 的默认空注册表（现有调用不受影响）；
   * 宿主已经装配了特化插件时**必须**传入真实实例，否则校验会把
   * `storey` 分组和 `specializations: ['multistory']` 误报成
   * `group-kind-unknown` / `specialization-missing`，误导用户去装配已有插件。
   */
  readonly registries?: DocumentRegistries
}

/**
 * 运行时校验打开选项里的注册表形状。
 *
 * 只校验校验器实际使用的 `specializations.has` / `findGroupKind` / `groupKinds`
 * 三个方法是否存在，挡住 `null` / 缺方法这类会让校验器抛原生 TypeError 的坏值；
 * 不复制注册表，也不承诺它具备 `StructSpecializationRegistry` 的其它行为。
 */
function hasValidatorRegistryMethods(value: unknown): boolean {
  if (!isRecord(value)) return false
  const specializations: unknown = value['specializations']
  if (!isRecord(specializations)) return false
  const registry = specializations as {
    readonly has?: unknown
    readonly findGroupKind?: unknown
    readonly groupKinds?: unknown
  }
  return (
    typeof registry.has === 'function' &&
    typeof registry.findGroupKind === 'function' &&
    typeof registry.groupKinds === 'function'
  )
}

/**
 * 引用一个 joint 的文档实体（`jointReferences` / 删除守卫共用）。
 *
 * 与 v6 的"坐标簇"不同，v7 的引用是显式的 id：这里逐站点列出，而不是只说
 * "被 N 处引用"——用户必须知道先改哪一条。
 *
 * **支座不是一种引用**（ADR-0057 §6）：支座是结点的属性（`Joint.support`），
 * 删除结点即删除支座，不存在"先删支座才能删结点"的顺序。把它列进引用只会让
 * 用户以为要先清一个本来就会跟着消失的对象。
 */
export interface JointReferenceSite {
  readonly kind: 'member-endpoint' | 'member-interior' | 'load' | 'group' | 'rigid-link'
  /** 构件 / 荷载样式 / 编组 / 刚性连接的 id。 */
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

/** 进程级单调修订号发号器（见 {@link nextRevision}）。 */
let revisionSequence = 0

/** 下一个全局唯一的修订号（只增不减）。 */
function nextRevision(): number {
  revisionSequence += 1
  return revisionSequence
}

/* ── 诊断计数器（Phase 7） ─────────────────────────────────────────
 *
 * 派生计数让"一次编辑只派生一次"成为**可断言的**事实，而不是注释里的承诺：
 * 派生是 O(M) 的昂贵操作，回归时用户能感觉到慢，但测试看不到。计数器只增不减、
 * 进程级；生产路径的读者是测试与诊断。
 */
let derivationCallTotal = 0

/** `StructModelStore.derive()` 累计调用次数（跨实例）。 */
export function derivationCallCount(): number {
  return derivationCallTotal
}


/* ═══════════════ v7 编辑面：模块级辅助（Phase 7） ═══════════════ */

/** v7 构件定义（`DocumentMemberV8` 去掉 id）：编辑路径只给 joints 引用。 */
export type MemberV8Definition = Omit<DocumentMemberV8, 'id'>

/**
 * v7 构件更新补丁：只给出要改的键。
 *
 * `null` 与 `undefined` 都表示**删除该可选字段**（与 v6 `MemberDefinitionPatch`
 * 的合并规则一致：界面"清空 beta"写 `{ beta: null }`）。
 */
export type MemberV8Patch = {
  readonly [K in keyof MemberV8Definition]?: MemberV8Definition[K] | null
}

/** 批量整体替换里的一条（v7 构件定义 + 目标 id）。 */
export interface MemberV8Update {
  readonly id: number
  readonly definition: MemberV8Definition
}

/**
 * 反转一个构件的节点顺序（原地编辑用的定义变换；不分配 id、不写文档）。
 *
 *  - **面**：反转 `joints`（角点绕序）。法向 `w` 与面内 `u` 随之反向，`v` 仍
 *    按 SAP2000 的“非水平面朝上 / 水平面 +Y”规则取，不受绕序控制。
 *  - **框架 / 索**：`joints` 反序（i ↔ j）。frame 的内部连接点反序，端部释放、
 *    刚臂偏移、塑性铰跟着换端，变截面桩号反序；`beta` 是相对构件轴的安装角，
 *    保持用户输入不变。索的 `prestrain` 是标量，不随端部交换。
 *  - `link` / `solid` 不属于本操作（端序 / 顶点序的语义不同），显式拒绝。
 *
 * 这是**模型语义**的变换：调用方负责在一条事务里把返回的定义写回。因端部
 * 语义数据随几何端点一起交换，反转后原有的支座释放 / 偏心 / 塑性铰仍作用在
 * 原来的物理端，而不是被静默移到另一端。
 */
export function reverseMemberV8Definition(member: DocumentMemberV8): MemberV8Definition {
  if (member.kind === 'surface') {
    const { id: _id, ...rest } = member
    void _id
    return { ...rest, joints: [...member.joints].reverse() }
  }
  if (member.kind !== 'frame' && member.kind !== 'cable') {
    throw new Error(
      `reverse-member-kind-unsupported: 构件 #${String(member.id)} 的类型是 ${String(member.kind)}；` +
        '只有 frame / cable / surface 可以反转节点顺序。',
    )
  }
  const { id: _id, ...rest } = member
  void _id
  const reversedInterior =
    member.interiorJoints === undefined ? undefined : [...member.interiorJoints].reverse()
  const swappedOffsets = swapEnds(member.offsets)
  const swappedReleases = swapEnds(member.releases)
  const swappedHinge = swapEnds(member.plasticHinge)
  const reversedTaper = reverseTaperStations(member.taper)
  return {
    ...rest,
    joints: [...member.joints].reverse(),
    ...(reversedInterior === undefined ? {} : { interiorJoints: reversedInterior }),
    ...(swappedOffsets === undefined ? {} : { offsets: swappedOffsets }),
    ...(swappedReleases === undefined ? {} : { releases: swappedReleases }),
    ...(swappedHinge === undefined ? {} : { plasticHinge: swappedHinge }),
    ...(reversedTaper === undefined ? {} : { taper: reversedTaper }),
  }
}

/**
 * v7 构件定义 / 补丁允许出现的键（`id` 由文档分配，不在其中）。
 *
 * 为什么运行期还要再列一遍：TypeScript 只在编译期挡拼错的键，而 HTTP / AI 工具
 * 会把外部 JSON **断言**成 `MemberV8Definition` / `MemberV8Patch` 传进来。
 * v6 的编辑入口对未知键显式报错；v7 若只管类型，拼错的 `sectoinId` 会被原样
 * 写进文档——用户以为改成功了，截面却没变。
 *
 * 用 `satisfies Record<Exclude<keyof DocumentMemberV8, 'id'>, true>` 列出：
 * 漏一个字段或写一个不存在的键都会在编译期失败，避免这份清单与类型漂移。
 */
const MEMBER_V8_KEYS: ReadonlySet<string> = new Set(
  Object.keys({
    kind: true,
    name: true,
    joints: true,
    interiorJoints: true,
    surface: true,
    sectionId: true,
    linkPropertyId: true,
    linkAxes: true,
    linkGround: true,
    prestrain: true,
    groupIds: true,
    taper: true,
    taperSegments: true,
    segments: true,
    beta: true,
    offsets: true,
    releases: true,
    plasticHinge: true,
  } satisfies Record<Exclude<keyof DocumentMemberV8, 'id'>, true>),
)

/** 一个构件定义 / 补丁里不属于 v7 契约的键（按出现顺序）。 */
function unknownMemberV8Fields(record: Readonly<Record<string, unknown>>): readonly string[] {
  return Object.keys(record).filter((key) => key !== 'id' && !MEMBER_V8_KEYS.has(key))
}

/**
 * v7 文档的实体 id 高水位（构件 / 截面 / 材料 / 编组 / 刚性连接 /
 * 样式 / 时程函数 / 质量源 / 反应谱）。
 *
 * 与 `maxEntityId` 的区别：v7 把 Link 并进 `members`、没有 `links` 字段，
 * 且支座 / 刚性连接 / 编组都是 v7 形状；这里按 `ProjectDocumentV8` 的实际
 * 集合读，**不经过（已删除的）v6 投影**（避免发号前先做一次 O(M) 投影）。
 */
function maxV7EntityId(document: ProjectDocumentV8): number {
  // 截面 / 材料的 id 是字符串（`sec-N` / `mat-N`），不参与数字 id 水位线（ADR-0059）。
  const collections: readonly (readonly { readonly id: number }[])[] = [
    document.members,
    document.groups,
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
function normalizeMemberV8Definition(definition: MemberV8Definition): MemberV8Definition {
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
 * 合并结果的引用随后仍要过 `#assertMemberV8Definition`，所以这里只负责键集
 * 校验与形状合并。
 *
 * 类型层之外还要在运行期拒绝未知键：HTTP / AI 工具送进来的是**断言过**的
 * 外部 JSON，拼错的键（`sectoinId`）不会被类型检查挡住。静默忽略或原样写进
 * 文档都会让"改了但没生效"变成一个隐形问题，所以这里与 v6 同一立场——拒绝。
 */
function applyMemberV8Patch(
  previous: DocumentMemberV8,
  patch: MemberV8Patch,
): MemberV8Definition {
  if (!isRecord(patch)) {
    throw new Error(
      `member-patch-unknown-field: 构件补丁必须是对象（实际 ${describeValue(patch)}）；` +
        '请传入 { sectionId?, beta? … } 形式的字段集合，或用 null 清空可选字段。',
    )
  }
  const unknown = unknownMemberV8Fields(patch)
  if (unknown.length > 0) {
    throw new Error(
      `member-patch-unknown-field: 构件补丁含未知字段 ` +
        `${unknown.map((key) => JSON.stringify(key)).join('、')}；` +
        `可改字段只有 ${[...MEMBER_V8_KEYS].join(' / ')}。` +
        '拼错的键不会被静默忽略——否则你会以为改成功了，而文档其实没变。',
    )
  }
  const merged: Record<string, unknown> = { ...previous }
  delete merged['id']
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete merged[key]
    else merged[key] = value
  }
  // 安全断言：键集由 `MemberV8Patch` 限定为 DocumentMemberV8 的字段，
  // 合并结果随后仍过入口守卫（与 v6 `applyMemberPatch` 同一收口方式）。
  return merged as unknown as MemberV8Definition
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
  document: ProjectDocumentV8,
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

/** 把三维变换的分类计数映射成几何移动的计数（v6 的 isolatedNodes 即 v7 的无引用 joint）。 */
function moveCountsOfTransform(counts: TransformCounts): GeometryMoveCounts {
  return {
    members: counts.members,
    points: counts.points,
    links: counts.links,
    rigidLinks: counts.rigidLinks,
    isolatedNodes: counts.isolatedNodes,
  }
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
 * 仓库内部只保存一份文档：**v7**（`ProjectDocumentV8`，joints 一等实体，
 * 见 `docs/schema-v3-joints-refactor-plan.md` §3）。构件、截面、材料、分组、
 * 荷载样式/工况/组合、`nextId` / `nextJointId` 都从它读、往它写；派生结果（IR）
 * 与求解结果**不进文档**（ADR-0017 §一）：结果过期后仍然"看起来有效"是工程
 * 软件里最危险的一类静默错误。
 *
 * 编辑入口只接受 **v7 形状**（构件给 `joints`、编组给 `jointIds`、刚性连接给
 * `master` / `slave`、结点属性给 `support` / `csys`）；`documentV8()` 是唯一文档出口。
 * 仓库里没有 v6 视图，也没有 v6 → v7 的编辑换算。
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
   * 内部文档：**v7**（joints 一等实体，{@link ProjectDocumentV8}）。
   *
   * 仓库只有这一种文档表示：构件只存 `joints` 引用，结点荷载 / 编组 / 刚性连接
   * 都按 joint id 引用，支座是 `joints[].support`（没有独立实体）；编辑、派生、
   * HTTP 与客户端都直接消费 v7。
   * 打开路径只接受 v7（v4 / v5 / v6 文件显式拒绝，ADR-0056）；最小模型由
   * `normalizeDocumentV8` 直接构造成 v7。
   */
  #doc: ProjectDocumentV8
  #derived: DerivationResult | undefined
  /** `#derived` 是**哪一份文档**算出来的（`#doc` 对象身份，见 {@link derive}）。 */
  #derivedDoc: ProjectDocumentV8 | undefined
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

  constructor(model: StructModel | ProjectDocumentV8, rules: DerivationRules = DEFAULT_RULES) {
    // `StructModel` / `ProjectDocumentV8` 是类型层的承诺；运行时的入口仍可能来自
    // 手改 JSON / 插件。先挡掉 `null` 与标量，避免在 `model.members` 上抛原生 TypeError。
    if (!isRecord(model)) {
      throw new Error(
        `document-malformed: 工程模型必须是对象（实际 ${describeValue(model)}）；` +
          '请传入 { name, members, … } 形式的文档或最小模型。',
      )
    }
    // v10 输入原样接收；v9 经核心纯函数 `migrateDocumentToCurrent` 无损迁移后
    // 按 v10 接收；没有 `formatVersion` 的"最小模型"走**构造**路径落成 v10。
    // v8 及更早完整旧文档不再接受（ADR-0021 / ADR-0099）。
    const declaredVersion: unknown = (model as { readonly formatVersion?: unknown }).formatVersion
    if (declaredVersion === FORMAT_VERSION || declaredVersion === 9) {
      const current: unknown =
        declaredVersion === FORMAT_VERSION ? model : migrateDocumentToCurrent(model)
      if ((current as { readonly conventions?: unknown }).conventions === 'bio/v1') {
        throw new Error(
          `conventions-mismatch: 文档约定版本 "bio/v1" 已废弃（ADR-0021）；` +
            `当前约定为 ${CONVENTIONS}，请按 v${FORMAT_VERSION} 重建文档。`,
        )
      }
      this.#doc = current as ProjectDocumentV8
    } else if (isProjectDocument(model as unknown as StructModel)) {
      throw new Error(
        `format-version-unsupported: 文档格式版本 ${describeValue(declaredVersion)} 不受支持；` +
          `仓库只接收 v${FORMAT_VERSION} 文档（v9 经 migrateDocumentToCurrent 迁移；v8 及更早文件已废弃，ADR-0021）。` +
          `请用 \`StructModelStore.open\` 打开 v${FORMAT_VERSION} 文档，或传入不含 formatVersion 的最小工程模型来新建。`,
      )
    } else {
      // 最小模型（无 formatVersion）：走**构造**路径直接产 v7，不再把
      // 默认值补齐成 v6 中间文档再迁移——迁移层删除后这是唯一的新建路径。
      this.#doc = normalizeDocumentV8(model as unknown as StructModel)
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
   * `nextId` 原样保留，`from(store.documentV8())` 才能稳定往返。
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
   * `open(store.documentV8(), { mode: 'editable' })` 重新校验。本入口刻意不做
   * 原地 `revalidate()`：那会让"当前是否可分析"出现两个判定口径。
   *
   * @param document 待打开数据；可以是运行时读入的、类型系统之外的畸形对象
   * @param options 打开策略；缺省 `{ mode: 'strict' }`
   * @throws 文档不可开、文件层 error、或严格模式下存在任何 error 时抛出。
   */
  static open(document: unknown, options: OpenOptions = {}): OpenResult {
    // 第二参数来自运行时调用方，先挡掉 `null` / 标量，避免在 `options.mode` 上抛原生 TypeError。
    const rawOptions: unknown = options
    if (!isRecord(rawOptions)) {
      throw new Error(
        `打开选项必须是对象（实际 ${describeValue(rawOptions)}）；` +
          "请传入 { mode: 'strict' | 'editable' }，或省略该参数。",
      )
    }
    const mode: unknown = rawOptions['mode'] ?? 'strict'
    if (mode !== 'strict' && mode !== 'editable') {
      throw new Error(
        `打开模式 ${describeValue(mode)} 不受支持；可用值：` +
          "'strict'（缺省，存在 error 时拒绝）与 'editable'（允许打开、禁止分析）。",
      )
    }
    const registries: DocumentRegistries | undefined = options.registries
    // 传进来的对象来自运行时，先挡掉 null / 缺方法，避免校验器读注册表时抛原生 TypeError。
    if (registries !== undefined && !hasValidatorRegistryMethods(registries)) {
      throw new Error(
        `打开选项 registries 必须是 { specializations: StructSpecializationRegistry }（实际 ${describeValue(registries)}）；` +
          '请传入已装配的特化注册表，或省略该参数使用默认空注册表。',
      )
    }
    return StructModelStore.#openWith(document, DEFAULT_RULES, mode, registries)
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
    registries?: DocumentRegistries,
  ): OpenResult {
    // v10 版本门 + v9 → v10 单向无损迁移（ADR-0099 / ADR-0100）：所有打开
    // 入口先走核心包的 `migrateDocumentToCurrent`，再按 v10 严格校验。
    // v8 及更早文件仍由 `assertOpenable` 用既有文案显式拒绝（不迁移）。
    const current = openDocumentAtCurrentVersion(document)
    assertOpenable(current)
    const issues = validateDocumentForOpen(current, registries)
    const errors = issues.filter((issue) => issue.severity === 'error')

    if (mode === 'strict') {
      if (errors.length > 0) throw consistencyError(errors)
      // 断言说明：`assertOpenable` 已确认根对象、版本 v10、单位与顶层集合形状。
      return {
        store: new StructModelStore(current, rules),
        issues,
        analysisBlocked: false,
      }
    }

    // editable：只放宽内容层 error；文件层 error 说明数据不可解释，照样拒绝。
    const fileLevelErrors = errors.filter((issue) => FILE_LEVEL_ERROR_CODES.has(issue.code))
    if (fileLevelErrors.length > 0) throw fileLevelError(fileLevelErrors)

    const store = new StructModelStore(current, rules)
    // 构造函数总会尝试派生一次（新建路径需要），这里把那次派生的残留撤掉，
    // 保证"只能编辑"的仓库不带任何看似可用的分析态。
    if (errors.length > 0) store.#enterAnalysisBlocked(errors)
    return { store, issues, analysisBlocked: errors.length > 0 }
  }

  /**
   * 当前文档的 **v7 文档**（joints 一等实体）——**显示路径的唯一出口**。
   *
   * `snapshot()`（v6 视图投影）已在 P21 删除，编辑 / 显示路径只剩 v7：本方法
   * 直接交出仓库内部的 v7 文档，`/api/state` 的 `projectDocument` 与
   * `/api/struct/state` 的 `document` 都读它。显示路径**不得**再经过 `toV6View`
   * 投影：v7 的 `interiorJoints`、`joints` 一等实体会在投影里丢失
   * （`toV6View` 自己也会报 `view-interior-joints-unsupported`）。
   *
   * ⚠️ 返回的是内部对象（不是副本）：调用方**只读**，不得修改。需要独立副本
   * 的服务出口（例如工作台 `documentV8()`）自行 `structuredClone`。
   */
  documentV8(): ProjectDocumentV8 {
    return this.#doc
  }

  /**
   * 直接写入 v7 文档（所有命令的写入点）。
   *
   * 只接受**已校验的 v7 文档**：命令闭包在调用前已经把候选文档算好，写入时不再
   * 做整份换算（v6 编辑视图与其换算已在 P21 删除）。撤销 / 重做复用同一条命令，
   * 恢复的是原 v7 文档本身，joint id 与内部连接点逐字段稳定。
   */
  #setV7(next: ProjectDocumentV8): void {
    this.#doc = next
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

  /** 全部框架截面定义（v8 parts 组合）。 */
  frameSections(): readonly FrameSection[] {
    return this.#doc.frameSections
  }

  /** 全部面截面定义（v8 单 part + 厚度）。 */
  surfaceSections(): readonly SurfaceSection[] {
    return this.#doc.surfaceSections
  }

  /** 全部体块截面定义（v8 只有 materialId）。 */
  solidSections(): readonly SolidSection[] {
    return this.#doc.solidSections
  }

  /** 按 id 取框架截面。 */
  getFrameSection(id: string): FrameSection | undefined {
    return findByStringId(this.#doc.frameSections, id)
  }

  /** 按 id 取面截面。 */
  getSurfaceSection(id: string): SurfaceSection | undefined {
    return findByStringId(this.#doc.surfaceSections, id)
  }

  /** 按 id 取体块截面。 */
  getSolidSection(id: string): SolidSection | undefined {
    return findByStringId(this.#doc.solidSections, id)
  }

  /** 全部索截面定义（P4-A：材料 + 面积，无 I / J）。 */
  cableSections(): readonly CableSection[] {
    return this.#doc.cableSections
  }

  /** 按 id 取索截面。 */
  getCableSection(id: string): CableSection | undefined {
    return findByStringId(this.#doc.cableSections, id)
  }

  /**
   * 按族 + id 取截面定义。
   *
   * 唯一入口：调用方**必须**先知道要哪一族（通常来自构件 `kind` 或界面上的
   * 三个入口）。给一个不分族的 `getSection(id)` 会让"框架构件取到面截面"
   * 重新变成可能——那正是拆成三个集合要消灭的错误（ADR-0059）。
   */
  sectionById(category: 'frame', id: string): FrameSection | undefined
  sectionById(category: 'surface', id: string): SurfaceSection | undefined
  sectionById(category: 'solid', id: string): SolidSection | undefined
  sectionById(category: 'cable', id: string): CableSection | undefined
  sectionById(
    category: SectionFamilyName,
    id: string,
  ): FrameSection | SurfaceSection | SolidSection | CableSection | undefined
  sectionById(
    category: SectionFamilyName,
    id: string,
  ): FrameSection | SurfaceSection | SolidSection | CableSection | undefined {
    if (category === 'frame') return this.getFrameSection(id)
    if (category === 'surface') return this.getSurfaceSection(id)
    if (category === 'cable') return this.getCableSection(id)
    return this.getSolidSection(id)
  }

  /** 构件 `kind` 对应的截面族（`link` 返回 `undefined`）。 */
  sectionCategoryOf(memberId: number): SectionFamilyName | undefined {
    const member = this.memberV8(memberId)
    return member === undefined ? undefined : sectionFamilyOfMemberKind(member.kind)
  }

  /** 全部材料对象（v8：E kPa / density kN/m³）。 */
  materials(): readonly StructMaterial[] {
    return this.#doc.materials
  }

  /** 按 id 取材料定义。 */
  getMaterial(id: string): StructMaterial | undefined {
    return findByStringId(this.#doc.materials, id)
  }

  /** 全部荷载工况（只引用样式，不持有荷载）。 */
  cases(): readonly DocumentLoadCase[] {
    return this.#doc.loadCases
  }

  /** 按**名字**取荷载工况（v4 里工况没有实体 id）。 */
  getCase(name: string): DocumentLoadCase | undefined {
    return findByName(this.#doc.loadCases, name)
  }

  /** 全部荷载组合。 */
  combinations(): readonly DocumentLoadCombination[] {
    return this.#doc.loadCombinations
  }

  /** 按**名字**取荷载组合（v4 里组合没有实体 id）。 */
  getCombination(name: string): DocumentLoadCombination | undefined {
    return findByName(this.#doc.loadCombinations, name)
  }

  /* ─────────────────────── 几何移动（P7.5） ─────────────────────── */

  /**
   * 移动一个**节点（joint）**——按坐标定位，把该坐标上的 joint 一起平移。
   *
   * ## 两种入口：按坐标（本命令）与按 id（{@link updateJoint} / `moveJoint(id, coords)`）
   *
   * 本重载保留"按坐标"的便捷语义：坐标簇 = 当前文档里落在同一 `nodeKey` 上的
   * 全部 joint。它是 AI 工具与既有验收脚本的入口（它们只知道坐标）：一次调用
   * 就是把"这个位置"上的全部引用一起平移。精确地只改**一个 joint 身份**请用
   * `moveJoint(id, coords)`（等价于 {@link updateJoint}），两者都在同一条命令栈上。
   *
   * v7 里构件 / 支座 / 荷载 / 编组 / 刚性连接都引用 joint：只改 `joints[].coords`，
   * 全部引用自动跟着走；不需要（也不能）逐类改坐标。共享结点按 `linked` 口径整体
   * 移动，不会把梁柱拆开。
   *
   * ## 错误
   *
   *  - `from` / `delta` 不是 3 个有限数：显式错误；
   *  - 该坐标没有 joint：显式错误并列出可用坐标，提示用 `struct.list_joints`；
   *  - 增量全 0：无变化，返回全零计数、不占撤销步；
   *  - 移动后**新引入** error（零长度构件 / 面退化）：整条拒绝，文档与撤销栈不变。
   *
   * @returns 受影响对象分类计数（口径见 {@link GeometryMoveCounts}）。
   * @throws 参数非法 / 节点不存在 / 移动后文档新出现 error 时抛出。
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
    const key = nodeKey(from)
    const matching = this.#doc.joints.filter((joint) => nodeKey(joint.coords) === key)
    if (matching.length === 0) {
      throw new Error(
        `节点 ${formatPoint(from)} 不存在（按结点容差 ${NODE_SNAP_TOLERANCE} m 没有匹配到任何 joint）。` +
          jointHint(this.#doc),
      )
    }
    // 零增量是合法调用（"移动 0 m"），但**不占撤销步**；结点是否存在仍要判，
    // 否则"移动一个不存在的节点"会因为增量为 0 而静默成功。
    if (isZeroDelta(delta)) return emptyMoveCounts()

    const plan = planTransformV8(this.#doc, {
      kind: 'translate',
      delta,
      targets: { points: [from] },
      // 按坐标移动 = "这个位置上的全部引用一起走"（v6 坐标簇语义的 v7 对应）。
      mode: 'linked',
    })
    if (plan.blocked.length > 0) {
      throw geometryMoveRejected(`移动节点 ${formatPoint(from)}`, plan.blocked)
    }
    if (!plan.changed) return emptyMoveCounts()
    this.#applyDocumentV7Command(
      `移动节点 ${formatPoint(from)}`,
      plan.document,
      plan.changedMemberIds,
    )
    return moveCountsOfTransform(plan.counts)
  }

  /**
   * 平移构件——**可撤销**，给"整个模型向上移动 1 m"这种请求一个原子命令。
   *
   * ## 两种范围（由 `ids` 区分）
   *
   *  - **省略 `ids` = 整体平移**：全部 joint 一起加增量；构件 / 支座 / 荷载 /
   *    编组 / 刚性连接因为都引用 joint，自动跟着走。这是"整个模型移动"的
   *    **唯一**正确做法；
   *  - **给定 `ids` = 只平移这些构件**：未选中的引用留在原 joint 上（共享结点
   *    按 `detach` 口径拆开，选中的构件拿新 joint）——不会替用户移动没选中的
   *    连接 / 刚性连接。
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

    let selected: readonly number[] | undefined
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
      const missing = ids.filter((id) => this.memberV8(id) === undefined)
      if (missing.length > 0) {
        throw new Error(
          `平移被拒绝：ids 里有不存在的构件 ${missing.join('、')}（可能已被删除或编号抄错）；` +
            '请先用 struct.get_document 重新定位构件 id。',
        )
      }
      selected = ids
    }

    // 子集平移只改所选构件自己的引用：共享 joint 按 `detach` 拆开，
    // 未选中构件 / 刚性连接留在原结点上（不会替用户移动没选的对象）。
    const plan = planTransformV8(this.#doc, {
      kind: 'translate',
      delta,
      targets: selected === undefined ? { all: true } : { memberIds: selected },
      mode: selected === undefined ? 'linked' : 'detach',
    })
    const label = selected === undefined ? '整体平移模型' : `平移 ${selected.length} 个构件`
    if (plan.blocked.length > 0) throw geometryMoveRejected(label, plan.blocked)
    if (!plan.changed) return emptyMoveCounts()
    this.#applyDocumentV7Command(label, plan.document, plan.changedMemberIds)
    return moveCountsOfTransform(plan.counts)
  }

  /**
   * **三维变换（P7.9 / P20）**：平移 / 旋转选中的构件、结点或连接——一条命令 = 一步撤销。
   *
   * ## 操作单位是 v7 的 joint，不是坐标簇
   *
   * 仓库内部文档是 v7（joints 一等实体），本命令直接在 `#doc` 上工作：
   * `targets` 可以是 `memberIds` / `linkIds` / `jointIds` / `points` / `all`，
   * 展开后得到 **joint id 集合**，再按 `mode` 决定每个 joint 上哪些引用跟着走
   * （{@link TransformMode} / 设计文档 §8.2）：
   *
   *  - `auto`：引用该 joint 的对象**全部**在选中集 → 整块刚性移动；只有部分 →
   *    只改选中对象的引用（共享 joint 被拆开）；joint 被显式选中 → 全部引用一起动；
   *  - `linked`：任一引用被选中 → 该 joint 上的全部引用一起动；
   *  - `detach`：只改选中对象的引用，未选中的留在原 joint。
   *
   * 共享 joint 被拆开时**未选中引用保留原 joint id**、选中引用拿到**新 joint id**
   * （`splitJoint` 的语义）：未选中构件不被拖动，非共享 joint 的 id 保持不变。
   * 一条命令只占一步撤销，撤销恢复**原 v7 文档本身**（joint id / 内部连接点
   * 逐字段稳定），重做复用同一条命令。
   *
   * ## 会重写什么
   *
   * 构件的 `joints` / `interiorJoints`、Link 构件的 `joints`、
   * `rigidLinks.master/slave`、支座的 `joint`、结点荷载 / 强制位移的 `joint`、
   * 编组的 `jointIds`，以及整根刚性旋转时的端部刚臂 `offsets`。
   *
   * ## 预检与回滚
   *
   * 写前用 v7 校验器比较**新引入**的 error（零长度构件 / 面退化 / 内部连接点
   * 偏离直线）：有则整条拒绝，文档与撤销栈都不变。只比较"新增"而不是"全部
   * error"，是为了让 editable 打开的坏文档也能被移动修好。
   *
   * ## 计数
   *
   * 见 {@link TransformCounts}（结点 / 构件 / 端点引用 / 连接 / 刚性连接 /
   * 孤立结点 / 组引用 / 拆开 / 合并）。
   *
   * @throws 命令非法 / 目标不存在 / 变换后新出现 error 时抛出（消息可操作）。
   */
  transformSelection(command: TransformCommand): TransformResult {
    const plan = planTransformV8(this.#doc, command)
    if (plan.blocked.length > 0) {
      throw transformRejected(transformCommandLabel(plan.kind, plan.counts), plan.blocked)
    }
    // 没有对象真的移动时不占撤销步（与 `moveJoint` / `translateMembers` 同口径）。
    if (!plan.changed) return { counts: plan.counts, warnings: plan.warnings }
    this.#applyDocumentV7Command(
      transformCommandLabel(plan.kind, plan.counts),
      plan.document,
      plan.changedMemberIds,
    )
    return { counts: plan.counts, warnings: plan.warnings }
  }

  /**
   * 预览一次变换（不写文档、不占撤销步、不发 `document-changed`）。
   *
   * UI 的"影响预览"读这一份：哪些结点会拆开、会不会与已有结点合并，都必须由
   * 与执行**同一个**判定给出（见 {@link previewTransform}）。
   */
  previewTransform(command: TransformCommand): TransformPreview {
    return previewTransform(this.#doc, command)
  }

  /**
   * **复制（clone，P7.10）**——选中构件 / 连接生成**新 id** 的副本，原件不动。
   *
   * ## 一条命令 = 一步撤销
   *
   * 整个复制（构件 + 连接 + 支座 + 复制到荷载样式里的荷载条目）拼在一份新 v7
   * 文档里、由**一个** `defineCommand` 写入；撤销整体恢复旧文档（含 `nextId` /
   * `nextJointId`），重做重放同一条命令。失败（参数非法 / 新引入文档 error）在
   * 写入前抛出，文档与撤销栈都没有变化。
   *
   * ## 构件与结点都走文档水位线
   *
   * 构件、连接从文档级 `nextId` 顺序发号（`allocateEntityId`）；副本的
   * 每个映射坐标从 `nextJointId` 发**新 joint id**（同一批复制内完全重合的
   * 坐标复用同一个新 joint，共享端点的多根构件继续共享身份）。副本**不复用**
   * 原文档的 joint——否则零偏移复制会让副本与原件的端点变成同一个结点。
   * 荷载条目没有 id（`LoadPattern.loads` 按下标寻址），副本追加到**同一荷载
   * 样式**末尾，pattern 引用不变。
   *
   * ## 会复制什么、跳过什么
   *
   *  - 构件：`joints` / `interiorJoints` 引用、kind、截面 / 材料引用、名称（自动加
   *    `-副本` / `-副本k` 后缀并避让重名）、beta、刚臂偏移、释放、细分、面行为、
   *    变截面、塑性铰、origin 全部原样复制；旋转复制时刚臂偏移作为全局向量一起转；
   *  - 连接：仅当**两端**都落在该份副本的几何里才复制；只有一端 → 跳过并计入
   *    `skippedLinks`（不静默丢弃，warning 会说明）；
   *  - 支座 / 局部坐标系 / 附加质量：随副本结点一起复制（属性随结点走）；
   *    `copySupports` 控制支座与附加质量，关掉时副本是自由结点且不带质量；
   *  - 荷载：引用副本构件的条目复制到同一荷载样式（结点锚点换成副本 joint，
   *    构件锚点换成副本构件 id）；`copyLoads` 缺省 true；
   *  - 编组：`addToGroups` 缺省 false；true 时副本保留原 `groupIds`。
   *
   * ## 预检与回滚
   *
   * 写前用 v7 校验器比较**新引入**的 error（零长度 / 几何退化 / 引用悬空）：
   * 有则整条拒绝。只比较新增，坏文档里既有的 error 不会让复制莫名失败。
   *
   * @throws 参数非法 / 目标不存在 / 变换非法 / 复制后新出现 error 时抛出。
   */
  cloneSelection(command: CloneCommand): CloneResult {
    const plan = planCloneV7(this.#doc, command)
    if (plan.blocked.length > 0) {
      throw copyRejected(cloneCommandLabel(plan.counts), plan.blocked)
    }
    // 没有生成任何对象（例如只选了连接、两端都不在副本集合内）不占撤销步。
    if (!plan.changed) return { counts: plan.counts, warnings: plan.warnings }
    this.#assertNextIdFresh()
    const before = this.#doc
    const createdIds = [...plan.createdMemberIds]
    this.#runCommand(
      defineCommand(cloneCommandLabel(plan.counts), () => {
        this.#setV7(plan.document)
        this.#afterMemberV8Edit(createdIds, true)
        return () => {
          this.#setV7(before)
          this.#afterMemberV8Edit(createdIds, true)
        }
      }),
    )
    return { counts: plan.counts, warnings: plan.warnings }
  }

  /** 预览一次复制（不写文档、不占撤销步、不发事件）。 */
  previewClone(command: CloneCommand): ClonePreview {
    return previewClone(this.#doc, command)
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
    const plan = planArrayV7(this.#doc, command)
    const counts: ArrayCounts = { ...plan.counts, copies: plan.copies }
    if (plan.blocked.length > 0) {
      throw copyRejected(arrayCommandLabel(command.kind, counts), plan.blocked)
    }
    if (!plan.changed) return { counts, warnings: plan.warnings }
    this.#assertNextIdFresh()
    const before = this.#doc
    const createdIds = [...plan.createdMemberIds]
    this.#runCommand(
      defineCommand(arrayCommandLabel(command.kind, counts), () => {
        this.#setV7(plan.document)
        this.#afterMemberV8Edit(createdIds, true)
        return () => {
          this.#setV7(before)
          this.#afterMemberV8Edit(createdIds, true)
        }
      }),
    )
    return { counts, warnings: plan.warnings }
  }

  /** 预览一次阵列（不写文档、不占撤销步、不发事件）。 */
  previewArray(command: ArrayCommand): ArrayPreview {
    return previewArray(this.#doc, command)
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
   * 与复制共用 `planCopyV8`：一次扫描源集合、一次拼文档、一次预检；写入前只拦
   * **本次新引入**的 error，失败整条回滚（文档与撤销栈都不变）。
   *
   * @throws 参数非法 / 目标不存在 / 平面非法 / 目标是体块 / 新引入文档 error 时抛出。
   */
  mirrorCopySelection(command: MirrorCommand): MirrorResult {
    const plan = planMirrorV7(this.#doc, command)
    if (plan.blocked.length > 0) {
      throw copyRejected(mirrorCommandLabel(plan.counts), plan.blocked)
    }
    // 没有生成任何对象（例如只选了连接、两端都不在副本集合内）不占撤销步。
    if (!plan.changed) return { counts: plan.counts, warnings: plan.warnings }
    this.#assertNextIdFresh()
    const before = this.#doc
    const createdIds = [...plan.createdMemberIds]
    this.#runCommand(
      defineCommand(mirrorCommandLabel(plan.counts), () => {
        this.#setV7(plan.document)
        this.#afterMemberV8Edit(createdIds, true)
        return () => {
          this.#setV7(before)
          this.#afterMemberV8Edit(createdIds, true)
        }
      }),
    )
    return { counts: plan.counts, warnings: plan.warnings }
  }

  /** 预览一次镜像复制（不写文档、不占撤销步、不发事件）。 */
  previewMirrorCopy(command: MirrorCommand): MirrorPreview {
    return previewMirrorCopy(this.#doc, command)
  }

  /**
   * 修改构件截面引用——**可撤销**。
   *
   * 修改后立即标记该构件失效；受影响集合由依赖图算出。
   * 引用悬空 / 跨族时显式失败：文档校验能查出来，不该等到派生才炸。
   *
   * v8 的构件**没有材料引用**：材料由截面承载（frame / surface 在 parts 里，
   * solid 在 `SolidSection.materialId` 里），所以这里只改 `sectionId`。
   */
  setSection(id: number, sectionId: string | undefined): void {
    const member = this.memberV8(id)
    if (!member) throw new Error(`未知构件: ${id}`)
    if (sectionId !== undefined) {
      // 按构件 `kind` 选集合：把面截面 id 赋给框架构件在这里就被拒绝，
      // 不等校验、更不等求解（ADR-0059 的核心要求）。
      const category = sectionFamilyOfMemberKind(member.kind)
      if (category === undefined) {
        throw new Error(
          `构件 ${id}（${describeValue(member.kind)}）不引用截面；` +
            'link 的刚度只由 6 个对角刚度分量决定，请删除 sectionId 而不是给它赋值。',
        )
      }
      if (this.sectionById(category, sectionId) === undefined) {
        const otherFamily = (['frame', 'surface', 'solid', 'cable'] as const).find(
          (family) => family !== category && this.sectionById(family, sectionId) !== undefined,
        )
        const familyLabel = {
          frame: '框架截面',
          surface: '面截面',
          solid: '体块截面',
          cable: '索截面',
        } as const
        throw new Error(
          `构件 ${id}（${String(member.kind)}）不能引用` +
            (otherFamily === undefined
              ? `不存在的${familyLabel[category]} ${JSON.stringify(sectionId)}`
              : `${familyLabel[otherFamily]} ${JSON.stringify(sectionId)}`) +
            `：${familyLabel[category]}是唯一可用的族` +
            '（frame → frameSections，surface → surfaceSections，solid → solidSections，' +
            'cable → cableSections），' +
            '请先创建对应族的截面定义，或改引用到已有截面。',
        )
      }
    }
    if (member.sectionId === sectionId) return
    this.updateMemberV8(id, { sectionId: sectionId === undefined ? null : sectionId }, 'patch')
  }

  /**
   * 删除构件——可撤销。
   *
   * ## 两种模式（默认值已翻转）
   *
   * - **缺省 = 自动修正引用**：在同一条命令里删除构件、引用它的构件级荷载行
   *   （`line` / `surface` / `temperature` / `strain` / `face-pressure`）与时程
   *   工况 `spec.loads` 里的行；构件侧的编组成员关系随构件消失并计入汇总。
   *   这是用户要求的"删除时同时修正编组 / 荷载样式等其他对象的引用"，不再是
   *   "有引用就报错"。空荷载样式**保留**（删样式是另一个决定：它会让工况对
   *   样式的引用一起失效）。
   * - **`{ cascade: false }` = 显式拒绝**：任一引用存在就整条拒绝并逐条列出，
   *   不写文档、不占撤销步。供确认对话框"先看清单、用户点删除后才写"使用。
   *
   * **新产生的无约束孤立节点随删除清理**：被删构件端点 / 内部连接点若不再被
   * 任何构件引用，且没有支座、刚性连接、名称或局部坐标系，会在同一命令里删除；
   * 带支座 / 刚性连接等约束、或已有孤立节点保留（joint id 是持久身份）。
   * 被清理节点若带节点荷载 / 编组节点成员，按删结点同一口径一起剥离。
   *
   * @returns 本次顺带移除了哪些引用（无级联时是 `{patternLoads:[],timeSeriesLoads:[]}`）。
   */
  removeMember(id: number, options: RemoveMemberOptions = {}): MemberCascadeRemoval {
    const member = this.memberV8(id)
    if (!member) throw new Error(`未知构件: ${id}`)
    return this.#removeMembersNormalized([id], options, [id])
  }

  /**
   * 批量删除构件——**一次派生、一步撤销**。
   *
   * 逐根 `removeMember` 的成本是 N 次全量 `derive()`（10 万构件实测约 1.8 s/根），
   * 撤销再逐根 revert 又是一遍；批量原语把"算删后文档"与"写文档"分开，派生只
   * 发生在命令执行 / 撤销各一次。
   *
   * ## 语义与 `removeMember` 保持一致
   *
   * - **归一化**：去重、保序、只认正整数（非整数 / 0 / 负数 / `NaN` 直接忽略）；
   *   归一化后为空 → 返回空汇总，**不占撤销步**。
   * - **缺 id**：任一 id 不在文档里 → 抛错并列出全部缺失 id；文档与撤销栈不变。
   * - **缺省自动修正**：一次构造删后文档——members 一次 filter，patterns /
   *   loadCases 用 id 集合各扫一遍，剥离指向这批构件的荷载行；空样式保留。
   *   构件的编组成员关系随构件消失（v7 成员关系只存构件侧），组 id 进汇总。
   * - **`cascade: false`**：任一构件仍有荷载引用 → 抛与单条删除同款错误（按输入
   *   顺序报**第一根**有引用的构件）；文档与撤销栈不变。
   * - **一步撤销**：整份 `before` / `after` 文档各存一份，撤销一次即逐字段恢复。
   *
   * @returns 汇总的级联清单：按输入 id 顺序拼接，每根内部保持文档顺序。
   */
  removeMembers(
    ids: readonly number[],
    options: RemoveMemberOptions = {},
  ): MemberCascadeRemoval {
    const normalized = normalizeRemovalIds(ids)
    if (normalized.length === 0) return emptyCascadeRemoval()

    const memberById = new Map(this.#doc.members.map((member) => [member.id, member] as const))
    const missing = normalized.filter((id) => !memberById.has(id))
    if (missing.length > 0) {
      throw new Error(
        `未知构件: ${missing.join('、')}（批量删除未写入任何构件；` +
          '请从 ids 中去掉已不存在的构件，或刷新文档后重试）。',
      )
    }
    return this.#removeMembersNormalized(normalized, options, [])
  }

  /**
   * 构件删除的唯一实现（单条 / 批量共用）。
   *
   * `affectedIds` 只影响 `#applyDocumentV7Command` 里"写完后给哪些构件标脏"：
   * 单条删除精确标脏那一根；批量删除整份派生已经重建依赖图，不需要逐根再标。
   */
  #removeMembersNormalized(
    normalized: readonly number[],
    options: RemoveMemberOptions,
    affectedIds: readonly number[],
  ): MemberCascadeRemoval {
    const before = this.#doc
    const targetIds = new Set(normalized)
    const reports = collectMemberReferencesMany(before, targetIds)
    const cascade = options.cascade !== false

    // 显式拒绝模式：先把**所有**引用校验完再决定写不写，避免"删了前几根"。
    if (!cascade) {
      for (const id of normalized) {
        const report = reports.get(id)
        if (report === undefined || report.total === 0) continue
        const member = before.members.find((candidate) => candidate.id === id)
        if (member === undefined) continue
        throw new Error(this.#memberReferenceMessage(id, member, report))
      }
    }

    const removedMembers = before.members.filter((member) => targetIds.has(member.id))
    // v7 的编组成员关系存在构件侧：删构件即解除，不需要改写 groups。
    const groups = memberGroupIdsOf(removedMembers)

    const afterMembers: ProjectDocumentV8 = {
      ...before,
      members: before.members.filter((member) => !targetIds.has(member.id)),
      // 无论哪种模式都执行剥离：拒绝模式下能走到这里说明没有荷载引用，剥离是空操作。
      patterns: stripPatternLoadReferencesForMembersV8(before.patterns, targetIds),
      loadCases: stripTimeSeriesReferencesForMembers(before.loadCases, targetIds),
    }
    // 删除构件后，被删构件新留下的无约束孤立节点在同一命令里清掉
    // （带支座 / 刚性连接 / 名称 / 局部坐标系的受保护节点保留）。
    const removed = pruneOrphanJointsAfterMemberRemoval(afterMembers, removedMembers).document

    // 汇总按输入 id 顺序拼接，每根内部按文档顺序（与逐根 removeMember 再拼接一致）。
    const summary: {
      patternLoads: { patternId: number; loadIndex: number }[]
      timeSeriesLoads: { caseName: string; loadIndex: number; dof: number | string }[]
      groups?: number[]
    } = { patternLoads: [], timeSeriesLoads: [] }
    for (const id of normalized) {
      const report = reports.get(id)
      if (report === undefined) continue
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
    if (groups.length > 0) summary.groups = groups

    const cascaded = cascadeRemovalCount(summary)
    const label =
      normalized.length === 1
        ? `删构件 ${normalized[0]}${cascaded > 0 ? `（含 ${cascaded} 处引用）` : ''}`
        : `删构件 ${normalized.length} 根${cascaded > 0 ? `（含 ${cascaded} 处引用）` : ''}`
    this.#applyDocumentV7Command(label, removed, affectedIds)
    return summary
  }

  /**
   * 拒绝删除时的一条**可操作**消息：列全引用者，并按引用**种类**给出下一步。
   *
   * v7 里引用构件的是荷载样式行与时程荷载；支座锚 joint，不在此列。
   */
  #memberReferenceMessage(
    id: number,
    member: DocumentMemberV8,
    report: MemberReferenceReport,
  ): string {
    const labels = [
      ...report.patternLoads.map((reference) => reference.label),
      ...report.timeSeriesLoads.map((reference) => reference.label),
    ]
    return (
      `构件 ${id}（${member.name ?? member.kind}）仍被 ${report.total} 处引用：` +
      `${labels.join('、')}。请先删除这些荷载，或把荷载改到别的构件，再删除该构件；` +
      '也可以在界面里选择「删除（含引用）」，一次删掉构件与这些引用（单步撤销）。'
    )
  }

  /**
   * 在构件的比例位置 `at`（0–1，i→j）**打断**一根框架构件——一条命令、一步撤销。
   *
   * 这是「跨内集中力」的存储底座：产品变通是在荷载位置把构件一分为二、
   * 再用既有结点荷载表达集中力。因此打断必须**先把所有引用迁移到正确的段**，
   * 否则荷载 / 支座会随几何变化静默跑到另一段上。
   *
   * ## v7 语义
   *
   *  - 在打断点**新建一个 joint**（不按坐标吸附：打断点与既有结点重合会让两段
   *    共用身份，等于没有打断）；`joints[0] → newJoint` 留在原构件 id，
   *    `newJoint → joints[1]` 拿新构件 id；
   *  - 支座 / 结点荷载锚在 joint 上：原 j 端支座留在原 j joint（第二段仍以它为
   *    j 端），不需要迁移；i 端同理；
   *  - 线荷载按位置拆分（`q(at)` 线性插值）；温度 / 应变两段同值；
   *  - 施工阶段 `activates` / `deactivates` 里的原 id 替换成 `[原 id, 新 id]`；
   *    时程荷载的 `j` 端改锚第二段；
   *  - 内部连接点按参数 t 分到两段（打断点处不保留 interior 身份）。
   *
   * ## 显式拒绝（不静默降级）
   *
   * 变截面 `taper`、`segments > 1`、非框架构件、`at` 不在 0–1 开区间、
   * 打断点与端点落在结点容差内——都抛可操作错误，失败时文档不变。
   */
  splitMember(memberId: number, at: number): SplitMemberResult {
    const member = this.memberV8(memberId)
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
    const firstJointId = member.joints[0]
    const lastJointId = member.joints[member.joints.length - 1]
    const start = firstJointId === undefined ? undefined : this.getJoint(firstJointId)
    const finish = lastJointId === undefined ? undefined : this.getJoint(lastJointId)
    if (firstJointId === undefined || lastJointId === undefined || start === undefined || finish === undefined || member.joints.length !== 2) {
      throw new Error(
        `构件 #${String(memberId)} 的端点读不出来（joints 必须恰好 2 个且都存在），无法打断：` +
          '请先修正几何。',
      )
    }
    const point: Point3 = [
      start.coords[0] + (finish.coords[0] - start.coords[0]) * at,
      start.coords[1] + (finish.coords[1] - start.coords[1]) * at,
      start.coords[2] + (finish.coords[2] - start.coords[2]) * at,
    ]
    if (nodeKey(point) === nodeKey(start.coords) || nodeKey(point) === nodeKey(finish.coords)) {
      throw new Error(
        `打断位置 at=${String(at)} 与构件 #${String(memberId)} 的端点落在结点容差` +
          `（${String(NODE_SNAP_TOLERANCE)} m）内，会得到零长度构件：` +
          '端点处请直接施加端部结点荷载，不要打断。',
      )
    }

    const before = this.#doc
    let newMemberId = 0
    let newJointId = 0
    this.#runCommand(
      defineCommand(`打断构件 ${String(memberId)}`, () => {
        const current = this.#doc
        const allocation = allocateEntityId(current)
        newMemberId = allocation.id
        if (!Number.isInteger(current.nextJointId) || current.nextJointId < 1) {
          throw new Error(
            `文档的结点 id 计数器 nextJointId=${describeValue(current.nextJointId)} 不是正整数；` +
              '据此分配会发出不可用的编号。请把 nextJointId 修成当前最大结点编号 + 1。',
          )
        }
        newJointId = current.nextJointId
        const splitJoint: Joint = { id: newJointId, coords: point }
        const {
          id: _id,
          joints: _joints,
          interiorJoints,
          name: originalName,
          releases,
          offsets,
          plasticHinge,
          ...rest
        } = member
        const secondName = splitMemberName(current.members, member, allocation.id)
        // 内部连接点按参数 t 分到两段；打断点本身不是 interior 身份。
        const firstInterior: number[] = []
        const secondInterior: number[] = []
        const jointById = new Map(current.joints.map((joint) => [joint.id, joint] as const))
        for (const interiorId of interiorJoints ?? []) {
          const interior = jointById.get(interiorId)
          if (interior === undefined) continue
          const t =
            ((interior.coords[0] - start.coords[0]) * (finish.coords[0] - start.coords[0]) +
              (interior.coords[1] - start.coords[1]) * (finish.coords[1] - start.coords[1]) +
              (interior.coords[2] - start.coords[2]) * (finish.coords[2] - start.coords[2])) /
            Math.max(
              1e-30,
              (finish.coords[0] - start.coords[0]) ** 2 +
                (finish.coords[1] - start.coords[1]) ** 2 +
                (finish.coords[2] - start.coords[2]) ** 2,
            )
          if (t < at) firstInterior.push(interiorId)
          else secondInterior.push(interiorId)
        }
        const first: DocumentMemberV8 = {
          ...rest,
          id: memberId,
          joints: [firstJointId, newJointId],
          ...(firstInterior.length === 0 ? {} : { interiorJoints: firstInterior }),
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
        const second: DocumentMemberV8 = {
          ...rest,
          id: allocation.id,
          joints: [newJointId, lastJointId],
          ...(secondInterior.length === 0 ? {} : { interiorJoints: secondInterior }),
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
        const members: DocumentMemberV8[] = []
        for (const candidate of current.members) {
          if (candidate.id === memberId) members.push(first, second)
          else members.push(candidate)
        }
        const patterns = current.patterns.map((pattern) => ({
          ...pattern,
          loads: pattern.loads.flatMap((load) =>
            splitLoadForMemberV8(load, memberId, allocation.id, at),
          ),
        }))
        const loadCases = current.loadCases.map((loadCase) =>
          splitCaseReferences(loadCase, memberId, allocation.id),
        )
        this.#setV7({
          ...current,
          nextId: allocation.nextId,
          nextJointId: newJointId + 1,
          joints: [...current.joints, splitJoint],
          members,
          patterns,
          loadCases,
        })
        this.#refreshAfterV7MemberEdit([memberId, allocation.id])
        return () => {
          this.#setV7(before)
          this.#refreshAfterV7MemberEdit([memberId, allocation.id])
        }
      }),
    )
    return { memberId, newMemberId, newJointId, point, ratio: at }
  }

  /* ─────────────────────── 结点（joints）一等实体 ─────────────────────── */

  /**
   * 全部结点（v7 的 `joints`，文档顺序）。
   *
   * Phase 2 起结点是**文档实体**：`id` 文档内唯一、删除不复用、独立水位线
   * `nextJointId`。构件只存对它们的引用（`#doc` 的 v7 形状）；消费者
   * （界面 / AI 工具 / 派生）直接读 `joints()` / `documentV8()`，不再有 v6 投影。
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
   * 引用某结点的全部文档实体（构件端点 / 构件内部连接点 / 结点荷载 / 编组 /
   * 刚性连接）。支座不是引用（删除结点即删除支座，ADR-0057 §6）。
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
   * 已删除的 v6 视图没有这个字段，所以它是从 v7 文档读的唯一口径（界面 / AI 工具用）。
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
   * `options.csys` / `options.support` 是 v7 的结点属性（ADR-0057 §6）：
   * 它们与结点**在同一条命令里**写进去（一步撤销），而不是"先建点再补属性"
   * 的两步操作——后者会在撤销栈里留下一个中间态。
   *
   * **吸附到已有结点时不改它的属性**：调用方要求的是"这个坐标上有个结点"，
   * 不是"把已有结点改造成我要的样子"；悄悄覆盖会让"新建"变成一个破坏性操作。
   *
   * 新结点还没有任何引用：它在 v7 文档里就是"没有被任何实体引用的 joint"
   * （派生口径的**孤立结点**），与点画锚点同一语义。
   */
  addJoint(
    coords: Point3,
    options: {
      readonly name?: string
      readonly csys?: LocalAxes
      readonly support?: JointSupport
    } = {},
  ): number {
    const point = assertJointCoords(coords, '新建结点')
    const existing = this.jointAt(point)
    if (existing !== undefined) return existing.id
    const name = options.name
    // 守卫与 `setJointCsys` / `setJointSupport` **同一份判据**：形状 / 单位 /
    // 正交 / 右手与力学规则不能有第二个口径，否则"新建时存得进去、改属性时
    // 存不进去"（或反过来）会变成两层结论。
    const csys = options.csys
    if (csys !== undefined) {
      this.#assertJointCsys(`新建结点 ${formatPoint(point)} 的局部坐标系`, csys)
    }
    const support = options.support
    if (support !== undefined) {
      this.#assertJointSupport(`新建结点 ${formatPoint(point)} 的支座`, support)
    }
    const id = this.#doc.nextJointId
    const joint: Joint = {
      id,
      coords: point,
      ...(typeof name === 'string' && name.trim() !== '' ? { name } : {}),
      ...(csys === undefined ? {} : { csys }),
      ...(support === undefined ? {} : { support }),
    }
    const next: ProjectDocumentV8 = {
      ...this.#doc,
      joints: [...this.#doc.joints, joint],
      nextJointId: id + 1,
    }
    // 新结点没有任何引用，不可能新引入文档 error（属性已经过入口守卫）：
    // 不做 O(M) 的 v7 校验。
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
    const next: ProjectDocumentV8 = {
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
   * 设置 / 清除一个结点的**支座属性**（ADR-0057 §6；一步撤销）。
   *
   * 支座不再是独立实体：它只是结点的一个属性，`undefined` = 自由结点。
   * 力学判据复用 {@link #assertSupportMechanics}（与校验器 / 派生同一份），
   * 锚点就是 joint 本身，因此不需要旧 `#assertSupportV7Definition` 的
   * "joint 是否存在 / 结点上是否已有支座"检查——一个结点至多一个 `support`
   * 由数据结构保证，不存在"同结点两条支座"的状态。
   *
   * 写命令而不是直接改对象：撤销 / 重做必须能重放 support（generate-frame 的
   * 一次生成 = 一步撤销，重做要重建出同样的结点支座）。这里显式标脏结果：
   * 支座不改变单元几何，走 `#applyJointCommand` 的"无构件受影响不重派生"路径
   * 会让依赖图忘记结果已变。撤销时同样标脏，避免读路径拿到旧 IR。
   */
  setJointSupport(id: number, support: JointSupport | undefined): void {
    const joint = this.#requireJoint(id, '设置结点支座')
    if (support !== undefined) this.#assertJointSupport(`结点 ${id} 的支座`, support)
    // 无变化不占撤销步：生成器会对同一批结点重复调用 setJointSupport 的路径
    // （例如重复生成）不应在撤销栈里留下空命令。
    if (jointAttributeKey(joint.support) === jointAttributeKey(support)) return
    const label =
      support === undefined
        ? `清除结点 ${id} 的支座`
        : `设置结点 ${id} 的支座（${String(support.preset)}）`
    this.#writeJointAttributes(id, { csys: joint.csys, support, mass: joint.mass }, label)
  }

  /**
   * 设置 / 清除一个结点的**局部坐标系**（ADR-0057 §6；一步撤销）。
   *
   * `csys` 同时决定三组分量的含义（ADR-0057 §2）：`support.fixed / springs /
   * settlement`、`NodalLoadV7.components`、`DisplacementLoadV7.components`。
   * 因此它不是"一个显示属性"：换轴 = 换输入，必须走命令、让结果失效
   * （{@link #invalidateResult}），否则界面会拿旧 IR 当成新模型的答案。
   *
   * 形状 / 单位 / 正交 / 右手守卫与校验器 `joint-csys-*` 系列**同一份**
   * （{@link #assertJointCsys}）：两层用不同容差会出现"存得进去、打不开"。
   */
  setJointCsys(id: number, csys: LocalAxes | undefined): void {
    const joint = this.#requireJoint(id, '设置结点局部坐标系')
    if (csys !== undefined) this.#assertJointCsys(`结点 ${id} 的局部坐标系`, csys)
    if (jointAttributeKey(joint.csys) === jointAttributeKey(csys)) return
    const label =
      csys === undefined
        ? `清除结点 ${id} 的局部坐标系`
        : `设置结点 ${id} 的局部坐标系`
    this.#writeJointAttributes(id, { csys, support: joint.support, mass: joint.mass }, label)
  }

  /**
   * 设置 / 清除一个结点的**附加集中质量**（一步撤销）。
   *
   * 6 个分量 `[mX, mY, mZ, rX, rY, rZ]`（kg / kg·m²）；`undefined` = 清除。
   * 与支座 / 弹簧一样是结点属性：只对这一条 joint 生效，对所有需要质量矩阵
   * 的工况（模态 / 时程 / 反应谱）生效。质量影响求解结果，写入后必须让旧
   * 结果过期（{@link #invalidateResult}）。
   *
   * 判据与文档校验 / IR 校验共用 {@link jointMassIssues}：6 个有限非负数、
   * 至少一个非零；全零会被拒绝而不是静默存成"没有质量"。
   */
  setJointMass(id: number, mass: SixDof | undefined): void {
    const joint = this.#requireJoint(id, '设置结点附加质量')
    if (mass !== undefined) this.#assertJointMass(`结点 ${id} `, mass)
    // 拷贝成全新的 6 元组并把 -0 规范为 0：调用方事后修改原数组不能污染文档快照或撤销栈。
    const cloned: SixDof | undefined =
      mass === undefined
        ? undefined
        : [
            mass[0] === 0 ? 0 : mass[0],
            mass[1] === 0 ? 0 : mass[1],
            mass[2] === 0 ? 0 : mass[2],
            mass[3] === 0 ? 0 : mass[3],
            mass[4] === 0 ? 0 : mass[4],
            mass[5] === 0 ? 0 : mass[5],
          ]
    if (jointAttributeKey(joint.mass) === jointAttributeKey(cloned)) return
    const label =
      cloned === undefined ? `清除结点 ${id} 的附加质量` : `设置结点 ${id} 的附加质量`
    this.#writeJointAttributes(
      id,
      { csys: joint.csys, support: joint.support, mass: cloned },
      label,
    )
  }

  /**
   * 设置 / 清除一个结点的**显示名称**（一步撤销）。
   *
   * 名称只用于显示与溯源，**不参与计算**：它不进 IR，也不改变任何引用，
   * 因此这里**不**调用 `#invalidateResult` —— 改名不该让已算结果过期
   * （与 `setJointSupport` / `setJointCsys` 的差别正在于此：那两个改的是输入）。
   *
   * `undefined` 或空串 = 清除名称；无变化时不占撤销步（界面重复提交同名不该
   * 在撤销栈里留空命令）。
   */
  setJointName(id: number, name: string | undefined): void {
    const joint = this.#requireJoint(id, '设置结点名称')
    const normalized = name === undefined || name.trim() === '' ? undefined : name
    if (joint.name === normalized) return
    const next: ProjectDocumentV8 = {
      ...this.#doc,
      joints: this.#doc.joints.map((candidate) =>
        candidate.id === id
          ? {
              id: candidate.id,
              coords: candidate.coords,
              ...(normalized === undefined ? {} : { name: normalized }),
              ...(candidate.csys === undefined ? {} : { csys: candidate.csys }),
              ...(candidate.support === undefined ? {} : { support: candidate.support }),
              ...(candidate.mass === undefined ? {} : { mass: candidate.mass }),
            }
          : candidate,
      ),
    }
    const label =
      normalized === undefined ? `清除结点 ${id} 的名称` : `重命名结点 ${id} → ${normalized}`
    this.#applyJointCommand(label, next, [])
  }

  /**
   * 把结点的 **`csys` + `support` + `mass` 三个属性整体写成给定值**（一步撤销）。
   *
   * 调用方给出属性的**最终值**（`undefined` = 没有该属性），而不是补丁：
   * 整体给的语义比"补丁 + 是否缺键"少一层解释，
   * 也不会出现"清空一个属性时把另一个顺手抹掉"。
   *
   * 写入后显式 {@link #invalidateResult}：三者都不改变单元几何，但都改变
   * 输入（约束方向 / 荷载方向），结果必须失效——"编辑一次"与"结果过期一次"
   * 是同一个动作。
   */
  #writeJointAttributes(
    id: number,
    attributes: {
      readonly csys: LocalAxes | undefined
      readonly support: JointSupport | undefined
      readonly mass: SixDof | undefined
    },
    label: string,
  ): void {
    const next: ProjectDocumentV8 = {
      ...this.#doc,
      joints: this.#doc.joints.map((candidate) =>
        candidate.id === id
          ? {
              id: candidate.id,
              coords: candidate.coords,
              ...(candidate.name === undefined ? {} : { name: candidate.name }),
              ...(attributes.csys === undefined ? {} : { csys: attributes.csys }),
              ...(attributes.support === undefined ? {} : { support: attributes.support }),
              ...(attributes.mass === undefined ? {} : { mass: attributes.mass }),
            }
          : candidate,
      ),
    }
    const before = this.#doc
    this.#runCommand(
      defineCommand(label, () => {
        this.#setV7(next)
        this.#invalidateResult()
        return () => {
          this.#setV7(before)
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 删除一个结点（一步撤销；单条 = 批量的特例，见 {@link removeJoints}）。
   *
   * 缺省**自动修正**非构件引用（本次行为变更，用户要求）：节点荷载 / 强制位移行、
   * 编组节点成员、一端落在该结点上的刚性连接、时程荷载里指向该结点的行都在
   * 同一条命令里清掉。构件的端点 / 内部连接点**仍然拦删除**：构件离不开它的
   * 结点，自动删结点就会连带删构件（以及构件上的荷载），那是请求没有授权的
   * 破坏性动作；要删构件请显式删构件，或先用 joinJoints 合并 / 改几何。
   *
   * **支座不拦删除**（ADR-0057 §6）：支座是结点属性，删除结点即删除支座，
   * 不需要先清一条本来就会跟着消失的约束。
   *
   * @returns 本次顺带移除了哪些引用（无级联时空汇总）。
   * @throws 结点不存在、被构件引用、或 `cascade:false` 时仍有引用。
   */
  removeJoint(id: number, options: RemoveJointOptions = {}): MemberCascadeRemoval {
    this.#requireJoint(id, '删除结点')
    return this.#removeJointsNormalized([id], options)
  }

  /**
   * 批量删除结点——**一次文档扫描、一步撤销**。
   *
   * 逐 id 调 `removeJoint` 的成本是 N 次全量文档扫描 + N 步撤销；批量原语把
   * "算删后文档"与"写文档"分开：一次扫描 `members / patterns / groups /
   * rigidLinks / loadCases`，一条命令写入，撤销一次逐字段恢复。
   *
   * ## 语义
   *
   * - **归一化**：去重、保序、只认正整数（非整数 / 0 / 负数 / `NaN` 忽略）；
   *   归一化后为空 → 返回空汇总，**不占撤销步**。
   * - **缺 id**：任一 id 不在文档里 → 抛错并一次列全；文档与撤销栈不变。
   * - **缺省自动修正**：`groups[].jointIds` 移除目标 id（空成员数组合并成省略
   *   字段）；`patterns[].loads` 里锚在目标结点上的节点荷载 / 强制位移行删除；
   *   `rigidLinks` 一端命中的整条删除（`notes` 说明删了哪条、哪一端）；
   *   `loadCases[].spec.loads[].target` 若带 `joint` 命中的行删除（当前契约
   *   施加点是构件端点，正常文档不命中，见 {@link stripTimeSeriesJointReferences}）。
   * - **构件引用仍然拒绝**：构件端点 / 内部连接点命中时整批拒绝并列出（见上）。
   * - **`cascade:false`**：任何引用（含上面会自动修正的几类）都拒绝并列全，
   *   供确认对话框先给清单。
   * - **一步撤销**：整份 `before` / `after` 文档各存一份。
   *
   * @returns 汇总：按文档顺序列出被剥离的荷载行 / 组 / 刚性连接与 notes。
   * @throws 任一目标结点不存在、被构件引用，或 `cascade:false` 时仍有引用。
   */
  removeJoints(
    ids: readonly number[],
    options: RemoveJointOptions = {},
  ): MemberCascadeRemoval {
    const normalized = normalizeRemovalIds(ids)
    if (normalized.length === 0) return emptyCascadeRemoval()

    const present = new Set(this.#doc.joints.map((joint) => joint.id))
    const missing = normalized.filter((id) => !present.has(id))
    if (missing.length > 0) {
      throw new Error(
        `未知结点: ${missing.join('、')}（批量删除未写入任何结点；` +
          '请从 ids 中去掉已不存在的结点，或刷新文档后重试）。',
      )
    }
    return this.#removeJointsNormalized(normalized, options)
  }

  /**
   * 结点删除的唯一实现（单条 / 批量共用）。
   *
   * 扫描次数与批量大小无关：构件端点 / 内部连接点、荷载样式、编组、刚性连接、
   * 时程工况各扫一遍，`targetIds` 是 Set，命中判断 O(1)。逐 id 调
   * `#jointReferenceSites` 是 O(ids × 文档)，1000 结点 / 10 万构件下会把删除
   * 拖到分钟级——这正是"批量删除要优化性能"要避免的。
   */
  #removeJointsNormalized(
    normalized: readonly number[],
    options: RemoveJointOptions,
  ): MemberCascadeRemoval {
    const before = this.#doc
    const targetIds = new Set(normalized)
    const sites = this.#jointReferenceSitesFor(targetIds)
    const memberSites = sites.filter(
      (site) => site.kind === 'member-endpoint' || site.kind === 'member-interior',
    )
    const otherSites = sites.filter(
      (site) => site.kind !== 'member-endpoint' && site.kind !== 'member-interior',
    )
    const cascade = options.cascade !== false

    // 构件引用无法"自动修正"：构件不能没有结点。这是与构件删除不同的边界，
    // 必须在写入前整批拒绝（消息里同时说明非构件引用会被默认自动清掉）。
    if (memberSites.length > 0) {
      throw new Error(
        this.#jointMemberReferenceMessage(normalized, memberSites, otherSites, cascade),
      )
    }
    if (!cascade && otherSites.length > 0) {
      throw new Error(this.#jointReferenceMessage(normalized, otherSites))
    }

    const groupStrip = stripGroupJointReferences(before.groups, targetIds)
    const loadStrip = stripJointLoadReferences(before.patterns, targetIds)
    const linkStrip = stripRigidLinksForJoints(before.rigidLinks ?? [], targetIds)
    const caseStrip = stripTimeSeriesJointReferences(before.loadCases, targetIds)

    const next: ProjectDocumentV8 = {
      ...before,
      joints: before.joints.filter((joint) => !targetIds.has(joint.id)),
      groups: groupStrip.groups,
      patterns: loadStrip.patterns,
      loadCases: caseStrip.loadCases,
      ...(linkStrip.removed.length === 0
        ? {}
        : { rigidLinks: linkStrip.rigidLinks }),
    }

    const summary: {
      patternLoads: { patternId: number; loadIndex: number }[]
      timeSeriesLoads: { caseName: string; loadIndex: number; dof: number | string }[]
      groups?: number[]
      rigidLinks?: number[]
      notes?: string[]
    } = {
      patternLoads: [...loadStrip.removed],
      timeSeriesLoads: [...caseStrip.removed],
    }
    if (groupStrip.touched.length > 0) summary.groups = sortedUniqueIds(groupStrip.touched)
    if (linkStrip.removed.length > 0) {
      summary.rigidLinks = sortedUniqueIds(linkStrip.removed)
      summary.notes = [...linkStrip.notes]
    }

    const cascaded = cascadeRemovalCount(summary)
    const label =
      normalized.length === 1
        ? `删除结点 ${normalized[0]}${cascaded > 0 ? `（含 ${cascaded} 处引用）` : ''}`
        : `删除结点 ${normalized.length} 个${cascaded > 0 ? `（含 ${cascaded} 处引用）` : ''}`
    // 非构件引用被剥离时输入（荷载 / 约束 / MPC）变了：结果必须失效。
    // 纯删孤立结点（无任何引用）不派发派生——它不进分析 IR，派生是白付的 O(M)。
    this.#applyJointCommand(label, next, [], cascaded > 0)
    return summary
  }

  /**
   * 被构件引用时的拒绝消息：点名**阻断删除**的构件引用，并说明其余引用在缺省
   * 模式会被自动清掉（`cascade:false` 时全部拒绝）。
   *
   * 为什么把非构件引用也列出来：用户下一步要么先改构件几何再重试（那时自动
   * 修正会发生），要么改用 `cascade:false` 看完整清单——两种情况下知道"哪些
   * 引用不拦删除"都能避免白跑一次。
   */
  #jointMemberReferenceMessage(
    ids: readonly number[],
    memberSites: readonly JointReferenceSite[],
    otherSites: readonly JointReferenceSite[],
    cascade: boolean,
  ): string {
    const target =
      ids.length === 1 ? `结点 ${ids[0]}` : `这批结点（${ids.join('、')}）`
    return (
      `${target} 仍被 ${memberSites.length} 处构件引用：${memberSites.map((site) => site.label).join('、')}。` +
      '构件不能没有它的结点：自动删结点必须连带删构件（以及构件上的荷载），' +
      '那是本次请求没有授权的破坏性动作。请先用 joinJoints 合并结点、改构件几何，' +
      '或显式删除这些构件，再删除结点。' +
      (otherSites.length === 0
        ? ''
        : (cascade
            ? `另有 ${otherSites.length} 处非构件引用（${otherSites
                .map((site) => site.label)
                .join('、')}）会在删除结点时（缺省自动修正）一并清掉。`
            : `另有 ${otherSites.length} 处引用：${otherSites
                .map((site) => site.label)
                .join('、')}。`)) +
      '本次没有改动文档，也没有占用撤销步。'
    )
  }

  /** `cascade:false` 且有引用时的旧口径消息：列全引用并拒绝，不写文档。 */
  #jointReferenceMessage(ids: readonly number[], sites: readonly JointReferenceSite[]): string {
    const target =
      ids.length === 1 ? `结点 ${ids[0]}` : `这批结点（${ids.join('、')}）`
    return (
      `${target} 仍被 ${sites.length} 处引用：${sites.map((site) => site.label).join('、')}。` +
      '删除它会让这些引用悬空。' +
      '请先删除 / 改锚这些引用（构件端点用 joinJoints 合并或改引其它结点，' +
      'T 形连接用 removeInteriorJoint 断开），或省略 cascade:false 交给默认的自动修正；' +
      '本次没有改动文档，也没有占用撤销步。'
    )
  }

  /**
   * **合并两个结点**：把 `source` 并入 `target`（保留 `target` 的 id 与坐标），
   * 所有对 `source` 的引用改引 `target`，`source` 删除——一条命令、一步撤销。
   *
   * 重映射范围：构件端点（`members[].joints`）、构件内部连接点
   * （`interiorJoints`）、结点荷载 / 强制位移、编组节点成员（`jointIds`）、
   * 刚性连接 master / slave。**支座不在其中**（ADR-0057 §6）：支座是结点属性，
   * 它是"结点被合并"这件事的一部分，见下面的属性合并规则。
   *
   * ## 结点属性（`support` / `csys`）的合并规则
   *
   * 合并是"两个结点变成一个"，但两个结点各自可能带着支座 / 局部系。规则只有
   * 三条，都是为了让结果**不悄悄丢掉一个约束**：
   *  1. `target` 没有 → 继承 `source` 的（这条约束本来就是附件，没必要让用户
   *     先搬一次）；
   *  2. 两者都有且**逐字段相同** → 视为同一个，保留 `target` 的；
   *  3. 两者都有且不同 → **整批拒绝**：合并会丢掉一个支座 / 一套局部系。
   *     让用户先决定留哪一个（清掉 / 改成一致），而不是替他在两条物理上不同
   *     的约束里选一条。
   *
   * 合并会**新引入文档 error** 时同样整批拒绝（不写半截文档）：同构件两端合并成
   * 零长度构件、构件内重复 joint、内部连接点落到端点、刚性连接两端变同一个
   * 结点等。错误消息逐条列出原因。
   *
   * @throws `source` / `target` 不存在、相同，属性冲突，或合并后会出现新的
   *         error 时抛出；失败时文档与撤销栈都不变。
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
    const mergedAttributes = mergeJointAttributes(keep, drop)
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
    const next: ProjectDocumentV8 = {
      ...this.#doc,
      joints: this.#doc.joints
        .filter((joint) => joint.id !== source)
        .map((joint) => (joint.id === target ? mergedAttributes : joint)),
      members: nextMembers,
      groups: nextGroups,
      patterns: nextPatterns,
      ...(nextRigidLinks === undefined ? {} : { rigidLinks: nextRigidLinks }),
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
   * （坐标相同、id 不同），返回新建的 joint id 与属性说明（一步撤销）。
   *
   * 引用点 = 构件的每个端点引用 + 每个内部连接点引用。**第一个**引用点保留原
   * joint（因此支座 / 荷载 / 编组 / 刚性连接仍然指向它）；其余引用点各拿一个新
   * joint。这正是"两根梁在柱顶共用一个结点，现在要把其中一根从这里断开"的语义：
   * 断开后移动一根梁不会带走另一根。
   *
   * ## 新结点不继承 `support` / `csys`
   *
   * 支座与局部坐标系是**原来那个结点**的属性（ADR-0057 §6）：拆分只把"身份"
   * 分开，没有产生"第二个支座"的物理依据。让新结点继承 `support` 会凭空多一个
   * 约束（模型从静定变超静定，或反力凭空多一份）；继承 `csys` 则会给一个没有
   * 任何约束的结点硬塞一套局部轴，让后续在它上面加的荷载按一个用户没定义过的
   * 坐标系解释。需要新结点也有支座 / 局部系时，显式 `setJointSupport` /
   * `setJointCsys` 一次——那也是可撤销、可见的一步。
   *
   * 坐标不变、只改身份，所以几何不变（拆出来的 joint 仍落在同一坐标），派生仍
   * 会得到两个同坐标结点（这正是拆分的分析意义）。引用点少于 2 个时没有可拆的
   * 东西，返回空 `created` + 说明、不占撤销步。
   *
   * @throws 结点不存在时抛出。
   */
  splitJoint(id: number): SplitJointResult {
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
    // 属性说明恒给：用户需要知道这条命令没有搬动任何属性。只有原结点真的带着
    // 属性时才点名，否则会变成一条没有信息量的模板话。
    const attributeParts: string[] = []
    if (shared.support !== undefined) attributeParts.push('支座')
    if (shared.csys !== undefined) attributeParts.push('局部坐标系')
    if (shared.mass !== undefined) attributeParts.push('附加质量')
    const attributeNote =
      attributeParts.length === 0
        ? undefined
        : `结点 ${id} 的${attributeParts.join(' 与 ')}仍留在原结点 ${id} 上：` +
          '拆出来的新结点不继承支座 / csys / mass（凭空多一个约束或质量是错的）。'
    if (sites.length <= 1) {
      return {
        created: [],
        notes: [
          sites.length === 0
            ? `结点 ${id} 没有被任何构件引用：没有可拆的引用点，未改动文档。`
            : `结点 ${id} 只有 1 个引用点：拆开是"多个引用点各拿一个身份"，` +
              '一个引用点没有可拆的东西，未改动文档。',
        ],
      }
    }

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
      // 只给坐标：`csys` / `support` 不继承（理由见方法注释）。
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
    const next: ProjectDocumentV8 = {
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
    return {
      created,
      notes: attributeNote === undefined ? [] : [attributeNote],
    }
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
    const member = this.memberV8(memberId)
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
    const ends = this.#memberV8EndCoords(entry)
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
    const next: ProjectDocumentV8 = { ...this.#doc, members: nextMembers }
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
    const member = this.memberV8(memberId)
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
    const next: ProjectDocumentV8 = {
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

  /**
   * 引用某结点的全部文档实体（删除守卫 / 合并后的引用检查共用一份实现）。
   *
   * **不含支座**：支座是结点属性（`Joint.support`），删除结点即删除支座，
   * 把它列成"引用"会让用户以为要先删一条本来就会跟着消失的约束（ADR-0057 §6）。
   */
  #jointReferenceSites(
    jointId: number,
    members: readonly DocumentMemberV8[] = this.#doc.members,
  ): readonly JointReferenceSite[] {
    return this.#jointReferenceSitesFor(new Set([jointId]), members)
  }

  /**
   * 一批结点的引用站点（单条 / 批量删除的**唯一**扫描实现）。
   *
   * 每个集合只扫一遍，命中判断是 Set 的 O(1)：批量删除 1000 个结点时不再
   * 逐结点重扫全文（那是 O(ids × (M + L + G + R))，10 万构件下不可接受）。
   */
  #jointReferenceSitesFor(
    jointIds: ReadonlySet<number>,
    members: readonly DocumentMemberV8[] = this.#doc.members,
  ): readonly JointReferenceSite[] {
    const sites: JointReferenceSite[] = []
    for (const member of members) {
      for (const [index, entry] of member.joints.entries()) {
        if (!jointIds.has(entry)) continue
        sites.push({
          kind: 'member-endpoint',
          ownerId: member.id,
          label:
            `构件 ${member.id} 的 ${index === 0 ? 'i' : index === member.joints.length - 1 ? 'j' : '中间'} 端点`,
        })
      }
      for (const [index, entry] of (member.interiorJoints ?? []).entries()) {
        if (!jointIds.has(entry)) continue
        sites.push({
          kind: 'member-interior',
          ownerId: member.id,
          label: `构件 ${member.id} 的内部连接点[${index}]`,
        })
      }
    }
    for (const pattern of this.#doc.patterns) {
      for (const [loadIndex, load] of pattern.loads.entries()) {
        if (!isRecord(load)) continue
        if (load['kind'] !== 'nodal' && load['kind'] !== 'displacement') continue
        const joint = load['joint']
        if (typeof joint !== 'number' || !jointIds.has(joint)) continue
        sites.push({
          kind: 'load',
          ownerId: pattern.id,
          loadIndex,
          label: `荷载样式「${pattern.name}」的 loads[${loadIndex}]（${String(load['kind'])}）`,
        })
      }
    }
    for (const group of this.#doc.groups) {
      const jointIdsField: unknown = group['jointIds']
      if (!Array.isArray(jointIdsField)) continue
      // 同一编组里的多个目标结点各算一处引用：用户看到的是"哪几个结点在哪个组里"，
      // 而不是"组被引用了 1 次"。汇总里的组 id 再做一次去重。
      const reported = new Set<number>()
      for (const entry of jointIdsField) {
        if (typeof entry !== 'number' || !jointIds.has(entry) || reported.has(entry)) continue
        reported.add(entry)
        sites.push({ kind: 'group', ownerId: group.id, label: `编组 ${group.id}（结点 ${entry}）` })
      }
    }
    for (const link of this.#doc.rigidLinks ?? []) {
      // 两端都在目标集合时只报一条（与单结点口径一致）：删结点时这条连接整条消失，
      // 列两次会让"仍被 N 处引用"的数字比实际对象多。
      const masterGone = jointIds.has(link.master)
      const slaveGone = jointIds.has(link.slave)
      if (!masterGone && !slaveGone) continue
      sites.push({
        kind: 'rigid-link',
        ownerId: link.id,
        label:
          `刚性连接 ${link.id}（${masterGone ? 'master' : 'slave'} 端结点 ` +
          `${masterGone ? link.master : link.slave}）`,
      })
    }
    return sites
  }

  #jointReferenceReport(
    jointId: number,
    members: readonly DocumentMemberV8[] = this.#doc.members,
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
  #memberV8EndCoords(member: DocumentMemberV8): readonly [Point3, Point3] | undefined {
    const jointById = new Map(this.#doc.joints.map((joint) => [joint.id, joint] as const))
    return memberEndCoords(member.joints, (id) => jointById.get(id)?.coords)
  }

  /** joint 操作统一预检：只拦**本次新引入**的 v7 error（既有的坏数据不挡编辑）。 */
  #assertNoNewJointErrors(next: ProjectDocumentV8, action: string): void {
    const existing = new Set(
      validateProjectDocumentV8(this.#doc)
        .issues.filter((issue) => issue.severity === 'error')
        .map(issueSignature),
    )
    const introduced = validateProjectDocumentV8(next).issues.filter(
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

  /** Link 属性写入口的统一校验：只拦本次新引入的 v10 error（editable 坏文档也可修）。 */
  #assertNoNewLinkPropertyErrors(next: ProjectDocumentV8, action: string): void {
    const introduced = introducedErrorsV8(this.#doc, next)
    if (introduced.length === 0) return
    throw new Error(
      `${action}被拒绝：会产生 ${introduced.length} 个新的文档 error，已整条回滚，` +
        '文档与撤销栈都没有变化：\n' +
        introduced
          .slice(0, 8)
          .map((issue) => `- ${issue.code}: ${issue.message}`)
          .join('\n') +
        (introduced.length > 8 ? `\n…另有 ${introduced.length - 8} 项。` : '') +
        '\n请修正 Link 属性定义后重试。',
    )
  }

  /**
   * 写一份新的 v7 文档 = 一条命令 = 一步撤销（joint 操作共用）。
   *
   * 写入后 `documentV8()` 直接返回新文档（没有 v6 投影缓存要失效）；撤销恢复
   * **原 v7 文档本身**，因此 joint id 与内部连接点在撤销 / 重做之间逐字段稳定。
   *
   * `invalidate` 给"删结点时顺带剥离了荷载 / 编组 / 刚性连接"用：这些对象不进
   * 构件几何，但它们是输入，结果必须失效。只标脏、不派生——被删的孤立结点本来
   * 就不在分析 IR 里，重派生是白付的 O(M)。
   */
  #applyJointCommand(
    label: string,
    next: ProjectDocumentV8,
    affectedMemberIds: readonly number[],
    invalidate = false,
  ): void {
    const before = this.#doc
    // 没有构件受影响（新建 / 删除孤立结点）时 IR 一个字节都不会变：不重派生。
    // 派生是 O(M)（10 万构件约 3 s），而"加一个孤立锚点"不该触发它。
    const refresh = affectedMemberIds.length > 0
    this.#runCommand(
      defineCommand(label, () => {
        this.#setV7(next)
        if (refresh) this.#refreshAfterMemberEdit(affectedMemberIds)
        if (invalidate) this.#invalidateResult()
        return () => {
          this.#setV7(before)
          if (refresh) this.#refreshAfterMemberEdit(affectedMemberIds)
          if (invalidate) this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 几何变换 / 复制类命令的统一写入口：一份新 v7 文档 = 一条命令 = 一步撤销。
   *
   * 与 {@link #applyJointCommand} 的差别是回写后的依赖图同步走 **v7 路径**
   * （`#refreshAfterV7MemberEdit`）：它不经过（已删除的）v6 投影，10 万构件上不会为
   * 一次编辑多付一份 O(M) 的 `toV6View`。
   *
   * 即使 `affectedMemberIds` 为空也**派生一次**：只移动刚性连接 / 支座锚点时
   * IR 里的约束位置也可能变（v6 的变换路径同样每次都重派生）；"一次编辑一次
   * 派生"是计数测试锁住的契约。
   */
  #applyDocumentV7Command(
    label: string,
    next: ProjectDocumentV8,
    affectedMemberIds: readonly number[],
  ): void {
    const before = this.#doc
    this.#runCommand(
      defineCommand(label, () => {
        this.#setV7(next)
        this.#refreshAfterV7MemberEdit(affectedMemberIds)
        return () => {
          this.#setV7(before)
          this.#refreshAfterV7MemberEdit(affectedMemberIds)
        }
      }),
    )
  }

  /* ═══════════ 一等轴线对象（ADR-0070 M0） ═══════════
   *
   * 轴线只是定位参照：不进派生 / 求解 / 规范验算，也不进输入哈希。因此这一节
   * 的写入**不重派生、不标脏结果**（IR 一个字节都不会变），只换文档对象与撤销步。
   *
   * 每个方法 = 一条命令 = 一步撤销；撤销恢复的是**原文档对象本身**，轴线集合与
   * `nextAxisId` 水位线随同一份文档一起回退（ADR-0070 §3）。
   * ═══════════════════════════════════════════════════════════════════════ */

  /** 全部轴线（缺省 = 空数组；旧文档零迁移）。 */
  axes(): readonly StructAxis[] {
    return axesOf(this.#doc)
  }

  /** 按 id 取轴线。 */
  getAxis(id: number): StructAxis | undefined {
    return this.axes().find((axis) => axis.id === id)
  }

  /**
   * 新建一条轴线：id 从 `nextAxisId` 分配（缺省按 max+1 推导），水位线 +1。
   *
   * 写入前用与打开文档**同一份** `validateAxes` 校验（非法曲线不落盘、不占撤销步）；
   * `nextAxisId` 不大于现有最大轴线 id 时显式拒绝，而不是静默改用更大的号——
   * 静默改号会让文档里的水位线与用户看到的不一致，撤销后更难解释。
   */
  addAxis(definition: AxisDefinition): StructAxis {
    if (!isRecord(definition)) {
      throw new Error(
        `新建轴线的定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { name?, curve, visible? }。',
      )
    }
    const existing = this.axes()
    let maxId = 0
    for (const axis of existing) {
      if (typeof axis.id === 'number' && Number.isInteger(axis.id) && axis.id > maxId) {
        maxId = axis.id
      }
    }
    const id = nextAxisIdOf(this.#doc)
    if (!Number.isInteger(id) || id < 1) {
      throw new Error(
        `文档的轴线 id 计数器 nextAxisId=${describeValue(id)} 不是正整数；` +
          '据此分配会发出不可用的编号。请把 nextAxisId 修成当前最大轴线编号 + 1。',
      )
    }
    if (id <= maxId) {
      throw new Error(
        `文档的轴线 id 计数器 nextAxisId=${String(id)} 不大于现有最大轴线 id ${maxId}；` +
          `据此分配会发出已占用的编号，新轴线不可达。请把 nextAxisId 提到 ${maxId + 1} 以上` +
          '（删除轴线时不要回退这个计数器）。',
      )
    }
    const name = definition.name
    if (name !== undefined && typeof name !== 'string') {
      throw new Error(
        `新建轴线 ${id} 的 name 存在但不是字符串（实际 ${describeValue(name)}）；` +
          'name 只用于显示与溯源，留空请删除该字段。',
      )
    }
    const visible = definition.visible
    if (visible !== undefined && typeof visible !== 'boolean') {
      throw new Error(
        `新建轴线 ${id} 的 visible 存在但不是布尔值（实际 ${describeValue(visible)}）；` +
          'visible 只影响显示，缺省为 true。',
      )
    }
    const axis: StructAxis = {
      id,
      ...(name === undefined ? {} : { name }),
      curve: definition.curve,
      ...(visible === undefined ? {} : { visible }),
    }
    const next: ProjectDocumentV8 = {
      ...this.#doc,
      axes: [...existing, axis],
      nextAxisId: id + 1,
    }
    this.#assertNoNewAxisIssues(next, `新建轴线 ${id}`)
    this.#applyAxisCommand(`新建轴线 ${id}`, next)
    return axis
  }

  /**
   * 修改一条轴线（`name` / `curve` / `visible` 的任意非空子集）。
   *
   * 只是改文档字段：轴线不参与派生，改曲线不触发重算（ADR-0070 §7）。
   */
  updateAxis(id: number, patch: AxisPatch): StructAxis {
    if (!isRecord(patch)) {
      throw new Error(
        `修改轴线 ${describeValue(id)} 的补丁必须是对象（实际 ${describeValue(patch)}）；` +
          '请传入 { name?, curve?, visible? } 的任意子集。',
      )
    }
    const axes = this.axes()
    const index = axes.findIndex((axis) => axis.id === id)
    const current = index < 0 ? undefined : axes[index]
    if (current === undefined) {
      throw new Error(
        `轴线 ${describeValue(id)} 不存在；请先按当前文档的 axes 取出合法 id 再修改。`,
      )
    }
    const hasName = patch.name !== undefined
    const hasCurve = patch.curve !== undefined
    const hasVisible = patch.visible !== undefined
    if (!hasName && !hasCurve && !hasVisible) {
      throw new Error(
        `修改轴线 ${id} 至少需要给出 name / curve / visible 之一；` +
          '没有要改的字段不该占用一个撤销步。',
      )
    }
    if (hasVisible && typeof patch.visible !== 'boolean') {
      throw new Error(
        `修改轴线 ${id} 的 visible 存在但不是布尔值（实际 ${describeValue(patch.visible)}）；` +
          'visible 只影响显示。',
      )
    }
    const updated: StructAxis = {
      ...current,
      ...(hasName ? { name: patch.name as string } : {}),
      ...(hasCurve ? { curve: patch.curve as StructAxis['curve'] } : {}),
      ...(hasVisible ? { visible: patch.visible as boolean } : {}),
    }
    const nextAxes = axes.slice()
    nextAxes[index] = updated
    const next: ProjectDocumentV8 = { ...this.#doc, axes: nextAxes }
    this.#assertNoNewAxisIssues(next, `修改轴线 ${id}`)
    this.#applyAxisCommand(`修改轴线 ${id}`, next)
    return updated
  }

  /**
   * 删除一条轴线：一条撤销步，**不级联**任何构件 / 结点（轴线不是它们的几何来源）。
   *
   * `nextAxisId` 不回退——已删除的编号不再复用，外部引用与撤销才能稳定指认。
   */
  removeAxis(id: number): StructAxis {
    const axes = this.axes()
    const index = axes.findIndex((axis) => axis.id === id)
    const removed = index < 0 ? undefined : axes[index]
    if (removed === undefined) {
      throw new Error(
        `轴线 ${describeValue(id)} 不存在；请先按当前文档的 axes 取出合法 id 再删除。`,
      )
    }
    const next: ProjectDocumentV8 = {
      ...this.#doc,
      axes: axes.filter((axis) => axis.id !== id),
    }
    this.#assertNoNewAxisIssues(next, `删除轴线 ${id}`)
    this.#applyAxisCommand(`删除轴线 ${id}`, next)
    return removed
  }

  /**
   * 写入口的轴线守卫：只拒绝**本次新引入**的轴线 error。
   *
   * 与 joints 的 `#assertNoNewJointErrors` 同一取舍：editable 打开允许文档带着旧
   * 的坏轴线进编辑器，改别处时不能被它挡住；新写入的坏曲线必须零写入失败。
   */
  #assertNoNewAxisIssues(next: ProjectDocumentV8, action: string): void {
    const existing = new Set(
      validateAxes(axesOf(this.#doc), this.#doc.nextAxisId).map(axisIssueSignature),
    )
    const introduced = validateAxes(axesOf(next), next.nextAxisId).filter(
      (issue) => !existing.has(axisIssueSignature(issue)),
    )
    if (introduced.length === 0) return
    throw new Error(
      `${action}被拒绝：会产生 ${introduced.length} 个新的轴线 error，已整条回滚，` +
        '文档与撤销栈都没有变化：\n' +
        introduced
          .slice(0, 8)
          .map((issue) => `- ${issue.code}: ${issue.message}`)
          .join('\n') +
        (introduced.length > 8 ? `\n…另有 ${introduced.length - 8} 项。` : '') +
        '\n请修正曲线 / 名称 / 编号后重试。',
    )
  }

  /**
   * 轴线写入 = 一条命令 = 一步撤销。
   *
   * **不重派生、不标脏结果**：轴线不参与分析；撤销恢复原文档对象，`axes` 与
   * `nextAxisId` 因此逐字段回退。命令栈之外的派生缓存由 `revision` 换号通知
   * （`#runCommand` 负责），但 IR 内容不变。
   */
  #applyAxisCommand(label: string, next: ProjectDocumentV8): void {
    const before = this.#doc
    this.#runCommand(
      defineCommand(label, () => {
        this.#setV7(next)
        return () => {
          this.#setV7(before)
        }
      }),
    )
  }

  /* ═══════════ v7 编辑面（joints 硬切，Phase 7） ═══════════
   *
   * Phase 7 起**编辑路径**也直接写 v7：构件定义只给 `joints`，支座只给 `joint`，
   * 结点荷载 / 强制位移只给 `joint`，编组只给 `jointIds`，刚性连接只给
   * `master` / `slave`。这一节的方法都直接改 `#doc`，**不做任何 v6 投影 / 换算**
   * （v6 编辑视图与 `toV7PreservingJoints` 都已在 P21 删除），一次编辑只是写一份
   * 新 v7 文档。
   *
   * v6 形状的 `addMember` / `addSupport` / … 过渡入口已在 Phase 8 删除；
   * HTTP joints 端点与客户端编辑路径只走这里。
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
   * `options.csys` / `options.support` 与 {@link addJoint} **同口径**：守卫同一份
   * （形状 / 单位 / 正交 / 右手 + 力学规则），写在同一批里（一步撤销）。它们施加在
   * **这一批新建的每一个结点**上；吸附复用的已有结点**不改属性**（调用方要的是
   * "这个坐标上有个结点"，不是"把已有结点改造成我要的样子"）。
   * 一整批结点共用一个支座 / 一套局部系，只有"同一排同向支座"这类场景才合理；
   * 需要逐个不同时请逐个调用 `addJoint` 或事后 `setJointSupport` / `setJointCsys`。
   *
   * @returns 与 `coords` 等长、同序的结点（含吸附复用的已有结点）。
   */
  addJoints(
    coords: readonly Point3[],
    options: {
      readonly snap?: boolean
      readonly name?: string
      readonly csys?: LocalAxes
      readonly support?: JointSupport
    } = {},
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
    const csys = options.csys
    if (csys !== undefined) this.#assertJointCsys('批量新建结点的局部坐标系', csys)
    const support = options.support
    if (support !== undefined) this.#assertJointSupport('批量新建结点的支座', support)
    const name = options.name
    const attributes = {
      ...(typeof name === 'string' && name.trim() !== '' ? { name } : {}),
      ...(csys === undefined ? {} : { csys }),
      ...(support === undefined ? {} : { support }),
    }
    const before = this.#doc
    const added: Joint[] = []
    // 批内重复坐标用 `nodeKey` 索引一次命中：逐条 `added.find` 在 8.4 万构件
    // （2.2 万结点）上是 O(n²)，会让生成从秒级退化到分钟级。
    const addedByKey = new Map<string, Joint>()
    const result: Joint[] = []
    let nextJointId = before.nextJointId
    for (const point of points) {
      const reused = snap
        ? (this.#jointAt(point) ?? addedByKey.get(nodeKey(point)))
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
      const joint: Joint = { id: nextJointId, coords: point, ...attributes }
      nextJointId += 1
      added.push(joint)
      addedByKey.set(nodeKey(point), joint)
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
  membersV8(): readonly DocumentMemberV8[] {
    return this.#doc.members
  }

  /** 按 id 取 v7 构件（不认识就返回 `undefined`）。 */
  memberV8(id: number): DocumentMemberV8 | undefined {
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
  addMemberV8(
    definition: MemberV8Definition,
    options: { readonly refresh?: boolean } = {},
  ): number {
    const normalized = normalizeMemberV8Definition(definition)
    this.#assertMemberV8Definition(normalized)
    this.#assertNextIdFresh()
    const refresh = options.refresh !== false
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建构件 ${normalized.name ?? normalized.kind}`, () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const member: DocumentMemberV8 = { ...normalized, id: allocation.id }
        this.#setV7({
          ...before,
          nextId: allocation.nextId,
          members: [...before.members, member],
        })
        this.#afterMemberV8Edit([member.id], refresh)
        return () => {
          this.#setV7(before)
          this.#afterMemberV8Edit([member.id], refresh)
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
  updateMemberV8(
    id: number,
    patch: MemberV8Patch,
    mode: 'patch' | 'replace' = 'patch',
  ): void {
    const previous = this.memberV8(id)
    if (previous === undefined) throw new Error(`未知构件: ${id}`)
    if (!isRecord(patch)) {
      throw new Error(
        `构件更新补丁必须是对象（实际 ${describeValue(patch)}）；` +
          '请传入 { joints: [...], sectionId? … } 形式的字段集合。',
      )
    }
    const definition = normalizeMemberV8Definition(
      mode === 'patch'
        ? applyMemberV8Patch(previous, patch)
        : (patch as unknown as MemberV8Definition),
    )
    this.#assertMemberV8Definition(definition)
    const next: DocumentMemberV8 = { ...definition, id }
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

  /**
   * **批量**新建构件（v7 joints 引用）——一条命令、一次撤销步。
   *
   * 与逐条 {@link addMemberV8} 的区别（与 v6 `addMembers` 同一模式）：先全量校验
   * 再写入，批内任何一条非法都**一条都不写**；N 根共用一条撤销命令；`refresh`
   * 传 `false` 时跳过派生（生成器只负责写文档）。
   */
  addMembersV8(
    definitions: readonly MemberV8Definition[],
    options: AddMembersOptions = {},
  ): readonly number[] {
    if (!Array.isArray(definitions) || definitions.length === 0) {
      throw new Error(
        '批量新建构件必须至少给出一根构件（definitions 不能是空数组）；' +
          '没有要建的东西就不该占用一个撤销步。',
      )
    }
    const normalizedDefinitions = definitions.map(normalizeMemberV8Definition)
    const problems: string[] = []
    // 索引只建一次：`#assertMemberV8Definition` 原本每根构件都重建 Map，
    // 8.4 万构件 × 2.2 万 joint 是分钟级开销（测试的规模冒烟会直接超时）。
    const jointIndex = new Map(this.#doc.joints.map((joint) => [joint.id, joint] as const))
    for (const [index, definition] of normalizedDefinitions.entries()) {
      try {
        this.#assertMemberV8Definition(definition, jointIndex)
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
    let createdIds: readonly number[] = []
    this.#runCommand(
      defineCommand(`批量新建 ${normalizedDefinitions.length} 根构件`, () => {
        const before = this.#doc
        const ids: number[] = []
        const added: DocumentMemberV8[] = []
        let cursor = before.nextId
        for (const definition of normalizedDefinitions) {
          const allocation = allocateEntityId({ nextId: cursor })
          ids.push(allocation.id)
          added.push({ ...definition, id: allocation.id })
          cursor = allocation.nextId
        }
        this.#setV7({
          ...before,
          nextId: cursor,
          members: [...before.members, ...added],
        })
        this.#afterMemberV8Edit(ids, refresh)
        createdIds = ids
        return () => {
          this.#setV7(before)
          this.#afterMemberV8Edit(ids, refresh)
        }
      }),
    )
    return createdIds
  }

  /**
   * **批量**整体替换构件（v7 joints 引用）——一条命令、一次撤销步、一次派生。
   *
   * 先全量校验（批内重复 id / 未知构件 / 非法定义一次列全）再写入；任一条非法
   * 时一条都不写。供"按规范回填一批构件属性"这类需要事务边界的操作使用。
   */
  updateMembersV8(updates: readonly MemberV8Update[]): void {
    if (!Array.isArray(updates) || updates.length === 0) {
      throw new Error(
        '批量更新构件必须至少给出一条更新（updates 不能是空数组）；' +
          '没有要改的东西就不该占用一个撤销步。',
      )
    }
    const problems: string[] = []
    const seen = new Set<number>()
    const nextById = new Map<number, DocumentMemberV8>()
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
      const previous = this.memberV8(id)
      if (previous === undefined) {
        problems.push(`${position}.id=${id} 在文档里找不到对应构件。`)
        continue
      }
      try {
        const definition = normalizeMemberV8Definition(
          update['definition'] as MemberV8Definition,
        )
        this.#assertMemberV8Definition(definition)
        nextById.set(id, { ...definition, id })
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
    const before = this.#doc.members
    const changedIds = updates.map((update) => update.id)
    this.#runCommand(
      defineCommand(`批量改 ${updates.length} 个构件`, () => {
        this.#setV7({
          ...this.#doc,
          members: before.map((member) => nextById.get(member.id) ?? member),
        })
        this.#refreshAfterV7MemberEdit(changedIds)
        return () => {
          this.#setV7({ ...this.#doc, members: before })
          this.#refreshAfterV7MemberEdit(changedIds)
        }
      }),
    )
  }

  /**
   * **批量打补丁**（每根一个 {@link MemberV8Patch}）——一条命令、一次撤销步、
   * 一次派生。语义与 v6 `updateMemberPatches` 相同，只是补丁形状是 v7（构件给
   * `joints` 引用，不再接受 `points / corners / vertices`）。
   */
  updateMemberPatchesV8(
    updates: readonly { readonly id: number; readonly patch: MemberV8Patch }[],
    options: MemberPatchesOptions = {},
  ): void {
    if (!Array.isArray(updates) || updates.length === 0) {
      throw new Error(
        '批量更新构件补丁必须至少给出一条更新（updates 不能是空数组）；' +
          '没有要改的东西就不该占用一个撤销步。',
      )
    }
    const customLabel = options.label
    const label =
      typeof customLabel === 'string' && customLabel.trim() !== ''
        ? customLabel
        : `批量改 ${updates.length} 个构件`
    const byId = new Map<number, DocumentMemberV8>()
    for (const member of this.#doc.members) byId.set(member.id, member)
    // 索引只建一次：入口守卫原本每条补丁都重建 joint Map —— 1000 条 × 3.5 万
    // joint 是千万级开销（10 万构件实测从 10.4 s 降下来）。
    const jointIndex = new Map(this.#doc.joints.map((joint) => [joint.id, joint] as const))
    const problems: string[] = []
    const seen = new Set<number>()
    const nextById = new Map<number, DocumentMemberV8>()
    for (const [index, update] of updates.entries()) {
      const position = `updates[${index}]`
      if (!isRecord(update)) {
        problems.push(`${position} 必须是 { id, patch } 对象（实际 ${describeValue(update)}）。`)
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
      const previous = byId.get(id)
      if (previous === undefined) {
        problems.push(`${position}.id=${id} 在文档里找不到对应构件。`)
        continue
      }
      try {
        const definition = normalizeMemberV8Definition(
          applyMemberV8Patch(previous, update['patch'] as MemberV8Patch),
        )
        this.#assertMemberV8Definition(definition, jointIndex)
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
    const before = this.#doc.members
    const changedIds = updates.map((update) => update.id)
    this.#runCommand(
      defineCommand(label, () => {
        this.#setV7({
          ...this.#doc,
          members: before.map((member) => nextById.get(member.id) ?? member),
        })
        this.#refreshAfterV7MemberEdit(changedIds)
        return () => {
          this.#setV7({ ...this.#doc, members: before })
          this.#refreshAfterV7MemberEdit(changedIds)
        }
      }),
    )
  }

  /* ── v7 编组 ─────────────────────────────────────────────── */

  /** 全部 v7 编组（节点成员是 `jointIds`；不经过 v6 投影）。 */
  groupsV8(): readonly GroupV7[] {
    return this.#doc.groups
  }

  /** 按 id 取 v7 编组。 */
  getGroupV8(id: number): GroupV7 | undefined {
    return findBy(this.#doc.groups, id)
  }

  /** 新建编组（节点成员用 `jointIds`），返回分配到的 id。 */
  addGroupV8(definition: Omit<GroupV7, 'id'>): number {
    const normalized = this.#normalizeGroupV7Definition(definition)
    this.#assertParentExistsV7(normalized.parentId)
    this.#assertNextIdFresh()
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
  updateGroupV8(id: number, definition: Omit<GroupV7, 'id'>): void {
    const previous = this.getGroupV8(id)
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
  patternsV8(): readonly LoadPatternV7[] {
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
  rigidLinksV8(): readonly DocumentRigidLinkV7[] {
    return this.#doc.rigidLinks ?? []
  }

  /** 新建刚性连接（`{ master, slave, dofs? }`，两端都是 joint id）。 */
  addRigidLinkV8(definition: Omit<DocumentRigidLinkV7, 'id'>): number {
    this.#assertRigidLinkV7Definition(definition)
    this.#assertNextIdFresh()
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
  updateRigidLinkV8(id: number, definition: Omit<DocumentRigidLinkV7, 'id'>): void {
    const previous = findBy(this.rigidLinksV8(), id)
    if (previous === undefined) throw new Error(`未知刚性连接: ${id}`)
    this.#assertRigidLinkV7Definition(definition, id)
    const next: DocumentRigidLinkV7 = { ...definition, id }
    this.#runCommand(
      defineCommand(`改刚性连接 ${id}`, () => {
        const before = this.#doc
        this.#setV7({ ...before, rigidLinks: replaceById(this.rigidLinksV8(), next) })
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
    if (findBy(this.rigidLinksV8(), id) === undefined) return false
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

  /**
   * 构件增删改之后的依赖图同步（v7 版本）。
   *
   * 与 {@link #refreshAfterMemberEdit} 的差别只有"查活构件"不经过（已删除的）v6 投影：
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
      if (this.memberV8(id) === undefined) continue
      this.invalidateMember(id)
    }
  }

  /** `refresh: false` 时的同步：只清旧边并标记结果失效（语义同 `#afterMemberBatch`）。 */
  #afterMemberV8Edit(changedIds: readonly number[], refresh: boolean): void {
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
  #assertMemberV8Definition(
    definition: MemberV8Definition,
    // 批量入口预建一次 joint 索引；逐条重建在 8.4 万构件上是 O(n²)（分钟级）。
    jointIndex?: ReadonlyMap<number, Joint>,
  ): void {
    if (!isRecord(definition)) {
      throw new Error(
        `构件定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { kind, joints: [i, j], … } 形式的构件定义。',
      )
    }
    // 类型层之外的未知键同样拒绝：外部 JSON 被断言成 `MemberV8Definition`
    // 时，拼错的键会原样写进文档（见 {@link MEMBER_V8_KEYS}）。
    const unknown = unknownMemberV8Fields(definition as unknown as Record<string, unknown>)
    if (unknown.length > 0) {
      throw new Error(
        `member-definition-unknown-field: 构件定义含未知字段 ` +
          `${unknown.map((key) => JSON.stringify(key)).join('、')}；` +
          `可用字段只有 ${[...MEMBER_V8_KEYS].join(' / ')}。`,
      )
    }
    // 名称：空白字符串既不是"有名字"也不是"没名字"，与 v6 入口同一立场——
    // 拒绝。清空名称走 patch 的 `null`（或省略键），不靠一串空格表达。
    const name: unknown = definition['name']
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) {
      throw new Error(
        `member-name-invalid: 构件 name=${describeValue(name)} 必须是非空字符串；` +
          '要清空名称请在补丁里写 name: null（或省略该键表示不修改），' +
          '不要用纯空白字符串——它会与"没有名称"在显示 / 查询里分裂成两种状态。',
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
    // v10 Link 字段（ADR-0100）：只有 link 构件允许；1-joint 必须显式
    // linkGround=true（j 端接地），2-joint 不允许 linkGround=true。
    const rawLinkGround: unknown = definition['linkGround']
    if (kind === 'link') {
      if (rawLinkGround !== undefined && typeof rawLinkGround !== 'boolean') {
        throw new Error(
          `linkGround=${describeValue(rawLinkGround)} 必须是布尔值；` +
            '1 个 joint 的 Link 表示 j 端接地。',
        )
      }
      if (rawJoints.length === 1 && rawLinkGround !== true) {
        throw new Error(
          `link 构件只有 1 个 joint，但 linkGround 不是 true：1 个 joint 的 Link 表示 j 端接地，` +
            '必须显式写 linkGround=true。若你要的是两结点连接，请补上第二个 joint。',
        )
      }
      if (rawJoints.length === 2 && rawLinkGround === true) {
        throw new Error(
          'link 构件有 2 个 joint 却写了 linkGround=true：linkGround 只用于 1 个 joint 的落地 Link' +
            '（此时 j 端自动接地）。请删除 linkGround，或删掉 j 端 joint 并保留 i 端。',
        )
      }
    } else {
      for (const field of ['linkPropertyId', 'linkAxes', 'linkGround'] as const) {
        if (definition[field] !== undefined) {
          throw new Error(
            `构件（${kind}）带了 ${field}，但只有 link 构件有 Link 属性 / 局部轴 / 落地语义；` +
              '静默忽略会让用户以为字段已生效。请删除该字段，或把构件改成 link。',
          )
        }
      }
    }
    const jointById =
      jointIndex ?? new Map(this.#doc.joints.map((joint) => [joint.id, joint] as const))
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
        // Link 两端引用**同一个** joint 是自连接：v6 文档允许（并给
        // `link-self-connection` warning），派生按同一结点求值、警告"刚度贡献
        // 为零"。v7 的 link 用 6 个全局刚度分量、完全不读几何，同 joint 与
        // 重合坐标都不会产生零长度单元，所以只报 warning、不在这里拒绝——
        // 拒绝会让"迁移后的既有文档打不开"（迁移把同坐标端点合并成同一个
        // joint），与迁移 / 派生两条路径的结论不一致。
        if (kind !== 'link') {
          throw new Error(
            `构件 joints 里重复引用了 joint ${entry}：同一个结点不能在单元里出现两次` +
              '（会得到零长度单元 / 零面积面）。',
          )
        }
      }
      seen.add(entry)
    }
    const firstId = rawJoints[0]
    const lastId = rawJoints[rawJoints.length - 1]
    const first = typeof firstId === 'number' ? jointById.get(firstId) : undefined
    const last = typeof lastId === 'number' ? jointById.get(lastId) : undefined
    // 只有 frame 需要"两端不重合"：零长度 frame 单元会让刚度矩阵病态。
    // link 没有长度语义（刚度是 6 个全局分量），两端同 joint 或坐标重合都是
    // 合法的零长度连接；自连接由派生给 `link-self-connection` warning。
    if (
      kind === 'frame' &&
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
      const family = sectionFamilyOfMemberKind(kind)
      if (family === undefined) {
        throw new Error(
          `构件（${kind}）不引用截面：link 的属性由 linkPropertyId 引用的连接属性决定，请删除 sectionId。`,
        )
      }
      if (this.sectionById(family, definition.sectionId) === undefined) {
        throw new Error(
          `构件（${kind}）不能引用` +
            `${family === 'frame' ? '框架' : family === 'surface' ? '面' : '体块'}截面 ` +
            `${JSON.stringify(definition.sectionId)}：该 id 不在对应族的截面表里，请先创建或改引用到已有截面。`,
        )
      }
    }
    if (kind === 'link') {
      const linkPropertyId: unknown = definition['linkPropertyId']
      const rawDefinition = definition as unknown as Record<string, unknown>
      if (rawDefinition['stiffness'] !== undefined) {
        throw new Error(
          `link 构件带了内联 stiffness=${describeValue(rawDefinition['stiffness'])}：` +
            '当前 v10 的连接必须引用 linkProperties，内联六刚度简写已移除。',
        )
      }
      if (typeof linkPropertyId !== 'string' || linkPropertyId.length === 0) {
        throw new Error(
          `link 构件缺少 linkPropertyId（实际 ${describeValue(linkPropertyId)}）：` +
            '必须是非空字符串（linkProperties[].id）。',
        )
      }
      if (this.getLinkProperty(linkPropertyId) === undefined) {
        const available = (this.#doc.linkProperties ?? []).map((property) => property.id)
        throw new Error(
          `link 构件引用了不存在的 Link 属性 ${JSON.stringify(linkPropertyId)}；` +
            `可用属性：${available.join(' / ') || '（空）'}。` +
            '请先创建该属性，或改引用到已有属性。',
        )
      }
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


  /**
   * 结点**支座属性**的入口守卫（形状 + 力学语义）。
   *
   * 形状与力学分两层：`setJointSupport` / `addJoint` / `addJoints` 三个入口共用
   * 这一份判据，力学部分再复用 {@link #assertSupportMechanics}（与校验器
   * `support-*` 同一份）。锚点（joint 是否存在）由调用方负责——它在这里已经是
   * "这个 joint 对象"了。
   */
  #assertJointSupport(subject: string, support: unknown): asserts support is JointSupport {
    if (!isRecord(support)) {
      throw new Error(
        `${subject}必须是对象或 null（实际 ${describeValue(support)}）；` +
          '支座是结点属性，形状是 { preset, fixed?, springs?, settlement? }；' +
          '传 null / undefined 表示清除支座（缺省 = 自由结点）。',
      )
    }
    this.#assertSupportMechanics(support as unknown as JointSupport)
  }

  /** 结点**附加集中质量**的入口守卫：与文档校验 / IR 校验共用 `jointMassIssues`。 */
  #assertJointMass(subject: string, mass: unknown): asserts mass is SixDof {
    const first = jointMassIssues(mass, subject, 'mass')[0]
    if (first !== undefined) {
      throw new Error(`${first.code}: ${first.message}`)
    }
  }

  /**
   * 结点**局部坐标系**的入口守卫：形状 → 单位 → 正交 → 右手（ADR-0057 §6）。
   *
   * 与校验器 `joint-csys-invalid` / `-not-unit` / `-not-orthogonal` /
   * `-left-handed` **同口径**：同一份 `isLocalAxesShape` + `localAxesResiduals`
   * + `LOCAL_AXES_TOLERANCE`，判据顺序也相同（形状不对时残差可能是 NaN，
   * 而 NaN 比较恒假会把坏轴基静默放行）。两层容差不同会造成"存得进去、打不开"。
   */
  #assertJointCsys(subject: string, csys: unknown): asserts csys is LocalAxes {
    if (!isLocalAxesShape(csys)) {
      throw new Error(
        `${subject} csys 必须是 { x, y, z } 三个长度为 3 的有限数值向量` +
          `（局部 x/y/z 轴在全局中的方向余弦）；实际 ${describeValue(csys)}。` +
          '形状不对就无法确定支座 / 节点荷载 / 强制位移的分量方向；' +
          '请补齐三个分量，或删掉 csys（缺省 = 全局轴）。',
      )
    }
    const residuals = localAxesResiduals(csys)
    const axisNames = ['x', 'y', 'z'] as const
    const nonUnit = axisNames
      .map((name, axisIndex) => ({ name, norm: residuals.norms[axisIndex] ?? Number.NaN }))
      .filter((row) => Math.abs(row.norm - 1) > LOCAL_AXES_TOLERANCE)
    if (nonUnit.length > 0) {
      throw new Error(
        `${subject}的轴基不是单位基：` +
          nonUnit
            .map(
              (row) =>
                `${row.name} 行长度 ${formatComponent(row.norm)}` +
                `（判据 |‖r‖−1| > ${LOCAL_AXES_TOLERANCE}）`,
            )
            .join('、') +
          '。方向余弦必须归一化：未归一化的轴会把约束 / 弹簧刚度 / 荷载按长度比例' +
          '放大或缩小，结果看似算完、量值已偏。请把每行除以自身长度（同时保持右手性）。',
      )
    }
    const pairNames = ['x·y', 'y·z', 'z·x'] as const
    const nonOrthogonal = pairNames
      .map((pair, pairIndex) => ({ pair, dot: residuals.dots[pairIndex] ?? Number.NaN }))
      .filter((row) => Math.abs(row.dot) > LOCAL_AXES_TOLERANCE)
    if (nonOrthogonal.length > 0) {
      throw new Error(
        `${subject}的轴基不是正交基：` +
          nonOrthogonal
            .map(
              (row) =>
                `${row.pair} = ${formatComponent(row.dot)}` +
                `（判据 |dot| > ${LOCAL_AXES_TOLERANCE}）`,
            )
            .join('、') +
          '。局部轴必须两两垂直：不正交时三个局部自由度会互相耦合，' +
          '而约束仍逐分量施加，同一组位移在两层解释不同。请重新构造右手正交基。',
      )
    }
    if (residuals.determinant <= LOCAL_AXES_TOLERANCE) {
      throw new Error(
        `${subject}的轴基不是右手基：det = ${formatComponent(residuals.determinant)}` +
          `（判据 det ≤ ${LOCAL_AXES_TOLERANCE}；右手单位基应为 +1，左手为 −1，退化为 0）。` +
          '左手基会把局部 y 轴方向翻 180°，转动约束 / 弯矩荷载的符号随之反号。' +
          '请交换 y / z 两行，或把某一行取反后重新核对正交性。',
      )
    }
  }

  /**
   * 支座**力学语义**的入口守卫（预设 / 固定掩码 / 弹簧 / 沉降）。
   *
   * 为什么抽出来：v6 支座锚构件端点（`Support.target`），v7 是结点属性
   * （`Joint.support`）——**只有锚点不同**，力学判据必须同一份。两处各写一遍
   * 迟早出现"v6 存得进去、v7 存不进去"或反过来的分裂结论。
   * 局部轴（v6 的 `Support.axes`）已上移成结点 `csys`，不在这里判（见
   * {@link #assertJointCsys}）。
   *
   * 与校验器 `support-*` 系列同一口径；调用方负责锚点（构件端点 / joint 是否存在）。
   */
  #assertSupportMechanics(definition: {
    readonly preset: unknown
    readonly fixed?: number | undefined
    readonly springs?: SixDof | undefined
    readonly settlement?: SixDof | undefined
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
  }

  /** 父编组必须存在（v7 版本；直接读 `#doc`）。 */
  #assertParentExistsV7(parentId: number | undefined): void {
    if (parentId === undefined) return
    if (!Number.isInteger(parentId) || parentId <= 0) {
      throw new Error(
        `父分组 parentId=${describeValue(parentId)} 不是正整数分组编号；请省略该字段或改成已有分组。`,
      )
    }
    if (this.getGroupV8(parentId) === undefined) {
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
      cursor = this.getGroupV8(cursor)?.parentId
    }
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
  #assertLoadEntry(
    load: unknown,
    // 批量样式校验预建一次构件索引：2 万条楼面荷载 × 8 万构件若逐条 `find`
    // 是 O(loads × members)，会让生成从秒级退化到分钟级。
    memberIndex?: ReadonlyMap<number, DocumentMemberV8>,
  ): void {
    if (!isRecord(load)) {
      throw new Error(
        `荷载条目必须是对象（实际 ${describeValue(load)}）：` +
          '请求体应形如 {"kind":"line","member":1,"direction":"local-v","q":-10000}。',
      )
    }
    const kind = load['kind']
    // 显式忽略：只对温度 / 应变荷载开放；字段本身仍要能保存（否则取消忽略时
    // 数据已经坏掉）。目标单元 / 分析类型的能力由派生最终判定，这里跳过的是
    // 写入阶段的"目标行为能不能承受"前置判定。
    const rawIgnored = load['ignored']
    if (rawIgnored !== undefined && typeof rawIgnored !== 'boolean') {
      throw new Error(
        `荷载的 ignored=${formatLoadValue(rawIgnored)} 必须是布尔值；` +
          '`true` 表示显式忽略（不参与计算），缺省 / `false` 表示正常参与计算。',
      )
    }
    const ignored = rawIgnored === true
    if (ignored && kind !== 'temperature' && kind !== 'strain') {
      throw new Error(
        `荷载种类 ${describeValue(kind)} 不支持 ignored=true：目前只有温度荷载与应变荷载可以显式忽略。` +
          '其它荷载请直接删除或修改目标。',
      )
    }
    if (kind === 'nodal') {
      this.#assertLoadMember(load['member'], '结点荷载', memberIndex)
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
      const member = this.#assertLoadMember(load['member'], label, memberIndex)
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
      if (kind === 'surface') this.#assertSurfaceLoadTransfer(load, member)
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
        const member = this.#assertLoadMember(load['member'], '应变荷载', memberIndex)
        if (!ignored && member.kind !== 'surface') {
          throw new Error(
            `面应变荷载（eps）只能施加在面构件（surface）上，构件 #${String(member.id)} 是${member.kind}；` +
              '面内初始应变作用在壳 / 膜的膜自由度上，梁 / 柱请改用标量 eps0。',
          )
        }
        const behavior = surfaceBehaviorOf(member)
        if (!ignored && behavior === 'plate') {
          throw new Error(
            `面应变荷载的目标构件 #${String(member.id)} 是纯弯板（surface.behavior = plate）：` +
              '纯弯板没有膜自由度，内核 setElementInitialStrain2D 显式拒绝。' +
              '请把该面的刚度行为改成 shell / membrane，或改选别的面。',
          )
        }
        if (!ignored && behavior === 'none') {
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
      const member = this.#assertLoadMember(load['member'], '应变荷载', memberIndex)
      if (!ignored && member.kind !== 'frame') {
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
      this.#assertLoadMember(load['member'], '温度荷载', memberIndex)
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
      const member = this.#assertLoadMember(load['member'], '强制节点位移', memberIndex)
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
  #assertLoadMember(
    memberId: unknown,
    owner: string,
    memberIndex?: ReadonlyMap<number, DocumentMemberV8>,
  ): DocumentMemberV8 {
    if (typeof memberId !== 'number' || !Number.isInteger(memberId) || memberId <= 0) {
      throw new Error(
        `${owner}的构件引用 member=${describeValue(memberId)} 不是正整数；` +
          '请改成已有构件的编号（模型树里能看到构件号）。',
      )
    }
    const member = memberIndex === undefined
      ? this.memberV8(memberId)
      : memberIndex.get(memberId)
    if (member === undefined) {
      throw new Error(
        `构件 #${String(memberId)} 不存在：${owner}必须施加在已有构件上，` +
          '请从模型树里选一根构件，或先创建该构件。',
      )
    }
    return member
  }

  /**
   * 面荷载的导荷设置（ADR-0077）：写入前就拦下不可解释 / 自相矛盾的组合。
   *
   * 为什么 store 也查一遍：工作台端点、AI 工具的 `add_load` / `update_load`
   * 都走 `assertLoadV7`；只靠打开时的文档校验，会让非法组合先写进文档、
   * 下一次派生才失败，撤销栈还多出一步。这里只查字段组合，几何 / 支撑是否
   * 允许由派生层按实际模型判断；`behavior='none'` + `target='shell'` 是
   * 字段层面就能确定的矛盾，直接给出可操作的修法。
   */
  #assertSurfaceLoadTransfer(load: unknown, member: DocumentMemberV8): void {
    if (!isRecord(load)) return
    const raw: unknown = load['transfer']
    if (raw === undefined) return
    if (!isRecord(raw)) {
      throw new Error(
        `面荷载 transfer=${describeValue(raw)} 不是对象；应为 ` +
          `{ target: '${SURFACE_TRANSFER_TARGETS.join("' | '")}', distribution?: '${SURFACE_TRANSFER_DISTRIBUTIONS.join("' | '")}' }。` +
          '省略 transfer 表示沿用旧文档默认（只导荷面 → 到框架 + auto，其余 → 到壳）。',
      )
    }
    const target = raw['target']
    if (
      typeof target !== 'string' ||
      !(SURFACE_TRANSFER_TARGETS as readonly string[]).includes(target)
    ) {
      throw new Error(
        `面荷载 transfer.target=${describeValue(target)} 无效；可用值：` +
          `${SURFACE_TRANSFER_TARGETS.join(' / ')}。` +
          'shell = 施加在面自身单元，frames = 分配到周边框架，joints = 按角点一致节点力施加。',
      )
    }
    const distribution = raw['distribution']
    if (distribution !== undefined) {
      if (
        typeof distribution !== 'string' ||
        !(SURFACE_TRANSFER_DISTRIBUTIONS as readonly string[]).includes(distribution)
      ) {
        throw new Error(
          `面荷载 transfer.distribution=${describeValue(distribution)} 无效；可用值：` +
            `${SURFACE_TRANSFER_DISTRIBUTIONS.join(' / ')}。` +
            'one-way = 沿面积局部 1 轴单向，two-way = 双向，auto = 旧文档兼容的自动单 / 双向。',
        )
      }
      if (target !== 'frames') {
        throw new Error(
          `面荷载 transfer.target='${target}' 不接受 distribution='${distribution}'：` +
            '只有到框架的导荷才分单向 / 双向；到壳或到角点直接施加。请删除 distribution，' +
            '或把 target 改成 frames。',
        )
      }
    }
    if (target === 'shell' && surfaceBehaviorOf(member) === 'none') {
      throw new Error(
        `面荷载选择了 transfer.target='shell'，但构件 #${String(member.id)}（${member.kind}）` +
          "是只导荷虚面（surface.behavior='none'）：它没有壳 / 板 / 膜单元，荷载无处施加。" +
          '请改成 target=frames / joints，或先把面改成参与刚度的行为。',
      )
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
   *
   * **结点荷载 / 强制位移不接受任何位置键**（ADR-0057 §1）：`member` / `end` /
   * `at` / `t` / `position` 带着进来时**显式报错**，不静默丢弃。节点荷载作用在
   * 结点上，位置是 v6"没有结点实体"时的妥协表达；把它当噪音忽略掉，用户会以为
   * 荷载落在端部某处、实际整条荷载落在结点上（或反过来被丢掉一条），结果差一个
   * 量级却看不出哪里错了。入口翻译用的 `{ member, end }` 是本方法**内部**从
   * joint 反查出来的，不是调用方传进来的。
   */
  #assertLoadEntryV7(
    load: LoadV7,
    memberIndex?: ReadonlyMap<number, DocumentMemberV8>,
  ): void {
    if (!isRecord(load)) {
      throw new Error(
        `荷载条目必须是对象（实际 ${describeValue(load)}）：` +
          '请求体应形如 {"kind":"nodal","joint":3,"components":{"fz":-1000}}。',
      )
    }
    const kind = load['kind']
    if (kind !== 'nodal' && kind !== 'displacement') {
      // line / surface / temperature / strain / face-pressure 仍锚构件，形状与 v6 相同。
      this.#assertLoadEntry(load, memberIndex)
      return
    }
    const noun = kind === 'nodal' ? '结点荷载' : '强制节点位移'
    const positional = NODE_LOAD_POSITION_KEYS.filter(
      (key) => Object.hasOwn(load, key) && load[key] !== undefined,
    )
    if (positional.length > 0) {
      throw new Error(
        `${noun}不接受位置字段 ${positional.join(' / ')}：节点荷载没有位置概念，只锚 joint。` +
          'v7 里它作用在整条结点上（{ joint, components }），' +
          '`member` / `end` / `at` / `t` / `position` 是 v6"没有结点实体"时的妥协表达。' +
          '请删掉这些键；若要作用在构件上的某一点，请改用线荷载或先在该处建结点。',
      )
    }
    const jointId: unknown = load['joint']
    if (typeof jointId !== 'number' || !Number.isInteger(jointId) || jointId <= 0) {
      throw new Error(
        `${noun}的 joint ${describeValue(jointId)} ` +
          '不是正整数结点编号；v7 的结点荷载锚在 joint 上（{ joint, components }）。',
      );
    }
    if (this.getJoint(jointId) === undefined) {
      throw new Error(
        `${noun}锚定的结点 ${jointId} 不存在；` +
          '请先创建该结点，或改锚到已有结点。',
      )
    }
    const anchor = memberEndpointOfJoint(this.#doc, jointId, { preferFrame: kind === 'displacement' })
    if (anchor === undefined) {
      throw new Error(
        `${noun}锚定的结点 ${jointId} 不是任何构件的端点：` +
          '派生只会给构件上的结点生成分析结点，锚在孤立结点上的荷载不会作用到结构上。' +
          '请改锚到构件端点（构件 joints 里的第一个 / 最后一个结点）。',
      )
    }
    this.#assertLoadEntry({ ...load, member: anchor.member, end: anchor.end }, memberIndex)
  }

  /**
   * 公开的荷载条目入口守卫（v7）：不写文档，只回答"这条荷载能不能进文档"。
   *
   * 与 {@link addLoadV7} 共用同一份判据（{@link StructModelStore.#assertLoadEntryV7}）。
   * 调用方（工作台荷载端点）需要在**事务之前**一次列全问题、失败零写入，
   * 所以把守卫单独暴露出来，而不是靠"先写再回滚"。
   */
  assertLoadV7(load: LoadV7): void {
    this.#assertLoadEntryV7(load)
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
    const duplicate = this.rigidLinksV8().find(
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

  /* ───────────── 截面定义 CRUD（框架 / 面 / 体块三套，v8 字符串 id） ───────────── */

  /**
   * 新建框架截面，返回分配到的 id（`sec-N`）。
   *
   * v8 的截面 / 材料 id 是字符串，**不参与**文档级 `nextId` 水位线（那套水位线
   * 只给构件 / 编组 / 荷载样式等数字 id 实体发号，ADR-0059）；`sec-N` 由
   * {@link allocatePrefixedId} 扫描现有 id 发号（取最大值 + 1；v8 无独立字符串
   * id 水位线，删掉最大编号后会被复用）。一次调用 = 一个撤销步。
   *
   * `definition.parts` 由调用方给出（P1 支持 rect / circle / circle-tube /
   * rect-tube / I / box / rebar-layer）；这里只挡"族写错 / parts 为空"这类
   * 结构性错误，几何与材料引用的完整校验由文档校验器 / 派生负责。
   */
  addFrameSection(definition: Omit<FrameSection, 'id'>): string {
    this.#assertSectionFamily(definition, 'frame')
    let createdId = ''
    this.#runCommand(
      defineCommand(`新建框架截面 ${definition.name}`, () => {
        const before = this.#doc
        createdId = allocatePrefixedId(
          [
            ...before.frameSections,
            ...before.surfaceSections,
            ...before.solidSections,
            ...before.cableSections,
          ].map((section) => section.id),
          'sec',
        )
        this.#doc = {
          ...before,
          frameSections: [...before.frameSections, { ...definition, id: createdId }],
        }
        return () => {
          this.#doc = {
            ...this.#doc,
            frameSections: removeByStringId(this.#doc.frameSections, createdId),
          }
        }
      }),
    )
    return createdId
  }

  /** 新建面截面（单 part + 厚度），返回分配到的 id（`sec-N`）。 */
  addSurfaceSection(definition: Omit<SurfaceSection, 'id'>): string {
    this.#assertSectionFamily(definition, 'surface')
    let createdId = ''
    this.#runCommand(
      defineCommand(`新建面截面 ${definition.name}`, () => {
        const before = this.#doc
        createdId = allocatePrefixedId(
          [
            ...before.frameSections,
            ...before.surfaceSections,
            ...before.solidSections,
            ...before.cableSections,
          ].map((section) => section.id),
          'sec',
        )
        this.#doc = {
          ...before,
          surfaceSections: [...before.surfaceSections, { ...definition, id: createdId }],
        }
        return () => {
          this.#doc = {
            ...this.#doc,
            surfaceSections: removeByStringId(this.#doc.surfaceSections, createdId),
          }
        }
      }),
    )
    return createdId
  }

  /** 新建体块截面（只有材料引用），返回分配到的 id（`sec-N`）。 */
  addSolidSection(definition: Omit<SolidSection, 'id'>): string {
    this.#assertSectionFamily(definition, 'solid')
    let createdId = ''
    this.#runCommand(
      defineCommand(`新建体块截面 ${definition.name}`, () => {
        const before = this.#doc
        createdId = allocatePrefixedId(
          [
            ...before.frameSections,
            ...before.surfaceSections,
            ...before.solidSections,
            ...before.cableSections,
          ].map((section) => section.id),
          'sec',
        )
        this.#doc = {
          ...before,
          solidSections: [...before.solidSections, { ...definition, id: createdId }],
        }
        return () => {
          this.#doc = {
            ...this.#doc,
            solidSections: removeByStringId(this.#doc.solidSections, createdId),
          }
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个框架截面——可撤销；引用了它的框架构件会失效。 */
  updateFrameSection(id: string, definition: Omit<FrameSection, 'id'>): void {
    const previous = this.getFrameSection(id)
    if (!previous) throw new Error(`未知框架截面: ${JSON.stringify(id)}`)
    this.#assertSectionFamily(definition, 'frame')
    const next: FrameSection = { ...definition, id }

    this.#runCommand(
      defineCommand(`改框架截面 ${id}`, () => {
        this.#doc = { ...this.#doc, frameSections: replaceByStringId(this.#doc.frameSections, next) }
        this.#invalidateSectionUsers('frame', id)
        return () => {
          this.#doc = {
            ...this.#doc,
            frameSections: replaceByStringId(this.#doc.frameSections, previous),
          }
          this.#invalidateSectionUsers('frame', id)
        }
      }),
    )
  }

  /** 整体替换一个面截面——可撤销；引用了它的面构件会失效。 */
  updateSurfaceSection(id: string, definition: Omit<SurfaceSection, 'id'>): void {
    const previous = this.getSurfaceSection(id)
    if (!previous) throw new Error(`未知面截面: ${JSON.stringify(id)}`)
    this.#assertSectionFamily(definition, 'surface')
    const next: SurfaceSection = { ...definition, id }

    this.#runCommand(
      defineCommand(`改面截面 ${id}`, () => {
        this.#doc = {
          ...this.#doc,
          surfaceSections: replaceByStringId(this.#doc.surfaceSections, next),
        }
        this.#invalidateSectionUsers('surface', id)
        return () => {
          this.#doc = {
            ...this.#doc,
            surfaceSections: replaceByStringId(this.#doc.surfaceSections, previous),
          }
          this.#invalidateSectionUsers('surface', id)
        }
      }),
    )
  }

  /** 整体替换一个体块截面——可撤销；引用了它的体块构件会失效。 */
  updateSolidSection(id: string, definition: Omit<SolidSection, 'id'>): void {
    const previous = this.getSolidSection(id)
    if (!previous) throw new Error(`未知体块截面: ${JSON.stringify(id)}`)
    this.#assertSectionFamily(definition, 'solid')
    const next: SolidSection = { ...definition, id }

    this.#runCommand(
      defineCommand(`改体块截面 ${id}`, () => {
        this.#doc = { ...this.#doc, solidSections: replaceByStringId(this.#doc.solidSections, next) }
        this.#invalidateSectionUsers('solid', id)
        return () => {
          this.#doc = {
            ...this.#doc,
            solidSections: replaceByStringId(this.#doc.solidSections, previous),
          }
          this.#invalidateSectionUsers('solid', id)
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
  removeFrameSection(id: string): void {
    const section = this.getFrameSection(id)
    if (!section) throw new Error(`未知框架截面: ${JSON.stringify(id)}；可能已被删除。`)
    this.#assertSectionUnreferenced('frame', id, section.name)

    this.#runCommand(
      defineCommand(`删框架截面 ${id}`, () => {
        this.#doc = { ...this.#doc, frameSections: removeByStringId(this.#doc.frameSections, id) }
        return () => {
          this.#doc = { ...this.#doc, frameSections: [...this.#doc.frameSections, section] }
        }
      }),
    )
  }

  /** 删除面截面——可撤销；被面构件引用时拒绝删除（理由同上）。 */
  removeSurfaceSection(id: string): void {
    const section = this.getSurfaceSection(id)
    if (!section) throw new Error(`未知面截面: ${JSON.stringify(id)}；可能已被删除。`)
    this.#assertSectionUnreferenced('surface', id, section.name)

    this.#runCommand(
      defineCommand(`删面截面 ${id}`, () => {
        this.#doc = {
          ...this.#doc,
          surfaceSections: removeByStringId(this.#doc.surfaceSections, id),
        }
        return () => {
          this.#doc = { ...this.#doc, surfaceSections: [...this.#doc.surfaceSections, section] }
        }
      }),
    )
  }

  /** 删除体块截面——可撤销；被 solid 构件引用时拒绝删除。 */
  removeSolidSection(id: string): void {
    const section = this.getSolidSection(id)
    if (!section) throw new Error(`未知体块截面: ${JSON.stringify(id)}；可能已被删除。`)
    this.#assertSectionUnreferenced('solid', id, section.name)

    this.#runCommand(
      defineCommand(`删体块截面 ${id}`, () => {
        this.#doc = { ...this.#doc, solidSections: removeByStringId(this.#doc.solidSections, id) }
        return () => {
          this.#doc = { ...this.#doc, solidSections: [...this.#doc.solidSections, section] }
        }
      }),
    )
  }

  /* ───────────── Link 属性库 CRUD（v10，ADR-0100） ───────────── */

  /** 当前文档的全部 Link 属性定义（只读；缺省 = 空）。 */
  linkProperties(): readonly LinkPropertyDef[] {
    return this.#doc.linkProperties ?? []
  }

  /** 按 id 取 Link 属性；不存在返回 `undefined`。 */
  getLinkProperty(id: string): LinkPropertyDef | undefined {
    return (this.#doc.linkProperties ?? []).find((property) => property.id === id)
  }

  /**
   * 新建 Link 属性，返回实际使用的 id。
   *
   * `definition.id` 非空字符串时使用它（并校验文档内唯一）；缺省 / 空串时自动
   * 分配 `linkprop-N`。`name` 必须非空且唯一。定义本身（类型、方向属性、
   * 曲线、耦合 / 频变矩阵）用 v10 文档校验器检查：只拦**本次新引入**的 error，
   * 因此 editable 打开的坏文档也能继续补属性。
   *
   * 一条命令 = 一步撤销；不改变单元几何，但 Link 属性是求解输入，结果必须失效。
   */
  addLinkProperty(definition: LinkPropertyDef): string {
    if (!isRecord(definition)) {
      throw new Error(
        `Link 属性定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { id, name, type, directions, … } 形式的定义。',
      )
    }
    const before = this.#doc.linkProperties ?? []
    const providedId: unknown = definition.id
    let id: string
    if (providedId === undefined || providedId === '') {
      id = allocateLinkPropertyId(before)
    } else if (typeof providedId === 'string') {
      id = providedId
    } else {
      throw new Error(
        `Link 属性 id=${describeValue(providedId)} 必须是字符串（非空字符串，或空串 / 缺省由仓库分配 linkprop-N）。`,
      )
    }
    const nextDefinition: LinkPropertyDef = { ...definition, id }
    const next = { ...this.#doc, linkProperties: [...before, nextDefinition] }
    this.#assertNoNewLinkPropertyErrors(next, `新建 Link 属性 ${JSON.stringify(id)}`)
    this.#runCommand(
      defineCommand(`新建 Link 属性 ${id}`, () => {
        this.#doc = { ...this.#doc, linkProperties: [...before, nextDefinition] }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, linkProperties: before }
          this.#invalidateResult()
        }
      }),
    )
    return id
  }

  /**
   * 整体替换一条 Link 属性（保持 id）——可撤销；引用它的 Link 构件按新属性
   * 求解，结果失效。id 不存在报错；name 唯一与定义合法性与新增同一套校验。
   */
  updateLinkProperty(id: string, definition: Omit<LinkPropertyDef, 'id'>): void {
    const before = this.#doc.linkProperties ?? []
    const previous = before.find((property) => property.id === id)
    if (previous === undefined) {
      throw new Error(`未知 Link 属性: ${JSON.stringify(id)}；可能已被删除。`)
    }
    if (!isRecord(definition)) {
      throw new Error(
        `Link 属性定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { name, type, directions, … } 形式的定义（id 由参数保持）。',
      )
    }
    const nextDefinition: LinkPropertyDef = { ...definition, id }
    const next = {
      ...this.#doc,
      linkProperties: before.map((property) =>
        property.id === id ? nextDefinition : property,
      ),
    }
    this.#assertNoNewLinkPropertyErrors(next, `修改 Link 属性 ${JSON.stringify(id)}`)
    this.#runCommand(
      defineCommand(`改 Link 属性 ${id}`, () => {
        this.#doc = {
          ...this.#doc,
          linkProperties: (this.#doc.linkProperties ?? []).map((property) =>
            property.id === id ? nextDefinition : property,
          ),
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            linkProperties: (this.#doc.linkProperties ?? []).map((property) =>
              property.id === id ? previous : property,
            ),
          }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 删除一条 Link 属性——可撤销。
   *
   * **仍被 Link 构件引用时拒绝删除**并列出这些构件：级联删掉引用会让 Link
   * 失去属性（或悄悄变成"没有刚度"），算出来结果偏小却没有提示；请先改引用。
   */
  removeLinkProperty(id: string): void {
    const before = this.#doc.linkProperties ?? []
    const property = before.find((candidate) => candidate.id === id)
    if (property === undefined) {
      throw new Error(`未知 Link 属性: ${JSON.stringify(id)}；可能已被删除。`)
    }
    const references = this.#doc.members.filter(
      (member) => member.kind === 'link' && member.linkPropertyId === id,
    )
    if (references.length > 0) {
      throw new Error(
        `Link 属性 ${property.name}（id ${JSON.stringify(id)}）仍被 ${references.length} 根 Link 构件引用：` +
          references
            .map((member) => `构件 ${member.id}${member.name === undefined ? '' : `（${member.name}）`}`)
            .join('、') +
          '。请先把这些构件改到别的属性（或删除构件），再删除该属性。',
      )
    }
    this.#runCommand(
      defineCommand(`删 Link 属性 ${id}`, () => {
        this.#doc = {
          ...this.#doc,
          linkProperties: (this.#doc.linkProperties ?? []).filter(
            (candidate) => candidate.id !== id,
          ),
        }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, linkProperties: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /** 新建索截面（材料 + 面积，无 I / J），返回分配到的 id（`sec-N`）。 */
  addCableSection(definition: Omit<CableSection, 'id'>): string {
    this.#assertSectionFamily(definition, 'cable')
    let createdId = ''
    this.#runCommand(
      defineCommand(`新建索截面 ${definition.name}`, () => {
        const before = this.#doc
        createdId = allocatePrefixedId(
          [
            ...before.frameSections,
            ...before.surfaceSections,
            ...before.solidSections,
            ...before.cableSections,
          ].map((section) => section.id),
          'sec',
        )
        this.#doc = {
          ...before,
          cableSections: [...before.cableSections, { ...definition, id: createdId }],
        }
        return () => {
          this.#doc = {
            ...this.#doc,
            cableSections: removeByStringId(this.#doc.cableSections, createdId),
          }
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个索截面——可撤销；引用了它的索构件会失效。 */
  updateCableSection(id: string, definition: Omit<CableSection, 'id'>): void {
    const previous = this.getCableSection(id)
    if (!previous) throw new Error(`未知索截面: ${JSON.stringify(id)}`)
    this.#assertSectionFamily(definition, 'cable')
    const next: CableSection = { ...definition, id }

    this.#runCommand(
      defineCommand(`改索截面 ${id}`, () => {
        this.#doc = { ...this.#doc, cableSections: replaceByStringId(this.#doc.cableSections, next) }
        this.#invalidateSectionUsers('cable', id)
        return () => {
          this.#doc = {
            ...this.#doc,
            cableSections: replaceByStringId(this.#doc.cableSections, previous),
          }
          this.#invalidateSectionUsers('cable', id)
        }
      }),
    )
  }

  /** 删除索截面——可撤销；被 cable 构件引用时拒绝删除。 */
  removeCableSection(id: string): void {
    const section = this.getCableSection(id)
    if (!section) throw new Error(`未知索截面: ${JSON.stringify(id)}；可能已被删除。`)
    this.#assertSectionUnreferenced('cable', id, section.name)

    this.#runCommand(
      defineCommand(`删索截面 ${id}`, () => {
        this.#doc = { ...this.#doc, cableSections: removeByStringId(this.#doc.cableSections, id) }
        return () => {
          this.#doc = { ...this.#doc, cableSections: [...this.#doc.cableSections, section] }
        }
      }),
    )
  }

  /**
   * 截面定义的结构性守卫：族必须一致；frame / surface 的 parts 非空。
   *
   * 体块截面是 v8 的**第三族**：它没有 parts / 厚度，唯一内容是指向材料的
   * `materialId`（ADR-0059）。P4-A 的索截面是**第四族**：材料 + 面积，同样
   * 没有 parts。所以 `parts` 非空只对 frame / surface 成立。
   */
  #assertSectionFamily(
    definition: { readonly family?: unknown; readonly parts?: readonly unknown[] },
    family: SectionFamilyName,
  ): void {
    if (definition.family !== family) {
      throw new Error(
        `截面定义的 family=${describeValue(definition.family)} 与入口不符（期望 ${JSON.stringify(family)}）：` +
          'frame / surface / solid / cable 四族各走各的集合，放错集合会让构件按 kind 找不到它。',
      )
    }
    if (family === 'solid' || family === 'cable') return
    if (!Array.isArray(definition.parts) || definition.parts.length === 0) {
      throw new Error(
        '截面定义必须至少包含一个 part（v8 的几何即 part）；parts 不能为空。',
      )
    }
  }

  /** 删除前的引用检查：只查**同族**构件。 */
  #assertSectionUnreferenced(category: SectionFamilyName, id: string, name: string): void {
    const references = this.#doc.members.filter(
      (member) => member.sectionId === id && sectionFamilyOfMemberKind(member.kind) === category,
    )
    if (references.length === 0) return
    const names = references.map((member) => `${member.id}（${member.name ?? member.kind}）`).join('、')
    const label =
      category === 'frame'
        ? '框架截面'
        : category === 'surface'
          ? '面截面'
          : category === 'cable'
            ? '索截面'
            : '体块截面'
    throw new Error(
      `${label} ${name}（id ${JSON.stringify(id)}）仍被 ${references.length} 个构件引用：${names}。` +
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
    const previous = this.#doc.analysisConfig
    this.#runCommand(
      defineCommand('改分析设置', () => {
        this.#doc = { ...this.#doc, analysisConfig: config }
        return () => {
          this.#doc = { ...this.#doc, analysisConfig: previous }
        }
      }),
    )
  }

  /* ─────────────────────────── 材料定义 CRUD（v8 材料对象） ─────────────────────────── */
  /** 新建材料定义，返回分配到的 id（`mat-N`）。 */
  addMaterial(definition: Omit<StructMaterial, 'id'>): string {
    let createdId = ''
    this.#runCommand(
      defineCommand(`新建材料 ${definition.name}`, () => {
        const before = this.#doc
        createdId = allocatePrefixedId(
          before.materials.map((material) => material.id),
          'mat',
        )
        this.#doc = {
          ...before,
          materials: [...before.materials, { ...definition, id: createdId }],
        }
        return () => {
          this.#doc = {
            ...this.#doc,
            materials: removeByStringId(this.#doc.materials, createdId),
          }
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个材料定义——可撤销；引用了它的截面 / 构件会失效。 */
  updateMaterial(id: string, definition: Omit<StructMaterial, 'id'>): void {
    const previous = this.getMaterial(id)
    if (!previous) throw new Error(`未知材料: ${JSON.stringify(id)}`)
    const next: StructMaterial = { ...definition, id }

    this.#runCommand(
      defineCommand(`改材料 ${id}`, () => {
        this.#doc = { ...this.#doc, materials: replaceByStringId(this.#doc.materials, next) }
        this.#invalidateMaterialUsers(id)
        return () => {
          this.#doc = { ...this.#doc, materials: replaceByStringId(this.#doc.materials, previous) }
          this.#invalidateMaterialUsers(id)
        }
      }),
    )
  }

  /** 删除材料定义——可撤销；仍被截面引用时拒绝删除（理由同 `removeSection`）。 */
  removeMaterial(id: string): void {
    const material = this.getMaterial(id)
    if (!material) throw new Error(`未知材料: ${JSON.stringify(id)}`)
    const references = this.#sectionsUsingMaterial(id)
    if (references.length > 0) {
      throw new Error(
        `材料 ${material.name}（id ${JSON.stringify(id)}）仍被 ${references.length} 条截面引用：` +
          `${references.join('、')}。` +
          'v8 的材料由截面承载（parts / SolidSection.materialId），请先改掉这些截面的材料引用' +
          '或删除这些截面，再删除该材料定义。',
      )
    }
    const before = this.#doc.materials

    this.#runCommand(
      defineCommand(`删材料 ${id}`, () => {
        this.#doc = { ...this.#doc, materials: removeByStringId(this.#doc.materials, id) }
        return () => {
          this.#doc = { ...this.#doc, materials: before }
        }
      }),
    )
  }

  /** 引用了某条材料的所有截面（错误消息 / 失效图用）。 */
  #sectionsUsingMaterial(materialId: string): readonly string[] {
    const references: string[] = []
    for (const section of this.#doc.frameSections) {
      if (sectionUsesMaterial(section, materialId)) {
        references.push(`框架截面 ${JSON.stringify(section.name)}（${section.id}）`)
      }
    }
    for (const section of this.#doc.surfaceSections) {
      if (sectionUsesMaterial(section, materialId)) {
        references.push(`面截面 ${JSON.stringify(section.name)}（${section.id}）`)
      }
    }
    for (const section of this.#doc.solidSections) {
      if (section.materialId === materialId) {
        references.push(`体块截面 ${JSON.stringify(section.name)}（${section.id}）`)
      }
    }
    for (const section of this.#doc.cableSections) {
      if (section.materialId === materialId) {
        references.push(`索截面 ${JSON.stringify(section.name)}（${section.id}）`)
      }
    }
    return references
  }

  /**
   * 删除分组——可撤销。
   *
   * 仍有子分组时拒绝删除：级联删除会把一整棵子树悄悄从模型树里抹掉，
   * 用户只会看到"楼层少了"却查不到是谁删的。先移走或删掉子分组再删父级。
   *
   * 同一命令里把所有成员 `groupIds` 中的该组去掉（ADR-0035 D3）：成员关系是
   * 单一真相源，删组后留下悬空 id 会让校验报 `member-group-missing`。组成员
   * 关系被清理，但**构件本身保留**——删组不是删构件，这是一条可撤销的编辑命令。
   *
   * v7 里连接是 `members` 中 `kind: 'link'` 的条目，与构件共用 `groupIds`，
   * 所以一次扫描 `members` 就把两类成员都清理干净；组的 `jointIds` 随组删除
   * 自动消失。
   */
  removeGroup(id: number): void {
    const group = this.getGroupV8(id)
    if (!group) throw new Error(`未知分组: ${id}`)
    const children = this.#doc.groups.filter((candidate) => candidate.parentId === id)
    if (children.length > 0) {
      const names = children.map((child) => `${child.id}（${child.name}）`).join('、')
      throw new Error(
        `分组 ${group.name}（id ${id}）仍有子分组：${names}。` +
          '请先删除或把子分组的 parentId 改到别处，再删除该分组。',
      )
    }
    const beforeGroups = this.#doc.groups
    const beforeMembers = this.#doc.members
    const nextMembers = beforeMembers.map((member) => withGroupMembership(member, id, false))
    this.#runCommand(
      defineCommand(`删分组 ${id}`, () => {
        this.#doc = {
          ...this.#doc,
          groups: removeById(this.#doc.groups, id),
          members: nextMembers,
        }
        return () => {
          this.#doc = { ...this.#doc, groups: beforeGroups, members: beforeMembers }
        }
      }),
    )
  }

  /* ─────────────────────────── 荷载样式 CRUD ─────────────────────────── */

  /**
   * 新建荷载样式，返回分配到的 id（v7：荷载条目锚 joint / 构件）。
   *
   * 样式是**可复用**的：新建本身不改变任何工况；要让它参与计算，
   * 需要再用 `addCase` / `updateCase` 在某条工况里引用它。
   */
  addPattern(definition: Omit<LoadPatternV7, 'id'>): number {
    this.#assertPatternDefinitionV7(definition)
    this.#assertNextIdFresh()
    let createdId = 0
    this.#runCommand(
      defineCommand(`新建荷载样式 ${definition.name}`, () => {
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const pattern: LoadPatternV7 = { ...definition, id: allocation.id }
        this.#doc = {
          ...before,
          nextId: allocation.nextId,
          patterns: [...before.patterns, pattern],
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            nextId: before.nextId,
            patterns: removeById(this.#doc.patterns, allocation.id),
          }
          this.#invalidateResult()
        }
      }),
    )
    return createdId
  }

  /** 整体替换一个荷载样式——可撤销；引用它的工况会一起受到新的荷载。 */
  updatePattern(id: number, definition: Omit<LoadPatternV7, 'id'>): void {
    const previous = findBy(this.#doc.patterns, id)
    if (!previous) throw new Error(`未知荷载样式: ${id}`)
    this.#assertPatternDefinitionV7(definition, id)
    const next: LoadPatternV7 = { ...definition, id }
    // 工况、施工阶段、时程荷载与质量源都按**名字**引用样式：改名必须
    // **同一条命令内**把全部引用一起改掉，否则成功后立刻留下悬空引用。
    const renamed = definition.name !== previous.name
    const renamedCases = renamed
      ? this.#doc.loadCases.map((loadCase) =>
          renamePatternReferencesInCase(loadCase, previous.name, definition.name),
        )
      : this.#doc.loadCases
    const previousCases = this.#doc.loadCases
    const previousMassSources = this.#doc.massSources
    const renamedMassSources =
      renamed && previousMassSources !== undefined
        ? renamePatternReferencesInMassSources(previousMassSources, previous.name, definition.name)
            .sources
        : previousMassSources

    this.#runCommand(
      defineCommand(`改荷载样式 ${id}`, () => {
        this.#doc = {
          ...this.#doc,
          patterns: replaceById(this.#doc.patterns, next),
          ...(renamed ? { loadCases: renamedCases } : {}),
          ...(renamed && renamedMassSources !== undefined
            ? { massSources: renamedMassSources }
            : {}),
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            patterns: replaceById(this.#doc.patterns, previous),
            ...(renamed ? { loadCases: previousCases } : {}),
            ...(renamed && previousMassSources !== undefined
              ? { massSources: previousMassSources }
              : {}),
          }
          this.#invalidateResult()
        }
      }),
    )
  }

  /**
   * 删除荷载样式——可撤销。
   *
   * **仍被工况 / 施工阶段 / 时程荷载 / 质量源引用时拒绝删除**并列出位置：
   * 级联删掉引用会让工况悄悄少一组荷载，算出来的结果偏小却没有任何提示；
   * 列出来由用户先改引用再删。
   */
  removePattern(id: number): void {
    const pattern = findBy(this.#doc.patterns, id)
    if (!pattern) throw new Error(`未知荷载样式: ${id}`)
    const references = patternReferenceLabels(this.#doc, pattern.name)
    if (references.length > 0) {
      throw new Error(
        `荷载样式 ${pattern.name}（id ${id}）仍被 ${references.length} 处引用：` +
          `${references.join('、')}。` +
          '请先在对应工况 / 施工阶段 / 时程荷载 / 质量源里改到别的样式或删除引用，再删除该样式。',
      )
    }
    const before = this.#doc.patterns

    this.#runCommand(
      defineCommand(`删荷载样式 ${id}`, () => {
        this.#doc = { ...this.#doc, patterns: removeById(this.#doc.patterns, id) }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, patterns: before }
          this.#invalidateResult()
        }
      }),
    )
  }

  /* ─────────────────────────── 时程函数 CRUD ─────────────────────────── */

  /** 当前文档的时程函数（只读；缺省 = 空数组）。 */
  timeFunctions(): readonly TimeFunction[] {
    return this.#doc.timeFunctions ?? []
  }

  /** 按 id 取时程函数；不存在返回 `undefined`。 */
  getTimeFunction(id: number): TimeFunction | undefined {
    return (this.#doc.timeFunctions ?? []).find((entry) => entry.id === id)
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
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const timeFunction: TimeFunction = { ...definition, id: allocation.id }
        this.#doc = {
          ...before,
          nextId: allocation.nextId,
          timeFunctions: [...(before.timeFunctions ?? []), timeFunction],
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            nextId: before.nextId,
            timeFunctions: removeById(this.#doc.timeFunctions ?? [], allocation.id),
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
      ? this.#doc.loadCases.map((loadCase) =>
          renameTimeFunctionReference(loadCase, previous.name, definition.name),
        )
      : this.#doc.loadCases
    const previousCases = this.#doc.loadCases
    const before = this.#doc.timeFunctions ?? []

    this.#runCommand(
      defineCommand(`改时程函数 ${id}`, () => {
        this.#doc = {
          ...this.#doc,
          timeFunctions: replaceById(before, next),
          ...(renamed ? { loadCases: renamedCases } : {}),
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            timeFunctions: replaceById(this.#doc.timeFunctions ?? [], previous),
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
    const references = timeFunctionReferenceNames(this.#doc.loadCases, timeFunction.name)
    if (references.length > 0) {
      throw new Error(
        `时程函数 ${timeFunction.name}（id ${id}）仍被 ${references.length} 个时程工况引用：` +
          `${references.map((name) => JSON.stringify(name)).join('、')}。` +
          '请先把这些工况的时程荷载 / 地面加速度函数改到别的函数，再删除它。',
      )
    }
    const before = this.#doc.timeFunctions ?? []
    this.#runCommand(
      defineCommand(`删时程函数 ${id}`, () => {
        this.#doc = { ...this.#doc, timeFunctions: removeById(before, id) }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, timeFunctions: before }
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
    const duplicate = (this.#doc.timeFunctions ?? []).some(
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
    return this.#doc.massSources ?? []
  }

  /** 按 id 取质量源；不存在返回 `undefined`。 */
  getMassSource(id: number): MassSourceDef | undefined {
    return (this.#doc.massSources ?? []).find((entry) => entry.id === id)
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
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const massSource: MassSourceDef = { ...definition, id: allocation.id }
        this.#doc = {
          ...before,
          nextId: allocation.nextId,
          massSources: [...(before.massSources ?? []), massSource],
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            nextId: before.nextId,
            massSources: removeById(this.#doc.massSources ?? [], allocation.id),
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
      ? this.#doc.loadCases.map((loadCase) =>
          renameMassSourceReference(loadCase, previous.name, definition.name),
        )
      : this.#doc.loadCases
    const previousCases = this.#doc.loadCases
    const before = this.#doc.massSources ?? []

    this.#runCommand(
      defineCommand(`改质量源 ${id}`, () => {
        this.#doc = {
          ...this.#doc,
          massSources: replaceById(before, next),
          ...(renamed ? { loadCases: renamedCases } : {}),
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            massSources: replaceById(this.#doc.massSources ?? [], previous),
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
    const references = massSourceReferenceNames(this.#doc.loadCases, massSource.name)
    if (references.length > 0) {
      throw new Error(
        `质量源 ${massSource.name}（id ${id}）仍被 ${references.length} 个工况引用：` +
          `${references.map((name) => JSON.stringify(name)).join('、')}。` +
          '请先把这些工况改到别的质量源（或改回默认材料密度质量），再删除它。',
      )
    }
    const before = this.#doc.massSources ?? []
    this.#runCommand(
      defineCommand(`删质量源 ${id}`, () => {
        this.#doc = { ...this.#doc, massSources: removeById(before, id) }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, massSources: before }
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
    const duplicate = (this.#doc.massSources ?? []).some(
      (entry) => entry.id !== selfId && entry.name === name,
    )
    if (duplicate) {
      throw new Error(
        `质量源名 ${JSON.stringify(name)} 已存在：工况按名字引用质量源，名字必须唯一。请换一个名字。`,
      )
    }
    // 质量源只读样式里的荷载「种类 / 方向 / 分量」，与锚点无关；共用检查函数直接接收 LoadPatternV7。
    const patternByName = new Map<string, LoadPatternV7>()
    for (const pattern of this.#doc.patterns) {
      if (!patternByName.has(pattern.name)) patternByName.set(pattern.name, pattern)
    }
    const issues = massSourceDefinitionIssues(
      { ...definition, id: selfId ?? 0 },
      `质量源 ${JSON.stringify(name)}`,
      'massSource',
      { patternByName },
    )
    const first = issues[0]
    if (first !== undefined) throw new Error(`${first.code}: ${first.message}`)
  }

  /* ─────────────────────────── 反应谱 CRUD ─────────────────────────── */

  /** 当前文档的命名反应谱（只读；缺省 = 空数组）。 */
  responseSpectra(): readonly ResponseSpectrumDef[] {
    return this.#doc.responseSpectra ?? []
  }

  /** 按 id 取命名反应谱；不存在返回 `undefined`。 */
  getResponseSpectrum(id: number): ResponseSpectrumDef | undefined {
    return (this.#doc.responseSpectra ?? []).find((entry) => entry.id === id)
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
        const before = this.#doc
        const allocation = allocateEntityId(before)
        createdId = allocation.id
        const responseSpectrum: ResponseSpectrumDef = { ...definition, id: allocation.id }
        this.#doc = {
          ...before,
          nextId: allocation.nextId,
          responseSpectra: [...(before.responseSpectra ?? []), responseSpectrum],
        }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            nextId: before.nextId,
            responseSpectra: removeById(this.#doc.responseSpectra ?? [], allocation.id),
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
    const before = this.#doc.responseSpectra ?? []
    this.#runCommand(
      defineCommand(`改反应谱 ${id}`, () => {
        this.#doc = { ...this.#doc, responseSpectra: replaceById(before, next) }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            responseSpectra: replaceById(this.#doc.responseSpectra ?? [], previous),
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
    const references = responseSpectrumReferenceNames(this.#doc.loadCases, id)
    if (references.length > 0) {
      throw new Error(
        `反应谱 ${responseSpectrum.name}（id ${id}）仍被 ${references.length} 个工况引用：` +
          `${references.map((name) => JSON.stringify(name)).join('、')}。` +
          '请先把这些工况改到别的谱（或删除工况），再删除它。',
      )
    }
    const before = this.#doc.responseSpectra ?? []
    this.#runCommand(
      defineCommand(`删反应谱 ${id}`, () => {
        this.#doc = { ...this.#doc, responseSpectra: removeById(before, id) }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, responseSpectra: before }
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
    const duplicate = (this.#doc.responseSpectra ?? []).some(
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
        const before = this.#doc
        this.#doc = { ...before, loadCases: [...before.loadCases, definition] }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, loadCases: before.loadCases }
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
        this.#doc = { ...this.#doc, loadCases: replaceByName(this.#doc.loadCases, definition) }
        this.#invalidateResult()
        return () => {
          this.#doc = {
            ...this.#doc,
            loadCases: replaceByName(this.#doc.loadCases, previous),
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
    const combinations = this.#doc.loadCombinations.filter(
      (combination) => combination.factors[name] !== undefined,
    )
    const dependents = this.#doc.loadCases.filter((candidate) => {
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
    const before = this.#doc.loadCases

    this.#runCommand(
      defineCommand(`删荷载工况 ${name}`, () => {
        this.#doc = { ...this.#doc, loadCases: removeByName(this.#doc.loadCases, name) }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, loadCases: before }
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
    this.#assertCombinationResponseSpectrumRule(definition)

    this.#runCommand(
      defineCommand(`新建荷载组合 ${name}`, () => {
        const before = this.#doc
        this.#doc = {
          ...before,
          loadCombinations: [...before.loadCombinations, definition],
        }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, loadCombinations: before.loadCombinations }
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
      this.#doc.loadCombinations.map((combination) => combination.name),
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
      problems.push(...this.#combinationResponseSpectrumRuleProblems(definition, position))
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
        const before = this.#doc
        this.#doc = {
          ...before,
          loadCombinations: [...before.loadCombinations, ...definitions],
        }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, loadCombinations: before.loadCombinations }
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

  /** 组合级 RSA 合成规则：枚举 + 上下文 / 来源方向（与文档校验、运行时同一份判定）。 */
  #assertCombinationResponseSpectrumRule(definition: DocumentLoadCombination): void {
    const problems = this.#combinationResponseSpectrumRuleProblems(definition, 'combination')
    if (problems.length > 0) throw new Error(problems.join('\n'))
  }

  /** 组合级 RSA 合成规则的问题清单（单条 / 批量入口共用）。 */
  #combinationResponseSpectrumRuleProblems(
    definition: {
      readonly name?: unknown
      readonly kind?: unknown
      readonly responseSpectrumRule?: unknown
      readonly factors?: unknown
    },
    position: string,
  ): readonly string[] {
    const rule: unknown = definition.responseSpectrumRule
    if (rule === undefined) return []
    if (!isCombinationResponseSpectrumRule(rule)) {
      return [
        `${position}.responseSpectrumRule=${String(rule)} 不被本程序识别；` +
          `可用值：${COMBINATION_RESPONSE_SPECTRUM_RULES.join(' / ')}（省略 = linear-sum-abs）。`,
      ]
    }
    const factors =
      isRecord(definition.factors) ? definition.factors : ({} as Record<string, unknown>)
    const sources = Object.keys(factors).flatMap((caseName) => {
      const loadCase = this.getCase(caseName)
      if (loadCase === undefined || loadCase.type !== 'response-spectrum') return []
      const factor = factors[caseName]
      return [
        {
          name: caseName,
          ...(typeof factor === 'number' ? { factor } : {}),
          directions: documentResponseSpectrumCaseDirections(loadCase.spec),
        },
      ]
    })
    const combinationName = typeof definition.name === 'string' ? definition.name : '?'
    return responseSpectrumRuleIssues(combinationName, definition.kind, rule, sources).map(
      (issue) => issue.message,
    )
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
    this.#assertCombinationResponseSpectrumRule(definition)
    const duplicate = this.getCombination(definition.name)
    if (duplicate !== undefined && definition.name !== name) {
      throw new Error(
        `荷载组合名 ${JSON.stringify(definition.name)} 已被占用：组合按名字识别，名字必须唯一。`,
      )
    }
    this.#assertCombinationFactors(definition.factors)

    this.#runCommand(
      defineCommand(`改荷载组合 ${name}`, () => {
        this.#doc = {
          ...this.#doc,
          loadCombinations: this.#doc.loadCombinations.map((candidate) =>
            candidate.name === name ? definition : candidate,
          ),
        }
        this.#invalidateResult()
        return () => {
          // 撤销必须按**改写后的名字**定位（允许改名的整体替换）：
          // 按旧名字找会找不到，撤销后旧组合仍然缺席。
          this.#doc = {
            ...this.#doc,
            loadCombinations: this.#doc.loadCombinations.map((candidate) =>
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
    const before = this.#doc.loadCombinations

    this.#runCommand(
      defineCommand(`删荷载组合 ${name}`, () => {
        this.#doc = {
          ...this.#doc,
          loadCombinations: removeByName(this.#doc.loadCombinations, name),
        }
        this.#invalidateResult()
        return () => {
          this.#doc = { ...this.#doc, loadCombinations: before }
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
    // 同一份文档（`#doc` 对象身份未变）重复调用直接复用上一份 IR：
    // `#setV7` 每次写入都换新对象，所以对象身份就是"文档版本"；
    // 不能用 revision 做键——编辑链路里 `#refreshAfterV7MemberEdit` 在
    // revision 递增**之前**派生，用它记账会让紧随其后的读再算一遍。
    if (this.#derived !== undefined && this.#derivedDoc === this.#doc) {
      return this.#derived
    }
    // 派生**直接消费内部 v7 文档**（joints 一等实体）；`snapshot()` 投影成 v6
    // 的旧路已在 P21 删除——那条路会丢掉 `interiorJoints`，也会把
    // "分析结点编号 == joint id"退化成按坐标容差重新发号。
    // 对外结果就是 v7 形态的 `DerivationResult`（含三张映射表）。
    //
    // `skipValidation`：仓库的写入 / 打开路径已经校验过文档，逐次全量校验会让
    // 每次编辑多付一份 O(M)。而且 v6 迁移出的 v7 在极少数**派生仍然支持**的
    // 语义上会被 v7 校验器判成 error（例如两端同坐标的 Link：v6 明确允许并给
    // `link-self-connection` warning，v7 的 `member-joint-duplicate` 更严），
    // 在派生入口再拦一次会把既有合法模型挡在门外。派生自身的能力检查不受影响。
    const result = deriveAnalysisModelV8(this.#doc, this.rules, { skipValidation: true })
    derivationCallTotal += 1
    this.#derived = result
    this.#derivedDoc = this.#doc
    this.#rebuildGraph(result)
    return result
  }

  /**
   * **只读派生**：直接用内部 v7 文档算一份 IR，但不写仓库状态。
   *
   * 与 {@link derive} 的区别只有"写不写"：
   *  - 不写 `#derived`（`derived` 仍是上一次 {@link derive} 的结果）；
   *  - 不重建纵向依赖图；
   *  - 不换 revision、不发事件、**不做任何 v6 投影**
   *    （`snapshot()` 已删除，所以也不存在"投影缓存"）。
   *
   * 为什么需要它：只读读路径（`workbench.derivation()` → `/api/state`、
   * `/api/struct/state`、框架应力、设计插件）只需要一份 IR，不需要"提交一次
   * 派生"。Phase 3 起仓库内部就是 v7，`deriveAnalysisModelV8` 可以直接消费
   * `#doc`；已删除的 `snapshot()` + v6 `deriveAnalysisModel` 路径曾先做一次整份
   * v6 投影（10 万构件实测约 0.35 s），然后按坐标容差重新给分析结点发号——
   * 既慢，也丢掉"分析结点编号 == joint id"这个不变量。
   *
   * `skipValidation` 的理由与 {@link derive} 相同：写入 / 打开路径已经校验过
   * 文档，逐次全量校验会让高频读路径多付一份 O(M)。
   *
   * @param rules 派生规则；缺省用仓库自己的 `rules`。
   * @throws 文档处于分析禁令下（与 {@link derive} 同一判据），或派生能力检查失败。
   */
  deriveReadOnly(rules: DerivationRules = this.rules): DerivationResult {
    if (this.#analysisBlocked) throw this.#analysisBlockedError()
    return deriveAnalysisModelV8(this.#doc, rules, { skipValidation: true })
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

  /** 引用了某截面的构件全部失效。 */
  #invalidateSectionUsers(category: SectionFamilyName, sectionId: string): void {
    for (const member of this.#doc.members) {
      if (member.sectionId !== sectionId) continue
      if (sectionFamilyOfMemberKind(member.kind) !== category) continue
      this.invalidateMember(member.id)
    }
  }

  /** 引用了某材料的构件全部失效（v8：材料经截面间接引用）。 */
  #invalidateMaterialUsers(materialId: string): void {
    for (const member of this.#doc.members) {
      const section = this.#sectionOfMember(member)
      if (section === undefined) continue
      if (sectionUsesMaterial(section, materialId)) this.invalidateMember(member.id)
    }
  }

  /** 构件实际引用的截面定义（按 kind 选族；悬空 / link 返回 undefined）。 */
  #sectionOfMember(
    member: DocumentMemberV8,
  ): FrameSection | SurfaceSection | SolidSection | CableSection | undefined {
    const sectionId = member.sectionId
    if (sectionId === undefined) return undefined
    const family = sectionFamilyOfMemberKind(member.kind)
    return family === undefined ? undefined : this.sectionById(family, sectionId)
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
      if (this.memberV8(id) === undefined) continue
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
   * 荷载样式定义入口守卫（v7）：名字 / 自重系数 + 每一条荷载的锚点与数值。
   *
   * 条目级规则复用 {@link StructModelStore.#assertLoadEntryV7}：样式与单条荷载
   * 编辑只有一份判据，避免"单条能加、批量样式能加、另一个入口才拒绝"的分裂。
   */
  #assertPatternDefinitionV7(definition: Omit<LoadPatternV7, 'id'>, excludeId?: number): void {
    if (!isRecord(definition)) {
      throw new Error(
        `荷载样式定义必须是对象（实际 ${describeValue(definition)}）；` +
          '请传入 { name, kind, loads: [...] } 形式的定义。',
      )
    }
    const name = definition.name
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new Error(
        `荷载样式缺少名字（name 必须是非空字符串，实际 ${String(name)}）：` +
          '名字用于在工况引用与报告里指认样式，请补一个可区分的名字。',
      )
    }
    const trimmedName = name.trim()
    const duplicate = this.#doc.patterns.find(
      (pattern) => pattern.id !== excludeId && pattern.name.trim() === trimmedName,
    )
    if (duplicate !== undefined) {
      throw new Error(
        `荷载样式名称 ${JSON.stringify(trimmedName)} 已存在（id ${duplicate.id}）：` +
          '工况与质量源按样式名引用，重名会导致引用歧义。请换一个名字。',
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
    const loads: unknown = definition.loads
    if (!Array.isArray(loads)) {
      throw new Error(
        `荷载样式 ${name} 的 loads 必须是数组（实际 ${describeValue(loads)}）；` +
          '请给出荷载条目数组（可以是空数组）。',
      )
    }
    // 一条样式可能有上万条楼面荷载：构件索引只建一次，避免每条荷载做一次
    // O(members) 的线性查找。
    const memberIndex = new Map(this.#doc.members.map((member) => [member.id, member] as const))
    for (const [index, load] of loads.entries()) {
      try {
        this.#assertLoadEntryV7(load as LoadV7, memberIndex)
      } catch (error) {
        throw new Error(
          `荷载样式 ${name} 的 loads[${index}] 非法：` +
            (error instanceof Error ? error.message : String(error)),
        )
      }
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
      if (this.#doc.patterns.every((pattern) => pattern.name !== ref.pattern)) {
        const available = this.#doc.patterns.map((pattern) => JSON.stringify(pattern.name))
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
}
