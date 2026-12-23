import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_SPECTRUM_TARGET_MASS_RATIO } from './model.ts'
import { combinePerComponent, computeSpectrumResponse, cqcRho } from './solver.ts'
import type { ModalOutcome, SpectrumModeForces } from './solver.ts'
import type { ResponseSpectrumSpec, SpectrumCombineOptions } from './document.ts'

/**
 * 反应谱**模态组合**的数值对拍。
 *
 * 这些用例全部是**解析手算**：期望值由公式与 `Math.PI` 在测试里独立写出
 * （不调用被测代码的辅助函数），因此实现改错时它们会真的失败。
 *
 * 内核（femrs）只负责给出频率 / 振型 / 参与系数；组合方法与本层无关内核，
 * 所以对拍不需要 wasm，`node --test`（包内全部测试） 就能跑。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

/**
 * 造一份质量归一化模态结果。
 *
 * `factors[k]` 是第 k 阶在 X/Y/Z 三个方向的参与系数；`cumulative[k]` 是第 k 阶
 * 之后三方向的累计质量参与比。`totalMass` 取 1（本层只用它展示，不参与组合）。
 */
function modal(
  frequencies: readonly number[],
  modes: readonly (readonly number[])[],
  factors: readonly (readonly [number, number, number])[],
  cumulative: readonly (readonly [number, number, number])[],
): ModalOutcome {
  const numModes = frequencies.length
  const flatFactors: number[] = []
  const flatCumulative: number[] = []
  for (let mode = 0; mode < numModes; mode++) {
    const factor = factors[mode] ?? [0, 0, 0]
    const sum = cumulative[mode] ?? [0, 0, 0]
    flatFactors.push(factor[0], factor[1], factor[2])
    flatCumulative.push(sum[0], sum[1], sum[2])
  }
  const last = cumulative.at(-1) ?? [0, 0, 0]
  return {
    frequencies: [...frequencies],
    eigenvalues: frequencies.map((f) => (2 * Math.PI * f) ** 2),
    modes: modes.map((shape) => Float64Array.from(shape)),
    converged: true,
    participation: {
      factors: Float64Array.from(flatFactors),
      effectiveMass: Float64Array.from(flatFactors.map((value) => value * value)),
      cumulativeRatio: Float64Array.from(last),
      cumulativeRatios: Float64Array.from(flatCumulative),
      totalMass: Float64Array.from([1, 1, 1]),
      numModes,
      numDirs: 3,
    },
  }
}

function accel(points: readonly [number, number][], interpolation?: 'linear' | 'log-log'): ResponseSpectrumSpec {
  return {
    points: points.map(([period, value]) => ({ period, value })),
    kind: 'acceleration',
    ...(interpolation === undefined ? {} : { interpolation }),
  }
}

function displacement(
  points: readonly [number, number][],
  interpolation?: 'linear' | 'log-log',
): ResponseSpectrumSpec {
  return {
    points: points.map(([period, value]) => ({ period, value })),
    kind: 'displacement',
    ...(interpolation === undefined ? {} : { interpolation }),
  }
}

function options(
  spectrum: ResponseSpectrumSpec,
  extra: Partial<SpectrumCombineOptions> = {},
): SpectrumCombineOptions {
  return { method: 'SRSS', directions: [{ dir: 0, spectrum }], ...extra }
}

function close(actual: number, expected: number, tolerance: number, what: string): void {
  const scale = Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= tolerance * scale,
    `${what}：实际 ${actual}，期望 ${expected}（容差 ${tolerance}×量级 ${scale}）`,
  )
}

/** 造一份逐模端力 / 反力输入（未缩放；各阶共用同一 CSR 布局）。 */
function modeForces(
  endForceValues: readonly (readonly number[])[],
  reactionValues: readonly (readonly number[])[],
  extra: Partial<SpectrumModeForces> = {},
): SpectrumModeForces {
  const componentCount = endForceValues[0]?.length ?? 0
  return {
    endForces: endForceValues.map((values) => ({
      values: Float64Array.from(values),
      offsets: Uint32Array.from([0, componentCount]),
      elementIds: Uint32Array.from([7]),
      bases: ['local'] as const,
      types: ['frame3d'] as const,
    })),
    reactions: reactionValues.map((values) => Float64Array.from(values)),
    ...extra,
  }
}

