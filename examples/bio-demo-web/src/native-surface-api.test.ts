import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { solidError } from '@zhuoju36/bio-solid'
import type {
  GeoBsplineSurfaceSpec,
  GeoSurfaceControlNet,
  GeoSurfacePoleEdit,
  GeoUntrimOptions,
  GeoUntrimmedFace,
  KernelCapabilities,
  MeshData,
} from '@zhuoju36/bio-solid'

import {
  createNativeSurfaceService,
  parseBsplineSurfaceSpec,
  parsePoleEdit,
  parseUntrimRequest,
} from './native-surface-api.ts'
import type { NativeSurfaceKernel, NativeSurfaceServiceOptions } from './native-surface-api.ts'
import type { GeoShapeApiResponse } from './geo-shape-api.ts'
import type { NativeProbe, NativeProbeResult } from './solid-native.ts'

const BIN = '/tmp/bio-occt-sidecar/bin/bio-occt-sidecar'

/** 假 sidecar 能力（K3：控制网 + 未修剪面）。 */
const SIDECAR_CAPS = {
  status: true,
  tessellateBox: true,
  tessellateSphere: true,
  filletBox: false,
  createBsplineSurface: true,
  readSurfaceControlNet: true,
  setSurfacePole: true,
  rebuildFace: true,
  brepImport: false,
  solidKernel: false,
} as const

function fakeProbe(overrides: Partial<NativeProbeResult> = {}): NativeProbe {
  return async () => ({
    ok: true,
    binPath: BIN,
    occtVersion: '7.9.1',
    capabilities: SIDECAR_CAPS,
    ...overrides,
  } as NativeProbeResult)
}

/** 极简未修剪面（1 个三角形），`meshToJson` 只做摊平。 */
function fakeFace(surfaceId: string): GeoUntrimmedFace {
  const mesh: MeshData = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    faceOfTriangle: new Uint32Array([0]),
    edges: [],
  }
  return {
    surfaceId,
    faceId: 'face-1',
    faceCount: 1,
    triangleCount: 1,
    area: 0.5,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    mesh,
  }
}

function fakeNet(poles: readonly (readonly [number, number, number][])[], surfaceId = 'surf-1'): GeoSurfaceControlNet {
  return {
    surfaceId,
    degreeU: 1,
    degreeV: 1,
    poles,
    weights: null,
    rational: false,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    multiplicitiesU: [2, 2],
    multiplicitiesV: [2, 2],
    periodic: false,
  }
}

interface FakeKernelState {
  readonly calls: string[]
  closed: boolean
}

/** 记录调用的假内核；`failPole` 用来验证错误映射。 */
function fakeKernel(
  state: FakeKernelState,
  options: { readonly failPole?: boolean } = {},
): NativeSurfaceKernel {
  const net = fakeNet([
    [
      [0, 0, 0],
      [0, 1, 0],
    ],
    [
      [1, 0, 0],
      [1, 1, 0],
    ],
  ])
  const capabilities: KernelCapabilities = {
    backend: 'native',
    occtVersion: 'occt@7.9.1',
    curve: false,
    surface: false,
    brep: false,
    surfaceControlNet: true,
    trimHistory: false,
    untrim: true,
    surfaceBlend: false,
    surfaceFillet: false,
    surfaceMatch: false,
    surfaceNetwork: false,
    nativeOnly: ['surfaceControlNet', 'untrim'],
  }
  return {
    capabilities,
    async createGeoBsplineSurface(spec: GeoBsplineSurfaceSpec) {
      state.calls.push(`create:${spec.poles.length}x${spec.poles[0]?.length ?? 0}`)
      return net
    },
    async readGeoSurfaceControlNet(surfaceId: string) {
      state.calls.push(`read:${surfaceId}`)
      return net
    },
    async setGeoSurfacePole(surfaceId: string, edit: GeoSurfacePoleEdit) {
      state.calls.push(`pole:${surfaceId}:${edit.u},${edit.v}`)
      if (options.failPole === true) {
        throw solidError('solid-invalid-parameter', 'u 超出控制网范围', 'u')
      }
      return net
    },
    async untrimGeoSurface(surfaceId: string, options?: GeoUntrimOptions) {
      state.calls.push(
        `untrim:${surfaceId}:${options?.tessellation?.lod ?? 'default'}`,
      )
      return fakeFace(surfaceId)
    },
    async close() {
      state.closed = true
    },
  }
}

function errorOf(response: GeoShapeApiResponse): { code?: unknown; message?: unknown } {
  return response.body['error'] as { code?: unknown; message?: unknown }
}

function makeService(
  options: Partial<NativeSurfaceServiceOptions> & { readonly env: Record<string, string | undefined> },
): { service: ReturnType<typeof createNativeSurfaceService>; state: FakeKernelState; opens: () => number } {
  const state: FakeKernelState = { calls: [], closed: false }
  let opens = 0
  const service = createNativeSurfaceService({
    env: options.env,
    exists: options.exists ?? (() => true),
    probe: options.probe ?? fakeProbe(),
    openKernel: async () => {
      opens += 1
      return fakeKernel(state)
    },
  })
  return { service, state, opens: () => opens }
}

