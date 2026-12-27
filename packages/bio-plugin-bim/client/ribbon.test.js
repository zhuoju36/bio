/**
 * Ribbon 命令描述符与注册测试（多链接项目版）。
 *
 * 只验证"描述符的形状/可用性/动作"，不渲染真实功能区（那是 bio-ui 的测试）。
 * 对话框同样是假 DOM：`api.openDialog` 返回 stub 句柄，测试按 data/class 找
 * 输入框与按钮，和真实浏览器走同一份 `bim-dialogs.js` 代码。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { collectElements, createStubDocument } from './dom-stub.js'
import { colorForPropertyValue } from '@building-in-one/bio-bim-view'
import { createProjectStore } from './project-store.js'
import {
  BIM_FILE_GROUP,
  BIM_FILE_TAB_ID,
  BIM_LINK_GROUP,
  BIM_RIBBON_TAB,
  BIM_RIBBON_TAB_ID,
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
  createFakeBimHostWithTwoLinks,
  waitFor,
} from './test-support.js'

const ARCH_PATH = '/tmp/建筑.ifc'
const STRUCT_PATH = '/tmp/结构.ifc'
const ARCH_ID = 'lnk-1'
const STRUCT_ID = 'lnk-2'

function createStore() {
  const host = createFakeBimHostWithTwoLinks()
  const notifications = []
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient: host.projectClient,
    notify: (message, kind) => notifications.push({ message, kind }),
  })
  return { host, store, notifications }
}

async function openOne() {
  const { host, store, notifications } = createStore()
  await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  assert.ok(await waitFor(() => store.getState().links[0]?.index !== null))
  return { host, store, notifications }
}

async function openTwo() {
  const { host, store, notifications } = createStore()
  await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  await store.importLink(STRUCT_PATH, { displayName: '结构', discipline: 'struct' })
  assert.ok(await waitFor(() => store.getState().links.length === 2))
  assert.ok(await waitFor(() =>
    store.getState().links.every((link) => link.index !== null && link.geometry.loading === false),
  ))
  return { host, store, notifications }
}

function commandById(commands, id) {
  const command = commands.find((item) => item.id === id)
  assert.ok(command !== undefined, `缺少命令 ${id}`)
  return command
}

/**
 * 假对话框 API：每个 `openDialog` 返回 stub 句柄；返回的 `opened` 让测试
 * 找到最近一次打开的正文与页脚。`openDialogShell` 不提供（走旧宿主路径）。
 */
function createDialogApi(notifications = []) {
  const opened = []
  const api = {
    openDialog(options) {
      const doc = createStubDocument()
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('div')
      root.append(body, footer)
      const handle = {
        root,
        body,
        footer,
        closed: false,
        error: null,
        close() {
          handle.closed = true
        },
        setError(message) {
          handle.error = message
        },
      }
      opened.push({ options, handle, doc })
      return handle
    },
    notify(message, kind) {
      notifications.push({ message, kind })
    },
  }
  return { api, opened }
}

function inputsOf(handle) {
  return collectElements(handle.body, (element) => element.tagName === 'INPUT')
}

function buttonsOf(handle) {
  return collectElements(handle.footer, (element) => element.tagName === 'BUTTON')
}

function linkRowsOf(handle) {
  return collectElements(handle.body, (element) =>
    String(element.className).split(/\s+/).filter(Boolean).includes('bio-bim-dialog-link'),
  )
}

function textOf(node) {
  return String(node.textContent ?? '')
}

test('页签与命令清单：开始页文件组 4 个 + 链接组 3 个 + 查看页 15 个，没有建模/荷载/分析命令', async () => {
  const { store } = await openOne()
  const commands = createBimRibbonCommands({ store, api: {} })
  assert.equal(BIM_RIBBON_TAB.id, 'bim')
  assert.equal(BIM_RIBBON_TAB.title, '查看')
  assert.deepEqual(
    commands.map((command) => command.id),
    [
      'bim.project-new',
      'bim.project-open',
      'bim.project-save',
      'bim.project-save-as',
      'bim.import',
      'bim.unload',
      'bim.link-align',
      'bim.clash-check',
      'bim.clash-clear',
      'bim.storey-filter',
      'bim.section-cut',
      'bim.section-off',
      'bim.color-by-property',
      'bim.isolate',
      'bim.select-all',
      'bim.invert-selection',
      'bim.clear-selection',
      'bim.hide-selected',
      'bim.show-all',
      'bim.zoom-selection',
      'bim.zoom-all',
      'bim.screenshot',
    ],
  )
  const fileGroup = commands.filter(
    (command) => command.tab === BIM_FILE_TAB_ID && command.group === BIM_FILE_GROUP.id,
  )
  assert.deepEqual(
    fileGroup.map((command) => command.title),
    ['新建', '打开', '保存', '另存为'],
  )
  assert.deepEqual(fileGroup.map((command) => command.order), [1, 2, 3, 4])
  assert.equal(fileGroup[0].groupLabel, '文件')
  const linkGroup = commands.filter(
    (command) => command.tab === BIM_FILE_TAB_ID && command.group === BIM_LINK_GROUP.id,
  )
  assert.deepEqual(
    linkGroup.map((command) => command.title),
    ['导入 IFC', '卸载 IFC', '对齐…'],
  )
  assert.deepEqual(linkGroup.map((command) => command.order), [5, 6, 7])
  assert.equal(linkGroup[0].groupLabel, '链接')
  assert.equal(fileGroup.length, 4, '文件组 4 条全部在开始页')
  assert.equal(linkGroup.length, 3, '链接组 3 条全部在开始页')
  assert.equal(
    commands.filter(
      (command) =>
        command.tab === BIM_RIBBON_TAB_ID &&
        (command.group === BIM_FILE_GROUP.id || command.group === BIM_LINK_GROUP.id),
    ).length,
    0,
    '「查看」页签不再承载文件组或链接组',
  )
  assert.equal(
    commands.filter((command) => command.tab === BIM_RIBBON_TAB_ID).length,
    15,
    '「查看」只剩碰撞 2 条 + 显示/选择 13 条',
  )
  assert.ok(
    Math.max(...fileGroup.map((command) => command.order)) < 90 &&
      Math.max(...linkGroup.map((command) => command.order)) < 90,
    '文件组/链接组排在开始页系统组之前',
  )
  for (const command of commands) {
    assert.ok(typeof command.title === 'string' && command.title.length > 0)
  }
  // 只读边界：命令 id 里不允许出现 model/analysis/solve 这些"建模/分析"词；
  // `unload`（卸载链接）是链接组动作，不是"加载模型"命令，单独放行。
  for (const command of commands) {
    assert.doesNotMatch(command.id, /model|analys|solve|design/)
    assert.doesNotMatch(command.id, /(^|\.)load/)
  }
  store.dispose()
})

