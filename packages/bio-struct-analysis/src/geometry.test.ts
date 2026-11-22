import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FRAME_AXIS_VERTICAL_TOLERANCE,
  IYZ_ZERO_TOLERANCE,
  ORTHOGONALITY_TOLERANCE,
  PRINCIPAL_ANGLE_TOLERANCE,
  RECT_SHEAR_FACTOR,
  frameAxes,
  projectPrincipalMoments,
  projectShearAreas,
  sectionAxesProblem,
} from './geometry.ts'
import type { Vector3 } from './geometry.ts'

/** 逐分量按 IEEE-754 位模式比较：`-0` 与 `0` 也必须区分（内核的叉积会产生 `-0`）。 */
function assertBits(actual: Vector3, expected: Vector3, label: string): void {
  assert.equal(actual.length, 3, `${label}：应是三维向量`)
  for (let index = 0; index < 3; index += 1) {
    assert.ok(
      Object.is(actual[index], expected[index]),
      `${label}[${index}]：实际 ${String(actual[index])}，期望 ${String(expected[index])}`,
    )
  }
}

/** 与旧实现同式的投影（测试侧的独立参照，用来证明共享实现逐位未变）。 */
function legacyProject(
  moments: { readonly Iu: number; readonly Iv: number },
  from: { readonly u: Vector3; readonly v: Vector3 },
  target: Vector3,
): number {
  const cu = target[0] * from.u[0] + target[1] * from.u[1] + target[2] * from.u[2]
  const cv = target[0] * from.v[0] + target[1] * from.v[1] + target[2] * from.v[2]
  return moments.Iu * cu * cu + moments.Iv * cv * cv
}

/** 与旧实现同式的剪切面积投影（含 `Infinity × 0` 的跳过）。 */
function legacyShear(
  Asu: number,
  Asv: number,
  u: Vector3,
  v: Vector3,
  target: Vector3,
): number {
  const cu = target[0] * u[0] + target[1] * u[1] + target[2] * u[2]
  const cv = target[0] * v[0] + target[1] * v[1] + target[2] * v[2]
  const fromU = cu === 0 ? 0 : Asu * cu * cu
  const fromV = cv === 0 ? 0 : Asv * cv * cv
  return fromU + fromV
}

/* ─────────────────────────── frameAxes ─────────────────────────── */

test('frameAxes：水平杆沿 +X，e1/e2/e3 与内核逐位一致', () => {
  const axes = frameAxes([0, 0, 0], [6, 0, 0])
  assertBits(axes.e1, [1, 0, 0], 'e1')
  // 内核式是 `-dy / h`：dy = 0 时得到 -0，不是 +0。
  assertBits(axes.e2, [-0, 1, 0], 'e2')
  // e3 = e1 × e2；分量里同样带 -0（0·(-0) − 1·0 = -0）。
  assertBits(axes.e3, [0, -0, 1], 'e3')
})

test('frameAxes：水平杆沿 +Y，e2 取全局 -X', () => {
  const axes = frameAxes([0, 0, 0], [0, 6, 0])
  assertBits(axes.e1, [0, 1, 0], 'e1')
  assertBits(axes.e2, [-1, 0, 0], 'e2')
  assertBits(axes.e3, [0, -0, 1], 'e3')
})

test('frameAxes：竖直杆 +Z，e2 退化为全局 X', () => {
  const axes = frameAxes([0, 0, 0], [0, 0, 4])
  assertBits(axes.e1, [0, 0, 1], 'e1')
  assertBits(axes.e2, [1, 0, 0], 'e2')
  assertBits(axes.e3, [0, 1, 0], 'e3')
})

test('frameAxes：竖直杆 −Z（反向），仍是右手系', () => {
  const axes = frameAxes([0, 0, 4], [0, 0, 0])
  assertBits(axes.e1, [0, 0, -1], 'e1')
  assertBits(axes.e2, [1, 0, 0], 'e2')
  assertBits(axes.e3, [0, -1, 0], 'e3')
})

