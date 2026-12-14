/**
 * IFC 磁盘几何缓存（M3-P）。
 *
 * ## 为什么需要它
 *
 * 148.5 MiB 的 IFC2X3 模型，web-ifc 单线程解析 ~5.8 s、全模型三角化 24–33 s。
 * M2 已经做到"不阻塞 HTTP + 增量出图"，但**每次打开都要重新跑一遍 WASM**。
 * 这份缓存把一次完整解析的结果（摘要/树/构件/属性/全部几何）落到磁盘，二次打开
 * 只做 `sha256(bytes)` + 读 manifest，完全不启动 web-ifc。
 *
 * ## 为什么放在 bio-ifc-webifc 而不是 bio-plugin-ifc
 *
 * 缓存格式是**解析器产物**的序列化：字段跟着 `IfcSession` 契约走，解析器换
 * 实现（例如将来 ifcopenshell sidecar）时缓存格式要一起换。放在适配器包里，
 * `bio-plugin-ifc` 只负责"要不要用缓存 / 目录在哪"，不拥有格式。
 * `bio-ifc` 仍是纯契约，不碰 fs。
 *
 * ## key 与失效
 *
 * - key = `sha256(文件字节)` + 文件大小；文件名是 `<sha256>.json` / `.bin`。
 *   内容寻址天然做到"MTime 变了但内容没变仍命中、内容变一个字节就未命中"。
 * - `formatVersion` 写进 manifest。解析器/几何逻辑变更时**手动 +1**，旧缓存
 *   在下次打开时被删除并回退冷路径（删除是 best-effort，删不掉也不影响打开）。
 * - manifest 损坏 / 版本不符 / `.bin` 截断 → 删除条目、返回 undefined，调用方
 *   走冷路径，不抛未捕获异常。
 *
 * ## 为什么 .bin 按 chunk 连续布局、按页随机读
 *
 * 32031 个 chunk、81 MiB 顶点/索引数据。若命中时先整份读进内存再切成 32031 个
 * `IfcMeshChunk`，等于常驻两份（原 buffer + 每个 chunk 的 TypedArray 视图），
 * 而这正是要求里禁止的。这里选择：
 *
 * ```text
 * 每个 chunk 的数据在 .bin 里连续：positions(f32) [normals(f32)] indices(u32)
 * ```
 *
 * 于是"第 offset..offset+limit 页"在文件里也是**一段连续区间**，一次
 * `readSync` 就能取回整页（默认 512 chunk/页），再为每个 chunk 建零拷贝视图。
 * 不用 mmap（Node 没有稳定 API，还要处理 32 位文件偏移）；`readSync` 在
 * Worker 线程里执行，不会挡 HTTP/主线程，且页大小上限 512，单次读 ~1–2 MiB。
 *
 * 每个 chunk 的区间表同时写进 JSON manifest（供构造会话/校验）和 `.bin` 头
 * （自带 elementId + 区间，便于离线排查/将来别的消费者直接解析）。
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  createReadStream,
  openSync,
  readSync,
  rmSync,
  statSync,
} from 'node:fs'
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { IfcParseError } from '@building-in-one/bio-ifc'
import type {
  IfcDiagnostic,
  IfcElement,
  IfcGeometryStatus,
  IfcMeshChunk,
  IfcPropertySet,
  IfcSession,
  IfcSpatialNode,
  IfcSummary,
} from '@building-in-one/bio-ifc'

/**
 * 缓存格式版本。
 *
 * **解析器或几何逻辑改了必须 +1**：缓存里存的是已经烘焙好矩阵的顶点、已经
 * 归一化的单位、以及当时的诊断，这些都不会自动跟着代码变。版本不符时
 * `openIfcCache()` 删条目走冷路径，避免"代码升级后还在读旧几何"。
 */
export const IFC_CACHE_FORMAT_VERSION = 1

/** `.bin` 魔数；客户端/工具可以据此拒绝错文件。 */
export const IFC_CACHE_BIN_MAGIC = 'BIFCBIN1'

/** `.bin` 头：魔数(8) + 4 个 u32（版本/chunk 数/表项字节/数据起点）+ 总字节 + 保留。 */
export const IFC_CACHE_BIN_HEADER_BYTES = 32

/**
 * `.bin` 区间表每项字节数：
 * elementId / positionsOffset / positionCount / normalsOffset / normalCount /
 * indicesOffset / indexCount，共 7 个 u32。
 */
export const IFC_CACHE_BIN_ENTRY_BYTES = 28

/** 没有法线时 `normalsOffset` 的哨兵值。 */
const NO_NORMALS_OFFSET = 0xffff_ffff

/** 文件身份：内容哈希 + 字节数（两者共同构成缓存 key）。 */
export interface IfcCacheKey {
  readonly sha256: string
  readonly size: number
}

