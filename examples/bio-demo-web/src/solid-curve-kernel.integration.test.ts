/**
 * 真机集成测试：精确圆 / 三点弧 / 椭圆的 OCCT 内核接线（P170/M2b）。
 *
 * 与 `solid-geo-kernel.integration.test.ts` 同一口径：每个断言都经过真实
 * worker + wasm（`GC_MakeCircle` / `GC_MakeArcOfCircle` / `GC_MakeEllipse`、
 * `BRepBuilderAPI_MakeEdge`、`BRepGProp`、`BRepBndLib`、
 * `BRepAdaptor_Curve`、`GeomAPI_ProjectPointOnCurve`），没有替身。
 *
 * 数字口径：
 * - 圆 r=2 → 4π（B-Rep 线性积分为双精度精确值）；
 * - 弧三点 (0,0,0)/(2,2,0)/(4,0,0) → 半圆 2π，半径 2、圆心 (2,0,0)；
 * - 椭圆 3/1.5 → 与 Ramanujan 近似比较（误差 < 0.1%）。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { isSolidKernelError } from '@building-in-one/bio-solid'
import type {
  GeoCurveDivideRequest,
  GeoCurveInfo,
  GeoCurveSpec,
  SolidBBox,
  SolidKernelError,
} from '@building-in-one/bio-solid'

import { SolidKernelClient } from './solid-kernel.ts'

const kernel = new SolidKernelClient({ timeoutMs: 180_000, startupTimeoutMs: 180_000 })

/** 测试过程中创建且尚未释放的曲线（失败时 after 兜底释放，避免 worker 留垃圾）。 */
const aliveCurves = new Set<string>()

async function createCurve(spec: GeoCurveSpec): Promise<GeoCurveInfo> {
  const info = await kernel.createGeoCurve(spec)
  aliveCurves.add(info.curveId)
  return info
}

async function disposeCurve(curveId: string): Promise<boolean> {
  aliveCurves.delete(curveId)
  return kernel.disposeGeoCurve(curveId)
}

function near(actual: number, expected: number, relative = 1e-9): void {
  const scale = Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= relative * scale,
    `${actual} ≠ ${expected}（相对误差 ${Math.abs(actual - expected) / scale}）`,
  )
}

