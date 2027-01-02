/**
 * 体块显示几何的契约：按 4 / 8 个顶点生成朝外的三角面与棱边，坏输入返回
 * `null` 而不是抛错（视口据此计入"几何无效"并继续画其它构件）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  HEX8_EDGES,
  TET4_EDGES,
  solidDisplayGeometry,
  solidEdgeSegments,
} from './solid-geometry.js'

/** 1 m × 1 m × 1 m hex8，顶点顺序与体块显示算例 / ADR-0030 一致。 */
const HEX = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

/** 基面 0-1-2 从顶点 3 看逆时针的 tet4。 */
const TET = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]

test('hex8：12 个三角面、12 条棱，法向全部朝外且为单位向量', () => {
  const geometry = solidDisplayGeometry(HEX)
  assert.ok(geometry)
  assert.equal(geometry.kind, 'hex8')
  assert.equal(geometry.vertexCount, 8)
  assert.equal(geometry.triangleCount, 12)
  assert.equal(geometry.edgeCount, 12)
  assert.equal(geometry.positions.length, 12 * 9)
  assert.equal(geometry.normals.length, 12 * 9)
  assert.equal(geometry.edges.length, 12 * 6)
  assert.deepEqual(geometry.center, [0.5, 0.5, 0.5])

  const center = [0.5, 0.5, 0.5]
  for (let triangle = 0; triangle < geometry.triangleCount; triangle += 1) {
    const offset = triangle * 9
    const corners = [0, 1, 2].map((corner) => [
      geometry.positions[offset + corner * 3],
      geometry.positions[offset + corner * 3 + 1],
      geometry.positions[offset + corner * 3 + 2],
    ])
    const faceCenter = [0, 1, 2].map(
      (axis) => corners.reduce((sum, corner) => sum + corner[axis], 0) / 3,
    )
    const normal = [
      geometry.normals[offset],
      geometry.normals[offset + 1],
      geometry.normals[offset + 2],
    ]
    assert.ok(
      Math.abs(Math.hypot(...normal) - 1) < 1e-6,
      `三角面 ${triangle} 的法向必须是单位向量`,
    )
    // 立方体中心到三角面质心的方向 = 外法向；点积为负说明绕序反了（外面被剔除）。
    const outward =
      (faceCenter[0] - center[0]) * normal[0] +
      (faceCenter[1] - center[1]) * normal[1] +
      (faceCenter[2] - center[2]) * normal[2]
    assert.ok(outward > 0, `三角面 ${triangle} 的法向必须朝外`)
  }
})

test('tet4：4 个三角面、6 条棱，法向朝外', () => {
  const geometry = solidDisplayGeometry(TET)
  assert.ok(geometry)
  assert.equal(geometry.kind, 'tet4')
  assert.equal(geometry.vertexCount, 4)
  assert.equal(geometry.triangleCount, 4)
  assert.equal(geometry.edgeCount, 6)
  assert.equal(geometry.positions.length, 4 * 9)
  assert.equal(geometry.edges.length, 6 * 6)
  assert.deepEqual(geometry.center, [0.25, 0.25, 0.25])

  const center = [0.25, 0.25, 0.25]
  for (let triangle = 0; triangle < geometry.triangleCount; triangle += 1) {
    const offset = triangle * 9
    const faceCenter = [0, 1, 2].map(
      (axis) =>
        (geometry.positions[offset + axis] +
          geometry.positions[offset + 3 + axis] +
          geometry.positions[offset + 6 + axis]) /
        3,
    )
    const normal = [
      geometry.normals[offset],
      geometry.normals[offset + 1],
      geometry.normals[offset + 2],
    ]
    const outward =
      (faceCenter[0] - center[0]) * normal[0] +
      (faceCenter[1] - center[1]) * normal[1] +
      (faceCenter[2] - center[2]) * normal[2]
    assert.ok(outward > 0, `tet4 三角面 ${triangle} 的法向必须朝外`)
  }
})

test('顶点顺序相反的文档：显示层翻转绕序后仍朝外（不能从外面全被剔除）', () => {
  // 整个底面 / 顶面反向 = 有向体积为负；校验层会拒绝这种文档，但显示层
  // 仍应把它画成可见实体，而不是一个只在内部可见的壳。
  const reversed = [HEX[0], HEX[3], HEX[2], HEX[1], HEX[4], HEX[7], HEX[6], HEX[5]]
  const geometry = solidDisplayGeometry(reversed)
  assert.ok(geometry)
  const center = geometry.center
  for (let triangle = 0; triangle < geometry.triangleCount; triangle += 1) {
    const offset = triangle * 9
    const faceCenter = [0, 1, 2].map(
      (axis) =>
        (geometry.positions[offset + axis] +
          geometry.positions[offset + 3 + axis] +
          geometry.positions[offset + 6 + axis]) /
        3,
    )
    const normal = [
      geometry.normals[offset],
      geometry.normals[offset + 1],
      geometry.normals[offset + 2],
    ]
    const outward =
      (faceCenter[0] - center[0]) * normal[0] +
      (faceCenter[1] - center[1]) * normal[1] +
      (faceCenter[2] - center[2]) * normal[2]
    assert.ok(outward > 0, `反向文档三角面 ${triangle} 也必须朝外`)
  }
})

