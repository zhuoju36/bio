/**
 * 工况/组合下拉命令的单元测试（`node --test`，替身 api / store / window）。
 *
 * 钉住的决策点：
 *
 *  1. **选项来源**：`run.result.cases` 的键，顺序保持求解器返回顺序（首项
 *     要和视口默认显示一致）；文档里的 loadCases/loadCombinations 只补类型
 *     后缀，缺文档/名字对不上时只显示名字，不猜；
 *  2. **过期态**：`run` 不存在 → 「尚未求解」；`stale` → 「结果已过期」，
 *     两种都**不给选项**；
 *  3. **切换**：派发 `bio:struct-set-case`，本地下拉值立即更新；
 *     收到 `bio:struct-case-changed` 时同步，且不回声；
 *  4. **畸形输入**：空/非字符串 caseName 不写坏当前值。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CASE_CHANGED_EVENT,
  CASE_COMMAND_GROUP,
  CASE_COMMAND_ID,
  CASE_COMMAND_ORDER,
  CASE_COMMAND_TAB,
  CASE_SET_EVENT,
  caseAvailability,
  caseEntries,
  createCaseCommands,
} from '../case-commands.js'
import { translate } from '../i18n.js'
import { sampleDocument } from './fixtures.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 一份含三条结果（两条工况 + 一条组合）的 run。 */
function caseRun() {
  return {
    solverId: 'femrs',
    inputHash: 'hash-case',
    dofs: 6,
    result: {
      cases: {
        恒载: { kind: 'static', displacements: [0], reactions: [0] },
        风载: { kind: 'static', displacements: [0], reactions: [0] },
      },
      combinations: {
        基本组合: { displacements: [0], reactions: [0] },
      },
    },
  }
}

/**
 * 与 sampleDocument 同名组合，但 `factors` 用 v8 的“工况名 → 系数”对象。
 * sampleDocument 仍保留 v6 的 `{ caseId, factor }[]` 形状，无法按工况名判定
 * 依赖；后处理依赖过滤的用例显式使用这份 v8 形状文档。
 */
function combinationDocument() {
  const base = sampleDocument()
  return {
    ...base,
    loadCombinations: [
      {
        id: 60,
        name: '基本组合',
        kind: 'envelope',
        category: 'fundamental',
        factors: { 恒载: 1.2, 风载: 1.4 },
      },
      {
        id: 61,
        name: '标准组合',
        kind: 'linear-add',
        category: 'characteristic',
        factors: { 恒载: 1, 风载: 1 },
      },
    ],
  }
}

function createStore({ document = sampleDocument(), run, stale = false } = {}) {
  return { state: { document, run, stale } }
}

function createApi() {
  const notifications = []
  let refreshes = 0
  return {
    api: {
      notify(message, kind = 'info') {
        notifications.push({ message, kind })
      },
      shell: {
        ribbon: {
          refresh() {
            refreshes += 1
          },
        },
      },
    },
    notifications,
    refreshCount: () => refreshes,
  }
}

/** 最小 window 替身：记录派发的事件，并允许测试手动投递 inbound 事件。 */
function createWindow() {
  const listeners = new Map()
  const dispatched = []
  return {
    dispatched,
    dispatchEvent(event) {
      dispatched.push(event)
      return true
    },
    addEventListener(type, handler) {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
    removeEventListener(type, handler) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((item) => item !== handler),
      )
    },
    /** 模拟视口广播一个事件（不经过 CustomEvent，直接调用监听器）。 */
    emit(type, detail) {
      for (const handler of [...(listeners.get(type) ?? [])]) handler({ type, detail })
    },
    listenerCount(type) {
      return (listeners.get(type) ?? []).length
    },
  }
}

/* ────────────────────────────── 选项来源 ────────────────────────────── */

