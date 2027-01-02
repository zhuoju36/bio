/**
 * **结构编辑类 AI 工具**（构件 / 荷载 / 撤销 / 重做）——服务端执行。
 *
 * ## 为什么这组工具不放进 `@building-in-one/bio-plugin-struct-tools`
 *
 * 该包只依赖编排服务面（`ctx.structAnalysis`），刻意不持有文档历史；而本组工具
 * 必须与**应用内撤销/重做共享同一份历史**，那份历史在应用宿主（本目录
 * `struct-history.ts` / `DocumentSession`）里。把历史接口塞进工具包会让包反过来
 * 依赖宿主；因此编辑工具和工具网关一样住在宿主，复用宿主的：
 *
 *  - {@link membersRequest} / {@link membersBatchUpdateRequest} /
 *    {@link membersBatchRemoveRequest}——与 `POST /api/struct/members` **同一套**
 *    字段校验与写文档语义；
 *  - {@link loadsRequest}——与 `POST /api/struct/loads` 同一套荷载校验；
 *  - {@link recordHistoryEdit}——与路由层共用 `DocumentSession.recordStep`。
 *
 * 只读的 `struct.get_document` / `struct.run` / … 仍在结构工具表插件里，本文件
 * 只补"会改文档"的那一半。
 *
 * ## 每个工具一个清晰动作
 *
 * 不做"万能 `struct.edit`"：一个工具只回答一个问题，参数与返回值才能稳定、
 * 模型才不会在自由形状的 JSON 里猜字段（ADR-0016）。批量与单条分成两个工具，
 * 因为"一次改一根"与"一次改一批（一步历史）"是用户语义不同的两个动作。
 *
 * ## 历史契约（本文件的硬约束）
 *
 * - 每个**修改类**工具调用**恰好记一步历史**（批量也是一步，由 store 事务
 *   + 一次 `recordStep` 保证），且一次工具调用不会绕过 `DocumentSession`；
 * - 失败（校验拒绝 / 文档没打开 / 锁定 / 编辑抛错）**不记步**；
 * - 编辑成功但文档逐字节没变（例如把截面改成原值）**不记步**；
 * - `struct.undo` / `struct.redo` 不是"新编辑"：它们只在双栈之间搬，不压新步。
 *
 * ## 影响面与确认
 *
 * 修改类工具都是 `impact: 'reversible'`：改的是内存文档，撤销可恢复。网关要求
 * 这类调用带 `confirmed: true`（AI 面板的提案卡就是用户确认）。`undo` / `redo`
 * 同样是 `reversible`：它们会改当前文档，必须走同一道确认闸门。
 *
 * ## 锁定
 *
 * 服务端锁是 `DocumentSession.locked`（由 `POST /api/struct/lock` 显式设置，
 * 见 `current-document.ts`）。锁定期间**修改类工具与 undo/redo 一律拒绝**，
 * 只读工具不受影响。它目前不是界面锁的自动镜像——报告里如实说明。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import { LOAD_DIRECTIONS, SUPPORT_PRESETS } from '@building-in-one/bio-struct-analysis'
import type { DocumentMemberV8, Load, Point3, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import {
  loadsRequest,
  loadsSnapshot,
} from '@building-in-one/bio-plugin-struct-workbench'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import type { DocumentSession } from './current-document.ts'
import {
  arrayRequest,
  cloneRequest,
  linksRequest,
  memberReferencesRequest,
  membersBatchRemoveRequest,
  membersBatchUpdateRequest,
  createMemberFromCoordsRequest,
  membersRequest,
  solidMemberCreateRequest,
  updateMemberFromCoordsRequest,
  mirrorRequest,
  jointPatchRequest,
  jointsBatchRemoveRequest,
  jointsJoinRequest,
  jointSplitRequest,
  nodesRequest,
  rigidLinksRequest,
  transformRequest,
  unknownMemberUpdateFields,
  MEMBER_KIND_IMMUTABLE_MESSAGE,
  MEMBER_UPDATE_FIELDS,
} from './struct-edit.ts'
import {
  mirrorCommandLabel,
  previewArray,
  previewClone,
  previewMirrorCopy,
  previewTransform,
  transformCommandLabel,
} from '@building-in-one/bio-struct-model'
import type { MemberCascadeRemoval } from '@building-in-one/bio-struct-model'
import type { StructEditIssue, StructEditResult } from './struct-edit.ts'
import { sectionMaterialName } from './struct-v8.ts'
import { describeOperation, recordHistoryEdit } from './struct-history.ts'
import {
  collectDocumentJoints,
  findDocumentJoint,
  formatJointPoint,
  formatMoveCounts,
  jointMoveCounts,
  translateMoveCounts,
} from './struct-joints.ts'
import { redoRequest, undoRequest } from './struct-undo.ts'
import type { HistoryAttempt } from './struct-undo.ts'

/* ────────────────────────────── 依赖 ────────────────────────────── */

/**
 * 工具表的依赖：**取当前服务与会话的函数**，而不是实例。
 *
 * profile 切换会 dispose/重建 `ctx.structAnalysis`；工具在启动时登记一次，
 * 调用时现取才能用到当前装配（与 `server.ts` 的 `host.ctx.structAnalysis`
 * 同一口径）。会话同理：切换 profile 会换成新的 `DocumentSession`。
 */
export interface StructEditToolDeps {
  /** 当前结构编排服务；没有装配时返回 `undefined`（工具会给出可操作错误）。 */
  readonly analysis: () => StructAnalysisService | undefined
  /** 当前会话（历史 + 服务端锁）。 */
  readonly session: () => DocumentSession
}

/* ────────────────────────────── 小工具 ────────────────────────────── */

/** 领域失败：消息会经 `runTool` 变成 200 + `{ ok:false, error }`。 */
export class ToolDomainError extends Error {
  override readonly name = 'ToolDomainError'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 结构化 issues → 一段可操作的错误文本（一次列全，不取第一条）。 */
function issuesText(issues: readonly StructEditIssue[]): string {
  return issues.map((candidate) => `${candidate.field}：${candidate.message}（${candidate.code}）`).join('\n')
}

/** 当前服务；未装配时给出可操作错误。 */
function requireAnalysis(deps: StructEditToolDeps): StructAnalysisService {
  const analysis = deps.analysis()
  if (analysis === undefined) {
    throw new ToolDomainError(
      '当前装配没有结构工作台（ctx.structAnalysis），无法编辑模型；' +
        '请先切到 struct profile 并打开一个工作区。',
    )
  }
  return analysis
}

/** 修改类工具的前置：服务 + 会话 + 未锁定。 */
function requireEditable(
  deps: StructEditToolDeps,
): { readonly analysis: StructAnalysisService; readonly session: DocumentSession } {
  const analysis = requireAnalysis(deps)
  const session = deps.session()
  if (session.locked) {
    throw new ToolDomainError(
      '模型已锁定：锁定期间不允许 AI 改模型 / 撤销 / 重做。' +
        '请在「模型」页解锁后重试（解锁有结果时会先确认删除结果）。',
    )
  }
  return { analysis, session }
}

/** 一次修改类工具调用的结果摘要（所有工具共用同一形状）。 */
interface EditSummary {
  readonly changed: number
  readonly ids: readonly number[]
  readonly fields: readonly string[]
  readonly canUndo: boolean
  readonly recorded: boolean
  readonly members: number
  readonly resultStale: boolean
  readonly note: string
}

/**
 * 执行一次"带历史记账"的修改。
 *
 * `mutate` 返回领域结果；`ok === false` 时抛 {@link ToolDomainError}（不记步）。
 * 成功时由 {@link recordHistoryEdit} 负责快照 / 无变化判定 / 记一步。
 *
 * 定义层工具（`struct-tools-definitions.ts`）复用同一入口：它们同样要遵守
 * "锁定拒绝 + 每次写恰好一步历史"，另写一份必然与编辑工具的语义漂移。
 */
export function runEdit<T extends { readonly ok: boolean }>(
  deps: StructEditToolDeps,
  label: string | ((previous: ProjectDocumentV8) => string),
  mutate: (analysis: StructAnalysisService) => T,
  describeFailure: (value: T) => string,
): { readonly value: T; readonly recorded: boolean; readonly session: DocumentSession } {
  const { analysis, session } = requireEditable(deps)
  const { value, recorded } = recordHistoryEdit(
    session,
    analysis,
    label,
    () => {
      const result = mutate(analysis)
      if (!result.ok) throw new ToolDomainError(describeFailure(result))
      return result
    },
    { scope: 'edit' },
  )
  return { value, recorded, session }
}

/** 当前文档构件数（编辑后的摘要；读不到时按 0，不让摘要挡住成功结果）。 */
function memberCountOf(analysis: StructAnalysisService): number {
  try {
    return analysis.document().members.length
  } catch {
    return 0
  }
}

/** 结果是否已过期（编辑会失效旧结果；工具如实告知，不偷偷重算）。 */
export function resultStaleOf(analysis: StructAnalysisService): boolean {
  try {
    return analysis.stale === true
  } catch {
    return false
  }
}

/** 所有修改类工具共用的输出字段。 */
const EDIT_SUMMARY_FIELDS = {
  changed: { type: 'number' as const, required: true as const, description: '本次实际改动的实体数' },
  ids: {
    type: 'array' as const,
    required: true as const,
    items: { type: 'number' as const },
    description:
      '涉及的实体 id（构件 / 支座 / 连接 / 刚性连接；节点与荷载工具为空数组，节点看 index）',
  },
  fields: {
    type: 'array' as const,
    required: true as const,
    items: { type: 'string' as const },
    description: '本次写入的字段名',
  },
  canUndo: {
    type: 'boolean' as const,
    required: true as const,
    description: '现在是否可撤销（true = 应用内 Ctrl+Z 与 struct.undo 都能回退这一步）',
  },
  recorded: {
    type: 'boolean' as const,
    required: true as const,
    description: '本次是否真的记了一步历史（无变化 / 失败时为 false）',
  },
  members: { type: 'number' as const, required: true as const, description: '编辑后的构件总数' },
  resultStale: {
    type: 'boolean' as const,
    required: true as const,
    description: '求解结果是否已因本次编辑而过期（过期需重新 struct.run）',
  },
  note: { type: 'string' as const, required: true as const, description: '一句话结论' },
}

/**
 * 删除工具输出里的**级联汇总**（`cascaded`）：只给计数 + notes。
 *
 * 为什么不把整个 `MemberCascadeRemoval` 原样塞进 schema：逐条 `patternId +
 * loadIndex` 对模型没有可读性，也撑大输出 token；模型需要的是"顺带删了几行
 * 荷载 / 解除了几个编组 / 删了几条刚性连接"，以及 notes 里"删了哪条"。
 * 程序化调用方（HTTP）拿到的仍是完整清单，这里只做人类/模型可读的投影。
 */
const CASCADE_SUMMARY_SCHEMA = {
  type: 'object' as const,
  description:
    '顺带修正的引用汇总：荷载行 / 时程荷载行 / 编组成员关系 / 刚性连接的**数量**，' +
    '以及逐条说明（例如删了哪条刚性连接）。没有顺带修正时不出现本字段。',
  properties: {
    patternLoads: { type: 'number' as const, required: true as const, description: '顺带删除的荷载样式行数' },
    timeSeriesLoads: { type: 'number' as const, required: true as const, description: '顺带删除的时程荷载行数' },
    groups: { type: 'number' as const, required: true as const, description: '顺带解除成员关系的编组数' },
    rigidLinks: { type: 'number' as const, required: true as const, description: '顺带整条删除的刚性连接数' },
    notes: {
      type: 'array' as const,
      required: true as const,
      items: { type: 'string' as const },
      description: '逐条说明（删了哪条刚性连接 / 哪一端不存在）',
    },
  },
}

/** 完整级联清单 → 工具输出的计数投影（无级联时返回 `undefined`）。 */
function cascadeSummaryOf(
  summary: MemberCascadeRemoval | undefined,
): {
  readonly patternLoads: number
  readonly timeSeriesLoads: number
  readonly groups: number
  readonly rigidLinks: number
  readonly notes: readonly string[]
} | undefined {
  if (summary === undefined) return undefined
  return {
    patternLoads: summary.patternLoads.length,
    timeSeriesLoads: summary.timeSeriesLoads.length,
    groups: summary.groups?.length ?? 0,
    rigidLinks: summary.rigidLinks?.length ?? 0,
    notes: [...(summary.notes ?? [])],
  }
}

function summarize(
  analysis: StructAnalysisService,
  session: DocumentSession,
  options: {
    readonly changed: number
    readonly ids: readonly number[]
    readonly fields: readonly string[]
    readonly recorded: boolean
    readonly note: string
  },
): EditSummary {
  const state = session.historyState()
  return {
    changed: options.changed,
    ids: [...options.ids],
    fields: [...options.fields],
    canUndo: state.canUndo,
    recorded: options.recorded,
    members: memberCountOf(analysis),
    resultStale: resultStaleOf(analysis),
    note:
      options.note +
      (options.recorded
        ? `；已记 1 步历史（可撤销${state.undoLabel === undefined ? '' : `：${state.undoLabel}`}）`
        : '；文档没有变化，未记历史') +
      (resultStaleOf(analysis) ? '；旧结果已过期，需要重新 struct.run' : ''),
  }
}

/* ────────────────────────────── 参数片段 ────────────────────────────── */

/**
 * 构件补丁参数。
 *
 * 已知字段给出类型与说明（模型侧 JSON Schema 据此生成），其余字段仍会在执行时
 * 被显式拒绝——schema 只负责引导，不替代服务端校验。
 */
const MEMBER_PATCH_PARAM = {
  type: 'object' as const,
  required: true as const,
  description:
    '构件补丁，只给要改的字段；缺键保持原值，null 清空可选字段。' +
    `可用字段：${MEMBER_UPDATE_FIELDS.join('、')}。` +
    '几何（节点坐标）不在本工具改：移动节点用 struct.move_joint、整体平移用 struct.translate_members；' +
    '`points / corners / vertices` 是创建专用捷径，update 显式拒绝。' +
    '构件种类（kind）不可修改：要换种类请删除后重建。' +
    '不支持的字段会被明确拒绝（不会静默忽略）。',
  properties: {
    sectionId: { type: 'string' as const, description: '截面定义 id（v8 字符串，如 sec-1；必须是文档里已有的）' },
    name: { type: 'string' as const, description: '构件名称；null 清空' },
    beta: { type: 'number' as const, description: '方位角（弧度）；null 清空' },
    segments: {
      type: 'number' as const,
      integer: true,
      minimum: 1,
      description: '细分段数（1 = 不细分，写入时会归一成缺省）',
    },
    taper: {
      type: 'object' as const,
      properties: {
        kind: { type: 'string' as const, enum: ['linear', 'stepped'], description: '桩号间插值方式' },
        stations: {
          type: 'array' as const,
          items: {
            type: 'object' as const,
            properties: {
              at: { type: 'number' as const, description: '归一化位置 [0,1]（0 = i 端，1 = j 端）' },
              sectionId: { type: 'string' as const, description: '该桩号引用的框架截面 id（v8 字符串，如 sec-2）' },
            },
          },
          description: '至少 2 个桩号，按 at 严格升序，必须同时含 0 与 1',
        },
      },
      description: '变截面定义 { kind, stations }；只对框架有意义，null 清空',
    },
    taperSegments: {
      type: 'number' as const,
      integer: true,
      minimum: 1,
      description: '每两个桩号之间的细分份数（1–64；必须与 taper 同时存在）',
    },
    releases: {
      type: 'object' as const,
      properties: {
        i: {
          type: 'array' as const,
          items: { type: 'string' as const, enum: ['du', 'dv', 'dw', 'ru', 'rv', 'rw'] },
          description: 'i 端释放的自由度',
        },
        j: {
          type: 'array' as const,
          items: { type: 'string' as const, enum: ['du', 'dv', 'dw', 'ru', 'rv', 'rw'] },
          description: 'j 端释放的自由度',
        },
      },
      description: '端部释放 { i?: [...], j?: [...] }；null 清空',
    },
    offsets: {
      type: 'object' as const,
      properties: {},
      description: '端部偏移（按 store 支持的结构）；null 清空',
    },
    surface: {
      type: 'object' as const,
      properties: {
        behavior: {
          type: 'string' as const,
          enum: ['shell', 'membrane', 'plate', 'bending'],
          description: '面刚度行为',
        },
      },
      description: '面构件行为 { behavior }；只对面构件有意义',
    },
  },
} as const

const IDS_PARAM = {
  type: 'array' as const,
  required: true as const,
  items: { type: 'number' as const, integer: true },
  description: '正整数构件 id 数组（非空、不重复；一次调用 = 一步历史）',
}

/**
 * 面荷载的导荷设置（ADR-0077）。
 *
 * 与文档层 `SurfaceLoad.transfer` 同一形状；AI 侧只声明字段，不在工具层重写
 * 几何 / 支撑判定——合法性由 store 写入守卫与文档校验兜底。`auto` 仍留在枚举里
 * 供读取旧文档后原样写回，但工具说明明确要求新写入选 one-way / two-way。
 */
export const SURFACE_TRANSFER_PARAM = {
  type: 'object' as const,
  properties: {
    target: {
      type: 'string' as const,
      enum: ['shell', 'frames', 'joints'],
      required: true as const,
      description:
        '导荷目标：shell = 施加在面自身壳 / 板 / 膜单元；frames = 分配到周边框架；' +
        'joints = 按 3 / 4 个角点的一致节点力施加。只导荷虚面（surface.behavior=none）不能选 shell。',
    },
    distribution: {
      type: 'string' as const,
      enum: ['one-way', 'two-way', 'auto'],
      description:
        '仅 target=frames 允许。one-way = 沿面积局部 1 轴（角点 1→2，不能任意旋转）；' +
        'two-way = 双向（矩形 45°、三角形形心划分）；auto = 旧文档兼容的自动单 / 双向，' +
        '新写入必须显式 one-way 或 two-way。',
    },
  },
  description:
    '面荷载导荷设置（仅 kind=surface）：{ target, distribution? }。' +
    '到壳 / 到角点不接受 distribution；到框架必须显式 one-way / two-way（auto 仅旧文档兼容）。' +
    '省略 transfer = 旧文档默认（只导荷面 → frames + auto，其余 → shell）。',
} as const

/**
 * `struct.update_load` 的补丁参数：字段与 Load 相同，但只给要改的键。
 *
 * 与 `struct.update_member` 一样用补丁语义；删除可选字段走顶层 `clear`
 * （工具 DSL 没有 nullable），例如 `clear:["transfer"]` 清回旧文档默认。
 */
const LOAD_PATCH_PARAM = {
  type: 'object' as const,
  required: true as const,
  description:
    '荷载补丁：只给要改的字段，缺键保持原值。可用字段与 add_load 的 load 相同' +
    '（member / direction / q / q2 / transfer / components / joint / dtUniform / dtGradient / ' +
    'alpha / eps0 / eps / ignored / face 等）。不能改 kind（要换类型请 remove_load 后 add_load）。' +
    '要删除可选字段用顶层 clear（例如 ["transfer"]）。',
  properties: {
    transfer: SURFACE_TRANSFER_PARAM,
    ignored: {
      type: 'boolean' as const,
      description:
        '仅 temperature / strain：true = 显式忽略该条荷载（不参与任何工况派生，文档校验留 warning；不影响设计验算）；' +
        '取消忽略用 false 或 clear:["ignored"]。',
    },
  },
} as const

export const LOAD_PARAM = {
  type: 'object' as const,
  required: true as const,
  properties: {
    direction: {
      type: 'string' as const,
      enum: LOAD_DIRECTIONS,
      description:
        '荷载方向（点 / 线 / 面荷载）。gravity = 世界重力方向 (0,0,-1)：' +
        'q > 0 向下，不必再猜正负号；line / surface 另支持 local-* / global-*。' +
        '节点荷载只接受 gravity（或改用 components 给三分量）。' +
        '温度 / 应变 / 强制位移 / 面压力没有方向字段，不接受 gravity。',
    },
    transfer: SURFACE_TRANSFER_PARAM,
    ignored: {
      type: 'boolean' as const,
      description:
        '仅 temperature / strain 荷载支持。true = 显式忽略：该条荷载不参与任何工况派生，' +
        '文档校验给 warning，结果明确少算这条荷载，但设计验算仍可进行；' +
        '缺省 / false = 正常参与。取消忽略后重新按正常规则校验与派生。',
    },
  },
  description:
    '文档层 Load 对象（联合类型，按 kind 区分）：nodal / line / surface / temperature / ' +
    'strain / displacement。字段与 POST /api/struct/loads 的 load 完全一致；' +
    '例如 {"kind":"line","member":1,"direction":"local-v","q":-10000}。' +
    '**重力方向**：{"kind":"line","member":1,"direction":"gravity","q":10000} 的力向量是 ' +
    '(0,0,-q)（q > 0 向下），与 global-Z（正向 +Z，向下要写负 q）不是别名。' +
    '点荷载 / 强制位移**只锚在 joint id 上**：{"kind":"nodal","joint":3,"direction":"gravity","q":1000}，' +
    '与 components 形式互斥。它们**没有位置概念**：请求里出现 member / end / at / position ' +
    '会被显式拒绝（不是忽略），请改用 joint。' +
    'gravity 线荷载**不再限水平构件**：竖杆 / 斜杆的横向分量照常进局部 qv/qw，' +
    '轴向分量由派生层折算成**等效端节点力**（IR `equivalentLoads` 逐段记录，结果标签说明"等效"）——' +
    '这是静力等效，杆件轴向内力分布是近似值。' +
    'gravity 面荷载按壳局部系**完整投影**（q1/q2/q3）：水平板是法向压力，竖墙是面内牵引；' +
    'plate 仍拒绝面内、membrane 仍拒绝法向（显式失败，不静默丢分量）。' +
    '**面荷载导荷（ADR-0077）**：surface 可选 transfer={target, distribution?}；target 为 ' +
    'shell（施加在壳 / 板 / 膜自身）/ frames（分配到周边框架）/ joints（按 3 / 4 角点一致节点力）。' +
    '仅 target=frames 接受 distribution=one-way|two-way|auto；到壳 / 到角点带 distribution 会被拒绝。' +
    '只导荷虚面（surface.behavior=none）不能 target=shell。新写入的到框架必须显式 one-way 或 two-way，' +
    'auto 只用于旧文档兼容；省略 transfer 时旧文档默认（只导荷面 → frames + auto，其余 → shell）。' +
    '几何只接受平面凸 3 / 4 角点；单向沿面积局部 1 轴（角点 1→2，不能任意旋转），' +
    '整条边没有框架时该边线荷载折算为角点集中力（不静默丢载）。' +
    '线荷载的 q 是 **i 端**集度（N/m），可选的 q2 是 j 端集度：缺省 = 均布，' +
    'q2=0 是三角形，q≠q2 是梯形。方向支持 local-v / local-w / global-X / global-Y / ' +
    'global-Z / gravity：global-* 会按构件局部轴完整投影，横向分量进 qv/qw，' +
    '轴向分量折算成等效端节点力（IR equivalentLoads；与 gravity 同一套静力等效）。' +
    '温度 / 应变荷载可带 ignored=true 显式忽略（不参与计算，文档校验 warning；不影响设计验算）；' +
    '取消忽略用 ignored=false 或 clear:["ignored"]；其它荷载不支持 ignored。' +
    '例如 {"kind":"line","member":1,"direction":"local-v","q":-10000,"q2":-20000}。' +
    '校验失败会返回可操作的字段级原因。',
}

/* ────────────────────────────── 只读补充 ────────────────────────────── */

/** 坐标参数（3 个数的数组）；`from` / `delta` 共用同一份说明形状。 */
const POINT_PARAM = (description: string) =>
  ({
    type: 'array' as const,
    required: true as const,
    items: { type: 'number' as const },
    description,
  }) as const

/** 运行时把 3 数数组收窄成 `Point3`；长度/有限性不对时给出可操作错误。 */
function asPoint3(value: readonly number[], label: string): Point3 {
  const [x, y, z] = value
  if (
    value.length !== 3 ||
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    throw new ToolDomainError(
      `${label} 必须是 3 个有限数（米，全局坐标，例如 [0,0,1]），实际 ${JSON.stringify(value)}。` +
        'NaN / Infinity / 缺分量的坐标会污染整张刚度矩阵。',
    )
  }
  return [x, y, z]
}

/** 读当前 v8 文档；读不到时返回 `undefined`（预览 / 错误消息用，不抛给渲染路径）。 */
function documentOf(deps: StructEditToolDeps): ProjectDocumentV8 | undefined {
  try {
    return requireAnalysis(deps).document()
  } catch {
    return undefined
  }
}

/** 分类计数的输出字段（与 store 的 GeometryMoveCounts 同一口径）。 */
const MOVE_COUNT_FIELDS = {
  counts: {
    type: 'object' as const,
    required: true as const,
    properties: {
      members: { type: 'number' as const, required: true as const, description: '几何变了的构件数' },
      points: {
        type: 'number' as const,
        required: true as const,
        description: '平移的构件节点引用数（member.joints 每处计 1）',
      },
      links: { type: 'number' as const, required: true as const, description: '端点被平移的连接数' },
      rigidLinks: { type: 'number' as const, required: true as const, description: '端点被平移的刚性连接数' },
      // 下面几项只在走 P7.9 节点语义（`mode` / `struct.rotate_members`）时给出：
      // 旧的"只改这些构件"平移没有共享节点概念，不能凭空报 0。
      joints: { type: 'number' as const, description: '坐标真的变了的 joint 数（mode 变换时给出）' },
      groupRefs: { type: 'number' as const, description: '被重写的组节点引用数（mode 变换时给出）' },
      splitNodes: { type: 'number' as const, description: '被拆开的共享节点数（mode 变换时给出）' },
      mergedNodes: { type: 'number' as const, description: '与已有节点重合而合并的节点数（mode 变换时给出）' },
      freeJoints: { type: 'number' as const, description: '没有任何构件引用的 joint 数（v7 孤立节点）' },
    },
  },
} as const

function listJointsTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.list_joints',
    impact: 'read',
    description:
      '列出文档级**节点（joint）**：每个节点的 **joint id** + 坐标 + 引用它的对象' +
      '（构件 / 连接、刚性连接 master/slave、编组成员、节点荷载），以及节点属性' +
      '（支座 support / 局部坐标系 csys / 附加质量 mass）。' +
      'joint 是 v9 文档实体、有持久 id；坐标只是创建 / 显示口径，移动 / 删除 / 锚定都按 id。' +
      '移动节点前先用本工具查 id 与坐标，再用 struct.move_joint；' +
      '构件引用了哪些 joint 也可用 struct.get_member 的 joints 查。' +
      '分页：limit（1–200，缺省 50）+ offset。只读，可安全重试。',
    parameters: {
      limit: {
        type: 'number',
        integer: true,
        minimum: 1,
        maximum: 200,
        description: '本页返回的节点数上限（缺省 50，最大 200）',
      },
      offset: {
        type: 'number',
        integer: true,
        minimum: 0,
        description: '跳过前多少个节点（缺省 0）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          total: { type: 'number', required: true, description: '文档里的节点总数' },
          offset: { type: 'number', required: true },
          limit: { type: 'number', required: true },
          returned: { type: 'number', required: true, description: '本页条数' },
          joints: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'number', required: true, description: 'joint id（持久身份，删除不复用）' },
                coords: {
                  type: 'array',
                  required: true,
                  items: { type: 'number' },
                  description: '节点坐标 [x,y,z]（米）',
                },
                name: { type: 'string' },
                members: { type: 'array', required: true, items: { type: 'object', properties: {} } },
                rigidLinks: { type: 'array', required: true, items: { type: 'object', properties: {} } },
                groups: { type: 'array', required: true, items: { type: 'object', properties: {} } },
                support: {
                  type: 'object',
                  properties: { preset: { type: 'string' } },
                },
                csys: { type: 'object', properties: {} },
                mass: {
                  type: 'array',
                  items: { type: 'number' },
                  description: '附加集中质量 [mX,mY,mZ,rX,rY,rZ]（kg / kg·m²）',
                },
                nodalLoads: { type: 'array', required: true, items: { type: 'object', properties: {} } },
              },
            },
          },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            value.total === 0
              ? '当前文档没有节点（joint）：请先画构件或点出节点。'
              : `节点 ${value.offset + 1}–${value.offset + value.returned} / 共 ${value.total} 个：` +
                value.joints
                  .map((joint) => {
                    const counts = {
                      members: joint.members.length,
                      jointRefs: (joint.members as readonly { readonly jointIndexes?: readonly number[] }[]).reduce<number>(
                        (total, member) => total + (Array.isArray(member.jointIndexes) ? member.jointIndexes.length : 0),
                        0,
                      ),
                      rigidLinks: joint.rigidLinks.length,
                      groups: joint.groups.length,
                    }
                    return `#${String(joint.id)} ${formatJointPoint(joint.coords as Point3)}（${formatMoveCounts(counts)}` +
                      `${joint.support === undefined ? '、自由节点' : `、支座 ${joint.support.preset}`}` +
                      `${joint.csys === undefined ? '' : '、局部系'}` +
                      `${joint.mass === undefined ? '' : `、附加质量 [${joint.mass.join(', ')}]`}` +
                      `${joint.nodalLoads.length === 0 ? '' : `、${joint.nodalLoads.length} 条节点荷载`}）`
                  })
                  .join('；'),
        },
      ],
    },
    execute(args) {
      const document = documentOf(deps)
      if (document === undefined) {
        throw new ToolDomainError(
          '还没有打开项目文档（或宿主没有 v8 文档出口）：请先打开一个工作区，再查节点。',
        )
      }
      const all = collectDocumentJoints(document)
      const limit = args.limit ?? 50
      const offset = args.offset ?? 0
      const page = all.slice(offset, offset + limit)
      return {
        total: all.length,
        offset,
        limit,
        returned: page.length,
        joints: page.map((joint) => ({
          id: joint.id,
          coords: [joint.coords[0], joint.coords[1], joint.coords[2]],
          ...(joint.name === undefined ? {} : { name: joint.name }),
          members: joint.members.map((member) => ({ ...member, ends: [...member.ends] })),
          rigidLinks: joint.rigidLinks.map((link) => ({ ...link })),
          groups: joint.groups.map((group) => ({ ...group })),
          ...(joint.support === undefined
            ? {}
            : { support: { ...joint.support, ...(joint.support.springs === undefined ? {} : { springs: [...joint.support.springs] }), ...(joint.support.settlement === undefined ? {} : { settlement: [...joint.support.settlement] }) } }),
          ...(joint.csys === undefined ? {} : { csys: { x: [...joint.csys.x], y: [...joint.csys.y], z: [...joint.csys.z] } }),
          ...(joint.mass === undefined ? {} : { mass: [...joint.mass] }),
          nodalLoads: joint.nodalLoads.map((load) => ({ ...load })),
        })),
      }
    },
  })
}

function getMemberTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.get_member',
    impact: 'read',
    description:
      '读取**单个构件**的完整定义（截面 / 材料 / **joints 节点 id** / beta / 释放 / 细分 / 面行为）' +
      '；joints 是构件引用的节点身份（有序，frame 2 / surface 3|4 / solid 4|6|8 / link 2，' +
      '落地 Link 1 个且 linkGround=true），' +
      'link 另有 linkPropertyId / 属性类型 / stiffness / beta / linkAxes / linkGround；' +
      'jointCoords 附带这些节点的当前坐标；面构件另有 surface（面刚度行为）。' +
      '以及它当前被哪些样式荷载 / 时程荷载引用（支座是节点属性，不再引用构件）。' +
      '改构件前先用它确认旧值；删除前用它看会连带影响什么。只读，可安全重试。',
    parameters: {
      id: { type: 'number', integer: true, required: true, description: '构件 id' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          member: {
            type: 'object',
            required: true,
            properties: {
              id: { type: 'number', required: true },
              kind: { type: 'string', required: true },
              name: { type: 'string' },
              sectionId: { type: 'string' },
              material: { type: 'string' },
              linkPropertyId: { type: 'string' },
              linkPropertyType: { type: 'string' },
              stiffness: {
                type: 'array',
                items: { type: 'number' },
                description: '兼容简写 6 个全局对角刚度（仅在没有 linkPropertyId 时生效）',
              },
              linkAxes: {
                type: 'object',
                properties: {
                  x: { type: 'array', required: true, items: { type: 'number' } },
                  y: { type: 'array', required: true, items: { type: 'number' } },
                },
                description: '显式局部轴（零长 / 落地 Link）',
              },
              linkGround: {
                type: 'boolean',
                description: 'true = 1 个 joint 的落地 Link（j 端接地）',
              },
              beta: { type: 'number' },
              segments: { type: 'number' },
              joints: {
                type: 'array',
                required: true,
                items: { type: 'number' },
                description: 'v7 的节点身份（构件按 joint id 引用；坐标只是显示口径）',
              },
              jointCoords: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'number', required: true },
                    coords: {
                      type: 'array',
                      required: true,
                      items: { type: 'number' },
                      description: 'joint 当前坐标 [x,y,z]（米）',
                    },
                  },
                },
                description: '与 joints 同序的节点坐标（只用于显示；改几何仍按 joint id）',
              },
              interiorJoints: {
                type: 'array',
                items: { type: 'number' },
                description: 'frame 的内部连接点 joint id（T 形 / 中段交点，按沿杆顺序）',
              },
              surface: {
                type: 'object',
                properties: {
                  behavior: { type: 'string', enum: ['shell', 'plate', 'membrane', 'none'] },
                },
                description: '面刚度行为（缺省 = shell；框架 / 体块没有）',
              },
            },
          },
          references: {
            type: 'object',
            required: true,
            properties: {
              total: { type: 'number', required: true },
              patternLoads: { type: 'array', required: true, items: { type: 'object', properties: {} } },
              timeSeriesLoads: { type: 'array', required: true, items: { type: 'object', properties: {} } },
            },
          },
          sections: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                category: { type: 'string', required: true },
              },
            },
          },
          materials: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `构件 #${value.member.id}（${value.member.kind}` +
            `${value.member.name === undefined ? '' : `「${value.member.name}」`}）：` +
            `节点 ${value.member.joints.map((id) => `#${String(id)}`).join('、') || '（无）'}` +
            ` / 截面 ${value.member.sectionId ?? '?'} / 材料 ${value.member.material ?? '—'}` +
            `；被 ${value.references.total} 处引用`,
        },
      ],
    },
    execute(args) {
      const analysis = requireAnalysis(deps)
      let document: ProjectDocumentV8
      try {
        document = analysis.document()
      } catch (error) {
        throw new ToolDomainError(
          `还没有打开项目文档：${messageOf(error)}。请先打开一个工作区。`,
        )
      }
      const member = document.members.find((candidate) => candidate.id === args.id)
      if (member === undefined) {
        throw new ToolDomainError(
          `构件 id ${args.id} 不在当前文档中（可能已被删除）。` +
            '请先用 struct.get_document 重新定位构件 id，不要重复同一个 id。',
        )
      }
      const references = memberReferencesRequest(analysis, args.id)
      if (!references.ok) throw new ToolDomainError(issuesText(references.issues))
      const coordsById = new Map(
        document.joints
          .filter((joint) => typeof joint?.id === 'number' && Array.isArray(joint.coords))
          .map((joint) => [joint.id, [joint.coords[0], joint.coords[1], joint.coords[2]]] as const),
      )
      return {
        member: {
          id: member.id,
          kind: member.kind,
          joints: [...member.joints],
          jointCoords: member.joints.flatMap((id) => {
            const coords = coordsById.get(id)
            return coords === undefined ? [] : [{ id, coords }]
          }),
          ...(Array.isArray(member.interiorJoints) ? { interiorJoints: [...member.interiorJoints] } : {}),
          ...(member.name === undefined ? {} : { name: member.name }),
          ...(member.sectionId === undefined ? {} : { sectionId: member.sectionId }),
          material: memberMaterialName(document, member),
          ...(member.beta === undefined ? {} : { beta: member.beta }),
          ...(member.segments === undefined ? {} : { segments: member.segments }),
          ...(member.surface === undefined ? {} : { surface: { ...member.surface } }),
          ...(member.kind !== 'link'
            ? {}
            : {
                ...(member.linkPropertyId === undefined
                  ? {}
                  : { linkPropertyId: member.linkPropertyId }),
                ...(() => {
                  const property = document.linkProperties?.find(
                    (candidate) => candidate.id === member.linkPropertyId,
                  )
                  return property === undefined ? {} : { linkPropertyType: property.type }
                })(),
                ...(member.stiffness === undefined
                  ? {}
                  : { stiffness: [...member.stiffness] }),
                ...(member.linkAxes === undefined
                  ? {}
                  : { linkAxes: { x: [...member.linkAxes.x], y: [...member.linkAxes.y] } }),
                ...(member.linkGround === undefined ? {} : { linkGround: member.linkGround }),
              }),
        },
        references: {
          total: references.total,
          // 支座是节点属性（ADR-0057）：它不引用构件，删构件也不会连带删支座，
          // 因此这里没有 supports 一类引用。
          patternLoads: [...references.patternLoads],
          timeSeriesLoads: [...references.timeSeriesLoads],
        },
        // 截面分两类（ADR-0045）：清单里直接带类别，AI 不再需要猜。
        sections: [
          ...document.frameSections.map((section) => ({
            id: section.id,
            name: section.name,
            category: 'frame' as const,
          })),
          ...document.surfaceSections.map((section) => ({
            id: section.id,
            name: section.name,
            category: 'surface' as const,
          })),
        ],
        materials: document.materials.map((material) => ({ id: material.id, name: material.name })),
      }
    },
  })
}

/** 构件引用的截面 → 参考材料名（v8 材料在截面 parts 里，构件没有 materialId）。 */
function memberMaterialName(
  document: ProjectDocumentV8,
  member: DocumentMemberV8,
): string {
  const sectionId = member.sectionId
  if (sectionId === undefined) return ''
  const section =
    member.kind === 'surface'
      ? document.surfaceSections.find((candidate) => candidate.id === sectionId)
      : member.kind === 'frame'
        ? document.frameSections.find((candidate) => candidate.id === sectionId)
        : member.kind === 'solid'
          ? document.solidSections.find((candidate) => candidate.id === sectionId)
          : undefined
  return sectionMaterialName(section, document.materials)
}

function listLoadsTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.list_loads',
    impact: 'read',
    description:
      '列出当前文档的全部荷载样式与每条荷载（patternId + loadIndex + 荷载内容）。' +
      '荷载没有全局 id，添加 / 删除都用「样式 id + 数组下标」寻址；' +
      '改荷载前先用它拿到正确的 patternId / loadIndex。只读，可安全重试。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          patterns: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'number', required: true },
                name: { type: 'string', required: true },
                kind: { type: 'string', required: true },
                selfWeightMultiplier: { type: 'number' },
                loads: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    properties: {
                      index: { type: 'number', required: true },
                      kind: { type: 'string', required: true },
                      load: { type: 'object', required: true, properties: {} },
                    },
                  },
                },
              },
            },
          },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            value.patterns.length === 0
              ? '当前文档没有荷载样式'
              : value.patterns
                  .map(
                    (pattern) =>
                      `样式 #${pattern.id}「${pattern.name}」（${pattern.kind}）：${pattern.loads.length} 条` +
                      (pattern.loads.length === 0
                        ? ''
                        : `（${pattern.loads
                            .map((entry) => `[${entry.index}] ${entry.kind}`)
                            .join('、')}）`),
                  )
                  .join('\n'),
        },
      ],
    },
    execute() {
      const analysis = requireAnalysis(deps)
      let snapshot
      try {
        snapshot = loadsSnapshot(analysis)
      } catch (error) {
        throw new ToolDomainError(
          `还没有打开项目文档：${messageOf(error)}。请先打开一个工作区。`,
        )
      }
      return {
        patterns: snapshot.patterns.map((pattern) => ({
          id: pattern.id,
          name: pattern.name,
          kind: pattern.kind,
          ...(pattern.selfWeightMultiplier === undefined
            ? {}
            : { selfWeightMultiplier: pattern.selfWeightMultiplier }),
          loads: pattern.loads.map((load, index) => ({
            index,
            kind: load.kind,
            load: { ...load },
          })),
        })),
      }
    },
  })
}

/* ────────────────────────────── 构件编辑 ────────────────────────────── */

function updateMemberTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_member',
    impact: 'reversible',
    description:
      '修改**单个构件**（补丁语义）：截面 / 材料 / 名称 / 方位角 / 端部释放 / 细分段数 / 面行为。' +
      '几何（节点）不在本工具改：用 struct.move_joint / struct.translate_members。' +
      '只给要改的字段，缺键保持原值、null 清空可选字段；' +
      '不支持的字段（含 points / corners / vertices）会显式报错。成功后恰好记 1 步历史，应用内 Ctrl+Z 可撤销。' +
      '改完旧求解结果即过期，需要重新 struct.run。',
    parameters: {
      id: { type: 'number', integer: true, required: true, description: '构件 id' },
      member: MEMBER_PATCH_PARAM,
    },
    output: {
      schema: { type: 'object', properties: { ...EDIT_SUMMARY_FIELDS } },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `构件 #${args.id} 已更新（字段：${value.fields.join('、') || '无'}，` +
            `${value.members} 个构件；${value.note}）`,
        },
      ],
    },
    execute(args) {
      // kind 已移出补丁字段集：先给可操作的专用错误，不落到"不支持字段"。
      if ('kind' in args.member) throw new ToolDomainError(MEMBER_KIND_IMMUTABLE_MESSAGE)
      const unknown = unknownMemberUpdateFields(args.member)
      if (unknown.length > 0) {
        throw new ToolDomainError(
          `不支持的构件字段：${unknown.join('、')}。可用字段：${MEMBER_UPDATE_FIELDS.join('、')}。`,
        )
      }
      const fields = Object.keys(args.member)
      const { value, recorded, session } = runEdit(
        deps,
        (previous) =>
          describeOperation(
            '/api/struct/members',
            { action: 'update', id: args.id, member: args.member },
            previous,
          ),
        (analysis) => membersRequest(analysis, { action: 'update', id: args.id, member: args.member }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('构件更新被拒绝。')
      const analysis = requireAnalysis(deps)
      return summarize(analysis, session, {
        changed: recorded ? 1 : 0,
        ids: [args.id],
        fields,
        recorded,
        note: recorded ? `已修改构件 #${args.id}` : `构件 #${args.id} 没有字段变化`,
      })
    },
  })
}

function updateMembersTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_members',
    impact: 'reversible',
    description:
      '把**同一个补丁**批量应用到多个构件（ids + 同一 member 补丁）。' +
      '一次调用 = 1 步历史：任一构件校验失败则整批不写、撤销一次全部回退。' +
      '支持字段与 struct.update_member 相同；不支持的字段会显式报错。',
    parameters: {
      ids: IDS_PARAM,
      member: MEMBER_PATCH_PARAM,
    },
    output: {
      schema: { type: 'object', properties: { ...EDIT_SUMMARY_FIELDS } },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已更新 ${value.changed} 个构件（字段：${value.fields.join('、') || '无'}；${value.note}）`,
        },
      ],
    },
    execute(args) {
      if ('kind' in args.member) throw new ToolDomainError(MEMBER_KIND_IMMUTABLE_MESSAGE)
      const unknown = unknownMemberUpdateFields(args.member)
      if (unknown.length > 0) {
        throw new ToolDomainError(
          `不支持的构件字段：${unknown.join('、')}。可用字段：${MEMBER_UPDATE_FIELDS.join('、')}。`,
        )
      }
      const fields = Object.keys(args.member)
      const { value, recorded, session } = runEdit(
        deps,
        `批量修改 ${args.ids.length} 个构件`,
        (analysis) =>
          membersBatchUpdateRequest(analysis, { ids: [...args.ids], member: args.member }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('批量更新被拒绝。')
      const analysis = requireAnalysis(deps)
      return summarize(analysis, session, {
        changed: recorded ? args.ids.length : 0,
        ids: [...args.ids],
        fields,
        recorded,
        note:
          recorded
            ? `已批量修改 ${args.ids.length} 个构件`
            : `${args.ids.length} 个构件没有字段变化`,
      })
    },
  })
}

/** 面构件角点参数：3 个（三角面）或 4 个（四角面）。 */
const SURFACE_POINTS_PARAM = {
  type: 'array' as const,
  required: true as const,
  items: { type: 'array' as const, items: { type: 'number' as const } },
  description:
    '3 或 4 个角点（米，沿周边顺序，每个 [x, y, z]）：3 个 = 三角面（shell3 / plate3 / membrane3），' +
    '4 个 = 四角面（shell4 / plate4 / membrane4）。角点不得重合、共线或自交；四角面必须共面。',
}

/** 面刚度行为参数（缺省 shell）。 */
const SURFACE_BEHAVIOR_PARAM = {
  type: 'object' as const,
  description:
    '面刚度行为 { behavior }：shell（壳，缺省）/ plate（板）/ membrane（膜）/ none（只导荷）。',
  properties: {
    behavior: {
      type: 'string' as const,
      enum: ['shell' as const, 'plate' as const, 'membrane' as const, 'none' as const],
      description: '刚度行为；省略 = shell。none 不派生单元、只把面荷载导到周边框架（三角 / 四角均可）',
    },
  },
}

/**
 * `struct.add_surface_member`：新建**面构件**（三角面 / 四角面）。
 *
 * 与 `POST /api/struct/members` 的 create 走**同一个** `membersRequest`：角点
 * 几何、面截面类别、材料引用、退化 / 共面 / 自交校验全部同一套规则；失败零写入、
 * 成功恰好一条历史。AI 参数里 `points` 是 3 / 4 个角点（文档层对应 `corners`），
 * `surfaceSectionId` 对应文档层的 `sectionId`——模型说"角点"比说"corners"自然，
 * 映射只发生在工具层，文档仍只有一种写法。
 */
function addSurfaceMemberTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_surface_member',
    impact: 'reversible',
    description:
      '新建一个**面构件**：3 个角点（三角面）或 4 个角点（四角面）+ 面截面 id' +
      '（可选名称 / 面刚度行为）。角点会按 1e-6 m 容差对齐到已有节点；' +
      '截面必须是面截面（surfaceSections），材料由该截面的 part 决定（v8 构件没有 materialId）。' +
      '退化（重复点 / 共线 / 面积 0）、非共面四角面、自交都会被拒绝且不写文档。' +
      '一次调用 = 1 步历史（Ctrl+Z / struct.undo 可撤销）。' +
      '新建前请用 struct.get_document 查面截面与材料 id。',
    parameters: {
      points: SURFACE_POINTS_PARAM,
      surfaceSectionId: {
        type: 'string' as const,
        required: true as const,
        description: '面截面定义 id（v8 字符串，如 sec-3；必须在 surfaceSections 里，且带正厚度）',
      },
      name: { type: 'string' as const, description: '构件名称（可选）' },
      surface: SURFACE_BEHAVIOR_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          id: { type: 'number', required: true, description: '新建面构件的 id' },
          kind: { type: 'string', required: true },
          cornerCount: { type: 'number', required: true, description: '3 = 三角面，4 = 四角面' },
          triangle: { type: 'boolean', required: true },
          canUndo: { type: 'boolean', required: true },
          recorded: { type: 'boolean', required: true },
          members: { type: 'number', required: true },
          resultStale: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已新建${value.triangle ? '三角面' : '四角面'}构件 #${value.id}` +
            `（${value.cornerCount} 个角点）；${value.note}`,
        },
      ],
    },
    execute(args) {
      const { value, recorded, session } = runEdit(
        deps,
        '新建面构件',
        (analysis) =>
          createMemberFromCoordsRequest(analysis, {
            member: {
              kind: 'surface',
              corners: args.points,
              sectionId: args.surfaceSectionId,
              ...(args.name === undefined ? {} : { name: args.name }),
              ...(args.surface === undefined ? {} : { surface: args.surface }),
            },
          }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('新建面构件被拒绝。')
      const analysis = requireAnalysis(deps)
      const id = value.id ?? 0
      return {
        id,
        kind: 'surface',
        joints: [...(value.joints ?? []).map((joint) => joint.id)],
        ...surfaceSummary(
          analysis,
          session,
          {
            changed: recorded ? 1 : 0,
            ids: [id],
            fields: ['corners', 'sectionId', 'surface'],
            recorded,
            note: `已新建面构件 #${id}（${args.points.length} 个角点）`,
          },
          args.points.length,
        ),
      }
    },
  })
}

/** 面构件摘要：`summarize` + 角点个数（模型据此区分三角面 / 四角面）。 */
function surfaceSummary(
  analysis: StructAnalysisService,
  session: DocumentSession,
  options: Parameters<typeof summarize>[2],
  cornerCount: number,
): EditSummary & { cornerCount: number; triangle: boolean } {
  return {
    ...summarize(analysis, session, options),
    cornerCount,
    triangle: cornerCount === 3,
  }
}

/* ─────────────── 体块（solid）与索（cable）构件（阶段 4） ─────────────── */

/**
 * 索 / 体块**不接受**的 frame 专属字段。
 *
 * 工具 schema 里没有这些键，但网关的 `validateArgs` 只校验**声明过**的参数
 * （`additionalProperties: true`，见 `bio-core/src/tools.ts`），调用方仍可能把
 * `beta` / `segments` 递进来。静默丢弃会让模型以为"给了释放所以两端铰接"已经
 * 生效，而求解器只算一根只受拉二力杆 / 一个实体单元——所以显式拒绝。
 */
