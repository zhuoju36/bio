/**
 * 「解锁模型」的**确认对话框**：有结果时先让用户确认"结果会被删除"。
 *
 * ## 为什么非模态，而不是 window.confirm
 *
 * 平台已有一套非模态对话框（`api.openDialog`，见 `bio-ui/src/dialog.ts`），
 * 工作台其它破坏性确认（另存为阻断）也走它。`window.confirm` 在自动化/嵌入式
 * 宿主里可能被禁用，而且会阻塞整个渲染线程；对话框还能把**具体删什么**列清楚，
 * 这是 `confirm` 做不到的。
 *
 * ## 为什么默认按钮是「取消」
 *
 * 这是不可撤销的破坏性动作。Esc / 关闭 / 误点都必须落在"不删"那一侧：只有明确
 * 点「解锁并删除结果」才删除。对话框按钮顺序也按"取消在前、确认在后"，
 * `openDialog` 的初始焦点会落到第一个可聚焦元素（取消）。
 *
 * ## 文案里必须有的三件事
 *
 *  1. 到底删几条、哪几条（最多列 5 条，其余说"另有 N 条"）；
 *  2. 模态 / 屈曲 / 时程若有也逐项说明——它们不是工况，用户光看工况数会以为
 *     "只删了静力结果"；
 *  3. 「解锁会删除当前全部求解结果，且不可撤销」。
 *
 * 本文件保持纯逻辑 + 最少 DOM（与 `file-commands.js` 的确认框同一写法），
 * Node 测试用 `dom-stub.js` 的替身文档即可驱动。
 */

import { t } from './i18n.js'

/** 对话框 id：同一窗口只开一个（`openDialog` 的契约）。 */
export const UNLOCK_DIALOG_ID = 'struct.model.unlock-confirm'

/** body 里列出的工况名上限；再多就用"另有 N 条"收尾。 */
export const UNLOCK_CASE_NAME_LIMIT = 5

/**
 * 从一份 run 里读出"将删除什么"（纯函数，畸形输入不抛异常）。
 *
 * @param {unknown} run `AnalysisRun` / 快照里的 run
 * @param {{limit?: number}} [options]
 * @returns {{
 *   caseNames: string[],
 *   shownCases: string[],
 *   hiddenCaseCount: number,
 *   modalModeCount: number,
 *   hasModal: boolean,
 *   bucklingFactorCount: number,
 *   hasBuckling: boolean,
 *   timeHistoryNames: string[],
 *   hasAny: boolean,
 * }}
 */
