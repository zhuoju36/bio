import assert from 'node:assert/strict'
import { test } from 'node:test'

import { envelopeElementForces, isFrame3dLocalElementType } from './element-forces.ts'
import type { CaseResult, ElementEndForceBasis } from './solver.ts'

/**
 * 端力包络测试。
 *
 * 全部是**纯函数**用例：包络经统一入口 `localBasisEndForces` 取端力
 * （`localEndForces` 的局部段 + 非线性 `globalEndForces` 里塑性铰的局部段），
 * 与求解器无关。真机端力透传在工具包的真机集成测试里单独钉住。
 *
 * 夹具默认给出 `frame3d` / `'local'`；需要混合口径时显式写 `type` / `basis`——
 * 这正是新契约要区分的东西，不能靠"整表都当局部"的隐含假设。
 */

/** 一个单元及其端力分量（长度任意，包络不假设 12）。 */
interface ElementFixture {
  readonly id: number
  readonly values: readonly number[]
  /** 单元类型，缺省 `'frame3d'`。 */
  readonly type?: string
  /** 端力口径，缺省 `'local'`。 */
  readonly basis?: ElementEndForceBasis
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
      bases: elements.map((element) => element.basis ?? 'local'),
      types: elements.map((element) => element.type ?? 'frame3d'),
    },
  }
}

/** 单单元、12 分量的结果。 */
function single(values: readonly number[]): CaseResult {
  return caseWith([{ id: 1, values }])
}

/** 把夹具组装成**非线性参考工况**的端力结果（globalEndForces）。 */
function globalCaseWith(elements: readonly ElementFixture[]): CaseResult {
  const table = caseWith(elements).localEndForces
  if (table === undefined) throw new Error('夹具生成失败：端力表缺省')
  return { globalEndForces: table }
}

test('包络：两工况逐分量取 max/min，并记录各自来源名', () => {
  const dead = single([1, -5, 3, 0, -6000, 0, 7, 0, 0, 0, 0, 0])
  const wind = single([2, 4, -6, 0, -9000, 0, -3, 0, 0, 0, 0, 0])

  const { envelopes, skipped } = envelopeElementForces({ 恒载: dead, 风载: wind })

  assert.equal(envelopes.length, 1)
  assert.deepEqual(skipped, [], '两个来源都是 frame3d 局部端力，不该有跳过项')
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
  const { envelopes } = envelopeElementForces({
    恒载: single([10, 0, 0]),
    基本组合: single([12, 0, 0]),
  })
  const component = envelopes[0]?.components[0]
  assert.ok(component !== undefined)
  assert.equal(component.maxFrom, '基本组合')
  assert.equal(component.minFrom, '恒载')
})

