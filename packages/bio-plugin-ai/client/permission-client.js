/**
 * AI 项目权限的**客户端状态**（ADR-0084）。
 *
 * 权限的权威在宿主（`GET/POST /api/ai/permission`）；这里只做三件事：
 *  1. 按当前项目拉取级别；项目切换时立刻按默认 L1 发新请求，避免旧项目的
 *     L2 在切换瞬间继续生效；
 *  2. 保存设置并把结果广播给工具表和设置分区；
 *  3. 把“设置失败”与“当前不可设置（夹具/无项目）”分开，界面不假装成功。
 *
 * 它不直接碰 DOM，也不依赖工具桥；index.js 负责把状态接到工具表、面板和
 * 设置分区。这样 Node 测试可以用假 fetch 跑完整个状态机。
 */

import {
  AI_PERMISSION_LEVEL_DEFAULT,
  isAiPermissionLevel,
} from '@building-in-one/bio-core'

import { t } from './i18n.js'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readErrorMessage(payload, fallback) {
  if (!isRecord(payload)) return fallback
  const error = payload['error']
  if (typeof error === 'string' && error.trim() !== '') return error
  if (isRecord(error) && typeof error['message'] === 'string' && error['message'] !== '') {
    return error['message']
  }
  if (typeof payload['message'] === 'string' && payload['message'] !== '') {
    return payload['message']
  }
  return fallback
}

function normalizeState(raw, projectId) {
  if (!isRecord(raw) || !isAiPermissionLevel(raw['level'])) return null
  const kind =
    raw['kind'] === 'project' || raw['kind'] === 'fixture' || raw['kind'] === 'unfiled'
      ? raw['kind']
      : projectId === null
        ? 'unfiled'
        : 'project'
  return {
    projectId:
      typeof raw['projectId'] === 'string'
        ? raw['projectId']
        : projectId,
    kind,
    level: raw['level'],
    canSetLevel: raw['canSetLevel'] === true,
    ...(typeof raw['reason'] === 'string' && raw['reason'] !== ''
      ? { reason: raw['reason'] }
      : {}),
    persisted: raw['persisted'] === true,
  }
}

/**
 * @param {object} options
 * @param {Function|null} [options.fetch] fetch 实现；缺省用全局 fetch，null 表示离线
 * @param {() => string|null} [options.getProjectId] 当前项目 id
 * @param {string} [options.endpoint] 权限 API 地址
 */
