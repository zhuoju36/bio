import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context } from 'cordis'

import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  DocumentLoadCombination,
  LoadPattern,
  ProjectDocument,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import structWorkbenchPlugin from '@building-in-one/bio-plugin-struct-workbench'

import {
  GB50068_AUTO_GENERATOR,
  GB50068_AUTO_GENERATOR_ID,
  NormCnCombinationPlugin,
} from './combinations.ts'
import { v8Fixture } from './test-support.ts'

/**
 * `gb50068-auto` 生成器的**系数口径**与**跳过理由**测试。
 *
 * 断言重点是"逐条系数"和"缺什么就说什么"，而不是"生成了几条"：
 * 自动组合最容易出的错是"少了一条却没吭声"。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

interface FixtureOptions {
  readonly patterns?: readonly LoadPattern[]
  readonly cases?: readonly DocumentLoadCase[]
}

function document(options: FixtureOptions = {}): ProjectDocumentV8 {
  // 夹具仍用 v6 坐标 / 荷载写法（可读性最好），进产品前由构造核心 `v8Fixture` 落成 v7（不经过打开迁移入口）。
  const document: ProjectDocument = {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '自动组合测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members: [],
    frameSections: [],
    surfaceSections: [],
    materials: [],
    groups: [],
    supports: [],
    patterns: options.patterns ?? [],
    loadCases: options.cases ?? [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
  return v8Fixture(document)
}

/** 一个样式：id 显式给，种类与荷载从简（生成器不读 loads）。 */
function pattern(id: number, name: string, kind: LoadPattern['kind']): LoadPattern {
  return { id, name, kind, loads: [] }
}

/** 只引用一个样式、系数 1 的工况（v4：按样式名引用，自带分析类型）。 */
function singleCase(item: LoadPattern, factor?: number): DocumentLoadCase {
  return {
    name: `工况 ${item.id}`,
    type: 'linear-static',
    loads: [{ pattern: item.name, ...(factor === undefined ? {} : { factor }) }],
    spec: { type: 'linear-static' },
  }
}

/** 每个样式一条同名工况（名字就是 `工况 <样式 id>`）。 */
function casesFor(patterns: readonly LoadPattern[]): DocumentLoadCase[] {
  return patterns.map((item) => singleCase(item))
}

/** 规范组合的类别住在**名字**里（基本/标准/准永久），kind 只是叠加方式。 */
function find(
  combinations: readonly DocumentLoadCombination[],
  namePrefix: '基本组合' | '标准组合' | '准永久组合',
): readonly DocumentLoadCombination[] {
  return combinations.filter((combination) => combination.name.startsWith(namePrefix))
}

/** 组合的系数现在直接是 `工况名 → 系数`；把工况名映射回样式 id 便于对拍。 */
function factorsOf(
  combination: DocumentLoadCombination,
  patternIdToCaseId: ReadonlyMap<number, number>,
): Record<string, number> {
  const result: Record<string, number> = {}
  for (const [caseName, factor] of Object.entries(combination.factors)) {
    const pair = [...patternIdToCaseId.entries()].find(
      ([patternId]) => `工况 ${patternId}` === caseName,
    )
    assert.ok(pair, `组合「${combination.name}」引用了未登记的工况 ${caseName}`)
    result[String(pair[0])] = factor
  }
  return result
}

/* ─────────────────────────── 不可用（problems） ─────────────────────────── */

test('只有可变荷载、没有恒载 → problems 可读，且一条组合都不给', () => {
  const live = pattern(1, '活载', 'live')
  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns: [live], cases: casesFor([live]) }),
  )

  assert.equal(result.combinations.length, 0)
  assert.equal(result.problems.length, 1)
  assert.match(result.problems[0] ?? '', /没有任何恒载样式/)
  assert.match(result.problems[0] ?? '', /kind === "dead"/)
  assert.match(result.problems[0] ?? '', /请先建一组恒载样式/)
})

test('只有恒载、没有可变荷载 → problems 说明"没有可变荷载样式"', () => {
  const dead = pattern(1, '恒载', 'dead')
  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns: [dead], cases: casesFor([dead]) }),
  )

  assert.equal(result.combinations.length, 0)
  assert.equal(result.problems.length, 1)
  assert.match(result.problems[0] ?? '', /没有可变荷载样式/)
  assert.match(result.problems[0] ?? '', /活载 \/ 风载 \/ 雪载/)
})

