/**
 * IFC 查看会话服务（host 侧）。
 *
 * ## 为什么是"内存单例 + 显式会话"
 *
 * M1 的使用场景是"打开一个 IFC 文件、看、换一个"。同一时刻只保留一个模型
 * 既能省下 WASM 模型槽位与几何内存，也让 UI 不需要处理多标签切换。
 * 打开新文件时旧会话**先解析成功再替换**：解析失败不该把用户正在看的模型
 * 也弄没。
 *
 * ## 为什么把耗时/内存写进日志
 *
 * M0 实测 5000 面墙约 0.3–0.4 s 完成首次全量三角化，但那是实验室数据；
 * M1 必须在真实宿主的运行日志里留下"这次到底三角化了多久、峰值内存多少"，
 * M2 做流式/实例化/LRU 时才有基线（ADR-0058 §6）。因此：
 *  - `open()` 记录文件字节数与解析耗时；
 *  - 第一次 `geometry()`（整模型三角化）单独记录 chunk/顶点/三角形数与
 *    堆内存、RSS 的前后差值；
 *  - 所有响应都带 `elapsedMs`，页面/验收脚本不必去翻服务端日志。
 *
 * ## 错误约定
 *
 * 业务错误一律用 {@link IfcApiError}（带稳定 code 与建议状态码）；
 * 解析器抛出的 `IfcParseError` 原样透传，由 `http.ts` 映射状态码。
 * 这样路由层不需要认识"什么算坏文件"，适配器也不认识 HTTP。
 */

import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'

import { IfcParseError } from '@building-in-one/bio-ifc'
import type {
  IfcDiagnostic,
  IfcElement,
  IfcMeshChunk,
  IfcParser,
  IfcPropertySet,
  IfcSession,
  IfcSpatialNode,
  IfcSummary,
} from '@building-in-one/bio-ifc'
import { createWebIfcParser } from '@building-in-one/bio-ifc-webifc'

/** 业务错误：`status` 是 HTTP 层的建议状态码，`code` 是稳定机器码。 */
export class IfcApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(message: string, code: string, status: number) {
    super(message)
    this.name = 'IfcApiError'
    this.code = code
    this.status = status
  }
}

/** 打开来源（会话里保留，供摘要/诊断显示"这份模型是从哪来的"）。 */
export interface IfcOpenSource {
  readonly kind: 'path' | 'bytes'
  /** 文件路径（仅 `kind` 为 `path` 时存在）。 */
  readonly path?: string
  /** 显示名：路径打开取 basename；字节打开取调用方给的名字。 */
  readonly name?: string
  /** 输入字节数。 */
  readonly bytes: number
}

/** `POST /api/ifc/open` 的响应体（`http.ts` 再包一层 `ok`）。 */
export interface IfcOpenResult {
  readonly sessionId: string
  readonly summary: IfcSummary
  readonly diagnostics: readonly IfcDiagnostic[]
  readonly elapsedMs: number
  readonly source: IfcOpenSource
}

/** 摘要响应。几何惰性生成后诊断会变多，所以每次现取诊断快照。 */
export interface IfcSummaryPayload {
  readonly sessionId: string
  readonly summary: IfcSummary
  readonly diagnostics: readonly IfcDiagnostic[]
}

/** 分页响应（elements）。 */
export interface IfcElementsPage {
  readonly total: number
  readonly offset: number
  readonly limit: number
  readonly elements: readonly IfcElement[]
}

/** 几何首次三角化的统计。M2 优化前先把它当作基线。 */
export interface IfcGeometryStats {
  /** 整模型三角化耗时（毫秒）。 */
  readonly elapsedMs: number
  readonly chunkCount: number
  readonly vertexCount: number
  readonly triangleCount: number
  /** 三角化前后 `process.memoryUsage().heapUsed` 的差值（字节，可正可负）。 */
  readonly heapUsedDelta: number
  readonly rssBefore: number
  readonly rssAfter: number
}

/** 几何分页（chunk 粒度）。 */
export interface IfcGeometryPage {
  readonly offset: number
  readonly limit: number
  readonly total: number
  /** 本次请求耗时；第一次包含整模型三角化。 */
  readonly elapsedMs: number
  /** 本次请求是否触发了首次全量三角化。 */
  readonly generated: boolean
  readonly chunks: readonly IfcMeshChunk[]
  /** 首次三角化统计；尚未生成过几何时为 undefined。 */
  readonly stats?: IfcGeometryStats
  readonly diagnostics: readonly IfcDiagnostic[]
}

