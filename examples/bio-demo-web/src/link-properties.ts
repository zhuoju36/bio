/**
 * Link 属性库（v10 / ADR-0100）的编辑端点：与 HTTP 无关的纯函数。
 *
 * ```
 * POST /api/struct/definitions/link-property
 *   { action:'create', linkProperty:{ name, type, directions, … } }
 *   { action:'update', id | name, linkProperty:{ … } }
 *   { action:'delete', id | name }
 * ```
 *
 * 与材料 / 截面定义同一套约定：
 *  - 字段级校验在 `edit()` 之前完成，一次列全（`field` 指到 `linkProperty.<字段>`）；
 *  - 写文档统一走 `edit()`（可撤销、发文档事件、与求解互斥）；
 *  - 名称在 `linkProperties` 内唯一，被 Link 构件引用时拒绝删除；
 *  - 权威校验仍是 `bio-struct-analysis` 的 v10 校验器（这里不重写方向属性规则）。
 *
 * 成功响应带 `issues`（编辑后整份文档的校验结果，含 warning），与 Link 编辑
 * 端点的成功响应同口径；失败响应 `{ error:{ code, message, field } }` 与
 * `definitions.ts` 完全一致。
 */

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  LINK_PROPERTY_TYPES,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentIssue,
  LinkPropertyDef,
  LinkPropertyType,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type { StructModelStore } from '@building-in-one/bio-struct-model'

/** 本模块用到的服务面（`ctx.structAnalysis` 与测试替身都满足）。 */
export interface LinkPropertyService {
  /** 当前文档的 v10 形状（深副本）。未打开时抛可操作错误。 */
  document(): ProjectDocumentV8
  /** 一次可撤销编辑；回调里抛错时不吞异常。 */
  edit(mutate: (store: StructModelStore) => void): void
}

/** 一条可操作错误（形状与 `DefinitionError` 一致，客户端可共用同一套渲染）。 */
export interface LinkPropertyError {
  readonly code: string
  readonly message: string
  readonly field: string
}

export type LinkPropertyAction = 'create' | 'update' | 'delete'

/** 一次 Link 属性编辑的结果。 */
export type LinkPropertyMutation =
  | {
      readonly ok: true
      readonly kind: 'link-property'
      readonly action: LinkPropertyAction
      /** Link 属性的字符串 id（`linkprop-<N>`）。 */
      readonly id: string
      /** 写后的定义（删除时为被删除的原定义，便于工具摘要）。 */
      readonly linkProperty: LinkPropertyDef
      /** 编辑后整份文档的校验结果（error + warning）。 */
      readonly issues: readonly DocumentIssue[]
    }
  | { readonly ok: false; readonly error: LinkPropertyError }

/** 文档里的 Link 属性列表；缺省 = 空数组（旧文档没有该字段）。 */
export function linkPropertiesSnapshot(service: LinkPropertyService): readonly LinkPropertyDef[] {
  const document = service.document()
  return Array.isArray(document.linkProperties) ? document.linkProperties : []
}

/* ────────────────────────────── 小工具 ────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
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
  return error instanceof Error ? error.message : String(error)
}

function fail(code: string, message: string, field: string): LinkPropertyMutation {
  return { ok: false, error: { code, message, field } }
}

function currentDocument(
  service: LinkPropertyService,
):
  | { readonly ok: true; readonly document: ProjectDocumentV8 }
  | { readonly ok: false; readonly error: LinkPropertyError } {
  try {
    return { ok: true, document: service.document() }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'document-missing',
        message:
          `还没有打开项目文档，无法编辑 Link 属性：${messageOf(error)}。` +
          '请先在演示页打开一个工作区（或调用 POST /api/struct/open）。',
        field: 'document',
      },
    }
  }
}

/* ─────────────────────────── 候选解析 / 校验 ─────────────────────────── */

/** `LinkPropertyDef` 允许出现的顶层字段（`id` 由端点生成 / 保持）。 */
const LINK_PROPERTY_FIELDS = [
  'id',
  'name',
  'type',
  'mass',
  'weight',
  'rotInertia',
  'defLength',
  'defArea',
  'pDelta',
  'directions',
  'coupledStiffness',
  'coupledDamping',
  'frequencyDependent',
] as const

