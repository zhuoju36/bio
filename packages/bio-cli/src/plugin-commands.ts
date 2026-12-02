/**
 * `bio plugin <list|install|remove|update>` 子命令实现（Phase 2）。
 *
 * 把第三方 / 本地外部插件安全安装、更新、移除到跨平台用户插件目录
 *（默认 `~/.bio/plugins` 或 `%APPDATA%\BiO\plugins`，可用 `BIO_PLUGINS_DIR` 覆盖），
 * 不修改宿主包目录，也不把插件硬编码回仓库源码。
 */

import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'

import {
  resolveDefaultPluginsDir,
  scanUserPlugins,
  type DiscoveredUserPlugin,
  type ScanUserPluginsResult,
  type UserPluginScanError,
} from '@building-in-one/bio-host'
import {
  isValidNpmPackageName,
  isValidNpmPackageSpec,
  rollbackSnapshot,
  runNpmCommand,
  saveSnapshot,
  validateRegistryUrl,
} from '@building-in-one/bio-updater'

export type PluginAction = 'list' | 'install' | 'remove' | 'update'

export interface ParsedPluginArgs {
  readonly action: PluginAction
  readonly target?: string
  readonly pluginsDir?: string
  readonly registry?: string
  readonly json: boolean
  readonly showHelp: boolean
}

export type ParsePluginResult =
  | { readonly ok: true; readonly args: ParsedPluginArgs }
  | { readonly ok: false; readonly error: string }

export interface PluginCommandDeps {
  readonly pluginsDir?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly npmBin?: string
  readonly out?: (text: string) => void
  readonly err?: (text: string) => void
}

export interface PluginOperationResult {
  readonly ok: boolean
  readonly action: PluginAction
  readonly pluginsDir: string
  readonly message: string
  readonly plugins?: readonly DiscoveredUserPlugin[]
  readonly errors?: ScanUserPluginsResult['errors']
  readonly plugin?: DiscoveredUserPlugin
  readonly rolledBack?: boolean
}

function readNextValue(argv: readonly string[], index: number): string | undefined {
  if (index + 1 >= argv.length) return undefined
  const next = argv[index + 1]!
  if (next.startsWith('-') || !next.trim()) return undefined
  return next
}

function normalizeAction(raw: string): PluginAction | undefined {
  switch (raw) {
    case 'list':
    case 'ls':
      return 'list'
    case 'install':
    case 'add':
      return 'install'
    case 'remove':
    case 'uninstall':
    case 'rm':
      return 'remove'
    case 'update':
    case 'upgrade':
      return 'update'
    default:
      return undefined
  }
}

export function formatPluginHelpText(version: string): string {
  return [
    `BiO (Building in One) v${version} — 外部插件管理`,
    '',
    '用法:',
    '  bio plugin list [--plugins-dir <dir>] [--json]',
    '  bio plugin install <npm包名或本地插件目录> [--plugins-dir <dir>] [--registry <url>] [--json]',
    '  bio plugin update [<插件id或npm包名>] [--plugins-dir <dir>] [--registry <url>] [--json]',
    '  bio plugin remove <插件id或npm包名> [--plugins-dir <dir>] [--json]',
    '',
    '环境变量:',
    '  BIO_PLUGINS_DIR   覆盖外部用户插件目录（默认 ~/.bio/plugins）',
  ].join('\n')
}

