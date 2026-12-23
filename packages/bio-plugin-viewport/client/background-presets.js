/**
 * 3D 视图背景的**自定义**预设。
 *
 * 这个文件只放数据（稳定 id + 业务色），不放 UI、文案或渲染逻辑：背景色
 * 是用户选择的**数据色**，不随浅色/深色主题变化，因此不能写成 `--bio-*`
 * token。设计 token 检查把它作为“数据色文件”加入白名单（见
 * `scripts/check-design-tokens.mjs` 的 `COLOR_WHITELIST`）；设置分区与其它
 * UI 代码仍全部走 token。
 *
 * 颜色一律小写 `#rrggbb`，与 `writeViewportBackgroundPreference` 的存储
 * 契约一致；显示文案从 `viewport.settings.background.preset.<id>` 取。
 *
 * 第一项是“自定义模式”下切换过去时的初始颜色，不是 `default` 模式本身：
 * `default` 永远是“保留各视图自己的默认背景”，预设只是 custom 的一个取值。
 */

/** 自定义背景的预设色（显示顺序即用户扫视顺序：深 → 浅）。 */
export const VIEWPORT_BACKGROUND_PRESETS = Object.freeze([
  Object.freeze({ id: 'dark', color: '#1b1f24' }),
  Object.freeze({ id: 'graphite', color: '#2f353b' }),
  Object.freeze({ id: 'black', color: '#000000' }),
  Object.freeze({ id: 'ocean', color: '#0a1b2c' }),
  Object.freeze({ id: 'lightGray', color: '#d8dbe0' }),
  Object.freeze({ id: 'paper', color: '#f4f1e8' }),
])

/** 从 `default` 切到 `custom` 时先落库的颜色（第一项预设）。 */
export const DEFAULT_CUSTOM_BACKGROUND = VIEWPORT_BACKGROUND_PRESETS[0].color