/** manifest 里一个 chunk 的元数据（同时是 `.bin` 区间表的可读镜像）。 */
export interface IfcCacheChunkMeta {
  readonly elementId: string
  /** 构件所属楼层（expressID 字符串）；构件不在任何空间容器下时省略。 */
  readonly storeyId?: string
  /** positions 在 `.bin` 内的绝对字节偏移；f32 ×3 一个顶点。 */
  readonly positionsOffset: number
  /** positions 的 float 个数（= 顶点数 × 3）。 */
  readonly positionCount: number
  /** normals 的字节偏移；没有法线时省略。 */
  readonly normalsOffset?: number
  /** normals 的 float 个数；没有法线时为 0。 */
  readonly normalCount: number
  /** indices 的字节偏移；u32 一个索引。 */
  readonly indicesOffset: number
  readonly indexCount: number
  readonly color?: readonly [number, number, number]
}

/** `<hash>.json` 的完整内容。JSON 里的字段名即磁盘契约，改动必须 +formatVersion。 */
export interface IfcCacheManifest {
  readonly formatVersion: number
  readonly key: IfcCacheKey
  readonly createdAt: string
  readonly summary: IfcSummary
  readonly tree: IfcSpatialNode
  readonly elements: readonly IfcElement[]
  /** 只存"有属性集"的构件：148 MiB 模型里大部分构件没有 pset，存空数组会白白膨胀。 */
  readonly properties: Readonly<Record<string, readonly IfcPropertySet[]>>
  readonly diagnostics: readonly IfcDiagnostic[]
  readonly geometry: {
    /** `.bin` 文件名（不含目录），目前恒为 `<hash>.bin`。 */
    readonly bin: string
    readonly binBytes: number
    readonly chunkCount: number
    readonly vertexCount: number
    readonly triangleCount: number
    readonly chunks: readonly IfcCacheChunkMeta[]
  }
}

export interface IfcCachePaths {
  readonly manifestPath: string
  readonly binPath: string
}

/** 默认缓存目录：`${BIO_DATA_DIR:-<tmp>}/ifc-cache`，绝不落进仓库。 */
export function defaultIfcCacheDir(): string {
  const configured = process.env['BIO_DATA_DIR']?.trim()
  const base = configured === undefined || configured === '' ? tmpdir() : configured
  return join(base, 'ifc-cache')
}

/** 缓存条目路径。文件名只用 sha256：大小与哈希已互相校验，没必要再拼进文件名。 */
export function ifcCachePaths(dir: string, key: Pick<IfcCacheKey, 'sha256'>): IfcCachePaths {
  return {
    manifestPath: join(dir, `${key.sha256}.json`),
    binPath: join(dir, `${key.sha256}.bin`),
  }
}

/** 内存字节的 key（拖拽打开没有文件路径）。 */
export function hashBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * 流式计算文件 key。
 *
 * 为什么不用 `readFile`：命中缓存时唯一必须做的事就是算哈希，149 MiB 读进
 * JS 堆再丢弃会让"二次打开"多一次 149 MiB 分配。流式更新 hash 只用 64 KiB
 * 的读缓冲，命中后 RSS 也干净。
 */
export async function hashFile(path: string): Promise<IfcCacheKey> {
  const digest = createHash('sha256')
  let size = 0
  // 4 MiB 读缓冲：149 MiB 文件 ~37 次 read/hash update，比默认 64 KiB 少两个数量级
  // 的 JS 循环开销；这里不缓存整文件，命中后 RSS 不因哈希多一块。
  for await (const chunk of createReadStream(path, { highWaterMark: 4 * 1024 * 1024 })) {
    const buffer = chunk as Buffer
    size += buffer.byteLength
    digest.update(buffer)
  }
  return { sha256: digest.digest('hex'), size }
}

// ── 读取 ────────────────────────────────────────────────────────────

export interface OpenIfcCacheOptions {
  readonly dir: string
  readonly key: IfcCacheKey
  /** 只用于告警（缓存损坏/回退），不参与控制流。 */
  readonly log?: (message: string) => void
}

export interface OpenedIfcCache {
  readonly session: IfcSession
  readonly manifest: IfcCacheManifest
  readonly binBytes: number
}

/**
 * 尝试从磁盘打开缓存。
 *
 * 返回 `undefined` 表示"没命中/已失效"，调用方必须走冷路径。任何异常都在
 * 这里被吞掉并转成 undefined——缓存是纯优化，不能成为打开 IFC 的新失败点。
 */
