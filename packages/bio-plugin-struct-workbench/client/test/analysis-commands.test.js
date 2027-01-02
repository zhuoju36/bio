/**
 * 「分析」页命令的单元测试（`node --test`，替身 api / source / store）。
 *
 * 钉住的决策点：
 *
 *  1. **注册契约**：id / tab / group / order 与骨架占位一致；`settings` 是无 `run`
 *     的显式占位（tooltip 指向设置抽屉）；
 *  2. **求解**：走 `source.run`（缺则 `source.solve`），状态栏报耗时 + 输入哈希；
 *     失败**原样**显示服务端消息；求解期间 `enabled()` 为 false 且并发调用只发一次；
 *  3. **逐阶段**：文档没有 `documentStages` 时**不发请求**；
 *  4. **模型检查**：`check()` 与 `documentIssues()` 两条来源；0 问题也说"0 个问题"；
 *  5. **平衡校核**：没有结果只说"先求解"；有结果才打开结果面板 + 滚动 + flash。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BALANCE_SECTION_SELECTOR,
  RESULT_VIEW_EVENT,
  RESULTS_PANEL_ID,
  countIssueSeverities,
  createAnalysisCommands,
  flashElement,
  formatIssueCounts,
  formatModelCheckMessage,
  formatSolveStatus,
  isCleanSolve,
  resolveSourceMethod,
  revealBalanceSection,
  revealCleanSolve,
} from '../analysis-commands.js'
import { CASE_SET_EVENT } from '../case-commands.js'
import { translate } from '../i18n.js'
import { resetSolveDialogForTests } from '../solve-dialog.js'
import { inactiveMemberIds, readStages } from '../stages.js'
import { click, createStubDocument, findByClass, findByTag } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

function findAllCheckboxes(root) {
  return findByTag(root, 'input').filter((input) => input.type === 'checkbox')
}

/* ────────────────────────────── 夹具 ────────────────────────────── */

function createApi() {
  const notifications = []
  const statuses = []
  const opened = []
  const tabs = []
  let refreshes = 0
  const api = {
    notify(message, kind = 'info') {
      notifications.push({ message, kind })
    },
    setStatus(text) {
      statuses.push(text)
    },
    shell: {
      ribbon: {
        refresh() {
          refreshes += 1
        },
        setActiveTab(id) {
          tabs.push(id)
        },
      },
      openPanel(id) {
        opened.push(id)
      },
    },
  }
  return { api, notifications, statuses, opened, tabs, refreshCount: () => refreshes }
}

/**
 * 与平台同形的非模态对话框句柄（只够求解模态渲染 + 记录 close() 次数）。
 *
 * `solve-dialog.js` 在没有 `api.openDialog` 时也会跑（只是不画窗口），
 * P7.15 要断言"自动关闭"就必须真的有一个窗口可关。
 */
function createDialogHost() {
  let closes = 0
  const api = {
    notify: () => {},
    openDialog() {
      const doc = createStubDocument()
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('div')
      const handle = {
        root,
        body,
        footer,
        close() {
          closes += 1
          return true
        },
      }
      return handle
    },
  }
  return { api, closeCount: () => closes }
}

function createStore({
  document = sampleDocument(),
  run,
  stale = false,
  selection = null,
  documentIssues,
  warnings,
} = {}) {
  const refreshes = { count: 0 }
  // 分析状态机的**命令层替身**：这里只记录迁移（状态机本身在
  // analysis-status.test.js 用真实 store 覆盖），让命令测试能断言
  // "求解开始/成功/失败时有没有写对状态"，而不必挂整个 store。
  const analysisStatus = {
    phase: 'idle',
    startedAt: null,
    elapsedMs: null,
    totalCases: null,
    completedCases: null,
    warnings: 0,
    errors: 0,
    issuesKnown: false,
    message: null,
    caseName: null,
    updatedAt: 0,
  }
  const store = {
    state: {
      document,
      run,
      stale,
      selection,
      documentIssues,
      warnings,
      analysisStatus,
      solveError: null,
    },
    refreshes,
    refresh() {
      refreshes.count += 1
    },
    beginSolve(options = {}) {
      Object.assign(analysisStatus, {
        phase: 'solving',
        startedAt: 1,
        elapsedMs: null,
        totalCases: options.totalCases ?? null,
        completedCases: 0,
        warnings: 0,
        errors: 0,
        message: null,
        caseName: options.caseName ?? null,
        updatedAt: 1,
      })
    },
    completeSolve(outcome = {}) {
      // 与真实 store 同口径：问题计数来自 `state.documentIssues`；数据源没给
      // 清单时 `issuesKnown=false`（P7.15 的"不知道就不自动关"依赖它）。
      const issues = store.state.documentIssues
      const counts = Array.isArray(issues) ? countIssueSeverities(issues) : null
      Object.assign(analysisStatus, {
        phase: 'done',
        elapsedMs: outcome.elapsedMs ?? null,
        warnings: Number.isInteger(outcome.warnings)
          ? outcome.warnings
          : (counts?.warning ?? 0),
        errors: Number.isInteger(outcome.errors) ? outcome.errors : (counts?.error ?? 0),
        issuesKnown:
          typeof outcome.issuesKnown === 'boolean'
            ? outcome.issuesKnown
            : counts !== null,
        message: null,
        updatedAt: 2,
      })
    },
    failSolve(message, outcome = {}) {
      Object.assign(analysisStatus, {
        phase: 'failed',
        elapsedMs: outcome.elapsedMs ?? null,
        message: typeof message === 'string' && message !== '' ? message : null,
        updatedAt: 2,
      })
    },
    markAnalysisStale(reason) {
      analysisStatus.phase = 'stale'
      analysisStatus.message = reason ?? null
      analysisStatus.updatedAt = 2
    },
    resetAnalysisStatus() {
      analysisStatus.phase = 'idle'
      analysisStatus.message = null
      analysisStatus.updatedAt = 2
    },
    setSolveError(message) {
      const next = typeof message === 'string' && message !== '' ? message : null
      store.state.solveError = next
      if (next !== null) {
        analysisStatus.phase = 'failed'
        analysisStatus.message = next
      } else if (analysisStatus.phase === 'failed') {
        analysisStatus.phase = 'idle'
        analysisStatus.message = null
      }
    },
  }
  return store
}

