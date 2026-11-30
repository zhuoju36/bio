/**
 * 工作平面命令表测试（M7）。
 *
 * 只钉命令描述符契约：id/标题/组/顺序、调用动作、失败原文 notify、返回值透传。
 * 视口如何应用平面在 geo-viewport.js；预设几何在 geo-cplane.test.js。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createGeoCPlaneCommands } from '../geo-cplane-commands.js'

function setup(overrides = {}) {
  const calls = []
  const notices = []
  const actions = {
    world: () => {
      calls.push('world')
      return { ok: true }
    },
    top: () => {
      calls.push('top')
      return { ok: true }
    },
    front: () => {
      calls.push('front')
      return { ok: true }
    },
    right: () => {
      calls.push('right')
      return { ok: true }
    },
    reset: () => {
      calls.push('reset')
      return { ok: true }
    },
    set: () => {
      calls.push('set')
      return { ok: true, active: true }
    },
    save: () => {
      calls.push('save')
      return { ok: true, opened: true }
    },
    manage: () => {
      calls.push('manage')
      return { ok: true, opened: true }
    },
    list: () => {
      calls.push('list')
      return { ok: true, planes: [] }
    },
    gridToggle: () => {
      calls.push('gridToggle')
      return { ok: true, enabled: false }
    },
    gridOn: () => {
      calls.push('gridOn')
      return { ok: true, enabled: true }
    },
    gridOff: () => {
      calls.push('gridOff')
      return { ok: true, enabled: false }
    },
    ...overrides.actions,
  }
  const commands = createGeoCPlaneCommands({
    notify: (message, kind) => notices.push({ message, kind }),
    isGridEnabled: overrides.isGridEnabled ?? (() => true),
    actions,
  })
  return { commands, calls, notices }
}

function commandOf(commands, id) {
  const command = commands.find((item) => item.id === id)
  assert.ok(command, `缺少命令 ${id}`)
  return command
}

test('命令表：十二个命令的 id/组/顺序与提示', () => {
  const { commands } = setup()
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      'cad3d.cplane.world',
      'cad3d.cplane.top',
      'cad3d.cplane.front',
      'cad3d.cplane.right',
      'cad3d.cplane.reset',
      'cad3d.cplane.set',
      'cad3d.cplane.save',
      'cad3d.cplane.manage',
      'cad3d.cplane.list',
      'cad3d.cplane.grid.toggle',
      'cad3d.cplane.grid.on',
      'cad3d.cplane.grid.off',
    ],
  )
  for (const command of commands) {
    assert.equal(command.tab, 'model')
    assert.equal(command.group, 'cad3d-cplane')
    assert.equal(command.groupLabel, '工作平面')
    assert.equal(typeof command.icon, 'string')
    assert.ok(command.icon.includes('<svg'))
    assert.equal(command.enabled(), true)
    assert.equal(command.disabledReason(), '')
  }
  assert.equal(commandOf(commands, 'cad3d.cplane.world').title, 'World XY')
  assert.equal(commandOf(commands, 'cad3d.cplane.top').title, 'Top')
  assert.equal(commandOf(commands, 'cad3d.cplane.front').title, 'Front')
  assert.equal(commandOf(commands, 'cad3d.cplane.right').title, 'Right')
  assert.equal(commandOf(commands, 'cad3d.cplane.reset').title, '重置平面')
  assert.equal(commandOf(commands, 'cad3d.cplane.set').title, '设置工作平面…')
  assert.equal(commandOf(commands, 'cad3d.cplane.save').title, '保存工作平面…')
  assert.equal(commandOf(commands, 'cad3d.cplane.manage').title, '管理工作平面…')
  assert.equal(commandOf(commands, 'cad3d.cplane.list').title, '工作平面列表')
  assert.equal(commandOf(commands, 'cad3d.cplane.grid.toggle').title, '工作平面网格')
  assert.equal(commandOf(commands, 'cad3d.cplane.grid.on').title, '显示网格')
  assert.equal(commandOf(commands, 'cad3d.cplane.grid.off').title, '隐藏网格')
  for (const command of commands) {
    assert.equal(typeof command.run, 'function')
    assert.equal(typeof command.hint, 'string')
    assert.ok(command.hint !== '')
  }
})

test('命令表：只有网格切换带 checked，且跟随当前开关状态', () => {
  const { commands } = setup({ isGridEnabled: () => false })
  const toggle = commandOf(commands, 'cad3d.cplane.grid.toggle')
  assert.equal(typeof toggle.checked, 'function')
  assert.equal(toggle.checked(), false)
  // on/off 是显式动作，不抢勾选槽（否则功能区会出现两个勾）。
  assert.equal(commandOf(commands, 'cad3d.cplane.grid.on').checked, undefined)
  assert.equal(commandOf(commands, 'cad3d.cplane.grid.off').checked, undefined)
  // 远离网格时 checked 不应回调（isGridEnabled 是惰性求值）。
  let calls = 0
  const lazy = setup({
    isGridEnabled: () => {
      calls += 1
      return true
    },
  })
  assert.equal(calls, 0)
  assert.equal(commandOf(lazy.commands, 'cad3d.cplane.grid.toggle').checked(), true)
  assert.equal(calls, 1)
})

test('命令表：run 调对应动作并透传返回值', async () => {
  const { commands, calls } = setup()
  const world = await commandOf(commands, 'cad3d.cplane.world').run()
  assert.deepEqual(world, { ok: true })
  const front = await commandOf(commands, 'cad3d.cplane.front').run()
  assert.deepEqual(front, { ok: true })
  await commandOf(commands, 'cad3d.cplane.reset').run()
  const set = await commandOf(commands, 'cad3d.cplane.set').run()
  assert.deepEqual(set, { ok: true, active: true })
  const save = await commandOf(commands, 'cad3d.cplane.save').run()
  assert.deepEqual(save, { ok: true, opened: true })
  const manage = await commandOf(commands, 'cad3d.cplane.manage').run()
  assert.deepEqual(manage, { ok: true, opened: true })
  const list = await commandOf(commands, 'cad3d.cplane.list').run()
  assert.deepEqual(list, { ok: true, planes: [] })
  const toggle = await commandOf(commands, 'cad3d.cplane.grid.toggle').run()
  assert.deepEqual(toggle, { ok: true, enabled: false })
  const on = await commandOf(commands, 'cad3d.cplane.grid.on').run()
  assert.deepEqual(on, { ok: true, enabled: true })
  const off = await commandOf(commands, 'cad3d.cplane.grid.off').run()
  assert.deepEqual(off, { ok: true, enabled: false })
  assert.deepEqual(calls, [
    'world',
    'front',
    'reset',
    'set',
    'save',
    'manage',
    'list',
    'gridToggle',
    'gridOn',
    'gridOff',
  ])
})

test('命令表：失败原文 notify（error），异常也被兜住', async () => {
  const { commands, notices } = setup({
    actions: {
      top: () => ({ ok: false, message: '工作平面不可用。' }),
      right: () => {
        throw new Error('视口未就绪')
      },
      set: () => ({ ok: false, message: '三维视口尚未就绪，无法拾取工作平面三点。' }),
    },
  })
  await commandOf(commands, 'cad3d.cplane.top').run()
  assert.deepEqual(notices[0], { message: '工作平面不可用。', kind: 'error' })
  await commandOf(commands, 'cad3d.cplane.right').run()
  assert.deepEqual(notices[1], { message: '视口未就绪', kind: 'error' })
  await commandOf(commands, 'cad3d.cplane.set').run()
  assert.deepEqual(notices[2], {
    message: '三维视口尚未就绪，无法拾取工作平面三点。',
    kind: 'error',
  })
})
