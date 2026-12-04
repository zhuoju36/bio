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
