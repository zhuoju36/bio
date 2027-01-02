/**
 * 铝合金设计首选项 / 覆盖项的参数说明。
 * 条文引用 GB 50429-2007；公式实现以服务端 checks.ts 的 provision 为准。
 */

import { t } from './i18n.js'

/** 参数清单（顺序与首选项一致）；每个字段的文案在 catalog 的 `<ns>.help.<param>.<field>`。 */
const HELP_PARAMS = ["codeVersion", "Kx", "Ky", "Lx", "Ly", "beta1", "betaMx", "betaMy", "dcLimit"]

/**
 * 一个参数的三段说明。
 *
 * 字段做成 getter 而不是导入时快照：切语言后直接再读 `STEEL_HELP.Kx.meaning`
 * 就能拿到新语言，不需要重新导入模块。对象本身缓存，所以同一参数的引用稳定。
 */
function helpEntry(param) {
  const entry = {}
  for (const field of ['clause', 'meaning', 'impact']) {
    Object.defineProperty(entry, field, {
      enumerable: true,
      get: () => t(`aluminum.help.${param}.${field}`),
    })
  }
  return Object.freeze(entry)
}

export const ALUMINUM_HELP = Object.freeze(
  Object.fromEntries(HELP_PARAMS.map((param) => [param, helpEntry(param)])),
)

/** 取一条参数说明；未知键返回 undefined。 */
export function aluminumHelpOf(key) {
  return typeof key === 'string' && Object.hasOwn(ALUMINUM_HELP, key) ? ALUMINUM_HELP[key] : undefined
}
