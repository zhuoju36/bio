/**
 * B-Rep 显示网格的**磁盘缓存**（M3）——只从 `bio-geom/node` 导入。
 *
 * ## 为什么需要它
 *
 * M2-B 的显示网格只在浏览器内存里：同一份 206 MiB 3dm 关掉再开、或服务端
 * 重启后，200 个 Brep 的三角化要从头再跑一遍（192 s）。三角化是**确定性**
 * 的：同一份中性 Brep + 同一组参数，geom-sidecar 每次结果相同。于是把网格
 * 落盘，命中时直接读回，暖启动不再 spawn sidecar。
 *
 * ## key 与失效
 *
 * - key = `brepMeshCacheKey(brep, params, tier)`（`tessellate.ts`）：
 *   Brep 规范化 JSON 哈希 + 全部三角化参数 + 档位。文件名只取 `sha256(key)`
 *   的前 32 个十六进制字符，避免把脚本/路径塞进目录。
 * - 文件自带 `formatVersion` + 完整 key（在 JSON 头里）+ 各数组长度 + 总字节。
 *   版本不符、key 不符、长度/总字节对不上、JSON 坏、magic 坏 → **删除条目并
 *   按未命中处理**，绝不把半截网格返回给调用方。
 * - key 里已含几何哈希：文档里 Brep 改一个控制点就会换 key，旧条目自然不再
 *   命中，由 LRU 淘汰。
 *
 * ## 容量与 LRU
 *
 * - 单文件：magic(8) + 固定头(48) + JSON 头 + positions(f32) + normals(f32) +
 *   indices(u32)，与 JSON 相比省 2–4 倍空间，读回也只需一次 `readFile`。
 * - 目录里条目总字节超过 `maxBytes`（缺省 2 GiB）时按 **mtime** 从旧到新删除，
 *   删到 `maxBytes * 0.9` 以下（滞回，避免每次写都刚好踩线）。mtime 在命中时
 *   用 `utimes` 刷新（best-effort），所以"最近用过的"不会被先删。
 * - 进程内再做一层小内存 LRU（缺省 256 MiB）：同一请求序列重复访问时连读盘
 *   都省掉；它只是加速层，清掉不影响正确性。
 * - 全部 I/O 失败都**不抛给请求**：缓存是纯优化，写失败只告警；读失败按未
 *   命中回退到 sidecar。
 *
 * 本模块不接触文档、不产生 undo；格式版本跟着三角化参数/网格行版本一起升级。
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'

import { createTessellationCache } from './tessellate.ts'
import type { BioGeomMesh, TessellationCache } from './tessellate.ts'

/** 缓存格式版本：**网格行格式或参数语义变了必须 +1**（旧条目会被删除）。 */
export const BREP_MESH_CACHE_FORMAT_VERSION = 1

/** 文件魔数（8 字节，ASCII）。 */
export const BREP_MESH_CACHE_MAGIC = 'BGMESH1\0'

/** 固定头字节数：magic + 10 个 u32。 */
export const BREP_MESH_CACHE_HEADER_BYTES = 48

/** 缓存文件后缀。 */
export const BREP_MESH_CACHE_SUFFIX = '.bin'

/** 缺省容量上限：2 GiB（200 个粗档 + 若干细档网格远低于此）。 */
export const DEFAULT_BREP_MESH_CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024

/** 缺省进程内内存加速层：256 MiB。 */
export const DEFAULT_BREP_MESH_CACHE_MEMORY_BYTES = 256 * 1024 * 1024

/** 缺省条目数上限（与字节上限先到先淘汰）。 */
export const DEFAULT_BREP_MESH_CACHE_MAX_ENTRIES = 4096

/** 缓存目录：`BIO_BREP_MESH_CACHE_DIR` > `<BIO_DATA_DIR|DATA_DIR|~/.bio>/brep-mesh-cache`。 */
export function defaultBrepMeshCacheDir(): string {
  const configured = process.env['BIO_BREP_MESH_CACHE_DIR']?.trim()
  if (configured !== undefined && configured !== '') return configured
  const dataDir =
    process.env['BIO_DATA_DIR']?.trim() || process.env['DATA_DIR']?.trim() || join(homedir(), '.bio')
  return join(dataDir, 'brep-mesh-cache')
}

