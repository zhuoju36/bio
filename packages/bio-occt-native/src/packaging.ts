/**
 * 原生 OCCT sidecar **发布包**的清单/校验和/体积/兼容性纯函数（K4）。
 *
 * ## 为什么这些逻辑在 TypeScript 里
 *
 * 发布包不是"打一个 tar 就完了"：解压方要能回答三个问题——**包里有什么**
 * （`MANIFEST.json`）、**字节对不对**（`SHA256SUMS` + 逐文件 sha256）、
 * **这个包能不能在本机跑**（target / 协议 / OCCT 版本）。这三个问题里有两
 * 个半是纯计算：只有"读目录、算哈希、写文件"需要 I/O。
 *
 * 因此：
 *  - `packaging.ts` 只做**无 I/O 的判定**（构建清单、解析清单、对比文件表、
 *    格式化/解析 sha256sum、体积预算、兼容性），单测直接用内存对象覆盖；
 *  - `native/occt-sidecar/scripts/package-sidecar.mjs` 负责读目录、算哈希、
 *    调构建脚本、写归档；它 import 本模块，避免"脚本与测试各有一套清单格式"。
 *
 * ## 包的形态（约定，不是建议）
 *
 * ```text
 * bio-occt-sidecar-<version>-<target>/
 *   bin/bio-occt-sidecar
 *   lib/libTK*.so*            ← 可选：随包 OCCT 共享库（LGPL 可替换）
 *   LICENSE / NOTICE / ...    ← 本仓库许可
 *   licenses/...              ← OCCT / nlohmann 许可全文
 *   MANIFEST.json             ← 本模块定义
 *   SHA256SUMS                ← sha256sum 格式；覆盖 MANIFEST.json 本身
 * ```
 *
 * `files` 不包含 `MANIFEST.json` 与 `SHA256SUMS`（前者不能给自己算哈希，
 * 后者是派生文件）；`SHA256SUMS` 覆盖**除自己以外**的所有文件，于是清单
 * 本身也在校验链里。
 *
 * ## 错误形态
 *
 * - **构建/解析**外部文本：抛 `Error`，消息是可直接展示的中文（清单是另一
 *   个程序/流水线的产物，坏值必须让流水线失败，而不是返回半个对象）；
 * - **校验**已有对象：返回 `{ok, problems}`（校验方通常要收集所有问题一次
 *   报出来，不希望在第一个坏文件处中断）。
 */

import { createHash } from 'node:crypto'

import { formatOcctVersion, parseOcctVersion } from './version.ts'

/** 清单格式标识（`MANIFEST.json` 的 `format`）。 */
export const NATIVE_PACKAGE_FORMAT = 'bio-occt-sidecar-package'

/** 清单 schema 版本；字段增删/语义变化时 +1。 */
export const NATIVE_PACKAGE_SCHEMA_VERSION = 1

/** 发布包里的 sidecar 可执行文件名（与 CMake target 一致）。 */
export const NATIVE_SIDECAR_EXECUTABLE = 'bio-occt-sidecar'

/** 清单文件名。 */
export const NATIVE_PACKAGE_MANIFEST_FILE = 'MANIFEST.json'

/** 校验和文件名（sha256sum 兼容格式）。 */
export const NATIVE_PACKAGE_CHECKSUMS_FILE = 'SHA256SUMS'

/**
 * K4 随包发布的目标平台。
 *
 * 只有 linux-x64 打进发布包；其它平台（darwin-arm64 / win32-x64 …）本轮
 * **不提供预编译产物**，运行时发现会给出"从源码构建或用 BIO_OCCT_NATIVE_BIN
 * 指定自己的构建"的可读错误，而不是猜一个下载地址。
 */
export const NATIVE_PACKAGE_TARGETS = ['linux-x64'] as const

/** 支持的目标平台。 */
export type NativePackageTarget = (typeof NATIVE_PACKAGE_TARGETS)[number]

/** 压缩归档体积上限（200 MiB）。超过就说明把不该进包的东西打进去了。 */
export const NATIVE_PACKAGE_MAX_ARCHIVE_BYTES = 200 * 1024 * 1024