export function describeResultSet(run, options = {}) {
  const limit = Number.isInteger(options.limit) && options.limit > 0
    ? options.limit
    : UNLOCK_CASE_NAME_LIMIT
  const result = run !== null && typeof run === 'object' ? run.result : null
  const record = result !== null && typeof result === 'object' ? result : {}
  const caseNames = Object.keys(isRecord(record.cases) ? record.cases : {})
  const timeHistoryNames = Object.keys(
    isRecord(record.timeHistories) ? record.timeHistories : {},
  )
  const hasModal = isRecord(record.modal)
  const hasBuckling = isRecord(record.buckling)
  return {
    caseNames,
    shownCases: caseNames.slice(0, limit),
    hiddenCaseCount: Math.max(0, caseNames.length - limit),
    modalModeCount: countOfAny(record.modal, ['frequencies', 'eigenvalues', 'modes']),
    hasModal,
    bucklingFactorCount: countOfAny(record.buckling, ['factors']),
    hasBuckling,
    timeHistoryNames,
    hasAny:
      caseNames.length > 0 || hasModal || hasBuckling || timeHistoryNames.length > 0,
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function arrayLength(value) {
  return Array.isArray(value) ? value.length : 0
}

/** 同一份整体结果里的几个数组长度可能不同（缺字段）；取最大值作为"阶数"的上界。 */
function countOfAny(container, keys) {
  if (!isRecord(container)) return 0
  let count = 0
  for (const key of keys) {
    const length = arrayLength(container[key])
    if (length > count) count = length
  }
  return count
}

/**
 * 对话框正文的文本行（不含按钮）。纯函数，便于测试文案而不是 DOM。
 *
 * @param {ReturnType<typeof describeResultSet>} description
 * @returns {{ lead: string, lines: string[], warning: string }}
 */
export function unlockDialogText(description) {
  const lines = []
  if (description.caseNames.length > 0) {
    const names = description.shownCases.join('、')
    lines.push(
      description.hiddenCaseCount > 0
        ? t('workbench.lock.unlock-cases-more', {
            count: description.caseNames.length,
            names,
            hidden: description.hiddenCaseCount,
          })
        : t('workbench.lock.unlock-cases', {
            count: description.caseNames.length,
            names,
          }),
    )
  }
  if (description.hasModal) {
    lines.push(
      description.modalModeCount > 0
        ? t('workbench.lock.unlock-modal', { count: description.modalModeCount })
        : t('workbench.lock.unlock-modal-unknown'),
    )
  }
  if (description.hasBuckling) {
    lines.push(
      description.bucklingFactorCount > 0
        ? t('workbench.lock.unlock-buckling', { count: description.bucklingFactorCount })
        : t('workbench.lock.unlock-buckling-unknown'),
    )
  }
  if (description.timeHistoryNames.length > 0) {
    const shown = description.timeHistoryNames.slice(0, UNLOCK_CASE_NAME_LIMIT)
    lines.push(
      t('workbench.lock.unlock-time-history', {
        count: description.timeHistoryNames.length,
        names: shown.join('、'),
      }),
    )
  }
  return {
    lead: t('workbench.lock.unlock-lead'),
    lines,
    warning: t('workbench.lock.unlock-warning'),
  }
}

/**
 * 打开确认框并等用户选择。
 *
 * 三种结局都会 settle 一次：点「取消」/ 关窗 / Esc → `confirmed: false`；
 * 点「解锁并删除结果」→ `confirmed: true`。宿主没有 `openDialog` 时返回
 * `available: false`——调用方**不能**退回 `window.confirm`（任务边界：解锁删
 * 结果必须走平台确认框；没有就保持锁定并说明原因）。
 *
 * @param {object} api 客户端插件 facade
 * @param {unknown} run 当前结果（用于列出将要删除的内容）
 * @returns {Promise<{ available: boolean, confirmed: boolean, error?: unknown }>}
 */
export function openUnlockDialog(api, run) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    return Promise.resolve({ available: false, confirmed: false })
  }
  const description = describeResultSet(run)
  const text = unlockDialogText(description)

  let resolveDone
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  let settled = false
  let handle = null

  const finish = (confirmed) => {
    if (settled) return
    settled = true
    try {
      handle?.close?.()
    } catch {
      // 关窗失败不影响结论：按钮已经表过态。
    }
    resolveDone(confirmed)
  }

  try {
    handle = api.openDialog({
      id: UNLOCK_DIALOG_ID,
      title: t('workbench.lock.unlock'),
      width: 520,
      height: 340,
      modal: false,
      // Esc / 标题栏 ✕ / 取消按钮都走 close；只要没点确认，一律按"取消"。
      onClose: () => finish(false),
    })
  } catch (error) {
    return Promise.resolve({ available: false, confirmed: false, error })
  }

  const doc = handle?.body?.ownerDocument ?? globalThis.document
  if (handle === null || handle === undefined || doc === null || doc === undefined) {
    finish(false)
    return done.then((confirmed) => ({ available: true, confirmed }))
  }

  // `.bio-dialog-body` 是**横向** flex 容器（平台给"左列表 + 右表单"用的），
  // 这里只有一个内容块，自己再包一层纵向容器，否则说明、列表、按钮会排成一行。
  const content = doc.createElement('div')
  content.className = 'bio-unlock-content'
  content.style.cssText =
    'flex:1 1 auto;display:flex;flex-direction:column;min-width:0;' +
    'box-sizing:border-box;padding:12px 14px'
  handle.body.append(content)
  content.append(noteParagraph(doc, text.lead))
  if (text.lines.length > 0) {
    const list = doc.createElement('ul')
    list.style.cssText =
      'margin:0 0 10px 18px;padding:0;color:#c7d5e2;font:12px/1.6 system-ui,sans-serif'
    for (const line of text.lines) {
      const item = doc.createElement('li')
      item.textContent = line
      list.append(item)
    }
    content.append(list)
  }
  content.append(warningParagraph(doc, text.warning))

  const actions = actionRow(doc)
  // 取消在前：openDialog 会把初始焦点给正文第一个可聚焦元素，即"取消"。
  const cancel = dialogButton(doc, t('dialog.cancel'), { className: 'bio-unlock-cancel' })
  const confirm = dialogButton(doc, t('workbench.lock.unlock-confirm'), {
    primary: true,
    className: 'bio-unlock-confirm',
  })
  cancel.addEventListener('click', () => finish(false))
  confirm.addEventListener('click', () => finish(true))
  actions.append(cancel, confirm)
  content.append(actions)

  return done.then((confirmed) => ({ available: true, confirmed }))
}

/* ─────────────────────────── 对话框小部件 ─────────────────────────── */

function noteParagraph(doc, text) {
  const note = doc.createElement('p')
  note.style.cssText = 'margin:0 0 8px;color:#9fb3c6;font:12px/1.6 system-ui,sans-serif'
  note.textContent = text
  return note
}

/** 破坏性提示用告警色（与面板的 ALERT_STYLE 同一取舍：可读优先）。 */
function warningParagraph(doc, text) {
  const warning = doc.createElement('p')
  warning.className = 'bio-unlock-warning'
  warning.style.cssText =
    'margin:0 0 10px;color:#e8b04b;font:12px/1.6 system-ui,sans-serif'
  warning.textContent = text
  return warning
}

function actionRow(doc) {
  const row = doc.createElement('div')
  row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:auto'
  return row
}

function dialogButton(doc, label, { primary = false, className = '' } = {}) {
  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = label
  if (className !== '') button.className = className
  if (primary) button.className = `${button.className} is-primary`.trim()
  button.style.cssText =
    'height:26px;padding:0 14px;border:1px solid #1d4a63;border-radius:4px;' +
    (primary ? 'background:#17384a;color:#d8e2ec;' : 'background:#111a22;color:#c7d5e2;') +
    'font:12px system-ui,sans-serif;cursor:pointer'
  return button
}
