/**
 * 求解模态对话框（P93）：**实时日志 + 求解期间禁止模型操作**。
 *
 * SAP2000 的「Run Analysis」在求解时弹一个模态窗口，日志逐行滚，关闭按钮
 * 在算完前不可用。本文件就是那个窗口的客户端实现：
 *
 *  - **模态**：走平台 `api.openDialog({ modal: true })`，复用它的遮罩与焦点
 *    陷阱；求解中 `onBeforeClose` 永远返回 false（Esc / 标题栏 ✕ 都关不掉），
 *    关闭按钮被显式禁用。没有取消按钮——服务端当前无法中断求解，给一个点了
 *    也不会停的按钮比不给更糟。
 *  - **实时日志**：宿主提供 `source.runStream` 时，NDJSON 的 `{type:'log'}`
 *    条目逐条追加；没有流能力时回退旧 `run`，窗口仍打开并说明"完成后显示摘要"。
 *  - **关闭后可重开**：最近一次运行的日志/摘要缓存在模块内存里（**不落盘**），
 *    功能区「求解状态」胶囊点击即可重新打开。
 *  - **快捷键拦截**：模态打开且求解中时，捕获阶段吞掉 Ctrl+Z/Y、Delete、
 *    F5、Esc 与绘图字符键——遮罩只挡鼠标，挡不住全局快捷键。
 *
 * 状态机尽量做成**纯函数**（`createSolveRecord` / `appendSolveLog` /
 * `finishSolveRecord` / `failSolveRecord` / `solveSummary`），DOM 只在
 * `mountSolveDialog` 里；Node 测试用 `dom-stub.js` 即可驱动。
 */

import { countIssueSeverities, formatElapsed } from './analysis-status.js'
import { t } from './i18n.js'

/** 平台对话框 id：同一时刻只有一个求解窗口。 */
export const SOLVE_DIALOG_ID = 'struct.solve.log'

/** 内存里最多保留的日志条数；超出丢最早的一条（服务端的日志本身有界）。 */
export const SOLVE_LOG_LIMIT = 2000

/**
 * 求解"卡住"提示阈值（ms）。
 *
 * 服务端是同步 WASM 求解，期间没有心跳可发。超过 5 分钟没有任何新日志时，
 * 模态里补一条可操作提示（刷新页面可恢复），不自动解锁——服务端可能仍在算，
 * 自动放行会让用户重复发起第二次求解。
 */
export const SOLVE_STALL_MS = 5 * 60 * 1000

/** 最近一次运行（关闭对话框后仍保留，供胶囊重开）；不持久化。 */
let lastRecord = null
/** 当前挂载的对话框（最多一个）。 */
let activeMount = null

/** 新建一条求解记录（纯数据）。 */
export function createSolveRecord(options = {}) {
  const startedAt =
    typeof options.startedAt === 'number' && Number.isFinite(options.startedAt)
      ? options.startedAt
      : Date.now()
  return {
    projectName: typeof options.projectName === 'string' ? options.projectName : '',
    caseName: typeof options.caseName === 'string' && options.caseName !== '' ? options.caseName : null,
    caseCount:
      typeof options.caseCount === 'number' && Number.isInteger(options.caseCount)
        ? options.caseCount
        : null,
    startedAt,
    phase: 'solving',
    logs: [],
    /** 宿主是否具备流式日志能力；false 时日志区只有一条说明 + 完成摘要。 */
    streamed: options.streamed === true,
    solverId: null,
    elapsedMs: null,
    error: null,
    warnings: 0,
    errors: 0,
    issuesKnown: false,
    finishedAt: null,
  }
}

/** 归一化一条日志（畸形输入也不抛；未知级别按 info）。 */
export function normalizeSolveLogEntry(entry) {
  const record = entry !== null && typeof entry === 'object' ? entry : {}
  const level = record.level === 'warn' || record.level === 'error' ? record.level : 'info'
  const at =
    typeof record.at === 'string' && record.at !== '' ? record.at : new Date().toISOString()
  const scope = typeof record.scope === 'string' && record.scope !== '' ? record.scope : 'run'
  const message = typeof record.message === 'string' ? record.message : String(record.message ?? '')
  return { at, level, scope, message }
}

