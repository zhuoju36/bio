/**
 * `/api/mesh/*` 的**契约测试**（M5a 网格内核的 HTTP 接线）。
 *
 * 用**真实 manifold-3d wasm**（`createManifoldMeshKernel`）而不是替身：本路由一半的
 * 决策点是"数字对不对"（立方体体积 1、布尔 1.5/0.5/0.5、减面 50%、OBJ/STL/PLY
 * 往返），换成假内核只能锁住"函数被调用了"，锁不住口径。
 *
 * 覆盖：
 *
 *  - `create` 的两种输入形态（base64 / 数字数组）→ `{ok,info}`，立方体体积 1、面积 6；
 *  - `measure` / `read`（positions/indices 数组化，M5b UI 渲染用）；
 *  - `boolean` 的 union / difference / intersection 体积 1.5 / 0.5 / 0.5（两个单位
 *    立方体错位 0.5）；
 *  - `simplify` 减到 50%（256 → 128 三角形）、源网格保留；两个参数都不给时默认 50%；
 *  - `remesh` 立方体 target 0.25 → 明显加密、体积 1±1%、流形、源网格保留；
 *  - `remesh` 开口平面 preserveBoundary=true → 边界仍在 z=0、包围盒不收缩；
 *  - `remesh` 参数矩阵 400 + 精确 field、未知 id 404、超出 maxTriangles / 非流形 422、
 *    新网格可 measure/read/dispose 且不影响源网格；
 *  - `repair` 焊接按面展开的立方体（36 → 8 顶点、体积 1）；
 *  - `export` → `import` 的 OBJ / STL / PLY 往返（体积仍是 1）；
 *  - `dispose` 幂等（true / false 都是 200）；
 *  - 错误矩阵：缺字段 400、未知 id 404、非流形 422、未知格式 400、坏 base64 400、
 *    wasm 装载失败 503 `mesh-unavailable`、超过 16 MB 413 `mesh-too-large`；
 *  - 路由判定：非 POST / 未知子路径 / 未知 action → 404 `mesh-unknown-route`。
 *
 * 单网格上限与 P176 文档层同一个常量（`GEO_MESH_MAX_BYTES = 16 MB`）。
 */

import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'

import { encodeBase64 } from '@building-in-one/bio-solid'
import {
  buildMeshData,
  collectEdgeUses,
  computeBounds,
  computeVolume,
  countBoundaryEdges,
  createQuadRemeshQualityReport,
  planQuadRemesh,
  quadMeshStats,
  quadRemeshQualityWarnings,
} from '@building-in-one/bio-mesh'
import type {
  AutoRemesherQuadRemeshBackend,
  AutoRemesherQuadRemeshResult,
  MeshBoundary,
  MeshData,
  MeshEditStats,
  MeshInfo,
  MeshMeasure,
  MeshRepairResult,
  QuadMeshData,
} from '@building-in-one/bio-mesh'
import { createManifoldMeshKernel } from '@building-in-one/bio-mesh-manifold'
import { GEO_MESH_MAX_BYTES } from '@building-in-one/bio-geo'

import {
  createLazyMeshKernel,
  createMeshService,
  dispatchMeshAction,
  resolveMeshRoute,
} from './mesh-api.ts'
import type { MeshApiResponse } from './mesh-api.ts'
import type { QuadRemeshBackendProvider } from './quadremesh-wasm.ts'
import type { MeshJson } from './geo-shape-api.ts'

/** 失败响应里的错误信封（契约：`{ok:false,error:{code,message,field?}}`）。 */
interface ErrorView {
  code: string
  message: string
  field?: string
}

/* ─────────────────────────── 测试夹具（纯 JS 造几何） ─────────────────────────── */

/** 单位立方体 `[0,1]³`（8 顶点 / 12 三角形，外向）。 */
function unitCube(offset: readonly [number, number, number] = [0, 0, 0]): MeshData {
  const [dx, dy, dz] = offset
  const positions = [
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ].map((value, index) => value + (index % 3 === 0 ? dx : index % 3 === 1 ? dy : dz))
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]
  return buildMeshData(positions, indices)
}

/** 按面展开的立方体（36 顶点 / 12 三角形），用于验证 repair 的焊接统计。 */
function expandedCube(): MeshData {
  const cube = unitCube()
  const positions: number[] = []
  const indices: number[] = []
  for (let triangle = 0; triangle < cube.indices.length / 3; triangle += 1) {
    const base = positions.length / 3
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = cube.indices[triangle * 3 + corner] ?? 0
      positions.push(
        cube.positions[vertex * 3] ?? 0,
        cube.positions[vertex * 3 + 1] ?? 0,
        cube.positions[vertex * 3 + 2] ?? 0,
      )
    }
    indices.push(base, base + 1, base + 2)
  }
  return buildMeshData(positions, indices)
}

/** 缺一个三角形的立方体（非流形/有边界，进布尔应被拒绝）。 */
function openCube(): MeshData {
  const cube = unitCube()
  return buildMeshData(cube.positions, cube.indices.slice(0, cube.indices.length - 3))
}

/** `columns × rows` 的开口平面（z=0，边界长 4×2）：验证 preserveBoundary。 */
function gridPlane(columns = 4, rows = 2, spacing = 1): MeshData {
  const positions: number[] = []
  for (let row = 0; row <= rows; row += 1) {
    for (let column = 0; column <= columns; column += 1) {
      positions.push(column * spacing, row * spacing, 0)
    }
  }
  const indices: number[] = []
  const stride = columns + 1
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const a = row * stride + column
      indices.push(a, a + 1, a + stride + 1, a, a + stride + 1, a + stride)
    }
  }
  return buildMeshData(positions, indices)
}

/** 三条三角形共用一条边的畸形网格：重网格必须拒绝（非流形）。 */
function nonManifoldFan(): MeshData {
  return buildMeshData(
    [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1],
    [0, 1, 2, 1, 0, 3, 0, 1, 4],
  )
}

/** 闭合圆柱（半径 0.5、高 1、64 边、256 三角形）：给减面留出"减半"空间。 */
function cylinderMesh(segments = 64): MeshData {
  const radius = 0.5
  const positions: number[] = []
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2
    positions.push(radius * Math.cos(angle), radius * Math.sin(angle), 0)
  }
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2
    positions.push(radius * Math.cos(angle), radius * Math.sin(angle), 1)
  }
  const bottomCenter = positions.length / 3
  positions.push(0, 0, 0)
  const topCenter = positions.length / 3
  positions.push(0, 0, 1)

  const indices: number[] = []
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments
    indices.push(index, next, segments + next)
    indices.push(index, segments + next, segments + index)
    indices.push(bottomCenter, next, index)
    indices.push(topCenter, segments + index, segments + next)
  }
  return buildMeshData(positions, indices)
}

/** `MeshData` → 本路由接受的两份 base64（Float32 / Uint32 小端字节）。 */
function encodeMeshBody(mesh: MeshData): { positionsBase64: string; indicesBase64: string } {
  return {
    positionsBase64: encodeBase64(new Uint8Array(mesh.positions.buffer)),
    indicesBase64: encodeBase64(new Uint8Array(mesh.indices.buffer)),
  }
}

/* ─────────────────────────── 内核与服务 ─────────────────────────── */

const kernel = await createManifoldMeshKernel()
const service = createMeshService(createLazyMeshKernel(async () => kernel))

after(async () => {
  await kernel.close()
})

function close(actual: number, expected: number, tolerance = 1e-9): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

/** 开口网格边界边两端点的 z 坐标（去重）；用于断言"边界仍在 z=0"。 */
function boundaryZValues(mesh: MeshJson): number[] {
  const values = new Set<number>()
  for (const [key, use] of collectEdgeUses(mesh)) {
    if (key.startsWith('self:') || use.count !== 1) continue
    const separator = key.indexOf(':')
    const a = Number.parseInt(key.slice(0, separator), 10)
    const b = Number.parseInt(key.slice(separator + 1), 10)
    values.add(mesh.positions[a * 3 + 2] ?? Number.NaN)
    values.add(mesh.positions[b * 3 + 2] ?? Number.NaN)
  }
  return [...values]
}

function infoOf(response: MeshApiResponse): MeshInfo {
  assert.equal(response.body['ok'], true)
  const value = response.body['info']
  assert.ok(value !== undefined, '成功响应必须带 info')
  return value as MeshInfo
}

function measureOf(response: MeshApiResponse): MeshMeasure {
  assert.equal(response.body['ok'], true)
  const value = response.body['measure']
  assert.ok(value !== undefined, '成功响应必须带 measure')
  return value as MeshMeasure
}

/** 分析响应里的 `analysis` 对象（M5/P253）。 */
function analysisOf(response: MeshApiResponse): Record<string, unknown> {
  assert.equal(response.body['ok'], true)
  const value = response.body['analysis']
  assert.ok(value !== null && typeof value === 'object', '分析响应必须带 analysis')
  return value as Record<string, unknown>
}

