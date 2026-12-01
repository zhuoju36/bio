import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'

import {
  TABLE_TAB_SPECS,
  createTablesDockTabs,
  registerTablesDockTabs,
  showTablesTab,
} from '../tables.js'
import { createWorkbenchStore, STRUCT_EVENTS } from '../store.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import {
  createFakeSource,
  sampleDocument,
  sampleIssues,
  sampleRunWithEndForces,
} from './fixtures.js'

/** 读 dock 标签根节点（renderTables 把表 id 写进 dataset.tab）。 */
function tableRoot(container) {
  return collectElements(
    container,
    (element) =>
      typeof element.className === 'string' && element.className.includes('bio-bottom-tables'),
  )[0]
}

/** 造一个只实现 dock tab 需要的三件事的上下文。 */
function createDockContext(active = false) {
  let isActive = active
  const listeners = new Set()
  let badgeUpdates = 0
  return {
    isActive: () => isActive,
    subscribeActive(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    updateBadge() {
      badgeUpdates += 1
    },
    activate(next) {
      isActive = next
      for (const listener of [...listeners]) listener(next)
    },
    badgeUpdates: () => badgeUpdates,
  }
}

function createStoreWithData(options = {}) {
  const store = createWorkbenchStore()
  const source = createFakeSource({
    document: options.document ?? sampleDocument(),
    run: options.run ?? sampleRunWithEndForces(),
    documentIssues: options.documentIssues ?? sampleIssues(),
  })
  store.connect(source)
  return { store, source }
}

function mountTab(tab, context = createDockContext()) {
  const document = createStubDocument({ clientHeight: 230 })
  const container = document.createElement('div')
  const unmount = tab.mount(container, context)
  return { container, context, unmount }
}

/* ─────────────────── dock 标签的定义 ─────────────────── */

test('dock 标签：三个 tab 的 id / order 排在 AI（20）之后', () => {
  const tabs = createTablesDockTabs(createStoreWithData().store)
  assert.deepEqual(
    tabs.map((tab) => tab.id),
    ['struct.results', 'struct.issues', 'struct.messages'],
  )
  assert.deepEqual(
    tabs.map((tab) => tab.order),
    [30, 40, 50],
  )
  assert.deepEqual(
    tabs.map((tab) => tab.title),
    [t('workbench.results-table'), t('workbench.checks'), t('workbench.messages')],
  )
  for (const tab of tabs) {
    assert.equal(typeof tab.key, 'string')
    assert.equal(typeof tab.mount, 'function')
    assert.equal(typeof tab.badge, 'function')
  }
})

test('dock 标签：旧宿主没有 registerDockTab 时返回 null（调用方退回 bottom 面板）', () => {
  assert.equal(registerTablesDockTabs({}, createStoreWithData().store), null)
  assert.equal(registerTablesDockTabs({ registerDockTab: undefined }), null)
})

/* ─────────────────── 每个 dock 标签固定一张表 ─────────────────── */

test('dock 标签：结果表内容复用现有表格，且不画内部标签条', () => {
  const { store } = createStoreWithData()
  const results = createTablesDockTabs(store)[0]
  const { container, unmount } = mountTab(results)
  try {
    assert.equal(tableRoot(container).dataset.tab, 'results')
    assert.match(container.textContent, /恒载/)
    assert.match(container.textContent, /7\.5e-5 m/)
    assert.match(container.textContent, /48\.19 kN·m/)
    // P272 的关键：面板内部不再有"结果表/校验问题/消息"小标签条。
    assert.equal(
      collectElements(
        container,
        (element) =>
          typeof element.className === 'string' &&
          element.className.split(/\s+/).includes('bio-table-tab'),
      ).length,
      0,
    )
    assert.equal(
      collectElements(container, (element) => element.dataset.tab === 'issues').length,
      0,
      '结果表标签里不应出现别的表入口',
    )
  } finally {
    unmount()
  }
})

test('dock 标签：校验问题固定渲染 problems，行点击仍联动 store.selection', () => {
  const { store, source } = createStoreWithData()
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })
  const issues = createTablesDockTabs(store)[1]
  const { container, unmount } = mountTab(issues)
  try {
    assert.equal(tableRoot(container).dataset.tab, 'issues')
    assert.match(container.textContent, /member-corners-missing/)
    assert.match(container.textContent, /member #4/)
    assert.match(container.textContent, /共 2 条错误、2 条警告/)
    const firstRow = collectElements(
      container,
      (element) => element.tagName === 'TR' && element.dataset.index === '0',
    )[0]
    firstRow.dispatch('click')
    assert.deepEqual(store.state.selection, { kind: 'member', id: 4 })
  } finally {
    unmount()
  }
})

