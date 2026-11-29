/**
 * P254 C2：多组 / 有序选择的纯状态机测试（Node，不加载 DOM / three）。
 *
 * 钉住：
 *  - 选择计划规范化：单组旧口径、数组多组、`{steps}`，畸形输入回落；
 *  - 按计划拆组：布尔第一组/第二组按顺序、修剪按类型拆、多余 id 不静默丢；
 *  - 多组计划判定：组号前缀、组内数量/类型、跨组互斥、单组文案逐字不变；
 *  - 会话：Enter 确认本组并进入下一组、最后一组才执行一次原动作；
 *  - 预选优先：部分预选从第一个不满足的组开始，已确认组保留；
 *  - Esc/回退：第 2 组回退第 1 组且零写入，第 1 组再按才取消并恢复原选择；
 *  - 非法重选：类型错、跨组重复、组级 check 失败都留在当前组且不吞候选；
 *  - 子对象选择只读保留：会话开始/点选/取消都不清空面/边/顶点快照。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  allocateSelectionGroups,
  createGeoCommandSelection,
  normalizeSelectionPlan,
  selectionPlanReason,
  selectionPromptText,
  selectionSpecReason,
} from '../geo-command-session.js'

function makeDocument(objects) {
  return {
    format: 'bio-arch',
    units: 'm',
    version: 4,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    objects,
  }
}

const OBJECTS = [
  { kind: 'mesh', id: 'ms-1' },
  { kind: 'mesh', id: 'ms-2' },
  { kind: 'mesh', id: 'ms-3' },
  { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
  { kind: 'planar-surface', id: 'sf-1', boundaries: ['cv-closed'] },
  { kind: 'planar-surface', id: 'sf-2', boundaries: ['cv-closed'] },
  { kind: 'circle', id: 'cv-closed', center: [0, 0, 0], normal: [0, 0, 1], radius: 1 },
  { kind: 'polyline', id: 'cv-open', points: [[0, 0, 0], [1, 0, 0]], closed: false },
  { kind: 'polyline', id: 'cv-closed-poly', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], closed: true },
]

const BOOLEAN_PLAN = Object.freeze([
  Object.freeze({ label: '网格（第一组）', kinds: ['mesh'], min: 1, max: 1 }),
  Object.freeze({ label: '网格（第二组）', kinds: ['mesh'], min: 1, max: 1 }),
])

const TRIM_PLAN = Object.freeze([
  Object.freeze({ label: '曲面', kinds: ['planar-surface'], min: 1, max: 1 }),
  Object.freeze({
    label: '切割曲线',
    kinds: ['circle', 'polyline'],
    min: 1,
    check: (state, object) =>
      object.kind === 'circle' || object.kind === 'ellipse' || object.closed === true
        ? null
        : `选中的 ${object.id} 不是闭合曲线。`,
  }),
])

function harness(initialSelection = [], subSelections = []) {
  const state = {
    document: makeDocument(OBJECTS),
    loaded: true,
    busy: false,
    selectedId: initialSelection[0] ?? null,
    selectedIds: [...initialSelection],
    history: { canUndo: false, canRedo: false, depth: 0 },
  }
  const calls = {
    prompts: [],
    cleared: 0,
    hints: [],
    selection: [],
    runs: [],
    notified: [],
    refreshed: 0,
  }
  const controller = createGeoCommandSelection({
    getState: () => state,
    getSelectedIds: () => [...state.selectedIds],
    setSelection: (ids) => {
      calls.selection.push([...ids])
      state.selectedIds = [...ids]
      state.selectedId = ids[0] ?? null
    },
    setPrompt: (prompt) => calls.prompts.push(prompt),
    clearPrompt: () => {
      calls.cleared += 1
    },
    getViewport: () => ({ setHint: (text) => calls.hints.push(text) }),
    getSubSelection: () => ({ selections: subSelections, subMode: 'face' }),
    notify: (message, kind) => calls.notified.push({ message, kind }),
    refresh: () => {
      calls.refreshed += 1
    },
  })
  const start = (plan, run) =>
    controller.start({
      commandId: 'cad3d.test.command',
      title: '测试命令',
      plan,
      run:
        run ??
        (() => {
          calls.runs.push([...state.selectedIds])
          return { ok: true }
        }),
    })
  return { state, controller, calls, start, subSelections }
}

/* ───────────────── 计划规范化 / 拆组 ───────────────── */

