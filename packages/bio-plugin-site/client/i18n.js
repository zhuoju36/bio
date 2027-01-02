/**
 * 场地插件客户端访问 i18n 的唯一入口（与 struct / files 的 `i18n.js` 同构）。
 *
 * `messages.js` 的 `registerCatalog` 是副作用注册：先 import 它、再导出 `t`，
 * 保证调用点拿到的都是已注册词条的 catalog。
 */

import './messages.js'

export { getLocale, registerCatalog, setLocale, subscribeLocale, t, translate } from '@building-in-one/bio-i18n'