/** 构造选项。测试/嵌入可注入解析器、时钟与内存读取。 */
export interface IfcViewerServiceOptions {
  /** 解析器，缺省为 web-ifc Node 适配器。 */
  readonly parser?: IfcParser
  /** 日志出口，缺省 `console.log`；测试里可静默或捕获。 */
  readonly log?: (message: string) => void
  /** 时钟，缺省 `performance.now`；测试固定 elapsed。 */
  readonly now?: () => number
  /** 内存快照，缺省 `process.memoryUsage`。 */
  readonly memory?: () => { readonly heapUsed: number; readonly rss: number }
  /** 单文件字节上限，缺省 512 MiB；超过时直接 400，不去分配内存。 */
  readonly maxFileBytes?: number
}

interface MemorySnapshot {
  readonly heapUsed: number
  readonly rss: number
}

const DEFAULT_MAX_FILE_BYTES = 512 * 1024 * 1024

/**
 * 一次进程内的 IFC 查看会话。
 *
 * 所有读取方法在"没有会话"时抛 `IfcApiError('no-session', 409)`，
 * 而不是返回空数组——空数组会让界面显示"0 个构件"，与"没打开文件"混淆。
 */
export class IfcViewerService {
  readonly #parser: IfcParser
  readonly #log: (message: string) => void
  readonly #now: () => number
  readonly #memory: () => MemorySnapshot
  readonly #maxFileBytes: number

  #session: IfcSession | undefined
  #sessionId: string | undefined
  #source: IfcOpenSource | undefined
  /** 单调递增的打开序号：迟到完成的旧打开不能覆盖新会话。 */
  #openToken = 0
  #geometryGenerated = false
  #geometryStats: IfcGeometryStats | undefined

  constructor(options: IfcViewerServiceOptions = {}) {
    this.#parser = options.parser ?? createWebIfcParser()
    this.#log = options.log ?? ((message) => console.log(message))
    this.#now = options.now ?? (() => performance.now())
    this.#memory = options.memory ?? defaultMemory
    this.#maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
  }

  /** 当前会话 id；没有打开文件时为 undefined。 */
  get sessionId(): string | undefined {
    return this.#sessionId
  }

  /** 当前会话来源；没有打开文件时为 undefined。 */
  get source(): IfcOpenSource | undefined {
    return this.#source
  }