/**
 * 追加一条日志（原地改记录，返回是否追加成功）。
 *
 * 超过 {@link SOLVE_LOG_LIMIT} 时丢最早一条；保留 `droppedLogs` 计数，界面
 * 顶部会说明"只保留最近 N 条"，不假装完整。
 */
export function appendSolveLog(record, entry) {
  if (record === null || typeof record !== 'object' || !Array.isArray(record.logs)) return false
  const normalized = normalizeSolveLogEntry(entry)
  record.logs.push(normalized)
  if (record.logs.length > SOLVE_LOG_LIMIT) {
    record.logs.splice(0, record.logs.length - SOLVE_LOG_LIMIT)
    record.droppedLogs = (record.droppedLogs ?? 0) + 1
  }
  if (normalized.level === 'warn') record.warnings += 1
  if (normalized.level === 'error') record.errors += 1
  return true
}

/** 求解成功：进入 done；warning 计数取"日志 warn"与"文档问题 warning"的较大者。 */
export function finishSolveRecord(record, options = {}) {
  if (record === null || typeof record !== 'object') return record
  const issueCounts = countIssueSeverities(options.issues)
  record.phase = 'done'
  record.finishedAt = Date.now()
  record.elapsedMs =
    typeof options.elapsedMs === 'number' && Number.isFinite(options.elapsedMs)
      ? options.elapsedMs
      : record.finishedAt - record.startedAt
  record.solverId =
    typeof options.solverId === 'string' && options.solverId !== ''
      ? options.solverId
      : record.solverId
  record.issuesKnown = Array.isArray(options.issues)
  record.warnings = Math.max(record.warnings, issueCounts.warning)
  record.errors = Math.max(record.errors, issueCounts.error)
  record.error = null
  return record
}

/** 求解失败：保留**完整原文**（不改写、不截断）。 */
export function failSolveRecord(record, message, options = {}) {
  if (record === null || typeof record !== 'object') return record
  record.phase = 'failed'
  record.finishedAt = Date.now()
  record.elapsedMs =
    typeof options.elapsedMs === 'number' && Number.isFinite(options.elapsedMs)
      ? options.elapsedMs
      : record.finishedAt - record.startedAt
  record.error = typeof message === 'string' && message !== '' ? message : String(message ?? '')
  const issueCounts = countIssueSeverities(options.issues)
  record.issuesKnown = Array.isArray(options.issues)
  record.warnings = Math.max(record.warnings, issueCounts.warning)
  record.errors = Math.max(record.errors, issueCounts.error, 1)
  return record
}

/** `HH:MM:SS`；非法时间显示 `--:--:--`（不抛）。 */
export function formatLogClock(at) {
  if (typeof at !== 'string' || at === '') return '--:--:--'
  const parsed = new Date(at)
  const time = parsed.getTime()
  if (!Number.isFinite(time)) return '--:--:--'
  const pad = (value) => String(value).padStart(2, '0')
  return `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}:${pad(parsed.getSeconds())}`
}

/** 摘要：阶段 → 色调 / 标题 / 详情 / 显示哪些按钮。 */
export function solveSummary(record) {
  if (record === null || typeof record !== 'object') {
    return {
      phase: 'idle',
      tone: 'info',
      label: t('workbench.solve.dialog.solving'),
      detail: '',
      showResults: false,
      showIssues: false,
    }
  }
  const elapsed = formatElapsed(record.elapsedMs)
  if (record.phase === 'failed') {
    return {
      phase: 'failed',
      tone: 'error',
      label: t('workbench.solve.dialog.failed'),
      detail: record.error ?? '',
      showResults: false,
      showIssues: true,
    }
  }
  if (record.phase === 'done') {
    const warned = (record.warnings ?? 0) > 0
    return {
      phase: 'done',
      tone: warned ? 'warn' : 'ok',
      label: warned
        ? t('workbench.solve.dialog.done-warning', { count: record.warnings })
        : t('workbench.solve.dialog.done'),
      detail: elapsed === '' ? '' : t('workbench.solve.dialog.elapsed', { time: elapsed }),
      showResults: true,
      showIssues: warned,
    }
  }
  return {
    phase: 'solving',
    tone: 'info',
    label: t('workbench.solve.dialog.solving'),
    detail: t('workbench.solve.dialog.solving-hint'),
    showResults: false,
    showIssues: false,
  }
}

