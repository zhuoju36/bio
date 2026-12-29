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

/** 反应谱工况：自动组合只读工况类型与名字，不需要完整谱定义。 */
function spectrumCase(name: string): DocumentLoadCase {
  return {
    name,
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态工况',
      spectrumId: 1,
      combination: 'cqc',
      damping: 0.05,
    },
  }
}

/** 带地面运动的时程工况：抗震组合不支持，但必须显式说明。 */
function groundMotionCase(name: string): DocumentLoadCase {
  return {
    name,
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'modal',
      modalCase: '模态工况',
      dt: 0.01,
      steps: 10,
      groundMotionFunction: { dof: 'UX', function: '地震波' },
    },
  }
}

/** 规范组合的类别住在**名字**里（基本/标准/准永久），kind 只是叠加方式。 */
function find(
  combinations: readonly DocumentLoadCombination[],
  namePrefix: '基本组合' | '标准组合' | '准永久组合' | '抗震基本组合',
): readonly DocumentLoadCombination[] {
  return combinations.filter((combination) => combination.name.startsWith(namePrefix))
}

/** 组合的系数现在直接是 `工况名 → 系数`；把工况名映射回样式 id 便于对拍。 */
function factorsOf(
  combination: DocumentLoadCombination,
  patternIdToCaseName: ReadonlyMap<number, number>,
): Record<string, number> {
  const result: Record<string, number> = {}
  for (const [caseName, factor] of Object.entries(combination.factors)) {
    const pair = [...patternIdToCaseName.entries()].find(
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
  assert.ok(
    result.notes.some((note) => /准永久组合只含恒载与活载/.test(note)),
    `实际 notes：${JSON.stringify(result.notes)}`,
  )
})

test('多个活载样式：标准组合按每个活载逐一主导，准永久组合按各自 ψq 叠加', () => {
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

  const standards = find(result.combinations, '标准组合')
  assert.deepEqual(
    standards.map((item) => item.name),
    ['标准组合：活载 A 主导', '标准组合：活载 B 主导'],
    '每个活载各主导一条标准组合，主导活载取 1.0',
  )
  const aLed = standards[0]
  assert.ok(aLed)
  assert.deepEqual(factorsOf(aLed, mapping), {
    '1': 1,
    '2': 1,
    '3': 0.7, // 伴随活载 ψc=0.7
  })
  const bLed = standards[1]
  assert.ok(bLed)
  assert.deepEqual(factorsOf(bLed, mapping), { '1': 1, '3': 1, '2': 0.7 })

  // 准永久组合没有"主导活载"：每个活载都乘自己的 ψq（缺省 0.6）。
  const [quasiPermanent] = find(result.combinations, '准永久组合')
  assert.ok(quasiPermanent)
  assert.deepEqual(factorsOf(quasiPermanent, mapping), { '1': 1, '2': 0.6, '3': 0.6 })

  // 基本组合仍按每个可变样式逐一主导；伴随活载取 1.5×ψc=1.05。
  const fundamentals = find(result.combinations, '基本组合')
  assert.deepEqual(
    fundamentals.map((item) => item.name),
    ['基本组合：活载 A 主导', '基本组合：活载 B 主导'],
  )
  const liveALed = fundamentals[0]
  assert.ok(liveALed)
  assert.deepEqual(factorsOf(liveALed, mapping), { '1': 1.3, '2': 1.5, '3': 1.05 })
})

test('准永久 ψq 按常见类别区分，未识别类别回落到缺省 0.6', () => {
  const dead = pattern(1, '恒载', 'dead')
  const hotel = pattern(2, '楼面活载-旅馆', 'live')
  const meeting = pattern(3, '楼面活载-会议', 'live')
  const dense = pattern(4, '楼面活载-密集走廊', 'live')
  const stand = pattern(5, '楼面活载-看台', 'live')
  const kitchenDining = pattern(6, '楼面活载-厨房（餐厅）', 'live')
  const kitchenOther = pattern(7, '楼面活载-厨房（其他）', 'live')
  const unknown = pattern(8, '设备活载', 'live')
  const patterns = [
    dead,
    hotel,
    meeting,
    dense,
    stand,
    kitchenDining,
    kitchenOther,
    unknown,
  ]
  const mapping = new Map([
    [1, 11],
    [2, 12],
    [3, 13],
    [4, 14],
    [5, 15],
    [6, 16],
    [7, 17],
    [8, 18],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  const [quasiPermanent] = find(result.combinations, '准永久组合')
  assert.ok(quasiPermanent)
  assert.deepEqual(factorsOf(quasiPermanent, mapping), {
    '1': 1,
    '2': 0.4, // 旅馆
    '3': 0.5, // 会议
    '4': 0.3, // 密集走廊
    '5': 0.3, // 看台
    '6': 0.7, // 厨房（餐厅）
    '7': 0.5, // 厨房（其他）
    '8': 0.6, // 未识别类别：缺省
  })

  // 推断与缺省回退都要在 notes 里带样式名和实际采用的 ψ。
  const noteText = result.notes.join('\n')
  assert.match(noteText, /样式 楼面活载-旅馆（活载）：[^\n]*ψq=0\.4（按名称推断/)
  assert.match(noteText, /样式 设备活载（活载）：[^\n]*ψq=0\.6（缺省/)

  // 标准组合按主导活载逐一枚举；厨房（餐厅）主导时其余活载按 ψc=0.7 伴随。
  const kitchenLed = find(result.combinations, '标准组合').find(
    (item) => item.name === '标准组合：楼面活载-厨房（餐厅） 主导',
  )
  assert.ok(kitchenLed, `实际名称：${JSON.stringify(find(result.combinations, '标准组合').map((item) => item.name))}`)
  assert.deepEqual(factorsOf(kitchenLed, mapping), {
    '1': 1,
    '2': 0.7,
    '3': 0.7,
    '4': 0.7,
    '5': 0.7,
    '6': 1,
    '7': 0.7,
    '8': 0.7,
  })

  const kitchenFundamental = find(result.combinations, '基本组合').find(
    (item) => item.name === '基本组合：楼面活载-厨房（餐厅） 主导',
  )
  assert.ok(kitchenFundamental)
  assert.deepEqual(factorsOf(kitchenFundamental, mapping), {
    '1': 1.3,
    '2': 1.05,
    '3': 1.05,
    '4': 1.05,
    '5': 1.05,
    '6': 1.5,
    '7': 1.05,
    '8': 1.05,
  })
})

test('歧义名按更具体规则归类：教学楼、厨房其他、办公走廊；裸走廊/楼梯/屋面活载走缺省并记 notes', () => {
  const dead = pattern(1, '恒载', 'dead')
  const teaching = pattern(2, '教学楼', 'live')
  const kitchenOther = pattern(3, '厨房（其他）', 'live')
  const officeCorridor = pattern(4, '办公走廊', 'live')
  const corridor = pattern(5, '走廊', 'live')
  const stair = pattern(6, '楼梯', 'live')
  const roof = pattern(7, '屋面活载', 'live')
  const teachingCorridor = pattern(8, '教学楼走廊', 'live')
  const patterns = [
    dead,
    teaching,
    kitchenOther,
    officeCorridor,
    corridor,
    stair,
    roof,
    teachingCorridor,
  ]
  const mapping = new Map([
    [1, 11],
    [2, 12],
    [3, 13],
    [4, 14],
    [5, 15],
    [6, 16],
    [7, 17],
    [8, 18],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  const [quasiPermanent] = find(result.combinations, '准永久组合')
  assert.ok(quasiPermanent)
  assert.deepEqual(factorsOf(quasiPermanent, mapping), {
    '1': 1,
    '2': 0.5, // 教学楼单独出现 = 教室/会议，不是走廊的 0.3
    '3': 0.5, // 厨房（其他）= 0.5
    '4': 0.5, // 办公走廊 = 办公走廊/门厅档，不是办公的 0.4
    '5': 0.6, // 裸走廊：子类未明，缺省
    '6': 0.6, // 裸楼梯：多层住宅/其他未明，缺省
    '7': 0.6, // 裸屋面活载：上人/不上人未明，ψq 缺省
    '8': 0.3, // 教学楼走廊 = 人员密集走廊档
  })

  const noteText = result.notes.join('\n')
  assert.match(noteText, /样式 教学楼（活载）：[^\n]*ψq=0\.5（按名称推断/)
  assert.match(noteText, /样式 办公走廊（活载）：[^\n]*ψq=0\.5（按名称推断/)
  assert.match(noteText, /样式 教学楼走廊（活载）：[^\n]*ψq=0\.3（按名称推断/)
  assert.match(noteText, /样式 走廊（活载）：[^\n]*ψq=0\.6（缺省/)
  assert.match(noteText, /样式 楼梯（活载）：[^\n]*ψq=0\.6（缺省/)
  assert.match(noteText, /样式 屋面活载（活载）：[^\n]*ψq=0\.6（缺省[^\n]*GE 组合值系数=0/)
})

test('一般资料档案室/资料档案室按 0.7/0.5/GE 0.5；书库/档案库仍为 0.8 档', () => {
  const dead = pattern(1, '恒载', 'dead')
  const general = pattern(2, '一般资料档案室', 'live')
  const material = pattern(3, '资料档案室', 'live')
  const archive = pattern(4, '档案库', 'live')
  const stack = pattern(5, '书库', 'live')
  const patterns = [dead, general, material, archive, stack]
  const mapping = new Map([
    [1, 11],
    [2, 12],
    [3, 13],
    [4, 14],
    [5, 15],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: [...casesFor(patterns), spectrumCase('反应谱 X')] }),
  )

  const [quasiPermanent] = find(result.combinations, '准永久组合')
  assert.ok(quasiPermanent)
  assert.deepEqual(factorsOf(quasiPermanent, mapping), {
    '1': 1,
    '2': 0.5, // 一般资料档案室：ψq=0.5
    '3': 0.5, // 资料档案室：ψq=0.5
    '4': 0.8, // 档案库：ψq=0.8
    '5': 0.8, // 书库：ψq=0.8
  })

  // ψc：档案库主导时，一般资料档案室/资料档案室按 0.7 伴随，书库按 0.9。
  const archiveLed = find(result.combinations, '标准组合').find(
    (item) => item.name === '标准组合：档案库 主导',
  )
  assert.ok(archiveLed, `实际名称：${JSON.stringify(find(result.combinations, '标准组合').map((item) => item.name))}`)
  assert.deepEqual(factorsOf(archiveLed, mapping), {
    '1': 1,
    '2': 0.7,
    '3': 0.7,
    '4': 1,
    '5': 0.9,
  })

  const [seismic] = find(result.combinations, '抗震基本组合')
  assert.ok(seismic)
  assert.deepEqual(seismic.factors, {
    '工况 1': 1.3,
    '工况 2': 0.65, // 1.3×GE 0.5
    '工况 3': 0.65, // 1.3×GE 0.5
    '工况 4': 1.04, // 1.3×GE 0.8
    '工况 5': 1.04, // 1.3×GE 0.8
    '反应谱 X': 1.4,
  })

  const noteText = result.notes.join('\n')
  assert.match(noteText, /样式 一般资料档案室（活载）：[^\n]*ψq=0\.5（按名称推断/)
  assert.match(noteText, /样式 资料档案室（活载）：[^\n]*ψq=0\.5（按名称推断/)
  assert.match(noteText, /样式 档案库（活载）：[^\n]*ψq=0\.8（按名称推断/)
  assert.match(noteText, /样式 书库（活载）：[^\n]*ψq=0\.8（按名称推断/)
})

test('裸档案室类别未明：ψq 缺省 0.6、ψc 缺省 0.7，GE 无法归类且提示类别标签', () => {
  const dead = pattern(1, '恒载', 'dead')
  const bare = pattern(2, '档案室', 'live')
  const archive = pattern(3, '档案库', 'live')
  const patterns = [dead, bare, archive]
  const mapping = new Map([
    [1, 11],
    [2, 12],
    [3, 13],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: [...casesFor(patterns), spectrumCase('反应谱 X')] }),
  )

  const [quasiPermanent] = find(result.combinations, '准永久组合')
  assert.ok(quasiPermanent)
  assert.deepEqual(factorsOf(quasiPermanent, mapping), {
    '1': 1,
    '2': 0.6, // 裸档案室：ψq 缺省
    '3': 0.8,
  })

  // ψc：档案库主导时，裸档案室按缺省 0.7 伴随。
  const archiveLed = find(result.combinations, '标准组合').find(
    (item) => item.name === '标准组合：档案库 主导',
  )
  assert.ok(archiveLed)
  assert.deepEqual(factorsOf(archiveLed, mapping), { '1': 1, '2': 0.7, '3': 1 })

  assert.equal(
    find(result.combinations, '抗震基本组合').length,
    0,
    '裸档案室 GE 无法归类 → 全部抗震组合跳过',
  )
  const noteText = result.notes.join('\n')
  assert.match(noteText, /样式 档案室（活载）：[^\n]*ψq=0\.6（缺省/)
  assert.match(noteText, /样式 档案室 的「档案室」类别未明/)
  assert.match(noteText, /\[类别=一般资料档案室\] 或 \[类别=档案库\]/)
  assert.match(noteText, /样式 档案室（活载）：[^\n]*GE 组合值系数无法确定（GB 50011 表 5\.1\.3 无法按样式名归类/)
})

test('显式 ψ 标签覆盖缺省/类别；[类别=...] 可给无类别词的样式定类', () => {
  const dead = pattern(1, '恒载', 'dead')
  const kitchen = pattern(2, '厨房（餐厅） [ψq=0.5]', 'live')
  const tagged = pattern(3, 'LL-1 [类别=旅馆]', 'live')
  const meeting = pattern(4, '会议 [ψc=0.9]', 'live')
  const patterns = [dead, kitchen, tagged, meeting]
  const mapping = new Map([
    [1, 11],
    [2, 12],
    [3, 13],
    [4, 14],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  const [quasiPermanent] = find(result.combinations, '准永久组合')
  assert.ok(quasiPermanent)
  assert.deepEqual(factorsOf(quasiPermanent, mapping), {
    '1': 1,
    '2': 0.5, // [ψq=0.5] 压过"厨房（餐厅）"推断的 0.7
    '3': 0.4, // [类别=旅馆]
    '4': 0.5, // 会议
  })

  const standards = find(result.combinations, '标准组合')
  const kitchenLed = standards.find(
    (item) => item.name === '标准组合：厨房（餐厅） [ψq=0.5] 主导',
  )
  assert.ok(kitchenLed)
  assert.deepEqual(factorsOf(kitchenLed, mapping), {
    '1': 1,
    '2': 1,
    '3': 0.7,
    '4': 0.9, // [ψc=0.9]
  })
  const taggedLed = standards.find((item) => item.name === '标准组合：LL-1 [类别=旅馆] 主导')
  assert.ok(taggedLed)
  assert.deepEqual(factorsOf(taggedLed, mapping), { '1': 1, '3': 1, '2': 0.7, '4': 0.9 })

  const meetingFundamental = find(result.combinations, '基本组合').find(
    (item) => item.name === '基本组合：会议 [ψc=0.9] 主导',
  )
  assert.ok(meetingFundamental)
  assert.deepEqual(factorsOf(meetingFundamental, mapping), {
    '1': 1.3,
    '2': 1.05,
    '3': 1.05,
    '4': 1.5,
  })
})

test('非法 ψ 覆盖记 notes 并回退；[ψq=0] 的样式不进入准永久组合', () => {
  const dead = pattern(1, '恒载', 'dead')
  const broken = pattern(2, '活载 [ψq=abc]', 'live')
  const zero = pattern(3, '活载 [ψq=0]', 'live')
  const patterns = [dead, broken, zero]
  const mapping = new Map([
    [1, 11],
    [2, 12],
    [3, 13],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  assert.ok(
    result.notes.some((note) => /系数覆盖.*ψq=abc.*已忽略/.test(note)),
    `实际 notes：${JSON.stringify(result.notes)}`,
  )
  const [quasiPermanent] = find(result.combinations, '准永久组合')
  assert.ok(quasiPermanent)
  assert.deepEqual(factorsOf(quasiPermanent, mapping), {
    '1': 1,
    '2': 0.6, // 非法覆盖被忽略，回落到缺省
  })
})

/* ─────────────────────────── 抗震基本组合 ─────────────────────────── */

test('抗震基本组合（反应谱）：γG(GE)=1.3 + γEh=1.4，重力代表值含活载 ψge', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '楼面活载-旅馆', 'live')
  const patterns = [dead, live]

  const result = GB50068_AUTO_GENERATOR.generate(
    document({
      patterns,
      cases: [...casesFor(patterns), spectrumCase('反应谱 X')],
    }),
  )

  const seismic = find(result.combinations, '抗震基本组合')
  assert.equal(seismic.length, 1, '反应谱只生成一条：方向 ± 由结果层的 S−R / S+R 包络负责')
  const combination = seismic[0]
  assert.ok(combination)
  assert.equal(combination.name, '抗震基本组合：反应谱 X（反应谱）')
  assert.equal(combination.kind, 'linear-add')
  assert.equal(combination.category, 'fundamental')
  assert.deepEqual(combination.factors, {
    '工况 1': 1.3, // γG(GE)
    '工况 2': 0.65, // 1.3×ψge(旅馆按 GB 50011 表 5.1.3 取 0.5，不是 ψq=0.4)
    '反应谱 X': 1.4, // γEh
  })

  const nonSeismic = result.combinations.filter((item) => !item.name.startsWith('抗震基本组合'))
  assert.ok(
    nonSeismic.every((item) => !Object.hasOwn(item.factors, '反应谱 X')),
    '反应谱不能被静默塞进非抗震组合',
  )
  assert.ok(result.notes.some((note) => /γG\(GE\)=1\.3/.test(note)))
  assert.ok(result.notes.some((note) => /γEh=1\.4/.test(note)))
  assert.ok(result.notes.some((note) => /GB 50011-2010 2024 年版表 5\.4\.1/.test(note)))
  assert.ok(result.notes.some((note) => /S−R \/ S\+R/.test(note)))
})

test('抗震重力代表值 ψge 可单独覆盖，不影响准永久 ψq', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '楼面活载-旅馆 [ψge=0.8]', 'live')
  const patterns = [dead, live]
  const mapping = new Map([
    [1, 11],
    [2, 12],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({
      patterns,
      cases: [...casesFor(patterns), spectrumCase('反应谱 X')],
    }),
  )

  const [seismic] = find(result.combinations, '抗震基本组合')
  assert.ok(seismic)
  assert.deepEqual(seismic.factors, {
    '工况 1': 1.3,
    '工况 2': 1.04, // 1.3×ψge；ψge 被 [ψge=0.8] 覆盖
    '反应谱 X': 1.4,
  })

  const [quasiPermanent] = find(result.combinations, '准永久组合')
  assert.ok(quasiPermanent)
  assert.deepEqual(factorsOf(quasiPermanent, mapping), { '1': 1, '2': 0.4 })
})

test('抗震 GE 按 GB 50011 表 5.1.3 独立取值：楼面/书库/按实际/屋面/雪', () => {
  const dead = pattern(1, '恒载', 'dead')
  const hotel = pattern(2, '楼面活载-旅馆', 'live')
  const archive = pattern(3, '楼面活载-书库', 'live')
  const actual = pattern(4, '设备活载 按实际计算', 'live')
  const roof = pattern(5, '屋面活载', 'live')
  const snow = pattern(6, '雪荷载', 'snow')
  const patterns = [dead, hotel, archive, actual, roof, snow]

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: [...casesFor(patterns), spectrumCase('反应谱 X')] }),
  )

  const [seismic] = find(result.combinations, '抗震基本组合')
  assert.ok(seismic)
  assert.deepEqual(seismic.factors, {
    '工况 1': 1.3, // 恒载
    '工况 2': 0.65, // 1.3×0.5（其他民用楼面活，等效均布）
    '工况 3': 1.04, // 1.3×0.8（书库/档案库）
    '工况 4': 1.3, // 1.3×1.0（按实际计算）
    // 工况 5（屋面活载）GE 系数为 0，按"不计入"省略
    '工况 6': 0.65, // 1.3×0.5（雪荷载）
    '反应谱 X': 1.4,
  })

  const noteText = result.notes.join('\n')
  assert.match(noteText, /样式 楼面活载-旅馆（活载）：[^\n]*GE 组合值系数=0\.5（GB 50011 表 5\.1\.3；/)
  assert.match(noteText, /样式 楼面活载-书库（活载）：[^\n]*GE 组合值系数=0\.8（GB 50011 表 5\.1\.3；书库\/档案库）/)
  assert.match(noteText, /样式 设备活载 按实际计算（活载）：[^\n]*GE 组合值系数=1（GB 50011 表 5\.1\.3；按实际计算）/)
  assert.match(noteText, /样式 屋面活载（活载）：[^\n]*GE 组合值系数=0（GB 50011 表 5\.1\.3；屋面活荷载（不计入 GE））/)
  assert.match(noteText, /样式 雪荷载（雪载）：[^\n]*GE 组合值系数=0\.5（GB 50011 表 5\.1\.3 雪荷载）/)
})

test('GE 无法归类的活载：跳过全部抗震组合并写 notes，不回落 ψq', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const patterns = [dead, live]

  const result = GB50068_AUTO_GENERATOR.generate(
    document({
      patterns,
      cases: [...casesFor(patterns), spectrumCase('反应谱 X')],
    }),
  )

  assert.equal(find(result.combinations, '抗震基本组合').length, 0)
  const noteText = result.notes.join('\n')
  assert.match(noteText, /样式 活载（活载）：[^\n]*GE 组合值系数无法确定/)
  assert.match(noteText, /无法生成抗震基本组合：[^\n]*活载（id 2）/)
  assert.match(noteText, /不会拿 ψq 代替/)
  assert.ok(find(result.combinations, '基本组合').length > 0, '非抗震组合照常生成')
})