  /**
   * 按文件路径打开。
   *
   * 路径按进程 cwd 解析（宿主是本地应用，没有"项目根"概念）；
   * 文件不存在/不是文件/超过上限都给可操作的 400，而不是 500。
   */
  async openPath(path: string): Promise<IfcOpenResult> {
    const text = typeof path === 'string' ? path.trim() : ''
    if (text === '') {
      throw new IfcApiError('打开 IFC 需要非空的文件路径（body.path）。', 'ifc-open-path-invalid', 400)
    }
    const absolute = resolve(text)
    let info
    try {
      info = await stat(absolute)
    } catch (error) {
      throw new IfcApiError(
        `读不到 IFC 文件「${absolute}」：${describeError(error)}。请检查路径是否存在、是否有读取权限。`,
        'file-read-failed',
        400,
      )
    }
    if (!info.isFile()) {
      throw new IfcApiError(`「${absolute}」不是文件。`, 'file-read-failed', 400)
    }
    if (info.size > this.#maxFileBytes) {
      throw new IfcApiError(
        `IFC 文件 ${formatBytes(info.size)} 超过单文件上限 ${formatBytes(this.#maxFileBytes)}；` +
          '请先在外部工具里裁剪模型，或调大插件的 maxFileBytes 配置。',
        'file-too-large',
        400,
      )
    }
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await readFile(absolute))
    } catch (error) {
      throw new IfcApiError(
        `读取 IFC 文件「${absolute}」失败：${describeError(error)}。`,
        'file-read-failed',
        400,
      )
    }
    return this.openBytes(bytes, basename(absolute), { kind: 'path', path: absolute })
  }

  /**
   * 按内存字节打开（浏览器拖拽走 `bytesBase64`，解码后到这里）。
   *
   * `source` 让调用方区分"路径"与"内联字节"；字节打开没有路径，
   * 但可以带显示名（拖进来的文件名）。
   */
  async openBytes(
    bytes: Uint8Array,
    name?: string,
    source?: { readonly kind: 'path' | 'bytes'; readonly path?: string },
  ): Promise<IfcOpenResult> {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw new IfcApiError('IFC 输入为空：没有可解析的字节。', 'ifc-open-empty', 400)
    }
    if (bytes.byteLength > this.#maxFileBytes) {
      throw new IfcApiError(
        `IFC 输入 ${formatBytes(bytes.byteLength)} 超过单文件上限 ${formatBytes(this.#maxFileBytes)}。`,
        'file-too-large',
        400,
      )
    }

    const token = ++this.#openToken
    const started = this.#now()
    const before = this.#memory()
    let session: IfcSession
    try {
      session = await this.#parser.open(bytes)
    } catch (error) {
      // 解析失败：保留旧会话（用户可能正看着上一份模型）。
      throw toPublicError(error)
    }

    // 解析期间又来了一个打开请求 / 用户点了关闭：这份迟到的结果不能装上。
    if (token !== this.#openToken) {
      session.close()
      throw new IfcApiError(
        '这次打开已被更新的打开/关闭请求取代。',
        'open-superseded',
        409,
      )
    }

    const previous = this.#session
    const sessionId = `ifc-${randomUUID()}`
    const openSource: IfcOpenSource = {
      kind: source?.kind ?? 'bytes',
      ...(source?.path === undefined ? {} : { path: source.path }),
      ...(name === undefined || name.trim() === '' ? {} : { name: name.trim() }),
      bytes: bytes.byteLength,
    }
    this.#session = session
    this.#sessionId = sessionId
    this.#source = openSource
    this.#geometryGenerated = false
    this.#geometryStats = undefined
    previous?.close()

    const elapsedMs = roundMs(this.#now() - started)
    const after = this.#memory()
    const summary = session.summary()
    this.#log(
      `[bio-plugin-ifc] 打开 IFC：${describeSource(openSource)}，` +
        `schema=${summary.schema}，楼层=${summary.storeys.length}，构件=${summary.elementCount}，` +
        `耗时=${elapsedMs}ms，堆增量=${formatDelta(after.heapUsed - before.heapUsed)}，` +
        `RSS=${formatBytes(after.rss)}`,
    )
    return {
      sessionId,
      summary,
      diagnostics: session.diagnostics(),
      elapsedMs,
      source: openSource,
    }
  }

  /** 摘要 + 当前诊断快照。 */
  summary(): IfcSummaryPayload {
    const session = this.requireSession()
    const sessionId = this.requireSessionId()
    return { sessionId, summary: session.summary(), diagnostics: session.diagnostics() }
  }

  /** 空间树（project → site → building → storey → element）。 */
  tree(): IfcSpatialNode {
    return this.requireSession().tree()
  }

  /** 分页构件。 */
  elements(offset: number, limit: number): IfcElementsPage {
    const session = this.requireSession()
    const total = session.elements().length
    return { total, offset, limit, elements: session.elements(offset, limit) }
  }

  /** 按 expressID 或 GUID 查构件；查不到 404。 */
  element(id: string): IfcElement {
    const session = this.requireSession()
    const key = typeof id === 'string' ? id.trim() : ''
    if (key === '') {
      throw new IfcApiError('构件 id 不能为空（expressID 或 GUID）。', 'ifc-element-id-invalid', 400)
    }
    const element = session.element(key)
    if (element === undefined) {
      throw new IfcApiError(
        `找不到构件「${key}」：可以用 expressID（如 40）或 22 字符 GUID 查询。`,
        'ifc-element-not-found',
        404,
      )
    }
    return element
  }

  /** 构件属性集；查不到构件 404，构件存在但没有属性返回空数组。 */
  properties(id: string): { readonly element: IfcElement; readonly propertySets: readonly IfcPropertySet[] } {
    const session = this.requireSession()
    const element = this.element(id)
    return { element, propertySets: session.properties(element.id) }
  }

  /**
   * 分页取几何 chunk。
   *
   * 分页单位是 **chunk**（一个构件可能多 chunk，M0 契约如此）。第一次调用会
   * 触发整模型三角化——M1 明确接受这个成本，但必须记录耗时与内存。
   */
  geometryPage(offset: number, limit: number): IfcGeometryPage {
    const session = this.requireSession()
    const started = this.#now()
    const before = this.#memory()
    const firstGeneration = !this.#geometryGenerated
    let all: readonly IfcMeshChunk[]
    try {
      // 契约是惰性生成：第一次调用做整模型三角化，之后命中会话缓存。
      all = session.geometry()
    } catch (error) {
      throw toPublicError(error)
    }
    const elapsedMs = roundMs(this.#now() - started)
    const after = this.#memory()

    if (firstGeneration) {
      this.#geometryGenerated = true
      const stats = computeGeometryStats(all, elapsedMs, before, after)
      this.#geometryStats = stats
      this.#log(
        `[bio-plugin-ifc] 首次全量三角化：chunk=${stats.chunkCount}，` +
          `顶点=${stats.vertexCount}，三角形=${stats.triangleCount}，耗时=${stats.elapsedMs}ms，` +
          `堆增量=${formatDelta(stats.heapUsedDelta)}，RSS=${formatBytes(stats.rssBefore)}→${formatBytes(stats.rssAfter)}`,
      )
    }

    const total = all.length
    const chunks = all.slice(offset, offset + limit)
    return {
      offset,
      limit,
      total,
      elapsedMs,
      generated: firstGeneration,
      chunks,
      ...(this.#geometryStats === undefined ? {} : { stats: this.#geometryStats }),
      diagnostics: session.diagnostics(),
    }
  }

  /**
   * 关闭当前会话；重复调用无副作用。
   *
   * 同时让在途的打开请求失效：用户已经关掉了，迟到的解析结果不能重新装上。
   */
  close(): { readonly closed: boolean } {
    const had = this.#session !== undefined
    this.#openToken += 1
    this.#session?.close()
    this.#session = undefined
    this.#sessionId = undefined
    this.#source = undefined
    this.#geometryGenerated = false
    this.#geometryStats = undefined
    if (had) this.#log('[bio-plugin-ifc] 关闭 IFC 会话。')
    return { closed: had }
  }

  /** 插件卸载时释放 WASM 模型；与 `close()` 同义。 */
  dispose(): void {
    this.close()
  }

  private requireSession(): IfcSession {
    if (this.#session === undefined) {
      throw new IfcApiError(
        '当前没有打开的 IFC 文件；请先 POST /api/ifc/open（body.path 或 body.bytesBase64）。',
        'no-session',
        409,
      )
    }
    return this.#session
  }

  private requireSessionId(): string {
    if (this.#sessionId === undefined) {
      throw new IfcApiError('当前没有打开的 IFC 文件。', 'no-session', 409)
    }
    return this.#sessionId
  }
}