test('frameAxes：3-4-5 斜杆与内核局部轴逐位一致（不是 ADR §二 的参考向量写法）', () => {
  const axes = frameAxes([0, 0, 0], [3, 0, 4])
  assertBits(axes.e1, [0.6, 0, 0.8], 'e1')
  // 参考向量写法会得到 e2 = (-0.8, 0, 0.6)（相差 90°）；内核是 (0,1,0)。
  assertBits(axes.e2, [-0, 1, 0], 'e2')
  assertBits(axes.e3, [-0.8, -0, 0.6], 'e3')
})

test('frameAxes：近竖直判据的阈值两侧（绝对长度 1e-12，未归一化分量）', () => {
  const above = frameAxes([0, 0, 0], [1.0001e-12, 0, 10])
  // h = 1.0001e-12 > 1e-12 → 非竖直分支：e2 = (−dy/h, dx/h, 0) = (-0, 1, 0)。
  assertBits(above.e2, [-0, 1, 0], 'h 刚高于阈值时的 e2')

  const below = frameAxes([0, 0, 0], [0.9999e-12, 0, 10])
  // h = 0.9999e-12 ≤ 1e-12 → 竖直分支：e2 = (1, 0, 0)。
  assertBits(below.e2, [1, 0, 0], 'h 刚低于阈值时的 e2')

  // 判据必须用未归一化的 dx/dy：若误用方向余弦（hypot(e1_x, e1_y)），
  // 两侧都会走非竖直分支。这里对比 e1 的前两分量（远小于 1e-9）。
  assert.ok(Math.hypot(above.e1[0], above.e1[1]) < 1e-9)
  assert.ok(Math.hypot(below.e1[0], below.e1[1]) < 1e-9)
  assert.notDeepEqual(above.e2, below.e2)
})

test('frameAxes：零长度与 NaN 坐标显式失败，不返回任意轴', () => {
  assert.throws(() => frameAxes([1, 2, 3], [1, 2, 3]), /长度[\s\S]*正的有限数/)
  assert.throws(() => frameAxes([0, 0, 0], [Number.NaN, 0, 1]), /长度[\s\S]*正的有限数/)
  assert.throws(
    () => frameAxes([0, 0, 0], [Number.POSITIVE_INFINITY, 0, 1]),
    /长度[\s\S]*正的有限数/,
  )
})

test('frameAxes：100 个随机方向仍是单位正交右手基（e3 = e1 × e2，det = +1）', () => {
  let state = 0x2f6e2b1
  const random = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
  for (let sample = 0; sample < 100; sample += 1) {
    let dx = random() * 2 - 1
    let dy = random() * 2 - 1
    let dz = random() * 2 - 1
    const norm = Math.hypot(dx, dy, dz)
    if (norm < 0.1) {
      // 避开原点的退化样本（不是被测量行为的一部分）。
      dx = 1
      dy = 0
      dz = 0
    }
    const scale = norm < 0.1 ? 1 : 5 / norm
    const axes = frameAxes([0, 0, 0], [dx * scale, dy * scale, dz * scale])
    const { e1, e2, e3 } = axes
    const unit = (vector: Vector3): number => Math.hypot(vector[0], vector[1], vector[2])
    assert.ok(Math.abs(unit(e1) - 1) < 1e-12, `样本 ${sample}：|e1| = 1`)
    assert.ok(Math.abs(unit(e2) - 1) < 1e-12, `样本 ${sample}：|e2| = 1`)
    assert.ok(Math.abs(unit(e3) - 1) < 1e-12, `样本 ${sample}：|e3| = 1`)
    assert.ok(Math.abs(e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2]) < 1e-12)
    assert.ok(Math.abs(e1[0] * e3[0] + e1[1] * e3[1] + e1[2] * e3[2]) < 1e-12)
    assert.ok(Math.abs(e2[0] * e3[0] + e2[1] * e3[1] + e2[2] * e3[2]) < 1e-12)

    const crossProduct: Vector3 = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ]
    assertBits(e3, crossProduct, `样本 ${sample} 的 e3 = e1 × e2`)
    const determinant =
      e1[0] * (e2[1] * e3[2] - e2[2] * e3[1]) -
      e1[1] * (e2[0] * e3[2] - e2[2] * e3[0]) +
      e1[2] * (e2[0] * e3[1] - e2[1] * e3[0])
    assert.ok(Math.abs(determinant - 1) < 1e-12, `样本 ${sample}：det = +1`)
  }
})

