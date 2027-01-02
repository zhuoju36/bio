/**
 * 多高层的三个楼层对话框（ADR-0085 §4 M1）：
 *
 * | 对话框 | 入口 | 数据 |
 * |---|---|---|
 * | 指定楼层 | `multistory.assign-storeys` | `GET /api/struct/multistory/storeys` → `explicitGroups` |
 * | 自动划层 | `multistory.propose-storeys` | `POST …/storeys { action:'propose', dryRun:true }` 预览，再去掉 dryRun 创建 |
 * | 楼层表 | `multistory.storey-table` | `GET …/storeys`，按塔号+标高排序；高亮/编辑/取消指定 |
 *
 * 写操作都走同一个 HTTP 端点（服务端一个事务 = 一步撤销）；不 import bio-ui、
 * 不 import 其它插件，只通过宿主 facade 打开对话框。
 */

import { t } from './i18n.js'
import { MULTISTORY_STYLES } from './styles.js'
import {
  el,
  ensureStyles,
  messageOf,
  notifyHost,
  openHostDialog,
  setDialogError,
} from './ui.js'

/** 对话框 id（同一动作只开一个窗口）。 */
export const STOREY_DIALOG_IDS = Object.freeze({
  assign: 'struct-multistory.assign',
  propose: 'struct-multistory.propose',
  table: 'struct-multistory.table',
})

const STYLE_ID = 'bio-plugin-struct-multistory.styles'

/** 解析有限数值输入（空串 = undefined；非数字 = NaN）。 */
export function parseNumberInput(value) {
  if (typeof value === 'number') return value
  if (typeof value !== 'string') return Number.NaN
  const trimmed = value.trim()
  if (trimmed === '') return Number.NaN
  return Number(trimmed)
}

/**
 * 把「指定楼层」对话框的当前行状态变成写请求的 assignments（纯函数，可单测）。
 *
 * - 勾选：发送 `{ groupId, elevation, height, tower?, order? }`；
 * - 取消勾选且原本已指定：发送 `{ groupId, clear:true }`；
 * - 未勾选且原本未指定：不发送。
 * 有任何非法数值时返回 issues（不构造半截请求）。
 */
export function buildStoreyAssignments(rows) {
  const issues = []
  const assignments = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = typeof row?.name === 'string' ? row.name : `#${String(row?.groupId)}`
    if (row?.checked === true) {
      const elevation = parseNumberInput(row.elevation)
      const height = parseNumberInput(row.height)
      if (!Number.isFinite(elevation) || !Number.isFinite(height) || height < 0) {
        issues.push(t('multistory.assign.invalid-number', { name }))
        continue
      }
      const orderText = typeof row.order === 'string' ? row.order.trim() : ''
      const order = orderText === '' ? undefined : parseNumberInput(orderText)
      if (order !== undefined && !Number.isFinite(order)) {
        issues.push(t('multistory.assign.invalid-number', { name }))
        continue
      }
      const towerText = typeof row.tower === 'string' ? row.tower.trim() : ''
      assignments.push({
        groupId: row.groupId,
        elevation,
        height,
        ...(towerText === '' ? {} : { tower: towerText }),
        ...(order === undefined ? {} : { order }),
      })
    } else if (row?.initiallyAssigned === true) {
      assignments.push({ groupId: row.groupId, clear: true })
    }
  }
  return { ok: issues.length === 0, assignments, issues }
}

/** 按塔号 + 层序/标高排序（纯函数，可单测）。 */
export function sortStoreyEntries(entries) {
  const list = Array.isArray(entries) ? [...entries] : []
  return list.sort((left, right) => {
    const leftTower = left?.tower ?? ''
    const rightTower = right?.tower ?? ''
    const towerOrder = String(leftTower).localeCompare(String(rightTower))
    if (towerOrder !== 0) return towerOrder
    const leftOrder = typeof left?.order === 'number' ? left.order : Number.POSITIVE_INFINITY
    const rightOrder = typeof right?.order === 'number' ? right.order : Number.POSITIVE_INFINITY
    if (leftOrder !== rightOrder) return leftOrder - rightOrder
    const leftElevation =
      typeof left?.elevation === 'number' ? left.elevation : Number.POSITIVE_INFINITY
    const rightElevation =
      typeof right?.elevation === 'number' ? right.elevation : Number.POSITIVE_INFINITY
    if (leftElevation !== rightElevation) return leftElevation - rightElevation
    return Number(left?.groupId ?? 0) - Number(right?.groupId ?? 0)
  })
}

