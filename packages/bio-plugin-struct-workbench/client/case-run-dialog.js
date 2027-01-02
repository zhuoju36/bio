/**
 * 「选择要运行的工况」对话框（参考 SAP2000 的 *Set Analysis Cases to Run*）。
 *
 * 普通分析的**统一入口**（分析 Ribbon「运行分析」与 F5 都先打开本窗口）：
 * 表格列出当前文档的全部工况、类型和最近一次运行状态，工具栏提供
 * **全选 / 全不选 / 反选** 批量选择按钮，用户勾选后一次批量提交。
 * 施工阶段与未实现类型**可见但禁用**——施工阶段必须用专门的「逐阶段求解」。
 * 三个批量按钮只作用于可运行行，绝不勾上禁用工况。
 *
 * 返回 `Promise<string[] | undefined>`：确认后给出按文档顺序的工况名，取消 / 关闭
 * 返回 `undefined`。这里只负责收集选择；批量 `caseNames` 的组装与执行由
 * `analysis-commands.js` 负责。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { CASE_STATUS_BADGES } from './case-tree.js'
import { CASE_TYPE_LABELS, NOT_IMPLEMENTED_CASE_TYPES } from './case-dialog.js'
import { t } from './i18n.js'
import { createDialogKit } from './load-editor-dialog.js'

/** 对话框 id（宿主按它定位同一窗口，避免重复打开）。 */
export const RUN_CASES_DIALOG_ID = 'bio-workbench.run-cases'

/** `RunOptions.caseNames` 可直接交给普通求解的工况类型。 */
const RUNNABLE_CASE_TYPES = new Set([
  'linear-static',
  'nonlinear-static',
  'modal',
  'response-spectrum',
  'buckling',
  'time-history',
])

const NOT_IMPLEMENTED = new Set(NOT_IMPLEMENTED_CASE_TYPES)
const STYLED_DOCUMENTS = new WeakSet()

/** 缺省类型：旧文档没写 `type` 时按线性静力处理（与派生的默认口径一致）。 */
function caseTypeOf(loadCase) {
  return typeof loadCase?.type === 'string' && loadCase.type !== ''
    ? loadCase.type
    : 'linear-static'
}

function caseTypeLabelOf(type) {
  return CASE_TYPE_LABELS[type] ?? t('workbench.case-tree.unknown-type')
}

function caseStatusOf(run, name) {
  const statuses = run?.result?.statuses
  if (statuses === null || typeof statuses !== 'object' || Array.isArray(statuses)) {
    return 'not-run'
  }
  const status = statuses[name]
  return typeof status === 'string' && Object.hasOwn(CASE_STATUS_BADGES, status)
    ? status
    : 'not-run'
}

function disabledReasonOf(type) {
  if (type === 'staged-construction') return t('workbench.run-cases.disabled-staged')
  if (NOT_IMPLEMENTED.has(type)) return t('workbench.run-cases.disabled-unimplemented')
  if (!RUNNABLE_CASE_TYPES.has(type)) return t('workbench.run-cases.disabled-unknown')
  return undefined
}

function ensureRunCasesStyles(api, doc) {
  if (doc === null || doc === undefined || STYLED_DOCUMENTS.has(doc)) return
  const inject = api?.injectStylesOnce ?? api?.shell?.injectStylesOnce
  if (typeof inject !== 'function') return
  try {
    inject('bio-workbench.run-cases-dialog', RUN_CASES_STYLES, { doc })
    STYLED_DOCUMENTS.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] 选择工况求解对话框样式注入失败', error)
  }
}