/** 绝对容差断言（长度断言按任务口径给绝对误差）。 */
function close(actual: number, expected: number, tolerance: number): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${actual} ≠ ${expected}（绝对误差 ${Math.abs(actual - expected)} > ${tolerance}）`,
  )
}

function pointNear(
  actual: readonly [number, number, number],
  expected: readonly [number, number, number],
  tolerance = 1e-9,
): void {
  for (const axis of [0, 1, 2] as const) {
    assert.ok(
      Math.abs(actual[axis] - expected[axis]) <= tolerance,
      `点 ${actual.join(',')} ≠ ${expected.join(',')}（轴 ${axis}）`,
    )
  }
}

function boundsNear(actual: SolidBBox, expected: SolidBBox, tolerance = 1e-9): void {
  for (const axis of [0, 1, 2] as const) {
    near(actual.min[axis], expected.min[axis], tolerance)
    near(actual.max[axis], expected.max[axis], tolerance)
  }
}

function pointOnCircle(radius: number, angle: number): readonly [number, number, number] {
  return [Math.cos(angle) * radius, Math.sin(angle) * radius, 0]
}

function distanceOf(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function expectError(
  predicate: (error: SolidKernelError) => boolean,
): (error: unknown) => boolean {
  return (error: unknown) => {
    assert.equal(isSolidKernelError(error), true, `不是契约错误：${String(error)}`)
    if (!isSolidKernelError(error)) return false
    assert.equal(predicate(error), true, `错误不符合预期：${JSON.stringify(error)}`)
    return true
  }
}

function invalidParameter(field?: string): (error: unknown) => boolean {
  return expectError(
    (error) =>
      error.code === 'solid-invalid-parameter' && (field === undefined || error.field === field),
  )
}

function curveNotFound(curveId: string): (error: unknown) => boolean {
  return expectError(
    (error) => error.code === 'solid-body-not-found' && error.message.includes(curveId),
  )
}

/** Ramanujan 椭圆周长近似（a ≥ b）。 */
function ramanujanPerimeter(a: number, b: number): number {
  return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)))
}

const CIRCLE_R2: GeoCurveSpec = {
  kind: 'circle',
  center: [0, 0, 0],
  normal: [0, 0, 1],
  radius: 2,
}

/** 半圆：圆心 (2,0,0)、r=2，从 (0,0,0) 经 (2,2,0) 到 (4,0,0)。 */
const HALF_ARC: GeoCurveSpec = {
  kind: 'arc',
  start: [0, 0, 0],
  through: [2, 2, 0],
  end: [4, 0, 0],
}

const ELLIPSE_3_1_5: GeoCurveSpec = {
  kind: 'ellipse',
  center: [0, 0, 0],
  normal: [0, 0, 1],
  majorRadius: 3,
  minorRadius: 1.5,
  rotation: 0,
}

describe('OCCT 精确曲线内核（真机，P170/M2b）', () => {
  before(async () => {
    const status = await kernel.status()
    assert.equal(status.version, 'opencascade.js@1.1.1')
    assert.ok(status.wasmBytes > 60 * 1024 * 1024)
    assert.equal(status.bodies, 0)
  })

  after(async () => {
    for (const curveId of aliveCurves) {
      await kernel.disposeGeoCurve(curveId).catch(() => {
        // 收尾失败不改变测试结论；worker 随 close() 一起释放。
      })
    }
    await kernel.close()
  })

  test('circle r=2：长度 4π、bounds 4×4×0、采样 64 点闭合、投影最近点', async () => {
    const info = await createCurve(CIRCLE_R2)
    assert.match(info.curveId, /^curve-\d+$/)
    assert.equal(info.kind, 'circle')
    close(info.length, 4 * Math.PI, 1e-9)
    boundsNear(info.bounds, { min: [-2, -2, 0], max: [2, 2, 0] })
    console.log(`[curve] circle r=2: length=${info.length} bounds=${JSON.stringify(info.bounds)}`)

    const tessellated = await kernel.tessellateGeoCurve(info.curveId)
    assert.equal(tessellated.closed, true)
    assert.equal(tessellated.points.length, 64, '圆缺省 64 段，首尾不重复')
    close(tessellated.length, 4 * Math.PI, 1e-9)
    // 所有采样点都在半径为 2 的圆上，z=0。
    let maxRadiusError = 0
    for (const point of tessellated.points) {
      maxRadiusError = Math.max(maxRadiusError, Math.abs(Math.hypot(point[0], point[1]) - 2))
      assert.ok(Math.abs(point[2]) <= 1e-12, `z 应为 0：${point[2]}`)
    }
    assert.ok(maxRadiusError <= 1e-12, `采样点偏离圆 ${maxRadiusError} m`)
    pointNear(tessellated.points[0] as [number, number, number], [2, 0, 0], 1e-12)
    const last = tessellated.points[tessellated.points.length - 1] as [number, number, number]
    assert.ok(
      Math.abs(last[0] - 2 * Math.cos((2 * Math.PI * 63) / 64)) <= 1e-12 &&
        Math.abs(last[1] - 2 * Math.sin((2 * Math.PI * 63) / 64)) <= 1e-12,
      `末点 ${last.join(',')} 应是 63/64 圈处`,
    )

    const eight = await kernel.tessellateGeoCurve(info.curveId, { segments: 8 })
    assert.equal(eight.points.length, 8)
    assert.equal(eight.closed, true)

    // chord=0.01 on r=2 → ceil(π / acos(0.995)) = 32 段。
    const byChord = await kernel.tessellateGeoCurve(info.curveId, { chord: 0.01 })
    assert.equal(byChord.points.length, 32)

    const projection = await kernel.projectPointToGeoCurve(info.curveId, [3, 0, 0])
    assert.ok(projection)
    if (projection) {
      pointNear(projection.point, [2, 0, 0], 1e-12)
      close(projection.distance, 1, 1e-12)
      close(projection.parameter, 0, 1e-12)
    }
    const opposite = await kernel.projectPointToGeoCurve(info.curveId, [-3, 0, 0])
    assert.ok(opposite)
    if (opposite) {
      pointNear(opposite.point, [-2, 0, 0], 1e-12)
      close(opposite.distance, 1, 1e-12)
      close(opposite.parameter, 0.5, 1e-12)
    }
    // 轴上方的点：到圆上任意点等距 sqrt(2²+5²)。
    const above = await kernel.projectPointToGeoCurve(info.curveId, [0, 0, 5])
    assert.ok(above)
    if (above) close(above.distance, Math.sqrt(29), 1e-9)

    assert.equal(await disposeCurve(info.curveId), true)
  })

  test('arc 半圆：长度 2π、bounds 4×2×0、采样经过 (2,2,0)、投影中点', async () => {
    const info = await createCurve(HALF_ARC)
    assert.equal(info.kind, 'arc')
    close(info.length, 2 * Math.PI, 1e-6)
    boundsNear(info.bounds, { min: [0, 0, 0], max: [4, 2, 0] })
    console.log(`[curve] arc: length=${info.length} bounds=${JSON.stringify(info.bounds)}`)

    const tessellated = await kernel.tessellateGeoCurve(info.curveId)
    assert.equal(tessellated.closed, false)
    assert.equal(tessellated.points.length, 33, '弧缺省 32 段 + 首尾共 33 点')
    close(tessellated.length, 2 * Math.PI, 1e-6)
    pointNear(tessellated.points[0] as [number, number, number], [0, 0, 0], 1e-12)
    pointNear(
      tessellated.points[tessellated.points.length - 1] as [number, number, number],
      [4, 0, 0],
      1e-12,
    )
    // 均匀参数采样的中点必须精确落在经过点 (2,2,0) 上。
    const middle = tessellated.points[16] as [number, number, number]
    pointNear(middle, [2, 2, 0], 1e-12)
    // 每个采样点到圆心 (2,0,0) 都是 2。
    for (const point of tessellated.points) {
      const radius = Math.hypot(point[0] - 2, point[1])
      assert.ok(Math.abs(radius - 2) <= 1e-12, `采样点不在圆弧上（r=${radius}）`)
    }

    const projection = await kernel.projectPointToGeoCurve(info.curveId, [2, 3, 0])
    assert.ok(projection)
    if (projection) {
      pointNear(projection.point, [2, 2, 0], 1e-12)
      close(projection.distance, 1, 1e-12)
      close(projection.parameter, 0.5, 1e-12)
    }
    const atStart = await kernel.projectPointToGeoCurve(info.curveId, [0, 0, 0])
    assert.ok(atStart)
    if (atStart) {
      pointNear(atStart.point, [0, 0, 0], 1e-12)
      close(atStart.distance, 0, 1e-12)
      close(atStart.parameter, 0, 1e-12)
    }
    // 圆弧下方的点：最近点退化到端点，距离 sqrt(13)（到两个端点等距）。
    const below = await kernel.projectPointToGeoCurve(info.curveId, [2, -3, 0])
    assert.ok(below)
    if (below) {
      close(below.distance, Math.sqrt(13), 1e-9)
      assert.ok(
        Math.abs(below.parameter) <= 1e-12 || Math.abs(below.parameter - 1) <= 1e-12,
        `参数应夹在端点，实际 ${below.parameter}`,
      )
    }

    assert.equal(await disposeCurve(info.curveId), true)
  })

  test('ellipse 3/1.5：长度与 Ramanujan 误差 < 0.1%、bounds、采样在椭圆上、旋转生效', async () => {
    const info = await createCurve(ELLIPSE_3_1_5)
    assert.equal(info.kind, 'ellipse')
    const approximated = ramanujanPerimeter(3, 1.5)
    const relativeError = Math.abs(info.length - approximated) / approximated
    assert.ok(
      relativeError < 1e-3,
      `椭圆长度 ${info.length} 与 Ramanujan ${approximated} 相差 ${relativeError * 100}%`,
    )
    boundsNear(info.bounds, { min: [-3, -1.5, 0], max: [3, 1.5, 0] })
    console.log(
      `[curve] ellipse 3/1.5: length=${info.length} ramanujan=${approximated} err=${(relativeError * 100).toFixed(6)}%`,
    )

    const tessellated = await kernel.tessellateGeoCurve(info.curveId)
    assert.equal(tessellated.closed, true)
    assert.equal(tessellated.points.length, 64)
    let maxEquationError = 0
    for (const point of tessellated.points) {
      const value = (point[0] / 3) ** 2 + (point[1] / 1.5) ** 2
      maxEquationError = Math.max(maxEquationError, Math.abs(value - 1))
    }
    assert.ok(maxEquationError <= 1e-12, `采样点偏离椭圆 ${maxEquationError}`)
    pointNear(tessellated.points[0] as [number, number, number], [3, 0, 0], 1e-12)

    // rotation=π/2：长轴转到 +Y，包围盒随之变成 3×6。
    const rotated = await createCurve({
      ...ELLIPSE_3_1_5,
      rotation: Math.PI / 2,
    } as GeoCurveSpec)
    boundsNear(rotated.bounds, { min: [-1.5, -3, 0], max: [1.5, 3, 0] })
    const rotatedFirst = (await kernel.tessellateGeoCurve(rotated.curveId, { segments: 4 }))
      .points[0] as [number, number, number]
    pointNear(rotatedFirst, [0, 3, 0], 1e-12)

    assert.equal(await disposeCurve(info.curveId), true)
    assert.equal(await disposeCurve(rotated.curveId), true)
  })

  test('dispose 幂等；释放后 tessellate/project 报 solid-body-not-found，worker 仍可用', async () => {
    const info = await createCurve(CIRCLE_R2)
    assert.equal(await disposeCurve(info.curveId), true)
    assert.equal(await kernel.disposeGeoCurve(info.curveId), false)

    await assert.rejects(
      () => kernel.tessellateGeoCurve(info.curveId),
      curveNotFound(info.curveId),
    )
    await assert.rejects(
      () => kernel.projectPointToGeoCurve(info.curveId, [0, 0, 0]),
      curveNotFound(info.curveId),
    )

    const again = await createCurve(CIRCLE_R2)
    assert.notEqual(again.curveId, info.curveId)
    assert.equal(await disposeCurve(again.curveId), true)
  })

  test('body / shape / curve 命名空间隔离', async () => {
    const body = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    await assert.rejects(
      () => kernel.tessellateGeoCurve(body.bodyId),
      (error: unknown) =>
        isSolidKernelError(error) &&
        error.code === 'solid-body-not-found' &&
        error.message.includes(body.bodyId),
    )
    assert.equal(await kernel.disposeGeoCurve(body.bodyId), false)
    assert.equal(await kernel.dispose(body.bodyId), true)

    const shape = await kernel.createGeoShape({ kind: 'edge', start: [0, 0, 0], end: [3, 4, 0] })
    await assert.rejects(
      () => kernel.tessellateGeoCurve(shape.shapeId),
      (error: unknown) =>
        isSolidKernelError(error) &&
        error.code === 'solid-body-not-found' &&
        error.message.includes(shape.shapeId),
    )
    assert.equal(await kernel.disposeGeoCurve(shape.shapeId), false)
    assert.equal(await kernel.disposeGeoShape(shape.shapeId), true)
  })

  test('畸形 spec 一律 solid-invalid-parameter，且 worker 不崩溃', async () => {
    const cases: readonly { readonly spec: unknown; readonly field: string }[] = [
      { spec: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 0], radius: 2 }, field: 'spec.normal' },
      { spec: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 0 }, field: 'spec.radius' },
      { spec: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: -1 }, field: 'spec.radius' },
      { spec: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: Number.NaN }, field: 'spec.radius' },
      { spec: { kind: 'circle', center: [0, Number.NaN, 0], normal: [0, 0, 1], radius: 2 }, field: 'spec.center[1]' },
      { spec: { kind: 'arc', start: [0, 0, 0], through: [1, 0, 0], end: [2, 0, 0] }, field: 'spec.through' },
      { spec: { kind: 'arc', start: [0, 0, 0], through: [0, 0, 0], end: [2, 1, 0] }, field: 'spec.through' },
      { spec: { kind: 'arc', start: [0, 0, 0], through: [1, 1, 0], end: [1, 1, 0] }, field: 'spec.through' },
      {
        spec: { kind: 'ellipse', center: [0, 0, 0], normal: [0, 0, 1], majorRadius: 1, minorRadius: 2, rotation: 0 },
        field: 'spec.majorRadius',
      },
      {
        spec: { kind: 'ellipse', center: [0, 0, 0], normal: [0, 0, 1], majorRadius: 3, minorRadius: 1.5, rotation: Number.NaN },
        field: 'spec.rotation',
      },
      // 未知 kind：spline 已是合法 kind，这里用真正的未知值。
      { spec: { kind: 'hyperbola', points: [] }, field: 'spec.kind' },
      { spec: { kind: 'spline', fitPoints: [[0, 0, 0], [1, 0, 0]] }, field: 'spec.closed' },
      { spec: null, field: 'spec' },
    ]
    for (const { spec, field } of cases) {
      await assert.rejects(
        () => kernel.createGeoCurve(spec as GeoCurveSpec),
        invalidParameter(field),
      )
    }

    // worker 仍能服务：status 与新建曲线都成功。
    const status = await kernel.status()
    assert.equal(status.wasmBytes > 60 * 1024 * 1024, true)
    const recovered = await createCurve(CIRCLE_R2)
    close(recovered.length, 4 * Math.PI, 1e-9)
    await disposeCurve(recovered.curveId)
  })

  test('定数/定距等分（P298）：圆按弧长均分、开放弧只回内部分点、余量如实', async () => {
    const circle = await createCurve(CIRCLE_R2)
    const quarters = await kernel.divideGeoCurve(circle.curveId, { segments: 4 })
    assert.equal(quarters.segments, 4)
    assert.equal(quarters.points.length, 4)
    assert.equal(quarters.closed, true)
    close(quarters.length, 4 * Math.PI, 1e-9)
    // 圆上 4 等分：相邻点弦长 = r√2，且参数间隔 0.25。
    for (let index = 0; index < quarters.points.length; index += 1) {
      const point = quarters.points[index]
      if (point === undefined) continue
      const next = quarters.points[(index + 1) % quarters.points.length]
      pointNear(point.point, pointOnCircle(2, (Math.PI * 2 * index) / 4), 1e-9)
      if (next !== undefined) {
        close(distanceOf(point.point, next.point), Math.SQRT2 * 2, 1e-9)
      }
    }
    const firstQuarter = quarters.points[1]
    assert.ok(firstQuarter !== undefined)
    close(firstQuarter.parameter, 0.25, 1e-9)

    const spacing = await kernel.divideGeoCurve(circle.curveId, { distance: 3 })
    assert.equal(spacing.points.length, 4)
    close(spacing.remainder, 4 * Math.PI - 12, 1e-9)
    for (let index = 0; index < spacing.points.length; index += 1) {
      const point = spacing.points[index]
      if (point === undefined) continue
      close(Math.hypot(point.point[0], point.point[1]), 2, 1e-9)
      close(point.parameter, (3 * (index + 1)) / (4 * Math.PI), 1e-9)
    }
    await disposeCurve(circle.curveId)
  })

  test('等分：开放弧不返回端点；非法段数/间距回 solid-invalid-parameter', async () => {
    const arc = await createCurve(HALF_ARC)
    const four = await kernel.divideGeoCurve(arc.curveId, { segments: 4 })
    assert.equal(four.points.length, 3)
    assert.equal(four.closed, false)
    const first = four.points[0]
    const last = four.points[2]
    assert.ok(first !== undefined && last !== undefined)
    close(first.parameter, 0.25, 1e-9)
    close(last.parameter, 0.75, 1e-9)
    close(four.length, 2 * Math.PI, 1e-9)
    for (const entry of four.points) {
      if (entry === undefined) continue
      const projection = await kernel.projectPointToGeoCurve(arc.curveId, entry.point)
      assert.notEqual(projection, null)
      close(projection?.distance ?? 1, 0, 1e-7)
    }
    const shorter = await kernel.divideGeoCurve(arc.curveId, { distance: 1 })
    assert.equal(shorter.points.length, 6)
    close(shorter.remainder, 2 * Math.PI - 6, 1e-9)

    for (const request of [
      { segments: 0 },
      { segments: -2 },
      { segments: 2.5 },
      { distance: 0 },
      { distance: -1 },
      { segments: 4, distance: 1 },
    ]) {
      await assert.rejects(
        () => kernel.divideGeoCurve(arc.curveId, request as unknown as GeoCurveDivideRequest),
        (error: unknown) =>
          isSolidKernelError(error) && error.code === 'solid-invalid-parameter',
      )
    }
    await disposeCurve(arc.curveId)
  })

  test('采样参数非法时报 400，且不影响后续请求', async () => {
    const info = await createCurve(CIRCLE_R2)
    const cases: readonly { readonly options: unknown; readonly field: string }[] = [
      { options: { segments: 0 }, field: 'options.segments' },
      { options: { segments: 2 }, field: 'options.segments' },
      { options: { segments: 3.5 }, field: 'options.segments' },
      { options: { segments: '8' }, field: 'options.segments' },
      { options: { chord: 0 }, field: 'options.chord' },
      { options: { chord: -0.1 }, field: 'options.chord' },
      { options: { chord: Number.NaN }, field: 'options.chord' },
      { options: 42, field: 'options' },
    ]
    for (const { options, field } of cases) {
      await assert.rejects(
        () => kernel.tessellateGeoCurve(info.curveId, options as { segments?: number }),
        invalidParameter(field),
      )
    }
    const fine = await kernel.tessellateGeoCurve(info.curveId, { segments: 128 })
    assert.equal(fine.points.length, 128)
    assert.equal(await disposeCurve(info.curveId), true)
  })
})
