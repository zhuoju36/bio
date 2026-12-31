/**
 * 弯矩-曲率 / PM 相关曲线（`moment-curvature.ts`）的对拍。
 *
 * 对拍基准都是**手算/解析值**，不是"上一次跑出来的数"：
 *
 * | 用例 | 解析基准 |
 * |---|---|
 * | 纯弹性 M-φ | `M/φ = E·I`（矩形 `I=bh³/12`） |
 * | 钢截面首屈服 | `M_y = W_e·f_y = b·h²/6·f_y` |
 * | 钢截面全塑性（ε 到 `epsU` 时） | `M ≈ W_pl·f_y = b·h²/4·f_y` |
 * | 极限曲率 | `φ_u = epsU/(h/2)`（N=0、双对称） |
 * | PM 方向角 90° | `M = h·b²/4·f_y` |
 * | 轴力范围 | `C = T = A·f_y` |
 * | 纤维密度收敛 | 峰值弯矩变化 < 0.5%（nY 20 → 80） |
 *
 * 容差写进每个断言，并在注释里说明量级（浮点舍入 / 数值积分误差）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { axialRange, momentCurvature, pmInteraction } from './moment-curvature.ts'
import type { FrameSection, StructMaterial } from './document.ts'

/** 相对误差断言。 */
function close(actual: number, expected: number, tolerance: number, what: string): void {
  const error = Math.abs(actual - expected) / Math.max(Math.abs(expected), 1)
  assert.ok(error <= tolerance, `${what}: 实际 ${actual}，期望 ${expected}，相对误差 ${error}`)
}

/** 断言抛错且消息包含全部关键字。 */
function throwsWith(run: () => unknown, keywords: readonly string[]): void {
  assert.throws(run, (error) => {
    const message = error instanceof Error ? error.message : String(error)
    for (const keyword of keywords) {
      assert.ok(message.includes(keyword), `错误消息应包含「${keyword}」，实际「${message}」`)
    }
    return true
  })
}

/* ─────────────────────────── 材料与截面夹具 ─────────────────────────── */

const ELASTIC: StructMaterial = {
  id: 'mat-elastic',
  name: 'E30',
  kind: 'other',
  elastic: { E: 30e6, nu: 0.2, density: 25 },
  constitutive: { kind: 'elastic', params: {} },
}

const STEEL: StructMaterial = {
  id: 'mat-steel',
  name: 'Q235',
  kind: 'steel',
  elastic: { E: 206e6, nu: 0.3, density: 78.5 },
  design: { fy: 235e3 },
  // η=0 理想弹塑性：ε=epsU 时的弯矩可以拿 W_pl·fy 对拍。
  constitutive: { kind: 'plastic', params: { hardeningRatio: 0 } },
}

const CONCRETE: StructMaterial = {
  id: 'mat-concrete',
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 30e6, nu: 0.2, density: 25 },
  design: { fc: 30e3 },
  constitutive: { kind: 'confined-concrete', params: {} },
}

const REBAR: StructMaterial = {
  id: 'mat-rebar',
  name: 'HRB400',
  kind: 'rebar',
  elastic: { E: 200e6, nu: 0.3, density: 78.5 },
  design: { fy: 400e3 },
  constitutive: { kind: 'plastic', params: { hardeningRatio: 0.01 } },
}

const MATERIALS = new Map<string, StructMaterial>([
  ['mat-elastic', ELASTIC],
  ['mat-steel', STEEL],
  ['mat-concrete', CONCRETE],
  ['mat-rebar', REBAR],
])

function rectSection(materialId: string, width: number, height: number): FrameSection {
  return {
    id: 'sec-rect',
    name: '矩形',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'steel', materialId, shape: 'rect', width, height }],
  }
}

