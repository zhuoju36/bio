/**
 * `@building-in-one/bio-i18n` —— 国际化基础设施（平台层）。
 *
 * 本包只做四件事，且**不依赖任何 UI / 插件**：
 *
 *  1. 词条注册与查找：按命名空间注册，请求 locale 缺词条时回退，
 *     再缺返回 key 并记录（而不是抛异常或显示空白）；
 *  2. 当前语言：`getLocale` / `setLocale` / `subscribeLocale`；
 *  3. 占位符：`{name}` / `{count}` 替换，未知与缺参数都保留原文；
 *  4. 缺失记录：给覆盖率脚本与测试断言用。
 *
 * 内置的只是**平台外壳**第一批词条（功能区/对话框/状态/三栏/文件命令），
 * 插件词条由插件自己注册——避免平台包变成所有插件文案的垃圾场。
 *
 * 接线（把 `PLATFORM_RIBBON_TABS`、`SLOT_LABELS` 等换成 `t(...)`）不在本包内，
 * 由下一轮在 bio-ui 与插件里做。
 */

export {
  ACCEPTED_LOCALES,
  DEFAULT_LOCALE,
  FALLBACK_LOCALE,
  isLocale,
} from './types.ts'
export type { Catalog, Locale, Message } from './types.ts'

export {
  BUILTIN_NAMESPACE,
  getLocale,
  missingMessages,
  registerCatalog,
  resetI18n,
  setLocale,
  subscribeLocale,
  t,
  translate,
} from './catalog.ts'
export type { MessageParams, MissingMessage } from './catalog.ts'

/**
 * 内置词条表。
 *
 * 导出是给**覆盖率脚本**用的：脚本需要一份"catalog 里已有的中文值"来和
 * 源码里的中文字面量比对。应用代码请用 `t()`，不要直接读这张表——
 * 直接读会绕过回退与缺失记录。
 */
export { PLATFORM_MESSAGES } from './messages.ts'