export async function openIfcCache(
  options: OpenIfcCacheOptions,
): Promise<OpenedIfcCache | undefined> {
  const log = options.log ?? (() => {})
  const paths = ifcCachePaths(options.dir, options.key)
  let text: string
  try {
    text = await readFile(paths.manifestPath, 'utf8')
  } catch (error) {
    if (isNotFound(error)) return undefined
    invalidate(options.dir, options.key.sha256, log, `manifest 读不到：${describeError(error)}`)
    return undefined
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    invalidate(options.dir, options.key.sha256, log, `manifest 不是合法 JSON：${describeError(error)}`)
    return undefined
  }

  const reason = validateManifest(parsed, options.key)
  if (reason !== undefined) {
    invalidate(options.dir, options.key.sha256, log, reason)
    return undefined
  }
  const manifest = parsed as IfcCacheManifest

  let binBytes: number
  try {
    binBytes = statSync(paths.binPath).size
  } catch (error) {
    invalidate(options.dir, options.key.sha256, log, `.bin 读不到：${describeError(error)}`)
    return undefined
  }
  if (binBytes !== manifest.geometry.binBytes) {
    invalidate(
      options.dir,
      options.key.sha256,
      log,
      `.bin 大小不符（manifest=${manifest.geometry.binBytes}，实际=${binBytes}），疑似截断`,
    )
    return undefined
  }
  const headerReason = validateBinHeader(paths.binPath, manifest)
  if (headerReason !== undefined) {
    invalidate(options.dir, options.key.sha256, log, headerReason)
    return undefined
  }

  try {
    return { session: new CachedIfcSession(manifest, paths.binPath), manifest, binBytes }
  } catch (error) {
    invalidate(options.dir, options.key.sha256, log, `构造缓存会话失败：${describeError(error)}`)
    return undefined
  }
}

/** manifest 结构校验；返回 undefined 表示合法，否则是删除原因。 */
function validateManifest(value: unknown, key: IfcCacheKey): string | undefined {
  if (!isRecord(value)) return 'manifest 不是对象'
  if (value['formatVersion'] !== IFC_CACHE_FORMAT_VERSION) {
    return `缓存版本 ${String(value['formatVersion'])} 与当前 ${IFC_CACHE_FORMAT_VERSION} 不符`
  }
  const storedKey = value['key']
  if (!isRecord(storedKey)) return 'manifest.key 缺失'
  if (storedKey['sha256'] !== key.sha256) return 'manifest.key.sha256 与文件名不符'
  if (storedKey['size'] !== key.size) return 'manifest.key.size 与文件大小不符'

  if (!isRecord(value['summary'])) return 'manifest.summary 缺失'
  if (!isRecord(value['tree'])) return 'manifest.tree 缺失'
  if (!Array.isArray(value['elements'])) return 'manifest.elements 缺失'
  if (!isRecord(value['properties'])) return 'manifest.properties 缺失'
  if (!Array.isArray(value['diagnostics'])) return 'manifest.diagnostics 缺失'
  const geometry = value['geometry']
  if (!isRecord(geometry)) return 'manifest.geometry 缺失'
  if (typeof geometry['bin'] !== 'string') return 'geometry.bin 缺失'
  if (!isNonNegativeInt(geometry['binBytes'])) return 'geometry.binBytes 非法'
  if (!isNonNegativeInt(geometry['chunkCount'])) return 'geometry.chunkCount 非法'
  if (!Array.isArray(geometry['chunks'])) return 'geometry.chunks 缺失'
  const chunks = geometry['chunks'] as unknown[]
  if (chunks.length !== geometry['chunkCount']) return 'geometry.chunkCount 与 chunks 数量不符'

  const binBytes = geometry['binBytes']
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index]
    if (!isRecord(chunk)) return `geometry.chunks[${index}] 不是对象`
    if (typeof chunk['elementId'] !== 'string') return `geometry.chunks[${index}].elementId 非法`
    if (!isNonNegativeInt(chunk['positionsOffset'])) return `geometry.chunks[${index}].positionsOffset 非法`
    if (!isNonNegativeInt(chunk['positionCount'])) return `geometry.chunks[${index}].positionCount 非法`
    if (chunk['positionCount'] % 3 !== 0) return `geometry.chunks[${index}].positionCount 不是 3 的倍数`
    if (!isNonNegativeInt(chunk['normalCount'])) return `geometry.chunks[${index}].normalCount 非法`
    if (!isNonNegativeInt(chunk['indicesOffset'])) return `geometry.chunks[${index}].indicesOffset 非法`
    if (!isNonNegativeInt(chunk['indexCount'])) return `geometry.chunks[${index}].indexCount 非法`
    if (chunk['indexCount'] % 3 !== 0) return `geometry.chunks[${index}].indexCount 不是 3 的倍数`
    const normalsOffset = chunk['normalsOffset']
    if (normalsOffset !== undefined && !isNonNegativeInt(normalsOffset)) {
      return `geometry.chunks[${index}].normalsOffset 非法`
    }
    const positionsOffset = chunk['positionsOffset']
    const positionEnd = positionsOffset + chunk['positionCount'] * 4
    const normalsEnd =
      normalsOffset === undefined ? positionsOffset : normalsOffset + chunk['normalCount'] * 4
    const indicesEnd = chunk['indicesOffset'] + chunk['indexCount'] * 4
    if (positionsOffset % 4 !== 0 || chunk['indicesOffset'] % 4 !== 0) {
      return `geometry.chunks[${index}] 偏移未按 4 字节对齐`
    }
    if (normalsOffset !== undefined && normalsOffset !== positionEnd) {
      return `geometry.chunks[${index}].normalsOffset 不与 positions 相邻`
    }
    if (chunk['indicesOffset'] !== normalsEnd) {
      return `geometry.chunks[${index}].indicesOffset 不与前一段相邻`
    }
    if (Math.max(positionEnd, indicesEnd) > binBytes) {
      return `geometry.chunks[${index}] 越出 .bin 边界`
    }
  }
  return undefined
}

