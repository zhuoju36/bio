/**
 * 界面语言的持久化与设置分区（平台外壳的一部分）。
 *
 * ## 为什么持久化放在外壳，而不是 bio-i18n
 *
 * `bio-i18n` 只保存**当前进程内**的语言，它不碰浏览器存储——这样它在 Node、
 * CLI、测试里都能用。持久化是"界面设置"的事，跟随外壳的布局设置一起放在
 * `localStorage`（同一个浏览器、同一个源）里；未来的桌面宿主若要换成
 * 配置文件，只需要传一个实现了 `LocaleStore` 的替身进来。
 *
 * ## 为什么非法值回退而不是报错
 *
 * 持久化值可能来自旧版本、手改的开发者工具、或另一个应用的同名 key。
 * 启动时因为一个拼错的 locale 让整个界面起不来，是最糟的降级路径；
 * 用 `isLocale` 白名单清洗后退回中文，并把"读到的值不合法"留给下一次写入
 * 覆盖掉。`setLocale` 本身仍然对非法值抛错（那是编程错误，不是数据错误）。
 *
 * ## 为什么设置项用 getter 取标题
 *
 * 设置分区的 `title` / `description` 是注册时给的字符串，但它们是**界面
 * 文案**：切到英文后，设置抽屉里的这一项也应变成英文。用 getter 每次读取
 * 时经 `t()` 求值，外壳重画设置导航时自然拿到新语言；不用为了这一个分区
 * 改 `SettingsSection` 的公共契约（那会让所有插件都多一种写法）。
 */

import { DEFAULT_LOCALE, getLocale, isLocale, setLocale, t } from '@zhuoju36/bio-i18n'
import type { Locale } from '@zhuoju36/bio-i18n'
import type { SettingsSection } from './types.ts'
import './messages.ts'

export { t } from '@zhuoju36/bio-i18n'

/** `localStorage` 里保存界面语言的 key。 */
export const LOCALE_STORAGE_KEY = 'bio-ui.locale.v1'

/**
 * 语言持久化的最小接口。
 *
 * 只声明用到的方法：浏览器里是 `localStorage`，测试里是 `Map` 包装。
 * 不直接依赖 `Storage` 类型，Node 里也能编译与运行。
 */
export interface LocaleStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * 解析持久化目标。
 *
 * 浏览器隐私模式 / 被策略禁用时，**访问 `globalThis.localStorage` 本身**
 * 就可能抛错（不是调用 getItem 时才抛），所以连取属性都要包起来。
 */
function resolveLocaleStore(store?: LocaleStore): LocaleStore | undefined {
  if (store !== undefined) return store
  try {
    return globalThis.localStorage as LocaleStore | undefined
  } catch {
    return undefined
  }
}

/**
 * 读持久化语言；没有、读不到、或值不在白名单内时返回 {@link DEFAULT_LOCALE}。
 *
 * 不抛异常：启动路径上的存储异常只应降级，不应阻止界面起来。
 */
export function readStoredLocale(store?: LocaleStore): Locale {
  const target = resolveLocaleStore(store)
  if (target === undefined) return DEFAULT_LOCALE
  try {
    const raw = target.getItem(LOCALE_STORAGE_KEY)
    return isLocale(raw) ? raw : DEFAULT_LOCALE
  } catch {
    return DEFAULT_LOCALE
  }
}

/** 写持久化语言。非法值直接抛（调用方传的是 `Locale`，坏值只可能来自 JS）。 */
export function writeStoredLocale(locale: Locale, store?: LocaleStore): void {
  if (!isLocale(locale)) {
    throw new TypeError(t('bio-ui.i18n.1', { p0: String(String(locale)) }))
  }
  const target = resolveLocaleStore(store)
  if (target === undefined) return
  try {
    target.setItem(LOCALE_STORAGE_KEY, locale)
  } catch {
    // 存储满 / 被禁用：本次切换仍然生效，只是下次启动回到默认语言。
    // 用 console 留痕而不是弹提示：用户对"设置记不住"无能为力，打断更糟。
    console.warn(t('bio-ui.i18n.2'))
  }
}

/**
 * 启动时应用持久化语言，返回最终生效的 locale。
 *
 * 外壳在 `createShell` 里调用一次；宿主也可以先调它、再按 URL 覆盖
 * （例如 `?lang=en-US` 的调试入口）。
 */
export function applyStoredLocale(store?: LocaleStore): Locale {
  const locale = readStoredLocale(store)
  setLocale(locale)
  return locale
}

/** 切换语言并持久化（设置下拉的唯一入口）。 */
export function changeLocale(locale: Locale, store?: LocaleStore): void {
  writeStoredLocale(locale, store)
  setLocale(locale)
}

/**
 * 「界面语言」设置分区。
 *
 * 语言名按各自语言显示（`中文（zh-CN）` / `English（en-US）`）——把"中文"
 * 在英文界面里翻成 "Chinese" 会让不懂英文的用户找不到自己的语言，反之亦然。
 */
export function createLanguageSettingsSection(store?: LocaleStore): SettingsSection {
  return {
    id: 'bio.locale',
    get title() {
      return t('settings.language')
    },
    get description() {
      return t('settings.language.description')
    },
    order: 10,
    group: 'interface',
    icon: '⌘',
    render(container) {
      const doc = container.ownerDocument
      const label = doc.createElement('label')
      label.className = 'bio-settings-field'
      const caption = doc.createElement('span')
      caption.className = 'bio-settings-label'
      caption.textContent = t('settings.language')
      const select = doc.createElement('select')
      select.className = 'bio-settings-select'
      select.id = 'bio-settings-locale'
      // 稳定 id/name：Playwright 复核与将来的无障碍标签都靠它定位，
      // 不依赖 "第几个 select"。
      select.name = 'locale'
      for (const [value, text] of [
        ['zh-CN', '中文（zh-CN）'],
        ['en-US', 'English（en-US）'],
      ] as const) {
        const option = doc.createElement('option')
        option.value = value
        option.textContent = text
        select.append(option)
      }
      select.value = getLocale()
      select.addEventListener('change', () => {
        const next = select.value
        // 下拉值来自我们自己写死的 option，理论上一定合法；仍然用白名单
        // 兜住"开发者工具改了 value、或浏览器自动填充了脏值"。
        if (!isLocale(next)) return
        changeLocale(next, store)
      })
      label.append(caption, select)
      const hint = doc.createElement('p')
      hint.className = 'bio-muted'
      hint.textContent = t('settings.language.hint')
      container.append(label, hint)
      return () => {}
    },
  }
}
