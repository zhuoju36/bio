import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  combineCaseResults,
  combineCaseResultsWithResponseSpectrum,
  isEnvelopeCaseResult,
  normalizeCombinationResultFields,
} from './result-combination.ts'
import type {
  CaseResult,
  ElementEndDisplacements,
  SpectrumAmplitude,
  SpectrumOutcome,
} from './solver.ts'

/** 一张最小的端位移表：两个 frame3d 单元、每段 12 个分量。 */
function endDisplacements(values: readonly number[]): ElementEndDisplacements {
  return {
    values: Float64Array.from(values),
    offsets: Uint32Array.from([0, 12, 24]),
    elementIds: Uint32Array.from([1, 2]),
    bases: ['local', 'local'],
    types: ['frame3d', 'frame3d'],
  }
}

/** 24 个端位移分量：用序号构造，便于逐位核对合成结果。 */
function samples(scale: number): readonly number[] {
  return Array.from({ length: 24 }, (_, index) => (index + 1) * scale)
}

function close(actual: number | undefined, expected: number, tolerance: number, what: string): void {
  assert.ok(
    actual !== undefined && Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)),
    `${what}：实际 ${String(actual)}，期望 ${expected}`,
  )
}

function source(overrides: Partial<CaseResult> = {}): CaseResult {
  return {
    displacements: Float64Array.from([1, 2]),
    reactions: Float64Array.from([3, 4]),
    ...overrides,
  }
}

test('组合就地累加不修改来源数组，结果也与来源不共享内存', () => {
  const dead = source({ displacements: Float64Array.from([1, 2]) })
  const wind = source({ displacements: Float64Array.from([3, 4]) })
  const combined = combineCaseResults(
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
    { 恒载: dead, 风载: wind },
  )
  assert.deepEqual(Array.from(dead.displacements ?? []), [1, 2])
  assert.deepEqual(Array.from(wind.displacements ?? []), [3, 4])
  assert.notEqual(combined.displacements, dead.displacements)
  assert.notEqual(combined.displacements, wind.displacements)
  assert.deepEqual(Array.from(combined.displacements ?? []), [1.2 + 1.4 * 3, 1.2 * 2 + 1.4 * 4])
})

test('组合端位移：linear-add 按系数逐位线性合成（与位移/端力同一口径）', () => {
  const dead = endDisplacements(samples(1))
  const wind = endDisplacements(samples(2))
  const combined = combineCaseResults(
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
    {
      恒载: source({ elementEndDisplacements: dead }),
      风载: source({ elementEndDisplacements: wind }),
    },
  )
  const table = combined.elementEndDisplacements
  assert.ok(table, '来源都有端位移时组合必须下发该字段')
  assert.deepEqual(Array.from(table.offsets), [0, 12, 24])
  assert.deepEqual(Array.from(table.elementIds), [1, 2])
  assert.deepEqual(table.bases, ['local', 'local'])
  assert.deepEqual(table.types, ['frame3d', 'frame3d'])
  // 1.2×(i+1) + 1.4×2×(i+1) = 4.0×(i+1)：逐位、不是只算总数。
  for (let i = 0; i < 24; i++) {
    const expected = 4 * (i + 1)
    assert.ok(
      Math.abs(table.values[i]! - expected) <= 1e-9 * expected,
      `第 ${i} 个端位移分量 ${String(table.values[i])} ≠ ${expected}`,
    )
  }
})

test('组合端位移：无释放模型（来源都没有该字段）不引入字段，不是空表', () => {
  const combined = combineCaseResults(
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1, 风载: 1 } },
    { 恒载: source(), 风载: source() },
  )
  assert.equal(Object.hasOwn(combined, 'elementEndDisplacements'), false)
  assert.equal(
    'elementEndDisplacements' in JSON.parse(JSON.stringify(combined)),
    false,
    'JSON 往返后也必须真的没有这个键',
  )
})

test('组合端位移：部分来源缺该字段 → 显式失败（不按 0 补）', () => {
  assert.throws(
    () =>
      combineCaseResults(
        { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1, 风载: 1 } },
        {
          恒载: source({ elementEndDisplacements: endDisplacements(samples(1)) }),
          风载: source(),
        },
      ),
    /端位移来源不一致[\s\S]*风载[\s\S]*不会把缺的按 0 补/,
  )
})

