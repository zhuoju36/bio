/**
 * store 的打开/选择/过滤/关闭语义单测（用假 `/api/ifc` 客户端）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBimStore } from './bim-store.js'
import {
  COLUMN_ID,
  LEVEL1_ID,
  LEVEL2_ID,
  WALL_GUID,
  WALL_ID,
  createFakeClient,
  waitFor,
} from './test-support.js'

async function openStore(overrides = {}) {
  const client = createFakeClient(overrides)
  const notifications = []
  const store = createBimStore({
    client,
    notify: (message, kind) => notifications.push({ message, kind }),
  })
  const opened = await store.openPath('/tmp/minimal-IFC4.ifc')
  assert.ok(opened !== null, '假客户端 openPath 应成功')
  assert.ok(await waitFor(() => store.getState().chunks.length > 0), '几何应从分页到达')
  return { client, store, notifications }
}

test('openPath：摘要/树/索引/几何分页都进入状态', () => {
  return (async () => {
    const { client, store } = await openStore()
    const state = store.getState()
    assert.equal(state.status, 'open')
    assert.equal(state.sessionId, 'ifc-test-session')
    assert.equal(state.summary.elementCount, 2)
    assert.equal(state.index.storeys.length, 2)
    assert.equal(state.chunks.length, 2)
    assert.equal(state.geometry.loading, false)
    assert.equal(state.geometry.generated, true)
    assert.equal(state.geometry.stats?.triangleCount, 2)
    assert.deepEqual(client.calls.openPath, ['/tmp/minimal-IFC4.ifc'])
    assert.deepEqual(client.calls.geometry, [{ offset: 0, limit: 512 }], '一页就取完，不该多请求')
    store.dispose()
  })()
})

test('selectElement：选中构件后拉属性；切换构件会替换属性集', () => {
  return (async () => {
    const { client, store } = await openStore()
    const selected = await store.selectElement(WALL_ID)
    assert.equal(selected.id, WALL_ID)
    // 属性异步到达。
    assert.ok(await waitFor(() => store.getState().propertySets.length > 0))
    assert.equal(store.getState().selectedId, WALL_ID)
    assert.equal(store.getState().propertySets[0].name, 'Pset_WallCommon')
    assert.deepEqual(client.calls.properties, [WALL_ID])

    await store.selectElement(COLUMN_ID)
    assert.ok(await waitFor(() => store.getState().propertiesLoading === false))
    assert.equal(store.getState().selectedId, COLUMN_ID)
    assert.deepEqual(store.getState().propertySets, [])
    // GUID 也能选（索引同时按 GUID 建表）。
    const byGuid = await store.selectElement(WALL_GUID)
    assert.equal(byGuid.id, WALL_ID)
    assert.equal(await store.selectElement('不存在'), null, '未知 id 不应改变选择')
    store.dispose()
  })()
})

test('楼层隐藏 / 单选 / 隔离 / 显示全部的可见性状态', () => {
  return (async () => {
    const { store } = await openStore()
    store.toggleStoreyHidden(LEVEL1_ID)
    assert.equal(store.getState().hiddenStoreys.has(LEVEL1_ID), true)
    store.toggleStoreyHidden(LEVEL1_ID)
    assert.equal(store.getState().hiddenStoreys.has(LEVEL1_ID), false)
    store.setStoreyHidden(LEVEL2_ID, true)
    assert.equal(store.getState().hiddenStoreys.has(LEVEL2_ID), true)

    store.setSoloStorey(LEVEL1_ID)
    assert.equal(store.getState().soloStoreyId, LEVEL1_ID)
    store.setSoloStorey('all')
    assert.equal(store.getState().soloStoreyId, null)

    await store.selectElement(WALL_ID)
    assert.equal(store.isolateSelected(), true)
    assert.equal(store.getState().isolatedId, WALL_ID)

    store.showAll()
    const state = store.getState()
    assert.equal(state.isolatedId, null)
    assert.equal(state.soloStoreyId, null)
    assert.equal(state.hiddenStoreys.size, 0)
    assert.equal(state.hiddenElements.size, 0)
    store.dispose()
  })()
})

test('打开后默认折叠到楼层；手动展开状态不会被几何/状态更新重置', () => {
  return (async () => {
    const { store } = await openStore()
    const collapsed = store.getState().collapsed
    assert.deepEqual([...collapsed].sort(), [LEVEL1_ID, LEVEL2_ID])

    store.toggleCollapsed(LEVEL1_ID)
    assert.equal(store.getState().collapsed.has(LEVEL1_ID), false)
    // 几何分页/选择都只递增 revision，不重建 collapsed。
    await store.selectElement(WALL_ID)
    store.showAll()
    assert.equal(store.getState().collapsed.has(LEVEL1_ID), false, '用户展开状态应保留')
    store.dispose()
  })()
})

test('隐藏选中：加入 hiddenElements；显示全部恢复；无选中时提示', () => {
  return (async () => {
    const { store, notifications } = await openStore()
    assert.equal(store.hideSelected(), false)
    assert.match(notifications.at(-1).message, /选择一个构件/)

    await store.selectElement(WALL_ID)
    assert.equal(store.hideSelected(), true)
    assert.equal(store.getState().hiddenElements.has(WALL_ID), true)
    assert.equal(store.getView().hiddenElements.has(WALL_ID), true)
    assert.equal(store.hideSelected(), false, '重复隐藏应是可感知的空操作')
    assert.match(notifications.at(-1).message, /显示全部/)

    store.showAll()
    assert.equal(store.getState().hiddenElements.size, 0)
    store.dispose()
  })()
})

test('缩放到选择：把选中 id 交给视口；没有选中/视口未挂载时提示', () => {
  return (async () => {
    const { store, notifications } = await openStore()
    assert.equal(store.fitSelected(), false)
    assert.match(notifications.at(-1).message, /选择一个构件/)

    await store.selectElement(WALL_ID)
    assert.equal(store.fitSelected(), false)
    assert.match(notifications.at(-1).message, /视口还没有挂载/)

    let fitted = null
    store.registerViewport({
      fitAll: () => true,
      fitElement: (id) => { fitted = id; return true },
    })
    assert.equal(store.fitSelected(), true)
    assert.equal(fitted, WALL_ID)
    store.dispose()
  })()
})

test('隔离但没有选中构件：不改变状态并提示', () => {
  return (async () => {
    const { store, notifications } = await openStore()
    assert.equal(store.isolateSelected(), false)
    assert.equal(store.getState().isolatedId, null)
    assert.match(notifications.at(-1).message, /选择一个构件/)
    store.dispose()
  })()
})

test('close：调用 close 接口并清空全部会话状态', () => {
  return (async () => {
    const { client, store } = await openStore()
    await store.close()
    assert.equal(client.calls.close, 1)
    const state = store.getState()
    assert.equal(state.status, 'idle')
    assert.equal(state.sessionId, null)
    assert.equal(state.tree, null)
    assert.equal(state.chunks.length, 0)
    assert.equal(state.selectedId, null)
    store.dispose()
  })()
})

test('打开失败（无旧会话）：状态 error，不抛到调用方', () => {
  return (async () => {
    const client = createFakeClient({
      async openPath() {
        const error = new Error('文件不是 STEP/ISO-10303-21')
        error.code = 'not-step-ifc'
        throw error
      },
    })
    const notifications = []
    const store = createBimStore({ client, notify: (message, kind) => notifications.push({ message, kind }) })
    const opened = await store.openPath('/tmp/bad.ifc')
    assert.equal(opened, null)
    assert.equal(store.getState().status, 'error')
    assert.equal(store.getState().error.code, 'not-step-ifc')
    assert.match(notifications.at(-1).message, /STEP/)
    store.dispose()
  })()
})

test('openBase64：来源 kind 为 bytes，名称透传', () => {
  return (async () => {
    const client = createFakeClient()
    const store = createBimStore({ client })
    const opened = await store.openBase64('AAAA', '拖进来.ifc')
    assert.ok(opened !== null)
    assert.equal(store.getState().source.kind, 'bytes')
    assert.equal(store.getState().source.name, '拖进来.ifc')
    assert.deepEqual(client.calls.openBase64, [{ base64: 'AAAA', name: '拖进来.ifc' }])
    store.dispose()
  })()
})

test('搜索/折叠状态只影响树行，不改会话', () => {
  return (async () => {
    const { store } = await openStore()
    store.setQuery('column')
    assert.equal(store.getState().query, 'column')
    store.toggleCollapsed('20')
    assert.equal(store.getState().collapsed.has('20'), true)
    store.setQuery('')
    assert.equal(store.getState().sessionId, 'ifc-test-session')
    store.dispose()
  })()
})

test('多选：replace/add/toggle 语义、去重、顺序稳定与主选中', () => {
  return (async () => {
    const { store } = await openStore()
    // replace：输入顺序就是选择顺序；主选中 = 最后一项。
    assert.deepEqual(store.selectElements([COLUMN_ID, WALL_ID]), [COLUMN_ID, WALL_ID])
    assert.deepEqual(store.getState().selectedIds, [COLUMN_ID, WALL_ID])
    assert.equal(store.getState().selectedId, WALL_ID, '主选中是最后加入的构件')
    assert.equal(store.getState().selectedElement.id, WALL_ID)
    assert.deepEqual(store.getState().selectedElements.map((element) => element.id), [COLUMN_ID, WALL_ID])

    // add：已在集合里的不重复追加，新 id 追加到末尾。
    assert.deepEqual(store.selectElements([WALL_ID, WALL_GUID], { mode: 'add' }), [COLUMN_ID, WALL_ID])
    // 未知 id 静默忽略，不影响已有选择。
    assert.deepEqual(store.selectElements(['不存在'], { mode: 'add' }), [COLUMN_ID, WALL_ID])

    // toggle：移除已选的，保留剩余项顺序；再次 toggle 追加到末尾。
    assert.deepEqual(store.selectElements([COLUMN_ID], { mode: 'toggle' }), [WALL_ID])
    assert.equal(store.getState().selectedId, WALL_ID, '移除主选中后主选中回退到剩余最后一项')
    assert.deepEqual(store.selectElements([COLUMN_ID], { mode: 'toggle' }), [WALL_ID, COLUMN_ID])
    assert.equal(store.getState().selectedId, COLUMN_ID)

    // 同一批输入里重复 id 只算一次（replace 去重但保留首次出现顺序）。
    assert.deepEqual(store.selectElements([COLUMN_ID, COLUMN_ID, WALL_ID]), [COLUMN_ID, WALL_ID])
    // 空 replace = 清空；空 add/toggle = 不变。
    assert.deepEqual(store.selectElements([], { mode: 'toggle' }), [COLUMN_ID, WALL_ID])
    assert.deepEqual(store.selectElements([], { mode: 'replace' }), [])
    assert.equal(store.getState().selectedId, null)
    store.dispose()
  })()
})

test('多选不拉单个构件的属性集；回到单选才请求', () => {
  return (async () => {
    const { client, store } = await openStore()
    store.selectElements([WALL_ID, COLUMN_ID])
    assert.equal(store.getState().propertiesLoading, false)
    assert.deepEqual(store.getState().propertySets, [])
    assert.deepEqual(client.calls.properties, [], '多选不应为某一个构件拉属性集')

    store.selectElements([WALL_ID])
    assert.equal(store.getState().propertiesLoading, true)
    assert.ok(await waitFor(() => store.getState().propertySets.length > 0))
    assert.deepEqual(client.calls.properties, [WALL_ID])
    assert.equal(store.getState().selectedElement.id, WALL_ID)

    // 单选后加选成多选：属性面板切到统计，迟到的单选详情不能覆盖它。
    store.selectElements([COLUMN_ID], { mode: 'add' })
    assert.equal(store.getState().propertySets.length, 0)
    assert.equal(store.getState().propertiesLoading, false)
    store.dispose()
  })()
})

test('clearSelection 清空多选与属性详情', () => {
  return (async () => {
    const { store } = await openStore()
    store.selectElements([WALL_ID, COLUMN_ID])
    store.clearSelection()
    const state = store.getState()
    assert.deepEqual(state.selectedIds, [])
    assert.equal(state.selectedId, null)
    assert.equal(state.selectedElement, null)
    assert.deepEqual(state.selectedElements, [])
    assert.equal(state.propertiesLoading, false)
    store.dispose()
  })()
})

test('隐藏选中：多选时隐藏整组；整组已隐藏时提示空操作', () => {
  return (async () => {
    const { store, notifications } = await openStore()
    store.selectElements([WALL_ID, COLUMN_ID])
    assert.equal(store.hideSelected(), true)
    assert.deepEqual([...store.getState().hiddenElements].sort(), [WALL_ID, COLUMN_ID].sort())
    assert.equal(store.hideSelected(), false)
    assert.match(notifications.at(-1).message, /显示全部/)
    store.showAll()
    assert.equal(store.getState().hiddenElements.size, 0)
    store.dispose()
  })()
})

test('selectElement：单选替换掉之前的多选', () => {
  return (async () => {
    const { store } = await openStore()
    store.selectElements([WALL_ID, COLUMN_ID])
    await store.selectElement(WALL_ID)
    assert.deepEqual(store.getState().selectedIds, [WALL_ID])
    assert.equal(store.getState().selectedId, WALL_ID)
    store.dispose()
  })()
})

test('全选：只选可见构件，尊重楼层隐藏/隔离/逐构件隐藏', () => {
  return (async () => {
    const { store } = await openStore()
    assert.equal(store.selectAllVisible(), 2)
    assert.deepEqual(store.getState().selectedIds, [WALL_ID, COLUMN_ID])

    // 楼层隐藏：L1 的墙不可见，全选只剩柱。
    store.setStoreyHidden(LEVEL1_ID, true)
    assert.equal(store.selectAllVisible(), 1)
    assert.deepEqual(store.getState().selectedIds, [COLUMN_ID])
    store.setStoreyHidden(LEVEL1_ID, false)

    // 隔离：只显示选中的墙。
    await store.selectElement(WALL_ID)
    store.isolateSelected()
    assert.equal(store.selectAllVisible(), 1)
    assert.deepEqual(store.getState().selectedIds, [WALL_ID])
    store.showAll()

    // 逐构件隐藏：隐藏柱后全选只剩墙。
    store.selectElements([COLUMN_ID])
    store.hideSelected()
    assert.equal(store.selectAllVisible(), 1)
    assert.deepEqual(store.getState().selectedIds, [WALL_ID])
    store.showAll()
    store.dispose()
  })()
})

test('反选：全选后反选为空；选中一半后反选为另一半；不可见构件不参与', () => {
  return (async () => {
    const { store } = await openStore()
    store.selectAllVisible()
    assert.equal(store.invertVisibleSelection(), 0)
    assert.deepEqual(store.getState().selectedIds, [])

    await store.selectElement(WALL_ID)
    assert.equal(store.invertVisibleSelection(), 1)
    assert.deepEqual(store.getState().selectedIds, [COLUMN_ID])

    // 楼层隐藏后反选只会在可见集合（柱）里做：柱已选 → 反选为空，
    // 不会把 L1 的墙"反选"回来。
    store.setStoreyHidden(LEVEL1_ID, true)
    assert.equal(store.invertVisibleSelection(), 0)
    assert.deepEqual(store.getState().selectedIds, [])
    store.dispose()
  })()
})

test('全选/反选：没有可见构件时返回 0，不改变选择集', () => {
  return (async () => {
    const { store } = await openStore()
    await store.selectElement(WALL_ID)
    store.setStoreyHidden(LEVEL1_ID, true)
    store.setStoreyHidden(LEVEL2_ID, true)
    assert.equal(store.selectAllVisible(), 0)
    assert.deepEqual(store.getState().selectedIds, [WALL_ID], '无可见构件时全选是空操作')
    assert.equal(store.invertVisibleSelection(), 0)
    assert.deepEqual(store.getState().selectedIds, [WALL_ID], '无可见构件时反选是空操作')
    store.dispose()
  })()
})

test('性能：3000 构件全选/反选 < 20 ms（只写 store，不碰几何）', () => {
  return (async () => {
    const COUNT = 3000
    const tree = {
      id: '1',
      kind: 'project',
      name: 'Big',
      type: 'IFCPROJECT',
      children: [
        {
          id: '10',
          kind: 'storey',
          name: 'L1',
          type: 'IFCBUILDINGSTOREY',
          children: Array.from({ length: COUNT }, (_unused, index) => ({
            id: String(1000 + index),
            kind: 'element',
            type: 'IFCWALL',
            name: `Wall ${index}`,
            children: [],
          })),
        },
      ],
    }
    const client = createFakeClient({
      async tree() {
        return { tree }
      },
      async geometry() {
        return { meta: { total: 0, pending: false, generated: true }, chunks: [] }
      },
    })
    const store = createBimStore({ client })
    await store.openPath('/tmp/big.ifc')
    assert.ok(await waitFor(() => store.getState().geometry.loading === false))
    assert.equal(store.getState().index.elementList.length, COUNT)

    // 预热一次 JIT/数组分配，再取 5 次中位数：测试文件是并行跑的，单次计时
    // 会被同机其它进程拖到 20 ms 以上，中位数才代表这段代码的真实成本。
    store.selectAllVisible()
    store.clearSelection()
    const selectSamples = []
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now()
      assert.equal(store.selectAllVisible(), COUNT)
      selectSamples.push(performance.now() - started)
      store.clearSelection()
    }
    selectSamples.sort((left, right) => left - right)
    const selectMs = selectSamples[2]
    assert.equal(store.getState().selectedIds.length, 0)

    // 反选对称性在 3000 规模下同样成立：全选后反选为空。
    store.selectAllVisible()
    const invertSamples = []
    for (let run = 0; run < 5; run += 1) {
      store.selectAllVisible()
      const started = performance.now()
      assert.equal(store.invertVisibleSelection(), 0)
      invertSamples.push(performance.now() - started)
    }
    invertSamples.sort((left, right) => left - right)
    const invertMs = invertSamples[2]
    assert.deepEqual(store.getState().selectedIds, [])
    assert.ok(selectMs < 20, `全选 3000 构件应 <20 ms，实测中位数 ${selectMs.toFixed(2)} ms`)
    assert.ok(invertMs < 20, `反选 3000 构件应 <20 ms，实测中位数 ${invertMs.toFixed(2)} ms`)
    store.dispose()
  })()
})