function meshOf(response: MeshApiResponse): MeshJson {
  assert.equal(response.body['ok'], true)
  const value = response.body['mesh']
  assert.ok(value !== undefined, '成功响应必须带 mesh')
  return value as MeshJson
}

function editOf(response: MeshApiResponse): { info: MeshInfo; stats: MeshEditStats } {
  assert.equal(response.body['ok'], true)
  const info = response.body['info']
  const stats = response.body['stats']
  assert.ok(info !== undefined, '编辑成功响应必须带 info')
  assert.ok(stats !== undefined, '编辑成功响应必须带 stats')
  return { info: info as MeshInfo, stats: stats as MeshEditStats }
}

function boundaryOf(response: MeshApiResponse): MeshBoundary {
  assert.equal(response.body['ok'], true)
  const value = response.body['boundary']
  assert.ok(value !== undefined, '边界响应必须带 boundary')
  return value as MeshBoundary
}

function repairOf(response: MeshApiResponse): MeshRepairResult {
  assert.equal(response.body['ok'], true)
  const value = response.body['result']
  assert.ok(value !== undefined, '成功响应必须带 result')
  return value as MeshRepairResult
}

function errorOf(response: MeshApiResponse): ErrorView {
  assert.equal(response.body['ok'], false)
  const value = response.body['error']
  assert.ok(value !== null && typeof value === 'object', '失败响应必须带 error 对象')
  return value as ErrorView
}

async function createCube(offset?: readonly [number, number, number]): Promise<string> {
  const mesh = unitCube(offset)
  const response = await service.create({
    positions: Array.from(mesh.positions),
    indices: Array.from(mesh.indices),
  })
  assert.equal(response.status, 200)
  return infoOf(response).meshId
}

describe('网格：创建 / 测量 / 读取', () => {
  test('数字数组创建立方体：体积 1、面积 6、12 三角形、流形', async () => {
    const mesh = unitCube()
    const response = await service.create({
      positions: Array.from(mesh.positions),
      indices: Array.from(mesh.indices),
    })
    assert.equal(response.status, 200)
    const info = infoOf(response)
    assert.equal(info.vertexCount, 8)
    assert.equal(info.triangleCount, 12)
    assert.equal(info.manifold, true)
    close(info.volume, 1)
    close(info.area, 6)
    assert.deepEqual(info.bounds, { min: [0, 0, 0], max: [1, 1, 1] })
    assert.doesNotThrow(() => JSON.stringify(response.body))
  })

  test('base64 创建：服务端解码成 Float32 / Uint32，体积仍是 1', async () => {
    const response = await service.create(encodeMeshBody(unitCube()))
    assert.equal(response.status, 200)
    const info = infoOf(response)
    assert.equal(info.vertexCount, 8)
    assert.equal(info.triangleCount, 12)
    close(info.volume, 1)
  })

  test('measure：volume / area / triangleCount / bounds / manifold', async () => {
    const meshId = await createCube()
    const response = await service.measure({ meshId })
    assert.equal(response.status, 200)
    const measure = measureOf(response)
    close(measure.volume, 1)
    close(measure.area, 6)
    assert.equal(measure.triangleCount, 12)
    assert.equal(measure.manifold, true)
    assert.deepEqual(measure.bounds, { min: [0, 0, 0], max: [1, 1, 1] })
  })

  test('read：positions / indices / normals / faceOfTriangle 全部数组化', async () => {
    const meshId = await createCube()
    const response = await service.read({ meshId })
    assert.equal(response.status, 200)
    const mesh = meshOf(response)
    assert.equal(mesh.positions.length, 8 * 3)
    assert.equal(mesh.indices.length, 12 * 3)
    assert.equal(mesh.normals.length, 8 * 3)
    assert.equal(mesh.faceOfTriangle.length, 12)
    assert.ok(mesh.positions.every((value) => typeof value === 'number'))
    assert.ok(mesh.indices.every((value) => Number.isInteger(value)))
    assert.doesNotThrow(() => JSON.stringify(response.body))
  })
})

describe('网格：布尔运算', () => {
  test('两个错位 0.5 的单位立方体：union / difference / intersection = 1.5 / 0.5 / 0.5', async () => {
    const a = await createCube()
    const b = await createCube([0.5, 0, 0])

    const union = await service.boolean({ op: 'union', a, b })
    assert.equal(union.status, 200)
    close(infoOf(union).volume, 1.5)
    const unionStats = union.body['stats'] as {
      op: string
      beforeTriangles: readonly [number, number]
      afterTriangles: number
      watertight: { watertight: boolean; boundaryEdges: number }
    }
    assert.equal(unionStats.op, 'union')
    assert.deepEqual(unionStats.beforeTriangles, [12, 12])
    assert.equal(unionStats.afterTriangles, infoOf(union).triangleCount)
    assert.equal(unionStats.watertight.watertight, true)

    const difference = await service.boolean({ op: 'difference', a, b })
    assert.equal(difference.status, 200)
    close(infoOf(difference).volume, 0.5)

    const intersection = await service.boolean({ op: 'intersection', a, b })
    assert.equal(intersection.status, 200)
    close(infoOf(intersection).volume, 0.5)

    // 输入网格保留（契约：布尔产生新 id）。
    assert.equal(measureOf(await service.measure({ meshId: a })).triangleCount, 12)
  })

  test('未知 op → 400 mesh-invalid-parameter；非流形输入 → 422 mesh-not-manifold', async () => {
    const a = await createCube()
    const badOp = await service.boolean({ op: 'xor', a, b: a })
    assert.equal(badOp.status, 400)
    assert.equal(errorOf(badOp).code, 'mesh-invalid-parameter')
    assert.equal(errorOf(badOp).field, 'op')

    const open = await service.create({
      positions: Array.from(openCube().positions),
      indices: Array.from(openCube().indices),
    })
    assert.equal(open.status, 200)
    const openId = infoOf(open).meshId
    const notManifold = await service.boolean({ op: 'union', a, b: openId })
    assert.equal(notManifold.status, 422)
    assert.equal(errorOf(notManifold).code, 'mesh-not-manifold')
  })
})

