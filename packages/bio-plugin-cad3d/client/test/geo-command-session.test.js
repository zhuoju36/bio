/**
 * P242 命令选择双模式单元测试（Node，不加载 DOM / three）。
 *
 * 钉住：
 *  - 选择元数据规范化与“当前选择是否满足”判定（类型/数量/隐藏/锁定/不存在）；
 *  - `awaitSelection` 会话状态机：点选替换、Shift 加、Ctrl 减、框选逐个筛；
 *  - Enter 完成 → 写回选择 + 只调一次原动作；不合格留在会话里；
 *  - Esc 取消 → 恢复进入前的选择、零写入（不调原动作）；
 *  - 命令表只声明 `selection`，不再把选择写进 `enabled()`；
 *  - 畸形输入不抛异常（缺字段/null/NaN/未知枚举）。
 *
 * 真机点选/框选、dock 提示与一条 undo 由 `p242-acceptance.mjs` 验收。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createGeoCommandSelection,
  formatSelectionRequirement,
  normalizeSelectionIds,
  normalizeSelectionSpec,
  selectionObjectReason,
  selectionPromptText,
  selectionSpecReason,
} from '../geo-command-session.js'
import { createGeoCommands } from '../geo-commands.js'
import { createGeoSelectCommands } from '../geo-select-commands.js'

function makeDocument(objects) {
  return {
    format: 'bio-arch',
    units: 'm',
    version: 4,
    layers: [
      { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
      { id: 'ly-lock', name: '锁定层', visible: true, locked: true, order: 1 },
    ],
    currentLayerId: 'ly-1',
    objects,
  }
}

const POINT_SPEC = Object.freeze({
  label: '点',
  kinds: ['point'],
  min: 1,
  max: 1,
  action: '移动',
})
const DELETE_SPEC = Object.freeze({ label: '几何对象', min: 1, action: '删除' })

function fixture() {
  const objects = [
    { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', point: [2, 0, 0] },
    { kind: 'point', id: 'pt-3', point: [0, 2, 0], style: { locked: true } },
    { kind: 'line', id: 'cv-1', start: [0, 0, 0], end: [4, 0, 0] },
    { kind: 'point', id: 'pt-hidden', point: [1, 1, 0], style: { visible: false } },
  ]
  return {
    state: {
      document: makeDocument(objects),
      loaded: true,
      busy: false,
      selectedId: null,
      selectedIds: [],
      history: { canUndo: false, canRedo: false, depth: 0 },
    },
  }
}

function harness(initialSelection = []) {
  const box = fixture()
  const calls = {
    prompts: [],
    cleared: 0,
    hints: [],
    selection: [],
    runs: [],
    notified: [],
    refreshed: 0,
  }
  box.state.selectedIds = [...initialSelection]
  box.state.selectedId = initialSelection[0] ?? null
  const controller = createGeoCommandSelection({
    getState: () => box.state,
    getSelectedIds: () => [...box.state.selectedIds],
    setSelection: (ids) => {
      calls.selection.push([...ids])
      box.state.selectedIds = [...ids]
      box.state.selectedId = ids[0] ?? null
    },
    setPrompt: (prompt) => calls.prompts.push(prompt),
    clearPrompt: () => {
      calls.cleared += 1
    },
    getViewport: () => ({ setHint: (text) => calls.hints.push(text) }),
    notify: (message, kind) => calls.notified.push({ message, kind }),
    refresh: () => {
      calls.refreshed += 1
    },
  })
  return { ...box, controller, calls }
}

function startDelete(harnessRef, spec = DELETE_SPEC) {
  const started = harnessRef.controller.start({
    commandId: 'cad3d.geo.delete',
    title: '删除',
    spec,
    run: () => {
      harnessRef.calls.runs.push([...harnessRef.state.selectedIds])
      return { ok: true }
    },
  })
  return started
}

/* ───────────────── 元数据与判定 ───────────────── */

