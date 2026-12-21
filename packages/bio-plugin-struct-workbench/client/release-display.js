/**
 * 视图页签「框架与索」组的**「释放」开关**（用户需求 8 的工作台侧）。
 *
 * 用户原话：「框架视图增加“释放”开关，打开则在框架有释放的端部显示释放标记，
 * 可以用绿色箭头表示，不论释放什么自由度都用同一种标记即可。」
 * （后续用户裁决：只保留圆锥，圆锥尖端与框架杆端重合，并绕尖端翻转使锥底朝杆内。）
 *
 * ## 分工：工作台只派发意图，渲染与状态在视口
 *
 * 工作台与视口是两个客户端插件（换 profile 可能只装一个），不能互相 import。
 * 这里只做三件事：
 *  1. 画一个带勾选槽的开关按钮（`checked` 表达按下态）；
 *  2. 切换时向窗口派发 `bio:struct-show-releases`，`detail = { visible }`
 *     ——事件名**逐字**是跨包契约，不得改名；
 *  3. 记住开关状态（`localStorage`），刷新后按钮保持按下态。
 *
 * ## 状态从哪读
 *
 * 视口侧把 `showReleases` 存进它自己的显示偏好（`bio-plugin-struct.display.v1`）。
 * 那个键是**另一个插件**的数据，这里只做只读镜像：读得到就用它，确保"设置页
 * 改了开关、刷新后 Ribbon 按钮不会显示旧态"；读不到时退回本模块自己的
 * `bio.struct.show-releases`（视口插件未装配时也记得住用户的选择）。
 *
 * ## 默认关
 *
 * 与视口侧 `DEFAULT_DISPLAY_SETTINGS.showReleases = false` 一致：打开工作区
 * 不画释放标记，用户显式打开才画。
 */

import { ASSIGN_ICONS } from './assign-icons.js'
import { t } from './i18n.js'
import { VIEW_RELEASES_ORDER } from './object-tab-order.js'

/**
 * 跨插件事件名（**逐字契约**，不得改名）。
 *
 * 载荷：`detail = { visible: boolean }`（另可带 `handled`，由视口回写，
 * 本模块不依赖它）。
 */
export const SHOW_RELEASES_EVENT = 'bio:struct-show-releases'

/** 本模块自己的持久化键（视口插件未装配时的兜底）。 */
export const RELEASES_STORAGE_KEY = 'bio.struct.show-releases'

/**
 * 视口侧显示偏好键（只读镜像，见文件头）。
 *
 * 不 import `bio-plugin-struct`：那是另一个客户端插件，换 profile 可能不装；
 * 这里只把**已公开的存储键**当数据契约读取，写仍然由视口自己做。
 */
export const STRUCT_DISPLAY_STORAGE_KEY = 'bio-plugin-struct.display.v1'

/** 命令 id / 页签 / 分组：与功能区其它命令同一命名空间。 */
export const RELEASES_COMMAND_ID = 'struct.view.releases'
export const RELEASES_COMMAND_TAB = 'view'
export const RELEASES_COMMAND_GROUP = 'frames'

/** 取浏览器 `localStorage`；不存在或被禁用时返回 `null`（退化为默认值）。 */
export function defaultStorage() {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function readItem(storage, key) {
  if (storage === null || typeof storage !== 'object') return null
  try {
    const value = storage.getItem(key)
    return typeof value === 'string' ? value : null
  } catch {
    // 隐私模式 / 沙箱里 `getItem` 也可能抛：偏好读不到就回落默认，不能让功能区起不来。
    return null
  }
}

function writeItem(storage, key, value) {
  if (storage === null || typeof storage !== 'object') return false
  try {
    storage.setItem(key, value)
    return true
  } catch {
    // 配额满 / 被禁用：只返回失败，不抛（与视口 `persist.js` 同一口径）。
    return false
  }
}

/**
 * 读当前开关状态。
 *
 * 优先级：视口显示偏好 → 本模块键 → 默认 `false`。
 *
 * @param {Storage|null|undefined} storage `localStorage` 或测试替身
 * @returns {boolean}
 */
export function readShowReleases(storage = defaultStorage()) {
  const structDisplay = readItem(storage, STRUCT_DISPLAY_STORAGE_KEY)
  if (structDisplay !== null) {
    try {
      const parsed = JSON.parse(structDisplay)
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.showReleases === 'boolean') {
        return parsed.showReleases
      }
    } catch {
      // 坏 JSON 不是"关闭"：继续看本模块自己的键。
    }
  }
  const own = readItem(storage, RELEASES_STORAGE_KEY)
  if (own === 'true') return true
  if (own === 'false') return false
  return false
}

