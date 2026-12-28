/**
 * 多高层的**服务端编排面**（ADR-0085 M1）：楼层清单、显式楼层指定 / 取消、
 * 自动划层，以及给 HTTP 路由与 AI 工具共用的纯请求处理。
 *
 * 这一层不 import cordis / HTTP / DOM：它只接收 `StructAnalysisService`，
 * 所有写操作都走 `service.edit(...)`（可撤销命令栈、文档级事件、与求解互斥
 * 由编排层统一负责），因此 HTTP 与 AI 工具不会各自实现一套第二条写路径。
 */

import type {
  GroupV7,
  JsonValue,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import {
  STOREY_ELEVATION_TOLERANCE,
  explicitStoreyJointIds,
  explicitStoreyMemberIds,
  parseStoreyAttribute,
  proposeExplicitStoreys,
  storeyAttributeOf,
  storeyDisplayOrder,
  storeyFormOf,
  storeyGeometry,
  storeyGroups,
  storeyMembers,
  suggestStoreyGeometry,
} from './storey.ts'
import type {
  ExplicitStoreyProposalOptions,
  ProposedExplicitStorey,
  StoreyAttribute,
  StoreyGeometry,
} from './storey.ts'

/** 一条可操作的问题（与 HTTP 路由/工具的错误体同形）。 */
export interface StoreyApiIssue {
  readonly code: string
  readonly message: string
  readonly field: string
}

/** 楼层清单的一项（显式 + 兼容规则组，含成员/节点与建议几何）。 */
export interface StoreyListEntry {
  readonly groupId: number
  readonly name: string
  readonly kind: string
  readonly membership: 'explicit' | 'resolved'
  readonly form: 'explicit' | 'resolved'
  readonly storey: StoreyAttribute | null
  readonly storeyError: string | null
  readonly tower: string | null
  readonly order: number
  readonly elevation: number | null
  readonly height: number | null
  readonly memberCount: number
  readonly jointCount: number
  /** 非 link 构件成员（含 frame / surface / solid / cable）。 */
  readonly memberIds: readonly number[]
  /** link 成员（`members[kind:'link']`）；与 memberIds 分开供视口事件使用。 */
  readonly linkIds: readonly number[]
  readonly jointIds: readonly number[]
  /** 显式编组按自身节点 Z 范围推算的建议几何（纯楼面会是 height 0）。 */
  readonly suggested: StoreyGeometry | null
}

function issue(code: string, message: string, field: string): StoreyApiIssue {
  return { code, message, field }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function jointIdsOfMembers(doc: ProjectDocumentV8, memberIds: readonly number[]): readonly number[] {
  const wanted = new Set(memberIds)
  const ids = new Set<number>()
  if (!Array.isArray(doc.members)) return []
  for (const member of doc.members) {
    if (!wanted.has(member.id)) continue
    if (!Array.isArray(member.joints)) continue
    for (const jointId of member.joints) {
      if (typeof jointId === 'number' && Number.isInteger(jointId) && jointId > 0) ids.add(jointId)
    }
  }
  return [...ids].sort((left, right) => left - right)
}

/** 把成员 id 拆成非 link 构件与 link（视口事件把 links 单列，不能混进 members）。 */
function splitLinkMembers(
  doc: ProjectDocumentV8,
  memberIds: readonly number[],
): { readonly memberIds: readonly number[]; readonly linkIds: readonly number[] } {
  const linkIds = new Set<number>()
  if (Array.isArray(doc.members)) {
    for (const member of doc.members) {
      if (member.kind === 'link') linkIds.add(member.id)
    }
  }
  const regular: number[] = []
  const links: number[] = []
  for (const id of memberIds) {
    if (linkIds.has(id)) links.push(id)
    else regular.push(id)
  }
  return { memberIds: regular, linkIds: links }
}

function storeyEntryOf(doc: ProjectDocumentV8, group: GroupV7): StoreyListEntry {
  // 未指定 attributes.storey 的显式编组还不是“楼层编组”，但仍按显式语义给出
  // 自身成员 / 节点 / 几何推算结果（ADR-0085 §4.2：列表要展示全部显式编组并
  // 支持一键按 Z 范围推算）。
  const form = storeyFormOf(group)
  const explicit = form === 'explicit'
  const parsed = storeyAttributeOf(group)
  const unassignedExplicit = explicit && !Object.hasOwn(group.attributes ?? {}, 'storey')
  const geometry = storeyGeometry(group)
  const allMemberIds = explicit ? explicitStoreyMemberIds(doc, group) : storeyMembers(doc, group)
  const { memberIds, linkIds } = splitLinkMembers(doc, allMemberIds)
  const jointIds = explicit
    ? explicitStoreyJointIds(doc, group)
    : jointIdsOfMembers(doc, allMemberIds)
  return {
    groupId: group.id,
    name: group.name,
    kind: group.kind,
    membership: form,
    form,
    storey: parsed.ok ? parsed.value : null,
    storeyError: parsed.ok ? null : unassignedExplicit ? null : parsed.reason,
    tower: parsed.ok ? (parsed.value.tower ?? null) : null,
    order: storeyDisplayOrder(group),
    elevation: geometry?.elevation ?? null,
    height: geometry?.height ?? null,
    memberCount: memberIds.length + linkIds.length,
    jointCount: jointIds.length,
    memberIds,
    linkIds,
    jointIds,
    suggested: explicit ? (suggestStoreyGeometry(doc, group) ?? null) : null,
  }
}

/** 当前文档全部楼层编组（显式 + 兼容规则组），供「指定楼层 / 楼层表」使用。 */
export function storeyList(doc: ProjectDocumentV8): readonly StoreyListEntry[] {
  return storeyGroups(doc).map((group) => storeyEntryOf(doc, group))
}

/** 当前文档全部显式编组（含尚未指定为楼层的），供「指定楼层」对话框选择。 */
export function explicitGroupList(doc: ProjectDocumentV8): readonly StoreyListEntry[] {
  const groups = Array.isArray(doc.groups) ? doc.groups : []
  return groups
    .filter((group) => storeyFormOf(group) === 'explicit')
    .map((group) => storeyEntryOf(doc, group))
}

/** 一次显式楼层指定 / 取消的输入（扁平字段；`clear: true` = 删除 attributes.storey）。 */
export interface StoreyAssignmentInput {
  readonly groupId: number
  readonly elevation?: number
  readonly height?: number
  readonly tower?: string
  readonly order?: number
  readonly clear?: boolean
}

interface ParsedAssignment {
  readonly groupId: number
  readonly storey: StoreyAttribute | null
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseAssignments(
  doc: ProjectDocumentV8,
  raw: unknown,
): { readonly ok: true; readonly assignments: readonly ParsedAssignment[] } | { readonly ok: false; readonly issues: readonly StoreyApiIssue[] } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      issues: [
        issue(
          'storey-assignments-invalid',
          'assignments 必须是非空数组：[{ groupId, elevation, height, tower?, order? } | { groupId, clear:true }]。',
          'assignments',
        ),
      ],
    }
  }
  const issues: StoreyApiIssue[] = []
  const parsed: ParsedAssignment[] = []
  const seen = new Set<number>()
  for (const [index, item] of (raw as readonly unknown[]).entries()) {
    const field = `assignments[${index}]`
    if (!isRecord(item)) {
      issues.push(issue('storey-assignment-invalid', '每一项必须是对象。', field))
      continue
    }
    const groupId = item['groupId']
    if (typeof groupId !== 'number' || !Number.isInteger(groupId) || groupId <= 0) {
      issues.push(issue('storey-group-id-invalid', 'groupId 必须是正整数。', `${field}.groupId`))
      continue
    }
    if (seen.has(groupId)) {
      issues.push(
        issue(
          'storey-group-duplicate',
          `编组 ${groupId} 在同一次请求里出现多次；请合并为一条。`,
          `${field}.groupId`,
        ),
      )
      continue
    }
    seen.add(groupId)
    const group = doc.groups.find((candidate) => candidate.id === groupId)
    if (group === undefined) {
      issues.push(
        issue(
          'storey-group-not-found',
          `编组 id ${groupId} 不在当前文档中，可能已被删除。`,
          `${field}.groupId`,
        ),
      )
      continue
    }
    if (storeyFormOf(group) !== 'explicit') {
      issues.push(
        issue(
          'storey-group-not-explicit',
          `编组 ${group.name}（id ${groupId}）不是显式编组：` +
            '只有 membership: explicit 的通用编组可以写入 attributes.storey（规则楼层组请直接改 elevation/height 属性）。',
          `${field}.groupId`,
        ),
      )
      continue
    }
    if (item['clear'] === true) {
      if (item['elevation'] !== undefined || item['height'] !== undefined || item['storey'] !== undefined) {
        issues.push(
          issue(
            'storey-clear-conflict',
            `编组 ${groupId} 同时给了 clear:true 与楼层属性；请只保留一种意图。`,
            field,
          ),
        )
        continue
      }
      parsed.push({ groupId, storey: null })
      continue
    }
    if (item['storey'] !== undefined) {
      const result = parseStoreyAttribute(item['storey'])
      if (!result.ok) {
        issues.push(issue('storey-attributes-invalid', result.reason, `${field}.storey`))
        continue
      }
      parsed.push({ groupId, storey: result.value })
      continue
    }
    const result = parseStoreyAttribute({
      elevation: item['elevation'],
      height: item['height'],
      ...(item['tower'] === undefined ? {} : { tower: item['tower'] }),
      ...(item['order'] === undefined ? {} : { order: item['order'] }),
    })
    if (!result.ok) {
      issues.push(issue('storey-attributes-invalid', result.reason, field))
      continue
    }
    parsed.push({ groupId, storey: result.value })
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, assignments: parsed }
}

