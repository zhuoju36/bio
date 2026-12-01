/**
 * 真机集成测试：曲线编辑内核（M2b）——样条、求交、分割、修剪、偏移。
 *
 * 与 `solid-curve-kernel.integration.test.ts` 同一口径：每个断言都经过真实
 * worker + wasm（`GeomAPI_PointsToBSpline`、`BRepAlgoAPI_Section`、
 * `Geom_TrimmedCurve`、`Geom_OffsetCurve`、`BRepGProp`、`BRepBndLib`），
 * 没有替身。
 *
 * 数字口径（全部实测）：
 * - 圆 r=2 四等分，每段 π/2（圆参数是角度，等参数即等弧长）；
 * - 半圆弧（长度 2π）取 `[0.25,0.75]` → π；
 * - 圆-圆 r=2 圆心相距 3 → 2 个交点 `(1.5, ±√(4-2.25))`，误差 < 1e-6；
 * - 圆 offset 0.5 → 5π（半径 2.5），负距离 → 3π（半径 1.5）；
 * - 样条 3 点 (0,0,0)/(1,1,0)/(2,0,0) → 长度 2.9565（B-Rep 精确积分）。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { isSolidKernelError } from '@building-in-one/bio-solid'
import type {
  GeoCurveInfo,
  GeoCurveSegment,
  GeoCurveSpec,
  SolidBBox,
  SolidKernelError,
  Vec3,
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

/** 登记内核**已经创建**的曲线（offset 直接返回曲线信息，不走 create）。 */
function trackCurve(info: GeoCurveInfo): GeoCurveInfo {
  aliveCurves.add(info.curveId)
  return info
}

async function trackSegment(segment: GeoCurveSegment): Promise<GeoCurveSegment> {
  aliveCurves.add(segment.curveId)
  return segment
}

async function trackSegments(segments: readonly GeoCurveSegment[]): Promise<GeoCurveSegment[]> {
  for (const segment of segments) aliveCurves.add(segment.curveId)
  return [...segments]
}

async function disposeCurve(curveId: string): Promise<boolean> {
  aliveCurves.delete(curveId)
  return kernel.disposeGeoCurve(curveId)
}

