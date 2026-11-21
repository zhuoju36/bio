import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BUILTIN_SECTION_SHAPES,
  SECTION_SHAPE_KINDS,
  createBuiltinSectionShapeRegistry,
  createSectionShapeRegistry,
  isValidPrincipalAngle,
} from './section-shapes.ts'
import type { SectionShapeSpec } from './section-shapes.ts'
import { SECTION_SHAPES } from './libraries.ts'

/**
 * 截面形状族：公式手算对拍、主轴转角、注册表行为。
 *
 * 断言口径：浮点比较一律给相对容差（`close`），并在注释里写出**手算式**——
 * 只写期望数字不写来源，半年后没人能判断是公式错了还是抄错了。
 */

/** 相对误差断言：`|actual − expected| / max(|expected|, 1)` 小于容差。 */
function close(actual: number, expected: number, tolerance: number, what: string): void {
  const error = Math.abs(actual - expected) / Math.max(Math.abs(expected), 1)
  assert.ok(error <= tolerance, `${what}: 实际 ${actual}，期望 ${expected}，相对误差 ${error}`)
}

const registry = createBuiltinSectionShapeRegistry()

/** 取形状并计算；形状名写错时直接失败（避免测试在空断言上"通过"）。 */
function computed(kind: string, params: Record<string, number>, outline?: readonly (readonly [number, number])[]) {
  const spec = registry.get(kind)
  if (spec === undefined) throw new Error(`夹具错误：没有形状 ${kind}`)
  return spec.compute(params, outline === undefined ? {} : { outline })
}

/* ─────────────────────── 独立积分（验证主轴转角用） ─────────────────── */

/**
 * 用格林公式对**多个多边形并集**做独立积分，返回形心轴上的 `Iu/Iv/Iuv`。
 *
 * 这是测试里的**独立实现**：故意不调用产品代码的多边形公式，
 * 否则"主轴转角让 Iuv 归零"就成了用实现验证实现。
 */
function sectionIntegrals(
  polygons: readonly (readonly (readonly [number, number])[])[],
): { A: number; cx: number; cy: number; Iu: number; Iv: number; Iuv: number } {
  let doubleArea = 0
  let sumX = 0
  let sumY = 0
  let sumY2 = 0
  let sumX2 = 0
  let sumXY = 0
  for (const polygon of polygons) {
    for (const [index, point] of polygon.entries()) {
      const next = polygon[(index + 1) % polygon.length]!
      const cross = point[0] * next[1] - next[0] * point[1]
      doubleArea += cross
      sumX += (point[0] + next[0]) * cross
      sumY += (point[1] + next[1]) * cross
      sumY2 += (point[1] ** 2 + point[1] * next[1] + next[1] ** 2) * cross
      sumX2 += (point[0] ** 2 + point[0] * next[0] + next[0] ** 2) * cross
      sumXY +=
        (2 * point[0] * point[1] +
          point[0] * next[1] +
          next[0] * point[1] +
          2 * next[0] * next[1]) *
        cross
    }
  }
  const A = doubleArea / 2
  const cx = sumX / (6 * A)
  const cy = sumY / (6 * A)
  return {
    A,
    cx,
    cy,
    Iu: sumY2 / 12 - A * cy ** 2,
    Iv: sumX2 / 12 - A * cx ** 2,
    Iuv: sumXY / 24 - A * cx * cy,
  }
}

/**
 * 把**坐标轴**逆时针转 θ（等价于把轮廓顺时针转 θ）。
 *
 * 这正是 `principalAngle` 的约定：轴转角（见 `section-shapes.ts` 文件头）。
 * 写成"轴转"而不是"点转"，是因为写成点转就正好差一个负号，
 * 测试会得到 |Iuv| 明显不为 0——这是这条约定最容易踩的坑。
 */
