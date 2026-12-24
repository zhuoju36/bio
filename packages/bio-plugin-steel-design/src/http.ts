/**
 * `/api/steel/*` 的**纯函数路由层**。
 *
 * 与 HTTP 框架解耦：输入是 method/path/body，输出是 `{status, json}`；
 * `examples/bio-demo-web/server.ts` 只负责读请求体与写响应。这样验收脚本
 * 与单测可以用同一套路由，不必起浏览器。
 *
 * ## 运行验算只能用户触发
 *
 * `POST /api/steel/run` 是唯一会做验算的入口，只由 Ribbon「运行验算」按钮调用。
 * AI 工具表（`tools.ts`）没有对应工具；AI 只能查已运行的结果。
 */

import { SteelDesignError, SteelDesignScopeError } from './design.ts'
import { normalizeView } from './query.ts'
import type { SteelDesignService } from './service.ts'
import type { ReportFormat } from './report.ts'

/** 路由响应。 */
export interface SteelApiResponse {
  readonly status: number
  readonly json: unknown
}

/** 请求上下文（body 已解析；GET 为 undefined）。 */
export interface SteelApiRequest {
  readonly method: string
  readonly pathname: string
  readonly search: URLSearchParams
  readonly body: unknown
}

function ok(value: unknown): SteelApiResponse {
  return { status: 200, json: { ok: true, ...(typeof value === 'object' && value !== null ? value : { value }) } }
}

function failure(status: number, code: string, message: string, field?: string): SteelApiResponse {
  return {
    status,
    json: {
      ok: false,
      error: {
        code,
        message,
        ...(field === undefined ? {} : { field }),
      },
    },
  }
}

function readNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new SteelDesignError(`${field} 必须是正整数构件 id，实际 ${JSON.stringify(value)}`)
  }
  return value
}

function readRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SteelDesignError(`${field} 必须是对象，实际 ${JSON.stringify(value)}`)
  }
  return value as Record<string, unknown>
}

/**
 * 解析 CSR 风格的 id 列表（`memberIds=1,2,3`）。
 *
 * 非法项**忽略**而不是整单 400：筛选是只读查询，少一个坏 id 至多让结果偏窄；
 * 把整页打成错误反而让用户不知道哪一项坏了。`memberScope='selected'` 且
 * 一个合法 id 都没有时，服务端如实返回空结果（客户端会提示"没有选中构件"）。
 */
