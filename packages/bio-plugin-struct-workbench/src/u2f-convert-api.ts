/**
 * ADR-0098 §四.2：SAP 式 U2F 面导荷转换的 HTTP 无关请求入口。
 *
 * - 默认 `dryRun: true`：只返回转换计划与汇总，**不写文档、不占撤销步**；
 * - `dryRun: false`：在一次 `service.edit` 中开一层 `store.transaction`，把全部样式
 *   `transfer.method: 'u2f'` 更新与面 `surface.behavior: 'none'` 更新合成**一步撤销**，
 *   中途任一条失败由事务回滚文档与撤销栈；
 * - 写入前用 `deferLoadTransferGeometry: true` 对比新旧文档 error（ADR-0097 编辑快速校验）：
 *   只允许纯 U2F 转换，不允许顺带引入新的字段/引用错误。
 *
 * HTTP 层（`server.ts`）只负责模型锁 / 求解期拦截与历史快照登记，然后调用 `loadsApi.u2fConvertRequest`。
 */

import { planU2fConversion, validateDocumentForOpen } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentIssue,
  LoadPatternV7,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type { MemberV8Definition } from '@building-in-one/bio-struct-model'
import type { LoadService } from './loads.ts'
import type {
  U2fConvertSummary,
  U2fConvertWarning,
} from '@building-in-one/bio-struct-analysis'

export const U2F_CONVERT_ENDPOINT = '/api/struct/load-transfer/u2f-convert'

export interface U2fConvertHttpResult {
  readonly status: number
  readonly ok: boolean
  readonly body: Record<string, unknown>
}

interface PatternUpdate {
  readonly id: number
  readonly definition: Omit<LoadPatternV7, 'id'>
}

interface MemberUpdate {
  readonly id: number
  readonly definition: MemberV8Definition
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 键递归排序的规范化 JSON：不受 `updateMembersV8` 等重排对象键顺序影响，保证幂等判断准确。 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isRecord(value)) {
    const keys = Object.keys(value).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function fail(
  status: number,
  code: string,
  message: string,
  field: string,
  extra?: Record<string, unknown>,
): U2fConvertHttpResult {
  return {
    status,
    ok: false,
    body: {
      ok: false,
      error: { code, message, field },
      ...(extra ?? {}),
    },
  }
}

function addedDocumentErrors(
  before: ProjectDocumentV8,
  after: ProjectDocumentV8,
): readonly DocumentIssue[] {
  const options = { deferLoadTransferGeometry: true }
  const keyOf = (issue: DocumentIssue): string =>
    `${issue.code}\u0000${issue.subject === undefined ? '' : String(issue.subject)}`
  const beforeCounts = new Map<string, number>()
  for (const issue of validateDocumentForOpen(before, undefined, options)) {
    if (issue.severity !== 'error') continue
    const key = keyOf(issue)
    beforeCounts.set(key, (beforeCounts.get(key) ?? 0) + 1)
  }
  const added: DocumentIssue[] = []
  const seen = new Map<string, number>()
  for (const issue of validateDocumentForOpen(after, undefined, options)) {
    if (issue.severity !== 'error') continue
    const key = keyOf(issue)
    const count = (seen.get(key) ?? 0) + 1
    seen.set(key, count)
    if (count > (beforeCounts.get(key) ?? 0)) added.push(issue)
  }
  return added
}

function optionalStringArray(
  record: Record<string, unknown>,
  key: string,
): { readonly ok: true; readonly value: readonly string[] | undefined } | { readonly ok: false; readonly message: string } {
  const raw = record[key]
  if (raw === undefined) return { ok: true, value: undefined }
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string' || item.trim().length === 0)) {
    return { ok: false, message: `${key} 若提供必须是非空字符串数组（收到非法类型或空字符串）。` }
  }
  return { ok: true, value: raw as readonly string[] }
}