test('dock 标签：消息固定渲染 events，不撑高（内容区自己滚动）', () => {
  const { store, source } = createStoreWithData()
  source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })
  source.emit(STRUCT_EVENTS.resultChanged, { run: sampleRunWithEndForces() })
  const messages = createTablesDockTabs(store)[2]
  const { container, unmount } = mountTab(messages)
  try {
    assert.equal(tableRoot(container).dataset.tab, 'messages')
    assert.match(container.textContent, /struct\/document-changed/)
    assert.match(container.textContent, /文档已变更（1 项失效）/)
    const scrollHost = collectElements(
      container,
      (element) => element.className === 'bio-table-content',
    )[0]
    assert.ok(scrollHost, '表格内容区应存在并承担滚动')
    assert.equal(scrollHost.style.cssText.includes('overflow:auto'), true)
  } finally {
    unmount()
  }
})

/* ─────────────────── 徽标 / 未读 ─────────────────── */

test('徽标：校验问题显示 error 数（样例 2 错 2 警）', () => {
  const { store } = createStoreWithData()
  const issues = createTablesDockTabs(store)[1]
  const badge = issues.badge()
  assert.equal(badge.kind, 'error')
  assert.equal(badge.text, '2')
  assert.match(badge.title, /2 条错误、2 条警告/)
})

test('徽标：消息只在切走后累计未读，切回来清零', () => {
  const { store, source } = createStoreWithData()
  const messages = createTablesDockTabs(store)[2]
  const context = createDockContext(true)
  const { unmount } = mountTab(messages, context)
  try {
    assert.deepEqual(messages.badge(), { kind: 'idle' })
    // 当前活动：新事件不算未读。
    source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })
    assert.deepEqual(messages.badge(), { kind: 'idle' })

    context.activate(false)
    source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:2'] })
    source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:3'] })
    const unread = messages.badge()
    assert.equal(unread.kind, 'unread')
    assert.equal(unread.text, '2')

    context.activate(true)
    assert.deepEqual(messages.badge(), { kind: 'idle' })
  } finally {
    unmount()
  }
})

/* ─────────────────── showTablesTab 的 dock 落点 ─────────────────── */

test('showTablesTab：有 dock 时激活对应 dock 标签，未知标签回退结果表', () => {
  const { store } = createStoreWithData()
  const opened = []
  const api = {
    registerDockTab() {
      return () => {}
    },
    shell: {
      openDockTab(id) {
        opened.push(id)
      },
    },
  }
  const dispose = registerTablesDockTabs(api, store)
  try {
    assert.equal(showTablesTab(api, 'results'), true)
    assert.equal(showTablesTab(api, 'issues'), true)
    assert.equal(showTablesTab(api, 'messages'), true)
    assert.deepEqual(opened, ['struct.results', 'struct.issues', 'struct.messages'])
    // P272：未知 / 历史 id 在 dock 宿主里回退到结果表，而不是无反应。
    assert.equal(showTablesTab(api, 'members'), true)
    assert.deepEqual(opened.at(-1), 'struct.results')
  } finally {
    dispose()
  }
  // 注销后回到旧语义：非法标签返回 false，不再碰 dock。
  assert.equal(showTablesTab(api, 'members'), false)
})

test('showTablesTab：dock 打开抛错时退回 bottom 面板路径（不崩、不假装）', () => {
  const { store } = createStoreWithData()
  const api = {
    registerDockTab() {
      return () => {}
    },
    shell: {
      openDockTab() {
        throw new Error('dock 未挂载')
      },
      openPanel() {
        throw new Error('bottom 面板也不存在')
      },
    },
  }
  const dispose = registerTablesDockTabs(api, store)
  try {
    assert.equal(showTablesTab(api, 'results'), false)
  } finally {
    dispose()
  }
})

/* ─────────────────── 同一 store / view ─────────────────── */

test('dock 标签与 bottom 面板读同一个 store：数据变化后三个标签都重画', () => {
  const store = createWorkbenchStore()
  const source = createFakeSource({
    document: sampleDocument(),
    documentIssues: sampleIssues(),
  })
  store.connect(source)
  const tabs = createTablesDockTabs(store)
  const mounted = tabs.map((tab) => mountTab(tab))
  try {
    const results = mounted[0].container
    const issues = mounted[1].container
    assert.match(results.textContent, /尚未求解/)
    assert.match(issues.textContent, /member-corners-missing/)
    // 换文档 → 同一 store 通知所有标签重画；消息标签也记到这一条事件。
    source.emit(STRUCT_EVENTS.documentChanged, { invalidated: ['member:9'] })
    assert.match(mounted[2].container.textContent, /文档已变更（1 项失效）/)
    assert.match(issues.textContent, /member-corners-missing/)
  } finally {
    for (const item of mounted) item.unmount()
  }
})

test('TABLE_TAB_SPECS：dock id 唯一且与标签一一对应', () => {
  const dockIds = TABLE_TAB_SPECS.map((tab) => tab.dockId)
  assert.deepEqual(dockIds, ['struct.results', 'struct.issues', 'struct.messages'])
  assert.equal(new Set(dockIds).size, dockIds.length)
})