/** 两自由度、两阶的测试模态（与 §2 的手算夹具一致）。 */
function twoDofModal(
  yParticipation = false,
): ModalOutcome {
  return modal(
    [1, 2],
    [
      [1, 0],
      [0, 1],
    ],
    yParticipation
      ? [
          [2, 1, 0],
          [1, 2, 0],
        ]
      : [
          [2, 0, 0],
          [1, 0, 0],
        ],
    yParticipation
      ? [
          [0.6, 0.5, 0],
          [1, 1, 0],
        ]
      : [
          [0.6, 0, 0],
          [1, 0, 0],
        ],
  )
}

/* ───────── 1. 单自由度：常数 S_a、Γ=1 ⇒ 位移 = S_a/ω² ───────── */

test('反应谱/单自由度：常数加速度谱、Γ=1 时位移 = S_a/ω²', () => {
  const frequency = 1
  const omega = 2 * Math.PI * frequency
  const sa = 2.5
  // φ = 1（单位质量、质量归一化），故 Γ = φᵀM·1 = 1。
  const result = computeSpectrumResponse(
    modal([frequency], [[1]], [[1, 0, 0]], [[1, 0, 0]]),
    options(accel([[0.01, sa], [10, sa]])),
  )
  const expected = sa / omega ** 2
  close(result.combined[0] ?? Number.NaN, expected, 1e-12, '单自由度位移')
  close(result.byDirection[0]?.combinedScalar ?? Number.NaN, expected, 1e-12, '单自由度标量响应')
  assert.equal(result.modesUsed, 1)
  assert.equal(result.byDirection[0]?.spectrumMax, sa)
  // 一个方向、系数缺省 1：合成结果就是该方向结果。
  assert.equal(result.combined.length, 1)
  assert.deepEqual(result.directionalFactors, [{ dir: 0, factor: 1 }])
})

/* ───────── 2. 两自由度：手算 SRSS / CQC；ζ→0 时 CQC ≈ SRSS ───────── */

test('反应谱/两自由度：SRSS 与 CQC 与手算一致', () => {
  // f = [1, 2] Hz ⇒ ω = [2π, 4π]，T = [1, 0.5] s。
  // 谱（linear，加速度）：(0.5 s, 3 m/s²) / (1.0 s, 2 m/s²)。
  // Γ = [2, 1]（X 向）。q1 = 2·2/(2π)² = 1/π²；q2 = 1·3/(4π)² = 3/(16π²)。
  const fixture = modal(
    [1, 2],
    [
      [1, 0],
      [0, 1],
    ],
    [
      [2, 0, 0],
      [1, 0, 0],
    ],
    [
      [0.6, 0, 0],
      [1, 0, 0],
    ],
  )
  const spectrum = accel([
    [0.5, 3],
    [1, 2],
  ], 'linear')
  const q1 = 1 / Math.PI ** 2
  const q2 = 3 / (16 * Math.PI ** 2)

  const srss = computeSpectrumResponse(fixture, options(spectrum, { method: 'SRSS' }))
  const expectedSrss = Math.sqrt(q1 ** 2 + q2 ** 2)
  close(srss.byDirection[0]?.combinedScalar ?? Number.NaN, expectedSrss, 1e-9, 'SRSS 标量')
  // 两个自由度各自只有一个振型参与：DOF0 = |φ1[0]·q1| = q1，DOF1 = q2。
  close(srss.combined[0] ?? Number.NaN, q1, 1e-9, 'SRSS DOF0')
  close(srss.combined[1] ?? Number.NaN, q2, 1e-9, 'SRSS DOF1')

  // CQC 手算：r = ω2/ω1 = 2，ζ = 0.05
  //   ρ = 8ζ²(1+r)r^{3/2} / [(1−r²)² + 4ζ²r(1+r)²]
  //     = 8·0.0025·3·2√2 / [9 + 0.18] = 0.169705627… / 9.18 = 0.0184864517…
  const r = 2
  const zeta = 0.05
  const rho =
    (8 * zeta ** 2 * (1 + r) * r ** 1.5) / ((1 - r ** 2) ** 2 + 4 * zeta ** 2 * r * (1 + r) ** 2)
  close(rho, 0.01848645179572674, 1e-15, 'ρ(2) 手算基准')
  const expectedCqc = Math.sqrt(q1 ** 2 + 2 * rho * q1 * q2 + q2 ** 2)
  const cqc = computeSpectrumResponse(fixture, options(spectrum, { method: 'CQC' }))
  close(cqc.byDirection[0]?.combinedScalar ?? Number.NaN, expectedCqc, 1e-9, 'CQC 标量')
  close(cqc.combined[0] ?? Number.NaN, q1, 1e-9, 'CQC DOF0')
  close(cqc.combined[1] ?? Number.NaN, q2, 1e-9, 'CQC DOF1')

  // ABS：Σ|q|。
  const abs = computeSpectrumResponse(fixture, options(spectrum, { method: 'ABS' }))
  close(abs.byDirection[0]?.combinedScalar ?? Number.NaN, q1 + q2, 1e-9, 'ABS 标量')
})

