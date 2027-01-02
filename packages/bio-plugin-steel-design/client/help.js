/**
 * 钢结构设计首选项 / 覆盖项的**参数说明**（P334）。
 *
 * 每个参数三项：来源条文、参数含义、对设计结果的影响。界面只把这里的
 * 文案渲染进 `?` 提示；不在这里写任何公式实现，公式仍在 `src/` 的服务端
 * 验算里，说明与实现不一致时以条文与 `checks.ts` 的 `provision` 为准。
 *
 * 条文号只引用仓库里已经在用、且能核对的条款：
 *  - GB 50017-2017：表 3.5.1、表 4.4.1、第 8 章（8.1.1 / 8.2.1 / 8.2.5）、
 *    8.3.1 / 8.3.5、附录 C / 附录 D / 附录 E、表 7.2.1；
 *  - GB 50011-2010：3.1.1、8.3.2、表 5.4.2；
 *  - GB 55002-2021：表 4.0.7；
 *  - GB 55006-2021：4.1.1 / 4.1.2 / 4.1.5 / 4.1.6；
 *  - JGJ 99-2015：7.3.9 / 7.4.1。
 *
 * `Kz` / `Lz` 首版只记录、不参与验算，说明里如实写"无对应验算条文"，
 * 不拿一条不相干的条文充数。
 */

import { t } from './i18n.js'

/** 参数清单（顺序与首选项一致）；每个字段的文案在 catalog 的 `<ns>.help.<param>.<field>`。 */
const HELP_PARAMS = ["codeVersion", "structuralSystem", "seismicCategory", "seismicGrade", "Kx", "Ky", "Kz", "Lx", "Ly", "Lz", "Cb", "betaMx", "betaMy", "betaT", "sectionClass", "stabilityCurveX", "stabilityCurveY", "dcLimit", "considerSeismic", "memberRole", "highRise"]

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
      get: () => t(`steel.help.${param}.${field}`),
    })
  }
  return Object.freeze(entry)
}

export const STEEL_HELP = Object.freeze(
  Object.fromEntries(HELP_PARAMS.map((param) => [param, helpEntry(param)])),
)

/** 取一条参数说明；未知键返回 undefined（调用方不渲染 `?`）。 */
export function steelHelpOf(key) {
  return typeof key === 'string' && Object.hasOwn(STEEL_HELP, key) ? STEEL_HELP[key] : undefined
}
