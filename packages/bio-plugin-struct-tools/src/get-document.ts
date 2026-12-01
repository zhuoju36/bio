/**
 * `struct.get_document`：让模型**先看懂当前模型**，再决定调用哪个工具。
 *
 * ## 为什么需要它
 *
 * `struct.run` / `struct.check` / `struct.query_result` 都假设调用方已经知道
 * "这份文档里有哪些构件、什么工况"。模型没有眼睛：不先给它一份**分页的**
 * 构件清单与工况/组合清单，它只能编 id，或者反复猜名字。
 *
 * ## 三条边界
 *
 * 1. **只读**：只调 `analysis.document()`（深副本），不碰 edit / run / 缓存。
 * 2. **不吐求解结果**：结果仍由 `struct.run` / `struct.query_result` 提供；
 *    这里只描述"输入长什么样"，避免把过期结果混进上下文。
 * 3. **大文档必须分页**：构件默认 100、上限 500；节点/支座列表另有 200 条硬上限，
 *    荷载只给按 kind/pattern 的计数。9800 构件的模型一次吐出来既塞不下，
 *    也会把真正有用的 id 埋掉。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import { MEMBER_KINDS } from '@building-in-one/bio-struct-analysis'
import type { MemberKind, ProjectDocument } from '@building-in-one/bio-struct-analysis'

import type { StructToolDeps } from './tools.ts'

/** 构件分页默认值 / 上限。 */
export const MEMBER_PAGE_DEFAULT = 100
export const MEMBER_PAGE_MAX = 500
/** 节点、支座这类"短列表"的单次硬上限（它们不是分页对象，只是防止病态文档）。 */
export const SHORT_LIST_CAP = 200

/** `include` 允许的附加块。 */
export const DOCUMENT_INCLUDES = ['nodes', 'supports', 'loads'] as const
export type DocumentInclude = (typeof DOCUMENT_INCLUDES)[number]

/** 构件摘要的一条。 */
export interface MemberSummary {
  readonly id: number
  readonly kind: MemberKind
  readonly name?: string
  readonly sectionId?: number
  readonly materialId?: number
  /** 控制点（米）：框架两个端点，面两个对角角点。 */
  readonly points: readonly (readonly [number, number, number])[]
  /** 面构件角点（3 = 三角面，4 = 四角面）；框架 / 体块没有。 */
  readonly corners?: readonly (readonly [number, number, number])[]
  readonly surfaceBehavior?: string
}

/** `struct.get_document` 的参数（已归一化）。 */
export interface DocumentSummaryOptions {
  readonly limit?: number
  readonly offset?: number
  readonly kind?: MemberKind
  readonly include?: readonly DocumentInclude[]
}

