/**
 * 外部 Bundle 目录扫描、清单校验与动态 Profile 合成（ADR-0071 M1）。
 *
 * 默认目录约定：
 * - 环境变量 `BIO_BUNDLES_DIR` 优先；
 * - Windows：`%APPDATA%\BiO\bundles`；
 * - Linux / macOS：`~/.bio/bundles`。
 *
 * 支持两种 Bundle 存放形态：
 * 1. npm 安装包：`<bundlesDir>/node_modules/<pkg>`（或 `@scope/<pkg>`）；
 * 2. 解包 / 本地目录：`<bundlesDir>/<dir>`。
 *
 * 两种形态均可读取根目录 `bundle.json` 或 `package.json#bioBundle`。
 */

import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  composeBundles,
  validateBioBundle,
  type BioBundleLock,
  type BioBundleManifest,
} from '@building-in-one/bio-bundle'
import { satisfies, type BioProfile, type PluginManifest, type ProfileLayer } from '@building-in-one/bio-core'

import { resolvePluginClient, resolvePluginEntry } from './manifest.ts'
import {
  isExistingFile,
  isRecord,
  parsePackageJsonMeta,
  readJsonFile,
  resolveContainedEntry,
  resolveEnvOrAppDir,
  scanPackageOrDropinDir,
} from './package-scan-utils.ts'
import { CONTRACT_VERSION } from './services.ts'
import type { UserPluginSource } from './user-plugins.ts'

/** 覆盖默认外部 Bundle 目录的环境变量名。 */
export const BIO_BUNDLES_DIR_ENV = 'BIO_BUNDLES_DIR'

/** Bundle 清单文件名。 */
export const BUNDLE_FILE = 'bundle.json'

/** 允许在外部安装后自声明 `publisher.official: true` 的官方 npm 作用域前缀。 */
export const OFFICIAL_BUNDLE_PACKAGE_SCOPE = '@building-in-one/'

export interface BundleSummaryManifest {
  readonly id: string
  readonly name: string
  readonly trustLevel: 'official' | 'community'
}

export interface DiscoveredBundle {
  readonly manifest: BundleSummaryManifest
  readonly bundle: BioBundleManifest
  readonly source: UserPluginSource
  readonly officialVerified: boolean
  readonly rootDir: string
  readonly packageName?: string
  readonly version?: string
  readonly description?: string
}

export interface BundleScanError {
  readonly location: string
  readonly id?: string
  readonly reason: string
}

export interface ScanBundlesOptions {
  readonly extraPluginRoots?: readonly string[]
}

export interface ScanBundlesResult {
  readonly bundlesDir: string
  readonly exists: boolean
  readonly bundles: readonly DiscoveredBundle[]
  readonly errors: readonly BundleScanError[]
}

export interface ComposedBundleEntry {
  readonly profile: BioProfile
  readonly lock: BioBundleLock
  /** 外部安装的 Base Bundle；叠加到内置 base 时缺省（此时看 {@link builtInBase}）。 */
  readonly baseBundle?: DiscoveredBundle
  /**
   * 内置 base 的清单（ADR-0085）：当 addon 的 `extends` 命中内置 profile 时，
   * 宿主用内置 base 的合成清单与已安装 addon 走同一条 `composeBundles` 路径。
   */
  readonly builtInBase?: BioBundleManifest
  readonly addons: readonly DiscoveredBundle[]
}

export interface ComposeInstalledBundlesOptions {
  readonly builtInProfileIds?: ReadonlySet<string>
  /**
   * 内置 base profile 的合成清单（ADR-0085）。调用方把内置 profile 的 layers
   * 配上官方的 bundle 元数据（id/name/version）传入；只有存在匹配 addon 时
   * 才会为它产出叠加后的 profile，否则内置 profile 保持原样。
   */
  readonly builtInBases?: readonly BioBundleManifest[]
  readonly bioVersion?: string
  readonly warn?: (message: string) => void
}

export interface ComposeInstalledBundlesResult {
  readonly profiles: readonly BioProfile[]
  readonly entries: readonly ComposedBundleEntry[]
  readonly warnings: readonly string[]
}

