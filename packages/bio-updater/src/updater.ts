/**
 * 后台静默检查更新 + 本地缓存 + 受控安装与回滚。
 */

import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'

import {
  compareSemver,
  isAllowedPackageName,
  isBreakingUpgrade,
  parseSemver,
} from './semver.ts'

export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org'
export const DEFAULT_CACHE_TTL_MS = 12 * 60 * 60 * 1000
export const RESTART_EXIT_CODE = 75

const requireFromHere = createRequire(import.meta.url)

export interface UpdateStatus {
  readonly enabled: boolean
  readonly packageName: string
  readonly currentVersion: string
  readonly latestVersion: string | null
  readonly hasUpdate: boolean
  readonly isBreaking: boolean
  readonly checkedAt: string | null
  readonly fromCache: boolean
  readonly registry: string
  readonly error: string | undefined
}

export interface CheckUpdateOptions {
  readonly packageName: string
  readonly currentVersion: string
  readonly enabled?: boolean
  readonly registry?: string
  readonly cachePath?: string
  readonly ttlMs?: number
  readonly force?: boolean
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
}

interface CachedRecord {
  readonly packageName: string
  readonly latestVersion: string
  readonly checkedAt: string
  readonly registry: string
}

function readCache(cachePath: string | undefined): CachedRecord | null {
  if (!cachePath || !existsSync(cachePath)) return null
  try {
    const raw = JSON.parse(readFileSync(cachePath, 'utf8')) as Partial<CachedRecord>
    if (
      typeof raw.packageName === 'string' &&
      typeof raw.latestVersion === 'string' &&
      typeof raw.checkedAt === 'string' &&
      typeof raw.registry === 'string'
    ) {
      return raw as CachedRecord
    }
  } catch {
    // 缓存文件损坏时忽略并重新拉取
  }
  return null
}

function writeCache(cachePath: string | undefined, record: CachedRecord): void {
  if (!cachePath) return
  try {
    mkdirSync(dirname(cachePath), { recursive: true })
    writeFileSync(cachePath, JSON.stringify(record, null, 2) + '\n', 'utf8')
  } catch {
    // 缓存写入失败不阻断检查流程
  }
}

const DEFAULT_INSTALL_TIMEOUT_MS = 5 * 60 * 1000
const DEFAULT_INSTALL_MAX_BUFFER = 10 * 1024 * 1024

const UNSAFE_REGISTRY_CHARS_RE = /[&|<>^%;\s"'$\x60!\\]/

/** 校验自定义 npm registry 地址仅允许 http: 或 https: 协议，并拒绝空白与 shell 元字符。 */
export function validateRegistryUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (trimmed === '' || UNSAFE_REGISTRY_CHARS_RE.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return trimmed
  } catch {
    return null
  }
}

/**
 * 检查指定 `@building-in-one/*` 包的最新版本。
 * 离线或超时时返回带 `error` 说明的状态对象，绝不抛异常影响主程序运行。
 */
