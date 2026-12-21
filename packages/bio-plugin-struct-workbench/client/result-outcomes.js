/**
 * ADR-0075 的结果条目判别：反应谱工况（正幅值）与含 RSA 的组合包络。
 *
 * 这份判别只在工作台客户端使用（浏览器插件是独立 ESM 文件，不能跨包 import
 * 视口插件）。字段名按冻结的序列化契约：
 *
 *  - `cases[name] = { kind:'response-spectrum', responseSpectrum }`；
 *  - `combinations[name] = { kind:'envelope', min, max, governing, sources, omissions }`
 *    或普通 `SerializedCaseResult`（无 kind）。
 *
 * 不做旧字段别名兜底：读不到就是没有结果，由调用方给出原因，绝不补零。
 */

/** 普通对象（数组 / null 不算）。 */
export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 静力类结果（`CaseResult` 形态：位移 / 反力 / 端力平铺）。
 * 组合结果（无 kind）也属于这一类；包络组合不是。
 */
export function isStaticLikeEntry(entry) {
  if (!isRecord(entry)) return false
  if (entry.kind === undefined) return true
  return (
    entry.kind === 'static' ||
    entry.kind === 'nonlinear' ||
    entry.kind === 'p-delta' ||
    entry.kind === 'arc-length'
  )
}

/** 反应谱工况条目。 */
export function isResponseSpectrumEntry(entry) {
  return isRecord(entry) && entry.kind === 'response-spectrum'
}

/** 含 RSA 的组合包络条目。 */
export function isEnvelopeEntry(entry) {
  return isRecord(entry) && entry.kind === 'envelope'
}

/** 取反应谱结果对象（畸形 / 不是反应谱时 `null`）。 */
export function responseSpectrumOf(entry) {
  if (!isResponseSpectrumEntry(entry)) return null
  return isRecord(entry.responseSpectrum) ? entry.responseSpectrum : null
}

/** 取包络结果对象（畸形 / 不是包络时 `null`）。 */
export function envelopeOf(entry) {
  return isEnvelopeEntry(entry) ? entry : null
}

/**
 * 从 `amplitude.omissions` / `envelope.omissions` 里按固定 quantity 取原因。
 *
 * quantity 固定 kebab-case：反应谱 `end-forces` / `reactions`；组合包络
 * `displacements` / `reactions` / `end-forces`。按 quantity 匹配，不猜 reason
 * 文本。
 *
 * @param {unknown} omissions
 * @param {string|string[]} quantities
 * @returns {string[]}
 */
export function omissionReasons(omissions, quantities) {
  if (!Array.isArray(omissions)) return []
  const wanted = new Set(Array.isArray(quantities) ? quantities : [quantities])
  const reasons = []
  for (const item of omissions) {
    if (!isRecord(item)) continue
    if (typeof item.quantity !== 'string' || !wanted.has(item.quantity)) continue
    const reason =
      typeof item.reason === 'string' && item.reason.trim() !== ''
        ? item.reason.trim()
        : `结果未提供该项（${item.quantity}）`
    reasons.push(reason)
  }
  return reasons
}
