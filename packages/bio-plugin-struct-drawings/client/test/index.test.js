import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, {
  DRAWINGS_COMMAND_IDS,
  DRAWINGS_TAB,
  DRAWINGS_TAB_ID,
  PLUGIN_ID,
  createDrawingsCommands,
} from '../index.js'

function createFakeApi() {
  const tabs = []
  const commands = []
  const notifications = []
  const disposed = []
  const api = {
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    registerRibbonTab(tab) {
      tabs.push(tab)
      return () => {
        disposed.push(`tab:${tab.id}`)
      }
    },
    registerRibbonCommand(command) {
      commands.push(command)
      return () => {
        disposed.push(`command:${command.id}`)
      }
    },
  }
  return { api, tabs, commands, notifications, disposed }
}

/** 普通 Ribbon 按钮都必须有独立的内联 SVG 图标，不能靠宿主退化成标题首字。 */
function assertRibbonIcons(commands) {
  const buttons = commands.filter((command) => command.kind !== 'dropdown')
  assert.ok(buttons.length > 0, '应至少注册一条普通 Ribbon 命令')
  for (const command of buttons) {
    assert.equal(typeof command.icon, 'string', `${command.id} 缺 icon（会退化成标题首字）`)
    assert.match(command.icon, /^<svg /, `${command.id} 的 icon 必须是内联 SVG`)
    assert.match(command.icon, /viewBox="0 0 24 24"/, `${command.id} 的 icon 应为 24×24`)
    assert.match(command.icon, /stroke="currentColor"/, `${command.id} 的 icon 只能用 currentColor`)
    assert.match(command.icon, /aria-hidden="true"/, `${command.id} 的 icon 应 aria-hidden`)
  }
  assert.equal(
    new Set(buttons.map((command) => command.icon)).size,
    buttons.length,
    '不同命令不能共用同一个通用图标',
  )
}

test('装配：注册「绘图」Ribbon 页签与结构体系构成图 / 结构三视图命令', () => {
  assert.equal(PLUGIN_ID, 'bio-plugin-struct-drawings')
  assert.equal(DRAWINGS_TAB_ID, 'drawings')
  assert.equal(DRAWINGS_TAB.id, 'drawings')
  assert.equal(DRAWINGS_TAB.title(), '绘图')
  assert.equal(typeof DRAWINGS_TAB.empty.title, 'function')
  assert.equal(typeof DRAWINGS_TAB.empty.hint, 'function')
  assert.equal(DRAWINGS_TAB.order, 1001)
  assert.ok(DRAWINGS_TAB.order > 1000, '「绘图」页签应排在 order 1000 的「构件设计」之后')
  for (const taken of [91, 92, 93, 95]) {
    assert.notEqual(DRAWINGS_TAB.order, taken, `页签 order 不能复用既有 ${taken}`)
  }

  const harness = createFakeApi()
  const dispose = plugin.apply(harness.api)
  assert.equal(typeof dispose, 'function')
  assert.equal(harness.tabs.length, 1)
  assert.equal(harness.tabs[0].id, 'drawings')
  assert.equal(harness.commands.length, 2)
  assertRibbonIcons(harness.commands)
  const command = harness.commands[0]
  assert.equal(command.id, DRAWINGS_COMMAND_IDS.systemComposition)
  assert.equal(command.id, 'drawings.system-composition')
  assert.equal(command.tab, 'drawings')
  assert.equal(command.group, 'drawings-composition')
  assert.equal(command.groupLabel(), '体系构成')
  assert.match(command.title(), /结构体系构成图/)
  assert.equal(typeof command.hint, 'string')
  assert.equal(typeof command.run, 'function')
  const threeView = harness.commands[1]
  assert.equal(threeView.id, DRAWINGS_COMMAND_IDS.threeView)
  assert.equal(threeView.id, 'drawings.three-view')
  assert.equal(threeView.tab, 'drawings')
  assert.equal(threeView.group, 'drawings-three-view')
  assert.equal(threeView.groupLabel(), '三视图')
  assert.match(threeView.title(), /结构三视图/)
  assert.equal(threeView.order, 20)
  assert.equal(typeof threeView.hint, 'string')
  assert.equal(typeof threeView.run, 'function')

  // 没有对话框能力的宿主：命令给出可读提示，不抛异常。
  command.run()
  assert.equal(harness.notifications.length, 1)
  assert.match(harness.notifications[0].message, /没有对话框能力/)
  assert.equal(harness.notifications[0].kind, 'error')

  dispose()
  assert.deepEqual(harness.disposed, [
    'command:drawings.three-view',
    'command:drawings.system-composition',
    'tab:drawings',
  ])
})

test('旧宿主：没有功能区 API 时各给一次可读提示，不抛异常', () => {
  const notifications = []
  const api = {
    notify(message, kind) {
      notifications.push({ message, kind })
    },
  }
  const dispose = plugin.apply(api)
  assert.equal(typeof dispose, 'function')
  assert.equal(notifications.length, 2)
  assert.ok(notifications.every((item) => item.kind === 'warn'))
  assert.match(notifications[0].message, /registerRibbonTab/)
  assert.match(notifications[1].message, /registerRibbonCommand/)
  dispose()

  assert.throws(() => plugin.apply(null), /facade must be an object/)
})

test('createDrawingsCommands：命令描述符是稳定对象，run 可由测试读取', () => {
  const commands = createDrawingsCommands({ notify() {} })
  assert.equal(commands.length, 2)
  assertRibbonIcons(commands)
  assert.equal(commands[0].order, 10)
  assert.equal(commands[0].size, 'small')
  assert.equal(commands[0].groupLabel(), '体系构成')
  assert.equal(typeof commands[0].run, 'function')
  assert.equal(commands[1].order, 20)
  assert.equal(commands[1].size, 'small')
  assert.equal(commands[1].groupLabel(), '三视图')
  assert.equal(commands[1].tab, 'drawings')
  assert.equal(typeof commands[1].run, 'function')
})