function rotateAxes(
  polygons: readonly (readonly (readonly [number, number])[])[],
  theta: number,
  cx: number,
  cy: number,
): (readonly (readonly [number, number])[])[] {
  const cos = Math.cos(-theta)
  const sin = Math.sin(-theta)
  return polygons.map((polygon) =>
    polygon.map(([x, y]) => {
      const dx = x - cx
      const dy = y - cy
      return [cx + cos * dx - sin * dy, cy + sin * dx + cos * dy] as const
    }),
  )
}

/** 由若干矩形拼出 Z 形（腹板 + 上翼缘向 +x + 下翼缘向 −x）。 */
function zedOutlines(
  h: number,
  b: number,
  tw: number,
  tf: number,
): (readonly (readonly [number, number])[])[] {
  const hw = h - 2 * tf
  return [
    [
      [-tw / 2, -hw / 2],
      [tw / 2, -hw / 2],
      [tw / 2, hw / 2],
      [-tw / 2, hw / 2],
    ],
    [
      [-tw / 2, hw / 2],
      [b - tw / 2, hw / 2],
      [b - tw / 2, h / 2],
      [-tw / 2, h / 2],
    ],
    [
      [tw / 2 - b, -h / 2],
      [tw / 2, -h / 2],
      [tw / 2, -hw / 2],
      [tw / 2 - b, -hw / 2],
    ],
  ]
}

/** 角钢轮廓（原点在外角，两肢向 +x / +y 伸出）。 */
function angleOutline(a: number, b: number, t: number): readonly (readonly [number, number])[] {
  return [
    [0, 0],
    [b, 0],
    [b, t],
    [t, t],
    [t, a],
    [0, a],
  ]
}

/* ─────────────────────────── 双轴对称形状 ─────────────────────────── */

test('rect：A/Iu/Iv/J/W/As 与手算式一致', () => {
  const section = computed('rect', { b: 0.3, h: 0.6 })
  close(section.A, 0.3 * 0.6, 1e-15, 'A = b·h')
  close(section.Iu, (0.3 * 0.6 ** 3) / 12, 1e-15, 'Iu = b·h³/12')
  close(section.Iv, (0.6 * 0.3 ** 3) / 12, 1e-15, 'Iv = h·b³/12')
  // J = a·b³/3·(1 − 0.63·b/a)，a = 0.6（长边）、b = 0.3（短边）：
  // 0.6×0.3³/3 = 0.0054；0.0054×(1 − 0.63×0.5) = 0.003699
  close(section.J, 0.003699, 1e-12, 'J 矩形 Saint-Venant 首项')
  close(section.Wu ?? 0, section.Iu / 0.3, 1e-15, 'Wu = Iu/(h/2)')
  close(section.Wv ?? 0, section.Iv / 0.15, 1e-15, 'Wv = Iv/(b/2)')
  close(section.Asu ?? 0, (5 / 6) * section.A, 1e-15, 'Asu = 5/6·A')
  close(section.Asv ?? 0, (5 / 6) * section.A, 1e-15, 'Asv = 5/6·A')
})

test('rect：J 先按长边/短边排序（扁梁不能用 b·h³ 的写法）', () => {
  // 0.6 宽 × 0.3 高：如果直接把 b 当短边、h 当长边，J 会算成 0.6×0.3³... 之外的错值。
  const flat = computed('rect', { b: 0.6, h: 0.3 })
  const tall = computed('rect', { b: 0.3, h: 0.6 })
  close(flat.J, tall.J, 1e-15, '同一个矩形旋转 90° 后 J 必须相同')
  close(flat.Iu, tall.Iv, 1e-15, '旋转 90° 后 Iu/Iv 互换')
})

