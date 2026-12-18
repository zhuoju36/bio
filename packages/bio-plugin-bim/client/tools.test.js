/**
 * `bim.*` 只读 AI 工具（ADR-0058 M3）测试。
 *
 * 用真实 `createProjectStore` + `test-support.js` 的假 `/api/ifc` 宿主跑生产
 * 工具实现，钉住：
 *  - plugin.apply 通过 `api.tools.register` 注册恰好五条工具，全为 impact=read；
 *  - list/get/isolate/color/measure 的成功、参数错误、无项目/无链接/未知链接/
 *    无匹配/分页/多链接不串台/测量精度等边界；
 *  - 只读工具不写 IFC、不调用保存、不改变选择，属性查询不改当前选择。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, { BIM_GLOBAL_KEY, BIM_PANEL_IDS } from './index.js'
import { CLASH_PANEL_ID } from './clash-panel.js'
import { createProjectStore } from './project-store.js'
import {
  BIM_LIST_MAX_LIMIT,
  BIM_TOOL_NAMES,
  createBimClientTools,
} from './tools.js'
import {
  COLUMN_ID,
  LEVEL1_ID,
  LEVEL2_ID,
  WALL_GUID,
  WALL_ID,
  createFakeBimHost,
  createFakeBimHostWithTwoLinks,
  sampleProperties,
  sampleSummary,
  sampleTree,
  waitFor,
} from './test-support.js'

const ARCH_PATH = '/tmp/建筑.ifc'
const STRUCT_PATH = '/tmp/结构.ifc'
const ONE_PATH = '/tmp/minimal.ifc'

async function waitReady(store, count) {
  assert.ok(
    await waitFor(() => {
      const links = store.getState().links
      return (
        links.length === count &&
        links.every(
          (link) =>
            link.index !== null &&
            link.status === 'open' &&
            link.geometry?.loading === false,
        )
      )
    }),
    `链接应在超时前读完树与几何（期望 ${count} 条）`,
  )
}

function toolsFor(store) {
  const tools = createBimClientTools({ store })
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  return {
    tools,
    byName,
    call: (name, args) => {
      const tool = byName.get(name)
      assert.ok(tool !== undefined, `没有注册工具 ${name}`)
      return tool.handler(args ?? {})
    },
  }
}

async function openOne() {
  const host = createFakeBimHost()
  host.preset(ONE_PATH, { displayName: '建筑', discipline: 'arch' })
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient: host.projectClient,
  })
  await store.importLink(ONE_PATH, { displayName: '建筑', discipline: 'arch' })
  await waitReady(store, 1)
  return { host, store }
}

async function openTwo() {
  const host = createFakeBimHostWithTwoLinks()
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient: host.projectClient,
  })
  await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  await store.importLink(STRUCT_PATH, { displayName: '结构', discipline: 'struct' })
  await waitReady(store, 2)
  return { host, store }
}

async function openEmpty() {
  const host = createFakeBimHost()
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient: host.projectClient,
  })
  return { host, store }
}

/** 一个位置明确的 chunk：两个对角顶点 + 第三个顶点即可确定其 AABB。 */
function boxChunk(elementId, min, max) {
  return {
    elementId,
    positions: new Float32Array([
      min[0], min[1], min[2],
      max[0], max[1], max[2],
      max[0], min[1], max[2],
    ]),
    indices: new Uint32Array([0, 1, 2]),
    color: null,
  }
}

/** 带指定几何 chunk 的单链接样本（列表/属性仍用 sampleTree 的墙+柱）。 */
async function openOneWithChunks(chunks) {
  const host = createFakeBimHost()
  host.preset(
    ONE_PATH,
    { displayName: '建筑', discipline: 'arch' },
    {
      summary: sampleSummary(),
      tree: sampleTree(),
      properties: (id) => sampleProperties(id),
      chunks,
    },
  )
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient: host.projectClient,
  })
  await store.importLink(ONE_PATH, { displayName: '建筑', discipline: 'arch' })
  await waitReady(store, 1)
  return { host, store }
}

async function openTwoWithChunks(archChunks, structChunks) {
  const host = createFakeBimHost()
  host.preset(
    ARCH_PATH,
    { displayName: '建筑', discipline: 'arch' },
    {
      summary: sampleSummary(),
      tree: sampleTree(),
      properties: (id) => sampleProperties(id),
      chunks: archChunks,
    },
  )
  host.preset(
    STRUCT_PATH,
    { displayName: '结构', discipline: 'struct' },
    {
      summary: sampleSummary(),
      tree: sampleTree(),
      properties: (id) => sampleProperties(id),
      chunks: structChunks,
    },
  )
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient: host.projectClient,
  })
  await store.importLink(ARCH_PATH, { displayName: '建筑', discipline: 'arch' })
  await store.importLink(STRUCT_PATH, { displayName: '结构', discipline: 'struct' })
  await waitReady(store, 2)
  return { host, store }
}

const WALL_BOX = { min: [0, 0, 0], max: [2, 1, 1] }
const COLUMN_BOX = { min: [5, 0, 0], max: [6, 1, 1] }

