/**
 * `/api/geo/shape/*` 的**契约测试**（P170/M1b）。
 *
 * 锁的是用户与 HTTP 共同依赖的决策点，而不是行覆盖率：
 *
 *  - 四种 spec 都能建出 shape，响应回 shape info（含 length / area），且内核收到的
 *    是校验后的 spec（多余字段被剥掉、点数正确）；
 *  - 请求形状错误（非对象 / 缺 kind / 零长边 / 缺 shapeId / 缺 ray）一律 400
 *    `geo-invalid-parameter`，`field` 重定基到请求体里的实际字段；
 *  - tessellate 的参数原样透传，响应 mesh 的 TypedArray 已数组化、可直接 JSON 化；
 *  - ray 命中 / 未命中都回 200（`null` 是"没打到"，不是错误）；
 *  - dispose 幂等：内核回 false 时响应仍是 200 + `disposed:false`；
 *  - 内核错误保留 `solid-*` code，状态码由 `httpStatusOf` 映射（404 / 422 / 503）；
 *  - 未知 action 回 404 `geo-shape-unknown-route`（`server.ts` 只负责从 URL 切 action）。
 *
 * 这里用实现 `GeoShapeKernel` 的假内核，**不加载 wasm**；真机数字在
 * `solid-geo-kernel.integration.test.ts`。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import type {
  GeoShapeInfo,
  GeoShapeKernel,
  GeoShapeRayHit,
  GeoShapeSpec,
  MeshData,
  SolidBBox,
  SolidRay,
  TessellationOptions,
} from '@building-in-one/bio-solid'

import {
  createGeoShapeService,
  dispatchGeoShapeAction,
  meshToJson,
} from './geo-shape-api.ts'
import type { GeoShapeApiResponse, MeshJson } from './geo-shape-api.ts'

/** 失败响应里的错误信封（契约 §4：`{ok:false,error:{code,message,field?}}`）。 */
interface ErrorView {
  code: string
  message: string
  field?: string
}

/** 假内核用来摊平 spec 的确定性 info：不追求几何正确，只要求可断言、可区分。 */
function infoFor(shapeId: string, spec: GeoShapeSpec): GeoShapeInfo {
  const bounds: SolidBBox = { min: [0, 0, 0], max: [4, 2, 0] }
  const base: GeoShapeInfo = {
    shapeId,
    kind: spec.kind,
    bounds,
    faceCount: spec.kind === 'face' ? 1 : 0,
  }
  if (spec.kind === 'edge' || spec.kind === 'polyline') return { ...base, length: 4 }
  if (spec.kind === 'face') return { ...base, area: 8 }
  return base
}

/** 与真实内核同形状的最小网格；`edges.faceIds` 用来验证可选字段也能数组化。 */
const FAKE_MESH: MeshData = {
  positions: Float32Array.from([0, 0, 0, 4, 0, 0, 4, 2, 0]),
  normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: Uint32Array.from([0, 1, 2]),
  faceOfTriangle: Uint32Array.from([0]),
  edges: [
    {
      points: Float32Array.from([0, 0, 0, 4, 0, 0]),
      faceIds: Uint32Array.from([0]),
    },
  ],
}

/**
 * 假内核：记录调用并按需拒绝。
 *
 * `failure` 是 `unknown` 而不是 `SolidKernelError`：既要能模拟契约错误，也要能验证
 * "裸 Error / 字符串"会被 HTTP 层收敛成 `solid-operation-failed`（422）。
 */
class FakeGeoShapeKernel implements GeoShapeKernel {
  readonly created: GeoShapeSpec[] = []
  readonly updated: { shapeId: string; spec: GeoShapeSpec }[] = []
  readonly tessellations: { shapeId: string; options: TessellationOptions | undefined }[] = []
  readonly raycasts: { shapeId: string; ray: SolidRay }[] = []
  readonly disposed: string[] = []
  hit: GeoShapeRayHit | null = null
  /** true = 模拟"已经 dispose 过"（内核回 false）。 */
  disposeMiss = false
  /** 非 null 时所有方法都以它拒绝。 */
  failure: unknown = null