/** 解包后体积上限（512 MiB）。最小 OCCT 安装 66 MB，留足余量但不放任。 */
export const NATIVE_PACKAGE_MAX_UNPACKED_BYTES = 512 * 1024 * 1024

/** 清单里的单个文件：包内相对 POSIX 路径、字节数、小写 sha256。 */
export interface NativePackageFileEntry {
  readonly path: string
  readonly bytes: number
  readonly sha256: string
}

/** 清单里的构建溯源（都是可选项：信息缺失不应让包不可用）。 */
export interface NativePackageBuildInfo {
  /** 编译器标识（`gcc (Ubuntu …) 11.4.0` 这类首行）。 */
  readonly compiler?: string
  /** CMake 版本首行。 */
  readonly cmake?: string
  /** OCCT 源码下载地址（LGPL 源码获取方式的一部分）。 */
  readonly occtSourceUrl?: string
  /** OCCT 源码归档 sha256。 */
  readonly occtSourceSha256?: string
  /** OCCT 构建配置摘要（模块开关）。 */
  readonly occtBuild?: string
}

/** `MANIFEST.json` 的完整形状。 */
export interface NativeSidecarPackageManifest {
  readonly format: typeof NATIVE_PACKAGE_FORMAT
  readonly schemaVersion: number
  readonly name: string
  readonly version: string
  /** 目标平台标识，例如 `linux-x64`；解析时不强制在支持清单里（见兼容性检查）。 */
  readonly target: string
  /** 线协议版本，必须与客户端常量相等。 */
  readonly protocolVersion: number
  /** OCCT 版本，例如 `7.9.1`。 */
  readonly occtVersion: string
  /** 可执行文件的包内路径（例如 `bin/bio-occt-sidecar`），必须出现在 `files`。 */
  readonly executable: string
  /** 生成时间（ISO-8601）。 */
  readonly createdAt: string
  readonly build?: NativePackageBuildInfo
  /** 除 `MANIFEST.json` / `SHA256SUMS` 之外的全部文件，按路径排序。 */
  readonly files: readonly NativePackageFileEntry[]
}

/** 校验问题（`path` 是包内路径，缺省表示整包级问题）。 */
export interface NativePackageProblem {
  readonly path?: string
  readonly message: string
}

/** 校验结果：`problems` 为空即 ok。 */
export interface NativePackageVerification {
  readonly ok: boolean
  readonly problems: readonly NativePackageProblem[]
}

/** 构建清单的输入（脚本从暂存目录算完后传入）。 */
export interface NativePackageManifestInput {
  readonly name?: string
  readonly version: string
  readonly target: string
  readonly protocolVersion: number
  readonly occtVersion: string
  readonly executable?: string
  readonly createdAt: string
  readonly build?: NativePackageBuildInfo
  readonly files: readonly NativePackageFileEntry[]
}

/** `SHA256SUMS` 的一行：路径 + 小写 sha256。 */
export interface NativePackageChecksumEntry {
  readonly path: string
  readonly sha256: string
}

/** 实际文件的字节与哈希（`verifyNativePackageFiles` 的入参）。 */
export interface NativePackageActualFile {
  readonly bytes: number
  readonly sha256: string
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/
const CHECKSUM_LINE_PATTERN = /^([0-9a-f]{64}) [ *](.+)$/
const MAX_PACKAGE_PATH_LENGTH = 512

/* ───────────────────────────── 基础工具 ───────────────────────────── */

function fail(message: string): never {
  throw new Error(message)
}

function messageOfError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function requireRecord(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(`${what} 必须是 JSON 对象。`)
  }
  return value as Record<string, unknown>
}

function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`${what} 必须是非空字符串（收到 ${JSON.stringify(value)}）。`)
  }
  return value
}

function requireInteger(value: unknown, what: string, minimum: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum) {
    fail(`${what} 必须是 >= ${minimum} 的整数（收到 ${JSON.stringify(value)}）。`)
  }
  return value
}

function requireIsoTimestamp(value: unknown, what: string): string {
  const text = requireString(value, what)
  if (Number.isNaN(Date.parse(text))) {
    fail(`${what} 必须是 ISO-8601 时间字符串（收到 ${JSON.stringify(text)}）。`)
  }
  return text
}

