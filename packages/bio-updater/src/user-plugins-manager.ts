/**
 * 外部用户插件管理共享引擎（Phase 2 / Phase 3）：
 *
 * - 零工作区依赖：通过 `ScanUserPluginsFn` 依赖注入与 `@building-in-one/bio-host` 解耦；
 * - 供 CLI（`bio plugin`）与 Web 服务端控制器（`UserPluginManagerController`）共用；
 * - 保留全部安全不变量：`assertSafeDropinTree`、包名/版本白名单、`validateRegistryUrl`、
 *   快照与失败回滚、`npm-cli.js` + `shell: false`、异常插件清理。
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

import { isValidNpmPackageName, isValidNpmPackageSpec } from './semver.ts'
import {
  DEFAULT_NPM_REGISTRY,
  checkForUpdates,
  rollbackSnapshot,
  runNpmCommand,
  saveSnapshot,
  validateRegistryUrl,
  type RunNpmCommandResult,
} from './updater.ts'

const OFFICIAL_PACKAGE_SCOPE = '@building-in-one/'

/**
 * npm 在“源不可用 / tarball 缺失”时给出的错误码。
 *
 * 国内用户常在 `.npmrc` 里配置 npmmirror；镜像同步滞后时，官方包会出现
 * `E404`（例如 @building-in-one/draft-wasm 的 CDN tarball 缺失），随后 npm
 * 还会打印清理目录失败的 warn。那类 warn 只是失败后的清理副产物，不能作为
 * 是否重试的判据；这里只认真正的 registry/tarball 错误，避免把目录权限、
 * 文件占用之类的失败也当成网络问题重试。
 */
const RETRYABLE_REGISTRY_ERROR_RE =
  /\b(?:E404|ETARGET|EINTEGRITY|EBADSIZE|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNABORTED|ERR_SOCKET_TIMEOUT)\b/i

function isOfficialNpmPackage(name: string): boolean {
  return name.startsWith(OFFICIAL_PACKAGE_SCOPE)
}

/**
 * 是否值得在失败后改用 npm 官方源重试。
 *
 * 只对 @building-in-one/* 安装目标启用；用户自己的第三方插件仍走用户配置的
 * registry，避免无意把私有/公司源里的包改从公网获取。已有显式 registry 且
 * 本来就是官方源时也不重复请求。
 */
function shouldRetryWithOfficialRegistry(options: {
  readonly targetNames: readonly string[]
  readonly registry: string | undefined
  readonly result: RunNpmCommandResult
}): boolean {
  if (options.result.code === 0) return false
  if (!options.targetNames.some(isOfficialNpmPackage)) return false
  if (options.registry === DEFAULT_NPM_REGISTRY) return false
  const output = `${options.result.stdout}\n${options.result.stderr}`
  return RETRYABLE_REGISTRY_ERROR_RE.test(output)
}

export type UserPluginSource = 'user-package' | 'user-dropin'

export interface UserPluginManifestSummary {
  readonly id: string
  readonly name?: string | undefined
  readonly trustLevel?: string | undefined
}

export interface UserPluginRecord {
  readonly manifest: UserPluginManifestSummary
  readonly source: UserPluginSource
  readonly rootDir: string
  readonly packageName?: string | undefined
  readonly version?: string | undefined
  readonly description?: string | undefined
}

export interface UserPluginScanErrorRecord {
  readonly location: string
  readonly id?: string | undefined
  readonly reason: string
}

export interface UserPluginScanOutcome<TPlugin extends UserPluginRecord = UserPluginRecord> {
  readonly pluginsDir: string
  readonly exists: boolean
  readonly plugins: readonly TPlugin[]
  readonly errors: readonly UserPluginScanErrorRecord[]
}

export type ScanUserPluginsFn<TPlugin extends UserPluginRecord = UserPluginRecord> = (
  pluginsDir: string,
) => UserPluginScanOutcome<TPlugin>

export type UserPluginAction = 'list' | 'install' | 'remove' | 'update'

export type UserPluginFailureCode =
  | 'invalid-input'
  | 'invalid-registry'
  | 'not-found'
  | 'conflict'
  | 'npm-failed'
  | 'verify-failed'
  | 'remove-failed'