  #guard(): void {
    if (this.failure !== null) throw this.failure
  }

  async createGeoShape(spec: GeoShapeSpec): Promise<GeoShapeInfo> {
    this.#guard()
    this.created.push(spec)
    return infoFor(`shape-${this.created.length}`, spec)
  }

  async updateGeoShape(shapeId: string, spec: GeoShapeSpec): Promise<GeoShapeInfo> {
    this.#guard()
    this.updated.push({ shapeId, spec })
    return infoFor(shapeId, spec)
  }

  async tessellateGeoShape(
    shapeId: string,
    options?: TessellationOptions,
  ): Promise<{ mesh: MeshData; faceCount: number }> {
    this.#guard()
    this.tessellations.push({ shapeId, options })
    return { mesh: FAKE_MESH, faceCount: 1 }
  }

  async raycastGeoShape(shapeId: string, ray: SolidRay): Promise<GeoShapeRayHit | null> {
    this.#guard()
    this.raycasts.push({ shapeId, ray })
    return this.hit
  }

  async disposeGeoShape(shapeId: string): Promise<boolean> {
    this.#guard()
    this.disposed.push(shapeId)
    return !this.disposeMiss
  }
}

function makeService(): { kernel: FakeGeoShapeKernel; service: ReturnType<typeof createGeoShapeService> } {
  const kernel = new FakeGeoShapeKernel()
  return { kernel, service: createGeoShapeService(kernel) }
}

function shapeOf(response: GeoShapeApiResponse): GeoShapeInfo {
  assert.equal(response.body['ok'], true)
  const value = response.body['shape']
  assert.ok(value !== undefined, '成功响应必须带 shape')
  return value as GeoShapeInfo
}

function meshOf(response: GeoShapeApiResponse): MeshJson {
  assert.equal(response.body['ok'], true)
  const value = response.body['mesh']
  assert.ok(value !== undefined, '成功响应必须带 mesh')
  return value as MeshJson
}

function errorOf(response: GeoShapeApiResponse): ErrorView {
  assert.equal(response.body['ok'], false)
  const value = response.body['error']
  assert.ok(value !== null && typeof value === 'object', '失败响应必须带 error 对象')
  return value as ErrorView
}

