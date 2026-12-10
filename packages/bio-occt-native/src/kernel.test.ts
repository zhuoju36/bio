/**
 * `NativeOcctKernel`（K3 最小 SolidKernel）契约测试。
 *
 * 全部用内存传输替身：这里锁的是**映射与失败语义**（能力表推导、控制网/
 * 未修剪面参数、未绑定方法的拒绝、sidecar 错误 → 契约错误），不依赖 OCCT。
 * 真机数值在 `kernel.integration.test.ts`，没有 binary 时明确 skipped。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { NATIVE_ONLY_FEATURES, isSolidKernelError, validateMesh } from '@building-in-one/bio-solid'
import type {
  CreateBodySpec,
  MassProperties,
  SolidKernelError,
  SolidQuery,
  TransformSpec,
  Vec3,
} from '@building-in-one/bio-solid'

import { NativeOcctSidecarError } from './errors.ts'
import { NativeOcctKernel } from './kernel.ts'
import type { NativeOcctKernelTransport } from './kernel.ts'
import type {
  NativeBodyInfo,
  NativeBodyTessellation,
  NativeBrepFilletResult,
  NativeBrepUntrimResult,
  NativeControlNet,
  NativeFaceResult,
  NativeMeshBrepResult,
  NativeMatchSurfaceResult,
  NativeNetworkSurfaceResult,
  NativeSidecarCapabilities,
  NativeSidecarHandshake,
  NativeSurfaceResult,
} from './protocol.ts'
import type {
  CreateBsplineSurfaceSpec,
  NativeBodyTessellationOptions,
  NativeMatchSurfaceNet,
  NativeMatchSurfaceSpec,
} from './client.ts'

const HANDSHAKE_CAPS: NativeSidecarCapabilities = {
  status: true,
  tessellateBox: true,
  tessellateSphere: true,
  filletBox: true,
  createBsplineSurface: true,
  readSurfaceControlNet: true,
  setSurfacePole: true,
  rebuildFace: true,
  meshToBrep: true,
  filletBrepEdges: true,
  untrimBrepFace: true,
  blendBrepEdges: false,
  blendBrepSurfaces: false,
  networkSurface: true,
  matchSurface: true,
  importBrepJson: true,
  brepImport: true,
  brepExport: true,
  stlExport: true,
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
}

/** 新 sidecar（K3 完整内核）的握手能力；body 方法测试按需覆盖。 */
const BODY_CAPS: NativeSidecarCapabilities = {
  ...HANDSHAKE_CAPS,
  bodyCreate: true,
  bodyBoolean: true,
  bodyTransform: true,
  bodyTessellate: true,
  bodyQuery: true,
  bodyDispose: true,
  solidKernel: true,
}

function handshake(
  capabilities: Partial<NativeSidecarCapabilities> = {},
): NativeSidecarHandshake {
  return {
    protocolVersion: 1,
    occtVersion: '7.9.1-test',
    pid: 4242,
    build: 'test-transport',
    capabilities: { ...HANDSHAKE_CAPS, ...capabilities },
    limits: {
      maxSessions: 4,
      maxShapesPerSession: 64,
      maxLineChars: 1024 * 1024,
      maxTriangles: 1000,
    },
  }
}

function net(surfaceId: string, z = 0): NativeControlNet {
  return {
    surfaceId,
    degreeU: 1,
    degreeV: 1,
    poles: [
      [
        [0, 0, z],
        [0, 1, z],
      ],
      [
        [1, 0, z],
        [1, 1, z],
      ],
    ],
    weights: null,
    rational: false,
    knotsU: [0, 1],
    knotsV: [0, 1],
    multiplicitiesU: [2, 2],
    multiplicitiesV: [2, 2],
    periodic: false,
  }
}

function face(faceId: string): NativeFaceResult {
  return {
    shapeId: `shape-${faceId}`,
    faceId,
    faceCount: 1,
    triangleCount: 2,
    mesh: {
      positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([0, 1, 2, 0, 1, 3]),
      faceOfTriangle: Uint32Array.from([0, 0]),
      edges: [],
    },
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    area: 1.5,
  }
}

interface FakeState {
  disposed: boolean
  closed: boolean
  surfaces: Map<string, NativeControlNet>
  lastRebuild:
    | { surfaceId: string; tolerance: number | undefined; deflection: number | undefined }
    | undefined
  surfaceSequence: number
  faceSequence: number
}

interface FakeOptions {
  state?: FakeState
  startError?: Error
  statusError?: Error
  shapeNotFound?: boolean
  createSurface?: (surfaceId: string) => NativeSurfaceResult
}

