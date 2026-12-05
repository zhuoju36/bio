/**
 * 线协议编解码/校验测试（K2）。
 *
 * 全部使用**畸形输入**而不是只测 happy path：sidecar 是另一个程序的边界，
 * 协议层必须把"不是 JSON / 字段缺失 / 越界下标 / 超长行"变成可操作的错误。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { isNativeOcctSidecarError } from './errors.ts'
import {
  NATIVE_SIDECAR_PROTOCOL_VERSION,
  encodeRequestLine,
  parseBodyInfoResult,
  parseBodyQueryResult,
  parseBodyTessellationResult,
  parseBrepBlendEdgeResult,
  parseBrepBlendSurfaceResult,
  parseBrepFilletResult,
  parseBrepImportResult,
  parseBrepUntrimResult,
  parseControlNet,
  parseExportResult,
  parseHandshakeResult,
  parseMatchSurfaceResult,
  parseMeshBrepResult,
  parseNetworkSurfaceResult,
  parseRequestLine,
  parseResponseLine,
  parseTessellationResult,
} from './protocol.ts'

const HANDSHAKE = {
  protocolVersion: NATIVE_SIDECAR_PROTOCOL_VERSION,
  occtVersion: '7.9.1',
  pid: 4242,
  build: 'gcc 11.4',
  capabilities: {
    status: true,
    tessellateBox: true,
    tessellateSphere: true,
    filletBox: true,
    createBsplineSurface: true,
    readSurfaceControlNet: true,
    setSurfacePole: true,
    rebuildFace: true,
    brepImport: false,
    solidKernel: false,
  },
  limits: { maxSessions: 8, maxShapesPerSession: 128, maxLineChars: 1 << 20, maxTriangles: 1000 },
} as const

const TESSELLATION = {
  shapeId: 'shape-1',
  faceCount: 1,
  triangleCount: 1,
  mesh: {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
    faceOfTriangle: [0],
  },
  bounds: { min: [0, 0, 0], max: [1, 1, 0] },
  area: 0.5,
} as const

function sidecarCode(error: unknown): string | undefined {
  return isNativeOcctSidecarError(error) ? error.code : undefined
}

describe('请求编解码', () => {
  test('encodeRequestLine → parseRequestLine 往返（含缺省 params）', () => {
    const line = encodeRequestLine(7, 'handshake')
    assert.ok(line.endsWith('\n'))
    assert.deepEqual(parseRequestLine(line), { id: 7, method: 'handshake', params: {} })
    assert.deepEqual(parseRequestLine(encodeRequestLine(8, 'status', { sessionId: 's' })), {
      id: 8,
      method: 'status',
      params: { sessionId: 's' },
    })
  })

  test('非 JSON / 空行 / 未知 method / 非法 id 都报 sidecar-protocol-invalid', () => {
    for (const line of [
      '',
      '   ',
      'not json',
      '{"id":1,"method":"nope"}',
      '{"id":0,"method":"handshake"}',
      '{"id":1.5,"method":"handshake"}',
      '{"id":1,"method":"handshake","params":[]}',
    ]) {
      assert.throws(
        () => parseRequestLine(line),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
        line,
      )
    }
  })

  test('超长行按协议错误处理（上限可注入）', () => {
    const line = encodeRequestLine(1, 'handshake')
    assert.throws(
      () => parseRequestLine(line, line.length - 1),
      (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
    )
  })
})

describe('响应编解码', () => {
  test('成功/失败响应都能解析；失败保留 code/message', () => {
    assert.deepEqual(parseResponseLine('{"id":1,"ok":true,"result":{"x":1}}'), {
      id: 1,
      ok: true,
      result: { x: 1 },
    })
    assert.deepEqual(
      parseResponseLine('{"id":2,"ok":false,"error":{"code":"sidecar-timeout","message":"超时"}}'),
      { id: 2, ok: false, error: { code: 'sidecar-timeout', message: '超时' } },
    )
  })

  test('空行 / 非法 JSON / ok 非布尔 / error 缺字段都报协议错误', () => {
    for (const line of [
      '',
      'oops',
      '{"id":1}',
      '{"id":1,"ok":"yes"}',
      '{"id":1,"ok":false}',
      '{"id":1,"ok":false,"error":{"code":"x"}}',
      '{"id":1,"ok":true,"result":{}} trailing',
    ]) {
      assert.throws(
        () => parseResponseLine(line),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
        line,
      )
    }
  })

  test('CRLF 行尾被容忍（Windows 风格输出）', () => {
    assert.deepEqual(parseResponseLine('{"id":1,"ok":true,"result":{}}\r\n'), {
      id: 1,
      ok: true,
      result: {},
    })
  })
})

describe('握手结果校验', () => {
  test('合法握手解析成结构化字段', () => {
    const handshake = parseHandshakeResult(HANDSHAKE)
    assert.equal(handshake.occtVersion, '7.9.1')
    assert.equal(handshake.capabilities.tessellateBox, true)
    assert.equal(handshake.capabilities.solidKernel, false)
    assert.equal(handshake.limits.maxTriangles, 1000)
  })

  test('协议版本不一致：明确报版本号，不按旧字段猜', () => {
    assert.throws(
      () => parseHandshakeResult({ ...HANDSHAKE, protocolVersion: 2 }),
      (error: unknown) => {
        assert.equal(sidecarCode(error), 'sidecar-protocol-invalid')
        assert.match(String((error as Error).message), /2.*1|1.*2/)
        return true
      },
    )
  })

  test('缺能力项 / 能力非布尔 / 上限缺失都拒绝', () => {
    const { capabilities, ...withoutCapabilities } = HANDSHAKE
    const { maxTriangles, ...limitsWithoutTriangles } = HANDSHAKE.limits
    void maxTriangles
    void capabilities
    for (const value of [
      withoutCapabilities,
      { ...HANDSHAKE, capabilities: { ...HANDSHAKE.capabilities, tessellateBox: 'yes' } },
      { ...HANDSHAKE, limits: limitsWithoutTriangles },
      { ...HANDSHAKE, occtVersion: '' },
      { ...HANDSHAKE, pid: -1 },
    ]) {
      assert.throws(
        () => parseHandshakeResult(value),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
      )
    }
  })
})

describe('网格结果校验', () => {
  test('合法网格转成 TypedArray；faces/indices/三角数一致', () => {
    const result = parseTessellationResult(TESSELLATION)
    assert.equal(result.shapeId, 'shape-1')
    assert.ok(result.mesh.positions instanceof Float32Array)
    assert.ok(result.mesh.indices instanceof Uint32Array)
    assert.equal(result.mesh.positions.length, 9)
    assert.equal(result.mesh.indices.length, 3)
    assert.deepEqual(result.mesh.edges, [])
    assert.equal(result.volume, undefined)
  })

  test('三角数不一致 / 下标越界 / faceId 越界 / NaN 都拒绝', () => {
    const cases = [
      { ...TESSELLATION, triangleCount: 2 },
      { ...TESSELLATION, mesh: { ...TESSELLATION.mesh, indices: [0, 1, 9] } },
      { ...TESSELLATION, mesh: { ...TESSELLATION.mesh, faceOfTriangle: [1] } },
      {
        ...TESSELLATION,
        mesh: {
          ...TESSELLATION.mesh,
          positions: [0, 0, 0, 1, 0, 0, Number.NaN],
          normals: [0, 0, 0, 0, 0, 0, 0, 0, 0],
        },
      },
      { ...TESSELLATION, mesh: { ...TESSELLATION.mesh, normals: [] } },
      { ...TESSELLATION, area: -1 },
    ]
    for (const value of cases) {
      assert.throws(
        () => parseTessellationResult(value),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
      )
    }
  })

  test('三角形数超过上限：可操作错误（不分配超大 TypedArray）', () => {
    assert.throws(
      () => parseTessellationResult(TESSELLATION, 0),
      (error: unknown) => {
        assert.equal(sidecarCode(error), 'sidecar-protocol-invalid')
        assert.match(String((error as Error).message), /上限/)
        return true
      },
    )
  })
})

describe('控制网校验', () => {
  const NET = {
    surfaceId: 'surface-1',
    degreeU: 1,
    degreeV: 1,
    poles: [
      [
        [0, 0, 0],
        [0, 1, 0],
      ],
      [
        [1, 0, 0],
        [1, 1, 1],
      ],
    ],
    weights: null,
    rational: false,
    knotsU: [0, 1],
    knotsV: [0, 1],
    multiplicitiesU: [2, 2],
    multiplicitiesV: [2, 2],
    periodic: false,
  } as const

  test('合法控制网按 0 基 poles[u][v] 解析', () => {
    const net = parseControlNet(NET)
    assert.equal(net.degreeU, 1)
    assert.deepEqual(net.poles[1]?.[1], [1, 1, 1])
    assert.equal(net.weights, null)
  })

  test('行列不一致 / 极点不足 / 权值形状错 / 节点不配对都拒绝', () => {
    const cases = [
      { ...NET, poles: [NET.poles[0]] },
      { ...NET, poles: [[[0, 0, 0]], [[1, 0, 0]]] },
      { ...NET, degreeU: 3 },
      { ...NET, weights: [[1]] },
      { ...NET, weights: [[1, 1], [1, 0]] },
      { ...NET, knotsU: [0], multiplicitiesU: [2, 2] },
      { ...NET, periodic: 'no' },
    ]
    for (const value of cases) {
      assert.throws(
        () => parseControlNet(value),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
      )
    }
  })
})


describe('MeshToNURBS 能力与结果（P262）', () => {
  const BREP_BASE64 = Buffer.from('CASCADE Topology V3\nfake\n', 'utf8').toString('base64')

  const MESH_BREP = {
    shapeId: 'shape-9',
    brepBase64: BREP_BASE64,
    byteLength: Buffer.from('CASCADE Topology V3\nfake\n', 'utf8').length,
    inputTriangleCount: 2,
    mergeCoplanar: true,
    faceCount: 2,
    edgeCount: 1,
    vertexCount: 4,
    solid: false,
    closed: false,
    freeEdgeCount: 1,
    nonManifoldEdgeCount: 0,
    valid: true,
    area: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    mesh: {
      positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2, 0, 2, 3],
      faceOfTriangle: [0, 0],
    },
    topology: {
      solid: false,
      faceAreas: [0.5, 0.5],
      edges: [{ points: [0, 0, 0, 1, 0, 0], faceIndices: [0, 1] }],
    },
  } as const

  test('能力项：缺失按 false（旧 binary 兼容），非布尔拒绝', () => {
    const withoutMesh = { ...HANDSHAKE, capabilities: { ...HANDSHAKE.capabilities } }
    const { meshToBrep, ...legacyCaps } = withoutMesh.capabilities as Record<string, unknown>
    void meshToBrep
    const legacy = parseHandshakeResult({ ...withoutMesh, capabilities: legacyCaps })
    assert.equal(legacy.capabilities.meshToBrep, false)
    const modern = parseHandshakeResult({
      ...HANDSHAKE,
      capabilities: { ...HANDSHAKE.capabilities, meshToBrep: true },
    })
    assert.equal(modern.capabilities.meshToBrep, true)
    assert.throws(
      () =>
        parseHandshakeResult({
          ...HANDSHAKE,
          capabilities: { ...HANDSHAKE.capabilities, meshToBrep: 'yes' },
        }),
      (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
    )
  })

  test('合法结果：字节/拓扑/网格转 TypedArray 且计数自洽', () => {
    const result = parseMeshBrepResult(MESH_BREP)
    assert.ok(result.bytes instanceof Uint8Array)
    assert.equal(result.bytes.length, MESH_BREP.byteLength)
    assert.equal(result.faceCount, 2)
    assert.equal(result.edgeCount, 1)
    assert.deepEqual(result.topology.faceAreas, [0.5, 0.5])
    assert.ok(result.topology.edges[0]?.points instanceof Float32Array)
    assert.deepEqual([...(result.topology.edges[0]?.faceIndices ?? [])], [0, 1])
    assert.equal(result.volume, undefined)
    assert.equal(result.mesh.indices.length, 6)
  })

  test('坏 base64 / 字节数不符 / 拓扑计数不符 / 越界面 / 开口给体积都拒绝', () => {
    const cases = [
      { ...MESH_BREP, brepBase64: 'not base64 !!!' },
      { ...MESH_BREP, brepBase64: 'ZmFrZQ==', byteLength: 999 },
      { ...MESH_BREP, faceCount: 3 },
      { ...MESH_BREP, edgeCount: 0 },
      {
        ...MESH_BREP,
        topology: {
          ...MESH_BREP.topology,
          edges: [{ points: [0, 0, 0, 1, 0, 0], faceIndices: [2] }],
        },
      },
      { ...MESH_BREP, volume: 1 },
      { ...MESH_BREP, closed: true },
      { ...MESH_BREP, topology: { ...MESH_BREP.topology, solid: true } },
    ]
    for (const value of cases) {
      assert.throws(
        () => parseMeshBrepResult(value),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
        JSON.stringify(value).slice(0, 80),
      )
    }
  })
})


describe('body 能力与结果（K3）', () => {
  const MASS = {
    volume: 6,
    area: 22,
    centroid: [0.5, 1, 1.5],
    bounds: { min: [0, 0, 0], max: [1, 2, 3] },
    inertia: [6.5, 0, 0, 0, 5, 0, 0, 0, 2.5],
  }
  const BODY_INFO = { bodyId: 'body-1', faceCount: 6, mass: MASS }
  const BODY_TESS = {
    bodyId: 'body-1',
    faceCount: 1,
    triangleCount: 1,
    area: 0.5,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    mesh: {
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2],
      faceOfTriangle: [0],
      edges: [{ points: [0, 0, 0, 1, 0, 0], faceIds: [0] }],
    },
  }

  test('旧 sidecar 缺 K3 能力项：按 false，不破坏握手', () => {
    const parsed = parseHandshakeResult(HANDSHAKE)
    assert.equal(parsed.capabilities.solidKernel, false)
    for (const key of [
      'bodyCreate',
      'bodyBoolean',
      'bodyTransform',
      'bodyTessellate',
      'bodyQuery',
      'bodyDispose',
      'brepExport',
      'stlExport',
      'stepImport',
      'igesImport',
      'stepExport',
      'igesExport',
    ] as const) {
      assert.equal(parsed.capabilities[key], false, key)
    }
  })

  test('body 建/布尔/变换结果：mass 含 9 项惯性；faceCount 必须 >= 1', () => {
    const parsed = parseBodyInfoResult(BODY_INFO, 'createBody')
    assert.equal(parsed.bodyId, 'body-1')
    assert.equal(parsed.mass.inertia?.length, 9)
    assert.throws(
      () => parseBodyInfoResult({ ...BODY_INFO, faceCount: 0 }, 'createBody'),
      (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
    )
    assert.throws(
      () =>
        parseBodyInfoResult(
          { ...BODY_INFO, mass: { ...MASS, inertia: [1, 0, 0] } },
          'createBody',
        ),
      (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
    )
  })

  test('body 网格：边折线/相邻面转 TypedArray；越界面拒绝', () => {
    const parsed = parseBodyTessellationResult(BODY_TESS)
    assert.equal(parsed.mesh.edges.length, 1)
    assert.deepEqual(Array.from(parsed.mesh.edges[0]?.faceIds ?? []), [0])
    assert.throws(
      () =>
        parseBodyTessellationResult({
          ...BODY_TESS,
          mesh: {
            ...BODY_TESS.mesh,
            edges: [{ points: [0, 0, 0, 1, 0, 0], faceIds: [3] }],
          },
        }),
      (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
    )
  })

  test('body 查询：mass/bbox/valid/ray 判别；未命中用 null；未知 kind 拒绝', () => {
    assert.equal(parseBodyQueryResult({ kind: 'valid', valid: true }).kind, 'valid')
    const ray = parseBodyQueryResult({
      kind: 'ray',
      hit: { faceId: 2, point: [1, 2, 3], distance: 4 },
    })
    assert.equal(ray.kind === 'ray' ? ray.hit?.faceId : -1, 2)
    assert.equal(parseBodyQueryResult({ kind: 'ray', hit: null }).kind, 'ray')
    assert.throws(
      () => parseBodyQueryResult({ kind: 'unknown' }),
      (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
    )
  })

  test('body 导出：base64 解码 / byteLength 一致；坏字节拒绝', () => {
    const parsed = parseExportResult({
      bytesBase64: Buffer.from([1, 2, 3]).toString('base64'),
      byteLength: 3,
      filename: 'body-1.brep',
    })
    assert.deepEqual(Array.from(parsed.bytes), [1, 2, 3])
    assert.throws(
      () =>
        parseExportResult({
          bytesBase64: 'ZmFrZQ==',
          byteLength: 5,
          filename: 'body-1.brep',
        }),
      (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
    )
  })
})

describe('边圆角结果校验（P269）', () => {
  const BREP = Buffer.from('CASCADE Topology V1\nfake-brep\n', 'utf8')

  function filletResult(overrides = {}) {
    return {
      shapeId: 'shape-1',
      brepBase64: BREP.toString('base64'),
      byteLength: BREP.length,
      faceCount: 2,
      edgeCount: 2,
      vertexCount: 4,
      solid: false,
      valid: true,
      area: 1,
      bounds: { min: [0, 0, 0], max: [1, 1, 0] },
      mesh: {
        positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2, 0, 2, 3],
        faceOfTriangle: [0, 0],
      },
      topology: {
        solid: false,
        faceAreas: [0.5, 0.5],
        faceTriangleCounts: [1, 1],
        edges: [
          { points: [0, 0, 0, 1, 0, 0], faceIndices: [0, 1] },
          { points: [1, 0, 0, 1, 1, 0], faceIndices: [0, 1] },
        ],
      },
      selectedEdgeCount: 2,
      radius: 0.1,
      ...overrides,
    }
  }

  test('合法结果：字节/拓扑/逐面三角数/选择器原样解码', () => {
    const result = parseBrepFilletResult(filletResult())
    assert.equal(result.shapeId, 'shape-1')
    assert.equal(result.byteLength, BREP.length)
    assert.equal(result.faceCount, 2)
    assert.deepEqual(result.topology.faceTriangleCounts, [1, 1])
    assert.equal(result.topology.edges.length, 2)
    assert.equal(result.selectedEdgeCount, 2)
    assert.equal(result.radius, 0.1)
    assert.equal(result.volume, undefined, '开口 shell 没有体积')
  })

  test('实体结果：volume 透传；非实体给 volume 拒绝', () => {
    const solid = parseBrepFilletResult(
      filletResult({
        solid: true,
        volume: 0.9756,
        topology: { ...filletResult().topology, solid: true },
      }),
    )
    assert.equal(solid.volume, 0.9756)
    assert.throws(
      () =>
        parseBrepFilletResult(
          filletResult({ volume: 0.5 }),
        ),
      (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
    )
  })

  test('畸形结果全部按协议错误拒绝（不返回半截快照）', () => {
    const base = filletResult()
    const cases = [
      { ...base, byteLength: base.byteLength + 1 },
      { ...base, faceCount: 3 },
      { ...base, selectedEdgeCount: 3 },
      { ...base, radius: 0 },
      {
        ...base,
        topology: { ...base.topology, faceAreas: [0.5] },
      },
      {
        ...base,
        topology: { ...base.topology, faceTriangleCounts: [1, 2] },
      },
      {
        ...base,
        topology: { ...base.topology, faceTriangleCounts: [2, 2] },
      },
      {
        ...base,
        topology: {
          ...base.topology,
          edges: [{ points: [0, 0, 0], faceIndices: [] }],
        },
      },
      {
        ...base,
        mesh: { ...base.mesh, indices: [0, 1, 9] },
      },
      { ...base, area: -1 },
      { ...base, brepBase64: '***' },
    ]
    for (const value of cases) {
      assert.throws(
        () => parseBrepFilletResult(value),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
        JSON.stringify(value).slice(0, 160),
      )
    }
  })
})

describe('面级反修剪结果校验（P307）', () => {
  const BREP = Buffer.from('CASCADE Topology V1\nfake-untrim\n', 'utf8')

  function untrimResult(overrides = {}) {
    return {
      shapeId: 'shape-untrim-1',
      brepBase64: BREP.toString('base64'),
      byteLength: BREP.length,
      faceCount: 2,
      edgeCount: 2,
      vertexCount: 4,
      solid: false,
      valid: true,
      area: 2,
      bounds: { min: [0, 0, 0], max: [1, 1, 0] },
      mesh: {
        positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2, 0, 2, 3],
        faceOfTriangle: [0, 1],
      },
      topology: {
        solid: false,
        faceAreas: [1, 1],
        faceTriangleCounts: [1, 1],
        edges: [
          { points: [0, 0, 0, 1, 0, 0], faceIndices: [0] },
          { points: [1, 0, 0, 1, 1, 0], faceIndices: [0, 1] },
        ],
      },
      faceId: 0,
      previousFaceArea: 0.5,
      newFaceArea: 1,
      naturalBounds: { u: [0, 1], v: [-2, 3] },
      surfaceType: 'bspline',
      degreeU: 3,
      degreeV: 3,
      closed: false,
      freeEdgeCount: 2,
      nonManifoldEdgeCount: 0,
      sewTolerance: 1e-4,
      sewApplied: true,
      ...overrides,
    }
  }

  test('合法结果：面号/目标面面积/自然域/开闭状态原样解码', () => {
    const result = parseBrepUntrimResult(untrimResult())
    assert.equal(result.shapeId, 'shape-untrim-1')
    assert.equal(result.faceId, 0)
    assert.equal(result.previousFaceArea, 0.5)
    assert.equal(result.newFaceArea, 1)
    assert.deepEqual(result.naturalBounds.u, [0, 1])
    assert.deepEqual(result.naturalBounds.v, [-2, 3])
    assert.equal(result.surfaceType, 'bspline')
    assert.equal(result.closed, false)
    assert.equal(result.freeEdgeCount, 2)
    assert.equal(result.sewApplied, true)
    assert.equal(result.topology.edges.length, 2)
  })

  test('封闭壳结果：closed=true 且无自由边', () => {
    const closed = parseBrepUntrimResult(
      untrimResult({ closed: true, freeEdgeCount: 0, nonManifoldEdgeCount: 0 }),
    )
    assert.equal(closed.closed, true)
  })

  test('畸形结果全部按协议错误拒绝（不返回半截快照）', () => {
    const base = untrimResult()
    const cases = [
      { ...base, faceId: -1 },
      { ...base, previousFaceArea: -0.5 },
      { ...base, newFaceArea: 0 },
      { ...base, naturalBounds: { u: [1, 0], v: [0, 1] } },
      { ...base, naturalBounds: { u: [0, 1], v: [0] } },
      { ...base, surfaceType: 'plane' },
      { ...base, degreeU: 0 },
      { ...base, closed: true },
      { ...base, freeEdgeCount: -1 },
      { ...base, sewTolerance: 0 },
      { ...base, topology: { ...base.topology, faceTriangleCounts: [3, 0] } },
      { ...base, byteLength: base.byteLength + 1 },
      { ...base, brepBase64: '***' },
    ]
    for (const value of cases) {
      assert.throws(
        () => parseBrepUntrimResult(value),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
        JSON.stringify(value).slice(0, 160),
      )
    }
  })
})

describe('边混接/面混接结果校验（P305）', () => {
  const BREP = Buffer.from('CASCADE Topology V1\nfake-brep\n', 'utf8')

  function snapshot(overrides = {}) {
    return {
      shapeId: 'shape-1',
      brepBase64: BREP.toString('base64'),
      byteLength: BREP.length,
      faceCount: 2,
      edgeCount: 2,
      vertexCount: 4,
      solid: false,
      valid: true,
      area: 1,
      bounds: { min: [0, 0, 0], max: [1, 1, 0] },
      mesh: {
        positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2, 0, 2, 3],
        faceOfTriangle: [0, 0],
      },
      topology: {
        solid: false,
        faceAreas: [0.5, 0.5],
        faceTriangleCounts: [1, 1],
        edges: [
          { points: [0, 0, 0, 1, 0, 0], faceIndices: [0, 1] },
          { points: [1, 0, 0, 1, 1, 0], faceIndices: [0, 1] },
        ],
      },
      ...overrides,
    }
  }

  test('BlendEdge：常量 / 两端不同 / 变半径三种元数据都解码', () => {
    const constant = parseBrepBlendEdgeResult({
      ...snapshot(),
      selectedEdgeCount: 1,
      continuity: 'G1',
      angularTolerance: 0.01,
      radiusMode: 'constant',
      radius: 0.1,
    })
    assert.equal(constant.continuity, 'G1')
    assert.equal(constant.radiusMode, 'constant')
    assert.equal(constant.radius, 0.1)

    const two = parseBrepBlendEdgeResult({
      ...snapshot(),
      selectedEdgeCount: 1,
      continuity: 'G1',
      angularTolerance: 0.01,
      radiusMode: 'two-radii',
      startRadius: 0.02,
      endRadius: 0.05,
    })
    assert.equal(two.startRadius, 0.02)
    assert.equal(two.endRadius, 0.05)

    const variable = parseBrepBlendEdgeResult({
      ...snapshot(),
      selectedEdgeCount: 1,
      continuity: 'G2',
      angularTolerance: 0.01,
      radiusMode: 'variable',
      radiusLaw: {
        type: 'variable',
        points: [
          { t: 0, radius: 0.02 },
          { t: 0.5, radius: 0.05 },
          { t: 1, radius: 0.02 },
        ],
      },
    })
    assert.equal(variable.continuity, 'G2')
    assert.equal(variable.radiusLaw?.points.length, 3)
  })

  test('BlendEdge：G3 / 缺半径 / 负变半径点都按协议错误拒绝', () => {
    const base = {
      ...snapshot(),
      selectedEdgeCount: 1,
      angularTolerance: 0.01,
    }
    const cases = [
      { ...base, continuity: 'G3', radiusMode: 'constant', radius: 0.1 },
      { ...base, continuity: 'G1', radiusMode: 'constant' },
      { ...base, continuity: 'G1', radiusMode: 'two-radii', startRadius: 0.02 },
      {
        ...base,
        continuity: 'G1',
        radiusMode: 'variable',
        radiusLaw: { type: 'variable', points: [{ t: 0, radius: -1 }] },
      },
      { ...base, continuity: 'G1', radiusMode: 'variable', radiusLaw: { type: 'variable', points: [] } },
    ]
    for (const value of cases) {
      assert.throws(
        () => parseBrepBlendEdgeResult(value),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
        JSON.stringify(value).slice(0, 160),
      )
    }
  })

  test('Surface Blend：G1/壳元数据解码；G2/面壳 sewn 矛盾/负误差拒绝', () => {
    const valid = parseBrepBlendSurfaceResult({
      ...snapshot(),
      continuity: 'G1',
      output: 'shell',
      blendFaceCount: 1,
      g0Error: 1e-5,
      g1Error: 0.02,
      sewn: true,
      boundaryEdgeCount: 6,
      sourceFaceCount: 2,
      tolerance: 1e-4,
    })
    assert.equal(valid.continuity, 'G1')
    assert.equal(valid.output, 'shell')
    assert.equal(valid.g1Error, 0.02)
    assert.equal(valid.blendFaceCount, 1)

    const face = parseBrepBlendSurfaceResult({
      ...snapshot(),
      continuity: 'G0',
      output: 'face',
      blendFaceCount: 1,
      g0Error: 1e-5,
      g1Error: 0,
      sewn: false,
      boundaryEdgeCount: 2,
      sourceFaceCount: 2,
      tolerance: 1e-4,
    })
    assert.equal(face.output, 'face')
    assert.equal(face.sewn, false)

    const base = {
      ...snapshot(),
      continuity: 'G0',
      output: 'shell',
      blendFaceCount: 1,
      g0Error: 1e-5,
      g1Error: 0,
      sewn: true,
      boundaryEdgeCount: 2,
      sourceFaceCount: 2,
      tolerance: 1e-4,
    }
    const cases = [
      { ...base, continuity: 'G2' },
      { ...base, output: 'compound' },
      { ...base, sewn: false },
      { ...base, g1Error: -1 },
      { ...base, blendFaceCount: 0 },
      { ...base, boundaryEdgeCount: 1 },
    ]
    for (const value of cases) {
      assert.throws(
        () => parseBrepBlendSurfaceResult(value),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
        JSON.stringify(value).slice(0, 160),
      )
    }
  })
})

describe('曲线网建面结果校验（P274）', () => {
  const BREP = Buffer.from('CASCADE Topology V1\nfake-network\n', 'utf8')

  function networkResult(overrides = {}) {
    return {
      shapeId: 'shape-network-1',
      brepBase64: BREP.toString('base64'),
      byteLength: BREP.length,
      faceCount: 1,
      edgeCount: 4,
      vertexCount: 4,
      solid: false,
      valid: true,
      area: 1,
      bounds: { min: [0, 0, 0], max: [1, 1, 0] },
      mesh: {
        positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2, 0, 2, 3],
        faceOfTriangle: [0, 0],
      },
      topology: {
        solid: false,
        faceAreas: [1],
        faceTriangleCounts: [2],
        edges: [
          { points: [0, 0, 0, 1, 0, 0], faceIndices: [0] },
          { points: [1, 0, 0, 1, 1, 0], faceIndices: [0] },
          { points: [1, 1, 0, 0, 1, 0], faceIndices: [0] },
          { points: [0, 1, 0, 0, 0, 0], faceIndices: [0] },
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

  test('合法 2×2 结果：分组/mode/次数/字节/拓扑解码', () => {
    const result = parseNetworkSurfaceResult(networkResult())
    assert.equal(result.mode, 'network-2x2')
    assert.equal(result.curveCount, 4)
    assert.equal(result.uCurveCount, 2)
    assert.equal(result.vCurveCount, 2)
    assert.equal(result.closed, true)
    assert.equal(result.valid, true)
    assert.equal(result.solid, false)
    assert.equal(result.area, 1)
    assert.equal(result.byteLength, BREP.length)
    assert.equal(result.topology.faceTriangleCounts.length, 1)
    assert.equal(result.topology.edges.length, 4)
    assert.equal(result.degreeU, 1)
    assert.equal(result.degreeV, 1)
  })

  test('合法 3 边 / 2 截面：模式与分组自洽', () => {
    const three = parseNetworkSurfaceResult(
      networkResult({
        curveCount: 3,
        uCurveCount: 2,
        vCurveCount: 1,
        mode: 'boundary-3',
      }),
    )
    assert.equal(three.mode, 'boundary-3')
    const two = parseNetworkSurfaceResult(
      networkResult({
        curveCount: 2,
        uCurveCount: 2,
        vCurveCount: 0,
        mode: 'loft-2',
        closed: false,
      }),
    )
    assert.equal(two.mode, 'loft-2')
    assert.equal(two.closed, false)
  })

  test('畸形结果全部按协议错误拒绝（不返回半截快照）', () => {
    const base = networkResult()
    const cases = [
      { ...base, mode: 'gordon' },
      { ...base, curveCount: 5 },
      { ...base, uCurveCount: 1 },
      { ...base, vCurveCount: 1 },
      { ...base, mode: 'loft-2' },
      { ...base, mode: 'network-2x2', uCurveCount: 3, vCurveCount: 1 },
      { ...base, solid: true },
      { ...base, valid: false },
      { ...base, surfaceType: 'plane' },
      { ...base, degreeU: 0 },
      { ...base, degreeV: 0 },
      { ...base, area: 0 },
      { ...base, byteLength: base.byteLength + 1 },
      { ...base, faceCount: 2 },
      {
        ...base,
        topology: { ...base.topology, faceTriangleCounts: [1] },
      },
      {
        ...base,
        topology: { ...base.topology, edges: [{ points: [0, 0, 0], faceIndices: [] }] },
      },
      { ...base, brepBase64: '***' },
    ]
    for (const value of cases) {
      assert.throws(
        () => parseNetworkSurfaceResult(value),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
        JSON.stringify(value).slice(0, 160),
      )
    }
  })
})

describe('曲面匹配结果校验（P306）', () => {
  const BREP = Buffer.from('CASCADE Topology V1\nfake-match\n', 'utf8')

  function matchResult(overrides = {}) {
    return {
      shapeId: 'shape-match-1',
      brepBase64: BREP.toString('base64'),
      byteLength: BREP.length,
      faceCount: 1,
      edgeCount: 4,
      vertexCount: 4,
      solid: false,
      valid: true,
      area: 1,
      bounds: { min: [0, 0, 0], max: [2, 2, 0] },
      mesh: {
        positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2, 0, 2, 3],
        faceOfTriangle: [0, 0],
      },
      topology: {
        solid: false,
        faceAreas: [1],
        faceTriangleCounts: [2],
        edges: [
          { points: [0, 0, 0, 1, 0, 0], faceIndices: [0] },
          { points: [1, 0, 0, 1, 1, 0], faceIndices: [0] },
          { points: [1, 1, 0, 0, 1, 0], faceIndices: [0] },
          { points: [0, 1, 0, 0, 0, 0], faceIndices: [0] },
        ],
      },
      surfaceType: 'bspline',
      degreeU: 2,
      degreeV: 2,
      poles: [
        [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
        [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
        [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
      ],
      sourceSide: 'v0',
      targetSide: 'v1',
      continuity: 'G1',
      orientation: 'reversed',
      changed: true,
      deviation: {
        samples: 34,
        maxPosition: 5e-16,
        maxNormalAngleDeg: 0,
        maxCurvatureDelta: 8.9e-16,
        positionTolerance: 1e-6,
        angleToleranceDeg: 1e-3,
        curvatureTolerance: 1e-4,
      },
      matchedEdge: { points: [0, 0, 0, 1, 0, 0] },
      targetEdge: { points: [0, 1, 0, 1, 1, 0] },
      ...overrides,
    }
  }

  test('合法结果：极点/方向/连续级别/偏差/边界解码', () => {
    const result = parseMatchSurfaceResult(matchResult())
    assert.equal(result.surfaceType, 'bspline')
    assert.equal(result.sourceSide, 'v0')
    assert.equal(result.targetSide, 'v1')
    assert.equal(result.continuity, 'G1')
    assert.equal(result.orientation, 'reversed')
    assert.equal(result.changed, true)
    assert.equal(result.poles.length, 3)
    assert.equal(result.poles[0]?.length, 3)
    assert.equal(result.deviation.samples, 34)
    assert.equal(result.deviation.maxPosition, 5e-16)
    assert.equal(result.matchedEdge.length, 2)
    assert.equal(result.targetEdge.length, 2)
    assert.equal(result.byteLength, BREP.length)
    assert.equal(result.topology.faceTriangleCounts[0], 2)
  })

  test('畸形结果全部按协议错误拒绝（不返回半截快照）', () => {
    const base = matchResult()
    const cases = [
      { ...base, sourceSide: 'e0' },
      { ...base, targetSide: 'u2' },
      { ...base, continuity: 'C1' },
      { ...base, orientation: 'flipped' },
      { ...base, changed: 'yes' },
      { ...base, surfaceType: 'plane' },
      { ...base, degreeU: 0 },
      { ...base, degreeU: 3 },
      { ...base, degreeV: 3 },
      { ...base, poles: [[[0, 0, 0], [0, 1, 0]]] },
      {
        ...base,
        poles: [
          [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
          [[1, 0, 0], [1, 1, 0]],
          [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
        ],
      },
      { ...base, poles: [[[0, 0, 0], [0, 1, 0], [0, 2, 0]], [[0, 0, 0], [0, 1, 0], [0, Number.NaN]]] },
      {
        ...base,
        deviation: { ...base.deviation, samples: 0 },
      },
      {
        ...base,
        deviation: { ...base.deviation, maxPosition: 1 },
      },
      {
        ...base,
        deviation: { ...base.deviation, maxNormalAngleDeg: 5 },
      },
      { ...base, matchedEdge: { points: [0, 0, 0] } },
      {
        ...base,
        matchedEdge: { points: [0, 0, 0, 1, 0, 0] },
        targetEdge: { points: [0, 0, 0] },
      },
      { ...base, solid: true },
      { ...base, valid: false },
      { ...base, area: 0 },
      { ...base, byteLength: base.byteLength + 1 },
      { ...base, brepBase64: '***' },
    ]
    for (const value of cases) {
      assert.throws(
        () => parseMatchSurfaceResult(value),
        (error: unknown) => sidecarCode(error) === 'sidecar-protocol-invalid',
        JSON.stringify(value).slice(0, 160),
      )
    }
  })
})


/* ─────────────────────── P362 importBrepJson ─────────────────────── */

