/**
 * 「结果」页的**数据依赖**命令：步 / 阶次下拉 `struct.result.mode-order`。
 *
 * ## 「变形 / 振型」已合并成一条下拉（用户 2026-12-05 裁决）
 *
 * 2026-11-27 的裁决是「变形 / 振型 / 步阶三个控件」；用户 2026-12-05 更新为
 * 「变形与振型合并为一个下拉」，减少控件数量。合并后的
 * `struct.result.deformation`（id 不变、order 10、size 仍 small、恒可用）注册在
 * `view-commands.js` 的 `createResultCommands`：同一个下拉里选「变形 / 振型」，
 * 选项文案复用 `struct.result.deformation` / `struct.result.modeShape`。
 * 因此本模块**不再注册** `struct.result.mode`，只保留下面这条按数据自适应的下拉。
 *
 * ## 下拉跟着当前工况类型走（用户 2026-11-27 裁决）
 *
 * 同一条下拉在不同视图/工况下是不同语义，选项由 `result-step.js` 的
 * `stepAvailability` 统一决定：
 *
 * | 当前视图 / 工况 | 选项 | 选中值 |
 * |---|---|---|
 * | 振型视图 + 模态结果 | 第 1…n 阶（带频率） | `store.modeOrder` |
 * | 变形视图 + 时程工况 | 第 1…(steps+1) 步（带 t） | `store.resultStep` |
 * | 变形视图 + 线性静力 | 只有 1 步（终态） | `store.resultStep` |
 * | 变形视图 + 非线性静力 | 只有 1 步，标题写「仅末态」 | `store.resultStep` |
 * | 内力 / 应力 / 原始模型 | 禁用并说明只用于变形与振型 | — |
 *
 * 非线性静力只有末态是**内核限制**（`NonlinearOutcome.displacements` 只有
 * 最终构形，`loadSteps` 只是诊断计数）；这里如实显示 1 步并在标题里写明，
 * 不拿步数伪造多步。
 *
 * ## 为什么单独一个模块（而不是加进 `createResultCommands`）
 *
 * 「变形 / 振型」下拉的选项是静态两条，可以留在 `createResultCommands` 里；
 * 阶次下拉不同：选项必须按模态 / 时程 / 静力数据动态生成，没有数据时禁用并
 * 说明原因，还要在 `modal` / `timeHistories` 异步到达时刷新功能区。把这份
 * 数据依赖留在本模块，`view-commands.js` 不必订阅结果数据。
 *
 * ## 合并后的「变形」下拉为什么不禁用
 *
 * 与既有结果视图命令同一取舍：`enabled: false` 在 bio-ui 里是"禁用"，
 * 按钮会灰掉、tooltip 变成"当前不可用"，用户会以为振型功能坏了。没有模态
 * 数据时下拉照常可点，选「振型」后明确说「当前结果没有模态数据（先做模态分析）」。
 * 该提示的拼接（`modeUnavailablePrompt` / `modeToastText`）复用 `mode.js` 的
 * 纯函数，本模块只负责阶次下拉自己的禁用。
 *
 * ## 下拉的禁用
 *
 * 没有选项时**必须**禁用：点开空菜单比灰掉更糟。禁用原因按优先级给：
 * 数据自身原因（截断 / 没有时程结果 / `modesOmitted`）→ 视图不适用。
 */
import { t } from './i18n.js'
import { modeToastText, modeUnavailablePrompt } from './mode.js'
import {
  parseStepValue,
  stepAvailability,
  stepOptionsOf,
  timeHistoryOf,
} from './result-step.js'
import { RESULT_GROUP_DEFORMATION, RESULT_TAB } from './view-commands.js'

/** 结果视图枚举（store 白名单见 `loads.js` 的 `RESULT_VIEWS`）。 */
export const MODE_RESULT_VIEW = 'mode'

