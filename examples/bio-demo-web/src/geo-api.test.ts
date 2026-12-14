/**
 * `/api/geo/*` 的**契约测试**（P169 M1a）。
 *
 * 锁的是用户与 HTTP 共同依赖的决策点，而不是行覆盖率：
 *  - 四种几何对象按契约字段创建，id 前缀与计数器稳定；
 *  - 非法 body 一律 400 且零写入，未知 id 404，被引用删除 409 带 referrers；
 *  - 一次写操作 = 一条撤销，undo/redo 恢复坐标而不是"反向操作"；
 *  - 保存原子写（目录里不留 .tmp），打开恢复 id/计数器/引用并清历史；
 *  - 打开失败（文件不存在 / 坏 JSON / 校验不过）的分支各自给对错误码。
 *
 * 服务面用真 `GeoStore`（撤销语义就是生产用的那份）；每个测试用 `mkdtempSync`
 * 独立目录，保存/打开走真文件系统。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import {
  circleToNurbs,
  curveEndpoints,
  curveLength,
  classifyNurbsCurve,
  decodeMeshDef,
  ellipseToNurbs,
  encodeMesh,
  findGeoObject,
  lineToNurbs,
  meshBounds,
  meshVolume,
  planeBasis,
  resolveAnnotation,
  resolvePoint,
  sampleCurve,
  serializeArchDocument,
  splineToNurbs,
  surfaceArea,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoCurvePrimitiveInput,
  GeoNurbsCurveDef,
  GeoNurbsCurveShape,
  GeoObjectDef,
  GeoStyle,
  Vec3,
} from '@building-in-one/bio-geo'
import type { GeoPointInput } from '@building-in-one/bio-geo-model'
import { brepCounts, brepFromThreeDmRecord } from '@building-in-one/bio-geom'

import { export3dm, import3dm } from '@building-in-one/bio-3dm'
import {
  collectBrepExports,
  import3dmFromPath,
  writeBrepsTo3dm,
  resolveNative3dmBinary,
} from '@building-in-one/bio-3dm-native'

import { resolveFileSourceRequest } from './file-source.ts'

import {
  geomKernelCapabilities,
  solidError,
  wasmKernelCapabilities,
} from '@building-in-one/bio-solid'
import type {
  GeoCurveKernel,
  GeoCurveKnotEditResult,
  GeoCurveProjection,
  GeoCurveSpec,
} from '@building-in-one/bio-solid'

import {
  GEO_DOCUMENT_FILENAME,
  createGeoCurveService,
  createGeoService,
  dispatchGeoCurveAction,
  resolveGeoCurveRoute,
} from './geo-api.ts'
import type { GeoApiResponse, GeoService } from './geo-api.ts'

interface HistoryView {
  canUndo: boolean
  canRedo: boolean
  depth: number
  undoLabel?: string
  redoLabel?: string
}

interface ReferrerView {
  id: string
  kind: string
  name?: string
}

interface IssueView {
  code: string
  message: string
  severity: string
}

interface ErrorView {
  code: string
  message: string
  field?: string
  referrers?: readonly ReferrerView[]
  issues?: readonly IssueView[]
  /** 图层错误：出错的层 id。 */
  layerId?: string
  /** `geo-layer-in-use`：该层上的对象 id。 */
  objectIds?: readonly string[]
}

const tempDirs: string[] = []

function makeService(): { dir: string; service: GeoService } {
  const dir = mkdtempSync(join(tmpdir(), 'p169-geo-api-'))
  tempDirs.push(dir)
  return { dir, service: createGeoService({ dataDir: dir }) }
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

/** 响应体里的 document 来自 `GeoStore.document`（深拷贝的合法 ArchDocument）。 */
function documentOf(response: GeoApiResponse): ArchDocument {
  const value = response.body['document']
  assert.ok(value !== undefined, '成功响应必须带 document')
  return value as ArchDocument
}

/** 历史状态由 `GeoStore.history` 生成，字段形状见 `GeoHistoryState`。 */
function historyOf(response: GeoApiResponse): HistoryView {
  const value = response.body['history']
  assert.ok(value !== undefined, '响应必须带 history')
  return value as HistoryView
}

/** 失败响应必须是 `{ok:false,error:{code,message,...}}`（契约 §4 的错误信封）。 */
function errorOf(response: GeoApiResponse): ErrorView {
  assert.equal(response.body['ok'], false)
  const value = response.body['error']
  assert.ok(value !== undefined && typeof value === 'object', '失败响应必须带 error 对象')
  return value as ErrorView
}

/** `id` 是服务端分配的字符串；断言后再断言类型，测试里可以安全当 string 用。 */
function createdId(response: GeoApiResponse): string {
  const value = response.body['id']
  assert.equal(typeof value, 'string')
  return value as string
}

function objectOf(document: ArchDocument, id: string): GeoObjectDef {
  const found = document.objects.find((object) => object.id === id)
  assert.ok(found !== undefined, `document 应包含 ${id}`)
  return found
}

function createPoint(service: GeoService, point: readonly [number, number, number]): string {
  const response = service.create({ kind: 'point', point })
  assert.equal(response.status, 200)
  return createdId(response)
}

/* ─────────────── 曲线统一（Stage 3）：测试夹具与断言助手 ─────────────── */

/** 取曲线的 NURBS 定义（断言里同时收窄类型）。 */
function nurbsOf(def: GeoObjectDef): GeoNurbsCurveDef {
  assert.ok(def.kind === 'nurbs-curve', `期望 nurbs-curve，实际 ${def.kind}`)
  return def
}

/**
 * 测试用的“旧初等提示”视图：把类型化曲线/规范 NURBS 映射回 v5 的 primitive DTO。
 * 断言仍按旧口径（circle/ellipse/rotation/fitPoints）写，比较好读懂；产品代码
 * 已经不再存 primitive。
 */
type LegacyPrimitive = GeoCurvePrimitiveInput

function legacyPrimitiveOf(def: GeoObjectDef): LegacyPrimitive | undefined {
  const shape = def.kind === 'nurbs-curve' ? classifyNurbsCurve(def) : def
  if (shape === undefined) {
    // 自由三次 NURBS（样条）：拟合点 = 每段 Bézier 端点。
    if (def.kind === 'nurbs-curve' && def.degree === 3) {
      return {
        kind: 'spline',
        fitPoints: def.controlPoints.filter((_, index) => index % 3 === 0),
        closed: def.periodic,
      }
    }
    return undefined
  }
  switch (shape.kind) {
    case 'line':
      return { kind: 'line', start: shape.start, end: shape.end }
    case 'polyline':
      return { kind: 'polyline', vertices: shape.vertices, closed: shape.closed }
    case 'arc': {
      const sweep = shape.endAngle - shape.startAngle
      if (sweep >= Math.PI * 2 - 1e-9) {
        return { kind: 'circle', center: shape.center, normal: shape.normal, radius: shape.radius }
      }
      return {
        kind: 'arc',
        center: shape.center,
        normal: shape.normal,
        radius: shape.radius,
        startAngle: shape.startAngle,
        endAngle: shape.endAngle,
      }
    }
    case 'ellipse': {
      const basis = planeBasis(shape.normal)
      const rotation = Math.atan2(
        shape.xAxis[0] * basis.v[0] + shape.xAxis[1] * basis.v[1] + shape.xAxis[2] * basis.v[2],
        shape.xAxis[0] * basis.u[0] + shape.xAxis[1] * basis.u[1] + shape.xAxis[2] * basis.u[2],
      )
      return {
        kind: 'ellipse',
        center: shape.center,
        normal: shape.normal,
        majorRadius: shape.majorRadius,
        minorRadius: shape.minorRadius,
        rotation,
      }
    }
    case 'nurbs-curve':
      return undefined
    default:
      return undefined
  }
}

function primitiveOf(def: GeoObjectDef): LegacyPrimitive {
  const primitive = legacyPrimitiveOf(def)
  assert.ok(primitive !== undefined, '曲线应能反推出初等提示')
  return primitive
}

/** 曲线的首尾点（闭合曲线首尾同点）。 */
function endpointsOf(def: GeoObjectDef): { start: Vec3; end: Vec3 } {
  const endpoints = curveEndpoints(nurbsOf(def))
  assert.ok(endpoints !== undefined, '曲线应能求出首尾点')
  return endpoints
}

/**
 * 曲线创建 body：曲线统一后只有 `nurbs-curve` 一种曲线 kind，初等曲线用
 * `primitive` 表达，服务端用 `lineToNurbs` 等构造成**精确** NURBS。
 * 点字段给坐标（提示是几何参数，不是引用）。
 */
function lineBody(start: Vec3, end: Vec3, style?: GeoStyle): Record<string, unknown> {
  return {
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start, end },
    ...(style === undefined ? {} : { style }),
  }
}

function polylineBody(
  vertices: readonly Vec3[],
  closed = false,
  style?: GeoStyle,
): Record<string, unknown> {
  return {
    kind: 'nurbs-curve',
    primitive: { kind: 'polyline', vertices, closed },
    ...(style === undefined ? {} : { style }),
  }
}

function circleBody(
  center: Vec3,
  normal: Vec3,
  radius: number,
  style?: GeoStyle,
): Record<string, unknown> {
  return {
    kind: 'nurbs-curve',
    primitive: { kind: 'circle', center, normal, radius },
    ...(style === undefined ? {} : { style }),
  }
}

function arcBody(
  center: Vec3,
  normal: Vec3,
  radius: number,
  startAngle: number,
  endAngle: number,
  style?: GeoStyle,
): Record<string, unknown> {
  return {
    kind: 'nurbs-curve',
    primitive: { kind: 'arc', center, normal, radius, startAngle, endAngle },
    ...(style === undefined ? {} : { style }),
  }
}

function ellipseBody(
  center: Vec3,
  normal: Vec3,
  majorRadius: number,
  minorRadius: number,
  rotation = 0,
  style?: GeoStyle,
): Record<string, unknown> {
  return {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'ellipse',
      center,
      normal,
      majorRadius,
      minorRadius,
      rotation,
    },
    ...(style === undefined ? {} : { style }),
  }
}

function splineBody(
  fitPoints: readonly Vec3[],
  closed = false,
  style?: GeoStyle,
): Record<string, unknown> {
  return {
    kind: 'nurbs-curve',
    primitive: { kind: 'spline', fitPoints, closed },
    ...(style === undefined ? {} : { style }),
  }
}

/**
 * 显式 NURBS 入参（一次 clamped 曲线，极点可为坐标或点 id）。
 *
 * 用于「按点 id 建曲线」的契约测试：primitive 的提示字段只接受坐标，点引用
 * 走 NURBS 极点（store 解析 id，并报 `geo-ref-*`）。也覆盖同批前向引用。
 */
function explicitCurveBody(
  controlPoints: readonly GeoPointInput[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const count = controlPoints.length
  const multiplicities: number[] = [2]
  for (let index = 1; index < count - 1; index += 1) multiplicities.push(1)
  multiplicities.push(2)
  return {
    kind: 'nurbs-curve',
    degree: 1,
    controlPoints,
    knots: controlPoints.map((_, index) => index),
    multiplicities,
    periodic: false,
    ...overrides,
  }
}

/** 重建圆/弧的极点补丁：曲线几何编辑只能改极点/权/节点（没有 radius 字段）。 */
function controlPointsOf(shape: { controlPoints: readonly Vec3[] }): Vec3[] {
  return shape.controlPoints.map((point) => [...point] as Vec3)
}

/** `curve-spec` 的 base 步骤：曲线统一后 base 只有一种形态（nurbs）。 */
function curveBaseSpec(shape: GeoNurbsCurveShape): Record<string, unknown> {
  return {
    kind: 'nurbs',
    degree: shape.degree,
    poles: shape.controlPoints.map((point) => [...point] as Vec3),
    ...(shape.weights === undefined ? {} : { weights: [...shape.weights] }),
    knots: [...shape.knots],
    multiplicities: [...shape.multiplicities],
    periodic: shape.periodic,
  }
}

test('初始 state：空文档、计数器归零、历史为空、可 JSON 序列化', () => {
  const { service } = makeService()
  const response = service.state()
  assert.equal(response.status, 200)
  assert.equal(response.body['ok'], true)
  const document = documentOf(response)
  assert.equal(document.format, 'bio-arch')
  assert.equal(document.version, 6)
  assert.equal(document.units, 'm')
  assert.equal(document.objects.length, 0)
  assert.deepEqual(document.layers, [
    { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
  ])
  assert.equal(document.currentLayerId, 'ly-1')
  assert.deepEqual(document.counters, { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })
  const history = historyOf(response)
  assert.deepEqual(history, { canUndo: false, canRedo: false, depth: 0 })
  // 历史随响应下发，必须能直接 JSON.stringify（客户端不做额外转换）。
  assert.doesNotThrow(() => JSON.stringify(response.body))
})

test('创建点/线/折线/面：id 前缀、几何长度面积、计数器各自累计', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  const p3 = createPoint(service, [0, 0, 2])
  const p4 = createPoint(service, [3, 0, 0])
  assert.equal(p1, 'pt-1')
  assert.equal(p2, 'pt-2')
  assert.equal(p3, 'pt-3')
  assert.equal(p4, 'pt-4')

  // 曲线统一：直线以 nurbs-curve + line 提示创建（服务端构造精确一次 NURBS）。
  const lineResponse = service.create(lineBody([0, 0, 0], [3, 4, 0]))
  assert.equal(lineResponse.status, 200)
  assert.equal(createdId(lineResponse), 'cv-1')
  assert.equal(historyOf(lineResponse).undoLabel, '创建 NURBS 曲线')
  const line = nurbsOf(objectOf(documentOf(lineResponse), 'cv-1'))
  assert.equal(line.degree, 1)
  assert.deepEqual(line.controlPoints, [
    [0, 0, 0],
    [3, 4, 0],
  ])
  assert.equal(classifyNurbsCurve(line)?.kind, 'line')
  const endpoints = endpointsOf(line)
  // v3：曲线自带坐标（不引用点对象），首尾点就是创建时的快照。
  assert.deepEqual(endpoints.start, [0, 0, 0])
  assert.deepEqual(endpoints.end, [3, 4, 0])
  assert.equal(
    Math.hypot(
      endpoints.end[0] - endpoints.start[0],
      endpoints.end[1] - endpoints.start[1],
      endpoints.end[2] - endpoints.start[2],
    ),
    5,
  )

  const closedResponse = service.create(
    polylineBody(
      [
        [0, 0, 0],
        [3, 4, 0],
        [3, 0, 0],
      ],
      true,
    ),
  )
  assert.equal(closedResponse.status, 200)
  assert.equal(createdId(closedResponse), 'cv-2')
  const polyline = nurbsOf(objectOf(documentOf(closedResponse), 'cv-2'))
  // 闭合折线是**周期**一次曲线（首尾极点不重复），提示沿用闭合 polyline。
  assert.equal(polyline.periodic, true)
  const polylinePrimitive = primitiveOf(polyline)
  assert.equal(polylinePrimitive.kind, 'polyline')
  if (polylinePrimitive.kind !== 'polyline') throw new Error('unreachable')
  assert.deepEqual(polylinePrimitive.vertices, [
    [0, 0, 0],
    [3, 4, 0],
    [3, 0, 0],
  ])
  assert.equal(polylinePrimitive.closed, true)
  // closed 的周长要把回边算进去：5 + 4 + 3 = 12（Gauss 积分容差内）。
  closeTo(curveLength(documentOf(closedResponse), polyline) ?? Number.NaN, 12, 1e-9)

  const surfaceResponse = service.create({
    kind: 'planar-surface',
    origin: p1,
    u: p2,
    v: p3,
  })
  assert.equal(surfaceResponse.status, 200)
  assert.equal(createdId(surfaceResponse), 'sf-1')
  const surface = objectOf(documentOf(surfaceResponse), 'sf-1')
  assert.equal(surface.kind, 'planar-surface')
  // |u×v| = |(3,4,0)×(0,0,2)| = |(8,-6,0)| = 10。
  assert.equal(surfaceArea(documentOf(surfaceResponse), surface), 10)

  const document = documentOf(surfaceResponse)
  // v4：旧 origin/u/v 定义在同一提交里追加 4 角闭合折线（cv-3）。
  assert.equal(document.objects.length, 8)
  assert.deepEqual(document.counters, { point: 4, curve: 3, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 })
  const planar = objectOf(document, 'sf-1')
  assert.ok(planar.kind === 'planar-surface')
  const boundary = objectOf(document, planar.boundaries[0] ?? '')
  // v4 旧 origin/u/v 定义在同一提交里追加 4 角闭合折线；曲线统一后它是
  // nurbs-curve + 闭合 polyline 提示（不是旧的 polyline kind）。
  const boundaryPrimitive = primitiveOf(boundary)
  assert.equal(boundaryPrimitive.kind, 'polyline')
  if (boundaryPrimitive.kind !== 'polyline') throw new Error('unreachable')
  assert.equal(boundaryPrimitive.closed, true)
  assert.equal(historyOf(surfaceResponse).depth, 7)
  assert.equal(historyOf(surfaceResponse).undoLabel, '创建面')
})

test('非法创建 body：非对象 / 未知 kind / 缺字段 / 类型错 / 多余字段 → 400 且零写入', () => {
  const { service } = makeService()

  for (const body of [null, 42, 'point', [1, 2, 3]]) {
    const response = service.create(body)
    assert.equal(response.status, 400)
    assert.equal(errorOf(response).code, 'geo-invalid-parameter')
    assert.equal(errorOf(response).field, 'body')
  }

  const unknownKind = service.create({ kind: 'sphere' })
  assert.equal(unknownKind.status, 400)
  assert.equal(errorOf(unknownKind).field, 'kind')

  const missingPoint = service.create({ kind: 'point' })
  assert.equal(missingPoint.status, 400)
  assert.equal(errorOf(missingPoint).field, 'point')

  for (const point of [[1, 2], [1, 2, '3'], [0, 0, Number.NaN], [0, 0, Number.POSITIVE_INFINITY]]) {
    const response = service.create({ kind: 'point', point })
    assert.equal(response.status, 400)
    assert.equal(errorOf(response).field, 'point')
  }

  const extraField = service.create({ kind: 'point', point: [0, 0, 0], radius: 1 })
  assert.equal(extraField.status, 400)
  assert.equal(errorOf(extraField).field, 'radius')

  // 曲线统一：初等曲线的字段在 primitive 里；缺字段/类型错仍是 400。
  const missingEnd = service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0] },
  })
  assert.equal(missingEnd.status, 400)
  assert.equal(errorOf(missingEnd).field, 'primitive.end')

  const notArray = service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'polyline', vertices: 'pt-1' },
  })
  assert.equal(notArray.status, 400)
  assert.equal(errorOf(notArray).field, 'primitive.vertices')

  const badPointRef = service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'polyline', vertices: [1] },
  })
  assert.equal(badPointRef.status, 400)
  assert.equal(errorOf(badPointRef).field, 'primitive.vertices[0]')

  // R4：line 是 v6 的正式曲线 kind，可以直建（不再是“旧 kind”）；用独立
  // service 验证，避免污染本用例末尾“零写入”的断言。
  const { service: typedService } = makeService()
  const typedLine = typedService.create({ kind: 'line', start: [0, 0, 0], end: [1, 0, 0] })
  assert.equal(typedLine.status, 200)
  const typedLineId = (typedLine.body as { id: string }).id
  assert.equal(documentOf(typedService.state()).objects.find((o) => o.id === typedLineId)?.kind, 'line')

  const badStyle = service.create({ kind: 'point', point: [0, 0, 0], style: { color: 1 } })
  assert.equal(badStyle.status, 400)
  assert.equal(errorOf(badStyle).field, 'style.color')

  const unknownStyle = service.create({ kind: 'point', point: [0, 0, 0], style: { halo: true } })
  assert.equal(unknownStyle.status, 400)
  assert.equal(errorOf(unknownStyle).field, 'style.halo')

  const missingOrigin = service.create({ kind: 'planar-surface', u: 'pt-1', v: 'pt-2' })
  assert.equal(missingOrigin.status, 400)
  assert.equal(errorOf(missingOrigin).field, 'origin')

  // 形状合法但几何退化（两端点重合）在**构造精确 NURBS** 这一步就被拒绝：
  // 422 `geo-nurbs-curve-invalid`（与 store 的写闸门同档），而不是被猜成 400。
  const degenerate = service.create(lineBody([0, 0, 0], [0, 0, 0]))
  assert.equal(degenerate.status, 422)
  const degenerateError = errorOf(degenerate)
  assert.equal(degenerateError.code, 'geo-nurbs-curve-invalid')
  assert.equal(degenerateError.field, 'primitive')

  // 所有被拒的请求都没有写进 store：文档空、历史深度 0。
  const state = service.state()
  assert.equal(documentOf(state).objects.length, 0)
  assert.equal(historyOf(state).depth, 0)
})

test('更新点不改曲线；曲线 patch 走极点；patch 不允许改 id/kind、未知字段', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  // 极点入参（一次 clamped 曲线）仍接受点 id：store 解析成坐标后曲线自包含。
  service.create(explicitCurveBody([p1, p2], { style: { name: '梁线' } }))

  const moved = service.update({ id: p2, patch: { point: [3, 0, 0] } })
  assert.equal(moved.status, 200)
  assert.equal(historyOf(moved).undoLabel, '更新点')
  assert.deepEqual(resolvePoint(documentOf(moved), p2), [3, 0, 0])
  const line = nurbsOf(objectOf(documentOf(moved), 'cv-1'))
  const endpoints = endpointsOf(line)
  // v3：曲线自带坐标，移动点不会改线（仍是创建时的快照）。
  assert.deepEqual(endpoints.end, [3, 4, 0])
  assert.equal(
    Math.hypot(
      endpoints.end[0] - endpoints.start[0],
      endpoints.end[1] - endpoints.start[1],
      endpoints.end[2] - endpoints.start[2],
    ),
    5,
  )
  assert.deepEqual(line.controlPoints[0], [0, 0, 0])

  // 曲线几何编辑只走 controlPoints（没有 start/end 字段了）；点 id 仍可解析。
  const updated = service.update({
    id: 'cv-1',
    patch: { controlPoints: [[0, 0, 0] as Vec3, p2] },
  })
  assert.equal(updated.status, 200)
  const updatedLine = nurbsOf(objectOf(documentOf(updated), 'cv-1'))
  assert.deepEqual(updatedLine.controlPoints[1], [3, 0, 0])
  assert.deepEqual(endpointsOf(updatedLine).end, [3, 0, 0])

  const tryId = service.update({ id: p2, patch: { id: 'pt-9' } })
  assert.equal(tryId.status, 400)
  assert.equal(errorOf(tryId).code, 'geo-invalid-parameter')

  const tryKind = service.update({ id: p2, patch: { kind: 'line' } })
  assert.equal(tryKind.status, 400)
  // 旧曲线字段（start/end/radius/...）已从 patch 白名单删除：未知字段 400。
  const legacyPatch = service.update({ id: 'cv-1', patch: { start: [0, 0, 0] } })
  assert.equal(legacyPatch.status, 400)
  assert.equal(errorOf(legacyPatch).field, 'patch.start')

  const unknownField = service.update({ id: p2, patch: { colour: '#fff' } })
  assert.equal(unknownField.status, 400)
  assert.equal(errorOf(unknownField).field, 'patch.colour')

  const badType = service.update({ id: p2, patch: { point: [1, 2] } })
  assert.equal(badType.status, 400)
  assert.equal(errorOf(badType).field, 'patch.point')

  const missingId = service.update({ patch: { point: [0, 0, 0] } })
  assert.equal(missingId.status, 400)
  assert.equal(errorOf(missingId).field, 'id')

  const unknownId = service.update({ id: 'pt-99', patch: { point: [0, 0, 0] } })
  assert.equal(unknownId.status, 404)
  assert.equal(errorOf(unknownId).code, 'geo-not-found')

  const unknownDelete = service.remove({ id: 'cv-99' })
  assert.equal(unknownDelete.status, 404)
  assert.equal(errorOf(unknownDelete).code, 'geo-not-found')
})

test('删除点：曲线/曲面不再阻塞（曲面引用曲线）；边界曲线仍 409 带 referrers', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  const p3 = createPoint(service, [0, 0, 2])
  service.create(lineBody([0, 0, 0], [3, 4, 0], { name: '梁线' }))
  service.create(polylineBody([[0, 0, 0], [3, 4, 0]], false))
  service.create({ kind: 'planar-surface', origin: p1, u: p2, v: p3 })

  const depthBefore = historyOf(service.state()).depth
  // 曲线自带坐标、曲面引用曲线：p1 不再被任何对象引用，可以直接删。
  const deletedPoint = service.remove({ id: p1 })
  assert.equal(deletedPoint.status, 200)
  assert.deepEqual(deletedPoint.body['deleted'], [p1])
  // 曲线对象保留（坐标是自包含的，与点对象解耦）。
  assert.equal(objectOf(documentOf(deletedPoint), 'cv-1').kind, 'nurbs-curve')
  assert.equal(objectOf(documentOf(deletedPoint), 'cv-2').kind, 'nurbs-curve')

  // 平面面的边界曲线仍受引用保护：409 带 referrers。
  const blocked = service.remove({ id: 'cv-3' })
  assert.equal(blocked.status, 409)
  const error = errorOf(blocked)
  assert.equal(error.code, 'geo-in-use')
  assert.ok(error.message.includes('引用'))
  assert.deepEqual(
    (error.referrers ?? []).map((referrer) => ({ id: referrer.id, kind: referrer.kind })),
    [{ id: 'sf-1', kind: 'planar-surface' }],
  )
  // 409 不写文档、不占撤销栈。
  assert.equal(historyOf(service.state()).depth, depthBefore + 1)
  assert.equal(service.remove({ id: 'sf-1' }).status, 200)
  assert.equal(service.remove({ id: 'cv-3' }).status, 200)
})

test('delete force 级联删除：曲面引用者与被引用者一条撤销删除', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  const p3 = createPoint(service, [0, 0, 2])
  service.create(lineBody([0, 0, 0], [3, 4, 0]))
  service.create({ kind: 'planar-surface', origin: p1, u: p2, v: p3 })
  const depthBefore = historyOf(service.state()).depth

  // v4：级联从“被引用的边界曲线”出发，曲面随曲线一起删（线 cv-1，平面边界 cv-2）。
  const cascaded = service.remove({ id: 'cv-2', force: true })
  assert.equal(cascaded.status, 200)
  assert.deepEqual(cascaded.body['deleted'], ['sf-1', 'cv-2'])
  assert.equal(objectOf(documentOf(cascaded), 'cv-1').kind, 'nurbs-curve')
  assert.equal(documentOf(cascaded).objects.length, 4)
  // 级联是一条撤销，不是两条。
  assert.equal(historyOf(cascaded).depth, depthBefore + 1)

  const undone = service.undo()
  assert.equal(documentOf(undone).objects.length, 6)
})

test('undo / redo：恢复完整坐标与历史标签；再次写入清空 redo', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const moved = service.update({ id: p1, patch: { point: [1, 2, 3] } })
  assert.equal(historyOf(moved).depth, 2)

  const undone = service.undo()
  assert.equal(undone.status, 200)
  assert.deepEqual(resolvePoint(documentOf(undone), p1), [0, 0, 0])
  assert.equal(historyOf(undone).depth, 1)
  assert.equal(historyOf(undone).canUndo, true)
  assert.equal(historyOf(undone).canRedo, true)
  assert.equal(historyOf(undone).redoLabel, '更新点')

  const redone = service.redo()
  assert.deepEqual(resolvePoint(documentOf(redone), p1), [1, 2, 3])
  assert.equal(historyOf(redone).depth, 2)
  assert.equal(historyOf(redone).canRedo, false)

  service.undo()
  service.undo()
  const exhausted = service.undo()
  // 撤销栈空时是幂等的空操作，不抛错、不改变深度；两次 undo 已把"创建点"也
  // 撤掉，因此文档回到空态（而不是留下一个"坐标未知"的点）。
  assert.equal(historyOf(exhausted).depth, 0)
  assert.equal(historyOf(exhausted).canUndo, false)
  assert.equal(documentOf(exhausted).objects.length, 0)

  // undo 后的新写操作清空 redo。
  const p2 = createPoint(service, [9, 9, 9])
  assert.equal(historyOf(service.state()).canRedo, false)
  const removed = service.remove({ id: p2 })
  assert.equal(removed.status, 200)
})

test('new：空文档 + 清历史；id 计数器重新从 1 开始', () => {
  const { service } = makeService()
  createPoint(service, [1, 1, 1])
  createPoint(service, [2, 2, 2])
  const reset = service.reset()
  assert.equal(reset.status, 200)
  assert.equal(documentOf(reset).objects.length, 0)
  assert.deepEqual(documentOf(reset).counters, { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })
  assert.deepEqual(historyOf(reset), { canUndo: false, canRedo: false, depth: 0 })
  assert.equal(createPoint(service, [0, 0, 0]), 'pt-1')
})

