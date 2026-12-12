import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { solidError } from '@building-in-one/bio-solid'
import type {
  GeoBsplineSurfaceSpec,
  GeoSurfaceControlNet,
  GeoSurfacePoleEdit,
  GeoUntrimOptions,
  GeoUntrimmedFace,
  KernelCapabilities,
  MeshData,
} from '@building-in-one/bio-solid'

import type {
  NativeBrepBlendEdgeResult,
  NativeBrepBlendSurfaceResult,
  NativeBrepFilletResult,
  NativeBrepFilletSpec,
  NativeBrepUntrimResult,
  NativeBrepUntrimSpec,
  NativeMeshBrepResult,
  NativeMeshBrepSpec,
  NativeMatchSurfaceNet,
  NativeMatchSurfaceResult,
  NativeMatchSurfaceSpec,
  NativeNetworkSurfaceResult,
  NativeNetworkSurfaceSpec,
} from '@building-in-one/bio-occt-native'

import {
  brepFilletSnapshotJson,
  brepUntrimSnapshotJson,
  createNativeSurfaceService,
  matchSurfaceSnapshotJson,
  meshBrepToJson,
  networkSurfaceSnapshotJson,
  parseBsplineSurfaceSpec,
  parseBrepFilletRequest,
  parseBrepUntrimRequest,
  parseMatchSurfaceRequest,
  parseMeshBrepRequest,
  parseNetworkSurfaceRequest,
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
  meshToBrep: true,
  filletBrepEdges: true,
  untrimBrepFace: true,
  blendBrepEdges: true,
  blendBrepSurfaces: true,
  networkSurface: true,
  matchSurface: true,
  brepImport: false,
  brepExport: false,
  stlExport: false,
  stepImport: false,
  igesImport: false,
  stepExport: false,
  igesExport: false,
  bodyCreate: false,
  bodyBoolean: false,
  bodyTransform: false,
  bodyTessellate: false,
  bodyQuery: false,
  bodyDispose: false,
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

/** 最小的多面 B-Rep 结果（P262）：字段与真机同形，字节是占位符。 */
function fakeMeshBrep(): NativeMeshBrepResult {
  return {
    shapeId: 'shape-1',
    codec: 'occt-brep@1',
    bytes: Uint8Array.from([67, 65, 83, 67, 65, 68, 69]),
    byteLength: 7,
    inputTriangleCount: 1,
    mergeCoplanar: true,
    faceCount: 2,
    edgeCount: 1,
    vertexCount: 4,
    solid: false,
    closed: false,
    freeEdgeCount: 1,
    nonManifoldEdgeCount: 0,
    valid: true,
    windingNormalized: false,
    area: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    mesh: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
      normals: new Float32Array(12),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
      faceOfTriangle: Uint32Array.from([0, 0]),
      edges: [],
    },
    topology: {
      solid: false,
      faceAreas: [0.5, 0.5],
      edges: [
        {
          points: new Float32Array([0, 0, 0, 1, 0, 0]),
          faceIndices: Uint32Array.from([0, 1]),
        },
      ],
    },
  }
}

function fakeBrepFillet(): NativeBrepFilletResult {
  return {
    shapeId: 'shape-1',
    codec: 'occt-brep@1',
    bytes: Uint8Array.from([67, 65, 83, 67, 65, 68, 69]),
    byteLength: 7,
    faceCount: 2,
    edgeCount: 2,
    vertexCount: 4,
    solid: false,
    valid: true,
    area: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    mesh: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
      normals: new Float32Array(12),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
      faceOfTriangle: Uint32Array.from([0, 0]),
      edges: [],
    },
    topology: {
      solid: false,
      faceAreas: [0.5, 0.5],
      faceTriangleCounts: [1, 1],
      edges: [
        {
          points: new Float32Array([0, 0, 0, 1, 0, 0]),
          faceIndices: Uint32Array.from([0, 1]),
        },
        {
          points: new Float32Array([1, 0, 0, 1, 1, 0]),
          faceIndices: Uint32Array.from([0, 1]),
        },
      ],
    },
    selectedEdgeCount: 2,
    radius: 0.1,
  }
}

/** 最小面级反修剪结果（P307）：2 面、目标面 0.5→1 m²；字节是占位符。 */
function fakeBrepUntrim(): NativeBrepUntrimResult {
  return {
    shapeId: 'shape-untrim-1',
    codec: 'occt-brep@1',
    bytes: Uint8Array.from([67, 65, 83, 67, 65, 68, 69]),
    byteLength: 7,
    faceCount: 2,
    edgeCount: 2,
    vertexCount: 4,
    solid: false,
    valid: true,
    area: 1.5,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    mesh: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
      normals: new Float32Array(12),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
      faceOfTriangle: Uint32Array.from([0, 1]),
      edges: [],
    },
    topology: {
      solid: false,
      faceAreas: [1, 0.5],
      faceTriangleCounts: [1, 1],
      edges: [
        {
          points: new Float32Array([0, 0, 0, 1, 0, 0]),
          faceIndices: Uint32Array.from([0]),
        },
        {
          points: new Float32Array([1, 0, 0, 1, 1, 0]),
          faceIndices: Uint32Array.from([0, 1]),
        },
      ],
    },
    faceId: 0,
    previousFaceArea: 0.5,
    newFaceArea: 1,
    naturalBounds: { u: [0, 1], v: [0, 1] },
    surfaceType: 'bspline',
    degreeU: 3,
    degreeV: 3,
    closed: false,
    freeEdgeCount: 2,
    nonManifoldEdgeCount: 0,
    sewTolerance: 1e-4,
    sewApplied: true,
  }
}

