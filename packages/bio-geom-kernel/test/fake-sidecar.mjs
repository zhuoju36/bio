#!/usr/bin/env node
/**
 * 测试替身：一个**不依赖 geom-rs** 的 `geom-sidecar --model`，按 NDJSON 协议应答。
 *
 * 用途：`bio-geom-kernel` 的传输层 / 适配层测试必须能在没有 Rust 二进制的机器
 * 上跑（CI / 开发机）；真机几何数值由 `examples/bio-demo-web/src/
 * solid-geom-kernel.integration.test.ts` 在二进制存在时覆盖——两者不互相替代：
 * 这里锁"进程边界 + 字段映射"，真机锁几何数值。
 *
 * 用法：node fake-sidecar.mjs [normal|hang|bad-json|exit-immediately|crash-on-op]
 *
 * 几何只做**轴对齐盒子**的解析计算（体积/包围盒），足够验证建体→布尔→查询→
 * 网格→释放的映射；圆柱/圆锥/环面的体积按解析公式给出，包围盒只保证有限。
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

function tessellate(request) {
  const body = bodies.get(request.id)
  if (body === undefined) return fail('tessellate', 'body-not-found', `${String(request.id)} 不存在`)
  send({
    ok: true,
    op: 'tessellate',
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
      send({ ok: true, op: 'status', bodies: bodies.size, version: '0.0.0-test' })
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
