/**
 * `/api/solid/brep/*` 的**契约测试**（M4 B-rep 内核的 HTTP 接线）。
 *
 * 锁的是用户与 HTTP 共同依赖的决策点，而不是行覆盖率：
 *
 *  - 六种 op（fillet / chamfer / shell / offset / thicken / section）都能穿过
 *    `parseGeoBrepOp` 进入内核，响应回 `{ok:true,result}`，且内核收到的是**校验后的**
 *    op（多余字段被剥掉、可选 `faceIds` 只在真的给了时出现）；
 *  - tessellate 的 `options` 原样透传，响应 mesh 的 TypedArray 已数组化；
 *  - dispose 幂等：内核回 false 时响应仍是 200 + `disposed:false`；
 *  - 请求形状错误（非对象 / 未知 kind / 非正半径 / 重复 faceIds）一律 400
 *    `solid-invalid-parameter`，`field` 重定基到请求体里的实际字段，且坏请求在
 *    进内核之前停住；
 *  - 内核错误保留 `solid-*` code，状态码由 `httpStatusOf` 映射（404 / 422 / 503）；
 *  - 路由判定：非 POST、未知子路径、未知 action 都回 404 `geo-brep-unknown-route`
 *    （`server.ts` 只负责写帧）。
 *  - M3 收尾的曲面缝合/修剪：`/sew`、`/trim` 走 `parseGeoBrepSew` / `parseGeoBrepTrim`
 *    （worker 的同一套解析器），坏参数 400 且不进内核；内核错误仍由 `httpStatusOf`
 *    映射成 404 / 422 / 503；`tolerance` 缺省时不传第二个实参。
 *  - S3 的按闭合边界修剪 / 重建链：`/trim-curves`、`/chain` 走
 *    `parseGeoBrepTrimCurves` / `parseGeoBrepChain`；链的"重放不可能成立"
 *    （trim 没有来源、sew 不够面、链尾不是 trim/sew）在 HTTP 400 就被拒掉。
 *
 * 这里用实现 `GeoBrepKernel` 的假内核，**不加载 wasm**；真机数字在
 * `solid-brep-kernel.integration.test.ts`、`solid-surface-edit-kernel.integration.test.ts`
 * 与 P177 / P192 冒烟里。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import type {
  GeoBrepChainStep,
  GeoBrepKernel,
  GeoBrepOp,
  GeoBrepResult,
  GeoBrepSnapshot,
  GeoTrimCurveCutter,
  GeoTrimCurveKeep,
  GeoTrimPlane,
  MeshData,
  SolidBBox,
  SolidKernelError,
  TessellationOptions,
} from '@building-in-one/bio-solid'

import {
  createGeoBrepService,
  dispatchGeoBrepAction,
  resolveGeoBrepRoute,
} from './geo-brep-api.ts'
import type { GeoBrepApiResponse } from './geo-brep-api.ts'
import { meshToJson } from './geo-shape-api.ts'
import type { MeshJson } from './geo-shape-api.ts'

/** 失败响应里的错误信封（契约：`{ok:false,error:{code,message,field?}}`）。 */
interface ErrorView {
  code: string
  message: string
  field?: string
}

const FAKE_BOUNDS: SolidBBox = { min: [0, 0, 0], max: [1, 1, 1] }

/** 与真实内核同形状的最小网格（2 个三角形、1 张面），`edges.faceIds` 验证可选字段。 */
const FAKE_MESH: MeshData = {
  positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
  normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
  faceOfTriangle: Uint32Array.from([0, 0]),
  edges: [
    { points: Float32Array.from([0, 0, 0, 1, 0, 0]), faceIds: Uint32Array.from([0]) },
    { points: Float32Array.from([1, 0, 0, 1, 1, 0]), faceIds: Uint32Array.from([0]) },
  ],
}

/** 假快照：BRep 字节用固定 ASCII，拓扑/网格与 FAKE_MESH 同口径。 */
const FAKE_SNAPSHOT: GeoBrepSnapshot = {
  codec: 'occt-brep@1',
  data: new TextEncoder().encode('fake-brep-bytes'),
  topology: {
    solid: false,
    faceAreas: [3, 3],
    // P261：逐面三角形数（FAKE_MESH 两个三角形各属一张面）。
    faceTriangleCounts: [1, 1],
    edges: [
      { points: Float32Array.from([0, 0, 0, 1, 0, 0]), faceIndices: Uint32Array.from([0]) },
      { points: Float32Array.from([1, 0, 0, 1, 1, 0]), faceIndices: Uint32Array.from([1]) },
    ],
  },
  mesh: FAKE_MESH,
  area: 6,
  bounds: FAKE_BOUNDS,
  valid: true,
  faceCount: 2,
  edgeCount: 2,
  vertexCount: 4,
}

/** 还原请求体：文档层存下的 `{codec, dataBase64}`。 */
const SNAPSHOT_BODY = {
  codec: 'occt-brep@1',
  dataBase64: Buffer.from('fake-brep-bytes').toString('base64'),
} as const

/** 假内核的确定性结果：不追求几何正确，只要求沿 kind 可区分、可断言。 */
function resultFor(op: GeoBrepOp, sequence: number): GeoBrepResult {
  const base = {
    brepId: `brep-${sequence}`,
    kind: op.kind,
    area: 6,
    bounds: FAKE_BOUNDS,
    faceCount: 26,
    valid: true,
  }
  // section 是纯边结果：契约里没有体积，这里也不能塞一个假的。
  return op.kind === 'section' ? base : { ...base, volume: 0.9756 }
}