const BREP_IMPORT = {
  ok: true,
  shapeId: 'brep-import',
  brepBase64: Buffer.from('CASCADE Topology V1, (c) Matra-Datavision\n').toString('base64'),
  byteLength: 42,
  inputFaceCount: 1,
  faceCount: 1,
  edgeCount: 1,
  vertexCount: 3,
  solid: false,
  closed: false,
  freeEdgeCount: 1,
  nonManifoldEdgeCount: 0,
  valid: true,
  area: 0.5,
  bounds: { min: [0, 0, 0], max: [1, 1, 0] },
  mesh: {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
    faceOfTriangle: [0],
  },
  topology: {
    faceCount: 1,
    edgeCount: 1,
    faces: [{ index: 0, area: 0.5, triangleCount: 1 }],
    edges: [{ index: 0, length: 1, points: [0, 0, 0, 1, 0, 0], faceIndices: [0] }],
  },
  warnings: [],
} as const

describe('P362 importBrepJson 结果校验', () => {
  test('合法快照：字节/面表/边表/网格计数自洽', () => {
    const result = parseBrepImportResult(BREP_IMPORT)
    assert.equal(result.byteLength, 42)
    assert.equal(result.faceCount, 1)
    assert.equal(result.topology.faces[0]?.triangleCount, 1)
    assert.equal(result.topology.edges[0]?.faceIndices[0], 0)
    assert.equal(result.mesh.indices.length / 3, 1)
    assert.equal(result.warnings.length, 0)
  })

  test('逐面 triangleCount 之和与网格不一致 → 协议错误', () => {
    const broken = structuredClone(BREP_IMPORT) as unknown as Record<string, unknown>
    const topology = broken['topology'] as { faces: { triangleCount: number }[] }
    topology.faces[0]!.triangleCount = 2
    assert.throws(
      () => parseBrepImportResult(broken),
      (error: unknown) =>
        isNativeOcctSidecarError(error) && error.message.includes('triangleCount 之和'),
    )
  })

  test('边 faceIndices 越界/面号不连续 → 协议错误', () => {
    const broken = structuredClone(BREP_IMPORT) as unknown as {
      topology: { edges: { faceIndices: number[] }[] }
    }
    broken.topology.edges[0]!.faceIndices = [3]
    assert.throws(
      () => parseBrepImportResult(broken),
      (error: unknown) => isNativeOcctSidecarError(error),
    )
    const misindexed = structuredClone(BREP_IMPORT) as unknown as {
      topology: { faces: { index: number }[] }
    }
    misindexed.topology.faces[0]!.index = 1
    assert.throws(
      () => parseBrepImportResult(misindexed),
      (error: unknown) => isNativeOcctSidecarError(error),
    )
  })

  test('closed 与自由边计数不一致 → 协议错误', () => {
    const broken = structuredClone(BREP_IMPORT) as unknown as Record<string, unknown>
    broken['closed'] = true
    assert.throws(
      () => parseBrepImportResult(broken),
      (error: unknown) => isNativeOcctSidecarError(error),
    )
  })
})