function storeyJsonValue(storey: StoreyAttribute): Readonly<Record<string, JsonValue>> {
  return {
    elevation: storey.elevation,
    height: storey.height,
    ...(storey.tower === undefined ? {} : { tower: storey.tower }),
    ...(storey.order === undefined ? {} : { order: storey.order }),
  }
}

function withStoreyAttribute(
  group: GroupV7,
  storey: StoreyAttribute | null,
): Omit<GroupV7, 'id'> {
  const attributes: Record<string, JsonValue> = { ...group.attributes }
  if (storey === null) delete attributes['storey']
  else attributes['storey'] = storeyJsonValue(storey)
  const { id: _id, ...rest } = group
  return { ...rest, attributes }
}

function proposeOptionsOf(
  payload: Readonly<Record<string, unknown>>,
): { readonly ok: true; readonly options: ExplicitStoreyProposalOptions } | { readonly ok: false; readonly issues: readonly StoreyApiIssue[] } {
  const rawOptions = isRecord(payload['options']) ? payload['options'] : payload
  const issues: StoreyApiIssue[] = []
  let tolerance: number | undefined
  const rawTolerance = rawOptions['tolerance']
  if (rawTolerance !== undefined) {
    if (
      typeof rawTolerance !== 'number' ||
      !Number.isFinite(rawTolerance) ||
      rawTolerance < 0
    ) {
      issues.push(
        issue(
          'storey-tolerance-invalid',
          `tolerance 必须是 >= 0 的有限数值（m），实际 ${String(rawTolerance)}。`,
          'tolerance',
        ),
      )
    } else {
      tolerance = rawTolerance
    }
  }
  let tower: string | undefined
  const rawTower = rawOptions['tower']
  if (rawTower !== undefined) {
    if (typeof rawTower !== 'string' || rawTower.trim() === '') {
      issues.push(issue('storey-tower-invalid', 'tower 必须是非空字符串塔号（省略 = 默认单塔）。', 'tower'))
    } else {
      tower = rawTower.trim()
    }
  }
  let namePrefix: string | undefined
  const rawPrefix = rawOptions['namePrefix']
  if (rawPrefix !== undefined) {
    if (typeof rawPrefix !== 'string') {
      issues.push(issue('storey-name-prefix-invalid', 'namePrefix 必须是字符串。', 'namePrefix'))
    } else {
      namePrefix = rawPrefix
    }
  }
  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    options: {
      ...(tolerance === undefined ? {} : { tolerance }),
      ...(tower === undefined ? {} : { tower }),
      ...(namePrefix === undefined ? {} : { namePrefix }),
    },
  }
}