export function u2fConvertRequest(
  service: LoadService,
  payload: unknown,
): U2fConvertHttpResult {
  if (payload !== undefined && !isRecord(payload)) {
    return fail(400, 'u2f-convert-request-invalid', '请求体必须是 JSON 对象。', 'body')
  }
  const record: Record<string, unknown> = isRecord(payload) ? payload : {}
  const dryRun = record['dryRun'] !== false
  const patternNames = optionalStringArray(record, 'patternNames')
  if (!patternNames.ok) return fail(400, 'u2f-convert-option-invalid', patternNames.message, 'patternNames')
  const sectionNames = optionalStringArray(record, 'sectionNames')
  if (!sectionNames.ok) return fail(400, 'u2f-convert-option-invalid', sectionNames.message, 'sectionNames')
  // 超薄导荷虚面阈值：默认 5e-4 m（0.5 mm，与 S2K `surface-thickness-tiny` 判据一致），
  // 传 `null` 可显式关闭该阈值只转换到框架荷载。
  let thinVirtualThicknessMaxM: number | undefined = 5e-4
  if ('thinVirtualThicknessMaxM' in record) {
    const rawThin = record['thinVirtualThicknessMaxM']
    if (rawThin === null) {
      thinVirtualThicknessMaxM = undefined
    } else if (typeof rawThin !== 'number' || !Number.isFinite(rawThin) || rawThin <= 0) {
      return fail(
        400,
        'u2f-convert-option-invalid',
        'thinVirtualThicknessMaxM 必须是正数（单位 m）或 null（关闭超薄虚面识别）。',
        'thinVirtualThicknessMaxM',
      )
    } else {
      thinVirtualThicknessMaxM = rawThin
    }
  }

  let before: ProjectDocumentV8
  try {
    before = service.document()
  } catch (error) {
    return fail(
      400,
      'document-missing',
      `还没有打开项目文档，无法执行 U2F 转换：${error instanceof Error ? error.message : String(error)}。` +
        '请先打开一个工作区（或调用 POST /api/struct/open）。',
      'document',
    )
  }

  const plan = planU2fConversion(before, {
    ...(patternNames.value !== undefined ? { patternNames: patternNames.value } : {}),
    ...(sectionNames.value !== undefined ? { sectionNames: sectionNames.value } : {}),
    ...(thinVirtualThicknessMaxM !== undefined ? { thinVirtualThicknessMaxM } : {}),
  })
  const summary: U2fConvertSummary = plan.summary
  const warnings: readonly U2fConvertWarning[] = plan.warnings
  if (!plan.ok || plan.document === undefined) {
    return fail(
      422,
      'u2f-convert-plan-failed',
      `U2F 转换计划被拒绝：${plan.errors.join('；') || '未知原因'}`,
      'document',
      { summary, warnings, errors: plan.errors },
    )
  }

  let validationAdded: readonly DocumentIssue[]
  try {
    validationAdded = addedDocumentErrors(before, plan.document)
  } catch (error) {
    return fail(
      422,
      'u2f-convert-validation-failed',
      `U2F 候选文档校验异常（${error instanceof Error ? error.message : String(error)}），未写入任何内容。`,
      'document',
    )
  }
  if (validationAdded.length > 0) {
    return fail(
      422,
      'u2f-convert-candidate-invalid',
      `U2F 转换将引入 ${validationAdded.length} 个新的文档校验 error，已拒绝写入：\n` +
        validationAdded.slice(0, 10).map((issue) => `- [${issue.code}] ${issue.message}`).join('\n'),
      'document',
      { summary, warnings },
    )
  }

  const beforePatterns = new Map(before.patterns.map((p) => [p.id, p]))
  const patternUpdates: PatternUpdate[] = []
  for (const next of plan.document.patterns) {
    const prev = beforePatterns.get(next.id)
    if (prev === next) continue
    if (prev !== undefined && canonicalJson(prev) === canonicalJson(next)) continue
    const { id, ...definition } = next
    patternUpdates.push({ id, definition })
  }

  const beforeMembers = new Map(before.members.map((m) => [m.id, m]))
  const memberUpdates: MemberUpdate[] = []
  for (const next of plan.document.members) {
    const prev = beforeMembers.get(next.id)
    if (prev === next) continue
    if (prev !== undefined && canonicalJson(prev) === canonicalJson(next)) continue
    const { id, ...definition } = next
    memberUpdates.push({ id, definition })
  }

  const hasChanges = patternUpdates.length > 0 || memberUpdates.length > 0
  if (dryRun || !hasChanges) {
    return {
      status: 200,
      ok: true,
      body: {
        ok: true,
        dryRun,
        changed: !dryRun && hasChanges,
        wouldChange: hasChanges,
        summary,
        warnings,
        errors: [],
      },
    }
  }

  const label =
    `SAP U2F 导荷转换（${summary.newlyMethodSetCount} 条面荷载改 U2F，` +
    `${summary.setLoadOnlyFaceCount} 个面设为只导荷）`
  try {
    service.edit((store) => {
      store.transaction(label, (tx) => {
        for (const update of patternUpdates) {
          tx.updatePattern(update.id, update.definition)
        }
        if (memberUpdates.length > 0) {
          tx.updateMembersV8(memberUpdates)
        }
      })
    })
  } catch (error) {
    return fail(
      422,
      'u2f-convert-edit-failed',
      `U2F 转换写入被工作台拒绝并已回滚（${error instanceof Error ? error.message : String(error)}），文档未变。`,
      'document',
      { summary, warnings },
    )
  }

  const after = service.document()
  return {
    status: 200,
    ok: true,
    body: {
      ok: true,
      dryRun: false,
      changed: true,
      wouldChange: true,
      summary,
      warnings,
      errors: [],
      applied: {
        updatedPatterns: patternUpdates.length,
        updatedMembers: memberUpdates.length,
        members: after.members.length,
        loadCases: after.loadCases.length,
      },
    },
  }
}