test('组合端位移：CSR 布局不一致 → 显式失败，不按下标硬加', () => {
  const reference = endDisplacements(samples(1))
  const differentOffsets: ElementEndDisplacements = {
    ...reference,
    offsets: Uint32Array.from([0, 13, 24]),
  }
  assert.throws(
    () =>
      combineCaseResults(
        { name: '基本组合', kind: 'linear-add', factors: { 恒载: 0.5, 风载: 0.5 } },
        {
          恒载: source({ elementEndDisplacements: reference }),
          风载: source({ elementEndDisplacements: differentOffsets }),
        },
      ),
    /端位移布局不一致[\s\S]*偏移/,
  )

  const differentIds: ElementEndDisplacements = {
    ...reference,
    elementIds: Uint32Array.from([1, 3]),
  }
  assert.throws(
    () =>
      combineCaseResults(
        { name: '基本组合', kind: 'linear-add', factors: { 恒载: 0.5, 风载: 0.5 } },
        {
          恒载: source({ elementEndDisplacements: reference }),
          风载: source({ elementEndDisplacements: differentIds }),
        },
      ),
    /端位移布局不一致[\s\S]*单元 id/,
  )
})

test('组合端位移：envelope 与 absolute-add 沿用同一套分量合成规则', () => {
  const positive = endDisplacements(Array.from({ length: 24 }, () => 2))
  const negative = endDisplacements(Array.from({ length: 24 }, () => -5))
  const envelope = combineCaseResults(
    { name: '包络', kind: 'envelope', factors: { 恒载: 1, 风载: 1 } },
    {
      恒载: source({ elementEndDisplacements: positive }),
      风载: source({ elementEndDisplacements: negative }),
    },
  )
  assert.ok(envelope.elementEndDisplacements)
  assert.ok(
    envelope.elementEndDisplacements.values.every((value) => value === -5),
    'envelope 保留绝对值更大的一支的符号',
  )

  const absolute = combineCaseResults(
    { name: '绝对值', kind: 'absolute-add', factors: { 恒载: 1, 风载: 1 } },
    {
      恒载: source({ elementEndDisplacements: positive }),
      风载: source({ elementEndDisplacements: negative }),
    },
  )
  assert.ok(absolute.elementEndDisplacements)
  assert.ok(
    absolute.elementEndDisplacements.values.every((value) => value === 7),
    'absolute-add = Σ|f·值|',
  )
})

/* ─────────────────── ADR-0075：含 RSA 的 linear-add 包络 ─────────────────── */

function amplitudeTable(
  values: readonly number[],
  elementIds: readonly number[] = [1],
): {
  readonly values: Float64Array
  readonly offsets: Uint32Array
  readonly elementIds: Uint32Array
  readonly bases: readonly ('local' | 'global')[]
  readonly types: readonly string[]
} {
  return {
    values: Float64Array.from(values),
    offsets: Uint32Array.from([0, values.length]),
    elementIds: Uint32Array.from(elementIds),
    bases: ['local'],
    types: ['frame3d'],
  }
}

function spectrumOutcome(overrides: {
  readonly combined?: readonly number[]
  readonly amplitude?: SpectrumAmplitude
  readonly directions?: readonly (0 | 1 | 2)[]
  readonly byDirectionDirs?: readonly (0 | 1 | 2)[]
  readonly useByDirection?: boolean
} = {}): SpectrumOutcome {
  const directions = overrides.directions ?? [0]
  const directionalFactors = directions.map((dir) => ({ dir, factor: 1 as const }))
  const byDirectionDirs =
    overrides.byDirectionDirs ?? (overrides.useByDirection === true ? directions : [])
  const byDirection = byDirectionDirs.map(
    (dir) => ({ dir }) as unknown as SpectrumOutcome['byDirection'][number],
  )
  return {
    method: 'SRSS',
    dampingRatio: 0.05,
    modesUsed: 1,
    massRatioByDir: [1, 0, 0],
    targetMassRatio: 0.9,
    periodRange: { min: 1, max: 1 },
    byDirection,
    combined: Float64Array.from(overrides.combined ?? [0]),
    directionalFactors,
    warnings: [],
    amplitude: overrides.amplitude ?? { omissions: [] },
  }
}