describe('网格：M3 切割 / 修剪 / 合并 / 边线', () => {
  test('split：平面切立方体得到两个新网格，源网格保留；cap 后两侧水密', async () => {
    const source = await createCube()
    const split = await service.split({
      meshId: source,
      plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
    })
    assert.equal(split.status, 200)
    const positive = split.body['positive'] as MeshInfo
    const negative = split.body['negative'] as MeshInfo
    assert.notEqual(positive.meshId, source)
    assert.notEqual(negative.meshId, positive.meshId)
    assert.ok(positive.triangleCount > 0)
    assert.ok(negative.triangleCount > 0)
    const stats = split.body['stats'] as {
      inputTriangles: number
      cutEdges: number
      positive: { watertight: boolean }
      negative: { watertight: boolean }
    }
    assert.equal(stats.inputTriangles, 12)
    assert.ok(stats.cutEdges > 0)
    assert.equal(stats.positive.watertight, false)
    assert.equal(stats.negative.watertight, false)
    // 源网格还在，可测量/可再切。
    assert.equal(measureOf(await service.measure({ meshId: source })).triangleCount, 12)

    const capped = await service.split({
      meshId: source,
      plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
      cap: true,
    })
    assert.equal(capped.status, 200)
    const cappedStats = capped.body['stats'] as {
      positive: { watertight: boolean }
      negative: { watertight: boolean }
    }
    assert.equal(cappedStats.positive.watertight, true)
    assert.equal(cappedStats.negative.watertight, true)
    close((capped.body['positive'] as MeshInfo).volume, 0.5)
  })

  test('split 参数错误：缺 plane 400、零法线 400、未知 meshId 404', async () => {
    const source = await createCube()
    const missing = await service.split({ meshId: source })
    assert.equal(missing.status, 400)
    assert.equal(errorOf(missing).field, 'plane')
    const zero = await service.split({
      meshId: source,
      plane: { origin: [0, 0, 0], normal: [0, 0, 0] },
    })
    assert.equal(zero.status, 400)
    assert.equal(errorOf(zero).field, 'plane.normal')
    const notFound = await service.split({
      meshId: 'mesh-99999',
      plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
    })
    assert.equal(notFound.status, 404)
    assert.equal(errorOf(notFound).code, 'mesh-not-found')
  })

  test('trim plane：保留正侧不封口是开放壳；cap 后水密 0.5 m³', async () => {
    const source = await createCube()
    const open = await service.trim({
      meshId: source,
      plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
    })
    assert.equal(open.status, 200)
    const openStats = open.body['stats'] as {
      mode: string
      keepSide: string
      beforeTriangles: number
      removedTriangles: number
      watertight: { watertight: boolean; boundaryEdges: number }
    }
    assert.equal(openStats.mode, 'plane')
    assert.equal(openStats.keepSide, 'positive')
    assert.equal(openStats.beforeTriangles, 12)
    assert.equal(openStats.removedTriangles, 2)
    assert.equal(openStats.watertight.watertight, false)
    assert.ok(openStats.watertight.boundaryEdges > 0)

    const capped = await service.trim({
      meshId: source,
      plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
      keepSide: 'negative',
      cap: true,
    })
    assert.equal(capped.status, 200)
    close(infoOf(capped).volume, 0.5)
    const cappedStats = capped.body['stats'] as {
      cappedLoops: number
      watertight: { watertight: boolean }
    }
    assert.equal(cappedStats.cappedLoops, 1)
    assert.equal(cappedStats.watertight.watertight, true)
    // 平面模式与 boundary 字段互斥。
    const ambiguous = await service.trim({
      meshId: source,
      plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
      boundary: {
        points: [
          [0, 0, 0],
          [0.5, 0, 0],
          [0.5, 1, 0],
        ],
        closed: true,
      },
    })
    assert.equal(ambiguous.status, 400)
    assert.equal(errorOf(ambiguous).field, 'boundary')
  })

  test('trim boundary：闭合矩形拉伸成棱柱，inside/outside 各得半块', async () => {
    const source = await createCube()
    const boundary = {
      points: [
        [0, 0, 0],
        [0.5, 0, 0],
        [0.5, 1, 0],
        [0, 1, 0],
      ],
      closed: true,
    }
    const inside = await service.trim({ meshId: source, mode: 'boundary', boundary })
    assert.equal(inside.status, 200)
    close(infoOf(inside).volume, 0.5)
    const insideStats = inside.body['stats'] as {
      mode: string
      keepSide: string
      watertight: { watertight: boolean }
    }
    assert.equal(insideStats.mode, 'boundary')
    assert.equal(insideStats.keepSide, 'inside')
    assert.equal(insideStats.watertight.watertight, true)

    const outside = await service.trim({
      meshId: source,
      mode: 'boundary',
      boundary,
      keepInside: false,
    })
    assert.equal(outside.status, 200)
    close(infoOf(outside).volume, 0.5)
    assert.equal((outside.body['stats'] as { keepSide: string }).keepSide, 'outside')

    const notClosed = await service.trim({
      meshId: source,
      mode: 'boundary',
      boundary: { points: boundary.points, closed: false },
    })
    assert.equal(notClosed.status, 400)
    assert.equal(errorOf(notClosed).field, 'boundary.closed')

    const open = await service.create({
      positions: Array.from(openCube().positions),
      indices: Array.from(openCube().indices),
    })
    const openId = infoOf(open).meshId
    const notManifold = await service.trim({
      meshId: openId,
      mode: 'boundary',
      boundary,
    })
    assert.equal(notManifold.status, 422)
    assert.equal(errorOf(notManifold).code, 'mesh-not-manifold')
  })

  test('join：两个立方体合成 24 三角 / 体积 2；重复 id 400、未知 id 404', async () => {
    const a = await createCube()
    const b = await createCube([2, 0, 0])
    const joined = await service.join({ meshIds: [a, b] })
    assert.equal(joined.status, 200)
    const info = infoOf(joined)
    assert.equal(info.triangleCount, 24)
    close(info.volume, 2)
    const stats = joined.body['stats'] as {
      inputMeshes: number
      weldedVertices: number
      watertight: { watertight: boolean }
    }
    assert.equal(stats.inputMeshes, 2)
    assert.equal(stats.weldedVertices, 0)
    assert.equal(stats.watertight.watertight, true)
    // 输入保留。
    assert.equal(measureOf(await service.measure({ meshId: a })).triangleCount, 12)
    assert.equal(measureOf(await service.measure({ meshId: b })).triangleCount, 12)

    const duplicate = await service.join({ meshIds: [a, a] })
    assert.equal(duplicate.status, 400)
    assert.equal(errorOf(duplicate).field, 'meshIds')
    const tooFew = await service.join({ meshIds: [a] })
    assert.equal(tooFew.status, 400)
    const notFound = await service.join({ meshIds: [a, 'mesh-99999'] })
    assert.equal(notFound.status, 404)
    assert.equal(errorOf(notFound).code, 'mesh-not-found')
  })

  test('extract-edges：立方体 12 条特征边；开口平面有边界环；参数校验', async () => {
    const cube = await createCube()
    const cubeEdges = await service.extractEdges({ meshId: cube })
    assert.equal(cubeEdges.status, 200)
    const cubeValue = cubeEdges.body['edges'] as {
      boundaryEdges: number
      featureEdges: number
      lines: readonly { kind: string; closed: boolean; points: readonly unknown[] }[]
    }
    assert.equal(cubeValue.boundaryEdges, 0)
    assert.equal(cubeValue.featureEdges, 12)
    assert.ok(cubeValue.lines.length > 0)
    assert.ok(cubeValue.lines.every((line) => line.kind === 'feature'))

    const plane = await service.create({
      positions: Array.from(gridPlane(2, 2).positions),
      indices: Array.from(gridPlane(2, 2).indices),
    })
    const planeId = infoOf(plane).meshId
    const planeEdges = await service.extractEdges({ meshId: planeId })
    const planeValue = planeEdges.body['edges'] as {
      boundaryEdges: number
      lines: readonly { kind: string; closed: boolean }[]
    }
    assert.equal(planeValue.boundaryEdges, 8)
    const boundaryLine = planeValue.lines.find((line) => line.kind === 'boundary')
    assert.ok(boundaryLine !== undefined && boundaryLine.closed === true)

    const bothOff = await service.extractEdges({ meshId: cube, boundary: false, feature: false })
    assert.equal(bothOff.status, 400)
    assert.equal(errorOf(bothOff).field, 'boundary')
    const badAngle = await service.extractEdges({ meshId: cube, angleDeg: 0 })
    assert.equal(badAngle.status, 400)
    assert.equal(errorOf(badAngle).field, 'angleDeg')
  })

  test('路由：M3 新端点可判定，未知端点仍 404', () => {
    for (const action of ['split', 'trim', 'join', 'extract-edges'] as const) {
      assert.deepEqual(resolveMeshRoute('POST', `/api/mesh/${action}`), {
        kind: 'action',
        action,
      })
    }
    const unknown = resolveMeshRoute('POST', '/api/mesh/cut')
    assert.equal(unknown.kind, 'response')
    if (unknown.kind === 'response') {
      assert.equal(unknown.response.status, 404)
    }
  })
})

describe('网格：减面 / 修复', () => {
  test('simplify targetRatio=0.5：256 → 128 三角形，源网格保留', async () => {
    const cylinder = cylinderMesh(64)
    const created = await service.create({
      positions: Array.from(cylinder.positions),
      indices: Array.from(cylinder.indices),
    })
    assert.equal(created.status, 200)
    const source = infoOf(created)
    assert.equal(source.triangleCount, 256)

    const simplified = await service.simplify({ meshId: source.meshId, targetRatio: 0.5 })
    assert.equal(simplified.status, 200)
    const info = infoOf(simplified)
    assert.equal(info.triangleCount, 128)
    assert.equal(info.manifold, true)
    assert.ok(info.meshId !== source.meshId)
    // 源网格仍在会话里。
    assert.equal(measureOf(await service.measure({ meshId: source.meshId })).triangleCount, 256)
  })

  test('两个减面参数都不给时默认 50%；targetRatio=0 → 400', async () => {
    const cylinder = cylinderMesh(64)
    const created = await service.create({
      positions: Array.from(cylinder.positions),
      indices: Array.from(cylinder.indices),
    })
    const defaulted = await service.simplify({ meshId: infoOf(created).meshId })
    assert.equal(defaulted.status, 200)
    assert.equal(infoOf(defaulted).triangleCount, 128)

    const invalid = await service.simplify({ meshId: infoOf(created).meshId, targetRatio: 0 })
    assert.equal(invalid.status, 400)
    assert.equal(errorOf(invalid).code, 'mesh-invalid-parameter')
    assert.equal(errorOf(invalid).field, 'targetRatio')
  })

  test('repair 焊接按面展开的立方体：28 个重复顶点合并、体积回到 1', async () => {
    const expanded = expandedCube()
    const created = await service.create({
      positions: Array.from(expanded.positions),
      indices: Array.from(expanded.indices),
    })
    assert.equal(created.status, 200)
    assert.equal(infoOf(created).manifold, false)

    const repaired = await service.repair({ meshId: infoOf(created).meshId })
    assert.equal(repaired.status, 200)
    const result = repairOf(repaired)
    assert.equal(result.weldedVertices, 28)
    assert.equal(result.manifold, true)
    close(result.info.volume, 1)
    assert.equal(result.info.vertexCount, 8)
  })
})

