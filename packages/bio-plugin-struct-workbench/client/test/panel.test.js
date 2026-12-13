import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, { resolveSource } from '../index.js'
import { createModelTreePanel } from '../model-tree.js'
import { createPanel } from '../panel.js'
import { createPropertiesPanel } from '../properties.js'
import { createResultsPanel } from '../results.js'
import { createWorkbenchStore, store, STRUCT_EVENTS } from '../store.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import {
  createFakeSource,
  sampleChecks,
  sampleDocument,
  sampleRun,
  sampleSpecs,
} from './fixtures.js'

/** 客户端插件加载器会传进来的 facade 的替身。 */
/** 最小服务注册表：apply 会发布 `bio.selection.v1`；装配测试不关心其值。 */
function createFakeServices() {
  return {
    provide() {
      return () => {}
    },
    get() {
      return undefined
    },
    subscribe() {
      return () => {}
    },
    ids() {
      return []
    },
  }
}

function makeApi(extra = {}) {
  const panels = []
  const notifications = []
  const statuses = []
  const api = {
    shell: {},
    services: createFakeServices(),
    registerPanel(panel) {
      panels.push(panel)
      return () => {}
    },
    registerSettingsSection() {
      return () => {}
    },
    setWorkspaces() {},
    onWorkspaceChange() {
      return () => {}
    },
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    setStatus(text) {
      statuses.push(text)
    },
    params: new URLSearchParams(),
    ...extra,
  }
  return { api, panels, notifications, statuses }
}

function mountPanel(panel) {
  const document = createStubDocument()
  // 树是虚拟列表：给一个足够高的视口，让新增的「体块截面」组不会把构件行
  // 挤出可见窗口（测试断言的是行内容，不是虚拟化边界）。
  document.defaultClientHeight = 900
  const container = document.createElement('div')
  container.clientHeight = 900
  let flushes = 0
  const unmount = panel.mount(container, {
    workspaceId: null,
    flash: () => {
      flushes += 1
    },
  })
  return { container, unmount, flushes: () => flushes }
}

test('客户端模块：默认导出 id/apply，apply 注册五个面板并返回卸载函数', () => {
  assert.equal(plugin.id, 'bio-plugin-struct-workbench')
  assert.equal(typeof plugin.apply, 'function')

  const { api, panels } = makeApi()
  const dispose = plugin.apply(api)
  assert.deepEqual(
    panels.map((panel) => panel.id),
    [
      'struct-workbench.model-tree',
      'struct-workbench.properties',
      'struct-workbench.results',
      'struct-workbench.tables',
      'struct-workbench.case-tree',
    ],
  )
  assert.deepEqual(
    panels.map((panel) => panel.slot),
    ['left', 'right', 'right', 'bottom', 'right'],
  )
  assert.deepEqual(
    panels.map((panel) => panel.group),
    [undefined, 'properties', 'results', 'tables', 'analysis'],
  )
  assert.deepEqual(
    panels.map((panel) => panel.order),
    [10, 10, 30, 10, 21],
  )
  assert.equal(typeof dispose, 'function')
  dispose()
})

test('客户端模块：没有数据源时如实提示，不假装已加载', () => {
  const { api, panels, notifications, statuses } = makeApi()
  const dispose = plugin.apply(api)
  assert.equal(panels.length, 5)
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].message, /未连接数据源/)
  assert.match(statuses[0], /未连接数据源/)
  dispose()
})

test('resolveSource：优先 api.structWorkbench，其次全局桥', () => {
  const source = { document: () => sampleDocument() }
  assert.equal(resolveSource({ structWorkbench: source }), source)
  assert.equal(resolveSource({ structAnalysis: source }), source)
  assert.equal(resolveSource({}), undefined)

  globalThis.__BIO_STRUCT_WORKBENCH__ = source
  try {
    assert.equal(resolveSource({}), source)
  } finally {
    delete globalThis.__BIO_STRUCT_WORKBENCH__
  }
})

test('面板：模型树挂载后按类型分组显示节点与构件', () => {
  const state = createWorkbenchStore()
  state.setDocument(sampleDocument())
  const { container, unmount, flushes } = mountPanel(createModelTreePanel(state))

  // P7.7：默认全部折叠；展开后才有构件行文本。
  assert.doesNotMatch(container.textContent, /C1/, '默认全折叠：不渲染条目行')
  collectElements(
    container,
    (element) => element.dataset.action === 'expand-all',
  )[0].dispatch('click')

  const text = container.textContent
  assert.match(text, /节点/)
  assert.match(text, /框架/)
  assert.match(text, /面/)
  assert.match(text, /C1/)
  assert.match(text, /B2 悬空/)
  assert.equal(flushes(), 1, '首次挂载闪一下标签页')

  unmount()
  assert.equal(container.childNodes.length, 0, '卸载必须移除自己创建的 DOM')
})