/* ───────────────────────── 注册与描述符 ───────────────────────── */

test('注册：plugin.apply 通过 api.tools.register 注册五条只读工具，卸载时全部摘掉', () => {
  const registered = []
  const panels = []
  const notifications = []
  const api = {
    registerPanel(panel) {
      panels.push(panel.id)
      return () => {
        const index = panels.indexOf(panel.id)
        if (index !== -1) panels.splice(index, 1)
      }
    },
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    tools: {
      register(tool) {
        registered.push(tool)
        return () => {
          const index = registered.indexOf(tool)
          if (index !== -1) registered.splice(index, 1)
        }
      },
    },
  }
  const dispose = plugin.apply(api)
  try {
    assert.deepEqual(
      registered.map((tool) => tool.name),
      Object.values(BIM_TOOL_NAMES),
      '五条工具名必须精确且按 ADR 顺序登记',
    )
    assert.deepEqual(Object.values(BIM_TOOL_NAMES), [
      'bim.list_elements',
      'bim.get_element',
      'bim.isolate_storey',
      'bim.color_by_property',
      'bim.measure',
    ])
    assert.equal(registered.length, 5)
    for (const tool of registered) {
      assert.equal(tool.namespace, 'bim')
      assert.equal(tool.impact, 'read', `${tool.name} 必须是只读影响面`)
      assert.equal(typeof tool.title, 'string')
      assert.ok(tool.title.length > 0)
      assert.equal(typeof tool.description, 'string')
      assert.ok(
        tool.description.includes('只读') ||
          tool.description.includes('只改当前查看状态') ||
          tool.description.includes('只改视图配置'),
      )
      assert.equal(typeof tool.parameters, 'object')
      assert.equal(typeof tool.handler, 'function')
    }
    assert.equal(panels.length, 4, '旧宿主（无 registerDockTab）仍注册 4 个面板')
  } finally {
    dispose()
  }
  assert.equal(registered.length, 0, '卸载必须注销全部 AI 工具')
  assert.equal(globalThis[BIM_GLOBAL_KEY], undefined, '卸载必须摘掉调试句柄')
})

test('注册：宿主支持 registerDockTab 时，碰撞结果作为 dock 标签注册（旧 bottom 面板不注册）', () => {
  const panels = []
  const dockTabs = []
  const api = {
    registerPanel(panel) {
      panels.push(panel)
      return () => {}
    },
    registerDockTab(tab) {
      dockTabs.push(tab)
      return () => {}
    },
    notify() {},
    tools: {
      register() {
        return () => {}
      },
    },
  }
  const dispose = plugin.apply(api)
  try {
    assert.deepEqual(
      panels.map((panel) => panel.id),
      [BIM_PANEL_IDS.tree, BIM_PANEL_IDS.properties, BIM_PANEL_IDS.viewport],
    )
    assert.deepEqual(dockTabs.map((tab) => tab.id), [CLASH_PANEL_ID])
    assert.ok(dockTabs[0].order > 5, 'AI dock 标签 order=5，碰撞结果必须在其右侧')
  } finally {
    dispose()
  }
})

test('视图工具 impact 维持 read（ADR-0058 §4）：只改视图配置，不写模型几何/链接', async () => {
  const { store } = await openOne()
  const { byName } = toolsFor(store)
  for (const name of ['bim.isolate_storey', 'bim.color_by_property']) {
    const tool = byName.get(name)
    assert.ok(tool !== undefined, `应注册 ${name}`)
    assert.equal(
      tool.impact,
      'read',
      `${name} 只改变随项目持久化的视图配置、不写 IFC/模型几何，impact 必须维持 read`,
    )
  }
  store.dispose()
})

/* ───────────────────────── list_elements ───────────────────────── */

test('list_elements：默认查全部、按链接/楼层/类型/名称/GUID 过滤并返回 AI 可读摘要', async () => {
  const { store } = await openOne()
  const { call } = toolsFor(store)

  const all = await call('bim.list_elements', {})
  assert.equal(all.ok, true)
  assert.equal(all.value.totalMatched, 2)
  assert.equal(all.value.returned, 2)
  assert.equal(all.value.hasMore, false)
  assert.equal(all.value.nextOffset, null)
  assert.deepEqual(
    all.value.elements.map((element) => [element.linkId, element.id, element.type]),
    [
      ['lnk-1', WALL_ID, 'IFCWALL'],
      ['lnk-1', COLUMN_ID, 'IFCCOLUMN'],
    ],
  )
  assert.equal(all.value.elements[0].linkName, '建筑')
  assert.equal(all.value.elements[0].guid, WALL_GUID)
  assert.equal(all.value.elements[0].name, 'Wall 01')
  assert.equal(all.value.elements[0].storeyId, LEVEL1_ID)
  assert.equal(all.value.elements[0].storeyName, 'Level 1')
  assert.equal(all.value.elements[1].guid, '8YvctVUKr0kugbFTf53O9M')

  assert.equal((await call('bim.list_elements', { linkId: 'lnk-1' })).value.totalMatched, 2)
  const byStorey = await call('bim.list_elements', { linkId: 'lnk-1', storeyId: LEVEL1_ID })
  assert.equal(byStorey.value.totalMatched, 1)
  assert.equal(byStorey.value.elements[0].id, WALL_ID)
  assert.equal(
    (await call('bim.list_elements', { storeyName: 'level 2' })).value.elements[0].id,
    COLUMN_ID,
  )
  assert.equal(
    (await call('bim.list_elements', { type: 'ifcwall' })).value.elements[0].id,
    WALL_ID,
  )
  assert.equal(
    (await call('bim.list_elements', { name: 'column' })).value.elements[0].id,
    COLUMN_ID,
  )
  assert.equal(
    (await call('bim.list_elements', { guid: WALL_GUID.toLowerCase() })).value.elements[0].id,
    WALL_ID,
  )
  store.dispose()
})