test('宿主文件命令按 id 在「开始」页签隐藏；BIM 自己的命令不被隐藏', () => {
  for (const id of ['bio.file.new-project', 'bio.file.save', 'bio.file.save-as', 'bio.file.import', 'bio.file.export']) {
    assert.ok(HOST_FILE_COMMAND_IDS.includes(id), `隐藏清单应含 ${id}`)
  }
  const css = hostFileCommandHideStyles()
  assert.match(css, new RegExp(`\\.bio-shell-ribbon-panel\\[data-tab="${BIM_FILE_TAB_ID}"\\]`))
  assert.match(css, /data-command="bio\.file\.new-project"\]\{display:none/)
  assert.match(css, /data-command="bio\.file\.save"\]/)
  assert.doesNotMatch(css, /bim\.project-new/, 'BIM 自己的命令不能被隐藏')
  assert.doesNotMatch(css, /bio\.file\.settings/, '设置是系统命令，不能一起隐藏')
})

test('文件组启用条件：新建/打开/导入恒可用；保存/另存为需链接或已打开项目；卸载/对齐需链接', async () => {
  const { host, store } = createStore()
  let commands = createBimRibbonCommands({ store, api: {} })
  assert.equal(commandById(commands, 'bim.project-new').enabled(), true)
  assert.equal(commandById(commands, 'bim.project-open').enabled(), true)
  assert.equal(commandById(commands, 'bim.import').enabled(), true)
  assert.equal(commandById(commands, 'bim.project-save').enabled(), false)
  assert.equal(commandById(commands, 'bim.project-save-as').enabled(), false)
  assert.match(commandById(commands, 'bim.project-save').disabledReason(), /导入 IFC 或打开项目/)
  assert.equal(commandById(commands, 'bim.unload').enabled(), false)
  assert.match(commandById(commands, 'bim.unload').disabledReason(), /没有 IFC 链接/)
  assert.equal(commandById(commands, 'bim.link-align').enabled(), false)
  assert.match(commandById(commands, 'bim.link-align').disabledReason(), /没有可用的项目或链接/)

  await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  commands = createBimRibbonCommands({ store, api: {} })
  assert.equal(commandById(commands, 'bim.project-save').enabled(), true)
  assert.equal(commandById(commands, 'bim.project-save-as').enabled(), true)
  assert.equal(commandById(commands, 'bim.unload').enabled(), true)
  assert.equal(commandById(commands, 'bim.link-align').enabled(), true)

  // "已打开项目"也满足保存条件：打开一份 0 链接的项目文档。
  host.presetProject('/tmp/空项目.biobim.json', {
    kind: 'bim-project',
    version: 1,
    name: '空项目',
    links: [],
    view: { hiddenElements: [], hiddenLinks: [], isolatedElement: null, storeyFilters: {}, camera: null },
  })
  store.newProject()
  commands = createBimRibbonCommands({ store, api: {} })
  assert.equal(store.getState().links.length, 0)
  assert.equal(commandById(commands, 'bim.project-save').enabled(), false)
  assert.equal(await store.openProject('/tmp/空项目.biobim.json'), true)
  commands = createBimRibbonCommands({ store, api: {} })
  assert.equal(store.getState().links.length, 0)
  assert.equal(store.getState().projectPath, '/tmp/空项目.biobim.json')
  assert.equal(commandById(commands, 'bim.project-save').enabled(), true)
  assert.equal(commandById(commands, 'bim.project-save-as').enabled(), true)
  assert.equal(commandById(commands, 'bim.unload').enabled(), false)
  store.dispose()
})

test('导入 IFC：对话框填路径/显示名/专业 → 追加链接；同路径再导入不重复', async () => {
  const { store, notifications: storeNotifications } = createStore()
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const commands = createBimRibbonCommands({ store, api })
  const importCommand = commandById(commands, 'bim.import')

  const running = importCommand.run()
  const dialog = opened.at(-1)
  assert.equal(dialog.options.title, '导入 IFC')
  const inputs = inputsOf(dialog.handle)
  assert.equal(inputs.length, 2, '路径 + 显示名（专业是 select）')
  inputs[0].value = ARCH_PATH
  inputs[1].value = '建筑'
  const selects = collectElements(dialog.handle.body, (element) => element.tagName === 'SELECT')
  assert.equal(selects.length, 1)
  selects[0].value = 'arch'
  const [, confirm] = buttonsOf(dialog.handle)
  confirm.dispatch('click')
  await running
  assert.equal(dialog.handle.closed, true)
  assert.ok(await waitFor(() => store.getState().links.length === 1))
  const link = store.getState().links[0]
  assert.equal(link.path, ARCH_PATH)
  assert.equal(link.displayName, '建筑')
  assert.equal(link.discipline, 'arch')
  assert.equal(store.getState().dirty, true)

  // 第二次导入同一路径：命中"已在项目中"，不重复。
  const second = importCommand.run()
  const dialog2 = opened.at(-1)
  inputsOf(dialog2.handle)[0].value = ARCH_PATH
  buttonsOf(dialog2.handle)[1].dispatch('click')
  await second
  assert.equal(store.getState().links.length, 1)
  assert.ok(storeNotifications.some((item) => /已经在项目里/.test(item.message)))
  store.dispose()
})

