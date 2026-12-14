/**
 * **统一文件 IO 边界**（M0）：能力检测 + 本机路径安全层 + `FileSource` 解析。
 *
 * 现状里三种载荷形状并存：轴网 DXF/DWG 是原始字节上传，3D 的 `import-3dm`
 * 是 base64、`import-3dm-path` 是服务器路径，结构项目打开是客户端组 JSON。
 * M0 只做**边界统一**，不侵入任何格式逻辑：所有「打开 / 导入」端点都可以
 * 接受同一种 `FileSource`：
 *
 * ```ts
 * type FileSource =
 *   | { kind: 'upload'; name: string; bytesBase64: string } // 服务端收到的字节
 *   | { kind: 'path'; name?: string; path: string }        // 仅 localFiles 能力下接受
 * ```
 *
 * ## 安全边界（写死，单测逐条钉住）
 *
 * `path` 只在 {@link FileCapabilities.localFiles} 为 true 时接受，且：
 *
 *  1. `BIO_LOCAL_FILE_ROOTS`（多根，`:` 分隔）在启动时 `realpath`；
 *  2. 请求路径 `realpath` 后必须落在某个允许根**之内**（按路径分隔符判前缀，
 *     不是字符串 `startsWith` —— 否则 `/root-evil` 会被 `/root` 命中）；
 *  3. 拒绝任何含 `..` 段的写法（即使 realpath 后仍可能落在根内：这种路径写法
 *     不接受，避免"能过检查但用户以为是另一份文件"）；
 *  4. 必须是**普通文件**；目录 / 设备 / 管道一律 400 `file-not-regular`；
 *  5. 超过大小上限 413 `file-too-large`；不存在 404 `file-not-found`；
 *  6. **缺省不放宽**：只认环境变量。`BIO_LOCAL_FILES=1` 只是"允许本机路径"
 *     的显式开关；没有配置根时仍然什么都读不到（不自动回落到 `~/Documents`
 *     之类的目录）。
 *
 * 错误码是客户端可判定的稳定契约：
 *
 * | code | status | 含义 |
 * | --- | --- | --- |
 * | `local-files-unavailable` | 403 | 部署没有开放本机路径（Web 默认） |
 * | `file-path-outside-roots` | 403 | 路径越界（含 `..` / 相对路径 / 符号链接逃逸） |
 * | `file-not-found` | 404 | 路径不存在（或不可读） |
 * | `file-not-regular` | 400 | 不是普通文件（目录等） |
 * | `file-too-large` | 413 | 超过上限 |
 * | `file-source-invalid` | 400 | 请求体里的 `source` 形状不对 / base64 非法 |
 *
 * 本模块是**纯服务端逻辑**（`server.ts` 有顶层副作用，测试不能 import 它），
 * HTTP 帧留在 `server.ts`，判定全部在这里，`node --test` 可直接跑。
 */

import { readFile, realpath, stat } from 'node:fs/promises'
import { realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, resolve, sep } from 'node:path'

/* ─────────────────────────── 类型 ─────────────────────────── */

/** 服务端支持的文件来源载荷（统一 IO 边界）。 */
export type FileSource =
  | { readonly kind: 'upload'; readonly name: string; readonly bytesBase64: string }
  | { readonly kind: 'path'; readonly name?: string; readonly path: string }

/** 客户端可读的能力快照（`GET /api/file-io` 的 `capabilities`）。 */
export interface FileCapabilities {
  /** 上传（base64）恒可用。 */
  readonly upload: true
  /** 服务端能读本机路径（`BIO_LOCAL_FILE_ROOTS` 非空或 `BIO_LOCAL_FILES=1`）。 */
  readonly localFiles: boolean
  /** 演示 / 开发：服务器目录模式（显式 flag，默认关）。 */
  readonly serverFiles: boolean
  /** 单文件上限（字节）。 */
  readonly maxUploadBytes: number
  /** 允许的本机根（已 `realpath`，仅回显允许根，便于客户端提示）。 */
  readonly roots: readonly string[]
}

/** 稳定错误码（客户端按它分支，不看中文文案）。 */
export type FileSourceErrorCode =
  | 'local-files-unavailable'
  | 'file-path-outside-roots'
  | 'file-not-found'
  | 'file-not-regular'
  | 'file-too-large'
  | 'file-source-invalid'

/** 读取 / 解析 `FileSource` 失败：HTTP 层按 `status` 写状态码，body 原样。 */
export interface FileSourceError {
  readonly code: FileSourceErrorCode
  readonly message: string
  readonly status: number
}