test('list_elements：分页 offset/limit、上限拒绝、无匹配与未知链接给可读失败', async () => {
  const { store } = await openOne()
  const { call } = toolsFor(store)

  const first = await call('bim.list_elements', { limit: 1 })
  assert.equal(first.ok, true)
  assert.equal(first.value.totalMatched, 2)
  assert.equal(first.value.returned, 1)
  assert.equal(first.value.hasMore, true)
  assert.equal(first.value.nextOffset, 1)
  assert.equal(first.value.elements[0].id, WALL_ID)

  const second = await call('bim.list_elements', { offset: 1, limit: 1 })
  assert.equal(second.ok, true)
  assert.equal(second.value.returned, 1)
  assert.equal(second.value.elements[0].id, COLUMN_ID)
  assert.equal(second.value.hasMore, false)

  const overLimit = await call('bim.list_elements', { limit: BIM_LIST_MAX_LIMIT + 1 })
  assert.equal(overLimit.ok, false)
  assert.match(overLimit.error, /参数有误/)
  assert.ok(Array.isArray(overLimit.issues))
  assert.ok(overLimit.issues.some((issue) => issue.includes('limit')))
  assert.equal((await call('bim.list_elements', { limit: 0 })).ok, false)
  assert.equal((await call('bim.list_elements', { limit: 1.5 })).ok, false)
  assert.equal((await call('bim.list_elements', { offset: -1 })).ok, false)

  const beyond = await call('bim.list_elements', { offset: 2 })
  assert.equal(beyond.ok, false)
  assert.match(beyond.error, /offset=2 超出匹配总数 2/)

  const none = await call('bim.list_elements', { name: '不存在的构件' })
  assert.equal(none.ok, false)
  assert.match(none.error, /没有匹配的构件/)
  assert.match(none.error, /name 包含「不存在的构件」/)

  const unknown = await call('bim.list_elements', { linkId: 'lnk-404' })
  assert.equal(unknown.ok, false)
  assert.match(unknown.error, /找不到 IFC 链接「lnk-404」/)

  const blank = await call('bim.list_elements', { type: '   ' })
  assert.equal(blank.ok, false)
  assert.match(blank.error, /type：不能是空字符串/)
  store.dispose()
})

test('list_elements：无项目/无 IFC 链接给可读失败，不抛异常', async () => {
  const { store } = await openEmpty()
  const { call } = toolsFor(store)
  const result = await call('bim.list_elements', {})
  assert.equal(result.ok, false)
  assert.match(result.error, /项目里还没有 IFC 链接/)
  store.dispose()
})

test('list_elements：双链接同样 expressID 不串台，按链接分别返回', async () => {
  const { store } = await openTwo()
  const { call } = toolsFor(store)
  const all = await call('bim.list_elements', {})
  assert.equal(all.ok, true)
  assert.equal(all.value.totalMatched, 4)
  const walls = await call('bim.list_elements', { type: 'IFCWALL' })
  assert.equal(walls.value.totalMatched, 2)
  assert.deepEqual(
    walls.value.elements.map((element) => [element.linkId, element.id, element.name]),
    [
      ['lnk-1', WALL_ID, 'Wall 01'],
      ['lnk-2', WALL_ID, 'Wall B'],
    ],
  )
  const oneLink = await call('bim.list_elements', { linkId: 'lnk-2' })
  assert.equal(oneLink.value.totalMatched, 2)
  assert.ok(oneLink.value.elements.every((element) => element.linkId === 'lnk-2'))
  assert.ok(oneLink.value.elements.every((element) => element.linkName === '结构'))
  store.dispose()
})

/* ───────────────────────── get_element ───────────────────────── */