describe('网格：重网格（M5c 各向同性）', () => {
  test('立方体 target 0.25：明显加密、体积 1±1%、流形、源网格保留', async () => {
    const meshId = await createCube()

    const response = await service.remesh({ meshId, targetEdgeLength: 0.25 })
    assert.equal(response.status, 200)
    const info = infoOf(response)
    // 契约：remesh 产生新 id，不就地改源网格。
    assert.notEqual(info.meshId, meshId)
    assert.ok(info.triangleCount > 100, `应明显加密，实际 ${info.triangleCount}`)
    assert.ok(info.triangleCount > 12 * 5, `应至少加密到 5 倍，实际 ${info.triangleCount}`)
    assert.equal(info.manifold, true)
    close(info.volume, 1, 0.01)
    assert.deepEqual(info.bounds, { min: [0, 0, 0], max: [1, 1, 1] })

    // 源网格仍在会话里，仍是原始的 12 个三角形、体积 1。
    const source = measureOf(await service.measure({ meshId }))
    assert.equal(source.triangleCount, 12)
    close(source.volume, 1)

    // 新网格可 read，且 positions/indices 与 info 对得上。
    const mesh = meshOf(await service.read({ meshId: info.meshId }))
    assert.equal(mesh.indices.length / 3, info.triangleCount)
    assert.equal(mesh.positions.length / 3, info.vertexCount)
    assert.doesNotThrow(() => JSON.stringify(mesh))
  })

  test('开口平面 preserveBoundary=true：边界仍在 z=0、包围盒不收缩、保持开口', async () => {
    const plane = gridPlane(4, 2)
    const created = await service.create({
      positions: Array.from(plane.positions),
      indices: Array.from(plane.indices),
    })
    assert.equal(created.status, 200)
    const source = infoOf(created)
    assert.equal(source.triangleCount, 16)
    assert.equal(source.manifold, false)

    const response = await service.remesh({
      meshId: source.meshId,
      targetEdgeLength: 0.5,
      preserveBoundary: true,
    })
    assert.equal(response.status, 200)
    const info = infoOf(response)
    assert.ok(info.triangleCount > 16, `应加密，实际 ${info.triangleCount}`)
    // 开口网格不能被"补洞"：仍是流形 false，但有边界。
    assert.equal(info.manifold, false)
    assert.ok(countBoundaryEdges(meshOf(await service.read({ meshId: info.meshId }))) > 0)

    const mesh = meshOf(await service.read({ meshId: info.meshId }))
    const zValues = boundaryZValues(mesh)
    assert.ok(zValues.length > 0, '开口平面应保留边界边')
    for (const z of zValues) close(z, 0)
    assert.deepEqual(computeBounds(mesh), { min: [0, 0, 0], max: [4, 2, 0] })
  })

  test('参数矩阵 → 400 + 精确 field；未知 id 404；超上限 / 非流形 422', async () => {
    const meshId = await createCube()
    const invalid: readonly { body: Record<string, unknown>; field: string }[] = [
      { body: { meshId, targetEdgeLength: 0 }, field: 'targetEdgeLength' },
      { body: { meshId, targetEdgeLength: -1 }, field: 'targetEdgeLength' },
      { body: { meshId, targetEdgeLength: '0.25' }, field: 'targetEdgeLength' },
      { body: { meshId, iterations: 0 }, field: 'iterations' },
      { body: { meshId, iterations: 101 }, field: 'iterations' },
      { body: { meshId, iterations: 2.5 }, field: 'iterations' },
      { body: { meshId, preserveBoundary: 1 }, field: 'preserveBoundary' },
      { body: { meshId, projectToSurface: 'true' }, field: 'projectToSurface' },
      { body: { meshId, maxTriangles: 0 }, field: 'maxTriangles' },
      { body: { meshId, maxTriangles: 1.5 }, field: 'maxTriangles' },
    ]
    for (const { body, field } of invalid) {
      const response = await service.remesh(body)
      assert.equal(response.status, 400, `${field} 应回 400`)
      assert.equal(errorOf(response).code, 'mesh-invalid-parameter')
      assert.equal(errorOf(response).field, field)
    }

    const missing = await service.remesh({ targetEdgeLength: 0.25 })
    assert.equal(missing.status, 400)
    assert.equal(errorOf(missing).field, 'meshId')

    const notFound = await service.remesh({ meshId: 'mesh-999999', targetEdgeLength: 0.25 })
    assert.equal(notFound.status, 404)
    assert.equal(errorOf(notFound).code, 'mesh-not-found')

    // 输入 12 个三角形 > maxTriangles 5：请求合法但内核做不了 → 422。
    const limited = await service.remesh({ meshId, targetEdgeLength: 0.25, maxTriangles: 5 })
    assert.equal(limited.status, 422)
    assert.equal(errorOf(limited).code, 'mesh-operation-failed')

    // 非流形输入（三条三角形共用一条边）→ 422 mesh-not-manifold。
    const fan = nonManifoldFan()
    const fanCreated = await service.create({
      positions: Array.from(fan.positions),
      indices: Array.from(fan.indices),
    })
    assert.equal(fanCreated.status, 200)
    const fanRemesh = await service.remesh({
      meshId: infoOf(fanCreated).meshId,
      targetEdgeLength: 0.25,
    })
    assert.equal(fanRemesh.status, 422)
    assert.equal(errorOf(fanRemesh).code, 'mesh-not-manifold')
  })

  test('新 mesh 可 measure/read/dispose；dispose 后源网格不受影响', async () => {
    const sourceId = await createCube()
    const remeshed = await service.remesh({ meshId: sourceId, targetEdgeLength: 0.3 })
    assert.equal(remeshed.status, 200)
    const info = infoOf(remeshed)
    const newId = info.meshId
    assert.notEqual(newId, sourceId)

    const measured = measureOf(await service.measure({ meshId: newId }))
    assert.equal(measured.triangleCount, info.triangleCount)
    assert.equal(measured.manifold, true)
    close(measured.volume, 1, 0.01)

    const disposed = await service.dispose({ meshId: newId })
    assert.equal(disposed.status, 200)
    assert.equal(disposed.body['disposed'], true)

    const gone = await service.measure({ meshId: newId })
    assert.equal(gone.status, 404)
    assert.equal(errorOf(gone).code, 'mesh-not-found')

    // 源网格仍在，且未被重网格就地修改。
    const source = measureOf(await service.measure({ meshId: sourceId }))
    assert.equal(source.triangleCount, 12)
    close(source.volume, 1)
  })
})