function readIdList(raw: string | null): number[] {
  if (raw === null || raw.trim() === '') return []
  const ids: number[] = []
  for (const part of raw.split(',')) {
    const id = Number(part.trim())
    if (Number.isInteger(id) && id >= 1 && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/** 空串 = 未筛选；其余原样（服务端逐字段等值匹配）。 */
function textParam(raw: string | null): string | undefined {
  if (raw === null) return undefined
  const text = raw.trim()
  return text === '' ? undefined : text
}

/** 非负整数查询参数；非法返回 undefined 交给 normalize。 */
function readCount(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : undefined
}

/**
 * 处理一个 `/api/steel/*` 请求。
 *
 * 不抛异常：所有 {@link SteelDesignError} 映射成 400（带可操作消息），
 * 未知错误 500。未装配插件由调用方（server）先判 503。
 */
export function handleSteelApi(
  service: SteelDesignService,
  request: SteelApiRequest,
): SteelApiResponse {
  try {
    const { method, pathname, search, body } = request
    if (pathname === '/api/steel/state') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/steel/state 只接受 GET', 'method')
      return ok(service.snapshot())
    }
    if (pathname === '/api/steel/result') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/steel/result 只接受 GET', 'method')
      // 只返回轻量结果（每构件控制项）；站×组合明细走 /query，单构件判据走 /detail。
      const result = service.overview()
      if (result === null) {
        return failure(
          409,
          'steel-no-result',
          '没有可用的验算结果（未运行或已过期）；请先点「运行验算」，模型/结果变化后需重新运行。',
        )
      }
      return ok({ result })
    }
    if (pathname === '/api/steel/preferences') {
      if (method !== 'POST') return failure(405, 'method-not-allowed', '/api/steel/preferences 只接受 POST', 'method')
      const mutation = service.updatePreferences(readRecord(body, 'body'))
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/steel/preferences/reset') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/steel/preferences/reset 只接受 POST', 'method')
      }
      const mutation = service.resetPreferences()
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/steel/groups') {
      if (method !== 'POST') return failure(405, 'method-not-allowed', '/api/steel/groups 只接受 POST', 'method')
      const mutation = service.saveGroup(body)
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/steel/groups/delete') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/steel/groups/delete 只接受 POST', 'method')
      }
      const record = readRecord(body, 'body')
      const id = record['id']
      if (typeof id !== 'string' || id.trim() === '') {
        return failure(400, 'steel-group-id-invalid', 'groups/delete 需要非空字符串 id', 'id')
      }
      const mutation = service.deleteGroup(id)
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/steel/overrides/set') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/steel/overrides/set 只接受 POST', 'method')
      }
      const record = readRecord(body, 'body')
      const memberId = readNumber(record['memberId'], 'memberId')
      const mutation = service.setMemberOverride(memberId, record['fields'] ?? {})
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/steel/overrides/clear') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/steel/overrides/clear 只接受 POST', 'method')
      }
      const record = readRecord(body, 'body')
      const memberId = readNumber(record['memberId'], 'memberId')
      const field = record['field']
      if (field !== undefined && typeof field !== 'string') {
        return failure(400, 'steel-field-invalid', 'overrides/clear.field 必须是字符串（缺省 = 清除全部）', 'field')
      }
      const mutation =
        field === undefined
          ? service.clearMemberOverride(memberId)
          : service.clearMemberOverrideField(
              memberId,
              field as Parameters<SteelDesignService['clearMemberOverrideField']>[1],
            )
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/steel/member') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/steel/member 只接受 GET', 'method')
      const raw = search.get('memberId')
      const memberId = raw === null ? Number.NaN : Number(raw)
      if (!Number.isInteger(memberId) || memberId < 1) {
        return failure(400, 'steel-member-id-invalid', 'member 需要 ?memberId=<正整数>', 'memberId')
      }
      return ok({ member: service.resolveMember(memberId) })
    }
    if (pathname === '/api/steel/members') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/steel/members 只接受 GET', 'method')
      const material = textParam(search.get('material'))
      const section = textParam(search.get('section'))
      const group = textParam(search.get('group'))
      const text = textParam(search.get('q'))
      const offset = readCount(search.get('offset'))
      const limit = readCount(search.get('limit'))
      const ids = readIdList(search.get('ids'))
      return ok({
        members: service.members({
          view: search.get('view') === 'rows' ? 'rows' : 'filters',
          ...(ids.length === 0 ? {} : { ids }),
          ...(material === undefined ? {} : { material }),
          ...(section === undefined ? {} : { section }),
          ...(group === undefined ? {} : { group }),
          ...(text === undefined ? {} : { query: text }),
          ...(offset === undefined ? {} : { offset }),
          ...(limit === undefined ? {} : { limit }),
        }),
      })
    }
    if (pathname === '/api/steel/query') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/steel/query 只接受 GET', 'method')
      const material = textParam(search.get('material'))
      const section = textParam(search.get('section'))
      const group = textParam(search.get('group'))
      const status = textParam(search.get('status'))
      const combination = textParam(search.get('combination'))
      const text = textParam(search.get('q'))
      const offset = readCount(search.get('offset'))
      const limit = readCount(search.get('limit'))
      return ok({
        query: service.query({
          view: normalizeView(search.get('view')),
          ...(search.get('scope') === 'selected' ? { memberScope: 'selected' as const } : {}),
          memberIds: readIdList(search.get('memberIds')),
          ...(material === undefined ? {} : { material }),
          ...(section === undefined ? {} : { section }),
          ...(group === undefined ? {} : { group }),
          ...(status === undefined ? {} : { status }),
          ...(combination === undefined ? {} : { combination }),
          ...(text === undefined ? {} : { query: text }),
          ...(offset === undefined ? {} : { offset }),
          ...(limit === undefined ? {} : { limit }),
        }),
      })
    }
    if (pathname === '/api/steel/detail') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/steel/detail 只接受 GET', 'method')
      const raw = search.get('memberId')
      const memberId = raw === null ? Number.NaN : Number(raw)
      if (!Number.isInteger(memberId) || memberId < 1) {
        return failure(400, 'steel-member-id-invalid', 'detail 需要 ?memberId=<正整数>', 'memberId')
      }
      return ok({ detail: service.detail(memberId) })
    }
    if (pathname === '/api/steel/run') {
      if (method !== 'POST') return failure(405, 'method-not-allowed', '/api/steel/run 只接受 POST', 'method')
      const record = body === undefined || body === null ? {} : readRecord(body, 'body')
      const memberIds = record['memberIds']
      const combinationNames = record['combinationNames']
      const allowLarge = record['allowLarge']
      if (allowLarge !== undefined && typeof allowLarge !== 'boolean') {
        return failure(400, 'steel-allow-large-invalid', 'allowLarge 必须是布尔值', 'allowLarge')
      }
      const options: {
        memberIds?: readonly number[]
        combinationNames?: readonly string[]
        allowLarge?: boolean
      } = {}
      if (allowLarge === true) options.allowLarge = true
      if (memberIds !== undefined) {
        if (!Array.isArray(memberIds) || memberIds.some((id) => typeof id !== 'number' || !Number.isInteger(id) || id < 1)) {
          return failure(400, 'steel-member-ids-invalid', 'memberIds 必须是正整数数组', 'memberIds')
        }
        options.memberIds = memberIds as number[]
      }
      if (combinationNames !== undefined) {
        if (!Array.isArray(combinationNames) || combinationNames.some((name) => typeof name !== 'string' || name === '')) {
          return failure(400, 'steel-combination-names-invalid', 'combinationNames 必须是非空字符串数组', 'combinationNames')
        }
        options.combinationNames = combinationNames as string[]
      }
      const result = service.run(options)
      const state = service.snapshot()
      // B-13：run 响应只给 summary + 轻量 result + state；不再序列化整份
      // 逐站×组合×判据结果（那曾超过 V8 单字符串上限并触发 OOM）。
      return ok({ summary: result.summary, result: state.result, state })
    }
    if (pathname === '/api/steel/report') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/steel/report 只接受 GET', 'method')
      const raw = search.get('format') ?? 'markdown'
      const format: ReportFormat =
        raw === 'csv' || raw === 'markdown' || raw === 'html'
          ? raw
          : raw === 'md'
            ? 'markdown'
            : (() => {
                throw new SteelDesignError(
                  `format 只支持 csv / markdown / html（md 也接受），实际 ${JSON.stringify(raw)}`,
                )
              })()
      // 报告显示单位（力 + 长度）：只影响导出文本的换算，不改结果数据。
      const force = search.get('force') ?? 'kN'
      const length = search.get('length') ?? 'm'
      if (force !== 'kN' && force !== 'N') {
        return failure(400, 'steel-report-units-invalid', 'force 只支持 kN / N', 'force')
      }
      if (length !== 'm' && length !== 'mm') {
        return failure(400, 'steel-report-units-invalid', 'length 只支持 m / mm', 'length')
      }
      const report = service.report(format, { force, length })
      return ok(report)
    }
    return failure(
      404,
      'steel-unknown-route',
      `接口不存在：${pathname}。支持：state、result、query、members、detail、preferences、preferences/reset、groups、groups/delete、` +
        'overrides/set、overrides/clear、member、run、report。',
    )
  } catch (error) {
    if (error instanceof SteelDesignScopeError) {
      return failure(error.status, error.code, error.message)
    }
    if (error instanceof SteelDesignError) {
      return failure(400, 'steel-design-error', error.message)
    }
    return failure(
      500,
      'steel-internal-error',
      `钢结构设计接口内部错误：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}
