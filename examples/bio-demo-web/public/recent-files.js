/**
 * 最近打开的本机文件（M3）：**纯逻辑**，浏览器与 node --test 共用。
 *
 * 只保存“打开 / 保存过的绝对路径”与显示名。条目形状：
 *
 * ```js
 * { kind: 'path', path: '/abs/project.bio.json', name: 'project.bio.json', at: 1700000000000 }
 * ```
 *
 * 设计边界：
 *
 * - **只存路径**，不存文件字节，也不为失效路径保留副本；
 * - 失效（文件被删除 / 移出允许根）由服务端 `POST /api/file-io/check-paths`
 *   判定，客户端只按结果展示“失效”并提供一键清除；
 * - `localStorage` 不可用（隐私模式 / 配额满 / 非浏览器环境）时读回空表、
 *   写入返回 `false`，**不抛异常**，调用方把最近列表当成可选能力；
 * - 同路径记录去重并移到最前，最多保留 {@link RECENT_FILES_LIMIT} 条。
 */

export const RECENT_FILES_KEY = 'bio.recentFiles.v1'
export const RECENT_FILES_LIMIT = 20

/** 本机绝对路径的粗判（Windows 盘符 / POSIX 根）；服务端仍会做完整校验。 */
function looksAbsolute(path) {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)
}

/** 显示名兜底：取最后一段路径（不依赖 node:path，浏览器也能跑）。 */
function fallbackName(path) {
  const parts = path.split(/[\\/]+/).filter((part) => part !== '')
  return parts.length === 0 ? path : parts[parts.length - 1]
}

/** 条目的稳定键：同一路径只保留一条。 */
export function recentFileKey(entry) {
  if (entry === null || typeof entry !== 'object') return ''
  if (entry.kind !== 'path') return ''
  if (typeof entry.path !== 'string') return ''
  const path = entry.path.trim()
  return path === '' ? '' : `path:${path}`
}

/**
 * 归一化一个条目；形状不对 / 不是绝对路径 → `null`（忽略而不是猜）。
 */
export function normalizeRecentEntry(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (raw.kind !== 'path') return null
  if (typeof raw.path !== 'string') return null
  const path = raw.path.trim()
  if (path === '' || !looksAbsolute(path)) return null
  const name =
    typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : fallbackName(path)
  const at =
    typeof raw.at === 'number' && Number.isFinite(raw.at) && raw.at > 0 ? raw.at : 0
  return { kind: 'path', path, name, at }
}

/** 归一化整张表：逐条校验、按路径去重（保留先出现的那条）。 */
export function normalizeRecentFiles(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const entry = normalizeRecentEntry(item)
    if (entry === null) continue
    const key = recentFileKey(entry)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(entry)
    if (out.length >= RECENT_FILES_LIMIT) break
  }
  return out
}

function resolveStorage(storage) {
  if (storage !== null && storage !== undefined && typeof storage.getItem === 'function') {
    return storage
  }
  try {
    return globalThis.localStorage ?? null
  } catch {
    // 某些浏览器的隐私模式访问 localStorage 会直接抛 SecurityError。
    return null
  }
}

/** 读最近文件表；存储不可用 / JSON 损坏都返回空表。 */
export function readRecentFiles(storage) {
  const store = resolveStorage(storage)
  if (store === null) return []
  let text
  try {
    text = store.getItem(RECENT_FILES_KEY)
  } catch {
    return []
  }
  if (typeof text !== 'string' || text.trim() === '') return []
  try {
    return normalizeRecentFiles(JSON.parse(text))
  } catch {
    return []
  }
}

/** 写最近文件表；成功 `true`，存储不可用 / 配额满 `false`。 */
export function writeRecentFiles(storage, entries) {
  const store = resolveStorage(storage)
  if (store === null) return false
  try {
    store.setItem(RECENT_FILES_KEY, JSON.stringify(normalizeRecentFiles(entries)))
    return true
  } catch {
    return false
  }
}

/**
 * 记一条记录并移到最前；返回最新的列表。
 *
 * `entry` 至少要有 `{kind:'path', path, name?}`；`at` 缺省当前时间。
 * 写入失败（存储不可用）时仍返回内存中的新列表，调用方不必把“记不住”说成
 * “打不开文件”。
 */
export function addRecentFile(storage, entry, now = Date.now()) {
  const normalized = normalizeRecentEntry({ ...entry, at: entry?.at ?? now })
  if (normalized === null) return readRecentFiles(storage)
  const current = readRecentFiles(storage)
  const key = recentFileKey(normalized)
  const next = [normalized, ...current.filter((item) => recentFileKey(item) !== key)].slice(
    0,
    RECENT_FILES_LIMIT,
  )
  writeRecentFiles(storage, next)
  return next
}

/** 按 key（`recentFileKey`）或路径移除一条；返回最新列表。 */
export function removeRecentFile(storage, keyOrPath) {
  if (typeof keyOrPath !== 'string' || keyOrPath === '') return readRecentFiles(storage)
  const key = keyOrPath.startsWith('path:') ? keyOrPath : `path:${keyOrPath}`
  const next = readRecentFiles(storage).filter((item) => recentFileKey(item) !== key)
  writeRecentFiles(storage, next)
  return next
}

/** 清空全部最近记录（失效路径“一键清除”的后备动作）。 */
export function clearRecentFiles(storage) {
  writeRecentFiles(storage, [])
  return []
}

/**
 * 按服务端校验结果拆出失效路径。
 *
 * @param {readonly {path:string}[]} entries 最近列表
 * @param {readonly {path:string, valid:boolean}[] | undefined} results 校验结果
 * @returns {string[]} 失效路径（去重、保持原顺序）；没有结果时返回空数组
 */
export function invalidRecentPaths(entries, results) {
  if (!Array.isArray(entries) || !Array.isArray(results)) return []
  const valid = new Set()
  for (const result of results) {
    if (result !== null && typeof result === 'object' && result.valid === true) {
      if (typeof result.path === 'string') valid.add(result.path)
    }
  }
  const out = []
  const seen = new Set()
  for (const entry of entries) {
    const path = entry !== null && typeof entry === 'object' ? entry.path : undefined
    if (typeof path !== 'string' || path === '' || valid.has(path) || seen.has(path)) continue
    seen.add(path)
    out.push(path)
  }
  return out
}
