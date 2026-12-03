/**
 * **编组与施工阶段 AI 工具**（显式编组 CRUD / 成员三态 / 按组赋值 / 阶段 CRUD）。
 *
 * ## 为什么这组工具在宿主
 *
 * 与编辑类、定义类工具同一个理由：每次写必须与**应用内撤销/重做共享同一份
 * 历史**（`DocumentSession`），而历史属于宿主。工具层只做四件事：
 *
 *  1. 把参数拼成**与 HTTP 端点同一条请求体**（`groupsRequest` /
 *     `groupBatchAssignRequest` / `stageRequest`）——成员语义、成环守卫、
 *     删除保护、阶段候选文档校验都与界面 / HTTP 完全一致，不在这里重写第二套；
 *  2. 用 `runEdit` 记**恰好一步**历史（失败 / 无变化不记）；
 *  3. 返回带 id / 计数的可读摘要，模型不必再读一遍整份文档；
 *  4. 把端点的 `issues` / `{ code, message, field }` 原样翻成领域错误，模型能看到
 *     "哪个组、哪个阶段、哪条引用"。
 *
 * ## 编组的三类成员
 *
 * 构件与连接成员存对象侧 `groupIds`（单一真相源），节点成员只能存组侧
 * `jointIds`（节点 id；v7 的节点是持久实体）。`add_group` / `assign_group` 一次
 * 调用可同时给三类；`batch_assign_group` **只作用于构件**——连接与节点逐项
 * 写进 `skipped`，不静默跳过。
 *
 * ## 施工阶段是一条工况的 `spec.stages`
 *
 * 阶段没有实体 id，按**名字**寻址（阶段结果的键）。`add_stage` 在文档还没有
 * `staged-construction` 工况时顺带创建一条；`delete_stage` 拒绝删最后一个阶段
 * （空阶段序列会让派生显式失败，要取消阶段化请删整条工况）。
 *
 * ## 引用 / 成环 / 空组
 *
 * - 成环：`update_group` 改 `parentId` 由 store 的 `#assertNoCycle` 拒绝；
 * - 引用：删组若仍被施工阶段的 `activateGroups` / `deactivateGroups` 引用，
 *   端点拒绝（组引用悬空会让阶段静默少装构件）；
 * - 空组：`batch_assign_group` 对空组拒绝；阶段引用空组由文档校验器报
 *   `stage-group-empty`（阶段会静默少激活一批构件）。
 *
 * ## 影响面
 *
 * 全部写工具 `reversible`（改内存文档，一条 undo 可恢复）；`struct.list_groups`
 * 只读。锁定态由 `runEdit` 统一拒绝；本文件不另写锁定判断。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import type { ProjectDocument, StagedConstructionStage } from '@building-in-one/bio-struct-analysis'
import { stageRequest } from '@building-in-one/bio-plugin-struct-workbench'
import type { StageMutation, StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import type { DocumentSession } from './current-document.ts'
import { groupBatchAssignRequest, groupsRequest } from './struct-edit.ts'
import type { GroupBatchField, StructEditIssue } from './struct-edit.ts'
import { ToolDomainError, resultStaleOf, runEdit } from './struct-tools-edit.ts'
import type { StructEditToolDeps } from './struct-tools-edit.ts'

/* ────────────────────────────── 小工具 ────────────────────────────── */

/** 当前服务；未装配时给出可操作错误。 */
function requireAnalysis(deps: StructEditToolDeps): StructAnalysisService {
  const analysis = deps.analysis()
  if (analysis === undefined) {
    throw new ToolDomainError(
      '当前装配没有结构工作台（ctx.structAnalysis），无法编辑编组 / 施工阶段；' +
        '请先切到 struct profile 并打开一个工作区。',
    )
  }
  return analysis
}

function documentOf(deps: StructEditToolDeps): ProjectDocument | undefined {
  try {
    return requireAnalysis(deps).document()
  } catch {
    return undefined
  }
}

/** 结构化 issues → 一段可操作的错误文本（一次列全，不取第一条）。 */
function issuesText(issues: readonly StructEditIssue[]): string {
  return issues
    .map((candidate) => `${candidate.field}：${candidate.message}（${candidate.code}）`)
    .join('\n')
}

/** 阶段端点的失败形状（`{ code, message, field }`）→ 可操作错误文本。 */
function stageFailureText(failure: { readonly code: string; readonly message: string; readonly field: string }): string {
  return `${failure.field}：${failure.message}（${failure.code}）`;
}

/** 所有写工具共用的摘要字段。 */
const WRITE_OUTPUT_PROPERTIES = {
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
  resultStale: {
    type: 'boolean' as const,
    required: true as const,
    description: '求解结果是否已因本次编辑而过期（过期需重新 struct.run）',
  },
  note: {
    type: 'string' as const,
    required: true as const,
    description: '一句话结论（含成员 / 阶段计数与撤销路径）',
  },
} as const

interface WriteSummary {
  readonly canUndo: boolean
  readonly recorded: boolean
  readonly resultStale: boolean
  readonly note: string
}

/** 把"记了几步 + 结果是否过期"拼成统一摘要；工具不重复写这套措辞。 */
function writeSummary(
  deps: StructEditToolDeps,
  session: DocumentSession,
  recorded: boolean,
  detail: string,
): WriteSummary {
  const state = session.historyState()
  const stale = resultStaleOf(requireAnalysis(deps))
  return {
    canUndo: state.canUndo,
    recorded,
    resultStale: stale,
    note:
      detail +
      (recorded
        ? `；已记 1 步历史（可撤销${state.undoLabel === undefined ? '' : `：${state.undoLabel}`}）`
        : '；文档没有变化，未记历史') +
      (stale ? '；旧结果已过期，需要重新 struct.run' : ''),
  }
}