test('棱边：hex8 含 4 条竖棱与上下两圈，端点来自对应顶点', () => {
  const edges = solidEdgeSegments(HEX)
  assert.ok(edges)
  assert.equal(edges.length, 12)
  assert.deepEqual(edges[0], { from: HEX[0], to: HEX[1] })
  assert.deepEqual(edges[8], { from: HEX[0], to: HEX[4] })
  assert.deepEqual(edges[11], { from: HEX[3], to: HEX[7] })
  // 没有三角面也不该影响框选所需的棱边构造。
  const tetEdges = solidEdgeSegments(TET)
  assert.ok(tetEdges)
  assert.equal(tetEdges.length, 6)
  assert.deepEqual(tetEdges[5], { from: TET[2], to: TET[3] })
})

test('畸形输入不抛错：点数不对 / 缺分量 / NaN / 共面退化 / null 一律返回 null', () => {
  const bad = [
    null,
    undefined,
    'not-an-array',
    [],
    HEX.slice(0, 3),
    HEX.slice(0, 7),
    [...HEX.slice(0, 7), [0, 0]],
    [...HEX.slice(0, 7), [0, 0, Number.NaN]],
    [...HEX.slice(0, 7), [0, Number.POSITIVE_INFINITY, 0]],
    // 同一个点重复 8 次：体积为 0，不能生成尺寸为零的网格。
    Array.from({ length: 8 }, () => [0, 0, 0]),
    // 8 点共面：体积为 0。
    Array.from({ length: 8 }, (_, index) => [index % 2, Math.floor(index / 2) % 2, 0]),
  ]
  for (const vertices of bad) {
    assert.equal(solidDisplayGeometry(vertices), null)
    assert.equal(solidEdgeSegments(vertices), null)
  }
})

test('大坐标偏移（~1e6）：平移到局部原点后有向体积不失真，法向仍朝外', () => {
  const offset = [1e6, 2e6, -1e6]
  const shift = (points) => points.map(([x, y, z]) => [x + offset[0], y + offset[1], z + offset[2]])

  const hex = solidDisplayGeometry(shift(HEX))
  assert.ok(hex, '大坐标 hex8 必须构造出显示几何（不能因有向体积抵消返回 null）')
  assert.equal(hex.triangleCount, 12)
  assert.equal(hex.edgeCount, 12)
  for (let triangle = 0; triangle < hex.triangleCount; triangle += 1) {
    const pos = triangle * 9
    const faceCenter = [0, 1, 2].map(
      (axis) =>
        (hex.positions[pos + axis] +
          hex.positions[pos + 3 + axis] +
          hex.positions[pos + 6 + axis]) /
        3,
    )
    const normal = [hex.normals[pos], hex.normals[pos + 1], hex.normals[pos + 2]]
    const outward =
      (faceCenter[0] - hex.center[0]) * normal[0] +
      (faceCenter[1] - hex.center[1]) * normal[1] +
      (faceCenter[2] - hex.center[2]) * normal[2]
    assert.ok(outward > 0, `大坐标 hex8 三角面 ${triangle} 的法向必须朝外`)
  }

  const tet = solidDisplayGeometry(shift(TET))
  assert.ok(tet, '大坐标 tet4 必须构造出显示几何')
  assert.equal(tet.triangleCount, 4)
  assert.equal(tet.edgeCount, 6)

  const reversedHex = [HEX[0], HEX[3], HEX[2], HEX[1], HEX[4], HEX[7], HEX[6], HEX[5]]
  const flipped = solidDisplayGeometry(shift(reversedHex))
  assert.ok(flipped, '大坐标反向绕序 hex8 仍应正确识别负体积并翻面')
  for (let triangle = 0; triangle < flipped.triangleCount; triangle += 1) {
    const pos = triangle * 9
    const faceCenter = [0, 1, 2].map(
      (axis) =>
        (flipped.positions[pos + axis] +
          flipped.positions[pos + 3 + axis] +
          flipped.positions[pos + 6 + axis]) /
        3,
    )
    const normal = [flipped.normals[pos], flipped.normals[pos + 1], flipped.normals[pos + 2]]
    const outward =
      (faceCenter[0] - flipped.center[0]) * normal[0] +
      (faceCenter[1] - flipped.center[1]) * normal[1] +
      (faceCenter[2] - flipped.center[2]) * normal[2]
    assert.ok(outward > 0, `大坐标反向 hex8 三角面 ${triangle} 翻面后法向必须朝外`)
  }

  // 小尺寸体块（0.01 m）叠加 1e6 坐标偏移：体积 1e-6，局部原点前绝对会被 (1e6)^3 淹没。
  const smallHex = HEX.map(([x, y, z]) => [x * 0.01 + offset[0], y * 0.01 + offset[1], z * 0.01 + offset[2]])
  assert.ok(solidDisplayGeometry(smallHex), '大坐标偏移下的小尺寸 hex8 体积不应被浮点抵消')
  assert.equal(HEX8_EDGES.length, 12)
  assert.equal(TET4_EDGES.length, 6)
})