test('保存 → 修改 → 打开：恢复 id/计数器/引用并清历史', () => {
  const { dir, service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  const p3 = createPoint(service, [0, 0, 2])
  service.create(lineBody([0, 0, 0], [3, 4, 0]))
  service.create(
    polylineBody(
      [
        [0, 0, 0],
        [3, 4, 0],
        [0, 0, 2],
      ],
      true,
    ),
  )
  service.create({ kind: 'planar-surface', origin: p1, u: p2, v: p3 })

  const depthBeforeSave = historyOf(service.state()).depth
  const saved = service.save()
  assert.equal(saved.status, 200)
  assert.equal(saved.body['ok'], true)
  const savedPath = join(dir, GEO_DOCUMENT_FILENAME)
  assert.equal(saved.body['path'], savedPath)
  assert.match(String(saved.body['savedAt']), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  // 保存不修改文档、不占撤销栈。
  assert.deepEqual(documentOf(saved), documentOf(service.state()))
  assert.equal(historyOf(service.state()).depth, depthBeforeSave)
  assert.equal(documentOf(saved).objects.length, 7)

  const onDisk: unknown = JSON.parse(readFileSync(savedPath, 'utf8'))
  assert.doesNotThrow(() => JSON.stringify(onDisk))
  const parsed = onDisk as ArchDocument
  assert.equal(parsed.format, 'bio-arch')
  assert.equal(parsed.objects.length, 7)
  assert.deepEqual(parsed.counters, { point: 3, curve: 3, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 })

  const savedDocument = JSON.stringify(documentOf(saved))

  // 修改（删一条线）后再打开，必须回到保存时的那份文档。
  assert.equal(service.remove({ id: 'cv-1' }).status, 200)
  const opened = service.open()
  assert.equal(opened.status, 200)
  assert.equal(JSON.stringify(documentOf(opened)), savedDocument)
  assert.equal(objectOf(documentOf(opened), 'cv-2').kind, 'nurbs-curve')
  assert.equal(historyOf(opened).depth, 0)
  assert.equal(historyOf(opened).canUndo, false)

  // 新实例（模拟重新启动）打开同一文件：id 与计数器一致，新 id 继续往后编。
  const reopened = createGeoService({ dataDir: dir })
  const secondOpen = reopened.open()
  assert.equal(secondOpen.status, 200)
  assert.equal(JSON.stringify(documentOf(secondOpen)), savedDocument)
  assert.deepEqual(documentOf(secondOpen).counters, { point: 3, curve: 3, surface: 1, mesh: 0, annotation: 0, layer: 1, block: 0 })
  const nextPoint = reopened.create({ kind: 'point', point: [7, 7, 7] })
  assert.equal(createdId(nextPoint), 'pt-4')
})

test('另存为：写到用户命名文件并返回真实路径；坏文件名 400，不写盘', () => {
  const { dir, service } = makeService()
  createPoint(service, [1, 2, 3])
  const saved = service.saveAs({ name: '方案A' })
  assert.equal(saved.status, 200)
  assert.equal(saved.body['ok'], true)
  const target = join(dir, '方案A.json')
  assert.equal(saved.body['path'], target)
  const onDisk: unknown = JSON.parse(readFileSync(target, 'utf8'))
  assert.equal((onDisk as ArchDocument).objects.length, 1)
  // 已带 .json 后缀不重复追加。
  assert.equal(service.saveAs({ name: '方案B.json' }).body['path'], join(dir, '方案B.json'))
  for (const bad of [undefined, {}, { name: '' }, { name: '..' }, { name: 'a/b' }, { name: 'a\\b' }]) {
    const rejected = service.saveAs(bad)
    assert.equal(rejected.status, 400, JSON.stringify(bad))
    assert.equal(errorOf(rejected).code, 'geo-invalid-parameter')
  }
  // 失败不落盘：目录里只有两次成功保存的文件（加上主存档不参与）。
  assert.deepEqual(readdirSync(dir).sort(), ['方案A.json', '方案B.json'])
})

test('保存是原子写：目录里只留 arch-geo.json，没有 .tmp 残留', () => {
  const { dir, service } = makeService()
  createPoint(service, [0, 0, 0])
  assert.equal(service.save().status, 200)
  // 再保存一次：覆盖已有文件，仍不留临时文件。
  assert.equal(service.save().status, 200)
  const names = readdirSync(dir)
  assert.deepEqual(names, [GEO_DOCUMENT_FILENAME])
  assert.equal(
    names.filter((name) => name.endsWith('.tmp')).length,
    0,
  )
})

test('保存失败 → 422 geo-save-failed，message 带路径与原错', () => {
  const { dir } = makeService()
  // 让 dataDir 指向一个普通文件：mkdir -p 必然失败，且不会写出任何东西。
  const notADirectory = join(dir, 'blocked')
  writeFileSync(notADirectory, 'x', 'utf8')
  const failing = createGeoService({ dataDir: notADirectory })
  const response = failing.save()
  assert.equal(response.status, 422)
  const error = errorOf(response)
  assert.equal(error.code, 'geo-save-failed')
  assert.ok(error.message.includes(join(notADirectory, GEO_DOCUMENT_FILENAME)))
  assert.ok(error.message.includes('原始错误'))
  assert.equal(readdirSync(dir).filter((name) => name.endsWith('.tmp')).length, 0)
})

test('打开失败：文件不存在 404；坏 JSON / 校验失败 422 且带 issues', () => {
  const { dir, service } = makeService()
  const missing = service.open()
  assert.equal(missing.status, 404)
  const missingError = errorOf(missing)
  assert.equal(missingError.code, 'geo-not-found')
  assert.ok(missingError.message.includes(join(dir, GEO_DOCUMENT_FILENAME)))

  const documentPath = join(dir, GEO_DOCUMENT_FILENAME)
  writeFileSync(documentPath, '{ not json', 'utf8')
  const badJson = service.open()
  assert.equal(badJson.status, 422)
  const badJsonError = errorOf(badJson)
  assert.equal(badJsonError.code, 'geo-open-failed')
  assert.ok(badJsonError.message.includes(documentPath))
  assert.ok((badJsonError.issues ?? []).length > 0)

  // JSON 合法但文档不合法（缺 units / counters / objects）→ 仍走 422 + issues。
  writeFileSync(documentPath, JSON.stringify({ format: 'bio-arch', version: 2 }), 'utf8')
  const badDocument = service.open()
  assert.equal(badDocument.status, 422)
  const badDocumentError = errorOf(badDocument)
  assert.equal(badDocumentError.code, 'geo-open-failed')
  assert.ok((badDocumentError.issues ?? []).length > 0)
  assert.ok(badDocumentError.issues?.some((issue) => issue.severity === 'error'))
  // 打开失败不能污染内存文档（仍是空文档）。
  assert.equal(documentOf(service.state()).objects.length, 0)
})

test('请求形状兜底：update/delete 非对象 body → 400；force 必须布尔', () => {
  const { service } = makeService()
  for (const body of [null, 'x', [], 3]) {
    assert.equal(service.update(body).status, 400)
    assert.equal(errorOf(service.update(body)).field, 'body')
    assert.equal(service.remove(body).status, 400)
  }
  const p1 = createPoint(service, [0, 0, 0])
  const badForce = service.remove({ id: p1, force: 'yes' })
  assert.equal(badForce.status, 400)
  assert.equal(errorOf(badForce).field, 'force')
  const extraKey = service.update({ id: p1, patch: {}, kind: 'point' })
  assert.equal(extraKey.status, 400)
  assert.equal(errorOf(extraKey).field, 'kind')
  // 这些被拒的请求都不写文档。
  assert.equal(documentOf(service.state()).objects.length, 1)
  assert.equal(historyOf(service.state()).depth, 1)
})

function closeTo(actual: number, expected: number, tolerance = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected} ± ${tolerance}，实际 ${actual}`,
  )
}

test('创建曲线族：圆/弧/椭圆/样条由 primitive 构造精确 NURBS，长度从 state 计算', () => {
  const { service } = makeService()

  // 圆：4 段 90° 的有理二次（8 极点、周期、权交替 1/√2·2）——不是采样拟合。
  const circleResponse = service.create(circleBody([0, 0, 0], [0, 0, 2], 2, { name: '圆' }))
  assert.equal(circleResponse.status, 200)
  assert.equal(createdId(circleResponse), 'cv-1')
  const circle = nurbsOf(objectOf(documentOf(circleResponse), 'cv-1'))
  assert.equal(circle.degree, 2)
  assert.equal(circle.controlPoints.length, 8)
  assert.equal(circle.periodic, true)
  assert.deepEqual(circle.weights, [
    1,
    Math.SQRT1_2,
    1,
    Math.SQRT1_2,
    1,
    Math.SQRT1_2,
    1,
    Math.SQRT1_2,
  ])
  const circlePrimitive = primitiveOf(circle)
  assert.equal(circlePrimitive.kind, 'circle')
  if (circlePrimitive.kind !== 'circle') throw new Error('unreachable')
  assert.deepEqual(circlePrimitive.center, [0, 0, 0])
  // 提示保存的是**单位法向**（几何读取口径），不是入参里的 [0,0,2]。
  assert.deepEqual(circlePrimitive.normal, [0, 0, 1])
  assert.equal(circlePrimitive.radius, 2)
  closeTo(curveLength(documentOf(circleResponse), circle) ?? Number.NaN, 4 * Math.PI)
  assert.equal(sampleCurve(documentOf(circleResponse), circle).length, 65)

  // 弧：圆心 + 角度区间（半圆）；长度 π·r。
  const arcResponse = service.create(arcBody([0, 0, 0], [0, 0, 1], 1, 0, Math.PI))
  assert.equal(arcResponse.status, 200)
  assert.equal(createdId(arcResponse), 'cv-2')
  const arc = nurbsOf(objectOf(documentOf(arcResponse), 'cv-2'))
  const arcPrimitive = primitiveOf(arc)
  assert.equal(arcPrimitive.kind, 'arc')
  if (arcPrimitive.kind !== 'arc') throw new Error('unreachable')
  assert.deepEqual(arcPrimitive.center, [0, 0, 0])
  assert.deepEqual(arcPrimitive.normal, [0, 0, 1])
  closeTo(arcPrimitive.radius, 1)
  closeTo(arcPrimitive.startAngle, 0)
  closeTo(arcPrimitive.endAngle, Math.PI)
  // 半圆的首尾点 (1,0,0) / (-1,0,0)。
  assert.deepEqual(endpointsOf(arc).start.map((value) => Math.round(value * 1e9) / 1e9), [1, 0, 0])
  assert.deepEqual(endpointsOf(arc).end.map((value) => Math.round(value * 1e9) / 1e9), [-1, 0, 0])
  closeTo(curveLength(documentOf(arcResponse), arc) ?? Number.NaN, Math.PI)

  const ellipseResponse = service.create(ellipseBody([0, 0, 0], [0, 0, 1], 4, 2))
  assert.equal(ellipseResponse.status, 200)
  assert.equal(createdId(ellipseResponse), 'cv-3')
  const ellipse = nurbsOf(objectOf(documentOf(ellipseResponse), 'cv-3'))
  const ellipsePrimitive = primitiveOf(ellipse)
  assert.equal(ellipsePrimitive.kind, 'ellipse')
  if (ellipsePrimitive.kind !== 'ellipse') throw new Error('unreachable')
  // rotation 缺省为 0。
  assert.equal(ellipsePrimitive.rotation, 0)
  assert.deepEqual(ellipsePrimitive.center, [0, 0, 0])
  assert.equal(ellipsePrimitive.majorRadius, 4)
  assert.equal(ellipsePrimitive.minorRadius, 2)
  // 椭圆周长（a=4, b=2 的数值解）；NURBS 长度用 Gauss 积分，容差 1e-6。
  closeTo(curveLength(documentOf(ellipseResponse), ellipse) ?? Number.NaN, 19.3768964, 1e-6)
  assert.equal(sampleCurve(documentOf(ellipseResponse), ellipse).length, 65)

  const splineResponse = service.create(
    splineBody([
      [2, 1, 0],
      [3, 1, 0],
      [4, 1, 0],
    ]),
  )
  assert.equal(splineResponse.status, 200)
  assert.equal(createdId(splineResponse), 'cv-4')
  const spline = nurbsOf(objectOf(documentOf(splineResponse), 'cv-4'))
  assert.equal(spline.degree, 3)
  const splinePrimitive = primitiveOf(spline)
  assert.equal(splinePrimitive.kind, 'spline')
  if (splinePrimitive.kind !== 'spline') throw new Error('unreachable')
  assert.equal(splinePrimitive.closed, false)
  assert.deepEqual(splinePrimitive.fitPoints, [
    [2, 1, 0],
    [3, 1, 0],
    [4, 1, 0],
  ])
  assert.ok(sampleCurve(documentOf(splineResponse), spline).length > 9)

  const document = documentOf(splineResponse)
  // 曲线不再顺带建端点/圆心 point：4 条曲线 + 0 个点。
  assert.equal(document.objects.length, 4)
  assert.deepEqual(document.counters, {
    point: 0,
    curve: 4,
    surface: 0,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  assert.equal(historyOf(splineResponse).depth, 4)
  assert.equal(historyOf(splineResponse).undoLabel, '创建 NURBS 曲线')
})

test('曲线 patch：几何只走极点/权/节点，拒绝 id/kind、旧字段与跨类型字段', () => {
  const { service } = makeService()
  const circle = createdId(service.create(circleBody([0, 0, 0], [0, 0, 1], 2)))
  const arc = createdId(service.create(arcBody([0, 0, 0], [0, 0, 1], 1, 0, Math.PI)))
  const ellipse = createdId(service.create(ellipseBody([0, 0, 0], [0, 0, 1], 4, 2)))
  const spline = createdId(
    service.create(splineBody([[2, 1, 0], [3, 1, 0], [4, 1, 0]])),
  )

  // 改圆：把极点整体换成「圆心 (1,1,0)、半径 3」的圆（极点由调用方算，服务端不猜）。
  const biggerCircle = circleToNurbs([1, 1, 0], [0, 0, 1], 3)
  assert.ok(biggerCircle !== undefined)
  const circleUpdated = service.update({
    id: circle,
    patch: { controlPoints: controlPointsOf(biggerCircle) },
  })
  assert.equal(circleUpdated.status, 200)
  assert.equal(historyOf(circleUpdated).undoLabel, '更新 NURBS 曲线')
  const circleDef = nurbsOf(objectOf(documentOf(circleUpdated), circle))
  const circlePrimitive = primitiveOf(circleDef)
  assert.equal(circlePrimitive.kind, 'circle')
  if (circlePrimitive.kind !== 'circle') throw new Error('unreachable')
  // 圆心/半径由极点反推（有理二次求值），存在 1ulp 级浮点误差。
  assert.ok(Math.abs(circlePrimitive.center[0] - 1) < 1e-9)
  assert.ok(Math.abs(circlePrimitive.center[1] - 1) < 1e-9)
  closeTo(circlePrimitive.radius, 3, 1e-9)
  closeTo(curveLength(documentOf(circleUpdated), circleDef) ?? Number.NaN, 6 * Math.PI)

  // 移动点对象不改曲线：曲线自带坐标，点与曲线解耦。
  const moved = createPoint(service, [9, 9, 9])
  const pointMoved = service.update({ id: moved, patch: { point: [5, 5, 0] } })
  const followed = primitiveOf(objectOf(documentOf(pointMoved), circle))
  assert.equal(followed.kind, 'circle')
  if (followed.kind !== 'circle') throw new Error('unreachable')
  assert.ok(Math.abs(followed.center[0] - 1) < 1e-9)
  assert.ok(Math.abs(followed.center[1] - 1) < 1e-9)

  // 改弧：极点整体平移 1m（极点个数/节点不变，只需换 controlPoints）。
  const arcDef = nurbsOf(objectOf(documentOf(service.state()), arc))
  const translated = arcDef.controlPoints.map((point) => [point[0], point[1] + 1, point[2]] as Vec3)
  const arcUpdated = service.update({ id: arc, patch: { controlPoints: translated } })
  assert.equal(arcUpdated.status, 200)
  const arcPrimitive = primitiveOf(objectOf(documentOf(arcUpdated), arc))
  assert.equal(arcPrimitive.kind, 'arc')
  if (arcPrimitive.kind !== 'arc') throw new Error('unreachable')
  closeTo(arcPrimitive.center[1], 1)

  // 改椭圆：换一组极点（长半轴 5、转角 0.5）。
  const biggerEllipse = ellipseToNurbs([0, 0, 0], [0, 0, 1], 5, 2, 0.5)
  assert.ok(biggerEllipse !== undefined)
  const ellipseUpdated = service.update({
    id: ellipse,
    patch: { controlPoints: controlPointsOf(biggerEllipse) },
  })
  assert.equal(ellipseUpdated.status, 200)
  const ellipsePrimitive = primitiveOf(objectOf(documentOf(ellipseUpdated), ellipse))
  assert.equal(ellipsePrimitive.kind, 'ellipse')
  if (ellipsePrimitive.kind !== 'ellipse') throw new Error('unreachable')
  closeTo(ellipsePrimitive.majorRadius, 5, 1e-9)
  closeTo(ellipsePrimitive.rotation, 0.5, 1e-9)

  // 改样条：拟合点顺序反转（极点/节点/重数一起换，缺一项都会对不上）。
  const reversed = splineToNurbs([[4, 1, 0], [3, 1, 0], [2, 1, 0]], false)
  assert.ok(reversed !== undefined)
  const splineUpdated = service.update({
    id: spline,
    patch: {
      controlPoints: controlPointsOf(reversed),
      knots: [...reversed.knots],
      multiplicities: [...reversed.multiplicities],
    },
  })
  assert.equal(splineUpdated.status, 200)
  const splinePrimitive = primitiveOf(objectOf(documentOf(splineUpdated), spline))
  assert.equal(splinePrimitive.kind, 'spline')
  if (splinePrimitive.kind !== 'spline') throw new Error('unreachable')
  assert.deepEqual(splinePrimitive.fitPoints, [
    [4, 1, 0],
    [3, 1, 0],
    [2, 1, 0],
  ])

  // id/kind 一律不允许在 patch 里出现。
  const tryId = service.update({ id: circle, patch: { id: 'cv-9' } })
  assert.equal(tryId.status, 400)
  assert.equal(errorOf(tryId).code, 'geo-invalid-parameter')
  assert.equal(service.update({ id: circle, patch: { kind: 'arc' } }).status, 400)

  // 未知字段 / 旧曲线字段 / 跨类型字段 / 类型错误都是 400，而不是被静默忽略。
  const unknownField = service.update({ id: circle, patch: { colour: '#fff' } })
  assert.equal(unknownField.status, 400)
  assert.equal(errorOf(unknownField).field, 'patch.colour')
  for (const [patch, field] of [
    [{ fitPoints: [[0, 0, 0]] }, 'patch.fitPoints'],
    [{ radius: 3 }, 'patch.radius'],
    [{ center: [0, 0, 0] }, 'patch.center'],
    [{ closed: true }, 'patch.closed'],
    [{ points: [[0, 0, 0]] }, 'patch.points'],
  ] as const) {
    const response = service.update({ id: circle, patch })
    assert.equal(response.status, 400, JSON.stringify(patch))
    assert.equal(errorOf(response).field, field)
  }
  const badControlPoints = service.update({ id: circle, patch: { controlPoints: [0, 0, 0] } })
  assert.equal(badControlPoints.status, 400)
  assert.equal(errorOf(badControlPoints).field, 'patch.controlPoints[0]')

  const unknownId = service.update({ id: 'cv-99', patch: { degree: 2 } })
  assert.equal(unknownId.status, 404)
  assert.equal(errorOf(unknownId).code, 'geo-not-found')
})

test('曲线与点解耦：删除点不再被曲线阻塞，曲线几何保持', () => {
  const { service } = makeService()
  const center = createPoint(service, [0, 0, 0])
  const circle = createdId(service.create(circleBody([0, 0, 0], [0, 0, 1], 1)))
  const spline = createdId(
    service.create(
      splineBody([
        [0, 0, 0],
        [2, 1, 0],
        [3, 1, 0],
      ]),
    ),
  )
  const depthBefore = historyOf(service.state()).depth

  // v3：圆/样条自带坐标，center 只是创建时的输入；删除它不产生引用保护。
  const deleted = service.remove({ id: center })
  assert.equal(deleted.status, 200)
  assert.deepEqual(deleted.body['deleted'], [center])
  assert.equal(historyOf(deleted).depth, depthBefore + 1)
  const circlePrimitive = primitiveOf(objectOf(documentOf(deleted), circle))
  assert.equal(circlePrimitive.kind, 'circle')
  if (circlePrimitive.kind !== 'circle') throw new Error('unreachable')
  assert.deepEqual(circlePrimitive.center, [0, 0, 0])
  const splinePrimitive = primitiveOf(objectOf(documentOf(deleted), spline))
  assert.equal(splinePrimitive.kind, 'spline')
  if (splinePrimitive.kind !== 'spline') throw new Error('unreachable')
  assert.deepEqual(splinePrimitive.fitPoints, [
    [0, 0, 0],
    [2, 1, 0],
    [3, 1, 0],
  ])

  // undo 恢复点；曲线与点互不影响。
  const undone = service.undo()
  assert.equal(documentOf(undone).objects.length, 3)
})

test('曲线 undo/redo 与 save/open：id、计数器、引用稳定', () => {
  const { dir, service } = makeService()
  const circle = createdId(service.create(circleBody([0, 0, 0], [0, 0, 1], 2)))
  const arc = createdId(service.create(arcBody([0, 0, 0], [0, 0, 1], 1, 0, Math.PI)))
  const ellipse = createdId(service.create(ellipseBody([0, 0, 0], [0, 0, 1], 4, 2, 0.25)))
  const spline = createdId(
    service.create(
      splineBody([
        [1, 0, 0],
        [0, 1, 0],
        [-1, 0, 0],
      ]),
    ),
  )

  const radius3 = circleToNurbs([0, 0, 0], [0, 0, 1], 3)
  assert.ok(radius3 !== undefined)
  const updated = service.update({ id: circle, patch: { controlPoints: controlPointsOf(radius3) } })
  assert.equal(updated.status, 200)
  const undone = service.undo()
  assert.equal(undone.status, 200)
  const circlePrimitive = primitiveOf(objectOf(documentOf(undone), circle))
  assert.equal(circlePrimitive.kind, 'circle')
  if (circlePrimitive.kind === 'circle') assert.equal(circlePrimitive.radius, 2)
  const redone = service.redo()
  const redonePrimitive = primitiveOf(objectOf(documentOf(redone), circle))
  assert.equal(redonePrimitive.kind, 'circle')
  if (redonePrimitive.kind === 'circle') assert.equal(redonePrimitive.radius, 3)

  const saved = service.save()
  assert.equal(saved.status, 200)
  assert.equal(saved.body['path'], join(dir, GEO_DOCUMENT_FILENAME))
  const savedDocument = JSON.stringify(documentOf(saved))
  // 删除曲线后再打开，必须回到保存时的文档。
  for (const id of [circle, arc, ellipse, spline]) {
    assert.equal(service.remove({ id }).status, 200)
  }
  const opened = service.open()
  assert.equal(opened.status, 200)
  assert.equal(JSON.stringify(documentOf(opened)), savedDocument)
  assert.equal(historyOf(opened).depth, 0)

  // 新实例（模拟重启）打开同一文件，计数器继续往后编。
  const reopened = createGeoService({ dataDir: dir })
  const secondOpen = reopened.open()
  assert.equal(secondOpen.status, 200)
  assert.equal(JSON.stringify(documentOf(secondOpen)), savedDocument)
  assert.deepEqual(documentOf(secondOpen).counters, { point: 0, curve: 4, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })
  const next = reopened.create(circleBody([0, 0, 0], [0, 0, 1], 1))
  assert.equal(createdId(next), 'cv-5')
})

test('曲线创建：初等提示缺字段 400、几何退化 422（构造不出精确 NURBS）', () => {
  const { service } = makeService()

  // 字段形状（缺字段/类型错/多余字段/未知提示种类）都是 400，字段路径指到 primitive。
  const shapeCases: readonly [Record<string, unknown>, string][] = [
    [{ kind: 'nurbs-curve', primitive: { kind: 'circle', normal: [0, 0, 1], radius: 1 } }, 'primitive.center'],
    [{ kind: 'nurbs-curve', primitive: { kind: 'circle', center: [0, 0, 0], radius: 1 } }, 'primitive.normal'],
    [{ kind: 'nurbs-curve', primitive: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1] } }, 'primitive.radius'],
    [
      { kind: 'nurbs-curve', primitive: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: '1' } },
      'primitive.radius',
    ],
    [
      {
        kind: 'nurbs-curve',
        primitive: { kind: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 1, startAngle: 0 },
      },
      'primitive.endAngle',
    ],
    [
      { kind: 'nurbs-curve', primitive: { kind: 'ellipse', center: [0, 0, 0], normal: [0, 0, 1], minorRadius: 1 } },
      'primitive.majorRadius',
    ],
    [{ kind: 'nurbs-curve', primitive: { kind: 'spline' } }, 'primitive.fitPoints'],
    [
      { kind: 'nurbs-curve', primitive: { kind: 'spline', fitPoints: [[0, 0, 0], [1, 0, 0]], closed: 'yes' } },
      'primitive.closed',
    ],
    [{ kind: 'nurbs-curve', primitive: { kind: 'bezier', points: [] } }, 'primitive.kind'],
    // 每个 kind 的字段白名单不同：椭圆提示不接受 rotation 以外的 circle 字段。
    [
      { kind: 'nurbs-curve', primitive: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 1, rotation: 0 } },
      'primitive.rotation',
    ],
  ]
  for (const [body, field] of shapeCases) {
    const response = service.create(body)
    assert.equal(response.status, 400, JSON.stringify(body))
    assert.equal(errorOf(response).code, 'geo-invalid-parameter')
    assert.equal(errorOf(response).field, field, JSON.stringify(body))
  }

  // 几何退化：构造器返回 undefined → 422 geo-nurbs-curve-invalid（与 store 同档）。
  const degenerateCases: readonly Record<string, unknown>[] = [
    circleBody([0, 0, 0], [0, 0, 0], 1), // 零法向
    circleBody([0, 0, 0], [0, 0, 1], 0), // 零半径
    ellipseBody([0, 0, 0], [0, 0, 1], 1, 2), // 长短轴写反
    splineBody([[0, 0, 0]]), // 拟合点不足
    polylineBody([[0, 0, 0], [1, 0, 0]], true), // 闭合折线少于 3 点
    lineBody([1, 1, 1], [1, 1, 1]), // 端点重合
  ]
  for (const body of degenerateCases) {
    const response = service.create(body)
    assert.equal(response.status, 422, JSON.stringify(body))
    assert.equal(errorOf(response).code, 'geo-nurbs-curve-invalid')
    assert.equal(errorOf(response).field, 'primitive')
  }

  // 以上全部零写入：文档空、历史深度 0。
  assert.equal(documentOf(service.state()).objects.length, 0)
  assert.equal(historyOf(service.state()).depth, 0)
})

/** 响应里的图层列表（`document.layers` 来自 GeoStore 深拷贝）。 */
function layersOf(response: GeoApiResponse): readonly {
  id: string
  name: string
  color?: string
  visible: boolean
  locked: boolean
  order: number
  parentId?: string
}[] {
  return documentOf(response).layers
}

function layerOf(response: GeoApiResponse, id: string): ReturnType<typeof layersOf>[number] {
  const layer = layersOf(response).find((entry) => entry.id === id)
  assert.ok(layer !== undefined, `document 应包含图层 ${id}`)
  return layer
}

test('图层路由：创建/改色/隐藏/锁定/切换当前层，新对象进入当前层', () => {
  const { service } = makeService()
  const created = service.createLayer({ name: '墙体', color: '#112233' })
  assert.equal(created.status, 200)
  assert.equal(created.body['ok'], true)
  assert.equal(createdId(created), 'ly-2')
  assert.equal(layersOf(created).length, 2)
  assert.deepEqual(layerOf(created, 'ly-2'), {
    id: 'ly-2',
    name: '墙体',
    color: '#112233',
    visible: true,
    locked: false,
    order: 1,
  })
  assert.equal(historyOf(created).undoLabel, '创建图层')
  assert.equal(historyOf(created).depth, 1)

  // 当前层仍是默认层：新对象进 ly-1。
  const beforeSwitch = createPoint(service, [0, 0, 0])
  assert.equal(objectOf(documentOf(service.state()), beforeSwitch).layerId, 'ly-1')

  const switched = service.setCurrentLayer({ id: 'ly-2' })
  assert.equal(switched.status, 200)
  assert.equal(documentOf(switched).currentLayerId, 'ly-2')
  assert.equal(historyOf(switched).undoLabel, '切换当前图层')
  const afterSwitch = createPoint(service, [1, 0, 0])
  assert.equal(objectOf(documentOf(service.state()), afterSwitch).layerId, 'ly-2')

  const updated = service.updateLayer({
    id: 'ly-2',
    patch: { name: '承重墙', color: '#AABBCC', visible: false, locked: true, order: 4 },
  })
  assert.equal(updated.status, 200)
  assert.equal(historyOf(updated).undoLabel, '更新图层')
  assert.deepEqual(layerOf(updated, 'ly-2'), {
    id: 'ly-2',
    name: '承重墙',
    color: '#AABBCC',
    visible: false,
    locked: true,
    order: 4,
  })
  // 每条写一条 undo：update → 切层后建点 → 切层 → 建层 逐条回退。
  const undoneUpdate = service.undo()
  assert.deepEqual(layerOf(undoneUpdate, 'ly-2'), {
    id: 'ly-2',
    name: '墙体',
    color: '#112233',
    visible: true,
    locked: false,
    order: 1,
  })
  assert.equal(documentOf(service.undo()).objects.length, 1)
  const undoneSwitch = service.undo()
  assert.equal(documentOf(undoneSwitch).currentLayerId, 'ly-1')
  // 再撤一次“创建点”，最后撤“创建图层”才回到只有默认层。
  assert.equal(documentOf(service.undo()).objects.length, 0)
  const undoneCreate = service.undo()
  assert.equal(layersOf(undoneCreate).length, 1)
  assert.equal(historyOf(undoneCreate).canRedo, true)
})

test('图层参数错误：未知字段 / 空名 / 重名 / 颜色 / 父层不存在 / 成环 → 400|404', () => {
  const { service } = makeService()
  // 字段白名单与类型。
  const extra = service.createLayer({ name: '墙体', foo: 1 })
  assert.equal(extra.status, 400)
  assert.equal(errorOf(extra).code, 'geo-invalid-parameter')
  assert.equal(errorOf(extra).field, 'foo')
  const missingName = service.createLayer({})
  assert.equal(missingName.status, 400)
  assert.equal(errorOf(missingName).field, 'name')
  const badVisible = service.createLayer({ name: '墙体', visible: 'yes' })
  assert.equal(badVisible.status, 400)
  assert.equal(errorOf(badVisible).field, 'visible')
  const badOrder = service.createLayer({ name: '墙体', order: '1' })
  assert.equal(badOrder.status, 400)
  assert.equal(errorOf(badOrder).field, 'order')

  // 文档校验层面的错误：空名/超长/颜色格式 → 400 geo-layer-invalid。
  const emptyName = service.createLayer({ name: '' })
  assert.equal(emptyName.status, 400)
  assert.equal(errorOf(emptyName).field, 'name')
  const longName = service.createLayer({ name: 'x'.repeat(65) })
  assert.equal(longName.status, 400)
  assert.equal(errorOf(longName).code, 'geo-layer-invalid')
  const badColor = service.createLayer({ name: '墙体', color: '#fff' })
  assert.equal(badColor.status, 400)
  assert.equal(errorOf(badColor).code, 'geo-layer-invalid')

  // 重名（不区分大小写）→ 400 geo-layer-name-duplicate。
  assert.equal(service.createLayer({ name: 'Wall' }).status, 200)
  const duplicate = service.createLayer({ name: 'WALL' })
  assert.equal(duplicate.status, 400)
  assert.equal(errorOf(duplicate).code, 'geo-layer-name-duplicate')

  // 父层不存在 → 404 geo-layer-not-found；成环 → 400 geo-layer-cycle。
  const missingParent = service.createLayer({ name: '楼板', parentId: 'ly-9' })
  assert.equal(missingParent.status, 404)
  assert.equal(errorOf(missingParent).code, 'geo-layer-not-found')
  assert.equal(errorOf(missingParent).layerId, 'ly-9')
  const layerA = createdId(service.createLayer({ name: 'A' }))
  const layerB = createdId(service.createLayer({ name: 'B', parentId: layerA }))
  assert.equal(service.updateLayer({ id: layerA, patch: { parentId: layerB } }).status, 400)
  const cycle = service.updateLayer({ id: layerA, patch: { parentId: layerB } })
  assert.equal(errorOf(cycle).code, 'geo-layer-cycle')

  // 未知层：update/current/delete/assign 都是 404；patch 字段白名单。
  for (const response of [
    service.updateLayer({ id: 'ly-9', patch: { name: 'x' } }),
    service.setCurrentLayer({ id: 'ly-9' }),
    service.deleteLayer({ id: 'ly-9' }),
    service.assignLayer({ ids: ['pt-1'], layerId: 'ly-9' }),
  ]) {
    assert.equal(response.status, 404)
    assert.equal(errorOf(response).code, 'geo-layer-not-found')
  }
  const unknownPatch = service.updateLayer({ id: 'ly-1', patch: { color: '#112233', foo: 1 } })
  assert.equal(unknownPatch.status, 400)
  assert.equal(errorOf(unknownPatch).field, 'patch.foo')
  // 所有失败的写零落盘：只有 Wall/A/B 三层。
  assert.equal(layersOf(service.state()).length, 4)
  assert.equal(historyOf(service.state()).depth, 3)
})

test('删除图层：last/current 409、in-use 409 带 objectIds、moveTo 迁移一条 undo', () => {
  const { service } = makeService()
  // 只有默认层：最后一层优先报 last（同时它也是当前层）。
  const last = service.deleteLayer({ id: 'ly-1' })
  assert.equal(last.status, 409)
  assert.equal(errorOf(last).code, 'geo-layer-last')
  assert.equal(errorOf(last).layerId, 'ly-1')

  const wall = createdId(service.createLayer({ name: '墙体' }))
  // 默认层仍是当前层。
  const current = service.deleteLayer({ id: 'ly-1' })
  assert.equal(current.status, 409)
  assert.equal(errorOf(current).code, 'geo-layer-current')

  // 墙体上放对象；切走当前层后删墙体 → in-use 带对象 id。
  assert.equal(service.setCurrentLayer({ id: wall }).status, 200)
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [1, 0, 0])
  assert.equal(service.setCurrentLayer({ id: 'ly-1' }).status, 200)
  const inUse = service.deleteLayer({ id: wall })
  assert.equal(inUse.status, 409)
  const inUseError = errorOf(inUse)
  assert.equal(inUseError.code, 'geo-layer-in-use')
  assert.equal(inUseError.layerId, wall)
  assert.deepEqual(inUseError.objectIds, [p1, p2])
  assert.ok(inUseError.message.includes(wall))

  // moveTo 不存在 → 404；moveTo 自己 → 400。
  const missingMoveTo = service.deleteLayer({ id: wall, moveTo: 'ly-9' })
  assert.equal(missingMoveTo.status, 404)
  assert.equal(errorOf(missingMoveTo).code, 'geo-layer-not-found')
  const selfMoveTo = service.deleteLayer({ id: wall, moveTo: wall })
  assert.equal(selfMoveTo.status, 400)
  assert.equal(errorOf(selfMoveTo).code, 'geo-layer-invalid')

  const depthBefore = historyOf(service.state()).depth
  const deleted = service.deleteLayer({ id: wall, moveTo: 'ly-1' })
  assert.equal(deleted.status, 200)
  assert.equal(deleted.body['deleted'], wall)
  assert.deepEqual(deleted.body['moved'], [p1, p2])
  assert.equal(documentOf(deleted).layers.length, 1)
  assert.equal(objectOf(documentOf(deleted), p1).layerId, 'ly-1')
  // 一条 undo：先移对象再删层，不会出现“对象悬空”的中间态。
  assert.equal(historyOf(deleted).depth, depthBefore + 1)
  const undone = service.undo()
  assert.equal(layersOf(undone).length, 2)
  assert.equal(objectOf(documentOf(undone), p1).layerId, wall)

  // 删除一个空层不需要 moveTo（撤销后墙体又带对象了，这里另建空层）。
  const emptyLayer = createdId(service.createLayer({ name: '空层' }))
  const empty = service.deleteLayer({ id: emptyLayer })
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.body['moved'], [])
})

test('assign：对象批量改层一条 undo；未知对象 404；layerId 参数形状 400', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [1, 0, 0])
  const line = createdId(service.create(explicitCurveBody([p1, p2])))
  const wall = createdId(service.createLayer({ name: '墙体' }))

  const depthBefore = historyOf(service.state()).depth
  const assigned = service.assignLayer({ ids: [p1, line, p1], layerId: wall })
  assert.equal(assigned.status, 200)
  assert.deepEqual(assigned.body['ids'], [p1, line])
  assert.equal(objectOf(documentOf(assigned), p1).layerId, wall)
  assert.equal(objectOf(documentOf(assigned), line).layerId, wall)
  assert.equal(objectOf(documentOf(assigned), p2).layerId, 'ly-1')
  assert.equal(historyOf(assigned).depth, depthBefore + 1)

  const undone = service.undo()
  assert.equal(objectOf(documentOf(undone), p1).layerId, 'ly-1')

  const unknownObject = service.assignLayer({ ids: ['pt-99'], layerId: wall })
  assert.equal(unknownObject.status, 404)
  assert.equal(errorOf(unknownObject).code, 'geo-not-found')
  const badIds = service.assignLayer({ ids: 'pt-1', layerId: wall })
  assert.equal(badIds.status, 400)
  assert.equal(errorOf(badIds).field, 'ids')
  const missingLayer = service.assignLayer({ ids: [p1] })
  assert.equal(missingLayer.status, 400)
  assert.equal(errorOf(missingLayer).field, 'layerId')
  // 空数组是幂等空操作。
  const depthNow = historyOf(service.state()).depth
  assert.deepEqual(service.assignLayer({ ids: [], layerId: wall }).body['ids'], [])
  assert.equal(historyOf(service.state()).depth, depthNow)
})

test('对象创建/更新不接受 layerId：显式 400 指向 layers/assign', () => {
  const { service } = makeService()
  const created = service.create({ kind: 'point', point: [0, 0, 0], layerId: 'ly-1' })
  assert.equal(created.status, 400)
  assert.equal(errorOf(created).code, 'geo-invalid-parameter')
  assert.equal(errorOf(created).field, 'layerId')
  assert.ok(errorOf(created).message.includes('layers/assign'))
  // 创建仍然只进当前层（此处默认层）。
  const p1 = createPoint(service, [0, 0, 0])
  const updated = service.update({ id: p1, patch: { layerId: 'ly-1' } })
  assert.equal(updated.status, 400)
  assert.equal(errorOf(updated).field, 'patch.layerId')
  assert.ok(errorOf(updated).message.includes('layers/assign'))
  // 被拒的请求零写入。
  assert.equal(documentOf(service.state()).objects.length, 1)
  assert.equal(historyOf(service.state()).depth, 1)
})

test('图层保存/打开：v4 原样往返；v1 文档打开时迁移为 v4 并只写 v4', () => {
  const { dir, service } = makeService()
  const wall = createdId(service.createLayer({ name: '墙体', color: '#112233' }))
  service.setCurrentLayer({ id: wall })
  const p1 = createPoint(service, [0, 0, 0])
  const saved = service.save()
  assert.equal(saved.status, 200)
  const savedDocument = JSON.stringify(documentOf(saved))
  assert.equal(objectOf(documentOf(saved), p1).layerId, wall)

  const onDisk = JSON.parse(readFileSync(join(dir, GEO_DOCUMENT_FILENAME), 'utf8')) as {
    version: number
    layers: unknown[]
    currentLayerId: string
    objects: { layerId: string }[]
    counters: Record<string, number>
  }
  assert.equal(onDisk.version, 6)
  assert.equal(onDisk.layers.length, 2)
  assert.equal(onDisk.currentLayerId, wall)
  assert.equal(onDisk.objects[0]?.layerId, wall)
  assert.equal(onDisk.counters['layer'], 2)

  // 删层后再打开：恢复保存时的图层结构。
  service.setCurrentLayer({ id: 'ly-1' })
  assert.equal(service.deleteLayer({ id: wall, moveTo: 'ly-1' }).status, 200)
  const opened = service.open()
  assert.equal(opened.status, 200)
  assert.equal(JSON.stringify(documentOf(opened)), savedDocument)
  assert.equal(historyOf(opened).depth, 0)

  // 新实例打开同一文件：图层/归属/计数器都保留，新对象继续进当前层。
  const reopened = createGeoService({ dataDir: dir })
  const secondOpen = reopened.open()
  assert.equal(secondOpen.status, 200)
  assert.equal(layersOf(secondOpen).length, 2)
  assert.equal(documentOf(secondOpen).currentLayerId, wall)
  const next = reopened.create({ kind: 'point', point: [9, 9, 9] })
  assert.equal(objectOf(documentOf(next), createdId(next)).layerId, wall)

  // v1 文档：曲线统一后**不提供迁移**，打开直接拒绝（geo-version-unsupported）。
  const legacyPath = join(dir, GEO_DOCUMENT_FILENAME)
  writeFileSync(
    legacyPath,
    JSON.stringify({
      format: 'bio-arch',
      version: 1,
      units: 'm',
      tolerance: 1e-6,
      objects: [
        { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
        { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-9' },
      ],
      counters: { point: 1, curve: 1, surface: 0 },
    }),
    'utf8',
  )
  const refused = service.open()
  assert.equal(refused.status, 422)
  assert.equal(errorOf(refused).code, 'geo-open-failed')
  assert.ok(
    (errorOf(refused).issues ?? []).some((issue) => issue.code === 'geo-version-unsupported'),
  )
  // 拒绝打开后内存文档不变；保存写回的仍是 v5。
  assert.equal(objectOf(documentOf(service.state()), p1).layerId, wall)
  assert.equal(service.save().status, 200)
  const rewritten = JSON.parse(readFileSync(legacyPath, 'utf8')) as { version: number }
  assert.equal(rewritten.version, 6)
})

// ─────────────────────────── P172 生成曲面（v4 引用曲线） ───────────────────────────

/** v4 曲面夹具：显式创建曲线（不依赖旧点数组兼容层），返回曲线 id。 */
interface SurfaceCurves {
  extrudeProfile: string
  revolveProfile: string
  loftSections: [string, string]
  sweepProfile: string
  sweepRail: string
  patchBoundaries: [string, string, string, string]
  planarBoundary: string
}

function createSurfaceCurves(service: GeoService): SurfaceCurves {
  // 曲面轮廓/边界/截面都是 nurbs-curve + 闭合（或开放）polyline 提示。
  const curve = (points: readonly (readonly [number, number, number])[], closed: boolean): string =>
    createdId(service.create(polylineBody(points.map((point) => [...point] as Vec3), closed)))
  return {
    extrudeProfile: curve(
      [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0],
      ],
      true,
    ),
    revolveProfile: curve(
      [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
      ],
      true,
    ),
    loftSections: [
      curve(
        [
          [0, 0, 0],
          [2, 0, 0],
          [2, 2, 0],
        ],
        true,
      ),
      curve(
        [
          [0, 0, 3],
          [2, 0, 3],
          [2, 2, 3],
        ],
        true,
      ),
    ],
    sweepProfile: curve(
      [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
      ],
      true,
    ),
    sweepRail: curve(
      [
        [3, 0, 0],
        [3, 0, 1],
        [3, 0, 2],
      ],
      false,
    ),
    patchBoundaries: [
      curve(
        [
          [0, 0, 0],
          [2, 0, 0],
        ],
        false,
      ),
      curve(
        [
          [2, 2, 0],
          [0, 2, 0],
        ],
        false,
      ),
      curve(
        [
          [0, 0, 3],
          [2, 0, 3],
        ],
        false,
      ),
      curve(
        [
          [2, 2, 3],
          [0, 2, 3],
        ],
        false,
      ),
    ],
    planarBoundary: curve(
      [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0],
      ],
      true,
    ),
  }
}

interface SurfaceIds {
  extrude: string
  revolve: string
  loft: string
  sweep: string
  patch: string
}

/** 五种生成曲面各建一个（引用同一组曲线），返回 id。 */
function createFiveSurfaces(service: GeoService, curves: SurfaceCurves): SurfaceIds {
  const extrude = createdId(
    service.create({
      kind: 'extrude-surface',
      profile: curves.extrudeProfile,
      vector: [0, 0, 3],
    }),
  )
  const revolve = createdId(
    service.create({
      kind: 'revolve-surface',
      profile: curves.revolveProfile,
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      angle: Math.PI,
    }),
  )
  const loft = createdId(
    service.create({
      kind: 'loft-surface',
      sections: curves.loftSections,
    }),
  )
  const sweep = createdId(
    service.create({
      kind: 'sweep-surface',
      profile: curves.sweepProfile,
      rail: curves.sweepRail,
    }),
  )
  const patch = createdId(
    service.create({
      kind: 'patch-surface',
      boundaries: curves.patchBoundaries,
    }),
  )
  return { extrude, revolve, loft, sweep, patch }
}

test('曲面创建（v4）：引用曲线、五种 kind 共用 sf- 前缀与 surface 计数器，surface-spec 映射内核口径', () => {
  const { service } = makeService()
  const curves = createSurfaceCurves(service)
  const ids = createFiveSurfaces(service, curves)

  assert.deepEqual(ids, {
    extrude: 'sf-1',
    revolve: 'sf-2',
    loft: 'sf-3',
    sweep: 'sf-4',
    patch: 'sf-5',
  })
  const state = service.state()
  const document = documentOf(state)
  assert.deepEqual(document.counters, {
    point: 0,
    curve: 11,
    surface: 5,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  assert.deepEqual(
    document.objects.filter((object) => object.id.startsWith('sf-')).map((object) => object.kind),
    ['extrude-surface', 'revolve-surface', 'loft-surface', 'sweep-surface', 'patch-surface'],
  )
  assert.deepEqual(historyOf(state).undoLabel, '创建 patch 曲面')

  // surface-spec：文档 kind → 内核 kind，字段与 GeoSurfaceSpec 同名同结构。
  const extrudeSpec = service.surfaceSpec(ids.extrude)
  assert.equal(extrudeSpec.status, 200)
  assert.equal(extrudeSpec.body['objectId'], ids.extrude)
  assert.deepEqual(extrudeSpec.body['spec'], {
    kind: 'extrude',
    profile: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
      [0, 2, 0],
    ],
    vector: [0, 0, 3],
  })
  // 来源 id 由引用推导，随 spec 一起下发（客户端历史/重建用）。
  assert.deepEqual(extrudeSpec.body['sourceIds'], [curves.extrudeProfile])
  const revolveSpec = service.surfaceSpec(ids.revolve)
  assert.equal(revolveSpec.status, 200)
  assert.deepEqual(revolveSpec.body['spec'], {
    kind: 'revolve',
    profile: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
    ],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angle: Math.PI,
  })
  const loftSpec = service.surfaceSpec(ids.loft)
  assert.equal(loftSpec.status, 200)
  assert.equal((loftSpec.body['spec'] as { kind: string }).kind, 'loft')
  const sweepSpec = service.surfaceSpec(ids.sweep)
  assert.equal(sweepSpec.status, 200)
  assert.deepEqual((sweepSpec.body['spec'] as { path: unknown }).path, [
    [3, 0, 0],
    [3, 0, 1],
    [3, 0, 2],
  ])
  const patchSpec = service.surfaceSpec(ids.patch)
  assert.equal(patchSpec.status, 200)
  assert.equal((patchSpec.body['spec'] as { kind: string }).kind, 'patch')

  // 平面面：一条闭合边界曲线 → 内核 planar 点列。
  const planar = createdId(
    service.create({ kind: 'planar-surface', boundaries: curves.planarBoundary }),
  )
  const planarSpec = service.surfaceSpec(planar)
  assert.equal(planarSpec.status, 200)
  assert.deepEqual(planarSpec.body['spec'], {
    kind: 'planar',
    points: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
      [0, 2, 0],
    ],
  })

  // options 随 surface-spec 透出（文档层不解释，内核按已知键读取）。
  const withOptions = createdId(
    service.create({
      kind: 'extrude-surface',
      profile: curves.extrudeProfile,
      vector: [0, 0, 1],
      options: { cap: true, tolerance: 1e-3 },
    }),
  )
  const optionsSpec = service.surfaceSpec(withOptions)
  assert.deepEqual(optionsSpec.body['options'], { cap: true, tolerance: 1e-3 })

  // 响应能直接 JSON 化（客户端不做额外转换）。
  assert.doesNotThrow(() => JSON.stringify(service.state().body))

  // 曲面查询参数的三个错误分支：缺参/未知对象 404/非曲面 400。
  const missing = service.surfaceSpec(null)
  assert.equal(missing.status, 400)
  assert.equal(errorOf(missing).field, 'objectId')
  const blank = service.surfaceSpec('')
  assert.equal(blank.status, 400)
  const unknown = service.surfaceSpec('sf-99')
  assert.equal(unknown.status, 404)
  assert.equal(errorOf(unknown).code, 'geo-not-found')
  const notSurface = service.surfaceSpec(curves.extrudeProfile)
  assert.equal(notSurface.status, 400)
  assert.equal(errorOf(notSurface).field, 'objectId')
  assert.ok(errorOf(notSurface).message.includes('不是曲面'))
})

test('曲面 patch（v4）：曲线引用替换、改曲线后 spec 变化、跨类型字段拒绝', () => {
  const { service } = makeService()
  const curves = createSurfaceCurves(service)
  const ids = createFiveSurfaces(service, curves)

  const extrudeUpdated = service.update({
    id: ids.extrude,
    patch: { vector: [0, 0, 5], style: { name: '拉伸体' }, options: { cap: false } },
  })
  assert.equal(extrudeUpdated.status, 200)
  assert.equal(historyOf(extrudeUpdated).undoLabel, '更新拉伸曲面')
  assert.equal(service.update({ id: ids.revolve, patch: { angle: Math.PI / 2 } }).status, 200)
  // 截面顺序反转（曲线引用替换）。
  assert.equal(
    service.update({
      id: ids.loft,
      patch: { sections: [curves.loftSections[1], curves.loftSections[0]] },
    }).status,
    200,
  )
  // path 是 rail 的旧字段名。
  assert.equal(
    service.update({ id: ids.sweep, patch: { path: curves.patchBoundaries[0] } }).status,
    200,
  )
  const patchUpdated = service.update({
    id: ids.patch,
    patch: {
      boundaries: [
        curves.patchBoundaries[1],
        curves.patchBoundaries[0],
        curves.patchBoundaries[3],
        curves.patchBoundaries[2],
      ],
    },
  })
  assert.equal(patchUpdated.status, 200)
  assert.equal(historyOf(patchUpdated).undoLabel, '更新 patch 曲面')

  // 改轮廓曲线坐标：surface-spec 立即返回新坐标（引用曲线，不缓存 B-rep）。
  // 曲线统一后几何编辑只走极点，极点个数与节点/重数必须一致（同是 4 个）。
  const moved = service.update({
    id: curves.extrudeProfile,
    patch: {
      controlPoints: [
        [9, 9, 9],
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0],
      ],
    },
  })
  assert.equal(moved.status, 200)
  const extrudeSpec = service.surfaceSpec(ids.extrude)
  assert.equal(extrudeSpec.status, 200)
  assert.deepEqual((extrudeSpec.body['spec'] as { profile: unknown }).profile, [
    [9, 9, 9],
    [2, 0, 0],
    [2, 2, 0],
    [0, 2, 0],
  ])
  assert.deepEqual((extrudeSpec.body['options'] as unknown), { cap: false })
  const revolveSpec = service.surfaceSpec(ids.revolve)
  assert.deepEqual((revolveSpec.body['spec'] as { angle: number }).angle, Math.PI / 2)

  // 跨类型字段与未知字段都是 400（白名单按 kind 区分）。
  const crossKind = service.update({
    id: ids.extrude,
    patch: { sections: [curves.loftSections[0]] },
  })
  assert.equal(crossKind.status, 400)
  assert.equal(errorOf(crossKind).field, 'patch.sections')
  const unknownField = service.update({ id: ids.extrude, patch: { colour: '#fff' } })
  assert.equal(unknownField.status, 400)
  assert.equal(errorOf(unknownField).field, 'patch.colour')
  const badVector = service.update({ id: ids.extrude, patch: { vector: [0, 0] } })
  assert.equal(badVector.status, 400)
  assert.equal(errorOf(badVector).field, 'patch.vector')
  const badBoundaries = service.update({
    id: ids.patch,
    patch: { boundaries: [123] },
  })
  assert.equal(badBoundaries.status, 400)
  assert.equal(errorOf(badBoundaries).field, 'patch.boundaries[0]')
  const badOptions = service.update({
    id: ids.extrude,
    patch: { options: { nested: { a: 1 } } },
  })
  assert.equal(badOptions.status, 400)
  assert.equal(errorOf(badOptions).field, 'patch.options.nested')
})

test('曲面非法创建（v4）：字段形状 400、几何约束 422，失败零写入', () => {
  const { service } = makeService()
  const curves = createSurfaceCurves(service)
  const extraPoint = createPoint(service, [0, 0, 0])
  const openCurve = createdId(
    service.create(
      polylineBody([
        [0, 0, 0],
        [1, 0, 0],
        [2, 1, 0],
      ]),
    ),
  )
  const depthBefore = historyOf(service.state()).depth

  // 字段形状（缺字段/类型错/多余字段）→ 400，HTTP 层就停住。
  const badShapes: readonly unknown[] = [
    { kind: 'extrude-surface', vector: [0, 0, 1] },
    { kind: 'extrude-surface', profile: curves.extrudeProfile },
    { kind: 'extrude-surface', profile: 42, vector: [0, 0, 1] },
    {
      kind: 'extrude-surface',
      profile: curves.extrudeProfile,
      vector: [0, 0, 1],
      radius: 1,
    },
    {
      kind: 'revolve-surface',
      profile: curves.revolveProfile,
      axisOrigin: [0, 0, 0],
      angle: 1,
    },
    {
      kind: 'revolve-surface',
      profile: curves.revolveProfile,
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      angle: '1',
    },
    { kind: 'loft-surface', sections: 'cv-1' },
    { kind: 'loft-surface', sections: [curves.loftSections[0], 42] },
    { kind: 'sweep-surface', profile: curves.sweepProfile },
    { kind: 'sweep-surface', profile: curves.sweepProfile, rail: curves.sweepRail, path: curves.sweepRail },
    { kind: 'patch-surface', boundaries: 'cv-1' },
    { kind: 'planar-surface', boundaries: [] },
    { kind: 'extrude-surface', profile: curves.extrudeProfile, vector: [0, 0, 1], options: { nested: { a: 1 } } },
    { kind: 'trimmed-surface', source: 'sf-1', cutters: [], keep: 'middle' },
    { kind: 'joined-surface', sources: 'sf-1' },
  ]
  for (const body of badShapes) {
    const response = service.create(body)
    assert.equal(response.status, 400, JSON.stringify(body))
    assert.equal(errorOf(response).code, 'geo-invalid-parameter')
  }

  // 形状合法但几何/引用不合法 → store 写闸门 422 + issues，不是 400。
  const zeroVector = service.create({
    kind: 'extrude-surface',
    profile: curves.extrudeProfile,
    vector: [0, 0, 0],
  })
  assert.equal(zeroVector.status, 422)
  assert.equal(errorOf(zeroVector).code, 'geo-invalid-document')
  assert.ok(
    (errorOf(zeroVector).issues ?? []).some(
      (issue) => issue.code === 'geo-extrude-surface-invalid',
    ),
  )
  // 旧点数组轮廓里重复同一个点（v4 兼容层仍会建折线，再被校验拒绝）。
  const duplicateProfile = service.create({
    kind: 'extrude-surface',
    profile: [extraPoint, extraPoint, extraPoint],
    vector: [0, 0, 1],
  })
  assert.equal(duplicateProfile.status, 422)
  // 开放曲线不能当闭合轮廓。
  const openProfile = service.create({
    kind: 'extrude-surface',
    profile: openCurve,
    vector: [0, 0, 1],
  })
  assert.equal(openProfile.status, 422)
  assert.ok(
    (errorOf(openProfile).issues ?? []).some(
      (issue) => issue.code === 'geo-extrude-surface-invalid',
    ),
  )
  const badAngle = service.create({
    kind: 'revolve-surface',
    profile: curves.revolveProfile,
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angle: 0,
  })
  assert.equal(badAngle.status, 422)
  assert.ok(
    (errorOf(badAngle).issues ?? []).some((issue) => issue.code === 'geo-revolve-surface-invalid'),
  )
  const singleSection = service.create({
    kind: 'loft-surface',
    sections: [curves.loftSections[0]],
  })
  assert.equal(singleSection.status, 422)
  assert.ok(
    (errorOf(singleSection).issues ?? []).some(
      (issue) => issue.code === 'geo-loft-surface-invalid',
    ),
  )
  // 截面点数不一致（3 点 vs 4 点，文档层能精确点数）。
  const varyingSections = service.create({
    kind: 'loft-surface',
    sections: [curves.loftSections[0], curves.planarBoundary],
  })
  assert.equal(varyingSections.status, 422)
  assert.ok(
    (errorOf(varyingSections).issues ?? []).some(
      (issue) => issue.code === 'geo-loft-surface-invalid',
    ),
  )
  const fiveBoundaries = service.create({
    kind: 'patch-surface',
    boundaries: [
      curves.patchBoundaries[0],
      curves.patchBoundaries[1],
      curves.patchBoundaries[2],
      curves.patchBoundaries[3],
      openCurve,
    ],
  })
  assert.equal(fiveBoundaries.status, 422)
  assert.ok(
    (errorOf(fiveBoundaries).issues ?? []).some(
      (issue) => issue.code === 'geo-patch-surface-invalid',
    ),
  )
  const missingRef = service.create({
    kind: 'extrude-surface',
    profile: ['pt-99', 'pt-98', 'pt-97'],
    vector: [0, 0, 1],
  })
  assert.equal(missingRef.status, 422)
  assert.ok(
    (errorOf(missingRef).issues ?? []).some((issue) => issue.code === 'geo-ref-missing'),
  )
  const missingCurve = service.create({
    kind: 'extrude-surface',
    profile: 'cv-99',
    vector: [0, 0, 1],
  })
  assert.equal(missingCurve.status, 422)

  // 所有失败请求零写入：11 条曲线 + 1 个点 + 1 条开放曲线，历史停在同一深度。
  const state = service.state()
  assert.equal(documentOf(state).objects.length, 13)
  assert.deepEqual(documentOf(state).counters, {
    point: 1,
    curve: 12,
    surface: 0,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  assert.equal(historyOf(state).depth, depthBefore)
})

test('曲面删除保护、保存/打开与 surface-spec（v4）', () => {
  const { dir, service } = makeService()
  const curves = createSurfaceCurves(service)
  const ids = createFiveSurfaces(service, curves)
  const planar = createdId(
    service.create({ kind: 'planar-surface', boundaries: curves.planarBoundary }),
  )
  const depthBefore = historyOf(service.state()).depth

  // 被曲面引用的曲线 409，referrers 按引用关系列出。
  const blocked = service.remove({ id: curves.extrudeProfile })
  assert.equal(blocked.status, 409)
  const error = errorOf(blocked)
  assert.equal(error.code, 'geo-in-use')
  assert.deepEqual(
    (error.referrers ?? []).map((referrer) => ({ id: referrer.id, kind: referrer.kind })),
    [{ id: ids.extrude, kind: 'extrude-surface' }],
  )
  assert.equal(historyOf(service.state()).depth, depthBefore)
  assert.equal(documentOf(service.state()).objects.length, 17)

  // 平面面边界同样受保护。
  assert.equal(service.remove({ id: curves.planarBoundary }).status, 409)
  assert.equal(objectOf(documentOf(service.state()), planar).kind, 'planar-surface')
  // 曲面自身没有被引用：直接删除成功。
  assert.equal(service.remove({ id: ids.sweep }).status, 200)
  const saved = service.save()
  assert.equal(saved.status, 200)
  assert.equal(saved.body['path'], join(dir, GEO_DOCUMENT_FILENAME))
  const savedDocument = JSON.stringify(documentOf(saved))

  // 删除曲面后再打开，必须回到保存时的那份文档（含四种剩余曲面）。
  const opened = service.open()
  assert.equal(opened.status, 200)
  assert.equal(JSON.stringify(documentOf(opened)), savedDocument)
  assert.equal(historyOf(opened).depth, 0)
  const restoredSpec = service.surfaceSpec(ids.patch)
  assert.equal(restoredSpec.status, 200)
  assert.deepEqual(restoredSpec.body['spec'], {
    kind: 'patch',
    boundaries: [
      [
        [0, 0, 0],
        [2, 0, 0],
      ],
      [
        [2, 2, 0],
        [0, 2, 0],
      ],
      [
        [0, 0, 3],
        [2, 0, 3],
      ],
      [
        [2, 2, 3],
        [0, 2, 3],
      ],
    ],
  })
  assert.equal(service.surfaceSpec(ids.sweep).status, 404)

  // 新实例（模拟重启）打开同一文件：计数器继续往后编，id 不复用。
  const reopened = createGeoService({ dataDir: dir })
  assert.equal(reopened.open().status, 200)
  assert.deepEqual(documentOf(reopened.state()).counters, {
    point: 0,
    curve: 11,
    surface: 6,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  const nextCurve = createdId(
    reopened.create(
      polylineBody(
        [
          [0, 0, 0],
          [2, 0, 0],
          [2, 2, 0],
        ],
        true,
      ),
    ),
  )
  assert.equal(nextCurve, 'cv-12')
  const next = reopened.create({
    kind: 'extrude-surface',
    profile: nextCurve,
    vector: [0, 0, 1],
  })
  assert.equal(createdId(next), 'sf-7')
})

test('修剪/缝合曲面 HTTP：surface-spec 返回重建链与 sourceIds，来源保护与保存恢复', () => {
  const { dir, service } = makeService()
  const curves = createSurfaceCurves(service)
  const base1 = createdId(
    service.create({
      kind: 'extrude-surface',
      profile: curves.extrudeProfile,
      vector: [0, 0, 1],
    }),
  )
  const base2 = createdId(
    service.create({
      kind: 'extrude-surface',
      profile: curves.extrudeProfile,
      vector: [0, 0, 2],
    }),
  )
  // 修剪边界用独立的闭合曲线（外边界本身也可当 cutters）。
  const cutter = createdId(
    service.create(
      polylineBody(
        [
          [0.2, 0.2, 0],
          [0.8, 0.2, 0],
          [0.8, 0.8, 0],
        ],
        true,
      ),
    ),
  )
  const trimmed = createdId(
    service.create({
      kind: 'trimmed-surface',
      source: base1,
      cutters: [cutter],
      keep: 'inside',
    }),
  )
  const joined = createdId(
    service.create({ kind: 'joined-surface', sources: [base1, base2] }),
  )

  // 修剪面：来源链 = 基础曲面 + trim（cutter 的闭合多边形随步骤下发）。
  const trimmedSpec = service.surfaceSpec(trimmed)
  assert.equal(trimmedSpec.status, 200)
  assert.equal(trimmedSpec.body['spec'], undefined)
  assert.deepEqual(trimmedSpec.body['sourceIds'], [base1, cutter])
  const trimmedSteps = trimmedSpec.body['steps'] as readonly {
    type: string
    keep?: string
    cutters?: readonly { objectId: string; points: readonly unknown[] }[]
  }[]
  assert.equal(trimmedSteps[0]?.type, 'surface')
  assert.equal(trimmedSteps[1]?.type, 'trim')
  assert.equal(trimmedSteps[1]?.keep, 'inside')
  assert.equal(trimmedSteps[1]?.cutters?.[0]?.objectId, cutter)
  assert.equal(trimmedSteps[1]?.cutters?.[0]?.points.length, 3)

  // 缝合面：各来源曲面步骤 + sew。
  const joinedSpec = service.surfaceSpec(joined)
  assert.equal(joinedSpec.status, 200)
  assert.deepEqual(joinedSpec.body['sourceIds'], [base1, base2])
  const joinedSteps = joinedSpec.body['steps'] as readonly { type: string }[]
  assert.equal(joinedSteps.filter((step) => step.type === 'surface').length, 2)
  assert.equal(joinedSteps[joinedSteps.length - 1]?.type, 'sew')

  // 来源保护：被修剪/缝合引用的曲面不能删；cutter 也不能删。
  const blockedSource = service.remove({ id: base1 })
  assert.equal(blockedSource.status, 409)
  assert.deepEqual(
    (errorOf(blockedSource).referrers ?? []).map((referrer) => referrer.id).sort(),
    [trimmed, joined].sort(),
  )
  assert.equal(service.remove({ id: cutter }).status, 409)

  // 字段形状错误 400；语义错误 422，且零写入。
  const depthBefore = historyOf(service.state()).depth
  assert.equal(
    service.create({ kind: 'trimmed-surface', source: base1, cutters: [cutter], keep: 'middle' })
      .status,
    400,
  )
  assert.equal(
    service.create({ kind: 'trimmed-surface', source: base1, cutters: [], keep: 'inside' })
      .status,
    422,
  )
  assert.equal(
    service.create({ kind: 'joined-surface', sources: [base1] }).status,
    422,
  )
  assert.equal(historyOf(service.state()).depth, depthBefore)

  // 保存/重开：重建链与 keep 保持，id 不复用。
  assert.equal(service.save().status, 200)
  const reopened = createGeoService({ dataDir: dir })
  assert.equal(reopened.open().status, 200)
  const reopenedTrimmed = reopened.surfaceSpec(trimmed)
  assert.equal(reopenedTrimmed.status, 200)
  const reopenedSteps = reopenedTrimmed.body['steps'] as readonly { type: string; keep?: string }[]
  assert.equal(reopenedSteps[1]?.type, 'trim')
  assert.equal(reopenedSteps[1]?.keep, 'inside')
  const nextCurve = createdId(
    reopened.create(
      polylineBody(
        [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
        ],
        true,
      ),
    ),
  )
  assert.equal(nextCurve, 'cv-13')
})

test('打开旧版本文档：v1–v4 一律拒绝（geo-version-unsupported），不迁移不猜测', () => {
  const { dir, service } = makeService()
  const documentPath = join(dir, GEO_DOCUMENT_FILENAME)
  // 曲线统一后文档版本只有 v5：旧版本文档的曲线字段（line/polyline kine 等）
  // 与 v5 结构不兼容，唯一可操作的改法是用新版客户端重新导出。
  const legacyDocument = {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [2, 0, 0] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
    ],
    counters: { point: 2, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
  }
  for (const version of [1, 2, 3, 4]) {
    writeFileSync(documentPath, JSON.stringify({ ...legacyDocument, version }), 'utf8')
    const opened = service.open()
    assert.equal(opened.status, 422, `v${version} 应被拒绝`)
    const error = errorOf(opened)
    assert.equal(error.code, 'geo-open-failed')
    assert.ok(
      (error.issues ?? []).some((issue) => issue.code === 'geo-version-unsupported'),
      `v${version} 应带 geo-version-unsupported`,
    )
    // 拒绝打开不能污染内存文档（仍是空文档、无历史）。
    assert.equal(documentOf(service.state()).objects.length, 0)
    assert.equal(historyOf(service.state()).depth, 0)
  }

  // v5 文档打开时迁移到 v6：曲线仍是 nurbs-curve（无 primitive 提示，不猜类型）。
  const circle = circleToNurbs([0, 0, 0], [0, 0, 1], 1)
  assert.ok(circle !== undefined)
  writeFileSync(
    documentPath,
    JSON.stringify({
      ...legacyDocument,
      version: 5,
      objects: [
        { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
        { ...circle, id: 'cv-1', layerId: 'ly-1' },
      ],
      counters: { point: 1, curve: 1, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
    }),
    'utf8',
  )
  const reopened = service.open()
  assert.equal(reopened.status, 200)
  const document = documentOf(reopened)
  assert.equal(document.version, 6)
  assert.equal(document.objects.filter((object) => object.kind === 'nurbs-curve').length, 1)
})

test('曲线链 HTTP：trim/offset 创建、curve-spec 顺序、引用跟随与更新', () => {
  const { service } = makeService()
  const baseShape = circleToNurbs([0, 0, 0], [0, 0, 1], 2)
  assert.ok(baseShape !== undefined)
  const circle = createdId(service.create(circleBody([0, 0, 0], [0, 0, 1], 2)))
  const trimmedResponse = service.create({
    kind: 'trimmed-curve',
    source: circle,
    start: 0,
    end: 0.5,
  })
  assert.equal(trimmedResponse.status, 200)
  const trimmed = createdId(trimmedResponse)
  const offsetResponse = service.create({
    kind: 'offset-curve',
    source: trimmed,
    distance: 0.5,
  })
  assert.equal(offsetResponse.status, 200)
  const offset = createdId(offsetResponse)
  assert.equal(circle, 'cv-1')
  assert.equal(trimmed, 'cv-2')
  assert.equal(offset, 'cv-3')
  assert.deepEqual(documentOf(offsetResponse).counters, {
    point: 0,
    curve: 3,
    surface: 0,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  assert.equal(historyOf(offsetResponse).undoLabel, '创建偏移曲线')

  // curve-spec：base 坐标 + 从内到外的 trim/offset，字段与内核 GeoCurveSpec 同构。
  const spec = service.curveSpec(offset)
  assert.equal(spec.status, 200)
  assert.equal(spec.body['ok'], true)
  assert.equal(spec.body['objectId'], offset)
  assert.deepEqual(spec.body['steps'], [
    { type: 'base', spec: curveBaseSpec(baseShape) },
    { type: 'trim', start: 0, end: 0.5 },
    { type: 'offset', distance: 0.5 },
  ])
  // base 曲线本身只有一步 base，UI 可直接 createNurbsCurve(spec)。
  const baseSpec = service.curveSpec(circle)
  assert.equal(baseSpec.status, 200)
  assert.deepEqual(baseSpec.body['steps'], [{ type: 'base', spec: curveBaseSpec(baseShape) }])
  assert.doesNotThrow(() => JSON.stringify(spec.body))

  // 改 base 曲线几何（极点整体换成圆心 (3,4,0) 的圆）：curve-spec 立即跟随。
  const movedShape = circleToNurbs([3, 4, 0], [0, 0, 1], 2)
  assert.ok(movedShape !== undefined)
  assert.equal(
    service.update({ id: circle, patch: { controlPoints: controlPointsOf(movedShape) } }).status,
    200,
  )
  const movedSpec = service.curveSpec(offset)
  assert.equal(movedSpec.status, 200)
  const movedSteps = movedSpec.body['steps'] as { type: string; spec?: unknown }[]
  assert.deepEqual(movedSteps[0], { type: 'base', spec: curveBaseSpec(movedShape) })

  // 更新只接受 start/end/distance/style；source 不可改（结构上避免成环）。
  const trimmedUpdated = service.update({
    id: trimmed,
    patch: { start: 0.25, end: 0.75, style: { name: '上半段' } },
  })
  assert.equal(trimmedUpdated.status, 200)
  assert.equal(historyOf(trimmedUpdated).undoLabel, '更新修剪曲线')
  const offsetUpdated = service.update({ id: offset, patch: { distance: 1 } })
  assert.equal(offsetUpdated.status, 200)
  assert.equal(historyOf(offsetUpdated).undoLabel, '更新偏移曲线')
  const updatedSpec = service.curveSpec(offset)
  assert.deepEqual(updatedSpec.body['steps'], [
    { type: 'base', spec: curveBaseSpec(movedShape) },
    { type: 'trim', start: 0.25, end: 0.75 },
    { type: 'offset', distance: 1 },
  ])

  const sourcePatch = service.update({ id: offset, patch: { source: trimmed } })
  assert.equal(sourcePatch.status, 400)
  assert.equal(errorOf(sourcePatch).field, 'patch.source')
  const crossKindPatch = service.update({ id: offset, patch: { start: 0.1 } })
  assert.equal(crossKindPatch.status, 400)
  assert.equal(errorOf(crossKindPatch).field, 'patch.start')
  const unknownPatch = service.update({ id: offset, patch: { distance: 0.5, colour: '#fff' } })
  assert.equal(unknownPatch.status, 400)
  assert.equal(errorOf(unknownPatch).field, 'patch.colour')
})

test('曲线链 HTTP 错误：缺参 400、未知对象 404、非曲线目标 400、非法参数 422', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const circle = createdId(service.create(circleBody([0, 0, 0], [0, 0, 1], 2)))
  // 曲线统一后直线也是 nurbs-curve：curve-spec 能直接给 base（不再是 400）。
  const line = createdId(service.create(lineBody([0, 0, 0], [1, 0, 0])))
  const lineShape = lineToNurbs([0, 0, 0], [1, 0, 0])
  assert.ok(lineShape !== undefined)

  // 查询参数：缺参/空串 400，未知对象 404，点对象 400 且原因可操作。
  for (const value of [null, '']) {
    const missing = service.curveSpec(value)
    assert.equal(missing.status, 400)
    assert.equal(errorOf(missing).field, 'objectId')
  }
  const unknown = service.curveSpec('cv-99')
  assert.equal(unknown.status, 404)
  assert.equal(errorOf(unknown).code, 'geo-not-found')
  const notCurve = service.curveSpec(p1)
  assert.equal(notCurve.status, 400)
  assert.ok(errorOf(notCurve).message.includes('不能生成 curve spec'))
  const lineSpec = service.curveSpec(line)
  assert.equal(lineSpec.status, 200)
  assert.deepEqual(lineSpec.body['steps'], [{ type: 'base', spec: curveBaseSpec(lineShape) }])

  // 字段形状（缺字段/类型错/多余字段）→ 400，HTTP 层就停住。
  const missingStart = service.create({ kind: 'trimmed-curve', source: circle, end: 0.5 })
  assert.equal(missingStart.status, 400)
  assert.equal(errorOf(missingStart).field, 'start')
  const badStart = service.create({
    kind: 'trimmed-curve',
    source: circle,
    start: '0',
    end: 0.5,
  })
  assert.equal(badStart.status, 400)
  assert.equal(errorOf(badStart).field, 'start')
  const badDistance = service.create({ kind: 'offset-curve', source: circle, distance: '1' })
  assert.equal(badDistance.status, 400)
  assert.equal(errorOf(badDistance).field, 'distance')
  const extraField = service.create({
    kind: 'trimmed-curve',
    source: circle,
    start: 0,
    end: 0.5,
    distance: 1,
  })
  assert.equal(extraField.status, 400)
  assert.equal(errorOf(extraField).field, 'distance')

  // 几何/引用约束交给写闸门：422 且 issues 带具体曲线码。
  // 修剪源必须是曲线：拿点当来源 → geo-trimmed-curve-invalid。
  const pointSource = service.create({
    kind: 'trimmed-curve',
    source: p1,
    start: 0,
    end: 0.5,
  })
  assert.equal(pointSource.status, 422)
  assert.ok(
    (errorOf(pointSource).issues ?? []).some(
      (issue) => issue.code === 'geo-trimmed-curve-invalid',
    ),
  )
  const emptyRange = service.create({
    kind: 'trimmed-curve',
    source: circle,
    start: 0.8,
    end: 0.2,
  })
  assert.equal(emptyRange.status, 422)
  assert.ok(
    (errorOf(emptyRange).issues ?? []).some(
      (issue) => issue.code === 'geo-trimmed-curve-invalid',
    ),
  )
  const zeroDistance = service.create({
    kind: 'offset-curve',
    source: circle,
    distance: 0,
  })
  assert.equal(zeroDistance.status, 422)
  assert.ok(
    (errorOf(zeroDistance).issues ?? []).some(
      (issue) => issue.code === 'geo-offset-curve-invalid',
    ),
  )
  const missingRef = service.create({
    kind: 'trimmed-curve',
    source: 'cv-99',
    start: 0,
    end: 0.5,
  })
  assert.equal(missingRef.status, 422)
  assert.ok(
    (errorOf(missingRef).issues ?? []).some((issue) => issue.code === 'geo-ref-missing'),
  )
})

test('曲线链删除 409/force 级联与保存/打开恢复', () => {
  const { dir, service } = makeService()
  const circle = createdId(service.create(circleBody([0, 0, 0], [0, 0, 1], 2)))
  const trimmed = createdId(
    service.create({ kind: 'trimmed-curve', source: circle, start: 0, end: 0.5 }),
  )
  const offset = createdId(
    service.create({ kind: 'offset-curve', source: trimmed, distance: 0.5 }),
  )
  const depthBefore = historyOf(service.state()).depth

  // 删除被引用的源曲线 → 409 + referrers，零写入。
  const blocked = service.remove({ id: circle })
  assert.equal(blocked.status, 409)
  assert.equal(errorOf(blocked).code, 'geo-in-use')
  assert.deepEqual(
    (errorOf(blocked).referrers ?? []).map((referrer) => referrer.id),
    [trimmed],
  )
  assert.equal(historyOf(service.state()).depth, depthBefore)
  assert.equal(documentOf(service.state()).objects.length, 3)

  // 保存后 force 级联删除：offset → trimmed → circle，一条 undo。
  assert.equal(service.save().status, 200)
  assert.equal(service.save().body['path'], join(dir, GEO_DOCUMENT_FILENAME))
  const forced = service.remove({ id: circle, force: true })
  assert.equal(forced.status, 200)
  assert.deepEqual(
    new Set(forced.body['deleted'] as string[]),
    new Set([offset, trimmed, circle]),
  )
  assert.equal(documentOf(forced).objects.length, 0)
  assert.equal(historyOf(forced).depth, depthBefore + 1)

  // 打开保存的文件：链、id 与计数器都恢复（open 清历史）。
  const opened = service.open()
  assert.equal(opened.status, 200)
  assert.equal(historyOf(opened).depth, 0)
  assert.deepEqual(documentOf(opened).counters, {
    point: 0,
    curve: 3,
    surface: 0,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  const restored = service.curveSpec(offset)
  assert.equal(restored.status, 200)
  assert.equal((restored.body['steps'] as unknown[]).length, 3)

  // 新实例（模拟重启）打开同一文件：计数器继续往后编，id 不复用。
  const reopened = createGeoService({ dataDir: dir })
  assert.equal(reopened.open().status, 200)
  const next = reopened.create({ kind: 'offset-curve', source: offset, distance: -0.5 })
  assert.equal(createdId(next), 'cv-4')
})

test('批量创建 HTTP：objects/batch 顺序分配 id、一条 undo、undo 一次全撤', () => {
  const { service } = makeService()
  const batch = service.createBatch({
    objects: [
      { kind: 'point', point: [0, 0, 0] },
      { kind: 'point', point: [4, 0, 0] },
      circleBody([0, 0, 0], [0, 0, 1], 1.5),
      // 同批前向引用：显式 NURBS 的极点按点 id 引用本批新建的 pt-1/pt-2。
      explicitCurveBody(['pt-1', 'pt-2']),
    ],
  })
  assert.equal(batch.status, 200)
  assert.equal(batch.body['ok'], true)
  // id 与请求顺序一一对应；同批里的前向引用（圆引用同批 pt-1）合法。
  assert.deepEqual(batch.body['ids'], ['pt-1', 'pt-2', 'cv-1', 'cv-2'])
  assert.deepEqual(documentOf(batch).counters, {
    point: 2,
    curve: 2,
    surface: 0,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  assert.equal(documentOf(batch).objects.length, 4)
  assert.equal(historyOf(batch).depth, 1)
  assert.equal(historyOf(batch).undoLabel, '批量创建几何对象')

  // 一次 undo 把整批撤回，悬空引用不会留在文档里。
  const undone = service.undo()
  assert.equal(documentOf(undone).objects.length, 0)
  assert.equal(historyOf(undone).depth, 0)
  assert.equal(historyOf(undone).canRedo, true)
  // redo 恢复整批（一条历史对应整批）。
  const redone = service.redo()
  assert.equal(documentOf(redone).objects.length, 4)
  assert.deepEqual(documentOf(redone).counters, {
    point: 2,
    curve: 2,
    surface: 0,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
})

test('批量创建 HTTP：任一 spec 非法 → 400/422 且零写入（含空批与多余字段）', () => {
  const { service } = makeService()
  // 形状非法：第 2 条曲线的 primitive 缺 end → 400，字段定位到 objects[1].primitive.end。
  const malformed = service.createBatch({
    objects: [
      { kind: 'point', point: [0, 0, 0] },
      { kind: 'nurbs-curve', primitive: { kind: 'line', start: [0, 0, 0] } },
    ],
  })
  assert.equal(malformed.status, 400)
  assert.equal(errorOf(malformed).code, 'geo-invalid-parameter')
  assert.equal(errorOf(malformed).field, 'objects[1].primitive.end')
  assert.equal(documentOf(service.state()).objects.length, 0)
  assert.equal(historyOf(service.state()).depth, 0)

  // 语义非法（引用缺失）→ 422，整批零写入；同批合法对象也不会半途落盘。
  const missingRef = service.createBatch({
    objects: [
      { kind: 'point', point: [0, 0, 0] },
      explicitCurveBody(['pt-1', 'pt-9']),
    ],
  })
  assert.equal(missingRef.status, 422)
  assert.ok(
    (errorOf(missingRef).issues ?? []).some((issue) => issue.code === 'geo-ref-missing'),
  )
  assert.equal(documentOf(service.state()).objects.length, 0)
  assert.equal(historyOf(service.state()).depth, 0)

  // 几何非法（半径 0，构造不出精确 NURBS）同样整批回滚：422 + 曲线码。
  const badGeometry = service.createBatch({
    objects: [
      { kind: 'point', point: [1, 2, 3] },
      circleBody([1, 2, 3], [0, 0, 1], 0),
    ],
  })
  assert.equal(badGeometry.status, 422)
  assert.equal(errorOf(badGeometry).code, 'geo-nurbs-curve-invalid')
  assert.equal(documentOf(service.state()).objects.length, 0)
  assert.equal(historyOf(service.state()).depth, 0)

  // 空批与多余顶层字段都是 400（空批不产生“什么都没改”的 undo）。
  assert.equal(service.createBatch({ objects: [] }).status, 400)
  const extraField = service.createBatch({ objects: [], extra: true })
  assert.equal(extraField.status, 400)
  assert.equal(errorOf(extraField).field, 'extra')
  assert.equal(service.createBatch({ objects: 'nope' }).status, 400)
  assert.equal(service.createBatch(null).status, 400)
  assert.equal(historyOf(service.state()).depth, 0)
})

test('批量创建 HTTP：分割曲线场景一次建 N+1 段，共享同一条 undo', () => {
  const { service } = makeService()
  const circle = createdId(service.create(circleBody([0, 0, 0], [0, 0, 1], 2)))
  const depthBefore = historyOf(service.state()).depth
  const segments = service.createBatch({
    objects: [
      { kind: 'trimmed-curve', source: circle, start: 0, end: 0.25 },
      { kind: 'trimmed-curve', source: circle, start: 0.25, end: 0.5 },
      { kind: 'trimmed-curve', source: circle, start: 0.5, end: 1 },
    ],
  })
  assert.equal(segments.status, 200)
  assert.deepEqual(segments.body['ids'], ['cv-2', 'cv-3', 'cv-4'])
  assert.equal(historyOf(segments).depth, depthBefore + 1)
  assert.equal(documentOf(segments).objects.length, 4)
  // 三段都引用同一条源曲线；删源曲线仍被 409 拦住。
  assert.equal(service.remove({ id: circle }).status, 409)
  // 一次 undo 撤掉三段，源曲线保留。
  const undone = service.undo()
  assert.equal(documentOf(undone).objects.length, 1)
  assert.equal(historyOf(undone).depth, depthBefore)
})

/* ─────────────────── 曲线内核桥（P174/M2b） ─────────────────── */

const CURVE_INFO = {
  curveId: 'curve-1',
  kind: 'circle' as const,
  length: 12.5,
  bounds: { min: [0, 0, 0] as const, max: [1, 1, 0] as const },
}

/** 节点编辑的缺省成功结果：3 极点二次曲线插入 u=0.5 后的结构。 */
const KNOT_EDIT_RESULT: GeoCurveKnotEditResult = {
  degree: 2,
  rational: false,
  periodic: false,
  poles: [
    [0, 0, 0],
    [1, 1, 0],
    [2, 1, 0],
    [4, 0, 0],
  ],
  weights: null,
  knots: [0, 0.5, 1],
  multiplicities: [3, 1, 3],
  info: {
    curveId: 'curve-1',
    kind: 'nurbs',
    length: 12.5,
    bounds: { min: [0, 0, 0], max: [4, 2, 0] },
  },
}

/**
 * 假内核：只记录调用、返回固定几何。
 *
 * 真 OCCT 的数值由 worker 集成测试覆盖；这里钉的是 HTTP 契约——body 怎么变成
 * 内核参数、响应里放哪个字段、内核错误映射成几。
 */
function makeCurveKernel(
  calls: unknown[][],
  overrides: {
    createError?: unknown
    intersectError?: unknown
    intersections?: readonly object[]
    /** 投影返回值；`null` 表示内核找不到最近点。缺省给一个固定投影。 */
    projection?: GeoCurveProjection | null
    projectError?: unknown
    /** 真 NURBS 建曲线失败（422/503）时抛出的错误。 */
    nurbsCreateError?: unknown
    /** 节点编辑的返回值；缺省给一份合法的插入结果。 */
    knotEditResult?: unknown
    /** 节点编辑抛出的错误（400/404/422/503 原样映射）。 */
    knotError?: unknown
    /** 等分返回值；缺省给一份合法的 4 段圆结果。 */
    division?: unknown
    /** 等分抛出的错误。 */
    divideError?: unknown
  } = {},
): GeoCurveKernel {
  return {
    async createGeoCurve(spec: GeoCurveSpec) {
      calls.push(['create', spec])
      if (overrides.createError !== undefined) throw overrides.createError
      return { ...CURVE_INFO, kind: spec.kind }
    },
    // 阶段 B 的控制点方法只由 worker 集成测试覆盖；HTTP 层这里给最小替身，
    // 保证类型上仍是完整 GeoCurveKernel（参数类型由上下文推断）。
    async createGeoNurbsCurve(spec) {
      calls.push(['nurbs-create', spec])
      if (overrides.nurbsCreateError !== undefined) throw overrides.nurbsCreateError
      return { ...CURVE_INFO, kind: 'nurbs' }
    },
    async readGeoCurveControlPoints(curveId) {
      calls.push(['control-points', curveId])
      return null
    },
    async setGeoCurvePoles(curveId, edits) {
      calls.push(['set-poles', curveId, edits])
      return { ...CURVE_INFO }
    },
    async setGeoCurveWeights(curveId, edits) {
      calls.push(['set-weights', curveId, edits])
      return { ...CURVE_INFO }
    },
    async insertGeoCurveKnot(curveId, u, times) {
      calls.push(['insert-knot', curveId, u, times])
      if (overrides.knotError !== undefined) throw overrides.knotError
      // 坏形状用例故意传入不满足 GeoCurveKnotEditResult 的对象；HTTP 层的职责
      // 正是把它挡成 422，所以这里显式放宽成 unknown 再断言。
      return (overrides.knotEditResult ?? KNOT_EDIT_RESULT) as GeoCurveKnotEditResult
    },
    async removeGeoCurveKnot(curveId, index, times) {
      calls.push(['remove-knot', curveId, index, times])
      if (overrides.knotError !== undefined) throw overrides.knotError
      return (overrides.knotEditResult ?? KNOT_EDIT_RESULT) as GeoCurveKnotEditResult
    },
    async disposeGeoCurve(curveId: string) {
      calls.push(['dispose', curveId])
      return true
    },
    async tessellateGeoCurve() {
      calls.push(['tessellate'])
      return { points: [], closed: false, length: 0 }
    },
    async projectPointToGeoCurve(curveId: string, point: readonly [number, number, number]) {
      calls.push(['project', curveId, [...point]])
      if (overrides.projectError !== undefined) throw overrides.projectError
      if (overrides.projection === null) return null
      return overrides.projection ?? { point: [2, 0, 0], distance: 1, parameter: 0.25 }
    },
    async intersectGeoCurves(a: string, b: string) {
      calls.push(['intersect', a, b])
      if (overrides.intersectError !== undefined) throw overrides.intersectError
      return [...(overrides.intersections ?? [])] as never
    },
    async divideGeoCurve(curveId: string, request: { segments?: number; distance?: number }) {
      calls.push(['divide', curveId, request])
      if (overrides.divideError !== undefined) throw overrides.divideError
      return (overrides.division ?? {
        points: [
          { point: [2, 0, 0], parameter: 0 },
          { point: [0, 2, 0], parameter: 0.25 },
        ],
        segments: 4,
        length: 4 * Math.PI,
        remainder: 0,
        closed: true,
      }) as never
    },
    async splitGeoCurve(curveId: string, parameters: readonly number[]) {
      calls.push(['split', curveId, parameters])
      return []
    },
    async trimGeoCurve(curveId: string, start: number, end: number) {
      calls.push(['trim', curveId, start, end])
      return { ...CURVE_INFO, curveId: 'curve-2', parameterRange: [start, end] as const }
    },
    async offsetGeoCurve(curveId: string, distance: number) {
      calls.push(['offset', curveId, distance])
      return { ...CURVE_INFO, curveId: 'curve-3' }
    },
  }
}

test('曲线内核 HTTP：create/trim/offset/intersect/dispose 的参数与响应', async () => {
  const calls: unknown[][] = []
  const service = createGeoCurveService(
    makeCurveKernel(calls, {
      intersections: [
        { point: [1, 0, 0], parameterA: 0.25, parameterB: 0.75, separation: 1e-14 },
      ],
    }),
  )
  const created = await service.create({
    kind: 'circle',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    radius: 2,
  })
  assert.equal(created.status, 200)
  assert.equal(created.body['ok'], true)
  assert.equal((created.body['curve'] as { curveId: string }).curveId, 'curve-1')
  assert.deepEqual(calls[0], [
    'create',
    { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 2 },
  ])

  const trimmed = await service.trim({ curveId: 'curve-1', start: 0.25, end: 0.75 })
  assert.equal(trimmed.status, 200)
  assert.deepEqual((trimmed.body['segment'] as { parameterRange: unknown }).parameterRange, [
    0.25, 0.75,
  ])
  assert.deepEqual(calls[1], ['trim', 'curve-1', 0.25, 0.75])

  const offset = await service.offset({ curveId: 'curve-1', distance: -0.5 })
  assert.equal(offset.status, 200)
  assert.equal((offset.body['curve'] as { curveId: string }).curveId, 'curve-3')
  assert.deepEqual(calls[2], ['offset', 'curve-1', -0.5])

  const intersected = await service.intersect({ a: 'curve-1', b: 'curve-3' })
  assert.equal(intersected.status, 200)
  assert.equal((intersected.body['intersections'] as unknown[]).length, 1)
  assert.deepEqual(calls[3], ['intersect', 'curve-1', 'curve-3'])

  const disposed = await service.dispose({ curveId: 'curve-1' })
  assert.equal(disposed.status, 200)
  assert.equal(disposed.body['disposed'], true)
  assert.deepEqual(calls[4], ['dispose', 'curve-1'])
})

test('曲线内核 HTTP：kind=nurbs 分流到 createGeoNurbsCurve（200/400/422）', async () => {
  const NURBS_BODY = {
    kind: 'nurbs',
    degree: 2,
    poles: [
      [0, 0, 0],
      [2, 2, 0],
      [4, 0, 0],
    ],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  }
  const calls: unknown[][] = []
  const service = createGeoCurveService(makeCurveKernel(calls))
  const created = await service.create(NURBS_BODY)
  assert.equal(created.status, 200)
  assert.equal(created.body['ok'], true)
  assert.equal((created.body['curve'] as { curveId: string }).curveId, 'curve-1')
  // 内核拿到的是 GeoNurbsCurveSpec（不含 HTTP 的 kind 字段），一次调用。
  assert.deepEqual(calls[0], ['nurbs-create', {
    degree: 2,
    poles: [
      [0, 0, 0],
      [2, 2, 0],
      [4, 0, 0],
    ],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  }])

  // 400：字段形状错误在进内核前判掉，零内核调用。
  const missingPeriodic = await service.create({
    kind: 'nurbs',
    degree: 2,
    poles: [
      [0, 0, 0],
      [2, 2, 0],
      [4, 0, 0],
    ],
    knots: [0, 1],
    multiplicities: [3, 3],
  })
  assert.equal(missingPeriodic.status, 400)
  assert.equal(errorOf(missingPeriodic).code, 'geo-invalid-parameter')
  assert.equal(errorOf(missingPeriodic).field, 'periodic')
  const shortMults = await service.create({ ...NURBS_BODY, multiplicities: [3] })
  assert.equal(shortMults.status, 400)
  assert.equal(errorOf(shortMults).field, 'multiplicities')
  const tooFewPoles = await service.create({
    ...NURBS_BODY,
    poles: [
      [0, 0, 0],
      [1, 1, 0],
    ],
  })
  assert.equal(tooFewPoles.status, 400)
  assert.equal(errorOf(tooFewPoles).field, 'poles')
  assert.equal(calls.length, 1, '400 不调用内核')

  // 422：内核构造失败（OCCT）原样保留 code/message。
  const failed = createGeoCurveService(
    makeCurveKernel([], {
      nurbsCreateError: solidError('solid-operation-failed', 'Geom_BSplineCurve 构造失败', 'spec'),
    }),
  )
  const failure = await failed.create(NURBS_BODY)
  assert.equal(failure.status, 422)
  assert.equal(errorOf(failure).code, 'solid-operation-failed')
  assert.match(errorOf(failure).message, /Geom_BSplineCurve 构造失败/)
})

test('曲线内核 HTTP：insert-knot/remove-knot 成功帧、参数错误 400 与坏结果 422', async () => {
  const calls: unknown[][] = []
  const service = createGeoCurveService(makeCurveKernel(calls))

  // 插入：times 缺省由服务端补 1；响应把 controlPoints 与 info 摊平成两个块，
  // curveId 用请求 id（节点编辑是同一 id 的重建）。
  const inserted = await service.insertKnot({ curveId: 'curve-1', u: 0.5 })
  assert.equal(inserted.status, 200)
  assert.equal(inserted.body['ok'], true)
  assert.equal(inserted.body['curveId'], 'curve-1')
  const insertedPoints = inserted.body['controlPoints'] as Record<string, unknown>
  assert.equal(insertedPoints['degree'], 2)
  assert.equal(insertedPoints['rational'], false)
  assert.equal(insertedPoints['periodic'], false)
  assert.equal((insertedPoints['poles'] as unknown[]).length, 4)
  assert.equal(insertedPoints['weights'], null, '非有理曲线 weights 必须是 null，不是空数组')
  assert.deepEqual(insertedPoints['knots'], [0, 0.5, 1])
  assert.deepEqual(insertedPoints['multiplicities'], [3, 1, 3])
  const insertedInfo = inserted.body['info'] as Record<string, unknown>
  assert.equal(insertedInfo['length'], 12.5)
  assert.deepEqual(insertedInfo['bounds'], { min: [0, 0, 0], max: [4, 2, 0] })
  assert.deepEqual(calls[0], ['insert-knot', 'curve-1', 0.5, 1])

  const insertedTimes = await service.insertKnot({ curveId: 'curve-1', u: 0.25, times: 2 })
  assert.equal(insertedTimes.status, 200)
  assert.deepEqual(calls[1], ['insert-knot', 'curve-1', 0.25, 2])

  // 删除：index 1 基、times 缺省 1；同样返回完整控制点。
  const removed = await service.removeKnot({ curveId: 'curve-1', index: 2 })
  assert.equal(removed.status, 200)
  assert.equal(removed.body['ok'], true)
  assert.equal(
    ((removed.body['controlPoints'] as Record<string, unknown>)['poles'] as unknown[]).length,
    4,
  )
  assert.deepEqual(calls[2], ['remove-knot', 'curve-1', 2, 1])
  const removedTimes = await service.removeKnot({ curveId: 'curve-1', index: 2, times: 1 })
  assert.equal(removedTimes.status, 200)
  assert.deepEqual(calls[3], ['remove-knot', 'curve-1', 2, 1])

  // 400：形状/参数在进内核前判掉，零内核调用；field 指到具体输入。
  const shapeCases: Array<[unknown, string, string]> = [
    [{ u: 0.5 }, 'curveId', '缺 curveId'],
    [{ curveId: '', u: 0.5 }, 'curveId', '空 curveId'],
    [{ curveId: 'curve-1', u: '0.5' }, 'u', 'u 不是数字'],
    [{ curveId: 'curve-1', u: Number.NaN }, 'u', 'u 是 NaN'],
    [{ curveId: 'curve-1', u: 0.5, times: 0 }, 'times', 'times=0'],
    [{ curveId: 'curve-1', u: 0.5, times: 1.5 }, 'times', 'times 非整数'],
    [{ curveId: 'curve-1', index: 0 }, 'index', 'index=0'],
    [{ curveId: 'curve-1', index: 1.5 }, 'index', 'index 非整数'],
    [{ curveId: 'curve-1', index: 2, times: -1 }, 'times', 'times<0'],
  ]
  const callsBeforeShape = calls.length
  for (const [body, field, label] of shapeCases) {
    const response = body !== null && typeof body === 'object' && 'u' in body
      ? await service.insertKnot(body)
      : await service.removeKnot(body)
    assert.equal(response.status, 400, label)
    assert.equal(errorOf(response).code, 'geo-invalid-parameter', label)
    assert.equal(errorOf(response).field, field, label)
  }
  assert.equal(calls.length, callsBeforeShape, '400 不调用内核')

  // 400：请求体不是对象（insert/remove 都必须先判）。
  assert.equal((await service.insertKnot(null)).status, 400)
  assert.equal((await service.removeKnot([])).status, 400)

  // 非 NURBS：内核抛 solid-invalid-parameter → 400，message 原文透出（不伪造成 422）。
  const nonNurbs = createGeoCurveService(
    makeCurveKernel([], {
      knotError: solidError(
        'solid-invalid-parameter',
        '节点编辑只支持 spline / nurbs 曲线：圆是解析二次曲线。',
        'curveId',
      ),
    }),
  )
  const rejected = await nonNurbs.insertKnot({ curveId: 'curve-1', u: 0.5 })
  assert.equal(rejected.status, 400)
  assert.equal(errorOf(rejected).code, 'solid-invalid-parameter')
  assert.match(errorOf(rejected).message, /圆是解析二次曲线/)

  // 422：内核不能保形删除 / 结果坏形状。
  const failed = createGeoCurveService(
    makeCurveKernel([], {
      knotError: solidError('solid-operation-failed', 'RemoveKnot 无法保持曲线几何', 'index'),
    }),
  )
  const removeFailure = await failed.removeKnot({ curveId: 'curve-1', index: 2 })
  assert.equal(removeFailure.status, 422)
  assert.equal(errorOf(removeFailure).code, 'solid-operation-failed')
  assert.match(errorOf(removeFailure).message, /无法保持曲线几何/)

  const badShape = createGeoCurveService(
    makeCurveKernel([], {
      // 极点数组与 degree 不匹配：不能把坏结构交给客户端写进文档。
      knotEditResult: {
        ...KNOT_EDIT_RESULT,
        poles: [[0, 0, 0]],
      },
    }),
  )
  const malformed = await badShape.insertKnot({ curveId: 'curve-1', u: 0.5 })
  assert.equal(malformed.status, 422)
  assert.equal(errorOf(malformed).code, 'solid-operation-failed')
  assert.match(errorOf(malformed).message, /节点编辑结果不完整/)

  const nanPole = createGeoCurveService(
    makeCurveKernel([], {
      knotEditResult: {
        ...KNOT_EDIT_RESULT,
        poles: [[0, 0, 0], [1, 1, 0], [Number.NaN, 1, 0], [4, 0, 0]],
      },
    }),
  )
  const badPole = await nanPole.removeKnot({ curveId: 'curve-1', index: 2 })
  assert.equal(badPole.status, 422, 'NaN 极点不能被当成坐标透出')
})

test('曲线内核 HTTP：形状/参数错误 400，内核错误原文与状态码原样透出', async () => {
  const calls: unknown[][] = []
  const service = createGeoCurveService(makeCurveKernel(calls))

  // spec 语义由 bio-solid 解析器判（零法向）。
  const badSpec = await service.create({ kind: 'circle', center: [0, 0, 0], normal: [0, 0, 0], radius: 2 })
  assert.equal(badSpec.status, 400)
  assert.equal(errorOf(badSpec).code, 'geo-invalid-parameter')
  assert.equal(errorOf(badSpec).field, 'normal')
  // 参数范围（start>=end、distance=0）同样 400，且不调内核。
  assert.equal((await service.trim({ curveId: 'curve-1', start: 0.5, end: 0.5 })).status, 400)
  assert.equal((await service.offset({ curveId: 'curve-1', distance: 0 })).status, 400)
  assert.equal((await service.intersect({ a: 'curve-1' })).status, 400)
  assert.equal((await service.dispose({ curveId: '' })).status, 400)
  assert.equal(calls.length, 0)

  // 内核 503（wasm 未就绪）与 422（OCCT 失败）保留 code/message。
  const disabled = createGeoCurveService(
    makeCurveKernel([], {
      createError: solidError('solid-kernel-unavailable', '三维内核未就绪：缺少 OCCT wasm', 'kernel'),
    }),
  )
  const unavailable = await disabled.create({
    kind: 'circle',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    radius: 2,
  })
  assert.equal(unavailable.status, 503)
  assert.equal(errorOf(unavailable).code, 'solid-kernel-unavailable')
  assert.match(errorOf(unavailable).message, /缺少 OCCT wasm/)

  const failed = createGeoCurveService(
    makeCurveKernel([], {
      intersectError: solidError('solid-operation-failed', 'BRepAlgoAPI_Section 失败', 'a'),
    }),
  )
  const intersectFailure = await failed.intersect({ a: 'curve-1', b: 'curve-2' })
  assert.equal(intersectFailure.status, 422)
  assert.equal(errorOf(intersectFailure).code, 'solid-operation-failed')
  assert.match(errorOf(intersectFailure).message, /BRepAlgoAPI_Section/)
})

test('曲线内核 HTTP：divide 二选一校验、响应透出 division（只读）', async () => {
  const calls: unknown[][] = []
  const service = createGeoCurveService(makeCurveKernel(calls))
  const divided = await service.divide({
    curveId: 'curve-1',
    request: { segments: 4 },
  })
  assert.equal(divided.status, 200)
  assert.equal(divided.body['ok'], true)
  const division = divided.body['division'] as { points: unknown[]; segments: number }
  assert.equal(division.segments, 4)
  assert.equal(division.points.length, 2)
  assert.deepEqual(calls[0], ['divide', 'curve-1', { segments: 4 }])

  for (const body of [
    { curveId: 'curve-1', request: { segments: 2.5 } },
    { curveId: 'curve-1', request: { distance: 0 } },
    { curveId: 'curve-1', request: { segments: 4, distance: 1 } },
    { curveId: '', request: { segments: 4 } },
    { curveId: 'curve-1', request: { segments: 4 }, extra: true },
    { curveId: 'curve-1' },
  ]) {
    const rejected = await service.divide(body)
    assert.equal(rejected.status, 400, JSON.stringify(body))
    assert.equal(errorOf(rejected).code, 'geo-invalid-parameter', JSON.stringify(body))
  }
})

test('曲线内核 HTTP：self-intersect 能力位 false → 503、true → 200；warnings 透传', async () => {
  // wasm/native 没有 curveSelfIntersect：能力闸门在进内核前回 503，内核零调用。
  const gatedCalls: unknown[][] = []
  const gated = createGeoCurveService(makeCurveKernel(gatedCalls), {
    capabilities: wasmKernelCapabilities('opencascade.js@1.1.1'),
  })
  const blocked = await gated.selfIntersect({ curveId: 'curve-1' })
  assert.equal(blocked.status, 503)
  assert.equal(errorOf(blocked).code, 'solid-kernel-unavailable')
  assert.equal(errorOf(blocked).field, 'feature')
  assert.equal(gatedCalls.length, 0)

  // geom 能力位 true + 替身自交接口：成功体摊平为 {ok, points, warnings}。
  const points = [
    { point: [1, 1, 0] as const, parameterA: 0.25, parameterB: 0.75, transverse: true },
  ]
  const warnings = ['相切自触：替身告警原文']
  const seen: unknown[][] = []
  const selfIntersect = {
    async selfIntersectGeoCurve(curveId: string, options?: { tolerance?: number }) {
      seen.push([curveId, options])
      return { points, warnings }
    },
  }
  const service = createGeoCurveService(makeCurveKernel([]), {
    capabilities: geomKernelCapabilities('geom-sidecar@0.1.0'),
    selfIntersect,
  })
  const accepted = await service.selfIntersect({ curveId: 'curve-1', tolerance: 1e-9 })
  assert.equal(accepted.status, 200)
  assert.deepEqual(accepted.body, { ok: true, points, warnings })
  assert.deepEqual(seen[0], ['curve-1', { tolerance: 1e-9 }])

  // 缺省 tolerance 不夹带字段；400 是请求形状错误，仍在内核之前判掉。
  await service.selfIntersect({ curveId: 'curve-1' })
  assert.deepEqual(seen[1], ['curve-1', undefined])
  for (const body of [{ curveId: 'curve-1', tolerance: 0 }, { curveId: 'curve-1', tolerance: 'x' }, {}]) {
    const rejected = await service.selfIntersect(body)
    assert.equal(rejected.status, 400, JSON.stringify(body))
    assert.equal(errorOf(rejected).code, 'geo-invalid-parameter')
  }

  // 内核错误原样映射：solid-body-not-found → 404。
  const missing = createGeoCurveService(makeCurveKernel([]), {
    capabilities: geomKernelCapabilities('geom-sidecar@0.1.0'),
    selfIntersect: {
      async selfIntersectGeoCurve() {
        throw solidError('solid-body-not-found', '曲线 curve-9 不存在', 'curveId')
      },
    },
  })
  const notFound = await missing.selfIntersect({ curveId: 'curve-9' })
  assert.equal(notFound.status, 404)
  assert.equal(errorOf(notFound).code, 'solid-body-not-found')
  assert.equal(errorOf(notFound).field, 'curveId')
})

test('曲线内核路由：POST 十个动作；非 POST / 未知动作 / 未知路径 404', () => {
  assert.deepEqual(resolveGeoCurveRoute('POST', '/api/geo/curve'), {
    kind: 'action',
    action: 'create',
  })
  for (const action of [
    'trim',
    'offset',
    'intersect',
    'project',
    'insert-knot',
    'remove-knot',
    'divide',
    'self-intersect',
    'dispose',
  ] as const) {
    assert.deepEqual(resolveGeoCurveRoute('POST', `/api/geo/curve/${action}`), {
      kind: 'action',
      action,
    })
  }
  const notPost = resolveGeoCurveRoute('GET', '/api/geo/curve')
  assert.equal(notPost.kind, 'response')
  if (notPost.kind === 'response') {
    assert.equal(notPost.response.status, 404)
    assert.equal(
      (notPost.response.body['error'] as { code: string }).code,
      'geo-curve-unknown-route',
    )
  }
  const unknownAction = resolveGeoCurveRoute('POST', '/api/geo/curve/split')
  assert.equal(unknownAction.kind, 'response')
  if (unknownAction.kind === 'response') assert.equal(unknownAction.response.status, 404)
  // curve-spec 不是内核路由（文档层只读查询），不会误进这里。
  const specRoute = resolveGeoCurveRoute('POST', '/api/geo/curve-spec')
  assert.equal(specRoute.kind, 'response')
})

test('曲线内核 HTTP：project 投影参数、404/422 与 400 形状错误', async () => {
  const calls: unknown[][] = []
  const service = createGeoCurveService(
    makeCurveKernel(calls, {
      projection: { point: [2, 0, 0], distance: 1, parameter: 0.25 },
    }),
  )
  const projected = await service.project({ curveId: 'curve-1', point: [3, 0, 0] })
  assert.equal(projected.status, 200)
  assert.equal(projected.body['ok'], true)
  // 摊平响应：point/distance/parameter 直接在 body 上。
  assert.deepEqual(projected.body['point'], [2, 0, 0])
  assert.equal(projected.body['distance'], 1)
  assert.equal(projected.body['parameter'], 0.25)
  assert.deepEqual(calls[0], ['project', 'curve-1', [3, 0, 0]])

  // 形状错误 400，且不调内核：未知字段 / 缺 curveId / 坐标不是三个有限数。
  const unknownField = await service.project({ curveId: 'curve-1', point: [0, 0, 0], extra: 1 })
  assert.equal(unknownField.status, 400)
  assert.equal(errorOf(unknownField).code, 'geo-invalid-parameter')
  assert.equal(errorOf(unknownField).field, 'extra')
  const missingId = await service.project({ point: [0, 0, 0] })
  assert.equal(missingId.status, 400)
  assert.equal(errorOf(missingId).field, 'curveId')
  const badPoint = await service.project({ curveId: 'curve-1', point: [0, Number.NaN, 0] })
  assert.equal(badPoint.status, 400)
  assert.equal(errorOf(badPoint).field, 'point')
  assert.equal(calls.length, 1)

  // 曲线不存在：内核 solid-body-not-found → 404，code/message 原样。
  const notFound = createGeoCurveService(
    makeCurveKernel([], {
      projectError: solidError('solid-body-not-found', '曲线 curve-9 不存在', 'curveId'),
    }),
  )
  const missing = await notFound.project({ curveId: 'curve-9', point: [0, 0, 0] })
  assert.equal(missing.status, 404)
  assert.equal(errorOf(missing).code, 'solid-body-not-found')
  assert.match(errorOf(missing).message, /curve-9/)

  // 内核返回 null / 坏形状 → 422，不把 undefined 当坐标透出。
  const nullProjection = createGeoCurveService(
    makeCurveKernel([], { projection: null }),
  )
  const nullResult = await nullProjection.project({ curveId: 'curve-1', point: [0, 0, 0] })
  assert.equal(nullResult.status, 422)
  assert.equal(errorOf(nullResult).code, 'solid-operation-failed')
  const badProjection = createGeoCurveService(
    makeCurveKernel([], {
      // 内核/worker 版本不匹配时可能给出缺参数的坏结果。
      projection: { point: [1, 2, 3], distance: Number.NaN, parameter: 0.5 },
    }),
  )
  const badResult = await badProjection.project({ curveId: 'curve-1', point: [0, 0, 0] })
  assert.equal(badResult.status, 422)
  assert.match(errorOf(badResult).message, /投影结果不完整/)

  // 内核越界的归一化参数（-1e-16 / 1+ε）夹紧到 [0,1]。
  const clamped = createGeoCurveService(
    makeCurveKernel([], {
      projection: { point: [0, 0, 0], distance: 0, parameter: 1.0000000000000002 },
    }),
  )
  const clampedResult = await clamped.project({ curveId: 'curve-1', point: [0, 0, 0] })
  assert.equal(clampedResult.status, 200)
  assert.equal(clampedResult.body['parameter'], 1)
})

// ─────────────────────── 网格文档对象（P176/M5b） ───────────────────────

/** 单位立方体：8 顶点、12 三角，体积 = 1 m³。 */
function cubeGeometry(): { positions: Float32Array; indices: Uint32Array } {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ])
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ])
  return { positions, indices }
}

test('网格 HTTP：创建/state/更新；计数由服务端重算、一条 undo', () => {
  const { service } = makeService()
  const cube = cubeGeometry()
  const encoded = encodeMesh(cube.positions, cube.indices)

  // 故意传错计数：服务端应从 base64 重算，而不是信任客户端。
  const created = service.create({
    kind: 'mesh',
    positionsBase64: encoded.positionsBase64,
    indicesBase64: encoded.indicesBase64,
    triangleCount: 999,
    vertexCount: 999,
  })
  assert.equal(created.status, 200)
  const id = createdId(created)
  assert.equal(id, 'ms-1')
  const document = documentOf(created)
  assert.equal(document.counters.mesh, 1)
  assert.equal(historyOf(created).undoLabel, '创建网格')
  assert.equal(historyOf(created).depth, 1)

  const def = objectOf(document, id)
  assert.ok(def.kind === 'mesh')
  assert.equal(def.vertexCount, 8)
  assert.equal(def.triangleCount, 12)
  assert.equal(def.positionsBase64, encoded.positionsBase64)

  // GET state 会带网格（base64 较大，M5b 再优化分页/压缩）。
  const state = service.state()
  assert.equal(state.status, 200)
  const stateMesh = objectOf(documentOf(state), id)
  assert.ok(stateMesh.kind === 'mesh')
  assert.equal(meshVolume(stateMesh), 1)

  // 更新：positions 整体替换 + style，服务端重新编码，计数保持。
  const moved = new Float32Array(cube.positions)
  for (let index = 0; index < moved.length; index += 1) moved[index] = (moved[index] ?? 0) + 1
  const movedEncoded = encodeMesh(moved, cube.indices)
  const updated = service.update({
    id,
    patch: { positionsBase64: movedEncoded.positionsBase64, style: { color: '#abcdef' } },
  })
  assert.equal(updated.status, 200)
  assert.equal(historyOf(updated).undoLabel, '更新网格')
  const updatedMesh = objectOf(documentOf(updated), id)
  assert.ok(updatedMesh.kind === 'mesh')
  assert.deepEqual(meshBounds(updatedMesh), { min: [1, 1, 1], max: [2, 2, 2] })
  assert.deepEqual(updatedMesh.style, { color: '#abcdef' })
  assert.equal(updatedMesh.triangleCount, 12)

  // 只给 indices 的补丁：与现有 positions 合并后再解码，不会把 positions 抹掉。
  const indicesOnly = service.update({
    id,
    patch: { indicesBase64: encoded.indicesBase64 },
  })
  assert.equal(indicesOnly.status, 200)
  const indicesMesh = objectOf(documentOf(indicesOnly), id)
  assert.ok(indicesMesh.kind === 'mesh')
  assert.deepEqual(meshBounds(indicesMesh), { min: [1, 1, 1], max: [2, 2, 2] })

  // 补 normals：长度必须匹配顶点数；随后改顶点数但不再给 normals 时自动丢弃。
  const normals = new Float32Array(24)
  const withNormals = service.update({
    id,
    patch: { normalsBase64: encodeMesh(normals, new Uint32Array()).positionsBase64 },
  })
  assert.equal(withNormals.status, 200)
  const normalsMesh = objectOf(documentOf(withNormals), id)
  assert.ok(normalsMesh.kind === 'mesh')
  assert.ok(normalsMesh.normalsBase64 !== undefined)

  const trianglePositions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const triangleIndices = new Uint32Array([0, 1, 2])
  const triangleEncoded = encodeMesh(trianglePositions, triangleIndices)
  const shrunk = service.update({
    id,
    patch: {
      positionsBase64: triangleEncoded.positionsBase64,
      indicesBase64: triangleEncoded.indicesBase64,
    },
  })
  assert.equal(shrunk.status, 200)
  const shrunkMesh = objectOf(documentOf(shrunk), id)
  assert.ok(shrunkMesh.kind === 'mesh')
  assert.equal(shrunkMesh.vertexCount, 3)
  assert.equal(shrunkMesh.normalsBase64, undefined)

  // 删除网格不涉及引用保护；计数器不回退，undo 可恢复。
  const deleted = service.remove({ id })
  assert.equal(deleted.status, 200)
  assert.equal(documentOf(deleted).objects.length, 0)
  assert.equal(documentOf(deleted).counters.mesh, 1)
  const undone = service.undo()
  assert.equal(objectOf(documentOf(undone), id).kind, 'mesh')
})

test('网格 HTTP：坏 base64/未知字段 400、索引越界 422 且零写入；保存/打开恢复', () => {
  const { dir, service } = makeService()
  const cube = cubeGeometry()
  const encoded = encodeMesh(cube.positions, cube.indices)

  // 解不开的 base64 是请求形状问题 → 400，且不落任何对象。
  const badBase64 = service.create({
    kind: 'mesh',
    positionsBase64: '!!!!',
    indicesBase64: encoded.indicesBase64,
  })
  assert.equal(badBase64.status, 400)
  assert.equal(errorOf(badBase64).field, 'positionsBase64')

  const missing = service.create({ kind: 'mesh', positionsBase64: encoded.positionsBase64 })
  assert.equal(missing.status, 400)

  const unknownField = service.create({
    kind: 'mesh',
    positionsBase64: encoded.positionsBase64,
    indicesBase64: encoded.indicesBase64,
    bones: [],
  })
  assert.equal(unknownField.status, 400)
  assert.equal(documentOf(service.state()).objects.length, 0)

  // 解码成功但索引越界 → 校验器 422，issues 带 geo-mesh-invalid。
  const badIndices = new Uint32Array(cube.indices)
  badIndices[0] = 8
  const outOfRange = encodeMesh(cube.positions, badIndices)
  const invalid = service.create({
    kind: 'mesh',
    positionsBase64: outOfRange.positionsBase64,
    indicesBase64: outOfRange.indicesBase64,
  })
  assert.equal(invalid.status, 422)
  const issueCodes = (errorOf(invalid).issues ?? []).map((issue) => issue.code)
  assert.ok(issueCodes.includes('geo-mesh-invalid'))
  assert.equal(documentOf(service.state()).objects.length, 0)

  // 合法的保存 → 新实例打开：网格字节、计数与体积都恢复。
  const created = service.create({
    kind: 'mesh',
    positionsBase64: encoded.positionsBase64,
    indicesBase64: encoded.indicesBase64,
    style: { name: '立方体' },
  })
  assert.equal(created.status, 200)
  assert.equal(service.save().status, 200)

  const reopened = createGeoService({ dataDir: dir })
  const opened = reopened.open()
  assert.equal(opened.status, 200)
  const mesh = objectOf(documentOf(opened), createdId(created))
  assert.ok(mesh.kind === 'mesh')
  assert.deepEqual(meshBounds(mesh), { min: [0, 0, 0], max: [1, 1, 1] })
  assert.equal(meshVolume(mesh), 1)
  assert.deepEqual([...decodeMeshDef(mesh).indices], [...cube.indices])
  assert.deepEqual(mesh.style, { name: '立方体' })
  assert.deepEqual(documentOf(opened).counters.mesh, 1)

  // patch 不接受 triangleCount/vertexCount（服务端重算，客户端不能改写）。
  const patchCounts = reopened.update({ id: mesh.id, patch: { triangleCount: 1 } })
  assert.equal(patchCounts.status, 400)
})

/* ───────────────────── 3dm 导入/导出（M6/P183） ───────────────────── */

/**
 * 2 层父子 + 点/圆/椭圆/样条：覆盖“图层树保留 + 圆/椭圆几何 + 不支持的
 * 表示（样条按 NURBS 落盘）会产生 warning”三类决策点。
 *
 * 用 `export3dm` 生成夹具而不是手改字节：夹具本身就是 bio-3dm 的导出产物，
 * 与真实 3dm 走同一条 rhino3dm wasm 路径。
 */
function threeDmFixtureDocument(): ArchDocument {
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [
      { id: 'ly-1', name: '结构', color: '#ff8000', visible: true, locked: false, order: 0 },
      { id: 'ly-2', name: '梁', visible: true, locked: false, order: 1, parentId: 'ly-1' },
    ],
    currentLayerId: 'ly-1',
    counters: { point: 3, curve: 3, surface: 0, mesh: 0, annotation: 0, layer: 2, block: 0 },
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-2', point: [2, 0, 0] },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [1, 1, 0] },
      // 曲线统一：圆/椭圆/样条都是 nurbs-curve，初等参数在 primitive 提示里。
      fixtureCurve('cv-1', 'ly-1', circleToNurbs([0, 0, 0], [0, 0, 1], 0.5)),
      fixtureCurve('cv-2', 'ly-2', ellipseToNurbs([2, 0, 0], [0, 0, 1], 1, 0.4, 0.2)),
      fixtureCurve(
        'cv-3',
        'ly-2',
        splineToNurbs([[0, 0, 0], [2, 0, 0], [1, 1, 0]], false),
      ),
    ],
  }
}

/** 3dm 夹具里的曲线：把构造器结果补上文档身份字段。 */
function fixtureCurve(
  id: string,
  layerId: string,
  shape: GeoNurbsCurveShape | undefined,
): GeoObjectDef {
  assert.ok(shape !== undefined, `夹具曲线 ${id} 构造失败`)
  return { ...shape, id, layerId }
}

test('3dm HTTP：导入替换文档并清历史；导出往返层数/对象数稳定', () => {
  const { service } = makeService()
  // 先制造一条历史：导入后必须连“撤销”一起清掉，不能撤销回导入前的文档。
  const before = service.create({ kind: 'point', point: [9, 9, 9] })
  assert.equal(before.status, 200)
  assert.equal(historyOf(before).depth, 1)

  const exportedFixture = export3dm(threeDmFixtureDocument())
  const imported = service.import3dm({
    bytesBase64: Buffer.from(exportedFixture.bytes).toString('base64'),
  })
  assert.equal(imported.status, 200)
  const document = documentOf(imported)
  assert.equal(document.layers.length, 2)
  assert.equal(document.layers[1]?.parentId, 'ly-1')
  assert.equal(document.objects.length, 6, '3 点 + 圆 + 椭圆 + 样条')
  assert.equal(document.counters.curve, 3)
  const history = historyOf(imported)
  assert.equal(history.depth, 0, '导入不是可撤销的编辑')
  assert.equal(history.canUndo, false)
  assert.equal(history.canRedo, false)
  // 曲线统一 Stage 2：导入只产出 nurbs-curve；圆/椭圆能分类出初等提示，
  // 以控制点写出的样条是自由 NURBS（没有提示）。不再有“样条按控制点近似”告警。
  const curves = document.objects.filter(
    (object) =>
      object.kind === 'arc' ||
      object.kind === 'ellipse' ||
      object.kind === 'polyline' ||
      object.kind === 'line' ||
      object.kind === 'nurbs-curve',
  )
  assert.equal(curves.length, 3)
  // v6：3dm 导入直接落成类型化曲线（圆 → arc、椭圆 → ellipse、样条 → nurbs-curve）。
  assert.deepEqual(
    curves.map((object) => object.kind).sort(),
    ['arc', 'ellipse', 'nurbs-curve'],
  )
  const warnings = imported.body['warnings']
  assert.ok(Array.isArray(warnings), '导入响应必须带 warnings 数组')
  assert.equal(warnings.length, 0, `3dm 往返不应产生告警：${JSON.stringify(warnings)}`)

  // 导出当前文档：文件名固定 model.3dm，字节能被 bio-3dm 读回。
  const exported = service.export3dm()
  assert.equal(exported.status, 200)
  assert.equal(exported.body['filename'], 'model.3dm')
  const exportedWarnings = exported.body['warnings']
  assert.ok(Array.isArray(exportedWarnings), '导出响应必须带 warnings 数组')
  assert.equal(exportedWarnings.length, 0)
  const base64 = exported.body['bytesBase64']
  assert.ok(typeof base64 === 'string' && base64.length > 0, '导出响应必须带非空字节')
  const roundtrip = import3dm(new Uint8Array(Buffer.from(base64, 'base64')))
  assert.equal(roundtrip.document.layers.length, 2)
  assert.equal(roundtrip.document.objects.length, 6)
  assert.deepEqual(
    roundtrip.document.layers.map((layer) => layer.name),
    ['结构', '梁'],
  )
})

test('3dm HTTP（M0）：{source:path} 读盘后与上传同一条导入链路；越界/未开放 403', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-3dm-source-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const exportedFixture = export3dm(threeDmFixtureDocument())
  const file = join(dir, 'fixture.3dm')
  writeFileSync(file, exportedFixture.bytes)

  const capabilities = {
    upload: true as const,
    localFiles: true,
    serverFiles: false,
    maxUploadBytes: 200 * 1024 * 1024,
    roots: [dir],
  }
  const resolved = await resolveFileSourceRequest(
    { source: { kind: 'path', path: file } },
    { capabilities },
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok !== true) return
  // 服务端读到的字节与上传完全等价：`geoService.import3dm` 只认 bytesBase64。
  const { service } = makeService()
  const imported = service.import3dm(resolved.payload)
  assert.equal(imported.status, 200)
  assert.equal(documentOf(imported).objects.length, 6)

  const outside = await resolveFileSourceRequest(
    { source: { kind: 'path', path: '/etc/passwd' } },
    { capabilities },
  )
  assert.equal(outside.ok, false)
  if (outside.ok === false) {
    assert.equal(outside.error.code, 'file-path-outside-roots')
    assert.equal(outside.error.status, 403)
  }

  // Web 部署缺省：没有根 → localFiles=false，路径一律 403。
  const unavailable = await resolveFileSourceRequest(
    { source: { kind: 'path', path: file } },
    { capabilities: { ...capabilities, localFiles: false, roots: [] } },
  )
  assert.equal(unavailable.ok, false)
  if (unavailable.ok === false) {
    assert.equal(unavailable.error.code, 'local-files-unavailable')
    assert.equal(unavailable.error.status, 403)
  }
})

test('3dm HTTP：坏文件 400 geo-3dm-invalid、请求形状 400，均零写入', () => {
  const { service } = makeService()
  const seeded = service.create({ kind: 'point', point: [1, 2, 3] })
  assert.equal(seeded.status, 200)
  const before = serializeArchDocument(documentOf(service.state()))
  const historyBefore = historyOf(service.state())

  const notThreeDm = service.import3dm({
    bytesBase64: Buffer.from('这不是 3dm').toString('base64'),
  })
  assert.equal(notThreeDm.status, 400)
  assert.equal(errorOf(notThreeDm).code, 'geo-3dm-invalid')
  assert.equal(documentOf(service.state()).objects.length, 1)
  assert.deepEqual(historyOf(service.state()), historyBefore)

  // 解不出字节的 base64 也走同一出口：最终都是“不是可用的 3dm”。
  const badBase64 = service.import3dm({ bytesBase64: '!!!!' })
  assert.equal(badBase64.status, 400)
  assert.equal(errorOf(badBase64).code, 'geo-3dm-invalid')

  const missing = service.import3dm({})
  assert.equal(missing.status, 400)
  assert.equal(errorOf(missing).code, 'geo-invalid-parameter')
  assert.equal(errorOf(missing).field, 'bytesBase64')

  const unknownField = service.import3dm({
    bytesBase64: Buffer.from('x').toString('base64'),
    path: '/tmp/model.3dm',
  })
  assert.equal(unknownField.status, 400)
  assert.equal(errorOf(unknownField).field, 'path')

  // 每次失败都必须零写入：文档与历史保持导入前那一份。
  assert.equal(serializeArchDocument(documentOf(service.state())), before)
  assert.deepEqual(historyOf(service.state()), historyBefore)
})

test('批量更新 HTTP：update/batch 一条 undo，引用跟随，undo 一次全还原', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  const line = createdId(service.create(explicitCurveBody([p1, p2])))
  const circle = createdId(service.create(circleBody([0, 2, 0], [0, 0, 1], 1)))
  const radius25 = circleToNurbs([0, 2, 0], [0, 0, 1], 2.5)
  assert.ok(radius25 !== undefined)
  const depthBefore = historyOf(service.state()).depth

  const batch = service.updateBatch({
    patches: [
      { id: p1, patch: { point: [1, 1, 0] } },
      { id: p2, patch: { point: [4, 5, 0] } },
      // 曲线几何只走极点；注意批量补丁里的点 id 按**批前**文档解析，
      // 所以这里直接给坐标（与点的移动结果一致）。
      { id: line, patch: { controlPoints: [[1, 1, 0] as Vec3, [4, 5, 0] as Vec3] } },
      { id: circle, patch: { controlPoints: controlPointsOf(radius25) } },
    ],
  })
  assert.equal(batch.status, 200)
  assert.equal(batch.body['ok'], true)
  // ids 与 patches 顺序一一对应，客户端据此保持选择/定位。
  assert.deepEqual(batch.body['ids'], [p1, p2, line, circle])
  assert.equal(historyOf(batch).depth, depthBefore + 1)
  assert.equal(historyOf(batch).undoLabel, '批量更新几何对象')
  assert.equal(historyOf(batch).canRedo, false)
  assert.deepEqual(resolvePoint(documentOf(batch), p1), [1, 1, 0])
  assert.deepEqual(endpointsOf(objectOf(documentOf(batch), line)), {
    start: [1, 1, 0],
    end: [4, 5, 0],
  })
  const circlePrimitive = primitiveOf(objectOf(documentOf(batch), circle))
  assert.equal(circlePrimitive.kind, 'circle')
  if (circlePrimitive.kind === 'circle') closeTo(circlePrimitive.radius, 2.5, 1e-9)

  // 一条 undo 把整批还原；redo 再整批恢复。
  const undone = service.undo()
  assert.equal(historyOf(undone).depth, depthBefore)
  assert.deepEqual(resolvePoint(documentOf(undone), p1), [0, 0, 0])
  assert.deepEqual(endpointsOf(objectOf(documentOf(undone), line)), {
    start: [0, 0, 0],
    end: [3, 4, 0],
  })
  const redone = service.redo()
  assert.deepEqual(resolvePoint(documentOf(redone), p1), [1, 1, 0])
  assert.equal(historyOf(redone).depth, depthBefore + 1)
})

test('批量更新 HTTP：形状/未知 id/重复 id/未知字段都整批零写入', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [2, 0, 0])
  const line = createdId(service.create(explicitCurveBody([p1, p2])))
  const depth = historyOf(service.state()).depth

  // 顶层形状：非对象 / 未知字段 / patches 不是数组 / 空数组。
  assert.equal(service.updateBatch(null).status, 400)
  assert.equal(service.updateBatch([]).status, 400)
  const extra = service.updateBatch({ patches: [], extra: true })
  assert.equal(extra.status, 400)
  assert.equal(errorOf(extra).field, 'extra')
  const notArray = service.updateBatch({ patches: 'nope' })
  assert.equal(notArray.status, 400)
  assert.equal(errorOf(notArray).field, 'patches')
  const empty = service.updateBatch({ patches: [] })
  assert.equal(empty.status, 400)
  assert.equal(errorOf(empty).field, 'patches')

  // 条目形状：字段路径重定基到 patches[i]。
  const malformed = service.updateBatch({
    patches: [{ id: p1, patch: { point: [1, 0, 0] } }, { id: p2, patch: { point: [1, 2] } }],
  })
  assert.equal(malformed.status, 400)
  assert.equal(errorOf(malformed).code, 'geo-invalid-parameter')
  assert.equal(errorOf(malformed).field, 'patches[1].patch.point')
  const unknownField = service.updateBatch({
    patches: [{ id: p1, patch: { colour: '#fff' } }],
  })
  assert.equal(unknownField.status, 400)
  assert.equal(errorOf(unknownField).field, 'patches[0].patch.colour')
  const missingId = service.updateBatch({ patches: [{ patch: { point: [0, 0, 0] } }] })
  assert.equal(missingId.status, 400)
  assert.equal(errorOf(missingId).field, 'patches[0].id')
  const crossKind = service.updateBatch({
    patches: [{ id: line, patch: { point: [1, 1, 1] } }],
  })
  assert.equal(crossKind.status, 400)
  assert.equal(errorOf(crossKind).field, 'patches[0].patch.point')
  const idInPatch = service.updateBatch({
    patches: [{ id: p1, patch: { id: 'pt-9' } }],
  })
  assert.equal(idInPatch.status, 400)

  // 未知对象 404；同批重复 id 400；两者都不落盘。
  const unknown = service.updateBatch({
    patches: [
      { id: p1, patch: { point: [9, 9, 9] } },
      { id: 'pt-99', patch: { point: [0, 0, 0] } },
    ],
  })
  assert.equal(unknown.status, 404)
  assert.equal(errorOf(unknown).code, 'geo-not-found')
  const duplicate = service.updateBatch({
    patches: [
      { id: p1, patch: { point: [1, 0, 0] } },
      { id: p1, patch: { point: [2, 0, 0] } },
    ],
  })
  assert.equal(duplicate.status, 400)
  assert.equal(errorOf(duplicate).field, 'patches[1].id')

  // 几何非法（把线的两个极点移到同一点 = 重复极点）→ 422，整批零写入。
  const degenerate = service.updateBatch({
    patches: [{ id: line, patch: { controlPoints: [[1, 0, 0], [1, 0, 0]] } }],
  })
  assert.equal(degenerate.status, 422)
  assert.equal(errorOf(degenerate).code, 'geo-invalid-document')
  assert.ok((errorOf(degenerate).issues ?? []).some((issue) => issue.severity === 'error'))

  assert.equal(historyOf(service.state()).depth, depth, '所有失败都没有新增历史')
  assert.deepEqual(resolvePoint(documentOf(service.state()), p1), [0, 0, 0])
  assert.deepEqual(resolvePoint(documentOf(service.state()), p2), [2, 0, 0])
})

test('批量更新 HTTP：网格 base64 只给 positions 时与现有 indices 合并重编码', () => {
  const { service } = makeService()
  // 单位立方体（12 三角）：与 store 测试同一份几何。
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ])
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ])
  const encoded = encodeMesh(positions, indices)
  const mesh = createdId(
    service.create({
      kind: 'mesh',
      positionsBase64: encoded.positionsBase64,
      indicesBase64: encoded.indicesBase64,
    }),
  )
  const shifted = new Float32Array(positions)
  for (let index = 0; index < shifted.length; index += 1) {
    shifted[index] = (shifted[index] ?? 0) + 10
  }
  const shiftedBytes = new Uint8Array(shifted.length * 4)
  const view = new DataView(shiftedBytes.buffer)
  for (let index = 0; index < shifted.length; index += 1) {
    view.setFloat32(index * 4, shifted[index] ?? 0, true)
  }
  const shiftedBase64 = Buffer.from(shiftedBytes).toString('base64')
  const updated = service.updateBatch({
    patches: [{ id: mesh, patch: { positionsBase64: shiftedBase64 } }],
  })
  assert.equal(updated.status, 200)
  const meshObject = objectOf(documentOf(updated), mesh)
  assert.ok(meshObject.kind === 'mesh')
  const decodedMesh = decodeMeshDef(meshObject)
  assert.equal(decodedMesh.positions[0], 10)
  // 只给 positions 时 indices 保持原样（合并语义，不是清空）。
  assert.deepEqual([...decodedMesh.indices], [...indices])
  assert.equal(historyOf(updated).undoLabel, '批量更新几何对象')
})

/* ─────────────────── M8/P185：脚本事务 + AI 工具 ─────────────────── */

interface AiToolView {
  name: string
  description: string
  impact: 'read' | 'create' | 'destructive'
  inputSchema: {
    type: string
    properties: Record<string, unknown>
    required: readonly string[]
  }
}

function aiToolsOf(response: GeoApiResponse): readonly AiToolView[] {
  const tools = response.body['tools']
  assert.ok(Array.isArray(tools), '工具表响应必须带 tools 数组')
  return tools as readonly AiToolView[]
}

test('AI 工具表：10 个工具、impact 分类与简单 JSON Schema', () => {
  const { service } = makeService()
  const response = service.aiTools()
  assert.equal(response.status, 200)
  assert.equal(response.body['ok'], true)
  const tools = aiToolsOf(response)
  assert.equal(tools.length, 10)
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  for (const name of [
    'cad.get_state',
    'cad.list_objects',
    'cad.create_point',
    'cad.create_line',
    'cad.create_circle',
    'cad.create_spline',
    'cad.create_planar_surface',
    'cad.create_extrude_surface',
    'cad.delete_objects',
    'cad.run_script',
  ]) {
    assert.ok(byName.has(name), `工具表应包含 ${name}`)
  }
  assert.equal(byName.get('cad.get_state')?.impact, 'read')
  assert.equal(byName.get('cad.list_objects')?.impact, 'read')
  assert.equal(byName.get('cad.create_point')?.impact, 'create')
  assert.equal(byName.get('cad.create_line')?.impact, 'create')
  assert.equal(byName.get('cad.create_circle')?.impact, 'create')
  assert.equal(byName.get('cad.create_spline')?.impact, 'create')
  assert.equal(byName.get('cad.create_planar_surface')?.impact, 'create')
  assert.equal(byName.get('cad.create_extrude_surface')?.impact, 'create')
  assert.equal(byName.get('cad.delete_objects')?.impact, 'destructive')
  assert.equal(byName.get('cad.run_script')?.impact, 'create')
  // schema 只用 type/properties/required；required 必须标出会写文档的必填参数。
  const pointSchema = byName.get('cad.create_point')?.inputSchema
  assert.ok(pointSchema !== undefined)
  assert.equal(pointSchema.type, 'object')
  assert.deepEqual(pointSchema.required, ['point'])
  assert.ok('point' in pointSchema.properties)
  assert.deepEqual(byName.get('cad.create_line')?.inputSchema.required, ['start', 'end'])
  assert.deepEqual(byName.get('cad.create_circle')?.inputSchema.required, ['center', 'radius'])
  assert.deepEqual(byName.get('cad.create_extrude_surface')?.inputSchema.required, [
    'profile',
    'vector',
  ])
  assert.deepEqual(byName.get('cad.delete_objects')?.inputSchema.required, ['ids'])
  assert.deepEqual(byName.get('cad.run_script')?.inputSchema.required, ['actions'])
  assert.ok(tools.every((tool) => tool.description.trim() !== ''))
  assert.doesNotThrow(() => JSON.stringify(response.body))
})

test('AI read 工具：get_state 摘要、list_objects 过滤与参数错误', () => {
  const { service } = makeService()
  createPoint(service, [0, 0, 0])
  createPoint(service, [2, 0, 0])
  assert.equal(service.create(circleBody([0, 0, 0], [0, 0, 1], 1)).status, 200)

  const state = service.aiCall({ tool: 'cad.get_state' })
  assert.equal(state.status, 200)
  const summary = state.body['summary'] as Record<string, unknown>
  assert.equal(summary['objectCount'], 3)
  assert.deepEqual(summary['byKind'], { point: 2, 'nurbs-curve': 1 })
  assert.equal(summary['layerCount'], 1)
  assert.equal(summary['currentLayerId'], 'ly-1')
  assert.equal((state.body['history'] as HistoryView).depth, 3)

  const all = service.aiCall({ tool: 'cad.list_objects', args: {} })
  assert.equal(all.status, 200)
  assert.equal(all.body['count'], 3)
  const points = service.aiCall({ tool: 'cad.list_objects', args: { kind: 'point' } })
  assert.equal(points.body['count'], 2)
  const pointSummaries = points.body['objects'] as readonly { id: string; kind: string }[]
  assert.deepEqual(pointSummaries.map((object) => object.id), ['pt-1', 'pt-2'])
  assert.ok(pointSummaries.every((object) => object.kind === 'point'))

  const badKind = service.aiCall({ tool: 'cad.list_objects', args: { kind: 'blob' } })
  assert.equal(badKind.status, 400)
  assert.equal(errorOf(badKind).code, 'geo-invalid-parameter')
  const badArgs = service.aiCall({ tool: 'cad.get_state', args: [] })
  assert.equal(badArgs.status, 400)
  const unknownArg = service.aiCall({ tool: 'cad.get_state', args: { point: [0, 0, 0] } })
  assert.equal(unknownArg.status, 400)
  assert.match(errorOf(unknownArg).message, /不接受字段 point/)
})

test('AI 创建：线/圆/样条/平面/拉伸面按文档引用建对象，每条 undo 可还原', () => {
  const { service } = makeService()
  const line = service.aiCall({
    tool: 'cad.create_line',
    args: { start: [0, 0, 0], end: [3, 4, 0] },
  })
  assert.equal(line.status, 200)
  // v3：曲线自带坐标，AI 创建线不再顺带建端点 point。
  assert.deepEqual(line.body['ids'], ['cv-1'])
  assert.equal(historyOf(line).depth, 1)
  const lineDef = objectOf(documentOf(line), 'cv-1')
  const endpoints = endpointsOf(lineDef)
  assert.equal(
    Math.hypot(
      endpoints.end[0] - endpoints.start[0],
      endpoints.end[1] - endpoints.start[1],
      endpoints.end[2] - endpoints.start[2],
    ),
    5,
  )
  assert.equal(primitiveOf(lineDef).kind, 'line')

  const circle = service.aiCall({
    tool: 'cad.create_circle',
    args: { center: [10, 0, 0], radius: 2 },
  })
  assert.equal(circle.status, 200)
  assert.deepEqual(circle.body['ids'], ['cv-2'])
  const circlePrimitive = primitiveOf(objectOf(documentOf(circle), 'cv-2'))
  assert.equal(circlePrimitive.kind, 'circle')
  if (circlePrimitive.kind === 'circle') {
    closeTo(circlePrimitive.radius, 2, 1e-9)
    assert.ok(Math.abs(circlePrimitive.center[0] - 10) < 1e-9)
    assert.ok(Math.abs(circlePrimitive.center[1]) < 1e-9)
    assert.ok(Math.abs(circlePrimitive.center[2]) < 1e-9)
  }
  assert.equal(historyOf(circle).depth, 2)

  const spline = service.aiCall({
    tool: 'cad.create_spline',
    args: { fitPoints: [[0, 0, 1], [1, 2, 1], [3, 0, 1]], closed: false },
  })
  assert.equal(spline.status, 200)
  assert.deepEqual(spline.body['ids'], ['cv-3'])
  const splinePrimitive = primitiveOf(objectOf(documentOf(spline), 'cv-3'))
  assert.equal(splinePrimitive.kind, 'spline')
  if (splinePrimitive.kind === 'spline') assert.equal(splinePrimitive.fitPoints.length, 3)
  assert.equal(historyOf(spline).depth, 3)

  const planar = service.aiCall({
    tool: 'cad.create_planar_surface',
    args: { origin: [20, 0, 0], u: [22, 0, 0], v: [20, 3, 0] },
  })
  assert.equal(planar.status, 200)
  // v4：平面面由一条 4 角闭合折线 + 曲面组成（不再建 3 个点）。
  assert.deepEqual(planar.body['ids'], ['cv-4', 'sf-1'])
  const planarDocument = documentOf(planar)
  const planarDef = objectOf(planarDocument, 'sf-1')
  assert.equal(surfaceArea(planarDocument, planarDef), 6)
  assert.equal(historyOf(planar).depth, 4)

  const extrude = service.aiCall({
    tool: 'cad.create_extrude_surface',
    args: { profile: 'cv-4', vector: [0, 0, 4] },
  })
  assert.equal(extrude.status, 200)
  assert.deepEqual(extrude.body['ids'], ['sf-2'])
  const extrudeDef = objectOf(documentOf(extrude), 'sf-2')
  assert.ok(extrudeDef.kind === 'extrude-surface')
  assert.equal(extrudeDef.profile, 'cv-4')
  assert.deepEqual(extrudeDef.vector, [0, 0, 4])
  assert.equal(historyOf(extrude).depth, 5)

  // 一条 undo 只回退拉伸面，前面的对象仍在（每个工具 = 一条历史）。
  service.undo()
  const afterUndo = documentOf(service.state())
  assert.equal(objectOf(afterUndo, 'sf-1').kind, 'planar-surface')
  assert.equal(
    afterUndo.objects.some((object) => object.id === 'sf-2'),
    false,
  )
  assert.equal(historyOf(service.state()).depth, 4)
})

test('AI 创建：layerId 落层；缺参数 400、引用不存在 422、几何非法 422、未知工具 404', () => {
  const { service } = makeService()
  const layer = service.createLayer({ name: 'AI 层' })
  assert.equal(layer.status, 200)
  const layerId = layer.body['id'] as string

  const created = service.aiCall({
    tool: 'cad.create_point',
    args: { point: [1, 2, 3], layerId },
  })
  assert.equal(created.status, 200)
  assert.deepEqual(created.body['ids'], ['pt-1'])
  const createdPoint = objectOf(documentOf(created), 'pt-1')
  assert.equal(createdPoint.layerId, layerId)

  const missingLayer = service.aiCall({
    tool: 'cad.create_point',
    args: { point: [0, 0, 0], layerId: 'ly-99' },
  })
  assert.equal(missingLayer.status, 404)
  assert.equal(errorOf(missingLayer).code, 'geo-layer-not-found')

  const unknownTool = service.aiCall({ tool: 'cad.drop_database', args: {} })
  assert.equal(unknownTool.status, 404)
  assert.equal(errorOf(unknownTool).code, 'geo-ai-unknown-tool')
  assert.match(errorOf(unknownTool).message, /cad\.create_point/)

  const missingTool = service.aiCall({ args: {} })
  assert.equal(missingTool.status, 400)
  const circleWithoutRadius = service.aiCall({
    tool: 'cad.create_circle',
    args: { center: [0, 0, 0] },
  })
  assert.equal(circleWithoutRadius.status, 400)
  assert.match(errorOf(circleWithoutRadius).message, /radius/)
  const zeroRadius = service.aiCall({
    tool: 'cad.create_circle',
    args: { center: [0, 0, 0], radius: 0 },
  })
  assert.equal(zeroRadius.status, 422)
  const mixedLine = service.aiCall({
    tool: 'cad.create_line',
    args: { start: [0, 0, 0], end: 'pt-1' },
  })
  assert.equal(mixedLine.status, 400)
  const missingRef = service.aiCall({
    tool: 'cad.create_line',
    args: { start: 'pt-1', end: 'pt-99' },
  })
  assert.equal(missingRef.status, 422)
  assert.equal(errorOf(missingRef).code, 'geo-invalid-reference')
  const tooFewProfile = service.aiCall({
    tool: 'cad.create_extrude_surface',
    args: { profile: ['pt-1'], vector: [0, 0, 1] },
  })
  assert.equal(tooFewProfile.status, 422)
  // 所有失败调用都零写入：只有“建图层 + 建点”两条成功历史、1 个点。
  assert.equal(documentOf(service.state()).objects.length, 1)
  assert.equal(historyOf(service.state()).depth, 2)
})

test('AI 删除：未确认 409 geo-confirm-required 且对象仍在；确认后一条 undo 可还原', () => {
  const { service } = makeService()
  const point = createPoint(service, [0, 0, 0])
  const baseDepth = historyOf(service.state()).depth

  const unconfirmed = service.aiCall({
    tool: 'cad.delete_objects',
    args: { ids: [point] },
  })
  assert.equal(unconfirmed.status, 409)
  const error = errorOf(unconfirmed)
  assert.equal(error.code, 'geo-confirm-required')
  assert.match(error.message, new RegExp(point))
  assert.match(error.message, /1 个对象/)
  const errorDetail = unconfirmed.body['error'] as Record<string, unknown>
  assert.equal(errorDetail['confirmRequired'], true)
  assert.deepEqual(errorDetail['ids'], [point])
  assert.equal(objectOf(documentOf(service.state()), point).id, point)
  assert.equal(historyOf(service.state()).depth, baseDepth)

  const explicitFalse = service.aiCall({
    tool: 'cad.delete_objects',
    args: { ids: [point] },
    confirm: false,
  })
  assert.equal(explicitFalse.status, 409)
  assert.equal(errorOf(explicitFalse).code, 'geo-confirm-required')

  const confirmed = service.aiCall({
    tool: 'cad.delete_objects',
    args: { ids: [point] },
    confirm: true,
  })
  assert.equal(confirmed.status, 200)
  assert.deepEqual(confirmed.body['deleted'], [point])
  assert.equal(
    documentOf(confirmed).objects.some((object) => object.id === point),
    false,
  )
  assert.equal(historyOf(confirmed).depth, baseDepth + 1)
  assert.equal(historyOf(confirmed).undoLabel, '运行几何脚本')

  service.undo()
  assert.equal(objectOf(documentOf(service.state()), point).id, point)
  assert.equal(historyOf(service.state()).depth, baseDepth)
})

test('AI 删除：点仍被曲面引用时 409；曲线自带坐标不阻塞删除', () => {
  const { service } = makeService()
  const line = service.aiCall({
    tool: 'cad.create_line',
    args: { start: [0, 0, 0], end: [1, 0, 0] },
  })
  assert.equal(line.status, 200)
  const surface = service.aiCall({
    tool: 'cad.create_planar_surface',
    args: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
  })
  assert.equal(surface.status, 200)
  const baseDepth = historyOf(service.state()).depth

  // 线不引用任何对象；挡住删除的是平面面的边界曲线 cv-2。
  const protectedDelete = service.aiCall({
    tool: 'cad.delete_objects',
    args: { ids: ['cv-2'] },
    confirm: true,
  })
  assert.equal(protectedDelete.status, 409)
  assert.equal(errorOf(protectedDelete).code, 'geo-in-use')
  assert.equal(errorOf(protectedDelete).referrers?.[0]?.id, 'sf-1')
  assert.equal(historyOf(service.state()).depth, baseDepth)

  const batch = service.aiCall({
    tool: 'cad.delete_objects',
    args: { ids: ['cv-2', 'sf-1', 'cv-1'] },
    confirm: true,
  })
  assert.equal(batch.status, 200)
  assert.deepEqual(batch.body['deleted'], ['cv-2', 'sf-1', 'cv-1'])
  assert.deepEqual(documentOf(batch).objects, [])

  const empty = service.aiCall({
    tool: 'cad.delete_objects',
    args: { ids: [] },
    confirm: true,
  })
  assert.equal(empty.status, 400)
})

test('脚本事务：create 3 对象 + update + delete 一次写入一条 undo，undo 全量还原', () => {
  const { service } = makeService()
  createPoint(service, [0, 0, 0])
  createPoint(service, [0, 1, 0])
  const baseDepth = historyOf(service.state()).depth
  assert.equal(baseDepth, 2)

  const response = service.script({
    actions: [
      {
        op: 'create',
        objects: [
          { kind: 'point', point: [10, 0, 0] },
          { kind: 'point', point: [11, 0, 0] },
          { kind: 'point', point: [12, 0, 0] },
        ],
      },
      { op: 'update', patches: [{ id: 'pt-1', patch: { point: [1, 1, 0] } }] },
      { op: 'delete', ids: ['pt-2'] },
    ],
  })
  assert.equal(response.status, 200)
  assert.deepEqual(response.body['ids'], ['pt-3', 'pt-4', 'pt-5'])
  assert.deepEqual(response.body['results'], [
    { op: 'create', ids: ['pt-3', 'pt-4', 'pt-5'] },
    { op: 'update', ids: ['pt-1'] },
    { op: 'delete', ids: ['pt-2'] },
  ])
  const document = documentOf(response)
  assert.deepEqual(
    document.objects.map((object) => object.id),
    ['pt-1', 'pt-3', 'pt-4', 'pt-5'],
  )
  const movedPoint = objectOf(document, 'pt-1')
  assert.deepEqual(movedPoint.kind === 'point' ? movedPoint.point : undefined, [1, 1, 0])
  assert.deepEqual(document.counters, { point: 5, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })
  const history = historyOf(response)
  assert.equal(history.depth, baseDepth + 1)
  assert.equal(history.undoLabel, '运行几何脚本')

  // 一条 undo 把所有三类动作一起还原（id/计数器/坐标回到脚本前）。
  service.undo()
  const restored = documentOf(service.state())
  assert.deepEqual(restored.counters, { point: 2, curve: 0, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 })
  assert.deepEqual(
    restored.objects.map((object) => object.id),
    ['pt-1', 'pt-2'],
  )
  const restoredPoint = objectOf(restored, 'pt-1')
  assert.deepEqual(restoredPoint.kind === 'point' ? restoredPoint.point : undefined, [0, 0, 0])
  assert.equal(historyOf(service.state()).depth, baseDepth)
})

test('脚本事务：顺序试算（后一动作引用新建 id）、建后删仍一条 undo、空 actions 零历史', () => {
  const { service } = makeService()
  createPoint(service, [0, 0, 0])
  const baseDepth = historyOf(service.state()).depth

  const sequential = service.script({
    actions: [
      {
        op: 'create',
        objects: [
          { kind: 'point', point: [1, 0, 0] },
          { kind: 'point', point: [2, 0, 0] },
        ],
      },
      { op: 'create', objects: [explicitCurveBody(['pt-2', 'pt-3'])] },
    ],
  })
  assert.equal(sequential.status, 200)
  // 两个 create 动作：点 id 由第一个动作分配，曲线在第二个动作里按极点引用它们。
  assert.deepEqual(sequential.body['ids'], ['pt-2', 'pt-3', 'cv-1'])
  assert.deepEqual(endpointsOf(objectOf(documentOf(sequential), 'cv-1')), {
    start: [1, 0, 0],
    end: [2, 0, 0],
  })

  const empty = service.script({ actions: [] })
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.body['ids'], [])
  assert.deepEqual(empty.body['results'], [])
  assert.equal(historyOf(empty).depth, historyOf(service.state()).depth)

  const createThenDelete = service.script({
    actions: [
      { op: 'create', objects: [{ kind: 'point', point: [9, 9, 9] }] },
      { op: 'delete', ids: ['pt-4'] },
    ],
  })
  assert.equal(createThenDelete.status, 200)
  assert.deepEqual(createThenDelete.body['ids'], ['pt-4'])
  assert.equal(
    documentOf(createThenDelete).objects.some((object) => object.id === 'pt-4'),
    false,
  )
  // 计数器不回收：建了又删仍推进到 pt-4；仍只产生一条历史。
  assert.equal(documentOf(createThenDelete).counters.point, 4)
  assert.equal(historyOf(createThenDelete).depth, baseDepth + 2)
})

test('脚本事务：字段 400 / 引用契约 422 / 删除保护 409，全部零写入', () => {
  const { service } = makeService()
  createPoint(service, [0, 0, 0])
  createPoint(service, [1, 0, 0])
  createPoint(service, [0, 1, 0])
  assert.equal(service.create(explicitCurveBody(['pt-1', 'pt-2'])).status, 200)
  // 曲线不再阻塞删除点；用平面面作为“仍被引用”的参照物。
  assert.equal(
    service.create({ kind: 'planar-surface', origin: 'pt-1', u: 'pt-2', v: 'pt-3' }).status,
    200,
  )
  const badShape = service.script({ actions: 'create' })
  assert.equal(badShape.status, 400)
  const badOp = service.script({ actions: [{ op: 'drop', ids: ['pt-1'] }] })
  assert.equal(badOp.status, 400)
  const emptyObjects = service.script({ actions: [{ op: 'create', objects: [] }] })
  assert.equal(emptyObjects.status, 400)
  const badField = service.script({
    actions: [{ op: 'create', objects: [{ kind: 'point', point: [0, 0, 0], layerId: 'ly-1' }] }],
  })
  assert.equal(badField.status, 400)
  assert.match(errorOf(badField).message, /layerId/)

  const missingRef = service.script({
    actions: [{ op: 'create', objects: [explicitCurveBody(['pt-1', 'pt-99'])] }],
  })
  assert.equal(missingRef.status, 422)
  assert.equal(errorOf(missingRef).code, 'geo-invalid-document')

  // 曲线/坐标自包含：点可直接删；被曲面引用的是边界曲线 cv-2。
  const freePoint = service.script({ actions: [{ op: 'delete', ids: ['pt-1'] }] })
  assert.equal(freePoint.status, 200)
  // 成功删除后再取失败写的基线。
  const beforeFailures = documentOf(service.state())
  const depthAfterFreePoint = historyOf(service.state()).depth
  const protectedDelete = service.script({ actions: [{ op: 'delete', ids: ['cv-2'] }] })
  assert.equal(protectedDelete.status, 409)
  assert.equal(errorOf(protectedDelete).code, 'geo-in-use')
  assert.equal(errorOf(protectedDelete).referrers?.[0]?.id, 'sf-1')

  const missingUpdate = service.script({
    actions: [{ op: 'update', patches: [{ id: 'pt-99', patch: { point: [0, 0, 0] } }] }],
  })
  assert.equal(missingUpdate.status, 404)
  assert.equal(errorOf(missingUpdate).code, 'geo-not-found')

  // 每一次失败都零写入：对象、计数器与历史深度都不变。
  const after = documentOf(service.state())
  assert.deepEqual(after.objects, beforeFailures.objects)
  assert.deepEqual(after.counters, beforeFailures.counters)
  assert.equal(historyOf(service.state()).depth, depthAfterFreePoint)
})

test('脚本事务：同一事务删线+删点成立；AI run_script 复用同一套事务', () => {
  const { service } = makeService()
  createPoint(service, [0, 0, 0])
  createPoint(service, [1, 0, 0])
  assert.equal(service.create(explicitCurveBody(['pt-1', 'pt-2'])).status, 200)
  const baseDepth = historyOf(service.state()).depth

  const removal = service.aiCall({
    tool: 'cad.run_script',
    args: {
      actions: [
        { op: 'delete', ids: ['cv-1', 'pt-1'] },
        { op: 'update', patches: [{ id: 'pt-2', patch: { point: [2, 0, 0] } }] },
      ],
    },
  })
  assert.equal(removal.status, 200)
  assert.deepEqual(removal.body['ids'], [])
  const results = removal.body['results'] as readonly { op: string; ids: readonly string[] }[]
  assert.deepEqual(results, [
    { op: 'delete', ids: ['cv-1', 'pt-1'] },
    { op: 'update', ids: ['pt-2'] },
  ])
  assert.deepEqual(
    documentOf(removal).objects.map((object) => object.id),
    ['pt-2'],
  )
  assert.equal(historyOf(removal).depth, baseDepth + 1)
})

test('脚本事务：AI run_script 的参数错误沿用 400/404/422', () => {
  const { service } = makeService()
  const notArray = service.aiCall({ tool: 'cad.run_script', args: { actions: {} } })
  assert.equal(notArray.status, 400)
  const unknownKey = service.aiCall({
    tool: 'cad.run_script',
    args: { actions: [{ op: 'delete', ids: ['pt-1'], force: true }] },
  })
  assert.equal(unknownKey.status, 400)
  const missingObject = service.aiCall({
    tool: 'cad.run_script',
    args: { actions: [{ op: 'delete', ids: ['pt-1'] }] },
  })
  assert.equal(missingObject.status, 404)
  const unknownTool = service.aiCall({ tool: 'cad.run_script', args: { actions: [], extra: 1 } })
  assert.equal(unknownTool.status, 400)
  assert.match(errorOf(unknownTool).message, /不接受字段 extra/)
})

// ─────────────────────── 真 NURBS 曲线（P206/阶段 B） ───────────────────────

/** 非周期二次 NURBS 的创建规格：3 极点、knots [0,1]、mults [3,3]。 */
function nurbsCreateBody(controlPoints: readonly unknown[]): Record<string, unknown> {
  return {
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints,
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  }
}

test('NURBS HTTP：创建、curve-spec 基曲线、更新极点与撤销', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [1, 1, 0])
  const p3 = createPoint(service, [2, 0, 0])

  const created = service.create(nurbsCreateBody([p1, p2, p3]))
  assert.equal(created.status, 200)
  const nurbs = createdId(created)
  assert.equal(nurbs, 'cv-1')
  assert.deepEqual(documentOf(created).counters, {
    point: 3,
    curve: 1,
    surface: 0,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  assert.equal(historyOf(created).undoLabel, '创建 NURBS 曲线')

  // curve-spec 的 base 与内核 GeoNurbsCurveSpec 同字段（poles 从 controlPoints 解析）。
  const spec = service.curveSpec(nurbs)
  assert.equal(spec.status, 200)
  assert.deepEqual(spec.body['steps'], [
    {
      type: 'base',
      spec: {
        kind: 'nurbs',
        degree: 2,
        poles: [
          [0, 0, 0],
          [1, 1, 0],
          [2, 0, 0],
        ],
        knots: [0, 1],
        multiplicities: [3, 3],
        periodic: false,
      },
    },
  ])
  assert.doesNotThrow(() => JSON.stringify(spec.body))

  // 极点顺序/权/坐标补丁更新后 curve-spec 立即变化。
  const reordered = service.update({ id: nurbs, patch: { controlPoints: [p3, p1, p2] } })
  assert.equal(reordered.status, 200)
  assert.equal(historyOf(reordered).undoLabel, '更新 NURBS 曲线')
  const weighted = service.update({ id: nurbs, patch: { weights: [1, 0.5, 1] } })
  assert.equal(weighted.status, 200)
  const moved = service.update({
    id: nurbs,
    patch: {
      controlPoints: [
        [2, 0, 0],
        [0, 0, 0],
        [5, 1, 0],
      ],
    },
  })
  assert.equal(moved.status, 200)

  const updatedSteps = service.curveSpec(nurbs).body['steps'] as {
    type: string
    spec?: { kind: string; poles: unknown; weights?: unknown }
  }[]
  assert.equal(updatedSteps[0]?.spec?.kind, 'nurbs')
  assert.deepEqual(updatedSteps[0]?.spec?.poles, [
    [2, 0, 0],
    [0, 0, 0],
    [5, 1, 0],
  ])
  assert.deepEqual(updatedSteps[0]?.spec?.weights, [1, 0.5, 1])

  // undo 一次：坐标回到移动前，权重补丁仍在。
  assert.equal(service.undo().status, 200)
  const undoneSteps = service.curveSpec(nurbs).body['steps'] as {
    spec?: { poles: unknown }
  }[]
  assert.deepEqual(undoneSteps[0]?.spec?.poles, [
    [2, 0, 0],
    [0, 0, 0],
    [1, 1, 0],
  ])
})

test('NURBS HTTP：周期 8 极点曲线与批量创建（同批前向引用）', () => {
  const { service } = makeService()
  const points = Array.from({ length: 8 }, (_, index) => {
    const angle = (2 * Math.PI * index) / 8
    return { kind: 'point', point: [Math.cos(angle), Math.sin(angle), 0] }
  })
  const batch = service.createBatch({
    objects: [
      ...points,
      {
        kind: 'nurbs-curve',
        degree: 3,
        controlPoints: ['pt-1', 'pt-2', 'pt-3', 'pt-4', 'pt-5', 'pt-6', 'pt-7', 'pt-8'],
        knots: [0, 1, 2, 3, 4, 5, 6],
        multiplicities: [3, 1, 1, 1, 1, 1, 3],
        periodic: true,
      },
    ],
  })
  assert.equal(batch.status, 200)
  assert.deepEqual((batch.body['ids'] as string[]).slice(-1), ['cv-1'])
  assert.equal(historyOf(batch).depth, 1, '整批只有一条 undo')

  const steps = service.curveSpec('cv-1').body['steps'] as {
    spec?: { kind: string; periodic: boolean; poles: unknown[] }
  }[]
  assert.equal(steps[0]?.spec?.kind, 'nurbs')
  assert.equal(steps[0]?.spec?.periodic, true)
  assert.equal(steps[0]?.spec?.poles.length, 8)
})

test('NURBS HTTP：字段形状 400、几何/引用约束 422，失败零写入', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [1, 1, 0])
  const p3 = createPoint(service, [2, 0, 0])
  const nurbs = createdId(service.create(nurbsCreateBody([p1, p2, p3])))
  const line = createdId(service.create(explicitCurveBody([p1, p2])))
  const objectsBefore = documentOf(service.state()).objects.length
  const depthBefore = historyOf(service.state()).depth

  // 400：字段形状/白名单。
  const missingPeriodic = service.create({
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints: [p1, p2, p3],
    knots: [0, 1],
    multiplicities: [3, 3],
  })
  assert.equal(missingPeriodic.status, 400)
  assert.equal(errorOf(missingPeriodic).field, 'periodic')

  const missingDegree = service.create({
    kind: 'nurbs-curve',
    controlPoints: [p1, p2, p3],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  })
  assert.equal(missingDegree.status, 400)
  assert.equal(errorOf(missingDegree).field, 'degree')

  const badControlPoints = service.create({
    ...nurbsCreateBody([p1, p2, p3]),
    controlPoints: p1,
  })
  assert.equal(badControlPoints.status, 400)
  assert.equal(errorOf(badControlPoints).field, 'controlPoints')

  const badWeights = service.create({
    ...nurbsCreateBody([p1, p2, p3]),
    weights: [1, 'x', 1],
  })
  assert.equal(badWeights.status, 400)
  assert.equal(errorOf(badWeights).field, 'weights[1]')

  const extraField = service.create({ ...nurbsCreateBody([p1, p2, p3]), radius: 1 })
  assert.equal(extraField.status, 400)
  assert.equal(errorOf(extraField).field, 'radius')

  const badPatch = service.update({ id: nurbs, patch: { source: 'cv-9' } })
  assert.equal(badPatch.status, 400)
  assert.equal(errorOf(badPatch).field, 'patch.source')

  // 422：几何/引用契约（错误码来自 bio-geo 校验器）。
  const tooFewPoles = service.create({
    ...nurbsCreateBody([p1, p2]),
    multiplicities: [3, 2],
  })
  assert.equal(tooFewPoles.status, 422)
  assert.ok(
    (errorOf(tooFewPoles).issues ?? []).some(
      (issue) => issue.code === 'geo-nurbs-curve-invalid',
    ),
  )

  const badSum = service.create({ ...nurbsCreateBody([p1, p2, p3]), multiplicities: [3, 2] })
  assert.equal(badSum.status, 422)
  assert.ok(
    (errorOf(badSum).issues ?? []).some((issue) => issue.code === 'geo-nurbs-curve-invalid'),
  )

  const duplicatePole = service.create(nurbsCreateBody([p1, p2, p1]))
  assert.equal(duplicatePole.status, 422)
  assert.ok(
    (errorOf(duplicatePole).issues ?? []).some(
      (issue) => issue.code === 'geo-nurbs-curve-invalid',
    ),
  )

  const missingRef = service.create(nurbsCreateBody([p1, p2, 'pt-99']))
  assert.equal(missingRef.status, 422)
  assert.ok(
    (errorOf(missingRef).issues ?? []).some((issue) => issue.code === 'geo-ref-missing'),
  )

  const nonPointPole = service.create(nurbsCreateBody([p1, line, p3]))
  assert.equal(nonPointPole.status, 422)
  assert.ok(
    (errorOf(nonPointPole).issues ?? []).some(
      (issue) => issue.code === 'geo-ref-kind-invalid',
    ),
  )

  const badUpdate = service.update({ id: nurbs, patch: { weights: [1, 0] } })
  assert.equal(badUpdate.status, 422)
  assert.ok(
    (errorOf(badUpdate).issues ?? []).some(
      (issue) => issue.code === 'geo-nurbs-curve-invalid',
    ),
  )

  assert.equal(documentOf(service.state()).objects.length, objectsBefore)
  assert.equal(historyOf(service.state()).depth, depthBefore)
})

test('NURBS HTTP：trim 可引用、offset 拒绝、删除保护与保存/打开恢复', () => {
  const { dir, service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [1, 1, 0])
  const p3 = createPoint(service, [2, 0, 0])
  const nurbs = createdId(service.create(nurbsCreateBody([p1, p2, p3])))

  // 内核 trim 对 Geom_BSplineCurve 可用：trimmed 的 source 可以是 nurbs。
  const trimmed = createdId(
    service.create({ kind: 'trimmed-curve', source: nurbs, start: 0.2, end: 0.8 }),
  )
  const trimmedSteps = service.curveSpec(trimmed).body['steps'] as unknown[]
  assert.equal(trimmedSteps.length, 2)
  assert.deepEqual(trimmedSteps[1], { type: 'trim', start: 0.2, end: 0.8 })

  // 内核没有 NURBS 偏移：文档层提前 422，零写入。
  const offset = service.create({ kind: 'offset-curve', source: nurbs, distance: 0.5 })
  assert.equal(offset.status, 422)
  assert.ok(
    (errorOf(offset).issues ?? []).some(
      (issue) => issue.code === 'geo-offset-curve-invalid',
    ),
  )

  // v3：极点自带坐标，删除创建时的点不再被 NURBS/trim 链阻塞。
  const removedPoint = service.remove({ id: p1 })
  assert.equal(removedPoint.status, 200)
  assert.deepEqual(removedPoint.body['deleted'], [p1])
  assert.equal(objectOf(documentOf(removedPoint), nurbs).kind, 'nurbs-curve')
  assert.equal(objectOf(documentOf(removedPoint), trimmed).kind, 'trimmed-curve')

  // 保存 → 打开：曲线链与计数器恢复，id 不复用。
  assert.equal(service.save().status, 200)
  assert.equal(service.save().body['path'], join(dir, GEO_DOCUMENT_FILENAME))
  const opened = service.open()
  assert.equal(opened.status, 200)
  assert.equal(historyOf(opened).depth, 0)
  assert.deepEqual(documentOf(opened).counters, {
    point: 3,
    curve: 2,
    surface: 0,
    mesh: 0,
    annotation: 0,
    layer: 1,
    block: 0,
  })
  const restored = service.curveSpec(nurbs)
  assert.equal(restored.status, 200)
  assert.deepEqual(restored.body['steps'], [
    {
      type: 'base',
      spec: {
        kind: 'nurbs',
        degree: 2,
        poles: [
          [0, 0, 0],
          [1, 1, 0],
          [2, 0, 0],
        ],
        knots: [0, 1],
        multiplicities: [3, 3],
        periodic: false,
      },
    },
  ])
  assert.equal(
    // p1 已被删除：用坐标新建，曲线计数器继续往后编。
    createdId(
      service.create(
        nurbsCreateBody([
          [0, 0, 0],
          [1, 1, 0],
          [2, 0, 0],
        ]),
      ),
    ),
    'cv-3',
    '打开后曲线计数器继续往后编',
  )
})


// ---------------------------------------------------------------------------
// P216 注释对象：线性尺寸 / 文字 / 引线 / 标高
// ---------------------------------------------------------------------------

test('P216 创建四类注释：an- 前缀共用计数器，每次一条 undo，进入当前图层', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  const p3 = createPoint(service, [0, 0, 3])

  const dimension = service.create({
    kind: 'linear-dimension',
    start: p1,
    end: p2,
    offset: [0, 0, 1],
    precision: 2,
  })
  assert.equal(dimension.status, 200)
  assert.equal(createdId(dimension), 'an-1')

  const label = service.create({
    kind: 'text',
    position: p3,
    text: '入口',
    height: 0.5,
    rotation: 0.3,
  })
  assert.equal(label.status, 200)
  assert.equal(createdId(label), 'an-2')

  const leader = service.create({
    kind: 'leader',
    points: [p1, p2, p3],
    text: '详图 A',
    height: 0.25,
  })
  assert.equal(leader.status, 200)
  assert.equal(createdId(leader), 'an-3')

  const level = service.create({
    kind: 'level',
    point: p3,
    textOverride: '±0.000',
    precision: 1,
  })
  assert.equal(level.status, 200)
  assert.equal(createdId(level), 'an-4')

  const document = documentOf(level)
  assert.deepEqual(document.counters, {
    point: 3,
    curve: 0,
    surface: 0,
    mesh: 0,
    annotation: 4,
    layer: 1,
    block: 0,
  })
  assert.equal(document.objects.filter((object) => object.kind === 'linear-dimension').length, 1)
  assert.equal(document.objects.filter((object) => object.kind === 'text').length, 1)
  assert.equal(document.objects.filter((object) => object.kind === 'leader').length, 1)
  assert.equal(document.objects.filter((object) => object.kind === 'level').length, 1)

  const dimensionDef = objectOf(document, 'an-1')
  if (dimensionDef.kind !== 'linear-dimension') throw new Error('unreachable')
  assert.deepEqual(dimensionDef.offset, [0, 0, 1])
  assert.equal(dimensionDef.precision, 2)
  assert.equal(dimensionDef.layerId, 'ly-1')
  assert.equal(resolveAnnotation(document, dimensionDef)?.text, '5.00')

  const history = historyOf(level)
  assert.equal(history.depth, 7)
  assert.equal(history.undoLabel, '创建标注')
})

test('P216 创建 400：缺字段/类型错/多余字段/未知 kind 都是形状错误且零写入', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const before = service.state()

  const cases: readonly [Record<string, unknown>, string][] = [
    [{ kind: 'linear-dimension', start: p1, offset: [0, 0, 1] }, 'end'],
    [{ kind: 'text', position: p1, height: 0.5 }, 'text'],
    [{ kind: 'text', position: p1, text: 42, height: 0.5 }, 'text'],
    [{ kind: 'text', position: p1, text: 'A', height: '0.5' }, 'height'],
    [{ kind: 'leader', points: 'pt-1', text: 'A', height: 0.5 }, 'points'],
    [{ kind: 'level', point: p1, precision: 'x' }, 'precision'],
    [{ kind: 'linear-dimension', start: p1, end: p1, offset: [0, 0], }, 'offset'],
    [{ kind: 'linear-dimension', start: p1, end: p1, offset: [0, 0, 1], radius: 1 }, 'radius'],
  ]
  for (const [body, field] of cases) {
    const response = service.create(body)
    assert.equal(response.status, 400, JSON.stringify(body))
    assert.equal(errorOf(response).code, 'geo-invalid-parameter')
    assert.equal(errorOf(response).field, field)
  }

  const unknownKind = service.create({ kind: 'dimension', start: p1, end: p1 })
  assert.equal(unknownKind.status, 400)
  assert.equal(errorOf(unknownKind).field, 'kind')

  assert.deepEqual(documentOf(service.state()).objects, documentOf(before).objects)
  assert.equal(historyOf(service.state()).depth, 1)
})

test('P216 创建 422：引用缺失/尺寸自测/文本越界/字高非正/精度越界由写闸门报 issue', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const before = service.state()

  const cases: readonly [Record<string, unknown>, string][] = [
    [
      { kind: 'linear-dimension', start: p1, end: 'pt-9', offset: [0, 0, 1] },
      'geo-ref-missing',
    ],
    [
      { kind: 'linear-dimension', start: p1, end: p1, offset: [0, 0, 1] },
      'geo-annotation-invalid',
    ],
    [{ kind: 'text', position: p1, text: '', height: 0.5 }, 'geo-annotation-invalid'],
    [{ kind: 'text', position: p1, text: 'A', height: 0 }, 'geo-annotation-invalid'],
    [{ kind: 'level', point: p1, precision: 7 }, 'geo-annotation-invalid'],
    [{ kind: 'leader', points: [p1, p1], text: 'A', height: 0.5 }, 'geo-annotation-invalid'],
  ]
  for (const [body, code] of cases) {
    const response = service.create(body)
    assert.equal(response.status, 422, JSON.stringify(body))
    assert.equal(errorOf(response).code, 'geo-invalid-document')
    assert.ok(
      errorOf(response).issues?.some((issue) => issue.code === code),
      `${JSON.stringify(body)} 应带 ${code}`,
    )
  }

  assert.deepEqual(documentOf(service.state()).objects, documentOf(before).objects)
  assert.equal(historyOf(service.state()).depth, 1)
})

test('P216 更新四类注释：字段白名单内生效，尺寸/标高引用跟随，各一条 undo', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  const p3 = createPoint(service, [0, 0, 3])
  const p4 = createPoint(service, [10, 10, 4])

  service.create({ kind: 'linear-dimension', start: p1, end: p2, offset: [0, 0, 1] })
  service.create({ kind: 'text', position: p3, text: '入口', height: 0.5 })
  service.create({ kind: 'leader', points: [p1, p2], text: '详图', height: 0.25 })
  service.create({ kind: 'level', point: p1 })

  const dimension = service.update({
    id: 'an-1',
    patch: { end: p4, offset: [0, 0, 2], precision: 1 },
  })
  assert.equal(dimension.status, 200)
  const dimensionDef = objectOf(documentOf(dimension), 'an-1')
  if (dimensionDef.kind !== 'linear-dimension') throw new Error('unreachable')
  assert.equal(dimensionDef.end, p4)
  assert.deepEqual(dimensionDef.offset, [0, 0, 2])
  assert.equal(dimensionDef.precision, 1)
  assert.equal(resolveAnnotation(documentOf(dimension), dimensionDef)?.text, '14.7')
  assert.equal(historyOf(dimension).undoLabel, '更新线性尺寸')

  const label = service.update({
    id: 'an-2',
    patch: { position: p4, text: '主入口', height: 0.8, rotation: 0 },
  })
  assert.equal(label.status, 200)
  const labelDef = objectOf(documentOf(label), 'an-2')
  if (labelDef.kind !== 'text') throw new Error('unreachable')
  assert.equal(labelDef.position, p4)
  assert.equal(labelDef.text, '主入口')
  assert.equal(labelDef.height, 0.8)
  assert.equal(labelDef.rotation, 0)
  assert.equal(historyOf(label).undoLabel, '更新文字')

  const leader = service.update({
    id: 'an-3',
    patch: { points: [p1, p3, p4], text: '详图 B', height: 0.3 },
  })
  assert.equal(leader.status, 200)
  const leaderDef = objectOf(documentOf(leader), 'an-3')
  if (leaderDef.kind !== 'leader') throw new Error('unreachable')
  assert.deepEqual(leaderDef.points, [p1, p3, p4])
  assert.equal(leaderDef.text, '详图 B')
  assert.equal(historyOf(leader).undoLabel, '更新引线')

  const level = service.update({
    id: 'an-4',
    patch: { point: p3, textOverride: 'EL+3.000', precision: 0 },
  })
  assert.equal(level.status, 200)
  const levelDef = objectOf(documentOf(level), 'an-4')
  if (levelDef.kind !== 'level') throw new Error('unreachable')
  assert.equal(levelDef.point, p3)
  assert.equal(levelDef.textOverride, 'EL+3.000')
  assert.equal(levelDef.precision, 0)
  assert.equal(historyOf(level).undoLabel, '更新标高')
})

test('P216 更新 400/404/422：跨 kind 字段、未知 id、几何非法分别分档', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  service.create({ kind: 'linear-dimension', start: p1, end: p2, offset: [0, 0, 1] })
  service.create({ kind: 'text', position: p1, text: 'A', height: 0.2 })
  const before = service.state()

  const crossKind = service.update({ id: 'an-1', patch: { position: p2 } })
  assert.equal(crossKind.status, 400)
  assert.equal(errorOf(crossKind).field, 'patch.position')

  // 空补丁是语义错误（没有可更新字段），不是字段形状错误 → 422。
  const emptyPatch = service.update({ id: 'an-1', patch: {} })
  assert.equal(emptyPatch.status, 422)
  assert.equal(errorOf(emptyPatch).code, 'geo-invalid-patch')

  const unknown = service.update({ id: 'an-9', patch: { offset: [0, 0, 1] } })
  assert.equal(unknown.status, 404)
  assert.equal(errorOf(unknown).code, 'geo-not-found')

  // 点对象的 patch 白名单里没有注释字段：HTTP 层按 400 拒绝，不会进入 store。
  const wrongKindField = service.update({ id: p1, patch: { text: 'A' } })
  assert.equal(wrongKindField.status, 400)
  assert.equal(errorOf(wrongKindField).field, 'patch.text')

  // offset 的 NaN/长度错是 HTTP 形状错误（400），不是文档校验。
  const badOffsetShape = service.update({ id: 'an-1', patch: { offset: [0, 0, Number.NaN] } })
  assert.equal(badOffsetShape.status, 400)

  for (const [id, patch, code] of [
    ['an-1', { start: p1, end: p1 }, 'geo-annotation-invalid'],
    ['an-1', { precision: 8 }, 'geo-annotation-invalid'],
    ['an-2', { height: 0 }, 'geo-annotation-invalid'],
    ['an-2', { text: '' }, 'geo-annotation-invalid'],
  ] as const) {
    const response = service.update({ id, patch })
    assert.equal(response.status, 422, `${id} ${JSON.stringify(patch)}`)
    assert.equal(errorOf(response).code, 'geo-invalid-document')
    assert.ok(errorOf(response).issues?.some((issue) => issue.code === code))
  }

  assert.deepEqual(documentOf(service.state()).objects, documentOf(before).objects)
  assert.equal(historyOf(service.state()).depth, 4)
})

test('P216 删除：被注释引用的点 409 带 referrers；force 级联一次 undo', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  service.create({ kind: 'linear-dimension', start: p1, end: p2, offset: [0, 0, 1] })
  service.create({ kind: 'leader', points: [p1, p2], text: 'A', height: 0.2 })

  const blocked = service.remove({ id: p1 })
  assert.equal(blocked.status, 409)
  assert.equal(errorOf(blocked).code, 'geo-in-use')
  assert.deepEqual(
    errorOf(blocked).referrers?.map((referrer) => referrer.id).sort(),
    ['an-1', 'an-2'],
  )

  const deleted = service.remove({ id: p1, force: true })
  assert.equal(deleted.status, 200)
  assert.deepEqual(
    (deleted.body['deleted'] as readonly string[]).slice().sort(),
    ['an-1', 'an-2', p1].sort(),
  )
  const remaining = documentOf(deleted).objects.map((object) => object.id)
  assert.deepEqual(remaining, [p2])
})

test('P216 批量创建/更新注释：各只有一条 undo，任一条非法整批零写入', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])

  const batch = service.createBatch({
    objects: [
      { kind: 'linear-dimension', start: p1, end: p2, offset: [0, 0, 1] },
      { kind: 'text', position: p2, text: '入口', height: 0.5 },
    ],
  })
  assert.equal(batch.status, 200)
  assert.deepEqual(batch.body['ids'], ['an-1', 'an-2'])
  const batchHistory = historyOf(batch)
  assert.equal(batchHistory.depth, 3)
  assert.equal(batchHistory.undoLabel, '批量创建几何对象')

  const updates = service.updateBatch({
    patches: [
      { id: 'an-1', patch: { offset: [0, 0, 2] } },
      { id: 'an-2', patch: { text: '主入口' } },
    ],
  })
  assert.equal(updates.status, 200)
  assert.equal(historyOf(updates).depth, 4)
  const dimensionDef = objectOf(documentOf(updates), 'an-1')
  if (dimensionDef.kind !== 'linear-dimension') throw new Error('unreachable')
  assert.deepEqual(dimensionDef.offset, [0, 0, 2])

  const before = JSON.stringify(documentOf(updates))
  const depth = historyOf(updates).depth
  const badBatch = service.updateBatch({
    patches: [
      { id: 'an-1', patch: { offset: [0, 0, 3] } },
      { id: 'an-2', patch: { height: 0 } },
    ],
  })
  assert.equal(badBatch.status, 422)
  assert.equal(JSON.stringify(documentOf(service.state())), before)
  assert.equal(historyOf(service.state()).depth, depth)
})

test('P216 脚本事务：一次 create 注释 + update 已有注释，一条 undo', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  service.create({ kind: 'linear-dimension', start: p1, end: p2, offset: [0, 0, 1] })

  const result = service.script({
    actions: [
      { op: 'create', objects: [{ kind: 'text', position: p1, text: 'A', height: 0.5 }] },
      {
        op: 'update',
        patches: [{ id: 'an-1', patch: { precision: 1, offset: [0, 0, 2] } }],
      },
    ],
  })
  assert.equal(result.status, 200)
  assert.deepEqual(result.body['ids'], ['an-2'])
  assert.equal(historyOf(result).depth, 4)
  assert.equal(historyOf(result).undoLabel, '运行几何脚本')
  const dimensionDef = objectOf(documentOf(result), 'an-1')
  if (dimensionDef.kind !== 'linear-dimension') throw new Error('unreachable')
  assert.equal(dimensionDef.precision, 1)
  assert.deepEqual(dimensionDef.offset, [0, 0, 2])
})

test('P216 保存/打开与老文档：注释与计数器往返稳定，缺计数打开补 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p169-geo-api-'))
  tempDirs.push(dir)
  const service = createGeoService({ dataDir: dir })
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  service.create({ kind: 'linear-dimension', start: p1, end: p2, offset: [0, 0, 1] })
  service.create({ kind: 'text', position: p2, text: '入口', height: 0.5 })

  const saved = service.save()
  assert.equal(saved.status, 200)
  const path = join(dir, GEO_DOCUMENT_FILENAME)
  const reopened = createGeoService({ dataDir: dir }).open()
  assert.equal(reopened.status, 200)
  assert.equal(historyOf(reopened).depth, 0)
  assert.equal(documentOf(reopened).counters.annotation, 2)

  // v5 不再为缺字段的文档"补 0"：counters.annotation 缺失 → 打开被拒绝（422）。
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  const counters = { ...(raw['counters'] as Record<string, number>) }
  delete counters['annotation']
  const oldObjects = (raw['objects'] as readonly Record<string, unknown>[]).filter((object) =>
    String(object['id']).startsWith('pt-'),
  )
  writeFileSync(path, JSON.stringify({ ...raw, counters, objects: oldObjects }), 'utf8')

  const oldService = createGeoService({ dataDir: dir })
  const opened = oldService.open()
  assert.equal(opened.status, 422)
  assert.equal(errorOf(opened).code, 'geo-open-failed')
  assert.ok(
    (errorOf(opened).issues ?? []).some((issue) => issue.code === 'geo-counters-invalid'),
  )
  // 拒绝打开不污染内存文档；新建注释仍从 an-1 起编（内存文档是空文档）。
  assert.equal(documentOf(oldService.state()).objects.length, 0)
  const created = oldService.create({
    kind: 'text',
    position: p1,
    text: '新注释',
    height: 0.2,
  })
  assert.equal(created.status, 422, '引用不存在的点应被写闸门拒绝')
})

test('S4 偏移/壳曲面：文档创建、surface-spec 返回重建链、翻转选项进链、undo 与非法零写入', () => {
  const { service } = makeService()
  const curves = createSurfaceCurves(service)
  const planar = createdId(
    service.create({ kind: 'planar-surface', boundaries: [curves.planarBoundary] }),
  )

  const offset = service.create({
    kind: 'offset-surface',
    source: planar,
    distance: 0.5,
  })
  assert.equal(offset.status, 200)
  const offsetId = createdId(offset)
  assert.equal(offsetId.startsWith('sf-'), true)
  const offsetDef = findGeoObject(documentOf(service.state()), offsetId)
  assert.ok(offsetDef !== undefined && offsetDef.kind === 'offset-surface')
  if (offsetDef.kind === 'offset-surface') {
    assert.equal(offsetDef.source, planar)
    assert.equal(offsetDef.distance, 0.5)
  }
  const offsetSpec = service.surfaceSpec(offsetId)
  assert.equal(offsetSpec.status, 200)
  assert.deepEqual(
    (offsetSpec.body as { steps?: Array<{ type: string }> }).steps?.map((step) => step.type),
    ['surface', 'offset'],
  )

  // 翻转选项：surface-spec 在链尾追加 flip（面积/坐标不变，显示朝向改变）。
  const flipResponse = service.update({ id: offsetId, patch: { options: { flipped: true } } })
  assert.equal(flipResponse.status, 200, JSON.stringify(flipResponse.body))
  const flippedSpec = service.surfaceSpec(offsetId)
  assert.deepEqual(
    (flippedSpec.body as { steps?: Array<{ type: string }> }).steps?.map((step) => step.type),
    ['surface', 'offset', 'flip'],
  )
  assert.equal(service.undo().status, 200)
  const revertedSpec = service.surfaceSpec(offsetId)
  assert.deepEqual(
    (revertedSpec.body as { steps?: Array<{ type: string }> }).steps?.map((step) => step.type),
    ['surface', 'offset'],
  )

  const shell = service.create({
    kind: 'shell-surface',
    source: planar,
    thickness: 0.1,
  })
  assert.equal(shell.status, 200)
  const shellId = createdId(shell)
  const shellDef = findGeoObject(documentOf(service.state()), shellId)
  assert.ok(shellDef !== undefined && shellDef.kind === 'shell-surface')
  const shellSpec = service.surfaceSpec(shellId)
  assert.deepEqual(
    (shellSpec.body as { steps?: Array<{ type: string }> }).steps?.map((step) => step.type),
    ['surface', 'shell'],
  )

  // 非法：零距离、零壁厚、来源是曲线、来源不存在 → 422 且零写入。
  const depth = historyOf(service.state()).depth
  const objectCount = documentOf(service.state()).objects.length
  // 零/负参数是请求形状错误（400）；来源不是曲面/不存在是文档校验错误（422）。
  for (const body of [
    { kind: 'offset-surface', source: planar, distance: 0 },
    { kind: 'shell-surface', source: planar, thickness: 0 },
    { kind: 'shell-surface', source: planar, thickness: -0.1 },
  ]) {
    const response = service.create(body)
    assert.equal(response.status, 400, JSON.stringify(body))
    assert.equal(errorOf(response).code, 'geo-invalid-parameter')
  }
  for (const body of [
    { kind: 'offset-surface', source: curves.planarBoundary, distance: 0.5 },
    { kind: 'offset-surface', source: 'sf-99', distance: 0.5 },
  ]) {
    const response = service.create(body)
    assert.equal(response.status, 422, JSON.stringify(body))
    assert.equal(errorOf(response).code, 'geo-invalid-document')
  }
  assert.equal(historyOf(service.state()).depth, depth)
  assert.equal(documentOf(service.state()).objects.length, objectCount)

  // 来源保护：删除 planar 被 offset/shell 引用 → 409，不级联。
  const removed = service.remove({ id: planar })
  assert.equal(removed.status, 409)
  assert.equal(errorOf(removed).code, 'geo-in-use')
})

test('多重曲面（P259）：BRep 快照 + 拓扑 + 网格经 HTTP 落文档，保存/重开与 3dm 告警', () => {
  const { dir, service } = makeService()
  const boundary = service.create(
    polylineBody(
      [
        [0, 0, 0],
        [4, 0, 0],
        [4, 2, 0],
        [0, 2, 0],
      ],
      true,
    ),
  )
  assert.equal(boundary.status, 200)
  const boundaryId = boundary.body['id'] as string
  const base = service.create({ kind: 'planar-surface', boundaries: [boundaryId] })
  assert.equal(base.status, 200)
  const baseId = base.body['id'] as string
  const mesh = encodeMesh(
    Float32Array.from([0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0]),
    Uint32Array.from([0, 1, 2, 0, 2, 3]),
    Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  )
  const brepBase64 = Buffer.from('ISO-10303-21;\nFAKE BREP\n').toString('base64')
  const brep = { codec: 'occt-brep@1', dataBase64: brepBase64 }
  const created = service.create({
    kind: 'polysurface',
    sources: [baseId],
    brep,
    topology: {
      solid: false,
      faces: [{ area: 8 }],
      edges: [
        { points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] },
        { points: [[4, 0, 0], [4, 2, 0]], faceIndices: [0] },
      ],
    },
    mesh,
    area: 8,
    bounds: { min: [0, 0, 0], max: [4, 2, 0] },
    valid: true,
    style: { name: '组合面' },
  })
  assert.equal(created.status, 200)
  const id = created.body['id'] as string
  assert.match(id, /^sf-\d+$/)
  assert.equal((created.body['history'] as HistoryView).undoLabel, '创建多重曲面')
  const document = created.body['document'] as ArchDocument
  const object = findGeoObject(document, id)
  assert.ok(object?.kind === 'polysurface')
  assert.deepEqual(object.sources, [baseId])
  assert.deepEqual(object.brep, brep)
  assert.equal(object.area, 8)
  assert.equal(object.topology.faces.length, 1)
  assert.equal(object.mesh.triangleCount, 2)
  assert.equal(object.style?.name, '组合面')

  // 保存 → 新服务打开：BRep/拓扑/网格/引用都保留，历史清空。
  const saved = service.save()
  assert.equal(saved.status, 200)
  const reopened = createGeoService({ dataDir: dir })
  const opened = reopened.open()
  assert.equal(opened.status, 200)
  const reopenedObject = findGeoObject(opened.body['document'] as ArchDocument, id)
  assert.ok(reopenedObject?.kind === 'polysurface')
  assert.deepEqual(reopenedObject.brep, brep)
  assert.equal(reopenedObject.mesh.vertexCount, 4)
  assert.equal((opened.body['history'] as HistoryView).depth, 0)

  // 3dm 导出：落地为网格并告警，不伪装成 Rhino Brep。
  const exported = reopened.export3dm()
  assert.equal(exported.status, 200)
  const warnings = exported.body['warnings'] as string[]
  assert.ok(
    warnings.some((warning) => warning.includes('多重曲面') && warning.includes('brep')),
    warnings.join(' / '),
  )

  // 坏 BRep base64 由写闸门拒成 422（形状合法、内容不合法）。
  const bad = service.create({
    kind: 'polysurface',
    sources: [baseId],
    brep: { codec: 'occt-brep@1', dataBase64: '***not-base64***' },
    topology: {
      solid: false,
      faces: [{ area: 8 }],
      edges: [{ points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] }],
    },
    mesh,
    area: 8,
    bounds: { min: [0, 0, 0], max: [4, 2, 0] },
    valid: true,
  })
  assert.equal(bad.status, 422)
  const badError = bad.body['error'] as ErrorView
  assert.equal(badError.code, 'geo-invalid-document')
  assert.ok(
    Array.isArray(badError.issues) &&
      badError.issues.some((issue) => issue.code === 'solid-import-failed'),
    JSON.stringify(badError.issues),
  )

  // 旧文档语义：只有 brepBase64、没有 codec → 422 solid-import-failed，不按 occt 兜底。
  const legacy = service.create({
    kind: 'polysurface',
    sources: [baseId],
    brepBase64,
    topology: {
      solid: false,
      faces: [{ area: 8 }],
      edges: [{ points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] }],
    },
    mesh,
    area: 8,
    bounds: { min: [0, 0, 0], max: [4, 2, 0] },
    valid: true,
  })
  assert.equal(legacy.status, 400)
  assert.equal((legacy.body['error'] as ErrorView).code, 'geo-invalid-parameter')
  const missingCodec = service.create({
    kind: 'polysurface',
    sources: [baseId],
    brep: { dataBase64: brepBase64 },
    topology: {
      solid: false,
      faces: [{ area: 8 }],
      edges: [{ points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] }],
    },
    mesh,
    area: 8,
    bounds: { min: [0, 0, 0], max: [4, 2, 0] },
    valid: true,
  })
  assert.equal(missingCodec.status, 422)
  assert.equal((missingCodec.body['error'] as ErrorView).code, 'solid-import-failed')

  // patch 只允许样式；几何字段不在白名单里（400），不会误改快照。
  const patched = service.update({ id, patch: { style: { color: '#112233' } } })
  assert.equal(patched.status, 200)
  const patchedObject = findGeoObject(service.store.document, id)
  assert.ok(patchedObject?.kind === 'polysurface')
  assert.equal(patchedObject.style?.color, '#112233')
  const geometryPatch = service.update({ id, patch: { brep: { codec: 'occt-brep@1', dataBase64: 'AAAA' } } })
  assert.equal(geometryPatch.status, 400)
})

test('多重曲面重建（P266）：recapture 一条 undo、保留样式/溯源、坏字段 400', () => {
  const { service } = makeService()
  const mesh = encodeMesh(
    Float32Array.from([0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0]),
    Uint32Array.from([0, 1, 2, 0, 2, 3]),
    Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  )
  const brepBase64 = Buffer.from('ISO-10303-21;\nFAKE BREP\n').toString('base64')
  const brep = { codec: 'occt-brep@1', dataBase64: brepBase64 }
  const created = service.create({
    kind: 'polysurface',
    sources: [],
    brep,
    topology: {
      solid: false,
      faces: [{ area: 8, triangleCount: 2 }],
      edges: [{ points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] }],
    },
    mesh,
    area: 8,
    bounds: { min: [0, 0, 0], max: [4, 2, 0] },
    valid: true,
    editHistory: [{ op: 'split', sourceId: 'sf-9', faces: [0] }],
    style: { name: '面块', color: '#112233' },
  })
  assert.equal(created.status, 200)
  const id = created.body['id'] as string
  const beforeDepth = (created.body['history'] as HistoryView).depth
  const rebuiltMesh = encodeMesh(
    Float32Array.from([0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0]),
    Uint32Array.from([0, 1, 2, 0, 2, 3]),
  )
  const rebuilt = service.recapturePolySurface({
    id,
    brep: {
      codec: 'occt-brep@1',
      dataBase64: Buffer.from('ISO-10303-21;\nREBUILT\n').toString('base64'),
    },
    topology: {
      solid: false,
      faces: [{ area: 8, triangleCount: 2 }],
      edges: [{ points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0] }],
    },
    mesh: rebuiltMesh,
    area: 8,
    bounds: { min: [0, 0, 0], max: [4, 2, 0] },
    valid: true,
  })
  assert.equal(rebuilt.status, 200)
  assert.equal((rebuilt.body['history'] as HistoryView).depth, beforeDepth + 1)
  assert.equal((rebuilt.body['history'] as HistoryView).undoLabel, '重建多重曲面')
  const object = findGeoObject(service.store.document, id)
  assert.ok(object?.kind === 'polysurface')
  assert.notEqual(object.brep.dataBase64, brepBase64)
  assert.deepEqual(object.editHistory, [{ op: 'split', sourceId: 'sf-9', faces: [0] }])
  assert.equal(object.style?.name, '面块')

  // 撤销：几何/快照回到重建前，历史标签不对应也仍然一致。
  const undone = service.undo()
  assert.equal(undone.status, 200)
  const original = findGeoObject(service.store.document, id)
  assert.ok(original?.kind === 'polysurface')
  assert.deepEqual(original.brep, brep)

  // 形状/语义错误：未知字段 400、非多重曲面 400、面数不一致 422（零写入）。
  assert.equal(service.recapturePolySurface({ id, extra: 1 }).status, 400)
  const point = service.create({ kind: 'point', point: [0, 0, 0] })
  const pointId = point.body['id'] as string
  assert.equal(
    service.recapturePolySurface({
      id: pointId,
      brep,
      topology: { solid: false, faces: [{ area: 1 }], edges: [] },
      mesh,
      area: 1,
      bounds: { min: [0, 0, 0], max: [1, 1, 0] },
      valid: true,
    }).status,
    400,
  )
  assert.equal(
    service.recapturePolySurface({
      id,
      brep,
      topology: { solid: false, faces: [{ area: 8, triangleCount: 1 }], edges: [] },
      mesh,
      area: 8,
      bounds: { min: [0, 0, 0], max: [4, 2, 0] },
      valid: true,
    }).status,
    422,
  )
})

// ─────────────────────── 文档级 NURBS 曲面（P293） ───────────────────────

test('P293 POST /api/geo/objects kind:nurbs-surface：创建/撤销/重开，surface-spec 给 control-net 步骤', () => {
  const { service } = makeService()
  const poles = [
    [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
    [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
    [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
  ]
  const response = service.create({
    kind: 'nurbs-surface',
    degreeU: 2,
    degreeV: 2,
    poles,
    knotsU: [0, 1],
    multiplicitiesU: [3, 3],
    knotsV: [0, 1],
    multiplicitiesV: [3, 3],
    closedU: false,
    closedV: false,
  })
  assert.equal(response.status, 200)
  const id = createdId(response)
  assert.equal(id, 'sf-1')
  assert.equal(historyOf(response).undoLabel, '创建 NURBS 曲面')
  const object = objectOf(documentOf(response), id)
  assert.equal(object.kind, 'nurbs-surface')
  if (object.kind !== 'nurbs-surface') return
  assert.deepEqual(object.poles, poles)
  assert.deepEqual(object.knotsU, [0, 1])
  assert.equal(documentOf(response).counters.surface, 1)

  // surface-spec：单步 control-net（客户端按它走 native sidecar）。
  const spec = service.surfaceSpec(id)
  assert.equal(spec.status, 200)
  const steps = spec.body['steps']
  assert.ok(Array.isArray(steps) && steps.length === 1)
  const step = steps[0] as Record<string, unknown>
  assert.equal(step['type'], 'control-net')
  const surface = step['surface'] as Record<string, unknown>
  assert.equal(surface['degreeU'], 2)
  assert.deepEqual(surface['poles'], poles)

  // 保存/重开：控制网随文档走。
  const saved = service.save()
  assert.equal(saved.status, 200)
  const reopened = service.open()
  assert.equal(reopened.status, 200)
  const reopenedObject = objectOf(documentOf(reopened), id)
  assert.equal(reopenedObject.kind, 'nurbs-surface')
  if (reopenedObject.kind === 'nurbs-surface') {
    assert.deepEqual(reopenedObject.poles, poles)
    assert.deepEqual(reopenedObject.multiplicitiesV, [3, 3])
  }
})

test('P293 PATCH 极点：一条 undo；非法网格 422 零写入；形状错误 400', () => {
  const { service } = makeService()
  const poles = [
    [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
    [[1, 0, 0], [1, 1, 0], [1, 2, 0]],
    [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
  ]
  const created = service.create({
    kind: 'nurbs-surface',
    degreeU: 2,
    degreeV: 2,
    poles,
    knotsU: [0, 1],
    multiplicitiesU: [3, 3],
    knotsV: [0, 1],
    multiplicitiesV: [3, 3],
    closedU: false,
    closedV: false,
  })
  const id = createdId(created)
  const movedPoles = poles.map((row) => row.map((point) => [...point]))
  const movedRow = movedPoles[1]
  assert.ok(movedRow !== undefined)
  movedRow[1] = [1, 1, 4]
  const updated = service.update({ id, patch: { poles: movedPoles } })
  assert.equal(updated.status, 200)
  assert.equal(historyOf(updated).undoLabel, '更新 NURBS 曲面')
  const object = objectOf(documentOf(updated), id)
  assert.ok(object.kind === 'nurbs-surface')
  if (object.kind === 'nurbs-surface') assert.deepEqual(object.poles[1]?.[1], [1, 1, 4])

  // 撤销恢复旧极点（一条 undo）。
  const undone = service.undo()
  assert.equal(undone.status, 200)
  const restored = objectOf(documentOf(undone), id)
  assert.ok(restored.kind === 'nurbs-surface')
  if (restored.kind === 'nurbs-surface') assert.deepEqual(restored.poles[1]?.[1], [1, 1, 0])

  // 重数之和对不上 → 422，零写入。
  const before = serializeArchDocument(documentOf(undone))
  const depth = historyOf(undone).depth
  const invalid = service.update({ id, patch: { multiplicitiesU: [2, 2] } })
  assert.equal(invalid.status, 422)
  const current = service.state()
  assert.equal(serializeArchDocument(documentOf(current)), before)
  assert.equal(historyOf(current).depth, depth)

  // 极点少于 2×2 → 422（形状合法、几何契约不满足，交给文档校验器）。
  const ragged = service.update({ id, patch: { poles: [[[0, 0, 0]]] } })
  assert.equal(ragged.status, 422)
  // 极点不是数组 → 400（HTTP 形状错误）。
  const notGrid = service.update({ id, patch: { poles: 'nope' } })
  assert.equal(notGrid.status, 400)
  // 未知字段 → 400。
  const extra = service.create({
    kind: 'nurbs-surface',
    degreeU: 1,
    degreeV: 1,
    poles: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]],
    knotsU: [0, 1],
    multiplicitiesU: [2, 2],
    knotsV: [0, 1],
    multiplicitiesV: [2, 2],
    closedU: false,
    closedV: false,
    controlNet: [],
  })
  assert.equal(extra.status, 400)
})

test('等分全链路契约：/api/geo/curve/divide → route(divide) → dispatch → kernel.divideGeoCurve', async () => {
  // 客户端 `geo-curve-session` 的端点常量与这条字符串一致（client test 锁住），
  // 服务端路由与 dispatch 也必须落在同一个 action 名上；任何一处改名都会在这里失败。
  assert.deepEqual(resolveGeoCurveRoute('POST', '/api/geo/curve/divide'), {
    kind: 'action',
    action: 'divide',
  })
  const calls: unknown[][] = []
  const service = createGeoCurveService(makeCurveKernel(calls))
  const dispatched = await dispatchGeoCurveAction(service, 'divide', {
    curveId: 'curve-1',
    request: { segments: 4 },
  })
  assert.equal(dispatched.status, 200)
  assert.equal(dispatched.body['ok'], true)
  const division = dispatched.body['division'] as { points: unknown[]; segments: number }
  assert.equal(division.segments, 4)
  assert.deepEqual(calls[0], ['divide', 'curve-1', { segments: 4 }])

  // 未知 action 的错误原文保留“未知的曲线内核操作”，不会静默 200。
  const unknown = await dispatchGeoCurveAction(service, 'divide-distance', {
    curveId: 'curve-1',
    request: { distance: 1 },
  })
  assert.equal(unknown.status, 404)
  assert.match(
    (unknown.body['error'] as { message: string }).message,
    /未知的曲线内核操作：divide-distance/,
  )
})

/* ───────────────────── 中性 B-Rep 导出（M1-B2） ───────────────────── */

function brepDocumentForExport(): ArchDocument {
  const fixture = JSON.parse(
    readFileSync(
      new URL('../../../packages/bio-geom/test/fixtures/brep-topology.json', import.meta.url),
      'utf8',
    ),
  ) as unknown
  const imported = brepFromThreeDmRecord(fixture)
  assert.equal(imported.ok, true, imported.ok ? '' : JSON.stringify(imported.issues))
  if (!imported.ok) throw new Error('unreachable')
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 1, mesh: 0, annotation: 0, block: 0, layer: 1 },
    objects: [
      {
        kind: 'brep',
        id: 'sf-1',
        layerId: 'ly-1',
        brep: imported.brep,
        bounds: { min: [-140, 150, 0], max: [-130, 165, 20] },
        topologyComplete: true,
      },
    ],
  }
}

test('中性 B-Rep：没有 brepBytes 时导出显式失败（不静默丢几何）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-geo-brep-export-missing-'))
  try {
    const service = createGeoService({ dataDir: dir })
    const imported = service.importParsedDocument(brepDocumentForExport())
    assert.equal(imported.status, 200)
    const response = service.export3dm()
    assert.equal(response.status, 422)
    const error = errorOf(response)
    assert.equal(error.code, 'geo-3dm-export-failed')
    assert.match(error.message, /brepBytes|B-Rep/)
    // documentRef 是只读引用：导出路由不必为 30k brep 深拷贝整份文档。
    assert.equal(service.documentRef().objects[0]?.kind, 'brep')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test(
  '中性 B-Rep：原生 writer 字节 + 服务导出 → 3dm → 重导入计数一致',
  {
    skip:
      resolveNative3dmBinary().ok === false
        ? '没有构建 tools/3dm-sidecar（3dm-sidecar）'
        : false,
  },
  async () => {
    const resolution = resolveNative3dmBinary()
    assert.equal(resolution.ok, true)
    if (!resolution.ok || resolution.binPath === undefined) return
    const dir = mkdtempSync(join(tmpdir(), 'bio-geo-brep-export-'))
    try {
      const document = brepDocumentForExport()
      const service = createGeoService({ dataDir: dir })
      assert.equal(service.importParsedDocument(document).status, 200)
      const written = await writeBrepsTo3dm(collectBrepExports(document), {
        binPath: resolution.binPath,
        timeoutMs: 120_000,
      })
      const response = service.export3dm(written.bytes)
      assert.equal(response.status, 200, JSON.stringify(response.body['error'] ?? {}))
      const body = response.body as Record<string, unknown>
      assert.equal(body['filename'], 'model.3dm')
      const bytes = new Uint8Array(Buffer.from(body['bytesBase64'] as string, 'base64'))
      const file = join(dir, 'brep-export.3dm')
      writeFileSync(file, bytes)
      const reimported = await import3dmFromPath(file, {
        backend: 'native',
        binaryPath: resolution.binPath,
        timeoutMs: 300_000,
      })
      const breps = reimported.document.objects.filter((object) => object.kind === 'brep')
      assert.equal(breps.length, 1)
      const brep = breps[0]
      if (brep?.kind !== 'brep') assert.fail('重导入没有 brep')
      const original = document.objects[0]
      assert.equal(original?.kind, 'brep')
      if (original?.kind !== 'brep') return
      assert.deepEqual(brepCounts(brep.brep), brepCounts(original.brep))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)