test('包络：静力 + RSA 的 min/max/governing（含端力与反力）', () => {
  const staticResult: CaseResult = {
    displacements: Float64Array.from([10, 20]),
    reactions: Float64Array.from([100, 200]),
    localEndForces: amplitudeTable([-5, 6]),
  }
  const spectrum = spectrumOutcome({
    combined: [1, 2],
    amplitude: {
      endForces: amplitudeTable([3, 4]),
      reactions: Float64Array.from([7, 8]),
      omissions: [],
    },
  })
  const envelope = combineCaseResultsWithResponseSpectrum(
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 反应谱: 0.5 } },
    { staticResults: { 恒载: staticResult }, spectra: { 反应谱: spectrum } },
  )
  assert.equal(envelope.kind, 'envelope')
  assert.equal(isEnvelopeCaseResult(envelope), true)
  assert.deepEqual(
    envelope.sources.map((source) => [source.name, source.factor, source.kind]),
    [
      ['恒载', 1.2, 'static'],
      ['反应谱', 0.5, 'response-spectrum'],
    ],
  )
  // S=[12,24]，R=0.5×[1,2]=[0.5,1]；reactions 同理；端力 S=-6,7.2，R=1.5,2。
  assert.deepEqual(Array.from(envelope.min.displacements ?? []), [11.5, 23])
  assert.deepEqual(Array.from(envelope.max.displacements ?? []), [12.5, 25])
  assert.deepEqual(Array.from(envelope.governing.displacements ?? []), [12.5, 25])
  assert.deepEqual(Array.from(envelope.min.reactions ?? []), [116.5, 236])
  assert.deepEqual(Array.from(envelope.max.reactions ?? []), [123.5, 244])
  close(Array.from(envelope.min.localEndForces?.values ?? [])[0], -7.5, 1e-12, 'min 端力 0')
  close(Array.from(envelope.min.localEndForces?.values ?? [])[1], 5.2, 1e-12, 'min 端力 1')
  close(Array.from(envelope.max.localEndForces?.values ?? [])[0], -4.5, 1e-12, 'max 端力 0')
  close(Array.from(envelope.max.localEndForces?.values ?? [])[1], 9.2, 1e-12, 'max 端力 1')
  close(
    Array.from(envelope.governing.localEndForces?.values ?? [])[0],
    -7.5,
    1e-12,
    'governing 端力 0',
  )
  close(
    Array.from(envelope.governing.localEndForces?.values ?? [])[1],
    9.2,
    1e-12,
    'governing 端力 1',
  )
  assert.deepEqual(envelope.omissions, [])
  assert.deepEqual(
    Array.from(envelope.governing.localEndForces?.elementIds ?? []),
    [1],
  )
  assert.deepEqual(envelope.governing.localEndForces?.bases, ['local'])
  assert.deepEqual(envelope.governing.localEndForces?.types, ['frame3d'])
})

test('包络：多 RSA 来源按 |factor| 相加，governing 逐分量取绝对值较大支', () => {
  const envelope = combineCaseResultsWithResponseSpectrum(
    {
      name: '多谱组合',
      kind: 'linear-add',
      factors: { 恒载: 1, 谱A: 1, 谱B: -2 },
    },
    {
      staticResults: {
        恒载: {
          displacements: Float64Array.from([-5, 5]),
          reactions: Float64Array.from([0, 0]),
        },
      },
      spectra: {
        谱A: spectrumOutcome({ combined: [1, 0] }),
        谱B: spectrumOutcome({ combined: [0, 1] }),
      },
    },
  )
  // S=[-5,5]，R=1×[1,0]+2×[0,1]=[1,2] ⇒ min=[-6,3]，max=[-4,7]。
  assert.deepEqual(Array.from(envelope.min.displacements ?? []), [-6, 3])
  assert.deepEqual(Array.from(envelope.max.displacements ?? []), [-4, 7])
  // 分量 0 的 |min|=6 > |max|=4 → 取 min；分量 1 的 |max|=7 > |min|=3 → 取 max。
  assert.deepEqual(Array.from(envelope.governing.displacements ?? []), [-6, 7])
})

test('包络：RSA-only 走 −R / +R，tie-break 相等取 max，-0 归一', () => {
  const envelope = combineCaseResultsWithResponseSpectrum(
    { name: '仅反应谱', kind: 'linear-add', factors: { 反应谱: 1 } },
    {
      staticResults: {},
      spectra: { 反应谱: spectrumOutcome({ combined: [2, 0] }) },
    },
  )
  assert.deepEqual(Array.from(envelope.min.displacements ?? []), [-2, 0])
  assert.deepEqual(Array.from(envelope.max.displacements ?? []), [2, 0])
  assert.deepEqual(Array.from(envelope.governing.displacements ?? []), [2, 0])
  assert.equal(Object.is(envelope.min.displacements?.[1], -0), false, '-0 必须归一为 0')
  // 没有逐模力/反力幅值时不能伪造；整量省略并说明。
  assert.equal(envelope.min.localEndForces, undefined)
  assert.equal(envelope.min.reactions, undefined)
  assert.ok(envelope.omissions.some((item) => item.quantity === 'end-forces'))
  assert.ok(envelope.omissions.some((item) => item.quantity === 'reactions'))
})