/** 副标题：求解器 / 工况数 / 开始时间。 */
export function solveSubtitle(record) {
  const caseCount =
    record?.caseCount === null || record?.caseCount === undefined
      ? '—'
      : String(record.caseCount)
  const solver =
    typeof record?.solverId === 'string' && record.solverId !== ''
      ? record.solverId
      : t('workbench.solve.dialog.solver-pending')
  return t('workbench.solve.dialog.subtitle', {
    solver,
    cases: caseCount,
    time: formatLogClock(new Date(record?.startedAt ?? 0).toISOString()),
  })
}

/** 是否有关闭后被重开的记录（胶囊点击用）。 */
export function hasSolveDialogCache() {
  return lastRecord !== null
}

/** 当前缓存的记录（测试用；不要拿它改状态）。 */
export function solveDialogCache() {
  return lastRecord
}

/** 清空缓存并关掉窗口（测试 / 切换 profile 用）。 */
export function resetSolveDialogForTests() {
  if (activeMount !== null) {
    try {
      activeMount.handle.close()
    } catch {
      // 测试替身可能没有 close：下面直接清状态。
    }
    activeMount = null
  }
  lastRecord = null
}

/* ─────────────── 快捷键拦截（捕获阶段） ─────────────── */

/** 求解中要吞掉的按键：撤销/重做、删除、刷新求解、Esc、绘图字符键。 */
export function isBlockedShortcut(event) {
  if (event === null || typeof event !== 'object') return false
  const key = event.key
  if (key === 'F5' || key === 'Delete' || key === 'Backspace' || key === 'Escape') return true
  if ((event.ctrlKey === true || event.metaKey === true) && (key === 'z' || key === 'Z' || key === 'y' || key === 'Y')) {
    return true
  }
  // 绘图命令的键盘入口（单字符）：模态里没有输入框，直接吞掉更安全。
  if (typeof key === 'string' && key.length === 1 && event.ctrlKey !== true && event.metaKey !== true && event.altKey !== true) {
    return true
  }
  return false
}

/**
 * 安装捕获阶段的键盘闸门；返回解除函数。
 *
 * `shouldBlock()` 为 true 时才吞键；求解结束后保留对话框（看摘要）但放行，
 * 这样 Esc 可以正常关闭。
 *
 * @param {Document|undefined} doc
 * @param {() => boolean} shouldBlock
 * @returns {() => void}
 */
export function installShortcutGuard(doc, shouldBlock) {
  if (doc === null || doc === undefined || typeof doc.addEventListener !== 'function') {
    return () => {}
  }
  const handler = (event) => {
    if (typeof shouldBlock !== 'function' || shouldBlock() !== true) return
    if (!isBlockedShortcut(event)) return
    try {
      event.preventDefault?.()
      event.stopPropagation?.()
    } catch {
      // 事件替身缺方法时只失去"吞掉"，不影响求解。
    }
  }
  doc.addEventListener('keydown', handler, true)
  return () => {
    try {
      doc.removeEventListener?.('keydown', handler, true)
    } catch {
      // 卸载失败不阻塞关窗。
    }
  }
}

/* ─────────────── 对话框挂载 ─────────────── */

/**
 * 打开求解对话框（新一次求解，或重开最近一次）。
 *
 * @param {object} api 客户端插件 facade（需要 `openDialog`）
 * @param {object} options
 * @param {object} [options.record] 已有记录（重开）；缺省新建
 * @param {object} [options.store] 工作台 store（读文档名 / 问题清单）
 * @param {(message: string, kind?: string) => void} [options.notify]
 * @param {() => void} [options.onViewResults]
 * @param {() => void} [options.onViewIssues]
 * @returns {{ record: object, handle: object, appendLog: Function, render: Function,
 *   finish: Function, fail: Function, close: Function, available: boolean } | undefined}
 */