/** `struct.get_document` 的规范值。 */
export interface DocumentSummary {
  readonly guid: string
  readonly name: string
  readonly formatVersion: number
  readonly units: string
  readonly conventions: string
  readonly counts: {
    readonly members: number
    readonly membersByKind: Readonly<Record<MemberKind, number>>
    readonly nodes: number
    readonly supports: number
    readonly loads: number
    readonly patterns: number
    readonly cases: number
    readonly combinations: number
    readonly frameSections: number
    readonly surfaceSections: number
    readonly materials: number
    readonly groups: number
  }
  readonly members: {
    readonly total: number
    readonly offset: number
    readonly limit: number
    readonly returned: number
    readonly hasMore: boolean
    readonly kind?: MemberKind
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
    readonly factorCount: number
  }[]
  readonly nodes?: {
    readonly total: number
    readonly returned: number
    readonly truncated: boolean
    readonly items: readonly (readonly [number, number, number])[]
  }
  readonly supports?: {
    readonly total: number
    readonly returned: number
    readonly truncated: boolean
    readonly items: readonly {
      readonly id: number
      readonly preset: string
      readonly target: unknown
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

/** 规范值里的点：元组，不是对象（模型读坐标比读 `{x,y,z}` 便宜）。 */
function pointOf(point: readonly [number, number, number]): readonly [number, number, number] {
  return [point[0], point[1], point[2]]
}

/** 构件 → 摘要（只带模型定位所需的字段，不带派生/结果）。 */
function memberSummary(member: ProjectDocument['members'][number]): MemberSummary {
  return {
    id: member.id,
    kind: member.kind,
    ...(member.name === undefined ? {} : { name: member.name }),
    ...(member.sectionId === undefined ? {} : { sectionId: member.sectionId }),
    ...(member.materialId === undefined ? {} : { materialId: member.materialId }),
    points: member.points.map(pointOf),
    ...(Array.isArray(member.corners) ? { corners: member.corners.map(pointOf) } : {}),
    ...(member.surface?.behavior === undefined
      ? {}
      : { surfaceBehavior: member.surface.behavior }),
  }
}

/**
 * 把文档整理成模型能直接读的摘要。
 *
 * 这是一个**纯函数**：畸形输入（未知 kind、负 offset、include 里带未知值）
 * 都退回缺省并继续，不抛 TypeError——工具层要能在坏文档上回答"哪里坏了"。
 */
export function summarizeDocument(
  document: ProjectDocument,
  options: DocumentSummaryOptions = {},
): DocumentSummary {
  const limit = pageNumber(options.limit, MEMBER_PAGE_DEFAULT, 1, MEMBER_PAGE_MAX)
  const offset = pageNumber(options.offset, 0, 0, Number.MAX_SAFE_INTEGER)
  const kind =
    typeof options.kind === 'string' && (MEMBER_KINDS as readonly string[]).includes(options.kind)
      ? (options.kind as MemberKind)
      : undefined
  const include = Array.isArray(options.include) ? options.include : []

  const membersByKind: Record<MemberKind, number> = { frame: 0, surface: 0, solid: 0 }
  for (const member of document.members) {
    if (member.kind in membersByKind) membersByKind[member.kind] += 1
  }

  const filtered =
    kind === undefined ? document.members : document.members.filter((member) => member.kind === kind)
  const page = filtered.slice(offset, offset + limit)

  const totalLoads = document.patterns.reduce((sum, pattern) => sum + pattern.loads.length, 0)

  const summary: DocumentSummary = {
    guid: document.guid,
    name: document.name,
    formatVersion: document.formatVersion,
    units: document.units,
    conventions: document.conventions,
    counts: {
      members: document.members.length,
      membersByKind,
      nodes: document.isolatedNodes?.length ?? 0,
      supports: document.supports.length,
      loads: totalLoads,
      patterns: document.patterns.length,
      cases: document.loadCases.length,
      combinations: document.loadCombinations.length,
      frameSections: document.frameSections.length,
      surfaceSections: document.surfaceSections.length,
      materials: document.materials.length,
      groups: document.groups.length,
    },
    members: {
      total: filtered.length,
      offset,
      limit,
      returned: page.length,
      hasMore: offset + page.length < filtered.length,
      ...(kind === undefined ? {} : { kind }),
      items: page.map(memberSummary),
    },
    patterns: document.patterns.map((pattern) => ({
      id: pattern.id,
      name: pattern.name,
      kind: pattern.kind,
      count: pattern.loads.length,
      ...(pattern.selfWeightMultiplier === undefined
        ? {}
        : { selfWeightMultiplier: pattern.selfWeightMultiplier }),
    })),
    cases: document.loadCases.map((loadCase) => ({
      name: loadCase.name,
      type: loadCase.type,
      patternCount: Array.isArray(loadCase.loads) ? loadCase.loads.length : 0,
    })),
    combinations: document.loadCombinations.map((combination) => ({
      name: combination.name,
      kind: combination.kind,
      ...(combination.category === undefined ? {} : { category: combination.category }),
      factorCount: Object.keys(combination.factors).length,
    })),
    ...(include.includes('nodes') ? { nodes: summarizeNodes(document) } : {}),
    ...(include.includes('supports') ? { supports: summarizeSupports(document) } : {}),
    ...(include.includes('loads') ? { loads: summarizeLoads(document) } : {}),
  }

  return summary
}

/** 孤立节点摘要（硬上限 {@link SHORT_LIST_CAP}）。 */
function summarizeNodes(document: ProjectDocument): NonNullable<DocumentSummary['nodes']> {
  const nodes = document.isolatedNodes ?? []
  const items = nodes.slice(0, SHORT_LIST_CAP).map(pointOf)
  return {
    total: nodes.length,
    returned: items.length,
    truncated: items.length < nodes.length,
    items,
  }
}

/** 支座摘要（硬上限 {@link SHORT_LIST_CAP}）。 */
function summarizeSupports(document: ProjectDocument): NonNullable<DocumentSummary['supports']> {
  const items = document.supports.slice(0, SHORT_LIST_CAP).map((support) => ({
    id: support.id,
    preset: support.preset,
    target: support.target,
    ...(support.fixed === undefined ? {} : { fixed: support.fixed }),
  }))
  return {
    total: document.supports.length,
    returned: items.length,
    truncated: items.length < document.supports.length,
    items,
  }
}

/** 荷载摘要：按 kind 与按 pattern 两种口径（不展开单条荷载）。 */
function summarizeLoads(document: ProjectDocument): NonNullable<DocumentSummary['loads']> {
  const byKind: Record<string, number> = {}
  for (const pattern of document.patterns) {
    byKind[pattern.kind] = (byKind[pattern.kind] ?? 0) + pattern.loads.length
  }
  return {
    total: document.patterns.reduce((sum, pattern) => sum + pattern.loads.length, 0),
    byKind,
    byPattern: document.patterns.map((pattern) => ({
      id: pattern.id,
      name: pattern.name,
      kind: pattern.kind,
      count: pattern.loads.length,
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
      '读当前结构文档的摘要：名称/版本/单位、构件数量按种类、分页构件清单' +
      '（id/kind/name/section/material/points）、荷载样式、工况与组合清单。' +
      '**定位构件 id、确认工况名之前先调它**，不要编 id。' +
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
        enum: MEMBER_KINDS,
        description: '只列某一种构件（frame 框架 / surface 面 / solid 体块）',
      },
      include: {
        type: 'array',
        items: { type: 'string', enum: DOCUMENT_INCLUDES },
        description: '附加块：nodes 孤立节点 / supports 支座 / loads 荷载汇总（缺省不含）',
      },
    },
    output: {
      // 摘要的**形状**随分页/过滤变化，这里只钉"必须是一个对象"：
      // 把整份 schema 抄一遍会与 `DocumentSummary` 形成第二份真相。
      schema: { type: 'object', properties: {}, additionalProperties: true },
      // 工具事件里只显示一句人话；模型拿到的是 `{ok, result}` 的规范值。
      render: () => [{ type: 'text', text: '已读取当前结构文档摘要（构件清单 / 工况 / 组合）' }],
    },
    execute(args) {
      const document = deps.analysis.document()
      return summarizeDocument(document, args)
    },
  })
}
