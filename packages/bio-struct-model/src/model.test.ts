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
  // 扭转常数：长边 0.6、短边 0.3 → 0.6×0.3³/3×(1−0.63×0.5) = 3.699e-3
  assert.ok(Math.abs(moments.J - 3.699e-3) < 1e-9, `J = ${moments.J}`)
})

test('截面：扭转常数 J 对 b/h 互换严格对称，且不再用 0.229·b·h³ 的长边当立方项', () => {
  const normal = rectanglePrincipalMoments({ b: 0.3, h: 0.6 })
  const swapped = rectanglePrincipalMoments({ b: 0.6, h: 0.3 })
  // J 是截面固有属性：宽高互换后必须得到同一个数（A/Iu/Iv 会互换）。
  assert.equal(swapped.J, normal.J)
  // 旧近似 0.229·b·h³ 在 300×600 给出 0.014839，是 Saint-Venant 值的 4 倍；
  // 这里直接钉住正确量值，防止有人把"对称"理解成对称地写错。
  assert.ok(Math.abs(normal.J - 3.699e-3) < 1e-9, `J = ${normal.J}`)
  assert.ok(Math.abs(normal.J - 0.229 * 0.3 * 0.6 ** 3) > 1e-3, '不得退回 0.229·b·h³')
  // 正方形是公式的连续点：b=h=0.5 时 J 仍为正且等于 0.5⁴/3×(1−0.63)。
  const square = rectanglePrincipalMoments({ b: 0.5, h: 0.5 })
  assert.ok(Math.abs(square.J - (0.5 ** 4 / 3) * (1 - 0.63)) < 1e-12)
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
