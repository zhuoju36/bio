/**
 * 3D 点画的**编辑端点**（构件 / 节点 / 支座 / Link）：与 HTTP 无关的纯函数。
 *
 * 四条路由（HTTP 帧在 `server.ts`，这里只做校验与写文档）：
 *
 * ```
 * POST /api/struct/members     { action:'create'|'update'|'remove', member?, id? }
 * POST /api/struct/nodes       { action:'create'|'remove', point?, index? }
 * POST /api/struct/restraints  { action:'create'|'update'|'remove', support?, id?, patch? }
 * POST /api/struct/links       { action:'create'|'update'|'remove', link?, id?, patch? }
 * ```
 *
 * Phase 7 起另有 **v7 引用类端点**（支座 / 结点荷载 / 编组 / 刚性连接按 joint id）：
 *
 * ```
 * GET/POST /api/struct/supports      { joint, preset, … }
 * PATCH/DELETE /api/struct/supports/:id
 * POST /api/struct/loads             { action, patternId, load:{ joint, … }, targets:{ jointIds } }
 * POST /api/struct/groups            { action, group, memberIds, linkIds, jointIds }
 * POST /api/struct/rigid-links       { action, rigidLink:{ masterJoint, slaveJoint } }
 * ```
 *
 * 旧 v6 形状（`{member,end}` / `positions` / `nodeRefs`）本阶段**仍保留**
 * （Phase 8 统一删除）：请求里没出现新字段时走原路径，出现 joint 字段时走
 * store 的 v7 方法。v7 引用缺失回 404、同一节点重复约束回 409。
 *
 * ## 统一响应
 *
 * ```ts
 * { ok: true,  action, id?, index?, issues, notes? }   // 200
 * { ok: false, issues }                                // 400（支座端点用 422）
 * ```
 *
 * 支座端点用 422 而不是 400：请求体语法合法、只是字段内容不可处理（例如局部轴
 * 三行不是单位正交右手基）。客户端一律读 `issues`，状态码只帮脚本/日志区分
 * "请求写坏了"与"内容不合法"。
 *
 * `issues` 是**全部**问题（不是第一条）：点画对话框按字段把红框打在对应输入上，
 * 一次列全才能改一次就成功。每条形如
 * `{ code, message, field, severity }`，`field` 指到请求体路径
 * （`member.points[1]`、`member.sectionId`、`support.preset`、`link.stiffness[3]`…）。
 *
 * ## 为什么全部走 `edit()`
 *
 * 与荷载 / 定义端点同一理由：编辑要能撤销、要发 `struct/document-changed`、
 * 要与求解互斥。服务面的 `edit()` 是唯一同时满足这三条的入口（ADR-0017 §一：
 * 编辑不自动重算）。这里**不**直接拿 store 写文档。
 *
 * ## 校验在 `edit()` 之前
 *
 * `edit()` 回调里抛错时，前面的写入已经进了命令栈——"改一半再报错"会让撤销粒度
 * 与用户预期对不上。所以字段级校验（种类、端点、截面/材料引用、长度、Link 的
 * 坐标/刚度）全部在 `edit()` 之前完成，一次列全。`edit()` 之后再做一次
 * `validateProjectDocument`，把"改完的文档还有哪些问题"随成功响应带出去
 * （编辑本身不回滚，撤销是一条命令）。
 *
 * ## 文档 schema 里"结点"怎么表达
 *
 * 文档层**没有结点实体**：构件用 `points` 坐标，派生时按 `nodeKey`
 * （1e-6 m 容差）把重合端点合并成结点。所以"共享端点复用"不是"引用同一个结点
 * id"，而是**把端点坐标对齐到已有控制点**——坐标量化到同一个 `nodeKey` 后，
 * 派生自然只产生一个结点。本模块在写入前做这一步对齐（客户端已按 10 px 吸附，
 * 这里再做一次量化兜底），并把"已删除被端点取代的孤立节点"写进 `notes`。
 *
 * 孤立节点（`ProjectDocument.isolatedNodes`）是**点画锚点**，不是分析实体：
 * 它们能吸附、能作为构件起点，但不能直接加支座/荷载（`SupportTarget` 只允许
 * `member-end`）。Link 不同：它**直接给两个坐标**（`DocumentLink.positions`），
 * 所以端点是孤立节点本身不是问题——问题在答案的另一侧：只有 Link 提供刚度的
 * 端点会让整体矩阵奇异，派生会给 `link-dangling-endpoint` warning。
 */

import {
  MEMBER_ENDS,
  MEMBER_SEGMENTS_MAX,
  MEMBER_SEGMENTS_MIN,
  NODE_SNAP_TOLERANCE,
  SUPPORT_AXES_TOLERANCE,
  SUPPORT_PRESETS,
  TAPER_DEFAULT_SEGMENTS,
  TAPER_KINDS,
  TAPER_MAX_SEGMENTS,
  TAPER_MIN_SEGMENTS,
  TAPER_STATION_MAX,
  TAPER_TOTAL_SEGMENTS_MAX,
  supportPresetFixed,
  StructSpecializationRegistry,
  DEFAULT_SURFACE_BEHAVIOR,
  defaultRigidLinkDofs,
  isFrameKind,
  isSolidKind,
  rigidLinkDofList,
  groupMembershipOf,
  isGroupColor,
  isGroupMembership,
  isMemberJointCountValid,
  memberJointCountsOf,
  isSurfaceBehavior,
  isSurfaceKind,
  nodeKey,
  normalizeNodeRefs,
  parseReleaseEnd,
  releaseMechanismIssues,
  supportAxesResiduals,
  validateProjectDocument,
  validateProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentIssue,
  DocumentLink,
  DocumentMember,
  DocumentRigidLink,
  DocumentRigidLinkV7,
  DocumentMemberReleases,
  DocumentMemberSurface,
  Group,
  GroupMembership,
  GroupV7,
  MemberEnd,
  MemberEndOffsets,
  MemberKind,
  DocumentMemberV7,
  Joint,
  MemberTaper,
  Point3,
  ProjectDocument,
  ProjectDocumentV7,
  ReleaseDof,
  SixDof,
  Support,
  SupportAxes,
  SupportPreset,
  SupportV7,
  SurfaceBehavior,
  SurfaceCorners,
  TaperStation,
} from '@building-in-one/bio-struct-analysis'
import {
  SURFACE_MODELING_PLANARITY_TOLERANCE,
  collectMemberReferences,
  describeSurfacePlanarity,
  inspectSurface,
  previewArray,
  previewClone,
  previewMirrorCopy,
  previewTransform,
  surfacePlanarityExceedsModelingTolerance,
} from '@building-in-one/bio-struct-model'
import type {
  ArrayCommand,
  ArrayCounts,
  ArrayPreview,
  ArrayResult,
  CloneCommand,
  CloneCounts,
  ClonePreview,
  CloneResult,
  DerivationResult,
  GeometryMoveCounts,
  MirrorCommand,
  MirrorCounts,
  MirrorPreview,
  MirrorResult,
  MemberCascadeRemoval,
  MemberDefinitionPatch,
  MemberV7Definition,
  MemberV7Patch,
  MemberReferenceReport,
  StructModelStore,
  TransformCommand,
  TransformCounts,
  TransformPreview,
  TransformResult,
} from '@building-in-one/bio-struct-model'

import type { DerivedWarning } from './derived-warnings.ts'
import { defaultDerivationCache, summarizeDerivation } from './derived-warnings.ts'

/**
 * 本模块真正用到的服务面（`ctx.structAnalysis` 与测试替身都满足）。
 *
 * 不直接声明 `StructAnalysisService`：端点只关心"读文档 / 走一次可撤销编辑"，
 * 依赖整张服务面会让测试必须伪造三十个用不到的方法。
 */
export interface StructEditService {
  /** 当前文档（深副本）。未打开时抛可操作错误。 */
  document(): ProjectDocument
  /**
   * 当前文档的 **v7 形状**（joints 一等实体，深副本）——joints 编辑端点的读入口。
   *
   * 旧宿主 / 测试替身可能没有这个方法：v7 端点会显式返回 `capability-missing`
   * 而不是静默退回 v6 换算（那会让"编辑路径已切 joints"变成一句空话）。
   */
  documentV7?(): ProjectDocumentV7
  /** 一次可撤销编辑；回调里抛错时不吞异常。 */
  edit(mutate: (store: StructModelStore) => void): void
  /**
   * 完整派生结果（可选；编排服务按文档 revision 缓存，与 `/api/state` 共用）。
   *
   * 编辑响应里的 warning 清单与 `/api/state` 因此只付**一次**派生：编辑后
   * 紧接着的画布刷新不再重算 10 万构件（1.84 s）。
   */
  derivation?(): DerivationResult
}

/**
 * 编辑动作。
 *
 * `move` / `translate` 是 P7.5 的几何移动：`nodes` 端点移动一个节点（joint），
 * `members` 端点整体 / 按 id 平移构件。它们与 create/update/remove 共用同一套
 * 成功 / 失败响应形状，客户端不必为移动单独写一套解析。
 */
export type StructEditAction = 'create' | 'update' | 'remove' | 'move' | 'translate'

/** 一条可操作问题。`field` 指向请求体里的路径（客户端据此定位输入框）。 */
export interface StructEditIssue {
  readonly code: string
  readonly message: string
  readonly field: string
  /** 请求被拒时全是 error；成功响应里的 `issues` 是文档校验结果（含 warning）。 */
  readonly severity: 'error' | 'warning'
}

/** 一次编辑的结果。 */
export type StructEditResult =
  | {
      readonly ok: true
      readonly action: StructEditAction
      /** 新建/更新/删除的实体 id（孤立节点没有 id，见 `index`）。 */
      readonly id?: number
      /**
       * 批量编辑涉及的实体 id（`membersBatchUpdateRequest` /
       * `membersBatchRemoveRequest`）。单条编辑不出现本字段。
       */
      readonly ids?: readonly number[]
      /** 孤立节点在 `isolatedNodes` 里的下标。 */
      readonly index?: number
      /** 文档校验结果（error + warning）；空数组 = 文档仍自洽。 */
      readonly issues: readonly StructEditIssue[]
      /**
       * 编辑后的**派生** warning（`link-dangling-endpoint` 等），与
       * `/api/struct/state.warnings` 同一形状、同一份派生缓存。
       *
       * 只在 Link 编辑的成功响应里给出：连接端点是否悬空必须在保存当场告诉
       * 用户，否则用户要等下一次刷新/求解才看到（`MATRIX_SINGULAR` 离原因太远）。
       * 缺省 = 本次编辑没有要求派生（构件/节点/支座端点）。
       */
      readonly warnings?: readonly DerivedWarning[]
      /**
       * 编辑已写入但**派生不出** warning 清单的原因。
       *
       * 与 `warnings: undefined` 不同：这里显式说明"读不到"，不让客户端把
       * "不知道"当成"没有悬空端点"。
       */
      readonly warningsError?: string
      /**
       * 几何移动（`action: 'move' | 'translate'`）的分类计数。
       *
       * 口径与 store 的 {@link GeometryMoveCounts} 同一份：构件数 / 控制点引用数 /
       * Link 数 / 刚性连接数 / 孤立节点数。缺省 = 本次不是几何移动。
       */
      readonly counts?: GeometryMoveCounts
      /** 对人可见的动作说明（如"端点复用构件 3 的 j 端"）。 */
      readonly notes?: readonly string[]
      /**
       * v7 端点（`joints` 创建 / 更新）成功后的**构件拓扑**：joint id 顺序
       * 与 `DocumentMemberV7.joints` 一致。
       */
      readonly member?: MemberV7Info
      /**
       * v7 端点成功后的**结点明细**（吸附复用的既有结点也会列出）。
       *
       * 客户端画完一根构件后要能立刻知道"这次用的是哪几个 joint"，否则下一次
       * 移动只能按坐标猜身份——那正是 v7 要消灭的东西。
       */
      readonly joints?: readonly JointV7Info[]
      /**
       * 本次删除**级联**移除了哪些引用（只在 `remove` + `cascade:true` 时给出）。
       *
       * 界面据此提示"已一并删除 N 处引用"；缺省（`cascade` 未传 / 无引用）不出现。
       */
      readonly cascaded?: MemberCascadeRemoval
    }
  | {
      readonly ok: false
      readonly issues: readonly StructEditIssue[]
      /** 建议的 HTTP 状态：404 = 引用的实体不存在；409 = 内容冲突（重复约束等）。 */
      readonly status?: 404 | 409
    }

/** 查询构件引用的结果：与编辑端点同一套 `issues` 形状，便于客户端统一展示。 */
export type MemberReferencesResult =
  | (MemberReferenceReport & {
      readonly ok: true
      readonly member: {
        readonly id: number
        readonly kind: string
        readonly name?: string
      }
    })
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] }

/**
 * 批量查询构件引用（一次删 N 根前的**只读**清单）。
 *
 * 与单条 `MemberReferencesResult` 的区别只在形状：`entries` 每项平铺
 * `member` + 三类引用，顺序与请求的 `ids` 一致。用一条请求代替 N 条，
 * 是为了让"批量删除"只触发一次视口重建（P358 问题 3）。
 */
export type MemberReferencesBatchResult =
  | {
      readonly ok: true
      readonly entries: readonly (MemberReferenceReport & {
        readonly member: {
          readonly id: number
          readonly kind: string
          readonly name?: string
        }
      })[]
    }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] }

/** 通用编组端点的动作（构造/改名/删除 + 成员加入/移出）。 */
export type GroupEditAction = 'create' | 'update' | 'remove' | 'assign' | 'unassign'

/**
 * `POST /api/struct/groups` 的结果（ADR-0035）。
 *
 * 成功响应**带最新文档**（不只是 `issues`）：编组的成员关系只存在构件一侧，
 * 客户端重画模型树 / 属性面板需要的正是"改完后的 members[].groupIds"。
 * 只返回 issues 会让客户端在保存后自己猜成员关系，必然与 store 的规范化
 * （去重升序、空集合合并成省略）分叉。
 */
export type GroupEditResult =
  | {
      readonly ok: true
      readonly action: GroupEditAction
      readonly id: number
      readonly issues: readonly StructEditIssue[]
      /** 改完之后该组的**构件**成员数（与模型树同一口径：从构件侧数）。 */
      readonly memberCount: number
      /** 改完之后该组的连接成员数（连接侧 `groupIds`）。 */
      readonly linkCount: number
      /** 改完之后该组的节点引用数（组侧 `nodeRefs`）。 */
      readonly nodeCount: number
      /**
       * v7 请求的节点成员（joint id，升序）。旧 `nodeRefs` 请求不出现该字段；
       * 新客户端按 id 读，不再把"坐标"当成结点身份。
       */
      readonly jointIds?: readonly number[]
      /** 分类计数（树行 / 属性面板的"成员总数 = 构件 + 连接 + 节点"同一口径）。 */
      readonly counts: {
        readonly members: number
        readonly links: number
        readonly nodes: number
      }
      /** 改完后的完整文档；读回失败时缺省并给 `documentError`。 */
      readonly document?: ProjectDocument
      readonly documentError?: string
      readonly notes?: readonly string[]
    }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] }

/**
 * 「按组赋值」可选的属性（P7.3）。
 *
 * 只有这四项：截面 / 材料 / 端部释放 / 面行为——它们都是**单值属性**，同一批
 * 构件赋同一个值才有意义。荷载 / 边界条件不是"属性"而是独立实体（按组施加
 * 荷载属于后续任务），不在本端点范围。
 */
export const GROUP_BATCH_FIELDS = ['sectionId', 'materialId', 'releases', 'surface'] as const

export type GroupBatchField = (typeof GROUP_BATCH_FIELDS)[number]

/**
 * 一个被跳过的**成员对象**的如实说明。
 *
 * P7.4 起编组可以含连接与节点引用，而批量赋值只作用于构件：连接逐条、节点逐项
 * 记进 `skipped`（`target` 区分是哪一类），不静默跳过——否则用户会以为整组都改了。
 * 节点没有实体 id，`id` 用它在 `nodeRefs` 里的 1 基序号，`point` 给出坐标。
 */
export interface GroupBatchSkipped {
  /** 构件 / 连接 id；节点引用用 1 基序号。 */
  readonly id: number
  /** `frame` / `surface` / `solid` / `link` / `node`。 */
  readonly kind: string
  /** 成员对象类别；缺省 = member（旧响应不带该字段）。 */
  readonly target?: 'member' | 'link' | 'node'
  /** 节点引用的坐标（米）；仅 `target: 'node'` 时给出。 */
  readonly point?: Point3
  readonly reason: string
}

/**
 * `POST /api/struct/groups/batch-assign` 的结果。
 *
 * `updated` / `skipped` 是**两条并存的真实清单**：批量赋值只对适用构件种类
 * 生效（面行为只作用面；截面 / 材料按构件种类过滤），被跳过的构件必须如实
 * 报数——静默忽略会让用户以为"整组都改了"。
 */
export type GroupBatchAssignResult =
  | {
      readonly ok: true
      readonly action: 'batch-assign'
      readonly groupId: number
      readonly field: GroupBatchField
      /** 实际写入的构件数（= 一条撤销命令里 updateMember 的条数）。 */
      readonly updated: number
      /** 本次跳过的构件（种类不适用），按文档顺序。 */
      readonly skipped: readonly GroupBatchSkipped[]
      readonly issues: readonly StructEditIssue[]
      readonly notes?: readonly string[]
      readonly document?: ProjectDocument
      readonly documentError?: string
    }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] }

/**
 * 点画允许新建的构件种类。
 *
 * 通用层按维度命名（ADR-0028）：两点绘制造一维构件（`frame`），3 / 4 点绘制
 * 造二维构件（`surface`，三角面 / 四角面）。梁 / 柱 / 支撑是角色，不再出现在
 * kind 里；"只受轴力"由两端释放 ry+rz 表达。体块（`solid`）需要顶点编辑与
 * 体块校验，本入口仍不创建（报 `member-kind-invalid`）。
 */
export const DRAWABLE_MEMBER_KINDS = ['frame', 'surface'] as const

/** 面构件的角点个数：3 = 三角面，4 = 四角面（文档契约 `SurfaceCorners`）。 */
export const SURFACE_CORNER_COUNTS = [3, 4] as const

/** 支座预设的中文名（消息与客户端共用一份措辞）。 */
const PRESET_LABELS: Readonly<Record<SupportPreset, string>> = {
  fixed: '固定',
  pinned: '铰接',
  roller: '滚动',
  spring: '弹性',
  'one-way': '单向',
  custom: '自定义',
}

/* ────────────────────────────── 小工具 ────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isEntityId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function isNonNegativeIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isPoint3(value: unknown): value is Point3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/** 安全地把未知值写进错误消息（不依赖可能抛错的 ToPrimitive）。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON
  }
  return `<${typeof value}>`
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function issue(
  code: string,
  message: string,
  field: string,
  severity: StructEditIssue['severity'] = 'error',
): StructEditIssue {
  return { code, message, field, severity }
}

/**
 * 失败结果：只含 `ok:false + issues` 的**窄形状**（不是整个 `StructEditResult`
 * 联合）。构件/节点/支座/连接与编组端点共用同一失败形状；返回窄类型后既能赋给
 * `StructEditResult`，也能赋给 `GroupEditResult`，不必为编组复制一份 fail。
 */
function fail(issues: readonly StructEditIssue[]): {
  readonly ok: false
  readonly issues: readonly StructEditIssue[]
} {
  return { ok: false, issues }
}

/** 读当前文档；未打开时给出可操作错误。 */
function currentDocument(
  service: StructEditService,
): { readonly ok: true; readonly document: ProjectDocument } | { readonly ok: false; readonly result: ReturnType<typeof fail> } {
  let document: ProjectDocument
  try {
    document = service.document()
  } catch (error) {
    return {
      ok: false,
      result: fail([
        issue(
          'document-missing',
          `还没有打开项目文档，无法点画建模：${messageOf(error)}。` +
            '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
          'document',
        ),
      ]),
    }
  }
  return { ok: true, document }
}

/**
 * 预览读文档：**优先 v7**（joints 一等实体），旧宿主退回 v6 快照。
 *
 * 变换 / 复制 / 阵列 / 镜像的预览必须与执行读**同一份**文档形状：
 *  - v7 预览直接按 joint id 判定（`targets.jointIds` 只有 v7 能表达）；
 *  - 旧宿主没有 `documentV7` 时退回 v6 快照，预览函数会一次性迁移到 v7 再算
 *    （历史标签 / 旧工具仍能工作，但不接受 joint id 目标）。
 *
 * 调用点把 `document` 断言成 v6 签名，只为兼容工作树共享 node_modules 解析到
 * 的主仓旧 `d.ts`（它的参数只声明 v6）；预览函数实现里同时接受 v6 / v7，内部
 * 用 `asV7Document` 分派，断言不改变运行时输入。
 */
function previewDocument(
  service: StructEditService,
):
  | { readonly ok: true; readonly document: ProjectDocument | ProjectDocumentV7 }
  | { readonly ok: false; readonly result: ReturnType<typeof fail> } {
  if (typeof service.documentV7 === 'function') {
    const v7 = currentDocumentV7(service)
    return v7.ok ? { ok: true, document: v7.document } : { ok: false, result: v7.result }
  }
  const current = currentDocument(service)
  return current.ok ? { ok: true, document: current.document } : { ok: false, result: current.result }
}

/**
 * 编辑**之前**先校验当前文档。
 *
 * 文档已经有 error 时拒绝写入：点画是在几何上叠加构件，若 id/引用本身已经坏了，
 * 新实体会让"哪一根是刚画的"更难定位，而用户应该先通过定义/文件页把文档修好。
 * 这里列出全部 error 的 code + message，而不是一句"文档无效"。
 */
function documentErrorsOf(document: ProjectDocument): readonly StructEditIssue[] {
  const report = validateProjectDocument(document, {
    specializations: new StructSpecializationRegistry(),
  })
  return report.issues
    .filter((candidate) => candidate.severity === 'error')
    .map((candidate) =>
      issue(
        `document-${candidate.code}`,
        candidate.message,
        typeof candidate.subject === 'string' ? candidate.subject : 'document',
      ),
    )
}

/** 编辑**之后**再校验一次，把文档当前问题（含 warning）随成功响应带出。 */
function documentIssuesAfter(service: StructEditService): readonly StructEditIssue[] {
  try {
    const report = validateProjectDocument(service.document(), {
      specializations: new StructSpecializationRegistry(),
    })
    return report.issues.map((candidate: DocumentIssue) =>
      issue(
        candidate.code,
        candidate.message,
        typeof candidate.subject === 'string' ? candidate.subject : 'document',
        candidate.severity,
      ),
    )
  } catch (error) {
    // 读不回文档是"编辑成功但读不到结果"，不能伪装成 0 问题。
    return [
      issue(
        'document-readback-failed',
        `编辑已写入，但读回文档失败：${messageOf(error)}。请刷新页面确认结果。`,
        'document',
      ),
    ]
  }
}

/**
 * 编辑**之后**再派生一次，把派生 warning 随成功响应带出。
 *
 * 与 `documentIssuesAfter` 是两套口径：`validateProjectDocument` 看的是文档
 * 自洽性，派生 warning 看的是"能不能算"（悬空 Link 的文档完全自洽）。
 * 两者都必须有，客户端不能用其中一份推断另一份。
 *
 * 优先走工作台的 `derivation()`（按 revision 缓存）：编辑后紧接的快照刷新、
 * `/api/state` 与派生子表都命中同一次派生，不再各算一遍。服务面没提供它时
 * （测试替身 / 旧装配）退回既有的文档缓存。
 */
function derivedWarningsAfter(
  service: StructEditService,
): { readonly warnings?: readonly DerivedWarning[]; readonly warningsError?: string } {
  let document: ProjectDocument
  try {
    document = service.document()
  } catch (error) {
    return {
      warningsError:
        `编辑已写入，但读回文档失败，无法重新派生 warning 清单：${messageOf(error)}。` +
        '请刷新页面确认结果。',
    }
  }
  if (typeof service.derivation === 'function') {
    try {
      return { warnings: summarizeDerivation(service.derivation()).warnings }
    } catch {
      // 派生失败的原因由下方历史路径给出（与旧行为同一条文案）。
    }
  }
  const summary = defaultDerivationCache.summarize(document)
  if (summary === undefined) {
    return {
      warningsError:
        '编辑已写入，但当前文档派生产不出 warning 清单（文档可能暂不可派生）。' +
        '请先修好文档校验里的 error，或刷新页面重试；这不等于"没有悬空端点"。',
    }
  }
  return { warnings: summary.warnings }
}

/* ───────────────────── 构件：解析 / 端点复用 / 请求 ───────────────────── */

/** 一个可复用的控制点（构件端点 / 面角点 / 孤立节点）。 */
interface ControlPoint {
  readonly point: Point3
  readonly label: string
}

/** 文档里所有"已有节点"的坐标（写入前对齐用）。 */
function existingControlPoints(document: ProjectDocument): readonly ControlPoint[] {
  const points: ControlPoint[] = []
  for (const member of document.members) {
    if (!Array.isArray(member.points)) continue
    for (const [index, point] of member.points.entries()) {
      if (!isPoint3(point)) continue
      const end = index === 0 ? 'i' : index === member.points.length - 1 ? 'j' : ''
      points.push({
        point,
        label: end === '' ? `构件 ${member.id} 的控制点` : `构件 ${member.id} 的 ${end} 端`,
      })
    }
    if (Array.isArray(member.corners)) {
      for (const corner of member.corners) {
        if (isPoint3(corner)) points.push({ point: corner, label: `构件 ${member.id} 的角点` })
      }
    }
  }
  for (const [index, point] of (document.isolatedNodes ?? []).entries()) {
    if (isPoint3(point)) points.push({ point, label: `孤立节点 isolatedNodes[${index}]` })
  }
  return points
}

/** 端点坐标对齐到已有控制点；返回对齐后的坐标与说明（`undefined` = 没有重合）。 */
function reuseEndpoint(
  point: Point3,
  controlPoints: readonly ControlPoint[],
): { readonly point: Point3; readonly note: string } | undefined {
  const key = nodeKey(point)
  const match = controlPoints.find((candidate) => nodeKey(candidate.point) === key)
  if (match === undefined) return undefined
  return {
    point: [match.point[0], match.point[1], match.point[2]],
    note: `端点 (${point.map((value) => value.toFixed(3)).join(', ')}) 复用${match.label}（坐标已对齐，派生不会多出结点）`,
  }
}

/** 构件端点坐标（`i` = 第一个控制点，`j` = 最后一个）；几何畸形时 `undefined`。 */
function memberEndpoint(member: DocumentMember, end: MemberEnd): Point3 | undefined {
  if (!Array.isArray(member.points) || member.points.length === 0) return undefined
  const point = end === 'i' ? member.points[0] : member.points[member.points.length - 1]
  return isPoint3(point) ? point : undefined
}

/** 落在新建构件端点上的孤立节点条数（用于 `notes`；真正的删除由 store 在同一命令里做）。 */
function isolatedNodesConsumedAt(
  document: ProjectDocument,
  points: readonly Point3[],
): number {
  const keys = new Set(points.map((point) => nodeKey(point)))
  return (document.isolatedNodes ?? []).filter((point) => isPoint3(point) && keys.has(nodeKey(point)))
    .length
}

/** 补丁构造期间可变；对外只以只读的 {@link MemberDefinitionPatch} 返回。 */
type MutableMemberPatch = {
  -readonly [K in keyof Omit<DocumentMember, 'id'>]?: Omit<DocumentMember, 'id'>[K] | undefined
}

/** 一个可选字段在请求里的三种状态：没给 / 显式清空 / 给了值。 */
type FieldOutcome<T> =
  | { readonly kind: 'absent' }
  | { readonly kind: 'clear' }
  | { readonly kind: 'value'; readonly value: T }

/** 是否在 JSON 对象里**显式给出**这个键（`undefined` 也算给了：它与"没给"不同）。 */
function hasOwn(raw: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(raw, key)
}

/** 错误文案里的构件称呼；口径与 `validateProjectDocument` 一致。 */
function memberLabel(id: number | undefined, kind: MemberKind | undefined): string {
  const kindText = kind === undefined ? '未知种类' : String(kind)
  return id === undefined ? `新建构件（${kindText}）` : `构件 ${id}（${kindText}）`
}

/**
 * `beta`（绕自身轴转角，弧度）的形状/适用范围校验。
 *
 * 与校验器 `validateProjectDocument` **同一错误码、同一口径**：
 *  - 非框架（面 / 体块）没有"绕杆轴转"的自由度 → `member-beta-not-applicable`；
 *  - 非有限数 → `member-beta-invalid`（NaN / Infinity 会让截面刚度变成 NaN）。
 *
 * `null` 表示显式清空，交给调用方写出"删除该键"的补丁；缺键 = 保持原值。
 */
function parseBetaField(
  raw: Record<string, unknown>,
  id: number | undefined,
  kind: MemberKind | undefined,
  issues: StructEditIssue[],
): FieldOutcome<number> {
  if (!hasOwn(raw, 'beta')) return { kind: 'absent' }
  const value = raw['beta']
  // 清空是合法操作，即使当前文档里这个字段本来就不该出现（修坏文档）。
  if (value === null) return { kind: 'clear' }
  if (kind !== undefined && !isFrameKind(kind)) {
    issues.push(
      issue(
        'member-beta-not-applicable',
        `${memberLabel(id, kind)}给出了 beta（绕自身轴转角），` +
          '但只有框架有"绕杆轴转"的自由度；面的朝向由四个角点的顺序决定。' +
          '静默忽略会让用户以为截面已经转过。请改用 corners 的顺序表达朝向，或删除 beta。',
        'member.beta',
      ),
    )
    return { kind: 'absent' }
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    issues.push(
      issue(
        'member-beta-invalid',
        `${memberLabel(id, kind)}的 beta=${describeValue(value)} 非法：` +
          '必须是有限数（弧度，右手定则、正方向 i→j）；NaN / Infinity 会让截面刚度变成 NaN。' +
          '常见错法是把角度当弧度填（90° 应写 1.5707963267948966）。',
        'member.beta',
      ),
    )
    return { kind: 'absent' }
  }
  return { kind: 'value', value }
}

/**
 * `segments`（构件级细分段数，1–64 整数）的形状/适用范围校验。
 *
 * 与校验器同一错误码、同一口径：
 *  - 非框架（面 / 体块）→ `member-segments-not-applicable`；
 *  - 非整数 / 越界 → `member-segments-invalid`；
 *  - 与变截面叠加 → `member-segments-taper-conflict`（本期 fail-closed）。
 *
 * `null` 表示显式清空（等价于 1），交给调用方写成"删除该键"的补丁。
 * 双向板虚面导荷冲突要读工况 / 虚面几何，这里不抢着判——`edit()` 之后的全量
 * 校验会把 `member-segments-load-only-split-conflict` 带回响应。
 */
function parseSegmentsField(
  raw: Record<string, unknown>,
  id: number | undefined,
  kind: MemberKind | undefined,
  taper: DocumentMember['taper'],
  issues: StructEditIssue[],
): FieldOutcome<number> {
  if (!hasOwn(raw, 'segments')) return { kind: 'absent' }
  const value = raw['segments']
  if (value === null) return { kind: 'clear' }
  if (kind !== undefined && !isFrameKind(kind)) {
    issues.push(
      issue(
        'member-segments-not-applicable',
        `${memberLabel(id, kind)}给出了 segments（构件级细分段数），` +
          '但沿杆长等分只对框架有意义；面派生 shell4 或只导荷，体块没有沿杆长的语义。' +
          '静默忽略会让用户以为细分已经生效。请删除 segments，或把 kind 改成 frame。',
        'member.segments',
      ),
    )
    return { kind: 'absent' }
  }
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MEMBER_SEGMENTS_MIN ||
    value > MEMBER_SEGMENTS_MAX
  ) {
    issues.push(
      issue(
        'member-segments-invalid',
        `${memberLabel(id, kind)}的 segments=${describeValue(value)} 非法：` +
          `必须是 ${String(MEMBER_SEGMENTS_MIN)}–${String(MEMBER_SEGMENTS_MAX)} 的整数` +
          '（沿杆长等分的段数）。0 / 负数 / 小数 / NaN 会让派生出的节点与单元数失去意义；' +
          '不需要细分时请删除该字段（缺省 = 1）。',
        'member.segments',
      ),
    )
    return { kind: 'absent' }
  }
  if (value > 1 && taper !== undefined) {
    issues.push(
      issue(
        'member-segments-taper-conflict',
        `${memberLabel(id, kind)}同时声明了 segments=${String(value)} 与 taper（变截面）：` +
          '变截面已按桩号 + taperSegments 自动细分，本期不支持再叠加构件级细分。' +
          '请先只保留一种：删除 segments，或删除 taper 后再用 segments 做常截面细分。',
        'member.segments',
      ),
    )
    return { kind: 'absent' }
  }
  return { kind: 'value', value }
}

/**
 * `taper`（变截面定义）的形状 / 适用范围校验。
 *
 * 与校验器 `validateProjectDocument` 同一组错误码与判据：
 *  - 非框架 → `member-taper-not-applicable`（静默忽略会让用户以为变截面生效）；
 *  - 不是对象 / 未知键 → `member-taper-invalid`；
 *  - 插值方式未知 → `member-taper-kind-unknown`（不能把 stepped 当 linear）；
 *  - 桩号不是数组 / 少于 2 个 → `member-taper-stations-invalid`；
 *  - 桩号数超上限 → `member-taper-stations-too-many`；
 *  - 桩号不是对象 → `member-taper-station-invalid`；
 *  - `at` 非 [0,1] 有限数 → `member-taper-station-at-invalid`；
 *  - 重复 `at` → `member-taper-station-at-duplicate`；
 *  - 非严格升序 → `member-taper-stations-order`；
 *  - `sectionId` 非法 / 不存在 → `member-taper-station-section-invalid` /
 *    `frame-section-missing`；
 *  - 首末桩号不是精确 0 / 1 → `member-taper-stations-endpoints`。
 *
 * `null` 表示显式清空（回到常截面 `sectionId`），交给调用方写成删除该键的补丁。
 * 逐桩号检查不在第一个坏值处停下：一次列全才能让调用方一次改对；坏桩号之后
 * 清空 `previousAt`，避免拿非法值继续比较产生派生噪音。
 */