test('元数据规范化：缺省/畸形输入不抛异常', () => {
  const empty = normalizeSelectionSpec(undefined)
  assert.equal(empty.min, 1)
  assert.equal(empty.max, Number.POSITIVE_INFINITY)
  assert.equal(empty.kinds, null)
  assert.equal(empty.label, '对象')
  assert.equal(empty.editable, true)

  const broken = normalizeSelectionSpec({
    min: Number.NaN,
    max: -5,
    kinds: ['point', '', 42],
    label: '',
    action: null,
    editable: 'no',
  })
  assert.equal(broken.min, 1)
  assert.equal(broken.max, Number.POSITIVE_INFINITY)
  assert.deepEqual(broken.kinds, ['point'])
  assert.equal(broken.label, '对象')
  assert.equal(broken.action, '编辑')
  // 只有显式 false 才关闭可编辑检查；字符串 "no" 不算。
  assert.equal(broken.editable, true)

  const exact = normalizeSelectionSpec({ min: 2, max: 1, kinds: [], label: '点' })
  assert.equal(exact.min, 2)
  assert.equal(exact.max, Number.POSITIVE_INFINITY, 'max<min 视为不设上限')
  assert.equal(exact.kinds, null)

  assert.deepEqual(normalizeSelectionIds(['pt-1', '', 'pt-1', null, 'pt-2']), ['pt-1', 'pt-2'])
  assert.deepEqual(normalizeSelectionIds('pt-1'), [])
})

test('数量要求文案：至少 / 恰 / 区间', () => {
  assert.equal(formatSelectionRequirement({ min: 1 }), '至少 1 个')
  assert.equal(formatSelectionRequirement({ min: 1, max: 1 }), '需 1 个')
  assert.equal(formatSelectionRequirement({ min: 2, max: 3 }), '需 2–3 个')
})

test('提示行：正常态带数量与快捷键，错误态直接显示原因', () => {
  const normal = selectionPromptText(DELETE_SPEC, 2, { title: '删除' })
  assert.match(normal, /^删除：请选择几何对象/)
  assert.match(normal, /至少 1 个/)
  assert.match(normal, /已选 2 个/)
  assert.match(normal, /Shift 加选、Ctrl 减选/)
  assert.match(normal, /Enter 完成，Esc 取消/)

  const failed = selectionPromptText(POINT_SPEC, 0, {
    title: '移动点',
    error: '选中的 cv-1 是直线，不是点；请重新选择点。',
  })
  assert.equal(failed, '移动点：选中的 cv-1 是直线，不是点；请重新选择点。')
})

test('选择判定：空 / 数量 / 类型 / 隐藏 / 锁定 / 不存在', () => {
  const { state } = fixture()
  assert.match(selectionSpecReason(state, [], DELETE_SPEC), /请选择几何对象/)

  assert.match(selectionSpecReason(state, [], POINT_SPEC), /请选择点/)
  assert.equal(selectionSpecReason(state, ['pt-1'], POINT_SPEC), null)
  assert.match(selectionSpecReason(state, ['pt-1', 'pt-2'], POINT_SPEC), /最多选择 1 个/)
  assert.match(
    selectionSpecReason(state, ['cv-1'], POINT_SPEC),
    /选中的 cv-1 是直线，不是点；请重新选择点/,
  )
  assert.match(selectionSpecReason(state, ['pt-hidden'], POINT_SPEC), /已隐藏/)
  assert.match(selectionSpecReason(state, ['pt-3'], POINT_SPEC), /锁定图层/)
  assert.match(selectionSpecReason(state, ['pt-missing'], POINT_SPEC), /已不存在/)

  const twoRequired = { label: '点', kinds: ['point'], min: 2 }
  assert.match(selectionSpecReason(state, ['pt-1'], twoRequired), /至少选择 2 个点/)

  // 单对象判定与整体判定同口径。
  assert.equal(selectionObjectReason(state, 'pt-1', POINT_SPEC), null)
  assert.match(selectionObjectReason(state, 'cv-1', POINT_SPEC), /不是点/)
  assert.match(selectionObjectReason(state, null, POINT_SPEC), /空的 id/)
})

