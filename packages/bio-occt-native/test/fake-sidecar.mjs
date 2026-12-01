#!/usr/bin/env node
/**
 * 测试替身：一个**不依赖 OCCT** 的 sidecar，按 K2 NDJSON 协议应答。
 *
 * 用途：客户端测试必须能在没有原生库的机器上跑（CI / 开发机）。真机几何由
 * `native.integration.test.ts` 在 `BIO_OCCT_NATIVE_BIN` 存在时验证——两者不
 * 互相替代：这里锁传输/超时/崩溃语义，真机锁 OCCT 数值。
 *
 * 用法：node fake-sidecar.mjs [normal|hang|bad-line|version-mismatch|exit-immediately|crash-on-op]
 */

import { createInterface } from 'node:readline'

const mode = process.argv[2] ?? 'normal'
const startedAt = Date.now()

/** @type {Map<string, {shapes: Set<string>, surfaces: Map<string, object>}>} */
const sessions = new Map()
let surfaceSequence = 0

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function ok(id, result) {
  send({ id, ok: true, result })
}

function fail(id, code, message) {
  send({ id, ok: false, error: { code, message } })
}

function handshake(id) {
  ok(id, {
    protocolVersion: 1,
    occtVersion: '7.9.1-test',
    pid: process.pid,
    build: 'fake-sidecar',
    capabilities: {
      status: true,
      tessellateBox: true,
      tessellateSphere: true,
      filletBox: false,
      createBsplineSurface: true,
      readSurfaceControlNet: true,
      setSurfacePole: true,
      rebuildFace: true,
      // `old-capabilities` 模拟 P262/P269 之前的 sidecar：没有 meshToBrep /
      // filletBrepEdges / networkSurface 能力项。
      ...(mode === 'old-capabilities'
        ? {}
        : {
            meshToBrep: true,
            filletBrepEdges: true,
            untrimBrepFace: true,
            networkSurface: true,
            matchSurface: true,
          }),
      brepImport: false,
      solidKernel: false,
    },
    limits: {
      maxSessions: 4,
      maxShapesPerSession: 64,
      maxLineChars: 1024 * 1024,
      maxTriangles: 1000,
    },
  })
}

const FAKE_BREP = Buffer.from('CASCADE Topology V3, (c) Open Cascade\nfake-brep\n', 'utf8')

/** 一个最小的 MeshToNURBS 结果（P262）；字节只是占位，不声称是真 BREP。 */
function meshBrep(shapeId) {
  return {
    shapeId,
    brepBase64: FAKE_BREP.toString('base64'),
    byteLength: FAKE_BREP.length,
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
  }
}

/** 一个最小的边圆角结果（P269）；字节只是占位，不声称是真 BREP。 */
function brepFillet(shapeId) {
  return {
    shapeId,
    brepBase64: FAKE_BREP.toString('base64'),
    byteLength: FAKE_BREP.length,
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
  }
}

/** 一个最小的面级反修剪结果（P307）；字节只是占位，不声称是真 BREP。 */
function brepUntrim(shapeId) {
  return {
    shapeId,
    brepBase64: FAKE_BREP.toString('base64'),
    byteLength: FAKE_BREP.length,
    faceCount: 2,
    edgeCount: 4,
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
        { points: [1, 1, 0, 0, 1, 0], faceIndices: [1] },
        { points: [0, 1, 0, 0, 0, 0], faceIndices: [1] },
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
    freeEdgeCount: 4,
    nonManifoldEdgeCount: 0,
    sewTolerance: 1e-4,
    sewApplied: true,
  }
}

/**
 * 一个最小的曲面匹配结果（P306）；极点原样回传（假 sidecar 不改变几何），
 * 偏差/边界是占位值——单测只验证传输与解析，不声称真机精度。
 */
function matchSurface(shapeId, params) {
  const source = params['source'] !== null && typeof params['source'] === 'object' ? params['source'] : {}
  const poles = Array.isArray(source['poles']) ? source['poles'] : [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]]
  return {
    shapeId,
    brepBase64: FAKE_BREP.toString('base64'),
    byteLength: FAKE_BREP.length,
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
    surfaceType: 'bspline',
    degreeU: typeof source['degreeU'] === 'number' ? source['degreeU'] : 1,
    degreeV: typeof source['degreeV'] === 'number' ? source['degreeV'] : 1,
    poles,
    sourceSide: typeof params['sourceSide'] === 'string' ? params['sourceSide'] : 'v0',
    targetSide: typeof params['targetSide'] === 'string' ? params['targetSide'] : 'v0',
    continuity: typeof params['continuity'] === 'string' ? params['continuity'] : 'G0',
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
    matchedEdge: { points: [0, 0, 0, 1, 0, 0] },
    targetEdge: { points: [0, 0, 0, 1, 0, 0] },
  }
}

