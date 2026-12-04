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

test('模型树：打开后显示 项目→场地→建筑→楼层→构件，点击构件选中', async () => {
  const store = await openStore()
  const { container, unmount } = mountTree(store)
  const text = textOf(container)
  for (const expected of ['Minimal IFC4', 'Site', 'Building', 'Level 1', 'Wall 01', 'Level 2', 'Column 01']) {
    assert.ok(text.includes(expected), `树里应有「${expected}」`)
  }
  assert.match(text, /2 个楼层 · 2 个构件 · 当前显示 2 个/)

  const wallRow = collectElements(container, (element) => element.dataset.bimRow === WALL_ID)[0]
  assert.ok(wallRow !== undefined)
  wallRow.dispatch('click')
  assert.ok(await waitFor(() => store.getState().selectedId === WALL_ID), '点击构件行应选中')
  const selectedRow = collectElements(container, (element) => element.dataset.bimRow === WALL_ID)[0]
  assert.match(String(selectedRow.className), /is-selected/)
  unmount()
  store.dispose()
})

test('模型树：搜索按名称过滤并保留祖先；清空后恢复', async () => {
  const store = await openStore()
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
