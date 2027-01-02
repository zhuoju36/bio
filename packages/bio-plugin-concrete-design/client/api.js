/**
 * 混凝土客户端对 `/api/concrete/*` 的薄封装。
 *
 * 单一职责：拼 URL、JSON 序列化、把后端的 `{ok:false,error:{message}}`
 * 变成 `Error`。不缓存、不猜状态——缓存归 `panel.js` 的 `loadState()`。
 */

import { t } from './i18n.js'
const BASE = '/api/concrete'

async function request(path, init = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(init.headers ?? {}),
    },
  })
  const text = await response.text()
  let payload = null
  try {
    payload = text === '' ? null : JSON.parse(text)
  } catch {
    payload = null
  }
  if (!response.ok || payload === null || payload.ok === false) {
    const message =
      payload?.error?.message ??
      (text === '' ? t('concrete.ui.request-failed-http-status', { status: response.status }) : text.slice(0, 400))
    const error = new Error(message)
    error.status = response.status
    error.code = payload?.error?.code
    error.field = payload?.error?.field
    throw error
  }
  return payload
}

export const concreteApi = {
  /**
   * 摘要状态：`result` 只带构件概要/汇总（无逐站明细），大模型下也不会
   * 拖垮客户端。逐站/逐判据明细用 `detail(memberId)` 或 `query()`。
   * 旧的全量状态仍在服务端 `GET /api/concrete/state`（不带 view）。
   */
  state() {
    return request('/state?view=summary')
  },
  result() {
    return request('/result')
  },
  /**
   * 结果对话框的轻量查询（P333）：只传筛选/分页参数；返回一页行 + 候选值
   * + 统计，不返回整份 result。
   *
   * @param {{
   *   view?: 'filters'|'governing'|'stations'|'stats'|'system',
   *   scope?: 'all'|'selected',
   *   memberIds?: readonly number[],
   *   material?: string, section?: string, group?: string,
   *   status?: string, combination?: string, q?: string,
   *   offset?: number, limit?: number,
   * }} [params]
   */
  query(params = {}) {
    const search = new URLSearchParams()
    if (typeof params.view === 'string' && params.view !== '') search.set('view', params.view)
    if (params.scope === 'selected') search.set('scope', 'selected')
    if (Array.isArray(params.memberIds) && params.memberIds.length > 0) {
      search.set('memberIds', params.memberIds.join(','))
    }
    for (const key of ['material', 'section', 'group', 'status', 'combination']) {
      const value = params[key]
      if (typeof value === 'string' && value !== '') search.set(key, value)
    }
    if (typeof params.q === 'string' && params.q.trim() !== '') search.set('q', params.q.trim())
    if (typeof params.offset === 'number' && params.offset > 0) search.set('offset', String(params.offset))
    if (typeof params.limit === 'number' && params.limit > 0) search.set('limit', String(params.limit))
    return request(`/query?${search.toString()}`)
  },
  /** 打开对话框只拉筛选元数据（候选值/构件数，不含任何结果行）。 */
  filters() {
    return concreteApi.query({ view: 'filters' })
  },
  /**
   * 设计组构件选择器的轻量查询（P340）：`filters` 只给候选值/总数，
   * `rows` 才分页取构件行；响应里没有验算结果。
   *
   * @param {{
   *   view?: 'filters'|'rows',
   *   material?: string, section?: string, group?: string,
   *   q?: string, ids?: readonly number[],
   *   offset?: number, limit?: number,
   * }} [params]
   */
  members(params = {}) {
    const search = new URLSearchParams()
    search.set('view', params.view === 'rows' ? 'rows' : 'filters')
    for (const key of ['material', 'section', 'group']) {
      const value = params[key]
      if (typeof value === 'string' && value !== '') search.set(key, value)
    }
    if (typeof params.q === 'string' && params.q.trim() !== '') search.set('q', params.q.trim())
    if (Array.isArray(params.ids) && params.ids.length > 0) search.set('ids', params.ids.join(','))
    if (typeof params.offset === 'number' && params.offset > 0) search.set('offset', String(params.offset))
    if (typeof params.limit === 'number' && params.limit > 0) search.set('limit', String(params.limit))
    return request(`/members?${search.toString()}`)
  },
  /** 单根构件的计算过程（行点击）。 */
  detail(memberId) {
    return request(`/detail?memberId=${encodeURIComponent(String(memberId))}`)
  },
  updatePreferences(patch) {
    return request('/preferences', { method: 'POST', body: JSON.stringify(patch) })
  },
  resetPreferences() {
    return request('/preferences/reset', { method: 'POST', body: '{}' })
  },
  saveGroup(group) {
    return request('/groups', { method: 'POST', body: JSON.stringify(group) })
  },
  deleteGroup(id) {
    return request('/groups/delete', { method: 'POST', body: JSON.stringify({ id }) })
  },
  setMemberOverride(memberId, fields) {
    return request('/overrides/set', { method: 'POST', body: JSON.stringify({ memberId, fields }) })
  },
  clearMemberOverride(memberId, field) {
    return request('/overrides/clear', {
      method: 'POST',
      body: JSON.stringify(field === undefined ? { memberId } : { memberId, field }),
    })
  },
  member(memberId) {
    return request(`/member?memberId=${encodeURIComponent(String(memberId))}`)
  },
  /**
   * 运行验算。默认返回紧凑结果（构件概要/汇总 + 明细入口），不再内嵌
   * 逐站明细；逐站明细用 `detail(memberId)`/`query()`。只有显式
   * `{full:true}` 才返回旧的完整结果（大模型下可能很大，UI 不应使用）。
   */
  run(options = {}) {
    return request('/run', { method: 'POST', body: JSON.stringify(options) })
  },
  report(format, units) {
    const query = new URLSearchParams({ format })
    if (units !== undefined && units !== null) {
      if (typeof units.force === 'string') query.set('force', units.force)
      if (typeof units.length === 'string') query.set('length', units.length)
    }
    return request(`/report?${query.toString()}`)
  },
}