const CABLE_FORBIDDEN_FIELDS = [
  'segments',
  'beta',
  'plasticHinge',
  'surface',
  'interiorJoints',
  'stiffness',
] as const

/** 体块同样不接受这些框架字段（朝向由顶点顺序表达；没有端部 / 分段 / 铰）。 */
const SOLID_FORBIDDEN_FIELDS = [
  'beta',
  'offsets',
  'releases',
  'segments',
  'plasticHinge',
  'surface',
  'interiorJoints',
  'stiffness',
  'taper',
  'taperSegments',
] as const

/** 参数里出现了不允许的字段时抛领域错误（失败不记历史、不写文档）。 */
function rejectFields(
  args: Record<string, unknown>,
  forbidden: readonly string[],
  code: string,
  explanation: string,
): void {
  const present = forbidden.filter((key) => args[key] !== undefined)
  if (present.length === 0) return
  throw new ToolDomainError(`${code}: ${explanation}（收到 ${present.join('、')}）`)
}

/**
 * `struct.add_solid_member`：新建**体块构件**（4 顶点四面体 / 8 顶点六面体）。
 *
 * 体块没有点画入口（`DRAWABLE_MEMBER_KINDS` 只含 frame / surface / cable），
 * 但模型层与派生一直支持 solid：`joints` 4 → tet4、8 → hex8，截面只提供材料
 * （E / ν / ρ），朝向由顶点顺序表达。本工具把这条能力开放给 AI：**只收 joints**
 * （顶点是文档结点身份，不按坐标重新吸附），校验与写入走
 * `solidMemberCreateRequest`（与 store 入口守卫同一套引用 / 族校验）。
 */
function addSolidMemberTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_solid_member',
    impact: 'reversible',
    description:
      '新建一个**体块构件**：4 个 joint（tet4 四面体）或 8 个 joint（hex8 六面体）+ 体块截面 id' +
      '（可选名称）。顶点顺序即内核的单元节点顺序（右手法则，负体积会被拒绝）；' +
      '体块截面只提供材料（E / ν / ρ），没有 A / I / 厚度。' +
      '一次调用 = 1 步历史（Ctrl+Z / struct.undo 可撤销）。' +
      '新建前请用 struct.get_document 查体块截面 id、用 struct.list_joints 查节点 id。',
    parameters: {
      joints: {
        type: 'array' as const,
        required: true as const,
        items: { type: 'number' as const },
        description:
          '恰好 4 个或 8 个 joint id（顶点顺序即内核的单元节点顺序：tet4 基面 1-2-3、顶点 4；' +
          'hex8 底面 1-2-3-4 + 顶面 5-6-7-8 一一对应）；不重复、必须已存在',
      },
      solidSectionId: {
        type: 'string' as const,
        required: true as const,
        description:
          '体块截面 id（v8 字符串，如 sec-3；必须在 solidSections 里，family=solid，' +
          '只有 materialId）',
      },
      name: { type: 'string' as const, description: '构件名称（可选）' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ...EDIT_SUMMARY_FIELDS,
          kind: { type: 'string', required: true },
          joints: {
            type: 'array',
            required: true,
            items: { type: 'number' },
            description: '体块构件引用的 joint id（顺序即顶点顺序）',
          },
          vertexCount: {
            type: 'number',
            required: true,
            description: '4 = tet4 四面体，8 = hex8 六面体',
          },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已新建体块构件 #${value.ids[0] ?? 0}` +
            `（${value.vertexCount} 顶点 → ${value.vertexCount === 4 ? 'tet4' : 'hex8'}）；${value.note}`,
        },
      ],
    },
    execute(args) {
      rejectFields(
        args as unknown as Record<string, unknown>,
        SOLID_FORBIDDEN_FIELDS,
        'solid-field-not-applicable',
        '体块没有 beta / 端部刚臂 / 释放 / 分段 / 塑性铰 / 面行为这些框架语义，' +
          '朝向由 vertices（joint 顺序）表达；静默忽略会让你以为它们已经生效。' +
          '请删除这些字段，或把构件改成 frame 按梁柱算',
      )
      const { value, recorded, session } = runEdit(
        deps,
        '新建体块构件',
        (analysis) =>
          solidMemberCreateRequest(analysis, {
            joints: args.joints,
            sectionId: args.solidSectionId,
            ...(args.name === undefined ? {} : { name: args.name }),
          }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('新建体块构件被拒绝。')
      const analysis = requireAnalysis(deps)
      const id = value.id ?? 0
      return {
        ...summarize(analysis, session, {
          changed: recorded ? 1 : 0,
          ids: [id],
          fields: ['joints', 'sectionId', ...(args.name === undefined ? [] : ['name'])],
          recorded,
          note: `已新建体块构件 #${id}（${args.joints.length} 顶点）`,
        }),
        kind: 'solid',
        joints: [...(value.joints ?? []).map((joint) => joint.id)],
        vertexCount: args.joints.length,
      }
    },
  })
}

/**
 * `struct.add_cable_member`：新建**索构件**（只受拉二力杆 + 几何非线性）。
 *
 * 索的文档形状是 `kind:'cable'` + 恰好 2 个 joint + 索截面（材料 + 面积）+ 可选
 * `prestrain`（ε0，负 = 预张）。写入走 `createMemberFromCoordsRequest`——与
 * `POST /api/struct/members` create 同一套解析器（截面族、prestrain 范围、
 * 两端不重合、文档自洽都在那里判）。本工具层只补两件 HTTP 入口不做的事：
 *
 *  1. joints 个数先按**索**的语义报（否则错误会退化成"框架构件必须有两个端点"）；
 *  2. 显式拒绝 frame 专属字段并说明"索只受拉"。
 */
function addCableMemberTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_cable_member',
    impact: 'reversible',
    description:
      '新建一根**索构件**：恰好 2 个 joint + 索截面 id + 可选 prestrain（ε0，负 = 预张）。' +
      '索只受拉、不传递弯矩 / 扭矩 / 剪力，必须引用索截面（cableSections：材料 + 面积，无 I / J）；' +
      '不接受 segments / beta / plasticHinge / surface / interiorJoints / stiffness 等框架字段。' +
      'prestrain 必须有限且 > −1（无应力长度 L0·(1+ε0) 在 ε0 ≤ −1 时为 0 或负）。' +
      '索只能在非线性静力（或弧长法）里求解；一次调用 = 1 步历史。',
    parameters: {
      joints: {
        type: 'array' as const,
        required: true as const,
        items: { type: 'number' as const },
        description: '恰好 2 个 joint id（i → j，按文档节点身份；两端不能重合）',
      },
      cableSectionId: {
        type: 'string' as const,
        required: true as const,
        description: '索截面 id（v8 字符串，如 sec-2；必须在 cableSections 里，area > 0）',
      },
      name: { type: 'string' as const, description: '构件名称（可选）' },
      prestrain: {
        type: 'number' as const,
        description:
          '索的均匀初始（无应力）应变 ε0（无量纲）：负值 = 预张（无应力长度变短、轴力为拉），' +
          '正值 = 预压（会立即松弛）；省略 = 0；必须 > −1。预张通常取 −0.001 ~ −0.01',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ...EDIT_SUMMARY_FIELDS,
          kind: { type: 'string', required: true },
          joints: {
            type: 'array',
            required: true,
            items: { type: 'number' },
            description: '索构件的 i / j 两端 joint id',
          },
          prestrain: {
            type: 'number',
            description: '写入的 ε0（省略 = 0，不写该键）',
          },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已新建索构件 #${value.ids[0] ?? 0}` +
            (value.prestrain === undefined ? '' : `（ε0=${String(value.prestrain)}，负值 = 预张）`) +
            `；${value.note}`,
        },
      ],
    },
    execute(args) {
      rejectFields(
        args as unknown as Record<string, unknown>,
        CABLE_FORBIDDEN_FIELDS,
        'cable-field-not-applicable',
        '索（cable）只受拉、不传递弯矩 / 扭矩 / 剪力，也没有端部释放 / 刚臂 / 变截面 / ' +
          '塑性铰 / 分段 / 内部连接点 / 面行为这些语义；静默忽略会让你以为它们已经生效。' +
          '请删除这些字段，或把构件改成 frame 按梁柱算',
      )
      if (args.joints.length !== 2) {
        throw new ToolDomainError(
          `member-joints-count-invalid: 索（cable）需要恰好 2 个 joint（i → j），` +
            `实际 ${args.joints.length} 个；索是单单元二力杆，多段请拆成多根索构件。`,
        )
      }
      const { value, recorded, session } = runEdit(
        deps,
        '新建索构件',
        (analysis) =>
          createMemberFromCoordsRequest(analysis, {
            member: {
              kind: 'cable',
              joints: args.joints,
              sectionId: args.cableSectionId,
              ...(args.name === undefined ? {} : { name: args.name }),
              ...(args.prestrain === undefined ? {} : { prestrain: args.prestrain }),
            },
          }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('新建索构件被拒绝。')
      const analysis = requireAnalysis(deps)
      const id = value.id ?? 0
      return {
        ...summarize(analysis, session, {
          changed: recorded ? 1 : 0,
          ids: [id],
          fields: [
            'joints',
            'sectionId',
            ...(args.prestrain === undefined ? [] : ['prestrain']),
            ...(args.name === undefined ? [] : ['name']),
          ],
          recorded,
          note:
            `已新建索构件 #${id}` +
            (args.prestrain === undefined
              ? ''
              : `（ε0=${String(args.prestrain)}${args.prestrain < 0 ? '，预张' : ''}）`),
        }),
        kind: 'cable',
        joints: [...(value.joints ?? []).map((joint) => joint.id)],
        ...(args.prestrain === undefined ? {} : { prestrain: args.prestrain }),
      }
    },
  })
}

/**
 * `struct.update_surface_member`：修改一个**面构件**的面截面 / 材料 / 名称 /
 * 角点 / 面行为（补丁语义；缺键保持原值）。
 *
 * 角点参数 `points` 给 3 或 4 个即整体替换轮廓（同时重算锚点 `points`）；
 * 只改截面 / 材料时省略。所有校验与 HTTP update 同一套：失败零写入、成功一条历史。
 */
function updateSurfaceMemberTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_surface_member',
    impact: 'reversible',
    description:
      '修改一个**面构件**（补丁语义）：面截面 / 材料 / 名称 / 角点 / 面刚度行为；' +
      '只给要改的字段，缺键保持原值。给 points 时整体替换 3 / 4 个角点（不能只换一个点），' +
      '并同步重算锚点；退化 / 非共面 / 自交同样被拒绝且不写文档。' +
      '一次调用 = 1 步历史；改完旧结果过期，需要重新 struct.run。',
    parameters: {
      id: { type: 'number' as const, integer: true, required: true, description: '面构件 id' },
      points: {
        type: 'array' as const,
        items: { type: 'array' as const, items: { type: 'number' as const } },
        description: '新的一组 3 / 4 个角点（米，沿周边顺序）；省略 = 保持原角点',
      },
      surfaceSectionId: {
        type: 'string' as const,
        description: '新的面截面 id（v8 字符串，如 sec-3；必须在 surfaceSections 里）；省略 = 保持原值',
      },
      name: { type: 'string' as const, description: '新名称；省略 = 保持原值' },
      surface: SURFACE_BEHAVIOR_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ...EDIT_SUMMARY_FIELDS,
          cornerCount: { type: 'number', required: true },
          triangle: { type: 'boolean', required: true },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `面构件 #${args.id} 已更新（${value.triangle ? '三角面' : '四角面'}；` +
            `字段：${value.fields.join('、') || '无'}；${value.note}）`,
        },
      ],
    },
    execute(args) {
      const member: Record<string, unknown> = {}
      if (args.surfaceSectionId !== undefined) member['sectionId'] = args.surfaceSectionId
      if (args.name !== undefined) member['name'] = args.name
      if (args.surface !== undefined) member['surface'] = args.surface
      if (args.points === undefined && Object.keys(member).length === 0) {
        throw new ToolDomainError(
          '没有给出任何要修改的字段：至少给 points / surfaceSectionId / name / surface 之一。',
        )
      }
      const points = args.points
      const { value, recorded, session } = runEdit(
        deps,
        (previous) =>
          describeOperation(
            '/api/struct/members',
            {
              action: 'update',
              id: args.id,
              member: { ...member, ...(points === undefined ? {} : { corners: points }) },
            },
            previous,
          ),
        (analysis) => {
          // v7：HTTP update 只接受 joints；AI 工具的 `points` 是面向人的坐标参数。
          // 坐标入口在服务端**先复检几何、再建点 + 改引用**（同一事务、一步历史、
          // 失败零写入），不经过 v6 编辑换算。
          if (points === undefined) {
            return membersRequest(analysis, { action: 'update', id: args.id, member })
          }
          return updateMemberFromCoordsRequest(analysis, args.id, points, member)
        },
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('面构件更新被拒绝。')
      const analysis = requireAnalysis(deps)
      const document = documentOf(deps)
      const updated = document?.members.find((candidate) => candidate.id === args.id)
      const cornerCount = Array.isArray(updated?.joints) ? updated.joints.length : 0
      return {
        ...surfaceSummary(
          analysis,
          session,
          {
            changed: recorded ? 1 : 0,
            ids: [args.id],
            fields: Object.keys(member),
            recorded,
            note: recorded ? `已修改面构件 #${args.id}` : `面构件 #${args.id} 没有字段变化`,
          },
          cornerCount,
        ),
        joints: [...(value.joints ?? []).map((joint) => joint.id)],
      }
    },
  })
}

function deleteMembersTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_members',
    impact: 'reversible',
    description:
      '按 id 批量删除构件。**缺省自动修正引用**：构件级荷载行（线 / 面 / 温度 / 应变 / ' +
      '实体面压力）与时程荷载行一并删除，构件侧的编组成员关系随之消失——响应里的 ' +
      '`cascaded` 列出顺带删了什么（荷载行数 / 编组数 / notes），不会因为"仍有引用"而拒绝。' +
      '`cascade:false` 才是显式拒绝模式：任一引用存在就整批拒绝并列出引用方（确认对话框用）。' +
      '删后新产生、没有支座/刚性连接/名称/局部坐标系且不再被任何构件引用的孤立节点也会在同一步清理；' +
      '节点上的节点荷载 / 编组 jointIds 一并剥离。一次调用 = 1 步历史；任一失败整批回滚。删除后旧结果过期。',
    parameters: {
      ids: IDS_PARAM,
      cascade: {
        type: 'boolean',
        description:
          '缺省 true = 自动修正引用（一并删荷载行 / 时程荷载行，编组成员关系随构件消失）；' +
          'false = 有引用时整批拒绝并列出引用方（确认对话框用）',
      },
    },
    output: {
      schema: { type: 'object', properties: { ...EDIT_SUMMARY_FIELDS, cascaded: CASCADE_SUMMARY_SCHEMA } },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已删除 ${value.changed} 个构件` +
            (value.cascaded === undefined
              ? ''
              : `（顺带删除 ${value.cascaded.patternLoads} 行荷载 / ${value.cascaded.timeSeriesLoads} 行时程荷载、` +
                `解除 ${value.cascaded.groups} 个编组关系）`) +
            `；${value.note}`,
        },
      ],
    },
    execute(args) {
      const { value, recorded, session } = runEdit(
        deps,
        `删除 ${args.ids.length} 个构件`,
        (analysis) =>
          membersBatchRemoveRequest(analysis, {
            ids: [...args.ids],
            ...(args.cascade === false ? { cascade: false } : {}),
          }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('批量删除被拒绝。')
      const analysis = requireAnalysis(deps)
      const cascaded = cascadeSummaryOf(value.cascaded)
      return {
        ...summarize(analysis, session, {
          changed: recorded ? args.ids.length : 0,
          ids: [...args.ids],
          fields: ['members'],
          recorded,
          note: `已删除 ${args.ids.length} 个构件`,
        }),
        ...(cascaded === undefined ? {} : { cascaded }),
      }
    },
  })
}

function addMemberTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_member',
    impact: 'reversible',
    description:
      '新建一根**框架构件**：两个端点坐标 + 截面 id + 材料 id（可选名称 / beta / 释放 / ' +
      '细分 / 面行为按 store 支持）。**坐标只用于创建**：服务端按 1e-6 m 容差复用 / 新建 ' +
      'joint，落库是 joint 身份；之后的编辑 / 移动都按 joint id。一次调用 = 1 步历史。' +
      '新建前请用 struct.get_document 查可用截面 / 材料 id。',
    parameters: {
      member: {
        type: 'object',
        required: true,
        description:
          '完整构件定义：{"kind":"frame","points":[[0,0,0],[6,0,0]],' +
          '"sectionId":"sec-1","name":"梁1"}。v8 的构件没有 materialId（材料在截面 part 里），' +
          '字段校验与 POST /api/struct/members 的 create 完全一致。',
        properties: {
          kind: { type: 'string', enum: ['frame'], required: true },
          points: {
            type: 'array',
            required: true,
            items: { type: 'array', items: { type: 'number' } },
            description: '两个端点坐标（米）',
          },
          sectionId: { type: 'string', required: true, description: '框架截面 id（v8 字符串，如 sec-1）' },
          name: { type: 'string' },
          beta: { type: 'number' },
          segments: { type: 'number', integer: true, minimum: 1 },
          releases: {
            type: 'object',
            properties: {
              i: { type: 'array', items: { type: 'string', enum: ['du', 'dv', 'dw', 'ru', 'rv', 'rw'] } },
              j: { type: 'array', items: { type: 'string', enum: ['du', 'dv', 'dw', 'ru', 'rv', 'rw'] } },
            },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          id: { type: 'number', required: true, description: '新建构件的 id' },
          kind: { type: 'string', required: true },
          joints: {
            type: 'array',
            required: true,
            items: { type: 'number' },
            description: '新构件引用的 joint id（坐标只在创建时使用，落库是节点身份）',
          },
          canUndo: { type: 'boolean', required: true },
          recorded: { type: 'boolean', required: true },
          members: { type: 'number', required: true },
          resultStale: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (args, value) => [
        { type: 'text', text: `已新建构件 #${value.id}（${value.kind}）；${value.note}` },
      ],
    },
    execute(args) {
      const { value, recorded, session } = runEdit(
        deps,
        '新建构件',
        (analysis) => createMemberFromCoordsRequest(analysis, { member: args.member }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('新建构件被拒绝。')
      const analysis = requireAnalysis(deps)
      const id = value.id ?? 0
      const state = session.historyState()
      return {
        id,
        kind: 'frame',
        joints: [...(value.joints ?? []).map((joint) => joint.id)],
        canUndo: state.canUndo,
        recorded,
        members: memberCountOf(analysis),
        resultStale: resultStaleOf(analysis),
        note:
          recorded
            ? `已新建构件 #${id}；已记 1 步历史（可撤销）`
            : `构件 #${id} 已存在且没有变化，未记历史`,
      }
    },
  })
}

/* ───────────────── 节点 / 支座 / 连接 / 刚性连接（P277） ───────────────── */

/**
 * 这一组工具把**文档层已经有 HTTP 端点**的三类边界条件补成 AI 工具。
 *
 * ## 为什么只调用 request 函数，不重写校验
 *
 * `jointPatchRequest` / `linksRequest` / `rigidLinksRequest` / `nodesRequest`
 * 与 `PATCH /api/struct/joints/:id`、`POST /api/struct/links|rigid-links|nodes`
 * 是**同一份**入口：
 * 字段校验、引用检查、`service.edit()` 可撤销写入都在那里。工具层若自己
 * 解析一遍 schema，就会出现"HTTP 拒绝、AI 接受"或反过来的分裂结论，
 * 所以这里只做三件事：把模型参数原样递进去、把失败翻成领域错误、
 * 把成功结果压成能直接读的摘要（id + 一句话 + warning）。
 *
 * ## 每个工具一次写 = 恰好一步历史
 *
 * 全部为 `impact: 'reversible'`（P273 自动应用只对"文档层 + 一步 undo"放行）。
 * 失败（校验拒绝 / 引用保护 / 锁定 / store 守卫）在 `recordHistoryEdit`
 * 之前抛出，**不记步、不留下部分写入**——底层 CRUD 本来就是"先全量校验、
 * 再一条命令写入"。
 *
 * ## 删除与修改前检查引用
 *
 * - `struct.delete_joint`：joint 是持久实体，仍被构件 / Link / 刚性连接 / 编组
 *   引用时拒绝（store 在入口检查；工具先按 joint id 定位，避免误删构件节点）；
 * - 结点支座与局部系是**结点属性**（ADR-0057）：`set_joint_support` /
 *   `set_joint_csys` 直接写结点，没有独立支座 id；要换锚点 = 在目标结点写、
 *   再在源结点移除（两步、各一步撤销）；
 * - Link / 刚性连接的删除由各自端点检查存在性；它们不被其它实体引用
 *   （编组成员关系存在对象侧，删对象即消失），因此没有级联。
 *
 * ## 单位都写进 schema
 *
 * 坐标 m、弹簧刚度 N/m 与 N·m/rad、沉降 m 与 rad、掩码是 6 位整数
 * （bit0 = uX … bit5 = θZ）。摘要不重复这些量纲，但参数 description 必须
 * 自带单位——模型看不到渲染之外的东西，缺单位就会被猜成 mm 或 kN/m。
 */

/** 节点局部坐标系参数（`LocalAxes`：三行 = 局部轴在全局中的方向余弦）。 */
const JOINT_CSYS_PARAM = {
  type: 'object' as const,
  description:
    '节点局部坐标系（ADR-0057，可选）：x / y / z 三行是局部轴在全局中的**方向余弦**，' +
    '必须是右手单位正交基。写入后该节点上支座分量 / 节点荷载分量 / 强制位移分量' +
    '全部按这个局部系解释；缺省 = 全局坐标轴。要清除局部系请用 remove:true。',
  properties: {
    x: { type: 'array' as const, required: true as const, items: { type: 'number' as const }, description: '局部 x 轴方向余弦（3 个分量）' },
    y: { type: 'array' as const, required: true as const, items: { type: 'number' as const }, description: '局部 y 轴方向余弦（3 个分量）' },
    z: { type: 'array' as const, required: true as const, items: { type: 'number' as const }, description: '局部 z 轴方向余弦（3 个分量）' },
  },
} as const

/** 6 个分量的数组参数（弹簧刚度 / 沉降共用；单位由调用方写清）。 */
const SIX_DOF_PARAM = (description: string) =>
  ({
    type: 'array' as const,
    items: { type: 'number' as const },
    description,
  }) as const

/**
 * **节点支座属性**（`JointSupport`，ADR-0057）：不再有 `joint` 锚点字段——
 * 锚点由工具的 `joint` 参数给出，支座只是节点的一个属性。
 *
 * 分量含义：节点有 `csys` → 沿局部轴；否则沿全局轴。
 */
const JOINT_SUPPORT_PARAM = {
  type: 'object' as const,
  description:
    '完整支座定义：{"preset":"fixed"} 或 {"preset":"spring","springs":[1e8,1e8,1e8,0,0,0]}。' +
    'preset 是工程意图；fixed 掩码必须与预设的唯一映射一致（custom 除外，必须显式给）；' +
    'preset=spring 必须给 6 个弹簧刚度；沉降是模型级基线（按工况覆盖用强制位移荷载）。' +
    '分量按该节点的 csys 解释（缺省全局）。要移除支座请用 remove:true。',
  properties: {
    preset: {
      type: 'string' as const,
      required: true as const,
      enum: SUPPORT_PRESETS,
      description: '支座预设（工程意图）：fixed / pinned / roller / spring / one-way / custom',
    },
    fixed: {
      type: 'number' as const,
      integer: true,
      minimum: 0,
      maximum: 63,
      description:
        '固定自由度掩码（6 位，0–63）：bit0=uX、bit1=uY、bit2=uZ、bit3=θX、bit4=θY、bit5=θZ；' +
        '0b111111=63 = 固接。省略时由 preset 解析；给了就必须与 preset 一致，否则拒绝。',
    },
    springs: SIX_DOF_PARAM(
      '弹簧刚度 [kX,kY,kZ,kθX,kθY,kθZ]：平动 N/m、转动 N·m/rad；0 = 该分量不约束（不是无穷大）。' +
        'preset=spring 时必须给 6 个非负分量。',
    ),
    settlement: SIX_DOF_PARAM(
      '支座沉降 / 强制偏置 [uX,uY,uZ,θX,θY,θZ]：平动 m、转动 rad；向下沉降（全局 Z 向上）写负值。' +
        '这是模型级基线，所有工况共用；按工况指定位移请用荷载里的强制位移（工况值覆盖模型级，不是相加）。',
    ),
  },
} as const

