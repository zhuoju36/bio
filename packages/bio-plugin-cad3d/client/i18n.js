/**
 * 三维 CAD 客户端访问 i18n 的唯一入口（与 files / struct / workbench 的
 * `i18n.js` 同构）。
 *
 * `messages.js` 的 `registerCatalog` 是**副作用注册**：先 import 它、再导出
 * `t`，保证任何调用点拿到的都是"词条已注册"的 catalog。浏览器里
 * `@building-in-one/bio-i18n` 由 import map 指向 `/vendor/bio-i18n/index.js`，
 * Node 测试里是 workspace 包的 dist——两边必须是同一个 catalog 实例。
 */

import { t } from '@building-in-one/bio-i18n'
import { cad3dCommandTitleKeys } from './messages.js'

export { getLocale, registerCatalog, setLocale, subscribeLocale, t, translate } from '@building-in-one/bio-i18n'

/**
 * 命令标题：按命令 id 取当前语言词条；没有词条的旧命令原样返回（不记录缺失）。
 * 标题里的省略号是命令历史里的省略说法，由调用方按需去掉。
 */
export function localizeCommandTitle(command) {
  const id = command !== null && typeof command === 'object' ? command.id : undefined
  const key = typeof id === 'string' ? cad3dCommandTitleKeys[id] : undefined
  if (key !== undefined) return t(key)
  const title = command !== null && typeof command === 'object' ? command.title : undefined
  if (typeof title === 'function') return String(title())
  if (typeof title === 'string') return title
  return typeof id === 'string' ? id : ''
}