test('GE 无法归类但显式 [ψge=...] 时仍可生成抗震组合', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载 [ψge=0.5]', 'live')
  const patterns = [dead, live]

  const result = GB50068_AUTO_GENERATOR.generate(
    document({
      patterns,
      cases: [...casesFor(patterns), spectrumCase('反应谱 X')],
    }),
  )

  const [seismic] = find(result.combinations, '抗震基本组合')
  assert.ok(seismic)
  assert.deepEqual(seismic.factors, {
    '工况 1': 1.3,
    '工况 2': 0.65, // 显式 [ψge=0.5]，不依赖名称归类
    '反应谱 X': 1.4,
  })
})

test('抗震基本组合（seismic 样式）：生成 ±1.4 两条，重力代表值用 ψge', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '楼面活载-旅馆', 'live')
  const earthquake = pattern(3, '地震作用', 'seismic')
  const patterns = [dead, live, earthquake]

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  const seismic = find(result.combinations, '抗震基本组合')
  assert.deepEqual(
    seismic.map((item) => item.name),
    ['抗震基本组合：地震作用 正向', '抗震基本组合：地震作用 反向'],
  )
  const positive = seismic[0]
  const negative = seismic[1]
  assert.ok(positive)
  assert.ok(negative)
  assert.deepEqual(positive.factors, {
    '工况 1': 1.3,
    '工况 2': 0.65,
    '工况 3': 1.4,
  })
  assert.deepEqual(negative.factors, {
    '工况 1': 1.3,
    '工况 2': 0.65,
    '工况 3': -1.4,
  })
  assert.equal(positive.category, 'fundamental')
  assert.equal(negative.category, 'fundamental')

  const nonSeismic = result.combinations.filter((item) => !item.name.startsWith('抗震基本组合'))
  assert.ok(
    nonSeismic.every((item) => !Object.hasOwn(item.factors, '工况 3')),
    '地震样式不能混进非抗震组合',
  )
  assert.ok(result.notes.some((note) => /地震样式/.test(note)))
})

