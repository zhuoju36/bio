/**
 * 「分析」选项卡的 **6 条真命令 + 1 个明确占位**（`struct.analysis.*`）。
 *
 * | id | 行为 |
 * |---|---|
 * | `struct.analysis.solve` | 调数据源的 `run()`（缺则 `solve()`），状态栏报耗时与提示数 |
 * | `struct.analysis.solve-case` | 只跑**选中的工况** + 它的前置（`run({caseName})`，ADR-0024 §2） |
 * | `struct.analysis.solve-cases` | 打开工况表勾选多条，批量 `run({caseNames})`（参考 SAP2000 的 Set Analysis Cases to Run） |
 * | `struct.analysis.solve-staged` | 调 `runStaged()`；文档没有施工阶段时**不发请求** |
 * | `struct.analysis.model-check` | 调数据源的 `check()`（缺则 `documentIssues()`），报 error/warning/info |
 * | `struct.analysis.balance-check` | 有结果时把结果区滚到「整体平衡校核」并 flash |
 * | `struct.analysis.settings` | **本轮不实现**：注册成显式占位（`planned`），tooltip 说明去向 |
 *
 * 求解状态**不是功能区命令**（P7.14）：`statusItem` 由宿主注册进状态栏
 * （`api.registerStatusItem`），文案/颜色/点击落点与旧胶囊完全一致。
 *
 * ## 为什么不在这里做计算
 *
 * 求解、建模检查、验算都归服务端编排层（ADR-0017 §十：编排服务不含 UI）。
 * 本文件只做三件事：调方法、把**服务端原文**交给用户、把界面状态（busy）管好。
 * 失败消息**不改写**：服务端说"构件 #7 的截面不存在"，界面就显示这一句，
 * 否则用户拿到的错误无法去文档里定位。
 *
 * ## busy 与重入
 *
 * `enabled: () => !running` 让功能区把按钮灰掉，但灰按钮挡不住 F5 / 脚本点击，
 * 所以 `runSolve` 自己再判一次 `running`：并发点击只会有一次请求。
 * 求解期间 `running` 变 true 后要 `ribbon.refresh()`，否则按钮还是亮的
 * （`enabled()` 只在 refresh 时求值）。
 *
 * ## 数据源方法缺失是**装配状态**，不是崩溃
 *
 * 客户端只认一组方法（见 `store.js` 文件头），宿主桥接版本可能落后：
 *  - 求解：`run` → `solve`；
 *  - 逐阶段：`runStaged` → `solveStaged`；
 *  - 模型检查：`check` → `documentIssues`（快照里已有的展示口径）；
 * 找不到就**明说缺哪个接口**，不假装已执行。
 */

import {
  analysisStatusItemText,
  countIssueSeverities,
  describeAnalysisStatus,
} from './analysis-status.js'
import { readStages } from './stages.js'
import { CASE_SET_EVENT } from './case-commands.js'
import { openCaseRunDialog } from './case-run-dialog.js'
import { formatDisplayNumber } from './display-number.js'
import { autoIgnoredLoadIssues } from './ignored-load-warnings.js'
import { t } from './i18n.js'
import {
  createSolveSession,
  hasSolveDialogCache,
  reopenSolveDialog,
} from './solve-dialog.js'
import { showTablesTab } from './tables.js'

/** 结果面板 id 与平衡校核分区选择器（`bio-plugin-struct` 的区域贡献）。 */
export const RESULTS_PANEL_ID = 'struct-workbench.results'
/** 结果面板里"上一次求解失败"的落点（结果面板已经用这个 class 显示原文）。 */
export const SOLVE_ERROR_SELECTOR = '.bio-result-solve-error'
export const BALANCE_SECTION_CLASS = 'bio-balance-section'
export const BALANCE_SECTION_SELECTOR = `.${BALANCE_SECTION_CLASS}`

/** flash 高亮的停留时长（ms）：足够看见，又不长期改变配色。 */
export const BALANCE_FLASH_MS = 1200

/** 24×24 Inline SVG（与骨架占位同一套画法，`currentColor` 跟随按钮态）。 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round" aria-hidden="true">${body}</svg>`

const ICONS = {
  solve: svg('<path d="M8 5l11 7-11 7z"/>'),
  cases: svg(
    '<path d="M8 6h12M8 12h12M8 18h12"/>' +
      '<path d="M3 6h1M3 12h1M3 18h1"/>',
  ),
  staged: svg('<path d="M5 5l8 7-8 7z"/><path d="M14 5l8 7-8 7z"/>'),
  settings: svg(
    '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3' +
      'M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  ),
  check: svg('<path d="M4 12l5 6L20 5"/>'),
  balance: svg('<path d="M12 3v18M4 7h16M7 7l-3 7h6zM17 7l-3 7h6z"/>'),
}

const ANALYSIS_TAB = 'analysis'

/** 把任意异常折成可显示的一行文本（不在这里改写措辞）。 */
export function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 有限数字（`NaN` / `Infinity` / 字符串都不算）。 */
export function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 从数据源上按优先顺序找一个方法。
 *
 * 返回 `call` 而不是裸函数：调用时必须绑定接收者（数据源是对象字面量时，
 * 方法内部会用 `this`，解构出来调用会丢 `this`）。
 *
 * @param {object|undefined|null} source
 * @param {readonly string[]} names
 * @returns {{ name: string, call: (arg?: unknown) => unknown } | undefined}
 */
export function resolveSourceMethod(source, names) {
  // 数据源允许是对象或函数对象（`resolveSource` 两形态都收），不能用 `typeof === 'object'`
  // 把函数形态挡掉——那会让"桥接源是函数对象"的宿主永远报"缺求解入口"。
  if (source === null || (typeof source !== 'object' && typeof source !== 'function')) {
    return undefined
  }
  for (const name of names) {
    const value = source[name]
    if (typeof value === 'function') {
      return { name, call: (arg) => value.call(source, arg) }
    }
  }
  return undefined
}

