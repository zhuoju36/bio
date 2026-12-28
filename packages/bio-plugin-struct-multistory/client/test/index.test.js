import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, {
  MULTISTORY_COMMAND_IDS,
  MULTISTORY_GROUPS,
  MULTISTORY_TAB,
  MULTISTORY_TAB_ID,
  PLUGIN_ID,
  createMultistoryCommands,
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

test('装配：注册独立「多高层」Ribbon（order 96）与四条命令', () => {
  assert.equal(PLUGIN_ID, 'bio-plugin-struct-multistory')
  assert.equal(MULTISTORY_TAB_ID, 'multistory')
  assert.equal(MULTISTORY_TAB.id, 'multistory')
  assert.equal(MULTISTORY_TAB.title(), '多高层')
  assert.equal(MULTISTORY_TAB.order, 96)
  assert.ok(MULTISTORY_TAB.order > 95, '排在日照 95 之后')
  assert.ok(MULTISTORY_TAB.order < 1000, '排在构件设计 1000 之前')
  for (const taken of [91, 92, 93, 95, 1000, 1001]) {
    assert.notEqual(MULTISTORY_TAB.order, taken, `页签 order 不能复用既有 ${taken}`)
  }
  assert.equal(MULTISTORY_GROUPS.storeys.id, 'multistory-storeys')
  assert.equal(MULTISTORY_GROUPS.storeys.label(), '楼层编组')
  assert.equal(MULTISTORY_GROUPS.metrics.id, 'multistory-metrics')
  assert.equal(MULTISTORY_GROUPS.metrics.label(), '楼层指标')

  const harness = createFakeApi()
  const dispose = plugin.apply(harness.api)
  assert.equal(typeof dispose, 'function')
  assert.equal(harness.tabs.length, 1)
  assert.equal(harness.tabs[0].id, 'multistory')
  assert.equal(harness.commands.length, 4)
  assert.deepEqual(
    harness.commands.map((command) => command.id),
    [
      'multistory.assign-storeys',
      'multistory.propose-storeys',
      'multistory.storey-table',
      'multistory.metrics-summary',
    ],
  )
  for (const command of harness.commands) {
    assert.equal(typeof command.icon, 'string', `${command.id} 必须有内联 SVG 图标`)
    assert.ok(command.icon.startsWith('<svg'), `${command.id} 的图标必须以 <svg 开头`)
    assert.match(command.icon, /viewBox="[0-9 .-]+"/, `${command.id} 的 SVG 必须有 viewBox`)
    assert.match(command.icon, /<\/svg>\s*$/, `${command.id} 的 SVG 必须闭合`)
  }
  const assign = harness.commands[0]
  assert.equal(assign.tab, 'multistory')
  assert.equal(assign.group, 'multistory-storeys')
  assert.equal(assign.groupLabel(), '楼层编组')
  assert.match(assign.title(), /指定楼层/)
  assert.equal(typeof assign.run, 'function')
  const metrics = harness.commands[3]
  assert.equal(metrics.group, 'multistory-metrics')
  assert.equal(metrics.groupLabel(), '楼层指标')
  assert.match(metrics.title(), /楼层指标表/)
  assert.equal(metrics.order, 40)

  dispose()
  assert.deepEqual(harness.disposed, [
    'command:multistory.metrics-summary',
    'command:multistory.storey-table',
    'command:multistory.propose-storeys',
    'command:multistory.assign-storeys',
    'tab:multistory',
  ])
})

test('旧宿主：没有功能区 API 时给可读提示，不抛异常', () => {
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

test('createMultistoryCommands：命令描述符稳定，run 可由测试读取', () => {
  const commands = createMultistoryCommands({ notify() {} })
  assert.equal(commands.length, 4)
  assert.equal(commands[0].id, MULTISTORY_COMMAND_IDS.assignStoreys)
  assert.equal(commands[0].order, 10)
  assert.equal(commands[0].size, 'small')
  assert.equal(commands[0].tab, 'multistory')
  assert.equal(typeof commands[0].run, 'function')
  assert.equal(commands[3].id, MULTISTORY_COMMAND_IDS.metricsSummary)
  for (const command of commands) {
    assert.ok(command.icon.startsWith('<svg'), `${command.id} 的图标必须以内联 SVG 提供`)
  }
})
