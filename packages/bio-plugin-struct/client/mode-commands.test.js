/**
 * 「结果 · 阶次 / 步」统一下拉的单元测试（node --test，替身 store / 宿主 api）。
 *
 * 用户 2026-12-05 **二次裁决**把「变形」与「振型」合二为一：结果页只剩一个
 * 「变形」按钮（变形族，契约在 `result-commands.test.js`）+ 本模块的**统一
 * 下拉**。这里钉住：
 *
 *  1. **契约**：`struct.result.mode-order` 的 id / tab / group / order / size，
 *     且**不再**注册 `struct.result.mode`；标题固定「阶次 / 步」；
 *  2. **选项**：变形族 `static` / `step:n` 与振型族 `mode:n` 合并成一条列表，
 *     label 自带「变形 / 振型」前缀，选哪项都直接切视图并写 step / order；
 *  3. **selected**：按当前视图反向编码（mode → `mode:n`；deformation + 时程 →
 *     `step:n`；其余 → `static`）；
 *  4. **禁用**：没有变形结果也没有模态数据时禁用，原因沿用「暂无结果：先求解」；
 *     数据自身原因（`modesOmitted` / 时程截断）优先转述；
 *  5. **刷新时机**：只在 modal / timeHistories / solution / 步阶 / 视图真的变了
 *     时刷新功能区。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MODE_COMMAND_GROUP,
  MODE_ORDER_COMMAND_ID,
  MODE_ORDER_ORDER,
  createModeCommands,
} from './mode-commands.js'
import { translate } from './i18n.js'
import { RESULT_GROUP_DEFORMATION, RESULT_TAB } from './view-commands.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

const MODAL = {
  frequencies: [8.2, 3.417, 12.5],
  modes: [
    [3, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  ],
  converged: true,
}

const TIME_HISTORY = {
  时程: {
    dt: 0.01,
    steps: 2,
    displacements: [
      [0, 0, 0],
      [0.001, 0, 0],
      [0.002, 0, 0],
    ],
  },
}

/**
 * 结构数据层替身：字段可写、`set*` 记录调用并发通知（与真实 store 同构）。
 *
 * `deformationAvailable` 显式给出时覆盖推断：真实 store 的
 * `hasAvailableResult('deformation')` 不只看 `solution`（还要求当前工况或时程
 * 帧），这里用显式值模拟“求解过但结果不可用（截断）”这类边界。
 */
function createStore({
  modal = null,
  buckling = null,
  modeOrder = 1,
  resultView = 'deformation',
  resultStep = 1,
  timeHistories = null,
  caseName = null,
  caseType = null,
  solution = null,
  deformationAvailable = undefined,
} = {}) {
  const listeners = new Set()
  const calls = []
  const store = {
    modal,
    buckling,
    modeOrder,
    resultView,
    resultStep,
    timeHistories,
    caseName,
    solution,
    calls,
    caseTypeOf: () => caseType,
    hasAvailableResult(view) {
      if (view === 'mode') return Array.isArray(store.modal?.modes) && store.modal.modes.length > 0
      if (view !== 'deformation') return store.solution !== null
      return deformationAvailable === undefined
        ? store.solution !== null
        : deformationAvailable
    },
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    emit() {
      for (const fn of [...listeners]) fn(store)
    },
    setResultView(view) {
      calls.push(`setResultView:${view}`)
      store.resultView = view
      store.emit()
    },
    setModeOrder(order) {
      calls.push(`setModeOrder:${order}`)
      store.modeOrder = order
      store.emit()
    },
    setResultStep(step) {
      calls.push(`setResultStep:${step}`)
      store.resultStep = step
      store.emit()
    },
  }
  return store
}

function createApi() {
  let refreshes = 0
  return {
    get refreshes() {
      return refreshes
    },
    api: {
      shell: {
        ribbon: {
          refresh() {
            refreshes += 1
          },
        },
      },
    },
  }
}

function build(storeOptions = {}, { withApi = true } = {}) {
  const store = createStore(storeOptions)
  const reports = []
  const refresh = createApi()
  const commands = createModeCommands({
    store,
    report: (message) => reports.push(message),
    ...(withApi ? { api: refresh.api } : {}),
  })
  const byId = new Map(commands.commands.map((command) => [command.id, command]))
  return { store, reports, refresh, commands, byId }
}

