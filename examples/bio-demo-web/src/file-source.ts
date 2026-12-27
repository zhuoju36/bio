/**
 * **统一文件 IO 边界**（M0 读 + M1 写）：能力检测 + 本机路径安全层 +
 * `FileSource` / `FileSink` 双模。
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
 * M1 给「导出」加上对称的目标 `FileSink`（下载 / 本机路径），安全规则与
 * 读取共用同一套根与错误码；写盘是**同目录临时文件 + rename**，允许覆盖但
 * 如实回 `overwrote` / `warning`（见 {@link writeFileSink}）。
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
 *     的显式开关；没有配置根时仍然什么都读不到 / 写不进（不自动回落到
 *     `~/Documents` 之类的目录）。
 *
 * 写入侧额外规则：目标**父目录** `realpath` 后必须在根内（父目录上的符号链接
 * 逃不出去）；目标本身是符号链接一律 403；目录 / 设备 400；普通文件允许覆盖。
 *
 * 错误码是客户端可判定的稳定契约：
 *
 * | code | status | 含义 |
 * | --- | --- | --- |
 * | `local-files-unavailable` | 403 | 部署没有开放本机路径（Web 默认） |
 * | `file-path-outside-roots` | 403 | 路径越界（含 `..` / 相对路径 / 符号链接逃逸） |
 * | `file-not-found` | 404 | 路径不存在（或不可读；写入时指父目录不存在） |
 * | `file-not-regular` | 400 | 不是普通文件（目录等） |
 * | `file-too-large` | 413 | 超过上限 |
 * | `file-source-invalid` | 400 | 请求体里的 `source` 形状不对 / base64 非法 |
 * | `file-sink-invalid` | 400 | `sink` 形状不对 / 显式 overwrite:false 撞已存在文件 |
 * | `file-write-failed` | 500 | 写盘失败（权限 / rename 失败；不留半文件） |
 *
 * 本模块是**纯服务端逻辑**（`server.ts` 有顶层副作用，测试不能 import 它），
 * HTTP 帧留在 `server.ts`，判定全部在这里，`node --test` 可直接跑。
 */