test('包络：其它组合 kind 引用 RSA 显式拒绝', () => {
  for (const kind of ['absolute-add', 'envelope', 'srss'] as const) {
    assert.throws(
      () =>
        combineCaseResultsWithResponseSpectrum(
          { name: '错', kind, factors: { 反应谱: 1 } },
          { staticResults: {}, spectra: { 反应谱: spectrumOutcome() } },
        ),
      /只允许 RSA 参与 linear-add/,
      kind,
    )
  }
})

test('包络：RSA 缺逐模力/反力时不产生假包络，缺项进入 omissions', () => {
  const staticResult: CaseResult = {
    displacements: Float64Array.from([1, 2]),
    reactions: Float64Array.from([3, 4]),
    localEndForces: amplitudeTable([5, 6]),
  }
  const spectrum = spectrumOutcome({
    combined: [1, 2],
    amplitude: {
      omissions: [
        { quantity: 'end-forces', reason: '内核未提供逐模端力' },
        { quantity: 'reactions', reason: '内核未提供逐模反力' },
      ],
    },
  })
  const envelope = combineCaseResultsWithResponseSpectrum(
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1, 反应谱: 1 } },
    { staticResults: { 恒载: staticResult }, spectra: { 反应谱: spectrum } },
  )
  assert.ok(envelope.min.displacements, '位移包络仍应生成')
  assert.equal(envelope.min.localEndForces, undefined)
  assert.equal(envelope.max.localEndForces, undefined)
  assert.equal(envelope.min.reactions, undefined)
  assert.ok(envelope.omissions.some((item) => item.quantity === 'end-forces'))
  assert.ok(envelope.omissions.some((item) => item.quantity === 'reactions'))
  assert.equal(
    envelope.omissions.some(
      (item) => item.quantity === 'end-forces' && item.source === '反应谱',
    ),
    true,
  )
})

test('包络：旧 RSA 结果缺 amplitude 时仍能算位移包络，但力/反力明确需重算', () => {
  const legacy = {
    ...spectrumOutcome({ combined: [1, 2] }),
    amplitude: undefined,
  } as unknown as SpectrumOutcome
  const envelope = combineCaseResultsWithResponseSpectrum(
    { name: '基本组合', kind: 'linear-add', factors: { 反应谱: 1 } },
    { staticResults: {}, spectra: { 反应谱: legacy } },
  )
  assert.deepEqual(Array.from(envelope.min.displacements ?? []), [-1, -2])
  assert.ok(
    envelope.omissions.some(
      (item) => item.quantity === 'end-forces' && /重新求解/.test(item.reason),
    ),
  )
})

test('组合来源只读自有非 undefined 键：原型链键和显式 undefined 都按未求解处理', () => {
  assert.throws(
    () =>
      combineCaseResults(
        { name: 'C', kind: 'linear-add', factors: { constructor: 1 } },
        {},
      ),
    /未求解的工况/,
  )
  assert.throws(
    () =>
      combineCaseResults(
        { name: 'C', kind: 'linear-add', factors: { E: 1 } },
        { E: undefined } as unknown as Readonly<Record<string, CaseResult>>,
      ),
    /未求解的工况/,
  )

  const spectrum = spectrumOutcome({ combined: [1, 2] })
  assert.throws(
    () =>
      combineCaseResultsWithResponseSpectrum(
        { name: 'R', kind: 'linear-add', factors: { E: 1, 谱: 1 } },
        {
          staticResults: { E: undefined } as unknown as Readonly<Record<string, CaseResult>>,
          spectra: { 谱: spectrum },
        },
      ),
    /没有结果的工况/,
  )
  assert.throws(
    () =>
      combineCaseResultsWithResponseSpectrum(
        { name: 'R', kind: 'linear-add', factors: { constructor: 1 } },
        { staticResults: {}, spectra: {} },
      ),
    /没有结果的工况/,
  )
})

/* ───────────── B-09：组合级 RSA 合成规则（L1 / SRSS / 双向 0.85） ───────────── */

