/**
 * `/api/ifc/geometry` 的二进制分页编码。
 *
 * ## 为什么不是 JSON + base64
 *
 * 一个 5000 墙的模型就有几十万顶点；JSON 数字会膨胀 3–5 倍，base64 再乘
 * 4/3，浏览器还要先解一遍字符串。M1 的几何走 **application/octet-stream**，
 * 客户端拿到 ArrayBuffer 后直接建 `Float32Array` / `Uint32Array` 视图。
 *
 * ## 为什么不是"全放自定义头"
 *
 * 每页 chunk 的元数据（elementId / 顶点数 / 索引数 / 颜色）随分页条数增长，
 * 1000 个 chunk 的 JSON 会超过 Node 默认 16 KB 的响应头上限（`HeadersOverflow`）。
 * 因此**只把少量分页元数据放头里**，chunk 元数据放进 body 的前置段。
 *
 * ## 容器格式（版本 1）
 *
 * ```text
 * 偏移  长度  内容
 * 0     6     ASCII "BIFC1\n"（魔数 + 版本；'1' 变化即格式不兼容）
 * 6     4     uint32 LE：metaLength（JSON 字节数，不含对齐填充）
 * 10    4     uint32 LE：payloadLength（几何字节数）
 * 14    N     UTF-8 JSON 元数据（见 GeometryPageMeta）
 * 14+N  P     0–3 字节对齐填充（把 payload 起点对齐到 4 字节）
 * ...   M     payload：按 chunks 顺序依次是
 *               positions(f32 × positionCount)
 *               normals(f32 × normalCount，normalCount 可为 0)
 *               indices(u32 × indexCount)
 * ```
 *
 * 对齐很重要：`Float32Array` 视图要求 byteOffset 是 4 的倍数；填充只加在
 * JSON 后面，payload 内部的每段长度天然是 4 的倍数。
 *
 * 客户端解码在 `packages/bio-plugin-bim/client/geometry-codec.js`，**两边都
 * 必须改**（客户端测试用同格式手工构造 buffer，避免只测一边）。
 */

import type { IfcMeshChunk } from '@building-in-one/bio-ifc'

import type { PartitionReport } from './merged-geometry.ts'
import type { IfcGeometryPage, IfcGeometryStats } from './service.ts'

/** 容器魔数；客户端据此拒绝旧/错格式，而不是解出一堆 NaN。 */
export const IFC_GEOMETRY_MAGIC = 'BIFC1\n'

/** 容器头长度：6 字节魔数 + 4 字节 metaLength + 4 字节 payloadLength。 */
export const IFC_GEOMETRY_HEADER_BYTES = 14

/** 单个 chunk 的元数据（与 payload 中的顺序一一对应）。 */
export interface GeometryChunkMeta {
  readonly elementId: string
  readonly positionCount: number
  readonly normalCount: number
  readonly indexCount: number
  /** 线性 0..1；IFC 没有显式样式时省略，由渲染器按类型哈希着色。 */
  readonly color?: readonly [number, number, number]
}

/** 整个分页的元数据（JSON 主体）。 */
export interface GeometryPageMeta {
  readonly offset: number
  readonly limit: number
  readonly total: number
  readonly elapsedMs: number
  readonly generated: boolean
  readonly chunks: readonly GeometryChunkMeta[]
  readonly stats?: IfcGeometryPage['stats']
  readonly diagnostics: IfcGeometryPage['diagnostics']
  /** 按楼层过滤时的规范化值（`'none'` = 无楼层）；省略 = 全量。 */
  readonly storey?: string
}

/** 编码结果：body + 少量放得进响应头的分页元数据。 */
export interface EncodedGeometryPage {
  readonly body: Uint8Array
  readonly meta: GeometryPageMeta
  readonly headers: Readonly<Record<string, string>>
}