export const MODE_ORDER_COMMAND_ID = 'struct.result.mode-order'
/** 与「变形」同组：用户裁决把变形/振型/步阶放在「变形与模态」组。 */
export const MODE_COMMAND_GROUP = RESULT_GROUP_DEFORMATION
/** 分组标题（函数）：切语言后由 `refresh()` 现算，不在注册时冻结。 */
export const MODE_COMMAND_GROUP_LABEL = () => t('struct.group.deformation')
/**
 * 步 / 阶次下拉的 order：12。
 *
 * 变形下拉（「变形 / 振型」合并后）= 10（`view-commands.js`），本下拉紧随其后；
 * 原振型按钮占的 11 已随合并删除（放大 = 13、着色 = 14、原始构形 = 15）。
 */
export const MODE_ORDER_ORDER = 12

/**
 * 生成步 / 阶次下拉命令（「变形 / 振型」下拉在 `createResultCommands` 里）。
 *
 * @param {{
 *   store: object,
 *   report?: (message: string) => void,
 *   api?: { shell?: { ribbon?: { refresh?: () => void } } },
 * }} options `api` 只用于 `select()` 后刷新下拉文字（功能区是可选平台能力）
 * @returns {{
 *   commands: object[],
 *   dispose: () => void,
 *   options: () => { value: string, label: string }[],
 *   selected: () => string | undefined,
 *   select: (value: string) => void,
 * }}
 */