test('一组恒载 + 一组活载：一条基本组合 + 标准组合 + 准永久组合，系数逐条核对', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const patterns = [dead, live]
  const mapping = new Map([
    [1, 11],
    [2, 12],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  assert.deepEqual(result.problems, [])
  assert.equal(result.combinations.length, 3)
  const [fundamental] = find(result.combinations, '基本组合')
  assert.ok(fundamental)
  assert.deepEqual(factorsOf(fundamental, mapping), { '1': 1.3, '2': 1.5 })
  assert.equal(fundamental.name, '基本组合：活载 主导')

  const [characteristic] = find(result.combinations, '标准组合')
  assert.ok(characteristic)
  assert.deepEqual(factorsOf(characteristic, mapping), { '1': 1, '2': 1 })

  const [quasiPermanent] = find(result.combinations, '准永久组合')
  assert.ok(quasiPermanent)
  assert.deepEqual(factorsOf(quasiPermanent, mapping), { '1': 1, '2': 0.6 })
})

test('一组恒载 + 一组活载 + 一组风载：基本组合两条 + 标准 + 准永久，系数逐条核对', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const wind = pattern(3, '风载', 'wind')
  const patterns = [dead, live, wind]
  const mapping = new Map([
    [1, 11],
    [2, 12],
    [3, 13],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  assert.deepEqual(result.problems, [])
  assert.equal(result.combinations.length, 4)

  // 基本组合两条：活载主导、风载主导。
  const fundamentals = find(result.combinations, '基本组合')
  assert.equal(fundamentals.length, 2)

  const liveLed = fundamentals.find((item) => item.name === '基本组合：活载 主导')
  assert.ok(liveLed)
  assert.deepEqual(factorsOf(liveLed, mapping), {
    '1': 1.3, // γG
    '2': 1.5, // γQ（活载主导）
    '3': 0.9, // γQ × ψc(风) = 1.5 × 0.6
  })

  const windLed = fundamentals.find((item) => item.name === '基本组合：风载 主导')
  assert.ok(windLed)
  assert.deepEqual(factorsOf(windLed, mapping), {
    '1': 1.3,
    '3': 1.5, // 风载主导
    '2': 1.05, // γQ × ψc(活) = 1.5 × 0.7
  })

  // 标准组合：1.0 恒 + 1.0 活 + 0.6 风。
  const [characteristic] = find(result.combinations, '标准组合')
  assert.ok(characteristic)
  assert.deepEqual(factorsOf(characteristic, mapping), { '1': 1, '2': 1, '3': 0.6 })

  // 准永久组合：1.0 恒 + 0.6 活（风不进入本期准永久口径）。
  const [quasiPermanent] = find(result.combinations, '准永久组合')
  assert.ok(quasiPermanent)
  assert.deepEqual(factorsOf(quasiPermanent, mapping), { '1': 1, '2': 0.6 })
})

test('系数没有浮点尾差（1.5×0.7 写成 1.05，而不是 1.0499999999999998）', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const wind = pattern(3, '风载', 'wind')
  const patterns = [dead, live, wind]
  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  const factors = result.combinations.flatMap((combination) =>
    Object.entries(combination.factors).map(([caseName, factor]) => ({ caseName, factor })),
  )
  assert.ok(
    factors.some(({ factor }) => factor === 1.05),
    '伴随活载系数必须精确等于 1.05',
  )
  assert.ok(
    factors.some(({ factor }) => factor === 0.9),
    '伴随风载系数必须精确等于 0.9',
  )
  for (const { factor } of factors) {
    assert.ok(
      Number.isFinite(factor) && String(factor).length <= 4,
      `系数 ${String(factor)} 看起来有浮点尾差`,
    )
  }
})

/* ─────────────────────────── 工况配对（notes，而非 problems） ─────────────────────────── */

test('风载没有单样式工况 → 引用它的组合逐条跳过并说明，准永久组合照常生成', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const wind = pattern(3, '风载', 'wind')
  const patterns = [dead, live, wind]

  const result = GB50068_AUTO_GENERATOR.generate(
    document({
      patterns,
      // 故意不给风载建"只引用它、系数 1"的工况。
      cases: [singleCase(dead), singleCase(live)],
    }),
  )

  assert.deepEqual(result.problems, [])
  assert.ok(
    result.notes.some((note) => /没有与样式 风载（id 3）一一对应的工况/.test(note)),
    `实际 notes：${JSON.stringify(result.notes)}`,
  )
  // 基本组合两条都要引用风，标准组合也要 → 只剩准永久组合（不含风）；
  // v4 的 kind 只描述叠加方式（线性叠加），规范类别住在名字里。
  assert.deepEqual(
    result.combinations.map((combination) => combination.kind),
    ['linear-add'],
  )
  assert.ok(
    result.notes.some((note) => /跳过基本组合「基本组合：活载 主导」/.test(note)),
    '跳过整条组合时必须点名是哪一条',
  )
})