function notify(api, message, kind = 'info') {
  notifyHost(api, message, kind)
}

async function requestJson(fetchImpl, url, init) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: t('multistory.common.error.fetch-missing') }
  }
  let response
  try {
    response = await fetchImpl(url, {
      headers: { 'content-type': 'application/json' },
      ...(init ?? {}),
    })
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }
  let body = null
  try {
    const text = await response.text()
    body = text === '' ? null : JSON.parse(text)
  } catch (error) {
    return { ok: false, error: t('multistory.common.error.invalid-json', { reason: messageOf(error) }) }
  }
  if (response.ok === true || (response.ok === undefined && response.status >= 200 && response.status < 300)) {
    return { ok: true, body }
  }
  const issues = Array.isArray(body?.issues)
    ? body.issues
        .map((issue) =>
          t('multistory.common.error.issue', {
            field: issue.field ?? t('multistory.common.error.issue-field-default'),
            message: issue.message ?? t('multistory.common.error.issue-message-default'),
          }),
        )
        .join('\n')
    : body?.error?.message ?? `HTTP ${String(response.status)}`
  return { ok: false, error: String(issues) }
}

function issuesText(body, fallback) {
  if (Array.isArray(body?.issues) && body.issues.length > 0) {
    return body.issues
      .map((issue) =>
        t('multistory.common.error.issue', {
          field: issue.field ?? t('multistory.common.error.issue-field-default'),
          message: issue.message ?? t('multistory.common.error.issue-message-default'),
        }),
      )
      .join('\n')
  }
  return body?.error?.message ?? fallback
}

function ensureDoc(handle) {
  const doc = handle?.root?.ownerDocument ?? globalThis.document
  return doc !== null && doc !== undefined && typeof doc.createElement === 'function' ? doc : null
}

function createShell(api, options) {
  const handle = openHostDialog(api, options)
  if (handle === null || handle === undefined) {
    notify(api, t('multistory.common.no-dialog'), 'error')
    return null
  }
  const doc = ensureDoc(handle)
  if (doc === null) {
    notify(api, t('multistory.common.no-dialog'), 'error')
    return null
  }
  return { handle, doc }
}

function makeErrorNodes(doc) {
  const errorNode = el(doc, 'div', {
    class: 'bio-multistory-error',
    hidden: true,
    'data-role': 'error',
  })
  const statusNode = el(doc, 'div', {
    class: 'bio-multistory-status',
    text: t('multistory.common.loading'),
    'data-role': 'status',
  })
  return { errorNode, statusNode }
}

function showError(handle, errorNode, message) {
  errorNode.textContent = message
  errorNode.hidden = false
  setDialogError(handle, message)
}

function clearError(handle, errorNode) {
  errorNode.textContent = ''
  errorNode.hidden = true
  setDialogError(handle, '')
}

/** 读取全部显式编组 + 楼层编组（供三个对话框复用）。 */
async function loadStoreys(fetchImpl) {
  const result = await requestJson(fetchImpl, '/api/struct/multistory/storeys', { method: 'GET' })
  if (!result.ok) return { ok: false, error: result.error }
  const body = result.body ?? {}
  return {
    ok: true,
    storeys: Array.isArray(body.storeys) ? body.storeys : [],
    explicitGroups: Array.isArray(body.explicitGroups) ? body.explicitGroups : [],
  }
}

function fetchImplOf(options) {
  if (options.fetch !== undefined) return options.fetch
  return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null
}

/**
 * 打开「指定楼层」对话框。
 *
 * @param {object} api 宿主 facade
 * @param {{fetch?: Function|null, window?: object|null}} [options]
 */
