/**
 * 3D 点画的**编辑端点**（构件 / 节点 / 支座 / Link）：与 HTTP 无关的纯函数。
 *
 * 四条路由（HTTP 帧在 `server.ts`，这里只做校验与写文档）：
 *
 * ```
 * POST /api/struct/members     { action:'create'|'update'|'remove', member?, id? }
 * POST /api/struct/nodes       { action:'create'|'remove', point?, index? }
 * POST /api/struct/links       { action:'create'|'update'|'remove', link?, id?, patch? }
 * ```
 *
 * Phase 7 起另有 **v7 引用类端点**（节点 / 节点荷载 / 编组 / 刚性连接按 joint id）：
 *
 * ```
 * GET/POST /api/struct/joints         { coords, snap?, name?, csys?, support? }
 * PATCH    /api/struct/joints/:id     { name?, coords?, csys?, support?, mass? }（null = 清除）
 * POST /api/struct/loads              { action, patternId, load:{ joint, … }, targets:{ jointIds } }
 * POST /api/struct/groups             { action, group, memberIds, linkIds, jointIds }
 * POST /api/struct/rigid-links        { action, rigidLink:{ masterJoint, slaveJoint } }
 * ```
 *
 * 支座自 ADR-0057 起是**节点属性**（`joints[].support`）：没有 `/api/struct/supports`
 * 端点，也不再有独立支座 id。局部坐标系同样上移到节点（`joints[].csys`），
 * 它决定该节点上支座分量 / 节点荷载分量 / 强制位移分量的坐标系。
 *
 * 旧 v6 形状（`{member,end}` / `positions` / `nodeRefs`）已删除：请求里出现这些
 * 字段一律 4xx，并指向 v7 的 joint id 入口。v7 引用缺失回 404、同一节点重复约束回 409。
 *
 * ## 统一响应
 *
 * ```ts
 * { ok: true,  action, id?, issues, notes? }           // 200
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
 * ## 文档 schema 里"节点"怎么表达
 *
 * 文档层**没有节点实体**：构件用 `points` 坐标，派生时按 `nodeKey`
 * （1e-6 m 容差）把重合端点合并成节点。所以"共享端点复用"不是"引用同一个节点
 * id"，而是**把端点坐标对齐到已有控制点**——坐标量化到同一个 `nodeKey` 后，
 * 派生自然只产生一个节点。本模块在写入前做这一步对齐（客户端已按 10 px 吸附，
 * 这里再做一次量化兜底），并把"已删除被端点取代的孤立节点"写进 `notes`。
 *
 * 孤立节点（`ProjectDocument.isolatedNodes`）是**点画锚点**，不是分析实体：
 * 它们能吸附、能作为构件起点，但不能直接加支座/荷载（`SupportTarget` 只允许
 * `member-end`）。Link 不同：它**直接给两个坐标**（`DocumentLink.positions`），
 * 所以端点是孤立节点本身不是问题——问题在答案的另一侧：只有 Link 提供刚度的
 * 端点会让整体矩阵奇异，派生会给 `link-dangling-endpoint` warning。
 */

import {
  MEMBER_SEGMENTS_MAX,
  MEMBER_SEGMENTS_MIN,
  NODE_SNAP_TOLERANCE,
  LOCAL_AXES_TOLERANCE,
  SUPPORT_PRESETS,
  TAPER_DEFAULT_SEGMENTS,
  TAPER_KINDS,
  TAPER_MAX_SEGMENTS,
  TAPER_MIN_SEGMENTS,
  TAPER_STATION_MAX,
  TAPER_TOTAL_SEGMENTS_MAX,
  supportPresetFixed,
  DEFAULT_SURFACE_BEHAVIOR,
  isFrameKind,
  rigidLinkDofList,
  groupMembershipOf,
  isGroupColor,
  isGroupMembership,
  isMemberJointCountValid,
  memberJointCountsOf,
  SOLID_VERTEX_COUNTS,
  solidVolumeIssue,
  isSurfaceBehavior,
  isSurfaceKind,
  nodeKey,
  parseReleaseEnd,
  releaseMechanismIssues,
  localAxesResiduals,
  jointMassIssues,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentIssue,
  DocumentRegistries,
  DocumentRigidLinkV7,
  DocumentMemberReleases,
  DocumentMemberSurface,
  Group,
  GroupMembership,
  GroupV7,
  MemberEndOffsets,
  MemberKindV7,
  DocumentMemberV8,
  Joint,
  MemberTaperV8,
  Point3,
  SurfaceSection,
  ProjectDocumentV8,
  ReleaseDof,
  SixDof,
  JointSupport,
  LocalAxes,
  SupportPreset,
  SurfaceBehavior,
  TaperStationV8,
} from '@building-in-one/bio-struct-analysis'
import {
  SURFACE_MODELING_PLANARITY_TOLERANCE,
  StructModelStore,
  collectMemberReferences,
  collectMemberReferencesMany,
  describeSurfacePlanarity,
  inspectSurface,
  parseEntityIdList,
  previewArray,
  previewClone,
  previewMirrorCopy,
  previewTransform,
  reverseMemberV8Definition,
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
  MemberV8Definition,
  MemberV8Patch,
  MemberV8Update,
  MemberReferenceReport,
  TransformCommand,
  TransformCounts,
  TransformPreview,
  TransformResult,
} from '@building-in-one/bio-struct-model'

import type { DerivedWarning } from './derived-warnings.ts'
import { summarizeDerivation } from './derived-warnings.ts'

/**
 * 本模块真正用到的服务面（`ctx.structAnalysis` 与测试替身都满足）。
 *
 * 不直接声明 `StructAnalysisService`：端点只关心"读文档 / 走一次可撤销编辑"，
 * 依赖整张服务面会让测试必须伪造三十个用不到的方法。
 */
export interface StructEditService {
  /** 当前文档的 **v7** 形状（joints 一等实体，深副本）。未打开时抛可操作错误。 */
  document(): ProjectDocumentV8
  /** 一次可撤销编辑；回调里抛错时不吞异常。 */
  edit(mutate: (store: StructModelStore) => void): void
  /**
   * 完整派生结果（可选；编排服务按文档 revision 缓存，与 `/api/state` 共用）。
   *
   * 编辑响应里的 warning 清单与 `/api/state` 因此只付**一次**派生：编辑后
   * 紧接着的画布刷新不再重算 10 万构件（1.84 s）。
   */
  derivation?(): DerivationResult
  /** 宿主文档校验注册表（B-05 / ADR-0079 A-18）。 */
  validationRegistries?(): DocumentRegistries | undefined
}

/**
 * 编辑动作。
 *
 * `move` / `translate` 是 P7.5 的几何移动：`nodes` 端点移动一个节点（joint），
 * `members` 端点整体 / 按 id 平移构件。它们与 create/update/remove 共用同一套
 * 成功 / 失败响应形状，客户端不必为移动单独写一套解析。
 */
export type StructEditAction = 'create' | 'update' | 'remove' | 'move' | 'translate' | 'reverse'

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
      /** 新建/更新/删除的实体 id（孤立节点建点后同样有 joint id）。 */
      readonly id?: number
      /**
       * 批量编辑涉及的实体 id（`membersBatchUpdateRequest` /
       * `membersBatchRemoveRequest`）。单条编辑不出现本字段。
       */
      readonly ids?: readonly number[]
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
       * 与 `DocumentMemberV8.joints` 一致。
       */
      readonly member?: MemberV7Info
      /**
       * v7 端点成功后的**节点明细**（吸附复用的既有节点也会列出）。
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
      /** 改完之后该组的节点成员数（组侧 `jointIds`）。 */
      readonly nodeCount: number
      /**
       * 节点成员（joint id，升序）。客户端按 id 读，不再把"坐标"当成节点身份。
       */
      readonly jointIds?: readonly number[]
      /** 分类计数（树行 / 属性面板的"成员总数 = 构件 + 连接 + 节点"同一口径）。 */
      readonly counts: {
        readonly members: number
        readonly links: number
        readonly nodes: number
      }
      /** 改完后的完整文档；读回失败时缺省并给 `documentError`。 */
      readonly document?: ProjectDocumentV8
      readonly documentError?: string
      readonly notes?: readonly string[]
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
export const DRAWABLE_MEMBER_KINDS = ['frame', 'surface', 'cable'] as const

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
): { readonly ok: true; readonly document: ProjectDocumentV8 } | { readonly ok: false; readonly result: ReturnType<typeof fail> } {
  let document: ProjectDocumentV8
  try {
    document = service.document()
  } catch (error) {
    return {
      ok: false,
      result: fail([
        issue(
          'document-missing',
          `还没有打开项目文档：${messageOf(error)}。` +
            '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
          'document',
        ),
      ]),
    }
  }
  return { ok: true, document }
}

/**
 * 预览读文档：与执行读**同一份** v8 文档（`document()` 已是唯一出口）。
 *
 * 变换 / 复制 / 阵列 / 镜像的预览都按 joint id 判定（`targets.jointIds`），
 * 不再为"旧宿主只有 v6 快照"留换算分支——v6 编辑视图已删除（ADR-0056）。
 */
function previewDocument(
  service: StructEditService,
):
  | { readonly ok: true; readonly document: ProjectDocumentV8 }
  | { readonly ok: false; readonly result: ReturnType<typeof fail> } {
  return currentDocument(service)
}

/**
 * 编辑**之前**先校验当前文档。
 *
 * 文档已经有 error 时拒绝写入：点画是在几何上叠加构件，若 id/引用本身已经坏了，
 * 新实体会让"哪一根是刚画的"更难定位，而用户应该先通过定义/文件页把文档修好。
 * 这里列出全部 error 的 code + message，而不是一句"文档无效"。
 */
function documentErrorsOf(
  document: ProjectDocumentV8,
  registries?: DocumentRegistries,
): readonly StructEditIssue[] {
  const report = validateProjectDocumentV8(document, registries)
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
    const report = validateProjectDocumentV8(service.document(), service.validationRegistries?.())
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
  let document: ProjectDocumentV8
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
  // 没有工作台派生出口（测试替身 / 旧装配）时现算一次；不再用"整份文档 JSON
  // 当缓存键"的旧 DerivationCache 模式（10 万构件命中仍要 193 ms）。
  try {
    return { warnings: summarizeDerivation(StructModelStore.from(document).derive()).warnings }
  } catch {
    return {
      warningsError:
        '编辑已写入，但当前文档派生产不出 warning 清单（文档可能暂不可派生）。' +
        '请先修好文档校验里的 error，或刷新页面重试；这不等于"没有悬空端点"。',
    }
  }
}

/* ───────────────────── 构件：解析 / 端点复用 / 请求 ───────────────────── */

