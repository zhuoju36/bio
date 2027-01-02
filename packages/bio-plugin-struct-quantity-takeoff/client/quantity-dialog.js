/**
 * 工程量统计非模态对话框（ADR-0105）。
 *
 * 数据来自 `GET /api/struct/quantity-takeoff`（同一派生服务）；按组选择、按组
 * 汇总 / 按构件明细、当前范围合计、未统计/警告、范围说明、刷新与 CSV 导出都
 * 在这里。不 import `bio-ui` 或其它插件客户端，只使用宿主 facade、本地 DOM
 * 适配与 `--bio-*` token。
 *
 * 联动视口：点击明细行选中该构件；点击汇总行选中该组成员。事件契约沿用既有
 * `bio:struct-select-request`。
 */
import { t } from './i18n.js'
import { downloadBytes } from './download.js'
import { QUANTITY_TAKEOFF_STYLES } from './styles.js'
import {
  el,
  ensureStyles,
  messageOf,
  notifyHost,
  openHostDialog,
  setDialogError,
} from './ui.js'

export const QUANTITY_TAKEOFF_DIALOG_ID = 'struct-quantity-takeoff.dialog'
const STYLE_ID = 'bio-plugin-struct-quantity-takeoff.styles'
export const QUANTITY_TAKEOFF_ENDPOINT = '/api/struct/quantity-takeoff'
const MAX_SKIPPED_SHOWN = 200

/** 数值展示：有限数保留 4 位小数；不可用/缺失显示 —（CSV 另行保留 12 位有效数字）。 */
export function formatTakeoffNumber(value, digits = 4) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return value.toFixed(digits)
}

export function memberKindLabel(kind) {
  return t(`quantityTakeoff.kind.${kind}`)
}

export function buildTakeoffQuery(filters = {}, view = 'both', format = 'json') {
  const search = new URLSearchParams()
  if (view === 'summary' || view === 'details' || view === 'both') search.set('view', view)
  if (format === 'csv') search.set('format', 'csv')
  if (
    typeof filters.groupId === 'number' &&
    Number.isInteger(filters.groupId) &&
    filters.groupId > 0
  ) {
    search.set('groupId', String(filters.groupId))
  }
  return search.toString()
}

export function buildTakeoffUrl(filters = {}, view = 'both', format = 'json') {
  const query = buildTakeoffQuery(filters, view, format)
  return query === '' ? QUANTITY_TAKEOFF_ENDPOINT : `${QUANTITY_TAKEOFF_ENDPOINT}?${query}`
}

function messageFromBody(body, status) {
  if (body !== null && typeof body === 'object') {
    if (typeof body.error?.message === 'string' && body.error.message !== '') return body.error.message
    if (Array.isArray(body.issues) && body.issues.length > 0) {
      return body.issues
        .map((issue) => `${issue.field ?? '请求'}：${issue.message ?? '失败'}`)
        .join('\n')
    }
  }
  return `HTTP ${String(status)}`
}

async function readJson(response) {
  let text
  try {
    text = typeof response.text === 'function' ? await response.text() : ''
  } catch (error) {
    return { ok: false, error: `读取响应失败：${messageOf(error)}` }
  }
  if (typeof text === 'string' && text.trim() === '') {
    return { ok: false, error: '响应为空，不是合法 JSON。' }
  }
  try {
    return { ok: true, body: JSON.parse(text) }
  } catch (error) {
    return { ok: false, error: `响应不是合法 JSON：${messageOf(error)}` }
  }
}

async function readBytes(response) {
  if (typeof response.arrayBuffer === 'function') {
    const buffer = await response.arrayBuffer()
    return new Uint8Array(buffer)
  }
  if (typeof response.blob === 'function') {
    const blob = await response.blob()
    if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer())
  }
  if (typeof response.text === 'function') {
    return new TextEncoder().encode(await response.text())
  }
  return new Uint8Array()
}

function headerOf(response, name) {
  const headers = response?.headers
  if (headers === null || headers === undefined) return null
  if (typeof headers.get === 'function') return headers.get(name)
  return null
}