/** 300×500 配筋矩形（上下各 3Φ20，保护层中心距边 60mm）。 */
const RC_SECTION: FrameSection = {
  id: 'sec-rc',
  name: 'RC 300×500',
  family: 'frame',
  kind: 'composite',
  parts: [
    {
      id: 'part-1',
      role: 'concrete',
      materialId: 'mat-concrete',
      shape: 'rect',
      width: 0.3,
      height: 0.5,
      offset: [0, 0],
    },
    {
      id: 'part-2',
      role: 'rebar',
      materialId: 'mat-rebar',
      shape: 'rebar-layer',
      barDiameter: 0.02,
      barCount: 3,
      positions: [
        [-0.1, 0.19],
        [0, 0.19],
        [0.1, 0.19],
      ],
      offset: [0, 0],
    },
    {
      id: 'part-3',
      role: 'rebar',
      materialId: 'mat-rebar',
      shape: 'rebar-layer',
      barDiameter: 0.02,
      barCount: 3,
      positions: [
        [-0.1, -0.19],
        [0, -0.19],
        [0.1, -0.19],
      ],
      offset: [0, 0],
    },
  ],
}

/** SRC 600×600：混凝土 + H400×400×13×21 + 四角 4Φ25。 */
const SRC_SECTION: FrameSection = {
  id: 'sec-src',
  name: 'SRC 600×600',
  family: 'frame',
  kind: 'composite',
  parts: [
    {
      id: 'part-1',
      role: 'concrete',
      materialId: 'mat-concrete',
      shape: 'rect',
      width: 0.6,
      height: 0.6,
      offset: [0, 0],
    },
    {
      id: 'part-2',
      role: 'steel',
      materialId: 'mat-steel',
      shape: 'I',
      height: 0.4,
      flangeWidth: 0.4,
      webThickness: 0.013,
      flangeThickness: 0.021,
      bottomFlangeWidth: 0.4,
      bottomFlangeThickness: 0.021,
      offset: [0, 0],
    },
    {
      id: 'part-3',
      role: 'rebar',
      materialId: 'mat-rebar',
      shape: 'rebar-layer',
      barDiameter: 0.025,
      barCount: 4,
      positions: [
        [-0.25, 0.25],
        [0.25, 0.25],
        [-0.25, -0.25],
        [0.25, -0.25],
      ],
      offset: [0, 0],
    },
  ],
}

/* ═══════════════════════ 纯弹性：M/φ = EI ═══════════════════════ */

test('纯弹性：每个点的 M/φ 精确等于 E·I（相对误差 < 1e-9）', () => {
  const width = 0.3
  const height = 0.5
  const section = rectSection('mat-elastic', width, height)
  const EI = (30e6 * width * height ** 3) / 12
  const result = momentCurvature({
    section,
    materials: MATERIALS,
    axialForce: 0,
    curvatureMax: 1e-4,
    steps: 5,
  })
  close(result.elasticStiffness, EI, 1e-12, '报告弹性刚度 EI')
  assert.equal(result.yieldMoment, undefined, '线弹性没有屈服点')
  assert.equal(result.ultimateCurvature, undefined, '线弹性没有极限应变')
  assert.equal(result.points.length, 5)
  for (const point of result.points) {
    if (point.curvature === 0) {
      assert.equal(point.moment, 0)
      continue
    }
    close(point.moment / point.curvature, EI, 1e-9, `φ=${point.curvature} 处 M/φ`)
    assert.equal(point.state, 'elastic')
    close(point.eps0, 0, 1e-9, 'N=0 纯弯的中性轴在形心（ε0≈0）')
  }
})

/* ═══════════════════ 钢截面：屈服弯矩 / 全塑性 ═══════════════════ */

