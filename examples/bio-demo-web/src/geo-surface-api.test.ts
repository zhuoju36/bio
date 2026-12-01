/**
 * `/api/geo/surface/*` 的**契约测试**（M3）。
 *
 * 锁的是用户与 HTTP 共同依赖的决策点，而不是行覆盖率：
 *
 *  - 六种 spec（planar / extrude / revolve / loft / sweep / patch）都能建出曲面，
 *    响应回 surface info（area / bounds / faceCount），且内核收到的是校验后的 spec
 *    （多余字段被剥掉）；成功响应能直接 JSON 化；
 *  - 请求形状错误（非对象 / 未知 kind / 退化多边形 / 零向量 / 越界角度 / 截面数
 *    不一致 / patch 边界数不对）一律 400 `geo-invalid-parameter`，`field` 重定基到
 *    请求体里的实际字段（去掉 `spec.` 前缀），且坏请求在进内核之前就停住；
 *  - tessellate 的参数原样透传，响应 mesh 的 TypedArray 已数组化、三角形数可数；
 *  - dispose 幂等：内核回 false 时响应仍是 200 + `disposed:false`；
 *  - 内核错误保留 `solid-*` code，状态码由 `httpStatusOf` 映射（404 / 422 / 503）；
 *  - 路由判定：非 POST、未知子路径、未知 action 都回 404 `geo-surface-unknown-route`
 *    （GET 也在此覆盖；`server.ts` 只负责写帧）。
 *
 * 这里用实现 `GeoSurfaceKernel` 的假内核，**不加载 wasm**；真机数字在
 * `solid-surface-kernel.integration.test.ts` 与本次冒烟里。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import type {
  GeoSurfaceInfo,
  GeoSurfaceKernel,
  GeoSurfaceKind,
  GeoSurfaceSpec,
  MeshData,
  SolidBBox,
  TessellationOptions,
} from '@building-in-one/bio-solid'

import {
  createGeoSurfaceService,
  dispatchGeoSurfaceAction,
  resolveGeoSurfaceRoute,
} from './geo-surface-api.ts'
import type { GeoSurfaceApiResponse } from './geo-surface-api.ts'
import { meshToJson } from './geo-shape-api.ts'
import type { MeshJson } from './geo-shape-api.ts'

/** 失败响应里的错误信封（契约：`{ok:false,error:{code,message,field?}}`）。 */
interface ErrorView {
  code: string
  message: string
  field?: string
}

/**
 * 假内核摊平出的确定性 info：不追求几何正确，只要求沿 kind 可区分。
 *
 * 面积值取真机语义（planar 4×2=8、extrude 4×2×2=40、sweep 2×1×5=34、
 * patch 4×2=8），这样测试断言读起来和验收口径一致；假内核不计算，只按表回。
 */
const INFO_BY_KIND: Record<GeoSurfaceKind, { area: number; faceCount: number }> = {
  planar: { area: 8, faceCount: 1 },
  extrude: { area: 40, faceCount: 6 },
  revolve: { area: 100.5309649148734, faceCount: 4 },
  loft: { area: 8, faceCount: 4 },
  sweep: { area: 34, faceCount: 6 },
  patch: { area: 8, faceCount: 1 },
}

const FAKE_BOUNDS: SolidBBox = { min: [0, 0, 0], max: [4, 2, 2] }

function infoFor(surfaceId: string, spec: GeoSurfaceSpec): GeoSurfaceInfo {
  const info = INFO_BY_KIND[spec.kind]
  return {
    surfaceId,
    kind: spec.kind,
    area: info.area,
    bounds: FAKE_BOUNDS,
    faceCount: info.faceCount,
  }
}

/** 与真实内核同形状的最小网格（2 个三角形、1 张面），`edges.faceIds` 验证可选字段。 */
const FAKE_MESH: MeshData = {
  positions: Float32Array.from([0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0]),
  normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
  faceOfTriangle: Uint32Array.from([0, 0]),
  edges: [
    { points: Float32Array.from([0, 0, 0, 4, 0, 0]), faceIds: Uint32Array.from([0]) },
    { points: Float32Array.from([4, 0, 0, 4, 2, 0]), faceIds: Uint32Array.from([0]) },
  ],
}