test('caseEntries：结果 cases 的键按原顺序，文档名字补「工况 / 组合」后缀', () => {
  const entries = caseEntries(caseRun(), sampleDocument())
  assert.deepEqual(entries, [
    { value: '恒载', label: `恒载 · ${translate('zh-CN', 'workbench.case.kind.load-case')}` },
    { value: '风载', label: `风载 · ${translate('zh-CN', 'workbench.case.kind.load-case')}` },
    { value: '基本组合', label: `基本组合 · ${translate('zh-CN', 'workbench.case.kind.combination')}` },
  ])
})

test('caseEntries：按文档工况顺序排（全部求解时屈曲参考不再抢到第一）', () => {
  const run = {
    result: {
      cases: {
        屈曲参考: { kind: 'static', displacements: [0] },
        恒载: { kind: 'static', displacements: [0] },
        风X: { kind: 'static', displacements: [0] },
      },
      combinations: { 基本组合: { displacements: [0] } },
    },
  }
  const document = {
    loadCases: [
      { name: '恒载', type: 'linear-static' },
      { name: '屈曲参考', type: 'linear-static' },
      { name: '风X', type: 'linear-static' },
    ],
    loadCombinations: [{ name: '基本组合', kind: 'linear-add' }],
  }
  assert.deepEqual(
    caseEntries(run, document).map((entry) => entry.value),
    ['恒载', '屈曲参考', '风X', '基本组合'],
    '文档顺序优先；文档里没有的组合排在最后',
  )
})

test('caseEntries：文档缺失 / 名字对不上时只显示名字，不猜类型', () => {
  const entries = caseEntries(caseRun(), undefined)
  assert.deepEqual(
    entries.map((entry) => entry.label),
    ['恒载', '风载', '基本组合'],
  )

  const unknown = caseEntries(caseRun(), { loadCases: [], loadCombinations: [] })
  assert.deepEqual(
    unknown.map((entry) => entry.label),
    ['恒载', '风载', '基本组合'],
  )
})

test('caseEntries：畸形的 run / cases / 文档条目都不抛异常', () => {
  for (const bad of [undefined, null, {}, { result: null }, { result: { cases: null } }, { result: { cases: 'nope' } }]) {
    assert.deepEqual(caseEntries(bad, sampleDocument()), [], `应忽略 ${JSON.stringify(bad)}`)
  }
  assert.deepEqual(
    caseEntries(caseRun(), { loadCases: [null, 3, { name: 7 }, { name: '恒载' }] }).map(
      (entry) => entry.label,
    ),
    [`恒载 · ${translate('zh-CN', 'workbench.case.kind.load-case')}`, '风载', '基本组合'],
  )
})

test('caseEntries：施工阶段结果按「阶段」后缀展示，且仍只列 finished', () => {
  const run = {
    stages: ['一层施工', '二层施工'],
    result: {
      cases: { 一层施工: { kind: 'static' }, 二层施工: { kind: 'static' } },
      statuses: { 一层施工: 'finished', 二层施工: 'finished' },
    },
  }
  const document = {
    loadCases: [{ name: '三阶段施工', type: 'staged-construction' }],
    loadCombinations: [],
  }
  assert.deepEqual(caseEntries(run, document), [
    { value: '一层施工', label: `一层施工 · ${translate('zh-CN', 'workbench.case.kind.stage')}` },
    { value: '二层施工', label: `二层施工 · ${translate('zh-CN', 'workbench.case.kind.stage')}` },
  ])

  const unfinished = {
    stages: ['一层施工', '二层施工'],
    result: {
      cases: { 一层施工: { kind: 'static' }, 二层施工: { kind: 'static' } },
      statuses: { 一层施工: 'not-finished', 二层施工: 'finished' },
    },
  }
  assert.deepEqual(
    caseEntries(unfinished, document).map((entry) => entry.value),
    ['二层施工'],
    '未完成的阶段不应进入结果选择器',
  )
})

/* ────────────────────────────── 过期态 ────────────────────────────── */