test('面板：点击模型树构件 → 属性面板显示该构件的紧凑字段', () => {
  const state = createWorkbenchStore()
  state.setDocument(sampleDocument())

  const tree = mountPanel(createModelTreePanel(state))
  const properties = mountPanel(createPropertiesPanel(state))
  assert.match(properties.container.textContent, /未选中实体/)

  // P7.7：默认全部折叠，先展开再点构件行。
  collectElements(
    tree.container,
    (element) => element.dataset.action === 'expand-all',
  )[0].dispatch('click')

  const memberRow = collectElements(
    tree.container,
    (element) => element.dataset.itemKind === 'member' && element.dataset.itemId === '1',
  )[0]
  assert.ok(memberRow, '应能找到构件 #1 的行')
  memberRow.dispatch('click')

  let text = properties.container.textContent
  assert.match(text, /构件 #1/)
  assert.match(text, /C1/)
  assert.match(text, /KL-1 300×600 #sec-10/)
  assert.match(text, /β0°/)
  // P338：几何 / 物理 / 荷载三块同时可见（不再有分类标签页）。
  assert.match(text, /几何/)
  assert.match(text, /物理/)
  assert.match(text, /荷载/)
  assert.match(text, /300×600 · C30/)
  assert.match(text, /30 GPa/)
  assert.match(text, /端部释放/)
  const blocks = collectElements(
    properties.container,
    (element) => element.tagName === 'SECTION' && element.dataset.block !== undefined,
  )
  assert.deepEqual(
    blocks.map((block) => block.dataset.block),
    ['geometry', 'physical', 'loads'],
  )
  assert.equal(
    collectElements(
      properties.container,
      (element) => element.dataset.action === 'properties-tab',
    ).length,
    0,
    '不再有分类标签按钮',
  )
})

test('面板：切换选中构件后属性面板重画（不是只在首次渲染时算一次）', () => {
  const state = createWorkbenchStore()
  state.setDocument(sampleDocument())
  const properties = mountPanel(createPropertiesPanel(state))

  state.select({ kind: 'member', id: 1 })
  assert.match(properties.container.textContent, /KL-1 300×600/)
  state.select({ kind: 'member', id: 3 })
  assert.match(properties.container.textContent, /构件 #3/)
  state.select({ kind: 'material', id: 'mat-20' })
  // P313：面板不再显示「材料 C30」大标题，改为行内/表头显示材料 #20 + C30。
  assert.match(properties.container.textContent, /C30/)
  assert.match(properties.container.textContent, /#mat-20/)
})

test('事件：struct/document-changed 后模型树重渲染（重新读源）', () => {
  const state = createWorkbenchStore()
  const source = createFakeSource({ document: sampleDocument() })
  state.connect(source)
  const { container } = mountPanel(createModelTreePanel(state))
  // P7.7：默认全部折叠；本用例验的是文档变更后条目重画，先展开。
  collectElements(
    container,
    (element) => element.dataset.action === 'expand-all',
  )[0].dispatch('click')
  assert.match(container.textContent, /B2 悬空/)

  source.setDocument(
    sampleDocument({
      members: [
        {
          id: 9,
          kind: 'frame',
          name: '屋面梁',
          sectionId: 10,
          materialId: 20,
          points: [
            [0, 0, 8],
            [6, 0, 8],
          ],
        },
      ],
    }),
  )
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })

  assert.match(container.textContent, /屋面梁/)
  assert.doesNotMatch(container.textContent, /B2 悬空/)
})

test('事件：struct/result-changed 后结果面板显示选中结点的新数值', () => {
  const state = createWorkbenchStore()
  const source = createFakeSource({ document: sampleDocument(), run: sampleRun() })
  state.connect(source)
  // P158：结果面板只显示唯一选中目标；这里选结点 1（uZ = -7.5e-5 m）。
  state.select({ kind: 'node', id: 1 })
  state.setResultCase('恒载')
  const { container } = mountPanel(createResultsPanel(state))
  assert.match(container.textContent, /7\.5e-5 m/)
  assert.match(container.textContent, /90 kN/)

  const nextRun = sampleRun()
  nextRun.result.cases.恒载.displacements[2] = -2.1e-4 // 0.21 mm
  source.setResult(nextRun, false)
  source.emit(STRUCT_EVENTS.resultChanged, { run: nextRun })

  assert.match(container.textContent, /-?0\.00021 m/)
  assert.doesNotMatch(container.textContent, /7\.5e-5 m/)
})

test('事件：文档变更导致结果过期后，结果面板只显示过期提示且没有旧数字', () => {
  const state = createWorkbenchStore()
  const run = sampleRun()
  const source = createFakeSource({
    document: sampleDocument(),
    run,
    checks: sampleChecks(),
    checkSpecs: sampleSpecs(),
  })
  state.connect(source)
  state.select({ kind: 'node', id: 1 })
  state.setResultCase('恒载')
  const { container } = mountPanel(createResultsPanel(state))
  assert.match(container.textContent, /7\.5e-5 m/)

  source.setResult(run, true)
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })

  const text = container.textContent
  assert.match(text, /结果已过期/)
  assert.match(text, /模型已改，点「求解」（F5）重算/)
  // "#1" 是目标编号，不是结果；除此之外不许出现任何结果数字。
  assert.equal(
    /\d/.test(text.replaceAll('F5', '').replace(/#\d+/g, '')),
    false,
    `过期面板不能出现任何结果数字：${text}`,
  )
  assert.doesNotMatch(text, /mm|kN|rad|规范验算/)
})

test('事件：store.connect 同时订阅三条事件，卸载后解除订阅', () => {
  const state = createWorkbenchStore()
  const source = createFakeSource({ document: sampleDocument(), run: sampleRun() })
  const disconnect = state.connect(source)
  assert.equal(source.listenerCount(STRUCT_EVENTS.documentChanged), 1)
  assert.equal(source.listenerCount(STRUCT_EVENTS.resultChanged), 1)
  // P104：锁是会话级事件，与文档/结果一起订阅（AI/脚本改锁后界面自动跟随）。
  assert.equal(source.listenerCount(STRUCT_EVENTS.lockChanged), 1)

  disconnect()
  assert.equal(source.listenerCount(STRUCT_EVENTS.documentChanged), 0)
  assert.equal(source.listenerCount(STRUCT_EVENTS.resultChanged), 0)
  assert.equal(source.listenerCount(STRUCT_EVENTS.lockChanged), 0)
})

test('事件：没有事件桥时宿主可直接 applyEvent（同一套处理）', () => {
  const state = createWorkbenchStore()
  state.setDocument(sampleDocument())
  state.setResult(sampleRun(), { stale: false })
  state.select({ kind: 'node', id: 1 })
  state.setResultCase('恒载')
  const { container } = mountPanel(createResultsPanel(state))
  assert.match(container.textContent, /7\.5e-5 m/)

  state.applyEvent(STRUCT_EVENTS.documentChanged, { invalidated: ['result'] })
  assert.match(container.textContent, /结果已过期/)
  assert.equal(
    /\d/.test(container.textContent.replaceAll('F5', '').replace(/#\d+/g, '')),
    false,
  )
})

test('面板：卸载后事件不再触发重渲染（不会操作已移除的 DOM）', () => {
  const state = createWorkbenchStore()
  const source = createFakeSource({ document: sampleDocument() })
  state.connect(source)
  const { container, unmount } = mountPanel(createModelTreePanel(state))
  assert.ok(container.textContent.length > 0)

  unmount()
  assert.equal(container.childNodes.length, 0)
  assert.doesNotThrow(() => source.emit(STRUCT_EVENTS.documentChanged, { invalidated: [] }))
  assert.equal(container.childNodes.length, 0)
})

test('面板：渲染函数抛错时把错误显示出来，不静默空屏', () => {
  const state = createWorkbenchStore()
  state.setDocument(sampleDocument())
  const panel = createPanel({
    id: 'boom',
    title: 'boom',
    slot: 'main',
    order: 1,
    icon: '!',
    store: state,
    render() {
      throw new Error('故意的渲染错误')
    },
  })
  const { container } = mountPanel(panel)
  assert.match(container.textContent, /面板渲染失败：故意的渲染错误/)
})

test('装配：apply(api) 拿到数据源后，注册的面板能显示文档并订阅事件', () => {
  const document = sampleDocument()
  const source = createFakeSource({ document, run: sampleRun() })
  const { api, panels } = makeApi({ structWorkbench: source })

  const dispose = plugin.apply(api)
  const treePanel = panels.find((panel) => panel.id === 'struct-workbench.model-tree')
  const { container } = mountPanel(treePanel)
  // P7.7：默认全部折叠；展开后才有条目行文本。
  collectElements(
    container,
    (element) => element.dataset.action === 'expand-all',
  )[0].dispatch('click')
  assert.match(container.textContent, /C1/)
  assert.equal(source.listenerCount(STRUCT_EVENTS.documentChanged), 1)

  source.setDocument(sampleDocument({ members: [], supports: [] }))
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: [] })
  assert.match(container.textContent, /文档里没有构件/)

  dispose()
  assert.equal(source.listenerCount(STRUCT_EVENTS.documentChanged), 0)
  // 收尾：单例 store 不把状态留给同一进程里的后续用例。
  store.setDocument(null)
  store.setResult(undefined, { stale: false })
})

test('装配：现有加载器（bio-ui loadClientPlugins）能动态挂载本客户端模块', async () => {
  // 用真实加载器而不是自己调用 apply：证明入口形状（默认导出 + apply）
  // 与 bio-plugin-struct/client 一样能被 shell 装载，而不是只在本测试里成立。
  const { loadClientPlugins } = await import('../../../bio-ui/src/client-plugin.ts')
  const { api, panels } = makeApi()
  const url = new URL('../index.js', import.meta.url).href

  const result = await loadClientPlugins(api, [
    { id: 'bio-plugin-struct-workbench', client: url },
  ])

  assert.deepEqual(result.loaded, ['bio-plugin-struct-workbench'])
  assert.deepEqual(result.failed, [])
  assert.deepEqual(
    panels.map((panel) => panel.id),
    [
      'struct-workbench.model-tree',
      'struct-workbench.properties',
      'struct-workbench.results',
      'struct-workbench.tables',
      'struct-workbench.case-tree',
    ],
  )
})
