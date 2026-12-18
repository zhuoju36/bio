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
 * ## 选项从哪来（P3：按状态过滤；P47：补上时程工况）
 *
 * 两处来源，按"先静力/组合、再时程"的稳定顺序拼接：
 *
 *  1. 工作台快照 `state.run.result.cases` 的键：工况与组合在**结果层**是同一类
 *     实体（每个键对应一份位移/反力），所以一个下拉就够了；
 *  2. 文档 `loadCases` 里 `type === 'time-history'` 且 `statuses[name] ===
 *     'finished'` 的工况。时程结果**不在 `result.cases` 里**（cases 只放静力/
 *     组合；时程结果在 `result.timeHistories[工况名]`），旧实现只读 cases，
 *     于是两条时程工况的结果都进不了这个下拉。
 *
 * 文档里的 `loadCases` / `loadCombinations` 同时用来给标签加类型后缀：
 * `恒载 · 工况`、`基本组合 · 组合`、`TH-1 · 工况`；文档缺失或名字对不上时
 * **只显示名字**，不猜类型。
 *
 * **只有 `statuses[name] === 'finished'` 的工况才进列表**（ADR-0024 §2）：
 * 未运行 / 无法启动 / 未完成的工况没有可看的位移场，把它们列出来会让人以为
 * "选一条就能看"。组合没有状态表条目——只有分项全部完成时才会产生结果，
 * 所以按"结果里有没有它"判断即可。**时程工况没有"结果里有没有它"这个信号**，
 * 只能靠状态表，所以状态表缺失时**不列时程工况**（不猜"可能完成了"）；
 * 未完成的原因仍在工况树 / 按钮 tooltip 里可见。
 *
 * 没有 `statuses`（旧宿主 / 手工夹具）时**静力/组合退回不过滤**：状态表是新增
 * 的桥接字段，缺失时"不知道状态"不等于"全都没完成"，空掉整个下拉比保留列表更糟。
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
export const CASE_COMMAND_ORDER = 90