/* ─────────────────────── sectionAxesProblem ─────────────────────── */

test('sectionAxesProblem：水平 / 竖直 / 3-4-5 斜杆 / beta 旋转后的斜杆都放行', () => {
  assert.equal(sectionAxesProblem([0, 1, 0], [0, 0, 1], [1, 0, 0]), undefined, '水平梁')
  assert.equal(sectionAxesProblem([1, 0, 0], [0, 1, 0], [0, 0, 1]), undefined, '竖直柱')
  // 3-4-5 斜杆：e1=(0.6,0,0.8)，u 取内核 ey、v 取内核 ez。
  assert.equal(sectionAxesProblem([0, 1, 0], [-0.8, 0, 0.6], [0.6, 0, 0.8]), undefined, '斜杆')

  // 斜杆 + beta=30°：u/v 绕 e1 转过 30°（仍垂直于 e1、仍互相垂直）。
  const beta = (30 * Math.PI) / 180
  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  const e1: Vector3 = [0.6, 0, 0.8]
  const u: Vector3 = [0 * cos + -0.8 * sin, 1 * cos + 0 * sin, 0 * cos + 0.6 * sin]
  const v: Vector3 = [0 * -sin + -0.8 * cos, 1 * -sin + 0 * cos, 0 * -sin + 0.6 * cos]
  assert.equal(sectionAxesProblem(u, v, e1), undefined, '带 beta 的斜杆')
})

test('sectionAxesProblem：截面轴与杆轴不垂直 → 报问题（旧 IR 斜杆 hDir=(0,0,1)）', () => {
  const problem = sectionAxesProblem([0, 1, 0], [0, 0, 1], [0.6, 0, 0.8])
  assert.ok(problem !== undefined)
  assert.match(problem, /hDir（v）[\s\S]*不垂直/)
  // v·e1 = 0.8，远超容差；不是"数值接近边界"的误判。
  assert.match(problem, /0\.8/)
})

test('sectionAxesProblem：非单位向量 → 报问题', () => {
  const problem = sectionAxesProblem([0, 2, 0], [0, 0, 1], [1, 0, 0])
  assert.ok(problem !== undefined)
  assert.match(problem, /bDir（u）[\s\S]*单位向量/)
})

test('sectionAxesProblem：u/v 不互相垂直 → 报问题', () => {
  const problem = sectionAxesProblem([0, 1, 0], [0, 0.6, 0.8], [1, 0, 0])
  assert.ok(problem !== undefined)
  assert.match(problem, /不互相垂直/)
})

test('sectionAxesProblem：零向量 / 非有限分量 → 报问题', () => {
  assert.match(String(sectionAxesProblem([0, 0, 0], [0, 0, 1], [1, 0, 0])), /零向量或含非有限分量/)
  assert.match(
    String(sectionAxesProblem([Number.NaN, 1, 0], [0, 0, 1], [1, 0, 0])),
    /零向量或含非有限分量/,
  )
})

test('sectionAxesProblem：−0 分量不被当成问题（正常基）', () => {
  // 内核轴构造会产出 -0（例如水平杆的 e2[0]），它数值上就是 0。
  assert.equal(sectionAxesProblem([-0, 1, 0], [-0.8, -0, 0.6], [0.6, 0, 0.8]), undefined)
})