/** 结点附加质量参数（6 分量，kg / kg·m²）。 */
const JOINT_MASS_PARAM = SIX_DOF_PARAM(
  '附加集中质量 [mX,mY,mZ,rX,rY,rZ]：前三个 kg、后三个 kg·m²；必须是 6 个有限非负数、至少一个非零。' +
    '节点属性，对所有权重模态 / 时程 / 反应谱工况生效；要清除请用 remove:true。',
)

/** 移除开关（`null` 无法在工具 DSL 里表达，用显式布尔替代）。 */
const JOINT_REMOVE_PARAM = (what: string) => ({
  type: 'boolean' as const,
  description: `true = 清除该节点的${what}（等价于 HTTP 端点里的 null）；与新值不能同时给`,
})

/** Link 的显式局部轴（零长 / 落地 Link）：x、y 两个非零且不共线的方向向量。 */
const LINK_AXES_PARAM = {
  type: 'object' as const,
  description:
    '显式局部轴 { x:[x,y,z], y:[x,y,z] }：局部 1 轴 = x，局部 2 轴由 y 正交化，局部 3 轴 = x × y；' +
    '用于零长 Link（两 joint 同坐标）或 1-joint 落地 Link。x / y 必须非零且不平行。',
  properties: {
    x: {
      type: 'array' as const,
      required: true as const,
      items: { type: 'number' as const },
      description: '局部 1（u）轴方向向量 [x,y,z]（非零）',
    },
    y: {
      type: 'array' as const,
      required: true as const,
      items: { type: 'number' as const },
      description: '局部 2（v）轴方向向量 [x,y,z]（非零，且与 x 不平行）',
    },
  },
} as const

/** Link 创建定义（v10：linkPropertyId 引用属性库，或 stiffness 兼容简写）。 */
const LINK_DEFINITION_PARAM = {
  type: 'object' as const,
  required: true as const,
  description:
    '完整 Link 定义：{"joints":[1,2],"linkPropertyId":"linkprop-1"} 或 ' +
    '{"joints":[1,2],"stiffness":[0,0,1e6,0,0,0]}。' +
    'v7 的 Link 是 members 的 kind:"link"，两端按 **joint id** 引用（顺序有意义：Δ = u₂ − u₁）；' +
    'linkPropertyId 与 stiffness 至少给一个；并存时以 linkPropertyId 为准并给 warning。' +
    'stiffness 是**全局坐标** 6 个对角兼容简写，0 = 该分量不连接（不是无穷大）。' +
    'linkGround=true 时只给 1 个 joint（i 端，j 端接地）。零长 / 落地 Link 可用 linkAxes 定局部轴，' +
    'beta 是绕局部 1 轴的转角（弧度）。' +
    '真正的非线性（只压/只拉/摩擦/滞回/隔震）请用 linkPropertyId 引用 Link 属性库；' +
    '普通线性 Link 仍不承受分布荷载、无质量，大刚度冒充刚接会恶化条件数。',
  properties: {
    name: { type: 'string' as const, description: '可选名称（显示用；空串会被拒绝）' },
    joints: {
      type: 'array' as const,
      required: true as const,
      items: { type: 'number' as const, integer: true },
      description:
        '端点 joint id [i,j]（先用 struct.list_joints 查）；linkGround=true 时只给 [i]（j 端接地）。',
    },
    linkPropertyId: {
      type: 'string' as const,
      description:
        '引用 Link 属性库（struct.list_link_properties 查 id / name）；与 stiffness 至少给一个，' +
        '并存时 linkPropertyId 生效。',
    },
    stiffness: SIX_DOF_PARAM(
      '6 个兼容简写刚度 [kX,kY,kZ,kθX,kθY,kθZ]：平动 N/m、转动 N·m/rad；顺序是全局 X/Y/Z / 绕 X/Y/Z；' +
        '0 = 该分量不连接，六个全 0 会被拒绝（等于没连）。有 linkPropertyId 时可省略。',
    ),
    beta: {
      type: 'number' as const,
      description: 'Link Angle（弧度）：绕局部 1 轴的转角；90° 写 1.5707963267948966；省略 = 0',
    },
    linkAxes: LINK_AXES_PARAM,
    linkGround: {
      type: 'boolean' as const,
      description: 'true = 1-joint 落地 Link（joints 只有 1 个，该 joint 为 i 端，j 端接地）',
    },
  },
} as const

/** Link 更新补丁：省略 = 不改；`clear:[…]` 清可选字段。 */
const LINK_PATCH_PARAM = {
  type: 'object' as const,
  required: true as const,
  description:
    'Link 补丁（只给要改的字段）：name / joints / stiffness / linkPropertyId / beta / linkAxes / linkGround。' +
    '省略的键保持原值；要清除可选字段用 clear:["name","linkPropertyId","beta","linkAxes",' +
    '"linkGround","stiffness"]。合并后的整条定义会重新校验。',
  properties: {
    name: { type: 'string' as const, description: '新名称（非空字符串）；省略 = 不改' },
    joints: {
      type: 'array' as const,
      items: { type: 'number' as const, integer: true },
      description: '新的端点 joint id [i,j]（落地 Link 只给 [i] 且 linkGround=true）；省略 = 不改',
    },
    stiffness: SIX_DOF_PARAM('新的 6 个刚度（N/m、N·m/rad，非负、不能全 0）；省略 = 不改'),
    linkPropertyId: {
      type: 'string' as const,
      description: '改引用到另一条 Link 属性（struct.list_link_properties 查 id）；省略 = 不改',
    },
    beta: { type: 'number' as const, description: '新的 Link Angle（弧度）；省略 = 不改' },
    linkAxes: LINK_AXES_PARAM,
    linkGround: {
      type: 'boolean' as const,
      description: 'true = 1-joint 落地 Link；改 false / 清除前必须保证 joints 有 2 个',
    },
  },
} as const

const LINK_CLEAR_PARAM = {
  type: 'array' as const,
  items: {
    type: 'string' as const,
    enum: ['name', 'stiffness', 'linkPropertyId', 'beta', 'linkAxes', 'linkGround'] as const,
  },
  description:
    '要清除的可选字段（等价于 patch.<字段> = null）：name / stiffness / linkPropertyId / beta / ' +
    'linkAxes / linkGround；清除后合并结果仍须有 linkPropertyId 或 stiffness 之一。',
} as const

/** 刚性连接创建定义（两点 MPC；dofs 是 6 位掩码）。 */
const RIGID_LINK_DEFINITION_PARAM = {
  type: 'object' as const,
  required: true as const,
  description:
    '完整刚性连接定义：{"masterJoint":1,"slaveJoint":2,"dofs":7}。' +
    '两端按 **joint id** 引用：master = 被依附端，slave = 其自由度 = master 同名自由度；' +
    '落在同一节点是自连接（会被拒绝）。' +
    'dofs 是 6 位掩码（bit0=uX … bit5=θZ）：1–63；省略 = 按端点类型自动（任一端在体块上→3 平动，否则 6 自由度）。',
  properties: {
    name: { type: 'string' as const, description: '可选名称（显示用）' },
    masterJoint: {
      type: 'number' as const,
      required: true as const,
      integer: true,
      description: 'master（被依附端）的 joint id',
    },
    slaveJoint: {
      type: 'number' as const,
      required: true as const,
      integer: true,
      description: 'slave（被绑定端）的 joint id',
    },
    dofs: {
      type: 'number' as const,
      integer: true,
      minimum: 1,
      maximum: 63,
      description:
        '自由度掩码（1–63，6 位，bit0=uX、bit1=uY、bit2=uZ、bit3=θX、bit4=θY、bit5=θZ）；' +
        '7 = 只绑定 3 个平动，63 = 6 个自由度全绑定；省略 = 自动。',
    },
  },
} as const

/** 刚性连接更新补丁：省略 = 不改；`clear:["name"]` / `clear:["dofs"]`。 */
const RIGID_LINK_PATCH_PARAM = {
  type: 'object' as const,
  required: true as const,
  description:
    '刚性连接补丁（只给要改的字段）：name / masterJoint / slaveJoint / dofs。省略的键保持原值；' +
    '要清除名称用 clear:["name"]，要让 dofs 回到自动用 clear:["dofs"]。' +
    '合并后的整条定义会重新校验（含自连接、掩码范围）。',
  properties: {
    name: { type: 'string' as const, description: '新名称（非空字符串）；省略 = 不改' },
    masterJoint: {
      type: 'number' as const,
      integer: true,
      description: '新的 master（被依附端）joint id；省略 = 不改',
    },
    slaveJoint: {
      type: 'number' as const,
      integer: true,
      description: '新的 slave（被绑定端）joint id；省略 = 不改',
    },
    dofs: {
      type: 'number' as const,
      integer: true,
      minimum: 1,
      maximum: 63,
      description: '新自由度掩码（1–63，bit0=uX … bit5=θZ）；省略 = 不改',
    },
  },
} as const

const RIGID_LINK_CLEAR_PARAM = {
  type: 'array' as const,
  items: { type: 'string' as const, enum: ['name', 'dofs'] as const },
  description: '要清除的可选字段：name（清名称）、dofs（回到自动掩码）',
} as const

/** 实体 id 参数（支座 / Link / 刚性连接共用）。 */
const ENTITY_ID_PARAM = {
  type: 'number' as const,
  required: true as const,
  integer: true,
  minimum: 1,
  description: '实体 id（正整数；先用 struct.get_document / struct.list_joints 查）',
} as const

/**
 * 实体写工具的输出字段。
 *
 * `id` 是本次新建 / 更新 / 删除的实体 id；`ids` 继承自
 * {@link EDIT_SUMMARY_FIELDS}（这里等于 `[id]`），保持与构件工具同一套摘要形状。
 * `warnings` 是派生 warning（悬空 Link、实体-框架转动不传弯矩等），
 * 空数组 = 没有或本次请求没有派生。**不把 warning 当失败**：文档仍然自洽，
 * 但用户必须知道，否则等求解报 MATRIX_SINGULAR 就离原因太远了。
 */
const ENTITY_WRITE_OUTPUT_PROPERTIES = {
  ...EDIT_SUMMARY_FIELDS,
  id: { type: 'number' as const, required: true as const, description: '本次写入的实体 id' },
  joint: {
    type: 'number' as const,
    description: '支座锚定的 joint id（仅支座写入；节点是持久身份）',
  },
  joints: {
    type: 'array' as const,
    items: { type: 'number' as const },
    description: '本次写入涉及的 joint id（连接 / 刚性连接；节点是持久身份）',
  },
  warnings: {
    type: 'array' as const,
    required: true as const,
    items: {
      type: 'object' as const,
      properties: {
        code: { type: 'string' as const, required: true as const, description: '派生 warning 代码' },
        message: { type: 'string' as const, required: true as const, description: '服务端原文说明' },
        severity: { type: 'string' as const, required: true as const, description: '固定 warning' },
      },
    },
    description: '编辑后的派生 warning；空数组 = 没有或本次请求不派生',
  },
  warningsError: {
    type: 'string' as const,
    description: '编辑已写入但派生不出 warning 清单的原因；缺省 = 派生成功',
  },
} as const

/** 一条派生 warning 的传输形状（只保留摘要需要的字段）。 */
interface EntityWriteWarning {
  readonly code: string
  readonly message: string
  readonly severity: string
}

/** 实体写工具的结果摘要：`EditSummary` + 实体 id + 派生 warning。 */
interface EntityWriteSummary extends EditSummary {
  readonly id: number
  readonly joint?: number
  readonly joints?: readonly number[]
  readonly warnings: readonly EntityWriteWarning[]
  readonly warningsError?: string
}

/**
 * 把 `restraintsRequest` / `linksRequest` / `rigidLinksRequest` 的一次调用
 * 变成"一步历史 + 可读摘要"。
 *
 * 失败路径交给 {@link runEdit}：请求函数返回 `{ok:false}` 时工具抛领域错误，
 * 此时 `recordHistoryEdit` 还没有记步，文档没有被改（请求函数本身也是
 * "先校验、后 edit"）。
 */
function runEntityWrite(
  deps: StructEditToolDeps,
  options: {
    readonly label: string
    readonly fields: readonly string[]
    readonly mutate: (analysis: StructAnalysisService) => StructEditResult
  },
): EntityWriteSummary {
  const { value, recorded, session } = runEdit(
    deps,
    options.label,
    options.mutate,
    (result) => issuesText(result.ok ? [] : result.issues),
  )
  if (!value.ok) throw new ToolDomainError('实体编辑被拒绝。')
  const analysis = requireAnalysis(deps)
  const id = value.id ?? 0
  const idText = id === 0 ? '（该操作没有返回 id）' : `#${id}`
  const summary = summarize(analysis, session, {
    changed: recorded ? 1 : 0,
    ids: id === 0 ? [] : [id],
    fields: options.fields,
    recorded,
    note:
      `${recorded ? `已写入 ${options.fields.join(' / ')} ${idText}` : '文档没有变化'}；` +
      `共 ${value.issues.filter((issue) => issue.severity === 'error').length} 个文档 error / ` +
      `${value.issues.filter((issue) => issue.severity === 'warning').length} 个 warning` +
      (value.warningsError === undefined ? '' : `；warning 派生失败：${value.warningsError}`),
  })
  return {
    id,
    ...(value.ok && value.joints !== undefined
      ? { joints: value.joints.map((joint) => joint.id) }
      : {}),
    ...summary,
    warnings: (value.warnings ?? []).map((warning) => ({
      code: warning.code,
      message: warning.message,
      severity: warning.severity,
    })),
    ...(value.warningsError === undefined ? {} : { warningsError: value.warningsError }),
  }
}

/** 把 `clear` 数组合并成 patch 里的 `null`；同一字段同时出现时拒绝（避免歧义）。 */
function applyClearFields(
  patch: unknown,
  clear: readonly string[] | undefined,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {
    ...(typeof patch === 'object' && patch !== null && !Array.isArray(patch)
      ? (patch as Record<string, unknown>)
      : {}),
  }
  for (const field of clear ?? []) {
    if (Object.hasOwn(merged, field)) {
      throw new ToolDomainError(
        `clear 里的 ${field} 与 patch 里的同名字段冲突：` +
          '要么给新值，要么清除，不能在同一次调用里同时表达。',
      )
    }
    merged[field] = null
  }
  return merged
}

function addJointTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_joint',
    impact: 'reversible',
    description:
      '新建一个**节点（joint）**：坐标 + 后续可从它画构件 / 建 Link；返回持久的 **joint id**。' +
      'v7 的 joint 是文档实体：没有被任何构件 / 连接 / 编组引用的 joint 就是孤立节点（不进派生）。' +
      '重复坐标或与已有构件端点重合会被拒绝；之后的构件 / 支座 / 荷载都按 id 引用。' +
      '一条命令 = 一步撤销。先用 struct.list_joints 查已有哪些坐标。',
    parameters: {
      point: POINT_PARAM('节点坐标 [x,y,z]（米，全局坐标）；按 1e-6 m 容差判重'),
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          id: {
            type: 'number',
            required: true,
            description: '新建 joint 的 id（持久身份；坐标只在建点时使用）',
          },
          point: {
            type: 'array',
            required: true,
            items: { type: 'number' },
            description: '写入的坐标（米）',
          },
          canUndo: { type: 'boolean', required: true },
          recorded: { type: 'boolean', required: true },
          resultStale: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已新建节点 ${formatJointPoint(asPoint3(args.point, 'point'))}` +
            `（joint #${value.id}）；${value.note}`,
        },
      ],
    },
    execute(args) {
      const point = asPoint3(args.point, 'point')
      const { value, recorded, session } = runEdit(
        deps,
        `新建节点 ${formatJointPoint(point)}`,
        (analysis) => nodesRequest(analysis, { action: 'create', point }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('新建节点被拒绝。')
      const analysis = requireAnalysis(deps)
      const id = value.id ?? 0
      const state = session.historyState()
      return {
        id,
        point: [point[0], point[1], point[2]],
        canUndo: state.canUndo,
        recorded,
        resultStale: resultStaleOf(analysis),
        note:
          (recorded
            ? `已新建孤立节点；已记 1 步历史（可撤销）`
            : '该坐标的孤立节点已存在且没有变化，未记历史') +
          (resultStaleOf(analysis) ? '；旧结果已过期，需要重新 struct.run' : ''),
      }
    },
  })
}

function deleteJointTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_joint',
    impact: 'reversible',
    description:
      '删除一个节点（joint，按 joint id）。**缺省自动修正引用**（本次行为变更）：锚在该节点上的' +
      '节点荷载 / 强制位移行、编组节点成员、一端落在该节点的刚性连接、时程荷载行一并删除，' +
      '响应里的 `cascaded` 列出顺带删了什么。' +
      '构件端点 / 内部连接点（含 Link）仍**整条拒绝**并列出引用方——构件不能没有节点，' +
      '先改构件几何 / 删连接 / 用 join_joints 合并再删。' +
      '一条命令 = 一步撤销，失败不写文档、不占撤销步。节点很多时用 struct.delete_joints。',
    parameters: {
      id: {
        type: 'number',
        required: true,
        integer: true,
        description: '要删除的 joint id（先用 struct.list_joints 查）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          id: {
            type: 'number',
            required: true,
            description: '被删除的 joint id',
          },
          point: {
            type: 'array',
            items: { type: 'number' },
            description: '被删除的坐标（米；节点已不存在时缺省）',
          },
          canUndo: { type: 'boolean', required: true },
          recorded: { type: 'boolean', required: true },
          resultStale: { type: 'boolean', required: true },
          cascaded: CASCADE_SUMMARY_SCHEMA,
          note: { type: 'string', required: true },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已删除节点 #${value.id}` +
            `${Array.isArray(value.point) ? `（${formatJointPoint(asPoint3(value.point as number[], 'point'))}）` : ''}` +
            (value.cascaded === undefined
              ? ''
              : `（顺带删除 ${value.cascaded.patternLoads} 行节点荷载、` +
                `解除 ${value.cascaded.groups} 个编组关系、删除 ${value.cascaded.rigidLinks} 条刚性连接` +
                `${value.cascaded.notes.length === 0 ? '' : `：${value.cascaded.notes.join('；')}`}）`) +
            `；${value.note}`,
        },
      ],
    },
    execute(args) {
      const analysis = requireAnalysis(deps)
      const document = analysis.document()
      const joint = document.joints.find((candidate) => candidate.id === args.id)
      const { value, recorded, session } = runEdit(
        deps,
        `删除节点 #${args.id}`,
        (service) => nodesRequest(service, { action: 'remove', id: args.id }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('删除节点被拒绝。')
      const state = session.historyState()
      const cascaded = cascadeSummaryOf(value.cascaded)
      return {
        id: args.id,
        ...(joint === undefined ? {} : { point: [joint.coords[0], joint.coords[1], joint.coords[2]] }),
        canUndo: state.canUndo,
        recorded,
        resultStale: resultStaleOf(analysis),
        ...(cascaded === undefined ? {} : { cascaded }),
        note:
          (recorded ? '已删除节点；已记 1 步历史（可撤销）' : '节点没有变化，未记历史') +
          (resultStaleOf(analysis) ? '；旧结果已过期，需要重新 struct.run' : ''),
      }
    },
  })
}

/**
 * **批量删除节点**（`struct.delete_joints`）：一次调用 = 一条命令 = 一步撤销。
 *
 * 与 `struct.delete_joint` 的差别只有"批量 + 性能"：服务端 `store.removeJoints`
 * 一次文档扫描构造删后文档、一条命令写入，1000 个节点不会做 1000 次全量派生 /
 * 1000 个撤销步。语义与单条一致（缺省自动修正引用；构件引用仍拒绝），
 * `cascade:false` 保留"列出引用并拒绝"给确认对话框。
 */
function deleteJointsTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_joints',
    impact: 'reversible',
    description:
      '按 id **批量删除节点**（joint）。缺省**自动修正引用**（本次行为变更）：从 groups[].jointIds ' +
      '移除该节点、删除锚在它上面的节点荷载 / 强制位移行、整条删除一端落在它的刚性连接、' +
      '删除时程荷载行；响应里的 `cascaded` 列出顺带删了什么（荷载行 / 编组 / 刚性连接 + notes）。' +
      '构件端点 / 内部连接点（含 Link）仍整条拒绝并列出引用方——先改构件几何 / 删连接。' +
      '`cascade:false` = 任何引用都整批拒绝并列出（确认对话框用）。' +
      '一次调用 = **一步撤销**（不是 N 步），任一失败整批回滚、零写入；比逐条 delete_joint 快得多。',
    parameters: {
      joints: {
        type: 'array',
        required: true,
        items: { type: 'number', integer: true, minimum: 1 },
        description: '要删除的 joint id 数组（正整数、非空；先用 struct.list_joints 查）；一次调用 = 一步历史',
      },
      cascade: {
        type: 'boolean',
        description:
          '缺省 true = 自动修正引用（删荷载行 / 编组关系 / 刚性连接 / 时程荷载行）；' +
          'false = 有引用时整批拒绝并列出引用方（确认对话框用）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          changed: { type: 'number', required: true, description: '删除的节点数' },
          ids: {
            type: 'array',
            required: true,
            items: { type: 'number' },
            description: '删除的 joint id（与请求同序、已去重）',
          },
          canUndo: { type: 'boolean', required: true },
          recorded: { type: 'boolean', required: true },
          members: { type: 'number', required: true, description: '删除后的构件总数' },
          resultStale: { type: 'boolean', required: true },
          cascaded: CASCADE_SUMMARY_SCHEMA,
          note: { type: 'string', required: true },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已删除 ${value.changed} 个节点` +
            (value.cascaded === undefined
              ? ''
              : `（顺带删除 ${value.cascaded.patternLoads} 行节点荷载 / ` +
                `${value.cascaded.timeSeriesLoads} 行时程荷载、解除 ${value.cascaded.groups} 个编组关系、` +
                `删除 ${value.cascaded.rigidLinks} 条刚性连接）`) +
            `；${value.note}`,
        },
      ],
    },
    execute(args) {
      const { value, recorded, session } = runEdit(
        deps,
        `删除 ${args.joints.length} 个节点`,
        (analysis) =>
          jointsBatchRemoveRequest(analysis, {
            ids: [...args.joints],
            ...(args.cascade === false ? { cascade: false } : {}),
          }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('批量删除节点被拒绝。')
      const analysis = requireAnalysis(deps)
      const cascaded = cascadeSummaryOf(value.cascaded)
      return {
        changed: recorded ? args.joints.length : 0,
        ids: [...args.joints],
        canUndo: session.historyState().canUndo,
        recorded,
        members: memberCountOf(analysis),
        resultStale: resultStaleOf(analysis),
        ...(cascaded === undefined ? {} : { cascaded }),
        note:
          (recorded
            ? `已删除 ${args.joints.length} 个节点；已记 1 步历史（可撤销）`
            : '节点没有变化，未记历史') +
          (resultStaleOf(analysis) ? '；旧结果已过期，需要重新 struct.run' : ''),
      }
    },
  })
}

function setJointSupportTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.set_joint_support',
    impact: 'reversible',
    description:
      '设置或移除**节点上的支座属性**（ADR-0057：支座不是独立实体，没有支座 id，' +
      '也不再能用"构件 + 端部"表达）。joint 是持久身份（先用 struct.list_joints 查）。' +
      'support 给完整定义 { preset, fixed?, springs?, settlement? }；要移除支座给 remove:true。' +
      'preset 表达工程意图；fixed 是 6 位掩码（bit0=uX … bit5=θZ），省略时由 preset 解析、' +
      '给了就必须与 preset 一致；preset=spring 必须给 6 个弹簧刚度；沉降是模型级基线。' +
      '分量按该节点的 csys 解释（缺省全局）。一条命令 = 一步撤销，旧结果过期；' +
      '失败不改文档、不占撤销步。',
    parameters: {
      joint: {
        type: 'number' as const,
        required: true as const,
        integer: true,
        minimum: 1,
        description: '目标 joint id（先用 struct.list_joints 查现有节点）',
      },
      support: JOINT_SUPPORT_PARAM,
      remove: JOINT_REMOVE_PARAM('支座'),
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ...EDIT_SUMMARY_FIELDS,
          id: {
            type: 'number',
            required: true,
            description: '被修改的 joint id（支座没有独立 id）',
          },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text: `节点 #${String(value.id)} ${value.note}`,
        },
      ],
    },
    execute(args) {
      // 工具 DSL 表达不了 `null`（ValueSpec 没有 nullable），所以对外的主参数是
      // `remove:true`；这里同时容忍调用方按 HTTP 契约传 `support:null`（直接
      // 执行工具、绕过 runTool 校验的测试 / 脚本会这样写），两条路语义相同。
      const rawSupport = (args as unknown as { readonly support?: unknown }).support
      const remove = args.remove === true || rawSupport === null
      if (remove && rawSupport !== undefined && rawSupport !== null) {
        throw new ToolDomainError(
          'remove:true 与 support 不能同时给：要么设置一条支座，要么移除它，不能在同一调用里同时表达。',
        )
      }
      if (!remove && rawSupport === undefined) {
        throw new ToolDomainError(
          '没有给出 support 定义，也没有 remove:true：这次调用不会改任何东西。' +
            '要设置支座请给 support:{ preset, … }，要移除请给 remove:true。',
        )
      }
      const patch: Record<string, unknown> = remove
        ? { support: null }
        : { support: rawSupport as Record<string, unknown> }
      const preset = (rawSupport as { readonly preset?: unknown } | null | undefined)?.preset
      const { value, recorded, session } = runEdit(
        deps,
        remove
          ? `移除节点 #${String(args.joint)} 的支座`
          : `设置节点 #${String(args.joint)} 的支座（${String(preset)}）`,
        (analysis) => jointPatchRequest(analysis, args.joint, patch),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('设置节点支座被拒绝。')
      const analysis = requireAnalysis(deps)
      const joint = analysis.document().joints.find((candidate) => candidate.id === args.joint)
      const summary = summarize(analysis, session, {
        changed: recorded ? 1 : 0,
        ids: [args.joint],
        fields: ['joints'],
        recorded,
        note: remove
          ? `节点 #${String(args.joint)} 现在不再有支座`
          : `节点 #${String(args.joint)} 现在有支座（preset=${String(joint?.support?.preset ?? preset)}）`,
      })
      return { ...summary, id: args.joint }
    },
  })
}

function setJointCsysTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.set_joint_csys',
    impact: 'reversible',
    description:
      '设置或清除**节点的局部坐标系**（ADR-0057）：csys 的 x / y / z 三行是局部轴在全局中的' +
      '**方向余弦**，必须是右手单位正交基。它同时决定该节点上支座分量 / 节点荷载分量 /' +
      '强制位移分量的坐标系；csys 缺省 = 全局轴，`direction:"gravity"` 恒全局。' +
      'joint 是持久身份（先用 struct.list_joints 查）。要清除局部系给 remove:true。' +
      '一条命令 = 一步撤销，旧结果过期（换轴 = 换输入）；非法轴基整条拒绝，不改文档。',
    parameters: {
      joint: {
        type: 'number' as const,
        required: true as const,
        integer: true,
        minimum: 1,
        description: '目标 joint id（先用 struct.list_joints 查现有节点）',
      },
      csys: JOINT_CSYS_PARAM,
      remove: JOINT_REMOVE_PARAM('局部坐标系（回到全局轴）'),
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ...EDIT_SUMMARY_FIELDS,
          id: {
            type: 'number',
            required: true,
            description: '被修改的 joint id（局部系是节点属性）',
          },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text: `节点 #${String(value.id)} ${value.note}`,
        },
      ],
    },
    execute(args) {
      // 与 set_joint_support 同口径：`remove:true` 是工具 DSL 的写法，
      // 同时容忍按 HTTP 契约传 `csys:null`（直接执行工具时）。
      const rawCsys = (args as unknown as { readonly csys?: unknown }).csys
      const remove = args.remove === true || rawCsys === null
      if (remove && rawCsys !== undefined && rawCsys !== null) {
        throw new ToolDomainError(
          'remove:true 与 csys 不能同时给：要么设置一套局部坐标系，要么清除它。',
        )
      }
      if (!remove && rawCsys === undefined) {
        throw new ToolDomainError(
          '没有给出 csys，也没有 remove:true：这次调用不会改任何东西。' +
            '要设置局部系请给 csys:{ x, y, z }，要清除请给 remove:true。',
        )
      }
      const patch: Record<string, unknown> = remove
        ? { csys: null }
        : { csys: rawCsys as Record<string, unknown> }
      const { value, recorded, session } = runEdit(
        deps,
        remove
          ? `清除节点 #${String(args.joint)} 的局部坐标系`
          : `设置节点 #${String(args.joint)} 的局部坐标系`,
        (analysis) => jointPatchRequest(analysis, args.joint, patch),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('设置节点局部坐标系被拒绝。')
      const analysis = requireAnalysis(deps)
      const joint = analysis.document().joints.find((candidate) => candidate.id === args.joint)
      const axesText =
        joint?.csys === undefined
          ? ''
          : `：x=[${joint.csys.x.join(', ')}]、y=[${joint.csys.y.join(', ')}]、z=[${joint.csys.z.join(', ')}]`
      const summary = summarize(analysis, session, {
        changed: recorded ? 1 : 0,
        ids: [args.joint],
        fields: ['joints'],
        recorded,
        note: remove
          ? `节点 #${String(args.joint)} 的局部坐标系已清除（回到全局轴）`
          : `节点 #${String(args.joint)} 的局部坐标系为${axesText}`,
      })
      return { ...summary, id: args.joint }
    },
  })
}

function setJointMassTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.set_joint_mass',
    impact: 'reversible',
    description:
      '设置或清除**节点的附加集中质量**（`Joint.mass`）：节点属性，与支座 / 弹簧并列，' +
      '不再属于质量源。6 个分量 [mX,mY,mZ,rX,rY,rZ]（kg / kg·m²），必须有限非负且至少一个非零；' +
      '对全部模态 / 时程 / 反应谱工况生效，静力 / 屈曲不读。joint 是持久身份（先用 struct.list_joints 查）。' +
      '要清除附加质量给 remove:true。一条命令 = 一步撤销，旧结果过期；非法值整条拒绝，不改文档。',
    parameters: {
      joint: {
        type: 'number' as const,
        required: true as const,
        integer: true,
        minimum: 1,
        description: '目标 joint id（先用 struct.list_joints 查现有节点）',
      },
      mass: JOINT_MASS_PARAM,
      remove: JOINT_REMOVE_PARAM('附加质量'),
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ...EDIT_SUMMARY_FIELDS,
          id: {
            type: 'number',
            required: true,
            description: '被修改的 joint id（附加质量是节点属性）',
          },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text: `节点 #${String(value.id)} ${value.note}`,
        },
      ],
    },
    execute(args) {
      const rawMass = (args as unknown as { readonly mass?: unknown }).mass
      const remove = args.remove === true || rawMass === null
      if (remove && rawMass !== undefined && rawMass !== null) {
        throw new ToolDomainError(
          'remove:true 与 mass 不能同时给：要么设置一份附加质量，要么清除它。',
        )
      }
      if (!remove && rawMass === undefined) {
        throw new ToolDomainError(
          '没有给出 mass，也没有 remove:true：这次调用不会改任何东西。' +
            '要设置附加质量请给 6 分量 mass，要清除请给 remove:true。',
        )
      }
      const patch: Record<string, unknown> = remove ? { mass: null } : { mass: rawMass }
      const { value, recorded, session } = runEdit(
        deps,
        remove
          ? `清除节点 #${String(args.joint)} 的附加质量`
          : `设置节点 #${String(args.joint)} 的附加质量`,
        (analysis) => jointPatchRequest(analysis, args.joint, patch),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('设置节点附加质量被拒绝。')
      const analysis = requireAnalysis(deps)
      const joint = analysis.document().joints.find((candidate) => candidate.id === args.joint)
      const summary = summarize(analysis, session, {
        changed: recorded ? 1 : 0,
        ids: [args.joint],
        fields: ['joints'],
        recorded,
        note: remove
          ? `节点 #${String(args.joint)} 的附加质量已清除`
          : `节点 #${String(args.joint)} 的附加质量为 [${(joint?.mass ?? []).join(', ')}]`,
      })
      return { ...summary, id: args.joint }
    },
  })
}

function renameJointTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.rename_joint',
    impact: 'reversible',
    description:
      '设置或清除一个**节点的显示名称**（按 joint id）：名称只用于显示与溯源，不参与计算、' +
      '不影响任何引用，因此**不让结果过期**（这点与 set_joint_support / set_joint_csys 不同）。' +
      'name 给空串表示清除名称；同名重复提交不占撤销步。一条命令 = 一步撤销。' +
      '先用 struct.list_joints 查现有节点与它们的名称。',
    parameters: {
      joint: {
        type: 'number' as const,
        required: true as const,
        integer: true,
        minimum: 1,
        description: '目标 joint id（先用 struct.list_joints 查现有节点）',
      },
      name: {
        type: 'string' as const,
        required: true as const,
        description: '新名称（只用于显示与溯源）；空串表示清除名称',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ...EDIT_SUMMARY_FIELDS,
          id: {
            type: 'number',
            required: true,
            description: '被改名的 joint id（名称是节点属性）',
          },
        },
      },
      render: (args, value) => [
        { type: 'text', text: `节点 #${String(value.id)} ${value.note}` },
      ],
    },
    execute(args) {
      const name = args.name.trim() === '' ? null : args.name
      const { value, recorded, session } = runEdit(
        deps,
        name === null
          ? `清除节点 #${String(args.joint)} 的名称`
          : `重命名节点 #${String(args.joint)} → ${name}`,
        (analysis) => jointPatchRequest(analysis, args.joint, { name }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('重命名节点被拒绝。')
      const analysis = requireAnalysis(deps)
      const joint = analysis.document().joints.find((candidate) => candidate.id === args.joint)
      const summary = summarize(analysis, session, {
        changed: recorded ? 1 : 0,
        ids: [args.joint],
        fields: ['joints'],
        recorded,
        note:
          joint?.name === undefined
            ? `节点 #${String(args.joint)} 的名称已清除`
            : `节点 #${String(args.joint)} 现在叫「${joint.name}」（只用于显示，不影响计算）`,
      })
      return { ...summary, id: args.joint }
    },
  })
}

function joinJointsTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.join_joints',
    impact: 'reversible',
    description:
      '把 **source 节点合并进 target 节点**（保留 target 的 id 与坐标，source 删除）：' +
      '所有对 source 的引用（构件端点 / 内部连接点、节点荷载、强制位移、编组节点成员、' +
      '刚性连接两端）**一次改指 target**。一条命令 = 一步撤销。' +
      '合并会新引入问题的整条拒绝并说明原因（例如：同一构件两端合并成零长度、' +
      '两个节点各有一套不同的支座或局部坐标系、刚性连接两端变成同一个点）。' +
      '⚠️ 这是**改拓扑**的操作：构件数量不变，但重合的节点身份合并成一个。' +
      '只想让两个重合点连起来（保留两个身份）请用 struct.add_link 或 struct.add_rigid_link；' +
      '想把一个节点拆成两个同坐标身份请用 struct.split_joint。',
    parameters: {
      target: {
        type: 'number' as const,
        required: true as const,
        integer: true,
        minimum: 1,
        description: '保留的 joint id（合并后所有引用指向它）',
      },
      source: {
        type: 'number' as const,
        required: true as const,
        integer: true,
        minimum: 1,
        description: '被并入并删除的 joint id',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ...EDIT_SUMMARY_FIELDS,
          id: {
            type: 'number',
            required: true,
            description: '保留的 joint id（= target）',
          },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text: `已把节点 #${String(args.source)} 并入节点 #${String(value.id)}；${value.note}`,
        },
      ],
    },
    execute(args) {
      const { value, recorded, session } = runEdit(
        deps,
        `合并节点 #${String(args.source)} → #${String(args.target)}`,
        (analysis) => jointsJoinRequest(analysis, { target: args.target, source: args.source }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('合并节点被拒绝。')
      const analysis = requireAnalysis(deps)
      const summary = summarize(analysis, session, {
        changed: recorded ? 1 : 0,
        ids: [args.target],
        fields: ['joints'],
        recorded,
        note: `节点 #${String(args.source)} 已并入 #${String(args.target)}（引用全部改指保留节点）`,
      })
      return { ...summary, id: args.target }
    },
  })
}

function splitJointTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.split_joint',
    impact: 'reversible',
    description:
      '把一个**共享节点拆成两个同坐标、不同身份**的节点（按 joint id）：用于"两个重合端点' +
      '必须分开建模"（零长度 Link、只在一侧加支座 / 局部系、解除刚性连接带来的共享）。' +
      '一条命令 = 一步撤销。' +
      '⚠️ 拆分会做一个用户看不见但影响结果的裁决：**原节点保留支座与局部坐标系，' +
      '新节点不继承**。返回值里的 note 会说明这一点——不要忽略。' +
      '想反过来把两个同坐标节点合成一个请用 struct.join_joints。',
    parameters: {
      joint: {
        type: 'number' as const,
        required: true as const,
        integer: true,
        minimum: 1,
        description: '要拆分的 joint id（先用 struct.list_joints 查）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ...EDIT_SUMMARY_FIELDS,
          id: {
            type: 'number',
            required: true,
            description: '被拆分的原 joint id（它保留支座 / 局部系）',
          },
          created: {
            type: 'array',
            required: true,
            items: { type: 'number' },
            description: '新建出来的 joint id（同坐标、不继承支座 / 局部系）',
          },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `节点 #${String(value.id)} 已拆分，新节点 ` +
            `${value.created.length === 0 ? '（无）' : value.created.map((id) => `#${String(id)}`).join('、')}；` +
            `${value.note}`,
        },
      ],
    },
    execute(args) {
      const { value, recorded, session } = runEdit(
        deps,
        `拆分节点 #${String(args.joint)}`,
        (analysis) => jointSplitRequest(analysis, args.joint),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('拆分节点被拒绝。')
      const created = value.joints.filter((joint) => joint.created === true).map((joint) => joint.id)
      const notes = value.notes ?? []
      const analysis = requireAnalysis(deps)
      const summary = summarize(analysis, session, {
        changed: recorded ? 1 : 0,
        ids: [args.joint],
        fields: ['joints'],
        recorded,
        note:
          (created.length === 0
            ? '没有新建节点（该节点没有可拆分的共享引用）'
            : `新建 ${String(created.length)} 个同坐标节点；原节点保留支座 / 局部坐标系，新节点不继承`) +
          (notes.length === 0 ? '' : `；${notes.join('；')}`),
      })
      return { ...summary, id: args.joint, created }
    },
  })
}

function addLinkTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_link',
    impact: 'reversible',
    description:
      '新建一条 **Link（连接）**：给 **joint id** 与 linkPropertyId（引用 Link 属性库）' +
      '或 6 个**全局坐标**兼容对角刚度 stiffness 之一。' +
      '先用 struct.list_joints 查节点；顺序有意义（Δ = u₂ − u₁）。' +
      'linkGround=true 时只给 1 个 joint（j 端接地）；零长 / 落地 Link 可用 linkAxes + beta 定局部轴。' +
      '刚度 0 = 该分量不连接（不是无穷大），六个全 0 会被拒绝；' +
      '大刚度冒充刚接会恶化条件数，真正的刚接请共用节点或使用 struct.add_rigid_link。' +
      '成功响应带派生 warning（端点悬空会立即提示，不要等求解报错）。一条命令 = 一步撤销。',
    parameters: {
      link: LINK_DEFINITION_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...ENTITY_WRITE_OUTPUT_PROPERTIES },
      },
      render: (_args, value) => [
        { type: 'text', text: `已新建连接 #${value.id}；${value.note}` },
      ],
    },
    execute(args) {
      return runEntityWrite(deps, {
        label: '新建 Link',
        fields: ['links'],
        mutate: (analysis) => linksRequest(analysis, { action: 'create', link: args.link }),
      })
    },
  })
}

function updateLinkTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_link',
    impact: 'reversible',
    description:
      '**补丁式**修改一条 Link：只给要改的字段（name / joints / stiffness / linkPropertyId / beta / ' +
      'linkAxes / linkGround），省略的键保持原值；要清除可选字段用 clear（如 clear:["stiffness"]）。' +
      '合并后的整条定义会重新校验（joint 个数、linkGround 与 joint 数匹配、至少 linkPropertyId 或 ' +
      'stiffness 之一、刚度非负且不全 0）。' +
      '改端点是按 joint id 引用；成功响应带派生 warning。一条命令 = 一步撤销。',
    parameters: {
      id: ENTITY_ID_PARAM,
      patch: LINK_PATCH_PARAM,
      clear: LINK_CLEAR_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...ENTITY_WRITE_OUTPUT_PROPERTIES },
      },
      render: (_args, value) => [
        { type: 'text', text: `已修改连接 #${value.id}；${value.note}` },
      ],
    },
    execute(args) {
      return runEntityWrite(deps, {
        label: `修改连接 #${args.id}`,
        fields: ['links'],
        mutate: (analysis) =>
          linksRequest(analysis, {
            action: 'update',
            id: args.id,
            patch: applyClearFields(args.patch, args.clear),
          }),
      })
    },
  })
}

function deleteLinkTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_link',
    impact: 'reversible',
    description:
      '按 id 删除一条 Link。Link 不被其它实体引用（编组成员关系存在对象侧，随对象消失），' +
      '没有级联；删除只让旧结果过期。一条命令 = 一步撤销；未知 id 返回领域错误。',
    parameters: {
      id: ENTITY_ID_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...ENTITY_WRITE_OUTPUT_PROPERTIES },
      },
      render: (_args, value) => [
        { type: 'text', text: `已删除连接 #${value.id}；${value.note}` },
      ],
    },
    execute(args) {
      return runEntityWrite(deps, {
        label: `删除连接 #${args.id}`,
        fields: ['links'],
        mutate: (analysis) => linksRequest(analysis, { action: 'remove', id: args.id }),
      })
    },
  })
}

function addRigidLinkTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_rigid_link',
    impact: 'reversible',
    description:
      '新建一条**刚性连接（两点 MPC）**：masterJoint / slaveJoint 是 **joint id**，' +
      'slave 自由度 = master 同名自由度。' +
      'dofs 是 6 位掩码（1–63，bit0=uX … bit5=θZ）；省略 = 按端点类型自动（任一端在体块上→3 平动，否则 6 自由度）。' +
      '两端是同一个 joint 是自连接、会被拒绝。' +
      'MPC 只支持线性静力类路径。一条命令 = 一步撤销；成功响应带派生 warning。',
    parameters: {
      rigidLink: RIGID_LINK_DEFINITION_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...ENTITY_WRITE_OUTPUT_PROPERTIES },
      },
      render: (_args, value) => [
        { type: 'text', text: `已新建刚性连接 #${value.id}；${value.note}` },
      ],
    },
    execute(args) {
      const summary = runEntityWrite(deps, {
        label: '新建刚性连接',
        fields: ['rigidLinks'],
        mutate: (analysis) =>
          rigidLinksRequest(analysis, { action: 'create', rigidLink: args.rigidLink }),
      })
      return { ...summary, joints: [args.rigidLink.masterJoint, args.rigidLink.slaveJoint] }
    },
  })
}

function updateRigidLinkTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_rigid_link',
    impact: 'reversible',
    description:
      '**补丁式**修改一条刚性连接：只给要改的字段（name / masterJoint / slaveJoint / dofs），省略的键保持原值；' +
      '要清除名称用 clear:["name"]，要让 dofs 回到自动用 clear:["dofs"]。' +
      '合并后的整条定义会重新校验（自连接、掩码 1–63）。一条命令 = 一步撤销；带派生 warning。',
    parameters: {
      id: ENTITY_ID_PARAM,
      patch: RIGID_LINK_PATCH_PARAM,
      clear: RIGID_LINK_CLEAR_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...ENTITY_WRITE_OUTPUT_PROPERTIES },
      },
      render: (_args, value) => [
        { type: 'text', text: `已修改刚性连接 #${value.id}；${value.note}` },
      ],
    },
    execute(args) {
      return runEntityWrite(deps, {
        label: `修改刚性连接 #${args.id}`,
        fields: ['rigidLinks'],
        mutate: (analysis) =>
          rigidLinksRequest(analysis, {
            action: 'update',
            id: args.id,
            patch: applyClearFields(args.patch, args.clear),
          }),
      })
    },
  })
}

function deleteRigidLinkTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_rigid_link',
    impact: 'reversible',
    description:
      '按 id 删除一条刚性连接。刚性连接不被其它实体引用，没有级联；删除只让旧结果过期。' +
      '一条命令 = 一步撤销；未知 id 返回领域错误。',
    parameters: {
      id: ENTITY_ID_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...ENTITY_WRITE_OUTPUT_PROPERTIES },
      },
      render: (_args, value) => [
        { type: 'text', text: `已删除刚性连接 #${value.id}；${value.note}` },
      ],
    },
    execute(args) {
      return runEntityWrite(deps, {
        label: `删除刚性连接 #${args.id}`,
        fields: ['rigidLinks'],
        mutate: (analysis) =>
          rigidLinksRequest(analysis, { action: 'remove', id: args.id }),
      })
    },
  })
}

/* ────────────────────────────── 几何移动 ────────────────────────────── */

/** 平移量的可读文本：`(0, 0, 1) m`（消掉浮点尾差）。 */
function formatDelta(delta: Point3): string {
  return `(${delta.map((value) => String(Number(value.toPrecision(6)))).join(', ')}) m`
}

/** 计数 → `changed`（真正改动的实体数：构件 + 连接 + 刚性连接）。 */
function changedEntitiesOf(counts: {
  readonly members: number
  readonly links: number
  readonly rigidLinks: number
}): number {
  return counts.members + counts.links + counts.rigidLinks
}

function moveJointTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.move_joint',
    impact: 'reversible',
    description:
      '移动一个**节点（joint）**：joint 是 v9 文档实体、有持久 id；移动它会让所有引用它的对象' +
      '（构件节点 / 连接 Link、刚性连接、编组节点成员）**一起**平移，支座与节点荷载因锚在 joint 上也随之前移。' +
      '先用 struct.list_joints 查 joint id 与坐标，再调用本工具；**禁止**用逐根 struct.update_member ' +
      '拼一个节点移动（会写出 N 步历史，且中途失败会留下半移动的模型）。' +
      '一条命令 = 一步撤销；移动会让文档出现零长度构件时整条拒绝。旧结果会过期。',
    parameters: {
      from: POINT_PARAM('要移动的节点坐标 [x,y,z]（米，全局坐标）；按 1e-6 m 容差匹配'),
      delta: POINT_PARAM('平移量 [dx,dy,dz]（米，全局坐标）；例如整体向上 1 m = [0,0,1]'),
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...EDIT_SUMMARY_FIELDS, ...MOVE_COUNT_FIELDS },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已移动节点 ${formatJointPoint(asPoint3(args.from, 'from'))} ` +
            `Δ=${formatDelta(asPoint3(args.delta, 'delta'))}（${formatMoveCounts(value.counts)}）；${value.note}`,
        },
      ],
    },
    preview(args) {
      let from: Point3
      let delta: Point3
      try {
        from = asPoint3(args.from, 'from')
        delta = asPoint3(args.delta, 'delta')
      } catch {
        return {
          target: '节点移动',
          changes: [{ field: '参数', to: '缺少或非法的 from / delta（需要 3 个有限数）' }],
          warning: '参数不完整：本工具不会凭空移动任何对象。请先查节点坐标再调用。',
        }
      }
      const document = documentOf(deps)
      if (document === undefined) return undefined
      const joint = findDocumentJoint(document, from)
      if (joint === undefined) {
        return {
          target: `节点 ${formatJointPoint(from)}`,
          changes: [{ field: '状态', to: '节点不存在（按 1e-6 m 容差没有匹配）' }],
          warning: '找不到该节点：先用 struct.list_joints 查坐标，不要猜。',
        }
      }
      const counts = jointMoveCounts(joint)
      return {
        target: `节点 #${String(joint.id)} ${formatJointPoint(joint.coords)}`,
        changes: [
          { field: '平移', to: formatDelta(delta) },
          { field: '受影响', to: `${formatMoveCounts(counts)}（${counts.jointRefs} 个节点引用）` },
        ],
        impact:
          `将平移 ${formatMoveCounts(counts)}（Δt = ${formatDelta(delta)}）；` +
          '一条命令 = 一步撤销；现有求解结果将标记过期',
        ...(joint.support === undefined && joint.nodalLoads.length === 0
          ? {}
          : {
              warning:
                `该节点上挂着${joint.support === undefined ? '' : ' 1 个支座'}${joint.nodalLoads.length === 0 ? '' : `${joint.support === undefined ? '' : ' / '}${String(joint.nodalLoads.length)} 条节点荷载`}，` +
                '它们随节点一起移动（支座是节点属性，坐标变了约束位置也跟着变）。',
            }),
      }
    },
    execute(args) {
      const from = asPoint3(args.from, 'from')
      const delta = asPoint3(args.delta, 'delta')
      const document = documentOf(deps)
      const affectedIds = document === undefined
        ? []
        : (findDocumentJoint(document, from)?.members ?? []).map((member) => member.id)
      const { value, recorded, session } = runEdit(
        deps,
        (previous) =>
          describeOperation('/api/struct/nodes', { action: 'move', from: [...from], delta: [...delta] }, previous),
        (analysis) =>
          nodesRequest(analysis, {
            action: 'move',
            from: [...from],
            delta: [...delta],
          }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('移动节点被拒绝。')
      const analysis = requireAnalysis(deps)
      const counts = value.counts ?? {
        members: 0,
        points: 0,
        links: 0,
        rigidLinks: 0,
      }
      return {
        ...summarize(analysis, session, {
          changed: changedEntitiesOf(counts),
          ids: affectedIds,
          fields: ['joints', 'rigidLinks', 'groupIds'],
          recorded,
          note: `已移动节点 ${formatJointPoint(from)} Δ=${formatDelta(delta)}（${formatMoveCounts(counts)}）`,
        }),
        counts,
      }
    },
  })
}