test('导入 IFC：系统文件选择器选本机路径 → 只填显示名/专业（没有路径输入框）', async () => {
  const { store } = createStore()
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const pickOptions = []
  api.fileIO = {
    async pick(options) {
      pickOptions.push(options)
      return { kind: 'path', path: ARCH_PATH, name: '建筑.ifc' }
    },
  }
  const commands = createBimRibbonCommands({ store, api })
  const running = commandById(commands, 'bim.import').run()
  assert.ok(await waitFor(() => opened.length === 1))
  assert.equal(pickOptions.length, 1)
  assert.equal(pickOptions[0].allowPath, true)
  const dialog = opened.at(-1)
  assert.equal(dialog.options.title, '导入 IFC')
  const inputs = inputsOf(dialog.handle)
  assert.equal(inputs.length, 1, '只有显示名一个输入框')
  inputs[0].value = '建筑'
  const selects = collectElements(dialog.handle.body, (element) => element.tagName === 'SELECT')
  assert.equal(selects.length, 1)
  selects[0].value = 'arch'
  buttonsOf(dialog.handle).at(-1).dispatch('click')
  await running
  assert.ok(await waitFor(() => store.getState().links.length === 1))
  const link = store.getState().links[0]
  assert.equal(link.path, ARCH_PATH)
  assert.equal(link.displayName, '建筑')
  assert.equal(link.discipline, 'arch')
  store.dispose()
})

test('导入 IFC：浏览器上传来源 → 宿主按上传来源导入链接', async () => {
  const { host, store } = createStore()
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  api.fileIO = {
    async pick() {
      return { kind: 'upload', name: '建筑.ifc', bytesBase64: 'AAAA' }
    },
    toSourcePayload(source) {
      return { kind: 'upload', name: source.name, bytesBase64: source.bytesBase64 }
    },
  }
  const commands = createBimRibbonCommands({ store, api })
  const running = commandById(commands, 'bim.import').run()
  assert.ok(await waitFor(() => opened.length === 1))
  const dialog = opened.at(-1)
  inputsOf(dialog.handle)[0].value = '上传建筑'
  const selects = collectElements(dialog.handle.body, (element) => element.tagName === 'SELECT')
  selects[0].value = 'arch'
  buttonsOf(dialog.handle).at(-1).dispatch('click')
  await running
  assert.ok(await waitFor(() => store.getState().links.length === 1))
  const link = store.getState().links[0]
  assert.equal(link.path, '/tmp/upload/建筑.ifc')
  assert.equal(link.displayName, '上传建筑')
  assert.equal(link.discipline, 'arch')
  assert.ok(host.calls.addLink.some((call) => call.source?.name === '建筑.ifc'))
  store.dispose()
})

test('卸载 IFC：对话框列出链接（显示名/专业/路径）；选中后 DELETE 并移除', async () => {
  const { host, store } = await openTwo()
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const commands = createBimRibbonCommands({ store, api })

  const running = commandById(commands, 'bim.unload').run()
  const dialog = opened.at(-1)
  assert.equal(dialog.options.title, '卸载 IFC')
  const rows = linkRowsOf(dialog.handle)
  assert.equal(rows.length, 2)
  assert.ok(textOf(rows[0]).includes('建筑'), '显示名')
  assert.ok(textOf(rows[0]).includes(ARCH_PATH), '路径')
  const confirm = buttonsOf(dialog.handle).at(-1)
  assert.equal(confirm.disabled, true, '未选中时不能卸载')

  rows[0].dispatch('click')
  assert.equal(confirm.disabled, false)
  confirm.dispatch('click')
  await running
  assert.deepEqual(host.calls.removeLink, [ARCH_ID])
  assert.equal(store.getState().links.length, 1)
  assert.equal(store.getState().links[0].id, STRUCT_ID)
  assert.equal(dialog.handle.closed, true)
  store.dispose()
})

test('卸载失败：对话框保留列表并在错误条显示原因', async () => {
  const { host, store } = await openTwo()
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const commands = createBimRibbonCommands({ store, api })
  const original = host.ifcClient.removeLink
  host.ifcClient.removeLink = async () => {
    const error = new Error('会话仍被占用')
    error.code = 'ifc-link-busy'
    throw error
  }

  const running = commandById(commands, 'bim.unload').run()
  const dialog = opened.at(-1)
  linkRowsOf(dialog.handle)[0].dispatch('click')
  buttonsOf(dialog.handle).at(-1).dispatch('click')
  await waitFor(() => dialog.handle.error !== null)
  assert.match(String(dialog.handle.error), /卸载失败/)
  // 列表还在，对话框没关。
  assert.equal(linkRowsOf(dialog.handle).length, 2)
  assert.equal(dialog.handle.closed, false)
  assert.equal(store.getState().links.length, 2)

  // 修好宿主后重试同一选择：成功关闭。
  host.ifcClient.removeLink = original
  buttonsOf(dialog.handle).at(-1).dispatch('click')
  await running
  assert.equal(dialog.handle.closed, true)
  store.dispose()
})