function stagedDocument() {
  return sampleDocument({
    documentStages: [
      { id: 70, name: '一层施工', activates: [1, 2] },
      { id: 71, name: '二层施工', activates: [3] },
      { id: 72, name: '楼面', activates: [4] },
    ],
  })
}

/** 造一个可手动 resolve 的 promise（测并发重入）。 */
function deferred() {
  let resolve
  let reject
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

/* ────────────────────────────── 纯函数 ────────────────────────────── */

test('阶段活动集：未激活 = 文档成员 − 前 k 阶段并集；阶段不存在返回全部激活', () => {
  const document = stagedDocument()
  assert.equal(readStages(document).length, 3)
  // 阶段 70（index 0）只激活构件 1、2 → 3、4 是幽灵。
  assert.deepEqual(inactiveMemberIds(document, 70), [3, 4])
  // 阶段 71 是前两阶段并集（1、2、3）→ 只有 4 是幽灵。
  assert.deepEqual(inactiveMemberIds(document, 71), [4])
  // 未知阶段 = 没有筛选（不是"全部未激活"）。
  assert.deepEqual(inactiveMemberIds(document, 999), [])
  // 畸形输入不抛异常。
  assert.deepEqual(inactiveMemberIds(null, 1), [])
  assert.deepEqual(inactiveMemberIds({ members: 'not-an-array' }, 1), [])
  assert.deepEqual(
    inactiveMemberIds({ members: [{ id: 1 }, { id: null }, { id: Number.NaN }], documentStages: [] }, 1),
    [],
  )
})

test('countIssueSeverities：未知/畸形条目不并入 info，单独计数', () => {
  const counts = countIssueSeverities([
    { severity: 'error' },
    { severity: 'warning' },
    { severity: 'warning' },
    { severity: 'info' },
    { severity: 'fatal' },
    null,
    'error',
  ])
  assert.deepEqual(counts, { error: 1, warning: 2, info: 1, other: 3 })
  assert.equal(formatIssueCounts(counts), 'error 1 · warning 2 · info 1 · 其他 3')
  // 非数组不抛异常。
  assert.deepEqual(countIssueSeverities(undefined), { error: 0, warning: 0, info: 0, other: 0 })
})

test('formatModelCheckMessage：0 问题也要说"0 个问题"', () => {
  assert.equal(
    formatModelCheckMessage([]),
    '模型检查：0 个问题（error 0 · warning 0 · info 0）',
  )
  assert.match(
    formatModelCheckMessage([{ severity: 'error' }, { severity: 'warning' }]),
    /error 1 · warning 1 · info 0/,
  )
})

test('formatSolveStatus：只报耗时与提示数，不再报输入哈希', () => {
  // 状态栏不许出现哈希：哈希是排障信息，由右栏结果面板承担（审计条目 ①）。
  assert.equal(formatSolveStatus(123.4, 5), '求解 123 ms · ⚠ 5 个提示')
  assert.doesNotMatch(formatSolveStatus(123.4, 5), /输入哈希/)
  // 提示数未知（undefined）= 不知道，不编造 0。
  assert.equal(formatSolveStatus(0, undefined), '求解 0 ms')
  assert.equal(formatSolveStatus(Number.NaN, undefined), '求解 — ms')
})

test('resolveSourceMethod：按优先顺序找到第一个函数并保留 this', () => {
  const source = {
    marker: 'source',
    run() {
      return this.marker
    },
    solve() {
      return 'solve'
    },
  }
  const entry = resolveSourceMethod(source, ['run', 'solve'])
  assert.equal(entry.name, 'run')
  assert.equal(entry.call(), 'source')
  assert.equal(resolveSourceMethod({}, ['run']), undefined)
  assert.equal(resolveSourceMethod(null, ['run']), undefined)
})

test('flashElement：短暂改 outline，然后恢复原值', () => {
  const style = { outline: '1px dotted red', outlineOffset: '3px' }
  const element = { style }
  const scheduled = []
  assert.equal(
    flashElement(element, {
      schedule: (fn) => scheduled.push(fn),
      duration: 1200,
    }),
    true,
  )
  assert.equal(style.outline, '2px solid #4cc2ff')
  scheduled[0]()
  assert.equal(style.outline, '1px dotted red')
  assert.equal(style.outlineOffset, '3px')
  // 畸形元素不抛异常。
  assert.equal(flashElement(null), false)
  assert.equal(flashElement({}), false)
})

test('revealBalanceSection：打开结果面板、滚动分区并 flash；找不到分区返回 false', () => {
  const { api, opened } = createApi()
  const scrolls = []
  const element = {
    style: {},
    scrollIntoView(options) {
      scrolls.push(options)
    },
  }
  const doc = {
    querySelector(selector) {
      assert.equal(selector, BALANCE_SECTION_SELECTOR)
      return element
    },
  }
  assert.equal(revealBalanceSection(api, doc, { schedule: () => {} }), true)
  assert.deepEqual(opened, [RESULTS_PANEL_ID])
  assert.equal(scrolls.length, 1)
  assert.equal(scrolls[0].block, 'center')

  const missing = revealBalanceSection(api, { querySelector: () => null })
  assert.equal(missing, false)
})

/* ────────────────────────────── 注册契约 ────────────────────────────── */

test('命令注册：5 条分析命令的 id / tab / group / order（Ribbon 不含直接分析按钮，状态已搬去状态栏）', () => {
  const { api } = createApi()
  const store = createStore()
  const { commands } = createAnalysisCommands({
    api,
    source: {},
    store,
  })
  const byId = new Map(commands.map((command) => [command.id, command]))
  assert.equal(byId.size, 5)
  const expected = [
    ['struct.analysis.solve-cases', 'solve', 'workbench.group.solve', 12],
    ['struct.analysis.solve-staged', 'solve', 'workbench.group.solve', 13],
    ['struct.analysis.settings', 'solve', 'workbench.group.solve', 14],
    // 检查组 order 1/2 < 求解组 12–14：分析页必须是「检查 → 求解」。
    ['struct.analysis.model-check', 'check', 'workbench.group.check', 1],
    ['struct.analysis.balance-check', 'check', 'workbench.group.check', 2],
  ]
  for (const [id, group, labelKey, order] of expected) {
    const command = byId.get(id)
    assert.ok(command !== undefined, `缺少命令 ${id}`)
    assert.equal(command.tab, 'analysis')
    assert.equal(command.group, group)
    // 组名从词条读，测试不硬编码语言。
    assert.equal(command.groupLabel(), translate('zh-CN', labelKey))
    assert.equal(command.order, order)
  }
  // 4 条真命令 + 1 个显式占位；求解状态不再是功能区命令。
  assert.equal(byId.get('struct.analysis.settings').run, undefined)
  assert.equal(
    byId.get('struct.analysis.settings').planned,
    '本轮未实现；可用右上角设置抽屉。',
  )
  assert.equal(byId.has('struct.analysis.solve'), false, '分析 Ribbon 不保留直接全量求解按钮')
  assert.equal(byId.has('struct.analysis.solve-case'), false, '分析 Ribbon 不保留直接运行选中工况按钮')
  assert.equal(typeof byId.get('struct.analysis.solve-cases').run, 'function')
  assert.equal(byId.get('struct.analysis.solve-cases').shortcut, 'F5')
  assert.equal(byId.get('struct.analysis.solve-cases').title(), translate('zh-CN', 'workbench.analysis.solveCases'))
  assert.equal(byId.get('struct.analysis.solve-cases').title(), '运行分析')
  assert.match(byId.get('struct.analysis.solve-cases').icon, /M8 5l11 7-11 7z/, '运行分析使用右三角 Play 图标')
  assert.equal(byId.has('struct.analysis.status'), false, '状态项不能继续注册到功能区')
})

test('状态项：id/commandId 沿用旧命令 id，文案/颜色/点击落点与旧胶囊同源', () => {
  const { api, notifications } = createApi()
  const store = createStore()
  const { statusItem } = createAnalysisCommands({ api, source: {}, store })

  // p114 等验收脚本按这个 data-command 找状态项，id 不能改。
  assert.equal(statusItem.id, 'struct.analysis.status')
  assert.equal(statusItem.commandId, 'struct.analysis.status')
  assert.equal(statusItem.order, 0, '求解状态排在模型锁之前')
  assert.equal(statusItem.text(), '尚未求解')
  assert.equal(statusItem.tone(), 'muted')

  // 完成 + 耗时；warning 时用 warn 并且文案说明有几条。
  store.state.analysisStatus.phase = 'done'
  store.state.analysisStatus.elapsedMs = 66
  store.state.analysisStatus.issuesKnown = true
  store.state.analysisStatus.warnings = 0
  assert.equal(statusItem.text(), '求解完成 · 66 ms')
  assert.equal(statusItem.tone(), 'ok')

  store.state.analysisStatus.warnings = 2
  assert.match(statusItem.text(), /求解完成 · 2 条警告 · 66 ms/)
  assert.equal(statusItem.tone(), 'warn')

  // 失败：原文进 tooltip（不改写），状态行只说"求解失败"。
  store.state.analysisStatus.phase = 'failed'
  store.state.analysisStatus.message = '构件 #7 的截面不存在'
  assert.equal(statusItem.text(), '求解失败')
  assert.equal(statusItem.title(), '构件 #7 的截面不存在')
  assert.equal(statusItem.tone(), 'error')

  // 求解中禁用（旧胶囊同样禁用）；完成/失败可点。
  store.state.analysisStatus.phase = 'solving'
  assert.equal(statusItem.enabled(), false)
  store.state.analysisStatus.phase = 'stale'
  assert.equal(statusItem.enabled(), true)
  assert.equal(statusItem.text(), '结果已过期 · 模型已修改')

  // 点击复用同一个 activateStatus：未求解时给出可操作提示（不是什么都不发生）。
  store.state.analysisStatus.phase = 'idle'
  notifications.length = 0
  statusItem.onClick()
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].message, /还没有求解结果/)
})

