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

/** 套件移除前的回退可用性判断输入。 */
export interface SuiteRemovalEvaluationInput {
  /** 当前正在装配的 profile id；切换中/不可用时为 undefined。 */
  readonly activeProfileId: string | undefined
  /** 调用方要移除的标识（bundle id / 包名 / 安装目录名）；由调用方归一化到 profile id。 */
  readonly removingProfileId: string
  readonly builtInProfileIds: readonly string[]
  readonly installedProfileIds: readonly string[]
}

export type SuiteRemovalEvaluation =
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
 * 判断「移除已安装套件」是否会清空全部可运行 profile。
 *
 * 只拦截一种状态：目标套件就是当前激活 profile，且把它从已安装套件里去掉后
 * 既不剩其它已安装 profile，也没有可运行的内置 profile 可回退。其它移除路径
 * （非激活套件、存在回退 profile）保持原行为。
 *
 * 这是**纯函数**：服务端在调用卸载前把当前运行时/扫描结果喂进来，测试直接
 * 钉住「唯一激活套件不可移除」的决策，不必启动子进程。
 */
export function evaluateSuiteRemoval(input: SuiteRemovalEvaluationInput): SuiteRemovalEvaluation {
  const remainingInstalled = uniqueStrings(
    input.installedProfileIds.filter((id) => id !== input.removingProfileId),
  )
  const fallbackProfileIds = uniqueStrings([
    ...input.builtInProfileIds,
    ...remainingInstalled,
  ])

  // 非激活套件、非已安装标识（由 removeUserPlugin 自己报 not-found）都不改变
  // 当前 profile 的可用性：不在这里越权拦截。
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
      `不能移除当前激活的套件「${input.removingProfileId}」：移除后没有任何可用的 profile ` +
      '（其它已安装套件或内置 profile）可回退，当前运行时会在下次重启时失效。' +
      '请先安装并切换到另一个套件（例如 @building-in-one/bio-suite-struct），再移除本套件。',
  }
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values)]
}
