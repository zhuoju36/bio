/**
 * Pyodide 运行时按需下载与 SHA-256 校验器（M2 完善项）。
 *
 * 设计要点：
 * - 零额外第三方依赖：仅使用 Node 24 内置 `fetch`、`node:crypto`、`node:fs`；
 * - 原子落盘：先下载到同级 `.staging-*` 临时目录，全部文件下载且校验通过后再原子替换目标目录，
 *   任意步骤失败/取消自动清理临时目录，绝不留下半残缓存；
 * - 支持内网镜像：可通过 `BIO_PYODIDE_BASE_URL` 或 `options.baseUrl` 指定镜像根地址；
 * - 若 `includeNumpy` 为真，自动解析 `pyodide-lock.json` 中 `packages.numpy` 的 `file_name` 与 `sha256`，
 *   下载对应 wheel 并严格校验 SHA-256。
 */

import { createHash } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { inspectPyodideRuntime, resolveDefaultPyodideCacheDir } from './runtime.ts'
import { DEFAULT_PYODIDE_VERSION } from './types.ts'
import type { PyodideRuntimeStatus } from './types.ts'

/** 内网/镜像基址环境变量名。 */
export const PYODIDE_BASE_URL_ENV = 'BIO_PYODIDE_BASE_URL'

/** 在线下载的最小核心资产列表（满足 Node `loadPyodide({ indexURL })`）。 */
export const PYODIDE_DOWNLOAD_CORE_FILES: readonly string[] = Object.freeze([
  'pyodide.mjs',
  'pyodide.asm.js',
  'pyodide.asm.wasm',
  'python_stdlib.zip',
  'pyodide-lock.json',
])

export type PyodideDownloadStage =
  | 'start'
  | 'downloading'
  | 'verifying'
  | 'committing'
  | 'done'

export interface PyodideDownloadProgress {
  readonly stage: PyodideDownloadStage
  readonly file?: string
  readonly index?: number
  readonly total?: number
  readonly bytesDownloaded?: number
  readonly detail: string
}

export interface PyodideDownloadFetchResponse {
  readonly ok: boolean
  readonly status: number
  arrayBuffer(): Promise<ArrayBuffer>
}

export type PyodideFetchLike = (
  url: string,
  init?: { readonly signal?: AbortSignal },
) => Promise<PyodideDownloadFetchResponse>

export interface InstallPyodideRuntimeOptions {
  readonly version?: string
  /** 目标缓存目录；缺省使用平台默认缓存目录（`resolveDefaultPyodideCacheDir`）。 */
  readonly targetDir?: string
  /** 下载根 URL（含末尾斜杠或不含均可）；默认 jsDelivr 官方 Pyodide full 资产目录。 */
  readonly baseUrl?: string
  /** 是否一并下载并校验 `pyodide-lock.json` 中声明的 `numpy` wheel（默认 `true`）。 */
  readonly includeNumpy?: boolean
  /** 可选：调用方显式提供的 `文件名 -> sha256` 校验表。 */
  readonly checksums?: Readonly<Record<string, string>>
  readonly onProgress?: (progress: PyodideDownloadProgress) => void
  readonly signal?: AbortSignal
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetchImpl?: PyodideFetchLike
}

export interface InstallPyodideRuntimeResult {
  readonly ok: true
  readonly version: string
  readonly targetDir: string
  readonly files: readonly {
    readonly file: string
    readonly bytes: number
    readonly sha256: string
  }[]
  readonly totalBytes: number
  readonly status: PyodideRuntimeStatus
}

/** 校验下载基址：只允许 `https://`（或本地开发/测试回环 `http://127.0.0.1` / `localhost`）。 */
export function normalizePyodideBaseUrl(raw: string): string {
  const trimmed = raw.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Pyodide 下载地址无效：${trimmed}`)
  }
  const isHttps = parsed.protocol === 'https:'
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1')
  if (!isHttps && !isLocalHttp) {
    throw new Error(`Pyodide 下载地址只允许 https://（或本机回环 http://），当前为：${trimmed}`)
  }
  return parsed.href.endsWith('/') ? parsed.href : `${parsed.href}/`
}