export interface UserPluginOperationResult<TPlugin extends UserPluginRecord = UserPluginRecord> {
  readonly ok: boolean
  readonly action: UserPluginAction
  readonly pluginsDir: string
  readonly message: string
  readonly plugins?: readonly TPlugin[]
  readonly errors?: readonly UserPluginScanErrorRecord[]
  readonly plugin?: TPlugin
  readonly rolledBack?: boolean
  readonly updatedPackages?: readonly string[]
  readonly code?: UserPluginFailureCode
}

export interface InstallUserPluginOptions<TPlugin extends UserPluginRecord = UserPluginRecord> {
  readonly pluginsDir: string
  readonly scanUserPlugins: ScanUserPluginsFn<TPlugin>
  readonly registry?: string
  readonly npmBin?: string
  readonly allowLocalPath?: boolean
  readonly onProgress?: (stage: string, detail: string) => void
}

export interface RemoveUserPluginOptions<TPlugin extends UserPluginRecord = UserPluginRecord> {
  readonly pluginsDir: string
  readonly scanUserPlugins: ScanUserPluginsFn<TPlugin>
  readonly npmBin?: string
}

export interface UpdateUserPluginsOptions<TPlugin extends UserPluginRecord = UserPluginRecord> {
  readonly pluginsDir: string
  readonly scanUserPlugins: ScanUserPluginsFn<TPlugin>
  readonly target?: string
  readonly registry?: string
  readonly npmBin?: string
  readonly onProgress?: (stage: string, detail: string) => void
}

export interface UserPluginUpdateInfo {
  readonly id: string
  readonly name?: string
  readonly source: UserPluginSource
  readonly packageName?: string
  readonly currentVersion: string | null
  readonly latestVersion: string | null
  readonly hasUpdate: boolean
  readonly isBreaking: boolean
  readonly checkedAt: string | null
  readonly registry?: string
  readonly error?: string
}

