/**
 * 「结果」页的**工况 / 组合选择器**（功能区下拉命令，`struct.result.case`）。
 *
 * ## 为什么需要它
 *
 * 求解器返回多个工况/组合时，视口原来永远显示 `cases[0]`（见
 * `bio-plugin-struct/client/store.js` 的 `setCase`：方法存在，但除测试外没有
 * 调用方）。用户看不到「风载」「基本组合」，而且界面**没有任何提示**说还有
 * 别的结果。这个下拉把"结果里有哪几条、现在看的是哪一条"变成可见操作。
 *
 * ## 选项从哪来
 *
 * ADR-0074 的结果契约里，`run.result.cases` 是每工况判断联合：静力、非线性、
 * 模态、屈曲、时程都按工况名在这里；`run.result.combinations` 独立成表。
 * 选择器把两者合成一个列表，不再有 `modalCases` / `bucklingCases` /
 * `timeHistories` 之类的旁路来源。
 *
 * 文档里的 `loadCases` / `loadCombinations` 同时用来给标签加类型后缀：
 * `恒载 · 工况`、`基本组合 · 组合`；文档缺失或名字对不上时只显示名字。
 *
 * **只有 `statuses[name] === 'finished'` 的工况才进列表**：未运行 / 无法启动 /
 * 未完成的工况没有可看的结果。组合没有状态表条目——有结果才列；按需模式下
 * 尚未合成但引用的每条工况都已有运行结果的组合也列，依赖未运行工况的不列。
 * 没有状态表时（旧宿主 / 手工夹具）不按状态过滤，避免把整个下拉清空。
 *
 * ## 过期 / 未求解
 *
 * `run` 不存在 → 选项为空、按钮禁用、tooltip「尚未求解」；
 * `stale` 为真 → 选项为空、tooltip「结果已过期，请重新求解」。过期结果连
 * 工况列表都不给：列表本身会让人以为"选一条就能看"（ADR-0017 §一）。
 *
 * ## 与视口的分工
 *
 * 本模块只保存"当前选中的名字"并派发 `bio:struct-set-case`；视口 store 负责
 * 真正切换并广播 `bio:struct-case-changed`，本模块收到确认后再同步一次。
 * 两个客户端插件互不依赖，窗口事件是仓库已有的跨包通道（与施工阶段幽灵同构）。
 */

import { t } from './i18n.js'
import { isEnvelopeEntry, isRecord, isResponseSpectrumEntry } from './result-outcomes.js'

/** 请求视口切换工况（`detail = { caseName }`）。 */
export const CASE_SET_EVENT = 'bio:struct-set-case'
/** 视口确认工况已切换（`detail = { caseName }`）。 */
export const CASE_CHANGED_EVENT = 'bio:struct-case-changed'

/** 命令 id / 页签 / 分组（与骨架占位同一命名空间，重复注册可被功能区检出）。 */
export const CASE_COMMAND_ID = 'struct.result.case'
export const CASE_COMMAND_TAB = 'result'
export const CASE_COMMAND_GROUP = 'case'
/** 分组标题（函数）：切语言后由 `refresh()` 现算，不在注册时冻结。 */
export const CASE_COMMAND_GROUP_LABEL = () => t('workbench.group.case')
export const CASE_COMMAND_ORDER = 5

/** 结果层两条实体在标签里的后缀。 */
export const CASE_KIND_LABEL_KEYS = Object.freeze({
  loadCase: 'workbench.case.kind.load-case',
  combination: 'workbench.case.kind.combination',
  combinationEnvelope: 'workbench.case.kind.combination-envelope',
  combinationOnDemand: 'workbench.case.kind.combination-on-demand',
  responseSpectrum: 'workbench.case.kind.response-spectrum',
  stage: 'workbench.case.kind.stage',
})

/**
 * 取文档里某一类实体的名字集合。
 *
 * 对畸形文档（`loadCases` 不是数组、条目是 null、名字是数字）**不抛异常**：
 * 类型后缀只是显示修饰，读不到就退化为不带后缀的名字。
 *
 * @param {unknown} list
 * @returns {Set<string>}
 */
function caseNamesOf(list) {
  const names = new Set()
  if (!Array.isArray(list)) return names
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue
    if (typeof item.name === 'string' && item.name !== '') names.add(item.name)
  }
  return names
}

/**
 * 从结果对象里按顺序取工况/组合名。
 *
 * 顺序 = **文档里的工况顺序**（与视口默认回退同一口径），文档里没有的结果
 * 条目（组合 / 旧文档残留）排在其后。时程工况追加在这些静态结果之后
 * （见文件头的两处来源）。
 *
 * @param {unknown} run `AnalysisRun`
 * @returns {{ value: string, label: string }[]}
 */