test('坐标对齐：对话框回填/校验，应用写入项目 store 并置脏，重置回单位变换', async () => {
  const { store } = await openTwo()
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const commands = createBimRibbonCommands({ store, api })
  const align = commandById(commands, 'bim.link-align')
  assert.equal(align.title, '对齐…')
  assert.equal(align.group, BIM_LINK_GROUP.id)

  const running = align.run()
  const dialog = opened.at(-1)
  assert.equal(dialog.options.title, '坐标对齐')
  // 3 个平移 + 旋转 + 缩放；链接是 SELECT。
  const inputs = inputsOf(dialog.handle)
  assert.equal(inputs.length, 5)
  const selects = collectElements(dialog.handle.body, (element) => element.tagName === 'SELECT')
  assert.equal(selects.length, 1)
  assert.equal(selects[0].value, ARCH_ID, '没有选中时默认第一条链接')

  // 切到结构链接并填 (6,0,0) / 30° / 1。
  selects[0].value = STRUCT_ID
  selects[0].dispatch('change')
  inputs[0].value = '6'
  inputs[1].value = '0'
  inputs[2].value = '0'
  inputs[3].value = '30'
  inputs[4].value = '1'
  buttonsOf(dialog.handle).at(-1).dispatch('click')
  await running
  assert.equal(dialog.handle.closed, true)
  assert.deepEqual(store.getLinkTransform(STRUCT_ID), {
    translate: [6, 0, 0],
    rotateZ: 30,
    scale: 1,
    unitScale: 1,
  })
  assert.equal(store.getLinkTransform(ARCH_ID).rotateZ, 0, '其它链接不受影响')
  assert.equal(store.getState().dirty, true)
  assert.ok(notifications.some((item) => /已对齐「结构」/.test(item.message)))

  // 再打开：字段回填当前变换；缩放 0 留在对话框里报错，不关窗。
  const rerun = align.run()
  const dialog2 = opened.at(-1)
  const inputs2 = inputsOf(dialog2.handle)
  const selects2 = collectElements(dialog2.handle.body, (element) => element.tagName === 'SELECT')
  selects2[0].value = STRUCT_ID
  selects2[0].dispatch('change')
  assert.equal(inputs2[0].value, '6', '平移回填')
  assert.equal(inputs2[3].value, '30', '旋转回填')
  inputs2[4].value = '0'
  buttonsOf(dialog2.handle).at(-1).dispatch('click')
  assert.equal(dialog2.handle.closed, false)
  assert.match(String(dialog2.handle.error), /缩放必须是大于 0/)
  buttonsOf(dialog2.handle)[0].dispatch('click') // 取消
  await rerun

  // 重置：同一对话框的「重置」按钮直接回单位变换。
  const resetting = align.run()
  const dialog3 = opened.at(-1)
  const selects3 = collectElements(dialog3.handle.body, (element) => element.tagName === 'SELECT')
  selects3[0].value = STRUCT_ID
  selects3[0].dispatch('change')
  buttonsOf(dialog3.handle).at(-2).dispatch('click')
  await resetting
  assert.deepEqual(store.getLinkTransform(STRUCT_ID), {
    translate: [0, 0, 0],
    rotateZ: 0,
    scale: 1,
    unitScale: 1,
  })
  assert.ok(notifications.some((item) => /已重置「结构」/.test(item.message)))
  store.dispose()
})

test('剖切：对话框开启/方向/偏移/翻转/关闭，命令勾选态跟随 store', async () => {
  const { store } = await openOne()
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const commands = createBimRibbonCommands({ store, api })
  const section = commandById(commands, 'bim.section-cut')
  const off = commandById(commands, 'bim.section-off')

  assert.equal(section.title, '剖切…')
  assert.equal(section.group, 'view')
  assert.equal(section.enabled(), true)
  assert.equal(section.checked(), false)
  assert.equal(off.enabled(), false)
  assert.match(off.disabledReason(), /没有开启剖切/)

  const running = section.run()
  const dialog = opened.at(-1)
  assert.equal(dialog.options.title, '剖切')
  const inputs = inputsOf(dialog.handle)
  assert.equal(inputs.length, 3, '启用 / 偏移 / 翻转三个 input')
  const selects = collectElements(dialog.handle.body, (element) => element.tagName === 'SELECT')
  assert.equal(selects.length, 1)
  assert.equal(selects[0].value, 'y', '默认水平 = Y（BIM 是 Y-up）')
  const options = collectElements(selects[0], (element) => element.tagName === 'OPTION')
  assert.match(textOf(options[0]), /水平（Y 轴，模型向上）/)
  assert.match(textOf(dialog.handle.body), /当前：剖切：关/)

  inputs[0].checked = true
  selects[0].value = 'z'
  inputs[1].value = '12.5'
  inputs[2].checked = true
  buttonsOf(dialog.handle).at(-1).dispatch('click')
  await running
  assert.equal(dialog.handle.closed, true)
  assert.deepEqual(store.getSection(), { enabled: true, axis: 'z', offset: 12.5, flipped: true })
  assert.equal(store.getState().dirty, true)
  assert.ok(
    notifications.some((item) =>
      /剖切：开 · Z 向（Z 轴） · 12.50 m · 已翻转/.test(item.message),
    ),
  )
  assert.equal(section.checked(), true)
  assert.equal(off.enabled(), true)

  // 再开：字段回填；「关闭剖切」保留方向/偏移/翻转。
  const closing = section.run()
  const dialog2 = opened.at(-1)
  const inputs2 = inputsOf(dialog2.handle)
  const selects2 = collectElements(dialog2.handle.body, (element) => element.tagName === 'SELECT')
  assert.equal(inputs2[0].checked, true, '启用回填')
  assert.equal(selects2[0].value, 'z', '方向回填')
  assert.equal(inputs2[1].value, '12.5', '偏移回填')
  assert.equal(inputs2[2].checked, true, '翻转回填')
  assert.match(
    textOf(dialog2.handle.body),
    /当前：剖切：开 · Z 向（Z 轴） · 12.50 m · 已翻转/,
  )
  buttonsOf(dialog2.handle).at(-2).dispatch('click') // 关闭剖切
  await closing
  assert.deepEqual(store.getSection(), { enabled: false, axis: 'z', offset: 12.5, flipped: true })
  assert.ok(notifications.some((item) => /已关闭剖切（偏移\/方向\/翻转参数保留/.test(item.message)))
  assert.equal(section.checked(), false)
  assert.equal(off.enabled(), false)

  // 功能区「关闭剖切」直接命令：重新开启后一键关闭。
  assert.equal(store.setSection({ enabled: true }), true)
  assert.equal(off.enabled(), true)
  off.run()
  assert.equal(store.getSection().enabled, false)
  assert.ok(notifications.some((item) => /已关闭剖切/.test(item.message)))
  store.dispose()
})

