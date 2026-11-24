/**
 * catalog 注册表 + 当前语言状态 + 缺失词条记录。
 *
 * ## 命名空间怎么参与查找
 *
 * `registerCatalog(namespace, ...)` 的命名空间只负责**归属与合并**：
 * 词条 key 在查找时是全局扁平的，`translate(locale, key)` 不拼前缀。
 * 同一命名空间重复注册 = 合并 + 同 key 覆盖（插件热重载、分批注册都靠它）。
 *
 * 不同命名空间出现**同一个 key** 时，**先注册的命名空间优先**：
 * 内置的 `platform` 在模块加载时最先注册，所以平台外壳词条不会被后来
 * 加载的插件意外盖掉（插件写错 key 的后果应该是"插件文案不显示"，
 * 而不是"保存按钮变成插件的某个词"）。这条顺序是确定的，不依赖插件加载
 * 完成顺序——并行开发时两个插件先后加载不该让界面文案抖动。
 *
 * ## 命中 / 回退 / 缺失
 *
 * 1. 在请求的 locale 里找；
 * 2. 找不到 → 在 {@link FALLBACK_LOCALE} 里找；
 * 3. 都没有 → 返回 key 本身，并记一条 `kind: 'message'` 的 missing。
 *
 * 回退命中**不记 missing**：机翻未覆盖时显示中文是设计好的降级路径，
 * 真正丢失（返回 key）才是缺陷。缺参数记 `kind: 'param'`，见 `format.ts`。
 *
 * `translate` 是渲染路径，**任何输入都不抛**（未知 locale 退回 fallback）；
 * `setLocale` 是显式的状态变更，拼错的 locale 立刻抛 TypeError——否则界面会
 * 静默停在旧语言上，用户以为"切换没反应"。
 */

import { formatMessage } from './format.ts'
import { PLATFORM_MESSAGES } from './messages.ts'
import { ACCEPTED_LOCALES, DEFAULT_LOCALE, FALLBACK_LOCALE, isLocale } from './types.ts'
import type { Locale, Message } from './types.ts'

/** 内置词条的命名空间。平台外壳文案永远先于插件注册。 */
export const BUILTIN_NAMESPACE = 'platform'

/** 参数表：占位符名 → 字符串或数字。 */
export type MessageParams = Readonly<Record<string, string | number>>

/**
 * 一条缺失记录。
 *
 * 用可区分联合而不是 `{ locale; key; param? }`：测试与覆盖率脚本需要能
 * 分清"词条完全没有"和"词条在、只是调用方漏了参数"——两者的修法完全不同
 * （补翻译 vs 改调用点）。
 */
export type MissingMessage =
  | { readonly kind: 'message'; readonly locale: Locale; readonly key: string }
  | { readonly kind: 'param'; readonly locale: Locale; readonly key: string; readonly param: string }

/** 一个命名空间下的词条：locale → key → 词条。 */
type NamespaceCatalog = Map<Locale, Map<string, Message>>

/** 按注册顺序保存命名空间；查找顺序即插入顺序（先注册者优先）。 */
const registries = new Map<string, NamespaceCatalog>()

const missing: MissingMessage[] = []
/** 去重签名：`t()` 一次渲染可能被调用上千次，缺失记录不该按调用次数膨胀。 */
const missingSignatures = new Set<string>()

let currentLocale: Locale = DEFAULT_LOCALE
const localeListeners = new Set<(locale: Locale) => void>()

/**
 * 注册或合并一个命名空间的词条。
 *
 * @param namespace 命名空间（如 `platform` / `struct` / `bio-cad`）。空串是误用，直接抛。
 * @param messages 每种语言的词条子集。未提供的 locale 不注册（不影响其它 locale）。
 */
export function registerCatalog(
  namespace: string,
  messages: Partial<Record<Locale, Readonly<Record<string, Message>>>>,
): void {
  if (typeof namespace !== 'string' || namespace.trim() === '') {
    throw new TypeError('registerCatalog：namespace 不能为空（空串会让合并与查找无从定位）')
  }

  let entry = registries.get(namespace)
  if (entry === undefined) {
    entry = new Map<Locale, Map<string, Message>>()
    registries.set(namespace, entry)
  }

  for (const [rawLocale, dictionary] of Object.entries(messages)) {
    if (!isLocale(rawLocale)) {
      // 拼错 locale（`en` / `en_US`）若不报错，这批词条会永远查不到，
      // 表现成"英文界面全是中文/全是 key"，比启动即失败难查得多。
      throw new TypeError(
        `registerCatalog：不支持的 locale「${rawLocale}」；可选：${ACCEPTED_LOCALES.join(' / ')}`,
      )
    }
    if (dictionary === undefined) continue

    let dictionaryByLocale = entry.get(rawLocale)
    if (dictionaryByLocale === undefined) {
      dictionaryByLocale = new Map<string, Message>()
      entry.set(rawLocale, dictionaryByLocale)
    }
    for (const [key, message] of Object.entries(dictionary)) {
      if (typeof message !== 'string') {
        throw new TypeError(`registerCatalog：${rawLocale}「${key}」的词条必须是字符串`)
      }
      dictionaryByLocale.set(key, message)
    }
  }
}