function isLinkPropertyType(value: unknown): value is LinkPropertyType {
  return typeof value === 'string' && (LINK_PROPERTY_TYPES as readonly string[]).includes(value)
}

/** 只放一条 Link 属性的最小 v10 文档（候选校验用）。 */
function syntheticDocument(linkProperties: readonly LinkPropertyDef[]): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: 'link-property-check',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1,
    nextJointId: 1,
    joints: [],
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    linkProperties,
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** 候选定义过 v10 校验器，取第一条指向该候选的 error（字段路径迁到 `linkProperty.`）。 */
function validateLinkPropertyCandidate(candidate: LinkPropertyDef): LinkPropertyError | undefined {
  const issues = validateProjectDocumentV8(syntheticDocument([candidate])).issues
  const prefix = 'linkProperties[0]'
  for (const issue of issues) {
    if (issue.severity !== 'error') continue
    const subject = issue.subject === undefined ? '' : String(issue.subject)
    if (subject !== prefix && !subject.startsWith(`${prefix}.`)) continue
    return {
      code: issue.code,
      message: issue.message,
      field: `linkProperty${subject.slice(prefix.length)}`,
    }
  }
  return undefined
}

interface ParsedLinkProperty {
  readonly name: string
  readonly definition: Omit<LinkPropertyDef, 'id'>
}

/**
 * 解析请求里的 `linkProperty`（完整定义，不是补丁）。
 *
 * `create` 不接受 `id`（端点生成唯一 id）；`update` 允许带与目标相同的 id
 * （工具 / 客户端读回再写），与目标不同的 id 显式拒绝而不是悄悄改主键。
 */
function parseLinkProperty(
  raw: unknown,
  mode: { readonly action: 'create' } | { readonly action: 'update'; readonly id: string },
): { readonly ok: true; readonly value: ParsedLinkProperty } | { readonly ok: false; readonly error: LinkPropertyError } {
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: {
        code: 'link-property-invalid',
        message:
          '缺少 linkProperty 对象：请求体应形如 ' +
          '{"action":"create","linkProperty":{"name":"隔震垫","type":"linear","directions":{…}}}。' +
          `实际 ${describeValue(raw)}。`,
        field: 'linkProperty',
      },
    }
  }
  const unknown = Object.keys(raw).filter(
    (key) => !(LINK_PROPERTY_FIELDS as readonly string[]).includes(key),
  )
  if (unknown.length > 0) {
    return {
      ok: false,
      error: {
        code: 'link-property-field-unsupported',
        message:
          `Link 属性含未知字段 ${unknown.map((key) => JSON.stringify(key)).join('、')}；` +
          `可用字段：${LINK_PROPERTY_FIELDS.join(' / ')}。`,
        field: `linkProperty.${unknown[0] ?? ''}`,
      },
    }
  }
  const name = isNonEmptyString(raw['name']) ? raw['name'].trim() : ''
  if (name === '') {
    return {
      ok: false,
      error: {
        code: 'link-property-name-invalid',
        message: 'Link 属性名称不能为空（linkProperty.name 必须是非空字符串）。',
        field: 'linkProperty.name',
      },
    }
  }
  const type = raw['type']
  if (!isLinkPropertyType(type)) {
    return {
      ok: false,
      error: {
        code: 'link-property-type-invalid',
        message:
          `Link 属性类型必须是 ${LINK_PROPERTY_TYPES.join(' / ')} 之一，` +
          `实际 ${describeValue(type)}。`,
        field: 'linkProperty.type',
      },
    }
  }
  const rawId = raw['id']
  if (mode.action === 'create') {
    if (rawId !== undefined) {
      return {
        ok: false,
        error: {
          code: 'link-property-id-not-allowed',
          message:
            '新建 Link 属性的 id 由服务端生成（linkprop-<N>），请求里不要带 linkProperty.id；' +
            '创建后用返回的 id 引用它。',
          field: 'linkProperty.id',
        },
      }
    }
  } else if (rawId !== undefined) {
    if (typeof rawId !== 'string' || rawId !== mode.id) {
      return {
        ok: false,
        error: {
          code: 'link-property-id-immutable',
          message:
            `Link 属性 id 不可修改：目标是 ${JSON.stringify(mode.id)}，` +
            `但 linkProperty.id=${describeValue(rawId)}。要换 id 请删除后重建。`,
          field: 'linkProperty.id',
        },
      }
    }
  }
  // 只搬运已知字段；id 由调用方在验证时补上。其余字段（directions / 矩阵 /
  // 频变属性）交给 v10 校验器逐条检查，不在这里重写第二套规则。
  const definition: Record<string, unknown> = {}
  for (const key of LINK_PROPERTY_FIELDS) {
    if (key === 'id') continue
    if (Object.hasOwn(raw, key) && raw[key] !== undefined) definition[key] = raw[key]
  }
  definition['name'] = name
  definition['type'] = type
  return {
    ok: true,
    value: { name, definition: definition as unknown as Omit<LinkPropertyDef, 'id'> },
  }
}