/** 编组三类成员的计数输出字段（与 GroupEditResult.counts 同一口径）。 */
const GROUP_COUNTS_PROPERTIES = {
  members: { type: 'number' as const, required: true as const, description: '构件成员数' },
  links: { type: 'number' as const, required: true as const, description: '连接成员数' },
  nodes: { type: 'number' as const, required: true as const, description: '节点成员数（joint id）' },
} as const

const GROUP_ID_PARAM = {
  type: 'number' as const,
  required: true as const,
  integer: true,
  minimum: 1,
  description: '显式编组 id（正整数；先用 struct.list_groups 查）',
} as const

const GROUP_MEMBER_IDS_PARAM = {
  type: 'array' as const,
  items: { type: 'number' as const, integer: true, minimum: 1 },
  description: '构件 id 数组（正整数；去重升序；省略 = 不涉及构件成员）',
} as const

const GROUP_LINK_IDS_PARAM = {
  type: 'array' as const,
  items: { type: 'number' as const, integer: true, minimum: 1 },
  description: '连接（Link）id 数组（正整数；省略 = 不涉及连接成员）',
} as const

const GROUP_JOINT_IDS_PARAM = {
  type: 'array' as const,
  items: { type: 'number' as const, integer: true },
  description:
    '节点成员（joint id 数组）：v7 的节点是持久实体，编组的节点成员就是 joint id 集合；' +
    '省略 = 不涉及节点成员，空数组 = 清空。先用 struct.list_joints 查 id。',
} as const

const STAGE_NAME_PARAM = {
  type: 'string' as const,
  required: true as const,
  description: '阶段名（阶段没有 id；名字是阶段结果的键，同一工况内唯一）',
} as const

/** 阶段里可写的 id 列表字段（四个共用一份说明形状）。 */
const STAGE_ID_LIST_PARAM = (description: string) =>
  ({
    type: 'array' as const,
    items: { type: 'number' as const, integer: true, minimum: 1 },
    description,
  }) as const

const STAGE_LOADS_PARAM = {
  type: 'array' as const,
  items: {
    type: 'object' as const,
    properties: {
      pattern: {
        type: 'string' as const,
        required: true as const,
        description: '荷载样式名（必须是文档里已有的样式）',
      },
      factor: { type: 'number' as const, description: '系数（缺省 1）' },
    },
  },
  description:
    '本阶段增量施加的荷载样式引用数组；空数组 = 清空本阶段荷载。' +
    '第 k 阶段末总荷载 = 前 k 个阶段之和（阶段只写增量）',
} as const

const STAGE_DEFINITION_PARAM = {
  type: 'object' as const,
  required: true as const,
  description:
    '阶段定义：name 必填；activates / deactivates 是构件 id；activateGroups / ' +
    'deactivateGroups 是**显式编组** id（resolved 组、空组、含连接 / 节点引用的组会被拒绝）；' +
    'loads 是荷载样式引用。阶段只激活两端杆系构件（框架 / 桁架 / 索）。',
  properties: {
    name: { type: 'string' as const, required: true as const, description: '阶段名（本工况内唯一）' },
    activates: STAGE_ID_LIST_PARAM('本阶段新增激活的构件 id（文档层构件 id）'),
    deactivates: STAGE_ID_LIST_PARAM(
      '本阶段拆除的构件 id；内核当前不支持单元拆除（分析期 case-stage-deactivation-not-implemented）',
    ),
    activateGroups: STAGE_ID_LIST_PARAM(
      '本阶段按**显式编组**激活的编组 id：展开成构件后与 activates 取并集；' +
        '组不存在 / resolved / 空组 / 含连接或节点引用都会拒绝',
    ),
    deactivateGroups: STAGE_ID_LIST_PARAM(
      '本阶段按**显式编组**拆除的编组 id；内核当前不支持单元拆除',
    ),
    loads: STAGE_LOADS_PARAM,
  },
} as const

const STAGE_PATCH_PARAM = {
  type: 'object' as const,
  required: true as const,
  description:
    '阶段补丁（只给要改的键）：name / activates / deactivates / activateGroups / ' +
    'deactivateGroups / loads。数组与 loads 一旦给出就是**完整替换**（空数组 = 清空），' +
    '省略 = 保持原值。',
  properties: {
    name: { type: 'string' as const, description: '新阶段名（省略 = 不改名；必须在本工况内唯一）' },
    activates: STAGE_ID_LIST_PARAM('新的完整激活构件 id 列表'),
    deactivates: STAGE_ID_LIST_PARAM('新的完整拆除构件 id 列表'),
    activateGroups: STAGE_ID_LIST_PARAM('新的完整按组激活编组 id 列表'),
    deactivateGroups: STAGE_ID_LIST_PARAM('新的完整按组拆除编组 id 列表'),
    loads: STAGE_LOADS_PARAM,
  },
} as const

const STAGE_CASE_NAME_PARAM = {
  type: 'string' as const,
  description:
    '施工阶段工况名（staged-construction 的工况）。省略 = 文档里只有一条时自动选中；' +
    'add 且文档没有施工阶段工况时，用它给新工况命名（缺省「施工阶段」）',
} as const