test('选择计划：单组、数组多组、{steps} 与畸形输入都归一成 steps', () => {
  const single = normalizeSelectionPlan({ label: '点', kinds: ['point'], min: 1 })
  assert.equal(single.steps.length, 1)
  assert.equal(single.grouped, false)
  assert.equal(single.steps[0].label, '点')
  assert.equal(single.ordered, true)

  const list = normalizeSelectionPlan(BOOLEAN_PLAN)
  assert.equal(list.steps.length, 2)
  assert.equal(list.grouped, true)
  assert.deepEqual(list.steps.map((step) => step.label), ['网格（第一组）', '网格（第二组）'])

  const steps = normalizeSelectionPlan({ steps: [{ min: 2 }, { min: 1, max: 1 }] })
  assert.equal(steps.steps.length, 2)
  assert.equal(steps.steps[0].min, 2)
  const groups = normalizeSelectionPlan({ groups: [{ label: 'a' }] })
  assert.equal(groups.steps.length, 1)
  assert.equal(groups.steps[0].label, 'a')

  for (const broken of [null, undefined, 'no', 42, [], {}]) {
    const plan = normalizeSelectionPlan(broken)
    assert.equal(plan.steps.length, 1, String(broken))
    assert.equal(plan.grouped, false, String(broken))
  }
})

test('按计划拆组：布尔按选择顺序、修剪按类型拆、多余 id 进 unmatched', () => {
  const state = { document: makeDocument(OBJECTS) }
  const boolean = allocateSelectionGroups(state, ['ms-2', 'ms-3', 'ms-1'], BOOLEAN_PLAN)
  assert.deepEqual(boolean.groups, [['ms-2'], ['ms-3']])
  assert.deepEqual(boolean.unmatched, ['ms-1'], '超出两组上限的 id 不静默丢')

  const trim = allocateSelectionGroups(state, ['cv-closed-poly', 'sf-2', 'cv-open'], TRIM_PLAN)
  assert.deepEqual(trim.groups, [['sf-2'], ['cv-closed-poly', 'cv-open']])
  assert.deepEqual(trim.unmatched, [])

  const wrong = allocateSelectionGroups(state, ['pt-1'], BOOLEAN_PLAN)
  assert.deepEqual(wrong.groups, [[], []])
  assert.deepEqual(wrong.unmatched, ['pt-1'])
})

test('多组计划判定：组号前缀、数量/类型/跨组互斥、单组文案逐字不变', () => {
  const state = { document: makeDocument(OBJECTS) }
  assert.equal(selectionPlanReason(state, ['ms-1', 'ms-2'], BOOLEAN_PLAN), null)
  assert.match(selectionPlanReason(state, ['ms-1'], BOOLEAN_PLAN), /^第 2\/2 组：请选择网格/)
  assert.match(selectionPlanReason(state, ['ms-1', 'pt-1'], BOOLEAN_PLAN), /不是网格|不能用于本命令/)
  assert.match(
    selectionPlanReason(state, ['ms-1', 'ms-2', 'ms-3'], BOOLEAN_PLAN),
    /不能用于本命令|最多选择/,
  )

  // 组内保序 + 类型拆分：曲面哪一先选都能落到第一组，切割曲线落到第二组。
  assert.equal(selectionPlanReason(state, ['cv-closed', 'sf-1'], TRIM_PLAN), null)
  assert.equal(selectionPlanReason(state, ['sf-1', 'cv-closed-poly'], TRIM_PLAN), null)
  assert.match(selectionPlanReason(state, ['sf-1', 'cv-open'], TRIM_PLAN), /^第 2\/2 组：.*不是闭合曲线/)

  // 单组（旧口径）完全走 selectionSpecReason，文案不能因为 C2 变形。
  const single = { label: '点', kinds: ['point'], min: 1, max: 1 }
  assert.equal(
    selectionPlanReason(state, ['pt-1'], single),
    selectionSpecReason(state, ['pt-1'], single),
  )
  assert.equal(selectionPlanReason(state, ['pt-1'], single), null)
  assert.equal(selectionSpecReason(state, ['ms-1'], single), '选中的 ms-1 是网格，不是点；请重新选择点。')
})

