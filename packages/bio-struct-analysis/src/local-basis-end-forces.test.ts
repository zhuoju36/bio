import assert from 'node:assert/strict'
import { test } from 'node:test'

import { localBasisEndForces } from './solver.ts'
import type { CaseResult, ElementEndForceBasis, ElementLocalEndForces } from './solver.ts'

/**
 * 统一端力入口 `localBasisEndForces` 的测试。
 *
 * 这一层只回答三个问题（每条都有对应用例）：
 *  1. **从哪张表取**：`localEndForces` 与 `globalEndForces` 都是来源；
 *  2. **哪些段能用**：只保留 `bases[i] === 'local'`，全局分量段连同原因返回；
 *  3. **合并后下标对不对**：过滤必须重写 CSR，否则第一段被过滤后全表错位。
 *
 * 夹具直接构造 CSR 表（不依赖求解器）：入口是纯函数，坏输入也要**给原因、不抛**。
 */

interface Fixture {
  readonly id: number
  readonly values: readonly number[]
  readonly type?: string
  readonly basis?: ElementEndForceBasis
}

/** 由夹具生成 CSR 端力表。 */
function tableOf(elements: readonly Fixture[]): ElementLocalEndForces {
  const values: number[] = []
  const offsets: number[] = [0]
  for (const element of elements) {
    values.push(...element.values)
    offsets.push(values.length)
  }
  return {
    values: Float64Array.from(values),
    offsets: Uint32Array.from(offsets),
    elementIds: Uint32Array.from(elements.map((element) => element.id)),
    bases: elements.map((element) => element.basis ?? 'local'),
    types: elements.map((element) => element.type ?? 'frame3d'),
  }
}

/** 局部 12 元组，只给需要的下标。 */
function force12(components: Readonly<Record<number, number>>): number[] {
  const values = new Array<number>(12).fill(0)
  for (const [index, value] of Object.entries(components)) values[Number(index)] = value
  return values
}

test('入口：只有 localEndForces 且全是局部段时原样给出，不跳任何单元', () => {
  const local = tableOf([
    { id: 1, values: force12({ 4: -6000 }) },
    { id: 2, values: force12({ 6: 250_000 }) },
  ])
  const result = localBasisEndForces({ localEndForces: local })

  assert.deepEqual(result.skipped, [])
  assert.equal(result.missing, undefined)
  assert.ok(result.table !== undefined)
  assert.deepEqual(Array.from(result.table.elementIds), [1, 2])
  assert.deepEqual(Array.from(result.table.offsets), [0, 12, 24])
  assert.deepEqual(Array.from(result.table.values), Array.from(local.values))
  assert.deepEqual(result.table.bases, ['local', 'local'])
  assert.deepEqual(result.table.types, ['frame3d', 'frame3d'])
})

test('入口：只有 globalEndForces 时塑性铰（局部）保留、共旋（全局）跳过并给原因', () => {
  // 非线性参考工况的真实形状：一张表里逐单元不同口径。
  const global = tableOf([
    { id: 1, values: force12({ 5: -150_000 }), type: 'frame3d-plastic', basis: 'local' },
    { id: 2, values: new Array<number>(12).fill(7), type: 'frame3d-corotational', basis: 'global' },
  ])
  const result = localBasisEndForces({ globalEndForces: global })

  assert.equal(result.missing, undefined, '有可用来源时不能报 missing')
  assert.ok(result.table !== undefined)
  assert.deepEqual(Array.from(result.table.elementIds), [1], '塑性铰的局部段必须保留')
  assert.deepEqual(result.table.bases, ['local'])
  assert.deepEqual(result.table.types, ['frame3d-plastic'])
  // 过滤掉第 2 段后必须重写 CSR：offsets 只能覆盖保留的 12 个值。
  assert.deepEqual(Array.from(result.table.offsets), [0, 12])
  assert.equal(result.table.values.length, 12, '共旋的全局分量不能混进来')
  assert.deepEqual(Array.from(result.table.values), force12({ 5: -150_000 }))

  assert.equal(result.skipped.length, 1)
  const skip = result.skipped[0]
  assert.ok(skip !== undefined)
  assert.equal(skip.elementId, 2)
  assert.equal(skip.basis, 'global')
  assert.equal(skip.type, 'frame3d-corotational')
  assert.match(skip.reason, /全局节点分量/)
  assert.match(skip.reason, /局部 12 元组/)
})