/** 六种 op 各一份最小合法请求（与 `GEO_BREP_KINDS` 一一对应）。 */
const OPS: readonly GeoBrepOp[] = [
  { kind: 'fillet', bodyId: 'body-1', radius: 0.1 },
  { kind: 'chamfer', bodyId: 'body-1', distance: 0.1 },
  { kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [0] },
  { kind: 'offset', bodyId: 'body-1', distance: 0.1 },
  { kind: 'thicken', bodyId: 'body-1', thickness: 0.1 },
  { kind: 'section', bodyId: 'body-1', otherBodyId: 'body-2' },
]

/**
 * 假 brep 内核：记录调用并按需拒绝。
 *
 * `failure` 是 `unknown` 而不是 `SolidKernelError`：既要能模拟契约错误，也要能验证
 * "裸 Error / 字符串"会被 HTTP 层收敛成 `solid-operation-failed`（422）。
 */
class FakeGeoBrepKernel implements GeoBrepKernel {
  readonly applied: GeoBrepOp[] = []
  /** 缝合调用：`tolerance` 缺失时记 undefined，用来锁"缺省不传第二个实参"。 */
  readonly sewn: { surfaceIds: readonly string[]; tolerance: number | undefined }[] = []
  readonly trimmed: { surfaceId: string; plane: GeoTrimPlane }[] = []
  readonly trimmedByCurves: {
    surfaceId: string
    cutters: readonly GeoTrimCurveCutter[]
    keep: GeoTrimCurveKeep
  }[] = []
  readonly chains: (readonly GeoBrepChainStep[])[] = []
  readonly tessellations: { brepId: string; options: TessellationOptions | undefined }[] = []
  readonly captured: { kind: 'brep' | 'surface' | 'face' | 'faces'; id: string }[] = []
  /** 多面提取：记录面号集合（P266）。 */
  readonly capturedFaces: { brepId: string; faceIds: readonly number[] }[] = []
  readonly restored: GeoBrepSnapshot[] = []
  readonly disposed: string[] = []
  /** true = 模拟"已经 dispose 过"（内核回 false）。 */
  disposeMiss = false
  /** 非 null 时所有方法都以它拒绝。 */
  failure: unknown = null

  #guard(): void {
    if (this.failure !== null) throw this.failure
  }

  async applyGeoBrep(op: GeoBrepOp): Promise<GeoBrepResult> {
    this.#guard()
    this.applied.push(op)
    return resultFor(op, this.applied.length)
  }

  async sewGeoSurfaces(
    surfaceIds: readonly string[],
    tolerance?: number,
  ): Promise<GeoBrepResult> {
    this.#guard()
    this.sewn.push({ surfaceIds, tolerance })
    return {
      brepId: `brep-sew-${this.sewn.length}`,
      kind: 'sew',
      area: 16,
      bounds: FAKE_BOUNDS,
      faceCount: 2,
      valid: true,
    }
  }

  async trimGeoSurface(surfaceId: string, plane: GeoTrimPlane): Promise<GeoBrepResult> {
    this.#guard()
    this.trimmed.push({ surfaceId, plane })
    return {
      brepId: `brep-trim-${this.trimmed.length}`,
      kind: 'trim',
      area: 8,
      bounds: FAKE_BOUNDS,
      faceCount: 1,
      valid: true,
    }
  }

  async trimGeoSurfaceByCurves(
    surfaceId: string,
    cutters: readonly GeoTrimCurveCutter[],
    keep: GeoTrimCurveKeep,
  ): Promise<GeoBrepResult> {
    this.#guard()
    this.trimmedByCurves.push({ surfaceId, cutters, keep })
    return {
      brepId: `brep-trim-curves-${this.trimmedByCurves.length}`,
      kind: 'trim',
      area: Math.PI,
      bounds: FAKE_BOUNDS,
      faceCount: 1,
      valid: true,
    }
  }

  async buildGeoSurfaceChain(steps: readonly GeoBrepChainStep[]): Promise<GeoBrepResult> {
    this.#guard()
    this.chains.push(steps)
    const last = steps[steps.length - 1]
    const kind = last !== undefined && last.type === 'sew' ? 'sew' : 'trim'
    return {
      brepId: `brep-chain-${this.chains.length}`,
      kind,
      area: kind === 'sew' ? 16 : 8,
      bounds: FAKE_BOUNDS,
      faceCount: kind === 'sew' ? 2 : 1,
      valid: true,
    }
  }

  async captureGeoBrep(brepId: string): Promise<GeoBrepSnapshot> {
    this.#guard()
    this.captured.push({ kind: 'brep', id: brepId })
    return FAKE_SNAPSHOT
  }

  async captureGeoSurface(surfaceId: string): Promise<GeoBrepSnapshot> {
    this.#guard()
    this.captured.push({ kind: 'surface', id: surfaceId })
    return FAKE_SNAPSHOT
  }

  async captureGeoBrepFace(brepId: string, faceId: number): Promise<GeoBrepSnapshot> {
    this.#guard()
    this.captured.push({ kind: 'face', id: `${brepId}#${faceId}` })
    return FAKE_SNAPSHOT
  }

  async captureGeoBrepFaces(
    brepId: string,
    faceIds: readonly number[],
  ): Promise<GeoBrepSnapshot> {
    this.#guard()
    this.captured.push({ kind: 'faces', id: brepId })
    this.capturedFaces.push({ brepId, faceIds: [...faceIds] })
    return FAKE_SNAPSHOT
  }

  async restoreGeoBrep(snapshot: GeoBrepSnapshot): Promise<GeoBrepResult> {
    this.#guard()
    this.restored.push({ ...snapshot, data: Uint8Array.from(snapshot.data) })
    return {
      brepId: `brep-restore-${this.restored.length}`,
      kind: 'polysurface',
      area: 6,
      bounds: FAKE_BOUNDS,
      faceCount: 2,
      valid: true,
    }
  }

  async tessellateGeoBrep(
    brepId: string,
    options?: TessellationOptions,
  ): Promise<{ mesh: MeshData; faceCount: number }> {
    this.#guard()
    this.tessellations.push({ brepId, options })
    return { mesh: FAKE_MESH, faceCount: 2 }
  }

  async disposeGeoBrep(brepId: string): Promise<boolean> {
    this.#guard()
    this.disposed.push(brepId)
    return !this.disposeMiss
  }
}

