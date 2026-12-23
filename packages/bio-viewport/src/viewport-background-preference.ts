/**
 * 三维视口背景偏好：**用户级**持久化 + 同标签页/跨标签页变更通道。
 *
 * 设计口径（与 `bio-ui` 的主题服务一致）：
 *  - 存储值就是 `'default'` 或小写 `#rrggbb`，不写项目文档、不改格式版本；
 *  - 非法值 / 存储不可用 / 读取抛错一律回退 `'default'`，视口永远能画；
 *  - `write` 是唯一写入入口：写存储 + 通知本地订阅者 + 在 `window` 上派发
 *    {@link VIEWPORT_BACKGROUND_EVENT}（detail 为 `{ preference }`），
 *    同时监听 `storage` 事件把**其它标签页**的改动同步过来；
 *  - 本模块只读写这个 key，不认识任何具体插件/视图；`no window`（Node、
 *    SSR、测试）环境下订阅仍能收到首次回调和本地写入通知，不会抛异常。
 *
 * 为什么把 tone 计算也放在这里：`viewportBackgroundTone` 只依赖背景色亮度，
 * 是纯函数，UI 与视口应用层可以共用同一判定，避免"浅色"阈值写两份。
 */

/** 用户级偏好 key（与 `bio-ui.theme.v1` 同一命名空间）。 */
export const VIEWPORT_BACKGROUND_STORAGE_KEY = 'bio-ui.viewport-background.v1'

/** 偏好变化时在 window 上派发的事件名；detail 为 `{ preference }`。 */
export const VIEWPORT_BACKGROUND_EVENT = 'bio:viewport-background-change'

/**
 * 视口根节点上标识当前 tone 的属性名。
 *
 * `bio-ui` 的 `themeCss()` 用 `[data-viewport-background-tone="light"]`
 * 覆盖视口浮层 token；默认（深色）保持原值。
 */
export const VIEWPORT_BACKGROUND_TONE_ATTRIBUTE = 'data-viewport-background-tone'

/**
 * 视口背景偏好：
 *  - `default`：保留各视图原有默认背景；
 *  - `#rrggbb`：全局纯色覆盖。
 *
 * 第一版刻意不做"跟随界面主题"：背景是**画布**属性，和页面主题是两个维度。
 */
export type ViewportBackgroundPreference = 'default' | `#${string}`

/** 视口浮层基调：由**画布背景**亮度决定，与页面主题无关。 */
export type ViewportBackgroundTone = 'light' | 'dark'

/** 支持读取的最小存储接口（浏览器里是 `localStorage`，测试里是 Map 替身）。 */
export interface ViewportBackgroundStore {
  getItem(key: string): string | null
}

/** 支持写入的最小存储接口。 */
export interface ViewportBackgroundWritableStore extends ViewportBackgroundStore {
  setItem(key: string, value: string): void
}

/** 背景偏好变化订阅回调。 */
export type ViewportBackgroundListener = (
  preference: ViewportBackgroundPreference,
) => void

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/**
 * 是否是一个合法的 `#rrggbb` 纯色（六位十六进制，大小写均可）。
 *
 * 只接受六位：存储口径要求规范化的 `#rrggbb`；三位简写在 `normalize` 里
 * 也会被拒（调用方应先展开），避免同一个颜色在存储里出现两种写法。
 */
export function isViewportBackgroundHex(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR.test(value)
}

/**
 * 把任意输入规范成存储口径：`'default'` 或小写 `#rrggbb`。
 *
 * 非法输入（缺失、对象、未知字符串、`#fff`、`red` 等）一律回退 `'default'`。
 * 首尾空白容错：旧版本/手工改 localStorage 时常见，不因空白让整个偏好失效。
 */
export function normalizeViewportBackgroundPreference(
  value: unknown,
): ViewportBackgroundPreference {
  if (typeof value !== 'string') return 'default'
  const text = value.trim()
  if (text === 'default') return 'default'
  if (!isViewportBackgroundHex(text)) return 'default'
  // 已确认是 `#` + 六位十六进制；toLowerCase 后必然满足 `#${string}`。
  return text.toLowerCase() as ViewportBackgroundPreference
}

/** 取浏览器 localStorage（访问本身在隐私模式/策略禁用时可能抛错）。 */
function defaultStore(): ViewportBackgroundStore | undefined {
  try {
    const candidate = (globalThis as { localStorage?: unknown }).localStorage
    if (candidate === null || candidate === undefined || typeof candidate !== 'object') {
      return undefined
    }
    return typeof (candidate as { getItem?: unknown }).getItem === 'function'
      ? (candidate as ViewportBackgroundStore)
      : undefined
  } catch {
    return undefined
  }
}

