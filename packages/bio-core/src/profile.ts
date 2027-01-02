import type { PluginManifest } from './plugins.ts'

/**
 * 专业 profile —— 装配层的命名组合。
 *
 * 定位见 [ADR-0012](../../../docs/adr/0012-discipline-profiles.md)：
 *
 *  - profile 是**装配层**，不是模型层。它决定"这次装哪些插件"，
 *    不持有领域模型、不建立跨专业依赖，因此不违反 ADR-0001。
 *  - DSH 的 profile 是**部署概念**（这台机器装了哪些插件）；
 *    BiO 的是**身份概念**（我打开的是哪个专业的工作环境）。
 *
 * > ⚠️ 与 `./ifc-profile.ts` 的 `IfcProfile` 不是同一件事：
 * > 那个描述"这个专业用 IFC 的哪一部分"，这个描述"这次装配哪些插件"。
 *
 * 典型组成：CAD 基线层之上叠专业层。层（layer）只是 Profile 内的排序与
 * 覆盖单位，不是可安装的 Bundle。
 */

/** 一层清单。层标识与安装/发布的 Bundle id 是两套命名空间。 */
export interface ProfileLayer {
  /** 层标识，仅用于排序、覆盖与诊断，不是 npm 包名或 Bundle id。 */
  readonly layerId: string
  readonly manifests: readonly PluginManifest[]
}

/** 一个专业 profile。 */
export interface BioProfile {
  /** 唯一 id，如 `struct` / `arch` / `mep` / `coord`。 */
  readonly id: string
  readonly name: string
  readonly description?: string
  /**
   * **有序**的清单层。后面的层可以覆盖或禁用前面层的条目。
   *
   * 顺序即优先级：基线在前，专业在中，院级定制在后。
   */
  readonly layers: readonly ProfileLayer[]
}

/** 一处被后层覆盖的字段。 */
export interface ProfileOverride {
  /** 被覆盖的插件 id。 */
  readonly id: string
  /** 发起覆盖的层。 */
  readonly layerId: string
  /** 被覆盖的字段名。 */
  readonly fields: readonly string[]
}

/** 一处被禁用的条目。 */
export interface ProfileDisabled {
  readonly id: string
  /** 做出禁用决定的层。 */
  readonly layerId: string
}

/** 组合结果。 */
export interface CompositionResult {
  /** 最终装配的清单（已去掉禁用项）。 */
  readonly manifests: readonly PluginManifest[]
  /** 覆盖记录：**配置被谁改过必须可查**。 */
  readonly overrides: readonly ProfileOverride[]
  /** 被禁用的条目及决定层——不静默消失。 */
  readonly disabled: readonly ProfileDisabled[]
}

/** 深合并普通对象；非普通值（数组、标量）整体替换。 */
function mergeDeep(
  under: Readonly<Record<string, unknown>>,
  over: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...under }
  for (const [key, value] of Object.entries(over)) {
    const previous = merged[key]
    const bothPlain =
      previous !== null &&
      typeof previous === 'object' &&
      !Array.isArray(previous) &&
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value)
    merged[key] = bothPlain
      ? mergeDeep(previous as Record<string, unknown>, value as Record<string, unknown>)
      : value
  }
  return merged
}

/**
 * 合并两层条目。
 *
 * 语义与 DSH 的分层一致（后层压前层），但**不采用**它的 `PatchOptions` 机制——
 * BiO 有自己的清单层，两套条目模型会打架。
 */
/** 两个清单字段值是否等价（清单字段都是 JSON 安全值）。 */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  try {
    return JSON.stringify(left) === JSON.stringify(right)
  } catch {
    return false
  }
}

function mergeManifest(
  under: PluginManifest,
  over: PluginManifest,
): { manifest: PluginManifest; fields: string[] } {
  const fields: string[] = []
  const merged: Record<string, unknown> = { ...under }

  for (const [key, value] of Object.entries(over)) {
    if (key === 'id' || value === undefined) continue
    if (key === 'config') {
      const base = (under.config ?? {}) as Record<string, unknown>
      const next = mergeDeep(base, value as Record<string, unknown>)
      // 只记录**真正变化**的字段：覆盖报告回答"这层改了什么"，
      // 不是"这层列了哪些键"。值相同的字段进报告只会变成噪音。
      if (sameValue(next, base)) continue
      merged['config'] = next
      fields.push('config')
      continue
    }
    if (sameValue(value, Reflect.get(under, key))) continue
    merged[key] = value
    fields.push(key)
  }

  return { manifest: merged as unknown as PluginManifest, fields }
}

/**
 * 按层组合出一个 profile 的最终装配。
 *
 * 规则：
 *  1. 按 `layers` 顺序扁平化；
 *  2. 同 `id` 的条目被后层覆盖（`config` 深合并，其余字段替换）；
 *  3. `disabled: true` 的条目从装配中去掉，但**记入报告**；
 *  4. 覆盖链记录到 `overrides`，配置被谁改过必须可查。
 *
 * 为什么禁用要记入报告：静默消失和静默丢弃同样是危险模式——
 * 用户会以为插件在跑，实际它没被装配。
 */
export function composeProfile(profile: BioProfile): CompositionResult {
  const byId = new Map<string, PluginManifest>()
  const overrides: ProfileOverride[] = []
  const disabled: ProfileDisabled[] = []
  const disabledIds = new Set<string>()

  for (const layer of profile.layers) {
    for (const manifest of layer.manifests) {
      const previous = byId.get(manifest.id)
      if (previous === undefined) {
        byId.set(manifest.id, manifest)
      } else {
        const { manifest: merged, fields } = mergeManifest(previous, manifest)
        byId.set(manifest.id, merged)
        overrides.push({ id: manifest.id, layerId: layer.layerId, fields })
      }

      // 后层的 disabled 决定覆盖前层
      if (manifest.disabled === true) {
        disabledIds.add(manifest.id)
        if (!disabled.some((entry) => entry.id === manifest.id)) {
          disabled.push({ id: manifest.id, layerId: layer.layerId })
        }
      } else if (manifest.disabled === false) {
        // 显式重新启用
        disabledIds.delete(manifest.id)
        const index = disabled.findIndex((entry) => entry.id === manifest.id)
        if (index >= 0) disabled.splice(index, 1)
      }
    }
  }

  const manifests: PluginManifest[] = []
  for (const [id, manifest] of byId) {
    if (disabledIds.has(id)) continue
    manifests.push(manifest)
  }

  return { manifests, overrides, disabled }
}

/**
 * 取一条目最终来自哪一层。
 *
 * 供调试与"这个插件的配置是谁定的"这类问题使用。
 */
export function originOfLayer(profile: BioProfile, id: string): string | undefined {
  let origin: string | undefined
  for (const layer of profile.layers) {
    if (layer.manifests.some((manifest) => manifest.id === id)) origin = layer.layerId
  }
  return origin
}
