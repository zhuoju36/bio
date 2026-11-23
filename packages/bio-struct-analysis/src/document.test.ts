import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@zhuoju36/bio-core'

import {
  CONVENTIONS,
  FORMAT_VERSION,
  NODE_SNAP_TOLERANCE,
  allocateEntityId,
  displayValue,
  isDerivedValueOverridden,
  migrateDocumentV1ToV2,
  nodeKey,
  recomputeDerivedValue,
  sectionHeight,
} from './document.ts'
import type { DerivedValue, LoadPattern, ProjectDocument, SectionDef } from './document.ts'

test('格式版本与约定版本是固定常量', () => {
  // 加荷载样式层（v1 → v2）与施工阶段（v2 → v3）都是不兼容变更：
  // 读到旧版本必须走迁移，不能按当前结构猜着读。
  assert.equal(FORMAT_VERSION, 3)
  assert.equal(CONVENTIONS, 'bio/v1')
})

test('派生值展示：有 manual 时展示 manual', () => {
  const value: DerivedValue<number> = { auto: 100, manual: 120 }
  assert.equal(displayValue(value), 120)
})

test('派生值展示：没有 manual 时展示 auto', () => {
  const value: DerivedValue<number> = { auto: 100 }
  assert.equal(displayValue(value), 100)
})

test('派生值展示：manual 为 0 是合法覆盖，不能用真值判断丢掉它', () => {
  const value: DerivedValue<number> = { auto: 100, manual: 0 }
  assert.equal(isDerivedValueOverridden(value), true)
  assert.equal(displayValue(value), 0)
})

test('人工覆盖标记：只有 manual 才算覆盖', () => {
  assert.equal(isDerivedValueOverridden({ auto: 1 }), false)
  assert.equal(isDerivedValueOverridden({ auto: 1, manual: 1 }), true)
})

test('manual 为 null 视为未覆盖（与省略同义）', () => {
  const value: DerivedValue<number> = { auto: 1, manual: null }

  assert.equal(displayValue(value), 1)
  assert.equal(isDerivedValueOverridden(value), false, 'null 不能标记为已覆盖')
  // 重算也不把 null 变成“已覆盖”。
  const recomputed = recomputeDerivedValue(value, 2)
  assert.equal(displayValue(recomputed), 2)
  assert.equal(isDerivedValueOverridden(recomputed), false)
})

test('重算只更新 auto，manual 与 overriddenBy 原样保留', () => {
  const before: DerivedValue<number> = { auto: 4, manual: 6, overriddenBy: '张工 2026-11-20' }
  const after = recomputeDerivedValue(before, 5)

  assert.equal(after.auto, 5)
  assert.equal(after.manual, 6, '重算不得清除人工值')
  assert.equal(after.overriddenBy, '张工 2026-11-20')
  assert.equal(displayValue(after), 6, '展示仍以人工值为准')
})

test('连续重算后人工值仍在：自动值变化只更新 auto', () => {
  const first = recomputeDerivedValue<number>({ auto: 4, manual: 6 }, 5)
  const second = recomputeDerivedValue(first, 9)

  assert.equal(second.auto, 9)
  assert.equal(second.manual, 6)
})

test('重算返回新对象，不修改原派生值（文档层不可变）', () => {
  const before: DerivedValue<string> = { auto: 'Φ20', manual: 'Φ25', overriddenBy: '李工' }
  const after = recomputeDerivedValue(before, 'Φ22')

  assert.notEqual(after, before)
  assert.equal(before.auto, 'Φ20')
  assert.equal(after.auto, 'Φ22')
})

test('分配 id：发出 nextId 并推进计数器，不修改原文档', () => {
  const doc = { nextId: 3 }
  const allocation = allocateEntityId(doc)

  assert.deepEqual(allocation, { id: 3, nextId: 4 })
  assert.equal(doc.nextId, 3, '分配是纯函数，写回由调用方完成')
})