/** 校验 `.bin` 头：只读 32 字节，不把整个文件拉进内存。 */
function validateBinHeader(path: string, manifest: IfcCacheManifest): string | undefined {
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    const header = new Uint8Array(IFC_CACHE_BIN_HEADER_BYTES)
    const read = readSync(fd, header, 0, header.byteLength, 0)
    if (read !== header.byteLength) return '.bin 头不完整'
    const magic = Buffer.from(header.buffer, header.byteOffset, 8).toString('latin1')
    if (magic !== IFC_CACHE_BIN_MAGIC) return `.bin 魔数不符：${JSON.stringify(magic)}`
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
    if (view.getUint32(8, true) !== IFC_CACHE_FORMAT_VERSION) return '.bin 版本不符'
    if (view.getUint32(12, true) !== manifest.geometry.chunkCount) return '.bin chunk 数与 manifest 不符'
    if (view.getUint32(16, true) !== IFC_CACHE_BIN_ENTRY_BYTES) return '.bin 区间表项大小不符'
    const expectedDataOffset =
      IFC_CACHE_BIN_HEADER_BYTES + manifest.geometry.chunkCount * IFC_CACHE_BIN_ENTRY_BYTES
    if (view.getUint32(20, true) !== expectedDataOffset) return '.bin 数据起点不符'
    if (view.getUint32(24, true) !== manifest.geometry.binBytes) return '.bin 总字节与 manifest 不符'
    return undefined
  } catch (error) {
    return `.bin 头读取失败：${describeError(error)}`
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // 关闭失败没有补救手段，错误原因更重要。
      }
    }
  }
}

/** best-effort 删除坏条目；失败只告警，不能让"删不掉"变成打开失败。 */
function invalidate(
  dir: string,
  sha256: string,
  log: (message: string) => void,
  reason: string,
): void {
  const paths = ifcCachePaths(dir, { sha256 })
  let removed = false
  for (const path of [paths.manifestPath, paths.binPath]) {
    try {
      rmSync(path, { force: true })
      removed = true
    } catch (error) {
      log(`[ifc-cache] 删除损坏缓存失败（${path}）：${describeError(error)}`)
    }
  }
  log(`[ifc-cache] 缓存条目失效并${removed ? '删除' : '尝试删除'}：${reason}`)
}

/**
 * 从磁盘缓存供数的只读会话。
 *
 * 语义与 web-ifc 会话完全一致（同一个 `IfcSession` 契约），但：
 *  - `geometryStatus()` 直接 ready/complete（数据就在磁盘上）；
 *  - `properties()` 直接读 manifest，没有"后台索引"概念；
 *  - `geometry(offset, limit)` 每页读一次磁盘，**不**把 `.bin` 整体载入内存。
 */
export class CachedIfcSession implements IfcSession {
  readonly #manifest: IfcCacheManifest
  readonly #binPath: string
  readonly #elementByExpress: ReadonlyMap<string, IfcElement>
  readonly #elementByGuid: ReadonlyMap<string, IfcElement>
  #fd: number | undefined
  #closed = false
  #streamStarted = false

  constructor(manifest: IfcCacheManifest, binPath: string) {
    this.#manifest = manifest
    this.#binPath = binPath
    const byExpress = new Map<string, IfcElement>()
    const byGuid = new Map<string, IfcElement>()
    for (const element of manifest.elements) {
      byExpress.set(element.id, element)
      if (element.guid !== undefined) byGuid.set(element.guid, element)
    }
    this.#elementByExpress = byExpress
    this.#elementByGuid = byGuid
  }

  summary(): IfcSummary {
    this.#assertOpen()
    return this.#manifest.summary
  }

  tree(): IfcSpatialNode {
    this.#assertOpen()
    return this.#manifest.tree
  }

