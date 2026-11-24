/**
 * 变形云图数值映射的单元测试（node --test，无 three、无 DOM）。
 *
 * 只钉**决策点**：自适应范围怎么取、全 0 怎么退化、超界夹紧、色阶单调、
 * 位移数组的平动/转动口径、坏结点跳过而不是补 0、色标文字的 mm 与小数位。
 * 真机外观（点/线是否真的渐变、色标落点）由截图验收，不在这里冒充。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  COLOR_STOPS,
  colorScale,
} from './geometry.js'
import { setLocale, translate } from './i18n.js'
import {
  COMPONENT_CONTOUR_MODE,
  DEGENERATE_COLOR,
  DIVERGING_STOPS,
  contourColor,
  contourRange,
  deformationLegendText,
  formatContourLegend,
  formatContourValue,
  formatNormalizedValue,
  gradientVertexColors,
  isContourMode,
  nodalComponent,
  nodalMagnitudes,
  normalizeValue,
  vertexColorsForValues,
} from './deformation-contour.js'

const close = (actual, expected, tolerance = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )

const closeVec = (actual, expected, tolerance = 1e-9) => {
  assert.equal(actual.length, expected.length)
  for (let index = 0; index < expected.length; index += 1) {
    close(actual[index], expected[index], tolerance)
  }
}

/** 5 个结点的位移幅值（米）：0 / 0.5 / 1.0 / 1.5 / 2.0 mm。 */
const FIVE_MAGNITUDES = [0, 0.0005, 0.001, 0.0015, 0.002]

test('contourRange：自适应范围 = [0, 当前工况最大幅值]', () => {
  const range = contourRange(FIVE_MAGNITUDES)
  assert.equal(range.min, 0)
  assert.equal(range.max, 0.002)
  assert.equal(range.degenerate, false)
  assert.equal(range.skipped, 0)
})

test('contourRange：显式 min/max 覆盖自适应值（换分量/锁范围用）', () => {
  const range = contourRange(FIVE_MAGNITUDES, { min: 0.0002, max: 0.001 })
  assert.equal(range.min, 0.0002)
  assert.equal(range.max, 0.001)
  assert.equal(range.degenerate, false)
  // 显式范围之外的值在归一化时夹紧，而不是产生负色或 NaN。
  assert.equal(normalizeValue(0.002, range), 1)
  assert.equal(normalizeValue(0, range), 0)
})

test('contourRange：全 0 → degenerate（min=max=0），不除零', () => {
  const range = contourRange([0, 0, 0])
  assert.equal(range.degenerate, true)
  assert.equal(range.min, 0)
  assert.equal(range.max, 0)
  // 退化色的每一个分量都有限，且色阶不会返回绿色中间色冒充数据。
  const color = contourColor(0, range)
  closeVec(color, DEGENERATE_COLOR)
})

test('contourRange：空输入 / 全是 NaN 也算退化，并报告跳过的个数', () => {
  assert.equal(contourRange([]).degenerate, true)
  assert.equal(contourRange([]).skipped, 0)
  const broken = contourRange([Number.NaN, Number.POSITIVE_INFINITY])
  assert.equal(broken.degenerate, true)
  assert.equal(broken.skipped, 2)
  assert.equal(contourRange(null).degenerate, true)
  assert.equal(contourRange(undefined).skipped, 0)
})

test('contourRange：NaN/Infinity 结点被跳过、不污染范围', () => {
  const range = contourRange([0.001, Number.NaN, 0.003, Number.POSITIVE_INFINITY])
  assert.equal(range.min, 0)
  assert.equal(range.max, 0.003)
  assert.equal(range.skipped, 2)
})

test('contourRange：Float64Array 输入（nodalMagnitudes 的返回值）', () => {
  const range = contourRange(new Float64Array([0, 0.001, Number.NaN, 0.002]))
  assert.equal(range.min, 0)
  assert.equal(range.max, 0.002)
  assert.equal(range.skipped, 1)
})

test('normalizeValue：端点 0/1、中点 0.5、超界夹紧、NaN 与退化给 0.5', () => {
  const range = { min: 0, max: 2 }
  assert.equal(normalizeValue(0, range), 0)
  assert.equal(normalizeValue(1, range), 0.5)
  assert.equal(normalizeValue(2, range), 1)
  assert.equal(normalizeValue(-5, range), 0)
  assert.equal(normalizeValue(5, range), 1)
  assert.equal(normalizeValue(Number.NaN, range), 0.5)
  assert.equal(normalizeValue(1, { min: 1, max: 1 }), 0.5)
  // 单调：值越大归一化越大（色标"越靠后"）。
  let previous = -1
  for (const value of FIVE_MAGNITUDES) {
    const normalized = normalizeValue(value, { min: 0, max: 0.002 })
    assert.ok(normalized >= previous, `归一化应单调不减：${value} → ${normalized}`)
    previous = normalized
  }
})