/* ─────────────────── 三维变换（P7.9）：共享片段 ─────────────────── */

/** 联动策略的枚举说明（`translate_members.mode` 与 `rotate_members.mode` 共用）。 */
const TRANSFORM_MODE_PARAM = {
  type: 'string' as const,
  enum: ['auto' as const, 'linked' as const, 'detach' as const],
  description:
    '共享节点的处理方式：auto（按“引用该节点的对象是否全部在选中集”自动决定——全选 → 整块刚性移动；' +
    '部分选中 → 只改选中对象，共享节点被拆开）、linked（该坐标上的所有引用一起移动）、' +
    'detach（只改选中对象的引用）。省略 = auto。',
}

const TRANSFORM_MODE_HINT = {
  auto: '自动（全选整块移动 / 部分选中拆开）',
  linked: '联动（共享坐标上的全部引用跟随）',
  detach: '强制分离（只改选中对象）',
} as const

/** 可选的三数数组参数（`pivot` 用；省略有明确默认值）。 */
const OPTIONAL_POINT_PARAM = (description: string) =>
  ({
    type: 'array' as const,
    items: { type: 'number' as const },
    description,
  }) as const

/** `ids`（省略 = 整个模型）→ 变换目标。 */
function transformTargets(
  ids: readonly number[] | undefined,
): { readonly memberIds?: readonly number[]; readonly all?: true } {
  return ids === undefined ? { all: true } : { memberIds: [...ids] }
}

/**
 * 一次变换的工具请求体（与 `POST /api/struct/transform` 同形）。
 *
 * 工具只做"参数收窄 + 可操作错误"，语义与计数全部交给 `transformRequest`
 * （与 HTTP 端点、界面同一条链）。
 */
interface TransformToolPayload {
  readonly kind: 'translate' | 'rotate'
  readonly targets: { readonly memberIds?: readonly number[]; readonly all?: true }
  readonly mode?: 'auto' | 'linked' | 'detach'
  readonly delta?: Point3
  readonly pivot?: Point3
  readonly axis?: Point3
  readonly angle?: number
}

/**
 * 变换计数的可读文本（`旋转 2 个构件；3 个节点；拆开 2 处共享节点`）。
 *
 * 参数形状按**可选**处理：输出 schema 里 `joints` / `splitNodes` 等四项只在
 * P7.9 节点簇语义下出现（旧的"只改这些构件"平移没有共享节点概念），渲染函数
 * 因此要能接受不含它们的对象，缺省按 0 显示而不是猜一个数。
 */
interface TransformCountsLike {
  readonly members?: number
  readonly joints?: number
  readonly links?: number
  readonly rigidLinks?: number
  readonly splitNodes?: number
  readonly mergedNodes?: number
  readonly groupRefs?: number
}

function transformCountsText(kind: 'translate' | 'rotate', counts: TransformCountsLike): string {
  const number = (value: number | undefined): number => (Number.isFinite(value) ? Number(value) : 0)
  const action = kind === 'rotate' ? '旋转' : '移动'
  const parts = [`${action} ${String(number(counts.members))} 个构件`, `${String(number(counts.joints))} 个节点`]
  if (number(counts.splitNodes) > 0) parts.push(`拆开 ${String(number(counts.splitNodes))} 处共享节点`)
  if (number(counts.mergedNodes) > 0) parts.push(`与 ${String(number(counts.mergedNodes))} 个已有节点合并`)
  const links = number(counts.links) + number(counts.rigidLinks)
  if (links > 0) parts.push(`连接 ${String(links)} 条`)
  if (number(counts.groupRefs) > 0) parts.push(`组节点引用 ${String(number(counts.groupRefs))} 个`)
  return parts.join('；')
}

/**
 * 变换工具的一步历史标签：`旋转 2 个构件（拆开 3 节点）`。
 *
 * 计数值必须由 `previewTransform`（与执行同源）在**操作前文档**上算；算不出来
 * 时退回通用文案——标签只是展示，不能因为算不出计数让一次成功编辑丢历史。
 */
function transformLabelOf(
  kind: 'translate' | 'rotate',
  payload: TransformToolPayload,
  previous: ProjectDocumentV8,
): string {
  try {
    return transformCommandLabel(kind, previewTransform(previous, payload).counts)
  } catch {
    return kind === 'rotate' ? '旋转构件' : '平移构件'
  }
}

/** 平移 / 旋转共用的失败描述（`issuesText` 之外再补一句动作名）。 */
function transformDomainError(kind: 'translate' | 'rotate'): ToolDomainError {
  return new ToolDomainError(
    kind === 'rotate'
      ? '旋转构件被拒绝：看 issues 里的原因（零长度 / 几何退化 / 参数非法），修正后重试。'
      : '平移构件被拒绝：看 issues 里的原因（零长度 / 几何退化 / 参数非法），修正后重试。',
  )
}

function translateMembersTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.translate_members',
    impact: 'reversible',
    description:
      '平移构件：**整体平移用这个**（例如"整个模型向上移动 1 m"）。' +
      '省略 ids = 整个模型：所有构件节点 + 所有连接 Link 端点 + 所有刚性连接端点 + ' +
      '所有自由 joint 一起加增量；给定 ids = 只平移这些构件的几何，连接与自由 joint 不动' +
      '（缺省语义，等价于强制分离）。' +
      '给 mode 才启用 P7.9 的**joint 联动语义**：auto（引用该 joint 的对象全选 → 整块刚性移动；' +
      '部分选中 → 只改选中对象，共享 joint 被拆开并如实报数）、linked（共享 joint 上的全部引用一起跟随）、' +
      'detach（只改选中对象）。此时返回值多出 joints / splitNodes / mergedNodes / groupRefs。' +
      '一条命令 = 一步撤销；移动后文档新出现零长度构件 / 连接锚点悬空时整条拒绝。' +
      '**禁止**用逐根 struct.update_member 拼整体平移（那会写出 N 步历史且无法表达逐根不同坐标）。' +
      '旧求解结果会过期。',
    parameters: {
      ids: {
        type: 'array',
        items: { type: 'number', integer: true },
        description:
          '要平移的构件 id 数组（正整数、非空、不重复）；**省略 = 整个模型**（连接 / 自由 joint 一起移动）',
      },
      dx: { type: 'number', required: true, description: 'X 向平移量（米）' },
      dy: { type: 'number', required: true, description: 'Y 向平移量（米）' },
      dz: { type: 'number', required: true, description: 'Z 向平移量（米；向上为正）' },
      mode: TRANSFORM_MODE_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...EDIT_SUMMARY_FIELDS, ...MOVE_COUNT_FIELDS },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已平移${args.ids === undefined ? '整个模型' : ` ${args.ids.length} 个构件`}` +
            `（${formatMoveCounts(value.counts)}）；${value.note}`,
        },
      ],
    },
    preview(args) {
      const delta = [args.dx, args.dy, args.dz]
      let parsed: Point3
      try {
        parsed = asPoint3(delta, 'delta')
      } catch {
        return {
          target: '平移构件',
          changes: [{ field: '参数', to: '缺少或非法的 dx / dy / dz（需要 3 个有限数）' }],
          warning: '参数不完整：本工具不会凭空平移任何对象。',
        }
      }
      const document = documentOf(deps)
      if (document === undefined) return undefined
      if (args.ids !== undefined && args.ids.length === 0) {
        return {
          target: '平移构件',
          changes: [{ field: 'ids', to: '空数组（省略 ids 才是整个模型）' }],
          warning: '空 ids 不会平移任何对象：要整体平移请省略 ids。',
        }
      }
      const target = transformTargetLabel(document, args.ids)
      const mode = args.mode
      if (mode !== undefined) {
        // mode 变换：计数由服务端同一个 planTransform 算（拆开 / 合并 / 组引用）。
        const payload: TransformToolPayload = {
          kind: 'translate',
          targets: transformTargets(args.ids),
          mode,
          delta: parsed,
        }
        try {
          const preview = previewTransform(document, payload)
          return {
            target,
            changes: [
              { field: '平移', to: formatDelta(parsed) },
              { field: '共享节点', to: TRANSFORM_MODE_HINT[mode] },
              { field: '受影响', to: transformCountsText('translate', preview.counts) },
            ],
            impact:
              `将${transformCountsText('translate', preview.counts)}（Δt = ${formatDelta(parsed)}）；` +
              '一条命令 = 一步撤销；现有求解结果将标记过期',
            ...(preview.blocked.length === 0
              ? {}
              : {
                  warning:
                    `应用会被拒绝：${preview.blocked[0]?.message ?? '变换后文档会新出现 error'}。` +
                    '请改位移或选择集。',
                }),
          }
        } catch (error) {
          return {
            target,
            changes: [{ field: '参数', to: messageOf(error) }],
            warning: '参数或目标非法：修正后再调用，不要重试同一个调用。',
          }
        }
      }
      const counts = translateMoveCounts(document, args.ids)
      return {
        target,
        changes: [
          { field: '平移', to: formatDelta(parsed) },
          { field: '受影响', to: `${formatMoveCounts(counts)}（${counts.jointRefs} 个节点引用）` },
        ],
        impact:
          `将平移 ${formatMoveCounts(counts)}（Δt = ${formatDelta(parsed)}）；` +
          '一条命令 = 一步撤销；现有求解结果将标记过期',
        ...(mode === undefined
          ? {
              warning:
                '不带 mode 时只改这些构件的几何：共享节点上的连接 / 锚点留在原坐标（强制分离语义）；' +
                '要让共享坐标一起跟随，请给 mode = linked。',
            }
          : {}),
      }
    },
    execute(args) {
      if (args.ids !== undefined && args.ids.length === 0) {
        throw new ToolDomainError(
          'ids 为空数组：它不会平移任何东西。要整体平移请**省略** ids；只平移部分构件请给出正整数 id。',
        )
      }
      const delta = asPoint3([args.dx, args.dy, args.dz], '平移量 delta')
      const mode = args.mode
      if (mode !== undefined) {
        const payload: TransformToolPayload = {
          kind: 'translate',
          targets: transformTargets(args.ids),
          mode,
          delta,
        }
        const { value, recorded, session } = runEdit(
          deps,
          (previous) => transformLabelOf('translate', payload, previous),
          (analysis) => transformRequest(analysis, payload),
          (result) => issuesText(result.ok ? [] : result.issues),
        )
        if (!value.ok) throw transformDomainError('translate')
        const analysis = requireAnalysis(deps)
        const counts = value.counts
        return {
          ...summarize(analysis, session, {
            changed: changedEntitiesOf(counts),
            ids: args.ids === undefined ? [] : [...args.ids],
            fields: ['joints', 'rigidLinks', 'groupIds'],
            recorded,
            note:
              `已平移${args.ids === undefined ? '整个模型' : ` ${args.ids.length} 个构件`}` +
              ` Δ=${formatDelta(delta)}（${transformCountsText('translate', counts)}）`,
          }),
          counts,
        }
      }
      const { value, recorded, session } = runEdit(
        deps,
        (previous) =>
          describeOperation(
            '/api/struct/members',
            { action: 'translate', ...(args.ids === undefined ? {} : { ids: [...args.ids] }), delta: [...delta] },
            previous,
          ),
        (analysis) =>
          membersRequest(analysis, {
            action: 'translate',
            ...(args.ids === undefined ? {} : { ids: [...args.ids] }),
            delta: [...delta],
          }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('平移构件被拒绝。')
      const analysis = requireAnalysis(deps)
      const counts = value.counts ?? {
        members: 0,
        points: 0,
        links: 0,
        rigidLinks: 0,
      }
      return {
        ...summarize(analysis, session, {
          changed: changedEntitiesOf(counts),
          ids: args.ids === undefined ? [] : [...args.ids],
          fields: ['joints', 'rigidLinks', 'groupIds'],
          recorded,
          note:
            `已平移${args.ids === undefined ? '整个模型' : ` ${args.ids.length} 个构件`}` +
            ` Δ=${formatDelta(delta)}（${formatMoveCounts(counts)}）`,
        }),
        counts,
      }
    },
  })
}

/**
 * 旋转工具（P7.9）：绕任意轴刚性旋转构件。
 *
 * 与 `translate_members` 的分工：平移回答"挪多远"，旋转回答"绕哪根轴、转多少
 * 度、绕哪个中心"。两者共用同一套节点簇语义（`mode`）与同一份计数（
 * 拆开 / 合并），因为"转一下"同样会让共享节点分裂。
 *
 * **不做镜像**：原地反射会改变截面手性与面角点绕向，产品里更常见的是镜像复制，
 * 拆到后续任务（ADR-0047）。参数里也没有 scale——缩放不在本轮范围。
 */
function rotateMembersTool(deps: StructEditToolDeps): ToolDescriptor {
  const buildPayload = (args: {
    readonly ids?: readonly number[]
    readonly mode?: 'auto' | 'linked' | 'detach'
    readonly pivot?: readonly number[]
    readonly axis: readonly number[]
    readonly angle: number
  }): TransformToolPayload => {
    if (args.ids !== undefined && args.ids.length === 0) {
      throw new ToolDomainError(
        'ids 为空数组：它不会旋转任何东西。要整体旋转请**省略** ids；只转部分构件请给出正整数 id。',
      )
    }
    const axis = asPoint3(args.axis, '旋转轴 axis')
    const pivot = args.pivot === undefined ? undefined : asPoint3(args.pivot, '旋转中心 pivot')
    return {
      kind: 'rotate',
      targets: transformTargets(args.ids),
      ...(args.mode === undefined ? {} : { mode: args.mode }),
      ...(pivot === undefined ? {} : { pivot }),
      axis,
      angle: args.angle,
    }
  }

  return defineTool({
    name: 'struct.rotate_members',
    impact: 'reversible',
    description:
      '绕任意轴**旋转**构件（整根刚性旋转：长度不变、截面方位角 beta 不变）。' +
      '角度单位是**度**，右手定则为正（绕竖轴转平面常用 +90）。' +
      'pivot 省略 = 选中对象的**包围盒中心**；显式给 [0,0,0] 才是绕全局原点。' +
      'axis 是任意非零向量，例如绕竖轴 [0,0,1]。' +
      '省略 ids = 整个模型；给 ids 只旋转这些构件。' +
      'mode 决定共享节点怎么处理：auto（缺省，按引用是否全选决定整块移动 / 拆开）、' +
      'linked（共享坐标上的全部引用一起跟随）、detach（只改选中对象）。' +
      '支座 / 节点荷载锚在构件端，随构件走；组的节点引用会同步重写；旧求解结果会过期。' +
      '一条命令 = 一步撤销；旋转后与其他节点重合会按 1e-6 m 自动合并；' +
      '若让别的构件退化（零长度等）整条拒绝。' +
      '**不做镜像**：原地镜像会改变截面手性与面角点绕向，改由后续的“镜像复制”能力提供。',
    parameters: {
      ids: {
        type: 'array',
        items: { type: 'number', integer: true },
        description: '要旋转的构件 id 数组（正整数、非空、不重复）；**省略 = 整个模型**',
      },
      mode: TRANSFORM_MODE_PARAM,
      pivot: OPTIONAL_POINT_PARAM(
        '旋转中心 [x,y,z]（米，全局坐标）；省略 = 选中对象包围盒中心，[0,0,0] = 全局原点',
      ),
      axis: POINT_PARAM(
        '旋转轴 [x,y,z]（任意非零向量，内部归一化；例如绕竖轴 [0,0,1]、绕全局 X 轴 [1,0,0]）',
      ),
      angle: {
        type: 'number',
        required: true,
        description: '旋转角（度，右手定则为正；例如绕竖轴转平面 90）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...EDIT_SUMMARY_FIELDS, ...MOVE_COUNT_FIELDS },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已旋转${args.ids === undefined ? '整个模型' : ` ${args.ids.length} 个构件`}` +
            ` ${String(Number(args.angle.toPrecision(6)))}°（${transformCountsText('rotate', value.counts)}）；${value.note}`,
        },
      ],
    },
    preview(args) {
      let payload: TransformToolPayload
      try {
        payload = buildPayload(args)
      } catch (error) {
        return {
          target: '旋转构件',
          changes: [{ field: '参数', to: messageOf(error) }],
          warning: '参数不完整：本工具不会凭空旋转任何对象。请补齐 axis / angle。',
        }
      }
      const document = documentOf(deps)
      if (document === undefined) return undefined
      const target = transformTargetLabel(document, args.ids)
      const pivotLabel =
        payload.pivot === undefined ? '选中对象包围盒中心' : `${formatJointPoint(payload.pivot)} m`
      try {
        const preview = previewTransform(document, payload)
        return {
          target,
          changes: [
            { field: '角度', to: `${String(Number(args.angle.toPrecision(6)))}°` },
            { field: '旋转轴', to: `[${payload.axis?.map((value) => String(Number(value.toPrecision(6)))).join(', ')}]` },
            { field: '旋转中心', to: pivotLabel },
            { field: '共享节点', to: TRANSFORM_MODE_HINT[payload.mode ?? 'auto'] },
            { field: '受影响', to: transformCountsText('rotate', preview.counts) },
          ],
          impact:
            `将${transformCountsText('rotate', preview.counts)}；一条命令 = 一步撤销；` +
            '现有求解结果将标记过期',
          ...(preview.blocked.length === 0
            ? {}
            : {
                warning:
                  `应用会被拒绝：${preview.blocked[0]?.message ?? '变换后文档会新出现 error'}。` +
                  '请改角度 / 旋转中心 / 选择集。',
              }),
        }
      } catch (error) {
        return {
          target,
          changes: [{ field: '参数', to: messageOf(error) }],
          warning: '参数或目标非法：修正后再调用，不要重试同一个调用。',
        }
      }
    },
    execute(args) {
      const payload = buildPayload(args)
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => transformLabelOf('rotate', payload, previous),
        (analysis) => transformRequest(analysis, payload),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw transformDomainError('rotate')
      const analysis = requireAnalysis(deps)
      const counts = value.counts
      return {
        ...summarize(analysis, session, {
          changed: changedEntitiesOf(counts),
          ids: args.ids === undefined ? [] : [...args.ids],
          fields: ['joints', 'rigidLinks', 'groupIds'],
          recorded,
          note:
            `已旋转${args.ids === undefined ? '整个模型' : ` ${args.ids.length} 个构件`}` +
            ` ${String(Number(args.angle.toPrecision(6)))}°（${transformCountsText('rotate', counts)}）`,
        }),
        counts,
      }
    },
  })
}

/* ─────────────────── 复制 / 阵列（P7.10）：工具 ─────────────────── */

/** 复制计数的输出字段（与 store 的 `CloneCounts` 同一口径）。 */
const COPY_COUNT_FIELDS = {
  counts: {
    type: 'object' as const,
    required: true as const,
    properties: {
      members: { type: 'number' as const, required: true as const, description: '新建的构件数' },
      links: { type: 'number' as const, required: true as const, description: '新建的连接数（两端都在副本几何内）' },
      supports: { type: 'number' as const, required: true as const, description: '复制的**带支座节点**数（支座是节点属性，不是独立实体）' },
      loads: { type: 'number' as const, required: true as const, description: '复制的荷载条目数（进入同一荷载样式）' },
      groups: { type: 'number' as const, required: true as const, description: '新增的编组成员关系数' },
      mergedNodes: {
        type: 'number' as const,
        required: true as const,
        description: '副本节点与已有节点重合（1e-6 m 容差）的不同坐标数',
      },
      skipped: { type: 'number' as const, required: true as const, description: '因锚点 / 端点不在副本集合内被跳过的条目总数' },
    },
  },
} as const

/** 阵列计数的输出字段（复制计数 + 副本份数）。 */
const ARRAY_COUNT_FIELDS = {
  counts: {
    type: 'object' as const,
    required: true as const,
    properties: {
      copies: { type: 'number' as const, required: true as const, description: '生成的副本份数（**不含原件**）' },
      members: { type: 'number' as const, required: true as const, description: '新建的构件数（份数 × 每份构件数）' },
      links: { type: 'number' as const, required: true as const, description: '新建的连接数' },
      supports: { type: 'number' as const, required: true as const, description: '复制的**带支座节点**数（支座是节点属性，不是独立实体）' },
      loads: { type: 'number' as const, required: true as const, description: '复制的荷载条目数' },
      groups: { type: 'number' as const, required: true as const, description: '新增的编组成员关系数' },
      mergedNodes: { type: 'number' as const, required: true as const, description: '与已有节点重合的不同坐标数' },
      skipped: { type: 'number' as const, required: true as const, description: '被跳过的条目总数' },
    },
  },
} as const

/** 镜像复制的输出字段（复制计数 + 非双对称截面的 warning 数）。 */
const MIRROR_COUNT_FIELDS = {
  counts: {
    type: 'object' as const,
    required: true as const,
    properties: {
      members: { type: 'number' as const, required: true as const, description: '新建的构件数（镜像副本）' },
      links: { type: 'number' as const, required: true as const, description: '新建的连接数（两端都在副本几何内）' },
      supports: { type: 'number' as const, required: true as const, description: '复制的**带支座节点**数（支座随节点属性一起复制）' },
      loads: { type: 'number' as const, required: true as const, description: '复制的荷载条目数（进入同一荷载样式）' },
      groups: { type: 'number' as const, required: true as const, description: '新增的编组成员关系数' },
      mergedNodes: {
        type: 'number' as const,
        required: true as const,
        description: '副本节点与已有节点重合（1e-6 m 容差）的不同坐标数',
      },
      skipped: { type: 'number' as const, required: true as const, description: '因端点 / 锚点无法保留而跳过的条目总数' },
      asymmetricMembers: {
        type: 'number' as const,
        required: true as const,
        description: '非双对称截面的镜像副本构件数（warning：副本仍引用原截面）',
      },
    },
  },
} as const

/** 复制 / 阵列共用的附属对象开关（缺省值由 store 决定，工具显式透传）。 */
const COPY_OPTION_PARAMS = {
  copySupports: {
    type: 'boolean' as const,
    description: '复制锚在副本构件端的支座（缺省 true；false 只复制几何）',
  },
  copyLoads: {
    type: 'boolean' as const,
    description: '把引用副本构件的荷载条目复制到同一荷载样式（缺省 true；false 只复制几何）',
  },
}

/** 复制计数的可读文本（`新建 2 个构件、1 个支座、3 条荷载条目`）。 */
function copyCountsText(counts: {
  readonly members?: number
  readonly links?: number
  readonly supports?: number
  readonly loads?: number
  readonly groups?: number
  readonly mergedNodes?: number
  readonly skipped?: number
}): string {
  const number = (value: number | undefined): number => (Number.isFinite(value) ? Number(value) : 0)
  const parts = [`新建 ${String(number(counts.members))} 个构件`]
  if (number(counts.supports) > 0) parts.push(`复制 ${String(number(counts.supports))} 个带支座节点`)
  if (number(counts.loads) > 0) parts.push(`复制 ${String(number(counts.loads))} 条荷载条目`)
  if (number(counts.links) > 0) parts.push(`复制 ${String(number(counts.links))} 条连接`)
  if (number(counts.groups) > 0) parts.push(`加入 ${String(number(counts.groups))} 处编组`)
  if (number(counts.mergedNodes) > 0) {
    parts.push(`${String(number(counts.mergedNodes))} 个副本节点与已有节点重合`)
  }
  if (number(counts.skipped) > 0) parts.push(`跳过 ${String(number(counts.skipped))} 个锚点不在副本内的条目`)
  return parts.join('、')
}

/** 镜像复制计数的可读文本（在复制计数后附加非对称截面 warning 数）。 */
function mirrorCountsText(counts: {
  readonly members?: number
  readonly links?: number
  readonly supports?: number
  readonly loads?: number
  readonly groups?: number
  readonly mergedNodes?: number
  readonly skipped?: number
  readonly asymmetricMembers?: number
}): string {
  const parts = [copyCountsText(counts)]
  const asymmetric = Number.isFinite(counts.asymmetricMembers) ? Number(counts.asymmetricMembers) : 0
  if (asymmetric > 0) {
    parts.push(`${String(asymmetric)} 个非对称截面 warning（副本仍引用原截面，形状未被镜像）`)
  }
  return parts.join('；')
}