import { randomBytes } from 'node:crypto'
import { lstat, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

/* ─────────────────────────── 类型 ─────────────────────────── */

/** 服务端支持的文件来源载荷（统一 IO 边界）。 */
export type FileSource =
  | { readonly kind: 'upload'; readonly name: string; readonly bytesBase64: string }
  | { readonly kind: 'path'; readonly name?: string; readonly path: string }

/**
 * 导出的**目标**（M1）：与 {@link FileSource} 对称。
 *
 * - `download`：响应照旧回给调用方（CSV 文本 / base64 / 字节），由客户端触发
 *   浏览器下载；服务端不写盘；
 * - `path`：服务端写本机路径（仅 `localFiles` 能力下），**不**回文件字节，
 *   而是回 `{ok:true,savedPath,bytes}`。
 *
 * 覆盖口径：**允许覆盖已存在文件**（同目录临时文件 + `rename` 原子替换），
 * 响应里带 `overwrote:true` + `warning`；不提供"默认拒绝"模式——导出的语义
 * 就是"生成一份新文件"，拦一道覆盖确认只会让客户端多一次无意义往返。
 * `overwrite:false` 是显式保险：已存在时返回 400 `file-sink-invalid`。
 */
export type FileSink =
  | { readonly kind: 'download' }
  | {
      readonly kind: 'path'
      readonly path: string
      /** 缺省 `true`（允许覆盖）；显式 `false` 时已存在即 400。 */
      readonly overwrite?: boolean
    }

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

/** 写盘（M1）新增的错误码；读取侧不会出现。 */
export type FileSinkErrorCode = 'file-write-failed' | 'file-sink-invalid'

/** 文件 IO 边界的完整错误码集合（读 + 写）。 */
export type FileIoErrorCode = FileSourceErrorCode | FileSinkErrorCode

/** 读取 / 解析 `FileSource` 失败：HTTP 层按 `status` 写状态码，body 原样。 */
export interface FileSourceError {
  readonly code: FileIoErrorCode
  readonly message: string
  readonly status: number
}

/** 写盘 / 解析 `FileSink` 失败（形状与读取侧一致）。 */
export type FileSinkError = FileSourceError

/**
 * 本机路径校验结果（M3：最近文件失效判定）。
 *
 * 与读取共用同一条安全规则，但**不读文件字节**；`valid:true` 只说明
 * 「按当前能力和 roots，这个路径能被成功打开」，不保证随后读取不会失败。
 */
export type LocalPathCheckResult =
  | {
      readonly path: string
      readonly valid: true
      readonly realPath: string
      readonly name: string
    }
  | {
      readonly path: string
      readonly valid: false
      readonly code: FileIoErrorCode
      readonly status: number
      readonly message: string
    }

/** `writeFileSink` 的成功结果。 */
export interface WriteFileSinkSuccess {
  readonly ok: true
  readonly kind: 'download' | 'path'
  /** 实际写入的规范化绝对路径（仅 `path`）。 */
  readonly savedPath?: string
  /** 写入字节数（`download` 是交给调用方的字节数）。 */
  readonly bytes: number
  /** 是否替换了已存在文件（仅 `path`；允许覆盖口径下如实记录）。 */
  readonly overwrote?: boolean
  /** 覆盖时给客户端的一行说明（仅 `path`）。 */
  readonly warning?: string
}

/** `writeFileSink` 的结果。 */
export type WriteFileSinkResult =
  | WriteFileSinkSuccess
  | { readonly ok: false; readonly error: FileSourceError }

/** 解析 `sink` 的结果：`undefined` 表示"没有指定"（等价 download）。 */
export type ResolvedFileSink =
  | { readonly ok: true; readonly sink: FileSink | undefined }
  | { readonly ok: false; readonly error: FileSourceError }

/** `readFileSource` 的成功结果：`bytes` 是**服务端实际收到的字节**。 */
export interface ReadFileSourceSuccess {
  readonly ok: true
  readonly name: string
  readonly bytes: Uint8Array
  /**
   * 路径来源的真实路径（`realpath` 后）；上传来源为 `undefined`。
   *
   * M2 用它给文档记身份：`/api/struct/document/open` 的 `{source:path}` 打开后，
   * 「保存」要写回的就是这个路径。
   */
  readonly path?: string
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
  /** 路径来源的真实路径（`realpath` 后）；上传来源为 `undefined`。 */
  readonly path?: string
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
  code: FileIoErrorCode,
  status: number,
  message: string,
): { readonly ok: false; readonly error: FileSourceError } {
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

interface ResolvedLocalPath {
  readonly requested: string
  readonly real: string
  readonly name: string
  readonly size: number
}

/**
 * 本机路径的公共校验：能力 → `..` / 绝对路径 → `realpath` → 根包含 →
 * 普通文件 → 大小上限。读取与 M3 的最近文件校验共用。
 */
async function resolveLocalPath(
  rawPath: unknown,
  capabilities: FileCapabilities,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly value: ResolvedLocalPath }
  | { readonly ok: false; readonly error: FileSourceError }
> {
  if (capabilities.localFiles !== true) {
    return {
      ok: false,
      error: fileSourceError(
        'local-files-unavailable',
        403,
        '当前部署没有开放本机路径读取（Web 部署默认关闭）；请改用上传方式，' +
          '或由管理员开启本机文件访问。',
      ).error,
    }
  }
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    return {
      ok: false,
      error: fileSourceError('file-source-invalid', 400, '缺少 path：路径来源需要 {kind:"path",path}。')
        .error,
    }
  }
  const requested = rawPath.trim()
  if (requested.includes('\u0000')) {
    return {
      ok: false,
      error: fileSourceError('file-source-invalid', 400, 'path 含 NUL 字符，不是合法路径。').error,
    }
  }
  if (hasDotDotSegment(requested)) {
    return {
      ok: false,
      error: fileSourceError(
        'file-path-outside-roots',
        403,
        `路径 ${requested} 含 ".." 段；只接受允许根内的规范化绝对路径。`,
      ).error,
    }
  }
  if (!isAbsolute(requested)) {
    return {
      ok: false,
      error: fileSourceError(
        'file-path-outside-roots',
        403,
        `路径 ${requested} 不是绝对路径；只接受允许根内的规范化绝对路径。`,
      ).error,
    }
  }
  let real: string
  try {
    real = await realpath(requested)
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return {
        ok: false,
        error: fileSourceError('file-not-found', 404, `文件不存在：${requested}。`).error,
      }
    }
    return {
      ok: false,
      error: fileSourceError(
        'file-not-found',
        404,
        `无法解析路径 ${requested}：${messageOf(error)}。`,
      ).error,
    }
  }
  if (!capabilities.roots.some((root) => isInsideRoot(real, root))) {
    return {
      ok: false,
      error: fileSourceError(
        'file-path-outside-roots',
        403,
        `路径 ${requested} 解析后是 ${real}，不在允许根内（${capabilities.roots.join('、') || '未配置'}）。`,
      ).error,
    }
  }
  let stats
  try {
    stats = await stat(real)
  } catch (error) {
    return {
      ok: false,
      error: fileSourceError('file-not-found', 404, `无法读取文件状态：${messageOf(error)}。`)
        .error,
    }
  }
  if (!stats.isFile()) {
    return {
      ok: false,
      error: fileSourceError(
        'file-not-regular',
        400,
        `${requested} 不是普通文件（目录 / 设备等不允许作为导入来源）。`,
      ).error,
    }
  }
  if (stats.size > maxBytes) {
    return {
      ok: false,
      error: fileSourceError(
        'file-too-large',
        413,
        `文件 ${humanBytes(stats.size)}，超过上限 ${humanBytes(maxBytes)}。`,
      ).error,
    }
  }
  return {
    ok: true,
    value: { requested, real, name: basename(real), size: stats.size },
  }
}