test('地震样式缺单样式工况：记 notes，不生成抗震组合', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const earthquake = pattern(3, '地震', 'seismic')
  const patterns = [dead, live, earthquake]

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor([dead, live]) }),
  )

  assert.ok(
    result.notes.some((note) => /没有与地震样式 地震（id 3）一一对应的工况/.test(note)),
    `实际 notes：${JSON.stringify(result.notes)}`,
  )
  assert.equal(find(result.combinations, '抗震基本组合').length, 0)
})

test('含地面运动的时程工况：不静默跳过，写 notes 且不伪造抗震组合', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const patterns = [dead, live]

  const result = GB50068_AUTO_GENERATOR.generate(
    document({
      patterns,
      cases: [...casesFor(patterns), groundMotionCase('时程地震')],
    }),
  )

  assert.ok(
    result.notes.some((note) => /时程工况「时程地震」含地面运动/.test(note)),
    `实际 notes：${JSON.stringify(result.notes)}`,
  )
  assert.equal(find(result.combinations, '抗震基本组合').length, 0)
  assert.ok(find(result.combinations, '基本组合').length > 0, '非抗震组合照常生成')
})

test('地震样式只进入抗震组合；未知种类不参与且记 notes', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '楼面活载-旅馆', 'live')
  const seismic = pattern(3, '地震', 'seismic')
  const prestress = pattern(4, '预应力', 'prestress')
  const patterns = [dead, live, seismic, prestress]

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  assert.ok(
    result.notes.some((note) => /预应力（prestress，id 4）/.test(note)),
    `实际 notes：${JSON.stringify(result.notes)}`,
  )
  assert.equal(
    find(result.combinations, '抗震基本组合').length,
    2,
    '地震样式进入 ±1.4 两条抗震组合',
  )
  assert.ok(
    result.combinations
      .filter((item) => !item.name.startsWith('抗震基本组合'))
      .every((item) => !Object.hasOwn(item.factors, '工况 3') && !Object.hasOwn(item.factors, '工况 4')),
    '地震/未知种类不能被静默塞进非抗震组合',
  )
})

