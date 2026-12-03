import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BUILTIN_SECTION_SHAPES,
  SECTION_SHAPE_KINDS,
  SINGLE_MATERIAL_SECTION_SHAPES,
  createBuiltinSectionShapeRegistry,
  createSectionShapeRegistry,
  isValidPrincipalAngle,
  plasticModulusBySlices,
} from './section-shapes.ts'
import type { SectionParamUnit, SectionShapeSpec } from './section-shapes.ts'
import type { CompositePart, MaterialDef } from './document.ts'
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

/**
 * **纯相对**误差断言。
 *
 * 不用上面的 `close`：它把分母兜到 1，而截面特性常小于 1（`I` 是 1e-3 量级），
 * 那会把 "相对 1e-12" 悄悄放松成 "绝对 1e-12"（相当于相对 1e-9）。
 * 换算截面的不变式（以及塑性模量的小量）必须按真正的相对误差断言。
 */
function relative(actual: number, expected: number, tolerance: number, what: string): void {
  const error = Math.abs(actual - expected) / Math.abs(expected)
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

test('polygon：自交/重复顶点显式失败；首尾闭合点先去重', () => {
  // 8 字形：两条非相邻边在中心交叉，格林公式会把重叠区域按代数重数计入。
  assert.throws(
    () => computed('polygon', {}, [[0, 0], [1, 1], [1, 0], [0, 1]]),
    /自交|相交/u,
  )
  // 非相邻顶点重合（第 4 点回到第 2 点）：与自交同样没有唯一的截面定义。
  assert.throws(
    () => computed('polygon', {}, [[0, 0], [1, 0], [1, 1], [1, 0]]),
    /自交|重复点/u,
  )
  // 首尾重复只是闭合标记，不是自交：去重后按三角形正常计算。
  const closed = computed('polygon', {}, [[0, 0], [1, 0], [1, 1], [0, 0]])
  const open = computed('polygon', {}, [[0, 0], [1, 0], [1, 1]])
  close(closed.A, open.A, 1e-15, '重复闭合点不影响面积')
  close(closed.Iu, open.Iu, 1e-15, '重复闭合点不影响惯性矩')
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

/* ─────────────────── 塑性截面模量 Wpl（几何量） ─────────────────── */

/**
 * 轴对齐矩形（米），测试侧**精确**积分的输入。
 *
 * 与产品代码的切片法独立：这里按矩形并集的宽度分段点做解析积分
 * `∫|t − t_pna| dA`，不采样、不切片，用来验证 2000 条切片的数值结果。
 */
interface TestBand {
  readonly x0: number
  readonly x1: number
  readonly y0: number
  readonly y1: number
}

/**
 * 测试侧**精确**参考：轴对齐矩形并集的塑性截面模量。
 *
 * - `axis = 'u'`：沿 y 积分（`WplU = ∫|y − y_pna| dA`），`'v'` 沿 x；
 * - 先按所有矩形边把切片轴分段，段内宽度为常数，累积面积求 `t_pna`；
 * - 再对每个矩形解析积分 `∫|t − pna| dt`（在 pna 处拆成两段抛物线）。
 *
 * 这是**独立实现**：故意不调用产品代码的切片积分器，否则就成了"用实现验证实现"。
 */
function bandUnionWpl(
  bands: readonly TestBand[],
  axis: 'u' | 'v',
): { readonly area: number; readonly pna: number; readonly Wpl: number } {
  const lowerOf = (band: TestBand): number => (axis === 'u' ? band.y0 : band.x0)
  const upperOf = (band: TestBand): number => (axis === 'u' ? band.y1 : band.x1)
  const thicknessOf = (band: TestBand): number => (axis === 'u' ? band.x1 - band.x0 : band.y1 - band.y0)

  const edges = [...new Set(bands.flatMap((band) => [lowerOf(band), upperOf(band)]))].sort(
    (left, right) => left - right,
  )
  const intervals: { readonly lower: number; readonly upper: number; readonly width: number }[] = []
  let area = 0
  for (let index = 0; index + 1 < edges.length; index++) {
    const lower = edges[index]!
    const upper = edges[index + 1]!
    const midpoint = (lower + upper) / 2
    let width = 0
    for (const band of bands) {
      if (midpoint > lowerOf(band) && midpoint < upperOf(band)) width += thicknessOf(band)
    }
    intervals.push({ lower, upper, width })
    area += width * (upper - lower)
  }

  const half = area / 2
  let cumulative = 0
  let pna = edges[edges.length - 1]!
  for (const interval of intervals) {
    const intervalArea = interval.width * (interval.upper - interval.lower)
    if (cumulative + intervalArea >= half) {
      pna =
        interval.width > 0
          ? interval.lower + (half - cumulative) / interval.width
          : interval.lower
      break
    }
    cumulative += intervalArea
  }

  let Wpl = 0
  for (const band of bands) {
    const lower = lowerOf(band)
    const upper = upperOf(band)
    const width = thicknessOf(band)
    const halfSquare = (upper ** 2 - lower ** 2) / 2
    if (pna <= lower) {
      Wpl += width * (halfSquare - pna * (upper - lower))
    } else if (pna >= upper) {
      Wpl += width * (pna * (upper - lower) - halfSquare)
    } else {
      Wpl += width * (((pna - lower) ** 2) / 2 + ((upper - pna) ** 2) / 2)
    }
  }
  return { area, pna, Wpl }
}

/** 塑性模量测试用几何；`bands` 是该形状公式采用的**同一套**矩形分解。 */
interface PlasticBandCase {
  readonly label: string
  readonly kind: string
  readonly params: Record<string, number>
  readonly bands: readonly TestBand[]
}

const PLASTIC_BAND_CASES: readonly PlasticBandCase[] = [
  {
    label: 'HW300×300（等翼缘）',
    kind: 'h',
    params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
    bands: [
      { x0: -0.15, x1: 0.15, y0: 0.285, y1: 0.3 },
      { x0: -0.15, x1: 0.15, y0: 0, y1: 0.015 },
      { x0: -0.005, x1: 0.005, y0: 0.015, y1: 0.285 },
    ],
  },
  {
    label: 'H300×300 不等翼缘',
    kind: 'h',
    params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015, bb: 0.2, tb: 0.02 },
    bands: [
      { x0: -0.15, x1: 0.15, y0: 0.285, y1: 0.3 },
      { x0: -0.1, x1: 0.1, y0: 0, y1: 0.02 },
      { x0: -0.005, x1: 0.005, y0: 0.02, y1: 0.285 },
    ],
  },
  {
    label: 'T200×300',
    kind: 'tee',
    params: { bf: 0.2, tf: 0.015, h: 0.3, tw: 0.01 },
    bands: [
      { x0: -0.1, x1: 0.1, y0: 0.285, y1: 0.3 },
      { x0: -0.005, x1: 0.005, y0: 0, y1: 0.285 },
    ],
  },
  {
    label: 'C200×73',
    kind: 'channel',
    params: { h: 0.2, b: 0.073, tw: 0.007, tf: 0.011 },
    bands: [
      { x0: 0, x1: 0.073, y0: 0, y1: 0.011 },
      { x0: 0, x1: 0.073, y0: 0.189, y1: 0.2 },
      { x0: 0, x1: 0.007, y0: 0.011, y1: 0.189 },
    ],
  },
  {
    label: 'L100×100×10',
    kind: 'angle',
    params: { a: 0.1, b: 0.1, t: 0.01 },
    bands: [
      { x0: 0, x1: 0.1, y0: 0, y1: 0.01 },
      { x0: 0, x1: 0.01, y0: 0.01, y1: 0.1 },
    ],
  },
  {
    label: 'L120×80×10',
    kind: 'angle',
    params: { a: 0.12, b: 0.08, t: 0.01 },
    bands: [
      { x0: 0, x1: 0.08, y0: 0, y1: 0.01 },
      { x0: 0, x1: 0.01, y0: 0.01, y1: 0.12 },
    ],
  },
  {
    label: 'Z200×70×2.5',
    kind: 'zed',
    params: { h: 0.2, b: 0.07, tw: 0.0025, tf: 0.0025 },
    bands: [
      { x0: -0.00125, x1: 0.00125, y0: -0.0975, y1: 0.0975 },
      { x0: -0.00125, x1: 0.06875, y0: 0.0975, y1: 0.1 },
      { x0: -0.06875, x1: 0.00125, y0: -0.1, y1: -0.0975 },
    ],
  },
]

test('Wpl：矩形 WplU = b·h²/4、WplV = h·b²/4（解析对拍 < 1e-12）', () => {
  const b = 0.3
  const h = 0.6
  const section = computed('rect', { b, h })
  relative(section.WplU ?? Number.NaN, (b * h ** 2) / 4, 1e-12, 'WplU = b·h²/4')
  relative(section.WplV ?? Number.NaN, (h * b ** 2) / 4, 1e-12, 'WplV = h·b²/4')
})

test('Wpl：矩形旋转 90° 后 WplU/WplV 互换，形状系数恒 1.5', () => {
  const flat = computed('rect', { b: 0.3, h: 0.6 })
  const tall = computed('rect', { b: 0.6, h: 0.3 })
  relative(flat.WplU ?? Number.NaN, tall.WplV ?? Number.NaN, 1e-15, '旋转后 WplU ↔ WplV')
  relative(flat.WplV ?? Number.NaN, tall.WplU ?? Number.NaN, 1e-15, '旋转后 WplV ↔ WplU')
  // 矩形（正方形也一样）的形状系数与尺寸、方向无关，恒为 1.5：
  //   Wpl/W = (b·h²/4)/(b·h²/6) = 1.5。
  for (const section of [flat, tall, computed('rect', { b: 0.3, h: 0.3 })]) {
    relative((section.WplU ?? Number.NaN) / (section.Wu ?? Number.NaN), 1.5, 1e-14, '形状系数')
    relative((section.WplV ?? Number.NaN) / (section.Wv ?? Number.NaN), 1.5, 1e-14, '形状系数')
  }
})

test('Wpl：圆 Wpl = d³/6，形状系数 = 16/(3π) ≈ 1.6977', () => {
  const d = 0.5
  const section = computed('circle', { d })
  relative(section.WplU ?? Number.NaN, d ** 3 / 6, 1e-14, 'WplU = d³/6')
  relative(section.WplV ?? Number.NaN, d ** 3 / 6, 1e-14, 'WplV = d³/6')
  relative(
    (section.WplU ?? Number.NaN) / (section.Wu ?? Number.NaN),
    16 / (3 * Math.PI),
    1e-14,
    '形状系数 = (d³/6)/(πd³/32) = 16/(3π)',
  )
})

test('Wpl：圆环 Wpl = (do³ − di³)/6，薄壁形状系数趋近 4/π ≈ 1.273', () => {
  const d = 0.4
  const t = 0.012
  const di = d - 2 * t
  const section = computed('ring', { d, t })
  relative(section.WplU ?? Number.NaN, (d ** 3 - di ** 3) / 6, 1e-14, 'WplU')
  relative(section.WplV ?? Number.NaN, (d ** 3 - di ** 3) / 6, 1e-14, 'WplV')
  // di = 0 时退化为实心圆：Wpl = d³/6（与 circle 的口径一致）。
  const solidRing = computed('ring', { d, t: d / 2 })
  const solidCircle = computed('circle', { d })
  relative(solidRing.WplU ?? Number.NaN, solidCircle.WplU ?? Number.NaN, 1e-14, 'di=0 退化为实心圆')
  // 薄壁极限：Wpl = (d³ − (d−2t)³)/6 ≈ d²·t，W = I/(d/2) ≈ π·d²·t/4，
  // 比值 → 4/π；t 越小越接近，且必然小于实心圆的 1.6977。
  const thin = computed('ring', { d, t: 0.002 })
  const thinFactor = (thin.WplU ?? Number.NaN) / (thin.Wu ?? Number.NaN)
  relative(thinFactor, 4 / Math.PI, 0.01, '薄壁圆管形状系数 → 4/π')
  assert.ok(thinFactor < 16 / (3 * Math.PI), '薄壁圆管的形状系数应小于实心圆')
  assert.ok(section.WplU! < solidCircle.WplU!, '同外径下圆环的 Wpl 必须小于实心圆')
})

test('Wpl：箱形 WplU = [b·h² − bi·hi²]/4、WplV = [h·b² − hi·bi²]/4', () => {
  const b = 0.3
  const h = 0.4
  const t = 0.012
  const innerB = b - 2 * t
  const innerH = h - 2 * t
  const section = computed('box', { b, h, t })
  relative(
    section.WplU ?? Number.NaN,
    (b * h ** 2 - innerB * innerH ** 2) / 4,
    1e-14,
    'WplU',
  )
  relative(
    section.WplV ?? Number.NaN,
    (h * b ** 2 - innerH * innerB ** 2) / 4,
    1e-14,
    'WplV',
  )
  const factorU = (section.WplU ?? Number.NaN) / (section.Wu ?? Number.NaN)
  const factorV = (section.WplV ?? Number.NaN) / (section.Wv ?? Number.NaN)
  // 闭口箱形的形状系数介于薄壁（≈1.1）与实心矩形（1.5）之间。
  assert.ok(factorU > 1.1 && factorU < 1.3, `箱形形状系数 WplU/Wu=${factorU.toFixed(4)}`)
  assert.ok(factorV > 1.1 && factorV < 1.3, `箱形形状系数 WplV/Wv=${factorV.toFixed(4)}`)
})

test('Wpl：HW300×300 与解析式 b·tf(h−tf) + tw·hw²/4 对拍（< 1e-12）', () => {
  const h = 0.3
  const b = 0.3
  const tw = 0.01
  const tf = 0.015
  const hw = h - 2 * tf
  const section = computed('h', { h, b, tw, tf })
  // 双轴对称：PNA 在 h/2。WplU = 2·[b·tf·(h−tf)/2 + tw·(hw/2)²/2]
  //                     = b·tf·(h−tf) + tw·hw²/4。
  relative(section.WplU ?? Number.NaN, b * tf * (h - tf) + (tw * hw ** 2) / 4, 1e-12, 'WplU')
  // 弱轴：PNA 在竖轴，两块翼缘 + 腹板。
  relative(
    section.WplV ?? Number.NaN,
    (tf * b ** 2) / 2 + (hw * tw ** 2) / 4,
    1e-12,
    'WplV',
  )
  // 工字钢强轴形状系数典型值 1.05–1.20（HW300×300 为 1.102）。
  const factorU = (section.WplU ?? Number.NaN) / (section.Wu ?? Number.NaN)
  assert.ok(factorU > 1.05 && factorU < 1.2, `工字钢形状系数 WplU/Wu=${factorU.toFixed(4)}`)
})

test('Wpl：h/tee/channel/angle/zed 的数值积分与测试侧精确矩形并集积分一致（< 1e-9）', () => {
  for (const testCase of PLASTIC_BAND_CASES) {
    const section = computed(testCase.kind, testCase.params)
    const u = bandUnionWpl(testCase.bands, 'u')
    const v = bandUnionWpl(testCase.bands, 'v')
    // 先确认两边算的是同一个截面（面积），再比 Wpl。
    relative(section.A, u.area, 1e-9, `${testCase.label} 面积`)
    relative(section.WplU ?? Number.NaN, u.Wpl, 1e-9, `${testCase.label} WplU`)
    relative(section.WplV ?? Number.NaN, v.Wpl, 1e-9, `${testCase.label} WplV`)
  }
})

test('Wpl：非对称截面的 PNA 不在形心（tee/angle 的精确参考点明确偏位）', () => {
  // tee：翼缘面积 0.003 > 半面积 0.002925 → PNA 落在翼缘内（y≈0.285375），
  // 形心在 y≈0.2194；若误用形心当 PNA，Wpl 会明显偏大。
  const teeCase = PLASTIC_BAND_CASES.find((testCase) => testCase.kind === 'tee')!
  const teePna = bandUnionWpl(teeCase.bands, 'u').pna
  const tee = computed('tee', teeCase.params)
  const teeCentroidY = tee.centroidOffset![1] + 0.15
  assert.ok(teePna > teeCentroidY + 0.05, 'T 形绕强轴的 PNA 应在形心之上（翼缘侧）')
  // angle：两条轴都不对称，PNA 明显偏离形心。
  const angleCase = PLASTIC_BAND_CASES.find((testCase) => testCase.label === 'L120×80×10')!
  const angle = computed('angle', angleCase.params)
  const pnaU = bandUnionWpl(angleCase.bands, 'u').pna
  const pnaV = bandUnionWpl(angleCase.bands, 'v').pna
  const centroidY = (angle.centroidOffset?.[1] ?? 0) + 0.12 / 2
  const centroidX = (angle.centroidOffset?.[0] ?? 0) + 0.08 / 2
  assert.ok(Math.abs(pnaU - centroidY) > 0.01, '角钢绕 u 轴的 PNA 不应与形心重合')
  assert.ok(Math.abs(pnaV - centroidX) > 0.005, '角钢绕 v 轴的 PNA 不应与形心重合')
})

test('Wpl 数值积分器：矩形（200 条切片）与解析 b·h²/4 一致（< 1e-12）', () => {
  const result = plasticModulusBySlices(
    (y) => (y > -0.3 && y < 0.3 ? 0.3 : 0),
    [-0.3, 0.3],
    200,
  )
  relative(result.plasticModulus, 0.027, 1e-12, '200 条切片积出的 Wpl')
  relative(result.area, 0.18, 1e-12, '切片面积 = b·h')
  assert.ok(
    Math.abs(result.plasticNeutralAxis) < 1e-12,
    `矩形 PNA 应在中心，实际 ${result.plasticNeutralAxis}`,
  )
})

test('Wpl 数值积分器：圆的解析宽度在 800 条切片下绝对误差 < 1e-6', () => {
  // 这是一条**绝对**误差断言（`close` 的分母兜到 1），因为圆边界的 √ 端部
  // 让中点法只有 O(N^-3/2) 收敛；相对误差在 800 条时约 3.3e-5（见下一条收敛用例）。
  // 生产代码对圆/圆环走闭式，本条只用于验证积分器本身。
  const d = 0.5
  const radius = d / 2
  const result = plasticModulusBySlices(
    (y) => (Math.abs(y) < radius ? 2 * Math.sqrt(radius ** 2 - y ** 2) : 0),
    [-radius, radius],
    800,
  )
  close(result.plasticModulus, d ** 3 / 6, 1e-6, '800 条切片积出的 Wpl')
  close(result.area, (Math.PI * d ** 2) / 4, 1e-5, '切片面积 = πd²/4')
})

test('Wpl 数值积分器：16000 条切片时圆相对误差 < 1e-6，且误差按 O(N^-3/2) 收敛', () => {
  const d = 0.5
  const radius = d / 2
  const exact = d ** 3 / 6
  const widthAt = (y: number): number =>
    Math.abs(y) < radius ? 2 * Math.sqrt(radius ** 2 - y ** 2) : 0
  const coarse = plasticModulusBySlices(widthAt, [-radius, radius], 2000)
  const fine = plasticModulusBySlices(widthAt, [-radius, radius], 16000)
  relative(fine.plasticModulus, exact, 1e-6, '16000 条切片的相对误差')
  // 切片数 ×8，误差应约缩小 8^{3/2} ≈ 22.6 倍；只断言 > 10 倍以留浮点余量。
  const coarseError = Math.abs(coarse.plasticModulus - exact)
  const fineError = Math.abs(fine.plasticModulus - exact)
  assert.ok(
    coarseError / fineError > 10,
    `误差收敛太慢：2000 条 ${coarseError.toExponential(3)} → 16000 条 ${fineError.toExponential(3)}`,
  )
})

test('Wpl：多边形矩形轮廓复现解析 Wpl（扫描线数值积分，< 1e-12）', () => {
  const outline = [
    [0, 0],
    [0.3, 0],
    [0.3, 0.6],
    [0, 0.6],
  ] as const
  const section = computed('polygon', {}, outline)
  relative(section.WplU ?? Number.NaN, 0.027, 1e-12, 'WplU = b·h²/4')
  relative(section.WplV ?? Number.NaN, 0.0135, 1e-12, 'WplV = h·b²/4')
})

test('Wpl：L 形非凸多边形的形状系数在 (1,2)，且平移轮廓不改变 Wpl', () => {
  const outline = [
    [0, 0],
    [0.3, 0],
    [0.3, 0.1],
    [0.1, 0.1],
    [0.1, 0.4],
    [0, 0.4],
  ] as const
  const shifted = outline.map(([x, y]) => [x + 1.7, y - 0.9] as const)
  const section = computed('polygon', {}, outline)
  const moved = computed('polygon', {}, shifted)
  // Wpl 是几何量：整体平移不改变 |t − t_pna| 的积分。
  relative(section.WplU ?? Number.NaN, moved.WplU ?? Number.NaN, 1e-12, '平移后 WplU 不变')
  relative(section.WplV ?? Number.NaN, moved.WplV ?? Number.NaN, 1e-12, '平移后 WplV 不变')
  const factorU = (section.WplU ?? Number.NaN) / (section.Wu ?? Number.NaN)
  const factorV = (section.WplV ?? Number.NaN) / (section.Wv ?? Number.NaN)
  assert.ok(factorU > 1 && factorU < 2, `L 形 WplU/Wu=${factorU.toFixed(4)}`)
  assert.ok(factorV > 1 && factorV < 2, `L 形 WplV/Wv=${factorV.toFixed(4)}`)
})

test('Wpl：全部单材料形状的形状系数 1 < Wpl/W < 2（≤1 或 >2 说明公式/积分错了）', () => {
  const fixtures: readonly {
    readonly kind: string
    readonly params: Record<string, number>
    readonly outline?: readonly (readonly [number, number])[]
  }[] = [
    { kind: 'rect', params: { b: 0.3, h: 0.6 } },
    { kind: 'circle', params: { d: 0.5 } },
    { kind: 'ring', params: { d: 0.4, t: 0.012 } },
    { kind: 'box', params: { b: 0.3, h: 0.4, t: 0.012 } },
    { kind: 'h', params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 } },
    { kind: 'h', params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015, bb: 0.2, tb: 0.02 } },
    { kind: 'tee', params: { bf: 0.2, tf: 0.015, h: 0.3, tw: 0.01 } },
    { kind: 'channel', params: { h: 0.2, b: 0.073, tw: 0.007, tf: 0.011 } },
    { kind: 'angle', params: { a: 0.1, b: 0.1, t: 0.01 } },
    { kind: 'angle', params: { a: 0.12, b: 0.08, t: 0.01 } },
    { kind: 'zed', params: { h: 0.2, b: 0.07, tw: 0.0025, tf: 0.0025 } },
    {
      kind: 'polygon',
      params: {},
      outline: [
        [0, 0],
        [0.3, 0],
        [0.3, 0.1],
        [0.1, 0.1],
        [0.1, 0.4],
        [0, 0.4],
      ],
    },
  ]
  for (const fixture of fixtures) {
    const section = computed(fixture.kind, fixture.params, fixture.outline)
    const factorU = (section.WplU ?? Number.NaN) / (section.Wu ?? Number.NaN)
    const factorV = (section.WplV ?? Number.NaN) / (section.Wv ?? Number.NaN)
    assert.ok(
      Number.isFinite(factorU) && factorU > 1 && factorU < 2,
      `${fixture.kind} 的 WplU/Wu=${factorU} 必须落在 (1, 2)`,
    )
    assert.ok(
      Number.isFinite(factorV) && factorV > 1 && factorV < 2,
      `${fixture.kind} 的 WplV/Wv=${factorV} 必须落在 (1, 2)`,
    )
  }
})