/**
 * 校验一个本机路径是否仍可作为文件来源（M3 最近文件）。
 *
 * **只读 stat / realpath，不读文件内容**。任何一步失败都按读取侧同一组
 * 错误码返回；`valid:true` 时给 `realPath`，客户端据此把显示路径换成
 * 规范化路径（如果需要）。
 */
export async function checkLocalFilePath(
  rawPath: unknown,
  options: { readonly capabilities: FileCapabilities; readonly maxBytes?: number },
): Promise<LocalPathCheckResult> {
  const shown = typeof rawPath === 'string' ? rawPath.trim() : ''
  const resolved = await resolveLocalPath(
    rawPath,
    options.capabilities,
    options.maxBytes ?? options.capabilities.maxUploadBytes,
  )
  if (resolved.ok) {
    return {
      path: shown,
      valid: true,
      realPath: resolved.value.real,
      name: resolved.value.name,
    }
  }
  return {
    path: shown,
    valid: false,
    code: resolved.error.code,
    status: resolved.error.status,
    message: resolved.error.message,
  }
}

/**
 * 本机路径来源：公共校验 → 读取字节 → 读后复核上限。
 */
async function readPathSource(
  source: Record<string, unknown>,
  capabilities: FileCapabilities,
  maxBytes: number,
): Promise<ReadFileSourceResult> {
  const resolved = await resolveLocalPath(source['path'], capabilities, maxBytes)
  if (!resolved.ok) {
    return { ok: false, error: resolved.error }
  }
  const { real } = resolved.value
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
  return { ok: true, name, bytes, path: real }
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
    ...(read.path === undefined ? {} : { path: read.path }),
    payload: next,
  }
}

/* ─────────────────────────── 统一写入（M1） ─────────────────────────── */

/**
 * 解析 `sink`（请求体 / query 都已归一成这个形状）。
 *
 * 只做**形状**校验：`path` 的安全边界在 {@link writeFileSink} 里（与读取侧的
 * 分工一致——形状错误 400，安全错误 403）。
 */