describe('建 shape：四种 spec', () => {
  test('vertex / edge / polyline / face 都回 200 + shape info', async () => {
    const { kernel, service } = makeService()

    const vertex = await service.create({ kind: 'vertex', point: [1, 2, 3] })
    assert.equal(vertex.status, 200)
    const vertexShape = shapeOf(vertex)
    assert.equal(vertexShape.shapeId, 'shape-1')
    assert.equal(vertexShape.kind, 'vertex')
    assert.equal(vertexShape.faceCount, 0)
    // vertex 不该带 length / area（info 的字段是"按 kind 出现"）。
    assert.equal(vertexShape.length, undefined)
    assert.equal(vertexShape.area, undefined)
    assert.deepEqual(kernel.created[0], { kind: 'vertex', point: [1, 2, 3] })

    const edge = await service.create({ kind: 'edge', start: [0, 0, 0], end: [4, 0, 0] })
    assert.equal(edge.status, 200)
    assert.equal(shapeOf(edge).shapeId, 'shape-2')
    assert.equal(shapeOf(edge).kind, 'edge')
    assert.equal(shapeOf(edge).length, 4)
    assert.deepEqual(kernel.created[1], { kind: 'edge', start: [0, 0, 0], end: [4, 0, 0] })

    const polyline = await service.create({
      kind: 'polyline',
      points: [
        [0, 0, 0],
        [4, 0, 0],
        [4, 2, 0],
      ],
      closed: true,
    })
    assert.equal(polyline.status, 200)
    assert.equal(shapeOf(polyline).kind, 'polyline')
    assert.equal(shapeOf(polyline).length, 4)
    assert.deepEqual(kernel.created[2], {
      kind: 'polyline',
      points: [
        [0, 0, 0],
        [4, 0, 0],
        [4, 2, 0],
      ],
      closed: true,
    })

    // 4 × 2 的矩形面：面积 8 m²，面数 1。
    const facePoints = [
      [0, 0, 0],
      [4, 0, 0],
      [4, 2, 0],
      [0, 2, 0],
    ]
    const face = await service.create({ kind: 'face', points: facePoints })
    assert.equal(face.status, 200)
    const faceShape = shapeOf(face)
    assert.equal(faceShape.kind, 'face')
    assert.equal(faceShape.faceCount, 1)
    assert.equal(faceShape.area, 8)
    assert.deepEqual(faceShape.bounds, { min: [0, 0, 0], max: [4, 2, 0] })
    assert.deepEqual(kernel.created[3], { kind: 'face', points: facePoints })
    // 成功响应必须能直接 JSON 化（范围/长度都是普通数字，没有 TypedArray）。
    assert.doesNotThrow(() => JSON.stringify(face.body))
  })

  test('请求体不是对象 → 400 geo-invalid-parameter，field=body', async () => {
    const { kernel, service } = makeService()
    for (const body of [null, [1, 2, 3], 'vertex', 42, undefined]) {
      const response = await service.create(body)
      assert.equal(response.status, 400)
      const error = errorOf(response)
      assert.equal(error.code, 'geo-invalid-parameter')
      assert.equal(error.field, 'body')
    }
    assert.equal(kernel.created.length, 0)
  })

  test('缺 kind / 零长边 / 面点数不够 → 400，field 重定基到请求体字段', async () => {
    const { kernel, service } = makeService()

    const missingKind = await service.create({ point: [0, 0, 0] })
    assert.equal(missingKind.status, 400)
    assert.equal(errorOf(missingKind).code, 'geo-invalid-parameter')
    assert.equal(errorOf(missingKind).field, 'kind')
    assert.match(errorOf(missingKind).message, /shape kind/)

    const degenerate = await service.create({ kind: 'edge', start: [1, 1, 1], end: [1, 1, 1] })
    assert.equal(degenerate.status, 400)
    assert.equal(errorOf(degenerate).field, 'end')

    const shortFace = await service.create({
      kind: 'face',
      points: [
        [0, 0, 0],
        [1, 0, 0],
      ],
    })
    assert.equal(shortFace.status, 400)
    assert.equal(errorOf(shortFace).field, 'points')
    // 校验失败必须在进内核之前就停住（否则会白 spawn 一次 wasm worker）。
    assert.equal(kernel.created.length, 0)
  })
})