test('温度样式进入基本/标准/准永久组合（ψc=0.6、ψq=0.4），但不是 GE 也不进抗震组合', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '楼面活载-旅馆', 'live')
  const seismic = pattern(3, '地震', 'seismic')
  const plus = pattern(4, 'T+', 'temperature')
  const minus = pattern(5, 'T-', 'temperature')
  const patterns = [dead, live, seismic, plus, minus]
  const mapping = new Map([
    [1, 11],
    [2, 12],
    [3, 13],
    [4, 14],
    [5, 15],
  ])

  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: casesFor(patterns) }),
  )

  const fundamentals = find(result.combinations, '基本组合')
  assert.equal(fundamentals.length, 3, '活载、T+、T- 各主导一条基本组合')
  const liveLed = fundamentals.find((item) => item.name === '基本组合：楼面活载-旅馆 主导')
  const plusLed = fundamentals.find((item) => item.name === '基本组合：T+ 主导')
  const minusLed = fundamentals.find((item) => item.name === '基本组合：T- 主导')
  assert.ok(liveLed)
  assert.ok(plusLed)
  assert.ok(minusLed)
  assert.deepEqual(factorsOf(liveLed, mapping), {
    '1': 1.3,
    '2': 1.5,
    '4': 0.9, // 温度作为伴随：1.5 × ψc 0.6
    '5': 0.9,
  })
  assert.deepEqual(factorsOf(plusLed, mapping), {
    '1': 1.3,
    '2': 1.05,
    '4': 1.5,
    '5': 0.9,
  })
  assert.deepEqual(factorsOf(minusLed, mapping), {
    '1': 1.3,
    '2': 1.05,
    '4': 0.9,
    '5': 1.5,
  })

  const standards = find(result.combinations, '标准组合')
  assert.equal(standards.length, 1)
  assert.deepEqual(factorsOf(standards[0]!, mapping), {
    '1': 1,
    '2': 1,
    '4': 0.6,
    '5': 0.6,
  })

  const quasi = find(result.combinations, '准永久组合')
  assert.equal(quasi.length, 1)
  assert.deepEqual(factorsOf(quasi[0]!, mapping), {
    '1': 1,
    '2': 0.4,
    '4': 0.4,
    '5': 0.4,
  })

  const seismicCombinations = find(result.combinations, '抗震基本组合')
  assert.equal(seismicCombinations.length, 2)
  for (const combination of seismicCombinations) {
    const factors = factorsOf(combination, mapping)
    assert.equal(factors['4'], undefined, '温度不进抗震基本组合')
    assert.equal(factors['5'], undefined, '温度不进抗震基本组合')
    assert.equal(factors['1'], 1.3)
    assert.equal(factors['2'], 0.65, 'GE 中活载按 1.3 × 0.5')
    assert.equal(Math.abs(factors['3'] ?? 0), 1.4)
  }

  const noteText = result.notes.join('\n')
  assert.match(noteText, /温度样式 T\+（id 4）、T-（id 5） 已按可变作用处理/)
  assert.match(noteText, /GB 50009-2012 第 9\.1\.3 条：ψc=0\.6、ψq=0\.4/)
  assert.match(noteText, /样式 T\+（温度）：ψc=0\.6（GB 50009-2012 第 9\.1\.3 条）/)
  assert.match(noteText, /样式 T\+（温度）：[^\n]*ψq=0\.4（GB 50009-2012 第 9\.1\.3 条，进入准永久组合）/)
  assert.match(noteText, /样式 T\+（温度）：[^\n]*GE 不计入/)
})

