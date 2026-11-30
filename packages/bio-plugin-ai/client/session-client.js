/**
 * 会话 API 的客户端封装：创建 / 恢复 / 事件回放 / 消息同步 / 停止 / 计划审批。
 *
 * 全部方法**不抛异常**：网络失败返回 `null` 并回调 `onError`，编排层继续在
 * 本地跑（没有服务端会话时队列、工具循环、计划编辑仍然可用）。这是刻意的——
 * 一个可选的"会话持久化"能力不该让 AI 面板整体不可用。
 *
 * sessionId 存 localStorage：刷新后先按 id 恢复；服务端 404 就自动新建，
 * 恢复失败（断网）则保持本地会话、不覆盖已有 id。
 */

/**
 * localStorage 键前缀：**每个 profile 一份**（P273）。
 *
 * `bio.ai.session.<profileId>`——专业切换时旧会话 id 不会被新专业读到；
 * 没有 profile（旧宿主 / 单测）时用 `bio.ai.session.default`。
 */
export const SESSION_STORAGE_KEY_PREFIX = 'bio.ai.session'
/** 没有 profile 时的键（向后兼容旧宿主与单测）。 */
export const SESSION_STORAGE_KEY = `${SESSION_STORAGE_KEY_PREFIX}.default`

/** profile id → 归一化键片段（空/非法字符兜底 default）。 */
export function sessionStorageKey(profileId) {
  const text = typeof profileId === 'string' ? profileId.trim() : ''
  if (text === '' || !/^[A-Za-z0-9_-]{1,64}$/.test(text)) return SESSION_STORAGE_KEY
  return `${SESSION_STORAGE_KEY_PREFIX}.${text}`
}

/** 默认 storage：localStorage 不可用时返回 null（调用方用内存）。 */
function defaultStorage() {
  try {
    const storage = globalThis.localStorage
    if (storage !== null && typeof storage?.getItem === 'function') return storage
  } catch {
    // 隐私模式 / 沙箱访问 localStorage 会抛
  }
  return null
}

/** 内存 storage 替身（测试 / 没有 localStorage 的环境）。 */
export function createMemoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null
    },
    setItem(key, value) {
      values.set(key, String(value))
    },
    removeItem(key) {
      values.delete(key)
    },
  }
}

/** 异常 → 一行可显示文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 造一个会话客户端。
 *
 * @param options.fetch fetch 实现（默认全局 fetch）
 * @param options.storage localStorage 形状（默认全局）
 * @param options.sessionId 显式指定会话（测试 / 恢复）
 * @param options.profileId 当前专业 id（P273）：localStorage 键与会话创建都带它，
 *   保证不同 profile 的会话 id 不互相复用
 * @param options.onError `(message) => void`，网络/协议错误
 * @param options.now 时钟（不用，但保留注入点给未来超时）
 */