  elements(offset?: number, limit?: number): readonly IfcElement[] {
    this.#assertOpen()
    return paginate(this.#manifest.elements, offset, limit)
  }

  element(id: string): IfcElement | undefined {
    this.#assertOpen()
    const key = id.trim()
    if (key === '') return undefined
    return this.#elementByExpress.get(key) ?? this.#elementByGuid.get(key)
  }

  properties(id: string): readonly IfcPropertySet[] {
    this.#assertOpen()
    const element = this.element(id)
    if (element === undefined) return []
    return this.#manifest.properties[element.id] ?? []
  }

  geometry(offset?: number, limit?: number): readonly IfcMeshChunk[] {
    this.#assertOpen()
    const chunks = this.#manifest.geometry.chunks
    const { start, end } = pageRange(chunks.length, offset, limit)
    return this.#readChunks(start, end)
  }

  /**
   * 按楼层过滤分页：只在 manifest 里查 `storeyId` 元数据，再只读命中楼层的
   * `.bin` 区间。这样按楼层惰性拉取不会因为过滤扫描把整份缓存读进内存。
   */
  geometryByStorey(
    storey: string,
    offset?: number,
    limit?: number,
  ): { readonly chunks: readonly IfcMeshChunk[]; readonly cached: number } {
    this.#assertOpen()
    const chunks = this.#manifest.geometry.chunks
    const matched: number[] = []
    for (let index = 0; index < chunks.length; index += 1) {
      if ((chunks[index]?.storeyId ?? '') === storey) matched.push(index)
    }
    const { start, end } = pageRange(matched.length, offset, limit)
    return {
      chunks: this.#readChunkIndexes(matched.slice(start, end)),
      cached: matched.length,
    }
  }

  async *streamGeometry(): AsyncIterable<IfcMeshChunk> {
    this.#assertOpen()
    if (this.#streamStarted) {
      throw new IfcParseError(
        '这个会话的几何流已经启动过；流只能由一个消费者启动一次，后续请用 geometry() 读缓存、geometryStatus() 看进度。',
        'geometry-already-streaming',
      )
    }
    this.#streamStarted = true
    const count = this.#manifest.geometry.chunks.length
    // 页大小与宿主 HTTP 的 geometry 分页上限一致，避免一次读太多。
    for (let offset = 0; offset < count; offset += 512) {
      for (const chunk of this.geometry(offset, 512)) yield chunk
    }
  }

  geometryStatus(): IfcGeometryStatus {
    this.#assertOpen()
    const geometry = this.#manifest.geometry
    return {
      ready: geometry.chunkCount > 0,
      cached: geometry.chunkCount,
      complete: true,
      stats: {
        chunkCount: geometry.chunkCount,
        vertexCount: geometry.vertexCount,
        triangleCount: geometry.triangleCount,
        // 缓存命中的"三角化耗时"是 0：这次打开没有跑 web-ifc。
        elapsedMs: 0,
        complete: true,
      },
    }
  }

  primeProperties(): void {
    this.#assertOpen()
    // 属性已经随 manifest 落盘，没有索引要建；保留空实现满足契约/调用方无感。
  }

  diagnostics(): readonly IfcDiagnostic[] {
    this.#assertOpen()
    return this.#manifest.diagnostics
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    if (this.#fd !== undefined) {
      try {
        closeSync(this.#fd)
      } catch {
        // 关闭失败无补救手段；关闭语义"尽力而为"。
      }
      this.#fd = undefined
    }
  }

  /** 按 chunk 序号读一页；已按 4 字节对齐，返回的 TypedArray 是零拷贝视图。 */
  #readChunks(start: number, end: number): readonly IfcMeshChunk[] {
    if (end <= start) return []
    const chunks = this.#manifest.geometry.chunks
    const first = chunks[start]
    const last = chunks[end - 1]
    if (first === undefined || last === undefined) return []
    const rangeStart = first.positionsOffset
    const rangeEnd = last.indicesOffset + last.indexCount * 4
    const length = rangeEnd - rangeStart
    if (length <= 0) return []

    // 用独立 ArrayBuffer（byteOffset 恒为 0）而不是 Buffer：Buffer 可能来自
    // Node 的共享 pool，byteOffset 不保证 4 对齐，建 Float32Array 视图会抛错。
    const array = new ArrayBuffer(length)
    const bytes = new Uint8Array(array)
    const fd = this.#file()
    const read = readSync(fd, bytes, 0, length, rangeStart)
    if (read !== length) {
      throw new IfcParseError(
        `IFC 几何缓存读取不完整（期望 ${length} 字节，实际 ${read}），缓存可能被截断。`,
        'cache-read-failed',
      )
    }

    const built: IfcMeshChunk[] = []
    for (let index = start; index < end; index += 1) {
      const meta = chunks[index]
      if (meta === undefined) continue
      const positions = new Float32Array(
        array,
        meta.positionsOffset - rangeStart,
        meta.positionCount,
      )
      const chunk: IfcMeshChunk = {
        elementId: meta.elementId,
        positions,
        indices: new Uint32Array(array, meta.indicesOffset - rangeStart, meta.indexCount),
      }
      if (meta.normalsOffset !== undefined) {
        chunk.normals = new Float32Array(
          array,
          meta.normalsOffset - rangeStart,
          meta.normalCount,
        )
      }
      if (meta.color !== undefined) chunk.color = meta.color
      built.push(chunk)
    }
    return built
  }

  /**
   * 按一组全局 chunk 序号读数据，把连续序号合并成一次 `readSync`。
   * `#readChunks` 只能读连续区间，因此先分组再按组合并结果；不会把命中
   * 楼层之间的其它楼层 chunk 读进内存。
   */
  #readChunkIndexes(indexes: readonly number[]): readonly IfcMeshChunk[] {
    const result: IfcMeshChunk[] = []
    let cursor = 0
    while (cursor < indexes.length) {
      const start = indexes[cursor] ?? 0
      let end = start + 1
      while (cursor + 1 < indexes.length && indexes[cursor + 1] === end) {
        end += 1
        cursor += 1
      }
      result.push(...this.#readChunks(start, end))
      cursor += 1
    }
    return result
  }

  #file(): number {
    if (this.#fd !== undefined) return this.#fd
    try {
      this.#fd = openSync(this.#binPath, 'r')
      return this.#fd
    } catch (error) {
      throw new IfcParseError(
        `读不到 IFC 几何缓存文件「${this.#binPath}」：${describeError(error)}`,
        'cache-read-failed',
      )
    }
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new IfcParseError('IFC 会话已关闭，不能再读取数据。', 'session-closed')
    }
  }
}