/* ─────────────────────────── 纯函数 / 系数声明 ─────────────────────────── */

test('畸形 pattern（缺 name / 非字符串 name / 缺 kind / 缺 id / null）不抛异常，记 notes 并跳过', () => {
  const dead = pattern(1, '恒载', 'dead')
  const live = pattern(2, '活载', 'live')
  const base = document({ patterns: [dead, live], cases: casesFor([dead, live]) })
  const broken = {
    ...base,
    patterns: [
      dead,
      live,
      { id: 3, kind: 'live', loads: [] },
      { id: 4, name: 42, kind: 'live', loads: [] },
      { id: 5, name: '缺 kind', loads: [] },
      { name: '缺 id', kind: 'live', loads: [] },
      null,
    ],
  } as unknown as ProjectDocumentV8

  let result: ReturnType<typeof GB50068_AUTO_GENERATOR.generate> | undefined
  assert.doesNotThrow(() => {
    result = GB50068_AUTO_GENERATOR.generate(broken)
  }, '畸形 patterns 不得让生成器抛 TypeError')
  assert.ok(result)

  const noteText = result.notes.join('\n')
  assert.match(noteText, /patterns\[2\]（id=3）缺少非空 name/)
  assert.match(noteText, /patterns\[3\]（id=4）缺少非空 name/)
  assert.match(noteText, /样式 缺 kind 缺少可识别的 kind/)
  assert.match(noteText, /样式 缺 id 缺少有效 id/)
  assert.match(noteText, /patterns\[6\] 不是对象（实际 null）/)

  // 坏的被跳过，好的照常参与组合。
  assert.ok(
    result.combinations.some((combination) => Object.hasOwn(combination.factors, '工况 2')),
    '有效活载仍应进入组合',
  )
})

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
  assert.match(declaration, /ψc\(温度\)=0\.6/)
  assert.match(declaration, /ψq\(活\)=0\.6/)
  assert.match(declaration, /ψq\(温度\)=0\.4/)
  assert.match(declaration, /温度作用不计入 GE/)
  assert.match(declaration, /γG\(GE\)=1\.3/)
  assert.match(declaration, /γEh=1\.4/)
  assert.match(declaration, /GB 50011-2010 2024 年版表 5\.4\.1/)
  assert.match(declaration, /不是规范表/)
  assert.match(declaration, /\[ψq=0\.4\]/)
  assert.match(declaration, /\[类别=旅馆\]/)
  assert.match(declaration, /GE 组合值系数按 GB 50011 表 5\.1\.3 独立取值，不沿用 ψq/)
  assert.match(declaration, /频遇组合\/ψf 尚未实现/)
})

