/**
 * 求解模态对话框（P93）：**实时日志 + 求解期间禁止模型操作**。
 *
 * SAP2000 的「Run Analysis」在求解时弹一个模态窗口，日志逐行滚，关闭按钮
 * 在算完前不可用。本文件就是那个窗口的客户端实现：
 *
 *  - **模态**：走平台 `api.openDialogShell({ modal: true })`，复用它的遮罩与焦点
 *    陷阱；求解中 `onBeforeClose` 永远返回 false（Esc / 标题栏 ✕ 都关不掉），
 *    关闭按钮被显式禁用。**P9 起有「取消求解」按钮**：宿主提供
 *    `source.runStream` + `source.cancelSolve` 时出现，点它调服务端
 *    `POST /api/solve/cancel`（服务端 terminate worker）；流里返回
 *    `{type:'cancelled'}` 后记录进入 `cancelled`、按钮复位、界面解除阻塞。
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

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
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

/**
 * 求解对话框样式（P2b）。
 *
 * 全部走 `--bio-*` token（与 bio-ui 原语同一套），经宿主 `api.injectStylesOnce`
 * 注入：客户端插件是服务端原样下发的浏览器模块，不能 import bio-ui，也不能
 * 新增 `.css` 文件。没有 `injectStylesOnce` 的旧宿主只失去观感，行为不变。
 *
 * 类名用 `bio-solve-*` 命名空间，元素选择器只出现在 `.bio-solve-*` 之内，
 * 不改宿主的全局按钮/日志样式。
 */
export const SOLVE_STYLES = `
.bio-solve-dialog {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
  padding: var(--bio-space-3) 14px;
  gap: 10px;
}

.bio-solve-subtitle {
  margin: 0 2px;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}

.bio-solve-summary {
  padding: 10px var(--bio-space-3);
  border-radius: var(--bio-radius-sm);
  border: 1px solid var(--bio-line);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-md) / 1.5 system-ui, sans-serif;
}

.bio-solve-summary.is-ok { border-color: var(--bio-ok); }
.bio-solve-summary.is-warn { border-color: var(--bio-warn); }
.bio-solve-summary.is-error {
  border-color: var(--bio-error);
  color: var(--bio-error-text);
}
.bio-solve-summary.is-info { border-color: var(--bio-line); }

.bio-solve-summary-head {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  min-width: 0;
}

.bio-solve-summary-title {
  font-weight: 600;
}

.bio-solve-summary-detail {
  margin-top: var(--bio-space-1);
  color: inherit;
  opacity: 0.9;
  white-space: pre-wrap;
}

.bio-solve-progress {
  width: 100%;
  height: 6px;
  margin-top: var(--bio-space-1);
  accent-color: var(--bio-accent);
}

.bio-solve-progress[hidden],
.bio-solve-log-hint[hidden] { display: none; }

.bio-solve-log-hint {
  margin: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}

.bio-solve-log {
  flex: 1 1 auto;
  min-height: 120px;
  overflow: auto;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  padding: var(--bio-space-1) var(--bio-space-2);
  font: var(--bio-font-sm) / 1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--bio-text);
}

.bio-solve-log-row {
  display: grid;
  grid-template-columns: 64px 42px minmax(70px, 140px) 1fr;
  gap: var(--bio-space-1);
  white-space: pre-wrap;
  word-break: break-word;
}

.bio-solve-log-row.is-warn { color: var(--bio-warn); }
.bio-solve-log-row.is-error { color: var(--bio-error-text); }
.bio-solve-log-scope { overflow: hidden; text-overflow: ellipsis; }

.bio-solve-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--bio-space-2);
  flex-wrap: wrap;
}

/* 原语按钮自己带 display:inline-flex，会盖过 UA 的 [hidden]；这里显式收起
   "查看结果/查看问题/取消求解"这类按状态显隐的按钮。 */
.bio-solve-actions .bio-ui-btn[hidden] { display: none; }
.bio-solve-actions .bio-solve-button[hidden] { display: none; }

/* 旧宿主没有 api.ui 时的按钮兜底：token 与 .bio-ui-btn--sm 对齐。 */
.bio-solve-button {
  box-sizing: border-box;
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-3);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-sm);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}

.bio-solve-button:hover:not(:disabled) {
  border-color: var(--bio-line-hover);
  background: var(--bio-row);
}

.bio-solve-button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

.bio-solve-button:disabled { opacity: 0.45; cursor: not-allowed; }

.bio-solve-button.is-primary {
  border-color: var(--bio-accent-dim);
  background: var(--bio-accent);
  color: var(--bio-on-accent);
  font-weight: 600;
}

.bio-solve-button.is-primary:hover:not(:disabled) {
  border-color: var(--bio-accent);
  background: var(--bio-accent);
  filter: brightness(1.08);
}

/* 状态 chip 的旧宿主兜底（有 api.ui 时用原语 StatusChip）。 */
/* 胶囊例外：状态 chip 是胶囊形，保留 999px。 */
.bio-solve-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--bio-space-1);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: 999px;
  background: var(--bio-chip-bg);
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
  line-height: 18px;
  white-space: nowrap;
}

.bio-solve-chip.is-ok { border-color: var(--bio-ok); color: var(--bio-ok); }
.bio-solve-chip.is-warn { border-color: var(--bio-warn); color: var(--bio-warn); }
.bio-solve-chip.is-error { border-color: var(--bio-error); color: var(--bio-error-text); }
.bio-solve-chip.is-info { border-color: var(--bio-accent-dim); color: var(--bio-accent-text); }
`