export function defaultPyodideBaseUrl(
  version: string = DEFAULT_PYODIDE_VERSION,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const override = env[PYODIDE_BASE_URL_ENV]?.trim()
  if (override && override.length > 0) {
    return normalizePyodideBaseUrl(override)
  }
  return `https://cdn.jsdelivr.net/pyodide/v${encodeURIComponent(version)}/full/`
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

interface LockPackageEntry {
  readonly file_name?: string
  readonly sha256?: string
}

function parseNumpyFromLock(lockText: string): { readonly file: string; readonly sha256?: string } | null {
  try {
    const parsed = JSON.parse(lockText) as { packages?: Record<string, LockPackageEntry> }
    const entry = parsed.packages?.['numpy']
    if (!entry || typeof entry.file_name !== 'string' || entry.file_name.trim() === '') return null
    const file = entry.file_name.trim()
    // 防止 lock 文件路径穿越
    if (file.includes('/') || file.includes('\\') || file.includes('..')) {
      throw new Error(`pyodide-lock.json 中的 numpy 文件名不安全：${file}`)
    }
    const sha = typeof entry.sha256 === 'string' && entry.sha256.trim() !== '' ? entry.sha256.trim().toLowerCase() : undefined
    return sha === undefined ? { file } : { file, sha256: sha }
  } catch (err) {
    if (err instanceof Error && err.message.includes('不安全')) throw err
    return null
  }
}

/**
 * 下载并校验 Pyodide 运行时至本地缓存目录。
 */
export async function installPyodideRuntime(
  options: InstallPyodideRuntimeOptions = {},
): Promise<InstallPyodideRuntimeResult> {
  const version = options.version ?? DEFAULT_PYODIDE_VERSION
  const env = options.env ?? process.env
  const targetDir =
    options.targetDir ??
    resolveDefaultPyodideCacheDir({ version, env })
  const baseUrl = options.baseUrl
    ? normalizePyodideBaseUrl(options.baseUrl)
    : defaultPyodideBaseUrl(version, env)
  const includeNumpy = options.includeNumpy !== false
  const fetchImpl: PyodideFetchLike =
    options.fetchImpl ??
    ((url, init) => fetch(url, { ...(init?.signal ? { signal: init.signal } : {}) }))

  const emit = (progress: PyodideDownloadProgress): void => {
    options.onProgress?.(progress)
  }

  emit({
    stage: 'start',
    detail: `开始下载 Pyodide v${version} 运行时（来源：${baseUrl}）`,
  })

  const parentDir = dirname(targetDir)
  mkdirSync(parentDir, { recursive: true })
  const stagingDir = join(parentDir, `.pyodide-staging-${process.pid}-${Date.now()}`)
  mkdirSync(stagingDir, { recursive: true })

  const downloaded: { file: string; bytes: number; sha256: string }[] = []
  let totalBytes = 0

  const downloadOne = async (
    file: string,
    index: number,
    total: number,
    expectedSha256?: string,
  ): Promise<Buffer> => {
    if (options.signal?.aborted) {
      throw new Error('下载已取消。')
    }
    emit({
      stage: 'downloading',
      file,
      index,
      total,
      bytesDownloaded: totalBytes,
      detail: `正在下载 ${file}（${index}/${total}）…`,
    })
    const url = `${baseUrl}${encodeURIComponent(file)}`
    const response = await fetchImpl(url, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    if (!response.ok) {
      throw new Error(`下载 ${file} 失败（HTTP ${response.status}，URL：${url}）`)
    }
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.byteLength === 0) {
      throw new Error(`下载 ${file} 内容为空（URL：${url}）`)
    }

    const actualSha = sha256Hex(buf)
    const wantSha = (expectedSha256 ?? options.checksums?.[file])?.trim().toLowerCase()
    if (wantSha && actualSha !== wantSha) {
      throw new Error(
        `${file} SHA-256 校验失败：期望 ${wantSha}，实际 ${actualSha}。`,
      )
    }

    writeFileSync(join(stagingDir, file), buf)
    totalBytes += buf.byteLength
    downloaded.push({ file, bytes: buf.byteLength, sha256: actualSha })
    return buf
  }

  try {
    const coreCount = PYODIDE_DOWNLOAD_CORE_FILES.length
    let lockText = ''
    for (let i = 0; i < coreCount; i += 1) {
      const file = PYODIDE_DOWNLOAD_CORE_FILES[i]!
      const buf = await downloadOne(file, i + 1, includeNumpy ? coreCount + 1 : coreCount)
      if (file === 'pyodide-lock.json') {
        lockText = buf.toString('utf8')
      }
    }

    if (includeNumpy && lockText !== '') {
      const numpyEntry = parseNumpyFromLock(lockText)
      if (numpyEntry !== null) {
        emit({
          stage: 'verifying',
          file: numpyEntry.file,
          detail: `检测到 numpy 包 ${numpyEntry.file}，开始下载并校验 SHA-256…`,
        })
        await downloadOne(
          numpyEntry.file,
          coreCount + 1,
          coreCount + 1,
          numpyEntry.sha256,
        )
      }
    }

    emit({
      stage: 'committing',
      bytesDownloaded: totalBytes,
      detail: `校验通过，正在写入本地缓存目录 ${targetDir}…`,
    })

    rmSync(targetDir, { recursive: true, force: true })
    renameSync(stagingDir, targetDir)

    const status = inspectPyodideRuntime({
      version,
      configRuntimeDir: targetDir,
      env: {},
      allowPackageFallback: false,
    })

    emit({
      stage: 'done',
      bytesDownloaded: totalBytes,
      detail: `Pyodide v${version} 安装完成（${downloaded.length} 个文件，${(totalBytes / (1024 * 1024)).toFixed(1)} MB）。`,
    })

    return {
      ok: true,
      version,
      targetDir,
      files: downloaded,
      totalBytes,
      status,
    }
  } catch (err) {
    rmSync(stagingDir, { recursive: true, force: true })
    throw err
  }
}