test('get_element：按链接 + elementId/GUID 取属性集，不改变选择与状态', async () => {
  const { store } = await openOne()
  const { call } = toolsFor(store)
  const revision = store.getState().revision
  const dirty = store.getState().dirty

  const wall = await call('bim.get_element', { linkId: 'lnk-1', elementId: WALL_ID })
  assert.equal(wall.ok, true)
  assert.equal(wall.value.linkId, 'lnk-1')
  assert.equal(wall.value.linkName, '建筑')
  assert.equal(wall.value.element.id, WALL_ID)
  assert.equal(wall.value.element.guid, WALL_GUID)
  assert.equal(wall.value.element.type, 'IFCWALL')
  assert.equal(wall.value.element.storeyId, LEVEL1_ID)
  assert.equal(wall.value.element.storeyName, 'Level 1')
  assert.deepEqual(wall.value.propertySets, [
    {
      name: 'Pset_WallCommon',
      properties: [
        { name: 'IsExternal', value: 'true' },
        { name: 'Reference', value: 'Wall-01' },
      ],
    },
  ])
  assert.equal(wall.value.propertySetCount, 1)
  assert.equal(wall.value.propertyCount, 2)

  const byGuid = await call('bim.get_element', { guid: WALL_GUID.toLowerCase() })
  assert.equal(byGuid.ok, true)
  assert.equal(byGuid.value.element.id, WALL_ID)

  const column = await call('bim.get_element', { linkId: 'lnk-1', elementId: COLUMN_ID })
  assert.equal(column.ok, true)
  assert.deepEqual(column.value.propertySets, [])
  assert.equal(column.value.propertySetCount, 0)
  assert.equal(column.value.propertyCount, 0)

  assert.equal(store.getState().revision, revision, '属性查询不应改动 store 状态/选择')
  assert.equal(store.getState().dirty, dirty)
  assert.equal(store.getState().selection.entries.length, 0)
  store.dispose()
})

test('get_element：缺失/不唯一/未知链接/参数组合错误给可读失败', async () => {
  const { store } = await openTwo()
  const { call } = toolsFor(store)

  const ambiguous = await call('bim.get_element', { elementId: WALL_ID })
  assert.equal(ambiguous.ok, false)
  assert.match(ambiguous.error, /构件标识不唯一/)
  assert.match(ambiguous.error, /lnk-1\/40/)
  assert.match(ambiguous.error, /lnk-2\/40/)

  const archWall = await call('bim.get_element', { linkId: 'lnk-1', elementId: WALL_ID })
  assert.equal(archWall.ok, true)
  assert.equal(archWall.value.linkName, '建筑')
  assert.equal(archWall.value.propertySets[0].name, 'Pset_WallCommon')

  const structWall = await call('bim.get_element', { linkId: 'lnk-2', elementId: WALL_ID })
  assert.equal(structWall.ok, true)
  assert.equal(structWall.value.linkName, '结构')
  assert.equal(structWall.value.propertySets[0].name, 'Pset_Structure')
  assert.equal(structWall.value.propertySets[0].properties[0].value, 'S-40')

  const byGuid = await call('bim.get_element', { guid: WALL_GUID })
  assert.equal(byGuid.ok, false, '同一 GUID 在两个链接都存在 → 不唯一')

  assert.equal((await call('bim.get_element', { linkId: 'lnk-1', elementId: '999' })).ok, false)
  assert.match(
    (await call('bim.get_element', { linkId: 'lnk-1', elementId: '999' })).error,
    /找不到构件/,
  )
  const unknownLink = await call('bim.get_element', { linkId: 'lnk-404', elementId: WALL_ID })
  assert.equal(unknownLink.ok, false)
  assert.match(unknownLink.error, /找不到 IFC 链接「lnk-404」/)

  const neither = await call('bim.get_element', { linkId: 'lnk-1' })
  assert.equal(neither.ok, false)
  assert.match(neither.error, /elementId 或 guid 之一/)

  const both = await call('bim.get_element', {
    linkId: 'lnk-1',
    elementId: WALL_ID,
    guid: WALL_GUID,
  })
  assert.equal(both.ok, false)
  assert.match(both.error, /只能给一个/)

  const badType = await call('bim.get_element', { linkId: 'lnk-1', elementId: 40 })
  assert.equal(badType.ok, false)
  assert.match(badType.error, /参数有误/)
  store.dispose()
})

test('get_element：无项目/无链接给可读失败', async () => {
  const { store } = await openEmpty()
  const { call } = toolsFor(store)
  const result = await call('bim.get_element', { elementId: WALL_ID })
  assert.equal(result.ok, false)
  assert.match(result.error, /项目里还没有 IFC 链接/)
  store.dispose()
})

/* ───────────────────────── isolate_storey ───────────────────────── */