/** 是否是安全的包内相对 POSIX 路径（拒绝绝对路径、`..`、反斜杠、空段）。 */
export function isSafePackagePath(path: string): boolean {
  if (path === '' || path.length > MAX_PACKAGE_PATH_LENGTH) return false
  if (path.includes('\\') || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false
  return path
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..')
}

function requirePackagePath(value: unknown, what: string): string {
  const path = requireString(value, what)
  if (!isSafePackagePath(path)) {
    fail(
      `${what} 必须是包内相对 POSIX 路径（不能绝对、不能含 .. 或反斜杠）：` +
        `${JSON.stringify(path)}。`,
    )
  }
  return path
}

/** 是否是 64 位小写十六进制 sha256。 */
export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_PATTERN.test(value)
}

function requireSha256(value: unknown, what: string): string {
  if (!isSha256Hex(value)) {
    fail(`${what} 必须是 64 位小写十六进制 sha256（收到 ${JSON.stringify(value)}）。`)
  }
  return value
}

function requireFileEntry(value: unknown, what: string): NativePackageFileEntry {
  const record = requireRecord(value, what)
  return {
    path: requirePackagePath(record['path'], `${what}.path`),
    bytes: requireInteger(record['bytes'], `${what}.bytes`, 0),
    sha256: requireSha256(record['sha256'], `${what}.sha256`),
  }
}

function sortPackageFiles(
  entries: readonly NativePackageFileEntry[],
): NativePackageFileEntry[] {
  const sorted = [...entries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1]
    const current = sorted[index]
    if (previous !== undefined && current !== undefined && previous.path === current.path) {
      fail(`发布包文件路径重复：${current.path}。`)
    }
  }
  return sorted
}

function normalizeBuildInfo(value: NativePackageBuildInfo): NativePackageBuildInfo {
  const record = requireRecord(value, 'build')
  const optional = (field: keyof NativePackageBuildInfo): string | undefined => {
    const raw = record[field]
    if (raw === undefined) return undefined
    if (typeof raw !== 'string' || raw.trim() === '') {
      fail(`build.${String(field)} 给出时必须是非空字符串。`)
    }
    return raw
  }
  const compiler = optional('compiler')
  const cmake = optional('cmake')
  const occtSourceUrl = optional('occtSourceUrl')
  const occtSourceSha256 = optional('occtSourceSha256')
  const occtBuild = optional('occtBuild')
  return {
    ...(compiler === undefined ? {} : { compiler }),
    ...(cmake === undefined ? {} : { cmake }),
    ...(occtSourceUrl === undefined ? {} : { occtSourceUrl }),
    ...(occtSourceSha256 === undefined ? {} : { occtSourceSha256 }),
    ...(occtBuild === undefined ? {} : { occtBuild }),
  }
}

/* ─────────────────────────── 哈希 / 体积格式 ─────────────────────────── */

/** 计算字节串的 sha256（小写十六进制）。 */
export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

/** 人类可读体积（`1.5 MiB`）；非法输入原样转成字符串，便于错误信息展示。 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return String(bytes)
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'] as const
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  if (unit === 0) return `${value} B`
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(digits)} ${units[unit] ?? 'B'}`
}

/** 清单登记文件的字节总和（解包体积，不含清单与校验和文件）。 */
export function nativePackageTotalBytes(
  manifest: NativeSidecarPackageManifest,
): number {
  return manifest.files.reduce((total, file) => total + file.bytes, 0)
}

/* ─────────────────────────── 构建 / 解析清单 ─────────────────────────── */

/**
 * 构建 `MANIFEST.json`（脚本调用；测试直接构造内存输入）。
 *
 * 会校验：目标平台在支持清单、协议版本 >= 1、OCCT 版本可解析、时间合法、
 * 文件路径安全且不重复、`executable` 确实在 `files` 里、哈希正常。任何一项
 * 不合格都抛错——流水线应当在写清单这一步就失败，而不是产出一个"看起来
 * 有清单"的坏包。
 */
