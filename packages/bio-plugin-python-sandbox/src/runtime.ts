/**
 * Pyodide 本地运行时目录解析、完整性检测、SHA-256 校验与缓存清理。
 *
 * 设计原则（见 `docs/design-python-sandbox-pyodide.md` §6）：
 * - 插件包自身仅含轻量 TS/JS 胶水代码，不内嵌数十 MB 的 WASM 资产；
 * - 运行时目录优先级：`BIO_PYODIDE_DIR` 环境变量 → 插件显式配置 `runtimeDir` →
 *   平台缓存目录（POSIX `~/.bio/runtime/pyodide/<version>/`、
 *   Windows `%APPDATA%\BiO\runtime\pyodide\<version>\`）→ 已安装的 `pyodide` npm 包；
 * - 若未就绪，明确返回 `ready: false` 与可操作指引，绝不静默降级或伪造结果。
 */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { DEFAULT_PYODIDE_VERSION, PYODIDE_DIR_ENV } from './types.ts'
import type { PyodideAssetChecksum, PyodideRuntimeStatus } from './types.ts'

/** 启动 Pyodide 所需的最小本地核心文件集。 */
export const REQUIRED_PYODIDE_FILES: readonly string[] = Object.freeze([
  'pyodide.mjs',
  'pyodide.asm.wasm',
  'python_stdlib.zip',
])

export interface ResolveRuntimeOptions {
  readonly version?: string
  readonly configRuntimeDir?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly platform?: NodeJS.Platform
  readonly homeDir?: string
  /** 单元测试可禁用 `node_modules/pyodide` 自动探测。 */
  readonly allowPackageFallback?: boolean
}

/** 计算平台默认的 Pyodide 缓存目录。 */
export function resolveDefaultPyodideCacheDir(options: {
  readonly version?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly platform?: NodeJS.Platform
  readonly homeDir?: string
} = {}): string {
  const version = options.version ?? DEFAULT_PYODIDE_VERSION
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const home = options.homeDir ?? homedir()

  if (platform === 'win32') {
    const appData = env['APPDATA']?.trim()
    const base = appData && appData.length > 0 ? appData : join(home, 'AppData', 'Roaming')
    return join(base, 'BiO', 'runtime', 'pyodide', version)
  }

  return join(home, '.bio', 'runtime', 'pyodide', version)
}

/** 递归统计目录内文件总字节数（不抛异常）。 */
function computeDirectoryBytes(dir: string): number {
  let total = 0
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return 0
  }
  for (const name of entries) {
    const full = join(dir, name)
    try {
      const st = statSync(full)
      if (st.isFile()) {
        total += st.size
      } else if (st.isDirectory()) {
        total += computeDirectoryBytes(full)
      }
    } catch {
      // 忽略无法读取的瞬态条目
    }
  }
  return total
}

/** 检查目录内是否已有离线 `numpy` wheel 或锁表条目。 */
function detectNumpyInDir(dir: string): boolean {
  try {
    const entries = readdirSync(dir)
    if (entries.some((name) => /^numpy-.*\.whl$/i.test(name))) return true
    const lockPath = join(dir, 'pyodide-lock.json')
    if (existsSync(lockPath)) {
      const raw = JSON.parse(readFileSync(lockPath, 'utf8')) as {
        packages?: Record<string, { file_name?: string }>
      }
      const fileName = raw.packages?.['numpy']?.file_name
      if (typeof fileName === 'string' && existsSync(join(dir, fileName))) {
        return true
      }
    }
  } catch {
    return false
  }
  return false
}

/** 尝试通过 Node 模块解析查找本地已安装的 `pyodide` npm 包目录。 */
function tryResolveInstalledPyodidePackageDir(): string | null {
  try {
    const req = createRequire(import.meta.url)
    const entry = req.resolve('pyodide/pyodide.mjs')
    return dirname(entry)
  } catch {
    return null
  }
}

/** 检查某个候选目录是否具备必需的 Pyodide 核心文件。 */
function checkMissingFiles(dir: string): string[] {
  const missing: string[] = []
  for (const file of REQUIRED_PYODIDE_FILES) {
    const target = join(dir, file)
    try {
      if (!statSync(target).isFile()) missing.push(file)
    } catch {
      missing.push(file)
    }
  }
  return missing
}