test('isolate_storey：复用 store 楼层隔离/清除，不改变逐构件隐藏与选择', async () => {
  const { host, store } = await openOne()
  const { call } = toolsFor(store)
  const linkId = 'lnk-1'

  // 先隐藏二层，验证 isolate/clear 只改 soloStoreyId，不清逐构件楼层隐藏。
  store.setStoreyHidden(linkId, LEVEL2_ID, true)
  assert.equal(await store.saveProject('/tmp/隔离.biobim.json'), true)
  assert.equal(store.getState().dirty, false)
  const savesBefore = host.calls.save.length
  const isolated = await call('bim.isolate_storey', { linkId, storeyId: LEVEL1_ID })
  assert.equal(isolated.ok, true)
  assert.equal(isolated.value.action, 'isolate')
  assert.equal(isolated.value.changed, true)
  assert.equal(isolated.value.soloStoreyId, LEVEL1_ID)
  assert.deepEqual(isolated.value.storey, {
    id: LEVEL1_ID,
    name: 'Level 1',
    guid: '3YvctVUKr0kugbFTf53O9L',
  })
  assert.equal(isolated.value.visibleElementCount, 1)
  assert.equal(isolated.value.elementCount, 2)
  assert.equal(store.getLinkView(linkId).soloStoreyId, LEVEL1_ID)
  assert.equal(store.getState().dirty, true, '楼层隔离是视图配置，修改置脏')
  assert.deepEqual(store.toDoc().view.storeyFilters[linkId], {
    hiddenStoreys: [LEVEL2_ID],
    soloStoreyId: LEVEL1_ID,
  })
  assert.equal(host.calls.save.length, savesBefore, '隔离不调用项目保存')
  assert.equal(host.calls.addLink.length, 0, '隔离不写 IFC/链接')

  // 重复隔离同一层：成功但 changed=false。
  const again = await call('bim.isolate_storey', { linkId, storeyId: LEVEL1_ID })
  assert.equal(again.ok, true)
  assert.equal(again.value.changed, false)

  const cleared = await call('bim.isolate_storey', { linkId, clear: true })
  assert.equal(cleared.ok, true)
  assert.equal(cleared.value.action, 'clear')
  assert.equal(cleared.value.changed, true)
  assert.equal(cleared.value.soloStoreyId, null)
  assert.equal(cleared.value.storey, null)
  assert.equal(store.getLinkView(linkId).soloStoreyId, null)
  const view = store.getLinkView(linkId)
  assert.equal(view.hiddenStoreys.has(LEVEL2_ID), true, '清除隔离不得顺带恢复逐层隐藏')
  assert.equal(cleared.value.visibleElementCount, 1)
  assert.deepEqual(store.toDoc().view.storeyFilters[linkId], {
    hiddenStoreys: [LEVEL2_ID],
    soloStoreyId: null,
  })
  assert.equal(store.getState().links[0].selectedIds.length, 0)
  assert.equal(store.getState().links[0].isolatedId, null)
  store.dispose()
})

test('isolate_storey：未知楼层/未知链接/参数二选一错误与无链接失败', async () => {
  const { store } = await openOne()
  const { call } = toolsFor(store)
  const linkId = 'lnk-1'

  const unknownStorey = await call('bim.isolate_storey', { linkId, storeyId: '999' })
  assert.equal(unknownStorey.ok, false)
  assert.match(unknownStorey.error, /没有楼层 id「999」/)
  assert.match(unknownStorey.error, /LEVEL|22|Level 1/)
  assert.equal(store.getLinkView(linkId).soloStoreyId, null)

  // 只接受楼层 id，不接受名称。
  assert.equal(
    (await call('bim.isolate_storey', { linkId, storeyId: 'Level 1' })).ok,
    false,
  )

  const both = await call('bim.isolate_storey', {
    linkId,
    storeyId: LEVEL1_ID,
    clear: true,
  })
  assert.equal(both.ok, false)
  assert.match(both.error, /二选一/)

  const neither = await call('bim.isolate_storey', { linkId })
  assert.equal(neither.ok, false)
  assert.match(neither.error, /需要给 storeyId/)

  const unknownLink = await call('bim.isolate_storey', {
    linkId: 'lnk-404',
    storeyId: LEVEL1_ID,
  })
  assert.equal(unknownLink.ok, false)
  assert.match(unknownLink.error, /找不到 IFC 链接「lnk-404」/)

  assert.equal((await call('bim.isolate_storey', { linkId, storeyId: '   ' })).ok, false)
  store.dispose()

  const empty = await openEmpty()
  const emptyTools = toolsFor(empty.store)
  const noProject = await emptyTools.call('bim.isolate_storey', {
    linkId: 'lnk-1',
    storeyId: LEVEL1_ID,
  })
  assert.equal(noProject.ok, false)
  assert.match(noProject.error, /项目里还没有 IFC 链接/)
  empty.store.dispose()
})

/* ───────────────────────── color_by_property ───────────────────────── */