/** 复制 / 阵列的一步历史标签（与 store 的 `cloneCommandLabel` 同口径）。 */
function copyLabelOf(
  payload: { readonly targets: { readonly memberIds?: readonly number[] } },
  previous: ProjectDocumentV8,
): string {
  try {
    const members = previewClone(previous, payload).counts.members
    return `复制 ${String(members)} 个构件`
  } catch {
    return '复制构件'
  }
}

/**
 * 复制工具（P7.10）：选中构件生成新 id 副本 + 可选偏移。
 *
 * 与 `struct.translate_members` 的分工：平移**改原件**，复制**留原件、造新对象**。
 * 需要"再放一根一样的梁"时不要用 add_member 手抄坐标（会丢截面 / 释放 / 偏移，
 * 也写不出"复制带支座荷载"的语义）。
 */
function copyMembersTool(deps: StructEditToolDeps): ToolDescriptor {
  const buildPayload = (args: {
    readonly memberIds: readonly number[]
    readonly dx: number
    readonly dy: number
    readonly dz: number
    readonly copySupports?: boolean
    readonly copyLoads?: boolean
    readonly addToGroups?: boolean
  }) => {
    if (!Array.isArray(args.memberIds) || args.memberIds.length === 0) {
      throw new ToolDomainError(
        'memberIds 不能为空：复制必须给出至少一个构件 id（用 struct.get_document 查真实 id）。',
      )
    }
    const delta = asPoint3([args.dx, args.dy, args.dz], '偏移 offset')
    return {
      targets: { memberIds: [...args.memberIds] },
      transform: { kind: 'translate' as const, delta },
      options: {
        copySupports: args.copySupports !== false,
        copyLoads: args.copyLoads !== false,
        addToGroups: args.addToGroups === true,
      },
    }
  }

  return defineTool({
    name: 'struct.copy_members',
    impact: 'reversible',
    description:
      '**复制**构件：生成新 id 的副本，**原件不动**（要移动原件请用 struct.translate_members）。' +
      '偏移 offset = (dx, dy, dz)（米，全局坐标）一次性作用在副本上；' +
      '副本完整复制几何 / 截面 / 材料 / 名称（自动加「-副本」后缀）/ beta / 端部释放 / 细分 / 面行为。' +
      'copySupports / copyLoads 缺省 **true**：锚在副本构件端的支座、引用副本构件的荷载条目' +
      '（节点 / 线 / 面 / 温度 / 应变 / 强制位移）复制到**同一荷载样式**；' +
      'addToGroups 缺省 **false**（编组是显式集合，复制几何不等于加入原编组）。' +
      '一条命令 = 一步撤销；全部新 id 由文档 nextId 分配；复制后新出现零长度 / 引用悬空时整条拒绝。' +
      '**不做镜像**（镜像复制是 P7.11）；不复制刚性连接。旧求解结果会过期。',
    parameters: {
      memberIds: {
        type: 'array',
        required: true,
        items: { type: 'number', integer: true },
        description: '要复制的构件 id 数组（正整数、非空、不重复；用 struct.get_document 查）',
      },
      dx: { type: 'number', required: true, description: '副本的 X 向偏移（米；0 = 与原件同位置）' },
      dy: { type: 'number', required: true, description: '副本的 Y 向偏移（米）' },
      dz: { type: 'number', required: true, description: '副本的 Z 向偏移（米；向上为正）' },
      copySupports: COPY_OPTION_PARAMS.copySupports,
      copyLoads: COPY_OPTION_PARAMS.copyLoads,
      addToGroups: {
        type: 'boolean',
        description: '副本加入原构件所在编组（缺省 false）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...EDIT_SUMMARY_FIELDS, ...COPY_COUNT_FIELDS },
      },
      render: (args, value) => [
        {
          type: 'text',
          text: `已复制 ${String(args.memberIds.length)} 个构件（${copyCountsText(value.counts)}）；${value.note}`,
        },
      ],
    },
    preview(args) {
      let payload
      try {
        payload = buildPayload(args)
      } catch (error) {
        return {
          target: '复制构件',
          changes: [{ field: '参数', to: messageOf(error) }],
          warning: '参数不完整：本工具不会凭空复制任何对象。请补齐 memberIds / dx / dy / dz。',
        }
      }
      const document = documentOf(deps)
      if (document === undefined) return undefined
      try {
        const preview = previewClone(document, payload)
        return {
          target: transformTargetLabel(document, args.memberIds),
          changes: [
            { field: '偏移', to: formatDelta(payload.transform.delta) },
            {
              field: '附属对象',
              to:
                `支座：${payload.options.copySupports ? '复制' : '不复制'}；` +
                `荷载：${payload.options.copyLoads ? '复制' : '不复制'}；` +
                `编组：${payload.options.addToGroups ? '加入原编组' : '不加入'}`,
            },
            { field: '影响', to: copyCountsText(preview.counts) },
          ],
          impact:
            `将${copyCountsText(preview.counts)}；新 id、原件不动；一条命令 = 一步撤销；` +
            '现有求解结果将标记过期',
          ...(preview.blocked.length === 0
            ? {}
            : {
                warning:
                  `应用会被拒绝：${preview.blocked[0]?.message ?? '复制后文档会新出现 error'}。` +
                  '请改偏移或目标集合。',
              }),
        }
      } catch (error) {
        return {
          target: transformTargetLabel(document, args.memberIds),
          changes: [{ field: '参数', to: messageOf(error) }],
          warning: '参数或目标非法：修正后再调用，不要重试同一个调用。',
        }
      }
    },
    execute(args) {
      const payload = buildPayload(args)
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => copyLabelOf(payload, previous),
        (analysis) => cloneRequest(analysis, payload),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) {
        throw new ToolDomainError('复制构件被拒绝：看 issues 里的原因（未知 id / 参数非法 / 新引入文档 error）。')
      }
      const analysis = requireAnalysis(deps)
      return {
        ...summarize(analysis, session, {
          changed:
            value.counts.members + value.counts.links + value.counts.supports + value.counts.loads,
          ids: [...args.memberIds],
          fields: ['members', 'links', 'supports', 'patterns', 'nextId'],
          recorded,
          note:
            `已复制 ${String(args.memberIds.length)} 个构件（${copyCountsText(value.counts)}）` +
            `，偏移 ${formatDelta(payload.transform.delta)}`,
        }),
        counts: value.counts,
      }
    },
  })
}

/**
 * 阵列工具（P7.10）：线性 / 圆形生成 `count` 份副本。
 *
 * `count` **不含原件**；圆形角度步长 = `totalAngle / count`（总角度从原件位置到
 * 最后一个副本）；上限 200；整批一条命令 / 一步撤销。
 */
function arrayMembersTool(deps: StructEditToolDeps): ToolDescriptor {
  /** 工具请求体（`POST /api/struct/array` 同形；线性 / 圆形各自的可选字段）。 */
  type ArrayToolPayload = {
    readonly memberIds: readonly number[]
    readonly kind: 'linear' | 'circular'
    readonly direction?: Point3
    readonly spacing?: number
    readonly center?: Point3
    readonly axis?: Point3
    readonly totalAngle?: number
    readonly count: number
    readonly options: { readonly copySupports: boolean; readonly copyLoads: boolean }
  }
  const buildPayload = (args: {
    readonly memberIds: readonly number[]
    readonly kind: 'linear' | 'circular'
    readonly direction?: readonly number[]
    readonly spacing?: number
    readonly center?: readonly number[]
    readonly axis?: readonly number[]
    readonly totalAngle?: number
    readonly count: number
    readonly copySupports?: boolean
    readonly copyLoads?: boolean
  }): ArrayToolPayload => {
    if (!Array.isArray(args.memberIds) || args.memberIds.length === 0) {
      throw new ToolDomainError(
        'memberIds 不能为空：阵列必须给出至少一个构件 id（用 struct.get_document 查真实 id）。',
      )
    }
    if (!Number.isInteger(args.count) || args.count < 1) {
      throw new ToolDomainError(
        `count 必须是 ≥ 1 的整数（副本份数，**不含原件**），实际 ${String(args.count)}。`,
      )
    }
    if (args.count > 200) {
      throw new ToolDomainError(
        `count=${String(args.count)} 超过上限 200：请分批生成，或减少份数（一次生成太多既难核对也难撤销）。`,
      )
    }
    return {
      memberIds: [...args.memberIds],
      kind: args.kind,
      ...(args.kind === 'linear'
        ? {
            direction:
              args.direction === undefined ? [1, 0, 0] : asPoint3(args.direction, '阵列方向 direction'),
            spacing: args.spacing ?? 1,
          }
        : {
            center: args.center === undefined ? [0, 0, 0] : asPoint3(args.center, '阵列中心 center'),
            axis: args.axis === undefined ? [0, 0, 1] : asPoint3(args.axis, '旋转轴 axis'),
            totalAngle: args.totalAngle ?? 360,
          }),
      count: args.count,
      options: {
        copySupports: args.copySupports !== false,
        copyLoads: args.copyLoads !== false,
      },
    }
  }

  return defineTool({
    name: 'struct.array_members',
    impact: 'reversible',
    description:
      '**阵列**构件：按线性方向或圆形角度生成 count 份**新 id** 副本（原件不动）。' +
      'count 是**副本份数，不含原件**（count=3 → 原件 1 份 + 副本 3 份）；上限 **200**。' +
      '线性：direction（单位向量，缺省 [1,0,0]）+ spacing（米，第 k 份偏移 spacing×k）；' +
      '圆形：center（缺省原点）+ axis（缺省 [0,0,1]）+ totalAngle（度，缺省 360），' +
      '角度步长 = totalAngle / count，即总角度从原件位置到最后一个副本。' +
      '每份副本完整复制构件及支座 / 荷载条目（copySupports / copyLoads 缺省 true，进入同一荷载样式）。' +
      '整批**一条命令 = 一步撤销**；失败整批回滚；旧求解结果会过期。' +
      '不阵列刚性连接；"沿路径 / 曲线"的阵列不做。',
    parameters: {
      memberIds: {
        type: 'array',
        required: true,
        items: { type: 'number', integer: true },
        description: '要阵列的构件 id 数组（正整数、非空、不重复）',
      },
      kind: {
        type: 'string',
        required: true,
        enum: ['linear', 'circular'],
        description: 'linear（线性：direction + spacing）/ circular（圆形：center + axis + totalAngle）',
      },
      count: {
        type: 'number',
        integer: true,
        required: true,
        description: '副本份数（**不含原件**；1–200）',
      },
      direction: OPTIONAL_POINT_PARAM(
        '线性阵列方向 [dx,dy,dz]（任意非零向量，内部归一化；缺省 [1,0,0] = +X）',
      ),
      spacing: { type: 'number', description: '线性阵列间距（米，可为负 = 反方向；缺省 1；不能为 0）' },
      center: OPTIONAL_POINT_PARAM('圆形阵列中心 [x,y,z]（米；缺省 [0,0,0]）'),
      axis: OPTIONAL_POINT_PARAM('圆形阵列旋转轴 [ax,ay,az]（任意非零向量；缺省 [0,0,1] = 竖轴）'),
      totalAngle: { type: 'number', description: '圆形阵列总角度（度，缺省 360；步长 = totalAngle / count）' },
      copySupports: COPY_OPTION_PARAMS.copySupports,
      copyLoads: COPY_OPTION_PARAMS.copyLoads,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...EDIT_SUMMARY_FIELDS, ...ARRAY_COUNT_FIELDS },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已生成 ${String(value.counts.copies)} 份副本` +
            `（${args.kind === 'linear' ? '线性' : '圆形'}，${copyCountsText(value.counts)}）；${value.note}`,
        },
      ],
    },
    preview(args) {
      let payload
      try {
        payload = buildPayload(args)
      } catch (error) {
        return {
          target: '阵列构件',
          changes: [{ field: '参数', to: messageOf(error) }],
          warning: '参数不完整：本工具不会凭空生成副本。请补齐 memberIds / kind / count。',
        }
      }
      const document = documentOf(deps)
      if (document === undefined) return undefined
      try {
        const preview = previewArray(document, payload)
        return {
          target: transformTargetLabel(document, args.memberIds),
          changes: [
            {
              field: '阵列',
              to:
                payload.kind === 'linear'
                  ? `线性：方向 [${payload.direction
                      ?.map((value) => String(Number(value.toPrecision(6))))
                      .join(', ')}]，间距 ${String(payload.spacing)} m`
                  : `圆形：中心 [${payload.center
                      ?.map((value) => String(Number(value.toPrecision(6))))
                      .join(', ')}]，轴 [${payload.axis
                      ?.map((value) => String(Number(value.toPrecision(6))))
                      .join(', ')}]，总角度 ${String(payload.totalAngle)}°`,
            },
            { field: '副本份数', to: `${String(payload.count)} 份（不含原件）` },
            { field: '影响', to: copyCountsText(preview.counts) },
          ],
          impact:
            `将生成 ${String(payload.count)} 份副本（${copyCountsText(preview.counts)}）；` +
            '整批一条命令 = 一步撤销；现有求解结果将标记过期',
          ...(preview.blocked.length === 0
            ? {}
            : {
                warning:
                  `应用会被拒绝：${preview.blocked[0]?.message ?? '阵列后文档会新出现 error'}。` +
                  '请改方向 / 间距 / 角度 / 目标集合。',
              }),
        }
      } catch (error) {
        return {
          target: transformTargetLabel(document, args.memberIds),
          changes: [{ field: '参数', to: messageOf(error) }],
          warning: '参数或目标非法：修正后再调用，不要重试同一个调用。',
        }
      }
    },
    execute(args) {
      const payload = buildPayload(args)
      const { value, recorded, session } = runEdit(
        deps,
        () => `${args.kind === 'linear' ? '线性阵列' : '圆形阵列'} ${String(args.count)} 个副本`,
        (analysis) => arrayRequest(analysis, payload),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) {
        throw new ToolDomainError('阵列被拒绝：看 issues 里的原因（未知 id / 数量超限 / 参数非法 / 新引入文档 error）。')
      }
      const analysis = requireAnalysis(deps)
      return {
        ...summarize(analysis, session, {
          changed: value.counts.members + value.counts.links + value.counts.supports + value.counts.loads,
          ids: [...args.memberIds],
          fields: ['members', 'links', 'supports', 'patterns', 'nextId'],
          recorded,
          note:
            `已生成 ${String(value.counts.copies)} 份副本（${args.kind === 'linear' ? '线性' : '圆形'}）` +
            `，${copyCountsText(value.counts)}`,
        }),
        counts: value.counts,
      }
    },
  })
}

/**
 * 镜像复制工具（P7.11）：按平面反射生成**新 id** 副本，原件不动。
 *
 * 与 `struct.copy_members` 的分工：复制回答"再放一份相同的东西"，镜像复制回答
 * "放一份**反射**的副本"。手性只在副本上处理（frame 交换 i/j、surface 反转
 * 角点序、solid 拒绝），非双对称截面给 warning 而不是假装镜像正确。
 */
function mirrorMembersTool(deps: StructEditToolDeps): ToolDescriptor {
  const buildPayload = (args: {
    readonly memberIds: readonly number[]
    readonly linkIds?: readonly number[]
    readonly plane: { readonly point: readonly number[]; readonly normal: readonly number[] }
    readonly copySupports?: boolean
    readonly copyLoads?: boolean
    readonly addToGroups?: boolean
  }) => {
    if (!Array.isArray(args.memberIds) || args.memberIds.length === 0) {
      throw new ToolDomainError(
        'memberIds 不能为空：镜像复制必须给出至少一个构件 id（用 struct.get_document 查真实 id）。',
      )
    }
    const point = asPoint3(args.plane?.point, '镜像平面 plane.point')
    const normal = asPoint3(args.plane?.normal, '镜像平面 plane.normal')
    if (normal[0] === 0 && normal[1] === 0 && normal[2] === 0) {
      throw new ToolDomainError(
        '镜像平面的法向 plane.normal 不能是零向量：没有确定的镜像面。' +
          'X=0 / Y=0 / Z=0 请分别写 [1,0,0] / [0,1,0] / [0,0,1]。',
      )
    }
    return {
      targets: {
        memberIds: [...args.memberIds],
        ...(Array.isArray(args.linkIds) && args.linkIds.length > 0
          ? { linkIds: [...args.linkIds] }
          : {}),
      },
      plane: { point, normal },
      options: {
        copySupports: args.copySupports !== false,
        copyLoads: args.copyLoads !== false,
        addToGroups: args.addToGroups === true,
      },
    }
  }

  return defineTool({
    name: 'struct.mirror_copy',
    impact: 'reversible',
    description:
      '**镜像复制**：按平面反射生成**新 id** 副本，**原件不动**（镜像只作为复制方式；' +
      '不做原地镜像——要移动原件请用 struct.translate_members）。' +
      'plane = { point:[x,y,z], normal:[nx,ny,nz] }：平面过 point、法向任意非零向量（内部归一化）；' +
      'X=0 / Y=0 / Z=0 分别写 normal [1,0,0] / [0,1,0] / [0,0,1]、point [0,0,0]。' +
      '**手性处理只作用于副本**：框架交换 i/j（points 反序，端部释放 / 刚臂偏移 / 塑性铰跟着换端，' +
      '变截面桩号反序，beta 保持）；面反转角点顺序（保持右手系与法向）；' +
      '**体块（solid）显式拒绝**（反射让 Jacobian 变负，v1 不支持实体镜像复制）。' +
      '**非双对称截面**（槽钢 / 角钢 / T 形 / Z 形 / 多边形 / 组合截面 / 不等翼缘 H 型）' +
      '给 warning：副本仍引用原截面、形状未被镜像，建议新建镜像截面定义——不要假装镜像正确。' +
      'copySupports / copyLoads 缺省 **true**（锚在副本构件端的支座 / 引用副本构件的荷载条目复制到' +
      '同一荷载样式；锚在构件端的条目跟着换端，三角面等无法换端的条目跳过并计数）；' +
      'addToGroups 缺省 **false**。一条命令 = 一步撤销；失败整条回滚；旧求解结果会过期。',
    parameters: {
      memberIds: {
        type: 'array',
        required: true,
        items: { type: 'number', integer: true },
        description: '要镜像复制的构件 id 数组（正整数、非空、不重复；用 struct.get_document 查）',
      },
      linkIds: {
        type: 'array',
        items: { type: 'number', integer: true },
        description: '可选：一起镜像复制的半刚性连接 id（只有两端都落在副本几何内才复制）',
      },
      plane: {
        type: 'object',
        required: true,
        properties: {
          point: {
            type: 'array',
            required: true,
            items: { type: 'number' },
            description: '平面上一点 [x,y,z]（米，全局坐标）；X=0 / Y=0 / Z=0 写 [0,0,0]',
          },
          normal: {
            type: 'array',
            required: true,
            items: { type: 'number' },
            description:
              '平面法向 [nx,ny,nz]（任意非零向量，内部归一化）；X=0 / Y=0 / Z=0 写 [1,0,0] / [0,1,0] / [0,0,1]',
          },
        },
        description: '镜像平面 { point, normal }',
      },
      copySupports: COPY_OPTION_PARAMS.copySupports,
      copyLoads: COPY_OPTION_PARAMS.copyLoads,
      addToGroups: {
        type: 'boolean',
        description: '副本加入原构件所在编组（缺省 false）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...EDIT_SUMMARY_FIELDS, ...MIRROR_COUNT_FIELDS },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已镜像复制 ${String(args.memberIds.length)} 个构件` +
            `（${mirrorCountsText(value.counts)}）；${value.note}`,
        },
      ],
    },
    preview(args) {
      let payload
      try {
        payload = buildPayload(args)
      } catch (error) {
        return {
          target: '镜像复制构件',
          changes: [{ field: '参数', to: messageOf(error) }],
          warning: '参数不完整：本工具不会凭空复制任何对象。请补齐 memberIds / plane。',
        }
      }
      const document = documentOf(deps)
      if (document === undefined) return undefined
      try {
        const preview = previewMirrorCopy(document, payload)
        return {
          target: transformTargetLabel(document, args.memberIds),
          changes: [
            {
              field: '镜像平面',
              to:
                `过 [${payload.plane.point.map((value) => String(Number(value.toPrecision(6)))).join(', ')}] m，` +
                `法向 [${payload.plane.normal.map((value) => String(Number(value.toPrecision(6)))).join(', ')}]`,
            },
            {
              field: '附属对象',
              to:
                `支座：${payload.options.copySupports ? '复制' : '不复制'}；` +
                `荷载：${payload.options.copyLoads ? '复制' : '不复制'}；` +
                `编组：${payload.options.addToGroups ? '加入原编组' : '不加入'}`,
            },
            { field: '影响', to: mirrorCountsText(preview.counts) },
          ],
          impact:
            `将${mirrorCountsText(preview.counts)}；新 id、原件不动；` +
            '一条命令 = 一步撤销；现有求解结果将标记过期',
          ...(preview.warnings.length === 0
            ? {}
            : { warning: preview.warnings.join(' · ') }),
          ...(preview.blocked.length === 0
            ? {}
            : {
                warning:
                  `应用会被拒绝：${preview.blocked[0]?.message ?? '镜像复制后文档会新出现 error'}。` +
                  '请改平面或目标集合。',
              }),
        }
      } catch (error) {
        return {
          target: transformTargetLabel(document, args.memberIds),
          changes: [{ field: '参数', to: messageOf(error) }],
          warning: '参数或目标非法：修正后再调用，不要重试同一个调用。',
        }
      }
    },
    execute(args) {
      const payload = buildPayload(args)
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => {
          try {
            return mirrorCommandLabel(previewMirrorCopy(previous, payload).counts)
          } catch {
            return '镜像复制构件'
          }
        },
        (analysis) => mirrorRequest(analysis, payload),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) {
        throw new ToolDomainError(
          '镜像复制被拒绝：看 issues 里的原因（未知 id / 平面非法 / 实体内镜像 / 新引入文档 error）。',
        )
      }
      const analysis = requireAnalysis(deps)
      return {
        ...summarize(analysis, session, {
          changed:
            value.counts.members + value.counts.links + value.counts.supports + value.counts.loads,
          ids: [...args.memberIds],
          fields: ['members', 'links', 'supports', 'patterns', 'nextId'],
          recorded,
          note:
            `已镜像复制 ${String(args.memberIds.length)} 个构件（${mirrorCountsText(value.counts)}）` +
            `，平面法向 [${payload.plane.normal.map((value) => String(Number(value.toPrecision(6)))).join(', ')}]`,
        }),
        counts: value.counts,
      }
    },
  })
}

/**
 * 变换目标的可读标签（`整个模型` / `构件 #1、#2 等 5 个`）。
 *
 * 预览里读不到文档时也能给出目标文本（不依赖文档），所以 id 列表就够；
 * 构件名要从文档里查，这里用 `#id` 保持"与工具参数一一对应"。
 */
function transformTargetLabel(
  document: ProjectDocumentV8 | undefined,
  ids: readonly number[] | undefined,
): string {
  if (ids === undefined) return '整个模型'
  const shown = ids.slice(0, 5).map((id) => `#${String(id)}`).join('、')
  const rest = ids.length > 5 ? ` 等 ${String(ids.length)} 个` : ''
  const missing = document === undefined
    ? []
    : ids.filter((id) => (document.members ?? []).every((member) => member.id !== id))
  return missing.length === 0
    ? `构件 ${shown}${rest}`
    : `构件 ${shown}${rest}（其中 ${String(missing.length)} 个不在文档中）`
}

/* ────────────────────────────── 荷载编辑 ────────────────────────────── */

/** 节点荷载 / 强制位移上**已删除的位置字段**（ADR-0057：它们只锚 joint）。 */
const REMOVED_NODAL_LOAD_POSITION_KEYS = ['member', 'end', 'at', 'position', 'positions'] as const

/**
 * 节点荷载 / 强制位移的锚点检查：**只接受 `joint`**（ADR-0057 §1 / §9）。
 *
 * 为什么显式报错而不是"换算出 joint"：`member + end` 是"文档层没有节点实体"
 * 时代的妥协。v7 的 joint 是持久身份，换算出的端点在构件改几何 / 被拆分后
 * 会悄悄漂移；而且节点荷载**没有位置概念**——它作用在节点上，不是构件上的
 * 某个点。软接受会让用户以为"加在梁端"是一个稳定引用，实际上每次读都不同。
 *
 * 旧字段出现在请求里就整条拒绝，并指出改成 `{"kind":"nodal","joint":3,...}`。
 * 其它荷载（线 / 面 / 温度 / 应变）仍然按构件锚定，不受影响。
 */