// ── 写入 ────────────────────────────────────────────────────────────

export interface WriteIfcCacheOptions {
  readonly dir: string
  readonly key: IfcCacheKey
  /** 已完成流式三角化的会话（`geometryStatus().complete === true`）。 */
  readonly session: IfcSession
  readonly log?: (message: string) => void
}

export interface IfcCacheWriteResult {
  readonly written: boolean
  readonly manifestPath?: string
  readonly binPath?: string
  readonly jsonBytes?: number
  readonly binBytes?: number
  readonly chunkCount?: number
  /** 阶段耗时（毫秒），用于日志/性能回归。 */
  readonly buildMs?: number
  readonly binMs?: number
  readonly jsonMs?: number
  /** 没写的原因（`in-flight` / `stream-incomplete` / 具体 I/O 错误）。 */
  readonly reason?: string
}

/**
 * 进程内"同一份缓存只允许一个写者"。
 *
 * 并发打开同一个文件时（两个 Worker/两个请求），后到的写者直接跳过，而不是
 * 两份 81 MiB 同时写。跨进程没有共享内存，用"临时文件 + rename"兜底：两个
 * 进程都写完整文件，最后 rename 的赢，读者永远看不到半成品。
 */
const inFlightWrites = new Map<string, Promise<IfcCacheWriteResult>>()

/**
 * 把一个已完成三角化的会话写成磁盘缓存。
 *
 * 设计约定：**永不抛异常**。缓存是纯优化，写失败只告警；打开流程不 await 它。
 * 写顺序是 `.bin` 先、`.json` 后：manifest 是条目入口，崩溃时宁可留下孤儿
 * `.bin`，也不能让读者看到一个指向不存在 `.bin` 的 manifest。
 */
export function writeIfcCache(options: WriteIfcCacheOptions): Promise<IfcCacheWriteResult> {
  const id = `${options.dir}\u0000${options.key.sha256}`
  if (inFlightWrites.has(id)) {
    return Promise.resolve({ written: false, reason: 'in-flight' })
  }
  const task = (async (): Promise<IfcCacheWriteResult> => {
    try {
      return await writeCacheEntry(options)
    } finally {
      inFlightWrites.delete(id)
    }
  })()
  inFlightWrites.set(id, task)
  return task
}

async function writeCacheEntry(options: WriteIfcCacheOptions): Promise<IfcCacheWriteResult> {
  const log = options.log ?? (() => {})
  const paths = ifcCachePaths(options.dir, options.key)
  const tempBin = join(
    options.dir,
    `.${options.key.sha256}.bin.${process.pid}.${randomUUID()}.tmp`,
  )
  const tempJson = join(
    options.dir,
    `.${options.key.sha256}.json.${process.pid}.${randomUUID()}.tmp`,
  )
  let binBytes: number | undefined
  try {
    await mkdir(options.dir, { recursive: true })
    const buildStarted = Date.now()
    const prepared = await buildManifest(options.session, options.key)
    const buildMs = Date.now() - buildStarted
    const binStarted = Date.now()
    binBytes = await writeBin(tempBin, prepared, options.session)
    const binMs = Date.now() - binStarted
    const jsonStarted = Date.now()
    // V8 的 JSON.stringify 是同步的，但这个 manifest 约 60 MB、实测 <1 s，
    // 远低于 Worker 请求超时（10 s），所以不为了它引入流式 JSON 的复杂度。
    const jsonText = JSON.stringify(prepared.manifest)
    const jsonBytes = Buffer.byteLength(jsonText, 'utf8')
    await writeFile(tempJson, jsonText, 'utf8')
    const jsonMs = Date.now() - jsonStarted
    // 先换 .bin 再换 .json：任何时刻读者要么看到旧条目、要么看到完整新条目。
    await rename(tempBin, paths.binPath)
    await rename(tempJson, paths.manifestPath)
    return {
      written: true,
      manifestPath: paths.manifestPath,
      binPath: paths.binPath,
      jsonBytes,
      binBytes,
      chunkCount: prepared.manifest.geometry.chunkCount,
      buildMs,
      binMs,
      jsonMs,
    }
  } catch (error) {
    await rm(tempBin, { force: true }).catch(() => {})
    await rm(tempJson, { force: true }).catch(() => {})
    const reason = describeError(error)
    log(`[ifc-cache] 写缓存失败（不影响本次打开）：${reason}`)
    return { written: false, reason }
  }
}