export function parsePluginArgs(argv: readonly string[]): ParsePluginResult {
  if (argv.length === 0) {
    return {
      ok: true,
      args: { action: 'list', json: false, showHelp: true },
    }
  }

  let action: PluginAction | undefined
  let target: string | undefined
  let pluginsDir: string | undefined
  let registry: string | undefined
  let json = false
  let showHelp = false

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === '-h' || token === '--help') {
      showHelp = true
      continue
    }
    if (token === '--json') {
      json = true
      continue
    }
    if (token === '--plugins-dir') {
      const value = readNextValue(argv, i)
      if (value === undefined) return { ok: false, error: '参数 --plugins-dir 缺少目录路径' }
      pluginsDir = value
      i++
      continue
    }
    if (token.startsWith('--plugins-dir=')) {
      const value = token.slice('--plugins-dir='.length).trim()
      if (!value) return { ok: false, error: '参数 --plugins-dir 不能为空' }
      pluginsDir = value
      continue
    }
    if (token === '--registry') {
      const value = readNextValue(argv, i)
      if (value === undefined) return { ok: false, error: '参数 --registry 缺少 URL' }
      registry = value
      i++
      continue
    }
    if (token.startsWith('--registry=')) {
      const value = token.slice('--registry='.length).trim()
      if (!value) return { ok: false, error: '参数 --registry 不能为空' }
      registry = value
      continue
    }
    if (token.startsWith('-')) {
      return { ok: false, error: `未知参数：${token}（使用 bio plugin --help 查看用法）` }
    }

    if (action === undefined) {
      if (token === 'help') {
        showHelp = true
        continue
      }
      const normalized = normalizeAction(token)
      if (normalized === undefined) {
        return {
          ok: false,
          error: `未知子命令：${token}（可选：list / install / update / remove）`,
        }
      }
      action = normalized
      continue
    }

    if (target === undefined) {
      target = token
      continue
    }

    return { ok: false, error: `多余参数：${token}（每次操作只接受一个目标参数）` }
  }

  if (showHelp) {
    return {
      ok: true,
      args: {
        action: action ?? 'list',
        ...(target !== undefined ? { target } : {}),
        ...(pluginsDir !== undefined ? { pluginsDir } : {}),
        ...(registry !== undefined ? { registry } : {}),
        json,
        showHelp: true,
      },
    }
  }

  if (action === undefined) {
    return { ok: false, error: '请指定子命令（list / install / update / remove）' }
  }
  if ((action === 'install' || action === 'remove') && target === undefined) {
    return { ok: false, error: `子命令 ${action} 需要指定插件目标` }
  }
  if (action === 'list' && target !== undefined) {
    return { ok: false, error: `list 不接受位置参数：${target}` }
  }
  if (registry !== undefined && validateRegistryUrl(registry) === null) {
    return { ok: false, error: `非法 registry 地址（仅允许 http/https）：${registry}` }
  }

  return {
    ok: true,
    args: {
      action,
      ...(target !== undefined ? { target } : {}),
      ...(pluginsDir !== undefined ? { pluginsDir } : {}),
      ...(registry !== undefined ? { registry } : {}),
      json,
      showHelp: false,
    },
  }
}

function ensurePluginsPackageManifest(pluginsDir: string): void {
  mkdirSync(pluginsDir, { recursive: true })
  const pkgPath = join(pluginsDir, 'package.json')
  if (!existsSync(pkgPath)) {
    writeFileSync(
      pkgPath,
      JSON.stringify(
        {
          name: 'bio-user-plugins',
          version: '0.1.0',
          private: true,
          description: 'BiO user-installed plugins workspace',
        },
        null,
        2,
      ) + '\n',
      'utf8',
    )
  }
}

function readInstalledNpmDeps(pluginsDir: string): Readonly<Record<string, string>> {
  const pkgPath = join(pluginsDir, 'package.json')
  if (!existsSync(pkgPath)) return {}
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, unknown>
    }
    if (!parsed.dependencies || typeof parsed.dependencies !== 'object') return {}
    const deps: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed.dependencies)) {
      if (typeof v === 'string' && isValidNpmPackageName(k)) deps[k] = v
    }
    return deps
  } catch {
    return {}
  }
}

function extractPackageNameFromSpec(spec: string): string {
  const atIndex = spec.startsWith('@') ? spec.indexOf('@', 1) : spec.indexOf('@')
  return atIndex === -1 ? spec : spec.slice(0, atIndex)
}

function isLocalPathSyntax(target: string): boolean {
  return (
    target.startsWith('.') ||
    target.startsWith('/') ||
    target.startsWith('~') ||
    /^[A-Za-z]:[\\/]/.test(target) ||
    target.includes('\\')
  )
}

function readLocalPackageName(localDir: string): string | undefined {
  const pkgPath = join(localDir, 'package.json')
  if (!existsSync(pkgPath)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: unknown }
    return typeof parsed.name === 'string' && parsed.name.trim() !== ''
      ? parsed.name.trim()
      : undefined
  } catch {
    return undefined
  }
}

