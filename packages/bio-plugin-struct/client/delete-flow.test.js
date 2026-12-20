/**
 * 删除构件 / 板墙的**流程**测试（node --test，替身 readReferences / confirm / remove）。
 *
 * 钉住的决策点：
 *
 *  1. 无引用 → **不弹确认**，直接删（且不带 `cascade`）；
 *  2. 有引用 → 弹一次确认，确认后**一次批量删除**带 `cascade: true`；
 *  3. **两个界面入口（`skipConfirm`）** → 不弹确认、强制 `cascade: true`，
 *     仍是"一次请求 / 一步撤销"；显式传 `false` 才走确认分支；
 *  4. 取消 → **一个写请求都不发**（包括同一批里无引用的构件）；
 *  5. 批量 → 只弹**一个**汇总框、只发**一次**读引用 + **一次**删除请求
 *     （服务端一条事务 = 一步撤销 = 一次视口重建）；
 *  6. 读引用失败 / 清单不完整 → 整体不写（不能猜着删）；
 *  7. 批量删除失败 → 服务端整批回滚，这里记为"整批失败、零删除"；
 *  8. 引用明细的文案与顺序（荷载 → 时程荷载）；支座不再是构件引用。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DELETE_FLOW_STATUS,
  buildDeletePlan,
  deleteKindLabel,
  deleteMembersFlow,
  deletePlanLines,
  deletePlanNote,
  deletePlanTitle,
  memberDisplayLabel,
  normalizeDeleteIds,
  referenceLines,
  referenceTotal,
  removedCascadedTotal,
} from './delete-flow.js'

/* ───────────────────────────── 夹具 ───────────────────────────── */

function referencesOf(overrides = {}) {
  return { patternLoads: [], timeSeriesLoads: [], total: 0, ...overrides }
}

/** 一根被恒载结点荷载 + 时程荷载引用的构件（支座不是构件引用，ADR-0057）。 */
const REFERENCED = referencesOf({
  patternLoads: [
    {
      patternId: 10,
      patternName: '恒载样式',
      loadIndex: 0,
      kind: 'nodal',
      label: '荷载样式 恒载样式（id 10）的结点荷载',
    },
  ],
  timeSeriesLoads: [
    { caseName: '地震', loadIndex: 0, dof: 0, label: '荷载工况「地震」的时程荷载（第 1 条，自由度 0）' },
  ],
  total: 2,
})

/** 记录调用的替身集合：批量形态（一次读、一次删）。 */
function fakeDeps({ references = {}, confirmAnswer = true, removeResult = () => ({ ok: true }) } = {}) {
  const calls = { references: [], confirm: [], remove: [] }
  return {
    calls,
    deps: {
      readReferences: async (ids) => {
        calls.references.push([...ids])
        const entries = []
        for (const id of ids) {
          const report = references[id]
          if (report instanceof Error) throw report
          entries.push({ member: { id, kind: 'frame' }, references: report ?? referencesOf() })
        }
        return { ok: true, entries }
      },
      confirm: async (plan) => {
        calls.confirm.push(plan)
        return confirmAnswer
      },
      remove: async (ids, options) => {
        calls.remove.push({ ids: [...ids], ...options })
        return removeResult(ids, options)
      },
    },
  }
}

test('normalizeDeleteIds：只留正整数、去重、保持顺序', () => {
  assert.deepEqual(normalizeDeleteIds([3, 3, 0, -1, 2.5, '4', 2]), [3, 4, 2])
  assert.deepEqual(normalizeDeleteIds(['3', 3]), [3])
  assert.deepEqual(normalizeDeleteIds(null), [])
})

test('memberDisplayLabel：有名字给 #id（name），没名字只给 #id', () => {
  assert.equal(memberDisplayLabel({ id: 2, name: 'B1' }), '#2（B1）')
  assert.equal(memberDisplayLabel({ id: 2 }), '#2')
  assert.equal(memberDisplayLabel({ id: 2, name: '  ' }), '#2')
  assert.equal(memberDisplayLabel({}), '?')
})

test('referenceLines：荷载 → 时程荷载，行内不再出现"构件端部"', () => {
  const lines = referenceLines(REFERENCED)
  assert.deepEqual(lines, [
    '荷载：恒载样式 · 结点荷载',
    '荷载：时程荷载（工况 地震，第 1 条，自由度 0）',
  ])
})