/** 默认内存读数（`process` 只在 Node 宿主里有，本包本就是 host 插件）。 */
function defaultMemory(): MemorySnapshot {
  const usage = process.memoryUsage()
  return { heapUsed: usage.heapUsed, rss: usage.rss }
}

/** 解析器错误原样透传；非解析错误包成 500 可诊断错误。 */
function toPublicError(error: unknown): unknown {
  if (error instanceof IfcParseError || error instanceof IfcApiError) return error
  return new IfcApiError(
    `IFC 解析/读取失败：${describeError(error)}`,
    'ifc-internal',
    500,
  )
}

function computeGeometryStats(
  chunks: readonly IfcMeshChunk[],
  elapsedMs: number,
  before: MemorySnapshot,
  after: MemorySnapshot,
): IfcGeometryStats {
  let vertexCount = 0
  let triangleCount = 0
  for (const chunk of chunks) {
    vertexCount += chunk.positions.length / 3
    triangleCount += chunk.indices.length / 3
  }
  return {
    elapsedMs,
    chunkCount: chunks.length,
    vertexCount,
    triangleCount,
    heapUsedDelta: after.heapUsed - before.heapUsed,
    rssBefore: before.rss,
    rssAfter: after.rss,
  }
}

function describeSource(source: IfcOpenSource | undefined): string {
  if (source === undefined) return '未知来源'
  const label = source.name ?? source.path ?? '内联字节'
  return `${source.kind === 'path' ? 'path' : 'bytes'}=${label}（${formatBytes(source.bytes)}）`
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function roundMs(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0
  return Math.round(value * 100) / 100
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0 B'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

function formatDelta(value: number): string {
  const sign = value >= 0 ? '+' : '-'
  return `${sign}${formatBytes(Math.abs(value))}`
}
