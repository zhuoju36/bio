#!/usr/bin/env node
/**
 * 测试替身：一个**不依赖 geom-rs** 的 `geom-sidecar --model`，按 NDJSON 协议应答。
 *
 * 用途：`bio-geom-kernel` 的传输层 / 适配层测试必须能在没有 Rust 二进制的机器
 * 上跑（CI / 开发机）；真机几何数值由 `examples/bio-demo-web/src/
 * solid-geom-kernel.integration.test.ts` 在二进制存在时覆盖——两者不互相替代：
 * 这里锁"进程边界 + 字段映射"，真机锁几何数值。
 *
 * 用法：node fake-sidecar.mjs [normal|hang|bad-json|exit-immediately|crash-on-op|self-intersect-failed]
 *
 * 几何只做**轴对齐盒子**的解析计算（体积/包围盒），足够验证建体→布尔→查询→
 * 网格→释放的映射；圆柱/圆锥/环面的体积按解析公式给出，包围盒只保证有限。
 *
 * `curve.*` / `surface.*` / `shape.*` 是**协议字段夹具**：它们产出符合
 * `geom-curve-surface-protocol.md` 的字段（含 `cp:null`、`parameterRange`、
 * `remainder`、线状 shape 的 0 三角形 + edges），但采样点/面积/长度只做粗略
 * 计算——这里锁的是**适配层字段映射与错误码翻译**，不是 geom-rs 的数值。
 *
 * `body.raycast` / `shape.raycast`（协议 §9）同样只是字段夹具：按包围盒求交
 * 并固定 `face:0`，锁 `face → faceId`、`point/distance/normal` 透出与
 * `hit:null` / 零方向 `invalid-parameter` 的映射；真机距离/face 由 demo 的
 * 真机集成测试覆盖。
 */

import { createInterface } from 'node:readline'

const mode = process.argv[2] ?? 'normal'

if (mode === 'exit-immediately') {
  process.exit(0)
}

if (mode === 'old-binary') {
  // 模拟 P316 之前的 geom-sidecar：不认识 --model。
  process.stderr.write('未知参数：--model\n用法：geom-sidecar [--input <path>] [--stats]\n')
  process.exit(2)
}

/** @type {Map<string,{kind:string,bounds:{min:number[],max:number[]},volume:number,area:number,params:Record<string,unknown>}>} */
const bodies = new Map()

/** @type {Map<string,{kind:string,length:number,bounds:{min:number[],max:number[]},closed:boolean,path:number[][],cp:object|null,radius?:number}>} */
const curves = new Map()
/** @type {Map<string,{kind:string,area:number,bounds:{min:number[],max:number[]},faceCount:number}>} */
const surfaces = new Map()
/** @type {Map<string,{kind:string,bounds:{min:number[],max:number[]},faceCount:number,length?:number,area?:number,tess:object}>} */
const shapes = new Map()
let curveSequence = 0
let surfaceSequence = 0
let shapeSequence = 0

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function fail(op, code, message) {
  send({ ok: false, op, code, message })
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function vec3(value) {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number')
    ? value
    : undefined
}

function boxBody(center, size) {
  const half = [size[0] / 2, size[1] / 2, size[2] / 2]
  const min = [center[0] - half[0], center[1] - half[1], center[2] - half[2]]
  const max = [center[0] + half[0], center[1] + half[1], center[2] + half[2]]
  return {
    kind: 'box',
    bounds: { min, max },
    volume: size[0] * size[1] * size[2],
    area: 2 * (size[0] * size[1] + size[1] * size[2] + size[0] * size[2]),
    params: {},
  }
}

function cylinderBody(base, radius, height) {
  return {
    kind: 'cylinder',
    bounds: {
      min: [base[0] - radius, base[1] - radius, base[2]],
      max: [base[0] + radius, base[1] + radius, base[2] + height],
    },
    volume: Math.PI * radius * radius * height,
    area: 2 * Math.PI * radius * height + 2 * Math.PI * radius * radius,
    params: {},
  }
}

function coneBody(base, radius, height) {
  return {
    kind: 'cone',
    bounds: {
      min: [base[0] - radius, base[1] - radius, base[2]],
      max: [base[0] + radius, base[1] + radius, base[2] + height],
    },
    volume: (Math.PI * radius * radius * height) / 3,
    area: Math.PI * radius * radius + Math.PI * radius * Math.hypot(radius, height),
    params: {},
  }
}

function torusBody(center, majorRadius, minorRadius) {
  const outer = majorRadius + minorRadius
  return {
    kind: 'torus',
    bounds: {
      min: [center[0] - outer, center[1] - outer, center[2] - minorRadius],
      max: [center[0] + outer, center[1] + outer, center[2] + minorRadius],
    },
    volume: 2 * Math.PI * Math.PI * majorRadius * minorRadius * minorRadius,
    area: 4 * Math.PI * Math.PI * majorRadius * minorRadius,
    params: {},
  }
}

function overlap(a, b) {
  const min = [Math.max(a.min[0], b.min[0]), Math.max(a.min[1], b.min[1]), Math.max(a.min[2], b.min[2])]
  const max = [Math.min(a.max[0], b.max[0]), Math.min(a.max[1], b.max[1]), Math.min(a.max[2], b.max[2])]
  const extents = [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
  const volume = extents.every((value) => value > 0) ? extents[0] * extents[1] * extents[2] : 0
  return { min, max, volume }
}

function mergeBounds(a, b) {
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  }
}

function create(request) {
  const id = request.id
  if (typeof id !== 'string' || id === '') return fail('create', 'invalid-parameter', 'create 需要非空字符串 id')
  if (bodies.has(id)) return fail('create', 'invalid-parameter', `id ${id} 已存在`)
  const kind = request.kind
  const params = request.params
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    return fail('create', 'invalid-parameter', 'create 需要 params 对象')
  }
  let body
  switch (kind) {
    case 'box': {
      const center = vec3(params.center) ?? [0, 0, 0]
      const size = vec3(params.size)
      if (size === undefined || size.some((value) => value <= 0)) {
        return fail('create', 'invalid-parameter', 'box 需要正尺寸 size')
      }
      body = boxBody(center, size)
      break
    }
    case 'cylinder': {
      const base = vec3(params.base) ?? [0, 0, 0]
      const radius = num(params.radius)
      const height = num(params.height)
      if (radius === undefined || radius <= 0 || height === undefined || height <= 0) {
        return fail('create', 'invalid-parameter', 'cylinder 需要正 radius/height')
      }
      body = cylinderBody(base, radius, height)
      break
    }
    case 'cone': {
      const base = vec3(params.base) ?? [0, 0, 0]
      const radius = num(params.radius)
      const height = num(params.height)
      if (radius === undefined || radius <= 0 || height === undefined || height <= 0) {
        return fail('create', 'invalid-parameter', 'cone 需要正 radius/height')
      }
      body = coneBody(base, radius, height)
      break
    }
    case 'torus': {
      const center = vec3(params.center) ?? [0, 0, 0]
      const major = num(params.majorRadius)
      const minor = num(params.minorRadius)
      if (major === undefined || major <= 0 || minor === undefined || minor <= 0 || minor >= major) {
        return fail('create', 'invalid-parameter', 'torus 需要 0 < minorRadius < majorRadius')
      }
      body = torusBody(center, major, minor)
      break
    }
    default:
      return fail('create', 'unsupported-kind', `不支持的 kind：${String(kind)}（支持 box/cylinder/cone/torus）`)
  }
  bodies.set(id, body)
  send({ ok: true, op: 'create', id, faces: 6, edges: 12, vertices: 8 })
}

function boolean(request, opName) {
  const id = request.id
  if (typeof id !== 'string' || id === '') return fail('boolean', 'invalid-parameter', 'boolean 需要非空字符串 id')
  if (bodies.has(id)) return fail('boolean', 'invalid-parameter', `id ${id} 已存在`)
  const a = bodies.get(request.a)
  const b = bodies.get(request.b)
  if (a === undefined) return fail('boolean', 'body-not-found', `${String(request.a)} 不存在`)
  if (b === undefined) return fail('boolean', 'body-not-found', `${String(request.b)} 不存在`)
  if (a.kind !== 'box' || b.kind !== 'box') {
    return fail('boolean', 'operation-failed', '替身只支持轴对齐盒子的布尔')
  }
  const common = overlap(a.bounds, b.bounds)
  let body
  if (opName === 'union') {
    body = { ...boxBody([0, 0, 0], [1, 1, 1]), bounds: mergeBounds(a.bounds, b.bounds), volume: a.volume + b.volume - common.volume }
  } else if (opName === 'intersection') {
    if (common.volume <= 0) return fail('boolean', 'operation-failed', 'boolean.intersection: 结果为空')
    body = {
      kind: 'box',
      bounds: { min: common.min, max: common.max },
      volume: common.volume,
      area: 2 * ((common.max[0] - common.min[0]) * 0 + 1),
      params: {},
    }
  } else {
    const volume = a.volume - common.volume
    if (volume <= 0) return fail('boolean', 'operation-failed', 'boolean.difference: 结果为空')
    body = { kind: 'box', bounds: a.bounds, volume, area: a.area, params: {} }
  }
  bodies.set(id, body)
  send({ ok: true, op: 'boolean', id, faces: 6, volume: body.volume, area: body.area, valid: true })
}

function transform(request) {
  const source = bodies.get(request.source)
  if (source === undefined) return fail('transform', 'body-not-found', `${String(request.source)} 不存在`)
  const id = request.id
  if (typeof id !== 'string' || id === '') return fail('transform', 'invalid-parameter', 'transform 需要非空字符串 id')
  if (bodies.has(id)) return fail('transform', 'invalid-parameter', `id ${id} 已存在`)
  const translate = vec3(request.translate) ?? [0, 0, 0]
  const scale = num(request.scale) ?? 1
  if (scale === 0) {
    return fail('transform', 'invalid-parameter', 'transform.degenerate: scale 不能为 0')
  }
  const factor = Math.abs(scale)
  const scaled = (point) => [point[0] * scale + translate[0], point[1] * scale + translate[1], point[2] * scale + translate[2]]
  const min = scaled(source.bounds.min)
  const max = scaled(source.bounds.max)
  const bounds = {
    min: [Math.min(min[0], max[0]), Math.min(min[1], max[1]), Math.min(min[2], max[2])],
    max: [Math.max(min[0], max[0]), Math.max(min[1], max[1]), Math.max(min[2], max[2])],
  }
  bodies.set(id, {
    kind: source.kind,
    bounds,
    volume: source.volume * factor ** 3,
    area: source.area * factor ** 2,
    params: {},
  })
  send({ ok: true, op: 'transform', id, faces: 6 })
}