test('B-09 数学：同一对 X/Y 来源下 L1 / SRSS / 双向 0.85 的半径不同，且位移/反力/端力同规则', () => {
  const amplitude = (values: readonly number[]) => ({
    endForces: amplitudeTable(values),
    reactions: Float64Array.from(values),
    omissions: [],
  })
  // 组合系数：两个方向同一基准 |f| = 2（符号不同不影响包络）；
  // 幅值 X=3/4/0、Y=4/3/8 → A=[6,8,0]、B=[8,6,16]。
  const spectra = {
    谱X: spectrumOutcome({ combined: [3, 4, 0], directions: [0], amplitude: amplitude([3, 4, 0]) }),
    谱Y: spectrumOutcome({ combined: [4, 3, 8], directions: [1], amplitude: amplitude([4, 3, 8]) }),
  }
  const staticResult: CaseResult = {
    displacements: Float64Array.from([10, 20, 30]),
    reactions: Float64Array.from([10, 20, 30]),
    localEndForces: amplitudeTable([10, 20, 30]),
  }
  const factors = { 恒载: 1.2, 谱X: 2, 谱Y: -2 }
  const run = (responseSpectrumRule?: 'linear-sum-abs' | 'srss' | 'srss-0.85') =>
    combineCaseResultsWithResponseSpectrum(
      { name: '地震', kind: 'linear-add', factors, ...(responseSpectrumRule === undefined ? {} : { responseSpectrumRule }) },
      { staticResults: { 恒载: staticResult }, spectra },
    )
  // S = 1.2×[10,20,30] = [12,24,36]；A+B = [14,14,16]（L1 半径）。
  const l1 = run()
  assert.deepEqual(Array.from(l1.min.displacements ?? []), [-2, 10, 20])
  assert.deepEqual(Array.from(l1.max.displacements ?? []), [26, 38, 52])
  // 显式 linear-sum-abs 与缺省逐位一致。
  assert.deepEqual(run('linear-sum-abs'), l1)

  // SRSS 半径：√(A²+B²) = [10, 10, 16]。
  const srss = run('srss')
  const srssRadius = [10, 10, 16]
  close(srss.max.displacements?.[0], 12 + srssRadius[0]!, 1e-12, 'srss 位移 0')
  close(srss.max.displacements?.[1], 24 + srssRadius[1]!, 1e-12, 'srss 位移 1')
  close(srss.max.displacements?.[2], 36 + srssRadius[2]!, 1e-12, 'srss 位移 2')
  // 反力 / 端力与位移同一半径。
  close(srss.max.reactions?.[0], 12 + srssRadius[0]!, 1e-12, 'srss 反力 0')
  close(srss.max.localEndForces?.values[1], 24 + srssRadius[1]!, 1e-12, 'srss 端力 1')

  // 0.85 半径：max(√(A²+(0.85B)²), √(B²+(0.85A)²))，
  // factors 是未折减的基准系数，0.85 由规则自身施加。
  const expected85 = [
    Math.max(Math.sqrt(6 * 6 + (0.85 * 8) ** 2), Math.sqrt(8 * 8 + (0.85 * 6) ** 2)),
    Math.max(Math.sqrt(8 * 8 + (0.85 * 6) ** 2), Math.sqrt(6 * 6 + (0.85 * 8) ** 2)),
    Math.max(Math.sqrt((0.85 * 16) ** 2), Math.sqrt(16 * 16)),
  ]
  const bidi = run('srss-0.85')
  for (let index = 0; index < expected85.length; index++) {
    close(bidi.max.displacements?.[index], 12 + 12 * index + expected85[index]!, 1e-12, `0.85 位移 ${index}`)
    close(bidi.max.reactions?.[index], 12 + 12 * index + expected85[index]!, 1e-12, `0.85 反力 ${index}`)
    close(
      bidi.max.localEndForces?.values[index],
      12 + 12 * index + expected85[index]!,
      1e-12,
      `0.85 端力 ${index}`,
    )
  }
  // 三种规则结果互不相等（L1 ≠ SRSS ≠ 0.85）：srss-0.85 必须真的按规范取大者。
  assert.notDeepEqual(bidi.max.displacements, l1.max.displacements)
  assert.notDeepEqual(bidi.max.displacements, srss.max.displacements)
})

