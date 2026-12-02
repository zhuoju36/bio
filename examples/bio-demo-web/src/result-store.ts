/**
 * 求解结果的**服务端权威**持久化存储（P150）。
 *
 * ## 为什么需要
 *
 * 结果不是文档内容（ADR-0017 §一）：它按 `inputHash` 绑定输入，从不写进
 * `project.json`。在 P150 之前，一次求解的结果只在两个地方：服务端工作台的
 * `#lastRun`（内存）与浏览器 store。进程重启、普通 `open`（清结果缓存）之后
 * 结果就没了——用户必须重新求解，哪怕输入一个字都没改。
 *
 * 本模块把结果落到**服务端磁盘**，让"重启 / 重新打开项目"可以恢复。浏览器
 * IndexedDB 只做缓存（见 `docs/result-persistence.md`），服务端文件才是权威。
 *
 * ## 一个 inputHash 一个文件，不是每工况一个碎片
 *
 * 路径固定为 `<resultsRoot>/<guidSafe>/<inputHash>.bin.gz`。单工况求解只产生
 * 一条（或几条）工况结果，如果按"每次求解一个文件"存，恢复时就要把很多碎片
 * 拼成一份结果，还会出现"这份碎片属于哪份输入的哪一版"的判定问题。
 * 所以每次写盘都是**读旧文件 → 合并 → 原子写回**：同名工况以新结果为准，
 * 其余工况保留。这样：
 *
 *  - 单工况求解保存该工况，不抹掉同一输入下已算过的其它工况；
 *  - 全部求解保存全部，覆盖同名；
 *  - 输入一改（inputHash 变）就是**另一个文件**，旧结果留在旧文件里，撤销回
 *    去还能恢复（旧文件由 GC/配额淘汰，不在编辑时删除）。
 *
 * 合并只发生在 `result.cases` / `combinations` / `statuses` / `problems` 这四张
 * 按名字索引的表上；顶层字段（solverId、dofs、analysisType、derivedFingerprint、
 * elapsedMs、ranAt、caseName、skippedCombinations、warnings）与 `provenance`
 * 取**新** run：它们描述"最近一次求解"，合并会制造一份没有真实出处的混合记录。
 *
 * ## 文件格式（服务端内部缓存，跨 Node 版本失效）
 *
 * ```text
 * gzip(
 *   "BIORS1\n" +
 *   JSON.stringify({ formatVersion: 1, nodeMajor, savedAt, guid, inputHash }) + "\n" +
 *   v8.serialize(run)
 * )
 * ```
 *
 * 用 `v8.serialize` 是为了原样保住 `Float64Array`（位移/反力/振型/时程历史）
 * 与嵌套结构；`JSON.stringify` 会把 TypedArray 变成 `{"0":…}` 对象，读回来要
 * 逐字段重建，既慢又容易漏。代价是格式**只在同一 Node 大版本内有效**：不同
 * Node 的 struct 布局可能变，所以 header 记 `nodeMajor`，不匹配就按坏文件处理。
 * 这也意味着文件不是跨语言/长期归档格式（见文档「限制」）。
 *
 * ## 安全
 *
 * guid / hash 直接参与路径，所以：
 *  - guid 只保留 `[A-Za-z0-9._-]`，其余替换 `_`；`..` 与绝对路径**拒绝**；
 *  - hash 只接受十六进制；
 *  - 最终路径必须落在 `resultsRoot` 内（`path.relative` 检查，不靠字符串前缀）；
 *  - 不跟随符号链接：guid 目录 / 结果文件是 symlink 时拒绝写、读按无效处理
 *    （避免把结果写到 resultsRoot 之外）。
 */

import { randomBytes } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { deserialize, serialize } from 'node:v8'

import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

/** 文件魔数（第一行）。改格式时必须换它，旧读取方会明确拒绝而不是误读。 */
export const RESULT_STORE_MAGIC = 'BIORS1'
/** header 的 `formatVersion`。 */
export const RESULT_STORE_VERSION = 1
/** 结果文件后缀。 */
export const RESULT_FILE_SUFFIX = '.bin.gz'
/** 默认每个 guid 保留多少个 inputHash 版本。 */
export const DEFAULT_KEEP_HASHES_PER_GUID = 3
/** 默认全局结果目录字节上限：512 MiB。 */
export const DEFAULT_MAX_TOTAL_BYTES = 512 * 1024 * 1024