/* ────────────────────────────── 求解 ────────────────────────────── */
/* ────────────────────────────── 求解 ────────────────────────────── */

test('求解：调 source.run，状态机写 done + 耗时，不重复写底栏小字', async () => {
  const { api, notifications, statuses } = createApi()
  const store = createStore({ documentIssues: [{}, {}] })
  const calls = []
  const source = {
    run() {
      calls.push('run')
      return { elapsedMs: 123, inputHash: 'abcd1234' }
    },
  }
  const controller = createAnalysisCommands({ api, source, store })
  assert.equal(await controller.solve(), true)
  assert.deepEqual(calls, ['run'])
  assert.equal(store.state.analysisStatus.phase, 'done')
  assert.equal(store.state.analysisStatus.elapsedMs, 123)
  // 按 CTO 收窄：求解结果只在功能区胶囊呈现，不再写底栏状态小字。
  assert.deepEqual(statuses, [])
  assert.equal(store.refreshes.count, 1)
  assert.deepEqual(notifications, [])
})

test('isCleanSolve：done + issuesKnown + 0 warning/0 error 才算干净', () => {
  const clean = { phase: 'done', issuesKnown: true, warnings: 0, errors: 0 }
  assert.equal(isCleanSolve(clean), true)
  // 每一条都是必要条件：缺一不可。
  assert.equal(isCleanSolve({ ...clean, phase: 'solving' }), false)
  assert.equal(isCleanSolve({ ...clean, phase: 'failed' }), false)
  assert.equal(isCleanSolve({ ...clean, issuesKnown: false }), false)
  assert.equal(isCleanSolve({ ...clean, warnings: 1 }), false)
  assert.equal(isCleanSolve({ ...clean, errors: 1 }), false)
  // 畸形输入不抛。
  for (const value of [undefined, null, {}, 'done', 42]) {
    assert.equal(isCleanSolve(value), false, `畸形状态 ${String(value)} 不能算干净`)
  }
})

