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

/** 文档快照 `{codec, dataBase64}` 的形状复核（没有 codec 不猜）。 */
function isBrepSnapshot(value) {
  return (
    isRecord(value) &&
    typeof value.codec === 'string' &&
    value.codec !== '' &&
    typeof value.dataBase64 === 'string' &&
    value.dataBase64 !== ''
  )
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0
}

/** 类数组判定（坏文档里的 points 可能不是数组，只报原因不抛）。 */
function isArrayLike(value) {
  return Array.isArray(value) || (value !== null && typeof value === 'object' && typeof value.length === 'number')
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
/**
 * 文档边号 → 原生 sidecar 的**几何边选择器**（P269/P305 共用）。
 *
 * 文档 `topology.edges` 由显示内核导出，可能把一条几何边按相邻面重复成两条；
 * sidecar 的唯一边表（`TopExp::MapShapes`）用文档边号会错位。这里把选中边的
 * 首/中/尾点打包成选择器，让 sidecar 在本地形状上匹配（容差 0.02 m，对应
 * 文档边折线的 1 cm 左右弦高）。
 *
 * @returns {{ok: true, selectors: {points: number[][], tolerance: number}[]}
 *   | {ok: false, message: string}}
 */
export function buildPolyEdgeSelectors(object, edgeIndices) {
  const edges = Array.isArray(object?.topology?.edges) ? object.topology.edges : []
  const selectors = []
  for (const edgeIndex of edgeIndices) {
    const edge = edges[edgeIndex]
    const points = Array.isArray(edge?.points) ? edge.points : []
    if (points.length < 2) {
      return {
        ok: false,
        message:
          `边 ${String(edgeIndex)} 缺少折线端点，无法在原生侧定位；` +
          '请刷新/重建该多重曲面后再试。',
      }
    }
    const sample = (index) => {
      const point = points[index]
      return [point[0], point[1], point[2]]
    }
    const selectorPoints = [sample(0)]
    if (points.length > 2) selectorPoints.push(sample(Math.floor(points.length / 2)))
    selectorPoints.push(sample(points.length - 1))
    selectors.push({ points: selectorPoints, tolerance: 0.02 })
  }
  return { ok: true, selectors }
}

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
 * P266：第三个参数可把这次操作记进 `editHistory`（`op` + `faces`）。Explode 的
 * 结果 `sources` 为空（同事务删原对象），历史靠 `editHistory` 保留——这是对
 * P261"炸开后来源历史丢失"的修正。
 *
 * @param {string} sourceId 来源多重曲面 id（空串 = 不记录）
 * @param {object} snapshot `/api/solid/brep/extract-face` 的响应
 * @param {{op?: 'extract'|'explode'|'split', faces?: number[],
 *   historySourceId?: string}} [edit] `historySourceId` 用于 Explode：结果不带
 *   `sources`（同事务删原对象），但溯源仍要指向被炸开的对象。
 * @returns {{ok:true,payload:object}|{ok:false,message:string}}
 */
export function buildExtractedPolySurfacePayload(sourceId, snapshot, edit) {
  if (typeof sourceId !== 'string') {
    return { ok: false, message: '提取面需要来源多重曲面 id（或空串表示不记录来源）。' }
  }
  if (!isRecord(snapshot)) {
    return { ok: false, message: '提取面需要内核快照（brep/topology/mesh）。' }
  }
  if (!isBrepSnapshot(snapshot.brep)) {
    return { ok: false, message: '内核快照缺少 brep{codec, dataBase64}；无法写入精确 B-Rep。' }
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
  const editHistory = []
  if (isRecord(edit)) {
    const editSource =
      typeof edit.historySourceId === 'string' && edit.historySourceId !== ''
        ? edit.historySourceId
        : sourceId
    if (editSource !== '') {
      const op = typeof edit.op === 'string' && edit.op !== '' ? edit.op : 'extract'
      const faces = sanitizeFaceIndices(edit.faces, Number.MAX_SAFE_INTEGER).faceIndices
      editHistory.push(faces.length === 0 ? { op, sourceId: editSource } : { op, sourceId: editSource, faces })
    }
  }
  return {
    ok: true,
    payload: {
      kind: 'polysurface',
      sources: sourceId === '' ? [] : [sourceId],
      brep: snapshot.brep,
      topology: snapshot.topology,
      mesh: snapshot.mesh,
      area: snapshot.area,
      bounds: snapshot.bounds,
      valid: snapshot.valid === true,
      ...(editHistory.length === 0 ? {} : { editHistory }),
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

/* ───────────────────── P266 面级 Split / 重建 ───────────────────── */

/** 分割命令的两种输入模式（面 / 边）。 */
export const POLY_SPLIT_MODES = Object.freeze(['face', 'edge'])

/**
 * 面拓扑形状复核：`faces` 与 `edges[].faceIndices` 都要能读。
 *
 * 返回面数 / 边数而不是抛异常：坏文档（缺 topology）只得到可操作原因。
 */
export function polySurfaceTopologyShape(object) {
  if (!isRecord(object) || object.kind !== 'polysurface') {
    return { ok: false, reason: '选中的对象不是多重曲面。' }
  }
  const topology = object.topology
  if (!isRecord(topology) || !Array.isArray(topology.faces) || topology.faces.length === 0) {
    return { ok: false, reason: `多重曲面 ${object.id} 没有面拓扑，无法做面级编辑。` }
  }
  const edges = Array.isArray(topology.edges) ? topology.edges : []
  return { ok: true, faceCount: topology.faces.length, edges }
}

/** 面号列表 → 去重升序的合法面号（越界项丢弃并记录）。 */
function sanitizeFaceIndices(value, faceCount) {
  const seen = new Set()
  const faceIndices = []
  const rejected = []
  const list = Array.isArray(value) ? value : []
  for (const item of list) {
    if (!isNonNegativeInteger(item) || item >= faceCount) {
      rejected.push(item)
      continue
    }
    if (seen.has(item)) continue
    seen.add(item)
    faceIndices.push(item)
  }
  faceIndices.sort((left, right) => left - right)
  return { faceIndices, rejected }
}

/**
 * **按面**分割的分组：选中面一组、其余面一组（P266 Split）。
 *
 * 拒绝条件是"分割没有意义"而不是"参数错"：
 *  - 选中 0 张面 → 没有切割输入；
 *  - 选中全部面 → 结果只剩一个对象（等于没分割），Rhino 同样拒绝；
 *  越界面号会被丢弃并把数量报给调用方（不静默当成合法面号）。
 *
 * @param {object} object `polysurface` 文档对象
 * @param {number[]} faceIndices 选中的面号（0 基）
 * @returns {{ok:true, groups:{faceIndices:number[]}[], rejected:number[]}
 *   | {ok:false, message:string}}
 */
export function splitFaceGroupsByFace(object, faceIndices) {
  const shape = polySurfaceTopologyShape(object)
  if (shape.ok !== true) return { ok: false, message: shape.reason }
  const { faceIndices: selected, rejected } = sanitizeFaceIndices(faceIndices, shape.faceCount)
  if (selected.length === 0) {
    return {
      ok: false,
      message:
        rejected.length > 0
          ? `选中的面号都越界（面数 ${shape.faceCount}），请重新选面。`
          : '先选中至少 1 张面再分割。',
    }
  }
  if (selected.length >= shape.faceCount) {
    return {
      ok: false,
      message: `选中的面覆盖了全部 ${shape.faceCount} 张面，分割后只剩一个对象；请少选几张面。`,
    }
  }
  const selectedSet = new Set(selected)
  const rest = []
  for (let index = 0; index < shape.faceCount; index += 1) {
    if (!selectedSet.has(index)) rest.push(index)
  }
  return {
    ok: true,
    groups: [{ faceIndices: selected }, { faceIndices: rest }],
    rejected,
  }
}

/**
 * **按边**分割的分组：把选中的边当作"剪开"，取面邻接图的连通分量。
 *
 * 语义与 Rhino 在接缝/共边处 Split 一致：一条边被"剪开"后，它两侧的面不再
 * 连通，于是各自落进不同块。实现只用文档里的 `topology.edges[].faceIndices`，
 * 不调内核（几何在写文档时才由内核缝合）。
 *
 * 边界情况（如实）：
 *  - 边只相邻 1 张面（开放边界/悬边）：剪它不改变连通性，仍被接受但不会分组；
 *  - 边相邻 >2 张面（非流形）：把它的所有相邻面两两断开，分量按并查集合并；
 *  - **同一几何边的重复拓扑边一起剪**：OCCT 逐面导出边，两条面共享的同一条
 *    几何边可能落成两条 `TopoDS_Edge`（各面一条，端点相同）。只剪其中一条时
 *    两张面仍由另一条连通；用户点的是**一条看得见的边**，所以按端点对把
 *    等价边全部算作剪开；
 *  - 选中边号越界的项被丢弃并回传；
 *  - 分量只有 1 个 → 这些边没有切开对象，拒绝（否则"分割"会产出一个与
 *    原对象完全相同的对象，静默数据重复）。
 *
 * @param {object} object
 * @param {number[]} edgeIndices
 * @returns {{ok:true, groups:{faceIndices:number[]}[], rejected:number[]}
 *   | {ok:false, message:string}}
 */
export function splitFaceGroupsByEdges(object, edgeIndices) {
  const shape = polySurfaceTopologyShape(object)
  if (shape.ok !== true) return { ok: false, message: shape.reason }
  const edges = shape.edges
  const seen = new Set()
  const cut = []
  const rejected = []
  for (const item of Array.isArray(edgeIndices) ? edgeIndices : []) {
    if (!isNonNegativeInteger(item) || item >= edges.length) {
      rejected.push(item)
      continue
    }
    if (seen.has(item)) continue
    seen.add(item)
    cut.push(item)
  }
  if (cut.length === 0) {
    return {
      ok: false,
      message:
        rejected.length > 0
          ? `选中的边号都越界（边数 ${edges.length}），请重新选边。`
          : '先选中至少 1 条边再分割。',
    }
  }
  // 并查集：按边把相邻面连起来；被剪的边不连。
  const parent = new Array(shape.faceCount)
  for (let index = 0; index < shape.faceCount; index += 1) parent[index] = index
  const find = (node) => {
    let current = node
    while (parent[current] !== current) current = parent[current]
    let walk = node
    while (parent[walk] !== walk) {
      const next = parent[walk]
      parent[walk] = current
      walk = next
    }
    return current
  }
  const union = (left, right) => {
    const a = find(left)
    const b = find(right)
    if (a !== b) parent[b] = a
  }
  /**
   * 边的几何键：首末点在 1e-6 m 精度下的无序对。
   *
   * 只为识别"同一条几何边的重复拓扑边"（见函数注释）；不参与分组本身，
   * 因此极端共享端点（同位置的独立边）最多导致多剪一条边，不会伪造结果。
   */
  const geometryKeyOf = (edge) => {
    const points = isRecord(edge) ? edge.points : undefined
    if (!Array.isArray(points) || points.length < 2) return null
    const start = points[0]
    const end = points[points.length - 1]
    const format = (point) => {
      if (!isArrayLike(point) || point.length < 3) return null
      const parts = []
      for (let axis = 0; axis < 3; axis += 1) {
        const value = Number(point[axis])
        if (!Number.isFinite(value)) return null
        parts.push(value.toFixed(6))
      }
      return parts.join(',')
    }
    const a = format(start)
    const b = format(end)
    if (a === null || b === null) return null
    return a <= b ? `${a}|${b}` : `${b}|${a}`
  }
  const cutSet = new Set(cut)
  const cutKeys = new Set()
  for (const edgeIndex of cut) {
    const key = geometryKeyOf(edges[edgeIndex])
    if (key !== null) cutKeys.add(key)
  }
  if (cutKeys.size > 0) {
    for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
      const key = geometryKeyOf(edges[edgeIndex])
      if (key !== null && cutKeys.has(key)) cutSet.add(edgeIndex)
    }
  }
  for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
    if (cutSet.has(edgeIndex)) continue
    const edge = edges[edgeIndex]
    const faceIndices = isRecord(edge) && Array.isArray(edge.faceIndices) ? edge.faceIndices : []
    const valid = []
    for (const faceIndex of faceIndices) {
      if (isNonNegativeInteger(faceIndex) && faceIndex < shape.faceCount) valid.push(faceIndex)
    }
    for (let index = 1; index < valid.length; index += 1) union(valid[0], valid[index])
  }
  const buckets = new Map()
  for (let faceIndex = 0; faceIndex < shape.faceCount; faceIndex += 1) {
    const root = find(faceIndex)
    let bucket = buckets.get(root)
    if (bucket === undefined) {
      bucket = []
      buckets.set(root, bucket)
    }
    bucket.push(faceIndex)
  }
  const groups = [...buckets.values()].map((faceIndices) => ({ faceIndices }))
  if (groups.length < 2) {
    return {
      ok: false,
      message:
        `选中的 ${cut.length} 条边没有把对象分成两块（面仍在同一连通分量里）；` +
        '请选真正分隔面组的边（接缝/内环边）。',
    }
  }
  // 分组顺序稳定：按最小面号排序，界面上的结果顺序不随 Map 迭代变化。
  groups.sort((left, right) => left.faceIndices[0] - right.faceIndices[0])
  return { ok: true, groups, rejected }
}

/**
 * 由内核分割快照构造 `polysurface` 创建 payload（P266 Split）。
 *
 * 与 P261 ExtractSrf 的 payload 的差别是**记 editHistory 而不是 sources**：
 * 分割/炸开要在同一事务里删除原对象，`sources` 会触发删除保护（409），而
 * `editHistory` 只是溯源记录（见 bio-geo 的 `GeoPolySurfaceEditStep`）。
 *
 * @param {{sourceId:string, op:'split'|'extract'|'explode'}} options
 * @param {number[]} faceIndices 本块来自来源的哪几张面
 * @param {object} snapshot `/split` 响应里的一份快照
 * @returns {{ok:true,payload:object}|{ok:false,message:string}}
 */
export function buildSplitPolySurfacePayload(options, faceIndices, snapshot) {
  const sourceId = isRecord(options) && typeof options.sourceId === 'string' ? options.sourceId : ''
  const op = isRecord(options) && typeof options.op === 'string' ? options.op : 'split'
  if (sourceId === '') {
    return { ok: false, message: '分割结果需要来源多重曲面 id（用于面级编辑溯源）。' }
  }
  if (!isRecord(snapshot)) {
    return { ok: false, message: '分割需要内核快照（brep/topology/mesh）。' }
  }
  if (!isBrepSnapshot(snapshot.brep)) {
    return { ok: false, message: '内核快照缺少 brep{codec, dataBase64}；无法写入精确 B-Rep。' }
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
  const faces = sanitizeFaceIndices(faceIndices, Number.MAX_SAFE_INTEGER).faceIndices
  return {
    ok: true,
    payload: {
      kind: 'polysurface',
      sources: [],
      brep: snapshot.brep,
      topology: snapshot.topology,
      mesh: snapshot.mesh,
      area: snapshot.area,
      bounds: snapshot.bounds,
      valid: snapshot.valid === true,
      editHistory: [{ op, sourceId, faces }],
    },
  }
}

/**
 * 重建前的一致性复核：内核快照与文档对象是否"同一份几何"（P266 Rebuild）。
 *
 * 重建是**刷新**而不是改设计：面数变了说明 B-Rep 被别处改过（或字节损坏），
 * 直接覆盖会让用户的面颜色/溯源对不上。这里把面数变化报出来由命令层决定
 * 是否继续（当前策略：面数变化时照常重建但明确提示；面积必须有限）。
 *
 * @param {object} object 现有文档对象
 * @param {object} snapshot 内核快照
 * @returns {{ok:true, previousFaceCount:number, nextFaceCount:number,
 *   previousArea:number, nextArea:number, faceCountChanged:boolean}
 *   | {ok:false, message:string}}
 */
export function checkPolySurfaceRebuild(object, snapshot) {
  if (!isRecord(object) || object.kind !== 'polysurface') {
    return { ok: false, message: '重建多面体需要 1 个多重曲面。' }
  }
  if (!isRecord(snapshot)) {
    return { ok: false, message: '重建需要内核快照（brep/topology/mesh）。' }
  }
  if (!isBrepSnapshot(snapshot.brep)) {
    return { ok: false, message: '内核快照缺少 brep{codec, dataBase64}；无法保存精确 B-Rep。' }
  }
  if (!isRecord(snapshot.topology) || !Array.isArray(snapshot.topology.faces)) {
    return { ok: false, message: '内核快照缺少 topology.faces。' }
  }
  if (typeof snapshot.area !== 'number' || !Number.isFinite(snapshot.area)) {
    return { ok: false, message: '内核快照缺少有限面积 area。' }
  }
  const previousFaceCount = Array.isArray(object.topology?.faces) ? object.topology.faces.length : 0
  const nextFaceCount = snapshot.topology.faces.length
  return {
    ok: true,
    previousFaceCount,
    nextFaceCount,
    previousArea: typeof object.area === 'number' ? object.area : 0,
    nextArea: snapshot.area,
    faceCountChanged: previousFaceCount !== nextFaceCount,
  }
}
