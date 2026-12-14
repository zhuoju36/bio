/**
 * 多边形网格（三角 / 四边 / N-gon）拓扑解析、线框边提取与面号映射（ADR-0069 M1）。
 *
 * 刻意不 import three、不碰 DOM，供：
 *  - `geo-model.js` 在构建场景数据时解码 `poly` / `quad` CSR 表；
 *  - `geo-viewport.js` 绘制**无三角化对角线干扰**的多边形边界线框与面/边子对象高亮；
 *  - `geo-select.js` 与 `index.js` 将命中三角形精确映射回多边形面索引并传入命令上下文；
 *  - Node 单测直接验证四边网与 N-gon（5/6 边）拾取与边界线准确性。
 */

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0
}

function arrayLength(value) {
  return value !== null && value !== undefined && typeof value.length === 'number'
    ? value.length
    : -1
}

function decodeBase64BytesLocal(encoded) {
  if (typeof encoded !== 'string') return undefined
  if (typeof globalThis.atob === 'function') {
    try {
      const binary = globalThis.atob(encoded)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index)
      }
      return bytes
    } catch {
      return undefined
    }
  }
  if (typeof globalThis.Buffer === 'function') {
    const buffer = globalThis.Buffer.from(encoded, 'base64')
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  }
  return undefined
}

function decodeUint32LELocal(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength % 4 !== 0) return null
  const count = bytes.byteLength / 4
  const out = new Uint32Array(count)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < count; index += 1) {
    out[index] = view.getUint32(index * 4, true)
  }
  return out
}

function decodeFloat32LELocal(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength % 4 !== 0) return null
  const count = bytes.byteLength / 4
  const out = new Float32Array(count)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < count; index += 1) {
    out[index] = view.getFloat32(index * 4, true)
  }
  return out
}

function toUint32Array(value) {
  if (value instanceof Uint32Array) return value
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    const out = new Uint32Array(value.length)
    for (let index = 0; index < value.length; index += 1) {
      const n = Number(value[index])
      if (!Number.isInteger(n) || n < 0) return null
      out[index] = n
    }
    return out
  }
  return null
}

/**
 * 从文档或场景网格定义解码 CSR 多边形面表（优先 `poly`，向后兼容 `quad`）。
 * 接受已解码的 `{faceOffsets, faceVertices}` 或文档 base64 `{faceOffsetsBase64, faceVerticesBase64}`。
 *
 * @param {unknown} def 文档对象、`sceneData` 网格定义或直接的 CSR 对象
 * @returns {{faceOffsets:Uint32Array, faceVertices:Uint32Array, faceCount:number,
 *   triangleFaceCount:number, quadCount:number, nGonCount:number}|null}
 */
export function decodeMeshPolyTopology(def) {
  if (!isRecord(def)) return null
  const raw = isRecord(def.poly) ? def.poly : isRecord(def.quad) ? def.quad : def

  let faceOffsets = null
  let faceVertices = null
  if (raw.faceOffsets !== undefined && raw.faceVertices !== undefined) {
    faceOffsets = toUint32Array(raw.faceOffsets)
    faceVertices = toUint32Array(raw.faceVertices)
  } else if (
    typeof raw.faceOffsetsBase64 === 'string' &&
    typeof raw.faceVerticesBase64 === 'string'
  ) {
    const offsetBytes = decodeBase64BytesLocal(raw.faceOffsetsBase64)
    const vertexBytes = decodeBase64BytesLocal(raw.faceVerticesBase64)
    faceOffsets = offsetBytes === undefined ? null : decodeUint32LELocal(offsetBytes)
    faceVertices = vertexBytes === undefined ? null : decodeUint32LELocal(vertexBytes)
  }
  if (faceOffsets === null || faceVertices === null) return null
  if (faceOffsets.length === 0 || faceOffsets[0] !== 0) return null

  const faceCount = faceOffsets.length - 1
  if (faceOffsets[faceCount] > faceVertices.length) return null

  let triangleFaceCount = 0
  let quadCount = 0
  let nGonCount = 0
  for (let face = 0; face < faceCount; face += 1) {
    const start = faceOffsets[face]
    const end = faceOffsets[face + 1]
    if (end < start || end - start < 3) return null
    const arity = end - start
    if (arity === 3) triangleFaceCount += 1
    else if (arity === 4) quadCount += 1
    else nGonCount += 1
  }

  let cornerNormals = null
  if (raw.cornerNormals instanceof Float32Array) {
    if (raw.cornerNormals.length !== faceVertices.length * 3) return null
    cornerNormals = raw.cornerNormals
  } else if (typeof raw.cornerNormalsBase64 === 'string') {
    const cnBytes = decodeBase64BytesLocal(raw.cornerNormalsBase64)
    const decoded = cnBytes === undefined ? null : decodeFloat32LELocal(cnBytes)
    if (decoded === null || decoded.length !== faceVertices.length * 3) return null
    cornerNormals = decoded
  }

  return {
    faceOffsets,
    faceVertices,
    faceCount,
    triangleFaceCount,
    quadCount,
    nGonCount,
    ...(cornerNormals === null ? {} : { cornerNormals }),
  }
}