test('反应谱/两自由度：ζ→0 时 CQC 退化为 SRSS', () => {
  const fixture = modal(
    [1, 2],
    [
      [1, 0],
      [0, 1],
    ],
    [
      [2, 0, 0],
      [1, 0, 0],
    ],
    [
      [0.6, 0, 0],
      [1, 0, 0],
    ],
  )
  const spectrum = accel([
    [0.5, 3],
    [1, 2],
  ], 'linear')
  const srss = computeSpectrumResponse(fixture, options(spectrum, { method: 'SRSS' }))
  // ζ = 1e-9：ρ ≈ 1e-18，CQC 与 SRSS 的差应在 1e-6 以内（相对）。
  const cqc = computeSpectrumResponse(
    fixture,
    options(spectrum, { method: 'CQC', dampingRatio: 1e-9 }),
  )
  close(cqc.byDirection[0]?.combinedScalar ?? Number.NaN, srss.byDirection[0]?.combinedScalar ?? 0, 1e-6, 'ζ→0 CQC≈SRSS')
  // 反例：ζ = 0.05 时必须**明显不同**，否则这个测试证明不了 CQC 真的用了阻尼比。
  const damped = computeSpectrumResponse(
    fixture,
    options(spectrum, { method: 'CQC', dampingRatio: 0.05 }),
  )
  assert.notEqual(damped.byDirection[0]?.combinedScalar, srss.byDirection[0]?.combinedScalar)
})

test('反应谱/正幅值端力与反力：SRSS/CQC/ABS 复用同一套模态组合公式', () => {
  const fixture = twoDofModal()
  const spectrum = accel([[0.5, 3], [1, 2]], 'linear')
  const q1 = 1 / Math.PI ** 2
  const q2 = 3 / (16 * Math.PI ** 2)
  const rho =
    (8 * 0.05 ** 2 * (1 + 2) * 2 ** 1.5) /
    ((1 - 2 ** 2) ** 2 + 4 * 0.05 ** 2 * 2 * (1 + 2) ** 2)
  const forces = modeForces(
    [
      [1, 2],
      [3, 4],
    ],
    [
      [5, 6],
      [7, 8],
    ],
  )

  for (const method of ['SRSS', 'CQC', 'ABS'] as const) {
    const result = computeSpectrumResponse(fixture, options(spectrum, { method }), forces)
    const amplitude = result.amplitude
    const directionAmplitude = result.byDirection[0]?.amplitude
    assert.ok(amplitude.endForces, `${method} 应给出端力幅值`)
    assert.ok(amplitude.reactions, `${method} 应给出反力幅值`)
    assert.ok(directionAmplitude?.endForces, `${method} 逐方向应保留端力幅值`)
    assert.deepEqual(amplitude.omissions, [], `${method} 完整输入不应有缺项`)
    assert.deepEqual(amplitude.endForces.elementIds, Uint32Array.from([7]))
    assert.deepEqual(amplitude.endForces.offsets, Uint32Array.from([0, 2]))
    assert.deepEqual(amplitude.endForces.bases, ['local'])
    assert.deepEqual(amplitude.endForces.types, ['frame3d'])

    for (const component of [0, 1]) {
      const a1 = forces.endForces?.[0]?.values[component] ?? Number.NaN
      const a2 = forces.endForces?.[1]?.values[component] ?? Number.NaN
      const r1 = forces.reactions?.[0]?.[component] ?? Number.NaN
      const r2 = forces.reactions?.[1]?.[component] ?? Number.NaN
      const expected = (x1: number, x2: number): number => {
        if (method === 'ABS') return Math.abs(q1 * x1) + Math.abs(q2 * x2)
        if (method === 'SRSS') return Math.sqrt((q1 * x1) ** 2 + (q2 * x2) ** 2)
        return Math.sqrt(
          (q1 * x1) ** 2 + 2 * rho * q1 * x1 * q2 * x2 + (q2 * x2) ** 2,
        )
      }
      close(
        amplitude.endForces.values[component] ?? Number.NaN,
        expected(a1, a2),
        1e-9,
        `${method} 端力分量 ${component}`,
      )
      close(
        amplitude.reactions[component] ?? Number.NaN,
        expected(r1, r2),
        1e-9,
        `${method} 反力分量 ${component}`,
      )
      close(
        directionAmplitude.endForces.values[component] ?? Number.NaN,
        expected(a1, a2),
        1e-9,
        `${method} 逐方向端力分量 ${component}`,
      )
    }
  }
})

