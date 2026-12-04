/**
 * 「建模 → 捕捉」按钮组的**命令契约**：勾选态现读 store、点击翻转同一批字段、
 * 半径下拉的候选/选中值/回执。
 *
 * 这里用真实 store（而不是替身）验证"按钮 → store → 视口读到的偏好"没有
 * 中间层丢失；测试结束恢复原状态，不影响同进程其它用例。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createSnapCommands, SNAP_COMMAND_GROUP, SNAP_COMMAND_TAB } from './snap-commands.js'
import { store } from './store.js'
import { setLocale, t } from './i18n.js'

function snapshot() {
  return {
    enabled: store.snapEnabled,
    grid: store.snapGrid,
    radius: store.snapRadius,
    spacing: store.snapGridSpacing,
    kinds: [...store.snapKinds],
  }
}

function restore(saved) {
  store.snapEnabled = saved.enabled
  store.snapGrid = saved.grid
  store.snapRadius = saved.radius
  store.snapGridSpacing = saved.spacing
  store.snapKinds = saved.kinds
  store.persistDisplay()
}

function commands() {
  const reports = []
  const list = createSnapCommands({ store, report: (message) => reports.push(message) })
  const byId = new Map(list.map((command) => [command.id, command]))
  return { list, byId, reports }
}

test('捕捉命令组：建模页、捕捉组、6 条命令（总开关/网格/三类/半径）', () => {
  const { list } = commands()
  assert.deepEqual(
    list.map((command) => command.id),
    [
      'struct.model.snap',
      'struct.model.snap-grid',
      'struct.model.snap-endpoint',
      'struct.model.snap-node',
      'struct.model.snap-midpoint',
      'struct.model.snap-radius',
    ],
  )
  for (const command of list) {
    assert.equal(command.tab, SNAP_COMMAND_TAB)
    assert.equal(command.group, SNAP_COMMAND_GROUP)
    assert.equal(command.groupLabel(), t('struct.group.snap'))
  }
  assert.equal(list.at(-1).kind, 'dropdown')
})

test('总开关：checked 现读 store，run 翻转并回执；网格按钮独立', () => {
  const saved = snapshot()
  setLocale('zh-CN')
  const { byId, reports } = commands()
  try {
    store.snapEnabled = true
    store.snapGrid = false
    const enabled = byId.get('struct.model.snap')
    assert.equal(enabled.checked(), true)
    enabled.run()
    assert.equal(store.snapEnabled, false)
    assert.equal(reports.at(-1), t('struct.model.snap.disabled'))
    enabled.run()
    assert.equal(store.snapEnabled, true)
    assert.equal(reports.at(-1), t('struct.model.snap.enabled', { radius: String(store.snapRadius) }))

    const grid = byId.get('struct.model.snap-grid')
    assert.equal(grid.checked(), false)
    grid.run()
    assert.equal(store.snapGrid, true)
    assert.equal(grid.checked(), true)
    assert.equal(
      reports.at(-1),
      t('struct.view.toggle.shown', { label: t('struct.view.noun.snapGrid') }),
    )
  } finally {
    restore(saved)
  }
})

test('类型开关：只翻转目标类型，checked 与回执跟 store 一致', () => {
  const saved = snapshot()
  const { byId, reports } = commands()
  try {
    store.snapKinds = ['endpoint', 'node', 'midpoint']
    const endpoint = byId.get('struct.model.snap-endpoint')
    assert.equal(endpoint.checked(), true)
    endpoint.run()
    assert.deepEqual(store.snapKinds, ['node', 'midpoint'])
    assert.equal(endpoint.checked(), false)
    assert.equal(
      reports.at(-1),
      t('struct.view.toggle.hidden', { label: t('struct.view.noun.snapEndpoint') }),
    )
    endpoint.run()
    assert.deepEqual(store.snapKinds, ['endpoint', 'node', 'midpoint'])

    // 旧 store 替身没有 toggleSnapKind 时不抛：命令仍读 store 的生效值。
    const fallback = createSnapCommands({
      store: {
        ...store,
        setSnapKind: () => false,
        snapKinds: ['endpoint', 'node', 'midpoint'],
      },
    })
    const nodeCommand = fallback.find((command) => command.id === 'struct.model.snap-node')
    assert.doesNotThrow(() => nodeCommand.run())
  } finally {
    restore(saved)
  }
})

test('半径下拉：三档 + 当前值，select 写 store 并回执；非法值忽略', () => {
  const saved = snapshot()
  const { byId, reports } = commands()
  try {
    store.snapRadius = 10
    const radius = byId.get('struct.model.snap-radius')
    assert.deepEqual(
      radius.options().map((option) => option.value),
      ['5', '10', '20'],
    )
    assert.equal(radius.selected(), '10')
    radius.select('20')
    assert.equal(store.snapRadius, 20)
    assert.equal(radius.selected(), '20')
    assert.equal(reports.at(-1), t('struct.model.snap.radiusChanged', { radius: '20' }))

    // 非预设的合法值（旧偏好可能是 15）也要出现在候选里，不能显示空白。
    store.snapRadius = 15
    assert.deepEqual(
      radius.options().map((option) => option.value),
      ['5', '10', '15', '20'],
    )

    const before = reports.length
    assert.equal(radius.select('abc'), undefined)
    assert.equal(reports.length, before, '非法值不回执')
    assert.equal(store.snapRadius, 15)
  } finally {
    restore(saved)
  }
})

test('缺少 store 时抛错（与其它命令模块同一契约）', () => {
  assert.throws(() => createSnapCommands({ store: null }), /需要结构数据层 store/)
})