test('入口：globalEndForces 全是全局分量时给空表（来源存在但无可解释段）', () => {
  const global = tableOf([
    { id: 1, values: new Array<number>(12).fill(1), type: 'frame3d-corotational', basis: 'global' },
  ])
  const result = localBasisEndForces({ globalEndForces: global })

  assert.ok(result.table !== undefined, '来源存在时给空表，不报 missing')
  assert.equal(result.table.elementIds.length, 0)
  assert.deepEqual(Array.from(result.table.offsets), [0])
  assert.deepEqual(Array.from(result.table.values), [])
  assert.equal(result.skipped.length, 1)
  assert.match(result.skipped[0]?.reason ?? '', /全局节点分量/)
})

test('入口：两表同时存在且单元不重叠时按 elementId 合并，顺序稳定', () => {
  const local = tableOf([{ id: 1, values: force12({ 4: -1000 }) }])
  const global = tableOf([
    { id: 2, values: force12({ 6: 500 }), type: 'frame3d-plastic' },
  ])
  const result = localBasisEndForces({ localEndForces: local, globalEndForces: global })

  assert.ok(result.table !== undefined)
  assert.deepEqual(Array.from(result.table.elementIds), [1, 2])
  assert.deepEqual(result.table.types, ['frame3d', 'frame3d-plastic'])
  assert.deepEqual(Array.from(result.table.offsets), [0, 12, 24])
  assert.equal(result.table.values[4], -1000)
  assert.equal(result.table.values[12 + 6], 500)
  assert.deepEqual(result.skipped, [])
})

test('入口：两表出现同一 elementId 时以 localEndForces 为准，冲突段记 skipped', () => {
  const local = tableOf([{ id: 1, values: force12({ 4: -111 }) }])
  const global = tableOf([
    { id: 1, values: force12({ 4: -999 }), type: 'frame3d-plastic' },
  ])
  const result = localBasisEndForces({ localEndForces: local, globalEndForces: global })

  assert.ok(result.table !== undefined)
  assert.equal(result.table.elementIds.length, 1)
  assert.equal(result.table.values[4], -111, '冲突单元必须取 localEndForces 的段')
  assert.equal(result.skipped.length, 1)
  const skip = result.skipped[0]
  assert.ok(skip !== undefined)
  assert.equal(skip.elementId, 1)
  assert.match(skip.reason, /localEndForces 为准/)
  assert.match(skip.reason, /globalEndForces/)
})

test('入口：过滤中间段后 offsets 重写正确（第 3 段不能被读成第 2 段）', () => {
  // 段 1=局部、段 2=全局、段 3=局部：若沿用原 offsets，第 3 段的起点会是 12 而不是 24。
  const local = tableOf([
    { id: 1, values: force12({ 4: 11 }) },
    { id: 2, values: new Array<number>(24).fill(999), type: 'shell4', basis: 'global' },
    { id: 3, values: force12({ 4: 33 }) },
  ])
  const result = localBasisEndForces({ localEndForces: local })

  assert.ok(result.table !== undefined)
  assert.deepEqual(Array.from(result.table.elementIds), [1, 3])
  assert.deepEqual(Array.from(result.table.offsets), [0, 12, 24])
  assert.equal(result.table.values[0 + 4], 11)
  assert.equal(result.table.values[12 + 4], 33, '第 3 段必须落在重写后的第二段')
  assert.equal(result.table.values.length, 24)
})