export function buildNativePackageManifest(
  input: NativePackageManifestInput,
): NativeSidecarPackageManifest {
  const name = input.name === undefined ? 'bio-occt-sidecar' : requireString(input.name, 'name')
  const version = requireString(input.version, 'version')
  const target = requireString(input.target, 'target')
  if (!(NATIVE_PACKAGE_TARGETS as readonly string[]).includes(target)) {
    fail(
      `发布包 target=${JSON.stringify(target)} 不在本版支持清单 ` +
        `（${NATIVE_PACKAGE_TARGETS.join(' / ')}）里；跨平台产物需要先扩清单与发现逻辑。`,
    )
  }
  const protocolVersion = requireInteger(input.protocolVersion, 'protocolVersion', 1)
  const occtVersion = requireString(input.occtVersion, 'occtVersion')
  if (parseOcctVersion(occtVersion) === null) {
    fail(
      `occtVersion=${JSON.stringify(occtVersion)} 不是合法的 OCCT 版本号（应形如 7.9.1）。`,
    )
  }
  const executable = requirePackagePath(
    input.executable ?? `bin/${NATIVE_SIDECAR_EXECUTABLE}`,
    'executable',
  )
  const createdAt = requireIsoTimestamp(input.createdAt, 'createdAt')
  if (!Array.isArray(input.files) || input.files.length === 0) {
    fail('发布包 files 必须是非空数组（连可执行文件都没有的包不叫发布包）。')
  }
  const files = sortPackageFiles(
    input.files.map((entry, index) => requireFileEntry(entry, `files[${index}]`)),
  )
  if (!files.some((file) => file.path === executable)) {
    fail(`executable=${JSON.stringify(executable)} 没有出现在 files 里（清单必须可自证）。`)
  }
  const build = input.build === undefined ? undefined : normalizeBuildInfo(input.build)
  return {
    format: NATIVE_PACKAGE_FORMAT,
    schemaVersion: NATIVE_PACKAGE_SCHEMA_VERSION,
    name,
    version,
    target,
    protocolVersion,
    occtVersion,
    executable,
    createdAt,
    ...(build === undefined ? {} : { build }),
    files,
  }
}

/**
 * 解析并严格校验 `MANIFEST.json` 文本。
 *
 * 与构建器不同，解析器**不要求** target 在支持清单里：校验工具可能检查一个
 * 为别的平台打的包；"能不能在本机跑"由 {@link checkNativePackageCompatibility}
 * 回答。坏 JSON、错 format、错 schema、缺字段都抛可读中文错误。
 */
export function parseNativePackageManifest(text: string): NativeSidecarPackageManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    fail(`发布包 MANIFEST 不是合法 JSON：${messageOfError(error)}。`)
  }
  const record = requireRecord(parsed, '发布包 MANIFEST')
  if (record['format'] !== NATIVE_PACKAGE_FORMAT) {
    fail(
      `MANIFEST.format=${JSON.stringify(record['format'])}，期望 ` +
        `${JSON.stringify(NATIVE_PACKAGE_FORMAT)}；这不是 bio-occt-sidecar 的发布包。`,
    )
  }
  const schemaVersion = requireInteger(record['schemaVersion'], 'schemaVersion', 1)
  if (schemaVersion !== NATIVE_PACKAGE_SCHEMA_VERSION) {
    fail(
      `MANIFEST.schemaVersion=${schemaVersion}，本客户端只认 ${NATIVE_PACKAGE_SCHEMA_VERSION}；` +
        '请升级客户端或使用对应版本的发布包。',
    )
  }
  const name = requireString(record['name'], 'name')
  const version = requireString(record['version'], 'version')
  const target = requireString(record['target'], 'target')
  const protocolVersion = requireInteger(record['protocolVersion'], 'protocolVersion', 1)
  const occtVersion = requireString(record['occtVersion'], 'occtVersion')
  if (parseOcctVersion(occtVersion) === null) {
    fail(`MANIFEST.occtVersion=${JSON.stringify(occtVersion)} 不是合法版本号。`)
  }
  const executable = requirePackagePath(record['executable'], 'executable')
  const createdAt = requireIsoTimestamp(record['createdAt'], 'createdAt')

  const rawBuild = record['build']
  const build = rawBuild === undefined ? undefined : normalizeBuildInfo(rawBuild as NativePackageBuildInfo)

  const rawFiles = record['files']
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    fail('MANIFEST.files 必须是非空数组。')
  }
  const files: NativePackageFileEntry[] = []
  const seen = new Set<string>()
  for (let index = 0; index < rawFiles.length; index += 1) {
    const entry = requireFileEntry(rawFiles[index], `files[${index}]`)
    if (seen.has(entry.path)) fail(`MANIFEST.files 路径重复：${entry.path}。`)
    seen.add(entry.path)
    files.push(entry)
  }
  if (!seen.has(executable)) {
    fail(`MANIFEST.executable=${JSON.stringify(executable)} 不在 files 里。`)
  }
  return {
    format: NATIVE_PACKAGE_FORMAT,
    schemaVersion,
    name,
    version,
    target,
    protocolVersion,
    occtVersion,
    executable,
    createdAt,
    ...(build === undefined ? {} : { build }),
    files,
  }
}