export function createSessionClient(options = {}) {
  const fetchImpl =
    options.fetch === null
      ? null
      : typeof options.fetch === 'function'
        ? options.fetch
        : typeof globalThis.fetch === 'function'
          ? globalThis.fetch.bind(globalThis)
          : null
  const storage = options.storage ?? defaultStorage()
  const onError = typeof options.onError === 'function' ? options.onError : () => {}
  const profileId =
    typeof options.profileId === 'string' && options.profileId.trim() !== ''
      ? options.profileId.trim()
      : null
  const storageKey = sessionStorageKey(profileId)
  let currentId = typeof options.sessionId === 'string' ? options.sessionId : null
  /** 当前快照（最近一次成功读到/写到的服务端状态）。 */
  let snapshot = null

  if (currentId === null && storage !== null) {
    try {
      const saved = storage.getItem(storageKey)
      if (typeof saved === 'string' && saved !== '') currentId = saved
    } catch {
      // 读不到就当成没有
    }
  }

  const remember = (id) => {
    currentId = id
    snapshot = null
    if (storage === null) return
    try {
      storage.setItem(storageKey, id)
    } catch {
      // 配额满 / 不可写：会话仍在服务端，只是刷新后不能自动恢复
    }
  }

  const forget = () => {
    currentId = null
    snapshot = null
    if (storage === null) return
    try {
      storage.removeItem(storageKey)
    } catch {
      // 同上
    }
  }

  /** 一次 JSON 请求；网络错误返回 `{ok:false, network:true, error}`。 */
  /** 给每个会话请求带上当前 profile：服务端据此拒绝跨专业的 id。 */
  const withProfile = (path) => {
    if (profileId === null) return path
    const separator = path.includes('?') ? '&' : '?'
    return `${path}${separator}profileId=${encodeURIComponent(profileId)}`
  }

  const request = async (path, init = {}) => {
    if (fetchImpl === null) {
      return { ok: false, status: 0, network: true, error: '当前环境没有 fetch' }
    }
    const { body, method = 'GET', signal } = init
    try {
      const response = await fetchImpl(withProfile(path), {
        method,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(signal === undefined ? {} : { signal }),
      })
      const payload = await response.json().catch(() => ({}))
      if (response.ok !== true) {
        const error =
          payload !== null && typeof payload === 'object' && typeof payload.error === 'string'
            ? payload.error
            : `会话接口返回 ${response.status}`
        return { ok: false, status: response.status, error, payload }
      }
      return { ok: true, status: response.status, payload }
    } catch (error) {
      return { ok: false, status: 0, network: true, error: messageOf(error) }
    }
  }

  const adopt = (payload) => {
    const session = payload !== null && typeof payload === 'object' ? payload.session : undefined
    if (session === null || typeof session !== 'object' || typeof session.id !== 'string') return null
    snapshot = session
    if (currentId !== session.id) remember(session.id)
    return session
  }

  const client = {
    get id() {
      return currentId
    },

    get snapshot() {
      return snapshot
    },

    /** 当前会话绑定的 profile（P273；旧宿主为 null）。 */
    get profileId() {
      return profileId
    },

    /** 当前 profile 的 localStorage 键（验收/排障用）。 */
    get storageKey() {
      return storageKey
    },

    /** 读取当前快照（不发请求）。 */
    current() {
      return snapshot
    },

    /** 创建新会话（POST /api/ai/session）。 */
    async create(signal) {
      const result = await request('/api/ai/session', {
        method: 'POST',
        body: profileId === null ? {} : { profileId },
        signal,
      })
      if (!result.ok) {
        onError(result.error)
        return null
      }
      return adopt(result.payload)
    },

    /**
     * 按 id 恢复，并区分"服务端没有"与"网络失败"。
     *
     * 两者都必须区分：404 该新建；断网则**不能**新建（否则会把一个仍在
     * 服务端的会话 id 换掉，刷新恢复就丢了）。
     */
    async restoreDetailed(id = currentId, signal) {
      if (typeof id !== 'string' || id === '') return { status: 'missing', session: null }
      const result = await request(`/api/ai/session/${encodeURIComponent(id)}`, { signal })
      if (!result.ok) {
        if (result.status === 404) return { status: 'missing', session: null }
        onError(result.error)
        return { status: 'error', session: null }
      }
      return { status: 'ok', session: adopt(result.payload) }
    },

    /** 按 id 恢复（GET /api/ai/session/:id）；失败返回 `null`。 */
    async restore(id = currentId, signal) {
      return (await client.restoreDetailed(id, signal)).session
    },

    /**
     * 保证有一个可用会话：有 id 先恢复，404 则新建；网络失败返回 `null`
     * （本地照常工作，id 保留）。
     */
    async ensure(signal) {
      if (currentId !== null) {
        const restored = await client.restoreDetailed(currentId, signal)
        if (restored.status === 'ok') return restored.session
        if (restored.status === 'error') return snapshot
        // missing = 服务端没有这个会话（数据目录换过 / 被清理）：新建
        return client.create(signal)
      }
      return client.create(signal)
    },

    /** 回放事件（GET /api/ai/session/:id/events?after=）。 */
    async events(after = 0, signal) {
      if (currentId === null) return null
      const result = await request(
        `/api/ai/session/${encodeURIComponent(currentId)}/events?after=${Math.max(0, Math.floor(after))}`,
        { signal },
      )
      if (!result.ok) {
        if (result.status !== 404) onError(result.error)
        return null
      }
      return result.payload
    },

    /** 追加事件（append-only）。 */
    async append(events) {
      if (currentId === null || !Array.isArray(events) || events.length === 0) return null
      const result = await request(`/api/ai/session/${encodeURIComponent(currentId)}/events`, {
        method: 'POST',
        body: { events },
      })
      if (!result.ok) {
        if (result.status !== 404) onError(result.error)
        return null
      }
      return result.payload
    },

    /** 同步消息快照（刷新恢复用）。 */
    async syncMessages(messages) {
      if (currentId === null || !Array.isArray(messages)) return null
      const result = await request(`/api/ai/session/${encodeURIComponent(currentId)}/messages`, {
        method: 'POST',
        body: { messages },
      })
      if (!result.ok) {
        if (result.status !== 404) onError(result.error)
        return null
      }
      return adopt(result.payload)
    },

    /** 停止：abort 服务端在途 provider（本地的 AbortController 由编排层管）。 */
    async stop() {
      if (currentId === null) return null
      const result = await request(`/api/ai/session/${encodeURIComponent(currentId)}/stop`, {
        method: 'POST',
        body: {},
      })
      if (!result.ok) {
        if (result.status !== 404) onError(result.error)
        return null
      }
      return adopt(result.payload)
    },

    /** 计划审批：propose / approve / return / resume。 */
    async plan(action, payload = {}) {
      if (currentId === null) return { ok: false, error: '还没有会话' }
      const result = await request(`/api/ai/session/${encodeURIComponent(currentId)}/plan`, {
        method: 'POST',
        body: { action, ...payload },
      })
      if (!result.ok) {
        return {
          ok: false,
          status: result.status,
          error: result.error,
          issues: result.payload?.issues ?? [],
        }
      }
      const session = adopt(result.payload)
      return { ok: true, session }
    },

    /** 清掉本地 id（清空对话 / 新会话）。 */
    reset() {
      forget()
    },
  }

  return client
}