function query(request) {
  const body = bodies.get(request.id)
  if (body === undefined) return fail('query', 'body-not-found', `${String(request.id)} 不存在`)
  const size = [body.bounds.max[0] - body.bounds.min[0], body.bounds.max[1] - body.bounds.min[1], body.bounds.max[2] - body.bounds.min[2]]
  send({
    ok: true,
    op: 'query',
    id: request.id,
    volume: body.volume,
    area: body.area,
    centroid: [
      (body.bounds.min[0] + body.bounds.max[0]) / 2,
      (body.bounds.min[1] + body.bounds.max[1]) / 2,
      (body.bounds.min[2] + body.bounds.max[2]) / 2,
    ],
    bounds: { min: body.bounds.min, max: body.bounds.max },
    faces: 6,
    edges: 12,
    vertices: 8,
    valid: size.every((value) => value >= 0),
  })
}

function flattenMeshPayload(payload, request) {
  if (request.flat !== true) return payload
  const flatPayload = {
    ...payload,
    positions: payload.positions.flat(),
    normals: payload.normals.flat(),
    indices: payload.indices.flat(),
  }
  if (Array.isArray(payload.edges)) {
    flatPayload.edges = payload.edges.map((edge) => ({
      ...edge,
      points: edge.points.flat(),
    }))
  }
  return flatPayload
}

function sendMesh(op, request, payload) {
  send({ ok: true, op, ...flattenMeshPayload(payload, request) })
}

function tessellate(request) {
  const id = String(request.id ?? '')
  if (id.startsWith('surface-')) {
    const surface = surfaces.get(id)
    if (surface === undefined) return fail('tessellate', 'surface-not-found', `${id} 不存在`)
    return sendMesh('tessellate', request, {
      positions: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
      ],
      normals: [
        [0, 0, 1],
        [0, 0, 1],
        [0, 0, 1],
        [0, 0, 1],
      ],
      indices: [
        [0, 1, 2],
        [0, 2, 3],
      ],
      faceOfTriangle: [0, 0],
      edges: [{ points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], faceIds: [0] }],
      faceCount: 1,
      seamCount: 0,
    })
  }
  if (id.startsWith('brep-')) {
    const brep = breps.get(id)
    if (brep === undefined) return fail('tessellate', 'brep-not-found', `${id} 不存在`)
    return sendMesh('tessellate', request, {
      id,
      positions: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
      ],
      normals: [
        [0, 0, 1],
        [0, 0, 1],
        [0, 0, 1],
        [0, 0, 1],
      ],
      indices: [
        [0, 1, 2],
        [0, 2, 3],
      ],
      faceOfTriangle: [0, 0],
      edges: [{ points: [[0, 0, 0], [1, 0, 0]], faceIds: [0] }],
      faceCount: brep.faceCount,
      seamCount: 0,
    })
  }
  if (id.startsWith('shape-')) {
    const shape = shapes.get(id)
    if (shape === undefined) return fail('tessellate', 'shape-not-found', `${id} 不存在`)
    return sendMesh('tessellate', request, shape.tess)
  }
  const body = bodies.get(request.id)
  if (body === undefined) return fail('tessellate', 'body-not-found', `${String(request.id)} 不存在`)
  sendMesh('tessellate', request, {
    id: request.id,
    positions: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ],
    normals: [
      [0, 0, 1],
      [0, 0, 1],
      [0, 0, 1],
      [0, 0, 1],
    ],
    indices: [
      [0, 1, 2],
      [0, 2, 3],
    ],
    faceOfTriangle: [0, 0],
    ...(request.includeEdges === true
      ? { edges: [{ points: [[0, 0, 0], [1, 0, 0]], faceIds: [0] }] }
      : {}),
  })
}

/* ─────────────────── 曲线 / 曲面 / 形状（字段夹具） ─────────────────── */

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function boundsOfPoints(points) {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const point of points) {
    for (let axis = 0; axis < 3; axis += 1) {
      if (point[axis] < min[axis]) min[axis] = point[axis]
      if (point[axis] > max[axis]) max[axis] = point[axis]
    }
  }
  return { min, max }
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function polylineLength(points, closed) {
  let length = 0
  for (let index = 1; index < points.length; index += 1) {
    length += distance(points[index - 1], points[index])
  }
  if (closed && points.length > 2) length += distance(points[points.length - 1], points[0])
  return length
}

function normalizeVec(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2])
  return length === 0 ? undefined : [vector[0] / length, vector[1] / length, vector[2] / length]
}