test('Wpl：HW300×300 与 GB/T 11263-2017 规格表对拍（含圆角，表值需可核对）', () => {
  // GB/T 11263-2017 的 HW300×300（300×300×10×15，r=18）表值：
  //   A = 1.198e-2 m²、Iu = 2.04e-4 m⁴（含圆角；与 bio-plugin-library-cn 的既有
  //   回归用例用同一组表值）。表里通常只列弹性模量 Wx = Iu/(h/2) = 1.36e-3 m³。
  //
  // 名义尺寸（忽略圆角）的塑性模量是精确闭式：
  //   Wpl = b·tf·(h−tf) + tw·hw²/4 = 0.3×0.015×0.285 + 0.01×0.27²/4 = 1.46475e-3 m³，
  // 形状系数 Wpl/Wx = 1.077，落在轧制 I 形钢的常见区间 1.05–1.15。
  //
  // ⚠️ 任务书里"GB 表 W_plx ≈ 2.24e-3 m³"与这组数据**不自洽**，故不能直接断言：
  //   - 2.24e-3 是表值 Wx 的 1.65 倍。HW300×300 的翼缘占面积 77%
  //     （9000/11700 mm²），形状系数由名义尺寸精确给出 1.102，含圆角也只是 1.10 量级；
  //   - 圆角加在翼缘与腹板交界、紧贴塑性中性轴，对**绕强轴的 Wpl** 几乎没有贡献
  //     （对 A/Iu 才有 2%–3% 的贡献）。所以"含圆角"解释不了 50% 的差；
  //   - 2.24e-3 反而接近 HW350×350 的**弹性** Wx（≈2.26e-3），应是串了型号/列。
  // 因此这里按可核对的 GB 表 A/Iu 做对拍，并锁住形状系数区间。
  const h = 0.3
  const b = 0.3
  const tw = 0.01
  const tf = 0.015
  const hw = h - 2 * tf
  const section = computed('h', { h, b, tw, tf })
  // 名义闭式（忽略圆角）：WplU = b·tf·(h−tf) + tw·hw²/4。
  const nominalWpl = b * tf * (h - tf) + (tw * hw ** 2) / 4
  relative(section.WplU ?? Number.NaN, nominalWpl, 1e-12, '名义 WplU = b·tf(h−tf) + tw·hw²/4')

  const tableA = 1.198e-2
  const tableIu = 2.04e-4
  const tableWx = tableIu / (h / 2)
  // 名义值与表值的差只来自圆角：A/Iu 按既有回归口径偏小 2%–3%（保守）。
  assert.ok(Math.abs(section.A - tableA) / tableA < 0.03, `A 与表值偏差 ${section.A} vs ${tableA}`)
  assert.ok(Math.abs(section.Iu - tableIu) / tableIu < 0.03, `Iu 与表值偏差 ${section.Iu} vs ${tableIu}`)
  // 由**可核对的 GB 表 Iu** 推弹性 Wx，再锁形状系数区间：
  // 轧制 I 形钢的 Wpl/Wx 典型 1.05–1.15；HW300×300 的名义值给出 1.077。
  const factorFromTable = (section.WplU ?? Number.NaN) / tableWx
  assert.ok(
    factorFromTable > 1.05 && factorFromTable < 1.15,
    `Wpl/Wx_GB=${factorFromTable.toFixed(4)} 应落在 I 形钢常见 1.05–1.15`,
  )

  // 圆角对 Wpl 的贡献上界：圆角总面积 4·(1−π/4)·r² = 278 mm²，全部位于
  // 距中和轴 ≤ tf = 15 mm 的范围内 → 最多使 Wpl 增加 278 mm² × 15 mm
  // = 4.17e-6 m³，占 Wpl 的 0.28%。所以**含圆角的表值最多比名义值高 <1%**
  // （这与此前 A/Iu 的 2%–3% 偏差不是一回事，切勿把 A/Iu 的比例套到 Wpl 上）。
  const filletArea = 4 * (1 - Math.PI / 4) * 0.018 ** 2
  const filletUpperBound = filletArea * tf
  assert.ok(
    filletUpperBound / nominalWpl < 0.01,
    `圆角对 Wpl 的上界占比 ${((filletUpperBound / nominalWpl) * 100).toFixed(2)}% 应 < 1%`,
  )
})