/** 在某个 locale 里查找 key（跨所有命名空间，先注册者优先）。 */
function lookup(locale: Locale, key: string): Message | undefined {
  for (const entry of registries.values()) {
    const message = entry.get(locale)?.get(key)
    if (message !== undefined) return message
  }
  return undefined
}

function recordMissing(next: MissingMessage): void {
  const signature =
    next.kind === 'message'
      ? `message|${next.locale}|${next.key}`
      : `param|${next.locale}|${next.key}|${next.param}`
  if (missingSignatures.has(signature)) return
  missingSignatures.add(signature)
  missing.push(next)
}

/**
 * 取词条：请求 locale → 回退 locale → key 本身。
 *
 * 不抛异常：未知 locale（JS 调用方绕过类型）按回退语言处理。
 * 返回 key 本身时记一条 missing；占位符缺参数时记一条 missing-param。
 */
export function translate(locale: Locale, key: string, params?: MessageParams): string {
  const requested = isLocale(locale) ? locale : FALLBACK_LOCALE
  const message = lookup(requested, key) ?? lookup(FALLBACK_LOCALE, key)

  if (message === undefined) {
    recordMissing({ kind: 'message', locale: requested, key })
    return key
  }

  return formatMessage(message, params, (param) => {
    recordMissing({ kind: 'param', locale: requested, key, param })
  })
}

/** 便捷入口：用当前 locale 翻译。 */
export function t(key: string, params?: MessageParams): string {
  return translate(currentLocale, key, params)
}

/** 当前语言（默认 zh-CN）。 */
export function getLocale(): Locale {
  return currentLocale
}

/**
 * 切换当前语言，并通知订阅者。
 *
 * 非白名单 locale 抛 TypeError（见文件头）；与当前语言相同时**不通知**
 * （避免无意义的整树重渲染）。
 */
export function setLocale(locale: Locale): void {
  if (!isLocale(locale)) {
    throw new TypeError(`setLocale：不支持的 locale「${String(locale)}」；可选：${ACCEPTED_LOCALES.join(' / ')}`)
  }
  if (locale === currentLocale) return
  currentLocale = locale

  // 先复制：订阅者在回调里退订/新订阅不该影响本次通知的名单。
  for (const listener of [...localeListeners]) {
    try {
      listener(locale)
    } catch (error) {
      // 一个订阅者抛错不能阻断其余订阅者，否则"部分界面英文、部分中文"。
      // 不静默：把错误原样打到控制台，便于定位是哪个订阅方。
      console.error('[bio-i18n] locale 订阅者抛错（已继续通知其余订阅者）', error)
    }
  }
}

/** 订阅语言变化，返回退订函数。 */
export function subscribeLocale(listener: (locale: Locale) => void): () => void {
  localeListeners.add(listener)
  return () => {
    localeListeners.delete(listener)
  }
}

/** 缺失词条记录（按首次出现顺序、已去重）。 */
export function missingMessages(): readonly MissingMessage[] {
  return missing.slice()
}

/**
 * 回到**模块初始状态**：清空插件注册的 catalog、缺失记录、订阅者，
 * 语言重置为默认，并重新装载内置平台词条。
 *
 * 为什么保留内置词条：初始状态里本来就包含 `platform`（模块加载时注册），
 * 测试要断言的是"自定义注册被清掉"，而不是"连平台词条都没了"。
 * 清空订阅者同样是为了测试隔离：上一个用例的监听器不该被下一个用例触发。
 */
export function resetI18n(): void {
  registries.clear()
  missing.length = 0
  missingSignatures.clear()
  localeListeners.clear()
  currentLocale = DEFAULT_LOCALE
  registerCatalog(BUILTIN_NAMESPACE, PLATFORM_MESSAGES)
}

// 模块加载即装好内置词条；`platform` 因此永远是注册顺序里的第一个。
registerCatalog(BUILTIN_NAMESPACE, PLATFORM_MESSAGES)
