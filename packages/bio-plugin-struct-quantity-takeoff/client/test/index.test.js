import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, {
  PLUGIN_ID,
  QUANTITY_TAKEOFF_COMMAND_GROUP,
  QUANTITY_TAKEOFF_COMMAND_ID,
  QUANTITY_TAKEOFF_TAB,
  QUANTITY_TAKEOFF_TAB_ID,
  QUANTITY_TAKEOFF_TAB_ORDER,
  createQuantityTakeoffCommand,
  quantityTakeoffAvailability,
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

test('装配：新增一级 Ribbon「工程量」页签及统计命令，order 在绘图之后且图标为内联 SVG', () => {
  assert.equal(PLUGIN_ID, 'bio-plugin-struct-quantity-takeoff')
  assert.equal(QUANTITY_TAKEOFF_TAB_ID, 'quantity')
  assert.equal(QUANTITY_TAKEOFF_TAB.id, 'quantity')
  assert.equal(QUANTITY_TAKEOFF_TAB.order, 1002)
  assert.ok(QUANTITY_TAKEOFF_TAB_ORDER > 1001, '排在结构工作台「构件设计」与「绘图」之后')
  assert.equal(QUANTITY_TAKEOFF_TAB.title(), '工程量')
  assert.equal(QUANTITY_TAKEOFF_TAB.empty.title(), '工程量')
  assert.equal(typeof QUANTITY_TAKEOFF_TAB.empty.hint(), 'string')
  assert.equal(QUANTITY_TAKEOFF_COMMAND_ID, 'struct.quantity.takeoff')
  assert.equal(QUANTITY_TAKEOFF_COMMAND_GROUP, 'quantity-takeoff')

  const harness = createFakeApi({
    document() {
      return { guid: 'g', members: [] }
    },
  })
  const dispose = plugin.apply(harness.api)
  assert.equal(typeof dispose, 'function')
  assert.equal(harness.tabs.length, 1)
  assert.equal(harness.tabs[0], QUANTITY_TAKEOFF_TAB)
  assert.equal(harness.commands.length, 1)
  const command = harness.commands[0]
  assert.equal(command.id, 'struct.quantity.takeoff')
  assert.equal(command.tab, 'quantity')
  assert.equal(command.group, 'quantity-takeoff')
  assert.equal(command.groupLabel(), '工程量')
  assert.equal(command.title(), '工程量统计…')
  assert.equal(command.size, 'small')
  assert.equal(command.order, 10)
  assert.equal(typeof command.run, 'function')
  assert.equal(command.enabled(), true)
  assert.equal(command.disabledReason(), '')
  assert.equal(typeof command.icon, 'string')
  assert.ok(command.icon.startsWith('<svg'))
  assert.match(command.icon, /viewBox="[0-9 .-]+"/)
  assert.match(command.icon, /<\/svg>\s*$/)
  assert.equal(command.icon.includes('<style'), false)

  dispose()
  assert.deepEqual(harness.disposed, [
    'command:struct.quantity.takeoff',
    'tab:quantity',
  ])
})

test('命令禁用原因：无文档 / 数据源缺失都给出可操作说明', () => {
  const noDocument = createFakeApi({
    document() {
      throw new Error('尚未打开项目文档。')
    },
  })
  const command = createQuantityTakeoffCommand(noDocument.api)
  assert.equal(command.enabled(), false)
  assert.match(command.disabledReason(), /没有可用的项目文档/)
  assert.match(command.disabledReason(), /打开或新建/)

  const noSource = createFakeApi(undefined)
  const noSourceCommand = createQuantityTakeoffCommand(noSource.api)
  assert.equal(noSourceCommand.enabled(), false)
  assert.match(noSourceCommand.disabledReason(), /structWorkbench/)

  const emptyDoc = createFakeApi({ document: () => null })
  const emptyCommand = createQuantityTakeoffCommand(emptyDoc.api)
  assert.equal(emptyCommand.enabled(), false)
  assert.match(emptyCommand.disabledReason(), /没有可用的项目文档/)
})

test('旧宿主：缺少页签 / 命令 API 时 warn，不抛异常；facade 非法抛错', () => {
  const notifications = []
  const dispose = plugin.apply({
    notify(message, kind) {
      notifications.push({ message, kind })
    },
  })
  assert.equal(typeof dispose, 'function')
  assert.equal(notifications.length, 2)
  assert.equal(notifications[0].kind, 'warn')
  assert.match(notifications[0].message, /registerRibbonTab/)
  assert.equal(notifications[1].kind, 'warn')
  assert.match(notifications[1].message, /registerRibbonCommand/)
  dispose()
  assert.throws(() => plugin.apply(null), /facade must be an object/)
})

test('quantityTakeoffAvailability：每次读取当前文档快照，不用注册时快照', () => {
  let available = true
  const api = {
    structWorkbench: {
      document() {
        if (!available) throw new Error('尚未打开项目文档。')
        return { guid: 'g' }
      },
    },
  }
  assert.equal(quantityTakeoffAvailability(api).enabled, true)
  available = false
  assert.equal(quantityTakeoffAvailability(api).enabled, false)
  assert.match(quantityTakeoffAvailability(api).reason, /没有可用的项目文档/)
})

test('卸载插件时注销页签/命令并关闭仍打开的工程量对话框', async () => {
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
        totals: { memberCount: 0, outerSurfaceArea: 0, innerSurfaceArea: 0, surfaceAreaAvailable: true, volume: 0, weight: 0, mass: 0, massAvailable: true },
        details: [],
        skipped: [],
        meta: { counts: { members: 0, skipped: 0 } },
        facets: { groups: [] },
      })
    },
  })
  try {
    const api = {
      notify() {},
      structWorkbench: { document: () => ({ guid: 'g' }) },
      registerRibbonTab() {
        return () => {}
      },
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

test('B3-M12：重复执行工程量统计命令聚焦复用已打开对话框，关闭后可重新打开', async () => {
  const doc = createStubDocument()
  const opened = []
  const commands = []
  let focusCalls = 0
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
        totals: { memberCount: 0, outerSurfaceArea: 0, innerSurfaceArea: 0, surfaceAreaAvailable: true, volume: 0, weight: 0, mass: 0, massAvailable: true },
        details: [],
        skipped: [],
        meta: { counts: { members: 0, skipped: 0 } },
        facets: { groups: [] },
      })
    },
  })
  try {
    const api = {
      notify() {},
      structWorkbench: { document: () => ({ guid: 'g' }) },
      registerRibbonTab() {
        return () => {}
      },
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
          focus() {
            focusCalls += 1
          },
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
    const first = commands[0].run()
    const second = commands[0].run()
    assert.equal(second, first, '重复触发命令应复用已打开的对话框实例')
    assert.equal(opened.length, 1, '不得重复打开宿主对话框')
    assert.equal(focusCalls, 1, '重复触发命令应聚焦已打开窗口')

    opened[0].close()
    const third = commands[0].run()
    assert.notEqual(third, first, '用户关闭后再次触发命令应重新打开新实例')
    assert.equal(opened.length, 2)
    dispose()
    assert.equal(opened[1].closed, true)
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch
    else globalThis.fetch = previousFetch
  }
})