export async function checkForUpdates(options: CheckUpdateOptions): Promise<UpdateStatus> {
  const enabled = options.enabled ?? true
  const rawRegistry = options.registry || DEFAULT_NPM_REGISTRY
  const validatedRegistry = validateRegistryUrl(rawRegistry)
  const registry = validatedRegistry ?? DEFAULT_NPM_REGISTRY
  const ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS

  if (!enabled) {
    return {
      enabled: false,
      packageName: options.packageName,
      currentVersion: options.currentVersion,
      latestVersion: null,
      hasUpdate: false,
      isBreaking: false,
      checkedAt: null,
      fromCache: false,
      registry,
      error: undefined,
    }
  }

  if (validatedRegistry === null) {
    return {
      enabled: true,
      packageName: options.packageName,
      currentVersion: options.currentVersion,
      latestVersion: null,
      hasUpdate: false,
      isBreaking: false,
      checkedAt: null,
      fromCache: false,
      registry: rawRegistry,
      error: `非法 registry 地址（仅允许 http/https）：${rawRegistry}`,
    }
  }

  if (!options.force) {
    const cached = readCache(options.cachePath)
    if (
      cached &&
      cached.packageName === options.packageName &&
      cached.registry === registry &&
      Date.now() - Date.parse(cached.checkedAt) < ttlMs
    ) {
      const hasUpdate = compareSemver(cached.latestVersion, options.currentVersion) > 0
      return {
        enabled: true,
        packageName: options.packageName,
        currentVersion: options.currentVersion,
        latestVersion: cached.latestVersion,
        hasUpdate,
        isBreaking: hasUpdate && isBreakingUpgrade(options.currentVersion, cached.latestVersion),
        checkedAt: cached.checkedAt,
        fromCache: true,
        registry,
        error: undefined,
      }
    }
  }

  const fetchFn = options.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 6000)

  try {
    const url = `${registry}/${encodeURIComponent(options.packageName)}/latest`
    const res = await fetchFn(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!res.ok) {
      return {
        enabled: true,
        packageName: options.packageName,
        currentVersion: options.currentVersion,
        latestVersion: null,
        hasUpdate: false,
        isBreaking: false,
        checkedAt: new Date().toISOString(),
        fromCache: false,
        registry,
        error: `npm registry 返回 HTTP ${res.status}`,
      }
    }
    const data = (await res.json()) as { version?: unknown }
    const latestVersion = typeof data.version === 'string' ? data.version.trim() : ''
    if (!parseSemver(latestVersion)) {
      return {
        enabled: true,
        packageName: options.packageName,
        currentVersion: options.currentVersion,
        latestVersion: null,
        hasUpdate: false,
        isBreaking: false,
        checkedAt: new Date().toISOString(),
        fromCache: false,
        registry,
        error: 'registry 响应缺少合法 version 字段',
      }
    }

    const checkedAt = new Date().toISOString()
    writeCache(options.cachePath, {
      packageName: options.packageName,
      latestVersion,
      checkedAt,
      registry,
    })

    const hasUpdate = compareSemver(latestVersion, options.currentVersion) > 0
    return {
      enabled: true,
      packageName: options.packageName,
      currentVersion: options.currentVersion,
      latestVersion,
      hasUpdate,
      isBreaking: hasUpdate && isBreakingUpgrade(options.currentVersion, latestVersion),
      checkedAt,
      fromCache: false,
      registry,
      error: undefined,
    }
  } catch (err) {
    return {
      enabled: true,
      packageName: options.packageName,
      currentVersion: options.currentVersion,
      latestVersion: null,
      hasUpdate: false,
      isBreaking: false,
      checkedAt: new Date().toISOString(),
      fromCache: false,
      registry,
      error: err instanceof Error ? err.message : String(err),
    }
  } finally {
    clearTimeout(timer)
  }
}

export interface PackageUpdateSpec {
  readonly name: string
  readonly version: string
}

export interface ApplyUpdateOptions {
  readonly targetDir: string
  readonly packages: readonly PackageUpdateSpec[]
  readonly registry?: string
  readonly npmBin?: string
  readonly onProgress?: (stage: string, detail: string) => void
}

export interface ApplyUpdateResult {
  readonly ok: boolean
  readonly rolledBack: boolean
  readonly message: string
}

const BACKUP_DIR_NAME = '.bio-update-backup'
const SNAPSHOT_FILES = ['package.json', 'package-lock.json'] as const

/** 对 `targetDir` 的 `package.json`（及锁文件）保存回滚快照。 */
export function saveSnapshot(targetDir: string): void {
  const backupDir = join(targetDir, BACKUP_DIR_NAME)
  rmSync(backupDir, { recursive: true, force: true })
  mkdirSync(backupDir, { recursive: true })
  for (const file of SNAPSHOT_FILES) {
    const src = join(targetDir, file)
    if (existsSync(src)) {
      copyFileSync(src, join(backupDir, file))
    }
  }
}

export interface RunNpmCommandOptions {
  readonly cwd: string
  readonly args: readonly string[]
  readonly npmBin?: string
  readonly timeoutMs?: number
}

export interface RunNpmCommandResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