test('caseAvailability：尚未求解 / 结果已过期 / 可用的三态文案', () => {
  assert.equal(caseAvailability({ run: undefined, stale: false }), '尚未求解')
  assert.equal(caseAvailability({ run: undefined, stale: true }), '结果已过期，请重新求解')
  assert.equal(caseAvailability({ run: caseRun(), stale: true }), '结果已过期，请重新求解')
  assert.equal(caseAvailability({ run: caseRun(), stale: false }), null)
  assert.equal(caseAvailability(undefined), '尚未求解')
})

test('caseAvailability：结果里有模态 / 屈曲 / 时程工况时也可用（结果都按工况在 cases 里）', () => {
  const mixed = caseRun()
  mixed.result.cases.模态 = { kind: 'modal', modal: { frequencies: [1], modes: [] } }
  mixed.result.cases.屈曲 = { kind: 'buckling', buckling: { factors: [3] } }
  assert.equal(caseAvailability({ run: mixed, stale: false }), null)

  const modalOnly = {
    result: {
      cases: { 模态: { kind: 'modal', modal: { frequencies: [1], modes: [] } } },
      combinations: {},
    },
  }
  assert.equal(caseAvailability({ run: modalOnly, stale: false }), null)

  const bucklingOnly = {
    result: {
      cases: { 屈曲: { kind: 'buckling', buckling: { factors: [3] } } },
      combinations: {},
    },
  }
  assert.equal(caseAvailability({ run: bucklingOnly, stale: false }), null)

  const timeOnly = {
    result: {
      cases: { 时程: { kind: 'time-history', timeHistory: { dt: 0.01, steps: 1 } } },
      combinations: {},
    },
  }
  assert.equal(caseAvailability({ run: timeOnly, stale: false }), null)
})

/* ────────────────────────────── 命令行为 ────────────────────────────── */

test('createCaseCommands：命令契约（结果页 / 工况组最前 / 小按钮 / 下拉）', () => {
  const { api } = createApi()
  const controller = createCaseCommands({
    api,
    store: createStore({ run: caseRun() }),
    targetWindow: createWindow(),
  })
  assert.equal(controller.commands.length, 1)
  const command = controller.commands[0]
  assert.equal(command.id, CASE_COMMAND_ID)
  assert.equal(command.kind, 'dropdown')
  assert.equal(command.tab, CASE_COMMAND_TAB)
  assert.equal(command.group, CASE_COMMAND_GROUP)
  assert.equal(command.order, CASE_COMMAND_ORDER)
  assert.ok(CASE_COMMAND_ORDER < 10, '工况组排在变形与模态组（order 10）之前')
  assert.equal(command.size, 'small')
  assert.equal(command.enabled(), true)
})

test('选项初始化选中 cases[0]；selected() 返回当前值', () => {
  const { api } = createApi()
  const controller = createCaseCommands({
    api,
    store: createStore({ run: caseRun() }),
    targetWindow: createWindow(),
  })
  assert.equal(controller.selected(), undefined, '未读选项前不编造选中值')
  assert.deepEqual(
    controller.options().map((entry) => entry.value),
    ['恒载', '风载', '基本组合'],
  )
  assert.equal(controller.selected(), '恒载')
})

test('select：派发 bio:struct-set-case，本地值立即更新并刷新功能区', () => {
  const { api, refreshCount } = createApi()
  const targetWindow = createWindow()
  const controller = createCaseCommands({
    api,
    store: createStore({ run: caseRun() }),
    targetWindow,
  })
  controller.options()

  controller.select('风载')
  assert.equal(controller.selected(), '风载')
  assert.equal(targetWindow.dispatched.length, 1)
  assert.equal(targetWindow.dispatched[0].type, CASE_SET_EVENT)
  assert.deepEqual(targetWindow.dispatched[0].detail, { caseName: '风载' })
  assert.equal(refreshCount(), 1, '按钮文字要立刻跟着改')

  // 不在选项里的名字：忽略，不派发、不写坏当前值
  controller.select('不存在')
  controller.select('')
  controller.select(3)
  assert.equal(controller.selected(), '风载')
  assert.equal(targetWindow.dispatched.length, 1)
})