/** 写操作的统一结果。 */
export type StoreyEditOutcome =
  | {
      readonly ok: true
      readonly action: 'set' | 'propose'
      readonly updated: number
      readonly created: number
      readonly groupIds: readonly number[]
      readonly notes: readonly string[]
      readonly storeys: readonly StoreyListEntry[]
      /** `action:'propose'` 且 `dryRun:true` 时的预览方案（不写文档）。 */
      readonly preview?: readonly ProposedExplicitStorey[]
    }
  | { readonly ok: false; readonly issues: readonly StoreyApiIssue[] }

/**
 * 处理一次楼层写请求（HTTP `POST /api/struct/multistory/storeys` 与 AI 工具共用）。
 *
 * `action: 'set'` 批量指定 / 更新 / 取消显式编组的 `attributes.storey`；
 * `action: 'propose'` 按当前模型 Z 标高聚类创建显式楼层编组。
 * 整个请求在 `service.edit(...)` 的**单个事务**里完成 = 一步撤销；任何校验
 * 失败都不写文档。
 */
export function storeyEditRequest(service: StructAnalysisService, payload: unknown): StoreyEditOutcome {
  if (!isRecord(payload)) {
    return {
      ok: false,
      issues: [issue('storey-request-invalid', '请求体必须是 JSON 对象。', 'body')],
    }
  }
  const action = payload['action']
  if (action !== 'set' && action !== 'propose') {
    return {
      ok: false,
      issues: [
        issue(
          'storey-action-invalid',
          `action=${String(action)} 不受支持；可用值：set / propose。`,
          'action',
        ),
      ],
    }
  }
  let doc: ProjectDocumentV8
  try {
    doc = service.document()
  } catch (error) {
    return {
      ok: false,
      issues: [
        issue(
          'storey-no-document',
          `当前没有打开的结构文档，无法处理楼层请求：${messageOf(error)}` +
            '请先打开或新建一个结构项目。',
          'document',
        ),
      ],
    }
  }

  if (action === 'set') {
    const parsed = parseAssignments(doc, payload['assignments'])
    if (!parsed.ok) return { ok: false, issues: parsed.issues }
    try {
      service.edit((store) => {
        store.transaction('指定楼层', (transactionStore) => {
          for (const assignment of parsed.assignments) {
            const group = transactionStore.getGroupV8(assignment.groupId)
            if (group === undefined) throw new Error(`未知分组: ${assignment.groupId}`)
            transactionStore.updateGroupV8(assignment.groupId, withStoreyAttribute(group, assignment.storey))
          }
        })
      })
    } catch (error) {
      return {
        ok: false,
        issues: [
          issue(
            'storey-set-failed',
            `写入 attributes.storey 失败：${messageOf(error)}`,
            'assignments',
          ),
        ],
      }
    }
    return {
      ok: true,
      action: 'set',
      updated: parsed.assignments.length,
      created: 0,
      groupIds: parsed.assignments.map((assignment) => assignment.groupId),
      notes: [
        `已更新 ${parsed.assignments.length} 个楼层编组` +
          `（其中取消指定 ${parsed.assignments.filter((item) => item.storey === null).length} 个）`,
      ],
      storeys: storeyList(service.document()),
    }
  }

  const options = proposeOptionsOf(payload)
  if (!options.ok) return { ok: false, issues: options.issues }
  const dryRun = payload['dryRun']
  if (dryRun !== undefined && typeof dryRun !== 'boolean') {
    return {
      ok: false,
      issues: [issue('storey-dry-run-invalid', 'dryRun 必须是布尔值或省略。', 'dryRun')],
    }
  }
  const proposals = proposeExplicitStoreys(doc, options.options)
  if (proposals.length === 0) {
    return {
      ok: true,
      action: 'propose',
      updated: 0,
      created: 0,
      groupIds: [],
      notes: ['当前模型没有可生成楼层的构件控制点（没有创建编组）。'],
      storeys: storeyList(doc),
      ...(dryRun === true ? { preview: [] } : {}),
    }
  }
  if (dryRun === true) {
    return {
      ok: true,
      action: 'propose',
      updated: 0,
      created: 0,
      groupIds: [],
      notes: [`预览到 ${proposals.length} 个楼层方案（尚未写入文档）`],
      storeys: storeyList(doc),
      preview: proposals,
    }
  }
  const createdGroupIds: number[] = []
  try {
    service.edit((store) => {
      store.transaction('自动划层', (transactionStore) => {
        const patches: {
          readonly id: number
          readonly patch: { readonly groupIds: readonly number[] | null }
        }[] = []
        const memberGroupAdds = new Map<number, readonly number[]>()
        for (const proposal of proposals) {
          const storey: StoreyAttribute = {
            elevation: proposal.geometry.elevation,
            height: proposal.geometry.height,
            ...(proposal.tower === undefined ? {} : { tower: proposal.tower }),
            order: proposal.order,
          }
          const groupId = transactionStore.addGroupV8({
            kind: 'storey',
            name: proposal.name,
            membership: 'explicit',
            order: proposal.geometry.elevation,
            ...(proposal.jointIds.length === 0 ? {} : { jointIds: proposal.jointIds }),
            attributes: { storey: storeyJsonValue(storey) },
          })
          createdGroupIds.push(groupId)
          for (const memberId of proposal.memberIds) {
            const existing = memberGroupAdds.get(memberId) ?? []
            memberGroupAdds.set(memberId, [...existing, groupId])
          }
        }
        for (const member of transactionStore.membersV8()) {
          const additions = memberGroupAdds.get(member.id)
          if (additions === undefined || additions.length === 0) continue
          const current = Array.isArray(member.groupIds) ? member.groupIds : []
          const next = [...new Set([...current, ...additions])].sort((left, right) => left - right)
          patches.push({
            id: member.id,
            patch: { groupIds: next.length === 0 ? null : next },
          })
        }
        if (patches.length > 0) transactionStore.updateMemberPatchesV8(patches)
      })
    })
  } catch (error) {
    return {
      ok: false,
      issues: [
        issue(
          'storey-propose-failed',
          `自动划层写入失败：${messageOf(error)}（当前编辑事务没有生效，未留下半成品）`,
          'options',
        ),
      ],
    }
  }
  return {
    ok: true,
    action: 'propose',
    updated: 0,
    created: createdGroupIds.length,
    groupIds: createdGroupIds,
    notes: [
      `已按模型标高创建 ${createdGroupIds.length} 个显式楼层编组（每个楼层一个组，可一步撤销）`,
    ],
    storeys: storeyList(service.document()),
  }
}

