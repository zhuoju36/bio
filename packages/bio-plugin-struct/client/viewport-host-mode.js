/**
 * 结构视口「是否使用 `bio-viewport` 真实宿主」的开关（纯函数，可单测）。
 *
 * 为什么单独一层：`viewport.js` 依赖 three 与 `/vendor/jsm/**`，Node 测试
 * import 不了；把开关解析抽成纯函数，才能钉住"默认新路径 + 可回退旧路径"
 * 这条迁移契约（见 `docs/viewport-core-migration.md` §4/§8）。
 *
 * 解析优先级（从高到低）：
 *  1. URL 查询参数 `?bioViewportHost=host|legacy`（验收/排障单次覆盖）；
 *  2. `localStorage['bio.struct.viewportHost.v1']`（用户在设置页/控制台切换）；
 *  3. `globalThis.__BIO_VIEWPORT_HOST__`（嵌入方/脚本注入的部署级覆盖）；
 *  4. 默认 `'host'`（Phase 1 默认走新路径；旧路径保留到验收通过后再删）。
 *
 * 非法值一律忽略并继续往下一级找；不会因为写错一个字符串就悄悄改行为。
 */

/** 合法取值。 */
export const VIEWPORT_HOST_MODES = ['host', 'legacy']

/** localStorage / 查询参数使用的键。 */
export const VIEWPORT_HOST_STORAGE_KEY = 'bio.struct.viewportHost.v1'
export const VIEWPORT_HOST_QUERY_KEY = 'bioViewportHost'

/** 默认模式：Phase 1 默认接真实宿主。 */
export const DEFAULT_VIEWPORT_HOST_MODE = 'host'

/**
 * 校验并归一化一个候选值。
 *
 * @param {unknown} value
 * @returns {'host'|'legacy'|null}
 */
export function normalizeViewportHostMode(value) {
  if (typeof value !== 'string') return null
  const mode = value.trim().toLowerCase()
  return VIEWPORT_HOST_MODES.includes(mode) ? mode : null
}

/**
 * 解析当前应使用的视口路径。
 *
 * @param {{
 *   search?: string|null,
 *   storage?: { getItem(key: string): string|null }|null,
 *   overrides?: unknown,
 * }} [sources]
 * @returns {'host'|'legacy'}
 */
export function resolveViewportHostMode(sources = {}) {
  const { search = null, storage = null, overrides = null } = sources

  if (typeof search === 'string' && search.length > 0) {
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`)
    const fromQuery = normalizeViewportHostMode(params.get(VIEWPORT_HOST_QUERY_KEY))
    if (fromQuery !== null) return fromQuery
  }

  if (storage !== null && typeof storage.getItem === 'function') {
    try {
      const fromStorage = normalizeViewportHostMode(
        storage.getItem(VIEWPORT_HOST_STORAGE_KEY),
      )
      if (fromStorage !== null) return fromStorage
    } catch {
      // 隐私模式/禁用存储：继续下一级。
    }
  }

  const fromOverrides = normalizeViewportHostMode(overrides)
  if (fromOverrides !== null) return fromOverrides

  return DEFAULT_VIEWPORT_HOST_MODE
}

/**
 * 浏览器环境的便捷入口：从 `location.search` / `localStorage` / 注入全局读取。
 *
 * @param {{
 *   location?: { search?: string }|null,
 *   storage?: { getItem(key: string): string|null }|null,
 *   globalObject?: { __BIO_VIEWPORT_HOST__?: unknown }|null,
 * }} [environment]
 * @returns {'host'|'legacy'}
 */
export function resolveViewportHostModeFromWindow(environment = {}) {
  const {
    location = typeof window !== 'undefined' ? window.location : null,
    storage = typeof window !== 'undefined' ? window.localStorage : null,
    globalObject = typeof globalThis !== 'undefined' ? globalThis : null,
  } = environment
  return resolveViewportHostMode({
    search: location?.search ?? null,
    storage: storage ?? null,
    overrides: globalObject?.__BIO_VIEWPORT_HOST__ ?? null,
  })
}
