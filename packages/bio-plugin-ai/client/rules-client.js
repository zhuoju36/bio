/**
 * 规则包的**浏览器侧缓存客户端**。
 *
 * 服务端 `GET /api/ai/rules?profile=<id>` 返回“按 profile 选好的包 + sha256”；
 * 本模块只负责：
 *
 *  1. **按 profile 缓存**：localStorage 键 `bio.ai.rules.<profileId>`，切专业
 *     不会读到别的专业的规则；内存里也缓存最近一次快照。
 *  2. **每 turn 刷新**：面板在每次发送前 `await refresh()`，服务端按 mtime+sha256
 *     判断文件有没有变；变了下一 turn 就用新规则，没变则复用缓存。
 *  3. **失败不降级成“没有规则”**：网络失败时保留上一次成功快照，返回 null；
 *     只有服务端明确返回空列表才清空。这样一次网络抖动不会让模型突然失去
 *     专业约束。
 *
 * 全部方法不抛异常（网络/协议错误只回调 `onError`），因此面板可以在任何宿主
 * （包括单测/离线）里安全创建。
 */

import { t } from './i18n.js'

/** localStorage 键前缀：每个 profile 一份。 */
export const RULES_STORAGE_KEY_PREFIX = 'bio.ai.rules'

/** 没有 profile 时的键（旧宿主 / 单测）。 */
export const RULES_STORAGE_KEY = `${RULES_STORAGE_KEY_PREFIX}.default`

/** profile id → 归一化存储键片段（空/非法字符兜底 default）。 */
export function rulesStorageKey(profileId) {
  const text = typeof profileId === 'string' ? profileId.trim() : ''
  if (text === '' || !/^[A-Za-z0-9_-]{1,64}$/.test(text)) return RULES_STORAGE_KEY
  return `${RULES_STORAGE_KEY_PREFIX}.${text}`
}

/** 是合法快照形状的规则包（服务端字段的最小校验；坏条目跳过而不是整份丢弃）。 */
export function normalizeRulePack(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const body = typeof raw.body === 'string' ? raw.body : ''
  if (id === '' || body === '') return null
  const profiles = Array.isArray(raw.profiles)
    ? raw.profiles.filter((entry) => typeof entry === 'string' && entry.trim() !== '')
    : []
  const priority = Number.isInteger(raw.priority) ? raw.priority : 0
  return {
    id,
    body,
    profiles,
    priority,
    version: typeof raw.version === 'string' ? raw.version : String(raw.version ?? ''),
    updated: typeof raw.updated === 'string' ? raw.updated : '',
    sha256: typeof raw.sha256 === 'string' ? raw.sha256 : '',
    chars: Number.isInteger(raw.chars) ? raw.chars : Array.from(body).length,
  }
}

/**
 * 服务端响应 → 客户端快照；形状不合法返回 null。
 *
 * 服务端用 `rules` 字段；这里也接受 `packs`（便于测试/旧宿主），但两者都
 * 必须是数组。
 *
 * @param {unknown} payload `/api/ai/rules` 的 JSON
 * @param {string|null} profileId 请求时的 profile
 * @returns {object|null}
 */
export function snapshotOf(payload, profileId = null) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  const rawPacks = Array.isArray(payload.rules)
    ? payload.rules
    : Array.isArray(payload.packs)
      ? payload.packs
      : null
  if (rawPacks === null) return null
  const packs = rawPacks.map(normalizeRulePack).filter((pack) => pack !== null)
  const errors = Array.isArray(payload.errors)
    ? payload.errors
        .filter((entry) => entry !== null && typeof entry === 'object')
        .map((entry) => ({
          file: typeof entry.file === 'string' ? entry.file : '',
          message: typeof entry.message === 'string' ? entry.message : '',
        }))
    : []
  return {
    profile: typeof payload.profile === 'string' ? payload.profile : (profileId ?? ''),
    sha: typeof payload.sha === 'string' ? payload.sha : '',
    fetchedAt: new Date().toISOString(),
    packs,
    errors,
  }
}

/** 旧的缓存内容也做同样的形状校验；坏缓存当作没有（重新拉取）。 */
function snapshotFromCache(value, profileId) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  if (!Array.isArray(value.packs)) return null
  const packs = value.packs.map(normalizeRulePack).filter((pack) => pack !== null)
  return {
    profile: typeof value.profile === 'string' ? value.profile : (profileId ?? ''),
    sha: typeof value.sha === 'string' ? value.sha : '',
    fetchedAt: typeof value.fetchedAt === 'string' ? value.fetchedAt : new Date().toISOString(),
    packs,
    errors: [],
  }
}

