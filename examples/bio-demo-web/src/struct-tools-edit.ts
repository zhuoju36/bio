/**
 * **结构编辑类 AI 工具**（构件 / 荷载 / 撤销 / 重做）——服务端执行。
 *
 * ## 为什么这组工具不放进 `@zhuoju36/bio-plugin-struct-tools`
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

import { defineTool } from '@zhuoju36/bio-sdk'
import type { ToolDescriptor } from '@zhuoju36/bio-sdk'
import type { Load, Point3, ProjectDocument } from '@zhuoju36/bio-struct-analysis'
import {
  loadsRequest,
  loadsSnapshot,
} from '@zhuoju36/bio-plugin-struct-workbench'
import type { StructAnalysisService } from '@zhuoju36/bio-plugin-struct-workbench'

import type { DocumentSession } from './current-document.ts'
import {
  memberReferencesRequest,
  membersBatchRemoveRequest,
  membersBatchUpdateRequest,
  membersRequest,
  nodesRequest,
  transformRequest,
  unknownMemberUpdateFields,
  MEMBER_UPDATE_FIELDS,
} from './struct-edit.ts'
import { previewTransform, transformCommandLabel } from '@zhuoju36/bio-struct-model'
import type { StructEditIssue, StructEditResult } from './struct-edit.ts'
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
class ToolDomainError extends Error {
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
 */
