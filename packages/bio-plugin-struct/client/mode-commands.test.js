/**
 * 「结果 · 振型」命令组的单元测试（node --test，替身 store / 宿主 api）。
 *
 * 钉住的决策点：
 *
 *  1. **契约**：视图按钮 `struct.result.mode`、阶次下拉 `struct.result.mode-order`
 *     的 id / tab / group / order / size；
 *  2. **数据依赖**：没有 modal / `modesOmitted` 时下拉禁用、选项为空，tooltip
 *     是验收要求的原文（不是"没有可选项"这种笼统提示）；
 *  3. **切换**：选阶次落到 `store.setModeOrder(数字)`，并把"第 k 阶 + 频率"
 *     的**短文案**写进顶部 toast（完整归一化说明在画布图例、未收敛警告在
 *     工作台结果面板，不塞进单行 pill）；
 *  4. **禁用 vs 可点**：视图按钮不禁用（与其它结果视图一致），点击后无数据也
 *     明确说原因；下拉必须禁用（点开空菜单比灰掉更糟）；
 *  5. **刷新时机**：只在 modal 引用 / modeOrder 真的变了时刷新功能区。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MODE_COMMAND_GROUP,
  MODE_ORDER_COMMAND_ID,
  MODE_ORDER_ORDER,
  MODE_RESULT_VIEW,
  MODE_VIEW_COMMAND_ID,
  MODE_VIEW_ORDER,
  createModeCommands,
  modeToastText,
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

/** 结构数据层替身：字段可写、`set*` 记录调用并发通知（与真实 store 同构）。 */
function createStore({
  modal = null,
  buckling = null,
  modeOrder = 1,
  resultView = 'mode',
  resultStep = 1,
  timeHistories = null,
  stepAvailability = null,
  caseName = null,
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
    calls,
    ...(stepAvailability === null ? {} : { stepAvailability: () => stepAvailability }),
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

test('振型命令组：id / tab / group / order 与结果页布局一致', () => {
  const { byId } = build()
  assert.equal(byId.size, 2)

  const view = byId.get(MODE_VIEW_COMMAND_ID)
  assert.ok(view !== undefined)
  assert.equal(MODE_VIEW_COMMAND_ID, 'struct.result.mode')
  assert.equal(view.tab, RESULT_TAB)
  assert.equal(view.group, MODE_COMMAND_GROUP)
  assert.equal(MODE_COMMAND_GROUP, RESULT_GROUP_DEFORMATION)
  assert.equal(view.order, MODE_VIEW_ORDER)
  assert.equal(view.size, 'small')
  assert.equal(typeof view.run, 'function')
  assert.equal(view.planned, undefined, '振型是真命令，不是占位')
  assert.equal(view.enabled, undefined, '无数据也不能禁用视图按钮')
  assert.match(view.icon, /^<svg /)

  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.ok(order !== undefined)
  assert.equal(MODE_ORDER_COMMAND_ID, 'struct.result.mode-order')
  assert.equal(order.kind, 'dropdown')
  assert.equal(titleOf(order), translate('zh-CN', 'struct.result.order'))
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

/* ─────────────────────────── 没有模态数据 ─────────────────────────── */

test('没有模态数据：下拉禁用 + 验收原文 tooltip，选项为空', () => {
  const { byId } = build()
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.deepEqual(order.options(), [])
  assert.equal(order.enabled(), false)
  assert.equal(order.disabledReason(), '当前结果没有模态数据（先做模态分析）')
  assert.equal(order.selected(), undefined)

  // 视图按钮仍然可点：切到振型，并明确说"先做模态分析"。
  const view = byId.get(MODE_VIEW_COMMAND_ID)
  const message = view.run()
  assert.equal(message, '当前结果没有模态数据（先做模态分析）')
})

test('无可用模态数据时（store 已弹求解指路 toast）：视图命令不再追加振型提示', () => {
  const { store, byId, reports } = build()
  store.hasAvailableResult = () => false
  const view = byId.get(MODE_VIEW_COMMAND_ID)
  assert.equal(view.run(), '')
  assert.deepEqual(reports, [], '报告通道保持安静：store 已经弹了「暂无结果…」')
  assert.equal(store.resultView, 'mode', '视图状态照常切换')
})

test('没有模态数据 + 屈曲数据：提示里补"屈曲只有因子、没有模态向量"', () => {
  const { byId, reports } = build({ buckling: { factors: [2.31], referenceCase: '恒载' } })
  const view = byId.get(MODE_VIEW_COMMAND_ID)
  view.run()
  assert.match(reports.at(-1), /^当前结果没有模态数据（先做模态分析）/)
  assert.match(reports.at(-1), /屈曲结果只有屈曲因子/)
  assert.match(reports.at(-1), /没有屈曲模态向量/)
  // 下拉的禁用原因保持验收原文（屈曲说明由画布/提示条承担）。
  assert.equal(
    byId.get(MODE_ORDER_COMMAND_ID).disabledReason(),
    '当前结果没有模态数据（先做模态分析）',
  )
})

test('modesOmitted：下拉禁用并显示服务端原因', () => {
  const { byId } = build({
    modal: { modes: [], modesOmitted: true, modesOmittedReason: '振型数据过大（12 MB）' },
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.equal(order.enabled(), false)
  assert.equal(order.disabledReason(), '振型数据过大（12 MB）')
  assert.deepEqual(order.options(), [])
})

/* ─────────────────────────── 有模态数据 ─────────────────────────── */

test('有模态数据：选项是 `第 k 阶 · f Hz`，默认第 1 阶', () => {
  const { byId } = build({ modal: MODAL })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.deepEqual(order.options(), [
    { value: '1', label: '第 1 阶 · 8.200 Hz' },
    { value: '2', label: '第 2 阶 · 3.417 Hz' },
    { value: '3', label: '第 3 阶 · 12.500 Hz' },
  ])
  assert.equal(order.selected(), '1')
  assert.equal(order.enabled(), true)
  assert.equal(order.disabledReason(), null)
})

test('modeToastText：短文案只保留阶次与频率（未收敛警告留给结果面板）', () => {
  assert.equal(modeToastText(MODAL, 1), '第 1 阶振型：f = 8.200 Hz')
  assert.equal(
    modeToastText({ frequencies: [8.2], modes: [[]] }, 1),
    '第 1 阶振型：f = 8.200 Hz',
    '未收敛警告由工作台结果面板承担，短回声不重复',
  )
  assert.equal(
    modeToastText({ frequencies: [], modes: [[1]] }, 1),
    '第 1 阶振型',
    '没有频率时不写 Hz，也不编造 0 Hz',
  )
})

test('选第 2 阶：落到 store.setModeOrder(2)，toast 写阶次与频率（短文案）', () => {
  const { store, reports, byId } = build({ modal: MODAL })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.equal(order.select('2'), undefined)
  assert.deepEqual(store.calls, ['setModeOrder:2'])
  assert.equal(store.modeOrder, 2)
  assert.equal(reports.at(-1), '第 2 阶振型：f = 3.417 Hz')
  // 切完阶次按钮文字跟着变（selected 现读 store）。
  assert.equal(order.selected(), '2')
})

test('select：非法值忽略，不写坏阶次', () => {
  const { store, byId } = build({ modal: MODAL })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  for (const bad of ['', '0', '-1', '2.5', 'abc', '  ', undefined, null, { value: '2' }]) {
    order.select(bad)
  }
  assert.deepEqual(store.calls, [])
  assert.equal(store.modeOrder, 1)
})

test('视图按钮：标题是纯名称，勾选态由 checked() 现读当前视图（与其它结果视图同一套）', () => {
  const { store, byId } = build({ modal: MODAL, resultView: 'deformation' })
  const view = byId.get(MODE_VIEW_COMMAND_ID)
  assert.equal(titleOf(view), '振型')
  assert.equal(view.checked(), false)
  view.run()
  assert.equal(store.resultView, MODE_RESULT_VIEW)
  assert.equal(titleOf(view), '振型', '勾选态不写进标题（否则按钮会变宽）')
  assert.equal(view.checked(), true)
  // 有数据时点击的提示条写当前阶次的短文案。
  assert.equal(byId.get(MODE_VIEW_COMMAND_ID).run(), '第 1 阶振型：f = 8.200 Hz')
})

/* ─────────────────────────── 功能区刷新时机 ─────────────────────────── */

test('订阅：modal 引用或 modeOrder 变了才刷新功能区', () => {
  const { store, refresh } = build({ modal: MODAL })
  assert.equal(refresh.refreshes, 0)

  // 无关字段变化（状态栏）不刷新。
  store.status = '就绪'
  store.emit()
  assert.equal(refresh.refreshes, 0)

  // 有数据后切阶次（set 方法内部 emit）→ 刷新一次。
  store.setModeOrder(2)
  assert.equal(refresh.refreshes, 1)

  // 同一阶次重复设置不 emit（真实 store 也不会），仍不刷新。
  store.setModeOrder(2)
  assert.equal(refresh.refreshes, 1)

  // 模态数据换代 → 刷新。
  store.modal = { ...MODAL, frequencies: [1, 2, 3] }
  store.emit()
  assert.equal(refresh.refreshes, 2)

  // 屈曲数据换代 → 也要刷新（提示条/按钮状态可能变）。
  store.buckling = { factors: [2] }
  store.emit()
  assert.equal(refresh.refreshes, 3)

  // dispose 后退订。
  const { commands } = build({ modal: MODAL })
  commands.dispose()
})


/* ─────────────────── 同一下拉：静力 / 时程 / 非线性 ─────────────────── */

test('变形视图 + 线性静力：只有 1 步可选（终态），标题是「步」', () => {
  const { byId, store } = build({
    resultView: 'deformation',
    stepAvailability: { kind: 'static', count: 1, reason: null },
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.equal(titleOf(order), '步')
  assert.deepEqual(order.options(), [{ value: '1', label: '第 1 步（终态）' }])
  assert.equal(order.enabled(), true, '单步不是禁用：下拉里确实有这一项')
  assert.equal(order.disabledReason(), null)
  assert.equal(order.selected(), '1')
  order.select('1')
  assert.deepEqual(store.calls, ['setResultStep:1'])
})

test('变形视图 + 时程：按帧数给选项（标签带 t），选中值写 resultStep', () => {
  const timeHistories = {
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
  const { byId, store, reports } = build({
    resultView: 'deformation',
    resultStep: 2,
    timeHistories,
    caseName: '时程',
    stepAvailability: { kind: 'time', count: 3, reason: null },
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.equal(titleOf(order), '步')
  assert.deepEqual(order.options(), [
    { value: '1', label: '第 1 步 · t = 0 s' },
    { value: '2', label: '第 2 步 · t = 0.01 s' },
    { value: '3', label: '第 3 步 · t = 0.02 s' },
  ])
  assert.equal(order.selected(), '2')
  order.select('3')
  assert.deepEqual(store.calls, ['setResultStep:3'])
  assert.equal(reports.at(-1), '第 3 步（t = 0.02 s）')
})

test('变形视图 + 非线性静力：只有末态，标题写明「仅末态」并解释限制', () => {
  const { byId, store, reports } = build({
    resultView: 'deformation',
    stepAvailability: {
      kind: 'static',
      count: 1,
      reason: '非线性静力只导出末态位移（内核限制），无法逐步查看',
    },
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.equal(titleOf(order), '步（仅末态）')
  assert.deepEqual(order.options(), [{ value: '1', label: '第 1 步（终态）' }])
  order.select('1')
  assert.deepEqual(store.calls, ['setResultStep:1'])
  assert.equal(reports.at(-1), '非线性静力只导出末态位移（内核限制），无法逐步查看')
})

test('内力视图：下拉禁用并说明只用于变形与振型', () => {
  const { byId } = build({
    resultView: 'momentY',
    stepAvailability: { kind: 'none', count: 0, reason: '步 / 阶次只用于变形与振型视图' },
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.deepEqual(order.options(), [])
  assert.equal(order.enabled(), false)
  assert.equal(order.disabledReason(), '步 / 阶次只用于变形与振型视图')
})

test('时程结果被截断：下拉禁用并显示服务端原因', () => {
  const { byId } = build({
    resultView: 'deformation',
    stepAvailability: {
      kind: 'none',
      count: 0,
      reason: '时程结果过大（> 2e6 个数），未下发逐步位移（只有峰值）',
    },
  })
  const order = byId.get(MODE_ORDER_COMMAND_ID)
  assert.equal(order.enabled(), false)
  assert.equal(order.disabledReason(), '时程结果过大（> 2e6 个数），未下发逐步位移（只有峰值）')
})