/** 最小的曲线网建面结果（P274）：一张面、1 m²、valid；字节是占位符。 */
function fakeNetworkSurface(
  overrides: Partial<NativeNetworkSurfaceResult> = {},
): NativeNetworkSurfaceResult {
  return {
    shapeId: 'shape-network-1',
    codec: 'occt-brep@1',
    bytes: Uint8Array.from([67, 65, 83, 67, 65, 68, 69]),
    byteLength: 7,
    faceCount: 1,
    edgeCount: 4,
    vertexCount: 4,
    solid: false,
    valid: true,
    area: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    mesh: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
      faceOfTriangle: Uint32Array.from([0, 0]),
      edges: [],
    },
    topology: {
      solid: false,
      faceAreas: [1],
      faceTriangleCounts: [2],
      edges: [
        {
          points: new Float32Array([0, 0, 0, 1, 0, 0]),
          faceIndices: Uint32Array.from([0]),
        },
      ],
    },
    curveCount: 4,
    uCurveCount: 2,
    vCurveCount: 2,
    mode: 'network-2x2',
    closed: true,
    surfaceType: 'bspline',
    degreeU: 1,
    degreeV: 1,
    ...overrides,
  }
}

/** 假匹配结果：极点原样回传（服务端不改变几何），偏差是占位值。 */
function fakeMatchSurface(
  spec: NativeMatchSurfaceSpec,
  overrides: Partial<NativeMatchSurfaceResult> = {},
): NativeMatchSurfaceResult {
  return {
    shapeId: 'shape-match-1',
    codec: 'occt-brep@1',
    bytes: Uint8Array.from([67, 65, 83, 67, 65, 68, 69]),
    byteLength: 7,
    faceCount: 1,
    edgeCount: 4,
    vertexCount: 4,
    solid: false,
    valid: true,
    area: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    mesh: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
      faceOfTriangle: Uint32Array.from([0, 0]),
      edges: [],
    },
    topology: {
      solid: false,
      faceAreas: [1],
      faceTriangleCounts: [2],
      edges: [
        {
          points: new Float32Array([0, 0, 0, 1, 0, 0]),
          faceIndices: Uint32Array.from([0]),
        },
      ],
    },
    surfaceType: 'bspline',
    degreeU: spec.source.degreeU,
    degreeV: spec.source.degreeV,
    poles: spec.source.poles.map((row) => row.map((point) => [point[0], point[1], point[2]])),
    sourceSide: spec.sourceSide,
    targetSide: spec.targetSide,
    continuity: spec.continuity,
    orientation: 'forward',
    changed: true,
    deviation: {
      samples: 33,
      maxPosition: 1e-15,
      maxNormalAngleDeg: 0,
      maxCurvatureDelta: 1e-15,
      positionTolerance: 1e-6,
      angleToleranceDeg: 1e-3,
      curvatureTolerance: 1e-4,
    },
    matchedEdge: [
      [0, 0, 0],
      [1, 0, 0],
    ],
    targetEdge: [
      [0, 1, 0],
      [1, 1, 0],
    ],
    ...overrides,
  }
}