test('contourColor：与应力云图同一套色阶（端点/中点逐分量相等）', () => {
  const range = { min: 0, max: 0.002 }
  closeVec(contourColor(0, range), colorScale(0, 0, 0.002), 1e-7)
  closeVec(contourColor(0.001, range), colorScale(0.001, 0, 0.002), 1e-7)
  closeVec(contourColor(0.002, range), colorScale(0.002, 0, 0.002), 1e-7)
  // 端点就是色阶的蓝与红；中点不是两端的颜色（确实是渐变而非两色）。
  closeVec(contourColor(0, range), COLOR_STOPS[0], 1e-7)
  closeVec(contourColor(0.002, range), COLOR_STOPS[3], 1e-7)
  assert.notDeepEqual(contourColor(0.001, range), contourColor(0, range))
})

test('contourColor：超界与 NaN 都返回有限色，不返回 NaN/黑', () => {
  const range = { min: 0, max: 1 }
  for (const value of [-10, Number.NaN, Number.POSITIVE_INFINITY, 10]) {
    for (const component of contourColor(value, range)) {
      assert.ok(Number.isFinite(component))
    }
  }
  closeVec(contourColor(-10, range), contourColor(0, range))
  closeVec(contourColor(10, range), contourColor(1, range))
})

test('nodalMagnitudes：dofs=6 只取平动，转角不参与', () => {
  // 结点 1 平动 (0.003, 0.004, 0) → |u| = 0.005；转角给很大也不该被算进去。
  const displacements = [0.003, 0.004, 0, 99, 99, 99, 0, 0, 0, -99, -99, -99]
  const magnitudes = nodalMagnitudes(displacements, 6, 2)
  assert.ok(magnitudes instanceof Float64Array)
  assert.equal(magnitudes.length, 2)
  close(magnitudes[0], 0.005, 1e-12)
  assert.equal(magnitudes[1], 0)
})

test('nodalMagnitudes：dofs=3 也按三向平动；幅值按米', () => {
  const magnitudes = nodalMagnitudes([0, 0, 0, 0.003, 0, 0.004], 3, 2)
  assert.equal(magnitudes[0], 0)
  close(magnitudes[1], 0.005, 1e-12)
})

test('nodalMagnitudes：长度不足 / 坏 dofs / 坏结点数 → undefined（调用方显式提示）', () => {
  const displacements = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  assert.equal(nodalMagnitudes(displacements, 6, 3), undefined, '12 个分量不够 3 个 6 自由度结点')
  assert.equal(nodalMagnitudes(displacements, 2, 2), undefined, '自由度少于 3 无法取平动')
  assert.equal(nodalMagnitudes(displacements, 6, -1), undefined)
  assert.equal(nodalMagnitudes('not-an-array', 6, 1), undefined)
  assert.equal(nodalMagnitudes(null, 6, 1), undefined)
  // 刚好够用：长度 == nodeCount × dofs 是合法的。
  assert.equal(nodalMagnitudes(displacements, 6, 2).length, 2)
})

test('nodalMagnitudes：坏结点写 NaN（跳过而不是补 0），不抛', () => {
  const displacements = [0.001, 0, 0, 0, 0, 0, Number.NaN, 0, 0, 0, 0, 0]
  const magnitudes = nodalMagnitudes(displacements, 6, 2)
  close(magnitudes[0], 0.001, 1e-12)
  assert.ok(Number.isNaN(magnitudes[1]))
  const range = contourRange(magnitudes)
  assert.equal(range.skipped, 1)
  assert.equal(range.max, 0.001)
})

test('gradientVertexColors：顶点数 × 3，首尾 = 端点色，中点 = 中点色', () => {
  const range = { min: 0, max: 0.002 }
  const colors = gradientVertexColors(5, 0, 0.002, range)
  assert.equal(colors.length, 15)
  closeVec([colors[0], colors[1], colors[2]], contourColor(0, range), 1e-7)
  closeVec([colors[12], colors[13], colors[14]], contourColor(0.002, range), 1e-7)
  closeVec([colors[6], colors[7], colors[8]], contourColor(0.001, range), 1e-6)
  // 非法顶点数不分配负数长度，返回空数组。
  assert.equal(gradientVertexColors(-3, 0, 1, range).length, 0)
  assert.equal(gradientVertexColors(Number.NaN, 0, 1, range).length, 0)
})