/**
 * 分区信息 → 响应头（M3-L）。
 *
 * 为什么放头里而不是只放日志：验收要"HTTP 响应头带实际 worker 数与各分区耗时"，
 * 自动化脚本可以直接读头而不必解析日志。两个头都很短（分区数 ≤ 4），不会撞
 * Node 的响应头上限。
 *
 * `x-bio-ifc-partitions` 的格式是 `序号:来源:状态:三角化毫秒`，例如
 * `0:main:done:5120,1:aux:done:4980,2:fallback:done:9100,3:aux:streaming:0`。
 */
export function partitionHeaders(
  report: PartitionReport | undefined,
): Record<string, string> {
  if (report === undefined) return {}
  return {
    'x-bio-ifc-geometry-workers': String(report.total),
    'x-bio-ifc-partitions': report.partitions
      .map(
        (partition) =>
          `${partition.index}:${partition.source ?? 'pending'}:${partition.state}:` +
          `${partition.triangulateMs ?? 0}`,
      )
      .join(','),
    'x-bio-ifc-partition-complete': report.complete ? 'true' : 'false',
  }
}

/**
 * 把一页 chunk 编码成容器。
 *
 * 这里复制字节（`Buffer.concat`）：响应写出前 WASM 侧数组可能被后续请求
 * 复用/释放，直接引用会让"写响应"与"下一次三角化"竞争。M1 的一页最多几百
 * chunk，复制成本远小于一次 WASM 三角化。
 */
export function encodeGeometryPage(
  page: IfcGeometryPage,
  options: { readonly storey?: string } = {},
): EncodedGeometryPage {
  const parts: Buffer[] = []
  const chunkMetas: GeometryChunkMeta[] = []

  for (const chunk of page.chunks) {
    const positions = toBuffer(chunk.positions)
    parts.push(positions)
    const normalCount = chunk.normals === undefined ? 0 : chunk.normals.length
    if (chunk.normals !== undefined) parts.push(toBuffer(chunk.normals))
    parts.push(toBuffer(chunk.indices))
    chunkMetas.push({
      elementId: chunk.elementId,
      positionCount: chunk.positions.length,
      normalCount,
      indexCount: chunk.indices.length,
      ...(chunk.color === undefined ? {} : { color: chunk.color }),
    })
  }

  const payload = Buffer.concat(parts)
  const meta: GeometryPageMeta = {
    offset: page.offset,
    limit: page.limit,
    total: page.total,
    elapsedMs: page.elapsedMs,
    generated: page.generated,
    chunks: chunkMetas,
    ...(page.stats === undefined ? {} : { stats: page.stats }),
    diagnostics: page.diagnostics,
    ...(options.storey === undefined ? {} : { storey: storeyLabel(options.storey) }),
  }
  const metaBytes = Buffer.from(JSON.stringify(meta), 'utf8')
  const header = Buffer.alloc(IFC_GEOMETRY_HEADER_BYTES)
  header.write(IFC_GEOMETRY_MAGIC, 0, 'latin1')
  header.writeUInt32LE(metaBytes.length, 6)
  header.writeUInt32LE(payload.length, 10)
  // payload 起点 = 14 + metaLength + padding；padding 让它落在 4 字节边界。
  const padding = (4 - ((IFC_GEOMETRY_HEADER_BYTES + metaBytes.length) % 4)) % 4
  const body = Buffer.concat([
    header,
    metaBytes,
    ...(padding === 0 ? [] : [Buffer.alloc(padding)]),
    payload,
  ])
  // `Buffer.concat` 可能落在 Node 的共享 pool 里（byteOffset 非 0）。复制成一份
  // 独立、byteOffset 为 0 的 Uint8Array，保证客户端/测试对 payload 做
  // `Float32Array` 视图时永远满足 4 字节对齐。
  const output = new Uint8Array(body.byteLength)
  output.set(body)

  return {
    body: output,
    meta,
    headers: {
      'x-bio-ifc-offset': String(page.offset),
      'x-bio-ifc-limit': String(page.limit),
      'x-bio-ifc-total': String(page.total),
      // BIFC1 是"等完成再分页"的旧语义，所以完成后 cached=total、pending 恒 false；
      // 仍然给出这两个头，客户端/验收脚本就能用同一套规则读两种格式。
      'x-bio-ifc-cached': String(page.total),
      'x-bio-ifc-pending': 'false',
      'x-bio-ifc-chunk-count': String(page.chunks.length),
      'x-bio-ifc-elapsed-ms': String(page.elapsedMs),
      'x-bio-ifc-generated': page.generated ? 'true' : 'false',
      'x-bio-ifc-geometry-format': 'BIFC1',
      ...(options.storey === undefined ? {} : { 'x-bio-ifc-storey': storeyLabel(options.storey) }),
      ...partitionHeaders(page.partitions),
    },
  }
}

