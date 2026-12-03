/**
 * CAD3D 视口「是否使用 `bio-viewport` 真实宿主」的开关（纯函数，可单测）。
 *
 * 与结构视口 `bio-plugin-struct/client/viewport-host-mode.js` 同一份解析语义，
 * 只换存储键（两个专业各自能独立回退，互不影响）：
 *
 * 解析优先级（从高到低）：
 *  1. URL 查询参数 `?bioViewportHost=host|legacy`（验收/排障单次覆盖，两个专业共用）；
 *  2. `localStorage['bio.cad3d.viewportHost.v1']`（用户在控制台/设置里切换）；
 *  3. `globalThis.__BIO_CAD3D_VIEWPORT_HOST__`（嵌入方/脚本注入的部署级覆盖）；
 *  4. 默认 `'host'`（Phase 1 起默认走新路径；旧路径保留到验收通过后再删）。
 *
 * 非法值一律忽略并继续往下一级找；不会因为写错一个字符串就悄悄改行为。
 */

/** 合法取值。 */
export const VIEWPORT_HOST_MODES = ['host', 'legacy']

/** localStorage 使用的键（CAD3D 独立于结构视口）。 */
export const VIEWPORT_HOST_STORAGE_KEY = 'bio.cad3d.viewportHost.v1'

/** 查询参数键（与结构视口共用：一次 URL 覆盖整个应用）。 */
export const VIEWPORT_HOST_QUERY_KEY = 'bioViewportHost'

/** 默认模式：默认接真实宿主。 */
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
 *   globalObject?: { __BIO_CAD3D_VIEWPORT_HOST__?: unknown }|null,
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
    overrides: globalObject?.__BIO_CAD3D_VIEWPORT_HOST__ ?? null,
  })
}