/** 存在 `cornerNormals` 时按面角展开渲染顶点/法向缓冲以显示折痕硬边（保持拓扑索引不撕裂）。 */
export function expandPolyRenderBuffers(positions, indices, poly, polyData) {
  const cornerNormals = poly?.cornerNormals
  if (!(cornerNormals instanceof Float32Array) || !isRecord(polyData)) return null
  const triCount = Math.floor(indices.length / 3)
  const outPos = new Float32Array(triCount * 9)
  const outNorm = new Float32Array(triCount * 9)
  const outIdx = new Uint32Array(triCount * 3)

  for (let tri = 0; tri < triCount; tri += 1) {
    const fIdx = polyData.faceOfTriangle[tri]
    const start = poly.faceOffsets[fIdx]
    const end = poly.faceOffsets[fIdx + 1]
    const faceVerts = poly.faceVertices
    for (let cornerIdx = 0; cornerIdx < 3; cornerIdx += 1) {
      const v = indices[tri * 3 + cornerIdx]
      let cnOffset = start
      for (let k = start; k < end; k += 1) {
        if (faceVerts[k] === v) {
          cnOffset = k
          break
        }
      }
      const outVert = tri * 3 + cornerIdx
      outIdx[outVert] = outVert
      outPos[outVert * 3] = positions[v * 3]
      outPos[outVert * 3 + 1] = positions[v * 3 + 1]
      outPos[outVert * 3 + 2] = positions[v * 3 + 2]
      outNorm[outVert * 3] = cornerNormals[cnOffset * 3]
      outNorm[outVert * 3 + 1] = cornerNormals[cnOffset * 3 + 1]
      outNorm[outVert * 3 + 2] = cornerNormals[cnOffset * 3 + 2]
    }
  }
  return { positions: outPos, normals: outNorm, indices: outIdx }
}
export function undirectedEdgeKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

/**
 * 构建多边形网格渲染/拾取派生数据：
 *  - `polyEdges`：仅真实多边形轮廓边，跳过三角剖分内部对角线；
 *  - `faceOfTriangle`：`indices` 中每个三角形所属的原始多边形面号；
 *  - `faceTriangles`：每个多边形面号包含的全部三角形索引（Quad = 2，N-gon = N-2）；
 *  - `faceVerticesByFace`：每个多边形面的有序顶点索引表。
 *
 * @param {ArrayLike<number>} positions 扁平 xyz
 * @param {ArrayLike<number>} indices 三角索引
 * @param {object|null|undefined} poly `decodeMeshPolyTopology` 返回值
 * @param {ArrayLike<number>|null|undefined} [explicitFaceOfTriangle] 可选显式三角→面映射
 */
