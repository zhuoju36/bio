/**
 * 会话 API 的客户端封装：创建 / 恢复 / 事件回放 / 消息同步 / 停止 / 计划审批。
 *
 * 会话按 **profile + 工作区** 隔离。当前会话的 id 不再存浏览器 localStorage，
 * 而是由服务端写在项目目录的 `.bio/ai-current/<profileId>.json` 里；客户端
 * 只通过 `/api/ai/session-current` 读写这个指针。刷新/换浏览器/换机器都以
 * 项目目录里的指针为准。
 *
 * 全部方法**不抛异常**：网络失败返回 `null` 并回调 `onError`，编排层继续在
 * 本地跑（没有服务端会话时队列、工具循环、计划编辑仍然可用）。会话是可选的
 * 持久化能力，不该让 AI 面板整体不可用。
 *
 * 切换工作区时 `setProject()` 会推进一代 epoch：
 * - 旧项目在途请求的响应被丢弃，不能写回新项目的 id/快照；
 * - 当前 id/快照立即清空；新项目在 `ensure()` / `restoreCurrent()` 时从
 *   项目里的指针恢复；
 * - 发送前才惰性创建会话（`ensure()`），打开面板不再生成空会话文件。
 */

/**
 * 旧版 localStorage 指针键前缀：`bio.ai.session.<profileId>`。
 *
 * 旧会话不迁移，因此挂载面板时用 `clearLegacySessionPointers()` 清掉这些
 * 遗留键；保留常量是为了让清理逻辑与旧格式同源。
 */
import { t } from './i18n.js'

export const LEGACY_SESSION_STORAGE_PREFIX = 'bio.ai.session'

