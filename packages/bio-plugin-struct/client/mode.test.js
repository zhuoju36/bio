/**
 * 模态振型纯计算的单元测试（node --test，无 three、无 DOM、无 store）。
 *
 * 只钉**决策点**：
 *
 *  1. 阶次选项/文案：`第 1 阶 · 3.417 Hz`；缺频率时不写 Hz，也不编造 0；
 *  2. 可用性：没有 modal / `modesOmitted` / 没有 modes 的**可操作原因**；
 *  3. 归一化：最大平动幅值 = 目标幅度；长度不符 / 全 0 / NaN → 显式错误；
 *  4. 主方向分量：带符号、并列时确定、坏结点不补 0（正负必须能看出来）；
 *  5. 着色与变形共用模式（P72）：magnitude 顺序色阶 [0,max]、ux 对称发散色阶；
 *  6. 屈曲：只有因子、没有模态向量的提示文案；
 *  7. 畸形输入不抛异常（`normalizeModal` / `normalizeBuckling`）。
 *
 * 真机外观（正负颜色是否真的分得开、色标落点）由浏览器截图验收，不在这里冒充。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { contourColor, contourRange, normalizeValue } from './deformation-contour.js'
import {
  MIN_MODE_AMPLITUDE,
  MODE_AMPLITUDE_RATIO,
  bucklingNote,
  inferDofs,
  modeAvailability,
  modeComponentValues,
  modeContourValues,
  modeCount,
  modeFrequency,
  modeOptions,
  modeOrderLabel,
  modePromptText,
  modeShape,
  modeShapeMismatch,
  modeTargetAmplitude,
  modeUnavailablePrompt,
  normalizeBuckling,
  normalizeModal,
  normalizeModeDisplacements,
} from './mode.js'

const close = (actual, expected, tolerance = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )

/** 两结点 6 自由度的一阶振型：[ux,uy,uz,rx,ry,rz] × 2。 */
const MODE_6DOF = [
  3, 4, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0,
]