test('sectionAxesProblem：ORTHOGONALITY_TOLERANCE 的两侧（1e-9 边界）', () => {
  const e1: Vector3 = [1, 0, 0]
  // 单位性：|u| = 1 ± δ。
  assert.equal(sectionAxesProblem([0, 1 + 0.999e-9, 0], [0, 0, 1], e1), undefined)
  assert.match(String(sectionAxesProblem([0, 1 + 1.001e-9, 0], [0, 0, 1], e1)), /单位向量/)

  // 与杆轴垂直：|u·e1| = δ（e1 本身不要求是单位向量，调用方传内核轴）。
  assert.equal(sectionAxesProblem([0, 1, 0], [0, 0, 1], [1, 0.999e-9, 0]), undefined)
  assert.match(String(sectionAxesProblem([0, 1, 0], [0, 0, 1], [1, 1.001e-9, 0])), /不垂直/)

  // 两轴互相垂直：|u·v| = δ，两轴都在垂直于 e1 = Z 的平面内。
  const near = (delta: number): Vector3 => [delta, Math.sqrt(1 - delta * delta), 0]
  assert.equal(sectionAxesProblem([1, 0, 0], near(0.999e-9), [0, 0, 1]), undefined)
  assert.match(String(sectionAxesProblem([1, 0, 0], near(1.001e-9), [0, 0, 1])), /不互相垂直/)
})

/* ─────────────────── 投影：逐位等价、往返、剪切 ─────────────────── */

test('projectPrincipalMoments：3-4-5 斜杆投影后 I2 = Iu、I3 = Iv（ADR §5.3）', () => {
  const moments = { Iu: 5.4e-3, Iv: 1.35e-3 }
  const from = { u: [0, 1, 0] as Vector3, v: [-0.8, 0, 0.6] as Vector3 }
  const to = { e2: [-0, 1, 0] as Vector3, e3: [-0.8, -0, 0.6] as Vector3 }
  const projected = projectPrincipalMoments(moments, from, to)
  assert.ok(Math.abs(projected.I2 - moments.Iu) < 1e-15, `I2 = ${projected.I2}，期望 Iu`)
  assert.ok(Math.abs(projected.I3 - moments.Iv) < 1e-15, `I3 = ${projected.I3}，期望 Iv`)
})

test('projectPrincipalMoments：与旧内联公式逐位相同（任意旋转基）', () => {
  const moments = { Iu: 5.4e-3, Iv: 1.35e-3 }
  const from = { u: [0, 1, 0] as Vector3, v: [-0.8, 0, 0.6] as Vector3 }
  // 绕 e1 转 25°：两组基都在截面平面内，但互不重合。
  const beta = (25 * Math.PI) / 180
  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  const e2: Vector3 = [from.u[0] * cos + from.v[0] * sin, from.u[1] * cos + from.v[1] * sin, from.u[2] * cos + from.v[2] * sin]
  const e3: Vector3 = [from.u[0] * -sin + from.v[0] * cos, from.u[1] * -sin + from.v[1] * cos, from.u[2] * -sin + from.v[2] * cos]
  const projected = projectPrincipalMoments(moments, from, { e2, e3 })
  assert.ok(Object.is(projected.I2, legacyProject(moments, from, e2)))
  assert.ok(Object.is(projected.I3, legacyProject(moments, from, e3)))
})

test('projectPrincipalMoments：投影往返（主方向即局部轴）逐位恢复 Iu/Iv', () => {
  // §5.3 修复后派生层的实际情形：bDir/hDir 就是内核 ey/ez（3-4-5 斜杆）。
  const moments = { Iu: 5.4e-3, Iv: 1.35e-3 }
  const from = { u: [0, 1, 0] as Vector3, v: [-0.8, 0, 0.6] as Vector3 }
  const to = { e2: [-0, 1, 0] as Vector3, e3: [-0.8, -0, 0.6] as Vector3 }
  const projected = projectPrincipalMoments(moments, from, to)
  const back = projectPrincipalMoments(
    { Iu: projected.I2, Iv: projected.I3 },
    { u: to.e2, v: to.e3 },
    { e2: from.u, e3: from.v },
  )
  assert.ok(Object.is(back.I2, moments.Iu), `Iu 往返：${back.I2}`)
  assert.ok(Object.is(back.I3, moments.Iv), `Iv 往返：${back.I3}`)
})