/** 记录调用的假内核；`failPole` 用来验证错误映射。 */
function fakeKernel(
  state: FakeKernelState,
  options: {
    readonly failPole?: boolean
    readonly failNetwork?: boolean
    readonly failUntrim?: boolean
    readonly failMatch?: boolean
  } = {},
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
    curveSelfIntersect: false,
    surface: false,
    brep: false,
    surfaceControlNet: true,
    trimHistory: false,
    untrim: true,
    surfaceBlend: false,
    surfaceFillet: false,
    surfaceMatch: false,
    surfaceNetwork: true,
    brepFillet: false,
    brepBlend: false,
    brepUntrim: false,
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
    async meshToBrep(spec: NativeMeshBrepSpec) {
      state.calls.push(`meshToBrep:${spec.indices.length / 3}`)
      return fakeMeshBrep()
    },
    async filletBrepEdges(spec: NativeBrepFilletSpec) {
      const selection = spec.selectAll === true ? 'all' : String(spec.edgeIndices?.join(','))
      state.calls.push(`fillet:${spec.radius}:${selection}`)
      return fakeBrepFillet()
    },
    async untrimBrepFace(spec: NativeBrepUntrimSpec) {
      state.calls.push(`untrimFace:${spec.faceId}:${spec.tolerance ?? '-'}`)
      if (options.failUntrim === true) {
        throw solidError(
          'solid-operation-failed',
          '第 0 张面的底层曲面是 平面（Geom_Plane）；面级反修剪只支持 B 样条曲面。',
        )
      }
      return fakeBrepUntrim()
    },
    async blendBrepEdges(): Promise<NativeBrepBlendEdgeResult> {
      throw solidError('solid-operation-failed', 'blendBrepEdges 未在控制网测试中使用')
    },
    async blendBrepSurfaces(): Promise<NativeBrepBlendSurfaceResult> {
      throw solidError('solid-operation-failed', 'blendBrepSurfaces 未在控制网测试中使用')
    },
    async buildNetworkSurface(spec: NativeNetworkSurfaceSpec) {
      state.calls.push(
        `network:${spec.curves.length}:${spec.uCount ?? '-'}:${spec.curves[0]?.length ?? 0}`,
      )
      if (options.failNetwork === true) {
        throw solidError(
          'solid-operation-failed',
          '曲线网不闭合：curves[0] 的起点没有与任何其它曲线的端点相接。',
        )
      }
      const count = spec.curves.length
      const uCount = spec.uCount ?? 2
      return fakeNetworkSurface({
        curveCount: count,
        uCurveCount: uCount,
        vCurveCount: count - uCount,
        mode:
          count === 2
            ? 'loft-2'
            : count === 3
              ? 'boundary-3'
              : spec.uCount === 2
                ? 'network-2x2'
                : 'boundary-4',
        closed: count > 2,
      })
    },
    async matchSurface(spec: NativeMatchSurfaceSpec) {
      state.calls.push(
        `match:${spec.sourceSide}:${spec.targetSide}:${spec.continuity}:${spec.samples ?? '-'}`,
      )
      if (options.failMatch === true) {
        throw solidError(
          'solid-operation-failed',
          '无法精确匹配边界：v0 沿 U 方向为 2 个极点 / 1 度，v1 沿 U 方向为 3 个极点 / 2 度；' +
            '精确 G0 要求沿边次数与极点数目都相同（本实现不做升阶/节点插入）。',
        )
      }
      return fakeMatchSurface(spec)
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
  options: Partial<NativeSurfaceServiceOptions> & {
    readonly env: Record<string, string | undefined>
    readonly kernelOptions?: {
      readonly failPole?: boolean
      readonly failNetwork?: boolean
      readonly failUntrim?: boolean
      readonly failMatch?: boolean
    }
  },
): { service: ReturnType<typeof createNativeSurfaceService>; state: FakeKernelState; opens: () => number } {
  const state: FakeKernelState = { calls: [], closed: false }
  let opens = 0
  const service = createNativeSurfaceService({
    env: options.env,
    exists: options.exists ?? (() => true),
    probe: options.probe ?? fakeProbe(),
    openKernel: async () => {
      opens += 1
      return fakeKernel(state, options.kernelOptions ?? {})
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
        capabilities: {
          ...SIDECAR_CAPS,
          createBsplineSurface: false,
          meshToBrep: false,
          filletBrepEdges: false,
          untrimBrepFace: false,
          blendBrepEdges: false,
          blendBrepSurfaces: false,
          networkSurface: false,
          matchSurface: false,
        } as never,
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
    assert.equal(status.meshToBrep, true)
    assert.equal(status.brepFillet, true)
    assert.equal(status.brepUntrim, true)
  })

  test('不可用时 create/read/pole/untrim 全部 503，且从不打开内核（不伪造）', async () => {
    const { service, opens } = makeService({ env: {} })
    for (const run of [
      () => service.create({ poles: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]] }),
      () => service.read({ surfaceId: 'surf-1' }),
      () => service.pole({ surfaceId: 'surf-1', u: 0, v: 0, point: [0, 0, 1] }),
      () => service.untrim({ surfaceId: 'surf-1' }),
      () =>
        service.matchSurface({
          source: { poles: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]], degreeU: 1, degreeV: 1 },
          target: { poles: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]], degreeU: 1, degreeV: 1 },
          sourceSide: 'v0',
          targetSide: 'v0',
          continuity: 'G0',
        }),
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


describe('原生 MeshToNURBS（P262）', () => {
  const cubeLike = {
    positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
    indices: [0, 1, 2, 0, 2, 3],
  }

  test('POST body → {meshToBrep}：字节回 base64、拓扑/网格摊平、调用内核', async () => {
    const { service, state } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const response = await service.meshToBrep({ ...cubeLike, mergeCoplanar: false })
    assert.equal(response.status, 200)
    const body = response.body['meshToBrep'] as Record<string, unknown>
    assert.equal(body['faceCount'], 2)
    const brepJson = body['brep'] as { codec: string; dataBase64: string }
    assert.equal(brepJson.codec, 'occt-brep@1')
    assert.equal(brepJson.dataBase64, Buffer.from(fakeMeshBrep().bytes).toString('base64'))
    assert.equal(body['freeEdgeCount'], 1)
    const topology = body['topology'] as { edges: { points: number[]; faceIndices: number[] }[] }
    assert.deepEqual(topology.edges[0]?.points, [0, 0, 0, 1, 0, 0])
    assert.deepEqual(topology.edges[0]?.faceIndices, [0, 1])
    const mesh = body['mesh'] as { positions: number[]; indices: number[] }
    assert.equal(mesh.positions.length, 12)
    assert.equal(mesh.indices.length, 6)
    assert.ok(state.calls.includes('meshToBrep:2'))
  })

  test('无 binary：503 geometry-native-unavailable，且不打开内核', async () => {
    const { service, opens } = makeService({ env: {} })
    const response = await service.meshToBrep(cubeLike)
    assert.equal(response.status, 503)
    assert.equal(errorOf(response).code, 'geometry-native-unavailable')
    assert.match(String(errorOf(response).message), /BIO_OCCT_NATIVE_BIN/)
    assert.equal(opens(), 0)
  })

  test('非法请求：400 native-surface-invalid（不 spawn 内核）', async () => {
    const { service, opens } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    for (const body of [
      null,
      { positions: [0, 0, 0], indices: [0, 1, 2] },
      { positions: [0, 0, Number.NaN, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
      { positions: cubeLike.positions, indices: [0, 1, 9] },
      { positions: cubeLike.positions, indices: cubeLike.indices, mergeCoplanar: 'yes' },
      { positions: cubeLike.positions, indices: cubeLike.indices, tolerance: -1 },
    ]) {
      const response = await service.meshToBrep(body)
      assert.equal(response.status, 400, JSON.stringify(body))
      assert.equal(errorOf(response).code, 'native-surface-invalid')
    }
    assert.equal(opens(), 0)
  })

  test('解析器与序列化：tolerance 上限/正数、JSON 字段完整', () => {
    for (const body of [
      { positions: cubeLike.positions, indices: cubeLike.indices, tolerance: 2 },
      { positions: cubeLike.positions, indices: cubeLike.indices, deflection: 0 },
    ]) {
      const parsed = parseMeshBrepRequest(body)
      assert.equal(parsed.ok, false)
    }
    const json = meshBrepToJson(fakeMeshBrep())
    assert.equal(json['byteLength'], 7)
    assert.equal(json['solid'], false)
    const topology = json['topology'] as { faceAreas: number[]; edges: unknown[] }
    assert.deepEqual(topology.faceAreas, [0.5, 0.5])
    assert.equal(topology.edges.length, 1)
  })
})

describe('原生边圆角（P269）', () => {
  const brep = Buffer.from('CASCADE Topology V1\nfake\n', 'utf8').toString('base64')
  const snapshot = { codec: 'occt-brep@1', dataBase64: brep }
  const request = { ...snapshot, radius: 0.1, edgeIndices: [0, 1] }

  test('POST body → {snapshot}：字节回 base64、拓扑/网格转 polysurface 口径、调用内核', async () => {
    const { service, state } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const response = await service.filletEdges(request)
    assert.equal(response.status, 200)
    const snapshot = response.body['snapshot'] as Record<string, unknown>
    assert.equal(snapshot['faceCount'], 2)
    const brepJson = snapshot['brep'] as { codec: string; dataBase64: string }
    assert.equal(brepJson.codec, 'occt-brep@1')
    assert.equal(brepJson.dataBase64, Buffer.from(fakeBrepFillet().bytes).toString('base64'))
    assert.equal(snapshot['selectedEdgeCount'], 2)
    assert.equal(snapshot['radius'], 0.1)
    const topology = snapshot['topology'] as {
      faces: { area: number; triangleCount: number }[]
      edges: { points: number[][]; faceIndices: number[] }[]
    }
    assert.deepEqual(topology.faces, [
      { area: 0.5, triangleCount: 1 },
      { area: 0.5, triangleCount: 1 },
    ])
    assert.deepEqual(topology.edges[0]?.points, [[0, 0, 0], [1, 0, 0]])
    assert.deepEqual(topology.edges[0]?.faceIndices, [0, 1])
    const mesh = snapshot['mesh'] as { positionsBase64: string; triangleCount: number }
    assert.equal(typeof mesh.positionsBase64, 'string')
    assert.equal(mesh.triangleCount, 2)
    assert.ok(state.calls.includes('fillet:0.1:0,1'))
  })

  test('无 binary：503 geometry-native-unavailable，且不打开内核', async () => {
    const { service, opens } = makeService({ env: {} })
    const response = await service.filletEdges(request)
    assert.equal(response.status, 503)
    assert.equal(errorOf(response).code, 'geometry-native-unavailable')
    assert.match(String(errorOf(response).message), /BIO_OCCT_NATIVE_BIN/)
    assert.equal(opens(), 0)
  })

  test('非法请求：400 native-surface-invalid（不 spawn 内核）', async () => {
    const { service, opens } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    for (const body of [
      null,
      { ...snapshot, radius: 0, selectAll: true },
      { ...snapshot, radius: 0.1 },
      { ...snapshot, radius: 0.1, edgeIndices: [] },
      { ...snapshot, radius: 0.1, edgeIndices: [0, 0] },
      { ...snapshot, radius: 0.1, edgeIndices: [-1] },
      { ...snapshot, radius: 0.1, edgeIndices: [0], selectAll: true },
      { ...snapshot, radius: 0.1, edgeIndices: [0], deflection: 0 },
    ]) {
      const response = await service.filletEdges(body)
      assert.equal(response.status, 400, JSON.stringify(body))
      assert.equal(errorOf(response).code, 'native-surface-invalid')
    }
    // 快照内容坏了是 422 solid-import-failed（不是请求语法错）：codec 缺失/不匹配、
    // dataBase64 损坏。都不 spawn 内核。
    for (const body of [
      { radius: 0.1, selectAll: true },
      { ...snapshot, radius: 0.1, selectAll: true, codec: undefined },
      { ...snapshot, radius: 0.1, selectAll: true, codec: 'geom-brep@1' },
      { ...snapshot, dataBase64: '***', radius: 0.1, selectAll: true },
    ]) {
      const response = await service.filletEdges(body)
      assert.equal(response.status, 422, JSON.stringify(body))
      assert.equal(errorOf(response).code, 'solid-import-failed')
    }
    assert.equal(opens(), 0)
  })

  test('解析器：选择器二选一、半径上限、base64 形状', () => {
    assert.equal(parseBrepFilletRequest(request).ok, true)
    assert.equal(parseBrepFilletRequest({ ...snapshot, radius: 0.1, selectAll: true }).ok, true)
    for (const body of [
      { ...snapshot, radius: 1001, selectAll: true },
      { ...snapshot, radius: 0.1 },
      { ...snapshot, radius: 0.1, edgeIndices: [0], selectAll: true },
      { ...snapshot, dataBase64: '', radius: 0.1, selectAll: true },
      { ...snapshot, dataBase64: 'AAAA', radius: 0.1, selectAll: 'yes' },
    ]) {
      assert.equal(parseBrepFilletRequest(body).ok, false, JSON.stringify(body))
    }
  })

  test('序列化：公开字段与 fake 结果一致（体积只在实体时出现）', () => {
    const json = brepFilletSnapshotJson(fakeBrepFillet())
    assert.equal(json['valid'], true)
    assert.equal(json['volume'], undefined)
    assert.equal((json['topology'] as { solid: boolean }).solid, false)
  })
})

describe('原生面级反修剪（P307）', () => {
  const brep = Buffer.from('CASCADE Topology V1\nfake\n', 'utf8').toString('base64')
  const snapshot = { codec: 'occt-brep@1', dataBase64: brep }
  const request = { ...snapshot, faceId: 0 }

  test('POST body → {snapshot}：面号/自然域/目标面面积/开闭状态带出、调用内核', async () => {
    const { service, state } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const response = await service.untrimFace(request)
    assert.equal(response.status, 200)
    const snapshot = response.body['snapshot'] as Record<string, unknown>
    assert.equal(snapshot['faceCount'], 2)
    assert.equal(snapshot['faceId'], 0)
    assert.equal(snapshot['previousFaceArea'], 0.5)
    assert.equal(snapshot['newFaceArea'], 1)
    assert.equal(snapshot['closed'], false)
    assert.equal(snapshot['freeEdgeCount'], 2)
    assert.equal(snapshot['surfaceType'], 'bspline')
    assert.equal(snapshot['sewApplied'], true)
    assert.deepEqual(snapshot['naturalBounds'], { u: [0, 1], v: [0, 1] })
    const brepJson = snapshot['brep'] as { codec: string; dataBase64: string }
    assert.equal(brepJson.codec, 'occt-brep@1')
    assert.equal(brepJson.dataBase64, Buffer.from(fakeBrepUntrim().bytes).toString('base64'))
    const topology = snapshot['topology'] as {
      faces: { area: number; triangleCount: number }[]
      edges: { points: number[][]; faceIndices: number[] }[]
    }
    assert.deepEqual(topology.faces, [
      { area: 1, triangleCount: 1 },
      { area: 0.5, triangleCount: 1 },
    ])
    assert.deepEqual(topology.edges[1]?.faceIndices, [0, 1])
    assert.ok(state.calls.includes('untrimFace:0:-'))
  })

  test('sidecar 拒绝原文透传：422 + solid-operation-failed（不改写）', async () => {
    const { service } = makeService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      kernelOptions: { failUntrim: true },
    })
    const response = await service.untrimFace(request)
    assert.equal(response.status, 422)
    assert.equal(errorOf(response).code, 'solid-operation-failed')
    assert.match(String(errorOf(response).message), /只支持 B 样条曲面/)
  })

  test('无 binary：503 geometry-native-unavailable，且不打开内核', async () => {
    const { service, opens } = makeService({ env: {} })
    const response = await service.untrimFace(request)
    assert.equal(response.status, 503)
    assert.equal(errorOf(response).code, 'geometry-native-unavailable')
    assert.match(String(errorOf(response).message), /BIO_OCCT_NATIVE_BIN/)
    assert.equal(opens(), 0)
  })

  test('非法请求：400 native-surface-invalid（不 spawn 内核）', async () => {
    const { service, opens } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    for (const body of [
      null,
      { ...snapshot, faceId: -1 },
      { ...snapshot, faceId: 1.5 },
      { ...snapshot, faceId: '0' },
      { ...snapshot, faceId: 0, tolerance: 0 },
      { ...snapshot, faceId: 0, tolerance: 2 },
      { ...snapshot, faceId: 0, deflection: 0 },
    ]) {
      const response = await service.untrimFace(body)
      assert.equal(response.status, 400, JSON.stringify(body))
      assert.equal(errorOf(response).code, 'native-surface-invalid')
    }
    for (const body of [
      { faceId: 0 },
      { ...snapshot, faceId: 0, codec: undefined },
      { ...snapshot, faceId: 0, codec: 'geom-brep@1' },
      { ...snapshot, dataBase64: '***', faceId: 0 },
    ]) {
      const response = await service.untrimFace(body)
      assert.equal(response.status, 422, JSON.stringify(body))
      assert.equal(errorOf(response).code, 'solid-import-failed')
    }
    assert.equal(opens(), 0)
  })

  test('解析器：faceId 非负整数、容差 (0,1]、base64 形状', () => {
    assert.equal(parseBrepUntrimRequest(request).ok, true)
    assert.equal(
      parseBrepUntrimRequest({ ...snapshot, faceId: 2, tolerance: 0.01 }).ok,
      true,
    )
    for (const body of [
      { ...snapshot, faceId: -1 },
      { ...snapshot, faceId: 1.5 },
      { ...snapshot, faceId: '0' },
      { ...snapshot, dataBase64: '', faceId: 0 },
      { ...snapshot, dataBase64: 'AAAA', faceId: 0, tolerance: 0 },
      { ...snapshot, dataBase64: 'AAAA', faceId: 0, tolerance: 1.5 },
      { ...snapshot, dataBase64: 'AAAA', faceId: 0, deflection: -0.1 },
    ]) {
      assert.equal(parseBrepUntrimRequest(body).ok, false, JSON.stringify(body))
    }
  })

  test('序列化：面号/自然域/开闭字段与 fake 结果一致', () => {
    const json = brepUntrimSnapshotJson(fakeBrepUntrim())
    assert.equal(json['valid'], true)
    assert.equal(json['faceId'], 0)
    assert.equal(json['closed'], false)
    assert.equal(json['freeEdgeCount'], 2)
    assert.deepEqual(json['naturalBounds'], { u: [0, 1], v: [0, 1] })
    assert.deepEqual(
      (json['topology'] as { faces: unknown }).faces,
      [
        { area: 1, triangleCount: 1 },
        { area: 0.5, triangleCount: 1 },
      ],
    )
  })

  test('可用性视图：brepUntrim 由握手 untrimBrepFace 推导', async () => {
    const enabled = await makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } }).service.status()
    assert.equal(enabled.available, true)
    assert.equal(enabled.brepUntrim, true)
    const disabled = await makeService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      probe: fakeProbe({
        capabilities: { ...SIDECAR_CAPS, untrimBrepFace: false } as never,
      }),
    }).service.status()
    assert.equal(disabled.brepUntrim, false)
  })
})