test('分配 id：删除最高编号后不回退，已删除的编号不会再发出', () => {
  // 假设实体 2 已被删除，但计数器顶在 3；下一次分配必须是 3，而不是 2。
  const afterDeletion = allocateEntityId({ nextId: 3 })

  assert.equal(afterDeletion.id, 3)
  assert.notEqual(afterDeletion.id, 2)
  // 连续分配继续单调递增。
  assert.deepEqual(allocateEntityId({ nextId: afterDeletion.nextId }), { id: 4, nextId: 5 })
})

test('分配 id：文档计数器非法时显式失败，不发出可能重号的 id', () => {
  assert.throws(() => allocateEntityId({ nextId: 0 }), /计数器非法/)
  assert.throws(() => allocateEntityId({ nextId: 1.5 }), /计数器非法/)
})

test('nodeKey 逐轴量化，与派生规则同形', () => {
  assert.equal(nodeKey([0, 0, 0]), '0,0,0')
  assert.equal(nodeKey([0.0000004, 0, 0]), '0,0,0')
  assert.equal(nodeKey([0.0000006, 0, 0]), '1,0,0')
})

test('nodeKey 在欧氏距离很近但跨量化边界时给出不同键（这正是不能用欧氏距离的原因）', () => {
  const a: readonly [number, number, number] = [0.0000004, 0, 0]
  const b: readonly [number, number, number] = [0.0000006, 0, 0]

  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < NODE_SNAP_TOLERANCE)
  assert.notEqual(nodeKey(a), nodeKey(b))
})

test('nodeKey 拒绝非正容差', () => {
  assert.throws(() => nodeKey([0, 0, 0], 0), /容差必须是正数/)
  assert.throws(() => nodeKey([0, 0, 0], Number.NaN), /容差必须是正数/)
})


/* ───────────────────── v1 → v2 迁移（荷载样式层） ───────────────────── */

/**
 * 一份 v1 文档：两个工况，一个带自重与线荷载，一个带结点荷载。
 * 这里刻意不追求业务自洽（例如截面/材料引用）——迁移只负责结构搬运，
 * 自洽性由 `validateProjectDocument` 负责。
 */
