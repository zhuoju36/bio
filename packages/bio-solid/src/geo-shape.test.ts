import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { parseGeoShapeSpec } from './geo-shape.ts'
import type { GeoShapeSpec } from './types.ts'

type Invalid = {
  readonly ok: false
  readonly error: { code: string; message: string; field?: string }
}

function parseOk(value: unknown): GeoShapeSpec {
  const parsed = parseGeoShapeSpec(value)
  assert.equal(parsed.ok, true, `应通过：${JSON.stringify(value)}`)
  if (!parsed.ok) throw new Error('unreachable')
  return parsed.spec
}

function parseError(value: unknown): Invalid {
  const parsed = parseGeoShapeSpec(value)
  assert.equal(parsed.ok, false, `应被拒绝：${JSON.stringify(value)}`)
  if (parsed.ok) throw new Error('unreachable')
  return parsed as Invalid
}

describe('几何 shape 规格校验', () => {
  test('合法 vertex / edge / polyline / face 返回规范化 spec', () => {
    assert.deepEqual(parseOk({ kind: 'vertex', point: [1, 2, 3] }), {
      kind: 'vertex',
      point: [1, 2, 3],
    })

    const edge = parseOk({ kind: 'edge', start: [0, 0, 0], end: [3, 4, 0] })
    assert.deepEqual(edge, { kind: 'edge', start: [0, 0, 0], end: [3, 4, 0] })

    const open = parseOk({
      kind: 'polyline',
      points: [
        [0, 0, 0],
        [4, 0, 0],
        [4, 2, 0],
      ],
      closed: false,
    })
    assert.equal(open.kind, 'polyline')
    if (open.kind === 'polyline') {
      assert.equal(open.points.length, 3)
      assert.equal(open.closed, false)
    }

    const face = parseOk({
      kind: 'face',
      points: [
        [0, 0, 0],
        [4, 0, 0],
        [4, 2, 0],
        [0, 2, 0],
      ],
    })
    assert.equal(face.kind, 'face')
    if (face.kind === 'face') assert.equal(face.points.length, 4)
  })

  test('多余字段被丢弃，只保留契约字段', () => {
    const spec = parseOk({ kind: 'vertex', point: [1, 2, 3], extra: 'x' })
    assert.deepEqual(Object.keys(spec).sort(), ['kind', 'point'])
  })

  test('NaN / Infinity / 缺分量 → solid-invalid-parameter 且 field 指到分量', () => {
    const nan = parseError({ kind: 'vertex', point: [1, Number.NaN, 3] })
    assert.equal(nan.error.code, 'solid-invalid-parameter')
    assert.equal(nan.error.field, 'spec.point[1]')

    const infinity = parseError({ kind: 'edge', start: [0, 0, 0], end: [0, Number.POSITIVE_INFINITY, 0] })
    assert.equal(infinity.error.code, 'solid-invalid-parameter')
    assert.equal(infinity.error.field, 'spec.end[1]')

    const missing = parseError({ kind: 'vertex', point: [1, 2] })
    assert.equal(missing.error.field, 'spec.point')
  })

  test('零长边 → 拒绝而不是建退化边', () => {
    const parsed = parseError({ kind: 'edge', start: [1, 2, 3], end: [1, 2, 3] })
    assert.equal(parsed.error.code, 'solid-invalid-parameter')
    assert.equal(parsed.error.field, 'spec.end')
  })

  test('face 少于 3 点 / 共线 / 不共面 → 拒绝', () => {
    const twoPoints = parseError({
      kind: 'face',
      points: [
        [0, 0, 0],
        [1, 0, 0],
      ],
    })
    assert.equal(twoPoints.error.field, 'spec.points')

    const collinear = parseError({
      kind: 'face',
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [2, 0, 0],
      ],
    })
    assert.equal(collinear.error.code, 'solid-invalid-parameter')

    const skew = parseError({
      kind: 'face',
      points: [
        [0, 0, 0],
        [4, 0, 0],
        [4, 2, 0.1],
        [0, 2, 0],
      ],
    })
    assert.equal(skew.error.code, 'solid-invalid-parameter')
    // 前三个点定义平面，第四个点偏离 → 报 points[3]。
    assert.equal(skew.error.field, 'spec.points[3]')
  })

  test('polyline：开放至少 2 点、闭合至少 3 点、不重复首点/重复点', () => {
    const onePoint = parseError({ kind: 'polyline', points: [[0, 0, 0]], closed: false })
    assert.equal(onePoint.error.field, 'spec.points')

    const closedTwo = parseError({
      kind: 'polyline',
      points: [
        [0, 0, 0],
        [1, 0, 0],
      ],
      closed: true,
    })
    assert.equal(closedTwo.error.code, 'solid-invalid-parameter')
    assert.equal(closedTwo.error.field, 'spec.points')

    const repeatedFirst = parseError({
      kind: 'polyline',
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 0, 0],
      ],
      closed: true,
    })
    assert.equal(repeatedFirst.error.code, 'solid-invalid-parameter')

    const duplicateMiddle = parseError({
      kind: 'polyline',
      points: [
        [0, 0, 0],
        [1, 0, 0],
        [0, 0, 0],
      ],
      closed: false,
    })
    assert.match(duplicateMiddle.error.message, /不能重复/)
  })

  test('face 重复首点 / 重复点 → 拒绝（面本身按闭合处理）', () => {
    const repeatedFirst = parseError({
      kind: 'face',
      points: [
        [0, 0, 0],
        [4, 0, 0],
        [4, 2, 0],
        [0, 0, 0],
      ],
    })
    assert.equal(repeatedFirst.error.code, 'solid-invalid-parameter')

    const duplicateMiddle = parseError({
      kind: 'face',
      points: [
        [0, 0, 0],
        [4, 0, 0],
        [0, 0, 0],
        [0, 2, 0],
      ],
    })
    assert.match(duplicateMiddle.error.message, /不能重复/)
  })

  test('缺 kind / closed 非布尔 / 未知 kind → 结构化错误', () => {
    const missingKind = parseError({ point: [1, 2, 3] })
    assert.equal(missingKind.error.field, 'spec.kind')

    const badClosed = parseError({
      kind: 'polyline',
      points: [
        [0, 0, 0],
        [1, 0, 0],
      ],
    })
    assert.equal(badClosed.error.field, 'spec.closed')

    const unknown = parseError({ kind: 'surface', points: [] })
    assert.equal(unknown.error.code, 'solid-invalid-parameter')
    assert.equal(unknown.error.field, 'spec.kind')
  })

  test('畸形输入不抛异常：null / 数组 / 字符串 / 空对象', () => {
    for (const value of [null, undefined, [], 'face', 42, {}, { kind: 'vertex', point: null }]) {
      const parsed = parseGeoShapeSpec(value)
      assert.equal(parsed.ok, false)
      if (!parsed.ok) assert.equal(parsed.error.code, 'solid-invalid-parameter')
    }
  })

  test('大坐标的共面容差按尺度取相对值（不误杀公里级场地）', () => {
    const parsed = parseOk({
      kind: 'face',
      points: [
        [1_000_000, 2_000_000, 0],
        [1_000_004, 2_000_000, 0],
        [1_000_004, 2_000_002, 0],
        [1_000_000, 2_000_002, 0],
      ],
    })
    assert.equal(parsed.kind, 'face')
  })
})