/** 一份形状合法的三阶模态结果（频率第 2 阶刻意用 3.417 对齐验收原文）。 */
function modalFixture(overrides = {}) {
  return {
    frequencies: [8.2, 3.417, 12.5],
    eigenvalues: [64.24, 11.68, 156.25],
    modes: [
      MODE_6DOF,
      [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    ],
    converged: true,
    ...overrides,
  }
}

/* ────────────────────────────── 目标幅度 ────────────────────────────── */

test('modeTargetAmplitude：extent × 0.12，小模型用 0.18 m 下限（与内力图一致）', () => {
  assert.equal(MODE_AMPLITUDE_RATIO, 0.12)
  close(modeTargetAmplitude(10), 1.2)
  close(modeTargetAmplitude(2), 0.24)
  // 跨度 1 m 时 0.12 m 太小，按下限 0.18 m。
  assert.equal(modeTargetAmplitude(1), MIN_MODE_AMPLITUDE)
  // 畸形 extent 不抛异常，退回下限。
  for (const bad of [null, undefined, Number.NaN, -5, '10', {}]) {
    assert.equal(modeTargetAmplitude(bad), MIN_MODE_AMPLITUDE)
  }
})

/* ────────────────────────────── 可用性 ────────────────────────────── */

test('modeAvailability：没有 modal 时是验收要求的原文', () => {
  assert.equal(modeAvailability(null), '当前结果没有模态数据（先做模态分析）')
  assert.equal(modeAvailability(undefined), '当前结果没有模态数据（先做模态分析）')
  assert.equal(modeAvailability('modal'), '当前结果没有模态数据（先做模态分析）')
  assert.equal(modeAvailability(modalFixture()), null)
})

test('modeAvailability：modesOmitted 用服务端原因；没有原因时给出可操作说明', () => {
  assert.equal(
    modeAvailability(
      modalFixture({
        modes: [],
        modesOmitted: true,
        modesOmittedReason: '振型数据 12 MB，超过序列化上限 4 MB',
      }),
    ),
    '振型数据 12 MB，超过序列化上限 4 MB',
  )
  const generic = modeAvailability(modalFixture({ modes: [], modesOmitted: true }))
  assert.match(generic, /modesOmitted/)
  assert.match(generic, /重新分析/)
  // modesOmitted 优先于"modes 为空"：用户需要看到为什么被省略。
  assert.match(generic, /过大/)
})

test('modeAvailability：有 modal 但没有振型向量时说清楚缺什么', () => {
  const reason = modeAvailability(modalFixture({ modes: [] }))
  assert.match(reason, /没有振型向量/)
  assert.match(reason, /modes 为空/)
})

/* ────────────────────────────── 阶次选项 ────────────────────────────── */

test('modeCount：取频率与振型的较大者（缺频率时仍能给出阶次）', () => {
  assert.equal(modeCount(modalFixture()), 3)
  assert.equal(modeCount(modalFixture({ frequencies: [] })), 3)
  assert.equal(modeCount(modalFixture({ modes: [] })), 3)
  assert.equal(modeCount(null), 0)
  assert.equal(modeCount({}), 0)
})

test('modeOptions：`第 1 阶 · 3.417 Hz`，缺频率时只写阶次', () => {
  const options = modeOptions(modalFixture({ frequencies: [3.417, Number.NaN, 12.5] }))
  assert.deepEqual(options, [
    { value: '1', label: '第 1 阶 · 3.417 Hz' },
    { value: '2', label: '第 2 阶' },
    { value: '3', label: '第 3 阶 · 12.500 Hz' },
  ])
  // 完全没有频率：阶次仍然可用，标签里不出现 Hz。
  const noHz = modeOptions(modalFixture({ frequencies: [] }))
  assert.deepEqual(
    noHz.map((choice) => choice.label),
    ['第 1 阶', '第 2 阶', '第 3 阶'],
  )
  assert.equal(modeOptions(null).length, 0)
})

test('modeOrderLabel / modeFrequency：正常频率三位小数，坏值当没有', () => {
  assert.equal(modeOrderLabel(modalFixture(), 2), '第 2 阶 · 3.417 Hz')
  assert.equal(modeOrderLabel(modalFixture(), 4), '第 4 阶')
  assert.equal(modeFrequency(modalFixture(), 2), 3.417)
  assert.equal(modeFrequency(modalFixture(), 0), undefined)
  assert.equal(modeFrequency(modalFixture(), 4), undefined)
  assert.equal(modeFrequency(modalFixture({ frequencies: [Number.NaN] }), 1), undefined)
})

/* ────────────────────────────── 提示文案 ────────────────────────────── */

test('modePromptText：验收原文（频率 + 归一化说明）', () => {
  assert.equal(
    modePromptText(modalFixture(), 2),
    '第 2 阶振型：f = 3.417 Hz，按最大幅值归一化显示（原始幅值无量纲）',
  )
  // 缺频率：不写 f = 0 Hz，只保留归一化说明。
  assert.equal(
    modePromptText(modalFixture({ frequencies: [] }), 1),
    '第 1 阶振型，按最大幅值归一化显示（原始幅值无量纲）',
  )
  // 未收敛/缺 converged：补一句，不把 undefined 说成收敛。
  assert.match(
    modePromptText(modalFixture({ converged: false }), 1),
    /模态分析未收敛/,
  )
  assert.match(modePromptText(modalFixture({ converged: undefined }), 1), /模态分析未收敛/)
})

/* ────────────────────────────── 取振型 ────────────────────────────── */

test('modeShape：没有数据/阶次越界/向量缺失都给显式错误', () => {
  assert.match(modeShape(null, 1).error, /没有模态数据/)
  assert.match(modeShape(modalFixture(), 0).error, /正整数/)
  assert.match(modeShape(modalFixture(), 4).error, /不存在.*只有 3 阶/)
  const broken = modalFixture({ modes: [[], null, MODE_6DOF] })
  assert.match(modeShape(broken, 2).error, /缺失或不是数组/)
  assert.deepEqual(modeShape(modalFixture(), 3).values, [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
})

/* ────────────────────────────── 归一化 ────────────────────────────── */

test('normalizeModeDisplacements：最大平动幅值 = 目标幅度，转动按同一比例缩放', () => {
  // 结点 1 的 |u| = hypot(3,4,0) = 5；结点 2 为 0。
  const result = normalizeModeDisplacements(MODE_6DOF, 6, 2, 2)
  assert.equal(result.error, null)
  assert.equal(result.maxAmplitude, 5)
  assert.equal(result.targetAmplitude, 2)
  close(result.scale, 0.4)
  close(Math.hypot(...result.displacements.slice(0, 3)), 2)
  // 转动分量同样乘 0.4（Hermite 切线要用），不能只缩放平动。
  close(result.displacements[3], 0)
  // 另一个结点仍是 0：归一化不改变"哪些点不动"。
  close(result.displacements[6], 0)

  // 带转角的向量：rx = 10 → 4。
  const withRotation = normalizeModeDisplacements([3, 4, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0], 6, 2, 2)
  close(withRotation.displacements[3], 4)
})

test('normalizeModeDisplacements：长度不符 → 显式错误（不按下标猜）', () => {
  const result = normalizeModeDisplacements(MODE_6DOF, 6, 3, 2)
  assert.match(result.error, /长度 12/)
  assert.match(result.error, /结点数 3 × 自由度 6 = 18/)
  assert.match(result.error, /不是同一份模型/)
  // 错误前缀带上阶次，画布提示能直接看出是哪一阶。
  const labelled = normalizeModeDisplacements(MODE_6DOF, 6, 3, 2, { label: '第 2 阶振型' })
  assert.match(labelled.error, /^第 2 阶振型：/)
})

test('normalizeModeDisplacements：全 0 / NaN / 非法目标幅度都显式失败', () => {
  assert.match(
    normalizeModeDisplacements(new Array(12).fill(0), 6, 2, 2).error,
    /全为 0.*无法按最大幅值归一化/,
  )
  const withNaN = MODE_6DOF.slice()
  withNaN[1] = Number.NaN
  assert.match(normalizeModeDisplacements(withNaN, 6, 2, 2).error, /不是有限数/)
  assert.match(normalizeModeDisplacements(MODE_6DOF, 6, 2, 0).error, /目标幅度不合法/)
  assert.match(normalizeModeDisplacements(MODE_6DOF, 6, 2, Number.NaN).error, /目标幅度不合法/)
  assert.match(normalizeModeDisplacements('nope', 6, 2, 2).error, /不是数组/)
  assert.match(normalizeModeDisplacements(MODE_6DOF, 2, 2, 2).error, /自由度数不合法/)
  assert.match(normalizeModeDisplacements(MODE_6DOF, 6, -1, 2).error, /结点数不是非负整数/)
})

test('modeShapeMismatch：长度对得上返回 null', () => {
  assert.equal(modeShapeMismatch(MODE_6DOF, 6, 2), null)
  assert.match(modeShapeMismatch(MODE_6DOF, 6, 1), /长度/)
})

test('inferDofs：从 长度 ÷ 结点数 反推 2/3/6，除不尽或畸形返回 undefined', () => {
  assert.equal(inferDofs(12, 2), 6)
  assert.equal(inferDofs(6, 2), 3)
  assert.equal(inferDofs(4, 2), 2)
  // 除不尽 / 不是常见自由度 / 结点数非法 → undefined（调用方退回显式错误）。
  assert.equal(inferDofs(7, 2), undefined)
  assert.equal(inferDofs(16, 2), undefined)
  assert.equal(inferDofs(0, 0), undefined)
  assert.equal(inferDofs('12', 2), undefined)
  assert.equal(inferDofs(12, -1), undefined)
})

/* ─────────────────────────── 主方向分量（正负） ─────────────────────────── */

test('modeComponentValues：取 |u| 最大的分量并**保留符号**', () => {
  // 结点 1：ux=3, uy=4 → 主方向 uy=+4。
  // 结点 2：ux=-5, uy=2 → 主方向 ux=-5（负号必须保留）。
  const values = modeComponentValues([3, 4, 0, 0, 0, 0, -5, 2, 0, 0, 0, 0], 6, 2)
  assert.deepEqual(values, [4, -5])
})

test('modeComponentValues：并列按 ux → uy → uz 固定顺序（可复现）', () => {
  assert.deepEqual(modeComponentValues([2, -2, 0, 0, 0, 0], 6, 1), [2])
  assert.deepEqual(modeComponentValues([0, 3, -3, 0, 0, 0], 6, 1), [3])
  // 全长相等时也取 ux，不随遍历顺序变化。
  assert.deepEqual(modeComponentValues([1, 1, 1, 0, 0, 0], 6, 1), [1])
})

test('modeComponentValues：坏结点写 NaN（不补 0），长度非法返回 undefined', () => {
  const values = modeComponentValues([1, 0, 0, 0, 0, 0, Number.NaN, 2, 0, 0, 0, 0], 6, 2)
  assert.equal(values[0], 1)
  assert.ok(Number.isNaN(values[1]))
  assert.equal(modeComponentValues([1, 0, 0], 6, 1), undefined)
  assert.equal(modeComponentValues([1, 0, 0], 2, 1), undefined)
})

/* ─────────────── 着色与变形共用模式（P72） ─────────────── */

test('modeContourValues：magnitude 取归一化后 |u|，范围 [0, max] + 顺序色阶', () => {
  // 结点 1：ux=3, uy=4 → |u|=5；结点 2：uz=-2 → |u|=2。
  const result = modeContourValues([3, 4, 0, 0, 0, 0, 0, 0, -2, 0, 0, 0], 6, 2)
  assert.equal(result.mode, 'magnitude')
  assert.deepEqual(result.values, [5, 2])

  const range = contourRange(result.values, { mode: result.mode })
  assert.equal(range.min, 0, '幅值从 0 起（顺序色阶）')
  assert.equal(range.max, 5)
  assert.equal(range.symmetric, false)
  // 同一套 contourColor：低值偏蓝、高值偏红（与变形图/应力云图同一含义）。
  const low = contourColor(0, range)
  const high = contourColor(5, range)
  assert.ok(low[2] > low[0], '0 应在顺序色阶的蓝端')
  assert.ok(high[0] > high[2], '最大值应在顺序色阶的红端')
})

test('modeContourValues：ux 取**带符号**分量，范围对称、0 在中点（发散色阶）', () => {
  const result = modeContourValues([3, 4, 0, 0, 0, 0, -1, 2, 0, 0, 0, 0], 6, 2, 'ux')
  assert.equal(result.mode, 'ux')
  assert.deepEqual(result.values, [3, -1], '只取 Ux，不是主方向/幅值')

  const range = contourRange(result.values, { mode: 'ux' })
  assert.equal(range.min, -3)
  assert.equal(range.max, 3)
  assert.equal(range.symmetric, true)
  // 0 必须落在色标中点（normalizeValue = 0.5），负端偏蓝、正端偏红。
  assert.equal(normalizeValue(0, range), 0.5)
  const negative = contourColor(-3, range)
  const positive = contourColor(3, range)
  assert.ok(negative[2] > negative[0], '负端应为蓝')
  assert.ok(positive[0] > positive[2], '正端应为红')
})

test('modeContourValues：坏结点写 NaN，非法模式/长度不符返回 undefined', () => {
  const values = modeContourValues(
    [1, 0, 0, 0, 0, 0, 0, Number.NaN, 0, 0, 0, 0],
    6,
    2,
    'uy',
  ).values
  assert.equal(values[0], 0)
  assert.ok(Number.isNaN(values[1]), '坏结点不得补 0（会把"没动"伪装成结论）')

  // 空值/未给 = 默认幅值模式；未知模式必须显式失败，不能悄悄当幅值画。
  assert.equal(modeContourValues([1, 0, 0, 0, 0, 0], 6, 1, '').mode, 'magnitude')
  assert.equal(modeContourValues([1, 0, 0, 0, 0, 0], 6, 1, undefined).mode, 'magnitude')
  for (const mode of ['local-x', 'component']) {
    assert.equal(modeContourValues([1, 0, 0, 0, 0, 0], 6, 1, mode), undefined)
  }
  assert.equal(modeContourValues([1, 0, 0], 6, 1, 'ux'), undefined)
})

/* ────────────────────────────── 屈曲 ────────────────────────────── */

test('bucklingNote：只有因子、没有模态向量，且带参考工况与最小值', () => {
  const note = bucklingNote({ factors: [3.1, 2.31], referenceCase: '恒载' })
  assert.match(note, /屈曲结果只有屈曲因子/)
  assert.match(note, /2 个/)
  assert.match(note, /最小 2.310/)
  assert.match(note, /参考工况「恒载」/)
  assert.match(note, /没有屈曲模态向量/)
  assert.match(note, /内核当前只给因子/)
})

test('bucklingNote：没有数据/空因子/坏值返回 null（不显示空提示）', () => {
  assert.equal(bucklingNote(null), null)
  assert.equal(bucklingNote({}), null)
  assert.equal(bucklingNote({ factors: [] }), null)
  assert.equal(bucklingNote({ factors: [Number.NaN, '3'] }), null)
  assert.equal(modeUnavailablePrompt(modalFixture(), { factors: [2] }), null)
})

test('modeUnavailablePrompt：无模态数据 + 有屈曲数据 → 两条原因都写出来', () => {
  const prompt = modeUnavailablePrompt(null, { factors: [2.31], referenceCase: '恒载' })
  assert.match(prompt, /^当前结果没有模态数据（先做模态分析）/)
  assert.match(prompt, /屈曲结果只有屈曲因子/)
  // 线性静力（没有 buckling）：只有验收要求的原文。
  assert.equal(
    modeUnavailablePrompt(null, null),
    '当前结果没有模态数据（先做模态分析）',
  )
})

/* ─────────────────────── 畸形输入的收敛（不抛异常） ─────────────────────── */

test('normalizeModal：畸形输入返回 null；字段类型不对时降级而不是抛异常', () => {
  for (const bad of [null, undefined, 'modal', 3, [], true]) {
    assert.equal(normalizeModal(bad), null)
  }
  const broken = normalizeModal({
    frequencies: [1, 'x', Number.NaN],
    eigenvalues: 'nope',
    modes: [[1, 2], null, 'x'],
    converged: 'yes',
    modesOmitted: 1,
    modesOmittedReason: 42,
    massParticipation: {},
  })
  assert.equal(broken.converged, false, '非 true 的 converged 一律按未收敛')
  assert.equal(broken.modesOmitted, false)
  assert.equal(broken.modesOmittedReason, '')
  assert.deepEqual(broken.frequencies, [1, Number.NaN, Number.NaN])
  assert.deepEqual(broken.eigenvalues, [])
  // 坏振型换成空数组但**不删**：阶次不能偏移（否则第 3 阶会顶成第 2 阶）。
  assert.equal(broken.modes.length, 3)
  assert.deepEqual(broken.modes[0], [1, 2])
  assert.deepEqual(broken.modes[1], [])
  assert.deepEqual(broken.modes[2], [])
  assert.deepEqual(broken.massParticipation, [])
})

test('normalizeBuckling：畸形输入返回 null，坏因子保留为 NaN 而不改阶次', () => {
  assert.equal(normalizeBuckling(null), null)
  assert.equal(normalizeBuckling([]), null)
  assert.deepEqual(normalizeBuckling({ factors: [2, 'x'], referenceCase: 3 }), {
    factors: [2, Number.NaN],
    referenceCase: '',
  })
  assert.deepEqual(normalizeBuckling({}), { factors: [], referenceCase: '' })
})