function fileNameFromDisposition(value) {
  if (typeof value !== 'string') return null
  const quoted = /filename="([^"]+)"/i.exec(value)
  if (quoted !== null && quoted[1] !== undefined) return quoted[1]
  const plain = /filename=([^;]+)/i.exec(value)
  return plain !== null && plain[1] !== undefined ? plain[1].trim() : null
}

const activeDialogs = new WeakMap()

async function requestTakeoff(fetchImpl, groupId) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 0, code: null, field: null, error: t('quantityTakeoff.dialog.no-fetch') }
  }
  const filters = typeof groupId === 'number' ? { groupId } : {}
  let response
  try {
    response = await fetchImpl(buildTakeoffUrl(filters, 'both', 'json'), {
      headers: { accept: 'application/json' },
    })
  } catch (error) {
    return { ok: false, status: 0, code: null, field: null, error: messageOf(error) }
  }
  const parsed = await readJson(response)
  if (!parsed.ok) {
    return {
      ok: false,
      status: response?.status ?? 0,
      code: null,
      field: null,
      error: response?.ok === false ? messageFromBody(null, response.status) : parsed.error,
    }
  }
  const body = parsed.body
  if (response.ok !== true) {
    return {
      ok: false,
      status: response.status,
      code: typeof body?.error?.code === 'string' ? body.error.code : null,
      field: typeof body?.error?.field === 'string' ? body.error.field : null,
      error: messageFromBody(body, response.status),
    }
  }
  if (body === null || typeof body !== 'object' || body.ok !== true) {
    return {
      ok: false,
      status: response.status,
      code: null,
      field: null,
      error: '服务端返回的工程量统计响应缺少 ok:true。',
    }
  }
  return { ok: true, body }
}

function isMissingGroupError(result) {
  if (result?.status !== 400) return false
  if (result.code === 'quantity-takeoff-filter-invalid') {
    if (result.field === 'groupId') return true
    if (typeof result.error === 'string' && /groupId|不存在|编组|group/i.test(result.error)) {
      return true
    }
  }
  return typeof result.error === 'string' && /groupId.*不存在|不存在.*groupId/i.test(result.error)
}

function clearNode(node) {
  if (typeof node.replaceChildren === 'function') node.replaceChildren()
  else if (node.childNodes !== undefined) {
    while (node.childNodes.length > 0) node.childNodes.pop()
  }
}

function syncGroupOptions(select, groups, selectedId) {
  const nodes = [el(select.ownerDocument, 'option', { value: '', text: t('quantityTakeoff.dialog.filter.all') })]
  for (const group of groups) {
    nodes.push(
      el(select.ownerDocument, 'option', {
        value: String(group.id),
        text: `${group.name ?? ''} (#${group.id})`.trim(),
      }),
    )
  }
  if (typeof select.replaceChildren === 'function') select.replaceChildren(...nodes)
  else {
    clearNode(select)
    for (const node of nodes) select.append(node)
  }
  select.value =
    typeof selectedId === 'number' && groups.some((group) => group.id === selectedId)
      ? String(selectedId)
      : ''
}

/**
 * 打开工程量统计对话框。
 *
 * @param {object} api 宿主 facade
 * @param {{ fetch?: Function|null, window?: object|null, download?: Function }} [options]
 */