function crossVec(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/** 法平面上的两个正交基（替身用；不要求与侧车一致）。 */
function planeBasis(normal) {
  const n = normalizeVec(normal)
  if (n === undefined) return undefined
  const helper = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const u = normalizeVec(crossVec(helper, n))
  if (u === undefined) return undefined
  const v = crossVec(n, u)
  return [u, v]
}

function circlePath(center, normal, radius, count) {
  const basis = planeBasis(normal)
  if (basis === undefined) return undefined
  const [u, v] = basis
  const points = []
  for (let index = 0; index < count; index += 1) {
    const angle = (2 * Math.PI * index) / count
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    points.push([
      center[0] + radius * (u[0] * cos + v[0] * sin),
      center[1] + radius * (u[1] * cos + v[1] * sin),
      center[2] + radius * (u[2] * cos + v[2] * sin),
    ])
  }
  return points
}

function ellipsePath(center, normal, majorRadius, minorRadius, count) {
  const basis = planeBasis(normal)
  if (basis === undefined) return undefined
  const [u, v] = basis
  const points = []
  for (let index = 0; index < count; index += 1) {
    const angle = (2 * Math.PI * index) / count
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    points.push([
      center[0] + majorRadius * u[0] * cos + minorRadius * v[0] * sin,
      center[1] + majorRadius * u[1] * cos + minorRadius * v[1] * sin,
      center[2] + majorRadius * u[2] * cos + minorRadius * v[2] * sin,
    ])
  }
  return points
}

/** 折线参数化：`t ∈ [0,1]` 线性落在折线各段上（替身不是弧长参数化）。 */
function pointOnPath(path, t, closed) {
  if (path.length === 1) return [...path[0]]
  const segments = closed ? path.length : path.length - 1
  const wrapped = closed ? ((t % 1) + 1) % 1 : Math.min(Math.max(t, 0), 1)
  const scaled = wrapped * segments
  const index = Math.min(Math.floor(scaled), segments - 1)
  const local = scaled - index
  const a = path[index]
  const b = path[(index + 1) % path.length]
  return [a[0] + (b[0] - a[0]) * local, a[1] + (b[1] - a[1]) * local, a[2] + (b[2] - a[2]) * local]
}

function samplePath(path, segments, closed) {
  const count = closed ? segments : segments + 1
  const points = []
  for (let index = 0; index < count; index += 1) {
    points.push(pointOnPath(path, index / segments, closed))
  }
  return points
}

function controlPointsFromPoles(poles) {
  const degree = Math.min(3, Math.max(1, poles.length - 1))
  return {
    degree,
    rational: false,
    periodic: false,
    poles: poles.map((point) => [...point]),
    weights: null,
    knots: [0, 1, 2],
    multiplicities: [degree + 1, 1, degree + 1],
  }
}

function curveResponse(curve, id) {
  return {
    ok: true,
    op: 'curve.create',
    id,
    kind: curve.kind,
    length: curve.length,
    bounds: curve.bounds,
    closed: curve.closed,
  }
}

function findCurve(request, op) {
  const curve = curves.get(request.id)
  if (curve === undefined) {
    fail(op, 'curve-not-found', `${String(request.id)} 不存在`)
    return undefined
  }
  return curve
}

function curveCreate(request) {
  const spec = request.spec
  if (!isRecord(spec)) return fail('curve.create', 'invalid-parameter', 'curve.create 需要 spec 对象')
  const kind = spec.kind
  let curve
  switch (kind) {
    case 'circle': {
      const center = vec3(spec.center)
      const normal = vec3(spec.normal)
      const radius = num(spec.radius)
      if (center === undefined || normal === undefined || radius === undefined || radius <= 0) {
        return fail('curve.create', 'invalid-parameter', 'circle 需要 center/normal 与正 radius')
      }
      const path = circlePath(center, normal, radius, 8)
      if (path === undefined) return fail('curve.create', 'invalid-parameter', 'circle 的 normal 不能为零向量')
      curve = { kind, length: 2 * Math.PI * radius, bounds: boundsOfPoints(path), closed: true, path, cp: null, radius }
      break
    }
    case 'arc': {
      const start = vec3(spec.start)
      const through = vec3(spec.through)
      const end = vec3(spec.end)
      if (start === undefined || through === undefined || end === undefined) {
        return fail('curve.create', 'invalid-parameter', 'arc 需要 start/through/end 三个点')
      }
      const path = [start, through, end]
      curve = {
        kind,
        length: distance(start, through) + distance(through, end),
        bounds: boundsOfPoints(path),
        closed: false,
        path,
        cp: null,
      }
      break
    }
    case 'ellipse': {
      const center = vec3(spec.center)
      const normal = vec3(spec.normal)
      const major = num(spec.majorRadius)
      const minor = num(spec.minorRadius)
      if (
        center === undefined ||
        normal === undefined ||
        major === undefined ||
        minor === undefined ||
        minor <= 0 ||
        major < minor
      ) {
        return fail('curve.create', 'invalid-parameter', 'ellipse 需要 majorRadius >= minorRadius > 0')
      }
      const path = ellipsePath(center, normal, major, minor, 8)
      if (path === undefined) return fail('curve.create', 'invalid-parameter', 'ellipse 的 normal 不能为零向量')
      curve = {
        kind,
        // 替身用粗略周长（Ramanujan 一阶），不代表侧车的参数积分。
        length: Math.PI * (3 * (major + minor) - Math.sqrt((3 * major + minor) * (major + 3 * minor))),
        bounds: boundsOfPoints(path),
        closed: true,
        path,
        cp: null,
      }
      break
    }
    case 'spline': {
      const fitPoints = Array.isArray(spec.fitPoints) ? spec.fitPoints.map((point) => vec3(point)) : undefined
      if (fitPoints === undefined || fitPoints.some((point) => point === undefined)) {
        return fail('curve.create', 'invalid-parameter', 'spline 的 fitPoints 必须是点数组')
      }
      const closed = spec.closed === true
      if (fitPoints.length < (closed ? 3 : 2)) {
        return fail('curve.create', 'invalid-parameter', `spline 需要至少 ${closed ? 3 : 2} 个拟合点`)
      }
      curve = {
        kind,
        length: polylineLength(fitPoints, closed),
        bounds: boundsOfPoints(fitPoints),
        closed,
        path: fitPoints,
        cp: controlPointsFromPoles(fitPoints),
      }
      break
    }
    default:
      return fail(
        'curve.create',
        'invalid-parameter',
        `不支持的 curve kind：${String(kind)}（支持 circle/arc/ellipse/spline）`,
      )
  }
  curveSequence += 1
  const id = `curve-${curveSequence}`
  curves.set(id, curve)
  send(curveResponse(curve, id))
}

function curveNurbsCreate(request) {
  const spec = request.spec
  if (!isRecord(spec)) return fail('curve.nurbs_create', 'invalid-parameter', '需要 spec 对象')
  const poles = Array.isArray(spec.poles) ? spec.poles.map((point) => vec3(point)) : undefined
  if (poles === undefined || poles.some((point) => point === undefined) || poles.length < 2) {
    return fail('curve.nurbs_create', 'invalid-parameter', 'poles 至少需要 2 个点')
  }
  const degree = num(spec.degree)
  if (degree === undefined || !Number.isInteger(degree) || degree < 1 || poles.length < degree + 1) {
    return fail('curve.nurbs_create', 'invalid-parameter', 'degree 必须是正整数且 poles.length >= degree+1')
  }
  curveSequence += 1
  const id = `curve-${curveSequence}`
  const weights = Array.isArray(spec.weights) ? spec.weights.map((weight) => num(weight)) : null
  const cp = {
    degree,
    rational: weights !== null && weights.every((weight) => weight !== undefined),
    periodic: spec.periodic === true,
    poles: poles.map((point) => [...point]),
    weights: weights === null ? null : weights,
    knots: Array.isArray(spec.knots) ? [...spec.knots] : [0, 1],
    multiplicities: Array.isArray(spec.multiplicities) ? [...spec.multiplicities] : [degree + 1, degree + 1],
  }
  const curve = {
    kind: 'nurbs',
    length: polylineLength(poles, false),
    bounds: boundsOfPoints(poles),
    closed: cp.periodic,
    path: poles,
    cp,
  }
  curves.set(id, curve)
  send({ ok: true, op: 'curve.nurbs_create', id, kind: 'nurbs', length: curve.length, bounds: curve.bounds, closed: curve.closed })
}

function curveControlPoints(request) {
  const curve = findCurve(request, 'curve.control_points')
  if (curve === undefined) return
  // 圆/弧/椭圆/段 → cp:null（它们没有自有控制点，不是错误）。
  send({ ok: true, op: 'curve.control_points', cp: curve.cp === null ? null : { ...curve.cp } })
}

function curveSetPoles(request) {
  const curve = findCurve(request, 'curve.set_poles')
  if (curve === undefined) return
  if (curve.cp === null) return fail('curve.set_poles', 'invalid-parameter', '该曲线没有自有控制点')
  if (!Array.isArray(request.edits)) return fail('curve.set_poles', 'invalid-parameter', '需要 edits 数组')
  for (const edit of request.edits) {
    if (!isRecord(edit) || !Number.isInteger(edit.index) || edit.index < 0) {
      return fail('curve.set_poles', 'invalid-parameter', 'edits[].index 必须是非负整数')
    }
    const point = vec3(edit.point)
    if (point === undefined || curve.cp.poles[edit.index] === undefined) {
      return fail('curve.set_poles', 'invalid-parameter', `edits 的 index ${String(edit.index)} 越界或 point 非法`)
    }
    curve.cp.poles[edit.index] = point
  }
  curve.bounds = boundsOfPoints(curve.cp.poles)
  send({ ...curveResponse(curve, request.id), op: 'curve.set_poles' })
}

function curveSetWeights(request) {
  const curve = findCurve(request, 'curve.set_weights')
  if (curve === undefined) return
  if (curve.cp === null || curve.cp.weights === null) {
    return fail('curve.set_weights', 'invalid-parameter', '非有理曲线没有可改的权值')
  }
  if (!Array.isArray(request.edits)) return fail('curve.set_weights', 'invalid-parameter', '需要 edits 数组')
  for (const edit of request.edits) {
    if (!isRecord(edit) || !Number.isInteger(edit.index) || edit.index < 0) {
      return fail('curve.set_weights', 'invalid-parameter', 'edits[].index 必须是非负整数')
    }
    const weight = num(edit.weight)
    if (weight === undefined || weight <= 0 || curve.cp.weights[edit.index] === undefined) {
      return fail('curve.set_weights', 'invalid-parameter', 'edits[].weight 必须为正数且 index 不越界')
    }
    curve.cp.weights[edit.index] = weight
  }
  send({ ...curveResponse(curve, request.id), op: 'curve.set_weights' })
}

function curveInsertKnot(request) {
  const curve = findCurve(request, 'curve.insert_knot')
  if (curve === undefined) return
  if (curve.cp === null) return fail('curve.insert_knot', 'invalid-parameter', '该曲线没有节点向量')
  const u = num(request.u)
  if (u === undefined) return fail('curve.insert_knot', 'invalid-parameter', 'u 必须是有限数')
  const times = request.times === undefined ? 1 : num(request.times)
  if (times === undefined || !Number.isInteger(times) || times < 1) {
    return fail('curve.insert_knot', 'invalid-parameter', 'times 必须是正整数')
  }
  // 结构上插一个节点 + 一个极点（几何不变不是替身的职责）。
  const position = curve.cp.knots.findIndex((knot) => knot >= u)
  const at = position === -1 ? curve.cp.knots.length : position
  if (curve.cp.knots[at] === u) {
    curve.cp.multiplicities[at] = (curve.cp.multiplicities[at] ?? 1) + times
  } else {
    curve.cp.knots.splice(at, 0, u)
    curve.cp.multiplicities.splice(at, 0, times)
  }
  curve.cp.poles.push([...curve.cp.poles[curve.cp.poles.length - 1]])
  send({
    ok: true,
    op: 'curve.insert_knot',
    cp: { ...curve.cp },
    info: {
      id: request.id,
      kind: curve.kind,
      length: curve.length,
      bounds: curve.bounds,
      closed: curve.closed,
    },
  })
}

function curveRemoveKnot(request) {
  const curve = findCurve(request, 'curve.remove_knot')
  if (curve === undefined) return
  if (curve.cp === null) return fail('curve.remove_knot', 'invalid-parameter', '该曲线没有节点向量')
  const index = num(request.index)
  if (index === undefined || !Number.isInteger(index) || index < 1 || index > curve.cp.knots.length) {
    return fail('curve.remove_knot', 'invalid-parameter', 'index 必须是 1..NbKnots 的整数')
  }
  const times = request.times === undefined ? 1 : num(request.times)
  if (times === undefined || !Number.isInteger(times) || times < 1) {
    return fail('curve.remove_knot', 'invalid-parameter', 'times 必须是正整数')
  }
  const position = index - 1
  const multiplicity = curve.cp.multiplicities[position] ?? 1
  if (index === 1 || index === curve.cp.knots.length) {
    return fail('curve.remove_knot', 'invalid-parameter', '首尾节点不能删除')
  }
  if (times > multiplicity) {
    return fail(
      'curve.remove_knot',
      'invalid-parameter',
      `times 超过节点重数 ${String(multiplicity)}`,
    )
  }
  // 结构上删节点 + 极点（保形不是替身的职责；真二进制走完整校验）。
  const remaining = multiplicity - times
  if (remaining === 0) {
    curve.cp.knots.splice(position, 1)
    curve.cp.multiplicities.splice(position, 1)
  } else {
    curve.cp.multiplicities[position] = remaining
  }
  curve.cp.poles.pop()
  send({
    ok: true,
    op: 'curve.remove_knot',
    cp: { ...curve.cp },
    info: {
      id: request.id,
      kind: curve.kind,
      length: curve.length,
      bounds: curve.bounds,
      closed: curve.closed,
    },
  })
}

function curveTessellate(request) {
  const curve = findCurve(request, 'curve.tessellate')
  if (curve === undefined) return
  const options = isRecord(request.options) ? request.options : {}
  const defaultSegments = curve.kind === 'arc' ? 32 : 64
  const segments = num(options.segments) ?? defaultSegments
  send({
    ok: true,
    op: 'curve.tessellate',
    points: samplePath(curve.path, segments, curve.closed),
    closed: curve.closed,
    length: curve.length,
  })
}

function curveProject(request) {
  const curve = findCurve(request, 'curve.project')
  if (curve === undefined) return
  const point = vec3(request.point)
  if (point === undefined) return fail('curve.project', 'invalid-parameter', 'point 必须是 [x,y,z]')
  const projected = pointOnPath(curve.path, 0.5, curve.closed)
  send({
    ok: true,
    op: 'curve.project',
    projection: { point: projected, distance: distance(point, projected), parameter: 0.5 },
  })
}

function curveIntersect(request) {
  const a = curves.get(request.a)
  if (a === undefined) return fail('curve.intersect', 'curve-not-found', `${String(request.a)} 不存在`)
  const b = curves.get(request.b)
  if (b === undefined) return fail('curve.intersect', 'curve-not-found', `${String(request.b)} 不存在`)
  if (a.path === b.path) {
    // 同一段区间重合：有限个点不能冒充求交结果。
    return fail('curve.intersect', 'operation-failed', '两条曲线在一段区间上重合，交集不是有限点集')
  }
  const point = pointOnPath(a.path, 0.25, a.closed)
  send({
    ok: true,
    op: 'curve.intersect',
    intersections: [{ point, parameterA: 0.25, parameterB: 0.75, separation: 1e-14 }],
  })
}

function curveDivide(request) {
  const curve = findCurve(request, 'curve.divide')
  if (curve === undefined) return
  const hasSegments = request.segments !== undefined
  const hasDistance = request.distance !== undefined
  if (hasSegments === hasDistance) {
    return fail('curve.divide', 'invalid-parameter', 'segments 与 distance 必须恰给一个')
  }
  let parameters = []
  let remainder = 0
  let echo
  if (hasSegments) {
    const segments = num(request.segments)
    if (segments === undefined || !Number.isInteger(segments) || segments < 2) {
      return fail('curve.divide', 'invalid-parameter', 'segments 必须是 >= 2 的整数')
    }
    echo = segments
    const start = curve.closed ? 0 : 1
    for (let index = start; index <= segments - 1; index += 1) parameters.push(index / segments)
  } else {
    const spacing = num(request.distance)
    if (spacing === undefined || spacing <= 0) {
      return fail('curve.divide', 'invalid-parameter', 'distance 必须是正数')
    }
    echo = spacing
    const count = Math.max(0, Math.ceil(curve.length / spacing) - 1)
    for (let index = 1; index <= count; index += 1) parameters.push((index * spacing) / curve.length)
    remainder = curve.length - count * spacing
  }
  send({
    ok: true,
    op: 'curve.divide',
    points: parameters.map((parameter) => ({
      point: pointOnPath(curve.path, parameter, curve.closed),
      parameter,
    })),
    segments: echo,
    length: curve.length,
    remainder,
    closed: curve.closed,
  })
}

function addCurveSegment(source, range) {
  curveSequence += 1
  const id = `curve-${curveSequence}`
  const [start, end] = range
  const coarse = samplePath(source.path, 16, source.closed)
  const sample = (t) => pointOnPath(source.path, start + (end - start) * t, source.closed)
  const segment = {
    kind: source.kind,
    length: source.length * (end - start),
    bounds: boundsOfPoints(coarse.length === 0 ? [source.path[0] ?? [0, 0, 0]] : coarse),
    closed: false,
    path: [sample(0), sample(0.5), sample(1)],
    cp: null,
  }
  curves.set(id, segment)
  return {
    id,
    kind: segment.kind,
    length: segment.length,
    bounds: segment.bounds,
    parameterRange: [start, end],
  }
}

function curveSplit(request) {
  const curve = findCurve(request, 'curve.split')
  if (curve === undefined) return
  if (!Array.isArray(request.parameters) || request.parameters.length === 0) {
    return fail('curve.split', 'invalid-parameter', 'parameters 至少需要一个分割参数')
  }
  let previous = 0
  const segments = []
  for (const parameter of request.parameters) {
    const value = num(parameter)
    if (value === undefined || value <= previous || value >= 1) {
      return fail('curve.split', 'invalid-parameter', 'parameters 必须严格升序且落在 (0,1)')
    }
    segments.push(addCurveSegment(curve, [previous, value]))
    previous = value
  }
  segments.push(addCurveSegment(curve, [previous, 1]))
  send({ ok: true, op: 'curve.split', segments })
}

function curveTrim(request) {
  const curve = findCurve(request, 'curve.trim')
  if (curve === undefined) return
  const start = num(request.start)
  const end = num(request.end)
  if (start === undefined || end === undefined || !(start < end) || start < 0 || end > 1) {
    return fail('curve.trim', 'invalid-parameter', 'start/end 必须满足 0 <= start < end <= 1')
  }
  send({ ok: true, op: 'curve.trim', segment: addCurveSegment(curve, [start, end]) })
}

function curveOffset(request) {
  const curve = findCurve(request, 'curve.offset')
  if (curve === undefined) return
  if (curve.kind === 'spline' || curve.kind === 'nurbs') {
    return fail('curve.offset', 'invalid-parameter', `curve.offset 不支持 ${curve.kind}（没有平面法向）`)
  }
  const distanceValue = num(request.distance)
  if (distanceValue === undefined) {
    return fail('curve.offset', 'invalid-parameter', 'distance 必须是有限数')
  }
  curveSequence += 1
  const id = `curve-${curveSequence}`
  const bounds = {
    min: curve.bounds.min.map((value) => value - Math.abs(distanceValue)),
    max: curve.bounds.max.map((value) => value + Math.abs(distanceValue)),
  }
  const length = Math.abs(curve.length + 2 * Math.PI * distanceValue)
  const offset = {
    kind: curve.kind,
    length,
    bounds,
    closed: curve.closed,
    path: curve.path,
    cp: null,
  }
  curves.set(id, offset)
  send(curveResponse(offset, id))
}

/**
 * 折线段的二维交点（`z` 线性插值；端点处相交不算自交）。
 *
 * 替身只做协议字段夹具：这里用折线近似代替 geom-rs 的自适应折线化 + BVH +
 * Newton 精化，自交点的**坐标/参数**只保证结构正确，不代表真实数值。
 */
function segmentCrossing(a, b, c, d) {
  const rx = b[0] - a[0]
  const ry = b[1] - a[1]
  const sx = d[0] - c[0]
  const sy = d[1] - c[1]
  const denominator = rx * sy - ry * sx
  if (Math.abs(denominator) < 1e-12) return undefined
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / denominator
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / denominator
  const epsilon = 1e-9
  if (t <= epsilon || t >= 1 - epsilon || u <= epsilon || u >= 1 - epsilon) return undefined
  const z = a[2] + t * (b[2] - a[2])
  return { point: [a[0] + t * rx, a[1] + t * ry, z], t, u }
}

/**
 * `curve.self_intersect`（协议 §12）：正常返回 0/1..N 个交点、0 点、未知 id。
 *
 * 真实数值由 `examples/bio-demo-web/src/solid-geom-kernel-self-intersect.integration.test.ts`
 * 在 geom-rs 二进制上覆盖；这里锁的是 `points[{point,parameterA,parameterB,transverse}]`
 * 的字段映射、`warnings` 透传与 `curve-not-found` / `invalid-parameter` /
 * `operation-failed` 的错误码翻译。模式 `self-intersect-failed` 专门产生后者。
 */
function curveSelfIntersect(request) {
  const curve = findCurve(request, 'curve.self_intersect')
  if (curve === undefined) return
  if (mode === 'self-intersect-failed') {
    return fail('curve.self_intersect', 'operation-failed', '替身：自交检测失败（用于锁错误码翻译）')
  }
  if (request.tolerance !== undefined) {
    const tolerance = num(request.tolerance)
    if (tolerance === undefined || tolerance <= 0) {
      return fail('curve.self_intersect', 'invalid-parameter', 'tolerance 必须是有限正数')
    }
  }
  const path = curve.path
  const segmentCount = curve.closed ? path.length : path.length - 1
  const points = []
  for (let first = 0; first < segmentCount; first += 1) {
    for (let second = first + 1; second < segmentCount; second += 1) {
      // 相邻段共端点；闭环时首段与末段也算相邻（接缝不算自交）。
      if (second === first + 1) continue
      if (curve.closed && first === 0 && second === segmentCount - 1) continue
      const hit = segmentCrossing(
        path[first],
        path[(first + 1) % path.length],
        path[second],
        path[(second + 1) % path.length],
      )
      if (hit === undefined) continue
      points.push({
        point: hit.point,
        parameterA: (first + hit.t) / segmentCount,
        parameterB: (second + hit.u) / segmentCount,
        transverse: true,
      })
    }
  }
  points.sort((left, right) => left.parameterA - right.parameterA)
  send({
    ok: true,
    op: 'curve.self_intersect',
    points,
    curves: [],
    warnings:
      points.length === 0 ? [] : ['替身：自交按折线近似检测（只锁协议字段，不代表 geom-rs 数值）'],
  })
}

function curveDispose(request) {
  const freed = curves.delete(request.id)
  send({ ok: true, op: 'curve.dispose', id: request.id, freed })
}

function parsePointList(value, minimum) {
  if (!Array.isArray(value) || value.length < minimum) return undefined
  const points = value.map((point) => vec3(point))
  return points.some((point) => point === undefined) ? undefined : points
}

function polygonArea(points) {
  // 3D 多边形面积：扇形三角面积之和（替身的粗算）。
  if (points.length < 3) return 0
  let area = 0
  for (let index = 1; index < points.length - 1; index += 1) {
    const ab = [points[index][0] - points[0][0], points[index][1] - points[0][1], points[index][2] - points[0][2]]
    const ac = [points[index + 1][0] - points[0][0], points[index + 1][1] - points[0][1], points[index + 1][2] - points[0][2]]
    const cross = crossVec(ab, ac)
    area += Math.hypot(cross[0], cross[1], cross[2]) / 2
  }
  return area
}

function surfaceCreate(request) {
  const spec = request.spec
  if (!isRecord(spec)) return fail('surface.create', 'invalid-parameter', 'surface.create 需要 spec 对象')
  const kind = spec.kind
  let surface
  switch (kind) {
    case 'planar': {
      const points = parsePointList(spec.points, 3)
      if (points === undefined) return fail('surface.create', 'invalid-parameter', 'planar 需要至少 3 个点')
      surface = { kind, area: polygonArea(points), bounds: boundsOfPoints(points), faceCount: 1 }
      break
    }
    case 'extrude': {
      const profile = parsePointList(spec.profile, 3)
      const vector = vec3(spec.vector)
      if (profile === undefined || vector === undefined) {
        return fail('surface.create', 'invalid-parameter', 'extrude 需要 profile 与 vector')
      }
      const top = profile.map((point) => [point[0] + vector[0], point[1] + vector[1], point[2] + vector[2]])
      surface = {
        kind,
        area: polygonArea(profile) * 2 + polylineLength(profile, true) * Math.hypot(vector[0], vector[1], vector[2]),
        bounds: boundsOfPoints([...profile, ...top]),
        faceCount: 6,
      }
      break
    }
    case 'revolve': {
      const profile = parsePointList(spec.profile, 2)
      if (profile === undefined) return fail('surface.create', 'invalid-parameter', 'revolve 需要 profile')
      surface = { kind, area: polylineLength(profile, false) * 2 * Math.PI, bounds: boundsOfPoints(profile), faceCount: 1 }
      break
    }
    case 'loft': {
      if (!Array.isArray(spec.sections) || spec.sections.length < 2) {
        return fail('surface.create', 'invalid-parameter', 'loft 至少需要 2 个截面')
      }
      const sections = spec.sections.map((section) => parsePointList(section, 2))
      if (sections.some((section) => section === undefined)) {
        return fail('surface.create', 'invalid-parameter', 'loft 的每个截面至少需要 2 个点')
      }
      const width = sections[0].length
      if (sections.some((section) => section.length !== width)) {
        return fail('surface.create', 'invalid-parameter', 'loft 各截面点数必须一致')
      }
      const all = sections.flat()
      surface = {
        kind,
        area: polylineLength(sections[0], false) * sections.length,
        bounds: boundsOfPoints(all),
        faceCount: sections.length - 1,
      }
      break
    }
    case 'sweep': {
      const profile = parsePointList(spec.profile, 3)
      const path = parsePointList(spec.path, 2)
      if (profile === undefined || path === undefined) {
        return fail('surface.create', 'invalid-parameter', 'sweep 需要 profile 与 path')
      }
      surface = {
        kind,
        area: polylineLength(profile, true) * polylineLength(path, false),
        bounds: boundsOfPoints([...profile, ...path]),
        faceCount: 1,
      }
      break
    }
    case 'patch': {
      if (!Array.isArray(spec.boundaries) || spec.boundaries.length < 2) {
        return fail('surface.create', 'invalid-parameter', 'patch 至少需要 2 条边界')
      }
      if (spec.boundaries.length > 4) {
        return fail('surface.create', 'invalid-parameter', 'patch 最多 4 条边界')
      }
      // 3–4 条边界：Coons 填充面。替身只回结构字段（kind/area/bounds/
      // faceCount）；真实数值由二进制集成测试覆盖。
      const boundaries = spec.boundaries.map((boundary) => parsePointList(boundary, 2))
      if (boundaries.some((boundary) => boundary === undefined)) {
        return fail('surface.create', 'invalid-parameter', 'patch 的每条边界至少需要 2 个点')
      }
      const all = boundaries.flat()
      if (spec.boundaries.length >= 3) {
        const ring = [
          boundaries[0][0],
          boundaries[0][boundaries[0].length - 1],
          boundaries[1][boundaries[1].length - 1],
          boundaries[boundaries.length - 1][0],
        ]
        surface = {
          kind,
          area: polygonArea(ring),
          bounds: boundsOfPoints(all),
          faceCount: 1,
        }
        break
      }
      surface = { kind, area: polygonArea(all), bounds: boundsOfPoints(all), faceCount: 1 }
      break
    }
    default:
      return fail(
        'surface.create',
        'unsupported-kind',
        `不支持的 surface kind：${String(kind)}（支持 planar/extrude/revolve/loft/sweep/patch）`,
      )
  }
  surfaceSequence += 1
  const id = `surface-${surfaceSequence}`
  surfaces.set(id, surface)
  send({ ok: true, op: 'surface.create', id, kind: surface.kind, area: surface.area, bounds: surface.bounds, faceCount: surface.faceCount })
}

function surfaceTessellate(request) {
  const surface = surfaces.get(request.id)
  if (surface === undefined) return fail('surface.tessellate', 'surface-not-found', `${String(request.id)} 不存在`)
  sendMesh('surface.tessellate', request, {
    positions: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ],
    normals: [
      [0, 0, 1],
      [0, 0, 1],
      [0, 0, 1],
      [0, 0, 1],
    ],
    indices: [
      [0, 1, 2],
      [0, 2, 3],
    ],
    faceOfTriangle: [0, 0],
    edges: [{ points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], faceIds: [0] }],
    faceCount: 1,
    seamCount: 0,
  })
}