test('反应谱/多方向：端力与反力幅值按 directionalFactors 合成，逐方向保留', () => {
  const fixture = twoDofModal(true)
  const spectrum = accel([[0.5, 3], [1, 2]], 'linear')
  const forces = modeForces(
    [
      [1, 2],
      [3, 4],
    ],
    [
      [5, 6],
      [7, 8],
    ],
  )
  const result = computeSpectrumResponse(
    fixture,
    {
      method: 'SRSS',
      directions: [
        { dir: 0, spectrum, factor: 1 },
        { dir: 1, spectrum, factor: 0.3 },
      ],
    },
    forces,
  )
  const qX = [1 / Math.PI ** 2, 3 / (16 * Math.PI ** 2)]
  const qY = [1 / (2 * Math.PI ** 2), 3 / (8 * Math.PI ** 2)]
  const srss = (q: readonly number[], x1: number, x2: number): number =>
    Math.sqrt((q[0]! * x1) ** 2 + (q[1]! * x2) ** 2)
  const directionX = result.byDirection[0]?.amplitude
  const directionY = result.byDirection[1]?.amplitude
  assert.ok(directionX?.endForces && directionY?.endForces)
  assert.deepEqual(
    result.directionalFactors.map((entry) => [entry.dir, entry.factor]),
    [
      [0, 1],
      [1, 0.3],
    ],
  )
  for (const component of [0, 1]) {
    const x1 = forces.endForces?.[0]?.values[component] ?? Number.NaN
    const x2 = forces.endForces?.[1]?.values[component] ?? Number.NaN
    const r1 = forces.reactions?.[0]?.[component] ?? Number.NaN
    const r2 = forces.reactions?.[1]?.[component] ?? Number.NaN
    const ampX = srss(qX, x1, x2)
    const ampY = srss(qY, x1, x2)
    close(directionX.endForces.values[component] ?? Number.NaN, ampX, 1e-9, 'X 端力')
    close(directionY.endForces.values[component] ?? Number.NaN, ampY, 1e-9, 'Y 端力')
    close(
      result.amplitude.endForces?.values[component] ?? Number.NaN,
      ampX + 0.3 * ampY,
      1e-9,
      '多方向合成端力',
    )
    const reactionX = srss(qX, r1, r2)
    const reactionY = srss(qY, r1, r2)
    close(directionX.reactions?.[component] ?? Number.NaN, reactionX, 1e-9, 'X 反力')
    close(directionY.reactions?.[component] ?? Number.NaN, reactionY, 1e-9, 'Y 反力')
    close(
      result.amplitude.reactions?.[component] ?? Number.NaN,
      reactionX + 0.3 * reactionY,
      1e-9,
      '多方向合成反力',
    )
  }
})