/** 阶段写工具共用的输出字段。 */
const STAGE_OUTPUT_PROPERTIES = {
  ...WRITE_OUTPUT_PROPERTIES,
  caseName: { type: 'string' as const, required: true as const, description: '施工阶段工况名' },
  stageName: { type: 'string' as const, required: true as const, description: '本次写入的阶段名' },
  stageIndex: {
    type: 'number' as const,
    required: true as const,
    description: '阶段在 spec.stages 里的 0 基下标（remove 返回被删掉的下标）',
  },
  stageCount: {
    type: 'number' as const,
    required: true as const,
    description: '编辑后的阶段总数（remove 返回剩余数）',
  },
  activates: { type: 'array' as const, required: true as const, items: { type: 'number' as const } },
  deactivates: { type: 'array' as const, required: true as const, items: { type: 'number' as const } },
  activateGroups: { type: 'array' as const, required: true as const, items: { type: 'number' as const } },
  deactivateGroups: { type: 'array' as const, required: true as const, items: { type: 'number' as const } },
  loadCount: { type: 'number' as const, required: true as const, description: '该阶段引用的荷载样式条数' },
  createdCase: {
    type: 'boolean' as const,
    required: true as const,
    description: 'add 时是否顺带创建了新的施工阶段工况',
  },
} as const

/* ────────────────────────────── 只读：编组 / 阶段清单 ────────────────────────────── */

/**
 * `struct.list_groups`：读显式编组（含三类成员计数）与施工阶段计划。
 *
 * 为什么需要它：`struct.get_document` 只给 `counts.groups`，没有 id；而
 * `update_group` / `delete_group` / `update_stage` 都必须按 id / 阶段名寻址。
 * 编辑前先读一次，模型不必猜 id，也不会把"组名"当成 id 传进来。
 */
function listGroupsTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.list_groups',
    impact: 'read',
    description:
      '列出当前文档的**显式编组**（id / 名称 / membership / 父组 / 三类成员计数与节点成员 joint id）' +
      '与**施工阶段计划**（每条 staged-construction 工况的阶段名 / 激活 / 拆除 / 按组引用 / 荷载条数）。' +
      '写编组或阶段前先用它查 id 与阶段名；resolved（特化分组）的成员由规则派生，这里只报名字与计数。' +
      '只读，可安全重试。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          groupCount: { type: 'number', required: true, description: '文档里的编组总数（含 resolved）' },
          explicitGroupCount: { type: 'number', required: true, description: '其中显式编组数' },
          groups: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'number', required: true },
                name: { type: 'string', required: true },
                kind: { type: 'string', required: true },
                membership: { type: 'string', required: true, enum: ['explicit', 'resolved'] },
                parentId: { type: 'number' },
                order: { type: 'number' },
                memberCount: { type: 'number', required: true, description: '构件成员数' },
                linkCount: { type: 'number', required: true, description: '连接成员数' },
                nodeCount: { type: 'number', required: true, description: '节点成员数（joint id）' },
                jointIds: {
                  type: 'array',
                  items: { type: 'number' },
                  description: '节点成员的 joint id（升序）；空数组 = 没有节点成员',
                },
                color: { type: 'string', description: '显示颜色 #rrggbb（缺省 = 未设置）' },
              },
            },
          },
          stagedCases: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                caseName: { type: 'string', required: true },
                stageCount: { type: 'number', required: true },
                stages: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    properties: {
                      index: { type: 'number', required: true, description: '0 基下标' },
                      name: { type: 'string', required: true },
                      activates: { type: 'array', required: true, items: { type: 'number' } },
                      deactivates: { type: 'array', required: true, items: { type: 'number' } },
                      activateGroups: { type: 'array', required: true, items: { type: 'number' } },
                      deactivateGroups: { type: 'array', required: true, items: { type: 'number' } },
                      loadCount: { type: 'number', required: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const groupLines = value.groups.map(
          (group) =>
            `#${group.id}「${group.name}」${group.membership}` +
            `（构件 ${group.memberCount} / 连接 ${group.linkCount} / 节点 ${group.nodeCount}` +
            `${group.parentId === undefined ? '' : `；父组 #${group.parentId}`}）`,
        )
        const stageLines = value.stagedCases.map(
          (stagedCase) =>
            `工况「${stagedCase.caseName}」${stagedCase.stageCount} 个阶段：` +
            stagedCase.stages
              .map(
                (stage) =>
                  `${stage.index + 1}.「${stage.name}」` +
                  `激活 ${stage.activates.length} 个构件` +
                  `${stage.activateGroups.length === 0 ? '' : ` / 按组 ${stage.activateGroups.join('、')}`}` +
                  `${stage.deactivates.length === 0 ? '' : ` / 拆除 ${stage.deactivates.length}`}` +
                  `${stage.deactivateGroups.length === 0 ? '' : ` / 按组拆除 ${stage.deactivateGroups.join('、')}`}` +
                  ` / 荷载 ${stage.loadCount}`,
              )
              .join('；'),
        )
        return [
          {
            type: 'text',
            text:
              `编组 ${value.explicitGroupCount} 个显式 / 共 ${value.groupCount} 个：` +
              `${groupLines.join('；') || '（没有）'}。` +
              `施工阶段：${stageLines.join('；') || '（没有 staged-construction 工况）'}。`,
          },
        ]
      },
    },
    execute() {
      const analysis = requireAnalysis(deps)
      const document = documentOf(deps)
      if (document === undefined) {
        throw new ToolDomainError('还没有打开项目文档：请先打开一个工作区，再读编组与施工阶段。')
      }
      // 节点成员按 joint id 读 v7 文档（v6 投影的 nodeRefs 是坐标，会丢身份）。
      const documentV7 =
        typeof analysis.documentV7 === 'function' ? analysis.documentV7() : undefined
      if (documentV7 === undefined) {
        throw new ToolDomainError(
          '当前宿主没有提供 v7 文档出口（documentV7）：编组节点成员按 joint id 引用，' +
            '不能用 v6 坐标近似。请升级结构工作台插件。',
        )
      }
      const v7GroupById = new Map(documentV7.groups.map((group) => [group.id, group] as const))
      const groups = document.groups.map((group) => {
        const members = document.members.filter((member) =>
          Array.isArray(member.groupIds) ? member.groupIds.includes(group.id) : false,
        ).length
        const links = (document.links ?? []).filter((link) =>
          Array.isArray(link.groupIds) ? link.groupIds.includes(group.id) : false,
        ).length
        const jointIds = v7GroupById.get(group.id)?.jointIds ?? []
        const color: unknown = group.attributes?.['color']
        return {
          id: group.id,
          name: group.name,
          kind: group.kind,
          membership: group.membership === 'explicit' ? ('explicit' as const) : ('resolved' as const),
          ...(group.parentId === undefined ? {} : { parentId: group.parentId }),
          ...(group.order === undefined ? {} : { order: group.order }),
          memberCount: members,
          linkCount: links,
          nodeCount: jointIds.length,
          jointIds: [...jointIds],
          ...(typeof color === 'string' ? { color } : {}),
        }
      })
      const stagedCases: {
        caseName: string
        stageCount: number
        stages: {
          index: number
          name: string
          activates: readonly number[]
          deactivates: readonly number[]
          activateGroups: readonly number[]
          deactivateGroups: readonly number[]
          loadCount: number
        }[]
      }[] = []
      for (const loadCase of document.loadCases) {
        if (loadCase.type !== 'staged-construction') continue
        const spec: unknown = loadCase.spec
        const rawStages: unknown =
          spec !== null && typeof spec === 'object' && !Array.isArray(spec)
            ? (spec as Record<string, unknown>)['stages']
            : undefined
        const stages = Array.isArray(rawStages) ? (rawStages as readonly StagedConstructionStage[]) : []
        stagedCases.push({
          caseName: loadCase.name,
          stageCount: stages.length,
          stages: stages.map((stage, index) => ({
            index,
            name: typeof stage?.name === 'string' ? stage.name : '',
            activates: Array.isArray(stage?.activates) ? stage.activates : [],
            deactivates: Array.isArray(stage?.deactivates) ? stage.deactivates : [],
            activateGroups: Array.isArray(stage?.activateGroups) ? stage.activateGroups : [],
            deactivateGroups: Array.isArray(stage?.deactivateGroups) ? stage.deactivateGroups : [],
            loadCount: Array.isArray(stage?.loads) ? stage.loads.length : 0,
          })),
        })
      }
      return {
        groupCount: document.groups.length,
        explicitGroupCount: document.groups.filter((group) => group.membership === 'explicit').length,
        groups,
        stagedCases,
      }
    },
  })
}

