/**
 * `struct.get_document`：让模型**先看懂当前模型**，再决定调用哪个工具。
 *
 * ## 为什么需要它
 *
 * `struct.run` / `struct.check` / `struct.query_result` 都假设调用方已经知道
 * "这份文档里有哪些构件、什么工况"。模型没有眼睛：不先给它一份**分页的**
 * 构件清单与工况/组合清单，它只能编 id，或者反复猜名字。
 *
 * ## v7：直接读 joints 一等实体
 *
 * 当前文档模型是 v9（joints 一等实体自 v7 引入）：`joints[]` 是唯一几何来源，构件只存 `joints`
 * （joint id 的有序数组），支座锚 `joint`，编组节点成员是 `jointIds`。本工具
 * 的摘要因此直接消费 `ProjectDocumentV8`，不再经过 `document()` 的 v6 投影：
 * 构件摘要给 **joint id**，坐标只在 `struct.list_joints` / `query_document` 的
 * `joints` 集合里出现。
 *
 * ## 三条边界
 *
 * 1. **只读**：只调 `analysis.document()`（深副本），不碰 edit / run / 缓存。
 * 2. **不吐求解结果**：结果仍由 `struct.run` / `struct.query_result` 提供；
 *    这里只描述"输入长什么样"，避免把过期结果混进上下文。
 * 3. **大文档不读整份**：构件默认 100、上限 500；joint/支座这类"短列表"另有
 *    200 条硬上限，荷载只给按 kind/pattern 的计数。更重要的是，文档超过
 *    `LARGE_DOCUMENT_LIMITS`（500 构件 / 1000 条荷载）时本工具**直接拒绝**，
 *    让模型先走 `struct.get_document_sample` / `struct.get_document_stats` /
 *    `struct.query_document`。9800 构件的模型一次吐出来既塞不下，也会把真正
 *    有用的 id 埋掉。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import { FORMAT_VERSION, MEMBER_KINDS_V7 } from '@building-in-one/bio-struct-analysis'
import type {
  Joint,
  MemberKindV7,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import type { StructToolDeps } from './tools.ts'

/** 构件分页默认值 / 上限。 */
export const MEMBER_PAGE_DEFAULT = 100
export const MEMBER_PAGE_MAX = 500
/** joint、支座这类"短列表"的单次硬上限（它们不是分页对象，只是防止病态文档）。 */
export const SHORT_LIST_CAP = 200

/**
 * 大文档阈值：超过任一值，`struct.get_document` **拒绝整份摘要**。
 *
 * 它本身是分页的，但"分页"只限制构件条目；模型真正的问题往往是"一上来就读
 * 整份文档"。把拒绝做成硬边界，模型才会先走 sample/stats/query：先拿计数与
 * 前 N 个样本，再按特征筛选，最后才读一页。阈值按**构件数**与**荷载条目总数**
 * 两个规模量计——9800 根构件、或 5 条样式里挂了 5000 条荷载，都不可能靠一次
 * 摘要读懂。
 */
export const LARGE_DOCUMENT_LIMITS = Object.freeze({
  /** 构件数超过它 → get_document 拒绝。 */
  members: 500,
  /** 荷载条目总数（所有样式求和）超过它 → get_document 拒绝。 */
  loads: 1000,
})

/** 文档规模（用于阈值判断与 sample/stats 的公共字段）。 */
export interface DocumentScale {
  readonly members: number
  readonly loads: number
  readonly tooLarge: boolean
  readonly limits: typeof LARGE_DOCUMENT_LIMITS
}

/** 数组字段的容错读取：缺字段 / null 按空集合处理（坏文档不能让读工具崩掉）。 */
function asArray<T>(value: readonly T[] | undefined | null): readonly T[] {
  return Array.isArray(value) ? value : []
}

