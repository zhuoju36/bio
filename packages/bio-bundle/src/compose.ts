/**
 * bundle 组合：**base + addons → 一个 BioProfile + lock + 诊断**。
 *
 * 设计原则（与 `docs/bundle.md` 对应）：
 *
 *  1. **全有或全无**。任一条诊断即整体失败，返回 `profile: null`；
 *     不做"跳过坏 addon 接着装"的半装配——半装配的 profile 会让用户以为
 *     自己装上了某些能力，而 lock 又无法表达"缺了一块"。
 *  2. **官方与第三方同规则**。publisher.official/verified 只写进 lock 供展示，
 *     不参与排序、不授予权限、不自动放行 overrides。
 *  3. **顺序显式**。base layers 在前；addons 按 `order` 升序（默认 0）稳定排序，
 *     未声明 order 时按输入顺序。没有"官方优先"这种隐式规则。
 *  4. **覆盖是显式的**。addon 必须同时声明 `overrides`、拥有
 *     `profile.override` 权限，并提供一个**同 id 的 layer**；替换保持原位置。
 *  5. **确定性**。lock 不含时间戳，层/清单按装配顺序记录，capabilities 排序。
 */

import type { BioProfile, ProfileLayer } from '@building-in-one/bio-core'

import type {
  BioBundleComposeInput,
  BioBundleComposition,
  BioBundleDiagnostic,
  BioBundleLock,
  BioBundleLockBundle,
  BioBundleLockLayer,
  BioBundleManifest,
} from './types.ts'
import { parseSemver, satisfiesSemverRange } from './semver.ts'
import { PERMISSION_PROFILE_OVERRIDE, validateBioBundle } from './validate.ts'

/** 诊断上下文（可选字段显式允许 undefined，便于内部统一构造）。 */
interface DiagnosticContext {
  readonly bundle?: string | undefined
  readonly layer?: string | undefined
  readonly manifest?: string | undefined
}