function isInsideDir(baseDir: string, targetDir: string): boolean {
  const rel = relative(baseDir, targetDir)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function tryRealpath(targetPath: string): string | undefined {
  try {
    return realpathSync(targetPath)
  } catch {
    return undefined
  }
}

function lstatExists(targetPath: string): boolean {
  try {
    lstatSync(targetPath)
    return true
  } catch {
    return false
  }
}

function assertSafeDropinTree(realRoot: string, currentDir: string = realRoot): void {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = join(currentDir, entry.name)
    if (entry.isSymbolicLink()) {
      let realTarget: string
      try {
        realTarget = realpathSync(fullPath)
      } catch {
        throw new Error(`包含悬空符号链接：${fullPath}`)
      }
      if (realTarget !== realRoot && !isInsideDir(realRoot, realTarget)) {
        throw new Error(`包含越界符号链接：${fullPath}`)
      }
      continue
    }
    if (entry.isDirectory()) {
      assertSafeDropinTree(realRoot, fullPath)
    }
  }
}

async function installDropinDir(
  realLocalDir: string,
  pluginsDir: string,
): Promise<PluginOperationResult> {
  mkdirSync(pluginsDir, { recursive: true })
  const stagingParent = mkdtempSync(join(pluginsDir, '.bio-staging-'))
  const stagingCopy = join(stagingParent, 'candidate')
  try {
    try {
      assertSafeDropinTree(realLocalDir)
      cpSync(realLocalDir, stagingCopy, { recursive: true, dereference: true })
    } catch (error) {
      return {
        ok: false,
        action: 'install',
        pluginsDir,
        message: `复制本地插件目录失败：${error instanceof Error ? error.message : String(error)}`,
      }
    }
    const probed = scanUserPlugins(stagingParent)
    if (probed.plugins.length === 0) {
      const reason = probed.errors[0]?.reason ?? '目录缺少合法的 bio.plugin.json 清单'
      return {
        ok: false,
        action: 'install',
        pluginsDir,
        message: `无法安装本地插件目录：${reason}`,
      }
    }
    const candidate = probed.plugins[0]!
    const destDir = join(pluginsDir, candidate.manifest.id)
    const existing = scanUserPlugins(pluginsDir)
    const conflict = existing.plugins.find((p) => p.manifest.id === candidate.manifest.id)
    if (conflict !== undefined || existsSync(destDir)) {
      return {
        ok: false,
        action: 'install',
        pluginsDir,
        message: `插件 ${candidate.manifest.id} 已存在（${conflict?.rootDir ?? destDir}）；请先执行 \`bio plugin remove ${candidate.manifest.id}\``,
      }
    }
    renameSync(stagingCopy, destDir)
    const after = scanUserPlugins(pluginsDir)
    const installed = after.plugins.find((p) => p.manifest.id === candidate.manifest.id)
    return {
      ok: true,
      action: 'install',
      pluginsDir,
      message: `已安装本地插件 ${candidate.manifest.id} → ${destDir}`,
      ...(installed !== undefined ? { plugin: installed } : {}),
    }
  } finally {
    rmSync(stagingParent, { recursive: true, force: true })
  }
}

