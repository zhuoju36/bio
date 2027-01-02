/**
 * 命令行**纯函数层**（M7/P199）：解析、别名、历史、候选、补全选择、重复命令。
 *
 * 命令行是 Rhino 式的工作习惯：键盘打短名比在功能区里找按钮快。这里只做
 * 文本 → 命令 id 的映射，不 import 任何客户端 DOM 模块；真正执行由 `index.js`
 * 用**已注册的命令描述符**完成（与功能区按钮同一个 `run`，不伪造入口）。
 * P199 把补全下拉与“重复上一命令”的状态也收进这一层：DOM 只渲染状态机给出的
 * 行与选中项，纯测试可以不碰浏览器就把过滤/排序/选择/重复语义钉住。
 *
 * 设计要点：
 *  - 别名表是唯一事实来源，`?` 列表也从它反推，不会出现“能打但列表里没有”；
 *  - 历史去重**只去连续重复**（Rhino 也这样）：用户重复执行同一命令时
 *    按 ↑ 一次就能拿到，但不会把历史刷成同一行；
 *  - 未知命令返回 `{kind:'unknown', message}` 而不是抛异常——输入一半的内容
 *    也可能被回车，提示比崩溃有用；
 *  - 补全排序先精确、再前缀、最后包含：输入 `cp` 时 `cp` 别名永远排第一，
 *    不会因为注册表里恰好有更长的 id 把它挤下去。
 */

import { t } from './i18n.js'

/** 帮助/列表的触发字符；`?co` 这种带前缀的写法列出匹配项。 */
export const COMMANDLINE_HELP_TOKEN = '?'

/**
 * 别名 → 命令 id。
 *
 * 短名沿用 Rhino 习惯（l/pl/c/a/e/s/p/m/co/ro/sc/d/u/r/ze/sa），再补一份
 * 全拼降低记忆成本；`cp` 指向只读的工作平面状态命令。
 *
 * P236/P267：`l`/`line`/`pl`/`polyline`/`c`/`a`/`e`/`s`/`p`/`nurbs` 全部指向
 * **交互式绘制**（点击/坐标直接取点）。旧的“先建点再选点”命令已从命令表与
 * 功能区移除，不再占用这些短名。
 */