export function resolveDefaultBundlesDir(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  return resolveEnvOrAppDir(BIO_BUNDLES_DIR_ENV, 'bundles', platform, env, home)
}

function isRelativeOrDotEntry(rawEntry: string, packageName: string | undefined): boolean {
  return (
    rawEntry === '.' ||
    rawEntry.startsWith('./') ||
    rawEntry.startsWith('../') ||
    (packageName !== undefined && rawEntry === packageName)
  )
}

function resolveBundleManifestEntries(
  bundle: BioBundleManifest,
  realRoot: string,
  bundlesDir: string,
  packageName: string | undefined,
  hasPackageJson: boolean,
  officialVerified: boolean,
  extraPluginRoots: readonly string[],
): { ok: true; bundle: BioBundleManifest } | { ok: false; reason: string } {
  const pluginRoots = [realRoot, bundlesDir, ...extraPluginRoots]
  const resolvedLayers: ProfileLayer[] = []

  for (const layer of bundle.layers) {
    const resolvedManifests: PluginManifest[] = []
    for (const manifest of layer.manifests) {
      if (!officialVerified && manifest.trustLevel === 'official') {
        return {
          ok: false,
          reason: `非官方 Bundle ${bundle.id} 的插件 ${manifest.id} 不允许声明 trustLevel: "official"`,
        }
      }
      if (manifest.sdkRange && !satisfies(CONTRACT_VERSION, manifest.sdkRange)) {
        return {
          ok: false,
          reason: `插件 ${manifest.id} 契约版本要求 ${manifest.sdkRange} 与宿主 ${CONTRACT_VERSION} 不兼容`,
        }
      }

      let resolvedEntryUrl: string
      try {
        if (isRelativeOrDotEntry(manifest.entry, packageName)) {
          resolvedEntryUrl = resolveContainedEntry(
            manifest.entry,
            realRoot,
            packageName,
            hasPackageJson,
            'Bundle 内插件',
          )
        } else {
          resolvedEntryUrl = resolvePluginEntry(manifest.entry, pluginRoots)
        }
      } catch (error) {
        return {
          ok: false,
          reason: error instanceof Error ? error.message : String(error),
        }
      }

      const nextManifest: PluginManifest = {
        ...manifest,
        entry: resolvedEntryUrl,
        ...(officialVerified
          ? { trustLevel: manifest.trustLevel ?? 'official' }
          : { trustLevel: manifest.trustLevel ?? 'community' }),
      }

      if (nextManifest.client !== undefined) {
        try {
          const clientFile = resolvePluginClient(nextManifest, pluginRoots)
          if (clientFile === undefined || !isExistingFile(clientFile)) {
            return {
              ok: false,
              reason: `插件 ${manifest.id} 客户端模块不存在或不是文件：${nextManifest.client}`,
            }
          }
        } catch (error) {
          return {
            ok: false,
            reason: error instanceof Error ? error.message : String(error),
          }
        }
      }

      resolvedManifests.push(nextManifest)
    }
    resolvedLayers.push({
      ...layer,
      manifests: resolvedManifests,
    })
  }

  return {
    ok: true,
    bundle: {
      ...bundle,
      layers: resolvedLayers,
    },
  }
}