test('反应谱/缺少逐模力：不产生力/反力幅值，omissions 说明原因', () => {
  const fixture = twoDofModal()
  const spectrum = accel([[0.5, 3], [1, 2]], 'linear')
  const noForces = computeSpectrumResponse(fixture, options(spectrum))
  assert.equal(noForces.amplitude.endForces, undefined)
  assert.equal(noForces.amplitude.reactions, undefined)
  assert.ok(noForces.amplitude.omissions.some((item) => item.quantity === 'end-forces'))
  assert.ok(noForces.amplitude.omissions.some((item) => item.quantity === 'reactions'))
  assert.equal(noForces.byDirection[0]?.amplitude.endForces, undefined)

  const partial = computeSpectrumResponse(
    fixture,
    options(spectrum),
    modeForces([[1, 2]], [[5, 6]]),
  )
  assert.equal(partial.amplitude.endForces, undefined)
  assert.equal(partial.amplitude.reactions, undefined)
  assert.ok(
    partial.amplitude.omissions.some(
      (item) => item.quantity === 'end-forces' && item.reason.includes('少于'),
    ),
  )

  const omitted = computeSpectrumResponse(
    fixture,
    options(spectrum),
    modeForces(
      [
        [1, 2],
        [3, 4],
      ],
      [
        [5, 0],
        [7, 0],
      ],
      { omittedReactionDofs: Uint32Array.from([1]) },
    ),
  )
  assert.ok(omitted.amplitude.reactions, '反力幅值应保留有效自由度分量')
  assert.deepEqual(Array.from(omitted.amplitude.omittedReactionDofs ?? []), [1])
  assert.ok(
    omitted.amplitude.omissions.some(
      (item) => item.quantity === 'reactions' && item.reason.includes('弹簧'),
    ),
  )
})

test('反应谱/方向系数必须非负', () => {
  const fixture = twoDofModal()
  const spectrum = accel([[0.5, 3], [1, 2]], 'linear')
  assert.throws(
    () =>
      computeSpectrumResponse(fixture, {
        method: 'SRSS',
        directions: [{ dir: 0, spectrum, factor: -0.3 }],
      }),
    /必须 ≥ 0|负系数/,
  )
})

/* ───────── 3. 悬臂：位移谱常数 ⇒ q_j = Γ_j·S_d；Γ 变号不影响 ───────── */

test('反应谱/悬臂：常数位移谱时各阶响应 = Γ_j·S_d，Γ 变号不影响结果', () => {
  // 两个"广义自由度"代表悬臂的两个振型；频率与振型随意但固定。
  const gamma1 = 1.2
  const gamma2 = -0.7
  const sd = 0.01
  const shape1 = [1, 0.5]
  const shape2 = [0.3, -1]
  const base = modal(
    [0.5, 4],
    [shape1, shape2],
    [
      [gamma1, 0, 0],
      [gamma2, 0, 0],
    ],
    [
      [0.55, 0, 0],
      [0.95, 0, 0],
    ],
  )
  const spectrum = displacement([
    [0.01, sd],
    [100, sd],
  ], 'linear')
  const result = computeSpectrumResponse(base, options(spectrum))
  const q1 = gamma1 * sd
  const q2 = gamma2 * sd
  close(result.byDirection[0]?.modalResponses[0] ?? Number.NaN, q1, 1e-12, 'q1')
  close(result.byDirection[0]?.modalResponses[1] ?? Number.NaN, q2, 1e-12, 'q2')
  // 手算逐自由度 SRSS。
  const dof0 = Math.sqrt((shape1[0]! * q1) ** 2 + (shape2[0]! * q2) ** 2)
  const dof1 = Math.sqrt((shape1[1]! * q1) ** 2 + (shape2[1]! * q2) ** 2)
  close(result.combined[0] ?? Number.NaN, dof0, 1e-12, 'SRSS DOF0')
  close(result.combined[1] ?? Number.NaN, dof1, 1e-12, 'SRSS DOF1')
  close(
    result.byDirection[0]?.combinedScalar ?? Number.NaN,
    Math.sqrt(q1 ** 2 + q2 ** 2),
    1e-12,
    'SRSS 标量',
  )

  // Γ 整体/单阶变号（内核振型符号任意）都不改变结果。
  for (const flipped of [
    modal(
      [0.5, 4],
      [shape1, shape2],
      [
        [-gamma1, 0, 0],
        [-gamma2, 0, 0],
      ],
      [
        [0.55, 0, 0],
        [0.95, 0, 0],
      ],
    ),
    modal(
      [0.5, 4],
      [shape1, shape2],
      [
        [gamma1, 0, 0],
        [-gamma2, 0, 0],
      ],
      [
        [0.55, 0, 0],
        [0.95, 0, 0],
      ],
    ),
    // 振型与 Γ 同时变号（这才是内核真正可能发生的情形）。
    modal(
      [0.5, 4],
      [shape1.map((v) => -v), shape2],
      [
        [-gamma1, 0, 0],
        [gamma2, 0, 0],
      ],
      [
        [0.55, 0, 0],
        [0.95, 0, 0],
      ],
    ),
  ]) {
    const other = computeSpectrumResponse(flipped, options(spectrum))
    for (let index = 0; index < result.combined.length; index++) {
      close(other.combined[index] ?? Number.NaN, result.combined[index] ?? Number.NaN, 1e-12, `Γ 变号 DOF${index}`)
    }
    close(
      other.byDirection[0]?.combinedScalar ?? Number.NaN,
      result.byDirection[0]?.combinedScalar ?? Number.NaN,
      1e-12,
      'Γ 变号标量',
    )
  }
})