test('收到 bio:struct-case-changed 时同步当前值；相同值不重复刷新（不回声）', () => {
  const { api, refreshCount } = createApi()
  const targetWindow = createWindow()
  const controller = createCaseCommands({
    api,
    store: createStore({ run: caseRun() }),
    targetWindow,
  })
  controller.options()

  targetWindow.emit(CASE_CHANGED_EVENT, { caseName: '基本组合' })
  assert.equal(controller.selected(), '基本组合')
  assert.equal(refreshCount(), 1)

  // 自己派发后视口确认同一个值：不重复刷新
  targetWindow.emit(CASE_CHANGED_EVENT, { caseName: '基本组合' })
  assert.equal(refreshCount(), 1)

  // 畸形确认：忽略
  targetWindow.emit(CASE_CHANGED_EVENT, { caseName: '' })
  targetWindow.emit(CASE_CHANGED_EVENT, null)
  targetWindow.emit(CASE_CHANGED_EVENT, { caseName: 5 })
  assert.equal(controller.selected(), '基本组合')
})

test('过期 / 尚未求解：选项为空、禁用，tooltip 写原因', () => {
  const { api } = createApi()

  const expired = createCaseCommands({
    api,
    store: createStore({ run: caseRun(), stale: true }),
    targetWindow: createWindow(),
  })
  assert.deepEqual(expired.options(), [])
  assert.equal(expired.commands[0].enabled(), false)
  assert.equal(expired.commands[0].disabledReason(), '结果已过期，请重新求解')
  assert.equal(expired.selected(), undefined)

  const unsolved = createCaseCommands({
    api,
    store: createStore({ run: undefined }),
    targetWindow: createWindow(),
  })
  assert.deepEqual(unsolved.options(), [])
  assert.equal(unsolved.commands[0].enabled(), false)
  assert.equal(unsolved.commands[0].disabledReason(), '尚未求解')
})

test('结果存在但没有工况：禁用并说明"结果里没有已完成的工况或组合"', () => {
  const { api } = createApi()
  const emptyRun = { ...caseRun(), result: { cases: {} } }
  const controller = createCaseCommands({
    api,
    store: createStore({ run: emptyRun }),
    targetWindow: createWindow(),
  })
  assert.deepEqual(controller.options(), [])
  assert.equal(controller.commands[0].enabled(), false)
  assert.equal(
    controller.commands[0].disabledReason(),
    '结果里没有已完成的工况或组合（未完成 / 未运行的工况请到右栏「工况树」查看）',
  )
})

test('选项换代：旧选中值仍在则保留；不在了回落到第一条', () => {
  const { api } = createApi()
  const store = createStore({ run: caseRun() })
  const controller = createCaseCommands({ api, store, targetWindow: createWindow() })
  controller.options()
  controller.select('风载')

  // 新结果仍含风载：保留用户选择
  store.state.run = { ...caseRun(), inputHash: 'hash-new' }
  controller.options()
  assert.equal(controller.selected(), '风载')

  // 新结果没有风载：回落到第一条，而不是留下一个不存在的名字
  store.state.run = {
    ...caseRun(),
    result: {
      cases: { 恒载: { kind: 'static' } },
      combinations: { 基本组合: {} },
    },
  }
  controller.options()
  assert.equal(controller.selected(), '恒载')
})

test('dispose：摘掉 bio:struct-case-changed 监听', () => {
  const { api } = createApi()
  const targetWindow = createWindow()
  const controller = createCaseCommands({
    api,
    store: createStore({ run: caseRun() }),
    targetWindow,
  })
  assert.equal(targetWindow.listenerCount(CASE_CHANGED_EVENT), 1)
  controller.dispose()
  assert.equal(targetWindow.listenerCount(CASE_CHANGED_EVENT), 0)

  targetWindow.emit(CASE_CHANGED_EVENT, { caseName: '风载' })
  assert.equal(controller.selected(), undefined)
})

