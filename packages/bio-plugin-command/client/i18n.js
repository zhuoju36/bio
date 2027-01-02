/**
 * 命令插件客户端访问 i18n 的唯一入口（与其它客户端插件同构）。
 * 先 import 词条完成副作用注册，再导出 `t`。
 */

import './messages.js'

export { getLocale, registerCatalog, setLocale, subscribeLocale, t, translate } from '@building-in-one/bio-i18n'
