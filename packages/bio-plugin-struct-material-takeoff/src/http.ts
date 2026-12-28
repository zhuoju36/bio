/**
 * 材料统计的只读 HTTP 路由（ADR-0086 §4）。
 *
 * 路径 `/api/struct/material-takeoff`，由插件在装载时登记到 `ctx.bio.http`，
 * 卸载时随之移除；不要求求解、不检查模型锁、不产生 409，也不写文档。
 *
 * ```text
 * GET /api/struct/material-takeoff?view=summary|details|both
 *       &memberKind=&materialKind=&sectionId=&groupId=
 *       &format=json|csv
 * ```
 *
 * - JSON 缺省 `view=both`，返回 `summary` / `details` / `skipped` / `meta` / `facets`；
 * - `format=csv` 返回 UTF-8 BOM 的 CSV 字节（`view=details` 明细；否则汇总）；
 *   可选 `sink=path&path=` 由宿主在统一文件 I/O 层处理，本路由不另造路径模型。
 */
import type {
  HttpRouteDescriptor,
  HttpRouteRequest,
  HttpRouteResponse,
} from '@building-in-one/bio-sdk'
import { STRUCT_MATERIAL_KINDS } from '@building-in-one/bio-struct-analysis'
import type { StructMaterialKind } from '@building-in-one/bio-struct-analysis'

import { materialTakeoffCsv, materialTakeoffCsvFileName } from './csv.ts'
import type { MaterialTakeoffCsvView } from './csv.ts'
import {
  MATERIAL_TAKEOFF_MEMBER_KINDS,
  readMaterialTakeoff,
} from './takeoff.ts'
import type {
  MaterialTakeoffAnalysisPort,
  MaterialTakeoffFilters,
  MaterialTakeoffIssue,
  MaterialTakeoffMemberKind,
} from './takeoff.ts'

export const MATERIAL_TAKEOFF_ENDPOINT = '/api/struct/material-takeoff'

export type MaterialTakeoffView = 'summary' | 'details' | 'both'
export type MaterialTakeoffFormat = 'json' | 'csv'

export interface MaterialTakeoffHttpOptions {
  /** 生成时间注入（测试用）；缺省当前时间。 */
  readonly now?: () => string
}

function issue(code: string, message: string, field: string): MaterialTakeoffIssue {
  return { code, message, field }
}

function invalid(status: number, issues: readonly MaterialTakeoffIssue[]): HttpRouteResponse {
  const first = issues[0] ?? issue('material-takeoff-invalid', '请求参数无效。', 'request')
  return {
    status,
    json: {
      ok: false,
      issues,
      error: { code: first.code, message: first.message, field: first.field },
    },
  }
}

function methodNotAllowed(allowed: string): HttpRouteResponse {
  return {
    status: 405,
    json: {
      ok: false,
      error: {
        code: 'method-not-allowed',
        message: `该接口只接受 ${allowed}。`,
        field: 'method',
      },
    },
  }
}

function parseView(raw: string | null): { readonly ok: true; readonly view: MaterialTakeoffView } | { readonly ok: false; readonly issue: MaterialTakeoffIssue } {
  if (raw === null || raw.trim() === '' || raw.trim() === 'both') return { ok: true, view: 'both' }
  const value = raw.trim()
  if (value === 'summary') return { ok: true, view: 'summary' }
  if (value === 'detail' || value === 'details') return { ok: true, view: 'details' }
  return {
    ok: false,
    issue: issue(
      'material-takeoff-filter-invalid',
      `view=${JSON.stringify(raw)} 非法；可用值：summary / details / both。`,
      'view',
    ),
  }
}

function parseFormat(raw: string | null): { readonly ok: true; readonly format: MaterialTakeoffFormat } | { readonly ok: false; readonly issue: MaterialTakeoffIssue } {
  if (raw === null || raw.trim() === '' || raw.trim() === 'json') return { ok: true, format: 'json' }
  const value = raw.trim()
  if (value === 'csv') return { ok: true, format: 'csv' }
  return {
    ok: false,
    issue: issue(
      'material-takeoff-filter-invalid',
      `format=${JSON.stringify(raw)} 非法；可用值：json / csv。`,
      'format',
    ),
  }
}