describe('原生曲面可用性（无 binary 明确原因）', () => {
  test('未设置 BIO_OCCT_NATIVE_BIN：available=false，原因含环境变量与构建指引', async () => {
    const { service } = makeService({ env: {} })
    const status = await service.status()
    assert.equal(status.available, false)
    assert.match(status.reason ?? '', /BIO_OCCT_NATIVE_BIN/)
    assert.match(status.reason ?? '', /sidecar/)
  })

  test('binary 路径不存在：available=false，原因含路径', async () => {
    const { service } = makeService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      exists: () => false,
    })
    const status = await service.status()
    assert.equal(status.available, false)
    assert.match(status.reason ?? '', /不存在/)
    assert.match(status.reason ?? '', /bio-occt-sidecar/)
  })

  test('握手失败：available=false，原因带探测原文', async () => {
    const { service } = makeService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      probe: async () => ({ ok: false, reason: 'sidecar 启动超时' }),
    })
    const status = await service.status()
    assert.equal(status.available, false)
    assert.match(status.reason ?? '', /握手失败/)
    assert.match(status.reason ?? '', /sidecar 启动超时/)
  })

  test('握手成功但该构建没声明控制网：available=false，明确说能力未声明', async () => {
    const { service } = makeService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      probe: fakeProbe({
        capabilities: { ...SIDECAR_CAPS, createBsplineSurface: false } as never,
      }),
    })
    const status = await service.status()
    assert.equal(status.available, false)
    assert.match(status.reason ?? '', /未声明控制网能力/)
  })

  test('可用：available=true，带 binPath 与 OCCT 版本', async () => {
    const { service } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const status = await service.status()
    assert.equal(status.available, true)
    assert.equal(status.binPath, BIN)
    assert.equal(status.occtVersion, '7.9.1')
  })

  test('不可用时 create/read/pole/untrim 全部 503，且从不打开内核（不伪造）', async () => {
    const { service, opens } = makeService({ env: {} })
    for (const run of [
      () => service.create({ poles: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]] }),
      () => service.read({ surfaceId: 'surf-1' }),
      () => service.pole({ surfaceId: 'surf-1', u: 0, v: 0, point: [0, 0, 1] }),
      () => service.untrim({ surfaceId: 'surf-1' }),
    ]) {
      const response = await run()
      assert.equal(response.status, 503)
      assert.equal(errorOf(response).code, 'geometry-native-unavailable')
      assert.match(String(errorOf(response).message), /BIO_OCCT_NATIVE_BIN/)
    }
    assert.equal(opens(), 0, '不可用时不应 spawn 内核')
  })
})