test('没有 window 时命令仍可用（只切本地值，不派发）', () => {
  const { api } = createApi()
  const controller = createCaseCommands({
    api,
    store: createStore({ run: caseRun() }),
    targetWindow: undefined,
  })
  controller.options()
  controller.select('风载')
  assert.equal(controller.selected(), '风载')
  controller.dispose()
})

test('事件名与视口侧在同一套契约上（拼写错了切换不会生效）', () => {
  assert.equal(CASE_SET_EVENT, 'bio:struct-set-case')
  assert.equal(CASE_CHANGED_EVENT, 'bio:struct-case-changed')
})

test('store 的 run/stale 变化时主动刷新功能区（不依赖宿主事件顺序）', () => {
  const { api, refreshCount } = createApi()
  const listeners = []
  const store = createStore({ run: undefined })
  store.subscribe = (listener) => {
    listeners.push(listener)
    return () => {
      const index = listeners.indexOf(listener)
      if (index >= 0) listeners.splice(index, 1)
    }
  }
  const controller = createCaseCommands({ api, store, targetWindow: createWindow() })

  // 求解完成：store 换了 run，功能区的下拉应立刻拿到选项
  store.state = { document: sampleDocument(), run: caseRun(), stale: false }
  for (const listener of [...listeners]) listener(store.state)
  assert.equal(refreshCount(), 1)
  controller.options()
  assert.equal(controller.selected(), '恒载')

  // 同样的 run/stale 再通知一次：不重复刷新
  for (const listener of [...listeners]) listener(store.state)
  assert.equal(refreshCount(), 1)

  // 文档被改：stale 变 true → 触发刷新，按钮随后禁用
  store.state = { ...store.state, stale: true }
  for (const listener of [...listeners]) listener(store.state)
  assert.equal(refreshCount(), 2)
  assert.equal(controller.commands[0].enabled(), false)

  // dispose 后不再响应 store 变化
  controller.dispose()
  store.state = { ...store.state, stale: false }
  for (const listener of [...listeners]) listener(store.state)
  assert.equal(refreshCount(), 2)
})

test('caseEntries：模态 / 屈曲结果按工况名进入选择器；没有静力 cases 也能选', () => {
  const document = {
    loadCases: [
      { name: '模态', type: 'modal' },
      { name: '屈曲', type: 'buckling' },
    ],
    loadCombinations: [],
  }
  const run = {
    result: {
      cases: {
        模态: { kind: 'modal', modal: { frequencies: [1], modes: [] } },
        屈曲: { kind: 'buckling', buckling: { factors: [2], modes: [] } },
      },
      combinations: {},
      statuses: { 模态: 'finished', 屈曲: 'finished' },
      problems: {},
    },
    stages: [],
  }
  const entries = caseEntries(run, document)
  assert.deepEqual(entries.map((entry) => entry.value), ['模态', '屈曲'])
  assert.equal(caseAvailability({ run, stale: false, document }), null)
})

/* ────────────────── P3：结果选择器按状态过滤 ────────────────── */

/** 一份带状态表的 run：一条完成、一条无法启动、一条未运行。 */
function statusRun() {
  return {
    solverId: 'femrs',
    inputHash: 'hash-status',
    dofs: 6,
    result: {
      cases: {
        恒载: { kind: 'static', displacements: [0], reactions: [0] },
        // 非 finished 的工况**不该**出现在结果里；这里刻意放进来，
        // 证明过滤靠状态表而不是"结果里有没有键"。
        风载: { kind: 'static', displacements: [0], reactions: [0] },
      },
      combinations: {
        基本组合: { displacements: [0], reactions: [0] },
      },
      statuses: {
        恒载: 'finished',
        风载: 'could-not-start',
        模态: 'not-run',
      },
      problems: {
        风载: {
          status: 'could-not-start',
          code: 'predecessor-not-finished',
          message: '风载的前置没有完成。',
        },
      },
    },
  }
}

