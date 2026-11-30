/**
 * `parseGeoCurveSpec` 的纯函数测试（不加载 wasm）。
 *
 * 这里覆盖 worker 边界上的结构/几何非法输入：错误必须是
 * `solid-invalid-parameter`、带可定位的 `field`，且**绝不抛异常**。
 * 真实 OCCT 接线在 `examples/bio-demo-web/src/solid-curve-kernel.integration.test.ts`。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  parseGeoCurveDivideRequest,
  parseGeoCurveKnotInsert,
  parseGeoCurveKnotRemoval,
  parseGeoCurveOffsetDistance,
  parseGeoCurvePoleEdits,
  parseGeoCurveSpec,
  parseGeoCurveSplitParameters,
  parseGeoCurveTrimRange,
  parseGeoCurveWeightEdits,
  parseGeoNurbsCurveSpec,
} from './geo-curve.ts'
import type { GeoCurveParametersParseResult } from './geo-curve.ts'
import { isSolidKernelError } from './errors.ts'
import type { SolidKernelError } from './types.ts'

function expectOk(value: unknown): Extract<ReturnType<typeof parseGeoCurveSpec>, { ok: true }> {
  const parsed = parseGeoCurveSpec(value)
  if (!parsed.ok) {
    assert.fail(`应通过：${JSON.stringify(value)} — ${JSON.stringify(parsed.error)}`)
  }
  return parsed
}

function expectError(value: unknown, field: string): SolidKernelError {
  const parsed = parseGeoCurveSpec(value)
  if (parsed.ok) assert.fail(`应拒绝：${JSON.stringify(value)}`)
  assert.equal(isSolidKernelError(parsed.error), true)
  assert.equal(parsed.error.code, 'solid-invalid-parameter')
  assert.equal(parsed.error.field, field, `字段不符：${JSON.stringify(parsed.error)}`)
  return parsed.error
}

describe('parseGeoCurveSpec', () => {
  test('合法 circle：法向归一化、半径保留', () => {
    const parsed = expectOk({
      kind: 'circle',
      center: [1, 2, 3],
      normal: [0, 0, 5],
      radius: 2,
    })
    assert.deepEqual(parsed.spec, {
      kind: 'circle',
      center: [1, 2, 3],
      normal: [0, 0, 1],
      radius: 2,
    })
    // 多余字段被白名单过滤。
    const extra = expectOk({
      kind: 'circle',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 1,
      extra: true,
    })
    assert.equal('extra' in extra.spec, false)
  })

  test('合法 arc 与 ellipse：三点原样保留；rotation 保留、法向归一化', () => {
    const arc = expectOk({
      kind: 'arc',
      start: [0, 0, 0],
      through: [1, 1, 0],
      end: [2, 0, 0],
    })
    assert.deepEqual(arc.spec, {
      kind: 'arc',
      start: [0, 0, 0],
      through: [1, 1, 0],
      end: [2, 0, 0],
    })
    const ellipse = expectOk({
      kind: 'ellipse',
      center: [0, 0, 0],
      normal: [0, 0, -2],
      majorRadius: 3,
      minorRadius: 1.5,
      rotation: Math.PI / 3,
    })
    assert.deepEqual(ellipse.spec, {
      kind: 'ellipse',
      center: [0, 0, 0],
      normal: [0, 0, -1],
      majorRadius: 3,
      minorRadius: 1.5,
      rotation: Math.PI / 3,
    })
    // 长短半轴相等（圆）合法。
    expectOk({
      kind: 'ellipse',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      majorRadius: 2,
      minorRadius: 2,
      rotation: 0,
    })
  })

  test('结构非法：非对象 / 未知 kind / 缺字段', () => {
    expectError(null, 'spec')
    expectError([], 'spec')
    expectError({}, 'spec.kind')
    expectError({ kind: 'hyperbola', fitPoints: [] }, 'spec.kind')
    expectError({ kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1] }, 'spec.radius')
    expectError({ kind: 'arc', start: [0, 0, 0] }, 'spec.through')
  })

  test('circle 非法：坐标 / 零法向 / 非正半径', () => {
    expectError(
      { kind: 'circle', center: [0, 0], normal: [0, 0, 1], radius: 1 },
      'spec.center',
    )
    expectError(
      { kind: 'circle', center: [0, Number.NaN, 0], normal: [0, 0, 1], radius: 1 },
      'spec.center[1]',
    )
    expectError(
      { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 0], radius: 1 },
      'spec.normal',
    )
    expectError(
      { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: Number.NaN },
      'spec.radius',
    )
    expectError(
      { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 0 },
      'spec.radius',
    )
    expectError(
      { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: -2 },
      'spec.radius',
    )
  })

  test('arc 非法：NaN / 重合 / 共线（相对判据对公里级坐标同样生效）', () => {
    expectError(
      { kind: 'arc', start: [0, 0, Number.NaN], through: [1, 1, 0], end: [2, 0, 0] },
      'spec.start[2]',
    )
    expectError(
      { kind: 'arc', start: [0, 0, 0], through: [0, 0, 0], end: [2, 1, 0] },
      'spec.through',
    )
    expectError(
      { kind: 'arc', start: [0, 0, 0], through: [1, 1, 0], end: [1, 1, 0] },
      'spec.through',
    )
    expectError(
      { kind: 'arc', start: [0, 0, 0], through: [1, 0, 0], end: [2, 0, 0] },
      'spec.through',
    )
    expectError(
      {
        kind: 'arc',
        start: [1_000_000, 0, 0],
        through: [2_000_000, 0, 0],
        end: [3_000_000, 0, 0],
      },
      'spec.through',
    )
  })

  test('ellipse 非法：非正半轴 / 长轴短于短轴 / rotation 非有限', () => {
    const base = {
      kind: 'ellipse',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      majorRadius: 3,
      minorRadius: 1.5,
      rotation: 0,
    }
    expectError({ ...base, majorRadius: 0 }, 'spec.majorRadius')
    expectError({ ...base, majorRadius: Number.NaN }, 'spec.majorRadius')
    expectError({ ...base, minorRadius: -1 }, 'spec.minorRadius')
    expectError({ ...base, minorRadius: Number.POSITIVE_INFINITY }, 'spec.minorRadius')
    expectError({ ...base, majorRadius: 1, minorRadius: 2 }, 'spec.majorRadius')
    expectError({ ...base, rotation: Number.NaN }, 'spec.rotation')
    expectError({ ...base, normal: [0, 0, 0] }, 'spec.normal')
  })
})

describe('parseGeoCurveSpec：样条（P170/M2b 曲线编辑）', () => {
  test('open 2/3 点：点原样保留、closed 保留、多余字段被过滤', () => {
    const two = expectOk({ kind: 'spline', fitPoints: [[0, 0, 0], [3, 4, 0]], closed: false })
    assert.deepEqual(two.spec, {
      kind: 'spline',
      fitPoints: [[0, 0, 0], [3, 4, 0]],
      closed: false,
    })
    const three = expectOk({
      kind: 'spline',
      fitPoints: [[0, 0, 0], [1, 1, 0], [2, 0, 0]],
      closed: false,
      extra: 'ignored',
    })
    assert.equal(three.spec.kind, 'spline')
    assert.equal(three.spec.kind === 'spline' && 'extra' in three.spec, false)
    assert.deepEqual(
      three.spec.kind === 'spline' ? three.spec.fitPoints : null,
      [[0, 0, 0], [1, 1, 0], [2, 0, 0]],
    )
  })

  test('closed 3 点：合法；首点不重复', () => {
    const parsed = expectOk({
      kind: 'spline',
      fitPoints: [[0, 0, 0], [2, 0, 0], [0, 2, 0]],
      closed: true,
    })
    assert.equal(parsed.spec.kind, 'spline')
    assert.equal(parsed.spec.kind === 'spline' ? parsed.spec.closed : null, true)
  })

  test('closed 缺失/非布尔：报 spec.closed（不默认成 false）', () => {
    expectError({ kind: 'spline', fitPoints: [[0, 0, 0], [1, 0, 0]] }, 'spec.closed')
    expectError(
      { kind: 'spline', fitPoints: [[0, 0, 0], [1, 0, 0]], closed: 'false' },
      'spec.closed',
    )
  })

  test('点数不足：open 1 点、closed 2 点都拒', () => {
    expectError({ kind: 'spline', fitPoints: [[0, 0, 0]], closed: false }, 'spec.fitPoints')
    expectError(
      { kind: 'spline', fitPoints: [[0, 0, 0], [1, 0, 0]], closed: true },
      'spec.fitPoints',
    )
  })

  test('fitPoints 非法：非数组 / 非三元组 / NaN / 相邻重合 / 闭合重复首点', () => {
    expectError({ kind: 'spline', fitPoints: null, closed: false }, 'spec.fitPoints')
    expectError(
      { kind: 'spline', fitPoints: [[0, 0, 0], [1, 0]], closed: false },
      'spec.fitPoints[1]',
    )
    expectError(
      { kind: 'spline', fitPoints: [[0, 0, 0], [1, Number.NaN, 0]], closed: false },
      'spec.fitPoints[1][1]',
    )
    expectError(
      { kind: 'spline', fitPoints: [[0, 0, 0], [0, 0, 0], [1, 1, 0]], closed: false },
      'spec.fitPoints[1]',
    )
    expectError(
      {
        kind: 'spline',
        fitPoints: [[0, 0, 0], [1, 1, 0], [2, 0, 0], [0, 0, 0]],
        closed: true,
      },
      'spec.fitPoints[3]',
    )
  })

  test('点数超过上限：报 spec.fitPoints（不把 worker 拖到超时）', () => {
    const tooMany = Array.from({ length: 1025 }, (_, index) => [index, 0, 0])
    const error = expectError(
      { kind: 'spline', fitPoints: tooMany, closed: false },
      'spec.fitPoints',
    )
    assert.match(error.message, /1024/)
  })

  test('畸形输入不抛异常：null 字段 / 代理值都走错误分支', () => {
    for (const value of [
      { kind: 'spline', fitPoints: undefined, closed: false },
      { kind: 'spline', fitPoints: [[0, 0, 0]], closed: true },
      { kind: 'spline' },
    ]) {
      const parsed = parseGeoCurveSpec(value)
      assert.equal(parsed.ok, false)
      if (!parsed.ok) assert.equal(parsed.error.code, 'solid-invalid-parameter')
    }
  })
})

describe('编辑参数校验（split / trim / offset）', () => {
  function expectParametersError(
    parsed: GeoCurveParametersParseResult<unknown>,
    field: string,
  ): void {
    assert.equal(parsed.ok, false)
    if (parsed.ok) return
    assert.equal(parsed.error.code, 'solid-invalid-parameter')
    assert.equal(parsed.error.field, field, JSON.stringify(parsed.error))
  }

  test('split：合法分割点原样返回（升序、内部点）', () => {
    const parsed = parseGeoCurveSplitParameters([0.25, 0.5, 0.75])
    assert.equal(parsed.ok, true)
    if (parsed.ok) assert.deepEqual([...parsed.value], [0.25, 0.5, 0.75])
  })

  test('split：非数组 / 空 / 端点 / 越界 / 非有限 / 乱序 / 重复都拒', () => {
    expectParametersError(parseGeoCurveSplitParameters(null), 'parameters')
    expectParametersError(parseGeoCurveSplitParameters('0.5'), 'parameters')
    expectParametersError(parseGeoCurveSplitParameters([]), 'parameters')
    expectParametersError(parseGeoCurveSplitParameters([0]), 'parameters[0]')
    expectParametersError(parseGeoCurveSplitParameters([1]), 'parameters[0]')
    expectParametersError(parseGeoCurveSplitParameters([0.5, 1.2]), 'parameters[1]')
    expectParametersError(parseGeoCurveSplitParameters([0.5, Number.NaN]), 'parameters[1]')
    expectParametersError(parseGeoCurveSplitParameters([0.75, 0.25]), 'parameters[1]')
    expectParametersError(parseGeoCurveSplitParameters([0.5, 0.5]), 'parameters[1]')
  })

  test('trim：start/end 合法；相等/倒序/越界都拒', () => {
    const parsed = parseGeoCurveTrimRange(0.25, 0.75)
    assert.equal(parsed.ok, true)
    if (parsed.ok) assert.deepEqual(parsed.value, { start: 0.25, end: 0.75 })
    const edge = parseGeoCurveTrimRange(0, 1)
    assert.equal(edge.ok, true)
    expectParametersError(parseGeoCurveTrimRange(0.5, 0.5), 'end')
    expectParametersError(parseGeoCurveTrimRange(0.75, 0.25), 'end')
    expectParametersError(parseGeoCurveTrimRange(-0.1, 0.5), 'start')
    expectParametersError(parseGeoCurveTrimRange(0.1, 1.1), 'end')
    expectParametersError(parseGeoCurveTrimRange(Number.NaN, 0.5), 'start')
    expectParametersError(parseGeoCurveTrimRange(0, null), 'end')
  })

  test('offset：非零有限数通过；0 / 非有限 / 字符串拒', () => {
    const positive = parseGeoCurveOffsetDistance(0.5)
    assert.equal(positive.ok, true)
    if (positive.ok) assert.equal(positive.value, 0.5)
    const negative = parseGeoCurveOffsetDistance(-0.5)
    assert.equal(negative.ok, true)
    expectParametersError(parseGeoCurveOffsetDistance(0), 'distance')
    expectParametersError(parseGeoCurveOffsetDistance(Number.NaN), 'distance')
    expectParametersError(parseGeoCurveOffsetDistance(Number.POSITIVE_INFINITY), 'distance')
    expectParametersError(parseGeoCurveOffsetDistance('0.5'), 'distance')
    expectParametersError(parseGeoCurveOffsetDistance(undefined), 'distance')
  })
})

describe('parseGeoNurbsCurveSpec / 控制点编辑（阶段 B）', () => {
  const valid = {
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

  function expectNurbsError(value: unknown, field: string): void {
    const parsed = parseGeoNurbsCurveSpec(value)
    if (parsed.ok) assert.fail(`应拒绝：${JSON.stringify(value)}`)
    assert.equal(parsed.error.code, 'solid-invalid-parameter')
    assert.equal(parsed.error.field, field)
  }

  test('合法非周期 spec：weights 可省、字段是白名单', () => {
    const parsed = parseGeoNurbsCurveSpec({ ...valid, extra: 'ignored' })
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.spec.degree, 2)
    assert.equal(parsed.spec.poles.length, 3)
    assert.equal(parsed.spec.weights, undefined, '没给 weights 时不应凭空补一个')
    assert.equal(parsed.spec.periodic, false)
  })

  test('合法有理 spec：weights 保留', () => {
    const parsed = parseGeoNurbsCurveSpec({ ...valid, weights: [1, 0.5, 1] })
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.spec.weights, [1, 0.5, 1])
  })

  test('合法周期 spec：sum(mults) - mults[0] = poles，首尾重数相等', () => {
    const parsed = parseGeoNurbsCurveSpec({
      degree: 3,
      poles: Array.from({ length: 8 }, (_, index) => [Math.cos(index), Math.sin(index), 0]),
      knots: [0, 1, 2, 3, 4, 5, 6],
      multiplicities: [3, 1, 1, 1, 1, 1, 3],
      periodic: true,
    })
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.spec.periodic, true)
    assert.equal(parsed.spec.multiplicities.length, 7)
  })

  test('非法 spec：degree / poles / knots / mults / weights / periodic 的 field 精确', () => {
    expectNurbsError({ ...valid, degree: 0 }, 'spec.degree')
    expectNurbsError({ ...valid, degree: 1.5 }, 'spec.degree')
    expectNurbsError({ ...valid, degree: 26 }, 'spec.degree')
    expectNurbsError({ ...valid, poles: [[0, 0, 0]] }, 'spec.poles')
    expectNurbsError({ ...valid, poles: [[0, 0, 0], [1, 1], [2, 0, 0]] }, 'spec.poles[1]')
    expectNurbsError({ ...valid, periodic: 'true' }, 'spec.periodic')
    expectNurbsError({ ...valid, knots: [1, 1] }, 'spec.knots[1]')
    expectNurbsError({ ...valid, multiplicities: [3] }, 'spec.multiplicities')
    expectNurbsError({ ...valid, multiplicities: [4, 4] }, 'spec.multiplicities[0]')
    expectNurbsError(
      { ...valid, knots: [0, 0.5, 1], multiplicities: [1, 4, 1] },
      'spec.multiplicities[1]',
    )
    expectNurbsError({ ...valid, weights: [1, 1] }, 'spec.weights')
    expectNurbsError({ ...valid, weights: [1, 0, 1] }, 'spec.weights[1]')
    expectNurbsError(null, 'spec')
  })

  test('极点编辑：空数组 / 负下标 / 非整数下标 / 畸形点都拒', () => {
    const failed = (value: unknown, field: string): void => {
      const parsed = parseGeoCurvePoleEdits(value)
      if (parsed.ok) assert.fail(`应拒绝：${JSON.stringify(value)}`)
      assert.equal(parsed.error.code, 'solid-invalid-parameter')
      assert.equal(parsed.error.field, field)
    }
    failed([], 'edits')
    failed([{ index: -1, point: [0, 0, 0] }], 'edits[0].index')
    failed([{ index: 1.5, point: [0, 0, 0] }], 'edits[0].index')
    failed([{ index: 0, point: [0, 0] }], 'edits[0].point')
    const ok = parseGeoCurvePoleEdits([{ index: 0, point: [1, 2, 3] }])
    assert.equal(ok.ok, true)
    if (ok.ok) assert.deepEqual(ok.value, [{ index: 0, point: [1, 2, 3] }])
  })

  test('权值编辑：空数组 / 非正 / NaN 拒，合法项保留', () => {
    const failed = (value: unknown, field: string): void => {
      const parsed = parseGeoCurveWeightEdits(value)
      if (parsed.ok) assert.fail(`应拒绝：${JSON.stringify(value)}`)
      assert.equal(parsed.error.code, 'solid-invalid-parameter')
      assert.equal(parsed.error.field, field)
    }
    failed([], 'edits')
    failed([{ index: 0, weight: 0 }], 'edits[0].weight')
    failed([{ index: 0, weight: Number.NaN }], 'edits[0].weight')
    const ok = parseGeoCurveWeightEdits([{ index: 1, weight: 0.5 }])
    assert.equal(ok.ok, true)
    if (ok.ok) assert.deepEqual(ok.value, [{ index: 1, weight: 0.5 }])
  })

  test('节点插入/删除参数：u 有限数、times 缺省 1、index 1 基正整数', () => {
    const failed = (
      parse: () => { ok: boolean; error?: SolidKernelError },
      field: string,
    ): void => {
      const parsed = parse()
      if (parsed.ok) assert.fail('应拒绝')
      assert.ok(parsed.error !== undefined)
      assert.equal(parsed.error.code, 'solid-invalid-parameter')
      assert.equal(parsed.error.field, field)
    }

    failed(() => parseGeoCurveKnotInsert(Number.NaN, undefined), 'u')
    failed(() => parseGeoCurveKnotInsert(Number.POSITIVE_INFINITY, undefined), 'u')
    failed(() => parseGeoCurveKnotInsert('0.5', undefined), 'u')
    failed(() => parseGeoCurveKnotInsert(0.5, 0), 'times')
    failed(() => parseGeoCurveKnotInsert(0.5, -1), 'times')
    failed(() => parseGeoCurveKnotInsert(0.5, 1.5), 'times')
    const inserted = parseGeoCurveKnotInsert(0.5, undefined)
    assert.equal(inserted.ok, true)
    if (inserted.ok) assert.deepEqual(inserted.value, { u: 0.5, times: 1 })

    failed(() => parseGeoCurveKnotRemoval(0, undefined), 'index')
    failed(() => parseGeoCurveKnotRemoval(2.5, undefined), 'index')
    failed(() => parseGeoCurveKnotRemoval(2, 0), 'times')
    const removed = parseGeoCurveKnotRemoval(2, 3)
    assert.equal(removed.ok, true)
    if (removed.ok) assert.deepEqual(removed.value, { index: 2, times: 3 })
  })
})

describe('等分请求（P298 divide）', () => {
  test('segments：整数 ≥2 通过，0/负数/非整数/超上限/缺字段都拒', () => {
    const okSegments = parseGeoCurveDivideRequest({ segments: 4 })
    assert.equal(okSegments.ok, true)
    if (okSegments.ok) assert.deepEqual(okSegments.request, { segments: 4 })

    for (const value of [
      { segments: 0 },
      { segments: -2 },
      { segments: 2.5 },
      { segments: '4' },
      { segments: Number.NaN },
      { segments: 10001 },
      {},
      null,
      [],
    ]) {
      const parsed = parseGeoCurveDivideRequest(value)
      assert.equal(parsed.ok, false, JSON.stringify(value))
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(typeof parsed.error.field, 'string')
      }
    }
  })

  test('distance：有限正数通过；0/负数/非有限/两个字段都给都拒', () => {
    const okDistance = parseGeoCurveDivideRequest({ distance: 0.5 })
    assert.equal(okDistance.ok, true)
    if (okDistance.ok) assert.deepEqual(okDistance.request, { distance: 0.5 })

    for (const value of [
      { distance: 0 },
      { distance: -1 },
      { distance: Number.POSITIVE_INFINITY },
      { distance: Number.NaN },
      { distance: '1' },
      { segments: 4, distance: 1 },
    ]) {
      const parsed = parseGeoCurveDivideRequest(value)
      assert.equal(parsed.ok, false, JSON.stringify(value))
      if (!parsed.ok) assert.equal(parsed.error.code, 'solid-invalid-parameter')
    }
  })
})