/* ─────────────────────── 复合截面（换算截面） ─────────────────────── */

/** 材料夹具：CFST 的钢与混凝土（E 取常用值，量级与规范表一致）。 */
const C40: MaterialDef = { id: 1, name: 'C40', kind: 'concrete', E: 3.25e10 }
const Q355: MaterialDef = { id: 2, name: 'Q355', kind: 'steel', E: 2.06e11 }
const MATERIALS = new Map<number, MaterialDef>([
  [C40.id, C40],
  [Q355.id, Q355],
])

/** 调 composite 的 compute；形状名查不到时直接失败，避免测试在空断言上"通过"。 */
function computedComposite(
  parts: readonly CompositePart[],
  referenceModulus: number,
  materials: ReadonlyMap<number, MaterialDef> = MATERIALS,
) {
  const spec = registry.get('composite')
  if (spec === undefined) throw new Error('夹具错误：没有 composite 形状')
  return spec.compute({}, { parts, materials, referenceModulus })
}

// CFST：钢管 Φ400×12（Q355）+ C40 核心。参考材料取混凝土（构件 materialId 指向 C40）。
const CFST_D = 0.4
const CFST_T = 0.012
const CFST_DI = CFST_D - 2 * CFST_T
const CFST_PARTS: readonly CompositePart[] = [
  { materialId: Q355.id, shape: 'ring', params: { d: CFST_D, t: CFST_T }, role: 'steel' },
  { materialId: C40.id, shape: 'circle', params: { d: CFST_DI }, role: 'concrete' },
]

