/**
 * 求解状态机 + 功能区「求解状态」胶囊（P0 收窄后唯一常驻状态指示）。
 *
 * 钉住的决策点：
 *
 *  1. idle → solving → done/failed/stale → solving；同一状态重复写入**不重复通知**；
 *  2. done 带 warning 仍算完成（警告计数单独展示）；失败原文不改写；
 *  3. 编辑/文档事件只在**已有结果**时置 stale，且不展示旧耗时；
 *  4. 切换文档/工作区清回 idle；
 *  5. 胶囊点击：完成→结果，失败→结果并定位原文，过期→提示重算，
 *     有警告→底栏「校验问题」。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { ANALYSIS_PHASES, describeAnalysisStatus } from '../analysis-status.js'
import { RESULTS_PANEL_ID, createAnalysisCommands } from '../analysis-commands.js'
import { createWorkbenchStore, STRUCT_EVENTS } from '../store.js'
import { createTablesPanel } from '../tables.js'
import { createStubDocument, collectElements } from './dom-stub.js'
import { createFakeSource, sampleDocument, sampleIssues, sampleRun } from './fixtures.js'

function createApi() {
  const notifications = []
  const opened = []
  return {
    api: {
      notify(message, kind = 'info') {
        notifications.push({ message, kind })
      },
      setStatus() {},
      shell: {
        ribbon: { refresh() {} },
        openPanel(id) {
          opened.push(id)
        },
      },
    },
    notifications,
    opened,
  }
}

function connectedStore(overrides = {}) {
  const store = createWorkbenchStore()
  store.connect(
    createFakeSource({
      document: sampleDocument(),
      documentIssues: sampleIssues(),
      ...overrides,
    }),
  )
  return store
}

function countEmits(store) {
  let count = 0
  store.subscribe(() => {
    count += 1
  })
  return () => count
}

test('状态机：idle → solving → done（warning 仍算完成）→ failed → stale → idle', () => {
  const store = connectedStore()
  assert.equal(store.state.analysisStatus.phase, 'idle')

  store.beginSolve({ totalCases: 2, caseName: '风载' })
  assert.equal(store.state.analysisStatus.phase, 'solving')
  assert.equal(store.state.analysisStatus.totalCases, 2)
  assert.equal(store.state.analysisStatus.caseName, '风载')
  assert.equal(describeAnalysisStatus(store.state.analysisStatus).progress, true)

  store.completeSolve({ elapsedMs: 420, completedCases: 2 })
  const done = store.state.analysisStatus
  assert.equal(done.phase, 'done')
  assert.equal(done.elapsedMs, 420)
  assert.equal(done.completedCases, 2)
  assert.equal(done.warnings, 2, 'sampleIssues 有 2 条 warning')
  assert.equal(done.errors, 2)
  assert.equal(done.issuesKnown, true)
  const doneView = describeAnalysisStatus(done)
  assert.equal(doneView.tone, 'warn')
  assert.match(doneView.ribbonTitle, /⚠ 2 条警告/)
  assert.match(doneView.ribbonTitle, /420 ms/)

  store.failSolve('构件 #7 的截面不存在：请先在「定义 → 截面」补上', { elapsedMs: 12 })
  assert.equal(store.state.analysisStatus.phase, 'failed')
  assert.equal(
    store.state.analysisStatus.message,
    '构件 #7 的截面不存在：请先在「定义 → 截面」补上',
    '失败原文不改写',
  )
  const failedView = describeAnalysisStatus(store.state.analysisStatus)
  assert.equal(failedView.tone, 'error')
  assert.equal(failedView.ariaLive, 'assertive')

  // 已有结果 + 文档事件 → stale；旧耗时清空（不展示旧数字）。
  // 先断开数据源：这里的源没有 run，refresh 会把本地 setResult 的 run 覆盖掉。
  store.disconnect()
  store.setResult(sampleRun(), { stale: false, checks: [] })
  assert.equal(store.state.analysisStatus.phase, 'done')
  store.applyEvent(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })
  assert.equal(store.state.analysisStatus.phase, 'stale')
  assert.equal(store.state.analysisStatus.elapsedMs, null)
  assert.equal(describeAnalysisStatus(store.state.analysisStatus).tone, 'muted')

  // 换文档 → 回 idle。
  store.setDocument(sampleDocument())
  assert.equal(store.state.analysisStatus.phase, 'idle')
})

test('状态机：同一状态重复写入不重复通知；一次失败只通知一次', () => {
  const store = connectedStore()
  store.beginSolve()
  store.completeSolve({ elapsedMs: 100 })
  const emissions = countEmits(store)

  store.completeSolve({ elapsedMs: 100 })
  assert.equal(emissions(), 0, '同一 done 状态重复写入不应再通知')

  store.failSolve('服务端原文')
  assert.equal(emissions(), 1)
  store.failSolve('服务端原文')
  assert.equal(emissions(), 1, '同一失败原文重复写入不应再通知')
})

test('状态机：没有结果时编辑不进入 stale；过期需要已有结果', () => {
  const store = connectedStore()
  assert.equal(store.markAnalysisStale(), false)
  assert.equal(store.state.analysisStatus.phase, 'idle')

  store.applyEvent(STRUCT_EVENTS.documentChanged, { invalidated: [] })
  assert.equal(store.state.analysisStatus.phase, 'idle')
})

test('状态机：首屏补发 document-changed（invalidated: []）不把有效结果标成 stale', () => {
  const store = createWorkbenchStore()
  store.connect(
    createFakeSource({
      document: sampleDocument(),
      documentIssues: sampleIssues(),
      run: sampleRun(),
      stale: false,
    }),
  )
  assert.equal(store.state.stale, false)
  assert.equal(store.state.analysisStatus.phase, 'done')

  // 桥接层在首屏读取/切换工作区后会补发这一条；它不是文档编辑。
  store.applyEvent(STRUCT_EVENTS.documentChanged, { invalidated: [] })
  assert.equal(store.state.stale, false)
  assert.equal(store.state.analysisStatus.phase, 'done')
  assert.ok(store.state.run, '有效结果必须仍可用')
})

test('状态机：失败后换文档回 idle，求解中不被文档事件打断', () => {
  const store = connectedStore()
  store.failSolve('坏模型')
  assert.equal(store.state.analysisStatus.phase, 'failed')

  store.setDocument(sampleDocument())
  assert.equal(store.state.analysisStatus.phase, 'idle')
  assert.equal(store.state.solveError, null)

  store.setResult(sampleRun(), { stale: false, checks: [] })
  store.beginSolve()
  store.applyEvent(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })
  assert.equal(store.state.analysisStatus.phase, 'solving', '当前请求还没结束，不能被 stale 覆盖')
})

test('胶囊点击：完成→结果面板；失败→结果面板并定位原文；过期→只提示重算', () => {
  const { api, opened, notifications } = createApi()
  const source = createFakeSource({ document: sampleDocument() })
  const store = createWorkbenchStore()
  store.setDocument(sampleDocument())
  const controller = createAnalysisCommands({ api, source, store })

  // 无警告的完成态：点击打开结果面板（有警告时走"校验问题"，见下一条用例）。
  store.completeSolve({ elapsedMs: 5 })
  assert.equal(controller.activateStatus(), true)
  assert.deepEqual(opened, [RESULTS_PANEL_ID])

  const scrolled = []
  const errorElement = {
    style: {},
    scrollIntoView() {
      scrolled.push(true)
    },
  }
  const ownerDocument = {
    querySelector(selector) {
      assert.equal(selector, '.bio-result-solve-error')
      return errorElement
    },
  }
  store.failSolve('服务端原文')
  opened.length = 0
  assert.equal(controller.activateStatus({ ownerDocument }), true)
  assert.deepEqual(opened, [RESULTS_PANEL_ID])
  assert.equal(scrolled.length, 1, '失败要滚到错误原文')

  store.disconnect()
  store.setResult(sampleRun(), { stale: false, checks: [] })
  store.applyEvent(STRUCT_EVENTS.documentChanged, { invalidated: ['member:1'] })
  opened.length = 0
  notifications.length = 0
  assert.equal(controller.activateStatus(), false)
  assert.deepEqual(opened, [], '过期不打开结果面板（旧数字已不可用）')
  assert.match(notifications[0].message, /结果已过期/)
})

test('状态栏状态项：有警告时写明条数；求解中禁用（与旧胶囊同一口径）', () => {
  const { api, opened } = createApi()
  const source = createFakeSource({ document: sampleDocument() })
  const store = connectedStore()
  const controller = createAnalysisCommands({ api, source, store })
  const finding = controller.statusItem

  store.beginSolve()
  assert.equal(finding.enabled(), false, '求解中状态项不可点')

  store.completeSolve({ elapsedMs: 10 })
  assert.equal(finding.enabled(), true)
  assert.match(finding.text(), /2 条警告/)
  assert.match(finding.title(), /2 条警告/)
  assert.equal(finding.tone(), 'warn')

  // 挂载底栏表格面板，让 showTablesTab 真的切到 issues。
  const document = createStubDocument()
  const container = document.createElement('div')
  const unmount = createTablesPanel(store).mount(container, {
    workspaceId: null,
    flash() {},
  })
  assert.equal(controller.activateStatus(), true)
  const sections = collectElements(
    container,
    (element) =>
      typeof element.className === 'string' &&
      element.className.split(/\s+/).includes('bio-bottom-tables'),
  )
  assert.equal(sections.length, 1)
  assert.equal(sections[0].dataset.tab, 'issues')
  unmount()
})

test('文档事件：服务端编辑后直接清掉 run，胶囊仍停在 stale 而不是 idle', () => {
  const store = createWorkbenchStore()
  let run = sampleRun()
  const source = {
    document: () => sampleDocument(),
    result: () => run,
    get stale() {
      return false
    },
    documentIssues: () => [],
    on: () => () => {},
  }
  store.connect(source)
  assert.equal(store.state.analysisStatus.phase, 'done')

  // 真实 /api/struct/members 编辑后，某些服务端会立即让 result 失效。
  run = undefined
  store.applyEvent(STRUCT_EVENTS.documentChanged, { invalidated: ['result'] })
  assert.equal(store.state.analysisStatus.phase, 'stale')
  assert.equal(store.state.stale, true)
  assert.equal(store.state.analysisStatus.elapsedMs, null)
})

test('取消：cancelled 是独立阶段（不是 failed），胶囊与文案都显示「已取消」', () => {
  assert.ok(ANALYSIS_PHASES.includes('cancelled'), '状态机必须能表达"用户主动停止"')
  const described = describeAnalysisStatus({ phase: 'cancelled', elapsedMs: 1630 })
  assert.equal(described.phase, 'cancelled')
  // 取消是用户意图：warn（停下来了）而不是 error（出错了）。
  assert.equal(described.tone, 'warn')
  assert.match(described.label, /已取消/)
  assert.match(described.ribbonTitle, /已取消/)
  assert.equal(described.progress, false)
  assert.equal(described.errors, 0, '取消不产生错误计数')
})

test('store.cancelSolve：solving → cancelled，保留耗时、清掉错误原文', () => {
  const store = connectedStore()
  store.beginSolve({ totalCases: 2 })
  assert.equal(store.state.analysisStatus.phase, 'solving')
  store.failSolve('上一次的错误')
  assert.equal(store.state.analysisStatus.phase, 'failed')
  store.beginSolve({ totalCases: 2 })
  store.cancelSolve({ elapsedMs: 1234 })
  assert.equal(store.state.analysisStatus.phase, 'cancelled')
  assert.equal(store.state.analysisStatus.elapsedMs, 1234)
  assert.equal(store.state.analysisStatus.message, null)
})