export const COMMANDLINE_ALIASES = Object.freeze({
  l: 'cad3d.draw.line',
  line: 'cad3d.draw.line',
  pl: 'cad3d.draw.polyline',
  polyline: 'cad3d.draw.polyline',
  c: 'cad3d.geo.circle',
  circle: 'cad3d.geo.circle',
  a: 'cad3d.geo.arc',
  arc: 'cad3d.geo.arc',
  e: 'cad3d.geo.ellipse',
  ellipse: 'cad3d.geo.ellipse',
  s: 'cad3d.geo.spline',
  spline: 'cad3d.geo.spline',
  nurbs: 'cad3d.geo.nurbs',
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
  subo: 'cad3d.select.subobject',
  subobject: 'cad3d.select.subobject',
  cp: 'cad3d.cplane.status',
  cplane: 'cad3d.cplane.status',
  gb: 'cad3d.gumball.toggle',
  gumball: 'cad3d.gumball.toggle',
  cpm: 'cad3d.controlpoints.move',
  cpmove: 'cad3d.controlpoints.move',
  // P298：曲线编辑（Rhino 习惯的短名；t/sp/int 不与其他已注册别名冲突）。
  divide: 'cad3d.geo.curve-divide',
  div: 'cad3d.geo.curve-divide',
  dividedist: 'cad3d.geo.curve-divide-distance',
  dd: 'cad3d.geo.curve-divide-distance',
  t: 'cad3d.geo.curve-trim',
  trim: 'cad3d.geo.curve-trim',
  sp: 'cad3d.geo.curve-split',
  split: 'cad3d.geo.curve-split',
  int: 'cad3d.geo.curve-intersect',
  intersect: 'cad3d.geo.curve-intersect',
  ex: 'cad3d.geo.curve-extend',
  extend: 'cad3d.geo.curve-extend',
  // R6：块 / 组 / 选择集命令入口（短名避开既有别名；不覆盖任何命令）。
  block: 'cad3d.block.create',
  mkblock: 'cad3d.block.create',
  insertblock: 'cad3d.block.insert',
  iblock: 'cad3d.block.insert',
  explode: 'cad3d.block.explode',
  xplode: 'cad3d.block.explode',
  group: 'cad3d.edit.group',
  g: 'cad3d.edit.group',
  ungroup: 'cad3d.edit.ungroup',
  ug: 'cad3d.edit.ungroup',
  selectgroup: 'cad3d.edit.select-group',
  sg: 'cad3d.edit.select-group',
  selset: 'cad3d.edit.selection-set-save',
  ss: 'cad3d.edit.selection-set-save',
  restoreset: 'cad3d.edit.selection-set-restore',
  rs: 'cad3d.edit.selection-set-restore',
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
    message: t('cad3d.commandline.unknown-command-p0-type-for-the-command-list', { p0: raw }),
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
  if (rows.length === 0) return t('cad3d.commandline.no-matching-commands')
  const labels = rows.map((row) =>
    row.aliases.length > 0 ? row.aliases.join(' / ') : row.id,
  )
  const width = Math.max(...labels.map((label) => label.length))
  const lines = rows.map((row, index) => {
    const title = row.title.replace(/…+$/, '')
    return `${labels[index].padEnd(width)}  ${title}`
  })
  return [t('cad3d.commandline.commands-p0-total-type-an-alias-and-press-enter', { p0: rows.length }), ...lines].join('\n')
}

/** 输入框上方补全下拉的硬上限：再多会把画布挡掉半屏，Rhino 也只显示一小列。 */
export const COMMANDLINE_COMPLETION_LIMIT = 8

/** 空输入回车且没有成功历史时的提示；函数以便语言切换后现算。 */
export function commandLineRepeatEmptyHint() {
  return t('cad3d.commandline.nothing-to-repeat-run-a-command-first-for')
}

/** 别名表 → 命令 id 的别名列表；`aliases` 由调用方传入（内置 + 自定义合并后）。 */
function aliasesByCommandIdFrom(aliases) {
  const map = new Map()
  if (aliases === null || typeof aliases !== 'object') return map
  for (const [alias, commandId] of Object.entries(aliases)) {
    if (typeof alias !== 'string' || alias === '') continue
    if (typeof commandId !== 'string' || commandId === '') continue
    const list = map.get(commandId) ?? []
    list.push(alias.toLowerCase())
    map.set(commandId, list)
  }
  return map
}

/**
 * 补全时回填到输入框的文本：优先用**以当前输入开头**的最短别名，其次最短别名，
 * 最后退回命令 id。`?cp` 回填 `cp` 而不是 `cad3d.cplane.status`。
 *
 * @param {{id:string, aliases?:string[]}} row
 * @param {unknown} input
 */
export function pickCompletionLabel(row, input) {
  if (row === null || typeof row !== 'object' || typeof row.id !== 'string') return ''
  const needle = typeof input === 'string' ? input.trim().toLowerCase() : ''
  const aliases = Array.isArray(row.aliases)
    ? row.aliases.filter((alias) => typeof alias === 'string' && alias !== '')
    : []
  const matching = aliases.filter((alias) => alias.startsWith(needle))
  if (matching.length > 0) {
    return [...matching].sort(
      (left, right) => left.length - right.length || left.localeCompare(right),
    )[0]
  }
  // 输入本身在补命令 id（别名都不以它开头）时回填 id，不能退成最短别名，
  // 否则 `cad3d.geo.poi` + Tab 会被补成 `p`。
  if (needle !== '' && row.id.toLowerCase().startsWith(needle)) return row.id
  if (aliases.length > 0) {
    return [...aliases].sort(
      (left, right) => left.length - right.length || left.localeCompare(right),
    )[0]
  }
  return row.id
}

/**
 * 单条候选的匹配等级：数字越小越靠前。`Infinity` = 不匹配。
 *
 * 等级刻意把“精确”与“前缀”“包含”分开：用户输入的越完整，同一命令越靠前；
 * 同级里带别名的命令优先（键盘用户打别名更快）。
 */
function completionScore(id, title, aliases, needle) {
  const lowerId = id.toLowerCase()
  const lowerTitle = title.toLowerCase()
  let best = Infinity
  for (const alias of aliases) {
    if (alias === needle) return 0
    if (alias.startsWith(needle)) best = Math.min(best, 3)
    else if (alias.includes(needle)) best = Math.min(best, 6)
  }
  if (lowerId === needle) best = Math.min(best, 1)
  else if (lowerId.startsWith(needle)) best = Math.min(best, 4)
  else if (lowerId.includes(needle)) best = Math.min(best, 7)
  if (lowerTitle === needle) best = Math.min(best, 2)
  else if (lowerTitle.startsWith(needle)) best = Math.min(best, 5)
  else if (lowerTitle.includes(needle)) best = Math.min(best, 8)
  return best
}

/**
 * 自动补全候选：内置别名 + 自定义别名 + 全部已注册命令 id/标题。
 *
 * 与 M7 的 {@link commandCandidates} 的区别：
 *  - 不再只收“有别名”的命令，注册表里每条命令的 id/标题都能被搜到；
 *  - 匹配从前缀扩展到**包含**（大小写不敏感），排序见 {@link completionScore}；
 *  - 返回 `label`（Tab 回填文本）与 `score`，DOM 层不需要再算一遍。
 *
 * 输入里有空格（已经在写选项）或为空时返回空数组：下拉只在“选命令”阶段出现，
 * 不干扰 `cplane top` 这种多词输入。
 *
 * `options.all: true` 只给 `?` 帮助用：空输入也返回**全部**已注册命令（等价于
 * “列表模式”）。补全下拉不传它，所以空输入仍然不弹下拉；有输入时过滤/排序
 * 完全不变。
 *
 * @param {unknown} input
 * @param {Array<{id:string, title?:string}>} catalog
 * @param {{aliases?:Record<string,string>, all?:boolean}} [options]
 * @returns {Array<{id:string, title:string, aliases:string[], label:string, score:number}>}
 */
export function rankCommandCandidates(input, catalog, options = {}) {
  const raw = typeof input === 'string' ? input : ''
  const needle = raw.trim().toLowerCase()
  const all = options !== null && typeof options === 'object' && options.all === true
  // 任何一个空白（含末尾空格）都表示用户已经在写选项：收起下拉（帮助也一样）。
  if (/\s/.test(raw)) return []
  if (!all && needle === '') return []
  const aliases =
    options !== null && typeof options === 'object' && options.aliases !== undefined
      ? options.aliases
      : COMMANDLINE_ALIASES
  const aliasesById = aliasesByCommandIdFrom(aliases)
  const rows = []
  const seen = new Set()
  let order = 0
  for (const entry of Array.isArray(catalog) ? catalog : []) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.id !== 'string' || entry.id === '' || seen.has(entry.id)) continue
    seen.add(entry.id)
    const title =
      typeof entry.title === 'string' && entry.title !== '' ? entry.title : entry.id
    const entryAliases = [...(aliasesById.get(entry.id) ?? [])]
    // 列表模式（空 needle）不参与匹配评分：帮助表就是注册表全量。
    const score = needle === '' ? 0 : completionScore(entry.id, title, entryAliases, needle)
    if (!Number.isFinite(score)) continue
    rows.push({
      id: entry.id,
      title,
      aliases: entryAliases,
      label: pickCompletionLabel({ id: entry.id, aliases: entryAliases }, needle),
      score,
      order,
    })
    order += 1
  }
  rows.sort((left, right) => {
    if (left.score !== right.score) return left.score - right.score
    // `?` 帮助（空 needle）保持注册顺序，与功能区命令表对照时顺序稳定。
    if (needle === '') return left.order - right.order
    const aliasRank = (row) => (row.aliases.length > 0 ? 0 : 1)
    if (aliasRank(left) !== aliasRank(right)) return aliasRank(left) - aliasRank(right)
    // 同等级保持注册顺序：`cp` 的第二条是 cplane.world，而不是按 id 长度乱序。
    return left.order - right.order
  })
  return rows.map(({ order: ignored, ...row }) => row)
}