test('生成器元数据：id / label / 规范版本稳定（调用方按 id 取用）', () => {
  assert.equal(GB50068_AUTO_GENERATOR.id, GB50068_AUTO_GENERATOR_ID)
  assert.equal(GB50068_AUTO_GENERATOR.id, 'gb50068-auto')
  assert.equal(GB50068_AUTO_GENERATOR.code, 'GB 50068-2018 / GB 50011-2010（2024 年版）')
  assert.equal(GB50068_AUTO_GENERATOR.codeVersion, '2018 / 2024')
  assert.match(GB50068_AUTO_GENERATOR.label, /自动组合/)
})

/* ─────────────────────────── 装配 ─────────────────────────── */

test('插件：装载后登记进 ctx.structCombinationGenerators，dispose 时注销', async () => {
  const ctx = new Context()
  const workbench = await ctx.plugin(structWorkbenchPlugin)

  assert.equal(ctx.structCombinationGenerators.has(GB50068_AUTO_GENERATOR_ID), false)
  const plugin = await ctx.plugin(NormCnCombinationPlugin)

  assert.equal(
    ctx.structCombinationGenerators.get(GB50068_AUTO_GENERATOR_ID)?.code,
    'GB 50068-2018 / GB 50011-2010（2024 年版）',
  )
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

test('ADR-0079 A-26：屋面电梯机房与显式 [类别=...] 标签不被屋面规则归零 GE', () => {
  const dead = pattern(1, '恒载', 'dead')
  const machine = pattern(2, '屋面电梯机房', 'live')
  const tagged = pattern(3, '屋面改造荷载 [类别=旅馆]', 'live')
  const patterns = [dead, machine, tagged]
  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: [...casesFor(patterns), spectrumCase('反应谱 X')] }),
  )
  const [seismic] = find(result.combinations, '抗震基本组合')
  assert.ok(seismic)
  assert.equal(seismic.factors['工况 2'], 0.65, '屋面电梯机房 GE 应取 0.5（1.3×0.5=0.65）')
  assert.equal(seismic.factors['工况 3'], 0.65, '显式 [类别=旅馆] 应覆盖样式名里的“屋面”词')
})

