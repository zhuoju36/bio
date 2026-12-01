/**
 * 工作台客户端访问 i18n 的唯一入口（与 struct 插件的 `i18n.js` 同构）。
 *
 * `messages.js` 的 `registerCatalog` 是副作用注册：先 import 它、再导出 `t`，
 * 保证任何调用点拿到的都是"词条已注册"的 catalog。
 */

import './messages.js'

export { getLocale, registerCatalog, setLocale, subscribeLocale, t, translate } from '@building-in-one/bio-i18n'