function makeService(): {
  kernel: FakeGeoBrepKernel
  service: ReturnType<typeof createGeoBrepService>
} {
  const kernel = new FakeGeoBrepKernel()
  return { kernel, service: createGeoBrepService(kernel) }
}

function resultOf(response: GeoBrepApiResponse): GeoBrepResult {
  assert.equal(response.body['ok'], true)
  const value = response.body['result']
  assert.ok(value !== undefined, '成功响应必须带 result')
  return value as GeoBrepResult
}

function meshOf(response: GeoBrepApiResponse): MeshJson {
  assert.equal(response.body['ok'], true)
  const value = response.body['mesh']
  assert.ok(value !== undefined, '成功响应必须带 mesh')
  return value as MeshJson
}

function errorOf(response: GeoBrepApiResponse): ErrorView {
  assert.equal(response.body['ok'], false)
  const value = response.body['error']
  assert.ok(value !== null && typeof value === 'object', '失败响应必须带 error 对象')
  return value as ErrorView
}

describe('B-rep 编辑：apply 六种 op', () => {
  test('fillet / chamfer / shell / offset / thicken / section 都回 200 + result', async () => {
    const { kernel, service } = makeService()

    for (let index = 0; index < OPS.length; index += 1) {
      const op = OPS[index]
      assert.ok(op !== undefined)
      const response = await service.apply(op)
      assert.equal(response.status, 200)
      const result = resultOf(response)
      assert.equal(result.brepId, `brep-${index + 1}`)
      assert.equal(result.kind, op.kind)
      assert.equal(result.valid, true)
      assert.equal(result.faceCount, 26)
      // section 没有体积；其余五种是实体结果，体积必须存在。
      assert.equal(result.volume === undefined, op.kind === 'section')
      // 内核收到的是校验后的 op：白名单字段、值与请求一致。
      assert.deepEqual(kernel.applied[index], op)
      // 成功响应必须能直接 JSON 化（没有 TypedArray / undefined 混进去）。
      assert.doesNotThrow(() => JSON.stringify(response.body))
    }

    assert.equal(kernel.applied.length, 6)
  })

  test('解析器剥掉多余字段：内核收到的 op 不含 extra', async () => {
    const { kernel, service } = makeService()
    const response = await service.apply({
      kind: 'fillet',
      bodyId: 'body-7',
      radius: 0.25,
      extra: 'should-be-dropped',
    })
    assert.equal(response.status, 200)
    assert.deepEqual(kernel.applied[0], { kind: 'fillet', bodyId: 'body-7', radius: 0.25 })
  })

  test('请求体不是对象 → 400 solid-invalid-parameter，field=body', async () => {
    const { kernel, service } = makeService()
    for (const body of [null, [1, 2, 3], 'fillet', 42, undefined]) {
      const response = await service.apply(body)
      assert.equal(response.status, 400)
      const error = errorOf(response)
      assert.equal(error.code, 'solid-invalid-parameter')
      assert.equal(error.field, 'body')
    }
    // 坏请求必须在进入内核之前停住。
    assert.equal(kernel.applied.length, 0)
  })

  test('非法 op → 400，field 重定基到请求体实际字段', async () => {
    const { kernel, service } = makeService()
    const cases: { body: unknown; field: string }[] = [
      // 未知 kind：解析器报 spec.kind，HTTP 上就是 kind。
      { body: { kind: 'blob', bodyId: 'body-1' }, field: 'kind' },
      // 缺 bodyId。
      { body: { kind: 'fillet', radius: 0.1 }, field: 'bodyId' },
      // 半径 0。
      { body: { kind: 'fillet', bodyId: 'body-1', radius: 0 }, field: 'radius' },
      // 负距离。
      { body: { kind: 'chamfer', bodyId: 'body-1', distance: -1 }, field: 'distance' },
      // 抽壳厚度非有限数（JSON 里用字符串模拟客户端错误）。
      { body: { kind: 'shell', bodyId: 'body-1', thickness: 'x' }, field: 'thickness' },
      // 开口面重复。
      {
        body: { kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [0, 0] },
        field: 'faceIds[1]',
      },
      // 自己和自己求交。
      {
        body: { kind: 'section', bodyId: 'body-1', otherBodyId: 'body-1' },
        field: 'otherBodyId',
      },
    ]
    for (const entry of cases) {
      const response = await service.apply(entry.body)
      assert.equal(response.status, 400)
      const error = errorOf(response)
      assert.equal(error.code, 'solid-invalid-parameter')
      assert.equal(error.field, entry.field)
    }
    assert.equal(kernel.applied.length, 0)
  })

  test('内核错误按 httpStatusOf 映射：不存在 404、几何失败 422、内核不可用 503', async () => {
    const { kernel, service } = makeService()

    kernel.failure = {
      code: 'solid-body-not-found',
      message: 'body 不存在或已 dispose：body-9',
      field: 'bodyId',
    } satisfies SolidKernelError
    const notFound = await service.apply({ kind: 'fillet', bodyId: 'body-9', radius: 0.1 })
    assert.equal(notFound.status, 404)
    assert.equal(errorOf(notFound).code, 'solid-body-not-found')

    kernel.failure = {
      code: 'solid-operation-failed',
      message: '圆角半径过大，OCCT 生成失败',
      field: 'radius',
    } satisfies SolidKernelError
    const failed = await service.apply({ kind: 'fillet', bodyId: 'body-1', radius: 99 })
    assert.equal(failed.status, 422)
    assert.equal(errorOf(failed).code, 'solid-operation-failed')

    kernel.failure = {
      code: 'solid-kernel-unavailable',
      message: 'OCCT wasm 未安装',
    } satisfies SolidKernelError
    const unavailable = await service.apply({ kind: 'fillet', bodyId: 'body-1', radius: 0.1 })
    assert.equal(unavailable.status, 503)
    assert.equal(errorOf(unavailable).code, 'solid-kernel-unavailable')

    // 裸 Error（非契约异常）收敛成 422，不伪装成 400。
    kernel.failure = new Error('worker 之外冒出来的错误')
    const crash = await service.apply({ kind: 'fillet', bodyId: 'body-1', radius: 0.1 })
    assert.equal(crash.status, 422)
    assert.equal(errorOf(crash).code, 'solid-operation-failed')
  })
})