/** 容量上限：`BIO_BREP_MESH_CACHE_BYTES` 覆盖（非法/非正落回缺省）。 */
export function resolveBrepMeshCacheMaxBytes(value?: string): number {
  const raw = value ?? process.env['BIO_BREP_MESH_CACHE_BYTES']
  const parsed = raw === undefined ? Number.NaN : Number(raw)
  return Number.isSafeInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_BREP_MESH_CACHE_MAX_BYTES
}

/** 缓存文件路径：目录 + sha256(key) 前 32 位 + 后缀。 */
export function brepMeshCacheFilePath(dir: string, key: string): string {
  const digest = createHash('sha256').update(key).digest('hex').slice(0, 32)
  return join(dir, `${digest}${BREP_MESH_CACHE_SUFFIX}`)
}

/** 可读统计（路由/验收/排障只读）。 */
export interface BrepMeshCacheStats {
  readonly dir: string
  readonly entries: number
  readonly bytes: number
  readonly maxBytes: number
  readonly memoryEntries: number
  readonly memoryBytes: number
  readonly hits: number
  readonly memoryHits: number
  readonly misses: number
  readonly writes: number
  readonly evictions: number
  readonly corruptions: number
  readonly prunes: number
}

/** 磁盘缓存接口：服务层只依赖这几个方法（单测可注入内存实现）。 */
export interface BrepMeshDiskCache {
  readonly dir: string
  readonly maxBytes: number
  /** 读回网格；损坏/不存在/版本不符返回 `undefined`（并尽力删除坏条目）。 */
  get(key: string): Promise<BioGeomMesh | undefined>
  has(key: string): Promise<boolean>
  /** 落盘（写临时文件再 rename）；返回是否写入成功。 */
  set(key: string, mesh: BioGeomMesh, meta?: BrepMeshCacheEntryMeta): Promise<boolean>
  /** 扫描目录建索引；首次 get/set 会自动调用（幂等）。 */
  init(): Promise<void>
  /** 手动清理到容量上限以下；返回删除数量与剩余字节。 */
  prune(): Promise<{ readonly removed: number; readonly bytes: number }>
  /** 删除全部条目（清空目录里的缓存文件，不动别的文件）。 */
  clear(): Promise<{ readonly removed: number }>
  stats(): BrepMeshCacheStats
}

/** 条目元数据（只用于排障：档位/参数写进 JSON 头，不参与键计算）。 */
export interface BrepMeshCacheEntryMeta {
  readonly tier?: string
  readonly deflection?: number
  readonly angle?: number
  readonly maxTriangles?: number
    readonly weldTolerance?: number
}

export interface BrepMeshCacheOptions {
  /** 缓存目录（不存在时自动创建）。 */
  readonly dir: string
  /** 目录容量上限（字节）；缺省 2 GiB。 */
  readonly maxBytes?: number
  /** 进程内内存加速层上限（字节）；`0` 关闭内存层。 */
  readonly memoryBytes?: number
  /** 条目数上限；缺省 4096。 */
  readonly maxEntries?: number
  /** 告警/排障输出；缺省 console.warn。 */
  readonly log?: (message: string) => void
}

interface CacheIndexEntry {
  readonly key: string
  readonly file: string
  readonly bytes: number
  mtimeMs: number
  hits: number
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

function align4(value: number): number {
  return (value + 3) & ~3
}

function meshByteSize(mesh: BioGeomMesh): number {
  return (mesh.positions.length + mesh.normals.length) * 4 + mesh.indices.length * 4
}

/** 网格自洽校验：不合法绝不写盘（写进去也读不回来，只会制造"损坏"）。 */
function meshIsValid(mesh: BioGeomMesh): boolean {
  const { positions, normals, indices } = mesh
  if (!Array.isArray(positions) || !Array.isArray(normals) || !Array.isArray(indices)) return false
  if (positions.length < 9 || positions.length % 3 !== 0) return false
  if (normals.length !== positions.length) return false
  if (indices.length < 3 || indices.length % 3 !== 0) return false
  const vertexCount = positions.length / 3
  for (const index of indices) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= vertexCount) return false
  }
  return true
}

/** 头字段偏移（与模块注释里的布局一一对应）。 */
const OFFSET_VERSION = 8
const OFFSET_HEADER_BYTES = 12
const OFFSET_DATA_OFFSET = 16
const OFFSET_TOTAL_BYTES = 20
const OFFSET_POSITION_COUNT = 24
const OFFSET_NORMAL_COUNT = 28
const OFFSET_INDEX_COUNT = 32
const OFFSET_TRIANGLE_COUNT = 36

