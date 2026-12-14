/**
 * 多边形网格 M2 编辑算子与单一 undo 补丁规划（ADR-0069 M2）。
 *
 * 与 Rust 内核 `geom-poly::ops` 保持相同拓扑语义：
 *  1. `polyMeshTransformPatch`：变换子对象（顶点/边/面）或整网（含 Gumball 推拉），不撕裂半边连通；
 *  2. `polyMeshExtrudePatch`：面挤出（选区内部共享边保留，外边界生成四边侧壁）；
 *  3. `polyMeshDeletePatch`：删面（保留其余 3..=N 面片与清理孤立顶点）；
 *  4. `polyMeshMergeFacesPatch`：合并相连流形面为单一多边形（非连通/内洞明确拒绝）；
 *  5. `polyMeshJoinPlan`：多网格合并为单一多边形网格（可选焊接容差，1 条 undo）；
 *  6. `polyMeshExplodePlan`：按未焊接折痕或连通壳/逐面炸开（1 条 undo）；
 *  7. `polyMeshWeldPatch` / `polyMeshUnweldPatch`：按角度焊接/拆分折痕法向
 *     （`unweld` 仅写 `poly.cornerNormalsBase64`，绝不复制位置顶点，不撕裂拓扑连通）。
 */

import {
  decodeMeshGeometry,
  decodeMeshPolyGeometry,
  encodeMeshGeometry,
  encodeMeshPolyGeometry,
  findObject,
  isArchDocument,
} from './geo-model.js'
import { buildPolyMeshData } from './geo-mesh-poly.js'
import {
  MESH_EDGE_SUB_SELECTION,
  MESH_FACE_SUB_SELECTION,
  MESH_VERTEX_SUB_SELECTION,
  normalizeSubSelectionList,
} from './geo-subobject.js'

function fail(message, code = 'mesh-poly-edit-invalid') {
  return { ok: false, message, code }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0
}

export function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

export function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

export function add3(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

export function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2])
  return len > 1e-12 && Number.isFinite(len) ? [v[0] / len, v[1] / len, v[2] / len] : null
}

function rotatePoint(p, center, axis, angle) {
  const unit = normalize3(axis)
  if (unit === null || !Number.isFinite(angle)) return null
  const rel = sub3(p, center)
  const s = Math.sin(angle)
  const c = Math.cos(angle)
  const kv = dot3(unit, rel)
  const kxv = cross3(unit, rel)
  return add3(center, [
    rel[0] * c + kxv[0] * s + unit[0] * kv * (1 - c),
    rel[1] * c + kxv[1] * s + unit[1] * kv * (1 - c),
    rel[2] * c + kxv[2] * s + unit[2] * kv * (1 - c),
  ])
}

function applyTransformOp(point, op) {
  if (!isRecord(op)) return null
  if (op.kind === 'move') {
    const d = op.delta
    if (!Array.isArray(d) || d.length < 3 || !d.slice(0, 3).every(Number.isFinite)) return null
    return [point[0] + d[0], point[1] + d[1], point[2] + d[2]]
  }
  if (op.kind === 'rotate') {
    const center = Array.isArray(op.center) && op.center.length >= 3 ? op.center : [0, 0, 0]
    const axis = Array.isArray(op.axis) && op.axis.length >= 3 ? op.axis : [0, 0, 1]
    return rotatePoint(point, center, axis, op.angle)
  }
  if (op.kind === 'scale') {
    const center = Array.isArray(op.center) && op.center.length >= 3 ? op.center : [0, 0, 0]
    const factor = Number(op.factor)
    if (!Number.isFinite(factor) || factor === 0) return null
    if (Array.isArray(op.axis) && op.axis.length >= 3) {
      const axis = normalize3(op.axis)
      if (axis === null) return null
      const rel = sub3(point, center)
      const proj = dot3(rel, axis)
      return add3(center, add3(rel, [axis[0] * proj * (factor - 1), axis[1] * proj * (factor - 1), axis[2] * proj * (factor - 1)]))
    }
    return [
      center[0] + (point[0] - center[0]) * factor,
      center[1] + (point[1] - center[1]) * factor,
      center[2] + (point[2] - center[2]) * factor,
    ]
  }
  return null
}

function pointAt(positions, v) {
  const o = v * 3
  return [positions[o], positions[o + 1], positions[o + 2]]
}

function faceNewellAreaVector(positions, face) {
  let ax = 0
  let ay = 0
  let az = 0
  for (let i = 0; i < face.length; i += 1) {
    const p = pointAt(positions, face[i])
    const q = pointAt(positions, face[(i + 1) % face.length])
    ax += (p[1] - q[1]) * (p[2] + q[2])
    ay += (p[2] - q[2]) * (p[0] + q[0])
    az += (p[0] - q[0]) * (p[1] + q[1])
  }
  return [ax * 0.5, ay * 0.5, az * 0.5]
}

export function faceNewellNormal(positions, face) {
  return normalize3(faceNewellAreaVector(positions, face)) ?? [0, 0, 1]
}

/** 选定最优四边对角线（匹配 geom-poly::tri_cache）。 */
function triangulateQuad(positions, face) {
  const [i0, i1, i2, i3] = face
  const p0 = pointAt(positions, i0)
  const p1 = pointAt(positions, i1)
  const p2 = pointAt(positions, i2)
  const p3 = pointAt(positions, i3)
  const n02a = normalize3(cross3(sub3(p1, p0), sub3(p2, p0)))
  const n02b = normalize3(cross3(sub3(p2, p0), sub3(p3, p0)))
  const n13a = normalize3(cross3(sub3(p2, p1), sub3(p3, p1)))
  const n13b = normalize3(cross3(sub3(p3, p1), sub3(p0, p1)))
  const s02 = n02a && n02b ? dot3(n02a, n02b) : -2
  const s13 = n13a && n13b ? dot3(n13a, n13b) : -2
  if (Math.abs(s02 - s13) > 1e-4) {
    return s02 >= s13 ? [[i0, i1, i2], [i0, i2, i3]] : [[i1, i2, i3], [i1, i3, i0]]
  }
  const d02 = dot3(sub3(p2, p0), sub3(p2, p0))
  const d13 = dot3(sub3(p3, p1), sub3(p3, p1))
  return d02 <= d13 ? [[i0, i1, i2], [i0, i2, i3]] : [[i1, i2, i3], [i1, i3, i0]]
}