test('B-09 数学：srss-0.85 的 factors 是未折减基准；{1.4,1.4} 精确值，1.4/1.19 被拒绝', () => {
  const amplitude = (values: readonly number[]) => ({
    reactions: Float64Array.from(values),
    omissions: [],
  })
  const x = spectrumOutcome({ combined: [1, 2], directions: [0], amplitude: amplitude([1, 2]) })
  const y = spectrumOutcome({ combined: [1, 2], directions: [1], amplitude: amplitude([1, 2]) })
  const combine = (factors: Record<string, number>) =>
    combineCaseResultsWithResponseSpectrum(
      { name: '双向', kind: 'linear-add', factors, responseSpectrumRule: 'srss-0.85' },
      { staticResults: {}, spectra: { X: x, Y: y } },
    )

  // A = B = 1.4×[1,2]；R = A·√(1+0.85²)（0.85 只在规则里施加一次）。
  const scale = 1.4 * Math.sqrt(1 + 0.85 ** 2)
  const envelope = combine({ X: 1.4, Y: 1.4 })
  close(envelope.max.displacements?.[0], scale, 1e-12, '1.4/1.4 位移 0')
  close(envelope.max.displacements?.[1], 2 * scale, 1e-12, '1.4/1.4 位移 1')
  close(envelope.max.reactions?.[0], scale, 1e-12, '1.4/1.4 反力 0')
  // 1.4/1.19（1.19 已含 0.85）会让规则再乘一次 0.85，显式拒绝并提示写法。
  assert.throws(
    () => combine({ X: 1.4, Y: 1.19 }),
    /同一基准系数|不要先把 0\.85 乘进 factors/,
  )
})

test('B-09 数学：单向 RSA 时 SRSS 与 L1 相同；byDirection 也可判定方向', () => {
  const spectrum = spectrumOutcome({
    combined: [2, 3],
    directions: [0],
    useByDirection: true,
    amplitude: { reactions: Float64Array.from([2, 3]), omissions: [] },
  })
  const run = (rule?: 'srss') =>
    combineCaseResultsWithResponseSpectrum(
      { name: '单向', kind: 'linear-add', factors: { 谱: 1.5 }, ...(rule === undefined ? {} : { responseSpectrumRule: rule }) },
      { staticResults: {}, spectra: { 谱: spectrum } },
    )
  const l1 = run()
  const srss = run('srss')
  assert.deepEqual(Array.from(srss.min.displacements ?? []), [-3, -4.5])
  assert.deepEqual(Array.from(srss.max.displacements ?? []), [3, 4.5])
  assert.deepEqual(Array.from(srss.max.reactions ?? []), [3, 4.5])
  assert.deepEqual(srss.max.displacements, l1.max.displacements)
})

test('B-09 校验：非法规则 / 非 linear-add / 无 RSA / 0.85 来源与方向不满足都在运行时显式失败', () => {
  const x = spectrumOutcome({ combined: [1], directions: [0] })
  const y = spectrumOutcome({ combined: [1], directions: [1] })
  const multi = spectrumOutcome({ combined: [1], directions: [0, 1] })
  const z = spectrumOutcome({ combined: [1], directions: [2] })
  const combine = (
    rule: unknown,
    factors: Record<string, number>,
    spectra: Record<string, SpectrumOutcome>,
    kind: 'linear-add' | 'envelope' = 'linear-add',
  ) =>
    combineCaseResultsWithResponseSpectrum(
      {
        name: '规则',
        kind,
        factors,
        responseSpectrumRule: rule as never,
      },
      { staticResults: {}, spectra },
    )

  assert.throws(() => combine('bogus', { X: 1 }, { X: x }), /不被本程序识别/)
  // 无 RSA 来源的静力组合写规则：combineCaseResults 路径显式拒绝，不静默忽略。
  assert.throws(
    () =>
      combineCaseResults(
        { name: '静力', kind: 'linear-add', factors: { S: 1 }, responseSpectrumRule: 'srss' },
        { S: { displacements: Float64Array.from([1]) } },
      ),
    /没有反应谱来源|只用于含 RSA/,
  )
  assert.throws(() => combine('srss', { X: 1 }, { X: x }, 'envelope'), /只允许 RSA 参与 linear-add/)
  // 多方向 L1 结果不能冒充双向 SRSS。
  assert.throws(() => combine('srss-0.85', { X: 1, M: 1 }, { X: x, M: multi }), /多个方向|拆成独立 RSA 工况/)
  assert.throws(() => combine('srss', { M: 1 }, { M: multi }), /多个方向|拆成独立 RSA 工况/)
  // 来源数 / 方向类型 / 同向。
  assert.throws(() => combine('srss-0.85', { X: 1, Y: 1, Z: 1 }, { X: x, Y: y, Z: z }), /恰好两个 RSA 来源/)
  assert.throws(() => combine('srss-0.85', { X: 1, X2: 1, Y: 1 }, { X: x, X2: x, Y: y }), /恰好两个 RSA 来源/)
  assert.throws(() => combine('srss-0.85', { X: 1, X2: 1 }, { X: x, X2: x }), /不能同向|一个 X 向、一个 Y 向/)
  assert.throws(() => combine('srss-0.85', { X: 1, Z: 1 }, { X: x, Z: z }), /只允许一个 X 向与一个 Y 向|水平/)
  // 0.85 的两方向必须取同一基准系数（不要先把 0.85 乘进 factors）。
  assert.throws(
    () => combine('srss-0.85', { X: 1.4, Y: 1.19 }, { X: x, Y: y }),
    /同一基准系数|不要先把 0\.85 乘进 factors/,
  )
  // 旧结果两份方向元数据都缺失：direction-unknown（提示重算）。
  const noDirection = spectrumOutcome({ combined: [1], directions: [] })
  assert.throws(
    () => combine('srss', { N: 1 }, { N: noDirection }),
    /缺少可判定的方向信息|重新求解/,
  )
  // 两份方向元数据不一致：显式拒绝，不静默取其中一个。
  const inconsistent = spectrumOutcome({
    combined: [1],
    directions: [0, 1],
    byDirectionDirs: [0],
  })
  assert.throws(
    () => combine('srss', { I: 1 }, { I: inconsistent }),
    /方向信息不一致|重新求解/,
  )
  // 方向元数据不一致时，即使缺省 L1 规则也显式拒绝（不静默取一份）。
  assert.throws(
    () =>
      combineCaseResultsWithResponseSpectrum(
        { name: '缺省 L1', kind: 'linear-add', factors: { I: 1 } },
        { staticResults: {}, spectra: { I: inconsistent } },
      ),
    /方向信息不一致|重新求解/,
  )
})