function parseTaperField(
  raw: Record<string, unknown>,
  id: number | undefined,
  kind: MemberKind | undefined,
  document: ProjectDocument,
  issues: StructEditIssue[],
): FieldOutcome<MemberTaper> {
  if (!hasOwn(raw, 'taper')) return { kind: 'absent' }
  const value = raw['taper']
  if (value === null) return { kind: 'clear' }
  const local: StructEditIssue[] = []
  const fail = (): FieldOutcome<MemberTaper> => {
    issues.push(...local)
    return { kind: 'absent' }
  }
  if (kind !== undefined && !isFrameKind(kind)) {
    local.push(
      issue(
        'member-taper-not-applicable',
        `${memberLabel(id, kind)} 给出了 taper（变截面），但变截面只对框架有意义：` +
          '面派生 shell4 / 只导荷、没有"沿杆长变截面"，体块按 vertices 给常刚度单元。' +
          '静默忽略会让用户以为变截面已经生效，实际仍按常截面算。请把 kind 改成 frame，或删除 taper。',
        'member.taper',
      ),
    )
    return fail()
  }
  if (!isRecord(value)) {
    local.push(
      issue(
        'member-taper-invalid',
        `${memberLabel(id, kind)} 的 taper 必须是对象 { kind, stations }（或 null 清空），` +
          `实际 ${describeValue(value)}。`,
        'member.taper',
      ),
    )
    return fail()
  }
  for (const key of Object.keys(value)) {
    if (key === 'kind' || key === 'stations') continue
    local.push(
      issue(
        'member-taper-invalid',
        `${memberLabel(id, kind)} 的 taper 含未知键 ${JSON.stringify(key)}：只接受 kind / stations。`,
        'member.taper',
      ),
    )
  }

  const taperKind: unknown = value['kind']
  if (typeof taperKind !== 'string' || !(TAPER_KINDS as readonly string[]).includes(taperKind)) {
    local.push(
      issue(
        'member-taper-kind-unknown',
        `${memberLabel(id, kind)} 的 taper.kind=${describeValue(taperKind)} 不被识别；` +
          `可用值：${TAPER_KINDS.join(' / ')}（linear：桩号间线性插值；stepped：取下侧桩号的截面）。` +
          '不能把未知方式静默当成 linear——那会把阶梯截面算成渐变截面。',
        'member.taper.kind',
      ),
    )
  }

  const rawStations: unknown = value['stations']
  const stations: TaperStation[] = []
  if (!Array.isArray(rawStations)) {
    local.push(
      issue(
        'member-taper-stations-invalid',
        `${memberLabel(id, kind)} 的 taper.stations 必须是数组（实际 ${describeValue(rawStations)}）：` +
          `至少 2 个桩号，且必须包含 at=0（i 端）与 at=1（j 端）。`,
        'member.taper.stations',
      ),
    )
  } else if (rawStations.length < 2) {
    local.push(
      issue(
        'member-taper-stations-invalid',
        `${memberLabel(id, kind)} 的 taper.stations 只有 ${String(rawStations.length)} 个桩号，少于 2 个；` +
          '变截面至少要给出两端（at=0 与 at=1）的截面。',
        'member.taper.stations',
      ),
    )
  } else if (rawStations.length > TAPER_STATION_MAX) {
    local.push(
      issue(
        'member-taper-stations-too-many',
        `${memberLabel(id, kind)} 的 taper.stations 有 ${String(rawStations.length)} 个桩号，` +
          `超过上限 ${String(TAPER_STATION_MAX)} 个；总段数 =（桩号数 − 1）× 每两桩号份数，` +
          '桩号过多会让单元数与自由度失去工程意义。变截面只需要在截面变化处给桩号。',
        'member.taper.stations',
      ),
    )
  } else {
    let previousAt: number | undefined
    for (const [index, station] of rawStations.entries()) {
      const path = `member.taper.stations[${String(index)}]`
      if (!isRecord(station)) {
        local.push(
          issue(
            'member-taper-station-invalid',
            `${memberLabel(id, kind)} 的 taper.stations[${String(index)}] 必须是桩号对象 { at, sectionId }，` +
              `实际 ${describeValue(station)}。`,
            path,
          ),
        )
        previousAt = undefined
        continue
      }
      const at: unknown = station['at']
      const atValid =
        typeof at === 'number' && Number.isFinite(at) && at >= 0 && at <= 1
      if (!atValid) {
        local.push(
          issue(
            'member-taper-station-at-invalid',
            `${memberLabel(id, kind)} 的 taper.stations[${String(index)}].at=${describeValue(at)} 非法：` +
              '必须是 [0, 1] 内的有限数（0 = i 端，1 = j 端）。NaN / Infinity 会让整根构件的截面失去意义，' +
              '越界值只能靠外推取截面、端部没有这种依据。',
            `${path}.at`,
          ),
        )
        previousAt = undefined
      } else {
        const numericAt = at as number
        if (previousAt !== undefined) {
          if (numericAt === previousAt) {
            local.push(
              issue(
                'member-taper-station-at-duplicate',
                `${memberLabel(id, kind)} 的 ${path}.at=${String(numericAt)} 与前一个桩号重复；` +
                  '同一位置有两个截面时"用哪一个"不确定，派生不做"取后一个"这类隐式规则。请合并成一个桩号。',
                `${path}.at`,
              ),
            )
          } else if (numericAt < previousAt) {
            local.push(
              issue(
                'member-taper-stations-order',
                `${memberLabel(id, kind)} 的 ${path}.at=${String(numericAt)} 小于前一个桩号 at=${String(previousAt)}；` +
                  'stations 必须按 at 严格升序（沿 i→j 方向），否则分段会重叠或倒序。',
                `${path}.at`,
              ),
            )
          }
        }
        previousAt = numericAt
      }

      const stationSectionId: unknown = station['sectionId']
      if (!isEntityId(stationSectionId)) {
        local.push(
          issue(
            'member-taper-station-section-invalid',
            `${memberLabel(id, kind)} 的 ${path}.sectionId=${describeValue(stationSectionId)} 不是正整数；` +
              '桩号必须引用文档里已有的框架截面编号。',
            `${path}.sectionId`,
          ),
        )
      } else if (
        !(Array.isArray(document.frameSections) ? document.frameSections : []).some(
          (section) => section.id === stationSectionId,
        )
      ) {
        const isSurfaceSection = (
          Array.isArray(document.surfaceSections) ? document.surfaceSections : []
        ).some((section) => section.id === stationSectionId)
        local.push(
          issue(
            'frame-section-missing',
            `${memberLabel(id, kind)} 的 ${path} 引用了不存在的框架截面 ${String(stationSectionId)}；` +
              (isSurfaceSection
                ? '该 id 是面截面（surfaceSections），变截面桩号只能引用框架截面（frameSections）。'
                : '请先在框架截面定义中补上它，或把该桩号改引用到已有截面。'),
            `${path}.sectionId`,
          ),
        )
      } else if (atValid) {
        stations.push({ at: at as number, sectionId: stationSectionId })
      }
    }

    // 两端必须**精确**是 0 / 1：近似值会派生出一段极短的退化单元。
    // 桩号自身有问题时跳过这条，避免一个坏值再派生两条端点噪音。
    if (local.length === 0) {
      const first = stations[0]
      const last = stations[stations.length - 1]
      if (first === undefined || last === undefined) {
        local.push(
          issue(
            'member-taper-stations-invalid',
            `${memberLabel(id, kind)} 的 taper.stations 解析后没有可用桩号；` +
              '至少需要 at=0（i 端）与 at=1（j 端）两个截面。',
            'member.taper.stations',
          ),
        )
      } else if (first.at !== 0) {
        local.push(
          issue(
            'member-taper-stations-endpoints',
            `${memberLabel(id, kind)} 的 taper.stations 未包含 at=0（i 端）的桩号：首个桩号 at=${String(first.at)}。` +
              '缺端部桩号时 i 端截面只能靠外推猜测，派生不替用户选一种外推规则；请补上 at=0 的桩号。',
            'member.taper.stations[0].at',
          ),
        )
      } else if (last.at !== 1) {
        local.push(
          issue(
            'member-taper-stations-endpoints',
            `${memberLabel(id, kind)} 的 taper.stations 未包含 at=1（j 端）的桩号：末个桩号 at=${String(last.at)}。` +
              '缺端部桩号时 j 端截面只能靠外推猜测，派生不替用户选一种外推规则；请补上 at=1 的桩号。',
            `member.taper.stations[${String(stations.length - 1)}].at`,
          ),
        )
      }
    }
  }

  if (local.length > 0) return fail()
  // 断言安全性：上面的 include 检查已确认 taperKind 属于 TAPER_KINDS；
  // 这里把 string 收窄到 TaperKind，不是绕过未知枚举检查。
  return {
    kind: 'value',
    value: { kind: taperKind as MemberTaper['kind'], stations },
  }
}

/**
 * `taperSegments`（每两个桩号之间的细分份数）的形状 / 适用范围校验。
 *
 * - `null` 清空（回到缺省 `TAPER_DEFAULT_SEGMENTS`）；
 * - 必须是 `[TAPER_MIN_SEGMENTS, TAPER_MAX_SEGMENTS]` 的整数；
 * - 只对框架有意义，且**必须与 taper 同时存在**：没有变截面时这个字段不参与
 *   任何计算，写进文档只会让用户以为细分生效。
 */
function parseTaperSegmentsField(
  raw: Record<string, unknown>,
  id: number | undefined,
  kind: MemberKind | undefined,
  taper: MemberTaper | undefined,
  taperInvalid: boolean,
  issues: StructEditIssue[],
): FieldOutcome<number> {
  if (!hasOwn(raw, 'taperSegments')) return { kind: 'absent' }
  const value = raw['taperSegments']
  if (value === null) return { kind: 'clear' }
  if (kind !== undefined && !isFrameKind(kind)) {
    issues.push(
      issue(
        'member-taper-segments-not-applicable',
        `${memberLabel(id, kind)} 给出了 taperSegments（变截面细分份数），但该字段只对框架有意义；` +
          '请删除 taperSegments，或把 kind 改成 frame。',
        'member.taperSegments',
      ),
    )
    return { kind: 'absent' }
  }
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < TAPER_MIN_SEGMENTS ||
    value > TAPER_MAX_SEGMENTS
  ) {
    issues.push(
      issue(
        'member-taper-segments-invalid',
        `${memberLabel(id, kind)} 的 taperSegments=${describeValue(value)} 非法：` +
          `必须是 ${String(TAPER_MIN_SEGMENTS)}–${String(TAPER_MAX_SEGMENTS)} 的整数` +
          '（每两个桩号之间的细分份数）。0 / 负数 / 小数会让段数失去意义；' +
          '不需要变截面细分时请删除该字段，或用 null 清空。',
        'member.taperSegments',
      ),
    )
    return { kind: 'absent' }
  }
  if (taper === undefined && !taperInvalid) {
    issues.push(
      issue(
        'member-taper-segments-without-taper',
        `${memberLabel(id, kind)} 给出了 taperSegments=${String(value)}，但没有 taper（变截面定义）：` +
          '该字段只在变截面构件的细分上生效，当前不会参与任何计算。' +
          '请同时给出 taper，或删除 taperSegments。',
        'member.taperSegments',
      ),
    )
    return { kind: 'absent' }
  }
  return { kind: 'value', value }
}

/**
 * `surface`（面刚度行为）的形状 / 适用范围校验。
 *
 * 只允许写在 `kind === 'surface'` 的构件上；`surface.behavior` 的取值是
 * `shell / plate / membrane / none`（缺省 shell）。与校验器同一组错误码：
 *
 *  - 非面构件 → `member-surface-behavior-not-applicable`；
 *  - 不是对象 / 出现未知键 → `member-surface-invalid`；
 *  - 行为名非法 → `member-surface-behavior-invalid`。
 *
 * **规范化**：`shell` 与空对象都等于"缺省"，写成"删除该键"的补丁——同一份
 * 物理模型不该有 `{behavior:'shell'}` 与缺字段两种逐位不同的 JSON；`null`
 * 同理表示清空。plate / membrane 仍可写入（文档层允许），派生层再 fail-closed
 * 并给出"未实现"的可操作原因，编辑端点不替派生裁决"能不能算"。
 */
function parseSurfaceField(
  raw: Record<string, unknown>,
  id: number | undefined,
  kind: MemberKind | undefined,
  issues: StructEditIssue[],
): FieldOutcome<DocumentMemberSurface> {
  if (!hasOwn(raw, 'surface')) return { kind: 'absent' }
  const value = raw['surface']
  if (kind !== undefined && !isSurfaceKind(kind)) {
    issues.push(
      issue(
        'member-surface-behavior-not-applicable',
        `${memberLabel(id, kind)} 给出了 surface（面刚度行为），但该字段只对**面**有语义：` +
          '框架没有面内刚度可切换，体块也没有面刚度行为（surface.behavior）字段。请删除 surface，或把 kind 改为 surface。',
        'member.surface',
      ),
    )
    return { kind: 'absent' }
  }
  if (value === null) return { kind: 'clear' }
  if (!isRecord(value)) {
    issues.push(
      issue(
        'member-surface-invalid',
        `${memberLabel(id, kind)} 的 surface 必须是对象 { behavior?: 'shell' | 'plate' | 'membrane' | 'none' }` +
          `（或 null 清空）；实际 ${describeValue(value)}。`,
        'member.surface',
      ),
    )
    return { kind: 'absent' }
  }
  for (const key of Object.keys(value)) {
    if (key === 'behavior') continue
    issues.push(
      issue(
        'member-surface-invalid',
        `${memberLabel(id, kind)} 的 surface 含未知键 ${JSON.stringify(key)}：只接受 behavior。`,
        `member.surface.${key}`,
      ),
    )
  }
  const behavior = value['behavior']
  if (behavior === undefined || behavior === null) return { kind: 'clear' }
  if (!isSurfaceBehavior(behavior)) {
    issues.push(
      issue(
        'member-surface-behavior-invalid',
        `${memberLabel(id, kind)} 的 surface.behavior=${describeValue(behavior)} 非法：` +
          '只接受 shell（壳）/ plate（板）/ membrane（膜）/ none（只导荷）。' +
          '静默按 shell 计算会让用户以为换了刚度行为。',
        'member.surface.behavior',
      ),
    )
    return { kind: 'absent' }
  }
  // shell 是缺省：写成删除键，不把等价异形留在文档里。
  if (behavior === DEFAULT_SURFACE_BEHAVIOR) return { kind: 'clear' }
  return { kind: 'value', value: { behavior } }
}

/**
 * `offsets`（端部刚臂偏移，米、**全局坐标**）的形状/适用范围校验。
 *
 * 与校验器同一口径：非框架（面 / 体块）→ `member-offsets-not-applicable`；不是对象或某端不是
 * 三个有限数 → `member-offsets-invalid`。`offsets: null` 表示整体清空；
 * 端部缺省 = 该端控制点即端面（不是错误）。
 */
function parseOffsetsField(
  raw: Record<string, unknown>,
  id: number | undefined,
  kind: MemberKind | undefined,
  issues: StructEditIssue[],
): FieldOutcome<MemberEndOffsets> {
  if (!hasOwn(raw, 'offsets')) return { kind: 'absent' }
  const value = raw['offsets']
  if (value === null) return { kind: 'clear' }
  if (kind !== undefined && !isFrameKind(kind)) {
    issues.push(
      issue(
        'member-offsets-not-applicable',
        `${memberLabel(id, kind)}给出了 offsets（端部刚臂偏移），` +
          '但只有框架有"构件端面相对节点"的刚臂语义；静默忽略会让用户以为偏心已经生效。' +
          '请删除 offsets（面的几何与偏心由 corners 表达）。',
        'member.offsets',
      ),
    )
    return { kind: 'absent' }
  }
  if (!isRecord(value)) {
    issues.push(
      issue(
        'member-offsets-invalid',
        `${memberLabel(id, kind)}的 offsets 必须是对象 ` +
          '`{ i?: [x,y,z], j?: [x,y,z] }`（米，全局坐标）；' +
          `实际 ${describeValue(value)}。请修正该字段，或删除它（缺省 = 控制点即端面）。`,
        'member.offsets',
      ),
    )
    return { kind: 'absent' }
  }
  const normalized: { i?: Point3; j?: Point3 } = {}
  for (const end of ['i', 'j'] as const) {
    const endValue: unknown = value[end]
    if (endValue === undefined) continue
    if (!isPoint3(endValue)) {
      issues.push(
        issue(
          'member-offsets-invalid',
          `${memberLabel(id, kind)}的 offsets.${end}=${describeValue(endValue)} 非法：` +
            '必须是 3 个有限数值（米，全局坐标）；' +
            '缺分量 / NaN / Infinity 会让刚臂变换矩阵变成 NaN。' +
            '请补齐该端偏移，或删除该端（缺省 = 该端控制点即端面）。',
          `member.offsets.${end}`,
        ),
      )
      return { kind: 'absent' }
    }
    normalized[end] = [endValue[0], endValue[1], endValue[2]]
  }
  return { kind: 'value', value: normalized }
}

/**
 * `releases`（端部释放）的形状与适用范围校验。
 *
 * 与校验器 `validateProjectDocument` **同一份规则**（`releases.ts` 的
 * `parseReleaseEnd` / `releaseMechanismIssues`），错误码也一致：
 *
 *  - 写法：每端必须是 `ux/uy/uz/rx/ry/rz` 的数组，未知分量 / 重复分量拒绝；
 *  - 只允许 frame 类构件（面 / 体块没有端部释放入口）；
 *  - 两端同名平动 / 扭转 → 机构（`ry`/`rz` 两端释放是标准铰，允许）。
 *
 * 空数组 / 只给 `{}` / 两端都空 = **没有释放**（清空该字段），绝不写出
 * `{ i: [], j: [] }` 这种"有字段但无释放"的等价异形——`inputHash` 按原样
 * 哈希数组，空数组与缺字段会得到不同哈希。
 *
 * `null` 表示显式清空；缺键 = 保持原值。
 */
function parseReleasesField(
  raw: Record<string, unknown>,
  id: number | undefined,
  kind: MemberKind | undefined,
  issues: StructEditIssue[],
): FieldOutcome<DocumentMemberReleases> {
  if (!hasOwn(raw, 'releases')) return { kind: 'absent' }
  const value = raw['releases']
  if (value === null) return { kind: 'clear' }
  const subject = { codePrefix: 'member-release', subject: memberLabel(id, kind) }
  if (!isRecord(value)) {
    issues.push(
      issue(
        'member-release-invalid',
        `${subject.subject} 的 releases 必须是对象 ` +
          '`{ i?: [...], j?: [...] }`（每端 6 个可用分量 ux/uy/uz/rx/ry/rz）；' +
          `实际 ${describeValue(value)}。请修正该字段，或传 null 清空（缺省 = 两端刚接）。`,
        'member.releases',
      ),
    )
    return { kind: 'absent' }
  }
  for (const key of Object.keys(value)) {
    if (key === 'i' || key === 'j') continue
    issues.push(
      issue(
        'member-release-invalid',
        `${subject.subject} 的 releases 含未知端 ${JSON.stringify(key)}：只接受 i / j ` +
          '（i 端 = points 的第一个端点，j 端 = 最后一个端点）。',
        `member.releases.${key}`,
      ),
    )
  }
  const parsedI = parseReleaseEnd(value['i'], 'i', subject)
  const parsedJ = parseReleaseEnd(value['j'], 'j', subject)
  for (const endIssue of [...parsedI.issues, ...parsedJ.issues]) {
    issues.push(issue(endIssue.code, endIssue.message, 'member.releases'))
  }
  const hasAnyRelease = parsedI.present || parsedJ.present
  if (hasAnyRelease && kind !== undefined && !isFrameKind(kind)) {
    issues.push(
      issue(
        'member-release-type-unsupported',
        `${subject.subject} 带了端部释放，但该构件种类没有端部释放入口；` +
          '端部释放只支持框架（kind=frame）：面派生 shell4 或只导荷，体块没有“构件端部”这种语义，' +
          '都没有"构件端部"这种语义。' +
          '静默忽略会让用户以为铰接已经生效，实际仍按刚接计算、多出本不存在的弯矩。' +
          '请删除 releases，或把 kind 改为 frame。',
        'member.releases',
      ),
    )
  }
  if (hasAnyRelease && isFrameKind(kind)) {
    for (const mechanism of releaseMechanismIssues(parsedI.dofs, parsedJ.dofs, subject)) {
      issues.push(issue(mechanism.code, mechanism.message, 'member.releases'))
    }
  }
  if (issues.length > 0) return { kind: 'absent' }
  // 固定顺序（parseReleaseEnd 已按 ux/uy/uz/rx/ry/rz 输出），只保留**有释放**的端。
  const normalized: { i?: readonly ReleaseDof[]; j?: readonly ReleaseDof[] } = {}
  if (parsedI.dofs.length > 0) normalized.i = parsedI.dofs
  if (parsedJ.dofs.length > 0) normalized.j = parsedJ.dofs
  if (normalized.i === undefined && normalized.j === undefined) return { kind: 'clear' }
  return { kind: 'value', value: normalized }
}

/* ────────────────────── 面构件角点几何（3 / 4 点） ────────────────────── */

/**
 * 面构件角点的**形状 + 几何**校验（create 与 update 共用）。
 *
 * 检查顺序与文案口径（一次列全，不在第一条返回）：
 *
 *  1. 必须是 3 / 4 个 `[x, y, z]` 有限数；
 *  2. 病态几何：重复点、零面积 / 共线、自交（蝴蝶结）——判据与阈值来自
 *     `@building-in-one/bio-struct-model` 透出的 `surface-quality.ts`（单一实现）；
 *  3. 四角面平面度 `|e1·e3| ≤ 5e-10`（**建模**阈值，方向余弦 + 距离换算）。
 *
 * 5e-10 比派生 / 内核的 1e-9 更严，保证"建模接受的四边形一定通过派生与内核"。
 * 建模入口 fail-closed 是因为用户刚点出来的四个点本来就可以共面，把"非共面"当
 * 成功会悄悄改变用户输入的几何含义。**既有**文档里的翘曲壳读取 / 求解不受影响：
 * 文档校验对壳只给 warning（超 1e-9，与派生同口径），plate / membrane 仍拒绝。
 * 提示级病态（极端内角 / 边长比）不在这里拒绝，写入后由文档校验给 warning。
 *
 * @returns 合法时返回角点数组（交给调用方收窄成 `SurfaceCorners`）；否则 `undefined`
 */
function parseSurfaceCorners(
  raw: unknown,
  subject: string,
  issues: StructEditIssue[],
  field = 'member.corners',
): readonly Point3[] | undefined {
  if (!Array.isArray(raw) || !(SURFACE_CORNER_COUNTS as readonly number[]).includes(raw.length)) {
    issues.push(
      issue(
        'member-corners-missing',
        `${subject} 需要 3 或 4 个角点 corners（沿周边顺序，每个 [x, y, z]，米）：` +
          '3 个 → 三角面（shell3 / plate3 / membrane3），4 个 → 四角面（shell4 / plate4 / membrane4）。' +
          `实际 ${describeValue(raw)}。`,
        field,
      ),
    )
    return undefined
  }
  const corners: Point3[] = []
  for (const [index, candidate] of raw.entries()) {
    if (!isPoint3(candidate)) {
      issues.push(
        issue(
          'member-corners-invalid',
          `${subject} 的第 ${index + 1} 个角点必须是 3 个有限数（米），实际 ${describeValue(candidate)}。`,
          `${field}[${index}]`,
        ),
      )
      continue
    }
    corners.push(candidate)
  }
  if (corners.length !== raw.length) return undefined

  // 病态几何（重复点 / 零面积 / 自交）与平面度都来自
  // `@building-in-one/bio-struct-model` 透出的 `surface-quality.ts` 单一实现。
  // 本入口只拦 `error` 级病态与**建模**平面度 5e-10：
  //  - 建模接受的四边形一定通过派生（1e-9）与内核（1e-9）；
  //  - 提示级（极端内角 / 边长比）不在这里拒绝，写入后由文档校验给出 warning；
  //  - 既有文档里的翘曲壳仍可打开 / 求解（本入口只管新建与改角点）。
  const quality = inspectSurface(corners)
  for (const pathology of quality.pathologies) {
    if (pathology.severity !== 'error') continue
    const code =
      pathology.code === 'duplicate-corners'
        ? 'member-corners-duplicate'
        : pathology.code === 'degenerate-area'
          ? 'member-corners-degenerate'
          : 'member-corners-self-intersecting'
    const target =
      pathology.code === 'duplicate-corners'
        ? `${field}[${String(pathology.corners[1] ?? 0)}]`
        : field
    issues.push(issue(code, `${subject} 的 ${pathology.message}`, target))
  }
  if (quality.fatal) return undefined

  if (corners.length === 4) {
    const planarity = quality.planarity
    if (planarity !== undefined && surfacePlanarityExceedsModelingTolerance(planarity)) {
      issues.push(
        issue(
          'member-corners-non-planar',
          `${subject} 的四个 corners 不共面：${describeSurfacePlanarity(planarity)}，` +
            `超过建模容差 ${SURFACE_MODELING_PLANARITY_TOLERANCE.toExponential(0)}：本入口只接受平面四角面。` +
            'femrs 的平壳会把翘曲投影抹平，这不是曲面壳；请把四个角点放到同一个工作平面上。' +
            '（既有文档里的翘曲壳仍可打开 / 求解；这里只拦新建与改角点。）',
          field,
        ),
      )
    }
  }
  return issues.length === 0 ? corners : undefined
}

/** 角点的可读文本（米，6 位有效数字）。 */
function formatSurfacePoint(point: Point3): string {
  const text = point.map((value) => String(Number(value.toPrecision(6))))
  return `(${text.join(', ')})`
}

/**
 * 面构件的锚点 `points`：`[corners[0], corners[2]]`。
 *
 * 四角面 `corners[2]` 是对角角点、三角面 `corners[2]` 是最后一个角点——与文档
 * 契约（`memberAnchorPoints` / 校验器）同一条公式，不新增"三角面锚点规则"。
 */
function surfaceAnchorsOf(corners: readonly Point3[]): readonly [Point3, Point3] {
  const first = corners[0]
  const third = corners[2]
  if (first === undefined || third === undefined) {
    throw new Error('面构件角点不足 3 个：无法确定 points 锚点。')
  }
  return [first, third]
}

/** 面构件截面必须带正厚度（`none` 只导荷不派生单元，不要求厚度）。 */
function surfaceSectionThicknessIssue(
  section: ProjectDocument['surfaceSections'][number] | undefined,
  subject: string,
  behavior: SurfaceBehavior,
  issues: StructEditIssue[],
): void {
  if (behavior === 'none' || section === undefined) return
  const thickness = section.params?.['thickness']
  if (typeof thickness === 'number' && Number.isFinite(thickness) && thickness > 0) return
  issues.push(
    issue(
      'member-section-thickness-missing',
      `${subject} 引用的面截面 #${section.id}「${section.name}」没有正的 ` +
        `params.thickness（实际 ${describeValue(thickness)}）：壳 / 板 / 膜只用 E、ν 与厚度，` +
        '缺厚度派生会失败。请到定义页给该面截面填厚度（米），或改用只导荷（behavior=none）。',
      'member.sectionId',
    ),
  )
}

/**
 * 解析并校验 `member` 定义。**一次收集全部问题**，不在第一条就返回。
 *
 * 这是 `action:'create'` 的完整定义入口；`action:'update'` 走
 * {@link parseMemberUpdate}（缺键保持原值、`null` 清空）。
 */
function parseMemberDefinition(
  raw: unknown,
  document: ProjectDocument,
): { readonly ok: true; readonly definition: Omit<DocumentMember, 'id'>; readonly points: readonly [Point3, Point3] } | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  const issues: StructEditIssue[] = []
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'member-invalid',
          `缺少 member 对象（实际 ${describeValue(raw)}）：请求体应形如 ` +
            '{"action":"create","member":{"kind":"frame","points":[[0,0,0],[6,0,0]],"sectionId":1,"materialId":2}}；' +
            '面构件形如 {"kind":"surface","corners":[[0,0,0],[4,0,0],[4,3,0],[0,3,0]],"sectionId":11,"materialId":1}。',
          'member',
        ),
      ],
    }
  }

  const kind = raw['kind']
  if (typeof kind !== 'string' || !(DRAWABLE_MEMBER_KINDS as readonly string[]).includes(kind)) {
    issues.push(
      issue(
        'member-kind-invalid',
        `构件种类必须是 ${DRAWABLE_MEMBER_KINDS.join(' / ')} 之一，实际 ${describeValue(kind)}。` +
          '点画能造一维构件（框架，2 点）与二维构件（面，3 / 4 角点）；体块的创建与顶点编辑归 P5.1b / P6；' +
          '"只受轴力"用两端释放 ry+rz 表达，不是另一种 kind。',
        'member.kind',
      ),
    )
  }
  const validKind: MemberKind | undefined =
    typeof kind === 'string' && (DRAWABLE_MEMBER_KINDS as readonly string[]).includes(kind)
      ? (kind as MemberKind)
      : undefined
  const isSurface = validKind === 'surface'

  // ── 几何：框架 = 恰好两个端点；面 = 3 / 4 个角点（corners，可选 points 别名）──
  let points: readonly [Point3, Point3] | undefined
  let corners: readonly Point3[] | undefined
  if (isSurface) {
    const rawPoints = raw['points']
    // 面构件的 AI / 脚本入口用 `points` 传 3 / 4 个角点（工具参数就叫 points）；
    // 文档层的 `points` 是两个锚点。两种写法都接受，但只要一个 3 / 4 角点来源。
    const rawCorners = hasOwn(raw, 'corners')
      ? raw['corners']
      : Array.isArray(rawPoints) && (rawPoints.length === 3 || rawPoints.length === 4)
        ? rawPoints
        : undefined
    if (rawCorners === undefined) {
      issues.push(
        issue(
          'member-corners-missing',
          `面构件必须有 3 或 4 个角点 corners（沿周边顺序，每个 [x, y, z]，米）：` +
            '3 个 → 三角面（shell3 / plate3 / membrane3），4 个 → 四角面（shell4 / plate4 / membrane4）。' +
            `实际 corners=${describeValue(raw['corners'])}、points=${describeValue(rawPoints)}。`,
          'member.corners',
        ),
      )
    } else {
      corners = parseSurfaceCorners(rawCorners, memberLabel(undefined, 'surface'), issues)
      if (corners !== undefined) points = surfaceAnchorsOf(corners)
    }
    // 同时给了两个锚点（文档层 `points`）时校验它与 corners 同口径，避免"两份几何各说各话"。
    if (
      hasOwn(raw, 'points') &&
      Array.isArray(raw['points']) &&
      rawCornerSourceIsCornersField(raw) &&
      (raw['points'].length === 2 || raw['points'].length === 3 || raw['points'].length === 4)
    ) {
      const explicit = raw['points']
      if (explicit.length === 2) {
        const first = explicit[0]
        const second = explicit[1]
        if (
          corners !== undefined &&
          isPoint3(first) &&
          isPoint3(second) &&
          points !== undefined &&
          (nodeKey(first) !== nodeKey(points[0]) || nodeKey(second) !== nodeKey(points[1]))
        ) {
          issues.push(
            issue(
              'member-corners-inconsistent',
              `面构件的 points 与 corners 不一致：points 首点为 ${formatSurfacePoint(first)}、` +
                `末点为 ${formatSurfacePoint(second)}，而契约要求 points[0]=corners[0]、points[last]=corners[2]。` +
                'points 是从 corners 派生的锚点，不需要也不能单独指定；请只给 corners。',
              'member.points',
            ),
          )
        }
      }
    }
  } else if (validKind === 'frame') {
    const rawPoints = raw['points']
    if (!Array.isArray(rawPoints) || rawPoints.length !== 2) {
      issues.push(
        issue(
          'member-points-invalid',
          `框架构件必须有**两个**端点坐标（每个 [x, y, z]，米），实际 ${describeValue(rawPoints)}。`,
          'member.points',
        ),
      )
    } else {
      const first: unknown = rawPoints[0]
      const second: unknown = rawPoints[1]
      if (!isPoint3(first)) {
        issues.push(
          issue(
            'member-points-invalid',
            `起点 ${describeValue(first)} 不是 3 个有限数（米）。`,
            'member.points[0]',
          ),
        )
      }
      if (!isPoint3(second)) {
        issues.push(
          issue(
            'member-points-invalid',
            `终点 ${describeValue(second)} 不是 3 个有限数（米）。`,
            'member.points[1]',
          ),
        )
      }
      if (isPoint3(first) && isPoint3(second)) {
        if (nodeKey(first) === nodeKey(second)) {
          issues.push(
            issue(
              'member-zero-length',
              `两端点重合（长度 0）：(${first.join(', ')}) 与 (${second.join(', ')}) 落在` +
                `同一结点容差 ${NODE_SNAP_TOLERANCE} m 内。构件必须有非零长度；` +
                '请点两个不同的位置，或先改用「节点」放置锚点。',
              'member.points',
            ),
          )
        } else {
          points = [first, second]
        }
      }
    }
  } else if (raw['points'] !== undefined) {
    // kind 已非法：不再按任何一种几何解释 points，避免叠加误导性的第二个错误。
  }

  // ── 截面：按构件类别解析到对应集合（ADR-0045）──────────────────────
  const sectionId = raw['sectionId']
  const sectionCollection =
    validKind === 'surface'
      ? document.surfaceSections
      : validKind === 'frame'
        ? document.frameSections
        : undefined
  const sectionLabel = validKind === 'surface' ? '面截面' : '框架截面'
  let section: ProjectDocument['surfaceSections'][number] | undefined
  if (!isEntityId(sectionId)) {
    issues.push(
      issue(
        'member-section-invalid',
        `截面 id 必须是正整数，实际 ${describeValue(sectionId)}；请先选一个${sectionLabel}定义。`,
        'member.sectionId',
      ),
    )
  } else if (sectionCollection !== undefined) {
    section = sectionCollection.find((candidate) => candidate.id === sectionId) as
      | ProjectDocument['surfaceSections'][number]
      | undefined
    if (section === undefined) {
      issues.push(
        issue(
          'member-section-missing',
          `截面 id ${sectionId} 不是当前文档里的${sectionLabel}（可能已被删除，或它是另一类截面）。` +
            `可用${sectionLabel}：${sectionCollection.map((candidate) => `#${candidate.id} ${candidate.name}`).join('、') || '（没有）'}。` +
            (validKind === 'surface'
              ? '面构件只能引用面截面（surfaceSections）：框架截面只有形状参数、没有厚度。'
              : '框架构件只能引用框架截面（frameSections）：面截面只有厚度、派生不出 A/Iu/Iv/J。'),
          'member.sectionId',
        ),
      )
    }
  } else if (
    document.frameSections.every((candidate) => candidate.id !== sectionId) &&
    document.surfaceSections.every((candidate) => candidate.id !== sectionId)
  ) {
    // kind 非法时只查 id 是否存在；类别正确性等 kind 修好后再判。
    issues.push(
      issue(
        'member-section-missing',
        `截面 id ${sectionId} 不在当前文档里（可能已被删除）。`,
        'member.sectionId',
      ),
    )
  }

  const materialId = raw['materialId']
  if (!isEntityId(materialId)) {
    issues.push(
      issue(
        'member-material-invalid',
        `材料 id 必须是正整数，实际 ${describeValue(materialId)}；请先选一个材料定义。`,
        'member.materialId',
      ),
    )
  } else if (document.materials.every((candidate) => candidate.id !== materialId)) {
    issues.push(
      issue(
        'member-material-missing',
        `材料 id ${materialId} 不在当前文档里（可能已被删除）。` +
          `可用材料：${document.materials.map((candidate) => `#${candidate.id} ${candidate.name}`).join('、') || '（没有）'}。`,
        'member.materialId',
      ),
    )
  }

  const name = raw['name']
  if (name !== undefined && name !== null && (typeof name !== 'string' || name.trim() === '')) {
    issues.push(
      issue(
        'member-name-invalid',
        `构件名称必须是非空字符串（或省略），实际 ${describeValue(name)}。`,
        'member.name',
      ),
    )
  }

  // beta / offsets / releases / segments 只对杆件有意义；校验器对"面 + 这些字段"
  // 的规则必须只有一处口径，所以照旧传 validKind 进去（面构件给这些字段会显式报错）。
  const betaField = parseBetaField(raw, undefined, validKind, issues)
  const offsetsField = parseOffsetsField(raw, undefined, validKind, issues)
  const releasesField = parseReleasesField(raw, undefined, validKind, issues)
  const segmentsField = parseSegmentsField(raw, undefined, validKind, undefined, issues)
  const surfaceField = parseSurfaceField(raw, undefined, validKind, issues)

  // 面行为：缺省 shell；三角面不允许 none（45° 屈服线按矩形四边推导）。
  let behavior: SurfaceBehavior = DEFAULT_SURFACE_BEHAVIOR
  if (surfaceField.kind === 'value' && surfaceField.value.behavior !== undefined) {
    behavior = surfaceField.value.behavior
  }
  if (isSurface && corners !== undefined) {
    const subject = memberLabel(undefined, 'surface')
    if (corners.length === 3 && behavior === 'none') {
      issues.push(
        issue(
          'member-corners-triangle-behavior-unsupported',
          `${subject} 只有 3 个角点（三角面），但 surface.behavior=none（只导荷）：` +
            '只导荷面的 45° 屈服线分配按矩形四边推导，三角面没有对应规则。' +
            '三角面允许 shell / plate / membrane；只导荷请补成 4 个角点。',
          'member.surface.behavior',
        ),
      )
    }
    if (section !== undefined) {
      surfaceSectionThicknessIssue(
        section,
        subject,
        behavior,
        issues,
      )
    }
  }

  if (
    issues.length > 0 ||
    points === undefined ||
    validKind === undefined ||
    !isEntityId(sectionId) ||
    !isEntityId(materialId)
  ) {
    return { ok: false, issues }
  }

  const validSectionId = sectionId
  const validMaterialId = materialId
  const definition: Omit<DocumentMember, 'id'> = {
    kind: validKind,
    points,
    sectionId: validSectionId,
    materialId: validMaterialId,
    ...(corners === undefined ? {} : { corners: corners as SurfaceCorners }),
    ...(surfaceField.kind === 'value' ? { surface: surfaceField.value } : {}),
    ...(typeof name === 'string' && name.trim() !== '' ? { name: name.trim() } : {}),
    ...(betaField.kind === 'value' ? { beta: betaField.value } : {}),
    ...(offsetsField.kind === 'value' ? { offsets: offsetsField.value } : {}),
    ...(releasesField.kind === 'value' ? { releases: releasesField.value } : {}),
    ...(segmentsField.kind === 'value' ? { segments: segmentsField.value } : {}),
  }
  return { ok: true, definition, points }
}

/** 面构件几何是否来自显式的 `corners` 字段（而不是 `points` 3/4 别名）。 */
function rawCornerSourceIsCornersField(raw: Record<string, unknown>): boolean {
  return hasOwn(raw, 'corners') && Array.isArray(raw['corners'])
}

/**
 * 解析 `action:'update'` 的构件**补丁**。
 *
 * ## 为什么不是"整条定义"
 *
 * 界面只改截面时不会把 `beta` / `offsets` 回传；整条替换会把这些没出现的字段
 * 静默抹成 `undefined`——已导入的偏心 / 转角文档在界面里改一次截面就永久丢数据。
 * 所以 update 的语义是补丁：
 *
 *  - **缺键** = 保持原值；
 *  - **显式 `null`** = 清空该可选字段（`beta` / `offsets` / `releases` / `name`）；
 *  - **给了值** = 覆盖。
 *
 * 必填几何（`kind` / `points`）与引用（`sectionId` / `materialId`）在给出时
 * 仍按 create 的口径校验；没给就沿用旧值。返回的补丁交给
 * `store.updateMember(id, patch, 'patch')`，由它合并 + 校验 + 写入一条撤销命令。
 *
 * `releases` 两端都空（`{}` / `[]`）时写成"删除字段"，不写 `{ i: [], j: [] }`：
 * 后者与缺省在物理上等价、在 `inputHash` 上不等价。
 */
