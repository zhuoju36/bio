import assert from 'node:assert/strict'
import { test } from 'node:test'

import { defaultSectionFrame } from './derive.ts'
import { parseSection, projectPrincipalMoments, rectanglePrincipalMoments } from './section.ts'

/**
 * 截面几何特性。
 *
 * `rectanglePrincipalMoments` / `projectPrincipalMoments` 是求解器适配层换算
 * 局部轴惯性矩的依据；这里用解析值与垂直轴定理钉住它们。派生与文档层的测试
 * 分别在 `derive.test.ts` / `store.test.ts`。
 */

function assertVector(
  actual: readonly number[],
  expected: readonly number[],
  message?: string,
): void {
  assert.equal(actual.length, expected.length, message)
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i]
    const e = expected[i]
    // noUncheckedIndexedAccess 下索引结果是 `number | undefined`；长度已断言相等，
    // 这里只把「取到的确实是数」写成运行期前置条件，而不是用非空断言糊过去。
    assert.ok(a !== undefined && e !== undefined, `第 ${i} 个分量越界`)
    assert.ok(Math.abs(a - e) < 1e-12, message ?? `第 ${i} 个分量不等`)
  }
}

/** 用控制点构造一个最小构件，避免每个用例重复写字段。 */
function frameOf(points: readonly (readonly [number, number, number])[]) {
  return defaultSectionFrame({ id: 1, kind: 'frame', points })
}

test('截面：用非对称截面钉住主惯性矩公式', () => {
  const dimensions = parseSection('300x600')
  assert.deepEqual(dimensions, { b: 0.3, h: 0.6 }, '毫米在解析处换算为米')

  const moments = rectanglePrincipalMoments(dimensions)
  // 强轴（绕宽方向轴）：b·h³/12 = 0.3 × 0.6³ / 12 = 5.4e-3
  assert.ok(Math.abs(moments.Iu - 5.4e-3) < 1e-12, `Iu = ${moments.Iu}`)
  // 弱轴（绕高方向轴）：h·b³/12 = 0.6 × 0.3³ / 12 = 1.35e-3
  assert.ok(Math.abs(moments.Iv - 1.35e-3) < 1e-12, `Iv = ${moments.Iv}`)
  assert.ok(Math.abs(moments.A - 0.18) < 1e-12)
  assert.ok(moments.J > 0)
})

test('截面：主惯性矩可投影到任意正交轴', () => {
  const moments = rectanglePrincipalMoments({ b: 0.3, h: 0.6 })
  const axes = { u: [0, 1, 0] as const, v: [0, 0, 1] as const }

  // 投影到 u 轴 → Iu
  assert.ok(Math.abs(projectPrincipalMoments(moments, axes, [0, 1, 0]) - moments.Iu) < 1e-12)
  // 投影到 v 轴 → Iv
  assert.ok(Math.abs(projectPrincipalMoments(moments, axes, [0, 0, 1]) - moments.Iv) < 1e-12)
  // 投影到 45° 方向 → (Iu + Iv) / 2（垂直轴定理）
  const half = Math.SQRT1_2
  const diagonal = projectPrincipalMoments(moments, axes, [0, half, half])
  assert.ok(Math.abs(diagonal - (moments.Iu + moments.Iv) / 2) < 1e-12)
})

test('截面：记号解析失败时显式报错', () => {
  assert.throws(() => parseSection('abc'), /无法解析截面记号/)
  assert.throws(() => parseSection('400'), /无法解析截面记号/)
  assert.throws(() => parseSection('0x400'), /必须为正数/)
  assert.deepEqual(parseSection(' 300×600 '), { b: 0.3, h: 0.6 })
})

test('截面方向：水平梁的宽在水平面内、高沿 Z（Z-up 约定）', () => {
  // 平台约定右手系、Z 轴向上。一根沿 X 的水平梁：
  //   宽 b 应在水平的 Y 方向，高 h 应在竖直的 Z 方向。
  // 若这条错了，深梁的强轴会被当成弱轴，挠度正好差 (h/b)³ 倍，且是静默错误。
  const frame = frameOf([
    [0, 0, 4],
    [6, 0, 4],
  ])
  assertVector(frame.u, [0, 1, 0], '宽方向 = 全局 Y（水平横向）')
  assertVector(frame.v, [0, 0, 1], '高方向 = 全局 Z（竖直）')
})

test('截面方向：竖向柱的截面在水平面内', () => {
  const frame = frameOf([
    [0, 0, 0],
    [0, 0, 4],
  ])
  assertVector(frame.u, [1, 0, 0])
  assertVector(frame.v, [0, 1, 0])
})

test('截面方向：沿 Y 的水平梁，宽方向转到 -X', () => {
  const frame = frameOf([
    [0, 0, 4],
    [0, 6, 4],
  ])
  assertVector(frame.u, [-1, 0, 0])
  assertVector(frame.v, [0, 0, 1])
})