/* ───────────────── 会话：多组 Enter / 预选 / 回退 ───────────────── */

test('多组会话：无预选 → 第一组 Enter 推进 → 第二组 Enter 才执行一次', () => {
  const box = harness([])
  const started = box.start(BOOLEAN_PLAN)
  assert.equal(started.ok, true)
  assert.equal(started.step, 1)
  assert.equal(started.stepCount, 2)
  assert.equal(started.grouped, true)
  assert.match(started.prompt, /第 1\/2 组/)
  assert.deepEqual(
    box.calls.prompts.at(-1).options.map((option) => option.label),
    ['完成 Enter', '取消 Esc'],
  )
  assert.equal(box.controller.state().step, 1)
  assert.equal(box.controller.state().stepCount, 2)

  box.controller.handlePick({ id: 'ms-1', kind: 'mesh' }, {}, ['ms-1'])
  const advanced = box.controller.complete()
  assert.equal(advanced.ok, true)
  assert.equal(advanced.active, true, '第一组 Enter 只推进，不执行')
  assert.equal(advanced.step, 2)
  assert.equal(box.calls.runs.length, 0, '第一组不调用原动作')
  assert.deepEqual(box.controller.state().groups[0], ['ms-1'])
  assert.deepEqual(box.controller.state().ids, [])
  assert.deepEqual(
    box.calls.prompts.at(-1).options.map((option) => option.label),
    ['完成 Enter', '回退 Esc'],
    '第二组起 Esc 是回退',
  )

  box.controller.handlePick({ id: 'ms-2', kind: 'mesh' }, {}, ['ms-2'])
  const done = box.controller.complete()
  assert.equal(done.ok, true)
  assert.equal(done.active, false)
  assert.deepEqual(done.ids, ['ms-1', 'ms-2'], '两组按组顺序写回')
  assert.equal(box.calls.runs.length, 1, '最后一组 Enter 只执行一次')
  assert.deepEqual(box.calls.runs[0], ['ms-1', 'ms-2'])
  assert.deepEqual(box.state.selectedIds, ['ms-1', 'ms-2'])
})

test('预选优先：部分预选从第一个不满足的组开始，已确认组保留', () => {
  // 只预选第一组的网格：进入时直接停在第二组，用户只需补第二组。
  const box = harness(['ms-1'])
  const started = box.start(BOOLEAN_PLAN)
  assert.equal(started.step, 2)
  assert.deepEqual(box.controller.state().groups[0], ['ms-1'])
  assert.deepEqual(box.controller.state().ids, [])

  box.controller.handlePick({ id: 'ms-2', kind: 'mesh' }, {}, ['ms-2'])
  const done = box.controller.complete()
  assert.deepEqual(done.ids, ['ms-1', 'ms-2'])
  assert.deepEqual(box.calls.runs[0], ['ms-1', 'ms-2'])

  // 预选里已经有合法的第一组与不合法的第二组：从第二组开始并先报原因。
  const invalid = harness(['ms-1', 'pt-1'])
  const second = invalid.start(BOOLEAN_PLAN)
  assert.equal(second.step, 2)
  assert.match(invalid.controller.state().error, /不能用于本命令|不是网格/)
})