function surfaceDispose(request) {
  const freed = surfaces.delete(request.id)
  send({ ok: true, op: 'surface.dispose', id: request.id, freed })
}

/** 网格化结果：线状 shape = 0 三角形 + edges 折线；face = 扇形三角化。 */
function tessellateShape(path, faceCount) {
  if (faceCount === 0) {
    return {
      positions: [],
      normals: [],
      indices: [],
      faceOfTriangle: [],
      edges: [{ points: path.map((point) => [...point]), faceIds: [] }],
      faceCount: 0,
    }
  }
  const indices = []
  for (let index = 1; index < path.length - 1; index += 1) indices.push([0, index, index + 1])
  return {
    positions: path.map((point) => [...point]),
    normals: path.map(() => [0, 0, 1]),
    indices,
    faceOfTriangle: indices.map(() => 0),
    edges: [{ points: [...path, path[0]].map((point) => [...point]), faceIds: [0] }],
    faceCount: 1,
  }
}

function buildShape(spec) {
  if (!isRecord(spec)) return { ok: false, code: 'invalid-parameter', message: 'shape spec 必须是对象' }
  const kind = spec.kind
  if (kind === 'vertex') {
    const point = vec3(spec.point)
    if (point === undefined) return { ok: false, code: 'invalid-parameter', message: 'vertex 需要 point' }
    return {
      ok: true,
      info: { kind, bounds: boundsOfPoints([point]), faceCount: 0 },
      tess: tessellateShape([point], 0),
    }
  }
  if (kind === 'edge') {
    const start = vec3(spec.start)
    const end = vec3(spec.end)
    if (start === undefined || end === undefined) {
      return { ok: false, code: 'invalid-parameter', message: 'edge 需要 start/end' }
    }
    return {
      ok: true,
      info: { kind, bounds: boundsOfPoints([start, end]), faceCount: 0, length: distance(start, end) },
      tess: tessellateShape([start, end], 0),
    }
  }
  if (kind === 'polyline') {
    const points = parsePointList(spec.points, 2)
    if (points === undefined) {
      return { ok: false, code: 'invalid-parameter', message: 'polyline 至少需要 2 个点' }
    }
    const closed = spec.closed === true
    const path = closed ? [...points, points[0]] : points
    return {
      ok: true,
      info: {
        kind,
        bounds: boundsOfPoints(points),
        faceCount: 0,
        length: polylineLength(points, closed),
      },
      tess: tessellateShape(path, 0),
    }
  }
  if (kind === 'face') {
    const points = parsePointList(spec.points, 3)
    if (points === undefined) {
      return { ok: false, code: 'invalid-parameter', message: 'face 至少需要 3 个点' }
    }
    return {
      ok: true,
      info: { kind, bounds: boundsOfPoints(points), faceCount: 1, area: polygonArea(points) },
      tess: tessellateShape(points, 1),
    }
  }
  return { ok: false, code: 'invalid-parameter', message: `不支持的 shape kind：${String(kind)}` }
}