/**
 * 假曲面内核：记录调用并按需拒绝。
 *
 * `failure` 是 `unknown` 而不是 `SolidKernelError`：既要能模拟契约错误，也要能验证
 * "裸 Error / 字符串"会被 HTTP 层收敛成 `solid-operation-failed`（422）。
 */
class FakeGeoSurfaceKernel implements GeoSurfaceKernel {
  readonly created: GeoSurfaceSpec[] = []
  readonly tessellations: { surfaceId: string; options: TessellationOptions | undefined }[] = []
  readonly disposed: string[] = []
  /** true = 模拟"已经 dispose 过"（内核回 false）。 */
  disposeMiss = false
  /** 非 null 时所有方法都以它拒绝。 */
  failure: unknown = null

  #guard(): void {
    if (this.failure !== null) throw this.failure
  }

  async createGeoSurface(spec: GeoSurfaceSpec): Promise<GeoSurfaceInfo> {
    this.#guard()
    this.created.push(spec)
    return infoFor(`surface-${this.created.length}`, spec)
  }

  async tessellateGeoSurface(
    surfaceId: string,
    options?: TessellationOptions,
  ): Promise<{ mesh: MeshData; faceCount: number }> {
    this.#guard()
    this.tessellations.push({ surfaceId, options })
    return { mesh: FAKE_MESH, faceCount: 1 }
  }

  async disposeGeoSurface(surfaceId: string): Promise<boolean> {
    this.#guard()
    this.disposed.push(surfaceId)
    return !this.disposeMiss
  }
}

function makeService(): {
  kernel: FakeGeoSurfaceKernel
  service: ReturnType<typeof createGeoSurfaceService>
} {
  const kernel = new FakeGeoSurfaceKernel()
  return { kernel, service: createGeoSurfaceService(kernel) }
}

function surfaceOf(response: GeoSurfaceApiResponse): GeoSurfaceInfo {
  assert.equal(response.body['ok'], true)
  const value = response.body['surface']
  assert.ok(value !== undefined, '成功响应必须带 surface')
  return value as GeoSurfaceInfo
}

function meshOf(response: GeoSurfaceApiResponse): MeshJson {
  assert.equal(response.body['ok'], true)
  const value = response.body['mesh']
  assert.ok(value !== undefined, '成功响应必须带 mesh')
  return value as MeshJson
}

function errorOf(response: GeoSurfaceApiResponse): ErrorView {
  assert.equal(response.body['ok'], false)
  const value = response.body['error']
  assert.ok(value !== null && typeof value === 'object', '失败响应必须带 error 对象')
  return value as ErrorView
}

const RECT: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 2, 0],
  [0, 2, 0],
]

const REVOLVE_PROFILE: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [3, 0, 0],
  [3, 0, 2],
  [1, 0, 2],
]

const LOFT_SECTION: readonly (readonly [number, number, number])[] = [
  [0, 0, 1],
  [4, 0, 1],
  [4, 2, 1],
  [0, 2, 1],
]

const PATCH_BOUNDARIES: readonly (readonly (readonly [number, number, number])[])[] = [
  [
    [0, 0, 0],
    [4, 0, 0],
  ],
  [
    [4, 0, 0],
    [4, 2, 0],
  ],
  [
    [4, 2, 0],
    [0, 2, 0],
  ],
  [
    [0, 2, 0],
    [0, 0, 0],
  ],
]

/** 六种 kind 各一份最小合法 spec（面积/面数断言见 INFO_BY_KIND）。 */
const SPECS: readonly GeoSurfaceSpec[] = [
  { kind: 'planar', points: RECT },
  { kind: 'extrude', profile: RECT, vector: [0, 0, 2] },
  {
    kind: 'revolve',
    profile: REVOLVE_PROFILE,
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angle: 2 * Math.PI,
  },
  { kind: 'loft', sections: [RECT, LOFT_SECTION] },
  {
    kind: 'sweep',
    profile: RECT,
    path: [
      [0, 0, 0],
      [0, 0, 5],
    ],
  },
  { kind: 'patch', boundaries: PATCH_BOUNDARIES },
]