/** 补丁构造期间可变；对外只以只读的 {@link MemberDefinitionPatch} 返回。 */
type MutableMemberPatch = {
  -readonly [K in keyof Omit<MemberV8Definition, 'id'>]?: Omit<MemberV8Definition, 'id'>[K] | undefined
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
function memberLabel(id: number | undefined, kind: MemberKindV7 | undefined): string {
  const kindText = kind === undefined ? '未知种类' : String(kind)
  return id === undefined ? `新建构件（${kindText}）` : `构件 ${id}（${kindText}）`
}

/**
 * `kind` 不可修改的统一文案（HTTP 与 AI 工具共用一份措辞）。
 *
 * 为什么不是"改的时候顺手换算几何"：框架的两个端点与面的 3–4 个角点不是同一
 * 组对象的两种写法，换种类会让同一批 joint 在"杆系 i/j"与"面角点顺序"之间
 * 重新解释，释放 / 面行为 / 分组引用都会跟着漂移。删后重建是唯一没有歧义的语义。
 */
export const MEMBER_KIND_IMMUTABLE_MESSAGE =
  '构件种类（kind）不可修改：框架与面的几何语义不同（两个端点 vs 3–4 个角点，' +
  '端部释放 / 面行为也不同），改种类会让同一批 joint 被重新解释。' +
  '请删除该构件后按新种类重建（可先查询 / 复制它的属性）。'

/** 请求体里出现 `kind` 时的专用拒绝（`member.kind` 指到请求字段）。 */
function memberKindImmutableIssue(field = 'member.kind'): StructEditIssue {
  return issue('member-kind-immutable', MEMBER_KIND_IMMUTABLE_MESSAGE, field)
}

/** 补丁对象里显式给了 `kind` 时返回拒绝结果；否则 `undefined`。 */
function rejectMemberKindUpdate(
  raw: unknown,
): { readonly ok: false; readonly issues: readonly StructEditIssue[] } | undefined {
  return isRecord(raw) && hasOwn(raw, 'kind') ? fail([memberKindImmutableIssue()]) : undefined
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
  kind: MemberKindV7 | undefined,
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
 * `prestrain`（索的均匀无应力应变 ε0，无量纲）的形状/适用范围校验。
 *
 * 与文档校验器同一错误码、同一口径：
 *  - 非索（frame / surface / solid / link）带 prestrain → `prestrain-not-applicable`；
 *  - 非有限数 → `cable-prestrain-invalid`；
 *  - `ε0 ≤ −1` → `cable-prestrain-out-of-range`（无应力长度 ≤ 0）。
 *
 * `null` 表示显式清空（删除该键）；缺键 = 保持原值。负值 = 预张。
 */
function parsePrestrainField(
  raw: Record<string, unknown>,
  id: number | undefined,
  kind: MemberKindV7 | undefined,
  issues: StructEditIssue[],
): FieldOutcome<number> {
  if (!hasOwn(raw, 'prestrain')) return { kind: 'absent' }
  const value = raw['prestrain']
  if (value === null) return { kind: 'clear' }
  if (kind !== undefined && kind !== 'cable') {
    issues.push(
      issue(
        'prestrain-not-applicable',
        `${memberLabel(id, kind)}给出了 prestrain（预应变），但预应变只对索（kind=cable）有意义。` +
          '框架 / 面 / 体块 / 连接不读它；静默忽略会让用户以为预应力已经施加。' +
          '请删除 prestrain，或改用应变荷载。',
        'member.prestrain',
      ),
    )
    return { kind: 'absent' }
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    issues.push(
      issue(
        'cable-prestrain-invalid',
        `${memberLabel(id, kind)}的 prestrain=${describeValue(value)} 非法：` +
          '必须是有限数（无应力应变 ε0，无量纲；负值 = 预张）。',
        'member.prestrain',
      ),
    )
    return { kind: 'absent' }
  }
  if (!(value > -1)) {
    issues.push(
      issue(
        'cable-prestrain-out-of-range',
        `${memberLabel(id, kind)}的 prestrain=${String(value)} 必须 > −1：` +
          '无应力长度 L0·(1+ε0) 在 ε0 ≤ −1 时为 0 或负，索无法定义。预张通常取 −0.001 ~ −0.01。',
        'member.prestrain',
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
  kind: MemberKindV7 | undefined,
  taper: DocumentMemberV8['taper'],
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
  kind: MemberKindV7 | undefined,
  document: ProjectDocumentV8,
  issues: StructEditIssue[],
): FieldOutcome<MemberTaperV8> {
  if (!hasOwn(raw, 'taper')) return { kind: 'absent' }
  const value = raw['taper']
  if (value === null) return { kind: 'clear' }
  const local: StructEditIssue[] = []
  const fail = (): FieldOutcome<MemberTaperV8> => {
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
  const stations: TaperStationV8[] = []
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
      if (typeof stationSectionId !== 'string' || stationSectionId.length === 0) {
        local.push(
          issue(
            'member-taper-station-section-invalid',
            `${memberLabel(id, kind)} 的 ${path}.sectionId=${describeValue(stationSectionId)} 必须是非空字符串` +
              '（如 sec-1）；v8 的截面 id 是字符串。',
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
            `${memberLabel(id, kind)} 的 ${path} 引用了不存在的框架截面 ${JSON.stringify(stationSectionId)}；` +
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
    value: { kind: taperKind as MemberTaperV8['kind'], stations },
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
  kind: MemberKindV7 | undefined,
  taper: MemberTaperV8 | undefined,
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
  kind: MemberKindV7 | undefined,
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
  kind: MemberKindV7 | undefined,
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
 *  - 写法：每端必须是 `du/dv/dw/ru/rv/rw` 的数组，未知分量 / 重复分量拒绝；
 *  - 只允许 frame 类构件（面 / 体块没有端部释放入口）；
 *  - 两端同名平动 / 扭转 → 机构（`rv`/`rw` 两端释放是标准铰，允许）。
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
  kind: MemberKindV7 | undefined,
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
          '`{ i?: [...], j?: [...] }`（每端 6 个可用分量 du/dv/dw/ru/rv/rw）；' +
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
  // 固定顺序（parseReleaseEnd 已按 du/dv/dw/ru/rv/rw 输出），只保留**有释放**的端。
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
  section: SurfaceSection | undefined,
  subject: string,
  behavior: SurfaceBehavior,
  issues: StructEditIssue[],
): void {
  if (behavior === 'none' || section === undefined) return
  const thickness: unknown = section.thickness
  if (typeof thickness === 'number' && Number.isFinite(thickness) && thickness > 0) return
  issues.push(
    issue(
      'member-section-thickness-missing',
      `${subject} 引用的面截面 ${JSON.stringify(section.id)}「${section.name}」没有正的 ` +
        `thickness（实际 ${describeValue(thickness)}）：壳 / 板 / 膜只用 E、ν 与厚度，` +
        '缺厚度派生会失败。请到定义页给该面截面填厚度（米），或改用只导荷（behavior=none）。',
      'member.sectionId',
    ),
  )
}

function parseFramePairCoords(
  rawPoints: unknown,
  issues: StructEditIssue[],
  fieldBase = 'member.points',
): readonly [Point3, Point3] | undefined {
  if (!Array.isArray(rawPoints) || rawPoints.length !== 2) {
    issues.push(
      issue(
        'member-points-invalid',
        `框架构件必须有**两个**端点坐标（每个 [x, y, z]，米），实际 ${describeValue(rawPoints)}。`,
        fieldBase,
      ),
    )
    return undefined
  }
  const first: unknown = rawPoints[0]
  const second: unknown = rawPoints[1]
  if (!isPoint3(first)) {
    issues.push(
      issue(
        'member-points-invalid',
        `起点 ${describeValue(first)} 不是 3 个有限数（米）。`,
        `${fieldBase}[0]`,
      ),
    )
  }
  if (!isPoint3(second)) {
    issues.push(
      issue(
        'member-points-invalid',
        `终点 ${describeValue(second)} 不是 3 个有限数（米）。`,
        `${fieldBase}[1]`,
      ),
    )
  }
  if (isPoint3(first) && isPoint3(second)) {
    if (nodeKey(first) === nodeKey(second)) {
      issues.push(
        issue(
          'member-zero-length',
          `两端点重合（长度 0）：(${first.join(', ')}) 与 (${second.join(', ')}) 落在` +
            `同一节点容差 ${NODE_SNAP_TOLERANCE} m 内。构件必须有非零长度；` +
            '请点两个不同的位置，或先改用「节点」放置锚点。',
          fieldBase,
        ),
      )
      return undefined
    }
    return [first, second]
  }
  return undefined
}

/** 校验可点画构件种类（不在 list 里时收集 `member-kind-invalid`）。 */
function parseDrawableKind(
  raw: Record<string, unknown>,
  issues: StructEditIssue[],
): (typeof DRAWABLE_MEMBER_KINDS)[number] | undefined {
  const kind = raw['kind']
  if (typeof kind !== 'string' || !(DRAWABLE_MEMBER_KINDS as readonly string[]).includes(kind)) {
    issues.push(
      issue(
        'member-kind-invalid',
        `构件种类必须是 ${DRAWABLE_MEMBER_KINDS.join(' / ')} 之一，实际 ${describeValue(kind)}。` +
          '点画能造一维构件（框架 / 索，2 点）与二维构件（面，3 / 4 角点）；体块的创建与顶点编辑归 P5.1b / P6；' +
          '索是只受拉 + 几何非线性构件（只能在非线性静力求解），不是"释放了弯矩的框架"。',
        'member.kind',
      ),
    )
    return undefined
  }
  return kind as (typeof DRAWABLE_MEMBER_KINDS)[number]
}

/** 直接按已解析节点坐标校验构件几何（不经 v6 `points / corners / vertices` 投影）。 */
function validateDrawableGeometryCoords(
  kind: MemberKindV7,
  coords: readonly Point3[],
  fieldBase: string,
  issues: StructEditIssue[],
): boolean {
  if (kind === 'surface') {
    return parseSurfaceCorners(coords, memberLabel(undefined, 'surface'), issues, fieldBase) !== undefined
  }
  if (kind === 'frame' || kind === 'cable') {
    return parseFramePairCoords(coords, issues, fieldBase) !== undefined
  }
  return false
}

/** 校验并提取构件属性（截面 / 名称 / beta / offsets / releases / segments / surface / prestrain）。 */
function parseMemberAttributes(
  raw: Record<string, unknown>,
  validKind: MemberKindV7 | undefined,
  document: ProjectDocumentV8,
  issues: StructEditIssue[],
): Omit<MemberV8Definition, 'joints'> | undefined {
  if (hasOwn(raw, 'materialId')) {
    issues.push(
      issue(
        'member-material-removed',
        `v8 的构件没有 materialId（材料由截面的 parts 承载，ADR-0059 §3）；` +
          '收到 materialId 时不会静默忽略。请改截面的 part 材料，或复制一条新截面' +
          '（同几何、不同 part 材料）再改构件的 sectionId，然后删除该字段。',
        'member.materialId',
      ),
    )
  }

  const sectionId = raw['sectionId']
  const sectionFamily: 'frame' | 'surface' | 'solid' | 'cable' | undefined =
    validKind === 'surface'
      ? 'surface'
      : validKind === 'frame'
        ? 'frame'
        : validKind === 'solid'
          ? 'solid'
          : validKind === 'cable'
            ? 'cable'
            : undefined
  const sectionCollection =
    sectionFamily === 'surface'
      ? document.surfaceSections
      : sectionFamily === 'frame'
        ? document.frameSections
        : sectionFamily === 'solid'
          ? document.solidSections
          : sectionFamily === 'cable'
            ? document.cableSections
            : undefined
  const sectionLabel =
    sectionFamily === 'surface'
      ? '面截面'
      : sectionFamily === 'frame'
        ? '框架截面'
        : sectionFamily === 'cable'
          ? '索截面'
          : '体块截面'
  const sectionCollections = {
    frame: document.frameSections,
    surface: document.surfaceSections,
    solid: document.solidSections,
    cable: document.cableSections,
  } as const
  let surfaceSection: SurfaceSection | undefined
  if (sectionId === undefined) {
    issues.push(
      issue(
        'member-section-missing',
        `${memberLabel(undefined, validKind)} 没有 sectionId；v8 的构件不再有 materialId，` +
          'E / ν / ρ 全部来自截面（body 构件的材料来自 solidSections 的 materialId）。' +
          `请先建一条${sectionLabel}定义并指定给构件。`,
        'member.sectionId',
      ),
    )
  } else if (typeof sectionId !== 'string' || sectionId.length === 0) {
    issues.push(
      issue(
        'member-section-invalid',
        `截面 id 必须是非空字符串（如 sec-1），实际 ${describeValue(sectionId)}；` +
          'v8 的截面 id 是字符串，v7 的数字 id 已不再接受。',
        'member.sectionId',
      ),
    )
  } else if (sectionCollection !== undefined) {
    if (!sectionCollection.some((candidate) => candidate.id === sectionId)) {
      const otherFamily = (['frame', 'surface', 'solid', 'cable'] as const).find(
        (family) => family !== sectionFamily && sectionCollections[family].some((candidate) => candidate.id === sectionId),
      )
      if (otherFamily !== undefined) {
        issues.push(
          issue(
            'section-kind-mismatch',
            `截面 ${JSON.stringify(sectionId)} 属于另一族（${otherFamily}）：` +
              (sectionFamily === 'surface'
                ? '面构件只能引用面截面（surfaceSections）：框架截面只有 parts 几何、没有厚度。'
                : sectionFamily === 'solid'
                  ? '体块构件只能引用体块截面（solidSections）：唯一作用是指向材料。'
                  : sectionFamily === 'cable'
                    ? '索构件只能引用索截面（cableSections：材料 + 面积，无 I / J）。'
                    : '框架构件只能引用框架截面（frameSections）：面 / 体块 / 索截面派生不出 A/Iv/Iw/J。'),
            'member.sectionId',
          ),
        )
      } else {
        issues.push(
          issue(
            'member-section-missing',
            `截面 ${JSON.stringify(sectionId)} 不是当前文档里的${sectionLabel}（可能已被删除）。` +
              `可用${sectionLabel}：${
                sectionCollection.map((candidate) => `${JSON.stringify(candidate.id)} ${candidate.name}`).join('、') ||
                '（没有）'
              }。`,
            'member.sectionId',
          ),
        )
      }
    } else if (sectionFamily === 'surface') {
      surfaceSection = document.surfaceSections.find((candidate) => candidate.id === sectionId)
    }
  } else if (
    !(['frame', 'surface', 'solid', 'cable'] as const).some((family) =>
      sectionCollections[family].some((candidate) => candidate.id === sectionId),
    )
  ) {
    issues.push(
      issue(
        'member-section-missing',
        `截面 ${JSON.stringify(sectionId)} 不在当前文档里（可能已被删除）。`,
        'member.sectionId',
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

  const betaField = parseBetaField(raw, undefined, validKind, issues)
  const offsetsField = parseOffsetsField(raw, undefined, validKind, issues)
  const releasesField = parseReleasesField(raw, undefined, validKind, issues)
  const segmentsField = parseSegmentsField(raw, undefined, validKind, undefined, issues)
  const surfaceField = parseSurfaceField(raw, undefined, validKind, issues)
  const prestrainField = parsePrestrainField(raw, undefined, validKind, issues)

  let behavior: SurfaceBehavior = DEFAULT_SURFACE_BEHAVIOR
  if (surfaceField.kind === 'value' && surfaceField.value.behavior !== undefined) {
    behavior = surfaceField.value.behavior
  }
  if (validKind === 'surface') {
    const subject = memberLabel(undefined, 'surface')
    if (surfaceSection !== undefined) {
      surfaceSectionThicknessIssue(surfaceSection, subject, behavior, issues)
    }
  }

  if (issues.length > 0 || validKind === undefined || typeof sectionId !== 'string' || sectionId.length === 0) {
    return undefined
  }
  return {
    kind: validKind,
    sectionId,
    ...(surfaceField.kind === 'value' ? { surface: surfaceField.value } : {}),
    ...(typeof name === 'string' && name.trim() !== '' ? { name: name.trim() } : {}),
    ...(betaField.kind === 'value' ? { beta: betaField.value } : {}),
    ...(offsetsField.kind === 'value' ? { offsets: offsetsField.value } : {}),
    ...(releasesField.kind === 'value' ? { releases: releasesField.value } : {}),
    ...(segmentsField.kind === 'value' ? { segments: segmentsField.value } : {}),
    ...(prestrainField.kind === 'value' ? { prestrain: prestrainField.value } : {}),
  }
}

/** 更新几何时直接校验节点坐标与截面/行为耦合（不拼回 v6 构件再调 `parseMemberDefinition`）。 */
function validateMemberGeometryUpdate(
  previous: DocumentMemberV8,
  patch: Record<string, unknown>,
  document: ProjectDocumentV8,
  coords: readonly Point3[],
  fieldBase: string,
): readonly StructEditIssue[] {
  const issues: StructEditIssue[] = []
  if (!(DRAWABLE_MEMBER_KINDS as readonly string[]).includes(previous.kind)) {
    issues.push(
      issue(
        'member-kind-invalid',
        `构件种类必须是 ${DRAWABLE_MEMBER_KINDS.join(' / ')} 之一，实际 ${describeValue(previous.kind)}。`,
        'member.kind',
      ),
    )
    return issues
  }
  validateDrawableGeometryCoords(previous.kind, coords, fieldBase, issues)
  if (previous.kind === 'surface') {
    const surfaceValue = hasOwn(patch, 'surface')
      ? patch['surface'] === null
        ? undefined
        : (patch['surface'] as DocumentMemberV8['surface'])
      : previous.surface
    const behavior = surfaceValue?.behavior ?? DEFAULT_SURFACE_BEHAVIOR
    const sectionId = hasOwn(patch, 'sectionId') ? patch['sectionId'] : previous.sectionId
    const surfaceSection =
      typeof sectionId === 'string'
        ? document.surfaceSections.find((candidate) => candidate.id === sectionId)
        : undefined
    surfaceSectionThicknessIssue(surfaceSection, memberLabel(undefined, 'surface'), behavior, issues)
  }
  return issues
}

/**
 * 解析并校验**坐标输入**的 `member` 定义。**一次收集全部问题**，不在第一条就返回。
 *
 * 只给 {@link createMemberFromCoordinates} 使用；按 `joints` 建构件的
 * {@link createMemberWithJoints} 直接走 {@link parseMemberAttributes} + {@link validateDrawableGeometryCoords}。
 */
function parseMemberDefinition(
  raw: unknown,
  document: ProjectDocumentV8,
):
  | {
      readonly ok: true
      readonly attributes: Omit<MemberV8Definition, 'joints'>
      readonly geometry: readonly Point3[]
    }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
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

  const validKind = parseDrawableKind(raw, issues)
  let geometry: readonly Point3[] | undefined
  if (validKind === 'surface') {
    const rawPoints = raw['points']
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
      const corners = parseSurfaceCorners(rawCorners, memberLabel(undefined, 'surface'), issues)
      geometry = corners
      if (
        hasOwn(raw, 'points') &&
        Array.isArray(raw['points']) &&
        rawCornerSourceIsCornersField(raw) &&
        (raw['points'].length === 2 || raw['points'].length === 3 || raw['points'].length === 4)
      ) {
        const explicit = raw['points']
        if (explicit.length === 2 && corners !== undefined) {
          const first = explicit[0]
          const second = explicit[1]
          const anchors = surfaceAnchorsOf(corners)
          if (
            isPoint3(first) &&
            isPoint3(second) &&
            (nodeKey(first) !== nodeKey(anchors[0]) || nodeKey(second) !== nodeKey(anchors[1]))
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
    }
  } else if (validKind === 'frame' || validKind === 'cable') {
    geometry = parseFramePairCoords(raw['points'], issues)
  }

  const attributes = parseMemberAttributes(raw, validKind, document, issues)
  if (issues.length > 0 || geometry === undefined || attributes === undefined) {
    return { ok: false, issues }
  }
  return { ok: true, attributes, geometry }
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
 * 补丁只改**属性**：`kind`（种类）与几何（`joints`）都不在这里改。种类在创建
 * 时定下，改它会让同一批 joint 在杆系 / 面两种解释之间漂移；几何按 joint id
 * 走 `updateMemberWithJoints`，本函数不接受任何坐标字段。引用（`sectionId` /
 * `materialId`）在给出时校验存在性与类别；没给就沿用旧值。返回的补丁交给
 * `store.updateMemberV8(id, patch, 'patch')`，由它合并 + 校验 + 写入一条撤销命令。
 *
 * `releases` 两端都空（`{}` / `[]`）时写成"删除字段"，不写 `{ i: [], j: [] }`：
 * 后者与缺省在物理上等价、在 `inputHash` 上不等价。
 */
function parseMemberUpdate(
  raw: unknown,
  document: ProjectDocumentV8,
  previous: DocumentMemberV8,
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

  // 种类不可改：`kind` 已不在补丁字段集里，这里再拦一次是为了覆盖直接调用
  // 解析器的内部入口（工具 / 测试），错误码与 HTTP 入口保持同一份。
  if (hasOwn(raw, 'kind')) {
    return { ok: false, issues: [memberKindImmutableIssue()] }
  }
  // 种类是创建时定下的身份，补丁只改属性；几何引用（joints）由
  // `updateMemberWithJoints` 单独处理，绝不在这里按坐标重建。
  const effectiveKind: MemberKindV7 = previous.kind

  // ── sectionId：给了必须是存在的字符串 id（v8 三族）；null 不清空 ─────
  //
  // v8 构件**没有 materialId**：材料由截面 parts（或 SolidSection.materialId）
  // 承载，所以更新入口只收 sectionId。把面截面赋给框架构件在编辑入口就被拒绝，
  // 不留下「能存、求解才炸」的文档。
  const sectionFamily: 'frame' | 'surface' | 'solid' | 'cable' =
    effectiveKind === 'surface'
      ? 'surface'
      : effectiveKind === 'solid'
        ? 'solid'
        : effectiveKind === 'cable'
          ? 'cable'
          : 'frame'
  const sectionCollection =
    sectionFamily === 'surface'
      ? document.surfaceSections
      : sectionFamily === 'frame'
        ? document.frameSections
        : sectionFamily === 'cable'
          ? document.cableSections
          : document.solidSections
  const sectionLabel =
    sectionFamily === 'surface'
      ? '面截面'
      : sectionFamily === 'frame'
        ? '框架截面'
        : sectionFamily === 'cable'
          ? '索截面'
          : '体块截面'
  if (hasOwn(raw, 'sectionId')) {
    const value = raw['sectionId']
    if (typeof value !== 'string' || value.length === 0) {
      issues.push(
        issue(
          'member-section-invalid',
          `${sectionLabel} id 必须是非空字符串（如 sec-1），实际 ${describeValue(value)}；` +
            '想保持原值请省略该字段（不要传 null）。',
          'member.sectionId',
        ),
      )
    } else if (sectionCollection.every((candidate) => candidate.id !== value)) {
      const collections = {
        frame: document.frameSections,
        surface: document.surfaceSections,
        solid: document.solidSections,
        cable: document.cableSections,
      } as const
      const otherFamily = (['frame', 'surface', 'solid', 'cable'] as const).find(
        (family) => family !== sectionFamily && collections[family].some((candidate) => candidate.id === value),
      )
      issues.push(
        issue(
          otherFamily === undefined ? 'member-section-missing' : 'section-kind-mismatch',
          otherFamily === undefined
            ? `${sectionLabel} ${JSON.stringify(value)} 不在当前文档里（可能已被删除）。` +
              `可用${sectionLabel}：${sectionCollection.map((candidate) => `${JSON.stringify(candidate.id)} ${candidate.name}`).join('、') || '（没有）'}。`
            : `截面 ${JSON.stringify(value)} 属于另一族（${otherFamily}）；${sectionLabel}构件只能引用${sectionLabel}。`,
          'member.sectionId',
        ),
      )
    } else {
      patch['sectionId'] = value
    }
  }

  // 旧客户端 / 脚本仍可能带 materialId（v7 的字段）：显式拒绝，不静默忽略——
  // 静默忽略会让用户以为"同形状换材料"生效了，实际材料来自已有的 part。
  if (hasOwn(raw, 'materialId')) {
    issues.push(
      issue(
        'member-material-removed',
        `v8 的构件没有 materialId（材料由截面的 parts 承载，ADR-0059 §3）；` +
          '收到 materialId 时不会静默忽略。请改截面的 part 材料，或复制一条新截面' +
          '（同几何、不同 part 材料）再改构件的 sectionId，然后删除该字段。',
        'member.materialId',
      ),
    )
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
  const prestrainField = parsePrestrainField(raw, previous.id, effectiveKind, issues)
  if (prestrainField.kind === 'clear') patch.prestrain = undefined
  else if (prestrainField.kind === 'value') patch.prestrain = prestrainField.value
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
  let effectiveTaper: MemberTaperV8 | undefined = previous.taper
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
  // "参与刚度的壳 / 板 / 膜需要正厚度"这条组合规则。只在本次真的改了相关
  // 字段时检查，避免对旧文档里无关字段的既有瑕疵报派生噪音——入口的
  // `document-invalid` 守卫已经拦下自相矛盾的文档。
  //
  // 角点个数直接读 `previous.joints`：v7 的面构件只存 joint 引用（3 / 4 个），
  // 不需要再把坐标一个个查出来——`kind` 不可改，所以旧构件的角点个数就是
  // 改后构件的角点个数。
  const surfaceCornerCount =
    effectiveKind === 'surface' &&
    (previous.joints.length === 3 || previous.joints.length === 4)
      ? previous.joints.length
      : undefined
  if (surfaceCornerCount !== undefined) {
    let behavior: SurfaceBehavior
    if (surfaceField.kind === 'value') {
      behavior = surfaceField.value.behavior ?? DEFAULT_SURFACE_BEHAVIOR
    } else if (surfaceField.kind === 'clear') {
      behavior = DEFAULT_SURFACE_BEHAVIOR
    } else {
      const previousBehavior = previous.surface?.behavior
      behavior = isSurfaceBehavior(previousBehavior) ? previousBehavior : DEFAULT_SURFACE_BEHAVIOR
    }
    const nextSectionId = patch.sectionId ?? previous.sectionId
    const section = document.surfaceSections.find((candidate) => candidate.id === nextSectionId)
    if (section !== undefined && (hasOwn(raw, 'sectionId') || hasOwn(raw, 'surface'))) {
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

  // create 有两条几何来源（`joints` / 坐标）且要在**一次**文档读取里完成校验与
  // 写入；它单独一个实现（{@link createMember}）。这里在读取文档前直接分派，
  // 避免 create 走完本函数再读第二份深副本。
  if (action === 'create') return createMember(service, payload)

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

  const documentErrors = documentErrorsOf(document, service.validationRegistries?.())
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
    // 默认自动修正引用（本次行为变更）：荷载行 / 时程荷载一并删，编组成员关系
    // 随构件消失。只有**字面量 false** 才走显式拒绝（给确认对话框看清单）。
    const cascade = payload['cascade'] !== false
    let summary: MemberCascadeRemoval | undefined
    try {
      service.edit((store) => {
        const removed = store.removeMember(id, { cascade })
        if (cascadeRemovalHasContent(removed)) summary = removed
      })
    } catch (error) {
      return fail([issue('member-remove-failed', messageOf(error), 'id')])
    }
    return {
      ok: true,
      action,
      id,
      issues: documentIssuesAfter(service),
      ...(summary === undefined ? {} : { cascaded: summary }),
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
    // 种类是创建时定下的身份：`kind` 不在补丁字段集里，但错误必须可操作
    // （`member-kind-immutable`），不能退化成"未知字段"。
    const kindRejected = rejectMemberKindUpdate(rawUpdate)
    if (kindRejected !== undefined) return kindRejected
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
      // 未知字段显式拒绝：v7 的 store 入口已经拒绝拼错的键，HTTP 不能先把它们
      // 过滤掉再说"成功"——那正是"改了但没生效"的隐形问题。
      // `joints` 是本入口额外支持的几何键（走下面的 v7 分支），不属于补丁字段集。
      const unknown = unknownMemberUpdateFields(rawUpdate).filter((key) => key !== 'joints')
      if (unknown.length > 0) {
        return fail([
          issue(
            'member-field-unsupported',
            `不支持的构件字段：${unknown.join('、')}。` +
              `可用字段：${MEMBER_UPDATE_FIELDS.join('、')}、joints（节点 id 数组）。` +
              '拼错的键不会被静默忽略——否则你会以为改成功了，而文档其实没变。',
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
        // 属性补丁的键集与 v7 完全一致（几何键已在上面显式拒绝）；这里断言
        // 安全：`parseMemberUpdate` 只会返回属性键，store 仍会做 v7 入口校验。
        store.updateMemberV8(rawId, parsed.patch as MemberV8Patch, 'patch')
      })
    } catch (error) {
      return fail([issue('member-update-failed', messageOf(error), 'member')])
    }
    return { ok: true, action, id: rawId, issues: documentIssuesAfter(service) }
  }

  // 四个 action 在上面都已逐一 return（create 提前分派）；显式兜底让类型与
  // 运行时都不依赖"最后一个 if 恰好覆盖"的隐式假设。
  return fail([
    issue(
      'action-invalid',
      `action=${describeValue(action)} 不受支持；可用值：create / update / remove / translate。`,
      'action',
    ),
  ])
}

/* ─────────────────────────── 构件：批量编辑 ─────────────────────────── */

/**
 * `update_member` / `struct.update_members` 允许的补丁字段。
 *
 * 这份清单必须与 {@link parseMemberUpdate} 实际处理的键一致：写少一个键会让
 * 合法请求被拒，写多一个键会让不支持的字段被静默忽略（工具层要求"不支持的
 * 字段显式错误"）。两边放在同一文件里，改一处时另一处就在眼前。
 *
 * **`kind` 不在其中**：构件种类决定几何语义（框架两个端点 / 面 3–4 个角点、
 * 释放只对框架、面行为只对面），`frame ↔ surface` 之间没有无损的补丁写法。
 * 给了 `kind` 走 {@link memberKindImmutableIssue} 的专用错误，提示删后重建。
 *
 * `taper` / `taperSegments` 在 P166 起纳入：两者只影响框架，且与 `segments`
 * 的冲突规则、桩号引用校验都在 {@link parseMemberUpdate} 里统一处理。
 */
export const MEMBER_UPDATE_FIELDS = [
  'sectionId',
  'name',
  'beta',
  'offsets',
  'releases',
  'segments',
  'surface',
  'taper',
  'taperSegments',
  // 索的预应变（P4-A，无量纲 ε0；负 = 预张）。非索构件带它会报
  // `prestrain-not-applicable`，不会静默忽略。
  'prestrain',
] as const

/** 一个补丁对象里**不被支持**的字段名（按出现顺序；不是对象时返回空数组）。 */
export function unknownMemberUpdateFields(value: unknown): readonly string[] {
  if (!isRecord(value)) return []
  const allowed = MEMBER_UPDATE_FIELDS as readonly string[]
  // `materialId` 不放进"未知字段"：v8 删掉构件级材料后，它需要一个专门、
  // 可操作的错误码（`member-material-removed`）告诉调用方材料去哪了；
  // 混进"拼错的键"里只会让人以为是自己拼错了。检查在
  // {@link parseMemberAttributes} 里，先于本函数的调用方进入 store。
  return Object.keys(value).filter((key) => !allowed.includes(key) && key !== 'materialId')
}

/**
 * 解析批量请求的 `ids`：正整数、非空、不重复，一次列全问题。
 *
 * `noun` 只影响错误文案（构件 / 节点）：两种批量删除的 id 规则完全一样，
 * 分开实现会让"节点允许重复、构件不允许"这类口径迟早分叉。
 */
function parseBatchMemberIds(
  raw: unknown,
  noun = '构件',
): { readonly ok: true; readonly ids: readonly number[] } | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      issues: [
        issue(
          'ids-invalid',
          `批量编辑需要非空 ids 数组（正整数${noun} id），实际 ${describeValue(raw)}。`,
          'ids',
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const ids: number[] = []
  const seen = new Set<number>()
  for (const [index, candidate] of raw.entries()) {
    if (!isEntityId(candidate)) {
      issues.push(
        issue(
          'id-invalid',
          `ids[${index}]=${describeValue(candidate)} 不是正整数${noun} id。`,
          `ids[${index}]`,
        ),
      )
      continue
    }
    if (seen.has(candidate)) {
      issues.push(
        issue(
          'ids-duplicate',
          `ids[${index}]=${candidate} 与同一批的另一条重复：一次编辑里同一个${noun}只能出现一次。`,
          `ids[${index}]`,
        ),
      )
      continue
    }
    seen.add(candidate)
    ids.push(candidate)
  }
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, ids }
}

/** 本次删除是否顺带移除了引用（决定响应里是否带 `cascaded` 字段）。 */
function cascadeRemovalHasContent(summary: MemberCascadeRemoval | undefined): boolean {
  if (summary === undefined) return false
  return (
    summary.patternLoads.length +
      summary.timeSeriesLoads.length +
      (summary.groups?.length ?? 0) +
      (summary.rigidLinks?.length ?? 0) >
    0
  )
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
  // 先于"未知字段"检查：kind 已被移出补丁字段集，但它的拒绝必须可操作。
  const kindRejected = rejectMemberKindUpdate(rawMember)
  if (kindRejected !== undefined) return kindRejected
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

  const removedGeometry = REMOVED_MEMBER_GEOMETRY_FIELDS.filter(
    (key) => rawMember[key] !== undefined,
  )
  if (removedGeometry.length > 0) return fail([legacyGeometryIssue(removedGeometry)])

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document, service.validationRegistries?.())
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
      // 批量补丁只含属性键（几何键已在入口拒绝）；断言安全：store 仍会做 v7
      // 入口校验，`MemberV8Patch` 与属性键集一一对应。
      store.updateMemberPatchesV8(updates as unknown as { id: number; patch: MemberV8Patch }[])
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
  const documentErrors = documentErrorsOf(document, service.validationRegistries?.())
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
    // 先于"未知字段"检查（理由同 membersRequest）：kind 的拒绝要可操作。
    if (hasOwn(rawMember, 'kind')) {
      issues.push({ ...memberKindImmutableIssue(), field: `updates[${index}].member.kind` })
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
      store.updateMemberPatchesV8(updates as unknown as { id: number; patch: MemberV8Patch }[])
    })
  } catch (error) {
    return fail([issue('members-update-failed', messageOf(error), 'updates')])
  }
  return { ok: true, action: 'update', ids, issues: documentIssuesAfter(service) }
}

/**
 * 反转一批构件的节点顺序（面角点绕序 / 框架与索的 i→j）。
 *
 * 这是“反转局部轴 / 反转连接”两个界面按钮的共同服务端动作：
 *  - 面：反转 `joints`，局部法向 `w` 与面内 `u` 反向；
 *  - 框架 / 索：i ↔ j；端部释放、刚臂偏移、塑性铰跟着换端（变截面桩号反序），
 *    因此物理端条件不因“为了改局部轴”而被悄悄挪到另一端；
 *  - 所有构件在一条 `updateMembersV8` 命令里写入 = 一条撤销步；
 *  - 任一 id 不存在、或构件是 link / solid，整批拒绝、零写入。
 */
export function membersReverseRequest(
  service: StructEditService,
  payload: unknown,
): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const idResult = parseBatchMemberIds(payload['ids'])
  if (!idResult.ok) return fail(idResult.issues)
  const ids = idResult.ids

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document, service.validationRegistries?.())
  if (documentErrors.length > 0) {
    return fail([
      issue(
        'document-invalid',
        `当前文档有 ${documentErrors.length} 个 error，反转节点顺序会叠加在不自洽的模型上；` +
          '请先修好（定义页 / 文件页的问题清单）。',
        'document',
      ),
      ...documentErrors,
    ])
  }

  const memberById = new Map(document.members.map((member) => [member.id, member] as const))
  const issues: StructEditIssue[] = []
  const updates: MemberV8Update[] = []
  for (const id of ids) {
    const member = memberById.get(id)
    if (member === undefined) {
      issues.push(
        issue('member-not-found', `构件 id ${id} 不在当前文档中，可能已被删除。`, 'ids'),
      )
      continue
    }
    if (member.kind !== 'frame' && member.kind !== 'cable' && member.kind !== 'surface') {
      issues.push(
        issue(
          'member-reverse-kind-unsupported',
          `构件 #${id}（${member.kind}）不能反转节点顺序：` +
            '只支持框架、索和面（link / solid 的端序 / 顶点序语义不同）。',
          'ids',
        ),
      )
      continue
    }
    try {
      updates.push({ id, definition: reverseMemberV8Definition(member) })
    } catch (error) {
      issues.push(issue('member-reverse-failed', messageOf(error), 'ids'))
    }
  }
  if (issues.length > 0) return fail(issues)

  try {
    service.edit((store) => {
      // 整批整体替换 + 端点荷载同步：一次事务、一条命令、一次派生，撤销一次
      // 回到反转前（ADR-0076 F-18）。
      store.transaction('反转构件节点顺序', (inner) => {
        inner.updateMembersV8(updates)
        const selected = new Set(ids)
        // 梯形线荷载的 i/j 端集度随构件端序交换；均布（无 q2 或 q2 === q）
        // 不需要改。
        for (const pattern of inner.patternsV8()) {
          for (const [loadIndex, load] of pattern.loads.entries()) {
            if (load.kind !== 'line' || !selected.has(load.member)) continue
            if (load.q2 === undefined || load.q2 === load.q) continue
            inner.updateLoadV7(pattern.id, loadIndex, { ...load, q: load.q2, q2: load.q })
          }
        }
        // 旧文档的时程荷载锚在构件端点上，端序反转后必须把 target.end 跟着
        // 交换；否则荷载会静默作用到另一物理端。
        for (const loadCase of inner.cases()) {
          if (loadCase.type !== 'time-history') continue
          const spec = loadCase.spec
          const loads = spec.loads
          if (loads === undefined || loads.length === 0) continue
          let changed = false
          const swapped = loads.map((load) => {
            const target = load.target
            if (target === undefined || !selected.has(target.member)) return load
            changed = true
            const end: 'i' | 'j' = target.end === 'i' ? 'j' : 'i'
            return {
              ...load,
              target: { ...target, end },
            }
          })
          if (changed) {
            inner.updateCase(loadCase.name, {
              ...loadCase,
              spec: { ...spec, loads: swapped },
            })
          }
        }
      })
    })
  } catch (error) {
    return fail([issue('members-reverse-failed', messageOf(error), 'ids')])
  }
  return { ok: true, action: 'reverse', ids, issues: documentIssuesAfter(service) }
}

/**
 * **按 id 批量删除构件**（AI 工具 `struct.delete_members` 的端点）。
 *
 * 与单条删除同一套 store 原语（`store.removeMembers`）。**缺省自动修正引用**
 * （本次行为变更）：构件级荷载行 / 时程荷载行一并删除，构件侧的编组成员关系
 * 随构件消失并计入 `cascaded`；`cascade:false` 才走旧的"列出引用并整批拒绝"。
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
  // 默认自动修正引用；只有**字面量 false** 才走显式拒绝（"false" / 0 不改变默认）。
  const cascade = payload['cascade'] !== false

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document, service.validationRegistries?.())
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
      // 批量原语返回汇总的级联清单（按输入 id 顺序、每根内部按文档顺序），
      // 直接作为响应里的 `cascaded`；拒绝模式下能删成功说明没有引用，汇总为空。
      const summary = store.removeMembers(ids, { cascade })
      if (cascadeRemovalHasContent(summary)) cascaded = summary
    })
  } catch (error) {
    // 批量原语校验失败时还没写任何字段（失败不占撤销步）：响应里不报"删了几根"，
    // 界面据此显示"整批回滚"，而不是"删了前几根"这种不存在的中间态。
    return fail([issue('members-remove-failed', messageOf(error), 'ids')])
  }
  // 只有真的移除了引用才带 `cascaded`（空汇总不出现该字段）。
  return {
    ok: true,
    action: 'remove',
    ids,
    issues: documentIssuesAfter(service),
    ...(cascaded === undefined ? {} : { cascaded }),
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
    return { ok: false, issues: current.result.issues }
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
  // 引用清单**平铺**在响应顶层（patternLoads / timeSeriesLoads / total）：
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
  if (!current.ok) return { ok: false, issues: current.result.issues }
  const document = current.document
  // 一次建索引：存在性判断 O(1)，不再对每个 id 各做一次 `members.some(...)`。
  const byId = new Map(document.members.map((member) => [member.id, member]))
  const missing = idResult.ids.filter((id) => !byId.has(id))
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
  // 一次文档扫描给整批 id 建引用桶（与单条同一套 `collectMemberReferences` 口径）。
  const reports = collectMemberReferencesMany(document, new Set(idResult.ids))
  const entries = idResult.ids.map((id) => {
    // `missing` 已保证存在；`byId.get` 的这一层判空只是类型收窄，不改变语义。
    const member = byId.get(id)
    const kind = typeof member?.kind === 'string' ? member.kind : 'unknown'
    const report = reports.get(id) ?? {
      memberId: id,
      patternLoads: [],
      timeSeriesLoads: [],
      total: 0,
    }
    return {
      member: {
        id,
        kind,
        ...(typeof member?.name === 'string' ? { name: member.name } : {}),
      },
      ...report,
    }
  })
  return { ok: true, entries }
}

/* ─────────────────────────── 节点：请求 ─────────────────────────── */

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
    const previewSource = previewDocument(service)
    if (!previewSource.ok) return previewSource.result
    let preview: TransformPreview
    try {
      // 断言说明：命令来自运行时 JSON，字段级校验在 `previewTransform` 内部
      // 完成；这里断言成命令类型只为匹配签名，不因此跳过校验。
      preview = previewTransform(previewSource.document, command as unknown as TransformCommand)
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
      preview = previewClone(previewSource.document, command as unknown)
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
      preview = previewArray(previewSource.document, command as unknown)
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
      preview = previewMirrorCopy(previewSource.document, command as unknown)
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

/* ─────────────────────────── 节点局部坐标系：请求 ─────────────────────────── */

/** 局部轴的三行名（与 `LocalAxes` 的键、`joint-csys-*` 的文案逐字一致）。 */
const LOCAL_AXES_ROWS = ['x', 'y', 'z'] as const

/**
 * 严格解析一个节点局部坐标系：**形状**（x/y/z 各 3 个有限数）与**几何**
 * （单位、正交、右手）都在这里裁决，一次列全部问题、并指明坏在哪一行/哪个分量。
 *
 * 为什么几何也在这里查：store 入口守卫会拒绝非单位/左手基，但错误是整条一句话
 * （`joint-update-failed`），属性面板没法把红框打在具体分量上。这里用与数据层
 * **同一份**判定（`localAxesResiduals` + `LOCAL_AXES_TOLERANCE`）提前给出
 * 逐行问题；两层容差不同会造出"端点拒绝、store 接受"的分裂结论。
 */
function parseLocalAxes(
  raw: unknown,
  prefix: string,
):
  | { readonly ok: true; readonly axes: LocalAxes }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'joint-csys-invalid',
          `节点局部坐标系 csys 必须是对象 { x: [3], y: [3], z: [3] }` +
            `（三行 = 局部 x/y/z 在全局中的方向余弦），实际 ${describeValue(raw)}。`,
          prefix,
        ),
      ],
    }
  }

  const issues: StructEditIssue[] = []
  const unknownKeys = Object.keys(raw).filter(
    (key) => !(LOCAL_AXES_ROWS as readonly string[]).includes(key),
  )
  if (unknownKeys.length > 0) {
    issues.push(
      issue(
        'joint-csys-unknown-field',
        `csys 含未知字段 ${unknownKeys.map((key) => JSON.stringify(key)).join('、')}；` +
          '只允许 x / y / z 三行（每行 3 个方向余弦）。',
        prefix,
      ),
    )
  }

  const rows = new Map<(typeof LOCAL_AXES_ROWS)[number], [number, number, number]>()
  for (const name of LOCAL_AXES_ROWS) {
    const row: unknown = raw[name]
    if (!Array.isArray(row) || row.length !== 3) {
      issues.push(
        issue(
          'joint-csys-invalid',
          `csys.${name} 必须是长度 3 的数值数组（局部 ${name} 轴在全局 X/Y/Z 上的` +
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
          'joint-csys-invalid',
          `csys.${name}[${badIndex}] 不是有限数值（实际 ${describeValue(row[badIndex])}）：` +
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
        issue('joint-csys-invalid', 'csys 必须同时给出 x / y / z 三行。', prefix),
      ],
    }
  }
  const axes: LocalAxes = { x, y, z }
  const residuals = localAxesResiduals(axes)

  const nonUnit = LOCAL_AXES_ROWS.map((name, index) => ({
    name,
    // `norms` 恒为三元组；`?? NaN` 只是 `noUncheckedIndexedAccess` 下的显式出口，
    // 真走到它时比较恒假、不会静默放行。
    norm: residuals.norms[index] ?? Number.NaN,
  })).filter((row) => Math.abs(row.norm - 1) > LOCAL_AXES_TOLERANCE)
  for (const row of nonUnit) {
    issues.push(
      issue(
        'joint-csys-not-unit',
        `csys.${row.name} 不是单位向量（长度 ${String(row.norm)}；判据 ` +
          `|‖r‖−1| > ${LOCAL_AXES_TOLERANCE}）：方向余弦必须归一化，` +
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
    if (Math.abs(pair.dot) > LOCAL_AXES_TOLERANCE) {
      issues.push(
        issue(
          'joint-csys-not-orthogonal',
          `csys 的 ${pair.label} = ${String(pair.dot)}（判据 ` +
            `|dot| > ${LOCAL_AXES_TOLERANCE}）：三行必须两两垂直，` +
            '否则三个局部自由度会互相耦合。',
          `${prefix}.${pair.field}`,
        ),
      )
    }
  }

  if (residuals.determinant <= LOCAL_AXES_TOLERANCE) {
    issues.push(
      issue(
        'joint-csys-left-handed',
        `csys 不是右手单位基：det = ${String(residuals.determinant)}（判据 ` +
          `det ≤ ${LOCAL_AXES_TOLERANCE}；右手基为 +1、左手为 −1）。` +
          '请交换 y / z 两行或把某一行取反后重新核对。',
        prefix,
      ),
    )
  }

  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, axes }
}

/* ─────────────────────────── 编组：请求 ─────────────────────────── */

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
  // v7 硬切：编组写入口只读 v8 文档；旧的 `nodeRefs`（按坐标引用节点）已删除。
  if (payload['nodeRefs'] !== undefined) {
    return fail([groupNodeRefsRemovedIssue('nodeRefs')])
  }
  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document, service.validationRegistries?.())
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
    const jointIds = parseGroupJointIds(payload['jointIds'], document)
    if (!jointIds.ok) return fail(jointIds.issues)
    const selectionIssues = groupSelectionV7Issues(document, memberIds.ids, linkIds.ids)
    if (selectionIssues.length > 0) return fail(selectionIssues)
    let createdId = 0
    try {
      service.edit((store) => {
        store.transaction(`新建编组 ${parsed.definition.name}`, (transactionStore) => {
          createdId = transactionStore.addGroupV8(
            withGroupJointIds(parsed.definition, jointIds.jointIds),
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
    const created = currentDocument(service)
    const v7Group = created.ok
      ? created.document.groups.find((candidate) => candidate.id === createdId)
      : undefined
    const parts = groupReferenceParts({
      members: memberIds.ids.length,
      links: linkIds.ids.length,
      nodes: jointIds.jointIds?.length ?? 0,
    })
    return groupSuccess(
      service,
      action,
      createdId,
      [`已新建编组「${parsed.definition.name}」` + (parts === '' ? '' : `，并加入 ${parts}`)],
      { jointIds: v7Group?.jointIds ?? [] },
    )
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
    // 反向引用保护：施工阶段按组激活 / 拆除引用着这个组时拒绝删除。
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
    const jointIds = parseGroupJointIds(payload['jointIds'], document)
    if (!jointIds.ok) return fail(jointIds.issues)
    // 请求省略 jointIds = 不改节点成员，沿用当前集合（不是清空）。
    const nextJointIds = jointIds.jointIds ?? group.jointIds
    try {
      service.edit((store) => {
        store.updateGroupV8(id, withGroupJointIds(parsed.definition, nextJointIds))
      })
    } catch (error) {
      return fail([issue('group-update-failed', messageOf(error), 'group')])
    }
    return groupSuccess(service, action, id, [], { jointIds: nextJointIds ?? [] })
  }

  // assign / unassign：构件 / 连接 / 节点（joint id）三类成员，一条事务 = 一步撤销。
  const memberIds = parseGroupMemberIds(payload['memberIds'], { required: false })
  if (!memberIds.ok) return fail(memberIds.issues)
  const linkIds = parseGroupLinkIds(payload['linkIds'], document)
  if (!linkIds.ok) return fail(linkIds.issues)
  const jointIds = parseGroupJointIds(payload['jointIds'], document)
  if (!jointIds.ok) return fail(jointIds.issues)
  const wanted = jointIds.jointIds ?? []
  if (memberIds.ids.length === 0 && linkIds.ids.length === 0 && wanted.length === 0) {
    return fail([emptyGroupMembersIssue('memberIds / linkIds / jointIds')])
  }
  const selectionIssues = groupSelectionV7Issues(document, memberIds.ids, linkIds.ids)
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
  const after = currentDocument(service)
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

/**
 * 施工阶段对某个显式编组的引用（删组前的反向引用检查）。
 *
 * 与校验器 `stage-group-missing` 同一份口径（按 `activateGroups` /
 * `deactivateGroups` 里的 id），但这里是**删除入口的守卫**：校验器只回答
 * "文档现在坏了"，守卫要回答"这一步会弄坏哪里"。畸形阶段按"读不到引用"
 * 处理、继续扫下一条——删组不该被一份坏文档卡成 TypeError。
 */
function groupStageReferences(
  document: ProjectDocumentV8,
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
  const loadCases: readonly ProjectDocumentV8['loadCases'][number][] = Array.isArray(document.loadCases)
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
  let snapshot: ProjectDocumentV8 | undefined
  let documentError: string | undefined
  try {
    snapshot = service.document()
  } catch (error) {
    documentError = messageOf(error)
  }
  const groupMembers =
    snapshot === undefined
      ? []
      : snapshot.members.filter((member) =>
          Array.isArray(member.groupIds) ? member.groupIds.includes(id) : false,
        )
  // v7：Link 也在 members 里（`kind:'link'`），构件 / 连接按 kind 分开计数；
  // 节点成员直接读组侧 `jointIds`（v6 的坐标 `nodeRefs` 已删除）。
  const memberCount = groupMembers.filter((member) => member.kind !== 'link').length
  const linkCount = groupMembers.filter((member) => member.kind === 'link').length
  const nodeCount =
    v7 !== undefined
      ? (v7.jointIds ?? []).length
      : snapshot === undefined
        ? 0
        : (snapshot.groups.find((group) => group.id === id)?.jointIds ?? []).length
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
 * （create / update / assign·unassign）只接受 v8 文档（`document()` 是唯一出口）：
 *
 *  - 建组：`store.addGroupV7`（+ 同一事务里写构件 / 连接 / 节点成员）；
 *  - 改组：`store.updateGroupV7`，**保留**已有 `jointIds`（改名不能顺手清成员）；
 *  - 加 / 移除成员：`updateGroupV7` 改节点集合 + `updateMemberV7` 改构件侧
 *    `groupIds`，同一个 `transaction` 里提交 = 一步撤销。
 *
 * 客户端只发 `jointIds`，请求体里出现 `nodeRefs` 一律 4xx（v6 编辑视图已删除）。
 * ─────────────────────────────────────────────────────────────────── */

/**
 * 解析请求体里的 `jointIds`（可省略；给了就必须是正整数节点编号数组）。
 *
 * 节点成员是**集合**语义：去重并按 id 升序（同组成员不应因请求顺序不同而
 * 产生不同的文档）。扫描骨架与构件 / 连接 / 变换目标共用 `parseEntityIdList`，
 * 错误码与文案仍按编组端点的契约逐项给出。
 */
function parseGroupJointIds(
  raw: unknown,
  document: ProjectDocumentV8,
  field = 'jointIds',
):
  | { readonly ok: true; readonly jointIds: readonly number[] | undefined }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (raw === undefined) return { ok: true, jointIds: undefined }
  const jointById = new Map(document.joints.map((joint) => [joint.id, joint] as const))
  const parsed = parseEntityIdList<StructEditIssue>(raw, {
    field,
    exists: (id) => jointById.has(id),
    duplicates: 'dedupe',
    allowEmpty: true,
    onNotArray: (value) =>
      issue(
        'group-joint-ids-invalid',
        `${field} 必须是节点 id 数组（实际 ${describeValue(value)}）；` +
          'v7 的节点成员按 joint id 引用，不再按坐标（nodeRefs）。',
        field,
      ),
    onInvalid: (candidate, index) =>
      issue(
        'group-joint-id-invalid',
        `${field}[${index}]=${describeValue(candidate)} 不是正整数节点编号；` +
          '请使用文档里已有的 joint id（GET /api/struct/joints 可查）。',
        `${field}[${index}]`,
      ),
    onMissing: (id, index) =>
      issue(
        'joint-not-found',
        `${field}[${index}] 引用的节点 ${id} 不在当前文档中，可能已被删除；` +
          '请先建点（POST /api/struct/joints），或从 jointIds 里删掉它。',
        `${field}[${index}]`,
      ),
  })
  if (!parsed.ok) return parsed
  return { ok: true, jointIds: parsed.ids }
}

/** v7 编组定义 + 节点成员（joint id）；空数组 = 没有节点成员（合并成省略字段）。 */
function withGroupJointIds(
  definition: Omit<GroupV7, 'id'>,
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
  document: ProjectDocumentV8,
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
  const group = tx.getGroupV8(groupId)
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
    tx.updateGroupV8(groupId, withGroupJointIds(group, nextJoints))
  }
  // 逐根 updateMemberV8 在事务里每根都会调用 #refreshAfterV7MemberEdit →
  // 全量 derive()：选中 400 根约 24 s，选满 2000 根会更久。成员关系只是
  // groupIds 补丁，批量入口同样在全量校验后写一次、只派生一次。
  const patches: {
    readonly id: number
    readonly patch: { readonly groupIds: readonly number[] | null }
  }[] = []
  for (const [ids, label] of [
    [selection.memberIds, '构件'],
    [selection.linkIds, '连接'],
  ] as const) {
    for (const memberId of ids) {
      const member = tx.memberV8(memberId)
      if (member === undefined) {
        throw new Error(
          `编组 ${groupId} 要${present ? '加入' : '移除'}的${label} #${memberId} 不存在：` +
            '请刷新模型树，或改用当前文档里的构件 / 连接 id。',
        )
      }
      const nextGroupIds = withGroupIdInList(member.groupIds, groupId, present)
      // `null` = 删除该可选字段（空集合不写），与 v6 成员关系的规范化一致。
      patches.push({
        id: memberId,
        patch: { groupIds: nextGroupIds.length === 0 ? null : nextGroupIds },
      })
    }
  }
  if (patches.length > 0) tx.updateMemberPatchesV8(patches)
}

/** 新建编组：默认 `membership: 'explicit'`、`kind: 'group'`（自由标签）。 */
function parseGroupCreate(
  raw: unknown,
):
  | { readonly ok: true; readonly definition: Omit<GroupV7, 'id'> }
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
  // v7 硬切：节点成员按 joint id（`jointIds`）引用；请求体里无论出现在顶层
  // 还是嵌套在 `group` 里的 `nodeRefs`（坐标）都显式拒绝，不能静默忽略——
  // 静默丢掉坐标成员会让用户以为节点已经进组。
  if (Object.hasOwn(raw, 'nodeRefs')) {
    issues.push(groupNodeRefsRemovedIssue('group.nodeRefs'))
  }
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
  previous: GroupV7,
):
  | { readonly ok: true; readonly definition: Omit<GroupV7, 'id'> }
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
  // 嵌套的 `group.nodeRefs`（v6 坐标成员）同样显式拒绝：`groupV7DefinitionOf`
  // 只写 `jointIds`，若在这里静默解析再丢掉，请求会"成功但节点成员没进组"。
  if (has('nodeRefs')) {
    issues.push(groupNodeRefsRemovedIssue('group.nodeRefs'))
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
      attributes,
    },
  }
}

/**
 * v6 `nodeRefs`（按坐标引用节点）被删除后的统一拒绝。
 *
 * 顶层与嵌套（`group.nodeRefs`）共用同一错误码与文案：两条入口的处置必须一致，
 * 否则"顶层被拒、嵌套成功"会留下一个看似成功、实际没有节点成员的编组。
 */
function groupNodeRefsRemovedIssue(field: string): StructEditIssue {
  return issue(
    'legacy-v6-edit-removed',
    '编组的 nodeRefs（按坐标引用节点）已删除：v7 的节点成员按 **jointIds**（节点 id）引用；' +
      '请把 nodeRefs 换成 POST /api/struct/joints 返回的 id。',
    field,
  )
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
  document: ProjectDocumentV8,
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
  // v7 里连接是 members 中 kind:'link' 的条目（与构件共用 groupIds）。
  const existing = new Set(
    document.members.filter((member) => member.kind === 'link').map((member) => member.id),
  )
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

/* ─────────────────────── 刚性连接（P5.2 / ADR-0040）─────────────────────── */

/**
 * 处理一次刚性连接编辑（create / update / remove）。
 *
 * 与支座端点同一套流程：文档先自检、`service.edit()` 可撤销、成功后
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
  document: ProjectDocumentV8,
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
  const documentErrors = documentErrorsOf(document, service.validationRegistries?.())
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
  const existing = document.rigidLinks ?? []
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
      service.edit((store) => store.removeRigidLinkV7(id))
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
    if (
      isRecord(rawPatch) &&
      Object.keys(rawPatch).every((key) =>
        (['masterJoint', 'slaveJoint', 'dofs', 'name'] as readonly string[]).includes(key),
      )
    ) {
      const existingV7 = (document.rigidLinks ?? []).find((candidate) => candidate.id === id)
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
      const parsedV7 = parseRigidLinkV7(merged, document, 'patch')
      if (!parsedV7.ok) {
        return {
          ok: false,
          issues: [...parsedV7.issues],
          ...(parsedV7.jointMissing ? { status: 404 as const } : {}),
        }
      }
      try {
        service.edit((store) => store.updateRigidLinkV8(id, parsedV7.definition))
      } catch (error) {
        return fail([issue('update-rigid-link-failed', messageOf(error), 'patch')])
      }
      return { ok: true, action, id, issues: documentIssuesAfter(service), ...derivedWarningsAfter(service) }
    }
    // v7 硬切：补丁只接受 joint id（masterJoint / slaveJoint）；旧 positions 已删除。
    return fail([
      issue(
        'legacy-v6-edit-removed',
        '刚性连接的 patch 只接受 masterJoint / slaveJoint（节点 id）；' +
          'positions 坐标锚点已删除，请改用节点编号。',
        'patch',
      ),
    ])
  }

  // v7 create：请求体带 masterJoint / slaveJoint（顶层或 `rigidLink` 包装）。
  const rawRigidLink = isRecord(payload['rigidLink']) ? payload['rigidLink'] : payload
  if (rawRigidLink['masterJoint'] === undefined && rawRigidLink['master'] !== undefined) {
    return fail([
      issue(
        'legacy-v6-edit-removed',
        '刚性连接的旧坐标锚点（master / slave / positions）已删除：请改用 masterJoint / slaveJoint（节点 id）。',
        'rigidLink',
      ),
    ])
  }
  const parsedV7 = parseRigidLinkV7(rawRigidLink, document, 'rigidLink')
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
      createdId = store.addRigidLinkV8(parsedV7.definition)
    })
    return { ok: true, action, id: createdId, issues: documentIssuesAfter(service), ...derivedWarningsAfter(service) }
  } catch (error) {
    return fail([issue('create-rigid-link-failed', messageOf(error), 'rigidLink')])
  }
}


/* ═══════════════════════ v7 joints 编辑端点（Phase 7） ═══════════════════════
 *
 * 编辑路径从 v6 形状（`points / corners / vertices`、`{member,end}` 支座、
 * `nodeRefs` 编组）硬切到 **v7 joints**（旧形状请求一律 4xx）：
 *
 *   GET    /api/struct/joints            节点清单（坐标 + 引用数）
 *   POST   /api/struct/joints            批量建点 `{ coords:[[x,y,z]...], snap?:false }`
 *   PATCH  /api/struct/joints/:id        节点属性补丁 `{ name?, coords?, csys?, support?, mass? }`
 *   DELETE /api/struct/joints/:id        删除（仍有引用 → 409 + 引用清单）
 *   POST   /api/struct/joints/join       合并 `{ target, source }`
 *   POST   /api/struct/joints/:id/split  拆分（同坐标多身份）
 *
 * 这些端点直接读写 store 的 v8 文档（`addJoints` / `updateJoint` /
 * `removeJoint` / `joinJoints` / `splitJoint`），**不经过 `toV7PreservingJoints`
 * 整份换算**——10 万构件上一次编辑不再先花约 1 s 重建 joints 表。
 * ══════════════════════════════════════════════════════════════════════════ */

/** 一个 v7 节点（端点响应里的形状）。 */
export interface JointV7Info {
  readonly id: number
  readonly coords: Point3
  readonly name?: string
  /** 节点局部坐标系（三行方向余弦）；缺省 = 全局轴。 */
  readonly csys?: LocalAxes
  /** 节点支座属性；缺省 = 自由节点（ADR-0057：支座不再是独立实体）。 */
  readonly support?: JointSupport
  /** 节点附加集中质量（6 分量，kg / kg·m²）；缺省 = 无附加质量。 */
  readonly mass?: SixDof
  /** 本次请求是否**新建**了它（`false` = 1 µm 内吸附复用了已有节点）。 */
  readonly created?: boolean
  /** 引用它的文档实体数（构件端点 / 内部连接点 / 荷载 / 编组 / 刚性连接）。 */
  readonly references?: number
}

/** 一个 v7 构件（响应里的拓扑形状）。 */
export interface MemberV7Info {
  readonly id: number
  readonly kind: string
  readonly joints: readonly number[]
  readonly name?: string
  /** Link 专用：引用的 Link 属性 id（v10）。 */
  readonly linkPropertyId?: string
  /** Link 专用：兼容简写刚度（仅在没有 linkPropertyId 时生效）。 */
  readonly stiffness?: readonly number[]
  /** Link 专用：绕局部 1 轴的转角（弧度）。 */
  readonly beta?: number
  /** Link 专用：显式局部轴（零长 / 落地 Link）。 */
  readonly linkAxes?: { readonly x: readonly number[]; readonly y: readonly number[] }
  /** Link 专用：1-joint 落地 Link（j 端接地）。 */
  readonly linkGround?: boolean
}

/** joints 端点的编辑动作。 */
export type JointsEditAction = 'create' | 'update' | 'move' | 'remove' | 'join' | 'split'

/** `POST/PATCH/DELETE/BATCH /api/struct/joints*` 的结果。 */
export type JointsEditResult =
  | {
      readonly ok: true
      readonly action: JointsEditAction
      readonly joints: readonly JointV7Info[]
      /** `move` / `remove` / `split` 的目标节点 id。 */
      readonly id?: number
      /**
       * 批量编辑（删除 / 属性指定）涉及的节点 id（顺序同请求、已去重）。
       * 单条编辑不出现本字段。
       * 与构件批量删除的 `ids` 同一口径，界面不必为节点另写一套解析。
       */
      readonly ids?: readonly number[]
      /**
       * 批量删除**实际移除**的节点 id。
       *
       * 与 `ids` 同值：批量删除要么整批成功、要么整批零写入，不存在中间态。
       * 单独给 `removed` 是为了让调用方（脚本 / 界面）不必先读请求参数就能
       * 知道"删掉了哪些"——与 `POST /api/struct/members/batch-remove` 的响应
       * 形状对齐（那里也有 `ids`）。
       */
      readonly removed?: readonly number[]
      /** 对用户可见的动作说明（`split` 会说明节点属性留在原节点）。 */
      readonly notes?: readonly string[]
      /**
       * 本次删除**顺带修正**了哪些引用（荷载行 / 编组 / 刚性连接）。
       *
       * 缺省 = 没有移除任何引用。与构件删除共用 {@link MemberCascadeRemoval}
       * 形状，前端删除流程读同一套字段（`patternLoads` / `timeSeriesLoads` /
       * `groups` / `rigidLinks`）。
       */
      readonly cascaded?: MemberCascadeRemoval
      readonly issues: readonly StructEditIssue[]
    }
  | {
      readonly ok: false
      readonly issues: readonly StructEditIssue[]
      /** 建议的 HTTP 状态：404 = 节点不存在；409 = 节点仍被引用。 */
      readonly status?: 404 | 409
    }

/** `POST /api/struct/joints/batch-remove` 的结果（与 `JointsEditResult` 同构）。 */
export type JointsBatchRemoveResult = JointsEditResult

/** `POST /api/struct/joints/batch-update` 的结果（与 `JointsEditResult` 同构）。 */
export type JointsBatchUpdateResult = JointsEditResult

/** `GET /api/struct/joints` 的结果。 */
export type JointsListResult =
  | { readonly ok: true; readonly joints: readonly JointV7Info[]; readonly issues: readonly StructEditIssue[] }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] }

/** 局部坐标系 → 响应形状（逐行复制，不把文档内部对象漏出去）。 */
function localAxesCopy(axes: LocalAxes): LocalAxes {
  return {
    x: [axes.x[0], axes.x[1], axes.x[2]],
    y: [axes.y[0], axes.y[1], axes.y[2]],
    z: [axes.z[0], axes.z[1], axes.z[2]],
  }
}

/** 支座属性 → 响应形状（数组逐项复制；`id` 已不存在——支座只是节点属性）。 */
function jointSupportCopy(support: JointSupport): JointSupport {
  return {
    preset: support.preset,
    ...(support.fixed === undefined ? {} : { fixed: support.fixed }),
    ...(support.springs === undefined
      ? {}
      : { springs: [...support.springs] as unknown as SixDof }),
    ...(support.settlement === undefined
      ? {}
      : { settlement: [...support.settlement] as unknown as SixDof }),
  }
}

/** 节点 → 响应形状（坐标复制成元组，避免把内部对象漏出去）。 */
function jointInfoOf(joint: Joint, extra: { readonly created?: boolean; readonly references?: number } = {}): JointV7Info {
  const coords: Point3 = [joint.coords[0], joint.coords[1], joint.coords[2]]
  return {
    id: joint.id,
    coords,
    ...(joint.name === undefined ? {} : { name: joint.name }),
    ...(joint.csys === undefined ? {} : { csys: localAxesCopy(joint.csys) }),
    ...(joint.support === undefined ? {} : { support: jointSupportCopy(joint.support) }),
    ...(joint.mass === undefined ? {} : { mass: [...joint.mass] as unknown as SixDof }),
    ...(extra.created === undefined ? {} : { created: extra.created }),
    ...(extra.references === undefined ? {} : { references: extra.references }),
  }
}

/** 构件 → 响应形状。 */
function memberV7Info(member: DocumentMemberV8): MemberV7Info {
  return {
    id: member.id,
    kind: member.kind,
    joints: [...member.joints],
    ...(member.name === undefined ? {} : { name: member.name }),
    ...(member.kind !== 'link'
      ? {}
      : {
          ...(member.linkPropertyId === undefined ? {} : { linkPropertyId: member.linkPropertyId }),
          ...(member.stiffness === undefined ? {} : { stiffness: [...member.stiffness] }),
          ...(member.beta === undefined ? {} : { beta: member.beta }),
          ...(member.linkAxes === undefined
            ? {}
            : { linkAxes: { x: [...member.linkAxes.x], y: [...member.linkAxes.y] } }),
          ...(member.linkGround === undefined ? {} : { linkGround: member.linkGround }),
        }),
  }
}

/**
 * 解析 `[jointId...]`；逐项列问题（不抛）。
 *
 * 存在性不在这里查：create 还要按 id 取坐标、并按 `member.joints[index]`
 * 逐项点名（`member-joint-missing`），所以由调用方后续处理。扫描骨架见
 * `@building-in-one/bio-struct-model` 的 `parseEntityIdList`。
 */
function parseJointIds(
  raw: unknown,
  field: string,
): { readonly ok: true; readonly ids: readonly number[] } | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  return parseEntityIdList<StructEditIssue>(raw, {
    field,
    onNotArray: (value) =>
      issue(
        'joint-ids-invalid',
        `${field} 必须是非空的节点 id 数组（正整数 joint id），实际 ${describeValue(value)}；` +
          'v7 构件只存 joints 引用，几何来自文档的 joints 表。',
        field,
      ),
    onInvalid: (candidate, index) =>
      issue(
        'joint-id-invalid',
        `${field}[${index}]=${describeValue(candidate)} 不是正整数节点编号。`,
        `${field}[${index}]`,
      ),
  })
}

/**
 * 解析节点名称补丁：`undefined`（未给）/ `null`（清除）/ 非空字符串。
 *
 * 返回 `present` 区分"字段省略"与"cleared"：两者在 store 调用上都是
 * `name = undefined`，但省略时**不该调用**改名（否则会把一次纯坐标移动
 * 变成一条多余命令/撤销步）。
 */
function parseJointName(
  raw: unknown,
  field: string,
):
  | { readonly ok: true; readonly present: boolean; readonly value: string | undefined }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (raw === undefined) return { ok: true, present: false, value: undefined }
  if (raw === null) return { ok: true, present: true, value: undefined }
  if (typeof raw !== 'string' || raw.trim() === '') {
    return {
      ok: false,
      issues: [
        issue(
          'joint-name-invalid',
          `${field} 必须是非空字符串或 null（清除），实际 ${describeValue(raw)}。`,
          field,
        ),
      ],
    }
  }
  return { ok: true, present: true, value: raw }
}

/**
 * 一个 joint 被哪些文档实体引用（删除前的 409 清单 / 默认自动修正的说明）。
 *
 * 与 store `jointReferences` 同一口径（构件端点 / 内部连接点 / 节点荷载 /
 * 编组 / 刚性连接），但这里只读 v8 文档、**不写、不占用撤销步**——DELETE 的
 * 拒绝要在 `edit()` 之外先算出来，才能带上完整引用清单。
 *
 * `blocking` 是本次"自动修正引用"的边界：构件端点 / 内部连接点无法自动修正
 * （构件不能没有结点），其余几类在缺省模式下会随结点删除一起清掉。单条 DELETE
 * 只拦 blocking 项；`cascade:false` 的批量请求才把所有项都当拒绝理由。
 */
interface JointReferenceIssue {
  readonly code: string
  readonly message: string
  readonly field: string
  readonly blocking: boolean
}

function jointReferencesInV7(
  document: ProjectDocumentV8,
  jointId: number,
): readonly JointReferenceIssue[] {
  const issues: JointReferenceIssue[] = []
  for (const member of document.members) {
    for (const [index, entry] of member.joints.entries()) {
      if (entry !== jointId) continue
      issues.push({
        code: 'joint-referenced',
        blocking: true,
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
        blocking: true,
        message:
          `节点 ${jointId} 是构件 ${member.id} 的内部连接点[${index}]；` +
          '请先用 removeInteriorJoint（或断开 T 形连接）再删除节点。',
        field: 'id',
      })
    }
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
        blocking: false,
        message:
          `节点 ${jointId} 上锚有荷载样式「${pattern.name}」的 loads[${loadIndex}]（${String(load['kind'])}）；` +
          '默认会随节点删除一并删除该荷载行。',
        field: 'id',
      })
    }
  }
  for (const group of document.groups) {
    const jointIds: unknown = group['jointIds']
    if (!Array.isArray(jointIds) || !jointIds.includes(jointId)) continue
    issues.push({
      code: 'joint-referenced',
      blocking: false,
      message: `节点 ${jointId} 是编组 ${group.id}（${group.name}）的节点成员；默认会自动把它移出编组。`,
      field: 'id',
    })
  }
  for (const link of document.rigidLinks ?? []) {
    if (link.master !== jointId && link.slave !== jointId) continue
    issues.push({
      code: 'joint-referenced',
      blocking: false,
      message:
        `节点 ${jointId} 是刚性连接 ${link.id} 的 ${link.master === jointId ? 'master' : 'slave'} 端；` +
        '默认会整条删除该连接（一端不存在即无法成立）。',
      field: 'id',
    })
  }
  return issues
}

/**
 * **单遍**统计每个 joint 被哪些文档实体引用（GET /api/struct/joints 的 `references`）。
 *
 * v7 的引用来源只有五处：构件端点 / 内部连接点、节点荷载（nodal /
 * displacement）、编组节点成员、刚性连接两端。一次遍历全部文档实体，把计数累加
 * 到 Map 上，复杂度 O(joints + members + loads + groups + links)。
 *
 * 为什么不是"逐 joint 调 {@link jointReferencesInV7} 再取 length"：那是
 * O(joints × members) —— 10 万构件 / 10 万 joint 时约 10^10 次内层比较，
 * GET /api/struct/joints 会卡到几十秒；而这里只做一遍与引用数成正比的扫描。
 * 删除单个 joint 的 409 清单仍走 {@link jointReferencesInV7}（需要逐条消息，
 * 且只对一个 joint 算一次）。
 */
function jointReferenceCountsV7(document: ProjectDocumentV8): Map<number, number> {
  const counts = new Map<number, number>()
  const add = (jointId: number): void => {
    counts.set(jointId, (counts.get(jointId) ?? 0) + 1)
  }
  for (const member of document.members) {
    for (const jointId of member.joints) add(jointId)
    for (const jointId of member.interiorJoints ?? []) add(jointId)
  }
  for (const pattern of document.patterns) {
    const loads: unknown = pattern.loads
    if (!Array.isArray(loads)) continue
    for (const load of loads) {
      if (!isRecord(load)) continue
      if (load['kind'] !== 'nodal' && load['kind'] !== 'displacement') continue
      const jointId = load['joint']
      if (typeof jointId === 'number') add(jointId)
    }
  }
  for (const group of document.groups) {
    const jointIds: unknown = group['jointIds']
    if (!Array.isArray(jointIds)) continue
    // 与 `jointReferencesInV7` 同一口径：一个编组只算一处引用（重复 id 不重复计数）。
    const unique = new Set(jointIds.filter((jointId): jointId is number => typeof jointId === 'number'))
    for (const jointId of unique) add(jointId)
  }
  for (const link of document.rigidLinks ?? []) {
    // 两端相同时 `jointReferencesInV7` 只报一条（一次 if），这里同样只加一次。
    if (link.master === link.slave) add(link.master)
    else {
      add(link.master)
      add(link.slave)
    }
  }
  return counts
}

/** `GET /api/struct/joints`：列出节点（坐标 + 引用数）。 */
export function jointsListRequest(service: StructEditService): JointsListResult {
  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const counts = jointReferenceCountsV7(document)
  return {
    ok: true,
    joints: document.joints.map((joint) =>
      jointInfoOf(joint, { references: counts.get(joint.id) ?? 0 }),
    ),
    issues: [],
  }
}

/** `POST /api/struct/joints`：批量建点（吸附复用 / `snap:false` 强制新建，可带节点属性）。 */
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
  // 节点属性（name / csys / support）与建点在同一批里写入（store.addJoints 的
  // options 就是为此设的）：一步撤销，不留"先建点再补属性"的中间态。
  const name = parseJointName(payload['name'], 'name')
  if (!name.ok) return { ok: false, issues: name.issues }
  let csys: LocalAxes | undefined
  if (payload['csys'] !== undefined) {
    if (payload['csys'] === null) {
      return {
        ok: false,
        issues: [issue('joint-csys-invalid', '新建节点时 csys 不能是 null：省略字段即表示"没有局部坐标系"。', 'csys')],
      }
    }
    const parsed = parseLocalAxes(payload['csys'], 'csys')
    if (!parsed.ok) return { ok: false, issues: parsed.issues }
    csys = parsed.axes
  }
  let support: JointSupport | undefined
  if (payload['support'] !== undefined) {
    if (payload['support'] === null) {
      return {
        ok: false,
        issues: [issue('support-invalid', '新建节点时 support 不能是 null：省略字段即表示"自由节点"。', 'support')],
      }
    }
    const parsed = parseJointSupport(payload['support'], 'support')
    if (!parsed.ok) return { ok: false, issues: parsed.issues }
    support = parsed.support
  }
  const current = currentDocument(service)
  if (!current.ok) return current.result
  const existing = new Set(current.document.joints.map((joint) => joint.id))
  // `snap` 只有**字面量 false** 才强制新建：脚本传 "false" / 0 之类真值时不静默
  // 造出同坐标的第二个身份（那会让"移动一个节点"只动一半引用）。
  const snap = payload['snap'] !== false
  let created: readonly Joint[] = []
  try {
    service.edit((store) => {
      created = store.addJoints(points, {
        snap,
        ...(name.value === undefined ? {} : { name: name.value }),
        ...(csys === undefined ? {} : { csys }),
        ...(support === undefined ? {} : { support }),
      })
    })
  } catch (error) {
    return { ok: false, issues: [issue('joint-create-failed', messageOf(error), 'coords')] }
  }
  return {
    ok: true,
    action: 'create',
    joints: created.map((joint) => jointInfoOf(joint, { created: !existing.has(joint.id) })),
    issues: documentIssuesAfter(service),
  }
}

/** 节点补丁允许的字段（`PATCH /api/struct/joints/:id`；ADR-0057 §9）。 */
export const JOINT_PATCH_FIELDS = ['name', 'coords', 'csys', 'support', 'mass'] as const

/**
 * `PATCH /api/struct/joints/:id`：**节点属性补丁**（ADR-0057 §9）。
 *
 * 契约：
 *  - 字段省略 = 不改；`name` / `csys` / `support` 给 `null` = 清除该属性；
 *  - `coords` 按 joint id 移动（引用自动跟随，与旧"移动节点"语义一致）；
 *  - `csys` / `support` 的形状与力学规则复用文档层守卫（`joint-csys-*` /
 *    `support-*`），错误带字段定位；
 *  - 一次请求 = **一步撤销**：多字段在 `store.transaction` 里一起写，
 *    任一项失败整批回滚（不会留下"改了坐标没改支座"的半截状态）。
 *
 * 为什么要显式区分"省略"与"null"：`undefined` 在 JSON 里不存在，`null` 是
 * 用户明确表达"把这个属性拿掉"。把两者混为一谈会让"只改坐标"的请求顺手
 * 清掉支座。
 */
/** 解析后的节点补丁：`hasCsys` / `hasSupport` 区分"省略"与"清除（null）"。 */
interface ParsedJointPatch {
  readonly coords: Point3 | undefined
  readonly name: { readonly present: boolean; readonly value: string | undefined }
  readonly hasCsys: boolean
  readonly csys: LocalAxes | undefined
  readonly hasSupport: boolean
  readonly support: JointSupport | undefined
  readonly hasMass: boolean
  readonly mass: SixDof | undefined
}

/**
 * 单条 PATCH 与批量 `updates[].patch` 共用的字段校验（同一套字段 / 错误码 /
 * 字段定位）：`prefix` 是当前补丁在请求体里的路径（批量时 `updates[i].patch`，
 * 单条时为空）；`bodyField` 用于"空补丁"这类指向补丁整体的问题。
 */
function parseJointPatchFields(
  payload: Record<string, unknown>,
  prefix: string,
  bodyField: string,
):
  | { readonly ok: true; readonly patch: ParsedJointPatch }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  const fieldOf = (field: string): string => (prefix === '' ? field : `${prefix}.${field}`)
  const unknown = Object.keys(payload).filter(
    (key) => !(JOINT_PATCH_FIELDS as readonly string[]).includes(key),
  )
  if (unknown.length > 0) {
    return {
      ok: false,
      issues: [
        issue(
          'joint-patch-unknown-field',
          `节点补丁含未知字段 ${unknown.map((key) => JSON.stringify(key)).join('、')}；` +
            `可用字段：${JOINT_PATCH_FIELDS.join(' / ')}。` +
            '支座与局部坐标系都挂在节点上；删除节点即删除其支座。',
          fieldOf(unknown[0] ?? ''),
        ),
      ],
    }
  }
  const present = JOINT_PATCH_FIELDS.filter((key) => Object.hasOwn(payload, key))
  if (present.length === 0) {
    return {
      ok: false,
      issues: [
        issue(
          'joint-patch-empty',
          `请求体没有给出任何要修改的字段（可用 ${JOINT_PATCH_FIELDS.join(' / ')} 至少给一个）：` +
            '空更新会压一个没有内容的撤销步，也让用户以为改动生效了。',
          bodyField,
        ),
      ],
    }
  }

  // coords：与旧"移动节点"同一份校验（3 个有限数，米）。
  let coords: Point3 | undefined
  if (Object.hasOwn(payload, 'coords')) {
    const candidate = payload['coords']
    if (!isPoint3(candidate)) {
      return {
        ok: false,
        issues: [
          issue(
            'joint-coords-invalid',
            `coords=${describeValue(candidate)} 不是 3 个有限数（米）；` +
              '例如 {"coords": [6, 0, 3]}（全局坐标）。',
            fieldOf('coords'),
          ),
        ],
      }
    }
    coords = candidate
  }

  const name = parseJointName(payload['name'], fieldOf('name'))
  if (!name.ok) return { ok: false, issues: name.issues }

  const hasCsys = Object.hasOwn(payload, 'csys')
  let csys: LocalAxes | undefined
  if (hasCsys) {
    const candidate = payload['csys']
    if (candidate === null) {
      csys = undefined
    } else {
      const parsed = parseLocalAxes(candidate, fieldOf('csys'))
      if (!parsed.ok) return { ok: false, issues: parsed.issues }
      csys = parsed.axes
    }
  }

  const hasSupport = Object.hasOwn(payload, 'support')
  let support: JointSupport | undefined
  if (hasSupport) {
    const candidate = payload['support']
    if (candidate === null) {
      support = undefined
    } else {
      const parsed = parseJointSupport(candidate, fieldOf('support'))
      if (!parsed.ok) return { ok: false, issues: parsed.issues }
      support = parsed.support
    }
  }

  const hasMass = Object.hasOwn(payload, 'mass')
  let mass: SixDof | undefined
  if (hasMass) {
    const candidate = payload['mass']
    if (candidate === null) {
      mass = undefined
    } else {
      const massIssues = jointMassIssues(candidate, '节点 ', fieldOf('mass'))
      if (massIssues.length > 0) {
        return {
          ok: false,
          issues: massIssues.map((entry) => issue(entry.code, entry.message, entry.field)),
        }
      }
      // 断言说明：jointMassIssues 已确认是 6 个有限非负数，只是类型守卫不在这里。
      mass = [...(candidate as readonly number[])] as unknown as SixDof
    }
  }

  return {
    ok: true,
    patch: { coords, name, hasCsys, csys, hasSupport, support, hasMass, mass },
  }
}

export function jointPatchRequest(
  service: StructEditService,
  id: unknown,
  payload: unknown,
): JointsEditResult {
  if (!isEntityId(id)) {
    return {
      ok: false,
      issues: [issue('joint-id-invalid', `修改节点需要正整数 id，实际 ${describeValue(id)}。`, 'id')],
    }
  }
  if (!isRecord(payload)) {
    return { ok: false, issues: [issue('request-invalid', '请求体必须是 JSON 对象。', 'body')] }
  }
  const parsedPatch = parseJointPatchFields(payload, '', 'body')
  if (!parsedPatch.ok) return { ok: false, issues: parsedPatch.issues }
  const { coords, name, hasCsys, csys, hasSupport, support, hasMass, mass } =
    parsedPatch.patch

  const current = currentDocument(service)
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
      store.transaction(`修改节点 ${id}`, (tx) => {
        if (coords !== undefined) tx.updateJoint(id, coords)
        if (name.present) tx.setJointName(id, name.value)
        if (hasCsys) tx.setJointCsys(id, csys)
        if (hasSupport) tx.setJointSupport(id, support)
        if (hasMass) tx.setJointMass(id, mass)
      })
    })
  } catch (error) {
    return {
      ok: false,
      issues: [issue('joint-update-failed', messageOf(error), 'joint')],
    }
  }
  const after = currentDocument(service)
  const updated = after.ok
    ? after.document.joints.find((candidate) => candidate.id === id)
    : undefined
  return {
    ok: true,
    action: 'update',
    id,
    joints: updated === undefined ? [] : [jointInfoOf(updated, {})],
    issues: documentIssuesAfter(service),
  }
}