const CMD_META_CHARS_RE = /[&|<>^%;\r\n"!\s()]/

/** 判断路径是否绝对路径（同时兼容在非 Windows 平台上测试 Windows 路径）。 */
function isAbsolutePathLike(value: string): boolean {
  return isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')
}

/**
 * 解析 `npm-cli.js` 路径，用于以 `shell: false` 直接通过 `process.execPath`
 * 执行 npm，避免 `cmd.exe` 注入与带空格路径问题。顺序是：
 * `npm_execpath` → `process.execPath` 旁的 npm → 随 bio-updater 打包的 npm。
 */
export function resolveNpmCliScript(
  env: Readonly<Record<string, string | undefined>> = process.env,
  execPath: string = process.execPath,
  existsFn: (path: string) => boolean = existsSync,
): string | null {
  const execPathEnv = env['npm_execpath']?.trim()
  if (execPathEnv) {
    // pnpm / 某些宿主会把 npm_execpath 设成相对路径；先按当前工作目录解析，
    // 否则进程 cwd 变化后会找不到随包 npm。
    const candidate = isAbsolutePathLike(execPathEnv) ? execPathEnv : resolve(execPathEnv)
    if (/(?:^|[\\/])npm-cli\.js$/i.test(candidate) && existsFn(candidate)) {
      return candidate
    }
  }
  const companion = join(dirname(execPath), 'node_modules/npm/bin/npm-cli.js')
  if (existsFn(companion)) {
    return companion
  }
  return resolveBundledNpmCliScript(existsFn)
}

/**
 * 解析随 `bio-updater` 一起打包的 npm CLI。
 *
 * 桌面安装包不依赖用户安装 Node/npm；Windows 安装 Bundle 时若回退到 `npm.cmd`，
 * 在没装 Node 的机器上会直接报 `npm.cmd 不是内部或外部命令`。npm 包的 exports
 * 只暴露 package.json，因此先解析 package.json，再拼出 `bin/npm-cli.js`。
 */
export function resolveBundledNpmCliScript(
  existsFn: (path: string) => boolean = existsSync,
): string | null {
  try {
    const npmPackageJson = requireFromHere.resolve('npm/package.json')
    const cli = join(dirname(npmPackageJson), 'bin', 'npm-cli.js')
    return existsFn(cli) ? cli : null
  } catch {
    return null
  }
}

export type NpmInvocation =
  | {
      readonly ok: true
      readonly command: string
      readonly args: readonly string[]
      readonly shell: boolean
      /**
       * 以 Electron / Node 可执行文件直接运行 npm-cli.js 时必须追加的环境变量。
       * Electron 可执行文件默认会把第一个参数当成 app 入口，只有设置
       * `ELECTRON_RUN_AS_NODE=1` 才会按 Node 运行脚本。
       */
      readonly env?: Readonly<Record<string, string>>
    }
  | { readonly ok: false; readonly reason: string }

/**
 * 计算 `runNpmCommand` 实际执行的命令与参数：
 * - 默认优先解析 `npm-cli.js`（npm_execpath、伴随 Node 的 npm，或随 bio-updater
 *   打包的 npm），以 `process.execPath` + `shell: false` 启动。桌面安装包因此
 *   不依赖用户另外安装 Node/npm；
 * - 若显式传入自定义 `.cmd`/`.bat` 或无法定位 `npm-cli.js` 而必须使用
 *   `shell: true`，则严格拒绝包含 `cmd.exe` 元字符的参数，防止命令注入。
 */
export function resolveNpmInvocation(
  options: Pick<RunNpmCommandOptions, 'args' | 'npmBin'>,
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  execPath: string = process.execPath,
  existsFn: (path: string) => boolean = existsSync,
): NpmInvocation {
  if (options.npmBin === undefined) {
    const npmCliPath = resolveNpmCliScript(env, execPath, existsFn)
    if (npmCliPath !== null) {
      return {
        ok: true,
        command: execPath,
        args: [npmCliPath, ...options.args],
        shell: false,
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }
    }
  }

  const npmBin = options.npmBin ?? (platform === 'win32' ? 'npm.cmd' : 'npm')
  const needsShell = platform === 'win32' && /\.(cmd|bat)$/i.test(npmBin)
  if (needsShell) {
    if (CMD_META_CHARS_RE.test(npmBin)) {
      return { ok: false, reason: `拒绝通过 cmd.exe 执行含不安全字符的 npmBin：${npmBin}` }
    }
    for (const arg of options.args) {
      if (CMD_META_CHARS_RE.test(arg)) {
        return { ok: false, reason: `拒绝向 cmd.exe 传递含不安全元字符的参数：${arg}` }
      }
    }
  }

  return {
    ok: true,
    command: npmBin,
    args: [...options.args],
    shell: needsShell,
  }
}

/**
 * 以受控参数数组执行 `npm` 子进程（带超时、缓冲上限与 Windows `npm-cli.js` 直调兼容）。
 * 调用方须先对所有参数与 registry URL 做白名单校验。
 */
export function runNpmCommand(options: RunNpmCommandOptions): Promise<RunNpmCommandResult> {
  const invocation = resolveNpmInvocation(options)
  if (!invocation.ok) {
    return Promise.resolve({
      code: 1,
      stdout: '',
      stderr: invocation.reason,
    })
  }
  const childEnv =
    invocation.env === undefined ? process.env : { ...process.env, ...invocation.env }
  return new Promise((resolveResult) => {
    execFile(
      invocation.command,
      [...invocation.args],
      {
        cwd: options.cwd,
        env: childEnv,
        windowsHide: true,
        shell: invocation.shell,
        timeout: options.timeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS,
        maxBuffer: DEFAULT_INSTALL_MAX_BUFFER,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolveResult({ code: 0, stdout: stdout ?? '', stderr: stderr ?? '' })
        } else {
          const numericCode = typeof error.code === 'number' ? error.code : 1
          resolveResult({
            code: numericCode,
            stdout: stdout ?? '',
            stderr: stderr || error.message,
          })
        }
      },
    )
  })
}