test('剖切对话框：非法偏移留在窗内报错；取消不改状态', async () => {
  const { store } = await openOne()
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const commands = createBimRibbonCommands({ store, api })
  const section = commandById(commands, 'bim.section-cut')
  const before = store.getSection()

  const running = section.run()
  const dialog = opened.at(-1)
  const inputs = inputsOf(dialog.handle)
  inputs[0].checked = true
  inputs[1].value = 'abc'
  buttonsOf(dialog.handle).at(-1).dispatch('click')
  assert.equal(dialog.handle.closed, false, '非法输入不能关窗')
  assert.match(String(dialog.handle.error), /偏移必须是有限数/)
  assert.deepEqual(store.getSection(), before)

  buttonsOf(dialog.handle)[0].dispatch('click') // 取消
  await running
  assert.equal(dialog.handle.closed, true)
  assert.deepEqual(store.getSection(), before)
  store.dispose()
})

test('保存/另存为：有路径直接保存，没有路径走「另存为」对话框并记住路径', async () => {
  const { host, store, notifications } = await openOne()
  const { api, opened } = createDialogApi(notifications)
  const commands = createBimRibbonCommands({ store, api })

  // 没有项目路径 → 保存转另存为。
  const saving = commandById(commands, 'bim.project-save').run()
  const dialog = opened.at(-1)
  assert.equal(dialog.options.title, '另存为 BIM 项目')
  const input = inputsOf(dialog.handle)[0]
  input.value = '/tmp/示例.biobim.json'
  buttonsOf(dialog.handle).at(-1).dispatch('click')
  await saving
  assert.equal(store.getState().projectPath, '/tmp/示例.biobim.json')
  assert.equal(store.getState().dirty, false)
  assert.ok(host.projectFiles.has('/tmp/示例.biobim.json'))

  // 已有路径 → 直接保存，不再弹对话框。
  const before = opened.length
  store.setLinkVisible(STRUCT_ID, false)
  await commandById(commands, 'bim.project-save').run()
  assert.equal(opened.length, before, '有路径时保存不应弹对话框')
  assert.ok(notifications.some((item) => /已保存项目/.test(item.message)))
  store.dispose()
})

test('另存为：桌面壳 localFiles=true 时走系统保存对话框（不弹路径输入）', async () => {
  const { host, store } = await openOne()
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const saves = []
  api.fileIO = {
    async capabilities() {
      return { localFiles: true }
    },
    async save(options) {
      saves.push(options)
      return { kind: 'path', path: '/tmp/原生另存.biobim.json', name: options.name }
    },
  }
  const commands = createBimRibbonCommands({ store, api })
  await commandById(commands, 'bim.project-save').run()
  assert.equal(opened.length, 0, '有系统保存对话框时不再弹手输路径对话框')
  assert.equal(saves.length, 1)
  assert.equal(saves[0].allowPath, true)
  assert.equal(saves[0].mime, 'application/json')
  assert.equal(saves[0].name, '项目.biobim.json')
  assert.ok(saves[0].bytes instanceof Uint8Array, '预生成文档字节供「下载」分支使用')
  assert.equal(store.getState().projectPath, '/tmp/原生另存.biobim.json')
  assert.equal(store.getState().dirty, false)
  assert.ok(host.projectFiles.has('/tmp/原生另存.biobim.json'))
  store.dispose()
})

test('另存为：Web 部署（localFiles=false）直接下载项目文档，不弹路径对话框', async () => {
  const { store } = await openOne()
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const saves = []
  api.fileIO = {
    async save(options) {
      saves.push(options)
      // 与真实 createFileSaver 的 Web 分支一致：localFiles=false → 下载。
      return { kind: 'download', name: options.name, wrote: true }
    },
  }
  const commands = createBimRibbonCommands({ store, api })
  await commandById(commands, 'bim.project-save').run()
  assert.equal(opened.length, 0, 'Web 另存为不再弹路径输入')
  assert.equal(saves.length, 1)
  assert.equal(saves[0].allowPath, true)
  assert.equal(saves[0].mime, 'application/json')
  assert.ok(saves[0].bytes instanceof Uint8Array, '下载需要文档字节')
  assert.equal(store.getState().projectPath, null, '下载没有服务器磁盘身份')
  assert.ok(notifications.some((item) => /项目文档已下载/.test(item.message)))
  store.dispose()
})

test('打开项目：对话框输入路径后载入链接与视图', async () => {
  const { host, store } = await openOne()
  await store.saveProject('/tmp/项目.biobim.json')
  store.newProject()
  assert.equal(store.getState().links.length, 0)

  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const commands = createBimRibbonCommands({ store, api })
  const running = commandById(commands, 'bim.project-open').run()
  const dialog = opened.at(-1)
  assert.equal(dialog.options.title, '打开 BIM 项目')
  inputsOf(dialog.handle)[0].value = '/tmp/项目.biobim.json'
  buttonsOf(dialog.handle).at(-1).dispatch('click')
  await running
  assert.ok(await waitFor(() => store.getState().links.length === 1))
  assert.equal(store.getState().projectPath, '/tmp/项目.biobim.json')
  assert.ok(host.calls.open.some((call) => call.path === '/tmp/项目.biobim.json'))
  store.dispose()
})