test('circle：A/I/J/W/As 与手算式一致', () => {
  const d = 0.5
  const section = computed('circle', { d })
  close(section.A, (Math.PI * d ** 2) / 4, 1e-15, 'A = πd²/4')
  close(section.Iu, (Math.PI * d ** 4) / 64, 1e-15, 'Iu = πd⁴/64')
  close(section.Iv, (Math.PI * d ** 4) / 64, 1e-15, 'Iv = πd⁴/64')
  close(section.J, (Math.PI * d ** 4) / 32, 1e-15, 'J = πd⁴/32 = 2I')
  close(section.Wu ?? 0, (Math.PI * d ** 3) / 32, 1e-15, 'W = πd³/32')
  close(section.Asu ?? 0, 0.9 * section.A, 1e-15, 'As = 0.9A')
})

test('ring：Φ400×12 的 A/I/J/W 与闭口薄壁公式一致', () => {
  const d = 0.4
  const t = 0.012
  const di = d - 2 * t
  const section = computed('ring', { d, t })
  close(section.A, (Math.PI * (d ** 2 - di ** 2)) / 4, 1e-15, 'A = π(d² − di²)/4')
  close(section.Iu, (Math.PI * (d ** 4 - di ** 4)) / 64, 1e-15, 'Iu = π(d⁴ − di⁴)/64')
  close(section.J, 2 * section.Iu, 1e-15, '圆管 J = 2I（极惯性矩，闭口无翘曲）')
  close(section.Wu ?? 0, section.Iu / (d / 2), 1e-15, 'W = I/(d/2)')
  close(section.Asu ?? 0, 0.5 * section.A, 1e-15, '薄壁 As ≈ A/2')
})

test('ring：壁厚超过半径时显式失败（不产出负面积）', () => {
  assert.throws(() => computed('ring', { d: 0.4, t: 0.25 }), /内径/u)
})

test('h：与旧 hSectionProperties 的三个库型号逐项对拍', () => {
  // 旧实现（本仓 `sections.ts` 改造前）的公式；新实现必须给出同样的数。
  function legacy(h: number, b: number, tw: number, tf: number) {
    const hw = h - 2 * tf
    return {
      A: 2 * b * tf + hw * tw,
      Iu: (b * h ** 3 - (b - tw) * hw ** 3) / 12,
      Iv: (2 * tf * b ** 3 + hw * tw ** 3) / 12,
      J: (2 * b * tf ** 3 + hw * tw ** 3) / 3,
    }
  }
  const cases: readonly (readonly [number, number, number, number])[] = [
    [0.2, 0.2, 0.008, 0.012],
    [0.3, 0.3, 0.01, 0.015],
    [0.294, 0.2, 0.008, 0.012],
  ]
  for (const [h, b, tw, tf] of cases) {
    const section = computed('h', { h, b, tw, tf })
    const expected = legacy(h, b, tw, tf)
    close(section.A, expected.A, 1e-15, `h(${h}) A`)
    close(section.Iu, expected.Iu, 1e-15, `h(${h}) Iu`)
    close(section.Iv, expected.Iv, 1e-15, `h(${h}) Iv`)
    close(section.J, expected.J, 1e-15, `h(${h}) J`)
    assert.ok(section.Iu > section.Iv, 'H 型钢的强轴必须是 Iu')
  }
})

test('h：不等翼缘时形心竖向偏移、Iu 用平行轴定理、Iuv 仍为 0', () => {
  const section = computed('h', { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015, bb: 0.2, tb: 0.02 })
  // A = 0.3×0.015 + 0.2×0.02 + (0.3−0.015−0.02)×0.01 = 0.0045 + 0.004 + 0.00265
  close(section.A, 0.01115, 1e-15, 'A = Σ 三块面积')
  // yc = [0.0045×0.2925 + 0.004×0.01 + 0.00265×(0.02 + 0.265/2)] / 0.01115
  //    = [0.00131625 + 0.00004 + 0.000404125] / 0.01115 = 0.157881166
  close(section.centroidOffset?.[1] ?? 0, 0.157881166 - 0.15, 1e-9, '形心高于轮廓中心')
  close(
    section.Iv,
    (0.015 * 0.3 ** 3 + 0.02 * 0.2 ** 3 + 0.265 * 0.01 ** 3) / 12,
    1e-15,
    'Iv = Σ(t·b³ + hw·tw³)/12',
  )
  // 关于竖向轴对称 → 惯性积为 0 → 不报主轴转角。
  assert.equal(section.principalAngle, undefined, '单轴对称截面的主轴不斜')
})

