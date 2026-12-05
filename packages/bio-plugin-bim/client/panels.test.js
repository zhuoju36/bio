/**
 * 面板 DOM 测试（假 DOM）：多链接模型树 + 属性面板只读表。
 *
 * 夹具是 `test-support.js` 的双链接假宿主（建筑 / 结构，**节点 id 完全相同**），
 * 因此这些测试同时覆盖"两个链接的树/选择/隐藏不串台"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createProjectStore } from './project-store.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { propertyValue, createPropertiesPanel } from './properties-panel.js'
import { createModelTreePanel } from './tree-panel.js'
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
/** 宿主在预置记录里分配的链接 id（导入顺序）。 */
const ARCH_ID = 'lnk-1'
const STRUCT_ID = 'lnk-2'

function createStore() {
  const host = createFakeBimHostWithTwoLinks()
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient: host.projectClient,
  })
  return { host, store }
}

async function openOne() {
  const { store } = createStore()
  await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  assert.ok(await waitFor(() => {
    const link = store.getState().links[0]
    return link !== undefined && link.index !== null && link.geometry.loading === false
  }))
  return store
}

async function openTwo() {
  const { store } = createStore()
  await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  await store.importLink(STRUCT_PATH, { displayName: '结构', discipline: 'struct' })
  assert.ok(await waitFor(() =>
    store.getState().links.length === 2 &&
    store.getState().links.every((link) => link.index !== null && link.geometry.loading === false),
  ))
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

function mountProps(store) {
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createPropertiesPanel(store, {}).mount(container, { workspaceId: null, flash() {} })
  return { container, unmount }
}

/** 展开某链接的全部楼层（默认折叠下要看到构件行，需要先点楼层）。 */
function expandStoreys(store, linkId) {
  const link = store.getState().links.find((item) => item.id === linkId)
  for (const storey of link?.index?.storeys ?? []) store.setCollapsed(linkId, storey.id, false)
}

function rowOf(container, linkId, id) {
  return collectElements(
    container,
    (element) => element.dataset.bimRow === id && element.dataset.bimLink === linkId,
  )[0]
}

test('模型树：未导入链接时显示空态（没有单链接的路径输入）', () => {
  const { store } = createStore()
  const { container, unmount } = mountTree(store)
  assert.match(textOf(container), /还没有 IFC 链接/)
  assert.equal(
    collectElements(container, (element) => element.dataset.bimPath !== undefined).length,
    0,
    '导入走功能区「导入 IFC」，树里不再有单链接的路径输入',
  )
  unmount()
  assert.equal(container.childNodes.length, 0, '卸载必须移除面板 DOM')
  store.dispose()
})

test('模型树：顶层链接行（专业图标 + 路径 tooltip），默认展开到楼层、构件折叠', async () => {
  const store = await openOne()
  const { container, unmount } = mountTree(store)
  const text = textOf(container)
  for (const expected of ['建筑', 'Minimal IFC4', 'Site', 'Building', 'Level 1', 'Level 2']) {
    assert.ok(text.includes(expected), `树里应有「${expected}」`)
  }
  assert.ok(!text.includes('Wall 01'), '打开后构件默认折叠，不应出现在首屏')
  assert.doesNotMatch(text, /没有可显示的空间结构/, '有楼层行时不能同时显示空态')
  assert.match(text, /1 个链接 · 2 个楼层 · 2 个构件 · 当前显示 2 个/)

  const linkRow = collectElements(container, (element) => element.dataset.bimKind === 'link')[0]
  assert.ok(linkRow !== undefined, '顶层应有链接行')
  assert.equal(linkRow.dataset.bimLink, ARCH_ID)
  assert.equal(linkRow.title, `建筑\n${ARCH_PATH}`, '链接行 tooltip 带完整路径')
  assert.match(textOf(linkRow), /建/, '链接行带专业图标')

  // 点楼层展开后构件才出现（用户手动展开，状态来自子 store 的 collapsed）。
  rowOf(container, ARCH_ID, LEVEL1_ID).dispatch('click')
  assert.equal(
    store.getState().links.find((link) => link.id === ARCH_ID).collapsed.has(LEVEL1_ID),
    false,
  )
  const wallRow = rowOf(container, ARCH_ID, WALL_ID)
  assert.ok(wallRow !== undefined, '展开楼层后应出现构件行')
  wallRow.dispatch('click')
  assert.ok(await waitFor(() => store.getState().selection.primaryElementId === WALL_ID))
  assert.equal(store.getState().selection.primaryLinkId, ARCH_ID)
  assert.match(String(rowOf(container, ARCH_ID, WALL_ID).className), /is-selected/)
  unmount()
  store.dispose()
})

test('模型树：两个链接各一个根，节点 id 相同也不串台', async () => {
  const store = await openTwo()
  const { container, unmount } = mountTree(store)
  const linkRows = collectElements(container, (element) => element.dataset.bimKind === 'link')
  assert.equal(linkRows.length, 2)
  assert.deepEqual(linkRows.map((row) => row.dataset.bimLink), [ARCH_ID, STRUCT_ID])
  assert.match(textOf(linkRows[0]), /建筑/)
  assert.match(textOf(linkRows[1]), /结构/)
  // 两个结构链接都有 Level 1/2 行（id 相同，但 data-bim-link 区分）。
  const levelRows = collectElements(
    container,
    (element) => element.dataset.bimKind === 'storey' && element.dataset.bimRow === LEVEL1_ID,
  )
  assert.equal(levelRows.length, 2)
  expandStoreys(store, ARCH_ID)
  expandStoreys(store, STRUCT_ID)
  const wallRows = collectElements(
    container,
    (element) => element.dataset.bimKind === 'element' && element.dataset.bimRow === WALL_ID,
  )
  assert.equal(wallRows.length, 2, '两个链接的 40 号构件各占一行')
  assert.ok(wallRows.some((row) => textOf(row).includes('Wall 01')))
  assert.ok(wallRows.some((row) => textOf(row).includes('Wall B')))
  unmount()
  store.dispose()
})

test('模型树：搜索按名称过滤并保留祖先；跨链接都生效', async () => {
  const store = await openTwo()
  expandStoreys(store, ARCH_ID)
  expandStoreys(store, STRUCT_ID)
  const { container, unmount } = mountTree(store)
  const search = collectElements(container, (element) => element.dataset.bimSearch !== undefined)[0]
  search.value = 'column'
  search.dispatch('input')
  const filtered = textOf(container)
  assert.ok(filtered.includes('Column 01'))
  assert.ok(filtered.includes('Column B'), '搜索跨链接')
  assert.ok(!filtered.includes('Wall 01'), '搜索 column 时不应显示墙')
  assert.ok(filtered.includes('建筑'), '搜索命中必须保留祖先路径（链接行）')
  search.value = ''
  search.dispatch('input')
  assert.ok(textOf(container).includes('Wall 01'))
  unmount()
  store.dispose()
})

test('模型树：楼层眼睛按钮只切换该链接的楼层显隐', async () => {
  const store = await openTwo()
  const { container, unmount } = mountTree(store)
  const level2Rows = collectElements(
    container,
    (element) => element.dataset.bimRow === LEVEL2_ID && element.dataset.bimKind === 'storey',
  )
  const archRow = level2Rows.find((row) => row.dataset.bimLink === ARCH_ID)
  const eye = collectElements(archRow, (element) => element.tagName === 'BUTTON')[0]
  assert.equal(eye.textContent, '●')
  eye.dispatch('click')
  const arch = () => store.getState().links.find((link) => link.id === ARCH_ID)
  const struct = () => store.getState().links.find((link) => link.id === STRUCT_ID)
  assert.equal(arch().hiddenStoreys.has(LEVEL2_ID), true)
  assert.equal(struct().hiddenStoreys.has(LEVEL2_ID), false, '另一个链接不受影响')
  const afterRows = collectElements(
    container,
    (element) => element.dataset.bimRow === LEVEL2_ID && element.dataset.bimLink === ARCH_ID,
  )
  assert.match(String(afterRows[0].className), /is-hidden/)
  const eyeAfter = collectElements(afterRows[0], (element) => element.tagName === 'BUTTON')[0]
  assert.equal(eyeAfter.textContent, '○')
  unmount()
  store.dispose()
})

test('模型树：链接根的眼睛切换链接级显隐（不卸载链接）', async () => {
  const store = await openTwo()
  const { container, unmount } = mountTree(store)
  const structRow = collectElements(
    container,
    (element) => element.dataset.bimKind === 'link' && element.dataset.bimLink === STRUCT_ID,
  )[0]
  const eye = collectElements(structRow, (element) => element.tagName === 'BUTTON')[0]
  eye.dispatch('click')
  assert.equal(store.linkVisible(STRUCT_ID), false)
  assert.equal(store.getState().links.length, 2, '链接仍在项目里')
  const after = collectElements(
    container,
    (element) => element.dataset.bimKind === 'link' && element.dataset.bimLink === STRUCT_ID,
  )[0]
  assert.match(String(after.className), /is-hidden/)
  unmount()
  store.dispose()
})

test('属性面板：未选中给提示；选中后显示链接/类型/名称/GUID/楼层与属性集表（只读）', async () => {
  const store = await openOne()
  const { container, unmount } = mountProps(store)
  assert.match(textOf(container), /选择一个构件/)

  await store.selectElement(ARCH_ID, WALL_ID)
  assert.ok(await waitFor(() => {
    const link = store.getState().links.find((item) => item.id === ARCH_ID)
    return link !== undefined && link.propertySets.length > 0
  }))
  const text = textOf(container)
  for (const expected of [
    '建筑（建筑）',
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

test('属性面板：同一个 expressID 在两个链接里显示各自的链接与属性集', async () => {
  const store = await openTwo()
  const { container, unmount } = mountProps(store)
  await store.selectElement(ARCH_ID, WALL_ID)
  assert.ok(await waitFor(() => {
    const link = store.getState().links.find((item) => item.id === ARCH_ID)
    return link?.propertySets?.length > 0
  }))
  assert.match(textOf(container), /建筑（建筑）/)
  assert.match(textOf(container), /Wall 01/)
  assert.match(textOf(container), /Pset_WallCommon/)

  await store.selectElement(STRUCT_ID, WALL_ID)
  assert.ok(await waitFor(() => {
    const link = store.getState().links.find((item) => item.id === STRUCT_ID)
    return link?.propertySets?.length > 0
  }))
  const text = textOf(container)
  assert.match(text, /结构（结构）/)
  assert.match(text, /Wall B/)
  assert.match(text, /Pset_Structure/)
  assert.doesNotMatch(text, /Pset_WallCommon/)
  unmount()
  store.dispose()
})

test('属性面板：没有属性集时明确说没有，而不是空白', async () => {
  const store = await openOne()
  await store.selectElement(ARCH_ID, COLUMN_ID)
  assert.ok(await waitFor(() => {
    const link = store.getState().links.find((item) => item.id === ARCH_ID)
    return link !== undefined && link.propertiesLoading === false
  }))
  const { container, unmount } = mountProps(store)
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

test('模型树：隐藏选中后行带 is-hidden，手动展开状态跨状态更新保留', async () => {
  const store = await openOne()
  expandStoreys(store, ARCH_ID)
  const { container, unmount } = mountTree(store)
  await store.selectElement(ARCH_ID, WALL_ID)
  store.hideSelected()

  const hiddenRow = rowOf(container, ARCH_ID, WALL_ID)
  assert.match(String(hiddenRow.className), /is-hidden/, '隐藏构件在树里也要有隐藏态')
  assert.equal(
    store.getState().links.find((link) => link.id === ARCH_ID).hiddenElements.has(WALL_ID),
    true,
  )

  // 楼层仍是用户手动展开的状态（子 store 的 collapsed 没被隐藏动作重置）。
  assert.equal(
    store.getState().links.find((link) => link.id === ARCH_ID).collapsed.has(LEVEL1_ID),
    false,
  )
  store.showAll()
  assert.equal(
    store.getState().links.find((link) => link.id === ARCH_ID).hiddenElements.size,
    0,
  )
  assert.doesNotMatch(String(rowOf(container, ARCH_ID, WALL_ID).className), /is-hidden/)
  unmount()
  store.dispose()
})

test('模型树：多选时对应行都高亮；Ctrl 点行可从多选里移除', async () => {
  const store = await openOne()
  expandStoreys(store, ARCH_ID)
  store.selectElements([
    { linkId: ARCH_ID, elementId: WALL_ID },
    { linkId: ARCH_ID, elementId: COLUMN_ID },
  ])
  const { container, unmount } = mountTree(store)
  assert.match(String(rowOf(container, ARCH_ID, WALL_ID).className), /is-selected/)
  assert.match(String(rowOf(container, ARCH_ID, COLUMN_ID).className), /is-selected/)

  // Ctrl 点已选行 = 从选择集移除；另一行仍高亮。
  rowOf(container, ARCH_ID, WALL_ID).dispatch('click', { ctrlKey: true })
  assert.deepEqual(store.getSelection().entries.map((entry) => entry.elementId), [COLUMN_ID])
  assert.doesNotMatch(String(rowOf(container, ARCH_ID, WALL_ID).className), /is-selected/)
  assert.match(String(rowOf(container, ARCH_ID, COLUMN_ID).className), /is-selected/)
  unmount()
  store.dispose()
})

test('属性面板：多选显示数量 + 类型统计（跨链接），不报错也不请求详情', async () => {
  const store = await openTwo()
  store.selectElements([
    { linkId: ARCH_ID, elementId: WALL_ID },
    { linkId: STRUCT_ID, elementId: WALL_ID },
  ])
  const { container, unmount } = mountProps(store)
  const text = textOf(container)
  assert.match(text, /已选 2 个构件/)
  assert.match(text, /来自 2 个链接/)
  assert.match(text, /类型统计/)
  assert.match(text, /墙/)
  assert.doesNotMatch(text, /没有属性集|读取构件属性失败/)
  const summary = collectElements(container, (element) => element.dataset.bimPropsCount !== undefined)[0]
  assert.equal(summary.dataset.bimPropsCount, '2')

  // 回到单选：恢复原有详情（链接/类型/名称/GUID/楼层 + 属性集）。
  await store.selectElement(ARCH_ID, WALL_ID)
  assert.ok(await waitFor(() => {
    const link = store.getState().links.find((item) => item.id === ARCH_ID)
    return link?.propertySets?.length > 0
  }))
  const singleText = textOf(container)
  assert.match(singleText, /墙（IFCWALL）/)
  assert.match(singleText, /Wall 01/)
  assert.doesNotMatch(singleText, /已选 2 个构件/)
  unmount()
  store.dispose()
})