/**
 * 统计问题清单的严重度。
 *
 * 只有 `error` / `warning` / `info` 三个已知级别；未知级别计入 `other`
 * **不并入任何一档**——把未知显示成 info 会让"新增了一个更严重的级别"
 * 看起来像零问题。畸形条目（`null` / 字符串 / 缺 severity）同样只计入 other。
 *
 * @param {unknown} issues
 * @returns {{ error: number, warning: number, info: number, other: number }}
 */
export { countIssueSeverities }

/** `error N · warning M · info K`（未知级别只在非零时追加，避免噪音）。 */
export function formatIssueCounts(counts) {
  const parts = [
    `error ${counts.error}`,
    `warning ${counts.warning}`,
    `info ${counts.info}`,
  ]
  if (counts.other > 0) parts.push(t('workbench.analysis.other-count', { count: counts.other }))
  return parts.join(' · ')
}

/** 模型检查的整句：**0 问题也说"0 个问题"**，不说"检查完成"。 */
export function formatModelCheckMessage(issues) {
  const counts = countIssueSeverities(issues)
  const total = counts.error + counts.warning + counts.info + counts.other
  const head =
    total === 0
      ? t('workbench.analysis.model-check-none')
      : t('workbench.analysis.model-check', { total })
  return `${head}（${formatIssueCounts(counts)}）`
}

/**
 * 状态栏求解结果：`求解 123 ms · ⚠ 5 个提示`。
 *
 * 状态栏只放"会立刻变的两个数"：耗时与提示数。求解器名/版本、输入哈希是
 * **排障信息**，由右栏结果面板承担——同一份哈希在状态栏和右栏各出现一次，
 * 会让用户以为它们是两件不同的事（本任务审计条目 ①）。
 *
 * `issueCount` 未知（数据源没给问题清单）时**不编造 0**：只报耗时。
 *
 * @param {number} elapsedMs
 * @param {number} [issueCount] 文档校验问题数；`undefined` = 不知道
 */
export function formatSolveStatus(elapsedMs, issueCount) {
  const ms =
    finiteNumber(elapsedMs) === undefined ? '—' : formatDisplayNumber(Math.round(elapsedMs))
  const parts = [t('workbench.analysis.solve-ms', { ms })]
  if (Number.isInteger(issueCount) && issueCount >= 0) {
    parts.push(t('status.issueCount', { count: issueCount }))
  }
  return parts.join(' · ')
}

/** 文档里的施工阶段（只读；畸形输入返回空数组，不抛）。 */
export function stageCountOf(document) {
  return readStages(document).length
}

/**
 * 在结果区里定位「整体平衡校核」并滚过去 + flash。
 *
 * 返回是否找到了分区：**找不到就说找不到**（结构插件没装 / 面板还没挂载），
 * 不能只 `openPanel` 就当"已经滚到了"。
 *
 * @param {object|undefined} api 客户端插件 facade（`shell.openPanel` 可选）
 * @param {Document|undefined} ownerDocument
 * @param {{ schedule?: (fn: () => void, ms: number) => unknown, duration?: number }} [options]
 * @returns {boolean}
 */
export function revealBalanceSection(api, ownerDocument, options = {}) {
  try {
    api?.shell?.openPanel?.(RESULTS_PANEL_ID)
  } catch (error) {
    // 面板不存在（profile 没装工作台结果面板）不该让命令崩掉；下面还会再查 DOM。
    console.warn('[bio-workbench-client] 打开结果面板失败', error)
  }
  const element = ownerDocument?.querySelector?.(BALANCE_SECTION_SELECTOR)
  if (element === null || element === undefined) return false
  try {
    element.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  } catch {
    // 老浏览器/测试替身没有 options：退回无参调用；再失败也不影响 flash。
    try {
      element.scrollIntoView?.()
    } catch {
      // 滚动失败只是没滚到，flash 仍然告诉用户分区在哪。
    }
  }
  flashElement(element, options)
  return true
}

/**
 * 给元素加一圈高亮，`duration` 后恢复原值。
 *
 * 用内联 style 而不是新增 CSS 类：`bio-plugin-struct` 的区域贡献没有自己的
 * 样式表，往全局 DOM 注入 `<style>` 会与外壳的样式生命周期打架。
 *
 * @param {HTMLElement|undefined} element
 * @param {{ schedule?: (fn: () => void, ms: number) => unknown, duration?: number }} [options]
 * @returns {boolean}
 */
export function flashElement(element, options = {}) {
  if (element === null || element === undefined || typeof element !== 'object') return false
  const style = element.style
  if (style === null || style === undefined || typeof style !== 'object') return false
  const duration = finiteNumber(options.duration) ?? BALANCE_FLASH_MS
  const schedule =
    typeof options.schedule === 'function' ? options.schedule : (fn, ms) => setTimeout(fn, ms)
  const previousOutline = style.outline
  const previousOffset = style.outlineOffset
  style.outline = '2px solid #4cc2ff'
  style.outlineOffset = '2px'
  try {
    schedule(() => {
      style.outline = previousOutline ?? ''
      style.outlineOffset = previousOffset ?? ''
    }, duration)
  } catch (error) {
    // 定时器不可用（测试替身）：高亮就留着，不抛给命令调用方。
    console.warn('[bio-workbench-client] 平衡校核高亮复位失败', error)
  }
  return true
}

/**
 * 打开结果面板并定位"上一次求解失败"的原文。
 *
 * 失败原文在结果面板里由 `bio-result-solve-error` 呈现（数据来自
 * `store.solveError`）；这个点击动作只负责**带用户到那里**，不改写消息、不弹
 * 第二条重复的错误提示。找不到落点就返回 false——面板没挂载时不能假装已定位。
 *
 * @param {object|undefined} api 客户端插件 facade（`shell.openPanel` 可选）
 * @param {Document|undefined} ownerDocument
 * @param {{ schedule?: (fn: () => void, ms: number) => unknown, duration?: number }} [options]
 * @returns {boolean}
 */