/** 组合入口。不抛异常：所有问题都进 diagnostics。 */
export function composeBundles(input: BioBundleComposeInput): BioBundleComposition {
  const base = input.base
  const addons = input.addons ?? []
  const diagnostics: BioBundleDiagnostic[] = []

  // ── 1. 清单校验（坏数据不往下推断）────────────────────────────
  for (const manifest of [base, ...addons]) {
    for (const issue of validateBioBundle(manifest)) {
      diagnostics.push(
        makeDiagnostic(
          issue.code ?? 'bundle.invalid',
          `${bundleLabel(manifest)}清单不合法（${issue.path === '' ? '根对象' : issue.path}）：${issue.message}`,
          { bundle: bundleIdOf(manifest), manifest: issue.path === '' ? undefined : issue.path },
        ),
      )
    }
  }
  if (diagnostics.length > 0) return failedComposition(diagnostics)

  // ── 2. 角色、唯一性、顺序 ─────────────────────────────────────
  if (base.kind !== 'base') {
    diagnostics.push(
      makeDiagnostic(
        'bundle.base-kind',
        `base 的 kind 必须是 "base"，实际是 "${base.kind}"（base 不能扩展别的 bundle）。`,
        { bundle: base.id },
      ),
    )
  }

  addons.forEach((addon, index) => {
    if (addon.kind !== 'addon') {
      diagnostics.push(
        makeDiagnostic(
          'bundle.addon-kind',
          `addons[${index}]（${addon.id}）的 kind 必须是 "addon"，实际是 "${addon.kind}"。`,
          { bundle: addon.id },
        ),
      )
    }
  })

  const seenBundleIds = new Set<string>([base.id])
  for (const addon of addons) {
    if (seenBundleIds.has(addon.id)) {
      diagnostics.push(
        makeDiagnostic('bundle.duplicate-id', `bundle id 重复：${addon.id}。`, { bundle: addon.id }),
      )
    } else {
      seenBundleIds.add(addon.id)
    }
  }

  // 稳定排序：order 升序，order 相同保持输入顺序。publisher 不参与。
  const orderedAddons = addons
    .map((manifest, index) => ({ manifest, index }))
    .sort(
      (left, right) =>
        (left.manifest.order ?? 0) - (right.manifest.order ?? 0) || left.index - right.index,
    )
    .map((entry) => entry.manifest)

  // ── 3. 兼容范围（engines.bio）─────────────────────────────────
  const bioVersion = input.bioVersion
  if (bioVersion !== undefined) {
    if (parseSemver(bioVersion) === null) {
      diagnostics.push(
        makeDiagnostic(
          'engine.version-invalid',
          `bioVersion "${bioVersion}" 不是合法 semver，无法校验 engines.bio。`,
        ),
      )
    } else {
      for (const manifest of [base, ...orderedAddons]) {
        const range = manifest.engines?.bio
        if (range === undefined) continue
        if (!satisfiesSemverRange(bioVersion, range)) {
          diagnostics.push(
            makeDiagnostic(
              'engine.incompatible',
              `${manifest.id} 要求 BiO ${range}，当前 bioVersion=${bioVersion} 不满足。`,
              { bundle: manifest.id },
            ),
          )
        }
      }
    }
  }

  // ── 4. addon 的 extends 必须指向 base ─────────────────────────
  for (const addon of orderedAddons) {
    const extended = addon.extends
    if (extended === undefined) {
      diagnostics.push(
        makeDiagnostic(
          'bundle.extends-missing',
          `addon ${addon.id} 必须在 extends 里声明所扩展的 base（当前 base 是 ${base.id}）。`,
          { bundle: addon.id },
        ),
      )
      continue
    }
    const target = typeof extended === 'string' ? extended : extended.bundle
    if (target !== base.id) {
      diagnostics.push(
        makeDiagnostic(
          'bundle.extends-mismatch',
          `addon ${addon.id} 声明扩展 ${target}，但本次组合的 base 是 ${base.id}。`,
          { bundle: addon.id },
        ),
      )
      continue
    }
    if (typeof extended !== 'string' && extended.range !== undefined) {
      if (!satisfiesSemverRange(base.version, extended.range)) {
        diagnostics.push(
          makeDiagnostic(
            'bundle.extends-range',
            `addon ${addon.id} 要求 base 版本满足 ${extended.range}，实际 base ${base.id}@${base.version}。`,
            { bundle: addon.id },
          ),
        )
      }
    }
  }

  // ── 5. conflicts 两两检查（谁都可能声明互斥）──────────────────
  const allBundles = [base, ...orderedAddons]
  for (let leftIndex = 0; leftIndex < allBundles.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < allBundles.length; rightIndex += 1) {
      const left = allBundles[leftIndex]
      const right = allBundles[rightIndex]
      if (left === undefined || right === undefined) continue
      const leftConflicts = left.conflicts ?? []
      const rightConflicts = right.conflicts ?? []
      if (leftConflicts.includes(right.id) || rightConflicts.includes(left.id)) {
        diagnostics.push(
          makeDiagnostic(
            'bundle.conflict',
            `${left.id} 与 ${right.id} 声明互斥，不能同时装配。`,
            { bundle: right.id },
          ),
        )
      }
    }
  }

  if (diagnostics.length > 0) return failedComposition(diagnostics)

  // ── 6. 逐层装配（含显式覆盖）──────────────────────────────────
  const layers: ProfileLayer[] = base.layers.map((layer) => ({
    layerId: layer.layerId,
    manifests: [...layer.manifests],
  }))
  /** layer id → 提供它的 bundle id（覆盖后指向替换者）。 */
  const layerSources = new Map<string, string>()
  for (const layer of base.layers) layerSources.set(layer.layerId, base.id)

  const appliedAddons: BioBundleManifest[] = []
  for (const addon of orderedAddons) {
    const start = diagnostics.length
    const overrides = new Set(addon.overrides ?? [])
    const existingLayerIds = new Set(layers.map((layer) => layer.layerId))

    for (const target of overrides) {
      if (!existingLayerIds.has(target)) {
        diagnostics.push(
          makeDiagnostic(
            'override.unknown-layer',
            `addon ${addon.id} 的 overrides 指向不存在的 layer "${target}"：只能覆盖 base 或更早 addon 已提供的层。`,
            { bundle: addon.id, layer: target },
          ),
        )
      }
    }

    const providedLayerIds = new Set(addon.layers.map((layer) => layer.layerId))
    for (const target of overrides) {
      if (!providedLayerIds.has(target)) {
        diagnostics.push(
          makeDiagnostic(
            'override.layer-missing',
            `addon ${addon.id} 声明覆盖 layer "${target}"，但没有提供同 id 的 layer：覆盖必须显式替换。`,
            { bundle: addon.id, layer: target },
          ),
        )
      }
    }

    for (const layer of addon.layers) {
      if (overrides.has(layer.layerId)) continue
      if (existingLayerIds.has(layer.layerId)) {
        diagnostics.push(
          makeDiagnostic(
            'layer.duplicate',
            `addon ${addon.id} 的 layer "${layer.layerId}" 与已有 layer 重复；如需替换，必须声明 overrides 并拥有 "${PERMISSION_PROFILE_OVERRIDE}" 权限。`,
            { bundle: addon.id, layer: layer.layerId },
          ),
        )
      }
    }

    // 该 addon 有错就整条不应用（最终也会整体失败）；避免它的层污染后续诊断。
    if (diagnostics.length > start) continue

    for (const layer of addon.layers) {
      if (overrides.has(layer.layerId)) {
        const index = layers.findIndex((candidate) => candidate.layerId === layer.layerId)
        if (index >= 0) {
          layers[index] = { layerId: layer.layerId, manifests: [...layer.manifests] }
          layerSources.set(layer.layerId, addon.id)
        }
        continue
      }
      layers.push({ layerId: layer.layerId, manifests: [...layer.manifests] })
      layerSources.set(layer.layerId, addon.id)
    }
    appliedAddons.push(addon)
  }

  // ── 7. 跨层 manifest id 唯一 ──────────────────────────────────
  const manifestOwners = new Map<string, { bundle: string; layer: string }>()
  for (const layer of layers) {
    const owner = layerSources.get(layer.layerId) ?? base.id
    for (const manifest of layer.manifests) {
      if (manifestOwners.has(manifest.id)) {
        diagnostics.push(
          makeDiagnostic(
            'manifest.duplicate',
            `插件 manifest id "${manifest.id}" 重复（layer "${layer.layerId}"，来自 bundle ${owner}）：同一个插件只能装配一次。`,
            { bundle: owner, layer: layer.layerId, manifest: manifest.id },
          ),
        )
      } else {
        manifestOwners.set(manifest.id, { bundle: owner, layer: layer.layerId })
      }
    }
  }

  if (diagnostics.length > 0) return failedComposition(diagnostics)

  // ── 8. 产物：profile + 确定性 lock ────────────────────────────
  const profile: BioProfile = {
    id: base.id,
    name: base.name,
    ...(base.description === undefined ? {} : { description: base.description }),
    layers,
  }

  const capabilities: string[] = []
  for (const manifest of [base, ...appliedAddons]) {
    for (const capability of manifest.capabilities ?? []) {
      if (!capabilities.includes(capability)) capabilities.push(capability)
    }
  }

  const bundles: BioBundleLockBundle[] = [base, ...appliedAddons].map((manifest) => ({
    id: manifest.id,
    version: manifest.version,
    publisherId: manifest.publisher.id,
    kind: manifest.kind,
  }))

  const lockLayers: BioBundleLockLayer[] = layers.map((layer) => ({
    id: layer.layerId,
    providedBy: layerSources.get(layer.layerId) ?? base.id,
    manifests: layer.manifests.map((manifest) => manifest.id),
  }))

  const lock: BioBundleLock = {
    schemaVersion: 1,
    profileId: base.id,
    bundles,
    // 排序：与 addon 输入顺序无关，lock 只描述"装了什么"，不描述"怎么拼的"。
    // （层顺序仍按装配顺序保留，因为覆盖语义依赖顺序。）
    layers: lockLayers,
    capabilities: capabilities.toSorted(),
  }

  return {
    ok: true,
    profile,
    lock,
    diagnostics: [],
    applied: [base.id, ...appliedAddons.map((manifest) => manifest.id)],
  }
}

/** 失败结果：绝不返回半装配的 profile/lock。 */
function failedComposition(diagnostics: readonly BioBundleDiagnostic[]): BioBundleComposition {
  return { ok: false, profile: null, lock: null, diagnostics, applied: [] }
}

function makeDiagnostic(
  code: string,
  message: string,
  context: DiagnosticContext = {},
): BioBundleDiagnostic {
  return {
    code,
    message,
    ...(context.bundle === undefined ? {} : { bundle: context.bundle }),
    ...(context.layer === undefined ? {} : { layer: context.layer }),
    ...(context.manifest === undefined ? {} : { manifest: context.manifest }),
  }
}

function bundleLabel(manifest: BioBundleManifest): string {
  const id = bundleIdOf(manifest)
  return id === undefined ? 'bundle ' : `bundle ${id}：`
}

function bundleIdOf(manifest: BioBundleManifest): string | undefined {
  const id: unknown = manifest.id
  return typeof id === 'string' && id.trim() !== '' ? id : undefined
}