function parseMemberUpdate(
  raw: unknown,
  document: ProjectDocument,
  previous: DocumentMember,
): { readonly ok: true; readonly patch: MemberDefinitionPatch } | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  const issues: StructEditIssue[] = []
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'member-invalid',
          `缺少 member 对象（实际 ${describeValue(raw)}）：更新请求应形如 ` +
            '{"action":"update","id":1,"member":{"sectionId":2}}；只给要改的字段即可。',
          'member',
        ),
      ],
    }
  }

  const patch: MutableMemberPatch = {}

  // ── kind：给了才改；合法集合与 create 相同 ─────────────────────────
  if (hasOwn(raw, 'kind')) {
    const kind = raw['kind']
    if (typeof kind !== 'string' || !(DRAWABLE_MEMBER_KINDS as readonly string[]).includes(kind)) {
      issues.push(
        issue(
          'member-kind-invalid',
          `构件种类必须是 ${DRAWABLE_MEMBER_KINDS.join(' / ')} 之一，实际 ${describeValue(kind)}。` +
            '点画能造一维构件（框架）与二维构件（面）；体块的创建与顶点编辑归 P5.1b / P6；' +
            '"只受轴力"用两端释放 ry+rz 表达，不是另一种 kind。',
          'member.kind',
        ),
      )
    } else {
      patch.kind = kind as MemberKind
    }
  }
  const effectiveKind: MemberKind = patch.kind ?? previous.kind

  // ── 几何：框架 = 两个端点；面 = 3 / 4 个角点（corners）──────────────
  //
  // 面构件的 `points` 是**派生锚点**（`[corners[0], corners[2]]`），不是用户直接
  // 编辑的几何；更新只接受 `corners`，并同步写回 points。把"改角点"与"改锚点"
  // 拆成两个入口必然出现两份几何，校验器会报 `member-corners-inconsistent`。
  const kindChanged = patch.kind !== undefined && patch.kind !== previous.kind
  let effectiveCorners: readonly Point3[] | undefined
  if (effectiveKind === 'surface') {
    const rawPoints = raw['points']
    const pointsAsCorners =
      hasOwn(raw, 'points') &&
      Array.isArray(rawPoints) &&
      (rawPoints.length === 3 || rawPoints.length === 4)
        ? rawPoints
        : undefined
    const geometryGiven = hasOwn(raw, 'corners') || pointsAsCorners !== undefined
    let rawCorners: unknown
    if (hasOwn(raw, 'corners')) rawCorners = raw['corners']
    else if (pointsAsCorners !== undefined) rawCorners = pointsAsCorners
    else if (hasOwn(raw, 'points')) {
      issues.push(
        issue(
          'member-corners-missing',
          `${memberLabel(previous.id, 'surface')} 的几何由 3 / 4 个角点 corners 决定：` +
            '`points` 只是从 corners 派生的两个锚点，不能单独改。请给 corners（3 或 4 个 [x,y,z]）。',
          'member.points',
        ),
      )
    } else if (kindChanged) {
      // 从框架改成面：必须显式给新几何；沿用旧框架的两个端点推不出面。
      issues.push(
        issue(
          'member-corners-missing',
          `把构件 ${previous.id} 改成面构件需要 3 或 4 个角点 corners；` +
            '原来的两个端点只够定义框架，推不出另外的角点。请给 corners，或不要改 kind。',
          'member.corners',
        ),
      )
    } else {
      // 同 kind、没改几何：沿用旧 corners，**不再做严格几何复检**。旧文档里的
      // 翘曲四角面在文档校验里只是 warning（内核会投影抹平），改材料 / 截面
      // 不应该因为几何的既有近似而被拒；严格检查只在"这次真的改了角点"时做。
      const previousCorners = previous.corners
      if (
        Array.isArray(previousCorners) &&
        (previousCorners.length === 3 || previousCorners.length === 4)
      ) {
        effectiveCorners = previousCorners
      } else {
        issues.push(
          issue(
            'member-corners-missing',
            `${memberLabel(previous.id, 'surface')} 在文档里没有合法的 corners（3 / 4 个角点）；` +
              '更新面截面 / 材料前请先用 corners 补齐几何。',
            'member.corners',
          ),
        )
      }
    }
    if (geometryGiven) {
      if (rawCorners !== undefined && rawCorners !== null) {
        const parsedCorners = parseSurfaceCorners(
          rawCorners,
          memberLabel(previous.id, 'surface'),
          issues,
        )
        if (parsedCorners !== undefined) {
          effectiveCorners = parsedCorners
          patch.corners = parsedCorners as unknown as SurfaceCorners
          patch.points = surfaceAnchorsOf(parsedCorners)
        }
      } else if (hasOwn(raw, 'corners') && raw['corners'] === null) {
        issues.push(
          issue(
            'member-corners-missing',
            `${memberLabel(previous.id, 'surface')} 必须有 3 / 4 个角点 corners，不能用 null 清空；` +
              '面构件的几何就是这组角点。',
            'member.corners',
          ),
        )
      }
    }
    // 框架专属字段在改成面时清空：面没有端部释放 / 变截面 / 沿杆长细分 /
    // 绕杆轴转角 / 端部偏心的语义。显式给了这些字段时上面已经报错，这里只清
    // "没给但旧值还在"的残留。
    if (kindChanged) {
      patch.beta = undefined
      patch.offsets = undefined
      patch.releases = undefined
      patch.segments = undefined
      patch.taper = undefined
      patch.taperSegments = undefined
    }
  } else if (hasOwn(raw, 'points')) {
    const rawPoints = raw['points']
    if (!Array.isArray(rawPoints) || rawPoints.length !== 2) {
      issues.push(
        issue(
          'member-points-invalid',
          `框架构件必须有**两个**端点坐标（每个 [x, y, z]，米），实际 ${describeValue(rawPoints)}。` +
            '面构件的 3 / 4 个角点请写在 corners 上。',
          'member.points',
        ),
      )
    } else {
      const first: unknown = rawPoints[0]
      const second: unknown = rawPoints[1]
      if (!isPoint3(first)) {
        issues.push(
          issue('member-points-invalid', `起点 ${describeValue(first)} 不是 3 个有限数（米）。`, 'member.points[0]'),
        )
      }
      if (!isPoint3(second)) {
        issues.push(
          issue('member-points-invalid', `终点 ${describeValue(second)} 不是 3 个有限数（米）。`, 'member.points[1]'),
        )
      }
      if (isPoint3(first) && isPoint3(second)) {
        if (nodeKey(first) === nodeKey(second)) {
          issues.push(
            issue(
              'member-zero-length',
              `两端点重合（长度 0）：(${first.join(', ')}) 与 (${second.join(', ')}) 落在` +
                `同一结点容差 ${NODE_SNAP_TOLERANCE} m 内。构件必须有非零长度。`,
              'member.points',
            ),
          )
        } else {
          patch.points = [first, second]
        }
      }
    }
  }
  // 面 → 框架：清掉角点与面行为，否则合并后的文档要么报"corners 被忽略"，
  // 要么报"surface 只对面有意义"，两种都是在写一个自相矛盾的构件。
  if (effectiveKind !== 'surface' && kindChanged) {
    patch.corners = undefined
    if (!hasOwn(raw, 'surface')) patch.surface = undefined
  }

  // ── sectionId / materialId：给了必须是存在的正整数；null 不清空 ─────
  // 截面按**构件类别**解析到对应集合（ADR-0045）：把面截面赋给框架构件
  // 在编辑入口就被拒绝，不留下「能存、求解才炸」的文档。
  const sectionCollection =
    effectiveKind === 'surface' ? document.surfaceSections : document.frameSections
  const sectionLabel = effectiveKind === 'surface' ? '面截面' : '框架截面'
  for (const [key, label, collection] of [
    ['sectionId', sectionLabel, sectionCollection],
    ['materialId', '材料', document.materials],
  ] as const) {
    if (!hasOwn(raw, key)) continue
    const value = raw[key]
    if (!isEntityId(value)) {
      issues.push(
        issue(
          `member-${key === 'sectionId' ? 'section' : 'material'}-invalid`,
          `${label} id 必须是正整数，实际 ${describeValue(value)}；` +
            '想保持原值请省略该字段（不要传 null）。',
          `member.${key}`,
        ),
      )
    } else if (collection.every((candidate) => candidate.id !== value)) {
      issues.push(
        issue(
          `member-${key === 'sectionId' ? 'section' : 'material'}-missing`,
          `${label} id ${value} 不在当前文档里（可能已被删除）。` +
            `可用${label}：${collection.map((candidate) => `#${candidate.id} ${candidate.name}`).join('、') || '（没有）'}。`,
          `member.${key}`,
        ),
      )
    } else {
      patch[key] = value
    }
  }

  // ── name：null 清空 / 非空字符串覆盖 ──────────────────────────────
  if (hasOwn(raw, 'name')) {
    const name = raw['name']
    if (name === null) {
      patch.name = undefined
    } else if (typeof name !== 'string' || name.trim() === '') {
      issues.push(
        issue(
          'member-name-invalid',
          `构件名称必须是非空字符串（或 null 清空），实际 ${describeValue(name)}。`,
          'member.name',
        ),
      )
    } else {
      patch.name = name.trim()
    }
  }

  // ── beta / offsets：本节要修的数据丢失点 ──────────────────────────
  const betaField = parseBetaField(raw, previous.id, effectiveKind, issues)
  if (betaField.kind === 'clear') patch.beta = undefined
  else if (betaField.kind === 'value') patch.beta = betaField.value
  const offsetsField = parseOffsetsField(raw, previous.id, effectiveKind, issues)
  if (offsetsField.kind === 'clear') patch.offsets = undefined
  else if (offsetsField.kind === 'value') patch.offsets = offsetsField.value
  const releasesField = parseReleasesField(raw, previous.id, effectiveKind, issues)
  if (releasesField.kind === 'clear') patch.releases = undefined
  else if (releasesField.kind === 'value') patch.releases = releasesField.value

  // ── taper / taperSegments：变截面定义与细分份数 ─────────────────────
  //
  // 先解析 taper，再让 segments 的"与变截面冲突"规则读**改后**的有效值：
  // 同一次补丁里写 taper 并清掉 segments 应当通过，反之亦然。taper 校验失败
  // 时 taperInvalid=true，taperSegments 不再重复报"没有 taper"的派生噪音。
  const taperField = parseTaperField(raw, previous.id, effectiveKind, document, issues)
  let effectiveTaper: MemberTaper | undefined = previous.taper
  if (taperField.kind === 'clear') {
    patch.taper = undefined
    effectiveTaper = undefined
  } else if (taperField.kind === 'value') {
    patch.taper = taperField.value
    effectiveTaper = taperField.value
  }
  const taperInvalid =
    hasOwn(raw, 'taper') && raw['taper'] !== null && taperField.kind === 'absent'
  const taperSegmentsField = parseTaperSegmentsField(
    raw,
    previous.id,
    effectiveKind,
    effectiveTaper,
    taperInvalid,
    issues,
  )
  if (taperSegmentsField.kind === 'clear') patch.taperSegments = undefined
  else if (taperSegmentsField.kind === 'value') patch.taperSegments = taperSegmentsField.value

  // 总段数 =（桩号数 − 1）× 每两桩号份数。只改 taper / taperSegments 时检查，
  // 避免对一份本来就不自洽的旧文档报派生噪音（文档 error 在入口已经拦下）。
  if (
    effectiveTaper !== undefined &&
    (taperField.kind === 'value' || taperSegmentsField.kind !== 'absent')
  ) {
    const effectiveSegments =
      taperSegmentsField.kind === 'value'
        ? taperSegmentsField.value
        : taperSegmentsField.kind === 'clear'
          ? TAPER_DEFAULT_SEGMENTS
          : (previous.taperSegments ?? TAPER_DEFAULT_SEGMENTS)
    const totalSegments = (effectiveTaper.stations.length - 1) * effectiveSegments
    if (
      Number.isInteger(effectiveSegments) &&
      effectiveSegments >= TAPER_MIN_SEGMENTS &&
      totalSegments > TAPER_TOTAL_SEGMENTS_MAX
    ) {
      issues.push(
        issue(
          'member-taper-total-segments-exceeded',
          `${memberLabel(previous.id, effectiveKind)} 的变截面细分总段数 ${String(totalSegments)}` +
            `（（${String(effectiveTaper.stations.length)} 桩号 − 1）× ${String(effectiveSegments)} 份）` +
            `超过上限 ${String(TAPER_TOTAL_SEGMENTS_MAX)} 段；每段都会派生一个单元与相应自由度，` +
            '总段数失控会把"能不能算"退化成内存问题。请降低 taperSegments 或减少桩号。',
          'member.taperSegments',
        ),
      )
    }
  }

  // segments 与变截面冲突用**改后**的有效 taper 判。
  const segmentsField = parseSegmentsField(
    raw,
    previous.id,
    effectiveKind,
    effectiveTaper,
    issues,
  )
  if (segmentsField.kind === 'clear') patch.segments = undefined
  else if (segmentsField.kind === 'value') patch.segments = segmentsField.value
  // 只改 taper（不给 segments）时，既有的 segments>1 同样会与变截面叠加。
  // 给了 segments 的情况已由 `parseSegmentsField` 按有效 taper 判过，这里不重复。
  if (
    effectiveTaper !== undefined &&
    segmentsField.kind === 'absent' &&
    typeof previous.segments === 'number' &&
    Number.isInteger(previous.segments) &&
    previous.segments > 1
  ) {
    issues.push(
      issue(
        'member-segments-taper-conflict',
        `${memberLabel(previous.id, effectiveKind)} 已有 segments=${String(previous.segments)}，` +
          '又与本次写入的 taper（变截面）叠加：变截面已按桩号 + taperSegments 自动细分，' +
          '本期不支持再叠加构件级细分。请先在同一补丁里清除 segments（写 segments:null），或删除 taper。',
        'member.segments',
      ),
    )
  }

  const surfaceField = parseSurfaceField(raw, previous.id, effectiveKind, issues)
  if (surfaceField.kind === 'clear') patch.surface = undefined
  else if (surfaceField.kind === 'value') patch.surface = surfaceField.value

  // ── 面行为 / 截面厚度的**跨字段**校验 ───────────────────────────────
  // 单字段校验（surface 的形状、sectionId 的类别）分别在上面完成；这里补
  // "三角面 + none 不支持"与"壳 / 板 / 膜需要正厚度"两条组合规则。只在本次
  // 真的改了相关字段（或 kind 变成面）时检查，避免对旧文档里无关字段的既有
  // 瑕疵报派生噪音——入口的 `document-invalid` 守卫已经拦下自相矛盾的文档。
  if (effectiveKind === 'surface' && effectiveCorners !== undefined) {
    let behavior: SurfaceBehavior
    if (surfaceField.kind === 'value') {
      behavior = surfaceField.value.behavior ?? DEFAULT_SURFACE_BEHAVIOR
    } else if (surfaceField.kind === 'clear') {
      behavior = DEFAULT_SURFACE_BEHAVIOR
    } else {
      const previousBehavior = previous.surface?.behavior
      behavior = isSurfaceBehavior(previousBehavior) ? previousBehavior : DEFAULT_SURFACE_BEHAVIOR
    }
    if (effectiveCorners.length === 3 && behavior === 'none') {
      issues.push(
        issue(
          'member-corners-triangle-behavior-unsupported',
          `${memberLabel(previous.id, 'surface')} 只有 3 个角点（三角面），但 surface.behavior=none（只导荷）：` +
            '只导荷面的 45° 屈服线分配按矩形四边推导，三角面没有对应规则。' +
            '三角面允许 shell / plate / membrane；只导荷请补成 4 个角点。',
          'member.surface.behavior',
        ),
      )
    }
    const nextSectionId = patch.sectionId ?? previous.sectionId
    const section = document.surfaceSections.find((candidate) => candidate.id === nextSectionId)
    if (
      section !== undefined &&
      (hasOwn(raw, 'sectionId') || hasOwn(raw, 'surface') || kindChanged)
    ) {
      surfaceSectionThicknessIssue(
        section,
        memberLabel(previous.id, 'surface'),
        behavior,
        issues,
      )
    }
  }

  if (issues.length > 0) return { ok: false, issues }
  if (Object.keys(patch).length === 0) {
    return {
      ok: false,
      issues: [
        issue(
          'member-update-empty',
          '更新请求没有给出任何要修改的字段：请至少给一个 `member` 字段' +
            '（如 `{"sectionId":2}`；清空 beta 请写 `{"beta":null}`）。',
          'member',
        ),
      ],
    }
  }
  return { ok: true, patch: patch as MemberDefinitionPatch }
}

/**
 * 处理一次构件编辑（create / update / remove）。
 *
 * create 的两端点按 `nodeKey` 对齐到已有控制点（共享端点复用）；若端点落在
 * 孤立节点上，store 会在**同一条撤销命令**里删掉该孤立节点（`consumeIsolatedNodes`）。
 */
