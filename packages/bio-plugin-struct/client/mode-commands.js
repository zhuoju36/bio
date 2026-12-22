/**
 * 「结果」页的**数据依赖**命令：统一「阶次 / 步」下拉 `struct.result.mode-order`。
 *
 * ## 现在的语义（ADR-0074）
 *
 * 下拉按**当前选中的工况类型**列出可看的结果状态，而不是把全局的变形选项与
 * 振型选项混在一起：
 *
 *  - 模态工况 → 各阶振型（标签带频率）；
 *  - 屈曲工况 → 各阶屈曲模态（标签带屈曲因子）；
 *  - 时程工况 → 各保存的荷载步 / 帧（标签带 t）；
 *  - 非线性静力 → 按内核保存的各收敛荷载步列出（标签带 λ）；内核未导出逐步
 *    位移时退回末态并说明限制；
 *  - 线性静力 / 组合 → 只有一个终态。
 *
 * 选项生成统一走 `result-step.js` 的 `stepAvailability`（纯函数，与视口同源）；
 * 本模块只负责把可用性翻译成带族前缀的选项和提示文案。
 *
 * ## 模态并入变形视图
 *
 * 选择振型不再切到一个独立的 `mode` 结果视图：它与位移共用**变形视图**，
 * 视口根据当前工况的模态源（模态/屈曲）渲染。`resultView` 的 `'mode'` 值
 * 仅作为旧设置/旧测试的兼容别名保留，本模块不再设置它。
 *
 * ## 选项编码
 *
 * | value | 含义 | 选择后 |
 * |---|---|---|
 * | `static` | 变形视图终态（静力 / 非线性末态） | `setResultView('deformation')` |
 * | `step:n` | 变形视图第 n 个时程帧（1 起） | `setResultView('deformation')` + `setResultStep(n)` |
 * | `mode:n` | 第 n 阶振型 / 屈曲模态（1 起） | `setResultView('deformation')` + `setModeOrder(n)` |
 *
 * ## 标题为什么不再随视图变
 *
 * 合并前标题在「阶次 / 步 / 步（仅末态）」之间切换，因为同一个下拉只能表达一种
 * 语义；现在选项自己写明了状态（「变形 第 3 步 · t = …」/「振型 第 2 阶 · … Hz」/
 * 「屈曲模态 第 1 阶 · λ = …」），标题固定为「阶次 / 步」即可。
 */