function resolveStore(store?: ViewportBackgroundStore): ViewportBackgroundStore | undefined {
  if (store !== undefined) {
    const candidate: unknown = store
    if (candidate === null || typeof candidate !== 'object') return undefined
    return typeof store.getItem === 'function' ? store : undefined
  }
  return defaultStore()
}

/** 写入只需要 `setItem`：显式传入的替身即使没实现读取也应能写入。 */
function resolveWritableStore(
  store?: ViewportBackgroundWritableStore,
): ViewportBackgroundStore | undefined {
  if (store !== undefined) {
    const candidate: unknown = store
    if (candidate === null || typeof candidate !== 'object') return undefined
    return typeof store.setItem === 'function' ? store : undefined
  }
  return defaultStore()
}

/**
 * 读取当前偏好。
 *
 * 没有存储 / 读取抛错 / 值非法都回退 `'default'`——视口不能因为一个偏好读
 * 不出来而白屏。显式传入的 store 优先于全局 `localStorage`（测试/嵌入用）。
 */
export function readViewportBackgroundPreference(
  store?: ViewportBackgroundStore,
): ViewportBackgroundPreference {
  const target = resolveStore(store)
  if (target === undefined) return 'default'
  try {
    return normalizeViewportBackgroundPreference(target.getItem(VIEWPORT_BACKGROUND_STORAGE_KEY))
  } catch {
    return 'default'
  }
}

/* ── 明暗判定（纯函数） ──────────────────────────────────────────────── */

/** 单通道 sRGB → 线性（WCAG 相对亮度公式）。 */
function linearChannel(value: number): number {
  const normalized = value / 255
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4
}

/** 解析 `#rrggbb`（另外兼容三位简写，仅用于 tone 判定，不用于持久化）。 */
function parseHexColor(color: string): readonly [number, number, number] | null {
  const text = color.trim()
  const six = /^#([0-9a-fA-F]{6})$/.exec(text)
  if (six !== null) {
    const digits = six[1] ?? ''
    return [
      parseInt(digits.slice(0, 2), 16),
      parseInt(digits.slice(2, 4), 16),
      parseInt(digits.slice(4, 6), 16),
    ]
  }
  const three = /^#([0-9a-fA-F]{3})$/.exec(text)
  if (three !== null) {
    const digits = three[1] ?? ''
    return [
      parseInt((digits[0] ?? '0').repeat(2), 16),
      parseInt((digits[1] ?? '0').repeat(2), 16),
      parseInt((digits[2] ?? '0').repeat(2), 16),
    ]
  }
  return null
}

/**
 * 背景亮度分界（WCAG 相对亮度）。
 *
 * 视口浮层两套文字分别接近 `#d8e2ec`（深色画板）与 `#1c2733`（浅色画板）。
 * 两者与背景对比度相等的交叉点约在 0.18，取它作为分界；比简单 `> 0.5`
 * 更符合"哪种文字更清楚"，中灰（#808080≈0.216）会用浅色画板（深字）。
 */
const LIGHT_BACKGROUND_LUMINANCE = 0.18

/**
 * 按背景颜色亮度给出浮层 tone。
 *
 * 非法颜色回退 `'dark'`（深色画板是历史默认，保证未知输入时至少不比现状差）。
 * 支持 `#rrggbb` / `#rgb` 与首尾空白；不解析命名色/`rgb()`（背景偏好本身
 * 只存 `#rrggbb`）。
 */
export function viewportBackgroundTone(color: string): ViewportBackgroundTone {
  if (typeof color !== 'string') return 'dark'
  const rgb = parseHexColor(color)
  if (rgb === null) return 'dark'
  const luminance =
    0.2126 * linearChannel(rgb[0]) +
    0.7152 * linearChannel(rgb[1]) +
    0.0722 * linearChannel(rgb[2])
  return luminance >= LIGHT_BACKGROUND_LUMINANCE ? 'light' : 'dark'
}

/* ── 事件与订阅 ──────────────────────────────────────────────────────── */

type StorageEventListener = (event: unknown) => void

/** 只声明用到的 window 能力，Node / SSR 里取不到时返回 null。 */
interface ViewportBackgroundWindow {
  addEventListener?(type: string, listener: StorageEventListener): void
  removeEventListener?(type: string, listener: StorageEventListener): void
  dispatchEvent?(event: unknown): boolean
}

function resolveWindow(): ViewportBackgroundWindow | null {
  try {
    const candidate = (globalThis as { window?: unknown }).window
    if (candidate !== null && candidate !== undefined && typeof candidate === 'object') {
      return candidate as ViewportBackgroundWindow
    }
  } catch {
    // 某些嵌入宿主的 window 读取本身会抛错：按"没有 window"处理。
  }
  return null
}