export function membersRequest(service: StructEditService, payload: unknown): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const action = payload['action']
  if (
    action !== 'create' &&
    action !== 'update' &&
    action !== 'remove' &&
    action !== 'translate'
  ) {
    return fail([
      issue(
        'action-invalid',
        `action=${describeValue(action)} 不受支持；可用值：create / update / remove / translate。`,
        'action',
      ),
    ])
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document

  // ── translate（P7.5）：整体 / 按 id 平移构件 ──────────────────────
  //
  // 放在 `document-errors` 守卫**之前**：store 的移动命令自己做"只拦新引入
  // error"的预检，允许在 editable 打开的坏文档上移动几何（那往往正是为了
  // 修好它）。create / update 仍然要求文档先自洽，因为它们是点画写入。
  if (action === 'translate') {
    const delta = payload['delta']
    if (!isPoint3(delta)) {
      return fail([
        issue(
          'delta-invalid',
          `平移量 delta 必须是 3 个有限数（米，全局坐标；例如 [0,0,1]），实际 ${describeValue(delta)}。`,
          'delta',
        ),
      ])
    }
    let ids: readonly number[] | undefined
    const rawIds = payload['ids']
    if (rawIds !== undefined) {
      if (!Array.isArray(rawIds) || rawIds.length === 0) {
        return fail([
          issue(
            'ids-invalid',
            `平移构件的 ids 必须是非空正整数数组（省略 = 整个模型），实际 ${describeValue(rawIds)}。`,
            'ids',
          ),
        ])
      }
      const parsedIds: number[] = []
      const idIssues: StructEditIssue[] = []
      for (const [index, candidate] of rawIds.entries()) {
        if (!isEntityId(candidate)) {
          idIssues.push(
            issue(
              'id-invalid',
              `ids[${index}]=${describeValue(candidate)} 不是正整数构件 id。`,
              `ids[${index}]`,
            ),
          )
          continue
        }
        parsedIds.push(candidate)
      }
      if (idIssues.length > 0) return fail(idIssues)
      ids = parsedIds
    }
    let counts: GeometryMoveCounts | undefined
    try {
      service.edit((store) => {
        counts = store.translateMembers(ids === undefined ? { delta } : { ids, delta })
      })
    } catch (error) {
      return fail([issue('members-translate-failed', messageOf(error), 'delta')])
    }
    return {
      ok: true,
      action,
      issues: documentIssuesAfter(service),
      ...(counts === undefined ? {} : { counts }),
    }
  }

  const documentErrors = documentErrorsOf(document)
  if (documentErrors.length > 0) {
    return fail([
      issue(
        'document-invalid',
        `当前文档有 ${documentErrors.length} 个 error，点画写入会叠加在不自洽的模型上；` +
          '请先修好（定义页 / 文件页的问题清单），再画构件。',
        'document',
      ),
      ...documentErrors,
    ])
  }

  if (action === 'remove') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail([issue('id-invalid', `删除构件需要正整数 id，实际 ${describeValue(id)}。`, 'id')])
    }
    const member = document.members.find((candidate) => candidate.id === id)
    if (member === undefined) {
      return fail([issue('member-not-found', `构件 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
    }
    // `cascade` **只有字面量 true** 才级联：脚本传 "true" / 1 之类真值时不静默
    // 删掉用户的支座与荷载——旧语义（拒绝并给引用清单）才是安全缺省。
    const cascade = payload['cascade'] === true
    let cascaded: MemberCascadeRemoval | undefined
    try {
      service.edit((store) => {
        cascaded = cascade
          ? store.removeMember(id, { cascade: true })
          : store.removeMember(id)
      })
    } catch (error) {
      return fail([issue('member-remove-failed', messageOf(error), 'id')])
    }
    return {
      ok: true,
      action,
      id,
      issues: documentIssuesAfter(service),
      ...(cascaded === undefined ? {} : { cascaded }),
    }
  }

  // ── update：补丁语义（缺键保持原值、null 清空）─────────────────────
  //
  // 走 `store.updateMember(..., 'patch')` 而不是先读旧定义再整条传：合并 + 校验 +
  // 写入必须在 store 里一次完成，否则两个入口各自合并，迟早出现"HTTP 保住了
  // beta、批量更新又抹掉"的第二份语义。
  if (action === 'update') {
    const rawId = payload['id']
    if (!isEntityId(rawId)) {
      return fail([
        issue('id-invalid', `更新构件需要正整数 id，实际 ${describeValue(rawId)}。`, 'id'),
      ])
    }
    const previousMember = document.members.find((candidate) => candidate.id === rawId)
    if (previousMember === undefined) {
      return fail([
        issue('member-not-found', `构件 id ${rawId} 不在当前文档中，可能已被删除。`, 'id'),
      ])
    }
    const rawUpdate = payload['member']
    if (isRecord(rawUpdate)) {
      const removed = REMOVED_MEMBER_GEOMETRY_FIELDS.filter(
        (key) => rawUpdate[key] !== undefined,
      )
      if (removed.length > 0) {
        return fail([
          issue(
            'member-update-geometry-removed',
            `更新构件不再接受 ${removed.join(' / ')}：v7 编辑路径只按 **joints**（节点 id）改几何，` +
              '按坐标改会把节点身份换成"按坐标重新合并"的新身份，编组 / 支座 / 荷载的引用会跟着漂移。' +
              '请先 POST /api/struct/joints 建点（返回 joint id），再用 {"joints":[...]} 更新；' +
              '移动节点请用 PATCH /api/struct/joints/:id。',
            'member',
          ),
        ])
      }
      // 只有给 `joints` 时才走 v7 分支：纯属性更新（截面 / 释放 / 分段 …）不需要
      // 文档几何，走既有解析器与 store 入口，语义逐位不变。
      if (rawUpdate['joints'] !== undefined) {
        return updateMemberWithJoints(service, rawId, rawUpdate, document, previousMember)
      }
    }
    const parsed = parseMemberUpdate(payload['member'], document, previousMember)
    if (!parsed.ok) return fail(parsed.issues)
    try {
      service.edit((store) => {
        store.updateMember(rawId, parsed.patch, 'patch')
      })
    } catch (error) {
      return fail([issue('member-update-failed', messageOf(error), 'member')])
    }
    return { ok: true, action, id: rawId, issues: documentIssuesAfter(service) }
  }

  // ── create：完整定义 ──────────────────────────────────────────────
  //
  // `joints` 分支：客户端已经建好结点（`POST /api/struct/joints`）时只提交引用，
  // 服务端按 joint 身份建构件——**不再把 id 换成坐标再换算回来**。`points` /
  // `corners` 仍是绘图捷径（服务端吸附/新建结点），响应会把创建出的 joints 带回。
  const rawCreate = payload['member']
  if (isRecord(rawCreate) && rawCreate['joints'] !== undefined) {
    return createMemberWithJoints(service, rawCreate, document)
  }
  const parsed = parseMemberDefinition(rawCreate, document)
  if (!parsed.ok) return fail(parsed.issues)

  // create：端点对齐到已有控制点（"共享端点复用"），并在同一条命令里消费孤立节点。
  const notes: string[] = []
  let definition = parsed.definition
  let points: readonly [Point3, Point3] = parsed.points
  {
    const controlPoints = existingControlPoints(document)
    if (definition.kind === 'surface' && Array.isArray(definition.corners)) {
      // 面构件：四个 / 三个角点都按结点容差对齐到已有控制点，points 由
      // `[corners[0], corners[2]]` 重新派生——锚点与角点必须来自同一份几何。
      const corners = definition.corners.map((corner) => {
        const reused = reuseEndpoint(corner, controlPoints)
        if (reused !== undefined) notes.push(reused.note)
        return reused?.point ?? corner
      })
      const duplicate = corners.findIndex(
        (corner, index) => corners.findIndex((other) => nodeKey(other) === nodeKey(corner)) !== index,
      )
      if (duplicate >= 0) {
        return fail([
          issue(
            'member-corners-duplicate',
            `角点对齐到已有节点后出现重合（第 ${duplicate + 1} 个角点与更早的角点落在同一节点）：` +
              '请选择不同的位置，或调整角点顺序。',
            'member.corners',
          ),
        ])
      }
      const nextCorners = corners as unknown as SurfaceCorners
      points = surfaceAnchorsOf(nextCorners)
      definition = { ...definition, corners: nextCorners, points }
    } else {
      const first = reuseEndpoint(points[0], controlPoints)
      const second = reuseEndpoint(points[1], controlPoints)
      if (first !== undefined) notes.push(first.note)
      if (second !== undefined) notes.push(second.note)
      points = [first?.point ?? points[0], second?.point ?? points[1]]
      if (nodeKey(points[0]) === nodeKey(points[1])) {
        return fail([
          issue(
            'member-zero-length',
            '端点对齐到已有节点后两端重合（长度 0）：请选择两个不同的位置。',
            'member.points',
          ),
        ])
      }
      definition = { ...definition, points }
    }
    // 只导荷面 / 壳面的锚点与端点都参与孤立节点消费：点画落在孤立节点上时，
    // 该锚点已被真实构件取代（与 frame 同一条撤销命令）。
    const consumed = isolatedNodesConsumedAt(document, points)
    if (consumed > 0) {
      // v7：孤立节点 = 没有构件引用的 joint。端点落在它上面时，`addJoints` 会
      // 吸附复用同一个身份，它不再"孤立"——效果等价于 v6 的"删掉锚点"。
      notes.push(`已复用 ${consumed} 个被端点取代的孤立节点（与新建构件同一步，可一次撤销）`)
    }
  }

  // 几何控制点（v6 形状）→ joints：一次 `edit()` 内建点 + 建构件。
  //
  // `addJoints` 的 1 µm 吸附负责"共享端点复用"，也自动把落在既有孤立结点上的
  // 端点接上（v7 里"没有构件引用的 joint"就是孤立结点，引用后不再是孤立）。
  // 整条路径直接写 v7，**不再经过 v6 编辑入口的整份换算**。
  const controlCoords: readonly Point3[] =
    definition.kind === 'surface' && Array.isArray(definition.corners)
      ? definition.corners
      : definition.points
  try {
    let createdId = 0
    let createdJoints: readonly Joint[] = []
    service.edit((store) => {
      // 建点 + 建构件收进**一个事务**：一条命令、一步撤销。分成两条命令时，
      // 撤销一次只会去掉构件，新建的端点会留下来变成孤立结点。
      store.transaction('新建构件', (tx) => {
        createdJoints = tx.addJoints(controlCoords)
        createdId = tx.addMemberV7(
          v7DefinitionFromV6(definition, createdJoints.map((joint) => joint.id)),
        )
      })
    })
    // points 只是绘图捷径：响应仍要告诉客户端"这根构件落在哪几个 joint 上"，
    // 下一次移动 / 编组才能按身份引用，不必回头按坐标猜。
    const afterV7 = currentDocumentV7(service)
    const createdMember = afterV7.ok
      ? afterV7.document.members.find((candidate) => candidate.id === createdId)
      : undefined
    return {
      ok: true,
      action,
      id: createdId,
      issues: documentIssuesAfterV7(service),
      ...(createdMember === undefined ? {} : { member: memberV7Info(createdMember) }),
      joints: createdJoints.map((joint) => jointInfoOf(joint, { created: true })),
      ...(notes.length === 0 ? {} : { notes }),
    }
  } catch (error) {
    return fail([issue('create-member-failed', messageOf(error), 'member')])
  }
}

/* ─────────────────────────── 构件：批量编辑 ─────────────────────────── */

/**
 * `update_member` / `struct.update_members` 允许的补丁字段。
 *
 * 这份清单必须与 {@link parseMemberUpdate} 实际处理的键一致：写少一个键会让
 * 合法请求被拒，写多一个键会让不支持的字段被静默忽略（工具层要求"不支持的
 * 字段显式错误"）。两边放在同一文件里，改一处时另一处就在眼前。
 *
 * `taper` / `taperSegments` 在 P166 起纳入：两者只影响框架，且与 `segments`
 * 的冲突规则、桩号引用校验都在 {@link parseMemberUpdate} 里统一处理。
 */
export const MEMBER_UPDATE_FIELDS = [
  'kind',
  'points',
  'corners',
  'sectionId',
  'materialId',
  'name',
  'beta',
  'offsets',
  'releases',
  'segments',
  'surface',
  'taper',
  'taperSegments',
] as const

/** 一个补丁对象里**不被支持**的字段名（按出现顺序；不是对象时返回空数组）。 */
export function unknownMemberUpdateFields(value: unknown): readonly string[] {
  if (!isRecord(value)) return []
  const allowed = MEMBER_UPDATE_FIELDS as readonly string[]
  return Object.keys(value).filter((key) => !allowed.includes(key))
}

/** 解析批量请求的 `ids`：正整数、非空、不重复，一次列全问题。 */
function parseBatchMemberIds(
  raw: unknown,
): { readonly ok: true; readonly ids: readonly number[] } | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      issues: [
        issue(
          'ids-invalid',
          `批量编辑需要非空 ids 数组（正整数构件 id），实际 ${describeValue(raw)}。`,
          'ids',
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const ids: number[] = []
  for (const [index, candidate] of raw.entries()) {
    if (!isEntityId(candidate)) {
      issues.push(
        issue(
          'id-invalid',
          `ids[${index}]=${describeValue(candidate)} 不是正整数构件 id。`,
          `ids[${index}]`,
        ),
      )
      continue
    }
    if (ids.includes(candidate)) {
      issues.push(
        issue(
          'ids-duplicate',
          `ids[${index}]=${candidate} 与同一批的另一条重复：一次编辑里同一根构件只能出现一次。`,
          `ids[${index}]`,
        ),
      )
      continue
    }
    ids.push(candidate)
  }
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, ids }
}

/**
 * **同一补丁批量修改 N 个构件**（AI 工具 `struct.update_members` 的端点）。
 *
 * 一次调用 = **一条命令 / 一步撤销 / 一次派生**：校验全部通过后只调一次
 * `store.updateMemberPatches(...)`。它内部先全量校验再一条命令写入，任一失败
 * 一条都不写、不占撤销步——不会出现"第 1 根改了、第 2 根报错"的半成品
 * （那会让工具无法诚实地报告"改了哪些"）。
 *
 * 为什么不在这里逐根 `updateMember`：每条都会对整份文档重新派生，十万级模型
 * 一次派生约 2 s，N 根就是 N 次派生。批量入口把 N 次编辑收进一条命令，
 * 依赖图只重建一次（撤销同样只派生一次）。
 *
 * 字段校验与单条 `update` 完全同一套（复用 `parseMemberUpdate`），唯一的额外
 * 规则是"不支持的字段显式报错"：工具契约要求如此，静默忽略会让模型以为改成功了。
 */
export function membersBatchUpdateRequest(
  service: StructEditService,
  payload: unknown,
): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const idResult = parseBatchMemberIds(payload['ids'])
  if (!idResult.ok) return fail(idResult.issues)
  const ids = idResult.ids

  const rawMember = payload['member']
  if (!isRecord(rawMember)) {
    return fail([
      issue(
        'member-invalid',
        `缺少 member 对象（实际 ${describeValue(rawMember)}）：批量更新应形如 ` +
          '{"ids":[1,2],"member":{"sectionId":2}}；同一补丁应用到每根构件。',
        'member',
      ),
    ])
  }
  const unknown = unknownMemberUpdateFields(rawMember)
  if (unknown.length > 0) {
    return fail([
      issue(
        'member-field-unsupported',
        `不支持的构件字段：${unknown.join('、')}。` +
          `可用字段：${MEMBER_UPDATE_FIELDS.join('、')}。`,
        'member',
      ),
    ])
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document)
  if (documentErrors.length > 0) {
    return fail([
      issue(
        'document-invalid',
        `当前文档有 ${documentErrors.length} 个 error，批量更新会叠加在不自洽的模型上；` +
          '请先修好（定义页 / 文件页的问题清单）。',
        'document',
      ),
      ...documentErrors,
    ])
  }

  const issues: StructEditIssue[] = []
  // 一次建索引：逐 id `document.members.find` 是 O(ids × members)，
  // 992 个 id × 10 万构件实测 ~0.7 s，全部耗在这一次线性扫描上。
  const memberById = new Map(document.members.map((member) => [member.id, member] as const))
  const updates: { readonly id: number; readonly patch: MemberDefinitionPatch }[] = []
  for (const id of ids) {
    const previousMember = memberById.get(id)
    if (previousMember === undefined) {
      issues.push(
        issue('member-not-found', `构件 id ${id} 不在当前文档中，可能已被删除。`, 'ids'),
      )
      continue
    }
    const parsed = parseMemberUpdate(rawMember, document, previousMember)
    if (!parsed.ok) {
      issues.push(...parsed.issues)
      continue
    }
    updates.push({ id, patch: parsed.patch })
  }
  if (issues.length > 0) return fail(issues)

  try {
    service.edit((store) => {
      // 一条命令 = 一步撤销 + 一次派生；`store.transaction` 再包一层只会多一个
      // 单子命令的空壳事务，撤销步数不变，所以这里直接调批量原语。
      store.updateMemberPatches(updates)
    })
  } catch (error) {
    return fail([issue('members-update-failed', messageOf(error), 'member')])
  }
  return { ok: true, action: 'update', ids, issues: documentIssuesAfter(service) }
}

/**
 * **同一次动作里给每根构件写不同的补丁**（「指定」页的批量属性指定）。
 *
 * 与 {@link membersBatchUpdateRequest} 的差别只在补丁来源：那条端点把**同一个**
 * `member` 补丁应用到 `ids`，本端点接受 `updates: [{ id, member }, …]`。
 *
 * 为什么需要它：局部轴（β + 端部偏心）的界面输入是**局部坐标**，写进文档前要
 * 按每根构件自己的局部系换算成全局偏移——同一组局部输入在不同朝向的构件上
 * 对应不同的全局值，无法共用一个补丁。只要有一项按构件不同，就必须能一次事务
 * 写入，否则"一次确认"会退化成 N 步撤销。
 *
 * 校验与单条 `update` 完全同一套（复用 `parseMemberUpdate`）；**全部校验通过才
 * `edit()`**，任一失败整批拒绝、零写入、零撤销步。写入只调一次
 * `updateMemberPatches(...)` = 一条命令 / 一步撤销 / 一次派生（理由同
 * {@link membersBatchUpdateRequest}：逐根 `updateMember` 会对整份文档重复派生）。
 */
export function membersBatchPatchRequest(
  service: StructEditService,
  payload: unknown,
): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const raw = payload['updates']
  if (!Array.isArray(raw) || raw.length === 0) {
    return fail([
      issue(
        'updates-invalid',
        `批量指定需要非空 updates 数组（每项 { id, member }），实际 ${describeValue(raw)}。`,
        'updates',
      ),
    ])
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document)
  if (documentErrors.length > 0) {
    return fail([
      issue(
        'document-invalid',
        `当前文档有 ${documentErrors.length} 个 error，批量指定会叠加在不自洽的模型上；` +
          '请先修好（定义页 / 文件页的问题清单）。',
        'document',
      ),
      ...documentErrors,
    ])
  }

  const issues: StructEditIssue[] = []
  const ids: number[] = []
  const updates: { readonly id: number; readonly patch: MemberDefinitionPatch }[] = []
  // 一次建索引：逐条 `document.members.find` 是 O(updates × members)，见表头注释。
  const memberById = new Map(document.members.map((member) => [member.id, member] as const))
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) {
      issues.push(
        issue('update-invalid', `updates[${index}] 必须是对象 { id, member }。`, `updates[${index}]`),
      )
      continue
    }
    const id = entry['id']
    if (!isEntityId(id)) {
      issues.push(
        issue(
          'id-invalid',
          `updates[${index}].id=${describeValue(id)} 不是正整数构件 id。`,
          `updates[${index}].id`,
        ),
      )
      continue
    }
    if (ids.includes(id)) {
      issues.push(
        issue(
          'ids-duplicate',
          `updates[${index}].id=${id} 与同一批的另一条重复：一次编辑里同一根构件只能出现一次。`,
          `updates[${index}].id`,
        ),
      )
      continue
    }
    const rawMember = entry['member']
    if (!isRecord(rawMember)) {
      issues.push(
        issue(
          'member-invalid',
          `updates[${index}].member 必须是对象（如 {"segments":2}），实际 ${describeValue(rawMember)}。`,
          `updates[${index}].member`,
        ),
      )
      continue
    }
    const unknown = unknownMemberUpdateFields(rawMember)
    if (unknown.length > 0) {
      issues.push(
        issue(
          'member-field-unsupported',
          `updates[${index}] 里不支持的构件字段：${unknown.join('、')}。` +
            `可用字段：${MEMBER_UPDATE_FIELDS.join('、')}。`,
          `updates[${index}].member`,
        ),
      )
      continue
    }
    const previousMember = memberById.get(id)
    if (previousMember === undefined) {
      issues.push(
        issue(
          'member-not-found',
          `构件 id ${id} 不在当前文档中，可能已被删除。`,
          `updates[${index}].id`,
        ),
      )
      continue
    }
    const parsed = parseMemberUpdate(rawMember, document, previousMember)
    if (!parsed.ok) {
      for (const entryIssue of parsed.issues) {
        issues.push({ ...entryIssue, field: `updates[${index}].member.${entryIssue.field ?? ''}` })
      }
      continue
    }
    ids.push(id)
    updates.push({ id, patch: parsed.patch })
  }
  if (issues.length > 0) return fail(issues)

  try {
    service.edit((store) => {
      // 一条命令 = 一步撤销 + 一次派生（理由同 `membersBatchUpdateRequest`）。
      store.updateMemberPatches(updates)
    })
  } catch (error) {
    return fail([issue('members-update-failed', messageOf(error), 'updates')])
  }
  return { ok: true, action: 'update', ids, issues: documentIssuesAfter(service) }
}

/**
 * **按 id 批量删除构件**（AI 工具 `struct.delete_members` 的端点）。
 *
 * 与单条删除同一套引用守卫（`store.removeMember`）：默认**不级联**，有引用就
 * 拒绝并列出引用清单；`cascade: true` 时一并删除支座 / 样式行 / 时程荷载。
 * 批量删除在一条事务里执行，任一失败整批回滚。
 */
export function membersBatchRemoveRequest(
  service: StructEditService,
  payload: unknown,
): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const idResult = parseBatchMemberIds(payload['ids'])
  if (!idResult.ok) return fail(idResult.issues)
  const ids = idResult.ids
  // 与单条删除一致：只有字面量 true 才级联（"true" / 1 不静默删引用）。
  const cascade = payload['cascade'] === true

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document)
  if (documentErrors.length > 0) {
    return fail([
      issue(
        'document-invalid',
        `当前文档有 ${documentErrors.length} 个 error，批量删除会叠加在不自洽的模型上；` +
          '请先修好（定义页 / 文件页的问题清单）。',
        'document',
      ),
      ...documentErrors,
    ])
  }
  // 一次建 Set，而不是逐 id `document.members.some(...)`：后者是 O(ids × members)，
  // 992 个 id / 10 万构件实测 733 ms；Set 版把同一批检查压到一次遍历。
  const present = new Set(document.members.map((member) => member.id))
  const missing = ids.filter((id) => !present.has(id))
  if (missing.length > 0) {
    return fail([
      issue(
        'member-not-found',
        `构件 id ${missing.join('、')} 不在当前文档中，可能已被删除。`,
        'ids',
      ),
    ])
  }

  // `service.edit()` 自身**不开事务**（只负责互斥、通知订阅方、重算派生缓存），
  // 而 `store.removeMembers()` 本身就是一条命令 / 一步撤销，所以这里不再套
  // `store.transaction()`（`transaction` 也不支持嵌套）。批量原语在写入前整批校验
  // 缺 id 与未确认的引用，任一失败都在写入前抛出——等价于旧事务的"整批回滚"。
  let cascaded: MemberCascadeRemoval | undefined
  try {
    service.edit((store) => {
      // 级联倒计时只认字面量 true 的 `cascade`：批量原语返回汇总的级联清单
      // （按输入 id 顺序、每根内部按文档顺序），直接作为响应里的 `cascaded`。
      const summary = store.removeMembers(ids, { cascade })
      if (cascade) cascaded = summary
    })
  } catch (error) {
    // 批量原语校验失败时还没写任何字段（失败不占撤销步）：响应里不报"删了几根"，
    // 界面据此显示"整批回滚"，而不是"删了前几根"这种不存在的中间态。
    return fail([issue('members-remove-failed', messageOf(error), 'ids')])
  }
  // 只有真的移除了引用才带 `cascaded`（与单条删除同一口径：空汇总不出现该字段）。
  const cascadedRemoval =
    cascaded !== undefined &&
    cascaded.supports.length +
      cascaded.patternLoads.length +
      cascaded.timeSeriesLoads.length >
      0
      ? cascaded
      : undefined
  return {
    ok: true,
    action: 'remove',
    ids,
    issues: documentIssuesAfter(service),
    ...(cascadedRemoval === undefined ? {} : { cascaded: cascadedRemoval }),
  }
}

/**
 * 只读查询：某构件当前被哪些文档实体引用（支座 / 荷载样式行 / 时程荷载）。
 *
 * 界面在删除之前先查这里，把"会一并删掉什么"摆给用户确认；与拒绝消息、级联删除
 * 共用 store 的 `collectMemberReferences`，三处不会各算一套。
 *
 * **不校验文档是否有 error**：这正是"坏文档也要能打开、能修"的一部分——读引用
 * 清单不改任何东西，用户需要看到自己那份文档里引用关系到底怎样。
 */
export function memberReferencesRequest(
  service: StructEditService,
  rawId: unknown,
): MemberReferencesResult {
  if (!isEntityId(rawId)) {
    return {
      ok: false,
      issues: [
        issue('id-invalid', `查询构件引用需要正整数 id，实际 ${describeValue(rawId)}。`, 'id'),
      ],
    }
  }
  const current = currentDocument(service)
  if (!current.ok) {
    // `currentDocument` 的返回类型是 `StructEditResult` 联合，这里只取它的失败分支；
    // 成功分支在 `!ok` 下不可能出现（防御性写空 issues，不 cast）。
    return { ok: false, issues: current.result.ok ? [] : current.result.issues }
  }
  const document = current.document
  const member = document.members.find((candidate) => candidate.id === rawId)
  if (member === undefined) {
    return {
      ok: false,
      issues: [
        issue('member-not-found', `构件 id ${rawId} 不在当前文档中，可能已被删除。`, 'id'),
      ],
    }
  }
  // 引用清单**平铺**在响应顶层（supports / patternLoads / timeSeriesLoads / total）：
  // 契约就是"我删这根构件会连带删掉什么"，多套一层 references 只会让每个消费方
  // 多写一次解包；member 是给人看的标签，不参与引用计数。
  const report = collectMemberReferences(document, rawId)
  return {
    ok: true,
    member: {
      id: member.id,
      kind: member.kind,
      ...(member.name === undefined ? {} : { name: member.name }),
    },
    ...report,
  }
}

/**
 * 批量查询构件引用：一次读文档、一次返回全部清单。
 *
 * 与 `memberReferencesRequest` 同一套引用口径（`collectMemberReferences`），
 * 但只读一次快照：批量删除前如果逐根 GET，N 根就是 N 次文档读 + N 次网络
 * 往返；这条把它压成一次。**任一 id 不存在就整批拒绝**并一次列全缺失 id
 * （与批量删除的"整批校验、整批回滚"同一语义）。
 *
 * 畸形输入不抛异常：非数组 / 非正整数逐项报问题，其余继续收集。
 */
export function memberReferencesBatchRequest(
  service: StructEditService,
  rawIds: unknown,
): MemberReferencesBatchResult {
  const idResult = parseBatchMemberIds(rawIds)
  if (!idResult.ok) return { ok: false, issues: idResult.issues }
  const current = currentDocument(service)
  if (!current.ok) return { ok: false, issues: current.result.ok ? [] : current.result.issues }
  const document = current.document
  const missing = idResult.ids.filter(
    (id) => !document.members.some((candidate) => candidate.id === id),
  )
  if (missing.length > 0) {
    return {
      ok: false,
      issues: [
        issue(
          'member-not-found',
          `构件 id ${missing.join('、')} 不在当前文档中，可能已被删除。`,
          'ids',
        ),
      ],
    }
  }
  const byId = new Map(document.members.map((member) => [member.id, member]))
  const entries = idResult.ids.map((id) => {
    // `missing` 已保证存在；`byId.get` 的这一层判空只是类型收窄，不改变语义。
    const member = byId.get(id)
    const kind = typeof member?.kind === 'string' ? member.kind : 'unknown'
    return {
      member: {
        id,
        kind,
        ...(typeof member?.name === 'string' ? { name: member.name } : {}),
      },
      ...collectMemberReferences(document, id),
    }
  })
  return { ok: true, entries }
}

/* ─────────────────────────── 节点：请求 ─────────────────────────── */

/**
 * 处理一次孤立节点编辑（create / 按 `index` 删除）。
 *
 * 孤立节点是**点画锚点**、不是分析实体：这里只写 `isolatedNodes`，派生不变、
 * 结果不失效。删除按下标（没有 id，也没有其它实体引用它）。
 */
export function nodesRequest(service: StructEditService, payload: unknown): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const action = payload['action']
  if (action !== 'create' && action !== 'remove' && action !== 'move') {
    return fail([
      issue(
        'action-invalid',
        `action=${describeValue(action)} 不受支持；节点端点支持 create / remove / move。`,
        'action',
      ),
    ])
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document

  // ── move（P7.5）：移动一个节点（joint，按坐标定位的坐标簇）──────
  //
  // 与其它节点动作不同，它会平移**所有引用该坐标的对象**（构件端点、角点、
  // 顶点、Link / 刚性连接端点、孤立节点），所以一次请求就是一整簇的移动。
  // 节点不存在 / 移动后文档新出现 error 都由 store 给出可操作错误。
  if (action === 'move') {
    const from = payload['from']
    if (!isPoint3(from)) {
      return fail([
        issue(
          'node-from-invalid',
          `移动节点的 from 必须是节点坐标 [x,y,z]（米），实际 ${describeValue(from)}；` +
            '请先用 GET /api/struct/joints（或 AI 的 struct.list_joints）查坐标。',
          'from',
        ),
      ])
    }
    const delta = payload['delta']
    if (!isPoint3(delta)) {
      return fail([
        issue(
          'delta-invalid',
          `移动量 delta 必须是 3 个有限数（米，全局坐标），实际 ${describeValue(delta)}。`,
          'delta',
        ),
      ])
    }
    let counts: GeometryMoveCounts | undefined
    try {
      service.edit((store) => {
        counts = store.moveJoint({ from, delta })
      })
    } catch (error) {
      return fail([issue('node-move-failed', messageOf(error), 'from')])
    }
    return {
      ok: true,
      action,
      issues: documentIssuesAfter(service),
      ...(counts === undefined ? {} : { counts }),
    }
  }

  if (action === 'remove') {
    const index = payload['index']
    const nodes = document.isolatedNodes ?? []
    if (!isNonNegativeIndex(index) || index >= nodes.length) {
      return fail([
        issue(
          'node-index-invalid',
          `孤立节点下标 ${describeValue(index)} 越界：当前有 ${nodes.length} 个孤立节点，` +
            `合法下标是 0–${Math.max(0, nodes.length - 1)}。`,
          'index',
        ),
      ])
    }
    try {
      service.edit((store) => {
        store.removeIsolatedNode(index)
      })
    } catch (error) {
      return fail([issue('node-remove-failed', messageOf(error), 'index')])
    }
    return { ok: true, action, index, issues: documentIssuesAfter(service) }
  }

  const point = payload['point']
  if (!isPoint3(point)) {
    return fail([
      issue(
        'node-point-invalid',
        `孤立节点坐标必须是 3 个有限数（米），实际 ${describeValue(point)}。`,
        'point',
      ),
    ]);
  }
  try {
    let createdIndex = 0
    service.edit((store) => {
      createdIndex = store.addIsolatedNode(point)
    })
    return { ok: true, action, index: createdIndex, issues: documentIssuesAfter(service) }
  } catch (error) {
    return fail([issue('node-create-failed', messageOf(error), 'point')])
  }
}

/* ─────────────────────── 三维变换：请求（P7.9） ─────────────────────── */

/** `kind` 的合法取值（与 store 的 `TransformKind` 同集合；镜像本轮不做）。 */
const TRANSFORM_KINDS = ['translate', 'rotate'] as const

/**
 * 从 store 的可操作错误里猜一个**字段路径**（客户端据此把红框打在对应输入上）。
 *
 * 为什么不在这里重写一套字段校验：targets / pivot / axis / angle 的语义校验
 * （轴非零、id 存在、节点存在、包围盒中心）与执行用的是**同一份** store 代码，
 * 端点再抄一遍必然漂移。这里只按消息里出现的字段名归类，消息本身原样透传。
 */
function transformIssueField(message: string): string {
  const target = /targets\.(memberIds|linkIds|points|jointKeys|all)/.exec(message)
  if (target?.[1] !== undefined) return `targets.${target[1]}`
  if (/\bdelta\b/.test(message)) return 'delta'
  if (/\bangle\b/.test(message)) return 'angle'
  if (/\baxis\b/.test(message)) return 'axis'
  if (/\bpivot\b/.test(message)) return 'pivot'
  if (/\bmode\b/.test(message)) return 'mode'
  if (/\bkind\b/.test(message)) return 'kind'
  return 'request'
}

/**
 * `POST /api/struct/transform` 的结果（P7.9）。
 *
 * 与其它编辑端点同形（`ok + issues`）：成功带**分类计数**与 warning 清单，
 * 失败带字段级 issues。`dryRun: true` 是**影响预览**——只算不写，不占撤销步。
 */
export type TransformEditResult =
  | {
      readonly ok: true
      readonly action: 'transform'
      readonly kind: (typeof TRANSFORM_KINDS)[number]
      /** true = 只回影响预览（文档、撤销栈、`document-changed` 都没有变化）。 */
      readonly dryRun?: boolean
      /** 分类计数（口径见 store 的 `TransformCounts`）。 */
      readonly counts: TransformCounts
      /** 需要用户知道的 warning（拆开共享节点 / 与已有节点合并 / 没有对象移动）。 */
      readonly warnings: readonly string[]
      /** 当前文档的校验结果（error + warning）；dry-run 与写入都读同一份口径。 */
      readonly issues: readonly StructEditIssue[]
      /**
       * 只读预览：若真的应用**会被拒绝**的 error（变换后新引入的零长度 / 几何退化；
       * 空数组 = 可以应用）。
       *
       * `dryRun` 时与 `ok: true` 并存：预览本身算成功，只是这次变换不可应用；
       * 界面据此禁用「应用」并显示原因，而不是把预览整个标成失败。
       * 非 dry-run 不会出现本字段（那时要么写入成功，要么整条拒绝）。
       */
      readonly blocked?: readonly StructEditIssue[]
    }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] }

/** 把变换后文档的 error 转成字段级 issues（前缀 `transform-` 便于脚本区分）。 */
function transformBlockedIssues(blocked: readonly DocumentIssue[]): readonly StructEditIssue[] {
  return blocked.map((candidate) =>
    issue(
      `transform-blocked-${candidate.code}`,
      candidate.message,
      typeof candidate.subject === 'string' ? candidate.subject : 'request',
    ),
  )
}

/**
 * 处理一次三维变换（平移 / 旋转）——`POST /api/struct/transform`。
 *
 * 请求体（与设计文档 §4.2 同形，去掉了本轮不做的 mirror / scale）：
 *
 * ```jsonc
 * {
 *   "kind": "translate" | "rotate",
 *   "targets": { "memberIds": [..] } | { "linkIds": [..] } |
 *              { "jointIds": [..] } | { "points": [[x,y,z], ..] } | { "all": true },
 *   "mode": "auto" | "linked" | "detach",   // 缺省 auto
 *   "delta": [dx,dy,dz],                     // translate
 *   "pivot": [x,y,z], "axis": [ax,ay,az], "angle": 90,  // rotate（pivot 可省）
 *   "dryRun": true                            // 可选：只算不写
 * }
 * ```
 *
 * 字段级语义校验全部交给 store（`transformSelection` / `previewTransform`）：
 * 界面、AI 工具、HTTP 三处共用同一份判定与同一条可操作消息（设计文档 §3.2）。
 */
export function transformRequest(
  service: StructEditService,
  payload: unknown,
): TransformEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const kind: unknown = payload['kind']
  if (kind !== 'translate' && kind !== 'rotate') {
    return fail([
      issue(
        'kind-invalid',
        `kind=${describeValue(kind)} 不受支持；可用值：translate（平移）/ rotate（旋转）。` +
          '原地镜像（mirror）本轮未实现：几何反射会改变截面手性与面角点绕向，' +
          '镜像改由后续的"镜像复制"能力提供（ADR-0047）。',
        'kind',
      ),
    ])
  }
  const rawDryRun: unknown = payload['dryRun']
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    return fail([
      issue('dry-run-invalid', `dryRun 必须是布尔值，实际 ${describeValue(rawDryRun)}。`, 'dryRun'),
    ])
  }
  const dryRun = rawDryRun === true

  // 命令的字段形状由 store 校验；这里只把已知字段透传过去（未知字段不参与，
  // 拼错的键不会静默生效——store 不接受未声明的分支）。
  const command = {
    kind,
    targets: payload['targets'],
    ...(payload['mode'] === undefined ? {} : { mode: payload['mode'] }),
    ...(payload['delta'] === undefined ? {} : { delta: payload['delta'] }),
    ...(payload['pivot'] === undefined ? {} : { pivot: payload['pivot'] }),
    ...(payload['axis'] === undefined ? {} : { axis: payload['axis'] }),
    ...(payload['angle'] === undefined ? {} : { angle: payload['angle'] }),
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result

  if (dryRun) {
    // `targets.jointIds` 只有 v7 文档能表达：旧宿主（没有 documentV7）退回 v6
    // 快照会把 joint id 重新发号，预览与执行会分叉——显式拒绝，不静默算错。
    if (
      typeof service.documentV7 !== 'function' &&
      isRecord(command['targets']) &&
      Array.isArray(command['targets']['jointIds'])
    ) {
      return fail([
        issue(
          'capability-missing',
          'targets.jointIds 需要宿主提供 v7 文档出口（documentV7）：旧宿主只有 v6 快照，' +
            'joint id 会在预览时被重新发号。请升级结构工作台插件，或改用 targets.points（坐标）。',
          'targets.jointIds',
        ),
      ])
    }
    const previewSource = previewDocument(service)
    if (!previewSource.ok) return previewSource.result
    let preview: TransformPreview
    try {
      // 断言说明：命令来自运行时 JSON，字段级校验在 `previewTransform` 内部
      // 完成；这里断言成命令类型只为匹配签名，不因此跳过校验。
      preview = previewTransform(previewSource.document as ProjectDocument, command as unknown as TransformCommand)
    } catch (error) {
      const message = messageOf(error)
      return fail([issue('transform-preview-failed', message, transformIssueField(message))])
    }
    return {
      ok: true,
      action: 'transform',
      kind,
      dryRun: true,
      counts: preview.counts,
      warnings: preview.warnings,
      issues: documentIssuesAfter(service),
      blocked: transformBlockedIssues(preview.blocked),
    }
  }

  let result: TransformResult | undefined
  try {
    service.edit((store) => {
      result = store.transformSelection(command as unknown as TransformCommand)
    })
  } catch (error) {
    const message = messageOf(error)
    return fail([issue('transform-rejected', message, transformIssueField(message))])
  }
  if (result === undefined) {
    return fail([
      issue('transform-failed', '变换没有返回结果：服务层拒绝执行且没有给出原因。', 'request'),
    ])
  }
  return {
    ok: true,
    action: 'transform',
    kind,
    counts: result.counts,
    warnings: result.warnings,
    issues: documentIssuesAfter(service),
  }
}

/* ───────────────────── 复制 / 阵列：请求（P7.10） ───────────────────── */

/**
 * 从复制 / 阵列的可操作错误里猜一个**字段路径**。
 *
 * 语义校验（id 存在、正数、方向非零、数量上限、变换参数）全部在 store 里，
 * 端点只按消息里的字段名归类，消息原文透传——两边各写一份校验必然漂移。
 */
function copyIssueField(message: string): string {
  const target = /targets\.(memberIds|linkIds)/.exec(message)
  if (target?.[1] !== undefined) return `targets.${target[1]}`
  if (/\boptions\.(\w+)/.test(message)) {
    const name = /\boptions\.(\w+)/.exec(message)?.[1]
    if (name !== undefined) return `options.${name}`
  }
  if (/\bdelta\b/.test(message)) return 'transform.delta'
  if (/\btransform\b/.test(message)) return 'transform'
  if (/\bcount\b/.test(message)) return 'count'
  if (/\bdirection\b/.test(message)) return 'direction'
  if (/\bspacing\b/.test(message)) return 'spacing'
  if (/\bcenter\b/.test(message)) return 'center'
  if (/\baxis\b/.test(message)) return 'axis'
  if (/\btotalAngle\b/.test(message)) return 'totalAngle'
  if (/\bkind\b/.test(message)) return 'kind'
  if (/\bmemberIds\b/.test(message)) return 'memberIds'
  if (/\blinkIds\b/.test(message)) return 'linkIds'
  return 'request'
}

/** 阵列端点的字段名是顶层 `memberIds` / `linkIds`（store 的消息来自通用解析器）。 */
function arrayIssueField(message: string): string {
  return copyIssueField(message).replace(/^targets\./, '')
}

/** 镜像复制：平面 / 构件几何字段优先于通用复制字段。 */
function mirrorIssueField(message: string): string {
  const plane = /plane\.(point|normal)/.exec(message)
  if (plane?.[0] !== undefined) return plane[0]
  if (/\bplane\b/.test(message)) return 'plane'
  if (/体块|solid|Jacobian/.test(message)) return 'targets.memberIds'
  if (/corners/.test(message)) return 'targets.memberIds'
  if (/points/.test(message)) return 'targets.memberIds'
  return copyIssueField(message)
}

/** 复制后新出现文档 error 的字段级转换（前缀 `clone-` 便于脚本区分）。 */
function copyBlockedIssues(
  blocked: readonly DocumentIssue[],
  prefix = 'clone',
): readonly StructEditIssue[] {
  return blocked.map((candidate) =>
    issue(
      `${prefix}-blocked-${candidate.code}`,
      candidate.message,
      typeof candidate.subject === 'string' ? candidate.subject : 'request',
    ),
  )
}

/**
 * `POST /api/struct/clone` 的结果（P7.10）。
 *
 * 成功带**分类计数**（口径见 store 的 `CloneCounts`）与 warning；`dryRun: true`
 * 是影响预览——只算不写、不占撤销步，`blocked` 列出"若应用会被拒绝"的 error。
 */
export type CloneEditResult =
  | {
      readonly ok: true
      readonly action: 'clone'
      readonly counts: CloneCounts
      readonly warnings: readonly string[]
      readonly issues: readonly StructEditIssue[]
      readonly dryRun?: boolean
      readonly blocked?: readonly StructEditIssue[]
    }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] }

/** `POST /api/struct/array` 的结果（计数包含 `copies` = 副本份数，不含原件）。 */
export type ArrayEditResult =
  | {
      readonly ok: true
      readonly action: 'array'
      readonly kind: 'linear' | 'circular'
      readonly counts: ArrayCounts
      readonly warnings: readonly string[]
      readonly issues: readonly StructEditIssue[]
      readonly dryRun?: boolean
      readonly blocked?: readonly StructEditIssue[]
    }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] }

/**
 * `POST /api/struct/mirror-copy` 的结果（P7.11）。
 *
 * 计数口径见 store 的 `MirrorCounts`：`asymmetricMembers` = 镜像副本中截面不是
 * 双对称的构件数（warning，不阻断）；`dryRun: true` 是影响预览——只算不写、
 * 不占撤销步。实体内镜像 / 平面非法 / 新引入文档 error 一律 `ok:false + issues`
 * （400，锁定 422 由路由层在真正写入前给出）。
 */
export type MirrorEditResult =
  | {
      readonly ok: true
      readonly action: 'mirror-copy'
      readonly counts: MirrorCounts
      readonly warnings: readonly string[]
      readonly issues: readonly StructEditIssue[]
      readonly dryRun?: boolean
      readonly blocked?: readonly StructEditIssue[]
    }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] }

/** 校验 `dryRun` 形状；非布尔直接给出字段错误（避免 `"false"` 被当预览）。 */
function readDryRun(payload: Record<string, unknown>): {
  readonly ok: true
  readonly dryRun: boolean
} | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  const raw: unknown = payload['dryRun']
  if (raw === undefined) return { ok: true, dryRun: false }
  if (typeof raw !== 'boolean') {
    return {
      ok: false,
      issues: [issue('dry-run-invalid', `dryRun 必须是布尔值，实际 ${describeValue(raw)}。`, 'dryRun')],
    }
  }
  return { ok: true, dryRun: raw }
}

/**
 * 处理一次**复制**——`POST /api/struct/clone`。
 *
 * 请求体（与设计文档 §12.1 同形）：
 *
 * ```jsonc
 * {
 *   "targets": { "memberIds": [..], "linkIds": [..] },  // 至少一个非空
 *   "transform": { "kind": "translate", "delta": [dx,dy,dz] }
 *              | { "kind": "rotate", "pivot"?, "axis": [..], "angle": 90 },
 *   "options": { "copySupports": true, "copyLoads": true, "addToGroups": false },
 *   "dryRun": true                                     // 可选：只算不写
 * }
 * ```
 *
 * 字段级语义校验、id 分配、失败回滚全部交给 store（`cloneSelection` /
 * `previewClone`）：HTTP、AI 工具、界面读**同一份**判定与同一条消息。
 */
export function cloneRequest(service: StructEditService, payload: unknown): CloneEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const dryRun = readDryRun(payload)
  if (!dryRun.ok) return fail(dryRun.issues)
  if (!isRecord(payload['targets'])) {
    return fail([
      issue(
        'targets-invalid',
        `targets 必须是对象 { memberIds?, linkIds? }，实际 ${describeValue(payload['targets'])}。`,
        'targets',
      ),
    ])
  }
  // 命令字段形状由 store 校验；这里只透传已知字段（拼错的键不会静默生效）。
  const command: CloneCommand = {
    targets: payload['targets'] as unknown as CloneCommand['targets'],
    ...(payload['transform'] === undefined
      ? {}
      : { transform: payload['transform'] as unknown as NonNullable<CloneCommand['transform']> }),
    ...(payload['options'] === undefined
      ? {}
      : { options: payload['options'] as unknown as NonNullable<CloneCommand['options']> }),
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result

  if (dryRun.dryRun) {
    const previewSource = previewDocument(service)
    if (!previewSource.ok) return previewSource.result
    let preview: ClonePreview
    try {
      preview = previewClone(previewSource.document as ProjectDocument, command as unknown)
    } catch (error) {
      const message = messageOf(error)
      return fail([issue('clone-preview-failed', message, copyIssueField(message))])
    }
    return {
      ok: true,
      action: 'clone',
      dryRun: true,
      counts: preview.counts,
      warnings: preview.warnings,
      issues: documentIssuesAfter(service),
      blocked: copyBlockedIssues(preview.blocked),
    }
  }

  let result: CloneResult | undefined
  try {
    service.edit((store) => {
      result = store.cloneSelection(command)
    })
  } catch (error) {
    const message = messageOf(error)
    return fail([issue('clone-rejected', message, copyIssueField(message))])
  }
  if (result === undefined) {
    return fail([
      issue('clone-failed', '复制没有返回结果：服务层拒绝执行且没有给出原因。', 'request'),
    ])
  }
  return {
    ok: true,
    action: 'clone',
    counts: result.counts,
    warnings: result.warnings,
    issues: documentIssuesAfter(service),
  }
}

/**
 * 处理一次**阵列**——`POST /api/struct/array`。
 *
 * 请求体（与设计文档 §12.2 同形）：
 *
 * ```jsonc
 * {
 *   "memberIds": [..],
 *   "kind": "linear" | "circular",
 *   "direction": [..], "spacing": 2, "count": 3,           // linear
 *   "center": [..], "axis": [..], "totalAngle": 360, "count": 4, // circular
 *   "options": { "copySupports": true, "copyLoads": true },
 *   "dryRun": true
 * }
 * ```
 *
 * `count` **不含原件**；圆形角度步长 = `totalAngle / count`；上限 200。
 */
export function arrayRequest(service: StructEditService, payload: unknown): ArrayEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const dryRun = readDryRun(payload)
  if (!dryRun.ok) return fail(dryRun.issues)
  const kind: unknown = payload['kind']
  if (kind !== 'linear' && kind !== 'circular') {
    return fail([
      issue(
        'kind-invalid',
        `阵列种类 kind=${describeValue(kind)} 不被支持；可用值：linear（线性阵列）/ ` +
          'circular（圆形阵列）。"沿路径 / 曲线"的阵列本轮不做。',
        'kind',
      ),
    ])
  }
  const command: ArrayCommand = {
    memberIds: payload['memberIds'] as unknown as ArrayCommand['memberIds'],
    kind,
    ...(payload['linkIds'] === undefined ? {} : { linkIds: payload['linkIds'] as unknown as readonly number[] }),
    ...(payload['direction'] === undefined
      ? {}
      : { direction: payload['direction'] as unknown as Point3 }),
    ...(payload['spacing'] === undefined ? {} : { spacing: payload['spacing'] as number }),
    ...(payload['center'] === undefined ? {} : { center: payload['center'] as unknown as Point3 }),
    ...(payload['axis'] === undefined ? {} : { axis: payload['axis'] as unknown as Point3 }),
    ...(payload['totalAngle'] === undefined ? {} : { totalAngle: payload['totalAngle'] as number }),
    ...(payload['count'] === undefined ? {} : { count: payload['count'] as number }),
    ...(payload['options'] === undefined
      ? {}
      : { options: payload['options'] as unknown as NonNullable<ArrayCommand['options']> }),
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result

  if (dryRun.dryRun) {
    const previewSource = previewDocument(service)
    if (!previewSource.ok) return previewSource.result
    let preview: ArrayPreview
    try {
      preview = previewArray(previewSource.document as ProjectDocument, command as unknown)
    } catch (error) {
      const message = messageOf(error)
      return fail([issue('array-preview-failed', message, arrayIssueField(message))])
    }
    return {
      ok: true,
      action: 'array',
      kind,
      dryRun: true,
      counts: preview.counts,
      warnings: preview.warnings,
      issues: documentIssuesAfter(service),
      blocked: copyBlockedIssues(preview.blocked),
    }
  }

  let result: ArrayResult | undefined
  try {
    service.edit((store) => {
      result = store.arraySelection(command)
    })
  } catch (error) {
    const message = messageOf(error)
    return fail([issue('array-rejected', message, arrayIssueField(message))])
  }
  if (result === undefined) {
    return fail([
      issue('array-failed', '阵列没有返回结果：服务层拒绝执行且没有给出原因。', 'request'),
    ])
  }
  return {
    ok: true,
    action: 'array',
    kind,
    counts: result.counts,
    warnings: result.warnings,
    issues: documentIssuesAfter(service),
  }
}

/**
 * 处理一次**镜像复制**——`POST /api/struct/mirror-copy`（P7.11）。
 *
 * 请求体（与设计文档 §10 / ADR-0050 同形）：
 *
 * ```jsonc
 * {
 *   "targets": { "memberIds": [..], "linkIds": [..] },   // 至少一个非空
 *   "plane": { "point": [x,y,z], "normal": [nx,ny,nz] }, // X=0 → point [0,0,0] / normal [1,0,0]
 *   "options": { "copySupports": true, "copyLoads": true, "addToGroups": false },
 *   "dryRun": true                                       // 可选：只算不写
 * }
 * ```
 *
 * 镜像**只是复制方式**：原件逐位不动，副本拿新 id；手性处理只在副本上
 * （frame 交换 i/j、surface 反转角点序、solid 拒绝、非双对称截面 warning）。
 * 语义校验 / id 分配 / 失败回滚全部交给 store（`mirrorCopySelection` /
 * `previewMirrorCopy`）：HTTP、AI 工具、界面读同一份判定与同一条消息。
 */
export function mirrorRequest(service: StructEditService, payload: unknown): MirrorEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const dryRun = readDryRun(payload)
  if (!dryRun.ok) return fail(dryRun.issues)
  if (!isRecord(payload['targets'])) {
    return fail([
      issue(
        'targets-invalid',
        `targets 必须是对象 { memberIds?, linkIds? }，实际 ${describeValue(payload['targets'])}。`,
        'targets',
      ),
    ])
  }
  // 命令字段形状由 store 校验；这里只透传已知字段（拼错的键不会静默生效）。
  const command: MirrorCommand = {
    targets: payload['targets'] as unknown as MirrorCommand['targets'],
    plane: payload['plane'] as unknown as MirrorCommand['plane'],
    ...(payload['options'] === undefined
      ? {}
      : { options: payload['options'] as unknown as NonNullable<MirrorCommand['options']> }),
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result

  if (dryRun.dryRun) {
    const previewSource = previewDocument(service)
    if (!previewSource.ok) return previewSource.result
    let preview: MirrorPreview
    try {
      preview = previewMirrorCopy(previewSource.document as ProjectDocument, command as unknown)
    } catch (error) {
      const message = messageOf(error)
      return fail([issue('mirror-preview-failed', message, mirrorIssueField(message))])
    }
    return {
      ok: true,
      action: 'mirror-copy',
      dryRun: true,
      counts: preview.counts,
      warnings: preview.warnings,
      issues: documentIssuesAfter(service),
      blocked: copyBlockedIssues(preview.blocked, 'mirror'),
    }
  }

  let result: MirrorResult | undefined
  try {
    service.edit((store) => {
      result = store.mirrorCopySelection(command)
    })
  } catch (error) {
    const message = messageOf(error)
    return fail([issue('mirror-rejected', message, mirrorIssueField(message))])
  }
  if (result === undefined) {
    return fail([
      issue(
        'mirror-failed',
        '镜像复制没有返回结果：服务层拒绝执行且没有给出原因。',
        'request',
      ),
    ])
  }
  return {
    ok: true,
    action: 'mirror-copy',
    counts: result.counts,
    warnings: result.warnings,
    issues: documentIssuesAfter(service),
  }
}

/* ─────────────────────────── 支座：请求 ─────────────────────────── */

/** 6 个有限数（弹簧 / 沉降）。 */
function isSixDof(value: unknown): value is SixDof {
  return (
    Array.isArray(value) &&
    value.length === 6 &&
    value.every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

/** 局部轴的三行名（与 `SupportAxes` 的键、`support-axes-*` 的文案逐字一致）。 */
const SUPPORT_AXES_ROWS = ['x', 'y', 'z'] as const

/**
 * 严格解析一个支座局部轴基：**形状**（x/y/z 各 3 个有限数）与**几何**
 * （单位、正交、右手）都在这里裁决，一次列全部问题、并指明坏在哪一行/哪个分量。
 *
 * 为什么几何也在这里查：store 入口守卫会拒绝非单位/左手基，但错误是整条一句话
 * （`support-update-failed`），属性面板没法把红框打在具体分量上。这里用与数据层
 * **同一份**判定（`supportAxesResiduals` + `SUPPORT_AXES_TOLERANCE`）提前给出
 * 逐行问题；两层容差不同会造出"端点拒绝、store 接受"的分裂结论。
 */
function parseSupportAxes(
  raw: unknown,
  prefix: string,
):
  | { readonly ok: true; readonly axes: SupportAxes }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'support-axes-invalid',
          `支座局部坐标轴 axes 必须是对象 { x: [3], y: [3], z: [3] }` +
            `（三行 = 局部 x/y/z 在全局中的方向余弦），实际 ${describeValue(raw)}。`,
          prefix,
        ),
      ],
    }
  }

  const issues: StructEditIssue[] = []
  const unknownKeys = Object.keys(raw).filter(
    (key) => !(SUPPORT_AXES_ROWS as readonly string[]).includes(key),
  )
  if (unknownKeys.length > 0) {
    issues.push(
      issue(
        'support-axes-unknown-field',
        `axes 含未知字段 ${unknownKeys.map((key) => JSON.stringify(key)).join('、')}；` +
          '只允许 x / y / z 三行（每行 3 个方向余弦）。',
        prefix,
      ),
    )
  }

  const rows = new Map<(typeof SUPPORT_AXES_ROWS)[number], [number, number, number]>()
  for (const name of SUPPORT_AXES_ROWS) {
    const row: unknown = raw[name]
    if (!Array.isArray(row) || row.length !== 3) {
      issues.push(
        issue(
          'support-axes-invalid',
          `axes.${name} 必须是长度 3 的数值数组（局部 ${name} 轴在全局 X/Y/Z 上的` +
            `方向余弦），实际 ${describeValue(row)}。`,
          `${prefix}.${name}`,
        ),
      )
      continue
    }
    const badIndex = row.findIndex(
      (component) => typeof component !== 'number' || !Number.isFinite(component),
    )
    if (badIndex >= 0) {
      issues.push(
        issue(
          'support-axes-invalid',
          `axes.${name}[${badIndex}] 不是有限数值（实际 ${describeValue(row[badIndex])}）：` +
            '方向余弦的三个分量都必须是有限数，NaN / Infinity 无法确定约束方向。',
          `${prefix}.${name}[${badIndex}]`,
        ),
      )
      continue
    }
    // 上面逐分量查过：这里收集的是 3 个有限数。用显式索引构造，避免
    // `noUncheckedIndexedAccess` 下把数组元素当成 `number | undefined`。
    rows.set(name, [row[0] as number, row[1] as number, row[2] as number])
  }
  if (issues.length > 0) return { ok: false, issues }

  const x = rows.get('x')
  const y = rows.get('y')
  const z = rows.get('z')
  if (x === undefined || y === undefined || z === undefined) {
    // 形状检查通过后不可能缺失；保留出口是为了"将来有人删掉上面的检查"时仍然安全。
    return {
      ok: false,
      issues: [
        issue('support-axes-invalid', 'axes 必须同时给出 x / y / z 三行。', prefix),
      ],
    }
  }
  const axes: SupportAxes = { x, y, z }
  const residuals = supportAxesResiduals(axes)

  const nonUnit = SUPPORT_AXES_ROWS.map((name, index) => ({
    name,
    // `norms` 恒为三元组；`?? NaN` 只是 `noUncheckedIndexedAccess` 下的显式出口，
    // 真走到它时比较恒假、不会静默放行。
    norm: residuals.norms[index] ?? Number.NaN,
  })).filter((row) => Math.abs(row.norm - 1) > SUPPORT_AXES_TOLERANCE)
  for (const row of nonUnit) {
    issues.push(
      issue(
        'support-axes-not-unit',
        `axes.${row.name} 不是单位向量（长度 ${String(row.norm)}；判据 ` +
          `|‖r‖−1| > ${SUPPORT_AXES_TOLERANCE}）：方向余弦必须归一化，` +
          '否则约束会按长度比例缩放。',
        `${prefix}.${row.name}`,
      ),
    )
  }

  // 两两点积：`x·y` / `y·z` / `z·x`，容差与数据层一致。
  const pairs = [
    { label: 'x·y', dot: residuals.dots[0], field: 'y' },
    { label: 'y·z', dot: residuals.dots[1], field: 'z' },
    { label: 'z·x', dot: residuals.dots[2], field: 'x' },
  ] as const
  for (const pair of pairs) {
    if (Math.abs(pair.dot) > SUPPORT_AXES_TOLERANCE) {
      issues.push(
        issue(
          'support-axes-not-orthogonal',
          `axes 的 ${pair.label} = ${String(pair.dot)}（判据 ` +
            `|dot| > ${SUPPORT_AXES_TOLERANCE}）：三行必须两两垂直，` +
            '否则三个局部自由度会互相耦合。',
          `${prefix}.${pair.field}`,
        ),
      )
    }
  }

  if (residuals.determinant <= SUPPORT_AXES_TOLERANCE) {
    issues.push(
      issue(
        'support-axes-left-handed',
        `axes 不是右手单位基：det = ${String(residuals.determinant)}（判据 ` +
          `det ≤ ${SUPPORT_AXES_TOLERANCE}；右手基为 +1、左手为 −1）。` +
          '请交换 y / z 两行或把某一行取反后重新核对。',
        prefix,
      ),
    )
  }

  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, axes }
}

/**
 * 解析 `update` 的 patch：省略 = 不修改；`null` = 清除该可选字段。
 *
 * 可改字段与支座的可编辑内容一致：`preset` / `fixed` / `springs` /
 * `settlement` / `axes`（锚点 `target` 不可改——挪支座等于删了重画）。
 * **本身不检查字段之间的耦合**（预设 ↔ 掩码、spring 必须给刚度）：合并后的
 * 整条定义交给 store 的入口守卫，那里与校验器同一口径，避免两套判定。
 */
function parseSupportPatch(
  raw: unknown,
):
  | {
      readonly ok: true
      readonly patch: {
        readonly preset?: SupportPreset
        readonly fixed?: number | null
        readonly springs?: SixDof | null
        readonly settlement?: SixDof | null
        readonly axes?: SupportAxes | null
      }
    }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'support-patch-invalid',
          `缺少 patch 对象（实际 ${describeValue(raw)}）：更新支座应形如 ` +
            '{"action":"update","id":8,"patch":{"axes":{"x":[0.7071,0.7071,0],"y":[-0.7071,0.7071,0],"z":[0,0,1]}}}；' +
            '可改字段只有 preset / fixed / springs / settlement / axes。',
          'patch',
        ),
      ],
    }
  }

  const issues: StructEditIssue[] = []
  const allowed = new Set(['preset', 'fixed', 'springs', 'settlement', 'axes'])
  const unknownKeys = Object.keys(raw).filter((key) => !allowed.has(key))
  if (unknownKeys.length > 0) {
    issues.push(
      issue(
        'support-patch-unknown-field',
        `patch 含未知字段 ${unknownKeys.map((key) => JSON.stringify(key)).join('、')}；` +
          '可改字段只有 preset / fixed / springs / settlement / axes。',
        'patch',
      ),
    )
  }

  const patch: {
    preset?: SupportPreset
    fixed?: number | null
    springs?: SixDof | null
    settlement?: SixDof | null
    axes?: SupportAxes | null
  } = {}

  if (Object.hasOwn(raw, 'preset')) {
    const preset = raw['preset']
    if (typeof preset !== 'string' || !(SUPPORT_PRESETS as readonly string[]).includes(preset)) {
      issues.push(
        issue(
          'support-preset-invalid',
          `支座预设必须是 ${SUPPORT_PRESETS.join(' / ')} 之一，实际 ${describeValue(preset)}。`,
          'patch.preset',
        ),
      )
    } else {
      patch.preset = preset as SupportPreset
    }
  }

  if (Object.hasOwn(raw, 'fixed')) {
    const fixed = raw['fixed']
    if (fixed === null) {
      patch.fixed = null
    } else if (
      typeof fixed !== 'number' ||
      !Number.isInteger(fixed) ||
      fixed < 0 ||
      fixed > 0b111111
    ) {
      issues.push(
        issue(
          'support-fixed-invalid',
          `固定掩码 fixed=${describeValue(fixed)} 必须是 0–63 的整数或 null（清除），` +
            '6 个自由度各一位。',
          'patch.fixed',
        ),
      )
    } else {
      patch.fixed = fixed
    }
  }

  if (Object.hasOwn(raw, 'springs')) {
    const springs = raw['springs']
    if (springs === null) {
      patch.springs = null
    } else if (!isSixDof(springs)) {
      issues.push(
        issue(
          'support-springs-invalid',
          `弹簧刚度必须是 6 个有限数（N/m、N·m/rad）或 null（清除），` +
            `实际 ${describeValue(springs)}。`,
          'patch.springs',
        ),
      )
    } else if (springs.some((value) => value < 0)) {
      issues.push(
        issue(
          'support-springs-negative',
          `弹簧刚度 ${describeValue(springs)} 含负值：负刚度会让结构自激失稳，分量必须 ≥ 0。`,
          'patch.springs',
        ),
      )
    } else {
      patch.springs = springs
    }
  }

  if (Object.hasOwn(raw, 'settlement')) {
    const settlement = raw['settlement']
    if (settlement === null) {
      patch.settlement = null
    } else if (!isSixDof(settlement)) {
      issues.push(
        issue(
          'support-settlement-invalid',
          `支座沉降必须是 6 个有限数（m、rad）或 null（清除），` +
            `实际 ${describeValue(settlement)}。`,
          'patch.settlement',
        ),
      )
    } else {
      patch.settlement = settlement
    }
  }

  if (Object.hasOwn(raw, 'axes')) {
    const axes = raw['axes']
    if (axes === null) {
      patch.axes = null
    } else {
      const parsed = parseSupportAxes(axes, 'patch.axes')
      if (!parsed.ok) issues.push(...parsed.issues)
      else patch.axes = parsed.axes
    }
  }

  if (issues.length > 0) return { ok: false, issues }
  if (Object.keys(patch).length === 0) {
    return {
      ok: false,
      issues: [
        issue(
          'support-patch-empty',
          'patch 没有任何可改字段（preset / fixed / springs / settlement / axes 至少给一个）：' +
            '空更新会压一个没有内容的撤销步，也让用户以为改动生效了。',
          'patch',
        ),
      ],
    }
  }
  return { ok: true, patch }
}

/** 现有支座定义 → 可写回 `updateSupport` 的整条定义（把可选键显式补齐/省略）。 */
function supportDefinitionOf(support: Support, overrides: {
  readonly preset?: SupportPreset
  readonly fixed?: number | null
  readonly springs?: SixDof | null
  readonly settlement?: SixDof | null
  readonly axes?: SupportAxes | null
}): Omit<Support, 'id'> {
  const preset = overrides.preset ?? support.preset
  const fixed = overrides.fixed === undefined ? support.fixed : overrides.fixed
  const springs = overrides.springs === undefined ? support.springs : overrides.springs
  const settlement =
    overrides.settlement === undefined ? support.settlement : overrides.settlement
  const axes = overrides.axes === undefined ? support.axes : overrides.axes
  return {
    target: support.target,
    preset,
    ...(fixed === null || fixed === undefined ? {} : { fixed }),
    ...(springs === null || springs === undefined ? {} : { springs }),
    ...(settlement === null || settlement === undefined ? {} : { settlement }),
    ...(axes === null || axes === undefined ? {} : { axes }),
  }
}

/**
 * 处理一次支座编辑（create / update / remove）。
 *
 * ## 局部坐标轴（ADR-0027）
 *
 * 新建时 `axes` 可省略（= 全局轴）；给了就按 `SupportAxes` 严格校验，坏在哪一行、
 * 哪个分量在 `field` / `message` 里点名。更新用 **patch 语义**：省略的键不动、
 * `null` 清除该可选字段；合并后的整条定义交给 store 守卫。这条路径存在的理由
 * 是属性面板的局部轴编辑器只发 `{axes}` / `{axes:null}`——整体替换的
 * `updateSupport` 若不先合并，会顺手抹掉 preset / fixed / springs / settlement。
 *
 * ## 预设与六个自由度开关
 *
 * 文档层的 `preset` 是**唯一**真相，`fixed` 掩码只能与
 * `SUPPORT_PRESET_FIXED[preset]` 一致（两套真相会让派生结果取决于读哪一边）。
 * 所以：
 *  - 请求可省略 `fixed`（由预设解析）；
 *  - 给了就必须等于预设映射，否则报错并给出两个掩码的二进制对照；
 *  - 客户端对话框的六个复选框因此是**预设的只读回显**，不是自由组合——
 *    要表达"自定义固定组合"需要新的预设/字段，属于 schema 演进。
 *
 * ## 为什么不能锚在孤立节点上
 *
 * `SupportTarget` 只允许 `member-end`。用户选中孤立节点时，客户端给出
 * "请先连一根构件"的可操作提示；端点这里也拒绝 `member` 指向一个不存在构件。
 */
export function restraintsRequest(service: StructEditService, payload: unknown): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const action = payload['action']
  if (action !== 'create' && action !== 'update' && action !== 'remove') {
    return fail([
      issue(
        'action-invalid',
        `action=${describeValue(action)} 不受支持；支座端点只支持 create / update / remove。`,
        'action',
      ),
    ])
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document

  if (action === 'remove') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail([issue('id-invalid', `删除支座需要正整数 id，实际 ${describeValue(id)}。`, 'id')])
    }
    if (document.supports.every((candidate) => candidate.id !== id)) {
      return fail([issue('support-not-found', `支座 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
    }
    try {
      service.edit((store) => {
        store.removeSupport(id)
      })
    } catch (error) {
      return fail([issue('support-remove-failed', messageOf(error), 'id')])
    }
    return { ok: true, action, id, issues: documentIssuesAfter(service) }
  }

  if (action === 'update') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail([issue('id-invalid', `更新支座需要正整数 id，实际 ${describeValue(id)}。`, 'id')])
    }
    const existing = document.supports.find((candidate) => candidate.id === id)
    if (existing === undefined) {
      return fail([issue('support-not-found', `支座 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
    }
    const parsed = parseSupportPatch(payload['patch'])
    if (!parsed.ok) return fail(parsed.issues)
    // 合并成整条定义再写：`updateSupport` 是**整体替换**，漏掉的字段会被清掉。
    // 属性面板只发 `{axes}` 或 `{axes:null}`，preset / fixed / springs / settlement
    // 必须原样保留——这正是 patch 语义与"整条替换"之间的边界，不能交给调用方自觉。
    const definition = supportDefinitionOf(existing, parsed.patch)
    try {
      service.edit((store) => {
        store.updateSupport(id, definition)
      })
    } catch (error) {
      return fail([issue('support-update-failed', messageOf(error), 'patch')])
    }
    return { ok: true, action, id, issues: documentIssuesAfter(service) }
  }

  const raw = payload['support']
  if (!isRecord(raw)) {
    return fail([
      issue(
        'support-invalid',
        `缺少 support 对象（实际 ${describeValue(raw)}）：请求体应形如 ` +
          '{"action":"create","support":{"member":1,"end":"i","preset":"fixed"}}。',
        'support',
      ),
    ])
  }
  const issues: StructEditIssue[] = []

  const memberId = raw['member']
  const member =
    isEntityId(memberId) ? document.members.find((candidate) => candidate.id === memberId) : undefined
  if (member === undefined) {
    issues.push(
      issue(
        'support-member-invalid',
        `支座必须锚在一根已有构件的端点上：member=${describeValue(memberId)} 不是当前文档里的构件 id。` +
          '孤立节点不能直接加支座——请先连一根构件（文档层没有结点实体，SupportTarget 只允许 member-end）。',
        'support.member',
      ),
    )
  }

  const end = raw['end']
  if (end !== 'i' && end !== 'j') {
    issues.push(
      issue(
        'support-end-invalid',
        `构件端部必须是 ${MEMBER_ENDS.join(' / ')} 之一，实际 ${describeValue(end)}。`,
        'support.end',
      ),
    )
  }

  const preset = raw['preset']
  if (typeof preset !== 'string' || !(SUPPORT_PRESETS as readonly string[]).includes(preset)) {
    issues.push(
      issue(
        'support-preset-invalid',
        `支座预设必须是 ${SUPPORT_PRESETS.map((candidate) => `${candidate}（${PRESET_LABELS[candidate]}）`).join(' / ')} 之一，` +
          `实际 ${describeValue(preset)}。`,
        'support.preset',
      ),
    )
  }

  const fixed = raw['fixed']
  const presetIsCustom = preset === 'custom'
  if (fixed !== undefined) {
    if (typeof fixed !== 'number' || !Number.isInteger(fixed) || fixed < 0 || fixed > 0b111111) {
      issues.push(
        issue(
          'support-fixed-invalid',
          `固定掩码 fixed=${describeValue(fixed)} 必须是 0–63 的整数（6 个自由度各一位）。`,
          'support.fixed',
        ),
      )
    } else if (
      typeof preset === 'string' &&
      (SUPPORT_PRESETS as readonly string[]).includes(preset) &&
      !presetIsCustom
    ) {
      const expected = supportPresetFixed(preset as SupportPreset)
      if (fixed !== expected) {
        issues.push(
          issue(
            'support-mask-preset-mismatch',
            `预设 ${preset}（${PRESET_LABELS[preset as SupportPreset]}）按唯一映射应固定 ` +
              `0b${(expected ?? 0).toString(2).padStart(6, '0')}，实际 fixed=0b${fixed.toString(2).padStart(6, '0')}。` +
              '预设与掩码是两套真相，必须一致；请改预设或去掉 fixed（由预设解析）。' +
              '要自由组合 6 个自由度，请用自定义预设（custom）并显式给 fixed。',
            'support.fixed',
          ),
        )
      }
    }
  } else if (presetIsCustom) {
    issues.push(
      issue(
        'support-custom-mask-missing',
        '自定义预设（custom）必须给出 fixed 掩码（0–63 整数）：它没有预设默认映射，' +
          '缺掩码时既不能派生也不能判断用户想约束哪些自由度。' +
          '只加弹簧请写 fixed: 0 并给非零弹簧；只固定部分自由度请按 ' +
          '[uX,uY,uZ,rX,rY,rZ] 位序给掩码（例如只固定 uX 与 rZ = 33）。',
        'support.fixed',
      ),
    )
  }

  const springs = raw['springs']
  if (springs !== undefined) {
    if (!isSixDof(springs)) {
      issues.push(
        issue(
          'support-springs-invalid',
          `弹簧刚度必须是 6 个有限数（N/m、N·m/rad），实际 ${describeValue(springs)}。`,
          'support.springs',
        ),
      )
    } else if (springs.some((value) => value < 0)) {
      issues.push(
        issue(
          'support-springs-negative',
          `弹簧刚度 ${describeValue(springs)} 含负值：负刚度会让结构自激失稳，分量必须 ≥ 0。`,
          'support.springs',
        ),
      )
    }
  } else if (preset === 'spring') {
    issues.push(
      issue(
        'support-springs-missing',
        '弹性支座（preset: spring）必须给出 6 个弹簧刚度；缺刚度等于一个什么都不约束的空支座。',
        'support.springs',
      ),
    )
  }

  const settlement = raw['settlement']
  if (settlement !== undefined && !isSixDof(settlement)) {
    issues.push(
      issue(
        'support-settlement-invalid',
        `支座沉降必须是 6 个有限数（m、rad），实际 ${describeValue(settlement)}。`,
        'support.settlement',
      ),
    )
  }

  // 自定义预设的空组合：fixed=0 且没有正弹簧 / 非零沉降 = 什么都不约束。
  // 这里与服务端校验器 `support-custom-empty` 同一条判据；入口先拦一次，
  // 用户不用等一次往返才看到红框。
  if (presetIsCustom && fixed === 0) {
    const positiveSpring = isSixDof(springs) && springs.some((value) => value > 0)
    const hasSettlement = isSixDof(settlement) && settlement.some((value) => value !== 0)
    if (!positiveSpring && !hasSettlement) {
      issues.push(
        issue(
          'support-custom-empty',
          '自定义预设（custom）的 fixed=0 且没有正弹簧 / 非零沉降：不约束任何自由度，' +
            '等于一个空支座（求解时模型可能奇异）。请至少勾选一个自由度，或给至少一个正弹簧刚度 / 非零沉降。',
          'support.fixed',
        ),
      )
    }
  }


  // 局部坐标轴（ADR-0027）：形状与几何都严格查；坏分量在错误里点名。
  const axesField = raw['axes']
  let axesValue: SupportAxes | undefined
  if (axesField !== undefined) {
    const parsed = parseSupportAxes(axesField, 'support.axes')
    if (!parsed.ok) issues.push(...parsed.issues)
    else axesValue = parsed.axes
  }

  if (issues.length > 0) return fail(issues)
  if (member === undefined) {
    // 类型收窄出口：member 缺失时上面一定已经 push 了 issue 并返回；
    // 这里不写非空断言，是为了让"将来有人删掉那条校验"时仍然安全。
    return fail([
      issue('support-member-invalid', '支座必须锚在一根已有构件的端点上。', 'support.member'),
    ])
  }
  const anchor = memberEndpoint(member, end as MemberEnd)
  if (anchor === undefined) {
    return fail([
      issue(
        'support-end-missing',
        `构件 ${member.id} 的 ${String(end)} 端没有可用的控制点坐标，无法锚定支座；请先修正该构件几何。`,
        'support.end',
      ),
    ])
  }

  // 同一物理节点上已存在支座时先给出可操作错误（store 也会拦，这里能指名现有支座）。
  const key = nodeKey(anchor)
  const conflicting = document.supports.filter((candidate) => {
    const target = candidate.target
    if (target === undefined || target.kind !== 'member-end') return false
    const owner = document.members.find((item) => item.id === target.member)
    if (owner === undefined) return false
    const point = memberEndpoint(owner, target.end)
    return point !== undefined && nodeKey(point) === key
  })
  if (conflicting.length > 0) {
    return fail([
      issue(
        'support-target-duplicate',
        `该节点上已有支座：${conflicting.map((candidate) => `支座 ${candidate.id}`).join('、')}；` +
          '同一节点不能有两个支座，请先删除多余的，或把预设合并成一个。',
        'support',
      ),
    ])
  }

  // 运行时值已通过上面的守卫；这里收窄成具体类型（不写非空断言），
  // `exactOptionalPropertyTypes` 下 `undefined` 不能出现在可选键上。
  const fixedValue = typeof fixed === 'number' ? fixed : undefined
  const springsValue = isSixDof(springs) ? springs : undefined
  const settlementValue = isSixDof(settlement) ? settlement : undefined
  const definition: Omit<Support, 'id'> = {
    target: { kind: 'member-end', member: member.id, end: end as MemberEnd },
    preset: preset as SupportPreset,
    ...(fixedValue === undefined ? {} : { fixed: fixedValue }),
    ...(springsValue === undefined ? {} : { springs: springsValue }),
    ...(settlementValue === undefined ? {} : { settlement: settlementValue }),
    ...(axesValue === undefined ? {} : { axes: axesValue }),
  }
  try {
    let createdId = 0
    service.edit((store) => {
      createdId = store.addSupport(definition)
    })
    return { ok: true, action, id: createdId, issues: documentIssuesAfter(service) }
  } catch (error) {
    return fail([issue('support-create-failed', messageOf(error), 'support')])
  }
}

/* ─────────────────────────── Link：请求 ─────────────────────────── */

/** 6 个刚度分量的名字（错误消息里点名 k1..k6，用户对照属性面板能直接找到）。 */
const LINK_STIFFNESS_LABELS = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'] as const

/**
 * 解析并校验一个 Link 定义（create 的 `link`、update 的合成结果）。
 *
 * **一次收集全部问题**，不在第一条就返回：新建/编辑对话框按 `field` 把红框
 * 打在 6 个刚度输入、两个坐标上，用户改一轮就能成功。判定与
 * `StructModelStore.addLink` / 校验器 `checkLinks` 同一口径。
 *
 * 返回 `ok: true` 时定义已收窄成 `Omit<DocumentLink, 'id'>`（全部字段形状已确认，
 * 不用非空断言）。
 */
function parseLinkDefinition(
  raw: unknown,
  prefix = 'link',
):
  | { readonly ok: true; readonly definition: Omit<DocumentLink, 'id'> }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'link-invalid',
          `缺少 link 对象（实际 ${describeValue(raw)}）：请求体应形如 ` +
            '{"action":"create","link":{"positions":[[0,0,4],[6,0,4]],"stiffness":[0,0,1e6,0,0,0]}}。' +
            'Link 用两个坐标表达端点（文档层没有结点实体，没有可引用的节点 id），' +
            '刚度是全局坐标 6 个对角分量。',
          prefix,
        ),
      ],
    }
  }

  const issues: StructEditIssue[] = []

  // ── name：可选，显示用；空字符串等于没给，不能用来"隐身"一条连接 ──
  let name: string | undefined
  const rawName = raw['name']
  if (rawName !== undefined && rawName !== null) {
    if (typeof rawName !== 'string' || rawName.trim() === '') {
      issues.push(
        issue(
          'link-name-invalid',
          `连接名称必须是非空字符串（或省略），实际 ${describeValue(rawName)}。`,
          `${prefix}.name`,
        ),
      )
    } else {
      name = rawName.trim()
    }
  }

  // ── positions：两个三维有限点 ─────────────────────────────────
  const rawPositions = raw['positions']
  let positions: readonly [Point3, Point3] | undefined
  if (!Array.isArray(rawPositions) || rawPositions.length !== 2) {
    issues.push(
      issue(
        'link-positions-invalid',
        `连接必须给出**两个**端点坐标 [p1, p2]（米，每个 [x, y, z]），` +
          `实际 ${describeValue(rawPositions)}。` +
          'Link 的端点直接给坐标而不是构件端点：两个坐标会按同一结点容差与既有构件端点合并。',
        `${prefix}.positions`,
      ),
    )
  } else {
    const first: unknown = rawPositions[0]
    const second: unknown = rawPositions[1]
    if (!isPoint3(first)) {
      issues.push(
        issue(
          'link-point-invalid',
          `端点 i 的坐标 ${describeValue(first)} 不是 3 个有限数（米）：` +
            'NaN / Infinity 会让坐标合并键失真，多个坏坐标会并成同一个点。',
          `${prefix}.positions[0]`,
        ),
      )
    }
    if (!isPoint3(second)) {
      issues.push(
        issue(
          'link-point-invalid',
          `端点 j 的坐标 ${describeValue(second)} 不是 3 个有限数（米）。`,
          `${prefix}.positions[1]`,
        ),
      )
    }
    if (isPoint3(first) && isPoint3(second)) {
      positions = [first, second]
    }
  }

  // ── stiffness：6 个有限非负数，且不能全 0 ──────────────────────
  const rawStiffness = raw['stiffness']
  let stiffness: SixDof | undefined
  if (!Array.isArray(rawStiffness) || rawStiffness.length !== 6) {
    issues.push(
      issue(
        'link-stiffness-invalid',
        `刚度必须恰好是 6 个数（k1..k3 平动 N/m、k4..k6 转动 N·m/rad，全局坐标；` +
          `0 = 该分量不连接），实际 ${describeValue(rawStiffness)}。` +
          '例如只连竖向平动写 [0, 0, 1e6, 0, 0, 0]。',
        `${prefix}.stiffness`,
      ),
    )
  } else {
    const values: number[] = []
    let everyComponentUsable = true
    for (const [index, value] of rawStiffness.entries()) {
      const label = LINK_STIFFNESS_LABELS[index] ?? `k${index + 1}`
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        everyComponentUsable = false
        issues.push(
          issue(
            'link-stiffness-nonfinite',
            `刚度 ${label} = ${describeValue(value)} 不是有限数：NaN / Infinity 会让整体刚度` +
              '矩阵变成 NaN 或无穷；请改成有限非负数（0 = 该分量不连接）。',
            `${prefix}.stiffness[${index}]`,
          ),
        )
      } else if (value < 0) {
        everyComponentUsable = false
        issues.push(
          issue(
            'link-stiffness-negative',
            `刚度 ${label} 不能为负（实际 ${value}）：负刚度会让结构自激失稳` +
              `（${index < 3 ? '平动' : '转动'}方向"越推越走"），6 个分量必须 ≥ 0。`,
            `${prefix}.stiffness[${index}]`,
          ),
        )
      } else {
        values.push(value)
      }
    }
    const [k1, k2, k3, k4, k5, k6] = values
    if (
      everyComponentUsable &&
      k1 !== undefined &&
      k2 !== undefined &&
      k3 !== undefined &&
      k4 !== undefined &&
      k5 !== undefined &&
      k6 !== undefined
    ) {
      if (values.every((component) => component === 0)) {
        issues.push(
          issue(
            'link-stiffness-all-zero',
            '六个刚度全为 0 等于没连：0 表示该分量**不连接**（不是无穷大刚度），' +
              '六个都 0 的连接对刚度矩阵没有任何贡献，相关自由度还可能报 MATRIX_SINGULAR。' +
              '请至少给一个非零刚度。',
            `${prefix}.stiffness`,
          ),
        )
      } else {
        stiffness = [k1, k2, k3, k4, k5, k6]
      }
    }
  }

  if (issues.length > 0 || positions === undefined || stiffness === undefined) {
    return { ok: false, issues }
  }
  return {
    ok: true,
    definition: {
      positions,
      stiffness,
      ...(name === undefined ? {} : { name }),
    },
  }
}

/**
 * 解析并校验 `updateLink` 的 patch。
 *
 * 语义与 `StructModelStore.updateLink` 一致：省略的字段不修改；`name: null`
 * （或空字符串）清除名称；未知字段显式拒绝（拼错的键被静默忽略会让用户
 * 以为改成功了）。`positions` / `stiffness` 只校验**给了的**字段，合并后的
 * 整条定义由 store 再校验一次。**一个字段都没给**的 patch 也拒绝：它会压一个
 * 没有内容的撤销步。
 */
function parseLinkPatch(
  raw: unknown,
):
  | { readonly ok: true; readonly patch: Partial<Omit<DocumentLink, 'id'>> }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'link-patch-invalid',
          `缺少 patch 对象（实际 ${describeValue(raw)}）：更新连接应形如 ` +
            '{"action":"update","id":12,"patch":{"stiffness":[0,0,1e6,0,0,0]}}；' +
            '可改字段只有 name / positions / stiffness。',
          'patch',
        ),
      ],
    }
  }

  const issues: StructEditIssue[] = []
  const allowed = new Set(['name', 'positions', 'stiffness'])
  const unknownKeys = Object.keys(raw).filter((key) => !allowed.has(key))
  if (unknownKeys.length > 0) {
    issues.push(
      issue(
        'link-patch-unknown-field',
        `patch 含未知字段 ${unknownKeys.map((key) => JSON.stringify(key)).join('、')}；` +
          '可改字段只有 name / positions / stiffness。',
        'patch',
      ),
    )
  }

  // name：null / 空串 = 清除；省略 = 不修改；其余必须是非空字符串。
  const hasName = Object.hasOwn(raw, 'name')
  const rawName = raw['name']
  let clearName = false
  let name: string | undefined
  if (hasName) {
    if (rawName === null || (typeof rawName === 'string' && rawName.trim() === '')) {
      clearName = true
    } else if (typeof rawName === 'string') {
      name = rawName.trim()
    } else if (rawName !== undefined) {
      issues.push(
        issue(
          'link-name-invalid',
          `连接名称必须是非空字符串、null（清除）或省略，实际 ${describeValue(rawName)}。`,
          'patch.name',
        ),
      )
    }
  }

  // positions：给了就必须是两个三维有限点。
  let positions: readonly [Point3, Point3] | undefined
  if (Object.hasOwn(raw, 'positions') && raw['positions'] !== undefined) {
    const rawPositions: unknown = raw['positions']
    if (!Array.isArray(rawPositions) || rawPositions.length !== 2) {
      issues.push(
        issue(
          'link-positions-invalid',
          `positions 必须给出两个端点坐标 [p1, p2]，实际 ${describeValue(rawPositions)}。`,
          'patch.positions',
        ),
      )
    } else {
      const first: unknown = rawPositions[0]
      const second: unknown = rawPositions[1]
      if (!isPoint3(first)) {
        issues.push(
          issue(
            'link-point-invalid',
            `端点 i 的坐标 ${describeValue(first)} 不是 3 个有限数（米）。`,
            'patch.positions[0]',
          ),
        )
      }
      if (!isPoint3(second)) {
        issues.push(
          issue(
            'link-point-invalid',
            `端点 j 的坐标 ${describeValue(second)} 不是 3 个有限数（米）。`,
            'patch.positions[1]',
          ),
        )
      }
      if (isPoint3(first) && isPoint3(second)) positions = [first, second]
    }
  }

  // stiffness：给了就必须是 6 个有限非负数且不能全 0。
  let stiffness: SixDof | undefined
  if (Object.hasOwn(raw, 'stiffness') && raw['stiffness'] !== undefined) {
    const rawStiffness: unknown = raw['stiffness']
    if (!Array.isArray(rawStiffness) || rawStiffness.length !== 6) {
      issues.push(
        issue(
          'link-stiffness-invalid',
          `刚度必须恰好是 6 个数（k1..k3 平动 N/m、k4..k6 转动 N·m/rad），` +
            `实际 ${describeValue(rawStiffness)}。`,
          'patch.stiffness',
        ),
      )
    } else {
      const values: number[] = []
      let everyComponentUsable = true
      for (const [index, value] of rawStiffness.entries()) {
        const label = LINK_STIFFNESS_LABELS[index] ?? `k${index + 1}`
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          everyComponentUsable = false
          issues.push(
            issue(
              'link-stiffness-nonfinite',
              `刚度 ${label} = ${describeValue(value)} 不是有限数：NaN / Infinity 会让整体刚度` +
                '矩阵变成 NaN 或无穷。',
              `patch.stiffness[${index}]`,
            ),
          )
        } else if (value < 0) {
          everyComponentUsable = false
          issues.push(
            issue(
              'link-stiffness-negative',
              `刚度 ${label} 不能为负（实际 ${value}）：负刚度会让结构自激失稳，6 个分量必须 ≥ 0。`,
              `patch.stiffness[${index}]`,
            ),
          )
        } else {
          values.push(value)
        }
      }
      const [k1, k2, k3, k4, k5, k6] = values
      if (
        everyComponentUsable &&
        k1 !== undefined &&
        k2 !== undefined &&
        k3 !== undefined &&
        k4 !== undefined &&
        k5 !== undefined &&
        k6 !== undefined
      ) {
        if (values.every((component) => component === 0)) {
          issues.push(
            issue(
              'link-stiffness-all-zero',
              '六个刚度全为 0 等于没连：0 表示该分量不连接，六个都 0 的连接不贡献任何刚度。',
              'patch.stiffness',
            ),
          )
        } else {
          stiffness = [k1, k2, k3, k4, k5, k6]
        }
      }
    }
  }

  if (issues.length > 0) return { ok: false, issues }

  // 显式构造（只带真正给出的键）：store 用 `Object.hasOwn` 判断"这次改不改"，
  // 不能靠 `undefined` 占位。清除名称用空串当哨兵（`exactOptionalPropertyTypes`
  // 下 `Partial` 的可选键不能显式写 `undefined`；`DocumentLink` 的字段是
  // readonly，`Partial` 不会去掉 readonly，所以用展开而不是赋值）。
  const patch: Partial<Omit<DocumentLink, 'id'>> = {
    ...(clearName
      ? { name: '' }
      : name === undefined
        ? {}
        : { name }),
    ...(positions === undefined ? {} : { positions }),
    ...(stiffness === undefined ? {} : { stiffness }),
  }
  if (Object.keys(patch).length === 0) {
    return {
      ok: false,
      issues: [
        issue(
          'link-patch-empty',
          'patch 没有任何可改字段（name / positions / stiffness 至少给一个）：' +
            '空更新会压一个没有内容的撤销步，也让用户以为改动生效了。',
          'patch',
        ),
      ],
    }
  }
  return { ok: true, patch }
}

/**
 * 处理一次 Link 编辑（create / update / remove）。
 *
 * ## 与构件 / 支座端点的差别
 *
 * Link 不用截面/材料，也不锚在构件端点上——它直接给两个坐标。所以这里没有
 * "端点复用"与"截面引用"校验，取而代之的是**坐标 + 6 个刚度**的形状校验：
 *  - `positions` 两个三维有限点；
 *  - `stiffness` 6 个有限非负数、不全 0（0 = 不连接，全 0 = 没建）。
 *
 * 两个端点落进同一结点**不拒绝**：派生会给 `link-self-connection` warning
 * （内核接受自连接，但刚度贡献为零），把它当错误会让"先建再挪"走不通。
 *
 * ## 撤销与事件
 *
 * 与其它编辑端点同构：全部走 `service.edit()`（可撤销、发
 * `struct/document-changed`、与求解互斥），成功后把文档校验结果（含派生前的
 * warning）随 `issues` 带出；失败 400 且一次列全，文档不变。
 */
export function linksRequest(service: StructEditService, payload: unknown): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const action = payload['action']
  if (action !== 'create' && action !== 'update' && action !== 'remove') {
    return fail([
      issue(
        'action-invalid',
        `action=${describeValue(action)} 不受支持；可用值：create / update / remove。`,
        'action',
      ),
    ])
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document)
  if (documentErrors.length > 0) {
    return fail([
      issue(
        'document-invalid',
        `当前文档有 ${documentErrors.length} 个 error，新建/修改连接会叠加在不自洽的模型上；` +
          '请先修好（定义页 / 文件页的问题清单），再改连接。',
        'document',
      ),
      ...documentErrors,
    ])
  }

  if (action === 'remove') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail([issue('id-invalid', `删除连接需要正整数 id，实际 ${describeValue(id)}。`, 'id')])
    }
    if ((document.links ?? []).every((candidate) => candidate.id !== id)) {
      return fail([issue('link-not-found', `连接 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
    }
    try {
      service.edit((store) => {
        store.removeLink(id)
      })
    } catch (error) {
      return fail([issue('remove-link-failed', messageOf(error), 'id')])
    }
    return { ok: true, action, id, issues: documentIssuesAfter(service), ...derivedWarningsAfter(service) }
  }

  if (action === 'update') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail([issue('id-invalid', `更新连接需要正整数 id，实际 ${describeValue(id)}。`, 'id')])
    }
    if ((document.links ?? []).every((candidate) => candidate.id !== id)) {
      return fail([issue('link-not-found', `连接 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
    }
    const parsed = parseLinkPatch(payload['patch'])
    if (!parsed.ok) return fail(parsed.issues)
    try {
      service.edit((store) => {
        store.updateLink(id, parsed.patch)
      })
    } catch (error) {
      return fail([issue('update-link-failed', messageOf(error), 'patch')])
    }
    return { ok: true, action, id, issues: documentIssuesAfter(service), ...derivedWarningsAfter(service) }
  }

  const parsed = parseLinkDefinition(payload['link'])
  if (!parsed.ok) return fail(parsed.issues)
  try {
    let createdId = 0
    service.edit((store) => {
      createdId = store.addLink(parsed.definition)
    })
    return { ok: true, action, id: createdId, issues: documentIssuesAfter(service), ...derivedWarningsAfter(service) }
  } catch (error) {
    return fail([issue('create-link-failed', messageOf(error), 'link')])
  }
}

/* ─────────────────────────── 通用编组（ADR-0035） ─────────────────────────── */

/**
 * `POST /api/struct/groups` 的请求体解析：**通用显式编组**的 CRUD + 成员关系。
 *
 * ```
 * { action:'create', group:{ name, kind?, membership?, parentId?, order?, attributes? }, memberIds? }
 * { action:'update', id, group:{ name?, kind?, parentId?, order?, attributes? } }   // 部分补丁
 * { action:'remove', id }
 * { action:'assign'|'unassign', id, memberIds:[…] }
 * ```
 *
 * ## 为什么新建默认 `membership: 'explicit'`
 *
 * 这条端点服务的是**用户显式定义的构件集合**（管理/选择/批量操作/后续分步施工
 * 按组激活，SAP2000 Groups 语义）。`resolved`（特化分组）另有一套成员派生规则，
 * 不通过这里创建；显式传 `resolved` 会被拒并指向契约（ADR-0035 D2）。
 *
 * ## 为什么成功响应带整份文档
 *
 * 成员关系只存在 `DocumentMember.groupIds`（单一真相源）。客户端保存后要重画
 * 模型树/属性面板，必须拿到**规范化之后**的成员（去重升序、空集合省略），
 * 自己按请求参数猜会与 store 分叉。
 *
 * ## 失败码
 *
 * 400 + `issues`（语法/引用问题）；锁定态由 HTTP 层在调用本函数前用 422 拒绝
 * 并给出解锁路径（与其它编辑端点的 409 不同：编组是纯管理操作，任务要求 422）。
 */
/**
 * 锁定态拒绝编组编辑的**唯一文案**（HTTP 层用 422）。
 *
 * 抽成函数而不是在 server.ts 里内联：锁定 422 + 解锁指引是任务契约的一部分，
 * 单元测试要能直接钉住"状态码用 422、文案给出解锁路径"，而不是只能靠真机验收。
 * 与其它编辑端点的 409 分开：编组是纯管理操作，请求本身完全合法，只是会话不可写。
 */
export function groupLockedError(): {
  readonly code: 'model-locked'
  readonly message: string
  readonly field: 'document'
} {
  return {
    code: 'model-locked',
    message:
      '模型已锁定：解锁后才能新建 / 修改 / 删除编组或调整成员。' +
      '请在「模型」页解锁（有结果时会先确认删除结果）；查看、选择与求解不受影响。',
    field: 'document',
  }
}

export function groupsRequest(service: StructEditService, payload: unknown): GroupEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const action = payload['action']
  if (
    action !== 'create' &&
    action !== 'update' &&
    action !== 'remove' &&
    action !== 'assign' &&
    action !== 'unassign'
  ) {
    return fail([
      issue(
        'action-invalid',
        `action=${describeValue(action)} 不受支持；可用值：create / update / remove / assign / unassign。`,
        'action',
      ),
    ])
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document)
  if (documentErrors.length > 0) {
    return fail([
      issue(
        'document-invalid',
        `当前文档有 ${documentErrors.length} 个 error，编组编辑会叠加在不自洽的模型上；` +
          '请先修好（定义页 / 文件页的问题清单），再改编组。',
        'document',
      ),
      ...documentErrors,
    ])
  }

  if (action === 'create') {
    const parsed = parseGroupCreate(payload['group'])
    if (!parsed.ok) return fail(parsed.issues)
    const memberIds = parseGroupMemberIds(payload['memberIds'], { required: false })
    if (!memberIds.ok) return fail(memberIds.issues)
    const linkIds = parseGroupLinkIds(payload['linkIds'], document)
    if (!linkIds.ok) return fail(linkIds.issues)
    const nodeRefs = parseGroupNodeRefs(payload['nodeRefs'])
    if (!nodeRefs.ok) return fail(nodeRefs.issues)
    // v7：真实服务面（有 documentV7）且请求没有旧的 `nodeRefs` 时，节点成员按
    // joint id 写入。旧客户端仍带 nodeRefs 的请求走下面已有的 v6 路径。
    const v7Document = typeof service.documentV7 === 'function' ? service.documentV7() : undefined
    if (v7Document !== undefined && payload['nodeRefs'] === undefined) {
      const jointIds = parseGroupJointIds(payload['jointIds'], v7Document)
      if (!jointIds.ok) return fail(jointIds.issues)
      // 引用在写入前一次查完：旧 v6 路径靠 store 的"先校验后写入"保证零写入，
      // v7 路径若先 addGroupV7 再抛错，事务虽然会回滚，但读路径缓存/投影已经
      // 换过一次——失败必须"一个字节都不写"，连缓存也不动。
      const selectionIssues = groupSelectionV7Issues(
        v7Document,
        memberIds.ids,
        linkIds.ids,
      )
      if (selectionIssues.length > 0) return fail(selectionIssues)
      let createdId = 0
      try {
        service.edit((store) => {
          store.transaction(`新建编组 ${parsed.definition.name}`, (transactionStore) => {
            createdId = transactionStore.addGroupV7(
              groupV7DefinitionOf(parsed.definition, jointIds.jointIds),
            )
            applyGroupMembersV7(
              transactionStore,
              createdId,
              {
                memberIds: memberIds.ids,
                linkIds: linkIds.ids,
                jointIds: jointIds.jointIds ?? [],
              },
              true,
            )
          })
        })
      } catch (error) {
        return fail([issue('group-create-failed', messageOf(error), 'group')])
      }
      const created = currentDocumentV7(service)
      const v7Group = created.ok
        ? created.document.groups.find((candidate) => candidate.id === createdId)
        : undefined
      return groupSuccess(
        service,
        action,
        createdId,
        [
          `已新建编组「${parsed.definition.name}」` +
            (() => {
              const parts = groupReferenceParts({
                members: memberIds.ids.length,
                links: linkIds.ids.length,
                nodes: jointIds.jointIds?.length ?? 0,
              })
              return parts === '' ? '' : `，并加入 ${parts}`
            })(),
        ],
        { jointIds: v7Group?.jointIds ?? [] },
      )
    }
    let createdId = 0
    try {
      service.edit((store) => {
        if (
          memberIds.ids.length === 0 &&
          linkIds.ids.length === 0 &&
          (nodeRefs.nodeRefs === undefined || nodeRefs.nodeRefs.length === 0)
        ) {
          createdId = store.addGroup(parsed.definition)
          return
        }
        // 建组 + 加成员是**一个用户动作**（一步撤销）：分开两次 edit 会让
        // Ctrl+Z 先撤成员、再撤组，用户看到"组还在、人没了"的中间态。
        store.transaction(`新建编组 ${parsed.definition.name}`, (transactionStore) => {
          createdId = transactionStore.addGroup(parsed.definition)
          // 建组时若给了成员，三类的写入与建组是**一个用户动作**（一步撤销）。
          transactionStore.assignMembersToGroup(createdId, memberIds.ids, {
            linkIds: linkIds.ids,
            ...(nodeRefs.nodeRefs === undefined ? {} : { nodeRefs: nodeRefs.nodeRefs }),
          })
        })
      })
    } catch (error) {
      return fail([issue('group-create-failed', messageOf(error), 'group')])
    }
    return groupSuccess(service, action, createdId, [
      `已新建编组「${parsed.definition.name}」` +
        (() => {
          const parts = groupReferenceParts({
            members: memberIds.ids.length,
            links: linkIds.ids.length,
            nodes: nodeRefs.nodeRefs?.length ?? 0,
          })
          return parts === '' ? '' : `，并加入 ${parts}`
        })(),
    ])
  }

  const id = payload['id']
  if (!isEntityId(id)) {
    return fail([
      issue('id-invalid', `${groupActionLabel(action)}需要正整数编组 id，实际 ${describeValue(id)}。`, 'id'),
    ])
  }
  const group = document.groups.find((candidate) => candidate.id === id)
  if (group === undefined) {
    return fail([issue('group-not-found', `编组 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
  }

  if (action === 'remove') {
    // 反向引用保护：施工阶段按组激活 / 拆除（`activateGroups` /
    // `deactivateGroups`）引用着这个组时**拒绝删除**。store.removeGroup 只
    // 清理构件 / 连接上的 groupIds 与组自带的 nodeRefs，它不知道阶段引用；
    // 直接删会让阶段留下悬空 id（校验报 stage-group-missing），用户下次打开
    // 只看到"阶段坏了"却不知道是谁删的组。不级联改阶段：那是两处语义一起变，
    // 应该由用户看清每一步。
    const stageReferences = groupStageReferences(document, id)
    if (stageReferences.length > 0) {
      const details = stageReferences
        .slice(0, 8)
        .map(
          (reference) =>
            `工况 ${JSON.stringify(reference.caseName)} 的阶段 ` +
            `${JSON.stringify(reference.stageName)} 通过 ${reference.field}`,
        )
        .join('；')
      return fail([
        issue(
          'group-in-use-by-stage',
          `编组 ${group.name}（id ${id}）仍被 ${stageReferences.length} 处施工阶段引用：${details}` +
            `${stageReferences.length > 8 ? ' 等' : ''}。` +
            '删除会让这些阶段引用悬空（stage-group-missing）。' +
            '请先用 struct.update_stage 从阶段里删掉该组，或改用构件 id（activates / deactivates），再删组。',
          'id',
        ),
      ])
    }
    try {
      service.edit((store) => {
        store.removeGroup(id)
      })
    } catch (error) {
      return fail([issue('group-remove-failed', messageOf(error), 'id')])
    }
    return groupSuccess(service, action, id, [
      '已删除编组；成员构件全部保留，只解除与该组的关联（可用撤销恢复）',
    ])
  }

  if (action === 'update') {
    const parsed = parseGroupUpdate(payload['group'], group)
    if (!parsed.ok) return fail(parsed.issues)
    const v7Document = typeof service.documentV7 === 'function' ? service.documentV7() : undefined
    const v7Group = v7Document?.groups.find((candidate) => candidate.id === id)
    // v7 路径：改名 / 改属性不能顺手清掉节点成员（v6 `updateGroup` 是整体替换，
    // 投影回来的 nodeRefs 遇同坐标拆分结点还会丢身份）。请求显式给 nodeRefs 时
    // 仍走旧路径——旧客户端按坐标改节点成员，语义要保留到 Phase 8 删除。
    if (v7Document !== undefined && v7Group !== undefined && payload['nodeRefs'] === undefined) {
      const jointIds = parseGroupJointIds(payload['jointIds'], v7Document)
      if (!jointIds.ok) return fail(jointIds.issues)
      // 请求省略 jointIds = 不改节点成员，沿用当前集合（不是清空）。
      const nextJointIds = jointIds.jointIds ?? v7Group.jointIds
      try {
        service.edit((store) => {
          store.updateGroupV7(id, groupV7DefinitionOf(parsed.definition, nextJointIds))
        })
      } catch (error) {
        return fail([issue('group-update-failed', messageOf(error), 'group')])
      }
      return groupSuccess(service, action, id, [], { jointIds: nextJointIds ?? [] })
    }
    try {
      service.edit((store) => {
        store.updateGroup(id, parsed.definition)
      })
    } catch (error) {
      return fail([issue('group-update-failed', messageOf(error), 'group')])
    }
    return groupSuccess(service, action, id, [])
  }

  // assign / unassign：三类成员（构件 / 连接 / 节点引用，P7.4）
  //
  // 至少给一类：全空时不该占一个撤销步。三类一起给时由 store 的同一命令写入
  // （一步撤销），响应回分类计数，客户端不自己猜。
  const memberIds = parseGroupMemberIds(payload['memberIds'], { required: false })
  if (!memberIds.ok) return fail(memberIds.issues)
  const linkIds = parseGroupLinkIds(payload['linkIds'], document)
  if (!linkIds.ok) return fail(linkIds.issues)
  const nodeRefs = parseGroupNodeRefs(payload['nodeRefs'])
  if (!nodeRefs.ok) return fail(nodeRefs.issues)
  const refs = nodeRefs.nodeRefs
  const v7Document = typeof service.documentV7 === 'function' ? service.documentV7() : undefined
  // 新客户端用 `jointIds` 提交节点成员（joint 是持久身份）。给了 jointIds 就走
  // v7 写入：节点成员改 `group.jointIds`，构件 / 连接改对象侧 `groupIds`。
  if (v7Document !== undefined && payload['jointIds'] !== undefined) {
    const jointIds = parseGroupJointIds(payload['jointIds'], v7Document)
    if (!jointIds.ok) return fail(jointIds.issues)
    const wanted = jointIds.jointIds ?? []
    if (memberIds.ids.length === 0 && linkIds.ids.length === 0 && wanted.length === 0) {
      return fail([emptyGroupMembersIssue('memberIds / linkIds / jointIds')])
    }
    const selectionIssues = groupSelectionV7Issues(v7Document, memberIds.ids, linkIds.ids)
    if (selectionIssues.length > 0) return fail(selectionIssues)
    try {
      service.edit((store) => {
        store.transaction(
          action === 'assign'
            ? `把成员加入编组 ${String(group.name)}`
            : `从编组 ${String(group.name)} 移除成员`,
          (transactionStore) => {
            applyGroupMembersV7(
              transactionStore,
              id,
              { memberIds: memberIds.ids, linkIds: linkIds.ids, jointIds: wanted },
              action === 'assign',
            )
          },
        )
      })
    } catch (error) {
      return fail([
        issue(
          action === 'assign' ? 'group-assign-failed' : 'group-unassign-failed',
          messageOf(error),
          'memberIds',
        ),
      ])
    }
    const after = currentDocumentV7(service)
    const afterGroup = after.ok ? after.document.groups.find((candidate) => candidate.id === id) : undefined
    const counts = {
      members: memberIds.ids.length,
      links: linkIds.ids.length,
      nodes: wanted.length,
    }
    return groupSuccess(
      service,
      action,
      id,
      [
        action === 'assign'
          ? `已把 ${groupReferenceParts(counts)} 加入编组「${String(group.name)}」`
          : `已从编组「${String(group.name)}」移除 ${groupReferenceParts(counts)}（对象本身保留）`,
      ],
      { jointIds: afterGroup?.jointIds ?? [] },
    )
  }
  if (
    memberIds.ids.length === 0 &&
    linkIds.ids.length === 0 &&
    (refs === undefined || refs.length === 0)
  ) {
    return fail([
      issue(
        'group-member-ids-empty',
        'memberIds / linkIds / nodeRefs 都是空的：没有要加入 / 移除的对象，' +
          '不该占用一个撤销步。要清空组的构件成员请用「设为当前选中」重建。',
        'memberIds',
      ),
    ])
  }
  // 显式给空数组与"省略"等价（不写字段），不占用撤销步；上面已拦"三类全空"。

  try {
    service.edit((store) => {
      const extra = {
        linkIds: linkIds.ids,
        ...(refs === undefined ? {} : { nodeRefs: refs }),
      }
      if (action === 'assign') store.assignMembersToGroup(id, memberIds.ids, extra)
      else store.removeMembersFromGroup(id, memberIds.ids, extra)
    })
  } catch (error) {
    return fail([
      issue(
        action === 'assign' ? 'group-assign-failed' : 'group-unassign-failed',
        messageOf(error),
        'memberIds',
      ),
    ])
  }
  const counts = {
    members: memberIds.ids.length,
    links: linkIds.ids.length,
    nodes: refs?.length ?? 0,
  }
  return groupSuccess(service, action, id, [
    action === 'assign'
      ? `已把 ${groupReferenceParts(counts)} 加入编组「${String(group.name)}」`
      : `已从编组「${String(group.name)}」移除 ${groupReferenceParts(counts)}（对象本身保留）`,
  ])
}

/**
 * 施工阶段对某个显式编组的引用（删组前的反向引用检查）。
 *
 * 与校验器 `stage-group-missing` 同一份口径（按 `activateGroups` /
 * `deactivateGroups` 里的 id），但这里是**删除入口的守卫**：校验器只回答
 * "文档现在坏了"，守卫要回答"这一步会弄坏哪里"。畸形阶段按"读不到引用"
 * 处理、继续扫下一条——删组不该被一份坏文档卡成 TypeError。
 */
function groupStageReferences(
  document: ProjectDocument,
  groupId: number,
): readonly {
  readonly caseName: string
  readonly stageName: string
  readonly field: 'activateGroups' | 'deactivateGroups'
}[] {
  const references: {
    caseName: string
    stageName: string
    field: 'activateGroups' | 'deactivateGroups'
  }[] = []
  const loadCases: readonly ProjectDocument['loadCases'][number][] = Array.isArray(document.loadCases)
    ? document.loadCases
    : []
  for (const loadCase of loadCases) {
    if (loadCase.type !== 'staged-construction') continue
    const spec: unknown = loadCase.spec
    const rawStages: unknown = isRecord(spec) ? spec['stages'] : undefined
    if (!Array.isArray(rawStages)) continue
    for (const [index, rawStage] of rawStages.entries()) {
      if (!isRecord(rawStage)) continue
      const stageName =
        typeof rawStage['name'] === 'string' && rawStage['name'].trim() !== ''
          ? rawStage['name']
          : `第 ${index + 1} 个阶段`
      for (const field of ['activateGroups', 'deactivateGroups'] as const) {
        const ids: unknown = rawStage[field]
        if (Array.isArray(ids) && ids.includes(groupId)) {
          references.push({ caseName: loadCase.name, stageName, field })
        }
      }
    }
  }
  return references
}

/** 三类成员全空的可操作拒绝（旧 / 新请求共用同一句文案）。 */
function emptyGroupMembersIssue(fields: string): StructEditIssue {
  return issue(
    'group-member-ids-empty',
    `${fields} 都是空的：没有要加入 / 移除的对象，` +
      '不该占用一个撤销步。要清空组的构件成员请用「设为当前选中」重建。',
    'memberIds',
  )
}

/** 编组动作的中文名（错误文案用）。 */
function groupActionLabel(action: GroupEditAction): string {
  switch (action) {
    case 'assign':
      return '加入编组成员'
    case 'unassign':
      return '移除编组成员'
    case 'update':
      return '修改编组'
    case 'remove':
      return '删除编组'
    default:
      return '新建编组'
  }
}

/** 成功响应：issues + 最新文档 + 成员数（读回失败如实说明，不假装 0 成员）。 */
function groupSuccess(
  service: StructEditService,
  action: GroupEditAction,
  id: number,
  notes: readonly string[],
  v7?: { readonly jointIds?: readonly number[] },
): GroupEditResult {
  let snapshot: ProjectDocument | undefined
  let documentError: string | undefined
  try {
    snapshot = service.document()
  } catch (error) {
    documentError = messageOf(error)
  }
  const memberCount =
    snapshot === undefined
      ? 0
      : snapshot.members.filter((member) =>
          Array.isArray(member.groupIds) ? member.groupIds.includes(id) : false,
        ).length
  const linkCount =
    snapshot === undefined
      ? 0
      : (snapshot.links ?? []).filter((link) =>
          Array.isArray(link.groupIds) ? link.groupIds.includes(id) : false,
        ).length
  const nodeCount =
    v7 !== undefined
      ? (v7.jointIds ?? []).length
      : snapshot === undefined
        ? 0
        : (snapshot.groups.find((group) => group.id === id)?.nodeRefs ?? []).length
  return {
    ok: true,
    action,
    id,
    issues: documentIssuesAfter(service),
    memberCount,
    linkCount,
    nodeCount,
    counts: { members: memberCount, links: linkCount, nodes: nodeCount },
    ...(v7 === undefined || v7.jointIds === undefined ? {} : { jointIds: v7.jointIds }),
    ...(snapshot === undefined ? {} : { document: snapshot }),
    ...(documentError === undefined ? {} : { documentError }),
    ...(notes.length === 0 ? {} : { notes }),
  }
}

/* ── v7 编组成员（joint id） ─────────────────────────────────────────
 *
 * v6 的节点成员是**坐标**（`Group.nodeRefs`），量化后存盘、几何一改就可能悬空；
 * v7 的 joint 是持久身份，节点成员直接存 `jointIds`。三条编组写路径
 * （create / update / assign·unassign）在真实服务面（有 `documentV7`）上走 v7：
 *
 *  - 建组：`store.addGroupV7`（+ 同一事务里写构件 / 连接 / 节点成员）；
 *  - 改组：`store.updateGroupV7`，**保留**已有 `jointIds`（改名不能顺手清成员）；
 *  - 加 / 移除成员：`updateGroupV7` 改节点集合 + `updateMemberV7` 改构件侧
 *    `groupIds`，同一个 `transaction` 里提交 = 一步撤销。
 *
 * 没有 `documentV7` 的旧宿主（测试替身 / 旧插件）仍走既有 v6 实现，本阶段
 * 不删除旧入口；新客户端只发 `jointIds`，不再按坐标提交节点成员。
 * ─────────────────────────────────────────────────────────────────── */

/** 解析请求体里的 `jointIds`（可省略；给了就必须是正整数节点编号数组）。 */
function parseGroupJointIds(
  raw: unknown,
  document: ProjectDocumentV7,
  field = 'jointIds',
):
  | { readonly ok: true; readonly jointIds: readonly number[] | undefined }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (raw === undefined) return { ok: true, jointIds: undefined }
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'group-joint-ids-invalid',
          `${field} 必须是节点 id 数组（实际 ${describeValue(raw)}）；` +
            'v7 的节点成员按 joint id 引用，不再按坐标（nodeRefs）。',
          field,
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const ids: number[] = []
  const jointById = new Map(document.joints.map((joint) => [joint.id, joint] as const))
  for (const [index, candidate] of raw.entries()) {
    if (!isEntityId(candidate)) {
      issues.push(
        issue(
          'group-joint-id-invalid',
          `${field}[${index}]=${describeValue(candidate)} 不是正整数节点编号；` +
            '请使用文档里已有的 joint id（GET /api/struct/joints 可查）。',
          `${field}[${index}]`,
        ),
      )
      continue
    }
    if (!jointById.has(candidate)) {
      issues.push(
        issue(
          'joint-not-found',
          `${field}[${index}] 引用的节点 ${candidate} 不在当前文档中，可能已被删除；` +
            '请先建点（POST /api/struct/joints），或从 jointIds 里删掉它。',
          `${field}[${index}]`,
        ),
      )
      continue
    }
    ids.push(candidate)
  }
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, jointIds: [...new Set(ids)].sort((left, right) => left - right) }
}

/** v6 编组定义 → v7 定义（节点成员使用调用方给的 joint id）。 */
function groupV7DefinitionOf(
  definition: Omit<Group, 'id'>,
  jointIds: readonly number[] | undefined,
): Omit<GroupV7, 'id'> {
  return {
    kind: definition.kind,
    name: definition.name,
    ...(definition.parentId === undefined ? {} : { parentId: definition.parentId }),
    ...(definition.order === undefined ? {} : { order: definition.order }),
    ...(definition.membership === undefined ? {} : { membership: definition.membership }),
    ...(jointIds === undefined || jointIds.length === 0 ? {} : { jointIds }),
    attributes: definition.attributes,
  }
}

/** v7 编组成员引用预检：构件 / 连接必须存在且种类对，失败时零写入。 */
function groupSelectionV7Issues(
  document: ProjectDocumentV7,
  memberIds: readonly number[],
  linkIds: readonly number[],
): readonly StructEditIssue[] {
  const issues: StructEditIssue[] = []
  const byId = new Map(document.members.map((member) => [member.id, member] as const))
  for (const id of memberIds) {
    const member = byId.get(id)
    if (member === undefined) {
      issues.push(
        issue(
          'group-member-id-invalid',
          `memberIds 里的构件 #${id} 不存在：请刷新模型树，或改用当前文档里的构件 id。`,
          'memberIds',
        ),
      )
    } else if (member.kind === 'link') {
      issues.push(
        issue(
          'group-member-id-invalid',
          `memberIds 里的 #${id} 是连接（Link）：连接成员请放在 linkIds 里，` +
            '两类的成员关系写入路径不同（构件改 groupIds、连接按 id 校验）。',
          'memberIds',
        ),
      )
    }
  }
  for (const id of linkIds) {
    const member = byId.get(id)
    if (member === undefined) {
      issues.push(
        issue(
          'group-link-id-invalid',
          `linkIds 里的连接 #${id} 不存在：请刷新模型树，或改用当前文档里的连接 id。`,
          'linkIds',
        ),
      )
    } else if (member.kind !== 'link') {
      issues.push(
        issue(
          'group-link-id-invalid',
          `linkIds 里的 #${id} 是 ${member.kind} 构件，不是连接：构件请放在 memberIds 里。`,
          'linkIds',
        ),
      )
    }
  }
  return issues
}

/** 合并 groupIds（去重升序）；present=false 时移除。 */
function withGroupIdInList(
  current: readonly number[] | undefined,
  groupId: number,
  present: boolean,
): readonly number[] {
  const ids = new Set(Array.isArray(current) ? current.filter((id) => Number.isInteger(id)) : [])
  if (present) ids.add(groupId)
  else ids.delete(groupId)
  return [...ids].sort((left, right) => left - right)
}

/**
 * 在一个事务里写编组成员的 v7 版本（构件 / 连接改对象侧 groupIds，节点改组侧
 * jointIds）。调用方负责 `store.transaction(..., tx => …)` 包一层，保证
 * 三类成员与建组 / 改名一起只占一步撤销。
 */
function applyGroupMembersV7(
  tx: StructModelStore,
  groupId: number,
  selection: {
    readonly memberIds: readonly number[]
    readonly linkIds: readonly number[]
    readonly jointIds: readonly number[]
  },
  present: boolean,
): void {
  const group = tx.getGroupV7(groupId)
  if (group === undefined) throw new Error(`未知分组: ${groupId}`)
  if ((group.membership ?? 'resolved') !== 'explicit') {
    throw new Error(
      `编组 ${group.name}（id ${groupId}）不是 explicit 通用编组；` +
        '节点成员只允许挂在显式编组上，请新建一个 explicit 组再迁成员。',
    )
  }
  const currentJoints = Array.isArray(group.jointIds) ? group.jointIds : []
  const wantedJoints = new Set(selection.jointIds)
  const nextJoints = present
    ? [...new Set([...currentJoints, ...selection.jointIds])].sort((left, right) => left - right)
    : currentJoints.filter((jointId) => !wantedJoints.has(jointId))
  const jointsChanged =
    nextJoints.length !== currentJoints.length ||
    nextJoints.some((jointId, index) => jointId !== currentJoints[index])
  if (jointsChanged) {
    tx.updateGroupV7(groupId, groupV7DefinitionOf(group, nextJoints))
  }
  for (const [ids, label] of [
    [selection.memberIds, '构件'],
    [selection.linkIds, '连接'],
  ] as const) {
    for (const memberId of ids) {
      const member = tx.memberV7(memberId)
      if (member === undefined) {
        throw new Error(
          `编组 ${groupId} 要${present ? '加入' : '移除'}的${label} #${memberId} 不存在：` +
            '请刷新模型树，或改用当前文档里的构件 / 连接 id。',
        )
      }
      const nextGroupIds = withGroupIdInList(member.groupIds, groupId, present)
      // `null` = 删除该可选字段（空集合不写），与 v6 成员关系的规范化一致。
      tx.updateMemberV7(
        memberId,
        { groupIds: nextGroupIds.length === 0 ? null : nextGroupIds },
        'patch',
      )
    }
  }
}

/** 新建编组：默认 `membership: 'explicit'`、`kind: 'group'`（自由标签）。 */
function parseGroupCreate(
  raw: unknown,
):
  | { readonly ok: true; readonly definition: Omit<Group, 'id'> }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'group-body-invalid',
          `新建编组需要 group 对象（{ name, kind?, membership?, parentId?, order?, attributes? }），` +
            `实际 ${describeValue(raw)}。`,
          'group',
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const name = raw['name']
  if (typeof name !== 'string' || name.trim() === '') {
    issues.push(
      issue('group-name-invalid', `编组名必须是非空字符串，实际 ${describeValue(name)}。`, 'group.name'),
    )
  }
  const rawKind = raw['kind']
  if (rawKind !== undefined && (typeof rawKind !== 'string' || rawKind.trim() === '')) {
    issues.push(
      issue(
        'group-kind-invalid',
        `groupId.kind 必须是非空字符串（通用编组的 kind 只是自由标签），实际 ${describeValue(rawKind)}。`,
        'group.kind',
      ),
    )
  }
  const rawMembership = raw['membership']
  let membership: GroupMembership = 'explicit'
  if (rawMembership !== undefined) {
    if (!isGroupMembership(rawMembership)) {
      issues.push(
        issue(
          'group-membership-invalid',
          `group.membership=${describeValue(rawMembership)} 非法：只接受 explicit / resolved；省略 = explicit。`,
          'group.membership',
        ),
      )
    } else if (rawMembership === 'resolved') {
      issues.push(
        issue(
          'group-membership-not-explicit',
          '本端点只创建通用编组（membership: explicit，成员由用户显式选择）；' +
            '特化分组（resolved，成员由 GroupKindSpec.resolve() 派生）不走这里。',
          'group.membership',
        ),
      )
    } else {
      membership = rawMembership
    }
  }
  const parentId = parseOptionalGroupId(raw['parentId'], 'group.parentId', issues)
  const order = parseOptionalOrder(raw['order'], issues)
  const attributes = parseGroupAttributes(raw['attributes'], issues)
  checkGroupColor(attributes, true, issues)
  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    definition: {
      kind: typeof rawKind === 'string' ? rawKind : 'group',
      name: (name as string).trim(),
      membership,
      ...(parentId === undefined ? {} : { parentId }),
      ...(order === undefined ? {} : { order }),
      attributes,
    },
  }
}

