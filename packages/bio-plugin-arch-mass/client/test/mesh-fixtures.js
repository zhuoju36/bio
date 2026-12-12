/**
 * 切片测试用的解析几何网格夹具（不是测试文件本身；文件名不以 `.test.js`
 * 结尾，`node --test client/test/*.test.js` 不会直接执行它）。
 *
 * 所有体块都是**外向绕序**（CCW 为正面，法向朝外），单位 mm、Z-up：
 * 切片内核靠三角形绕序给线段定向，绕序一错，面积符号就会错。
 */

/** 由顶点表 + 凸多边形面表（扇形三角化）构造索引网格。 */
function build(vertices, faces) {
  const positions = []
  for (const vertex of vertices) positions.push(vertex[0], vertex[1], vertex[2])
  const indices = []
  for (const face of faces) {
    for (let i = 1; i < face.length - 1; i += 1) {
      indices.push(face[0], face[i], face[i + 1])
    }
  }
  return { positions: new Float64Array(positions), indices: new Uint32Array(indices) }
}

/**
 * 轴对齐长方体（默认 10000 × 10000 × 6000，底面 z=0）。
 * 每个面 2 个三角形；外向绕序见各面注释。
 */
export function boxMesh({ x0 = 0, y0 = 0, z0 = 0, x1 = 10000, y1 = 10000, z1 = 6000 } = {}) {
  const vertices = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ]
  const faces = [
    [0, 3, 2, 1], // 底 −Z
    [4, 5, 6, 7], // 顶 +Z
    [0, 1, 5, 4], // 前 −Y
    [1, 2, 6, 5], // 右 +X
    [2, 3, 7, 6], // 后 +Y
    [3, 0, 4, 7], // 左 −X
  ]
  return build(vertices, faces)
}

/** 合并多个网格（各自索引平移到自己的顶点段）。 */
export function mergeMeshes(...meshes) {
  let vertexCount = 0
  let indexCount = 0
  for (const mesh of meshes) {
    vertexCount += mesh.positions.length / 3
    indexCount += mesh.indices.length
  }
  const positions = new Float64Array(vertexCount * 3)
  const indices = new Uint32Array(indexCount)
  let vertexOffset = 0
  let indexOffset = 0
  for (const mesh of meshes) {
    positions.set(mesh.positions, vertexOffset * 3)
    for (let i = 0; i < mesh.indices.length; i += 1) {
      indices[indexOffset + i] = mesh.indices[i] + vertexOffset
    }
    vertexOffset += mesh.positions.length / 3
    indexOffset += mesh.indices.length
  }
  return { positions, indices }
}

/**
 * 阶梯体：下部 10000 × 10000（z 0–3000），上部 5000 × 5000 居中（z 3000–6000）。
 *
 * 截面：z=1500 → 10000² = **100 m²**；z=4500 → 5000² = **25 m²**。
 */
export function steppedMesh() {
  return mergeMeshes(
    boxMesh({ x0: 0, y0: 0, z0: 0, x1: 10000, y1: 10000, z1: 3000 }),
    boxMesh({ x0: 2500, y0: 2500, z0: 3000, x1: 7500, y1: 7500, z1: 6000 }),
  )
}

/**
 * 三级退台：10000² → 7000² → 4000²，每级 3000 mm 高（z 0–9000）。
 *
 * 层中截面：100 m² / 49 m² / 16 m²。
 */
export function tieredMesh() {
  return mergeMeshes(
    boxMesh({ x0: 0, y0: 0, z0: 0, x1: 10000, y1: 10000, z1: 3000 }),
    boxMesh({ x0: 1500, y0: 1500, z0: 3000, x1: 8500, y1: 8500, z1: 6000 }),
    boxMesh({ x0: 3000, y0: 3000, z0: 6000, x1: 7000, y1: 7000, z1: 9000 }),
  )
}

/**
 * 斜切顶楔形（三角柱）：沿 Y 拉伸，XZ 断面为梯形——底边 x 0–10000
 * （z=0），顶边 x 0–4000（z=6000），Y 方向 0–10000。
 *
 * 解析式：`x_max(z) = 10000 − z`（mm）。截面面积
 * `A(z) = (10000 − z) × 10000` mm²：
 *
 * - z=0    → 1.0e8 mm² = **100 m²**
 * - z=1500 → 8.5e7 mm² = **85 m²**
 * - z=3000 → 7.0e7 mm² = **70 m²**
 * - z=6000 → 4.0e7 mm² = **40 m²**
 */
