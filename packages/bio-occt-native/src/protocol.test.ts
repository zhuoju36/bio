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
  parseControlNet,
  parseHandshakeResult,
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