/**
 * 修改编组：**部分补丁**（只改给出的键）。
 *
 * 为什么不允许在 update 里改 `membership`：`explicit ↔ resolved` 会改变"成员
 * 存在哪里"，不是字段改写而是语义切换；静默切换会把成员关系留成悬空引用
 * （store 的 updateGroup 也会拒绝）或让特化分组多出一批不该有的显式成员。
 * 要换语义就新建一个组再迁移成员，用户能看清每一步。
 */
function parseGroupUpdate(
  raw: unknown,
  previous: Group,
):
  | { readonly ok: true; readonly definition: Omit<Group, 'id'> }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'group-body-invalid',
          `修改编组需要 group 对象（可只给要改的键：name / kind / parentId / order / attributes），` +
            `实际 ${describeValue(raw)}。`,
          'group',
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const has = (key: string): boolean => Object.hasOwn(raw, key)
  const name = has('name') ? raw['name'] : previous.name
  if (typeof name !== 'string' || name.trim() === '') {
    issues.push(
      issue('group-name-invalid', `编组名必须是非空字符串，实际 ${describeValue(name)}。`, 'group.name'),
    )
  }
  const kind = has('kind') ? raw['kind'] : previous.kind
  if (typeof kind !== 'string' || kind.trim() === '') {
    issues.push(
      issue(
        'group-kind-invalid',
        `group.kind 必须是非空字符串（通用编组的 kind 只是自由标签），实际 ${describeValue(kind)}。`,
        'group.kind',
      ),
    )
  }
  if (has('membership')) {
    const requested = raw['membership']
    if (
      !isGroupMembership(requested) ||
      requested !== groupMembershipOf(previous)
    ) {
      issues.push(
        issue(
          'group-membership-immutable',
          `不能在修改编组时改 membership（当前 ${groupMembershipOf(previous)}，请求 ${describeValue(requested)}）：` +
            '显式成员与特化派生是两套语义。请新建一个目标语义的编组并迁移成员。',
          'group.membership',
        ),
      )
    }
  }
  const parentId = has('parentId')
    ? parseOptionalGroupId(raw['parentId'], 'group.parentId', issues)
    : previous.parentId
  const order = has('order') ? parseOptionalOrder(raw['order'], issues) : previous.order
  let nodeRefs: readonly Point3[] | undefined = previous.nodeRefs
  if (has('nodeRefs')) {
    const parsed = parseGroupNodeRefs(raw['nodeRefs'])
    if (parsed.ok) nodeRefs = parsed.nodeRefs
    else issues.push(...parsed.issues)
  }
  const attributes = has('attributes')
    ? parseGroupAttributes(raw['attributes'], issues)
    : previous.attributes
  // resolved 组不参与按组着色（`attributes` 的字段语义由特化 schema 管辖），
  // 所以只在显式编组上要求 `color` 合法。
  checkGroupColor(attributes, groupMembershipOf(previous) === 'explicit', issues)
  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    definition: {
      kind: kind as string,
      name: (name as string).trim(),
      ...(previous.membership === undefined ? {} : { membership: previous.membership }),
      ...(parentId === undefined ? {} : { parentId }),
      ...(order === undefined ? {} : { order }),
      ...(nodeRefs === undefined ? {} : { nodeRefs }),
      attributes,
    },
  }
}