export function revealSolveError(api, ownerDocument, options = {}) {
  try {
    api?.shell?.openPanel?.(RESULTS_PANEL_ID)
  } catch (error) {
    // 面板不存在（profile 没装结果面板）不该让命令崩掉；下面再查 DOM。
    console.warn('[bio-workbench-client] 打开结果面板失败', error)
  }
  const element = ownerDocument?.querySelector?.(SOLVE_ERROR_SELECTOR)
  if (element === null || element === undefined) return false
  try {
    element.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  } catch {
    try {
      element.scrollIntoView?.()
    } catch {
      // 滚动失败只是没滚到，flash 仍告诉用户错误在哪。
    }
  }
  flashElement(element, options)
  return true
}

/**
 * 结果视图事件名（P7.15）。
 *
 * 与 `bio-plugin-struct/client/view-commands.js` 的 `RESULT_VIEW_EVENT` 逐字
 * 一致：结构插件派发 `{ component }` 让底栏表格跟随；本插件反过来派发
 * `{ view }` 让视口切结果视图。两边各听自己认识的字段，互不 import。
 */
export const RESULT_VIEW_EVENT = 'bio:struct-result-view'

/**
 * 这次常规求解是否"干净"到可以自动收尾（P7.15）。
 *
 * 四个条件必须**全部**满足：
 *  - `phase === 'done'`：真的成功（失败/取消/过期都不算）；
 *  - `issuesKnown === true`：数据源确实给了问题清单——不知道就不自动关，
 *    宁可多留一个对话框，也不能把"可能有问题"当成"没问题"；
 *  - `warnings === 0` 且 `errors === 0`。
 *
 * 逐阶段求解（`solveStaged`）不走这条路径：阶段结果的呈现与一次性求解不同，
 * 自动切到变形图会误导。
 *
 * @param {object|undefined|null} status `store.state.analysisStatus`
 * @returns {boolean}
 */
export function isCleanSolve(status) {
  if (status === null || typeof status !== 'object') return false
  return (
    status.phase === 'done' &&
    status.issuesKnown === true &&
    status.warnings === 0 &&
    status.errors === 0
  )
}

/**
 * 派发「请切换到某结果视图」事件。
 *
 * 没有窗口 / 没有 CustomEvent / 派发抛错一律返回 false，**不抛**：切结果视图
 * 是收尾增强，失败了结果数据本身仍然在，不能让一次求解因为通知失败变成失败。
 *
 * @param {string} view 结果视图名
 * @param {EventTarget|undefined|null} targetWindow
 * @returns {boolean} 是否真的派发
 */
export function dispatchResultView(view, targetWindow) {
  if (
    targetWindow === null ||
    targetWindow === undefined ||
    typeof targetWindow.dispatchEvent !== 'function'
  ) {
    return false
  }
  if (typeof CustomEvent !== 'function') return false
  try {
    targetWindow.dispatchEvent(new CustomEvent(RESULT_VIEW_EVENT, { detail: { view } }))
    return true
  } catch (error) {
    console.warn('[bio-workbench-client] 广播结果视图事件失败', error)
    return false
  }
}

/**
 * 把刚求解的工况广播给视口（`bio:struct-set-case`）。
 *
 * 为什么需要在求解成功后做：工况树选中只写工作台的 `caseSelection`（"要编辑 /
 * 要运行哪条"），视口的 `caseName` 由「结果」页工况下拉显式切换才更新。时程
 * 工况尤其明显——只解选中工况后，结果已经在 `cases[工况]` 里，但视口
 * 不知道当前是哪条，变形视图只能按"没有工况"处理（步下拉退化成 1 步）。
 * 求解成功说明这条工况**就是**用户现在要看的结果，替用户点一次下拉。
 *
 * 只对 `solveCase`（带 caseName）派发；"全部求解"保持不变（结果里有多条时
 * 由视口按第一条静力结果落，用户再用下拉挑）。
 *
 * @param {string} caseName
 * @param {EventTarget|undefined|null} targetWindow
 * @returns {boolean} 是否真的派发
 */
export function dispatchCaseSet(caseName, targetWindow) {
  if (
    typeof caseName !== 'string' ||
    caseName === '' ||
    targetWindow === null ||
    targetWindow === undefined ||
    typeof targetWindow.dispatchEvent !== 'function'
  ) {
    return false
  }
  try {
    if (typeof CustomEvent !== 'function') return false
    targetWindow.dispatchEvent(new CustomEvent(CASE_SET_EVENT, { detail: { caseName } }))
    return true
  } catch (error) {
    console.warn('[bio-workbench-client] 广播工况切换事件失败', error)
    return false
  }
}

/**
 * 干净求解后的收尾（P7.15）：关模态 → 切「结果」页 → 请视口显示变形。
 *
 * 顺序是定的：先 `finish()`（调用方已做）再 `close()`，让日志缓存留在
 * `lastRecord` 里——状态栏项/胶囊点开时仍能看到本次求解日志。
 *
 * 每一步都是可选能力：宿主没有 `setActiveTab`、视口没挂载、事件没人听，
 * 都不影响"求解已经成功"这个事实，也**不弹额外提示**（避免"求解完成"出现
 * 两次：状态栏已经显示了结果）。
 *
 * @param {{
 *   api?: object,
 *   session?: { close?: () => void },
 *   targetWindow?: EventTarget|null,
 *   view?: string,
 * }} options
 * @returns {boolean} 结果视图事件是否真的派发
 */
export function revealCleanSolve({ api, session, targetWindow, view = 'deformation' } = {}) {
  try {
    session?.close?.()
  } catch (error) {
    // 对话框关不掉不该影响结果：数据已经入库，用户可以手动关。
    console.warn('[bio-workbench-client] 求解完成后关闭模态失败', error)
  }
  try {
    api?.shell?.ribbon?.setActiveTab?.('result')
  } catch (error) {
    console.warn('[bio-workbench-client] 切换「结果」页失败', error)
  }
  return dispatchResultView(view, targetWindow)
}

