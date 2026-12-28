/**
 * 材料统计非模态对话框（ADR-0086 §5）。
 *
 * 数据来自 `GET /api/struct/material-takeoff`（同一派生服务）；汇总/明细两个
 * 视图、过滤、未统计/警告、范围说明、刷新与 CSV 导出都在这里。不 import
 * `bio-ui` 或其它插件客户端，只使用宿主 facade、本地 DOM 适配与 `--bio-*` token。
 *
 * 联动视口：点击明细行选中该构件；点击汇总行选中该材料当前过滤结果下的
 * 全部贡献构件。事件契约沿用既有 `bio:struct-select-request`。
 */
import { t } from './i18n.js'
import { downloadBytes } from './download.js'
import { MATERIAL_TAKEOFF_STYLES } from './styles.js'
import {
  el,
  ensureStyles,
  messageOf,
  notifyHost,
  openHostDialog,
  setDialogError,
} from './ui.js'

export const MATERIAL_TAKEOFF_DIALOG_ID = 'struct-material-takeoff.dialog'
const STYLE_ID = 'bio-plugin-struct-material-takeoff.styles'
export const MATERIAL_TAKEOFF_ENDPOINT = '/api/struct/material-takeoff'
const MAX_SKIPPED_SHOWN = 200

const MEMBER_KINDS = ['frame', 'surface', 'solid', 'cable']
const MATERIAL_KINDS = ['concrete', 'steel', 'rebar', 'aluminum', 'timber', 'other']

/** 数值展示：有限数保留 4 位小数；不可用/缺失显示 —（CSV 另行保留 12 位有效数字）。 */
export function formatTakeoffNumber(value, digits = 4) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return value.toFixed(digits)
}

export function memberKindLabel(kind) {
  return t(`materialTakeoff.kind.${kind}`)
}

export function materialKindLabel(kind) {
  return t(`materialTakeoff.material-kind.${kind}`)
}

export function buildTakeoffQuery(filters = {}, view = 'both', format = 'json') {
  const search = new URLSearchParams()
  if (view === 'summary' || view === 'details' || view === 'both') search.set('view', view)
  if (format === 'csv') search.set('format', 'csv')
  for (const key of ['memberKind', 'materialKind', 'sectionId']) {
    const value = filters[key]
    if (typeof value === 'string' && value.trim() !== '') search.set(key, value.trim())
  }
  if (typeof filters.groupId === 'number' && Number.isInteger(filters.groupId) && filters.groupId > 0) {
    search.set('groupId', String(filters.groupId))
  }
  return search.toString()
}

export function buildTakeoffUrl(filters = {}, view = 'both', format = 'json') {
  const query = buildTakeoffQuery(filters, view, format)
  return query === '' ? MATERIAL_TAKEOFF_ENDPOINT : `${MATERIAL_TAKEOFF_ENDPOINT}?${query}`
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

async function requestTakeoff(fetchImpl, filters) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: '宿主没有 fetch；无法读取材料统计。' }
  }
  let response
  try {
    response = await fetchImpl(buildTakeoffUrl(filters, 'both', 'json'), {
      headers: { accept: 'application/json' },
    })
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }
  const parsed = await readJson(response)
  if (!parsed.ok) {
    return { ok: false, error: response?.ok === false ? messageFromBody(null, response.status) : parsed.error }
  }
  const body = parsed.body
  if (response.ok !== true) {
    return { ok: false, error: messageFromBody(body, response.status) }
  }
  if (body === null || typeof body !== 'object' || body.ok !== true) {
    return { ok: false, error: '服务端返回的材料统计响应缺少 ok:true。' }
  }
  return { ok: true, body }
}

function syncSelectOptions(select, options, placeholder) {
  const current = typeof select.value === 'string' ? select.value : ''
  const nodes = []
  const doc = select.ownerDocument
  nodes.push(el(doc, 'option', { value: '', text: placeholder }))
  for (const option of options) {
    nodes.push(el(doc, 'option', { value: option.value, text: option.label }))
  }
  if (typeof select.replaceChildren === 'function') select.replaceChildren(...nodes)
  else {
    select.childNodes = []
    for (const node of nodes) select.append(node)
  }
  const valid = current !== '' && options.some((option) => option.value === current)
  select.value = valid ? current : ''
}