/**
 * 编组的**节点引用**（P7.4）：按坐标引用派生结点。
 *
 * 服务端与 store 同一口径：每项必须是 3 个有限数；写入前经 `normalizeNodeRefs`
 * 量化、去重、按 (x,y,z) 排序（保证同一输入逐位相同）。重复输入按集合归一
 * （与构件 id 的去重一致），不报错；**坏坐标**逐条报 `group-node-refs-invalid`。
 *
 * 悬空引用**不在写入口拒绝**：几何改动后引用变悬空只报文档 warning
 * （`group-node-ref-dangling`），否则用户会卡在"删不掉也改不了"的循环里。
 */
function parseGroupNodeRefs(
  raw: unknown,
):
  | { readonly ok: true; readonly nodeRefs: readonly Point3[] | undefined }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (raw === undefined) return { ok: true, nodeRefs: undefined }
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'group-node-refs-invalid',
          `group.nodeRefs 必须是坐标数组（每个 [x, y, z]，米），实际 ${describeValue(raw)}。`,
          'group.nodeRefs',
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const points: Point3[] = []
  for (const [index, entry] of raw.entries()) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 3 ||
      entry.some((value) => typeof value !== 'number' || !Number.isFinite(value))
    ) {
      issues.push(
        issue(
          'group-node-refs-invalid',
          `group.nodeRefs[${index}]=${describeValue(entry)} 不是 3 个有限数（米）；` +
            '节点按坐标引用，坐标必须能落到一个真实位置（坐标可以为 0，负坐标也合法）。',
          `group.nodeRefs[${index}]`,
        ),
      )
      continue
    }
    points.push([entry[0], entry[1], entry[2]])
  }
  if (issues.length > 0) return { ok: false, issues }
  // normalizeNodeRefs 在形状检查之后不会再抛（全项已是 3 个有限数）；空数组
  // 归一成 `undefined` = 不写字段（与构件 groupIds 的空集合口径一致）。
  const normalized = normalizeNodeRefs(points)
  return { ok: true, nodeRefs: normalized.length === 0 ? undefined : normalized }
}

/**
 * 编组的**连接成员 id**（P7.4）：正整数、去重、升序、必须存在。
 *
 * 与构件 id 同一套校验（区别只在"存在性"查 `links`）；空 / 省略 = 没有连接成员。
 * 连接被删除后组上的引用会随对象消失（成员只存连接一侧），所以这里只需要拦
 * "请求里写了一条不存在的连接"。
 */
function parseGroupLinkIds(
  raw: unknown,
  document: ProjectDocument,
):
  | { readonly ok: true; readonly ids: readonly number[] }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (raw === undefined) return { ok: true, ids: [] }
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      issues: [
        issue('group-link-ids-invalid', `linkIds 必须是数组，实际 ${describeValue(raw)}。`, 'linkIds'),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const unique = new Set<number>()
  for (const [index, candidate] of raw.entries()) {
    if (!isEntityId(candidate)) {
      issues.push(
        issue(
          'group-link-id-invalid',
          `linkIds[${index}]=${describeValue(candidate)} 不是正整数连接 id。`,
          `linkIds[${index}]`,
        ),
      )
      continue
    }
    unique.add(candidate)
  }
  if (issues.length > 0) return { ok: false, issues }
  const ids = [...unique].sort((a, b) => a - b)
  const existing = new Set((document.links ?? []).map((link) => link.id))
  const missing = ids.filter((id) => !existing.has(id))
  if (missing.length > 0) {
    return {
      ok: false,
      issues: [
        issue(
          'group-link-missing',
          `linkIds 引用了不存在的连接：${missing.map((id) => `#${id}`).join('、')}。` +
            '连接可能已被删除，请刷新后重新选择。',
          'linkIds',
        ),
      ],
    }
  }
  return { ok: true, ids }
}

/** 三类成员计数的可读清单（`2 个构件、1 条连接`；全 0 时为空串）。 */
function groupReferenceParts(counts: {
  readonly members: number
  readonly links: number
  readonly nodes: number
}): string {
  const parts: string[] = []
  if (counts.members > 0) parts.push(`${counts.members} 个构件`)
  if (counts.links > 0) parts.push(`${counts.links} 条连接`)
  if (counts.nodes > 0) parts.push(`${counts.nodes} 个节点引用`)
  return parts.join('、')
}

/** 可选编组 id：`null` = 清除，缺省 = 不设置；给值必须是正整数。 */
function parseOptionalGroupId(
  raw: unknown,
  field: string,
  issues: StructEditIssue[],
): number | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isEntityId(raw)) {
    issues.push(
      issue('group-parent-invalid', `${field}=${describeValue(raw)} 必须是正整数编组 id（或 null 清除）。`, field),
    )
    return undefined
  }
  return raw
}

/** 可选排序值：`null` = 清除；给值必须是有限数（NaN 会让树排序不可预测）。 */
function parseOptionalOrder(raw: unknown, issues: StructEditIssue[]): number | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    issues.push(
      issue('group-order-invalid', `group.order=${describeValue(raw)} 必须是有限数值（或 null 清除）。`, 'group.order'),
    )
    return undefined
  }
  return raw
}

/** attributes 原样存（通用层不解释语义）；非对象 / 数组是坏形状。 */
function parseGroupAttributes(
  raw: unknown,
  issues: StructEditIssue[],
): Group['attributes'] {
  if (raw === undefined) return {}
  if (!isRecord(raw)) {
    issues.push(
      issue('group-attributes-invalid', `group.attributes 必须是对象，实际 ${describeValue(raw)}。`, 'group.attributes'),
    )
    return {}
  }
  // 安全断言：请求体来自 JSON.parse，值的类型天然是 JsonValue（不可能出现
  // undefined / 函数 / Symbol；BigInt 会在 JSON.parse 阶段就失败）。这里只需
  // 把 `unknown` 收窄到契约的 JSON 值类型，不做二次解释（通用层零语义）。
  return raw as Group['attributes']
}

/**
 * 显式编组显示颜色（`attributes.color`）的**服务端**校验。
 *
 * 与文档校验器 `group-color-invalid` 同一条契约（`isGroupColor`）：界面漏判时
 * 服务端必须拦得住，否则一个坏字符串会写进文档、之后按组着色时被静默跳过。
 * `applicable` = false（resolved 组）时不校验：`attributes` 的字段语义归特化。
 *
 * 颜色**只影响显示**，不进 `hashAnalysisModel`：编组本身不进 IR，改颜色不会让
 * 已算结果过期（详见 `docs/p7.3-staged-editor-and-group-ui.md`）。
 */
function checkGroupColor(
  attributes: Group['attributes'],
  applicable: boolean,
  issues: StructEditIssue[],
): void {
  if (!applicable) return
  if (!Object.hasOwn(attributes, 'color')) return
  const color: unknown = attributes['color']
  if (isGroupColor(color)) return
  issues.push(
    issue(
      'group-color-invalid',
      `group.attributes.color=${describeValue(color)} 非法：必须是 6 位十六进制的 ` +
        '`#rrggbb`（大小写均可，例如 `#4cc2ff`）。3 位缩写 / 8 位带 alpha / 颜色名都不接受；' +
        '删除该键 = 该组不参与按组着色。颜色只影响显示（树色块 / 视口按组着色），不影响分析与结果。',
      'group.attributes.color',
    ),
  )
}

/**
 * 编组成员 id 列表：正整数、去重（按集合归一）、升序。
 *
 * `required` = assign / unassign 必须有非空列表；新建时缺省 = 先建空组。
 * 非正整数一次列全；重复项静默归一（与 store 的集合语义一致）。
 */