function makeTransport(options: FakeOptions = {}): {
  transport: NativeOcctKernelTransport
  state: FakeState
} {
  const state: FakeState = options.state ?? {
    disposed: false,
    closed: false,
    surfaces: new Map<string, NativeControlNet>(),
    lastRebuild: undefined,
    surfaceSequence: 0,
    faceSequence: 0,
  }
  const transport: NativeOcctKernelTransport = {
    async start() {
      if (options.startError !== undefined) throw options.startError
      return handshake()
    },
    async createSession() {
      return 'session-1'
    },
    async disposeSession() {
      state.disposed = true
      return true
    },
    async status() {
      if (options.statusError !== undefined) throw options.statusError
      return { occtVersion: '7.9.1-test', uptimeMs: 12, sessions: 1, shapes: 3 }
    },
    async createBsplineSurface(_sessionId: string, spec: CreateBsplineSurfaceSpec) {
      state.surfaceSequence += 1
      const surfaceId = `surface-${state.surfaceSequence}`
      if (options.createSurface !== undefined) return options.createSurface(surfaceId)
      const created = net(surfaceId)
      state.surfaces.set(surfaceId, created)
      // 调用方传进来的 poles 必须原样到达传输层（控制网写入不是空调用）。
      assert.equal(spec.poles.length, 2)
      return { surfaceId, controlNet: created }
    },
    async readSurfaceControlNet(_sessionId: string, surfaceId: string) {
      if (options.shapeNotFound === true || !state.surfaces.has(surfaceId)) {
        throw new NativeOcctSidecarError(
          'sidecar-shape-not-found',
          `曲面 ${surfaceId} 不存在。`,
        )
      }
      return state.surfaces.get(surfaceId) ?? net(surfaceId)
    },
    async setSurfacePole(
      _sessionId: string,
      surfaceId: string,
      u: number,
      v: number,
      point: Vec3,
    ) {
      if (options.shapeNotFound === true || !state.surfaces.has(surfaceId)) {
        throw new NativeOcctSidecarError(
          'sidecar-shape-not-found',
          `曲面 ${surfaceId} 不存在。`,
        )
      }
      const current = state.surfaces.get(surfaceId) ?? net(surfaceId)
      const poles = current.poles.map((row) => row.map((p) => p))
      const row = poles[u]
      if (row !== undefined) row[v] = point
      const updated: NativeControlNet = { ...current, poles }
      state.surfaces.set(surfaceId, updated)
      return updated
    },
    async rebuildFace(
      _sessionId: string,
      surfaceId: string,
      tolerance?: number,
      deflection?: number,
    ) {
      if (options.shapeNotFound === true || !state.surfaces.has(surfaceId)) {
        throw new NativeOcctSidecarError(
          'sidecar-shape-not-found',
          `曲面 ${surfaceId} 不存在。`,
        )
      }
      state.lastRebuild = { surfaceId, tolerance, deflection }
      state.faceSequence += 1
      return face(`face-${state.faceSequence}`)
    },
    async close() {
      state.closed = true
    },
  }
  return { transport, state }
}

async function openKernel(options: FakeOptions = {}): Promise<NativeOcctKernel> {
  const { transport } = makeTransport(options)
  return NativeOcctKernel.open(transport)
}

/** 打开一个 `solidKernel=true` 的替身内核；overrides 覆盖 body 方法。 */
async function openBodyKernel(
  overrides: Partial<NativeOcctKernelTransport> = {},
  caps: Partial<NativeSidecarCapabilities> = {},
): Promise<NativeOcctKernel> {
  const { transport } = makeTransport({})
  return NativeOcctKernel.open({
    ...transport,
    async start() {
      return handshake({ ...BODY_CAPS, ...caps })
    },
    ...overrides,
  })
}

const BOX_MASS: MassProperties = {
  volume: 1,
  area: 6,
  centroid: [0.5, 0.5, 0.5],
  bounds: { min: [0, 0, 0], max: [1, 1, 1] },
}

function bodyInfo(bodyId: string): NativeBodyInfo {
  return { bodyId, faceCount: 6, mass: BOX_MASS }
}

function bodyTessellation(bodyId: string): NativeBodyTessellation {
  return {
    bodyId,
    faceCount: 1,
    triangleCount: 2,
    mesh: {
      positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([0, 1, 2, 0, 1, 3]),
      faceOfTriangle: Uint32Array.from([0, 0]),
      edges: [
        {
          points: Float32Array.from([0, 0, 0, 1, 0, 0]),
          faceIds: Uint32Array.from([0, 0]),
        },
      ],
    },
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    area: 1.5,
  }
}

function expectKernelError(code: SolidKernelError['code']) {
  return (error: unknown): boolean => {
    assert.ok(isSolidKernelError(error), `应为契约错误，收到 ${String(error)}`)
    assert.equal(error.code, code)
    return true
  }
}