describe('原生曲面操作（假内核）', () => {
  test('create：建 B 样条 + 读控制网 + 未修剪面（一条请求）', async () => {
    const { service, state, opens } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const response = await service.create({
      poles: [
        [
          [0, 0, 0],
          [0, 1, 0],
        ],
        [
          [1, 0, 0],
          [1, 1, 0],
        ],
      ],
      degreeU: 1,
      degreeV: 1,
    })
    assert.equal(response.status, 200)
    assert.equal(response.body['ok'], true)
    const controlNet = response.body['controlNet'] as GeoSurfaceControlNet
    assert.equal(controlNet.surfaceId, 'surf-1')
    assert.deepEqual(controlNet.poles, [
      [
        [0, 0, 0],
        [0, 1, 0],
      ],
      [
        [1, 0, 0],
        [1, 1, 0],
      ],
    ])
    const face = response.body['face'] as Record<string, unknown>
    assert.equal(face['faceId'], 'face-1')
    assert.equal(face['area'], 0.5)
    const mesh = face['mesh'] as { positions: unknown[]; indices: unknown[] }
    assert.deepEqual(mesh.positions, [0, 0, 0, 1, 0, 0, 0, 1, 0])
    assert.deepEqual(mesh.indices, [0, 1, 2])
    assert.deepEqual(state.calls, ['create:2x2', 'untrim:surf-1:medium'])
    assert.equal(opens(), 1)
  })

  test('create 的 spec 校验：极点太少/列数不一致/非有限坐标 → 400', async () => {
    const { service, state } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const tooFew = await service.create({ poles: [[[0, 0, 0], [0, 1, 0]]] })
    assert.equal(tooFew.status, 400)
    assert.equal(errorOf(tooFew).code, 'native-surface-invalid')

    const ragged = await service.create({
      poles: [
        [
          [0, 0, 0],
          [0, 1, 0],
        ],
        [
          [1, 0, 0],
          [1, 1, 0],
          [1, 2, 0],
        ],
      ],
    })
    assert.equal(ragged.status, 400)
    assert.match(String(errorOf(ragged).message), /列数必须一致/)

    const nan = await service.create({
      poles: [
        [
          [0, 0, Number.NaN],
          [0, 1, 0],
        ],
        [
          [1, 0, 0],
          [1, 1, 0],
        ],
      ],
    })
    assert.equal(nan.status, 400)
    assert.match(String(errorOf(nan).message), /有限数值/)
    assert.deepEqual(state.calls, [], '校验失败不得进内核')
  })

  test('pole：改极点后重建未修剪面（控制网 + 网格一起更新）', async () => {
    const { service, state } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const response = await service.pole({
      surfaceId: 'surf-1',
      u: 1,
      v: 1,
      point: [1, 1, 2.5],
    })
    assert.equal(response.status, 200)
    assert.ok(response.body['controlNet'] !== undefined)
    assert.ok(response.body['face'] !== undefined)
    assert.deepEqual(state.calls, ['pole:surf-1:1,1', 'untrim:surf-1:medium'])
  })

  test('pole 参数校验：u 负 / point 非有限 → 400', async () => {
    const { service, state } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const badU = await service.pole({ surfaceId: 'surf-1', u: -1, v: 0, point: [0, 0, 0] })
    assert.equal(badU.status, 400)
    assert.equal(errorOf(badU).code, 'native-surface-invalid')
    const badPoint = await service.pole({
      surfaceId: 'surf-1',
      u: 0,
      v: 0,
      point: [0, 0, Number.POSITIVE_INFINITY],
    })
    assert.equal(badPoint.status, 400)
    assert.deepEqual(state.calls, [])
  })

  test('pole 内核错误按契约映射（solid-invalid-parameter → 400）', async () => {
    const state: FakeKernelState = { calls: [], closed: false }
    const service = createNativeSurfaceService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      exists: () => true,
      probe: fakeProbe(),
      openKernel: async () => fakeKernel(state, { failPole: true }),
    })
    const response = await service.pole({ surfaceId: 'surf-1', u: 9, v: 9, point: [0, 0, 0] })
    assert.equal(response.status, 400)
    assert.equal(errorOf(response).code, 'solid-invalid-parameter')
  })

  test('untrim：可选 tolerance/lod 透传；缺省用内核默认', async () => {
    const state: FakeKernelState = { calls: [], closed: false }
    const service = createNativeSurfaceService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      exists: () => true,
      probe: fakeProbe(),
      openKernel: async () => fakeKernel(state),
    })
    const response = await service.untrim({
      surfaceId: 'surf-1',
      tolerance: 1e-6,
      tessellation: { lod: 'fine' },
    })
    assert.equal(response.status, 200)
    assert.deepEqual(state.calls, ['untrim:surf-1:fine'])
    const badLod = await service.untrim({ surfaceId: 'surf-1', tessellation: { lod: 'ultra' } })
    assert.equal(badLod.status, 400)
    const badTolerance = await service.untrim({ surfaceId: 'surf-1', tolerance: 0 })
    assert.equal(badTolerance.status, 400)
  })

  test('read：只读控制网', async () => {
    const { service, state } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const response = await service.read({ surfaceId: 'surf-1' })
    assert.equal(response.status, 200)
    assert.deepEqual(state.calls, ['read:surf-1'])
  })

  test('close：释放内核；再次操作重新打开', async () => {
    const { service, state, opens } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    await service.read({ surfaceId: 'surf-1' })
    assert.equal(opens(), 1)
    const closed = await service.close()
    assert.equal(closed.status, 200)
    assert.equal(closed.body['closed'], true)
    assert.equal(state.closed, true)
    const idle = await service.close()
    assert.equal(idle.body['closed'], false, '没有内核时 close 是幂等空操作')
    // 内核已关：下一次操作必须重新打开（不能沿用已关闭的内核）。
    await service.read({ surfaceId: 'surf-1' })
    assert.equal(opens(), 2)
  })
})

describe('解析器（纯函数）', () => {
  test('parseBsplineSurfaceSpec：缺省度数不写字段，显式度数校验', () => {
    const parsed = parseBsplineSurfaceSpec({
      poles: [
        [
          [0, 0, 0],
          [0, 1, 0],
        ],
        [
          [1, 0, 0],
          [1, 1, 0],
        ],
      ],
    })
    assert.ok(parsed.ok)
    assert.equal(parsed.value.degreeU, undefined)
    assert.equal(parsed.value.weights, undefined)

    const badDegree = parseBsplineSurfaceSpec({
      poles: [
        [
          [0, 0, 0],
          [0, 1, 0],
        ],
        [
          [1, 0, 0],
          [1, 1, 0],
        ],
      ],
      degreeU: 5,
    })
    assert.ok(!badDegree.ok)
    assert.equal(badDegree.response.status, 400)
  })

  test('parsePoleEdit：surfaceId 必需', () => {
    const parsed = parsePoleEdit({ u: 0, v: 0, point: [0, 0, 0] })
    assert.ok(!parsed.ok)
    assert.equal((parsed.response.body['error'] as { field?: string }).field, 'surfaceId')
  })

  test('parseUntrimRequest：lod 白名单 coarse/medium/fine', () => {
    assert.ok(parseUntrimRequest({ surfaceId: 'surf-1', tessellation: { lod: 'medium' } }).ok)
    assert.ok(!parseUntrimRequest({ surfaceId: 'surf-1', tessellation: { lod: 'low' } }).ok)
  })
})