export async function installUserPlugin(
  target: string,
  options: {
    readonly pluginsDir: string
    readonly registry?: string
    readonly npmBin?: string
  },
): Promise<PluginOperationResult> {
  const pluginsDir = resolve(options.pluginsDir)
  const resolvedLocal = resolve(target)
  const localExists = existsSync(resolvedLocal)

  if (localExists) {
    let realLocalDir: string
    try {
      realLocalDir = realpathSync(resolvedLocal)
      if (!statSync(realLocalDir).isDirectory()) {
        return {
          ok: false,
          action: 'install',
          pluginsDir,
          message: `安装目标不是目录：${target}`,
        }
      }
    } catch (error) {
      return {
        ok: false,
        action: 'install',
        pluginsDir,
        message: `无法读取本地目录 ${target}：${error instanceof Error ? error.message : String(error)}`,
      }
    }

    const pkgName = readLocalPackageName(realLocalDir)
    if (pkgName === undefined) {
      // 纯解包目录（仅 bio.plugin.json，无 package.json）
      return installDropinDir(realLocalDir, pluginsDir)
    }
    if (!isValidNpmPackageName(pkgName)) {
      return {
        ok: false,
        action: 'install',
        pluginsDir,
        message: `本地插件 package.json 的包名非法：${pkgName}`,
      }
    }

    const before = scanUserPlugins(pluginsDir)
    ensurePluginsPackageManifest(pluginsDir)
    saveSnapshot(pluginsDir)
    const installResult = await runNpmCommand({
      cwd: pluginsDir,
      args: ['install', '--prefix', pluginsDir, '--no-audit', '--no-fund', '--save', realLocalDir],
      ...(options.npmBin !== undefined ? { npmBin: options.npmBin } : {}),
    })
    if (installResult.code !== 0) {
      const rolledBack = rollbackSnapshot(pluginsDir)
      return {
        ok: false,
        action: 'install',
        pluginsDir,
        rolledBack,
        message: `安装本地 npm 插件失败：${installResult.stderr.trim() || `exit=${installResult.code}`}`,
      }
    }
    return verifyPostInstall(pluginsDir, pkgName, before, options.npmBin)
  }

  if (isLocalPathSyntax(target)) {
    return {
      ok: false,
      action: 'install',
      pluginsDir,
      message: `本地插件目录不存在：${resolvedLocal}`,
    }
  }

  if (!isValidNpmPackageSpec(target)) {
    return {
      ok: false,
      action: 'install',
      pluginsDir,
      message: `非法 npm 插件说明：${target}（仅支持合法 npm 包名及可选安全版本/标签，如 @scope/plugin@1.0.0）`,
    }
  }

  const registry =
    options.registry !== undefined ? validateRegistryUrl(options.registry) : undefined
  if (options.registry !== undefined && registry === null) {
    return {
      ok: false,
      action: 'install',
      pluginsDir,
      message: `非法 registry 地址：${options.registry}`,
    }
  }

  const expectedPkg = extractPackageNameFromSpec(target)
  const before = scanUserPlugins(pluginsDir)
  ensurePluginsPackageManifest(pluginsDir)
  saveSnapshot(pluginsDir)
  const npmArgs = ['install', '--prefix', pluginsDir, '--no-audit', '--no-fund', '--save']
  if (registry) npmArgs.push('--registry', registry)
  npmArgs.push(target)

  const res = await runNpmCommand({
    cwd: pluginsDir,
    args: npmArgs,
    ...(options.npmBin !== undefined ? { npmBin: options.npmBin } : {}),
  })
  if (res.code !== 0) {
    const rolledBack = rollbackSnapshot(pluginsDir)
    return {
      ok: false,
      action: 'install',
      pluginsDir,
      rolledBack,
      message: `npm 安装 ${target} 失败（exit=${res.code}）：${res.stderr.trim() || '未知错误'}`,
    }
  }

  return verifyPostInstall(pluginsDir, expectedPkg, before, options.npmBin)
}

function isSameScanError(a: UserPluginScanError, b: UserPluginScanError): boolean {
  return a.location === b.location && a.id === b.id && a.reason === b.reason
}

async function verifyPostInstall(
  pluginsDir: string,
  expectedPkg: string,
  before: ScanUserPluginsResult,
  npmBin?: string,
): Promise<PluginOperationResult> {
  if (!isValidNpmPackageName(expectedPkg)) {
    const rolledBack = rollbackSnapshot(pluginsDir)
    return {
      ok: false,
      action: 'install',
      pluginsDir,
      rolledBack,
      message: `非法 npm 包名：${expectedPkg}`,
    }
  }

  const pkgInstallDir = join(pluginsDir, 'node_modules', ...expectedPkg.split('/'))
  const realPkgDir = tryRealpath(pkgInstallDir)
  const after = scanUserPlugins(pluginsDir)
  const installed = after.plugins.find((p) => p.packageName === expectedPkg)
  const pkgScanErr = after.errors.find(
    (e) => e.location === pkgInstallDir || (realPkgDir !== undefined && e.location === realPkgDir),
  )
  const dupIdErr =
    installed !== undefined
      ? after.errors.find(
          (e) =>
            e.id === installed.manifest.id &&
            !before.errors.some((prev) => isSameScanError(prev, e)),
        )
      : undefined

  if (installed !== undefined && pkgScanErr === undefined && dupIdErr === undefined) {
    return {
      ok: true,
      action: 'install',
      pluginsDir,
      message: `已安装插件 ${installed.manifest.id}（${installed.packageName}${installed.version ? `@${installed.version}` : ''}）`,
      plugin: installed,
    }
  }

  await runNpmCommand({
    cwd: pluginsDir,
    args: ['uninstall', '--prefix', pluginsDir, '--no-audit', '--no-fund', expectedPkg],
    ...(npmBin !== undefined ? { npmBin } : {}),
  })
  const rolledBack = rollbackSnapshot(pluginsDir)
  const failureErr = pkgScanErr ?? dupIdErr
  return {
    ok: false,
    action: 'install',
    pluginsDir,
    rolledBack,
    message:
      failureErr !== undefined
        ? `包 ${expectedPkg} 的插件清单不合法或 id 冲突，已回滚：${failureErr.reason}`
        : `包 ${expectedPkg} 未包含有效的 BiO 插件清单（缺少 package.json#bioPlugin 或 bio.plugin.json），已回滚`,
  }
}

