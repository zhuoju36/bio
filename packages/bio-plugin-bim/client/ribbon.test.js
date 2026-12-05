/**
 * Ribbon 命令描述符与注册测试。
 *
 * 只验证"描述符的形状/可用性/动作"，不渲染真实功能区（那是 bio-ui 的测试）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBimStore } from './bim-store.js'
import {
  BIM_FILE_TAB_ID,
  BIM_RIBBON_TAB,
  HOST_FILE_COMMAND_IDS,
  createBimRibbonCommands,
  hostFileCommandHideStyles,
  registerBimRibbon,
  ribbonStatusText,
} from './ribbon.js'
import {
  COLUMN_ID,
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

test('页签与命令清单：十一个查看/选择动作，没有建模/荷载/分析命令', () => {
  return (async () => {
    const { store } = await openStore()
    const commands = createBimRibbonCommands({ store, api: {} })
    assert.equal(BIM_RIBBON_TAB.id, 'bim')
    assert.equal(BIM_RIBBON_TAB.title, 'BIM 查看')
    assert.deepEqual(
      commands.map((command) => command.id),
      [
        'bim.open',
        'bim.close',
        'bim.storey-filter',
        'bim.isolate',
        'bim.select-all',
        'bim.invert-selection',
        'bim.clear-selection',
        'bim.hide-selected',
        'bim.show-all',
        'bim.zoom-selection',
        'bim.zoom-all',
      ],
    )
    // 文件动作住「开始」页签，显示动作住「BIM 查看」：页签语义不混。
    for (const id of ['bim.open', 'bim.close']) {
      assert.equal(commandById(commands, id).tab, BIM_FILE_TAB_ID)
      assert.equal(commandById(commands, id).group, 'file')
    }
    for (const command of commands) {
      assert.ok(typeof command.title === 'string' && command.title.length > 0)
    }
    // 只读边界：命令 id 里不允许出现 model/load/analysis/solve 这些词。
    for (const command of commands) {
      assert.doesNotMatch(command.id, /model|load|analys|solve|design/)
    }
    store.dispose()
  })()
})

test('「开始」文件组：只有 BIM 的打开/关闭，宿主文件命令按 id 隐藏', () => {
  const store = createBimStore({ client: createFakeClient() })
  const commands = createBimRibbonCommands({ store, api: {} })
  const fileGroup = commands.filter((command) => command.tab === BIM_FILE_TAB_ID && command.group === 'file')
  assert.deepEqual(fileGroup.map((command) => command.id), ['bim.open', 'bim.close'])
  assert.deepEqual(fileGroup.map((command) => command.title), ['打开 IFC', '关闭'])

  // 宿主的新建/保存/另存为/导入/导出都必须在「开始」页签里隐藏。
  for (const id of ['bio.file.new-project', 'bio.file.save', 'bio.file.save-as', 'bio.file.import', 'bio.file.export']) {
    assert.ok(HOST_FILE_COMMAND_IDS.includes(id), `隐藏清单应含 ${id}`)
  }
  const css = hostFileCommandHideStyles()
  assert.match(css, /\.bio-shell-ribbon-panel\[data-tab="file"\]/)
  assert.match(css, /data-command="bio\.file\.new-project"\]\{display:none/)
  assert.match(css, /data-command="bio\.file\.save"\]/)
  assert.doesNotMatch(css, /bim\.open/, 'BIM 自己的命令不能被隐藏')
  assert.doesNotMatch(css, /bio\.file\.settings/, '设置是系统命令，不能一起隐藏')
  store.dispose()
})

test('可用性：关闭/过滤/缩放只在打开后可用；隔离还要求有选中构件', () => {
  return (async () => {
    const store = createBimStore({ client: createFakeClient() })
    let commands = createBimRibbonCommands({ store, api: {} })
    assert.equal(commandById(commands, 'bim.open').enabled(), true, '没打开也能选文件')
    assert.equal(commandById(commands, 'bim.close').enabled(), false)
    assert.equal(commandById(commands, 'bim.storey-filter').enabled(), false)
    assert.equal(commandById(commands, 'bim.isolate').enabled(), false)
    assert.equal(commandById(commands, 'bim.hide-selected').enabled(), false)
    assert.equal(commandById(commands, 'bim.zoom-selection').enabled(), false)

    await store.openPath('/tmp/minimal-IFC4.ifc')
    assert.ok(await waitFor(() => store.getState().chunks.length > 0))
    commands = createBimRibbonCommands({ store, api: {} })
    assert.equal(commandById(commands, 'bim.close').enabled(), true)
    assert.equal(commandById(commands, 'bim.zoom-all').enabled(), true)
    assert.equal(commandById(commands, 'bim.isolate').enabled(), false)
    assert.equal(commandById(commands, 'bim.hide-selected').enabled(), false)
    assert.equal(commandById(commands, 'bim.zoom-selection').enabled(), false)

    await store.selectElement(WALL_ID)
    assert.equal(commandById(commands, 'bim.isolate').enabled(), true)
    assert.equal(commandById(commands, 'bim.hide-selected').enabled(), true)
    assert.equal(commandById(commands, 'bim.zoom-selection').enabled(), true)

    // 已隐藏的构件不能再点「隐藏选中」；恢复入口是「显示全部」。
    store.hideSelected()
    assert.equal(commandById(commands, 'bim.hide-selected').enabled(), false)
    assert.match(commandById(commands, 'bim.hide-selected').disabledReason(), /显示全部/)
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

test('隐藏选中 / 缩放到选择：落到 store 的 hiddenElements 与已注册视口', () => {
  return (async () => {
    const { store, notifications } = await openStore()
    const commands = createBimRibbonCommands({ store, api: {} })
    let fitElementId = null
    store.registerViewport({
      fitAll: () => true,
      fitElement: (id) => { fitElementId = id; return true },
    })

    commandById(commands, 'bim.hide-selected').run()
    assert.match(notifications.at(-1).message, /选择一个构件/, '没有选中时隐藏要提示')
    commandById(commands, 'bim.zoom-selection').run()
    assert.match(notifications.at(-1).message, /选择一个构件/, '没有选中时缩放到选择要提示')

    await store.selectElement(WALL_ID)
    commandById(commands, 'bim.hide-selected').run()
    assert.equal(store.getState().hiddenElements.has(WALL_ID), true)
    assert.match(ribbonStatusText(store), /已隐藏 1 个构件/)

    commandById(commands, 'bim.zoom-selection').run()
    assert.equal(fitElementId, WALL_ID)

    commandById(commands, 'bim.show-all').run()
    assert.equal(store.getState().hiddenElements.size, 0, '显示全部恢复被隐藏的构件')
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

test('registerBimRibbon：注册一个页签 + 十一个命令，注销时全部释放', () => {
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
    assert.equal(registered.commands.length, 11)
    off()
    assert.equal(registered.disposed, 12)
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

test('「选择」组：全选/反选/取消选择落在 store，可用性读可见/选中状态', () => {
  return (async () => {
    const { store, notifications } = await openStore()
    const commands = createBimRibbonCommands({ store, api: { notify: (message, kind) => notifications.push({ message, kind }) } })
    const groupIds = commands.filter((command) => command.group === 'selection').map((command) => command.id)
    assert.deepEqual(groupIds, ['bim.select-all', 'bim.invert-selection', 'bim.clear-selection'])
    assert.equal(commandById(commands, 'bim.select-all').groupLabel, '选择')
    assert.ok(commandById(commands, 'bim.select-all').order < commandById(commands, 'bim.hide-selected').order)

    // 空选择时取消选择禁用；有可见构件时全选/反选可用。
    assert.equal(commandById(commands, 'bim.clear-selection').enabled(), false)
    assert.match(commandById(commands, 'bim.clear-selection').disabledReason(), /没有选中/)
    assert.equal(commandById(commands, 'bim.select-all').enabled(), true)

    commandById(commands, 'bim.select-all').run()
    assert.deepEqual(store.getState().selectedIds.sort(), [WALL_ID, COLUMN_ID].sort())
    assert.match(notifications.at(-1).message, /2 个可见构件/)
    assert.equal(commandById(commands, 'bim.clear-selection').enabled(), true)

    // 全选后反选为空。
    commandById(commands, 'bim.invert-selection').run()
    assert.deepEqual(store.getState().selectedIds, [])

    // 选中一半后反选为另一半。
    await store.selectElement(WALL_ID)
    commandById(commands, 'bim.invert-selection').run()
    assert.deepEqual(store.getState().selectedIds, [COLUMN_ID])

    commandById(commands, 'bim.clear-selection').run()
    assert.deepEqual(store.getState().selectedIds, [])

    // 全部楼层隐藏：没有可见构件 → 全选/反选禁用并给原因。
    store.setStoreyHidden(LEVEL1_ID, true)
    store.setStoreyHidden(LEVEL2_ID, true)
    assert.equal(commandById(commands, 'bim.select-all').enabled(), false)
    assert.equal(commandById(commands, 'bim.invert-selection').enabled(), false)
    assert.match(commandById(commands, 'bim.select-all').disabledReason(), /没有可见构件/)
    store.dispose()
  })()
})