test('B-09 runs：srss / 0.85 下缺反力/端力仍整量省略并写 omissions（不按 0 补）', () => {
  const x = spectrumOutcome({
    combined: [2],
    directions: [0],
    amplitude: { omissions: [{ quantity: 'reactions', reason: '内核未提供逐模反力' }] },
  })
  const y = spectrumOutcome({
    combined: [1],
    directions: [1],
    amplitude: { omissions: [{ quantity: 'reactions', reason: '内核未提供逐模反力' }] },
  })
  const envelope = combineCaseResultsWithResponseSpectrum(
    {
      name: '双向缺反力',
      kind: 'linear-add',
      factors: { X: 1, Y: 1 },
      responseSpectrumRule: 'srss-0.85',
    },
    { staticResults: {}, spectra: { X: x, Y: y } },
  )
  assert.ok(envelope.max.displacements !== undefined)
  assert.equal(envelope.min.reactions, undefined)
  assert.equal(envelope.min.localEndForces, undefined)
  assert.ok(envelope.omissions.some((item) => item.quantity === 'reactions'))
  assert.ok(envelope.omissions.some((item) => item.quantity === 'end-forces'))
})

test('ADR-0079 A-22：srss 拒绝同方向重复 RSA 来源；validateCombinationGeneration 校验 category 与 responseSpectrumRule', async () => {
  const { responseSpectrumRuleIssues } = await import('./combination-response-spectrum-rule.ts')
  const { validateCombinationGeneration } = await import('./combinations.ts')

  const dupIssues = responseSpectrumRuleIssues('组合「同向SRSS」', 'linear-add', 'srss', [
    { name: 'EX1', factor: 1, directions: [0] },
    { name: 'EX2', factor: 1, directions: [0] },
  ])
  assert.ok(
    dupIssues.some((issue) => issue.code === 'combination-response-spectrum-rule-direction-duplicate'),
    'srss 不允许两个同向 RSA 按正交合成',
  )

  const doc = {
    loadCases: [
      { name: 'DL', type: 'linear-static', loads: [] },
      {
        name: 'EX1',
        type: 'response-spectrum',
        spec: {
          type: 'response-spectrum',
          modalCase: 'M',
          spectrumId: 1,
          combination: 'cqc',
          damping: 0.05,
          directions: [{ dir: 0, factor: 1 }],
        },
      },
      {
        name: 'EX2',
        type: 'response-spectrum',
        spec: {
          type: 'response-spectrum',
          modalCase: 'M',
          spectrumId: 1,
          combination: 'cqc',
          damping: 0.05,
          directions: [{ dir: 0, factor: 1 }],
        },
      },
    ],
  } as Parameters<typeof validateCombinationGeneration>[1]
  const problems = validateCombinationGeneration(
    {
      combinations: [
        {
          name: '坏组合',
          kind: 'linear-add',
          category: 'unknown-category',
          responseSpectrumRule: 'srss',
          factors: { EX1: 1, EX2: 1 },
        },
      ],
      notes: [],
      problems: [],
    },
    doc,
  )
  assert.ok(problems.some((p) => p.includes('category')))
  assert.ok(problems.some((p) => p.includes('combination-response-spectrum-rule-direction-duplicate')))
})

