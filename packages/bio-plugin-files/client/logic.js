/**
 * 文件管理器的纯函数层。
 *
 * 面板只做"状态 → DOM"；排序、格式化、路径拼接/省略、展开状态合并与
 * 行模型都在这里，用 `node --test` 直接覆盖边界（0 B / 1023 / 1024 /
 * 1.5 MB / 无效 mtime / 截断 / 空目录 / 错误码）。不 import 任何 DOM。
 *
 * ## 行模型的形状
 *
 * `buildRows` 把"根目录条目 + 已加载的子目录 + 展开集合 + 在飞集合 + 错误表"
 * 摊平成一维数组，交给面板逐行画。摊平放在这里而不是面板里，是因为
 * "展开后子项在父项之后、深度 +1、截断提示在最后"是**业务规则**，值得单测；
 * DOM 结构本身反而没什么可测的。
 */

import { t } from './i18n.js'

/** 目录在排序中靠前；未知类型排最后。 */
const KIND_RANK = Object.freeze({ dir: 0, file: 1, other: 2 })

/** 错误码 → 词条 key。服务端新增错误码时这里不猜文案，落到 unknown。 */
const ERROR_KEYS = Object.freeze({
  'workspace-path-outside': 'files.error.outside',
  'workspace-not-directory': 'files.error.not-directory',
  'workspace-read-failed': 'files.error.read-failed',
  'workspace-root-unknown': 'files.error.root-unknown',
  'workspace-root-missing': 'files.error.root-missing',
})

/**
 * 稳定、与 locale 无关的条目比较：目录在前、同类按名字码位。
 *
 * `localeCompare` 会随系统 locale 改变顺序（同一份目录在两台机器上不同），
 * 所以这里用 `<`。排序必须在服务端截断之前完成，客户端再排一次只是为了
 * 防御"旧缓存/测试替身"——两处规则相同。
 */
export function compareEntries(left, right) {
  const leftRank = KIND_RANK[left?.kind] ?? KIND_RANK.other
  const rightRank = KIND_RANK[right?.kind] ?? KIND_RANK.other
  if (leftRank !== rightRank) return leftRank - rightRank
  const a = String(left?.name ?? '')
  const b = String(right?.name ?? '')
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/** 排序副本（不改入参）。 */
export function sortEntries(entries) {
  if (!Array.isArray(entries)) return []
  return [...entries].sort(compareEntries)
}

/**
 * 名称以 `.` 开头就是隐藏项（目录、文件都算）。
 *
 * 这只是面板视图规则：服务端仍然返回全部条目，过滤发生在渲染前的行模型里，
 * 因此切换显示/隐藏不会改动展开集合、子目录缓存或加载状态。
 */
export function isHiddenEntry(entry) {
  return String(entry?.name ?? '').startsWith('.')
}

/**
 * 按「显示隐藏项」开关过滤条目，返回新数组、不改入参也不重排。
 *
 * 默认 `showHidden = false`，与面板默认隐藏 dot 条目的行为一致。
 */
export function visibleEntries(entries, showHidden = false) {
  if (!Array.isArray(entries)) return []
  if (showHidden === true) return [...entries]
  return entries.filter((entry) => !isHiddenEntry(entry))
}

/**
 * 大小的人类可读形式：B 取整；KB 及以上保留一位小数、整数时去掉 `.0`。
 *
 * 无效值（`NaN` / `Infinity` / 负数 / 非数字）返回 `—`：面板宁可显示"不知道"，
 * 也不要把 `NaN B` 当成真实大小。
 */
export function formatSize(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.floor(bytes)} B`
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const rounded = Math.round(value * 10) / 10
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} ${units[unit]}`
}

/**
 * 修改时间 → 本地 `YYYY-MM-DD HH:mm`。
 *
 * 无效 mtime（非有限数、负数、`Date` 无法表示）返回 `—`。用本地时间而不是
 * UTC：文件管理器回答的是"我几点改的"。
 */
export function formatTime(mtimeMs) {
  if (typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs) || mtimeMs < 0) return '—'
  const date = new Date(mtimeMs)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (value) => String(value).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    ` ${pad(date.getHours())}:${pad(date.getMinutes())}`
  )
}

/** 相对 POSIX 路径的父路径；根/顶层返回空串（面板因此知道缩进层级）。 */
export function parentPathOf(path) {
  if (typeof path !== 'string' || path === '' || path === '.') return ''
  const trimmed = path.replace(/\/+$/, '')
  const index = trimmed.lastIndexOf('/')
  return index <= 0 ? '' : trimmed.slice(0, index)
}

