/**
 * 多重曲面子对象（P261）：面 / 边选择、属性与提取 payload 的**纯函数层**。
 *
 * 为什么需要它：P259 的 `polysurface` 把 B-Rep 快照、face/edge 拓扑与显示网格
 * 都存进文档，但 `topology.faces` 只给了面积、`mesh` 只有三角形，二者之间没有
 * 映射。P261 在捕获时补一个逐面 `triangleCount`，本文件用前缀和把 Raycaster
 * 命中的三角形序号还原成 B-Rep 面号；所有函数对畸形文档都只返回 `null`/原因，
 * 不抛异常（坏文档打开时用户要看到"哪里坏了"，不是界面崩掉）。
 *
 * 不 import three / DOM：视口只消费这里的结果，Node 单测能直接断言。
 */

export const POLY_FACE_KIND = 'poly-face'
export const POLY_EDGE_KIND = 'poly-edge'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0
}

function isFiniteVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  )
}

function vec3(value) {
  return [Number(value[0]), Number(value[1]), Number(value[2])]
}

/**
 * 逐面三角形区间：`ranges[i] = {start, end}`（`end` 不含），用 `triangleCount`
 * 前缀和算出。
 *
 * 只有**每一张面**都带合法 `triangleCount` 时才返回 `{ok:true}`；P259 旧对象
 * 没有该字段，面/三角形映射不可用，返回原因让选择层降级（不伪造面号）。
 *
 * @param {object} topology `polysurface.topology`
 * @returns {{ok:true, ranges:{start:number,end:number}[], triangleCount:number}
 *   | {ok:false, reason:string, ranges:[]}}
 */
export function polySurfaceFaceRanges(topology) {
  const faces = isRecord(topology) ? topology.faces : undefined
  if (!Array.isArray(faces) || faces.length === 0) {
    return { ok: false, reason: '多重曲面没有面拓扑，无法按面选择。', ranges: [] }
  }
  const ranges = []
  let cursor = 0
  for (let index = 0; index < faces.length; index += 1) {
    const count = isRecord(faces[index]) ? faces[index].triangleCount : undefined
    if (!isNonNegativeInteger(count)) {
      return {
        ok: false,
        reason:
          '这份多重曲面是 P259 旧对象（拓扑没有逐面 triangleCount），' +
          '面/三角形映射不可用；请重新生成多重曲面后再按面选择。',
        ranges: [],
      }
    }
    ranges.push({ start: cursor, end: cursor + count })
    cursor += count
  }
  return { ok: true, ranges, triangleCount: cursor }
}

/**
 * 三角形序号 → B-Rep 面号（P261）。没有逐面计数时返回 `{mapped:false}` 并保留
 * 三角形序号，与 P200/P240 的网格面回退口径一致。
 *
 * @param {object} topology
 * @param {number} triangleIndex
 * @returns {{faceIndex:number, mapped:boolean}|null}
 */
export function polyFaceFromTriangle(topology, triangleIndex) {
  if (!isNonNegativeInteger(triangleIndex)) return null
  const result = polySurfaceFaceRanges(topology)
  if (result.ok !== true) return { faceIndex: triangleIndex, mapped: false }
  for (let index = 0; index < result.ranges.length; index += 1) {
    const range = result.ranges[index]
    if (triangleIndex < range.start) break
    if (triangleIndex < range.end) return { faceIndex: index, mapped: true }
  }
  return { faceIndex: triangleIndex, mapped: false }
}

/**
 * 一张面的三角形区间；面号越界/旧对象返回 null。
 *
 * @param {object} topology
 * @param {number} faceIndex
 * @returns {{start:number,end:number}|null}
 */
export function polyFaceTriangleRange(topology, faceIndex) {
  if (!isNonNegativeInteger(faceIndex)) return null
  const result = polySurfaceFaceRanges(topology)
  if (result.ok !== true) return null
  return result.ranges[faceIndex] ?? null
}

/** 多重曲面边的折线长度（米，折线近似）；点数不足返回 null。 */
export function polyEdgeLength(points) {
  if (!Array.isArray(points) || points.length < 2) return null
  let length = 0
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]
    const b = points[index]
    if (!isFiniteVec3(a) || !isFiniteVec3(b)) return null
    length += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  }
  return Number.isFinite(length) ? length : null
}

/** 边折线中点（框选/标签定位用）：按弧长取一半，退化成首尾中点时也可用。 */
export function polyEdgeMidpoint(points) {
  if (!Array.isArray(points) || points.length < 2) return null
  const total = polyEdgeLength(points)
  if (total === null) return null
  if (total === 0) {
    const first = points[0]
    return isFiniteVec3(first) ? vec3(first) : null
  }
  let walked = 0
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]
    const b = points[index]
    if (!isFiniteVec3(a) || !isFiniteVec3(b)) return null
    const segment = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
    if (walked + segment >= total / 2) {
      const t = segment === 0 ? 0 : (total / 2 - walked) / segment
      return [
        Number(a[0]) + (Number(b[0]) - Number(a[0])) * t,
        Number(a[1]) + (Number(b[1]) - Number(a[1])) * t,
        Number(a[2]) + (Number(b[2]) - Number(a[2])) * t,
      ]
    }
    walked += segment
  }
  const last = points[points.length - 1]
  return isFiniteVec3(last) ? vec3(last) : null
}