export function openSolveDialog(api, options = {}) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    return undefined
  }
  if (activeMount !== null) {
    // 单实例：平台会把已有窗口提到最上层；这里只把记录换掉不重建 DOM 会
    // 让旧窗口显示新记录，所以先关旧窗口（它已经结束，关闭是安全的）。
    try {
      activeMount.handle.close()
    } catch {
      // 旧窗口关不掉也不阻塞新窗口（平台 id 相同会复用，下面重渲染兜底）。
    }
    activeMount = null
  }
  const store = options.store
  /** 通知通道：优先显式注入（命令层），否则退回 facade 的 notify。 */
  const notify = typeof options.notify === 'function' ? options.notify : api?.notify
  const record =
    options.record ??
    createSolveRecord({
      projectName:
        typeof options.projectName === 'string' && options.projectName !== ''
          ? options.projectName
          : (store?.state?.document?.name ?? ''),
      caseCount:
        typeof options.caseCount === 'number'
          ? options.caseCount
          : Array.isArray(store?.state?.document?.loadCases)
            ? store.state.document.loadCases.length
            : null,
      caseName: options.caseName,
      startedAt: options.startedAt,
      streamed: options.streamed === true,
    })
  lastRecord = record

  let handle
  try {
    handle = api.openDialog({
      id: SOLVE_DIALOG_ID,
      title: record.projectName === ''
        ? t('workbench.solve.dialog.title-unnamed')
        : t('workbench.solve.dialog.title', { name: record.projectName }),
      width: 760,
      height: 520,
      modal: true,
      // 求解中永远不放行关闭；完成后正常关闭。按钮虽然已禁用，这里仍兜底
      //（脚本调用 handle.close / 平台 Esc 都走这条）。
      onBeforeClose: () => {
        if (record.phase === 'solving') {
          notifySafely(notify, t('workbench.solve.dialog.close-blocked'), 'info')
          return false
        }
        return true
      },
      onClose: () => {
        cleanup()
        if (activeMount?.handle === handle) activeMount = null
      },
    })
  } catch (error) {
    console.warn('[bio-workbench-client] 求解对话框打不开', error)
    return undefined
  }
  if (handle === null || handle === undefined) return undefined

  const doc = handle.body?.ownerDocument ?? globalThis.document
  const content = doc.createElement('div')
  content.className = 'bio-solve-dialog'
  content.style.cssText =
    'flex:1 1 auto;display:flex;flex-direction:column;min-width:0;min-height:0;' +
    'box-sizing:border-box;padding:12px 14px;gap:10px'
  handle.body.append(content)

  // 副标题：求解器 / 工况数 / 开始时间。求解器在请求返回前未知，渲染时写
  // 「待定」，完成后用返回的 solverId 更新（不伪造求解器名）。
  const subtitle = doc.createElement('div')
  subtitle.className = 'bio-solve-subtitle'
  subtitle.style.cssText = 'margin:0 2px;color:#9fb3c6;font:11px/1.4 system-ui,sans-serif'
  content.append(subtitle)

  const summary = doc.createElement('div')
  summary.className = 'bio-solve-summary'
  summary.style.cssText =
    'padding:10px 12px;border-radius:4px;border:1px solid #24485c;' +
    'background:#111a22;color:#d8e2ec;font:13px/1.5 system-ui,sans-serif'
  const progress = doc.createElement('progress')
  progress.className = 'bio-solve-progress'
  progress.style.cssText = 'width:100%;height:6px;margin-top:6px;accent-color:#4cc2ff'
  const logHint = doc.createElement('p')
  logHint.className = 'bio-solve-log-hint'
  logHint.style.cssText = 'margin:0;color:#9fb3c6;font:11px/1.4 system-ui,sans-serif'
  logHint.style.display = 'none'
  summary.append(progress, logHint)
  content.append(summary)

  const list = doc.createElement('div')
  list.className = 'bio-solve-log'
  list.setAttribute?.('role', 'log')
  list.setAttribute?.('aria-live', 'polite')
  list.setAttribute?.('aria-label', t('workbench.solve.dialog.aria-log'))
  list.style.cssText =
    'flex:1 1 auto;min-height:120px;overflow:auto;border:1px solid #1d303d;' +
    'border-radius:4px;background:#0b1116;padding:6px 8px;' +
    "font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#c7d5e2"
  content.append(list)

  const footer = doc.createElement('div')
  footer.className = 'bio-solve-actions'
  footer.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap'
  content.append(footer)

  const copyButton = dialogButton(doc, t('workbench.solve.dialog.copy'), { className: 'bio-solve-copy' })
  const resultsButton = dialogButton(doc, t('workbench.solve.dialog.view-results'), {
    primary: true,
    className: 'bio-solve-results',
  })
  const issuesButton = dialogButton(doc, t('workbench.solve.dialog.view-issues'), {
    className: 'bio-solve-issues',
  })
  const closeButton = dialogButton(doc, t('workbench.solve.dialog.close'), { className: 'bio-solve-close' })
  footer.append(copyButton, issuesButton, resultsButton, closeButton)

  const headerClose = handle.root?.querySelector?.('.bio-dialog-close')
  const originalHeaderCloseTitle = headerClose?.title

  let disposed = false
  let stallTimer = null
  let lastLogAt = Date.now()
  /** 是否已经触发过"长时间无日志"提示（只显示真实触发过的文案）。 */
  let stalled = false
  const removeShortcutGuard = installShortcutGuard(doc, () => record.phase === 'solving')
  const onCopy = () => copyLogs(record, notify, doc)
  const onResults = () => {
    if (typeof options.onViewResults === 'function') options.onViewResults()
  }
  const onIssues = () => {
    if (typeof options.onViewIssues === 'function') options.onViewIssues()
  }
  const onClose = () => {
    if (record.phase === 'solving') {
      notifySafely(notify, t('workbench.solve.dialog.close-blocked'), 'info')
      return
    }
    try {
      handle.close()
    } catch (error) {
      console.warn('[bio-workbench-client] 关闭求解对话框失败', error)
    }
  }
  copyButton.addEventListener('click', onCopy)
  resultsButton.addEventListener('click', onResults)
  issuesButton.addEventListener('click', onIssues)
  closeButton.addEventListener('click', onClose)

  const resetStall = () => {
    lastLogAt = Date.now()
    stalled = false
    logHint.style.display = 'none'
    if (stallTimer !== null) clearTimeout(stallTimer)
    if (disposed) return
    stallTimer = setTimeout(() => {
      if (disposed || record.phase !== 'solving') return
      // 超时不是"失败"：服务端可能仍在同步计算。只补一条可操作提示，
      // 不自动解锁（否则用户会重复发起第二次求解）。
      stalled = true
      logHint.textContent = t('workbench.solve.dialog.stall', { minutes: 5 })
      logHint.style.display = ''
      appendLog({
        at: new Date().toISOString(),
        level: 'warn',
        scope: 'host',
        message: t('workbench.solve.dialog.stall', { minutes: 5 }),
      })
    }, SOLVE_STALL_MS)
    const unref = stallTimer && stallTimer.unref
    if (typeof unref === 'function') unref.call(stallTimer)
  }

  function cleanup() {
    disposed = true
    if (stallTimer !== null) clearTimeout(stallTimer)
    stallTimer = null
    removeShortcutGuard()
    copyButton.removeEventListener?.('click', onCopy)
    resultsButton.removeEventListener?.('click', onResults)
    issuesButton.removeEventListener?.('click', onIssues)
    closeButton.removeEventListener?.('click', onClose)
    if (headerClose !== null && headerClose !== undefined) {
      headerClose.disabled = false
      if (originalHeaderCloseTitle !== undefined) headerClose.title = originalHeaderCloseTitle
      headerClose.removeAttribute?.('aria-disabled')
    }
    if (activeMount?.handle === handle) activeMount = null
  }

  /** 只把一行日志画进列表（不改 record）。重开时用它重放，避免"重放=再追加"。 */
  function appendLogRow(normalized) {
    if (disposed) return
    const row = doc.createElement('div')
    row.className = `bio-solve-log-row is-${normalized.level}`
    row.style.cssText =
      'display:grid;grid-template-columns:64px 42px minmax(70px,140px) 1fr;gap:6px;' +
      'white-space:pre-wrap;word-break:break-word;' +
      (normalized.level === 'warn'
        ? 'color:#e8b04b'
        : normalized.level === 'error'
          ? 'color:#ff9b8f'
          : '')
    const time = doc.createElement('span')
    time.className = 'bio-solve-log-time'
    time.textContent = formatLogClock(normalized.at)
    const level = doc.createElement('span')
    level.className = 'bio-solve-log-level'
    level.textContent = normalized.level.toUpperCase()
    const scope = doc.createElement('span')
    scope.className = 'bio-solve-log-scope'
    scope.textContent = normalized.scope
    scope.title = normalized.scope
    const message = doc.createElement('span')
    message.className = 'bio-solve-log-message'
    message.textContent = normalized.message
    row.append(time, level, scope, message)
    list.append(row)
    // 自动滚底：日志是"实时进度"，用户不需要手动追。
    list.scrollTop = list.scrollHeight
  }

  function appendLog(entry) {
    if (disposed) return
    const normalized = normalizeSolveLogEntry(entry)
    appendSolveLog(record, normalized)
    appendLogRow(normalized)
    resetStall()
  }

  function render() {
    if (disposed) return
    subtitle.textContent = solveSubtitle(record)
    const summaryData = solveSummary(record)
    summary.className = `bio-solve-summary is-${summaryData.tone}`
    const toneStyle =
      summaryData.tone === 'ok'
        ? 'border-color:#1f6b3a;background:#0f2419;color:#c9f0d6'
        : summaryData.tone === 'warn'
          ? 'border-color:#8a6420;background:#241d0f;color:#ffe6b8'
          : summaryData.tone === 'error'
            ? 'border-color:#8a2f2f;background:#2a1111;color:#ffd6d0'
            : 'border-color:#24485c;background:#111a22;color:#d8e2ec'
    summary.style.cssText =
      'padding:10px 12px;border-radius:4px;border:1px solid #24485c;' +
      'font:13px/1.5 system-ui,sans-serif;' +
      toneStyle
    // 保留进度条与超时提示（重设 cssText 不会移除子节点）。
    for (const child of [...summary.childNodes]) {
      if (child !== progress && child !== logHint) child.remove()
    }
    summary.insertBefore?.(titleLine(doc, summaryData), progress)
    if (summaryData.detail !== '') {
      const detail = doc.createElement('div')
      detail.className = 'bio-solve-summary-detail'
      detail.style.cssText = 'margin-top:4px;color:inherit;opacity:.9'
      detail.textContent = summaryData.detail
      summary.insertBefore?.(detail, progress)
    }
    progress.style.display = record.phase === 'solving' ? '' : 'none'
    logHint.style.display = stalled && record.phase === 'solving' ? '' : 'none'

    resultsButton.style.display = summaryData.showResults ? '' : 'none'
    issuesButton.style.display = summaryData.showIssues ? '' : 'none'
    const canClose = record.phase !== 'solving'
    closeButton.disabled = !canClose
    closeButton.title = canClose ? '' : t('workbench.solve.dialog.close-disabled')
    if (headerClose !== null && headerClose !== undefined) {
      headerClose.disabled = !canClose
      headerClose.title = canClose
        ? originalHeaderCloseTitle ?? ''
        : t('workbench.solve.dialog.close-disabled')
      if (canClose) headerClose.removeAttribute?.('aria-disabled')
      else headerClose.setAttribute?.('aria-disabled', 'true')
    }
    if (record.phase === 'solving') resetStall()
  }

  const mount = {
    available: true,
    record,
    handle,
    /** 内部 DOM 引用（测试与无障碍检查用；业务调用方不应改它）。 */
    dom: { content, subtitle, summary, progress, logHint, list, footer, copyButton, resultsButton, issuesButton, closeButton },
    appendLog,
    render,
    finish(options = {}) {
      const wasSolving = record.phase === 'solving'
      finishSolveRecord(record, options)
      if (wasSolving) render()
      return record
    },
    fail(message, options = {}) {
      const wasSolving = record.phase === 'solving'
      failSolveRecord(record, message, options)
      if (wasSolving) {
        // 流式端点/编排层可能已经推送过一条同样内容的 error 日志；不重复。
        const last = record.logs.at(-1)
        if (last === undefined || last.message !== record.error) {
          appendLog({
            at: new Date().toISOString(),
            level: 'error',
            scope: 'run',
            message: record.error ?? '',
          })
        }
        render()
      }
      return record
    },
    close() {
      try {
        handle.close()
      } catch {
        // 关闭失败只影响窗口，不影响记录。
      }
    },
  }
  activeMount = mount
  // 模态的初始焦点：平台在 openDialog 时点还没有我们的按钮，这里补一次
  //（没有可聚焦子元素时 root 自己 tabIndex=-1，也满足"焦点在模态内"）。
  try {
    handle.root?.focus?.()
  } catch {
    // 焦点失败不影响模态本身。
  }

  // 重开时把已有日志逐条重放到 DOM（只画，不再 append 到 record；
  // 直接复用 `appendLog` 会在遍历数组的同时往里 push，越重开越多）。
  for (const entry of record.logs) appendLogRow(entry)

  // 初始日志：无流能力时说明"完成后显示摘要"，否则等第一条真实日志。
  if (record.streamed !== true) {
    appendLog({
      at: new Date().toISOString(),
      level: 'info',
      scope: 'host',
      message: t('workbench.solve.dialog.fallback'),
    })
  }
  render()
  return mount
}