/* ───────── 4. 截断：自动截断阶数 = 累计比首次 ≥ 目标的阶数 ───────── */

test('反应谱/截断：targetMassRatio 决定自动截断，maxModes 显式给出时按其使用', () => {
  const frequencies = [0.5, 1, 2, 5]
  const modes = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ]
  const factors = [
    [1, 0, 0],
    [1, 0, 0],
    [1, 0, 0],
    [1, 0, 0],
  ] as const
  // 逐阶累计参与比：第 1 阶 0.40、第 2 阶 0.70、第 3 阶 0.95、第 4 阶 1.00。
  const cumulative = [
    [0.4, 0.2, 0.1],
    [0.7, 0.5, 0.2],
    [0.95, 0.8, 0.3],
    [1.0, 1.0, 1.0],
  ] as const
  const fixture = modal(frequencies, modes, factors, cumulative)
  const spectrum = displacement([
    [0.01, 0.02],
    [100, 0.02],
  ], 'linear')

  const auto = computeSpectrumResponse(fixture, options(spectrum))
  assert.equal(auto.modesUsed, 3, '首次 ≥ 0.9 是第 3 阶')
  assert.equal(auto.targetMassRatio, DEFAULT_SPECTRUM_TARGET_MASS_RATIO)
  assert.equal(auto.massRatioByDir.length, 3, '三个方向的累计比都照给')
  close(auto.massRatioByDir[0] ?? Number.NaN, 0.95, 1e-12, 'X 向累计比')
  close(auto.massRatioByDir[1] ?? Number.NaN, 0.8, 1e-12, 'Y 向累计比（同一批模态下的实际值）')
  assert.equal(auto.warnings.length, 0)

  // 显式 maxModes：按其使用（不做自动截断），阶数不够时给 warning 而不是报错。
  const capped = computeSpectrumResponse(fixture, options(spectrum, { maxModes: 2 }))
  assert.equal(capped.modesUsed, 2)
  assert.ok(capped.warnings.some((warning) => warning.includes('累计质量参与比')), capped.warnings.join(' | '))
  const participationWarning = capped.warnings.find((warning) => warning.includes('累计质量参与比')) ?? ''
  assert.match(participationWarning, /模态工况/)
  assert.match(participationWarning, /numModes/)
  assert.doesNotMatch(
    participationWarning,
    /analysisOptions/,
    '警告应给文档层可操作项（模态工况 numModes / maxModes），不能指向 IR 内部的 analysisOptions',
  )

  // maxModes 超过 rank(M)：用 rank 并在 warning 说明。
  const oversized = computeSpectrumResponse(fixture, options(spectrum, { maxModes: 8 }))
  assert.equal(oversized.modesUsed, 4)
  assert.ok(oversized.warnings.some((warning) => warning.includes('rank(M)')), oversized.warnings.join(' | '))

  // 目标设为 1.0：最高阶才达到，4 阶全用。
  const full = computeSpectrumResponse(fixture, options(spectrum, { targetMassRatio: 1 }))
  assert.equal(full.modesUsed, 4)
})

/* ───────── 5. 多方向：X/Y 同谱、系数由用户给 ───────── */