test('vertexColorsForValues：每个顶点各自取色（板/墙角点）', () => {
  const range = { min: 0, max: 0.004 }
  const colors = vertexColorsForValues([0, 0.002, 0.004], range)
  assert.equal(colors.length, 9)
  // Float32Array 的精度：顶点色是 7 位有效数字，容差不能按 float64 卡。
  closeVec([colors[0], colors[1], colors[2]], contourColor(0, range), 1e-7)
  closeVec([colors[3], colors[4], colors[5]], contourColor(0.002, range), 1e-7)
  closeVec([colors[6], colors[7], colors[8]], contourColor(0.004, range), 1e-7)
  assert.equal(vertexColorsForValues(null, range).length, 0)
})

test('formatContourValue：SI 米 → mm、三位小数；非有限数给破折号', () => {
  assert.equal(formatContourValue(0), '0.000')
  assert.equal(formatContourValue(0.001074), '1.074')
  assert.equal(formatContourValue(0.0005), '0.500')
  assert.equal(formatContourValue(-0.002), '-2.000')
  assert.equal(formatContourValue(Number.NaN), '—')
  assert.equal(formatContourValue(Number.POSITIVE_INFINITY), '—')
})

test('formatContourLegend：标题写清量与单位，右侧最大值带 mm，退化注明全 0', () => {
  const legend = formatContourLegend({ min: 0, max: 0.001074, degenerate: false })
  // 标题/最大值文案从词条读：测试不硬编码语言。
  assert.equal(legend.title, translate('zh-CN', 'struct.contour.title.magnitude'))
  assert.match(legend.title, /\|u\|/)
  assert.match(legend.title, /mm/)
  assert.equal(legend.minText, '0.000')
  assert.equal(legend.maxText, '1.074')
  assert.equal(legend.note, null)

  const degenerate = formatContourLegend({ min: 0, max: 0, degenerate: true })
  assert.equal(degenerate.note, translate('zh-CN', 'struct.contour.degenerate.magnitude'))
  assert.equal(degenerate.maxText, '0.000')

  // 缺 range 时也不抛，给一对 0。
  const empty = formatContourLegend(undefined)
  assert.equal(empty.minText, '0.000')
  assert.equal(empty.maxText, '0.000')
})

test('contourRange：分量模式 → 对称范围 [-r, +r]，0 映射到中点', () => {
  const range = contourRange([-0.001, 0.002], { mode: 'ux' })
  assert.equal(range.min, -0.002)
  assert.equal(range.max, 0.002)
  assert.equal(range.degenerate, false)
  assert.equal(range.symmetric, true)
  // 0 永远在色标中点：换工况时颜色含义稳定。
  assert.equal(normalizeValue(0, range), 0.5)
  // 幅值模式仍是 [0, max]（顺序色阶不从负值起）。
  const magnitude = contourRange([0.001, 0.002], { mode: 'magnitude' })
  assert.equal(magnitude.min, 0)
  assert.equal(magnitude.max, 0.002)
  assert.equal(magnitude.symmetric, false)
  assert.equal(normalizeValue(0, magnitude), 0)
})

test('contourRange：分量全为 0 → degenerate（min=max=0）', () => {
  const range = contourRange([0, 0, 0], { mode: 'uy' })
  assert.equal(range.degenerate, true)
  assert.equal(range.min, 0)
  assert.equal(range.max, 0)
  assert.equal(range.symmetric, true)
})

test('contourColor：分量模式用发散色阶（负蓝 / 0 中性 / 正红），与幅值色阶不同', () => {
  const range = contourRange([-0.002, 0.002], { mode: 'uz' })
  // 端点就是发散色阶的蓝与红（线性 RGB）。
  closeVec(contourColor(-0.002, range), DIVERGING_STOPS[0], 1e-7)
  closeVec(contourColor(0.002, range), DIVERGING_STOPS[2], 1e-7)
  // 0 → 中性灰（发散中点），不是顺序色阶的蓝/绿。
  closeVec(contourColor(0, range), DIVERGING_STOPS[1], 1e-7)
  // 两种色阶在同一个端点值上必须颜色不同：否则"负位移"会被误读成"小幅值"。
  const magnitudeRange = { min: 0, max: 0.002, mode: 'magnitude' }
  assert.notDeepEqual(contourColor(0.002, range), contourColor(0.002, magnitudeRange))
  // 退化分量给发散中点，而不是顺序色阶的退化灰。
  const degenerate = contourRange([0, 0], { mode: 'ux' })
  closeVec(contourColor(0, degenerate), DIVERGING_STOPS[1], 1e-7)
  assert.notDeepEqual(contourColor(0, degenerate), DEGENERATE_COLOR)
})