function shapeCreate(request) {
  const built = buildShape(request.spec)
  if (!built.ok) return fail('shape.create', built.code, built.message)
  shapeSequence += 1
  const id = `shape-${shapeSequence}`
  shapes.set(id, { ...built.info, tess: built.tess })
  send({ ok: true, op: 'shape.create', id, ...built.info })
}

function shapeUpdate(request) {
  if (!shapes.has(request.id)) {
    return fail('shape.update', 'shape-not-found', `${String(request.id)} 不存在`)
  }
  const built = buildShape(request.spec)
  // 失败时不替换旧 shape：先校验再写入。
  if (!built.ok) return fail('shape.update', built.code, built.message)
  shapes.set(request.id, { ...built.info, tess: built.tess })
  send({ ok: true, op: 'shape.update', id: request.id, ...built.info })
}

function shapeTessellate(request) {
  const shape = shapes.get(request.id)
  if (shape === undefined) return fail('shape.tessellate', 'shape-not-found', `${String(request.id)} 不存在`)
  sendMesh('shape.tessellate', request, shape.tess)
}

function shapeDispose(request) {
  const freed = shapes.delete(request.id)
  send({ ok: true, op: 'shape.dispose', id: request.id, freed })
}

/* ───────────────────────── 射线（协议 §9，字段夹具） ───────────────────────── */

/**
 * 射线场景的**字段夹具**：只锁 `hit` 映射，不做真几何。
 *
 * 实体与 face 类 shape 都按轴对齐包围盒做 slab 求交（`face` 固定 0、法线固定
 * +Z），足够验证 `face → faceId`、`point/distance/normal` 透出与 `null`/错误码；
 * 线状 shape 按契约一律 `null`。真几何数值由
 * `examples/bio-demo-web/src/solid-geom-kernel-raycast.integration.test.ts`
 * 在真实 `geom-sidecar` 上覆盖。
 */
function readRayVector(value) {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((item) => typeof item === 'number' && Number.isFinite(item))
  ) {
    return undefined
  }
  return value
}

function raycastBounds(bounds, origin, direction) {
  const length = Math.hypot(direction[0], direction[1], direction[2])
  if (!Number.isFinite(length) || length <= 0) return null
  const unit = [direction[0] / length, direction[1] / length, direction[2] / length]
  let tMin = -Infinity
  let tMax = Infinity
  for (let axis = 0; axis < 3; axis += 1) {
    if (Math.abs(unit[axis]) <= 1e-12) {
      if (origin[axis] < bounds.min[axis] || origin[axis] > bounds.max[axis]) return null
      continue
    }
    let t1 = (bounds.min[axis] - origin[axis]) / unit[axis]
    let t2 = (bounds.max[axis] - origin[axis]) / unit[axis]
    if (t1 > t2) [t1, t2] = [t2, t1]
    tMin = Math.max(tMin, t1)
    tMax = Math.min(tMax, t2)
    if (tMin > tMax) return null
  }
  if (tMax < 0) return null
  const distance = tMin >= 0 ? tMin : tMax
  if (!Number.isFinite(distance) || distance < 0) return null
  return {
    face: 0,
    point: [
      origin[0] + unit[0] * distance,
      origin[1] + unit[1] * distance,
      origin[2] + unit[2] * distance,
    ],
    distance,
    normal: [0, 0, 1],
  }
}