test('钢截面：屈服弯矩 = W_e·fy（弹性口径），极限弯矩 ≈ W_pl·fy', () => {
  const width = 0.2
  const height = 0.4
  const section = rectSection('mat-steel', width, height)
  const fy = 235e3
  const epsU = 0.05
  const Wely = (width * height ** 2) / 6
  const Wpl = (width * height ** 2) / 4
  const result = momentCurvature({ section, materials: MATERIALS, axialForce: 0, steps: 11 })

  // 屈服弯矩：二分细化到 1e-12 相对精度，与解析 W_e·fy 只差浮点累加。
  close(result.yieldMoment ?? Number.NaN, Wely * fy, 1e-9, '屈服弯矩 = W_e·fy')
  close(result.yieldCurvature ?? Number.NaN, fy / 206e6 / (height / 2), 1e-9, '屈服曲率 = εy/(h/2)')

  // 极限：ε 到 epsU 时 W_pl·fy 的 99.97%（弹性核心仍在，差 0.03%）。
  close(result.ultimateMoment ?? Number.NaN, Wpl * fy, 2e-3, '极限弯矩 ≈ W_pl·fy')
  close(result.ultimateCurvature ?? Number.NaN, epsU / (height / 2), 1e-6, '极限曲率 = epsU/(h/2)')
  close(result.peakMoment, Wpl * fy, 2e-3, '峰值弯矩（ε=epsU 处）≈ W_pl·fy')
  assert.equal(result.peakCurvature, result.ultimateCurvature, '峰值就在极限点')

  // 中性轴在形心、残差收敛。
  for (const point of result.points) {
    if (point.curvature > 0) close(point.neutralAxis ?? Number.NaN, 0, 1e-9, 'N=0 中性轴在形心')
    assert.ok(
      (point.residual ?? Number.POSITIVE_INFINITY) <= 1e-6 * Math.max(1e-3, 0),
      `residual 应满足容差，实际 ${point.residual}`,
    )
  }
  // 状态：从 elastic 过渡到 yielding，最后 ultimate。
  assert.equal(result.points[0]?.state, 'elastic')
  assert.ok(result.points.some((point) => point.state === 'yielding'))
  assert.equal(result.points[result.points.length - 1]?.state, 'ultimate')
})

test('钢截面：轴力范围（均匀应变）= A·fy，缺省 PM 水平都可行', () => {
  const section = rectSection('mat-steel', 0.2, 0.4)
  const range = axialRange(section, MATERIALS)
  close(range.compression, 0.2 * 0.4 * 235e3, 1e-9, '轴压上界 = A·fy')
  close(range.tension, 0.2 * 0.4 * 235e3, 1e-9, '轴拉上界 = A·fy')
})

/* ═══════════════ 混凝土 N=0：上升 → 峰值 → 下降 ═══════════════ */

test('混凝土矩形截面 N=0：M-φ 先上升、过峰值后单调下降（开裂后无受压极限）', () => {
  const section = rectSection('mat-concrete', 0.3, 0.5)
  const result = momentCurvature({
    section,
    materials: MATERIALS,
    axialForce: 0,
    curvatureMax: 0.01,
    steps: 200,
  })
  const moments = result.points.map((point) => point.moment)
  let peakIndex = 0
  for (const [index, moment] of moments.entries()) {
    if (moment > (moments[peakIndex] ?? Number.NEGATIVE_INFINITY)) peakIndex = index
  }
  assert.ok(peakIndex > 0, '峰值不能在 φ=0')
  assert.ok(peakIndex < moments.length - 1, '峰值后必须还能看到下降段')
  for (let index = 1; index <= peakIndex; index++) {
    assert.ok(
      (moments[index] ?? 0) >= (moments[index - 1] ?? 0) - 1e-12,
      `峰值前应单调上升（第 ${index} 点 ${moments[index]} < 前一点 ${moments[index - 1]}）`,
    )
  }
  for (let index = peakIndex + 1; index < moments.length; index++) {
    assert.ok(
      (moments[index] ?? 0) <= (moments[index - 1] ?? 0) + 1e-12,
      `峰值后应单调下降（第 ${index} 点 ${moments[index]} > 前一点 ${moments[index - 1]}）`,
    )
  }
  // 开裂后受拉区退出工作：状态是 cracked，且没有材料提供受压极限（受压区高度随
  // 曲率收缩，压应变渐近小于 ecu），所以不给 ultimateCurvature。
  assert.equal(result.points[1]?.state, 'elastic')
  assert.equal(result.ultimateCurvature, undefined, '无筋混凝土没有受压极限状态')
  assert.equal(result.yieldMoment, undefined, '混凝土没有屈服应变')
  // 峰值量级：ft = 0.1·fc = 3 MPa，开裂弯矩 Mcr ≈ ft·b·h²/6 = 37.5 kN·m；
  // 受拉软化让峰值抬到 ~53 kN·m（同一模型 400 步的收敛值）。
  assert.ok(
    result.peakMoment > 50 && result.peakMoment < 56,
    `峰值弯矩应在 50–56 kN·m，实际 ${result.peakMoment}`,
  )
})

