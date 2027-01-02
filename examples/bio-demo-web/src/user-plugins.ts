/**
 * `bio-demo-web` 服务端外部用户插件发现、profile 组合与静态资源安全解析（Phase 2）。
 */

import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, join, normalize, relative, resolve } from 'node:path'

import type { BioProfile } from '@building-in-one/bio-core'
import {
  mergeUserPluginsIntoProfile,
  resolveDefaultPluginsDir,
  scanUserPlugins,
  type DiscoveredUserPlugin,
  type ScanUserPluginsResult,
  type UserPluginScanError,
} from '@building-in-one/bio-host'

export interface ExternalUserPluginsState {
  readonly pluginsDir: string
  readonly exists: boolean
  readonly plugins: readonly DiscoveredUserPlugin[]
  readonly errors: readonly UserPluginScanError[]
  readonly warnings: readonly string[]
}

/** 启动阶段扫描外部用户插件目录，把损坏清单转成告警而不阻断启动。 */
export function loadExternalUserPlugins(options?: {
  readonly pluginsDir?: string
  readonly warn?: (message: string) => void
}): ExternalUserPluginsState {
  const pluginsDir = options?.pluginsDir ?? resolveDefaultPluginsDir()
  const scan: ScanUserPluginsResult = scanUserPlugins(pluginsDir)
  const warnings: string[] = []
  for (const err of scan.errors) {
    const label = err.id ? `${err.id}（${err.location}）` : err.location
    const msg = `外部插件 ${label} 已跳过：${err.reason}`
    warnings.push(msg)
    options?.warn?.(msg)
  }
  return {
    pluginsDir: scan.pluginsDir,
    exists: scan.exists,
    plugins: scan.plugins,
    errors: scan.errors,
    warnings,
  }
}

/** 把扫描到的外部用户插件合并到基础 profile（不覆盖同名内置插件）。 */
export function composeProfileWithUserPlugins(
  baseProfile: BioProfile,
  discovered: readonly DiscoveredUserPlugin[],
  warn?: (message: string) => void,
): BioProfile {
  return mergeUserPluginsIntoProfile(baseProfile, discovered, warn ? { warn } : {}).profile
}

/** 提取合并后实际位于 `user-plugins` 层的外部插件 id 集合（排除与内置冲突被跳过者）。 */
export function userPluginIdsInProfile(profile: BioProfile): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const layer of profile.layers) {
    if (layer.layerId !== 'user-plugins') continue
    for (const manifest of layer.manifests) {
      ids.add(manifest.id)
    }
  }
  return ids
}

/**
 * 解析 `/plugins/<id>/<path>` 客户端静态文件，拒绝 `..` 与越出 `clientDir` 的软链接。
 */
export function resolveSafePluginStaticFile(
  clientDir: string,
  encodedRelativePath: string,
): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(encodedRelativePath)
  } catch {
    return null
  }
  if (!decoded || decoded.includes('\0') || decoded.includes('..')) {
    return null
  }
  const normalizedRel = normalize(decoded).replace(/^[/\\]+/, '')
  if (normalizedRel === '' || normalizedRel.startsWith('..') || isAbsolute(normalizedRel)) {
    return null
  }
  const candidate = resolve(join(clientDir, normalizedRel))
  const resolvedBase = resolve(clientDir)
  const relCheck = relative(resolvedBase, candidate)
  if (relCheck === '' || relCheck.startsWith('..') || isAbsolute(relCheck)) {
    return null
  }
  if (existsSync(candidate) && existsSync(resolvedBase)) {
    const realBase = realpathSync(resolvedBase)
    const realCandidate = realpathSync(candidate)
    const realRel = relative(realBase, realCandidate)
    if (realRel === '' || realRel.startsWith('..') || isAbsolute(realRel)) {
      return null
    }
  }
  return candidate
}
