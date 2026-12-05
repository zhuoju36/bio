/**
 * P256 C4：选择双模式收尾的纯状态机测试（Node，不加载 DOM / three）。
 *
 * 钉住 C4 的六件事：
 *  - Backspace 撤回**最后一个**候选（对象 / 子对象通道各自 LIFO，零写入）；
 *  - 命令内 Select 重选：清空本组候选、保留已确认的上一组、不写文档；
 *  - 非法预选可操作处理：列出逐个非法的 id、忽略后其余候选**顺序不变**、
 *    仍不合格时 Enter 闸门继续拒绝；
 *  - 预选顺序保留：混合“预选 + 选择阶段补选”后，Loft 截面 / 布尔 a/b 的顺序
 *    仍按用户选择先后（撤回/重选/忽略都不重排）；
 *  - 历史记录与会话事件：进入/推进/回退/忽略/重选/撤回/完成/取消各一条，
 *    dock 已经写回的输出不重复记录；
 *  - C2 + C3 边界：多步计划不启用子对象通道（单步仍保留）。
 */

import assert from 'node:assert/strict'
import { normalizeLegacyObjects } from './curve-fixtures.js'
import { test } from 'node:test'

import {
  createGeoCommandSelection,
  invalidSelectionEntries,
  normalizeSelectionPlan,
  selectionPlanReason,
} from '../geo-command-session.js'