function inspectBundleDirectory(
  candidateDir: string,
  source: UserPluginSource,
  bundlesDir: string,
  extraPluginRoots: readonly string[],
): { entry?: DiscoveredBundle; error?: BundleScanError } | null {
  let realRoot: string
  try {
    realRoot = realpathSync(candidateDir)
    if (!lstatSync(realRoot).isDirectory()) return null
  } catch (error) {
    return {
      error: {
        location: candidateDir,
        reason: `无法访问 Bundle 目录：${error instanceof Error ? error.message : String(error)}`,
      },
    }
  }

  const standalonePath = join(realRoot, BUNDLE_FILE)
  const hasStandalone = isExistingFile(standalonePath)
  const pkgResult = parsePackageJsonMeta(realRoot)

  if (!hasStandalone && pkgResult.meta?.bioBundle === undefined) {
    if (source === 'user-dropin' && pkgResult.error !== undefined) {
      return { error: { location: realRoot, reason: pkgResult.error } }
    }
    return null
  }

  if (pkgResult.error !== undefined && !hasStandalone) {
    return { error: { location: realRoot, reason: pkgResult.error } }
  }

  let rawBundleUnknown: unknown
  if (hasStandalone) {
    const parsed = readJsonFile(standalonePath)
    if (!parsed.ok) {
      return {
        error: {
          location: realRoot,
          reason: `解析 ${BUNDLE_FILE} 失败：${parsed.error}`,
        },
      }
    }
    rawBundleUnknown = parsed.value
  } else {
    rawBundleUnknown = pkgResult.meta?.bioBundle
  }

  if (!isRecord(rawBundleUnknown)) {
    return {
      error: {
        location: realRoot,
        reason: `${hasStandalone ? BUNDLE_FILE : 'package.json#bioBundle'} 必须是 JSON 对象`,
      },
    }
  }

  const issues = validateBioBundle(rawBundleUnknown)
  if (issues.length > 0) {
    const rawId = typeof rawBundleUnknown['id'] === 'string' ? rawBundleUnknown['id'] : undefined
    return {
      error: {
        location: realRoot,
        ...(rawId !== undefined ? { id: rawId } : {}),
        reason: issues
          .map((issue) => `${issue.path || '根对象'}: ${issue.message}`)
          .join('；'),
      },
    }
  }

  const rawBundle = rawBundleUnknown as unknown as BioBundleManifest
  const pkgMeta = pkgResult.meta
  const officialVerified =
    source === 'user-package' &&
    pkgMeta?.name !== undefined &&
    pkgMeta.name.startsWith(OFFICIAL_BUNDLE_PACKAGE_SCOPE)

  if (rawBundle.publisher.official === true && !officialVerified) {
    return {
      error: {
        location: realRoot,
        id: rawBundle.id,
        reason: `非 ${OFFICIAL_BUNDLE_PACKAGE_SCOPE} npm Bundle 包不允许自声明 publisher.official: true`,
      },
    }
  }

  const hasPackageJson = isExistingFile(join(realRoot, 'package.json'))
  const resolved = resolveBundleManifestEntries(
    rawBundle,
    realRoot,
    bundlesDir,
    pkgMeta?.name,
    hasPackageJson,
    officialVerified,
    extraPluginRoots,
  )
  if (!resolved.ok) {
    return {
      error: {
        location: realRoot,
        id: rawBundle.id,
        reason: resolved.reason,
      },
    }
  }

  const bundle = resolved.bundle
  const resolvedDescription = pkgMeta?.description ?? bundle.description
  return {
    entry: {
      manifest: {
        id: bundle.id,
        name: bundle.name,
        trustLevel: bundle.publisher.official === true ? 'official' : 'community',
      },
      bundle,
      source,
      officialVerified,
      rootDir: realRoot,
      ...(pkgMeta?.name !== undefined ? { packageName: pkgMeta.name } : {}),
      ...(pkgMeta?.version !== undefined ? { version: pkgMeta.version } : { version: bundle.version }),
      ...(resolvedDescription !== undefined ? { description: resolvedDescription } : {}),
    },
  }
}

/** 扫描外部 Bundle 安装目录，损坏或越界的 Bundle 将被隔离到 `errors` 中。 */
export function scanBundles(
  bundlesDir: string = resolveDefaultBundlesDir(),
  options: ScanBundlesOptions = {},
): ScanBundlesResult {
  const extraRoots = options.extraPluginRoots ?? []
  const result = scanPackageOrDropinDir<DiscoveredBundle, BundleScanError>(
    bundlesDir,
    (candidateDir, source) =>
      inspectBundleDirectory(candidateDir, source, bundlesDir, extraRoots),
    (bundle) => bundle.bundle.id,
    (location, id) => ({
      location,
      id,
      reason: `外部 Bundle id "${id}" 重复，已忽略重复安装`,
    }),
  )
  return {
    bundlesDir: result.normalizedDir,
    exists: result.exists,
    bundles: result.entries,
    errors: result.errors,
  }
}

