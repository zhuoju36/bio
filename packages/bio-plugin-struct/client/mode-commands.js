/**
 * 「结果」页的**数据依赖**命令：统一「阶次 / 步」下拉 `struct.result.mode-order`。
 *
 * ## 用户 2026-12-05 二次裁决：不做变形 / 振型切换，变形按钮 + 统一下拉
 *
 * 同日第一次裁决是「变形 / 振型合并成一个下拉」；用户随即二次裁决：
 * 「振型也是一种变形，不需要切换，合二为一就可以了」。因此：
 *
 *  - 「变形」回到**普通小按钮**（id / order 不变，`view-commands.js` 生成）：
 *    勾选态 = 当前视图属于**变形族**（`deformation` 或 `mode`），点击总是切回
 *    变形视图（当前步 / 终态）；
 *  - 本模块的 `struct.result.mode-order` 变成**统一下拉**：选项同时包含变形族
 *    的「变形（终态）」/「变形 第 n 步（带 t）」与振型族的「振型 第 n 阶
 *    （带 f）」。选哪一项就**直接切到对应视图并设置步 / 阶次**，不再需要
 *    “先切视图、再选阶次”两步。
 *
 * 所以本模块**不再注册** `struct.result.mode`，也不再生成「变形 / 振型」下拉。
 * store 里 `resultView` 的 `deformation` / `mode` 区分保留（振型幅值归一化、
 * 着色模式、色标标题都依赖它）——这里只改 Ribbon 交互，不改视图语义。
 *
 * ## 选项编码
 *
 * `value` 是稳定标识（不是序号），`label` 才是用户文字。选项里的族前缀让
 * 「步」与「阶」一眼可分：
 *
 * | value | 含义 | 选择后 |
 * |---|---|---|
 * | `step:n` | 变形视图第 n 个时程帧（1 起） | `setResultView('deformation')` + `setResultStep(n)` |
 * | `static` | 变形视图终态（静力 / 非线性末态） | `setResultView('deformation')` |
 * | `mode:n` | 振型第 n 阶（1 起） | `setResultView('mode')` + `setModeOrder(n)` |
 *
 * 变形族只在**有变形结果**时出现，振型族只在**有模态数据**时出现；两者都
 * 没有时下拉禁用，原因沿用结果视图的「暂无结果：先求解」口径。变形族是时程
 * 还是静力仍由 `result-step.js` 的 `stepAvailability` 统一判定（与视口同一
 * 口径），不在功能区另写一套。
 *
 * ## 为什么还要单独一个模块（而不是加进 `createResultCommands`）
 *
 * 选项要按 `modal` / `timeHistories` / 当前工况动态生成，还要在数据异步到达
 * 时刷新功能区；把这份数据依赖留在本模块，`view-commands.js` 不必订阅结果数据。
 *
 * ## 标题为什么不再随视图变
 *
 * 合并前标题在「阶次 / 步 / 步（仅末态）」之间切换，因为同一个下拉只能表达
 * 一种语义；合并后选项本身写明了族与状态（「变形 第 3 步 · t = …」/「振型
 * 第 2 阶 · … Hz」），标题固定为「阶次 / 步」即可——标题再切换反而会让按钮
 * 宽度变化、整组位移。
 */
import { formatReadout } from './display-number.js'
import { t } from './i18n.js'
import {
  modeAvailability,
  modeCount,
  modeFrequency,
  modeToastText,
  modeUnavailablePrompt,
} from './mode.js'
import {
  parseStepValue,
  stepAvailability,
  stepTimeText,
  timeHistoryOf,
} from './result-step.js'
import { RESULT_GROUP_DEFORMATION, RESULT_TAB } from './view-commands.js'

/** 结果视图枚举（store 白名单见 `loads.js` 的 `RESULT_VIEWS`）。 */
export const MODE_RESULT_VIEW = 'mode'

export const MODE_ORDER_COMMAND_ID = 'struct.result.mode-order'
/** 与「变形」同组：用户裁决把变形 / 振型 / 步阶放在「变形与模态」组。 */
export const MODE_COMMAND_GROUP = RESULT_GROUP_DEFORMATION
/** 分组标题（函数）：切语言后由 `refresh()` 现算，不在注册时冻结。 */
export const MODE_COMMAND_GROUP_LABEL = () => t('struct.group.deformation')
/**
 * 统一下拉的 order：12。
 *
 * 「变形」按钮 = 10（`view-commands.js`），本下拉紧随其后；放大 = 13、
 * 着色 = 14、原始构形 = 15。
 */