/**
 * `POST /api/struct/joints/batch-update`：一次请求写多个节点的属性补丁。
 *
 * 请求体 `{ updates:[{ id, patch }, …] }`，每个 `patch` 的字段与单条
 * `PATCH /api/struct/joints/:id` 完全相同（name / coords / csys / support）。
 * 这里的"批量"解决的是「指定」页多选保存时的 N 次请求问题：
 *
 *  - 全部 `patch` 先校验（复用 {@link parseJointPatchFields}），任一非法 /
 *    未知字段 / 未知节点 / 重复 id 整批拒绝、零写入、零撤销步；
 *  - 全部通过后在一次 `store.transaction` 里应用 = 一条命令 = 一步撤销，
 *    只发一次 `document-changed`；
 *  - 响应与单条 PATCH 同构：`{ ok, action:'update', ids, joints, issues }`，
 *    `joints` 按请求顺序回带每个节点改后的属性。
 */
export function jointsBatchPatchRequest(
  service: StructEditService,
  payload: unknown,
): JointsBatchUpdateResult {
  if (!isRecord(payload)) {
    return { ok: false, issues: [issue('request-invalid', '请求体必须是 JSON 对象。', 'body')] }
  }
  const raw = payload['updates']
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      issues: [
        issue(
          'updates-invalid',
          `批量指定节点属性需要非空 updates 数组（每项 { id, patch }），实际 ${describeValue(raw)}。`,
          'updates',
        ),
      ],
    }
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const jointIds = new Set(current.document.joints.map((joint) => joint.id))
  const issues: StructEditIssue[] = []
  const seen = new Set<number>()
  const ids: number[] = []
  const updates: { readonly id: number; readonly patch: ParsedJointPatch }[] = []
  let missing = false
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) {
      issues.push(
        issue('update-invalid', `updates[${index}] 必须是对象 { id, patch }。`, `updates[${index}]`),
      )
      continue
    }
    const id = entry['id']
    if (!isEntityId(id)) {
      issues.push(
        issue(
          'id-invalid',
          `updates[${index}].id=${describeValue(id)} 不是正整数节点 id。`,
          `updates[${index}].id`,
        ),
      )
      continue
    }
    if (seen.has(id)) {
      issues.push(
        issue(
          'ids-duplicate',
          `updates[${index}].id=${id} 与同一批的另一条重复：一次编辑里同一个节点只能出现一次。`,
          `updates[${index}].id`,
        ),
      )
      continue
    }
    seen.add(id)
    const rawPatch = entry['patch']
    if (!isRecord(rawPatch)) {
      issues.push(
        issue(
          'joint-patch-invalid',
          `updates[${index}].patch 必须是对象 { ${JOINT_PATCH_FIELDS.join(' / ')}? }，` +
            `实际 ${describeValue(rawPatch)}。`,
          `updates[${index}].patch`,
        ),
      )
      continue
    }
    const parsedPatch = parseJointPatchFields(
      rawPatch,
      `updates[${index}].patch`,
      `updates[${index}].patch`,
    )
    if (!parsedPatch.ok) {
      issues.push(...parsedPatch.issues)
      continue
    }
    if (!jointIds.has(id)) {
      missing = true
      issues.push(
        issue(
          'joint-not-found',
          `节点 ${id} 不在当前文档中，可能已被删除；请先 GET /api/struct/joints 查现有节点。`,
          `updates[${index}].id`,
        ),
      )
      continue
    }
    ids.push(id)
    updates.push({ id, patch: parsedPatch.patch })
  }
  if (issues.length > 0) {
    return { ok: false, ...(missing ? { status: 404 as const } : {}), issues }
  }

  try {
    service.edit((store) => {
      store.transaction(`批量修改 ${updates.length} 个节点属性`, (tx) => {
        for (const { id, patch } of updates) {
          if (patch.coords !== undefined) tx.updateJoint(id, patch.coords)
          if (patch.name.present) tx.setJointName(id, patch.name.value)
          if (patch.hasCsys) tx.setJointCsys(id, patch.csys)
          if (patch.hasSupport) tx.setJointSupport(id, patch.support)
          if (patch.hasMass) tx.setJointMass(id, patch.mass)
        }
      })
    })
  } catch (error) {
    return { ok: false, issues: [issue('joints-update-failed', messageOf(error), 'updates')] }
  }
  const after = currentDocument(service)
  const byId = new Map<number, Joint>(
    (after.ok ? after.document.joints : []).map((joint) => [joint.id, joint] as const),
  )
  const joints = ids.flatMap((id) => {
    const joint = byId.get(id)
    return joint === undefined ? [] : [jointInfoOf(joint, {})]
  })
  return {
    ok: true,
    action: 'update',
    ids,
    joints,
    issues: documentIssuesAfter(service),
  }
}