export function openQuantityTakeoffDialog(api, options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {}
  if (api !== null && typeof api === 'object') {
    const existing = activeDialogs.get(api)
    if (existing !== undefined) {
      if (!existing.isClosed()) {
        existing.focus()
        return existing
      }
      activeDialogs.delete(api)
    }
  }
  const fetchImpl =
    settings.fetch !== undefined
      ? settings.fetch
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null
  const win =
    settings.window !== undefined
      ? settings.window
      : typeof window !== 'undefined'
        ? window
        : null
  const downloadImpl = typeof settings.download === 'function' ? settings.download : downloadBytes

  let closed = false
  let disposeStyles = null
  let dialog = null
  const handle = openHostDialog(api, {
    id: QUANTITY_TAKEOFF_DIALOG_ID,
    title: t('quantityTakeoff.dialog.title'),
    size: 'xwide',
    // 非模态：用户可以一边看工程量一边在视口点选构件。
    modal: false,
    className: 'bio-quantity-takeoff-dialog-shell',
    onClose: () => {
      closed = true
      if (api !== null && typeof api === 'object' && activeDialogs.get(api) === dialog) {
        activeDialogs.delete(api)
      }
      if (typeof disposeStyles === 'function') disposeStyles()
      if (typeof settings.onClose === 'function') settings.onClose()
    },
  })
  if (handle === null || handle === undefined) {
    notifyHost(api, t('quantityTakeoff.dialog.no-dialog'), 'error')
    return null
  }
  const doc = handle.root?.ownerDocument ?? globalThis.document
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') {
    try {
      handle.close?.()
    } catch {
      // 关闭异常宿主句柄失败时仍按不可用返回 null。
    }
    notifyHost(api, t('quantityTakeoff.dialog.no-dialog'), 'error')
    return null
  }
  disposeStyles = ensureStyles(api, STYLE_ID, QUANTITY_TAKEOFF_STYLES, doc)

  const state = {
    view: 'summary',
    groupId: null,
    data: null,
    loading: false,
    error: null,
    exporting: false,
    requestSeq: 0,
  }

  const errorNode = el(doc, 'div', {
    class: 'bio-quantity-takeoff-error',
    hidden: true,
    'data-role': 'error',
  })
  const statusNode = el(doc, 'div', {
    class: 'bio-quantity-takeoff-status',
    text: t('quantityTakeoff.dialog.loading'),
    'data-role': 'status',
  })
  const totalsNode = el(doc, 'div', {
    class: 'bio-quantity-takeoff-totals',
    hidden: true,
    'data-role': 'totals',
  })
  const metaNode = el(doc, 'div', {
    class: 'bio-quantity-takeoff-meta',
    hidden: true,
    'data-role': 'meta',
  })
  const skippedTitle = el(doc, 'h4', {
    class: 'bio-quantity-takeoff-skipped-title',
    text: t('quantityTakeoff.dialog.skipped-title', { count: '0' }),
  })
  const skippedList = el(doc, 'ul', {
    class: 'bio-quantity-takeoff-skipped-list',
    'data-role': 'skipped',
  })
  const skippedNode = el(doc, 'div', { class: 'bio-quantity-takeoff-skipped' }, [
    skippedTitle,
    skippedList,
  ])
  const tableWrap = el(doc, 'div', {
    class: 'bio-quantity-takeoff-table-wrap',
    'data-role': 'table',
  })

  const viewSummaryButton = el(doc, 'button', {
    type: 'button',
    class: 'is-active',
    text: t('quantityTakeoff.dialog.view-summary'),
    'data-role': 'view-summary',
    onclick: () => setView('summary'),
  })
  const viewDetailsButton = el(doc, 'button', {
    type: 'button',
    class: '',
    text: t('quantityTakeoff.dialog.view-details'),
    'data-role': 'view-details',
    onclick: () => setView('details'),
  })
  const groupSelect = el(doc, 'select', {
    class: 'bio-quantity-takeoff-select',
    'data-role': 'group',
    onchange: () => {
      const raw = groupSelect.value
      state.groupId = raw === '' ? null : Number(raw)
      void load()
    },
  })
  const refreshButton = el(doc, 'button', {
    type: 'button',
    class: 'bio-quantity-takeoff-btn',
    text: t('quantityTakeoff.dialog.refresh'),
    'data-role': 'refresh',
    onclick: () => {
      void load()
    },
  })
  const exportButton = el(doc, 'button', {
    type: 'button',
    class: 'bio-quantity-takeoff-btn is-primary',
    text: t('quantityTakeoff.dialog.export'),
    'data-role': 'export',
    onclick: () => {
      void exportCsv()
    },
  })

  syncGroupOptions(groupSelect, [], null)

  const root = el(doc, 'div', { class: 'bio-quantity-takeoff-dialog' }, [
    el(doc, 'p', { class: 'bio-quantity-takeoff-hint', text: t('quantityTakeoff.dialog.scope') }),
    el(doc, 'div', { class: 'bio-quantity-takeoff-toolbar' }, [
      el(doc, 'div', { class: 'bio-quantity-takeoff-segmented' }, [
        viewSummaryButton,
        viewDetailsButton,
      ]),
      el(doc, 'label', { class: 'bio-quantity-takeoff-field' }, [
        el(doc, 'span', { text: t('quantityTakeoff.dialog.filter.group') }),
        groupSelect,
      ]),
      refreshButton,
      exportButton,
    ]),
    statusNode,
    errorNode,
    totalsNode,
    metaNode,
    skippedNode,
    tableWrap,
  ])
  if (typeof handle.body.replaceChildren === 'function') handle.body.replaceChildren(root)
  else handle.body.append(root)

  function showError(message) {
    errorNode.textContent = message
    errorNode.hidden = false
    setDialogError(handle, message)
  }

  function clearError() {
    errorNode.textContent = ''
    errorNode.hidden = true
    setDialogError(handle, '')
  }

  function setStatus(message) {
    statusNode.textContent = message
  }

  function setView(view) {
    state.view = view === 'details' ? 'details' : 'summary'
    viewSummaryButton.className = state.view === 'summary' ? 'is-active' : ''
    viewDetailsButton.className = state.view === 'details' ? 'is-active' : ''
    renderTable()
  }

  function selectMembers(memberIds) {
    const ids = []
    for (const raw of memberIds) {
      const id = Number(raw)
      if (Number.isInteger(id) && id > 0 && !ids.includes(id)) ids.push(id)
    }
    if (ids.length === 0) {
      notifyHost(api, t('quantityTakeoff.dialog.no-members'), 'warn')
      return
    }
    let dispatched = false
    try {
      if (
        win !== null &&
        typeof win.dispatchEvent === 'function' &&
        typeof CustomEvent === 'function'
      ) {
        win.dispatchEvent(
          new CustomEvent('bio:struct-select-request', {
            detail: { members: ids, id: ids[0] },
          }),
        )
        dispatched = true
      }
    } catch {
      dispatched = false
    }
    if (!dispatched) {
      notifyHost(api, t('quantityTakeoff.dialog.viewport-missing'), 'warn')
      return
    }
    notifyHost(api, t('quantityTakeoff.dialog.selected', { count: String(ids.length) }), 'info')
  }

  function renderTotals(data) {
    clearNode(totalsNode)
    const totals = data?.totals
    if (totals === null || totals === undefined || typeof totals !== 'object') {
      totalsNode.hidden = true
      return
    }
    const incomplete = totals.surfaceAreaAvailable !== true
    const outerText = incomplete
      ? `${formatTakeoffNumber(totals.outerSurfaceArea)}*`
      : formatTakeoffNumber(totals.outerSurfaceArea)
    const innerText = incomplete
      ? `${formatTakeoffNumber(totals.innerSurfaceArea)}*`
      : formatTakeoffNumber(totals.innerSurfaceArea)
    const cards = [
      ['members', t('quantityTakeoff.dialog.totals.members'), String(totals.memberCount ?? 0)],
      ['outer', t('quantityTakeoff.dialog.totals.outer'), outerText],
      ['inner', t('quantityTakeoff.dialog.totals.inner'), innerText],
      ['volume', t('quantityTakeoff.dialog.totals.volume'), formatTakeoffNumber(totals.volume)],
      [
        'weight',
        t('quantityTakeoff.dialog.totals.weight'),
        totals.massAvailable === true ? formatTakeoffNumber(totals.weight) : t('quantityTakeoff.value.unavailable'),
      ],
      [
        'mass',
        t('quantityTakeoff.dialog.totals.mass'),
        totals.massAvailable === true ? formatTakeoffNumber(totals.mass) : t('quantityTakeoff.value.unavailable'),
      ],
    ]
    totalsNode.append(
      el(doc, 'h4', {
        class: 'bio-quantity-takeoff-totals-title',
        text: t('quantityTakeoff.dialog.totals.title'),
      }),
    )
    for (const [role, label, value] of cards) {
      totalsNode.append(
        el(doc, 'div', { class: 'bio-quantity-takeoff-total', 'data-total': role }, [
          el(doc, 'span', { text: label }),
          el(doc, 'strong', { text: value }),
        ]),
      )
    }
    if (incomplete) {
      totalsNode.append(
        el(doc, 'div', {
          class: 'bio-quantity-takeoff-incomplete',
          text: t('quantityTakeoff.dialog.totals.incomplete'),
        }),
      )
    }
    totalsNode.hidden = false
  }

  function renderMeta(data) {
    const meta = data?.meta
    clearNode(metaNode)
    if (meta === null || meta === undefined || typeof meta !== 'object') {
      metaNode.hidden = true
      return
    }
    const revision =
      meta.revision === null || meta.revision === undefined
        ? t('quantityTakeoff.meta.revision-unavailable')
        : String(meta.revision)
    const lines = [
      t('quantityTakeoff.meta.source', {
        name: meta.documentName || meta.documentGuid || '—',
        revision,
        hash: meta.documentHash || '—',
        generatedAt: meta.generatedAt || '—',
      }),
      t('quantityTakeoff.meta.units'),
    ]
    const excluded = Array.isArray(meta.scope?.excluded) ? meta.scope.excluded.join('；') : ''
    if (excluded !== '') lines.push(t('quantityTakeoff.meta.excluded', { items: excluded }))
    for (const line of lines) {
      metaNode.append(el(doc, 'div', { text: line }))
    }
    metaNode.hidden = false
  }

  function renderSkipped(data) {
    const skipped = Array.isArray(data?.skipped) ? data.skipped : []
    skippedTitle.textContent = t('quantityTakeoff.dialog.skipped-title', {
      count: String(skipped.length),
    })
    clearNode(skippedList)
    if (skipped.length === 0) {
      skippedList.append(
        el(doc, 'li', { class: 'is-info', text: t('quantityTakeoff.dialog.skipped-empty') }),
      )
      return
    }
    for (const item of skipped.slice(0, MAX_SKIPPED_SHOWN)) {
      const severity = item.severity === 'warning' ? 'is-warning' : 'is-error'
      const prefix = item.memberId === undefined ? '' : `构件 #${item.memberId} · `
      skippedList.append(
        el(doc, 'li', {
          class: severity,
          text: `${prefix}${item.code ?? 'unknown'}：${item.message ?? ''}`,
        }),
      )
    }
    if (skipped.length > MAX_SKIPPED_SHOWN) {
      skippedList.append(
        el(doc, 'li', {
          class: 'is-info',
          text: t('quantityTakeoff.dialog.skipped-more', {
            count: String(skipped.length - MAX_SKIPPED_SHOWN),
          }),
        }),
      )
    }
  }

  function selectGroupMembers(groupId) {
    const data = state.data
    const details = Array.isArray(data?.details) ? data.details : []
    const knownGroupIds = new Set(
      (Array.isArray(data?.facets?.groups) ? data.facets.groups : [])
        .map((group) => group?.id)
        .filter((id) => typeof id === 'number'),
    )
    const ids = details
      .filter((detail) =>
        groupId === null
          ? !Array.isArray(detail.groupIds) ||
            !detail.groupIds.some((id) => knownGroupIds.has(id))
          : Array.isArray(detail.groupIds) && detail.groupIds.includes(groupId),
      )
      .map((detail) => detail.memberId)
    selectMembers(ids)
  }

  function renderTable() {
    const data = state.data
    clearNode(tableWrap)
    if (data === null) {
      const text = state.loading
        ? t('quantityTakeoff.dialog.loading')
        : state.error !== null
          ? state.error
          : t('quantityTakeoff.dialog.empty')
      tableWrap.append(
        el(doc, 'div', {
          class: 'bio-quantity-takeoff-empty',
          text,
        }),
      )
      return
    }
    const rows =
      state.view === 'summary'
        ? Array.isArray(data.summary)
          ? data.summary
          : []
        : Array.isArray(data.details)
          ? data.details
          : []
    if (rows.length === 0) {
      tableWrap.append(
        el(doc, 'div', {
          class: 'bio-quantity-takeoff-empty',
          text: t('quantityTakeoff.dialog.empty'),
        }),
      )
      return
    }
    const headerCells =
      state.view === 'summary'
        ? [
            t('quantityTakeoff.col.group'),
            t('quantityTakeoff.col.members'),
            t('quantityTakeoff.col.outer-area'),
            t('quantityTakeoff.col.inner-area'),
            t('quantityTakeoff.col.volume'),
            t('quantityTakeoff.col.weight'),
            t('quantityTakeoff.col.mass'),
          ]
        : [
            t('quantityTakeoff.col.member'),
            t('quantityTakeoff.col.member-kind'),
            t('quantityTakeoff.col.section'),
            t('quantityTakeoff.col.length'),
            t('quantityTakeoff.col.outer-area'),
            t('quantityTakeoff.col.inner-area'),
            t('quantityTakeoff.col.volume'),
            t('quantityTakeoff.col.weight'),
            t('quantityTakeoff.col.mass'),
            t('quantityTakeoff.col.groups'),
          ]
    const table = el(doc, 'table', { class: 'bio-quantity-takeoff-table' }, [
      el(
        doc,
        'thead',
        {},
        [
          el(
            doc,
            'tr',
            {},
            headerCells.map((title) => el(doc, 'th', { text: title })),
          ),
        ],
      ),
    ])
    const tbody = el(doc, 'tbody')
    for (const row of rows) {
      let cells
      let handler
      if (state.view === 'summary') {
        handler = () => selectGroupMembers(row.groupId ?? null)
        const surfaceIncomplete = row.surfaceAreaAvailable !== true
        cells = [
          el(doc, 'td', { class: 'is-wrap', text: `${row.groupName ?? ''}${row.groupId === null ? '' : ` (#${row.groupId})`}` }),
          el(doc, 'td', { class: 'is-numeric', text: String(row.memberCount ?? 0) }),
          el(doc, 'td', {
            class: 'is-numeric',
            text: `${formatTakeoffNumber(row.outerSurfaceArea)}${surfaceIncomplete ? '*' : ''}`,
          }),
          el(doc, 'td', {
            class: 'is-numeric',
            text: `${formatTakeoffNumber(row.innerSurfaceArea)}${surfaceIncomplete ? '*' : ''}`,
          }),
          el(doc, 'td', { class: 'is-numeric', text: formatTakeoffNumber(row.volume) }),
          el(doc, 'td', {
            class: 'is-numeric',
            text: row.massAvailable === true ? formatTakeoffNumber(row.weight) : t('quantityTakeoff.value.unavailable'),
          }),
          el(doc, 'td', {
            class: 'is-numeric',
            text: row.massAvailable === true ? formatTakeoffNumber(row.mass) : t('quantityTakeoff.value.unavailable'),
          }),
        ]
      } else {
        handler = () => selectMembers([row.memberId])
        const memberLabel = row.memberName ? `#${row.memberId} ${row.memberName}` : `#${row.memberId}`
        const materials = Array.isArray(row.materialNames) && row.materialNames.length > 0
          ? row.materialNames.join(' / ')
          : '—'
        const sectionText = `${row.sectionName ?? ''}（${row.sectionId ?? ''}）`
        const groups = Array.isArray(row.groupNames) && row.groupNames.length > 0
          ? row.groupNames.join(' / ')
          : '—'
        const surfaceText = (value) =>
          row.surfaceAreaAvailable === true ? formatTakeoffNumber(value) : t('quantityTakeoff.value.unavailable')
        cells = [
          el(doc, 'td', { class: 'is-wrap', text: memberLabel }),
          el(doc, 'td', { text: memberKindLabel(row.memberKind) }),
          el(doc, 'td', {
            class: 'is-wrap',
            text: `${sectionText} · ${materials}`,
          }),
          el(doc, 'td', {
            class: 'is-numeric',
            text: row.length === null || row.length === undefined ? '—' : formatTakeoffNumber(row.length),
          }),
          el(doc, 'td', { class: 'is-numeric', text: surfaceText(row.outerSurfaceArea) }),
          el(doc, 'td', { class: 'is-numeric', text: surfaceText(row.innerSurfaceArea) }),
          el(doc, 'td', { class: 'is-numeric', text: formatTakeoffNumber(row.volume) }),
          el(doc, 'td', {
            class: 'is-numeric',
            text: row.massAvailable === true ? formatTakeoffNumber(row.weight) : t('quantityTakeoff.value.unavailable'),
          }),
          el(doc, 'td', {
            class: 'is-numeric',
            text: row.massAvailable === true ? formatTakeoffNumber(row.mass) : t('quantityTakeoff.value.unavailable'),
          }),
          el(doc, 'td', { class: 'is-wrap', text: groups }),
        ]
      }
      const tr = el(doc, 'tr', { tabindex: '0', onclick: handler }, cells)
      tr.addEventListener?.('keydown', (event) => {
        if (event?.key === 'Enter' || event?.key === ' ') {
          event.preventDefault?.()
          handler()
        }
      })
      tbody.append(tr)
    }
    table.append(tbody)
    tableWrap.append(table)
  }

  async function load(loadOptions = {}) {
    if (closed) return
    const { allowGroupFallback = true, notice = '' } = loadOptions
    const seq = ++state.requestSeq
    state.loading = true
    state.error = null
    clearError()
    setStatus(t('quantityTakeoff.dialog.loading'))
    if (state.data === null) renderTable()
    const result = await requestTakeoff(fetchImpl, state.groupId)
    if (closed || seq !== state.requestSeq) return
    state.loading = false
    if (!result.ok) {
      if (allowGroupFallback && state.groupId !== null && isMissingGroupError(result)) {
        const missingGroupId = state.groupId
        state.groupId = null
        groupSelect.value = ''
        const resetNotice = t('quantityTakeoff.dialog.group-reset', { id: String(missingGroupId) })
        notifyHost(api, resetNotice, 'warn')
        await load({ allowGroupFallback: false, notice: resetNotice })
        return
      }
      const errorMessage = t('quantityTakeoff.dialog.error', { reason: result.error })
      state.data = null
      state.error = errorMessage
      renderTotals(null)
      renderMeta(null)
      renderSkipped(null)
      setStatus(errorMessage)
      showError(errorMessage)
      renderTable()
      return
    }
    state.error = null
    state.data = result.body
    const groups = Array.isArray(result.body?.facets?.groups) ? result.body.facets.groups : []
    syncGroupOptions(groupSelect, groups, state.groupId)
    const counts = result.body.meta?.counts ?? {}
    const loadedStatus = t('quantityTakeoff.dialog.loaded', {
      members: String(counts.members ?? 0),
      skipped: String(counts.skipped ?? 0),
    })
    setStatus(notice ? `${notice} ${loadedStatus}` : loadedStatus)
    renderTotals(result.body)
    renderMeta(result.body)
    renderSkipped(result.body)
    renderTable()
  }

  async function exportCsv() {
    if (closed || state.exporting) return
    clearError()
    if (state.data === null) {
      notifyHost(api, t('quantityTakeoff.dialog.no-data'), 'warn')
      return
    }
    if (typeof fetchImpl !== 'function') {
      showError(
        t('quantityTakeoff.dialog.export-failed', { reason: t('quantityTakeoff.dialog.no-fetch') }),
      )
      return
    }
    state.exporting = true
    exportButton.disabled = true
    try {
      const view = state.view === 'details' ? 'details' : 'summary'
      const fallbackName =
        view === 'summary' ? 'quantity-takeoff-summary.csv' : 'quantity-takeoff-details.csv'
      const filters = typeof state.groupId === 'number' ? { groupId: state.groupId } : {}
      const fileIO = api?.fileIO
      let target = { kind: 'download' }
      if (fileIO !== null && typeof fileIO === 'object' && typeof fileIO.save === 'function') {
        let chosen
        try {
          chosen = await fileIO.save({ name: fallbackName, mime: 'text/csv', allowPath: true })
        } catch (error) {
          if (closed) return
          showError(t('quantityTakeoff.dialog.export-failed', { reason: messageOf(error) }))
          return
        }
        if (closed) return
        if (chosen === null || chosen === undefined) {
          setStatus(t('quantityTakeoff.dialog.export-cancelled'))
          return
        }
        if (chosen.kind === 'path' && typeof chosen.path === 'string' && chosen.path.trim() !== '') {
          target = { kind: 'path', path: chosen.path.trim() }
        }
      }
      setStatus(t('quantityTakeoff.dialog.exporting'))
      const url = new URLSearchParams(buildTakeoffQuery(filters, view, 'csv'))
      if (target.kind === 'path') {
        url.set('sink', 'path')
        url.set('path', target.path)
        let response
        try {
          response = await fetchImpl(`${QUANTITY_TAKEOFF_ENDPOINT}?${url.toString()}`, {
            headers: { accept: 'application/json' },
          })
        } catch (error) {
          if (closed) return
          showError(t('quantityTakeoff.dialog.export-failed', { reason: messageOf(error) }))
          return
        }
        if (closed) return
        const parsed = await readJson(response)
        if (closed) return
        if (!parsed.ok) {
          showError(t('quantityTakeoff.dialog.export-failed', { reason: parsed.error }))
          return
        }
        if (response?.ok !== true || parsed.body?.ok !== true) {
          showError(
            t('quantityTakeoff.dialog.export-failed', {
              reason: messageFromBody(parsed.body, response?.status ?? 0),
            }),
          )
          return
        }
        const savedPath =
          typeof parsed.body.savedPath === 'string' ? parsed.body.savedPath : target.path
        setStatus(t('quantityTakeoff.dialog.exported', { name: savedPath }))
        return
      }
      let response
      try {
        response = await fetchImpl(`${QUANTITY_TAKEOFF_ENDPOINT}?${url.toString()}`, {
          headers: { accept: 'text/csv' },
        })
      } catch (error) {
        if (closed) return
        showError(t('quantityTakeoff.dialog.export-failed', { reason: messageOf(error) }))
        return
      }
      if (closed) return
      if (response?.ok !== true) {
        let message = `HTTP ${String(response?.status ?? '')}`
        try {
          const parsed = await readJson(response)
          if (closed) return
          if (parsed.ok) message = messageFromBody(parsed.body, response?.status ?? 0)
        } catch {
          if (closed) return
          // 非 JSON 错误体保留 HTTP 状态。
        }
        showError(t('quantityTakeoff.dialog.export-failed', { reason: message }))
        return
      }
      let bytes
      try {
        bytes = await readBytes(response)
      } catch (error) {
        if (closed) return
        showError(t('quantityTakeoff.dialog.export-failed', { reason: messageOf(error) }))
        return
      }
      if (closed) return
      const fileName =
        fileNameFromDisposition(headerOf(response, 'content-disposition')) ?? fallbackName
      const downloaded = downloadImpl({ bytes, fileName, mime: 'text/csv' })
      if (downloaded?.ok !== true) {
        showError(
          t('quantityTakeoff.dialog.export-failed', {
            reason: downloaded?.reason ?? '下载未完成',
          }),
        )
        return
      }
      setStatus(t('quantityTakeoff.dialog.exported', { name: downloaded.fileName ?? fileName }))
    } finally {
      state.exporting = false
      if (!closed) exportButton.disabled = false
    }
  }

  renderSkipped(null)
  void load()

  dialog = {
    id: QUANTITY_TAKEOFF_DIALOG_ID,
    root,
    handle,
    reload: () => load(),
    setView,
    state,
    exportCsv,
    focus: () => {
      if (closed) return
      if (typeof handle.focus === 'function') handle.focus()
      else if (typeof handle.bringToFront === 'function') handle.bringToFront()
      else if (typeof root.focus === 'function') root.focus()
    },
    isClosed: () => closed || handle.closed === true,
    destroy: () => handle.close?.(),
  }
  if (!closed && api !== null && typeof api === 'object') {
    activeDialogs.set(api, dialog)
  }
  return dialog
}