describe('B-rep 编辑：tessellate / dispose', () => {
  test('tessellate 透传 options，mesh 数组化、faceCount 原样', async () => {
    const { kernel, service } = makeService()
    const options: TessellationOptions = { chord: 0.01, angle: 0.5, lod: 'fine' }
    const response = await service.tessellate({ brepId: 'brep-3', options })
    assert.equal(response.status, 200)
    assert.equal(response.body['faceCount'], 2)
    assert.deepEqual(meshOf(response), meshToJson(FAKE_MESH))
    assert.deepEqual(kernel.tessellations, [{ brepId: 'brep-3', options }])
    assert.doesNotThrow(() => JSON.stringify(response.body))
  })

  test('不给 options 时以 undefined 调用；brep 不存在 → 404', async () => {
    const { kernel, service } = makeService()
    const ok = await service.tessellate({ brepId: 'brep-1' })
    assert.equal(ok.status, 200)
    assert.equal(kernel.tessellations[0]?.options, undefined)

    kernel.failure = {
      code: 'solid-body-not-found',
      message: 'brep 不存在或已 dispose：brep-9',
      field: 'brepId',
    } satisfies SolidKernelError
    const missing = await service.tessellate({ brepId: 'brep-9' })
    assert.equal(missing.status, 404)
    assert.equal(errorOf(missing).field, 'brepId')
  })

  test('缺 brepId / options 不是对象 → 400，不进内核', async () => {
    const { kernel, service } = makeService()
    const missing = await service.tessellate({})
    assert.equal(missing.status, 400)
    assert.equal(errorOf(missing).field, 'brepId')

    const badOptions = await service.tessellate({ brepId: 'brep-1', options: 1 })
    assert.equal(badOptions.status, 400)
    assert.equal(errorOf(badOptions).field, 'options')
    assert.equal(kernel.tessellations.length, 0)
  })

  test('dispose 幂等：true / false 都是 200 + disposed', async () => {
    const { kernel, service } = makeService()
    const first = await service.dispose({ brepId: 'brep-1' })
    assert.equal(first.status, 200)
    assert.equal(first.body['disposed'], true)

    kernel.disposeMiss = true
    const missed = await service.dispose({ brepId: 'brep-1' })
    assert.equal(missed.status, 200)
    assert.equal(missed.body['disposed'], false)
    assert.deepEqual(kernel.disposed, ['brep-1', 'brep-1'])
  })

  test('dispose 缺 brepId → 400，且不进内核（内核不被调用）', async () => {
    const { kernel, service } = makeService()
    const response = await service.dispose({})
    assert.equal(response.status, 400)
    const error = errorOf(response)
    assert.equal(error.code, 'solid-invalid-parameter')
    assert.equal(error.field, 'brepId')
    assert.deepEqual(kernel.disposed, [])
  })
})