test('反应谱/多方向：1.0X + 0.3Y 的合成系数生效且与手算一致', () => {
  // 两个模态分别只激励 X / Y 的自由度：φ1 = [1, 0]，φ2 = [0, 1]。
  const sd = 0.02
  const fixture = modal(
    [1, 3],
    [
      [1, 0],
      [0, 1],
    ],
    [
      [1, 0, 0],
      [0, 1, 0],
    ],
    [
      [1, 0.5, 0],
      [1, 1, 0],
    ],
  )
  const spectrum = displacement([
    [0.01, sd],
    [100, sd],
  ], 'linear')
  const result = computeSpectrumResponse(fixture, {
    method: 'SRSS',
    directions: [
      { dir: 0, spectrum, factor: 1 },
      { dir: 1, spectrum, factor: 0.3 },
    ],
  })
  // X 向只激励 DOF0，Y 向只激励 DOF1。
  close(result.byDirection[0]?.combos[0] ?? Number.NaN, sd, 1e-12, 'X DOF0')
  close(result.byDirection[0]?.combos[1] ?? Number.NaN, 0, 1e-12, 'X DOF1')
  close(result.byDirection[1]?.combos[0] ?? Number.NaN, 0, 1e-12, 'Y DOF0')
  close(result.byDirection[1]?.combos[1] ?? Number.NaN, sd, 1e-12, 'Y DOF1')
  close(result.combined[0] ?? Number.NaN, 1.0 * sd, 1e-12, '合成 DOF0')
  close(result.combined[1] ?? Number.NaN, 0.3 * sd, 1e-12, '合成 DOF1')
  assert.deepEqual(result.directionalFactors, [
    { dir: 0, factor: 1 },
    { dir: 1, factor: 0.3 },
  ])
  // 1.0X+0.3Y 是用户给的，不该有"缺系数"警告。
  assert.equal(result.warnings.length, 0)

  // 不给系数时按 1.0 参与合成，并**明确警告**"规范系数要用户给"。
  const defaulted = computeSpectrumResponse(fixture, {
    method: 'SRSS',
    directions: [
      { dir: 0, spectrum },
      { dir: 1, spectrum },
    ],
  })
  assert.deepEqual(defaulted.directionalFactors, [
    { dir: 0, factor: 1 },
    { dir: 1, factor: 1 },
  ])
  assert.ok(
    defaulted.warnings.some((warning) => warning.includes('多方向合成系数')),
    defaulted.warnings.join(' | '),
  )
})

/* ───────── 6. 谱插值：线性 / 对数-对数 与手算一致 ───────── */

test('反应谱/插值：linear 与 log-log 都按手算取值', () => {
  // 谱点 (0.5 s, 2)、(3 s, 8)；模态周期 T = 1 s 落在区间内。
  // linear：2 + (8−2)·(1−0.5)/(3−0.5) = 3.2
  // log-log：在 (ln T, ln S) 上线性 ⇒ exp(ln2 + ln4·ln2/ln6) = 3.4193109214…
  const frequency = 1
  const omega = 2 * Math.PI * frequency
  const fixture = modal([frequency], [[1]], [[1, 0, 0]], [[1, 0, 0]])

  const linear = computeSpectrumResponse(
    fixture,
    options(accel([[0.5, 2], [3, 8]], 'linear')),
  )
  close(linear.combined[0] ?? Number.NaN, 3.2 / omega ** 2, 1e-12, '线性插值')

  // 缺省插值 = linear（见 ResponseSpectrumSpec 的约定：不替用户假设对数坐标）。
  const defaulted = computeSpectrumResponse(fixture, options(accel([[0.5, 2], [3, 8]])))
  close(defaulted.combined[0] ?? Number.NaN, 3.2 / omega ** 2, 1e-12, '缺省 linear')

  const logLog = computeSpectrumResponse(
    fixture,
    options(accel([[0.5, 2], [3, 8]], 'log-log')),
  )
  close(logLog.combined[0] ?? Number.NaN, 3.419310921433032 / omega ** 2, 1e-12, 'log-log 显式')
})

test('反应谱/插值：周期落在谱覆盖范围外时按端点值外推并警告', () => {
  const fixture = modal([1], [[1]], [[1, 0, 0]], [[1, 0, 0]])
  const result = computeSpectrumResponse(
    fixture,
    options(displacement([[0.1, 0.02], [0.4, 0.03]], 'linear')),
  )
  // T = 1 s > 0.4 s：取末端值 0.03。
  close(result.byDirection[0]?.modalResponses[0] ?? Number.NaN, 0.03, 1e-12, '端点外推')
  assert.ok(
    result.warnings.some((warning) => warning.includes('谱覆盖范围')),
    result.warnings.join(' | '),
  )
})

