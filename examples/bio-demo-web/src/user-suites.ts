/**
 * `bio-demo-web` 服务端外部套件目录发现与动态 Profile 合并（ADR-0071 M1）。
 */

import type { BioProfile } from '@building-in-one/bio-core'
import {
  composeInstalledSuiteProfiles,
  resolveDefaultSuitesDir,
  resolvePluginEntry,
  scanSuiteBundles,
  type ComposedSuiteEntry,
  type DiscoveredSuiteBundle,
  type SuiteBundleScanError,
} from '@building-in-one/bio-host'

export interface InstalledSuitesState {
  readonly suitesDir: string
  readonly exists: boolean
  readonly suites: readonly DiscoveredSuiteBundle[]
  readonly profiles: readonly BioProfile[]
  readonly entries: readonly ComposedSuiteEntry[]
  readonly errors: readonly SuiteBundleScanError[]
  readonly warnings: readonly string[]
}

export function loadInstalledSuites(options: {
  readonly suitesDir?: string
  readonly extraPluginRoots?: readonly string[]
  readonly builtInProfileIds?: ReadonlySet<string>
  readonly bioVersion?: string
  readonly warn?: (message: string) => void
}): InstalledSuitesState {
  const suitesDir = options.suitesDir ?? resolveDefaultSuitesDir()
  const scan = scanSuiteBundles(suitesDir, {
    ...(options.extraPluginRoots !== undefined ? { extraPluginRoots: options.extraPluginRoots } : {}),
  })
  const warnings: string[] = []
  for (const err of scan.errors) {
    const label = err.id ? `${err.id}（${err.location}）` : err.location
    const message = `外部套件 ${label} 已跳过：${err.reason}`
    warnings.push(message)
    options.warn?.(message)
  }

  const composed = composeInstalledSuiteProfiles(scan.suites, {
    ...(options.builtInProfileIds !== undefined
      ? { builtInProfileIds: options.builtInProfileIds }
      : {}),
    ...(options.bioVersion !== undefined ? { bioVersion: options.bioVersion } : {}),
    warn: (message) => {
      warnings.push(message)
      options.warn?.(message)
    },
  })

  return {
    suitesDir: scan.suitesDir,
    exists: scan.exists,
    suites: scan.suites,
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

export function mergeProfilesWithInstalledSuites(
  builtInProfiles: readonly BioProfile[],
  installedProfiles: readonly BioProfile[],
): readonly BioProfile[] {
  if (installedProfiles.length === 0) return builtInProfiles
  const seen = new Set(builtInProfiles.map((p) => p.id))
  const merged = [...builtInProfiles]
  for (const profile of installedProfiles) {
    if (seen.has(profile.id)) continue
    seen.add(profile.id)
    merged.push(profile)
  }
  return merged
}