test('revealCleanSolve：顺序 close → 切「结果」页 → 派发 deformation；缺能力不抛', () => {
  const order = []
  const target = new EventTarget()
  target.addEventListener(RESULT_VIEW_EVENT, (event) => {
    order.push(`event:${event.detail?.view}`)
  })
  const dispatched = revealCleanSolve({
    api: {
      shell: {
        ribbon: {
          setActiveTab: (id) => order.push(`tab:${id}`),
        },
      },
    },
    session: { close: () => order.push('close') },
    targetWindow: target,
  })
  assert.equal(dispatched, true)
  assert.deepEqual(order, ['close', 'tab:result', 'event:deformation'])

  // 宿主能力缺失：不抛、不假装派发。
  assert.equal(revealCleanSolve({}), false)
  // 关闭抛错不阻断切页与事件（结果已经入库，窗口关不掉只是小问题）。
  const fallback = []
  assert.equal(
    revealCleanSolve({
      api: { shell: { ribbon: { setActiveTab: (id) => fallback.push(id) } } },
      session: {
        close() {
          throw new Error('dialog gone')
        },
      },
      targetWindow: (() => {
        const fake = new EventTarget()
        fake.addEventListener(RESULT_VIEW_EVENT, () => fallback.push('event'))
        return fake
      })(),
    }),
    true,
  )
  assert.deepEqual(fallback, ['result', 'event'])
})

test('自动收尾：干净求解 → 关对话框、切「结果」页、派发 deformation（不额外 toast）', async () => {
  const { api, notifications, tabs } = createApi()
  const host = createDialogHost()
  const events = []
  const target = new EventTarget()
  target.addEventListener(RESULT_VIEW_EVENT, (event) => events.push(event.detail))

  const store = createStore({ documentIssues: [] })
  const controller = createAnalysisCommands({
    api: { ...api, openDialog: host.api.openDialog },
    source: { run: () => ({ elapsedMs: 5 }) },
    store,
    targetWindow: target,
  })
  assert.equal(await controller.solve(), true)
  assert.equal(host.closeCount(), 1, '对话框自动关闭（日志缓存保留，胶囊仍可重开）')
  assert.deepEqual(tabs, ['result'], '功能区切到「结果」页')
  assert.deepEqual(events, [{ view: 'deformation' }], '请视口显示变形')
  assert.deepEqual(notifications, [], '状态栏已显示结果：不额外弹提示')
})

test('自动收尾边界：有 warning 时对话框保留、不切页、不切变形', async () => {
  for (const issues of [
    [{ severity: 'warning' }],
    [{ severity: 'error' }],
  ]) {
    const { api, tabs } = createApi()
    const host = createDialogHost()
    const events = []
    const target = new EventTarget()
    target.addEventListener(RESULT_VIEW_EVENT, (event) => events.push(event.detail))
    const store = createStore({ documentIssues: issues })
    const controller = createAnalysisCommands({
      api: { ...api, openDialog: host.api.openDialog },
      source: { run: () => ({ elapsedMs: 3 }) },
      store,
      targetWindow: target,
    })
    assert.equal(await controller.solve(), true)
    assert.equal(host.closeCount(), 0, '有 warning/error 不自动关')
    assert.deepEqual(tabs, [], '不自动切「结果」页')
    assert.deepEqual(events, [], '不自动切变形')
  }
})

test('自动收尾边界：issuesKnown=false（数据源没给清单）保守不动', async () => {
  const { api, tabs } = createApi()
  const host = createDialogHost()
  const events = []
  const target = new EventTarget()
  target.addEventListener(RESULT_VIEW_EVENT, (event) => events.push(event.detail))
  const store = createStore() // documentIssues 为 undefined
  const controller = createAnalysisCommands({
    api: { ...api, openDialog: host.api.openDialog },
    source: { run: () => ({ elapsedMs: 3 }) },
    store,
    targetWindow: target,
  })
  assert.equal(await controller.solve(), true)
  assert.equal(store.state.analysisStatus.issuesKnown, false)
  assert.equal(host.closeCount(), 0, '不知道有没有问题就不自动关')
  assert.deepEqual(tabs, [])
  assert.deepEqual(events, [])
})

test('自动收尾边界：求解失败 → 保留对话框并显示原文，不切变形', async () => {
  const { api, tabs } = createApi()
  const host = createDialogHost()
  const events = []
  const target = new EventTarget()
  target.addEventListener(RESULT_VIEW_EVENT, (event) => events.push(event.detail))
  const store = createStore({ documentIssues: [] })
  const controller = createAnalysisCommands({
    api: { ...api, openDialog: host.api.openDialog },
    source: {
      run() {
        throw new Error('构件 #7 的截面不存在')
      },
    },
    store,
    targetWindow: target,
  })
  assert.equal(await controller.solve(), false)
  assert.equal(host.closeCount(), 0)
  assert.deepEqual(tabs, [])
  assert.deepEqual(events, [])
  assert.equal(store.state.analysisStatus.phase, 'failed')
})