test('自定义 check（C1）：按对象属性拒绝、抛异常回落、非函数按未提供处理', () => {
  const { state } = fixture()
  const grouped = {
    label: '几何对象',
    min: 1,
    action: '取消编组',
    check: (snapshot, object) =>
      object.id === 'pt-1' ? null : `选中的 ${object.id} 不在任何组里；请重新选择组成员。`,
  }
  assert.equal(normalizeSelectionSpec(grouped).check, grouped.check)
  assert.equal(selectionObjectReason(state, 'pt-1', grouped), null)
  assert.match(selectionObjectReason(state, 'pt-2', grouped), /不在任何组里/)
  assert.match(selectionSpecReason(state, ['pt-1', 'pt-2'], grouped), /不在任何组里/)

  // 类型/可编辑闸门先于 check：选到隐藏点仍报隐藏，而不是自定义原因。
  assert.match(selectionObjectReason(state, 'pt-hidden', grouped), /已隐藏/)

  // check 抛异常时不能卡死会话：给“无法校验 + 重选”的可操作原因。
  const broken = {
    label: '几何对象',
    min: 1,
    action: '编组',
    check: () => {
      throw new Error('fixture')
    },
  }
  assert.match(selectionSpecReason(state, ['pt-1'], broken), /无法校验/)

  // 非函数（null/字符串/对象）一律视为没有 check。
  assert.equal(normalizeSelectionSpec({ check: 'no' }).check, null)
  assert.equal(normalizeSelectionSpec({ check: {} }).check, null)
  assert.equal(selectionSpecReason(state, ['pt-1'], { check: 'no' }), null)
})

/* ───────────────── 会话状态机 ───────────────── */

test('进入选择阶段：保存原选择、写 dock 提示、选择非空但不合格时先报原因', () => {
  const wrong = harness(['cv-1'])
  const started = startDelete(wrong, POINT_SPEC)
  assert.equal(started.ok, true)
  assert.equal(started.awaitSelection, true)
  assert.equal(started.stage, 'awaitSelection')
  assert.equal(wrong.controller.isActive(), true)

  const prompt = wrong.calls.prompts.at(-1)
  assert.match(prompt.text, /^删除：/)
  assert.match(prompt.text, /不是点/)
  assert.deepEqual(
    prompt.options.map((option) => option.label),
    ['完成 Enter', '取消 Esc'],
  )
  assert.equal(wrong.calls.prompts.at(-1).options[0].run instanceof Function, true)

  const state = wrong.controller.state()
  assert.equal(state.active, true)
  assert.equal(state.stage, 'awaitSelection')
  assert.deepEqual(state.originalIds, ['cv-1'])
  assert.deepEqual(state.ids, ['cv-1'])
  assert.equal(state.label, '点')

  const empty = harness([])
  const startedEmpty = startDelete(empty)
  assert.equal(startedEmpty.count, 0)
  assert.match(empty.calls.prompts.at(-1).text, /请选择几何对象/)
  assert.equal(empty.controller.state().error, '')
})

test('点选：无修饰替换、Shift 加选、Ctrl 减选；空白无修饰清空', () => {
  const box = harness([])
  startDelete(box)

  let picked = box.controller.handlePick({ id: 'pt-1', kind: 'point' }, {}, ['pt-1'])
  assert.deepEqual(picked.ids, ['pt-1'])

  picked = box.controller.handlePick({ id: 'pt-2', kind: 'point' }, { append: true }, ['pt-2'])
  assert.deepEqual(picked.ids, ['pt-1', 'pt-2'])

  picked = box.controller.handlePick({ id: 'pt-2', kind: 'point' }, { additive: true }, ['pt-2'])
  assert.deepEqual(picked.ids, ['pt-1'])

  picked = box.controller.handlePick({ id: 'pt-2', kind: 'point' }, {}, ['pt-2'])
  assert.deepEqual(picked.ids, ['pt-2'], '无修饰点击替换当前候选')

  picked = box.controller.handlePick(null, {}, [])
  assert.deepEqual(picked.ids, [], '点空白清空候选但仍停留在选择阶段')
  assert.equal(box.controller.isActive(), true)

  box.controller.handlePick({ id: 'pt-1', kind: 'point' }, {}, ['pt-1'])
  picked = box.controller.handlePick(null, { append: true }, [])
  assert.deepEqual(picked.ids, ['pt-1'], 'Shift 点空白不改变候选')
})

