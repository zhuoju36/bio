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

import { encodeBase64 } from '@zhuoju36/bio-solid'
import { buildMeshData } from '@zhuoju36/bio-mesh'
import type {
  MeshData,
  MeshInfo,
  MeshMeasure,
  MeshRepairResult,
} from '@zhuoju36/bio-mesh'
import { createManifoldMeshKernel } from '@zhuoju36/bio-mesh-manifold'
import { GEO_MESH_MAX_BYTES } from '@zhuoju36/bio-geo'

import {
  createLazyMeshKernel,
  createMeshService,
  dispatchMeshAction,
  resolveMeshRoute,
} from './mesh-api.ts'
import type { MeshApiResponse } from './mesh-api.ts'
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

function meshOf(response: MeshApiResponse): MeshJson {
  assert.equal(response.body['ok'], true)
  const value = response.body['mesh']
  assert.ok(value !== undefined, '成功响应必须带 mesh')
  return value as MeshJson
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

    const cases = [
      resolveMeshRoute('GET', '/api/mesh'),
      resolveMeshRoute('DELETE', '/api/mesh/dispose'),
      resolveMeshRoute('POST', '/api/mesh/weld'),
      resolveMeshRoute('POST', '/api/mesh/boolean/extra'),
    ]
    for (const route of cases) {
      assert.equal(route.kind, 'response')
      if (route.kind !== 'response') continue
      assert.equal(route.response.status, 404)
      assert.equal(errorOf(route.response).code, 'mesh-unknown-route')
    }

    const dispatched = await dispatchMeshAction(service, 'weld', {})
    assert.equal(dispatched.status, 404)
    assert.equal(errorOf(dispatched).code, 'mesh-unknown-route')
    assert.doesNotThrow(() => JSON.stringify(dispatched.body))
  })
})