test('color_by_property：读目录/应用/清除写视图配置并置脏，复用 M2 规则且不调用保存', async () => {
  const { host, store } = await openOne()
  const { call } = toolsFor(store)
  const linkId = 'lnk-1'
  assert.equal(await store.saveProject('/tmp/着色.biobim.json'), true)
  assert.equal(store.getState().dirty, false)
  const savesBefore = host.calls.save.length

  const catalog = await call('bim.color_by_property', { linkId, mode: 'catalog' })
  assert.equal(catalog.ok, true)
  assert.equal(catalog.value.mode, 'catalog')
  assert.equal(catalog.value.source, 'loaded')
  assert.equal(catalog.value.totalElements, 2)
  assert.equal(catalog.value.entryCount, 2)
  assert.deepEqual(
    catalog.value.entries.map((entry) => [entry.propertySet, entry.propertyName, entry.elementCount]),
    [
      ['Pset_WallCommon', 'IsExternal', 1],
      ['Pset_WallCommon', 'Reference', 1],
    ],
  )
  const cached = await call('bim.color_by_property', { linkId, mode: 'catalog' })
  assert.equal(cached.value.source, 'cache')

  const applied = await call('bim.color_by_property', {
    linkId,
    mode: 'apply',
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
  })
  assert.equal(applied.ok, true)
  assert.equal(applied.value.mode, 'apply')
  assert.equal(applied.value.colorMode, 'property')
  assert.deepEqual(applied.value.rule, {
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
  })
  assert.deepEqual(applied.value.counts, {
    total: 2,
    value: 1,
    missing: 1,
    empty: 0,
    conflict: 0,
  })
  assert.deepEqual(store.getPropertyColorRule(linkId), {
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
  })
  assert.equal(store.getState().dirty, true, '按属性着色规则是视图配置，修改置脏')
  assert.deepEqual(store.toDoc().view.colorByProperty, {
    [linkId]: { propertySet: 'Pset_WallCommon', propertyName: 'IsExternal' },
  })
  assert.equal(host.calls.save.length, savesBefore, '工具不调用项目保存')
  assert.equal(store.getState().links[0].colorByProperty !== null, true)
  assert.equal(host.calls.addLink.length, 0, '着色不写 IFC/链接')

  assert.equal(await store.saveProject('/tmp/着色.biobim.json'), true)
  assert.equal(store.getState().dirty, false)
  const cleared = await call('bim.color_by_property', { linkId, mode: 'clear' })
  assert.equal(cleared.ok, true)
  assert.equal(cleared.value.mode, 'clear')
  assert.equal(cleared.value.colorMode, 'type')
  assert.equal(cleared.value.cleared, true)
  assert.deepEqual(cleared.value.previousRule, {
    propertySet: 'Pset_WallCommon',
    propertyName: 'IsExternal',
  })
  assert.equal(store.getPropertyColorRule(linkId), null)
  assert.equal(store.getState().dirty, true, '清除规则也是视图配置变化')
  assert.deepEqual(store.toDoc().view.colorByProperty, {})
  assert.equal(host.calls.save.length, savesBefore + 1, '工具本身仍不调用保存')
  assert.equal(await store.saveProject('/tmp/着色.biobim.json'), true)
  assert.equal(store.getState().dirty, false)
  const clearedAgain = await call('bim.color_by_property', { linkId, mode: 'clear' })
  assert.equal(clearedAgain.ok, true)
  assert.equal(clearedAgain.value.cleared, false)
  assert.equal(store.getState().dirty, false, '没有规则时清除不置脏')
  store.dispose()
})

test('color_by_property：属性对不存在/缺参数/未知链接/无链接给可读失败', async () => {
  const { store } = await openOne()
  const { call } = toolsFor(store)
  const linkId = 'lnk-1'

  const unknownPair = await call('bim.color_by_property', {
    linkId,
    mode: 'apply',
    propertySet: 'Pset_WallCommon',
    propertyName: 'NoSuchProperty',
  })
  assert.equal(unknownPair.ok, false)
  assert.match(unknownPair.error, /属性目录里没有/)
  assert.match(unknownPair.error, /Pset_WallCommon/)
  assert.match(unknownPair.error, /IsExternal/)
  assert.equal(store.getPropertyColorRule(linkId), null)

  const missingParams = await call('bim.color_by_property', {
    linkId,
    mode: 'apply',
    propertySet: 'Pset_WallCommon',
  })
  assert.equal(missingParams.ok, false)
  assert.match(missingParams.error, /propertyName/)

  const onlyName = await call('bim.color_by_property', {
    linkId,
    mode: 'apply',
    propertyName: 'IsExternal',
  })
  assert.equal(onlyName.ok, false)

  const badMode = await call('bim.color_by_property', { linkId, mode: 'paint' })
  assert.equal(badMode.ok, false)
  assert.match(badMode.error, /参数有误/)

  const unknownLink = await call('bim.color_by_property', {
    linkId: 'lnk-404',
    mode: 'catalog',
  })
  assert.equal(unknownLink.ok, false)
  assert.match(unknownLink.error, /找不到 IFC 链接「lnk-404」/)
  store.dispose()

  const empty = await openEmpty()
  const emptyTools = toolsFor(empty.store)
  const noProject = await emptyTools.call('bim.color_by_property', {
    linkId: 'lnk-1',
    mode: 'catalog',
  })
  assert.equal(noProject.ok, false)
  assert.match(noProject.error, /项目里还没有 IFC 链接/)
  empty.store.dispose()
})

test('color_by_property：宿主属性目录接口失败时给可读失败，不抛异常', async () => {
  const host = createFakeBimHost()
  host.preset(ONE_PATH, { displayName: '建筑', discipline: 'arch' })
  const originalWithLink = host.ifcClient.withLink.bind(host.ifcClient)
  host.ifcClient.withLink = (id) => {
    const client = originalWithLink(id)
    return {
      ...client,
      async propertyCatalog() {
        throw new Error('宿主属性目录接口离线')
      },
    }
  }
  const store = createProjectStore({
    ifcClient: host.ifcClient,
    projectClient: host.projectClient,
  })
  await store.importLink(ONE_PATH, { displayName: '建筑', discipline: 'arch' })
  await waitReady(store, 1)
  const { call } = toolsFor(store)
  const result = await call('bim.color_by_property', { linkId: 'lnk-1', mode: 'catalog' })
  assert.equal(result.ok, false)
  assert.match(result.error, /属性目录失败/)
  assert.match(result.error, /宿主属性目录接口离线/)
  store.dispose()
})