/** `readFileSource` 的成功结果：`bytes` 是**服务端实际收到的字节**。 */
export interface ReadFileSourceSuccess {
  readonly ok: true
  readonly name: string
  readonly bytes: Uint8Array
}

/** `readFileSource` 的结果（成功给字节，失败给稳定错误码）。 */
export type ReadFileSourceResult =
  | ReadFileSourceSuccess
  | { readonly ok: false; readonly error: FileSourceError }

/** `resolveFileSourceRequest` 的成功结果：同时给字节与 base64（端点各取所需）。 */
export interface ResolvedFileSourceRequest {
  readonly ok: true
  readonly name: string
  readonly bytes: Uint8Array
  readonly bytesBase64: string
  /** 去掉 `source`、补上 `bytesBase64` 的请求体（兼容只认 base64 的端点）。 */
  readonly payload: Record<string, unknown>
}

/* ─────────────────────────── 环境 / 常量 ─────────────────────────── */

/** 允许的本机根（多根 `:` 分隔）。 */
export const LOCAL_FILE_ROOTS_ENV = 'BIO_LOCAL_FILE_ROOTS'
/** 显式允许本机路径的开关（`1` = 开）；缺省关。 */
export const LOCAL_FILES_ENV = 'BIO_LOCAL_FILES'
/** 服务器目录模式开关（演示/开发；缺省关）。 */
export const SERVER_FILES_ENV = 'BIO_SERVER_FILES'
/** 单文件上限覆盖（字节）；缺省 {@link DEFAULT_MAX_UPLOAD_BYTES}。 */
export const MAX_UPLOAD_BYTES_ENV = 'BIO_MAX_UPLOAD_BYTES'

/** 与现有轴网导入上限同口径：200 MB。 */
export const DEFAULT_MAX_UPLOAD_BYTES = 200 * 1024 * 1024

/** 多根分隔符（与项目其它环境变量表一致，用 `:`）。 */
export const LOCAL_FILE_ROOTS_SEPARATOR = ':'

/** base64 包装后的 JSON 请求体上限（在文件上限之外给 JSON 字段留 1 MiB）。 */
export function base64JsonBodyLimit(maxBytes: number): number {
  const safe = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MAX_UPLOAD_BYTES
  return Math.ceil(safe / 3) * 4 + 1024 * 1024
}

/** 读环境变量里的正整数上限；非法值回退 `fallback`（写错不该让服务起不来）。 */
function positiveIntFromEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallback
  return parsed
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/* ─────────────────────────── 能力检测 ─────────────────────────── */

/** `resolveFileCapabilities` 的可注入诊断通道（测试里静音）。 */
export interface ResolveFileCapabilitiesOptions {
  /** 根目录不可用时回调整（默认静默；服务启动时传 `console.warn`）。 */
  readonly warn?: (message: string) => void
}

/**
 * 解析能力快照：**只认环境变量**，不做任何隐式回落。
 *
 * `BIO_LOCAL_FILE_ROOTS` 的每一项都会 `realpath`（去符号链接、去 `..`）并
 * 去重；不存在 / 不是目录的项被跳过并告警（不阻断启动）。
 *
 * @param env 环境变量表（测试可注入；默认 `process.env`）
 */
export function resolveFileCapabilities(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: ResolveFileCapabilitiesOptions = {},
): FileCapabilities {
  const warn = options.warn ?? (() => {})
  const roots: string[] = []
  const seen = new Set<string>()
  const raw = env[LOCAL_FILE_ROOTS_ENV] ?? ''
  for (const part of raw.split(LOCAL_FILE_ROOTS_SEPARATOR)) {
    const trimmed = part.trim()
    if (trimmed === '') continue
    let real: string
    try {
      real = realpathSync(resolve(trimmed))
      if (!statSync(real).isDirectory()) {
        warn(`忽略不允许根的 ${trimmed}：不是目录。`)
        continue
      }
    } catch (error) {
      warn(`忽略不允许根的 ${trimmed}：${messageOf(error)}`)
      continue
    }
    if (seen.has(real)) continue
    seen.add(real)
    roots.push(real)
  }
  const localFilesFlag = env[LOCAL_FILES_ENV]?.trim() === '1'
  return {
    upload: true,
    // 开关只说明"部署允许本机路径"；真正的可读范围永远由 roots 决定。
    localFiles: roots.length > 0 || localFilesFlag,
    serverFiles: env[SERVER_FILES_ENV]?.trim() === '1',
    maxUploadBytes: positiveIntFromEnv(env[MAX_UPLOAD_BYTES_ENV], DEFAULT_MAX_UPLOAD_BYTES),
    roots,
  }
}