test('字段选择：只合成请求字段；未请求字段不做质量/布局校验也不带出诊断', () => {
  const reference = source({
    mass: Float64Array.from([1]),
    elementEndDisplacements: endDisplacements(samples(1)),
  })
  const other = source({
    mass: Float64Array.from([2]),
    elementEndDisplacements: {
      ...endDisplacements(samples(1)),
      offsets: Uint32Array.from([0, 13, 24]),
    },
  })
  const combination = {
    name: '基本组合',
    kind: 'linear-add' as const,
    factors: { 恒载: 1.2, 风载: 1.4 },
  }
  const sources = { 恒载: reference, 风载: other }

  // 默认（字段省略）仍做全部校验，质量不一致必须失败。
  assert.throws(() => combineCaseResults(combination, sources), /质量不一致/)

  const projected = combineCaseResults(combination, sources, ['displacements', 'reactions'])
  assert.deepEqual(Object.keys(projected).sort(), ['displacements', 'reactions'])
  assert.deepEqual(
    Array.from(projected.displacements ?? []),
    [1.2 * 1 + 1.4 * 1, 1.2 * 2 + 1.4 * 2],
  )
  assert.equal(
    Object.hasOwn(projected, 'localEndForcesOmission'),
    false,
    '未请求 localEndForces 时不应把它的缺项诊断塞进响应',
  )

  // 请求了端位移就会做它的布局校验：同样的来源不能静默按下标相加。
  assert.throws(
    () => combineCaseResults(combination, sources, ['displacements', 'elementEndDisplacements']),
    /端位移布局不一致/,
  )
})

test('字段选择：规范化为去重数组；空数组、非数组、未知字段显式失败', () => {
  assert.equal(normalizeCombinationResultFields(undefined), undefined)
  assert.deepEqual(
    normalizeCombinationResultFields(['reactions', 'displacements', 'reactions']),
    ['reactions', 'displacements'],
  )
  assert.throws(() => normalizeCombinationResultFields([]), /不能为空数组/)
  assert.throws(() => normalizeCombinationResultFields('displacements'), /字符串数组/)
  assert.throws(() => normalizeCombinationResultFields(['displacements', 'nope']), /不合法/)
})

test('包络字段选择：只计算并返回请求的量，未请求量的 omissions 不进入响应', () => {
  const combination = {
    name: '仅反应谱',
    kind: 'linear-add' as const,
    factors: { 反应谱: 1 },
  }
  const sources = {
    staticResults: {},
    spectra: { 反应谱: spectrumOutcome({ combined: [2, 0] }) },
  }

  const displacementOnly = combineCaseResultsWithResponseSpectrum(
    combination,
    sources,
    ['displacements'],
  )
  assert.deepEqual(Array.from(displacementOnly.governing.displacements ?? []), [2, 0])
  for (const branch of [
    displacementOnly.min,
    displacementOnly.max,
    displacementOnly.governing,
  ]) {
    assert.equal(Object.hasOwn(branch, 'reactions'), false)
    assert.equal(Object.hasOwn(branch, 'localEndForces'), false)
  }
  assert.equal(
    displacementOnly.omissions.some((item) => item.quantity === 'reactions'),
    false,
    '未请求反力时不要报告反力缺项',
  )
  assert.equal(
    displacementOnly.omissions.some((item) => item.quantity === 'end-forces'),
    false,
    '未请求端力时不要报告端力缺项',
  )

  const reactionOnly = combineCaseResultsWithResponseSpectrum(
    combination,
    sources,
    ['reactions'],
  )
  assert.equal(reactionOnly.min.displacements, undefined)
  assert.equal(reactionOnly.max.localEndForces, undefined)
  assert.ok(reactionOnly.omissions.some((item) => item.quantity === 'reactions'))
  assert.equal(
    reactionOnly.omissions.some((item) => item.quantity === 'end-forces'),
    false,
  )
})