function v1Document(): Record<string, unknown> {
  return {
    formatVersion: 1,
    guid: encodeIfcGuid('00000000-0000-4000-8000-000000000001'),
    name: 'v1 门式刚架',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 7,
    members: [],
    sections: [],
    materials: [],
    groups: [],
    supports: [],
    loadCases: [
      {
        id: 5,
        name: '恒载',
        kind: 'dead',
        gravity: 1.2,
        loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -30_000 }],
      },
      {
        id: 6,
        name: '风载',
        kind: 'wind',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 20_000 } }],
      },
    ],
    loadCombinations: [
      {
        id: 9,
        name: '基本组合',
        kind: 'fundamental',
        factors: [
          { caseId: 5, factor: 1.2 },
          { caseId: 6, factor: 1.4 },
        ],
      },
    ],
    analysisConfig: {
      type: 'linear',
      discretization: { segmentsPerMember: 1 },
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** 迁移后第一个样式（测试夹具保证非空）。 */
function firstPattern(doc: ProjectDocument): LoadPattern {
  const [pattern] = doc.patterns
  if (pattern === undefined) throw new Error('迁移结果没有任何荷载样式')
  return pattern
}

test('迁移：每个 v1 工况生成同名、同 kind、同 gravity、同 loads 的样式，工况改为 factor 1 引用', () => {
  const migrated = migrateDocumentV1ToV2(v1Document())

  // v1 一步迁到**当前版本**（3）：v2 → v3 只增加可选的 documentStages，
  // 没有要换算的数据，所以不存在"再跑一次 v2 → v3"。
  assert.equal(migrated.formatVersion, FORMAT_VERSION)
  assert.equal(migrated.patterns.length, 2)
  assert.equal(migrated.loadCases.length, 2)

  const deadPattern = firstPattern(migrated)
  assert.equal(deadPattern.name, '恒载')
  assert.equal(deadPattern.kind, 'dead')
  assert.equal(deadPattern.selfWeightMultiplier, 1.2)
  assert.deepEqual(deadPattern.loads, [
    { kind: 'line', member: 1, direction: 'local-z', q: -30_000 },
  ])

  const windPattern = migrated.patterns[1]!
  assert.equal(windPattern.name, '风载')
  assert.equal(windPattern.kind, 'wind')
  assert.deepEqual(windPattern.loads, [
    { kind: 'nodal', member: 1, end: 'j', components: { fx: 20_000 } },
  ])

  // 工况保留原 id/name，只换成对样式的引用；组合仍按 caseId 5/6 绑定工况。
  const deadCase = migrated.loadCases[0]!
  assert.equal(deadCase.id, 5)
  assert.equal(deadCase.name, '恒载')
  assert.deepEqual(deadCase.patterns, [{ patternId: deadPattern.id, factor: 1 }])
  assert.deepEqual(
    migrated.loadCases[1]!.patterns,
    [{ patternId: windPattern.id, factor: 1 }],
  )
  assert.deepEqual(migrated.loadCombinations[0]!.factors, [
    { caseId: 5, factor: 1.2 },
    { caseId: 6, factor: 1.4 },
  ])
})

test('迁移：多个 v1 工况同名时给样式加后缀，任何荷载都不丢', () => {
  const doc = v1Document()
  const cases = doc['loadCases'] as Record<string, unknown>[]
  const duplicated = [
    { ...cases[0]!, id: 11, loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -1 }] },
    { ...cases[0]!, id: 12, loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -2 }] },
    { ...cases[0]!, id: 13, loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -3 }] },
  ]
  const migrated = migrateDocumentV1ToV2({ ...doc, loadCases: duplicated })

  // 同名不再靠"后来者覆盖"：第一个保留原名，后面的加可区分后缀。
  assert.deepEqual(
    migrated.patterns.map((pattern) => pattern.name),
    ['恒载', '恒载 (2)', '恒载 (3)'],
  )
  // 每条工况的荷载都还在（-1 / -2 / -3 各一份），没有被合并成一条。
  assert.deepEqual(
    migrated.patterns.map((pattern) => (pattern.loads[0] as { q: number }).q),
    [-1, -2, -3],
  )
  assert.equal(migrated.loadCases.length, 3)
})

test('迁移：样式 id 从 nextId 续号，迁移后 nextId 前移，旧 id 不会被复用', () => {
  const migrated = migrateDocumentV1ToV2(v1Document())

  assert.deepEqual(
    migrated.patterns.map((pattern) => pattern.id),
    [7, 8],
  )
  // 7/8 已被样式占用；下一次分配从 9 开始，不会回头发 7/8。
  assert.equal(migrated.nextId, 9)
  assert.deepEqual(allocateEntityId(migrated), { id: 9, nextId: 10 })
})

test('迁移：v1 工况没有 gravity 时样式不带 selfWeightMultiplier（不猜一个 0 出来）', () => {
  const migrated = migrateDocumentV1ToV2(v1Document())
  const wind = migrated.patterns[1]!

  assert.equal('selfWeightMultiplier' in wind, false)
})

test('迁移：v1 的 gravity = 0 原样保留为 0（与"没给"是两件事）', () => {
  const doc = v1Document()
  const cases = doc['loadCases'] as Record<string, unknown>[]
  const migrated = migrateDocumentV1ToV2({
    ...doc,
    loadCases: [{ ...cases[0]!, gravity: 0 }],
  })

  assert.equal(firstPattern(migrated).selfWeightMultiplier, 0)
})

test('迁移：非 v1 文档显式拒绝（v2 不需要迁移，别的版本先升级程序）', () => {
  assert.throws(() => migrateDocumentV1ToV2({ ...v1Document(), formatVersion: 2 }), /只能迁移 formatVersion=1/)
  assert.throws(() => migrateDocumentV1ToV2({ ...v1Document(), formatVersion: 3 }), /只能迁移 formatVersion=1/)
  assert.throws(() => migrateDocumentV1ToV2(null), /文档根必须是对象/)
})

test('迁移：文档里已带 patterns 时拒绝，不猜该保留哪一份', () => {
  assert.throws(
    () => migrateDocumentV1ToV2({ ...v1Document(), patterns: [] }),
    /不应已有 patterns/,
  )
})