/* ────────────────────────────── 编组写工具 ────────────────────────────── */

function addGroupTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_group',
    impact: 'reversible',
    description:
      '新建一个**显式编组**（membership: explicit，用户显式选择集）。可在同一次调用里加入三类成员：' +
      'memberIds（构件）、linkIds（连接）、jointIds（节点 id）。' +
      'resolved（特化分组，成员由规则派生）不能用本工具创建。' +
      '建组 + 加成员是**一个用户动作**：一条命令 / 一步撤销。' +
      '颜色用 attributes.color（#rrggbb，只影响显示；不影响分析结果）。',
    parameters: {
      name: { type: 'string', required: true, description: '编组名（非空）' },
      kind: {
        type: 'string',
        description: '编组种类标签（缺省「group」；通用编组的 kind 只是自由标签，不要求注册特化）',
      },
      parentId: {
        type: 'number',
        integer: true,
        minimum: 1,
        description: '父编组 id（模型树层级；父组必须存在，不能指向自己）',
      },
      order: { type: 'number', description: '排序值（有限数值）' },
      attributes: {
        type: 'object',
        properties: {},
        description: '自由属性袋（只存与显示）；颜色写 {"color":"#4cc2ff"}，必须是 6 位十六进制',
      },
      memberIds: GROUP_MEMBER_IDS_PARAM,
      linkIds: GROUP_LINK_IDS_PARAM,
      jointIds: GROUP_JOINT_IDS_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          groupId: { type: 'number', required: true, description: '新建的编组 id' },
          counts: { type: 'object', required: true, properties: GROUP_COUNTS_PROPERTIES },
          ...WRITE_OUTPUT_PROPERTIES,
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已新建编组 #${value.groupId}「${args.name}」` +
            `（构件 ${value.counts.members} / 连接 ${value.counts.links} / 节点 ${value.counts.nodes}）；` +
            value.note,
        },
      ],
    },
    execute(args) {
      const group: Record<string, unknown> = { name: args.name }
      if (args.kind !== undefined) group['kind'] = args.kind
      if (args.parentId !== undefined) group['parentId'] = args.parentId
      if (args.order !== undefined) group['order'] = args.order
      if (args.attributes !== undefined) group['attributes'] = args.attributes
      const payload: Record<string, unknown> = { action: 'create', group }
      if (args.memberIds !== undefined) payload['memberIds'] = args.memberIds
      if (args.linkIds !== undefined) payload['linkIds'] = args.linkIds
      if (args.jointIds !== undefined) payload['jointIds'] = args.jointIds
      const { value, recorded, session } = runEdit(
        deps,
        `新建编组「${args.name}」`,
        (analysis) => groupsRequest(analysis, payload),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('新建编组被拒绝。')
      return {
        groupId: value.id,
        counts: value.counts,
        ...writeSummary(
          deps,
          session,
          recorded,
          (value.notes ?? []).join('；') ||
            `编组 #${value.id} 已写入：构件 ${value.memberCount} / 连接 ${value.linkCount} / 节点 ${value.nodeCount}`,
        ),
      }
    },
  })
}

function updateGroupTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_group',
    impact: 'reversible',
    description:
      '**补丁式**修改一个显式编组：只给要改的键（name / kind / parentId / order / attributes / jointIds）。' +
      'parentId 成环（把组挂到自己的子组下）会被显式拒绝；改 membership 不被支持（显式与派生是两套语义）。' +
      'clear 用来清空可选字段：parentId / order 置空、jointIds 清空、attributes 重置为 {}。' +
      '成员关系（构件 / 连接 / 节点）不在这里改：用 struct.assign_group 加入 / 移出。' +
      '一条命令 = 一步撤销；失败不改文档。',
    parameters: {
      id: GROUP_ID_PARAM,
      group: {
        type: 'object',
        required: true,
        description: '编组补丁：只给要改的键；省略 = 保持原值。成员关系用 struct.assign_group 修改',
        properties: {
          name: { type: 'string', description: '新编组名（非空）' },
          kind: { type: 'string', description: '新的种类标签（非空）' },
          parentId: {
            type: 'number',
            integer: true,
            minimum: 1,
            description: '新的父编组 id（必须存在且不成环）；要与 clear 二选一',
          },
          order: { type: 'number', description: '新的排序值' },
          attributes: {
            type: 'object',
            properties: {},
            description: '新的自由属性袋（完整替换）；颜色校验同 struct.add_group',
          },
          jointIds: GROUP_JOINT_IDS_PARAM,
        },
      },
      clear: {
        type: 'array',
        items: { type: 'string', enum: ['parentId', 'order', 'jointIds', 'attributes'] },
        description:
          '要清空的可选字段：parentId / order 置空、jointIds 清空、attributes 重置为 {}。' +
          '同一字段不能同时出现在 group 与 clear 里',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          groupId: { type: 'number', required: true, description: '被修改的编组 id' },
          counts: { type: 'object', required: true, properties: GROUP_COUNTS_PROPERTIES },
          ...WRITE_OUTPUT_PROPERTIES,
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已修改编组 #${value.groupId}` +
            `（构件 ${value.counts.members} / 连接 ${value.counts.links} / 节点 ${value.counts.nodes}）；` +
            value.note,
        },
      ],
    },
    execute(args) {
      const group: Record<string, unknown> = { ...args.group }
      for (const field of args.clear ?? []) {
        if (Object.hasOwn(group, field)) {
          throw new ToolDomainError(
            `clear 里的 ${field} 与 group 里的同名字段冲突：要么给新值，要么清除，不能在同一次调用里同时表达。`,
          )
        }
        if (field === 'parentId' || field === 'order') group[field] = null
        else if (field === 'jointIds') group[field] = []
        else group[field] = {}
      }
      const { value, recorded, session } = runEdit(
        deps,
        `修改编组 #${args.id}`,
        (analysis) => groupsRequest(analysis, { action: 'update', id: args.id, group }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('修改编组被拒绝。')
      return {
        groupId: value.id,
        counts: value.counts,
        ...writeSummary(
          deps,
          session,
          recorded,
          (value.notes ?? []).join('；') ||
            `编组 #${value.id} 已更新（构件 ${value.memberCount} / 连接 ${value.linkCount} / 节点 ${value.nodeCount}）`,
        ),
      }
    },
  })
}

function deleteGroupTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_group',
    impact: 'reversible',
    description:
      '删除一个显式编组。成员构件 / 连接**保留**，只解除与该组的关联（一条命令 = 一步撤销）。' +
      '仍被其它组的 parentId 引用时拒绝（先移走子组）；仍被施工阶段的 activateGroups / ' +
      'deactivateGroups 引用时**拒绝**（否则阶段会留下悬空引用、静默少装构件）——' +
      '先用 struct.update_stage 从阶段里删掉该组。',
    parameters: { id: GROUP_ID_PARAM },
    output: {
      schema: {
        type: 'object',
        properties: {
          groupId: { type: 'number', required: true, description: '被删除的编组 id' },
          counts: {
            type: 'object',
            required: true,
            properties: GROUP_COUNTS_PROPERTIES,
            description: '删除前的成员计数（删后组已不存在，计数用于摘要）',
          },
          ...WRITE_OUTPUT_PROPERTIES,
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已删除编组 #${value.groupId}；${value.note}`,
        },
      ],
    },
    execute(args) {
      const before = documentOf(deps)
      const memberCount =
        before?.members.filter((member) =>
          Array.isArray(member.groupIds) ? member.groupIds.includes(args.id) : false,
        ).length ?? 0
      const linkCount =
        (before?.links ?? []).filter((link) =>
          Array.isArray(link.groupIds) ? link.groupIds.includes(args.id) : false,
        ).length ?? 0
      const beforeV7 =
        typeof requireAnalysis(deps).documentV7 === 'function'
          ? requireAnalysis(deps).documentV7?.()
          : undefined
      const nodeCount = beforeV7?.groups.find((group) => group.id === args.id)?.jointIds?.length ?? 0
      const { value, recorded, session } = runEdit(
        deps,
        `删除编组 #${args.id}`,
        (analysis) => groupsRequest(analysis, { action: 'remove', id: args.id }),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError('删除编组被拒绝。')
      return {
        groupId: args.id,
        counts: { members: memberCount, links: linkCount, nodes: nodeCount },
        ...writeSummary(
          deps,
          session,
          recorded,
          (value.notes ?? []).join('；') ||
            `编组已删除（删除前构件 ${memberCount} / 连接 ${linkCount} / 节点 ${nodeCount}）`,
        ),
      }
    },
  })
}

function assignGroupTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.assign_group',
    impact: 'reversible',
    description:
      '把构件 / 连接 / 节点引用加入（mode=add）或移出（mode=remove）一个**显式编组**。' +
      '三类成员可同时给，一条命令 = 一步撤销；对象本身不会被删除。' +
      '构件与连接必须真实存在；节点成员按 joint id 引用。' +
      '至少要给一类成员，否则拒绝（不占用撤销步）。',
    parameters: {
      id: GROUP_ID_PARAM,
      mode: {
        type: 'string',
        required: true,
        enum: ['add', 'remove'],
        description: 'add = 加入编组；remove = 移出编组（对象保留）',
      },
      memberIds: GROUP_MEMBER_IDS_PARAM,
      linkIds: GROUP_LINK_IDS_PARAM,
      jointIds: GROUP_JOINT_IDS_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          groupId: { type: 'number', required: true, description: '被修改的编组 id' },
          counts: { type: 'object', required: true, properties: GROUP_COUNTS_PROPERTIES },
          ...WRITE_OUTPUT_PROPERTIES,
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已${args.mode === 'add' ? '加入' : '移出'}编组 #${value.groupId}` +
            `（构件 ${value.counts.members} / 连接 ${value.counts.links} / 节点 ${value.counts.nodes}）；` +
            value.note,
        },
      ],
    },
    execute(args) {
      const payload: Record<string, unknown> = {
        action: args.mode === 'add' ? 'assign' : 'unassign',
        id: args.id,
      }
      if (args.memberIds !== undefined) payload['memberIds'] = args.memberIds
      if (args.linkIds !== undefined) payload['linkIds'] = args.linkIds
      if (args.jointIds !== undefined) payload['jointIds'] = args.jointIds
      const { value, recorded, session } = runEdit(
        deps,
        `${args.mode === 'add' ? '加入' : '移出'}编组 #${args.id}`,
        (analysis) => groupsRequest(analysis, payload),
        (result) => issuesText(result.ok ? [] : result.issues),
      )
      if (!value.ok) throw new ToolDomainError(`${args.mode === 'add' ? '加入' : '移出'}编组被拒绝。`)
      return {
        groupId: value.id,
        counts: value.counts,
        ...writeSummary(
          deps,
          session,
          recorded,
          (value.notes ?? []).join('；') ||
            `编组成员已更新（构件 ${value.memberCount} / 连接 ${value.linkCount} / 节点 ${value.nodeCount}）`,
        ),
      }
    },
  })
}

/** 「按组赋值」的字段 → 中文名（摘要与错误用）。 */
function batchFieldLabel(field: string): string {
  if (field === 'sectionId') return '截面'
  if (field === 'materialId') return '材料'
  if (field === 'releases') return '端部释放'
  if (field === 'surface') return '面行为'
  return field
}

function batchAssignGroupTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.batch_assign_group',
    impact: 'reversible',
    description:
      '**按组批量赋值**：把同一个属性值一次应用到显式编组的全部**适用**构件。' +
      'field = sectionId / materialId / releases / surface，目标值用与 field 同名的参数给：' +
      'sectionId / materialId 给正整数 id；releases 给 {i?: dof[], j?: dof[]}（空对象 = 清除两端释放）；' +
      'surface 给 {behavior}。' +
      '只作用于构件：连接与节点引用逐项写进 skipped（不静默跳过）；空组 / 全部不适用时拒绝且不写。' +
      '一条命令 = 一步撤销，失败零写入。',
    parameters: {
      groupId: GROUP_ID_PARAM,
      field: {
        type: 'string',
        required: true,
        enum: ['sectionId', 'materialId', 'releases', 'surface'],
        description: '要批量赋值的字段（只支持这四项单值属性）',
      },
      sectionId: { type: 'number', integer: true, minimum: 1, description: 'field=sectionId 时的目标截面 id' },
      materialId: { type: 'number', integer: true, minimum: 1, description: 'field=materialId 时的目标材料 id' },
      releases: {
        type: 'object',
        properties: {
          i: {
            type: 'array',
            items: { type: 'string', enum: ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'] },
            description: 'i 端释放的自由度',
          },
          j: {
            type: 'array',
            items: { type: 'string', enum: ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'] },
            description: 'j 端释放的自由度',
          },
        },
        description: 'field=releases 时的目标值：{ i?: dof[], j?: dof[] }；空对象 = 清除两端释放',
      },
      surface: {
        type: 'object',
        properties: {
          behavior: {
            type: 'string',
            enum: ['shell', 'plate', 'membrane', 'none'],
            description: '面刚度行为',
          },
        },
        description: 'field=surface 时的目标值：{ behavior }',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          groupId: { type: 'number', required: true, description: '被赋值的编组 id' },
          field: { type: 'string', required: true, description: '本次赋值的字段' },
          updated: { type: 'number', required: true, description: '实际写入的构件数' },
          skipped: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'number', required: true },
                kind: { type: 'string', required: true },
                target: { type: 'string', enum: ['member', 'link', 'node'] },
                point: { type: 'array', items: { type: 'number' } },
                reason: { type: 'string', required: true },
              },
            },
            description: '不适用 / 不是构件的成员（逐项给出原因）',
          },
          ...WRITE_OUTPUT_PROPERTIES,
        },
      },
      render: (args, value) => [
        {
          type: 'text',
          text:
            `已按组赋值：编组 #${value.groupId} → ${batchFieldLabel(value.field)}，` +
            `写入 ${value.updated} 个构件` +
            (value.skipped.length === 0 ? '' : `，跳过 ${value.skipped.length} 个成员对象`) +
            `；${value.note}`,
        },
      ],
    },
    execute(args) {
      let value: unknown
      if (args.field === 'sectionId') {
        if (args.sectionId === undefined) {
          throw new ToolDomainError('field=sectionId 时必须给 sectionId（目标截面 id）。')
        }
        value = args.sectionId
      } else if (args.field === 'materialId') {
        if (args.materialId === undefined) {
          throw new ToolDomainError('field=materialId 时必须给 materialId（目标材料 id）。')
        }
        value = args.materialId
      } else if (args.field === 'releases') {
        if (args.releases === undefined) {
          throw new ToolDomainError(
            'field=releases 时必须给 releases: { i?: dof[], j?: dof[] }（空对象 = 清除两端释放）。',
          )
        }
        value = args.releases
      } else {
        if (args.surface === undefined) {
          throw new ToolDomainError(
            "field=surface 时必须给 surface: { behavior: 'shell' | 'plate' | 'membrane' | 'none' }。",
          )
        }
        value = args.surface
      }
      const { value: result, recorded, session } = runEdit(
        deps,
        `按组赋值 编组 #${args.groupId}（${batchFieldLabel(args.field)}）`,
        (analysis) =>
          groupBatchAssignRequest(analysis, {
            groupId: args.groupId,
            field: args.field as GroupBatchField,
            value,
          }),
        (outcome) => issuesText(outcome.ok ? [] : outcome.issues),
      )
      if (!result.ok) throw new ToolDomainError('按组赋值被拒绝。')
      return {
        groupId: result.groupId,
        field: result.field,
        updated: result.updated,
        skipped: result.skipped.map((skip) => ({
          id: skip.id,
          kind: skip.kind,
          ...(skip.target === undefined ? {} : { target: skip.target }),
          ...(skip.point === undefined ? {} : { point: [skip.point[0], skip.point[1], skip.point[2]] }),
          reason: skip.reason,
        })),
        ...writeSummary(
          deps,
          session,
          recorded,
          (result.notes ?? []).join('；') ||
            `已对 ${result.updated} 个构件赋值 ${batchFieldLabel(result.field)}`,
        ),
      }
    },
  })
}

/* ────────────────────────────── 施工阶段写工具 ────────────────────────────── */

/** 因为泛型失败翻译拿不到 `StageMutation` 的 error 字段，这里单独写一遍完整入口。 */
function runStageEdit(
  deps: StructEditToolDeps,
  label: string,
  payload: Record<string, unknown>,
): { readonly value: Extract<StageMutation, { ok: true }>; readonly recorded: boolean; readonly session: DocumentSession } {
  const { value, recorded, session } = runEdit(
    deps,
    label,
    (analysis) => stageRequest(analysis, payload),
    (failure) => (failure.ok ? '' : stageFailureText(failure.error)),
  )
  if (!value.ok) throw new ToolDomainError('施工阶段编辑被拒绝。')
  return { value, recorded, session }
}

function addStageTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.add_stage',
    impact: 'reversible',
    description:
      '在施工阶段序列末尾新增一个阶段（施工顺序 = 数组顺序）。' +
      '阶段属于 `staged-construction` 工况的 spec.stages：文档没有这类工况时**顺带创建**一条' +
      '（caseName 可指定名字，缺省「施工阶段」）。' +
      '阶段用 activates 直接给构件 id，或用 activateGroups 按**显式编组**激活（组不存在 / resolved / ' +
      '空组 / 含连接或节点引用会被拒绝）；loads 是本阶段增量的荷载样式引用。' +
      '写前对候选文档跑完整校验（阶段重名 / 首阶段为空 / 跨阶段重复激活等），失败零写入。' +
      '一条命令 = 一步撤销。',
    parameters: {
      caseName: STAGE_CASE_NAME_PARAM,
      stage: STAGE_DEFINITION_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...STAGE_OUTPUT_PROPERTIES },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已新增阶段「${value.stageName}」到工况「${value.caseName}」` +
            `（第 ${value.stageIndex + 1}/${value.stageCount} 个；构件 ${value.activates.length} / ` +
            `编组 ${value.activateGroups.length} / 荷载 ${value.loadCount}）；${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload: Record<string, unknown> = { action: 'add', stage: args.stage }
      if (args.caseName !== undefined) payload['caseName'] = args.caseName
      const { value, recorded, session } = runStageEdit(deps, `新增施工阶段「${args.stage.name}」`, payload)
      return {
        caseName: value.caseName,
        stageName: value.stageName,
        stageIndex: value.stageIndex,
        stageCount: value.stageCount,
        activates: value.activates,
        deactivates: value.deactivates,
        activateGroups: value.activateGroups,
        deactivateGroups: value.deactivateGroups,
        loadCount: value.loadCount,
        createdCase: value.createdCase,
        ...writeSummary(deps, session, recorded, value.notes.join('；')),
      }
    },
  })
}

function updateStageTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.update_stage',
    impact: 'reversible',
    description:
      '**补丁式**修改一个施工阶段：name / activates / deactivates / activateGroups / ' +
      'deactivateGroups / loads，省略的键保持原值；数组与 loads 一旦给出就是完整替换（空数组 = 清空）。' +
      '按 stageName 定位（阶段没有 id；名字是阶段结果的键）。' +
      '改按组引用时同样会校验组是否存在 / 是否 explicit / 是否为空 / 是否含连接或节点引用；' +
      '改名不能与同工况其它阶段重名。失败零写入；一条命令 = 一步撤销。',
    parameters: {
      caseName: STAGE_CASE_NAME_PARAM,
      stageName: STAGE_NAME_PARAM,
      stage: STAGE_PATCH_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...STAGE_OUTPUT_PROPERTIES },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已修改工况「${value.caseName}」的阶段「${value.stageName}」` +
            `（第 ${value.stageIndex + 1}/${value.stageCount} 个；构件 ${value.activates.length} / ` +
            `编组 ${value.activateGroups.length} / 荷载 ${value.loadCount}）；${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload: Record<string, unknown> = {
        action: 'update',
        stageName: args.stageName,
        stage: args.stage,
      }
      if (args.caseName !== undefined) payload['caseName'] = args.caseName
      const { value, recorded, session } = runStageEdit(
        deps,
        `修改施工阶段「${args.stage.name ?? args.stageName}」`,
        payload,
      )
      return {
        caseName: value.caseName,
        stageName: value.stageName,
        stageIndex: value.stageIndex,
        stageCount: value.stageCount,
        activates: value.activates,
        deactivates: value.deactivates,
        activateGroups: value.activateGroups,
        deactivateGroups: value.deactivateGroups,
        loadCount: value.loadCount,
        createdCase: value.createdCase,
        ...writeSummary(deps, session, recorded, value.notes.join('；')),
      }
    },
  })
}

function deleteStageTool(deps: StructEditToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.delete_stage',
    impact: 'reversible',
    description:
      '按 stageName 删除一个施工阶段（一条命令 = 一步撤销）。' +
      '**拒绝删除最后一个阶段**：空阶段序列会让阶段化派生显式失败（staged-empty）；' +
      '要取消阶段化请删除整条 staged-construction 工况。' +
      '阶段里引用的组 / 构件不会被删除（成员关系与构件保留）。',
    parameters: {
      caseName: STAGE_CASE_NAME_PARAM,
      stageName: STAGE_NAME_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        properties: { ...STAGE_OUTPUT_PROPERTIES },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已删除工况「${value.caseName}」的阶段「${value.stageName}」` +
            `（剩 ${value.stageCount} 个阶段）；${value.note}`,
        },
      ],
    },
    execute(args) {
      const payload: Record<string, unknown> = { action: 'remove', stageName: args.stageName }
      if (args.caseName !== undefined) payload['caseName'] = args.caseName
      const { value, recorded, session } = runStageEdit(
        deps,
        `删除施工阶段「${args.stageName}」`,
        payload,
      )
      return {
        caseName: value.caseName,
        stageName: value.stageName,
        stageIndex: value.stageIndex,
        stageCount: value.stageCount,
        activates: value.activates,
        deactivates: value.deactivates,
        activateGroups: value.activateGroups,
        deactivateGroups: value.deactivateGroups,
        loadCount: value.loadCount,
        createdCase: value.createdCase,
        ...writeSummary(deps, session, recorded, value.notes.join('；')),
      }
    },
  })
}

/* ────────────────────────────── 组装 ────────────────────────────── */

/**
 * 组装编组 / 施工阶段工具表。
 *
 * 顺序稳定：先只读清单，再编组（增 / 改 / 删 / 成员 / 按组赋值），最后施工阶段
 * （增 / 改 / 删）。工具定义顺序变化会让模型侧 KV 缓存从第一个变化的 schema
 * token 起失效（ADR-0016 §七），所以不做字母排序。
 */
export function structGroupStageTools(
  deps: StructEditToolDeps,
): readonly ToolDescriptor[] {
  return [
    listGroupsTool(deps),
    addGroupTool(deps),
    updateGroupTool(deps),
    deleteGroupTool(deps),
    assignGroupTool(deps),
    batchAssignGroupTool(deps),
    addStageTool(deps),
    updateStageTool(deps),
    deleteStageTool(deps),
  ]
}

/** 工具名清单（宿主登记与验收脚本对账用；顺序与 {@link structGroupStageTools} 相同）。 */
export const STRUCT_GROUP_STAGE_TOOL_NAMES = [
  'struct.list_groups',
  'struct.add_group',
  'struct.update_group',
  'struct.delete_group',
  'struct.assign_group',
  'struct.batch_assign_group',
  'struct.add_stage',
  'struct.update_stage',
  'struct.delete_stage',
] as const

