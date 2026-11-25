import assert from 'node:assert/strict'
import { test } from 'node:test'

import { combineCaseResults } from './result-combination.ts'
import type { CaseResult, ElementEndDisplacements } from './solver.ts'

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
