/**
 * 命令行**纯函数层**（M7）：解析、别名、历史、候选。
 *
 * 命令行是 Rhino 式的工作习惯：键盘打短名比在功能区里找按钮快。这里只做
 * 文本 → 命令 id 的映射，不 import 任何客户端模块；真正执行由 `index.js`
 * 用**已注册的命令描述符**完成（与功能区按钮同一个 `run`，不伪造入口）。
 *
 * 设计要点：
 *  - 别名表是唯一事实来源，`?` 列表也从它反推，不会出现“能打但列表里没有”；
 *  - 历史去重**只去连续重复**（Rhino 也这样）：用户重复执行同一命令时
 *    按 ↑ 一次就能拿到，但不会把历史刷成同一行；
 *  - 未知命令返回 `{kind:'unknown', message}` 而不是抛异常——输入一半的内容
 *    也可能被回车，提示比崩溃有用。
 */

/** 帮助/列表的触发字符；`?co` 这种带前缀的写法列出匹配项。 */
export const COMMANDLINE_HELP_TOKEN = '?'

/**
 * 别名 → 命令 id。
 *
 * 短名沿用 Rhino 习惯（l/pl/c/a/e/s/p/m/co/ro/sc/d/u/r/ze/sa），再补一份
 * 全拼降低记忆成本；`cp` 指向只读的工作平面状态命令。
 */
export const COMMANDLINE_ALIASES = Object.freeze({
  l: 'cad3d.geo.line',
  line: 'cad3d.geo.line',
  pl: 'cad3d.geo.polyline',
  polyline: 'cad3d.geo.polyline',
  c: 'cad3d.geo.circle',
  circle: 'cad3d.geo.circle',
  a: 'cad3d.geo.arc',
  arc: 'cad3d.geo.arc',
  e: 'cad3d.geo.ellipse',
  ellipse: 'cad3d.geo.ellipse',
  s: 'cad3d.geo.spline',
  spline: 'cad3d.geo.spline',
  p: 'cad3d.geo.point',
  point: 'cad3d.geo.point',
  m: 'cad3d.edit.move',
  move: 'cad3d.edit.move',
  co: 'cad3d.edit.copy',
  copy: 'cad3d.edit.copy',
  ro: 'cad3d.edit.rotate',
  rotate: 'cad3d.edit.rotate',
  sc: 'cad3d.edit.scale',
  scale: 'cad3d.edit.scale',
  d: 'cad3d.geo.delete',
  del: 'cad3d.geo.delete',
  u: 'cad3d.geo.undo',
  undo: 'cad3d.geo.undo',
  r: 'cad3d.geo.redo',
  redo: 'cad3d.geo.redo',
  ze: 'cad3d.view.zoom-extents',
  zoom: 'cad3d.view.zoom-extents',
  sa: 'cad3d.edit.select-all',
  selectall: 'cad3d.edit.select-all',
  cp: 'cad3d.cplane.status',
  cplane: 'cad3d.cplane.status',
})

/** 命令 id → 别名列表（`?` 列表与状态输出共用）。 */
function aliasesByCommandId() {
  const map = new Map()
  for (const [alias, commandId] of Object.entries(COMMANDLINE_ALIASES)) {
    const list = map.get(commandId) ?? []
    list.push(alias)
    map.set(commandId, list)
  }
  return map
}

/**
 * 解析一行输入。
 *
 * @param {unknown} input
 * @returns {
 *   | {kind:'empty', token:string}
 *   | {kind:'help', token:string, query:string}
 *   | {kind:'command', token:string, commandId:string, viaAlias:boolean}
 *   | {kind:'unknown', token:string, message:string}
 * }
 */
export function parseCommandLine(input) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (raw === '') return { kind: 'empty', token: '' }
  if (raw.startsWith(COMMANDLINE_HELP_TOKEN)) {
    return {
      kind: 'help',
      token: raw,
      query: raw.slice(COMMANDLINE_HELP_TOKEN.length).trim(),
    }
  }
  const token = raw.toLowerCase()
  // 完整命令 id 也接受：用户从调试钩子/面板文案里复制过来的 id 能直接跑。
  if (token.startsWith('cad3d.')) {
    return { kind: 'command', token: raw, commandId: token, viaAlias: false }
  }
  const commandId = COMMANDLINE_ALIASES[token]
  if (commandId !== undefined) {
    return { kind: 'command', token: raw, commandId, viaAlias: true }
  }
  return {
    kind: 'unknown',
    token: raw,
    message: `未知命令「${raw}」。输入 ? 查看命令列表。`,
  }
}