export function createPermissionManager(options = {}) {
  const fetchImpl =
    options.fetch === null
      ? null
      : typeof options.fetch === 'function'
        ? options.fetch
        : typeof globalThis.fetch === 'function'
          ? globalThis.fetch.bind(globalThis)
          : null
  const getProjectId =
    typeof options.getProjectId === 'function' ? options.getProjectId : () => null
  const endpoint =
    typeof options.endpoint === 'string' && options.endpoint !== ''
      ? options.endpoint
      : '/api/ai/permission'

  const state = {
    loaded: false,
    projectId: null,
    kind: 'unfiled',
    level: AI_PERMISSION_LEVEL_DEFAULT,
    canSetLevel: false,
    persisted: false,
    saving: false,
    error: undefined,
    reason: undefined,
  }
  const listeners = new Set()
  let disposed = false
  let loadToken = 0
  let saveToken = 0

  const currentProjectId = () => {
    try {
      const id = getProjectId()
      return typeof id === 'string' && id.trim() !== '' ? id : null
    } catch {
      return null
    }
  }

  const snapshot = () => ({ ...state })

  const notify = () => {
    const value = snapshot()
    for (const listener of [...listeners]) {
      try {
        listener(value)
      } catch {
        // 一个订阅者坏了不该阻断其它刷新。
      }
    }
  }

  /** 项目切换时的即时默认态：旧项目的 L2 不带到新项目上。 */
  const resetForProject = (projectId) => {
    state.loaded = false
    state.projectId = projectId
    state.kind = projectId === null ? 'unfiled' : 'project'
    state.level = AI_PERMISSION_LEVEL_DEFAULT
    state.canSetLevel = false
    state.persisted = false
    state.saving = false
    state.error = undefined
    state.reason = undefined
  }

  const applyServerState = (raw) => {
    const normalized = normalizeState(raw, currentProjectId())
    if (normalized === null) return false
    state.loaded = true
    state.projectId = normalized.projectId
    state.kind = normalized.kind
    state.level = normalized.level
    state.canSetLevel = normalized.canSetLevel
    state.persisted = normalized.persisted
    state.saving = false
    state.error = undefined
    if (normalized.reason === undefined) delete state.reason
    else state.reason = normalized.reason
    return true
  }

  /**
   * 读取当前项目的权限。项目已变时先重置为 L1 再发请求；响应回来时如果
   * 项目又变了，按 token 丢弃，不让旧项目的结果覆盖新项目。
   */
  const refresh = async () => {
    if (disposed) return snapshot()
    // 保存进行中不并发刷新：否则旧级别的响应可能覆盖刚保存的新级别。
    if (state.saving) return snapshot()
    const projectId = currentProjectId()
    if (state.projectId !== projectId) {
      resetForProject(projectId)
      notify()
    }
    const token = ++loadToken
    if (fetchImpl === null) {
      state.loaded = true
      state.error = t('ai.permission.load-failed')
      notify()
      return snapshot()
    }
    let payload
    let response
    try {
      const query =
        projectId === null ? '' : `?projectId=${encodeURIComponent(projectId)}`
      response = await fetchImpl(`${endpoint}${query}`, {
        headers: { accept: 'application/json' },
      })
      payload = await response.json().catch(() => null)
    } catch (error) {
      if (disposed || token !== loadToken) return snapshot()
      state.loaded = true
      state.error = t('ai.permission.load-failed-detail', { error: messageOf(error) })
      notify()
      return snapshot()
    }
    if (disposed || token !== loadToken) return snapshot()
    if (response?.ok !== true) {
      state.loaded = true
      state.error = readErrorMessage(payload, t('ai.permission.load-failed'))
      notify()
      return snapshot()
    }
    if (!applyServerState(payload)) {
      state.loaded = true
      state.error = t('ai.permission.load-invalid')
      notify()
      return snapshot()
    }
    notify()
    return snapshot()
  }

  /**
   * 保存当前项目的级别。PUT 语义由宿主 POST 承担；失败时保留旧级别并
   * 把错误放进 state.error，调用方需要向用户显示。
   */
  const setLevel = async (level) => {
    if (disposed) throw new Error(t('ai.permission.saving-unavailable'))
    if (!isAiPermissionLevel(level)) {
      throw new Error(t('ai.permission.level-invalid'))
    }
    const projectId = currentProjectId()
    if (projectId === null || !state.canSetLevel) {
      throw new Error(t('ai.permission.project-only'))
    }
    if (fetchImpl === null) {
      throw new Error(t('ai.permission.save-no-fetch'))
    }
    const token = ++saveToken
    // 任何在途 refresh 的结果都不应覆盖这次保存。
    loadToken += 1
    state.saving = true
    state.error = undefined
    notify()
    let response
    let payload
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ projectId, level }),
      })
      payload = await response.json().catch(() => null)
    } catch (error) {
      if (token === saveToken) {
        state.saving = false
        state.error = t('ai.permission.save-failed-detail', { error: messageOf(error) })
        notify()
      }
      throw new Error(state.error ?? t('ai.permission.save-failed'))
    }
    if (disposed || token !== saveToken) return snapshot()
    if (response?.ok !== true) {
      state.saving = false
      const message = readErrorMessage(payload, t('ai.permission.save-failed'))
      state.error = message
      notify()
      throw new Error(message)
    }
    if (currentProjectId() !== projectId) {
      // 保存旧项目期间用户切了项目：不把旧级别显示到新项目上。
      state.saving = false
      notify()
      void refresh()
      return snapshot()
    }
    if (!applyServerState(payload)) {
      state.saving = false
      state.error = t('ai.permission.save-invalid')
      notify()
      throw new Error(state.error)
    }
    notify()
    return snapshot()
  }

  return {
    refresh,
    setLevel,
    snapshot,
    getLevel: () => state.level,
    getProjectId: () => state.projectId,
    subscribe(handler) {
      if (typeof handler !== 'function') return () => {}
      listeners.add(handler)
      return () => {
        listeners.delete(handler)
      }
    },
    dispose() {
      disposed = true
      listeners.clear()
    },
  }
}