export const MODE_ORDER_ORDER = 12

/**
 * 生成统一「阶次 / 步」下拉命令。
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
    throw new Error(
      'createModeCommands 需要结构数据层 store（读 modal / resultStep / timeHistories）',
    )
  }

  const say = (message) => {
    report(message)
    return message
  }

  /** 当前模态数据（旧 store 替身没有该字段时按“没有模态数据”处理）。 */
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

  const isModeView = () => store.resultView === MODE_RESULT_VIEW
  const isDeformationView = () => store.resultView === 'deformation'

  /**
   * 变形族是否有可用结果。
   *
   * 与结果视图按钮同一判据（`store.hasAvailableResult('deformation')`）：时程
   * 工况没有 `cases` 条目，只看 `solution` 会把“有时程结果却提示去求解”写进
   * 下拉。旧 store 替身没有这个入口时按“有结果”处理，否则真机上会因方法缺失
   * 而恒禁用。
   */
  const deformationAvailable = () => {
    if (typeof store.hasAvailableResult === 'function') {
      return store.hasAvailableResult('deformation') === true
    }
    return true
  }

  /**
   * 变形族的可用性：**固定按 deformation 视图算**，与当前视图无关。
   *
   * 统一后下拉在振型 / 内力视图里也能开，不能再拿 `store.stepAvailability()`
   * （它按当前视图给语义）——那会让“在振型视图里选变形第 3 步”永远没有选项。
   */
  const deformationAvailabilityOf = () =>
    stepAvailability({
      resultView: 'deformation',
      caseType: caseTypeOf(),
      timeHistory: timeHistoryOfStore(),
      modal: modalOf(),
    })

  /** 变形族选项：时程逐帧带 t；静力 / 非线性只有终态。 */
  const deformationChoices = () => {
    if (!deformationAvailable()) return []
    const availability = deformationAvailabilityOf()
    if (availability.count <= 0) return []
    if (availability.kind !== 'time') {
      return [{ value: 'static', label: t('struct.result.option.deformationFinal') }]
    }
    const history = timeHistoryOfStore()
    const choices = []
    for (let index = 0; index < availability.count; index += 1) {
      choices.push({
        value: `step:${String(index + 1)}`,
        label: t('struct.result.option.deformationStep', {
          n: index + 1,
          t: stepTimeText(history, index),
        }),
      })
    }
    return choices
  }

  /** 振型族选项：有模态数据时给 1…n 阶，频率可用时带 f。 */
  const modeChoices = () => {
    const modal = modalOf()
    if (modeAvailability(modal) !== null) return []
    const choices = []
    for (let order = 1; order <= modeCount(modal); order += 1) {
      const frequency = modeFrequency(modal, order)
      choices.push({
        value: `mode:${String(order)}`,
        label:
          frequency === undefined
            ? t('struct.result.option.mode', { n: order })
            : t('struct.result.option.modeHz', {
                n: order,
                f: formatReadout(frequency, { digits: 3 }),
              }),
      })
    }
    return choices
  }

  /** 统一下拉选项：变形族在前、振型族在后。 */
  const options = () => [...deformationChoices(), ...modeChoices()]

  /** 功能区是可选平台能力：没有它只是按钮文字不更新，不影响 store。 */
  function refreshRibbon() {
    try {
      api?.shell?.ribbon?.refresh?.()
    } catch (error) {
      console.warn('[bio-plugin-struct] 刷新功能区失败', error)
    }
  }

  /**
   * 统一下拉。
   *
   * `value` 的族前缀决定选择后切哪个视图、写哪个步 / 阶字段；`selected()` 按
   * 当前视图反向编码，让按钮文字始终是“现在看的是哪一项”。
   */
  const order = {
    id: MODE_ORDER_COMMAND_ID,
    kind: 'dropdown',
    title: () => t('struct.result.orderStep'),
    tab: RESULT_TAB,
    group: MODE_COMMAND_GROUP,
    groupLabel: MODE_COMMAND_GROUP_LABEL,
    order: MODE_ORDER_ORDER,
    size: 'small',
    options,
    selected() {
      const choices = options()
      if (choices.length === 0) return undefined
      const has = (value) => choices.some((choice) => choice.value === value)
      if (isModeView()) {
        const value = `mode:${String(orderOf())}`
        return has(value) ? value : undefined
      }
      if (isDeformationView()) {
        if (deformationAvailabilityOf().kind === 'time') {
          const value = `step:${String(stepOf())}`
          return has(value) ? value : undefined
        }
        return has('static') ? 'static' : undefined
      }
      // 内力 / 应力 / 原始模型等视图：下拉是“回到变形或振型”的入口，不冒充
      // 当前结果；有终态项时按验收口径显示 static，否则留空（「未选择」）。
      return has('static') ? 'static' : undefined
    },
    select(value) {
      if (typeof value !== 'string' || value === '') return
      if (value === 'static') {
        if (!deformationAvailable()) return
        const availability = deformationAvailabilityOf()
        if (availability.count <= 0) return
        store.setResultView('deformation')
        // 非线性 / 施工阶段只有末态是内核限制：选择时如实说明，不假装切了多步。
        if (availability.reason !== null) say(availability.reason)
        refreshRibbon()
        return
      }
      const match = /^(step|mode):([0-9]+)$/.exec(value)
      if (match === null) return
      const parsed = parseStepValue(match[2])
      if (parsed === null) return
      if (match[1] === 'mode') {
        // 与合并前的「振型」按钮逐字一致：先切视图，再按实际阶次给短文案；
        // 没有模态数据时明确说“先做模态分析”（有屈曲数据再补一句）。
        store.setResultView(MODE_RESULT_VIEW)
        store.setModeOrder(parsed)
        const reason = modeUnavailablePrompt(modalOf(), store.buckling)
        say(reason === null ? modeToastText(modalOf(), orderOf()) : reason)
        refreshRibbon()
        return
      }
      const availability = deformationAvailabilityOf()
      if (availability.kind !== 'time' || availability.count <= 0) return
      const step = Math.min(parsed, availability.count)
      store.setResultView('deformation')
      store.setResultStep(step)
      say(
        t('struct.result.stepToast.time', {
          n: step,
          t: stepTimeText(timeHistoryOfStore(), step - 1),
        }),
      )
      refreshRibbon()
    },
    // 选项为空时 bio-ui 也会禁用；显式声明让“从任何视图都能开”的意图可读。
    enabled: () => options().length > 0,
    disabledReason: () => {
      if (options().length > 0) return null
      // 数据自身原因优先：时程被截断 / 模态振型被省略时，重新求解也拿不到图，
      // 如实转述服务端原因比笼统的“先求解”更有用。
      const modal = modalOf()
      if (modal !== null) {
        const reason = modeAvailability(modal)
        if (reason !== null) return reason
      }
      const hasSolution = store.solution !== null && store.solution !== undefined
      if (caseTypeOf() !== 'modal' && (deformationAvailable() || hasSolution)) {
        const availability = deformationAvailabilityOf()
        if (availability.reason !== null && availability.kind !== 'static') {
          return availability.reason
        }
      }
      // 其余（还没求解 / 当前工况没有结果）：沿用结果视图的统一指路。
      return t('struct.result.need-solve')
    },
  }

  /**
   * 数据变化后刷新功能区（下拉选项与按钮文字）。
   *
   * 必须订阅：`modal` / `timeHistories` / `solution` 随求解/快照异步到达，宿主
   * 不保证在每条数据变化后都调 `ribbon.refresh()`。只在相关字段真的变了才
   * 刷新——store 每次选中/悬停都会 emit，无条件刷新会让功能区每帧重建。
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
      solution: store.solution,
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
        solution: store.solution,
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
    // 2026-12-05 二次裁决后，本模块只剩这一条统一下拉；「变形」按钮在
    // `createResultCommands` 里。
    commands: [order],
    dispose: () => {
      disposeStore()
    },
    options,
    selected: () => order.selected(),
    select: (value) => order.select(value),
  }
}