/**
 * `DELETE /api/struct/joints/:id`：删除节点。
 *
 * 缺省**自动修正**非构件引用（节点荷载 / 强制位移行、编组节点成员、刚性连接、
 * 时程荷载行），响应里的 `cascaded` 说明顺带删了什么；构件端点 / 内部连接点
 * 仍拦删除（构件不能没有结点）→ 409 + 逐条清单。单条端点没有请求体，因此不提供
 * `cascade:false`；需要"先看清单再决定"的调用方用批量端点显式传 `cascade:false`。
 */
export function jointRemoveRequest(service: StructEditService, id: unknown): JointsEditResult {
  if (!isEntityId(id)) {
    return {
      ok: false,
      issues: [issue('joint-id-invalid', `删除节点需要正整数 id，实际 ${describeValue(id)}。`, 'id')],
    }
  }
  const current = currentDocument(service)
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
  const blocking = references.filter((entry) => entry.blocking)
  if (blocking.length > 0) {
    return {
      ok: false,
      status: 409,
      issues: [
        issue(
          'joint-still-referenced',
          `节点 ${id}（[${joint.coords.join(', ')}]）仍被 ${blocking.length} 处构件引用；` +
            '构件不能没有它的节点：请先改构件几何 / 用 joinJoints 合并 / 显式删除这些构件。' +
            (references.length === blocking.length
              ? ''
              : '其余非构件引用（荷载 / 编组 / 刚性连接）默认会随节点删除自动清掉。'),
          'id',
        ),
        ...blocking.map((entry) => issue(entry.code, entry.message, entry.field)),
      ],
    }
  }
  let summary: MemberCascadeRemoval | undefined
  try {
    service.edit((store) => {
      const removed = store.removeJoint(joint.id)
      if (cascadeRemovalHasContent(removed)) summary = removed
    })
  } catch (error) {
    return { ok: false, issues: [issue('joint-remove-failed', messageOf(error), 'id')] }
  }
  return {
    ok: true,
    action: 'remove',
    id: joint.id,
    joints: [],
    issues: documentIssuesAfter(service),
    ...(summary === undefined ? {} : { cascaded: summary }),
  }
}