// 手算：n = E_s/E_c；A_eq = n·A_s + A_c；I_eq = n·I_s + I_c（两形心都在参考点）；
// J_eq = n·J_ring + J_core（圆管/实心圆的 J 都是精确的 2I，不会引入额外近似）。
const N_STEEL = Q355.E / C40.E
const A_STEEL = (Math.PI / 4) * (CFST_D ** 2 - CFST_DI ** 2)
const I_STEEL = (Math.PI / 64) * (CFST_D ** 4 - CFST_DI ** 4)
const A_CORE = (Math.PI / 4) * CFST_DI ** 2
const I_CORE = (Math.PI / 64) * CFST_DI ** 4
const A_EQ = N_STEEL * A_STEEL + A_CORE
const I_EQ = N_STEEL * I_STEEL + I_CORE
const J_RING = (Math.PI / 32) * (CFST_D ** 4 - CFST_DI ** 4)
const J_CORE = (Math.PI / 32) * CFST_DI ** 4

test('composite：CFST Φ400×12 钢管 + C40 核心，手算对拍 A_eq/I_eq/J_eq/As_eq（相对误差 < 1e-12）', () => {
  const section = computedComposite(CFST_PARTS, C40.E)

  relative(section.A, A_EQ, 1e-12, 'A_eq')
  relative(section.Iu, I_EQ, 1e-12, 'Iu_eq')
  relative(section.Iv, I_EQ, 1e-12, 'Iv_eq（圆管+圆芯双轴对称）')
  relative(section.J, N_STEEL * J_RING + J_CORE, 1e-12, 'J_eq = Σ n·J（闭口/实心的换算近似）')
  // Asu = n·(0.5·A_s) + 0.9·A_c（圆管 κ≈0.5、实心圆 κ≈0.9，见内置形状公式）。
  const AsEq = N_STEEL * 0.5 * A_STEEL + 0.9 * A_CORE
  relative(section.Asu ?? Number.NaN, AsEq, 1e-12, 'Asu_eq')
  relative(section.Asv ?? Number.NaN, AsEq, 1e-12, 'Asv_eq')
  assert.equal(section.principalAngle, 0, '本期假定组合截面双轴对称，主轴转角恒为 0')

  // 可追溯明细：每块的模量比与自身特性（未折算）。
  const trace = section.composite
  assert.ok(trace !== undefined, 'composite 形状必须给出 composite 明细')
  relative(trace.eRef, C40.E, 0, 'eRef 是参考材料 E')
  assert.equal(trace.jApproximation, 'transformed', '全闭口/实心 → 标准换算近似')
  assert.deepEqual(
    trace.parts.map((part) => [part.materialId, part.role]),
    [
      [Q355.id, 'steel'],
      [C40.id, 'concrete'],
    ],
  )
  relative(trace.parts[0]!.n, N_STEEL, 1e-15, '钢的 n = E_s/E_c')
  relative(trace.parts[1]!.n, 1, 0, '参考材料自身的 n 恒为 1')
  relative(trace.parts[0]!.A, A_STEEL, 1e-15, '分区自身 A（未折算）')
  relative(trace.parts[1]!.Iu, I_CORE, 1e-15, '分区自身 Iu（未折算）')
})