/** 结果层两条实体在标签里的后缀。 */
export const CASE_KIND_LABEL_KEYS = Object.freeze({
  loadCase: 'workbench.case.kind.load-case',
  combination: 'workbench.case.kind.combination',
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
 * 文档里声明为时程的工况名（按文档顺序；畸形条目跳过）。
 *
 * 顺序固定为**文档声明顺序**：状态表的键序由编排层按处理顺序生成，两次求解
 * 之间可能因并发/续算链变化，而文档顺序是用户能看到的稳定依据。
 *
 * @param {unknown} document
 * @returns {string[]}
 */
function timeHistoryCaseNamesOf(document) {
  const cases = document !== null && typeof document === 'object' ? document.loadCases : undefined
  if (!Array.isArray(cases)) return []
  const names = []
  for (const loadCase of cases) {
    if (loadCase === null || typeof loadCase !== 'object') continue
    if (loadCase.type !== 'time-history') continue
    if (typeof loadCase.name === 'string' && loadCase.name !== '') names.push(loadCase.name)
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
  // 施工阶段投影的阶段名：它们不是文档荷载工况（不能给「工况」后缀），而是
  // 每个阶段末累计结果；结果选择器上必须可辨认。
  const stageNames = new Set(
    (Array.isArray(run?.stages) ? run.stages : [])
      .map((stage) => (typeof stage === 'string' ? stage : stage?.name))
      .filter((name) => typeof name === 'string' && name !== ''),
  )

  // 选项顺序 = **文档里的工况顺序**（恒载 / 活载 / 风…），不是求解器返回顺序。
  //
  // 为什么：一次"全部求解"会先算屈曲参考（它是屈曲分析的依赖工况），
  // `result.cases` 的第一条往往是它；按结果顺序排会让下拉默认停在"屈曲参考"，
  // 而视口的默认回退已经按文档顺序选恒载——两边不一致，而且用户认得的顺序
  // 本来就是文档里的工况表。结果里有、文档里没有的（组合 / 旧文档残留）排在
  // 文档工况之后，仍按结果顺序。
  const resultNames = Object.keys(casesRecord).filter(
    (name) => typeof name === 'string' && name !== '',
  )
  const documentCaseOrder = Array.isArray(document?.loadCases)
    ? document.loadCases
        .map((item) => (item !== null && typeof item === 'object' && typeof item.name === 'string' ? item.name : undefined))
        .filter((name) => name !== undefined)
    : []
  const orderedNames = []
  for (const name of documentCaseOrder) {
    if (resultNames.includes(name) && !orderedNames.includes(name)) orderedNames.push(name)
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
    } else if (documentCombinations.has(name)) {
      label = `${name} · ${t(CASE_KIND_LABEL_KEYS.combination)}`
    } else {
      // 有状态表就只列 finished；没有状态表（旧宿主）就不过滤，见文件头。
      if (statuses !== undefined && statuses[name] !== 'finished') continue
      if (documentCases.has(name)) label = `${name} · ${t(CASE_KIND_LABEL_KEYS.loadCase)}`
    }
    entries.push({ value: name, label })
  }

  // 时程工况：结果不在 cases 里，靠"文档声明 + 状态 finished"补进来。
  // 与静态工况同一口径——只有 finished 才可选；未完成的原因在工况树 / tooltip。
  if (statuses !== undefined) {
    const listed = new Set(entries.map((entry) => entry.value))
    for (const name of timeHistoryCaseNamesOf(document)) {
      if (statuses[name] !== 'finished') continue
      // 防御：时程结果不该同时进 cases，但真出现时只保留一条选项。
      if (listed.has(name)) continue
      entries.push({ value: name, label: `${name} · ${t(CASE_KIND_LABEL_KEYS.loadCase)}` })
    }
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
 *
 * 模态 / 屈曲是**整体特征值分析**，结果里没有工况（`cases` 为空是正常状态）：
 * 这里给出具体原因，而不是笼统的"结果里没有工况或组合"——后者会让用户以为
 * 求解出了问题，实际是这类分析本来就不按工况给出结果。
 *
 * @param {object|undefined|null} state 工作台 store 快照
 * @returns {string|null}
 */
export function caseAvailability(state) {
  if (state === null || state === undefined || typeof state !== 'object') return '尚未求解'
  if (state.stale === true) return '结果已过期，请重新求解'
  if (state.run === null || state.run === undefined) return '尚未求解'
  const result = state.run.result
  if (result !== null && typeof result === 'object') {
    // **只有"结果里确实没有工况/组合"时**才说"本次是模态/屈曲分析"。
    // 一次"全部求解"通常同时产出静力工况 + 模态 + 屈曲（屈曲参考本身就是
    // 一条静力工况），此时 cases 非空、下拉必须可用；旧实现见到 modal /
    // buckling 就禁用下拉，用户看着屈曲参考的变形却切不到恒载/风载。
    const caseCount =
      (result.cases !== null && typeof result.cases === 'object'
        ? Object.keys(result.cases).length
        : 0) +
      (result.combinations !== null && typeof result.combinations === 'object'
        ? Object.keys(result.combinations).length
        : 0)
    if (caseCount === 0 && result.modal !== undefined && result.modal !== null) {
      return '本次为模态分析：结果不按工况 / 组合给出'
    }
    if (caseCount === 0 && result.buckling !== undefined && result.buckling !== null) {
      return '本次为屈曲分析：结果不按工况 / 组合给出'
    }
  }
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

  const stateOf = () => store.state
  const currentEntries = () => {
    const state = stateOf()
    return caseAvailability(state) === null ? caseEntries(state.run, state.document) : []
  }

  /** 选项换代时校正选中值：旧名字仍在就保留，否则回落到第一条。 */
  function reconcile(entries) {
    if (selectedCase !== null && entries.some((entry) => entry.value === selectedCase)) {
      // 选项没换代也要把当前值补进 store：首屏时 store 里还没有这个字段，
      // 不补的话结果面板会一直按"没有选中值"处理（与按钮显示的值不一致）。
      syncSelectedToStore(selectedCase)
      return
    }
    selectedCase = entries[0] === undefined ? null : entries[0].value
    syncSelectedToStore(selectedCase)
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
  function select(value) {
    if (typeof value !== 'string' || value === '') return
    const entries = currentEntries()
    if (!entries.some((entry) => entry.value === value)) return
    selectedCase = value
    syncSelectedToStore(value)
    dispatchWindowEvent(
      targetWindow === undefined ? globalThis.window : targetWindow,
      CASE_SET_EVENT,
      { caseName: value },
    )
    refreshRibbon()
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
      '结果里没有已完成的工况或组合（未完成 / 未运行的工况请到右栏「工况树」查看）',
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
