/**
 * 3dm 导入/导出的**纯展示逻辑**（M6/P183）。
 *
 * 这里只把“导入结果/warnings”翻译成用户能读的一句话：不碰 DOM、不发请求。
 * `index.js` 负责拿文件、调 `geoSession.import3dm/export3dm` 与下载，成功后把
 * 本文件的两条文本交给 `notify`；因此“提示哪条 warning、条数怎么算”能在
 * Node 里直接测，不需要启动浏览器。
 *
 * 为什么只显示首条 warning：一次导入可能带回几十条“某对象类型不支持”的
 * 逐条说明，全部弹成 toast 会盖住视口。首条 + 总数足以让用户知道“有东西没
 * 进来”，完整清单仍留在 `geoSession` 的响应里（面板/验收可读）。
 */

/**
 * 导入成功摘要：`已导入 N 个对象 / 图层 M / 单位 m。`
 *
 * @param {object|null|undefined} document 服务端返回的 ArchDocument
 */
export function threeDmImportSummary(document) {
  const objects = Array.isArray(document?.objects) ? document.objects.length : 0
  const layers = Array.isArray(document?.layers) ? document.layers.length : 0
  const units =
    typeof document?.units === 'string' && document.units !== '' ? document.units : 'm'
  return `已导入 ${objects} 个对象 / 图层 ${layers} / 单位 ${units}。`
}

/**
 * warnings → 一条提示（没有可读条目时返回 null，调用方据此不弹 toast）。
 *
 * @param {unknown} warnings 服务端 `warnings` 数组
 * @returns {string|null}
 */
export function threeDmWarningMessage(warnings) {
  if (!Array.isArray(warnings)) return null
  const readable = warnings.filter(
    (item) => typeof item === 'string' && item.trim() !== '',
  )
  const first = readable[0]
  if (first === undefined) return null
  return readable.length === 1
    ? `3dm 告警：${first}`
    : `3dm 告警：${first}（共 ${readable.length} 条）`
}