/** 算文档规模；畸形集合按 0 计（不抛异常）。 */
export function documentScale(document: ProjectDocumentV8): DocumentScale {
  const members = asArray(document.members).length
  const loads = asArray(document.patterns).reduce(
    (sum, pattern) => sum + asArray(pattern?.loads).length,
    0,
  )
  return {
    members,
    loads,
    tooLarge: members > LARGE_DOCUMENT_LIMITS.members || loads > LARGE_DOCUMENT_LIMITS.loads,
    limits: LARGE_DOCUMENT_LIMITS,
  }
}

/** `get_document` / sample / stats 共用的计数口径（v7：joint 是计数的一等项）。 */
export interface DocumentCounts {
  readonly joints: number
  readonly members: number
  readonly membersByKind: Readonly<Record<MemberKindV7, number>>
  readonly supports: number
  readonly rigidLinks: number
  readonly loads: number
  readonly patterns: number
  readonly cases: number
  readonly combinations: number
  readonly frameSections: number
  readonly surfaceSections: number
  readonly materials: number
  readonly groups: number
}

/** 各类计数（`get_document` / sample / stats 共用同一份口径）。 */
export function documentCounts(document: ProjectDocumentV8): DocumentCounts {
  const membersByKind: Record<MemberKindV7, number> = { frame: 0, surface: 0, solid: 0, link: 0, cable: 0 }
  const members = asArray(document.members)
  for (const member of members) {
    if (member !== null && typeof member === 'object') {
      const kind = member.kind
      if (kind === 'frame' || kind === 'surface' || kind === 'solid' || kind === 'link' || kind === 'cable') {
        membersByKind[kind] += 1
      }
    }
  }
  const patterns = asArray(document.patterns)
  const joints = asArray(document.joints)
  return {
    joints: joints.length,
    members: members.length,
    membersByKind,
    // 支座是结点属性：计数口径是"带支座的结点数"（ADR-0057），不是实体条数。
    supports: joints.filter((joint) => joint?.support !== undefined).length,
    rigidLinks: asArray(document.rigidLinks).length,
    loads: patterns.reduce((sum, pattern) => sum + asArray(pattern?.loads).length, 0),
    patterns: patterns.length,
    cases: asArray(document.loadCases).length,
    combinations: asArray(document.loadCombinations).length,
    frameSections: asArray(document.frameSections).length,
    surfaceSections: asArray(document.surfaceSections).length,
    materials: asArray(document.materials).length,
    groups: asArray(document.groups).length,
  }
}

/** `include` 允许的附加块。 */
export const DOCUMENT_INCLUDES = ['joints', 'supports', 'loads'] as const
export type DocumentInclude = (typeof DOCUMENT_INCLUDES)[number]

/** 构件摘要的一条：只带拓扑引用与属性，几何坐标在 joints[] 里。 */
export interface MemberSummary {
  readonly id: number
  readonly kind: MemberKindV7
  readonly name?: string
  /** v8 截面 id（字符串；frame → frameSections，surface → surfaceSections）。 */
  readonly sectionId?: string
  /** 构件节点的有序引用（joint id）；顺序即 v6 的 points / corners / vertices 顺序。 */
  readonly joints: readonly number[]
  /** frame 的内部连接点（T 形 / 中段交点），按沿杆顺序。 */
  readonly interiorJoints?: readonly number[]
  readonly surfaceBehavior?: string
}

/** joint 摘要：身份 + 坐标 + 结点属性（支座 / 局部坐标系，ADR-0057）。 */
export interface JointSummary {
  readonly id: number
  readonly coords: readonly [number, number, number]
  readonly name?: string
  /**
   * 支座预设（`fixed` / `pinned` / …）；缺省 = 自由结点。
   *
   * 支座是**结点属性**而不是独立实体（ADR-0057），所以这里只给预设名，
   * 位置由 `id` 本身表达；力学细节用 `struct.query_document` 的 `supports` 集合。
   */
  readonly support?: string
  /**
   * 结点定义了局部坐标系（`joint.csys`）。
   *
   * 有这个标记时，该结点的支座分量 / 节点荷载分量 / 强制位移分量都按**局部系**
   * 解释（重力的方向除外，恒全局）；读文档的模型必须知道这件事。
   */
  readonly csys?: true
}