function addonExtendsTargetId(bundle: BioBundleManifest): string | undefined {
  if (bundle.extends === undefined) return undefined
  return typeof bundle.extends === 'string' ? bundle.extends : bundle.extends.bundle
}

/** 将已扫描到的 Bundle（Base + 匹配 Addon）合成为可直接供宿主切换的动态 `BioProfile` 列表。 */
export function composeInstalledBundleProfiles(
  bundles: readonly DiscoveredBundle[],
  options: ComposeInstalledBundlesOptions = {},
): ComposeInstalledBundlesResult {
  const warnings: string[] = []
  const emitWarn = (message: string): void => {
    warnings.push(message)
    options.warn?.(message)
  }

  const bases: DiscoveredBundle[] = []
  const addonsByTarget = new Map<string, DiscoveredBundle[]>()
  const baseIds = new Set<string>()

  for (const bundle of bundles) {
    if (bundle.bundle.kind === 'base') {
      if (options.builtInProfileIds?.has(bundle.bundle.id)) {
        emitWarn(
          `已安装 Bundle ${bundle.bundle.id}（${bundle.rootDir}）与内置工作台 id 冲突，已跳过。`,
        )
        continue
      }
      bases.push(bundle)
      baseIds.add(bundle.bundle.id)
    } else {
      const target = addonExtendsTargetId(bundle.bundle)
      if (!target) continue
      const bucket = addonsByTarget.get(target) ?? []
      bucket.push(bundle)
      addonsByTarget.set(target, bucket)
    }
  }

  const entries: ComposedBundleEntry[] = []
  const profiles: BioProfile[] = []

  for (const baseBundle of bases) {
    const matchingAddons = addonsByTarget.get(baseBundle.bundle.id) ?? []
    const composed = composeBundles({
      base: baseBundle.bundle,
      addons: matchingAddons.map((item) => item.bundle),
      ...(options.bioVersion !== undefined ? { bioVersion: options.bioVersion } : {}),
    })
    if (composed.profile === null || composed.lock === null) {
      const detail = composed.diagnostics.map((d) => d.message).join('；')
      emitWarn(`Bundle ${baseBundle.bundle.id} 组合失败，已跳过：${detail}`)
      continue
    }
    entries.push({
      profile: composed.profile,
      lock: composed.lock,
      baseBundle,
      addons: matchingAddons,
    })
    profiles.push(composed.profile)
  }

  // ADR-0085：addon 也可能扩展**内置** base（源码开发 / Headless / 单测没有外部
  // Base Bundle）。用调用方给的内置 base 合成清单走同一条 composeBundles；没有
  // 匹配 addon 时不产出条目，内置 profile 保持纯净。
  const builtInIdsProvided = new Set<string>()
  for (const baseBundle of options.builtInBases ?? []) {
    if (builtInIdsProvided.has(baseBundle.id)) continue
    builtInIdsProvided.add(baseBundle.id)
    const matchingAddons = addonsByTarget.get(baseBundle.id) ?? []
    if (matchingAddons.length === 0) continue
    const composed = composeBundles({
      base: baseBundle,
      addons: matchingAddons.map((item) => item.bundle),
      ...(options.bioVersion !== undefined ? { bioVersion: options.bioVersion } : {}),
    })
    if (composed.profile === null || composed.lock === null) {
      const detail = composed.diagnostics.map((d) => d.message).join('；')
      emitWarn(`内置 Base Bundle ${baseBundle.id} 叠加 addon 失败，已跳过：${detail}`)
      continue
    }
    entries.push({
      profile: composed.profile,
      lock: composed.lock,
      builtInBase: baseBundle,
      addons: matchingAddons,
    })
    profiles.push(composed.profile)
  }

  for (const [target, orphans] of addonsByTarget.entries()) {
    if (
      baseIds.has(target) ||
      builtInIdsProvided.has(target) ||
      options.builtInProfileIds?.has(target)
    ) {
      continue
    }
    for (const orphan of orphans) {
      emitWarn(
        `Addon Bundle ${orphan.bundle.id} 依赖的 Base Bundle "${target}" 尚未安装，已暂缓激活。`,
      )
    }
  }

  return { profiles, entries, warnings }
}