test('referenceLines：未知荷载种类保留原始值，不抛异常', () => {
  const lines = referenceLines(
    referencesOf({
      patternLoads: [{ patternId: 3, patternName: '怪样式', loadIndex: 0, kind: 'seismic' }],
    }),
  )
  assert.deepEqual(lines, ['荷载：怪样式 · 种类为 seismic 的荷载'])
})

test('referenceTotal：按数组重新求和（不信单独的 total 字段；没有 supports）', () => {
  assert.equal(referenceTotal(REFERENCED), 2)
  assert.equal(referenceTotal({ ...REFERENCED, total: 99 }), 2)
  assert.equal(referenceTotal(null), 0)
  assert.equal(referenceTotal({ patternLoads: 'bad' }), 0)
})

test('buildDeletePlan：只把有引用的构件放进确认清单，无引用的单独归类', () => {
  const plan = buildDeletePlan([
    { member: { id: 2, name: 'B1' }, references: REFERENCED },
    { member: { id: 5, kind: 'surface' }, references: referencesOf() },
  ])
  assert.equal(plan.needed, true)
  assert.equal(plan.totalReferences, 2)
  assert.deepEqual(plan.affected.map((entry) => entry.id), [2])
  assert.deepEqual(plan.unreferenced.map((entry) => entry.id), [5])
  assert.equal(deletePlanTitle(plan), '删除框架 #2（B1），会一并删除 2 处引用（单步撤销可全部恢复）：')
  assert.deepEqual(deletePlanLines(plan), [
    '荷载：恒载样式 · 结点荷载',
    '荷载：时程荷载（工况 地震，第 1 条，自由度 0）',
  ])
  assert.equal(
    deletePlanNote(plan),
    '另有 1 个无引用的框架会直接删除。',
  )
})