test('自动收尾：逐阶段干净求解也切结果页，默认切到最后阶段', async () => {
  const { api, tabs } = createApi()
  const host = createDialogHost()
  const events = []
  const cases = []
  const target = new EventTarget()
  target.addEventListener(RESULT_VIEW_EVENT, (event) => events.push(event.detail))
  target.addEventListener(CASE_SET_EVENT, (event) => cases.push(event.detail))
  const store = createStore({ document: stagedDocument(), documentIssues: [] })
  const controller = createAnalysisCommands({
    api: { ...api, openDialog: host.api.openDialog },
    source: { runStaged: () => ({ elapsedMs: 9, stages: [{ name: '一层' }, { name: '二层' }] }) },
    store,
    targetWindow: target,
  })
  assert.equal(await controller.solveStaged(), true)
  assert.equal(host.closeCount(), 1, '阶段结果已有结果页投影，干净的阶段求解可收尾')
  assert.deepEqual(tabs, ['result'])
  assert.deepEqual(events, [{ view: 'deformation' }])
  assert.deepEqual(cases, [{ caseName: '二层' }], '默认回到最后一个阶段（完成态）')
})



test('求解：没有 run 时回退 source.solve', async () => {
  const { api } = createApi()
  const calls = []
  const source = {
    solve() {
      calls.push('solve')
      return { elapsedMs: 7, inputHash: 'h' }
    },
  }
  const controller = createAnalysisCommands({ api, source, store: createStore() })
  assert.equal(await controller.solve(), true)
  assert.deepEqual(calls, ['solve'])
})

test('求解：仅含施工阶段工况时自动走逐阶段入口', async () => {
  const { api } = createApi()
  let normalCalls = 0
  let stagedCalls = 0
  // 视图层只认类型；stage spec 仍按 v8 形状带上阶段，确保命令层能识别。
  const document = sampleDocument({
    loadCases: [
      {
        name: '三阶段施工',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages: [{ name: '一层施工' }] },
      },
    ],
  })
  const controller = createAnalysisCommands({
    api,
    store: createStore({ document, documentIssues: [] }),
    source: {
      run() {
        normalCalls += 1
        return { cases: [] }
      },
      runStaged() {
        stagedCalls += 1
        return { stages: [{ name: '一层施工' }], elapsedMs: 3 }
      },
    },
  })
  assert.equal(await controller.solve(), true)
  assert.equal(normalCalls, 0, '普通求解不得把施工阶段当单工况发给 /api/solve')
  assert.equal(stagedCalls, 1)
})

test('运行选中工况：选中施工阶段工况时也走逐阶段入口', async () => {
  const { api } = createApi()
  let normalCalls = 0
  let stagedCalls = 0
  const document = sampleDocument({
    loadCases: [
      { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } },
      {
        name: '三阶段施工',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages: [{ name: '一层施工' }] },
      },
    ],
  })
  const controller = createAnalysisCommands({
    api,
    store: createStore({ document, documentIssues: [] }),
    source: {
      run() {
        normalCalls += 1
        return { cases: [] }
      },
      runStaged() {
        stagedCalls += 1
        return { stages: [{ name: '一层施工' }], elapsedMs: 3 }
      },
    },
  })
  assert.equal(await controller.solveCase('三阶段施工'), true)
  assert.equal(normalCalls, 0)
  assert.equal(stagedCalls, 1)
})

test('求解失败：状态机保留**服务端原文**，不额外弹 toast', async () => {
  const { api, notifications, statuses } = createApi()
  const source = {
    run() {
      throw new Error('构件 #7 的截面不存在：请先在「定义 → 截面」补上')
    },
  }
  const store = createStore()
  const controller = createAnalysisCommands({ api, source, store })
  assert.equal(await controller.solve(), false)
  assert.deepEqual(notifications, [], '失败原文由胶囊/结果面板承载，不再弹会被盖掉的 toast')
  assert.equal(store.state.analysisStatus.phase, 'failed')
  assert.equal(
    store.state.analysisStatus.message,
    '构件 #7 的截面不存在：请先在「定义 → 截面」补上',
  )
  assert.equal(store.state.solveError, '构件 #7 的截面不存在：请先在「定义 → 截面」补上')
  assert.deepEqual(statuses, [])
})

test('求解：数据源没有入口时明说缺哪个方法', async () => {
  const { api, notifications } = createApi()
  const controller = createAnalysisCommands({ api, source: {}, store: createStore() })
  assert.equal(await controller.solve(), false)
  assert.match(notifications[0].message, /source\.run \/ source\.solve/)
})

test('求解 busy：enabled() 为 false，并发调用只发一次请求，结束后恢复', async () => {
  const { api } = createApi()
  const gate = deferred()
  let calls = 0
  const source = {
    run() {
      calls += 1
      return gate.promise
    },
  }
  const controller = createAnalysisCommands({ api, source, store: createStore() })
  const solveCommand = controller.commands.find((item) => item.id === 'struct.analysis.solve-cases')

  const first = controller.solve()
  const second = controller.solve()
  assert.equal(await second, false, '第二次点击必须被吞掉')
  assert.equal(calls, 1)
  assert.equal(controller.isRunning(), true)
  assert.equal(solveCommand.enabled(), false)
  assert.match(solveCommand.disabledReason(), /正在求解/)

  gate.resolve({ elapsedMs: 5, inputHash: 'h' })
  assert.equal(await first, true)
  assert.equal(controller.isRunning(), false)
  assert.equal(solveCommand.enabled(), true)
})