/**
 * 创建磁盘缓存。
 *
 * 构造是同步的（不扫目录）；第一次 `get`/`set` 时 `init()` 建索引，避免服务
 * 启动被一个有几万条目的缓存目录拖慢。
 */
export function createBrepMeshDiskCache(options: BrepMeshCacheOptions): BrepMeshDiskCache {
  const dir = options.dir
  const maxBytes =
    Number.isSafeInteger(options.maxBytes) && (options.maxBytes ?? 0) > 0
      ? (options.maxBytes as number)
      : DEFAULT_BREP_MESH_CACHE_MAX_BYTES
  const maxEntries =
    Number.isSafeInteger(options.maxEntries) && (options.maxEntries ?? 0) > 0
      ? (options.maxEntries as number)
      : DEFAULT_BREP_MESH_CACHE_MAX_ENTRIES
  const memoryBytes =
    Number.isSafeInteger(options.memoryBytes) && (options.memoryBytes ?? 0) >= 0
      ? (options.memoryBytes as number)
      : DEFAULT_BREP_MESH_CACHE_MEMORY_BYTES
  const log = options.log ?? ((message: string) => console.warn(message))

  const memory: TessellationCache | null =
    memoryBytes > 0
      ? createTessellationCache({ maxEntries, maxBytes: memoryBytes })
      : null

  /** key → 索引项。索引只存元数据，网格在文件里。 */
  const index = new Map<string, CacheIndexEntry>()
  let bytes = 0
  let initPromise: Promise<void> | null = null
  let hits = 0
  let memoryHits = 0
  let misses = 0
  let writes = 0
  let evictions = 0
  let corruptions = 0
  let prunes = 0
  /** 正在写/读的 key：淘汰时跳过，避免删掉刚写一半的条目。 */
  const busy = new Set<string>()

  async function init(): Promise<void> {
    if (initPromise !== null) return initPromise
    initPromise = (async () => {
      let entries: string[]
      try {
        entries = await readdir(dir)
      } catch (error) {
        if (isNotFound(error)) return
        log(`[brep-mesh-cache] 读缓存目录失败（按空目录继续）：${errorText(error)}`)
        return
      }
      for (const name of entries) {
        if (!name.endsWith(BREP_MESH_CACHE_SUFFIX) || name.startsWith('.')) continue
        const file = join(dir, name)
        try {
          const info = await stat(file)
          if (!info.isFile()) continue
          // 文件名是 key 的哈希，无法反推 key；索引以"文件里的 key"为准。
          // 启动扫描只读固定头 + JSON 头（几百字节），不把整个网格读进内存：
          // 2 GiB 缓存目录若逐文件读全量，启动会多花几十秒。
          const key = await readKeyFromFile(file)
          if (key === null) {
            await rm(file, { force: true }).catch(() => {})
            corruptions += 1
            continue
          }
          index.set(key, {
            key,
            file,
            bytes: info.size,
            mtimeMs: info.mtimeMs,
            hits: 0,
          })
          bytes += info.size
        } catch (error) {
          if (!isNotFound(error)) log(`[brep-mesh-cache] 扫描条目失败（${name}）：${errorText(error)}`)
        }
      }
      if (bytes > maxBytes) await pruneLocked()
    })()
    return initPromise
  }

  /** 只读文件头（固定头 + JSON 头），取出 key（启动扫描用）。 */
  async function readKeyFromFile(file: string): Promise<string | null> {
    let handle: Awaited<ReturnType<typeof open>> | undefined
    try {
      handle = await open(file, 'r')
      const fixed = Buffer.alloc(BREP_MESH_CACHE_HEADER_BYTES)
      const fixedRead = await handle.read(fixed, 0, fixed.byteLength, 0)
      if (fixedRead.bytesRead !== fixed.byteLength) return null
      if (fixed.subarray(0, 8).toString('latin1') !== BREP_MESH_CACHE_MAGIC) return null
      const fixedView = new DataView(fixed.buffer, fixed.byteOffset, fixed.byteLength)
      const headerBytes = fixedView.getUint32(OFFSET_HEADER_BYTES, true)
      if (headerBytes <= 0 || headerBytes > 64 * 1024) return null
      const header = Buffer.alloc(headerBytes)
      const headerRead = await handle.read(header, 0, headerBytes, BREP_MESH_CACHE_HEADER_BYTES)
      if (headerRead.bytesRead !== headerBytes) return null
      let parsed: unknown
      try {
        parsed = JSON.parse(header.toString('utf8'))
      } catch {
        return null
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
      const key = (parsed as { key?: unknown }).key
      return typeof key === 'string' && key !== '' ? key : null
    } catch {
      return null
    } finally {
      await handle?.close().catch(() => {})
    }
  }

  interface ParsedHeader {
    readonly key: string
    readonly meta: Record<string, unknown>
    readonly headerBytes: number
    readonly dataOffset: number
    readonly totalBytes: number
    readonly positionCount: number
    readonly normalCount: number
    readonly indexCount: number
    readonly triangleCount: number
  }

  /** 解析并校验固定头 + JSON 头；任何不符返回 `null`（调用方删除条目）。 */
  function parseHeader(buffer: Buffer): ParsedHeader | null {
    if (buffer.length < BREP_MESH_CACHE_HEADER_BYTES) return null
    const magic = buffer.subarray(0, 8).toString('latin1')
    if (magic !== BREP_MESH_CACHE_MAGIC) return null
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    if (view.getUint32(OFFSET_VERSION, true) !== BREP_MESH_CACHE_FORMAT_VERSION) return null
    const headerBytes = view.getUint32(OFFSET_HEADER_BYTES, true)
    const dataOffset = view.getUint32(OFFSET_DATA_OFFSET, true)
    const totalBytes = view.getUint32(OFFSET_TOTAL_BYTES, true)
    const positionCount = view.getUint32(OFFSET_POSITION_COUNT, true)
    const normalCount = view.getUint32(OFFSET_NORMAL_COUNT, true)
    const indexCount = view.getUint32(OFFSET_INDEX_COUNT, true)
    const triangleCount = view.getUint32(OFFSET_TRIANGLE_COUNT, true)
    if (totalBytes !== buffer.length) return null
    if (positionCount < 9 || positionCount % 3 !== 0) return null
    if (normalCount !== positionCount) return null
    if (indexCount < 3 || indexCount % 3 !== 0) return null
    if (triangleCount !== indexCount / 3) return null
    const expectedDataOffset = align4(BREP_MESH_CACHE_HEADER_BYTES + headerBytes)
    if (dataOffset !== expectedDataOffset) return null
    if (dataOffset + (positionCount + normalCount) * 4 + indexCount * 4 !== totalBytes) return null
    let meta: unknown
    try {
      meta = JSON.parse(
        buffer.subarray(BREP_MESH_CACHE_HEADER_BYTES, BREP_MESH_CACHE_HEADER_BYTES + headerBytes).toString('utf8'),
      )
    } catch {
      return null
    }
    if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return null
    const key = (meta as { key?: unknown }).key
    if (typeof key !== 'string' || key === '') return null
    return {
      key,
      meta: meta as Record<string, unknown>,
      headerBytes,
      dataOffset,
      totalBytes,
      positionCount,
      normalCount,
      indexCount,
      triangleCount,
    }
  }

  /** 把一条损坏/过期条目删掉（best-effort；失败只告警）。 */
  async function dropEntry(entry: CacheIndexEntry, reason: string): Promise<void> {
    index.delete(entry.key)
    bytes -= entry.bytes
    memory?.delete(entry.key)
    try {
      await rm(entry.file, { force: true })
    } catch (error) {
      log(`[brep-mesh-cache] 删除条目失败（${entry.file}）：${errorText(error)}`)
    }
    corruptions += 1
    log(`[brep-mesh-cache] 删除缓存条目：${reason}`)
  }

  async function get(key: string): Promise<BioGeomMesh | undefined> {
    await init()
    const cached = memory?.get(key)
    if (cached !== undefined) {
      memoryHits += 1
      hits += 1
      const entry = index.get(key)
      if (entry !== undefined) entry.hits += 1
      return cached
    }
    const entry = index.get(key)
    if (entry === undefined) {
      misses += 1
      return undefined
    }
    busy.add(key)
    try {
      const buffer = await readFile(entry.file)
      const header = parseHeader(buffer)
      if (header === null) {
        await dropEntry(entry, '头/长度校验失败')
        misses += 1
        return undefined
      }
      if (header.key !== key) {
        await dropEntry(entry, `文件 key 与请求不符（${header.key.slice(0, 40)}…）`)
        misses += 1
        return undefined
      }
      const mesh = meshFromBuffer(buffer, header)
      if (mesh === null) {
        await dropEntry(entry, '网格数组不合法')
        misses += 1
        return undefined
      }
      // 命中刷新 mtime（LRU 依据）；失败不影响命中。
      const now = Date.now()
      entry.mtimeMs = now
      entry.hits += 1
      void utimes(entry.file, new Date(now), new Date(now)).catch(() => {})
      memory?.set(key, mesh)
      hits += 1
      return mesh
    } catch (error) {
      if (isNotFound(error)) {
        index.delete(key)
        bytes -= entry.bytes
      } else {
        await dropEntry(entry, `读文件失败：${errorText(error)}`)
      }
      misses += 1
      return undefined
    } finally {
      busy.delete(key)
    }
  }

  async function has(key: string): Promise<boolean> {
    await init()
    return index.has(key)
  }

  /** 从 Buffer 还原网格（数组是拷贝；磁盘缓存不是热路径，稳定优先）。 */
  function meshFromBuffer(buffer: Buffer, header: ParsedHeader): BioGeomMesh | null {
    try {
      const base = buffer.byteOffset + header.dataOffset
      const positions = readFloat32Array(buffer, base, header.positionCount)
      const normals = readFloat32Array(buffer, base + header.normalCount * 4, header.normalCount)
      const indices = readUint32Array(
        buffer,
        base + (header.positionCount + header.normalCount) * 4,
        header.indexCount,
      )
      if (positions === null || normals === null || indices === null) return null
      const vertexCount = positions.length / 3
      for (const index of indices) {
        if (index >= vertexCount) return null
      }
      return {
        positions: Array.from(positions),
        normals: Array.from(normals),
        indices: Array.from(indices),
        triangleCount: header.triangleCount,
      }
    } catch {
      return null
    }
  }

  async function set(
    key: string,
    mesh: BioGeomMesh,
    meta: BrepMeshCacheEntryMeta = {},
  ): Promise<boolean> {
    await init()
    if (!meshIsValid(mesh)) {
      log('[brep-mesh-cache] 拒绝写入不自洽的网格（positions/normals/indices 长度或索引越界）')
      return false
    }
    const meshBytes = meshByteSize(mesh)
    if (meshBytes > maxBytes) {
      // 单条就超过总容量：写进去会立刻把自己淘汰，直接不写。
      return false
    }
    const headerJson = JSON.stringify({
      formatVersion: BREP_MESH_CACHE_FORMAT_VERSION,
      key,
      createdAt: new Date().toISOString(),
      ...meta,
      triangleCount: mesh.triangleCount,
    })
    const headerBytes = Buffer.byteLength(headerJson, 'utf8')
    const dataOffset = align4(BREP_MESH_CACHE_HEADER_BYTES + headerBytes)
    const totalBytes = dataOffset + meshBytes
    if (totalBytes > 0xffff_ffff) {
      log('[brep-mesh-cache] 网格超过单文件 4 GiB 上限，跳过落盘')
      return false
    }
    const buffer = Buffer.allocUnsafe(totalBytes)
    buffer.write(BREP_MESH_CACHE_MAGIC, 0, 'latin1')
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    view.setUint32(OFFSET_VERSION, BREP_MESH_CACHE_FORMAT_VERSION, true)
    view.setUint32(OFFSET_HEADER_BYTES, headerBytes, true)
    view.setUint32(OFFSET_DATA_OFFSET, dataOffset, true)
    view.setUint32(OFFSET_TOTAL_BYTES, totalBytes, true)
    view.setUint32(OFFSET_POSITION_COUNT, mesh.positions.length, true)
    view.setUint32(OFFSET_NORMAL_COUNT, mesh.normals.length, true)
    view.setUint32(OFFSET_INDEX_COUNT, mesh.indices.length, true)
    view.setUint32(OFFSET_TRIANGLE_COUNT, mesh.triangleCount, true)
    buffer.write(headerJson, BREP_MESH_CACHE_HEADER_BYTES, 'utf8')
    let cursor = dataOffset
    for (const value of mesh.positions) {
      view.setFloat32(cursor, value, true)
      cursor += 4
    }
    for (const value of mesh.normals) {
      view.setFloat32(cursor, value, true)
      cursor += 4
    }
    for (const value of mesh.indices) {
      view.setUint32(cursor, value, true)
      cursor += 4
    }

    const file = brepMeshCacheFilePath(dir, key)
    const temp = join(dir, `.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`)
    busy.add(key)
    try {
      await mkdir(dir, { recursive: true })
      await writeFile(temp, buffer)
      await rename(temp, file)
      const existing = index.get(key)
      if (existing !== undefined && existing.file !== file) {
        // 同一 key 换了文件名（哈希是确定的，理论上不会发生）；旧文件删掉。
        await rm(existing.file, { force: true }).catch(() => {})
      }
      const now = Date.now()
      index.set(key, { key, file, bytes: totalBytes, mtimeMs: now, hits: 0 })
      if (existing !== undefined) bytes -= existing.bytes
      bytes += totalBytes
      memory?.set(key, mesh)
      writes += 1
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      log(`[brep-mesh-cache] 写缓存失败（不影响本次三角化）：${errorText(error)}`)
      return false
    } finally {
      busy.delete(key)
    }
    if (bytes > maxBytes) await prune()
    return true
  }

  async function prune(): Promise<{ readonly removed: number; readonly bytes: number }> {
    await init()
    return pruneLocked()
  }

  /** 内部淘汰（调用方保证 `init()` 已完成；`init` 自身也走这里，避免自等待死锁）。 */
  async function pruneLocked(): Promise<{ readonly removed: number; readonly bytes: number }> {
    prunes += 1
    let removed = 0
    if (bytes <= maxBytes) return { removed, bytes }
    // 目标：maxBytes 的 90%（滞回）。按 mtime 从旧到新删，跳过在飞的 key。
    const target = Math.floor(maxBytes * 0.9)
    const candidates = [...index.values()].sort((left, right) => left.mtimeMs - right.mtimeMs)
    for (const entry of candidates) {
      if (bytes <= target) break
      if (busy.has(entry.key)) continue
      index.delete(entry.key)
      bytes -= entry.bytes
      memory?.delete(entry.key)
      evictions += 1
      removed += 1
      try {
        await rm(entry.file, { force: true })
      } catch (error) {
        if (!isNotFound(error)) {
          log(`[brep-mesh-cache] 淘汰旧条目失败（${entry.file}）：${errorText(error)}`)
        }
      }
    }
    return { removed, bytes }
  }

  async function clear(): Promise<{ readonly removed: number }> {
    await init()
    let removed = 0
    for (const entry of [...index.values()]) {
      index.delete(entry.key)
      bytes -= entry.bytes
      removed += 1
      await rm(entry.file, { force: true }).catch(() => {})
    }
    memory?.clear()
    return { removed }
  }

  function stats(): BrepMeshCacheStats {
    return {
      dir,
      entries: index.size,
      bytes,
      maxBytes,
      memoryEntries: memory?.size ?? 0,
      memoryBytes: memory?.bytes ?? 0,
      hits,
      memoryHits,
      misses,
      writes,
      evictions,
      corruptions,
      prunes,
    }
  }

  return { dir, maxBytes, get, has, set, init, prune, clear, stats }
}

/** 读 f32 数组：Buffer 的 byteOffset 不保证 4 对齐时退回复制一份 ArrayBuffer。 */
function readFloat32Array(buffer: Buffer, offset: number, count: number): Float32Array | null {
  const byteOffset = buffer.byteOffset + offset
  if (byteOffset % 4 === 0) {
    return new Float32Array(buffer.buffer, byteOffset, count)
  }
  const copy = new ArrayBuffer(count * 4)
  new Uint8Array(copy).set(buffer.subarray(offset, offset + count * 4))
  return new Float32Array(copy)
}

/** 读 u32 数组：对齐处理同上。 */
function readUint32Array(buffer: Buffer, offset: number, count: number): Uint32Array | null {
  const byteOffset = buffer.byteOffset + offset
  if (byteOffset % 4 === 0) {
    return new Uint32Array(buffer.buffer, byteOffset, count)
  }
  const copy = new ArrayBuffer(count * 4)
  new Uint8Array(copy).set(buffer.subarray(offset, offset + count * 4))
  return new Uint32Array(copy)
}