describe('曲面缝合 / 修剪（M3 收尾）', () => {
  const PLANE: GeoTrimPlane = {
    origin: [2, 0, 0],
    normal: [1, 0, 0],
    keepSide: 'positive',
  }

  test('sew：surfaceIds 原样进内核，tolerance 缺省时不传第二个实参', async () => {
    const { kernel, service } = makeService()
    const response = await service.sew({ surfaceIds: ['surface-1', 'surface-2'] })
    assert.equal(response.status, 200)
    const result = resultOf(response)
    assert.equal(result.brepId, 'brep-sew-1')
    assert.equal(result.kind, 'sew')
    assert.equal(result.area, 16)
    assert.equal(result.faceCount, 2)
    assert.equal(result.valid, true)
    assert.deepEqual(kernel.sewn, [
      { surfaceIds: ['surface-1', 'surface-2'], tolerance: undefined },
    ])
    assert.doesNotThrow(() => JSON.stringify(response.body))
  })

  test('sew：显式 tolerance 原样透传', async () => {
    const { kernel, service } = makeService()
    const response = await service.sew({
      surfaceIds: ['surface-1', 'surface-2', 'surface-3'],
      tolerance: 0.0001,
    })
    assert.equal(response.status, 200)
    assert.deepEqual(kernel.sewn, [
      {
        surfaceIds: ['surface-1', 'surface-2', 'surface-3'],
        tolerance: 0.0001,
      },
    ])
  })

  test('sew 参数错误 → 400 solid-invalid-parameter，且不进内核', async () => {
    const { kernel, service } = makeService()
    const cases: { body: unknown; field: string }[] = [
      // body 不是对象：解析器的 spec 路径重定基成 body。
      { body: null, field: 'body' },
      { body: { surfaceIds: 'surface-1' }, field: 'surfaceIds' },
      // 少于 2 个：缝合语义不成立，直接 400。
      { body: { surfaceIds: ['surface-1'] }, field: 'surfaceIds' },
      // 重复 id：同一张面缝两次结果不确定。
      { body: { surfaceIds: ['surface-1', 'surface-1'] }, field: 'surfaceIds[1]' },
      { body: { surfaceIds: ['surface-1', 'surface-2'], tolerance: 0 }, field: 'tolerance' },
      {
        body: { surfaceIds: ['surface-1', 'surface-2'], tolerance: Number.NaN },
        field: 'tolerance',
      },
    ]
    for (const entry of cases) {
      const response = await service.sew(entry.body)
      assert.equal(response.status, 400)
      const error = errorOf(response)
      assert.equal(error.code, 'solid-invalid-parameter')
      assert.equal(error.field, entry.field)
    }
    assert.equal(kernel.sewn.length, 0, '坏请求必须在进入内核之前停住')
  })

  test('trim：请求体 {surfaceId, plane} 原样进内核并回 200', async () => {
    const { kernel, service } = makeService()
    const response = await service.trim({ surfaceId: 'surface-7', plane: PLANE })
    assert.equal(response.status, 200)
    const result = resultOf(response)
    assert.equal(result.brepId, 'brep-trim-1')
    assert.equal(result.kind, 'trim')
    assert.equal(result.area, 8)
    assert.equal(result.faceCount, 1)
    assert.equal(result.valid, true)
    // 非归一法向也原样交给内核（归一由内核做，HTTP 层不改写几何输入）。
    assert.deepEqual(kernel.trimmed, [{ surfaceId: 'surface-7', plane: PLANE }])
    assert.doesNotThrow(() => JSON.stringify(response.body))
  })

  test('trim 参数错误 → 400，且不进内核', async () => {
    const { kernel, service } = makeService()
    const cases: { body: unknown; field: string }[] = [
      { body: {}, field: 'surfaceId' },
      { body: { surfaceId: 'surface-1' }, field: 'plane' },
      {
        body: { surfaceId: 'surface-1', plane: { normal: [1, 0, 0], keepSide: 'positive' } },
        field: 'plane.origin',
      },
      {
        body: {
          surfaceId: 'surface-1',
          plane: { origin: [0, 0, 0], normal: [0, 0, 0], keepSide: 'positive' },
        },
        field: 'plane.normal',
      },
      {
        body: {
          surfaceId: 'surface-1',
          plane: { origin: [0, 0, 0], normal: [0, 0, 1], keepSide: 'both' },
        },
        field: 'plane.keepSide',
      },
    ]
    for (const entry of cases) {
      const response = await service.trim(entry.body)
      assert.equal(response.status, 400)
      const error = errorOf(response)
      assert.equal(error.code, 'solid-invalid-parameter')
      assert.equal(error.field, entry.field)
    }
    assert.equal(kernel.trimmed.length, 0)
  })

  test('曲面操作的内核错误按 httpStatusOf 映射 400 / 404 / 422 / 503', async () => {
    const { kernel, service } = makeService()
    const cases: { failure: SolidKernelError; status: number }[] = [
      {
        failure: {
          code: 'solid-invalid-parameter',
          message: 'surfaceIds 不能重复（surfaceIds[1] = surface-1）',
          field: 'surfaceIds[1]',
        },
        status: 400,
      },
      {
        failure: {
          code: 'solid-body-not-found',
          message: 'surface 不存在或已 dispose：surface-9',
          field: 'surfaceId',
        },
        status: 404,
      },
      {
        failure: {
          code: 'solid-operation-failed',
          message: '缝合失败：面之间没有可缝合的边',
        },
        status: 422,
      },
      {
        failure: {
          code: 'solid-kernel-unavailable',
          message: 'OCCT wasm 未安装',
        },
        status: 503,
      },
    ]
    for (const entry of cases) {
      kernel.failure = entry.failure
      const sewn = await service.sew({ surfaceIds: ['surface-1', 'surface-2'] })
      assert.equal(sewn.status, entry.status)
      assert.equal(errorOf(sewn).code, entry.failure.code)
      assert.equal(errorOf(sewn).message, entry.failure.message)
      const trimmed = await service.trim({ surfaceId: 'surface-1', plane: PLANE })
      assert.equal(trimmed.status, entry.status)
      assert.equal(errorOf(trimmed).code, entry.failure.code)
      assert.equal(errorOf(trimmed).message, entry.failure.message)
    }
    // 裸 Error（非契约异常）收敛成 422：请求合法，失败在服务端。
    kernel.failure = new Error('缝合时 worker 之外冒出来的错误')
    const crash = await service.sew({ surfaceIds: ['surface-1', 'surface-2'] })
    assert.equal(crash.status, 422)
    assert.equal(errorOf(crash).code, 'solid-operation-failed')
    assert.equal(errorOf(crash).message, '缝合时 worker 之外冒出来的错误')
  })
})