export function resolveFileSink(value: unknown): ResolvedFileSink {
  if (value === undefined || value === null) return { ok: true, sink: undefined }
  if (!isRecord(value)) {
    return fileSourceError(
      'file-sink-invalid',
      400,
      'sink 必须是对象：{kind:"download"} 或 {kind:"path",path}。',
    )
  }
  const kind = value['kind']
  if (kind === 'download') return { ok: true, sink: { kind: 'download' } }
  if (kind !== 'path') {
    return fileSourceError(
      'file-sink-invalid',
      400,
      `sink.kind=${JSON.stringify(kind)} 不支持；只接受 "download" 或 "path"。`,
    )
  }
  const rawPath = value['path']
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    return fileSourceError(
      'file-sink-invalid',
      400,
      'sink.path 必须是非空绝对路径（路径目标需要 {kind:"path",path}）。',
    )
  }
  const overwrite = value['overwrite']
  if (overwrite !== undefined && typeof overwrite !== 'boolean') {
    return fileSourceError('file-sink-invalid', 400, 'sink.overwrite 只能是布尔值。')
  }
  return {
    ok: true,
    sink: {
      kind: 'path',
      path: rawPath.trim(),
      ...(overwrite === undefined ? {} : { overwrite }),
    },
  }
}

/**
 * `GET /api/...export...` 的目标：query `sink=path&path=<绝对路径>`（也接受
 * `savePath=` 作为 `path` 的别名；`sink=download` 与缺省等价）。
 *
 * GET 没有请求体，路径只能走 query；`path` 里出现 `&` / `#` 时客户端必须
 * `encodeURIComponent`（验收脚本就是这么做的）。
 */
export function resolveFileSinkQuery(
  searchParams: URLSearchParams,
): ResolvedFileSink {
  const sinkValue = searchParams.get('sink')
  const pathValue = searchParams.get('path') ?? searchParams.get('savePath')
  if (sinkValue === null && pathValue === null) return { ok: true, sink: undefined }
  if (sinkValue === 'download') return { ok: true, sink: { kind: 'download' } }
  if (sinkValue === null || sinkValue === 'path') {
    if (pathValue === null || pathValue.trim() === '') {
      return fileSourceError(
        'file-sink-invalid',
        400,
        'sink=path 需要 path=<绝对路径>（GET 只能用 query 传目标）。',
      )
    }
    return resolveFileSink({ kind: 'path', path: pathValue })
  }
  return fileSourceError(
    'file-sink-invalid',
    400,
    `sink=${JSON.stringify(sinkValue)} 不支持；只接受 "download" 或 "path"。`,
  )
}

/** 路径目标的中间判定结果：真实父目录（已 realpath）+ 文件名。 */
interface ResolvedWriteTarget {
  readonly parent: string
  readonly target: string
}

/** 拒绝把"目录写法"当成文件名：结尾分隔符 / `.` / `..`。 */
function writeTargetOf(path: string): ResolvedWriteTarget | FileSourceError {
  if (path.includes('\u0000')) {
    return { code: 'file-sink-invalid', status: 400, message: 'path 含 NUL 字符，不是合法路径。' }
  }
  if (hasDotDotSegment(path)) {
    return {
      code: 'file-path-outside-roots',
      status: 403,
      message: `路径 ${path} 含 ".." 段；只接受允许根内的规范化绝对路径。`,
    }
  }
  if (!isAbsolute(path)) {
    return {
      code: 'file-path-outside-roots',
      status: 403,
      message: `路径 ${path} 不是绝对路径；只接受允许根内的规范化绝对路径。`,
    }
  }
  if (path.endsWith(sep) || path.endsWith('/') || path.endsWith('\\')) {
    return {
      code: 'file-not-regular',
      status: 400,
      message: `写入目标 ${path} 是目录写法（结尾有分隔符）；请给出具体文件名。`,
    }
  }
  const base = basename(path)
  if (base === '' || base === '.' || base === '..') {
    return { code: 'file-sink-invalid', status: 400, message: `写入目标 ${path} 不是具体文件名。` }
  }
  return { parent: dirname(path), target: base }
}

/**
 * 校验一个本机写入路径是否满足 `fileIoCapabilities` 安全边界（不写盘，ADR-0083 P0-4）：
 *  1. 必须 `capabilities.localFiles === true`（否则 403 `local-files-unavailable`）；
 *  2. 拒绝相对路径 / `..` / NUL / 目录结尾；
 *  3. 父目录 `realpath` 必须落在 `capabilities.roots` 内（403 `file-path-outside-roots`）；
 *  4. 若目标已存在，拒绝符号链接（403）与目录/设备（400）。
 */