/**
 * 造「分析」页命令。
 *
 * @param {{
 *   api: object,
 *   source: object,
 *   store: object,
 *   schedule?: (fn: () => void, ms: number) => unknown,
 *   targetWindow?: EventTarget,
 * }} options
 * @returns {{
 *   commands: object[],
 *   statusItem: object,
 *   isRunning: () => boolean,
 *   solve: () => Promise<boolean>,
 *   solveCases: () => Promise<boolean>,
 *   solveStaged: () => Promise<boolean>,
 *   modelCheck: () => Promise<object | undefined>,
 *   balanceCheck: () => boolean,
 * }}
 */
export function createAnalysisCommands({ api, source, store, schedule, targetWindow } = {}) {
  if (store === null || typeof store !== 'object') {
    throw new Error('createAnalysisCommands 需要结构工作台 store（读文档与结果状态）')
  }

  /** 求解/逐阶段共用的重入闸门：同一个时刻只允许一个分析请求。 */
  let running = false
  /** 「选择工况求解…」的弹窗闸门：弹窗还开着时不再开第二个。 */
  let selectingCases = false

  /**
   * 结果视图事件的派发目标（P7.15）。
   *
   * 缺省是当前 `window`；测试 / 嵌入式宿主可以注入替身。存成显式变量而不是
   * 每次现读 `globalThis.window`，是为了让"自动切结果"在不依赖 DOM 的
   * 单测里也能断言事件真的发出去了。
   */
  const resultEventTarget =
    targetWindow ?? (typeof globalThis === 'object' ? globalThis.window : undefined)

  const notify = (message, kind = 'info') => {
    try {
      api?.notify?.(message, kind)
    } catch (error) {
      console.error('[bio-workbench-client] 提示条写入失败', error)
    }
  }

  const setStatus = (text) => {
    try {
      api?.setStatus?.(text)
    } catch (error) {
      console.error('[bio-workbench-client] 状态栏写入失败', error)
    }
  }

  /** busy 变了要立刻重算按钮态（`enabled()` 只在 refresh 时求值）。 */
  const refreshRibbon = () => {
    try {
      api?.shell?.ribbon?.refresh?.()
    } catch (error) {
      // 功能区是可选的平台能力：没有它就只是按钮态不更新，不影响命令执行。
      console.warn('[bio-workbench-client] 刷新功能区失败', error)
    }
  }

  const documentOf = () => {
    const document = store?.state?.document
    return document === null || document === undefined ? null : document
  }

  /** 求解成功后让面板重读快照（数据库那一侧的结果已由事件通知，这里兜底）。 */
  const refreshPanels = () => {
    try {
      store.refresh?.()
    } catch (error) {
      console.error('[bio-workbench-client] 求解后刷新面板失败', error)
    }
  }

  /** 取本次求解的耗时：优先用返回值，返回值缺字段时用重读后的快照。 */
  const solveMeta = (returned, startedAt) => {
    const run = returned !== null && typeof returned === 'object' ? returned : undefined
    const snapshot = store?.state?.run
    const elapsed =
      finiteNumber(run?.elapsedMs) ??
      finiteNumber(snapshot?.elapsedMs) ??
      (typeof startedAt === 'number' ? Date.now() - startedAt : undefined)
    return { elapsed }
  }

  /** 文档里的工况数（求解开始时给状态模型一个"总数"；拿不到就是 null）。 */
  const caseCountOf = () => {
    const cases = documentOf()?.loadCases
    return Array.isArray(cases) ? cases.length : null
  }

  /** 打开结果面板；返回是否真的调用了宿主能力。 */
  const openResultsPanel = () => {
    try {
      api?.shell?.openPanel?.(RESULTS_PANEL_ID)
      return true
    } catch (error) {
      console.warn('[bio-workbench-client] 打开结果面板失败', error)
      return false
    }
  }

  /** 跳到「校验问题」页；没有底栏表格时退回结果面板并说明。 */
  const openIssues = () => {
    if (showTablesTab(api, 'issues') === true) return true
    openResultsPanel()
    notify(t('workbench.analysis.status.reveal-issues-unavailable'), 'info')
    return false
  }

  /** 求解模态的共享选项：打开/重开都读同一份 store 与同一个落点。 */
  const solveDialogOptions = (extra = {}) => ({
    store,
    notify,
    onViewResults: () => {
      openResultsPanel()
    },
    onViewIssues: () => {
      openIssues()
    },
    ...extra,
  })

  /**
   * 点击「求解状态」胶囊：打开结果 / 问题，或说明为什么现在不能点。
   *
   * 这是**唯一的常驻状态入口**（按 CTO 收窄：底栏与结果 banner 不再各画一套）。
   * 求解中按钮本身已禁用；这里仍兜底一个说明，防止脚本/快捷键绕过 enabled。
   *
   * @param {{ ownerDocument?: Document, schedule?: (fn: () => void, ms: number) => unknown }} [options]
   * @returns {boolean} 是否真的把用户带到了某个界面
   */
  function activateStatus(options = {}) {
    const status = store?.state?.analysisStatus
    const described = describeAnalysisStatus(status)
    if (described.phase === 'solving') {
      notify(t('workbench.analysis.status.reveal-solving'), 'info')
      return false
    }
    // 完成 / 失败后，胶囊首先重开**这一次的求解日志**（P93）；日志缓存只在
    // 本次会话内存里，刷新页面后没有可重开的内容，退回原来的结果/问题落点。
    if (
      (described.phase === 'done' || described.phase === 'failed') &&
      hasSolveDialogCache()
    ) {
      if (reopenSolveDialog(api, solveDialogOptions({ ownerDocument: options.ownerDocument }))) {
        return true
      }
    }
    if (described.phase === 'stale') {
      notify(t('workbench.analysis.status.reveal-stale'), 'info')
      return false
    }
    if (described.phase === 'cancelled') {
      // 取消后没有结果可看，也没有错误原文：说清"已停止、可以重算"即可。
      notify(t('workbench.analysis.status.reveal-cancelled'), 'info')
      return false
    }
    if (described.phase === 'failed') {
      const ownerDocument =
        options.ownerDocument ??
        (typeof globalThis === 'object' && globalThis.document
          ? globalThis.document
          : undefined)
      const revealed = revealSolveError(api, ownerDocument, {
        ...(typeof schedule === 'function' ? { schedule } : {}),
        ...(typeof options.schedule === 'function' ? { schedule: options.schedule } : {}),
      })
      if (!revealed) {
        // 结果面板可能没挂载；原文仍在 store / 结果面板里，先给可操作说明。
        notify(t('workbench.analysis.status.reveal-failed-no-anchor'), 'info')
      }
      return revealed
    }
    if (described.phase === 'done') {
      // 有警告时用户最先要看的是"哪几条问题"，不是结果数字。
      if (described.warnings > 0) {
        if (showTablesTab(api, 'issues') === true) return true
        openResultsPanel()
        notify(t('workbench.analysis.status.reveal-issues-unavailable'), 'info')
        return false
      }
      return openResultsPanel()
    }
    notify(t('workbench.analysis.status.reveal-idle'), 'info')
    return false
  }

  /**
   * 求解。
   *
   * `options.caseName` 给定时只解该工况，`options.caseNames` 给定时批量选择
   * （数据源分别翻成编排层的 `run({caseName})` / `run({caseNames})`；前置工况由
   * 编排层自动纳入——ADR-0024 §2 执行规则 2）。**不要**在这里自己收集前置：
   * 依赖图在服务端，客户端再算一遍迟早与它不一致。
   *
   * 失败时**原样**显示服务端消息（不包一层"求解失败："前缀吗？服务端消息本身
   * 已经带原因，加前缀只会让人以为前缀之外还有隐藏细节；这里只补上下文来源）。
   */
  async function solve(options = {}) {
    if (running) return false
    const caseName =
      typeof options.caseName === 'string' && options.caseName !== ''
        ? options.caseName
        : undefined
    if (caseName !== undefined && options.caseNames !== undefined) {
      notify(t('workbench.analysis.case-selection-conflict'), 'error')
      return false
    }
    let caseNames
    if (options.caseNames !== undefined) {
      if (
        !Array.isArray(options.caseNames) ||
        options.caseNames.length === 0 ||
        options.caseNames.some((name) => typeof name !== 'string' || name === '') ||
        new Set(options.caseNames).size !== options.caseNames.length
      ) {
        notify(t('workbench.analysis.invalid-case-selection'), 'error')
        return false
      }
      caseNames = [...options.caseNames]
    }
    // 施工阶段工况不能走单工况入口：阶段之间的状态传递与安装构形必须由
    // `runStaged()` 一次推进。这里的自动分流只覆盖「用户点的是普通求解」
    // 这一最常见入口；独立的「逐阶段求解」命令仍保留。
    //
    // 只在两种情况下分流：文档里**所有**工况都是施工阶段（内置三阶段算例），
    // 或用户明确选中了一条施工阶段工况。混合文档的普通求解仍按原逻辑报
    // 可操作错误，避免把其他工况悄悄漏算。
    const solveDocument = documentOf()
    const documentCases = Array.isArray(solveDocument?.loadCases)
      ? solveDocument.loadCases
      : []
    if (caseNames !== undefined) {
      const missing = caseNames.filter(
        (name) => !documentCases.some((loadCase) => loadCase?.name === name),
      )
      if (missing.length > 0) {
        notify(
          t('workbench.analysis.case-missing', {
            case: missing.map((name) => JSON.stringify(name)).join('、'),
          }),
          'error',
        )
        return false
      }
      const staged = caseNames.find((name) =>
        documentCases.some(
          (loadCase) =>
            loadCase?.name === name && loadCase?.type === 'staged-construction',
        ),
      )
      if (staged !== undefined) {
        notify(t('workbench.run-cases.disabled-staged'), 'error')
        return false
      }
    }
    const selectedCase =
      caseName === undefined
        ? undefined
        : documentCases.find((loadCase) => loadCase?.name === caseName)
    const allCasesStaged =
      caseName === undefined &&
      caseNames === undefined &&
      documentCases.length > 0 &&
      documentCases.every((loadCase) => loadCase?.type === 'staged-construction')
    if (allCasesStaged || selectedCase?.type === 'staged-construction') {
      return solveStaged()
    }
    const entry = resolveSourceMethod(source, ['run', 'solve'])
    const streamEntry = resolveSourceMethod(source, ['runStream'])
    if (entry === undefined && streamEntry === undefined) {
      notify(
        t('workbench.analysis.no-solve-entry'),
        'error',
      )
      return false
    }

    running = true
    const startedAt = Date.now()
    // 取消入口（P9）：服务端按 solveId terminate worker。它只由 app 桥接提供；
    // 没有它时对话框不显示取消按钮（见 solve-dialog 的 canCancel）。
    const cancelEntry = resolveSourceMethod(source, ['cancelSolve'])
    // 先开模态、再进入 solving：窗口里的时间/工况数来自开始那一刻；状态模型
    // 随后落，功能区胶囊同步变成"求解中…"（不确定进度）。
    const session = createSolveSession(
      api,
      solveDialogOptions({
        startedAt,
        streamed: streamEntry !== undefined,
        ...(caseName === undefined ? {} : { caseName }),
        ...(caseNames === undefined ? {} : { caseCount: caseNames.length }),
        ...(cancelEntry === undefined
          ? {}
          : {
              onCancel: (info) => cancelEntry.call(info?.solveId),
            }),
      }),
    )
    const totalCases = caseNames === undefined ? caseCountOf() : caseNames.length
    store?.beginSolve?.({
      ...(caseName === undefined ? {} : { caseName }),
      ...(totalCases === null ? {} : { totalCases }),
    })
    refreshRibbon()

    /** 旧宿主入口：没有流能力（或流端点不存在）时的回退，行为与 P91 相同。 */
    const invokeLegacy = async () => {
      if (entry === undefined) {
        throw new Error(t('workbench.analysis.no-solve-entry'))
      }
      return entry.call(
        caseName === undefined && caseNames === undefined
          ? undefined
          : {
              ...(caseName === undefined ? {} : { caseName }),
              ...(caseNames === undefined ? {} : { caseNames }),
            },
      )
    }

    try {
      let returned
      let fallback = streamEntry === undefined
      if (streamEntry !== undefined) {
        try {
          returned = await streamEntry.call({
            ...(caseName === undefined ? {} : { caseName }),
            ...(caseNames === undefined ? {} : { caseNames }),
            onLog: (entryLog) => session.appendLog(entryLog),
            // 首行 `{type:'start', solveId}`：拿到 id 之后取消按钮才可用。
            onStart: (info) => session.setSolveId(info?.solveId),
          })
        } catch (error) {
          if (error?.code === 'stream-unsupported' && entry !== undefined) {
            // 宿主有 runStream 但服务端没有流端点（版本不一致）：明确回退旧
            // run，窗口里说明"实时日志不可用"，而不是把 404 当成求解失败。
            fallback = true
            session.appendLog({
              at: new Date().toISOString(),
              level: 'warn',
              scope: 'host',
              message: t('workbench.solve.dialog.fallback'),
            })
            returned = await invokeLegacy()
          } else {
            throw error
          }
        }
      } else {
        returned = await invokeLegacy()
      }
      refreshPanels()
      // 只解选中工况时，让视口跟着切到这条工况（时程的逐帧变形依赖它）。
      if (caseName !== undefined) dispatchCaseSet(caseName, resultEventTarget)
      // 成功的求解清掉上一次的错误：错误原文是对"上一次请求"的说明，
      // 留着会让人以为这次也失败了。
      store?.setSolveError?.(null)
      const meta = solveMeta(returned, startedAt)
      store?.completeSolve?.({ elapsedMs: meta.elapsed })
      if (fallback) {
        // 回退路径没有实时日志：完成时补一条，模态摘要仍然有"何时结束"。
        session.appendLog({
          at: new Date().toISOString(),
          level: 'info',
          scope: 'run',
          message: t('workbench.solve.dialog.fallback-done'),
        })
      }
      session.finish({
        ...(meta.elapsed === undefined ? {} : { elapsedMs: meta.elapsed }),
        ...(typeof returned?.solverId === 'string' ? { solverId: returned.solverId } : {}),
        issues: store?.state?.documentIssues,
      })
      // P7.15：**只有干净求解**才自动关对话框、切「结果」页并显示变形图。
      // 有 warning/error、`issuesKnown === false`（数据源没给清单）、失败与
      // 取消都保持现状：对话框停在日志上，用户能看到问题入口。逐阶段求解
      // 走 `solveStaged`，不经过这里。
      if (isCleanSolve(store?.state?.analysisStatus)) {
        revealCleanSolve({ api, session, targetWindow: resultEventTarget })
      }
      // 状态栏/通知条不再重复呈现求解结果；结果面板与胶囊读同一份状态。
      return true
    } catch (error) {
      const elapsed =
        typeof startedAt === 'number' ? Math.max(0, Date.now() - startedAt) : undefined
      if (error?.code === 'solve-cancelled') {
        // 用户主动取消：不是失败。状态进入 cancelled（不写错误、不加错误计数），
        // 结果面板不做任何事，界面解除阻塞；日志里已由 session.cancelled 补一条"已取消"。
        if (typeof store?.cancelSolve === 'function') {
          store.cancelSolve({ ...(elapsed === undefined ? {} : { elapsedMs: elapsed }) })
        } else {
          // 旧 store（没有 cancelSolve）：退回 idle，绝不停在"求解中…"。
          store?.resetAnalysisStatus?.()
        }
        store?.setSolveError?.(null)
        session.cancelled({
          ...(elapsed === undefined ? {} : { elapsedMs: elapsed }),
        })
        return false
      }
      // 服务端 422 的原文（"构件 #7 的截面不存在"）必须能让用户看到；改写成
      // "求解失败"就丢掉了定位信息。原文存进 store：胶囊显示失败，点开结果面板
      // 仍能看到原文（不再额外弹一条会被盖掉的 toast）。
      const message = messageOf(error)
      store?.failSolve?.(message, {
        ...(elapsed === undefined ? {} : { elapsedMs: elapsed }),
      })
      store?.setSolveError?.(message)
      session.fail(message, {
        ...(elapsed === undefined ? {} : { elapsedMs: elapsed }),
        issues: store?.state?.documentIssues,
      })
      return false
    } finally {
      running = false
      refreshRibbon()
    }
  }

  /**
   * 只解一条工况（「运行选中工况」/ 工况树右键「运行此工况」）。
   *
   * 选中值来自 store（`caseSelection`），必须是文档里**确实存在**的工况：
   * 传一个已删除的名字只会在服务端得到 "工况不存在" 的 422，不如在本地说清楚。
   */
  async function solveCase(caseName) {
    if (typeof caseName !== 'string' || caseName === '') {
      notify(t('workbench.analysis.pick-case'), 'info')
      return false
    }
    const document = documentOf()
    const cases = Array.isArray(document?.loadCases) ? document.loadCases : []
    if (!cases.some((loadCase) => loadCase?.name === caseName)) {
      notify(
        t('workbench.analysis.case-missing', { case: JSON.stringify(caseName) }),
        'error',
      )
      return false
    }
    return solve({ caseName })
  }

  /**
   * 打开“选择工况求解”对话框，按选择批量求解。
   *
   * 一条也选不中时不发请求；对话框取消 / 关闭返回 false。批量执行交给
   * `solve({caseNames})`，这里只负责收集并校验前端可见的文档工况名。
   */
  async function solveCases() {
    if (running || selectingCases) return false
    const document = documentOf()
    if (document === null) {
      notify(t('workbench.run-cases.no-document'), 'error')
      return false
    }
    const loadCases = Array.isArray(document.loadCases) ? document.loadCases : []
    if (loadCases.length === 0) {
      notify(t('workbench.run-cases.no-cases'), 'error')
      return false
    }
    selectingCases = true
    refreshRibbon()
    try {
      let selected
      try {
        selected = await openCaseRunDialog(api, {
          document,
          run: store?.state?.run,
        })
      } catch (error) {
        notify(
          t('workbench.analysis.solve-cases-dialog-failed', { message: messageOf(error) }),
          'error',
        )
        return false
      }
      if (selected === undefined) return false
      // 单条走既有 caseName 入口：状态栏仍能显示“正在求解工况 X”。
      if (selected.length === 1) return solve({ caseName: selected[0] })
      return solve({ caseNames: selected })
    } finally {
      selectingCases = false
      refreshRibbon()
    }
  }

  /**
   * 逐阶段求解。
   *
   * 没有施工阶段时**根本不发请求**：一次成型文档做"逐阶段求解"没有语义，
   * 发出去只会得到一条服务端错误；这里先说清当前文档没有阶段。
   */
  async function solveStaged() {
    if (running) return false

    const document = documentOf()
    if (document === null) {
      notify(t('workbench.analysis.no-document-staged'), 'error')
      return false
    }
    if (stageCountOf(document) === 0) {
      notify(t('workbench.analysis.no-stages'), 'info')
      return false
    }

    const entry = resolveSourceMethod(source, ['runStaged', 'solveStaged'])
    if (entry === undefined) {
      notify(
        t('workbench.analysis.no-staged-entry'),
        'error',
      )
      return false
    }

    running = true
    const startedAt = Date.now()
    const session = createSolveSession(api, solveDialogOptions({ startedAt, streamed: false }))
    store?.beginSolve?.()
    refreshRibbon()
    try {
      const returned = await entry.call()
      refreshPanels()
      const meta = solveMeta(returned, startedAt)
      const stageNames = Array.isArray(returned?.stages)
        ? returned.stages
            .map((stage) => (typeof stage === 'string' ? stage : stage?.name))
            .filter((name) => typeof name === 'string' && name !== '')
        : []
      const stages = stageNames.length > 0 ? stageNames.length : undefined
      // 逐阶段结果**不发** `struct/result-changed`（阶段结果在另一个缓存槽，
      // 载荷类型与一次性 run 不同，见 workbench `runStaged` 注释），所以自动锁
      // 在这里补一次；一次性求解那条路统一由 store 订阅事件完成，这里不重复判。
      if (stages !== undefined && stages > 0) store?.lockAfterSolve?.()
      store?.completeSolve?.({ elapsedMs: meta.elapsed })
      session.appendLog({
        at: new Date().toISOString(),
        level: 'info',
        scope: 'run',
        message: t('workbench.solve.dialog.fallback-done'),
      })
      session.finish({
        ...(meta.elapsed === undefined ? {} : { elapsedMs: meta.elapsed }),
        ...(typeof returned?.solverId === 'string' ? { solverId: returned.solverId } : {}),
        issues: store?.state?.documentIssues,
      })
      // 结果页现在把每个阶段末的累计量投影为一条结果工况：默认切到最后
      // 一个阶段，并把干净的阶段求解与一次性求解一样收尾（关对话框、切结果页、
      // 显示变形）。有 warning/error 时仍停在日志，不自动收尾。
      const lastStage = stageNames[stageNames.length - 1]
      if (lastStage !== undefined) dispatchCaseSet(lastStage, resultEventTarget)
      if (isCleanSolve(store?.state?.analysisStatus)) {
        revealCleanSolve({ api, session, targetWindow: resultEventTarget })
      }
      return true
    } catch (error) {
      const message = messageOf(error)
      const elapsed =
        typeof startedAt === 'number' ? Math.max(0, Date.now() - startedAt) : undefined
      store?.failSolve?.(message, {
        ...(elapsed === undefined ? {} : { elapsedMs: elapsed }),
      })
      store?.setSolveError?.(message)
      session.fail(message, {
        ...(elapsed === undefined ? {} : { elapsedMs: elapsed }),
        issues: store?.state?.documentIssues,
      })
      return false
    } finally {
      running = false
      refreshRibbon()
    }
  }

  /**
   * 模型检查：数据源有 `check()` 就用它；只有快照 `documentIssues()` 时
   * 用它的问题清单（同一份展示口径），并在消息里说明数据来自快照。
   */
  async function modelCheck() {
    const check = resolveSourceMethod(source, ['check'])
    const issuesSource = resolveSourceMethod(source, ['documentIssues', 'issues'])
    if (check === undefined && issuesSource === undefined) {
      notify(
        t('workbench.analysis.no-check-entry'),
        'error',
      )
      return undefined
    }

    let report
    try {
      report = await (check ?? issuesSource).call()
    } catch (error) {
      notify(messageOf(error), 'error')
      return undefined
    }
    const issues = Array.isArray(report)
      ? report
      : Array.isArray(report?.issues)
        ? report.issues
        : undefined
    if (issues === undefined) {
      notify(t('workbench.analysis.check-not-returned'), 'error')
      return undefined
    }
    // 派生自动忽略的荷载只存在于 `state.warnings`，不在文档校验报告里；
    // 模型检查也应把"哪些荷载没参与本次分析"一起报出来，而不是只说校验通过。
    const autoIssues = autoIgnoredLoadIssues(store?.state)
    const allIssues = autoIssues.length === 0 ? issues : [...issues, ...autoIssues]

    const counts = countIssueSeverities(allIssues)
    // 有 error = 红色失败；只有 warning = 黄色降级（检查完成、但需要看一眼）；
    // 无问题才是绿色成功。不能把"有 warning"也刷成红色。
    const kind = counts.error > 0 ? 'error' : counts.warning > 0 ? 'warn' : 'info'
    notify(formatModelCheckMessage(allIssues), kind)
    // 问题清单已在底栏「校验问题」里长期可见；状态栏只报一次汇总。
    setStatus(formatModelCheckMessage(allIssues))
    return counts
  }

  /** 平衡校核入口：只负责把用户带到分区；有结果才带路。 */
  function balanceCheck() {
    const state = store?.state
    const hasResult = state?.run !== undefined && state?.run !== null && state?.stale !== true
    if (!hasResult) {
      notify(t('workbench.analysis.no-check-result'), 'info')
      return false
    }
    const ownerDocument =
      typeof globalThis === 'object' && globalThis.document ? globalThis.document : undefined
    const revealed = revealBalanceSection(api, ownerDocument, {
      ...(typeof schedule === 'function' ? { schedule } : {}),
    })
    if (!revealed) {
      notify(
        t('workbench.analysis.no-balance-section'),
        'error',
      )
      return false
    }
    setStatus(t('workbench.analysis.balance-located'))
    return true
  }

  const commands = [
    {
      id: 'struct.analysis.solve',
      title: () => t('workbench.analysis.solve'),
      tab: ANALYSIS_TAB,
      group: 'solve',
      groupLabel: () => t('workbench.group.solve'),
      order: 10,
      icon: ICONS.solve,
      // 快捷键只作提示；真正的 F5 绑定在宿主 `app.js`（功能区不抢键盘）。
      shortcut: 'F5',
      enabled: () => !running,
      disabledReason: () => t('workbench.analysis.disabled-solving'),
      run() {
        void solve()
      },
    },
    {
      id: 'struct.analysis.solve-case',
      title: () => t('workbench.analysis.solveCase'),
      tab: ANALYSIS_TAB,
      group: 'solve',
      groupLabel: () => t('workbench.group.solve'),
      order: 11,
      icon: ICONS.staged,
      enabled: () => !running && typeof store?.state?.caseSelection === 'string',
      disabledReason: () =>
        running
          ? t('workbench.analysis.disabled-solving-short')
          : t('workbench.analysis.disabled-pick-case'),
      run() {
        void solveCase(store?.state?.caseSelection)
      },
    },
    {
      id: 'struct.analysis.solve-cases',
      title: () => t('workbench.analysis.solveCases'),
      tab: ANALYSIS_TAB,
      group: 'solve',
      groupLabel: () => t('workbench.group.solve'),
      order: 12,
      icon: ICONS.cases,
      enabled: () => !running && !selectingCases,
      disabledReason: () =>
        running
          ? t('workbench.analysis.disabled-solving-short')
          : t('workbench.analysis.disabled-selecting-cases'),
      run() {
        void solveCases()
      },
    },
    {
      id: 'struct.analysis.solve-staged',
      title: () => t('workbench.analysis.solveStaged'),
      tab: ANALYSIS_TAB,
      group: 'solve',
      groupLabel: () => t('workbench.group.solve'),
      order: 13,
      icon: ICONS.staged,
      enabled: () => !running,
      disabledReason: () => t('workbench.analysis.disabled-analyzing'),
      run() {
        void solveStaged()
      },
    },
    {
      id: 'struct.analysis.settings',
      // 本轮不实现：保留占位，但把 tooltip 指到真正可用的设置入口。
      title: () => t('workbench.analysis.settings'),
      tab: ANALYSIS_TAB,
      group: 'solve',
      groupLabel: () => t('workbench.group.solve'),
      order: 14,
      size: 'small',
      icon: ICONS.settings,
      planned: t('workbench.analysis.settings-planned'),
    },
    {
      id: 'struct.analysis.model-check',
      title: () => t('workbench.analysis.modelCheck'),
      tab: ANALYSIS_TAB,
      group: 'check',
      groupLabel: () => t('workbench.group.check'),
      // 检查组排在求解组**之前**（P7.14）：先检查、再求解。
      // 组顺序取组内最小 order（ribbon.ts 的 orderedGroups），所以这里必须
      // 小于求解组的 9，而不是只跟同组的 balance-check 比大小。
      order: 1,
      icon: ICONS.check,
      run() {
        void modelCheck()
      },
    },
    {
      id: 'struct.analysis.balance-check',
      title: () => t('workbench.analysis.balanceCheck'),
      tab: ANALYSIS_TAB,
      group: 'check',
      groupLabel: () => t('workbench.group.check'),
      order: 2,
      icon: ICONS.balance,
      run() {
        balanceCheck()
      },
    },
  ]

  /**
   * 状态栏里的**求解状态项**（P7.14：从功能区搬下来）。
   *
   * 功能区只放"执行动作"的命令；"算过没有、算得怎么样"是常驻状态，塞进
   * 按钮会让 6 条真命令挤在一起、状态还被挤到最左边。搬到状态栏后：
   *  - 文案用 `analysisStatusItemText()`（idle 是"尚未求解"，完成带耗时，
   *    警告/失败/过期/取消各有自己的说法）；
   *  - 颜色用同一套 `tone`（ok / warn / error / muted / info）；
   *  - 点击走**同一个** `activateStatus()`：完成点开结果、有警告点开校验问题、
   *    失败定位错误原文——不新增第二套跳转逻辑；
   *  - 求解中禁用（旧胶囊同样禁用），完成后恢复可点。
   *
   * `commandId` 保留原来的 command id：p114 等验收脚本按
   * `[data-command="struct.analysis.status"]` 找它。
   */
  const statusItem = {
    id: 'struct.analysis.status',
    commandId: 'struct.analysis.status',
    text: () => analysisStatusItemText(store?.state?.analysisStatus),
    // tooltip 是"不点击也能看到原文"的落点：失败保留服务端消息、过期保留
    // 失效原因；其余状态与状态行同一句（不重复）。
    title: () => {
      const described = describeAnalysisStatus(store?.state?.analysisStatus)
      return typeof described.message === 'string' && described.message !== ''
        ? described.message
        : analysisStatusItemText(store?.state?.analysisStatus)
    },
    tone: () => describeAnalysisStatus(store?.state?.analysisStatus).tone,
    enabled: () => store?.state?.analysisStatus?.phase !== 'solving',
    order: 0,
    onClick() {
      activateStatus()
    },
  }

  return {
    commands,
    /** 状态栏常驻状态项（宿主用 `api.registerStatusItem` 注册）。 */
    statusItem,
    isRunning: () => running,
    solve,
    solveCase,
    solveCases,
    solveStaged,
    modelCheck,
    balanceCheck,
    /** 点击「求解状态」胶囊的落点（测试与宿主事件可调）。 */
    activateStatus,
  }
}