/* ───────────────────────── measure ───────────────────────── */

test('measure：点距、构件包围盒最近距离/中心距、链接包围盒与精度', async () => {
  const { store } = await openOneWithChunks([
    boxChunk(WALL_ID, WALL_BOX.min, WALL_BOX.max),
    boxChunk(COLUMN_ID, COLUMN_BOX.min, COLUMN_BOX.max),
  ])
  const { call } = toolsFor(store)
  const linkId = 'lnk-1'

  const points = await call('bim.measure', {
    a: { x: 0, y: 0, z: 0 },
    b: { x: 3, y: 4, z: 0 },
  })
  assert.equal(points.ok, true)
  assert.equal(points.value.distanceM, 5)
  assert.equal(points.value.centerDistanceM, 5)
  assert.equal(points.value.distanceMm, 5000)
  assert.equal(points.value.a.kind, 'point')
  assert.equal(points.value.b.kind, 'point')
  assert.deepEqual(points.value.a.point, [0, 0, 0])
  assert.deepEqual(points.value.warnings, [])

  const elements = await call('bim.measure', {
    a: { linkId, elementId: WALL_ID },
    b: { linkId, elementId: COLUMN_ID },
  })
  assert.equal(elements.ok, true)
  assert.equal(elements.value.method, 'aabb-min-distance')
  assert.equal(elements.value.distanceM, 3, '墙 [0,2] 与柱 [5,6] 沿 X 最近距离 3 米')
  assert.equal(elements.value.centerDistanceM, 4.5)
  assert.equal(elements.value.distanceMm, 3000)
  assert.equal(elements.value.a.kind, 'element')
  assert.deepEqual(elements.value.a.min, [0, 0, 0])
  assert.deepEqual(elements.value.a.max, [2, 1, 1])
  assert.deepEqual(elements.value.a.center, [1, 0.5, 0.5])
  assert.equal(elements.value.a.elementId, WALL_ID)
  assert.equal(elements.value.a.element.type, 'IFCWALL')
  assert.equal(elements.value.b.elementId, COLUMN_ID)
  assert.equal(elements.value.b.center[0], 5.5)
  assert.deepEqual(elements.value.units, {
    length: 'm',
    distance: 'm',
    distanceMm: 'mm',
    note: '项目坐标（几何 + 链接对齐变换后的世界坐标），单位米；BIM/IFC 为 Y-up',
  })

  // 点与包围盒混用：点到墙 AABB 的最近距离。
  const pointToBox = await call('bim.measure', {
    a: { x: -3, y: 0.5, z: 0.5 },
    b: { linkId, elementId: WALL_ID },
  })
  assert.equal(pointToBox.ok, true)
  assert.equal(pointToBox.value.distanceM, 3)
  assert.equal(pointToBox.value.centerDistanceM, 4)
  assert.equal(pointToBox.value.a.kind, 'point')
  assert.equal(pointToBox.value.b.kind, 'element')

  // 整条链接的包围盒（两构件合并）。
  const links = await call('bim.measure', {
    a: { linkId },
    b: { linkId },
  })
  assert.equal(links.ok, true)
  assert.equal(links.value.distanceM, 0)
  assert.equal(links.value.a.kind, 'link')
  assert.deepEqual(links.value.a.min, [0, 0, 0])
  assert.deepEqual(links.value.a.max, [6, 1, 1])

  // 精度：√2 米保留 6 位小数，毫米保留 3 位。
  const precision = await call('bim.measure', {
    a: { x: 0, y: 0, z: 0 },
    b: { x: 1, y: 1, z: 0 },
  })
  assert.equal(precision.ok, true)
  assert.equal(precision.value.distanceM, 1.414214)
  assert.equal(precision.value.distanceMm, 1414.214)
  assert.deepEqual(precision.value.precision, {
    distanceM: 6,
    distanceMm: 3,
    note: '米保留 6 位小数（微米），毫米保留 3 位小数',
  })
  store.dispose()
})

test('measure：链接对齐变换作用在包围盒上（平移后距离随之改变）', async () => {
  const { store } = await openTwoWithChunks(
    [boxChunk(WALL_ID, WALL_BOX.min, WALL_BOX.max)],
    [boxChunk(COLUMN_ID, COLUMN_BOX.min, COLUMN_BOX.max)],
  )
  const { call } = toolsFor(store)
  const before = await call('bim.measure', {
    a: { linkId: 'lnk-1', elementId: WALL_ID },
    b: { linkId: 'lnk-2', elementId: COLUMN_ID },
  })
  assert.equal(before.ok, true)
  assert.equal(before.value.distanceM, 3)

  assert.equal(
    store.setLinkTransform('lnk-2', { translate: [10, 0, 0] }),
    true,
    '测试夹具应能设置对齐变换',
  )
  const after = await call('bim.measure', {
    a: { linkId: 'lnk-1', elementId: WALL_ID },
    b: { linkId: 'lnk-2', elementId: COLUMN_ID },
  })
  assert.equal(after.ok, true)
  assert.equal(after.value.distanceM, 13)
  assert.deepEqual(after.value.b.min, [15, 0, 0])
  assert.deepEqual(after.value.b.max, [16, 1, 1])
  assert.equal(after.value.centerDistanceM, 14.5)
  store.dispose()
})