const MAGIC_BYTES = Buffer.from(`${RESULT_STORE_MAGIC}\n`, 'utf8')
const GUID_SAFE_PATTERN = /^[A-Za-z0-9._-]+$/
const GUID_UNSAFE_CHARS = /[^A-Za-z0-9._-]/g
const HASH_PATTERN = /^[0-9a-fA-F]+$/

const gzipAsync = promisify(gzip)
const gunzipAsync = promisify(gunzip)

/** 路径 / 参数非法或文件系统操作失败时抛它（全部消息都可操作）。 */
export class ResultStoreError extends Error {
  override readonly name = 'ResultStoreError'
}

/** 配额。`undefined` 的字段由调用方或环境变量补默认值。 */
export interface ResultQuota {
  /** 每个 guid 保留最近多少个 inputHash 文件。 */
  readonly keepHashesPerGuid: number
  /** 全部 guid 合计的字节上限。 */
  readonly maxTotalBytes: number
}

/** 写一次结果的返回。 */
export interface SaveRunResult {
  /** 实际写入的绝对路径。 */
  readonly path: string
  /** run 绑定的 inputHash。 */
  readonly inputHash: string
  /** 压缩后写盘字节数（含 header）。 */
  readonly bytes: number
  /** 是否与已有文件合并（false = 首次写入该 hash）。 */
  readonly merged: boolean
}

/** 保存片段时的输入。`inputHash` 取自 `run.inputHash`，不单独传，避免两处不一致。 */
export interface SaveRunFragmentOptions {
  readonly resultsRoot: string
  readonly guid: string
  readonly run: AnalysisRun
  readonly warn?: ((message: string) => void) | undefined
}

/** 读取时处理坏文件的可选回调。 */
export interface LoadRunOptions {
  readonly warn?: ((message: string) => void) | undefined
}

/** GC 选项；缺省用环境变量或内置默认值。 */
export interface PruneResultsOptions {
  readonly keepHashesPerGuid?: number | undefined
  readonly maxTotalBytes?: number | undefined
  readonly warn?: ((message: string) => void) | undefined
}

/** GC 报告（测试与启动日志用）。 */
export interface PruneResultsReport {
  readonly deleted: readonly string[]
  readonly freedBytes: number
  readonly keptBytes: number
  readonly keptHashes: number
}

interface RunFileHeader {
  readonly formatVersion: number
  readonly nodeMajor: string
  readonly savedAt: string
  readonly guid: string
  readonly inputHash: string
}

interface ResultFileEntry {
  readonly path: string
  readonly guidSegment: string
  readonly hash: string
  readonly size: number
  readonly mtimeMs: number
}

/** 任意异常 → 一行可读文本。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorCodeOf(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  const code = error['code']
  return typeof code === 'string' ? code : undefined
}

function isNotFound(error: unknown): boolean {
  return errorCodeOf(error) === 'ENOENT'
}

/** 当前 Node 的大版本（文件格式兼容边界）。 */
export function currentNodeMajor(): string {
  return process.versions.node.split('.')[0] ?? ''
}

/**
 * 结果根目录：`BIO_RESULTS_DIR` 优先，否则 `<DATA_DIR>/struct-results`。
 *
 * `DATA_DIR` 由调用方传入（本模块不读 `BIO_DATA_DIR`）：同一份数据目录可能被
 * 测试 / 多实例以不同参数打开，模块里再读一次 env 就会让"根目录是谁"出现
 * 两套答案。`env` 可注入，测试不必改 `process.env`。
 */
export function resolveResultsRoot(dataDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = env['BIO_RESULTS_DIR']
  return override !== undefined && override !== '' ? override : join(dataDir, 'struct-results')
}

/**
 * 配额：环境变量覆盖默认值；非法值**回落默认值**而不是让服务起不来。
 *
 * 结果缓存是性能/体验设施，一个写错的 env 不该变成启动失败。非法值在文档里
 * 明说按默认值处理。
 */
export function resolveResultQuota(env: NodeJS.ProcessEnv = process.env): ResultQuota {
  return {
    keepHashesPerGuid: positiveInteger(env['BIO_RESULTS_KEEP_HASHES'], DEFAULT_KEEP_HASHES_PER_GUID),
    maxTotalBytes: positiveInteger(env['BIO_RESULTS_MAX_BYTES'], DEFAULT_MAX_TOTAL_BYTES),
  }
}