test('caseEntries：只列 finished 工况；依赖工况未完成的组合不列', () => {
  const entries = caseEntries(statusRun(), combinationDocument())
  // 恒载完成、风载无法启动；基本组合引用风载，不能算可用组合。
  assert.deepEqual(entries, [{ value: '恒载', label: '恒载 · 工况' }])
})

test('caseEntries：没有状态表（旧宿主）时退回不过滤，不把整个下拉清空', () => {
  const run = statusRun()
  delete run.result.statuses
  const entries = caseEntries(run, combinationDocument())
  // 文档顺序优先：恒载 → 风载；组合不在 loadCases 里，排在最后。
  assert.deepEqual(
    entries.map((entry) => entry.value),
    ['恒载', '风载', '基本组合'],
  )
})

test('caseEntries：combinationsDeferred=true 且依赖工况都完成时，文档组合可见并按组合标注', () => {
  const run = caseRun()
  const deferred = {
    ...run,
    combinationsDeferred: true,
    result: {
      ...run.result,
      combinations: {},
      statuses: { 恒载: 'finished', 风载: 'finished' },
      problems: {},
    },
  }
  const entries = caseEntries(deferred, combinationDocument())
  assert.deepEqual(
    entries.map((entry) => entry.value),
    ['恒载', '风载', '基本组合', '标准组合'],
  )
  assert.equal(
    entries[2].label,
    `基本组合 · ${translate('zh-CN', 'workbench.case.kind.combination-on-demand')}`,
  )
  assert.equal(
    entries[3].label,
    `标准组合 · ${translate('zh-CN', 'workbench.case.kind.combination-on-demand')}`,
  )

  // 已取回和尚未取回的组合标签一致，界面不再区分内部派生时机。
  const loaded = {
    ...deferred,
    result: {
      ...deferred.result,
      combinations: { 基本组合: { displacements: [0], reactions: [0] } },
    },
  }
  assert.equal(
    caseEntries(loaded, combinationDocument())[2].label,
    `基本组合 · ${translate('zh-CN', 'workbench.case.kind.combination')}`,
  )
})

test('caseEntries：按需模式下，依赖工况未运行的组合不出现', () => {
  const run = caseRun()
  const deferred = {
    ...run,
    combinationsDeferred: true,
    result: {
      ...run.result,
      combinations: {},
      statuses: { 恒载: 'finished', 风载: 'not-run' },
      problems: {},
    },
  }
  assert.deepEqual(
    caseEntries(deferred, combinationDocument()).map((entry) => entry.value),
    ['恒载'],
    '基本组合 / 标准组合都引用未运行的风载，不进结果选择器',
  )
})

/** 轮转一次事件循环，等等待中的组合加载完成。 */
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

test('select：按需组合先取结果再切换；成功前不派发切换事件', async () => {
  const run = caseRun()
  const deferred = {
    ...run,
    combinationsDeferred: true,
    result: {
      ...run.result,
      combinations: {},
      statuses: { 恒载: 'finished', 风载: 'finished' },
      problems: {},
    },
  }
  const { api } = createApi()
  const window = createWindow()
  const loaded = []
  const selected = []
  const store = {
    ...createStore({ run: deferred }),
    setResultCase(value) {
      selected.push(value)
    },
    loadCombinationResult: async (name) => {
      loaded.push(name)
      return { displacements: [0], reactions: [0] }
    },
  }
  const controller = createCaseCommands({ api, store, targetWindow: window })

  controller.select('基本组合')
  assert.deepEqual(loaded, ['基本组合'], '按需组合立即请求结果')
  assert.equal(window.dispatched.length, 0, '结果未取回前不切换视口')

  await flush()
  assert.deepEqual(selected, ['基本组合'], '取回后再写本地选择')
  const changed = window.dispatched.find((event) => event.type === CASE_SET_EVENT)
  assert.deepEqual(changed?.detail, { caseName: '基本组合' })
})