test('批量求解：caseNames 原样交给 source.run，不派发单工况选择事件', async () => {
  const { api } = createApi()
  const store = createStore({ documentIssues: [] })
  const captured = []
  const caseEvents = []
  const target = new EventTarget()
  target.addEventListener(CASE_SET_EVENT, (event) => caseEvents.push(event.detail))
  const controller = createAnalysisCommands({
    api,
    source: {
      run(options) {
        captured.push(options)
        return { elapsedMs: 8, inputHash: 'batch-hash' }
      },
    },
    store,
    targetWindow: target,
  })
  assert.equal(await controller.solve({ caseNames: ['恒载', '风载'] }), true)
  assert.deepEqual(captured, [{ caseNames: ['恒载', '风载'] }])
  assert.deepEqual(caseEvents, [], '批量求解不把其中一条冒充成“当前选中工况”')
  assert.equal(store.state.analysisStatus.totalCases, 2)
})

test('批量求解：空数组 / 与 caseName 同时给出都在本地拒绝，不发请求', async () => {
  const { api, notifications } = createApi()
  let calls = 0
  const controller = createAnalysisCommands({
    api,
    source: {
      run() {
        calls += 1
        return {}
      },
    },
    store: createStore(),
  })
  assert.equal(await controller.solve({ caseNames: [] }), false)
  assert.equal(await controller.solve({ caseName: '恒载', caseNames: ['风载'] }), false)
  assert.equal(calls, 0)
  assert.equal(notifications.length, 2)
  assert.match(notifications[0].message, /批量工况选择无效/)
  assert.match(notifications[1].message, /不要同时提交单工况与批量选择/)
})

test('批量求解：选中施工阶段工况时明确拒绝，不偷偷改走逐阶段', async () => {
  const { api, notifications } = createApi()
  let normalCalls = 0
  let stagedCalls = 0
  const document = sampleDocument({
    loadCases: [
      { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } },
      {
        name: '三阶段施工',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages: [{ name: '一层施工' }] },
      },
    ],
  })
  const controller = createAnalysisCommands({
    api,
    source: {
      run() {
        normalCalls += 1
        return {}
      },
      runStaged() {
        stagedCalls += 1
        return {}
      },
    },
    store: createStore({ document }),
  })
  assert.equal(await controller.solve({ caseNames: ['恒载', '三阶段施工'] }), false)
  assert.equal(normalCalls, 0)
  assert.equal(stagedCalls, 0)
  assert.match(notifications[0].message, /逐阶段求解/)
})

test('选择工况求解：确认弹窗默认勾选的工况 → 批量 source.run', async () => {
  const { api, notifications } = createApi()
  const handles = []
  const openDialog = {
    notify: () => {},
    openDialog(options) {
      const doc = createStubDocument()
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('div')
      const handle = {
        options,
        root,
        body,
        footer,
        close() {
          options.onClose?.()
          return true
        },
      }
      handles.push(handle)
      return handle
    },
  }
  const captured = []
  const controller = createAnalysisCommands({
    api: { ...api, openDialog: openDialog.openDialog },
    source: {
      run(options) {
        captured.push(options)
        return { elapsedMs: 8, inputHash: 'h' }
      },
    },
    store: createStore({ documentIssues: [] }),
  })
  const pending = controller.solveCases()
  const picker = handles[0]
  assert.ok(picker !== undefined, '应打开工况选择窗口')
  const confirm = findByClass(picker.footer, 'bio-case-run-confirm')[0]
  assert.ok(confirm !== undefined)
  click(confirm)
  assert.equal(await pending, true)
  assert.deepEqual(captured, [
    { caseNames: ['恒载', '风载', '恒载+风载'] },
  ])
  assert.deepEqual(notifications, [])
})

/* ─────────────────────────── 逐阶段求解 ─────────────────────────── */

test('逐阶段：文档没有施工阶段时不发请求', async () => {
  const { api, notifications, statuses } = createApi()
  let calls = 0
  const source = {
    runStaged() {
      calls += 1
      return { stages: [] }
    },
  }
  const controller = createAnalysisCommands({ api, source, store: createStore() })
  assert.equal(await controller.solveStaged(), false)
  assert.equal(calls, 0, '没有阶段时不得发请求')
  assert.match(notifications[0].message, /当前文档没有施工阶段/)
  assert.deepEqual(statuses, [])
})

test('逐阶段：有阶段时调 runStaged，状态机写 done + 耗时', async () => {
  const { api, statuses } = createApi()
  let calls = 0
  const source = {
    runStaged() {
      calls += 1
      return { stages: [{}, {}], elapsedMs: 42, inputHash: 'stg-hash' }
    },
  }
  const store = createStore({ document: stagedDocument(), documentIssues: [{}] })
  const controller = createAnalysisCommands({ api, source, store })
  assert.equal(await controller.solveStaged(), true)
  assert.equal(calls, 1)
  assert.equal(store.state.analysisStatus.phase, 'done')
  assert.equal(store.state.analysisStatus.elapsedMs, 42)
  assert.deepEqual(statuses, [])
})

test('逐阶段：宿主没有入口时明说缺哪个方法', async () => {
  const { api, notifications } = createApi()
  const controller = createAnalysisCommands({
    api,
    source: {},
    store: createStore({ document: stagedDocument() }),
  })
  assert.equal(await controller.solveStaged(), false)
  assert.match(notifications[0].message, /source\.runStaged \/ source\.solveStaged/)
})

/* ─────────────────────────── 模型检查 ─────────────────────────── */

test('模型检查：调 check()，输出 error/warning/info 三项计数', async () => {
  const { api, notifications } = createApi()
  const source = {
    check() {
      return {
        ok: false,
        issues: [
          { severity: 'error' },
          { severity: 'warning' },
          { severity: 'warning' },
          { severity: 'info' },
        ],
      }
    },
  }
  const controller = createAnalysisCommands({ api, source, store: createStore() })
  const counts = await controller.modelCheck()
  assert.deepEqual(counts, { error: 1, warning: 2, info: 1, other: 0 })
  assert.equal(
    notifications[0].message,
    '模型检查：4 个问题（error 1 · warning 2 · info 1）',
  )
  assert.equal(notifications[0].kind, 'error')
})