test('nodalComponent：取有符号分量，转动不参与、坏结点写 NaN', () => {
  // 结点 1：ux=+0.003，uy=−0.004；转角给很大也不该影响 ux。
  const displacements = [0.003, -0.004, 0, 99, 99, 99, -0.002, 0, 0, -99, -99, -99]
  const ux = nodalComponent(displacements, 6, 2, 'ux')
  assert.ok(ux instanceof Float64Array)
  close(ux[0], 0.003, 1e-12)
  close(ux[1], -0.002, 1e-12)
  const uy = nodalComponent(displacements, 6, 2, 'uy')
  close(uy[0], -0.004, 1e-12)

  // 坏结点写 NaN，contourRange 跳过。
  const broken = displacements.slice()
  broken[6] = Number.NaN
  const brokenUx = nodalComponent(broken, 6, 2, 'ux')
  assert.ok(Number.isNaN(brokenUx[1]))
  assert.equal(contourRange(brokenUx, { mode: 'ux' }).skipped, 1)

  // 非法分量 / 长度不足 → undefined（调用方显式提示）。
  assert.equal(nodalComponent(displacements, 6, 2, 'magnitude'), undefined)
  assert.equal(nodalComponent(displacements, 6, 2, 'w'), undefined)
  assert.equal(nodalComponent(displacements, 6, 3, 'ux'), undefined)
})

test('gradientVertexColors：分量模式跨 0 时中点是中性色', () => {
  const range = contourRange([-0.002, 0.002], { mode: 'ux' })
  const colors = gradientVertexColors(3, -0.002, 0.002, range, { mode: 'ux' })
  closeVec([colors[0], colors[1], colors[2]], DIVERGING_STOPS[0], 1e-7)
  closeVec([colors[3], colors[4], colors[5]], DIVERGING_STOPS[1], 1e-7)
  closeVec([colors[6], colors[7], colors[8]], DIVERGING_STOPS[2], 1e-7)
})

test('formatContourLegend：分量模式标题带 Ux、三档刻度、右侧 ±r', () => {
  const range = contourRange([-0.001, 0.002], { mode: 'ux' })
  const legend = formatContourLegend(range)
  assert.equal(legend.title, translate('zh-CN', 'struct.contour.title.ux'))
  assert.equal(legend.minText, '-2.000')
  assert.equal(legend.midText, '0.000')
  assert.equal(legend.maxText, '+2.000')
  assert.equal(legend.rightText, '±2.000')
  assert.equal(legend.note, null)
  assert.equal(legend.symmetric, true)

  // 幅值模式：标题是 |u|、两档刻度、右侧"最大"。
  const magnitude = formatContourLegend({ min: 0, max: 0.001074, mode: 'magnitude' })
  assert.equal(magnitude.title, translate('zh-CN', 'struct.contour.title.magnitude'))
  assert.equal(magnitude.midText, null)
  assert.equal(magnitude.rightText, translate('zh-CN', 'struct.contour.max', { value: '1.074' }))

  // 分量退化：写"Ux 全为 0"。
  const degenerate = formatContourLegend(contourRange([0, 0], { mode: 'ux' }))
  const degenerateUx = translate('zh-CN', 'struct.contour.degenerate.symmetric', { symbol: 'Ux' })
  assert.equal(degenerate.note, degenerateUx)
  assert.equal(degenerate.rightText, degenerateUx)

  // 模式 id 白名单（store 用它拒绝非法值）。
  assert.equal(isContourMode('magnitude'), true)
  assert.equal(isContourMode('ux'), true)
  assert.equal(isContourMode('stress'), false)
  assert.equal(isContourMode(undefined), false)
})

test('formatContourLegend：未传 mode 时回退到 range.mode（由 contourRange 带上）', () => {
  const legend = formatContourLegend(contourRange([-0.001, 0.001], { mode: 'uz' }))
  assert.match(legend.title, /Uz/)
})

/* ───────────────────── 振型主方向分量（component） ───────────────────── */

