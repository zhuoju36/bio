/**
 * 混凝土设计首选项 / 覆盖项的**参数说明**（P334）。
 *
 * 每个参数三项：来源条文、参数含义、对设计结果的影响。界面只把这里的
 * 文案渲染进 `?` 提示；公式实现仍在 `src/`，说明与实现不一致时以条文与
 * `checks.ts` 的 `provision` 为准。
 *
 * 条文号只引用仓库里已经在用、且能核对的条款：
 *  - GB 50010-2010（2015 年版）：表 4.1.4、表 4.2.3-1、6.2.10、6.3.4、
 *    8.2.1、8.5.1、9.2 / 9.3；
 *  - GB 55008-2021：4.4.2 / 4.4.6 / 4.4.8 / 4.4.9；
 *  - GB/T 50011-2010（2024 年版）：6.3.3 / 6.3.6 / 6.3.7 / 6.3.9、表 5.4.2；
 *  - JGJ 3-2010：6.3.2 / 6.4.2 / 6.4.3 / 6.4.4；
 *  - GB 50011-2010 3.1.1（按 GB 50223 确定抗震设防类别）。
 *
 * 「默认纵筋/箍筋配筋率」不是规范值，是 D/C 的假定实配；说明里明确写出来，
 * 避免用户把它当成规范限值。
 */

import { t } from './i18n.js'

/** 参数清单（顺序与首选项一致）；每个字段的文案在 catalog 的 `<ns>.help.<param>.<field>`。 */
const HELP_PARAMS = ["codeVersion", "structuralSystem", "seismicCategory", "seismicGrade", "concreteGrade", "longitudinalGrade", "stirrupGrade", "coverMm", "defaultAsMm", "defaultLongitudinalRatio", "defaultStirrupRatio", "dcLimit", "considerSeismic", "highRise"]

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
      get: () => t(`concrete.help.${param}.${field}`),
    })
  }
  return Object.freeze(entry)
}

export const CONCRETE_HELP = Object.freeze(
  Object.fromEntries(HELP_PARAMS.map((param) => [param, helpEntry(param)])),
)

/** 取一条参数说明；未知键返回 undefined（调用方不渲染 `?`）。 */
export function concreteHelpOf(key) {
  return typeof key === 'string' && Object.hasOwn(CONCRETE_HELP, key)
    ? CONCRETE_HELP[key]
    : undefined
}