/** 读并校验 origin/direction；零方向按协议回 invalid-parameter（不是 null）。 */
function rayParameters(request, op) {
  const origin = readRayVector(request.origin)
  const direction = readRayVector(request.direction)
  if (origin === undefined || direction === undefined) {
    fail(op, 'invalid-parameter', 'origin/direction 必须是长度 3 的有限数值数组')
    return undefined
  }
  const length = Math.hypot(direction[0], direction[1], direction[2])
  if (!Number.isFinite(length) || length <= 0) {
    fail(op, 'invalid-parameter', 'direction 不能是零向量或非有限向量')
    return undefined
  }
  return { origin, direction }
}

function bodyRaycast(request) {
  const body = bodies.get(request.id)
  if (body === undefined) {
    fail('body.raycast', 'body-not-found', `${String(request.id)} 不存在`)
    return
  }
  const ray = rayParameters(request, 'body.raycast')
  if (ray === undefined) return
  send({ ok: true, op: 'body.raycast', hit: raycastBounds(body.bounds, ray.origin, ray.direction) })
}

function shapeRaycast(request) {
  const shape = shapes.get(request.id)
  if (shape === undefined) {
    fail('shape.raycast', 'shape-not-found', `${String(request.id)} 不存在`)
    return
  }
  // 线状 shape 也先校验方向：零方向是参数错误（协议 §9），不是"没命中"。
  const ray = rayParameters(request, 'shape.raycast')
  if (ray === undefined) return
  if (shape.kind !== 'face') {
    send({ ok: true, op: 'shape.raycast', hit: null })
    return
  }
  send({ ok: true, op: 'shape.raycast', hit: raycastBounds(shape.bounds, ray.origin, ray.direction) })
}


/* ─────────────────── B-rep 编辑 / 快照（协议 §10、§11；字段夹具） ─────────────────── */

/**
 * `brep-N` 表。
 *
 * 几何数值只是**字段夹具**（与 body/curve/surface/shape 同口径）：这里锁的是
 * 适配层的字段映射、告警透出与错误码翻译，不是 geom-rs 的几何正确性。
 *
 * @type {Map<string,{kind:string,bounds:{min:number[],max:number[]},area:number,volume?:number,faceCount:number,edgeCount:number,vertexCount:number,solid:boolean}>}
 */
const breps = new Map()
let brepSequence = 0

/** 按命名空间找快照/编辑源；找不到返回 undefined（调用方再按前缀给错误码）。 */
function brepSourceOf(id) {
  const body = bodies.get(id)
  if (body !== undefined) {
    return {
      namespace: 'body',
      kind: body.kind,
      bounds: body.bounds,
      area: body.area,
      volume: body.volume,
      faceCount: 6,
      edgeCount: 12,
      vertexCount: 8,
      solid: true,
    }
  }
  const surface = surfaces.get(id)
  if (surface !== undefined) {
    return {
      namespace: 'surface',
      kind: surface.kind,
      bounds: surface.bounds,
      area: surface.area,
      faceCount: surface.faceCount,
      edgeCount: 4,
      vertexCount: 4,
      solid: false,
    }
  }
  const shape = shapes.get(id)
  if (shape !== undefined) {
    return {
      namespace: 'shape',
      kind: shape.kind,
      bounds: shape.bounds,
      area: shape.area ?? 1,
      faceCount: shape.faceCount,
      edgeCount: shape.faceCount === 0 ? 1 : 4,
      vertexCount: shape.faceCount === 0 ? 2 : 4,
      solid: false,
    }
  }
  const brep = breps.get(id)
  if (brep !== undefined) return { namespace: 'brep', ...brep }
  return undefined
}

/** 源不存在：按 id 前缀回对应命名空间的 not-found（与 sidecar 一致）。 */
function brepSourceMissing(op, id) {
  if (id.startsWith('surface-')) return fail(op, 'surface-not-found', `${id} 不存在`)
  if (id.startsWith('shape-')) return fail(op, 'shape-not-found', `${id} 不存在`)
  if (id.startsWith('brep-')) return fail(op, 'brep-not-found', `${id} 不存在`)
  return fail(op, 'body-not-found', `${id} 不存在`)
}

function newBrep(fields) {
  brepSequence += 1
  const id = `brep-${brepSequence}`
  breps.set(id, { ...fields })
  return id
}

function brepResponse(op, id, brep, extra = {}) {
  const response = {
    ok: true,
    op,
    id,
    kind: brep.kind,
    area: brep.area,
    bounds: brep.bounds,
    faceCount: brep.faceCount,
    valid: true,
    ...(brep.volume === undefined ? {} : { volume: brep.volume }),
    ...extra,
  }
  send(response)
}

/** `brep.apply`：6 个 kind 的字段校验 + 结果夹具。 */
function brepApply(request) {
  const id = request.id
  if (typeof id !== 'string' || id === '') {
    return fail('brep.apply', 'invalid-parameter', 'brep.apply 需要非空字符串 id')
  }
  const source = brepSourceOf(id)
  if (source === undefined) return brepSourceMissing('brep.apply', id)
  if (source.faceCount === 0) {
    return fail('brep.apply', 'invalid-parameter', '线状 shape（vertex/edge/polyline）没有面，不能做 B-rep 编辑')
  }
  const kind = request.kind
  switch (kind) {
    case 'fillet': {
      if (!(num(request.radius) > 0)) {
        return fail('brep.apply', 'invalid-parameter', 'radius 必须是有限正数')
      }
      const result = newBrep({
        kind,
        bounds: source.bounds,
        area: source.area * 0.99,
        ...(source.volume === undefined ? {} : { volume: source.volume * 0.99 }),
        faceCount: source.faceCount + 4,
        edgeCount: source.edgeCount + 8,
        vertexCount: source.vertexCount,
        solid: source.solid,
      })
      // 真实 sidecar 在"全部边"退化为极大不相邻边集时同时给 note + 计数。
      return brepResponse('brep.apply', result, breps.get(result), {
        requestedEdges: source.edgeCount,
        filletedEdges: 4,
        note: 'geom 的圆角只支持互不相邻的边；全部边需要角部混合（未实现），本次只对极大不相邻边集倒圆角',
      })
    }
    case 'chamfer': {
      if (!(num(request.distance) > 0)) {
        return fail('brep.apply', 'invalid-parameter', 'distance 必须是有限正数')
      }
      const result = newBrep({
        kind,
        bounds: source.bounds,
        area: source.area * 0.98,
        ...(source.volume === undefined ? {} : { volume: source.volume * 0.98 }),
        faceCount: source.faceCount + 4,
        edgeCount: source.edgeCount + 8,
        vertexCount: source.vertexCount,
        solid: source.solid,
      })
      // 刻意**不给 note**：覆盖适配层由 requestedEdges !== filletedEdges 派生
      // 告警的分支（真实 sidecar 两种都会给；这里只锁适配层口径）。
      return brepResponse('brep.apply', result, breps.get(result), {
        requestedEdges: source.edgeCount,
        filletedEdges: 4,
      })
    }
    case 'shell': {
      const thickness = num(request.thickness)
      if (thickness === undefined || thickness === 0) {
        return fail('brep.apply', 'invalid-parameter', 'thickness 必须是非零有限数')
      }
      if (request.faceIds !== undefined) {
        if (!Array.isArray(request.faceIds) || request.faceIds.length === 0) {
          return fail('brep.apply', 'invalid-parameter', 'faceIds 必须是非空面号数组')
        }
        const seen = new Set()
        for (const face of request.faceIds) {
          if (!Number.isInteger(face) || face < 0 || face >= source.faceCount) {
            return fail('brep.apply', 'invalid-parameter', `faceIds 含非法面号 ${String(face)}`)
          }
          if (seen.has(face)) return fail('brep.apply', 'invalid-parameter', 'faceIds 不能重复')
          seen.add(face)
        }
      }
      const result = newBrep({
        kind,
        bounds: source.bounds,
        area: source.area,
        volume: Math.abs(source.volume ?? source.area) * Math.abs(thickness),
        faceCount: source.faceCount + 2,
        edgeCount: source.edgeCount + 4,
        vertexCount: source.vertexCount,
        solid: true,
      })
      return brepResponse('brep.apply', result, breps.get(result))
    }
    case 'offset': {
      const distance = num(request.distance)
      if (distance === undefined || distance === 0) {
        return fail('brep.apply', 'invalid-parameter', 'distance 必须是有限非零数')
      }
      const result = newBrep({
        kind,
        bounds: source.bounds,
        area: source.area * 1.01,
        ...(source.volume === undefined ? {} : { volume: source.volume * 1.01 }),
        faceCount: source.faceCount,
        edgeCount: source.edgeCount,
        vertexCount: source.vertexCount,
        solid: source.solid,
      })
      return brepResponse('brep.apply', result, breps.get(result))
    }
    case 'thicken': {
      if (!(num(request.thickness) > 0)) {
        return fail('brep.apply', 'invalid-parameter', 'thickness 必须是有限正数')
      }
      const result = newBrep({
        kind,
        bounds: source.bounds,
        area: source.area,
        volume: source.area * request.thickness,
        faceCount: source.faceCount + 2,
        edgeCount: source.edgeCount + 4,
        vertexCount: source.vertexCount,
        solid: true,
      })
      return brepResponse('brep.apply', result, breps.get(result))
    }
    case 'section':
      // 与真实 sidecar 相同的语义拒绝：unsupported-kind（会话层映射 503）。
      return fail(
        'brep.apply',
        'unsupported-kind',
        'bio 的 section 是两实体交线，geom 的 section 是实体×平面→截面面片，语义不同；geom 后端不冒充支持（请改用 body 布尔或其它后端）',
      )
    default:
      return fail(
        'brep.apply',
        'unsupported-kind',
        `不支持的 brep.apply kind：${String(kind)}（支持 fillet/chamfer/shell/offset/thicken/section）`,
      )
  }
}

/** `brep.section`：两实体交线（边-only Brep）。 */
function brepSection(request) {
  const a = request.a
  const b = request.b
  if (typeof a !== 'string' || a === '') {
    return fail('brep.section', 'invalid-parameter', 'brep.section 需要非空字符串 a')
  }
  if (typeof b !== 'string' || b === '') {
    return fail('brep.section', 'invalid-parameter', 'brep.section 需要非空字符串 b')
  }
  const first = bodies.get(a)
  if (first === undefined) return fail('brep.section', 'body-not-found', `body ${a} 不存在`)
  const second = bodies.get(b)
  if (second === undefined) return fail('brep.section', 'body-not-found', `body ${b} 不存在`)
  const id = newBrep({
    kind: 'section',
    area: 0,
    bounds: first.bounds,
    faceCount: 0,
  })
  brepResponse('brep.section', id, breps.get(id), { edgeCount: 1, curveCount: 1 })
}