/** 解析当前表单过滤条件（空串表示不筛选）。 */
function filtersFromInputs(inputs) {
  const filters = {}
  const memberKind = inputs.memberKind.value
  if (memberKind !== '') filters.memberKind = memberKind
  const materialKind = inputs.materialKind.value
  if (materialKind !== '') filters.materialKind = materialKind
  const sectionId = inputs.sectionId.value
  if (sectionId !== '') filters.sectionId = sectionId
  const groupId = inputs.groupId.value
  if (groupId !== '') {
    const parsed = Number(groupId)
    if (Number.isInteger(parsed) && parsed > 0) filters.groupId = parsed
  }
  return filters
}

/**
 * 打开材料统计对话框。
 *
 * @param {object} api 宿主 facade
 * @param {{
 *   fetch?: Function|null,
 *   window?: object|null,
 *   download?: Function
 * }} [options]
 */
export function openMaterialTakeoffDialog(api, options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {}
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
  const handle = openHostDialog(api, {
    id: MATERIAL_TAKEOFF_DIALOG_ID,
    title: t('materialTakeoff.dialog.title'),
    size: 'xwide',
    // ADR-0086 §5：非模态，用户可一边看表一边点/选视口构件；modal 缺省即 false。
    modal: false,
    className: 'bio-material-takeoff-dialog-shell',
    onClose: () => {
      closed = true
      if (typeof disposeStyles === 'function') disposeStyles()
    },
  })
  if (handle === null || handle === undefined) {
    notifyHost(api, t('materialTakeoff.dialog.no-dialog'), 'error')
    return null
  }
  const doc = handle.root?.ownerDocument ?? globalThis.document
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') {
    notifyHost(api, t('materialTakeoff.dialog.no-dialog'), 'error')
    return null
  }
  disposeStyles = ensureStyles(api, STYLE_ID, MATERIAL_TAKEOFF_STYLES, doc)

  const state = {
    view: 'summary',
    filters: {},
    data: null,
    loading: false,
    requestSeq: 0,
  }

  const errorNode = el(doc, 'div', {
    class: 'bio-material-takeoff-error',
    hidden: true,
    'data-role': 'error',
  })
  const statusNode = el(doc, 'div', {
    class: 'bio-material-takeoff-status',
    text: t('materialTakeoff.dialog.loading'),
    'data-role': 'status',
  })
  const metaNode = el(doc, 'div', {
    class: 'bio-material-takeoff-meta',
    hidden: true,
    'data-role': 'meta',
  })
  const skippedTitle = el(doc, 'h4', {
    class: 'bio-material-takeoff-skipped-title',
    text: t('materialTakeoff.dialog.skipped-title', { count: '0' }),
  })
  const skippedList = el(doc, 'ul', {
    class: 'bio-material-takeoff-skipped-list',
    'data-role': 'skipped',
  })
  const skippedNode = el(doc, 'div', { class: 'bio-material-takeoff-skipped' }, [
    skippedTitle,
    skippedList,
  ])
  const tableWrap = el(doc, 'div', {
    class: 'bio-material-takeoff-table-wrap',
    'data-role': 'table',
  })

  const viewSummaryButton = el(doc, 'button', {
    type: 'button',
    class: 'is-active',
    text: t('materialTakeoff.dialog.view-summary'),
    'data-role': 'view-summary',
    onclick: () => setView('summary'),
  })
  const viewDetailsButton = el(doc, 'button', {
    type: 'button',
    class: '',
    text: t('materialTakeoff.dialog.view-details'),
    'data-role': 'view-details',
    onclick: () => setView('details'),
  })

  const memberKindSelect = el(doc, 'select', {
    class: 'bio-material-takeoff-select',
    'data-role': 'member-kind',
    onchange: () => {
      state.filters = filtersFromInputs(inputs)
      void load()
    },
  })
  const materialKindSelect = el(doc, 'select', {
    class: 'bio-material-takeoff-select',
    'data-role': 'material-kind',
    onchange: () => {
      state.filters = filtersFromInputs(inputs)
      void load()
    },
  })
  const sectionSelect = el(doc, 'select', {
    class: 'bio-material-takeoff-select',
    'data-role': 'section',
    onchange: () => {
      state.filters = filtersFromInputs(inputs)
      void load()
    },
  })
  const groupSelect = el(doc, 'select', {
    class: 'bio-material-takeoff-select',
    'data-role': 'group',
    onchange: () => {
      state.filters = filtersFromInputs(inputs)
      void load()
    },
  })
  const refreshButton = el(doc, 'button', {
    type: 'button',
    class: 'bio-material-takeoff-btn',
    text: t('materialTakeoff.dialog.refresh'),
    'data-role': 'refresh',
    onclick: () => {
      void load()
    },
  })
  const exportButton = el(doc, 'button', {
    type: 'button',
    class: 'bio-material-takeoff-btn is-primary',
    text: t('materialTakeoff.dialog.export'),
    'data-role': 'export',
    onclick: () => {
      void exportCsv()
    },
  })

  const inputs = {
    memberKind: memberKindSelect,
    materialKind: materialKindSelect,
    sectionId: sectionSelect,
    groupId: groupSelect,
  }

  syncSelectOptions(
    memberKindSelect,
    MEMBER_KINDS.map((kind) => ({ value: kind, label: memberKindLabel(kind) })),
    t('materialTakeoff.dialog.filter.all'),
  )
  syncSelectOptions(
    materialKindSelect,
    MATERIAL_KINDS.map((kind) => ({ value: kind, label: materialKindLabel(kind) })),
    t('materialTakeoff.dialog.filter.all'),
  )
  syncSelectOptions(sectionSelect, [], t('materialTakeoff.dialog.filter.all'))
  syncSelectOptions(groupSelect, [], t('materialTakeoff.dialog.filter.all'))

  const root = el(doc, 'div', { class: 'bio-material-takeoff-dialog' }, [
    el(doc, 'p', { class: 'bio-material-takeoff-hint', text: t('materialTakeoff.dialog.scope') }),
    el(doc, 'div', { class: 'bio-material-takeoff-toolbar' }, [
      el(doc, 'div', { class: 'bio-material-takeoff-segmented' }, [
        viewSummaryButton,
        viewDetailsButton,
      ]),
      el(doc, 'label', { class: 'bio-material-takeoff-field' }, [
        el(doc, 'span', { text: t('materialTakeoff.dialog.filter.member-kind') }),
        memberKindSelect,
      ]),
      el(doc, 'label', { class: 'bio-material-takeoff-field' }, [
        el(doc, 'span', { text: t('materialTakeoff.dialog.filter.material-kind') }),
        materialKindSelect,
      ]),
      el(doc, 'label', { class: 'bio-material-takeoff-field' }, [
        el(doc, 'span', { text: t('materialTakeoff.dialog.filter.section') }),
        sectionSelect,
      ]),
      el(doc, 'label', { class: 'bio-material-takeoff-field' }, [
        el(doc, 'span', { text: t('materialTakeoff.dialog.filter.group') }),
        groupSelect,
      ]),
      refreshButton,
      exportButton,
    ]),
    statusNode,
    errorNode,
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
      notifyHost(api, t('materialTakeoff.dialog.no-members'), 'warn')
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
      notifyHost(api, t('materialTakeoff.dialog.viewport-missing'), 'warn')
      return
    }
    notifyHost(api, t('materialTakeoff.dialog.selected', { count: String(ids.length) }), 'info')
  }

  function renderMeta(data) {
    const meta = data?.meta
    if (meta === null || meta === undefined || typeof meta !== 'object') {
      metaNode.hidden = true
      metaNode.replaceChildren?.()
      return
    }
    const revision =
      meta.revision === null || meta.revision === undefined
        ? t('materialTakeoff.meta.revision-unavailable')
        : String(meta.revision)
    const lines = [
      t('materialTakeoff.meta.source', {
        name: meta.documentName || meta.documentGuid || '—',
        revision,
        hash: meta.documentHash || '—',
        generatedAt: meta.generatedAt || '—',
      }),
      t('materialTakeoff.meta.units'),
    ]
    const excluded = Array.isArray(meta.scope?.excluded) ? meta.scope.excluded.join('；') : ''
    if (excluded !== '') lines.push(t('materialTakeoff.meta.excluded', { items: excluded }))
    metaNode.replaceChildren?.()
    for (const line of lines) {
      metaNode.append(el(doc, 'div', { text: line }))
    }
    metaNode.hidden = false
  }

  function renderSkipped(data) {
    const skipped = Array.isArray(data?.skipped) ? data.skipped : []
    skippedTitle.textContent = t('materialTakeoff.dialog.skipped-title', {
      count: String(skipped.length),
    })
    skippedList.replaceChildren?.()
    if (skipped.length === 0) {
      skippedList.append(
        el(doc, 'li', { class: 'is-info', text: t('materialTakeoff.dialog.skipped-empty') }),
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
          text: t('materialTakeoff.dialog.skipped-more', {
            count: String(skipped.length - MAX_SKIPPED_SHOWN),
          }),
        }),
      )
    }
  }

  function renderTable() {
    const data = state.data
    tableWrap.replaceChildren?.()
    if (data === null) {
      tableWrap.append(
        el(doc, 'div', {
          class: 'bio-material-takeoff-empty',
          text: t('materialTakeoff.dialog.loading'),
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
          class: 'bio-material-takeoff-empty',
          text: t('materialTakeoff.dialog.empty'),
        }),
      )
      return
    }
    const headerCells =
      state.view === 'summary'
        ? [
            t('materialTakeoff.col.material'),
            t('materialTakeoff.col.material-kind'),
            t('materialTakeoff.col.volume'),
            t('materialTakeoff.col.mass'),
            t('materialTakeoff.col.members'),
          ]
        : [
            t('materialTakeoff.col.member'),
            t('materialTakeoff.col.member-kind'),
            t('materialTakeoff.col.section'),
            t('materialTakeoff.col.material'),
            t('materialTakeoff.col.length'),
            t('materialTakeoff.col.area'),
            t('materialTakeoff.col.volume'),
            t('materialTakeoff.col.mass'),
            t('materialTakeoff.col.groups'),
          ]
    const table = el(doc, 'table', { class: 'bio-material-takeoff-table' }, [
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
        const memberIds = (Array.isArray(data.details) ? data.details : [])
          .filter((detail) => detail.materialId === row.materialId)
          .map((detail) => detail.memberId)
        handler = () => selectMembers(memberIds)
        cells = [
          el(doc, 'td', { class: 'is-wrap', text: `${row.materialName ?? ''}（${row.materialId ?? ''}）` }),
          el(doc, 'td', { text: materialKindLabel(row.materialKind) }),
          el(doc, 'td', { class: 'is-numeric', text: formatTakeoffNumber(row.volume) }),
          el(doc, 'td', {
            class: 'is-numeric',
            text: row.massAvailable === true ? formatTakeoffNumber(row.mass) : t('materialTakeoff.value.unavailable'),
          }),
          el(doc, 'td', { class: 'is-numeric', text: String(row.memberCount ?? 0) }),
        ]
      } else {
        handler = () => selectMembers([row.memberId])
        const memberLabel = row.memberName ? `#${row.memberId} ${row.memberName}` : `#${row.memberId}`
        const groups = Array.isArray(row.groupNames) && row.groupNames.length > 0
          ? row.groupNames.join(' / ')
          : '—'
        cells = [
          el(doc, 'td', { class: 'is-wrap', text: memberLabel }),
          el(doc, 'td', { text: memberKindLabel(row.memberKind) }),
          el(doc, 'td', { class: 'is-wrap', text: `${row.sectionName ?? ''}（${row.sectionId ?? ''}）` }),
          el(doc, 'td', {
            class: 'is-wrap',
            text: `${row.materialName ?? ''}（${row.materialId ?? ''}）`,
          }),
          el(doc, 'td', {
            class: 'is-numeric',
            text: row.length === null || row.length === undefined ? '—' : formatTakeoffNumber(row.length),
          }),
          el(doc, 'td', {
            class: 'is-numeric',
            text: row.area === null || row.area === undefined ? '—' : formatTakeoffNumber(row.area),
          }),
          el(doc, 'td', { class: 'is-numeric', text: formatTakeoffNumber(row.volume) }),
          el(doc, 'td', {
            class: 'is-numeric',
            text: row.massAvailable === true ? formatTakeoffNumber(row.mass) : t('materialTakeoff.value.unavailable'),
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

  function syncFacets(data) {
    const sections = Array.isArray(data?.facets?.sections) ? data.facets.sections : []
    syncSelectOptions(
      sectionSelect,
      sections.map((section) => ({
        value: String(section.id),
        label: `${section.id} ${section.name ?? ''}`.trim(),
      })),
      t('materialTakeoff.dialog.filter.all'),
    )
    const groups = Array.isArray(data?.facets?.groups) ? data.facets.groups : []
    syncSelectOptions(
      groupSelect,
      groups.map((group) => ({
        value: String(group.id),
        label: `${group.name ?? ''} (#${group.id})`.trim(),
      })),
      t('materialTakeoff.dialog.filter.all'),
    )
  }

  async function load() {
    if (closed) return
    const seq = ++state.requestSeq
    state.loading = true
    clearError()
    setStatus(t('materialTakeoff.dialog.loading'))
    const result = await requestTakeoff(fetchImpl, state.filters)
    if (closed || seq !== state.requestSeq) return
    state.loading = false
    if (!result.ok) {
      showError(t('materialTakeoff.dialog.error', { reason: result.error }))
      renderTable()
      return
    }
    state.data = result.body
    syncFacets(result.body)
    const counts = result.body.meta?.counts ?? {}
    setStatus(
      t('materialTakeoff.dialog.loaded', {
        members: String(counts.members ?? 0),
        details: String(counts.detailRows ?? 0),
        skipped: String(counts.skipped ?? 0),
      }),
    )
    renderMeta(result.body)
    renderSkipped(result.body)
    renderTable()
  }

  async function exportCsv() {
    if (closed) return
    clearError()
    const view = state.view === 'details' ? 'details' : 'summary'
    const fallbackName = view === 'summary' ? 'material-takeoff-summary.csv' : 'material-takeoff-details.csv'
    const fileIO = api?.fileIO
    let target = { kind: 'download' }
    if (fileIO !== null && typeof fileIO === 'object' && typeof fileIO.save === 'function') {
      let chosen
      try {
        chosen = await fileIO.save({ name: fallbackName, mime: 'text/csv', allowPath: true })
      } catch (error) {
        showError(t('materialTakeoff.dialog.export-failed', { reason: messageOf(error) }))
        return
      }
      if (chosen === null || chosen === undefined) {
        setStatus(t('materialTakeoff.dialog.export-cancelled'))
        return
      }
      if (chosen.kind === 'path' && typeof chosen.path === 'string' && chosen.path.trim() !== '') {
        target = { kind: 'path', path: chosen.path.trim() }
      }
    }
    setStatus(t('materialTakeoff.dialog.exporting'))
    const url = new URLSearchParams(buildTakeoffQuery(state.filters, view, 'csv'))
    if (target.kind === 'path') {
      url.set('sink', 'path')
      url.set('path', target.path)
      let response
      try {
        response = await fetchImpl(`${MATERIAL_TAKEOFF_ENDPOINT}?${url.toString()}`, {
          headers: { accept: 'application/json' },
        })
      } catch (error) {
        showError(t('materialTakeoff.dialog.export-failed', { reason: messageOf(error) }))
        return
      }
      const parsed = await readJson(response)
      if (!parsed.ok) {
        showError(t('materialTakeoff.dialog.export-failed', { reason: parsed.error }))
        return
      }
      if (response?.ok !== true || parsed.body?.ok !== true) {
        showError(
          t('materialTakeoff.dialog.export-failed', {
            reason: messageFromBody(parsed.body, response?.status ?? 0),
          }),
        )
        return
      }
      const savedPath = typeof parsed.body.savedPath === 'string' ? parsed.body.savedPath : target.path
      setStatus(t('materialTakeoff.dialog.exported', { name: savedPath }))
      return
    }
    let response
    try {
      response = await fetchImpl(`${MATERIAL_TAKEOFF_ENDPOINT}?${url.toString()}`, {
        headers: { accept: 'text/csv' },
      })
    } catch (error) {
      showError(t('materialTakeoff.dialog.export-failed', { reason: messageOf(error) }))
      return
    }
    if (response?.ok !== true) {
      let message = `HTTP ${String(response?.status ?? '')}`
      try {
        const parsed = await readJson(response)
        if (parsed.ok) message = messageFromBody(parsed.body, response?.status ?? 0)
      } catch {
        // 非 JSON 错误体保留 HTTP 状态。
      }
      showError(t('materialTakeoff.dialog.export-failed', { reason: message }))
      return
    }
    let bytes
    try {
      bytes = await readBytes(response)
    } catch (error) {
      showError(t('materialTakeoff.dialog.export-failed', { reason: messageOf(error) }))
      return
    }
    const fileName =
      fileNameFromDisposition(headerOf(response, 'content-disposition')) ?? fallbackName
    const downloaded = downloadImpl({ bytes, fileName, mime: 'text/csv' })
    if (downloaded?.ok !== true) {
      showError(
        t('materialTakeoff.dialog.export-failed', {
          reason: downloaded?.reason ?? '下载未完成',
        }),
      )
      return
    }
    setStatus(t('materialTakeoff.dialog.exported', { name: downloaded.fileName ?? fileName }))
  }

  renderTable()
  renderSkipped(null)
  void load()

  return {
    id: MATERIAL_TAKEOFF_DIALOG_ID,
    root,
    handle,
    reload: () => load(),
    setView,
    state,
    exportCsv,
    destroy: () => handle.close?.(),
  }
}