/* ═══════════════════ 纤维密度收敛 ═══════════════════ */

test('纤维密度收敛：nY 20 → 80，SRC 峰值弯矩变化 < 0.5%', () => {
  const peakOf = (nY: number): number => {
    const section: FrameSection = {
      ...SRC_SECTION,
      parts: SRC_SECTION.parts.map((part) =>
        part.shape === 'I' ? { ...part, fiber: { nY, nZ: 2 } } : part,
      ),
    }
    return momentCurvature({ section, materials: MATERIALS, steps: 40 }).peakMoment
  }
  const coarse = peakOf(20)
  const medium = peakOf(40)
  const fine = peakOf(80)
  close(medium, coarse, 0.005, `nY 20 → 40 峰值弯矩变化 < 0.5%（${coarse} → ${medium}）`)
  close(fine, coarse, 0.005, `nY 20 → 80 峰值弯矩变化 < 0.5%（${coarse} → ${fine}）`)
})

/* ═══════════════════ RC / SRC 行为 ═══════════════════ */

test('RC 300×500 N=0：先开裂、钢材屈服、混凝土压坏（有 ultimateCurvature）', () => {
  const result = momentCurvature({ section: RC_SECTION, materials: MATERIALS, steps: 40 })
  assert.ok(result.points.some((point) => point.state === 'cracked'), '应先出现开裂状态')
  assert.ok(result.yieldMoment !== undefined, '钢筋屈服 ⇒ 有屈服弯矩')
  assert.ok(result.ultimateCurvature !== undefined, '混凝土压坏 ⇒ 有极限曲率')
  // 峰值可能略早于极限（钢材硬化 vs 混凝土软化的竞争），但应几乎重合。
  close(
    result.peakMoment,
    result.ultimateMoment ?? Number.NaN,
    2e-3,
    '峰值与极限弯矩相差 < 0.2%',
  )
  // 量级校核：单筋梁 M_u ≈ A_s·fy·(h−2a) = 942mm²·400MPa·0.38m ≈ 143 kN·m。
  assert.ok(
    result.peakMoment > 120 && result.peakMoment < 200,
    `RC 峰值弯矩应在 120–200 kN·m，实际 ${result.peakMoment}`,
  )
  for (const point of result.points) {
    assert.ok((point.residual ?? 1) <= 1e-5, `residual 应收敛，实际 ${point.residual}`)
  }
})

/* ═══════════════════ PM 相关曲线 ═══════════════════ */

test('PM（钢截面）：含 N=0 纯弯点，受压水平弯矩单调递减', () => {
  const section = rectSection('mat-steel', 0.2, 0.4)
  const result = pmInteraction({ section, materials: MATERIALS, curvatureSteps: 15 })
  const fy = 235e3
  const Wpl = (0.2 * 0.4 ** 2) / 4
  // 缺省水平：0 + 4 个受压 + 2 个受拉。
  assert.equal(result.axialForceLevels.length, 7)
  assert.equal(result.points.length, 7, '一个方向角 × 7 个轴力水平')
  assert.equal(result.axialForceLevels[0], 0, '必须含 N=0 纯弯')
  close(result.compressionCapacity, 0.2 * 0.4 * fy, 1e-9, '轴压上界')
  close(result.tensionCapacity, 0.2 * 0.4 * fy, 1e-9, '轴拉上界')
  const pureBending = result.points.find((point) => point.axialForce === 0)
  assert.ok(pureBending !== undefined)
  close(pureBending.moment, Wpl * fy, 2e-3, 'N=0 的 PM 弯矩 ≈ W_pl·fy')
  close(pureBending.curvature, 0.05 / 0.2, 1e-6, 'N=0 达到极限曲率')
  const compression = result.points.filter((point) => point.axialForce < 0)
  for (let index = 1; index < compression.length; index++) {
    assert.ok(
      (compression[index]?.moment ?? 0) <= (compression[index - 1]?.moment ?? 0) + 1e-9,
      `轴压越大弯矩越小（第 ${index} 点 ${compression[index]?.moment}）`,
    )
  }
})