describe('NativeOcctKernel 能力表', () => {
  test('从握手逐项推导：控制网/未修剪面打开，基础三项与其余 native-only 保持 false', async () => {
    const kernel = await openKernel()
    try {
      const caps = kernel.capabilities
      assert.equal(caps.backend, 'native')
      assert.equal(caps.occtVersion, 'occt@7.9.1-test')
      assert.equal(caps.surfaceControlNet, true)
      assert.equal(caps.untrim, true)
      // P269：边圆角能力由握手 filletBrepEdges 推导（true when handshake）。
      assert.equal(caps.brepFillet, true)
      // P307：面级反修剪由握手 untrimBrepFace 推导。
      assert.equal(caps.brepUntrim, true)
      assert.equal(caps.curve, false)
      assert.equal(caps.surface, false)
      assert.equal(caps.brep, false)
      assert.equal(caps.trimHistory, false)
      assert.equal(caps.surfaceBlend, false)
      // P257 起 nativeOnly 清单还含 surfaceFillet/Match/Network；直接对照契约常量，
      // 避免每次新增 native-only 能力都手工改这份数组（旧写法在 main 上已经过期）。
      assert.deepEqual(caps.nativeOnly, [...NATIVE_ONLY_FEATURES])
      assert.equal(caps.surfaceFillet, false)
      // P306：surfaceMatch 由握手 matchSurface 推导（当前 HANDSHAKE_CAPS=true）。
      assert.equal(caps.surfaceMatch, true)
      // P274：surfaceNetwork 由握手 networkSurface 推导（当前 HANDSHAKE_CAPS=true）。
      assert.equal(caps.surfaceNetwork, true)
      assert.equal(kernel.version, 'occt@7.9.1-test')
    } finally {
      await kernel.close()
    }
  })

  test('sidecar 能力缺失时能力表同步为 false（不照抄 K3 的假设）', async () => {
    const { transport } = makeTransport({})
    // 覆写 start 返回一个没有 rebuildFace 的握手。
    const degraded: NativeOcctKernelTransport = {
      ...transport,
      async start() {
        return handshake({ rebuildFace: false, setSurfacePole: false })
      },
    }
    const kernel = await NativeOcctKernel.open(degraded)
    try {
      assert.equal(kernel.capabilities.surfaceControlNet, false)
      assert.equal(kernel.capabilities.untrim, false)
      assert.equal(kernel.capabilities.brepFillet, true, '未覆写的能力项仍按握手 true')
    } finally {
      await kernel.close()
    }
  })

  test('握手未声明 filletBrepEdges：brepFillet=false（wasm/false 口径，不猜）', async () => {
    const { transport } = makeTransport({})
    const degraded: NativeOcctKernelTransport = {
      ...transport,
      async start() {
        return handshake({ filletBrepEdges: false })
      },
    }
    const kernel = await NativeOcctKernel.open(degraded)
    try {
      assert.equal(kernel.capabilities.brepFillet, false)
    } finally {
      await kernel.close()
    }
  })

  test('握手未声明 untrimBrepFace：brepUntrim=false（不猜）', async () => {
    const { transport } = makeTransport({})
    const degraded: NativeOcctKernelTransport = {
      ...transport,
      async start() {
        return handshake({ untrimBrepFace: false })
      },
    }
    const kernel = await NativeOcctKernel.open(degraded)
    try {
      assert.equal(kernel.capabilities.brepUntrim, false)
    } finally {
      await kernel.close()
    }
  })
})

