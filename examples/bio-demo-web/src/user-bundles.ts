/**
 * `bio-demo-web` 服务端外部安装包目录发现与动态配置合并（ADR-0071 M1）。
 */

import type { BioBundleManifest } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-core'
import {
  composeInstalledBundleProfiles,
  resolveDefaultBundlesDir,
  resolvePluginEntry,
  scanBundles,
  type ComposedBundleEntry,
  type DiscoveredBundle,
  type BundleScanError,
} from '@building-in-one/bio-host'

export interface InstalledBundlesState {
  readonly bundlesDir: string
  readonly exists: boolean
  readonly bundles: readonly DiscoveredBundle[]
  readonly profiles: readonly BioProfile[]
  readonly entries: readonly ComposedBundleEntry[]
  readonly errors: readonly BundleScanError[]
  readonly warnings: readonly string[]
}


/**
 * 把内置配置的 layers 配成合成清单（ADR-0085），供外部 addon `extends`
 * 匹配。版本用宿主版本：内置配置随宿主发布，扩展包的 `extends.range`
 * 校验 base 版本时看到的就是宿主版本。
 */
export function builtInBaseBundlesOf(
  profiles: readonly BioProfile[],
  version: string,
): readonly BioBundleManifest[] {
  return profiles.map((profile) => ({
    schemaVersion: 1 as const,
    kind: 'base' as const,
    id: profile.id,
    name: profile.name,
    ...(profile.description === undefined ? {} : { description: profile.description }),
    version,
    publisher: { id: 'bio', official: true, verified: true },
    layers: profile.layers,
    capabilities: [
      ...new Set(
        profile.layers.flatMap((layer) =>
          layer.manifests.flatMap((manifest) => manifest.capabilities ?? []),
        ),
      ),
    ],
  }))
}

export function loadInstalledBundles(options: {
  readonly bundlesDir?: string
  readonly extraPluginRoots?: readonly string[]
  readonly builtInProfileIds?: ReadonlySet<string>
  /** 内置 base 配置的合成清单（ADR-0085）：扩展包可叠加到内置 base。 */
  readonly builtInBases?: readonly BioBundleManifest[]
  readonly bioVersion?: string
  readonly warn?: (message: string) => void
}): InstalledBundlesState {
  const bundlesDir = options.bundlesDir ?? resolveDefaultBundlesDir()
  const scan = scanBundles(bundlesDir, {
    ...(options.extraPluginRoots !== undefined ? { extraPluginRoots: options.extraPluginRoots } : {}),
  })
  const warnings: string[] = []
  for (const err of scan.errors) {
    const label = err.id ? `${err.id}（${err.location}）` : err.location
    const message = `外部安装包 ${label} 已跳过：${err.reason}`
    warnings.push(message)
    options.warn?.(message)
  }

  const composed = composeInstalledBundleProfiles(scan.bundles, {
    ...(options.builtInProfileIds !== undefined
      ? { builtInProfileIds: options.builtInProfileIds }
      : {}),
    ...(options.builtInBases !== undefined ? { builtInBases: options.builtInBases } : {}),
    ...(options.bioVersion !== undefined ? { bioVersion: options.bioVersion } : {}),
    warn: (message) => {
      warnings.push(message)
      options.warn?.(message)
    },
  })

  return {
    bundlesDir: scan.bundlesDir,
    exists: scan.exists,
    bundles: scan.bundles,
    profiles: composed.profiles,
    entries: composed.entries,
    errors: scan.errors,
    warnings,
  }
}

export function filterRunnableBuiltInProfiles(
  builtInProfiles: readonly BioProfile[],
  pluginRoots: readonly string[],
): readonly BioProfile[] {
  if (pluginRoots.length === 0) return []
  return builtInProfiles.filter((profile) => {
    for (const layer of profile.layers) {
      for (const manifest of layer.manifests) {
        try {
          resolvePluginEntry(manifest.entry, pluginRoots)
        } catch {
          return false
        }
      }
    }
    return true
  })
}

export function mergeProfilesWithInstalledBundles(
  builtInProfiles: readonly BioProfile[],
  installedProfiles: readonly BioProfile[],
): readonly BioProfile[] {
  if (installedProfiles.length === 0) return builtInProfiles
  const installedById = new Map(installedProfiles.map((profile) => [profile.id, profile]))
  // ADR-0085：叠加到内置 base 的扩展包产出与内置配置同 id 的合成配置。
  // 它不是"用外部安装包遮蔽内置"——没有扩展包时组合器根本不会产出该 id；所以
  // 同 id 时用叠加后的配置替换内置 base，卸载扩展包后自然回到纯净内置版。
  const merged = builtInProfiles.map((profile) => installedById.get(profile.id) ?? profile)
  const seen = new Set(builtInProfiles.map((profile) => profile.id))
  for (const profile of installedProfiles) {
    if (seen.has(profile.id)) continue
    seen.add(profile.id)
    merged.push(profile)
  }
  return merged
}

/** Bundle 移除前的回退可用性判断输入。 */
export interface BundleRemovalEvaluationInput {
  /** 当前正在装配的 profile id；切换中/不可用时为 undefined。 */
  readonly activeProfileId: string | undefined
  /** 调用方要移除的标识（bundle id / 包名 / 安装目录名）；由调用方归一化到 profile id。 */
  readonly removingProfileId: string
  readonly builtInProfileIds: readonly string[]
  readonly installedProfileIds: readonly string[]
}

export type BundleRemovalEvaluation =
  | {
      readonly ok: true
      readonly fallbackProfileIds: readonly string[]
    }
  | {
      readonly ok: false
      readonly code: 'last-active-profile'
      readonly message: string
      readonly fallbackProfileIds: readonly string[]
    }

/**
 * 判断「移除已安装的安装包」是否会清空全部可运行配置。
 *
 * 只拦截一种状态：目标安装包就是当前激活配置，且把它从已安装的安装包里去掉后
 * 既不剩其它已安装配置，也没有可运行的内置配置可回退。其它移除路径
 * （非激活安装包、存在回退配置）保持原行为。
 *
 * 这是**纯函数**：服务端在调用卸载前把当前运行时/扫描结果喂进来，测试直接
 * 钉住「唯一激活安装包不可移除」的决策，不必启动子进程。
 */
export function evaluateBundleRemoval(input: BundleRemovalEvaluationInput): BundleRemovalEvaluation {
  const remainingInstalled = uniqueStrings(
    input.installedProfileIds.filter((id) => id !== input.removingProfileId),
  )
  const fallbackProfileIds = uniqueStrings([
    ...input.builtInProfileIds,
    ...remainingInstalled,
  ])

  // 非激活安装包、非已安装标识（由 removeUserPlugin 自己报 not-found）都不改变
  // 当前配置的可用性：不在这里越权拦截。
  if (
    input.activeProfileId === undefined ||
    input.removingProfileId !== input.activeProfileId ||
    !input.installedProfileIds.includes(input.removingProfileId)
  ) {
    return { ok: true, fallbackProfileIds }
  }

  if (fallbackProfileIds.length > 0) {
    return { ok: true, fallbackProfileIds }
  }

  return {
    ok: false,
    code: 'last-active-profile',
    fallbackProfileIds,
    message:
      `不能移除当前激活的安装包「${input.removingProfileId}」：移除后没有任何可用的配置 ` +
      '（其它已安装的安装包或内置配置）可回退，当前运行时会在下次重启时失效。' +
      '请先安装另一个基础包并切换到对应配置（例如 @building-in-one/bio-bundle-struct），再移除此安装包。',
  }
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values)]
}
