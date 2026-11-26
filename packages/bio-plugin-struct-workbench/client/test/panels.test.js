import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RegionRegistry } from '../../../bio-ui/src/regions.ts'
import { isNamespacedId } from '../../../bio-ui/src/namespace.ts'
import plugin from '../index.js'
import { createResultsPanel } from '../results.js'
import { createWorkbenchStore, STRUCT_EVENTS } from '../store.js'
import { createTablesPanel } from '../tables.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import {
  createFakeSource,
  sampleDocument,
  sampleIssues,
  sampleMemberToElements,
  sampleRunWithEndForces,
} from './fixtures.js'

/**
 * 替身外壳：用**真实**的 `RegionRegistry`（与 `bio-ui` 同一份代码）而不是
 * 自己再写一个区域注册表。这样测出来的是"外壳契约与面板的配合"，
 * 不是"我写的假货能配我写的假货"。
 */
function createShellHarness() {
  const document = createStubDocument()
  const registry = new RegionRegistry({ createContainer: () => document.createElement('div') })
  const panels = []

  const api = {
    registerPanel(panel) {
      panels.push(panel)
      return () => {}
    },
    notify() {},
    setStatus() {},
  }

  function mount(panel, options = {}) {
    const container = document.createElement('div')
    const workspaceId = options.workspaceId ?? 'ws-1'
    let released = false
    let flushes = 0
    const context = {
      workspaceId,
      flash() {
        flushes += 1
      },
      region(name) {
        if (released) throw new Error('mount 返回后不可再调 region（外壳契约）')
        if (!Array.isArray(panel.regions) || !panel.regions.includes(name)) {
          throw new Error(`区域 ${name} 未在面板 ${panel.id} 的 regions 里声明（外壳契约）`)
        }
        return registry.declare(name, panel.id, { workspaceId, data: undefined })
      },
      setData(data) {
        registry.setData(panel.id, data)
      },
    }
    const unmount = panel.mount(container, context)
    return {
      container,
      context,
      flushes: () => flushes,
      unmount() {
        released = true
        unmount()
        registry.releaseOwner(panel.id)
      },
    }
  }

  return { api, registry, panels, mount }
}

/** 注册本插件的全部面板。 */
function registerAll(harness) {
  const dispose = plugin.apply(harness.api)
  return dispose
}

test('外壳契约：注册的五个面板 id 全部是 <plugin-id>.<name>，不依赖 legacy. 兜底', () => {
  const harness = createShellHarness()
  const dispose = registerAll(harness)
  assert.equal(harness.panels.length, 5)
  for (const panel of harness.panels) {
    assert.equal(isNamespacedId(panel.id), true, `${panel.id} 需要带点的命名空间`)
    assert.equal(panel.id.startsWith('legacy.'), false)
  }
  assert.deepEqual(
    harness.panels.map((panel) => panel.id),
    [
      'struct-workbench.model-tree',
      'struct-workbench.properties',
      'struct-workbench.results',
      'struct-workbench.tables',
      'struct-workbench.case-tree',
    ],
  )
  dispose()
})

test('外壳契约：左栏有模型树面板，槽位/图标正确（活动栏要用图标切换）', () => {
  const harness = createShellHarness()
  registerAll(harness)
  const left = harness.panels.filter((panel) => panel.slot === 'left')
  assert.equal(left.length, 1)
  assert.equal(left[0].id, 'struct-workbench.model-tree')
  assert.equal(typeof left[0].icon, 'string')
  assert.ok(left[0].icon.length > 0)
})

test('外壳契约：右栏三组（properties/analysis/results）与底栏 tables 的 order 符合设计稿', () => {
  const harness = createShellHarness()
  registerAll(harness)
  const byId = new Map(harness.panels.map((panel) => [panel.id, panel]))
  assert.equal(byId.get('struct-workbench.properties').slot, 'right')
  assert.equal(byId.get('struct-workbench.properties').group, 'properties')
  assert.equal(byId.get('struct-workbench.properties').order, 10)
  assert.equal(byId.get('struct-workbench.case-tree').slot, 'right')
  assert.equal(byId.get('struct-workbench.case-tree').group, 'analysis')
  assert.equal(byId.get('struct-workbench.case-tree').order, 21)
  assert.equal(byId.get('struct-workbench.results').slot, 'right')
  assert.equal(byId.get('struct-workbench.results').group, 'results')
  assert.equal(byId.get('struct-workbench.results').order, 30)
  assert.equal(byId.get('struct-workbench.tables').slot, 'bottom')
  assert.equal(byId.get('struct-workbench.tables').group, 'tables')
  assert.equal(byId.get('struct-workbench.tables').order, 10)
})

test('回归：右栏 properties/analysis 组各只有一个面板（段标题不出现下拉）', () => {
  const harness = createShellHarness()
  registerAll(harness)

  const byGroup = new Map()
  for (const panel of harness.panels.filter((item) => item.slot === 'right')) {
    const list = byGroup.get(panel.group) ?? []
    list.push(panel)
    byGroup.set(panel.group, list)
  }
  // stack 布局只在组内面板数 > 1 时创建 `.bio-stack-section-select`；这里钉住
  // 分组输入，防止再把第二个面板塞回「属性」或「分析」段。
  assert.equal(byGroup.get('properties')?.length, 1)
  assert.equal(byGroup.get('analysis')?.length, 1)
  assert.equal(byGroup.get('results')?.length, 1)
  assert.deepEqual(byGroup.get('properties')?.map((panel) => panel.id), [
    'struct-workbench.properties',
  ])
  assert.deepEqual(byGroup.get('analysis')?.map((panel) => panel.id), [
    'struct-workbench.case-tree',
  ])
  // 旧「荷载」面板必须从注册表彻底消失，而不是换 id 继续挂着。
  assert.equal(
    harness.panels.some((panel) => panel.id === 'struct-workbench.loads'),
    false,
  )
})

