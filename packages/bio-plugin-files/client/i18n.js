/**
 * 文件管理器客户端访问 i18n 的唯一入口（与 struct / workbench 的 `i18n.js`
 * 同构）。
 *
 * `messages.js` 的 `registerCatalog` 是**副作用注册**：先 import 它、再导出
 * `t`，保证任何调用点拿到的都是"词条已注册"的 catalog。浏览器里
 * `@building-in-one/bio-i18n` 由 import map 指向 `/vendor/bio-i18n/index.js`，
 * Node 测试里是 workspace 包的 dist——两边必须是同一个 catalog 实例。
 */

import './messages.js'

export { getLocale, registerCatalog, setLocale, subscribeLocale, t, translate } from '@building-in-one/bio-i18n'