test('Esc 回退：第二组回退第一组（零写入），第一组再按才取消并恢复原选择', () => {
  const box = harness([])
  box.start(BOOLEAN_PLAN)
  box.controller.handlePick({ id: 'ms-1', kind: 'mesh' }, {}, ['ms-1'])
  box.controller.complete()
  const beforeRuns = box.calls.runs.length

  const back = box.controller.previous()
  assert.equal(back.ok, true)
  assert.equal(back.back, true)
  assert.equal(back.step, 1)
  assert.deepEqual(back.ids, ['ms-1'])
  assert.equal(box.calls.runs.length, beforeRuns, '回退不执行原动作')
  assert.deepEqual(box.state.selectedIds, ['ms-1'], '回退把上一组候选写回会话选择')

  // 第 1 组再按 Esc = 取消：恢复进入前的空选择、零写入。
  const cancelled = box.controller.previous()
  assert.equal(cancelled, true)
  assert.equal(box.controller.isActive(), false)
  assert.deepEqual(box.state.selectedIds, [])
  assert.equal(box.calls.runs.length, 0)
})

test('非法重选：类型错、跨组重复、组级 check 失败都留在当前组且不吞候选', () => {
  const box = harness([])
  box.start(BOOLEAN_PLAN)
  const wrongType = box.controller.handlePick({ id: 'pt-1', kind: 'point' }, {}, ['pt-1'])
  assert.equal(wrongType.ok, false)
  assert.match(wrongType.message, /不是网格/)
  assert.equal(box.controller.isActive(), true)
  assert.deepEqual(box.controller.state().ids, [])

  box.controller.handlePick({ id: 'ms-1', kind: 'mesh' }, {}, ['ms-1'])
  box.controller.complete()
  const duplicate = box.controller.handlePick({ id: 'ms-1', kind: 'mesh' }, {}, ['ms-1'])
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.message, /第 1 组已经选中了 ms-1/)
  assert.deepEqual(box.controller.state().ids, [], '非法点击不吞掉当前候选')
  assert.equal(box.controller.isActive(), true)

  // 组级 check：第二组要求闭合曲线，选开放曲线当场拒绝。
  const trim = harness([])
  trim.start(TRIM_PLAN)
  trim.controller.handlePick({ id: 'sf-1', kind: 'planar-surface' }, {}, ['sf-1'])
  trim.controller.complete()
  const open = trim.controller.handlePick({ id: 'cv-open', kind: 'polyline' }, {}, ['cv-open'])
  assert.equal(open.ok, false)
  assert.match(open.message, /不是闭合曲线/)
  assert.equal(trim.controller.isActive(), true)
  const closed = trim.controller.handlePick({ id: 'cv-closed', kind: 'circle' }, {}, ['cv-closed'])
  assert.equal(closed.ok, true)
  assert.deepEqual(closed.ids, ['cv-closed'])
})

test('框选：组级 check 只在数量够时判，框到 1 条候选不会被“还没选够”拒绝', () => {
  const box = harness([])
  const plan = {
    label: '扫掠曲线',
    kinds: ['circle', 'polyline'],
    min: 2,
    max: 2,
    checkGroup: (state, ids) =>
      ids.length === 2 ? null : `扫掠需要 2 条曲线（当前 ${ids.length} 条）。`,
  }
  box.start(plan)
  const first = box.controller.handleBox(['cv-closed'], {}, 'window')
  assert.equal(first.ok, true)
  assert.deepEqual(first.ids, ['cv-closed'])
  const second = box.controller.handleBox(['cv-open'], { append: true }, 'window')
  assert.equal(second.ok, true)
  assert.deepEqual(second.ids, ['cv-closed', 'cv-open'])
})