describe('NativeOcctKernel status', () => {
  test('映射 sidecar 状态；body 恒 0；曲面/面计数随操作增长', async () => {
    const kernel = await openKernel()
    try {
      const initial = await kernel.status()
      assert.equal(initial.version, 'occt@7.9.1-test')
      assert.equal(initial.wasmBytes, 0)
      assert.equal(initial.bodies, 0)
      assert.deepEqual(initial.bodyIds, [])
      assert.equal(initial.memory.heapBytes, 0)
      // 传输替身没有 pid：RSS 就报 0，而不是编一个数。
      assert.equal(initial.memory.rssBytes, 0)
      assert.equal(initial.uptimeMs, 12)
      assert.equal(initial.sessions, 1)
      assert.equal(initial.shapes, 3)
      assert.equal(initial.surfaces, 0)
      assert.equal(initial.faces, 0)

      const created = await kernel.createGeoBsplineSurface({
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
      const untrimmed = await kernel.untrimGeoSurface(created.surfaceId)
      assert.equal(untrimmed.faceCount, 1)

      const after = await kernel.status()
      assert.equal(after.surfaces, 1)
      assert.equal(after.faces, 1)
    } finally {
      await kernel.close()
    }
  })

  test('sidecar 崩溃错误 → solid-kernel-crashed（不是裸异常）', async () => {
    const kernel = await openKernel({
      statusError: new NativeOcctSidecarError('sidecar-crashed', 'sidecar 进程已退出'),
    })
    try {
      await assert.rejects(kernel.status(), expectKernelError('solid-kernel-crashed'))
    } finally {
      await kernel.close()
    }
  })
})

describe('NativeOcctKernel 控制网', () => {
  test('create → read → setPole：同一 surfaceId、极点精确更新', async () => {
    const kernel = await openKernel()
    try {
      const created = await kernel.createGeoBsplineSurface({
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
      assert.equal(created.surfaceId, 'surface-1')
      assert.equal(created.degreeU, 1)

      const read = await kernel.readGeoSurfaceControlNet(created.surfaceId)
      assert.deepEqual(read.poles, created.poles)

      const changed = await kernel.setGeoSurfacePole(created.surfaceId, {
        u: 1,
        v: 1,
        point: [1, 1, 2.5],
      })
      assert.deepEqual(changed.poles[1]?.[1], [1, 1, 2.5])
      assert.equal(changed.surfaceId, created.surfaceId)
    } finally {
      await kernel.close()
    }
  })

  test('曲面不存在 → solid-body-not-found（sidecar-shape-not-found 映射）', async () => {
    const kernel = await openKernel({ shapeNotFound: true })
    try {
      await assert.rejects(
        kernel.readGeoSurfaceControlNet('surface-404'),
        expectKernelError('solid-body-not-found'),
      )
    } finally {
      await kernel.close()
    }
  })
})

describe('NativeOcctKernel 未修剪面', () => {
  test('重建面返回网格/面积/包围盒；tessellation.lod 映射成 deflection', async () => {
    const { transport, state } = makeTransport({})
    const kernel = await NativeOcctKernel.open(transport)
    try {
      const created = await kernel.createGeoBsplineSurface({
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
      const untrimmed = await kernel.untrimGeoSurface(created.surfaceId, {
        tolerance: 1e-6,
        tessellation: { lod: 'coarse' },
      })
      assert.equal(untrimmed.surfaceId, created.surfaceId)
      assert.equal(untrimmed.faceId, 'face-1')
      assert.equal(untrimmed.triangleCount, 2)
      assert.deepEqual(untrimmed.bounds, { min: [0, 0, 0], max: [1, 1, 1] })
      assert.deepEqual(validateMesh(untrimmed.mesh, untrimmed.faceCount), [])
      assert.equal(state.lastRebuild?.tolerance, 1e-6)
      // coarse 预设 chord = 0.02 m；sidecar 只有 deflection，没有 angle。
      assert.equal(state.lastRebuild?.deflection, 0.02)
    } finally {
      await kernel.close()
    }
  })

  test('非法 tolerance 在发请求前拒绝为 solid-invalid-parameter', async () => {
    const { transport, state } = makeTransport({})
    const kernel = await NativeOcctKernel.open(transport)
    try {
      const created = await kernel.createGeoBsplineSurface({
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
      await assert.rejects(
        kernel.untrimGeoSurface(created.surfaceId, { tolerance: Number.NaN }),
        expectKernelError('solid-invalid-parameter'),
      )
      assert.equal(state.lastRebuild, undefined)
    } finally {
      await kernel.close()
    }
  })

  test('sidecar 超时 → solid-timeout', async () => {
    const { transport } = makeTransport({})
    const timingOut: NativeOcctKernelTransport = {
      ...transport,
      async rebuildFace() {
        throw new NativeOcctSidecarError('sidecar-timeout', 'sidecar 调用超时 30 s')
      },
    }
    const kernel = await NativeOcctKernel.open(timingOut)
    try {
      const created = await kernel.createGeoBsplineSurface({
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
      await assert.rejects(
        kernel.untrimGeoSurface(created.surfaceId),
        expectKernelError('solid-timeout'),
      )
    } finally {
      await kernel.close()
    }
  })
})


describe('NativeOcctKernel body（K3）', () => {
  test('create 委托 bodyCreate，返回 mass/faceCount 并把 body 记入 status', async () => {
    let seen: CreateBodySpec | undefined
    const kernel = await openBodyKernel({
      async createBody(_sessionId, spec) {
        seen = spec
        return bodyInfo('body-7')
      },
    })
    try {
      const result = await kernel.create({ kind: 'box', size: [1, 1, 1] })
      assert.equal(result.bodyId, 'body-7')
      assert.equal(result.faceCount, 6)
      assert.equal(result.mass.volume, 1)
      assert.deepEqual(seen, { kind: 'box', size: [1, 1, 1] })

      const status = await kernel.status()
      assert.equal(status.bodies, 1)
      assert.deepEqual(status.bodyIds, ['body-7'])
    } finally {
      await kernel.close()
    }
  })

  test('boolean/transform 委托并登记新 body；transform 保持 bodyId', async () => {
    let booleanArgs: { op: string; a: string; b: string } | undefined
    let transformArg: TransformSpec | undefined
    const kernel = await openBodyKernel({
      async booleanBody(_sessionId, op, a, b) {
        booleanArgs = { op, a, b }
        return bodyInfo('body-8')
      },
      async transformBody(_sessionId, spec) {
        transformArg = spec
        return bodyInfo(spec.bodyId)
      },
    })
    try {
      const result = await kernel.boolean('union', 'body-1', 'body-2')
      assert.equal(result.bodyId, 'body-8')
      assert.deepEqual(booleanArgs, { op: 'union', a: 'body-1', b: 'body-2' })

      const moved = await kernel.transform({ bodyId: 'body-8', scale: 2 })
      assert.equal(moved.bodyId, 'body-8')
      assert.equal(transformArg?.scale, 2)
      assert.equal((await kernel.status()).bodies, 1)
    } finally {
      await kernel.close()
    }
  })

  test('tessellate：lod 映射成 chord/angle，返回网格/面数', async () => {
    let seen: NativeBodyTessellationOptions | undefined
    const kernel = await openBodyKernel({
      async tessellateBody(_sessionId, bodyId, options) {
        seen = options
        return bodyTessellation(bodyId)
      },
    })
    try {
      const result = await kernel.tessellate('body-1', { lod: 'coarse' })
      assert.equal(result.faceCount, 1)
      assert.equal(result.triangleCount, 2)
      assert.equal(result.mesh.edges.length, 1)
      assert.deepEqual(validateMesh(result.mesh, result.faceCount), [])
      // coarse 预设 chord = 0.02 m；angle 也按契约预设传下去。
      assert.equal(seen?.chord, 0.02)
      assert.ok((seen?.angle ?? 0) > 0)
    } finally {
      await kernel.close()
    }
  })

  test('query：mass/bbox/valid/ray 原样委托（方向归一化在客户端传输层）', async () => {
    const queries: SolidQuery[] = []
    const kernel = await openBodyKernel({
      async queryBody(_sessionId, _bodyId, query) {
        queries.push(query)
        if (query.kind === 'bbox') {
          return { kind: 'bbox', bounds: { min: [0, 0, 0], max: [1, 1, 1] } }
        }
        if (query.kind === 'valid') return { kind: 'valid', valid: true }
        if (query.kind === 'mass') return { kind: 'mass', mass: BOX_MASS }
        return { kind: 'ray', hit: null }
      },
    })
    try {
      await kernel.query('body-1', { kind: 'bbox' })
      await kernel.query('body-1', { kind: 'valid' })
      await kernel.query('body-1', { kind: 'mass', withInertia: true })
      const ray = await kernel.query('body-1', {
        kind: 'ray',
        ray: { origin: [0, 0, 0], direction: [2, 0, 0] },
      })
      assert.deepEqual(ray, { kind: 'ray', hit: null })
      const rayQuery = queries.find((query) => query.kind === 'ray')
      assert.equal(rayQuery?.kind === 'ray' ? rayQuery.ray.direction[0] : 0, 2)
    } finally {
      await kernel.close()
    }
  })

  test('import/export：brep/stl 委托；STEP/IGES 明确 solid-unsupported-format', async () => {
    let imported: Uint8Array | undefined
    const exportedFormats: string[] = []
    const kernel = await openBodyKernel({
      async importBody(_sessionId, _format, bytes) {
        imported = bytes
        return bodyInfo('body-9')
      },
      async exportBody(_sessionId, bodyId, format) {
        exportedFormats.push(format)
        return {
          bytes: Uint8Array.from([1, 2, 3]),
          byteLength: 3,
          filename: `${bodyId}.${format}`,
        }
      },
    })
    try {
      const result = await kernel.import('brep', Uint8Array.from([1, 2, 3]))
      assert.equal(result.bodyId, 'body-9')
      assert.deepEqual(imported, Uint8Array.from([1, 2, 3]))

      const exported = await kernel.export('body-9', 'stl')
      assert.deepEqual(exported.bytes, Uint8Array.from([1, 2, 3]))
      assert.equal(exported.filename, 'body-9.stl')
      assert.deepEqual(exportedFormats, ['stl'])

      for (const format of ['step', 'iges'] as const) {
        await assert.rejects(
          kernel.import(format, Uint8Array.from([1])),
          expectKernelError('solid-unsupported-format'),
        )
        await assert.rejects(
          kernel.export('body-9', format),
          expectKernelError('solid-unsupported-format'),
        )
      }
    } finally {
      await kernel.close()
    }
  })

  test('dispose 幂等：true 后 false，status 计数同步下降', async () => {
    const disposed = new Set<string>()
    const kernel = await openBodyKernel({
      async createBody() {
        return bodyInfo('body-1')
      },
      async disposeBody(_sessionId, bodyId) {
        if (disposed.has(bodyId)) return false
        disposed.add(bodyId)
        return bodyId === 'body-1'
      },
    })
    try {
      await kernel.create({ kind: 'box', size: [1, 1, 1] })
      assert.equal((await kernel.status()).bodies, 1)
      assert.equal(await kernel.dispose('body-1'), true)
      assert.equal((await kernel.status()).bodies, 0)
      assert.equal(await kernel.dispose('body-1'), false)
    } finally {
      await kernel.close()
    }
  })

  test('solidKernel=true 但缺单项能力：仍明确拒绝（能力表按实际绑定）', async () => {
    const kernel = await openBodyKernel({}, { bodyCreate: false })
    try {
      await assert.rejects(
        kernel.create({ kind: 'box', size: [1, 1, 1] }),
        expectKernelError('solid-kernel-unavailable'),
      )
    } finally {
      await kernel.close()
    }
  })
})

describe('NativeOcctKernel 未绑定方法', () => {
  test('body/布尔/变换/网格/查询/IO/dispose 全部明确拒绝（不假成功）', async () => {
    const kernel = await openKernel()
    try {
      const unsupported: ReadonlyArray<[string, () => Promise<unknown>]> = [
        ['create', () => kernel.create({ kind: 'box', size: [1, 1, 1] })],
        ['boolean', () => kernel.boolean('union', 'body-1', 'body-2')],
        ['transform', () => kernel.transform({ bodyId: 'body-1', scale: 2 })],
        ['tessellate', () => kernel.tessellate('body-1')],
        ['query', () => kernel.query('body-1', { kind: 'bbox' })],
        // 用 brep：step/iges 的 unsupported-format 是格式级结论，旧 binary
        // 也应先报它；body 路径本身未绑定时才是 solid-kernel-unavailable。
        ['import', () => kernel.import('brep', Uint8Array.from([1, 2, 3]))],
        ['export', () => kernel.export('body-1', 'brep')],
        ['dispose', () => kernel.dispose('body-1')],
      ]
      for (const [method, call] of unsupported) {
        await assert.rejects(call(), (error: unknown) => {
          assert.ok(isSolidKernelError(error), `${method} 必须是契约错误`)
          assert.equal(error.code, 'solid-kernel-unavailable')
          assert.equal(error.field, method)
          assert.ok(error.message.includes('wasm 后端'), error.message)
          return true
        })
      }
    } finally {
      await kernel.close()
    }
  })
})

describe('NativeOcctKernel 生命周期', () => {
  test('open 启动失败 → geometry-native-unavailable，并尝试关闭传输', async () => {
    const state: FakeState = {
      disposed: false,
      closed: false,
      surfaces: new Map(),
      lastRebuild: undefined,
      surfaceSequence: 0,
      faceSequence: 0,
    }
    const { transport } = makeTransport({
      state,
      startError: new NativeOcctSidecarError('sidecar-start-failed', 'sidecar 退出码 127'),
    })
    await assert.rejects(NativeOcctKernel.open(transport), expectKernelError('geometry-native-unavailable'))
    assert.equal(state.closed, true)
  })

  test('close 幂等：dispose session 一次，之后所有操作 unavailable', async () => {
    const { transport, state } = makeTransport({})
    const kernel = await NativeOcctKernel.open(transport)
    await kernel.close()
    await kernel.close()
    assert.equal(state.disposed, true)
    assert.equal(state.closed, true)
    await assert.rejects(
      kernel.readGeoSurfaceControlNet('surface-1'),
      expectKernelError('solid-kernel-unavailable'),
    )
    await assert.rejects(kernel.status(), expectKernelError('solid-kernel-unavailable'))
  })
})


describe('NativeOcctKernel MeshToNURBS（P262）', () => {
  const meshBrep: NativeMeshBrepResult = {
    shapeId: 'shape-1',
    codec: 'occt-brep@1',
    bytes: Uint8Array.from([1, 2, 3]),
    byteLength: 3,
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
      edges: [{ points: new Float32Array([0, 0, 0, 1, 0, 0]), faceIndices: Uint32Array.from([0, 1]) }],
    },
  }

  test('有传输方法且握手声明 meshToBrep：委托并把 spec 原样送达', async () => {
    const { transport } = makeTransport()
    let calls = 0
    const extended: NativeOcctKernelTransport = {
      ...transport,
      async meshToBrep(_sessionId, spec) {
        calls += 1
        assert.deepEqual(spec.indices, [0, 1, 2])
        assert.equal(spec.mergeCoplanar, false)
        return meshBrep
      },
    }
    const kernel = await NativeOcctKernel.open(extended)
    try {
      const result = await kernel.meshToBrep({
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        indices: [0, 1, 2],
        mergeCoplanar: false,
      })
      assert.equal(result.faceCount, 2)
      assert.equal(calls, 1)
    } finally {
      await kernel.close()
    }
  })

  test('握手未声明能力：solid-kernel-unavailable（不返回空快照）', async () => {
    const { transport } = makeTransport()
    const degraded: NativeOcctKernelTransport = {
      ...transport,
      async start() {
        return handshake({ meshToBrep: false })
      },
      async meshToBrep() {
        throw new Error('能力缺失时不应调用传输层')
      },
    }
    const kernel = await NativeOcctKernel.open(degraded)
    try {
      await assert.rejects(
        kernel.meshToBrep({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }),
        expectKernelError('solid-kernel-unavailable'),
      )
    } finally {
      await kernel.close()
    }
  })
})

describe('NativeOcctKernel 边圆角（P269）', () => {
  const result: NativeBrepFilletResult = {
    shapeId: 'shape-1',
    codec: 'occt-brep@1',
    bytes: Uint8Array.from([1, 2, 3]),
    byteLength: 3,
    faceCount: 8,
    edgeCount: 2,
    vertexCount: 8,
    solid: true,
    valid: true,
    area: 5.8,
    volume: 0.9,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    mesh: {
      positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([0, 1, 2, 0, 1, 3]),
      faceOfTriangle: Uint32Array.from([0, 0]),
      edges: [],
    },
    topology: {
      solid: true,
      faceAreas: [0.5, 0.5],
      faceTriangleCounts: [1, 1],
      edges: [
        { points: new Float32Array([0, 0, 0, 1, 0, 0]), faceIndices: Uint32Array.from([0, 1]) },
        { points: new Float32Array([1, 0, 0, 1, 1, 0]), faceIndices: Uint32Array.from([0, 1]) },
      ],
    },
    selectedEdgeCount: 2,
    radius: 0.1,
  }

  test('握手声明 filletBrepEdges：委托传输层并原样返回快照', async () => {
    const { transport } = makeTransport()
    let calls = 0
    const extended: NativeOcctKernelTransport = {
      ...transport,
      async filletBrepEdges(_sessionId, spec) {
        calls += 1
        assert.deepEqual(spec.edgeIndices, [0, 1])
        assert.equal(spec.radius, 0.1)
        return result
      },
    }
    const kernel = await NativeOcctKernel.open(extended)
    try {
      assert.equal(kernel.capabilities.brepFillet, true)
      const filled = await kernel.filletBrepEdges({ bytes: Uint8Array.from([1]), radius: 0.1, edgeIndices: [0, 1] })
      assert.equal(filled.faceCount, 8)
      assert.equal(calls, 1)
    } finally {
      await kernel.close()
    }
  })

  test('握手未声明 filletBrepEdges / 传输层缺失：solid-kernel-unavailable 且不调用', async () => {
    const { transport } = makeTransport()
    for (const degraded of [
      {
        ...transport,
        async start() {
          return handshake({ filletBrepEdges: false })
        },
      },
      { ...transport, filletBrepEdges: undefined },
    ] as NativeOcctKernelTransport[]) {
      const kernel = await NativeOcctKernel.open(degraded)
      try {
        await assert.rejects(
          kernel.filletBrepEdges({ bytes: Uint8Array.from([1]), radius: 0.1, selectAll: true }),
          expectKernelError('solid-kernel-unavailable'),
        )
      } finally {
        await kernel.close()
      }
    }
  })
})

describe('NativeOcctKernel 面级反修剪（P307 brepUntrim）', () => {
  const untrimResult: NativeBrepUntrimResult = {
    shapeId: 'shape-untrim-1',
    codec: 'occt-brep@1',
    bytes: Uint8Array.from([1, 2, 3]),
    byteLength: 3,
    faceCount: 2,
    edgeCount: 2,
    vertexCount: 4,
    solid: false,
    valid: true,
    area: 2,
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
      faceAreas: [1, 1],
      faceTriangleCounts: [1, 1],
      edges: [
        { points: new Float32Array([0, 0, 0, 1, 0, 0]), faceIndices: Uint32Array.from([0, 1]) },
        { points: new Float32Array([1, 0, 0, 1, 1, 0]), faceIndices: Uint32Array.from([0, 1]) },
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

  test('握手声明 untrimBrepFace：委托传输层并原样返回快照', async () => {
    const { transport } = makeTransport()
    let calls = 0
    const extended: NativeOcctKernelTransport = {
      ...transport,
      async untrimBrepFace(_sessionId, spec) {
        calls += 1
        assert.equal(spec.faceId, 0)
        assert.deepEqual(spec.bytes, Uint8Array.from([1]))
        return untrimResult
      },
    }
    const kernel = await NativeOcctKernel.open(extended)
    try {
      assert.equal(kernel.capabilities.brepUntrim, true)
      const result = await kernel.untrimBrepFace({ bytes: Uint8Array.from([1]), faceId: 0 })
      assert.equal(result.faceCount, 2)
      assert.equal(result.newFaceArea, 1)
      assert.equal(calls, 1)
    } finally {
      await kernel.close()
    }
  })

  test('握手未声明 untrimBrepFace / 传输层缺失：solid-kernel-unavailable 且不调用', async () => {
    const { transport } = makeTransport()
    for (const degraded of [
      {
        ...transport,
        async start() {
          return handshake({ untrimBrepFace: false })
        },
      },
      { ...transport, untrimBrepFace: undefined },
    ] as NativeOcctKernelTransport[]) {
      const kernel = await NativeOcctKernel.open(degraded)
      try {
        await assert.rejects(
          kernel.untrimBrepFace({ bytes: Uint8Array.from([1]), faceId: 0 }),
          expectKernelError('solid-kernel-unavailable'),
        )
      } finally {
        await kernel.close()
      }
    }
  })
})

describe('NativeOcctKernel 曲线网建面（P274 surfaceNetwork）', () => {
  const networkResult: NativeNetworkSurfaceResult = {
    shapeId: 'shape-network-1',
    codec: 'occt-brep@1',
    bytes: Uint8Array.from([1, 2, 3]),
    byteLength: 3,
    faceCount: 1,
    edgeCount: 4,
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
  }

  test('握手声明 networkSurface：surfaceNetwork=true 且委托传输层', async () => {
    const { transport } = makeTransport()
    let calls = 0
    const extended: NativeOcctKernelTransport = {
      ...transport,
      async networkSurface(_sessionId, spec) {
        calls += 1
        assert.equal(spec.curves.length, 4)
        assert.equal(spec.uCount, 2)
        return networkResult
      },
    }
    const kernel = await NativeOcctKernel.open(extended)
    try {
      assert.equal(kernel.capabilities.surfaceNetwork, true)
      const result = await kernel.buildNetworkSurface({
        curves: [
          [[0, 0, 0], [1, 0, 0]],
          [[0, 1, 0], [1, 1, 0]],
          [[0, 0, 0], [0, 1, 0]],
          [[1, 0, 0], [1, 1, 0]],
        ],
        uCount: 2,
      })
      assert.equal(result.mode, 'network-2x2')
      assert.equal(result.faceCount, 1)
      assert.equal(calls, 1)
    } finally {
      await kernel.close()
    }
  })

  test('握手未声明 networkSurface：surfaceNetwork=false 且明确拒绝', async () => {
    const { transport } = makeTransport()
    const degraded: NativeOcctKernelTransport = {
      ...transport,
      async start() {
        return handshake({ networkSurface: false })
      },
    }
    const kernel = await NativeOcctKernel.open(degraded)
    try {
      assert.equal(kernel.capabilities.surfaceNetwork, false)
      await assert.rejects(
        kernel.buildNetworkSurface({ curves: [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]]] }),
        expectKernelError('solid-kernel-unavailable'),
      )
    } finally {
      await kernel.close()
    }
  })

  test('传输层缺失 networkSurface：能力仍按握手，但调用明确拒绝', async () => {
    const { transport } = makeTransport()
    const { networkSurface: _omitted, ...withoutNetwork } = transport
    const degraded: NativeOcctKernelTransport = withoutNetwork
    const kernel = await NativeOcctKernel.open(degraded)
    try {
      assert.equal(kernel.capabilities.surfaceNetwork, true)
      await assert.rejects(
        kernel.buildNetworkSurface({ curves: [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]]] }),
        expectKernelError('solid-kernel-unavailable'),
      )
    } finally {
      await kernel.close()
    }
  })
})

describe('NativeOcctKernel 曲面匹配（P306 surfaceMatch）', () => {
  const matchResult: NativeMatchSurfaceResult = {
    shapeId: 'shape-match-1',
    codec: 'occt-brep@1',
    bytes: Uint8Array.from([1, 2, 3]),
    byteLength: 3,
    faceCount: 1,
    edgeCount: 4,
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
      faceAreas: [1],
      faceTriangleCounts: [2],
      edges: [],
    },
    surfaceType: 'bspline',
    degreeU: 2,
    degreeV: 1,
    poles: [
      [[0, 0, 0], [0, 1, 0]],
      [[1, 0, 0], [1, 1, 0]],
      [[2, 0, 0], [2, 1, 0]],
    ],
    sourceSide: 'v0',
    targetSide: 'v1',
    continuity: 'G1',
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
  }
  const net: NativeMatchSurfaceNet = {
    poles: [
      [[0, 0, 0], [0, 1, 0]],
      [[1, 0, 0], [1, 1, 0]],
      [[2, 0, 0], [2, 1, 0]],
    ],
    degreeU: 2,
    degreeV: 1,
  }
  const spec: NativeMatchSurfaceSpec = {
    source: net,
    target: net,
    sourceSide: 'v0',
    targetSide: 'v1',
    continuity: 'G1',
    samples: 17,
  }

  test('握手声明 matchSurface：surfaceMatch=true 且委托传输层', async () => {
    const { transport } = makeTransport()
    let calls = 0
    const extended: NativeOcctKernelTransport = {
      ...transport,
      async matchSurface(_sessionId, spec) {
        calls += 1
        assert.equal(spec.continuity, 'G1')
        assert.equal(spec.sourceSide, 'v0')
        assert.equal(spec.targetSide, 'v1')
        return matchResult
      },
    }
    const kernel = await NativeOcctKernel.open(extended)
    try {
      assert.equal(kernel.capabilities.surfaceMatch, true)
      const result = await kernel.matchSurface(spec)
      assert.equal(result.orientation, 'forward')
      assert.equal(result.poles.length, 3)
      assert.equal(result.deviation.maxPosition, 1e-15)
      assert.equal(calls, 1)
    } finally {
      await kernel.close()
    }
  })

  test('握手未声明 matchSurface：surfaceMatch=false 且明确拒绝', async () => {
    const { transport } = makeTransport()
    const degraded: NativeOcctKernelTransport = {
      ...transport,
      async start() {
        return handshake({ matchSurface: false })
      },
    }
    const kernel = await NativeOcctKernel.open(degraded)
    try {
      assert.equal(kernel.capabilities.surfaceMatch, false)
      await assert.rejects(kernel.matchSurface(spec), expectKernelError('solid-kernel-unavailable'))
    } finally {
      await kernel.close()
    }
  })

  test('传输层缺失 matchSurface：能力仍按握手，但调用明确拒绝', async () => {
    const { transport } = makeTransport()
    const { matchSurface: _omitted, ...withoutMatch } = transport
    const kernel = await NativeOcctKernel.open(withoutMatch)
    try {
      assert.equal(kernel.capabilities.surfaceMatch, true)
      await assert.rejects(kernel.matchSurface(spec), expectKernelError('solid-kernel-unavailable'))
    } finally {
      await kernel.close()
    }
  })
})
