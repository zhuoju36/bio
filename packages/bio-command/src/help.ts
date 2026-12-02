/**
 * 命令帮助与键位说明（P346，命令运行时 Phase 4）。
 *
 * 这一层只把**注册表条目**渲染成文本，不保存任何命令表：
 *  - 2D/3D 的 `commands()` 是唯一事实来源，帮助里的 id / 标题 / 别名 / 分组 /
 *    可用性都从 `registry.list()` 的条目读出；
 *  - 搜索复用补全的匹配等级（精确 → 前缀 → 包含，别名优先、同级稳定），
 *    不另写一套“帮助排序”；
 *  - 键位说明是一份常量表，2D/3D 只在自己的差异文案里追加领域说明。
 *
 * 仍然是纯文本、无 DOM：宿主/插件决定把结果写进历史流、侧栏还是对话框。
 */

import { completionScore } from './completion.ts'
import { DEFAULT_DISABLED_REASON } from './registry.ts'
import type { CommandListEntry } from './registry.ts'

/** 一条键位说明；`keys` 是按键写法，`action` 是可读动作。 */
export interface CommandKeymapEntry {
  readonly keys: string
  readonly action: string
}

/**
 * 2D/3D 共用的键位表。
 *
 * 顺序即展示顺序：提交 → 退出 → 补全 → 历史 → 清屏 → 帮助 → 空输入重复。
 * `空输入 Space/Enter` 在两个专业里语义一致（AutoCAD/Rhino 习惯），因此放进
 * 公共表；Backspace 会话回退、坐标/选项族属于领域差异，由 provider 追加。
 */
export const COMMAND_KEYMAP: readonly CommandKeymapEntry[] = Object.freeze([
  Object.freeze({ keys: 'Enter', action: '执行' }),
  Object.freeze({ keys: 'Esc', action: '取消' }),
  Object.freeze({ keys: 'Tab', action: '补全' }),
  Object.freeze({ keys: '↑/↓', action: '历史' }),
  Object.freeze({ keys: 'Ctrl/⌘+L', action: '清屏' }),
  Object.freeze({ keys: '?', action: '帮助' }),
  Object.freeze({ keys: '空输入 Space/Enter', action: '重复上一命令' }),
])

export interface CommandKeymapOptions {
  /** 条目分隔符；缺省 ` · `。 */
  readonly separator?: string
}

/** 把公共键位表渲染成一行；2D 说明行、3D 默认提示、`?` 帮助页脚共用。 */
export function formatCommandKeymap(options: CommandKeymapOptions = {}): string {
  const separator =
    typeof options.separator === 'string' && options.separator !== ''
      ? options.separator
      : ' · '
  return COMMAND_KEYMAP.map((entry) => `${entry.keys} ${entry.action}`).join(separator)
}

export interface CommandHelpFormatOptions {
  /** 首行标题；缺省 `命令（共 N 条，输入别名后回车）：`。 */
  readonly title?: string
  /** 是否按分组分段；缺省 `true`（没有分组信息时自然只有一段）。 */
  readonly groups?: boolean
  /** 末尾附加行（如键位说明）；空串/null 不追加。 */
  readonly footer?: string | null
}

function normaliseText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normaliseEntries(entries: readonly CommandListEntry[] | null | undefined): CommandListEntry[] {
  return Array.isArray(entries) ? entries.slice() : []
}

/**
 * 按查询词过滤条目，顺序与补全一致。
 *
 * 空查询返回全部（保持注册表的稳定顺序）；含空白时也只做整体包含匹配，
 * 因为帮助不是参数解析器，`?cplane top` 交给领域 provider 解释。
 */
export function searchCommandEntries(
  entries: readonly CommandListEntry[] | null | undefined,
  query: string,
): readonly CommandListEntry[] {
  const catalog = normaliseEntries(entries)
  const needle = normaliseText(query).toLowerCase()
  if (needle === '') return catalog
  const rows = catalog
    .map((entry, position) => ({
      entry,
      position,
      score: completionScore(entry, needle),
    }))
    .filter((row) => Number.isFinite(row.score))
  rows.sort((left, right) => {
    if (left.score !== right.score) return left.score - right.score
    if (left.position !== right.position) return left.position - right.position
    return left.entry.id < right.entry.id ? -1 : left.entry.id > right.entry.id ? 1 : 0
  })
  return rows.map((row) => row.entry)
}