/**
 * 写本模块的持久化键（按钮按下态的兜底；视口自己那份不受影响）。
 *
 * @param {Storage|null|undefined} storage
 * @param {boolean} visible
 * @returns {boolean} 是否写入成功
 */
export function writeShowReleases(storage, visible) {
  return writeItem(storage, RELEASES_STORAGE_KEY, visible === true ? 'true' : 'false')
}

/**
 * 向窗口派发显示请求；没有 window（Node 测试 / 服务端渲染）时静默跳过。
 *
 * @param {object|null|undefined} targetWindow
 * @param {boolean} visible
 * @returns {boolean} 是否真的派发
 */
export function dispatchShowReleases(targetWindow, visible) {
  if (targetWindow === null || targetWindow === undefined) return false
  if (typeof targetWindow.dispatchEvent !== 'function') return false
  const detail = { visible: visible === true }
  try {
    const event =
      typeof CustomEvent === 'function' ? new CustomEvent(SHOW_RELEASES_EVENT, { detail }) : null
    if (event !== null) {
      targetWindow.dispatchEvent(event)
    } else {
      // 极旧环境没有 CustomEvent：用 Event + 手写 detail（与 case-commands.js 同一降级）。
      const fallback = new Event(SHOW_RELEASES_EVENT)
      fallback.detail = detail
      targetWindow.dispatchEvent(fallback)
    }
    return true
  } catch (error) {
    console.warn(`[bio-workbench-client] 广播 ${SHOW_RELEASES_EVENT} 失败`, error)
    return false
  }
}

/** 功能区是可选平台能力：没有它只是按钮勾选态不刷新，不影响事件派发。 */
function refreshRibbon(api) {
  try {
    api?.shell?.ribbon?.refresh?.()
  } catch (error) {
    console.warn('[bio-workbench-client] 刷新功能区失败', error)
  }
}

/**
 * 造「释放」开关命令。
 *
 * @param {{
 *   api?: object,
 *   targetWindow?: object,
 *   storage?: Storage|null,
 *   notify?: (message: string, kind?: string) => void,
 * }} [options]
 * @returns {{ command: object, dispose: () => void, get visible(): boolean, setVisible: (next: boolean) => boolean }}
 */
export function createReleaseDisplayCommand({
  api,
  targetWindow = typeof window === 'undefined' ? null : window,
  storage = defaultStorage(),
  notify = (message, kind) => api?.notify?.(message, kind),
} = {}) {
  let visible = readShowReleases(storage)

  /** 切换并广播；相同值不重复派发（避免每次 refresh 都重建视口释放层）。 */
  function setVisible(next) {
    const value = next === true
    if (value === visible) return false
    visible = value
    writeShowReleases(storage, visible)
    dispatchShowReleases(targetWindow, visible)
    refreshRibbon(api)
    notify(
      t(visible ? 'workbench.view.releases.shown' : 'workbench.view.releases.hidden'),
      'info',
    )
    return true
  }

  const command = {
    id: RELEASES_COMMAND_ID,
    title: () => t('workbench.view.releases'),
    tab: RELEASES_COMMAND_TAB,
    // 与 `bio-plugin-struct` 的框架显示（线框/实体/隐藏/局部轴）**同组**：
    // 组 id 必须一致才能落在视图页签的「框架与索」组里；order 54 排在它们之后。
    group: RELEASES_COMMAND_GROUP,
    groupLabel: () => t('ribbon.tab.frames'),
    order: VIEW_RELEASES_ORDER,
    size: 'small',
    icon: ASSIGN_ICONS.releases,
    // 按下态走功能区的勾选槽（恒定 1em 圆点 + aria-pressed），不改标题宽度。
    checked: () => visible,
    run() {
      setVisible(!visible)
    },
  }

  return {
    command,
    dispose: () => {},
    get visible() {
      return visible
    },
    setVisible,
    /** 把当前（持久化的）意图再派发一次；宿主在装配完成后调用，保证首屏同步。 */
    sync: () => dispatchShowReleases(targetWindow, visible),
  }
}
