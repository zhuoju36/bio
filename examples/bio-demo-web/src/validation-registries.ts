/**
 * 从宿主上下文安全取文档校验用的特化注册表。
 *
 * 没有工作台的 profile（cad-only / modeling / arch-scheme / bim）没有
 * `structSpecializations`。这时必须返回 `undefined`，让校验器按空注册表降级；
 * 不能返回 `{ specializations: undefined }`——那会在 `specializations.has`
 * 处抛 TypeError，被误报成版本门失败，甚至让打开/校验接口 500。
 *
 * 把探测集中在一个纯函数里，是为了让每个打开/校验/生成入口都用同一种安全取法，
 * 也给"无能力/畸形注册表"一条可单测的边界。
 */
import type {
  DocumentRegistries,
  StructSpecializationRegistry,
} from '@building-in-one/bio-struct-analysis'

export function validationRegistriesFromContext(ctx: unknown): DocumentRegistries | undefined {
  try {
    if (ctx === null || typeof ctx !== 'object') return undefined
    const candidate = (ctx as { readonly structSpecializations?: unknown }).structSpecializations
    if (candidate === null || typeof candidate !== 'object') return undefined
    const registry = candidate as {
      readonly has?: unknown
      readonly findGroupKind?: unknown
      readonly groupKinds?: unknown
    }
    return typeof registry.has === 'function' &&
      typeof registry.findGroupKind === 'function' &&
      typeof registry.groupKinds === 'function'
      ? { specializations: candidate as StructSpecializationRegistry }
      : undefined
  } catch {
    return undefined
  }
}
