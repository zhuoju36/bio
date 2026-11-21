import assert from 'node:assert/strict'
import { test } from 'node:test'

import { envelopeElementForces } from './element-forces.ts'
import type { CaseResult } from './solver.ts'

/**
 * 端力包络测试。
 *
 * 全部是**纯函数**用例：包络只认 `CaseResult.localEndForces`，与求解器无关。
 * 真机端力透传在 `bio-struct-solver-femrs` 的集成测试里单独钉住。
 */

/** 一个单元及其端力分量（长度任意，包络不假设 12）。 */
interface ElementFixture {
  readonly id: number
  readonly values: readonly number[]
}

/** 把夹具组装成一份带端力的求解结果（CSR 由夹具顺序生成）。 */
function caseWith(elements: readonly ElementFixture[]): CaseResult {
  const values: number[] = []
  const offsets: number[] = [0]
  for (const element of elements) {
    values.push(...element.values)
    offsets.push(values.length)
  }
  return {
    localEndForces: {
      values: Float64Array.from(values),
      offsets: Uint32Array.from(offsets),
      elementIds: Uint32Array.from(elements.map((element) => element.id)),
    },
  }
}

/** 单单元、12 分量的结果。 */
function single(values: readonly number[]): CaseResult {
  return caseWith([{ id: 1, values }])
}

test('包络：两工况逐分量取 max/min，并记录各自来源名', () => {
  const dead = single([1, -5, 3, 0, -6000, 0, 7, 0, 0, 0, 0, 0])
  const wind = single([2, 4, -6, 0, -9000, 0, -3, 0, 0, 0, 0, 0])

  const envelopes = envelopeElementForces({ 恒载: dead, 风载: wind })

  assert.equal(envelopes.length, 1)
  const envelope = envelopes[0]
  assert.ok(envelope !== undefined)
  assert.equal(envelope.elementId, 1)
  assert.equal(envelope.components.length, 12, '分量长度应原样保留（frame3d 为 12）')

  // 分量 0：1 vs 2 → max 来自风载、min 来自恒载。
  assert.deepEqual(envelope.components[0], { index: 0, max: 2, maxFrom: '风载', min: 1, minFrom: '恒载' })
  // 分量 1：−5 vs 4 → 正负号分属两个来源。
  assert.deepEqual(envelope.components[1], { index: 1, max: 4, maxFrom: '风载', min: -5, minFrom: '恒载' })
  // 分量 2：3 vs −6。
  assert.deepEqual(envelope.components[2], { index: 2, max: 3, maxFrom: '恒载', min: -6, minFrom: '风载' })
  // 分量 4：−6000 vs −9000 → 两者都是负的，max 是绝对值小的那个。
  assert.deepEqual(envelope.components[4], {
    index: 4,
    max: -6000,
    maxFrom: '恒载',
    min: -9000,
    minFrom: '风载',
  })
  // 分量 6：7 vs −3。
  assert.deepEqual(envelope.components[6], { index: 6, max: 7, maxFrom: '恒载', min: -3, minFrom: '风载' })
})

test('包络：来源可以是组合名（结果键原样记录，不改写）', () => {
  const envelopes = envelopeElementForces({
    恒载: single([10, 0, 0]),
    基本组合: single([12, 0, 0]),
  })
  const component = envelopes[0]?.components[0]
  assert.ok(component !== undefined)
  assert.equal(component.maxFrom, '基本组合')
  assert.equal(component.minFrom, '恒载')
})

test('包络：多单元按单元 id 保留原始顺序，切段逐段对应', () => {
  const envelopes = envelopeElementForces({
    A: caseWith([
      { id: 7, values: [1, 2] },
      { id: 3, values: [-1, -2] },
    ]),
    B: caseWith([
      { id: 7, values: [0, 5] },
      { id: 3, values: [4, -3] },
    ]),
  })

  assert.deepEqual(
    envelopes.map((envelope) => envelope.elementId),
    [7, 3],
    '顺序必须跟首个来源的单元顺序，不能按 id 排序重排',
  )
  assert.deepEqual(envelopes[0]?.components, [
    { index: 0, max: 1, maxFrom: 'A', min: 0, minFrom: 'B' },
    { index: 1, max: 5, maxFrom: 'B', min: 2, minFrom: 'A' },
  ])
  assert.deepEqual(envelopes[1]?.components, [
    { index: 0, max: 4, maxFrom: 'B', min: -1, minFrom: 'A' },
    { index: 1, max: -2, maxFrom: 'A', min: -3, minFrom: 'B' },
  ])
})