const RUN_CASES_STYLES = `
.bio-case-run-content {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: var(--bio-space-3);
}

.bio-case-run-lead {
  margin: 0;
  color: var(--bio-text-dim);
  font-size: var(--bio-font-sm);
  line-height: 1.5;
}

.bio-case-run-toolbar {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
}

.bio-case-run-count {
  margin-left: auto;
  color: var(--bio-text-dim);
  font-size: var(--bio-font-sm);
}

.bio-case-run-scroll {
  max-height: 300px;
  overflow: auto;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
}

.bio-case-run-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--bio-font-sm);
}

.bio-case-run-table th,
.bio-case-run-table td {
  padding: var(--bio-space-1) var(--bio-space-2);
  border-bottom: 1px solid var(--bio-line);
  text-align: left;
  vertical-align: middle;
}

.bio-case-run-table th {
  color: var(--bio-text-dim);
  font-weight: var(--bio-weight-medium, 500);
}

.bio-case-run-table tr:last-child td {
  border-bottom: none;
}

.bio-case-run-row--disabled {
  color: var(--bio-muted);
}

.bio-case-run-cell-check {
  width: 2rem;
  /* 复选框是 inline-flex，勾选后 ::after 勾形会改变其基线。表格单元格按基线
     排版时，未勾选/勾选会得到不同行高；归零行高并按中线对齐，固定 16px 控件
     就不会撑高行。 */
  line-height: 0;
}

.bio-case-run-cell-check .bio-ui-checkbox {
  vertical-align: middle;
}

.bio-case-run-checkbox {
  min-width: 0;
}

.bio-case-run-status[data-status='finished'] {
  color: var(--bio-ok);
}

.bio-case-run-status[data-status='not-finished'] {
  color: var(--bio-error);
}

.bio-case-run-status[data-status='could-not-start'] {
  color: var(--bio-warn);
}

.bio-case-run-disabled {
  margin: 0;
  color: var(--bio-warn);
  font-size: var(--bio-font-sm);
  line-height: 1.5;
}
`

/**
 * 打开“选择工况求解”对话框，等用户确认。
 *
 * 宿主没有对话框能力时**抛错**（调用方负责提示），不退回 `window.confirm`；
 * 用户取消 / 标题栏关闭 / Esc 一律返回 `undefined`。
 *
 * @param {object} api 客户端插件 facade
 * @param {{ document?: object, run?: object }} [options]
 * @returns {Promise<string[] | undefined>}
 */
