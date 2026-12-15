/**
 * store 的打开/选择/过滤/关闭语义单测（用假 `/api/ifc` 客户端）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MAX_PROPERTY_COLOR_ELEMENTS,
  PROPERTY_VALUES_PAGE_LIMIT,
  createBimStore,
} from './bim-store.js'
import {
  PROPERTY_CONFLICT_COLOR,
  PROPERTY_UNSET_COLOR,
  colorForPropertyValue,
} from '@building-in-one/bio-bim-view'
import {
  COLUMN_ID,
  LEVEL1_ID,
  LEVEL2_ID,
  WALL_GUID,
  WALL_ID,
  createFakeClient,
  linkRecord,
  waitFor,
} from './test-support.js'

async function openStore(overrides = {}) {
  const client = createFakeClient(overrides)
  const notifications = []
  const store = createBimStore({
    client,
    notify: (message, kind) => notifications.push({ message, kind }),
  })
  const opened = await store.attach(linkRecord())
  assert.ok(opened !== null, '假客户端应能读到链接的树')
  assert.ok(await waitFor(() => store.getState().chunks.length > 0), '几何应从分页到达')
  return { client, store, notifications }
}

test('attach：摘要/树/索引/几何分页都进入状态', () => {
  return (async () => {
    const { client, store } = await openStore()
    const state = store.getState()
    assert.equal(state.status, 'open')
    assert.equal(state.linkId, 'lnk-1')
    assert.equal(state.source.kind, 'link')
    assert.equal(state.summary.elementCount, 2)
    assert.equal(state.index.storeys.length, 2)
    assert.equal(state.chunks.length, 2)
    assert.equal(state.geometry.loading, false)
    assert.equal(state.geometry.generated, true)
    assert.equal(state.geometry.stats?.triangleCount, 2)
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

test('隔离但没有选中构件：不改变状态并提示', () => {
  return (async () => {
    const { store, notifications } = await openStore()
    assert.equal(store.isolateSelected(), false)
    assert.equal(store.getState().isolatedId, null)
    assert.match(notifications.at(-1).message, /选择一个构件/)
    store.dispose()
  })()
})

test('detach：丢弃本地会话状态（宿主会话由项目 store 的 DELETE 关闭）', () => {
  return (async () => {
    const { store } = await openStore()
    store.detach()
    const state = store.getState()
    assert.equal(state.status, 'idle')
    assert.equal(state.linkId, null)
    assert.equal(state.tree, null)
    assert.equal(state.chunks.length, 0)
    assert.equal(state.selectedId, null)
    store.dispose()
  })()
})

test('树读取失败：状态 error，不抛到调用方', () => {
  return (async () => {
    const client = createFakeClient({
      async tree() {
        const error = new Error('文件不是 STEP/ISO-10303-21')
        error.code = 'not-step-ifc'
        throw error
      },
    })
    const notifications = []
    const store = createBimStore({ client, notify: (message, kind) => notifications.push({ message, kind }) })
    const opened = await store.attach(linkRecord({ path: '/tmp/bad.ifc' }))
    assert.equal(opened, null)
    assert.equal(store.getState().status, 'error')
    assert.equal(store.getState().error.code, 'not-step-ifc')
    assert.match(notifications.at(-1).message, /STEP/)
    store.dispose()
  })()
})

test('折叠状态只影响树行，不改会话', () => {
  return (async () => {
    const { store } = await openStore()
    store.toggleCollapsed('20')
    assert.equal(store.getState().collapsed.has('20'), true)
    store.setCollapsed('20', true)
    assert.equal(store.getState().collapsed.has('20'), true)
    assert.equal(store.getState().linkId, 'lnk-1')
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
    await store.attach(linkRecord({ path: '/tmp/big.ifc' }))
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

test('按属性着色：目录只读一次并缓存；应用后颜色映射按值确定；清除恢复类型态', async () => {
  const { client, store } = await openStore()
  const catalog = await store.loadPropertyCatalog()
  assert.equal(client.calls.propertyCatalog.length, 1, '目录只请求一次')
  assert.equal(catalog.totalElements, 2)
  assert.deepEqual(
    catalog.entries.find(
      (entry) => entry.propertySet === 'Pset_WallCommon' && entry.propertyName === 'IsExternal',
    ),
    { propertySet: 'Pset_WallCommon', propertyName: 'IsExternal', elementCount: 1 },
  )
  assert.equal(await store.loadPropertyCatalog(), catalog, '再次读取走会话缓存')
  assert.equal(client.calls.propertyCatalog.length, 1)

  const result = await store.applyPropertyColor({
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.counts, { total: 2, value: 1, missing: 1, empty: 0, conflict: 0 })
  const mode = store.getState().colorByProperty
  assert.equal(mode.propertySet, 'Pset_WallCommon')
  assert.equal(mode.propertyName, 'IsExternal')
  assert.deepEqual(mode.colors.get(WALL_ID), colorForPropertyValue('true'))
  assert.deepEqual(mode.colors.get(COLUMN_ID), PROPERTY_UNSET_COLOR, '缺属性的构件用中性色')
  assert.equal(store.getState().colorByPropertyLoading, false)
  assert.deepEqual(
    client.calls.propertyValues,
    [{ offset: 0, limit: PROPERTY_VALUES_PAGE_LIMIT, propertySet: 'Pset_WallCommon', propertyName: 'IsExternal' }],
    '只按一页读取，不逐构件请求 properties',
  )
  assert.deepEqual(client.calls.properties, [], '按属性着色不触发逐构件属性请求')

  // 非法规则明确失败，且保留上一次成功着色。
  const invalid = await store.applyPropertyColor({ propertySet: 'Pset_WallCommon', propertyName: '' })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.error.code, 'property-color-rule-invalid')
  assert.equal(store.getState().colorByProperty, mode)

  assert.equal(store.clearPropertyColor(), true)
  assert.equal(store.getState().colorByProperty, null)
  assert.equal(store.getState().colorByPropertyError, null)
  assert.equal(store.clearPropertyColor(), false, '没有规则时清除是空操作')
  store.dispose()
})

test('按属性着色：同值合并、空值/缺失/值不唯一分别计数且颜色不同', async () => {
  const entries = [
    { elementId: '40', values: ['A', 'A'] },
    { elementId: '41', values: [''] },
    { elementId: '42', values: [] },
    { elementId: '43', values: ['A', 'B'] },
  ]
  const { store } = await openStore({
    async propertyValues(options) {
      return {
        total: entries.length,
        offset: options.offset,
        limit: options.limit,
        entries: options.offset === 0 ? entries : [],
        elapsedMs: 1,
        indexReady: true,
      }
    },
  })
  const result = await store.applyPropertyColor({ propertySet: 'P', propertyName: 'N' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.counts, { total: 4, value: 1, missing: 1, empty: 1, conflict: 1 })
  const mode = store.getState().colorByProperty
  assert.deepEqual(mode.colors.get('40'), colorForPropertyValue('A'), '重复同值仍算一个确定值')
  assert.deepEqual(mode.colors.get('41'), PROPERTY_UNSET_COLOR, '空值用未着色中性色')
  assert.deepEqual(mode.colors.get('42'), PROPERTY_UNSET_COLOR, '缺失用未着色中性色')
  assert.deepEqual(mode.colors.get('43'), PROPERTY_CONFLICT_COLOR, '值不唯一用警示色')
  store.dispose()
})

test('按属性着色：属性值按页顺序读取，翻完 total 即停（请求边界明确）', async () => {
  const total = 1_200
  const calls = []
  const { store } = await openStore({
    async propertyValues(options) {
      calls.push({ offset: options.offset, limit: options.limit })
      const entries = []
      for (let index = options.offset; index < Math.min(total, options.offset + options.limit); index += 1) {
        entries.push({ elementId: `e-${index}`, values: ['A'] })
      }
      return {
        total,
        offset: options.offset,
        limit: options.limit,
        entries,
        elapsedMs: 1,
        indexReady: true,
      }
    },
  })
  const result = await store.applyPropertyColor({ propertySet: 'P', propertyName: 'N' })
  assert.equal(result.ok, true)
  assert.deepEqual(calls, [
    { offset: 0, limit: PROPERTY_VALUES_PAGE_LIMIT },
    { offset: PROPERTY_VALUES_PAGE_LIMIT, limit: PROPERTY_VALUES_PAGE_LIMIT },
    { offset: PROPERTY_VALUES_PAGE_LIMIT * 2, limit: PROPERTY_VALUES_PAGE_LIMIT },
  ])
  assert.equal(result.counts.total, total)
  assert.equal(result.counts.value, total)
  assert.equal(store.getState().colorByProperty.colors.size, total)
  store.dispose()
})

test('按属性着色：超过构件上限直接拒绝（有目录时连第一页都不发）', async () => {
  let valuesCalls = 0
  const { store } = await openStore({
    async propertyCatalog() {
      return {
        entries: [{ propertySet: 'P', propertyName: 'N', elementCount: 1 }],
        totalElements: MAX_PROPERTY_COLOR_ELEMENTS + 1,
        elapsedMs: 1,
        indexReady: true,
      }
    },
    async propertyValues() {
      valuesCalls += 1
      return { total: 0, offset: 0, limit: 1, entries: [], elapsedMs: 1, indexReady: true }
    },
  })
  await store.loadPropertyCatalog()
  const result = await store.applyPropertyColor({ propertySet: 'P', propertyName: 'N' })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'property-colors-too-many-elements')
  assert.equal(valuesCalls, 0)
  assert.equal(store.getState().colorByProperty, null)
  assert.equal(store.getState().colorByPropertyError.code, 'property-colors-too-many-elements')
  store.dispose()

  // 没先读目录时，第一页拿到 total 后也必须停，不能继续翻页。
  let deepCalls = 0
  const second = await openStore({
    async propertyValues() {
      deepCalls += 1
      return {
        total: MAX_PROPERTY_COLOR_ELEMENTS + 1,
        offset: 0,
        limit: PROPERTY_VALUES_PAGE_LIMIT,
        entries: [],
        elapsedMs: 1,
        indexReady: true,
      }
    },
  })
  const capped = await second.store.applyPropertyColor({ propertySet: 'P', propertyName: 'N' })
  assert.equal(capped.ok, false)
  assert.equal(capped.error.code, 'property-colors-too-many-elements')
  assert.equal(deepCalls, 1, '超过上限后不再继续翻页')
  second.store.dispose()
})

test('按属性着色：清除会取消在途属性值请求，迟到响应不得写回状态', async () => {
  let resolvePage = null
  const { store } = await openStore({
    propertyValues() {
      return new Promise((resolve) => {
        resolvePage = resolve
      })
    },
  })
  const pending = store.applyPropertyColor({ propertySet: 'P', propertyName: 'N' })
  assert.ok(await waitFor(() => typeof resolvePage === 'function'), '应发出第一页请求')
  assert.equal(store.getState().colorByPropertyLoading, true)
  assert.equal(store.clearPropertyColor(), true)
  resolvePage({
    total: 1,
    offset: 0,
    limit: PROPERTY_VALUES_PAGE_LIMIT,
    entries: [{ elementId: WALL_ID, values: ['A'] }],
    elapsedMs: 1,
    indexReady: true,
  })
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'cancelled')
  assert.equal(store.getState().colorByProperty, null)
  assert.equal(store.getState().colorByPropertyLoading, false)
  store.dispose()
})