export function caseEntries(run, document) {
  const review =
    run !== null && typeof run === 'object' && run.result !== null && typeof run.result === 'object'
      ? run.result
      : undefined
  const casesRecord = review?.cases
  if (casesRecord === null || casesRecord === undefined || typeof casesRecord !== 'object') {
    return []
  }
  // 状态表只在"是普通对象"时采信：数组 / null / 字符串都当"没有状态表"。
  const statuses =
    review.statuses !== null &&
    typeof review.statuses === 'object' &&
    !Array.isArray(review.statuses)
      ? review.statuses
      : undefined

  const documentCases = caseNamesOf(document?.loadCases)
  const documentCombinations = caseNamesOf(document?.loadCombinations)
  const deferred = run?.combinationsDeferred === true
  const documentCaseTypes = new Map()
  const combinationFactors = new Map()
  for (const loadCase of Array.isArray(document?.loadCases) ? document.loadCases : []) {
    if (isRecord(loadCase) && typeof loadCase.name === 'string' && loadCase.name !== '') {
      documentCaseTypes.set(loadCase.name, typeof loadCase.type === 'string' ? loadCase.type : undefined)
    }
  }
  for (const combination of Array.isArray(document?.loadCombinations)
    ? document.loadCombinations
    : []) {
    if (!isRecord(combination) || typeof combination.name !== 'string' || combination.name === '') {
      continue
    }
    const factors = combination.factors
    if (!isRecord(factors)) continue
    combinationFactors.set(combination.name, Object.keys(factors))
  }
  // 施工阶段投影的阶段名：它们不是文档荷载工况（不能给「工况」后缀），而是
  // 每个阶段末累计结果；结果选择器上必须可辨认。
  const stageNames = new Set(
    (Array.isArray(run?.stages) ? run.stages : [])
      .map((stage) => (typeof stage === 'string' ? stage : stage?.name))
      .filter((name) => typeof name === 'string' && name !== ''),
  )

  // 选项顺序 = **文档里的工况顺序**（恒载 / 活载 / 风…），不是求解器返回顺序。
  // 文档的 loadCases 先按顺序排，再排 loadCombinations；结果里、文档里没有的
  // 条目排在最后，仍按结果顺序。
  const combinations = review?.combinations
  const combinationRecord = isRecord(combinations) ? combinations : {}
  const problems = isRecord(review?.problems) ? review.problems : {}
  const caseHasResult = (name) => {
    if (statuses !== undefined) {
      return (
        Object.hasOwn(statuses, name) &&
        statuses[name] === 'finished' &&
        Object.hasOwn(casesRecord, name)
      )
    }
    return Object.hasOwn(casesRecord, name)
  }
  /**
   * 组合是否可用：引用的每条工况都必须已有运行结果。
   *
   * 文档定义缺失 / factors 不是对象时无法判定依赖，保持旧行为列出（兼容旧宿主
   * 与手工夹具）；定义存在但没有任何分项时不是可用组合，也不列。
   */
  const combinationAvailable = (name) => {
    const dependencies = combinationFactors.get(name)
    if (dependencies === undefined) return true
    return dependencies.length > 0 && dependencies.every(caseHasResult)
  }
  // 被拒绝 / 未生成的组合（如非 linear-add 引用 RSA）不在 combinations 结果
  // 里，但有 problems 说明；它们也必须在下拉里有可见入口，不能静默消失。
  const rejectedCombinationNames = []
  for (const name of documentCombinations) {
    if (Object.hasOwn(combinationRecord, name)) continue
    const problem = problems[name]
    if (isRecord(problem) && typeof problem.message === 'string' && problem.message.trim() !== '') {
      rejectedCombinationNames.push(name)
    }
  }
  const combinationNames = [
    // 用已校验为普通对象的 `combinationRecord`：旧结果把 combinations 误存成
    // 数组时，`Object.keys` 会把 "0"/"1" 数组下标当工况名混进选择器。
    ...Object.keys(combinationRecord).filter(combinationAvailable),
    // 被拒绝 / 未生成的组合保留在下拉中以便查看失败诊断，不因依赖未完成而静默擦除。
    ...rejectedCombinationNames,
    // 只解工况的按需模式：文档组合只有依赖工况全部完成时才给可见入口。
    ...(deferred ? [...documentCombinations].filter(combinationAvailable) : []),
  ]
  const resultNames = [
    ...Object.keys(casesRecord),
    ...combinationNames,
  ].filter((name) => typeof name === 'string' && name !== '')

  const orderedNames = []
  if (Array.isArray(document?.loadCases)) {
    for (const item of document.loadCases) {
      if (item === null || typeof item !== 'object' || typeof item.name !== 'string') continue
      if (resultNames.includes(item.name) && !orderedNames.includes(item.name)) {
        orderedNames.push(item.name)
      }
    }
  }
  if (Array.isArray(document?.loadCombinations)) {
    for (const item of document.loadCombinations) {
      if (item === null || typeof item !== 'object' || typeof item.name !== 'string') continue
      if (resultNames.includes(item.name) && !orderedNames.includes(item.name)) {
        orderedNames.push(item.name)
      }
    }
  }
  for (const name of resultNames) {
    if (!orderedNames.includes(name)) orderedNames.push(name)
  }

  const entries = []
  for (const name of orderedNames) {
    if (typeof name !== 'string' || name === '') continue
    let label = name
    if (stageNames.has(name)) {
      // 阶段结果按阶段名索引，状态表同样按阶段名记录（finished 才可选）。
      if (statuses !== undefined && statuses[name] !== 'finished') continue
      label = `${name} · ${t(CASE_KIND_LABEL_KEYS.stage)}`
    } else if (Object.hasOwn(combinationRecord, name)) {
      // 组合结果：含 RSA 的 linear-add 是「组合包络」（ADR-0075），其余标「组合」。
      if (isEnvelopeEntry(combinationRecord[name])) {
        label = `${name} · ${t(CASE_KIND_LABEL_KEYS.combinationEnvelope)}`
      } else if (documentCombinations.has(name)) {
        label = `${name} · ${t(CASE_KIND_LABEL_KEYS.combination)}`
      }
    } else if (rejectedCombinationNames.includes(name)) {
      // 被拒绝的组合：可见入口 + 服务端原因，不假装它有结果。
      const problem = problems[name]
      label = `${name} · ${t('workbench.case.kind.combination-rejected', {
        reason: problem.message,
      })}`
    } else if (deferred && documentCombinations.has(name)) {
      label = `${name} · ${t(CASE_KIND_LABEL_KEYS.combinationOnDemand)}`
    } else {
      // 有状态表就只列 finished；没有状态表（旧宿主）就不过滤，见文件头。
      if (statuses !== undefined && statuses[name] !== 'finished') continue
      if (isResponseSpectrumEntry(casesRecord[name])) {
        label = `${name} · ${t(CASE_KIND_LABEL_KEYS.responseSpectrum)}`
      } else if (documentCaseTypes.get(name) === 'response-spectrum') {
        label = `${name} · ${t(CASE_KIND_LABEL_KEYS.responseSpectrum)}`
      } else if (documentCases.has(name)) {
        label = `${name} · ${t(CASE_KIND_LABEL_KEYS.loadCase)}`
      }
    }
    entries.push({ value: name, label })
  }

  return entries
}