/** `Float32Array` / `Uint32Array` 的字节视图；只覆盖视图窗口，不复制多余内容。 */
function toBuffer(view: Float32Array | Uint32Array): Buffer {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength)
}

// ── 版本 2：BIFC2（M2 新契约）────────────────────────────────────────

/**
 * BIFC2 容器格式（M2 起宿主默认产出，客户端按此实现）。
 *
 * ```text
 * 偏移  长度  内容
 * 0     6     ASCII "BIFC2\n"
 * 6     4     uint32 LE：metaLength（JSON 字节数，不含对齐填充）
 * 10    4     uint32 LE：payloadLength（几何字节数）
 * 14    N     UTF-8 JSON 元数据（GeometryV2Meta）
 * 14+N  P     0–3 字节对齐填充（把 payload 起点对齐到 4 字节）
 * ...   M     payload（两种布局，见 merge）
 * ```
 *
 * `merge=1`（默认，客户端按此实现）时 payload 是**三段连续内存**：
 *
 * ```text
 * positions(f32 × 3 × totalVertexCount)
 * normals(f32 × 3 × totalVertexCount)   // 仅 hasNormals=true 时存在
 * indices(u32 × totalIndexCount)        // 已按 vertexStart 重定基地址（全局索引）
 * ```
 *
 * 每个 chunk 用 `vertexStart/vertexCount/indexStart/indexCount` 定位：
 * `positions` 从 `vertexStart*3` 起、`indices` 从 `indexStart` 起，
 * 因为索引已重定基，一个 chunk 的索引可以直接喂给渲染器。
 *
 * `merge=0`（兼容布局，不推荐）时 payload 按 chunk 顺序**逐块连续**：
 * `positions, [normals], indices`，索引是**块内局部**索引；客户端按 meta 顺序
 * 累加块大小即可定位（块大小 = (3 + 3·hasNormals)·vertexCount + indexCount 个
 * 32 位字）。`vertexStart/indexStart` 仍是跨页累计序号，便于客户端拼大缓冲。
 *
 * 与 BIFC1 的差异（都是为了让"边三角化边拉取"可行）：
 *  - 增加 `format / pending / hasNormals / merged` 与 `vertexStart` 等字段；
 *  - payload 默认不携带 normals（`normals=0`，实测占 BIFC1 载荷 ~41%）；
 *  - 不再有 `generated/diagnostics/elapsedMs` 元数据字段（诊断走 `/api/ifc/summary`
 *    与 `x-bio-ifc-*` 响应头，耗时在响应头里）。
 */
export const IFC_GEOMETRY_MAGIC_V2 = 'BIFC2\n'

/** 单个 chunk 在合并 payload 里的定位信息。 */
export interface GeometryV2ChunkMeta {
  readonly elementId: string
  /** 在 positions 段里的起始顶点序号（不是字节偏移）。 */
  readonly vertexStart: number
  readonly vertexCount: number
  /** 在 indices 段里的起始索引序号。 */
  readonly indexStart: number
  readonly indexCount: number
  /** 线性 0..1；IFC 没显式样式时省略（与 BIFC1 同一字段，客户端可忽略）。 */
  readonly color?: readonly [number, number, number]
}

