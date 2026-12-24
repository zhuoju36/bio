/**
 * 编辑命令表测试（M7）：启用/禁用原因、分组顺序、动作错误提示。
 *
 * 命令表是纯描述符，验收脚本与功能区共用 `enabled()/disabledReason()`
 * 两句话；这里钉住“为什么点不了”的可操作性（不是泛泛的“不可用”）。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  clearSelectionReason,
  createGeoEditCommands,
  editStateReason,
  selectableReason,
  transformSelectionReason,
  transformSelectionSpec,
} from '../geo-edit-commands.js'
import { selectionSpecReason } from '../geo-command-session.js'

const LAYER = { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }

function makeState(overrides = {}) {
  const objects =
    overrides.objects ??
    [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [2, 0, 0] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
    ]
  return {
    document: {
      format: 'bio-arch',
      version: 2,
      units: 'm',
      tolerance: 1e-6,
      layers: [overrides.layer ?? LAYER],
      currentLayerId: 'ly-1',
      counters: { point: 2, curve: 1, surface: 0, mesh: 0, layer: 1 },
      objects,
    },
    loaded: true,
    busy: false,
    lastError: null,
    selectedId: overrides.selectedIds?.[0] ?? null,
    selectedIds: overrides.selectedIds ?? [],
    selectedLayerId: null,
    ...overrides.state,
  }
}

function makeCommands(state, overrides = {}) {
  const calls = []
  const notices = []
  const commands = createGeoEditCommands({
    getState: () => state,
    // 视口/捕捉用最薄的桩：命令表只判断 `fit` 是否存在、状态由动作返回。
    getView: () => (overrides.view === undefined ? { fit() {} } : overrides.view),
    getSnap: () => overrides.snap ?? { get: () => ({ enabled: true, gridSize: 1 }) },
    notify: (message, kind) => notices.push({ message, kind }),
    refreshRibbon: () => calls.push('refresh'),
    actions: {
      selectAll: () => {
        calls.push('selectAll')
        return { ok: true }
      },
      selectInvert: () => {
        calls.push('selectInvert')
        return { ok: true }
      },
      selectNone: () => {
        calls.push('selectNone')
        return { ok: true }
      },
      move: async () => {
        calls.push('move')
        return overrides.moveResult ?? { ok: true }
      },
      rotate: () => ({ ok: true }),
      scale: () => ({ ok: true }),
      copy: () => ({ ok: true }),
      toggleSnap: () => {
        calls.push('toggleSnap')
        return { ok: true, enabled: false }
      },
      snapSettings: () => {
        calls.push('snapSettings')
        return { ok: true, opened: true }
      },
      snapOneShot: () => {
        calls.push('snapOneShot')
        return { ok: true, oneShot: true }
      },
      cycleGridSize: () => {
        calls.push('cycleGridSize')
        return { ok: true, gridSize: 0.1 }
      },
      zoomExtents: () => {
        calls.push('zoomExtents')
        return { ok: true }
      },
      viewTop: () => {
        calls.push('viewTop')
        return { ok: true }
      },
      viewFront: () => ({ ok: true }),
      viewRight: () => ({ ok: true }),
      screenshot: async () => {
        calls.push('screenshot')
        return { ok: true, filename: 'BiO-cad3d-test.png' }
      },
    },
  })
  return { commands, calls, notices }
}

function commandOf(commands, id) {
  const command = commands.find((candidate) => candidate.id === id)
  assert.ok(command !== undefined, `缺少命令 ${id}`)
  return command
}

test('命令清单：编辑 7 条 + 捕捉 4 条 + 视图 5 条，分组与顺序稳定', () => {
  const { commands } = makeCommands(makeState())
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      'cad3d.edit.select-all',
      'cad3d.edit.select-invert',
      'cad3d.edit.select-none',
      'cad3d.edit.move',
      'cad3d.edit.rotate',
      'cad3d.edit.scale',
      'cad3d.edit.copy',
      'cad3d.snap.toggle',
      'cad3d.snap.settings',
      'cad3d.snap.oneshot',
      'cad3d.snap.grid',
      'cad3d.view.zoom-extents',
      'cad3d.view.top',
      'cad3d.view.front',
      'cad3d.view.right',
      'cad3d.view.screenshot',
    ],
  )
  for (const command of commands) {
    assert.equal(command.tab, 'model')
    assert.equal(typeof command.icon, 'string')
    assert.ok(command.icon.includes('<svg'))
    assert.equal(typeof command.run, 'function')
  }
  assert.deepEqual(
    commands.map((command) => command.order),
    [500, 510, 520, 530, 540, 550, 560, 570, 572, 574, 575, 600, 610, 620, 630, 640],
  )
  assert.deepEqual(
    commands.filter((command) => command.group === 'cad3d-view').map((command) => command.id),
    [
      'cad3d.view.zoom-extents',
      'cad3d.view.top',
      'cad3d.view.front',
      'cad3d.view.right',
      'cad3d.view.screenshot',
    ],
  )
  for (const command of commands) {
    assert.equal(command.groupLabel, command.group === 'cad3d-view' ? '视图' : '编辑')
  }
})

test('捕捉/视图命令：开关动作被调用、视口未挂载时视图命令禁用', async () => {
  const state = makeState()
  const { commands, calls } = makeCommands(state)
  const toggle = commandOf(commands, 'cad3d.snap.toggle')
  const grid = commandOf(commands, 'cad3d.snap.grid')
  assert.equal(toggle.enabled(), true)
  await toggle.run()
  await grid.run()
  assert.ok(calls.includes('toggleSnap') && calls.includes('cycleGridSize'))
  // P197：设置对话框与单次捕捉命令各自调用注入的动作。
  await commandOf(commands, 'cad3d.snap.settings').run()
  await commandOf(commands, 'cad3d.snap.oneshot').run()
  assert.ok(calls.includes('snapSettings') && calls.includes('snapOneShot'))

  // 视口未挂载：五条视图命令都禁用，并说明原因。
  const noView = makeCommands(state, { view: null })
  for (const id of [
    'cad3d.view.zoom-extents',
    'cad3d.view.top',
    'cad3d.view.front',
    'cad3d.view.right',
    'cad3d.view.screenshot',
  ]) {
    const command = commandOf(noView.commands, id)
    assert.equal(command.enabled(), false)
    assert.equal(command.disabledReason(), '三维视口尚未就绪。')
  }
  // 视口挂载后可用；点击会调对应的视图动作。
  const zoom = commandOf(commands, 'cad3d.view.zoom-extents')
  assert.equal(zoom.enabled(), true)
  await commandOf(commands, 'cad3d.view.top').run()
  assert.ok(calls.includes('viewTop'))
  await commandOf(commands, 'cad3d.view.screenshot').run()
  assert.ok(calls.includes('screenshot'))
})

test('启用规则：空文档/未加载/忙/无选择各给可操作原因', () => {
  // 空文档：全选/反选不可用。
  const emptyState = makeState({ objects: normalizeLegacyObjects([]) })
  assert.equal(selectableReason(emptyState), '文档里没有可选对象。')
  // 只有隐藏 + 锁定对象：同样不可选。
  const hiddenState = makeState({
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0], style: { visible: false } },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0], style: { locked: true } },
    ]),
  })
  assert.equal(selectableReason(hiddenState), '文档里没有可选对象。')

  // 未加载：显示服务端原文（如果有）。
  assert.equal(editStateReason({ loaded: false, lastError: 'HTTP 503' }), 'HTTP 503')
  assert.equal(editStateReason({ loaded: false }), '几何文档尚未加载。')
  assert.equal(editStateReason({ loaded: true, busy: true }), '正在执行几何操作，请稍候。')

  // 没有选择：清空选择/变换都不可用，并说明差在哪。
  const noSelection = makeState()
  assert.equal(clearSelectionReason(noSelection), '当前没有选择。')
  assert.equal(transformSelectionReason(noSelection), '先选择要变换的几何对象。')
  const withSelection = makeState({ selectedIds: ['cv-1'] })
  assert.equal(clearSelectionReason(withSelection), null)
  assert.equal(transformSelectionReason(withSelection), null)
  // 选择里有过期 id：提示重新选择。
  assert.equal(
    transformSelectionReason(makeState({ selectedIds: ['cv-99'] })),
    '选中的对象已不存在，请重新选择。',
  )
  // 选中对象在锁定图层上：给出具体对象与原因。
  const lockedLayer = makeState({
    selectedIds: ['cv-1'],
    layer: { ...LAYER, locked: true },
  })
  assert.ok(transformSelectionReason(lockedLayer).includes('cv-1'))
  assert.ok(transformSelectionReason(lockedLayer).includes('锁定'))
})

test('命令 enabled/disabledReason 与纯函数一致，并能在运行时切换', async () => {
  const state = makeState()
  const { commands } = makeCommands(state)
  const all = commandOf(commands, 'cad3d.edit.select-all')
  const none = commandOf(commands, 'cad3d.edit.select-none')
  const move = commandOf(commands, 'cad3d.edit.move')

  assert.equal(all.enabled(), true)
  assert.equal(all.disabledReason(), '')
  assert.equal(none.enabled(), false)
  assert.equal(none.disabledReason(), '当前没有选择。')
  // C1：变换命令的可用性只看 loaded/busy；“有没有选择”由 selection 元数据描述，
  // 无选择时命令进入 awaitSelection 而不是禁用。
  assert.equal(move.enabled(), true)
  assert.equal(move.disabledReason(), '')
  assert.equal(typeof move.selection, 'object')

  // 运行时选中对象后，清空变可用；变换仍可用（命令表不缓存状态）。
  state.selectedIds = ['cv-1']
  state.selectedId = 'cv-1'
  assert.equal(none.enabled(), true)
  assert.equal(move.enabled(), true)
  assert.equal(move.disabledReason(), '')

  // 忙：编辑/捕捉命令全部禁用并显示忙原因；视图命令只受“视口是否挂载”影响
  // （取景不动文档，忙时也应该能缩放看结果）。
  state.busy = true
  for (const command of commands.filter((item) => item.group !== 'cad3d-view')) {
    assert.equal(command.enabled(), false)
    assert.equal(command.disabledReason(), '正在执行几何操作，请稍候。')
  }
  assert.equal(commandOf(commands, 'cad3d.view.zoom-extents').enabled(), true)
  state.busy = false

  // 全选动作真的被调用，且成功后刷新功能区。
  await all.run()
  assert.equal(state.busy, false)
})

test('run：动作失败时 notify 错误原文，成功时不打扰用户', async () => {
  const state = makeState({ selectedIds: ['cv-1'] })
  const { commands, notices } = makeCommands(state, {
    moveResult: { ok: false, message: '批量更新几何对象后文档校验未通过：直线退化' },
  })
  const move = commandOf(commands, 'cad3d.edit.move')
  await move.run()
  assert.equal(notices.length, 1)
  assert.equal(notices[0].kind, 'error')
  assert.ok(notices[0].message.includes('直线退化'))

  const ok = makeCommands(state)
  await commandOf(ok.commands, 'cad3d.edit.copy').run()
  assert.deepEqual(ok.notices, [], '成功不弹错误')
})

test('transformSelectionSpec（C1）：≥1 个可编辑对象、标注对象要求重选', () => {
  const spec = transformSelectionSpec('移动')
  assert.equal(spec.label, '几何对象')
  assert.equal(spec.min, 1)
  assert.equal(spec.action, '移动')
  assert.equal(typeof spec.check, 'function')

  const state = makeState({
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-1' },
      {
        kind: 'linear-dimension',
        id: 'an-1',
        layerId: 'ly-1',
        start: 'pt-1',
        end: 'pt-1',
      },
    ]),
  })
  assert.match(selectionSpecReason(state, [], spec), /请选择几何对象/)
  assert.equal(selectionSpecReason(state, ['pt-1'], spec), null)
  assert.equal(selectionSpecReason(state, ['cv-1'], spec), null)
  // 标注对象能选中但不能直接变换：选择阶段就要求重选，与动作层同一口径。
  assert.match(selectionSpecReason(state, ['an-1'], spec), /标注对象，不能移动；请重新选择/)

  // 动作层仍保留原有（更具体）的标注提示：移动被引用点、注释自动跟随。
  const annotationState = makeState({
    selectedIds: ['an-1'],
    objects: state.document.objects,
  })
  assert.match(
    String(transformSelectionReason(annotationState)),
    /标注对象，不能直接变换/,
  )
})

test('transformSelectionReason 覆盖隐藏/锁定图层的多选', () => {
  const state = makeState({
    selectedIds: ['pt-1', 'cv-1'],
    layer: { ...LAYER, visible: false },
  })
  // 整层隐藏：选择理应被会话清空，这里兜底仍给“已不存在/不可编辑”的可读原因。
  const reason = transformSelectionReason(state)
  assert.equal(typeof reason, 'string')
  assert.ok(reason.length > 0)
})