/** 一个最小的曲线网建面结果（P274）；字节只是占位，不声称是真 BREP。 */
function networkSurface(shapeId, params) {
  const curves = Array.isArray(params['curves']) ? params['curves'] : []
  const curveCount = curves.length
  const uCount = typeof params['uCount'] === 'number' ? params['uCount'] : curveCount === 2 ? 2 : 2
  const mode =
    curveCount === 2
      ? 'loft-2'
      : curveCount === 3
        ? 'boundary-3'
        : params['uCount'] === 2
          ? 'network-2x2'
          : 'boundary-4'
  const vCount = curveCount - uCount
  return {
    shapeId,
    brepBase64: FAKE_BREP.toString('base64'),
    byteLength: FAKE_BREP.length,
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
    curveCount,
    uCurveCount: uCount,
    vCurveCount: vCount,
    mode,
    closed: mode !== 'loft-2',
    surfaceType: 'bspline',
    degreeU: 1,
    degreeV: 1,
  }
}

/** 一个最小的四面体网格（2 个三角形），字段与真实 sidecar 同形。 */
function tessellation(shapeId, extra = {}) {
  return {
    shapeId,
    faceCount: 1,
    triangleCount: 2,
    mesh: {
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
      normals: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      indices: [0, 1, 2, 0, 1, 3],
      faceOfTriangle: [0, 0],
    },
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    area: 1.5,
    volume: 0.16666666666666666,
    ...extra,
  }
}

