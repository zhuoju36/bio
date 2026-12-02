/**
 * 「结果」页的**变形 / 振型**数据依赖命令：振型视图按钮
 * `struct.result.mode` + 步/阶次下拉 `struct.result.mode-order`。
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
 * 其它结果视图的可用性与数据无关（无结果也允许切，视口写"暂无结果"）；
 * 振型 / 时程不同：
 *
 *  - **下拉**必须按当前数据动态生成选项，没有数据时禁用并说明原因；
 *  - 振型按钮点击后的提示要引用 `modal` / `buckling`（频率、归一化说明、
 *    "屈曲只有因子"），逻辑集中在本模块，`view-commands.js` 不必认识模态数据。
 *
 * ## 视图按钮为什么不禁用
 *
 * 与既有结果视图命令同一取舍：`enabled: false` 在 bio-ui 里是"禁用"，
 * 按钮会灰掉、tooltip 变成"当前不可用"，用户会以为振型功能坏了。没有模态
 * 数据时按钮照常可点，点击后明确说「当前结果没有模态数据（先做模态分析）」。
 *
 * ## 下拉的禁用
 *
 * 没有选项时**必须**禁用：点开空菜单比灰掉更糟。禁用原因按优先级给：
 * 数据自身原因（截断 / 没有时程结果 / `modesOmitted`）→ 视图不适用。
 */
import { t } from './i18n.js'
import { modePromptText, modeUnavailablePrompt } from './mode.js'
import {
  parseStepValue,
  stepAvailability,
  stepOptionsOf,
  timeHistoryOf,
} from './result-step.js'
import { RESULT_GROUP_DEFORMATION, RESULT_TAB } from './view-commands.js'

/** 结果视图枚举（store 白名单见 `loads.js` 的 `RESULT_VIEWS`）。 */
export const MODE_RESULT_VIEW = 'mode'

export const MODE_VIEW_COMMAND_ID = 'struct.result.mode'
export const MODE_ORDER_COMMAND_ID = 'struct.result.mode-order'
/** 与「变形」同组：用户裁决把变形/振型/步阶放在「变形与模态」组。 */
export const MODE_COMMAND_GROUP = RESULT_GROUP_DEFORMATION
/** 分组标题（函数）：切语言后由 `refresh()` 现算，不在注册时冻结。 */
export const MODE_COMMAND_GROUP_LABEL = () => t('struct.group.deformation')
/** 变形 = 10；振型紧跟其后 = 11，步/阶次下拉 = 12（原始构形开关 = 15）。 */
export const MODE_VIEW_ORDER = 11
/** 步/阶次下拉是「变形与模态」组里紧跟振型的一条（下一组「内力」从 20 起）。 */
export const MODE_ORDER_ORDER = 12

/** 24×24 Inline SVG：一条带结点的振型曲线（与视图页图标同一套画法）。 */
const MODE_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M2 12c3.5-9 6.5-9 10 0s6.5 9 10 0"/>' +
  '<path d="M2 19h20" opacity=".5"/>' +
  '<circle cx="7" cy="6.2" r="1.3"/><circle cx="12" cy="12" r="1.3"/>' +
  '<circle cx="17" cy="17.8" r="1.3"/>' +
  '</svg>'

/**
 * 振型切换成功的 **toast 短文案**（`第 1 阶振型：f = 8.200 Hz`）。
 *
 * 为什么不再把 `modePromptText()` 的完整说明写进回声：结果页回声已经改走
 * 顶部居中的单行 pill（`bio-viewport` 的 `overlay.ts`，最宽 360px），完整说明会被省略号截掉，
 * 反而看不到阶次与频率。归一化说明仍由画布图例（`struct.viewport.legend.mode`）
 * 与色标标题承担；未收敛警告由工作台结果面板的
 * `workbench.results.modal-unconverged` 承担，信息没有丢。
 *
 * 实现上从完整文案**截到第一个逗号**，不另写一套阶次/频率拼接：避免与
 * `modePromptText()` 的口径（缺频率不编造 Hz）漂移，也不再新增中文字面量。
 *
 * @param {unknown} modal
 * @param {number} order 1 起的阶次
 * @returns {string}
 */
export function modeToastText(modal, order) {
  const full = modePromptText(modal, order)
  const cut = full.indexOf('，')
  return cut === -1 ? full : full.slice(0, cut)
}

/**
 * 生成振型 / 步阶命令组。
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
   * 「振型」视图按钮。
   *
   * 标题是**纯名称**（`振型`）；勾选态由 `checked()` 现读 `store.resultView`，
   * bio-ui 用恒定 1em 的勾选槽显示 ✓——不写进标题，切视图不会改变按钮宽度。
   * 注册器只在标题变化时重注册；勾选变化只调 `refresh()` 就地换槽。
   */
  const view = {
    id: MODE_VIEW_COMMAND_ID,
    title: () => t('struct.result.modeShape'),
    checked: () => store.resultView === MODE_RESULT_VIEW,
    tab: RESULT_TAB,
    group: MODE_COMMAND_GROUP,
    groupLabel: MODE_COMMAND_GROUP_LABEL,
    order: MODE_VIEW_ORDER,
    size: 'small',
    icon: MODE_ICON,
    run() {
      // 无模态数据也允许切：视口会写"暂无振型数据"，用户能看到原因；
      // 禁用按钮反而会被误读成"振型功能没做"。
      //
      // 没有可用模态数据时 store 已经弹「暂无结果：请先在「分析」页点求解」；
      // 这里不再追加"暂无振型数据"——同一个 toast 会被后一句盖掉，指路信息
      // 反而丢了。
      const available =
        typeof store.hasAvailableResult === 'function'
          ? store.hasAvailableResult(MODE_RESULT_VIEW)
          : true
      store.setResultView(MODE_RESULT_VIEW)
      if (!available) return ''
      const reason = modeUnavailablePrompt(modalOf(), store.buckling)
      return say(reason === null ? modeToastText(modalOf(), orderOf()) : reason)
    },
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
    commands: [view, order],
    dispose: () => {
      disposeStore()
    },
    options,
    selected: () => order.selected(),
    select: (value) => order.select(value),
  }
}