function loadWithJointOf(
  _analysis: StructAnalysisService,
  load: Record<string, unknown>,
): Record<string, unknown> {
  const kind = load['kind']
  if (kind !== 'nodal' && kind !== 'displacement') return load
  const removed = REMOVED_NODAL_LOAD_POSITION_KEYS.filter((key) => load[key] !== undefined)
  if (removed.length > 0) {
    throw new ToolDomainError(
      `${kind === 'nodal' ? '节点荷载' : '强制位移'}没有位置概念：不接受 ` +
        `${removed.map((key) => JSON.stringify(key)).join(' / ')}。` +
        '它只锚在**节点**上，请改用 {"kind":"…","joint":3,…}（先用 struct.list_joints 查 joint id）。' +
        '要作用在构件跨内，请先把构件在该位置打断（struct.add_span_point_load 或断裂节点工具），' +
        '再用节点荷载表达。',
    )
  }
  if (load['joint'] === undefined) {
    throw new ToolDomainError(
      `${kind === 'nodal' ? '节点荷载' : '强制位移'}必须给 joint（节点 id）：` +
        '它没有 member / end / at / position 这类位置字段。' +
        '先用 struct.list_joints 查目标节点，再写 {"joint":3,…}。',
    )
  }
  return load
}

/**
 * 新 AI 写入的面荷载导荷策略（ADR-0077 §1）。
 *
 * 旧文档继续按缺省（只导荷面 → frames + auto）读，但 AI 的"新增 / 显式改
 * transfer"属于新写入：到框架必须明确 one-way / two-way；只导荷面如果不写
 * transfer 会落到 frames + auto，也必须显式给出目标 / 分布，不能靠旧默认蒙混。
 * 返回 `undefined` 表示可放行；其它情况返回可操作原因。
 */
function surfaceTransferWriteIssue(
  document: ProjectDocumentV8,
  load: Record<string, unknown>,
): string | undefined {
  if (load['kind'] !== 'surface') return undefined
  const rawTransfer = load['transfer']
  const memberId = load['member']
  const member =
    typeof memberId === 'number'
      ? document.members.find((candidate) => candidate.id === memberId)
      : undefined
  if (rawTransfer === undefined) {
    if (member?.kind === 'surface' && member?.surface?.behavior === 'none') {
      return (
        "该面是只导荷虚面（surface.behavior='none'）：不写 transfer 时派生默认会到框架 + auto。" +
        "新 AI 写入必须显式给出 transfer: { target:'frames', distribution:'one-way' | 'two-way' }" +
        "（或 target:'joints'）；auto 只用于旧文档兼容。"
      )
    }
    return undefined
  }
  if (typeof rawTransfer !== 'object' || rawTransfer === null || Array.isArray(rawTransfer)) {
    // 形状错误交给 store / 文档校验给出字段级原因，这里不重复猜。
    return undefined
  }
  const record = rawTransfer as Record<string, unknown>
  if (record['target'] !== 'frames') return undefined
  const distribution = record['distribution']
  if (distribution === 'one-way' || distribution === 'two-way') return undefined
  return (
    "面荷载 transfer.target='frames' 必须显式给出 distribution='one-way' 或 'two-way'：" +
    'auto 只用于旧文档兼容，新 AI 写入不接受 auto 或缺省。' +
    '请改成 { target:"frames", distribution:"one-way" | "two-way" }。'
  )
}

function addLoadTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_load',
    impact: 'reversible',
    description:
      '在指定荷载样式末尾**追加一条荷载**（nodal / line / surface / temperature / strain / ' +
      'displacement 六种 Load 联合）。字段与校验同 POST /api/struct/loads 的 add；' +
      '返回新 loadIndex（荷载没有全局 id，按下标寻址）。一次调用 = 1 步历史。' +
      '**节点荷载 / 强制位移只接受 joint**（节点 id）：它们没有位置概念，' +
      '给 member / end / at / position 会被显式拒绝。' +
      '面荷载的 transfer 按 ADR-0077：到框架必须显式 one-way / two-way（auto 只用于旧文档兼容）；' +
      '只导荷虚面不写 transfer 会落到 frames + auto，新写入也要求显式目标 / 分布。' +
      '温度 / 应变荷载可用 ignored=true 显式忽略（不参与计算，文档校验 warning；不会禁用设计验算），' +
      '但不要把 ignored 当作修复字段错误的通用手段。' +
      '写之前先用 struct.list_loads 确认 patternId、用 struct.list_joints 确认 joint id。',
    parameters: {
      patternId: { type: 'number', integer: true, required: true, description: '荷载样式 id' },
      load: LOAD_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          patternId: { type: 'number', required: true },
          loadIndex: { type: 'number', required: true },
          kind: { type: 'string', required: true },
          canUndo: { type: 'boolean', required: true },
          recorded: { type: 'boolean', required: true },
          members: { type: 'number', required: true },
          resultStale: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text: `已在样式 #${value.patternId} 添加 ${value.kind} 荷载（下标 ${value.loadIndex}）；${value.note}`,
        },
      ],
    },
    execute(args) {
      // 参数 schema 把 load 声明为"对象"（六种联合无法在 DSL 里穷举），真实
      // 形状/语义由 `loadsRequest` 的 `readLoadPayload` + store.assertLoad 校验；
      // 这里的断言只是把已是对象的参数交给同一条校验入口，不绕过检查。
      const load = args.load as unknown as Load
      const kind = typeof load.kind === 'string' ? load.kind : 'load'
      const { value, recorded, session } = runEdit(
        deps,
        (previous) =>
          describeOperation('/api/struct/loads', { action: 'add', load: args.load }, previous),
        (analysis) => {
          const nextLoad = loadWithJointOf(
            analysis,
            args.load as unknown as Record<string, unknown>,
          )
          const transferIssue = surfaceTransferWriteIssue(analysis.document(), nextLoad)
          if (transferIssue !== undefined) throw new ToolDomainError(transferIssue)
          return loadsRequest(analysis, {
            action: 'add',
            patternId: args.patternId,
            load: nextLoad as unknown as Load,
          })
        },
        (result) => (result.ok ? '' : `${result.error.field}：${result.error.message}（${result.error.code}）`),
      )
      if (!value.ok) throw new ToolDomainError('添加荷载被拒绝。')
      // `loadsRequest` 也承载 apply / apply-span-point（P6.5 / P6.6）；本工具只发 add。
      if (value.action === 'apply' || value.action === 'apply-span-point') {
        throw new ToolDomainError('添加荷载被拒绝：服务端返回了非 add 动作。')
      }
      const analysis = requireAnalysis(deps)
      const state = session.historyState()
      return {
        patternId: value.patternId,
        loadIndex: value.loadIndex,
        kind,
        canUndo: state.canUndo,
        recorded,
        members: memberCountOf(analysis),
        resultStale: resultStaleOf(analysis),
        note: recorded
          ? `已添加一条 ${kind} 荷载（下标 ${value.loadIndex}）；已记 1 步历史（可撤销）`
          : '文档没有变化，未记历史',
      }
    },
  })
}

function updateLoadTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_load',
    impact: 'reversible',
    description:
      '修改一条既有荷载（补丁语义）：只给要改的字段，缺键保持原值；用 clear 删除可选字段' +
      '（例如 clear:["transfer"] 清回旧文档默认）。**不能改 kind**（要换类型请 remove_load 后 add_load）。' +
      '面荷载的 transfer 形状与 add_load 相同；到框架必须显式 one-way / two-way，' +
      'auto 只用于旧文档兼容。先 struct.list_loads 取 patternId + loadIndex；' +
      '温度 / 应变荷载可用 ignored=true / false 切换显式忽略，或用 clear:["ignored"] 清除；' +
      '一次调用 = 1 步历史，可撤销。',
    parameters: {
      patternId: { type: 'number', integer: true, required: true, description: '荷载样式 id' },
      loadIndex: {
        type: 'number',
        integer: true,
        minimum: 0,
        required: true,
        description: '荷载在样式 loads 数组里的下标（从 0 开始）',
      },
      load: LOAD_PATCH_PARAM,
      clear: {
        type: 'array' as const,
        items: { type: 'string' as const },
        description:
          '要删除的可选字段名（如 ["transfer"]），等价于 HTTP 更新里的 null；' +
          '与 load 补丁同键时拒绝（避免以哪个为准的歧义）。',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          patternId: { type: 'number', required: true },
          loadIndex: { type: 'number', required: true },
          kind: { type: 'string', required: true },
          fields: {
            type: 'array',
            required: true,
            items: { type: 'string' },
          },
          canUndo: { type: 'boolean', required: true },
          recorded: { type: 'boolean', required: true },
          members: { type: 'number', required: true },
          resultStale: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已更新样式 #${value.patternId} 下标 ${value.loadIndex} 的 ${value.kind} 荷载` +
            `（字段：${value.fields.join('、') || '无'}）；${value.note}`,
        },
      ],
    },
    execute(args) {
      const patch = args.load as unknown as Record<string, unknown>
      if (Object.hasOwn(patch, 'kind')) {
        throw new ToolDomainError(
          '荷载的 kind 不可修改：要换荷载类型请先 struct.remove_load，再 struct.add_load 一条新类型的荷载。',
        )
      }
      const clear = Array.isArray(args.clear) ? args.clear : []
      if (clear.includes('kind')) {
        throw new ToolDomainError('不能清除荷载的 kind（必填字段）；要换类型请 remove_load 后 add_load。')
      }
      const conflicts = clear.filter((key) => Object.hasOwn(patch, key))
      if (conflicts.length > 0) {
        throw new ToolDomainError(
          `clear 与 load 补丁同时给了 ${conflicts.join('、')}：无法判断要删除还是写入，请只保留一种。`,
        )
      }
      const fields = [...new Set([...Object.keys(patch), ...clear])]
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => {
          const pattern = previous.patterns.find((candidate) => candidate.id === args.patternId)
          const existing = pattern?.loads[args.loadIndex]
          return describeOperation(
            '/api/struct/loads',
            {
              action: 'update',
              patternId: args.patternId,
              loadIndex: args.loadIndex,
              load:
                existing !== null && typeof existing === 'object'
                  ? { ...(existing as unknown as Record<string, unknown>), ...patch }
                  : patch,
            },
            previous,
          )
        },
        (analysis) => {
          const document = analysis.document()
          const pattern = document.patterns.find((candidate) => candidate.id === args.patternId)
          if (pattern === undefined) {
            throw new ToolDomainError(
              `荷载样式 #${String(args.patternId)} 不存在：先用 struct.list_loads 确认 patternId。`,
            )
          }
          const loads = Array.isArray(pattern.loads) ? pattern.loads : []
          const existing = loads[args.loadIndex]
          if (existing === undefined || existing === null || typeof existing !== 'object') {
            throw new ToolDomainError(
              `荷载下标 ${String(args.loadIndex)} 越界（样式 #${String(args.patternId)} 共 ${String(loads.length)} 条）：` +
                '先用 struct.list_loads 取当前下标，不要缓存旧下标。',
            )
          }
          if (
            patch['kind'] !== undefined &&
            patch['kind'] !== (existing as unknown as Record<string, unknown>)['kind']
          ) {
            throw new ToolDomainError(
              '荷载的 kind 不可修改：要换荷载类型请先 remove_load，再 add_load 一条新类型的荷载。',
            )
          }
          const merged: Record<string, unknown> = {
            ...(existing as unknown as Record<string, unknown>),
            ...patch,
          }
          for (const key of clear) delete merged[key]
          const nextLoad = loadWithJointOf(analysis, merged)
          // 只有**显式改 transfer** 才按新写入要求显式 one-way / two-way；
          // 改其它字段或 clear:["transfer"] 时旧文档默认继续保留。
          if (Object.hasOwn(patch, 'transfer')) {
            const transferIssue = surfaceTransferWriteIssue(document, nextLoad)
            if (transferIssue !== undefined) throw new ToolDomainError(transferIssue)
          }
          return loadsRequest(analysis, {
            action: 'update',
            patternId: args.patternId,
            loadIndex: args.loadIndex,
            load: nextLoad as unknown as Load,
          })
        },
        (result) =>
          result.ok ? '' : `${result.error.field}：${result.error.message}（${result.error.code}）`,
      )
      if (!value.ok) throw new ToolDomainError('更新荷载被拒绝。')
      if (value.action === 'apply' || value.action === 'apply-span-point') {
        throw new ToolDomainError('更新荷载被拒绝：服务端返回了非 update 动作。')
      }
      const analysis = requireAnalysis(deps)
      const state = session.historyState()
      const kind =
        analysis.document().patterns.find((candidate) => candidate.id === args.patternId)
          ?.loads[args.loadIndex]?.kind ?? 'load'
      return {
        patternId: value.patternId,
        loadIndex: value.loadIndex,
        kind,
        fields,
        canUndo: state.canUndo,
        recorded,
        members: memberCountOf(analysis),
        resultStale: resultStaleOf(analysis),
        note: recorded
          ? `已更新一条 ${kind} 荷载（下标 ${value.loadIndex}）；已记 1 步历史（可撤销）`
          : '文档没有变化，未记历史',
      }
    },
  })
}

function addSpanPointLoadTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_span_point_load',
    impact: 'reversible',
    description:
      '在框架构件**跨内**施加集中力：位置在构件上一按比例 a/L（0–1，i→j）给出。' +
      '内核 frame3d 没有单元内点荷载，本工具按产品变通**自动在荷载位置打断构件**、' +
      '再用既有节点荷载表达 —— 打断 + 荷载是**同一事务、一步撤销**。' +
      '位置正好在端点（容差内）时不打断，直接按端部节点荷载处理；' +
      '位置已有节点（相邻构件端点 / 之前打断过）时复用该节点、不再打断。' +
      '只支持叠加：既有节点荷载没有 id，覆盖会删掉同一节点上手加的其它分量。' +
      '变截面（taper）/ segments>1 / 非框架构件会被整批拒绝（不做部分写入）。' +
      '`components` 是全局坐标下的 6 分量（N / N·m），至少一个非零。' +
      '写之前先用 struct.list_loads 确认 patternId，用 struct.list_joints / struct.get_member 确认位置。',
    parameters: {
      patternId: { type: 'number', integer: true, required: true, description: '荷载样式 id' },
      memberIds: {
        type: 'array' as const,
        required: true as const,
        items: { type: 'number' as const, integer: true },
        description: '正整数框架构件 id 数组（非空、不重复）；每个构件各打断一次（同一命令）',
      },
      at: {
        type: 'number' as const,
        required: true as const,
        description: '位置 a/L（0–1，i→j 的比例）；0 / 1 = 端点（不打断），中间值 = 打断',
      },
      components: {
        type: 'object' as const,
        required: true as const,
        properties: {
          fx: { type: 'number' as const, description: 'X 向集中力（N）' },
          fy: { type: 'number' as const, description: 'Y 向集中力（N）' },
          fz: { type: 'number' as const, description: 'Z 向集中力（N）' },
          mx: { type: 'number' as const, description: '绕 X 轴力矩（N·m）' },
          my: { type: 'number' as const, description: '绕 Y 轴力矩（N·m）' },
          mz: { type: 'number' as const, description: '绕 Z 轴力矩（N·m）' },
        },
        description: '全局坐标下的 6 个分量（N / N·m），至少一个非零',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          patternId: { type: 'number', required: true },
          applied: { type: 'number', required: true },
          split: { type: 'number', required: true },
          created: { type: 'number', required: true },
          reused: { type: 'number', required: true },
          newMemberIds: { type: 'array', required: true, items: { type: 'number' } },
          canUndo: { type: 'boolean', required: true },
          recorded: { type: 'boolean', required: true },
          members: { type: 'number', required: true },
          resultStale: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已在 ${String(value.applied)} 个位置施加跨内集中力` +
            `（打断 ${String(value.split)} 根、新建 ${String(value.created)} 段、` +
            `复用 ${String(value.reused)} 处既有节点）；${value.note}`,
        },
      ],
    },
    execute(args) {
      const { value, recorded, session } = runEdit(
        deps,
        (previous) =>
          describeOperation(
            '/api/struct/loads',
            { action: 'apply-span-point', memberIds: args.memberIds },
            previous,
          ),
        (analysis) =>
          loadsRequest(analysis, {
            action: 'apply-span-point',
            patternId: args.patternId,
            memberIds: args.memberIds,
            at: args.at,
            components: args.components,
          }),
        (result) =>
          result.ok ? '' : `${result.error.field}：${result.error.message}（${result.error.code}）`,
      )
      if (!value.ok) throw new ToolDomainError('跨内集中力被拒绝。')
      if (value.action !== 'apply-span-point') throw new ToolDomainError('跨内集中力被拒绝。')
      const analysis = requireAnalysis(deps)
      const state = session.historyState()
      const newMemberIds = value.splits.map((split) => split.newMemberId)
      return {
        patternId: value.patternId,
        applied: value.applied,
        split: value.counts.split,
        created: value.counts.created,
        reused: value.counts.reused,
        newMemberIds,
        canUndo: state.canUndo,
        recorded,
        members: memberCountOf(analysis),
        resultStale: resultStaleOf(analysis),
        note: recorded
          ? `打断 ${String(value.counts.split)} 根构件、施加 ${String(value.applied)} 条节点荷载；` +
            '已记 1 步历史（打断 + 荷载一次撤销）' +
            (newMemberIds.length === 0 ? '' : `；新构件 ${newMemberIds.map((id) => `#${String(id)}`).join('、')}`)
          : '文档没有变化，未记历史',
      }
    },
  })
}

function removeLoadTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.remove_load',
    impact: 'reversible',
    description:
      '按「样式 id + 数组下标」删除一条荷载。删除会让后面的条目前移，不要缓存下标；' +
      '先用 struct.list_loads 取当前下标。一次调用 = 1 步历史（撤销恢复整个 loads 数组）。',
    parameters: {
      patternId: { type: 'number', integer: true, required: true, description: '荷载样式 id' },
      loadIndex: {
        type: 'number',
        integer: true,
        minimum: 0,
        required: true,
        description: '荷载在样式 loads 数组里的下标（从 0 开始）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          patternId: { type: 'number', required: true },
          loadIndex: { type: 'number', required: true },
          kind: { type: 'string', required: true },
          canUndo: { type: 'boolean', required: true },
          recorded: { type: 'boolean', required: true },
          members: { type: 'number', required: true },
          resultStale: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text: `已删除样式 #${value.patternId} 下标 ${value.loadIndex} 的 ${value.kind} 荷载；${value.note}`,
        },
      ],
    },
    execute(args) {
      let removedKind = 'load'
      const { value, recorded, session } = runEdit(
        deps,
        (previous) => {
          const pattern = previous.patterns.find((candidate) => candidate.id === args.patternId)
          const load = pattern?.loads[args.loadIndex]
          removedKind = typeof load?.kind === 'string' ? load.kind : 'load'
          return `删除荷载（${removedKind}）`
        },
        (analysis) =>
          loadsRequest(analysis, {
            action: 'remove',
            patternId: args.patternId,
            loadIndex: args.loadIndex,
          }),
        (result) =>
          result.ok ? '' : `${result.error.field}：${result.error.message}（${result.error.code}）`,
      )
      if (!value.ok) throw new ToolDomainError('删除荷载被拒绝。')
      if (value.action === 'apply' || value.action === 'apply-span-point') {
        throw new ToolDomainError('删除荷载被拒绝：服务端返回了非 remove 动作。')
      }
      const analysis = requireAnalysis(deps)
      const state = session.historyState()
      return {
        patternId: value.patternId,
        loadIndex: value.loadIndex,
        kind: removedKind,
        canUndo: state.canUndo,
        recorded,
        members: memberCountOf(analysis),
        resultStale: resultStaleOf(analysis),
        note: recorded
          ? `已删除一条 ${removedKind} 荷载；已记 1 步历史（可撤销）`
          : '文档没有变化，未记历史',
      }
    },
  })
}

/* ────────────────────────────── 撤销 / 重做 ────────────────────────────── */

/** 把 undoRequest / redoRequest 的结果翻成工具结果（失败抛领域错误）。 */
function historyToolResult(attempt: HistoryAttempt): {
  readonly direction: 'undo' | 'redo'
  readonly label: string
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly members: number
  readonly note: string
} {
  if (!attempt.ok) throw new ToolDomainError(attempt.error.message)
  return {
    direction: attempt.direction,
    label: attempt.label,
    canUndo: attempt.canUndo,
    canRedo: attempt.canRedo,
    members: attempt.members,
    note:
      `${attempt.direction === 'undo' ? '已撤销' : '已重做'}「${attempt.label}」；` +
      `撤销栈 ${attempt.canUndo ? '仍有内容' : '已空'}，重做栈 ${attempt.canRedo ? '有内容' : '空'}。` +
      '结果是否可用仍按 inputHash 判定（对应当时文档则恢复，否则显示过期）。',
  }
}

function undoRedoTool(deps: StructEditToolDeps, direction: 'undo' | 'redo'): ToolDescriptor {
  return defineTool({
    name: direction === 'undo' ? 'struct.undo' : 'struct.redo',
    impact: 'reversible',
    description:
      (direction === 'undo'
        ? '撤销**应用内历史**的最近一步（与 Ctrl+Z 是同一份服务端历史，不是另一套栈）。'
        : '重做**应用内历史**的最近一步（与 Ctrl+Y / Ctrl+Shift+Z 是同一份服务端历史）。') +
      '返回被撤销 / 重做的那一步的中文标签与两栈状态；没有可执行的一步或模型锁定时显式失败。' +
      (direction === 'undo'
        ? '注意：撤销 / 重做本身不产生新的历史步。'
        : ''),
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          direction: { type: 'string', required: true, enum: ['undo', 'redo'] },
          label: { type: 'string', required: true, description: '被撤销 / 重做的那一步（中文）' },
          canUndo: { type: 'boolean', required: true },
          canRedo: { type: 'boolean', required: true },
          members: { type: 'number', required: true, description: '恢复后的构件数' },
          note: { type: 'string', required: true },
        },
      },
      render: (args, value) => [{ type: 'text', text: value.note }],
    },
    execute() {
      const { analysis, session } = requireEditable(deps)
      const attempt =
        direction === 'undo'
          ? undoRequest(analysis, session, { locked: session.locked })
          : redoRequest(analysis, session, { locked: session.locked })
      return historyToolResult(attempt)
    },
  })
}

/* ────────────────────────────── 组装 ────────────────────────────── */

/**
 * 组装编辑类工具表。
 *
 * 顺序稳定（与结构工具表插件同一理由：工具定义变动会让模型侧 KV 缓存从第一个
 * 变化的 schema token 起失效）。**只读的两个在前**，让模型先看到"怎么查"，
 * 再看到"怎么改"。
 */
export function structEditTools(deps: StructEditToolDeps): readonly ToolDescriptor[] {
  return [
    getMemberTool(deps),
    listJointsTool(deps),
    listLoadsTool(deps),
    moveJointTool(deps),
    translateMembersTool(deps),
    rotateMembersTool(deps),
    copyMembersTool(deps),
    arrayMembersTool(deps),
    mirrorMembersTool(deps),
    updateMemberTool(deps),
    updateMembersTool(deps),
    updateSurfaceMemberTool(deps),
    deleteMembersTool(deps),
    addMemberTool(deps),
    addSurfaceMemberTool(deps),
    addSolidMemberTool(deps),
    addCableMemberTool(deps),
    addJointTool(deps),
    deleteJointTool(deps),
    deleteJointsTool(deps),
    setJointSupportTool(deps),
    setJointCsysTool(deps),
    setJointMassTool(deps),
    renameJointTool(deps),
    joinJointsTool(deps),
    splitJointTool(deps),
    addLinkTool(deps),
    updateLinkTool(deps),
    deleteLinkTool(deps),
    addRigidLinkTool(deps),
    updateRigidLinkTool(deps),
    deleteRigidLinkTool(deps),
    addLoadTool(deps),
    updateLoadTool(deps),
    addSpanPointLoadTool(deps),
    removeLoadTool(deps),
    undoRedoTool(deps, 'undo'),
    undoRedoTool(deps, 'redo'),
  ]
}

/** 工具名清单（宿主登记与验收脚本对账用；顺序与 {@link structEditTools} 相同）。 */
export const STRUCT_EDIT_TOOL_NAMES = [
  'struct.get_member',
  'struct.list_joints',
  'struct.list_loads',
  'struct.move_joint',
  'struct.translate_members',
  'struct.rotate_members',
  'struct.copy_members',
  'struct.array_members',
  'struct.mirror_copy',
  'struct.update_member',
  'struct.update_members',
  'struct.update_surface_member',
  'struct.delete_members',
  'struct.add_member',
  'struct.add_surface_member',
  'struct.add_solid_member',
  'struct.add_cable_member',
  'struct.add_joint',
  'struct.delete_joint',
  'struct.delete_joints',
  'struct.set_joint_support',
  'struct.set_joint_csys',
  'struct.set_joint_mass',
  'struct.add_link',
  'struct.update_link',
  'struct.delete_link',
  'struct.add_rigid_link',
  'struct.update_rigid_link',
  'struct.delete_rigid_link',
  'struct.add_load',
  'struct.update_load',
  'struct.add_span_point_load',
  'struct.remove_load',
  'struct.undo',
  'struct.redo',
] as const