test('h：翼缘厚超过截面高时显式失败', () => {
  assert.throws(
    () => computed('h', { h: 0.3, b: 0.2, tw: 0.01, tf: 0.2 }),
    /腹板净高/u,
  )
})

test('box：A/Iu/Iv/J 与旧 boxSectionProperties 对拍', () => {
  function legacy(b: number, h: number, t: number) {
    const bi = b - 2 * t
    const hi = h - 2 * t
    const meanB = b - t
    const meanH = h - t
    return {
      A: b * h - bi * hi,
      Iu: (b * h ** 3 - bi * hi ** 3) / 12,
      Iv: (h * b ** 3 - hi * bi ** 3) / 12,
      J: (4 * (meanB * meanH) ** 2 * t) / (2 * (meanB + meanH)),
    }
  }
  const section = computed('box', { b: 0.2, h: 0.2, t: 0.012 })
  const expected = legacy(0.2, 0.2, 0.012)
  close(section.A, expected.A, 1e-15, 'box A')
  close(section.Iu, expected.Iu, 1e-15, 'box Iu')
  close(section.Iv, expected.Iv, 1e-15, 'box Iv')
  close(section.J, expected.J, 1e-15, 'box J')
  // A = 0.2² − 0.176² = 0.009024；I = (0.2⁴ − 0.176⁴)/12 = 5.3373952e-5
  close(section.A, 0.009024, 1e-14, '手算 A')
  close(section.Iu, 5.3373952e-5, 1e-14, '手算 Iu')
  close(section.Asu ?? 0, 2 * 0.2 * 0.012, 1e-15, 'Asu = 2·b·t（翼缘）')
  close(section.Asv ?? 0, 2 * 0.2 * 0.012, 1e-15, 'Asv = 2·h·t（腹板）')
})

test('box：壁厚大于半宽时显式失败', () => {
  assert.throws(() => computed('box', { b: 0.2, h: 0.2, t: 0.11 }), /内净尺寸/u)
})

/* ─────────────────────────── 单轴对称形状 ─────────────────────────── */

test('tee：形心位置与平行轴定理后的 Iu/Iv 与手算一致', () => {
  const bf = 0.2
  const tf = 0.015
  const h = 0.3
  const tw = 0.01
  const hw = h - tf
  const A = bf * tf + hw * tw
  const yc = (bf * tf * (h - tf / 2) + hw * tw * (hw / 2)) / A
  const section = computed('tee', { bf, tf, h, tw })

  close(section.A, A, 1e-15, 'A = bf·tf + hw·tw')
  close(yc, 0.21942307692307693, 1e-12, '手算形心（自底边）')
  close(section.centroidOffset?.[1] ?? 0, yc - h / 2, 1e-12, '形心高于轮廓中心')
  close(section.centroidOffset?.[0] ?? 0, 0, 1e-15, '关于竖向轴对称，横向无偏移')
  // Iu = Σ[自惯性矩 + 面积·(形心距)²]
  const Iu =
    (bf * tf ** 3) / 12 +
    bf * tf * (h - tf / 2 - yc) ** 2 +
    (tw * hw ** 3) / 12 +
    hw * tw * (hw / 2 - yc) ** 2
  close(section.Iu, Iu, 1e-12, 'Iu（平行轴定理）')
  close(section.Iv, (tf * bf ** 3 + hw * tw ** 3) / 12, 1e-14, 'Iv = 两矩形绕竖轴之和')
  close(section.J, (bf * tf ** 3 + hw * tw ** 3) / 3, 1e-14, '开口薄壁 J')
  close(section.Asu ?? 0, bf * tf, 1e-15, 'Asu = 翼缘面积')
  close(section.Asv ?? 0, hw * tw, 1e-15, 'Asv = 腹板面积')
  assert.equal(section.principalAngle, undefined, '单轴对称 → Iuv = 0 → 主轴不斜')
  // Wu 用的是**较远**那个纤维（形心靠近翼缘时下缘更远）。
  close(section.Wu ?? 0, section.Iu / Math.max(yc, h - yc), 1e-14, 'Wu = Iu / max(上/下缘距离)')
})