describe('网格：M2 减面目标面数 / 平滑 / 重建目标面数', () => {
  async function createFrom(mesh: MeshData): Promise<string> {
    const response = await service.create({
      positions: Array.from(mesh.positions),
      indices: Array.from(mesh.indices),
    })
    assert.equal(response.status, 200)
    return infoOf(response).meshId
  }

  test('simplify targetTriangleCount：256 → 约 64 三角，统计回显 before/target/after', async () => {
    const meshId = await createFrom(cylinderMesh(64))
    const response = await service.simplify({ meshId, targetTriangleCount: 64 })
    assert.equal(response.status, 200)
    const info = infoOf(response)
    const stats = response.body['stats'] as {
      beforeTriangles: number
      afterTriangles: number
      targetTriangles: number
      resultError: number
    }
    assert.equal(stats.beforeTriangles, 256)
    assert.equal(stats.targetTriangles, 64)
    assert.equal(stats.afterTriangles, info.triangleCount)
    assert.ok(
      Math.abs(info.triangleCount - 64) / 64 < 0.25,
      `实际 ${info.triangleCount} 应接近 64`,
    )
    assert.equal(info.manifold, true)
    assert.ok(Number.isFinite(stats.resultError))
    // 源网格保留。
    assert.equal(measureOf(await service.measure({ meshId })).triangleCount, 256)
  })

  test('simplify 比例与面数互斥；面数非正整数 → 400 + 精确 field', async () => {
    const meshId = await createCube()
    const both = await service.simplify({ meshId, targetRatio: 0.5, targetTriangleCount: 6 })
    assert.equal(both.status, 400)
    assert.equal(errorOf(both).field, 'targetTriangleCount')
    for (const targetTriangleCount of [0, -1, 2.5, '8']) {
      const response = await service.simplify({ meshId, targetTriangleCount })
      assert.equal(response.status, 400, String(targetTriangleCount))
      assert.equal(errorOf(response).code, 'mesh-invalid-parameter')
      assert.equal(errorOf(response).field, 'targetTriangleCount')
    }
  })

  test('smooth：拉普拉斯/陶宾、保边界/保特征开关与统计形状', async () => {
    const planeId = await createFrom(gridPlane(4, 2))
    const smooth = await service.smooth({ meshId: planeId, iterations: 3, preserveFeatures: false })
    assert.equal(smooth.status, 200)
    const info = infoOf(smooth)
    const stats = smooth.body['stats'] as {
      method: string
      iterations: number
      movedVertices: number
      pinnedBoundaryVertices: number
      maxDisplacement: number
      manifold: boolean
    }
    assert.equal(stats.method, 'laplacian')
    assert.equal(stats.iterations, 3)
    assert.equal(info.triangleCount, 16, '平滑不改拓扑')
    assert.equal(stats.pinnedBoundaryVertices, 12, '4×2 平面边界 12 个顶点')
    assert.equal(stats.manifold, false, '开口平面仍非流形')
    assert.ok(Number.isFinite(stats.maxDisplacement))

    const taubin = await service.smooth({ meshId: planeId, method: 'taubin', iterations: 2 })
    assert.equal(taubin.status, 200)
    assert.equal((taubin.body['stats'] as { method: string }).method, 'taubin')

    // 立方体保特征：8 个顶点全钉住，体积 1。
    const cubeId = await createCube()
    const cubeSmooth = await service.smooth({ meshId: cubeId, iterations: 5 })
    assert.equal(cubeSmooth.status, 200)
    const cubeStats = cubeSmooth.body['stats'] as {
      movedVertices: number
      pinnedFeatureVertices: number
      volumeBefore: number
      volumeAfter: number
    }
    assert.equal(cubeStats.pinnedFeatureVertices, 8)
    assert.equal(cubeStats.movedVertices, 0)
    close(cubeStats.volumeAfter, 1)
    assert.equal(measureOf(await service.measure({ meshId: cubeId })).triangleCount, 12)
  })

  test('smooth 参数矩阵 → 400 + 精确 field', async () => {
    const meshId = await createCube()
    const invalid: readonly { body: Record<string, unknown>; field: string }[] = [
      { body: { method: 'bilateral' }, field: 'method' },
      { body: { iterations: 0 }, field: 'iterations' },
      { body: { iterations: 101 }, field: 'iterations' },
      { body: { iterations: 1.5 }, field: 'iterations' },
      { body: { factor: 0 }, field: 'factor' },
      { body: { factor: 1.5 }, field: 'factor' },
      { body: { preserveBoundary: 1 }, field: 'preserveBoundary' },
      { body: { preserveFeatures: 'on' }, field: 'preserveFeatures' },
      { body: { featureAngleDeg: 0 }, field: 'featureAngleDeg' },
    ]
    for (const { body, field } of invalid) {
      const response = await service.smooth({ meshId, ...body })
      assert.equal(response.status, 400, field)
      assert.equal(errorOf(response).field, field)
    }
    const notFound = await service.smooth({ meshId: 'mesh-999999' })
    assert.equal(notFound.status, 404)
    assert.equal(errorOf(notFound).code, 'mesh-not-found')
  })

  test('remesh targetTriangleCount：目标 96 → 实际接近、统计回显目标与换算边长', async () => {
    const meshId = await createCube()
    const response = await service.remesh({ meshId, targetTriangleCount: 96 })
    assert.equal(response.status, 200)
    const info = infoOf(response)
    const stats = response.body['stats'] as {
      beforeTriangles: number
      afterTriangles: number
      targetTriangleCount: number | null
      targetEdgeLength: number
      iterations: number
      warnings: string[]
    }
    assert.equal(stats.beforeTriangles, 12)
    assert.equal(stats.targetTriangleCount, 96)
    assert.equal(stats.afterTriangles, info.triangleCount)
    assert.ok(
      Math.abs(stats.targetEdgeLength - Math.sqrt(24 / (Math.sqrt(3) * 96))) < 1e-6,
      `换算边长 ${stats.targetEdgeLength}`,
    )
    assert.ok(
      Math.abs(info.triangleCount - 96) / 96 < 0.25,
      `实际 ${info.triangleCount} 应接近 96`,
    )
    assert.equal(info.manifold, true)
    assert.ok(Array.isArray(stats.warnings))
  })

  test('remesh 目标边长与目标面数互斥；路由包含 /smooth', async () => {
    const meshId = await createCube()
    const both = await service.remesh({
      meshId,
      targetEdgeLength: 0.25,
      targetTriangleCount: 96,
    })
    assert.equal(both.status, 400)
    assert.equal(errorOf(both).field, 'targetTriangleCount')
    assert.deepEqual(resolveMeshRoute('POST', '/api/mesh/smooth'), {
      kind: 'action',
      action: 'smooth',
    })
  })
})

describe('网格：M1 编辑（weld / unweld / cleanup / normals / fill-holes / boundary）', () => {
  async function createFrom(mesh: MeshData): Promise<string> {
    const response = await service.create({
      positions: Array.from(mesh.positions),
      indices: Array.from(mesh.indices),
    })
    assert.equal(response.status, 200)
    return infoOf(response).meshId
  }

  test('weld：angle 180 焊回 8 顶点 / angle 30 保住硬边 24 顶点；源网格保留', async () => {
    const expanded = expandedCube()
    const sourceId = await createFrom(expanded)
    assert.equal(measureOf(await service.measure({ meshId: sourceId })).triangleCount, 12)

    const all = await service.weld({ meshId: sourceId, angleDeg: 180 })
    assert.equal(all.status, 200)
    const welded = editOf(all)
    assert.equal(welded.info.vertexCount, 8)
    assert.equal(welded.stats.weldedVertices, 28)
    assert.equal(welded.stats.manifold, true)
    assert.equal(welded.stats.boundaryEdges, 0)
    close(welded.info.volume, 1)

    const hard = await service.weld({ meshId: sourceId, angleDeg: 30 })
    assert.equal(hard.status, 200)
    const kept = editOf(hard)
    assert.equal(kept.info.vertexCount, 24)
    assert.equal(kept.stats.weldedVertices, 12)
    assert.ok(kept.stats.boundaryEdges > 0)
    assert.notEqual(kept.info.meshId, welded.info.meshId)

    // 输入网格保留：仍是 36 顶点。
    const sourceMesh = meshOf(await service.read({ meshId: sourceId }))
    assert.equal(sourceMesh.positions.length, 36 * 3)
  })

  test('weld 参数矩阵：负容差 / 0 度 / 181 度都 400 + 精确 field', async () => {
    const meshId = await createCube()
    for (const [body, field] of [
      [{ meshId, tolerance: -0.001 }, 'tolerance'],
      [{ meshId, angleDeg: 0 }, 'angleDeg'],
      [{ meshId, angleDeg: 181 }, 'angleDeg'],
    ] as const) {
      const response = await service.weld(body)
      assert.equal(response.status, 400, `${field} 应回 400`)
      assert.equal(errorOf(response).code, 'mesh-invalid-parameter')
      assert.equal(errorOf(response).field, field)
    }
    assert.equal(errorOf(await service.weld({ meshId: 'mesh-999999' })).code, 'mesh-not-found')
  })

  test('unweld：角度拆 24 顶点 / 选中顶面环边拆 12 顶点、8 条边界边', async () => {
    const meshId = await createCube()
    const byAngle = await service.unweld({ meshId, mode: 'angle', angleDeg: 30 })
    assert.equal(byAngle.status, 200)
    const angleEdit = editOf(byAngle)
    assert.equal(angleEdit.info.vertexCount, 24)
    assert.equal(angleEdit.info.triangleCount, 12)
    assert.equal(angleEdit.stats.unweldedVertices, 16)
    assert.equal(angleEdit.stats.boundaryEdges, 24)
    assert.equal(angleEdit.stats.manifold, false)

    const byEdges = await service.unweld({
      meshId,
      mode: 'edges',
      edges: [
        [4, 5],
        [5, 6],
        [6, 7],
        [4, 7],
      ],
    })
    assert.equal(byEdges.status, 200)
    const edgeEdit = editOf(byEdges)
    assert.equal(edgeEdit.info.vertexCount, 12)
    assert.equal(edgeEdit.stats.boundaryEdges, 8)
    assert.equal(edgeEdit.stats.unweldedVertices, 4)
  })

  test('unweld 参数矩阵：未知 mode / 空 edges / 越界 field 400', async () => {
    const meshId = await createCube()
    const badMode = await service.unweld({ meshId, mode: 'faces' })
    assert.equal(badMode.status, 400)
    assert.equal(errorOf(badMode).field, 'mode')
    const emptyEdges = await service.unweld({ meshId, mode: 'edges', edges: [] })
    assert.equal(emptyEdges.status, 400)
    assert.equal(errorOf(emptyEdges).field, 'edges')
    const badShape = await service.unweld({ meshId, mode: 'edges', edges: [[0]] })
    assert.equal(badShape.status, 400)
    assert.equal(errorOf(badShape).field, 'edges[0]')
    const outOfRange = await service.unweld({ meshId, mode: 'edges', edges: [[0, 99]] })
    assert.equal(outOfRange.status, 400)
    assert.equal(errorOf(outOfRange).code, 'mesh-invalid-parameter')
  })

  test('cleanup：删 1 个重复面 + 1 个退化面 + 1 个孤立顶点', async () => {
    const cube = unitCube()
    const indices = [...cube.indices, cube.indices[2] ?? 2, cube.indices[1] ?? 1, cube.indices[0] ?? 0]
    indices.push(0, 0, 1)
    const positions = [...cube.positions, 9, 9, 9]
    const dirty = buildMeshData(positions, indices)
    const meshId = await createFrom(dirty)

    const response = await service.cleanup({ meshId })
    assert.equal(response.status, 200)
    const edited = editOf(response)
    assert.equal(edited.info.triangleCount, 12)
    assert.equal(edited.info.vertexCount, 8)
    assert.equal(edited.stats.removedTriangles, 2)
    assert.equal(edited.stats.duplicateTriangles, 1)
    assert.equal(edited.stats.removedVertices, 1)
    close(edited.info.volume, 1)
  })

  test('normals：flip 后 read 的有向体积变负，unify 再翻回正', async () => {
    const meshId = await createCube()
    const flipped = await service.normals({ meshId, mode: 'flip' })
    assert.equal(flipped.status, 200)
    const flipEdit = editOf(flipped)
    assert.equal(flipEdit.stats.flippedTriangles, 12)
    const flippedMesh = meshOf(await service.read({ meshId: flipEdit.info.meshId }))
    close(computeVolume(flippedMesh), -1)

    const unified = await service.normals({ meshId: flipEdit.info.meshId, mode: 'unify' })
    assert.equal(unified.status, 200)
    const unifyEdit = editOf(unified)
    assert.equal(unifyEdit.stats.flippedTriangles, 12)
    const unifiedMesh = meshOf(await service.read({ meshId: unifyEdit.info.meshId }))
    close(computeVolume(unifiedMesh), 1)

    const badMode = await service.normals({ meshId, mode: 'twist' })
    assert.equal(badMode.status, 400)
    assert.equal(errorOf(badMode).field, 'mode')
  })

  test('fill-holes：缺一个三角形 → 补 1 洞、边界归零、体积 1', async () => {
    const open = openCube()
    const meshId = await createFrom(open)
    const response = await service.fillHoles({ meshId })
    assert.equal(response.status, 200)
    const edited = editOf(response)
    assert.equal(edited.stats.filledHoles, 1)
    assert.equal(edited.stats.addedTriangles, 3)
    assert.equal(edited.stats.boundaryEdges, 0)
    assert.equal(edited.stats.manifold, true)
    assert.equal(edited.info.triangleCount, 14)
    close(edited.info.volume, 1)
    // 源网格保留：仍是 11 个三角形、3 条边界边。
    const sourceBoundary = boundaryOf(await service.boundary({ meshId }))
    assert.equal(sourceBoundary.boundaryEdges, 3)
  })

  test('fill-holes：边界环超过 maxBoundaryEdges 时跳过并计数', async () => {
    const cube = unitCube()
    const open = buildMeshData(cube.positions, cube.indices.slice(0, cube.indices.length - 6))
    const meshId = await createFrom(open)
    const response = await service.fillHoles({ meshId, maxBoundaryEdges: 3 })
    assert.equal(response.status, 200)
    const edited = editOf(response)
    assert.equal(edited.stats.filledHoles, 0)
    assert.equal(edited.stats.skippedHoles, 1)
    assert.equal(edited.stats.boundaryEdges, 4)
    const tooSmall = await service.fillHoles({ meshId, maxBoundaryEdges: 2 })
    assert.equal(tooSmall.status, 400)
    assert.equal(errorOf(tooSmall).field, 'maxBoundaryEdges')
  })

  test('boundary：开口网格 3 条边 1 个环；闭合立方体 0 边 0 环（只读）', async () => {
    const openId = await createFrom(openCube())
    const openBoundary = boundaryOf(await service.boundary({ meshId: openId }))
    assert.equal(openBoundary.boundaryEdges, 3)
    assert.equal(openBoundary.edges.length, 3)
    assert.equal(openBoundary.loops.length, 1)
    assert.equal(openBoundary.loops[0]?.length, 3)

    const cubeId = await createCube()
    const cubeBoundary = boundaryOf(await service.boundary({ meshId: cubeId }))
    assert.equal(cubeBoundary.boundaryEdges, 0)
    assert.equal(cubeBoundary.loops.length, 0)
    // 只读：不产生新网格、源网格 id 仍可 measure。
    assert.equal(measureOf(await service.measure({ meshId: cubeId })).triangleCount, 12)
  })
})

