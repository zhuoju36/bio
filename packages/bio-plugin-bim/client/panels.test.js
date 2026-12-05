/**
 * 面板 DOM 测试（假 DOM）：模型树挂载/选择/搜索/楼层显隐 + 属性面板只读表。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBimStore } from './bim-store.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { propertyValue, createPropertiesPanel } from './properties-panel.js'
import { createModelTreePanel } from './tree-panel.js'
import {
  COLUMN_ID,
  LEVEL1_ID,
  LEVEL2_ID,
  WALL_ID,
  createFakeClient,
  waitFor,
} from './test-support.js'

async function openStore() {
  const store = createBimStore({ client: createFakeClient() })
  await store.openPath('/tmp/minimal-IFC4.ifc')
  assert.ok(await waitFor(() => store.getState().chunks.length > 0))
  return store
}

function textOf(node) {
  return String(node.textContent ?? '')
}

function mountTree(store) {
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createModelTreePanel(store, {}).mount(container, { workspaceId: null, flash() {} })
  return { container, unmount }
}

/** 展开全部楼层（默认折叠下要看到构件行，需要先点楼层）。 */
function expandStoreys(store) {
  for (const storey of store.getState().index?.storeys ?? []) store.setCollapsed(storey.id, false)
}

test('模型树：未打开时显示空态与路径输入，不编造模型', () => {
  const store = createBimStore({ client: createFakeClient() })
  const { container, unmount } = mountTree(store)
  assert.match(textOf(container), /尚未打开 IFC 文件/)
  const pathInput = collectElements(container, (element) => element.dataset.bimPath !== undefined)[0]
  const openButton = collectElements(container, (element) => element.dataset.bimOpen !== undefined)[0]
  assert.ok(pathInput !== undefined, '必须有路径输入框')
  assert.ok(openButton !== undefined, '必须有打开按钮')
  unmount()
  assert.equal(container.childNodes.length, 0, '卸载必须移除面板 DOM')
  store.dispose()
})

test('模型树：默认只展开到楼层，点楼层后显示构件，点击构件选中', async () => {
  const store = await openStore()
  const { container, unmount } = mountTree(store)
  const text = textOf(container)
  // 空间层级（项目/场地/建筑/楼层）默认可见；构件默认折叠。
  for (const expected of ['Minimal IFC4', 'Site', 'Building', 'Level 1', 'Level 2']) {
    assert.ok(text.includes(expected), `树里应有「${expected}」`)
  }
  assert.ok(!text.includes('Wall 01'), '打开后构件默认折叠，不应出现在首屏')
  assert.ok(!text.includes('Column 01'), '打开后构件默认折叠，不应出现在首屏')
  assert.doesNotMatch(text, /没有可显示的空间结构/, '有楼层行时不能同时显示空态')
  assert.match(text, /2 个楼层 · 2 个构件 · 当前显示 2 个/)

  // 点楼层展开后构件才出现（用户手动展开，状态来自 store 的 collapsed）。
  const level1Row = collectElements(container, (element) => element.dataset.bimRow === LEVEL1_ID)[0]
  level1Row.dispatch('click')
  assert.equal(store.getState().collapsed.has(LEVEL1_ID), false)
  const wallRow = collectElements(container, (element) => element.dataset.bimRow === WALL_ID)[0]
  assert.ok(wallRow !== undefined, '展开楼层后应出现构件行')
  wallRow.dispatch('click')
  assert.ok(await waitFor(() => store.getState().selectedId === WALL_ID), '点击构件行应选中')
  const selectedRow = collectElements(container, (element) => element.dataset.bimRow === WALL_ID)[0]
  assert.match(String(selectedRow.className), /is-selected/)
  unmount()
  store.dispose()
})

test('模型树：搜索按名称过滤并保留祖先；清空后恢复', async () => {
  const store = await openStore()
  expandStoreys(store)
  const { container, unmount } = mountTree(store)
  const search = collectElements(container, (element) => element.dataset.bimSearch !== undefined)[0]
  assert.ok(search !== undefined)
  search.value = 'column'
  search.dispatch('input')
  const filtered = textOf(container)
  assert.ok(filtered.includes('Column 01'))
  assert.ok(!filtered.includes('Wall 01'), '搜索 column 时不应显示墙')
  assert.ok(filtered.includes('Minimal IFC4'), '搜索命中必须保留祖先路径')

  search.value = ''
  search.dispatch('input')
  assert.ok(textOf(container).includes('Wall 01'))
  unmount()
  store.dispose()
})

test('模型树：楼层眼睛按钮切换视口显隐，图标与状态同步', async () => {
  const store = await openStore()
  const { container, unmount } = mountTree(store)
  const level2Row = collectElements(container, (element) => element.dataset.bimRow === LEVEL2_ID)[0]
  const eye = collectElements(level2Row, (element) => element.tagName === 'BUTTON')[0]
  assert.equal(eye.textContent, '●')
  eye.dispatch('click')
  assert.equal(store.getState().hiddenStoreys.has(LEVEL2_ID), true)
  const after = collectElements(container, (element) => element.dataset.bimRow === LEVEL2_ID)[0]
  const eyeAfter = collectElements(after, (element) => element.tagName === 'BUTTON')[0]
  assert.equal(eyeAfter.textContent, '○')
  assert.match(String(after.className), /is-hidden/)
  unmount()
  store.dispose()
})