/** 绝对容差断言。 */
function close(actual: number, expected: number, tolerance: number, what = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${what}${what === '' ? '' : '：'}${actual} ≠ ${expected}（绝对误差 ${Math.abs(actual - expected)} > ${tolerance}）`,
  )
}

function pointNear(actual: Vec3, expected: Vec3, tolerance = 1e-9, what = ''): void {
  for (const axis of [0, 1, 2] as const) {
    assert.ok(
      Math.abs(actual[axis] - expected[axis]) <= tolerance,
      `${what}点 ${actual.join(',')} ≠ ${expected.join(',')}（轴 ${axis}）`,
    )
  }
}

function boundsNear(actual: SolidBBox, expected: SolidBBox, tolerance: number): void {
  pointNear(actual.min, expected.min, tolerance, 'bounds.min ')
  pointNear(actual.max, expected.max, tolerance, 'bounds.max ')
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

function invalidParameter(field: string): (error: unknown) => boolean {
  return expectError(
    (error) => error.code === 'solid-invalid-parameter' && error.field === field,
  )
}

function curveNotFound(curveId: string): (error: unknown) => boolean {
  return expectError(
    (error) => error.code === 'solid-body-not-found' && error.message.includes(curveId),
  )
}

const CIRCLE_R2: GeoCurveSpec = {
  kind: 'circle',
  center: [0, 0, 0],
  normal: [0, 0, 1],
  radius: 2,
}

/**
 * 单位圆 r=1：整圈 2π，四等分每段 **π/2**（任务书给的分割数字口径）。
 * 圆参数是角度，等参数切分就是等弧长。
 */
const CIRCLE_R1: GeoCurveSpec = {
  kind: 'circle',
  center: [0, 0, 0],
  normal: [0, 0, 1],
  radius: 1,
}

/** 与 CIRCLE_R2 相交于 (1.5, ±1.3228756555322954)：圆心距 3、半径各 2。 */
const CIRCLE_R2_AT_3: GeoCurveSpec = {
  kind: 'circle',
  center: [3, 0, 0],
  normal: [0, 0, 1],
  radius: 2,
}

/** 半圆：圆心 (2,0,0)、r=2，从 (0,0,0) 经 (2,2,0) 到 (4,0,0)，长度 2π。 */
const HALF_ARC: GeoCurveSpec = {
  kind: 'arc',
  start: [0, 0, 0],
  through: [2, 2, 0],
  end: [4, 0, 0],
}

/** 开放样条 3 点：实测长度 2.9565463528645415。 */
const SPLINE_3: GeoCurveSpec = {
  kind: 'spline',
  fitPoints: [
    [0, 0, 0],
    [1, 1, 0],
    [2, 0, 0],
  ],
  closed: false,
}

/** 闭合样条：半径 2 的圆上 8 点（周期化后长度 12.5602，4π = 12.5664）。 */
const RING_POINTS: readonly Vec3[] = Array.from({ length: 8 }, (_, index) => {
  const angle = (2 * Math.PI * index) / 8
  return [2 * Math.cos(angle), 2 * Math.sin(angle), 0] as Vec3
})

const SPLINE_CLOSED: GeoCurveSpec = {
  kind: 'spline',
  fitPoints: RING_POINTS,
  closed: true,
}

/** 圆-圆交点的解析 y 值：√(4 - 2.25)。 */
const CIRCLE_CIRCLE_Y = Math.sqrt(4 - 2.25)

describe('OCCT 曲线编辑内核（真机，M2b）', () => {
  before(async () => {
    const status = await kernel.status()
    assert.equal(status.version, 'opencascade.js@1.1.1')
    assert.ok(status.wasmBytes > 60 * 1024 * 1024)
  })

  after(async () => {
    for (const curveId of aliveCurves) {
      await kernel.disposeGeoCurve(curveId).catch(() => {
        // 收尾失败不改变测试结论；worker 随 close() 一起释放。
      })
    }
    await kernel.close()
  })

  test('样条 open 3 点：长度/包围盒、采样经过首末与拟合点、投影到顶点', async () => {
    const info = await createCurve(SPLINE_3)
    assert.equal(info.kind, 'spline')
    assert.match(info.curveId, /^curve-\d+$/)
    close(info.length, 2.9565463528645415, 1e-9, '样条长度')
    close(info.bounds.min[0], 0, 1e-6, 'bounds.min.x')
    close(info.bounds.max[0], 2, 1e-6, 'bounds.max.x')
    close(info.bounds.min[1], 0, 1e-3, 'bounds.min.y')
    close(info.bounds.max[1], 1, 1e-3, 'bounds.max.y')
    // AddOptimal 会把盒按 OCCT 容差放大 ~1e-7（Precision::Confusion）。
    close(info.bounds.min[2], 0, 1e-6, 'bounds.min.z')
    close(info.bounds.max[2], 0, 1e-6, 'bounds.max.z')
    console.log(
      `[curve-edit] spline3: length=${info.length} bounds=${JSON.stringify(info.bounds)}`,
    )

    const tessellated = await kernel.tessellateGeoCurve(info.curveId)
    assert.equal(tessellated.closed, false)
    assert.equal(tessellated.points.length, 65, '开放样条缺省 64 段 + 首尾共 65 点')
    close(tessellated.length, info.length, 1e-12, '采样回报长度')
    // 首末点必须精确落在拟合点上（逼近算法把端点当约束）。
    pointNear(tessellated.points[0] as Vec3, [0, 0, 0], 1e-9, '首点')
    pointNear(tessellated.points[64] as Vec3, [2, 0, 0], 1e-9, '末点')
    // 曲线经过中间拟合点：均匀参数的单点采样不保证落在 u=0.5，但峰值必须是 (1,1,0)。
    let peak = tessellated.points[0] as Vec3
    for (const point of tessellated.points) if (point[1] > peak[1]) peak = point
    pointNear(peak, [1, 1, 0], 1e-6, '曲线顶点')

    // 投影：(1,2,0) 到曲线顶点 (1,1,0) 恰好 1 m，参数 0.5。
    const projection = await kernel.projectPointToGeoCurve(info.curveId, [1, 2, 0])
    assert.ok(projection)
    if (projection) {
      pointNear(projection.point, [1, 1, 0], 1e-6, '投影点')
      close(projection.distance, 1, 1e-6, '投影距离')
      close(projection.parameter, 0.5, 1e-6, '投影参数')
    }

    assert.equal(await disposeCurve(info.curveId), true)
  })

  test('样条 open 2 点退化成直线：长度 5、采样首尾正确', async () => {
    const info = await createCurve({
      kind: 'spline',
      fitPoints: [
        [0, 0, 0],
        [3, 4, 0],
      ],
      closed: false,
    })
    close(info.length, 5, 1e-9, '2 点样条长度')
    const tessellated = await kernel.tessellateGeoCurve(info.curveId, { segments: 4 })
    assert.equal(tessellated.points.length, 5)
    pointNear(tessellated.points[0] as Vec3, [0, 0, 0], 1e-12, '首点')
    pointNear(tessellated.points[4] as Vec3, [3, 4, 0], 1e-12, '末点')
    await disposeCurve(info.curveId)
  })

  test('样条 closed（8 点圆环）：闭合采样 64 点、长度与 4π 相差 < 1%、包围盒 ±2', async () => {
    const info = await createCurve(SPLINE_CLOSED)
    assert.equal(info.kind, 'spline')
    close(info.length, 4 * Math.PI, 0.01 * 4 * Math.PI, '闭合样条长度')
    close(info.bounds.min[0], -2, 0.01, 'bounds.min.x')
    close(info.bounds.max[0], 2, 0.01, 'bounds.max.x')
    close(info.bounds.min[1], -2, 0.01, 'bounds.min.y')
    close(info.bounds.max[1], 2, 0.01, 'bounds.max.y')
    console.log(`[curve-edit] spline8 closed: length=${info.length} 4π=${4 * Math.PI}`)

    const tessellated = await kernel.tessellateGeoCurve(info.curveId)
    assert.equal(tessellated.closed, true, '闭合样条采样 closed=true')
    assert.equal(tessellated.points.length, 64, '闭合曲线不重复首点')
    pointNear(tessellated.points[0] as Vec3, [2, 0, 0], 1e-6, '首点 = 第一个拟合点')
    let maxRadiusError = 0
    for (const point of tessellated.points) {
      maxRadiusError = Math.max(maxRadiusError, Math.abs(Math.hypot(point[0], point[1]) - 2))
    }
    assert.ok(maxRadiusError <= 0.01, `闭合样条偏离圆 ${maxRadiusError} m`)
    await disposeCurve(info.curveId)
  })

  test('圆-圆精确求交：2 点 (1.5, ±√(4-2.25))，误差 < 1e-6，参数可定位', async () => {
    const a = await createCurve(CIRCLE_R2)
    const b = await createCurve(CIRCLE_R2_AT_3)
    const intersections = await kernel.intersectGeoCurves(a.curveId, b.curveId)
    assert.equal(intersections.length, 2)
    // 按曲线 A 的参数升序：(1.5, +y) 在前（圆 A 从 +X 逆时针）。
    intersections.forEach((intersection, index) => {
      close(intersection.point[0], 1.5, 1e-6, `交点[${index}].x`)
      close(
        intersection.point[1],
        index === 0 ? CIRCLE_CIRCLE_Y : -CIRCLE_CIRCLE_Y,
        1e-6,
        `交点[${index}].y`,
      )
      close(intersection.point[2], 0, 1e-12, `交点[${index}].z`)
      assert.ok(
        intersection.parameterA >= 0 && intersection.parameterA <= 1,
        `parameterA 越界：${intersection.parameterA}`,
      )
      assert.ok(intersection.separation <= 1e-6, `残差 ${intersection.separation} > 1e-6`)
    })
    const first = intersections[0]
    if (first) {
      // 圆 A：atan2(y, x) / 2π；圆 B：atan2(y, x-3) / 2π。
      close(
        first.parameterA,
        Math.atan2(CIRCLE_CIRCLE_Y, 1.5) / (2 * Math.PI),
        1e-9,
        'parameterA',
      )
      close(
        first.parameterB,
        Math.atan2(CIRCLE_CIRCLE_Y, 1.5 - 3) / (2 * Math.PI),
        1e-9,
        'parameterB',
      )
      // 同一交点在 B 上位于左半圆：参数 0.385 > A 的 0.115，说明两条曲线的
      // 参数是**各自**的归一化值，不是同一个数。
      assert.ok(
        first.parameterB > first.parameterA && first.parameterB < 0.5,
        `parameterB=${first.parameterB} 应大于 parameterA=${first.parameterA}`,
      )
    }
    console.log(
      `[curve-edit] intersect: ${JSON.stringify(intersections.map((i) => i.point))} ` +
        `separation=${Math.max(...intersections.map((i) => i.separation))}`,
    )
    await disposeCurve(a.curveId)
    await disposeCurve(b.curveId)
  })

  test('圆 × 半圆弧求交：1 点 (1, √3)，不是最近点近似', async () => {
    const circle = await createCurve(CIRCLE_R2)
    const arc = await createCurve(HALF_ARC)
    const intersections = await kernel.intersectGeoCurves(circle.curveId, arc.curveId)
    assert.equal(intersections.length, 1, '上半弧只与圆交于 (1, √3)')
    pointNear(intersections[0]?.point ?? [0, 0, 0], [1, Math.sqrt(3), 0], 1e-6, '交点')
    assert.ok((intersections[0]?.separation ?? 1) <= 1e-6)
    await disposeCurve(circle.curveId)
    await disposeCurve(arc.curveId)
  })

  test('split 单位圆 4 段：每段 π/2、参数区间、段边界点、源曲线保留', async () => {
    const circle = await createCurve(CIRCLE_R1)
    const segments = await trackSegments(
      await kernel.splitGeoCurve(circle.curveId, [0.25, 0.5, 0.75]),
    )
    assert.equal(segments.length, 4)
    for (const [index, segment] of segments.entries()) {
      close(segment.length, Math.PI / 2, 1e-6, `第 ${index} 段长度`)
      assert.equal(segment.kind, 'circle', '段沿用源曲线族')
      assert.deepEqual([...segment.parameterRange], [index / 4, (index + 1) / 4])
    }
    console.log(
      `[curve-edit] split: lengths=${segments.map((s) => s.length.toFixed(9)).join(',')}`,
    )
    // 第一段是 0°..90°：bounds 正好 1×1，采样首末点 (1,0,0) → (0,1,0)。
    boundsNear(segments[0]?.bounds ?? { min: [0, 0, 0], max: [0, 0, 0] }, {
      min: [0, 0, 0],
      max: [1, 1, 0],
    }, 1e-9)
    const firstQuarter = await kernel.tessellateGeoCurve(segments[0]?.curveId ?? '')
    assert.equal(firstQuarter.closed, false, '段是开放曲线')
    assert.equal(firstQuarter.points.length, 65, '段缺省 64 段 + 首尾')
    pointNear(firstQuarter.points[0] as Vec3, [1, 0, 0], 1e-12, '段首点')
    pointNear(firstQuarter.points[64] as Vec3, [0, 1, 0], 1e-12, '段末点')
    // 源曲线不被分割影响。
    const source = await kernel.tessellateGeoCurve(circle.curveId)
    assert.equal(source.points.length, 64)
    close(source.length, 2 * Math.PI, 1e-9, '源圆长度')
    for (const segment of segments) await disposeCurve(segment.curveId)
    await disposeCurve(circle.curveId)
  })

  test('trim 半圆弧中段：长度 π（参数比例 1/2）、端点在弧上', async () => {
    const arc = await createCurve(HALF_ARC)
    close(arc.length, 2 * Math.PI, 1e-9)
    const middle = await trackSegment(await kernel.trimGeoCurve(arc.curveId, 0.25, 0.75))
    assert.deepEqual([...middle.parameterRange], [0.25, 0.75])
    close(middle.length, Math.PI, 1e-6, '中段长度')
    const tessellated = await kernel.tessellateGeoCurve(middle.curveId)
    assert.equal(tessellated.closed, false)
    pointNear(tessellated.points[0] as Vec3, [2 - Math.SQRT2, Math.SQRT2, 0], 1e-9, '中段首点')
    pointNear(
      tessellated.points[tessellated.points.length - 1] as Vec3,
      [2 + Math.SQRT2, Math.SQRT2, 0],
      1e-9,
      '中段末点',
    )
    // 后半段（0.5..1）也是 π；贴端点允许 start=0/end=1。
    const half = await trackSegment(await kernel.trimGeoCurve(arc.curveId, 0.5, 1))
    close(half.length, Math.PI, 1e-6, '后半段长度')
    const halfTessellated = await kernel.tessellateGeoCurve(half.curveId)
    assert.equal(halfTessellated.points.length, 33, '弧段缺省 32 段 + 首尾')
    pointNear(
      halfTessellated.points[halfTessellated.points.length - 1] as Vec3,
      [4, 0, 0],
      1e-9,
      '后半段末点',
    )
    await disposeCurve(middle.curveId)
    await disposeCurve(half.curveId)
    await disposeCurve(arc.curveId)
  })

  test('offset 圆 ±0.5：5π / 3π、包围盒 ±2.5、源圆不变', async () => {
    const circle = await createCurve(CIRCLE_R2)
    const outward = trackCurve(await kernel.offsetGeoCurve(circle.curveId, 0.5))
    close(outward.length, 5 * Math.PI, 1e-6, '外偏长度')
    boundsNear(outward.bounds, { min: [-2.5, -2.5, 0], max: [2.5, 2.5, 0] }, 1e-6)
    assert.equal(outward.kind, 'circle')
    const inward = trackCurve(await kernel.offsetGeoCurve(circle.curveId, -0.5))
    close(inward.length, 3 * Math.PI, 1e-6, '内偏长度')
    boundsNear(inward.bounds, { min: [-1.5, -1.5, 0], max: [1.5, 1.5, 0] }, 1e-6)
    // 源圆没被改写。
    const source = await kernel.tessellateGeoCurve(circle.curveId)
    close(source.length, 4 * Math.PI, 1e-9)
    console.log(`[curve-edit] offset circle: +0.5 → ${outward.length}, -0.5 → ${inward.length}`)
    await disposeCurve(outward.curveId)
    await disposeCurve(inward.curveId)
    await disposeCurve(circle.curveId)
  })

  test('offset 半圆弧 +0.5：外扩到 r=2.5，长度 2.5π（法向按走向定出）', async () => {
    const arc = await createCurve(HALF_ARC)
    const offset = trackCurve(await kernel.offsetGeoCurve(arc.curveId, 0.5))
    close(offset.length, 2.5 * Math.PI, 1e-6, '弧外偏长度')
    // 圆弧 (0,0)→(2,2)→(4,0) 的走向法向是 -Z，正距离 = 外扩（半径 2→2.5）；
    // 端点处法向水平，所以外偏后 y 从 0 起、x 伸到 -0.5 / 4.5。
    boundsNear(
      offset.bounds,
      { min: [-0.5, 0, 0], max: [4.5, 2.5, 0] },
      1e-6,
    )
    await disposeCurve(offset.curveId)
    await disposeCurve(arc.curveId)
  })

  test('offset 椭圆 3/1.5 +0.5：包围盒 ±3.5/±2 精确、长度偏差 < 0.5%（B-Rep 离散）', async () => {
    const ellipse = await createCurve({
      kind: 'ellipse',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      majorRadius: 3,
      minorRadius: 1.5,
      rotation: 0,
    })
    const offset = trackCurve(await kernel.offsetGeoCurve(ellipse.curveId, 0.5))
    boundsNear(offset.bounds, { min: [-3.5, -2, 0], max: [3.5, 2, 0] }, 1e-6)
    // 解析偏移周长 17.674264983575245；OCCT 对 Geom_OffsetCurve 的 B 样条离散偏低 0.34%。
    close(offset.length, 17.674264983575245, 0.005 * 17.674264983575245, '椭圆偏移长度')
    console.log(
      `[curve-edit] offset ellipse: length=${offset.length} (解析 17.674265) bounds=${JSON.stringify(offset.bounds)}`,
    )
    await disposeCurve(offset.curveId)
    await disposeCurve(ellipse.curveId)
  })

  test('样条偏移明确未实现：solid-operation-failed + 可操作提示', async () => {
    const spline = await createCurve(SPLINE_3)
    await assert.rejects(
      () => kernel.offsetGeoCurve(spline.curveId, 0.5),
      expectError(
        (error) =>
          error.code === 'solid-operation-failed' && error.message.includes('样条偏移未实现'),
      ),
    )
    await disposeCurve(spline.curveId)
  })

  test('重叠曲线求交：报 solid-operation-failed（交集不是有限点集）', async () => {
    const a = await createCurve(CIRCLE_R2)
    const b = await createCurve(CIRCLE_R2)
    await assert.rejects(
      () => kernel.intersectGeoCurves(a.curveId, b.curveId),
      expectError(
        (error) =>
          error.code === 'solid-operation-failed' && error.message.includes('重合'),
      ),
    )
    await disposeCurve(a.curveId)
    await disposeCurve(b.curveId)
  })

  test('非法参数：split / trim / offset / 不存在的 curveId，worker 仍可用', async () => {
    const circle = await createCurve(CIRCLE_R2)

    for (const [parameters, field] of [
      [[], 'parameters'],
      [[0], 'parameters[0]'],
      [[1], 'parameters[0]'],
      [[0.75, 0.25], 'parameters[1]'],
      [[0.5, 0.5], 'parameters[1]'],
      [[0.5, Number.NaN], 'parameters[1]'],
    ] as const) {
      await assert.rejects(
        () => kernel.splitGeoCurve(circle.curveId, [...parameters]),
        invalidParameter(field),
      )
    }
    await assert.rejects(
      () => kernel.trimGeoCurve(circle.curveId, 0.5, 0.5),
      invalidParameter('end'),
    )
    await assert.rejects(
      () => kernel.trimGeoCurve(circle.curveId, -0.1, 0.5),
      invalidParameter('start'),
    )
    await assert.rejects(
      () => kernel.offsetGeoCurve(circle.curveId, 0),
      invalidParameter('distance'),
    )
    await assert.rejects(
      () => kernel.splitGeoCurve('curve-999999', [0.5]),
      curveNotFound('curve-999999'),
    )
    await assert.rejects(
      () => kernel.trimGeoCurve('curve-999999', 0, 0.5),
      curveNotFound('curve-999999'),
    )
    await assert.rejects(
      () => kernel.offsetGeoCurve('curve-999999', 0.5),
      curveNotFound('curve-999999'),
    )
    await assert.rejects(
      () => kernel.intersectGeoCurves(circle.curveId, 'curve-999999'),
      curveNotFound('curve-999999'),
    )

    // 失败的请求不杀 worker：同一条曲线还能继续求交与切段。
    const recovered = await createCurve(CIRCLE_R2_AT_3)
    const intersections = await kernel.intersectGeoCurves(circle.curveId, recovered.curveId)
    assert.equal(intersections.length, 2)
    const segments = await trackSegments(
      await kernel.splitGeoCurve(circle.curveId, [0.25, 0.5, 0.75]),
    )
    assert.equal(segments.length, 4, '失败请求没有留下半成品（仍能正常切 4 段）')
    for (const segment of segments) await disposeCurve(segment.curveId)
    await disposeCurve(recovered.curveId)
    await disposeCurve(circle.curveId)
  })

  test('分段后释放：dispose 段幂等，段不存在时报 curveId', async () => {
    const circle = await createCurve(CIRCLE_R1)
    const segments = await trackSegments(await kernel.splitGeoCurve(circle.curveId, [0.5]))
    assert.equal(segments.length, 2)
    for (const segment of segments) {
      close(segment.length, Math.PI, 1e-6)
      assert.equal(await disposeCurve(segment.curveId), true)
      assert.equal(await kernel.disposeGeoCurve(segment.curveId), false)
      await assert.rejects(
        () => kernel.tessellateGeoCurve(segment.curveId),
        curveNotFound(segment.curveId),
      )
    }
    // 源曲线仍在：split 不 dispose 原曲线。
    const source = await kernel.tessellateGeoCurve(circle.curveId)
    assert.equal(source.points.length, 64)
    await disposeCurve(circle.curveId)
  })
})