test('select：按需组合取结果失败时通知错误，不切换当前工况', async () => {
  const run = caseRun()
  const deferred = {
    ...run,
    combinationsDeferred: true,
    result: {
      ...run.result,
      combinations: {},
      statuses: { 恒载: 'finished', 风载: 'finished' },
      problems: {},
    },
  }
  const { api, notifications } = createApi()
  const window = createWindow()
  const store = {
    ...createStore({ run: deferred }),
    loadCombinationResult: async () => {
      throw new Error('组合 "基本组合" 无法合成')
    },
  }
  const controller = createCaseCommands({ api, store, targetWindow: window })
  controller.select('基本组合')
  await flush()

  assert.deepEqual(notifications, [{ message: '组合 "基本组合" 无法合成', kind: 'error' }])
  assert.equal(
    window.dispatched.some((event) => event.type === CASE_SET_EVENT),
    false,
    '加载失败不能把视口切到一个没有结果的组合',
  )
  assert.equal(controller.selectedCase, null)
})

test('结果选择器命令的 tooltip 说明"未完成 / 未运行的工况不在这里"', () => {
  const { api } = createApi()
  const controller = createCaseCommands({
    api,
    store: createStore({ run: statusRun(), document: combinationDocument() }),
    targetWindow: createWindow(),
  })
  const title = controller.commands[0].title()
  assert.equal(title, translate('zh-CN', 'workbench.case.selector-title'))
  assert.match(title, /只列已完成且有结果的工况/)
  assert.match(title, /工况树/)
  assert.deepEqual(
    controller.options().map((entry) => entry.value),
    ['恒载'],
  )
})

/* ─────────────────── 时程工况进下拉（P47） ─────────────────── */

/**
 * 文档：静态工况 + 两条时程工况 + 一条未运行的时程工况。
 *
 * 时程结果**不在** `run.result.cases` 里（cases 只放静力/组合），所以下拉必须
 * 从"文档声明 + 状态表 finished"补出来。
 */
function timeHistoryDocument() {
  return {
    ...sampleDocument(),
    loadCases: [
      { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } },
      { name: '风载', type: 'linear-static', spec: { type: 'linear-static' } },
      { name: '地震时程', type: 'time-history', spec: { type: 'time-history' } },
      { name: 'TH-1', type: 'time-history', spec: { type: 'time-history' } },
      { name: '未运行的时程', type: 'time-history', spec: { type: 'time-history' } },
    ],
    loadCombinations: [{ name: '基本组合', kind: 'linear-add', terms: [] }],
  }
}

function timeHistoryRun(overrides = {}) {
  return {
    solverId: 'femrs',
    inputHash: 'hash-th',
    dofs: 6,
    result: {
      cases: {
        恒载: { kind: 'static', displacements: [0], reactions: [0] },
        风载: { kind: 'static', displacements: [0], reactions: [0] },
        地震时程: { kind: 'time-history', timeHistory: { dt: 0.01, steps: 1 } },
        'TH-1': { kind: 'time-history', timeHistory: { dt: 0.01, steps: 1 } },
      },
      combinations: {
        基本组合: { displacements: [0], reactions: [0] },
      },
      statuses: {
        恒载: 'finished',
        风载: 'finished',
        地震时程: 'finished',
        'TH-1': 'finished',
        未运行的时程: 'not-run',
      },
    },
    ...overrides,
  }
}

/** 记录 `setResultCase` 写入的 store（结果面板通过它跟随下拉）。 */
function createResultCaseStore(options = {}) {
  const writes = []
  const store = {
    state: {
      document: options.document ?? timeHistoryDocument(),
      run: options.run === undefined ? timeHistoryRun() : options.run,
      stale: options.stale === true,
      resultCase: null,
    },
  }
  store.setResultCase = (value) => {
    if (store.state.resultCase === value) return
    store.state.resultCase = value
    writes.push(value)
  }
  return { store, writes }
}

