/**
 * `/api/concrete/*` 的**纯函数路由层**。
 *
 * 与 HTTP 框架解耦：输入是 method/path/body，输出是 `{status, json}`；
 * `examples/bio-demo-web/server.ts` 只负责读请求体与写响应。这样验收脚本
 * 与单测可以用同一套路由，不必起浏览器。
 *
 * ## 运行验算只能用户触发
 *
 * `POST /api/concrete/run` 是唯一会做验算的入口，只由 Ribbon「运行验算」按钮调用。
 * AI 工具表（`tools.ts`）没有对应工具；AI 只能查已运行的结果。
 *
 * ## 大结果不内嵌（issue #1 第 5 项）
 *
 * `run` 默认返回**摘要视图**（`result.compact === true`）：保留构件概要、
 * 控制项、汇总、组合、跳过清单与体系检查，**不再带**逐站/逐组合/逐判据
 * 明细；同时给出 `detail` 明细/分页入口。明细按构件取 `/detail`、结果行
 * 取 `/query`。旧调用方显式 `{full:true}` 才拿完整 `{result, state}`；
 * `GET /state` 默认也仍是旧全量，`?view=summary` 才换摘要。
 */

import { ConcreteDesignError } from './design.ts'
import { concreteDetailReference, resultOverviewOf } from './overview.ts'
import { normalizeView } from './query.ts'
import type { ConcreteDesignService } from './service.ts'
import type { ReportFormat } from './report.ts'

/** 路由响应。 */
export interface ConcreteApiResponse {
  readonly status: number
  readonly json: unknown
}

/** 请求上下文（body 已解析；GET 为 undefined）。 */
export interface ConcreteApiRequest {
  readonly method: string
  readonly pathname: string
  readonly search: URLSearchParams
  readonly body: unknown
}

function ok(value: unknown): ConcreteApiResponse {
  return { status: 200, json: { ok: true, ...(typeof value === 'object' && value !== null ? value : { value }) } }
}

function failure(status: number, code: string, message: string, field?: string): ConcreteApiResponse {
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
    throw new ConcreteDesignError(`${field} 必须是正整数构件 id，实际 ${JSON.stringify(value)}`)
  }
  return value
}

function readRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ConcreteDesignError(`${field} 必须是对象，实际 ${JSON.stringify(value)}`)
  }
  return value as Record<string, unknown>
}