/** 当前楼层清单（读请求）：楼层编组 + 全部显式编组（供指定楼层对话框）。 */
export function storeyListRequest(service: StructAnalysisService):
  | {
      readonly ok: true
      readonly storeys: readonly StoreyListEntry[]
      readonly explicitGroups: readonly StoreyListEntry[]
    }
  | { readonly ok: false; readonly issues: readonly StoreyApiIssue[] } {
  let doc: ProjectDocumentV8
  try {
    doc = service.document()
  } catch (error) {
    return {
      ok: false,
      issues: [
        issue(
          'storey-no-document',
          `当前没有打开的结构文档：${messageOf(error)}请先打开或新建一个结构项目。`,
          'document',
        ),
      ],
    }
  }
  return { ok: true, storeys: storeyList(doc), explicitGroups: explicitGroupList(doc) }
}

/** 显式编组自动推算建议几何的输入（对话框用 `storeyList.suggested` 即可）。 */
export function suggestStoreyGeometryForGroup(
  doc: ProjectDocumentV8,
  groupId: number,
): StoreyGeometry | undefined {
  const group = doc.groups.find((candidate) => candidate.id === groupId)
  if (group === undefined) return undefined
  return suggestStoreyGeometry(doc, group)
}

/** 供日志/测试引用的默认容差（与 storey.ts 同源）。 */
export const DEFAULT_STOREY_PROPOSAL_TOLERANCE = STOREY_ELEVATION_TOLERANCE