test('PM 方向角：绕高度轴（90°）的弯矩 = h·b²/4·fy', () => {
  const section = rectSection('mat-steel', 0.2, 0.4)
  const result = pmInteraction({
    section,
    materials: MATERIALS,
    curvatureSteps: 15,
    angles: [0, Math.PI / 2],
  })
  assert.equal(result.angles.length, 2)
  assert.equal(result.points.length, 14)
  const pure = result.points.filter((point) => point.axialForce === 0)
  assert.equal(pure.length, 2)
  const [alongWidth, alongHeight] = pure
  close(alongWidth?.moment ?? Number.NaN, (0.2 * 0.4 ** 2) / 4 * 235e3, 2e-3, 'θ=0 绕宽度轴')
  close(alongHeight?.moment ?? Number.NaN, (0.4 * 0.2 ** 2) / 4 * 235e3, 2e-3, 'θ=π/2 绕高度轴')
})

test('PM（RC）：轴压提高抗弯、接近轴压上界时弯矩回落', () => {
  const result = pmInteraction({ section: RC_SECTION, materials: MATERIALS, curvatureSteps: 15 })
  const pure = result.points.find((point) => point.axialForce === 0)
  assert.ok(pure !== undefined, '必须有 N=0 点')
  const maxCompression = result.points
    .filter((point) => point.axialForce < 0)
    .reduce((best, point) => (Math.abs(point.axialForce) > Math.abs(best.axialForce) ? point : best))
  // 一定轴压下抗弯高于纯弯；接近轴压上界时低于纯弯。
  const smallCompression = result.points
    .filter((point) => point.axialForce < 0)
    .reduce((best, point) => (Math.abs(point.axialForce) < Math.abs(best.axialForce) ? point : best))
  assert.ok(
    smallCompression.moment > pure.moment,
    `小轴压应提高抗弯：${smallCompression.moment} vs ${pure.moment}`,
  )
  assert.ok(
    maxCompression.moment < pure.moment,
    `接近轴压上界时抗弯应回落：${maxCompression.moment} vs ${pure.moment}`,
  )
  assert.ok(result.compressionCapacity > 0 && result.tensionCapacity > 0)
})

/* ═══════════════════ 显式失败 ═══════════════════ */

test('显式失败：坏 steps / curvatureMax / 超可行轴力 / 弹性本构 PM', () => {
  const steelSection = rectSection('mat-steel', 0.2, 0.4)
  throwsWith(
    () => momentCurvature({ section: steelSection, materials: MATERIALS, steps: 1 }),
    ['steps', '≥ 2'],
  )
  throwsWith(
    () =>
      momentCurvature({
        section: steelSection,
        materials: MATERIALS,
        steps: 5,
        curvatureMax: 0,
      }),
    ['curvatureMax'],
  )
  // 轴力远超轴压上界（18800 kN）：φ=0 就超材料极限或平衡无解。
  throwsWith(
    () =>
      momentCurvature({
        section: steelSection,
        materials: MATERIALS,
        axialForce: -1e6,
        steps: 5,
      }),
    ['轴力', '可行范围'],
  )
  // 线弹性截面没有强度上界，PM 无定义（不拿弹性外推当承载力）。
  throwsWith(
    () =>
      pmInteraction({
        section: rectSection('mat-elastic', 0.3, 0.5),
        materials: MATERIALS,
        curvatureSteps: 10,
      }),
    ['elastic', '强度'],
  )
  throwsWith(
    () => pmInteraction({ section: steelSection, materials: MATERIALS, angles: [] }),
    ['angles'],
  )
  throwsWith(
    () =>
      pmInteraction({
        section: steelSection,
        materials: MATERIALS,
        axialForces: [-1e6],
      }),
    ['PM', '轴力'],
  )
})
