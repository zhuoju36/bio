/**
 * 主题服务（T1）：深色 / 浅色 / 跟随系统。
 *
 * ## 职责边界
 *
 * 服务只做四件事：解析偏好、把**已解析**的主题写到 `data-theme`、监听
 * `prefers-color-scheme`、持久化偏好。配色本身仍由 `tokens.ts` 的
 * `THEME_COLORS` 出、`themeCss()` 生成——服务不碰任何色值。
 *
 * ## 为什么 `data-theme` 要写到 `<html>` 和外壳根节点
 *
 *  - `<html>`：挂在 `<body>` 上的浮层（功能区下拉菜单、toast）不是外壳根
 *    的后代，只能从 `:root` 继承变量；`color-scheme` 也要落在根上，
 *    原生控件弹层才会跟着变；
 *  - 外壳根节点：宿主可能把外壳挂在一个子树里（`SHELL_STYLES` 的
 *    `.bio-root[data-theme="light"]` 覆盖深色兜底）。
 *
 * ## “无首屏闪烁”分两段
 *
 *  1. **CSS 之前**：演示页 `index.html` 的 `<head>` 里有一段同步脚本，先读
 *     `localStorage`（或 `prefers-color-scheme`）写 `data-theme`，再用
 *     `Canvas` 系统色画页面底；这段不依赖本模块，不会等模块加载；
 *  2. **外壳创建时**：`createThemeService()` 在 `createShell()` 的第一行
 *     构造，早于任何面板/样式注入，重复应用同一个已存偏好是幂等的。
 *
 * 如果宿主没有做第 1 段，第 2 段仍能保证“外壳画出来就是对的颜色”，只是
 * 模块加载前的一瞬可能是浏览器默认底色（深色偏好下通常也就是 `<body>`
 * 的白底）——演示页已经处理，服务本身不假设宿主一定有内联脚本。
 */

import type { SettingsSection } from './types.ts'
import { t } from './i18n.ts'
import type { ResolvedTheme } from './tokens.ts'

/** 持久化 key：与 `bio-ui.layout.v1` / `bio-ui.locale.v1` 同一命名空间。 */
export const THEME_STORAGE_KEY = 'bio-ui.theme.v1'

/** 主题偏好的白名单；`system` 在运行时解析成 dark/light。 */
export const THEME_PREFERENCES = ['dark', 'light', 'system'] as const

/** 用户选择的主题偏好。 */
export type ThemePreference = (typeof THEME_PREFERENCES)[number]

/** 判断任意值是否是合法主题偏好（持久化数据清洗 / 下拉回填用）。 */
export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === 'string' && (THEME_PREFERENCES as readonly string[]).includes(value)
}

/**
 * 主题持久化的最小接口。
 *
 * 只声明用到的方法：浏览器里是 `localStorage`，测试里是 `Map` 包装。
 * 不直接依赖 `Storage` 类型，Node 里也能编译与运行。
 */
export interface ThemeStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** 浏览器隐私模式 / 策略禁用时，访问 `localStorage` 本身也可能抛错。 */
function resolveThemeStore(store?: ThemeStore): ThemeStore | undefined {
  if (store !== undefined) return store
  try {
    return globalThis.localStorage as ThemeStore | undefined
  } catch {
    return undefined
  }
}

/**
 * 读持久化偏好；缺失 / 非法 / 读失败一律回退 `system`。
 *
 * P312 用户要求「主题默认跟随系统」：新用户第一次打开时按
 * `prefers-color-scheme` 解析，而不是写死深色；显式选过的偏好仍原样生效。
 */
export function readStoredTheme(
  store?: ThemeStore,
  storageKey = THEME_STORAGE_KEY,
): ThemePreference {
  const target = resolveThemeStore(store)
  if (target === undefined) return 'system'
  try {
    const raw = target.getItem(storageKey)
    return isThemePreference(raw) ? raw : 'system'
  } catch {
    return 'system'
  }
}