/* ─────────────────────────── SHA256SUMS ─────────────────────────── */

/**
 * 格式化为 sha256sum 兼容文本：`<hash>  <path>` 每行一条，按路径排序。
 *
 * 两个空格是 sha256sum 的文本模式标记；`sha256sum -c SHA256SUMS` 可直接用。
 */
export function formatSha256Sums(
  entries: readonly NativePackageChecksumEntry[],
): string {
  if (entries.length === 0) return ''
  const normalized = entries.map((entry, index) => {
    const record = requireRecord(entry, `checksums[${index}]`)
    return {
      path: requirePackagePath(record['path'], `checksums[${index}].path`),
      sha256: requireSha256(record['sha256'], `checksums[${index}].sha256`),
    }
  })
  const sorted = [...normalized].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1]
    const current = sorted[index]
    if (previous !== undefined && current !== undefined && previous.path === current.path) {
      fail(`SHA256SUMS 路径重复：${current.path}。`)
    }
  }
  return `${sorted.map((entry) => `${entry.sha256}  ${entry.path}`).join('\n')}\n`
}

/**
 * 解析 sha256sum 兼容文本。
 *
 * 空行跳过（末尾换行是正常的）；其余行必须严格匹配
 * `<64 位小写 hex><空格><空格或 *><路径>`，路径必须是安全的包内相对路径。
 * 行号写进错误信息，流水线日志能直接定位。
 */
export function parseSha256Sums(text: string): readonly NativePackageChecksumEntry[] {
  const lines = text.split('\n')
  const entries: NativePackageChecksumEntry[] = []
  const seen = new Set<string>()
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').replace(/\r$/, '')
    if (line.trim() === '') continue
    const match = CHECKSUM_LINE_PATTERN.exec(line)
    if (match === null) {
      fail(
        `SHA256SUMS 第 ${index + 1} 行不是 sha256sum 格式` +
          `（<64 位小写 hex><两个空格><包内路径>）：${JSON.stringify(line)}。`,
      )
    }
    const sha256 = match[1] ?? ''
    const path = match[2] ?? ''
    if (!isSafePackagePath(path)) {
      fail(`SHA256SUMS 第 ${index + 1} 行的路径不是包内相对路径：${JSON.stringify(path)}。`)
    }
    if (seen.has(path)) fail(`SHA256SUMS 第 ${index + 1} 行路径重复：${path}。`)
    seen.add(path)
    entries.push({ path, sha256 })
  }
  return entries
}

/* ─────────────────────────── 校验 ─────────────────────────── */

/**
 * 逐文件对比清单与实际文件。
 *
 * `actual` 是**除** `MANIFEST.json` / `SHA256SUMS` 之外的包内文件表（这两个
 * 由调用方单独校验）。清单里少文件、多文件、大小不符、哈希不符都进
 * `problems`；全部问题一次报出，不在第一个错误处中断。
 */