test('buildDeletePlan：批量标题是汇总（N 个构件 / 总引用数），明细带构件前缀', () => {
  const plan = buildDeletePlan([
    { member: { id: 2, name: 'B1' }, references: REFERENCED },
    {
      member: { id: 6, name: 'C2' },
      references: referencesOf({
        patternLoads: [{ patternId: 10, patternName: '恒载样式', loadIndex: 0, kind: 'nodal' }],
      }),
    },
  ])
  assert.equal(deletePlanTitle(plan), '删除 2 个框架，会一并删除 3 处引用（Ctrl+Z 一次撤销全部）：')
  const lines = deletePlanLines(plan)
  assert.match(lines[0] ?? '', /^#2（B1）：荷载：恒载样式/)
  assert.ok(lines.includes('#6（C2）：荷载：恒载样式 · 结点荷载'))
  assert.equal(deletePlanNote(plan), '')
})

test('buildDeletePlan：板/墙用另一套量词与标题', () => {
  const plan = buildDeletePlan([
    { member: { id: 5, kind: 'surface' }, references: REFERENCED },
  ])
  assert.equal(deleteKindLabel(true), '面')
  assert.equal(
    deletePlanTitle(plan, { shell: true }),
    '删除面 #5，会一并删除 2 处引用（单步撤销可全部恢复）：',
  )
})

test('流程：无引用 → 不弹确认，一次批量删（不带 cascade）', async () => {
  const { calls, deps } = fakeDeps({
    references: { 5: referencesOf() },
  })
  const outcome = await deleteMembersFlow({ ids: [5], ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.done)
  assert.equal(calls.confirm.length, 0, '无引用不该打扰用户')
  assert.deepEqual(calls.references, [[5]], '读引用只发一次批量请求')
  assert.deepEqual(calls.remove, [{ ids: [5], cascade: false }])
  assert.deepEqual(outcome.removed, [{ id: 5, cascaded: null }])
})

test('流程：有引用 → 弹一次确认，确认后一次批量带 cascade:true 删除', async () => {
  const { calls, deps } = fakeDeps({
    references: { 2: REFERENCED },
    removeResult: () => ({
      ok: true,
      cascaded: {
        patternLoads: [{ patternId: 10, loadIndex: 0 }],
        timeSeriesLoads: [{ caseName: '地震', loadIndex: 0, dof: 0 }],
      },
    }),
  })
  const outcome = await deleteMembersFlow({ ids: [2], ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.done)
  assert.equal(calls.confirm.length, 1)
  assert.equal(calls.confirm[0].totalReferences, 2)
  assert.deepEqual(calls.remove, [{ ids: [2], cascade: true }])
  assert.equal(outcome.removed[0].cascaded.patternLoads[0].patternId, 10)
})

test('流程（Delete 键）：skipConfirm 有引用也不弹确认，一次批量带 cascade:true', async () => {
  const { calls, deps } = fakeDeps({
    references: {
      2: REFERENCED,
      6: referencesOf({ patternLoads: [{ patternId: 11, patternName: '活载', loadIndex: 0, kind: 'nodal' }] }),
    },
    removeResult: () => ({
      ok: true,
      cascaded: { patternLoads: [{ patternId: 10, loadIndex: 0 }], timeSeriesLoads: [] },
    }),
  })
  const outcome = await deleteMembersFlow({ ids: [2, 6], skipConfirm: true, ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.done)
  assert.equal(calls.confirm.length, 0, 'Delete 键路径不得弹确认框')
  assert.deepEqual(calls.references, [], 'Delete 键路径直接删除，不读引用清单')
  assert.deepEqual(calls.remove, [{ ids: [2, 6], cascade: true }], '一次请求 + 强制级联')
  assert.equal(calls.remove.length, 1, '一步撤销：批量仍只发一个删除请求')
  // 整批级联汇总仍原样带回（界面只显示一个总数）。
  assert.equal(outcome.removed.length, 2)
  assert.equal(outcome.removed[0].cascaded.patternLoads[0].patternId, 10)
  assert.equal(outcome.removed[1].cascaded.patternLoads[0].patternId, 10)
})

test('流程（Delete 键）：skipConfirm 且没有引用也强制 cascade:true', async () => {
  const { calls, deps } = fakeDeps({ references: { 5: referencesOf() } })
  const outcome = await deleteMembersFlow({ ids: [5], skipConfirm: true, ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.done)
  assert.equal(calls.confirm.length, 0)
  assert.deepEqual(calls.references, [], '无引用也不该先读一遍引用清单')
  assert.deepEqual(calls.remove, [{ ids: [5], cascade: true }])
})

test('流程（Delete 键）：skipConfirm 完全不读引用（读引用失败也不影响直接删除）', async () => {
  const { calls, deps } = fakeDeps()
  deps.readReferences = async () => {
    throw new Error('skipConfirm 路径不应调用 readReferences')
  }
  const outcome = await deleteMembersFlow({ ids: [2, 6], skipConfirm: true, ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.done)
  assert.equal(calls.references.length, 0, '不得发起 member-references 请求')
  assert.equal(calls.confirm.length, 0)
  assert.deepEqual(calls.remove, [{ ids: [2, 6], cascade: true }])
  assert.deepEqual(outcome.removed.map((entry) => entry.id), [2, 6])
})

test('流程（Delete 键）：删除失败仍整批零写入（不是"删了前几根"）', async () => {
  const { calls, deps } = fakeDeps({
    references: { 2: REFERENCED, 6: referencesOf() },
    removeResult: () => ({ ok: false, message: '构件 2 已被别的会话删除' }),
  })
  const outcome = await deleteMembersFlow({ ids: [2, 6], skipConfirm: true, ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.failed)
  assert.deepEqual(calls.references, [], '删除失败路径也不读引用清单')
  assert.equal(calls.remove.length, 1)
  assert.deepEqual(outcome.removed, [])
  assert.deepEqual(
    outcome.failed.map((entry) => entry.stage),
    ['remove', 'remove'],
  )
})

test('removedCascadedTotal：级联汇总是整批的，逐根相加会把 M 乘成 N×M', () => {
  const batch = {
    patternLoads: [{ patternId: 10 }],
    timeSeriesLoads: [],
  }
  // 服务端在每根 removed 上都挂同一份整批汇总。
  assert.equal(
    removedCascadedTotal([
      { id: 2, cascaded: batch },
      { id: 6, cascaded: batch },
    ]),
    1,
    '两根构件、1 处引用，不是 2',
  )
  assert.equal(removedCascadedTotal([]), 0)
  assert.equal(removedCascadedTotal([{ id: 2, cascaded: null }]), 0)
  assert.equal(removedCascadedTotal([{ id: 2, cascaded: { patternLoads: 'bad' } }]), 0)
})

test('流程：取消 → status=cancelled，一个写请求都不发（含同批无引用构件）', async () => {
  const { calls, deps } = fakeDeps({
    references: { 2: REFERENCED, 5: referencesOf() },
    confirmAnswer: false,
  })
  const outcome = await deleteMembersFlow({ ids: [2, 5], ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.cancelled)
  assert.equal(calls.confirm.length, 1, '整批只弹一次')
  assert.deepEqual(calls.remove, [], '取消后不得写入任何构件')
  assert.deepEqual(outcome.removed, [])
})

test('流程：批量两根都被引用 → 一个汇总确认框、一次批量删除（不逐根）', async () => {
  const second = referencesOf({
    patternLoads: [{ patternId: 11, patternName: '活载', loadIndex: 0, kind: 'nodal' }],
  })
  const { calls, deps } = fakeDeps({ references: { 2: REFERENCED, 6: second } })
  const outcome = await deleteMembersFlow({ ids: [2, 6], ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.done)
  assert.equal(calls.confirm.length, 1)
  assert.equal(calls.confirm[0].affected.length, 2)
  assert.equal(calls.confirm[0].totalReferences, 3)
  assert.deepEqual(calls.references, [[2, 6]], '引用清单一次拿全')
  assert.deepEqual(calls.remove, [{ ids: [2, 6], cascade: true }], '删除只发一个请求')
  assert.equal(calls.remove.length, 1, '1000 根构件也只能发 1 个删除请求')
})

test('流程：读引用失败 → 整体不写（不知道会级联删什么就不猜）', async () => {
  const { calls, deps } = fakeDeps({
    references: { 2: REFERENCED, 5: new Error('网络错误') },
  })
  const outcome = await deleteMembersFlow({ ids: [2, 5], ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.blocked)
  assert.equal(calls.confirm.length, 0)
  assert.deepEqual(calls.remove, [])
  assert.deepEqual(
    outcome.failed.map((entry) => [entry.id, entry.stage]),
    [
      [2, 'references'],
      [5, 'references'],
    ],
  )
})

test('流程：服务端清单缺一条 → 整体不写（拿不完整清单不弹确认）', async () => {
  const { calls, deps } = fakeDeps({ references: { 2: REFERENCED, 6: referencesOf() } })
  // 模拟服务端只回了第一根：直接包一层只保留一条 entry。
  const original = deps.readReferences
  deps.readReferences = async (ids) => {
    const payload = await original(ids)
    return { ok: true, entries: payload.entries.slice(0, 1) }
  }
  const outcome = await deleteMembersFlow({ ids: [2, 6], ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.blocked)
  assert.equal(calls.confirm.length, 0)
  assert.deepEqual(calls.remove, [])
  assert.deepEqual(outcome.failed.map((entry) => entry.id), [6])
})

test('流程：后端拒绝 → 整批失败、零删除（事务已回滚，不报"删了前几根"）', async () => {
  const { calls, deps } = fakeDeps({
    references: { 2: REFERENCED, 6: referencesOf() },
    removeResult: () => ({ ok: false, message: '构件 2 已被别的会话删除' }),
  })
  const outcome = await deleteMembersFlow({ ids: [2, 6], ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.failed)
  assert.equal(calls.remove.length, 1, '批量删除只发一次请求，不存在"继续删后面的"')
  assert.deepEqual(outcome.removed, [])
  assert.deepEqual(outcome.failed, [
    { id: 2, stage: 'remove', message: '构件 2 已被别的会话删除' },
    { id: 6, stage: 'remove', message: '构件 2 已被别的会话删除' },
  ])
})

test('流程：空 id 列表 → status=empty，什么都不调', async () => {
  const { calls, deps } = fakeDeps()
  const outcome = await deleteMembersFlow({ ids: [0, -1, 'x'], ...deps })
  assert.equal(outcome.status, DELETE_FLOW_STATUS.empty)
  assert.deepEqual(calls, { references: [], confirm: [], remove: [] })
})