describe('建 surface：六种 spec', () => {
  test('planar / extrude / revolve / loft / sweep / patch 都回 200 + surface info', async () => {
    const { kernel, service } = makeService()

    for (let index = 0; index < SPECS.length; index += 1) {
      const spec = SPECS[index]
      assert.ok(spec !== undefined)
      const response = await service.create(spec)
      assert.equal(response.status, 200)
      const surface = surfaceOf(response)
      assert.equal(surface.surfaceId, `surface-${index + 1}`)
      assert.equal(surface.kind, spec.kind)
      assert.equal(surface.area, INFO_BY_KIND[spec.kind].area)
      assert.equal(surface.faceCount, INFO_BY_KIND[spec.kind].faceCount)
      assert.deepEqual(surface.bounds, FAKE_BOUNDS)
      // 内核收到的是校验后的 spec（点/向量是解析器重建的副本，值必须一致）。
      assert.deepEqual(kernel.created[index], spec)
      // 成功响应必须能直接 JSON 化（没有 TypedArray / undefined 混进去）。
      assert.doesNotThrow(() => JSON.stringify(response.body))
    }

    assert.equal(kernel.created.length, 6)
  })

  test('请求体不是对象 → 400 geo-invalid-parameter，field=body', async () => {
    const { kernel, service } = makeService()
    for (const body of [null, [1, 2, 3], 'planar', 42, undefined]) {
      const response = await service.create(body)
      assert.equal(response.status, 400)
      const error = errorOf(response)
      assert.equal(error.code, 'geo-invalid-parameter')
      assert.equal(error.field, 'body')
    }
    // 坏请求必须在进内核（spawn wasm）之前就停住。
    assert.equal(kernel.created.length, 0)
  })

  test('非法 spec → 400，field 去掉 spec. 前缀并指到实际字段', async () => {
    const { kernel, service } = makeService()

    const cases: { body: unknown; field: string }[] = [
      // 没有 kind。
      { body: { points: RECT }, field: 'kind' },
      // 未知 kind。
      { body: { kind: 'blob' }, field: 'kind' },
      // planar 少于 3 点。
      {
        body: {
          kind: 'planar',
          points: [
            [0, 0, 0],
            [1, 0, 0],
          ],
        },
        field: 'points',
      },
      // planar 点不共面。
      {
        body: {
          kind: 'planar',
          points: [
            [0, 0, 0],
            [4, 0, 0],
            [4, 2, 0],
            [0, 2, 1],
          ],
        },
        field: 'points[3]',
      },
      // extrude 零向量。
      { body: { kind: 'extrude', profile: RECT, vector: [0, 0, 0] }, field: 'vector' },
      // revolve 角度越界。
      {
        body: {
          kind: 'revolve',
          profile: REVOLVE_PROFILE,
          axisOrigin: [0, 0, 0],
          axisDirection: [0, 0, 1],
          angle: 0,
        },
        field: 'angle',
      },
      // loft 只有 1 个截面。
      { body: { kind: 'loft', sections: [RECT] }, field: 'sections' },
      // patch 边界不是 4 条。
      { body: { kind: 'patch', boundaries: [PATCH_BOUNDARIES[0]] }, field: 'boundaries' },
      // 闭合多边形重复首点。
      {
        body: {
          kind: 'planar',
          points: [...RECT, [0, 0, 0]],
        },
        field: 'points[4]',
      },
    ]

    for (const { body, field } of cases) {
      const response = await service.create(body)
      assert.equal(response.status, 400)
      const error = errorOf(response)
      assert.equal(error.code, 'geo-invalid-parameter')
      assert.equal(error.field, field, `field 不符：${error.message}`)
    }
    assert.equal(kernel.created.length, 0)
  })
})

