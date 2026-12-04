/**
 * BIFC2 合并分页的**纯数据变换**（不 import three、不碰 DOM）。
 *
 * 服务端把一页最多 512 个 chunk 合并成一份 positions + indices；客户端每页
 * 只建 **一个** `BufferGeometry` / `Mesh`。为了拾取与楼层过滤，还需要两张
 * 映射：
 *
 *  1. **面 → 构件**：`faceElement[faceIndex]` 存构件在 `elementIds` 里的下标；
 *     raycast 命中三角形的 `faceIndex` 后 O(1) 找回 elementId。
 *  2. **chunk → 顶点/索引区间**：楼层显隐时可以只把可见 chunk 的索引拷进
 *     过滤后的 index buffer，一个 mesh 仍然够用（不按楼层拆 mesh）。
 *
 * 这些逻辑不依赖 three，所以能在 Node 里用构造出来的 typed array 单测
 * （见 `client/geometry-page.test.js`），也避免把"面号映射对不对"绑在
 * WebGL 上验证。
 */

import { GeometryDecodeError } from './geometry-codec.js'

/** 面号映射里的"未知构件"哨兵（Uint32Array 不能存 -1）。 */
export const UNKNOWN_ELEMENT_INDEX = 0xffffffff

/**
 * 把一个 BIFC2 解码结果整理成渲染/拾取需要的数据。
 *
 * @param {ReturnType<import('./geometry-codec.js').decodeGeometryPage>} page
 * @returns {{
 *   positions: Float32Array,
 *   indices: Uint32Array,
 *   ranges: Array<{ elementId: string, vertexStart: number, vertexCount: number, indexStart: number, indexCount: number, faceStart: number, faceEnd: number, color: readonly [number, number, number] | null }>,
 *   faceElement: Uint32Array,
 *   elementIds: string[],
 *   elementIndex: Map<string, number>,
 * }}
 */
export function buildMergedPage(page) {
  if (page === null || typeof page !== 'object' || page.format !== 'BIFC2') {
    throw new GeometryDecodeError('buildMergedPage 需要 BIFC2 解码结果。')
  }
  const positions = page.positions
  const indices = page.indices
  if (!(positions instanceof Float32Array) || !(indices instanceof Uint32Array)) {
    throw new GeometryDecodeError('BIFC2 页缺少 positions / indices typed array。')
  }
  if (positions.length % 3 !== 0) {
    throw new GeometryDecodeError(`BIFC2 positions 长度 ${positions.length} 不是 3 的倍数。`)
  }
  if (indices.length % 3 !== 0) {
    throw new GeometryDecodeError(`BIFC2 indices 长度 ${indices.length} 不是 3 的倍数（无法按三角形映射）。`)
  }

  const ranges = []
  const elementIds = []
  const elementIndex = new Map()
  const pageStoreyId = typeof page.meta?.storeyId === 'string' ? page.meta.storeyId : undefined
  for (const chunk of page.chunks) {
    const indexStart = chunk.indexStart
    const indexCount = chunk.indexCount
    // 合并页的 chunk 必须从三角形边界开始：否则同一个三角形会跨两个构件，
    // 面号映射只能二选一，拾取结果会"点墙选到梁"。
    if (indexStart % 3 !== 0 || indexCount % 3 !== 0) {
      throw new GeometryDecodeError(
        `BIFC2 chunk ${chunk.elementId} 的索引区间 (${indexStart}, ${indexCount}) 不是三角形边界。`,
      )
    }
    let element = elementIndex.get(chunk.elementId)
    if (element === undefined) {
      element = elementIds.length
      elementIndex.set(chunk.elementId, element)
      elementIds.push(chunk.elementId)
    }
    const storeyId = typeof chunk.storeyId === 'string' ? chunk.storeyId : pageStoreyId
    ranges.push({
      elementId: chunk.elementId,
      vertexStart: chunk.vertexStart,
      vertexCount: chunk.vertexCount,
      indexStart,
      indexCount,
      faceStart: indexStart / 3,
      faceEnd: (indexStart + indexCount) / 3,
      ...(storeyId === undefined ? {} : { storeyId }),
      color: chunk.color ?? null,
    })
  }

  const faceCount = indices.length / 3
  const faceElement = new Uint32Array(faceCount)
  faceElement.fill(UNKNOWN_ELEMENT_INDEX)
  for (const range of ranges) {
    const element = elementIndex.get(range.elementId)
    for (let face = range.faceStart; face < range.faceEnd; face += 1) {
      faceElement[face] = element
    }
  }

  return { positions, indices, ranges, faceElement, elementIds, elementIndex }
}