function controlNet(surfaceId, flipped = false) {
  return {
    surfaceId,
    degreeU: 1,
    degreeV: 1,
    poles: [
      [
        [0, 0, 0],
        [0, 1, 0],
      ],
      [
        [1, 0, 0],
        flipped ? [1, 1, 2] : [1, 1, 1],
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

function sessionOf(id, params) {
  const session = sessions.get(params['sessionId'])
  if (session === undefined) {
    fail(id, 'sidecar-session-not-found', `session ${String(params['sessionId'])} 不存在。`)
    return undefined
  }
  return session
}

const lines = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY })

lines.on('line', (line) => {
  if (line.trim() === '') return
  if (mode === 'exit-immediately') {
    process.exit(3)
  }
  let request
  try {
    request = JSON.parse(line)
  } catch {
    fail(0, 'sidecar-protocol-invalid', '请求不是合法 JSON')
    return
  }
  const { id, method, params = {} } = request

  if (method === 'handshake') {
    if (mode === 'slow-start') {
      setTimeout(() => handshake(id), 400)
      return
    }
    if (mode === 'version-mismatch') {
      const original = {
        protocolVersion: 2,
        occtVersion: '7.9.1-test',
        pid: process.pid,
        capabilities: {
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
        },
        limits: {
          maxSessions: 4,
          maxShapesPerSession: 64,
          maxLineChars: 1024 * 1024,
          maxTriangles: 1000,
        },
      }
      ok(id, original)
      return
    }
    handshake(id)
    return
  }

  switch (method) {
    case 'shutdown':
      ok(id, { ok: true })
      process.exit(0)
      return
    case 'createSession': {
      if (sessions.size >= 4) {
        fail(id, 'sidecar-limit-exceeded', 'session 数达到上限 4。')
        return
      }
      const sessionId = `session-${sessions.size + 1}`
      sessions.set(sessionId, { shapes: new Set(), surfaces: new Map() })
      ok(id, { sessionId })
      return
    }
    case 'disposeSession': {
      const disposed = sessions.delete(params['sessionId'])
      ok(id, { disposed })
      return
    }
    case 'disposeShape': {
      const session = sessionOf(id, params)
      if (session === undefined) return
      const disposed = session.shapes.delete(params['shapeId'])
      ok(id, { disposed })
      return
    }
    case 'disposeSurface': {
      const session = sessionOf(id, params)
      if (session === undefined) return
      const disposed = session.surfaces.delete(params['surfaceId'])
      ok(id, { disposed })
      return
    }
    case 'status': {
      if (mode === 'bad-line') {
        process.stdout.write('this is not json\n')
        return
      }
      if (mode === 'crash-on-op') {
        process.exit(9)
      }
      let shapes = 0
      for (const session of sessions.values()) shapes += session.shapes.size
      ok(id, {
        occtVersion: '7.9.1-test',
        uptimeMs: Date.now() - startedAt,
        sessions: sessions.size,
        shapes,
      })
      return
    }
    case 'tessellateBox':
    case 'tessellateSphere':
    case 'filletBox': {
      if (mode === 'hang') return
      if (mode === 'crash-on-op') {
        process.exit(9)
      }
      const session = sessionOf(id, params)
      if (session === undefined) return
      const shapeId = `shape-${session.shapes.size + 1}`
      session.shapes.add(shapeId)
      ok(id, tessellation(shapeId))
      return
    }
    case 'createBsplineSurface': {
      const session = sessionOf(id, params)
      if (session === undefined) return
      surfaceSequence += 1
      const surfaceId = `surface-${surfaceSequence}`
      session.surfaces.set(surfaceId, controlNet(surfaceId))
      ok(id, { surfaceId, controlNet: controlNet(surfaceId) })
      return
    }
    case 'readSurfaceControlNet': {
      const session = sessionOf(id, params)
      if (session === undefined) return
      const net = session.surfaces.get(params['surfaceId'])
      if (net === undefined) {
        fail(id, 'sidecar-shape-not-found', `曲面 ${String(params['surfaceId'])} 不存在。`)
        return
      }
      ok(id, net)
      return
    }
    case 'setSurfacePole': {
      const session = sessionOf(id, params)
      if (session === undefined) return
      const net = session.surfaces.get(params['surfaceId'])
      if (net === undefined) {
        fail(id, 'sidecar-shape-not-found', `曲面 ${String(params['surfaceId'])} 不存在。`)
        return
      }
      const updated = controlNet(net.surfaceId, true)
      session.surfaces.set(net.surfaceId, updated)
      ok(id, updated)
      return
    }
    case 'rebuildFace': {
      const session = sessionOf(id, params)
      if (session === undefined) return
      if (!session.surfaces.has(params['surfaceId'])) {
        fail(id, 'sidecar-shape-not-found', `曲面 ${String(params['surfaceId'])} 不存在。`)
        return
      }
      // 与真实 sidecar 同口径：重建出的面也占一个 shape 句柄（face-N）。
      session.shapes.add('shape-face-1')
      ok(id, tessellation('shape-face-1', { faceId: 'face-1' }))
      return
    }
    case 'meshToBrep': {
      if (mode === 'hang') return
      const session = sessionOf(id, params)
      if (session === undefined) return
      const shapeId = `shape-${session.shapes.size + 1}`
      session.shapes.add(shapeId)
      ok(id, meshBrep(shapeId))
      return
    }
    case 'filletBrepEdges': {
      if (mode === 'hang') return
      if (mode === 'crash-on-op') {
        process.exit(9)
      }
      const session = sessionOf(id, params)
      if (session === undefined) return
      const shapeId = `shape-${session.shapes.size + 1}`
      session.shapes.add(shapeId)
      ok(id, brepFillet(shapeId))
      return
    }
    case 'untrimBrepFace': {
      if (mode === 'hang') return
      if (mode === 'crash-on-op') {
        process.exit(9)
      }
      const session = sessionOf(id, params)
      if (session === undefined) return
      const shapeId = `shape-${session.shapes.size + 1}`
      session.shapes.add(shapeId)
      ok(id, brepUntrim(shapeId))
      return
    }
    case 'networkSurface': {
      if (mode === 'hang') return
      const session = sessionOf(id, params)
      if (session === undefined) return
      const shapeId = `shape-${session.shapes.size + 1}`
      session.shapes.add(shapeId)
      ok(id, networkSurface(shapeId, params))
      return
    }
    case 'matchSurface': {
      if (mode === 'hang') return
      const session = sessionOf(id, params)
      if (session === undefined) return
      const shapeId = `shape-${session.shapes.size + 1}`
      session.shapes.add(shapeId)
      ok(id, matchSurface(shapeId, params))
      return
    }
    default:
      fail(id, 'sidecar-invalid-parameter', `未知方法 ${String(method)}。`)
  }
})

lines.on('close', () => {
  process.exit(0)
})