describe('原生曲线网建面（P274 NetworkSrf）', () => {
  const square = [
    [[0, 0, 0], [1, 0, 0]],
    [[0, 1, 0], [1, 1, 0]],
    [[0, 0, 0], [0, 1, 0]],
    [[1, 0, 0], [1, 1, 0]],
  ]
  const request = { curves: square, uCount: 2, tolerance: 0.001 }

  test('POST body → {snapshot}：2×2 曲线网调用内核、快照字段齐备', async () => {
    const { service, state } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const response = await service.networkSurface(request)
    assert.equal(response.status, 200)
    assert.equal(response.body['ok'], true)
    const snapshot = response.body['snapshot'] as Record<string, unknown>
    assert.equal(snapshot['solid'], false)
    assert.equal(snapshot['valid'], true)
    assert.equal(snapshot['area'], 1)
    assert.equal(snapshot['curveCount'], 4)
    assert.equal(snapshot['uCurveCount'], 2)
    assert.equal(snapshot['vCurveCount'], 2)
    assert.equal(snapshot['mode'], 'network-2x2')
    assert.equal(snapshot['closed'], true)
    assert.equal(snapshot['surfaceType'], 'bspline')
    assert.equal(snapshot['degreeU'], 1)
    assert.equal(snapshot['degreeV'], 1)
    assert.equal(typeof (snapshot['brep'] as { dataBase64?: unknown }).dataBase64, 'string')
    const topology = snapshot['topology'] as {
      solid: boolean
      faces: { area: number; triangleCount: number }[]
      edges: { points: number[][]; faceIndices: number[] }[]
    }
    assert.equal(topology.solid, false)
    assert.deepEqual(topology.faces, [{ area: 1, triangleCount: 2 }])
    assert.deepEqual(topology.edges[0]?.points, [[0, 0, 0], [1, 0, 0]])
    assert.deepEqual(topology.edges[0]?.faceIndices, [0])
    const mesh = snapshot['mesh'] as { positionsBase64: string; triangleCount: number }
    assert.equal(typeof mesh.positionsBase64, 'string')
    assert.equal(mesh.triangleCount, 2)
    assert.ok(state.calls.includes('network:4:2:2'))
  })

  test('3 条 / 2 条：分组与 mode 按输入数如实上报', async () => {
    const { service, state } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const triangle = {
      curves: [
        [[0, 0, 0], [1, 0, 0]],
        [[1, 0, 0], [0, 1, 0]],
        [[0, 1, 0], [0, 0, 0]],
      ],
    }
    const three = await service.networkSurface(triangle)
    assert.equal(three.status, 200)
    assert.equal((three.body['snapshot'] as Record<string, unknown>)['mode'], 'boundary-3')
    assert.equal((three.body['snapshot'] as Record<string, unknown>)['curveCount'], 3)
    assert.ok(state.calls.includes('network:3:-:2'))

    const loft = {
      curves: [
        [[0, 0, 0], [2, 0, 0]],
        [[0, 1, 0], [2, 1, 0]],
      ],
    }
    const two = await service.networkSurface(loft)
    assert.equal(two.status, 200)
    const snapshot = two.body['snapshot'] as Record<string, unknown>
    assert.equal(snapshot['mode'], 'loft-2')
    assert.equal(snapshot['closed'], false)
    assert.equal(snapshot['uCurveCount'], 2)
    assert.equal(snapshot['vCurveCount'], 0)
    assert.ok(state.calls.includes('network:2:-:2'))
  })

  test('无 binary：503 geometry-native-unavailable，且不打开内核', async () => {
    const { service, opens } = makeService({ env: {} })
    const response = await service.networkSurface(request)
    assert.equal(response.status, 503)
    assert.equal(errorOf(response).code, 'geometry-native-unavailable')
    assert.match(String(errorOf(response).message), /BIO_OCCT_NATIVE_BIN/)
    assert.equal(opens(), 0)
  })

  test('几何失败明确 422：端点不接的原文透出，不伪造快照', async () => {
    const { service } = makeService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      kernelOptions: { failNetwork: true },
    })
    const response = await service.networkSurface(request)
    assert.equal(response.status, 422)
    const error = errorOf(response)
    assert.equal(error.code, 'solid-operation-failed')
    assert.match(String(error.message), /不闭合/)
    assert.equal(response.body['snapshot'], undefined)
  })

  test('非法请求：400 native-surface-invalid（不 spawn 内核）', async () => {
    const { service, opens } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    for (const body of [
      null,
      { curves: [[[0, 0, 0], [1, 0, 0]]] },
      { curves: square.concat([[[0, 0, 0], [1, 1, 0]]]) },
      { curves: [[[0, 0, 0]], [[1, 0, 0], [1, 1, 0]]] },
      { curves: [[[0, 0, 0], [1, 0, 'x']], [[1, 0, 0], [1, 1, 0]]] },
      { curves: square, uCount: 4 },
      { curves: square, uCount: '2' },
      { curves: square, tolerance: 0 },
      { curves: square, tolerance: 2 },
      { curves: square, deflection: 0 },
    ]) {
      const response = await service.networkSurface(body)
      assert.equal(response.status, 400, JSON.stringify(body))
      assert.equal(errorOf(response).code, 'native-surface-invalid')
    }
    assert.equal(opens(), 0)
  })

  test('解析器：2/3/4 条、uCount 范围、容差/弦高', () => {
    assert.equal(parseNetworkSurfaceRequest(request).ok, true)
    assert.equal(
      parseNetworkSurfaceRequest({ curves: square.slice(0, 3), uCount: 1 }).ok,
      true,
    )
    assert.equal(parseNetworkSurfaceRequest({ curves: square.slice(0, 2) }).ok, true)
    for (const body of [
      null,
      { curves: [] },
      { curves: square, uCount: 0 },
      { curves: square, uCount: 4 },
      { curves: square, tolerance: -1 },
      { curves: square, tolerance: 1.5 },
      { curves: square, deflection: -0.1 },
    ]) {
      assert.equal(parseNetworkSurfaceRequest(body).ok, false, JSON.stringify(body))
    }
  })

  test('序列化：solid=false、逐面 area/triangleCount、分组/次数带出', () => {
    const json = networkSurfaceSnapshotJson(fakeNetworkSurface())
    assert.equal(json['solid'], false)
    assert.equal(json['volume'], undefined)
    assert.equal(json['mode'], 'network-2x2')
    assert.equal(json['degreeU'], 1)
    assert.equal(json['degreeV'], 1)
    assert.deepEqual(
      (json['topology'] as { faces: unknown }).faces,
      [{ area: 1, triangleCount: 2 }],
    )
    assert.equal(typeof (json['mesh'] as { positionsBase64: string }).positionsBase64, 'string')
  })

  test('可用性视图：surfaceNetwork 实际绑定来自握手 networkSurface', async () => {
    const enabled = await makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } }).service.status()
    assert.equal(enabled.available, true)
    assert.equal(enabled.surfaceNetwork, true)
    assert.equal(enabled.brepFillet, true)
    assert.equal(enabled.meshToBrep, true)

    const disabled = await makeService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      probe: fakeProbe({
        capabilities: {
          ...SIDECAR_CAPS,
          networkSurface: false,
        } as never,
      }),
    }).service.status()
    assert.equal(disabled.surfaceNetwork, false)
  })
})