describe('网格：导出 / 导入（OBJ / STL / PLY 往返）', () => {
  test('三种格式都能 export → import 回体积 1、12 三角形', async () => {
    const meshId = await createCube()
    for (const format of ['obj', 'stl', 'ply'] as const) {
      const exported = await service.exportMesh({ meshId, format })
      assert.equal(exported.status, 200)
      assert.equal(exported.body['filename'], `${meshId}.${format}`)
      const bytesBase64 = exported.body['bytesBase64']
      assert.ok(typeof bytesBase64 === 'string' && bytesBase64.length > 0)
      assert.doesNotThrow(() => JSON.stringify(exported.body))

      const imported = await service.importMesh({ format, bytesBase64 })
      assert.equal(imported.status, 200)
      const info = infoOf(imported)
      assert.equal(info.triangleCount, 12)
      assert.equal(info.manifold, true)
      close(info.volume, 1, 1e-6)
    }
  })

  test('未知导出格式 → 400 mesh-unsupported-format；坏 base64 → 400 mesh-invalid-parameter', async () => {
    const meshId = await createCube()
    const badFormat = await service.exportMesh({ meshId, format: 'gltf' })
    assert.equal(badFormat.status, 400)
    assert.equal(errorOf(badFormat).code, 'mesh-unsupported-format')
    assert.equal(errorOf(badFormat).field, 'format')

    const badBytes = await service.importMesh({ format: 'obj', bytesBase64: '!!!not-base64!!!' })
    assert.equal(badBytes.status, 400)
    assert.equal(errorOf(badBytes).code, 'mesh-invalid-parameter')
    assert.equal(errorOf(badBytes).field, 'bytesBase64')
  })
})

describe('网格：错误矩阵 / 上限 / 路由', () => {
  test('缺 meshId 400、未知 id 404、重复 dispose 200 + false', async () => {
    const missing = await service.measure({})
    assert.equal(missing.status, 400)
    assert.equal(errorOf(missing).code, 'mesh-invalid-parameter')
    assert.equal(errorOf(missing).field, 'meshId')

    const notFound = await service.measure({ meshId: 'mesh-99999' })
    assert.equal(notFound.status, 404)
    assert.equal(errorOf(notFound).code, 'mesh-not-found')

    const meshId = await createCube()
    const first = await service.dispose({ meshId })
    assert.equal(first.status, 200)
    assert.equal(first.body['disposed'], true)
    const second = await service.dispose({ meshId })
    assert.equal(second.status, 200)
    assert.equal(second.body['disposed'], false)
  })

  test('wasm 装载失败 → 503 mesh-unavailable（懒加载单例只装一次）', async () => {
    let attempts = 0
    const failing = createMeshService(
      createLazyMeshKernel(async () => {
        attempts += 1
        throw new Error('manifold-3d wasm 缺失')
      }),
    )
    const mesh = unitCube()
    const response = await failing.create({
      positions: Array.from(mesh.positions),
      indices: Array.from(mesh.indices),
    })
    assert.equal(response.status, 503)
    assert.equal(errorOf(response).code, 'mesh-unavailable')
    assert.match(errorOf(response).message, /manifold-3d wasm 缺失/)
    // 失败不缓存在调用方之外：每次请求都会重新尝试装载（这里只断言确实走了装载）。
    assert.equal(attempts, 1)
  })

  test('网格解码后超过 16 MB → 413 mesh-too-large（base64 在解码前就被拦下）', async () => {
    // 约 22 MB 的 base64：按字符数估算解码后 > 16 MB，服务不应先解码再报错。
    const oversized = 'A'.repeat(Math.ceil(GEO_MESH_MAX_BYTES / 3) * 4 + 4)
    const response = await service.create({
      positionsBase64: oversized,
      indicesBase64: 'AAAA',
    })
    assert.equal(response.status, 413)
    assert.equal(errorOf(response).code, 'mesh-too-large')
  })

  test('路由判定：POST /api/mesh 是 create；非 POST / 未知子路径 / 未知 action → 404', async () => {
    assert.deepEqual(resolveMeshRoute('POST', '/api/mesh'), { kind: 'action', action: 'create' })
    assert.deepEqual(resolveMeshRoute('POST', '/api/mesh/boolean'), {
      kind: 'action',
      action: 'boolean',
    })
    assert.deepEqual(resolveMeshRoute('POST', '/api/mesh/read'), {
      kind: 'action',
      action: 'read',
    })
    assert.deepEqual(resolveMeshRoute('POST', '/api/mesh/remesh'), {
      kind: 'action',
      action: 'remesh',
    })

    const cases = [
      resolveMeshRoute('GET', '/api/mesh'),
      resolveMeshRoute('DELETE', '/api/mesh/dispose'),
      resolveMeshRoute('POST', '/api/mesh/explode'),
      resolveMeshRoute('POST', '/api/mesh/boolean/extra'),
    ]
    for (const route of cases) {
      assert.equal(route.kind, 'response')
      if (route.kind !== 'response') continue
      assert.equal(route.response.status, 404)
      assert.equal(errorOf(route.response).code, 'mesh-unknown-route')
    }

    const dispatched = await dispatchMeshAction(service, 'explode', {})
    assert.equal(dispatched.status, 404)
    assert.equal(errorOf(dispatched).code, 'mesh-unknown-route')

    // dispatch 直达 remesh：缺 meshId 仍走字段校验 → 400（与路由表一致）。
    const remeshDispatched = await dispatchMeshAction(service, 'remesh', { targetEdgeLength: 0.25 })
    assert.equal(remeshDispatched.status, 400)
    assert.equal(errorOf(remeshDispatched).field, 'meshId')
    assert.doesNotThrow(() => JSON.stringify(dispatched.body))
  })
})