test('channel：[20a 的形心横向偏移与 Iu/Iv 与手算一致', () => {
  const h = 0.2
  const b = 0.073
  const tw = 0.007
  const tf = 0.011
  const hw = h - 2 * tf
  const A = hw * tw + 2 * b * tf
  const xc = (hw * tw * (tw / 2) + 2 * b * tf * (b / 2)) / A
  const section = computed('channel', { h, b, tw, tf })

  close(section.A, A, 1e-15, 'A = hw·tw + 2·b·tf')
  close(xc, 0.02208274895, 1e-9, '手算形心（自腹板外表面）')
  close(section.centroidOffset?.[0] ?? 0, xc - b / 2, 1e-9, '形心偏向腹板（−u）')
  close(section.centroidOffset?.[1] ?? 0, 0, 1e-15, '关于水平轴对称，竖向无偏移')
  const Iu =
    (tw * hw ** 3) / 12 + 2 * ((b * tf ** 3) / 12 + b * tf * (h / 2 - tf / 2) ** 2)
  close(section.Iu, Iu, 1e-14, 'Iu（两翼缘关于水平轴）')
  const Iv =
    (hw * tw ** 3) / 12 +
    hw * tw * (tw / 2 - xc) ** 2 +
    2 * ((tf * b ** 3) / 12 + b * tf * (b / 2 - xc) ** 2)
  close(section.Iv, Iv, 1e-12, 'Iv（移轴到形心）')
  close(section.J, (2 * b * tf ** 3 + hw * tw ** 3) / 3, 1e-14, '开口薄壁 J')
  assert.equal(section.principalAngle, undefined, '单轴对称 → 主轴不斜')
})

test('channel：翼缘厚过大时显式失败', () => {
  assert.throws(() => computed('channel', { h: 0.2, b: 0.073, tw: 0.007, tf: 0.11 }), /腹板净高/u)
})

/* ─────────────────────── 无对称轴形状（主轴斜） ─────────────────────── */

test('angle：等边 L100×10 的 A/Iu/Iv 与 45° 主轴', () => {
  const a = 0.1
  const b = 0.1
  const t = 0.01
  const section = computed('angle', { a, b, t })
  close(section.A, t * (a + b - t), 1e-15, 'A = t(a + b − t)')
  // 等边角钢关于 45° 线对称 → Iu = Iv。
  close(section.Iu, section.Iv, 1e-15, '等边角钢 Iu = Iv')
  // 形心（自外角）：xc = yc = 0.02868421… → 相对轮廓中心偏移 −0.02131579
  close(section.centroidOffset?.[0] ?? 0, -0.02131578947368421, 1e-12, '形心偏向两肢内侧')
  close(section.centroidOffset?.[1] ?? 0, -0.02131578947368421, 1e-12, '同上')
  // Iu = t·a³/3 + (b−t)·t³/3 − A·yc² = 1.80004386e-6
  close(section.Iu, 1.8000438596491236e-6, 1e-12, 'Iu（平行轴定理）')
  // 等边角钢的主轴恒为 45°；Iuv < 0（两肢在形心的异侧象限）→ +π/4。
  close(section.principalAngle ?? 0, Math.PI / 4, 1e-12, '等边角钢主轴转角 45°')
})