/** `struct.get_document` 的参数（已归一化）。 */
export interface DocumentSummaryOptions {
  readonly limit?: number
  readonly offset?: number
  readonly kind?: MemberKindV7
  readonly include?: readonly DocumentInclude[]
}

/** `struct.get_document` 的规范值（v7 结构）。 */
export interface DocumentSummary {
  readonly guid: string
  readonly name: string
  readonly formatVersion: typeof FORMAT_VERSION
  readonly units: string
  readonly conventions: string
  readonly counts: DocumentCounts
  readonly members: {
    readonly total: number
    readonly offset: number
    readonly limit: number
    readonly returned: number
    readonly hasMore: boolean
    readonly kind?: MemberKindV7
    readonly items: readonly MemberSummary[]
  }
  readonly patterns: readonly {
    readonly id: number
    readonly name: string
    readonly kind: string
    readonly count: number
    readonly selfWeightMultiplier?: number
  }[]
  readonly cases: readonly {
    readonly name: string
    readonly type: string
    readonly patternCount: number
  }[]
  readonly combinations: readonly {
    readonly name: string
    readonly kind: string
    readonly category?: string
    readonly responseSpectrumRule?: string
    readonly factorCount: number
  }[]
  readonly joints?: {
    readonly total: number
    readonly returned: number
    readonly truncated: boolean
    readonly items: readonly JointSummary[]
  }
  readonly supports?: {
    readonly total: number
    readonly returned: number
    readonly truncated: boolean
    /**
     * 支座**不是独立实体**（ADR-0057）：每一行是一个带支座的结点
     * （`joint`），没有支座 id 可引用。改 / 清支座走结点更新端点。
     */
    readonly items: readonly {
      readonly joint: number
      readonly preset: string
      readonly fixed?: number
    }[]
  }
  readonly loads?: {
    readonly total: number
    readonly byKind: Readonly<Record<string, number>>
    readonly byPattern: readonly {
      readonly id: number
      readonly name: string
      readonly kind: string
      readonly count: number
    }[]
  }
}

/**
 * 分页参数归一：非整数 / 小于下限 → 退回缺省；超过上限 → 截到上限。
 *
 * 为什么小于下限不 clamp 成下限：`limit: -5` 是**调用方写错了**，
 * 悄悄返回 1 条会让它以为"模型里只有一根构件"；退回缺省（100）至少信息完整。
 */
function pageNumber(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum) return fallback
  return Math.min(value, maximum)
}

/** 坐标元组：元组不是对象（模型读坐标比读 `{x,y,z}` 便宜）。 */
function pointOf(point: readonly [number, number, number]): readonly [number, number, number] {
  return [point[0], point[1], point[2]]
}