/**
 * 命令历史（最多 `limit` 条，连续重复只保留一条）。
 *
 * 游标语义：`push` 后在末尾；`previous()` 从最后一条开始往回，`next()` 往前走，
 * 越过最后一条返回 null（调用方清空输入框，与浏览器地址栏一致）。
 *
 * @param {{limit?:number}} [options]
 */
export function createCommandHistory(options = {}) {
  const limit =
    Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 50
  let entries = []
  let cursor = 0

  function snapshot() {
    return [...entries]
  }

  return {
    /** 记录一条历史；空白不记录，连续重复只留一条。返回当前历史副本。 */
    push(text) {
      const value = typeof text === 'string' ? text.trim() : ''
      if (value !== '') {
        if (entries.length === 0 || entries[entries.length - 1] !== value) {
          entries.push(value)
          if (entries.length > limit) entries = entries.slice(entries.length - limit)
        }
      }
      cursor = entries.length
      return snapshot()
    },
    /** ↑：上一条（最近的一条先出来）；没有历史返回 null。 */
    previous() {
      if (entries.length === 0) return null
      cursor = Math.max(0, cursor - 1)
      return entries[cursor]
    },
    /** ↓：下一条；已经越过最后一条时返回 null（游标停在末尾）。 */
    next() {
      if (entries.length === 0) return null
      if (cursor >= entries.length - 1) {
        cursor = entries.length
        return null
      }
      cursor += 1
      return entries[cursor]
    },
    /** 重新打开输入框/执行后调用：游标回到末尾。 */
    reset() {
      cursor = entries.length
    },
    /** 历史副本（不含游标状态）。 */
    entries() {
      return snapshot()
    },
    get size() {
      return entries.length
    },
  }
}

/**
 * 命令候选：按前缀过滤别名/id/标题。
 *
 * @param {unknown} prefix 空串/`?` 后的过滤词
 * @param {Array<{id:string, title?:string}>} catalog 已注册命令描述符
 * @returns {Array<{id:string, title:string, aliases:string[]}>}
 */
export function commandCandidates(prefix, catalog) {
  const needle = typeof prefix === 'string' ? prefix.trim().toLowerCase() : ''
  const aliasesById = aliasesByCommandId()
  const rows = []
  for (const entry of Array.isArray(catalog) ? catalog : []) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.id !== 'string' || entry.id === '') continue
    const aliases = aliasesById.get(entry.id) ?? []
    const title =
      typeof entry.title === 'string' && entry.title !== '' ? entry.title : entry.id
    // 命令 id 只在整个前缀 `cad3d…` 时参与匹配：否则单字母 `c` 会命中所有
    // `cad3d.*`，别名过滤就失效了。
    const matches =
      needle === '' ||
      aliases.some((alias) => alias.startsWith(needle)) ||
      (needle.startsWith('cad3d') && entry.id.toLowerCase().startsWith(needle)) ||
      title.toLowerCase().startsWith(needle)
    if (!matches) continue
    rows.push({ id: entry.id, title, aliases: [...aliases] })
  }
  return rows
}

/**
 * `?` 的输出文本：别名 + 标题，按别名列对齐（等宽字体下像一张命令表）。
 *
 * @param {Array<{id:string, title:string, aliases:string[]}>} candidates
 */
export function formatCommandHelp(candidates) {
  const rows = Array.isArray(candidates) ? candidates : []
  if (rows.length === 0) return '没有匹配的命令。'
  const labels = rows.map((row) =>
    row.aliases.length > 0 ? row.aliases.join(' / ') : row.id,
  )
  const width = Math.max(...labels.map((label) => label.length))
  const lines = rows.map((row, index) => {
    const title = row.title.replace(/…+$/, '')
    return `${labels[index].padEnd(width)}  ${title}`
  })
  return [`命令（共 ${rows.length} 条，输入别名后回车）：`, ...lines].join('\n')
}