test('caseEntries：所有 finished 工况按文档顺序排列（时程也并入工况顺序）', () => {
  const entries = caseEntries(timeHistoryRun(), timeHistoryDocument())
  const suffix = translate('zh-CN', 'workbench.case.kind.load-case')
  assert.deepEqual(
    entries.map((entry) => entry.value),
    ['恒载', '风载', '地震时程', 'TH-1', '基本组合'],
    '时程工况按文档载荷工况顺序排列，组合排在最后；未运行的时程不出现',
  )
  assert.equal(entries[2].label, `地震时程 · ${suffix}`)
  assert.equal(entries[3].label, `TH-1 · ${suffix}`)
})

test('caseEntries：顺序稳定（重复求值不改顺序）；没有状态表时不过滤', () => {
  const first = caseEntries(timeHistoryRun(), timeHistoryDocument())
  const second = caseEntries(timeHistoryRun(), timeHistoryDocument())
  assert.deepEqual(first, second)

  // 没有状态表时不过滤；时程结果已经在 cases 里，因此也按结果列出。
  const legacyRun = timeHistoryRun()
  delete legacyRun.result.statuses
  assert.deepEqual(
    caseEntries(legacyRun, timeHistoryDocument()).map((entry) => entry.value),
    ['恒载', '风载', '地震时程', 'TH-1', '基本组合'],
  )
})

test('caseEntries：状态表里 could-not-start / not-finished 的时程工况也不进下拉', () => {
  const run = timeHistoryRun()
  run.result.statuses['地震时程'] = 'could-not-start'
  run.result.statuses['TH-1'] = 'not-finished'
  assert.deepEqual(
    caseEntries(run, timeHistoryDocument()).map((entry) => entry.value),
    ['恒载', '风载', '基本组合'],
  )
})

test('createCaseCommands：选中值时同步进 store（结果面板按它选时程结果）', () => {
  const { api } = createApi()
  const targetWindow = createWindow()
  const { store, writes } = createResultCaseStore()
  const controller = createCaseCommands({ api, store, targetWindow })

  assert.deepEqual(controller.options().map((entry) => entry.value), [
    '恒载',
    '风载',
    '地震时程',
    'TH-1',
    '基本组合',
  ])
  assert.equal(controller.selected(), '恒载')
  assert.deepEqual(writes, ['恒载'], '首屏把当前值补进 store（否则面板按"没选中"处理）')

  controller.select('TH-1')
  assert.equal(controller.selected(), 'TH-1')
  assert.equal(store.state.resultCase, 'TH-1')
  assert.deepEqual(writes, ['恒载', 'TH-1'])

  // 视口确认同一个值：不重复写。
  targetWindow.emit(CASE_CHANGED_EVENT, { caseName: 'TH-1' })
  assert.deepEqual(writes, ['恒载', 'TH-1'])

  // 视口确认另一个值（例如脚本切了工况）：跟随。
  targetWindow.emit(CASE_CHANGED_EVENT, { caseName: '地震时程' })
  assert.equal(store.state.resultCase, '地震时程')
})

test('createCaseCommands：替身 store 没有 setResultCase 时照常工作（可选能力）', () => {
  const { api } = createApi()
  const targetWindow = createWindow()
  const store = createStore({ document: timeHistoryDocument(), run: timeHistoryRun() })
  const controller = createCaseCommands({ api, store, targetWindow })
  assert.deepEqual(
    controller.options().map((entry) => entry.value).filter((name) => name === '地震时程' || name === 'TH-1'),
    ['地震时程', 'TH-1'],
  )
  controller.select('TH-1')
  assert.equal(controller.selected(), 'TH-1')
})