/**
 * 下拉的 tooltip：说明"为什么列表里没有某条工况"。
 *
 * 不把原因做进每个选项里：选项只回答"现在能看哪一条"；"未完成 / 未运行的
 * 工况去哪了"是列表级的信息，放在按钮 tooltip + 工况树里更合适。
 */
export const CASE_SELECTOR_TITLE = () => t('workbench.case.selector-title')


/**
 * 为什么现在没有选项（`null` = 有可用结果）。
 *
 * `stale` 优先于"没有 run"：store 的契约里过期时 `result()` 可能直接返回
 * undefined，此时用户最需要看到的是「结果已过期」而不是「尚未求解」。
 * 只要结果表里还有工况/组合就返回 `null`；`cases` 为空时按钮由选项数禁用。
 *
 * @param {object|undefined|null} state 工作台 store 快照
 * @returns {string|null}
 */
export function caseAvailability(state) {
  if (state === null || state === undefined || typeof state !== 'object') return t('workbench.auto.cacfcc3f7f')
  if (state.stale === true) return t('workbench.auto.8140b7eeac')
  if (state.run === null || state.run === undefined) return t('workbench.auto.cacfcc3f7f')
  return null
}

/** 派发一个窗口事件；没有 window（Node 测试 / 服务端渲染）时静默跳过。 */
function dispatchWindowEvent(targetWindow, name, detail) {
  if (
    targetWindow === null ||
    targetWindow === undefined ||
    typeof targetWindow.dispatchEvent !== 'function'
  ) {
    return false
  }
  try {
    const event =
      typeof CustomEvent === 'function'
        ? new CustomEvent(name, { detail })
        : new Event(name)
    if (typeof CustomEvent !== 'function') event.detail = detail
    targetWindow.dispatchEvent(event)
    return true
  } catch (error) {
    console.warn(`[bio-workbench-client] 广播 ${name} 失败`, error)
    return false
  }
}

