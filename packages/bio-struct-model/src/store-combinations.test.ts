import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  documentV8FromCoordinates, CONVENTIONS, FORMAT_VERSION_COORDINATE } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLoadCase,
  DocumentLoadCombination,
  LoadPattern,
  StructMaterial,
  FrameSection,
  Support,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'
import { materialOf, rectFrameSection } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

/**
 * **批量新建荷载组合**（`addCombinations`）的原子性契约。
 *
 * 这个入口是为自动组合生成（以及后续导荷）补的原语，它的全部价值就在
 * "要么整批成功、要么什么都没发生"——所以这里断言的重点不是"能建几条"，
 * 而是失败时**文档与撤销栈都不动**。
 *
 * v4（ADR-0024 §4）：组合按**名字**识别（没有实体 id），`factors` 是
 * "工况名 → 系数"的对象，所以批量入口一次写完 N 条组合**不消耗 id 计数器**，
 * "同名工况给两次系数"这一旧问题在 JSON 对象里也不存在了。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

const COLUMN_SECTION: FrameSection = rectFrameSection('sec-4', '柱 400×400', 'mat-6', 0.4, 0.4)

const C30: StructMaterial = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10 })

const SUPPORT: Support = {
  id: 7,
  target: { kind: 'member-end', member: 1, end: 'i' },
  preset: 'fixed',
}

/**
 * 一份最小可派生文档：一根柱、一个恒载样式与一个活载样式、各自的单样式工况。
 */
function baseDocumentV6(): TestDocument {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -30_000 }],
    },
    {
      id: 11,
      name: '活载',
      kind: 'live',
      loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -10_000 }],
    },
  ]
  const loadCases: readonly DocumentLoadCase[] = [
    {
      name: '恒载',
      type: 'linear-static',
      loads: [{ pattern: '恒载', factor: 1 }],
      spec: { type: 'linear-static' },
    },
    {
      name: '活载',
      type: 'linear-static',
      loads: [{ pattern: '活载', factor: 1 }],
      spec: { type: 'linear-static' },
    },
  ]

  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '批量组合测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 12,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: 'sec-4',
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
    ],
    frameSections: [COLUMN_SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [SUPPORT],
    patterns,
    loadCases,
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
}

function combination(
  name: string,
  kind: DocumentLoadCombination['kind'] = 'linear-add',
): DocumentLoadCombination {
  return { name, kind, factors: { 恒载: 1.3, 活载: 1.5 } }
}

/** v7 文档的独立副本：`documentV8()` 交出内部对象，比较前先克隆。 */
function documentOf(store: StructModelStore): ReturnType<StructModelStore['documentV8']> {
  return structuredClone(store.documentV8())
}

/* ─────────────────────────── 成功路径 ─────────────────────────── */

/** v7 夹具：构造器直接产 joints，不再走打开迁移。 */
function baseDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6()).document
}

test('成功：3 条一次写入，命令栈只 +1，返回名字与入参顺序一致', () => {
  const store = StructModelStore.from(baseDocument())
  const before = documentOf(store)
  const commandsBefore = store.commands.size

  const names = store.addCombinations([
    combination('基本组合 1'),
    combination('基本组合 2'),
    combination('标准组合'),
  ])

  const after = store.documentV8()
  assert.equal(names.length, 3)
  assert.deepEqual(names, ['基本组合 1', '基本组合 2', '标准组合'])
  assert.equal(after.loadCombinations.length, before.loadCombinations.length + 3)
  assert.deepEqual(
    after.loadCombinations.map((item) => item.name),
    [...names],
    '写入顺序 = 返回顺序',
  )
  assert.equal(after.nextId, before.nextId, 'v4 的组合没有实体 id，不消耗 nextId')
  assert.equal(store.commands.size, commandsBefore + 1, 'N 条组合共用一个撤销步')
})

test('成功：一次 undo 把组合逐字段还原，redo 再写回', () => {
  const store = StructModelStore.from(baseDocument())
  const before = documentOf(store)

  store.addCombinations([
    combination('基本组合 1'),
    combination('基本组合 2'),
    combination('标准组合'),
  ])
  assert.equal(store.documentV8().loadCombinations.length, 3, '先确认真的写进去了')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8().loadCombinations, before.loadCombinations, '一次撤销全撤')
  assert.equal(store.documentV8().nextId, before.nextId)

  assert.equal(store.redo(), true, '批量写入同样支持重做')
  assert.equal(store.documentV8().loadCombinations.length, 3)
})

test('成功：批量写入让结果失效（与单条新建同一依赖语义）', () => {
  const store = StructModelStore.from(baseDocument())
  store.clearInvalidation()

  store.addCombinations([combination('基本组合 1')])
  assert.deepEqual(store.affected(), ['result'], '组合变化必须让结果失效')
})

/* ─────────────────────────── 失败路径：整体拒绝 ─────────────────────────── */