/**
 * 面号 → elementId。未知/越界面号返回 null（不抛：raycast 可能给出边界值）。
 */
export function elementIdAtFace(mergedPage, faceIndex) {
  if (mergedPage === null || mergedPage === undefined) return null
  const map = mergedPage.faceElement
  if (!Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= map.length) return null
  const element = map[faceIndex]
  if (element === UNKNOWN_ELEMENT_INDEX || element >= mergedPage.elementIds.length) return null
  return mergedPage.elementIds[element]
}

/**
 * 取一个 chunk 的包围盒（世界坐标；几何本身已经是世界坐标 + 米）。
 *
 * provider 在建页时逐 chunk 算一次并缓存：高亮只给一个构件画包围盒，
 * 用缓存是 O(1)，不用每次扫描整页顶点。
 */
export function chunkBounds(positions, vertexStart, vertexCount) {
  if (!(positions instanceof Float32Array)) return null
  const start = vertexStart * 3
  const end = Math.min(positions.length, (vertexStart + vertexCount) * 3)
  if (end <= start) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let offset = start; offset < end; offset += 3) {
    const x = positions[offset]
    const y = positions[offset + 1]
    const z = positions[offset + 2]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  if (!(minX <= maxX)) return null
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/**
 * 楼层/隔离过滤：逐个 chunk 问 `isVisible(elementId)`。
 *
 * 返回 `all`（整页可见，直接复用原始 index）与 `none`（整页隐藏，`mesh.visible`
 * 置 false），只有 `some` 才需要真的拷一份过滤后的 index（见 `buildVisibleIndex`）。
 */
export function selectVisibleChunks(ranges, isVisible) {
  const visible = []
  let all = true
  let any = false
  for (const range of ranges) {
    // 第二个参数把 range 一并给回调：楼层过滤需要 range.storeyId 兜底，
    // 调用方不应再按 elementId 反查（页内 512 chunk 会退化成 O(n²)）。
    const ok = typeof isVisible === 'function' ? isVisible(range.elementId, range) === true : true
    if (ok) {
      visible.push(range)
      any = true
    } else {
      all = false
    }
  }
  return { any, all, visible, none: !any }
}

/** 用可见 chunk 的索引区间拼一份新的 index buffer（三角形顺序保持不变）。 */
export function buildVisibleIndex(indices, visibleRanges) {
  let count = 0
  for (const range of visibleRanges) count += range.indexCount
  const result = new Uint32Array(count)
  let cursor = 0
  for (const range of visibleRanges) {
    result.set(
      indices.subarray(range.indexStart, range.indexStart + range.indexCount),
      cursor,
    )
    cursor += range.indexCount
  }
  return result
}

/**
 * 与 `buildVisibleIndex` 同步收缩的"面 → 构件"映射。
 *
 * 楼层过滤后 raycast 的 `faceIndex` 是**过滤后** index buffer 里的三角形序号；
 * 若仍用原始面号映射，点选会错位到别的构件。这个函数按同一可见区间顺序
 * 重建一份 faceElement，保证 `faceIndex` 与映射始终同源。
 */
export function buildVisibleFaceMap(faceElement, visibleRanges) {
  let count = 0
  for (const range of visibleRanges) count += range.faceEnd - range.faceStart
  const result = new Uint32Array(count)
  let cursor = 0
  for (const range of visibleRanges) {
    result.set(faceElement.subarray(range.faceStart, range.faceEnd), cursor)
    cursor += range.faceEnd - range.faceStart
  }
  return result
}