/** 拼接相对路径；父为空时就是名字。 */
export function childPath(parent, name) {
  const base = typeof parent === 'string' ? parent.replace(/^\/+|\/+$/g, '') : ''
  const leaf = String(name ?? '')
  return base === '' ? leaf : `${base}/${leaf}`
}

/**
 * 给服务器条目补上相对路径。
 *
 * 服务端只回 `name`，路径是客户端根据"正在列哪个目录"拼出来的；拼一次并
 * 存进行模型，展开/重试/展开状态都用同一个字符串，不会因为父路径换了写法
 * 而错位。
 */
export function decorateEntries(parent, entries) {
  if (!Array.isArray(entries)) return []
  return entries.map((entry) => ({
    ...entry,
    path: childPath(parent, entry?.name),
  }))
}

/** 展开集合的不可变切换：返回新 Set，方便测试断言"旧集合没被改"。 */
export function toggleExpanded(expanded, path) {
  const next = new Set(expanded instanceof Set ? expanded : [])
  if (typeof path !== 'string' || path === '') return next
  if (next.has(path)) next.delete(path)
  else next.add(path)
  return next
}

/**
 * 根目录状态：错误优先，其次"还没有结果"= 加载中，空数组 = 空目录。
 *
 * 三者文案不同（空目录不是错误，加载中也不是空目录），面板据此选择显示块。
 */
export function rootStatus(state = {}) {
  if (state?.error !== null && state?.error !== undefined) return { kind: 'error' }
  if (state?.listing === null || state?.listing === undefined) return { kind: 'loading' }
  const entries = state.listing.entries
  if (!Array.isArray(entries) || entries.length === 0) return { kind: 'empty' }
  return { kind: 'ready' }
}

/**
 * 错误 → 可读文案。
 *
 * `translate` 可注入（测试用），默认取当前 catalog；服务端的具体原因放在
 * `{detail}` 里，界面上既看到"哪类失败"也看到"哪条路径/什么 errno"。
 */
export function errorText(error, translate = t) {
  const code = typeof error?.code === 'string' ? error.code : ''
  const detail =
    typeof error?.message === 'string' && error.message !== '' ? error.message : ''
  const key = ERROR_KEYS[code]
  if (key !== undefined) return translate(key, { detail })
  return translate('files.error.unknown', { detail: detail === '' ? code : detail })
}

/** 截断提示；未截断时返回空串（面板据此决定要不要加这一行）。 */
export function truncatedText(truncated, translate = t) {
  return truncated === true ? translate('files.truncated') : ''
}

/**
 * 把面板状态摊平成待渲染的行。
 *
 * `entries` 必须已经 `decorateEntries`（带 `path`）。子目录的四种状态各对应
 * 一行：加载中 / 加载失败（可重试）/ 空文件夹 / 已加载。截断提示放在该子目录
 * 所有子项之后。
 *
 * `showHidden` 默认 false：名称以 `.` 开头的条目（目录和文件）不出现在行里。
 * 过滤只影响本次输出的行；`children` / `expanded` / `pending` / `errors` 这些
 * 状态既不被修改也不被清空，所以再次显示时展开态和缓存都还在。展开目录的
 * 子项全被过滤时与真正的空目录一样显示空提示；截断提示仍然保留。
 *
 * @param {{
 *   entries?: readonly object[],
 *   children?: Map<string, { entries: readonly object[], truncated: boolean }>,
 *   expanded?: Set<string>,
 *   pending?: Set<string>,
 *   errors?: Map<string, unknown>,
 *   showHidden?: boolean,
 * }} options
 * @returns {readonly object[]} 行对象；`type` 为 entry/loading/error/empty/truncated
 */
export function buildRows(options = {}) {
  const entries = Array.isArray(options.entries) ? options.entries : []
  const children = options.children instanceof Map ? options.children : new Map()
  const expanded = options.expanded instanceof Set ? options.expanded : new Set()
  const pending = options.pending instanceof Set ? options.pending : new Set()
  const errors = options.errors instanceof Map ? options.errors : new Map()
  const showHidden = options.showHidden === true
  const rows = []

  const walk = (list, depth) => {
    for (const entry of sortEntries(visibleEntries(list, showHidden))) {
      if (entry === null || typeof entry !== 'object') continue
      const path = typeof entry.path === 'string' ? entry.path : childPath('', entry.name)
      const isDir = entry.kind === 'dir'
      const isExpanded = isDir && expanded.has(path)
      rows.push({
        type: 'entry',
        depth,
        path,
        name: String(entry.name ?? ''),
        kind: entry.kind,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        expanded: isExpanded,
      })
      if (!isExpanded) continue

      const childDepth = depth + 1
      if (pending.has(path)) {
        rows.push({ type: 'loading', depth: childDepth, path })
        continue
      }
      const failure = errors.get(path)
      if (failure !== undefined) {
        rows.push({ type: 'error', depth: childDepth, path, error: failure })
        continue
      }
      const child = children.get(path)
      if (child === undefined) {
        // 已展开但还没有结果：正常路径上点击时已放进 pending；这里兜底成
        // "加载中"，避免画出一个展开却没有内容的空壳。
        rows.push({ type: 'loading', depth: childDepth, path })
        continue
      }
      const childEntries = visibleEntries(child.entries, showHidden)
      if (childEntries.length === 0) {
        rows.push({ type: 'empty', depth: childDepth, path })
      } else {
        walk(childEntries, childDepth)
      }
      if (child.truncated === true) {
        rows.push({ type: 'truncated', depth: childDepth, path })
      }
    }
  }

  walk(entries, 0)
  return rows
}