export function buildPolyMeshData(positions, indices, poly, explicitFaceOfTriangle) {
  const posLen = arrayLength(positions)
  const idxLen = arrayLength(indices)
  if (posLen < 0 || idxLen < 0 || posLen % 3 !== 0 || idxLen % 3 !== 0) return null
  if (!isRecord(poly) || poly.faceOffsets === undefined || poly.faceVertices === undefined) {
    return null
  }
  const { faceOffsets, faceVertices, faceCount } = poly
  if (!isNonNegativeInteger(faceCount) || faceOffsets.length !== faceCount + 1) return null

  const vertexCount = Math.floor(posLen / 3)
  const triangleCount = Math.floor(idxLen / 3)
  const faceVerticesByFace = new Array(faceCount)
  const faceVertexSets = new Array(faceCount)
  const facesOfVertex = Array.from({ length: vertexCount }, () => [])
  const polyEdges = []
  const edgeByKey = new Map()

  for (let face = 0; face < faceCount; face += 1) {
    const start = faceOffsets[face]
    const end = faceOffsets[face + 1]
    if (!isNonNegativeInteger(start) || !isNonNegativeInteger(end) || end - start < 3) {
      return null
    }
    const verts = new Array(end - start)
    const set = new Set()
    for (let offset = 0; offset < end - start; offset += 1) {
      const v = faceVertices[start + offset]
      if (!isNonNegativeInteger(v) || v >= vertexCount) return null
      verts[offset] = v
      set.add(v)
      facesOfVertex[v].push(face)
    }
    faceVerticesByFace[face] = verts
    faceVertexSets[face] = set

    for (let offset = 0; offset < verts.length; offset += 1) {
      const a = verts[offset]
      const b = verts[(offset + 1) % verts.length]
      if (a === b) continue
      const low = a < b ? a : b
      const high = a < b ? b : a
      const key = `${low}:${high}`
      let edge = edgeByKey.get(key)
      if (edge === undefined) {
        edge = {
          index: polyEdges.length,
          a: low,
          b: high,
          count: 1,
          faces: [face],
        }
        edgeByKey.set(key, edge)
        polyEdges.push(edge)
      } else {
        edge.count += 1
        edge.faces.push(face)
      }
    }
  }

  const faceTriangles = Array.from({ length: faceCount }, () => [])
  const faceOfTriangle = new Uint32Array(triangleCount)
  const hasExplicit =
    explicitFaceOfTriangle !== null &&
    explicitFaceOfTriangle !== undefined &&
    typeof explicitFaceOfTriangle.length === 'number' &&
    explicitFaceOfTriangle.length === triangleCount

  let lastFace = 0
  for (let tri = 0; tri < triangleCount; tri += 1) {
    let owner = -1
    if (hasExplicit) {
      const candidate = explicitFaceOfTriangle[tri]
      if (isNonNegativeInteger(candidate) && candidate < faceCount) {
        owner = candidate
      }
    }
    if (owner < 0) {
      const a = indices[tri * 3]
      const b = indices[tri * 3 + 1]
      const c = indices[tri * 3 + 2]
      if (
        isNonNegativeInteger(a) &&
        isNonNegativeInteger(b) &&
        isNonNegativeInteger(c) &&
        a < vertexCount &&
        b < vertexCount &&
        c < vertexCount
      ) {
        if (
          lastFace < faceCount &&
          faceVertexSets[lastFace].has(a) &&
          faceVertexSets[lastFace].has(b) &&
          faceVertexSets[lastFace].has(c)
        ) {
          owner = lastFace
        } else {
          const candidates = facesOfVertex[a]
          for (const face of candidates) {
            if (face >= lastFace && faceVertexSets[face].has(b) && faceVertexSets[face].has(c)) {
              owner = face
              break
            }
          }
          if (owner < 0) {
            for (const face of candidates) {
              if (faceVertexSets[face].has(b) && faceVertexSets[face].has(c)) {
                owner = face
                break
              }
            }
          }
        }
      }
    }
    if (owner < 0) return null
    lastFace = owner
    faceOfTriangle[tri] = owner
    faceTriangles[owner].push(tri)
  }

  return {
    faceCount,
    triangleCount,
    quadCount: poly.quadCount ?? 0,
    nGonCount: poly.nGonCount ?? 0,
    faceOfTriangle,
    faceTriangles,
    faceVerticesByFace,
    polyEdges,
    edgeByKey,
  }
}

/** 一步从网格定义/文档对象解析并构造多边形派生数据；普通纯三角网格返回 null。 */
export function polyTopologyFromMesh(object, positions, indices) {
  if (!isRecord(object)) return null
  const poly = decodeMeshPolyTopology(object)
  if (poly === null) return null
  const polyData = buildPolyMeshData(positions, indices, poly, object.faceOfTriangle)
  if (polyData === null) return null
  return {
    poly,
    polyData,
    faceOfTriangle: polyData.faceOfTriangle,
  }
}

