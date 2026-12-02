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

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { BioProfile, PluginManifest } from '@building-in-one/bio-core'
import { satisfies } from '@building-in-one/bio-core'

import { resolvePluginEntry, validateManifest } from './manifest.ts'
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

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
  const override = env[BIO_PLUGINS_DIR_ENV]?.trim()
  if (override) return resolvePath(override)

  if (platform === 'win32') {
    const appData = env['APPDATA']?.trim()
    if (appData) return join(appData, 'BiO', 'plugins')
    return join(home, 'AppData', 'Roaming', 'BiO', 'plugins')
  }
  return join(home, '.bio', 'plugins')
}

function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

/** 判断规范化后的目标路径是否严格位于基准目录之内。 */
function isPathInside(baseRealPath: string, targetRealPath: string): boolean {
  const rel = relative(baseRealPath, targetRealPath)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function readJsonFile(filePath: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    const raw = readFileSync(filePath, 'utf8')
    return { ok: true, value: JSON.parse(raw) as unknown }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

interface PackageJsonMeta {
  readonly name?: string
  readonly version?: string
  readonly description?: string
  readonly bioPlugin?: unknown
}

function parsePackageJsonMeta(dir: string): {
  meta?: PackageJsonMeta
  error?: string
} {
  const pkgPath = join(dir, 'package.json')
  if (!isExistingFile(pkgPath)) return {}
  const parsed = readJsonFile(pkgPath)
  if (!parsed.ok) {
    return { error: `解析 package.json 失败：${parsed.error}` }
  }
  if (!isRecord(parsed.value)) {
    return { error: 'package.json 顶层必须是 JSON 对象' }
  }
  const obj = parsed.value
  return {
    meta: {
      ...(typeof obj['name'] === 'string' ? { name: obj['name'] } : {}),
      ...(typeof obj['version'] === 'string' ? { version: obj['version'] } : {}),
      ...(typeof obj['description'] === 'string' ? { description: obj['description'] } : {}),
      ...(obj['bioPlugin'] !== undefined ? { bioPlugin: obj['bioPlugin'] } : {}),
    },
  }
}

function pickExportsTarget(value: unknown, depth = 0): string | undefined {
  if (typeof value === 'string') return value
  if (!isRecord(value) || depth > 3) return undefined
  if (value['.'] !== undefined) {
    return pickExportsTarget(value['.'], depth + 1)
  }
  for (const key of ['import', 'node', 'default', 'require']) {
    if (value[key] !== undefined) {
      const hit = pickExportsTarget(value[key], depth + 1)
      if (hit !== undefined) return hit
    }
  }
  return undefined
}

function resolvePackageDefaultEntry(realRoot: string): string | undefined {
  const pkgPath = join(realRoot, 'package.json')
  const parsed = readJsonFile(pkgPath)
  if (!parsed.ok || !isRecord(parsed.value)) return undefined
  const obj = parsed.value
  const exportTarget = obj['exports'] !== undefined ? pickExportsTarget(obj['exports']) : undefined
  if (exportTarget !== undefined) {
    return resolvePath(realRoot, exportTarget)
  }
  if (typeof obj['main'] === 'string' && obj['main'].trim() !== '') {
    return resolvePath(realRoot, obj['main'].trim())
  }
  const indexJs = join(realRoot, 'index.js')
  if (isExistingFile(indexJs)) return indexJs
  return undefined
}

/** 解析并校验插件入口，保证解析后位于插件自身根目录之内，返回 file:// URL。 */
function resolveContainedEntry(
  rawEntry: string,
  realRoot: string,
  packageName: string | undefined,
  hasPackageJson: boolean,
): string {
  let resolvedPath: string
  if (rawEntry.startsWith('file:')) {
    resolvedPath = fileURLToPath(rawEntry)
  } else if (isAbsolute(rawEntry)) {
    resolvedPath = rawEntry
  } else if (rawEntry === '.' || (packageName !== undefined && rawEntry === packageName)) {
    if (!hasPackageJson) {
      throw new Error(`入口为 "${rawEntry}" 但目录缺少 package.json`)
    }
    const candidate = resolvePackageDefaultEntry(realRoot)
    if (candidate === undefined) {
      try {
        resolvedPath = createRequire(join(realRoot, 'package.json')).resolve(realRoot)
      } catch {
        throw new Error(`无法解析包 ${packageName ?? realRoot} 的默认入口 "${rawEntry}"`)
      }
    } else {
      resolvedPath = candidate
    }
  } else if (rawEntry.startsWith('./') || rawEntry.startsWith('../')) {
    const resolvedUrl = resolvePluginEntry(rawEntry, realRoot)
    resolvedPath = fileURLToPath(resolvedUrl)
  } else {
    throw new Error(
      `外部插件入口必须是包自身相对路径或 "."（收到 ${JSON.stringify(rawEntry)}）`,
    )
  }

  if (!isExistingFile(resolvedPath)) {
    throw new Error(`插件入口文件不存在或不是文件：${resolvedPath}`)
  }
  const realEntry = realpathSync(resolvedPath)
  if (!isPathInside(realRoot, realEntry)) {
    throw new Error(`插件入口越界（禁止逃逸插件目录）：${rawEntry}`)
  }
  return pathToFileURL(realEntry).href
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

function safeReaddir(dir: string): readonly string[] {
  try {
    return readdirSync(dir).sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

function collectNodeModulesCandidates(pluginsDir: string): readonly string[] {
  const candidates: string[] = []
  const seen = new Set<string>()
  const nodeModulesDir = join(pluginsDir, 'node_modules')
  if (!existsSync(nodeModulesDir)) return candidates

  const addCandidate = (dir: string) => {
    try {
      const real = realpathSync(dir)
      if (!seen.has(real) && lstatSync(real).isDirectory()) {
        seen.add(real)
        candidates.push(dir)
      }
    } catch {
      // 忽略坏软链，后续扫描若在 dependencies 显式声明再报错
    }
  }

  // 1. 先按 pluginsDir/package.json#dependencies 顺序收集显式安装的插件包
  const rootPkgPath = join(pluginsDir, 'package.json')
  const resolvedNodeModulesDir = resolvePath(nodeModulesDir)
  if (isExistingFile(rootPkgPath)) {
    const parsed = readJsonFile(rootPkgPath)
    if (parsed.ok && isRecord(parsed.value) && isRecord(parsed.value['dependencies'])) {
      for (const depName of Object.keys(parsed.value['dependencies']).sort((a, b) =>
        a.localeCompare(b),
      )) {
        if (
          depName === '' ||
          depName.startsWith('/') ||
          depName.includes('..') ||
          depName.includes('\\') ||
          isAbsolute(depName)
        ) {
          continue
        }
        const depDir = join(nodeModulesDir, ...depName.split('/'))
        const relToNodeModules = relative(resolvedNodeModulesDir, resolvePath(depDir))
        if (
          relToNodeModules === '' ||
          relToNodeModules.startsWith('..') ||
          isAbsolute(relToNodeModules)
        ) {
          continue
        }
        if (existsSync(depDir)) {
          addCandidate(depDir)
        } else {
          // 断链或未完成安装也保留给外层报告
          candidates.push(depDir)
        }
      }
    }
  }

  // 2. 再扫一遍 node_modules 顶层（覆盖 --no-save 安装）
  for (const entry of safeReaddir(nodeModulesDir)) {
    if (entry.startsWith('.')) continue
    const entryPath = join(nodeModulesDir, entry)
    if (entry.startsWith('@')) {
      for (const scoped of safeReaddir(entryPath)) {
        if (scoped.startsWith('.')) continue
        addCandidate(join(entryPath, scoped))
      }
    } else {
      addCandidate(entryPath)
    }
  }

  return candidates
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
  const normalizedDir = resolvePath(pluginsDir)
  if (!existsSync(normalizedDir)) {
    return { pluginsDir: normalizedDir, exists: false, plugins: [], errors: [] }
  }

  const plugins: DiscoveredUserPlugin[] = []
  const errors: UserPluginScanError[] = []
  const seenRoots = new Set<string>()
  const seenIds = new Set<string>()

  const visit = (dir: string, source: UserPluginSource) => {
    try {
      const real = realpathSync(dir)
      if (seenRoots.has(real)) return
      seenRoots.add(real)
    } catch {
      // 目录不存在或坏软链，交给 inspectPluginDirectory 记录错误
    }

    const outcome = inspectPluginDirectory(dir, source)
    if (outcome === null) return
    if (outcome.error !== undefined) {
      errors.push(outcome.error)
      return
    }
    if (outcome.plugin !== undefined) {
      const plugin = outcome.plugin
      if (seenIds.has(plugin.manifest.id)) {
        errors.push({
          location: plugin.rootDir,
          id: plugin.manifest.id,
          reason: `外部插件 id "${plugin.manifest.id}" 重复，已忽略重复安装`,
        })
        return
      }
      seenIds.add(plugin.manifest.id)
      plugins.push(plugin)
    }
  }

  for (const pkgDir of collectNodeModulesCandidates(normalizedDir)) {
    visit(pkgDir, 'user-package')
  }

  for (const entry of safeReaddir(normalizedDir)) {
    if (entry === 'node_modules' || entry === 'package.json' || entry === 'package-lock.json') {
      continue
    }
    if (entry.startsWith('.')) continue
    const candidate = join(normalizedDir, entry)
    try {
      const stat = lstatSync(candidate)
      if (!stat.isDirectory() && !stat.isSymbolicLink()) continue
    } catch {
      continue
    }
    visit(candidate, 'user-dropin')
  }

  return { pluginsDir: normalizedDir, exists: true, plugins, errors }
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
          bundle: 'user-plugins',
          manifests: userManifests,
        },
      ],
    },
    addedIds,
    warnings,
  }
}