test('angle：不等边角钢的主轴转角让惯性积归零（独立积分验证）', () => {
  const a = 0.12
  const b = 0.08
  const t = 0.01
  const section = computed('angle', { a, b, t })
  const outline = [angleOutline(a, b, t)]
  const base = sectionIntegrals(outline)

  // 产品代码的 Iu/Iv 必须与独立积分一致（先确认两边算的是同一个截面）。
  close(base.A, section.A, 1e-12, '面积一致')
  close(base.Iu, section.Iu, 1e-12, 'Iu 与独立积分一致')
  close(base.Iv, section.Iv, 1e-12, 'Iv 与独立积分一致')
  assert.ok(Math.abs(base.Iuv) > 1e-9, '不等边角钢的惯性积必须显著不为 0')

  const angle = section.principalAngle ?? 0
  close(angle, 0.41486595459309294, 1e-9, '手算 0.5·atan2(−2Iuv, Iu−Iv)')

  // 把**坐标轴**逆时针转 principalAngle 后，惯性积必须归零。
  const rotated = sectionIntegrals(rotateAxes(outline, angle, base.cx, base.cy))
  close(rotated.Iuv, 0, 1e-9, '转轴后 Iuv ≈ 0（残差只应来自浮点）')
  assert.ok(rotated.Iu > rotated.Iv, '转轴后得到主惯性矩')
})

test('zed：Z200×70×2.5 点对称、形心在中心，但主轴斜', () => {
  const h = 0.2
  const b = 0.07
  const tw = 0.0025
  const tf = 0.0025
  const section = computed('zed', { h, b, tw, tf })
  const hw = h - 2 * tf
  const A = 2 * b * tf + hw * tw
  close(section.A, A, 1e-15, 'A = 2·b·tf + hw·tw')
  assert.equal(section.centroidOffset, undefined, '点对称 → 形心与轮廓中心重合')
  close(section.Iu, 4.957994791666668e-6, 1e-12, 'Iu（两翼缘关于水平轴 + 腹板）')
  close(section.Iv, 5.418424479166668e-7, 1e-12, 'Iv（翼缘偏心 +(b−tw)/2）')
  close(section.principalAngle ?? 0, -0.24300774453482768, 1e-9, '主轴转角约 −13.9°')
  // Iuv = b·tf·(h − tf)·(b − tw)/2 = 1.166484375e-6 > 0
})

test('zed：主轴转角让惯性积归零（独立积分验证）', () => {
  const h = 0.2
  const b = 0.07
  const tw = 0.0025
  const tf = 0.0025
  const section = computed('zed', { h, b, tw, tf })
  const outline = zedOutlines(h, b, tw, tf)
  const base = sectionIntegrals(outline)
  close(base.A, section.A, 1e-12, '面积一致')
  close(base.Iu, section.Iu, 1e-12, 'Iu 与独立积分一致')
  close(base.Iv, section.Iv, 1e-12, 'Iv 与独立积分一致')
  close(base.Iuv, 1.166484375000002e-6, 1e-12, 'Iuv 与手算一致')

  const angle = section.principalAngle ?? 0
  const rotated = sectionIntegrals(rotateAxes(outline, angle, base.cx, base.cy))
  close(rotated.Iuv, 0, 1e-9, '转轴后 Iuv ≈ 0')
})

test('对称形状的 principalAngle 一律为 0 或缺省（不会被浮点噪声放大成 90°）', () => {
  for (const [kind, params] of [
    ['rect', { b: 0.3, h: 0.6 }],
    ['circle', { d: 0.5 }],
    ['ring', { d: 0.4, t: 0.012 }],
    ['h', { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 }],
    ['box', { b: 0.2, h: 0.2, t: 0.012 }],
    ['tee', { bf: 0.2, tf: 0.015, h: 0.3, tw: 0.01 }],
    ['channel', { h: 0.2, b: 0.073, tw: 0.007, tf: 0.011 }],
  ] as const) {
    const section = computed(kind, params)
    assert.ok(
      section.principalAngle === undefined || section.principalAngle === 0,
      `${kind} 是对称截面，主轴转角必须是 0 或缺省，实际 ${String(section.principalAngle)}`,
    )
  }
})