describe('网格：M5/P253 只读分析（曲率 / 拔模 / 统计 / 边）', () => {
  async function createFrom(mesh: MeshData): Promise<string> {
    const response = await service.create({
      positions: Array.from(mesh.positions),
      indices: Array.from(mesh.indices),
    })
    assert.equal(response.status, 200)
    return infoOf(response).meshId
  }

  test('curvature 高斯：闭合立方体总角亏 4π，values 是普通数组（长度=顶点数）', async () => {
    const meshId = await createFrom(unitCube())
    const response = await service.analyze({ meshId, kind: 'curvature' })
    assert.equal(response.status, 200)
    const analysis = analysisOf(response)
    assert.equal(analysis['kind'], 'curvature')
    assert.equal(analysis['curvature'], 'gaussian')
    const values = analysis['values']
    assert.ok(Array.isArray(values), 'values 必须序列化成普通数组')
    assert.equal((values as number[]).length, 8)
    assert.ok((values as number[]).every((value) => Number.isFinite(value)))
    close(Number(analysis['totalAngleDefect']), Math.PI * 4, 1e-9)
    assert.equal(analysis['boundaryVertices'], 0)
    assert.ok(Number(analysis['mean']) > 0)
    // 路由与 dispatch 都认 analyze。
    assert.deepEqual(resolveMeshRoute('POST', '/api/mesh/analyze'), {
      kind: 'action',
      action: 'analyze',
    })
    const dispatched = await dispatchMeshAction(service, 'analyze', { meshId, kind: 'curvature' })
    assert.equal(dispatched.status, 200)
    assert.doesNotThrow(() => JSON.stringify(dispatched.body))
  })

  test('curvature 平均：开口平面 8 个边界顶点 / 1 个内部顶点，值全部有限', async () => {
    const meshId = await createFrom(gridPlane(2, 2))
    const response = await service.analyze({ meshId, kind: 'curvature', curvature: 'mean' })
    assert.equal(response.status, 200)
    const analysis = analysisOf(response)
    assert.equal(analysis['curvature'], 'mean')
    assert.equal(analysis['boundaryVertices'], 8)
    assert.equal(analysis['interiorVertices'], 1)
    const values = analysis['values'] as number[]
    assert.equal(values.length, 9)
    assert.ok(values.every((value) => Number.isFinite(value)))
  })

  test('draft：+Z 拉拔的立方体竖直 8 / 水平 4 / 倒扣 2；换方向后计数不变', async () => {
    const meshId = await createFrom(unitCube())
    const response = await service.analyze({ meshId, kind: 'draft' })
    assert.equal(response.status, 200)
    const analysis = analysisOf(response)
    assert.equal(analysis['faceCount'], 12)
    assert.equal(analysis['verticalFaces'], 8)
    assert.equal(analysis['horizontalFaces'], 4)
    assert.equal(analysis['undercutFaces'], 2)
    assert.deepEqual(analysis['direction'], [0, 0, 1])
    assert.equal(analysis['min'], -90)
    assert.equal(analysis['max'], 90)
    assert.equal((analysis['values'] as number[]).length, 12)

    const sideways = await service.analyze({
      meshId,
      kind: 'draft',
      direction: [2, 0, 0],
      toleranceDeg: 1,
    })
    const side = analysisOf(sideways)
    assert.deepEqual(side['direction'], [1, 0, 0])
    assert.equal(side['verticalFaces'], 8)
    assert.equal(side['horizontalFaces'], 4)
    assert.equal(side['undercutFaces'], 2)
    assert.equal(side['toleranceDeg'], 1)
  })

  test('statistics：立方体体积 1 / 面积 6 / 质心 0.5 / 惯性矩 1/6 / 无 warning', async () => {
    const meshId = await createFrom(unitCube())
    const response = await service.analyze({ meshId, kind: 'statistics' })
    assert.equal(response.status, 200)
    const analysis = analysisOf(response)
    close(Number(analysis['volume']), 1)
    close(Number(analysis['absVolume']), 1)
    close(Number(analysis['area']), 6)
    assert.equal(analysis['edgeCount'], 18)
    assert.equal(analysis['boundaryEdges'], 0)
    assert.equal(analysis['nonManifoldEdges'], 0)
    assert.deepEqual(analysis['areaCentroid'], [0.5, 0.5, 0.5])
    const mass = analysis['massProperties'] as Record<string, unknown>
    assert.equal(mass['watertight'], true)
    assert.deepEqual(mass['centroid'], [0.5, 0.5, 0.5])
    const inertia = mass['inertia'] as Record<string, number>
    close(Number(inertia['xx']), 1 / 6)
    close(Number(inertia['yy']), 1 / 6)
    close(Number(inertia['zz']), 1 / 6)
    assert.deepEqual(analysis['warnings'], [])
  })

  test('statistics 可关惯性矩；开口平面给 warning 与 null 质心', async () => {
    const cubeId = await createFrom(unitCube())
    const withoutInertia = analysisOf(
      await service.analyze({ meshId: cubeId, kind: 'statistics', includeInertia: false }),
    )
    const mass = withoutInertia['massProperties'] as Record<string, unknown>
    assert.equal(mass['inertia'], null)
    assert.deepEqual(mass['centroid'], [0.5, 0.5, 0.5])

    const planeId = await createFrom(gridPlane(2, 2))
    const plane = analysisOf(await service.analyze({ meshId: planeId, kind: 'statistics' }))
    const planeMass = plane['massProperties'] as Record<string, unknown>
    assert.equal(planeMass['centroid'], null)
    assert.equal(planeMass['inertia'], null)
    assert.ok((plane['warnings'] as string[]).length >= 1)
    assert.equal(plane['boundaryEdges'], 8)
    close(Number(plane['volume']), 0, 1e-12)
  })

  test('edges：开口平面 8 条边界边，请求线段时才返回坐标数组', async () => {
    const meshId = await createFrom(gridPlane(2, 2))
    const withoutSegments = analysisOf(await service.analyze({ meshId, kind: 'edges' }))
    assert.equal(withoutSegments['boundaryEdges'], 8)
    assert.equal(withoutSegments['nonManifoldEdges'], 0)
    assert.equal(withoutSegments['boundarySegments'], null)

    const withSegments = analysisOf(
      await service.analyze({ meshId, kind: 'edges', includeSegments: true }),
    )
    const segments = withSegments['boundarySegments'] as number[]
    assert.equal(segments.length, 8 * 6)
    assert.ok(segments.every((value) => Number.isFinite(value)))
  })

  test('分析只读：连跑两次不产生新网格、不改变源网格', async () => {
    const meshId = await createFrom(unitCube())
    const before = measureOf(await service.measure({ meshId }))
    const first = await service.analyze({ meshId, kind: 'statistics' })
    const second = await service.analyze({ meshId, kind: 'statistics' })
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    const after = measureOf(await service.measure({ meshId }))
    assert.deepEqual(after, before)
    const read = meshOf(await service.read({ meshId }))
    assert.equal(read.positions.length, 8 * 3)
  })

  test('分析参数矩阵 → 400 + 精确 field；未知 meshId → 404', async () => {
    const meshId = await createFrom(unitCube())
    const cases: { body: Record<string, unknown>; field: string }[] = [
      { body: {}, field: 'kind' },
      { body: { kind: 'both' }, field: 'kind' },
      { body: { kind: 'curvature', curvature: 'both' }, field: 'curvature' },
      { body: { kind: 'draft', direction: [0, 0, 0] }, field: 'direction' },
      { body: { kind: 'draft', toleranceDeg: 91 }, field: 'toleranceDeg' },
      { body: { kind: 'statistics', includeInertia: 'yes' }, field: 'includeInertia' },
      { body: { kind: 'edges', includeSegments: 1 }, field: 'includeSegments' },
    ]
    for (const item of cases) {
      const response = await service.analyze({ meshId, ...item.body })
      assert.equal(response.status, 400, `${item.field} 应回 400`)
      assert.equal(errorOf(response).code, 'mesh-invalid-parameter')
      assert.equal(errorOf(response).field, item.field)
    }
    assert.equal(errorOf(await service.analyze({ meshId: 'mesh-999999', kind: 'edges' })).code, 'mesh-not-found')
  })
})

/* ─────────────────────────── 四边重网格（P288/M4c） ─────────────────────────── */