/** 文档里下一个可用的 `linkprop-<N>` id（避开所有既有 id，包括非标准命名）。 */
function allocateLinkPropertyId(existing: readonly LinkPropertyDef[]): string {
  const used = new Set(existing.map((property) => property.id))
  let max = 0
  for (const id of used) {
    const match = /^linkprop-(\d+)$/.exec(id)
    if (match === null) continue
    const value = Number(match[1])
    if (Number.isSafeInteger(value) && value > max) max = value
  }
  let next = max + 1
  while (used.has(`linkprop-${String(next)}`)) next += 1
  return `linkprop-${String(next)}`
}

function documentIssuesOf(document: ProjectDocumentV8): readonly DocumentIssue[] {
  return validateProjectDocumentV8(document).issues
}

/* ─────────────────────────── 主入口 ─────────────────────────── */

/**
 * 处理一次 Link 属性编辑（create / update / delete）。
 *
 * `remove` 与 `delete` 是同一动作的两种写法（与材料 / 截面端点一致）。
 */
export function linkPropertyRequest(
  service: LinkPropertyService,
  payload: unknown,
): LinkPropertyMutation {
  if (!isRecord(payload)) {
    return fail('invalid-request', '请求体必须是对象。', 'body')
  }
  const rawAction = payload['action']
  const action = rawAction === 'remove' ? 'delete' : rawAction
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return fail(
      'action-invalid',
      `action 必须是 create / update / delete 之一（remove 是 delete 的别名），实际 ${describeValue(action)}。`,
      'action',
    )
  }

  const current = currentDocument(service)
  if (!current.ok) return { ok: false, error: current.error }
  const document = current.document
  const properties = Array.isArray(document.linkProperties) ? document.linkProperties : []

  // 主键别名：id 优先；只给 name 时按名字解析成 id（与截面 / 材料同一口径）。
  const rawId = action === 'create' ? undefined : payload['id']
  const rawName = action === 'create' ? undefined : payload['name']
  let targetId = isNonEmptyString(rawId) ? rawId : undefined
  if (targetId === undefined && isNonEmptyString(rawName)) {
    const name = rawName.trim()
    targetId = properties.find((property) => property.name.trim() === name)?.id
    if (targetId === undefined) {
      return fail(
        'link-property-not-found',
        `Link 属性「${name}」不在当前文档中（可能已删除、名称拼错）。` +
          '请先用 struct.list_link_properties / GET /api/struct/definitions 查真实 id。',
        'name',
      )
    }
  }
  if (action !== 'create' && targetId === undefined) {
    return fail(
      'id-invalid',
      `${action === 'delete' ? '删除' : '更新'} Link 属性需要非空字符串 id（如 linkprop-1）或名称 name，` +
        `实际 ${describeValue(rawId ?? rawName)}。`,
      'id',
    )
  }
  const existing = targetId === undefined
    ? undefined
    : properties.find((property) => property.id === targetId)
  if (action !== 'create' && existing === undefined) {
    return fail(
      'link-property-not-found',
      `Link 属性 id ${describeValue(targetId)} 不在当前文档中（可能已删除）。`,
      'id',
    )
  }

  if (action === 'delete') {
    const property = existing
    if (property === undefined || targetId === undefined) {
      return fail('link-property-not-found', `Link 属性 id ${describeValue(targetId)} 不在当前文档中。`, 'id')
    }
    const references = document.members.filter(
      (member) => member.kind === 'link' && member.linkPropertyId === property.id,
    )
    if (references.length > 0) {
      const shown = references.slice(0, 8).map((member) => `#${member.id}`).join('、')
      return fail(
        'link-property-in-use',
        `Link 属性「${property.name}」（id ${property.id}）被 ${references.length} 根 Link 构件引用，不能删除。` +
          '请先把这些构件改到别的属性（或改用 stiffness 简写 / 删除构件），再删除该属性。' +
          `（引用方：${shown}${references.length > 8 ? ` 等 ${references.length} 根` : ''}）`,
        'id',
      )
    }
    try {
      service.edit((store) => {
        store.removeLinkProperty(property.id)
      })
    } catch (error) {
      return fail('link-property-delete-failed', messageOf(error), 'id')
    }
    const after = service.document()
    return {
      ok: true,
      kind: 'link-property',
      action,
      id: property.id,
      linkProperty: property,
      issues: documentIssuesOf(after),
    }
  }

  const rawProperty = payload['linkProperty'] ?? payload['property']
  if (action === 'create') {
    const parsed = parseLinkProperty(rawProperty, { action: 'create' })
    if (!parsed.ok) return { ok: false, error: parsed.error }
    if (properties.some((property) => property.name.trim() === parsed.value.name)) {
      return fail(
        'link-property-name-duplicate',
        `Link 属性名称「${parsed.value.name}」已存在，请换一个名字（Link 构件按 id 引用，但重名会让界面无法区分）。`,
        'linkProperty.name',
      )
    }
    const id = allocateLinkPropertyId(properties)
    const candidate: LinkPropertyDef = { ...parsed.value.definition, id }
    const invalid = validateLinkPropertyCandidate(candidate)
    if (invalid !== undefined) return { ok: false, error: invalid }
    let createdId = id
    try {
      service.edit((store) => {
        createdId = store.addLinkProperty(candidate)
      })
    } catch (error) {
      return fail('link-property-create-failed', messageOf(error), 'linkProperty')
    }
    const after = service.document()
    const created = (after.linkProperties ?? []).find((property) => property.id === createdId) ?? {
      ...candidate,
      id: createdId,
    }
    return {
      ok: true,
      kind: 'link-property',
      action,
      id: createdId,
      linkProperty: created,
      issues: documentIssuesOf(after),
    }
  }

  if (existing === undefined || targetId === undefined) {
    return fail('link-property-not-found', `Link 属性 id ${describeValue(targetId)} 不在当前文档中。`, 'id')
  }
  const parsed = parseLinkProperty(rawProperty, { action: 'update', id: targetId })
  if (!parsed.ok) return { ok: false, error: parsed.error }
  if (
    properties.some(
      (property) => property.id !== targetId && property.name.trim() === parsed.value.name,
    )
  ) {
    return fail(
      'link-property-name-duplicate',
      `Link 属性名称「${parsed.value.name}」已存在，请换一个名字（Link 构件按 id 引用，但重名会让界面无法区分）。`,
      'linkProperty.name',
    )
  }
  const candidate: LinkPropertyDef = { ...parsed.value.definition, id: targetId }
  const invalid = validateLinkPropertyCandidate(candidate)
  if (invalid !== undefined) return { ok: false, error: invalid }
  try {
    service.edit((store) => {
      store.updateLinkProperty(targetId as string, parsed.value.definition)
    })
  } catch (error) {
    return fail('link-property-update-failed', messageOf(error), 'linkProperty')
  }
  const after = service.document()
  const updated = (after.linkProperties ?? []).find((property) => property.id === targetId) ?? candidate
  return {
    ok: true,
    kind: 'link-property',
    action,
    id: targetId,
    linkProperty: updated,
    issues: documentIssuesOf(after),
  }
}