function positiveInteger(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

/**
 * guid → 目录名。
 *
 * 允许的字符直接保留，其余替换 `_`；`..` / 绝对路径 / 含 `..` 路径段的输入
 * 一律拒绝——被替换后的名字虽然安全，但"用户给了一个想穿越的 guid"本身是
 * 调用方 bug，静默改名会让问题藏起来。
 */
export function guidSegmentOf(guid: string): string {
  if (typeof guid !== 'string' || guid.trim() === '') {
    throw new ResultStoreError('结果持久化需要非空的文档 guid。')
  }
  if (isAbsolute(guid)) {
    throw new ResultStoreError(`拒绝持久化结果：guid 不能是绝对路径（收到 ${JSON.stringify(guid)}）。`)
  }
  if (guid === '.' || guid === '..' || guid.split(/[\\/]/).includes('..')) {
    throw new ResultStoreError(`拒绝持久化结果：guid 不能包含 ".." 路径段（收到 ${JSON.stringify(guid)}）。`)
  }
  const sanitized = guid.replace(GUID_UNSAFE_CHARS, '_')
  // 空 guid 已被上面拒绝；这里再守一次"替换后仍必须是合法目录名"。
  if (!GUID_SAFE_PATTERN.test(sanitized) || sanitized === '.' || sanitized === '..') {
    throw new ResultStoreError(
      `拒绝持久化结果：guid（${JSON.stringify(guid)}）替换非法字符后不是合法目录名。`,
    )
  }
  return sanitized
}

/** inputHash → 文件名（不含后缀）。只接受十六进制，防止 `../x` 之类的穿越。 */
export function hashSegmentOf(inputHash: string): string {
  if (typeof inputHash !== 'string' || !HASH_PATTERN.test(inputHash)) {
    throw new ResultStoreError(
      `拒绝访问结果缓存：inputHash 必须是非空十六进制字符串（收到 ${JSON.stringify(inputHash)}）。`,
    )
  }
  return inputHash
}

/** 结果文件绝对路径；所有路径校验在这里收口。 */
function resultFilePath(resultsRoot: string, guid: string, inputHash: string): string {
  const root = resolve(resultsRoot)
  const guidSegment = guidSegmentOf(guid)
  const hash = hashSegmentOf(inputHash)
  const guidDir = resolve(root, guidSegment)
  // 不用 startsWith：`/a/bc` 会误判 `/a/b` 的子路径；同时精确按路径段判 `..` 以不误拒 `..foo`。
  const rel = relative(root, guidDir)
  if (
    rel === '' ||
    rel === '..' ||
    rel.startsWith('../') ||
    rel.startsWith('..\\') ||
    isAbsolute(rel)
  ) {
    throw new ResultStoreError(
      `拒绝访问结果缓存：guid（${JSON.stringify(guid)}）解析后不在 resultsRoot 内。`,
    )
  }
  return join(guidDir, `${hash}${RESULT_FILE_SUFFIX}`)
}

/** guid 目录存在且是 symlink / 普通文件时拒绝（写盘不能顺着链接跑出根目录）。 */
async function assertSafeGuidDirectory(guidDir: string): Promise<void> {
  let info
  try {
    info = await lstat(guidDir)
  } catch (error) {
    if (isNotFound(error)) return
    throw error
  }
  if (info.isSymbolicLink()) {
    throw new ResultStoreError(
      `拒绝写入结果缓存：${guidDir} 是符号链接。结果必须写在 resultsRoot 内的真实目录里。`,
    )
  }
  if (!info.isDirectory()) {
    throw new ResultStoreError(`拒绝写入结果缓存：${guidDir} 已存在但不是目录。`)
  }
}

/** 结果文件是 symlink / 目录时拒绝写（不跟随链接覆盖根目录外的文件）。 */
async function assertSafeResultFile(filePath: string): Promise<void> {
  let info
  try {
    info = await lstat(filePath)
  } catch (error) {
    if (isNotFound(error)) return
    throw error
  }
  if (info.isSymbolicLink()) {
    throw new ResultStoreError(
      `拒绝写入结果缓存：${filePath} 是符号链接（不跟随链接写根目录之外的文件）。`,
    )
  }
  if (!info.isFile()) {
    throw new ResultStoreError(`拒绝写入结果缓存：${filePath} 已存在但不是普通文件。`)
  }
}

/** `run` 的最小形状检查：畸形数据不写盘、也不当作可恢复结果返回。 */
function isRunLike(value: unknown): value is AnalysisRun {
  if (!isRecord(value)) return false
  if (typeof value['inputHash'] !== 'string' || value['inputHash'] === '') return false
  const result = value['result']
  return isRecord(result)
}

/**
 * 同名键 union：先放旧值、再放新值（新 run 覆盖同名）。
 *
 * 用 `Object.create(null)` 避免工况名 `__proto__` / `constructor` 触发原型链
 * 行为（工况名来自用户文档，不可信）。
 */
function unionByName<T>(previous: unknown, next: Readonly<Record<string, T>>): Record<string, T> {
  const merged = Object.create(null) as Record<string, T>
  if (isRecord(previous)) {
    for (const [name, value] of Object.entries(previous)) {
      // 旧文件可能是旧版本写的；值形状不做深校验，读取方按已有结果处理。
      merged[name] = value as T
    }
  }
  for (const [name, value] of Object.entries(next)) merged[name] = value
  return merged
}

/**
 * 合并两次求解：只合四张按工况名索引的表，顶层与 provenance 取新 run。
 *
 * 见文件头的"一个 inputHash 一个文件"说明。`inputHash` 不同时**拒绝合并**，
 * 直接返回新 run：不同输入的结果混在一份文件里会让"这份结果对应哪份模型"
 * 无法判定，比丢一份旧结果危险。
 */
export function mergeRuns(previous: AnalysisRun, next: AnalysisRun): AnalysisRun {
  if (!isRunLike(previous) || !isRunLike(next)) return next
  if (previous.inputHash !== next.inputHash) return next
  const previousResult: Record<string, unknown> = isRecord(previous.result) ? previous.result : {}
  const nextCases = next.result.cases ?? {}
  const nextCombinations = next.result.combinations ?? {}
  const statuses = unionByName(previousResult['statuses'], next.result.statuses ?? {})

  // 部分工况求解的 statuses 里，**没跑**的工况会被求解器标成 `not-run`；
  // 直接按"新覆盖旧"会让保留下来的旧结果在界面上变成"未运行"。
  // 判据不是"状态名相同"，而是"这次 run 到底有没有产出它的结果"：
  // 新 run 的 cases/combinations 里没有该名字、且新状态只是 `not-run`，
  // 就保留旧的 `finished`。真正失败（could-not-start / not-finished）不保留，
  // 因为那表达的是"算过但没成"，必须让用户看到。
  const previousStatuses = isRecord(previousResult['statuses'])
    ? previousResult['statuses']
    : {}
  for (const [name, previousStatus] of Object.entries(previousStatuses)) {
    if (previousStatus !== 'finished') continue
    if (statuses[name] !== 'not-run') continue
    if (Object.hasOwn(nextCases, name) || Object.hasOwn(nextCombinations, name)) continue
    // 断言说明：previousStatus 来自我们自己写出的 v8 结果（状态表值），
    // 已判等 'finished'；与 next.result.statuses 的 CaseStatus 同域。
    statuses[name] = previousStatus as (typeof statuses)[string]
  }

  return {
    ...next,
    result: {
      ...next.result,
      cases: unionByName(previousResult['cases'], nextCases),
      combinations: unionByName(previousResult['combinations'], nextCombinations),
      statuses,
      problems: unionByName(previousResult['problems'], next.result.problems ?? {}),
    },
  }
}

/** 写格式化：header 一行 JSON + v8 序列化正文，再 gzip。 */
function encodeRunFile(run: AnalysisRun, guid: string, inputHash: string): Buffer {
  const header: RunFileHeader = {
    formatVersion: RESULT_STORE_VERSION,
    nodeMajor: currentNodeMajor(),
    savedAt: new Date().toISOString(),
    guid,
    inputHash,
  }
  const headerLine = Buffer.from(JSON.stringify(header), 'utf8')
  return Buffer.concat([MAGIC_BYTES, headerLine, Buffer.from('\n', 'utf8'), serialize(run)])
}

/**
 * 解码并校验文件。
 *
 * 校验项（任何一条不满足都按坏文件处理，调用方删除并记 warning）：
 *  - 魔数第一行必须是 `BIORS1`；
 *  - header 是合法 JSON 且 `formatVersion` / `nodeMajor` 与当前进程一致；
 *  - header 的 guid / inputHash 与请求一致（防止文件被挪到别的 hash 目录；
 *    也防止 guid 改名后把别人的结果认成自己的）；
 *  - 正文能反序列化、且 run 自身 `inputHash` 与请求一致。
 */
async function decodeRunFile(
  compressed: Buffer,
  expected: { readonly guid: string; readonly inputHash: string },
): Promise<AnalysisRun> {
  const data = await gunzipAsync(compressed)
  if (data.length <= MAGIC_BYTES.length) {
    throw new ResultStoreError('结果缓存文件太短，无法识别格式。')
  }
  if (!data.subarray(0, MAGIC_BYTES.length).equals(MAGIC_BYTES)) {
    throw new ResultStoreError(`结果缓存文件魔数不是 ${RESULT_STORE_MAGIC}。`)
  }
  const headerEnd = data.indexOf(0x0a, MAGIC_BYTES.length)
  if (headerEnd < 0) {
    throw new ResultStoreError('结果缓存文件缺少 header 行。')
  }
  const headerText = data.subarray(MAGIC_BYTES.length, headerEnd).toString('utf8')
  let rawHeader: unknown
  try {
    rawHeader = JSON.parse(headerText)
  } catch {
    throw new ResultStoreError('结果缓存文件的 header 不是合法 JSON。')
  }
  if (!isRecord(rawHeader)) throw new ResultStoreError('结果缓存文件的 header 不是对象。')
  const header = rawHeader as unknown as RunFileHeader
  if (header.formatVersion !== RESULT_STORE_VERSION) {
    throw new ResultStoreError(
      `结果缓存格式版本 ${String(header.formatVersion)} 与当前实现 ${RESULT_STORE_VERSION} 不一致。`,
    )
  }
  if (header.nodeMajor !== currentNodeMajor()) {
    throw new ResultStoreError(
      `结果缓存由 Node ${String(header.nodeMajor)} 写入，当前进程是 Node ${currentNodeMajor()}；` +
        'v8 序列化不跨大版本，请重新求解。',
    )
  }
  if (header.guid !== expected.guid || header.inputHash !== expected.inputHash) {
    throw new ResultStoreError(
      `结果缓存归属不符：header 是 guid=${JSON.stringify(header.guid)}、` +
        `hash=${JSON.stringify(header.inputHash)}，请求是 guid=${JSON.stringify(expected.guid)}、` +
        `hash=${JSON.stringify(expected.inputHash)}。`,
    )
  }
  let run: unknown
  try {
    run = deserialize(data.subarray(headerEnd + 1))
  } catch (error) {
    throw new ResultStoreError(`结果正文无法反序列化：${messageOf(error)}`)
  }
  if (!isRunLike(run)) {
    throw new ResultStoreError('结果正文不是一次完整的 AnalysisRun（缺 inputHash 或 result）。')
  }
  if (run.inputHash !== expected.inputHash) {
    throw new ResultStoreError('结果正文的 inputHash 与文件路径不一致。')
  }
  return run
}

/** 同目录临时文件 + rename：读者要么看到旧文件、要么看到完整新文件。 */
async function atomicWriteFile(filePath: string, data: Buffer): Promise<void> {
  const dir = dirname(filePath)
  const tempPath = join(
    dir,
    `.${basename(filePath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  )
  try {
    await writeFile(tempPath, data)
    await rename(tempPath, filePath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

/**
 * 读一个已存在的文件；不存在返回 null，坏文件删除后返回 null。
 *
 * 只读失败的权限 / IO 错误（不是 ENOENT、也不是内容损坏）只记 warning 并返回
 * null，**不删除文件**：读不到不等于坏，删掉可能是用户刚刚写好的结果。
 */
async function readRunFile(
  filePath: string,
  expected: { readonly guid: string; readonly inputHash: string },
  warn: ((message: string) => void) | undefined,
): Promise<AnalysisRun | null> {
  let compressed: Buffer
  try {
    compressed = await readFile(filePath)
  } catch (error) {
    if (isNotFound(error)) return null
    warn?.(`读取结果缓存失败（${filePath}）：${messageOf(error)}。`)
    return null
  }
  try {
    return await decodeRunFile(compressed, expected)
  } catch (error) {
    let removed = true
    try {
      await unlink(filePath)
    } catch (cleanupError) {
      removed = false
      warn?.(`清理损坏的结果缓存失败（${filePath}）：${messageOf(cleanupError)}。`)
    }
    warn?.(
      `结果缓存文件无效${removed ? '，已删除' : '（删除失败）'}：${filePath}；` +
        `原因：${messageOf(error)}`,
    )
    return null
  }
}

/**
 * 保存一次求解结果：读旧文件（若有）→ 合并 → 原子写回。
 *
 * 输入不合法（guid/hash）或写盘失败时抛 {@link ResultStoreError} / 原始 IO
 * 错误；调用方（演示宿主）捕获后只记 warning，**不影响求解响应**。
 */
export async function saveRunFragment(options: SaveRunFragmentOptions): Promise<SaveRunResult> {
  const { resultsRoot, guid, run } = options
  if (!isRunLike(run)) {
    throw new ResultStoreError('拒绝保存结果：run 缺少 inputHash 或 result（不是一次完整的求解结果）。')
  }
  const inputHash = run.inputHash
  const filePath = resultFilePath(resultsRoot, guid, inputHash)
  const guidDir = dirname(filePath)
  await assertSafeGuidDirectory(guidDir)
  await mkdir(guidDir, { recursive: true })
  await assertSafeResultFile(filePath)
  const previous = await readRunFile(filePath, { guid, inputHash }, options.warn)
  const merged = previous === null ? run : mergeRuns(previous, run)
  const encoded = encodeRunFile(merged, guid, inputHash)
  // 压缩放最后：v8 序列化已经是内存里的一份拷贝，压缩再复制一份是不可避免的
  // 峰值；不要在压缩之前再拼一次大 Buffer（header 很小，concat 一次即可）。
  const compressed = await gzipAsync(encoded)
  await atomicWriteFile(filePath, compressed)
  return { path: filePath, inputHash, bytes: compressed.byteLength, merged: previous !== null }
}

/**
 * 读一份结果；不存在 / 坏文件 / Node 版本不匹配时返回 null。
 *
 * guid / hash 非法是**调用方 bug**，抛 {@link ResultStoreError}；文件层面的
 * 问题（损坏、读不到、symlink）返回 null 并记 warning，绝不破坏调用路径。
 */
export async function loadRun(
  resultsRoot: string,
  guid: string,
  inputHash: string,
  options: LoadRunOptions = {},
): Promise<AnalysisRun | null> {
  const filePath = resultFilePath(resultsRoot, guid, inputHash)
  let info
  try {
    info = await lstat(filePath)
  } catch (error) {
    if (isNotFound(error)) return null
    options.warn?.(`读取结果缓存失败（${filePath}）：${messageOf(error)}。`)
    return null
  }
  if (info.isSymbolicLink()) {
    options.warn?.(`忽略结果缓存 ${filePath}：它是符号链接，不跟随读取。`)
    return null
  }
  if (!info.isFile()) {
    options.warn?.(`忽略结果缓存 ${filePath}：不是普通文件。`)
    return null
  }
  return readRunFile(filePath, { guid, inputHash }, options.warn)
}

/**
 * 删除当前 hash 的结果文件。
 *
 * @returns 真的删掉返回 true；文件本来就不在返回 false。
 */
export async function deleteRun(
  resultsRoot: string,
  guid: string,
  inputHash: string,
): Promise<boolean> {
  const filePath = resultFilePath(resultsRoot, guid, inputHash)
  try {
    await unlink(filePath)
    return true
  } catch (error) {
    if (isNotFound(error)) return false
    throw error
  }
}

function normalizeNonNegative(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback
  if (!Number.isFinite(value) || value < 0) return fallback
  return Math.floor(value)
}

/**
 * 按配额删最旧的结果文件。
 *
 * 两条规则依次执行：
 *  1. 每个 guid 目录只保留最近 `keepHashesPerGuid` 个文件（按 mtime 新→旧；
 *     mtime 相同按文件名稳定排序，测试可复现）；
 *  2. 全部 guid 合计超过 `maxTotalBytes` 时，从最旧的开始删到上限以内。
 *
 * 只统计 / 删除真实普通文件；guid 目录是 symlink 的条目直接跳过（不跟随）。
 * 删除失败只记 warning 继续——GC 失败不该让保存路径失败。
 */
export async function pruneResults(
  resultsRoot: string,
  options: PruneResultsOptions = {},
): Promise<PruneResultsReport> {
  const keepHashesPerGuid = normalizeNonNegative(
    options.keepHashesPerGuid,
    DEFAULT_KEEP_HASHES_PER_GUID,
  )
  const maxTotalBytes = normalizeNonNegative(options.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES)
  const warn = options.warn

  let guidEntries
  try {
    guidEntries = await readdir(resultsRoot, { withFileTypes: true })
  } catch (error) {
    if (isNotFound(error)) {
      return { deleted: [], freedBytes: 0, keptBytes: 0, keptHashes: 0 }
    }
    throw error
  }

  const entries: ResultFileEntry[] = []
  for (const guidEntry of guidEntries) {
    // `withFileTypes` 的 isDirectory 对 symlink 为 false：不跟随链接目录。
    if (!guidEntry.isDirectory()) continue
    const guidDir = join(resultsRoot, guidEntry.name)
    let files
    try {
      files = await readdir(guidDir, { withFileTypes: true })
    } catch (error) {
      warn?.(`扫描结果缓存目录失败（${guidDir}）：${messageOf(error)}。`)
      continue
    }
    for (const file of files) {
      if (!file.name.endsWith(RESULT_FILE_SUFFIX)) continue
      const hash = file.name.slice(0, -RESULT_FILE_SUFFIX.length)
      if (!HASH_PATTERN.test(hash)) continue
      const filePath = join(guidDir, file.name)
      let info
      try {
        info = await lstat(filePath)
      } catch (error) {
        warn?.(`读取结果缓存状态失败（${filePath}）：${messageOf(error)}。`)
        continue
      }
      // symlink / 目录都不算结果文件，也不删（不跟随、不越界）。
      if (!info.isFile()) continue
      entries.push({
        path: filePath,
        guidSegment: guidEntry.name,
        hash,
        size: info.size,
        mtimeMs: info.mtimeMs,
      })
    }
  }

  const byNewest = (left: ResultFileEntry, right: ResultFileEntry): number =>
    right.mtimeMs - left.mtimeMs || right.hash.localeCompare(left.hash)
  const byOldest = (left: ResultFileEntry, right: ResultFileEntry): number =>
    left.mtimeMs - right.mtimeMs || left.hash.localeCompare(right.hash)

  const groups = new Map<string, ResultFileEntry[]>()
  for (const entry of entries) {
    const group = groups.get(entry.guidSegment)
    if (group === undefined) groups.set(entry.guidSegment, [entry])
    else group.push(entry)
  }

  const scheduled = new Set<string>()
  for (const group of groups.values()) {
    group.sort(byNewest)
    for (const entry of group.slice(keepHashesPerGuid)) scheduled.add(entry.path)
  }

  let totalBytes = entries.reduce(
    (total, entry) => (scheduled.has(entry.path) ? total : total + entry.size),
    0,
  )
  if (totalBytes > maxTotalBytes) {
    const remaining = entries.filter((entry) => !scheduled.has(entry.path)).sort(byOldest)
    for (const entry of remaining) {
      if (totalBytes <= maxTotalBytes) break
      scheduled.add(entry.path)
      totalBytes -= entry.size
    }
  }

  const deleted: string[] = []
  const deletedPaths = new Set<string>()
  let freedBytes = 0
  for (const entry of entries) {
    if (!scheduled.has(entry.path)) continue
    try {
      await unlink(entry.path)
      deleted.push(entry.path)
      deletedPaths.add(entry.path)
      freedBytes += entry.size
    } catch (error) {
      if (isNotFound(error)) continue
      warn?.(`删除旧结果缓存失败（${entry.path}）：${messageOf(error)}。`)
    }
  }

  let keptBytes = 0
  let keptHashes = 0
  for (const entry of entries) {
    if (deletedPaths.has(entry.path)) continue
    keptBytes += entry.size
    keptHashes += 1
  }
  return { deleted, freedBytes, keptBytes, keptHashes }
}