/** 写持久化偏好。非法值直接抛（调用方传的是 `ThemePreference`）。 */
export function writeStoredTheme(
  preference: ThemePreference,
  store?: ThemeStore,
  storageKey = THEME_STORAGE_KEY,
): void {
  if (!isThemePreference(preference)) {
    throw new TypeError(t('bio-ui.theme.1', { p0: String(String(preference)) }))
  }
  const target = resolveThemeStore(store)
  if (target === undefined) return
  try {
    target.setItem(storageKey, preference)
  } catch {
    // 存储满 / 被禁用：本次切换仍然生效，只是下次启动回到默认主题。
    console.warn(t('bio-ui.theme.2'))
  }
}

/**
 * 把偏好解析成实际主题。
 *
 * `system` 取 `prefersDark`；其余原样返回。纯函数，方便单测与服务复用。
 */
export function resolveTheme(
  preference: ThemePreference,
  prefersDark: boolean,
): ResolvedTheme {
  if (preference === 'system') return prefersDark ? 'dark' : 'light'
  return preference
}

/** 把已解析主题写到文档根与可选外壳根节点上；返回实际写入的主题。 */
export function applyThemeToDocument(
  resolved: ResolvedTheme,
  doc?: Document,
  root?: HTMLElement,
): ResolvedTheme {
  if (doc !== undefined) {
    const documentElement = (doc as Partial<Document>).documentElement
    if (documentElement !== undefined && documentElement !== null) {
      documentElement.dataset['theme'] = resolved
    }
  }
  if (root !== undefined) {
    root.dataset['theme'] = resolved
  }
  return resolved
}

/** 主题状态快照。 */
export interface ThemeState {
  readonly preference: ThemePreference
  readonly resolved: ResolvedTheme
}

/** 主题变化的订阅者。 */
export type ThemeListener = (state: ThemeState) => void

/** {@link createThemeService} 的选项。 */
export interface ThemeServiceOptions {
  /** 持久化替身；缺省用 `localStorage`。 */
  readonly store?: ThemeStore
  /** 文档；缺省不写 `documentElement`（Node / 纯逻辑测试）。 */
  readonly doc?: Document
  /** 外壳根节点：额外写一份 `data-theme`，让子树覆盖不依赖 `<html>`。 */
  readonly root?: HTMLElement
  /** 媒体查询替身（测试用）；缺省从 `doc.defaultView` 或全局取。 */
  readonly media?: MediaQueryList | null
  /** 持久化 key 覆盖。 */
  readonly storageKey?: string
  /** 初始偏好覆盖（优先于持久化值；URL 调试入口用）。 */
  readonly initialPreference?: ThemePreference
}

/** 主题服务：读状态、切换、订阅、销毁。 */
export interface ThemeService {
  /** 当前用户偏好（可能是 `system`）。 */
  readonly preference: ThemePreference
  /** 当前实际生效的主题（`dark` / `light`）。 */
  readonly resolved: ResolvedTheme
  /** 系统是否偏好深色（`system` 的解析依据，也供 UI 展示）。 */
  readonly prefersDark: boolean
  /** 切换偏好并持久化；非法值抛 `TypeError`。 */
  set(preference: ThemePreference): void
  /** 按 `dark → light → system → dark` 循环（命令入口用）。 */
  cycle(): void
  /** 订阅变化；返回注销函数。 */
  subscribe(listener: ThemeListener): () => void
  /** 移除媒体监听、清空订阅者；重复调用安全。 */
  dispose(): void
}

/** 能提供 `matchMedia` 的最小窗口形状（避免依赖完整 Window 类型）。 */
interface MediaSource {
  matchMedia?: (query: string) => MediaQueryList
}

/** 取媒体查询对象：优先显式注入，其次 `doc.defaultView`，最后全局。 */
function resolveMedia(
  options: ThemeServiceOptions,
): MediaQueryList | null {
  if (options.media !== undefined) return options.media
  const win = (options.doc?.defaultView ?? globalThis) as MediaSource
  if (typeof win.matchMedia !== 'function') return null
  try {
    return win.matchMedia('(prefers-color-scheme: dark)')
  } catch {
    return null
  }
}

/**
 * 创建主题服务并立即应用一次（幂等）。
 *
 * 服务不自己插入 `<style>`：样式由 `createShell` 的 `injectStylesOnce` 注入，
 * 独立使用服务时调用方应保证 `themeCss()` 已经进页面。
 */
