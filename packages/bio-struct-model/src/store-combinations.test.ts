import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@zhuoju36/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@zhuoju36/bio-struct-analysis'
import type {
  DocumentLoadCase,
  DocumentLoadCombination,
  LoadPattern,
  MaterialDef,
  ProjectDocument,
  SectionDef,
  Support,
} from '@zhuoju36/bio-struct-analysis'

import { StructModelStore } from './store.ts'

/**
 * **批量新建荷载组合**（`addCombinations`）的原子性契约。
 *
 * 这个入口是为自动组合生成（以及后续导荷）补的原语，它的全部价值就在
 * "要么整批成功、要么什么都没发生"——所以这里断言的重点不是"能建几条"，
 * 而是失败时**文档、撤销栈、id 计数器三者都不动**。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

const COLUMN_SECTION: SectionDef = {
  id: 4,
  name: '柱 400×400',
  shape: 'rect',
  params: { b: 0.4, h: 0.4 },
}

const C30: MaterialDef = { id: 6, name: 'C30', kind: 'concrete', E: 3.0e10 }

const SUPPORT: Support = {
  id: 7,
  target: { kind: 'member-end', member: 1, end: 'i' },
  preset: 'fixed',
}

/**
 * 一份最小可派生文档：一根柱、一个恒载样式与一个活载样式、各自的单样式工况。
 *
 * 组合不分项校验会检查 `caseId` 是否存在，所以工况必须真的建出来。
 */
function baseDocument(): ProjectDocument {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -30_000 }],
    },
    {
      id: 11,
      name: '活载',
      kind: 'live',
      loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -10_000 }],
    },
  ]
  const loadCases: readonly DocumentLoadCase[] = [
    { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1  }], spec: { type: 'linear-static' } },
    { name: '活载', type: 'linear-static', loads: [{ pattern: '活载', factor: 1  }], spec: { type: 'linear-static' } },
  ]

  return {
    formatVersion: FORMAT_VERSION,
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
        kind: 'column',
        name: 'C1',
        sectionId: 4,
        materialId: 6,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
    ],
    sections: [COLUMN_SECTION],
    materials: [C30],
    groups: [],
    supports: [SUPPORT],
    patterns,
    loadCases,
    loadCombinations: [],
    analysisConfig: {
      
      discretization: { segmentsPerMember: 1 },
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
  kind: DocumentLoadCombination['kind'] = 'fundamental',
): Omit<DocumentLoadCombination, 'id'> {
  return {
    name,
    kind,
    factors: [
      { caseId: 10, factor: 1.3 },
      { caseId: 11, factor: 1.5 },
    ],
  }
}

/* ─────────────────────────── 成功路径 ─────────────────────────── */

test('成功：3 条一次写入，命令栈只 +1，id 顺序与入参一致', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.snapshot()
  const commandsBefore = store.commands.size

  const ids = store.addCombinations([
    combination('基本组合 1'),
    combination('基本组合 2'),
    combination('标准组合', 'characteristic'),
  ])

  const after = store.snapshot()
  assert.equal(ids.length, 3)
  assert.equal(after.loadCombinations.length, before.loadCombinations.length + 3)
  assert.deepEqual(
    ids,
    [before.nextId, before.nextId + 1, before.nextId + 2],
    'id 连续分配，顺序与入参一致',
  )
  assert.deepEqual(
    after.loadCombinations.map((item) => item.id),
    [...ids],
    '写入顺序 = 返回顺序',
  )
  assert.equal(after.nextId, before.nextId + 3, 'nextId 一次前移 N')
  assert.equal(store.commands.size, commandsBefore + 1, 'N 条组合共用一个撤销步')
})

