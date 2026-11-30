/**
 * Gumball 命令表测试（P270）。
 *
 * 命令层只是描述符：这里钉住 id / 勾选态 / 动作委派 / 失败提示 / 功能区刷新，
 * 不加载 three/DOM；真正的视口隐藏与持久化由 p270 真机验收覆盖。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createGeoGumballCommands } from '../geo-gumball-commands.js'

function makeCommands(overrides = {}) {
  const calls = []
  let enabled = overrides.enabled ?? true
  const notices = []
  let refreshes = 0
  const commands = createGeoGumballCommands({
    isGumballEnabled: () => enabled,
    notify: (message, kind) => notices.push({ message, kind }),
    refreshRibbon: () => {
      refreshes += 1
    },
    actions: {
      toggle: async () => {
        calls.push('toggle')
        enabled = !enabled
        return { ok: true, enabled }
      },
      on: async () => {
        calls.push('on')
        enabled = true
        return { ok: true, enabled }
      },
      off: async () => {
        calls.push('off')
        enabled = false
        return { ok: true, enabled }
      },
      ...overrides.actions,
    },
  })
  return {
    commands,
    calls,
    notices,
    getEnabled: () => enabled,
    getRefreshes: () => refreshes,
  }
}

const byId = (commands, id) => commands.find((command) => command.id === id)

test('命令表：toggle / on / off 三条，id 与动作一一对应', async () => {
  const context = makeCommands()
  assert.deepEqual(
    context.commands.map((command) => command.id),
    ['cad3d.gumball.toggle', 'cad3d.gumball.on', 'cad3d.gumball.off'],
  )
  for (const command of context.commands) {
    assert.equal(typeof command.title, 'string')
    assert.equal(command.enabled(), true)
    assert.equal(command.disabledReason(), '')
    assert.equal(typeof command.icon, 'string')
  }

  await byId(context.commands, 'cad3d.gumball.toggle').run()
  await byId(context.commands, 'cad3d.gumball.off').run()
  await byId(context.commands, 'cad3d.gumball.on').run()
  assert.deepEqual(context.calls, ['toggle', 'off', 'on'])
  assert.equal(context.getRefreshes(), 3)
})

test('勾选态：toggle 跟随 isGumballEnabled；on/off 不声明 checked', () => {
  const enabled = makeCommands({ enabled: true })
  assert.equal(byId(enabled.commands, 'cad3d.gumball.toggle').checked(), true)
  const disabled = makeCommands({ enabled: false })
  assert.equal(byId(disabled.commands, 'cad3d.gumball.toggle').checked(), false)
  assert.equal(byId(disabled.commands, 'cad3d.gumball.on').checked, undefined)
  assert.equal(byId(disabled.commands, 'cad3d.gumball.off').checked, undefined)
})

test('动作失败：原文 notify，且仍然刷新功能区', async () => {
  const context = makeCommands({
    actions: {
      off: async () => ({ ok: false, message: '存储不可用' }),
      on: async () => {
        throw new Error('动作炸了')
      },
    },
  })
  await byId(context.commands, 'cad3d.gumball.off').run()
  assert.deepEqual(context.notices[0], { message: '存储不可用', kind: 'error' })
  await byId(context.commands, 'cad3d.gumball.on').run()
  assert.deepEqual(context.notices[1], { message: '动作炸了', kind: 'error' })
  assert.equal(context.getRefreshes(), 2)
})

test('hint：说明关闭只隐藏手柄，不影响选择高亮与变换命令', () => {
  const context = makeCommands()
  const toggle = byId(context.commands, 'cad3d.gumball.toggle')
  assert.match(toggle.hint, /选择高亮/)
  assert.match(toggle.hint, /移动\/旋转\/缩放命令不受影响/)
  assert.match(byId(context.commands, 'cad3d.gumball.off').hint, /选择保持高亮/)
})