function runEdit<T extends { readonly ok: boolean }>(
  deps: StructEditToolDeps,
  label: string | ((previous: ProjectDocument) => string),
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
function resultStaleOf(analysis: StructAnalysisService): boolean {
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
    description: '涉及的构件 id（荷载工具为空数组）',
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
    '不支持的字段会被明确拒绝（不会静默忽略）。',
  properties: {
    kind: { type: 'string' as const, enum: ['frame' as const], description: '构件种类；点画只支持 frame' },
    points: {
      type: 'array' as const,
      items: { type: 'array' as const, items: { type: 'number' as const } },
      description: '两个端点坐标 [[x,y,z],[x,y,z]]（米）',
    },
    sectionId: { type: 'number' as const, integer: true, description: '截面定义 id（必须是文档里已有的）' },
    materialId: { type: 'number' as const, integer: true, description: '材料定义 id（必须是文档里已有的）' },
    name: { type: 'string' as const, description: '构件名称；null 清空' },
    beta: { type: 'number' as const, description: '方位角（弧度）；null 清空' },
    segments: {
      type: 'number' as const,
      integer: true,
      minimum: 1,
      description: '细分段数（1 = 不细分，写入时会归一成缺省）',
    },
    releases: {
      type: 'object' as const,
      properties: {
        i: {
          type: 'array' as const,
          items: { type: 'string' as const, enum: ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'] },
          description: 'i 端释放的自由度',
        },
        j: {
          type: 'array' as const,
          items: { type: 'string' as const, enum: ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'] },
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

const LOAD_PARAM = {
  type: 'object' as const,
  required: true as const,
  properties: {},
  description:
    '文档层 Load 对象（联合类型，按 kind 区分）：nodal / line / surface / temperature / ' +
    'strain / displacement。字段与 POST /api/struct/loads 的 load 完全一致；' +
    '例如 {"kind":"line","member":1,"direction":"local-z","q":-10000}。' +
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

/** 读当前文档；读不到时返回 `undefined`（预览 / 错误消息用，不抛给渲染路径）。 */
function documentOf(deps: StructEditToolDeps): ProjectDocument | undefined {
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
        description: '平移的构件控制点引用数（points / corners / vertices 每处计 1）',
      },
      links: { type: 'number' as const, required: true as const, description: '端点被平移的连接数' },
      rigidLinks: { type: 'number' as const, required: true as const, description: '端点被平移的刚性连接数' },
      isolatedNodes: { type: 'number' as const, required: true as const, description: '被平移的孤立节点数' },
      // 下面四项只在走 P7.9 节点簇语义（`mode` / `struct.rotate_members`）时给出：
      // 旧的"只改这些构件"平移没有共享节点概念，不能凭空报 0。
      joints: { type: 'number' as const, description: '坐标真的变了的节点簇数（mode 变换时给出）' },
      groupRefs: { type: 'number' as const, description: '被重写的组节点引用数（mode 变换时给出）' },
      splitNodes: { type: 'number' as const, description: '被拆开的共享节点数（mode 变换时给出）' },
      mergedNodes: { type: 'number' as const, description: '与已有节点重合而合并的节点数（mode 变换时给出）' },
    },
  },
} as const

function listJointsTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.list_joints',
    impact: 'read',
    description:
      '列出文档级**节点（joint）**：每个坐标 + 引用它的对象（构件端点 / 角点 / 顶点、' +
      '连接、刚性连接、孤立节点）+ 锚在该节点上的支座与节点荷载。' +
      '节点是**坐标簇**、不是实体：移动一个节点会同时移动所有引用对象，' +
      '所以移动前先用本工具查准确坐标，再用 struct.move_joint。' +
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
                point: {
                  type: 'array',
                  required: true,
                  items: { type: 'number' },
                  description: '节点坐标 [x,y,z]（米）',
                },
                members: { type: 'array', required: true, items: { type: 'object', properties: {} } },
                links: { type: 'array', required: true, items: { type: 'object', properties: {} } },
                rigidLinks: { type: 'array', required: true, items: { type: 'object', properties: {} } },
                isolatedNodes: { type: 'array', required: true, items: { type: 'number' } },
                supports: { type: 'array', required: true, items: { type: 'object', properties: {} } },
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
                      points: 0,
                      links: joint.links.length,
                      rigidLinks: joint.rigidLinks.length,
                      isolatedNodes: joint.isolatedNodes.length,
                    }
                    return `${formatJointPoint(joint.point as Point3)}（${formatMoveCounts(counts)}` +
                      `${joint.supports.length === 0 ? '' : `、${joint.supports.length} 个支座`}` +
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
          '还没有打开项目文档：请先打开一个工作区，再查节点。',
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
          point: [joint.point[0], joint.point[1], joint.point[2]],
          members: joint.members.map((member) => ({ ...member })),
          links: joint.links.map((link) => ({ ...link, ends: [...link.ends] })),
          rigidLinks: joint.rigidLinks.map((link) => ({ ...link, ends: [...link.ends] })),
          isolatedNodes: [...joint.isolatedNodes],
          supports: joint.supports.map((support) => ({ ...support })),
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
      '读取**单个构件**的完整定义（截面 / 材料 / 端点 / beta / 释放 / 细分 / 面行为）' +
      '以及它当前被哪些支座 / 样式荷载 / 时程荷载引用。' +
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
              sectionId: { type: 'number' },
              materialId: { type: 'number' },
              beta: { type: 'number' },
              segments: { type: 'number' },
              points: {
                type: 'array',
                required: true,
                items: { type: 'array', items: { type: 'number' } },
              },
            },
          },
          references: {
            type: 'object',
            required: true,
            properties: {
              total: { type: 'number', required: true },
              supports: { type: 'array', required: true, items: { type: 'object', properties: {} } },
              patternLoads: { type: 'array', required: true, items: { type: 'object', properties: {} } },
              timeSeriesLoads: { type: 'array', required: true, items: { type: 'object', properties: {} } },
            },
          },
          sections: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: { id: { type: 'number', required: true }, name: { type: 'string', required: true } },
            },
          },
          materials: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: { id: { type: 'number', required: true }, name: { type: 'string', required: true } },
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
            `截面 #${value.member.sectionId ?? '?'} / 材料 #${value.member.materialId ?? '?'}` +
            `；被 ${value.references.total} 处引用`,
        },
      ],
    },
    execute(args) {
      const analysis = requireAnalysis(deps)
      let document: ProjectDocument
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
      return {
        member: {
          id: member.id,
          kind: member.kind,
          ...(member.name === undefined ? {} : { name: member.name }),
          ...(member.sectionId === undefined ? {} : { sectionId: member.sectionId }),
          ...(member.materialId === undefined ? {} : { materialId: member.materialId }),
          ...(member.beta === undefined ? {} : { beta: member.beta }),
          ...(member.segments === undefined ? {} : { segments: member.segments }),
          points: member.points.map((point) => [...point]),
        },
        references: {
          total: references.total,
          supports: [...references.supports],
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
      '修改**单个构件**（补丁语义）：截面 / 材料 / 名称 / 方位角 / 端部释放 / 细分段数 / ' +
      '端点 / 面行为。只给要改的字段，缺键保持原值、null 清空可选字段；' +
      '不支持的字段会显式报错。成功后恰好记 1 步历史，应用内 Ctrl+Z 可撤销。' +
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
      const unknown = unknownMemberUpdateFields(args.member)
      if (unknown.length > 0) {
        throw new ToolDomainError(
          `不支持的构件字段：${unknown.join('、')}。可用字段：${MEMBER_UPDATE_FIELDS.join('、')}；` +
            '变截面（taper）请走定义导入，不通过本工具修改。',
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

function deleteMembersTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_members',
    impact: 'reversible',
    description:
      '按 id 批量删除构件。默认**不级联**：构件仍被支座 / 样式荷载 / 时程荷载引用时' +
      '整批拒绝并列出引用（先在应用里确认，或用 cascade:true 一并删除）。' +
      '一次调用 = 1 步历史；任一失败整批回滚。删除后旧结果过期。',
    parameters: {
      ids: IDS_PARAM,
      cascade: {
        type: 'boolean',
        description:
          'true = 连同引用该构件的支座 / 样式荷载行 / 时程荷载一起删除；缺省拒绝带引用的删除',
      },
    },
    output: {
      schema: { type: 'object', properties: { ...EDIT_SUMMARY_FIELDS } },
      render: (args, value) => [
        {
          type: 'text',
          text: `已删除 ${value.changed} 个构件${args.cascade === true ? '（含引用）' : ''}；${value.note}`,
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
            ...(args.cascade === true ? { cascade: true } : {}),
          }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('批量删除被拒绝。')
      const analysis = requireAnalysis(deps)
      return summarize(analysis, session, {
        changed: recorded ? args.ids.length : 0,
        ids: [...args.ids],
        fields: ['members'],
        recorded,
        note: `已删除 ${args.ids.length} 个构件`,
      })
    },
  })
}

function addMemberTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_member',
    impact: 'reversible',
    description:
      '新建一根**框架构件**：两个端点 + 截面 id + 材料 id（可选名称 / beta / 释放 / ' +
      '细分 / 面行为按 store 支持）。端点会按 1e-6 m 容差对齐到已有节点，落点上的' +
      '孤立节点会在同一步里被取代。一次调用 = 1 步历史。' +
      '新建前请用 struct.get_document 查可用截面 / 材料 id。',
    parameters: {
      member: {
        type: 'object',
        required: true,
        description:
          '完整构件定义：{"kind":"frame","points":[[0,0,0],[6,0,0]],' +
          '"sectionId":1,"materialId":1,"name":"梁1"}。字段校验与 POST /api/struct/members 的 create 完全一致。',
        properties: {
          kind: { type: 'string', enum: ['frame'], required: true },
          points: {
            type: 'array',
            required: true,
            items: { type: 'array', items: { type: 'number' } },
            description: '两个端点坐标（米）',
          },
          sectionId: { type: 'number', integer: true, required: true },
          materialId: { type: 'number', integer: true, required: true },
          name: { type: 'string' },
          beta: { type: 'number' },
          segments: { type: 'number', integer: true, minimum: 1 },
          releases: {
            type: 'object',
            properties: {
              i: { type: 'array', items: { type: 'string', enum: ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'] } },
              j: { type: 'array', items: { type: 'string', enum: ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'] } },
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
        (analysis) => membersRequest(analysis, { action: 'create', member: args.member }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('新建构件被拒绝。')
      const analysis = requireAnalysis(deps)
      const id = value.id ?? 0
      const state = session.historyState()
      return {
        id,
        kind: 'frame',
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

/* ────────────────────────────── 几何移动 ────────────────────────────── */

/** 平移量的可读文本：`(0, 0, 1) m`（消掉浮点尾差）。 */
function formatDelta(delta: Point3): string {
  return `(${delta.map((value) => String(Number(value.toPrecision(6)))).join(', ')}) m`
}

/** 计数 → `changed`（真正改动的实体数：构件 + 连接 + 刚性连接 + 孤立节点）。 */
function changedEntitiesOf(counts: {
  readonly members: number
  readonly links: number
  readonly rigidLinks: number
  readonly isolatedNodes: number
}): number {
  return counts.members + counts.links + counts.rigidLinks + counts.isolatedNodes
}

function moveJointTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.move_joint',
    impact: 'reversible',
    description:
      '移动一个**节点（joint）**：节点是**坐标簇**，不是实体——该坐标上的所有引用对象' +
      '（构件端点 / 面角点 / 体块顶点、连接 Link、刚性连接、孤立节点）会**一起**平移；' +
      '支座与节点荷载锚在构件端点上，随构件一起移动。' +
      '先用 struct.list_joints 查准确坐标，再调用本工具；**禁止**用逐根 struct.update_member ' +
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
        target: `节点 ${formatJointPoint(joint.point)}`,
        changes: [
          { field: '平移', to: formatDelta(delta) },
          { field: '受影响', to: `${formatMoveCounts(counts)}（${counts.points} 个控制点引用）` },
        ],
        impact:
          `将平移 ${formatMoveCounts(counts)}（Δt = ${formatDelta(delta)}）；` +
          '一条命令 = 一步撤销；现有求解结果将标记过期',
        ...(joint.supports.length === 0 && joint.nodalLoads.length === 0
          ? {}
          : {
              warning:
                `该节点上锚有 ${joint.supports.length} 个支座 / ${joint.nodalLoads.length} 条节点荷载，` +
                '它们随构件端点一起移动。',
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
        isolatedNodes: 0,
      }
      return {
        ...summarize(analysis, session, {
          changed: changedEntitiesOf(counts),
          ids: affectedIds,
          fields: ['points', 'corners', 'vertices', 'positions', 'isolatedNodes'],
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
  previous: ProjectDocument,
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
      '省略 ids = 整个模型：所有构件几何 + 所有连接 Link 端点 + 所有刚性连接端点 + ' +
      '所有孤立节点一起加增量；给定 ids = 只平移这些构件的几何，连接与孤立节点不动' +
      '（缺省语义，等价于强制分离）。' +
      '给 mode 才启用 P7.9 的**节点簇语义**：auto（引用该坐标的对象全选 → 整块刚性移动；' +
      '部分选中 → 只改选中对象，共享节点被拆开并如实报数）、linked（共享坐标上的全部引用一起跟随）、' +
      'detach（只改选中对象）。此时返回值多出 joints / splitNodes / mergedNodes / groupRefs。' +
      '一条命令 = 一步撤销；移动后文档新出现零长度构件 / 连接锚点悬空时整条拒绝。' +
      '**禁止**用逐根 struct.update_member 拼整体平移（那会写出 N 步历史且无法表达逐根不同坐标）。' +
      '旧求解结果会过期。',
    parameters: {
      ids: {
        type: 'array',
        items: { type: 'number', integer: true },
        description:
          '要平移的构件 id 数组（正整数、非空、不重复）；**省略 = 整个模型**（连接 / 孤立节点一起移动）',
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
          { field: '受影响', to: `${formatMoveCounts(counts)}（${counts.points} 个控制点引用）` },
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
            fields: ['points', 'corners', 'vertices', 'positions', 'isolatedNodes'],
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
        isolatedNodes: 0,
      }
      return {
        ...summarize(analysis, session, {
          changed: changedEntitiesOf(counts),
          ids: args.ids === undefined ? [] : [...args.ids],
          fields: ['points', 'corners', 'vertices', 'positions', 'isolatedNodes'],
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
          fields: ['points', 'corners', 'vertices', 'positions', 'isolatedNodes'],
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

/**
 * 变换目标的可读标签（`整个模型` / `构件 #1、#2 等 5 个`）。
 *
 * 预览里读不到文档时也能给出目标文本（不依赖文档），所以 id 列表就够；
 * 构件名要从文档里查，这里用 `#id` 保持"与工具参数一一对应"。
 */
function transformTargetLabel(
  document: ProjectDocument | undefined,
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

function addLoadTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_load',
    impact: 'reversible',
    description:
      '在指定荷载样式末尾**追加一条荷载**（nodal / line / surface / temperature / strain / ' +
      'displacement 六种 Load 联合）。字段与校验同 POST /api/struct/loads 的 add；' +
      '返回新 loadIndex（荷载没有全局 id，按下标寻址）。一次调用 = 1 步历史。' +
      '写之前先用 struct.list_loads 确认 patternId。',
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
        (analysis) => loadsRequest(analysis, { action: 'add', patternId: args.patternId, load }),
        (result) => (result.ok ? '' : `${result.error.field}：${result.error.message}（${result.error.code}）`),
      )
      if (!value.ok) throw new ToolDomainError('添加荷载被拒绝。')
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
    updateMemberTool(deps),
    updateMembersTool(deps),
    deleteMembersTool(deps),
    addMemberTool(deps),
    addLoadTool(deps),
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
  'struct.update_member',
  'struct.update_members',
  'struct.delete_members',
  'struct.add_member',
  'struct.add_load',
  'struct.remove_load',
  'struct.undo',
  'struct.redo',
] as const