/* ───────── 边界：缺参与系数 / 空方向 / 重复方向 / 零频 → 显式失败 ───────── */

test('反应谱/边界：缺参与系数、空方向、重复方向、零频都显式失败', () => {
  const noParticipation: ModalOutcome = {
    frequencies: [1],
    eigenvalues: [1],
    modes: [Float64Array.from([1])],
    converged: true,
  }
  assert.throws(
    () => computeSpectrumResponse(noParticipation, options(accel([[0.1, 1], [10, 1]]))),
    /参与系数/,
  )

  const fixture = modal([1], [[1]], [[1, 0, 0]], [[1, 0, 0]])
  assert.throws(
    () => computeSpectrumResponse(fixture, { method: 'SRSS', directions: [] }),
    /没有给任何方向/,
  )
  assert.throws(
    () =>
      computeSpectrumResponse(fixture, {
        method: 'SRSS',
        directions: [
          { dir: 0, spectrum: accel([[0.1, 1], [10, 1]]) },
          { dir: 0, spectrum: accel([[0.1, 2], [10, 2]]) },
        ],
      }),
    /同一方向/,
  )

  const zeroFrequency = modal([0, 1], [[1, 0], [0, 1]], [[1, 0, 0], [1, 0, 0]], [[0.5, 0, 0], [1, 0, 0]])
  assert.throws(
    () => computeSpectrumResponse(zeroFrequency, options(accel([[0.1, 1], [10, 1]]))),
    /频率/,
  )
  assert.throws(
    () => computeSpectrumResponse(fixture, options(accel([[0.1, 1], [10, 1]]), { method: 'CQC', dampingRatio: 1.2 })),
    /阻尼比/,
  )
  assert.throws(
    () => computeSpectrumResponse(fixture, options(accel([[0.1, 1], [10, 1]]), { maxModes: 0 })),
    /maxModes/,
  )
})

test('反应谱/CQC 相关系数：极端频率比不溢出且对称', () => {
  const rho = cqcRho(2 * Math.PI, 2 * Math.PI * 1e100, 0.05, false)
  assert.ok(Number.isFinite(rho), '极端频率比也必须得到有限相关系数')
  const swapped = cqcRho(2 * Math.PI * 1e100, 2 * Math.PI, 0.05, false)
  assert.ok(Math.abs(rho - swapped) <= Math.max(1, Math.abs(rho)) * 1e-15, 'ρ(j,k)=ρ(k,j)')
})

test('反应谱/逐分量组合：拦截非有限模态值，并报告 CQC 负二次型', () => {
  assert.throws(
    () =>
      combinePerComponent(
        'SRSS',
        [],
        [Float64Array.from([Number.NaN])],
        [1],
        1,
        1,
        '测试',
      ),
    /不是有限数值/,
  )
  const reports: number[] = []
  const values = combinePerComponent(
    'CQC',
    [
      [1, -2],
      [-2, 1],
    ],
    [Float64Array.from([1]), Float64Array.from([1])],
    [1, 1],
    2,
    1,
    '测试',
    (relative) => reports.push(relative),
  )
  assert.deepEqual(Array.from(values), [0], '负二次型按 0 处理，不返回 NaN')
  assert.ok(reports.some((relative) => relative > 1e-12), '负二次型必须报告')
})

test('反应谱/通用 omission 补全：同 quantity 已有来源说明时不重复追加', () => {
  const result = computeSpectrumResponse(
    twoDofModal(),
    options(accel([[0.5, 3], [1, 2]], 'linear')),
    {
      omissions: [
        { quantity: 'end-forces', reason: '内核已说明端力' },
        { quantity: 'reactions', reason: '内核已说明反力' },
      ],
    },
  )
  for (const quantity of ['end-forces', 'reactions'] as const) {
    const matches = result.amplitude.omissions.filter((item) => item.quantity === quantity)
    assert.equal(matches.length, 1, `${quantity} 只能有一条缺项`)
    assert.match(matches[0]?.reason ?? '', /内核已说明/)
  }
})