export interface GeometryV2Meta {
  readonly format: 'BIFC2'
  readonly offset: number
  readonly limit: number
  /**
   * 本页返回时"已经缓存"的 chunk 总数。后台未完成时它会随翻页增长
   * （`pending:true` 表示这不是最终值）；完成后等于最终总数。
   */
  readonly total: number
  /** true = 后台三角化未结束，客户端应从 `offset + chunks.length` 继续拉。 */
  readonly pending: boolean
  /** payload 里是否带 normals 段（= 请求时 normals=1）。 */
  readonly hasNormals: boolean
  /** true = 合并布局（默认）；false = 逐块布局，见文件头说明。 */
  readonly merged: boolean
  readonly chunks: readonly GeometryV2ChunkMeta[]
  readonly stats?: IfcGeometryStats
  /** 按楼层过滤时的规范化值（`'none'` = 无楼层）；省略 = 全量。 */
  readonly storey?: string
}

/** 编码输入：一页 chunk + 是否完成 + 统计。 */
export interface GeometryV2Page {
  readonly offset: number
  readonly limit: number
  readonly total: number
  readonly pending: boolean
  readonly chunks: readonly IfcMeshChunk[]
  readonly stats?: IfcGeometryStats
  readonly elapsedMs?: number
  /** 分区进度/耗时快照（M3-L；单 Worker 时省略）。 */
  readonly partitions?: PartitionReport
  /** 按楼层过滤时的规范化值：省略 = 全量，`''` = 无楼层，其它 = storeyId。 */
  readonly storey?: string
}

export interface EncodedGeometryV2Page {
  readonly body: Uint8Array
  readonly meta: GeometryV2Meta
  readonly headers: Readonly<Record<string, string>>
}

/**
 * 把一页 chunk 编码成 BIFC2。
 *
 * 为什么整页一次性分配：payload 必须是连续内存才能让客户端零拷贝建
 * `Float32Array` 视图；分块 `Buffer.concat` 会多一次整页复制。这里先分配
 * `ArrayBuffer`（天然 4 字节对齐、不在 Node Buffer pool 里），再按段写入。
 */