export interface CheckUserPluginUpdatesOptions<TPlugin extends UserPluginRecord = UserPluginRecord> {
  readonly pluginsDir: string
  readonly scanUserPlugins: ScanUserPluginsFn<TPlugin>
  readonly registry?: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export type CheckUserPluginUpdatesResult =
  | {
      readonly ok: true
      readonly pluginsDir: string
      readonly updates: readonly UserPluginUpdateInfo[]
      readonly errors: readonly UserPluginScanErrorRecord[]
    }
  | {
      readonly ok: false
      readonly pluginsDir: string
      readonly updates: readonly UserPluginUpdateInfo[]
      readonly errors: readonly UserPluginScanErrorRecord[]
      readonly message: string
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

/** 校验插件标识（plugin id / drop-in 目录名 / npm 包名），拒绝空值、选项注入与路径穿越。 */
export function isSafePluginIdentifier(target: string): boolean {
  if (
    target === '' ||
    target.trim() !== target ||
    target === '.' ||
    /[\s\0]/.test(target) ||
    target.startsWith('-') ||
    target.includes('..') ||
    target.includes('\\')
  ) {
    return false
  }
  if (target.includes('/')) {
    return target.startsWith('@') && isValidNpmPackageName(target)
  }
  return true
}

/** 递归校验本地解包插件目录内无悬空或越界符号链接。 */
export function assertSafeDropinTree(realRoot: string, currentDir: string = realRoot): void {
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

async function installDropinDir<TPlugin extends UserPluginRecord>(
  realLocalDir: string,
  pluginsDir: string,
  scanUserPlugins: ScanUserPluginsFn<TPlugin>,
  onProgress?: (stage: string, detail: string) => void,
): Promise<UserPluginOperationResult<TPlugin>> {
  mkdirSync(pluginsDir, { recursive: true })
  const stagingParent = mkdtempSync(join(pluginsDir, '.bio-staging-'))
  const stagingCopy = join(stagingParent, 'candidate')
  try {
    onProgress?.('copy', `正在复制本地插件目录 ${realLocalDir}...`)
    try {
      assertSafeDropinTree(realLocalDir)
      cpSync(realLocalDir, stagingCopy, { recursive: true, dereference: true })
    } catch (error) {
      return {
        ok: false,
        action: 'install',
        pluginsDir,
        code: 'invalid-input',
        message: `复制本地插件目录失败：${error instanceof Error ? error.message : String(error)}`,
      }
    }
    onProgress?.('verify', '正在校验插件清单...')
    const probed = scanUserPlugins(stagingParent)
    if (probed.plugins.length === 0) {
      const reason = probed.errors[0]?.reason ?? '目录缺少合法的 bio.plugin.json 清单'
      return {
        ok: false,
        action: 'install',
        pluginsDir,
        code: 'verify-failed',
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
        code: 'conflict',
        message: `插件 ${candidate.manifest.id} 已存在（${conflict?.rootDir ?? destDir}）；请先执行 \`bio plugin remove ${candidate.manifest.id}\``,
      }
    }
    renameSync(stagingCopy, destDir)
    const after = scanUserPlugins(pluginsDir)
    const installed = after.plugins.find((p) => p.manifest.id === candidate.manifest.id)
    onProgress?.('done', `已安装本地插件 ${candidate.manifest.id}`)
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

function isSameScanError(a: UserPluginScanErrorRecord, b: UserPluginScanErrorRecord): boolean {
  return a.location === b.location && a.id === b.id && a.reason === b.reason
}

async function verifyPostInstall<TPlugin extends UserPluginRecord>(
  pluginsDir: string,
  expectedPkg: string,
  before: UserPluginScanOutcome<TPlugin>,
  scanUserPlugins: ScanUserPluginsFn<TPlugin>,
  npmBin?: string,
  onProgress?: (stage: string, detail: string) => void,
): Promise<UserPluginOperationResult<TPlugin>> {
  if (!isValidNpmPackageName(expectedPkg)) {
    const rolledBack = rollbackSnapshot(pluginsDir)
    onProgress?.('rollback', '插件包名非法，已回滚。')
    return {
      ok: false,
      action: 'install',
      pluginsDir,
      rolledBack,
      code: 'invalid-input',
      message: `非法 npm 包名：${expectedPkg}`,
    }
  }

  onProgress?.('verify', `正在校验插件 ${expectedPkg}...`)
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
    onProgress?.('done', `已安装插件 ${installed.manifest.id}`)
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
  onProgress?.('rollback', '插件清单校验失败，已回滚。')
  const failureErr = pkgScanErr ?? dupIdErr
  return {
    ok: false,
    action: 'install',
    pluginsDir,
    rolledBack,
    code: 'verify-failed',
    message:
      failureErr !== undefined
        ? `包 ${expectedPkg} 的插件清单不合法或 id 冲突，已回滚：${failureErr.reason}`
        : `包 ${expectedPkg} 未包含有效的 BiO 插件清单（缺少 package.json#bioPlugin 或 bio.plugin.json），已回滚`,
  }
}

/**
 * 安装外部插件（支持 npm 包名/版本说明；`allowLocalPath: true` 时也支持本地目录）。
 * HTTP 服务调用时必须传 `allowLocalPath: false`。
 */
export async function installUserPlugin<TPlugin extends UserPluginRecord = UserPluginRecord>(
  target: string,
  options: InstallUserPluginOptions<TPlugin>,
): Promise<UserPluginOperationResult<TPlugin>> {
  const pluginsDir = resolve(options.pluginsDir)
  const allowLocalPath = options.allowLocalPath ?? true

  if (allowLocalPath) {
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
            code: 'invalid-input',
            message: `安装目标不是目录：${target}`,
          }
        }
      } catch (error) {
        return {
          ok: false,
          action: 'install',
          pluginsDir,
          code: 'invalid-input',
          message: `无法读取本地目录 ${target}：${error instanceof Error ? error.message : String(error)}`,
        }
      }

      const pkgName = readLocalPackageName(realLocalDir)
      if (pkgName === undefined) {
        return installDropinDir(realLocalDir, pluginsDir, options.scanUserPlugins, options.onProgress)
      }
      if (!isValidNpmPackageName(pkgName)) {
        return {
          ok: false,
          action: 'install',
          pluginsDir,
          code: 'invalid-input',
          message: `本地插件 package.json 的包名非法：${pkgName}`,
        }
      }

      const before = options.scanUserPlugins(pluginsDir)
      options.onProgress?.('backup', '正在备份当前插件清单...')
      ensurePluginsPackageManifest(pluginsDir)
      saveSnapshot(pluginsDir)
      options.onProgress?.('install', `正在安装本地 npm 插件 ${pkgName}...`)
      const installResult = await runNpmCommand({
        cwd: pluginsDir,
        args: ['install', '--prefix', pluginsDir, '--no-audit', '--no-fund', '--save', realLocalDir],
        ...(options.npmBin !== undefined ? { npmBin: options.npmBin } : {}),
      })
      if (installResult.code !== 0) {
        const rolledBack = rollbackSnapshot(pluginsDir)
        options.onProgress?.('rollback', '安装失败，已恢复旧插件清单。')
        return {
          ok: false,
          action: 'install',
          pluginsDir,
          rolledBack,
          code: 'npm-failed',
          message: `安装本地 npm 插件失败：${installResult.stderr.trim() || `exit=${installResult.code}`}`,
        }
      }
      return verifyPostInstall(
        pluginsDir,
        pkgName,
        before,
        options.scanUserPlugins,
        options.npmBin,
        options.onProgress,
      )
    }

    if (isLocalPathSyntax(target)) {
      return {
        ok: false,
        action: 'install',
        pluginsDir,
        code: 'invalid-input',
        message: `本地插件目录不存在：${resolvedLocal}`,
      }
    }
  } else if (isLocalPathSyntax(target)) {
    return {
      ok: false,
      action: 'install',
      pluginsDir,
      code: 'invalid-input',
      message: `不允许通过本地路径安装插件：${target}（仅支持合法 npm 包名及可选安全版本/标签）`,
    }
  }

  if (!isValidNpmPackageSpec(target)) {
    return {
      ok: false,
      action: 'install',
      pluginsDir,
      code: 'invalid-input',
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
      code: 'invalid-registry',
      message: `非法 registry 地址：${options.registry}`,
    }
  }
  const npmRegistry = registry ?? undefined

  const expectedPkg = extractPackageNameFromSpec(target)
  const before = options.scanUserPlugins(pluginsDir)
  options.onProgress?.('backup', '正在备份当前插件清单...')
  ensurePluginsPackageManifest(pluginsDir)
  saveSnapshot(pluginsDir)
  const installArgsFor = (registryForArgs: string | undefined): string[] => {
    const args = ['install', '--prefix', pluginsDir, '--no-audit', '--no-fund', '--save']
    if (registryForArgs) args.push('--registry', registryForArgs)
    args.push(target)
    return args
  }

  options.onProgress?.('install', `正在安装 ${target}...`)
  let res = await runNpmCommand({
    cwd: pluginsDir,
    args: installArgsFor(npmRegistry),
    ...(options.npmBin !== undefined ? { npmBin: options.npmBin } : {}),
  })
  let fallbackUsed = false
  if (
    res.code !== 0 &&
    shouldRetryWithOfficialRegistry({ targetNames: [expectedPkg], registry: npmRegistry, result: res })
  ) {
    // 先恢复清单与锁文件，避免第一次失败留下的 npmmirror tarball 地址在
    // 官方源重试时继续生效。node_modules 的残余交给 npm 自己重新 reify。
    rollbackSnapshot(pluginsDir)
    fallbackUsed = true
    options.onProgress?.('install', `当前 npm 源安装失败，改用官方 npm 源重试 ${target}...`)
    res = await runNpmCommand({
      cwd: pluginsDir,
      args: installArgsFor(DEFAULT_NPM_REGISTRY),
      ...(options.npmBin !== undefined ? { npmBin: options.npmBin } : {}),
    })
  }
  if (res.code !== 0) {
    const rolledBack = rollbackSnapshot(pluginsDir)
    options.onProgress?.('rollback', '安装失败，已恢复旧插件清单。')
    return {
      ok: false,
      action: 'install',
      pluginsDir,
      rolledBack,
      code: 'npm-failed',
      message:
        `npm 安装 ${target} 失败（exit=${res.code}）：${res.stderr.trim() || '未知错误'}` +
        (fallbackUsed ? '（已改用官方 npm 源重试）' : ''),
    }
  }

  return verifyPostInstall(
    pluginsDir,
    expectedPkg,
    before,
    options.scanUserPlugins,
    options.npmBin,
    options.onProgress,
  )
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

async function removeNpmPackage<TPlugin extends UserPluginRecord>(
  pluginsDir: string,
  pkgName: string,
  displayId: string,
  deps: Readonly<Record<string, string>>,
  npmBin: string | undefined,
  matchedPlugin?: TPlugin,
): Promise<UserPluginOperationResult<TPlugin>> {
  if (!isValidNpmPackageName(pkgName)) {
    return {
      ok: false,
      action: 'remove',
      pluginsDir,
      code: 'invalid-input',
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
        code: 'npm-failed',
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
    code: 'remove-failed',
    message: `无法移除插件 ${displayId}（未找到可控安装位置）`,
  }
}

/** 卸载或移除已安装（或损坏）的外部插件。 */
export async function removeUserPlugin<TPlugin extends UserPluginRecord = UserPluginRecord>(
  target: string,
  options: RemoveUserPluginOptions<TPlugin>,
): Promise<UserPluginOperationResult<TPlugin>> {
  const pluginsDir = resolve(options.pluginsDir)
  if (!isSafePluginIdentifier(target)) {
    return {
      ok: false,
      action: 'remove',
      pluginsDir,
      code: 'invalid-input',
      message: `非法插件标识：${target}`,
    }
  }

  const scan = options.scanUserPlugins(pluginsDir)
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
          code: 'remove-failed',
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
        code: 'remove-failed',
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
    code: 'not-found',
    message: `未找到已安装的外部插件：${target}`,
  }
}

/** 更新指定或全部由 npm 管理的外部插件。 */
export async function updateUserPlugins<TPlugin extends UserPluginRecord = UserPluginRecord>(
  options: UpdateUserPluginsOptions<TPlugin>,
): Promise<UserPluginOperationResult<TPlugin>> {
  const pluginsDir = resolve(options.pluginsDir)
  const registry =
    options.registry !== undefined ? validateRegistryUrl(options.registry) : undefined
  if (options.registry !== undefined && registry === null) {
    return {
      ok: false,
      action: 'update',
      pluginsDir,
      code: 'invalid-registry',
      message: `非法 registry 地址：${options.registry}`,
    }
  }
  const npmRegistry = registry ?? undefined

  const scan = options.scanUserPlugins(pluginsDir)
  const deps = readInstalledNpmDeps(pluginsDir)

  let targets: string[]
  if (options.target !== undefined) {
    const target = options.target
    if (!isSafePluginIdentifier(target)) {
      return {
        ok: false,
        action: 'update',
        pluginsDir,
        code: 'invalid-input',
        message: `非法插件标识：${target}`,
      }
    }
    const found = scan.plugins.find((p) => p.manifest.id === target || p.packageName === target)
    if (found === undefined) {
      return {
        ok: false,
        action: 'update',
        pluginsDir,
        code: 'not-found',
        message: `未找到已安装的外部插件：${target}`,
        ...(scan.errors.length > 0 ? { errors: scan.errors } : {}),
      }
    }
    if (found.source === 'user-dropin' || found.packageName === undefined || deps[found.packageName] === undefined) {
      return {
        ok: false,
        action: 'update',
        pluginsDir,
        code: 'invalid-input',
        message: `插件 ${found.manifest.id} 是本地解包目录，不支持通过 npm 更新`,
      }
    }
    if (!isValidNpmPackageName(found.packageName)) {
      return {
        ok: false,
        action: 'update',
        pluginsDir,
        code: 'invalid-input',
        message: `插件 ${found.manifest.id} 的包名非法：${found.packageName}`,
      }
    }
    targets = [found.packageName]
  } else {
    targets = Object.keys(deps).sort((a, b) => a.localeCompare(b))
    if (targets.length === 0) {
      options.onProgress?.('done', '当前没有由 npm 管理的外部插件需要更新')
      return {
        ok: true,
        action: 'update',
        pluginsDir,
        message: '当前没有由 npm 管理的外部插件需要更新',
        plugins: scan.plugins,
        errors: scan.errors,
        updatedPackages: [],
      }
    }
  }

  options.onProgress?.('backup', '正在备份当前插件清单...')
  saveSnapshot(pluginsDir)
  const updateArgsFor = (registryForArgs: string | undefined): string[] => {
    const args = ['update', '--prefix', pluginsDir, '--no-audit', '--no-fund']
    if (registryForArgs) args.push('--registry', registryForArgs)
    args.push(...targets)
    return args
  }

  options.onProgress?.('update', `正在更新 ${targets.join(', ')}...`)
  let res = await runNpmCommand({
    cwd: pluginsDir,
    args: updateArgsFor(npmRegistry),
    ...(options.npmBin !== undefined ? { npmBin: options.npmBin } : {}),
  })
  let fallbackUsed = false
  if (
    res.code !== 0 &&
    shouldRetryWithOfficialRegistry({ targetNames: targets, registry: npmRegistry, result: res })
  ) {
    rollbackSnapshot(pluginsDir)
    fallbackUsed = true
    options.onProgress?.(
      'update',
      `当前 npm 源更新失败，改用官方 npm 源重试 ${targets.join(', ')}...`,
    )
    res = await runNpmCommand({
      cwd: pluginsDir,
      args: updateArgsFor(DEFAULT_NPM_REGISTRY),
      ...(options.npmBin !== undefined ? { npmBin: options.npmBin } : {}),
    })
  }
  if (res.code !== 0) {
    const rolledBack = rollbackSnapshot(pluginsDir)
    options.onProgress?.('rollback', '更新失败，已恢复旧插件清单。')
    return {
      ok: false,
      action: 'update',
      pluginsDir,
      rolledBack,
      code: 'npm-failed',
      message:
        `更新插件失败（exit=${res.code}）：${res.stderr.trim() || '未知错误'}` +
        (fallbackUsed ? '（已改用官方 npm 源重试）' : ''),
    }
  }

  options.onProgress?.('verify', '正在校验更新后的插件清单...')
  const after = options.scanUserPlugins(pluginsDir)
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
      code: 'verify-failed',
      message: `更新后部分插件校验失败：${brokenTargets.join(', ')}`,
      plugins: after.plugins,
      errors: after.errors,
    }
  }