interface PreparedManifest {
  readonly manifest: IfcCacheManifest
  readonly dataOffset: number
}

/**
 * 从会话生成 manifest。
 *
 * 这里会把每个构件的属性集都展开一遍：缓存命中时 `properties()` 要能**同步
 * 直接返回**，不能再有"后台建索引"这一步。代价是写入时多一次全量属性遍历，
 * 但这是一次性的（之后每次打开都省掉解析）。
 */
async function buildManifest(session: IfcSession, key: IfcCacheKey): Promise<PreparedManifest> {
  const status = session.geometryStatus()
  if (!status.complete) {
    throw new Error('几何流尚未完成，拒绝写入不完整的缓存')
  }

  const summary = session.summary()
  const tree = session.tree()
  const elements = session.elements()
  session.primeProperties()
  const properties: Record<string, readonly IfcPropertySet[]> = {}
  const storeyByElement = new Map<string, string>()
  // 属性展开是这份缓存最贵的一段（148 MiB 模型约 110 万个 IfcProperty）。
  // 每 128 个构件让出一次事件循环，几何页/status/properties 请求在写缓存期间
  // 仍能正常返回，不会因为一次 20 s 的同步遍历而 504。
  let sinceYield = 0
  for (const element of elements) {
    if (element.storeyId !== undefined) storeyByElement.set(element.id, element.storeyId)
    const sets = session.properties(element.id)
    if (sets.length > 0) properties[element.id] = sets
    sinceYield += 1
    if (sinceYield >= 128) {
      sinceYield = 0
      await yieldToEventLoop()
    }
  }

  const chunkCount = status.cached
  const dataOffset = IFC_CACHE_BIN_HEADER_BYTES + chunkCount * IFC_CACHE_BIN_ENTRY_BYTES
  let cursor = dataOffset
  let vertexCount = 0
  let triangleCount = 0
  const chunks: IfcCacheChunkMeta[] = []

  for (let offset = 0; offset < chunkCount; offset += 512) {
    const page = session.geometry(offset, Math.min(512, chunkCount - offset))
    for (const chunk of page) {
      const positionsOffset = cursor
      cursor += chunk.positions.byteLength
      const normalCount = chunk.normals === undefined ? 0 : chunk.normals.length
      let normalsOffset: number | undefined
      if (chunk.normals !== undefined) {
        normalsOffset = cursor
        cursor += chunk.normals.byteLength
      }
      const indicesOffset = cursor
      cursor += chunk.indices.byteLength

      const storeyId = storeyByElement.get(chunk.elementId)
      const meta: IfcCacheChunkMeta = {
        elementId: chunk.elementId,
        ...(storeyId === undefined ? {} : { storeyId }),
        positionsOffset,
        positionCount: chunk.positions.length,
        ...(normalsOffset === undefined ? {} : { normalsOffset }),
        normalCount,
        indicesOffset,
        indexCount: chunk.indices.length,
        ...(chunk.color === undefined ? {} : { color: chunk.color }),
      }
      chunks.push(meta)
      vertexCount += chunk.positions.length / 3
      triangleCount += chunk.indices.length / 3
    }
    // 每页让出：32031 个 chunk 的元数据循环也不该占满一个 tick。
    await yieldToEventLoop()
  }
  if (chunks.length !== chunkCount) {
    throw new Error(`几何缓存条数在写入过程中变化（期望 ${chunkCount}，实际 ${chunks.length}）`)
  }

  const manifest: IfcCacheManifest = {
    formatVersion: IFC_CACHE_FORMAT_VERSION,
    key,
    createdAt: new Date().toISOString(),
    summary,
    tree,
    elements,
    properties,
    diagnostics: session.diagnostics(),
    geometry: {
      bin: `${key.sha256}.bin`,
      binBytes: cursor,
      chunkCount,
      vertexCount,
      triangleCount,
      chunks,
    },
  }
  return { manifest, dataOffset }
}