import { formatReadout } from './display-number.js'
import { t } from './i18n.js'
import {
  bucklingToastText,
  modeFactor,
  modeFrequency,
  modeToastText,
} from './mode.js'
import {
  parseStepValue,
  stepAvailability,
  stepTimeText,
} from './result-step.js'
import { RESULT_GROUP_DEFORMATION, RESULT_TAB } from './view-commands.js'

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
      'createModeCommands 需要结构数据层 store（读当前工况结果 / resultStep）',
    )
  }

  const say = (message) => {
    report(message)
    return message
  }

  /** 当前模态数据（旧 store 替身没有该字段时按“没有模态数据”处理）。 */
  const modalOf = () => (store.modal === undefined ? null : store.modal)
  /** 当前屈曲数据（含模态向量；旧 store 替身按“没有”处理）。 */
  const bucklingOf = () => (store.buckling === undefined ? null : store.buckling)
  /** 当前阶次：坏值回退到 1（store 已保证合法，这里只防旧替身/外部脚本）。 */
  const orderOf = () =>
    Number.isInteger(store.modeOrder) && store.modeOrder >= 1 ? store.modeOrder : 1
  /** 当前结果步：坏值回退到 1。 */
  const stepOf = () =>
    Number.isInteger(store.resultStep) && store.resultStep >= 1 ? store.resultStep : 1
  /** 当前时程历史（没有时 `null`；来自当前工况的 `cases[name]`）。 */
  const timeHistoryOfStore = () =>
    typeof store.activeTimeHistory === 'function' ? store.activeTimeHistory() : null
  /** 当前工况类型（旧替身没有方法时按未知处理）。 */
  const caseTypeOf = () => (typeof store.caseTypeOf === 'function' ? store.caseTypeOf() : null)
  /** 当前工况的非线性逐荷载步结果（旧替身没有时按没有处理）。 */
  const nonlinearStepsOfStore = () =>
    typeof store.activeNonlinearSteps === 'function' ? store.activeNonlinearSteps() : null
  /**
   * 当前反应谱结果。`undefined` = 老替身 / 旧 store 没提供判断依据（保持旧口径）；
   * `null` = 确定没有结果（未求解）；对象 = 有结果。
   */
  const responseSpectrumOfStore = () => {
    if (typeof store.activeResponseSpectrum === 'function') {
      // 真实 store 没有结果时返回 `null`；旧替身若返回 `undefined` 也按"没有结果"
      // 处理（方法存在即代表它能判定）。
      return store.activeResponseSpectrum() ?? null
    }
    const cases =
      store.solution !== null && typeof store.solution === 'object'
        ? store.solution.cases
        : undefined
    if (cases === null || cases === undefined || typeof cases !== 'object') return undefined
    const name = store.caseName
    const entry = typeof name === 'string' ? cases[name] : undefined
    if (
      entry !== null &&
      typeof entry === 'object' &&
      entry.kind === 'response-spectrum'
    ) {
      return entry.responseSpectrum !== null && typeof entry.responseSpectrum === 'object'
        ? entry.responseSpectrum
        : null
    }
    return null
  }

  /** 当前工况自身的阶次/步描述（不依赖结果视图）。 */
  const availabilityOf = () => {
    const input = {
      caseType: caseTypeOf(),
      timeHistory: timeHistoryOfStore(),
      modal: modalOf(),
      buckling: bucklingOf(),
      nonlinearSteps: nonlinearStepsOfStore(),
    }
    const responseSpectrum = responseSpectrumOfStore()
    if (responseSpectrum !== undefined) input.responseSpectrum = responseSpectrum
    return stepAvailability(input)
  }

  /** 当前变形族（模态现在也在变形视图里）是否有可画结果。 */
  const deformationAvailable = () => {
    if (typeof store.hasAvailableResult === 'function') {
      return store.hasAvailableResult('deformation') === true
    }
    return true
  }

  /** 屈曲模态选项：因子可用时带 λ；没有因子也不伪造。 */
  const bucklingChoices = (count) => {
    const buckling = bucklingOf()
    const choices = []
    for (let order = 1; order <= count; order += 1) {
      const factor = modeFactor(buckling, order)
      choices.push({
        value: `mode:${String(order)}`,
        label:
          factor === undefined
            ? t('struct.result.option.bucklingMode', { n: order })
            : t('struct.result.option.bucklingModeFactor', {
                n: order,
                factor: formatReadout(factor, { digits: 3 }),
              }),
      })
    }
    return choices
  }

  /** 模态振型选项：频率可用时带 Hz。 */
  const modalChoices = (count) => {
    const modal = modalOf()
    const choices = []
    for (let order = 1; order <= count; order += 1) {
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

  /** 非线性逐荷载步选项：标签带 λ；没有 λ 时也不伪造。 */
  const nonlinearStepChoices = (count) => {
    const entry = nonlinearStepsOfStore()
    const steps = entry !== null && Array.isArray(entry.steps) ? entry.steps : []
    const choices = []
    for (let index = 0; index < count; index += 1) {
      const loadFactor = steps[index]?.loadFactor
      choices.push({
        value: `step:${String(index + 1)}`,
        label:
          typeof loadFactor === 'number' && Number.isFinite(loadFactor)
            ? t('struct.result.option.nonlinearStep', {
                n: index + 1,
                factor: formatReadout(loadFactor, { digits: 3 }),
              })
            : t('struct.result.option.nonlinearStepNoFactor', { n: index + 1 }),
      })
    }
    return choices
  }

  /** 时程逐帧选项：标签带 t = k × dt。 */
  const stepChoices = (count) => {
    const history = timeHistoryOfStore()
    const choices = []
    for (let index = 0; index < count; index += 1) {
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

  /** 统一下拉选项：内容完全由当前工况类型决定。 */
  const options = () => {
    const availability = availabilityOf()
    // ADR-0075：反应谱只有「幅值 / 包络」一档；组合包络只有「包络」一档。
    // 它们不是变形，不能因为 deformationAvailable=false 就被过滤掉（RSA 本来
    // 就不画变形）。
    if (availability.kind === 'amplitude') {
      return availability.count > 0
        ? [{ value: 'amplitude', label: t('struct.result.option.spectrumAmplitude') }]
        : []
    }
    if (availability.kind === 'envelope') {
      return [{ value: 'envelope', label: t('struct.result.option.envelope') }]
    }
    if (!deformationAvailable()) return []
    if (availability.kind === 'mode') {
      if (availability.count <= 0) return []
      return availability.modeKind === 'buckling'
        ? bucklingChoices(availability.count)
        : modalChoices(availability.count)
    }
    if (availability.kind === 'time') {
      return availability.count > 0 ? stepChoices(availability.count) : []
    }
    if (availability.kind === 'nonlinear') {
      return availability.count > 0 ? nonlinearStepChoices(availability.count) : []
    }
    if (availability.kind === 'static') {
      return [{ value: 'static', label: t('struct.result.option.deformationFinal') }]
    }
    return []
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
   * 统一下拉。
   *
   * `value` 的族前缀决定选择后写哪个步 / 阶字段；模态与位移都进入同一个
   * 变形视图，`selected()` 只按当前工况的可用性反向编码。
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
      const availability = availabilityOf()
      // 反应谱 / 组合包络不是变形状态，按当前结果本身返回；不受当前视图影响。
      if (availability.kind === 'amplitude') return has('amplitude') ? 'amplitude' : undefined
      if (availability.kind === 'envelope') return has('envelope') ? 'envelope' : undefined
      if (store.resultView !== 'deformation') {
        // 内力 / 应力 / 原始模型等视图：下拉是“回到变形”的入口，不冒充当前
        // 视图正在显示的结果；有终态项时仍显示 static（与旧口径一致）。
        return has('static') ? 'static' : undefined
      }
      if (availability.kind === 'mode') {
        const value = `mode:${String(orderOf())}`
        return has(value) ? value : undefined
      }
      if (availability.kind === 'time' || availability.kind === 'nonlinear') {
        const value = `step:${String(stepOf())}`
        return has(value) ? value : undefined
      }
      return has('static') ? 'static' : undefined
    },
    select(value) {
      if (typeof value !== 'string' || value === '') return
      if (value === 'amplitude') {
        const availability = availabilityOf()
        if (availability.kind !== 'amplitude' || availability.count <= 0) return
        // 反应谱工况**不能**切到缩放变形视图（ADR-0075）：保留当前视图，只把
        // 「只有幅值、符号包络在含 RSA 的组合里」这条口径说清楚。
        if (availability.reason !== null) say(availability.reason)
        refreshRibbon()
        return
      }
      if (value === 'envelope') {
        const availability = availabilityOf()
        if (availability.kind !== 'envelope') return
        // 组合包络的变形视图用 governing 支（逐分量取最不利）；有位移时才切。
        if (deformationAvailable()) store.setResultView('deformation')
        if (availability.reason !== null) say(availability.reason)
        refreshRibbon()
        return
      }
      if (value === 'static') {
        const availability = availabilityOf()
        if (availability.kind !== 'static' || availability.count <= 0) return
        if (!deformationAvailable()) return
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
      const availability = availabilityOf()
      if (availability.kind === 'none' || availability.count <= 0) return

      if (match[1] === 'mode') {
        if (availability.kind !== 'mode' || parsed > availability.count) return
        // 模态与位移共用变形视图；视口按当前工况的模态源（模态/屈曲）渲染。
        store.setResultView('deformation')
        store.setModeOrder(parsed)
        if (availability.reason !== null) {
          say(availability.reason)
        } else {
          const order = orderOf()
          say(
            availability.modeKind === 'buckling'
              ? bucklingToastText(bucklingOf(), order)
              : modeToastText(modalOf(), order),
          )
        }
        refreshRibbon()
        return
      }

      if (availability.kind !== 'time' && availability.kind !== 'nonlinear') return
      const step = Math.min(parsed, availability.count)
      store.setResultView('deformation')
      store.setResultStep(step)
      if (availability.kind === 'nonlinear') {
        const entry = nonlinearStepsOfStore()
        const loadFactor = Array.isArray(entry?.steps) ? entry.steps[step - 1]?.loadFactor : undefined
        say(
          typeof loadFactor === 'number' && Number.isFinite(loadFactor)
            ? t('struct.result.stepToast.nonlinear', {
                n: step,
                factor: formatReadout(loadFactor, { digits: 3 }),
              })
            : t('struct.result.option.nonlinearStepNoFactor', { n: step }),
        )
      } else {
        say(
          t('struct.result.stepToast.time', {
            n: step,
            t: stepTimeText(timeHistoryOfStore(), step - 1),
          }),
        )
      }
      refreshRibbon()
    },
    // 选项为空时 bio-ui 也会禁用；显式声明只是让意图可读。
    enabled: () => options().length > 0,
    disabledReason: () => {
      if (options().length > 0) return null
      // 数据自身原因优先：时程被截断 / 模态振型被省略时，重新求解也拿不到图，
      // 如实转述服务端原因比笼统的“先求解”更有用。
      const availability = availabilityOf()
      if (availability.reason !== null) return availability.reason
      if (availability.kind === 'static' && !deformationAvailable()) {
        return t('struct.result.need-solve')
      }
      return t('struct.result.need-solve')
    },
  }

  /**
   * 数据变化后刷新功能区（下拉选项与按钮文字）。
   *
   * 必须订阅：模态/屈曲 / 时程 / 结果随求解/快照异步到达，宿主不保证在每条
   * 数据变化后都调 `ribbon.refresh()`。只在相关字段真的变了才刷新。
   */
  let disposeStore = () => {}
  if (typeof store.subscribe === 'function') {
    let last = {
      modal: modalOf(),
      buckling: bucklingOf(),
      order: orderOf(),
      step: stepOf(),
      resultView: store.resultView,
      solution: store.solution,
      document: store.document,
      caseName: store.caseName,
    }
    const off = store.subscribe(() => {
      const next = {
        modal: modalOf(),
        buckling: bucklingOf(),
        order: orderOf(),
        step: stepOf(),
        resultView: store.resultView,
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
    commands: [order],
    dispose: () => {
      disposeStore()
    },
    options,
    selected: () => order.selected(),
    select: (value) => order.select(value),
  }
}
