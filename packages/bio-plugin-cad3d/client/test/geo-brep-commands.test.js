/**
 * B-rep 命令表测试（P181/M4；纯描述符，不加载 DOM / three）。
 *
 * 钉住两类用户可见决策：
 *  - 「为什么点不了」：未加载 / 忙 / 没选 / 数量不足 / 选中体已不存在；
 *  - 「失败原文」：动作返回 `{ok:false,message}` 时 notify 必须原样透出。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  brepSelectionReason,
  createGeoBrepCommands,
  thickenSelectionReason,
} from '../geo-brep-commands.js'

const BODY_1 = { bodyId: 'body-1', faceCount: 6 }
const BODY_2 = { bodyId: 'body-2', faceCount: 6 }

function solidState(overrides = {}) {
  return {
    kernel: { ready: true, message: '', code: '', bodyCount: 2 },
    bodies: [BODY_1, BODY_2],
    busy: false,
    lastError: null,
    selectedBodyIds: [],
    selectedBodyId: null,
    selectedFaceIds: [],
    ...overrides,
  }
}

function makeHarness({ state, selection, brepState, actions = {} } = {}) {
  const toasts = []
  const calls = []
  const defaults = {
    fillet: async () => {
      calls.push('fillet')
      return { ok: true }
    },
    chamfer: async () => {
      calls.push('chamfer')
      return { ok: true }
    },
    shell: async () => {
      calls.push('shell')
      return { ok: true }
    },
    offset: async () => {
      calls.push('offset')
      return { ok: true }
    },
    thicken: async () => {
      calls.push('thicken')
      return { ok: true }
    },
    section: async () => {
      calls.push('section')
      return { ok: true }
    },
    toggleDisplay: () => {
      calls.push('toggleDisplay')
      return { ok: true }
    },
    clearResults: async () => {
      calls.push('clearResults')
      return { ok: true }
    },
  }
  const commands = createGeoBrepCommands({
    getState: () => state,
    getSelection: () => selection,
    getBrepState: () => brepState,
    notify: (message, kind) => toasts.push({ message, kind }),
    actions: { ...defaults, ...actions },
  })
  const byId = new Map(commands.map((command) => [command.id, command]))
  return { commands, byId, toasts, calls }
}

function baseSelection(overrides = {}) {
  return {
    bodyIds: [],
    faceIds: [],
    thickenTarget: null,
    thickenUnavailableReason: null,
    ...overrides,
  }
}

test('命令表：八个固定 id + 建模页「B-rep 编辑」组', () => {
  const { commands } = makeHarness({
    state: solidState(),
    selection: baseSelection(),
    brepState: { results: [], displayMode: 'both' },
  })
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      'cad3d.brep.fillet',
      'cad3d.brep.chamfer',
      'cad3d.brep.shell',
      'cad3d.brep.offset',
      'cad3d.brep.thicken',
      'cad3d.brep.section',
      'cad3d.brep.toggle',
      'cad3d.brep.clear',
    ],
  )
  for (const command of commands) {
    assert.equal(command.tab, 'model')
    assert.equal(command.group, 'cad3d-brep')
    assert.equal(command.groupLabel, 'B-rep 编辑')
  }
})

test('内核未就绪：禁用并原样显示内核 message', () => {
  const state = solidState({
    kernel: { ready: false, message: 'OCCT wasm 尚未加载完成', code: 'solid-kernel-unavailable' },
  })
  const { byId } = makeHarness({
    state,
    selection: baseSelection({ bodyIds: ['body-1'] }),
    brepState: { results: [], displayMode: 'both' },
  })
  const fillet = byId.get('cad3d.brep.fillet')
  assert.equal(fillet.enabled(), false)
  assert.equal(fillet.disabledReason(), 'OCCT wasm 尚未加载完成')
})

test('忙：禁用原因是"正在执行三维操作"', () => {
  const { byId } = makeHarness({
    state: solidState({ busy: true }),
    selection: baseSelection({ bodyIds: ['body-1'] }),
    brepState: { results: [], displayMode: 'both' },
  })
  assert.equal(byId.get('cad3d.brep.shell').enabled(), false)
  assert.equal(byId.get('cad3d.brep.shell').disabledReason(), '正在执行三维操作，请稍候。')
})

test('没有实体：禁用并提示先创建/导入', () => {
  const { byId } = makeHarness({
    state: solidState({ bodies: [] }),
    selection: baseSelection(),
    brepState: { results: [], displayMode: 'both' },
  })
  assert.equal(byId.get('cad3d.brep.chamfer').enabled(), false)
  assert.match(byId.get('cad3d.brep.chamfer').disabledReason(), /还没有三维实体/)
})

test('有实体但没选中：单实体/双实体命令仍可先启动（命令行后拾取），纯函数校验仍给出明确原因', () => {
  const { byId } = makeHarness({
    state: solidState(),
    selection: baseSelection(),
    brepState: { results: [], displayMode: 'both' },
  })
  assert.equal(byId.get('cad3d.brep.offset').enabled(), true)
  assert.equal(byId.get('cad3d.brep.section').enabled(), true)
  assert.equal(brepSelectionReason(solidState(), baseSelection(), 1), '先选中一个三维实体。')
  assert.equal(brepSelectionReason(solidState(), baseSelection(), 2), '截面需要选中两个三维实体。')
})

test('只有一个实体时：单实体命令可用，双实体截面禁用', () => {
  const oneBodyState = solidState({ bodies: [BODY_1] })
  const { byId } = makeHarness({
    state: oneBodyState,
    selection: baseSelection({ bodyIds: ['body-1'] }),
    brepState: { results: [], displayMode: 'both' },
  })
  for (const id of [
    'cad3d.brep.fillet',
    'cad3d.brep.chamfer',
    'cad3d.brep.shell',
    'cad3d.brep.offset',
  ]) {
    assert.equal(byId.get(id).enabled(), true, id)
    assert.equal(byId.get(id).disabledReason(), '', id)
  }
  assert.equal(byId.get('cad3d.brep.section').enabled(), false)
  assert.equal(byId.get('cad3d.brep.section').disabledReason(), '截面需要至少 2 个三维实体。')
})

test('选中 2 个实体：命令仍保持可用（命令行接管选体），纯函数校验可判数量', () => {
  const { byId } = makeHarness({
    state: solidState({ selectedBodyIds: ['body-1', 'body-2'], selectedBodyId: 'body-2' }),
    selection: baseSelection({ bodyIds: ['body-1', 'body-2'] }),
    brepState: { results: [], displayMode: 'both' },
  })
  assert.equal(byId.get('cad3d.brep.section').enabled(), true)
  assert.equal(byId.get('cad3d.brep.fillet').enabled(), true)
  assert.equal(
    brepSelectionReason(solidState(), baseSelection({ bodyIds: ['body-1', 'body-2'] }), 1),
    '需要恰好 1 个三维实体（当前选中 2 个）。',
  )
})

test('选中体已不存在：禁用并提示重新选择（不拿悬空 id 发请求）', () => {
  const reason = brepSelectionReason(
    solidState(),
    { bodyIds: ['body-9'] },
    1,
  )
  assert.equal(reason, '选中的三维实体已不存在，请重新选择。')
})

test('加厚：有内核曲面目标时无需选中实体；无目标时退回实体规则', () => {
  const surfaceSelection = baseSelection({
    thickenTarget: { id: 'surface-3', label: 'sf-3（曲面）' },
  })
  assert.equal(thickenSelectionReason(solidState({ selectedBodyIds: [] }), surfaceSelection), null)
  const { byId } = makeHarness({
    state: solidState(),
    selection: surfaceSelection,
    brepState: { results: [], displayMode: 'both' },
  })
  assert.equal(byId.get('cad3d.brep.thicken').enabled(), true)

  const noTarget = baseSelection({
    thickenUnavailableReason: '选中的曲面尚未在内核中就绪（等曲面网格加载后再试）。',
  })
  const reason = thickenSelectionReason(solidState(), noTarget)
  assert.match(reason, /曲面尚未在内核中就绪/)
})

test('动作失败：notify 原样透出服务端 message', async () => {
  const original = '抽壳失败：壁厚 2 超过实体最小尺寸'
  const { byId, toasts } = makeHarness({
    state: solidState({ selectedBodyIds: ['body-1'] }),
    selection: baseSelection({ bodyIds: ['body-1'] }),
    brepState: { results: [], displayMode: 'both' },
    actions: {
      shell: async () => ({ ok: false, code: 'solid-operation-failed', message: original }),
    },
  })
  await byId.get('cad3d.brep.shell').run()
  assert.deepEqual(toasts, [{ message: original, kind: 'error' }])
})

test('切换/清空只对结果列表非空时可用，并调用对应动作', async () => {
  const empty = makeHarness({
    state: solidState(),
    selection: baseSelection(),
    brepState: { results: [], displayMode: 'both' },
  })
  assert.equal(empty.byId.get('cad3d.brep.toggle').enabled(), false)
  assert.equal(empty.byId.get('cad3d.brep.toggle').disabledReason(), '还没有 B-rep 结果。')
  assert.equal(empty.byId.get('cad3d.brep.clear').enabled(), false)

  const withResult = makeHarness({
    state: solidState(),
    selection: baseSelection(),
    brepState: {
      results: [{ brepId: 'brep-1', kind: 'fillet', valid: true }],
      displayMode: 'result',
    },
  })
  assert.equal(withResult.byId.get('cad3d.brep.toggle').enabled(), true)
  assert.equal(withResult.byId.get('cad3d.brep.clear').enabled(), true)
  await withResult.byId.get('cad3d.brep.toggle').run()
  await withResult.byId.get('cad3d.brep.clear').run()
  assert.deepEqual(withResult.calls, ['toggleDisplay', 'clearResults'])
})

test('成功动作不弹 error toast；run 返回后 refreshRibbon 被调用', async () => {
  let refreshed = 0
  const toasts = []
  const commands = createGeoBrepCommands({
    getState: () =>
      solidState({ selectedBodyIds: ['body-1'], selectedBodyId: 'body-1' }),
    getSelection: () => baseSelection({ bodyIds: ['body-1'] }),
    getBrepState: () => ({ results: [], displayMode: 'both' }),
    notify: (message, kind) => toasts.push({ message, kind }),
    refreshRibbon: () => {
      refreshed += 1
    },
    actions: {
      fillet: async () => ({ ok: true, brepId: 'brep-1' }),
      chamfer: async () => ({ ok: true }),
      shell: async () => ({ ok: true }),
      offset: async () => ({ ok: true }),
      thicken: async () => ({ ok: true }),
      section: async () => ({ ok: true }),
      toggleDisplay: () => ({ ok: true }),
      clearResults: async () => ({ ok: true }),
    },
  })
  await commands.find((command) => command.id === 'cad3d.brep.fillet').run()
  assert.deepEqual(toasts, [])
  assert.equal(refreshed, 1)
})