/**
 * `POST /api/struct/joints/batch-remove`：批量删除节点（**一次扫描、一步撤销**）。
 *
 * 请求体 `{ ids:[1,2], cascade?:boolean }`：
 *  - 缺省 `cascade` = 自动修正引用（与单条 DELETE 同语义）：`groups[].jointIds`
 *    移除、节点荷载 / 强制位移行删除、刚性连接整条删除、时程荷载行删除；
 *  - `cascade:false`：任何引用都整批拒绝并列全（确认对话框用），零写入；
 *  - 构件端点 / 内部连接点任何模式下都拒绝（构件不能没有结点）。
 *
 * 响应与 `members/batch-remove` 同构：`{ ok, action:'remove', ids, removed,
 * joints, issues, cascaded?, notes? }`。批量端点只发一次 `document-changed`，
 * 视口只重建一次——逐条 DELETE 在 1000 节点时是 1000 次重建。
 */
export function jointsBatchRemoveRequest(
  service: StructEditService,
  payload: unknown,
): JointsBatchRemoveResult {
  if (!isRecord(payload)) {
    return { ok: false, issues: [issue('request-invalid', '请求体必须是 JSON 对象。', 'body')] }
  }
  const idResult = parseBatchMemberIds(payload['ids'], '节点')
  if (!idResult.ok) return { ok: false, issues: idResult.issues }
  const ids = idResult.ids
  // 默认自动修正引用；只有**字面量 false** 才走显式拒绝。
  const cascade = payload['cascade'] !== false

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const present = new Set(current.document.joints.map((joint) => joint.id))
  const missing = ids.filter((id) => !present.has(id))
  if (missing.length > 0) {
    return {
      ok: false,
      status: 404,
      issues: [
        issue('joint-not-found', `节点 id ${missing.join('、')} 不在当前文档中，可能已被删除。`, 'ids'),
      ],
    }
  }

  // `store.removeJoints` 在写入前整批校验（缺 id / 构件引用 / cascade:false 的引用），
  // 任一失败都在写入前抛出：批量端点要么整批成功、要么零写入，不存在"删了前几个"。
  let summary: MemberCascadeRemoval | undefined
  try {
    service.edit((store) => {
      const removed = store.removeJoints(ids, { cascade })
      if (cascadeRemovalHasContent(removed)) summary = removed
    })
  } catch (error) {
    const message = messageOf(error)
    // 两类失败都是"文档状态不允许这次删除"（构件引用 / cascade:false 有引用）→ 409，
    // 与单条 DELETE 的状态码同一口径；payload 语法错误在更早就返回 400 了。
    const conflict = /仍被 .*引用/.test(message)
    return {
      ok: false,
      ...(conflict ? { status: 409 as const } : {}),
      issues: [issue('joints-remove-failed', message, 'ids')],
    }
  }
  return {
    ok: true,
    action: 'remove',
    ids,
    removed: ids,
    joints: [],
    issues: documentIssuesAfter(service),
    ...(summary === undefined ? {} : { cascaded: summary }),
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
  const current = currentDocument(service)
  if (!current.ok) return current.result
  try {
    service.edit((store) => {
      store.joinJoints(target, source)
    })
  } catch (error) {
    return { ok: false, issues: [issue('joints-join-failed', messageOf(error), 'target')] }
  }
  const after = currentDocument(service)
  const kept = after.ok ? after.document.joints.find((joint) => joint.id === target) : undefined
  return {
    ok: true,
    action: 'join',
    id: target,
    joints: kept === undefined ? [] : [jointInfoOf(kept, {})],
    issues: documentIssuesAfter(service),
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
  const current = currentDocument(service)
  if (!current.ok) return current.result
  if (!current.document.joints.some((joint) => joint.id === id)) {
    return {
      ok: false,
      status: 404,
      issues: [issue('joint-not-found', `节点 ${id} 不在当前文档中，可能已被删除。`, 'id')],
    }
  }
  let created: readonly number[] = []
  let notes: readonly string[] = []
  try {
    service.edit((store) => {
      const result = store.splitJoint(id)
      created = result.created
      notes = result.notes
    })
  } catch (error) {
    return { ok: false, issues: [issue('joint-split-failed', messageOf(error), 'id')] }
  }
  const after = currentDocument(service)
  const joints =
    after.ok
      ? after.document.joints
          .filter((joint) => joint.id === id || created.includes(joint.id))
          .map((joint) => jointInfoOf(joint, { created: created.includes(joint.id) }))
      : []
  return {
    ok: true,
    action: 'split',
    id,
    joints,
    // 拆分对节点属性做了一个用户看不见但影响结果的裁决（原节点保留 support /
    // csys、新节点不继承）。notes 必须透出到响应，否则用户只看到"拆完以后
    // 其中一个节点没有支座了"。
    ...(notes.length === 0 ? {} : { notes }),
    issues: documentIssuesAfter(service),
  }
}

/* ── 构件 create/update 的 joints 分支（Phase 7） ─────────────────── */

/**
 * create 的 joints 分支：按 joint id 直接校验属性与节点坐标后写入（不再先投影回 v6 几何）。
 *
 * `document` 由调用方（{@link createMember}）读一次后传进来：此前这里又调了
 * `currentDocument(service)`，同一请求要付两份深副本（10 万构件 ~36 MB）。
 */
/**
 * 解析一条用 `joints` 引用已有节点的构件（单条与批量 create 共用）。
 *
 * 不写文档：调用方在同一次 `edit()` 里落库；批量时 `jointById` 只建一次，
 * 避免每个成员都重建 2.2 万节点的 Map。
 */
function parseMemberCreateWithJoints(
  rawMember: Record<string, unknown>,
  document: ProjectDocumentV8,
  jointById: ReadonlyMap<number, Joint>,
):
  | {
      readonly ok: true
      readonly definition: MemberV8Definition
      readonly joints: readonly JointV7Info[]
    }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  const parsedJoints = parseJointIds(rawMember['joints'], 'member.joints')
  if (!parsedJoints.ok) return { ok: false, issues: parsedJoints.issues }
  const coords: Point3[] = []
  const infos: JointV7Info[] = []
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
    infos.push(jointInfoOf(joint, { created: false }))
  }
  if (issues.length > 0) return { ok: false, issues }
  const validKind = parseDrawableKind(rawMember, issues)
  if (validKind !== undefined) {
    validateDrawableGeometryCoords(validKind, coords, 'member.joints', issues)
  }
  const attributes = parseMemberAttributes(rawMember, validKind, document, issues)
  if (issues.length > 0 || attributes === undefined) return { ok: false, issues }
  return {
    ok: true,
    definition: { ...attributes, joints: parsedJoints.ids },
    joints: infos,
  }
}