test('打开项目：宿主有 api.fileIO 时用系统文件选择器（不再手输路径）', async () => {
  const { host, store } = await openOne()
  await store.saveProject('/tmp/项目.biobim.json')
  store.newProject()

  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const pickOptions = []
  api.fileIO = {
    async pick(options) {
      pickOptions.push(options)
      return { kind: 'path', path: '/tmp/项目.biobim.json', name: '项目.biobim.json' }
    },
  }
  const commands = createBimRibbonCommands({ store, api })
  await commandById(commands, 'bim.project-open').run()
  assert.equal(opened.length, 0, '有文件选择器时不再弹手输路径对话框')
  assert.equal(pickOptions.length, 1)
  assert.equal(pickOptions[0].allowPath, true)
  assert.ok(await waitFor(() => store.getState().links.length === 1))
  assert.equal(store.getState().projectPath, '/tmp/项目.biobim.json')
  assert.ok(host.calls.open.some((call) => call.path === '/tmp/项目.biobim.json'))
  store.dispose()
})

test('打开项目：浏览器上传来源 → 宿主解析文本，没有磁盘路径', async () => {
  const { host, store } = createStore()
  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const doc = {
    kind: 'bim-project',
    version: 1,
    name: '上传项目',
    links: [],
    view: { hiddenElements: [], hiddenLinks: [], isolatedElement: null, storeyFilters: {}, camera: null },
  }
  const bytesBase64 = Buffer.from(JSON.stringify(doc), 'utf8').toString('base64')
  api.fileIO = {
    async pick() {
      return { kind: 'upload', name: '上传项目.biobim.json', bytesBase64 }
    },
    toSourcePayload(source) {
      return { kind: 'upload', name: source.name, bytesBase64: source.bytesBase64 }
    },
  }
  const commands = createBimRibbonCommands({ store, api })
  await commandById(commands, 'bim.project-open').run()
  assert.equal(opened.length, 0, '上传来源不弹路径对话框')
  assert.equal(await waitFor(() => store.getState().name === '上传项目'), true)
  assert.equal(store.getState().projectPath, null, '上传打开没有磁盘身份，保存会先走另存为')
  assert.ok(host.calls.open.some((call) => call.source?.name === '上传项目.biobim.json'))
  store.dispose()
})

test('新建：dirty 时先确认；确认后清空链接/选择/视图，dirty=false', async () => {
  const { store } = await openOne()
  await store.selectElement(ARCH_ID, WALL_ID)
  store.hideSelected()
  assert.equal(store.getState().dirty, true)

  const notifications = []
  const { api, opened } = createDialogApi(notifications)
  const commands = createBimRibbonCommands({ store, api })
  const running = commandById(commands, 'bim.project-new').run()
  const dialog = opened.at(-1)
  assert.equal(dialog.options.title, '新建 BIM 项目')
  buttonsOf(dialog.handle).at(-1).dispatch('click') // 确认新建
  await running
  assert.equal(store.getState().links.length, 0)
  assert.equal(store.getState().dirty, false)
  assert.equal(store.getState().selection.entries.length, 0)
  store.dispose()
})

test('楼层过滤下拉：跨链接选项（链接名 / 楼层），选择只影响对应链接', async () => {
  const { store } = await openTwo()
  const dropdown = commandById(createBimRibbonCommands({ store, api: {} }), 'bim.storey-filter')
  assert.equal(dropdown.kind, 'dropdown')
  assert.deepEqual(
    dropdown.options().map((option) => option.value),
    ['all', `${ARCH_ID}::${LEVEL1_ID}`, `${ARCH_ID}::${LEVEL2_ID}`, `${STRUCT_ID}::${LEVEL1_ID}`, `${STRUCT_ID}::${LEVEL2_ID}`],
  )
  assert.equal(dropdown.options()[1].label, '建筑 / Level 1（1 构件）')
  assert.equal(dropdown.selected(), 'all')
  dropdown.select(`${STRUCT_ID}::${LEVEL2_ID}`)
  const arch = store.getState().links.find((link) => link.id === ARCH_ID)
  const struct = store.getState().links.find((link) => link.id === STRUCT_ID)
  assert.equal(struct.soloStoreyId, LEVEL2_ID)
  assert.equal(arch.soloStoreyId, null)
  assert.equal(dropdown.selected(), `${STRUCT_ID}::${LEVEL2_ID}`)
  dropdown.select('all')
  assert.equal(store.getState().links.every((link) => link.soloStoreyId === null), true)
  assert.match(ribbonStatusText(store), /显示全部楼层/)
  store.dispose()
})

test('隔离 / 显示全部 / 缩放到全部：动作落到项目 store 与已注册视口', async () => {
  const { store, notifications } = await openOne()
  const commands = createBimRibbonCommands({ store, api: {} })
  let fitCalls = 0
  store.registerViewport({
    fitAll: () => { fitCalls += 1; return true },
    getCamera: () => null,
    applyCamera: () => true,
  })

  commandById(commands, 'bim.isolate').run()
  assert.match(notifications.at(-1).message, /选择一个构件/, '没有选中时隔离要提示')

  await store.selectElement(ARCH_ID, WALL_ID)
  commandById(commands, 'bim.isolate').run()
  assert.equal(store.getState().links.find((link) => link.id === ARCH_ID).isolatedId, WALL_ID)
  assert.match(ribbonStatusText(store), /隔离/)

  commandById(commands, 'bim.show-all').run()
  assert.equal(store.getState().links.find((link) => link.id === ARCH_ID).isolatedId, null)

  commandById(commands, 'bim.zoom-all').run()
  assert.equal(fitCalls, 1)
  store.dispose()
})