function makeDocument(objects) {
  return {
    format: 'bio-arch',
    units: 'm',
    version: 4,
    layers: [
      { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
      { id: 'ly-locked', name: '锁定层', visible: true, locked: true, order: 1 },
    ],
    currentLayerId: 'ly-1',
    objects: normalizeLegacyObjects(objects),
  }
}

const OBJECTS = [
  { kind: 'mesh', id: 'ms-1', layerId: 'ly-1' },
  { kind: 'mesh', id: 'ms-2', layerId: 'ly-1' },
  { kind: 'mesh', id: 'ms-3', layerId: 'ly-1' },
  { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
  { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
  { kind: 'point', id: 'pt-3', layerId: 'ly-locked', point: [2, 0, 0] },
  { kind: 'circle', id: 'cv-a', layerId: 'ly-1', center: [0, 0, 0], normal: [0, 0, 1], radius: 1 },
  { kind: 'circle', id: 'cv-b', layerId: 'ly-1', center: [0, 0, 2], normal: [0, 0, 1], radius: 1 },
  { kind: 'polyline', id: 'cv-c', layerId: 'ly-1', points: [[0, 0, 0], [1, 0, 0]], closed: true },
  { kind: 'line', id: 'cv-line', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] },
]

const DELETE_SPEC = Object.freeze({ label: '几何对象', min: 1, action: '删除' })

const POINT_SPEC = Object.freeze({
  label: '点',
  kinds: ['point'],
  min: 1,
  max: 1,
  action: '移动',
})

const BOOLEAN_PLAN = Object.freeze([
  Object.freeze({ label: '网格（第一组）', kinds: ['mesh'], min: 1, max: 1, action: '布尔' }),
  Object.freeze({ label: '网格（第二组）', kinds: ['mesh'], min: 1, max: 1, action: '布尔' }),
])

const LOFT_SPEC = Object.freeze({
  label: '截面曲线',
  kinds: ['nurbs-curve'],
  min: 2,
  action: '放样',
})

const SUB_DELETE_SPEC = Object.freeze({
  label: '几何对象',
  min: 1,
  action: '删除',
  subObjects: Object.freeze({
    kinds: ['mesh-vertex', 'mesh-edge', 'mesh-face'],
    min: 1,
    label: '网格子对象',
    action: '删除',
  }),
})

function harness(initialSelection = [], subSelections = []) {
  const state = {
    document: makeDocument(OBJECTS),
    loaded: true,
    busy: false,
    selectedId: initialSelection[0] ?? null,
    selectedIds: [...initialSelection],
    history: { canUndo: false, canRedo: false, depth: 0 },
  }
  const subState = {
    mode: subSelections.length > 0,
    subMode: 'face',
    selections: subSelections.map((selection) => ({ ...selection })),
  }
  const calls = {
    prompts: [],
    selection: [],
    subSelections: [],
    subObjectModes: [],
    runs: [],
    notified: [],
    history: [],
    cleared: 0,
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
    getViewport: () => ({ setHint: () => {} }),
    getSubSelection: () => ({
      ...subState,
      selections: subState.selections.map((selection) => ({ ...selection })),
    }),
    setSubSelection: (selections) => {
      subState.selections = selections.map((selection) => ({ ...selection }))
      calls.subSelections.push(selections.map((selection) => ({ ...selection })))
    },
    setSubMode: (mode) => {
      subState.mode = true
      subState.subMode = mode
      subState.selections = []
    },
    setSubObjectMode: (on) => {
      calls.subObjectModes.push(on === true)
      subState.mode = on === true
      if (on !== true) subState.selections = []
    },
    notify: (message, kind) => calls.notified.push({ message, kind }),
    refresh: () => {
      calls.refreshed += 1
    },
    record: (kind, text) => {
      calls.history.push({ kind, text })
      return true
    },
  })
  const start = (selection, run) =>
    controller.start({
      commandId: 'cad3d.test.c4',
      title: '测试命令',
      plan: selection,
      run:
        run ??
        (() => {
          calls.runs.push([...state.selectedIds])
          return { ok: true }
        }),
    })
  return { state, subState, calls, controller, start }
}

/* ───────────────── Backspace 撤回最后一个候选 ───────────────── */

test('C4 Backspace（对象通道）：撤回最后候选（LIFO）、零写入、空候选不吞键', () => {
  const box = harness([])
  box.start(DELETE_SPEC)

  box.controller.handlePick({ id: 'pt-1', kind: 'point' }, {}, ['pt-1'])
  box.controller.handlePick({ id: 'pt-2', kind: 'point' }, { append: true }, ['pt-2'])
  box.controller.handlePick({ id: 'cv-line', kind: 'line' }, { append: true }, ['cv-line'])
  assert.deepEqual(box.controller.state().ids, ['pt-1', 'pt-2', 'cv-line'])

  assert.equal(box.controller.backspace(), true)
  assert.deepEqual(box.controller.state().ids, ['pt-1', 'pt-2'], '撤回最后一个，顺序不变')
  assert.equal(box.controller.backspace(), true)
  assert.deepEqual(box.controller.state().ids, ['pt-1'])
  assert.equal(box.controller.backspace(), true)
  assert.deepEqual(box.controller.state().ids, [])

  assert.equal(box.controller.backspace(), false, '没有候选时返回 false，交回默认行为')
  assert.equal(box.controller.isActive(), true, '撤回不会结束选择阶段')
  assert.equal(box.calls.runs.length, 0, '撤回不执行原动作')
  assert.deepEqual(box.state.document.objects.map((object) => object.id), OBJECTS.map((o) => o.id))
  assert.ok(
    box.calls.history.some((entry) => /已撤回最后一个候选：cv-line/.test(entry.text)),
    '撤回写进命令历史',
  )
})

test('C4 Backspace（子对象通道）：撤回最后一个子选择并同步所属网格', () => {
  const box = harness([])
  box.start(SUB_DELETE_SPEC)
  box.controller.switchSubMode('vertex')
  box.controller.handleSubPick({ objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 0 })
  box.controller.handleSubPick(
    { objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 1 },
    { append: true },
  )
  assert.equal(box.controller.state().subCount, 2)
  assert.deepEqual(box.controller.state().ids, ['ms-1'])

  assert.equal(box.controller.backspace(), true)
  assert.equal(box.controller.state().subCount, 1)
  assert.equal(box.controller.state().subSelections[0].vertexIndex, 0, '撤回的是最后一个（1）')
  assert.deepEqual(box.controller.state().ids, ['ms-1'])

  assert.equal(box.controller.backspace(), true)
  assert.equal(box.controller.state().subCount, 0)
  assert.deepEqual(box.controller.state().ids, [], '子对象清空后所属网格同步清空')
  assert.equal(box.controller.backspace(), false)
  assert.equal(box.calls.runs.length, 0)
  assert.ok(
    box.calls.history.some((entry) => /已撤回最后一个子对象候选/.test(entry.text)),
    '子对象撤回也进历史',
  )
})

test('C4 Backspace（多组）：只撤当前组，已确认的前组保持；完成时顺序不变', () => {
  const box = harness([])
  box.start(BOOLEAN_PLAN)

  box.controller.handlePick({ id: 'ms-1', kind: 'mesh' }, {}, ['ms-1'])
  const advanced = box.controller.complete()
  assert.equal(advanced.step, 2)

  box.controller.handlePick({ id: 'ms-2', kind: 'mesh' }, {}, ['ms-2'])
  assert.equal(box.controller.backspace(), true)
  assert.deepEqual(box.controller.state().ids, [], '第 2 组候选撤回')
  assert.deepEqual(box.controller.state().groups[0], ['ms-1'], '第 1 组不受影响')
  assert.equal(box.controller.state().step, 2, '撤回不改变组号')

  // 重新补选第 2 组；完成时组顺序 = 第 1 组在前、第 2 组在后。
  box.controller.handlePick({ id: 'ms-2', kind: 'mesh' }, {}, ['ms-2'])
  const done = box.controller.complete()
  assert.equal(done.ok, true)
  assert.equal(box.calls.runs.length, 1)
  assert.deepEqual(box.calls.runs[0], ['ms-1', 'ms-2'])
})

/* ───────────────── 命令内 Select 重选 ───────────────── */

test('C4 Select 重选：清空本组候选、保留已确认的上一组、零写入', () => {
  const box = harness([])
  box.start(BOOLEAN_PLAN)
  box.controller.handlePick({ id: 'ms-1', kind: 'mesh' }, {}, ['ms-1'])
  box.controller.complete()

  box.controller.handlePick({ id: 'ms-2', kind: 'mesh' }, {}, ['ms-2'])
  const reselected = box.controller.reselect()
  assert.equal(reselected.ok, true)
  assert.equal(reselected.reselected, true)
  assert.deepEqual(box.controller.state().ids, [])
  assert.equal(box.controller.state().step, 2)
  assert.deepEqual(box.controller.state().groups[0], ['ms-1'], '上一组仍确认')
  assert.equal(box.calls.runs.length, 0, '重选不执行原动作')
  assert.match(reselected.output, /已重新选择（Select）/)

  box.controller.handlePick({ id: 'ms-3', kind: 'mesh' }, {}, ['ms-3'])
  box.controller.complete()
  assert.deepEqual(box.calls.runs[0], ['ms-1', 'ms-3'])
})

test('C4 Select 重选（子对象通道）：清空子选择但保留子对象模式', () => {
  const box = harness([])
  box.start(SUB_DELETE_SPEC)
  box.controller.switchSubMode('edge')
  box.controller.handleSubPick({
    objectId: 'ms-1',
    kind: 'mesh-edge',
    edgeIndex: 0,
    vertexA: 0,
    vertexB: 1,
  })
  assert.equal(box.controller.state().subCount, 1)

  assert.equal(box.controller.reselect().ok, true)
  assert.equal(box.controller.state().subCount, 0)
  assert.equal(box.subState.mode, true, '重选不清掉子对象模式')
  assert.equal(box.subState.subMode, 'edge')
  assert.equal(box.controller.state().channel, 'sub', '仍是子对象通道（档位还在）')
})

test('C4 dock 输入：select/sel/选择/重选 与忽略关键字同义；未知文本仍交回命令解析', () => {
  const box = harness([])
  box.start(DELETE_SPEC)
  box.controller.handlePick({ id: 'pt-1', kind: 'point' }, {}, ['pt-1'])

  const selected = box.controller.submitInput('select')
  assert.equal(selected.ok, true)
  assert.equal(selected.reselected, true)
  assert.deepEqual(box.controller.state().ids, [])
  assert.equal(box.controller.isActive(), true, 'Select 选项不结束命令')

  box.controller.handlePick({ id: 'pt-2', kind: 'point' }, {}, ['pt-2'])
  assert.equal(box.controller.submitInput('sel').reselected, true)
  box.controller.handlePick({ id: 'pt-2', kind: 'point' }, {}, ['pt-2'])
  assert.equal(box.controller.submitInput('重选').reselected, true)

  const ignored = box.controller.submitInput('ignore')
  assert.equal(ignored.ok, false, '没有非法预选时忽略是无效动作')
  assert.match(ignored.message, /没有可忽略的无效项/)
  assert.equal(box.controller.isActive(), true)

  const next = box.controller.submitInput('line')
  assert.equal(next, null, '未知文本交回命令解析')
  assert.equal(box.controller.isActive(), false)
  assert.deepEqual(box.controller.state().originalIds, [], '原选择已恢复')
})

/* ───────────────── 非法预选：列出 / 忽略 / 提示 ───────────────── */

test('C4 非法预选：invalidSelectionEntries 逐个列出（顺序 = 候选顺序）', () => {
  const state = {
    document: makeDocument(OBJECTS),
    loaded: true,
    selectedIds: ['cv-line', 'pt-1', 'pt-3'],
  }
  const single = invalidSelectionEntries(state, ['cv-line', 'pt-1', 'pt-3'], POINT_SPEC)
  assert.deepEqual(single.map((entry) => entry.id), ['cv-line', 'pt-3'], '类型错 + 锁定层')
  assert.match(single[0].reason, /是NURBS 曲线，不是点/)
  assert.match(single[1].reason, /锁定图层/)

  const grouped = invalidSelectionEntries(state, ['pt-1', 'ms-1'], BOOLEAN_PLAN)
  assert.deepEqual(grouped.map((entry) => entry.id), ['pt-1'])
  assert.equal(grouped[0].group, null, '哪一组都放不进去的 id 不静默丢弃')
  assert.match(grouped[0].reason, /不能用于本命令/)

  assert.deepEqual(invalidSelectionEntries(state, ['pt-1'], POINT_SPEC), [])
})

test('C4 非法预选：进入时给忽略/重选 chips，忽略后其余候选顺序不变', () => {
  // 预选 = 一个点 + 一个网格（用户先点了点，又点了网格）；布尔只吃网格。
  const invalidBox = harness(['pt-1', 'ms-1'])
  const result = invalidBox.start(BOOLEAN_PLAN)
  assert.equal(result.ok, true)
  assert.equal(invalidBox.controller.state().invalidCount, 1)
  assert.deepEqual(
    invalidBox.controller.state().invalid.map((entry) => entry.id),
    ['pt-1'],
  )
  const labels = invalidBox.calls.prompts.at(-1).options.map((option) => option.label)
  assert.ok(labels.includes('忽略无效项（1）'), '提示行给「忽略无效项」')
  assert.ok(labels.includes('Select 重选'), '提示行给「Select 重选」')
  assert.match(invalidBox.calls.prompts.at(-1).text, /不是网格|不能用于本命令/)

  // 预选里的合法网格已落到第 1 组（会话从不满意的第 2 组开始），所以忽略掉的
  // 只是第 2 组候选里的非法点；第 1 组的已确认候选不动。
  assert.deepEqual(invalidBox.controller.state().groups[0], ['ms-1'], '第 1 组预选保留')
  const ignored = invalidBox.controller.ignoreInvalid()
  assert.equal(ignored.ok, true)
  assert.deepEqual(ignored.ignored, ['pt-1'])
  assert.deepEqual(invalidBox.controller.state().ids, [], '第 2 组候选只含非法点，忽略后为空')
  assert.equal(invalidBox.controller.state().invalidCount, 0)

  invalidBox.controller.handlePick({ id: 'ms-2', kind: 'mesh' }, {}, ['ms-2'])
  invalidBox.controller.complete()
  assert.deepEqual(invalidBox.calls.runs[0], ['ms-1', 'ms-2'], '忽略后组顺序仍是 预选在前')
})

/* ───────────────── 预选顺序保留（Loft / 布尔） ───────────────── */

test('C4 预选顺序保留：Loft 预选 + 补选 + 撤回 + 重选后 sections 顺序不重排', () => {
  const box = harness(['cv-a'])
  box.start(LOFT_SPEC)
  assert.deepEqual(box.controller.state().ids, ['cv-a'], '预选进入第 1 组候选')

  box.controller.handlePick({ id: 'cv-b', kind: 'nurbs-curve' }, { append: true }, ['cv-b'])
  box.controller.handlePick({ id: 'cv-c', kind: 'nurbs-curve' }, { append: true }, ['cv-c'])
  assert.deepEqual(box.controller.state().ids, ['cv-a', 'cv-b', 'cv-c'])

  box.controller.backspace()
  assert.deepEqual(box.controller.state().ids, ['cv-a', 'cv-b'], '撤回最后一个，前面顺序不变')
  box.controller.handlePick({ id: 'cv-c', kind: 'nurbs-curve' }, { append: true }, ['cv-c'])
  box.controller.reselect()
  assert.deepEqual(box.controller.state().ids, [], '重选把本组清空')
  for (const [id, kind] of [
    ['cv-a', 'nurbs-curve'],
    ['cv-b', 'nurbs-curve'],
    ['cv-c', 'nurbs-curve'],
  ]) {
    box.controller.handlePick({ id, kind }, { append: true }, [id])
  }
  box.controller.complete()
  assert.deepEqual(box.calls.runs[0], ['cv-a', 'cv-b', 'cv-c'], 'sections = 用户选择顺序')
})

test('C4 预选顺序保留（布尔）：预选第 1 组 + 选择阶段补第 2 组 → a/b 顺序不变', () => {
  const box = harness(['ms-2'])
  const started = box.start(BOOLEAN_PLAN)
  assert.equal(started.step, 2, '第 1 组由预选确认，从第 2 组开始')
  assert.deepEqual(box.controller.state().groups[0], ['ms-2'])

  box.controller.handlePick({ id: 'ms-1', kind: 'mesh' }, {}, ['ms-1'])
  box.controller.complete()
  assert.deepEqual(box.calls.runs[0], ['ms-2', 'ms-1'], 'a = 预选对象（先选），b = 阶段补选')
})

/* ───────────────── 历史记录 / dock 输出不重复 ───────────────── */

test('C4 历史记录：进入/撤回/重选/忽略/完成/取消各一条，dock 回执不重复写', () => {
  const box = harness([])
  box.start(DELETE_SPEC)
  assert.equal(box.calls.history.length, 1, '进入选择阶段记一条')
  assert.match(box.calls.history[0].text, /进入选择阶段/)

  box.controller.handlePick({ id: 'pt-1', kind: 'point' }, {}, ['pt-1'])
  assert.equal(box.calls.history.length, 1, '点选本身不刷历史')

  box.controller.backspace()
  assert.ok(box.calls.history.some((entry) => /已撤回最后一个候选/.test(entry.text)))

  box.controller.handlePick({ id: 'pt-1', kind: 'point' }, {}, ['pt-1'])
  box.controller.reselect()
  assert.ok(box.calls.history.some((entry) => /已重新选择（Select）/.test(entry.text)))

  box.controller.handlePick({ id: 'pt-2', kind: 'point' }, {}, ['pt-2'])
  // dock 路径（submitInput）自己会把 output 写进历史，会话不再重复记。
  const before = box.calls.history.length
  box.controller.submitInput('')
  assert.equal(box.calls.history.length, before, 'dock 空 Enter 完成不重复记历史')

  const cancelBox = harness([])
  cancelBox.start(DELETE_SPEC)
  cancelBox.controller.cancel()
  assert.ok(
    cancelBox.calls.history.some((entry) => /已取消「测试命令」选择（未写入文档）/.test(entry.text)),
  )
})

/* ───────────────── C2 + C3 边界 ───────────────── */

test('C4 C2+C3 边界：多步计划丢弃 subObjects（单步保留），不出现档位 chips', () => {
  const singlePlan = normalizeSelectionPlan(SUB_DELETE_SPEC)
  assert.equal(singlePlan.steps.length, 1)
  assert.notEqual(singlePlan.steps[0].subObjects, null, '单步计划保留子对象通道')

  const grouped = normalizeSelectionPlan([
    { ...SUB_DELETE_SPEC, label: '第一组' },
    { label: '第二组', kinds: ['mesh'], min: 1, max: 1 },
  ])
  assert.equal(grouped.steps.length, 2)
  assert.equal(grouped.steps[0].subObjects, null, '多步计划里的子对象能力被丢弃')
  assert.equal(grouped.steps[0].label, '第一组', '丢的是子对象能力，不是整个 spec')

  const box = harness([])
  const started = box.start([
    SUB_DELETE_SPEC,
    { label: '网格', kinds: ['mesh'], min: 1, max: 1, action: '布尔' },
  ])
  assert.equal(started.stepCount, 2)
  assert.equal(box.controller.state().subLabel, null)
  assert.equal(box.controller.state().channel, 'object')
  const labels = box.calls.prompts.at(-1).options.map((option) => option.label)
  assert.ok(!labels.includes('顶点') && !labels.includes('边') && !labels.includes('面'))
  assert.deepEqual(box.calls.subObjectModes, [], '多步计划不会因为 required 子对象强制开模式')
  const subPick = box.controller.handleSubPick({ objectId: 'ms-1', kind: 'mesh-vertex', vertexIndex: 0 })
  assert.equal(subPick.ok, false)
  assert.match(subPick.message, /不支持子对象选择/)
})

test('C4 单步判定：忽略非法预选后 selectionPlanReason 不再报它', () => {
  const box = harness(['cv-line', 'pt-1'])
  box.start(POINT_SPEC)
  assert.notEqual(selectionPlanReason(box.state, box.controller.state().ids, POINT_SPEC), null)
  const ignored = box.controller.ignoreInvalid()
  assert.deepEqual(ignored.ignored, ['cv-line'])
  assert.deepEqual(box.controller.state().ids, ['pt-1'])
  assert.equal(selectionPlanReason(box.state, box.controller.state().ids, POINT_SPEC), null)
})