describe('B-rep 路由判定', () => {
  test('snapshot：brepId → BRep base64/拓扑/网格；surfaceId 二选一', async () => {
    const { kernel, service } = makeService()
    const fromBrep = await service.snapshot({ brepId: 'brep-1' })
    assert.equal(fromBrep.status, 200)
    const brep = fromBrep.body['brep'] as { codec: string; dataBase64: string }
    assert.equal(brep.codec, 'occt-brep@1')
    assert.equal(brep.dataBase64.length > 0, true)
    const topology = fromBrep.body['topology'] as {
      solid: boolean
      faces: { area: number }[]
      edges: { points: number[][]; faceIndices: number[] }[]
    }
    assert.equal(topology.faces.length, 2)
    assert.equal(topology.faces[0]?.area, 3)
    assert.deepEqual(topology.edges[0]?.points, [
      [0, 0, 0],
      [1, 0, 0],
    ])
    assert.deepEqual(topology.edges[0]?.faceIndices, [0])
    const mesh = fromBrep.body['mesh'] as { positionsBase64: string; triangleCount: number }
    assert.equal(typeof mesh.positionsBase64, 'string')
    assert.equal(mesh.triangleCount, 2)
    assert.equal(fromBrep.body['faceCount'], 2)
    assert.equal(fromBrep.body['edgeCount'], 2)
    assert.deepEqual(kernel.captured, [{ kind: 'brep', id: 'brep-1' }])
    assert.doesNotThrow(() => JSON.stringify(fromBrep.body))

    const fromSurface = await service.snapshot({ surfaceId: 'surface-1' })
    assert.equal(fromSurface.status, 200)
    assert.deepEqual(kernel.captured[1], { kind: 'surface', id: 'surface-1' })
  })

  test('extract-face：restore → 捕获指定面 → dispose 临时 brep-N（P261）', async () => {
    const { kernel, service } = makeService()
    const response = await service.extractFace({ ...SNAPSHOT_BODY, faceId: 1 })
    assert.equal(response.status, 200)
    assert.equal(typeof (response.body['brep'] as { dataBase64?: unknown }).dataBase64, 'string')
    const topology = response.body['topology'] as {
      faces: { area: number; triangleCount?: number }[]
    }
    assert.equal(topology.faces.length, 2)
    // 逐面三角形计数随快照返回（客户端靠它做面选择映射）。
    assert.equal(topology.faces[0]?.triangleCount, 1)
    assert.equal(topology.faces[1]?.triangleCount, 1)
    assert.equal(kernel.restored.length, 1)
    assert.deepEqual(kernel.captured.at(-1), { kind: 'face', id: 'brep-restore-1#1' })
    // 临时结果必须释放；id 不返回给客户端。
    assert.deepEqual(kernel.disposed, ['brep-restore-1'])
    assert.equal(response.body['result'], undefined)
  })

  test('extract-face：非法 faceId/空字节 → 400 且不进内核', async () => {
    const { kernel, service } = makeService()
    const badFace = await service.extractFace({ ...SNAPSHOT_BODY, faceId: -1 })
    assert.equal(badFace.status, 400)
    assert.equal(errorOf(badFace).field, 'faceId')
    const badBytes = await service.extractFace({ ...SNAPSHOT_BODY, dataBase64: '', faceId: 0 })
    assert.equal(badBytes.status, 422)
    assert.equal(errorOf(badBytes).code, 'solid-import-failed')
    assert.equal(kernel.restored.length, 0)
    assert.equal(kernel.captured.length, 0)
  })

  test('extract-faces：一组面 → restore 一次、按组捕获、dispose 临时 brep-N（P266）', async () => {
    const { kernel, service } = makeService()
    const response = await service.extractFaces({ ...SNAPSHOT_BODY, faceIds: [1] })
    assert.equal(response.status, 200)
    assert.equal(typeof (response.body['brep'] as { dataBase64?: unknown }).dataBase64, 'string')
    assert.deepEqual(kernel.capturedFaces, [{ brepId: 'brep-restore-1', faceIds: [1] }])
    // 面号本地升序：调用方给 [1] 与内核/文档口径一致。
    assert.deepEqual(kernel.disposed, ['brep-restore-1'])
    assert.equal(response.body['result'], undefined)
  })

  test('extract-faces：空/重复/负数面号 → 400，且不进内核', async () => {
    const { kernel, service } = makeService()
    for (const faceIds of [[], [1, 1], [-1], ['0']]) {
      const response = await service.extractFaces({ ...SNAPSHOT_BODY, faceIds })
      assert.equal(response.status, 400, JSON.stringify(faceIds))
      assert.equal(errorOf(response).field, 'faceIds')
    }
    const badBytes = await service.extractFaces({ ...SNAPSHOT_BODY, dataBase64: '', faceIds: [0] })
    assert.equal(badBytes.status, 422)
    assert.equal(errorOf(badBytes).code, 'solid-import-failed')
    assert.equal(kernel.restored.length, 0)
  })

  test('split：每组一个快照、一次 restore；重叠/空组 → 400（P266）', async () => {
    const { kernel, service } = makeService()
    const response = await service.splitFaces({ ...SNAPSHOT_BODY, faceGroups: [[0], [1]] })
    assert.equal(response.status, 200)
    const parts = response.body['parts'] as { faceIds: number[]; snapshot: unknown }[]
    assert.equal(parts.length, 2)
    assert.deepEqual(parts[0]?.faceIds, [0])
    assert.deepEqual(parts[1]?.faceIds, [1])
    assert.equal(kernel.restored.length, 1)
    assert.deepEqual(
      kernel.capturedFaces.map((entry) => entry.faceIds),
      [[0], [1]],
    )
    assert.deepEqual(kernel.disposed, ['brep-restore-1'])

    const overlap = await service.splitFaces({ ...SNAPSHOT_BODY, faceGroups: [[0, 1], [1]] })
    assert.equal(overlap.status, 400)
    assert.equal(errorOf(overlap).code, 'solid-invalid-parameter')
    const empty = await service.splitFaces({ ...SNAPSHOT_BODY, faceGroups: [] })
    assert.equal(empty.status, 400)
    assert.equal(errorOf(empty).field, 'faceGroups')
    // 被拒的请求不再进内核（restore 次数保持 1）。
    assert.equal(kernel.restored.length, 1)
  })

  test('snapshot：两个都给/都不给 → 400，且不进内核', async () => {
    const { kernel, service } = makeService()
    const both = await service.snapshot({ brepId: 'brep-1', surfaceId: 'surface-1' })
    assert.equal(both.status, 400)
    assert.equal(errorOf(both).code, 'solid-invalid-parameter')
    const none = await service.snapshot({})
    assert.equal(none.status, 400)
    assert.equal(kernel.captured.length, 0)
  })

  test('restore：{codec, dataBase64} → 新 brep-N；缺 codec/坏快照 422', async () => {
    const { kernel, service } = makeService()
    const ok = await service.restore({ ...SNAPSHOT_BODY })
    assert.equal(ok.status, 200)
    const result = resultOf(ok)
    assert.equal(result.brepId, 'brep-restore-1')
    assert.equal(result.kind, 'polysurface')
    assert.equal(kernel.restored[0]?.codec, 'occt-brep@1')
    assert.deepEqual(
      Array.from(kernel.restored[0]?.data ?? []),
      Array.from(Buffer.from('fake-brep-bytes')),
    )

    // 旧文档只有 brepBase64/bytesBase64、没有 codec：明确 422，不按 occt 兜底。
    const missing = await service.restore({ dataBase64: SNAPSHOT_BODY.dataBase64 })
    assert.equal(missing.status, 422)
    assert.equal(errorOf(missing).code, 'solid-import-failed')
    assert.match(errorOf(missing).message, /codec/)
    const unknown = await service.restore({ ...SNAPSHOT_BODY, codec: 'geom-brep@1' })
    assert.equal(unknown.status, 422)
    assert.match(errorOf(unknown).message, /occt-brep@1/)
    assert.match(errorOf(unknown).message, /geom-brep@1/)
    const corrupt = await service.restore({ ...SNAPSHOT_BODY, dataBase64: '***' })
    assert.equal(corrupt.status, 422)
    assert.equal(errorOf(corrupt).code, 'solid-import-failed')
    assert.match(errorOf(corrupt).message, /数据损坏/)
    assert.equal(kernel.restored.length, 1)
  })

  test('snapshot / restore 的内核错误按 httpStatusOf 映射', async () => {
    const { kernel, service } = makeService()
    kernel.failure = { code: 'solid-body-not-found', message: 'brep 不存在', field: 'brepId' }
    const snapshot = await service.snapshot({ brepId: 'brep-404' })
    assert.equal(snapshot.status, 404)
    const restore = await service.restore({ ...SNAPSHOT_BODY })
    assert.equal(restore.status, 404)
  })

  test('POST /api/solid/brep 是 apply；/tessellate、/dispose、/sew、/trim 是各自动作', () => {
    assert.deepEqual(resolveGeoBrepRoute('POST', '/api/solid/brep'), {
      kind: 'action',
      action: 'apply',
    })
    assert.deepEqual(resolveGeoBrepRoute('POST', '/api/solid/brep/tessellate'), {
      kind: 'action',
      action: 'tessellate',
    })
    assert.deepEqual(resolveGeoBrepRoute('POST', '/api/solid/brep/dispose'), {
      kind: 'action',
      action: 'dispose',
    })
    assert.deepEqual(resolveGeoBrepRoute('POST', '/api/solid/brep/sew'), {
      kind: 'action',
      action: 'sew',
    })
    assert.deepEqual(resolveGeoBrepRoute('POST', '/api/solid/brep/trim'), {
      kind: 'action',
      action: 'trim',
    })
  })

  test('dispatch 按 action 分发 sew / trim；未知 action 仍 404', async () => {
    const { kernel, service } = makeService()
    const sewn = await dispatchGeoBrepAction(service, 'sew', {
      surfaceIds: ['surface-1', 'surface-2'],
    })
    assert.equal(sewn.status, 200)
    assert.equal(resultOf(sewn).kind, 'sew')
    const trimmed = await dispatchGeoBrepAction(service, 'trim', {
      surfaceId: 'surface-1',
      plane: { origin: [2, 0, 0], normal: [1, 0, 0], keepSide: 'positive' },
    })
    assert.equal(trimmed.status, 200)
    assert.equal(resultOf(trimmed).kind, 'trim')
    assert.equal(kernel.sewn.length, 1)
    assert.equal(kernel.trimmed.length, 1)
  })

  test('非 POST / 未知子路径 / 未知 action → 404 geo-brep-unknown-route', async () => {
    const cases = [
      resolveGeoBrepRoute('GET', '/api/solid/brep'),
      resolveGeoBrepRoute('DELETE', '/api/solid/brep/dispose'),
      resolveGeoBrepRoute('POST', '/api/solid/brep/fillet'),
      resolveGeoBrepRoute('POST', '/api/solid/brep/sew/extra'),
      resolveGeoBrepRoute('POST', '/api/solid/brep/trim/extra'),
      resolveGeoBrepRoute('POST', '/api/solid/brep/tessellate/extra'),
      resolveGeoBrepRoute('POST', '/api/solid/brepx'),
    ]
    for (const route of cases) {
      assert.equal(route.kind, 'response')
      if (route.kind !== 'response') continue
      assert.equal(route.response.status, 404)
      assert.equal(errorOf(route.response).code, 'geo-brep-unknown-route')
    }

    const { service } = makeService()
    const dispatched = await dispatchGeoBrepAction(service, 'apply-all', {})
    assert.equal(dispatched.status, 404)
    assert.equal(errorOf(dispatched).code, 'geo-brep-unknown-route')
    assert.doesNotThrow(() => JSON.stringify(dispatched.body))
  })
})