/** 解析 `memberIds=1,2,3`；非法项忽略（只读筛选，不因一个坏 id 整单 400）。 */
function readIdList(raw: string | null): number[] {
  if (raw === null || raw.trim() === '') return []
  const ids: number[] = []
  for (const part of raw.split(',')) {
    const id = Number(part.trim())
    if (Number.isInteger(id) && id >= 1 && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/** 空串 = 未筛选。 */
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
 * 处理一个 `/api/concrete/*` 请求。
 *
 * 不抛异常：所有 {@link ConcreteDesignError} 映射成 400（带可操作消息），
 * 未知错误 500。未装配插件由调用方（server）先判 503。
 */
export function handleConcreteApi(
  service: ConcreteDesignService,
  request: ConcreteApiRequest,
): ConcreteApiResponse {
  try {
    const { method, pathname, search, body } = request
    if (pathname === '/api/concrete/state') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/concrete/state 只接受 GET', 'method')
      // 默认保持旧的完整 result（兼容已有消费者/验收）；UI 与大模型走
      // `?view=summary`，只拿构件概要与汇总，逐站/逐判据明细按需再取。
      if (search.get('view') === 'summary') return ok(service.snapshotSummary())
      return ok(service.snapshot())
    }
    if (pathname === '/api/concrete/result') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/concrete/result 只接受 GET', 'method')
      const result = service.result()
      if (result === null) {
        return failure(
          409,
          'concrete-no-result',
          '没有可用的验算结果（未运行或已过期）；请先点「运行验算」，模型/结果变化后需重新运行。',
        )
      }
      return ok({ result })
    }
    if (pathname === '/api/concrete/preferences') {
      if (method !== 'POST') return failure(405, 'method-not-allowed', '/api/concrete/preferences 只接受 POST', 'method')
      const mutation = service.updatePreferences(readRecord(body, 'body'))
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/concrete/preferences/reset') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/concrete/preferences/reset 只接受 POST', 'method')
      }
      const mutation = service.resetPreferences()
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/concrete/groups') {
      if (method !== 'POST') return failure(405, 'method-not-allowed', '/api/concrete/groups 只接受 POST', 'method')
      const mutation = service.saveGroup(body)
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/concrete/groups/delete') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/concrete/groups/delete 只接受 POST', 'method')
      }
      const record = readRecord(body, 'body')
      const id = record['id']
      if (typeof id !== 'string' || id.trim() === '') {
        return failure(400, 'concrete-group-id-invalid', 'groups/delete 需要非空字符串 id', 'id')
      }
      const mutation = service.deleteGroup(id)
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/concrete/overrides/set') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/concrete/overrides/set 只接受 POST', 'method')
      }
      const record = readRecord(body, 'body')
      const memberId = readNumber(record['memberId'], 'memberId')
      const mutation = service.setMemberOverride(memberId, record['fields'] ?? {})
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/concrete/overrides/clear') {
      if (method !== 'POST') {
        return failure(405, 'method-not-allowed', '/api/concrete/overrides/clear 只接受 POST', 'method')
      }
      const record = readRecord(body, 'body')
      const memberId = readNumber(record['memberId'], 'memberId')
      const field = record['field']
      if (field !== undefined && typeof field !== 'string') {
        return failure(400, 'concrete-field-invalid', 'overrides/clear.field 必须是字符串（缺省 = 清除全部）', 'field')
      }
      const mutation =
        field === undefined
          ? service.clearMemberOverride(memberId)
          : service.clearMemberOverrideField(
              memberId,
              field as Parameters<ConcreteDesignService['clearMemberOverrideField']>[1],
            )
      return ok({ path: mutation.path, state: mutation.state })
    }
    if (pathname === '/api/concrete/member') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/concrete/member 只接受 GET', 'method')
      const raw = search.get('memberId')
      const memberId = raw === null ? Number.NaN : Number(raw)
      if (!Number.isInteger(memberId) || memberId < 1) {
        return failure(400, 'concrete-member-id-invalid', 'member 需要 ?memberId=<正整数>', 'memberId')
      }
      return ok({ member: service.resolveMember(memberId) })
    }
    if (pathname === '/api/concrete/members') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/concrete/members 只接受 GET', 'method')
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
    if (pathname === '/api/concrete/query') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/concrete/query 只接受 GET', 'method')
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
    if (pathname === '/api/concrete/detail') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/concrete/detail 只接受 GET', 'method')
      const raw = search.get('memberId')
      const memberId = raw === null ? Number.NaN : Number(raw)
      if (!Number.isInteger(memberId) || memberId < 1) {
        return failure(400, 'concrete-member-id-invalid', 'detail 需要 ?memberId=<正整数>', 'memberId')
      }
      return ok({ detail: service.detail(memberId) })
    }
    if (pathname === '/api/concrete/run') {
      if (method !== 'POST') return failure(405, 'method-not-allowed', '/api/concrete/run 只接受 POST', 'method')
      const record = body === undefined || body === null ? {} : readRecord(body, 'body')
      const full = record['full']
      if (full !== undefined && typeof full !== 'boolean') {
        return failure(400, 'concrete-run-full-invalid', 'full 必须是布尔值（缺省 false = 紧凑摘要）', 'full')
      }
      const memberIds = record['memberIds']
      const combinationNames = record['combinationNames']
      const options: { memberIds?: readonly number[]; combinationNames?: readonly string[] } = {}
      if (memberIds !== undefined) {
        if (!Array.isArray(memberIds) || memberIds.some((id) => typeof id !== 'number' || !Number.isInteger(id) || id < 1)) {
          return failure(400, 'concrete-member-ids-invalid', 'memberIds 必须是正整数数组', 'memberIds')
        }
        options.memberIds = memberIds as number[]
      }
      if (combinationNames !== undefined) {
        if (!Array.isArray(combinationNames) || combinationNames.some((name) => typeof name !== 'string' || name === '')) {
          return failure(400, 'concrete-combination-names-invalid', 'combinationNames 必须是非空字符串数组', 'combinationNames')
        }
        options.combinationNames = combinationNames as string[]
      }
      const result = service.run(options)
      // 兼容出口：显式 `{full:true}` 才返回旧的完整 result + 完整 state
      // （大模型可能仍有数十 MB，调用方需自己承担）。
      if (full === true) return ok({ result, state: service.snapshot() })
      return ok({
        view: 'summary',
        result: resultOverviewOf(result),
        // state 也必须是摘要：旧形状里 state.result 会再带一份完整的
        // stations，等于把刚去掉的几十 MB 又塞回来。
        state: service.snapshotSummary(),
        detail: concreteDetailReference(),
      })
    }
    if (pathname === '/api/concrete/report') {
      if (method !== 'GET') return failure(405, 'method-not-allowed', '/api/concrete/report 只接受 GET', 'method')
      const raw = search.get('format') ?? 'markdown'
      const format: ReportFormat =
        raw === 'csv' || raw === 'markdown' || raw === 'html'
          ? raw
          : raw === 'md'
            ? 'markdown'
            : (() => {
                throw new ConcreteDesignError(
                  `format 只支持 csv / markdown / html（md 也接受），实际 ${JSON.stringify(raw)}`,
                )
              })()
      const force = search.get('force') ?? 'kN'
      const length = search.get('length') ?? 'm'
      if (force !== 'kN' && force !== 'N') {
        return failure(400, 'concrete-report-units-invalid', 'force 只支持 kN / N', 'force')
      }
      if (length !== 'm' && length !== 'mm') {
        return failure(400, 'concrete-report-units-invalid', 'length 只支持 m / mm', 'length')
      }
      const report = service.report(format, { force, length })
      return ok(report)
    }
    return failure(
      404,
      'concrete-unknown-route',
      `接口不存在：${pathname}。支持：state、result、query、members、detail、preferences、preferences/reset、groups、groups/delete、` +
        'overrides/set、overrides/clear、member、run、report。',
    )
  } catch (error) {
    if (error instanceof ConcreteDesignError) {
      return failure(400, 'concrete-design-error', error.message)
    }
    return failure(
      500,
      'concrete-internal-error',
      `混凝土设计接口内部错误：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}