test('包络：多单元按单元 id 保留原始顺序，切段逐段对应', () => {
  const { envelopes } = envelopeElementForces({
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
  const { envelopes } = envelopeElementForces({
    先: single([5, 1]),
    后: single([5, 1]),
  })
  for (const component of envelopes[0]?.components ?? []) {
    assert.equal(component.maxFrom, '先')
    assert.equal(component.minFrom, '先')
  }
})

/* ─────────────────── 混合口径：只包络局部 frame3d ─────────────────── */

test('包络：梁 + 板混合模型只包络 frame3d，板被跳过并给出原因', () => {
  // 两个 frame3d（局部 12 元组）+ 一个 shell4（全局 24 元组）——审计发现 2 的模型形状。
  const dead = caseWith([
    { id: 1, values: [1, 0, 0, 0, -6000, 0, 0, 0, 0, 0, 100, 0] },
    { id: 2, values: [2, 0, 0, 0, -9000, 0, 0, 0, 0, 0, 200, 0] },
    { id: 5, values: new Array<number>(24).fill(1), type: 'shell4', basis: 'global' },
  ])
  const wind = caseWith([
    { id: 1, values: [0, 0, 0, 0, -3000, 0, 0, 0, 0, 0, 50, 0] },
    { id: 2, values: [0, 0, 0, 0, -4000, 0, 0, 0, 0, 0, 20, 0] },
    { id: 5, values: new Array<number>(24).fill(2), type: 'shell4', basis: 'global' },
  ])

  const { envelopes, skipped } = envelopeElementForces({ 恒载: dead, 风载: wind })

  assert.deepEqual(
    envelopes.map((envelope) => envelope.elementId),
    [1, 2],
    '只对 frame3d 出包络，板不能混进来',
  )
  assert.equal(skipped.length, 1)
  const skip = skipped[0]
  assert.ok(skip !== undefined)
  assert.equal(skip.elementId, 5)
  assert.match(skip.reason, /shell4/, '原因要点名单元类型')
  assert.match(skip.reason, /global/, '原因要点名口径标记')
  assert.match(skip.reason, /全局节点分量/, '原因要用可读的说法说清为什么不能包络')
  // 板段有 24 个分量，若按局部 12 元组硬读会越界/读错——跳过必须发生在读取之前。
  assert.equal(envelopes.some((envelope) => envelope.elementId === 5), false)
})

test('包络：全部单元都不是"局部 frame3d"时 envelopes 为空、skipped 全列（不抛错）', () => {
  const first = caseWith([
    { id: 5, values: [1, 2, 3], type: 'shell4', basis: 'global' },
    { id: 6, values: [4, 5], type: 'frame', basis: 'local' },
  ])
  const second = caseWith([
    { id: 5, values: [2, 2, 3], type: 'shell4', basis: 'global' },
    { id: 6, values: [8, 5], type: 'frame', basis: 'local' },
  ])

  const result = envelopeElementForces({ A: first, B: second })
  assert.deepEqual(result.envelopes, [])
  assert.deepEqual(
    result.skipped.map((item) => item.elementId),
    [5, 6],
    '跳过不等于通过：每个被跳过的单元都要出现',
  )
  assert.match(result.skipped[0]?.reason ?? '', /全局节点分量/)
  assert.match(result.skipped[1]?.reason ?? '', /frame3d/, '局部但非 frame3d 也要说清类型')
})

/* ─────────────── 非线性参考工况（globalEndForces）的局部段 ─────────────── */

test('包络：塑性铰（frame3d-plastic，globalEndForces + bases=local）能出包络', () => {
  // 塑性铰的端力在 globalEndForces 里，但 bases=local、类型 frame3d-plastic：
  // 与 frame3d 同分量语义，必须进包络（审计缺陷：之前整条拿不到）。
  const first = globalCaseWith([
    { id: 1, values: [0, 0, 0, 0, -6000, 0, 0, 0, 0, 0, 100, 0], type: 'frame3d-plastic' },
  ])
  const second = globalCaseWith([
    { id: 1, values: [0, 0, 0, 0, -9000, 0, 0, 0, 0, 0, 50, 0], type: 'frame3d-plastic' },
  ])

  const result = envelopeElementForces({ 第一级: first, 第二级: second })

  assert.deepEqual(result.skipped, [], '塑性铰的局部段不该被跳过')
  assert.equal(result.envelopes.length, 1)
  const envelope = result.envelopes[0]
  assert.ok(envelope !== undefined)
  assert.equal(envelope.elementId, 1)
  assert.equal(envelope.components.length, 12)
  assert.deepEqual(envelope.components[4], {
    index: 4,
    max: -6000,
    maxFrom: '第一级',
    min: -9000,
    minFrom: '第二级',
  })
})

test('包络：共旋（globalEndForces + bases=local）能出包络（变形后局部 12 元组）', () => {
  assert.equal(isFrame3dLocalElementType('frame3d'), true)
  assert.equal(isFrame3dLocalElementType('frame3d-plastic'), true)
  assert.equal(isFrame3dLocalElementType('frame3d-corotational'), true)
  assert.equal(isFrame3dLocalElementType('shell4'), false)
  assert.equal(isFrame3dLocalElementType('cable'), false)

  const first = globalCaseWith([
    {
      id: 1,
      values: [-1000, 200, 0, 0, -5000, 0, 1000, -200, 0, 0, 3000, 0],
      type: 'frame3d-corotational',
      basis: 'local',
    },
  ])
  const second = globalCaseWith([
    {
      id: 1,
      values: [-2500, 500, 0, 0, -8000, 0, 2500, -500, 0, 0, 4500, 0],
      type: 'frame3d-corotational',
      basis: 'local',
    },
  ])

  const result = envelopeElementForces({ 工况A: first, 工况B: second })
  assert.deepEqual(result.skipped, [], '共旋局部 12 元组不该被跳过')
  assert.equal(result.envelopes.length, 1)
  assert.equal(result.envelopes[0]?.elementId, 1)
  assert.equal(result.envelopes[0]?.components.length, 12)
  assert.deepEqual(result.envelopes[0]?.components[0], {
    index: 0,
    max: -1000,
    maxFrom: '工况A',
    min: -2500,
    minFrom: '工况B',
  })
  assert.deepEqual(result.envelopes[0]?.components[4], {
    index: 4,
    max: -5000,
    maxFrom: '工况A',
    min: -8000,
    minFrom: '工况B',
  })
})

test('包络：共旋（globalEndForces + bases=global）被跳过并给原因，不混进局部包络', () => {
  const result = envelopeElementForces({
    参考工况: globalCaseWith([
      { id: 1, values: new Array<number>(12).fill(9e9), type: 'frame3d-corotational', basis: 'global' },
    ]),
  })

  assert.deepEqual(result.envelopes, [], '全局节点分量不能按局部 12 元组下标取极值')
  assert.equal(result.skipped.length, 1)
  const skip = result.skipped[0]
  assert.ok(skip !== undefined)
  assert.equal(skip.elementId, 1)
  assert.match(skip.reason, /全局节点分量/)
  assert.match(skip.reason, /frame3d-corotational/)
})

test('包络：同一非线性结果里塑性铰与共旋混用，只包络塑性铰并列出共旋原因', () => {
  const result = envelopeElementForces({
    参考工况: globalCaseWith([
      { id: 1, values: [0, 0, 0, 0, -6000, 0, 0, 0, 0, 0, 100, 0], type: 'frame3d-plastic' },
      {
        id: 2,
        values: new Array<number>(12).fill(9e9),
        type: 'frame3d-corotational',
        basis: 'global',
      },
    ]),
  })

  assert.deepEqual(
    result.envelopes.map((envelope) => envelope.elementId),
    [1],
  )
  assert.deepEqual(
    result.skipped.map((item) => item.elementId),
    [2],
  )
  assert.match(result.skipped[0]?.reason ?? '', /全局节点分量/)
})

test('包络：同一 id 在 local 表标 global、在 global 表标 local 时以可包络的那段出包络', () => {
  // 两表同时存在是理论边界（理论上不该有）：统一入口过滤后 globalEndForces 的
  // 局部段胜出。此时不能把这个 id 同时列进 skipped——它确实出了包络。
  // 夹具助手只产出一张表；这里把同一份夹具分别放进两个字段（`!` 收窄可选字段）。
  const localTable = caseWith([
    { id: 1, values: new Array<number>(24).fill(0), type: 'shell4', basis: 'global' },
  ]).localEndForces!
  const globalTable = caseWith([
    { id: 1, values: [0, 0, 0, 0, -6000, 0, 0, 0, 0, 0, 100, 0], type: 'frame3d-plastic' },
  ]).localEndForces!
  const mixed: CaseResult = { localEndForces: localTable, globalEndForces: globalTable }

  const { envelopes, skipped } = envelopeElementForces({ 混合: mixed })
  assert.equal(envelopes.length, 1)
  assert.equal(envelopes[0]?.elementId, 1)
  assert.deepEqual(skipped, [], '已出包络的单元不能同时出现在 skipped 里')
})

test('包络：bases 长度与 elementIds 不一致时显式失败（不静默按局部读）', () => {
  const broken: CaseResult = {
    localEndForces: {
      values: Float64Array.from([1, 2]),
      offsets: Uint32Array.from([0, 1, 2]),
      elementIds: Uint32Array.from([1, 2]),
      // 刻意坏：两个单元却只给一个口径标记。
      bases: ['local'],
      types: ['frame3d', 'frame3d'],
    },
  }

  assert.throws(
    () => envelopeElementForces({ 坏: broken }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /bases 长度 1 与 elementIds 长度 2 不符/)
      assert.match(error.message, /每个单元必须恰好有一个口径标记/)
      return true
    },
  )
})

test('包络：types 长度与 elementIds 不一致时显式失败', () => {
  const broken: CaseResult = {
    localEndForces: {
      values: Float64Array.from([1, 2]),
      offsets: Uint32Array.from([0, 1, 2]),
      elementIds: Uint32Array.from([1, 2]),
      bases: ['local', 'local'],
      types: ['frame3d'],
    },
  }

  assert.throws(
    () => envelopeElementForces({ 坏: broken }),
    /types 长度 1 与 elementIds 长度 2 不符/,
  )
})

test('包络：端力表没有 bases/types（旧缓存形状）时显式失败，而不是 TypeError', () => {
  // 刻意构造"新契约之前的形状"：长度检查必须先判数组，否则读 `.length` 会 TypeError。
  const legacy = {
    localEndForces: {
      values: Float64Array.from([1, 2]),
      offsets: Uint32Array.from([0, 2]),
      elementIds: Uint32Array.from([1]),
    },
  } as unknown as CaseResult

  assert.throws(
    () => envelopeElementForces({ 旧: legacy }),
    /bases 长度 undefined 与 elementIds 长度 1 不符/,
  )
})

test('包络：bases 出现未知口径时显式失败（不把它当 local 继续）', () => {
  const broken: CaseResult = {
    localEndForces: {
      values: Float64Array.from([1]),
      offsets: Uint32Array.from([0, 1]),
      elementIds: Uint32Array.from([1]),
      // 刻意绕过类型：契约只允许 local / global，运行期可能来自外部缓存。
      bases: ['element-local'] as unknown as readonly ElementEndForceBasis[],
      types: ['frame3d'],
    },
  }

  assert.throws(() => envelopeElementForces({ 坏: broken }), /bases\[0\].*非法.*'local' \/ 'global'/)
})

test('包络：一个来源全是全局分量、另一个有局部段时显式失败（不能悄悄少一个来源）', () => {
  // 统一入口会把全局分量段过滤掉；来源 B 过滤后没有局部段，A 还有一个——
  // 这已经不是"同一份模型的各工况"，按下标取 max/min 会张冠李戴，必须失败。
  const local = caseWith([{ id: 1, values: [1, 2] }])
  const globalOnly = caseWith([{ id: 1, values: [1, 2], basis: 'global', type: 'shell4' }])

  assert.throws(
    () => envelopeElementForces({ A: local, B: globalOnly }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /布局不一致/)
      assert.match(error.message, /单元数 0 ≠ 1/)
      return true
    },
  )
})

/* ─────────────────────── 畸形 CSR（不静默） ─────────────────────── */

test('包络：offsets 不一致时显式失败（不按下标硬读）', () => {
  // 两个来源单元数相同，但切段长度不同（单元 1 分别为 2 / 3 个分量）。
  const narrow: CaseResult = {
    localEndForces: {
      values: Float64Array.from([1, 2, 3, 4]),
      offsets: Uint32Array.from([0, 2, 4]),
      elementIds: Uint32Array.from([1, 2]),
      bases: ['local', 'local'],
      types: ['frame3d', 'frame3d'],
    },
  }
  const wide: CaseResult = {
    localEndForces: {
      values: Float64Array.from([1, 2, 3, 4, 5]),
      offsets: Uint32Array.from([0, 3, 5]),
      elementIds: Uint32Array.from([1, 2]),
      bases: ['local', 'local'],
      types: ['frame3d', 'frame3d'],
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
      bases: ['local'],
      types: ['frame3d'],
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
      bases: ['local'],
      types: ['frame3d'],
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

test('包络：空输入返回空结果（没有来源就没有包络，不是错误）', () => {
  assert.deepEqual(envelopeElementForces({}), { envelopes: [], skipped: [] })
})