test('入口：同一来源里重复 elementId 时保留先出现的一段并记录原因', () => {
  const local = tableOf([
    { id: 1, values: force12({ 4: 1 }) },
    { id: 1, values: force12({ 4: 2 }) },
  ])
  const result = localBasisEndForces({ localEndForces: local })

  assert.ok(result.table !== undefined)
  assert.equal(result.table.elementIds.length, 1)
  assert.equal(result.table.values[4], 1)
  assert.equal(result.skipped.length, 1)
  assert.match(result.skipped[0]?.reason ?? '', /出现多次/)
})

test('入口：bases 与 elementIds 长度不符 → 整张来源不可信，记 missing 并跳过', () => {
  // 刻意坏：两个单元只给一个口径标记，无法判断哪一段是什么坐标。
  const broken: ElementLocalEndForces = {
    values: Float64Array.from([...force12({ 4: 1 }), ...force12({ 4: 2 })]),
    offsets: Uint32Array.from([0, 12, 24]),
    elementIds: Uint32Array.from([1, 2]),
    bases: ['local'],
    types: ['frame3d', 'frame3d'],
  }
  const result = localBasisEndForces({ localEndForces: broken })

  assert.equal(result.table, undefined, '整表不可信时不能给表')
  assert.match(result.missing ?? '', /bases 长度 1 与 elementIds 长度 2 不符/)
  assert.match(result.missing ?? '', /每个单元必须恰好有一个口径标记/)
})

test('入口：types 与 elementIds 长度不符 → missing（不按下标硬读）', () => {
  const broken: ElementLocalEndForces = {
    values: Float64Array.from(force12({})),
    offsets: Uint32Array.from([0, 12]),
    elementIds: Uint32Array.from([1]),
    bases: ['local'],
    types: [],
  }
  const result = localBasisEndForces({ localEndForces: broken })

  assert.equal(result.table, undefined)
  assert.match(result.missing ?? '', /types 长度 0 与 elementIds 长度 1 不符/)
})

test('入口：旧缓存形状（没有 bases/types）→ missing，不抛 TypeError', () => {
  // 刻意绕过类型构造"新契约之前的形状"：外部缓存/第三方求解器可能只给三件套。
  const legacy = {
    values: Float64Array.from(force12({})),
    offsets: Uint32Array.from([0, 12]),
    elementIds: Uint32Array.from([1]),
  } as unknown as ElementLocalEndForces
  const result = localBasisEndForces({ localEndForces: legacy })

  assert.equal(result.table, undefined)
  assert.match(result.missing ?? '', /bases 长度 undefined/)
})

test('入口：CSR 偏移长度不正确 → missing', () => {
  const broken: ElementLocalEndForces = {
    values: Float64Array.from(force12({})),
    offsets: Uint32Array.from([0]),
    elementIds: Uint32Array.from([1]),
    bases: ['local'],
    types: ['frame3d'],
  }
  const result = localBasisEndForces({ localEndForces: broken })

  assert.equal(result.table, undefined)
  assert.match(result.missing ?? '', /偏移长度 1 与单元数 1 不符/)
})

test('入口：偏移不单调 / 越界 / 末元素与数组长度不符 → missing', () => {
  const nonMonotonic: ElementLocalEndForces = {
    values: Float64Array.from([1, 2, 3]),
    offsets: Uint32Array.from([0, 2, 1]),
    elementIds: Uint32Array.from([1, 2]),
    bases: ['local', 'local'],
    types: ['frame3d', 'frame3d'],
  }
  assert.match(
    localBasisEndForces({ localEndForces: nonMonotonic }).missing ?? '',
    /不单调/,
  )

  const outOfBounds: ElementLocalEndForces = {
    values: Float64Array.from([1, 2]),
    offsets: Uint32Array.from([0, 3]),
    elementIds: Uint32Array.from([1]),
    bases: ['local'],
    types: ['frame3d'],
  }
  assert.match(
    localBasisEndForces({ localEndForces: outOfBounds }).missing ?? '',
    /越界/,
  )

  const tailMismatch: ElementLocalEndForces = {
    values: Float64Array.from([1, 2, 3]),
    offsets: Uint32Array.from([0, 2]),
    elementIds: Uint32Array.from([1]),
    bases: ['local'],
    types: ['frame3d'],
  }
  assert.match(
    localBasisEndForces({ localEndForces: tailMismatch }).missing ?? '',
    /长度 3 与偏移末元素 2 不符/,
  )
})