export function openAssignStoreysDialog(api, options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {}
  const rows = []
  let closed = false
  let disposeStyles = null
  const shell = createShell(api, {
    id: STOREY_DIALOG_IDS.assign,
    title: t('multistory.assign.title'),
    size: 'xwide',
    modal: true,
    className: 'bio-multistory-dialog-shell',
    onClose: () => {
      closed = true
      if (typeof disposeStyles === 'function') disposeStyles()
    },
  })
  if (shell === null) return null
  const { handle, doc } = shell
  disposeStyles = ensureStyles(api, STYLE_ID, MULTISTORY_STYLES, doc)
  const fetchImpl = fetchImplOf(settings)
  const { errorNode, statusNode } = makeErrorNodes(doc)
  const listNode = el(doc, 'div', { class: 'bio-multistory-table-wrap', 'data-role': 'assign-table' })
  const root = el(doc, 'div', { class: 'bio-multistory-dialog' }, [
    el(doc, 'p', { class: 'bio-multistory-hint', text: t('multistory.assign.description') }),
    el(doc, 'p', { class: 'bio-multistory-hint', text: t('multistory.assign.tips') }),
    el(doc, 'div', { class: 'bio-multistory-toolbar' }, [
      el(doc, 'button', {
        type: 'button',
        class: 'bio-multistory-btn',
        text: t('multistory.assign.suggest'),
        'data-role': 'suggest',
        onclick: () => {
          for (const row of rows) {
            if (!row.checked || row.suggested === null) continue
            row.elevation = String(row.suggested.elevation)
            row.height = String(row.suggested.height)
            if (row.elevationInput !== null) row.elevationInput.value = row.elevation
            if (row.heightInput !== null) row.heightInput.value = row.height
          }
        },
      }),
    ]),
    statusNode,
    errorNode,
    listNode,
  ])
  handle.body.append(root)

  const rebuild = () => {
    const doc2 = root.ownerDocument ?? doc
    const table = el(doc2, 'table', { class: 'bio-multistory-table' })
    const head = el(doc2, 'thead', {}, [
      el(doc2, 'tr', {}, [
        t('multistory.assign.col.assigned'),
        t('multistory.assign.col.name'),
        t('multistory.assign.col.members'),
        t('multistory.assign.col.range'),
        t('multistory.assign.col.elevation'),
        t('multistory.assign.col.height'),
        t('multistory.assign.col.tower'),
        t('multistory.assign.col.order'),
      ].map((text) => el(doc2, 'th', { text }))),
    ])
    const body = el(doc2, 'tbody')
    for (const row of rows) {
      const checkbox = el(doc2, 'input', {
        type: 'checkbox',
        checked: row.checked,
        'data-role': 'assigned',
        onchange: (event) => {
          row.checked = event?.target?.checked === true
        },
      })
      const elevationInput = el(doc2, 'input', {
        type: 'number',
        class: 'bio-multistory-input is-narrow',
        step: '0.001',
        value: row.elevation,
        'data-role': 'elevation',
        oninput: (event) => {
          row.elevation = event?.target?.value ?? ''
        },
      })
      const heightInput = el(doc2, 'input', {
        type: 'number',
        class: 'bio-multistory-input is-narrow',
        min: '0',
        step: '0.001',
        value: row.height,
        'data-role': 'height',
        oninput: (event) => {
          row.height = event?.target?.value ?? ''
        },
      })
      const towerInput = el(doc2, 'input', {
        type: 'text',
        class: 'bio-multistory-input is-medium',
        value: row.tower,
        'data-role': 'tower',
        oninput: (event) => {
          row.tower = event?.target?.value ?? ''
        },
      })
      const orderInput = el(doc2, 'input', {
        type: 'number',
        class: 'bio-multistory-input is-narrow',
        value: row.order,
        'data-role': 'order',
        oninput: (event) => {
          row.order = event?.target?.value ?? ''
        },
      })
      row.elevationInput = elevationInput
      row.heightInput = heightInput
      const range =
        row.suggested === null
          ? '—'
          : `${row.suggested.elevation} … ${(row.suggested.elevation + row.suggested.height).toFixed(3)}`
      const meta = `${row.memberCount} / ${row.jointCount}`
      body.append(
        el(doc2, 'tr', {}, [
          el(doc2, 'td', {}, [checkbox]),
          el(doc2, 'td', { text: row.name }),
          el(doc2, 'td', { class: 'is-numeric', text: meta }),
          el(doc2, 'td', { class: 'is-numeric', text: range }),
          el(doc2, 'td', {}, [elevationInput]),
          el(doc2, 'td', {}, [heightInput]),
          el(doc2, 'td', {}, [towerInput]),
          el(doc2, 'td', {}, [orderInput]),
        ]),
      )
    }
    table.append(head, body)
    listNode.replaceChildren(table)
  }

  let submitting = false
  const submit = async () => {
    if (submitting) return
    const built = buildStoreyAssignments(rows)
    if (!built.ok) {
      showError(handle, errorNode, built.issues.join('\n'))
      return
    }
    if (built.assignments.length === 0) {
      notify(api, t('multistory.assign.no-changes'), 'info')
      return
    }
    submitting = true
    clearError(handle, errorNode)
    statusNode.textContent = t('multistory.common.loading')
    const result = await requestJson(fetchImpl, '/api/struct/multistory/storeys', {
      method: 'POST',
      body: JSON.stringify({
        action: 'set',
        assignments: built.assignments,
        historyLabel: t('multistory.history.assign'),
      }),
    })
    submitting = false
    if (!result.ok) {
      statusNode.textContent = ''
      showError(
        handle,
        errorNode,
        t('multistory.common.write-failed', { reason: result.error }),
      )
      return
    }
    notify(
      api,
      t('multistory.assign.applied', {
        count: String(result.body?.updated ?? built.assignments.length),
      }),
      'info',
    )
    if (typeof handle.close === 'function') handle.close()
  }

  const footer = handle.footer ?? handle.root
  if (footer !== null && footer !== undefined && typeof footer.append === 'function') {
    footer.append(
      el(doc, 'div', { class: 'bio-multistory-footer' }, [
        el(doc, 'button', {
          type: 'button',
          class: 'bio-multistory-btn',
          text: t('multistory.common.close'),
          'data-role': 'close',
          onclick: () => {
            if (typeof handle.close === 'function') handle.close()
          },
        }),
        el(doc, 'button', {
          type: 'button',
          class: 'bio-multistory-btn is-primary',
          text: t('multistory.common.apply'),
          'data-role': 'apply',
          onclick: () => {
            void submit()
          },
        }),
      ]),
    )
  }

  handle.setOnSubmit?.(() => submit())

  void (async () => {
    const loaded = await loadStoreys(fetchImpl)
    if (closed) return
    if (!loaded.ok) {
      statusNode.textContent = ''
      showError(
        handle,
        errorNode,
        t('multistory.common.read-failed', { reason: loaded.error }),
      )
      return
    }
    if (loaded.explicitGroups.length === 0) {
      statusNode.textContent = t('multistory.assign.empty')
      return
    }
    for (const group of loaded.explicitGroups) {
      const storey = group.storey !== null && typeof group.storey === 'object' ? group.storey : null
      const initiallyAssigned = storey !== null || group.storeyError !== null
      const suggested =
        group.suggested !== null && typeof group.suggested === 'object' ? group.suggested : null
      rows.push({
        groupId: group.groupId,
        name: group.name,
        memberCount: group.memberCount,
        jointCount: group.jointCount,
        suggested,
        initiallyAssigned,
        checked: initiallyAssigned,
        elevation:
          storey !== null
            ? String(storey.elevation)
            : suggested !== null
              ? String(suggested.elevation)
              : '',
        height:
          storey !== null
            ? String(storey.height)
            : suggested !== null
              ? String(suggested.height)
              : '',
        tower: storey !== null && typeof storey.tower === 'string' ? storey.tower : '',
        order: storey !== null && typeof storey.order === 'number' ? String(storey.order) : '',
        elevationInput: null,
        heightInput: null,
      })
    }
    statusNode.textContent = ''
    rebuild()
  })()

  return handle
}