test('projectPrincipalMoments：旋转基的往返需要 Iyz 耦合项（ADR §三.3 的公式漏了它）', () => {
  // ADR §三.3 写的是 Iu' = Iy·(ey·u)² + Iz·(ez·u)²。两对基不重合时它**不成立**：
  // 2×2 惯性张量在旋转基下的**非对角项** T23 不能丢。这条测试把差异钉住，
  // 避免以后有人把"回投恒等式"当成真的、或把公式改成更错的样子。
  const moments = { Iu: 5.4e-3, Iv: 1.35e-3 }
  const from = { u: [0, 1, 0] as Vector3, v: [0, 0, 1] as Vector3 }
  const beta = (37 * Math.PI) / 180
  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  const e2: Vector3 = [0, cos, sin]
  const e3: Vector3 = [0, -sin, cos]
  const projected = projectPrincipalMoments(moments, from, { e2, e3 })

  const dot = (a: Vector3, b: Vector3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const naiveU = projected.I2 * dot(from.u, e2) ** 2 + projected.I3 * dot(from.u, e3) ** 2
  assert.ok(
    Math.abs(naiveU - moments.Iu) / moments.Iu > 1e-3,
    'ADR 的纯对角回投在旋转基上必须明显偏离（否则测试没有钉住任何东西）',
  )

  const t23 =
    moments.Iu * dot(e2, from.u) * dot(e3, from.u) +
    moments.Iv * dot(e2, from.v) * dot(e3, from.v)
  const exactU =
    projected.I2 * dot(from.u, e2) ** 2 +
    projected.I3 * dot(from.u, e3) ** 2 +
    2 * t23 * dot(from.u, e2) * dot(from.u, e3)
  const exactV =
    projected.I2 * dot(from.v, e2) ** 2 +
    projected.I3 * dot(from.v, e3) ** 2 +
    2 * t23 * dot(from.v, e2) * dot(from.v, e3)
  assert.ok(Math.abs(exactU - moments.Iu) / moments.Iu <= 1e-12, `含 Iyz 的 Iu 往返：${exactU}`)
  assert.ok(Math.abs(exactV - moments.Iv) / moments.Iv <= 1e-12, `含 Iyz 的 Iv 往返：${exactV}`)
})

test('projectShearAreas：与旧实现逐位相同，且 Infinity 不产生 NaN', () => {
  const from = { u: [0, 1, 0] as Vector3, v: [-0.8, 0, 0.6] as Vector3 }
  const to = { e2: [-0, 1, 0] as Vector3, e3: [-0.8, -0, 0.6] as Vector3 }

  const finite = projectShearAreas({ Asu: 0.12, Asv: 0.2 }, from, to)
  assert.ok(Object.is(finite.As2, legacyShear(0.12, 0.2, from.u, from.v, to.e2)))
  assert.ok(Object.is(finite.As3, legacyShear(0.12, 0.2, from.u, from.v, to.e3)))

  // 剪力沿 u 时该方向忽略剪切 → as_y = Infinity；另一方向仍是有限值。
  const infinite = projectShearAreas(
    { Asu: Number.POSITIVE_INFINITY, Asv: 0.2 },
    from,
    to,
  )
  assert.equal(infinite.As2, Number.POSITIVE_INFINITY)
  assert.ok(Object.is(infinite.As3, legacyShear(Number.POSITIVE_INFINITY, 0.2, from.u, from.v, to.e3)))
  assert.ok(!Number.isNaN(infinite.As3), 'inf × 0 的项必须被跳过')
})

/* ─────────────────────────── 阈值常量 ─────────────────────────── */

test('阈值常量：唯一来源与 ADR §5.1b / §5.4 的约定同值', () => {
  assert.equal(FRAME_AXIS_VERTICAL_TOLERANCE, 1e-12)
  assert.equal(ORTHOGONALITY_TOLERANCE, 1e-9)
  assert.equal(RECT_SHEAR_FACTOR, 5 / 6)
  // 这两个原先在 stress.ts 与 solver.ts 各有一份、注释写"同值"却没有断言；
  // 现在只有 geometry.ts 一个来源，测试钉住数值，防止有人改一处漏一处。
  assert.equal(PRINCIPAL_ANGLE_TOLERANCE, 1e-9)
  assert.equal(IYZ_ZERO_TOLERANCE, 1e-12)
})