test('类型非法重选：点错类型只更新提示，不吞掉已有候选、不改文档', () => {
  const box = harness([])
  startDelete(box, POINT_SPEC)
  box.controller.handlePick({ id: 'pt-1', kind: 'point' }, {}, ['pt-1'])

  const failed = box.controller.handlePick({ id: 'cv-1', kind: 'line' }, {}, ['cv-1'])
  assert.equal(failed.ok, false)
  assert.match(failed.message, /是直线，不是点/)
  assert.deepEqual(box.controller.state().ids, ['pt-1'], '非法点击不改变已有候选')
  assert.equal(box.controller.isActive(), true)
  assert.match(box.calls.prompts.at(-1).text, /不是点/)
  assert.equal(box.calls.runs.length, 0)

  // 重选正确的点后错误提示被清掉。
  const ok = box.controller.handlePick({ id: 'pt-2', kind: 'point' }, {}, ['pt-2'])
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.ids, ['pt-2'])
  assert.equal(box.controller.state().error, '')
})

test('框选：逐个筛类型，混入非法对象只排除并报数；Ctrl 减选', () => {
  const box = harness([])
  startDelete(box, { label: '点', kinds: ['point'], min: 1, max: 2 })

  const first = box.controller.handleBox(['pt-1', 'cv-1'], {}, 'window')
  assert.equal(first.ok, true)
  assert.deepEqual(first.ids, ['pt-1'])
  assert.equal(first.excluded, 1)

  const second = box.controller.handleBox(['pt-2'], { append: true }, 'crossing')
  assert.deepEqual(second.ids, ['pt-1', 'pt-2'])
  assert.equal(second.mode, 'crossing')

  const third = box.controller.handleBox(['pt-1'], { additive: true }, 'window')
  assert.deepEqual(third.ids, ['pt-2'])

  const allInvalid = box.controller.handleBox(['cv-1', 'pt-hidden'], {}, 'window')
  assert.equal(allInvalid.ok, false)
  assert.match(allInvalid.message, /不是点|已隐藏/)
  assert.deepEqual(box.controller.state().ids, ['pt-2'], '全非法时保持原候选')

  const locked = box.controller.handleBox(['pt-3'], {}, 'window')
  assert.equal(locked.ok, false)
  assert.match(locked.message, /锁定图层/)
})

test('Enter 完成：不合格留在会话；合格写回选择并只调一次原动作', () => {
  const box = harness([])
  startDelete(box, POINT_SPEC)

  const empty = box.controller.complete()
  assert.equal(empty.ok, false)
  assert.equal(box.controller.isActive(), true)
  assert.match(empty.message, /请选择点/)
  assert.equal(box.calls.runs.length, 0)

  box.controller.handlePick({ id: 'cv-1', kind: 'line' }, {}, ['cv-1'])
  const invalid = box.controller.complete()
  assert.equal(invalid.ok, false)
  assert.equal(box.controller.isActive(), true)
  assert.equal(box.calls.runs.length, 0)

  box.controller.handlePick({ id: 'pt-2', kind: 'point' }, {}, ['pt-2'])
  const done = box.controller.complete()
  assert.equal(done.ok, true)
  assert.equal(done.active, false)
  assert.deepEqual(done.ids, ['pt-2'])
  assert.equal(box.calls.runs.length, 1)
  assert.deepEqual(box.calls.runs[0], ['pt-2'])
  assert.equal(box.controller.isActive(), false)
  assert.equal(box.calls.cleared >= 1, true, '完成后清 dock 提示')

  // 再次完成是空操作，不会重复执行。
  assert.equal(box.controller.complete().ok, false)
  assert.equal(box.calls.runs.length, 1)
})

test('Esc 取消：恢复进入前的选择、零写入、清提示', () => {
  const box = harness(['pt-1'])
  startDelete(box, DELETE_SPEC)
  box.controller.handlePick({ id: 'pt-2', kind: 'point' }, {}, ['pt-2'])
  assert.deepEqual(box.controller.state().ids, ['pt-2'])

  const cancelled = box.controller.cancel()
  assert.equal(cancelled, true)
  assert.equal(box.controller.isActive(), false)
  assert.deepEqual(box.state.selectedIds, ['pt-1'], '恢复进入前的选择')
  assert.deepEqual(box.calls.runs, [], '取消不调用原动作')
  assert.equal(box.calls.cleared >= 1, true)
  assert.equal(box.controller.state().ids.length, 1)
})