/**
 * 造工况/组合下拉命令。
 *
 * 返回 `{ commands, dispose, options, selected, select }`：命令数组直接交给
 * `registerRibbonCommands`；`dispose` 摘掉 `bio:struct-case-changed` 监听。
 * 纯读函数（`caseEntries` / `caseAvailability`）单独导出，便于不建 store 就测。
 *
 * @param {{
 *   api?: object,
 *   store: object,
 *   targetWindow?: object,
 * }} options
 */
export function createCaseCommands({ api, store, targetWindow } = {}) {
  if (store === null || typeof store !== 'object' || store.state === undefined) {
    throw new Error('createCaseCommands 需要结构工作台 store（读 run/result 与文档）')
  }

  /**
   * 当前选中的工况/组合名。
   *
   * 初始从 `cases[0]` 取（与视口求解后的默认值一致）；选项换代后如果旧名字
   * 不在了，下一次 `options()` 会自动回落到第一条——不把用户留在"选中的工况
   * 已经不存在"的空态里。
   */
  let selectedCase = null
  /** 组合按需取结果时用来丢弃过期的异步选择（用户又点了别的条目）。 */
  let selectGeneration = 0

  const stateOf = () => store.state
  const currentEntries = () => {
    const state = stateOf()
    return caseAvailability(state) === null ? caseEntries(state.run, state.document) : []
  }

  /** 选项换代时校正选中值：旧名字仍在就保留，否则回落到第一条并通知视口切换。 */
  function reconcile(entries, notifyViewport = false) {
    if (selectedCase !== null && entries.some((entry) => entry.value === selectedCase)) {
      // 选项没换代也要把当前值补进 store：首屏时 store 里还没有这个字段，
      // 不补的话结果面板会一直按"没有选中值"处理（与按钮显示的值不一致）。
      syncSelectedToStore(selectedCase)
      return
    }
    const previous = selectedCase
    selectedCase = entries[0] === undefined ? null : entries[0].value
    syncSelectedToStore(selectedCase)
    if (notifyViewport && previous !== null && previous !== selectedCase && selectedCase !== null) {
      dispatchWindowEvent(
        targetWindow === undefined ? globalThis.window : targetWindow,
        CASE_SET_EVENT,
        { caseName: selectedCase },
      )
    }
  }

  const options = () => {
    const entries = currentEntries()
    reconcile(entries)
    return entries
  }

  const selected = () => (selectedCase === null ? undefined : selectedCase)

  /**
   * 把当前选中值同步进工作台 store（结果面板按它决定显示哪条时程结果）。
   *
   * 旧宿主 / 单测里的替身 store 可能没有这个 setter：它是可选能力，
   * 缺失时下拉照常工作，只是结果面板按"没有选中值"的回退规则处理。
   */
  function syncSelectedToStore(value) {
    if (store === null || typeof store !== 'object') return
    if (typeof store.setResultCase !== 'function') return
    try {
      store.setResultCase(value)
    } catch (error) {
      console.warn('[bio-workbench-client] 同步结果工况选择失败', error)
    }
  }

  /** 功能区命令文字/可用性依赖外部状态：派发/确认后主动重算一次。 */
  function refreshRibbon() {
    try {
      api?.shell?.ribbon?.refresh?.()
    } catch (error) {
      // 功能区是可选平台能力：没有它只是按钮文字不更新，不影响事件派发。
      console.warn('[bio-workbench-client] 刷新功能区失败', error)
    }
  }

  /**
   * 选中一条工况：先写本地值（按钮立刻有反馈），再请视口切换。
   *
   * 不在 `value` 不在当前选项里时静默忽略：菜单只可能点到存在的选项；
   * 脚本调用一个过期名字时，把它写进 `selectedCase` 会让按钮显示一个
   * 视口根本没有的工况。
   */
  function applySelection(value) {
    selectedCase = value
    syncSelectedToStore(value)
    dispatchWindowEvent(
      targetWindow === undefined ? globalThis.window : targetWindow,
      CASE_SET_EVENT,
      { caseName: value },
    )
    refreshRibbon()
  }

  /** 该名字是否是"已声明、但结果尚未按需合成的组合"。 */
  function needsCombinationFetch(value) {
    const state = stateOf()
    const run = state.run
    if (run === null || run === undefined || run.combinationsDeferred !== true) return false
    const documentCombinations = caseNamesOf(state.document?.loadCombinations)
    if (!documentCombinations.has(value)) return false
    const combinations = run.result?.combinations
    if (
      combinations !== null &&
      combinations !== undefined &&
      typeof combinations === 'object' &&
      !Array.isArray(combinations) &&
      Object.hasOwn(combinations, value)
    ) {
      return false
    }
    return true
  }

  function select(value) {
    if (typeof value !== 'string' || value === '') return
    const entries = currentEntries()
    if (!entries.some((entry) => entry.value === value)) return
    const generation = ++selectGeneration
    if (!needsCombinationFetch(value)) {
      applySelection(value)
      return
    }
    if (typeof store.loadCombinationResult !== 'function') {
      // 旧宿主没有按需接口：保持旧行为（切换后由结果面板给出缺失原因）。
      applySelection(value)
      return
    }
    Promise.resolve(store.loadCombinationResult(value)).then(
      () => {
        if (generation !== selectGeneration) return
        if (!currentEntries().some((entry) => entry.value === value)) return
        applySelection(value)
      },
      (error) => {
        if (generation !== selectGeneration) return
        const message = error instanceof Error ? error.message : String(error)
        if (typeof api?.notify === 'function') api.notify(message, 'error')
        else console.warn('[bio-workbench-client] 计算组合失败', error)
      },
    )
  }

  /** 视口确认后同步按钮文字（`bio:struct-case-changed`）。 */
  function onCaseChanged(event) {
    const caseName = event?.detail?.caseName
    if (typeof caseName !== 'string' || caseName === '') return
    if (caseName === selectedCase) return
    selectedCase = caseName
    syncSelectedToStore(caseName)
    refreshRibbon()
  }

  const listenerTarget =
    targetWindow === undefined ? globalThis.window : targetWindow
  let disposeWindow = () => {}
  if (
    listenerTarget !== null &&
    listenerTarget !== undefined &&
    typeof listenerTarget.addEventListener === 'function'
  ) {
    listenerTarget.addEventListener(CASE_CHANGED_EVENT, onCaseChanged)
    disposeWindow = () => {
      if (typeof listenerTarget.removeEventListener === 'function') {
        listenerTarget.removeEventListener(CASE_CHANGED_EVENT, onCaseChanged)
      }
    }
  }

  /**
   * 快照里的 `run` / `stale` 一变就重算按钮。
   *
   * 不能只依赖宿主在 `struct/result-changed` 时调 `ribbon.refresh()`：事件
   * 监听器的执行顺序不保证"先刷新 store 再刷新功能区"，否则下拉可能短暂
   * 显示旧工况列表。这里在 store 自己通知后补一次（同值不重刷，避免每帧刷新）。
   */
  let disposeStore = () => {}
  if (typeof store.subscribe === 'function') {
    let lastRun = stateOf().run
    let lastStale = stateOf().stale
    const off = store.subscribe((state) => {
      if (state.run === lastRun && state.stale === lastStale) return
      lastRun = state.run
      lastStale = state.stale
      reconcile(currentEntries(), true)
      refreshRibbon()
    })
    if (typeof off === 'function') disposeStore = off
  }

  const dispose = () => {
    disposeWindow()
    disposeStore()
  }

  const command = {
    id: CASE_COMMAND_ID,
    // 下拉是功能区平台能力（bio-ui）。宿主若还是旧版功能区，注册时会因为
    // 不认识 kind 告警并按普通按钮处理——按钮仍可见，不会静默消失。
    kind: 'dropdown',
    title: CASE_SELECTOR_TITLE,
    tab: CASE_COMMAND_TAB,
    group: CASE_COMMAND_GROUP,
    groupLabel: CASE_COMMAND_GROUP_LABEL,
    order: CASE_COMMAND_ORDER,
    // 与结果视图命令同尺寸：结果页的按钮都是小按钮（大按钮 56px 会截断文字）
    size: 'small',
    options,
    selected,
    select,
    enabled: () => caseAvailability(stateOf()) === null && currentEntries().length > 0,
    disabledReason: () =>
      caseAvailability(stateOf()) ??
      t('workbench.auto.3e33bd5e93'),
  }

  return {
    commands: [command],
    dispose,
    options,
    selected,
    select,
    /** 当前值（测试与宿主诊断用；不要据此绕过 `selected()`）。 */
    get selectedCase() {
      return selectedCase
    },
  }
}