test('measure：未知链接/未知构件/几何未加载/无项目/非法端点给可读失败', async () => {
  const { store } = await openOneWithChunks([
    boxChunk(WALL_ID, WALL_BOX.min, WALL_BOX.max),
  ])
  const { call } = toolsFor(store)
  const linkId = 'lnk-1'

  const unknownLink = await call('bim.measure', {
    a: { linkId: 'lnk-404' },
    b: { x: 0, y: 0, z: 0 },
  })
  assert.equal(unknownLink.ok, false)
  assert.match(unknownLink.error, /linkId「lnk-404」不存在/)

  const unknownElement = await call('bim.measure', {
    a: { linkId, elementId: '999' },
    b: { x: 0, y: 0, z: 0 },
  })
  assert.equal(unknownElement.ok, false)
  assert.match(unknownElement.error, /找不到构件「999」/)

  // 夹具只给了墙的几何；柱的几何没加载，必须明确失败而不是当 0。
  const noGeometry = await call('bim.measure', {
    a: { linkId, elementId: COLUMN_ID },
    b: { x: 0, y: 0, z: 0 },
  })
  assert.equal(noGeometry.ok, false)
  assert.match(noGeometry.error, /几何尚未加载/)

  const partialPoint = await call('bim.measure', {
    a: { x: 1 },
    b: { x: 0, y: 0, z: 0 },
  })
  assert.equal(partialPoint.ok, false)
  assert.match(partialPoint.error, /x\/y\/z 必须同时给出/)

  const mixed = await call('bim.measure', {
    a: { x: 1, y: 1, z: 1, linkId },
    b: { x: 0, y: 0, z: 0 },
  })
  assert.equal(mixed.ok, false)
  assert.match(mixed.error, /二选一/)

  const elementWithoutLink = await call('bim.measure', {
    a: { elementId: WALL_ID },
    b: { x: 0, y: 0, z: 0 },
  })
  assert.equal(elementWithoutLink.ok, false)
  assert.match(elementWithoutLink.error, /缺少 linkId/)

  const emptyEndpoint = await call('bim.measure', {
    a: {},
    b: { x: 0, y: 0, z: 0 },
  })
  assert.equal(emptyEndpoint.ok, false)

  const badCoordinate = await call('bim.measure', {
    a: { x: '1', y: 0, z: 0 },
    b: { x: 0, y: 0, z: 0 },
  })
  assert.equal(badCoordinate.ok, false)
  assert.match(badCoordinate.error, /参数有误/)
  assert.match(badCoordinate.error, /a\.x/)

  const extraField = await call('bim.measure', {
    a: { x: 1, y: 0, z: 0, foo: 1 },
    b: { x: 0, y: 0, z: 0 },
  })
  assert.equal(extraField.ok, false)
  assert.match(extraField.error, /未声明的字段/)
  store.dispose()

  const empty = await openEmpty()
  const emptyTools = toolsFor(empty.store)
  const noProject = await emptyTools.call('bim.measure', {
    a: { x: 0, y: 0, z: 0 },
    b: { x: 1, y: 0, z: 0 },
  })
  assert.equal(noProject.ok, false)
  assert.match(noProject.error, /项目里还没有 IFC 链接/)
  empty.store.dispose()
})

/* ───────────────────────── store 只读查询 API ───────────────────────── */

test('store 只读查询：readElementProperties/getElementBounds/getLinkBounds 不改选择与状态', async () => {
  const { store } = await openOneWithChunks([
    boxChunk(WALL_ID, WALL_BOX.min, WALL_BOX.max),
    boxChunk(COLUMN_ID, COLUMN_BOX.min, COLUMN_BOX.max),
  ])
  const revision = store.getState().revision
  const properties = await store.readElementProperties('lnk-1', WALL_ID)
  assert.equal(properties.ok, true)
  assert.equal(properties.linkId, 'lnk-1')
  assert.equal(properties.propertySets[0].name, 'Pset_WallCommon')

  const elementBounds = store.getElementBounds('lnk-1', WALL_ID)
  assert.equal(elementBounds.ok, true)
  assert.deepEqual(elementBounds.min, [0, 0, 0])
  assert.deepEqual(elementBounds.max, [2, 1, 1])

  const linkBounds = store.getLinkBounds('lnk-1')
  assert.equal(linkBounds.ok, true)
  assert.deepEqual(linkBounds.min, [0, 0, 0])
  assert.deepEqual(linkBounds.max, [6, 1, 1])

  const missingLink = await store.readElementProperties('lnk-404', WALL_ID)
  assert.equal(missingLink.ok, false)
  assert.match(missingLink.error.message, /找不到 IFC 链接「lnk-404」/)
  assert.equal(store.getState().revision, revision, '只读查询不应改动 store 状态')
  assert.equal(store.getState().selection.entries.length, 0)
  store.dispose()
})
