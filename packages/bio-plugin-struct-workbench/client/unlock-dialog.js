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

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { createDialogKit } from './load-editor-dialog.js'
import { isEnvelopeEntry, isRecord, isResponseSpectrumEntry } from './result-outcomes.js'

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
 *   spectrumNames: string[],
 *   envelopeNames: string[],
 *   hasAny: boolean,
 * }}
 */
export function describeResultSet(run, options = {}) {
  const limit = Number.isInteger(options.limit) && options.limit > 0
    ? options.limit
    : UNLOCK_CASE_NAME_LIMIT
  const result = run !== null && typeof run === 'object' ? run.result : null
  const record = result !== null && typeof result === 'object' ? result : {}
  const caseEntries = isRecord(record.cases) ? Object.entries(record.cases) : []
  const staticKind = (entry) =>
    isRecord(entry) &&
    (entry.kind === 'static' ||
      entry.kind === 'nonlinear' ||
      entry.kind === 'p-delta' ||
      entry.kind === 'arc-length')
  // 「工况」逐条列出静力类结果与组合；模态/屈曲/时程按下面各自的摘要说明，
  // 不把它们重复列成工况条目。没有兼容旧顶层 modal / buckling / timeHistories。
  const caseNames = [
    ...caseEntries.filter(([, entry]) => staticKind(entry)).map(([name]) => name),
    ...(isRecord(record.combinations)
      ? Object.entries(record.combinations)
          .filter(([, entry]) => !isEnvelopeEntry(entry))
          .map(([name]) => name)
      : []),
  ]
  // ADR-0075：反应谱工况与含 RSA 的组合包络有各自的结果语义，单独列出并标注。
  const spectrumNames = caseEntries
    .filter(([, entry]) => isResponseSpectrumEntry(entry))
    .map(([name]) => name)
  const envelopeNames = isRecord(record.combinations)
    ? Object.entries(record.combinations)
        .filter(([, entry]) => isEnvelopeEntry(entry))
        .map(([name]) => name)
    : []
  const timeHistoryNames = caseEntries
    .filter(([, entry]) => isRecord(entry) && entry.kind === 'time-history')
    .map(([name]) => name)
  const modalResults = caseEntries
    .filter(([, entry]) => isRecord(entry) && entry.kind === 'modal')
    .map(([, entry]) => entry.modal)
    .filter(isRecord)
  const bucklingResults = caseEntries
    .filter(([, entry]) => isRecord(entry) && entry.kind === 'buckling')
    .map(([, entry]) => entry.buckling)
    .filter(isRecord)
  const modalModeCount = modalResults.reduce(
    (count, modal) => count + countOfAny(modal, ['frequencies', 'eigenvalues', 'modes']),
    0,
  )
  const bucklingFactorCount = bucklingResults.reduce(
    (count, buckling) => count + countOfAny(buckling, ['factors']),
    0,
  )
  const hasModal = modalResults.length > 0
  const hasBuckling = bucklingResults.length > 0
  return {
    caseNames,
    shownCases: caseNames.slice(0, limit),
    hiddenCaseCount: Math.max(0, caseNames.length - limit),
    modalModeCount,
    hasModal,
    bucklingFactorCount,
    hasBuckling,
    timeHistoryNames,
    spectrumNames,
    envelopeNames,
    hasAny:
      caseEntries.length > 0 ||
      (isRecord(record.combinations) && Object.keys(record.combinations).length > 0),
  }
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
  if (description.spectrumNames.length > 0) {
    const shown = description.spectrumNames.slice(0, UNLOCK_CASE_NAME_LIMIT)
    lines.push(
      t('workbench.lock.unlock-spectrum', {
        count: description.spectrumNames.length,
        names: shown.join('、'),
      }),
    )
  }
  if (description.envelopeNames.length > 0) {
    const shown = description.envelopeNames.slice(0, UNLOCK_CASE_NAME_LIMIT)
    lines.push(
      t('workbench.lock.unlock-envelope', {
        count: description.envelopeNames.length,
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
  if (!canOpenDialog(api)) {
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
    handle = openWorkbenchDialog(api, {
      id: UNLOCK_DIALOG_ID,
      title: t('workbench.lock.unlock'),
      size: 'standard',
      height: 400,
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
  ensureUnlockStyles(api, doc)

  // 正文走 `createDialogKit`（有 api.ui 时用 bio-ui 原语），布局类只用 token。
  const kit = createDialogKit(api, doc)
  const content = kit.element('div', 'bio-unlock-content')
  handle.body.append(content)
  content.append(kit.note('bio-unlock-lead', text.lead))
  if (text.lines.length > 0) {
    const list = kit.element('ul', 'bio-unlock-list')
    for (const line of text.lines) {
      const item = kit.element('li', 'bio-unlock-item', line)
      list.append(item)
    }
    content.append(list)
  }
  content.append(kit.note('bio-unlock-warning', text.warning, 'warn'))

  // 页脚：取消在左、danger 主操作在右（全产品一致）。初始焦点给「取消」——
  // 这是不可逆操作，误按 Enter 必须落在"不删"那一侧。
  const footer = kit.element('div', 'bio-dialog-footer-actions')
  const cancel = kit.button({
    label: t('dialog.cancel'),
    className: 'bio-unlock-cancel',
    size: 'sm',
    variant: 'secondary',
    onClick: () => finish(false),
  })
  const confirm = kit.button({
    label: t('workbench.lock.unlock-confirm'),
    className: 'bio-unlock-confirm',
    size: 'sm',
    variant: 'danger',
    onClick: () => finish(true),
  })
  footer.append(cancel.element, confirm.element)
  handle.footer.append(footer)
  cancel.focus()

  return done.then((confirmed) => ({ available: true, confirmed }))
}

/**
 * 对话框的布局类（token only）。
 *
 * 放在这里而不是 `load-editor-dialog.js` 的共享表：解锁确认只有一个使用点，
 * 样式跟实现放一起更容易看出"它和别的对话框是一套"。
 */
const UNLOCK_STYLES = `
.bio-unlock-content {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: var(--bio-space-3);
}

.bio-unlock-list {
  margin: 0;
  padding-left: var(--bio-space-4);
  color: var(--bio-text-dim);
  font-size: var(--bio-font-sm);
  line-height: 1.6;
}

.bio-unlock-warning {
  margin: 0;
  color: var(--bio-warn);
  font-size: var(--bio-font-sm);
  line-height: 1.6;
}
`

/** 注入解锁确认的布局样式（幂等；宿主没有 injectStylesOnce 时跳过）。 */
function ensureUnlockStyles(api, doc) {
  const inject = api?.injectStylesOnce ?? api?.shell?.injectStylesOnce
  if (typeof inject === 'function') {
    inject('bio-workbench.unlock-dialog', UNLOCK_STYLES, { doc })
    return
  }
  // 旧宿主没有注入器：样式类仍然渲染，只是缺布局（文本仍可读）。
}