const styledDocuments = new WeakSet()

/** 懒注入求解对话框样式；旧宿主没有注入器时跳过（只影响观感）。 */
function ensureSolveStyles(api, doc) {
  if (doc === null || doc === undefined || styledDocuments.has(doc)) return
  const inject = api?.injectStylesOnce
  if (typeof inject !== 'function') return
  try {
    inject('bio-workbench.solve-dialog', SOLVE_STYLES, { doc })
    styledDocuments.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] 求解对话框样式注入失败', error)
  }
}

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
    /** 服务端首行 `{type:'start', solveId}` 给出的 id（取消用）；还没拿到为 null。 */
    solveId: null,
    /** 是否已经点过取消（按钮随后禁用，避免重复 POST）。 */
    cancelRequested: false,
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

/**
 * 求解**已取消**：用户主动停止，不是失败。
 *
 * 与 {@link failSolveRecord} 的区别是语义而不是文案：`error` 保持 `null`，
 * 错误计数不加 1（没有发生错误），摘要与状态胶囊显示"已取消/已停止"，
 * 界面解除阻塞。取消之后服务端没有产生任何结果，所以也不该出现"查看结果"。
 */
export function cancelSolveRecord(record, options = {}) {
  if (record === null || typeof record !== 'object') return record
  record.phase = 'cancelled'
  record.finishedAt = Date.now()
  record.elapsedMs =
    typeof options.elapsedMs === 'number' && Number.isFinite(options.elapsedMs)
      ? options.elapsedMs
      : record.finishedAt - record.startedAt
  record.error = null
  record.cancelRequested = true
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
  if (record.phase === 'cancelled') {
    return {
      phase: 'cancelled',
      // 取消是用户意图，用 warn（"停下来了"）而不是 error（"出错了"）。
      tone: 'warn',
      label: t('workbench.solve.dialog.cancelled'),
      detail:
        elapsed === ''
          ? t('workbench.solve.dialog.cancelled-hint')
          : t('workbench.solve.dialog.cancelled-detail', { time: elapsed }),
      showResults: false,
      showIssues: false,
    }
  }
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
  if ((event.ctrlKey === true || event.metaKey === true) && (key === 'z' || key === 'Z' || key === 'y' || key === 'Y' || key === 's' || key === 'S' || key === 'o' || key === 'O')) {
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
 * 动作按钮适配器：有 `api.ui.Button` 时用原语，否则退回原生 `<button>`。
 *
 * 两条路径的**行为契约一致**：`setDisabled` 同时改原生属性与原语内部状态，
 * `setHidden` 只控制显隐（原语没有 hidden 入参，但根节点就是 `<button>`），
 * `destroy` 解绑监听并释放原语样式引用。旧宿主（没有 `api.ui`）里仍然是
 * P93 的按钮外观，只把样式换成 token 类。
 */
function createActionButton(api, doc, label, options = {}) {
  const { primary = false, role = '', onClick } = options
  const ui = api?.ui
  if (ui !== null && typeof ui === 'object' && typeof ui.Button === 'function') {
    try {
      const handle = ui.Button({
        label,
        size: 'sm',
        variant: primary ? 'primary' : 'secondary',
        className: role === '' ? 'bio-solve-action' : `bio-solve-action bio-solve-${role}`,
        ...(typeof onClick === 'function' ? { onClick } : {}),
      }, { doc })
      if (role !== '') handle.element.dataset.solveAction = role
      return {
        element: handle.element,
        primitive: true,
        setDisabled(disabled) {
          handle.update({ disabled: disabled === true })
        },
        setHidden(hidden) {
          handle.element.hidden = hidden === true
        },
        setTitle(title) {
          handle.update({ title })
        },
        destroy() {
          handle.destroy?.()
        },
      }
    } catch (error) {
      console.warn('[bio-workbench-client] 求解按钮原语创建失败，退回原生按钮', error)
    }
  }
  const button = doc.createElement('button')
  button.type = 'button'
  button.className =
    `bio-solve-button bio-solve-action${role === '' ? '' : ` bio-solve-${role}`}` +
    (primary ? ' is-primary' : '')
  button.textContent = label
  if (role !== '') button.dataset.solveAction = role
  if (typeof onClick === 'function') button.addEventListener('click', onClick)
  return {
    element: button,
    primitive: false,
    setDisabled(disabled) {
      button.disabled = disabled === true
    },
    setHidden(hidden) {
      button.hidden = hidden === true
    },
    setTitle(title) {
      button.title = title ?? ''
    },
    destroy() {
      if (typeof onClick === 'function') button.removeEventListener?.('click', onClick)
      button.remove?.()
    },
  }
}

/**
 * 状态 chip 适配器：有原语 `StatusChip` 用它，否则原生 `<span>` + token 类。
 *
 * 求解状态（求解中 / 完成 / 警告 / 失败）是用户最先看的一行，P93 原来把
 * 阶段标题直接写成一行文字；P2b 把它变成显式状态 chip，颜色由 `solveSummary`
 * 的 tone 决定（纯函数已经定好五态，不在 DOM 层另造映射）。
 */
function createStatusChip(api, doc) {
  const ui = api?.ui
  if (ui !== null && typeof ui === 'object' && typeof ui.StatusChip === 'function') {
    try {
      const handle = ui.StatusChip(
        { text: '', tone: 'info', className: 'bio-solve-status' },
        { doc },
      )
      handle.element.dataset.role = 'solve-status'
      return {
        element: handle.element,
        primitive: true,
        update(text, tone) {
          handle.update({ text, tone })
        },
        destroy() {
          handle.destroy?.()
        },
      }
    } catch (error) {
      console.warn('[bio-workbench-client] 求解状态原语创建失败，退回原生 chip', error)
    }
  }
  const element = doc.createElement('span')
  element.className = 'bio-solve-chip bio-solve-status is-info'
  element.dataset.role = 'solve-status'
  return {
    element,
    primitive: false,
    update(text, tone) {
      element.textContent = text
      element.className = `bio-solve-chip bio-solve-status is-${tone}`
    },
    destroy() {
      element.remove?.()
    },
  }
}

/**
 * 打开求解对话框（新一次求解，或重开最近一次）。
 *
 * @param {object} api 客户端插件 facade（需要 `openDialog`；可选 `ui` / `injectStylesOnce`）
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
  if (!canOpenDialog(api)) {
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
    handle = openWorkbenchDialog(api, {
      id: SOLVE_DIALOG_ID,
      title: record.projectName === ''
        ? t('workbench.solve.dialog.title-unnamed')
        : t('workbench.solve.dialog.title', { name: record.projectName }),
      size: 'wide',
      height: 560,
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
  ensureSolveStyles(api, doc)
  const content = doc.createElement('div')
  content.className = 'bio-solve-dialog'
  handle.body.append(content)

  // 副标题：求解器 / 工况数 / 开始时间。求解器在请求返回前未知，渲染时写
  // 「待定」，完成后用返回的 solverId 更新（不伪造求解器名）。
  const subtitle = doc.createElement('div')
  subtitle.className = 'bio-solve-subtitle'
  content.append(subtitle)

  const summary = doc.createElement('div')
  summary.className = 'bio-solve-summary is-info'
  const summaryHead = doc.createElement('div')
  summaryHead.className = 'bio-solve-summary-head'
  const statusChip = createStatusChip(api, doc)
  summaryHead.append(statusChip.element)
  const detail = doc.createElement('div')
  detail.className = 'bio-solve-summary-detail'
  detail.hidden = true
  const progress = doc.createElement('progress')
  progress.className = 'bio-solve-progress'
  const logHint = doc.createElement('p')
  logHint.className = 'bio-solve-log-hint'
  logHint.hidden = true
  summary.append(summaryHead, detail, progress, logHint)
  content.append(summary)

  const list = doc.createElement('div')
  list.className = 'bio-solve-log'
  list.setAttribute?.('role', 'log')
  list.setAttribute?.('aria-live', 'polite')
  list.setAttribute?.('aria-label', t('workbench.solve.dialog.aria-log'))
  content.append(list)

  // P155：动作进平台页脚（sticky）。之前放在正文末尾：日志一长，按钮就被滚出
  // 视口——"求解中想取消"恰好是最需要按钮在眼前的时刻。
  const footer = doc.createElement('div')
  footer.className = 'bio-solve-actions bio-dialog-footer-actions'
  handle.footer.append(footer)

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
    if (record.phase !== 'solving') onClose()
  }
  const onIssues = () => {
    if (typeof options.onViewIssues === 'function') options.onViewIssues()
    if (record.phase !== 'solving') onClose()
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

  const copyAction = createActionButton(api, doc, t('workbench.solve.dialog.copy'), {
    role: 'copy',
    onClick: onCopy,
  })
  const issuesAction = createActionButton(api, doc, t('workbench.solve.dialog.view-issues'), {
    role: 'issues',
    onClick: onIssues,
  })
  const resultsAction = createActionButton(api, doc, t('workbench.solve.dialog.view-results'), {
    primary: true,
    role: 'results',
    onClick: onResults,
  })
  const closeAction = createActionButton(api, doc, t('workbench.solve.dialog.close'), {
    role: 'close',
    onClick: onClose,
  })
  /**
   * 取消按钮（P9）。
   *
   * 只有两条都满足才创建：有流式端点（首行才能给 solveId）且宿主提供了
   * `onCancel`。没有流能力时给一个"点了也不会停"的按钮比不给更糟——旧
   * `/api/solve` 是非流式的，服务端也没有 id 可取消。
   */
  const canCancel = record.streamed === true && typeof options.onCancel === 'function'
  let cancelling = false
  const onCancelClick = async () => {
    if (cancelling || record.phase !== 'solving') return
    if (typeof options.onCancel !== 'function') return
    cancelling = true
    // 先禁用并把状态写进日志：取消是异步的（要等服务端 terminate），
    // 用户需要看到"已经点了、正在停"，而不是按钮毫无反应。
    cancelAction.setDisabled(true)
    cancelAction.setTitle(t('workbench.solve.dialog.cancelling'))
    appendLog({
      at: new Date().toISOString(),
      level: 'info',
      scope: 'host',
      message: t('workbench.solve.dialog.cancelling'),
    })
    try {
      await options.onCancel({ solveId: record.solveId })
    } catch (error) {
      // 取消失败（worker 已经结束 / 网络错误）：**不解除阻塞**——流还没结束，
      // 结果仍可能到达。把原文写进日志并把按钮恢复，让用户重试或继续等。
      cancelling = false
      cancelAction.setDisabled(false)
      cancelAction.setTitle('')
      appendLog({
        at: new Date().toISOString(),
        level: 'error',
        scope: 'host',
        message: t('workbench.solve.dialog.cancel-failed', {
          message: error instanceof Error ? error.message : String(error),
        }),
      })
    }
  }
  const cancelAction = createActionButton(api, doc, t('workbench.solve.dialog.cancel'), {
    role: 'cancel',
    onClick: () => {
      void onCancelClick()
    },
  })
  cancelAction.setHidden(!canCancel)
  footer.append(
    cancelAction.element,
    copyAction.element,
    closeAction.element,
    issuesAction.element,
    resultsAction.element,
  )

  const resetStall = () => {
    lastLogAt = Date.now()
    stalled = false
    logHint.hidden = true
    if (stallTimer !== null) clearTimeout(stallTimer)
    if (disposed) return
    stallTimer = setTimeout(() => {
      if (disposed || record.phase !== 'solving') return
      // 超时不是"失败"：服务端可能仍在同步计算。只补一条可操作提示，
      // 不自动解锁（否则用户会重复发起第二次求解）。
      stalled = true
      logHint.textContent = t('workbench.solve.dialog.stall', { minutes: 5 })
      logHint.hidden = false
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
    copyAction.destroy()
    issuesAction.destroy()
    resultsAction.destroy()
    cancelAction.destroy()
    closeAction.destroy()
    statusChip.destroy()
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
    statusChip.update(summaryData.label, summaryData.tone)
    detail.textContent = summaryData.detail
    detail.hidden = summaryData.detail === ''
    progress.hidden = record.phase !== 'solving'
    logHint.hidden = !(stalled && record.phase === 'solving')

    resultsAction.setHidden(!summaryData.showResults)
    issuesAction.setHidden(!summaryData.showIssues)
    // 取消只在"正在求解且宿主支持取消"时出现；点过一次后保持显示但禁用
    //（用户能看到"正在取消"，而不是按钮凭空消失）。
    cancelAction.setHidden(!(canCancel && record.phase === 'solving'))
    if (record.phase === 'solving') {
      cancelAction.setDisabled(cancelling)
      if (!cancelling) cancelAction.setTitle('')
    }
    const canClose = record.phase !== 'solving'
    closeAction.setDisabled(!canClose)
    closeAction.setTitle(canClose ? '' : t('workbench.solve.dialog.close-disabled'))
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
    dom: {
      content,
      subtitle,
      summary,
      summaryHead,
      statusChip: statusChip.element,
      detail,
      progress,
      logHint,
      list,
      footer,
      copyButton: copyAction.element,
      resultsButton: resultsAction.element,
      issuesButton: issuesAction.element,
      cancelButton: cancelAction.element,
      closeButton: closeAction.element,
    },
    appendLog,
    render,
    /**
     * 记录服务端首行给的 solveId（取消按钮需要它）。
     *
     * 重开对话框时 record 里已有 solveId；这里只在首次流式开始调用一次。
     * 传入非法值时保持 `null`（没有 id 就取消不了，界面按钮不出现）。
     */
    setSolveId(solveId) {
      if (typeof solveId !== 'string' || solveId === '') return false
      record.solveId = solveId
      render()
      return true
    },
    /** 程序化取消（测试 / 快捷键用）；没有 onCancel 或不在求解中时返回 false。 */
    cancel() {
      if (!canCancel || record.phase !== 'solving' || cancelling) return false
      void onCancelClick()
      return true
    },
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
    /**
     * 服务端**已确认**取消（流里收到 `{type:'cancelled'}`）后收尾。
     *
     * 与 `fail()` 的区别：不写 error 级别、不加错误计数、不显示"查看问题"。
     * 日志补一条"已取消"，让用户看到"停了"而不是"对话框卡住了"。
     */
    cancelled(outcome = {}) {
      const wasSolving = record.phase === 'solving'
      cancelSolveRecord(record, outcome)
      if (wasSolving) {
        appendLog({
          at: new Date().toISOString(),
          level: 'info',
          scope: 'run',
          message: t('workbench.solve.dialog.cancelled'),
        })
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
 * 开一次求解会话：建记录 → 打开模态 → 返回"追加日志 / 完成 / 失败 / 已取消"控制器。
 *
 * @param {object} api
 * @param {object} options 见 {@link openSolveDialog}
 * @returns {{ record: object, appendLog: Function, finish: Function, fail: Function,
 *   cancelled: Function, setSolveId: Function, close: Function, dialog: object|undefined }}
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
    /** 流里收到 `{type:'cancelled'}` 后调用：记录进入 cancelled，界面解除阻塞。 */
    cancelled(outcome = {}) {
      if (dialog !== undefined) return dialog.cancelled(outcome)
      cancelSolveRecord(record, outcome)
      return record
    },
    /** 流首行给了 solveId 时调用（取消按钮需要它）。 */
    setSolveId(solveId) {
      return dialog !== undefined ? dialog.setSolveId(solveId) : false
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