/* ─────────────────────────── 多边形 ─────────────────────────── */

test('polygon：矩形轮廓复现 rect 的 A/Iu/Iv/W（格林公式精确积分）', () => {
  const outline = [
    [0, 0],
    [0.3, 0],
    [0.3, 0.6],
    [0, 0.6],
  ] as const
  const section = computed('polygon', {}, outline)
  close(section.A, 0.18, 1e-14, 'A = 0.3×0.6')
  close(section.Iu, 0.0054, 1e-14, 'Iu = 0.3×0.6³/12')
  close(section.Iv, 0.00135, 1e-14, 'Iv = 0.6×0.3³/12')
  close(section.Wu ?? 0, 0.018, 1e-14, 'Wu = Iu/(h/2)')
  close(section.Wv ?? 0, 0.009, 1e-14, 'Wv = Iv/(b/2)')
  // 矩形是双轴对称：形心在包围盒中心，主轴不斜。
  assert.equal(section.centroidOffset, undefined)
  assert.equal(section.principalAngle, 0)
  // 实心近似 J = A⁴/(40·(Iu+Iv)) = 0.18⁴/(40×0.00675)
  close(section.J, 0.003888, 1e-12, '实心多边形 J 近似')
})

test('polygon：顺时针点序与逆时针等价（先反向再积分）', () => {
  const ccw = [
    [0, 0],
    [0.3, 0],
    [0.3, 0.6],
    [0, 0.6],
  ] as const
  const cw = [...ccw].reverse()
  const a = computed('polygon', {}, ccw)
  const b = computed('polygon', {}, cw)
  close(b.A, a.A, 1e-15, '面积与点序无关')
  close(b.Iu, a.Iu, 1e-15, 'Iu 与点序无关')
  close(b.Iv, a.Iv, 1e-15, 'Iv 与点序无关')
})

test('polygon：给出壁厚 t 时按闭口薄壁 J 计算，并可据此表达空心截面', () => {
  const outline = [
    [0, 0],
    [0.3, 0],
    [0.3, 0.6],
    [0, 0.6],
  ] as const
  const section = computed('polygon', { t: 0.01 }, outline)
  // J = 4·A²·t/s = 4×0.18²×0.01/1.8 = 7.2e-4
  close(section.J, 4 * 0.18 ** 2 * 0.01 / 1.8, 1e-14, '闭口薄壁 J')
})

test('polygon：轮廓缺失/点太少/退化时显式失败', () => {
  assert.throws(() => computed('polygon', {}), /至少 3 个轮廓点/u)
  assert.throws(
    () => computed('polygon', {}, [[0, 0], [1, 0]]),
    /至少 3 个轮廓点/u,
  )
  assert.throws(
    () => computed('polygon', {}, [[0, 0], [1, 0], [2, 0]]),
    /面积为 0/u,
  )
  assert.throws(
    () => computed('polygon', {}, [[0, 0], [1, 0], [0, Number.NaN]]),
    /有限数值/u,
  )
})

/* ─────────────────────────── 注册表 ─────────────────────────── */

test('注册表：内置十个形状、list 按登记顺序、get/has 行为一致', () => {
  assert.deepEqual(
    registry.list().map((spec) => spec.kind),
    ['rect', 'circle', 'ring', 'h', 'box', 'tee', 'channel', 'angle', 'zed', 'polygon'],
  )
  assert.deepEqual(
    BUILTIN_SECTION_SHAPES.map((spec) => spec.kind),
    registry.list().map((spec) => spec.kind),
  )
  // 运行时清单与注册表必须逐项一致：库导入按清单拦形状，派生按注册表找公式，
  // 两边不在同一集合里就会出现"清单里有、公式没有"的缺口。
  assert.deepEqual([...SECTION_SHAPE_KINDS], registry.list().map((spec) => spec.kind))
  assert.deepEqual([...SECTION_SHAPES], [...SECTION_SHAPE_KINDS])
  assert.equal(registry.has('tee'), true)
  assert.equal(registry.has('T'), false, '旧的 T 拼写必须不再被识别')
  assert.equal(registry.get('T'), undefined)
  assert.equal(registry.get('nope'), undefined)
})