/**
 * 造一个规则客户端。
 *
 * @param {object} [options]
 * @param {string|null} [options.profileId] 当前 profile（缓存键与查询参数）
 * @param {Function|null} [options.fetch] fetch 实现（默认全局）
 * @param {object|null} [options.storage] localStorage 形状（默认全局）
 * @param {() => number} [options.now] 时钟（只用于测试 fetchedAt；缺省 Date.now）
 * @param {(message:string) => void} [options.onError] 网络/协议错误回调
 * @returns {{
 *   get: () => object|null,
 *   refresh: (options?:{signal?:AbortSignal}) => Promise<object|null>,
 *   profile: () => string|null,
 *   dispose: () => void,
 * }}
 */
export function createRulesClient(options = {}) {
  const fetchImpl =
    options.fetch === null
      ? null
      : typeof options.fetch === 'function'
        ? options.fetch
        : typeof globalThis.fetch === 'function'
          ? globalThis.fetch.bind(globalThis)
          : null
  const profileId =
    typeof options.profileId === 'string' && options.profileId.trim() !== ''
      ? options.profileId.trim()
      : null
  const storage =
    options.storage === null
      ? null
      : options.storage !== undefined
        ? options.storage
        : defaultStorage()
  const onError = typeof options.onError === 'function' ? options.onError : () => {}
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const storageKey = rulesStorageKey(profileId)

  let snapshot = null
  let disposed = false

  // 启动时先读缓存：即使第一次 `/api/ai/rules` 还没回来，第一轮也不会没有规则。
  if (storage !== null) {
    try {
      const raw = storage.getItem(storageKey)
      if (typeof raw === 'string' && raw !== '') {
        snapshot = snapshotFromCache(JSON.parse(raw), profileId)
      }
    } catch {
      // 坏缓存 / 隐私模式：当作没有，等网络刷新
    }
  }

  const persist = () => {
    if (storage === null || snapshot === null) return
    try {
      storage.setItem(storageKey, JSON.stringify(snapshot))
    } catch {
      // 配额满 / 不可写：规则仍在内存里，不影响本页
    }
  }

  return {
    /** 当前快照（可能来自缓存）；没有时返回 null。 */
    get() {
      return snapshot
    },
    profile() {
      return profileId
    },
    /**
     * 拉一次 `/api/ai/rules`。失败/坏响应返回 null 且**保留旧快照**。
     *
     * @param {{signal?:AbortSignal}} [refreshOptions]
     * @returns {Promise<object|null>}
     */
    async refresh(refreshOptions = {}) {
      if (disposed || fetchImpl === null) return null
      const query =
        profileId === null ? '' : `?profile=${encodeURIComponent(profileId)}`
      let response
      try {
        response = await fetchImpl(`/api/ai/rules${query}`, {
          headers: { accept: 'application/json' },
          ...(refreshOptions.signal === undefined ? {} : { signal: refreshOptions.signal }),
        })
      } catch (error) {
        onError(error instanceof Error ? error.message : String(error))
        return null
      }
      if (response === null || typeof response !== 'object' || response.ok !== true) {
        onError(
          t('ai.rules.http-error', {
            status: String(response?.status ?? t('ai.rules.network-error')),
          }),
        )
        return null
      }
      let payload
      try {
        payload = await response.json()
      } catch (error) {
        onError(error instanceof Error ? error.message : String(error))
        return null
      }
      const next = snapshotOf(payload, profileId)
      if (next === null) {
        onError(t('ai.rules.invalid-response'))
        return null
      }
      // sha 相同 = 文件与选择都没变：只更新时间，不重建快照（省 localStorage 写）。
      if (snapshot !== null && next.sha !== '' && next.sha === snapshot.sha) {
        snapshot = { ...snapshot, fetchedAt: new Date(now()).toISOString() }
        return snapshot
      }
      snapshot = { ...next, fetchedAt: new Date(now()).toISOString() }
      persist()
      return snapshot
    },
    dispose() {
      disposed = true
    },
  }
}

/** 默认 storage：localStorage 不可用时返回 null（调用方用内存）。 */
function defaultStorage() {
  try {
    const storage = globalThis.localStorage
    if (storage !== null && storage !== undefined && typeof storage.getItem === 'function') {
      return storage
    }
  } catch {
    // 隐私模式 / 沙箱访问 localStorage 会抛
  }
  return null
}