/** 写 `.bin`：头 + 区间表 + 每 chunk 连续数据。返回写入的总字节数。 */
async function writeBin(
  tempPath: string,
  prepared: PreparedManifest,
  session: IfcSession,
): Promise<number> {
  const { manifest, dataOffset } = prepared
  const geometry = manifest.geometry
  if (geometry.binBytes > 0xffff_ffff) {
    throw new Error(`几何缓存 ${geometry.binBytes} 字节超过单文件 4 GiB 上限`)
  }
  const handle = await open(tempPath, 'w')
  try {
    const tableBytes = IFC_CACHE_BIN_HEADER_BYTES + geometry.chunkCount * IFC_CACHE_BIN_ENTRY_BYTES
    // allocUnsafeSlow：不落 Node 的共享 pool，DataView/写入行为都独立可预测。
    const table = Buffer.allocUnsafeSlow(tableBytes)
    table.write(IFC_CACHE_BIN_MAGIC, 0, 'latin1')
    const headerView = new DataView(table.buffer, table.byteOffset, table.byteLength)
    headerView.setUint32(8, IFC_CACHE_FORMAT_VERSION, true)
    headerView.setUint32(12, geometry.chunkCount, true)
    headerView.setUint32(16, IFC_CACHE_BIN_ENTRY_BYTES, true)
    headerView.setUint32(20, dataOffset, true)
    headerView.setUint32(24, geometry.binBytes, true)
    headerView.setUint32(28, 0, true)
    for (let index = 0; index < geometry.chunks.length; index += 1) {
      const meta = geometry.chunks[index]
      if (meta === undefined) continue
      const base = IFC_CACHE_BIN_HEADER_BYTES + index * IFC_CACHE_BIN_ENTRY_BYTES
      const expressID = Number(meta.elementId)
      headerView.setUint32(
        base,
        Number.isSafeInteger(expressID) && expressID >= 0 && expressID <= 0xffff_ffff
          ? expressID
          : 0xffff_ffff,
        true,
      )
      headerView.setUint32(base + 4, meta.positionsOffset, true)
      headerView.setUint32(base + 8, meta.positionCount, true)
      headerView.setUint32(base + 12, meta.normalsOffset ?? NO_NORMALS_OFFSET, true)
      headerView.setUint32(base + 16, meta.normalCount, true)
      headerView.setUint32(base + 20, meta.indicesOffset, true)
      headerView.setUint32(base + 24, meta.indexCount, true)
    }
    await writeFully(handle, table, 0, table.byteLength, 0)

    // 4 MiB 顺序写缓冲：81 MiB 的 payload 只产生 ~21 次 write，比逐 chunk
    // write（3 万次小 syscall）快得多。页与页之间不保留额外内存。
    const FLUSH_BYTES = 4 * 1024 * 1024
    const buffer = Buffer.allocUnsafeSlow(FLUSH_BYTES)
    let filled = 0
    let position = dataOffset
    const flush = async (): Promise<void> => {
      if (filled === 0) return
      await writeFully(handle, buffer, 0, filled, position)
      position += filled
      filled = 0
    }

    let writtenChunks = 0
    for (let offset = 0; offset < geometry.chunkCount; offset += 512) {
      const page = session.geometry(offset, Math.min(512, geometry.chunkCount - offset))
      for (const chunk of page) {
        const segments = [chunk.positions, chunk.normals, chunk.indices]
        for (const segment of segments) {
          if (segment === undefined) continue
          const view = new Uint8Array(segment.buffer, segment.byteOffset, segment.byteLength)
          let consumed = 0
          while (consumed < view.byteLength) {
            if (filled === FLUSH_BYTES) await flush()
            const take = Math.min(FLUSH_BYTES - filled, view.byteLength - consumed)
            buffer.set(view.subarray(consumed, consumed + take), filled)
            filled += take
            consumed += take
          }
        }
        writtenChunks += 1
      }
      // 写入本身是 async 的，但小页可能不触发 flush；显式让出让状态请求可响应。
      await yieldToEventLoop()
    }
    await flush()
    if (writtenChunks !== geometry.chunkCount) {
      throw new Error(`写入 chunk 数不符（期望 ${geometry.chunkCount}，实际 ${writtenChunks}）`)
    }
    if (position !== geometry.binBytes) {
      throw new Error(`写入字节数不符（期望 ${geometry.binBytes}，实际 ${position}）`)
    }
    return position
  } finally {
    await handle.close().catch(() => {})
  }
}

/** `FileHandle.write` 可能短写；循环到写完，否则偏移会错位。 */
async function writeFully(
  handle: FileHandle,
  buffer: Buffer,
  offset: number,
  length: number,
  position: number,
): Promise<void> {
  let written = 0
  let remaining = length
  let cursor = offset
  let filePosition = position
  while (remaining > 0) {
    const result = await handle.write(buffer, cursor, remaining, filePosition)
    if (result.bytesWritten <= 0) throw new Error('写缓存文件时写入 0 字节')
    written += result.bytesWritten
    remaining -= result.bytesWritten
    cursor += result.bytesWritten
    filePosition += result.bytesWritten
  }
  if (written !== length) throw new Error(`写缓存文件短写（${written}/${length}）`)
}

// ── 小工具 ──────────────────────────────────────────────────────────

/** 让出一次事件循环；用于把长循环拆成可响应消息的片段。 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 与契约 `paginate` 同语义（越界返回空数组/空页，不抛）。 */
function paginate<T>(items: readonly T[], offset?: number, limit?: number): readonly T[] {
  const { start, end } = pageRange(items.length, offset, limit)
  return items.slice(start, end)
}

/** 把 offset/limit 归一成 `[start, end)`；limit 省略表示取到结尾。 */
function pageRange(
  total: number,
  offset?: number,
  limit?: number,
): { readonly start: number; readonly end: number } {
  const start =
    offset === undefined || !Number.isFinite(offset) ? 0 : Math.min(total, Math.max(0, Math.trunc(offset)))
  const end =
    limit === undefined || !Number.isFinite(limit)
      ? total
      : Math.min(total, start + Math.max(0, Math.trunc(limit)))
  return { start, end }
}
