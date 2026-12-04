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

import type { IfcGeometryPage } from './service.ts'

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
}

/** 编码结果：body + 少量放得进响应头的分页元数据。 */
export interface EncodedGeometryPage {
  readonly body: Uint8Array
  readonly meta: GeometryPageMeta
  readonly headers: Readonly<Record<string, string>>
}

/**
 * 把一页 chunk 编码成容器。
 *
 * 这里复制字节（`Buffer.concat`）：响应写出前 WASM 侧数组可能被后续请求
 * 复用/释放，直接引用会让"写响应"与"下一次三角化"竞争。M1 的一页最多几百
 * chunk，复制成本远小于一次 WASM 三角化。
 */
export function encodeGeometryPage(page: IfcGeometryPage): EncodedGeometryPage {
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
      'x-bio-ifc-chunk-count': String(page.chunks.length),
      'x-bio-ifc-elapsed-ms': String(page.elapsedMs),
      'x-bio-ifc-generated': page.generated ? 'true' : 'false',
      'x-bio-ifc-geometry-format': 'BIFC1',
    },
  }
}

/** `Float32Array` / `Uint32Array` 的字节视图；只覆盖视图窗口，不复制多余内容。 */
function toBuffer(view: Float32Array | Uint32Array): Buffer {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength)
}