test('注册表：重名抛错、注销后消失、旧句柄不会删掉新登记的同名形状', () => {
  const custom = createSectionShapeRegistry()
  const spec: SectionShapeSpec = {
    kind: 'rect',
    label: '自定义矩形',
    params: {},
    compute: () => ({ A: 1, Iu: 1, Iv: 1, J: 1 }),
  }
  const first = custom.register(spec)
  assert.equal(custom.has('rect'), true)
  assert.throws(() => custom.register(spec), /截面形状已登记/u)

  first.dispose()
  assert.equal(custom.has('rect'), false)
  // 重新登记后，旧句柄再释放一次不得把新的删掉（createDisposable 幂等 + 身份比较）。
  custom.register(spec)
  first.dispose()
  assert.equal(custom.has('rect'), true, '旧句柄只应删除它自己登记的那一份')
})

test('注册表：不合契约的形状在登记时显式失败', () => {
  const custom = createSectionShapeRegistry()
  assert.throws(
    () => custom.register({ kind: 'rect', label: '', params: {}, compute: () => ({ A: 1, Iu: 1, Iv: 1, J: 1 }) }),
    /label 必须是非空字符串/u,
  )
  assert.throws(
    () =>
      custom.register({
        kind: 'rect',
        label: 'x',
        params: { b: { label: '宽', unit: 'mm', required: true, description: 'x' } },
        compute: () => ({ A: 1, Iu: 1, Iv: 1, J: 1 }),
      }),
    /unit 必须是 m 或 rad/u,
  )
  assert.throws(
    () => custom.register({ kind: 'rect', label: 'x', params: {} } as unknown as SectionShapeSpec),
    /compute 必须是函数/u,
  )
})

test('compute：缺参数/非正参数一律抛错（消息点名参数与单位）', () => {
  for (const spec of BUILTIN_SECTION_SHAPES) {
    assert.throws(
      () => spec.compute({}),
      /缺失或不是正的有限数|至少 3 个轮廓点/u,
      `${spec.kind} 缺参数时必须显式失败`,
    )
  }
  assert.throws(() => computed('rect', { b: 0.3, h: -0.6 }), /params\.h（高）/u)
  assert.throws(() => computed('circle', { d: Number.NaN }), /直径/u)
})

test('principalAngle 合法区间：(−π/2, π/2]', () => {
  assert.equal(isValidPrincipalAngle(0), true)
  assert.equal(isValidPrincipalAngle(Math.PI / 2), true)
  assert.equal(isValidPrincipalAngle(-Math.PI / 2), false, '左端点不合法（区间半开）')
  assert.equal(isValidPrincipalAngle(Math.PI / 2 + 1e-9), false)
  assert.equal(isValidPrincipalAngle(Number.NaN), false)
  assert.equal(isValidPrincipalAngle(Number.POSITIVE_INFINITY), false)
  assert.equal(isValidPrincipalAngle('0.5'), false)
})

test('形状参数元数据完整：每个内置形状的必填参数都有中文名与描述', () => {
  for (const spec of BUILTIN_SECTION_SHAPES) {
    assert.ok(spec.label.length > 0, `${spec.kind} 缺显示名`)
    for (const [key, meta] of Object.entries(spec.params)) {
      assert.ok(meta.label.length > 0, `${spec.kind}.${key} 缺参数名`)
      assert.ok(meta.description.length > 0, `${spec.kind}.${key} 缺说明`)
      assert.ok(meta.unit === 'm' || meta.unit === 'rad', `${spec.kind}.${key} 单位非法`)
    }
  }
})