test('入口：运行期出现未知口径 → missing（不把它当 local）', () => {
  const broken: ElementLocalEndForces = {
    values: Float64Array.from([1]),
    offsets: Uint32Array.from([0, 1]),
    elementIds: Uint32Array.from([1]),
    // 刻意绕过类型：契约只允许 local / global，运行期可能来自外部缓存。
    bases: ['element-local'] as unknown as readonly ElementEndForceBasis[],
    types: ['frame3d'],
  }
  const result = localBasisEndForces({ localEndForces: broken })

  assert.equal(result.table, undefined)
  assert.match(result.missing ?? '', /bases\[0\].*非法.*'local' \/ 'global'/)
})

test('入口：两个字段都缺省 → missing 明确说"没有端力"（不是"求解器未返回"）', () => {
  const result = localBasisEndForces({})

  assert.equal(result.table, undefined)
  assert.deepEqual(result.skipped, [])
  assert.match(result.missing ?? '', /localEndForces/)
  assert.match(result.missing ?? '', /globalEndForces/)
  assert.match(result.missing ?? '', /缺省 = 没有端力，不是端力为零/)
  assert.equal(/求解器未返回/.test(result.missing ?? ''), false, '不能把"结果里没有"写成"求解器没返回"')
})

test('入口：一个来源坏、另一个来源好时用好的那个（missing 不出现）', () => {
  const broken: ElementLocalEndForces = {
    values: Float64Array.from([...force12({ 4: 1 }), ...force12({ 4: 2 })]),
    offsets: Uint32Array.from([0, 12, 24]),
    elementIds: Uint32Array.from([1, 2]),
    bases: ['local'],
    types: ['frame3d', 'frame3d'],
  }
  const global = tableOf([
    { id: 3, values: force12({ 6: 500 }), type: 'frame3d-plastic' },
  ])
  const result = localBasisEndForces({ localEndForces: broken, globalEndForces: global })

  assert.equal(result.missing, undefined)
  assert.ok(result.table !== undefined)
  assert.deepEqual(Array.from(result.table.elementIds), [3])
  assert.equal(result.table.values[6], 500)
})

test('入口：过滤后的全局段原因可读（说明 bases 与类型，便于定位是哪根构件）', () => {
  const local = tableOf([
    { id: 7, values: new Array<number>(24).fill(0), type: 'shell4', basis: 'global' },
  ])
  const result = localBasisEndForces({ localEndForces: local })
  const reason = result.skipped[0]?.reason ?? ''

  assert.match(reason, /单元 7/)
  assert.match(reason, /shell4/)
  assert.match(reason, /bases='global'/)
  assert.match(reason, /错误的内力且不会报错/)
})

test('入口：空表（0 个单元）是合法来源，给出空表而不是 missing', () => {
  const empty: ElementLocalEndForces = {
    values: Float64Array.from([]),
    offsets: Uint32Array.from([0]),
    elementIds: Uint32Array.from([]),
    bases: [],
    types: [],
  }
  const result = localBasisEndForces({ localEndForces: empty })

  assert.equal(result.missing, undefined)
  assert.ok(result.table !== undefined)
  assert.equal(result.table.elementIds.length, 0)
  assert.deepEqual(result.skipped, [])
})