test('迁移：未知 kind / loads 非数组 / nextId 非法都显式失败，不丢荷载', () => {
  const doc = v1Document()
  const cases = doc['loadCases'] as Record<string, unknown>[]
  assert.throws(
    () =>
      migrateDocumentV1ToV2({
        ...doc,
        loadCases: [{ ...cases[0]!, kind: 'blast' }],
      }),
    /不被本程序识别/,
  )
  assert.throws(
    () =>
      migrateDocumentV1ToV2({
        ...doc,
        loadCases: [{ ...cases[0]!, loads: 'not-an-array' }],
      }),
    /loads 必须是数组/,
  )
  assert.throws(
    () => migrateDocumentV1ToV2({ ...doc, nextId: 0 }),
    /nextId=0/,
  )
})

/* ─────────────── 温度梯度用的截面高度（sectionHeight） ─────────────── */

function section(shape: SectionDef['shape'], params: Record<string, number> = {}): SectionDef {
  return { id: 1, name: 'S', shape, params }
}

test('sectionHeight：形状参数能算高度（rect / h / box / circle / ring / angle）', () => {
  assert.equal(sectionHeight(section('rect', { b: 0.3, h: 0.6 })), 0.6)
  assert.equal(sectionHeight(section('h', { h: 0.4, b: 0.2, tw: 0.01, tf: 0.02 })), 0.4)
  assert.equal(sectionHeight(section('box', { h: 0.5, b: 0.3, t: 0.01 })), 0.5)
  assert.equal(sectionHeight(section('circle', { d: 0.8 })), 0.8)
  assert.equal(sectionHeight(section('ring', { d: 0.8, t: 0.02 })), 0.8)
  assert.equal(sectionHeight(section('angle', { a: 0.1, b: 0.1, t: 0.01 })), 0.1)
})

test('sectionHeight：properties.h 优先于形状参数（显式特性是权威）', () => {
  const withExplicit = section('rect', { b: 0.3, h: 0.6 })
  assert.equal(sectionHeight({ ...withExplicit, properties: { A: 0.18, Iu: 0.005, Iv: 0.001, J: 0.0001, h: 0.45 } }), 0.45)
})

test('sectionHeight：只给显式特性时从 properties.h 取；没给则为 undefined（不按矩形等效反算）', () => {
  const base: SectionDef = { ...section('h'), params: {} }
  const properties = { A: 0.01, Iu: 1e-4, Iv: 2e-5, J: 1e-6 }
  assert.equal(sectionHeight({ ...base, properties }), undefined)
  // 矩形等效 sqrt(12·Iu/A) ≈ 0.346 与真实 H 型钢高度完全不同；函数不能返回它。
  assert.equal(sectionHeight({ ...base, properties: { ...properties, h: 0.3 } }), 0.3)
})

test('sectionHeight：polygon 用轮廓在 h 方向的包围盒高度', () => {
  const polygon: SectionDef = {
    id: 1,
    name: 'P',
    shape: 'polygon',
    params: {},
    outline: [
      [0, 0],
      [0.2, 0],
      [0.2, 0.5],
      [0, 0.5],
    ],
  }
  assert.equal(sectionHeight(polygon), 0.5)
})

test('sectionHeight：composite / 缺参数 / 畸形输入返回 undefined，不抛异常', () => {
  assert.equal(sectionHeight(section('composite')), undefined)
  assert.equal(sectionHeight(section('rect')), undefined)
  assert.equal(sectionHeight(section('rect', { b: 0.3, h: Number.NaN })), undefined)
  assert.equal(sectionHeight(section('rect', { b: 0.3, h: 0 })), undefined)
  assert.equal(sectionHeight({ ...section('polygon'), outline: 'bad' as never }), undefined)
  assert.equal(
    sectionHeight({ ...section('rect', { b: 0.3, h: 0.6 }), properties: 'bad' as never }),
    0.6,
    'properties 畸形时退回形状参数，而不是崩掉',
  )
})