test('dock 输入：空 Enter 推进、b 回退、x 取消、未知文本交回命令解析', () => {
  const box = harness([])
  box.start(BOOLEAN_PLAN)
  box.controller.handlePick({ id: 'ms-1', kind: 'mesh' }, {}, ['ms-1'])
  const advanced = box.controller.submitInput('')
  assert.equal(advanced.step, 2)

  box.controller.handlePick({ id: 'ms-2', kind: 'mesh' }, {}, ['ms-2'])
  const back = box.controller.submitInput('b')
  assert.equal(back.back, true)
  assert.equal(back.step, 1)

  // 第 1 组按 b = 取消（上一组不存在），返回可读结果而不是空对象。
  const firstGroupBack = harness([])
  firstGroupBack.start(BOOLEAN_PLAN)
  const firstBack = firstGroupBack.controller.submitInput('b')
  assert.equal(firstBack.ok, true)
  assert.match(firstBack.output, /已取消选择/)
  assert.equal(firstGroupBack.controller.isActive(), false)

  const cancelledBox = harness([])
  cancelledBox.start(BOOLEAN_PLAN)
  const cancelled = cancelledBox.controller.submitInput('x')
  assert.equal(cancelled.ok, true)
  assert.match(cancelled.output, /已取消选择/)
  assert.equal(cancelledBox.controller.isActive(), false)

  const handedBack = harness([])
  handedBack.start(BOOLEAN_PLAN)
  assert.equal(handedBack.controller.submitInput('line'), null)
  assert.equal(handedBack.controller.isActive(), false)
  assert.equal(handedBack.calls.runs.length, 0)
})

test('提示行：单组文案与 C1 一致；多组带组号与回退提示', () => {
  const single = selectionPromptText({ label: '点', min: 1 }, 1, { title: '移动' })
  assert.match(single, /^移动：请选择点/)
  assert.match(single, /Enter 完成，Esc 取消/)
  const multi = selectionPromptText(
    { label: '网格（第二组）', min: 1, max: 1 },
    0,
    { title: '网格布尔', stepIndex: 1, stepCount: 2 },
  )
  assert.match(multi, /^网格布尔：请选择网格（第二组）/)
  assert.match(multi, /第 2\/2 组/)
  assert.match(multi, /Enter 确认本组，Esc 回退/)
})

/* ───────────────── 子对象选择保留 ───────────────── */

test('子对象选择只读保留：会话开始/点选/取消都不清空面/边/顶点快照', () => {
  const subSelections = [
    { objectId: 'ms-1', kind: 'mesh-face', faceIndex: 3, triangleIndex: 3 },
    { objectId: 'ms-1', kind: 'mesh-edge', edgeIndex: 2, vertexA: 0, vertexB: 1 },
  ]
  const box = harness([], subSelections)
  const started = box.start(BOOLEAN_PLAN)
  assert.equal(started.ok, true)
  assert.equal(box.controller.state().subobjectCount, 2)
  assert.deepEqual(
    box.controller.state().subSelections.map((entry) => entry.kind),
    ['mesh-face', 'mesh-edge'],
  )
  assert.match(box.calls.prompts.at(-1).text, /保留当前 2 个子对象选择/)

  box.controller.handlePick({ id: 'ms-1', kind: 'mesh' }, {}, ['ms-1'])
  box.controller.complete()
  box.controller.handlePick({ id: 'ms-2', kind: 'mesh' }, {}, ['ms-2'])
  assert.deepEqual(
    box.controller.state().subSelections.map((entry) => entry.objectId),
    ['ms-1', 'ms-1'],
    '选对象/推进组都不改写子选择',
  )
  box.controller.cancel()
  assert.equal(box.controller.isActive(), false)
  // 注入的快照本身没有被会话改动（会话只持有副本）。
  assert.equal(subSelections.length, 2)
  assert.equal(subSelections[0].faceIndex, 3)
})

test('忙 / 未加载：多组计划同样不建立会话', () => {
  const box = harness([])
  box.state.busy = true
  assert.deepEqual(box.start(BOOLEAN_PLAN), { ok: false, message: '正在执行几何操作，请稍候。' })
  assert.equal(box.controller.isActive(), false)

  const idle = harness([])
  idle.state.loaded = false
  idle.state.lastError = '几何服务暂时不可用（HTTP 503）。'
  assert.match(idle.start(BOOLEAN_PLAN).message, /HTTP 503/)
  assert.equal(idle.controller.isActive(), false)
})