export async function checkLocalWritePath(
  rawPath: unknown,
  options: { readonly capabilities: FileCapabilities },
): Promise<
  | { readonly ok: true; readonly realPath: string }
  | { readonly ok: false; readonly error: FileSourceError }
> {
  if (!options.capabilities.localFiles) {
    return fileSourceError(
      'local-files-unavailable',
      403,
      '当前部署不支持写入服务器本机路径（localFiles=false）；请使用浏览器下载。',
    )
  }
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    return fileSourceError('file-sink-invalid', 400, '写入路径不能为空。')
  }
  const parsed = writeTargetOf(rawPath.trim())
  if ('code' in parsed) {
    return { ok: false, error: parsed }
  }
  let realParent: string
  try {
    realParent = await realpath(parsed.parent)
  } catch (error) {
    return fileSourceError(
      'file-not-found',
      404,
      `写入目标的父目录不存在或不可访问：${parsed.parent}（${messageOf(error)}）。`,
    )
  }
  if (!options.capabilities.roots.some((root) => isInsideRoot(realParent, root))) {
    return fileSourceError(
      'file-path-outside-roots',
      403,
      `写入路径的父目录 ${realParent} 不在允许根内（${options.capabilities.roots.join('、') || '未配置'}）。`,
    )
  }
  const realTarget = join(realParent, parsed.target)
  try {
    const info = await lstat(realTarget)
    if (info.isSymbolicLink()) {
      return fileSourceError(
        'file-path-outside-roots',
        403,
        `写入目标 ${realTarget} 是符号链接，拒绝覆盖以防写到允许根外。`,
      )
    }
    if (!info.isFile()) {
      return fileSourceError(
        'file-not-regular',
        400,
        `写入目标 ${realTarget} 不是普通文件（目录或设备不可覆盖）。`,
      )
    }
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code !== 'ENOENT') {
      return fileSourceError(
        'file-write-failed',
        500,
        `无法检查写入目标状态：${realTarget}（${messageOf(error)}）。`,
      )
    }
  }
  return { ok: true, realPath: realTarget }
}

/** 写同目录临时文件再 `rename`：失败时删掉临时文件，绝不留下半个目标文件。 */
async function writeAtomically(target: string, bytes: Uint8Array): Promise<void> {
  const temp = join(
    dirname(target),
    `.${basename(target)}.bio-tmp-${process.pid}-${randomBytes(6).toString('hex')}`,
  )
  try {
    // `wx`：临时名撞车时失败而不是覆盖别人；随机名让撞车实际不可能。
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o644 })
    await rename(temp, target)
  } catch (error) {
    try {
      await unlink(temp)
    } catch {
      // 临时文件可能根本没创建（EACCES / 撞名）：不需要清理。
    }
    throw error
  }
}

/**
 * 统一写一个 {@link FileSink}（M1）。
 *
 * `download` 不写盘，把字节数交回调用方（响应照旧）；`path` 的规则：
 *
 *  1. 仅 `capabilities.localFiles === true`，否则 403 `local-files-unavailable`；
 *  2. 拒绝 NUL / `..` / 相对路径；结尾分隔符视为目录 → 400 `file-not-regular`；
 *  3. **父目录** `realpath` 后必须落在允许根内（403 `file-path-outside-roots`）——
 *     用真实父目录 + `basename` 拼出目标，父目录上的符号链接逃不出根；
 *  4. 目标已存在：目录 / 设备一律 400 `file-not-regular`；**符号链接目标拒绝**
 *     （403，语义是"可能写到根外的文件"）；普通文件允许覆盖（`overwrite:false`
 *     时 400 `file-sink-invalid`），响应带 `overwrote:true` + `warning`；
 *  5. 字节数超过上限 → 413 `file-too-large`（与上传同口径）；
 *  6. 同目录临时文件 + `rename` 原子替换；写失败 500 `file-write-failed`，
 *     不留下半文件。
 *
 * @param sink 未信任输入（与请求体同形）
 * @param bytes 要写入的字节（导出端点从自己的响应体里取）
 * @param options.capabilities 服务端能力（`path` 的准入门槛）
 * @param options.maxBytes 本次端点允许的最大字节（缺省能力上限）
 */