test('一个单样式工况都没有 → 组合为空、notes 逐条说明，且调用方不会被误导为"已生成"', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const patterns = [dead, live]

  const result = GB50068_AUTO_GENERATOR.generate(document({ patterns, cases: [] }))

  assert.deepEqual(result.problems, [])
  assert.deepEqual(result.combinations, [])
  assert.ok(result.notes.some((note) => /没有与样式 恒载/.test(note)))
  assert.ok(result.notes.some((note) => /没有与样式 活载/.test(note)))
  assert.ok(result.notes.some((note) => /本次没有生成任何组合/.test(note)))
})

test('折减工况（系数 ≠ 1）不算"一一对应"：不会把折减算两次', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const patterns = [dead, live]

  const result = GB50068_AUTO_GENERATOR.generate(
    document({
      patterns,
      // 活载只有一个 0.9 的折减工况。
      cases: [singleCase(dead), singleCase(live, 0.9)],
    }),
  )

  assert.ok(
    result.notes.some((note) => /没有与样式 活载/.test(note)),
    '折减工况不是"样式基准工况"，必须说出来',
  )
  assert.ok(
    result.notes.some((note) => /跳过基本组合「基本组合：活载 主导」/.test(note)),
    '缺活载基准工况 → 活载主导的基本组合跳过',
  )
  assert.deepEqual(
    result.combinations,
    [],
    '标准/准永久组合都要活载，因此一条都生成不了；绝不拿 0.9 的折减工况代替',
  )
})

/* ─────────────────────────── 雪 / 多样式 / 未知种类 ─────────────────────────── */

test('雪载进入基本组合（ψc=0.7），但标准/准永久组合如实说明"未纳入"', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const snow = pattern(3, '雪载', 'snow')
  const patterns = [dead, live, snow]
  const mapping = new Map([
    [1, 11],
    [2, 12],
    [3, 13],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  const fundamentals = find(result.combinations, '基本组合')
  assert.equal(fundamentals.length, 2)
  const liveLed = fundamentals.find((item) => item.name === '基本组合：活载 主导')
  assert.ok(liveLed)
  assert.equal(factorsOf(liveLed, mapping)['3'], 1.05, '雪作为伴随荷载取 1.5×0.7=1.05')

  const snowLed = fundamentals.find((item) => item.name === '基本组合：雪载 主导')
  assert.ok(snowLed)
  assert.equal(factorsOf(snowLed, mapping)['3'], 1.5)
  assert.equal(factorsOf(snowLed, mapping)['2'], 1.05)

  assert.ok(
    result.notes.some((note) => /标准组合.*未纳入雪载/.test(note)),
    `实际 notes：${JSON.stringify(result.notes)}`,
  )
  assert.ok(result.notes.some((note) => /准永久组合本期只含恒载与活载/.test(note)))
})

test('多个活载样式：无法确定主导活载 → 标准组合跳过，准永久组合把每个活载都按 ψq 计入', () => {
  const dead = pattern(1, '恒载', 'dead')
  const liveA = pattern(2, '活载 A', 'live')
  const liveB = pattern(3, '活载 B', 'live')
  const patterns = [dead, liveA, liveB]
  const mapping = new Map([
    [1, 11],
    [2, 12],
    [3, 13],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  assert.equal(find(result.combinations, '标准组合').length, 0)
  assert.ok(result.notes.some((note) => /有 2 个活载样式/.test(note)))

  const [quasiPermanent] = find(result.combinations, '准永久组合')
  assert.ok(quasiPermanent)
  assert.deepEqual(factorsOf(quasiPermanent, mapping), { '1': 1, '2': 0.6, '3': 0.6 })

  // 两个活载各主导一条基本组合；另一条活载按伴随系数 1.05 进入。
  const fundamentals = find(result.combinations, '基本组合')
  assert.deepEqual(
    fundamentals.map((item) => item.name),
    ['基本组合：活载 A 主导', '基本组合：活载 B 主导'],
  )
  const liveALed = fundamentals[0]
  assert.ok(liveALed)
  assert.deepEqual(factorsOf(liveALed, mapping), { '1': 1.3, '2': 1.5, '3': 1.05 })
})

test('不认识的样式种类（地震/温度）不参与，但必须记 notes 说出来', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const seismic = pattern(3, '地震', 'seismic')
  const patterns = [dead, live, seismic]

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  assert.ok(
    result.notes.some((note) => /地震（seismic，id 3）/.test(note)),
    `实际 notes：${JSON.stringify(result.notes)}`,
  )
  assert.ok(
    result.combinations.every((combination) =>
      Object.keys(combination.factors).every((caseName) => caseName !== '工况 13'),
    ),
    '不认识的种类不能被静默塞进组合',
  )
})

/* ─────────────────────────── 纯函数 / 系数声明 ─────────────────────────── */

test('纯函数：不修改传入文档（深冻结后仍能生成，文档逐字段不变）', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const wind = pattern(3, '风载', 'wind')
  const patterns = [dead, live, wind]
  const doc = document({ patterns, cases: casesFor(patterns) })
  const snapshot = structuredClone(doc)

  deepFreeze(doc)
  let result: ReturnType<typeof GB50068_AUTO_GENERATOR.generate> | undefined
  assert.doesNotThrow(() => {
    result = GB50068_AUTO_GENERATOR.generate(doc)
  }, '生成器不得写文档：深冻结的文档也必须能生成')

  assert.ok(result)
  assert.ok(result.combinations.length > 0)
  assert.deepEqual(doc, snapshot, '生成前后文档逐字段一致')
})

test('notes 里写明用了哪一组系数，并声明"是常用值不是规范表"', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const patterns = [dead, live]
  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  const declaration = result.notes.find((note) => note.includes('γG=1.3'))
  assert.ok(declaration, `实际 notes：${JSON.stringify(result.notes)}`)
  assert.match(declaration, /γG=1\.3/)
  assert.match(declaration, /γQ=1\.5/)
  assert.match(declaration, /ψc\(活\)=0\.7/)
  assert.match(declaration, /ψc\(风\)=0\.6/)
  assert.match(declaration, /ψq\(活\)=0\.6/)
  assert.match(declaration, /不是规范表/)
  assert.match(declaration, /按工程类别\/地区取值请用规范插件后续版本/)
})