const titleOf = (command) => (typeof command.title === 'function' ? command.title() : command.title)

/* ────────────────────────────── 契约 ────────────────────────────── */

test('统一下拉：只剩一条命令，id / tab / group / order 与结果页布局一致', () => {
  const { byId } = build({ resultView: 'mode', modal: MODAL })
  // 2026-12-05 二次裁决：变形与振型不再需要切换，振型按钮 / 变形下拉都不注册。
  assert.equal(byId.size, 1)
  assert.equal(byId.has('struct.result.mode'), false, '不能再注册振型按钮')
  assert.equal(MODE_COMMAND_GROUP, RESULT_GROUP_DEFORMATION)

  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.ok(order !== undefined)
  assert.equal(MODE_ORDER_COMMAND_ID, 'struct.result.mode-order')
  assert.equal(order.kind, 'dropdown')
  assert.equal(titleOf(order), translate('zh-CN', 'struct.result.orderStep'))
  assert.equal(order.tab, RESULT_TAB)
  assert.equal(order.group, MODE_COMMAND_GROUP)
  assert.equal(order.order, MODE_ORDER_ORDER)
  assert.equal(MODE_ORDER_ORDER, 12)
  assert.equal(order.size, 'small')
  assert.equal(typeof order.options, 'function')
  assert.equal(typeof order.selected, 'function')
  assert.equal(typeof order.select, 'function')
  assert.equal(typeof order.enabled, 'function')
  assert.equal(typeof order.disabledReason, 'function')
})

/* ─────────────────────── 没有任何结果：禁用 ─────────────────────── */

test('没有变形结果也没有模态：下拉禁用 + 「暂无结果：先求解」原因', () => {
  const { byId } = build({ resultView: 'deformation' })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.deepEqual(order.options(), [])
  assert.equal(order.enabled(), false)
  assert.equal(order.disabledReason(), '暂无结果：请先在「分析」页点求解')
  assert.equal(order.selected(), undefined)
})