/** 真四边单位立方体（6 个四边形，外向）；与 bio-mesh 测试同一夹具。 */
function quadCube(): QuadMeshData {
  return {
    positions: Float32Array.from([
      0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
      0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
    ]),
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
    faceVertices: Uint32Array.from([
      0, 3, 2, 1,
      4, 5, 6, 7,
      0, 1, 5, 4,
      1, 2, 6, 5,
      2, 3, 7, 6,
      3, 0, 4, 7,
    ]),
  }
}

/** 假后端结果：真实质量报告 + 固定四边立方体（不依赖 wasm 也可锁 HTTP 契约）。 */
function fakeQuadResult(
  input: MeshData,
  targetEdgeLength: number,
): AutoRemesherQuadRemeshResult {
  const quadMesh = quadCube()
  const stats = quadMeshStats(quadMesh)
  const plan = planQuadRemesh(input, { targetEdgeLength })
  const quality = createQuadRemeshQualityReport({
    input,
    output: quadMesh,
    plan,
    backend: 'fake-quad-backend',
    elapsedMs: 12,
    rawFaceCount: 6,
    rawNonQuadFaceCount: 0,
  })
  return {
    quadMesh,
    stats,
    backend: 'fake-quad-backend',
    targetQuadCount: plan.targetQuadCount,
    targetEdgeLength: plan.targetEdgeLength,
    warnings: quadRemeshQualityWarnings(quality),
    quality,
  }
}

function fakeQuadProvider(): QuadRemeshBackendProvider {
  const backend: AutoRemesherQuadRemeshBackend = {
    id: 'fake-quad-backend',
    remesh: async (input, options) =>
      fakeQuadResult(input, options.targetEdgeLength ?? 1),
  }
  return {
    get: async () => backend,
    unavailableReason: () => null,
    artifact: () => null,
  }
}

describe('网格：四边重网格 /api/mesh/quadremesh（P288）', () => {
  const quadService = createMeshService(
    createLazyMeshKernel(async () => kernel),
    fakeQuadProvider(),
  )

  async function createFrom(mesh: MeshData): Promise<string> {
    const response = await quadService.create({
      positions: Array.from(mesh.positions),
      indices: Array.from(mesh.indices),
    })
    assert.equal(response.status, 200)
    return infoOf(response).meshId
  }

  function decodeUint32(text: string): number[] {
    const bytes = Buffer.from(text, 'base64')
    const values: number[] = []
    for (let offset = 0; offset + 3 < bytes.length; offset += 4) {
      values.push(bytes.readUInt32LE(offset))
    }
    return values
  }

  test('成功：三角化显示网格 + quad 拓扑 + 质量报告 + 提示面数偏差', async () => {
    const meshId = await createFrom(unitCube())
    const response = await quadService.quadremesh({
      meshId,
      targetEdgeLength: 1,
      targetQuadCount: 6,
    })
    assert.equal(response.status, 200)
    const info = infoOf(response)
    // 6 个四边形 → 扇形三角化 12 个三角；源网格保留。
    assert.equal(info.triangleCount, 12)
    const quad = response.body['quad'] as Record<string, unknown>
    assert.equal(quad['faceCount'], 6)
    assert.equal(quad['quadCount'], 6)
    const offsets = decodeUint32(quad['faceOffsetsBase64'] as string)
    assert.deepEqual(offsets, [0, 4, 8, 12, 16, 20, 24])
    assert.equal(decodeUint32(quad['faceVerticesBase64'] as string).length, 24)

    const quality = response.body['quality'] as Record<string, unknown>
    assert.equal(quality['quadRatio'], 1)
    assert.equal(quality['quadCount'], 6)
    assert.equal(quality['inputWatertight'], true)
    assert.ok(Array.isArray(quality['checks']) && quality['checks'].length >= 4)

    const stats = response.body['stats'] as Record<string, unknown>
    assert.equal(stats['targetEdgeLength'], 1)
    assert.equal(stats['inputTriangles'], 12)
    assert.equal(stats['hintTargetQuadCount'], 6)
    assert.equal(stats['hintDeviation'], 0)
    assert.ok((stats['elapsedMs'] as number) >= 0)
    assert.ok((stats['warnings'] as string[]).length >= 1) // 立方体角点奇异点
  })

  test('成功：不给提示面数时不回 hint 字段；新网格可 measure/read 且源网格保留', async () => {
    const meshId = await createFrom(unitCube())
    const response = await quadService.quadremesh({ meshId, targetEdgeLength: 1 })
    assert.equal(response.status, 200)
    const stats = response.body['stats'] as Record<string, unknown>
    assert.equal(stats['hintTargetQuadCount'], undefined)
    assert.equal(stats['hintDeviation'], undefined)
    const info = infoOf(response)
    const measured = measureOf(await quadService.measure({ meshId: info.meshId }))
    close(measured.volume, 1, 1e-6)
    const source = measureOf(await quadService.measure({ meshId }))
    assert.equal(source.triangleCount, 12)
  })

  test('参数矩阵 → 400 + 精确 field', async () => {
    const meshId = await createFrom(unitCube())
    const cases: { body: Record<string, unknown>; field: string }[] = [
      { body: {}, field: 'targetEdgeLength' },
      { body: { targetEdgeLength: 0 }, field: 'targetEdgeLength' },
      { body: { targetEdgeLength: -0.1 }, field: 'targetEdgeLength' },
      { body: { targetEdgeLength: '0.1' }, field: 'targetEdgeLength' },
      { body: { targetEdgeLength: 0.1, targetQuadCount: 0 }, field: 'targetQuadCount' },
      { body: { targetEdgeLength: 0.1, targetQuadCount: 1.5 }, field: 'targetQuadCount' },
    ]
    for (const item of cases) {
      const response = await quadService.quadremesh({ meshId, ...item.body })
      assert.equal(response.status, 400, `${item.field} 应回 400`)
      const error = errorOf(response)
      assert.equal(error.code, 'mesh-invalid-parameter')
      assert.equal(error.field, item.field)
    }
    const missing = await quadService.quadremesh({ targetEdgeLength: 0.1 })
    assert.equal(missing.status, 400)
    assert.equal(errorOf(missing).field, 'meshId')
  })

  test('wasm 未找到：503 mesh-unavailable，消息含构建方法（不伪造结果）', async () => {
    const disabled = createMeshService(
      createLazyMeshKernel(async () => kernel),
      {
        get: async () => null,
        unavailableReason: () =>
          '未找到 AutoRemesher wasm（BIO_QUADREMESH_WASM 或 /tmp/p260-quad-wasm）；构建：packages/bio-mesh/probe/build-wasm.sh',
        artifact: () => null,
      },
    )
    const meshId = await createId(disabled)
    const response = await disabled.quadremesh({ meshId, targetEdgeLength: 0.1 })
    assert.equal(response.status, 503)
    const error = errorOf(response)
    assert.equal(error.code, 'mesh-unavailable')
    assert.match(error.message, /build-wasm\.sh/)
  })

  test('后端闸门/失败：422 mesh-operation-failed，零写入', async () => {
    const meshErrorReason = {
      code: 'mesh-operation-failed' as const,
      message: '四边重网格被闸门拒绝：输入 999999 个三角超过上限 200000',
    }
    const failing = createMeshService(
      createLazyMeshKernel(async () => kernel),
      {
        get: async () => ({
          id: 'failing',
          remesh: async () => {
            throw meshErrorReason
          },
        }),
        unavailableReason: () => null,
        artifact: () => null,
      },
    )
    const meshId = await createId(failing)
    const before = measureOf(await failing.measure({ meshId }))
    const response = await failing.quadremesh({ meshId, targetEdgeLength: 0.1 })
    assert.equal(response.status, 422)
    assert.equal(errorOf(response).code, 'mesh-operation-failed')
    // 源网格未被改动。
    assert.deepEqual(measureOf(await failing.measure({ meshId })), before)
  })

  test('路由判定：POST /api/mesh/quadremesh 命中；GET / 未知子路径 404', () => {
    assert.deepEqual(resolveMeshRoute('POST', '/api/mesh/quadremesh'), {
      kind: 'action',
      action: 'quadremesh',
    })
    const get = resolveMeshRoute('GET', '/api/mesh/quadremesh')
    assert.equal(get.kind, 'response')
    if (get.kind === 'response') assert.equal(get.response.status, 404)
    const unknown = resolveMeshRoute('POST', '/api/mesh/quadremesh2')
    assert.equal(unknown.kind, 'response')
    if (unknown.kind === 'response') assert.equal(unknown.response.status, 404)
  })
})

/** 用给定 service 建一个单位立方体网格 id（四边重网格测试共用）。 */
async function createId(service: {
  create(body: unknown): Promise<MeshApiResponse>
}): Promise<string> {
  const cube = unitCube()
  const response = await service.create({
    positions: Array.from(cube.positions),
    indices: Array.from(cube.indices),
  })
  assert.equal(response.status, 200)
  return infoOf(response).meshId
}