export function verifyNativePackageFiles(
  manifest: NativeSidecarPackageManifest,
  actual: Readonly<Record<string, NativePackageActualFile>>,
): NativePackageVerification {
  const problems: NativePackageProblem[] = []
  const expected = new Set<string>()
  for (const file of manifest.files) {
    expected.add(file.path)
    const found = actual[file.path]
    if (found === undefined) {
      problems.push({
        path: file.path,
        message: `发布包缺少清单登记的文件：${file.path}。`,
      })
      continue
    }
    if (found.bytes !== file.bytes) {
      problems.push({
        path: file.path,
        message:
          `文件大小与清单不一致：${file.path} 期望 ${file.bytes} 字节，` +
          `实际 ${found.bytes} 字节。`,
      })
    }
    if (found.sha256 !== file.sha256) {
      problems.push({
        path: file.path,
        message:
          `sha256 与清单不一致：${file.path} 期望 ${file.sha256}，` +
          `实际 ${found.sha256}（文件被改动或打包后重算）。`,
      })
    }
  }
  for (const path of Object.keys(actual).sort()) {
    if (!expected.has(path)) {
      problems.push({
        path,
        message: `发布包含有清单未登记的文件：${path}（清单必须可枚举整包）。`,
      })
    }
  }
  return { ok: problems.length === 0, problems }
}

/**
 * 对比 `SHA256SUMS` 与清单登记值。
 *
 * `SHA256SUMS` 覆盖除自己以外的所有文件，因此默认允许（也要求）多出一条
 * `MANIFEST.json`；其它多出的路径视为问题（有人塞了文件但没进清单）。
 */
export function verifyNativePackageChecksums(
  manifest: NativeSidecarPackageManifest,
  checksums: readonly NativePackageChecksumEntry[],
  options: { readonly allowExtra?: readonly string[] } = {},
): NativePackageVerification {
  const problems: NativePackageProblem[] = []
  const byPath = new Map<string, string>()
  for (const entry of checksums) byPath.set(entry.path, entry.sha256)
  for (const file of manifest.files) {
    const hash = byPath.get(file.path)
    if (hash === undefined) {
      problems.push({
        path: file.path,
        message: `SHA256SUMS 缺少清单登记的文件：${file.path}。`,
      })
      continue
    }
    if (hash !== file.sha256) {
      problems.push({
        path: file.path,
        message:
          `SHA256SUMS 与清单不一致：${file.path} 清单 ${file.sha256}，` +
          `校验和文件 ${hash}。`,
      })
    }
  }
  const known = new Set(manifest.files.map((file) => file.path))
  const allowedExtra = new Set(
    options.allowExtra ?? [NATIVE_PACKAGE_MANIFEST_FILE],
  )
  for (const entry of checksums) {
    if (known.has(entry.path) || allowedExtra.has(entry.path)) continue
    problems.push({
      path: entry.path,
      message: `SHA256SUMS 多出清单未登记的文件：${entry.path}。`,
    })
  }
  return { ok: problems.length === 0, problems }
}

/** 包体积预算（归档体积与解包体积分开判：压缩率骗不了人）。 */
export interface NativePackageSizes {
  readonly archiveBytes?: number
  readonly unpackedBytes?: number
}

/** 可覆盖的体积上限（测试/私有发行版用；缺省用本模块常量）。 */
export interface NativePackageSizeLimits {
  readonly maxArchiveBytes?: number
  readonly maxUnpackedBytes?: number
}

/**
 * 检查包体积预算。
 *
 * 首版发布包的实测体积写在 `docs/native-occt-packaging.md`：最小 OCCT 安装
 * 66 MB，sidecar 约 0.5 MB，压缩后远低于上限。上限的意义是**挡住误打包**
 * （例如把整个构建目录/源码树打进归档），不是产品级限制。
 */
export function checkNativePackageSize(
  sizes: NativePackageSizes,
  limits: NativePackageSizeLimits = {},
): NativePackageVerification {
  const maxArchive = limits.maxArchiveBytes ?? NATIVE_PACKAGE_MAX_ARCHIVE_BYTES
  const maxUnpacked = limits.maxUnpackedBytes ?? NATIVE_PACKAGE_MAX_UNPACKED_BYTES
  const problems: NativePackageProblem[] = []
  const check = (
    value: number | undefined,
    max: number,
    what: string,
    path: string,
  ): void => {
    if (value === undefined) return
    if (!Number.isFinite(value) || value < 0) {
      problems.push({
        path,
        message: `${what} 必须是 >= 0 的有限字节数（收到 ${String(value)}）。`,
      })
      return
    }
    if (value > max) {
      problems.push({
        path,
        message:
          `${what} ${formatByteSize(value)}（${value} 字节）超过上限 ` +
          `${formatByteSize(max)}（${max} 字节）；检查是否把构建目录/源码打进了包。`,
      })
    }
  }
  check(sizes.archiveBytes, maxArchive, '压缩归档体积', 'archive')
  check(sizes.unpackedBytes, maxUnpacked, '解包后体积', 'unpacked')
  return { ok: problems.length === 0, problems }
}