describe('update / tessellate / ray / dispose', () => {
  test('update：shapeId 与 shape 都透传，响应沿用内核 info', async () => {
    const { kernel, service } = makeService()
    const response = await service.update({
      shapeId: 'shape-7',
      shape: { kind: 'edge', start: [0, 0, 0], end: [0, 3, 0] },
    })
    assert.equal(response.status, 200)
    assert.equal(shapeOf(response).shapeId, 'shape-7')
    assert.equal(shapeOf(response).kind, 'edge')
    assert.equal(kernel.updated.length, 1)
    assert.equal(kernel.updated[0]?.shapeId, 'shape-7')
    assert.deepEqual(kernel.updated[0]?.spec, {
      kind: 'edge',
      start: [0, 0, 0],
      end: [0, 3, 0],
    })
  })

  test('update：缺 shapeId / 缺 shape → 400，field 指到实际字段', async () => {
    const { kernel, service } = makeService()

    const noId = await service.update({ shape: { kind: 'vertex', point: [0, 0, 0] } })
    assert.equal(noId.status, 400)
    assert.equal(errorOf(noId).field, 'shapeId')

    const noShape = await service.update({ shapeId: 'shape-1' })
    assert.equal(noShape.status, 400)
    assert.equal(errorOf(noShape).field, 'shape')
    assert.match(errorOf(noShape).message, /shape spec/)
    assert.equal(kernel.updated.length, 0)
  })

  test('tessellate：参数原样透传，响应 mesh 的 TypedArray 已数组化', async () => {
    const { kernel, service } = makeService()
    const response = await service.tessellate({
      shapeId: 'shape-2',
      chord: 0.02,
      angle: 0.3,
      lod: 'fine',
    })
    assert.equal(response.status, 200)
    assert.deepEqual(kernel.tessellations[0], {
      shapeId: 'shape-2',
      options: { chord: 0.02, angle: 0.3, lod: 'fine' },
    })
    assert.equal(response.body['faceCount'], 1)

    const mesh = meshOf(response)
    assert.equal(Array.isArray(mesh.positions), true)
    assert.deepEqual(mesh.positions, [0, 0, 0, 4, 0, 0, 4, 2, 0])
    assert.deepEqual(mesh.normals, [0, 0, 1, 0, 0, 1, 0, 0, 1])
    assert.deepEqual(mesh.indices, [0, 1, 2])
    assert.deepEqual(mesh.faceOfTriangle, [0])
    assert.deepEqual(mesh.edges[0]?.points, [0, 0, 0, 4, 0, 0])
    // 可选 faceIds 也要数组化，不能漏掉变成 TypedArray 混进 JSON。
    assert.deepEqual(mesh.edges[0]?.faceIds, [0])
    assert.doesNotThrow(() => JSON.stringify(response.body))
  })

  test('tessellate：没给网格参数时 options 是 undefined（不是空对象）', async () => {
    const { kernel, service } = makeService()
    const response = await service.tessellate({ shapeId: 'shape-3' })
    assert.equal(response.status, 200)
    assert.equal(kernel.tessellations[0]?.shapeId, 'shape-3')
    assert.equal(kernel.tessellations[0]?.options, undefined)
    assert.equal(response.body['faceCount'], 1)
  })

  test('tessellate：缺 shapeId → 400', async () => {
    const { service } = makeService()
    const response = await service.tessellate({ chord: 0.01 })
    assert.equal(response.status, 400)
    assert.equal(errorOf(response).code, 'geo-invalid-parameter')
    assert.equal(errorOf(response).field, 'shapeId')
  })

  test('ray：命中与未命中都回 200，ray 原样透传', async () => {
    const { kernel, service } = makeService()
    kernel.hit = { faceId: 0, point: [1, 1, 0], distance: 2, normal: [0, 0, 1] }

    const hitResponse = await service.ray({
      shapeId: 'shape-1',
      ray: { origin: [1, 1, -1], direction: [0, 0, 1] },
    })
    assert.equal(hitResponse.status, 200)
    assert.deepEqual(hitResponse.body['hit'], kernel.hit)
    assert.deepEqual(kernel.raycasts[0], {
      shapeId: 'shape-1',
      ray: { origin: [1, 1, -1], direction: [0, 0, 1] },
    })

    // 线/点 shape 在内核里按"没命中"处理：null 是 200，不是 404。
    kernel.hit = null
    const missResponse = await service.ray({
      shapeId: 'shape-1',
      ray: { origin: [0, 0, 0], direction: [1, 0, 0] },
    })
    assert.equal(missResponse.status, 200)
    assert.equal(missResponse.body['hit'], null)
  })

  test('ray：缺 ray / 坏 origin → 400，field 指到 ray 字段', async () => {
    const { kernel, service } = makeService()
    const noRay = await service.ray({ shapeId: 'shape-1' })
    assert.equal(noRay.status, 400)
    assert.equal(errorOf(noRay).code, 'geo-invalid-parameter')
    assert.equal(errorOf(noRay).field, 'ray')

    const badOrigin = await service.ray({
      shapeId: 'shape-1',
      ray: { origin: [0, 0], direction: [0, 0, 1] },
    })
    assert.equal(badOrigin.status, 400)
    assert.equal(errorOf(badOrigin).field, 'ray.origin')
    assert.equal(kernel.raycasts.length, 0)
  })

  test('dispose：true / false 都回 200（幂等），id 透传', async () => {
    const { kernel, service } = makeService()
    const first = await service.dispose({ shapeId: 'shape-1' })
    assert.equal(first.status, 200)
    assert.equal(first.body['disposed'], true)
    assert.deepEqual(kernel.disposed, ['shape-1'])

    kernel.disposeMiss = true
    const again = await service.dispose({ shapeId: 'shape-1' })
    assert.equal(again.status, 200)
    assert.equal(again.body['disposed'], false)

    const missingId = await service.dispose({})
    assert.equal(missingId.status, 400)
    assert.equal(errorOf(missingId).field, 'shapeId')
  })
})

