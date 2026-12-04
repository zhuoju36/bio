/**
 * 模型树虚拟化的 DOM 级测试（假 DOM）：24k 级行数据只渲染一个窗口。
 *
 * 纯窗口计算在 `tree-window.test.js`；这里验证面板真的把 DOM 行数压到
 * 常量级、滚动后首行正确、搜索后行数与窗口一致。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBimStore } from './bim-store.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { buildSpatialIndex, flattenTree } from './logic.js'
import { createModelTreePanel } from './tree-panel.js'
import { TREE_OVERSCAN, TREE_ROW_HEIGHT, computeTreeWindow } from './tree-window.js'
import { createFakeClient, largeTree, waitFor } from './test-support.js'

async function openLargeStore(storeys = 20, perStorey = 50) {
  const tree = largeTree(storeys, perStorey)
  const client = createFakeClient({
    async tree() {
      return { tree }
    },
  })
  const store = createBimStore({ client })
  await store.openPath('/tmp/large.ifc')
  assert.ok(await waitFor(() => store.getState().tree !== null))
  return { store, tree }
}

function mountTree(store) {
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createModelTreePanel(store, {}).mount(container, { workspaceId: null, flash() {} })
  return { container, unmount }
}

function rowsHost(container) {
  return collectElements(container, (element) => element.dataset.bimRows !== undefined)[0]
}

function renderedRowIds(container) {
  return collectElements(container, (element) => element.dataset.bimRow !== undefined)
    .map((element) => element.dataset.bimRow)
}

/** 默认折叠下只显示楼层；需要大量行滚动时先由测试显式展开。 */
function expandAllStoreys(store) {
  for (const storey of store.getState().index?.storeys ?? []) store.setCollapsed(storey.id, false)
}

test('虚拟化：默认折叠到楼层，首屏总行数从 1000+ 降到 23；DOM 仍只画一个窗口', async () => {
  const { store, tree } = await openLargeStore(20, 50)
  const { container, unmount } = mountTree(store)
  const rows = rowsHost(container)
  const ids = renderedRowIds(container)
  const collapsed = store.getState().collapsed
  const expectedRows = flattenTree(tree, buildSpatialIndex(tree), { collapsed }).length
  assert.equal(expectedRows, 23, '项目/场地/建筑 + 20 个楼层')
  assert.equal(rows.dataset.bimTotalRows, String(expectedRows))
  assert.ok(ids.length > 0)
  assert.ok(ids.length <= 60, `假 DOM 320px 视口 + overscan 应只渲染约 30 行，实际 ${ids.length}`)

  const onlyWindow = collectElements(container, (element) =>
    element.dataset.bimRow !== undefined && Number(element.style['top'].replace('px', '')) < 0,
  )
  assert.deepEqual(onlyWindow, [], '行 top 不应为负')
  unmount()
  store.dispose()
})

test('虚拟化：滚动后窗口跟随 scrollTop，首行/末行按内容坐标定位', async () => {
  const { store, tree } = await openLargeStore(10, 50)
  // 滚动测试需要足够多的行：显式展开全部楼层（默认是折叠到楼层的）。
  expandAllStoreys(store)
  const index = store.getState().index
  const flat = flattenTree(tree, index, { collapsed: store.getState().collapsed })
  assert.ok(flat.length > 500, '展开后应回到 500+ 行')
  const { container, unmount } = mountTree(store)
  const rows = rowsHost(container)

  const targetScroll = TREE_ROW_HEIGHT * 300
  rows.scrollTop = targetScroll
  rows.dispatch('scroll')

  const expected = computeTreeWindow({
    scrollTop: targetScroll,
    viewportHeight: 320,
    rowHeight: TREE_ROW_HEIGHT,
    totalRows: flat.length,
    overscan: TREE_OVERSCAN,
  })
  const ids = renderedRowIds(container)
  assert.equal(ids.length, expected.end - expected.start)
  assert.equal(ids[0], flat[expected.start].id, '窗口首行应等于 start 行')
  assert.equal(ids.at(-1), flat[expected.end - 1].id, '窗口末行应等于 end - 1 行')

  const firstRow = collectElements(container, (element) => element.dataset.bimRow === ids[0])[0]
  assert.equal(firstRow.style.top, `${expected.start * TREE_ROW_HEIGHT}px`)
  unmount()
  store.dispose()
})

test('虚拟化：搜索后行数收窄，DOM 只画命中路径且祖先保留', async () => {
  const { store } = await openLargeStore(10, 50)
  const { container, unmount } = mountTree(store)
  const search = collectElements(container, (element) => element.dataset.bimSearch !== undefined)[0]
  search.value = '构件 151'
  search.dispatch('input')

  const rows = rowsHost(container)
  assert.ok(Number(rows.dataset.bimTotalRows) < 10, '唯一命中 + 祖先路径行数应很小')
  const ids = renderedRowIds(container)
  assert.equal(ids.length, Number(rows.dataset.bimTotalRows), '小结果集全部渲染')
  assert.ok(container.textContent.includes('构件 151'))
  assert.ok(container.textContent.includes('Large IFC'), '搜索命中保留祖先')
  unmount()
  store.dispose()
})