function parseGroupMemberIds(
  raw: unknown,
  options: { readonly required: boolean },
):
  | { readonly ok: true; readonly ids: readonly number[] }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (raw === undefined) {
    if (!options.required) return { ok: true, ids: [] }
    return {
      ok: false,
      issues: [
        issue(
          'group-member-ids-invalid',
          '加入 / 移除编组成员需要 memberIds 数组（正整数构件 id）；' +
            '要加"当前选中"由客户端把选中的 id 列表传上来。',
          'memberIds',
        ),
      ],
    }
  }
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      issues: [
        issue('group-member-ids-invalid', `memberIds 必须是数组，实际 ${describeValue(raw)}。`, 'memberIds'),
      ],
    }
  }
  if (raw.length === 0) {
    if (!options.required) return { ok: true, ids: [] }
    return {
      ok: false,
      issues: [
        issue(
          'group-member-ids-empty',
          'memberIds 是空数组：没有要加入 / 移除的构件，不该占用一个撤销步；' +
            '要清空成员请用 setGroupMembers（客户端按"设为当前选中"重建）。',
          'memberIds',
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const unique = new Set<number>()
  for (const [index, candidate] of raw.entries()) {
    if (!isEntityId(candidate)) {
      issues.push(
        issue(
          'group-member-id-invalid',
          `memberIds[${index}]=${describeValue(candidate)} 不是正整数构件 id。`,
          `memberIds[${index}]`,
        ),
      )
      continue
    }
    unique.add(candidate)
  }
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, ids: [...unique].sort((a, b) => a - b) }
}

/* ─────────────────────── 按组批量赋值（P7.3） ─────────────────────── */

/**
 * 锁定态拒绝「按组赋值」的文案（HTTP 层用 422）。
 *
 * 与 {@link groupLockedError} 分开：批量赋值改的是**构件属性**，解锁路径与
 * 编辑构件一致；把两句合一会让"编组管理"和"批量改属性"共用一条不精确的提示。
 */
export function groupBatchAssignLockedError(): {
  readonly code: 'model-locked'
  readonly message: string
  readonly field: 'document'
} {
  return {
    code: 'model-locked',
    message:
      '模型已锁定：解锁后才能对编组批量赋值（截面 / 材料 / 端部释放 / 面行为）。' +
      '请在「模型」页解锁（有结果时会先确认删除结果）；查看、选择与求解不受影响。',
    field: 'document',
  }
}

/** 构件种类的中文名（跳过原因用；与界面 labels 同一套措辞）。 */
function batchKindLabel(kind: unknown): string {
  if (kind === 'frame') return '框架'
  if (kind === 'surface') return '面'
  if (kind === 'solid') return '体块'
  return typeof kind === 'string' && kind !== '' ? kind : '未知种类'
}

/**
 * 截面能赋给哪类构件（框架 / 面）。
 *
 * 拆成两个集合后这是**集合归属**，不再需要按 kind / params 推断：
 * `frameSections` 里的只能给框架构件，`surfaceSections` 里的只能给面构件
 * （ADR-0045）。批量赋值按这个结果过滤混合编组：落在另一类上的成员逐个
 * 报告，而不是把非法引用写进文档。
 */
function sectionUsability(category: 'frame' | 'surface'): { frame: boolean; surface: boolean } {
  return category === 'frame' ? { frame: true, surface: false } : { frame: false, surface: true }
}

/**
 * 该字段是否能作用到这种构件（返回 `undefined` = 适用）。
 *
 * 这是「按组赋值」的**适用范围单一决策点**：界面提示 / 服务端过滤 / 测试都
 * 读这一条规则，避免"界面说会改 3 根、服务端只改 2 根"这类静默偏差。
 */
function batchFieldSkipReason(
  field: GroupBatchField,
  member: DocumentMember,
  sectionTarget: { frame: boolean; surface: boolean } | undefined,
): string | undefined {
  const kind = member.kind
  switch (field) {
    case 'sectionId':
      if (isSurfaceKind(kind)) {
        return sectionTarget?.surface === true
          ? undefined
          : '面构件不能引用框架截面（frameSections）：面派生只用 params.thickness'
      }
      if (isFrameKind(kind)) {
        return sectionTarget?.frame === true
          ? undefined
          : '框架构件不能引用面截面（surfaceSections）：派生不出 A/Iu/Iv/J'
      }
      return `${batchKindLabel(kind)}不引用截面：刚度只由材料与顶点决定`
    case 'materialId':
      if (isFrameKind(kind) || isSurfaceKind(kind) || isSolidKind(kind)) return undefined
      return `${batchKindLabel(kind)}没有材料属性`
    case 'releases':
      return isFrameKind(kind)
        ? undefined
        : `${batchKindLabel(kind)}没有构件端部：端部释放只对杆系构件有语义`
    case 'surface':
      return isSurfaceKind(kind)
        ? undefined
        : `${batchKindLabel(kind)}不是面构件：面刚度行为只对面有语义`
    default:
      return '未知字段'
  }
}

/**
 * **按组批量赋值**：把同一个属性值一次性应用到显式编组的全部适用成员。
 *
 * ```
 * POST /api/struct/groups/batch-assign
 * { groupId: 12, field: 'sectionId'|'materialId'|'releases'|'surface', value: … }
 * ```
 *
 * ## 一条 store.edit = 一步撤销 + 一次派生
 *
 * 一次 `store.updateMemberPatches(...)`：撤销一次回到整批动作之前，依赖图与结果
 * 失效只处理一次。逐条 `updateMember` 会让 Ctrl+Z 一次只退一根，而且每根都会对
 * 整份文档重新派生（十万级模型一次约 2 s）——用户看到的"按组赋值"就变成了 N 次操作。
 *
 * ## 适用构件种类过滤（如实报告跳过）
 *
 * | 字段 | 适用构件 | 跳过 |
 * |---|---|---|
 * | `sectionId` | 面截面 → 面；框架截面 → 框架 | 体块不引用截面；截面用途与构件种类不符 |
 * | `materialId` | 框架 / 面 / 体块 | 未知种类 |
 * | `releases` | 框架 | 面 / 体块没有构件端部 |
 * | `surface` | 面 | 框架 / 体块没有面刚度行为 |
 *
 * 跳过的构件**逐根**写进 `skipped`（id / kind / 原因）；静默忽略会让用户以为
 * "整组都改了"。
 *
 * ## 为什么先校验整批、再写入
 *
 * `edit()` 回调里抛错时前面的写入已经进了命令栈；字段级校验必须在 `edit()`
 * 之前完成（与 `membersBatchUpdateRequest` 同一理由）。任一构件校验失败 →
 * 整批拒绝，不写、不记步。
 */
export function groupBatchAssignRequest(
  service: StructEditService,
  payload: unknown,
): GroupBatchAssignResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const groupId = payload['groupId']
  if (!isEntityId(groupId)) {
    return fail([
      issue(
        'group-id-invalid',
        `groupId 必须是正整数编组 id，实际 ${describeValue(groupId)}。`,
        'groupId',
      ),
    ])
  }
  const field = payload['field']
  if (
    field !== 'sectionId' &&
    field !== 'materialId' &&
    field !== 'releases' &&
    field !== 'surface'
  ) {
    return fail([
      issue(
        'batch-field-invalid',
        `field=${describeValue(field)} 不受支持；可用值：${GROUP_BATCH_FIELDS.join(' / ')}。`,
        'field',
      ),
    ])
  }
  if (!Object.hasOwn(payload, 'value')) {
    return fail([
      issue(
        'batch-value-missing',
        `缺少 value：批量赋值必须给出目标值（${field === 'sectionId' || field === 'materialId' ? '正整数 id' : '对象'}）。`,
        'value',
      ),
    ])
  }
  const value: unknown = payload['value']

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document)
  if (documentErrors.length > 0) {
    return fail([
      issue(
        'document-invalid',
        `当前文档有 ${documentErrors.length} 个 error，批量赋值会叠加在不自洽的模型上；` +
          '请先修好（定义页 / 文件页的问题清单），再对编组赋值。',
        'document',
      ),
      ...documentErrors,
    ])
  }

  const group = document.groups.find((candidate) => candidate.id === groupId)
  if (group === undefined) {
    return fail([
      issue('group-not-found', `编组 id ${groupId} 不在当前文档中，可能已被删除。`, 'groupId'),
    ])
  }
  if (groupMembershipOf(group) !== 'explicit') {
    return fail([
      issue(
        'group-not-explicit',
        `编组 ${groupId}（${String(group.name ?? '')}）是特化分组（membership=` +
          `${describeValue(group.membership)}，缺省 = resolved）：成员由 GroupKindSpec.resolve() ` +
          '派生，不是用户显式选择集。按组赋值只接受 membership: explicit 的通用编组——' +
          '派生成员会随几何 / 插件版本变化，按它批量改属性会把改动落到用户没选的构件上。',
        'groupId',
      ),
    ])
  }
  const groupMembers = document.members.filter(
    (member) => Array.isArray(member.groupIds) && member.groupIds.includes(groupId),
  )
  if (groupMembers.length === 0) {
    return fail([
      issue(
        'group-empty',
        `编组 ${groupId}（${String(group.name ?? '')}）没有成员，没有可赋值的构件；` +
          '请先用「加入编组」把构件放进去。',
        'groupId',
      ),
    ])
  }

  // ── 目标值本身的校验（与构件数量无关：空组 / 全部跳过时也要报） ──────
  const valueIssues: StructEditIssue[] = []
  let sectionTarget: { frame: boolean; surface: boolean } | undefined
  if (field === 'sectionId') {
    // 两类截面共享 id 空间，所以同一个数字只会在一个集合里命中。
    const frameSection = isEntityId(value)
      ? document.frameSections.find((candidate) => candidate.id === value)
      : undefined
    const surfaceSection =
      frameSection === undefined && isEntityId(value)
        ? document.surfaceSections.find((candidate) => candidate.id === value)
        : undefined
    const section = frameSection ?? surfaceSection
    if (!isEntityId(value) || section === undefined) {
      const available = [
        ...document.frameSections.map((item) => `#${item.id} ${item.name}（框架）`),
        ...document.surfaceSections.map((item) => `#${item.id} ${item.name}（面）`),
      ]
      valueIssues.push(
        issue(
          'batch-value-invalid',
          `截面 id=${describeValue(value)} 不是当前文档里的截面；` +
            `可用截面：${available.join('、') || '（没有）'}。`,
          'value',
        ),
      )
    } else {
      sectionTarget = sectionUsability(frameSection === undefined ? 'surface' : 'frame')
    }
  } else if (field === 'materialId') {
    const material = isEntityId(value)
      ? document.materials.find((candidate) => candidate.id === value)
      : undefined
    if (!isEntityId(value) || material === undefined) {
      valueIssues.push(
        issue(
          'batch-value-invalid',
          `材料 id=${describeValue(value)} 不是当前文档里的材料；` +
            `可用材料：${document.materials.map((item) => `#${item.id} ${item.name}`).join('、') || '（没有）'}。`,
          'value',
        ),
      )
    }
  } else if (field === 'surface') {
    if (!isRecord(value) || !isSurfaceBehavior(value['behavior'])) {
      valueIssues.push(
        issue(
          'batch-value-invalid',
          `面的目标值必须是 { behavior: 'shell' | 'plate' | 'membrane' | 'none' }，实际 ` +
            `${describeValue(value)}。`,
          'value',
        ),
      )
    }
  } else {
    // releases：先校验形状，避免"组里没有杆件 → 坏值也被当成成功"。
    if (!isRecord(value)) {
      valueIssues.push(
        issue(
          'batch-value-invalid',
          '端部释放的目标值必须是对象 { i?: dof[], j?: dof[] }（空对象 = 清除两端释放），' +
            `实际 ${describeValue(value)}。`,
          'value',
        ),
      )
    } else {
      const unknownKeys = Object.keys(value).filter((key) => key !== 'i' && key !== 'j')
      if (unknownKeys.length > 0) {
        valueIssues.push(
          issue(
            'batch-value-invalid',
            `端部释放含未知端 ${unknownKeys.map((key) => JSON.stringify(key)).join('、')}：只接受 i / j。`,
            'value',
          ),
        )
      } else {
        const subject = { codePrefix: 'member-release', subject: '编组批量赋值' } as const
        const parsedEnds: Record<'i' | 'j', readonly ReleaseDof[]> = { i: [], j: [] }
        for (const end of MEMBER_ENDS) {
          const parsed = parseReleaseEnd(value[end], end, subject)
          for (const releaseIssue of parsed.issues) {
            valueIssues.push(issue(releaseIssue.code, releaseIssue.message, 'value'))
          }
          parsedEnds[end] = parsed.dofs
        }
        for (const mechanism of releaseMechanismIssues(parsedEnds.i, parsedEnds.j, subject)) {
          valueIssues.push(issue(mechanism.code, mechanism.message, 'value'))
        }
      }
    }
  }
  if (valueIssues.length > 0) return fail(valueIssues)

  // ── 逐构件：适用种类 + 与单构件编辑**同一套**字段校验 ──────────────
  const rawPatch: Record<string, unknown> = { [field]: value }
  const patches: { id: number; patch: MemberDefinitionPatch }[] = []
  const skipped: GroupBatchSkipped[] = []
  const issues: StructEditIssue[] = []
  for (const member of groupMembers) {
    const reason = batchFieldSkipReason(field, member, sectionTarget)
    if (reason !== undefined) {
      skipped.push({ id: member.id, kind: String(member.kind ?? '?'), target: 'member', reason })
      continue
    }
    const parsed = parseMemberUpdate(rawPatch, document, member)
    if (!parsed.ok) {
      for (const entry of parsed.issues) {
        issues.push({ ...entry, field: `member.${field}` })
      }
      continue
    }
    patches.push({ id: member.id, patch: parsed.patch })
  }
  // 连接 / 节点引用不是构件：批量赋值没有可作用的属性，逐项如实计入 skipped。
  for (const link of document.links ?? []) {
    if (!Array.isArray(link.groupIds) || !link.groupIds.includes(groupId)) continue
    skipped.push({
      id: link.id,
      kind: 'link',
      target: 'link',
      reason:
        '连接不是构件：没有截面 / 材料 / 端部释放 / 面行为可赋值；连接只参与编组与显示' +
        '（不参与施工阶段，也不进分析单元表）。',
    })
  }
  const nodeRefs = Array.isArray(group.nodeRefs) ? group.nodeRefs : []
  for (const [index, point] of nodeRefs.entries()) {
    skipped.push({
      id: index + 1,
      kind: 'node',
      target: 'node',
      point,
      reason: '节点按坐标引用、不是构件：没有可批量赋值的属性（节点只参与编组与选择高亮）。',
    })
  }

  if (issues.length > 0) return fail(issues)
  if (patches.length === 0) {
    const kinds = [...new Set(groupMembers.map((member) => batchKindLabel(member.kind)))].join('、')
    return fail([
      issue(
        'group-no-applicable-members',
        `编组 ${groupId}（${String(group.name ?? '')}）的 ${groupMembers.length} 个构件（${kinds}）` +
          `都不适用该字段（${field}）：没有写入任何构件，也没有产生撤销步。` +
          `适用规则：截面按构件种类与截面用途匹配；材料对框架 / 面 / 体块都适用；` +
          '端部释放只对框架；面行为只对面。',
        'groupId',
      ),
    ])
  }

  try {
    service.edit((store) => {
      // 一条命令 = 一步撤销 + 一次派生；补丁已逐根校验过，这里整批交给批量原语。
      // 动作名带上编组：撤销历史里显示的是用户做过的"按组赋值 屋面（12 个构件）"，
      // 而不是原语的默认文案"批量改 12 个构件"。
      store.updateMemberPatches(patches, {
        label: `按组赋值 ${String(group.name ?? `#${groupId}`)}（${patches.length} 个构件）`,
      })
    })
  } catch (error) {
    return fail([issue('group-batch-assign-failed', messageOf(error), 'groupId')])
  }

  let snapshot: ProjectDocument | undefined
  let documentError: string | undefined
  try {
    snapshot = service.document()
  } catch (error) {
    documentError = messageOf(error)
  }
  const notes = [
    `已对编组「${String(group.name ?? `#${groupId}`)}」的 ${patches.length} 个构件批量赋值` +
      (skipped.length === 0 ? '' : `，跳过 ${skipped.length} 个不适用成员对象（构件 / 连接 / 节点）`) +
      '（一次撤销可整批回退）',
  ]
  return {
    ok: true,
    action: 'batch-assign',
    groupId,
    field: field as GroupBatchField,
    updated: patches.length,
    skipped,
    issues: documentIssuesAfter(service),
    notes,
    ...(snapshot === undefined ? {} : { document: snapshot }),
    ...(documentError === undefined ? {} : { documentError }),
  }
}

/* ─────────────────────── 刚性连接（P5.2 / ADR-0040）─────────────────────── */

function formatRigidLinkPoint(point: Point3): string {
  return `(${point.map((value) => value.toFixed(3)).join(', ')})`
}

/**
 * 解析并校验一条刚性连接定义（create 的 `rigidLink`）。
 *
 * 与文档校验 / store 入口同一口径：两个三维有限点、两坐标不落进同一结点、
 * `dofs`（若给）是 1–63 的六位掩码。**端点是否落在已有构件上不在这里拦**：
 * 文档校验会给 `rigid-link-anchor-missing`，且"先建连接、后补构件"是常见的
 * 编辑顺序。
 */
function parseRigidLinkDefinition(
  raw: unknown,
): { readonly ok: true; readonly definition: Omit<DocumentRigidLink, 'id'> } | {
  readonly ok: false
  readonly issues: readonly StructEditIssue[]
} {
  const issues: StructEditIssue[] = []
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'rigid-link-invalid',
          `缺少 rigidLink 对象（实际 ${describeValue(raw)}）：请求体应形如 ` +
            '{"action":"create","rigidLink":{"positions":[[0,0,0],[1e-3,0,0]],"dofs":7}}。' +
            '刚性连接用两个坐标表达两端（文档层没有结点实体）。',
          'rigidLink',
        ),
      ],
    }
  }

  let name: string | undefined
  const rawName = raw['name']
  if (rawName !== undefined && rawName !== null) {
    if (typeof rawName !== 'string' || rawName.trim() === '') {
      issues.push(
        issue('rigid-link-name-invalid', `名称必须是非空字符串（或省略），实际 ${describeValue(rawName)}。`, 'rigidLink.name'),
      )
    } else {
      name = rawName.trim()
    }
  }

  let positions: readonly [Point3, Point3] | undefined
  const rawPositions = raw['positions']
  if (!Array.isArray(rawPositions) || rawPositions.length !== 2) {
    issues.push(
      issue(
        'rigid-link-positions-invalid',
        `刚性连接必须给出**两个**坐标 [p1, p2]（米），实际 ${describeValue(rawPositions)}。`,
        'rigidLink.positions',
      ),
    )
  } else {
    const first: unknown = rawPositions[0]
    const second: unknown = rawPositions[1]
    if (!isPoint3(first)) {
      issues.push(issue('rigid-link-point-invalid', `端点 1 坐标 ${describeValue(first)} 不是 3 个有限数（米）。`, 'rigidLink.positions[0]'))
    }
    if (!isPoint3(second)) {
      issues.push(issue('rigid-link-point-invalid', `端点 2 坐标 ${describeValue(second)} 不是 3 个有限数（米）。`, 'rigidLink.positions[1]'))
    }
    if (isPoint3(first) && isPoint3(second)) {
      if (nodeKey(first, NODE_SNAP_TOLERANCE) === nodeKey(second, NODE_SNAP_TOLERANCE)) {
        issues.push(
          issue(
            'rigid-link-self-connection',
            `两个坐标 ${formatRigidLinkPoint(first)} / ${formatRigidLinkPoint(second)} 落在同一个节点` +
              `（容差 ${NODE_SNAP_TOLERANCE} m）：自连接 u = u 恒成立，对结果没有作用。` +
              '共用节点本来就是刚接；要做错开两节点的刚接，请让间距大于容差（例如 1 mm）。',
            'rigidLink.positions',
          ),
        )
      }
      positions = [first, second]
    }
  }

  let dofs: number | undefined
  if (Object.hasOwn(raw, 'dofs') && raw['dofs'] !== undefined && raw['dofs'] !== null) {
    const list = rigidLinkDofList(raw['dofs'])
    if (list === undefined) {
      issues.push(
        issue(
          'rigid-link-dofs-invalid',
          `dofs=${describeValue(raw['dofs'])} 非法：必须是 1–63 的整数（六位掩码，bit0 = UX … bit5 = RZ，至少一位）。` +
            `可用：${defaultRigidLinkDofs(true)}（只平动）/ ${defaultRigidLinkDofs(false)}（6 自由度）。`,
          'rigidLink.dofs',
        ),
      )
    } else {
      let mask = 0
      for (const dof of list) mask |= 1 << dof
      dofs = mask
    }
  }

  if (issues.length > 0 || positions === undefined) return { ok: false, issues }
  return {
    ok: true,
    definition: {
      positions,
      ...(name === undefined ? {} : { name }),
      ...(dofs === undefined ? {} : { dofs }),
    },
  }
}

/** 解析 `updateRigidLink` 的 patch；`dofs: null` 表示回到自动。 */
function parseRigidLinkPatch(
  raw: unknown,
):
  | { readonly ok: true; readonly patch: { name?: string | null; positions?: readonly [Point3, Point3]; dofs?: number | null } }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [issue('rigid-link-patch-invalid', `缺少 patch 对象（实际 ${describeValue(raw)}）。`, 'patch')],
    }
  }
  const issues: StructEditIssue[] = []
  const allowed = new Set(['name', 'positions', 'dofs'])
  const unknownKeys = Object.keys(raw).filter((key) => !allowed.has(key))
  if (unknownKeys.length > 0) {
    issues.push(
      issue(
        'rigid-link-patch-unknown-field',
        `patch 含未知字段 ${unknownKeys.map((key) => JSON.stringify(key)).join('、')}；可改字段只有 name / positions / dofs。`,
        'patch',
      ),
    )
  }
  let name: string | null | undefined
  if (Object.hasOwn(raw, 'name')) {
    const value = raw['name']
    if (value === null || (typeof value === 'string' && value.trim() === '')) name = null
    else if (typeof value === 'string') name = value.trim()
    else {
      issues.push(issue('rigid-link-name-invalid', `name 必须是非空字符串或 null，实际 ${describeValue(value)}。`, 'patch.name'))
    }
  }
  let positions: readonly [Point3, Point3] | undefined
  if (Object.hasOwn(raw, 'positions') && raw['positions'] !== undefined) {
    const value = raw['positions']
    if (!Array.isArray(value) || value.length !== 2 || !isPoint3(value[0]) || !isPoint3(value[1])) {
      issues.push(issue('rigid-link-positions-invalid', `positions 必须是两个三维有限点，实际 ${describeValue(value)}。`, 'patch.positions'))
    } else {
      if (nodeKey(value[0], NODE_SNAP_TOLERANCE) === nodeKey(value[1], NODE_SNAP_TOLERANCE)) {
        issues.push(issue('rigid-link-self-connection', '两个坐标落在同一节点上：自连接 u = u 无作用。', 'patch.positions'))
      }
      positions = [value[0], value[1]]
    }
  }
  let dofs: number | null | undefined
  if (Object.hasOwn(raw, 'dofs')) {
    const value = raw['dofs']
    if (value === null) dofs = null
    else {
      const list = rigidLinkDofList(value)
      if (list === undefined) {
        issues.push(issue('rigid-link-dofs-invalid', `dofs=${describeValue(value)} 非法：必须是 1–63 的整数或 null（自动）。`, 'patch.dofs'))
      } else {
        let mask = 0
        for (const dof of list) mask |= 1 << dof
        dofs = mask
      }
    }
  }
  if (issues.length > 0) return { ok: false, issues }
  const patch = {
    ...(name === undefined ? {} : { name }),
    ...(positions === undefined ? {} : { positions }),
    ...(dofs === undefined ? {} : { dofs }),
  }
  if (Object.keys(patch).length === 0) {
    return {
      ok: false,
      issues: [issue('rigid-link-patch-empty', 'patch 没有任何可改字段（name / positions / dofs 至少给一个）。', 'patch')],
    }
  }
  return { ok: true, patch }
}

/**
 * 处理一次刚性连接编辑（create / update / remove）。
 *
 * 与 `linksRequest` 同一套流程：文档先自检、`service.edit()` 可撤销、成功后
 * 把文档校验结果与派生 warning 随响应带出。**模型锁**由 HTTP 层在调用前拒绝
 * （与其它编辑端点一致），本函数只处理"请求语法 / 内容"。
 */
/* ── v7 刚性连接（masterJoint / slaveJoint） ─────────────────────────
 *
 * 新入口仍然走 `POST /api/struct/rigid-links`，但 create / update 接受
 * `{ masterJoint, slaveJoint, dofs?, name? }`：两端是 joint id，不再是 v6 的
 * `positions` 坐标或 `{member,end}`。旧 `positions` 请求本阶段仍保留（Phase 8
 * 删除）；新客户端只发 joint id，显示坐标由 `document.joints` 查。
 * ─────────────────────────────────────────────────────────────────── */