function createMemberWithJoints(
  service: StructEditService,
  rawMember: Record<string, unknown>,
  document: ProjectDocumentV8,
): StructEditResult {
  const parsed = parseMemberCreateWithJoints(
    rawMember,
    document,
    new Map(document.joints.map((joint) => [joint.id, joint] as const)),
  )
  if (!parsed.ok) return fail(parsed.issues)
  let createdId = 0
  try {
    service.edit((store) => {
      createdId = store.addMemberV8(parsed.definition)
    })
  } catch (error) {
    return fail([issue('create-member-failed', messageOf(error), 'member')])
  }
  const after = currentDocument(service)
  const member = after.ok ? after.document.members.find((candidate) => candidate.id === createdId) : undefined
  return {
    ok: true,
    action: 'create',
    id: createdId,
    ...(member === undefined ? {} : { member: memberV7Info(member) }),
    // 上面的存在性检查已保证每个 id 都有 joint，所以这里不再需要"假坐标兜底"
    // （`{ id, coords: [0,0,0] }`）——它会把"数据不一致"伪装成一个合法响应。
    joints: parsed.joints,
    issues: documentIssuesAfter(service),
  }
}

/** 批量成员里的错误带上条目下标，用户才知道是哪一条。 */
function prefixBatchMemberIssue(batchIssue: StructEditIssue, index: number): StructEditIssue {
  const prefix = `members[${index}]`
  const field =
    batchIssue.field === 'member'
      ? prefix
      : batchIssue.field.startsWith('member.')
        ? `${prefix}.${batchIssue.field.slice('member.'.length)}`
        : batchIssue.field
  return {
    ...batchIssue,
    field,
    message: `${prefix}：${batchIssue.message}`,
  }
}

/**
 * 批量新建构件（`POST /api/struct/members/batch-create`）。
 *
 * 自动成面一次可能生成几十 / 几百张面：逐条请求既慢（N 次往返、N 次文档校验、
 * N 次几何重建），又会留下 N 步历史。本函数把整批放进**一次**
 * `store.addMembersV8`（内部先全量校验再写入，是一条命令、一次派生），并且
 * 只在全部校验通过后写文档——任一条失败则零写入、零撤销步。
 *
 * 几何入口只收 `joints`（复用已有节点）：自动成面必须让面与框架共享节点；
 * 坐标入口会另建一套重合节点，不在这里开放。`jointById` 只建一次，避免每个
 * 成员都重建全文档节点索引。
 */
export function membersBatchCreateRequest(
  service: StructEditService,
  payload: unknown,
): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const rawMembers = payload['members']
  if (!Array.isArray(rawMembers) || rawMembers.length === 0) {
    return fail([
      issue(
        'members-invalid',
        `批量新建构件需要非空 members 数组（每条与单条 create 的 member 相同，` +
          `但必须用 joints 引用已有节点），实际 ${describeValue(rawMembers)}。`,
        'members',
      ),
    ])
  }
  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document, service.validationRegistries?.())
  if (documentErrors.length > 0) {
    return fail([
      issue(
        'document-invalid',
        `当前文档有 ${documentErrors.length} 个 error，批量新建会叠加在不自洽的模型上；` +
          '请先修好（定义页 / 文件页的问题清单）。',
        'document',
      ),
      ...documentErrors,
    ])
  }

  const jointById = new Map(document.joints.map((joint) => [joint.id, joint] as const))
  const issues: StructEditIssue[] = []
  const definitions: MemberV8Definition[] = []
  for (const [index, rawMember] of rawMembers.entries()) {
    if (!isRecord(rawMember)) {
      issues.push(
        issue(
          'member-invalid',
          `members[${index}] 必须是对象，实际 ${describeValue(rawMember)}。`,
          `members[${index}]`,
        ),
      )
      continue
    }
    const hasJoints = rawMember['joints'] !== undefined
    const removedGeometry = REMOVED_MEMBER_GEOMETRY_FIELDS.filter(
      (key) => rawMember[key] !== undefined,
    )
    if (hasJoints && removedGeometry.length > 0) {
      issues.push(prefixBatchMemberIssue(legacyCreateGeometryIssue(removedGeometry), index))
      continue
    }
    const unknownFields = unknownCreateFieldsOf(rawMember)
    if (unknownFields.length > 0) {
      issues.push(
        issue(
          'member-field-unsupported',
          `members[${index}] 含不支持的构件字段：${unknownFields.join('、')}。` +
            `可用字段：kind、${MEMBER_UPDATE_FIELDS.join('、')}、joints（节点 id 数组）。`,
          `members[${index}]`,
        ),
      )
      continue
    }
    if (!hasJoints) {
      issues.push(
        issue(
          'member-joints-missing',
          `members[${index}] 需要 joints（节点 id 数组）；批量新建只按已有节点引用建构件，` +
            '不接收坐标（坐标会另建重合节点，面就无法与框架共享节点）。',
          `members[${index}].joints`,
        ),
      )
      continue
    }
    const parsed = parseMemberCreateWithJoints(rawMember, document, jointById)
    if (!parsed.ok) {
      issues.push(...parsed.issues.map((parsedIssue) => prefixBatchMemberIssue(parsedIssue, index)))
      continue
    }
    definitions.push(parsed.definition)
  }
  if (issues.length > 0) return fail(issues)

  let createdIds: readonly number[] = []
  try {
    service.edit((store) => {
      createdIds = store.addMembersV8(definitions)
    })
  } catch (error) {
    return fail([issue('members-create-failed', messageOf(error), 'members')])
  }
  return {
    ok: true,
    action: 'create',
    ids: createdIds,
    issues: documentIssuesAfter(service),
  }
}

/** update 的 joints 分支：属性走属性补丁解析器，几何直接按 joints 坐标校验。 */
function updateMemberWithJoints(
  service: StructEditService,
  id: number,
  rawMember: Record<string, unknown>,
  document: ProjectDocumentV8,
  previousMember: DocumentMemberV8,
): StructEditResult {
  const current = currentDocument(service)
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
    const geometryIssues = validateMemberGeometryUpdate(
      previousMember,
      patch,
      document,
      coords,
      'member.joints',
    )
    if (geometryIssues.length > 0) return fail(geometryIssues)
    patch['joints'] = parsedJoints.ids
    joints = infos
  }
  try {
    service.edit((store) => {
      store.updateMemberV8(id, patch as MemberV8Patch, 'patch')
    })
  } catch (error) {
    return fail([issue('member-update-failed', messageOf(error), 'member')])
  }
  const after = currentDocument(service)
  const member = after.ok ? after.document.members.find((candidate) => candidate.id === id) : undefined
  return {
    ok: true,
    action: 'update',
    id,
    ...(member === undefined ? {} : { member: memberV7Info(member) }),
    ...(joints === undefined ? {} : { joints }),
    issues: documentIssuesAfter(service),
  }
}


/**
 * create 的唯一实现：**一次**读文档、一次校验，内部分派两条几何来源。
 *
 *  - `joints`：按节点身份建构件（HTTP 客户端已经建好点时）；
 *  - 坐标（`points` / `corners` / `vertices`）：绘图对话框与 AI 工具的坐标入口，
 *    服务端建点后写 joint 引用。
 *
 * 为什么要合成一个：此前 `/members` create 的调用链是
 * `createMemberFromCoordsRequest → membersRequest → createMemberWithJoints`，
 * 同一个请求要读 2–3 份文档深副本（10 万构件约 36 MB/份），且 `joints` 分支与
 * 坐标分支的"文档自洽"守卫、未知字段检查各写一遍。现在这些检查只在这里做；
 * 两条几何来源共享同一份文档与同一次 `parseMemberDefinition` 校验。
 *
 * 入口差异只有一处：`membersRequest` 的 create 分支是**只收 joints** 的编辑
 * 端点（v7 已删除按坐标改几何），而 HTTP `/api/struct/members` create 与 AI
 * 工具从坐标画构件是便利入口。用 `allowCoordinates` 显式区分，错误码 / 文案
 * 按各自契约保留。
 */
export function createMember(
  service: StructEditService,
  payload: unknown,
  options: { readonly allowCoordinates?: boolean } = {},
): StructEditResult {
  const allowCoordinates = options.allowCoordinates === true
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const rawCreate = payload['member']
  if (!isRecord(rawCreate)) {
    return fail([
      issue(
        'member-invalid',
        `新建构件需要 member 对象（实际 ${describeValue(rawCreate)}）：` +
          '坐标写法 {"kind":"frame","points":[[0,0,0],[6,0,0]],"sectionId":1,"materialId":2}；' +
          'joint 写法 {"kind":"frame","joints":[1,2],"sectionId":1,"materialId":2}。',
        'member',
      ),
    ])
  }
  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document, service.validationRegistries?.())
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

  const hasJoints = rawCreate['joints'] !== undefined
  const removedGeometry = REMOVED_MEMBER_GEOMETRY_FIELDS.filter(
    (key) => rawCreate[key] !== undefined,
  )
  // 同时给 joints 与旧几何字段没有无歧义语义（按哪个建？）：按 v7 硬切口径
  // 显式拒绝，不静默挑一个。直接的坐标入口则把那三个字段当作几何来源。
  if (hasJoints && removedGeometry.length > 0) {
    return fail([legacyCreateGeometryIssue(removedGeometry)])
  }
  // 未知字段显式拒绝（与 update 分支同一理由）：新建也要挡住拼错的键，不能
  // 让 `parseMemberDefinition` 静默丢掉它们。`kind` / `joints` / 坐标字段是
  // 创建入口的一部分，不算未知。
  const unknownCreateFields = unknownCreateFieldsOf(rawCreate)
  if (unknownCreateFields.length > 0) {
    return fail([
      issue(
        'member-field-unsupported',
        `不支持的构件字段：${unknownCreateFields.join('、')}。` +
          `可用字段：kind、${MEMBER_UPDATE_FIELDS.join('、')}、joints（节点 id 数组）。`,
        'member',
      ),
    ])
  }

  if (hasJoints) return createMemberWithJoints(service, rawCreate, document)

  // 没有 joints：坐标入口走坐标分支；只收 joints 的编辑端点保留原错误码，
  // 让调用方知道该先建点而不是继续传坐标。
  if (!allowCoordinates) {
    if (removedGeometry.length > 0) return fail([legacyCreateGeometryIssue(removedGeometry)])
    return fail([
      issue(
        'member-joints-missing',
        '新建构件需要 member.joints（节点 id 数组）：可以先 POST /api/struct/joints 建点；' +
          '坐标不再是构件定义的一部分。',
        'member.joints',
      ),
    ])
  }
  if (removedGeometry.length === 0) {
    return fail([
      issue(
        'member-points-invalid',
        '新建构件需要 points / corners（坐标，米）或 joints（节点 id）；' +
          `实际既没有几何坐标也没有 joints。`,
        'member',
      ),
    ])
  }
  return createMemberFromCoordinates(service, rawCreate, document)
}

/** create 入口的未知字段（`kind` / `joints` / 旧几何字段是入口写法，不算未知）。 */
function unknownCreateFieldsOf(rawCreate: Record<string, unknown>): readonly string[] {
  return unknownMemberUpdateFields(rawCreate).filter(
    (key) =>
      key !== 'joints' &&
      key !== 'kind' &&
      !(REMOVED_MEMBER_GEOMETRY_FIELDS as readonly string[]).includes(key),
  )
}

/** create 里"给了 joints 又给旧几何字段 / 只收 joints 的入口收到坐标"的统一 4xx。 */
function legacyCreateGeometryIssue(removed: readonly string[]): StructEditIssue {
  return issue(
    'legacy-v6-edit-removed',
    `新建构件不再接受 ${removed.join(' / ')}：v7 编辑路径只按 **joints**（节点 id）建构件；` +
      '请先 POST /api/struct/joints 建点（返回 joint id），再用 {"joints":[...]} 新建构件。',
    'member',
  )
}

/**
 * create 的坐标分支：先用与 joints 分支同一套 `parseMemberDefinition` 复检
 * 几何 / 属性，再在一个事务里"建点 + 按 joint id 建构件"：失败零写入、
 * 成功一步历史。`document` 由 {@link createMember} 读一次后传入。
 */
function createMemberFromCoordinates(
  service: StructEditService,
  rawCreate: Record<string, unknown>,
  document: ProjectDocumentV8,
): StructEditResult {
  // 与 HTTP create 同一套校验：几何 / 截面 / 释放 / 分段都在这里判。
  const parsed = parseMemberDefinition(rawCreate, document)
  if (!parsed.ok) return fail(parsed.issues)
  let createdId = 0
  let joints: readonly JointV7Info[] = []
  try {
    service.edit((store) => {
      store.transaction('新建构件', (tx) => {
        const created = tx.addJoints(parsed.geometry)
        joints = created.map((joint) => jointInfoOf(joint, {}))
        createdId = tx.addMemberV8({
          ...parsed.attributes,
          joints: created.map((joint) => joint.id),
        })
      })
    })
  } catch (error) {
    return fail([issue('create-member-failed', messageOf(error), 'member')])
  }
  const after = currentDocument(service)
  const member = after.ok
    ? after.document.members.find((candidate) => candidate.id === createdId)
    : undefined
  return {
    ok: true,
    action: 'create',
    id: createdId,
    ...(member === undefined ? {} : { member: memberV7Info(member) }),
    joints,
    issues: documentIssuesAfter(service),
  }
}

/**
 * 坐标便利入口（AI 工具 / 绘图对话框使用）。
 *
 * 与 `/api/struct/members` create 是**同一个实现**：{@link createMember}。
 * 保留这个函数名只是为了让调用点读起来仍像"从坐标建构件"；它同时接受
 * `joints` 请求体，行为与 HTTP create 逐字段一致。
 */
export function createMemberFromCoordsRequest(
  service: StructEditService,
  payload: unknown,
): StructEditResult {
  return createMember(service, payload, { allowCoordinates: true })
}

/**
 * **体块构件（solid）的 joints 入口**（AI 工具 `struct.add_solid_member` 使用）。
 *
 * ## 为什么单列一个入口，而不是复用 `createMember`
 *
 * 点画 / HTTP 的 `POST /api/struct/members` create 只接受
 * `DRAWABLE_MEMBER_KINDS`（frame / surface / cable）：体块的顶点编辑归
 * P5.1b / P6，接口面暂不开放（`parseMemberDefinition` 对 `kind:'solid'` 报
 * `member-kind-invalid`，有测试锁住这个拒绝）。但**模型层早就支持 solid**：
 * `store.addMemberV8` 的入口守卫会校验 joint 个数（文档表 4 / 6 / 8）、引用存在、
 * 不重复、截面族必须 solid；派生只接通 4 → tet4、8 → hex8（6 顶点楔形是文档
 * 预留）。AI 没有理由只能建梁柱与面，所以这里给一个**只收 joints** 的创建入口
 * （并把个数收窄到派生能接通的 4 / 8）。
 *
 * ## 与其它构件入口同一套口径
 *
 *  - 校验顺序与错误码沿用构件入口：`member-joints-count-invalid` /
 *    `member-joint-missing` / `member-joints-duplicate` /
 *    `member-section-missing` / `section-kind-mismatch` / `member-name-invalid`；
 *  - 写完仍由 store 的 `#assertMemberV8Definition` 收口（本函数只补"字段级
 *    错误一次列全"，不重写 store 的引用 / 族校验）；
 *  - 失败零写入（校正在 `service.edit` 之前），成功恰好一条 store 命令 = 一步历史。
 *
 * 请求体形状：`{ joints: [id...], sectionId: 'sec-N', name?: string }`。
 */