test('隐藏选中 / 缩放到选择：落到所属链接与已注册视口', async () => {
  const { store, notifications } = await openTwo()
  const commands = createBimRibbonCommands({ store, api: {} })
  let fitTarget = null
  store.registerViewport({
    fitAll: () => true,
    fitElement: (linkId, elementId) => {
      fitTarget = { linkId, elementId }
      return true
    },
  })

  commandById(commands, 'bim.hide-selected').run()
  assert.match(notifications.at(-1).message, /选择构件/, '没有选中时隐藏要提示')
  commandById(commands, 'bim.zoom-selection').run()
  assert.match(notifications.at(-1).message, /选择一个构件/, '没有选中时缩放到选择要提示')

  await store.selectElement(STRUCT_ID, WALL_ID)
  commandById(commands, 'bim.hide-selected').run()
  assert.equal(
    store.getState().links.find((link) => link.id === STRUCT_ID).hiddenElements.has(WALL_ID),
    true,
  )
  assert.equal(
    store.getState().links.find((link) => link.id === ARCH_ID).hiddenElements.size,
    0,
    '隐藏只影响所属链接',
  )
  commandById(commands, 'bim.zoom-selection').run()
  assert.deepEqual(fitTarget, { linkId: STRUCT_ID, elementId: WALL_ID })

  commandById(commands, 'bim.show-all').run()
  assert.equal(
    store.getState().links.reduce((sum, link) => sum + link.hiddenElements.size, 0),
    0,
    '显示全部恢复所有链接',
  )
  store.dispose()
})

test('截图：没有视口根节点时给出可操作提示', async () => {
  const { store, notifications } = await openOne()
  const commands = createBimRibbonCommands({
    store,
    api: { notify: (message, kind) => notifications.push({ message, kind }) },
  })
  const command = commandById(commands, 'bim.screenshot')
  assert.equal(command.enabled(), true)
  await command.run()
  assert.match(notifications.at(-1).message, /视口尚未挂载/)
  assert.equal(notifications.at(-1).kind, 'warn')
  store.dispose()
})

test('「选择」组：全选/反选跨链接，可用性读可见/选中状态', async () => {
  const { store, notifications } = await openTwo()
  const commands = createBimRibbonCommands({
    store,
    api: { notify: (message, kind) => notifications.push({ message, kind }) },
  })
  const groupIds = commands.filter((command) => command.group === 'selection').map((command) => command.id)
  assert.deepEqual(groupIds, ['bim.select-all', 'bim.invert-selection', 'bim.clear-selection'])
  assert.equal(commandById(commands, 'bim.select-all').groupLabel, '选择')
  assert.ok(commandById(commands, 'bim.select-all').order < commandById(commands, 'bim.hide-selected').order)

  assert.equal(commandById(commands, 'bim.clear-selection').enabled(), false)
  assert.match(commandById(commands, 'bim.clear-selection').disabledReason(), /没有选中/)
  assert.equal(commandById(commands, 'bim.select-all').enabled(), true)

  commandById(commands, 'bim.select-all').run()
  assert.equal(store.getState().selection.entries.length, 4, '两个链接各 2 个构件')
  assert.match(notifications.at(-1).message, /4 个可见构件/)
  assert.equal(commandById(commands, 'bim.clear-selection').enabled(), true)

  commandById(commands, 'bim.invert-selection').run()
  assert.equal(store.getState().selection.entries.length, 0)

  await store.selectElement(ARCH_ID, WALL_ID)
  commandById(commands, 'bim.invert-selection').run()
  assert.deepEqual(
    store.getState().selection.entries.map((entry) => `${entry.linkId}:${entry.elementId}`),
    [`${ARCH_ID}:${COLUMN_ID}`, `${STRUCT_ID}:${WALL_ID}`, `${STRUCT_ID}:${COLUMN_ID}`],
    '反选在当前可见集合里做（两个链接都参与）',
  )

  commandById(commands, 'bim.clear-selection').run()
  assert.equal(store.getState().selection.entries.length, 0)

  // 所有楼层隐藏：没有可见构件 → 全选/反选禁用并给原因。
  store.setStoreyHidden(ARCH_ID, LEVEL1_ID, true)
  store.setStoreyHidden(ARCH_ID, LEVEL2_ID, true)
  store.setStoreyHidden(STRUCT_ID, LEVEL1_ID, true)
  store.setStoreyHidden(STRUCT_ID, LEVEL2_ID, true)
  assert.equal(commandById(commands, 'bim.select-all').enabled(), false)
  assert.equal(commandById(commands, 'bim.invert-selection').enabled(), false)
  assert.match(commandById(commands, 'bim.select-all').disabledReason(), /没有可见构件/)
  store.dispose()
})