test('contourRange：component 与分量模式一样是**对称**范围，0 在中点', () => {
  const range = contourRange([-4, 2, 0], { mode: COMPONENT_CONTOUR_MODE })
  assert.equal(range.symmetric, true)
  assert.equal(range.min, -4)
  assert.equal(range.max, 4)
  assert.equal(range.mode, 'component')
  // 显式 min/max 被忽略：对称范围是"0 在色标中点"的保证。
  const locked = contourRange([-4, 2], { mode: COMPONENT_CONTOUR_MODE, min: 0, max: 1 })
  assert.equal(locked.min, -4)
  assert.equal(locked.max, 4)
})

test('contourColor：component 负端蓝、0 中性、正端红（与 Ux 同一套发散色阶）', () => {
  const range = contourRange([-4, 2, 0], { mode: COMPONENT_CONTOUR_MODE })
  const negative = contourColor(-4, range)
  const zero = contourColor(0, range)
  const positive = contourColor(4, range)
  closeVec(negative, DIVERGING_STOPS[0], 1e-7)
  closeVec(zero, DIVERGING_STOPS[1], 1e-7)
  closeVec(positive, DIVERGING_STOPS[2], 1e-7)
  // 正负要能看出来：端点颜色不同，且 0 不与任一端同色。
  assert.notDeepEqual(negative, positive)
  assert.notDeepEqual(zero, positive)
})

test('component 不进变形视图的 CONTOUR_MODES（设置下拉不出现无意义选项）', () => {
  // 它只扩展"哪些模式走发散色阶"，不是变形着色下拉的一项。
  assert.equal(isContourMode('component'), false)
  // `nodalComponent` 取的是平动分量下标，`component` 没有对应下标 → undefined。
  assert.equal(nodalComponent([1, 2, 3, 4, 5, 6], 6, 1, 'component'), undefined)
})

test('formatContourLegend：component 标题是振型、刻度无量纲（不写 mm）', () => {
  const range = contourRange([-2, 1], { mode: COMPONENT_CONTOUR_MODE })
  const legend = formatContourLegend(range)
  assert.equal(legend.title, translate('zh-CN', 'struct.contour.component.title'))
  assert.match(legend.title, /振型 φ/)
  assert.doesNotMatch(legend.title, /mm/)
  assert.equal(legend.minText, '-2.000')
  assert.equal(legend.midText, '0.000')
  assert.equal(legend.maxText, '+2.000')
  assert.equal(legend.rightText, '±2.000')
  assert.equal(legend.symmetric, true)
})

test('formatNormalizedValue：无量纲、三位小数、坏值给 —', () => {
  assert.equal(formatNormalizedValue(1.23456), '1.235')
  assert.equal(formatNormalizedValue(-0.5), '-0.500')
  assert.equal(formatNormalizedValue(Number.NaN), '—')
  assert.equal(formatNormalizedValue(Number.POSITIVE_INFINITY), '—')
})


/* ───────────────────── 语言切换（R4：图例随 locale 变化） ───────────────────── */

test('图例文案随 locale 变化：色标标题与变形云图长说明', () => {
  const range = { min: 0, max: 0.001074, degenerate: false }
  const legend = formatContourLegend(range)
  assert.equal(legend.title, translate('zh-CN', 'struct.contour.title.magnitude'))
  assert.match(
    deformationLegendText({ nodes: 5, symbol: '|u|', mode: 'magnitude', legend }),
    /^变形云图：5 个结点按 \|u\| 着色（0\.000–1\.074 mm，蓝→绿→黄→红，自适应范围，放大倍数不影响颜色）$/,
  )

  setLocale('en-US')
  try {
    assert.equal(legend.title, translate('zh-CN', 'struct.contour.title.magnitude'), '已算好的色标对象不回溯改语言')
    const enLegend = formatContourLegend(range)
    assert.equal(enLegend.title, 'Displacement |u| (mm)')
    const en = deformationLegendText({ nodes: 5, symbol: '|u|', mode: 'magnitude', legend: enLegend })
    assert.match(en, /^Deformed contour: 5 joints colored by \|u\|/)
    assert.match(en, /0\.000–1\.074 mm/)
    assert.match(en, /blue→green→yellow→red, auto range/)
    assert.match(en, /amplification does not affect color/)
    assert.doesNotMatch(en, /变形云图|着色|放大倍数/)
  } finally {
    setLocale('zh-CN')
  }
  // 切回中文恢复。
  assert.equal(formatContourLegend(range).title, translate('zh-CN', 'struct.contour.title.magnitude'))
  assert.match(
    deformationLegendText({ nodes: 5, symbol: '|u|', mode: 'magnitude', legend }),
    /^变形云图：/,
  )
})