export function createModeCommands({ store, report = () => {}, api } = {}) {
  if (store === null || typeof store !== 'object') {
    throw new Error('createModeCommands 需要结构数据层 store（读 modal / modeOrder / resultStep）')
  }

  const say = (message) => {
    report(message)
    return message
  }

  /** 当前模态数据（旧 store 替身没有该字段时按"没有模态数据"处理）。 */
  const modalOf = () => (store.modal === undefined ? null : store.modal)
  /** 当前阶次：坏值回退到 1（store 已保证合法，这里只防旧替身/外部脚本）。 */
  const orderOf = () =>
    Number.isInteger(store.modeOrder) && store.modeOrder >= 1 ? store.modeOrder : 1
  /** 当前结果步：坏值回退到 1。 */
  const stepOf = () =>
    Number.isInteger(store.resultStep) && store.resultStep >= 1 ? store.resultStep : 1
  /** 当前时程历史（没有时 `null`）。 */
  const timeHistoryOfStore = () => timeHistoryOf(store.timeHistories, store.caseName)
  /** 当前工况类型（旧替身没有方法时按未知处理）。 */
  const caseTypeOf = () => (typeof store.caseTypeOf === 'function' ? store.caseTypeOf() : null)
  /** 当前下拉语义（mode / time / static / none）。 */
  const availabilityOf = () =>
    typeof store.stepAvailability === 'function'
      ? store.stepAvailability()
      : stepAvailability({
          resultView: store.resultView,
          caseType: caseTypeOf(),
          timeHistory: timeHistoryOfStore(),
          modal: modalOf(),
        })
  const isModeView = () => store.resultView === MODE_RESULT_VIEW
  const isStepView = () => isModeView() || store.resultView === 'deformation'

  const options = () => {
    const availability = availabilityOf()
    return stepOptionsOf(availability, { modal: modalOf(), timeHistory: timeHistoryOfStore() })
  }

  /** 功能区是可选平台能力：没有它只是按钮文字不更新，不影响 store。 */
  function refreshRibbon() {
    try {
      api?.shell?.ribbon?.refresh?.()
    } catch (error) {
      console.warn('[bio-plugin-struct] 刷新功能区失败', error)
    }
  }

  /**
   * 步 / 阶次下拉。
   *
   * `value` 是字符串化的 1 起序号（功能区下拉的契约）：
   *  - 振型视图 → 模态阶次（写 `store.setModeOrder`）；
   *  - 变形视图 → 时程帧 / 静力单步（写 `store.setResultStep`）。
   *
   * 非法脚本调用忽略——不把 `NaN` 写成当前状态。
   */
  const order = {
    id: MODE_ORDER_COMMAND_ID,
    kind: 'dropdown',
    title: () => {
      if (isModeView()) return t('struct.result.order')
      const availability = availabilityOf()
      // 非线性 / 施工阶段只有末态：标题直接写清楚，不让人以为"下拉坏了"。
      if (availability.kind === 'static' && availability.reason !== null) {
        return t('struct.result.step.finalTitle')
      }
      return t('struct.result.step')
    },
    tab: RESULT_TAB,
    group: MODE_COMMAND_GROUP,
    groupLabel: MODE_COMMAND_GROUP_LABEL,
    order: MODE_ORDER_ORDER,
    size: 'small',
    options,
    selected() {
      const list = options()
      if (list.length === 0) return undefined
      const value = String(isModeView() ? orderOf() : stepOf())
      return list.some((choice) => choice.value === value) ? value : list[0]?.value
    },
    select(value) {
      const parsed = parseStepValue(value)
      if (parsed === null) return
      if (isModeView()) {
        store.setModeOrder(parsed)
        const reason = modeUnavailablePrompt(modalOf(), store.buckling)
        say(reason === null ? modeToastText(modalOf(), orderOf()) : reason)
      } else if (isStepView()) {
        const availability = availabilityOf()
        if (availability.count <= 0) return
        store.setResultStep(parsed)
        // 单步（非线性/静力）选择后说明限制，而不是假装切换了一个状态。
        if (availability.reason !== null) say(availability.reason)
        else if (availability.kind === 'time') {
          const index = Math.min(Math.max(parsed, 1), availability.count) - 1
          const history = timeHistoryOfStore()
          const dt = history !== null && typeof history.dt === 'number' ? history.dt : 0
          const time = Number((index * dt).toFixed(3))
          say(t('struct.result.stepToast.time', { n: index + 1, t: String(time) }))
        } else {
          say(t('struct.result.stepToast.final'))
        }
      }
      refreshRibbon()
    },
    enabled: () => isStepView() && options().length > 0,
    disabledReason: () => {
      const availability = availabilityOf()
      if (availability.reason !== null) return availability.reason
      if (!isStepView()) return t('struct.result.step.viewOnly')
      if (options().length === 0) return t('struct.result.step.none')
      return null
    },
  }

  /**
   * 数据变化后刷新功能区（下拉选项与标题）。
   *
   * 必须订阅：`modal` / `timeHistories` 随求解/快照异步到达，宿主不保证在
   * 每条数据变化后都调 `ribbon.refresh()`。只在相关字段真的变了才刷新——
   * store 每次选中/悬停都会 emit，无条件刷新会让功能区每帧重建。
   */
  let disposeStore = () => {}
  if (typeof store.subscribe === 'function') {
    let last = {
      modal: modalOf(),
      order: orderOf(),
      step: stepOf(),
      buckling: store.buckling,
      resultView: store.resultView,
      timeHistories: store.timeHistories,
      document: store.document,
      caseName: store.caseName,
    }
    const off = store.subscribe(() => {
      const next = {
        modal: modalOf(),
        order: orderOf(),
        step: stepOf(),
        buckling: store.buckling,
        resultView: store.resultView,
        timeHistories: store.timeHistories,
        document: store.document,
        caseName: store.caseName,
      }
      const changed = Object.keys(next).some((key) => next[key] !== last[key])
      if (!changed) return
      last = next
      refreshRibbon()
    })
    if (typeof off === 'function') disposeStore = off
  }

  return {
    // 「变形 / 振型」合并后本模块只剩阶次下拉；见文件头 2026-12-05 裁决。
    commands: [order],
    dispose: () => {
      disposeStore()
    },
    options,
    selected: () => order.selected(),
    select: (value) => order.select(value),
  }
}