/** 按完整 id 或别名精确查找（大小写不敏感、自动 trim）。 */
export function resolveCommandEntry(
  entries: readonly CommandListEntry[] | null | undefined,
  token: string,
): CommandListEntry | null {
  const catalog = normaliseEntries(entries)
  const needle = normaliseText(token).toLowerCase()
  if (needle === '') return null
  for (const entry of catalog) {
    if (entry.id.toLowerCase() === needle) return entry
  }
  for (const entry of catalog) {
    if (entry.aliases.some((alias) => alias.toLowerCase() === needle)) return entry
  }
  return null
}

/** 单条命令的详情行：标题 + id + 别名 + 不可用原因。 */
export function formatCommandDetail(entry: CommandListEntry): string {
  const aliasText =
    entry.aliases.length > 0 ? `；别名：${entry.aliases.join(' / ')}` : ''
  const availability =
    entry.available === false
      ? `；不可用：${entry.disabledReason ?? DEFAULT_DISABLED_REASON}`
      : ''
  return `${entry.title}（${entry.id}）${aliasText}${availability}`
}

interface HelpSection {
  readonly label: string
  readonly entries: CommandListEntry[]
}

function sectionsOf(entries: readonly CommandListEntry[]): HelpSection[] {
  const sections = new Map<string, { label: string; entries: CommandListEntry[] }>()
  for (const entry of entries) {
    const key = entry.group ?? ''
    const groupLabel = normaliseText(entry.groupLabel)
    const label =
      groupLabel !== '' ? groupLabel : key !== '' ? key : '其他'
    const section = sections.get(key) ?? { label, entries: [] }
    section.entries.push(entry)
    sections.set(key, section)
  }
  return [...sections.values()]
}

function helpLine(entry: CommandListEntry, labelWidth: number): string {
  const label = entry.aliases.length > 0 ? entry.aliases.join(' / ') : entry.id
  const title = normaliseText(entry.title) === '' ? entry.id : entry.title
  const idColumn = label === entry.id ? '' : `  ${entry.id}`
  const availability =
    entry.available === false
      ? `  （不可用：${entry.disabledReason ?? DEFAULT_DISABLED_REASON}）`
      : ''
  return `${label.padEnd(labelWidth)}  ${title}${idColumn}${availability}`
}

function sectionBody(entries: readonly CommandListEntry[]): string[] {
  const labels = entries.map((entry) =>
    entry.aliases.length > 0 ? entry.aliases.join(' / ') : entry.id,
  )
  const labelWidth = Math.max(0, ...labels.map((label) => label.length))
  return entries.map((entry) => helpLine(entry, labelWidth))
}

/**
 * 把条目渲染成可搜索列表：
 *
 * ```text
 * 命令（共 3 条，输入别名后回车）：
 * [建模命令]
 * l / line  直线  cad3d.draw.line
 * ```
 *
 * 分组标题取条目上的 `groupLabel`（provider 用 `meta.groupLabel` 声明）或分组 id；
 * 没有分组信息的条目归到「其他」，不伪造分组。空列表返回「没有匹配的命令。」
 * 与旧 3D 命令栏一致。
 */
export function formatCommandHelp(
  entries: readonly CommandListEntry[] | null | undefined,
  options: CommandHelpFormatOptions = {},
): string {
  const catalog = normaliseEntries(entries)
  if (catalog.length === 0) return '没有匹配的命令。'
  const title = normaliseText(options.title)
  const header =
    title !== '' ? title : `命令（共 ${catalog.length} 条，输入别名后回车）：`
  const lines = [header]
  const sections = options.groups === false ? [{ label: '', entries: catalog }] : sectionsOf(catalog)
  for (const section of sections) {
    if (section.label !== '') lines.push(`[${section.label}]`)
    lines.push(...sectionBody(section.entries))
  }
  const footer = normaliseText(options.footer)
  if (footer !== '') lines.push('', footer)
  return lines.join('\n')
}
