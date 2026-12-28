import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, {
  MATERIAL_TAKEOFF_COMMAND_GROUP,
  MATERIAL_TAKEOFF_COMMAND_ID,
  MATERIAL_TAKEOFF_COMMAND_ORDER,
  MATERIAL_TAKEOFF_COMMAND_TAB,
  PLUGIN_ID,
  createMaterialTakeoffCommand,
  materialTakeoffAvailability,
} from '../index.js'
import { createStubDocument } from './dom-stub.js'

function createFakeApi(source) {
  const commands = []
  const tabs = []
  const notifications = []
  const disposed = []
  const api = {
    ...(source === undefined ? {} : { structWorkbench: source }),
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
  return { api, commands, tabs, notifications, disposed }
}

test('装配：只注册 member-design（构件设计）页签的「材料」组命令，不新增一级 Ribbon 页签', () => {
  assert.equal(PLUGIN_ID, 'bio-plugin-struct-material-takeoff')
  assert.equal(MATERIAL_TAKEOFF_COMMAND_ID, 'struct.material.takeoff')
  assert.equal(MATERIAL_TAKEOFF_COMMAND_TAB, 'member-design')
  assert.equal(MATERIAL_TAKEOFF_COMMAND_GROUP, 'materials')
  // 构件设计页现有分组：钢结构 10–16 / 混凝土 20–26 / 铝合金 30–36 / 木结构 40–46。
  assert.ok(MATERIAL_TAKEOFF_COMMAND_ORDER > 46, '排在构件设计页既有分组之后')
  assert.equal(MATERIAL_TAKEOFF_COMMAND_ORDER, 50)
  assert.equal(
    [10, 16, 20, 26, 30, 36, 40, 46].includes(MATERIAL_TAKEOFF_COMMAND_ORDER),
    false,
    '不与构件设计页既有分组 order 冲突',
  )

  const harness = createFakeApi({
    document() {
      return { guid: 'g', members: [] }
    },
  })
  const dispose = plugin.apply(harness.api)
  assert.equal(typeof dispose, 'function')
  assert.equal(harness.tabs.length, 0, '不得新增一级 Ribbon 页签')
  assert.equal(harness.commands.length, 1)
  const command = harness.commands[0]
  assert.equal(command.id, 'struct.material.takeoff')
  assert.equal(command.tab, 'member-design')
  assert.notEqual(command.tab, 'result', '不放按结果状态禁用的结果页')
  assert.equal(command.group, 'materials')
  assert.equal(command.groupLabel(), '材料')
  assert.equal(command.title(), '材料统计…')
  assert.equal(command.size, 'small')
  assert.equal(command.order, MATERIAL_TAKEOFF_COMMAND_ORDER)
  assert.equal(typeof command.run, 'function')
  assert.equal(command.enabled(), true)
  assert.equal(command.disabledReason(), '')
  assert.equal(typeof command.icon, 'string')
  assert.ok(command.icon.startsWith('<svg'))
  assert.match(command.icon, /viewBox="[0-9 .-]+"/)
  assert.match(command.icon, /<\/svg>\s*$/)
  assert.equal(command.icon.includes('<style'), false)

  dispose()
  assert.deepEqual(harness.disposed, ['command:struct.material.takeoff'])
})

test('命令禁用原因：无文档 / 数据源缺失都给出可操作说明', () => {
  const noDocument = createFakeApi({
    document() {
      throw new Error('尚未打开项目文档。')
    },
  })
  const command = createMaterialTakeoffCommand(noDocument.api)
  assert.equal(command.enabled(), false)
  assert.match(command.disabledReason(), /没有可用的项目文档/)
  assert.match(command.disabledReason(), /打开或新建/)

  const noSource = createFakeApi(undefined)
  const noSourceCommand = createMaterialTakeoffCommand(noSource.api)
  assert.equal(noSourceCommand.enabled(), false)
  assert.match(noSourceCommand.disabledReason(), /structWorkbench/)

  const emptyDoc = createFakeApi({ document: () => null })
  const emptyCommand = createMaterialTakeoffCommand(emptyDoc.api)
  assert.equal(emptyCommand.enabled(), false)
  assert.match(emptyCommand.disabledReason(), /没有可用的项目文档/)
})

test('旧宿主：没有 registerRibbonCommand 时 warn，不抛异常；facade 非法抛错', () => {
  const notifications = []
  const dispose = plugin.apply({
    notify(message, kind) {
      notifications.push({ message, kind })
    },
  })
  assert.equal(typeof dispose, 'function')
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].kind, 'warn')
  assert.match(notifications[0].message, /registerRibbonCommand/)
  dispose()
  assert.throws(() => plugin.apply(null), /facade must be an object/)
})

test('materialTakeoffAvailability：直接读取当前文档快照，不用注册时快照', () => {
  let available = true
  const api = {
    structWorkbench: {
      document() {
        if (!available) throw new Error('尚未打开项目文档。')
        return { guid: 'g' }
      },
    },
  }
  assert.equal(materialTakeoffAvailability(api).enabled, true)
  available = false
  assert.equal(materialTakeoffAvailability(api).enabled, false)
  assert.match(materialTakeoffAvailability(api).reason, /没有可用的项目文档/)
})

test('卸载插件时关闭仍打开的材料统计对话框', async () => {
  const doc = createStubDocument()
  const opened = []
  const commands = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    async text() {
      return JSON.stringify({
        ok: true,
        format: 'json',
        view: 'both',
        summary: [],
        details: [],
        skipped: [],
      })
    },
  })
  try {
    const api = {
      notify() {},
      structWorkbench: { document: () => ({ guid: 'g' }) },
      registerRibbonCommand(command) {
        commands.push(command)
        return () => {}
      },
      openDialog(options) {
        const body = doc.createElement('div')
        doc.documentElement.append(body)
        const handle = {
          root: doc.documentElement,
          body,
          errors: [],
          closed: false,
          setError(message) {
            handle.errors.push(message)
          },
          close() {
            if (handle.closed) return
            handle.closed = true
            options.onClose?.()
          },
        }
        opened.push(handle)
        return handle
      },
    }
    const dispose = plugin.apply(api)
    commands[0].run()
    assert.equal(opened.length, 1)
    assert.equal(opened[0].closed, false)
    dispose()
    assert.equal(opened[0].closed, true, '卸载时对话框必须被关闭 / 清理')
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch
    else globalThis.fetch = previousFetch
  }
})