describe('曲面匹配（P306 MatchSrf）', () => {
  const net: NativeMatchSurfaceNet = {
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
  }
  const body = {
    source: net,
    target: net,
    sourceSide: 'v0',
    targetSide: 'v1',
    continuity: 'G1',
    samples: 17,
  }

  test('请求校验：合法；畸形 side/continuity/weights/极点全部 400', () => {
    const parsed = parseMatchSurfaceRequest(body)
    assert.equal(parsed.ok, true)
    if (parsed.ok) {
      assert.equal(parsed.value.sourceSide, 'v0')
      assert.equal(parsed.value.targetSide, 'v1')
      assert.equal(parsed.value.continuity, 'G1')
      assert.equal(parsed.value.samples, 17)
    }
    for (const invalid of [
      null,
      { ...body, source: undefined },
      { ...body, sourceSide: 'e0' },
      { ...body, targetSide: 'u2' },
      { ...body, continuity: 'C1' },
      { ...body, source: { ...net, weights: [[1]] } },
      { ...body, source: { ...net, poles: [[[0, 0, 0], [0, 1, 0]]] } },
      {
        ...body,
        target: { ...net, poles: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0]]] },
      },
      { ...body, source: { ...net, degreeU: 2 } },
      { ...body, samples: 4 },
      { ...body, samples: 202 },
      { ...body, deflection: 0 },
    ]) {
      const result = parseMatchSurfaceRequest(invalid)
      assert.equal(result.ok, false, JSON.stringify(invalid).slice(0, 120))
    }
  })

  test('服务端：委托内核并回 poles/偏差/方向快照', async () => {
    const { service, state } = makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } })
    const response = await service.matchSurface(body)
    assert.equal(response.status, 200)
    assert.equal(response.body['ok'], true)
    const snapshot = response.body['snapshot'] as Record<string, unknown>
    assert.equal(snapshot['continuity'], 'G1')
    assert.equal(snapshot['sourceSide'], 'v0')
    assert.equal(snapshot['targetSide'], 'v1')
    assert.equal(snapshot['orientation'], 'forward')
    assert.equal(snapshot['changed'], true)
    const poles = snapshot['poles'] as number[][][]
    assert.equal(poles.length, 2)
    assert.deepEqual(poles[1]?.[0], [1, 0, 0])
    const deviation = snapshot['deviation'] as Record<string, number>
    assert.equal(deviation['samples'], 33)
    assert.equal(deviation['maxPosition'], 1e-15)
    assert.equal(state.calls[0], 'match:v0:v1:G1:17')
  })

  test('几何规格不匹配：422 + sidecar 原文，不返回快照', async () => {
    const { service } = makeService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      kernelOptions: { failMatch: true },
    })
    const response = await service.matchSurface(body)
    assert.equal(response.status, 422)
    assert.equal(errorOf(response).code, 'solid-operation-failed')
    assert.match(String(errorOf(response).message), /无法精确匹配边界/)
    assert.equal(response.body['snapshot'], undefined)
  })

  test('序列化：极点/边采样/偏差带出，mesh 是 base64 typed array', () => {
    const json = matchSurfaceSnapshotJson(
      fakeMatchSurface({
        source: net,
        target: net,
        sourceSide: 'v0',
        targetSide: 'v1',
        continuity: 'G1',
      }),
    )
    assert.equal(json['sourceSide'], 'v0')
    assert.equal(json['targetSide'], 'v1')
    assert.equal(json['continuity'], 'G1')
    assert.equal(json['orientation'], 'forward')
    assert.equal(json['changed'], true)
    const deviation = json['deviation'] as Record<string, number>
    assert.equal(deviation['samples'], 33)
    const matchedEdge = json['matchedEdge'] as { points: number[][] }
    assert.deepEqual(matchedEdge.points[0], [0, 0, 0])
    assert.equal(typeof (json['mesh'] as { positionsBase64: string }).positionsBase64, 'string')
  })

  test('可用性视图：surfaceMatch 实际绑定来自握手 matchSurface', async () => {
    const enabled = await makeService({ env: { BIO_OCCT_NATIVE_BIN: BIN } }).service.status()
    assert.equal(enabled.available, true)
    assert.equal(enabled.surfaceMatch, true)

    const disabled = await makeService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      probe: fakeProbe({
        capabilities: {
          ...SIDECAR_CAPS,
          matchSurface: false,
        } as never,
      }),
    }).service.status()
    assert.equal(disabled.surfaceMatch, false)
  })

  test('sharedKernel 复用主原生内核时不重复 openKernel，且 close 不关闭共享内核', async () => {
    const state: FakeKernelState = { calls: [], closed: false }
    const shared = fakeKernel(state)
    let opens = 0
    const service = createNativeSurfaceService({
      env: { BIO_OCCT_NATIVE_BIN: BIN },
      exists: () => true,
      probe: fakeProbe(),
      sharedKernel: shared,
      openKernel: async () => {
        opens += 1
        return shared
      },
    })
    const created = await service.create({
      degreeU: 1,
      degreeV: 1,
      poles: [
        [[0, 0, 0], [1, 0, 0]],
        [[0, 1, 0], [1, 1, 0]],
      ],
      knotsU: [0, 1],
      knotsV: [0, 1],
      multsU: [2, 2],
      multsV: [2, 2],
    })
    assert.equal(created.status, 200)
    assert.equal(opens, 0)
    assert.deepEqual(state.calls, ['create:2x2', 'untrim:surf-1:medium'])
    const closed = await service.close()
    assert.equal(closed.status, 200)
    assert.deepEqual(closed.body, { ok: true, closed: false })
    assert.equal(state.closed, false)
  })
})