test('composite：参考材料无关性——换成钢作参考后 E_ref·A_eq / E_ref·I_eq / E_ref·J_eq 不变', () => {
  const asConcrete = computedComposite(CFST_PARTS, C40.E)
  const asSteel = computedComposite(CFST_PARTS, Q355.E)

  // 这是换算截面的核心不变式：n 的刻度变了，物理刚度 E_ref·(等效量) 不能变。
  relative(Q355.E * asSteel.A, C40.E * asConcrete.A, 1e-12, 'E_ref·A_eq 与参考材料无关')
  relative(Q355.E * asSteel.Iu, C40.E * asConcrete.Iu, 1e-12, 'E_ref·Iu_eq 与参考材料无关')
  relative(Q355.E * asSteel.Iv, C40.E * asConcrete.Iv, 1e-12, 'E_ref·Iv_eq 与参考材料无关')
  relative(Q355.E * asSteel.J, C40.E * asConcrete.J, 1e-12, 'E_ref·J_eq 与参考材料无关')
  relative(Q355.E * (asSteel.Asu ?? Number.NaN), C40.E * (asConcrete.Asu ?? Number.NaN), 1e-12, 'E_ref·As_eq 与参考材料无关')

  // n 反过来：钢作参考时 n_steel = 1、n_concrete = E_c/E_s。
  assert.equal(asSteel.composite?.eRef, Q355.E)
  relative(asSteel.composite!.parts[0]!.n, 1, 0, '钢作参考时 n_steel = 1')
  relative(asSteel.composite!.parts[1]!.n, C40.E / Q355.E, 1e-15, '混凝土的 n 反比')
})