test('包络：并列时保留先出现的来源（输出可复现）', () => {
  const envelopes = envelopeElementForces({
    先: single([5, 1]),
    后: single([5, 1]),
  })
  for (const component of envelopes[0]?.components ?? []) {
    assert.equal(component.maxFrom, '先')
    assert.equal(component.minFrom, '先')
  }
})

test('包络：offsets 不一致时显式失败（不按下标硬读）', () => {
  // 两个来源单元数相同，但切段长度不同（单元 1 分别为 2 / 3 个分量）。
  const narrow: CaseResult = {
    localEndForces: {
      values: Float64Array.from([1, 2, 3, 4]),
      offsets: Uint32Array.from([0, 2, 4]),
      elementIds: Uint32Array.from([1, 2]),
    },
  }
  const wide: CaseResult = {
    localEndForces: {
      values: Float64Array.from([1, 2, 3, 4, 5]),
      offsets: Uint32Array.from([0, 3, 5]),
      elementIds: Uint32Array.from([1, 2]),
    },
  }

  assert.throws(
    () => envelopeElementForces({ 窄: narrow, 宽: wide }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /布局不一致/)
      assert.match(error.message, /宽/)
      assert.match(error.message, /窄/)
      assert.match(error.message, /偏移/)
      return true
    },
  )
})

test('包络：elementIds 不一致时显式失败（同一模型必须有同一批单元）', () => {
  const a = caseWith([{ id: 1, values: [1, 2] }])
  const b = caseWith([{ id: 2, values: [1, 2] }])

  assert.throws(
    () => envelopeElementForces({ A: a, B: b }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /布局不一致/)
      assert.match(error.message, /单元 id 2 ≠ 1/)
      return true
    },
  )
})

test('包络：坏 CSR（偏移长度不为 单元数+1）显式失败', () => {
  const broken: CaseResult = {
    localEndForces: {
      values: Float64Array.from([1, 2]),
      offsets: Uint32Array.from([0]),
      elementIds: Uint32Array.from([1]),
    },
  }

  assert.throws(() => envelopeElementForces({ 坏: broken }), /偏移长度 1 与单元数 1 不符/)
})

test('包络：端力数组长度与偏移末元素不符时显式失败', () => {
  const broken: CaseResult = {
    localEndForces: {
      values: Float64Array.from([1, 2, 3]),
      offsets: Uint32Array.from([0, 2]),
      elementIds: Uint32Array.from([1]),
    },
  }

  assert.throws(() => envelopeElementForces({ 坏: broken }), /长度 3 与偏移末元素 2 不符/)
})

test('包络：来源缺端力时显式失败，并点出缺的是哪个来源', () => {
  assert.throws(
    () => envelopeElementForces({ 恒载: single([1, 2]), 风载: {} }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /风载/)
      assert.match(error.message, /没有局部端力/)
      assert.match(error.message, /不能|不能是|当成 0|当 0/, '要说清为什么不能按 0 参与')
      return true
    },
  )
})

test('包络：来源带组合级缺失标记时，把标记里的原因一并带出', () => {
  const omitted: CaseResult = {
    localEndForcesOmission: {
      reason: '组合「基本组合」的端力被整条跳过：工况「风载」没有局部端力。',
      sourceCases: ['风载'],
    },
  }

  assert.throws(
    () => envelopeElementForces({ 恒载: single([1]), 基本组合: omitted }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /基本组合/)
      assert.match(error.message, /工况「风载」没有局部端力/, '要把组合级的原因透出来')
      return true
    },
  )
})

test('包络：端力含 NaN / Infinity 时显式失败（不给"看起来正常"的最大值）', () => {
  assert.throws(
    () => envelopeElementForces({ 坏: single([1, Number.NaN, 3]) }),
    /非有限值/,
  )
  assert.throws(
    () => envelopeElementForces({ 坏: single([1, Number.POSITIVE_INFINITY, 3]) }),
    /非有限值/,
  )
})

test('包络：空输入返回空数组（没有来源就没有包络，不是错误）', () => {
  assert.deepEqual(envelopeElementForces({}), [])
})
