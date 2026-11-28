/**
 * `parseGeoCurveSpec` 的纯函数测试（不加载 wasm）。
 *
 * 这里覆盖 worker 边界上的结构/几何非法输入：错误必须是
 * `solid-invalid-parameter`、带可定位的 `field`，且**绝不抛异常**。
 * 真实 OCCT 接线在 `examples/bio-demo-web/src/solid-curve-kernel.integration.test.ts`。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { parseGeoCurveSpec } from './geo-curve.ts'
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
    expectError({ kind: 'spline', points: [] }, 'spec.kind')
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