test('生成器元数据：id / label / 规范版本稳定（调用方按 id 取用）', () => {
  assert.equal(GB50068_AUTO_GENERATOR.id, GB50068_AUTO_GENERATOR_ID)
  assert.equal(GB50068_AUTO_GENERATOR.id, 'gb50068-auto')
  assert.equal(GB50068_AUTO_GENERATOR.code, 'GB 50068-2018')
  assert.equal(GB50068_AUTO_GENERATOR.codeVersion, '2018')
  assert.match(GB50068_AUTO_GENERATOR.label, /自动组合/)
})

/* ─────────────────────────── 装配 ─────────────────────────── */

test('插件：装载后登记进 ctx.structCombinationGenerators，dispose 时注销', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)

  assert.equal(ctx.structCombinationGenerators.has(GB50068_AUTO_GENERATOR_ID), false)
  const plugin = await ctx.plugin(NormCnCombinationPlugin)

  assert.equal(ctx.structCombinationGenerators.get(GB50068_AUTO_GENERATOR_ID)?.code, 'GB 50068-2018')
  assert.deepEqual(
    ctx.structAnalysis.combinationGenerators().map((item) => item.id),
    [GB50068_AUTO_GENERATOR_ID],
    '编排层立刻可见（注册表是活的）',
  )

  await plugin.dispose()
  assert.equal(ctx.structCombinationGenerators.has(GB50068_AUTO_GENERATOR_ID), false)
  assert.deepEqual(ctx.structAnalysis.combinationGenerators(), [])

  await workbench.dispose()
})

test('插件：与验算插件相互独立——只装组合插件时验算表仍为空', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)
  const plugin = await ctx.plugin(NormCnCombinationPlugin)

  assert.deepEqual(ctx.structAnalysis.checkSpecs(), [], '组合生成不等于验算条文')
  assert.equal(ctx.structCombinationGenerators.list().length, 1)

  await plugin.dispose()
  await workbench.dispose()
})

/* ─────────────────────────── 工具 ─────────────────────────── */

/** 递归冻结：任何写操作都会在非严格模式下静默失败、严格模式下抛 TypeError。 */
function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value
  for (const key of Object.keys(value)) {
    deepFreeze((value as Record<string, unknown>)[key])
  }
  return Object.freeze(value)
}