/** 标题行（阶段摘要）。 */
function titleLine(doc, summaryData) {
  const element = doc.createElement('div')
  element.className = 'bio-solve-summary-title'
  element.style.cssText = 'font-weight:600'
  element.textContent = summaryData.label
  return element
}

function dialogButton(doc, label, { primary = false, className = '' } = {}) {
  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = label
  if (className !== '') button.className = className
  button.style.cssText =
    'height:28px;padding:0 14px;border:1px solid #1d4a63;border-radius:4px;' +
    (primary ? 'background:#17384a;color:#d8e2ec;' : 'background:#111a22;color:#c7d5e2;') +
    'font:12px system-ui,sans-serif;cursor:pointer'
  return button
}

function notifySafely(notify, message, kind = 'info') {
  try {
    if (typeof notify === 'function') notify(message, kind)
  } catch {
    // 提示通道失败不阻塞关窗逻辑。
  }
}

/** 复制整份日志文本；返回是否成功（测试可直接调用）。 */
export function solveLogText(record) {
  if (record === null || typeof record !== 'object' || !Array.isArray(record.logs)) return ''
  return record.logs
    .map((entry) => `${formatLogClock(entry.at)} ${String(entry.level).toUpperCase()} ${entry.scope} ${entry.message}`)
    .join('\n')
}