test('模型检查：0 问题也明确说"0 个问题"（info 级提示）', async () => {
  const { api, notifications } = createApi()
  const controller = createAnalysisCommands({
    api,
    source: { check: () => ({ ok: true, issues: [] }) },
    store: createStore(),
  })
  await controller.modelCheck()
  assert.equal(
    notifications[0].message,
    '模型检查：0 个问题（error 0 · warning 0 · info 0）',
  )
  assert.equal(notifications[0].kind, 'info')
})

test('模型检查：没有 check 时回退到快照的 documentIssues', async () => {
  const { api, notifications } = createApi()
  const source = {
    documentIssues: () => [{ severity: 'warning' }],
  }
  const controller = createAnalysisCommands({ api, source, store: createStore() })
  const counts = await controller.modelCheck()
  assert.deepEqual(counts, { error: 0, warning: 1, info: 0, other: 0 })
  assert.match(notifications[0].message, /warning 1/)
})

test('模型检查：派生自动忽略荷载的 warning 也并入检查结果', async () => {
  const { api, notifications } = createApi()
  const source = { check: () => ({ ok: true, issues: [] }) }
  const controller = createAnalysisCommands({
    api,
    source,
    store: createStore({
      warnings: [
        {
          code: 'temperature-load-auto-ignored',
          severity: 'warning',
          message: '样式 T+ 的 loads[0] 在构件 7 上被自动忽略：只导荷面没有派生单元。',
          member: 7,
        },
      ],
    }),
  })
  const counts = await controller.modelCheck()
  assert.deepEqual(counts, { error: 0, warning: 1, info: 0, other: 0 })
  assert.match(notifications[0].message, /warning 1/)
})

test('模型检查：check() 抛错时原样显示服务端消息', async () => {
  const { api, notifications } = createApi()
  const controller = createAnalysisCommands({
    api,
    source: {
      check() {
        throw new Error('文档尚未打开，无法检查')
      },
    },
    store: createStore(),
  })
  await controller.modelCheck()
  assert.deepEqual(notifications, [
    { message: '文档尚未打开，无法检查', kind: 'error' },
  ])
})

test('模型检查：返回值既不是数组也没有 issues 字段时显式报错', async () => {
  const { api, notifications } = createApi()
  const controller = createAnalysisCommands({
    api,
    source: { check: () => ({ ok: true }) },
    store: createStore(),
  })
  await controller.modelCheck()
  assert.match(notifications[0].message, /没有返回问题清单/)
})

/* ─────────────────────────── 平衡校核 ─────────────────────────── */

test('平衡校核：没有结果时只说"先求解"，不打开面板', () => {
  const { api, notifications, opened } = createApi()
  const controller = createAnalysisCommands({ api, source: {}, store: createStore() })
  assert.equal(controller.balanceCheck(), false)
  assert.match(notifications[0].message, /先求解/)
  assert.deepEqual(opened, [])
})