test('composite：SRC（矩形混凝土 + 居中闭口箱形钢骨），手算对拍 A_eq/I_eq', () => {
  // 钢骨用**闭口箱形**而不是 H 型钢：H 是开口分区，按 J 口径会被显式拒绝
  // （见下一条用例）。闭口钢骨的 A/I 折算公式与 H 完全同一套，正好验证 SRC 的
  // 平行轴/模量比数学；真实 SRC 的 H 型钢用法见"拒绝开口分区"用例与报告说明。
  const parts: readonly CompositePart[] = [
    { materialId: C40.id, shape: 'rect', params: { b: 0.6, h: 0.8 }, role: 'concrete' },
    {
      materialId: Q355.id,
      shape: 'box',
      params: { b: 0.3, h: 0.4, t: 0.02 },
      role: 'steel',
    },
  ]
  const section = computedComposite(parts, C40.E)

  const n = Q355.E / C40.E
  const concreteA = 0.6 * 0.8
  const concreteIu = (0.6 * 0.8 ** 3) / 12
  const concreteIv = (0.8 * 0.6 ** 3) / 12
  const innerB = 0.3 - 2 * 0.02
  const innerH = 0.4 - 2 * 0.02
  const steelA = 0.3 * 0.4 - innerB * innerH
  const steelIu = (0.3 * 0.4 ** 3 - innerB * innerH ** 3) / 12
  const steelIv = (0.4 * 0.3 ** 3 - innerH * innerB ** 3) / 12

  relative(section.A, concreteA + n * steelA, 1e-12, 'SRC A_eq')
  relative(section.Iu, concreteIu + n * steelIu, 1e-12, 'SRC Iu_eq')
  relative(section.Iv, concreteIv + n * steelIv, 1e-12, 'SRC Iv_eq')
  // 两块都居中 → 组合形心就在参考点，不输出 centroidOffset。
  assert.equal(section.centroidOffset, undefined)
})

test('composite：SRC 用居中 H 型钢（矩形混凝土 600×800 + H400×400）——手算 A/I，J 由混凝土主导', () => {
  // 裁决后的 J 口径：H 是开口分区，但埋在混凝土里时扭转主要由闭合/实心的混凝土
  // 承担，Σ n_i·J_i 里钢的贡献是小量，因此允许计算并标记 `includes-open`。
  const parts: readonly CompositePart[] = [
    { materialId: C40.id, shape: 'rect', params: { b: 0.6, h: 0.8 }, role: 'concrete' },
    {
      materialId: Q355.id,
      shape: 'h',
      params: { h: 0.4, b: 0.4, tw: 0.013, tf: 0.021 },
      role: 'steel',
    },
  ]
  const section = computedComposite(parts, C40.E)

  const n = Q355.E / C40.E
  const concreteA = 0.6 * 0.8
  const concreteIu = (0.6 * 0.8 ** 3) / 12
  const concreteIv = (0.8 * 0.6 ** 3) / 12
  // H400×400×13×21：双轴对称、形心在 h/2，手写面积/惯性矩/自由扭转常数。
  const h = 0.4
  const b = 0.4
  const tw = 0.013
  const tf = 0.021
  const hw = h - 2 * tf
  const steelA = 2 * b * tf + hw * tw
  const steelIu = 2 * ((b * tf ** 3) / 12 + b * tf * ((h - tf) / 2) ** 2) + (tw * hw ** 3) / 12
  const steelIv = (2 * tf * b ** 3 + hw * tw ** 3) / 12
  const steelJ = (2 * b * tf ** 3 + hw * tw ** 3) / 3
  // 混凝土矩形 J：Saint-Venant 近似，a = 长边 0.8、b = 短边 0.6。
  const long = 0.8
  const short = 0.6
  const concreteJ = ((long * short ** 3) / 3) * (1 - 0.63 * (short / long))

  relative(section.A, concreteA + n * steelA, 1e-12, 'SRC-H A_eq')
  relative(section.Iu, concreteIu + n * steelIu, 1e-12, 'SRC-H Iu_eq')
  relative(section.Iv, concreteIv + n * steelIv, 1e-12, 'SRC-H Iv_eq')

  // J_eq = Σ n_i·J_i，与手算逐项一致；标记为"含开口分区"的混合近似。
  const steelContribution = n * steelJ
  relative(section.J, concreteJ + steelContribution, 1e-12, 'SRC-H J_eq = n_c·J_c + n_s·J_H')
  assert.equal(section.composite?.jApproximation, 'includes-open')

  // 物理直觉的可验证证据：埋入的 H 对扭转几乎无影响（钢的 J 贡献占比 < 5%）。
  const steelShare = steelContribution / (concreteJ + steelContribution)
  assert.ok(
    steelShare < 0.05,
    `钢的扭转贡献占比 ${(steelShare * 100).toFixed(4)}% 应远小于 5%` +
      `（混凝土 J=${concreteJ.toExponential(6)}，钢 n·J=${steelContribution.toExponential(6)}）`,
  )
})