async function copyLogs(record, notify, doc) {
  const text = solveLogText(record)
  try {
    const clipboard = globalThis.navigator?.clipboard
    if (clipboard !== undefined && typeof clipboard.writeText === 'function') {
      await clipboard.writeText(text)
    } else {
      // 没有 Clipboard API（旧浏览器/非安全上下文）：用临时 textarea 兜底。
      const area = doc.createElement('textarea')
      area.value = text
      doc.body.append(area)
      area.select?.()
      doc.execCommand?.('copy')
      area.remove()
    }
    notifySafely(notify, t('workbench.solve.dialog.copy-done', { count: record.logs.length }), 'info')
  } catch (error) {
    notifySafely(
      notify,
      t('workbench.solve.dialog.copy-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
  }
}

/* ─────────────── 求解会话（命令层用这个） ─────────────── */

/**
 * 开一次求解会话：建记录 → 打开模态 → 返回"追加日志 / 完成 / 失败"控制器。
 *
 * @param {object} api
 * @param {object} options 见 {@link openSolveDialog}
 * @returns {{ record: object, appendLog: Function, finish: Function, fail: Function,
 *   close: Function, dialog: object|undefined }}
 */
export function createSolveSession(api, options = {}) {
  const dialog = openSolveDialog(api, options)
  // 没有 openDialog 的宿主也要推进缓存：**新起一条记录**，绝不能复用上一次的
  // `lastRecord`（那会把上一次的日志/结论套到这次请求上）。
  const record = dialog?.record ?? createSolveRecord(options)
  lastRecord = record
  return {
    record,
    appendLog(entry) {
      if (dialog !== undefined) dialog.appendLog(entry)
      else appendSolveLog(record, entry)
    },
    finish(outcome = {}) {
      if (dialog !== undefined) return dialog.finish(outcome)
      finishSolveRecord(record, outcome)
      return record
    },
    fail(message, outcome = {}) {
      if (dialog !== undefined) return dialog.fail(message, outcome)
      failSolveRecord(record, message, outcome)
      return record
    },
    close() {
      dialog?.close()
    },
    dialog,
  }
}

/**
 * 重开最近一次求解日志（功能区胶囊点击）。
 *
 * @returns {boolean} 是否真的打开了（没有缓存 / 宿主没有 openDialog 时 false）
 */
export function reopenSolveDialog(api, options = {}) {
  if (lastRecord === null) return false
  if (activeMount !== null) {
    // 已经开着：平台会聚焦；直接返回"已打开"。
    return true
  }
  const dialog = openSolveDialog(api, { ...options, record: lastRecord })
  return dialog !== undefined
}
