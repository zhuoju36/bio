/**
 * 钢结构客户端对 `/api/steel/*` 的薄封装。
 *
 * 单一职责：拼 URL、JSON 序列化、把后端的 `{ok:false,error:{message}}`
 * 变成 `Error`。不缓存、不猜状态——缓存归 `panel.js` 的 `loadState()`。
 */

const BASE = '/api/steel'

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
      (text === '' ? `请求失败（HTTP ${response.status}）` : text.slice(0, 400))
    const error = new Error(message)
    error.status = response.status
    error.code = payload?.error?.code
    error.field = payload?.error?.field
    throw error
  }
  return payload
}

export const steelApi = {
  state() {
    return request('/state')
  },
  result() {
    return request('/result')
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