/**
 * 打开「自动划层」对话框：先预览（dryRun），确认后批量创建显式楼层编组。
 */
export function openProposeStoreysDialog(api, options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {}
  let disposed = false
  let disposeStyles = null
  const shell = createShell(api, {
    id: STOREY_DIALOG_IDS.propose,
    title: t('multistory.propose.title'),
    size: 'xwide',
    modal: true,
    className: 'bio-multistory-dialog-shell',
    onClose: () => {
      if (disposed) return
      disposed = true
      if (typeof disposeStyles === 'function') disposeStyles()
    },
  })
  if (shell === null) return null
  const { handle, doc } = shell
  disposeStyles = ensureStyles(api, STYLE_ID, MULTISTORY_STYLES, doc)
  const fetchImpl = fetchImplOf(settings)
  const { errorNode, statusNode } = makeErrorNodes(doc)
  statusNode.textContent = ''

  const toleranceInput = el(doc, 'input', {
    type: 'number',
    class: 'bio-multistory-input is-medium',
    min: '0',
    step: '0.001',
    value: '0.001',
    'data-role': 'tolerance',
  })
  const towerInput = el(doc, 'input', {
    type: 'text',
    class: 'bio-multistory-input is-medium',
    placeholder: t('multistory.propose.tower-placeholder'),
    'data-role': 'tower',
  })
  const prefixInput = el(doc, 'input', {
    type: 'text',
    class: 'bio-multistory-input is-medium',
    'data-role': 'prefix',
  })
  const previewNode = el(doc, 'div', {
    class: 'bio-multistory-table-wrap',
    'data-role': 'propose-preview',
  })
  const root = el(doc, 'div', { class: 'bio-multistory-dialog' }, [
    el(doc, 'p', { class: 'bio-multistory-hint', text: t('multistory.propose.description') }),
    el(doc, 'div', { class: 'bio-multistory-row' }, [
      el(doc, 'label', { class: 'bio-multistory-field' }, [
        el(doc, 'span', { text: t('multistory.propose.tolerance') }),
        toleranceInput,
      ]),
      el(doc, 'label', { class: 'bio-multistory-field' }, [
        el(doc, 'span', { text: t('multistory.propose.tower') }),
        towerInput,
      ]),
      el(doc, 'label', { class: 'bio-multistory-field' }, [
        el(doc, 'span', { text: t('multistory.propose.prefix') }),
        prefixInput,
      ]),
    ]),
    statusNode,
    errorNode,
    previewNode,
  ])
  handle.body.append(root)

  let lastPreviewSignature = null
  let preview = []
  let busy = false
  const params = () => {
    const toleranceText = String(toleranceInput.value ?? '').trim()
    const tolerance = toleranceText === '' ? 0.001 : parseNumberInput(toleranceText)
    const tower = String(towerInput.value ?? '').trim()
    const namePrefix = String(prefixInput.value ?? '')
    return { tolerance, tower, namePrefix }
  }
  const signatureOf = (p) => `${p.tolerance}|${p.tower}|${p.namePrefix}`
  const payloadOf = (p, dryRun) => ({
    action: 'propose',
    tolerance: p.tolerance,
    ...(p.tower === '' ? {} : { tower: p.tower }),
    ...(p.namePrefix === '' ? {} : { namePrefix: p.namePrefix }),
    ...(dryRun ? { dryRun: true } : {}),
    historyLabel: t('multistory.history.propose'),
  })

  const rebuildPreview = () => {
    const doc2 = previewNode.ownerDocument ?? doc
    if (preview.length === 0) {
      previewNode.replaceChildren(
        el(doc2, 'p', { class: 'bio-multistory-hint', text: t('multistory.propose.empty') }),
      )
      return
    }
    const table = el(doc2, 'table', { class: 'bio-multistory-table' })
    const head = el(doc2, 'thead', {}, [
      el(doc2, 'tr', {}, [
        t('multistory.propose.col.name'),
        t('multistory.propose.col.elevation'),
        t('multistory.propose.col.height'),
        t('multistory.propose.col.members'),
        t('multistory.propose.col.nodes'),
      ].map((text) => el(doc2, 'th', { text }))),
    ])
    const body = el(doc2, 'tbody')
    for (const item of preview) {
      body.append(
        el(doc2, 'tr', {}, [
          el(doc2, 'td', { text: item.name }),
          el(doc2, 'td', { class: 'is-numeric', text: String(item.geometry?.elevation ?? '') }),
          el(doc2, 'td', { class: 'is-numeric', text: String(item.geometry?.height ?? '') }),
          el(doc2, 'td', { class: 'is-numeric', text: String(item.memberIds?.length ?? 0) }),
          el(doc2, 'td', { class: 'is-numeric', text: String(item.jointIds?.length ?? 0) }),
        ]),
      )
    }
    table.append(head, body)
    previewNode.replaceChildren(table)
  }

  const doPreview = async () => {
    if (busy) return
    const p = params()
    if (!Number.isFinite(p.tolerance) || p.tolerance < 0) {
      showError(handle, errorNode, t('multistory.propose.tolerance-invalid'))
      return
    }
    busy = true
    statusNode.textContent = t('multistory.common.loading')
    clearError(handle, errorNode)
    const result = await requestJson(fetchImpl, '/api/struct/multistory/storeys', {
      method: 'POST',
      body: JSON.stringify(payloadOf(p, true)),
    })
    busy = false
    if (!result.ok) {
      statusNode.textContent = ''
      showError(handle, errorNode, t('multistory.common.read-failed', { reason: result.error }))
      return
    }
    const outcome = result.body ?? {}
    if (outcome.ok !== true) {
      statusNode.textContent = ''
      showError(handle, errorNode, issuesText(outcome, t('multistory.propose.preview-failed')))
      return
    }
    preview = Array.isArray(outcome.preview) ? outcome.preview : []
    lastPreviewSignature = signatureOf(p)
    statusNode.textContent = t('multistory.propose.previewed', { count: String(preview.length) })
    rebuildPreview()
  }

  const doApply = async () => {
    if (busy) return
    const p = params()
    if (lastPreviewSignature === null || lastPreviewSignature !== signatureOf(p)) {
      notify(api, t('multistory.propose.preview-required'), 'info')
      return
    }
    if (!Number.isFinite(p.tolerance) || p.tolerance < 0) {
      showError(handle, errorNode, t('multistory.propose.tolerance-invalid'))
      return
    }
    busy = true
    statusNode.textContent = t('multistory.common.loading')
    clearError(handle, errorNode)
    const result = await requestJson(fetchImpl, '/api/struct/multistory/storeys', {
      method: 'POST',
      body: JSON.stringify(payloadOf(p, false)),
    })
    busy = false
    if (!result.ok) {
      statusNode.textContent = ''
      showError(handle, errorNode, t('multistory.common.write-failed', { reason: result.error }))
      return
    }
    const outcome = result.body ?? {}
    if (outcome.ok !== true) {
      statusNode.textContent = ''
      showError(handle, errorNode, issuesText(outcome, t('multistory.propose.apply-failed')))
      return
    }
    notify(api, t('multistory.propose.applied', { count: String(outcome.created ?? 0) }), 'info')
    if (typeof handle.close === 'function') handle.close()
  }

  const footer = handle.footer ?? handle.root
  if (footer !== null && footer !== undefined && typeof footer.append === 'function') {
    footer.append(
      el(doc, 'div', { class: 'bio-multistory-footer' }, [
        el(doc, 'button', {
          type: 'button',
          class: 'bio-multistory-btn',
          text: t('multistory.common.close'),
          'data-role': 'close',
          onclick: () => {
            if (typeof handle.close === 'function') handle.close()
          },
        }),
        el(doc, 'button', {
          type: 'button',
          class: 'bio-multistory-btn',
          text: t('multistory.common.preview'),
          'data-role': 'preview',
          onclick: () => {
            void doPreview()
          },
        }),
        el(doc, 'button', {
          type: 'button',
          class: 'bio-multistory-btn is-primary',
          text: t('multistory.common.apply'),
          'data-role': 'apply',
          onclick: () => {
            void doApply()
          },
        }),
      ]),
    )
  }
  handle.setOnSubmit?.(() => doApply())
  return handle
}

