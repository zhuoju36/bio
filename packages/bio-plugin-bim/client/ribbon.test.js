/**
 * Ribbon 命令描述符与注册测试。
 *
 * 只验证"描述符的形状/可用性/动作"，不渲染真实功能区（那是 bio-ui 的测试）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBimStore } from './bim-store.js'
import { BIM_RIBBON_TAB, createBimRibbonCommands, registerBimRibbon, ribbonStatusText } from './ribbon.js'
import {
  LEVEL1_ID,
  LEVEL2_ID,
  WALL_ID,
  createFakeClient,
  waitFor,
} from './test-support.js'

async function openStore(options = {}) {
  const client = createFakeClient()
  const notifications = []
  const store = createBimStore({
    client,
    notify: (message, kind) => notifications.push({ message, kind }),
  })
  await store.openPath('/tmp/minimal-IFC4.ifc')
  assert.ok(await waitFor(() => store.getState().chunks.length > 0))
  return { store, client, notifications, ...options }
}

function commandById(commands, id) {
  const command = commands.find((item) => item.id === id)
  assert.ok(command !== undefined, `缺少命令 ${id}`)
  return command
}

test('页签与命令清单：六个查看动作，没有建模/荷载/分析命令', () => {
  return (async () => {
    const { store } = await openStore()
    const commands = createBimRibbonCommands({ store, api: {} })
    assert.equal(BIM_RIBBON_TAB.id, 'bim')
    assert.equal(BIM_RIBBON_TAB.title, 'BIM 查看')
    assert.deepEqual(
      commands.map((command) => command.id),
      ['bim.open', 'bim.close', 'bim.storey-filter', 'bim.isolate', 'bim.show-all', 'bim.zoom-all'],
    )
    for (const command of commands) {
      assert.equal(command.tab, 'bim')
      assert.ok(typeof command.title === 'string' && command.title.length > 0)
    }
    // 只读边界：命令 id 里不允许出现 model/load/analysis/solve 这些词。
    for (const command of commands) {
      assert.doesNotMatch(command.id, /model|load|analys|solve|design/)
    }
    store.dispose()
  })()
})

test('可用性：关闭/过滤/缩放只在打开后可用；隔离还要求有选中构件', () => {
  return (async () => {
    const store = createBimStore({ client: createFakeClient() })
    let commands = createBimRibbonCommands({ store, api: {} })
    assert.equal(commandById(commands, 'bim.open').enabled(), true, '没打开也能选文件')
    assert.equal(commandById(commands, 'bim.close').enabled(), false)
    assert.equal(commandById(commands, 'bim.storey-filter').enabled(), false)
    assert.equal(commandById(commands, 'bim.isolate').enabled(), false)

    await store.openPath('/tmp/minimal-IFC4.ifc')
    assert.ok(await waitFor(() => store.getState().chunks.length > 0))
    commands = createBimRibbonCommands({ store, api: {} })
    assert.equal(commandById(commands, 'bim.close').enabled(), true)
    assert.equal(commandById(commands, 'bim.zoom-all').enabled(), true)
    assert.equal(commandById(commands, 'bim.isolate').enabled(), false)

    await store.selectElement(WALL_ID)
    assert.equal(commandById(commands, 'bim.isolate').enabled(), true)
    store.dispose()
  })()
})

test('楼层过滤下拉：选项含全部楼层 + 两层；选择后写入 soloStoreyId', () => {
  return (async () => {
    const { store } = await openStore()
    const dropdown = commandById(createBimRibbonCommands({ store, api: {} }), 'bim.storey-filter')
    assert.equal(dropdown.kind, 'dropdown')
    assert.deepEqual(
      dropdown.options().map((option) => option.value),
      ['all', LEVEL1_ID, LEVEL2_ID],
    )
    assert.equal(dropdown.options()[1].label, 'Level 1（1 构件）')
    assert.equal(dropdown.selected(), 'all')
    dropdown.select(LEVEL2_ID)
    assert.equal(store.getState().soloStoreyId, LEVEL2_ID)
    assert.equal(dropdown.selected(), LEVEL2_ID)
    dropdown.select('all')
    assert.equal(store.getState().soloStoreyId, null)
    assert.match(ribbonStatusText(store), /显示全部楼层/)
    store.dispose()
  })()
})

test('隔离 / 显示全部 / 缩放到全部：动作落到 store 与已注册视口', () => {
  return (async () => {
    const { store, notifications } = await openStore()
    const commands = createBimRibbonCommands({ store, api: {} })
    let fitCalls = 0
    store.registerViewport({ fitAll: () => { fitCalls += 1; return true } })

    commandById(commands, 'bim.isolate').run()
    assert.match(notifications.at(-1).message, /选择一个构件/, '没有选中时隔离要提示')

    await store.selectElement(WALL_ID)
    commandById(commands, 'bim.isolate').run()
    assert.equal(store.getState().isolatedId, WALL_ID)
    assert.match(ribbonStatusText(store), /隔离/)

    commandById(commands, 'bim.show-all').run()
    assert.equal(store.getState().isolatedId, null)

    commandById(commands, 'bim.zoom-all').run()
    assert.equal(fitCalls, 1)
    store.dispose()
  })()
})

test('打开命令：有宿主 prompt 时走输入路径，没有时提示去左栏', () => {
  return (async () => {
    const { store, client, notifications } = await openStore()
    const commands = createBimRibbonCommands({
      store,
      api: {
        ui: { prompt: async () => '/tmp/another.ifc' },
        notify: (message, kind) => notifications.push({ message, kind }),
      },
    })
    await commandById(commands, 'bim.open').run()
    assert.deepEqual(client.calls.openPath, ['/tmp/minimal-IFC4.ifc', '/tmp/another.ifc'])

    const noPrompt = createBimRibbonCommands({ store, api: { notify: (message, kind) => notifications.push({ message, kind }) } })
    await commandById(noPrompt, 'bim.open').run()
    assert.match(notifications.at(-1).message, /左栏/)
    store.dispose()
  })()
})

test('registerBimRibbon：注册一个页签 + 六个命令，注销时全部释放', () => {
  return (async () => {
    const { store } = await openStore()
    const registered = { tabs: [], commands: [], disposed: 0 }
    const api = {
      shell: {
        registerRibbonTab(tab) {
          registered.tabs.push(tab)
          return () => { registered.disposed += 1 }
        },
        registerRibbonCommand(command) {
          registered.commands.push(command)
          return () => { registered.disposed += 1 }
        },
      },
    }
    const off = registerBimRibbon(api, store)
    assert.equal(registered.tabs.length, 1)
    assert.equal(registered.tabs[0].id, 'bim')
    assert.equal(registered.commands.length, 6)
    off()
    assert.equal(registered.disposed, 7)
    store.dispose()
  })()
})

test('registerBimRibbon：老宿主没有功能区 API 时提示而不是抛错', () => {
  const store = createBimStore({ client: createFakeClient() })
  const notifications = []
  const off = registerBimRibbon({ notify: (message, kind) => notifications.push({ message, kind }) }, store)
  assert.equal(typeof off, 'function')
  assert.match(notifications[0].message, /功能区/)
  store.dispose()
})