export function solidMemberCreateRequest(
  service: StructEditService,
  member: unknown,
): StructEditResult {
  if (!isRecord(member)) {
    return fail([
      issue(
        'member-invalid',
        `新建体块需要 member 对象（实际 ${describeValue(member)}）：` +
          '形如 { "joints": [1,2,3,4], "sectionId": "sec-3" }。',
        'member',
      ),
    ])
  }
  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document
  const documentErrors = documentErrorsOf(document, service.validationRegistries?.())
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

  const parsedJoints = parseJointIds(member['joints'], 'member.joints')
  if (!parsedJoints.ok) return fail(parsedJoints.issues)
  // 文档层的 joint 表允许 4 / 6 / 8（6 是计划 §3 预留的楔形），但**派生只接通
  // 4 → tet4、8 → hex8**（`SOLID_VERTEX_COUNTS`），6 会在派生入口
  // `view-solid-joints-invalid` 失败。创建入口只放行能派生的两种。
  if (!SOLID_VERTEX_COUNTS.includes(parsedJoints.ids.length as 4 | 8)) {
    return fail([
      issue(
        'member-joints-count-invalid',
        `体块（solid）需要 4 或 8 个 joint（4 → tet4 四面体、8 → hex8 六面体），` +
          `实际 ${parsedJoints.ids.length} 个；顶点个数决定派生单元类型，` +
          '不能按最近的形状静默解释（6 顶点楔形是文档预留、派生尚未接通）。',
        'member.joints',
      ),
    ])
  }

  const jointById = new Map(document.joints.map((joint) => [joint.id, joint] as const))
  const issues: StructEditIssue[] = []
  const seen = new Set<number>()
  const infos: JointV7Info[] = []
  const coords: Point3[] = []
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
    if (seen.has(id)) {
      issues.push(
        issue(
          'member-joints-duplicate',
          `member.joints[${index}]=${id} 与前一个引用重复：同一个节点不能在体块单元里出现两次` +
            '（会得到零体积 / 退化单元）。请为每个顶点用不同的 joint。',
          `member.joints[${index}]`,
        ),
      )
      continue
    }
    seen.add(id)
    infos.push(jointInfoOf(joint, { created: false }))
    coords.push([joint.coords[0], joint.coords[1], joint.coords[2]])
  }

  // 体块几何病态在**写入前**判（判据与派生 `solidVertices` 同一份）：
  // store 入口只查 joint id 的个数 / 存在 / 重复，不做坐标级的体积判据；而
  // `addMemberV8` 的刷新把派生失败吞掉，坏体块会"存得进去、算不出来"。
  if (issues.length === 0) {
    let duplicate: readonly [number, number] | undefined
    for (let i = 0; i < coords.length && duplicate === undefined; i += 1) {
      for (let j = i + 1; j < coords.length; j += 1) {
        const first = coords[i]
        const second = coords[j]
        if (first !== undefined && second !== undefined && nodeKey(first) === nodeKey(second)) {
          duplicate = [i, j]
          break
        }
      }
    }
    if (duplicate !== undefined) {
      const [i, j] = duplicate
      issues.push(
        issue(
          'member-vertices-duplicate',
          `体块的第 ${i + 1} 个与第 ${j + 1} 个顶点在节点容差内重合：派生会把它们合并成` +
            '同一节点、单元退化（零体积）。同一个节点不能在单元里出现两次。',
          'member.joints',
        ),
      )
    }
  }
  if (issues.length === 0) {
    const volumeIssue = solidVolumeIssue(coords)
    if (volumeIssue !== undefined) {
      issues.push(
        issue(
          'member-vertices-degenerate',
          `体块的顶点几何退化：` +
            (volumeIssue === 'inverted'
              ? '有符号体积为负——顶点顺序反了（左手系）。'
              : '有符号体积为零或近零——顶点共面 / 共线 / 重合。') +
            'femrs 对 Jacobian 取绝对值、不会报错，但结果不可解释。' +
            '请按右手法则重排：tet4 基面 1-2-3 自顶点 4 看逆时针；' +
            'hex8 底面 1-2-3-4 自外法向看逆时针、顶面 5-6-7-8 与底面一一对应。',
          'member.joints',
        ),
      )
    }
  }

  const rawSectionId = member['sectionId']
  const sectionId =
    typeof rawSectionId === 'string' && rawSectionId.length > 0 ? rawSectionId : undefined
  if (sectionId === undefined) {
    issues.push(
      issue(
        'member-section-missing',
        '体块构件没有 sectionId：v8 的体块截面只有 materialId，体块刚度（E / ν / ρ）全部来自它。' +
          '请先用 struct.add_section（category:"solid"）建一条体块截面。',
        'member.sectionId',
      ),
    )
  } else if (!document.solidSections.some((candidate) => candidate.id === sectionId)) {
    const otherFamily = (['frame', 'surface', 'cable'] as const).find((family) =>
      (family === 'frame'
        ? document.frameSections
        : family === 'surface'
          ? document.surfaceSections
          : document.cableSections
      ).some((candidate) => candidate.id === sectionId),
    )
    if (otherFamily !== undefined) {
      issues.push(
        issue(
          'section-kind-mismatch',
          `截面 ${JSON.stringify(sectionId)} 属于另一族（${otherFamily}）：` +
            '体块构件只能引用体块截面（solidSections）：体块的刚度只由材料 E / ν 与顶点几何决定，' +
            '框架 / 面 / 索截面派生不出实体单元。',
          'member.sectionId',
        ),
      )
    } else {
      issues.push(
        issue(
          'member-section-missing',
          `截面 ${JSON.stringify(sectionId)} 不是当前文档里的体块截面（可能已被删除）。` +
            `可用体块截面：${
              document.solidSections
                .map((candidate) => `${JSON.stringify(candidate.id)} ${candidate.name}`)
                .join('、') || '（没有）'
            }。`,
          'member.sectionId',
        ),
      )
    }
  }

  const rawName = member['name']
  if (
    rawName !== undefined &&
    rawName !== null &&
    (typeof rawName !== 'string' || rawName.trim() === '')
  ) {
    issues.push(
      issue(
        'member-name-invalid',
        `构件名称必须是非空字符串（或省略），实际 ${describeValue(rawName)}。`,
        'member.name',
      ),
    )
  }
  if (issues.length > 0) return fail(issues)

  let createdId = 0
  try {
    service.edit((store) => {
      createdId = store.addMemberV8({
        kind: 'solid',
        joints: [...parsedJoints.ids],
        sectionId: sectionId as string,
        ...(typeof rawName === 'string' && rawName.trim() !== '' ? { name: rawName.trim() } : {}),
      })
    })
  } catch (error) {
    return fail([issue('create-member-failed', messageOf(error), 'member')])
  }
  const after = currentDocument(service)
  const created = after.ok
    ? after.document.members.find((candidate) => candidate.id === createdId)
    : undefined
  return {
    ok: true,
    action: 'create',
    id: createdId,
    ...(created === undefined ? {} : { member: memberV7Info(created) }),
    joints: infos,
    issues: documentIssuesAfter(service),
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
  const geometryIssues = validateMemberGeometryUpdate(
    previous,
    patch,
    document,
    points,
    previous.kind === 'surface' ? 'member.corners' : 'member.points',
  )
  if (geometryIssues.length > 0) return fail(geometryIssues)
  let joints: readonly JointV7Info[] = []
  try {
    service.edit((store) => {
      store.transaction(`改构件 ${id} 几何`, (tx) => {
        const created = tx.addJoints(points)
        joints = created.map((joint) => jointInfoOf(joint, {}))
        tx.updateMemberV8(
          id,
          { ...patch, joints: created.map((joint) => joint.id) } as MemberV8Patch,
          'patch',
        )
      })
    })
  } catch (error) {
    return fail([issue('member-update-failed', messageOf(error), 'member')])
  }
  const after = currentDocument(service)
  const member = after.ok ? after.document.members.find((candidate) => candidate.id === id) : undefined
  return {
    ok: true,
    action: 'update',
    id,
    ...(member === undefined ? {} : { member: memberV7Info(member) }),
    joints,
    issues: documentIssuesAfter(service),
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

/**
 * 统一的"旧几何字段已删除"拒绝：说明**怎么改用 joints**，而不是只说"不支持"。
 *
 * v7 硬切后，构件几何只能按 joint id 表达；按坐标写入会按坐标重新合并出
 * **新身份**，编组 / 支座 / 荷载 / 结果绑定会跟着漂移。
 */
function legacyGeometryIssue(removed: readonly string[]): StructEditIssue {
  return issue(
    'legacy-v6-edit-removed',
    `构件几何不再接受 ${removed.join(' / ')}：v7 只按 **joints**（节点 id）表达几何；` +
      '请先 POST /api/struct/joints 建点（返回 joint id），再用 {"joints":[...]} 写入；' +
      '移动节点请用 PATCH /api/struct/joints/:id。',
    'member',
  )
}

/* ═══════════ v7 节点属性（支座 / 局部系） / 编组 / 刚性连接编辑端点 ═══════════
 *
 * ADR-0057 起支座与局部坐标系都是**节点属性**：没有独立支座实体，也没有
 * `/api/struct/supports` 端点。写入口只有 `PATCH /api/struct/joints/:id`
 * （`{ name?, coords?, csys?, support?, mass? }`，null = 清除）与
 * `POST /api/struct/joints`（建点时一并带上属性）。
 *
 * 下面保留的只是**支座 / 局部系的字段校验**（与文档层 `joint-csys-*` /
 * `support-*` 同一份判据），供节点端点复用；支座不再是可寻址实体，因此没有
 * 任何按 id 的 create/patch/remove 入口。
 *
 * ## 统一校验：为什么字段级错误在这里先查一遍
 *
 * store 的 `setJointSupport` / `setJointCsys` 会拒绝非法内容，但错误是整条一句话
 * （`joint-update-failed`），属性面板没法把红框打在 `support.fixed` 或
 * `csys.x[2]` 上。这里用与数据层**同一份**判据（`#assertSupportMechanics` /
 * `#assertJointCsys` 的输入形状 / 单位 / 正交 / 右手、预设与掩码唯一映射）
 * 提前给出逐字段问题；两层容差不同会造成"端点拒绝、store 接受"的分裂结论。
 * ═══════════════════════════════════════════════════════════════════════════ */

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
 * 解析一个**节点支座属性**（`JointSupport`，不再带 `joint` 锚点）。
 *
 * 只做字段级检查并把问题一次列全；力学语义（自定义掩码、弹簧非负 / 预设要求）
 * 与 store 的 `setJointSupport` 共用同一套规则，这里提前给出字段定位。
 * 锚点就是节点本身，因此没有"joint 是否存在"这一层（由节点端点负责 404）。
 */
function parseJointSupport(
  raw: unknown,
  fieldPrefix: string,
):
  | { readonly ok: true; readonly support: JointSupport }
  | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'support-invalid',
          `${fieldPrefix} 必须是对象（实际 ${describeValue(raw)}）：` +
            '请求体应形如 {"preset":"fixed"} 或 {"preset":"spring","springs":[1e8,1e8,1e8,0,0,0]}。' +
            '给 null 表示清除该节点的支座。',
          fieldPrefix,
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const unknown = Object.keys(raw).filter(
    (key) => !(['preset', 'fixed', 'springs', 'settlement'] as readonly string[]).includes(key),
  )
  if (unknown.length > 0) {
    issues.push(
      issue(
        'support-unknown-field',
        `${fieldPrefix} 含未知字段 ${unknown.map((key) => JSON.stringify(key)).join('、')}；` +
          '支座只有 preset / fixed / springs / settlement（局部轴已上移成节点的 csys）。',
        `${fieldPrefix}.${unknown[0] ?? ''}`,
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
        `${fieldPrefix}.preset`,
      ),
    )
  }

  const fixed = raw['fixed']
  if (fixed !== undefined && fixed !== null) {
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
    } else if (parsed.some((value) => value < 0)) {
      issues.push(
        issue(
          'support-springs-invalid',
          'springs 的六个分量必须非负（负刚度会让结构自激失稳），' +
            `实际 ${describeValue(raw['springs'])}。`,
          `${fieldPrefix}.springs`,
        ),
      )
    } else {
      springs = parsed
    }
  }
  if (preset === 'spring' && springs === undefined) {
    issues.push(
      issue(
        'support-springs-missing',
        '预设 spring 必须给出 6 个弹簧刚度 springs（0 = 该分量不约束，不是"缺省无穷大"）。',
        `${fieldPrefix}.springs`,
      ),
    )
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

  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    support: {
      preset: preset as SupportPreset,
      ...(typeof fixed === 'number' ? { fixed } : {}),
      ...(springs === undefined ? {} : { springs }),
      ...(settlement === undefined ? {} : { settlement }),
    },
  }
}

/* ═══════════════ v6 名称的兼容入口（v7 语义，旧请求体 4xx） ═══════════════
 *
 * 旧的 `/api/struct/nodes`、`/api/struct/restraints`、`/api/struct/links` 端点
 * 已删除；这三个函数只为仍在用旧名字的调用方（AI 工具）保留**同名的 v7 语义
 * 入口**：请求体必须给 joint id / v7 荷载，旧坐标字段显式返回 4xx 并说明改法。
 * ═══════════════════════════════════════════════════════════════════════ */

/** 旧 `nodes` 名称：v7 里建点 / 删点 / 移动都按 joint（id 或坐标）。 */
export function nodesRequest(service: StructEditService, payload: unknown): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const action = payload['action']
  if (action === 'create') {
    const point = payload['point']
    if (!isPoint3(point)) {
      return fail([
        issue(
          'legacy-v6-edit-removed',
          '建点只接受 point（3 个有限数，米），再调 POST /api/struct/joints；' +
            `实际 ${describeValue(point)}。`,
          'point',
        ),
      ])
    }
    let id = 0
    try {
      service.edit((store) => {
        id = store.addJoint([point[0], point[1], point[2]])
      })
    } catch (error) {
      return fail([issue('joint-create-failed', messageOf(error), 'point')])
    }
    return { ok: true, action: 'create', id, issues: documentIssuesAfter(service) }
  }
  if (action === 'remove') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail([
        issue(
          'legacy-v6-edit-removed',
          '删点按 joint id（DELETE /api/struct/joints/:id）；旧的 index 已删除。',
          'id',
        ),
      ])
    }
    let summary: MemberCascadeRemoval | undefined
    try {
      service.edit((store) => {
        const removed = store.removeJoint(id)
        if (cascadeRemovalHasContent(removed)) summary = removed
      })
    } catch (error) {
      return fail([issue('joint-remove-failed', messageOf(error), 'id')])
    }
    return {
      ok: true,
      action: 'remove',
      id,
      issues: documentIssuesAfter(service),
      ...(summary === undefined ? {} : { cascaded: summary }),
    }
  }
  if (action === 'move') {
    const from = payload['from']
    const delta = payload['delta']
    if (!isPoint3(from) || !isPoint3(delta)) {
      return fail([
        issue(
          'delta-invalid',
          '移动节点需要 from / delta 两个 [x,y,z]（米）；按节点身份移动请用 PATCH /api/struct/joints/:id。',
          'from',
        ),
      ])
    }
    let counts: GeometryMoveCounts | undefined
    try {
      service.edit((store) => {
        counts = store.moveJoint({ from, delta })
      })
    } catch (error) {
      return fail([issue('joint-move-failed', messageOf(error), 'from')])
    }
    return {
      ok: true,
      action: 'move',
      issues: documentIssuesAfter(service),
      ...(counts === undefined ? {} : { counts }),
    }
  }
  return fail([
    issue(
      'action-invalid',
      `action=${describeValue(action)} 不受支持；可用值：create / remove / move（v7 语义）。`,
      'action',
    ),
  ])
}

/* ══════════════════ 连接（Link）：v7 里是 members 的 kind:'link' ══════════════════
 *
 * 旧 `POST /api/struct/links { link:{ positions } }` 的坐标入口已删除；v7 的
 * 连接与构件同构：两端是 **joint id**（`link.joints`），刚度仍按全局 6 个
 * 对角分量存。请求体只有坐标（positions）时显式 4xx，不做"坐标 → joint"再
 * 换算（那会让端点身份变成按坐标合并出来的新身份）。
 * ═════════════════════════════════════════════════════════════════════════════ */

/** Link 允许的字段（创建用；旧的 positions 单独识别并 4xx）。 */
const LINK_DEFINITION_FIELDS = [
  'kind',
  'joints',
  'stiffness',
  'linkPropertyId',
  'beta',
  'linkAxes',
  'linkGround',
  'name',
] as const

/** Link 补丁允许的字段（`kind` 不可改；其余新字段与创建共用语义）。 */
const LINK_PATCH_FIELDS = [
  'joints',
  'stiffness',
  'linkPropertyId',
  'beta',
  'linkAxes',
  'linkGround',
  'name',
] as const

/** 6 个非负有限刚度；逐分量列问题，全 0 单独拒绝。 */
function parseLinkStiffness(
  raw: unknown,
  field: string,
): { readonly ok: true; readonly stiffness: SixDof } | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          'link-stiffness-invalid',
          `${field} 必须是 6 个非负有限数 [kX,kY,kZ,kθX,kθY,kθZ]（平动 N/m、转动 N·m/rad），` +
            `实际 ${describeValue(raw)}。`,
          field,
        ),
      ],
    }
  }
  const issues: StructEditIssue[] = []
  const values: number[] = []
  for (const [index, candidate] of raw.entries()) {
    const label = `k${String(index + 1)}`
    if (typeof candidate !== 'number' || !Number.isFinite(candidate)) {
      issues.push(
        issue(
          'link-stiffness-nonfinite',
          `${field}[${index}]（${label}）不是有限数值（实际 ${describeValue(candidate)}）；` +
            'NaN / Infinity 会让刚度矩阵无法组装。',
          `${field}[${index}]`,
        ),
      )
      continue
    }
    if (candidate < 0) {
      issues.push(
        issue(
          'link-stiffness-negative',
          `${label} 不能为负（${field}[${index}]=${candidate}）：负刚度会让结构自激失稳。`,
          `${field}[${index}]`,
        ),
      )
      continue
    }
    values.push(candidate)
  }
  if (raw.length !== 6) {
    issues.push(
      issue(
        'link-stiffness-invalid',
        `${field} 必须有 6 个分量（实际 ${raw.length} 个）；量级顺序 [kX,kY,kZ,kθX,kθY,kθZ]。`,
        field,
      ),
    )
  }
  if (issues.length > 0) return { ok: false, issues }
  if (values.every((value) => value === 0)) {
    return {
      ok: false,
      issues: [
        issue(
          'link-stiffness-all-zero',
          '六个刚度全为 0 等于没连：0 表示该分量不连接，六个都 0 对刚度矩阵没有任何贡献；' +
            '请至少给一个非零刚度，或不要新建这条连接。',
          field,
        ),
      ],
    }
  }
  return { ok: true, stiffness: values as unknown as SixDof }
}

/**
 * 连接的两端 joint id：通常 2 个、存在；`linkGround === true` 时允许 1 个
 *（该 joint 是 i 端，j 端接地，ADR-0100 §2.3）。
 *
 * 与构件 / 编组共用 `parseEntityIdList`：个数检查排在存在性之前（三个 id 的
 * 请求应报"个数不对"，而不是两条"节点不存在"），错误码与文案保持连接端点
 * 原契约。"不重合"不在这里拒绝——自连接是 v6 迁移会产生的合法文档，派生给
 * `link-self-connection` warning。
 */
function parseLinkJoints(
  raw: unknown,
  document: ProjectDocumentV8,
  field: string,
  linkGround: boolean | undefined,
): { readonly ok: true; readonly joints: readonly number[] } | { readonly ok: false; readonly issues: readonly StructEditIssue[] } {
  const byId = new Map(document.joints.map((joint) => [joint.id, joint] as const))
  if (Array.isArray(raw)) {
    const count = raw.length
    if (linkGround === true && count === 2) {
      return {
        ok: false,
        issues: [
          issue(
            'link-ground-not-applicable',
            `${field} 有 2 个 joint 却给了 linkGround=true：linkGround 只用于 1 个 joint 的落地 Link` +
              '（此时 j 端自动接地）。请删除 linkGround，或删掉 j 端 joint 并保留 i 端。',
            field,
          ),
        ],
      }
    }
    if (count === 1 && linkGround !== true) {
      return {
        ok: false,
        issues: [
          issue(
            'link-joints-count-invalid',
            `${field} 只有 1 个 joint id：只有 linkGround=true 的落地 Link 才允许 1 个 joint` +
              '（该 joint 为 i 端，j 端接地）；否则必须恰有 2 个 joint id（连接的两端）。',
            field,
          ),
        ],
      }
    }
    if (count !== 1 && count !== 2) {
      return {
        ok: false,
        issues: [
          issue(
            'link-joints-count-invalid',
            `${field} 必须恰有 2 个 joint id（连接的两端；linkGround=true 时允许 1 个），` +
              `实际 ${count} 个。`,
            field,
          ),
        ],
      }
    }
  }
  const parsed = parseEntityIdList<StructEditIssue>(raw, {
    field,
    exists: (id) => byId.has(id),
    onNotArray: (value) =>
      issue(
        'joint-ids-invalid',
        `${field} 必须是非空的节点 id 数组（正整数 joint id），实际 ${describeValue(value)}；` +
          'v7 构件只存 joints 引用，几何来自文档的 joints 表。',
        field,
      ),
    onInvalid: (candidate, index) =>
      issue(
        'joint-id-invalid',
        `${field}[${index}]=${describeValue(candidate)} 不是正整数节点编号。`,
        `${field}[${index}]`,
      ),
    onMissing: (id, index) =>
      issue(
        'joint-not-found',
        `${field}[${index}]=${id} 不在当前文档中；请先 POST /api/struct/joints 建点。`,
        `${field}[${index}]`,
      ),
  })
  if (!parsed.ok) return parsed
  return { ok: true, joints: parsed.ids }
}