test('平衡校核：有结果时打开结果面板、滚到分区并 flash', () => {
  const { api, opened } = createApi()
  const scrolls = []
  const element = {
    style: {},
    scrollIntoView(options) {
      scrolls.push(options)
    },
  }
  const fakeDocument = {
    querySelector: () => element,
  }
  const previous = globalThis.document
  globalThis.document = fakeDocument
  try {
    const controller = createAnalysisCommands({
      api,
      source: {},
      store: createStore({ run: { inputHash: 'h' }, stale: false }),
      schedule: () => {},
    })
    assert.equal(controller.balanceCheck(), true)
    assert.deepEqual(opened, [RESULTS_PANEL_ID])
    assert.equal(scrolls.length, 1)
    assert.equal(element.style.outline, '2px solid #4cc2ff')
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
})

test('平衡校核：结果已过期时按"先求解"处理', () => {
  const { api, notifications } = createApi()
  const controller = createAnalysisCommands({
    api,
    source: {},
    store: createStore({ run: { inputHash: 'h' }, stale: true }),
  })
  assert.equal(controller.balanceCheck(), false)
  assert.match(notifications[0].message, /先求解/)
})

test('平衡校核：结果区没有分区时明确报缺什么，而不是假装滚到了', () => {
  const { api, notifications } = createApi()
  const previous = globalThis.document
  globalThis.document = { querySelector: () => null }
  try {
    const controller = createAnalysisCommands({
      api,
      source: {},
      store: createStore({ run: { inputHash: 'h' }, stale: false }),
    })
    assert.equal(controller.balanceCheck(), false)
    assert.match(notifications[0].message, /整体平衡校核/)
    assert.match(notifications[0].message, /bio-plugin-struct/)
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
})

/* ────────────────── P3：运行选中工况（只跑选中 + 前置） ────────────────── */

test('运行选中工况：source.run 收到 { caseName }，状态机记录工况名', async () => {
  const { api, statuses } = createApi()
  const calls = []
  const source = {
    run(options) {
      calls.push(options)
      return { elapsedMs: 5, inputHash: 'h', result: { cases: {} } }
    },
  }
  const document = sampleDocument({
    loadCases: [
      { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' }, loads: [] },
      { name: '风载', type: 'linear-static', spec: { type: 'linear-static' }, loads: [] },
    ],
  })
  const store = createStore({ document })
  const controller = createAnalysisCommands({ api, source, store })
  assert.equal(await controller.solveCase('风载'), true)
  assert.deepEqual(calls, [{ caseName: '风载' }])
  assert.equal(store.state.analysisStatus.caseName, '风载')
  assert.deepEqual(statuses, [])
})

test('运行选中工况：成功后把该工况广播给视口（时程变形图按步显示的前提）', async () => {
  const { api } = createApi()
  const target = new EventTarget()
  const seen = []
  target.addEventListener(CASE_SET_EVENT, (event) => seen.push(event.detail))
  const source = {
    run() {
      return { elapsedMs: 5, inputHash: 'h', result: { cases: {} } }
    },
  }
  const document = sampleDocument({
    loadCases: [
      { name: '时程', type: 'time-history', spec: { type: 'time-history' }, loads: [] },
    ],
  })
  const store = createStore({ document })
  const controller = createAnalysisCommands({ api, source, store, targetWindow: target })
  assert.equal(await controller.solveCase('时程'), true)
  assert.deepEqual(seen, [{ caseName: '时程' }])

  // 「全部求解」（不带 caseName）不派发：结果里有多条时由用户用下拉挑。
  seen.length = 0
  assert.equal(await controller.solve(), true)
  assert.deepEqual(seen, [])
})

test('运行选中工况：工况不在文档里 / 没选中时不发请求，并说明怎么选', async () => {
  const { api, notifications } = createApi()
  const calls = []
  const source = {
    run(options) {
      calls.push(options)
      return { elapsedMs: 1, inputHash: 'h' }
    },
  }
  const controller = createAnalysisCommands({
    api,
    source,
    store: createStore({ document: sampleDocument({ loadCases: [] }) }),
  })
  assert.equal(await controller.solveCase(''), false)
  assert.match(notifications[0].message, /先选中一条工况/)
  assert.equal(await controller.solveCase('不存在的工况'), false)
  assert.match(notifications[1].message, /不在当前文档中/)
  assert.deepEqual(calls, [])
})

test('分析主入口（solve-cases）：先弹工况勾选框不直接求解，全不选/反选可用，确认才提交、取消不跑', async () => {
  const { api, notifications } = createApi()
  const handles = []
  const apiWithDialog = {
    ...api,
    openDialog(options) {
      const doc = createStubDocument()
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('div')
      const handle = {
        options,
        root,
        body,
        footer,
        close() {
          options.onClose?.()
          return true
        },
      }
      handles.push(handle)
      return handle
    },
  }
  const captured = []
  const controller = createAnalysisCommands({
    api: apiWithDialog,
    source: {
      run(options) {
        captured.push(options)
        return { elapsedMs: 5, inputHash: 'sel-hash' }
      },
    },
    store: createStore({ documentIssues: [] }),
  })
  const ribbonCommand = controller.commands.find((item) => item.id === 'struct.analysis.solve-cases')
  assert.ok(ribbonCommand !== undefined)
  assert.equal(ribbonCommand.enabled(), true)

  // 第一次：对话框打开时不发任何求解请求；全不选禁用确认，反选恢复，再勾选 0 号和 2 号后提交。
  const pending = controller.solveCases()
  const picker = handles[0]
  assert.ok(picker !== undefined, '应先打开工况勾选对话框')
  assert.deepEqual(captured, [], '勾选确认之前不得发起任何求解请求')

  const boxes = findAllCheckboxes(picker.body)
  assert.equal(boxes.length, 3)
  click(findByClass(picker.body, 'bio-case-run-clear')[0])
  assert.deepEqual(boxes.map((b) => b.checked), [false, false, false])
  assert.equal(findByClass(picker.footer, 'bio-case-run-confirm')[0].disabled, true)

  click(findByClass(picker.body, 'bio-case-run-invert')[0])
  assert.deepEqual(boxes.map((b) => b.checked), [true, true, true], '全不选后反选应全勾上')

  click(findByClass(picker.body, 'bio-case-run-clear')[0])
  boxes[0].checked = true
  boxes[0].dispatch('change')
  boxes[2].checked = true
  boxes[2].dispatch('change')
  const confirm = findByClass(picker.footer, 'bio-case-run-confirm')[0]
  assert.equal(confirm.disabled, false)
  click(confirm)
  assert.equal(await pending, true)
  assert.deepEqual(captured, [{ caseNames: ['恒载', '恒载+风载'] }], '只提交勾选的工况并保持文档顺序')

  // 第二次：取消对话框不发起求解。
  const pending2 = controller.solveCases()
  const picker2 = handles.filter((h) => h.options?.id === 'bio-workbench.run-cases').at(-1)
  assert.ok(picker2 !== undefined && picker2 !== picker, '第二次应打开新的工况勾选窗口')
  click(findByClass(picker2.footer, 'bio-case-run-cancel')[0])
  assert.equal(await pending2, false)
  assert.equal(captured.length, 1, '取消选择窗口后不得追加求解请求')
  assert.deepEqual(notifications, [])
})


test('胶囊重开：求解完成后点「求解状态」先重开本次日志，而不是直接跳结果', async () => {
  resetSolveDialogForTests()
  const { api } = createApi()
  let openings = 0
  const handles = []
  api.openDialog = (options) => {
    openings += 1
    const doc = createStubDocument()
    const root = doc.createElement('div')
    root.querySelector = () => null
    const body = doc.createElement('div')
    const footer = doc.createElement('div')
    const handle = {
      root,
      body,
      footer,
      close() {
        if (typeof options.onBeforeClose === 'function' && options.onBeforeClose() === false) {
          return false
        }
        options.onClose?.()
        return true
      },
    }
    handles.push(handle)
    return handle
  }
  const source = {
    run() {
      return { elapsedMs: 12, inputHash: 'h', solverId: 'fake' }
    },
  }
  const store = createStore()
  const controller = createAnalysisCommands({ api, source, store })
  assert.equal(await controller.solve(), true)
  assert.equal(openings, 1)
  assert.equal(store.state.analysisStatus.phase, 'done')

  // 关闭窗口后缓存仍在：胶囊点击重开模态（而不是直接打开结果面板）。
  handles[0].close()
  assert.equal(controller.activateStatus(), true)
  assert.equal(openings, 2)
})
