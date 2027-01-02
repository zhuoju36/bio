/**
 * 木结构设计首选项 / 覆盖项的**参数说明**。
 *
 * 每个参数三项：来源条文、参数含义、对设计结果的影响。界面只把这里的
 * 文案渲染进 `?` 提示；不在这里写任何公式实现，公式仍在 `src/` 的服务端
 * 验算里，说明与实现不一致时以条文与 `checks.ts` 的 `provision` 为准。
 *
 * 条文号均来自 GB 50005-2017《木结构设计标准》：4.3.1 / 4.3.2 / 4.3.9 /
 * 4.3.15 / 4.3.17 / 5.1.1 / 5.1.2 / 5.1.4 / 5.2.1 / 5.2.2 / 5.2.3 / 5.2.4 /
 * 5.2.9 / 5.2.10 / 5.3.1 / 5.3.2 / 5.3.3 / 表 4.2.10。
 */

import { t } from './i18n.js'

/** 参数清单（顺序与首选项一致）；每个字段的文案在 catalog 的 `<ns>.help.<param>.<field>`。 */
const HELP_PARAMS = ["codeVersion", "gradeGroup", "serviceCondition", "workingLife", "moisture", "applySizeAdjustment", "memberCategory", "deflectionCategory", "Kx", "Ky", "Lx", "Ly", "leFactor", "lateralBracing", "initialEccentricityRatio", "dcLimit", "considerSeismic", "designSection"]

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
      get: () => t(`timber.help.${param}.${field}`),
    })
  }
  return Object.freeze(entry)
}

export const TIMBER_HELP = Object.freeze(
  Object.fromEntries(HELP_PARAMS.map((param) => [param, helpEntry(param)])),
)

/** 取一条参数说明；未知键返回 undefined（调用方不渲染 `?`）。 */
export function timberHelpOf(key) {
  return typeof key === 'string' && Object.hasOwn(TIMBER_HELP, key) ? TIMBER_HELP[key] : undefined
}
