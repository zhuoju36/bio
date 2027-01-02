/**
 * 外部用户插件目录扫描、清单校验与 profile 合并（Phase 2）。
 *
 * 默认目录约定（与 `bio-cli` 用户数据目录 `~/.bio/data` 对齐）：
 * - 环境变量 `BIO_PLUGINS_DIR` 优先；
 * - Windows：`%APPDATA%\BiO\plugins`（无 APPDATA 时退回 `%HOME%\AppData\Roaming\BiO\plugins`）；
 * - Linux / macOS：`~/.bio/plugins`。
 *
 * 支持两种插件存放形态：
 * 1. npm 安装包：`<pluginsDir>/node_modules/<pkg>`（或 `@scope/<pkg>`）；
 * 2. 解包 / 本地目录：`<pluginsDir>/<dir>`。
 *
 * 两种形态均可使用独立的 `bio.plugin.json`，或在 `package.json` 的
 * `"bioPlugin"` 字段中声明 `PluginManifest`（若省略 `entry`，默认取 `"."`）。
 */

import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'

import type { BioProfile, PluginManifest } from '@building-in-one/bio-core'
import { satisfies } from '@building-in-one/bio-core'

import { validateManifest } from './manifest.ts'
import {
  isExistingFile,
  isPathInside,
  isRecord,
  parsePackageJsonMeta,
  readJsonFile,
  resolveContainedEntry,
  resolveEnvOrAppDir,
  scanPackageOrDropinDir,
} from './package-scan-utils.ts'
import { CONTRACT_VERSION } from './services.ts'

/** 覆盖默认外部插件目录的环境变量名。 */
export const BIO_PLUGINS_DIR_ENV = 'BIO_PLUGINS_DIR'

/** 独立外部插件清单文件名。 */
export const USER_PLUGIN_MANIFEST_FILE = 'bio.plugin.json'

/** 外部插件来源形态。 */
export type UserPluginSource = 'user-package' | 'user-dropin'

/** 扫描并校验通过的外部用户插件条目。 */
export interface DiscoveredUserPlugin {
  readonly manifest: PluginManifest
  readonly source: UserPluginSource
  readonly rootDir: string
  readonly packageName?: string
  readonly version?: string
  readonly description?: string
}

/** 扫描过程中被隔离的单个损坏/不合法插件错误（不阻断宿主启动）。 */
export interface UserPluginScanError {
  readonly location: string
  readonly id?: string
  readonly reason: string
}

/** 外部用户插件目录扫描结果。 */
export interface ScanUserPluginsResult {
  readonly pluginsDir: string
  readonly exists: boolean
  readonly plugins: readonly DiscoveredUserPlugin[]
  readonly errors: readonly UserPluginScanError[]
}

/** 把外部用户插件并入 profile 的选项。 */
export interface MergeUserPluginsOptions {
  readonly warn?: (message: string) => void
}

/** 合并后的 profile 与冲突告警。 */
export interface MergeUserPluginsResult {
  readonly profile: BioProfile
  readonly addedIds: readonly string[]
  readonly warnings: readonly string[]
}

const SAFE_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/

/**
 * 解析默认的外部用户插件目录：
 * - `BIO_PLUGINS_DIR` 优先；
 * - Windows 使用 `%APPDATA%\BiO\plugins`；
 * - macOS / Linux 使用 `~/.bio/plugins`。
 */
export function resolveDefaultPluginsDir(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  return resolveEnvOrAppDir(BIO_PLUGINS_DIR_ENV, 'plugins', platform, env, home)
}