/** joint id 数组归一：非整数 / 非正数跳过（坏文档不能把 id 列表变成 NaN）。 */
function jointIdsOf(member: ProjectDocumentV8['members'][number]): readonly number[] {
  return asArray(member?.joints).filter(
    (id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0,
  )
}

/** 构件 → 摘要（只带模型定位所需的字段，不带派生/结果）。 */
export function memberSummary(member: ProjectDocumentV8['members'][number]): MemberSummary {
  return {
    id: member.id,
    kind: member.kind,
    ...(member.name === undefined ? {} : { name: member.name }),
    ...(member.sectionId === undefined ? {} : { sectionId: member.sectionId }),
    joints: jointIdsOf(member),
    ...(Array.isArray(member.interiorJoints)
      ? { interiorJoints: member.interiorJoints.filter((id) => typeof id === 'number') }
      : {}),
    ...(member.surface?.behavior === undefined
      ? {}
      : { surfaceBehavior: member.surface.behavior }),
  }
}

/** joint → 摘要；坐标畸形时返回 undefined（调用方跳过该条并如实计入 total）。 */
export function jointSummary(joint: Joint): JointSummary | undefined {
  if (joint === null || typeof joint !== 'object') return undefined
  if (typeof joint.id !== 'number' || !Number.isInteger(joint.id) || joint.id <= 0) return undefined
  const coords = joint.coords
  if (
    !Array.isArray(coords) ||
    coords.length !== 3 ||
    !coords.every((value) => typeof value === 'number' && Number.isFinite(value))
  ) {
    return undefined
  }
  return {
    id: joint.id,
    coords: pointOf(coords),
    ...(typeof joint.name === 'string' ? { name: joint.name } : {}),
    ...(joint.support === undefined ? {} : { support: joint.support.preset }),
    ...(joint.csys === undefined ? {} : { csys: true }),
  }
}

/** 把一个当前 v9 文档整理成模型能直接读的摘要。 */
export function summarizeDocument(
  document: ProjectDocumentV8,
  options: DocumentSummaryOptions = {},
): DocumentSummary {
  const limit = pageNumber(options.limit, MEMBER_PAGE_DEFAULT, 1, MEMBER_PAGE_MAX)
  const offset = pageNumber(options.offset, 0, 0, Number.MAX_SAFE_INTEGER)
  const kind =
    typeof options.kind === 'string' && (MEMBER_KINDS_V7 as readonly string[]).includes(options.kind)
      ? options.kind
      : undefined
  const include = Array.isArray(options.include) ? options.include : []

  const members = asArray(document.members)
  const filtered =
    kind === undefined ? members : members.filter((member) => member.kind === kind)
  const page = filtered.slice(offset, offset + limit)

  const summary: DocumentSummary = {
    guid: document.guid,
    name: document.name,
    formatVersion: FORMAT_VERSION,
    units: document.units,
    conventions: document.conventions,
    counts: documentCounts(document),
    members: {
      total: filtered.length,
      offset,
      limit,
      returned: page.length,
      hasMore: offset + page.length < filtered.length,
      ...(kind === undefined ? {} : { kind }),
      items: page.map(memberSummary),
    },
    patterns: asArray(document.patterns).map((pattern) => ({
      id: pattern.id,
      name: pattern.name,
      kind: pattern.kind,
      count: asArray(pattern.loads).length,
      ...(pattern.selfWeightMultiplier === undefined
        ? {}
        : { selfWeightMultiplier: pattern.selfWeightMultiplier }),
    })),
    cases: asArray(document.loadCases).map((loadCase) => ({
      name: loadCase.name,
      type: loadCase.type,
      patternCount: asArray(loadCase.loads).length,
    })),
    combinations: asArray(document.loadCombinations).map((combination) => ({
      name: combination.name,
      kind: combination.kind,
      ...(combination.category === undefined ? {} : { category: combination.category }),
      ...(combination.responseSpectrumRule === undefined
        ? {}
        : { responseSpectrumRule: combination.responseSpectrumRule }),
      factorCount: Object.keys(combination.factors ?? {}).length,
    })),
    ...(include.includes('joints') ? { joints: summarizeJoints(document) } : {}),
    ...(include.includes('supports') ? { supports: summarizeSupports(document) } : {}),
    ...(include.includes('loads') ? { loads: summarizeLoads(document) } : {}),
  }

  return summary
}

/** joint 摘要（硬上限 {@link SHORT_LIST_CAP}）。 */
function summarizeJoints(document: ProjectDocumentV8): NonNullable<DocumentSummary['joints']> {
  const joints = asArray(document.joints)
  const items = joints
    .slice(0, SHORT_LIST_CAP)
    .map(jointSummary)
    .filter((joint): joint is JointSummary => joint !== undefined)
  return {
    total: joints.length,
    returned: items.length,
    truncated: items.length < joints.length,
    items,
  }
}

/**
 * 支座摘要（硬上限 {@link SHORT_LIST_CAP}）：**从结点属性读**（ADR-0057）。
 *
 * 没有 `supports[]` 实体，也没有支座 id：一行 = 一个带支座的结点。顺序按
 * `joints[]` 文档顺序（稳定、可复现），不另加排序口径。
 */
function summarizeSupports(document: ProjectDocumentV8): NonNullable<DocumentSummary['supports']> {
  const supported = asArray(document.joints).filter(
    (joint) => joint !== null && typeof joint === 'object' && joint.support !== undefined,
  )
  const items = supported.slice(0, SHORT_LIST_CAP).map((joint) => {
    const support = joint.support!
    return {
      joint: joint.id,
      preset: support.preset,
      ...(support.fixed === undefined ? {} : { fixed: support.fixed }),
    }
  })
  return {
    total: supported.length,
    returned: items.length,
    truncated: items.length < supported.length,
    items,
  }
}

/** 荷载摘要：按 kind 与按 pattern 两种口径（不展开单条荷载）。 */
function summarizeLoads(document: ProjectDocumentV8): NonNullable<DocumentSummary['loads']> {
  const patterns = asArray(document.patterns)
  const byKind: Record<string, number> = {}
  for (const pattern of patterns) {
    byKind[pattern.kind] = (byKind[pattern.kind] ?? 0) + asArray(pattern.loads).length
  }
  return {
    total: patterns.reduce((sum, pattern) => sum + asArray(pattern.loads).length, 0),
    byKind,
    byPattern: patterns.map((pattern) => ({
      id: pattern.id,
      name: pattern.name,
      kind: pattern.kind,
      count: asArray(pattern.loads).length,
    })),
  }
}

/** `struct.get_document` 工具。 */
export function getDocumentTool(deps: StructToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.get_document',
    impact: 'read',
    execution: 'server',
    description:
      '读当前结构文档的 **v9 摘要**：名称/版本/单位、joint 数、构件数量按种类、分页构件清单' +
      '（id/kind/name/section/material/**joints 节点 id**）、荷载样式、工况与组合清单。' +
      'joint 是文档实体、有持久 id；构件只存 joint id，坐标用 struct.list_joints 或 ' +
      'struct.query_document 的 joints 集合取。' +
      '**定位构件 id / joint id / 确认工况名之前先调它**，不要编 id。' +
      '只读，不改文档；不返回求解结果（结果用 struct.query_result / struct.run）。',
    parameters: {
      limit: {
        type: 'number',
        integer: true,
        minimum: 1,
        maximum: MEMBER_PAGE_MAX,
        description: `本页返回几个构件，缺省 ${MEMBER_PAGE_DEFAULT}，上限 ${MEMBER_PAGE_MAX}`,
      },
      offset: {
        type: 'number',
        integer: true,
        minimum: 0,
        description: '跳过前几个构件，缺省 0',
      },
      kind: {
        type: 'string',
        enum: MEMBER_KINDS_V7,
        description: '只列某一种构件（frame 框架 / surface 面 / solid 体块 / link 连接）',
      },
      include: {
        type: 'array',
        items: { type: 'string', enum: DOCUMENT_INCLUDES },
        description:
          '附加块：joints 节点清单（id + 坐标 + 支座 / 局部坐标系标记）/ ' +
          'supports 带支座的结点（结点属性，无支座 id）/ loads 荷载汇总（缺省不含）',
      },
    },
    output: {
      // 摘要的**形状**随分页/过滤变化，这里只钉"必须是一个对象"：
      // 把整份 schema 抄一遍会与 `DocumentSummary` 形成第二份真相。
      schema: { type: 'object', properties: {}, additionalProperties: true },
      // 工具事件里只显示一句人话；模型拿到的是 `{ok, result}` 的规范值。
      render: () => [{ type: 'text', text: '已读取当前结构文档 v9 摘要（joints / 构件清单 / 工况 / 组合）' }],
    },
    execute(args) {
      const document = deps.analysis.document()
      const scale = documentScale(document)
      if (scale.tooLarge) {
        throw new Error(
          `文档过大（构件 ${scale.members} / ${scale.limits.members}，` +
            `荷载 ${scale.loads} / ${scale.limits.loads}）：struct.get_document 不返回整份摘要。` +
            '请先用 struct.get_document_sample 看计数与前 N 个样本、struct.get_document_stats 看分组/范围/异常，' +
            '再用 struct.query_document 按特征筛选/排序/分页；不要一次读整份文档。',
        )
      }
      return summarizeDocument(document, args)
    },
  })
}