/** 将最近一次更新前备份的 `package.json`（及锁文件）恢复到 `targetDir`。 */
export function rollbackSnapshot(targetDir: string): boolean {
  const backupDir = join(targetDir, BACKUP_DIR_NAME)
  const pkgBackup = join(backupDir, 'package.json')
  if (!existsSync(pkgBackup)) return false
  for (const file of SNAPSHOT_FILES) {
    const src = join(backupDir, file)
    const dest = join(targetDir, file)
    if (existsSync(src)) {
      copyFileSync(src, dest)
    } else if (file === 'package-lock.json' && existsSync(dest)) {
      rmSync(dest, { force: true })
    }
  }
  return true
}

/**
 * 在指定用户运行时目录中受控升级 `@building-in-one/*` 包。
 * 安装前先保存快照；失败时自动恢复 `package.json` 避免损坏运行时目录。
 */
export async function applyPackageUpdates(
  options: ApplyUpdateOptions,
): Promise<ApplyUpdateResult> {
  if (options.packages.length === 0) {
    return { ok: false, rolledBack: false, message: '未指定需要更新的包' }
  }

  const specs: string[] = []
  for (const pkg of options.packages) {
    if (!isAllowedPackageName(pkg.name)) {
      return { ok: false, rolledBack: false, message: `不允许更新非官方包：${pkg.name}` }
    }
    if (!parseSemver(pkg.version)) {
      return { ok: false, rolledBack: false, message: `非法版本号：${pkg.name}@${pkg.version}` }
    }
    specs.push(`${pkg.name}@${pkg.version}`)
  }

  options.onProgress?.('backup', '正在备份当前版本清单...')
  saveSnapshot(options.targetDir)

  const args = ['install', '--no-audit', '--no-fund', '--save-exact']
  if (options.registry) {
    const validatedRegistry = validateRegistryUrl(options.registry)
    if (validatedRegistry === null) {
      return {
        ok: false,
        rolledBack: false,
        message: `非法 registry 地址（仅允许 http/https）：${options.registry}`,
      }
    }
    args.push('--registry', validatedRegistry)
  }
  args.push(...specs)

  options.onProgress?.('install', `正在安装 ${specs.join(', ')}...`)

  const result = await runNpmCommand({
    cwd: options.targetDir,
    args,
    ...(options.npmBin !== undefined ? { npmBin: options.npmBin } : {}),
  })

  if (result.code === 0) {
    options.onProgress?.('done', '更新安装完成，可重启生效。')
    return { ok: true, rolledBack: false, message: `已安装 ${specs.join(', ')}` }
  }

  const rolledBack = rollbackSnapshot(options.targetDir)
  options.onProgress?.('rollback', '安装失败，已恢复旧版本清单。')
  return {
    ok: false,
    rolledBack,
    message: `更新失败（exit=${result.code}）：${result.stderr.trim() || '未知错误'}`,
  }
}