/**
 * 面重心（框选窗口判断用）：该面所有三角形的顶点平均。
 *
 * 用顶点平均而不是面积加权：窗口选择只回答"这个面的代表点是否落在框里"，
 * 顶点平均对细长面同样居中，且不需要逐三角形再算叉积。
 *
 * @param {ArrayLike<number>} positions 扁平 xyz
 * @param {ArrayLike<number>} indices 每 3 个一三角
 * @param {{start:number,end:number}} range
 * @returns {[number,number,number]|null}
 */
export function polyFaceCentroid(positions, indices, range) {
  if (range === null || range === undefined) return null
  if (!isNonNegativeInteger(range.start) || !isNonNegativeInteger(range.end)) return null
  if (range.end <= range.start) return null
  if (positions === null || positions === undefined || typeof positions.length !== 'number') {
    return null
  }
  if (indices === null || indices === undefined || typeof indices.length !== 'number') return null
  const vertexCount = Math.floor(positions.length / 3)
  let count = 0
  let sx = 0
  let sy = 0
  let sz = 0
  const seen = new Set()
  for (let triangle = range.start; triangle < range.end; triangle += 1) {
    const base = triangle * 3
    if (base + 2 >= indices.length) return null
    for (let offset = 0; offset < 3; offset += 1) {
      const vertex = indices[base + offset]
      if (!isNonNegativeInteger(vertex) || vertex >= vertexCount || seen.has(vertex)) continue
      seen.add(vertex)
      sx += Number(positions[vertex * 3])
      sy += Number(positions[vertex * 3 + 1])
      sz += Number(positions[vertex * 3 + 2])
      count += 1
    }
  }
  if (count === 0) return null
  return [sx / count, sy / count, sz / count]
}

/**
 * 面/边的属性（面板用）：直接读文档拓扑，不需要内核。
 *
 * @param {object} object polysurface 文档对象
 * @param {'face'|'edge'} kind
 * @param {number} index
 * @returns {object|null} 失败返回 null（面板显示"—"，不抛）
 */
export function polySurfaceSubObjectProperties(object, kind, index) {
  if (!isRecord(object) || object.kind !== 'polysurface') return null
  if (!isNonNegativeInteger(index)) return null
  const topology = isRecord(object.topology) ? object.topology : null
  if (topology === null) return null
  if (kind === 'face') {
    const faces = Array.isArray(topology.faces) ? topology.faces : []
    const face = faces[index]
    if (!isRecord(face)) return null
    const edges = Array.isArray(topology.edges) ? topology.edges : []
    let adjacentEdges = 0
    for (const edge of edges) {
      if (isRecord(edge) && Array.isArray(edge.faceIndices) && edge.faceIndices.includes(index)) {
        adjacentEdges += 1
      }
    }
    return {
      kind: 'face',
      index,
      area: Number.isFinite(face.area) ? face.area : null,
      triangleCount: isNonNegativeInteger(face.triangleCount) ? face.triangleCount : null,
      adjacentEdges,
      color: faceColorOf(object, index),
    }
  }
  if (kind === 'edge') {
    const edges = Array.isArray(topology.edges) ? topology.edges : []
    const edge = edges[index]
    if (!isRecord(edge) || !Array.isArray(edge.points)) return null
    return {
      kind: 'edge',
      index,
      length: polyEdgeLength(edge.points),
      pointCount: edge.points.length,
      faceIndices: Array.isArray(edge.faceIndices) ? [...edge.faceIndices] : [],
    }
  }
  return null
}

/** 某张面的颜色覆盖（`#RRGGBB`）；没有覆盖返回 null。 */
export function faceColorOf(object, faceIndex) {
  if (!isRecord(object) || !isRecord(object.faceColors)) return null
  const color = object.faceColors[String(faceIndex)]
  return typeof color === 'string' && color !== '' ? color : null
}

/**
 * 把当前子选择按**对象**整理成面号/边号列表（ExtractSrf/Explode/面颜色共用）。
 *
 * @param {object[]} selections 子选择（normalize 之后或原始都行）
 * @returns {{faces:{objectId:string,faceIndex:number}[],
 *   edges:{objectId:string,edgeIndex:number}[],
 *   byObject:{objectId:string,faceIndices:number[],edgeIndices:number[]}[]}}
 */