/**
 * 检查本地 Pyodide 运行时可用状态。
 *
 * 永不抛异常：目录不存在或文件缺失时返回 `ready: false` 与 `actionableHint`。
 */
export function inspectPyodideRuntime(
  options: ResolveRuntimeOptions = {},
): PyodideRuntimeStatus {
  const version = options.version ?? DEFAULT_PYODIDE_VERSION
  const env = options.env ?? process.env
  const envDir = env[PYODIDE_DIR_ENV]?.trim() ?? ''
  const configDir = options.configRuntimeDir?.trim() ?? ''
  const cacheDir = resolveDefaultPyodideCacheDir({
    version,
    env,
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  })

  type Candidate = { source: 'env' | 'config' | 'cache' | 'package'; dir: string }
  const candidates: Candidate[] = []
  if (envDir !== '') candidates.push({ source: 'env', dir: resolve(envDir) })
  if (configDir !== '') candidates.push({ source: 'config', dir: resolve(configDir) })
  candidates.push({ source: 'cache', dir: cacheDir })
  if (options.allowPackageFallback !== false) {
    const pkgDir = tryResolveInstalledPyodidePackageDir()
    if (pkgDir !== null) candidates.push({ source: 'package', dir: pkgDir })
  }

  // 按优先级找第一个完整就绪的目录
  for (const candidate of candidates) {
    const missingFiles = checkMissingFiles(candidate.dir)
    if (missingFiles.length === 0) {
      return {
        ready: true,
        version,
        source: candidate.source,
        runtimeDir: candidate.dir,
        missingFiles: [],
        totalBytes: computeDirectoryBytes(candidate.dir),
        numpyAvailable: detectNumpyInDir(candidate.dir),
      }
    }
  }

  // 都未就绪：报告最高优先级目标路径的缺失清单与可操作指引
  const primary = candidates[0]!
  const missingFiles = checkMissingFiles(primary.dir)
  return {
    ready: false,
    version,
    source: 'missing',
    runtimeDir: primary.dir,
    missingFiles,
    totalBytes: computeDirectoryBytes(primary.dir),
    numpyAvailable: false,
    actionableHint:
      `Pyodide 运行时未就绪（目录：${primary.dir}，缺少：${missingFiles.join(', ')}）。` +
      `请在「设置 → Python 沙箱」下载运行时，或将环境变量 ${PYODIDE_DIR_ENV} 指向包含 ` +
      `${REQUIRED_PYODIDE_FILES.join(' / ')} 的本地 Pyodide 目录。`,
  }
}

/** 计算单个文件的 SHA-256（小写十六进制）。 */
export function computeFileSha256(filePath: string): string {
  const hash = createHash('sha256')
  hash.update(readFileSync(filePath))
  return hash.digest('hex')
}

export interface ManifestVerifyResult {
  readonly ok: boolean
  readonly mismatches: readonly {
    readonly file: string
    readonly expected: string
    readonly actual: string | null
  }[]
}

/** 按 SHA-256 清单校验运行时目录内的资产文件。 */
export function verifyRuntimeManifest(
  runtimeDir: string,
  manifest: readonly PyodideAssetChecksum[],
): ManifestVerifyResult {
  const mismatches: { file: string; expected: string; actual: string | null }[] = []
  for (const entry of manifest) {
    const expected = entry.sha256.trim().toLowerCase()
    const fullPath = join(runtimeDir, entry.file)
    if (!existsSync(fullPath)) {
      mismatches.push({ file: entry.file, expected, actual: null })
      continue
    }
    const actual = computeFileSha256(fullPath)
    if (actual !== expected) {
      mismatches.push({ file: entry.file, expected, actual })
    }
  }
  return { ok: mismatches.length === 0, mismatches }
}

/** 清理指定 Pyodide 缓存目录（仅删目录内容，不抛异常）。 */
export function clearPyodideCache(cacheDir: string): { readonly removed: boolean } {
  if (!existsSync(cacheDir)) return { removed: false }
  rmSync(cacheDir, { recursive: true, force: true })
  return { removed: true }
}