test('composite：整体开口截面（没有闭口/实心分区）仍显式失败并提示用 properties', () => {
  // 两块 H 拼在一起：没有任何闭口/实心分区承担扭转 → 空心截面受扭，薄壁近似
  // 会差一个数量级，必须拒绝。
  const pureOpen: readonly CompositePart[] = [
    {
      materialId: Q355.id,
      shape: 'h',
      params: { h: 0.2, b: 0.2, tw: 0.008, tf: 0.012 },
      offset: [0, 0],
    },
    {
      materialId: Q355.id,
      shape: 'h',
      params: { h: 0.2, b: 0.2, tw: 0.008, tf: 0.012 },
      offset: [0.25, 0],
    },
  ]
  assert.throws(() => computedComposite(pureOpen, C40.E), /整体开口截面/u)
  // 消息必须可操作：说清"为什么"和"怎么补"（properties 直接给 J）。
  assert.throws(() => computedComposite(pureOpen, C40.E), /properties/u)
  assert.throws(() => computedComposite(pureOpen, C40.E), /宁可拒绝/u)
})

test('composite：分区带偏心时用换算面积矩求组合形心，I 的平行轴项与手算一致', () => {
  const parts: readonly CompositePart[] = [
    { materialId: C40.id, shape: 'rect', params: { b: 0.4, h: 0.4 }, offset: [0, 0] },
    { materialId: Q355.id, shape: 'circle', params: { d: 0.2 }, offset: [0.3, 0] },
  ]
  const section = computedComposite(parts, C40.E)

  const n = Q355.E / C40.E
  const A1 = 0.4 * 0.4
  const I1 = (0.4 * 0.4 ** 3) / 12
  const A2 = (Math.PI * 0.2 ** 2) / 4
  const I2 = (Math.PI * 0.2 ** 4) / 64
  const Aeq = A1 + n * A2
  const xc = (n * A2 * 0.3) / Aeq

  relative(section.A, Aeq, 1e-12, '偏心组合 A_eq')
  // 两块的 y 偏移都是 0 → Iu 没有平行轴项；Iv 有 ±xc 的平行轴项。
  relative(section.Iu, I1 + n * I2, 1e-12, '偏心组合 Iu_eq')
  relative(
    section.Iv,
    I1 + A1 * xc ** 2 + n * (I2 + A2 * (0.3 - xc) ** 2),
    1e-12,
    '偏心组合 Iv_eq（平行轴）',
  )
  const offset = section.centroidOffset
  assert.ok(offset !== undefined, '组合形心偏离参考点时必须给出 centroidOffset')
  relative(offset[0], xc, 1e-12, '组合形心 x')
  assert.equal(offset[1], 0, 'y 方向没有偏移')
})

test('composite：缺参考材料 E / 分区材料不存在 / 分区少于 2 块时显式失败', () => {
  const spec = registry.get('composite')
  assert.ok(spec !== undefined)
  assert.throws(
    () => spec.compute({}, { parts: CFST_PARTS, materials: MATERIALS }),
    /需要参考材料 E/u,
  )
  assert.throws(
    () =>
      computedComposite(
        [
          { materialId: 99, shape: 'rect', params: { b: 0.2, h: 0.2 } },
          { materialId: C40.id, shape: 'rect', params: { b: 0.3, h: 0.3 } },
        ],
        C40.E,
      ),
    /材料 99 在材料表里不存在/u,
  )
  assert.throws(() => computedComposite([CFST_PARTS[0]!], C40.E), /至少需要 2 个分区/u)
})

test('composite：嵌套 composite / 未知分区形状 / 分区参数非法时显式失败', () => {
  const nested: readonly CompositePart[] = [
    { materialId: C40.id, shape: 'composite', params: {} },
    { materialId: Q355.id, shape: 'circle', params: { d: 0.2 } },
  ]
  assert.throws(() => computedComposite(nested, C40.E), /不允许嵌套复合截面/u)

  const unknownShape: readonly CompositePart[] = [
    {
      materialId: C40.id,
      shape: 'I-beam' as unknown as CompositePart['shape'],
      params: { b: 0.2, h: 0.2 },
    },
    { materialId: Q355.id, shape: 'circle', params: { d: 0.2 } },
  ]
  assert.throws(() => computedComposite(unknownShape, C40.E), /没有内置计算公式/u)

  const badParams: readonly CompositePart[] = [
    { materialId: C40.id, shape: 'rect', params: { b: 0.2, h: 0.2 } },
    // ring 缺 t
    { materialId: Q355.id, shape: 'ring', params: { d: 0.2 } },
  ]
  assert.throws(() => computedComposite(badParams, C40.E), /params\.t/u)

  const badOffset: readonly CompositePart[] = [
    { materialId: C40.id, shape: 'rect', params: { b: 0.2, h: 0.2 }, offset: [0.1, Number.NaN] },
    { materialId: Q355.id, shape: 'circle', params: { d: 0.2 } },
  ]
  assert.throws(() => computedComposite(badOffset, C40.E), /offset 必须是 2 个有限数值/u)
})

test('composite：有分区算不出剪切面积（polygon）时整项省略，不把部分和冒充总剪切面积', () => {
  const parts: readonly CompositePart[] = [
    { materialId: C40.id, shape: 'rect', params: { b: 0.6, h: 0.8 } },
    {
      materialId: Q355.id,
      shape: 'polygon',
      params: {},
      outline: [
        [0, 0],
        [0.2, 0],
        [0.2, 0.2],
        [0, 0.2],
      ],
    },
  ]
  const section = computedComposite(parts, C40.E)
  assert.equal(section.Asu, undefined, '有分区不给 As 时 Asu 必须整项省略')
  assert.equal(section.Asv, undefined)
  assert.ok(section.A > 0 && section.Iu > 0 && section.J > 0, '其余特性仍应算出')
})



test('Wpl：composite 显式返回 undefined（多材料截面没有单一定义的塑性模量）', () => {
  const section = computedComposite(CFST_PARTS, C40.E)
  // 多材料截面的 PNA 取决于各材料的 f_y 之比，几何 W_pl 没有规范含义；
  // 显式不给，下游只能按材料/规范插件分别算，不能拿它乘某个 f_y 当塑性弯矩。
  assert.equal(section.WplU, undefined, '组合截面不给 WplU')
  assert.equal(section.WplV, undefined, '组合截面不给 WplV')
  // 其余换算特性照常给出，不受影响。
  assert.ok(section.A > 0 && section.Iu > 0 && section.J > 0, '其余特性仍应算出')
})