/** 解析 v7 刚性连接定义；引用不存在时标 `jointMissing`（HTTP 404）。 */
function parseRigidLinkV7(
  raw: unknown,
  document: ProjectDocumentV7,
  fieldPrefix: string,
): {
  readonly ok: true
  readonly definition: Omit<DocumentRigidLinkV7, 'id'>
} | {
  readonly ok: false
  readonly issues: readonly StructEditIssue[]
  readonly jointMissing: boolean
} {
  if (!isRecord(raw)) {
    return {
      ok: false,
      jointMissing: false,
      issues: [
        issue(
          'rigid-link-invalid',
          `${fieldPrefix} 必须是对象（实际 ${describeValue(raw)}）：` +
            '请求体应形如 {"masterJoint":3,"slaveJoint":5}。',
          fieldPrefix,
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const joints = new Map(document.joints.map((joint) => [joint.id, joint] as const))
  let jointMissing = false
  const readJoint = (key: 'masterJoint' | 'slaveJoint'): number | undefined => {
    const value = raw[key]
    if (!isEntityId(value)) {
      issues.push(
        issue(
          'rigid-link-joint-invalid',
          `${fieldPrefix}.${key}=${describeValue(value)} 不是正整数节点编号；` +
            '请使用文档里已有的 joint id（GET /api/struct/joints 可查）。',
          `${fieldPrefix}.${key}`,
        ),
      )
      return undefined
    }
    if (!joints.has(value)) {
      jointMissing = true
      issues.push(
        issue(
          'joint-not-found',
          `${fieldPrefix}.${key} 引用的节点 ${value} 不在当前文档中，可能已被删除；` +
            '请先建点（POST /api/struct/joints）或改用已有节点编号。',
          `${fieldPrefix}.${key}`,
        ),
      )
      return undefined
    }
    return value
  }
  const master = readJoint('masterJoint')
  const slave = readJoint('slaveJoint')
  if (master !== undefined && slave !== undefined && master === slave) {
    issues.push(
      issue(
        'rigid-link-self',
        `masterJoint 与 slaveJoint 都是节点 ${master}：自连接 u = u 恒成立，` +
          '对结果没有任何作用。共用节点本来就是刚接，不需要再写一条刚性连接。',
        fieldPrefix,
      ),
    )
  }
  let dofs: number | undefined
  if (raw['dofs'] !== undefined && raw['dofs'] !== null) {
    const value = raw['dofs']
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value <= 0 ||
      value > 0b111111 ||
      rigidLinkDofList(value) === undefined
    ) {
      issues.push(
        issue(
          'rigid-link-dofs-invalid',
          `dofs=${describeValue(value)} 非法：必须是 1–63 的整数` +
            '（六位掩码，bit0 = uX … bit5 = θZ，至少一位、无越界位）。',
          `${fieldPrefix}.dofs`,
        ),
      )
    } else {
      dofs = value
    }
  }
  const name = raw['name']
  if (name !== undefined && name !== null && (typeof name !== 'string' || name.trim() === '')) {
    issues.push(
      issue(
        'rigid-link-name-invalid',
        `${fieldPrefix}.name=${describeValue(name)} 必须是非空字符串（或省略 / null）。`,
        `${fieldPrefix}.name`,
      ),
    )
  }
  if (issues.length > 0) return { ok: false, issues, jointMissing }
  return {
    ok: true,
    definition: {
      master: master ?? 0,
      slave: slave ?? 0,
      ...(dofs === undefined ? {} : { dofs }),
      ...(typeof name === 'string' ? { name: name.trim() } : {}),
    },
  }
}

export function rigidLinksRequest(service: StructEditService, payload: unknown): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const action = payload['action']
  if (action !== 'create' && action !== 'update' && action !== 'remove') {
    return fail([
      issue('action-invalid', `action=${describeValue(action)} 不受支持；可用值：create / update / remove。`, 'action'),
    ])
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document)
  if (documentErrors.length > 0) {
    return fail([
      issue(
        'document-invalid',
        `当前文档有 ${documentErrors.length} 个 error，新建/修改刚性连接会叠加在不自洽的模型上；` +
          '请先修好（定义页 / 文件页的问题清单），再改刚性连接。',
        'document',
      ),
      ...documentErrors,
    ])
  }

  const existing = Array.isArray(document.rigidLinks) ? document.rigidLinks : []
  const hasId = (id: number): boolean => existing.some((candidate) => candidate.id === id)

  if (action === 'remove') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail([issue('id-invalid', `删除刚性连接需要正整数 id，实际 ${describeValue(id)}。`, 'id')])
    }
    if (!hasId(id)) {
      return fail([issue('rigid-link-not-found', `刚性连接 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
    }
    try {
      service.edit((store) => store.removeRigidLink(id))
    } catch (error) {
      return fail([issue('remove-rigid-link-failed', messageOf(error), 'id')])
    }
    return { ok: true, action, id, issues: documentIssuesAfter(service), ...derivedWarningsAfter(service) }
  }

  if (action === 'update') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail([issue('id-invalid', `更新刚性连接需要正整数 id，实际 ${describeValue(id)}。`, 'id')])
    }
    if (!hasId(id)) {
      return fail([issue('rigid-link-not-found', `刚性连接 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
    }
    const rawPatch = payload['patch']
    if (isRecord(rawPatch) && (rawPatch['masterJoint'] !== undefined || rawPatch['slaveJoint'] !== undefined)) {
      const v7Document = typeof service.documentV7 === 'function' ? service.documentV7() : undefined
      if (v7Document === undefined) {
        return fail([
          issue(
            'capability-missing',
            '当前宿主没有 v7 文档出口（documentV7）：按 joint id 改刚性连接需要 v7 文档。' +
              '请升级结构工作台插件，或改用旧 positions 请求。',
            'document',
          ),
        ])
      }
      const existingV7 = (v7Document.rigidLinks ?? []).find((candidate) => candidate.id === id)
      if (existingV7 === undefined) {
        return fail([issue('rigid-link-not-found', `刚性连接 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
      }
      // 合并成整条定义再写（updateRigidLinkV7 是整体替换）。
      const merged: Record<string, unknown> = {
        masterJoint: existingV7.master,
        slaveJoint: existingV7.slave,
        ...(existingV7.dofs === undefined ? {} : { dofs: existingV7.dofs }),
        ...(existingV7.name === undefined ? {} : { name: existingV7.name }),
      }
      for (const key of ['masterJoint', 'slaveJoint', 'dofs', 'name'] as const) {
        if (!Object.hasOwn(rawPatch, key)) continue
        const value = rawPatch[key]
        if (value === null) delete merged[key]
        else merged[key] = value
      }
      const parsedV7 = parseRigidLinkV7(merged, v7Document, 'patch')
      if (!parsedV7.ok) {
        return {
          ok: false,
          issues: [...parsedV7.issues],
          ...(parsedV7.jointMissing ? { status: 404 as const } : {}),
        }
      }
      try {
        service.edit((store) => store.updateRigidLinkV7(id, parsedV7.definition))
      } catch (error) {
        return fail([issue('update-rigid-link-failed', messageOf(error), 'patch')])
      }
      return { ok: true, action, id, issues: documentIssuesAfter(service), ...derivedWarningsAfter(service) }
    }
    const parsed = parseRigidLinkPatch(payload['patch'])
    if (!parsed.ok) return fail(parsed.issues)
    try {
      service.edit((store) => store.updateRigidLink(id, parsed.patch))
    } catch (error) {
      return fail([issue('update-rigid-link-failed', messageOf(error), 'patch')])
    }
    return { ok: true, action, id, issues: documentIssuesAfter(service), ...derivedWarningsAfter(service) }
  }

  // v7 create：请求体带 masterJoint / slaveJoint（顶层或 `rigidLink` 包装）。
  const rawRigidLink = isRecord(payload['rigidLink']) ? payload['rigidLink'] : payload
  if (isRecord(rawRigidLink) && rawRigidLink['masterJoint'] !== undefined) {
    const v7Document = typeof service.documentV7 === 'function' ? service.documentV7() : undefined
    if (v7Document === undefined) {
      return fail([
        issue(
          'capability-missing',
          '当前宿主没有 v7 文档出口（documentV7）：按 joint id 建刚性连接需要 v7 文档。' +
            '请升级结构工作台插件，或改用旧 positions 请求。',
          'document',
        ),
      ])
    }
    const parsedV7 = parseRigidLinkV7(rawRigidLink, v7Document, 'rigidLink')
    if (!parsedV7.ok) {
      return {
        ok: false,
        issues: [...parsedV7.issues],
        ...(parsedV7.jointMissing ? { status: 404 as const } : {}),
      }
    }
    try {
      let createdId = 0
      service.edit((store) => {
        createdId = store.addRigidLinkV7(parsedV7.definition)
      })
      return { ok: true, action, id: createdId, issues: documentIssuesAfter(service), ...derivedWarningsAfter(service) }
    } catch (error) {
      return fail([issue('create-rigid-link-failed', messageOf(error), 'rigidLink')])
    }
  }

  const parsed = parseRigidLinkDefinition(payload['rigidLink'])
  if (!parsed.ok) return fail(parsed.issues)
  try {
    let createdId = 0
    service.edit((store) => {
      createdId = store.addRigidLink(parsed.definition)
    })
    return { ok: true, action, id: createdId, issues: documentIssuesAfter(service), ...derivedWarningsAfter(service) }
  } catch (error) {
    return fail([issue('create-rigid-link-failed', messageOf(error), 'rigidLink')])
  }
}


/* ═══════════════════════ v7 joints 编辑端点（Phase 7） ═══════════════════════
 *
 * 编辑路径从 v6 形状（`points / corners / vertices`、`{member,end}` 支座、
 * `nodeRefs` 编组）硬切到 **v7 joints**：
 *
 *   GET    /api/struct/joints            结点清单（坐标 + 引用数）
 *   POST   /api/struct/joints            批量建点 `{ coords:[[x,y,z]...], snap?:false }`
 *   PATCH  /api/struct/joints/:id        按 id 移动 `{ coords:[x,y,z] }`
 *   DELETE /api/struct/joints/:id        删除（仍有引用 → 409 + 引用清单）
 *   POST   /api/struct/joints/join       合并 `{ target, source }`
 *   POST   /api/struct/joints/:id/split  拆分（同坐标多身份）
 *
 * 这些端点直接读写 store 的 v7 文档（`addJoints` / `updateJoint` /
 * `removeJoint` / `joinJoints` / `splitJoint`），**不经过 `toV7PreservingJoints`
 * 整份换算**——10 万构件上一次编辑不再先花约 1 s 重建 joints 表。
 * ══════════════════════════════════════════════════════════════════════════ */

/** 一个 v7 节点（端点响应里的形状）。 */
export interface JointV7Info {
  readonly id: number
  readonly coords: Point3
  readonly name?: string
  /** 本次请求是否**新建**了它（`false` = 1 µm 内吸附复用了已有节点）。 */
  readonly created?: boolean
  /** 引用它的文档实体数（构件端点 / 内部连接点 / 支座 / 荷载 / 编组 / 刚性连接）。 */
  readonly references?: number
}

/** 一个 v7 构件（响应里的拓扑形状）。 */
export interface MemberV7Info {
  readonly id: number
  readonly kind: string
  readonly joints: readonly number[]
  readonly name?: string
}

/** joints 端点的编辑动作。 */
export type JointsEditAction = 'create' | 'move' | 'remove' | 'join' | 'split'

/** `POST/PATCH/DELETE/BATCH /api/struct/joints*` 的结果。 */
export type JointsEditResult =
  | {
      readonly ok: true
      readonly action: JointsEditAction
      readonly joints: readonly JointV7Info[]
      /** `move` / `remove` / `split` 的目标节点 id。 */
      readonly id?: number
      readonly issues: readonly StructEditIssue[]
    }
  | {
      readonly ok: false
      readonly issues: readonly StructEditIssue[]
      /** 建议的 HTTP 状态：404 = 节点不存在；409 = 节点仍被引用。 */
      readonly status?: 404 | 409
    }

/** `GET /api/struct/joints` 的结果。 */
export type JointsListResult =
  | { readonly ok: true; readonly joints: readonly JointV7Info[]; readonly issues: readonly StructEditIssue[] }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] }

/** 读 v7 文档（能力检查 + 可操作错误）。 */
function currentDocumentV7(
  service: StructEditService,
):
  | { readonly ok: true; readonly document: ProjectDocumentV7 }
  | { readonly ok: false; readonly result: { readonly ok: false; readonly issues: readonly StructEditIssue[] } } {
  if (typeof service.documentV7 !== 'function') {
    return {
      ok: false,
      result: fail([
        issue(
          'capability-missing',
          '当前宿主没有提供 v7 文档出口（documentV7）：joints 编辑端点需要直接读写 v7 文档，' +
            '不能退回 v6 换算（那会让每次编辑都重建整份 joints 表）。请升级结构工作台插件。',
          'document',
        ),
      ]),
    }
  }
  try {
    return { ok: true, document: service.documentV7() }
  } catch (error) {
    return {
      ok: false,
      result: fail([
        issue(
          'document-missing',
          `还没有打开项目文档，无法编辑节点：${messageOf(error)}。` +
            '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
          'document',
        ),
      ]),
    }
  }
}

/** v7 文档编辑后的校验清单（与 `documentIssuesAfter` 同一形状，不经过 v6 投影）。 */
function documentIssuesAfterV7(service: StructEditService): readonly StructEditIssue[] {
  try {
    if (typeof service.documentV7 !== 'function') {
      return [
        issue('document-readback-failed', '当前宿主没有 v7 文档出口，读不回编辑后的文档。', 'document'),
      ]
    }
    const report = validateProjectDocumentV7(service.documentV7())
    return report.issues.map((candidate: DocumentIssue) =>
      issue(
        candidate.code,
        candidate.message,
        typeof candidate.subject === 'string' ? candidate.subject : 'document',
        candidate.severity,
      ),
    )
  } catch (error) {
    return [
      issue(
        'document-readback-failed',
        `编辑已写入，但读回文档失败：${messageOf(error)}。请刷新页面确认结果。`,
        'document',
      ),
    ]
  }
}

/** 节点 → 响应形状（坐标复制成元组，避免把内部对象漏出去）。 */
function jointInfoOf(joint: Joint, extra: { readonly created?: boolean; readonly references?: number } = {}): JointV7Info {
  const coords: Point3 = [joint.coords[0], joint.coords[1], joint.coords[2]]
  return {
    id: joint.id,
    coords,
    ...(joint.name === undefined ? {} : { name: joint.name }),
    ...(extra.created === undefined ? {} : { created: extra.created }),
    ...(extra.references === undefined ? {} : { references: extra.references }),
  }
}

/** 构件 → 响应形状。 */
function memberV7Info(member: DocumentMemberV7): MemberV7Info {
  return {
    id: member.id,
    kind: member.kind,
    joints: [...member.joints],
    ...(member.name === undefined ? {} : { name: member.name }),
  }
}

/** 解析 `[jointId...]`；逐项列问题（不抛）。 */
function parseJointIds(
  raw: unknown,
  field: string,
): { readonly ok: true; readonly ids: readonly number[] } | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      issues: [
        issue(
          'joint-ids-invalid',
          `${field} 必须是非空的节点 id 数组（正整数 joint id），实际 ${describeValue(raw)}；` +
            'v7 构件只存 joints 引用，几何来自文档的 joints 表。',
          field,
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const ids: number[] = []
  for (const [index, candidate] of raw.entries()) {
    if (!isEntityId(candidate)) {
      issues.push(
        issue(
          'joint-id-invalid',
          `${field}[${index}]=${describeValue(candidate)} 不是正整数节点编号。`,
          `${field}[${index}]`,
        ),
      )
      continue
    }
    ids.push(candidate)
  }
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, ids }
}

/**
 * 一个 joint 被哪些文档实体引用（删除前的 409 清单）。
 *
 * 与 store `jointReferences` 同一口径（构件端点 / 内部连接点 / 支座 / 节点荷载 /
 * 编组 / 刚性连接），但这里只读 v7 文档、**不写、不占用撤销步**——DELETE 的
 * 拒绝要在 `edit()` 之外先算出来，才能带上完整引用清单。
 */
function jointReferencesInV7(
  document: ProjectDocumentV7,
  jointId: number,
): readonly { readonly code: string; readonly message: string; readonly field: string }[] {
  const issues: { code: string; message: string; field: string }[] = []
  for (const member of document.members) {
    for (const [index, entry] of member.joints.entries()) {
      if (entry !== jointId) continue
      issues.push({
        code: 'joint-referenced',
        message:
          `节点 ${jointId} 是构件 ${member.id} 的${index === 0 ? ' i' : index === member.joints.length - 1 ? ' j' : '中间'} 端点；` +
          '删除它会让构件引用悬空。请先改构件几何（joints）或删除该构件。',
        field: 'id',
      })
    }
    for (const [index, entry] of (member.interiorJoints ?? []).entries()) {
      if (entry !== jointId) continue
      issues.push({
        code: 'joint-referenced',
        message:
          `节点 ${jointId} 是构件 ${member.id} 的内部连接点[${index}]；` +
          '请先用 removeInteriorJoint（或断开 T 形连接）再删除节点。',
        field: 'id',
      })
    }
  }
  for (const support of document.supports) {
    if (support.joint !== jointId) continue
    issues.push({
      code: 'joint-referenced',
      message: `节点 ${jointId} 上锚有支座 ${support.id}；请先删除该支座再删除节点。`,
      field: 'id',
    })
  }
  for (const pattern of document.patterns) {
    const loads: unknown = pattern.loads
    if (!Array.isArray(loads)) continue
    for (const [loadIndex, load] of loads.entries()) {
      if (!isRecord(load)) continue
      if (load['kind'] !== 'nodal' && load['kind'] !== 'displacement') continue
      if (load['joint'] !== jointId) continue
      issues.push({
        code: 'joint-referenced',
        message:
          `节点 ${jointId} 上锚有荷载样式「${pattern.name}」的 loads[${loadIndex}]（${String(load['kind'])}）；` +
          '请先删除该荷载再删除节点。',
        field: 'id',
      })
    }
  }
  for (const group of document.groups) {
    const jointIds: unknown = group['jointIds']
    if (!Array.isArray(jointIds) || !jointIds.includes(jointId)) continue
    issues.push({
      code: 'joint-referenced',
      message: `节点 ${jointId} 是编组 ${group.id}（${group.name}）的节点成员；请先把它移出编组。`,
      field: 'id',
    })
  }
  for (const link of document.rigidLinks ?? []) {
    if (link.master !== jointId && link.slave !== jointId) continue
    issues.push({
      code: 'joint-referenced',
      message: `节点 ${jointId} 是刚性连接 ${link.id} 的 ${link.master === jointId ? 'master' : 'slave'} 端；请先删除该连接。`,
      field: 'id',
    })
  }
  return issues
}

/** `GET /api/struct/joints`：列出节点（坐标 + 引用数）。 */
export function jointsListRequest(service: StructEditService): JointsListResult {
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  const document = current.document
  const counts = new Map<number, number>()
  for (const joint of document.joints) {
    counts.set(joint.id, jointReferencesInV7(document, joint.id).length)
  }
  return {
    ok: true,
    joints: document.joints.map((joint) =>
      jointInfoOf(joint, { references: counts.get(joint.id) ?? 0 }),
    ),
    issues: [],
  }
}

/** `POST /api/struct/joints`：批量建点（吸附复用 / `snap:false` 强制新建）。 */
export function jointsCreateRequest(service: StructEditService, payload: unknown): JointsEditResult {
  if (!isRecord(payload)) {
    return { ok: false, issues: [issue('request-invalid', '请求体必须是 JSON 对象。', 'body')] }
  }
  const rawCoords = payload['coords']
  if (!Array.isArray(rawCoords) || rawCoords.length === 0) {
    return {
      ok: false,
      issues: [
        issue(
          'joint-coords-invalid',
          `coords 必须是非空的坐标数组（每项 [x,y,z]，米），实际 ${describeValue(rawCoords)}；` +
            '例如 {"coords": [[0,0,0], [6,0,0]]}。',
          'coords',
        ),
      ],
    }
  }
  const points: Point3[] = []
  const issues: StructEditIssue[] = []
  for (const [index, candidate] of rawCoords.entries()) {
    if (!isPoint3(candidate)) {
      issues.push(
        issue(
          'joint-coords-invalid',
          `coords[${index}]=${describeValue(candidate)} 不是 3 个有限数（米）；` +
            'NaN / Infinity 会让节点合并键失真。',
          `coords[${index}]`,
        ),
      )
      continue
    }
    points.push(candidate)
  }
  if (issues.length > 0) return { ok: false, issues }
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  const existing = new Set(current.document.joints.map((joint) => joint.id))
  // `snap` 只有**字面量 false** 才强制新建：脚本传 "false" / 0 之类真值时不静默
  // 造出同坐标的第二个身份（那会让"移动一个节点"只动一半引用）。
  const snap = payload['snap'] !== false
  let created: readonly Joint[] = []
  try {
    service.edit((store) => {
      created = store.addJoints(points, { snap })
    })
  } catch (error) {
    return { ok: false, issues: [issue('joint-create-failed', messageOf(error), 'coords')] }
  }
  return {
    ok: true,
    action: 'create',
    joints: created.map((joint) => jointInfoOf(joint, { created: !existing.has(joint.id) })),
    issues: documentIssuesAfterV7(service),
  }
}

/** `PATCH /api/struct/joints/:id`：按 id 移动节点。 */
export function jointMoveRequest(
  service: StructEditService,
  id: unknown,
  payload: unknown,
): JointsEditResult {
  if (!isEntityId(id)) {
    return {
      ok: false,
      issues: [issue('joint-id-invalid', `移动节点需要正整数 id，实际 ${describeValue(id)}。`, 'id')],
    }
  }
  if (!isRecord(payload)) {
    return { ok: false, issues: [issue('request-invalid', '请求体必须是 JSON 对象。', 'body')] }
  }
  const coords = payload['coords']
  if (!isPoint3(coords)) {
    return {
      ok: false,
      issues: [
        issue(
          'joint-coords-invalid',
          `coords=${describeValue(coords)} 不是 3 个有限数（米）；` +
            '例如 {"coords": [6, 0, 3]}（全局坐标）。',
          'coords',
        ),
      ],
    }
  }
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  const joint = current.document.joints.find((candidate) => candidate.id === id)
  if (joint === undefined) {
    return {
      ok: false,
      status: 404,
      issues: [
        issue(
          'joint-not-found',
          `节点 ${id} 不在当前文档中，可能已被删除；请先 GET /api/struct/joints 查现有节点。`,
          'id',
        ),
      ],
    }
  }
  try {
    service.edit((store) => {
      store.updateJoint(id, coords)
    })
  } catch (error) {
    return { ok: false, issues: [issue('joint-move-failed', messageOf(error), 'coords')] }
  }
  return {
    ok: true,
    action: 'move',
    id,
    joints: [jointInfoOf(joint, {})].map((info) => ({
      ...info,
      coords: [coords[0], coords[1], coords[2]] as Point3,
    })),
    issues: documentIssuesAfterV7(service),
  }
}

/** `DELETE /api/struct/joints/:id`：删除节点（有引用 → 409 + 引用清单）。 */
export function jointRemoveRequest(service: StructEditService, id: unknown): JointsEditResult {
  if (!isEntityId(id)) {
    return {
      ok: false,
      issues: [issue('joint-id-invalid', `删除节点需要正整数 id，实际 ${describeValue(id)}。`, 'id')],
    }
  }
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  const joint = current.document.joints.find((candidate) => candidate.id === id)
  if (joint === undefined) {
    return {
      ok: false,
      status: 404,
      issues: [
        issue('joint-not-found', `节点 ${id} 不在当前文档中，可能已被删除。`, 'id'),
      ],
    }
  }
  const references = jointReferencesInV7(current.document, joint.id)
  if (references.length > 0) {
    return {
      ok: false,
      status: 409,
      issues: [
        issue(
          'joint-still-referenced',
          `节点 ${id}（[${joint.coords.join(', ')}]）仍被 ${references.length} 处引用；` +
            '删除它会让这些引用悬空。请先处理下列引用（改锚 / 删除 / 用 joinJoints 合并），再删除节点。',
          'id',
        ),
        ...references.map((entry) => issue(entry.code, entry.message, entry.field)),
      ],
    }
  }
  try {
    service.edit((store) => {
      store.removeJoint(joint.id)
    })
  } catch (error) {
    return { ok: false, issues: [issue('joint-remove-failed', messageOf(error), 'id')] }
  }
  return {
    ok: true,
    action: 'remove',
    id: joint.id,
    joints: [],
    issues: documentIssuesAfterV7(service),
  }
}

/** `POST /api/struct/joints/join`：把 `source` 并入 `target`。 */
export function jointsJoinRequest(service: StructEditService, payload: unknown): JointsEditResult {
  if (!isRecord(payload)) {
    return { ok: false, issues: [issue('request-invalid', '请求体必须是 JSON 对象。', 'body')] }
  }
  const rawTarget = payload['target']
  const rawSource = payload['source']
  const target = isEntityId(rawTarget) ? rawTarget : undefined
  const source = isEntityId(rawSource) ? rawSource : undefined
  if (target === undefined || source === undefined) {
    const issues: StructEditIssue[] = []
    if (target === undefined) {
      issues.push(issue('joint-id-invalid', `target=${describeValue(rawTarget)} 不是正整数节点编号。`, 'target'))
    }
    if (source === undefined) {
      issues.push(issue('joint-id-invalid', `source=${describeValue(rawSource)} 不是正整数节点编号。`, 'source'))
    }
    return { ok: false, issues }
  }
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  try {
    service.edit((store) => {
      store.joinJoints(target, source)
    })
  } catch (error) {
    return { ok: false, issues: [issue('joints-join-failed', messageOf(error), 'target')] }
  }
  const after = currentDocumentV7(service)
  const kept = after.ok ? after.document.joints.find((joint) => joint.id === target) : undefined
  return {
    ok: true,
    action: 'join',
    id: target,
    joints: kept === undefined ? [] : [jointInfoOf(kept, {})],
    issues: documentIssuesAfterV7(service),
  }
}

/** `POST /api/struct/joints/:id/split`：把共享节点按引用点拆成多个同坐标身份。 */
export function jointSplitRequest(service: StructEditService, id: unknown): JointsEditResult {
  if (!isEntityId(id)) {
    return {
      ok: false,
      issues: [issue('joint-id-invalid', `拆分裂点需要正整数 id，实际 ${describeValue(id)}。`, 'id')],
    }
  }
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  if (!current.document.joints.some((joint) => joint.id === id)) {
    return {
      ok: false,
      status: 404,
      issues: [issue('joint-not-found', `节点 ${id} 不在当前文档中，可能已被删除。`, 'id')],
    }
  }
  let created: readonly number[] = []
  try {
    service.edit((store) => {
      created = store.splitJoint(id)
    })
  } catch (error) {
    return { ok: false, issues: [issue('joint-split-failed', messageOf(error), 'id')] }
  }
  const after = currentDocumentV7(service)
  const joints =
    after.ok
      ? after.document.joints
          .filter((joint) => joint.id === id || created.includes(joint.id))
          .map((joint) => jointInfoOf(joint, { created: created.includes(joint.id) }))
      : []
  return { ok: true, action: 'split', id, joints, issues: documentIssuesAfterV7(service) }
}

/* ── 构件 create/update 的 joints 分支（Phase 7） ─────────────────── */

/** v6 构件定义 → v7 定义：几何换成 joints 引用，其余属性原样保留。 */
function v7DefinitionFromV6(
  definition: Omit<DocumentMember, 'id'>,
  joints: readonly number[],
): MemberV7Definition {
  // 安全断言：这里只删除 v6 才有的三个几何字段；其余键名与 DocumentMemberV7
  // 一一对应（ADR v7 计划 §3：属性字段不随坐标系存储改变）。
  const record = definition as unknown as Record<string, unknown>
  const rest: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (key === 'points' || key === 'corners' || key === 'vertices') continue
    if (value === undefined) continue
    rest[key] = value
  }
  rest['joints'] = joints
  return rest as unknown as MemberV7Definition
}

/** create 的 joints 分支：按 joint id 建构件（不把坐标再换算回去）。 */
function createMemberWithJoints(
  service: StructEditService,
  rawMember: Record<string, unknown>,
  document: ProjectDocument,
): StructEditResult {
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  const parsedJoints = parseJointIds(rawMember['joints'], 'member.joints')
  if (!parsedJoints.ok) return fail(parsedJoints.issues)
  const jointById = new Map(current.document.joints.map((joint) => [joint.id, joint] as const))
  const coords: Point3[] = []
  const issues: StructEditIssue[] = []
  for (const [index, id] of parsedJoints.ids.entries()) {
    const joint = jointById.get(id)
    if (joint === undefined) {
      issues.push(
        issue(
          'member-joint-missing',
          `member.joints[${index}]=${id} 不在当前文档中；请先 POST /api/struct/joints 建点，` +
            '或改用已有节点编号。',
          `member.joints[${index}]`,
        ),
      )
      continue
    }
    coords.push([joint.coords[0], joint.coords[1], joint.coords[2]])
  }
  if (issues.length > 0) return fail(issues)
  const kind = rawMember['kind']
  const geometryKey = kind === 'surface' ? 'corners' : kind === 'solid' ? 'vertices' : 'points'
  const candidate: Record<string, unknown> = { ...rawMember, [geometryKey]: coords }
  delete candidate['joints']
  // 属性（截面 / 材料 / 释放 / 分段 / 面行为 …）仍走 v6 解析器：判据与旧入口只有
  // 一份，几何换成 joints 不改变"构件是什么"的规则。
  const parsed = parseMemberDefinition(candidate, document)
  if (!parsed.ok) return fail(parsed.issues)
  const definition = v7DefinitionFromV6(parsed.definition, parsedJoints.ids)
  let createdId = 0
  try {
    service.edit((store) => {
      createdId = store.addMemberV7(definition)
    })
  } catch (error) {
    return fail([issue('create-member-failed', messageOf(error), 'member')])
  }
  const after = currentDocumentV7(service)
  const member = after.ok ? after.document.members.find((candidate) => candidate.id === createdId) : undefined
  return {
    ok: true,
    action: 'create',
    id: createdId,
    ...(member === undefined ? {} : { member: memberV7Info(member) }),
    joints: parsedJoints.ids.map((id) => {
      const joint = jointById.get(id)
      return joint === undefined ? { id, coords: [0, 0, 0] as Point3 } : jointInfoOf(joint, { created: false })
    }),
    issues: documentIssuesAfterV7(service),
  }
}

/** update 的 joints 分支：属性走 v6 解析器，几何只接受 joints。 */
function updateMemberWithJoints(
  service: StructEditService,
  id: number,
  rawMember: Record<string, unknown>,
  document: ProjectDocument,
  previousMember: DocumentMember,
): StructEditResult {
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  const attributes: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rawMember)) {
    if (key === 'joints') continue
    attributes[key] = value
  }
  let parsedPatch: MemberDefinitionPatch | undefined
  if (Object.keys(attributes).length > 0) {
    const parsed = parseMemberUpdate(attributes, document, previousMember)
    if (!parsed.ok) return fail(parsed.issues)
    parsedPatch = parsed.patch
  } else if (rawMember['joints'] === undefined) {
    return fail([
      issue(
        'member-update-empty',
        '更新请求没有给出任何要修改的字段：请给 `joints`（节点引用）或其它属性' +
          '（如 `{"sectionId":2}`）。',
        'member',
      ),
    ])
  }
  const patch: Record<string, unknown> = {}
  if (parsedPatch !== undefined) {
    for (const [key, value] of Object.entries(parsedPatch)) {
      patch[key] = value === undefined ? null : value
    }
  }
  let joints: readonly JointV7Info[] | undefined
  const rawJoints = rawMember['joints']
  if (rawJoints !== undefined) {
    const parsedJoints = parseJointIds(rawJoints, 'member.joints')
    if (!parsedJoints.ok) return fail(parsedJoints.issues)
    const jointById = new Map(current.document.joints.map((joint) => [joint.id, joint] as const))
    // 拓扑计数先按 v7 口径报（比"坐标个数不对"更直接）：个数决定派生单元类型。
    if (previousMember.kind === 'frame' || previousMember.kind === 'surface' || previousMember.kind === 'solid') {
      if (!isMemberJointCountValid(previousMember.kind, parsedJoints.ids.length)) {
        return fail([
          issue(
            'member-joints-count-invalid',
            `构件（${previousMember.kind}）需要 ${memberJointCountsOf(previousMember.kind).join(' / ')} 个 joint，` +
              `实际 ${parsedJoints.ids.length} 个；个数决定派生单元类型，不能静默按最近的形状解释。`,
            'member.joints',
          ),
        ])
      }
    }
    const coords: Point3[] = []
    const infos: JointV7Info[] = []
    const issues: StructEditIssue[] = []
    for (const [index, jointId] of parsedJoints.ids.entries()) {
      const joint = jointById.get(jointId)
      if (joint === undefined) {
        issues.push(
          issue(
            'member-joint-missing',
            `member.joints[${index}]=${jointId} 不在当前文档中；请先 POST /api/struct/joints 建点。`,
            `member.joints[${index}]`,
          ),
        )
        continue
      }
      coords.push([joint.coords[0], joint.coords[1], joint.coords[2]])
      infos.push(jointInfoOf(joint, {}))
    }
    if (issues.length > 0) return fail(issues)
    // 几何复检（平面度 / 三角面只导荷 / 角点顺序 …）仍走 `parseMemberDefinition`：
    // 这些判据与 create 只有一份，不能因为"几何换成了 joints"就只查引用存在。
    const geometryKey =
      previousMember.kind === 'surface'
        ? 'corners'
        : previousMember.kind === 'solid'
          ? 'vertices'
          : 'points'
    const geometryCandidate: Record<string, unknown> = {
      ...(previousMember as unknown as Record<string, unknown>),
      [geometryKey]: coords,
    }
    // 面的 v6 形状同时带 `points`（锚点）与 `corners`：锚点必须由 corners 派生，
    // 不能把旧锚点一起递进解析器（会得到 member-corners-inconsistent）。
    if (previousMember.kind === 'surface') delete geometryCandidate['points']
    const geometryParsed = parseMemberDefinition(geometryCandidate, document)
    if (!geometryParsed.ok) return fail(geometryParsed.issues)
    patch['joints'] = parsedJoints.ids
    joints = infos
  }
  try {
    service.edit((store) => {
      store.updateMemberV7(id, patch as MemberV7Patch, 'patch')
    })
  } catch (error) {
    return fail([issue('member-update-failed', messageOf(error), 'member')])
  }
  const after = currentDocumentV7(service)
  const member = after.ok ? after.document.members.find((candidate) => candidate.id === id) : undefined
  return {
    ok: true,
    action: 'update',
    id,
    ...(member === undefined ? {} : { member: memberV7Info(member) }),
    ...(joints === undefined ? {} : { joints }),
    issues: documentIssuesAfterV7(service),
  }
}


/**
 * v7 内部辅助：用**坐标**更新构件几何（AI 工具的坐标参数入口）。
 *
 * HTTP update 只接受 `joints`（按身份）；但 AI 工具面向人的参数仍是坐标。
 * 这里在**写文档之前**先用与 create 同一套解析器复检几何（个数 / 平面度 /
 * 角点顺序…），通过后再在一个事务里"建点 + 改引用"：失败零写入、成功一步历史。
 *
 * 与"先调 jointsCreateRequest 再调 membersRequest"的区别：那样会先建点、
 * 再在几何校验失败时留下孤立节点（"失败零写入"被破坏）。这里把校验提到前面。
 */
export function updateMemberFromCoordsRequest(
  service: StructEditService,
  id: number,
  coords: readonly (readonly number[])[],
  attributes: Record<string, unknown>,
): StructEditResult {
  if (!isEntityId(id)) {
    return fail([issue('id-invalid', `更新构件需要正整数 id，实际 ${describeValue(id)}。`, 'id')])
  }
  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const previous = document.members.find((candidate) => candidate.id === id)
  if (previous === undefined) {
    return fail([issue('member-not-found', `构件 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
  }
  const points: Point3[] = []
  for (const point of coords) {
    if (isPoint3(point)) points.push([point[0], point[1], point[2]])
  }
  if (points.length !== coords.length || points.length === 0) {
    return fail([
      issue(
        'member-points-invalid',
        `构件几何坐标必须是 [x,y,z]（米）数组，实际 ${describeValue(coords)}。`,
        'member.points',
      ),
    ])
  }
  if (
    (previous.kind === 'frame' || previous.kind === 'surface' || previous.kind === 'solid') &&
    !isMemberJointCountValid(previous.kind, points.length)
  ) {
    return fail([
      issue(
        'member-joints-count-invalid',
        `构件（${previous.kind}）需要 ${memberJointCountsOf(previous.kind).join(' / ')} 个 joint，` +
          `实际 ${points.length} 个；个数决定派生单元类型，不能静默按最近的形状解释。`,
        'member.joints',
      ),
    ])
  }
  // 属性补丁（与 HTTP update 同一套解析器）。
  const patch: Record<string, unknown> = {}
  if (Object.keys(attributes).length > 0) {
    const parsed = parseMemberUpdate(attributes, document, previous)
    if (!parsed.ok) return fail(parsed.issues)
    for (const [key, value] of Object.entries(parsed.patch)) {
      patch[key] = value === undefined ? null : value
    }
  }
  // 几何复检：面构件不能把旧锚点 `points` 一起递进去（必须由 corners 派生）。
  const geometryKey =
    previous.kind === 'surface' ? 'corners' : previous.kind === 'solid' ? 'vertices' : 'points'
  const geometryCandidate: Record<string, unknown> = {
    ...(previous as unknown as Record<string, unknown>),
    [geometryKey]: points,
  }
  if (previous.kind === 'surface') delete geometryCandidate['points']
  const geometryParsed = parseMemberDefinition(geometryCandidate, document)
  if (!geometryParsed.ok) return fail(geometryParsed.issues)
  let joints: readonly JointV7Info[] = []
  try {
    service.edit((store) => {
      store.transaction(`改构件 ${id} 几何`, (tx) => {
        const created = tx.addJoints(points)
        joints = created.map((joint) => jointInfoOf(joint, {}))
        tx.updateMemberV7(
          id,
          { ...patch, joints: created.map((joint) => joint.id) } as MemberV7Patch,
          'patch',
        )
      })
    })
  } catch (error) {
    return fail([issue('member-update-failed', messageOf(error), 'member')])
  }
  const after = currentDocumentV7(service)
  const member = after.ok ? after.document.members.find((candidate) => candidate.id === id) : undefined
  return {
    ok: true,
    action: 'update',
    id,
    ...(member === undefined ? {} : { member: memberV7Info(member) }),
    joints,
    issues: documentIssuesAfterV7(service),
  }
}

/**
 * v7 构件 update 拒绝的旧几何字段（`points / corners / vertices`）。
 *
 * 硬切后 update **只接受 `joints`**：旧字段若被静默忽略，客户端会以为几何改成功
 * （界面已移动、文档没动）；若被接受，又会把 joint 身份换成按坐标合并的新身份。
 * 两种都不行，所以显式报错并给出替代动作。
 */
export const REMOVED_MEMBER_GEOMETRY_FIELDS = ['points', 'corners', 'vertices'] as const

/* ═══════════════ v7 支座 / 编组 / 刚性连接编辑端点（Phase 7） ═══════════════
 *
 * 支座、节点荷载、编组、刚性连接在 v7 里都按 **joint id** 引用：
 *
 *   GET    /api/struct/supports      → 支座清单（锚 joint）
 *   POST   /api/struct/supports      { joint, preset, fixed?, springs?, settlement?, axes? }
 *   PATCH  /api/struct/supports/:id  { preset?, fixed?, springs?, settlement?, axes? }（部分补丁）
 *   DELETE /api/struct/supports/:id
 *
 * 旧的 `POST /api/struct/restraints { action, support:{member,end} }` 本阶段仍保留
 * （Phase 8 统一删除），但新客户端只走这里：`member + end` 是对"文档层没有结点
 * 实体"的妥协，v7 的 joint 才是持久身份。端点直接调 store 的 v7 方法
 * （`addSupportV7` / `updateSupportV7` / `removeSupportV7`），一次编辑 = 一步撤销，
 * 不触发 `toV7PreservingJoints` 整份换算。
 * ═══════════════════════════════════════════════════════════════════════════ */

/** 一个 v7 支座（响应形状；`joint` 是锚定的结点编号）。 */
export interface SupportV7Info {
  readonly id: number
  readonly joint: number
  readonly preset: SupportPreset
  readonly fixed?: number
  readonly springs?: SixDof
  readonly settlement?: SixDof
  readonly axes?: SupportAxes
}

/** `GET /api/struct/supports` 的结果。 */
export type SupportsListResult =
  | { readonly ok: true; readonly supports: readonly SupportV7Info[]; readonly issues: readonly StructEditIssue[] }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] }

/** `POST/PATCH/DELETE /api/struct/supports*` 的结果。 */
export type SupportsEditResult =
  | {
      readonly ok: true
      readonly action: 'create' | 'update' | 'remove'
      readonly id: number
      readonly support?: SupportV7Info
      readonly issues: readonly StructEditIssue[]
    }
  | {
      readonly ok: false
      readonly issues: readonly StructEditIssue[]
      /** 404 = 引用的 joint / 支座不存在；409 = 同一结点已有支座（重复约束）。 */
      readonly status?: 404 | 409
    }

/** 支座 → 响应形状（字段逐项拷贝，不把内部对象漏出去）。 */
function supportV7InfoOf(support: SupportV7): SupportV7Info {
  return {
    id: support.id,
    joint: support.joint,
    preset: support.preset,
    ...(support.fixed === undefined ? {} : { fixed: support.fixed }),
    ...(support.springs === undefined ? {} : { springs: support.springs }),
    ...(support.settlement === undefined ? {} : { settlement: support.settlement }),
    ...(support.axes === undefined ? {} : { axes: support.axes }),
  }
}

/** `GET /api/struct/supports`：全部支座（按文档顺序，含锚点 joint id）。 */
export function supportsListRequest(service: StructEditService): SupportsListResult {
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  return {
    ok: true,
    supports: current.document.supports.map((support) => supportV7InfoOf(support)),
    issues: [],
  }
}

/** 六个有限数（沉降 / 弹簧的请求形状）；不是就返回 undefined。 */
function sixFiniteOrUndefined(raw: unknown): SixDof | undefined {
  if (!Array.isArray(raw) || raw.length !== 6) return undefined
  const values: number[] = []
  for (const candidate of raw) {
    if (typeof candidate !== 'number' || !Number.isFinite(candidate)) return undefined
    values.push(candidate)
  }
  return [values[0] ?? 0, values[1] ?? 0, values[2] ?? 0, values[3] ?? 0, values[4] ?? 0, values[5] ?? 0]
}

/**
 * 解析 v7 支座定义（新建的完整定义 / 补丁合并后的整条定义）。
 *
 * 只做**信封级**检查并把问题一次列全；力学语义（自定义掩码、弹簧、重复约束）
 * 交给 store 的 `addSupportV7` / `updateSupportV7`（与工具表、界面共用同一套守卫）。
 * 引用不存在的 joint 单独标 `jointMissing`，HTTP 层据此回 404 而不是 422：
 * "这个结点不存在"和"这个支座定义不合法"是两类失败。
 */
function parseSupportV7Definition(
  raw: unknown,
  document: ProjectDocumentV7,
  fieldPrefix: string,
): {
  readonly ok: true
  readonly definition: Omit<SupportV7, 'id'>
} | {
  readonly ok: false
  readonly issues: readonly StructEditIssue[]
  readonly jointMissing: boolean
} {
  if (!isRecord(raw)) {
    return {
      ok: false,
      jointMissing: false,
      issues: [
        issue(
          'support-invalid',
          `${fieldPrefix} 必须是对象（实际 ${describeValue(raw)}）：` +
            '请求体应形如 {"joint":3,"preset":"fixed"}。',
          fieldPrefix,
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  let jointMissing = false
  const joint = raw['joint']
  let jointId = 0
  if (!isEntityId(joint)) {
    issues.push(
      issue(
        'support-joint-invalid',
        `支座的 joint=${describeValue(joint)} 不是正整数节点编号；` +
          '请使用文档里已有的 joint id（GET /api/struct/joints 可查）。',
        `${fieldPrefix}.joint`,
      ),
    )
  } else if (!document.joints.some((candidate) => candidate.id === joint)) {
    jointMissing = true
    issues.push(
      issue(
        'joint-not-found',
        `支座锚定的节点 ${joint} 不在当前文档中，可能已被删除。` +
          '请先在目标位置建点（POST /api/struct/joints），或改用已有节点编号。',
        `${fieldPrefix}.joint`,
      ),
    )
  } else {
    jointId = joint
  }

  const preset = raw['preset']
  if (typeof preset !== 'string' || !(SUPPORT_PRESETS as readonly string[]).includes(preset)) {
    issues.push(
      issue(
        'support-preset-invalid',
        `支座预设必须是 ${SUPPORT_PRESETS.map((candidate) => `${candidate}（${PRESET_LABELS[candidate]}）`).join(' / ')} 之一，` +
          `实际 ${describeValue(preset)}。`,
        `${fieldPrefix}.preset`,
      ),
    )
  }

  const fixed = raw['fixed']
  if (fixed !== undefined) {
    if (typeof fixed !== 'number' || !Number.isInteger(fixed) || fixed < 0 || fixed > 0b111111) {
      issues.push(
        issue(
          'support-fixed-invalid',
          `固定掩码 fixed=${describeValue(fixed)} 必须是 0–63 的整数（6 个自由度各一位）。`,
          `${fieldPrefix}.fixed`,
        ),
      )
    } else if (
      typeof preset === 'string' &&
      (SUPPORT_PRESETS as readonly string[]).includes(preset) &&
      preset !== 'custom'
    ) {
      const expected = supportPresetFixed(preset as SupportPreset)
      if (fixed !== expected) {
        issues.push(
          issue(
            'support-mask-preset-mismatch',
            `预设 ${preset}（${PRESET_LABELS[preset as SupportPreset]}）按唯一映射应固定 ` +
              `0b${(expected ?? 0).toString(2).padStart(6, '0')}，实际 fixed=0b${fixed.toString(2).padStart(6, '0')}。` +
              '预设与掩码是两套真相，必须一致；请改预设或去掉 fixed（由预设解析）。',
            `${fieldPrefix}.fixed`,
          ),
        )
      }
    }
  } else if (preset === 'custom') {
    issues.push(
      issue(
        'support-custom-mask-missing',
        '自定义预设（custom）必须给出 fixed 掩码（0–63 整数）：它没有预设默认映射，' +
          '缺掩码时既不能派生也不能判断用户想约束哪些自由度。',
        `${fieldPrefix}.fixed`,
      ),
    )
  }

  let springs: SixDof | undefined
  if (raw['springs'] !== undefined && raw['springs'] !== null) {
    const parsed = sixFiniteOrUndefined(raw['springs'])
    if (parsed === undefined) {
      issues.push(
        issue(
          'support-springs-invalid',
          `springs 必须是 6 个有限非负数（N/m、N·m/rad），实际 ${describeValue(raw['springs'])}。`,
          `${fieldPrefix}.springs`,
        ),
      )
    } else {
      springs = parsed
    }
  }

  let settlement: SixDof | undefined
  if (raw['settlement'] !== undefined && raw['settlement'] !== null) {
    const parsed = sixFiniteOrUndefined(raw['settlement'])
    if (parsed === undefined) {
      issues.push(
        issue(
          'support-settlement-invalid',
          `支座沉降必须是 6 个有限数（m、rad）或 null（清除），实际 ${describeValue(raw['settlement'])}。`,
          `${fieldPrefix}.settlement`,
        ),
      )
    } else {
      settlement = parsed
    }
  }

  let axes: SupportAxes | undefined
  if (raw['axes'] !== undefined && raw['axes'] !== null) {
    const parsed = parseSupportAxes(raw['axes'], `${fieldPrefix}.axes`)
    if (!parsed.ok) issues.push(...parsed.issues)
    else axes = parsed.axes
  }

  if (issues.length > 0) return { ok: false, issues, jointMissing }
  return {
    ok: true,
    definition: {
      joint: jointId,
      preset: preset as SupportPreset,
      ...(typeof fixed === 'number' ? { fixed } : {}),
      ...(springs === undefined ? {} : { springs }),
      ...(settlement === undefined ? {} : { settlement }),
      ...(axes === undefined ? {} : { axes }),
    },
  }
}

/** 把 store 的拒绝翻成可操作结果：同一结点已有支座 = 409（重复约束）。 */
function supportFailureOf(error: unknown, field: string): SupportsEditResult {
  const message = messageOf(error)
  const conflict = message.includes('已有支座') || message.includes('只允许一个支座')
  return {
    ok: false,
    issues: [issue(conflict ? 'support-joint-conflict' : 'support-rejected', message, field)],
    ...(conflict ? { status: 409 as const } : {}),
  }
}

/** `POST /api/struct/supports`：新建支座（`{ joint, preset, … }`）。 */
export function supportsCreateRequest(
  service: StructEditService,
  payload: unknown,
): SupportsEditResult {
  if (!isRecord(payload)) {
    return { ok: false, issues: [issue('request-invalid', '请求体必须是 JSON 对象。', 'body')] }
  }
  // 允许 `{ support: {...} }` 包装，与既有 restraints 端点的习惯一致；
  // 顶层字段同样可用（任务契约写的是 `{joint, preset}`）。
  const raw = isRecord(payload['support']) ? payload['support'] : payload
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  const parsed = parseSupportV7Definition(raw, current.document, 'support')
  if (!parsed.ok) {
    return {
      ok: false,
      issues: [...parsed.issues],
      ...(parsed.jointMissing ? { status: 404 as const } : {}),
    }
  }
  let createdId = 0
  try {
    service.edit((store) => {
      createdId = store.addSupportV7(parsed.definition)
    })
  } catch (error) {
    return supportFailureOf(error, 'support')
  }
  const created = currentDocumentV7(service)
  const support = created.ok
    ? created.document.supports.find((candidate) => candidate.id === createdId)
    : undefined
  return {
    ok: true,
    action: 'create',
    id: createdId,
    ...(support === undefined ? {} : { support: supportV7InfoOf(support) }),
    issues: documentIssuesAfterV7(service),
  }
}

/** `PATCH /api/struct/supports/:id`：部分补丁（省略的键不动，`null` 清除可选字段）。 */
export function supportPatchRequest(
  service: StructEditService,
  id: unknown,
  payload: unknown,
): SupportsEditResult {
  if (!isEntityId(id)) {
    return {
      ok: false,
      status: 404,
      issues: [issue('support-id-invalid', `路径里的支座 id ${describeValue(id)} 不是正整数。`, 'id')],
    }
  }
  if (!isRecord(payload)) {
    return { ok: false, issues: [issue('request-invalid', '请求体必须是 JSON 对象。', 'body')] }
  }
  // 兼容 `{ patch: {...} }` 包装（与 restraints 的 update 同习惯）。
  const patch = isRecord(payload['patch']) ? payload['patch'] : payload
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  const existing = current.document.supports.find((candidate) => candidate.id === id)
  if (existing === undefined) {
    return {
      ok: false,
      status: 404,
      issues: [issue('support-not-found', `支座 id ${id} 不在当前文档中，可能已被删除。`, 'id')],
    }
  }
  const known = ['joint', 'preset', 'fixed', 'springs', 'settlement', 'axes'] as const
  const changed = known.filter((key) => Object.hasOwn(patch, key))
  if (changed.length === 0) {
    return {
      ok: false,
      issues: [
        issue(
          'support-patch-empty',
          `patch 没有任何可改字段（${known.join(' / ')} 至少给一个）：` +
            '空更新会压一个没有内容的撤销步，也让用户以为改动生效了。',
          'patch',
        ),
      ],
    }
  }
  // 合并成整条定义再写：store 的 updateSupportV7 是**整体替换**，漏掉的字段会被清掉。
  const merged: Record<string, unknown> = {
    joint: existing.joint,
    preset: existing.preset,
    ...(existing.fixed === undefined ? {} : { fixed: existing.fixed }),
    ...(existing.springs === undefined ? {} : { springs: existing.springs }),
    ...(existing.settlement === undefined ? {} : { settlement: existing.settlement }),
    ...(existing.axes === undefined ? {} : { axes: existing.axes }),
  }
  for (const key of changed) {
    const value = patch[key]
    if (value === null) delete merged[key]
    else merged[key] = value
  }
  // 只改预设时**丢弃旧掩码**：预设与掩码是同一事实的两套写法，保留旧 fixed
  // 会与预设的唯一映射冲突（fixed 63 + pinned → support-mask-preset-mismatch）。
  // 同理 custom 必须显式带 fixed，由下面的解析给出可操作错误。
  if (changed.includes('preset') && !changed.includes('fixed') && patch['preset'] !== 'custom') {
    delete merged['fixed']
  }
  const parsed = parseSupportV7Definition(merged, current.document, 'support')
  if (!parsed.ok) {
    return {
      ok: false,
      issues: [...parsed.issues],
      ...(parsed.jointMissing ? { status: 404 as const } : {}),
    }
  }
  try {
    service.edit((store) => {
      store.updateSupportV7(id, parsed.definition)
    })
  } catch (error) {
    return supportFailureOf(error, 'patch')
  }
  const after = currentDocumentV7(service)
  const support = after.ok
    ? after.document.supports.find((candidate) => candidate.id === id)
    : undefined
  return {
    ok: true,
    action: 'update',
    id,
    ...(support === undefined ? {} : { support: supportV7InfoOf(support) }),
    issues: documentIssuesAfterV7(service),
  }
}

/** `DELETE /api/struct/supports/:id`：删除支座（一步撤销）。 */
export function supportRemoveRequest(service: StructEditService, id: unknown): SupportsEditResult {
  if (!isEntityId(id)) {
    return {
      ok: false,
      status: 404,
      issues: [issue('support-id-invalid', `路径里的支座 id ${describeValue(id)} 不是正整数。`, 'id')],
    }
  }
  const current = currentDocumentV7(service)
  if (!current.ok) return current.result
  if (current.document.supports.every((candidate) => candidate.id !== id)) {
    return {
      ok: false,
      status: 404,
      issues: [issue('support-not-found', `支座 id ${id} 不在当前文档中，可能已被删除。`, 'id')],
    }
  }
  try {
    service.edit((store) => {
      store.removeSupportV7(id)
    })
  } catch (error) {
    return {
      ok: false,
      issues: [issue('support-remove-failed', messageOf(error), 'id')],
    }
  }
  return { ok: true, action: 'remove', id, issues: documentIssuesAfterV7(service) }
}
