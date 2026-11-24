/**
 * 语言清单与词条类型。
 *
 * 为什么 locale 是**白名单常量**而不是 `string`：locale 会从持久化设置、
 * URL、系统语言三条路进来，任何一处拼错（`en` / `en_US` / `EN-us`）都会
 * 让界面退化成"只剩 key"。把清单收成一个元组，`Locale` 就从它派生，
 * 类型检查与运行时校验用的是同一份事实，不会漂移。
 *
 * 本文件不依赖 catalog 注册表：`format.ts` / `messages.ts` 只需要类型，
 * 不该为了一个类型把有状态模块拉进依赖图。
 */

/** 支持的语言。顺序即回退顺序的候选优先级（当前只有中文、英文两种）。 */
export const ACCEPTED_LOCALES = ['zh-CN', 'en-US'] as const

export type Locale = (typeof ACCEPTED_LOCALES)[number]

/**
 * 词条值：普通字符串，或带 `{name}` / `{count}` 占位符的字符串。
 *
 * 用 type alias 而不是 `interface`：它就是个字符串，将来如果允许
 * 返回 vnode（富文本词条）也只是改这一处。
 */
export type Message = string

/** 一个命名空间在**某一种**语言下的词条快照。 */
export interface Catalog {
  readonly locale: Locale
  readonly messages: Readonly<Record<string, Message>>
}

/**
 * 初始语言。
 *
 * 当前产品主要面向国内结构工程师，默认中文；
 * 选择本身可被 `setLocale` 覆盖，并从宿主设置里恢复。
 */
export const DEFAULT_LOCALE: Locale = 'zh-CN'

/**
 * 回退语言：请求的语言缺词条时用它。
 *
 * 与 {@link DEFAULT_LOCALE} 当前取值相同但**语义不同**：默认值是"启动时
 * 用哪种语言"，回退值是"某个 key 只翻译了一部分时拿哪份兜底"。英文先机翻，
 * 机翻覆盖不全时宁可显示中文原文，也不要显示 key。
 */
export const FALLBACK_LOCALE: Locale = 'zh-CN'

/** 运行时判断一个值是否是支持的 locale（供宿主清洗持久化值）。 */
export function isLocale(value: unknown): value is Locale {
  return (ACCEPTED_LOCALES as readonly unknown[]).includes(value)
}