test('结果面板：声明两个区域，mount 时两个容器都拿到并挂进自己的 DOM', () => {
  const harness = createShellHarness()
  registerAll(harness)
  const registered = harness.panels.find((panel) => panel.id === 'struct-workbench.results')
  assert.deepEqual(registered.regions, ['results.sections', 'results.columns'])

  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  // 挂工厂造的面板（绑定本用例的 store），注册表里的描述符只用于断言契约。
  const mounted = harness.mount(createResultsPanel(store))

  assert.deepEqual(harness.registry.liveRegionNames().sort(), [
    'results.columns',
    'results.sections',
  ])
  // 区域容器必须是面板 DOM 的后代（否则贡献挂上去也看不见）。
  const regionContainers = collectElements(
    mounted.container,
    (element) => element.dataset.region !== undefined,
  )
  assert.deepEqual(
    regionContainers.map((element) => element.dataset.region).sort(),
    ['results.columns', 'results.sections'],
  )
  mounted.unmount()
  assert.deepEqual(harness.registry.liveRegionNames(), [])
})

test('结果面板：先注册的贡献在区域声明时立刻挂载，repaint 不会把区域容器冲掉', () => {
  const harness = createShellHarness()
  registerAll(harness)
  const rendered = []
  harness.registry.register({
    to: 'results.sections',
    id: 'norm.rebar-suggestion',
    order: 10,
    render(element, context) {
      rendered.push(context.data)
      element.textContent = `配筋建议（第 ${rendered.length} 次渲染）`
      return () => {}
    },
  })

  const source = createFakeSource({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
  })
  const store = createWorkbenchStore()
  store.connect(source)
  const mounted = harness.mount(createResultsPanel(store))

  assert.match(mounted.container.textContent, /配筋建议/)
  assert.deepEqual(harness.registry.mountedIds('results.sections'), ['norm.rebar-suggestion'])

  // 重绘（选中变化）只替换面板 body；区域容器是兄弟节点，必须留着。
  const rendersBefore = rendered.length
  store.select({ kind: 'member', id: 1 })
  assert.ok(rendered.length > rendersBefore, '数据变化时贡献应被重挂并拿到新 data')
  assert.match(mounted.container.textContent, /配筋建议/)
  assert.deepEqual(harness.registry.mountedIds('results.sections'), ['norm.rebar-suggestion'])
  // 最后一次 render 拿到的 data 是宿主面板快照（含当前文档/结果）。
  const latest = rendered[rendered.length - 1]
  assert.equal(latest.document.name, '两层框架')
  assert.equal(latest.run.inputHash, 'hash-abc')

  mounted.unmount()
})

test('结果面板：results.columns 已声明（空容器），贡献挂得进去；卸载后 releaseOwner 清空', () => {
  const harness = createShellHarness()
  registerAll(harness)
  harness.registry.register({
    to: 'results.columns',
    id: 'norm.rebar-column',
    order: 10,
    render(element) {
      element.textContent = '配筋率列'
      return () => {}
    },
  })
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const mounted = harness.mount(createResultsPanel(store))
  assert.match(mounted.container.textContent, /配筋率列/)
  assert.deepEqual(harness.registry.mountedIds('results.columns'), ['norm.rebar-column'])
  mounted.unmount()
  assert.deepEqual(harness.registry.liveRegionNames(), [])
})

test('外壳契约：mount 返回后再调 region 会抛错（面板自己在 mount 期间拿容器）', () => {
  const harness = createShellHarness()
  registerAll(harness)
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const mounted = harness.mount(createResultsPanel(store))
  mounted.unmount()
  assert.throws(() => mounted.context.region('results.sections'), /mount 返回后不可再调 region/)
})

test('底栏表格：四个标签渲染固定 JSON 的数据（构件/结果/校验/消息）', () => {
  const harness = createShellHarness()
  registerAll(harness)
  const document = createStubDocument()
  const source = createFakeSource({
    document: sampleDocument(),
    run: sampleRunWithEndForces(),
    documentIssues: sampleIssues(),
    memberToElements: sampleMemberToElements(),
  })
  const store = createWorkbenchStore()
  store.connect(source)
  // 编辑后结果按需求立即 stale；再求解恢复结果，同时让消息页看到两条事件。
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })
  source.emit(STRUCT_EVENTS.resultChanged, { run: sampleRunWithEndForces() })

  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, { workspaceId: null, flash() {} })

  // 构件表（默认标签）：文档的几何/属性列 + 状态列
  assert.match(container.textContent, /#1/)
  assert.match(container.textContent, /300×600/)
  // 构件表不再有内力列（审计条目 ④）：端力数字只在结果表出现。
  assert.doesNotMatch(container.textContent, / kN/)
  // 底栏标签只做入口：计数不再挂在标签上（提示数在状态栏出现一次）。
  assert.doesNotMatch(container.textContent, /校验问题 \d/)
  assert.match(container.textContent, /校验问题/)

  const tabs = collectElements(container, (element) => element.dataset.tab !== undefined)
  const clickTab = (id) => tabs.find((element) => element.dataset.tab === id).dispatch('click')

  clickTab('results')
  assert.match(container.textContent, /0\.075 mm/)
  assert.match(container.textContent, /48\.19 kN·m/)
  assert.match(container.textContent, /90 kN/)

  clickTab('issues')
  assert.match(container.textContent, /member-corners-missing/)
  assert.match(container.textContent, /2 条错误、2 条警告/)

  clickTab('messages')
  assert.match(container.textContent, /struct\/document-changed/)

  unmount()
  assert.equal(container.childNodes.length, 0)
})