const listeners = new Set<ViewportBackgroundListener>()
let storageListener: StorageEventListener | null = null
let storageTarget: ViewportBackgroundWindow | null = null

function callListener(
  listener: ViewportBackgroundListener,
  preference: ViewportBackgroundPreference,
): void {
  try {
    listener(preference)
  } catch (error) {
    // 一个订阅者抛错不能影响其它视口；与 bio-ui 主题服务同口径。
    console.error('[bio-viewport] 视口背景偏好订阅回调失败', error)
  }
}

function notifyListeners(preference: ViewportBackgroundPreference): void {
  for (const listener of [...listeners]) callListener(listener, preference)
}

function dispatchChangeEvent(preference: ViewportBackgroundPreference): void {
  const target = resolveWindow()
  if (target === null || typeof target.dispatchEvent !== 'function') return
  const CustomEventConstructor = (
    globalThis as {
      CustomEvent?: new (type: string, init?: { detail?: unknown }) => unknown
    }
  ).CustomEvent
  if (typeof CustomEventConstructor !== 'function') return
  try {
    target.dispatchEvent(
      new CustomEventConstructor(VIEWPORT_BACKGROUND_EVENT, { detail: { preference } }),
    )
  } catch {
    // 宿主不能用 CustomEvent 时不阻断偏好生效；订阅者已经收到通知。
  }
}

/**
 * `storage` 事件处理：**其它标签页**写入后，本页读取 newValue 并补发通知。
 *
 * `key === null` 表示对方执行了 `localStorage.clear()`，此时 key 已不存在，
 * 按 `'default'` 处理。其它 key 的变动不影响视口。
 */
function onStorageEvent(event: unknown): void {
  if (event === null || typeof event !== 'object') return
  const record = event as { key?: unknown; newValue?: unknown }
  if (record.key !== VIEWPORT_BACKGROUND_STORAGE_KEY && record.key !== null) return
  const preference =
    record.key === null
      ? 'default'
      : normalizeViewportBackgroundPreference(record.newValue)
  notifyListeners(preference)
  dispatchChangeEvent(preference)
}

function ensureStorageListener(): void {
  if (storageListener !== null) return
  const target = resolveWindow()
  if (target === null || typeof target.addEventListener !== 'function') return
  storageListener = onStorageEvent
  storageTarget = target
  try {
    target.addEventListener('storage', storageListener)
  } catch {
    storageListener = null
    storageTarget = null
  }
}

function releaseStorageListener(): void {
  if (storageListener === null) return
  try {
    storageTarget?.removeEventListener?.('storage', storageListener)
  } catch {
    // 卸载阶段摘监听失败不能阻止面板继续销毁。
  }
  storageListener = null
  storageTarget = null
}

/**
 * 写偏好：规范化后落存储，再通知所有订阅者并派发 window 事件。
 *
 * 没有存储（Node / 隐私模式）时仍通知订阅者与事件，让本次切换在当前页面
 * 立即生效；只是下次启动回到默认。存储写入抛错同样不阻断本次切换。
 */
export function writeViewportBackgroundPreference(
  preference: ViewportBackgroundPreference,
  store?: ViewportBackgroundWritableStore,
): void {
  const next = normalizeViewportBackgroundPreference(preference)
  const target = resolveWritableStore(store)
  if (target !== undefined) {
    const writable = target as Partial<ViewportBackgroundWritableStore>
    if (typeof writable.setItem === 'function') {
      try {
        writable.setItem(VIEWPORT_BACKGROUND_STORAGE_KEY, next)
      } catch (error) {
        console.warn('[bio-viewport] 无法写入视口背景偏好（本次切换仍生效）', error)
      }
    }
  }
  notifyListeners(next)
  dispatchChangeEvent(next)
}

/**
 * 订阅偏好变化；返回注销函数。
 *
 * 首次**立即**回调当前值（视口挂载时不用先 read 再 subscribe，避免漏掉两者
 * 之间的一次变更）；之后每次写入（本页 `write` 或其它页 `storage`）回调。
 * 没有 window 时只能收到本页通知，不注册任何监听。重复注销是安全的。
 */
export function subscribeViewportBackgroundPreference(
  listener: ViewportBackgroundListener,
): () => void {
  if (typeof listener !== 'function') return () => {}
  listeners.add(listener)
  ensureStorageListener()
  callListener(listener, readViewportBackgroundPreference())
  return () => {
    if (!listeners.delete(listener)) return
    if (listeners.size === 0) releaseStorageListener()
  }
}