describe('tessellate / dispose', () => {
  test('tessellate：参数原样透传，响应 mesh 的 TypedArray 已数组化', async () => {
    const { kernel, service } = makeService()
    const response = await service.tessellate({
      surfaceId: 'surface-2',
      chord: 0.02,
      angle: 0.3,
      lod: 'fine',
    })
    assert.equal(response.status, 200)
    assert.deepEqual(kernel.tessellations[0], {
      surfaceId: 'surface-2',
      options: { chord: 0.02, angle: 0.3, lod: 'fine' },
    })
    assert.equal(response.body['faceCount'], 1)

    const mesh = meshOf(response)
    assert.equal(Array.isArray(mesh.positions), true)
    assert.deepEqual(mesh.positions, [0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0])
    assert.deepEqual(mesh.normals, [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])
    // indices 每 3 个一个三角形：6 / 3 = 2。
    assert.deepEqual(mesh.indices, [0, 1, 2, 0, 2, 3])
    assert.equal(mesh.indices.length / 3, 2)
    assert.deepEqual(mesh.faceOfTriangle, [0, 0])
    assert.deepEqual(mesh.edges[0]?.points, [0, 0, 0, 4, 0, 0])
    // 可选 faceIds 也要数组化，不能漏掉变成 TypedArray 混进 JSON。
    assert.deepEqual(mesh.edges[0]?.faceIds, [0])
    assert.doesNotThrow(() => JSON.stringify(response.body))
  })

  test('tessellate：没给网格参数时 options 是 undefined（不是空对象）', async () => {
    const { kernel, service } = makeService()
    const response = await service.tessellate({ surfaceId: 'surface-3' })
    assert.equal(response.status, 200)
    assert.equal(kernel.tessellations[0]?.surfaceId, 'surface-3')
    assert.equal(kernel.tessellations[0]?.options, undefined)
    assert.equal(response.body['faceCount'], 1)
  })

  test('tessellate：缺 surfaceId / 空字符串 / 非对象 → 400', async () => {
    const { kernel, service } = makeService()

    const missing = await service.tessellate({ chord: 0.01 })
    assert.equal(missing.status, 400)
    assert.equal(errorOf(missing).code, 'geo-invalid-parameter')
    assert.equal(errorOf(missing).field, 'surfaceId')

    const empty = await service.tessellate({ surfaceId: '' })
    assert.equal(empty.status, 400)
    assert.equal(errorOf(empty).field, 'surfaceId')

    const notObject = await service.tessellate(null)
    assert.equal(notObject.status, 400)
    assert.equal(errorOf(notObject).field, 'body')

    assert.equal(kernel.tessellations.length, 0)
  })

  test('dispose：true / false 都回 200（幂等），id 透传', async () => {
    const { kernel, service } = makeService()
    const first = await service.dispose({ surfaceId: 'surface-1' })
    assert.equal(first.status, 200)
    assert.equal(first.body['disposed'], true)
    assert.deepEqual(kernel.disposed, ['surface-1'])

    kernel.disposeMiss = true
    const again = await service.dispose({ surfaceId: 'surface-1' })
    assert.equal(again.status, 200)
    assert.equal(again.body['disposed'], false)

    const missingId = await service.dispose({})
    assert.equal(missingId.status, 400)
    assert.equal(errorOf(missingId).code, 'geo-invalid-parameter')
    assert.equal(errorOf(missingId).field, 'surfaceId')
    // 缺 id 的请求不该到达内核（也不该误把 undefined 传进去）。
    assert.equal(kernel.disposed.length, 2)
  })
})