/** `linkGround`：布尔；`null` 清除；缺键 = 保持原值。 */
function parseLinkGround(
  raw: Record<string, unknown>,
  field: string,
  issues: StructEditIssue[],
): FieldOutcome<boolean> {
  if (!hasOwn(raw, 'linkGround')) return { kind: 'absent' }
  const value = raw['linkGround']
  if (value === null) return { kind: 'clear' }
  if (typeof value !== 'boolean') {
    issues.push(
      issue(
        'link-ground-invalid',
        `${field}=${describeValue(value)} 非法：linkGround 必须是布尔值（true = 1 个 joint 的落地 Link，j 端接地）。`,
        field,
      ),
    )
    return { kind: 'absent' }
  }
  return { kind: 'value', value }
}

/** `linkPropertyId`：非空字符串；`null` 清除；缺键 = 保持原值。 */
function parseLinkPropertyId(
  raw: Record<string, unknown>,
  field: string,
  issues: StructEditIssue[],
): FieldOutcome<string> {
  if (!hasOwn(raw, 'linkPropertyId')) return { kind: 'absent' }
  const value = raw['linkPropertyId']
  if (value === null) return { kind: 'clear' }
  if (typeof value !== 'string' || value.trim() === '') {
    issues.push(
      issue(
        'link-property-id-invalid',
        `${field}=${describeValue(value)} 非法：linkPropertyId 必须是 doc.linkProperties[].id 的非空字符串` +
          '（如 linkprop-1）；null = 清除引用。',
        field,
      ),
    )
    return { kind: 'absent' }
  }
  return { kind: 'value', value }
}

/** `beta`（Link Angle，弧度）：有限数；`null` 清除；缺键 = 保持原值。 */
function parseLinkBeta(
  raw: Record<string, unknown>,
  field: string,
  issues: StructEditIssue[],
): FieldOutcome<number> {
  if (!hasOwn(raw, 'beta')) return { kind: 'absent' }
  const value = raw['beta']
  if (value === null) return { kind: 'clear' }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    issues.push(
      issue(
        'link-beta-invalid',
        `${field}=${describeValue(value)} 非法：Link 的 beta 必须是有限数（弧度，绕局部 1 轴；` +
          '90° 应写 1.5707963267948966）；NaN / Infinity 会让局部轴变成 NaN。',
        field,
      ),
    )
    return { kind: 'absent' }
  }
  return { kind: 'value', value }
}

/** `linkAxes`：`{ x:[x,y,z], y:[x,y,z] }`，两向量非零且不平行；`null` 清除。 */
function parseLinkAxes(
  raw: Record<string, unknown>,
  field: string,
  issues: StructEditIssue[],
): FieldOutcome<{ readonly x: Point3; readonly y: Point3 }> {
  if (!hasOwn(raw, 'linkAxes')) return { kind: 'absent' }
  const value = raw['linkAxes']
  if (value === null) return { kind: 'clear' }
  const vector = (input: unknown): Point3 | undefined => {
    if (!Array.isArray(input) || input.length !== 3) return undefined
    const [x, y, z] = input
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
  if (!isRecord(value)) {
    issues.push(
      issue(
        'link-axes-invalid',
        `${field}=${describeValue(value)} 非法：必须是 { x:[x,y,z], y:[x,y,z] } 对象（方向向量）。`,
        field,
      ),
    )
    return { kind: 'absent' }
  }
  const x = vector(value['x'])
  const y = vector(value['y'])
  if (x === undefined || y === undefined) {
    issues.push(
      issue(
        'link-axes-invalid',
        `${field} 的 x / y 必须是 3 个有限数（方向向量）；实际 x=${describeValue(value['x'])}、` +
          `y=${describeValue(value['y'])}。`,
        field,
      ),
    )
    return { kind: 'absent' }
  }
  const normX = Math.hypot(x[0], x[1], x[2])
  const normY = Math.hypot(y[0], y[1], y[2])
  if (!(normX > 0) || !(normY > 0)) {
    issues.push(
      issue(
        'link-axes-invalid',
        `${field} 的 x / y 必须是非零方向向量；实际 |x|=${normX}、|y|=${normY}。`,
        field,
      ),
    )
    return { kind: 'absent' }
  }
  const crossNorm = Math.hypot(
    x[1] * y[2] - x[2] * y[1],
    x[2] * y[0] - x[0] * y[2],
    x[0] * y[1] - x[1] * y[0],
  )
  if (!(crossNorm > LOCAL_AXES_TOLERANCE * normX * normY)) {
    issues.push(
      issue(
        'link-axes-invalid',
        `${field} 的 x 与 y 平行（|x×y|/(|x||y|)=${crossNorm / (normX * normY)}）：` +
          '无法确定局部 z = x × y 的方向。请给出两个不共线的方向向量。',
        field,
      ),
    )
    return { kind: 'absent' }
  }
  return { kind: 'value', value: { x, y } }
}

/** linkPropertyId 引用必须存在于当前文档的 `linkProperties`。 */
function linkPropertyReferenceIssue(
  document: ProjectDocumentV8,
  propertyId: string,
  field: string,
): StructEditIssue | undefined {
  const properties = Array.isArray(document.linkProperties) ? document.linkProperties : []
  if (properties.some((property) => property.id === propertyId)) return undefined
  return issue(
    'link-property-not-found',
    `${field}=${JSON.stringify(propertyId)} 不在当前文档的 linkProperties 中；` +
      `可用属性：${properties.map((property) => property.id).join(' / ') || '（空）'}。` +
      '请先新建 Link 属性（POST /api/struct/definitions/link-property 或 struct.add_link_property）。',
    field,
  )
}

/** 连接创建 / 补丁里出现的字段；`positions` 是已删除的 v6 几何。 */
function linkLegacyGeometryIssue(raw: Record<string, unknown>): StructEditIssue | undefined {
  const removed = ['positions', 'member', 'end'].filter((key) => raw[key] !== undefined)
  if (removed.length === 0) return undefined
  return issue(
    'legacy-v6-edit-removed',
    `连接不再接受 ${removed.join(' / ')}：v7 里 Link 是 members 的 kind:"link"，` +
      '两端按 **joint id** 引用（{"joints":[i,j]}）。请先 POST /api/struct/joints 建点；' +
      '旧的按坐标入口已删除。',
    'link',
  )
}

/** 连接成功响应（带派生 warning：悬空端点必须当场告诉用户）。 */
function linkSuccess(
  service: StructEditService,
  action: 'create' | 'update',
  id: number,
  extra: { readonly joints?: readonly number[] },
): StructEditResult {
  const current = currentDocument(service)
  const member = current.ok
    ? current.document.members.find((candidate) => candidate.id === id && candidate.kind === 'link')
    : undefined
  return {
    ok: true,
    action,
    id,
    ...(member === undefined ? {} : { member: memberV7Info(member) }),
    ...(extra.joints === undefined ? {} : {
      joints: extra.joints.map((jointId) => {
        const joint = current.ok ? current.document.joints.find((entry) => entry.id === jointId) : undefined
        return joint === undefined ? { id: jointId, coords: [0, 0, 0] as Point3 } : jointInfoOf(joint)
      }),
    }),
    issues: documentIssuesAfter(service),
    ...derivedWarningsAfter(service),
  }
}

/**
 * `POST /api/struct/links`：**只收 v7 请求体**（`{ link:{ joints, stiffness, name? } }`）。
 *
 * 端点名为了兼容旧调用方（AI 工具 / 脚本）保留；`action:'create'|'update'` 走
 * v7 连接写入口，`action:'remove'` 删除 `kind:'link'` 构件。旧 `positions` 坐标体
 * 显式 4xx（`legacy-v6-edit-removed`）。
 */
export function linksRequest(service: StructEditService, payload: unknown): StructEditResult {
  if (!isRecord(payload)) {
    return fail([issue('request-invalid', '请求体必须是 JSON 对象。', 'body')])
  }
  const action = payload['action']
  if (action === 'remove') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail([issue('id-invalid', `删除连接需要正整数 id，实际 ${describeValue(id)}。`, 'id')])
    }
    const current = currentDocument(service)
    if (!current.ok) return current.result
    if (!current.document.members.some((member) => member.id === id && member.kind === 'link')) {
      return fail([issue('link-not-found', `连接 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
    }
    try {
      service.edit((store) => {
        store.removeMember(id)
      })
    } catch (error) {
      return fail([issue('link-remove-failed', messageOf(error), 'id')])
    }
    return { ok: true, action: 'remove', id, issues: documentIssuesAfter(service) }
  }

  const current = currentDocument(service)
  if (!current.ok) return current.result
  const document = current.document

  if (action === 'create') {
    const rawLink = payload['link']
    if (!isRecord(rawLink)) {
      return fail([
        issue(
          'link-invalid',
          '新建连接需要 link 对象：{"action":"create","link":' +
            '{"kind":"link","joints":[1,2],"stiffness":[0,0,1e6,0,0,0]}}。' +
            `实际 ${describeValue(rawLink)}。`,
          'link',
        ),
      ])
    }
    const legacy = linkLegacyGeometryIssue(rawLink)
    if (legacy !== undefined) return fail([legacy])
    const unknown = Object.keys(rawLink).filter(
      (key) => !(LINK_DEFINITION_FIELDS as readonly string[]).includes(key),
    )
    if (unknown.length > 0) {
      return fail([
        issue(
          'link-field-unsupported',
          `连接定义含未知字段 ${unknown.map((key) => JSON.stringify(key)).join('、')}；` +
            `可用字段：${LINK_DEFINITION_FIELDS.join(' / ')}。`,
          `link.${unknown[0] ?? ''}`,
        ),
      ])
    }
    if (rawLink['kind'] !== undefined && rawLink['kind'] !== 'link') {
      return fail([
        issue(
          'link-kind-invalid',
          `连接定义里 kind=${describeValue(rawLink['kind'])}；Link 的 kind 固定为 "link"。`,
          'link.kind',
        ),
      ])
    }
    const documentErrors = documentErrorsOf(document, service.validationRegistries?.())
    if (documentErrors.length > 0) {
      return fail([
        issue(
          'document-invalid',
          `当前文档有 ${documentErrors.length} 个 error，新建连接会叠加在不自洽的模型上；` +
            '请先修好（定义页 / 文件页的问题清单），再建连接。',
          'document',
        ),
        ...documentErrors,
      ])
    }
    const fieldIssues: StructEditIssue[] = []
    const linkGround = parseLinkGround(rawLink, 'link.linkGround', fieldIssues)
    const beta = parseLinkBeta(rawLink, 'link.beta', fieldIssues)
    const linkPropertyId = parseLinkPropertyId(rawLink, 'link.linkPropertyId', fieldIssues)
    const linkAxes = parseLinkAxes(rawLink, 'link.linkAxes', fieldIssues)
    if (fieldIssues.length > 0) return fail(fieldIssues)
    const joints = parseLinkJoints(
      rawLink['joints'],
      document,
      'link.joints',
      linkGround.kind === 'value' ? linkGround.value : undefined,
    )
    if (!joints.ok) return fail(joints.issues)
    const hasStiffness = rawLink['stiffness'] !== undefined
    if (!hasStiffness && linkPropertyId.kind !== 'value') {
      return fail([
        issue(
          'link-stiffness-required',
          'Link 至少需要 linkPropertyId（引用 linkProperties 里的属性）或 stiffness' +
            '（6 个兼容对角刚度，N/m、N·m/rad）之一；两者都没有时这条连接没有任何刚度定义。',
          'link',
        ),
      ])
    }
    let stiffness: SixDof | undefined
    if (hasStiffness) {
      const parsed = parseLinkStiffness(rawLink['stiffness'], 'link.stiffness')
      if (!parsed.ok) return fail(parsed.issues)
      stiffness = parsed.stiffness
    }
    if (linkPropertyId.kind === 'value') {
      const referenceIssue = linkPropertyReferenceIssue(
        document,
        linkPropertyId.value,
        'link.linkPropertyId',
      )
      if (referenceIssue !== undefined) return fail([referenceIssue])
    }
    const name = rawLink['name']
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) {
      return fail([issue('link-name-invalid', `连接名称必须是非空字符串（实际 ${describeValue(name)}）。`, 'link.name')])
    }
    const definition: Record<string, unknown> = { kind: 'link', joints: joints.joints }
    // 并存时两个字段都写入：契约以 linkPropertyId 为准并让 v10 校验器
    // 产出 `member-link-property-stiffness-ignored` warning（不升硬错误）。
    if (stiffness !== undefined) definition['stiffness'] = stiffness
    if (linkPropertyId.kind === 'value') definition['linkPropertyId'] = linkPropertyId.value
    if (beta.kind === 'value') definition['beta'] = beta.value
    if (linkAxes.kind === 'value') definition['linkAxes'] = linkAxes.value
    if (linkGround.kind === 'value') definition['linkGround'] = linkGround.value
    if (typeof name === 'string') definition['name'] = name
    let createdId = 0
    try {
      service.edit((store) => {
        createdId = store.addMemberV8(definition as unknown as MemberV8Definition)
      })
    } catch (error) {
      return fail([issue('create-link-failed', messageOf(error), 'link')])
    }
    return linkSuccess(service, 'create', createdId, { joints: joints.joints })
  }

  if (action === 'update') {
    const id = payload['id']
    if (!isEntityId(id)) {
      return fail([issue('id-invalid', `更新连接需要正整数 id，实际 ${describeValue(id)}。`, 'id')])
    }
    const existing = document.members.find((member) => member.id === id && member.kind === 'link')
    if (existing === undefined) {
      return fail([issue('link-not-found', `连接 id ${id} 不在当前文档中，可能已被删除。`, 'id')])
    }
    const rawPatch = payload['patch']
    if (!isRecord(rawPatch)) {
      return fail([issue('link-patch-invalid', `更新连接需要 patch 对象（实际 ${describeValue(rawPatch)}）。`, 'patch')])
    }
    const legacy = linkLegacyGeometryIssue(rawPatch)
    if (legacy !== undefined) return fail([legacy])
    if (Object.keys(rawPatch).length === 0) {
      return fail([
        issue(
          'link-patch-empty',
          '连接补丁没有给出任何要修改的字段；请至少给 joints / stiffness / linkPropertyId / ' +
            'beta / linkAxes / linkGround / name 之一（可选字段用 null 清除）。',
          'patch',
        ),
      ])
    }
    if (Object.hasOwn(rawPatch, 'kind')) {
      return fail([
        issue(
          'link-kind-immutable',
          'Link 的 kind 固定为 "link"，不能通过补丁修改；要换种类请删除后重建。',
          'patch.kind',
        ),
      ])
    }
    const unknown = Object.keys(rawPatch).filter(
      (key) => !(LINK_PATCH_FIELDS as readonly string[]).includes(key),
    )
    if (unknown.length > 0) {
      return fail([
        issue(
          'link-patch-unknown-field',
          `连接补丁含未知字段 ${unknown.map((key) => JSON.stringify(key)).join('、')}；` +
            `可用字段：${LINK_PATCH_FIELDS.join(' / ')}。`,
          `patch.${unknown[0] ?? ''}`,
        ),
      ])
    }
    const fieldIssues: StructEditIssue[] = []
    const linkGround = parseLinkGround(rawPatch, 'patch.linkGround', fieldIssues)
    const beta = parseLinkBeta(rawPatch, 'patch.beta', fieldIssues)
    const linkPropertyId = parseLinkPropertyId(rawPatch, 'patch.linkPropertyId', fieldIssues)
    const linkAxes = parseLinkAxes(rawPatch, 'patch.linkAxes', fieldIssues)
    if (fieldIssues.length > 0) return fail(fieldIssues)
    const patch: Record<string, unknown> = {}
    let joints: readonly number[] | undefined
    const effectiveLinkGround =
      linkGround.kind === 'value'
        ? linkGround.value
        : linkGround.kind === 'clear'
          ? undefined
          : existing.linkGround
    if (rawPatch['joints'] !== undefined) {
      const parsed = parseLinkJoints(
        rawPatch['joints'],
        document,
        'patch.joints',
        effectiveLinkGround,
      )
      if (!parsed.ok) return fail(parsed.issues)
      patch['joints'] = parsed.joints
      joints = parsed.joints
    }
    const effectiveJoints = joints ?? existing.joints
    if (effectiveJoints.length === 2 && effectiveLinkGround === true) {
      return fail([
        issue(
          'link-ground-not-applicable',
          '这条 Link 有 2 个 joint 却带有 linkGround=true：linkGround 只用于 1 个 joint 的落地 Link' +
            '（j 端自动接地）。请用 {"linkGround":null} 清除它，或删掉 j 端 joint 并保留 i 端。',
          Object.hasOwn(rawPatch, 'linkGround') ? 'patch.linkGround' : 'patch.joints',
        ),
      ])
    }
    if (effectiveJoints.length === 1 && effectiveLinkGround !== true) {
      return fail([
        issue(
          'link-joints-count-invalid',
          '这条 Link 只有 1 个 joint：必须同时 linkGround=true（该 joint 为 i 端，j 端接地）；' +
            '否则必须恰有 2 个 joint id。',
          Object.hasOwn(rawPatch, 'joints') ? 'patch.joints' : 'patch.linkGround',
        ),
      ])
    }
    let effectiveStiffness: SixDof | undefined = existing.stiffness
    if (rawPatch['stiffness'] !== undefined) {
      if (rawPatch['stiffness'] === null) {
        patch['stiffness'] = null
        effectiveStiffness = undefined
      } else {
        const parsed = parseLinkStiffness(rawPatch['stiffness'], 'patch.stiffness')
        if (!parsed.ok) return fail(parsed.issues)
        patch['stiffness'] = parsed.stiffness
        effectiveStiffness = parsed.stiffness
      }
    }
    if (linkPropertyId.kind === 'value') patch['linkPropertyId'] = linkPropertyId.value
    else if (linkPropertyId.kind === 'clear') patch['linkPropertyId'] = null
    if (beta.kind === 'value') patch['beta'] = beta.value
    else if (beta.kind === 'clear') patch['beta'] = null
    if (linkAxes.kind === 'value') patch['linkAxes'] = linkAxes.value
    else if (linkAxes.kind === 'clear') patch['linkAxes'] = null
    if (linkGround.kind === 'value') patch['linkGround'] = linkGround.value
    else if (linkGround.kind === 'clear') patch['linkGround'] = null
    const effectivePropertyId =
      linkPropertyId.kind === 'value'
        ? linkPropertyId.value
        : linkPropertyId.kind === 'clear'
          ? undefined
          : existing.linkPropertyId
    if (effectivePropertyId !== undefined) {
      const referenceIssue = linkPropertyReferenceIssue(
        document,
        effectivePropertyId,
        'patch.linkPropertyId',
      )
      if (referenceIssue !== undefined) return fail([referenceIssue])
    } else if (effectiveStiffness === undefined) {
      return fail([
        issue(
          'link-stiffness-required',
          '清除 linkPropertyId 后这条 Link 既没有 Link 属性也没有 stiffness（6 个兼容对角刚度）：' +
            '请同时给出 stiffness，或改引用到另一条 Link 属性。',
          Object.hasOwn(rawPatch, 'linkPropertyId') ? 'patch.linkPropertyId' : 'patch.stiffness',
        ),
      ])
    }
    if (Object.hasOwn(rawPatch, 'name')) {
      const name = rawPatch['name']
      if (name === null) {
        patch['name'] = null
      } else if (typeof name === 'string' && name.trim() !== '') {
        patch['name'] = name
      } else {
        return fail([
          issue('link-name-invalid', `连接名称必须是非空字符串或 null（清除），实际 ${describeValue(name)}。`, 'patch.name'),
        ])
      }
    }
    try {
      service.edit((store) => {
        store.updateMemberV8(id, patch as MemberV8Patch, 'patch')
      })
    } catch (error) {
      return fail([issue('link-update-failed', messageOf(error), 'patch')])
    }
    return linkSuccess(service, 'update', id, joints === undefined ? {} : { joints })
  }

  return fail([
    issue(
      'action-invalid',
      `action=${describeValue(action)} 不受支持；可用值：create / update / remove。`,
      'action',
    ),
  ])
}