describe('内核错误映射 / 未知 action', () => {
  test('shape 不存在（solid-body-not-found）→ 404，message 带 shapeId', async () => {
    const { kernel, service } = makeService()
    kernel.failure = {
      code: 'solid-body-not-found',
      message: 'shape 不存在或已 dispose：shape-99',
      field: 'shapeId',
    }
    const response = await service.tessellate({ shapeId: 'shape-99' })
    assert.equal(response.status, 404)
    const error = errorOf(response)
    assert.equal(error.code, 'solid-body-not-found')
    assert.match(error.message, /shape-99/)
    assert.equal(error.field, 'shapeId')
  })

  test('wasm 不可用（solid-kernel-unavailable）→ 503', async () => {
    const { kernel, service } = makeService()
    kernel.failure = {
      code: 'solid-kernel-unavailable',
      message: '三维内核被显式禁用（BIO_SOLID_DISABLE=1）。',
    }
    const response = await service.ray({
      shapeId: 'shape-1',
      ray: { origin: [0, 0, 0], direction: [0, 0, 1] },
    })
    assert.equal(response.status, 503)
    assert.equal(errorOf(response).code, 'solid-kernel-unavailable')
  })

  test('OCCT 失败（solid-operation-failed）→ 422；裸 Error 收敛成同码', async () => {
    const { kernel, service } = makeService()
    kernel.failure = { code: 'solid-operation-failed', message: 'BRep 三角化失败' }
    const contractFailure = await service.tessellate({ shapeId: 'shape-1' })
    assert.equal(contractFailure.status, 422)
    assert.equal(errorOf(contractFailure).code, 'solid-operation-failed')

    kernel.failure = new Error('wasm trap：out of memory')
    const bareFailure = await service.create({ kind: 'vertex', point: [0, 0, 0] })
    assert.equal(bareFailure.status, 422)
    const error = errorOf(bareFailure)
    assert.equal(error.code, 'solid-operation-failed')
    assert.match(error.message, /wasm trap/)
  })

  test('未知 action → 404 geo-shape-unknown-route', async () => {
    const { service } = makeService()
    const response = await dispatchGeoShapeAction(service, 'explode', {})
    assert.equal(response.status, 404)
    const error = errorOf(response)
    assert.equal(error.code, 'geo-shape-unknown-route')
    assert.match(error.message, /explode/)
  })

  test('meshToJson 不修改原网格（worker 的 TypedArray 仍可复用）', () => {
    const json = meshToJson(FAKE_MESH)
    assert.equal(json.positions.length, 9)
    assert.equal(FAKE_MESH.positions instanceof Float32Array, true)
    assert.equal(FAKE_MESH.positions.length, 9)
    assert.equal(FAKE_MESH.edges[0]?.points instanceof Float32Array, true)
  })
})