function brepSew(request) {
  const surfacesIn = request.surfaces
  if (!Array.isArray(surfacesIn) || surfacesIn.length < 2) {
    return fail('brep.sew', 'invalid-parameter', 'brep.sew 需要至少 2 个 surface-N')
  }
  const seen = new Set()
  let bounds
  let area = 0
  let faceCount = 0
  for (const id of surfacesIn) {
    if (typeof id !== 'string' || id === '') {
      return fail('brep.sew', 'invalid-parameter', 'surfaces 的每一项都必须是非空字符串')
    }
    if (seen.has(id)) return fail('brep.sew', 'invalid-parameter', `surfaces 重复指定了 ${id}`)
    seen.add(id)
    const source = brepSourceOf(id)
    if (source === undefined) return brepSourceMissing('brep.sew', id)
    bounds = bounds === undefined ? source.bounds : mergeBounds(bounds, source.bounds)
    area += source.area
    faceCount += source.faceCount
  }
  if (request.tolerance !== undefined) {
    const tolerance = num(request.tolerance)
    if (tolerance === undefined || tolerance <= 0) {
      return fail('brep.sew', 'invalid-parameter', 'tolerance 必须是有限正数')
    }
  }
  const result = newBrep({
    kind: 'sew',
    bounds,
    area,
    faceCount,
    edgeCount: faceCount * 2,
    vertexCount: faceCount + 2,
    solid: false,
  })
  // 格式面（planar/extrude/…）都是开放输入：替身与真实 sidecar 一样退化为
  // 复合体（sewn:false + note），适配层必须把它变成 warnings。
  return brepResponse('brep.sew', result, breps.get(result), {
    sourceCount: surfacesIn.length,
    sewn: false,
    note: 'geom 的 sew_faces 只接受水密结果；开放输入以复合体返回（共享边不焊接），faceCount/valid 如实报告',
  })
}

/** 读 3 元数组（平面原点/法向/边界点用）。 */
function brepVec3(value) {
  return Array.isArray(value) && value.length === 3 && value.every((item) => num(item) !== undefined)
    ? value
    : undefined
}

function brepTrim(request) {
  const id = request.surface ?? request.id ?? request.source
  if (typeof id !== 'string' || id === '') {
    return fail('brep.trim', 'invalid-parameter', 'brep.trim 需要 surface 字段')
  }
  const source = brepSourceOf(id)
  if (source === undefined) return brepSourceMissing('brep.trim', id)
  const plane = request.plane
  if (plane === null || typeof plane !== 'object' || Array.isArray(plane)) {
    return fail('brep.trim', 'invalid-parameter', 'brep.trim 需要 plane 对象')
  }
  const origin = brepVec3(plane.origin)
  const normal = brepVec3(plane.normal)
  if (origin === undefined) return fail('brep.trim', 'invalid-parameter', 'plane.origin 必须是 [x,y,z]')
  if (normal === undefined) return fail('brep.trim', 'invalid-parameter', 'plane.normal 必须是 [x,y,z]')
  if (Math.hypot(normal[0], normal[1], normal[2]) === 0) {
    return fail('brep.trim', 'invalid-parameter', 'plane.normal 不能是零向量')
  }
  if (plane.keepSide !== 'positive' && plane.keepSide !== 'negative') {
    return fail('brep.trim', 'invalid-parameter', 'plane.keepSide 必须是 positive|negative')
  }
  const result = newBrep({
    kind: 'trim',
    bounds: source.bounds,
    area: source.area / 2,
    ...(source.volume === undefined ? {} : { volume: source.volume / 2 }),
    faceCount: source.faceCount,
    edgeCount: source.edgeCount,
    vertexCount: source.vertexCount,
    solid: source.solid,
  })
  return brepResponse('brep.trim', result, breps.get(result))
}

function brepTrimByCurves(request) {
  const id = request.surface ?? request.id ?? request.source
  if (typeof id !== 'string' || id === '') {
    return fail('brep.trim_by_curves', 'invalid-parameter', 'brep.trim_by_curves 需要 surface 字段')
  }
  const source = brepSourceOf(id)
  if (source === undefined) return brepSourceMissing('brep.trim_by_curves', id)
  if (!Array.isArray(request.cutters) || request.cutters.length === 0) {
    return fail('brep.trim_by_curves', 'invalid-parameter', 'cutters 必须是非空边界数组')
  }
  for (const [index, cutter] of request.cutters.entries()) {
    if (cutter === null || typeof cutter !== 'object' || !Array.isArray(cutter.points) || cutter.points.length < 3) {
      return fail('brep.trim_by_curves', 'invalid-parameter', `cutters[${index}].points 至少需要 3 个点`)
    }
    for (const point of cutter.points) {
      if (brepVec3(point) === undefined) {
        return fail('brep.trim_by_curves', 'invalid-parameter', `cutters[${index}].points 含非法点`)
      }
    }
  }
  if (request.keep !== 'inside' && request.keep !== 'outside') {
    return fail('brep.trim_by_curves', 'invalid-parameter', "keep 必须是 'inside' 或 'outside'")
  }
  const result = newBrep({
    kind: 'trim',
    bounds: source.bounds,
    area: source.area / 2,
    ...(source.volume === undefined ? {} : { volume: source.volume / 2 }),
    faceCount: source.faceCount,
    edgeCount: source.edgeCount,
    vertexCount: source.vertexCount,
    solid: source.solid,
  })
  return brepResponse('brep.trim_by_curves', result, breps.get(result))
}

/** 链步骤的字段检查（与 sidecar 的栈语义一致：弹/压数量决定可重放性）。 */
function brepChain(request) {
  if (!Array.isArray(request.steps) || request.steps.length === 0) {
    return fail('brep.chain', 'invalid-parameter', 'brep.chain 的 steps 不能为空')
  }
  let depth = 0
  let lastKind = 'surface'
  for (const [index, step] of request.steps.entries()) {
    if (step === null || typeof step !== 'object' || Array.isArray(step)) {
      return fail('brep.chain', 'invalid-parameter', `steps[${index}] 必须是对象`)
    }
    switch (step.type) {
      case 'surface': {
        if (step.spec === null || typeof step.spec !== 'object' || Array.isArray(step.spec)) {
          return fail('brep.chain', 'invalid-parameter', `steps[${index}] 需要 spec 对象`)
        }
        depth += 1
        break
      }
      case 'brep': {
        if (step.codec !== 'geom-brep@1' && step.codec !== 'geom-brep@2') {
          return fail('brep.chain', 'invalid-parameter', `steps[${index}].codec 不是 geom-brep@2 或 geom-brep@1`)
        }
        const hasBase64 = typeof step.dataBase64 === 'string' && step.dataBase64 !== ''
        const hasStr = typeof step.data === 'string' && step.data !== ''
        const hasObj = isRecord(step.data)
        if (!hasBase64 && !hasStr && !hasObj) {
          return fail('brep.chain', 'invalid-parameter', `steps[${index}] 需要非空 data 或 dataBase64`)
        }
        if (depth !== 0) {
          return fail('brep.chain', 'invalid-parameter', `steps[${index}] 的 brep 底步骤必须出现在链首`)
        }
        depth += 1
        break
      }
      case 'trim': {
        if (depth < 1) return fail('brep.chain', 'invalid-parameter', `steps[${index}] 前没有可用结果`)
        if (!Array.isArray(step.cutters) || step.cutters.length === 0) {
          return fail('brep.chain', 'invalid-parameter', `steps[${index}].cutters 必须是非空数组`)
        }
        if (step.keep !== 'inside' && step.keep !== 'outside') {
          return fail('brep.chain', 'invalid-parameter', `steps[${index}].keep 非法`)
        }
        break
      }
      case 'sew': {
        const count = num(step.sourceCount)
        if (count === undefined || !Number.isInteger(count) || count < 1) {
          return fail('brep.chain', 'invalid-parameter', `steps[${index}].sourceCount 必须是正整数`)
        }
        if (depth < count) {
          return fail('brep.chain', 'invalid-parameter', `steps[${index}].sourceCount 超过当前栈深度`)
        }
        depth = depth - count + 1
        break
      }
      case 'offset': {
        if (depth < 1) return fail('brep.chain', 'invalid-parameter', `steps[${index}] 前没有可用结果`)
        if (num(step.distance) === undefined) {
          return fail('brep.chain', 'invalid-parameter', `steps[${index}].distance 必须是有限数`)
        }
        break
      }
      case 'shell': {
        if (depth < 1) return fail('brep.chain', 'invalid-parameter', `steps[${index}] 前没有可用结果`)
        if (!(num(step.thickness) > 0)) {
          return fail('brep.chain', 'invalid-parameter', `steps[${index}].thickness 必须大于 0`)
        }
        break
      }
      case 'flip': {
        if (depth < 1) return fail('brep.chain', 'invalid-parameter', `steps[${index}] 前没有可用结果`)
        break
      }
      default:
        return fail('brep.chain', 'unsupported-kind', `steps[${index}] 的链步骤类型 ${String(step.type)} 不受支持`)
    }
    lastKind = step.type
  }
  if (depth !== 1) {
    return fail('brep.chain', 'invalid-parameter', `链执行完栈内应恰好剩 1 个结果，实际 ${depth} 个`)
  }
  if (lastKind === 'surface' || lastKind === 'brep') {
    return fail('brep.chain', 'invalid-parameter', '链尾必须是 trim/sew/offset/shell/flip 结果')
  }
  const resultKind = lastKind === 'trim' ? 'trim' : lastKind
  const result = newBrep({
    kind: resultKind,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    area: 1,
    volume: 1,
    faceCount: 6,
    edgeCount: 12,
    vertexCount: 8,
    solid: true,
  })
  return brepResponse('brep.chain', result, breps.get(result))
}