/** N-gon（>=5 边）Newell 投影耳切剖分（匹配 geom-poly）。 */
function triangulateNgon(positions, face) {
  const normal = faceNewellNormal(positions, face)
  const ref = Math.abs(normal[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]
  const uAxis = normalize3(cross3(normal, ref)) ?? [1, 0, 0]
  const vAxis = cross3(normal, uAxis)
  const poly2d = face.map((idx) => {
    const p = pointAt(positions, idx)
    return [dot3(p, uAxis), dot3(p, vAxis)]
  })
  const indices = [...face]
  let signed2 = 0
  for (let i = 0; i < poly2d.length; i += 1) {
    const a = poly2d[i]
    const b = poly2d[(i + 1) % poly2d.length]
    signed2 += a[0] * b[1] - b[0] * a[1]
  }
  const orient = signed2 >= 0 ? 1 : -1
  const ptInTri = (p, a, b, c) => {
    const cross2 = (o, x, y) => (x[0] - o[0]) * (y[1] - o[1]) - (x[1] - o[1]) * (y[0] - o[0])
    const s1 = orient * cross2(a, b, p)
    const s2 = orient * cross2(b, c, p)
    const s3 = orient * cross2(c, a, p)
    return s1 >= -1e-10 && s2 >= -1e-10 && s3 >= -1e-10
  }
  const tris = []
  let guard = indices.length * indices.length + 10
  while (indices.length > 3 && guard > 0) {
    guard -= 1
    let clipped = false
    const len = indices.length
    for (let i = 0; i < len; i += 1) {
      const prev = (i + len - 1) % len
      const next = (i + 1) % len
      const a = poly2d[prev]
      const b = poly2d[i]
      const c = poly2d[next]
      const crossZ = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
      if (orient * crossZ <= 1e-12) continue
      let containsOther = false
      for (let k = 0; k < len; k += 1) {
        if (k === prev || k === i || k === next) continue
        if (ptInTri(poly2d[k], a, b, c)) {
          containsOther = true
          break
        }
      }
      if (!containsOther) {
        tris.push([indices[prev], indices[i], indices[next]])
        indices.splice(i, 1)
        poly2d.splice(i, 1)
        clipped = true
        break
      }
    }
    if (!clipped) break
  }
  if (indices.length === 3) {
    tris.push([indices[0], indices[1], indices[2]])
  } else if (indices.length > 3) {
    for (let i = 1; i + 1 < indices.length; i += 1) {
      tris.push([indices[0], indices[i], indices[i + 1]])
    }
  }
  return tris
}

/** 构造统一 `{positions, faces, cornerNormals}`（三角网格自动转为 3-边面表）。 */
export function extractPolyMeshState(object) {
  if (!isRecord(object) || object.kind !== 'mesh') return null
  const geometry = decodeMeshGeometry(object)
  if (geometry === null) return null
  const positions = Array.from({ length: Math.floor(geometry.positions.length / 3) }, (_, v) => [
    geometry.positions[v * 3],
    geometry.positions[v * 3 + 1],
    geometry.positions[v * 3 + 2],
  ])
  const poly = decodeMeshPolyGeometry(object)
  if (poly !== null) {
    const faces = []
    for (let f = 0; f < poly.faceCount; f += 1) {
      const start = poly.faceOffsets[f]
      const end = poly.faceOffsets[f + 1]
      faces.push(Array.from(poly.faceVertices.subarray(start, end)))
    }
    let faceCornerNormals = null
    if (poly.cornerNormals instanceof Float32Array) {
      faceCornerNormals = []
      for (let f = 0; f < poly.faceCount; f += 1) {
        const start = poly.faceOffsets[f]
        const end = poly.faceOffsets[f + 1]
        const cn = []
        for (let c = start; c < end; c += 1) {
          cn.push([poly.cornerNormals[c * 3], poly.cornerNormals[c * 3 + 1], poly.cornerNormals[c * 3 + 2]])
        }
        faceCornerNormals.push(cn)
      }
    }
    return { positions, faces, faceCornerNormals }
  }
  const faces = []
  for (let t = 0; t < Math.floor(geometry.indices.length / 3); t += 1) {
    faces.push([geometry.indices[t * 3], geometry.indices[t * 3 + 1], geometry.indices[t * 3 + 2]])
  }
  return { positions, faces, faceCornerNormals: null }
}

export function buildHalfEdgeMap(faces) {
  const edgeMap = new Map()
  const edgeKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`)
  const vertexFaces = new Map()
  for (let f = 0; f < faces.length; f += 1) {
    const face = faces[f]
    for (let i = 0; i < face.length; i += 1) {
      const u = face[i]
      const v = face[(i + 1) % face.length]
      let vf = vertexFaces.get(u)
      if (vf === undefined) {
        vf = []
        vertexFaces.set(u, vf)
      }
      vf.push(f)
      const key = edgeKey(u, v)
      let refs = edgeMap.get(key)
      if (refs === undefined) {
        refs = []
        edgeMap.set(key, refs)
      }
      refs.push({ face: f, forward: u < v, u, v })
    }
  }
  let boundaryEdges = 0
  let nonManifoldEdges = 0
  let invertedEdges = 0
  for (const refs of edgeMap.values()) {
    if (refs.length === 1) boundaryEdges += 1
    else if (refs.length === 2) {
      if (refs[0].forward === refs[1].forward) invertedEdges += 1
    } else nonManifoldEdges += 1
  }
  const usedVertices = new Set()
  for (const face of faces) {
    for (const v of face) usedVertices.add(v)
  }
  return {
    edgeMap,
    edgeKey,
    vertexFaces,
    stats: {
      usedVertexCount: usedVertices.size,
      faceCount: faces.length,
      edgeCount: edgeMap.size,
      boundaryEdges,
      nonManifoldEdges,
      invertedEdges,
      closed: nonManifoldEdges === 0 && boundaryEdges === 0 && faces.length > 0,
      eulerCharacteristic: usedVertices.size - edgeMap.size + faces.length,
    },
  }
}

/** 紧缩未使用顶点 + 重建 TriCache + 法向 + schema v2 `poly` + 统计摘要。 */
export function buildPolyPatchFromState(positions, faces, faceCornerNormals = null) {
  if (!Array.isArray(faces) || faces.length === 0) {
    return fail('结果网格至少保留 1 个有效面。')
  }
  const used = new Array(positions.length).fill(false)
  for (const face of faces) {
    if (!Array.isArray(face) || face.length < 3) return fail('存在少于 3 个顶点的退化面。')
    const seen = new Set()
    for (const v of face) {
      if (!isNonNegativeInteger(v) || v >= positions.length) return fail(`顶点索引 ${v} 越界。`)
      if (seen.has(v)) return fail(`同一多边形面内存在重复顶点 ${v}。`)
      seen.add(v)
      used[v] = true
    }
  }

  const remap = new Array(positions.length).fill(-1)
  const compactPos = []
  for (let i = 0; i < positions.length; i += 1) {
    if (!used[i]) continue
    const p = positions[i]
    if (!Array.isArray(p) || p.length < 3 || !p.slice(0, 3).every(Number.isFinite)) {
      return fail(`顶点 ${i} 坐标包含非有限数。`)
    }
    remap[i] = compactPos.length
    compactPos.push([p[0], p[1], p[2]])
  }

  const compactFaces = faces.map((face) => face.map((v) => remap[v]))
  const flatPositions = new Float32Array(compactPos.length * 3)
  for (let i = 0; i < compactPos.length; i += 1) {
    flatPositions[i * 3] = compactPos[i][0]
    flatPositions[i * 3 + 1] = compactPos[i][1]
    flatPositions[i * 3 + 2] = compactPos[i][2]
  }

  const triIndices = []
  const offsets = new Uint32Array(compactFaces.length + 1)
  const verts = []
  const cornerNormFlat = faceCornerNormals !== null ? [] : null
  offsets[0] = 0
  let quadCount = 0
  let nGonCount = 0
  for (let f = 0; f < compactFaces.length; f += 1) {
    const face = compactFaces[f]
    if (face.length === 4) quadCount += 1
    else if (face.length >= 5) nGonCount += 1
    for (let c = 0; c < face.length; c += 1) {
      verts.push(face[c])
      if (cornerNormFlat !== null) {
        const cn = faceCornerNormals[f]?.[c] ?? faceNewellNormal(flatPositions, face)
        cornerNormFlat.push(cn[0], cn[1], cn[2])
      }
    }
    offsets[f + 1] = verts.length
    if (face.length === 3) {
      triIndices.push(face[0], face[1], face[2])
    } else if (face.length === 4) {
      for (const t of triangulateQuad(flatPositions, face)) triIndices.push(t[0], t[1], t[2])
    } else {
      for (const t of triangulateNgon(flatPositions, face)) triIndices.push(t[0], t[1], t[2])
    }
  }

  const faceOffsets = offsets
  const faceVertices = Uint32Array.from(verts)
  const indexArray = Uint32Array.from(triIndices)

  // 共享平滑法向（供 MeshDef normalsBase64）。
  const normalArray = new Float32Array(flatPositions.length)
  for (let t = 0; t < Math.floor(indexArray.length / 3); t += 1) {
    const ia = indexArray[t * 3]
    const ib = indexArray[t * 3 + 1]
    const ic = indexArray[t * 3 + 2]
    const a = pointAt(flatPositions, ia)
    const b = pointAt(flatPositions, ib)
    const c = pointAt(flatPositions, ic)
    const cr = cross3(sub3(b, a), sub3(c, a))
    for (const idx of [ia, ib, ic]) {
      normalArray[idx * 3] += cr[0]
      normalArray[idx * 3 + 1] += cr[1]
      normalArray[idx * 3 + 2] += cr[2]
    }
  }
  for (let v = 0; v < compactPos.length; v += 1) {
    const n = normalize3([normalArray[v * 3], normalArray[v * 3 + 1], normalArray[v * 3 + 2]]) ?? [0, 0, 1]
    normalArray[v * 3] = n[0]
    normalArray[v * 3 + 1] = n[1]
    normalArray[v * 3 + 2] = n[2]
  }

  const cornerNormArray = cornerNormFlat !== null ? Float32Array.from(cornerNormFlat) : undefined
  const encodedGeo = encodeMeshGeometry(flatPositions, indexArray, normalArray)
  const encodedPoly = encodeMeshPolyGeometry(faceOffsets, faceVertices, indexArray, cornerNormArray)
  if (encodedGeo === null || encodedPoly === null) return fail('多边形网格编码失败。')

  const he = buildHalfEdgeMap(compactFaces)
  return {
    ok: true,
    patch: {
      vertexCount: encodedGeo.vertexCount,
      triangleCount: encodedGeo.triangleCount,
      positionsBase64: encodedGeo.positionsBase64,
      indicesBase64: encodedGeo.indicesBase64,
      normalsBase64: encodedGeo.normalsBase64,
      poly: encodedPoly,
    },
    stats: {
      vertexCount: compactPos.length,
      faceCount: compactFaces.length,
      triangleCount: Math.floor(indexArray.length / 3),
      quadCount,
      nGonCount,
      hasCornerNormals: cornerNormArray !== undefined,
      topology: he.stats,
    },
  }
}

function selectedFaceIndices(object, selections, facesCount) {
  const list = normalizeSubSelectionList(selections).filter((s) => s.objectId === object.id)
  const faceSet = new Set()
  const geometry = decodeMeshGeometry(object)
  const polyData =
    geometry === null
      ? null
      : buildPolyMeshData(geometry.positions, geometry.indices, decodeMeshPolyGeometry(object), object.faceOfTriangle)
  for (const s of list) {
    if (s.kind !== MESH_FACE_SUB_SELECTION) continue
    let fIdx = s.faceIndex
    if (polyData !== null && s.triangleIndex < polyData.faceOfTriangle.length) {
      fIdx = polyData.faceOfTriangle[s.triangleIndex]
    }
    if (fIdx >= 0 && fIdx < facesCount) faceSet.add(fIdx)
  }
  return [...faceSet].sort((a, b) => a - b)
}

function touchedVerticesFromSelections(object, state, selections) {
  const list = normalizeSubSelectionList(selections).filter((s) => s.objectId === object.id)
  if (list.length === 0) return null
  const touched = new Set()
  const faces = selectedFaceIndices(object, list, state.faces.length)
  for (const f of faces) {
    for (const v of state.faces[f]) touched.add(v)
  }
  for (const s of list) {
    if (s.kind === MESH_VERTEX_SUB_SELECTION && s.vertexIndex < state.positions.length) {
      touched.add(s.vertexIndex)
    } else if (s.kind === MESH_EDGE_SUB_SELECTION) {
      if (isNonNegativeInteger(s.vertexA) && s.vertexA < state.positions.length) touched.add(s.vertexA)
      if (isNonNegativeInteger(s.vertexB) && s.vertexB < state.positions.length) touched.add(s.vertexB)
    }
  }
  return touched
}

/** 计算已选网格子对象的世界空间质心，供 Gumball 定位。 */
export function polyMeshSubObjectCentroid(document, selections) {
  if (!isArchDocument(document)) return fail('几何文档尚未加载。')
  const list = normalizeSubSelectionList(selections)
  if (list.length === 0) return fail('没有选中子对象。')
  const byObject = new Map()
  for (const s of list) {
    const arr = byObject.get(s.objectId) ?? []
    arr.push(s)
    byObject.set(s.objectId, arr)
  }
  let sx = 0
  let sy = 0
  let sz = 0
  let count = 0
  for (const [objectId, rows] of byObject) {
    const object = findObject(document, objectId)
    const state = extractPolyMeshState(object)
    if (state === null) continue
    const verts = touchedVerticesFromSelections(object, state, rows)
    if (verts === null) continue
    for (const v of verts) {
      const p = state.positions[v]
      sx += p[0]
      sy += p[1]
      sz += p[2]
      count += 1
    }
  }
  if (count === 0) return fail('无法定位选中子对象质心。')
  return { ok: true, center: [sx / count, sy / count, sz / count], vertexCount: count }
}

/** M2 算子 1：子对象（顶点/边/面）Gumball / 变换（保持拓扑连通，单条 patch/undo）。 */
export function polyMeshTransformPatch(object, selections, op) {
  const state = extractPolyMeshState(object)
  if (state === null) return fail('多边形网格无法解码。')
  const touched = touchedVerticesFromSelections(object, state, selections)
  if (touched === null || touched.size === 0) return fail('没有属于该网格的可变换子对象。')
  const nextPositions = state.positions.map((p) => [...p])
  for (const v of touched) {
    const transformed = applyTransformOp(nextPositions[v], op)
    if (transformed === null) return fail('变换参数无效。')
    nextPositions[v] = transformed
  }
  let nextCn = state.faceCornerNormals
  if (nextCn !== null) {
    const flatPos = nextPositions.flat()
    nextCn = state.faces.map((face, fIdx) => {
      if (face.some((v) => touched.has(v))) {
        const n = faceNewellNormal(flatPos, face)
        return face.map(() => n)
      }
      return state.faceCornerNormals[fIdx]
    })
  }
  return buildPolyPatchFromState(nextPositions, state.faces, nextCn)
}

/** M2 算子 2：多边形面挤出（选区内部保持共享边，外边界自动生成四边侧壁）。 */
export function polyMeshExtrudePatch(object, selections, options = {}) {
  const state = extractPolyMeshState(object)
  if (state === null) return fail('多边形网格无法解码。')
  const faces = selectedFaceIndices(object, selections, state.faces.length)
  if (faces.length === 0) return fail('请先选中至少一个多边形面再挤出。')
  const selectedSet = new Set(faces)
  const he = buildHalfEdgeMap(state.faces)
  const flatPositions = state.positions.flat()

  let offset = null
  if (Array.isArray(options.vector) && options.vector.length >= 3) {
    const v = options.vector.slice(0, 3)
    if (!v.every(Number.isFinite) || Math.hypot(v[0], v[1], v[2]) <= 1e-12) {
      return fail('挤出位移向量不能为零向量或非有限值。')
    }
    offset = v
  } else {
    const dist = Number(options.distance)
    if (!Number.isFinite(dist) || Math.abs(dist) <= 1e-12) {
      return fail('挤出距离必须为非零有限数。')
    }
    let ax = 0
    let ay = 0
    let az = 0
    for (const f of faces) {
      const av = faceNewellAreaVector(flatPositions, state.faces[f])
      ax += av[0]
      ay += av[1]
      az += av[2]
    }
    const dir = normalize3([ax, ay, az])
    if (dir === null) return fail('选区法向退化，无法自动确定挤出方向。')
    offset = [dir[0] * dist, dir[1] * dist, dir[2] * dist]
  }

  const nextPositions = state.positions.map((p) => [...p])
  const liftedMap = new Map()
  const boundaryEdges = []
  for (const f of faces) {
    const face = state.faces[f]
    for (let i = 0; i < face.length; i += 1) {
      const u = face[i]
      const v = face[(i + 1) % face.length]
      const refs = he.edgeMap.get(he.edgeKey(u, v)) ?? []
      if (refs.length > 2) return fail(`选区边界存在非流形边 (${u}, ${v})，拒绝挤出。`)
      if (!refs.some((r) => r.face !== f && selectedSet.has(r.face))) {
        boundaryEdges.push([u, v])
      }
      if (!liftedMap.has(u)) {
        liftedMap.set(u, nextPositions.length)
        nextPositions.push(add3(nextPositions[u], offset))
      }
    }
  }

  const nextFaces = []
  for (let f = 0; f < state.faces.length; f += 1) {
    const face = state.faces[f]
    nextFaces.push(selectedSet.has(f) ? face.map((v) => liftedMap.get(v)) : [...face])
  }
  for (const [u, v] of boundaryEdges) {
    nextFaces.push([u, v, liftedMap.get(v), liftedMap.get(u)])
  }

  let nextCn = null
  if (state.faceCornerNormals !== null) {
    const flatOut = nextPositions.flat()
    nextCn = nextFaces.map((face) => {
      const n = faceNewellNormal(flatOut, face)
      return face.map(() => n)
    })
  }
  return buildPolyPatchFromState(nextPositions, nextFaces, nextCn)
}

/** M2 算子 3：按多边形面 / 边 / 顶点删除（完整保留其余 N-gon 与 quad 拓扑）。 */
export function polyMeshDeletePatch(object, selections) {
  const state = extractPolyMeshState(object)
  if (state === null) return fail('多边形网格无法解码。')
  const list = normalizeSubSelectionList(selections).filter((s) => s.objectId === object.id)
  if (list.length === 0) return fail(`没有属于网格 ${String(object.id)} 的子对象。`)

  const remove = new Set(selectedFaceIndices(object, list, state.faces.length))
  for (const s of list) {
    if (s.kind === MESH_VERTEX_SUB_SELECTION) {
      if (s.vertexIndex >= state.positions.length) return fail(`顶点 ${s.vertexIndex} 越界。`)
      for (let f = 0; f < state.faces.length; f += 1) {
        if (state.faces[f].includes(s.vertexIndex)) remove.add(f)
      }
    } else if (s.kind === MESH_EDGE_SUB_SELECTION) {
      const a = s.vertexA
      const b = s.vertexB
      if (!isNonNegativeInteger(a) || !isNonNegativeInteger(b)) continue
      for (let f = 0; f < state.faces.length; f += 1) {
        const face = state.faces[f]
        for (let i = 0; i < face.length; i += 1) {
          const u = face[i]
          const v = face[(i + 1) % face.length]
          if ((u === a && v === b) || (u === b && v === a)) remove.add(f)
        }
      }
    }
  }
  if (remove.size === 0) return fail('选中的子对象没有对应可删除的面。')
  if (remove.size >= state.faces.length) {
    return fail(`这会删除全部 ${state.faces.length} 个面，至少保留 1 个面。`)
  }
  const nextFaces = []
  const nextCn = state.faceCornerNormals !== null ? [] : null
  for (let f = 0; f < state.faces.length; f += 1) {
    if (remove.has(f)) continue
    nextFaces.push([...state.faces[f]])
    if (nextCn !== null) nextCn.push(state.faceCornerNormals[f])
  }
  const built = buildPolyPatchFromState(state.positions, nextFaces, nextCn)
  if (!built.ok) return built
  const beforeTriangleCount = Math.floor(
    (decodeMeshGeometry(object)?.indices.length ?? 0) / 3,
  )
  const beforeVertexCount = state.positions.length
  return {
    ...built,
    removedFaces: remove.size,
    removedTriangles: Math.max(0, beforeTriangleCount - built.stats.triangleCount),
    removedVertices: Math.max(0, beforeVertexCount - built.stats.vertexCount),
    beforeTriangleCount,
    beforeVertexCount,
    afterTriangleCount: built.stats.triangleCount,
    afterVertexCount: built.stats.vertexCount,
  }
}

/** M2 算子 4：合并多个相邻流形面为单一多边形。 */
export function polyMeshMergeFacesPatch(object, selections) {
  const state = extractPolyMeshState(object)
  if (state === null) return fail('多边形网格无法解码。')
  const faces = selectedFaceIndices(object, selections, state.faces.length)
  if (faces.length < 2) return fail('合并多边形面至少需要选中 2 个相邻面。')
  const selectedSet = new Set(faces)
  const he = buildHalfEdgeMap(state.faces)

  // BFS 连通性检查
  const visited = new Set([faces[0]])
  const queue = [faces[0]]
  while (queue.length > 0) {
    const cur = queue.shift()
    const face = state.faces[cur]
    for (let i = 0; i < face.length; i += 1) {
      const refs = he.edgeMap.get(he.edgeKey(face[i], face[(i + 1) % face.length])) ?? []
      for (const r of refs) {
        if (selectedSet.has(r.face) && !visited.has(r.face)) {
          visited.add(r.face)
          queue.push(r.face)
        }
      }
    }
  }
  if (visited.size !== faces.length) return fail('选中面不连通，无法合并为单一多边形面。')

  const boundaryNext = new Map()
  let boundaryCount = 0
  for (const f of faces) {
    const face = state.faces[f]
    for (let i = 0; i < face.length; i += 1) {
      const u = face[i]
      const v = face[(i + 1) % face.length]
      const refs = (he.edgeMap.get(he.edgeKey(u, v)) ?? []).filter((r) => selectedSet.has(r.face))
      if (refs.length === 1) {
        const list = boundaryNext.get(u) ?? []
        list.push(v)
        boundaryNext.set(u, list)
        boundaryCount += 1
      } else if (refs.length === 2) {
        if (refs[0].forward === refs[1].forward) return fail('选区内部共享边朝向冲突，无法合并。')
      } else {
        return fail('选区内部存在非流形共享边，无法合并。')
      }
    }
  }
  if (boundaryCount < 3) return fail('选区外边界不足 3 条边，无法合并。')
  for (const [u, nexts] of boundaryNext) {
    if (nexts.length !== 1) return fail(`选区外边界在顶点 ${u} 处分叉，无法合并为简单多边形。`)
  }
  const start = Math.min(...boundaryNext.keys())
  const ring = []
  const seen = new Set()
  let cur = start
  while (true) {
    if (seen.has(cur)) return fail('合并外边界存在自交或内洞，无法合并。')
    seen.add(cur)
    ring.push(cur)
    cur = boundaryNext.get(cur)[0]
    if (cur === start) break
  }
  if (ring.length !== boundaryCount || ring.length < 3) {
    return fail('选中面含多个独立边界环或内洞，无法合并为单一多边形。')
  }

  const nextFaces = []
  const nextCn = state.faceCornerNormals !== null ? [] : null
  const flatPositions = state.positions.flat()
  for (let f = 0; f < state.faces.length; f += 1) {
    if (selectedSet.has(f)) {
      if (f === faces[0]) {
        nextFaces.push(ring)
        if (nextCn !== null) {
          const n = faceNewellNormal(flatPositions, ring)
          nextCn.push(ring.map(() => n))
        }
      }
      continue
    }
    nextFaces.push([...state.faces[f]])
    if (nextCn !== null) nextCn.push(state.faceCornerNormals[f])
  }
  return buildPolyPatchFromState(state.positions, nextFaces, nextCn)
}

function weldTolerancePositions(positions, faces, faceCornerNormals, tolerance) {
  const inv = 1 / Math.max(tolerance, 1e-9)
  const cells = new Map()
  const remap = new Array(positions.length)
  const outPos = []
  const tolSq = tolerance * tolerance
  for (let i = 0; i < positions.length; i += 1) {
    const p = positions[i]
    const gx = Math.round(p[0] * inv)
    const gy = Math.round(p[1] * inv)
    const gz = Math.round(p[2] * inv)
    let matched = -1
    for (let dx = -1; dx <= 1 && matched < 0; dx += 1) {
      for (let dy = -1; dy <= 1 && matched < 0; dy += 1) {
        for (let dz = -1; dz <= 1 && matched < 0; dz += 1) {
          const cands = cells.get(`${gx + dx}:${gy + dy}:${gz + dz}`)
          if (!cands) continue
          for (const cand of cands) {
            const q = outPos[cand]
            const d2 = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2
            if (d2 <= tolSq) {
              matched = cand
              break
            }
          }
        }
      }
    }
    if (matched < 0) {
      matched = outPos.length
      outPos.push([...p])
      const key = `${gx}:${gy}:${gz}`
      const arr = cells.get(key) ?? []
      arr.push(matched)
      cells.set(key, arr)
    }
    remap[i] = matched
  }
  const outFaces = []
  const outCn = faceCornerNormals !== null ? [] : null
  for (let f = 0; f < faces.length; f += 1) {
    const seen = new Set()
    const clean = []
    const cn = []
    for (let c = 0; c < faces[f].length; c += 1) {
      const rv = remap[faces[f][c]]
      if (!seen.has(rv)) {
        seen.add(rv)
        clean.push(rv)
        if (outCn !== null) cn.push(faceCornerNormals[f][c])
      }
    }
    if (clean.length >= 3) {
      outFaces.push(clean)
      if (outCn !== null) outCn.push(cn)
    }
  }
  return { positions: outPos, faces: outFaces, faceCornerNormals: outCn }
}

/** M2 算子 5：合并多个多边形网格为一张复合网格（支持可选顶点焊接容差）。 */
export function polyMeshJoinPlan(document, objectIds, options = {}) {
  if (!isArchDocument(document)) return fail('几何文档尚未加载。')
  if (!Array.isArray(objectIds) || objectIds.length < 2) {
    return fail('合并多边形网格至少需要 2 个网格对象。')
  }
  const states = []
  const layerId = findObject(document, objectIds[0])?.layerId ?? document.currentLayerId
  for (const id of objectIds) {
    const obj = findObject(document, id)
    const state = extractPolyMeshState(obj)
    if (state === null) return fail(`对象 ${id} 不是有效的网格对象。`)
    states.push(state)
  }
  const anyCn = states.some((s) => s.faceCornerNormals !== null)
  let positions = []
  let faces = []
  let faceCornerNormals = anyCn ? [] : null
  for (const s of states) {
    const base = positions.length
    positions.push(...s.positions.map((p) => [...p]))
    const flatPos = s.positions.flat()
    for (let f = 0; f < s.faces.length; f += 1) {
      faces.push(s.faces[f].map((v) => v + base))
      if (faceCornerNormals !== null) {
        if (s.faceCornerNormals !== null) {
          faceCornerNormals.push(s.faceCornerNormals[f])
        } else {
          const n = faceNewellNormal(flatPos, s.faces[f])
          faceCornerNormals.push(s.faces[f].map(() => n))
        }
      }
    }
  }
  const tol = Number(options.weldTolerance ?? 0)
  if (Number.isFinite(tol) && tol > 0) {
    const welded = weldTolerancePositions(positions, faces, faceCornerNormals, tol)
    positions = welded.positions
    faces = welded.faces
    faceCornerNormals = welded.faceCornerNormals
  }
  const built = buildPolyPatchFromState(positions, faces, faceCornerNormals)
  if (!built.ok) return built
  return {
    ok: true,
    createPayload: {
      kind: 'mesh',
      layerId,
      ...built.patch,
      vertexCount: built.stats.vertexCount,
      triangleCount: built.stats.triangleCount,
    },
    deleteIds: [...objectIds],
    stats: built.stats,
  }
}

/** M2 算子 6：按未焊接折痕或连通壳/逐面炸开网格（一次原子创建+删除，一条 undo）。 */
export function polyMeshExplodePlan(object, options = {}) {
  const state = extractPolyMeshState(object)
  if (state === null) return fail('多边形网格无法解码。')
  const fCount = state.faces.length
  if (fCount === 0) return fail('空网格无法炸开。')
  const layerId = object.layerId ?? 'layer-0'
  const groups = []
  if (options.byFaces === true) {
    for (let f = 0; f < fCount; f += 1) groups.push([f])
  } else {
    const he = buildHalfEdgeMap(state.faces)
    const adj = Array.from({ length: fCount }, () => [])
    for (const refs of he.edgeMap.values()) {
      if (refs.length !== 2) continue
      const f0 = refs[0].face
      const f1 = refs[1].face
      if (state.faceCornerNormals !== null) {
        const u = refs[0].u
        const v = refs[0].v
        const nAt = (f, vert) => state.faceCornerNormals[f][state.faces[f].indexOf(vert)]
        const nu0 = nAt(f0, u)
        const nu1 = nAt(f1, u)
        const nv0 = nAt(f0, v)
        const nv1 = nAt(f1, v)
        if (!nu0 || !nu1 || !nv0 || !nv1) continue
        if (dot3(nu0, nu1) <= 1 - 1e-5 || dot3(nv0, nv1) <= 1 - 1e-5) continue
      }
      adj[f0].push(f1)
      adj[f1].push(f0)
    }
    const visited = new Array(fCount).fill(false)
    for (let start = 0; start < fCount; start += 1) {
      if (visited[start]) continue
      visited[start] = true
      const shell = [start]
      const queue = [start]
      while (queue.length > 0) {
        const cur = queue.shift()
        for (const next of adj[cur]) {
          if (!visited[next]) {
            visited[next] = true
            shell.push(next)
            queue.push(next)
          }
        }
      }
      shell.sort((a, b) => a - b)
      groups.push(shell)
    }
    if (groups.length <= 1) {
      return fail('该网格仅含 1 个连续焊接壳体，无法继续炸开（请先 Unweld 或按逐面拆分）。')
    }
  }
  const createPayloads = []
  for (const shell of groups) {
    const subFaces = shell.map((f) => [...state.faces[f]])
    const subCn = state.faceCornerNormals !== null ? shell.map((f) => state.faceCornerNormals[f]) : null
    const built = buildPolyPatchFromState(state.positions, subFaces, subCn)
    if (!built.ok) return built
    createPayloads.push({
      kind: 'mesh',
      layerId,
      ...built.patch,
      vertexCount: built.stats.vertexCount,
      triangleCount: built.stats.triangleCount,
    })
  }
  return { ok: true, createPayloads, deleteId: object.id, count: createPayloads.length }
}

function splitCornerNormalsByAngle(positions, faces, angleDeg, strictLt, forceSome) {
  const flatPositions = positions.flat()
  const faceNormals = faces.map((face) => faceNewellNormal(flatPositions, face))
  const he = buildHalfEdgeMap(faces)
  const faceCornerNormals = faces.map((face) => face.map(() => [0, 0, 1]))
  let hasCrease = false

  for (let v = 0; v < positions.length; v += 1) {
    const incident = he.vertexFaces.get(v)
    if (!incident || incident.length === 0) continue
    const incidentSet = new Set(incident)
    const adj = new Map()
    for (const f of incident) {
      const face = faces[f]
      for (let i = 0; i < face.length; i += 1) {
        const a = face[i]
        const b = face[(i + 1) % face.length]
        if (a !== v && b !== v) continue
        for (const r of he.edgeMap.get(he.edgeKey(a, b)) ?? []) {
          if (r.face !== f && incidentSet.has(r.face)) {
            const angle = Math.acos(Math.max(-1, Math.min(1, dot3(faceNormals[f], faceNormals[r.face])))) * (180 / Math.PI)
            const smooth = strictLt ? angle + 1e-6 < angleDeg : angle <= angleDeg + 1e-6
            if (smooth) {
              const arr = adj.get(f) ?? []
              arr.push(r.face)
              adj.set(f, arr)
            }
          }
        }
      }
    }
    const visited = new Set()
    const groups = []
    for (const startF of incident) {
      if (visited.has(startF)) continue
      visited.add(startF)
      const grp = [startF]
      const queue = [startF]
      while (queue.length > 0) {
        const cur = queue.shift()
        for (const nextF of adj.get(cur) ?? []) {
          if (!visited.has(nextF)) {
            visited.add(nextF)
            grp.push(nextF)
            queue.push(nextF)
          }
        }
      }
      let sx = 0
      let sy = 0
      let sz = 0
      for (const gf of grp) {
        sx += faceNormals[gf][0]
        sy += faceNormals[gf][1]
        sz += faceNormals[gf][2]
      }
      const avg = normalize3([sx, sy, sz]) ?? faceNormals[startF]
      groups.push({ grp, avg })
    }
    if (groups.length > 1) hasCrease = true
    for (const { grp, avg } of groups) {
      for (const f of grp) {
        for (let c = 0; c < faces[f].length; c += 1) {
          if (faces[f][c] === v) faceCornerNormals[f][c] = avg
        }
      }
    }
  }
  return !forceSome && !hasCrease ? null : faceCornerNormals
}

/** M2 算子 7：按容差+二面角阈值焊接（平滑 cornerNormals 或合并重复顶点）。 */
export function polyMeshWeldPatch(object, options = {}) {
  const state = extractPolyMeshState(object)
  if (state === null) return fail('多边形网格无法解码。')
  const angleDeg = options.angleDeg === undefined ? 30 : Number(options.angleDeg)
  const tolerance = options.tolerance === undefined ? 0 : Number(options.tolerance)
  if (!Number.isFinite(angleDeg) || angleDeg < 0 || angleDeg > 180) {
    return fail('weld 角度阈值必须在 [0, 180] 度之间。')
  }
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    return fail('weld 容差必须是非负有限数。')
  }
  const geo =
    tolerance > 0
      ? weldTolerancePositions(state.positions, state.faces, state.faceCornerNormals, tolerance)
      : { positions: state.positions, faces: state.faces }
  const cn = splitCornerNormalsByAngle(geo.positions, geo.faces, angleDeg, false, false)
  return buildPolyPatchFromState(geo.positions, geo.faces, cn)
}

/** M2 算子 8：按角拆开折痕法向（仅更新 `poly.cornerNormalsBase64`，绝不复制位置顶点/撕裂拓扑）。 */
export function polyMeshUnweldPatch(object, options = {}) {
  const state = extractPolyMeshState(object)
  if (state === null) return fail('多边形网格无法解码。')
  const angleDeg = options.angleDeg === undefined ? 30 : Number(options.angleDeg)
  if (!Number.isFinite(angleDeg) || angleDeg < 0 || angleDeg > 180) {
    return fail('unweld 角度阈值必须在 [0, 180] 度之间。')
  }
  const cn = splitCornerNormalsByAngle(state.positions, state.faces, angleDeg, true, true)
  return buildPolyPatchFromState(state.positions, state.faces, cn)
}

/**
 * ADR-0069 M4 多边形网格能力表：与 Rhino 对齐状态及已知边界（唯一数据源）。
 */
export const POLY_MESH_CAPABILITY_TABLE = Object.freeze([
  Object.freeze({
    id: 'poly-schema-v2',
    label: '原生多边形面表（3..=N 边）',
    status: 'ready',
    rhinoEquivalent: 'ON_Mesh m_F + ON_MeshNgonList',
    note: 'CSR faceOffsets/faceVertices + triCacheHash + cornerNormalsBase64',
  }),
  Object.freeze({
    id: 'poly-io-obj-ply-3dm',
    label: 'OBJ/PLY 全多边形与 3dm 三/四边往返',
    status: 'ready',
    rhinoEquivalent: 'Export/Import OBJ / PLY / 3DM',
    note: 'rhino3dm@8.35.0 未暴露 ON_MeshNgonList，3dm n-gon 分组列为 M0b 原生绑定限制',
  }),
  Object.freeze({
    id: 'poly-viewport-pick',
    label: '多边形真边线框与面/边子对象拾取',
    status: 'ready',
    rhinoEquivalent: 'Ctrl+Shift 子对象拾取与高亮',
    note: '跳过三角化对角线，支持面/边/顶点 Gumball 直接推拉',
  }),
  Object.freeze({
    id: 'poly-face-ops',
    label: '面挤出 / 删面 / 合并面',
    status: 'ready',
    rhinoEquivalent: 'ExtrudeMeshFace / Delete / MergeFaces',
    note: '共享边保留、四边侧壁、不产生 T-junction，单条 undo',
  }),
  Object.freeze({
    id: 'poly-edge-cut-ops',
    label: '顶点劈面 / 刀切 / 环切 / 边坍缩',
    status: 'ready',
    rhinoEquivalent: 'SplitMeshEdge / MeshSplit / InsertEdge / CollapseMeshEdge',
    note: '邻面自动升边分裂避免 T-junction；边坍缩检查 Link Condition',
  }),
  Object.freeze({
    id: 'poly-mesh-weld-unweld',
    label: '网格合并 / 炸开 / 按角焊接与拆痕',
    status: 'ready',
    rhinoEquivalent: 'Join / Explode / Weld / Unweld',
    note: 'Unweld 仅写 cornerNormalsBase64，不撕裂拓扑索引',
  }),
  Object.freeze({
    id: 'poly-quadremesh-boolean',
    label: '四边重网格与布尔后置显式四边化',
    status: 'ready',
    rhinoEquivalent: 'QuadRemesh / MeshBoolean*',
    note: '布尔默认输出真实混合网格不隐式重网格；可选显式升级 quadRemesh',
  }),
])

/** 汇总多边形网格能力表为简洁中文说明。 */
export function polyMeshCapabilitySummary() {
  const ready = POLY_MESH_CAPABILITY_TABLE.filter((entry) => entry.status === 'ready').length
  return (
    `多边形网格能力（${ready}/${POLY_MESH_CAPABILITY_TABLE.length} 就绪）：` +
    '支持 3..=N 面表、真边线框与子对象编辑（ExtrudeFace/MergeFaces/SplitFace/KnifeCut/LoopCut/CollapseEdge/Join/Explode/Weld/Unweld）；' +
    '3dm 支持三角/四边往返（n-gon 分组受限于 rhino3dm ON_MeshNgonList，见 M0b）。'
  )
}

