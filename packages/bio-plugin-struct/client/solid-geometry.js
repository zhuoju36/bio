/**
 * 体块（solid）的**显示几何**：按单元顶点直接构造三角面与棱边。
 *
 * 为什么不能走框架的 `buildMemberMesh`：框架构件是「轴线 + 二维截面轮廓」
 * 挤出的棱柱，而体块的几何完全由 4 / 8 个顶点给定（tet4 / hex8），
 * `/api/state` 的体块行没有 b/h，也不引用框架截面；硬套框架路径只会得到
 * 空轮廓并被视口当成几何无效跳过。这里不 import three、不碰 DOM，
 * 供视口（网格与框选）和场景层共用，并按顶点顺序生成**朝外**的平面法向，
 * 避免共享顶点把侧面法向平均进相邻面造成暗角。
 *
 * 顶点顺序与 ADR-0030 一致：
 *  - hex8：底面 0-1-2-3（自外法向看逆时针）+ 顶面 4-5-6-7，同名顶点对应；
 *  - tet4：基面 0-1-2（自顶点 3 看逆时针）+ 顶点 3。
 */

/** 是否是可用于画图的有限三维点。 */
function finiteVec3(point) {
  return (
    Array.isArray(point) &&
    point.length >= 3 &&
    Number.isFinite(point[0]) &&
    Number.isFinite(point[1]) &&
    Number.isFinite(point[2])
  )
}

/**
 * 规范化顶点列表：只接受 4 / 8 个有限三维点。
 *
 * @param {unknown} vertices
 * @returns {number[][] | null}
 */
function normalizeVertices(vertices) {
  if (!Array.isArray(vertices)) return null
  if (vertices.length !== 4 && vertices.length !== 8) return null
  if (!vertices.every(finiteVec3)) return null
  return vertices.map((point) => [point[0], point[1], point[2]])
}

/** hex8 的 12 条棱（顶点下标对）。 */
export const HEX8_EDGES = Object.freeze([
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
])

/** tet4 的 6 条棱。 */
export const TET4_EDGES = Object.freeze([
  [0, 1],
  [1, 2],
  [2, 0],
  [0, 3],
  [1, 3],
  [2, 3],
])

/** hex8 的 12 个三角面（朝外绕序）。 */
const HEX8_TRIANGLES = Object.freeze([
  [0, 2, 1],
  [0, 3, 2],
  [4, 5, 6],
  [4, 6, 7],
  [0, 1, 5],
  [0, 5, 4],
  [1, 2, 6],
  [1, 6, 5],
  [2, 3, 7],
  [2, 7, 6],
  [3, 0, 4],
  [3, 4, 7],
])

/** tet4 的 4 个三角面（朝外绕序）。 */
const TET4_TRIANGLES = Object.freeze([
  [0, 2, 1],
  [0, 1, 3],
  [1, 2, 3],
  [2, 0, 3],
])

/** 向量差。 */
function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

/** 叉积。 */
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/** 三棱锥有向体积（顶点顺序反转时为负；以 points[0] 为局部原点避免大坐标抵消）。 */
function signedVolume(points, triangles) {
  const origin = points[0]
  let total = 0
  for (const [a, b, c] of triangles) {
    const pa = sub(points[a], origin)
    const pb = sub(points[b], origin)
    const pc = sub(points[c], origin)
    const bc = cross(pb, pc)
    total += pa[0] * bc[0] + pa[1] * bc[1] + pa[2] * bc[2]
  }
  return total / 6
}

/**
 * 体块的棱边（世界坐标线段端点对），供框选 / 线框叠加使用。
 *
 * @param {unknown} vertices 4 / 8 个三维点
 * @returns {{from: number[], to: number[]}[] | null} 非法顶点返回 `null`
 */
export function solidEdgeSegments(vertices) {
  // 与网格同一条退化判据：退化体块在框选里也不应该以"零长度线段"出现。
  const geometry = solidDisplayGeometry(vertices)
  if (geometry === null) return null
  const edges = []
  for (let index = 0; index < geometry.edgeCount; index += 1) {
    const offset = index * 6
    edges.push({
      from: [geometry.edges[offset], geometry.edges[offset + 1], geometry.edges[offset + 2]],
      to: [
        geometry.edges[offset + 3],
        geometry.edges[offset + 4],
        geometry.edges[offset + 5],
      ],
    })
  }
  return edges
}

/**
 * 体块显示几何：展开的 `positions` / `normals` 与逐棱 `edges`。
 *
 * 顶点顺序合法但整体有向体积为负（旧夹具 / 外部文档反向）时，翻转三角面
 * 绕序后再输出：显示层要保证用户仍能看到外表面，而不是一个从外面全被
 * 剔除的壳。体积为零（共面 / 退化）视为不可显示并返回 `null`。
 *
 * @param {unknown} vertices 4（tet4）或 8（hex8）个三维点
 * @returns {{
 *   kind: 'tet4'|'hex8',
 *   vertexCount: 4|8,
 *   positions: Float32Array,
 *   normals: Float32Array,
 *   edges: Float32Array,
 *   triangleCount: number,
 *   edgeCount: number,
 *   center: number[],
 * } | null}
 */
export function solidDisplayGeometry(vertices) {
  const points = normalizeVertices(vertices)
  if (points === null) return null
  const isHex = points.length === 8
  const sourceTriangles = isHex ? HEX8_TRIANGLES : TET4_TRIANGLES
  const volume = signedVolume(points, sourceTriangles)
  if (!Number.isFinite(volume) || Math.abs(volume) <= 1e-12) return null
  // 反向文档的三角面整体翻面：只翻绕序，不改顶点引用，棱边仍是同一组下标。
  const triangles =
    volume < 0 ? sourceTriangles.map(([a, b, c]) => [a, c, b]) : sourceTriangles
  const positions = new Float32Array(triangles.length * 9)
  const normals = new Float32Array(triangles.length * 9)
  for (let index = 0; index < triangles.length; index += 1) {
    const [a, b, c] = triangles[index]
    const pa = points[a]
    const pb = points[b]
    const pc = points[c]
    const normal = cross(sub(pb, pa), sub(pc, pa))
    const length = Math.hypot(normal[0], normal[1], normal[2])
    if (!(length > 1e-12)) return null
    const unit = [normal[0] / length, normal[1] / length, normal[2] / length]
    const offset = index * 9
    positions.set([pa[0], pa[1], pa[2], pb[0], pb[1], pb[2], pc[0], pc[1], pc[2]], offset)
    for (let corner = 0; corner < 3; corner += 1) {
      normals.set(unit, offset + corner * 3)
    }
  }
  const edgePairs = isHex ? HEX8_EDGES : TET4_EDGES
  const edges = new Float32Array(edgePairs.length * 6)
  edgePairs.forEach(([a, b], index) => {
    edges.set([...points[a], ...points[b]], index * 6)
  })
  const center = [0, 1, 2].map(
    (axis) => points.reduce((sum, point) => sum + point[axis], 0) / points.length,
  )
  return {
    kind: isHex ? 'hex8' : 'tet4',
    vertexCount: points.length,
    positions,
    normals,
    edges,
    triangleCount: triangles.length,
    edgeCount: edgePairs.length,
    center,
  }
}