/**
 * 路径省略显示：中段省略，保留头尾。
 *
 * 根路径的头（`/home/...`）说明位置、尾（最后两级目录）说明是哪个项目，
 * 只留头或只留尾都会让用户不确定。完整路径仍放在 `title` 里。
 */
export function ellipsizePath(path, maxLength = 64) {
  const text = typeof path === 'string' ? path : ''
  const max = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : 64
  if (text.length <= max) return text
  if (max <= 1) return '…'.slice(0, max)
  const budget = max - 1
  const head = Math.ceil(budget / 2)
  const tail = budget - head
  return `${text.slice(0, head)}…${tail > 0 ? text.slice(-tail) : ''}`
}

/** 条目类型 → 词条 key（面板用于非文件行的类型说明）。 */
export function entryKindKey(kind) {
  if (kind === 'dir') return 'files.kind.dir'
  if (kind === 'file') return 'files.kind.file'
  return 'files.kind.other'
}

/* ───────────────────────── 工作区根目录选择 ───────────────────────── */

/**
 * `/api/workspace/roots` 响应 → 面板可用的根列表。
 *
 * 响应是运行时数据（用户随时在设置里增删根），逐项校验形状：畸形条目跳过，
 * 不让一条坏数据把整个选择器打掉。`defaultRootId` 不在这里猜，直接认每条
 * 自带的 `isDefault`——服务端是唯一权威。
 *
 * @param {unknown} payload
 * @returns {{ id: string, name: string, path: string, isDefault: boolean, exists: boolean, writable: boolean, projectCount: number }[]}
 */
export function rootsFromPayload(payload) {
  const raw = payload !== null && typeof payload === 'object' ? payload.roots : undefined
  if (!Array.isArray(raw)) return []
  const roots = []
  const seen = new Set()
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const id = item.id
    const name = item.name
    const path = item.path
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue
    if (typeof name !== 'string' || typeof path !== 'string') continue
    seen.add(id)
    roots.push({
      id,
      // 显示名缺失时退回 id：选择器上至少有一个可点的选项，而不是空白。
      name: name === '' ? id : name,
      path,
      isDefault: item.isDefault === true,
      // `exists` 缺省按 true 处理（老服务端没有该字段时不要把根画成"不存在"）。
      exists: item.exists !== false,
      writable: item.writable === true,
      projectCount:
        typeof item.projectCount === 'number' && Number.isFinite(item.projectCount)
          ? item.projectCount
          : 0,
    })
  }
  return roots
}

/**
 * 选当前根：保留用户原来的选择（根还在时），否则 default，最后第一个。
 *
 * @param {readonly { id: string }[]} roots
 * @param {unknown} preferred
 * @returns {string | null} 根 id；没有根时 null（面板显示可操作空态）
 */
export function pickRootId(roots, preferred) {
  const list = Array.isArray(roots)
    ? roots.filter((root) => root !== null && typeof root === 'object' && typeof root.id === 'string')
    : []
  if (list.length === 0) return null
  if (typeof preferred === 'string' && list.some((root) => root.id === preferred)) return preferred
  const fallback = list.find((root) => root.isDefault === true) ?? list[0]
  return typeof fallback?.id === 'string' ? fallback.id : null
}

/**
 * 面板头部显示路径：根名 + 路径，路径过长时中段省略（完整值在 title）。
 *
 * @param {unknown} root
 * @param {(key: string, params?: object) => string} translate
 */
export function rootLabel(root, translate = t) {
  if (root === null || typeof root !== 'object') return ''
  const name = typeof root.name === 'string' && root.name !== '' ? root.name : String(root.id ?? '')
  const path = typeof root.path === 'string' ? root.path : ''
  if (path === '') return name
  return `${name} · ${ellipsizePath(path, 52)}`
}