export function encodeGeometryPageV2(
  page: GeometryV2Page,
  options: { readonly normals: boolean; readonly merge: boolean; readonly storey?: string },
): EncodedGeometryV2Page {
  const hasNormals = options.normals
  const merged = options.merge

  let totalVertexCount = 0
  let totalIndexCount = 0
  for (const chunk of page.chunks) {
    totalVertexCount += chunk.positions.length / 3
    totalIndexCount += chunk.indices.length
  }

  const positionBytes = totalVertexCount * 3 * 4
  const normalBytes = hasNormals ? positionBytes : 0
  const indexBytes = totalIndexCount * 4
  const payload = new ArrayBuffer(positionBytes + normalBytes + indexBytes)
  const chunkMetas: GeometryV2ChunkMeta[] = []

  if (merged) {
    const positions = new Float32Array(payload, 0, totalVertexCount * 3)
    const normals = hasNormals
      ? new Float32Array(payload, positionBytes, totalVertexCount * 3)
      : undefined
    const indices = new Uint32Array(payload, positionBytes + normalBytes, totalIndexCount)
    let vertexStart = 0
    let indexStart = 0
    for (const chunk of page.chunks) {
      const vertexCount = chunk.positions.length / 3
      positions.set(chunk.positions, vertexStart * 3)
      if (normals !== undefined) {
        if (chunk.normals !== undefined) {
          normals.set(chunk.normals, vertexStart * 3)
        } else {
          // 请求了 normals 但该 chunk 没有：补零而不是留垃圾内存。
          normals.fill(0, vertexStart * 3, (vertexStart + vertexCount) * 3)
        }
      }
      // 重定基：chunk 内局部索引 + 本块在合并 positions 里的起点。
      const base = vertexStart
      for (let index = 0; index < chunk.indices.length; index += 1) {
        indices[indexStart + index] = (chunk.indices[index] ?? 0) + base
      }
      chunkMetas.push({
        elementId: chunk.elementId,
        vertexStart,
        vertexCount,
        indexStart,
        indexCount: chunk.indices.length,
        ...(chunk.color === undefined ? {} : { color: chunk.color }),
      })
      vertexStart += vertexCount
      indexStart += chunk.indices.length
    }
  } else {
    // 逐块布局：bytes 游标按块累加，块内顺序 positions → normals → indices。
    const bytes = new Uint8Array(payload)
    let cursor = 0
    let vertexStart = 0
    let indexStart = 0
    for (const chunk of page.chunks) {
      const vertexCount = chunk.positions.length / 3
      bytes.set(toUint8(chunk.positions), cursor)
      cursor += chunk.positions.byteLength
      if (hasNormals) {
        if (chunk.normals !== undefined) {
          bytes.set(toUint8(chunk.normals), cursor)
        }
        cursor += vertexCount * 3 * 4
      }
      bytes.set(toUint8(chunk.indices), cursor)
      cursor += chunk.indices.byteLength
      chunkMetas.push({
        elementId: chunk.elementId,
        vertexStart,
        vertexCount,
        indexStart,
        indexCount: chunk.indices.length,
        ...(chunk.color === undefined ? {} : { color: chunk.color }),
      })
      vertexStart += vertexCount
      indexStart += chunk.indices.length
    }
  }

  const meta: GeometryV2Meta = {
    format: 'BIFC2',
    offset: page.offset,
    limit: page.limit,
    total: page.total,
    pending: page.pending,
    hasNormals,
    merged,
    chunks: chunkMetas,
    ...(page.stats === undefined ? {} : { stats: page.stats }),
    ...(options.storey === undefined ? {} : { storey: storeyLabel(options.storey) }),
  }
  const metaBytes = Buffer.from(JSON.stringify(meta), 'utf8')
  const header = Buffer.alloc(IFC_GEOMETRY_HEADER_BYTES)
  header.write(IFC_GEOMETRY_MAGIC_V2, 0, 'latin1')
  header.writeUInt32LE(metaBytes.length, 6)
  header.writeUInt32LE(payload.byteLength, 10)
  const padding = (4 - ((IFC_GEOMETRY_HEADER_BYTES + metaBytes.length) % 4)) % 4
  const body = new Uint8Array(
    IFC_GEOMETRY_HEADER_BYTES + metaBytes.length + padding + payload.byteLength,
  )
  body.set(header, 0)
  body.set(metaBytes, IFC_GEOMETRY_HEADER_BYTES)
  // padding 已经在 new Uint8Array 里是 0，不用显式写。
  body.set(new Uint8Array(payload), IFC_GEOMETRY_HEADER_BYTES + metaBytes.length + padding)

  return {
    body,
    meta,
    headers: {
      'x-bio-ifc-offset': String(page.offset),
      'x-bio-ifc-limit': String(page.limit),
      'x-bio-ifc-total': String(page.total),
      'x-bio-ifc-cached': String(page.total),
      'x-bio-ifc-chunk-count': String(page.chunks.length),
      'x-bio-ifc-pending': page.pending ? 'true' : 'false',
      'x-bio-ifc-elapsed-ms': String(page.elapsedMs ?? 0),
      'x-bio-ifc-geometry-format': 'BIFC2',
      'x-bio-ifc-normals': hasNormals ? '1' : '0',
      'x-bio-ifc-merged': merged ? '1' : '0',
      ...(options.storey === undefined ? {} : { 'x-bio-ifc-storey': storeyLabel(options.storey) }),
      ...partitionHeaders(page.partitions),
    },
  }
}

/** 过滤值 → 线上的稳定标签：`''`（无楼层）写成 `'none'`，其余原样。 */
function storeyLabel(storey: string): string {
  return storey === '' ? 'none' : storey
}

/** 只覆盖视图窗口的字节副本（用于写进合并 payload）。 */
function toUint8(view: Float32Array | Uint32Array): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
}