/** 查一条无向边是否为真实多边形边（用于排除内部三角化对角线）。 */
export function polyEdgeByVertices(polyData, a, b) {
  if (!isRecord(polyData) || !(polyData.edgeByKey instanceof Map)) return null
  if (!isNonNegativeInteger(a) || !isNonNegativeInteger(b) || a === b) return null
  return polyData.edgeByKey.get(undirectedEdgeKey(a, b)) ?? null
}

/** 把多边形唯一边界展平为 `Float32Array` 供 `THREE.LineSegments` / `surfaceBatch` 绘制。 */
export function polyEdgePositionsArray(positions, polyEdges) {
  const posLen = arrayLength(positions)
  if (posLen < 0 || !Array.isArray(polyEdges)) return new Float32Array(0)
  const vertexCount = Math.floor(posLen / 3)
  const out = new Float32Array(polyEdges.length * 6)
  let cursor = 0
  for (const edge of polyEdges) {
    if (!isRecord(edge)) continue
    const a = edge.a
    const b = edge.b
    if (!isNonNegativeInteger(a) || !isNonNegativeInteger(b)) continue
    if (a >= vertexCount || b >= vertexCount) continue
    const oa = a * 3
    const ob = b * 3
    out[cursor] = positions[oa]
    out[cursor + 1] = positions[oa + 1]
    out[cursor + 2] = positions[oa + 2]
    out[cursor + 3] = positions[ob]
    out[cursor + 4] = positions[ob + 1]
    out[cursor + 5] = positions[ob + 2]
    cursor += 6
  }
  return cursor === out.length ? out : out.subarray(0, cursor)
}

/**
 * 计算某个多边形面的高亮填充几何与外边界轮廓（无内部分割对角线）。
 *
 * @param {ArrayLike<number>} positions
 * @param {ArrayLike<number>} indices
 * @param {object} polyData
 * @param {number} faceIndex
 * @returns {{positions:number[], boundary:number[], triangleIndices:number[]}|null}
 */
export function polyFaceHighlightBuffers(positions, indices, polyData, faceIndex) {
  const posLen = arrayLength(positions)
  const idxLen = arrayLength(indices)
  if (posLen < 0 || idxLen < 0 || !isRecord(polyData) || !isNonNegativeInteger(faceIndex)) {
    return null
  }
  const vertexCount = Math.floor(posLen / 3)
  const triangleCount = Math.floor(idxLen / 3)
  const tris = polyData.faceTriangles?.[faceIndex]
  const faceVerts = polyData.faceVerticesByFace?.[faceIndex]
  if (!Array.isArray(tris) || tris.length === 0 || !Array.isArray(faceVerts) || faceVerts.length < 3) {
    return null
  }

  const fillPositions = []
  const triangleIndices = []
  for (const tri of tris) {
    if (!isNonNegativeInteger(tri) || tri >= triangleCount) continue
    const ia = indices[tri * 3]
    const ib = indices[tri * 3 + 1]
    const ic = indices[tri * 3 + 2]
    if (ia >= vertexCount || ib >= vertexCount || ic >= vertexCount) continue
    triangleIndices.push(tri)
    fillPositions.push(
      positions[ia * 3],
      positions[ia * 3 + 1],
      positions[ia * 3 + 2],
      positions[ib * 3],
      positions[ib * 3 + 1],
      positions[ib * 3 + 2],
      positions[ic * 3],
      positions[ic * 3 + 1],
      positions[ic * 3 + 2],
    )
  }
  if (fillPositions.length === 0) return null

  const boundary = []
  for (let offset = 0; offset < faceVerts.length; offset += 1) {
    const a = faceVerts[offset]
    const b = faceVerts[(offset + 1) % faceVerts.length]
    if (a >= vertexCount || b >= vertexCount) continue
    boundary.push(
      positions[a * 3],
      positions[a * 3 + 1],
      positions[a * 3 + 2],
      positions[b * 3],
      positions[b * 3 + 1],
      positions[b * 3 + 2],
    )
  }

  return { positions: fillPositions, boundary, triangleIndices }
}
