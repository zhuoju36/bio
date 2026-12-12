/**
 * `@building-in-one/bio-3dm` 与 `@building-in-one/bio-3dm-native` 共用的纯函数工具。
 *
 * 刻意保持零 `rhino3dm` / WASM 依赖，避免只使用工具函数的原生 sidecar 路径
 * 在模块加载时触发 WASM 顶层 await 初始化。
 */

export { normalizeVec, samePoint } from './basis.ts'

const LAYER_NAME_MAX_LENGTH = 64

/** 按 ArchDocument 图层命名约束清洗 3dm 图层名（非空、<=64、不区分大小写唯一）。 */
export function sanitizeLayerName(
  rawName: string,
  index: number,
  used: Set<string>,
  warnings: string[],
): string {
  let name = rawName.replace(/\p{Cc}/gu, ' ').trim()
  if (name.length === 0) {
    name = `图层 ${index + 1}`
    warnings.push(`图层 ${index + 1} 名称为空，已改用「${name}」`)
  }
  if (name.length > LAYER_NAME_MAX_LENGTH) {
    name = name.slice(0, LAYER_NAME_MAX_LENGTH)
    warnings.push(`图层 ${index + 1} 名称超过 ${LAYER_NAME_MAX_LENGTH} 字符，已截断为「${name}」`)
  }
  let candidate = name
  let suffix = 2
  while (used.has(candidate.toLowerCase())) {
    const tail = ` (${suffix})`
    candidate = `${name.slice(0, LAYER_NAME_MAX_LENGTH - tail.length)}${tail}`
    suffix += 1
  }
  if (candidate !== rawName) {
    warnings.push(`图层 ${index + 1} 名称「${rawName}」已改为「${candidate}」（不能为空/重复/超长）`)
  }
  used.add(candidate.toLowerCase())
  return candidate
}