/** 校验并提取插件 `manifest`，若目录根本不是 BiO 插件返回 `null`。 */
function inspectPluginDirectory(
  candidateDir: string,
  source: UserPluginSource,
): { plugin?: DiscoveredUserPlugin; error?: UserPluginScanError } | null {
  let realRoot: string
  try {
    realRoot = realpathSync(candidateDir)
    if (!lstatSync(realRoot).isDirectory()) return null
  } catch (error) {
    return {
      error: {
        location: candidateDir,
        reason: `无法访问插件目录：${error instanceof Error ? error.message : String(error)}`,
      },
    }
  }

  const standalonePath = join(realRoot, USER_PLUGIN_MANIFEST_FILE)
  const hasStandalone = isExistingFile(standalonePath)
  const pkgResult = parsePackageJsonMeta(realRoot)

  if (!hasStandalone && pkgResult.meta?.bioPlugin === undefined) {
    // package.json 本身损坏时只在 standalone 目录报错；node_modules 普通依赖无 bioPlugin 直接跳过
    if (source === 'user-dropin' && pkgResult.error !== undefined) {
      return { error: { location: realRoot, reason: pkgResult.error } }
    }
    return null
  }

  if (pkgResult.error !== undefined && !hasStandalone) {
    return { error: { location: realRoot, reason: pkgResult.error } }
  }

  let rawManifestUnknown: unknown
  if (hasStandalone) {
    const parsed = readJsonFile(standalonePath)
    if (!parsed.ok) {
      return {
        error: {
          location: realRoot,
          reason: `解析 ${USER_PLUGIN_MANIFEST_FILE} 失败：${parsed.error}`,
        },
      }
    }
    rawManifestUnknown = parsed.value
  } else {
    rawManifestUnknown = pkgResult.meta?.bioPlugin
  }

  if (!isRecord(rawManifestUnknown)) {
    return {
      error: {
        location: realRoot,
        reason: `${hasStandalone ? USER_PLUGIN_MANIFEST_FILE : 'package.json#bioPlugin'} 必须是 JSON 对象`,
      },
    }
  }

  const rawId = rawManifestUnknown['id']
  if (typeof rawId !== 'string' || !SAFE_PLUGIN_ID_RE.test(rawId) || rawId.includes('..')) {
    return {
      error: {
        location: realRoot,
        ...(typeof rawId === 'string' ? { id: rawId } : {}),
        reason: `插件 id 不合法（仅允许小写字母、数字、点、下划线、连字符且禁止 ".."，实际：${JSON.stringify(rawId)}）`,
      },
    }
  }

  if (rawManifestUnknown['trustLevel'] === 'official') {
    return {
      error: {
        location: realRoot,
        id: rawId,
        reason: '外部插件不允许自声明 trustLevel: "official"',
      },
    }
  }

  const pkgMeta = pkgResult.meta
  const hasPackageJson = isExistingFile(join(realRoot, 'package.json'))
  const rawEntry =
    typeof rawManifestUnknown['entry'] === 'string' && rawManifestUnknown['entry'].trim() !== ''
      ? rawManifestUnknown['entry'].trim()
      : hasPackageJson
        ? '.'
        : undefined

  if (rawEntry === undefined) {
    return {
      error: {
        location: realRoot,
        id: rawId,
        reason: '缺少必填字段 entry（且目录中无 package.json 默认入口）',
      },
    }
  }

  const normalizedDraft: Record<string, unknown> = {
    ...rawManifestUnknown,
    id: rawId,
    entry: rawEntry,
    ...(rawManifestUnknown['name'] === undefined && pkgMeta?.name !== undefined
      ? { name: pkgMeta.name }
      : {}),
    ...(rawManifestUnknown['trustLevel'] === undefined ? { trustLevel: 'community' } : {}),
  }

  const validation = validateManifest(normalizedDraft)
  if (!validation.ok) {
    return {
      error: {
        location: realRoot,
        id: rawId,
        reason: validation.reason,
      },
    }
  }
  const validated = validation.manifest
  if (validated.sdkRange && !satisfies(CONTRACT_VERSION, validated.sdkRange)) {
    return {
      error: {
        location: realRoot,
        id: rawId,
        reason: `契约版本 ${CONTRACT_VERSION} 不满足 ${validated.sdkRange}`,
      },
    }
  }

  let resolvedEntryUrl: string
  try {
    resolvedEntryUrl = resolveContainedEntry(
      validated.entry,
      realRoot,
      pkgMeta?.name,
      hasPackageJson,
    )
  } catch (error) {
    return {
      error: {
        location: realRoot,
        id: rawId,
        reason: error instanceof Error ? error.message : String(error),
      },
    }
  }

  if (validated.client !== undefined) {
    const clientTarget = resolvePath(realRoot, validated.client)
    if (!isExistingFile(clientTarget)) {
      return {
        error: {
          location: realRoot,
          id: rawId,
          reason: `插件客户端模块不存在或不是文件：${validated.client}`,
        },
      }
    }
    const realClient = realpathSync(clientTarget)
    if (!isPathInside(realRoot, realClient)) {
      return {
        error: {
          location: realRoot,
          id: rawId,
          reason: `插件客户端模块越界（禁止逃逸插件目录）：${validated.client}`,
        },
      }
    }
  }

  const manifest: PluginManifest = {
    ...validated,
    entry: resolvedEntryUrl,
  }

  const version = pkgMeta?.version
  const description = pkgMeta?.description
  const packageName = pkgMeta?.name

  return {
    plugin: {
      manifest,
      source,
      rootDir: realRoot,
      ...(packageName !== undefined ? { packageName } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(description !== undefined ? { description } : {}),
    },
  }
}

/**
 * 扫描外部用户插件目录。
 *
 * 目录不存在时返回 `{ exists: false, plugins: [], errors: [] }`，不会报错；
 * 单个损坏插件记入 `errors` 并跳过，保证其余插件与内置工作台正常启动。
 */
export function scanUserPlugins(
  pluginsDir: string = resolveDefaultPluginsDir(),
): ScanUserPluginsResult {
  const result = scanPackageOrDropinDir<DiscoveredUserPlugin, UserPluginScanError>(
    pluginsDir,
    (candidateDir, source) => {
      const outcome = inspectPluginDirectory(candidateDir, source)
      if (outcome === null) return null
      return {
        ...(outcome.plugin !== undefined ? { entry: outcome.plugin } : {}),
        ...(outcome.error !== undefined ? { error: outcome.error } : {}),
      }
    },
    (plugin) => plugin.manifest.id,
    (location, id) => ({
      location,
      id,
      reason: `外部插件 id "${id}" 重复，已忽略重复安装`,
    }),
  )
  return {
    pluginsDir: result.normalizedDir,
    exists: result.exists,
    plugins: result.entries,
    errors: result.errors,
  }
}

/**
 * 把外部发现的插件合并到基础 profile 末尾（作为独立的 `user-plugins` 层）。
 *
 * 不变式：
 * - 外部插件绝不允许覆盖或顶替同 id 的内置插件；
 * - 对外部插件做传递 `requires` 可满足性与无环校验（固定点收敛），
 *   任何缺少依赖或构成依赖环的外部插件都会被跳过并告警，绝不破坏内置插件装配。
 */
export function mergeUserPluginsIntoProfile(
  baseProfile: BioProfile,
  discovered: readonly DiscoveredUserPlugin[],
  options: MergeUserPluginsOptions = {},
): MergeUserPluginsResult {
  if (discovered.length === 0) {
    return { profile: baseProfile, addedIds: [], warnings: [] }
  }

  const builtInIds = new Set<string>()
  const builtInManifests = new Map<string, PluginManifest>()
  for (const layer of baseProfile.layers) {
    for (const manifest of layer.manifests) {
      builtInIds.add(manifest.id)
      builtInManifests.set(manifest.id, manifest)
    }
  }

  const warnings: string[] = []
  const emitWarn = (message: string): void => {
    warnings.push(message)
    options.warn?.(message)
  }

  const candidates = new Map<string, DiscoveredUserPlugin>()
  for (const entry of discovered) {
    if (builtInIds.has(entry.manifest.id)) {
      emitWarn(
        `外部插件 ${entry.manifest.id}（${entry.rootDir}）与当前 profile 内置插件 id 冲突，已跳过。`,
      )
      continue
    }
    if (candidates.has(entry.manifest.id)) {
      emitWarn(`外部插件 ${entry.manifest.id}（${entry.rootDir}）与已发现外部插件重复，已跳过。`)
      continue
    }
    candidates.set(entry.manifest.id, entry)
  }

  let changed = true
  while (changed) {
    changed = false

    for (const [id, entry] of candidates) {
      const missingDep = (entry.manifest.requires ?? []).find(
        (dep) => !builtInIds.has(dep) && !candidates.has(dep),
      )
      if (missingDep !== undefined) {
        candidates.delete(id)
        emitWarn(
          `外部插件 ${id}（${entry.rootDir}）依赖的 "${missingDep}" 不在当前 profile 中，已跳过。`,
        )
        changed = true
      }
    }
    if (changed) continue

    const allManifests = new Map<string, PluginManifest>(builtInManifests)
    for (const [id, entry] of candidates) {
      allManifests.set(id, entry.manifest)
    }

    const visited = new Set<string>()
    const visiting = new Set<string>()
    const trail: string[] = []
    let cycleRemoval: { readonly id: string; readonly cycle: readonly string[] } | undefined

    const dfs = (nodeId: string): void => {
      if (cycleRemoval !== undefined || visited.has(nodeId)) return
      if (visiting.has(nodeId)) {
        const startIdx = trail.indexOf(nodeId)
        const cycleSlice = startIdx >= 0 ? trail.slice(startIdx) : [...trail]
        const targetId = candidates.has(nodeId)
          ? nodeId
          : [...cycleSlice].reverse().find((item) => candidates.has(item))
        if (targetId !== undefined) {
          cycleRemoval = { id: targetId, cycle: [...cycleSlice, nodeId] }
        }
        return
      }
      const manifest = allManifests.get(nodeId)
      if (manifest === undefined) return
      visiting.add(nodeId)
      trail.push(nodeId)
      for (const dep of manifest.requires ?? []) {
        dfs(dep)
        if (cycleRemoval !== undefined) return
      }
      for (const rec of manifest.recommends ?? []) {
        if (!allManifests.has(rec)) continue
        dfs(rec)
        if (cycleRemoval !== undefined) return
      }
      trail.pop()
      visiting.delete(nodeId)
      visited.add(nodeId)
    }

    for (const id of candidates.keys()) {
      dfs(id)
      if (cycleRemoval !== undefined) break
    }
    if (cycleRemoval === undefined) {
      for (const id of builtInManifests.keys()) {
        dfs(id)
        if (cycleRemoval !== undefined) break
      }
    }

    if (cycleRemoval !== undefined) {
      const removed = candidates.get(cycleRemoval.id)!
      candidates.delete(cycleRemoval.id)
      emitWarn(
        `外部插件 ${cycleRemoval.id}（${removed.rootDir}）存在依赖环（${cycleRemoval.cycle.join(' → ')}），已跳过。`,
      )
      changed = true
    }
  }

  const userManifests = [...candidates.values()].map((entry) => entry.manifest)
  const addedIds = userManifests.map((manifest) => manifest.id)

  if (userManifests.length === 0) {
    return { profile: baseProfile, addedIds: [], warnings }
  }

  return {
    profile: {
      ...baseProfile,
      layers: [
        ...baseProfile.layers,
        {
          layerId: 'user-plugins',
          manifests: userManifests,
        },
      ],
    },
    addedIds,
    warnings,
  }
}