test('Wpl 是几何量：单材料形状不读取 materials / referenceModulus', () => {
  const spec = registry.get('h')
  assert.ok(spec !== undefined)
  const params = { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 }
  const bare = spec.compute(params)
  const withMaterials = spec.compute(params, { materials: MATERIALS, referenceModulus: C40.E })
  assert.deepEqual(
    [withMaterials.WplU, withMaterials.WplV],
    [bare.WplU, bare.WplV],
    '塑性模量只由几何决定，材料上下文不参与',
  )
})

/* ─────────────────────────── 注册表 ─────────────────────────── */

test('注册表：内置十一个形状（单材料 10 + composite）、list 按登记顺序、get/has 行为一致', () => {
  const allKinds = [
    'rect',
    'circle',
    'ring',
    'h',
    'box',
    'tee',
    'channel',
    'angle',
    'zed',
    'polygon',
    'composite',
  ]
  assert.deepEqual(
    registry.list().map((spec) => spec.kind),
    allKinds,
  )
  assert.deepEqual(
    BUILTIN_SECTION_SHAPES.map((spec) => spec.kind),
    registry.list().map((spec) => spec.kind),
  )
  // 运行时清单只管**单材料**形状：库条目没有 parts，导入一条没有分区的
  // 组合截面等于空壳，所以 `composite` 刻意不在库形状清单里。
  assert.deepEqual([...SECTION_SHAPE_KINDS], allKinds.slice(0, 10))
  assert.deepEqual([...SECTION_SHAPES], [...SECTION_SHAPE_KINDS])
  assert.equal(SECTION_SHAPE_KINDS.includes('composite'), false, '库清单不得包含 composite')
  assert.equal(registry.has('composite'), true, '派生注册表必须能查到 composite 公式')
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
        // 断言说明：故意给一个**不合法**的单位，验证注册表拒绝；类型系统不允许
        // 'mm'，这里按 unknown 塞进参数定义（与外部插件传入的运行时数据同形）。
        params: {
          b: {
            label: '宽',
            unit: 'mm' as unknown as SectionParamUnit,
            required: true,
            description: 'x',
          },
        },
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
      // composite 没有标量参数，缺的是"至少 2 个分区 + 参考材料 E"。
      /缺失或不是正的有限数|至少 3 个轮廓点|至少需要 2 个分区|需要参考材料 E/u,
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
      // defaultValue 是 UI 预填建议（米）：不能是 0/负数/NaN，否则界面会预填
      // 一个算不出来的尺寸，而用户以为"默认就能算"。
      if (meta.defaultValue !== undefined) {
        assert.ok(
          Number.isFinite(meta.defaultValue) && meta.defaultValue > 0,
          `${spec.kind}.${key} 的 defaultValue 必须是正的有限数，实际 ${meta.defaultValue}`,
        )
      }
    }
  }
})

test('参数默认值：十个单材料形状的必填参数都有 defaultValue，polygon/composite 不预填', () => {
  // 期望值就是任务里给的工程常用量级；写死在这里是为了"有人改小两个数量级"时
  // 测试能红，而不是让默认值静默漂移。
  const expected: Readonly<Record<string, Readonly<Record<string, number>>>> = {
    rect: { b: 0.3, h: 0.6 },
    circle: { d: 0.3 },
    ring: { d: 0.3, t: 0.01 },
    h: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015, bb: 0.3, tb: 0.015 },
    box: { b: 0.3, h: 0.3, t: 0.01 },
    tee: { bf: 0.2, tf: 0.015, h: 0.3, tw: 0.01 },
    channel: { h: 0.3, b: 0.1, tw: 0.01, tf: 0.015 },
    angle: { a: 0.1, b: 0.1, t: 0.01 },
    zed: { h: 0.3, b: 0.1, tw: 0.008, tf: 0.012 },
  }
  for (const spec of SINGLE_MATERIAL_SECTION_SHAPES) {
    if (spec.kind === 'polygon') continue
    const actual = Object.fromEntries(
      Object.entries(spec.params)
        .filter(([, meta]) => meta.defaultValue !== undefined)
        .map(([key, meta]) => [key, meta.defaultValue]),
    )
    assert.deepEqual(actual, expected[spec.kind], `${spec.kind} 的预填值与约定不一致`)
  }

  // 十个形状（含 polygon）的**必填**参数都必须有预填值；polygon 没有必填参数
  // （轮廓在 outline 上），它的可选壁厚 t 不给建议值。
  for (const spec of SINGLE_MATERIAL_SECTION_SHAPES) {
    for (const [key, meta] of Object.entries(spec.params)) {
      if (meta.required === true) {
        assert.ok(
          typeof meta.defaultValue === 'number' && meta.defaultValue > 0,
          `${spec.kind}.${key} 是必填参数，必须有正的 defaultValue（界面预填）`,
        )
      }
    }
  }
  const polygon = registry.get('polygon')
  assert.ok(polygon !== undefined)
  assert.equal(polygon.params['t']?.defaultValue, undefined, 'polygon 轮廓必须用户给，不预填')
  const composite = registry.get('composite')
  assert.ok(composite !== undefined)
  assert.deepEqual(composite.params, {}, 'composite 尺寸在 parts，不预填')

  // 可选参数（h 的 bb/tb）也有预填建议，且与 compute() 的派生默认一致：
  // 预填后结果不变，用户清空后 compute() 仍按 bb=b / tb=tf 算。
  const h = registry.get('h')
  assert.ok(h !== undefined)
  assert.equal(h.params['bb']?.defaultValue, h.params['b']?.defaultValue)
  assert.equal(h.params['tb']?.defaultValue, h.params['tf']?.defaultValue)
})

test('注册表：defaultValue 非正的有限数在登记时显式失败', () => {
  const custom = createSectionShapeRegistry()
  const invalidDefaults = [0, -0.01, Number.NaN, Number.POSITIVE_INFINITY]
  for (const defaultValue of invalidDefaults) {
    assert.throws(
      () =>
        custom.register({
          kind: 'rect',
          label: '矩形',
          params: {
            b: {
              label: '宽',
              unit: 'm',
              required: true,
              description: '截面宽',
              defaultValue,
            },
          },
          compute: () => ({ A: 1, Iu: 1, Iv: 1, J: 1 }),
        }),
      /defaultValue 必须是正的有限数/u,
      `defaultValue=${String(defaultValue)} 必须被拒绝`,
    )
  }
})