test('modesOmitted：数据自身原因优先于「先求解」', () => {
  const { byId } = build({
    resultView: 'mode',
    modal: { modes: [], modesOmitted: true, modesOmittedReason: '振型数据过大（12 MB）' },
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.deepEqual(order.options(), [])
  assert.equal(order.enabled(), false)
  assert.equal(order.disabledReason(), '振型数据过大（12 MB）')
})

test('时程结果被截断：下拉禁用并显示服务端原因（不再骗用户去求解）', () => {
  const history = {
    时程: {
      dt: 0.01,
      steps: 500,
      truncated: true,
      truncatedReason: '时程结果过大（> 2e6 个数），未下发逐步位移（只有峰值）',
    },
  }
  const { byId } = build({
    resultView: 'deformation',
    solution: {},
    deformationAvailable: false,
    timeHistories: history,
    caseName: '时程',
    caseType: 'time-history',
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.deepEqual(order.options(), [])
  assert.equal(order.enabled(), false)
  assert.equal(
    order.disabledReason(),
    '时程结果过大（> 2e6 个数），未下发逐步位移（只有峰值）',
  )
})

/* ─────────────────────── 只有变形结果：无模态 ─────────────────────── */

test('无模态时只有变形选项：静力 = 「变形（终态）」', () => {
  const { byId } = build({
    resultView: 'deformation',
    solution: {},
    caseType: 'linear-static',
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.deepEqual(order.options(), [{ value: 'static', label: '变形（终态）' }])
  assert.equal(order.enabled(), true)
  assert.equal(order.disabledReason(), null)
  assert.equal(order.selected(), 'static')
})

test('无模态 + 时程：变形选项逐帧带 t，value 用 step: 前缀', () => {
  const { store, byId } = build({
    resultView: 'deformation',
    resultStep: 2,
    solution: {},
    caseType: 'time-history',
    timeHistories: TIME_HISTORY,
    caseName: '时程',
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.deepEqual(order.options(), [
    { value: 'step:1', label: '变形 第 1 步 · t = 0 s' },
    { value: 'step:2', label: '变形 第 2 步 · t = 0.01 s' },
    { value: 'step:3', label: '变形 第 3 步 · t = 0.02 s' },
  ])
  assert.equal(order.selected(), 'step:2', '选中值按 resultStep 编码')
  assert.equal(store.resultStep, 2)
})

test('选「变形 第 3 步」：直接切回变形视图 + 写 resultStep + 原步 toast', () => {
  const { store, reports, byId } = build({
    resultView: 'mode',
    resultStep: 1,
    solution: {},
    caseType: 'time-history',
    timeHistories: TIME_HISTORY,
    caseName: '时程',
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  order.select('step:3')
  assert.deepEqual(store.calls, ['setResultView:deformation', 'setResultStep:3'])
  assert.equal(store.resultView, 'deformation')
  assert.equal(store.resultStep, 3)
  assert.equal(reports.at(-1), '第 3 步（t = 0.02 s）')
  assert.equal(order.selected(), 'step:3', '选完下拉文字跟着变')
})

test('选「变形（终态）」：切到变形视图，普通静力不额外回执', () => {
  const { store, reports, byId } = build({
    resultView: 'mode',
    solution: {},
    caseType: 'linear-static',
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  order.select('static')
  assert.deepEqual(store.calls, ['setResultView:deformation'])
  assert.deepEqual(reports, [], '静力终态不需要回执（视图切换本身可见）')
})

test('非线性静力：只有末态，但选择时说明内核限制', () => {
  const { store, reports, byId } = build({
    resultView: 'deformation',
    solution: {},
    caseType: 'nonlinear-static',
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.deepEqual(order.options(), [{ value: 'static', label: '变形（终态）' }])
  order.select('static')
  assert.deepEqual(store.calls, ['setResultView:deformation'])
  assert.equal(reports.at(-1), '非线性静力只导出末态位移（内核限制），无法逐步查看')
})

/* ─────────────────────── 同时有变形 + 模态 ─────────────────────── */

test('统一下拉同时含变形族与振型族；振型 label 带阶次与频率', () => {
  const { byId } = build({
    resultView: 'deformation',
    solution: {},
    caseType: 'linear-static',
    modal: MODAL,
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.deepEqual(order.options(), [
    { value: 'static', label: '变形（终态）' },
    { value: 'mode:1', label: '振型 第 1 阶 · 8.200 Hz' },
    { value: 'mode:2', label: '振型 第 2 阶 · 3.417 Hz' },
    { value: 'mode:3', label: '振型 第 3 阶 · 12.500 Hz' },
  ])
  assert.equal(order.enabled(), true)
  assert.equal(order.selected(), 'static', '当前变形视图 → static')
})

test('selected：振型视图 → mode:n；变形 + 时程 → step:n；内力视图 → static', () => {
  const base = { solution: {}, caseType: 'time-history', timeHistories: TIME_HISTORY, caseName: '时程', modal: MODAL }
  assert.equal(
    build({ ...base, resultView: 'mode', modeOrder: 2 }).byId.get(MODE_ORDER_COMMAND_ID).selected(),
    'mode:2',
  )
  assert.equal(
    build({ ...base, resultView: 'deformation', resultStep: 3 }).byId.get(MODE_ORDER_COMMAND_ID).selected(),
    'step:3',
  )
  // 内力视图不是变形 / 振型：下拉仍是“回到变形或振型”的入口，不冒充当前结果。
  // 有终态项时按验收口径显示 static；只有时程步时没有 static 可显示。
  const staticBase = { solution: {}, caseType: 'linear-static', modal: MODAL }
  assert.equal(
    build({ ...staticBase, resultView: 'momentY' }).byId.get(MODE_ORDER_COMMAND_ID).selected(),
    'static',
  )
  assert.equal(
    build({ ...base, resultView: 'momentY' }).byId.get(MODE_ORDER_COMMAND_ID).selected(),
    undefined,
    '时程只有 step 选项时，内力视图不假装自己是某一步',
  )
  assert.equal(
    build({ ...staticBase, resultView: 'momentY' }).byId.get(MODE_ORDER_COMMAND_ID).enabled(),
    true,
    '有可用选项时，从内力视图也能直接选回变形 / 振型',
  )
})

test('选「振型 第 2 阶」：切到 mode 视图 + 写 modeOrder + 原振型 toast', () => {
  const { store, reports, byId } = build({
    resultView: 'deformation',
    solution: {},
    caseType: 'linear-static',
    modal: MODAL,
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  order.select('mode:2')
  assert.deepEqual(store.calls, ['setResultView:mode', 'setModeOrder:2'])
  assert.equal(store.resultView, 'mode')
  assert.equal(store.modeOrder, 2)
  assert.equal(reports.at(-1), '第 2 阶振型：f = 3.417 Hz')
  assert.equal(order.selected(), 'mode:2')
})

test('无模态数据时脚本选 mode:n：仍切视图并明确说原因', () => {
  const { store, reports, byId } = build({ resultView: 'deformation', solution: {} })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  order.select('mode:2')
  assert.equal(store.resultView, 'mode', '无模态数据也允许切：视口会写「暂无」')
  assert.equal(reports.at(-1), '当前结果没有模态数据（先做模态分析）')
})

test('有屈曲结果但无模态数据：提示补「屈曲只有因子、没有模态向量」', () => {
  const { reports, byId } = build({
    resultView: 'deformation',
    solution: {},
    buckling: { factors: [2.31], referenceCase: '恒载' },
  })
  byId.get(MODE_ORDER_COMMAND_ID).select('mode:1')
  assert.match(reports.at(-1), /^当前结果没有模态数据（先做模态分析）/)
  assert.match(reports.at(-1), /屈曲结果只有屈曲因子/)
  assert.match(reports.at(-1), /没有屈曲模态向量/)
})

/* ───────────────────────── 非法值 / 刷新 ───────────────────────── */

test('select：非法值忽略，不写坏视图与步阶', () => {
  const { store, byId } = build({
    resultView: 'deformation',
    solution: {},
    caseType: 'time-history',
    timeHistories: TIME_HISTORY,
    caseName: '时程',
    modal: MODAL,
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  for (const bad of ['', 'none', 'deformation', 'mode:', 'mode:0', 'mode:2.5', 'step:0', 'step:abc', undefined, null, { value: 'mode:2' }]) {
    order.select(bad)
  }
  assert.deepEqual(store.calls, [], '非法值不写任何状态')
  assert.equal(store.resultView, 'deformation')
  assert.equal(store.modeOrder, 1)
  assert.equal(store.resultStep, 1)
})

test('select 后刷新功能区（下拉文字 / 选项跟着变）', () => {
  const { refresh, byId } = build({
    resultView: 'deformation',
    solution: {},
    caseType: 'time-history',
    timeHistories: TIME_HISTORY,
    caseName: '时程',
    modal: MODAL,
  })
  const before = refresh.refreshes
  byId.get(MODE_ORDER_COMMAND_ID).select('mode:2')
  assert.ok(refresh.refreshes > before, '选择后必须刷新功能区')
})

test('订阅：modal / 时程 / 步阶 / 视图变化才刷新功能区', () => {
  const { store, refresh } = build({ modal: MODAL, solution: {} })
  assert.equal(refresh.refreshes, 0)

  // 无关字段变化（状态栏）不刷新。
  store.status = '就绪'
  store.emit()
  assert.equal(refresh.refreshes, 0)

  // 有数据后切阶次（set 方法内部 emit）→ 刷新。
  store.setModeOrder(2)
  assert.equal(refresh.refreshes, 1)

  // 同一阶次重复设置不 emit（真实 store 也不会），仍不刷新。
  store.setModeOrder(2)
  assert.equal(refresh.refreshes, 1)

  // 模态数据换代 → 刷新。
  store.modal = { ...MODAL, frequencies: [1, 2, 3] }
  store.emit()
  assert.equal(refresh.refreshes, 2)

  // 求解结果换代（变形族可用性可能变）→ 刷新。
  store.solution = { cases: [] }
  store.emit()
  assert.equal(refresh.refreshes, 3)

  // dispose 后退订。
  const { commands } = build({ modal: MODAL })
  commands.dispose()
})