export function openCaseRunDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error(t('workbench.run-cases.dialog-unavailable'))
  }
  const document = options.document
  const rawCases = Array.isArray(document?.loadCases) ? document.loadCases : []
  const rows = rawCases
    .filter((loadCase) => loadCase !== null && typeof loadCase === 'object')
    .map((loadCase, index) => {
      const name = typeof loadCase.name === 'string' ? loadCase.name : ''
      const type = caseTypeOf(loadCase)
      const disabledReason = name === '' ? t('workbench.run-cases.disabled-unknown') : disabledReasonOf(type)
      const runnable = disabledReason === undefined
      return {
        index,
        name,
        type,
        runnable,
        disabledReason,
        // 默认全部可选工况都勾上，与“求解 = 全部”的原习惯至少覆盖同一批工况。
        checked: runnable,
        box: null,
      }
    })
  if (rows.length === 0) {
    throw new Error(t('workbench.run-cases.no-cases'))
  }

  let resolveDone
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  let settled = false
  let handle = null
  const finish = (caseNames) => {
    if (settled) return
    settled = true
    try {
      handle?.close?.()
    } catch {
      // 关窗失败不影响选择结果。
    }
    resolveDone(caseNames)
  }

  handle = openWorkbenchDialog(api, {
    id: RUN_CASES_DIALOG_ID,
    title: t('workbench.run-cases.title'),
    size: 'wide',
    height: 520,
    modal: false,
    // Esc / 标题栏 ✕ / 取消按钮都走 close；没有点确认一律按取消。
    onClose: () => finish(undefined),
  })
  const doc = handle?.body?.ownerDocument ?? globalThis.document
  if (handle === null || handle === undefined || doc === null || doc === undefined) {
    finish(undefined)
    return done
  }
  ensureRunCasesStyles(api, doc)

  const kit = createDialogKit(api, doc)
  const content = kit.element('div', 'bio-case-run-content')
  handle.body.append(content)
  content.append(kit.note('bio-case-run-lead', t('workbench.run-cases.lead')))

  const toolbar = kit.element('div', 'bio-case-run-toolbar')
  const selectAll = kit.button({
    label: t('workbench.run-cases.select-all'),
    className: 'bio-case-run-select-all',
    size: 'sm',
    variant: 'secondary',
    onClick: () => setAll(true),
  })
  const clear = kit.button({
    label: t('workbench.run-cases.clear'),
    className: 'bio-case-run-clear',
    size: 'sm',
    variant: 'secondary',
    onClick: () => setAll(false),
  })
  const invert = kit.button({
    label: t('workbench.run-cases.invert'),
    className: 'bio-case-run-invert',
    size: 'sm',
    variant: 'secondary',
    onClick: () => invertSelection(),
  })
  const count = kit.element('span', 'bio-case-run-count')
  toolbar.append(selectAll.element, clear.element, invert.element, count)
  content.append(toolbar)

  const scroll = kit.element('div', 'bio-case-run-scroll')
  const table = kit.element('table', 'bio-case-run-table')
  const head = kit.element('thead')
  const headRow = kit.element('tr')
  for (const label of [
    '',
    t('workbench.case'),
    t('workbench.type'),
    t('workbench.status'),
  ]) {
    headRow.append(kit.element('th', undefined, label))
  }
  head.append(headRow)
  table.append(head)
  const body = kit.element('tbody')
  const runnableRows = rows.filter((row) => row.runnable)

  for (const row of rows) {
    const tr = kit.element(
      'tr',
      row.runnable ? 'bio-case-run-row' : 'bio-case-run-row bio-case-run-row--disabled',
    )
    if (row.disabledReason !== undefined) tr.title = row.disabledReason
    const checkCell = kit.element('td', 'bio-case-run-cell-check')
    const box = kit.checkbox({
      checked: row.checked,
      disabled: !row.runnable,
      className: 'bio-case-run-checkbox',
      onChange: (checked) => {
        row.checked = checked === true
        sync()
      },
    })
    box.native.dataset.caseName = row.name
    box.native.dataset.caseIndex = String(row.index)
    box.native.setAttribute('aria-label', row.name)
    if (row.disabledReason !== undefined) box.native.title = row.disabledReason
    // 原生 checkbox 在“没设过 disabled”时属性是 undefined；显式写 false
    // 才能与真实 DOM 的 `disabled=false` 一致，也避免旧宿主复用节点残留状态。
    box.setDisabled(!row.runnable)
    row.box = box
    checkCell.append(box.element)

    const nameCell = kit.element('td', undefined, row.name)
    if (row.disabledReason !== undefined) nameCell.title = row.disabledReason
    const typeCell = kit.element('td', undefined, caseTypeLabelOf(row.type))
    const status = caseStatusOf(options.run, row.name)
    const badge = CASE_STATUS_BADGES[status] ?? CASE_STATUS_BADGES['not-run']
    const statusCell = kit.element('td', 'bio-case-run-status', badge.label)
    statusCell.dataset.status = status
    tr.append(checkCell, nameCell, typeCell, statusCell)
    body.append(tr)
  }
  table.append(body)
  scroll.append(table)
  content.append(scroll)

  if (runnableRows.length < rows.length) {
    content.append(
      kit.note('bio-case-run-disabled', t('workbench.run-cases.disabled-note'), 'warn'),
    )
  }

  const selectedNames = () =>
    rows.filter((row) => row.runnable && row.checked).map((row) => row.name)

  const footer = kit.element('div', 'bio-dialog-footer-actions')
  const cancel = kit.button({
    label: t('dialog.cancel'),
    className: 'bio-case-run-cancel',
    size: 'sm',
    variant: 'secondary',
    onClick: () => finish(undefined),
  })
  const confirm = kit.button({
    label: t('workbench.run-cases.confirm'),
    className: 'bio-case-run-confirm',
    size: 'sm',
    variant: 'primary',
    onClick: () => {
      const names = selectedNames()
      if (names.length === 0) {
        // 按钮在 0 项时已禁用；仍兜底脚本绕过 `disabled` 的情况，不关闭窗口。
        sync()
        return
      }
      finish(names)
    },
  })
  footer.append(cancel.element, confirm.element)
  handle.footer.append(footer)

  function setAll(checked) {
    for (const row of runnableRows) {
      row.checked = checked
      row.box?.setChecked(checked)
    }
    sync()
  }

  function invertSelection() {
    for (const row of runnableRows) {
      const next = row.checked !== true
      row.checked = next
      row.box?.setChecked(next)
    }
    sync()
  }

  function sync() {
    count.textContent = t('workbench.run-cases.selected-count', {
      selected: selectedNames().length,
      total: runnableRows.length,
    })
    confirm.setDisabled(selectedNames().length === 0)
  }

  sync()
  if (selectedNames().length === 0) cancel.focus()
  else confirm.focus()

  return done
}
