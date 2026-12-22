import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  combineCaseResults,
  combineCaseResultsWithResponseSpectrum,
  isEnvelopeCaseResult,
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
} = {}): SpectrumOutcome {
  return {
    method: 'SRSS',
    dampingRatio: 0.05,
    modesUsed: 1,
    massRatioByDir: [1, 0, 0],
    targetMassRatio: 0.9,
    periodRange: { min: 1, max: 1 },
    byDirection: [],
    combined: Float64Array.from(overrides.combined ?? [0]),
    directionalFactors: [{ dir: 0, factor: 1 }],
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
