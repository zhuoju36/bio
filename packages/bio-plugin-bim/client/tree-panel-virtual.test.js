/**
 * 模型树虚拟化的 DOM 级测试（假 DOM）：24k 级行数据只渲染一个窗口。
 *
 * 纯窗口计算在 `tree-window.test.js`；这里验证**多链接树**也真的把 DOM 行数
 * 压到常量级、滚动后首行正确、搜索后行数与窗口一致。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { collectElements, createStubDocument } from './dom-stub.js'
import { flattenLinkTrees } from '@building-in-one/bio-bim-view'
import { createProjectStore } from './project-store.js'
import { createModelTreePanel } from './tree-panel.js'
import { TREE_OVERSCAN, TREE_ROW_HEIGHT, computeTreeWindow } from './tree-window.js'
import { createFakeBimHost, largeTree, waitFor } from './test-support.js'

const LARGE_PATH = '/tmp/large.ifc'
const LARGE_ID = 'lnk-1'

async function openLargeStore(storeys = 20, perStorey = 50) {
  const tree = largeTree(storeys, perStorey)
  const host = createFakeBimHost()
  host.preset(
    LARGE_PATH,
    { displayName: '大型项目', discipline: 'arch' },
    {
      summary: {
        schema: 'IFC4',
        projectName: 'Large IFC',
        units: { length: 'm' },
        storeys: [],
        elementCount: storeys * perStorey,
      },
      tree,
      properties: () => [],
      // 虚拟化测试只需要树；不拉几何，避免给 1000+ 构件造三角化数据。
      chunks: [],
    },
  )
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient: host.projectClient,
  })
  await store.importLink(LARGE_PATH, { displayName: '大型项目', discipline: 'arch' })
  assert.ok(await waitFor(() => store.getState().links[0]?.tree !== null))
  assert.ok(await waitFor(() => store.getState().links[0]?.geometry.loading === false))
  return { store, tree, host }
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

/** 默认折叠到楼层；需要大量行滚动时先展开全部楼层。 */
function expandAllStoreys(store, linkId) {
  const link = store.getState().links.find((item) => item.id === linkId)
  for (const storey of link?.index?.storeys ?? []) store.setCollapsed(linkId, storey.id, false)
}

/** 当前树的期望行（与面板同一口径：链接根 + flattenTree）。 */
function expectedRows(store, tree, options = {}) {
  const link = store.getState().links[0]
  return flattenLinkTrees(
    [
      {
        id: link.id,
        displayName: link.displayName,
        path: link.path,
        discipline: link.discipline,
        visible: true,
        tree,
        index: link.index,
        collapsed: link.collapsed,
        hiddenStoreys: link.hiddenStoreys,
        hiddenElements: link.hiddenElements,
        soloStoreyId: null,
        isolatedId: null,
      },
    ],
    options,
  )
}

test('虚拟化：默认折叠到楼层，首屏总行数从 1000+ 降到 24；DOM 仍只画一个窗口', async () => {
  const { store, tree } = await openLargeStore(20, 50)
  const { container, unmount } = mountTree(store)
  const rows = rowsHost(container)
  const ids = renderedRowIds(container)
  const total = expectedRows(store, tree).length
  assert.equal(total, 24, '链接根 + 项目/场地/建筑 + 20 个楼层')
  assert.equal(rows.dataset.bimTotalRows, String(total))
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
  expandAllStoreys(store, LARGE_ID)
  const flatRows = expectedRows(store, tree)
  assert.ok(flatRows.length > 500, '展开后应回到 500+ 行')
  const { container, unmount } = mountTree(store)
  const rows = rowsHost(container)

  const targetScroll = TREE_ROW_HEIGHT * 300
  rows.scrollTop = targetScroll
  rows.dispatch('scroll')

  const expected = computeTreeWindow({
    scrollTop: targetScroll,
    viewportHeight: 320,
    rowHeight: TREE_ROW_HEIGHT,
    totalRows: flatRows.length,
    overscan: TREE_OVERSCAN,
  })
  const ids = renderedRowIds(container)
  assert.equal(ids.length, expected.end - expected.start)
  assert.equal(ids[0], flatRows[expected.start].id, '窗口首行应等于 start 行')
  assert.equal(ids.at(-1), flatRows[expected.end - 1].id, '窗口末行应等于 end - 1 行')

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
  assert.ok(Number(rows.dataset.bimTotalRows) < 12, '唯一命中 + 祖先路径行数应很小')
  const ids = renderedRowIds(container)
  assert.equal(ids.length, Number(rows.dataset.bimTotalRows), '小结果集全部渲染')
  assert.ok(container.textContent.includes('构件 151'))
  assert.ok(container.textContent.includes('Large IFC'), '搜索命中保留祖先')
  unmount()
  store.dispose()
})
