/**
 * 显式编组**显示颜色**的通用读取（P7.3）。
 *
 * 与 `bio-struct-analysis` 的 `GROUP_COLOR_PATTERN` / `groupColorOf` 同一口径，
 * 但浏览器拿不到服务端 TS 包，所以这里是一份纯 JS 实现：
 *
 *  - 只接受 `#rrggbb`（6 位十六进制，大小写均可）；
 *  - 只认 `membership: 'explicit'` 的组（`resolved` 组的 attributes 语义归
 *    特化 schema 解释）；
 *  - 非法 / 缺失一律读成 `''`，**不抛**：树色块、属性面板、颜色对话框都在
 *    读坏文档，读函数不能把整个面板弄崩。报错责任在校验器 / 保存端点。
 */

/** 颜色契约（与文档校验器同一正则）。 */
export const GROUP_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

/** 用户输入 / 文档值 → 合法颜色或 `''`（非法值不抛、不回退默认色）。 */
export function normalizeGroupColorInput(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  return GROUP_COLOR_PATTERN.test(text) ? text : ''
}

/** 读一个组的显示颜色；`resolved` / 缺失 / 非法 → `''`。 */
export function groupColorOf(group) {
  if (group === null || typeof group !== 'object') return ''
  if (group.membership !== 'explicit') return ''
  const attributes = group.attributes
  if (attributes === null || typeof attributes !== 'object' || Array.isArray(attributes)) return ''
  return normalizeGroupColorInput(attributes.color)
}