/** 异常 → 一行可显示文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 归一化配置：空值返回 null；保留原值（服务端会做形状校验）。 */
function normalizeProfileId(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/** 归一化 projectId：空值表示 unfiled；保留原值（不能 trim 真实路径里的空格）。 */
function normalizeProjectId(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/**
 * 清理旧版 localStorage 会话指针（`bio.ai.session` / `bio.ai.session.<profile>`）。
 *
 * 只在存储实现支持枚举（浏览器 localStorage）时能清掉所有配置的旧键；
 * 内存替身 / 隐私模式枚举不可用时静默返回 0。返回值是删除的键数量。
 */
export function clearLegacySessionPointers(storage) {
  if (
    storage === null ||
    storage === undefined ||
    typeof storage.getItem !== 'function' ||
    typeof storage.removeItem !== 'function'
  ) {
    return 0
  }
  let keys = []
  try {
    const length = Number(storage.length)
    if (Number.isInteger(length) && length > 0 && typeof storage.key === 'function') {
      for (let index = 0; index < length; index += 1) {
        const key = storage.key(index)
        if (
          typeof key === 'string' &&
          (key === LEGACY_SESSION_STORAGE_PREFIX || key.startsWith(`${LEGACY_SESSION_STORAGE_PREFIX}.`))
        ) {
          keys.push(key)
        }
      }
    }
  } catch {
    // 枚举 localStorage 可能抛（隐私模式 / 安全策略）：清不了就算了
    return 0
  }
  let removed = 0
  for (const key of keys) {
    try {
      storage.removeItem(key)
      removed += 1
    } catch {
      // 某个键删不掉不影响其它键
    }
  }
  return removed
}

/**
 * 造一个会话客户端。
 *
 * @param options.fetch fetch 实现（默认全局 fetch；显式 null 表示离线）
 * @param options.profileId 当前配置 id（P273）：创建会话、读写当前指针都带它
 * @param options.projectId 当前工作区 id；null/空表示没有工作区（unfiled）
 * @param options.sessionId 显式指定会话（测试 / 旧调用）
 * @param options.onError `(message) => void`，网络/协议错误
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
  const onError = typeof options.onError === 'function' ? options.onError : () => {}
  const profileId = normalizeProfileId(options.profileId)

  /** 当前项目；由面板在工作区切换时调用 setProject() 更新。 */
  let projectId = normalizeProjectId(options.projectId)
  let currentId = typeof options.sessionId === 'string' && options.sessionId !== '' ? options.sessionId : null
  /** 当前快照（最近一次成功读到/写到的服务端状态）。 */
  let snapshot = null
  /**
   * 作用域代次：setProject / reset 都 +1。所有异步响应携带发起时的代次，
   * 回来时若已过期就直接丢弃，避免旧项目响应污染新项目。
   */
  let epoch = 0
  /**
   * 刚执行过 `/clear`：本地知道当前指针已被清掉，下一次 ensure 应直接创建
   * 新会话，而不是先去项目里恢复旧指针（也给 DELETE 留出完成时间）。
   */
  let currentKnownCleared = false
  /** 尚未完成的当前指针删除；ensure 必须等它落地，避免 DELETE 晚于新指针写入。 */
  let pendingReset = null
  /** 同一 epoch 内并发 ensure() 合并为同一份在途 promise，避免并发新建两个会话。 */
  let inflightEnsure = null

  /** 给每个会话请求带上当前配置与 projectId。 */
  const withScope = (path) => {
    const query = []
    if (profileId !== null) query.push(`profileId=${encodeURIComponent(profileId)}`)
    if (projectId !== null) query.push(`projectId=${encodeURIComponent(projectId)}`)
    if (query.length === 0) return path
    const separator = path.includes('?') ? '&' : '?'
    return `${path}${separator}${query.join('&')}`
  }

  /** 一次 JSON 请求；网络错误返回 `{ok:false, network:true, error}`。 */
  const request = async (path, init = {}) => {
    if (fetchImpl === null) {
      return { ok: false, status: 0, network: true, error: t('ai.session.no-fetch') }
    }
    const { body, method = 'GET', signal } = init
    try {
      const response = await fetchImpl(withScope(path), {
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
            : t('ai.session.http-error', { status: response.status })
        return { ok: false, status: response.status, error, payload }
      }
      return { ok: true, status: response.status, payload }
    } catch (error) {
      return { ok: false, status: 0, network: true, error: messageOf(error) }
    }
  }

  const isStale = (token) => token !== epoch

  const adopt = (payload, token) => {
    if (isStale(token)) return null
    const session = payload !== null && typeof payload === 'object' ? payload.session : undefined
    if (session === null || typeof session !== 'object' || typeof session.id !== 'string') return null
    snapshot = session
    currentId = session.id
    currentKnownCleared = false
    return session
  }

  /**
   * 读项目里的当前指针（不创建会话、不创建 `.bio`）。
   *
   * 区分"没有指针"与"网络/服务端错误"：只有 missing 才允许 ensure 新建；
   * error 时保持现状，避免断网时把既有指针覆盖掉。
   */
  const currentDetailed = async (signal) => {
    const token = epoch
    if (currentKnownCleared) return { status: 'missing', session: null }
    // 没有配置时服务端没有可用的指针键；直接按“缺失”处理，由 ensure 创建
    // 一个不带配置的旧式会话。面板总会带配置，这里只照顾旧宿主/脚本。
    if (profileId === null) return { status: 'missing', session: null }
    const result = await request('/api/ai/session-current', { signal })
    if (isStale(token)) return { status: 'stale', session: null }
    if (!result.ok) {
      onError(result.error)
      return { status: 'error', session: null }
    }
    const payload = result.payload
    if (payload === null || typeof payload !== 'object') {
      onError(t('ai.session.invalid-response'))
      return { status: 'error', session: null }
    }
    if (payload.session === null) return { status: 'missing', session: null }
    const session = adopt(payload, token)
    if (session === null) {
      onError(t('ai.session.invalid-response'))
      return { status: 'error', session: null }
    }
    return { status: 'ok', session }
  }

  const client = {
    get id() {
      return currentId
    },

    get snapshot() {
      return snapshot
    },

    /** 当前会话绑定的配置（P273；旧宿主为 null）。 */
    get profileId() {
      return profileId
    },

    /** 当前会话绑定的工作区 id；没有工作区为 null。 */
    get projectId() {
      return projectId
    },

    /** 读取当前快照（不发请求）。 */
    current() {
      return snapshot
    },

    /**
     * 切换工作区。
     *
     * 当前 id/快照立即作废；在途请求按 epoch 丢弃。新项目在
     * `restoreCurrent()` 或 `ensure()` 时恢复。同一个 id 重复调用是空操作。
     */
    setProject(nextProjectId) {
      const next = normalizeProjectId(nextProjectId)
      if (next === projectId) return
      projectId = next
      epoch += 1
      inflightEnsure = null
      currentId = null
      snapshot = null
      currentKnownCleared = false
    },

    /** 创建新会话（POST /api/ai/session），并让服务端把它设为当前会话。 */
    async create(signal) {
      const token = epoch
      const body = {
        ...(profileId === null ? {} : { profileId }),
        ...(projectId === null ? {} : { projectId }),
      }
      const result = await request('/api/ai/session', { method: 'POST', body, signal })
      if (isStale(token)) return null
      if (!result.ok) {
        onError(result.error)
        return null
      }
      return adopt(result.payload, token)
    },

    /**
     * 按 id 恢复，并区分"服务端没有"与"网络失败"。
     *
     * 两者都必须区分：404 该新建；断网则**不能**新建（否则会把一个仍在
     * 服务端的会话 id 换掉，刷新恢复就丢了）。
     */
    async restoreDetailed(id = currentId, signal) {
      if (typeof id !== 'string' || id === '') return { status: 'missing', session: null }
      const token = epoch
      const result = await request(`/api/ai/session/${encodeURIComponent(id)}`, { signal })
      if (isStale(token)) return { status: 'stale', session: null }
      if (!result.ok) {
        if (result.status === 404) return { status: 'missing', session: null }
        onError(result.error)
        return { status: 'error', session: null }
      }
      return { status: 'ok', session: adopt(result.payload, token) }
    },

    /** 按 id 恢复（GET /api/ai/session/:id）；失败返回 `null`。 */
    async restore(id = currentId, signal) {
      return (await client.restoreDetailed(id, signal)).session
    },

    /**
     * 从项目里的当前指针恢复会话（不创建）。
     *
     * `/clear` 之后的本地状态已清空；此时返回 null，不把旧指针读回来。
     */
    async restoreCurrent(signal) {
      const before = epoch
      if (pendingReset !== null) {
        try {
          await pendingReset
        } catch {
          // 删除失败也继续按本地已清空处理
        }
      }
      if (before !== epoch) return null
      if (currentKnownCleared) return null
      return (await currentDetailed(signal)).session
    },

    /**
     * 保证有一个可用会话（发送前调用）。
     *
     * - 有内存 id：先按 id 恢复；404 新建；断网返回当前快照、不新建。
     * - 没有内存 id：先读项目指针；有就恢复；指针缺失才新建。读指针失败
     *   （断网）不新建，避免覆盖服务端仍然存在的当前会话。
     * - `reset()` 之后：直接新建（等待旧指针删除落地）。
     */
    ensure(signal) {
      const before = epoch
      if (inflightEnsure !== null && inflightEnsure.epoch === before) {
        return inflightEnsure.promise
      }
      const operation = (async () => {
        if (pendingReset !== null) {
          try {
            await pendingReset
          } catch {
            // 同上：本地已清空，创建新会话会覆盖残留指针
          }
        }
        if (before !== epoch) return null

        if (currentId !== null) {
          const restored = await client.restoreDetailed(currentId, signal)
          if (restored.status === 'ok') return restored.session
          if (restored.status === 'stale') return null
          if (restored.status === 'error') return snapshot
          // missing = 服务端没有这个会话（数据目录换过 / 被清理）：新建
          return client.create(signal)
        }

        if (!currentKnownCleared) {
          const current = await currentDetailed(signal)
          if (current.status === 'stale') return null
          if (current.status === 'ok') return current.session
          if (current.status === 'error') return snapshot
          // missing = 项目里还没有当前会话：新建
        }
        return client.create(signal)
      })().finally(() => {
        if (inflightEnsure !== null && inflightEnsure.promise === operation) {
          inflightEnsure = null
        }
      })
      inflightEnsure = { epoch: before, promise: operation }
      return operation
    },

    /** 回放事件（GET /api/ai/session/:id/events?after=）。 */
    async events(after = 0, signal) {
      if (currentId === null) return null
      const token = epoch
      const id = currentId
      const result = await request(
        `/api/ai/session/${encodeURIComponent(id)}/events?after=${Math.max(0, Math.floor(after))}`,
        { signal },
      )
      if (isStale(token)) return null
      if (!result.ok) {
        if (result.status !== 404) onError(result.error)
        return null
      }
      return result.payload
    },

    /** 追加事件（append-only）。 */
    async append(events) {
      if (currentId === null || !Array.isArray(events) || events.length === 0) return null
      const token = epoch
      const id = currentId
      const result = await request(`/api/ai/session/${encodeURIComponent(id)}/events`, {
        method: 'POST',
        body: { events },
      })
      if (isStale(token)) return null
      if (!result.ok) {
        if (result.status !== 404) onError(result.error)
        return null
      }
      return result.payload
    },

    /** 同步消息快照（刷新恢复用）。 */
    async syncMessages(messages) {
      if (currentId === null || !Array.isArray(messages)) return null
      const token = epoch
      const id = currentId
      const result = await request(`/api/ai/session/${encodeURIComponent(id)}/messages`, {
        method: 'POST',
        body: { messages },
      })
      if (isStale(token)) return null
      if (!result.ok) {
        if (result.status !== 404) onError(result.error)
        return null
      }
      return adopt(result.payload, token)
    },

    /**
     * 设置当前会话的模型 / 思考强度。
     *
     * `selection:null` 清除会话覆盖，回到设置页默认值。服务端校验失败时返回
     * `{ok:false,error}`，不修改本地快照；成功时用响应快照更新当前会话。
     */
    async selectModel(selection, signal) {
      if (currentId === null) {
        return { ok: false, status: 0, error: t('ai.session.none') }
      }
      const token = epoch
      const id = currentId
      const result = await request(`/api/ai/session/${encodeURIComponent(id)}/model`, {
        method: 'POST',
        body: { selection },
        ...(signal === undefined ? {} : { signal }),
      })
      if (isStale(token)) {
        return { ok: false, status: 0, error: t('ai.session.switched') }
      }
      if (!result.ok) return { ok: false, status: result.status, error: result.error }
      const session = adopt(result.payload, token)
      if (session === null) {
        return { ok: false, status: 0, error: t('ai.session.invalid-response') }
      }
      return { ok: true, session }
    },

    /** 停止：abort 服务端在途 provider（本地的 AbortController 由编排层管）。 */
    async stop() {
      if (currentId === null) return null
      const token = epoch
      const id = currentId
      const result = await request(`/api/ai/session/${encodeURIComponent(id)}/stop`, {
        method: 'POST',
        body: {},
      })
      if (isStale(token)) return null
      if (!result.ok) {
        if (result.status !== 404) onError(result.error)
        return null
      }
      return adopt(result.payload, token)
    },

    /** 计划审批：propose / approve / return / resume。 */
    async plan(action, payload = {}) {
      if (currentId === null) return { ok: false, error: t('ai.session.none') }
      const token = epoch
      const id = currentId
      const result = await request(`/api/ai/session/${encodeURIComponent(id)}/plan`, {
        method: 'POST',
        body: { action, ...payload },
      })
      if (isStale(token)) return { ok: false, status: 0, error: t('ai.session.switched') }
      if (!result.ok) {
        return {
          ok: false,
          status: result.status,
          error: result.error,
          issues: result.payload?.issues ?? [],
        }
      }
      const session = adopt(result.payload, token)
      return { ok: true, session }
    },

    /**
     * 清空当前会话的指针与本地 id（`/clear` / 新会话）。
     *
     * 立即清本地状态并推进 epoch，旧的异步请求响应作废；随后请求服务端删除
     * 项目里的当前指针。下一次 `ensure()` 会等删除落地后创建新会话。
     * 返回的 Promise 删除完成时 settle；调用方可不等待，不会抛异常。
     */
    reset() {
      epoch += 1
      inflightEnsure = null
      currentId = null
      snapshot = null
      currentKnownCleared = true
      if (profileId === null) return Promise.resolve()
      const deletion = request('/api/ai/session-current', { method: 'DELETE' })
      const marker = Promise.all([pendingReset ?? Promise.resolve(), deletion]).then(() => undefined)
      pendingReset = marker
      void marker.then(
        () => {
          if (pendingReset === marker) pendingReset = null
        },
        () => {
          if (pendingReset === marker) pendingReset = null
        },
      )
      return marker
    },
  }

  return client
}