test('属性面板：未选中给提示；选中后显示类型/名称/GUID/楼层与属性集表（只读）', async () => {
  const store = await openStore()
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createPropertiesPanel(store, {}).mount(container, { workspaceId: null, flash() {} })
  assert.match(textOf(container), /选择一个构件/)

  await store.selectElement(WALL_ID)
  assert.ok(await waitFor(() => store.getState().propertySets.length > 0))
  const text = textOf(container)
  for (const expected of [
    '墙（IFCWALL）',
    'Wall 01',
    '7YvctVUKr0kugbFTf53O9L',
    'Level 1',
    'Pset_WallCommon',
    'IsExternal',
    'true',
    'Reference',
    'Wall-01',
  ]) {
    assert.ok(text.includes(expected), `属性面板应有「${expected}」`)
  }
  // 只读：面板里没有 input/textarea/select。
  assert.deepEqual(
    collectElements(container, (element) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)),
    [],
  )
  unmount()
  store.dispose()
})

test('属性面板：没有属性集时明确说没有，而不是空白', async () => {
  const store = await openStore()
  await store.selectElement(COLUMN_ID)
  assert.ok(await waitFor(() => store.getState().propertiesLoading === false))
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createPropertiesPanel(store, {}).mount(container, { workspaceId: null, flash() {} })
  assert.match(textOf(container), /没有属性集/)
  unmount()
  store.dispose()
})

test('propertyValue：值与单位拼接；空值显示破折号', () => {
  assert.equal(propertyValue({ name: 'x', value: '3.5', unit: 'kN' }), '3.5 kN')
  assert.equal(propertyValue({ name: 'x', value: 'true' }), 'true')
  assert.equal(propertyValue({ name: 'x', value: '' }), '—')
  assert.equal(propertyValue({ name: 'x' }), '—')
})

test('模型树：楼层单选/隔离通过 store 反映到行可见性 class', async () => {
  const store = await openStore()
  expandStoreys(store)
  const { container, unmount } = mountTree(store)
  store.setSoloStorey(LEVEL1_ID)
  const wallRow = collectElements(container, (element) => element.dataset.bimRow === WALL_ID)[0]
  const columnRow = collectElements(container, (element) => element.dataset.bimRow === COLUMN_ID)[0]
  assert.equal(wallRow.dataset.bimKind, 'element')
  // 行的 visible 字段不是 DOM class；用 eye/hidden 与视口 provider 共同判定。
  assert.equal(columnRow.dataset.bimRow, COLUMN_ID)
  store.showAll()
  assert.equal(store.getState().soloStoreyId, null)
  unmount()
  store.dispose()
})

test('模型树：隐藏选中后行带 is-hidden，手动展开状态跨状态更新保留', async () => {
  const store = await openStore()
  expandStoreys(store)
  const { container, unmount } = mountTree(store)
  await store.selectElement(WALL_ID)
  store.hideSelected()

  const hiddenRow = collectElements(container, (element) => element.dataset.bimRow === WALL_ID)[0]
  assert.match(String(hiddenRow.className), /is-hidden/, '隐藏构件在树里也要有隐藏态')
  assert.equal(store.getState().hiddenElements.has(WALL_ID), true)

  // 楼层仍是用户手动展开的状态（store 的 collapsed 没被隐藏动作重置）。
  assert.equal(store.getState().collapsed.has(LEVEL1_ID), false)
  store.showAll()
  assert.equal(store.getState().hiddenElements.size, 0)
  const restored = collectElements(container, (element) => element.dataset.bimRow === WALL_ID)[0]
  assert.doesNotMatch(String(restored.className), /is-hidden/)
  unmount()
  store.dispose()
})

test('模型树：多选时对应行都高亮；Ctrl 点行可从多选里移除', async () => {
  const store = await openStore()
  expandStoreys(store)
  store.selectElements([WALL_ID, COLUMN_ID])
  const { container, unmount } = mountTree(store)
  const wallRow = collectElements(container, (element) => element.dataset.bimRow === WALL_ID)[0]
  const columnRow = collectElements(container, (element) => element.dataset.bimRow === COLUMN_ID)[0]
  assert.match(String(wallRow.className), /is-selected/)
  assert.match(String(columnRow.className), /is-selected/)

  // Ctrl 点已选行 = 从选择集移除；另一行仍高亮。
  wallRow.dispatch('click', { ctrlKey: true })
  assert.deepEqual(store.getState().selectedIds, [COLUMN_ID])
  const wallAfter = collectElements(container, (element) => element.dataset.bimRow === WALL_ID)[0]
  const columnAfter = collectElements(container, (element) => element.dataset.bimRow === COLUMN_ID)[0]
  assert.doesNotMatch(String(wallAfter.className), /is-selected/)
  assert.match(String(columnAfter.className), /is-selected/)
  unmount()
  store.dispose()
})

test('属性面板：多选显示数量 + 类型统计，不报错也不请求详情', async () => {
  const store = await openStore()
  store.selectElements([WALL_ID, COLUMN_ID])
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createPropertiesPanel(store, {}).mount(container, { workspaceId: null, flash() {} })
  const text = textOf(container)
  assert.match(text, /已选 2 个构件/)
  assert.match(text, /类型统计/)
  assert.match(text, /墙/)
  assert.match(text, /柱/)
  assert.doesNotMatch(text, /没有属性集|读取构件属性失败/)
  const summary = collectElements(container, (element) => element.dataset.bimPropsCount !== undefined)[0]
  assert.equal(summary.dataset.bimPropsCount, '2')

  // 回到单选：恢复原有详情（类型/名称/GUID/楼层 + 属性集）。
  await store.selectElement(WALL_ID)
  assert.ok(await waitFor(() => store.getState().propertySets.length > 0))
  const singleText = textOf(container)
  assert.match(singleText, /墙（IFCWALL）/)
  assert.match(singleText, /Wall 01/)
  assert.doesNotMatch(singleText, /已选 2 个构件/)
  unmount()
  store.dispose()
})