test('成功：一次 undo 把组合与 nextId 一起还原（逐字段一致）', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.snapshot()

  store.addCombinations([
    combination('基本组合 1'),
    combination('基本组合 2'),
    combination('标准组合', 'characteristic'),
  ])
  assert.equal(store.snapshot().loadCombinations.length, 3, '先确认真的写进去了')

  assert.equal(store.undo(), true)
  const restored = store.snapshot()
  assert.deepEqual(restored.loadCombinations, before.loadCombinations, '一次撤销全撤')
  assert.equal(restored.nextId, before.nextId, 'id 计数器也回到调用前，不留空洞')

  assert.equal(store.redo(), true, '批量写入同样支持重做')
  assert.equal(store.snapshot().loadCombinations.length, 3)
  assert.equal(store.snapshot().nextId, before.nextId + 3)
})

test('成功：批量写入让结果失效（与单条新建同一依赖语义）', () => {
  const store = StructModelStore.from(baseDocument())
  store.clearInvalidation()

  store.addCombinations([combination('基本组合 1')])
  assert.deepEqual(store.affected(), ['result'], '组合变化必须让结果失效')
})

/* ─────────────────────────── 失败路径：整体拒绝 ─────────────────────────── */

test('失败：第 2 条非法 → 一条都不写、命令栈与 nextId 都不变', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.snapshot()
  const commandsBefore = store.commands.size

  assert.throws(
    () =>
      store.addCombinations([
        combination('合法组合'),
        {
          name: '坏组合',
          kind: 'fundamental',
          // 悬空工况：这条必须让整批失败。
          factors: [{ caseId: 999, factor: 1 }],
        },
      ]),
    /一条都没有写入/,
  )

  const after = store.snapshot()
  assert.deepEqual(after.loadCombinations, before.loadCombinations, '合法的那条也不能留下')
  assert.equal(after.nextId, before.nextId, '不许"分配了 id 但没写"')
  assert.equal(store.commands.size, commandsBefore, '失败的批量不占撤销步')
})

test('失败：重名与合法混在一起 → 整体失败，不是"跳过非法的写合法的"', () => {
  const store = StructModelStore.from(baseDocument())
  store.addCombinations([combination('已有组合')])
  const before = store.snapshot()
  const commandsBefore = store.commands.size

  assert.throws(
    () => store.addCombinations([combination('新组合'), combination('已有组合')]),
    /与文档已有组合.*重名/s,
  )

  const after = store.snapshot()
  assert.deepEqual(after.loadCombinations, before.loadCombinations, '一条都不许写')
  assert.equal(after.nextId, before.nextId)
  assert.equal(store.commands.size, commandsBefore)
})

test('失败：批内两条重名 → 整体失败并点名是第几条', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.snapshot()

  assert.throws(
    () => store.addCombinations([combination('同名'), combination('同名')]),
    /definitions\[1\].*与本次的 0 条重名/s,
  )
  assert.deepEqual(store.snapshot().loadCombinations, before.loadCombinations)
})

test('失败：问题一次列全（不是遇到第一条就停）', () => {
  const store = StructModelStore.from(baseDocument())

  assert.throws(
    () =>
      store.addCombinations([
        { name: '', kind: 'fundamental', factors: [] },
        {
          name: '组合 2',
          kind: 'fundamental',
          factors: [
            { caseId: 999, factor: 1 },
            { caseId: 11, factor: Number.NaN },
            { caseId: 11, factor: 1.5 },
          ],
        },
      ]),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      // 名字空、分项空、工况悬空、系数非有限、批内同工况重复 —— 至少五条都要出现。
      assert.match(message, /definitions\[0\]\.name/)
      assert.match(message, /definitions\[0\]\.factors 必须/)
      assert.match(message, /caseId=999/)
      assert.match(message, /factor 必须是有限数值/)
      assert.match(message, /caseId=11 在同一组合里重复出现/)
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

test('失败：nextId 高水位坏了 → 拒绝写入并指出该提到多少', () => {
  // 走构造函数（`from` 会用校验器挡掉坏水位，这里要测存储层自己的守卫）。
  const document = baseDocument()
  const store = new StructModelStore({ ...document, nextId: 11 })
  const before = store.snapshot()

  assert.throws(
    () => store.addCombinations([combination('组合')]),
    /nextId=11 不大于现有最大实体 id 11/,
  )
  assert.deepEqual(store.snapshot().loadCombinations, before.loadCombinations)
})
