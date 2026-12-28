/**
 * 外部专业套件目录扫描、清单校验与动态 Profile 合成（ADR-0071 M1）。
 *
 * 默认目录约定：
 * - 环境变量 `BIO_SUITES_DIR` 优先；
 * - Windows：`%APPDATA%\BiO\suites`；
 * - Linux / macOS：`~/.bio/suites`。
 *
 * 支持两种套件存放形态：
 * 1. npm 安装包：`<suitesDir>/node_modules/<pkg>`（或 `@scope/<pkg>`）；
 * 2. 解包 / 本地目录：`<suitesDir>/<dir>`。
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

/** 覆盖默认外部套件目录的环境变量名。 */
export const BIO_SUITES_DIR_ENV = 'BIO_SUITES_DIR'

/** 独立套件 bundle 清单文件名。 */
export const SUITE_BUNDLE_FILE = 'bundle.json'

/** 允许在外部安装后自声明 `publisher.official: true` 的官方 npm 作用域前缀。 */
export const OFFICIAL_SUITE_PACKAGE_SCOPE = '@building-in-one/'

export interface SuiteBundleSummaryManifest {
  readonly id: string
  readonly name: string
  readonly trustLevel: 'official' | 'community'
}

export interface DiscoveredSuiteBundle {
  readonly manifest: SuiteBundleSummaryManifest
  readonly bundle: BioBundleManifest
  readonly source: UserPluginSource
  readonly officialVerified: boolean
  readonly rootDir: string
  readonly packageName?: string
  readonly version?: string
  readonly description?: string
}

export interface SuiteBundleScanError {
  readonly location: string
  readonly id?: string
  readonly reason: string
}

export interface ScanSuiteBundlesOptions {
  readonly extraPluginRoots?: readonly string[]
}

export interface ScanSuiteBundlesResult {
  readonly suitesDir: string
  readonly exists: boolean
  readonly suites: readonly DiscoveredSuiteBundle[]
  readonly errors: readonly SuiteBundleScanError[]
}

export interface ComposedSuiteEntry {
  readonly profile: BioProfile
  readonly lock: BioBundleLock
  /** 外部安装的 base；叠加到内置 base 时缺省（此时看 {@link builtInBase}）。 */
  readonly baseSuite?: DiscoveredSuiteBundle
  /**
   * 内置 base 的清单（ADR-0085）：当 addon 的 `extends` 命中内置 profile 时，
   * 宿主用内置 base 的合成清单与已安装 addon 走同一条 `composeBundles` 路径。
   */
  readonly builtInBase?: BioBundleManifest
  readonly addons: readonly DiscoveredSuiteBundle[]
}