export async function writeFileSink(
  sink: unknown,
  bytes: Uint8Array,
  options: {
    readonly capabilities: FileCapabilities
    readonly maxBytes?: number
  },
): Promise<WriteFileSinkResult> {
  const parsed = resolveFileSink(sink)
  if (parsed.ok !== true) return parsed
  const resolved = parsed.sink
  if (resolved === undefined || resolved.kind === 'download') {
    return { ok: true, kind: 'download', bytes: bytes.byteLength }
  }
  const maxBytes =
    options.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : options.capabilities.maxUploadBytes
  if (bytes.byteLength > maxBytes) {
    return fileSourceError(
      'file-too-large',
      413,
      `导出文件 ${humanBytes(bytes.byteLength)}，超过上限 ${humanBytes(maxBytes)}。`,
    )
  }
  if (options.capabilities.localFiles !== true) {
    return fileSourceError(
      'local-files-unavailable',
      403,
      '当前部署没有开放本机路径写入（Web 部署默认关闭）；请改用下载方式，' +
        '或由管理员开启本机文件访问。',
    )
  }
  const shape = writeTargetOf(resolved.path)
  if ('code' in shape) return { ok: false, error: shape }

  let parentReal: string
  try {
    parentReal = await realpath(shape.parent)
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return fileSourceError(
        'file-not-found',
        404,
        `写入目标的目录不存在：${shape.parent}（导出不会自动创建目录）。`,
      )
    }
    return fileSourceError(
      'file-write-failed',
      500,
      `无法解析写入目录 ${shape.parent}：${messageOf(error)}。`,
    )
  }
  if (!options.capabilities.roots.some((root) => isInsideRoot(parentReal, root))) {
    return fileSourceError(
      'file-path-outside-roots',
      403,
      `写入目标的目录 ${parentReal} 不在允许根内（${options.capabilities.roots.join('、') || '未配置'}）。`,
    )
  }
  let parentStats
  try {
    parentStats = await stat(parentReal)
  } catch (error) {
    return fileSourceError(
      'file-not-found',
      404,
      `无法读取写入目录状态：${messageOf(error)}。`,
    )
  }
  if (!parentStats.isDirectory()) {
    return fileSourceError(
      'file-not-regular',
      400,
      `写入目标的父路径 ${parentReal} 不是目录。`,
    )
  }

  const target = join(parentReal, shape.target)
  let existingStats
  try {
    existingStats = await lstat(target)
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code !== 'ENOENT') {
      return fileSourceError(
        'file-write-failed',
        500,
        `无法读取写入目标 ${target}：${messageOf(error)}。`,
      )
    }
    existingStats = undefined
  }
  let overwrote = false
  if (existingStats !== undefined) {
    if (existingStats.isSymbolicLink()) {
      return fileSourceError(
        'file-path-outside-roots',
        403,
        `写入目标 ${target} 是符号链接；不接受链接作为导出目标（可能写到根外）。`,
      )
    }
    if (!existingStats.isFile()) {
      return fileSourceError(
        'file-not-regular',
        400,
        `写入目标 ${target} 已存在且不是普通文件（目录 / 设备等不允许覆盖）。`,
      )
    }
    if (resolved.overwrite === false) {
      return fileSourceError(
        'file-sink-invalid',
        400,
        `写入目标 ${target} 已存在；显式 overwrite:false 时拒绝覆盖。`,
      )
    }
    overwrote = true
  }

  try {
    await writeAtomically(target, bytes)
  } catch (error) {
    return fileSourceError(
      'file-write-failed',
      500,
      `写入 ${target} 失败：${messageOf(error)}；未留下临时文件。`,
    )
  }

  if (overwrote) {
    return {
      ok: true,
      kind: 'path',
      savedPath: target,
      bytes: bytes.byteLength,
      overwrote: true,
      warning: `目标文件已存在，已覆盖：${target}。`,
    }
  }
  return { ok: true, kind: 'path', savedPath: target, bytes: bytes.byteLength }
}
