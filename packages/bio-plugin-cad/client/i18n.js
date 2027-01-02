/**
 * CAD 客户端访问 i18n 的唯一入口（与其它客户端插件同构）。
 *
 * `messages.js` 的 `registerCatalog` 是副作用注册：先 import 词条，再导出 `t`，
 * 保证调用点拿到的 catalog 已注册。
 */

import './messages.js'

export { getLocale, registerCatalog, setLocale, subscribeLocale, t, translate } from '@building-in-one/bio-i18n'
