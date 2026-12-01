/**
 * 真机集成测试：NURBS 控制点读写/重建（阶段 B，OCCT 内核）。
 *
 * 全部断言都经过真实 worker + wasm：
 * `Geom_BSplineCurve_1/_2` 构造、`Poles_1/Knots_1/Multiplicities_1/Weights_1`
 * 读取、`BRepBuilderAPI_MakeEdge`、`BRepGProp`、`BRepBndLib`、
 * `BRepAdaptor_Curve`，没有替身。
 *
 * 数字口径：
 * - 6 拟合点 open 样条：OCCT 的 `GeomAPI_PointsToBSpline` 实测给
 *   degree=3、6 个极点、knots=[0,0.5,1]、mults=[4,2,4]；
 * - 1/4 圆有理二次：poles (1,0)/(1,1)/(0,1)、weights 1/√2/1、knots [0,1]、
 *   mults [3,3]，长度 = π/2（GProp 实测 1.570796559，差 2.3e-7，容差 1e-6）；
 * - 周期三次 8 极点（首尾重数 3，sum = poles + degree = 11）：长度 5.662297 m，
 *   比整圆 2π 短——控制点全在单位圆上，曲线在圆内，量级正确。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { isSolidKernelError } from '@building-in-one/bio-solid'
import type {
  GeoCurveControlPoints,
  GeoCurveInfo,
  GeoCurvePoleEdit,
  GeoCurveSpec,
  GeoNurbsCurveSpec,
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

async function createNurbsCurve(spec: GeoNurbsCurveSpec): Promise<GeoCurveInfo> {
  const info = await kernel.createGeoNurbsCurve(spec)
  aliveCurves.add(info.curveId)
  return info
}

async function disposeCurve(curveId: string): Promise<boolean> {
  aliveCurves.delete(curveId)
  return kernel.disposeGeoCurve(curveId)
}

function close(actual: number, expected: number, tolerance: number): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${actual} ≠ ${expected}（绝对误差 ${Math.abs(actual - expected)} > ${tolerance}）`,
  )
}

/** 取数组元素并断言存在（`noUncheckedIndexedAccess` 下避免到处写非空断言）。 */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index]
  assert.ok(item !== undefined, `下标 ${index} 越界（长度 ${items.length}）`)
  return item
}

function pointNear(actual: Vec3, expected: Vec3, tolerance = 1e-9): void {
  for (const axis of [0, 1, 2] as const) {
    assert.ok(
      Math.abs(actual[axis] - expected[axis]) <= tolerance,
      `点 ${actual.join(',')} ≠ ${expected.join(',')}（轴 ${axis}）`,
    )
  }
}

function boundsNear(actual: SolidBBox, expected: SolidBBox, tolerance = 1e-6): void {
  pointNear(actual.min, expected.min, tolerance)
  pointNear(actual.max, expected.max, tolerance)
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
      error.code === 'solid-invalid-parameter' &&
      (field === undefined || error.field === field),
  )
}

function operationFailed(field?: string): (error: unknown) => boolean {
  return expectError(
    (error) =>
      error.code === 'solid-operation-failed' &&
      (field === undefined || error.field === field),
  )
}

function curveNotFound(curveId: string): (error: unknown) => boolean {
  return expectError(
    (error) => error.code === 'solid-body-not-found' && error.message.includes(curveId),
  )
}

async function readControlPoints(curveId: string): Promise<GeoCurveControlPoints> {
  const controlPoints = await kernel.readGeoCurveControlPoints(curveId)
  assert.ok(controlPoints !== null, `${curveId} 应能读出控制点`)
  if (controlPoints === null) throw new Error('unreachable')
  return controlPoints
}

/** 6 拟合点 open 样条（x 方向单调、y 起伏，避免退化成直线）。 */
const FIT6: readonly Vec3[] = [
  [0, 0, 0],
  [1, 1, 0],
  [2, 0.5, 0],
  [3, 1.5, 0],
  [4, 0.5, 0],
  [5, 1, 0],
]

const QUARTER_CIRCLE: GeoNurbsCurveSpec = {
  degree: 2,
  poles: [
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
  ],
  weights: [1, Math.SQRT1_2, 1],
  knots: [0, 1],
  multiplicities: [3, 3],
  periodic: false,
}

/** 单位圆上 8 个点，作为周期三次 NURBS 的控制点。 */
const PERIODIC_POLES: readonly Vec3[] = Array.from({ length: 8 }, (_, index) => {
  const angle = (2 * Math.PI * index) / 8
  return [Math.cos(angle), Math.sin(angle), 0] as const
})

const PERIODIC_NURBS: GeoNurbsCurveSpec = {
  degree: 3,
  poles: PERIODIC_POLES,
  // 周期口径：首尾重数 = degree，sum(mults) = poles + degree = 11。
  knots: [0, 1, 2, 3, 4, 5, 6],
  multiplicities: [3, 1, 1, 1, 1, 1, 3],
  periodic: true,
}