/**
 * 补全下拉的纯状态机：行、选中项、显隐。
 *
 * 只做状态，不碰 DOM；`index.js` 每帧按 `snapshot()` 重画，
 * 键盘（↑/↓/Tab/Enter）与鼠标点击都调用同一组方法，行为不会分叉。
 *
 * @param {{limit?:number}} [options]
 */
export function createCompletionState(options = {}) {
  const limit =
    Number.isInteger(options.limit) && options.limit > 0
      ? options.limit
      : COMMANDLINE_COMPLETION_LIMIT
  let rows = []
  let index = 0
  let active = false

  function snapshotRows() {
    return rows.map((row) => ({ ...row, aliases: [...row.aliases] }))
  }

  function snapshot() {
    return { active, index, limit, rows: snapshotRows() }
  }

  return {
    /** 换一批候选；选中项回到第一条（输入变化后不保留旧高亮）。 */
    set(nextRows) {
      const list = Array.isArray(nextRows) ? nextRows : []
      rows = list.slice(0, limit).map((row) => ({
        id: typeof row?.id === 'string' ? row.id : '',
        title: typeof row?.title === 'string' ? row.title : '',
        aliases: Array.isArray(row?.aliases)
          ? row.aliases.filter((alias) => typeof alias === 'string')
          : [],
        label: typeof row?.label === 'string' ? row.label : '',
        score: Number.isFinite(row?.score) ? row.score : 0,
      }))
      index = 0
      active = rows.length > 0
      return snapshot()
    },
    /** 关闭下拉（Esc / 输入清空 / 执行后）。 */
    clear() {
      rows = []
      index = 0
      active = false
      return snapshot()
    },
    /** ↑/↓：在候选中移动，越界夹在两端（不循环，避免按一下跳到底）。 */
    move(delta) {
      if (!active) return null
      const step = Number.isFinite(delta) ? Math.trunc(delta) : 0
      index = Math.min(rows.length - 1, Math.max(0, index + step))
      return rows[index] ?? null
    },
    /** 直接选中某一行（鼠标悬停/验收脚本）；越界返回 null。 */
    select(nextIndex) {
      if (!active || !Number.isInteger(nextIndex)) return null
      if (nextIndex < 0 || nextIndex >= rows.length) return null
      index = nextIndex
      return rows[index] ?? null
    },
    /** 当前选中行；下拉关闭时为 null。 */
    current() {
      return active ? rows[index] ?? null : null
    },
    hasItems() {
      return rows.length > 0
    },
    isActive() {
      return active
    },
    get size() {
      return rows.length
    },
    snapshot,
  }
}

/**
 * “重复上一命令”的纯状态：只记录**成功执行**过的输入。
 *
 * 由 `index.js` 在命令返回 `ok && executed` 时 `mark`；空输入回车取 `resolve('')`。
 * 失败（未知命令/禁用/执行抛错）不写入，Rhino 也不会把失败命令当成“上一条”。
 */
export function createRepeatState() {
  let last = null
  return {
    mark(text) {
      const value = typeof text === 'string' ? text.trim() : ''
      if (value !== '') last = value
      return last
    },
    last() {
      return last
    },
    hasLast() {
      return last !== null
    },
    clear() {
      last = null
    },
    /** 空输入 → 要重复的命令文本；非空返回 null（调用方按普通输入解析）。 */
    resolve(input) {
      const value = typeof input === 'string' ? input.trim() : ''
      return value === '' ? last : null
    },
  }
}