/** 兼容性检查的期望值（缺省项跳过对应用户判定）。 */
export interface NativePackageCompatibilitySpec {
  /** 当前机器/运行时的目标平台，例如 `linux-x64`。 */
  readonly target?: string
  /** 客户端线协议版本。 */
  readonly protocolVersion?: number
  /** 期望的 OCCT 版本（`7.9` 接受 7.9.x，`7.9.1` 要求补丁位相等）。 */
  readonly occtVersion?: string
}

/**
 * 判断一个发布包能不能在本机/本客户端使用。
 *
 * 三道闸门：
 *  1. `target`：包必须支持且与当前平台一致（否则二进制根本跑不起来）；
 *  2. `protocolVersion`：必须与客户端常量相等（信封/字段语义可能变了）；
 *  3. `occtVersion`：可选的构建溯源校验（同一份 sidecar 换 OCCT 补丁版本时，
 *     提醒部署方重新验证；不能默认"7.9.0 和 7.9.1 一样"）。
 */
export function checkNativePackageCompatibility(
  manifest: NativeSidecarPackageManifest,
  spec: NativePackageCompatibilitySpec,
): NativePackageVerification {
  const problems: NativePackageProblem[] = []
  if (manifest.schemaVersion !== NATIVE_PACKAGE_SCHEMA_VERSION) {
    problems.push({
      message:
        `发布包 schemaVersion=${manifest.schemaVersion}，本客户端只认 ` +
        `${NATIVE_PACKAGE_SCHEMA_VERSION}。`,
    })
  }
  if (!(NATIVE_PACKAGE_TARGETS as readonly string[]).includes(manifest.target)) {
    problems.push({
      message:
        `发布包 target=${JSON.stringify(manifest.target)} 不在本版支持清单 ` +
        `（${NATIVE_PACKAGE_TARGETS.join(' / ')}）里。`,
    })
  } else if (spec.target !== undefined && spec.target !== manifest.target) {
    problems.push({
      message:
        `发布包 target=${JSON.stringify(manifest.target)} 与当前平台 ` +
        `${JSON.stringify(spec.target)} 不一致；请使用对应平台的发布包。`,
    })
  }
  if (
    spec.protocolVersion !== undefined &&
    manifest.protocolVersion !== spec.protocolVersion
  ) {
    problems.push({
      message:
        `发布包线协议版本 ${manifest.protocolVersion} 与客户端 ` +
        `${spec.protocolVersion} 不一致；请把 sidecar 与客户端升级到同一版本。`,
    })
  }
  if (spec.occtVersion !== undefined) {
    const expected = parseOcctVersion(spec.occtVersion)
    if (expected === null) {
      problems.push({
        message: `期望的 OCCT 版本 ${JSON.stringify(spec.occtVersion)} 不是合法版本号。`,
      })
    } else {
      const actual = parseOcctVersion(manifest.occtVersion)
      if (actual === null) {
        problems.push({
          message: `发布包 occtVersion=${JSON.stringify(manifest.occtVersion)} 不是合法版本号。`,
        })
      } else if (expected.major !== actual.major || expected.minor !== actual.minor) {
        problems.push({
          message:
            `发布包基于 OCCT ${formatOcctVersion(actual)}，期望 ` +
            `${formatOcctVersion(expected)}；请重新构建或用 --occt-version 指定。`,
        })
      } else if (expected.patch !== null && expected.patch !== actual.patch) {
        problems.push({
          message:
            `发布包基于 OCCT ${formatOcctVersion(actual)}，期望补丁版本 ` +
            `${formatOcctVersion(expected)} 完全一致。`,
        })
      }
    }
  }
  return { ok: problems.length === 0, problems }
}