describe('OCCT 真 NURBS 控制点读写/重建（阶段 B）', () => {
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

  test('6 拟合点 spline 的 read：degree/NbPoles/NbKnots/mults/periodic 与实测一致，非有理 weights=null', async () => {
    const info = await createCurve({ kind: 'spline', fitPoints: FIT6, closed: false })
    assert.equal(info.kind, 'spline')
    const controlPoints = await readControlPoints(info.curveId)
    console.log(
      `[nurbs] spline degree=${controlPoints.degree} poles=${controlPoints.poles.length} ` +
        `knots=${JSON.stringify(controlPoints.knots)} mults=${JSON.stringify(controlPoints.multiplicities)} ` +
        `length=${info.length}`,
    )

    // 与本次 spike 实测的 OCCT 拟合结果一致（PointsToBSpline 的 degree 上限 3）。
    assert.equal(controlPoints.degree, 3)
    assert.equal(controlPoints.poles.length, 6)
    assert.equal(controlPoints.knots.length, 3)
    assert.deepEqual([...controlPoints.knots], [0, 0.5, 1])
    assert.deepEqual([...controlPoints.multiplicities], [4, 2, 4])
    assert.equal(controlPoints.periodic, false)
    assert.equal(controlPoints.rational, false)
    assert.equal(controlPoints.weights, null, '非有理曲线的 weights 必须是 null，不是空数组')
    close(info.length, 7.158061628685107, 1e-9)

    // 控制点数组自洽：sum(mults) = poles + degree + 1。
    const totalMultiplicity = controlPoints.multiplicities.reduce(
      (sum, multiplicity) => sum + multiplicity,
      0,
    )
    assert.equal(totalMultiplicity, controlPoints.poles.length + controlPoints.degree + 1)
    // open 样条两端是 clamped：首末极点就是首末拟合点。
    pointNear(at(controlPoints.poles, 0), at(FIT6, 0), 1e-9)
    pointNear(
      at(controlPoints.poles, controlPoints.poles.length - 1),
      at(FIT6, FIT6.length - 1),
      1e-9,
    )
    assert.equal(await disposeCurve(info.curveId), true)
  })

  test('set pole 第 2 个 y+1：同一 curveId 重建，length 增加、bounds 变化、可 tessellate', async () => {
    const info = await createCurve({ kind: 'spline', fitPoints: FIT6, closed: false })
    const beforePoints = await readControlPoints(info.curveId)
    const beforeInfo = { length: info.length, bounds: info.bounds }
    const secondPole = at(beforePoints.poles, 1)

    const edited = await kernel.setGeoCurvePoles(info.curveId, [
      { index: 1, point: [secondPole[0], secondPole[1] + 1, secondPole[2]] },
    ])
    aliveCurves.add(edited.curveId)
    console.log(
      `[nurbs] set pole: length ${beforeInfo.length} -> ${edited.length}, ` +
        `bounds=${JSON.stringify(edited.bounds)}`,
    )
    assert.equal(edited.curveId, info.curveId, 'setPoles 必须重建同一个 curveId')
    assert.equal(edited.kind, 'spline')
    assert.ok(edited.length > beforeInfo.length, '把中间极点抬高 1 m 应让曲线变长')
    close(edited.length, 7.681442084342818, 1e-9)
    assert.notDeepEqual(edited.bounds.max, beforeInfo.bounds.max, '包围盒必须反映新极点')
    close(edited.bounds.max[1], 1.555837766479214, 1e-9)

    const afterPoints = await readControlPoints(info.curveId)
    assert.deepEqual(afterPoints.poles.length, beforePoints.poles.length)
    pointNear(at(afterPoints.poles, 1), [secondPole[0], secondPole[1] + 1, secondPole[2]])
    assert.deepEqual([...afterPoints.multiplicities], [...beforePoints.multiplicities])
    assert.deepEqual([...afterPoints.knots], [...beforePoints.knots])

    const tessellated = await kernel.tessellateGeoCurve(info.curveId)
    assert.equal(tessellated.closed, false)
    assert.equal(tessellated.points.length, 65, 'open spline 缺省 64 段 + 首尾 65 点')
    close(tessellated.length, edited.length, 1e-12)
    pointNear(at(tessellated.points, 0), at(FIT6, 0), 1e-9)
    assert.equal(await disposeCurve(info.curveId), true)
  })

  test('1/4 圆有理 NURBS：degree 2、length ≈ π/2、read weights、set weight 1→0.5 后长度变化', async () => {
    const info = await createNurbsCurve(QUARTER_CIRCLE)
    assert.equal(info.kind, 'nurbs')
    assert.match(info.curveId, /^curve-\d+$/)
    console.log(`[nurbs] quarter circle length=${info.length} (π/2=${Math.PI / 2})`)
    close(info.length, Math.PI / 2, 1e-6)
    // BRepBndLib 的紧盒按 OCCT 容差放大 1e-7 m，所以上界是 1.0000001、下界 -1e-7。
    boundsNear(info.bounds, { min: [0, 0, 0], max: [1, 1, 0] }, 1e-6)

    const controlPoints = await readControlPoints(info.curveId)
    assert.equal(controlPoints.degree, 2)
    assert.equal(controlPoints.rational, true)
    assert.equal(controlPoints.periodic, false)
    assert.deepEqual([...controlPoints.poles], QUARTER_CIRCLE.poles)
    assert.deepEqual([...controlPoints.knots], [0, 1])
    assert.deepEqual([...controlPoints.multiplicities], [3, 3])
    assert.ok(controlPoints.weights !== null, '有理曲线必须读出权重')
    if (controlPoints.weights !== null) {
      assert.deepEqual([...controlPoints.weights], [1, Math.SQRT1_2, 1])
    }

    const tessellated = await kernel.tessellateGeoCurve(info.curveId)
    assert.equal(tessellated.closed, false)
    assert.equal(tessellated.points.length, 65)
    // 每个采样点到圆心距离 = 1：确认真的是 1/4 圆，不是别的二次曲线。
    for (const point of tessellated.points) {
      close(Math.hypot(point[0], point[1]), 1, 1e-9)
    }

    const edited = await kernel.setGeoCurveWeights(info.curveId, [{ index: 1, weight: 0.5 }])
    assert.equal(edited.curveId, info.curveId)
    console.log(`[nurbs] set weight 1->0.5: length ${info.length} -> ${edited.length}`)
    assert.ok(edited.length < info.length, '中间权值从 0.707 降到 0.5 应让曲线更贴近控制多边形')
    close(edited.length, 1.5259717630258898, 1e-9)
    const afterWeights = await readControlPoints(info.curveId)
    assert.ok(afterWeights.weights !== null)
    if (afterWeights.weights !== null) {
      assert.deepEqual([...afterWeights.weights], [1, 0.5, 1])
    }
    assert.equal(await disposeCurve(info.curveId), true)
  })

  test('周期 8 极点 NURBS：periodic=true、length 合理、read 周期数据、set pole 后仍周期', async () => {
    const info = await createNurbsCurve(PERIODIC_NURBS)
    assert.equal(info.kind, 'nurbs')
    console.log(`[nurbs] periodic length=${info.length} bounds=${JSON.stringify(info.bounds)}`)
    // 控制点全在单位圆上：曲线在圆内，长度介于控制多边形（6.123 m）与整圆（6.283 m）之间。
    assert.ok(info.length > 5.5 && info.length < 2 * Math.PI, `周期曲线长度不合理：${info.length}`)
    close(info.length, 5.662296593463224, 1e-9)

    const controlPoints = await readControlPoints(info.curveId)
    assert.equal(controlPoints.periodic, true)
    assert.equal(controlPoints.rational, false)
    assert.equal(controlPoints.degree, 3)
    assert.equal(controlPoints.poles.length, 8)
    assert.equal(controlPoints.knots.length, 7)
    assert.deepEqual([...controlPoints.knots], [0, 1, 2, 3, 4, 5, 6])
    assert.deepEqual([...controlPoints.multiplicities], [3, 1, 1, 1, 1, 1, 3])
    assert.equal(controlPoints.weights, null)
    pointNear(at(controlPoints.poles, 0), [1, 0, 0], 1e-12)

    const tessellated = await kernel.tessellateGeoCurve(info.curveId)
    assert.equal(tessellated.closed, true)
    assert.equal(tessellated.points.length, 64, '闭合 NURBS 缺省 64 点、首尾不重复')

    const edited = await kernel.setGeoCurvePoles(info.curveId, [
      { index: 0, point: [1.2, 0, 0] },
    ])
    assert.equal(edited.curveId, info.curveId)
    assert.ok(edited.length > info.length, '把第一个极点外移应让周期曲线变长')
    close(edited.bounds.max[0], 1.2000001, 1e-9)
    const afterEdit = await readControlPoints(info.curveId)
    assert.equal(afterEdit.periodic, true, '重建必须保留周期标志')
    pointNear(at(afterEdit.poles, 0), [1.2, 0, 0], 1e-12)
    assert.equal(await disposeCurve(info.curveId), true)
  })

  test('read 对圆/弧/椭圆返回 null；不猜隐式 NURBS 转换', async () => {
    const curves: GeoCurveInfo[] = [
      await createCurve({ kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 2 }),
      await createCurve({ kind: 'arc', start: [0, 0, 0], through: [1, 1, 0], end: [2, 0, 0] }),
      await createCurve({
        kind: 'ellipse',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        majorRadius: 3,
        minorRadius: 1.5,
        rotation: 0,
      }),
    ]
    for (const curve of curves) {
      assert.equal(await kernel.readGeoCurveControlPoints(curve.curveId), null)
    }
    // 解析曲线也不支持控制点编辑：明确报 422，而不是悄悄改成样条。
    await assert.rejects(
      () =>
        kernel.setGeoCurvePoles(at(curves, 0).curveId, [{ index: 0, point: [1, 0, 0] }]),
      operationFailed('curveId'),
    )
    for (const curve of curves) await disposeCurve(curve.curveId)

    // split/trim 的段 kind 仍是源曲线族，但内核对象是 Geom_TrimmedCurve：
    // 段不拥有自己的 poles/knots，读控制点返回 null、改极点报 422。
    const spline = await createCurve({ kind: 'spline', fitPoints: FIT6, closed: false })
    const segments = await kernel.splitGeoCurve(spline.curveId, [0.5])
    assert.equal(segments.length, 2)
    for (const segment of segments) aliveCurves.add(segment.curveId)
    const segment = at(segments, 0)
    assert.equal(segment.kind, 'spline')
    assert.equal(await kernel.readGeoCurveControlPoints(segment.curveId), null)
    await assert.rejects(
      () => kernel.setGeoCurvePoles(segment.curveId, [{ index: 0, point: [0, 1, 0] }]),
      operationFailed('curveId'),
    )
    for (const piece of segments) await disposeCurve(piece.curveId)
    assert.equal(await disposeCurve(spline.curveId), true)
  })

  test('畸形 NURBS spec 一律 solid-invalid-parameter（field 精确），且 worker 不崩溃', async () => {
    const valid: GeoNurbsCurveSpec = {
      degree: 2,
      poles: [
        [0, 0, 0],
        [1, 2, 0],
        [2, 0, 0],
      ],
      knots: [0, 1],
      multiplicities: [3, 3],
      periodic: false,
    }
    const cases: readonly { readonly label: string; readonly spec: unknown; readonly field: string }[] = [
      {
        label: 'degree 0',
        spec: { ...valid, degree: 0 },
        field: 'spec.degree',
      },
      {
        label: 'degree 非整数',
        spec: { ...valid, degree: 1.5 },
        field: 'spec.degree',
      },
      {
        label: 'degree 超上限',
        spec: { ...valid, degree: 26 },
        field: 'spec.degree',
      },
      {
        label: 'poles 不足 degree+1',
        spec: { ...valid, poles: [[0, 0, 0], [1, 1, 0]] },
        field: 'spec.poles',
      },
      {
        label: 'pole 不是三元组',
        spec: { ...valid, poles: [[0, 0, 0], [1, 1], [2, 0, 0]] },
        field: 'spec.poles[1]',
      },
      {
        label: 'periodic 非布尔',
        spec: { ...valid, periodic: 'yes' },
        field: 'spec.periodic',
      },
      {
        label: 'knots 非升序',
        spec: { ...valid, knots: [1, 0.5], multiplicities: [3, 3] },
        field: 'spec.knots[1]',
      },
      {
        label: 'knots 含 NaN',
        spec: { ...valid, knots: [0, Number.NaN], multiplicities: [3, 3] },
        field: 'spec.knots[1]',
      },
      {
        label: 'mults 与 knots 不等长',
        spec: { ...valid, knots: [0, 0.5, 1], multiplicities: [3, 3] },
        field: 'spec.multiplicities',
      },
      {
        label: '非周期 mults 和不对',
        spec: { ...valid, multiplicities: [2, 3] },
        field: 'spec.multiplicities',
      },
      {
        // sum 恰好 = 6 但内部重数 4 > degree(2)：OCCT 的 NbPoles 口径也不收。
        label: '非周期内部重数超 degree',
        spec: {
          ...valid,
          knots: [0, 0.5, 1],
          multiplicities: [1, 4, 1],
        },
        field: 'spec.multiplicities[1]',
      },
      {
        label: '周期首尾重数不等',
        spec: { ...PERIODIC_NURBS, multiplicities: [2, 1, 1, 1, 1, 1, 3] },
        field: 'spec.multiplicities[6]',
      },
      {
        // 首尾相等（2/2）但 sum - 首重数 = 7 ≠ 8：专门测周期口径的和校验。
        label: '周期 sum-poles 不匹配',
        spec: { ...PERIODIC_NURBS, multiplicities: [2, 1, 1, 1, 1, 1, 2] },
        field: 'spec.multiplicities',
      },
      {
        label: 'weights 长度不对',
        spec: { ...QUARTER_CIRCLE, weights: [1, 1] },
        field: 'spec.weights',
      },
      {
        label: 'weight 为 0',
        spec: { ...QUARTER_CIRCLE, weights: [1, 0, 1] },
        field: 'spec.weights[1]',
      },
      {
        label: 'weight 为 NaN',
        spec: { ...QUARTER_CIRCLE, weights: [1, Number.NaN, 1] },
        field: 'spec.weights[1]',
      },
      {
        label: 'weight 为负',
        spec: { ...QUARTER_CIRCLE, weights: [1, -0.5, 1] },
        field: 'spec.weights[1]',
      },
      { label: 'spec 为 null', spec: null, field: 'spec' },
    ]
    for (const { label, spec, field } of cases) {
      await assert.rejects(
        () => kernel.createGeoNurbsCurve(spec as GeoNurbsCurveSpec),
        invalidParameter(field),
        label,
      )
    }
    // worker 仍能服务：status 与新建 NURBS 都成功。
    const status = await kernel.status()
    assert.ok(status.wasmBytes > 60 * 1024 * 1024)
    const recovered = await createNurbsCurve(valid)
    close(recovered.length, 2.9565463528645415, 1e-9)
    await disposeCurve(recovered.curveId)
  })

  test('编辑校验：空 edits、越界 index、非有理改权重、不存在 curveId', async () => {
    const spline = await createCurve({ kind: 'spline', fitPoints: FIT6, closed: false })
    const nurbs = await createNurbsCurve(QUARTER_CIRCLE)
    const controlPoints = await readControlPoints(spline.curveId)

    await assert.rejects(
      () => kernel.setGeoCurvePoles(spline.curveId, []),
      invalidParameter('edits'),
    )
    await assert.rejects(
      () => kernel.setGeoCurvePoles(spline.curveId, [{ index: -1, point: [0, 0, 0] }]),
      invalidParameter('edits[0].index'),
    )
    // 故意构造畸形输入（[x,y] 少一个分量）：跨 worker 边界是 unknown，这里用
    // unknown 中转一次，避免为了让类型通过而写成合法的三元组。
    const badPointEdits: unknown = [{ index: 0, point: [0, 0] }]
    await assert.rejects(
      () =>
        kernel.setGeoCurvePoles(
          spline.curveId,
          badPointEdits as readonly GeoCurvePoleEdit[],
        ),
      invalidParameter('edits[0].point'),
    )
    await assert.rejects(
      () =>
        kernel.setGeoCurvePoles(spline.curveId, [
          { index: controlPoints.poles.length, point: [0, 0, 0] },
        ]),
      invalidParameter('edits[0].index'),
    )
    await assert.rejects(
      () => kernel.setGeoCurveWeights(nurbs.curveId, []),
      invalidParameter('edits'),
    )
    await assert.rejects(
      () => kernel.setGeoCurveWeights(nurbs.curveId, [{ index: 0, weight: 0 }]),
      invalidParameter('edits[0].weight'),
    )
    await assert.rejects(
      () => kernel.setGeoCurveWeights(nurbs.curveId, [{ index: 3, weight: 0.5 }]),
      invalidParameter('edits[0].index'),
    )
    // 6 点样条是非有理的：没有可改的权重。
    await assert.rejects(
      () => kernel.setGeoCurveWeights(spline.curveId, [{ index: 0, weight: 0.5 }]),
      invalidParameter('curveId'),
    )
    // 未知 curveId 是 404，不是参数错误。
    await assert.rejects(
      () => kernel.readGeoCurveControlPoints('curve-999999'),
      curveNotFound('curve-999999'),
    )
    await assert.rejects(
      () => kernel.setGeoCurvePoles('curve-999999', [{ index: 0, point: [0, 0, 0] }]),
      curveNotFound('curve-999999'),
    )
    // 失败后旧曲线仍可用：读到的控制点与失败前一致。
    const afterFailures = await readControlPoints(spline.curveId)
    assert.deepEqual([...afterFailures.poles], [...controlPoints.poles])
    assert.equal(await disposeCurve(spline.curveId), true)
    assert.equal(await disposeCurve(nurbs.curveId), true)
  })

  /*
   * ───────────── 节点编辑（P218）：insert / remove ─────────────
   *
   * 数字口径（本机 opencascade.js@1.1.1 实测）：
   * - `InsertKnot` 是 4 参 `(u, m, tol, add)`，`RemoveKnot` 是 3 参
   *   `(index, m, tol)`，且 `RemoveKnot` 的 `m` 是"删除后的重数"（m=0 才整节点移除）。
   * - 6 点样条的 OCCT 拟合节点是 [0,0.5,1]：u=0.5 是**已有**节点，插入只把
   *   重数 2→3（NbKnots 不变、NbPoles+1）；要验证 NbKnots+1 用新节点 u=0.3。
   * - 插入/删除不改变几何（采样点差 <1e-15），所以返回的 length 沿用编辑前
   *   的精确积分值；GProp 对 sqrt(多项式) 的数值积分按分段做，若重算会因
   *   分段变化产生 3e-4 的假跳变（实测）。
   */

  test('open 样条插入已有节点 0.5（重数 2→3）：NbPoles+1、geometry/length 不变；删除后完全恢复', async () => {
    const info = await createCurve({ kind: 'spline', fitPoints: FIT6, closed: false })
    const before = await readControlPoints(info.curveId)
    assert.deepEqual([...before.knots], [0, 0.5, 1])
    assert.deepEqual([...before.multiplicities], [4, 2, 4])
    close(info.length, 7.158061628685107, 1e-9)

    const inserted = await kernel.insertGeoCurveKnot(info.curveId, 0.5, 1)
    console.log(
      `[knot] insert 0.5: poles=${inserted.poles.length} knots=${JSON.stringify(inserted.knots)} ` +
        `mults=${JSON.stringify(inserted.multiplicities)} length=${inserted.info.length}`,
    )
    assert.equal(inserted.info.curveId, info.curveId, '节点编辑必须重建同一个 curveId')
    assert.equal(inserted.info.kind, 'spline')
    assert.equal(inserted.poles.length, before.poles.length + 1)
    // 0.5 已是 distinct 节点：它只增重数，distinct 节点数不变。
    assert.equal(inserted.knots.length, before.knots.length)
    assert.deepEqual([...inserted.knots], [0, 0.5, 1])
    assert.deepEqual([...inserted.multiplicities], [4, 3, 4])
    assert.equal(inserted.periodic, false)
    assert.equal(inserted.rational, false)
    assert.equal(inserted.weights, null)
    // 原有极点保持，新增极点落在第 4 个位置（实测值）。
    pointNear(at(inserted.poles, 0), at(before.poles, 0), 1e-12)
    pointNear(at(inserted.poles, 2), at(before.poles, 2), 1e-12)
    pointNear(at(inserted.poles, 3), [2.5396824529542217, 1.0247234108427778, 0], 1e-12)
    pointNear(
      at(inserted.poles, inserted.poles.length - 1),
      at(before.poles, before.poles.length - 1),
      1e-12,
    )
    // 插入不改变几何：length 变化远小于 1e-6（实测 0），包围盒不变。
    close(inserted.info.length, info.length, 1e-6)
    boundsNear(inserted.info.bounds, info.bounds, 1e-6)

    // 删除同一个已有节点（times 用默认 1）：重数 3→2，结构/poles 精确恢复。
    const removed = await kernel.removeGeoCurveKnot(info.curveId, 2)
    console.log(
      `[knot] remove idx2: poles=${removed.poles.length} knots=${JSON.stringify(removed.knots)} ` +
        `mults=${JSON.stringify(removed.multiplicities)} length=${removed.info.length}`,
    )
    assert.equal(removed.info.curveId, info.curveId)
    assert.equal(removed.poles.length, before.poles.length)
    assert.deepEqual([...removed.knots], [...before.knots])
    assert.deepEqual([...removed.multiplicities], [...before.multiplicities])
    for (let index = 0; index < removed.poles.length; index += 1) {
      pointNear(at(removed.poles, index), at(before.poles, index), 1e-9)
    }
    close(removed.info.length, info.length, 1e-9)
    assert.equal(await disposeCurve(info.curveId), true)
  })

  test('open 样条插入新节点 0.3：NbPoles+1、NbKnots+1、length 不变；删除后恢复', async () => {
    const info = await createCurve({ kind: 'spline', fitPoints: FIT6, closed: false })
    const before = await readControlPoints(info.curveId)

    const inserted = await kernel.insertGeoCurveKnot(info.curveId, 0.3)
    console.log(
      `[knot] insert new 0.3: poles=${inserted.poles.length} ` +
        `knots=${JSON.stringify(inserted.knots)} mults=${JSON.stringify(inserted.multiplicities)}`,
    )
    assert.equal(inserted.poles.length, before.poles.length + 1)
    assert.equal(inserted.knots.length, before.knots.length + 1)
    assert.deepEqual([...inserted.knots], [0, 0.3, 0.5, 1])
    assert.deepEqual([...inserted.multiplicities], [4, 1, 2, 4])
    // 新节点 u=0.3 落在第一段：前 3 个极点被重新计算（实测值），末极点不变。
    pointNear(at(inserted.poles, 0), at(before.poles, 0), 1e-12)
    pointNear(at(inserted.poles, 1), [0.2858683543499655, 1.6689686999176554, 0], 1e-12)
    pointNear(at(inserted.poles, 2), [1.290496344238245, 0.6623499774550554, 0], 1e-12)
    pointNear(at(inserted.poles, 3), [2.2570877659980453, 0.3146368315123015, 0], 1e-12)
    pointNear(
      at(inserted.poles, inserted.poles.length - 1),
      at(before.poles, before.poles.length - 1),
      1e-12,
    )
    close(inserted.info.length, info.length, 1e-6)

    // 新节点是第 2 个 distinct 节点：times=1 让它重数 1→0，整个节点移除。
    const removed = await kernel.removeGeoCurveKnot(info.curveId, 2, 1)
    assert.equal(removed.poles.length, before.poles.length)
    assert.deepEqual([...removed.knots], [...before.knots])
    assert.deepEqual([...removed.multiplicities], [...before.multiplicities])
    for (let index = 0; index < removed.poles.length; index += 1) {
      pointNear(at(removed.poles, index), at(before.poles, index), 1e-9)
    }
    close(removed.info.length, info.length, 1e-9)
    assert.equal(await disposeCurve(info.curveId), true)
  })

  test('有理 1/4 圆插入 0.5：weights/poles 正确、点仍在圆上、length 不变；删除后恢复', async () => {
    const info = await createNurbsCurve(QUARTER_CIRCLE)
    close(info.length, Math.PI / 2, 1e-6)
    const before = await readControlPoints(info.curveId)

    const inserted = await kernel.insertGeoCurveKnot(info.curveId, 0.5, 1)
    console.log(
      `[knot] quarter insert 0.5: poles=${JSON.stringify(inserted.poles)} ` +
        `weights=${JSON.stringify(inserted.weights)} length=${inserted.info.length}`,
    )
    assert.equal(inserted.poles.length, 4)
    assert.equal(inserted.knots.length, 3)
    assert.deepEqual([...inserted.knots], [0, 0.5, 1])
    assert.deepEqual([...inserted.multiplicities], [3, 1, 3])
    assert.equal(inserted.rational, true)
    assert.equal(inserted.periodic, false)
    pointNear(at(inserted.poles, 0), [1, 0, 0], 1e-12)
    // 有理曲线插入节点会按权重重算新极点：中间两点是 (1, √2−1) 与 (√2−1, 1)。
    pointNear(at(inserted.poles, 1), [1, 0.4142135623730951, 0], 1e-12)
    pointNear(at(inserted.poles, 2), [0.4142135623730951, 1, 0], 1e-12)
    pointNear(at(inserted.poles, 3), [0, 1, 0], 1e-12)
    assert.ok(inserted.weights !== null)
    if (inserted.weights !== null) {
      // 实测 [1, 0.8535533905932737, 0.8535533905932737, 1]（= (1+√2/2)/2）；
      // 用容差比较，避免最后一位的舍入差。
      assert.equal(inserted.weights.length, 4)
      close(at(inserted.weights, 0), 1, 1e-12)
      close(at(inserted.weights, 1), 0.8535533905932737, 1e-12)
      close(at(inserted.weights, 2), 0.8535533905932737, 1e-12)
      close(at(inserted.weights, 3), 1, 1e-12)
    }
    // 插节点不改变几何：仍是同一条 1/4 圆，长度变化 <1e-6（实测 0）。
    close(inserted.info.length, info.length, 1e-6)
    boundsNear(inserted.info.bounds, info.bounds, 1e-6)
    const tessellated = await kernel.tessellateGeoCurve(info.curveId)
    for (const point of tessellated.points) {
      close(Math.hypot(point[0], point[1]), 1, 1e-9)
    }

    const removed = await kernel.removeGeoCurveKnot(info.curveId, 2, 1)
    assert.equal(removed.poles.length, before.poles.length)
    assert.deepEqual([...removed.knots], [...before.knots])
    assert.deepEqual([...removed.multiplicities], [...before.multiplicities])
    for (let index = 0; index < removed.poles.length; index += 1) {
      pointNear(at(removed.poles, index), at(before.poles, index), 1e-9)
    }
    // 权重允许最后一位的舍入差（实测恢复到 0.7071067811865475，契约值差 1 ulp）。
    assert.ok(before.weights !== null && removed.weights !== null)
    if (before.weights !== null && removed.weights !== null) {
      assert.equal(removed.weights.length, before.weights.length)
      for (let index = 0; index < before.weights.length; index += 1) {
        close(at(removed.weights, index), at(before.weights, index), 1e-12)
      }
    }
    close(removed.info.length, Math.PI / 2, 1e-6)
    assert.equal(await disposeCurve(info.curveId), true)
  })

  test('周期 8 极点 NURBS：插入/删除后 IsPeriodic 仍 true、length 不变、结构恢复', async () => {
    const info = await createNurbsCurve(PERIODIC_NURBS)
    close(info.length, 5.662296593463224, 1e-9)
    const before = await readControlPoints(info.curveId)

    const inserted = await kernel.insertGeoCurveKnot(info.curveId, 0.5, 1)
    console.log(
      `[knot] periodic insert 0.5: poles=${inserted.poles.length} periodic=${inserted.periodic} ` +
        `knots=${JSON.stringify(inserted.knots)} mults=${JSON.stringify(inserted.multiplicities)}`,
    )
    assert.equal(inserted.periodic, true, '节点插入必须保留周期标志')
    assert.equal(inserted.poles.length, before.poles.length + 1)
    assert.equal(inserted.knots.length, before.knots.length + 1)
    assert.deepEqual([...inserted.knots], [0, 0.5, 1, 2, 3, 4, 5, 6])
    assert.deepEqual([...inserted.multiplicities], [3, 1, 1, 1, 1, 1, 1, 3])
    pointNear(at(inserted.poles, 1), [0.8535533905932737, 0.35355339059327373, 0], 1e-12)
    close(inserted.info.length, info.length, 1e-6)

    const removed = await kernel.removeGeoCurveKnot(info.curveId, 2, 1)
    console.log(
      `[knot] periodic remove idx2: poles=${removed.poles.length} periodic=${removed.periodic} ` +
        `length=${removed.info.length}`,
    )
    assert.equal(removed.periodic, true, '节点删除必须保留周期标志')
    assert.equal(removed.poles.length, before.poles.length)
    assert.deepEqual([...removed.knots], [...before.knots])
    assert.deepEqual([...removed.multiplicities], [...before.multiplicities])
    for (let index = 0; index < removed.poles.length; index += 1) {
      pointNear(at(removed.poles, index), at(before.poles, index), 1e-9)
    }
    close(removed.info.length, info.length, 1e-9)
    assert.equal(await disposeCurve(info.curveId), true)
  })

  test('节点编辑错误矩阵：端点/越界/次数/首尾/类型不支持 → field 精确，且失败不改曲线', async () => {
    const spline = await createCurve({ kind: 'spline', fitPoints: FIT6, closed: false })
    const before = await readControlPoints(spline.curveId)
    const originalPoles = [...before.poles]

    // insert：u 端点 / 越界 / 非有限数。
    await assert.rejects(
      () => kernel.insertGeoCurveKnot(spline.curveId, 0),
      invalidParameter('u'),
    )
    await assert.rejects(
      () => kernel.insertGeoCurveKnot(spline.curveId, 1),
      invalidParameter('u'),
    )
    await assert.rejects(
      () => kernel.insertGeoCurveKnot(spline.curveId, -0.5),
      invalidParameter('u'),
    )
    await assert.rejects(
      () => kernel.insertGeoCurveKnot(spline.curveId, 1.5),
      invalidParameter('u'),
    )
    await assert.rejects(
      () => kernel.insertGeoCurveKnot(spline.curveId, Number.NaN),
      invalidParameter('u'),
    )
    // insert：times 非法（0 / 非整数 / degree+1）。
    await assert.rejects(
      () => kernel.insertGeoCurveKnot(spline.curveId, 0.3, 0),
      invalidParameter('times'),
    )
    await assert.rejects(
      () => kernel.insertGeoCurveKnot(spline.curveId, 0.3, 1.5),
      invalidParameter('times'),
    )
    await assert.rejects(
      () => kernel.insertGeoCurveKnot(spline.curveId, 0.3, before.degree + 1),
      invalidParameter('times'),
    )
    // insert：已有节点重数会超过 degree（0.5 重数 2，degree 3，插 2 次变 4）。
    await assert.rejects(
      () => kernel.insertGeoCurveKnot(spline.curveId, 0.5, 2),
      invalidParameter('times'),
    )
    // remove：index 0 / 越界 / 首尾节点。
    await assert.rejects(
      () => kernel.removeGeoCurveKnot(spline.curveId, 0),
      invalidParameter('index'),
    )
    await assert.rejects(
      () => kernel.removeGeoCurveKnot(spline.curveId, before.knots.length + 1),
      invalidParameter('index'),
    )
    await assert.rejects(
      () => kernel.removeGeoCurveKnot(spline.curveId, 1),
      invalidParameter('index'),
    )
    await assert.rejects(
      () => kernel.removeGeoCurveKnot(spline.curveId, before.knots.length),
      invalidParameter('index'),
    )
    // remove：times 非法（0 / degree+1 / 超过该节点重数）。
    await assert.rejects(
      () => kernel.removeGeoCurveKnot(spline.curveId, 2, 0),
      invalidParameter('times'),
    )
    await assert.rejects(
      () => kernel.removeGeoCurveKnot(spline.curveId, 2, before.degree + 1),
      invalidParameter('times'),
    )
    await assert.rejects(
      () => kernel.removeGeoCurveKnot(spline.curveId, 2, 3),
      invalidParameter('times'),
    )
    // 原始样条的中间节点对形状有贡献，OCCT 拒绝保形删除 → 422，不是悄悄改形。
    await assert.rejects(
      () => kernel.removeGeoCurveKnot(spline.curveId, 2, 1),
      operationFailed('index'),
    )
    // 失败后曲线必须原样可用（长度/控制点都没变）。
    const afterFailures = await readControlPoints(spline.curveId)
    assert.deepEqual([...afterFailures.poles], originalPoles)
    assert.deepEqual([...afterFailures.knots], [...before.knots])
    assert.deepEqual([...afterFailures.multiplicities], [...before.multiplicities])
    const reloaded = await kernel.readGeoCurveControlPoints(spline.curveId)
    assert.ok(reloaded !== null)
    if (reloaded !== null) assert.equal(reloaded.degree, before.degree)

    // 非 BSpline 曲线（圆/弧/椭圆/trimmed 段）报参数错误，field 指向 curveId。
    const unsupported = [
      await createCurve({ kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 2 }),
      await createCurve({ kind: 'arc', start: [0, 0, 0], through: [1, 1, 0], end: [2, 0, 0] }),
      await createCurve({
        kind: 'ellipse',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        majorRadius: 3,
        minorRadius: 1.5,
        rotation: 0,
      }),
    ]
    for (const curve of unsupported) {
      await assert.rejects(
        () => kernel.insertGeoCurveKnot(curve.curveId, 0.5),
        invalidParameter('curveId'),
      )
      await assert.rejects(
        () => kernel.removeGeoCurveKnot(curve.curveId, 2),
        invalidParameter('curveId'),
      )
    }
    const segments = await kernel.splitGeoCurve(spline.curveId, [0.5])
    assert.equal(segments.length, 2)
    for (const segment of segments) aliveCurves.add(segment.curveId)
    for (const segment of segments) {
      await assert.rejects(
        () => kernel.insertGeoCurveKnot(segment.curveId, 0.5),
        invalidParameter('curveId'),
      )
      await assert.rejects(
        () => kernel.removeGeoCurveKnot(segment.curveId, 2),
        invalidParameter('curveId'),
      )
      await disposeCurve(segment.curveId)
    }
    // 未知 curveId 仍是 404。
    await assert.rejects(
      () => kernel.insertGeoCurveKnot('curve-999999', 0.5),
      curveNotFound('curve-999999'),
    )
    await assert.rejects(
      () => kernel.removeGeoCurveKnot('curve-999999', 2),
      curveNotFound('curve-999999'),
    )
    for (const curve of unsupported) await disposeCurve(curve.curveId)
    assert.equal(await disposeCurve(spline.curveId), true)
  })
})