function brepTessellate(request) {
  const brep = breps.get(request.id)
  if (brep === undefined) {
    return fail('brep.tessellate', 'brep-not-found', `${String(request.id)} 不存在`)
  }
  sendMesh('brep.tessellate', request, {
    id: request.id,
    positions: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ],
    normals: [
      [0, 0, 1],
      [0, 0, 1],
      [0, 0, 1],
      [0, 0, 1],
    ],
    indices: [
      [0, 1, 2],
      [0, 2, 3],
    ],
    faceOfTriangle: [0, 0],
    edges: [{ points: [[0, 0, 0], [1, 0, 0]], faceIds: [0] }],
    faceCount: brep.faceCount,
    seamCount: 0,
  })
}

function brepDispose(request) {
  const freed = breps.delete(request.id)
  send({ ok: true, op: 'brep.dispose', id: request.id, freed })
}

/** 快照响应的公共字段（`brep.capture` / `brep.capture_faces`）。 */
function brepSnapshotResponse(op, snapshot) {
  send({ ok: true, op, ...snapshot })
}

function snapshotOfSource(source) {
  const faceAreas = Array.from({ length: source.faceCount }, () => source.area / source.faceCount)
  const faceTriangleCounts = Array.from({ length: source.faceCount }, () => 2)
  return {
    codec: 'geom-brep@2',
    data: {
      kind: source.kind,
      bounds: source.bounds,
      area: source.area,
      ...(source.volume === undefined ? {} : { volume: source.volume }),
      faceCount: source.faceCount,
      edgeCount: source.edgeCount,
      vertexCount: source.vertexCount,
      solid: source.solid,
    },
    topology: {
      solid: source.solid,
      faceAreas,
      faceTriangleCounts,
      edges: [{ points: [[0, 0, 0], [1, 0, 0]], faceIndices: [0] }],
    },
    area: source.area,
    bounds: source.bounds,
    valid: true,
    faceCount: source.faceCount,
    edgeCount: source.edgeCount,
    vertexCount: source.vertexCount,
  }
}

function brepCapture(request) {
  const id = request.id
  if (typeof id !== 'string' || id === '') {
    return fail('brep.capture', 'invalid-parameter', 'brep.capture 需要非空字符串 id')
  }
  const source = brepSourceOf(id)
  if (source === undefined) return brepSourceMissing('brep.capture', id)
  return brepSnapshotResponse('brep.capture', snapshotOfSource(source))
}

function brepCaptureFaces(request) {
  const id = request.id
  if (typeof id !== 'string' || id === '') {
    return fail('brep.capture_faces', 'invalid-parameter', 'brep.capture_faces 需要非空字符串 id')
  }
  const source = brepSourceOf(id)
  if (source === undefined) return brepSourceMissing('brep.capture_faces', id)
  if (!Array.isArray(request.faces) || request.faces.length === 0) {
    return fail('brep.capture_faces', 'invalid-parameter', 'faces 不能为空')
  }
  const seen = new Set()
  for (const face of request.faces) {
    if (!Number.isInteger(face) || face < 0 || face >= source.faceCount) {
      return fail('brep.capture_faces', 'invalid-parameter', `faces 含越界/非法面号 ${String(face)}`)
    }
    if (seen.has(face)) return fail('brep.capture_faces', 'invalid-parameter', 'faces 不能重复')
    seen.add(face)
  }
  const selected = {
    ...source,
    kind: `${source.kind}-faces`,
    faceCount: request.faces.length,
    edgeCount: request.faces.length * 2,
    vertexCount: request.faces.length * 2,
    solid: false,
  }
  return brepSnapshotResponse('brep.capture_faces', snapshotOfSource(selected))
}

function brepRestore(request) {
  const codec = request.codec
  if (typeof codec !== 'string') {
    return fail('brep.restore', 'invalid-parameter', 'brep.restore 需要字符串字段 codec')
  }
  if (codec !== 'geom-brep@1' && codec !== 'geom-brep@2') {
    return fail('brep.restore', 'unsupported-codec', `codec=${codec} 不是本后端能读的 geom-brep@2 / geom-brep@1`)
  }
  let parsed
  if (isRecord(request.data)) {
    parsed = request.data
  } else {
    const raw =
      typeof request.data === 'string' && request.data !== ''
        ? request.data
        : typeof request.dataBase64 === 'string' && request.dataBase64 !== ''
          ? Buffer.from(request.dataBase64, 'base64').toString('utf8')
          : undefined
    if (raw === undefined) {
      return fail('brep.restore', 'invalid-payload', 'data 必须是 JSON 对象或非空字符串')
    }
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      return fail('brep.restore', 'invalid-payload', `JSON 损坏：${error.message}`)
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fail('brep.restore', 'invalid-payload', 'payload 必须是对象')
  }
  if (!Number.isInteger(parsed.faceCount) || parsed.faceCount < 0) {
    return fail('brep.restore', 'invalid-payload', 'payload.faceCount 必须是非负整数')
  }
  if (parsed.bounds === null || typeof parsed.bounds !== 'object' || brepVec3(parsed.bounds.min) === undefined || brepVec3(parsed.bounds.max) === undefined) {
    return fail('brep.restore', 'invalid-payload', 'payload.bounds 非法')
  }
  if (num(parsed.area) === undefined) {
    return fail('brep.restore', 'invalid-payload', 'payload.area 必须是有限数')
  }
  const id = newBrep({
    kind: 'polysurface',
    bounds: parsed.bounds,
    area: parsed.area,
    ...(num(parsed.volume) === undefined ? {} : { volume: parsed.volume }),
    faceCount: parsed.faceCount,
    edgeCount: Number.isInteger(parsed.edgeCount) ? parsed.edgeCount : parsed.faceCount * 2,
    vertexCount: Number.isInteger(parsed.vertexCount) ? parsed.vertexCount : parsed.faceCount * 2,
    solid: parsed.solid === true,
  })
  const brep = breps.get(id)
  send({
    ok: true,
    op: 'brep.restore',
    id,
    kind: 'polysurface',
    area: brep.area,
    bounds: brep.bounds,
    faceCount: brep.faceCount,
    valid: true,
  })
}

function handle(request) {
  if (request === null || typeof request !== 'object' || Array.isArray(request)) {
    fail('', 'invalid-parameter', '请求必须是 JSON 对象')
    return
  }
  const op = request.op
  if (mode === 'hang') return
  if (mode === 'crash-on-op') {
    process.exit(3)
  }
  if (mode === 'bad-json') {
    process.stdout.write('{这不是 JSON\n')
    return
  }
  if (op === 'union' || op === 'intersection' || op === 'difference') {
    boolean(request, op)
    return
  }
  switch (op) {
    case 'status':
      send({
        ok: true,
        op: 'status',
        bodies: bodies.size,
        curves: curves.size,
        surfaces: surfaces.size,
        shapes: shapes.size,
        breps: breps.size,
        version: '0.0.0-test',
      })
      return
    case 'create':
      create(request)
      return
    case 'boolean': {
      const name = request.booleanOp ?? request.boolean ?? request.bool ?? request.kind
      if (!['union', 'intersection', 'difference'].includes(name)) {
        fail('boolean', 'invalid-parameter', 'boolean 请求需要 union/intersection/difference')
        return
      }
      boolean(request, name)
      return
    }
    case 'transform':
      transform(request)
      return
    case 'tessellate':
      tessellate(request)
      return
    case 'query':
      query(request)
      return
    case 'curve.create':
      curveCreate(request)
      return
    case 'curve.nurbs_create':
      curveNurbsCreate(request)
      return
    case 'curve.control_points':
      curveControlPoints(request)
      return
    case 'curve.set_poles':
      curveSetPoles(request)
      return
    case 'curve.set_weights':
      curveSetWeights(request)
      return
    case 'curve.insert_knot':
      curveInsertKnot(request)
      return
    case 'curve.remove_knot':
      curveRemoveKnot(request)
      return
    case 'curve.tessellate':
      curveTessellate(request)
      return
    case 'curve.project':
      curveProject(request)
      return
    case 'curve.intersect':
      curveIntersect(request)
      return
    case 'curve.divide':
      curveDivide(request)
      return
    case 'curve.split':
      curveSplit(request)
      return
    case 'curve.trim':
      curveTrim(request)
      return
    case 'curve.offset':
      curveOffset(request)
      return
    case 'curve.self_intersect':
      curveSelfIntersect(request)
      return
    case 'curve.dispose':
      curveDispose(request)
      return
    case 'surface.create':
      surfaceCreate(request)
      return
    case 'surface.tessellate':
      surfaceTessellate(request)
      return
    case 'surface.dispose':
      surfaceDispose(request)
      return
    case 'shape.create':
      shapeCreate(request)
      return
    case 'shape.update':
      shapeUpdate(request)
      return
    case 'shape.tessellate':
      shapeTessellate(request)
      return
    case 'shape.raycast':
      shapeRaycast(request)
      return
    case 'shape.dispose':
      shapeDispose(request)
      return
    case 'body.raycast':
      bodyRaycast(request)
      return
    case 'brep.section':
      brepSection(request)
      return
    case 'brep.apply':
      brepApply(request)
      return
    case 'brep.sew':
      brepSew(request)
      return
    case 'brep.trim':
      brepTrim(request)
      return
    case 'brep.trim_by_curves':
      brepTrimByCurves(request)
      return
    case 'brep.chain':
      brepChain(request)
      return
    case 'brep.capture':
      brepCapture(request)
      return
    case 'brep.capture_faces':
      brepCaptureFaces(request)
      return
    case 'brep.restore':
      brepRestore(request)
      return
    case 'brep.tessellate':
      brepTessellate(request)
      return
    case 'brep.dispose':
      brepDispose(request)
      return
    case 'dispose': {
      const freed = bodies.delete(request.id)
      send({ ok: true, op: 'dispose', id: request.id, freed })
      return
    }
    case 'close':
      send({ ok: true, op: 'close' })
      process.exit(0)
      return
    default:
      fail(String(op), 'invalid-parameter', `未知 op：${String(op)}`)
  }
}

const reader = createInterface({ input: process.stdin })
reader.on('line', (line) => {
  const trimmed = line.trim()
  if (trimmed === '') return
  let value
  try {
    value = JSON.parse(trimmed)
  } catch (error) {
    fail('', 'invalid-parameter', `第 N 行不是合法 JSON：${error.message}`)
    return
  }
  handle(value)
})
reader.on('close', () => {
  process.exit(0)
})