function findDropinChildEntry(pluginsDir: string, realPluginRoot: string): string | undefined {
  if (!existsSync(pluginsDir)) return undefined
  for (const name of readdirSync(pluginsDir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const child = join(pluginsDir, name)
    try {
      const stat = lstatSync(child)
      if (!stat.isDirectory() && !stat.isSymbolicLink()) continue
      if (realpathSync(child) === realPluginRoot) {
        return child
      }
    } catch {
      // ignore dangling symlinks
    }
  }
  return undefined
}

function findNodeModulesPkgNameByRealRoot(pluginsDir: string, realRoot: string): string | undefined {
  const nodeModulesDir = join(pluginsDir, 'node_modules')
  if (!existsSync(nodeModulesDir)) return undefined
  let entries: string[]
  try {
    entries = readdirSync(nodeModulesDir)
  } catch {
    return undefined
  }
  for (const entry of entries) {
    if (entry.startsWith('.')) continue
    const entryPath = join(nodeModulesDir, entry)
    if (entry.startsWith('@')) {
      let scopedEntries: string[]
      try {
        scopedEntries = readdirSync(entryPath)
      } catch {
        continue
      }
      for (const scoped of scopedEntries) {
        if (scoped.startsWith('.')) continue
        const full = join(entryPath, scoped)
        if (tryRealpath(full) === realRoot) {
          const pkgName = `${entry}/${scoped}`
          return isValidNpmPackageName(pkgName) ? pkgName : undefined
        }
      }
    } else if (tryRealpath(entryPath) === realRoot) {
      return isValidNpmPackageName(entry) ? entry : undefined
    }
  }
  return undefined
}

async function removeNpmPackage(
  pluginsDir: string,
  pkgName: string,
  displayId: string,
  deps: Readonly<Record<string, string>>,
  npmBin: string | undefined,
  matchedPlugin?: DiscoveredUserPlugin,
): Promise<PluginOperationResult> {
  if (!isValidNpmPackageName(pkgName)) {
    return {
      ok: false,
      action: 'remove',
      pluginsDir,
      message: `插件 ${displayId} 的包名非法，无法卸载：${pkgName}`,
    }
  }

  if (deps[pkgName] !== undefined) {
    saveSnapshot(pluginsDir)
    const res = await runNpmCommand({
      cwd: pluginsDir,
      args: ['uninstall', '--prefix', pluginsDir, '--no-audit', '--no-fund', pkgName],
      ...(npmBin !== undefined ? { npmBin } : {}),
    })
    if (res.code !== 0) {
      const rolledBack = rollbackSnapshot(pluginsDir)
      return {
        ok: false,
        action: 'remove',
        pluginsDir,
        rolledBack,
        message: `卸载插件 ${pkgName} 失败（exit=${res.code}）：${res.stderr.trim() || '未知错误'}`,
      }
    }
    return {
      ok: true,
      action: 'remove',
      pluginsDir,
      message: `已卸载外部插件 ${displayId}（${pkgName}）`,
      ...(matchedPlugin !== undefined ? { plugin: matchedPlugin } : {}),
    }
  }

  const nodeModulesDir = join(pluginsDir, 'node_modules')
  const nodeModulesPkgDir = join(nodeModulesDir, ...pkgName.split('/'))
  if (lstatExists(nodeModulesPkgDir) && isInsideDir(nodeModulesDir, nodeModulesPkgDir)) {
    rmSync(nodeModulesPkgDir, { recursive: true, force: true })
    return {
      ok: true,
      action: 'remove',
      pluginsDir,
      message: `已移除外部插件 ${displayId}（${nodeModulesPkgDir}）`,
      ...(matchedPlugin !== undefined ? { plugin: matchedPlugin } : {}),
    }
  }

  return {
    ok: false,
    action: 'remove',
    pluginsDir,
    message: `无法移除插件 ${displayId}（未找到可控安装位置）`,
  }
}

export async function removeUserPlugin(
  target: string,
  options: { readonly pluginsDir: string; readonly npmBin?: string },
): Promise<PluginOperationResult> {
  const pluginsDir = resolve(options.pluginsDir)
  if (
    target === '' ||
    target.startsWith('-') ||
    target.includes('..') ||
    target.includes('\\') ||
    (target.includes('/') && !target.startsWith('@')) ||
    (target.startsWith('@') && !isValidNpmPackageName(target))
  ) {
    return {
      ok: false,
      action: 'remove',
      pluginsDir,
      message: `非法插件标识：${target}`,
    }
  }

  const scan = scanUserPlugins(pluginsDir)
  const deps = readInstalledNpmDeps(pluginsDir)
  const match = scan.plugins.find((p) => p.manifest.id === target || p.packageName === target)
  if (match !== undefined) {
    if (match.source === 'user-dropin') {
      const childPath = findDropinChildEntry(pluginsDir, match.rootDir)
      if (childPath === undefined || !isInsideDir(pluginsDir, childPath)) {
        return {
          ok: false,
          action: 'remove',
          pluginsDir,
          message: `无法定位插件 ${match.manifest.id} 在 ${pluginsDir} 下的目录条目`,
        }
      }
      rmSync(childPath, { recursive: true, force: true })
      return {
        ok: true,
        action: 'remove',
        pluginsDir,
        message: `已移除外部插件 ${match.manifest.id}（${childPath}）`,
        plugin: match,
      }
    }

    const pkgName = match.packageName
    if (pkgName === undefined) {
      return {
        ok: false,
        action: 'remove',
        pluginsDir,
        message: `插件 ${match.manifest.id} 缺少 package.json 包名，无法卸载`,
      }
    }

    return removeNpmPackage(pluginsDir, pkgName, match.manifest.id, deps, options.npmBin, match)
  }

  // 在 scan.errors 中匹配损坏/不兼容的外部插件（按 id、包名或 drop-in 目录名）
  const matchedErr = scan.errors.find((scanErr) => {
    if (scanErr.id === target) return true
    if (readLocalPackageName(scanErr.location) === target) return true
    const dropinChild = findDropinChildEntry(pluginsDir, scanErr.location)
    if (dropinChild !== undefined && basename(dropinChild) === target) return true
    if (isInsideDir(pluginsDir, scanErr.location) && basename(scanErr.location) === target) {
      return true
    }
    if (isValidNpmPackageName(target)) {
      const candidatePkgDir = join(pluginsDir, 'node_modules', ...target.split('/'))
      if (scanErr.location === candidatePkgDir || tryRealpath(candidatePkgDir) === scanErr.location) {
        return true
      }
    }
    return false
  })

  if (matchedErr !== undefined) {
    const dropinChild = findDropinChildEntry(pluginsDir, matchedErr.location)
    if (dropinChild !== undefined && isInsideDir(pluginsDir, dropinChild)) {
      rmSync(dropinChild, { recursive: true, force: true })
      return {
        ok: true,
        action: 'remove',
        pluginsDir,
        message: `已移除异常外部插件 ${matchedErr.id ?? basename(dropinChild)}（${dropinChild}）`,
      }
    }

    const pkgNameFromTarget =
      isValidNpmPackageName(target) &&
      (deps[target] !== undefined || lstatExists(join(pluginsDir, 'node_modules', ...target.split('/'))))
        ? target
        : undefined
    const pkgNameFromMeta = readLocalPackageName(matchedErr.location)
    const resolvedPkgName =
      pkgNameFromTarget ??
      (pkgNameFromMeta !== undefined && isValidNpmPackageName(pkgNameFromMeta)
        ? pkgNameFromMeta
        : undefined) ??
      findNodeModulesPkgNameByRealRoot(pluginsDir, matchedErr.location)

    if (resolvedPkgName !== undefined) {
      return removeNpmPackage(
        pluginsDir,
        resolvedPkgName,
        matchedErr.id ?? resolvedPkgName,
        deps,
        options.npmBin,
      )
    }
  }

  // 兜底：若目标直接对应 pluginsDir 下未通过扫描的损坏目录/悬空软链或 node_modules 包
  if (!target.includes('/') && !target.startsWith('.') && target !== 'node_modules') {
    const directChild = join(pluginsDir, target)
    if (isInsideDir(pluginsDir, directChild) && lstatExists(directChild)) {
      rmSync(directChild, { recursive: true, force: true })
      return {
        ok: true,
        action: 'remove',
        pluginsDir,
        message: `已移除外部插件目录 ${target}（${directChild}）`,
      }
    }
  }
  if (isValidNpmPackageName(target)) {
    const nodeModulesDir = join(pluginsDir, 'node_modules')
    const directPkgDir = join(nodeModulesDir, ...target.split('/'))
    if (
      deps[target] !== undefined ||
      (isInsideDir(nodeModulesDir, directPkgDir) && lstatExists(directPkgDir))
    ) {
      return removeNpmPackage(pluginsDir, target, target, deps, options.npmBin)
    }
  }

  return {
    ok: false,
    action: 'remove',
    pluginsDir,
    message: `未找到已安装的外部插件：${target}`,
  }
}

export async function updateUserPlugins(options: {
  readonly pluginsDir: string
  readonly target?: string
  readonly registry?: string
  readonly npmBin?: string
}): Promise<PluginOperationResult> {
  const pluginsDir = resolve(options.pluginsDir)
  const scan = scanUserPlugins(pluginsDir)
  const deps = readInstalledNpmDeps(pluginsDir)
  const registry =
    options.registry !== undefined ? validateRegistryUrl(options.registry) : undefined
  if (options.registry !== undefined && registry === null) {
    return {
      ok: false,
      action: 'update',
      pluginsDir,
      message: `非法 registry 地址：${options.registry}`,
    }
  }

  let targets: string[]
  if (options.target !== undefined) {
    const target = options.target
    if (target.startsWith('-') || target.includes('..')) {
      return { ok: false, action: 'update', pluginsDir, message: `非法插件标识：${target}` }
    }
    const found = scan.plugins.find((p) => p.manifest.id === target || p.packageName === target)
    if (found === undefined) {
      return {
        ok: false,
        action: 'update',
        pluginsDir,
        message: `未找到已安装的外部插件：${target}`,
        ...(scan.errors.length > 0 ? { errors: scan.errors } : {}),
      }
    }
    if (found.source === 'user-dropin' || found.packageName === undefined || deps[found.packageName] === undefined) {
      return {
        ok: false,
        action: 'update',
        pluginsDir,
        message: `插件 ${found.manifest.id} 是本地解包目录，不支持通过 npm 更新`,
      }
    }
    if (!isValidNpmPackageName(found.packageName)) {
      return {
        ok: false,
        action: 'update',
        pluginsDir,
        message: `插件 ${found.manifest.id} 的包名非法：${found.packageName}`,
      }
    }
    targets = [found.packageName]
  } else {
    targets = Object.keys(deps).sort((a, b) => a.localeCompare(b))
    if (targets.length === 0) {
      return {
        ok: true,
        action: 'update',
        pluginsDir,
        message: '当前没有由 npm 管理的外部插件需要更新',
        plugins: scan.plugins,
        errors: scan.errors,
      }
    }
  }

  saveSnapshot(pluginsDir)
  const npmArgs = ['update', '--prefix', pluginsDir, '--no-audit', '--no-fund']
  if (registry) npmArgs.push('--registry', registry)
  npmArgs.push(...targets)

  const res = await runNpmCommand({
    cwd: pluginsDir,
    args: npmArgs,
    ...(options.npmBin !== undefined ? { npmBin: options.npmBin } : {}),
  })
  if (res.code !== 0) {
    const rolledBack = rollbackSnapshot(pluginsDir)
    return {
      ok: false,
      action: 'update',
      pluginsDir,
      rolledBack,
      message: `更新插件失败（exit=${res.code}）：${res.stderr.trim() || '未知错误'}`,
    }
  }

  const after = scanUserPlugins(pluginsDir)
  const brokenTargets: string[] = []
  for (const pkgName of targets) {
    const pkgDir = join(pluginsDir, 'node_modules', ...pkgName.split('/'))
    const realPkgDir = tryRealpath(pkgDir)
    const hasPkgErr = after.errors.some(
      (e) => e.location === pkgDir || (realPkgDir !== undefined && e.location === realPkgDir),
    )
    const stillValid = after.plugins.some((p) => p.packageName === pkgName)
    if (hasPkgErr || !stillValid) {
      brokenTargets.push(pkgName)
    }
  }

  if (brokenTargets.length > 0) {
    return {
      ok: false,
      action: 'update',
      pluginsDir,
      message: `更新后部分插件校验失败：${brokenTargets.join(', ')}`,
      plugins: after.plugins,
      errors: after.errors,
    }
  }

  const errorSuffix =
    after.errors.length > 0 ? `（另检测到 ${after.errors.length} 个异常插件）` : ''
  return {
    ok: true,
    action: 'update',
    pluginsDir,
    message: `已完成更新：${targets.join(', ')}${errorSuffix}`,
    plugins: after.plugins,
    errors: after.errors,
  }
}

export async function runPluginCommand(
  argv: readonly string[],
  version: string,
  deps: PluginCommandDeps = {},
): Promise<number> {
  const out = deps.out ?? ((text: string) => console.log(text))
  const err = deps.err ?? ((text: string) => console.error(text))

  const parsed = parsePluginArgs(argv)
  if (!parsed.ok) {
    err(`[bio] ${parsed.error}`)
    return 2
  }

  const { args } = parsed
  if (args.showHelp) {
    out(formatPluginHelpText(version))
    return 0
  }

  const pluginsDir = resolve(
    args.pluginsDir ??
      deps.pluginsDir ??
      resolveDefaultPluginsDir(process.platform, deps.env ?? process.env),
  )

  let result: PluginOperationResult
  switch (args.action) {
    case 'list': {
      const scan = scanUserPlugins(pluginsDir)
      result = {
        ok: true,
        action: 'list',
        pluginsDir: scan.pluginsDir,
        message:
          scan.plugins.length === 0
            ? `外部插件目录为空（${scan.pluginsDir}）`
            : `已发现 ${scan.plugins.length} 个外部插件（${scan.pluginsDir}）`,
        plugins: scan.plugins,
        errors: scan.errors,
      }
      break
    }
    case 'install':
      result = await installUserPlugin(args.target!, {
        pluginsDir,
        ...(args.registry !== undefined ? { registry: args.registry } : {}),
        ...(deps.npmBin !== undefined ? { npmBin: deps.npmBin } : {}),
      })
      break
    case 'remove':
      result = await removeUserPlugin(args.target!, {
        pluginsDir,
        ...(deps.npmBin !== undefined ? { npmBin: deps.npmBin } : {}),
      })
      break
    case 'update':
      result = await updateUserPlugins({
        pluginsDir,
        ...(args.target !== undefined ? { target: args.target } : {}),
        ...(args.registry !== undefined ? { registry: args.registry } : {}),
        ...(deps.npmBin !== undefined ? { npmBin: deps.npmBin } : {}),
      })
      break
  }

  if (args.json) {
    out(JSON.stringify(result, null, 2))
    return result.ok ? 0 : 1
  }

  if (!result.ok) {
    err(`[bio] ${result.message}`)
    for (const scanErr of result.errors ?? []) {
      err(`  ! 异常插件（${scanErr.location}）：${scanErr.reason}`)
    }
    return 1
  }

  out(`[bio] ${result.message}`)
  if (args.action === 'list' || args.action === 'update') {
    for (const entry of result.plugins ?? []) {
      const ver = entry.version ? `@${entry.version}` : ''
      const pkg = entry.packageName ? ` (${entry.packageName}${ver})` : ''
      const kind = entry.source === 'user-package' ? 'npm' : 'dropin'
      out(`  - ${entry.manifest.id}: ${entry.manifest.name ?? entry.manifest.id}${pkg} [${kind}, ${entry.manifest.trustLevel ?? 'community'}]`)
    }
    for (const scanErr of result.errors ?? []) {
      err(`  ! 异常插件（${scanErr.location}）：${scanErr.reason}`)
    }
  }
  return 0
}