export function wedgeMesh() {
  const vertices = [
    [0, 0, 0], // b0
    [10000, 0, 0], // b1
    [10000, 10000, 0], // b2
    [0, 10000, 0], // b3
    [0, 0, 6000], // t0
    [4000, 0, 6000], // t1
    [4000, 10000, 6000], // t2
    [0, 10000, 6000], // t3
  ]
  const faces = [
    [0, 3, 2, 1], // 底 −Z
    [4, 5, 6, 7], // 顶 +Z
    [0, 1, 5, 4], // 前 −Y
    [3, 7, 6, 2], // 后 +Y
    [0, 4, 7, 3], // 左 −X
    [1, 2, 6, 5], // 斜面（+X,+Z）
  ]
  return build(vertices, faces)
}

/**
 * 正四棱锥：底 10000²（z=0），顶点 (5000,5000,6000)。
 *
 * 截面：z=3000 → 边长 5000 的方形 = **25 m²**；z=6000 → 只有顶点，
 * 面积 **0**（"顶点正好在切片平面"）。
 */
export function pyramidMesh() {
  const vertices = [
    [0, 0, 0],
    [10000, 0, 0],
    [10000, 10000, 0],
    [0, 10000, 0],
    [5000, 5000, 6000],
  ]
  const faces = [
    [0, 3, 2], // 底 −Z
    [0, 2, 1],
    [0, 1, 4], // 前 −Y
    [1, 2, 4], // 右 +X
    [2, 3, 4], // 后 +Y
    [3, 0, 4], // 左 −X
  ]
  return build(vertices, faces)
}

/**
 * 中间挖方孔的方筒（只有四面外墙 + 四面内墙，无顶底盖；切片只需要侧面）。
 *
 * 外轮廓 10000²，洞 4000²（x,y ∈ [3000,7000]），高 6000。
 * 外环 1e8 mm²（100 m²），洞 1.6e7 mm²（16 m²），净面积 **8.4e7 mm² = 84 m²**。
 *
 * 内墙法向朝洞内（即实体外侧），因此内环按 CW 定向、面积记为负——这正是
 * "洞为负"的口径测试点。
 */
export function frameMesh() {
  const vertices = [
    [0, 0, 0], // 0 o0
    [10000, 0, 0], // 1 o1
    [10000, 10000, 0], // 2 o2
    [0, 10000, 0], // 3 o3
    [0, 0, 6000], // 4 o4
    [10000, 0, 6000], // 5 o5
    [10000, 10000, 6000], // 6 o6
    [0, 10000, 6000], // 7 o7
    [3000, 3000, 0], // 8 i0
    [7000, 3000, 0], // 9 i1
    [7000, 7000, 0], // 10 i2
    [3000, 7000, 0], // 11 i3
    [3000, 3000, 6000], // 12 i4
    [7000, 3000, 6000], // 13 i5
    [7000, 7000, 6000], // 14 i6
    [3000, 7000, 6000], // 15 i7
  ]
  const faces = [
    [0, 1, 5, 4], // 外墙 前 −Y
    [1, 2, 6, 5], // 外墙 右 +X
    [2, 3, 7, 6], // 外墙 后 +Y
    [3, 0, 4, 7], // 外墙 左 −X
    [8, 12, 13, 9], // 内墙 南（法向 +Y，朝洞里）
    [11, 10, 14, 15], // 内墙 北（法向 −Y）
    [9, 13, 14, 10], // 内墙 东（法向 −X）
    [8, 11, 15, 12], // 内墙 西（法向 +X）
  ]
  return build(vertices, faces)
}

/** 绕 Z 轴旋转（弧度），保持右手系与绕序。 */
export function rotateMeshZ(mesh, radians) {
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const positions = new Float64Array(mesh.positions.length)
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i]
    const y = mesh.positions[i + 1]
    positions[i] = x * cos - y * sin
    positions[i + 1] = x * sin + y * cos
    positions[i + 2] = mesh.positions[i + 2]
  }
  return { positions, indices: mesh.indices }
}