describe('按闭合边界修剪 / 重建链（S3）', () => {
  const TRIANGLE = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ]

  test('trim-curves：cutters/keep 原样进内核并回 200', async () => {
    const { kernel, service } = makeService()
    const response = await service.trimCurves({
      surfaceId: 'surface-7',
      cutters: [{ points: TRIANGLE, objectId: 'cv-1' }],
      keep: 'inside',
    })
    assert.equal(response.status, 200)
    const result = resultOf(response)
    assert.equal(result.brepId, 'brep-trim-curves-1')
    assert.equal(result.kind, 'trim')
    assert.equal(result.faceCount, 1)
    assert.equal(result.valid, true)
    assert.deepEqual(kernel.trimmedByCurves, [
      { surfaceId: 'surface-7', cutters: [{ points: TRIANGLE }], keep: 'inside' },
    ])
  })

  test('trim-curves 参数错误 → 400，不进内核', async () => {
    const { kernel, service } = makeService()
    const cases: { body: unknown; field: string }[] = [
      { body: {}, field: 'surfaceId' },
      { body: { surfaceId: 'surface-1' }, field: 'cutters' },
      { body: { surfaceId: 'surface-1', cutters: [] }, field: 'cutters' },
      { body: { surfaceId: 'surface-1', cutters: [{ points: TRIANGLE }] }, field: 'keep' },
      {
        body: { surfaceId: 'surface-1', cutters: [{ points: TRIANGLE }], keep: 'positive' },
        field: 'keep',
      },
    ]
    for (const entry of cases) {
      const response = await service.trimCurves(entry.body)
      assert.equal(response.status, 400)
      const error = errorOf(response)
      assert.equal(error.code, 'solid-invalid-parameter')
      assert.equal(error.field, entry.field)
    }
    assert.equal(kernel.trimmedByCurves.length, 0)
  })

  test('chain：steps 原样进内核，kind 由最后一步决定', async () => {
    const { kernel, service } = makeService()
    const spec = { kind: 'planar' as const, points: TRIANGLE as [number, number, number][] }
    const steps: GeoBrepChainStep[] = [
      { type: 'surface', spec },
      { type: 'surface', spec },
      { type: 'sew', sourceCount: 2 },
    ]
    const response = await service.chain({ steps })
    assert.equal(response.status, 200)
    const result = resultOf(response)
    assert.equal(result.brepId, 'brep-chain-1')
    assert.equal(result.kind, 'sew')
    assert.deepEqual(kernel.chains, [steps])
  })

  test('chain 参数错误 → 400，不进内核', async () => {
    const { kernel, service } = makeService()
    const spec = { kind: 'planar' as const, points: TRIANGLE as [number, number, number][] }
    const cases: { body: unknown; field: string }[] = [
      { body: null, field: 'body' },
      { body: { steps: [] }, field: 'steps' },
      // trim 没有来源：重放不可能成立。
      {
        body: { steps: [{ type: 'trim', keep: 'inside', cutters: [{ points: TRIANGLE }] }] },
        field: 'steps[0].type',
      },
      // sew 的面数超过链上已有曲面。
      {
        body: { steps: [{ type: 'surface', spec }, { type: 'sew', sourceCount: 2 }] },
        field: 'steps[1].sourceCount',
      },
      // 链尾不是 trim/sew：应该走 /api/geo/surface。
      {
        body: { steps: [{ type: 'surface', spec }, { type: 'surface', spec }] },
        field: 'steps',
      },
      // 基础面 spec 非法：错误字段带 steps[i] 前缀。
      {
        body: { steps: [{ type: 'surface', spec: { kind: 'planar', points: TRIANGLE.slice(0, 2) } }] },
        field: 'steps[0].spec.points',
      },
    ]
    for (const entry of cases) {
      const response = await service.chain(entry.body)
      assert.equal(response.status, 400)
      const error = errorOf(response)
      assert.equal(error.code, 'solid-invalid-parameter')
      assert.equal(error.field, entry.field)
    }
    assert.equal(kernel.chains.length, 0)
  })

  test('trim-curves / chain 的内核错误按 httpStatusOf 映射 404 / 422 / 503', async () => {
    const { kernel, service } = makeService()
    const cases: { failure: SolidKernelError; status: number }[] = [
      {
        failure: { code: 'solid-body-not-found', message: 'surface 不存在或已 dispose：surface-9' },
        status: 404,
      },
      {
        failure: { code: 'solid-operation-failed', message: '修剪边界不共面' },
        status: 422,
      },
      {
        failure: { code: 'solid-kernel-unavailable', message: 'OCCT wasm 未安装' },
        status: 503,
      },
    ]
    for (const entry of cases) {
      kernel.failure = entry.failure
      const trimmed = await service.trimCurves({
        surfaceId: 'surface-1',
        cutters: [{ points: TRIANGLE }],
        keep: 'inside',
      })
      assert.equal(trimmed.status, entry.status)
      assert.equal(errorOf(trimmed).code, entry.failure.code)
      const chained = await service.chain({
        steps: [{ type: 'surface', spec: { kind: 'planar', points: TRIANGLE } }, {
          type: 'trim',
          keep: 'inside',
          cutters: [{ points: TRIANGLE }],
        }],
      })
      assert.equal(chained.status, entry.status)
      assert.equal(errorOf(chained).code, entry.failure.code)
    }
  })
})