test('ADR-0079 A-26：基本组合按 GB 50009 5.3.1 互斥屋面活荷载与雪荷载，且竖向 RSA 与缺失口径留 notes', () => {
  const dead = pattern(1, '恒载', 'dead')
  const floor = pattern(2, '楼面活载-办公', 'live')
  const roof = pattern(3, '上人屋面活载', 'live')
  const snow = pattern(4, '雪荷载', 'snow')
  const patterns = [dead, floor, roof, snow]
  const verticalRsa: DocumentLoadCase = {
    name: '反应谱 Z',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: 'MODAL',
      spectrumId: 1,
      combination: 'cqc',
      damping: 0.05,
      directions: [{ dir: 2, factor: 1 }],
    },
  }
  const result = GB50068_AUTO_GENERATOR.generate(
    document({ patterns, cases: [...casesFor(patterns), verticalRsa] }),
  )
  const fundamentals = result.combinations.filter(
    (combo) => combo.category === 'fundamental' && combo.name.startsWith('基本组合：'),
  )
  for (const combo of fundamentals) {
    assert.ok(
      !(combo.factors['工况 3'] !== undefined && combo.factors['工况 4'] !== undefined),
      `组合「${combo.name}」不得同时包含屋面活荷载与雪荷载`,
    )
  }
  assert.ok(fundamentals.some((c) => c.name === '基本组合：楼面活载-办公 主导（伴随屋面活）'))
  assert.ok(fundamentals.some((c) => c.name === '基本组合：楼面活载-办公 主导（伴随雪）'))
  const noteText = result.notes.join('\n')
  assert.match(noteText, /GB 50009 5\.3\.1/)
  assert.match(noteText, /竖向（Z 向）激励.*γEv=1\.4/)
  assert.match(noteText, /1\.0D \+ 1\.5W/)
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