function parseFilters(search: URLSearchParams): { readonly ok: true; readonly filters: MaterialTakeoffFilters } | { readonly ok: false; readonly issues: readonly MaterialTakeoffIssue[] } {
  const issues: MaterialTakeoffIssue[] = []
  let memberKind: MaterialTakeoffMemberKind | undefined
  const rawMemberKind = search.get('memberKind')
  if (rawMemberKind !== null && rawMemberKind.trim() !== '' && rawMemberKind.trim() !== 'all') {
    const value = rawMemberKind.trim()
    if ((MATERIAL_TAKEOFF_MEMBER_KINDS as readonly string[]).includes(value)) {
      memberKind = value as MaterialTakeoffMemberKind
    } else {
      issues.push(
        issue(
          'material-takeoff-filter-invalid',
          `memberKind=${JSON.stringify(rawMemberKind)} 非法；可用值：${MATERIAL_TAKEOFF_MEMBER_KINDS.join(' / ')} / all。`,
          'memberKind',
        ),
      )
    }
  }
  let materialKind: StructMaterialKind | undefined
  const rawMaterialKind = search.get('materialKind')
  if (rawMaterialKind !== null && rawMaterialKind.trim() !== '' && rawMaterialKind.trim() !== 'all') {
    const value = rawMaterialKind.trim()
    if ((STRUCT_MATERIAL_KINDS as readonly string[]).includes(value)) {
      materialKind = value as StructMaterialKind
    } else {
      issues.push(
        issue(
          'material-takeoff-filter-invalid',
          `materialKind=${JSON.stringify(rawMaterialKind)} 非法；可用值：${STRUCT_MATERIAL_KINDS.join(' / ')} / all。`,
          'materialKind',
        ),
      )
    }
  }
  let sectionId: string | undefined
  const rawSectionId = search.get('sectionId')
  if (rawSectionId !== null && rawSectionId.trim() !== '') sectionId = rawSectionId.trim()
  let groupId: number | undefined
  const rawGroupId = search.get('groupId')
  if (rawGroupId !== null && rawGroupId.trim() !== '') {
    const value = Number(rawGroupId)
    if (!Number.isInteger(value) || value < 1) {
      issues.push(
        issue(
          'material-takeoff-filter-invalid',
          `groupId=${JSON.stringify(rawGroupId)} 必须是正整数（当前文档的编组 id）。`,
          'groupId',
        ),
      )
    } else {
      groupId = value
    }
  }
  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    filters: {
      ...(memberKind === undefined ? {} : { memberKind }),
      ...(materialKind === undefined ? {} : { materialKind }),
      ...(sectionId === undefined ? {} : { sectionId }),
      ...(groupId === undefined ? {} : { groupId }),
    },
  }
}

export function handleMaterialTakeoffHttp(
  analysis: MaterialTakeoffAnalysisPort | undefined,
  req: HttpRouteRequest,
  options: MaterialTakeoffHttpOptions = {},
): HttpRouteResponse {
  if (req.pathname !== MATERIAL_TAKEOFF_ENDPOINT) {
    return {
      status: 404,
      json: {
        ok: false,
        error: {
          code: 'route-not-found',
          message: `接口不存在：${req.pathname}；材料统计只提供 GET ${MATERIAL_TAKEOFF_ENDPOINT}。`,
        },
      },
    }
  }
  if (req.method !== 'GET') return methodNotAllowed('GET')

  const viewParsed = parseView(req.search.get('view'))
  if (!viewParsed.ok) return invalid(400, [viewParsed.issue])
  const formatParsed = parseFormat(req.search.get('format'))
  if (!formatParsed.ok) return invalid(400, [formatParsed.issue])
  const filtersParsed = parseFilters(req.search)
  if (!filtersParsed.ok) return invalid(400, filtersParsed.issues)

  const generatedAt = options.now?.() ?? new Date().toISOString()
  const outcome = readMaterialTakeoff(analysis, filtersParsed.filters, { generatedAt })
  if (!outcome.ok) return invalid(outcome.status, outcome.issues)
  const result = outcome.result

  if (formatParsed.format === 'csv') {
    const csvView: MaterialTakeoffCsvView = viewParsed.view === 'details' ? 'details' : 'summary'
    const csv = materialTakeoffCsv(result, csvView)
    return {
      status: 200,
      binary: new TextEncoder().encode(csv),
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${materialTakeoffCsvFileName(csvView)}"`,
        'cache-control': 'no-store',
      },
    }
  }

  const body: Record<string, unknown> = {
    ok: true,
    format: 'json',
    view: viewParsed.view,
    skipped: result.skipped,
    meta: result.meta,
    facets: result.facets,
    total: { summary: result.summary.length, details: result.details.length },
  }
  if (viewParsed.view !== 'details') body['summary'] = result.summary
  if (viewParsed.view !== 'summary') body['details'] = result.details
  return { status: 200, json: body }
}

export function createMaterialTakeoffHttpRoute(
  analysis: () => MaterialTakeoffAnalysisPort | undefined,
  options: MaterialTakeoffHttpOptions = {},
): HttpRouteDescriptor {
  return {
    prefixes: [MATERIAL_TAKEOFF_ENDPOINT],
    invalidJsonError: {
      code: 'material-takeoff-invalid-json',
      message: '请求体不是合法 JSON；材料统计接口只读且只接受 GET 查询参数。',
      field: 'body',
    },
    handle: (req) => handleMaterialTakeoffHttp(analysis(), req, options),
  }
}