export function collectPolySurfaceSelectionTarget(selections) {
  const list = Array.isArray(selections) ? selections : []
  const byObject = new Map()
  const faces = []
  const edges = []
  const recordOf = (objectId) => {
    let record = byObject.get(objectId)
    if (record === undefined) {
      record = { objectId, faceIndices: [], edgeIndices: [] }
      byObject.set(objectId, record)
    }
    return record
  }
  for (const selection of list) {
    if (!isRecord(selection) || typeof selection.objectId !== 'string') continue
    if (selection.kind === POLY_FACE_KIND && isNonNegativeInteger(selection.faceIndex)) {
      recordOf(selection.objectId).faceIndices.push(selection.faceIndex)
      faces.push({ objectId: selection.objectId, faceIndex: selection.faceIndex })
    } else if (selection.kind === POLY_EDGE_KIND && isNonNegativeInteger(selection.edgeIndex)) {
      recordOf(selection.objectId).edgeIndices.push(selection.edgeIndex)
      edges.push({ objectId: selection.objectId, edgeIndex: selection.edgeIndex })
    }
  }
  return { faces, edges, byObject: [...byObject.values()] }
}

/**
 * 由「内核单面快照」构造 `polysurface` 创建 payload（P261 ExtractSrf / Explode）。
 *
 * `sourceId` 为空串表示**不记录来源**（Explode 要在同一事务里删除原对象，
 * `sources` 引用会被删除保护拦住）；非空时记进 sources，删除保护仍生效。
 *
 * 做的是形状复核，不是几何校验：真正的校验在服务端写闸门。返回 `ok:false`
 * 时给可操作原因，调用方**零写入**。
 *
 * @param {string} sourceId 来源多重曲面 id（空串 = 不记录）
 * @param {object} snapshot `/api/solid/brep/extract-face` 的响应
 * @returns {{ok:true,payload:object}|{ok:false,message:string}}
 */
export function buildExtractedPolySurfacePayload(sourceId, snapshot) {
  if (typeof sourceId !== 'string') {
    return { ok: false, message: '提取面需要来源多重曲面 id（或空串表示不记录来源）。' }
  }
  if (!isRecord(snapshot)) {
    return { ok: false, message: '提取面需要内核快照（brepBase64/topology/mesh）。' }
  }
  if (typeof snapshot.brepBase64 !== 'string' || snapshot.brepBase64 === '') {
    return { ok: false, message: '内核快照缺少 brepBase64；无法写入精确 B-Rep。' }
  }
  if (!isRecord(snapshot.topology) || !Array.isArray(snapshot.topology.faces)) {
    return { ok: false, message: '内核快照缺少 topology.faces。' }
  }
  if (!isRecord(snapshot.mesh) || typeof snapshot.mesh.positionsBase64 !== 'string') {
    return { ok: false, message: '内核快照缺少显示网格（mesh.positionsBase64）。' }
  }
  if (typeof snapshot.area !== 'number' || !Number.isFinite(snapshot.area)) {
    return { ok: false, message: '内核快照缺少有限面积 area。' }
  }
  if (!isRecord(snapshot.bounds) || !Array.isArray(snapshot.bounds.min)) {
    return { ok: false, message: '内核快照缺少包围盒 bounds。' }
  }
  return {
    ok: true,
    payload: {
      kind: 'polysurface',
      sources: sourceId === '' ? [] : [sourceId],
      brepBase64: snapshot.brepBase64,
      topology: snapshot.topology,
      mesh: snapshot.mesh,
      area: snapshot.area,
      bounds: snapshot.bounds,
      valid: snapshot.valid === true,
    },
  }
}

/**
 * 面颜色整表更新（P261）：在现有覆盖表上为选中面写颜色，`color:null` 删除覆盖。
 *
 * 纯函数，返回新对象；调用方把结果作为 `faceColors` patch 发出（服务端整表替换）。
 * 面号非法/颜色非 `#RRGGBB` 时保持原表并返回 `{ok:false}`。
 *
 * @param {Record<string,string>|undefined} current
 * @param {number[]} faceIndices
 * @param {string|null} color
 * @returns {{ok:true,faceColors:Record<string,string>}|{ok:false,message:string}}
 */
export function applyFaceColors(current, faceIndices, color) {
  if (!Array.isArray(faceIndices) || faceIndices.length === 0) {
    return { ok: false, message: '先选择至少一张面。' }
  }
  if (color !== null && (typeof color !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(color))) {
    return { ok: false, message: '颜色必须是 #RRGGBB。' }
  }
  const next = {}
  if (isRecord(current)) {
    for (const [key, value] of Object.entries(current)) {
      if (typeof value === 'string') next[key] = value
    }
  }
  for (const faceIndex of faceIndices) {
    if (!isNonNegativeInteger(faceIndex)) {
      return { ok: false, message: `面号 ${String(faceIndex)} 非法。` }
    }
    if (color === null) delete next[String(faceIndex)]
    else next[String(faceIndex)] = color.toUpperCase()
  }
  return { ok: true, faceColors: next }
}