export interface ComposeInstalledSuitesOptions {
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

export interface ComposeInstalledSuitesResult {
  readonly profiles: readonly BioProfile[]
  readonly entries: readonly ComposedSuiteEntry[]
  readonly warnings: readonly string[]
}

export function resolveDefaultSuitesDir(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  return resolveEnvOrAppDir(BIO_SUITES_DIR_ENV, 'suites', platform, env, home)
}

function isRelativeOrDotEntry(rawEntry: string, packageName: string | undefined): boolean {
  return (
    rawEntry === '.' ||
    rawEntry.startsWith('./') ||
    rawEntry.startsWith('../') ||
    (packageName !== undefined && rawEntry === packageName)
  )
}

function resolveSuiteManifestEntries(
  bundle: BioBundleManifest,
  realRoot: string,
  suitesDir: string,
  packageName: string | undefined,
  hasPackageJson: boolean,
  officialVerified: boolean,
  extraPluginRoots: readonly string[],
): { ok: true; bundle: BioBundleManifest } | { ok: false; reason: string } {
  const pluginRoots = [realRoot, suitesDir, ...extraPluginRoots]
  const resolvedLayers: ProfileLayer[] = []

  for (const layer of bundle.layers) {
    const resolvedManifests: PluginManifest[] = []
    for (const manifest of layer.manifests) {
      if (!officialVerified && manifest.trustLevel === 'official') {
        return {
          ok: false,
          reason: `非官方套件 ${bundle.id} 的插件 ${manifest.id} 不允许声明 trustLevel: "official"`,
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
            '套件插件',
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

function inspectSuiteDirectory(
  candidateDir: string,
  source: UserPluginSource,
  suitesDir: string,
  extraPluginRoots: readonly string[],
): { entry?: DiscoveredSuiteBundle; error?: SuiteBundleScanError } | null {
  let realRoot: string
  try {
    realRoot = realpathSync(candidateDir)
    if (!lstatSync(realRoot).isDirectory()) return null
  } catch (error) {
    return {
      error: {
        location: candidateDir,
        reason: `无法访问套件目录：${error instanceof Error ? error.message : String(error)}`,
      },
    }
  }

  const standalonePath = join(realRoot, SUITE_BUNDLE_FILE)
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
          reason: `解析 ${SUITE_BUNDLE_FILE} 失败：${parsed.error}`,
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
        reason: `${hasStandalone ? SUITE_BUNDLE_FILE : 'package.json#bioBundle'} 必须是 JSON 对象`,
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
    pkgMeta.name.startsWith(OFFICIAL_SUITE_PACKAGE_SCOPE)

  if (rawBundle.publisher.official === true && !officialVerified) {
    return {
      error: {
        location: realRoot,
        id: rawBundle.id,
        reason: `非 ${OFFICIAL_SUITE_PACKAGE_SCOPE} npm 套件包不允许自声明 publisher.official: true`,
      },
    }
  }

  const hasPackageJson = isExistingFile(join(realRoot, 'package.json'))
  const resolved = resolveSuiteManifestEntries(
    rawBundle,
    realRoot,
    suitesDir,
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

/** 扫描外部套件安装目录，损坏或越界的套件将被隔离到 `errors` 中。 */
export function scanSuiteBundles(
  suitesDir: string = resolveDefaultSuitesDir(),
  options: ScanSuiteBundlesOptions = {},
): ScanSuiteBundlesResult {
  const extraRoots = options.extraPluginRoots ?? []
  const result = scanPackageOrDropinDir<DiscoveredSuiteBundle, SuiteBundleScanError>(
    suitesDir,
    (candidateDir, source) =>
      inspectSuiteDirectory(candidateDir, source, suitesDir, extraRoots),
    (suite) => suite.bundle.id,
    (location, id) => ({
      location,
      id,
      reason: `外部套件 id "${id}" 重复，已忽略重复安装`,
    }),
  )
  return {
    suitesDir: result.normalizedDir,
    exists: result.exists,
    suites: result.entries,
    errors: result.errors,
  }
}

function addonExtendsTargetId(bundle: BioBundleManifest): string | undefined {
  if (bundle.extends === undefined) return undefined
  return typeof bundle.extends === 'string' ? bundle.extends : bundle.extends.bundle
}

/** 将已扫描到的独立套件（base + 匹配 addon）合成为可直接供宿主切换的动态 `BioProfile` 列表。 */
export function composeInstalledSuiteProfiles(
  suites: readonly DiscoveredSuiteBundle[],
  options: ComposeInstalledSuitesOptions = {},
): ComposeInstalledSuitesResult {
  const warnings: string[] = []
  const emitWarn = (message: string): void => {
    warnings.push(message)
    options.warn?.(message)
  }

  const bases: DiscoveredSuiteBundle[] = []
  const addonsByTarget = new Map<string, DiscoveredSuiteBundle[]>()
  const baseIds = new Set<string>()

  for (const suite of suites) {
    if (suite.bundle.kind === 'base') {
      if (options.builtInProfileIds?.has(suite.bundle.id)) {
        emitWarn(
          `已安装套件 ${suite.bundle.id}（${suite.rootDir}）与内置工作台 id 冲突，已跳过。`,
        )
        continue
      }
      bases.push(suite)
      baseIds.add(suite.bundle.id)
    } else {
      const target = addonExtendsTargetId(suite.bundle)
      if (!target) continue
      const bucket = addonsByTarget.get(target) ?? []
      bucket.push(suite)
      addonsByTarget.set(target, bucket)
    }
  }

  const entries: ComposedSuiteEntry[] = []
  const profiles: BioProfile[] = []

  for (const baseSuite of bases) {
    const matchingAddons = addonsByTarget.get(baseSuite.bundle.id) ?? []
    const composed = composeBundles({
      base: baseSuite.bundle,
      addons: matchingAddons.map((item) => item.bundle),
      ...(options.bioVersion !== undefined ? { bioVersion: options.bioVersion } : {}),
    })
    if (composed.profile === null || composed.lock === null) {
      const detail = composed.diagnostics.map((d) => d.message).join('；')
      emitWarn(`套件 ${baseSuite.bundle.id} 组合失败，已跳过：${detail}`)
      continue
    }
    entries.push({
      profile: composed.profile,
      lock: composed.lock,
      baseSuite,
      addons: matchingAddons,
    })
    profiles.push(composed.profile)
  }

  // ADR-0085：addon 也可能扩展**内置** base（源码开发 / Headless / 单测没有外部
  // base 套件）。用调用方给的内置 base 合成清单走同一条 composeBundles；没有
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
      emitWarn(`内置套件 ${baseBundle.id} 叠加 addon 失败，已跳过：${detail}`)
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
        `Addon 套件 ${orphan.bundle.id} 依赖的基础套件 "${target}" 尚未安装，已暂缓激活。`,
      )
    }
  }

  return { profiles, entries, warnings }
}