/* ─────────────────────────── 错误构造 ─────────────────────────── */

function fileSourceError(
  code: FileSourceErrorCode,
  status: number,
  message: string,
): ReadFileSourceResult {
  return { ok: false, error: { code, status, message } }
}

function invalid(message: string): ReadFileSourceResult {
  return fileSourceError('file-source-invalid', 400, message)
}

function humanBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} 字节`
}

/* ─────────────────────────── 统一读取 ─────────────────────────── */

/** 请求体里的 `source` 是否是记录对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 统一读取一个 {@link FileSource}。
 *
 * 端点**只能**通过这里读文件（不允许各写一套校验）：上传走 base64 解码 +
 * 大小上限；路径走 {@link readPathSource} 的安全规则。
 *
 * @param source 请求体里的 `source`（未信任输入）
 * @param options.capabilities 服务端能力（`path` 的准入门槛）
 * @param options.maxBytes 本次端点允许的最大文件字节（缺省能力上限）
 */
export async function readFileSource(
  source: unknown,
  options: {
    readonly capabilities: FileCapabilities
    readonly maxBytes?: number
  },
): Promise<ReadFileSourceResult> {
  const maxBytes =
    options.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : options.capabilities.maxUploadBytes
  if (!isRecord(source)) {
    return invalid(
      'source 必须是对象：{kind:"upload",name,bytesBase64} 或 {kind:"path",path}。',
    )
  }
  const kind = source['kind']
  if (kind === 'upload') return readUploadSource(source, maxBytes)
  if (kind === 'path') return readPathSource(source, options.capabilities, maxBytes)
  return invalid(`source.kind=${JSON.stringify(kind)} 不支持；只接受 "upload" 或 "path"。`)
}

/**
 * 上传来源：标准 base64 → 字节。
 *
 * 先按 4/3 估算挡超限（不为一个 300 MB 的载荷先解码再拒绝），再解码后按实际
 * 字节复核一次（padding / 异常输入）。
 */
function readUploadSource(source: Record<string, unknown>, maxBytes: number): ReadFileSourceResult {
  const rawName = source['name']
  const name =
    typeof rawName === 'string' && rawName.trim() !== '' ? rawName.trim() : 'upload.bin'
  const raw = source['bytesBase64']
  if (typeof raw !== 'string' || raw === '') {
    return invalid('缺少 bytesBase64：上传来源需要文件的 base64 字节。')
  }
  // 允许 `data:` URL 前缀与换行（浏览器 FileReader 的常见产物）。
  const cleaned = raw.replace(/^data:[^,]*,/, '').replace(/\s+/g, '')
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(cleaned) || cleaned.length % 4 === 1) {
    return invalid('bytesBase64 不是合法的标准 base64。')
  }
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0
  const estimated = Math.floor((cleaned.length * 3) / 4) - padding
  if (estimated > maxBytes) {
    return fileSourceError(
      'file-too-large',
      413,
      `文件约 ${humanBytes(estimated)}（base64 估算），超过上限 ${humanBytes(maxBytes)}。`,
    )
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(Buffer.from(cleaned, 'base64'))
  } catch (error) {
    return invalid(`bytesBase64 解码失败：${messageOf(error)}`)
  }
  if (bytes.byteLength > maxBytes) {
    return fileSourceError(
      'file-too-large',
      413,
      `文件 ${humanBytes(bytes.byteLength)}，超过上限 ${humanBytes(maxBytes)}。`,
    )
  }
  return { ok: true, name, bytes }
}

/** 含 `..` 段的路径一律拒绝（`\` 与 `/` 都按分隔符看）。 */
function hasDotDotSegment(path: string): boolean {
  return path.split(/[\\/]+/u).includes('..')
}

/** `candidate` 是否等于 `root` 或位于它之内（按分隔符判边界）。 */
function isInsideRoot(candidate: string, root: string): boolean {
  if (candidate === root) return true
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  return candidate.startsWith(prefix)
}

/**
 * 本机路径来源：能力检查 → `..` / 绝对路径 → `realpath` → 根包含 → 普通文件
 * → 大小上限。
 */
async function readPathSource(
  source: Record<string, unknown>,
  capabilities: FileCapabilities,
  maxBytes: number,
): Promise<ReadFileSourceResult> {
  if (capabilities.localFiles !== true) {
    return fileSourceError(
      'local-files-unavailable',
      403,
      '当前部署没有开放本机路径读取（Web 部署默认关闭）；请改用上传方式，' +
        '或由部署方设置 BIO_LOCAL_FILE_ROOTS。',
    )
  }
  const rawPath = source['path']
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    return invalid('缺少 path：路径来源需要 {kind:"path",path}。')
  }
  const requested = rawPath.trim()
  if (requested.includes('\u0000')) return invalid('path 含 NUL 字符，不是合法路径。')
  if (hasDotDotSegment(requested)) {
    return fileSourceError(
      'file-path-outside-roots',
      403,
      `路径 ${requested} 含 ".." 段；只接受允许根内的规范化绝对路径。`,
    )
  }
  if (!isAbsolute(requested)) {
    return fileSourceError(
      'file-path-outside-roots',
      403,
      `路径 ${requested} 不是绝对路径；只接受允许根内的规范化绝对路径。`,
    )
  }
  let real: string
  try {
    real = await realpath(requested)
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return fileSourceError('file-not-found', 404, `文件不存在：${requested}。`)
    }
    return fileSourceError(
      'file-not-found',
      404,
      `无法解析路径 ${requested}：${messageOf(error)}。`,
    )
  }
  if (!capabilities.roots.some((root) => isInsideRoot(real, root))) {
    return fileSourceError(
      'file-path-outside-roots',
      403,
      `路径 ${requested} 解析后是 ${real}，不在允许根内（${capabilities.roots.join('、') || '未配置'}）。`,
    )
  }
  let stats
  try {
    stats = await stat(real)
  } catch (error) {
    return fileSourceError('file-not-found', 404, `无法读取文件状态：${messageOf(error)}。`)
  }
  if (!stats.isFile()) {
    return fileSourceError(
      'file-not-regular',
      400,
      `${requested} 不是普通文件（目录 / 设备等不允许作为导入来源）。`,
    )
  }
  if (stats.size > maxBytes) {
    return fileSourceError(
      'file-too-large',
      413,
      `文件 ${humanBytes(stats.size)}，超过上限 ${humanBytes(maxBytes)}。`,
    )
  }
  let bytes: Uint8Array
  try {
    const buffer = await readFile(real)
    bytes = new Uint8Array(buffer)
  } catch (error) {
    return fileSourceError('file-not-found', 404, `读取文件失败：${messageOf(error)}。`)
  }
  // 读后复核：stat 与 readFile 之间文件可能变大（TOCTOU），上限必须仍然成立。
  if (bytes.byteLength > maxBytes) {
    return fileSourceError(
      'file-too-large',
      413,
      `文件 ${humanBytes(bytes.byteLength)}，超过上限 ${humanBytes(maxBytes)}。`,
    )
  }
  const rawName = source['name']
  const name =
    typeof rawName === 'string' && rawName.trim() !== '' ? rawName.trim() : basename(real)
  return { ok: true, name, bytes }
}

/* ─────────────────────────── 请求体适配 ─────────────────────────── */

/**
 * 把 `{ source: FileSource, ...其它字段 }` 解析成字节 + 兼容 base64 的请求体。
 *
 * 这是端点的**唯一入口**：新端点用 `source`，仍按旧字段解析的服务（例如
 * `geoService.import3dm({bytesBase64})`）拿 `payload`，两边看到的是同一份校验。
 *
 * `source` 缺省时返回 `file-source-invalid`：调用方应先判断请求里到底有没有
 * `source`（旧载荷形态不经过本函数）。
 */
export async function resolveFileSourceRequest(
  payload: unknown,
  options: {
    readonly capabilities: FileCapabilities
    readonly maxBytes?: number
  },
): Promise<ResolvedFileSourceRequest | { readonly ok: false; readonly error: FileSourceError }> {
  if (!isRecord(payload)) {
    return {
      ok: false,
      error: {
        code: 'file-source-invalid',
        status: 400,
        message: '请求体必须是 JSON 对象，形如 { source: { kind: "path", path } }。',
      },
    }
  }
  if (payload['source'] === undefined) {
    return {
      ok: false,
      error: {
        code: 'file-source-invalid',
        status: 400,
        message: '缺少 source：请发送 { source: { kind: "upload" | "path", ... } }。',
      },
    }
  }
  const read = await readFileSource(payload['source'], options)
  if (read.ok !== true) return read
  const next: Record<string, unknown> = { ...payload }
  delete next['source']
  const bytesBase64 = Buffer.from(read.bytes).toString('base64')
  next['bytesBase64'] = bytesBase64
  return {
    ok: true,
    name: read.name,
    bytes: read.bytes,
    bytesBase64,
    payload: next,
  }
}