export function createThemeService(options: ThemeServiceOptions = {}): ThemeService {
  const storageKey = options.storageKey ?? THEME_STORAGE_KEY
  const store = resolveThemeStore(options.store)
  const media = resolveMedia(options)
  let preference: ThemePreference =
    options.initialPreference ?? readStoredTheme(store, storageKey)
  let prefersDark = media?.matches ?? true
  let resolved = resolveTheme(preference, prefersDark)
  const listeners = new Set<ThemeListener>()
  let disposed = false

  const apply = (): void => {
    resolved = applyThemeToDocument(resolved, options.doc, options.root)
  }

  const notify = (): void => {
    if (listeners.size === 0) return
    const state: ThemeState = { preference, resolved }
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch (error) {
        console.error(t('bio-ui.theme.3'), error)
      }
    }
  }

  /** 媒体变化：只有 `system` 才改变实际主题，但始终刷新 `prefersDark`。 */
  const onMediaChange = (event: MediaQueryListEvent): void => {
    if (disposed) return
    prefersDark = event.matches
    if (preference !== 'system') return
    const next = resolveTheme(preference, prefersDark)
    if (next === resolved) return
    resolved = next
    apply()
    notify()
  }

  const detachMedia = (): void => {
    if (media === null) return
    if (typeof media.removeEventListener === 'function') {
      media.removeEventListener('change', onMediaChange)
    } else {
      // Safari < 14 / 旧 Chromium 只有 addListener。
      media.removeListener?.(onMediaChange)
    }
  }

  // 监听**始终**挂上：用户可能稍后才切到 `system`，那时必须已经在听系统变化。
  // 非 `system` 时 `onMediaChange` 只刷新 `prefersDark`，不改界面。
  if (media !== null) {
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onMediaChange)
    } else {
      media.addListener?.(onMediaChange)
    }
  }

  apply()

  const setPreference = (next: ThemePreference): void => {
    if (!isThemePreference(next)) {
      throw new TypeError(t('bio-ui.theme.1', { p0: String(String(next)) }))
    }
    if (next === preference) {
      // 同一偏好重复设置不写存储、不通知：设置页失焦/重渲染不应制造噪音。
      return
    }
    preference = next
    if (preference === 'system') prefersDark = media?.matches ?? prefersDark
    resolved = resolveTheme(preference, prefersDark)
    writeStoredTheme(preference, store, storageKey)
    apply()
    notify()
  }

  return {
    get preference() {
      return preference
    },
    get resolved() {
      return resolved
    },
    get prefersDark() {
      return prefersDark
    },
    set: setPreference,
    cycle() {
      const index = THEME_PREFERENCES.indexOf(preference)
      const next = THEME_PREFERENCES[(index + 1) % THEME_PREFERENCES.length] ?? 'dark'
      setPreference(next)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      detachMedia()
      listeners.clear()
    },
  }
}

/**
 * 「主题」设置分区（平台级，所有宿主都应该有）。
 *
 * 用下拉而不是三个单选：与「界面语言」同一个控件语言，设置页里两行并排时
 * 视觉重量一致；选项文字在渲染时求值，切语言后由外壳重画设置页。
 */
export function createThemeSettingsSection(service: ThemeService): SettingsSection {
  return {
    id: 'bio.theme',
    get title() {
      return t('settings.theme')
    },
    get description() {
      return t('settings.theme.description')
    },
    order: 20,
    group: 'interface',
    icon: '◐',
    render(container, context) {
      const { Field, Select } = context.ui
      const select = Select({
        id: 'bio-settings-theme',
        name: 'theme',
        ariaLabel: t('settings.theme'),
        options: [
          { value: 'dark', label: t('settings.theme.dark') },
          { value: 'light', label: t('settings.theme.light') },
          { value: 'system', label: t('settings.theme.system') },
        ],
        value: service.preference,
        onChange: (next) => {
          if (isThemePreference(next)) service.set(next)
        },
      })
      const field = Field({
        label: t('settings.theme'),
        hint: t('settings.theme.hint'),
        control: select.element,
      })
      container.append(field.element)
      // 命令入口/系统媒体可能在设置页打开时改主题：订阅一次，回填下拉值。
      const unsubscribe = service.subscribe((state) => {
        select.update({ value: state.preference })
      })
      return () => {
        unsubscribe()
        select.destroy()
        field.destroy()
      }
    },
  }
}