describe('内核错误映射 / 路由判定', () => {
  test('surface 不存在（solid-body-not-found）→ 404，message 带 surfaceId', async () => {
    const { kernel, service } = makeService()
    kernel.failure = {
      code: 'solid-body-not-found',
      message: 'surface 不存在或已 dispose：surface-99',
      field: 'surfaceId',
    }
    const response = await service.tessellate({ surfaceId: 'surface-99' })
    assert.equal(response.status, 404)
    const error = errorOf(response)
    assert.equal(error.code, 'solid-body-not-found')
    assert.match(error.message, /surface-99/)
    assert.equal(error.field, 'surfaceId')
  })

  test('wasm 不可用（solid-kernel-unavailable）→ 503', async () => {
    const { kernel, service } = makeService()
    kernel.failure = {
      code: 'solid-kernel-unavailable',
      message: '三维内核被显式禁用（BIO_SOLID_DISABLE=1）。',
    }
    const response = await service.create({ kind: 'planar', points: RECT })
    assert.equal(response.status, 503)
    assert.equal(errorOf(response).code, 'solid-kernel-unavailable')
  })

  test('OCCT 失败（solid-operation-failed）→ 422；裸 Error 收敛成同码', async () => {
    const { kernel, service } = makeService()
    kernel.failure = { code: 'solid-operation-failed', message: 'BRep 三角化失败' }
    const contractFailure = await service.tessellate({ surfaceId: 'surface-1' })
    assert.equal(contractFailure.status, 422)
    assert.equal(errorOf(contractFailure).code, 'solid-operation-failed')

    kernel.failure = new Error('wasm trap：out of memory')
    const bareFailure = await service.create({ kind: 'planar', points: RECT })
    assert.equal(bareFailure.status, 422)
    const error = errorOf(bareFailure)
    assert.equal(error.code, 'solid-operation-failed')
    assert.match(error.message, /wasm trap/)
  })

  test('POST /api/geo/surface 是 create，两个子路径是 tessellate / dispose', () => {
    assert.deepEqual(resolveGeoSurfaceRoute('POST', '/api/geo/surface'), {
      kind: 'action',
      action: 'create',
    })
    assert.deepEqual(resolveGeoSurfaceRoute('POST', '/api/geo/surface/tessellate'), {
      kind: 'action',
      action: 'tessellate',
    })
    assert.deepEqual(resolveGeoSurfaceRoute('POST', '/api/geo/surface/dispose'), {
      kind: 'action',
      action: 'dispose',
    })
  })

  test('GET / 未知子路径 / 未知 action → 404 geo-surface-unknown-route', () => {
    const nonPost = resolveGeoSurfaceRoute('GET', '/api/geo/surface')
    assert.equal(nonPost.kind, 'response')
    if (nonPost.kind !== 'response') return
    assert.equal(nonPost.response.status, 404)
    assert.equal(errorOf(nonPost.response).code, 'geo-surface-unknown-route')
    assert.match(errorOf(nonPost.response).message, /GET/)

    // 契约明确：只有 POST；GET /tessellate 同样 404。
    const getTessellate = resolveGeoSurfaceRoute('GET', '/api/geo/surface/tessellate')
    assert.equal(getTessellate.kind, 'response')
    if (getTessellate.kind === 'response') {
      assert.equal(getTessellate.response.status, 404)
    }

    const unknownChild = resolveGeoSurfaceRoute('POST', '/api/geo/surface/raycast')
    assert.equal(unknownChild.kind, 'response')
    if (unknownChild.kind !== 'response') return
    assert.equal(unknownChild.response.status, 404)
    assert.equal(errorOf(unknownChild.response).code, 'geo-surface-unknown-route')
    assert.match(errorOf(unknownChild.response).message, /raycast/)

    // 尾部斜杠也是未知路径，不能悄悄当成 create。
    const trailing = resolveGeoSurfaceRoute('POST', '/api/geo/surface/')
    assert.equal(trailing.kind, 'response')
    if (trailing.kind === 'response') {
      assert.equal(errorOf(trailing.response).code, 'geo-surface-unknown-route')
    }

    // 前缀之外的路径保守回 404（server.ts 只在本前缀内调用）。
    const outside = resolveGeoSurfaceRoute('POST', '/api/geo/shape')
    assert.equal(outside.kind, 'response')
    if (outside.kind === 'response') {
      assert.equal(outside.response.status, 404)
    }
  })

  test('dispatch 未知 action → 404 geo-surface-unknown-route', async () => {
    const { kernel, service } = makeService()
    const response = await dispatchGeoSurfaceAction(service, 'update', {})
    assert.equal(response.status, 404)
    assert.equal(errorOf(response).code, 'geo-surface-unknown-route')
    assert.match(errorOf(response).message, /update/)
    assert.equal(kernel.created.length, 0)
  })

  test('meshToJson 不修改原网格（worker 的 TypedArray 仍可复用）', () => {
    const json = meshToJson(FAKE_MESH)
    assert.equal(json.positions.length, 12)
    assert.equal(FAKE_MESH.positions instanceof Float32Array, true)
    assert.equal(FAKE_MESH.positions.length, 12)
    assert.equal(FAKE_MESH.edges[0]?.points instanceof Float32Array, true)
  })
})