test('dock 输入接管：空 Enter 完成、x 取消、未知文本交回命令解析', () => {
  const box = harness([])
  startDelete(box)
  box.controller.handlePick({ id: 'pt-1', kind: 'point' }, {}, ['pt-1'])

  const idle = harness([])
  assert.equal(idle.controller.submitInput(''), null, '未激活时不接管输入')

  const completed = box.controller.submitInput('')
  assert.equal(completed.ok, true)
  assert.equal(completed.executed, false)
  assert.deepEqual(box.calls.runs[0], ['pt-1'])

  const cancelledBox = harness([])
  startDelete(cancelledBox)
  const cancelled = cancelledBox.controller.submitInput('x')
  assert.equal(cancelled.ok, true)
  assert.match(cancelled.output, /已取消选择/)
  assert.equal(cancelledBox.controller.isActive(), false)

  const handedBack = harness([])
  startDelete(handedBack)
  assert.equal(handedBack.controller.submitInput('line'), null, '未知文本交回命令解析')
  assert.equal(handedBack.controller.isActive(), false, '交回前先静默取消选择会话')
  assert.equal(handedBack.calls.runs.length, 0)
})

test('进入前先结束已有会话：不会叠加两个 awaitSelection', () => {
  const box = harness(['pt-1'])
  startDelete(box, DELETE_SPEC)
  const firstActive = box.controller.isActive()
  const restarted = box.controller.start({
    commandId: 'cad3d.edit.hide',
    title: '隐藏',
    spec: DELETE_SPEC,
    run: () => ({ ok: true }),
  })
  assert.equal(firstActive, true)
  assert.equal(restarted.ok, true)
  assert.equal(box.controller.state().commandId, 'cad3d.edit.hide')
  assert.deepEqual(box.controller.state().ids, ['pt-1'])
})

test('未加载/忙：进入选择阶段直接报原因，不建立会话', () => {
  const box = harness([])
  box.state.busy = true
  assert.deepEqual(startDelete(box), { ok: false, message: '正在执行几何操作，请稍候。' })
  assert.equal(box.controller.isActive(), false)

  const idle = harness([])
  idle.state.loaded = false
  idle.state.lastError = '几何服务暂时不可用（HTTP 503）。'
  assert.match(startDelete(idle).message, /HTTP 503/)
  assert.equal(idle.controller.isActive(), false)
})

/* ───────────────── 命令表契约 ───────────────── */

test('命令表：删除/隐藏/移动点声明 selection，且加载后不再因无选择禁用', () => {
  const state = {
    loaded: true,
    busy: false,
    document: makeDocument([]),
    history: { canUndo: false, canRedo: false, depth: 0 },
    selectedId: null,
    selectedIds: [],
  }
  const actions = new Proxy({}, { get: () => () => ({ ok: true }) })
  const geo = createGeoCommands({ getState: () => state, actions })
  const select = createGeoSelectCommands({
    getState: () => state,
    getFilters: () => ({ types: [], layerId: null }),
    isSubObjectMode: () => false,
    getLastHiddenIds: () => [],
    getView: () => ({}),
    actions,
  })
  const byId = (id) => [...geo, ...select].find((command) => command.id === id)

  const del = byId('cad3d.geo.delete')
  const hide = byId('cad3d.edit.hide')
  const move = byId('cad3d.geo.move')
  for (const command of [del, hide, move]) {
    assert.equal(command.enabled(), true, command.id)
    assert.equal(command.disabledReason(), '', command.id)
    assert.equal(typeof command.selection, 'object', command.id)
  }
  assert.deepEqual(move.selection.kinds, ['point'])
  assert.equal(move.selection.max, 1)
  assert.equal(del.selection.min, 1)
  assert.equal(hide.selection.action, '隐藏')

  // C1：隔离也迁到 selection 元数据；无选择时可用，进入选择阶段而不是禁用。
  const isolate = byId('cad3d.edit.isolate')
  assert.equal(isolate.enabled(), true)
  assert.equal(isolate.disabledReason(), '')
  assert.equal(isolate.selection.action, '隔离')
  assert.equal(isolate.selection.min, 1)
})