  const errorSuffix =
    after.errors.length > 0 ? `（另检测到 ${after.errors.length} 个异常插件）` : ''
  options.onProgress?.('done', `已完成更新：${targets.join(', ')}`)
  return {
    ok: true,
    action: 'update',
    pluginsDir,
    message: `已完成更新：${targets.join(', ')}${errorSuffix}`,
    plugins: after.plugins,
    errors: after.errors,
    updatedPackages: targets,
  }
}

/**
 * 检查外部用户插件是否有可用更新：
 * - `user-package`（且具备合法 `packageName` 与 `version`）通过 `checkForUpdates` 查询 registry；
 * - `user-dropin` 跳过网络请求，直接返回 `hasUpdate: false`。
 */
export async function checkUserPluginUpdates<TPlugin extends UserPluginRecord = UserPluginRecord>(
  options: CheckUserPluginUpdatesOptions<TPlugin>,
): Promise<CheckUserPluginUpdatesResult> {
  const pluginsDir = resolve(options.pluginsDir)
  const validatedRegistry =
    options.registry !== undefined ? validateRegistryUrl(options.registry) : undefined
  if (options.registry !== undefined && validatedRegistry === null) {
    return {
      ok: false,
      pluginsDir,
      updates: [],
      errors: [],
      message: `非法 registry 地址（仅允许 http/https）：${options.registry}`,
    }
  }

  const scan = options.scanUserPlugins(pluginsDir)
  const updates = await Promise.all(
    scan.plugins.map(async (plugin): Promise<UserPluginUpdateInfo> => {
      const baseName = plugin.manifest.name !== undefined ? { name: plugin.manifest.name } : {}
      if (plugin.source === 'user-dropin') {
        return {
          id: plugin.manifest.id,
          ...baseName,
          source: 'user-dropin',
          currentVersion: plugin.version ?? null,
          latestVersion: null,
          hasUpdate: false,
          isBreaking: false,
          checkedAt: null,
        }
      }

      if (
        plugin.packageName === undefined ||
        !isValidNpmPackageName(plugin.packageName) ||
        plugin.version === undefined ||
        plugin.version.trim() === ''
      ) {
        return {
          id: plugin.manifest.id,
          ...baseName,
          source: 'user-package',
          ...(plugin.packageName !== undefined ? { packageName: plugin.packageName } : {}),
          currentVersion: plugin.version ?? null,
          latestVersion: null,
          hasUpdate: false,
          isBreaking: false,
          checkedAt: null,
          error: '缺少合法的 packageName 或 version，无法检查更新',
        }
      }

      const status = await checkForUpdates({
        packageName: plugin.packageName,
        currentVersion: plugin.version,
        enabled: true,
        force: true,
        ...(validatedRegistry ? { registry: validatedRegistry } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
      })

      return {
        id: plugin.manifest.id,
        ...baseName,
        source: 'user-package',
        packageName: plugin.packageName,
        currentVersion: plugin.version,
        latestVersion: status.latestVersion,
        hasUpdate: status.hasUpdate,
        isBreaking: status.isBreaking,
        checkedAt: status.checkedAt,
        registry: status.registry,
        ...(status.error !== undefined ? { error: status.error } : {}),
      }
    }),
  )

  return {
    ok: true,
    pluginsDir: scan.pluginsDir,
    updates,
    errors: scan.errors,
  }
}