test('按属性着色：对话框读属性目录、显示当前规则，应用后写入 store；可恢复按类型着色', async () => {
  const { store, notifications } = await openOne()
  const { api, opened } = createDialogApi(notifications)
  const commands = createBimRibbonCommands({ store, api })

  const firstRun = commandById(commands, 'bim.color-by-property').run()
  const dialog = opened.at(-1)
  assert.ok(
    await waitFor(
      () =>
        collectElements(dialog.handle.body, (element) => element.tagName === 'SELECT' && !element.disabled)
          .length >= 3,
    ),
    '属性目录加载完成后三个下拉都可用',
  )
  const selects = collectElements(dialog.handle.body, (element) => element.tagName === 'SELECT')
  const [linkSelect, setSelect, nameSelect] = selects
  assert.equal(linkSelect.value, ARCH_ID)
  assert.deepEqual(setSelect.children.map((option) => option.value), ['Pset_WallCommon'])
  assert.deepEqual(
    nameSelect.children.map((option) => option.value),
    ['IsExternal', 'Reference'],
  )
  const ruleEl = collectElements(
    dialog.handle.body,
    (element) => element.dataset?.bimColorRule !== undefined,
  )[0]
  assert.match(textOf(ruleEl), /按 IFC 类型着色/)
  const infoEl = collectElements(
    dialog.handle.body,
    (element) => element.dataset?.bimColorCoverage !== undefined,
  )[0]
  assert.match(textOf(infoEl), /覆盖 1 个构件/)

  buttonsOf(dialog.handle).at(-1).dispatch('click')
  await firstRun
  const link = store.getState().links.find((item) => item.id === ARCH_ID)
  assert.equal(link.colorByProperty.propertySet, 'Pset_WallCommon')
  assert.equal(link.colorByProperty.propertyName, 'IsExternal')
  assert.deepEqual(link.colorByProperty.colors.get(WALL_ID), colorForPropertyValue('true'))
  assert.match(notifications.at(-1).message, /已按 Pset_WallCommon \/ IsExternal 着色/)

  // 再次打开：当前规则显示为正在使用的属性；恢复按钮清掉规则。
  const secondRun = commandById(commands, 'bim.color-by-property').run()
  const dialog2 = opened.at(-1)
  assert.ok(
    await waitFor(
      () =>
        collectElements(dialog2.handle.body, (element) => element.tagName === 'SELECT' && !element.disabled)
          .length >= 3,
    ),
  )
  const ruleEl2 = collectElements(
    dialog2.handle.body,
    (element) => element.dataset?.bimColorRule !== undefined,
  )[0]
  assert.match(textOf(ruleEl2), /Pset_WallCommon \/ IsExternal/)
  const restoreButton = buttonsOf(dialog2.handle).find((button) =>
    textOf(button).includes('恢复按类型着色'),
  )
  assert.equal(restoreButton.disabled, false)
  restoreButton.dispatch('click')
  await secondRun
  assert.equal(
    store.getState().links.find((item) => item.id === ARCH_ID).colorByProperty,
    null,
  )
  assert.match(notifications.at(-1).message, /已恢复/)
  store.dispose()
})

test('registerBimRibbon：注册一个页签 + 二十二个命令，注销时全部释放', async () => {
  const { store } = await openOne()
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
  assert.equal(registered.commands.length, 22)
  assert.equal(
    registered.commands.filter((command) => command.tab === BIM_FILE_TAB_ID).length,
    7,
    '文件组注册到宿主「开始」页签',
  )
  assert.equal(
    registered.commands.filter((command) => command.tab === BIM_RIBBON_TAB_ID).length,
    15,
  )
  off()
  assert.equal(registered.disposed, 23)
  store.dispose()
})

test('registerBimRibbon：老宿主没有功能区 API 时提示而不是抛错', () => {
  const { store } = createStore()
  const notifications = []
  const off = registerBimRibbon({ notify: (message, kind) => notifications.push({ message, kind }) }, store)
  assert.equal(typeof off, 'function')
  assert.match(notifications[0].message, /功能区/)
  store.dispose()
})

test('ADR-0083 P2-6 / P3-4：Web 另存为下载清除 dirty、缺失 .json 自动补后缀、fileIO.save 异常提示且 showAll 无变化不标脏', async () => {
  const { store, notifications } = await openOne()
  // 1. 无任何隐藏/隔离时调用 showAll() 不标脏且不触发额外 commit
  store.markDownloaded()
  assert.equal(store.getState().dirty, false)
  let commits = 0
  const unsub = store.subscribe(() => {
    commits += 1
  })
  store.showAll()
  assert.equal(commits, 0, '无隐藏/隔离时 showAll 应短路不提交')
  assert.equal(store.getState().dirty, false, '无隐藏/隔离时 showAll 不应标脏')
  unsub()

  // 2. Web 下载另存为成功后应清除 dirty
  store.setLinkVisible(ARCH_ID, false)
  assert.equal(store.getState().dirty, true)
  const webCmds = createBimRibbonCommands({
    store,
    api: {
      notify: (message, kind) => notifications.push({ message, kind }),
      fileIO: {
        save: async () => ({ kind: 'download' }),
      },
    },
  })
  await commandById(webCmds, 'bim.project-save-as').run()
  assert.equal(store.getState().dirty, false, 'Web 下载成功后应清除 dirty')

  // 3. fileIO.save 抛错被捕获为错误提示，不产生未处理 rejection
  const errCmds = createBimRibbonCommands({
    store,
    api: {
      notify: (message, kind) => notifications.push({ message, kind }),
      fileIO: {
        save: async () => {
          throw new Error('disk full')
        },
      },
    },
  })
  await commandById(errCmds, 'bim.project-save-as').run()
  assert.equal(notifications.at(-1)?.kind, 'error')
  assert.match(notifications.at(-1)?.message ?? '', /disk full/)

  // 4. 桌面保存路径无 .json 后缀时自动补 .biobim.json
  const savedPaths = []
  const origSave = store.saveProject
  const desktopCmds = createBimRibbonCommands({
    store: {
      ...store,
      saveProject: async (p) => {
        savedPaths.push(p)
        return origSave(p)
      },
    },
    api: {
      notify: (message, kind) => notifications.push({ message, kind }),
      fileIO: {
        save: async () => ({ kind: 'path', path: '/tmp/my-building' }),
      },
    },
  })
  await commandById(desktopCmds, 'bim.project-save-as').run()
  assert.deepEqual(savedPaths, ['/tmp/my-building.biobim.json'])
  store.dispose()
})