/**
 * 打开「楼层表」对话框：按塔号+标高排序；高亮走跨插件窗口事件；可编辑/取消指定。
 */
export function openStoreyTableDialog(api, options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {}
  let closed = false
  let disposeStyles = null
  const shell = createShell(api, {
    id: STOREY_DIALOG_IDS.table,
    title: t('multistory.table.title'),
    size: 'xwide',
    modal: true,
    className: 'bio-multistory-dialog-shell',
    onClose: () => {
      if (closed) return
      closed = true
      if (typeof disposeStyles === 'function') disposeStyles()
    },
  })
  if (shell === null) return null
  const { handle, doc } = shell
  disposeStyles = ensureStyles(api, STYLE_ID, MULTISTORY_STYLES, doc)
  const fetchImpl = fetchImplOf(settings)
  const win = settings.window !== undefined ? settings.window : typeof window !== 'undefined' ? window : null
  const { errorNode, statusNode } = makeErrorNodes(doc)
  const listNode = el(doc, 'div', { class: 'bio-multistory-table-wrap', 'data-role': 'storey-table' })
  const root = el(doc, 'div', { class: 'bio-multistory-dialog' }, [
    el(doc, 'p', { class: 'bio-multistory-hint', text: t('multistory.table.description') }),
    el(doc, 'div', { class: 'bio-multistory-toolbar' }, [
      el(doc, 'button', {
        type: 'button',
        class: 'bio-multistory-btn',
        text: t('multistory.common.refresh'),
        'data-role': 'refresh',
        onclick: () => {
          void reload()
        },
      }),
    ]),
    statusNode,
    errorNode,
    listNode,
  ])
  handle.body.append(root)

  let rows = []
  const highlight = (row) => {
    const members = Array.isArray(row.memberIds) ? row.memberIds : []
    const links = Array.isArray(row.linkIds) ? row.linkIds : []
    const jointIds = Array.isArray(row.jointIds) ? row.jointIds : []
    const detail = {
      members,
      links,
      jointIds,
    }
    let dispatched = false
    try {
      if (win !== null && typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        win.dispatchEvent(new CustomEvent('bio:struct-group-highlight', { detail }))
        // 视口的集合选择契约只认识 members（非 link 构件）与 nodes；link 在
        // group-highlight 里单列高亮。没有构件/节点而恰好一条 link 时按 kind
        // 'link' 选中它；多条 link 无法一次选中，保持高亮即可。
        if (members.length > 0 || jointIds.length > 0) {
          win.dispatchEvent(
            new CustomEvent('bio:struct-select-request', {
              detail: {
                members,
                nodes: jointIds,
                ...(members.length > 0 ? { id: members[0] } : {}),
              },
            }),
          )
        } else if (links.length === 1) {
          win.dispatchEvent(
            new CustomEvent('bio:struct-select-request', {
              detail: { kind: 'link', id: links[0] },
            }),
          )
        }
        dispatched = true
      }
    } catch {
      dispatched = false
    }
    if (!dispatched) {
      notify(api, t('multistory.table.viewport-missing'), 'warn')
      return
    }
    notify(
      api,
      t('multistory.table.highlighted', {
        name: row.name,
        members: String(members.length),
        links: String(links.length),
        nodes: String(jointIds.length),
      }),
      'info',
    )
  }
  const clearAssignment = async (row) => {
    clearError(handle, errorNode)
    const result = await requestJson(fetchImpl, '/api/struct/multistory/storeys', {
      method: 'POST',
      body: JSON.stringify({
        action: 'set',
        assignments: [{ groupId: row.groupId, clear: true }],
        historyLabel: t('multistory.history.clear'),
      }),
    })
    if (!result.ok) {
      showError(handle, errorNode, t('multistory.common.write-failed', { reason: result.error }))
      return
    }
    const outcome = result.body ?? {}
    if (outcome.ok !== true) {
      showError(handle, errorNode, issuesText(outcome, t('multistory.table.clear-failed')))
      return
    }
    rows = sortStoreyEntries(Array.isArray(outcome.storeys) ? outcome.storeys : [])
    notify(api, t('multistory.table.cleared', { name: row.name }), 'info')
    rebuild()
  }

  const rebuild = () => {
    const doc2 = listNode.ownerDocument ?? doc
    statusNode.textContent = ''
    if (rows.length === 0) {
      listNode.replaceChildren(
        el(doc2, 'p', { class: 'bio-multistory-hint', text: t('multistory.table.empty') }),
      )
      return
    }
    const table = el(doc2, 'table', { class: 'bio-multistory-table' })
    const head = el(doc2, 'thead', {}, [
      el(doc2, 'tr', {}, [
        t('multistory.table.col.tower'),
        t('multistory.table.col.name'),
        t('multistory.table.col.elevation'),
        t('multistory.table.col.height'),
        t('multistory.table.col.members'),
        t('multistory.table.col.actions'),
      ].map((text) => el(doc2, 'th', { text }))),
    ])
    const body = el(doc2, 'tbody')
    for (const row of rows) {
      const actions = el(doc2, 'td', {}, [
        el(doc2, 'button', {
          type: 'button',
          class: 'bio-multistory-btn is-small',
          text: t('multistory.table.highlight'),
          'data-role': 'highlight',
          onclick: () => highlight(row),
        }),
        row.form === 'explicit'
          ? el(doc2, 'button', {
              type: 'button',
              class: 'bio-multistory-btn is-small',
              text: t('multistory.table.edit'),
              'data-role': 'edit',
              onclick: () => {
                if (typeof handle.close === 'function') handle.close()
                openAssignStoreysDialog(api, settings)
              },
            })
          : '',
        row.form === 'explicit'
          ? el(doc2, 'button', {
              type: 'button',
              class: 'bio-multistory-btn is-small',
              text: t('multistory.table.clear'),
              'data-role': 'clear',
              onclick: () => {
                void clearAssignment(row)
              },
            })
          : '',
      ])
      body.append(
        el(doc2, 'tr', {}, [
          el(doc2, 'td', { text: row.tower ?? '—' }),
          el(doc2, 'td', { text: row.name }),
          el(doc2, 'td', { class: 'is-numeric', text: row.elevation === null ? '—' : String(row.elevation) }),
          el(doc2, 'td', { class: 'is-numeric', text: row.height === null ? '—' : String(row.height) }),
          el(doc2, 'td', {
            class: 'is-numeric',
            text: `${String(row.memberCount ?? 0)} / ${String(row.jointCount ?? 0)}`,
          }),
          actions,
        ]),
      )
    }
    table.append(head, body)
    listNode.replaceChildren(table)
  }

  const reload = async () => {
    clearError(handle, errorNode)
    statusNode.textContent = t('multistory.common.loading')
    const loaded = await loadStoreys(fetchImpl)
    if (!loaded.ok) {
      statusNode.textContent = ''
      showError(handle, errorNode, t('multistory.common.read-failed', { reason: loaded.error }))
      return
    }
    rows = sortStoreyEntries(loaded.storeys)
    rebuild()
  }

  const footer = handle.footer ?? handle.root
  if (footer !== null && footer !== undefined && typeof footer.append === 'function') {
    footer.append(
      el(doc, 'div', { class: 'bio-multistory-footer' }, [
        el(doc, 'button', {
          type: 'button',
          class: 'bio-multistory-btn',
          text: t('multistory.common.close'),
          'data-role': 'close',
          onclick: () => {
            if (typeof handle.close === 'function') handle.close()
          },
        }),
      ]),
    )
  }

  void reload()
  return handle
}