test('失败：第 2 条非法 → 一条都不写、命令栈不变', () => {
  const store = StructModelStore.from(baseDocument())
  const before = documentOf(store)
  const commandsBefore = store.commands.size

  assert.throws(
    () =>
      store.addCombinations([
        combination('合法组合'),
        { name: '坏组合', kind: 'linear-add', factors: { 不存在: 1 } },
      ]),
    /一条都没有写入/,
  )

  assert.deepEqual(store.documentV8().loadCombinations, before.loadCombinations, '合法的那条也不能留下')
  assert.equal(store.commands.size, commandsBefore, '失败的批量不占撤销步')
})

test('失败：与已有组合重名 → 整体失败，不是"跳过非法的写合法的"', () => {
  const store = StructModelStore.from(baseDocument())
  store.addCombinations([combination('已有组合')])
  const before = documentOf(store)
  const commandsBefore = store.commands.size

  assert.throws(
    () => store.addCombinations([combination('新组合'), combination('已有组合')]),
    /与文档已有组合.*重名/s,
  )

  assert.deepEqual(store.documentV8().loadCombinations, before.loadCombinations, '一条都不许写')
  assert.equal(store.commands.size, commandsBefore)
})

test('失败：批内两条重名 → 整体失败并点名是第几条', () => {
  const store = StructModelStore.from(baseDocument())
  const before = documentOf(store)

  assert.throws(
    () => store.addCombinations([combination('同名'), combination('同名')]),
    /definitions\[1\].*与本次的其它条目重名/s,
  )
  assert.deepEqual(store.documentV8().loadCombinations, before.loadCombinations)
})

test('失败：问题一次列全（不是遇到第一条就停）', () => {
  const store = StructModelStore.from(baseDocument())

  assert.throws(
    () =>
      store.addCombinations([
        { name: '', kind: 'linear-add', factors: {} },
        {
          name: '组合 2',
          kind: 'linear-add',
          factors: { 不存在: 1, 恒载: Number.NaN, 活载: 0 },
        },
        { name: '组合 3', kind: 'magic' as DocumentLoadCombination['kind'], factors: { 恒载: 1 } },
      ]),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      // 名字空、分项空、工况悬空、系数非有限、系数为 0、kind 未知 —— 一次列全。
      assert.match(message, /definitions\[0\]\.name/)
      assert.match(message, /definitions\[0\]\.factors 必须/)
      assert.match(message, /factors\["不存在"\] 引用了不存在的荷载工况/)
      assert.match(message, /factors\["恒载"\] 必须是有限数值/)
      assert.match(message, /factors\["活载"\]=0 等于不参与组合/)
      assert.match(message, /definitions\[2\]\.kind/)
      return true
    },
  )
})

test('失败：空数组不是合法调用（不占用撤销步）', () => {
  const store = StructModelStore.from(baseDocument())
  const commandsBefore = store.commands.size

  assert.throws(() => store.addCombinations([]), /不能是空数组/)
  assert.equal(store.commands.size, commandsBefore)
})

test('失败：畸形输入（非对象 / 缺 factors）逐条报问题，不抛 TypeError 之外的意外', () => {
  const store = StructModelStore.from(baseDocument())
  assert.throws(
    () =>
      store.addCombinations([
        null as unknown as DocumentLoadCombination,
        { name: '缺分项', kind: 'linear-add' } as unknown as DocumentLoadCombination,
      ]),
    /definitions\[0\] 必须是荷载组合对象[\s\S]*definitions\[1\]\.factors 必须是/,
  )
})

/* ───────────── B-09：频遇类别与组合级 RSA 合成规则 ───────────── */

test('B-09：frequent 类别可写入；无 RSA 来源却写 responseSpectrumRule 被拒绝', () => {
  const store = StructModelStore.from(baseDocument())
  store.addCombination({
    name: '频遇组合',
    kind: 'linear-add',
    category: 'frequent',
    factors: { 恒载: 1.3, 活载: 1.5 },
  })
  assert.equal(store.getCombination('频遇组合')?.category, 'frequent')

  assert.throws(
    () =>
      store.addCombination({
        name: '纯静力带规则',
        kind: 'linear-add',
        responseSpectrumRule: 'srss',
        factors: { 恒载: 1 },
      }),
    /没有反应谱来源|RSA/,
  )
  assert.throws(
    () =>
      store.addCombination({
        name: '坏规则',
        kind: 'linear-add',
        responseSpectrumRule: 'magic' as never,
        factors: { 恒载: 1 },
      }),
    /不被本程序识别|可用值/,
  )
  assert.throws(
    () =>
      store.addCombinations([
        {
          name: '批量坏规则',
          kind: 'linear-add',
          responseSpectrumRule: 'magic' as never,
          factors: { 恒载: 1 },
        },
      ]),
    /批量新建荷载组合被拒绝/,
  )
  assert.equal(store.getCombination('批量坏规则'), undefined, '批量入口同样整批拒绝')
})
