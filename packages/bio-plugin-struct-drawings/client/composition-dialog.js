/**
 * 「结构体系构成图」/「结构三视图」对话框。
 *
 * 只读当前结构项目（`GET /api/struct/document.json`），在浏览器内生成所选图纸，
 * 预览整页 SVG，并真的触发 SVG/DXF/PNG 文件下载。**不写项目文档、不保存图定义**；
 * 编组选择每次默认全部不选，只记忆非编组参数。两种图种共用同一套选择与导出
 * 流程，但各自保存设置、分别注册对话框 id。
 *
 * 依赖全部可注入（fetch/storage/now/download/renderPng），Node 单测用假 DOM
 * 与假 api 走同一份代码；真实浏览器走宿主 facade 的 `openDialogShell`。
 */

import {
  DEFAULT_AZIMUTH,
  DEFAULT_DRAWING_NAME,
  DEFAULT_DRAWING_NO,
  DEFAULT_ELEVATION,
  DEFAULT_SPACING,
  EXPRESSION,
  ORIENTATION,
  ORIENTATION_CHOICES,
  PAGE_SIZE_CHOICES,
  PNG_DPI_CHOICES,
  buildSystemComposition,
  formatAngle,
  formatInteger,
  formatLength,
  layerLabel,
  listExplicitGroups,
  normalizeExpression,
  pageForPaper,
  todayDate,
} from './composition.js'
import { downloadBlob, sanitizeFileName } from './download.js'
import { pngPixelSize, svgToPngBlob } from './png.js'
import {
  loadSettings,
  loadThreeViewSettings,
  normalizeSettings,
  normalizeThreeViewSettings,
  saveSettings,
  saveThreeViewSettings,
} from './settings.js'
import { t } from './i18n.js'
import { DRAWINGS_STYLES } from './styles.js'
import { el, ensureStyles, openHostDialog, setDialogError } from './ui.js'
import {
  THREE_VIEW_DRAWING_NAME,
  THREE_VIEW_DRAWING_NO,
  buildThreeView,
} from './three-view.js'

/** 同一动作只开一个窗口（宿主 `openDialog*` 的单实例 id）。 */
export const COMPOSITION_DIALOG_ID = 'bio-struct-drawings.composition'
export const THREE_VIEW_DIALOG_ID = 'bio-struct-drawings.three-view'

function findChildWithClass(parent, className) {
  if (parent === null || parent === undefined) return null
  const children = Array.from(parent.childNodes ?? [])
  for (const child of children) {
    if (child === null || child === undefined || child.nodeType !== 1) continue
    if (String(child.className ?? '').split(/\s+/).includes(className)) return child
  }
  return null
}

function notify(api, message, kind) {
  if (api !== null && typeof api === 'object' && typeof api.notify === 'function') {
    api.notify(message, kind)
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function yieldToUi() {
  return new Promise((resolve) => {
    if (typeof setTimeout === 'function') setTimeout(resolve, 0)
    else resolve()
  })
}

function parseErrorMessage(text, status) {
  try {
    const payload = JSON.parse(text)
    const error = payload?.error
    if (typeof error === 'string' && error !== '') return error
    if (error !== null && typeof error === 'object' && typeof error.message === 'string') {
      return error.message
    }
  } catch {
    // 非 JSON 错误正文：下面按 HTTP 状态给出。
  }
  return `HTTP ${status}`
}

/**
 * 打开「结构体系构成图」或「结构三视图」对话框。
 *
 * @param {object} api 客户端插件 facade（`openDialogShell`/`openDialog`、`notify`、可选 `injectStylesOnce`）
 * @param {{
 *   fetch?: Function | null,
 *   storage?: object | null,
 *   now?: Date,
 *   download?: Function,
 *   renderPng?: Function,
 *   BlobCtor?: Function | null,
 *   mode?: 'composition' | 'threeView',
 * }} [options]
 * @returns {object | null} 对话框句柄；宿主没有对话框能力时返回 null。
 */
export function openSystemCompositionDialog(api, options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {}
  const isThreeView = settings.mode === 'threeView'
  const mode = isThreeView
    ? {
        id: THREE_VIEW_DIALOG_ID,
        title: t('drawings.threeView.dialog.title'),
        previewAlt: 'drawings.threeView.preview-alt',
        noDialogError: 'drawings.threeView.error.no-dialog',
        groupHint: 'drawings.threeView.group-hint',
        viewTitle: 'drawings.threeView.view-title',
        viewHint: 'drawings.threeView.view-hint',
        loadSettings: loadThreeViewSettings,
        saveSettings: saveThreeViewSettings,
        defaultTitle: THREE_VIEW_DRAWING_NAME,
        defaultDrawingNo: THREE_VIEW_DRAWING_NO,
        builder: buildThreeView,
      }
    : {
        id: COMPOSITION_DIALOG_ID,
        title: t('drawings.dialog.title'),
        previewAlt: 'drawings.dialog.preview-alt',
        noDialogError: 'drawings.dialog.error.no-dialog',
        groupHint: 'drawings.dialog.group-hint',
        viewTitle: 'drawings.dialog.view-title',
        viewHint: 'drawings.dialog.view-hint',
        loadSettings,
        saveSettings,
        defaultTitle: DEFAULT_DRAWING_NAME,
        defaultDrawingNo: DEFAULT_DRAWING_NO,
        builder: buildSystemComposition,
      }
  const now = settings.now instanceof Date && Number.isFinite(settings.now.getTime()) ? settings.now : new Date()
  const dateNow = () => now
  const fetchImpl =
    settings.fetch === undefined
      ? typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null
      : settings.fetch
  const storage = settings.storage
  const download = typeof settings.download === 'function' ? settings.download : downloadBlob
  const renderPng =
    typeof settings.renderPng === 'function' ? settings.renderPng : svgToPngBlob
  const BlobCtor = settings.BlobCtor === undefined ? globalThis.Blob : settings.BlobCtor
  const initial = mode.loadSettings(storage)

  const state = {
    document: null,
    groups: [],
    layerOrder: [],
    settings: { ...initial },
    date: todayDate(dateNow()),
    built: null,
    diagnostics: [],
    loading: false,
    busy: false,
    stale: true,
    error: '',
    status: t('drawings.dialog.status.loading'),
  }

  let uiReady = false
  let closed = false

  let disposeStyles = null
  let inputVersion = 0

  const handle = openHostDialog(api, {
    id: mode.id,
    title: mode.title,
    size: 'xwide',
    width: 1120,
    height: 760,
    modal: true,
    className: 'bio-drawings-dialog-shell',
    onClose: () => {
      closed = true
      if (uiReady) {
        try {
          const read = readSettingsInputs()
          if (read.ok) mode.saveSettings(storage, read.settings)
        } catch {
          // 关闭时保存失败不打断用户。
        }
      }
      if (typeof disposeStyles === 'function') {
        const dispose = disposeStyles
        disposeStyles = null
        try {
          dispose()
        } catch {
          // 清理失败不影响关闭。
        }
      }
    },
  })
  if (handle === null || handle === undefined) {
    notify(api, t(mode.noDialogError), 'error')
    return null
  }
  if (findChildWithClass(handle.body, 'bio-drawings-dialog') !== null) {
    // 单实例：宿主把已有窗口提到最前，这里不重复挂正文。
    return handle
  }

  const doc = handle.root?.ownerDocument ?? globalThis.document
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') {
    notify(api, t(mode.noDialogError), 'error')
    return null
  }
  disposeStyles = ensureStyles(api, DRAWINGS_STYLES, doc)

  const make = (tag, props = {}, children = []) => el(doc, tag, props, children)

  /* ─────────────────────────── DOM：布局 ─────────────────────────── */

  const statusNode = make('div', {
    class: 'bio-drawings-status',
    text: state.status,
    'data-role': 'status',
  })
  const errorNode = make('div', {
    class: 'bio-drawings-error',
    hidden: true,
    'data-role': 'error',
  })
  const summaryNode = make('div', {
    class: 'bio-drawings-summary',
    hidden: true,
    'data-role': 'summary',
  })
  const diagnosticsNode = make('ul', {
    class: 'bio-drawings-diagnostics',
    hidden: true,
    'data-role': 'diagnostics',
  })

  const groupTotalNode = make('div', { class: 'bio-drawings-hint', 'data-role': 'group-total' })
  const groupListNode = make('div', { class: 'bio-drawings-groups', 'data-role': 'group-list' })
  const layerListNode = make('div', { class: 'bio-drawings-layer-list', 'data-role': 'layer-list' })
  const diagnosticsSection = make('section', { class: 'bio-drawings-section' }, [
    make('h4', { class: 'bio-drawings-section-title', text: t('drawings.dialog.diagnostics') }),
    diagnosticsNode,
  ])

  const preview = make('div', {
    class: 'bio-drawings-preview',
    'aria-label': t(mode.previewAlt),
    'data-role': 'preview',
  })
  const previewPane = make('div', { class: 'bio-drawings-preview-pane' }, [preview])

  /* ── 表达方式 ── */
  const expressionButtons = []
  const expressionRow = make('div', { class: 'bio-drawings-segmented' })
  for (const [value, label] of [
    [EXPRESSION.centerline, t('drawings.dialog.expression.centerline')],
    [EXPRESSION.outline, t('drawings.dialog.expression.outline')],
  ]) {
    const button = make('button', {
      type: 'button',
      text: label,
      'data-role': 'expression',
      'data-value': value,
      onclick: () => {
        state.settings.expression = value
        updateExpressionButtons()
        inputChanged()
      },
    })
    expressionButtons.push({ value, button })
    expressionRow.append(button)
  }

  /* ── 视角/间距 ── */
  const azimuthInput = make('input', {
    class: 'bio-drawings-input',
    type: 'number',
    min: '0',
    max: '360',
    step: '0.1',
    value: String(state.settings.azimuth ?? DEFAULT_AZIMUTH),
    'data-role': 'azimuth',
    oninput: inputChanged,
  })
  const elevationInput = make('input', {
    class: 'bio-drawings-input',
    type: 'number',
    min: '0',
    max: '89',
    step: '0.1',
    value: String(state.settings.elevation ?? DEFAULT_ELEVATION),
    'data-role': 'elevation',
    oninput: inputChanged,
  })
  const spacingInput = make('input', {
    class: 'bio-drawings-input',
    type: 'number',
    min: '0',
    max: '1000',
    step: '1',
    value: String(state.settings.spacing ?? DEFAULT_SPACING),
    'data-role': 'spacing',
    oninput: inputChanged,
  })
  const recommendedButton = make('button', {
    type: 'button',
    class: 'bio-drawings-btn is-compact',
    text: t('drawings.dialog.preset.recommended'),
    onclick: () => {
      azimuthInput.value = '40'
      inputChanged()
    },
  })
  const isometricButton = make('button', {
    type: 'button',
    class: 'bio-drawings-btn is-compact',
    text: t('drawings.dialog.preset.isometric'),
    onclick: () => {
      azimuthInput.value = '45'
      inputChanged()
    },
  })

  /* ── 图面信息 ── */
  const titleInput = make('input', {
    class: 'bio-drawings-input',
    type: 'text',
    maxlength: '80',
    value: state.settings.title,
    'data-role': 'title',
    oninput: inputChanged,
  })
  const numberInput = make('input', {
    class: 'bio-drawings-input',
    type: 'text',
    maxlength: '40',
    value: state.settings.drawingNo,
    'data-role': 'drawing-no',
    oninput: inputChanged,
  })
  const dateInput = make('input', {
    class: 'bio-drawings-input',
    type: 'date',
    value: state.date,
    'data-role': 'date',
    onchange: () => {
      state.date = dateInput.value || todayDate(dateNow())
      inputChanged()
    },
  })
  const dpiHintNode = make('div', { class: 'bio-drawings-hint' })
  const dpiButtons = []
  const dpiRow = make('div', { class: 'bio-drawings-segmented' })
  for (const dpi of PNG_DPI_CHOICES) {
    const button = make('button', {
      type: 'button',
      text: String(dpi),
      'data-role': 'png-dpi',
      'data-value': String(dpi),
      onclick: () => {
        state.settings.pngDpi = dpi
        updateDpiButtons()
        inputChanged()
      },
    })
    dpiButtons.push({ value: dpi, button })
    dpiRow.append(button)
  }

  /* ── 图纸规格 / 方向 ── */
  const pageSizeButtons = []
  const pageSizeRow = make('div', { class: 'bio-drawings-segmented' })
  for (const value of PAGE_SIZE_CHOICES) {
    const button = make('button', {
      type: 'button',
      text: value,
      'data-role': 'page-size',
      'data-value': value,
      onclick: () => {
        state.settings.pageSize = value
        updatePageButtons()
        inputChanged()
      },
    })
    pageSizeButtons.push({ value, button })
    pageSizeRow.append(button)
  }
  const orientationButtons = []
  const orientationRow = make('div', { class: 'bio-drawings-segmented' })
  for (const value of ORIENTATION_CHOICES) {
    const label =
      value === ORIENTATION.landscape
        ? t('drawings.dialog.orientation.landscape')
        : t('drawings.dialog.orientation.portrait')
    const button = make('button', {
      type: 'button',
      text: label,
      'data-role': 'orientation',
      'data-value': value,
      onclick: () => {
        state.settings.orientation = value
        updatePageButtons()
        inputChanged()
      },
    })
    orientationButtons.push({ value, button })
    orientationRow.append(button)
  }
  const pageHintNode = make('div', {
    class: 'bio-drawings-hint',
    'data-role': 'page-hint',
  })

  const groupSectionChildren = [
    make('h4', { class: 'bio-drawings-section-title', text: t('drawings.dialog.group-section') }),
    make('p', { class: 'bio-drawings-hint', text: t(mode.groupHint) }),
    groupTotalNode,
    groupListNode,
  ]
  if (!isThreeView) {
    groupSectionChildren.push(
      make('h4', { class: 'bio-drawings-section-title', text: t('drawings.dialog.selected-title') }),
      make('p', { class: 'bio-drawings-hint', text: t('drawings.dialog.selected-hint') }),
      layerListNode,
    )
  }
  const groupSection = make(
    'section',
    { class: 'bio-drawings-section' },
    groupSectionChildren,
  )

  const viewSectionChildren = [
    make('h4', { class: 'bio-drawings-section-title', text: t(mode.viewTitle) }),
    make('div', { class: 'bio-drawings-field' }, [
      make('span', { text: t('drawings.dialog.expression') }),
      expressionRow,
    ]),
    make('p', { class: 'bio-drawings-hint', text: t('drawings.dialog.expression-hint') }),
  ]
  if (isThreeView) {
    viewSectionChildren.push(
      make('p', { class: 'bio-drawings-hint', text: t(mode.viewHint) }),
    )
  } else {
    viewSectionChildren.push(
      make('div', { class: 'bio-drawings-row' }, [
        make('label', { class: 'bio-drawings-field' }, [
          make('span', { text: t('drawings.dialog.azimuth') }),
          azimuthInput,
        ]),
        make('label', { class: 'bio-drawings-field' }, [
          make('span', { text: t('drawings.dialog.elevation') }),
          elevationInput,
        ]),
      ]),
      make('div', { class: 'bio-drawings-inline' }, [recommendedButton, isometricButton]),
      make('label', { class: 'bio-drawings-field' }, [
        make('span', { text: t('drawings.dialog.spacing') }),
        spacingInput,
      ]),
      make('p', { class: 'bio-drawings-hint', text: t(mode.viewHint) }),
    )
  }
  const viewSection = make(
    'section',
    { class: 'bio-drawings-section' },
    viewSectionChildren,
  )

  const sheetSection = make('section', { class: 'bio-drawings-section' }, [
    make('h4', { class: 'bio-drawings-section-title', text: t('drawings.dialog.sheet-title') }),
    make('div', { class: 'bio-drawings-row' }, [
      make('label', { class: 'bio-drawings-field' }, [
        make('span', { text: t('drawings.dialog.title-label') }),
        titleInput,
      ]),
      make('label', { class: 'bio-drawings-field' }, [
        make('span', { text: t('drawings.dialog.number-label') }),
        numberInput,
      ]),
    ]),
    make('div', { class: 'bio-drawings-row' }, [
      make('label', { class: 'bio-drawings-field' }, [
        make('span', { text: t('drawings.dialog.date-label') }),
        dateInput,
      ]),
      make('div', { class: 'bio-drawings-field' }, [
        make('span', { text: t('drawings.dialog.png-dpi') }),
        dpiRow,
        dpiHintNode,
      ]),
    ]),
    make('div', { class: 'bio-drawings-row' }, [
      make('div', { class: 'bio-drawings-field' }, [
        make('span', { text: t('drawings.dialog.page-size') }),
        pageSizeRow,
      ]),
      make('div', { class: 'bio-drawings-field' }, [
        make('span', { text: t('drawings.dialog.orientation') }),
        orientationRow,
      ]),
    ]),
    pageHintNode,
    make('div', { class: 'bio-drawings-row' }, [
      make('div', { class: 'bio-drawings-field' }, [
        make('span', { text: t('drawings.dialog.drawn-by') }),
        make('div', { class: 'bio-drawings-hint', text: t('drawings.dialog.drawn-by-value') }),
      ]),
    ]),
    make('p', { class: 'bio-drawings-hint', text: t('drawings.dialog.sheet-hint') }),
  ])

  const settingsPane = make('aside', { class: 'bio-drawings-settings' }, [
    statusNode,
    errorNode,
    groupSection,
    viewSection,
    sheetSection,
    summaryNode,
    diagnosticsSection,
  ])
  const layout = make('div', { class: 'bio-drawings-layout' }, [settingsPane, previewPane])
  const root = make('div', { class: 'bio-drawings-dialog' }, [layout])
  handle.body.append(root)
  uiReady = true

  /* ─────────────────────────── 按钮 ─────────────────────────── */

  const generateButton = make('button', {
    type: 'button',
    class: 'bio-drawings-btn primary',
    text: t('drawings.dialog.generate'),
    'data-role': 'generate',
    disabled: true,
    onclick: () => {
      void generate()
    },
  })
  const dxfButton = make('button', {
    type: 'button',
    class: 'bio-drawings-btn',
    text: t('drawings.dialog.export.dxf'),
    'data-role': 'export-dxf',
    disabled: true,
    onclick: () => {
      void exportDxf()
    },
  })
  const pngButton = make('button', {
    type: 'button',
    class: 'bio-drawings-btn',
    text: t('drawings.dialog.export.png'),
    'data-role': 'export-png',
    disabled: true,
    onclick: () => {
      void exportPng()
    },
  })
  const svgButton = make('button', {
    type: 'button',
    class: 'bio-drawings-btn',
    text: t('drawings.dialog.export.svg'),
    'data-role': 'export-svg',
    disabled: true,
    onclick: () => {
      void exportSvg()
    },
  })
  const closeButton = make('button', {
    type: 'button',
    class: 'bio-drawings-btn',
    text: t('drawings.dialog.close'),
    'data-role': 'close',
    onclick: () => {
      if (typeof handle.close === 'function') handle.close()
    },
  })
  const footer = handle.footer ?? handle.root
  if (footer !== null && footer !== undefined && typeof footer.append === 'function') {
    footer.append(closeButton, generateButton, dxfButton, pngButton, svgButton)
  }

  /* ─────────────────────────── 状态与渲染 ─────────────────────────── */

  function setError(message) {
    state.error = message ?? ''
    errorNode.textContent = state.error
    errorNode.hidden = state.error === ''
    setDialogError(handle, state.error)
  }

  function setStatus(message) {
    state.status = message
    statusNode.textContent = message
  }

  function renderPlaceholder(message) {
    preview.replaceChildren(
      make('div', { class: 'bio-drawings-preview-empty', text: message }),
    )
  }

  function updateExpressionButtons() {
    for (const { value, button } of expressionButtons) {
      const active = value === state.settings.expression
      button.className = active
        ? 'bio-drawings-btn is-active'
        : 'bio-drawings-btn'
      button.setAttribute('aria-pressed', active ? 'true' : 'false')
    }
  }

  function updatePageButtons() {
    for (const { value, button } of pageSizeButtons) {
      const active = value === state.settings.pageSize
      button.className = active
        ? 'bio-drawings-btn is-active'
        : 'bio-drawings-btn'
      button.setAttribute('aria-pressed', active ? 'true' : 'false')
    }
    for (const { value, button } of orientationButtons) {
      const active = value === state.settings.orientation
      button.className = active
        ? 'bio-drawings-btn is-active'
        : 'bio-drawings-btn'
      button.setAttribute('aria-pressed', active ? 'true' : 'false')
    }
    const page = pageForPaper(state.settings.pageSize, state.settings.orientation)
    const orientation =
      page.orientation === ORIENTATION.landscape
        ? t('drawings.dialog.orientation.landscape')
        : t('drawings.dialog.orientation.portrait')
    pageHintNode.textContent = t('drawings.dialog.page-hint', {
      size: page.size,
      orientation,
      width: page.widthMm,
      height: page.heightMm,
    })
  }

  function updateDpiButtons() {
    for (const { value, button } of dpiButtons) {
      const active = value === state.settings.pngDpi
      button.className = active ? 'bio-drawings-btn is-active' : 'bio-drawings-btn'
      button.setAttribute('aria-pressed', active ? 'true' : 'false')
    }
    const page = pageForPaper(state.settings.pageSize, state.settings.orientation)
    const { width, height, dpi } = pngPixelSize(state.settings.pngDpi, page)
    dpiHintNode.textContent = `${dpi} dpi · ${width} × ${height} px`
  }

  function hasSelectableGroup() {
    return state.groups.some((group) => !group.disabled)
  }

  function updateButtons() {
    generateButton.disabled = state.loading || state.busy || !hasSelectableGroup()
    const canExport =
      state.built !== null &&
      state.layerOrder.length > 0 &&
      state.loading !== true &&
      state.busy !== true
    dxfButton.disabled = !canExport
    pngButton.disabled = !canExport
    svgButton.disabled = !canExport
  }

  function renderSummary() {
    if (state.built === null) {
      summaryNode.hidden = true
      summaryNode.textContent = ''
      return
    }
    const stats = state.built.stats
    summaryNode.hidden = false
    summaryNode.textContent = t('drawings.dialog.summary', {
      groups: stats.drawnGroups,
      members: formatInteger(stats.drawnMembers),
      length: formatLength(stats.totalLengthM),
      nonFrame: formatInteger(stats.nonFrameSkipped),
      duplicates: formatInteger(stats.duplicateMembers),
    })
  }

  function renderDiagnostics() {
    const items = Array.isArray(state.diagnostics) ? state.diagnostics : []
    diagnosticsNode.replaceChildren()
    if (items.length === 0) {
      diagnosticsNode.hidden = true
      diagnosticsSection.hidden = true
      return
    }
    diagnosticsNode.hidden = false
    diagnosticsSection.hidden = false
    const shown = items.slice(0, 30)
    for (const item of shown) {
      const severity = item.severity === 'warn' ? 'is-warn' : 'is-info'
      diagnosticsNode.append(
        make('li', { class: severity, text: item.message ?? '' }),
      )
    }
    if (items.length > shown.length) {
      diagnosticsNode.append(
        make('li', {
          class: 'is-info',
          text: t('drawings.dialog.diagnostics-more', { count: items.length - shown.length }),
        }),
      )
    }
  }

  function renderGroups() {
    groupListNode.replaceChildren()
    if (state.loading) {
      groupListNode.append(
        make('div', { class: 'bio-drawings-loading', text: t('drawings.dialog.loading-groups') }),
      )
      return
    }
    if (state.groups.length === 0) {
      groupListNode.append(
        make('div', { class: 'bio-drawings-empty-selection', text: t('drawings.dialog.empty-groups') }),
      )
      return
    }
    for (const group of state.groups) {
      const checked = state.layerOrder.includes(group.key)
      const checkbox = make('input', {
        type: 'checkbox',
        checked,
        disabled: group.disabled,
        'data-group-checkbox': group.key,
        'aria-label': group.name,
        onchange: (event) => {
          const target = event?.target ?? checkbox
          if (target.checked) {
            if (!group.disabled && !state.layerOrder.includes(group.key)) {
              state.layerOrder.push(group.key)
            }
          } else {
            state.layerOrder = state.layerOrder.filter((key) => key !== group.key)
          }
          inputChanged()
          renderGroups()
          renderOrder()
        },
      })
      const metaParts = [
        t('drawings.dialog.group-count', {
          total: formatInteger(group.memberCount),
          frame: formatInteger(group.frameCount),
        }),
      ]
      if (group.disabled) metaParts.unshift(t('drawings.dialog.group-disabled'))
      const label = make(
        'label',
        {
          class: `bio-drawings-group${group.disabled ? ' is-disabled' : ''}`,
          'data-group-row': group.key,
        },
        [
          checkbox,
          make('span', { class: 'bio-drawings-group-body' }, [
            make('span', { class: 'bio-drawings-group-name', text: group.name }),
            make('span', { class: 'bio-drawings-group-meta', text: metaParts.join(' · ') }),
            ...(group.hasNonFrame && !group.disabled
              ? [
                  make('span', {
                    class: 'bio-drawings-group-warn',
                    text: t('drawings.dialog.group-nonframe', {
                      count: formatInteger(group.nonFrameCount),
                    }),
                  }),
                ]
              : []),
          ]),
        ],
      )
      groupListNode.append(label)
    }
  }

  function moveLayer(key, delta) {
    const index = state.layerOrder.indexOf(key)
    if (index < 0) return
    const target = index + delta
    if (target < 0 || target >= state.layerOrder.length) return
    const next = [...state.layerOrder]
    next[index] = next[target]
    next[target] = key
    state.layerOrder = next
    inputChanged()
    renderOrder()
  }

  function removeLayer(key) {
    state.layerOrder = state.layerOrder.filter((item) => item !== key)
    inputChanged()
    renderGroups()
    renderOrder()
  }

  function renderOrder() {
    layerListNode.replaceChildren()
    if (state.layerOrder.length === 0) {
      layerListNode.append(
        make('div', {
          class: 'bio-drawings-empty-selection',
          text: t('drawings.dialog.selected-empty'),
        }),
      )
      return
    }
    const byKey = new Map(state.groups.map((group) => [group.key, group]))
    state.layerOrder.forEach((key, index) => {
      const group = byKey.get(key)
      if (group === undefined) return
      const upButton = make('button', {
        type: 'button',
        class: 'bio-drawings-btn is-compact',
        text: '↑',
        title: t('drawings.dialog.move-up'),
        'aria-label': `${t('drawings.dialog.move-up')} ${group.name}`,
        disabled: index === state.layerOrder.length - 1,
        onclick: () => moveLayer(key, 1),
      })
      const downButton = make('button', {
        type: 'button',
        class: 'bio-drawings-btn is-compact',
        text: '↓',
        title: t('drawings.dialog.move-down'),
        'aria-label': `${t('drawings.dialog.move-down')} ${group.name}`,
        disabled: index === 0,
        onclick: () => moveLayer(key, -1),
      })
      const removeButton = make('button', {
        type: 'button',
        class: 'bio-drawings-btn is-compact',
        text: '×',
        title: t('drawings.dialog.remove'),
        'aria-label': `${t('drawings.dialog.remove')} ${group.name}`,
        onclick: () => removeLayer(key),
      })
      layerListNode.append(
        make(
          'div',
          {
            class: 'bio-drawings-layer',
            'data-layer-key': key,
            'data-layer-index': String(index),
          },
          [
            make('span', { class: 'bio-drawings-layer-code', text: layerLabel(index) }),
            make('span', { class: 'bio-drawings-layer-name', text: group.name }),
            make('span', { class: 'bio-drawings-layer-actions' }, [
              downButton,
              upButton,
              removeButton,
            ]),
          ],
        ),
      )
    })
  }

  /* ─────────────────────────── 设置读写 ─────────────────────────── */

  function readSettingsInputs() {
    if (isThreeView) {
      return {
        ok: true,
        settings: normalizeThreeViewSettings({
          expression: state.settings.expression,
          pngDpi: state.settings.pngDpi,
          pageSize: state.settings.pageSize,
          orientation: state.settings.orientation,
          title: titleInput.value,
          drawingNo: numberInput.value,
        }),
      }
    }
    const rawAzimuth = String(azimuthInput.value ?? '').trim()
    const rawElevation = String(elevationInput.value ?? '').trim()
    const rawSpacing = String(spacingInput.value ?? '').trim()
    const azimuth = rawAzimuth === '' ? NaN : Number(rawAzimuth)
    const elevation = rawElevation === '' ? NaN : Number(rawElevation)
    const spacing = rawSpacing === '' ? NaN : Number(rawSpacing)
    if (!Number.isFinite(azimuth) || azimuth < 0 || azimuth > 360) {
      return { ok: false, error: t('drawings.dialog.error.azimuth') }
    }
    if (!Number.isFinite(elevation) || elevation < 0 || elevation > 89) {
      return { ok: false, error: t('drawings.dialog.error.elevation') }
    }
    if (!Number.isFinite(spacing) || spacing < 0 || spacing > 1000) {
      return { ok: false, error: t('drawings.dialog.error.spacing') }
    }
    return {
      ok: true,
      settings: normalizeSettings({
        expression: state.settings.expression,
        azimuth,
        elevation,
        spacing,
        pngDpi: state.settings.pngDpi,
        pageSize: state.settings.pageSize,
        orientation: state.settings.orientation,
        title: titleInput.value,
        drawingNo: numberInput.value,
      }),
    }
  }

  function persistSettings() {
    const read = readSettingsInputs()
    if (read.ok) mode.saveSettings(storage, read.settings)
  }

  function inputChanged() {
    inputVersion += 1
    state.stale = true
    if (state.error !== '' && state.document !== null) setError('')
    if (state.built !== null) setStatus(t('drawings.dialog.status.stale'))
    updateButtons()
    updateExpressionButtons()
    updatePageButtons()
    updateDpiButtons()
    persistSettings()
  }

  /* ─────────────────────────── 生成与导出 ─────────────────────────── */

  async function generate() {
    if (state.busy || closed) return null
    setError('')
    if (state.document === null) {
      setError(t('drawings.dialog.error.no-document'))
      return null
    }
    if (state.layerOrder.length === 0) {
      setError(t('drawings.dialog.error.no-selection'))
      return null
    }
    const read = readSettingsInputs()
    if (!read.ok) {
      setError(read.error)
      return null
    }
    const startedVersion = inputVersion
    const snapshotDoc = state.document
    const snapshotOrder = [...state.layerOrder]
    const snapshotSettings = { ...read.settings }
    const snapshotDate = dateInput.value || todayDate(dateNow())
    state.settings = snapshotSettings
    state.date = snapshotDate
    state.busy = true
    setStatus(t('drawings.dialog.status.generating'))
    updateButtons()
    await yieldToUi()
    if (closed) {
      state.busy = false
      return null
    }
    try {
      const result = mode.builder({
        document: snapshotDoc,
        groupOrder: snapshotOrder,
        expression: normalizeExpression(snapshotSettings.expression),
        pageSize: snapshotSettings.pageSize,
        orientation: snapshotSettings.orientation,
        title: snapshotSettings.title,
        drawingNo: snapshotSettings.drawingNo,
        date: snapshotDate,
        ...(isThreeView
          ? {}
          : {
              azimuth: snapshotSettings.azimuth,
              elevation: snapshotSettings.elevation,
              spacing: snapshotSettings.spacing,
            }),
      })
      if (closed) return null
      state.diagnostics = result.diagnostics ?? []
      renderDiagnostics()
      const unchanged = inputVersion === startedVersion
      if (result.ok !== true) {
        state.built = null
        state.stale = !unchanged
        renderSummary()
        const message = result.error ?? t('drawings.dialog.error.no-selection')
        setError(message)
        setStatus(message)
        renderPlaceholder(message)
        return null
      }
      state.built = result
      state.stale = !unchanged
      state.date = result.stats.date ?? snapshotDate
      preview.innerHTML = result.svg
      renderSummary()
      setStatus(
        unchanged ? t('drawings.dialog.status.generated') : t('drawings.dialog.status.stale'),
      )
      setError('')
      mode.saveSettings(storage, snapshotSettings)
      return result
    } catch (error) {
      if (closed) return null
      state.built = null
      state.stale = inputVersion !== startedVersion
      const message = messageOf(error)
      setError(message)
      setStatus(message)
      renderSummary()
      renderPlaceholder(message)
      return null
    } finally {
      state.busy = false
      if (!closed) updateButtons()
    }
  }

  async function ensureBuilt() {
    if (state.built !== null && state.stale !== true) return state.built
    return await generate()
  }

  function exportFileName(extension, dpi, settingsSnapshot = state.settings, dateSnapshot = state.date) {
    const settingsValue = settingsSnapshot
    const parts = [
      state.document?.name ?? '',
      settingsValue.title ?? mode.defaultTitle,
      settingsValue.drawingNo ?? mode.defaultDrawingNo,
      settingsValue.expression === EXPRESSION.outline ? 'outline' : 'centerline',
    ]
    const page = pageForPaper(settingsValue.pageSize, settingsValue.orientation)
    if (page.size !== 'A3' || page.orientation !== ORIENTATION.portrait) {
      parts.push(`${page.size}-${page.orientation}`)
    }
    if (!isThreeView) {
      parts.push(`az${formatAngle(settingsValue.azimuth)}`, `el${formatAngle(settingsValue.elevation)}`)
    }
    if (dpi !== undefined) parts.push(`${dpi}dpi`)
    parts.push(dateSnapshot)
    const rawStem = parts.filter((part) => String(part).trim() !== '').join('-')
    const ext = `.${extension}`
    return sanitizeFileName(
      `${rawStem}${ext}`,
      `${isThreeView ? 'three-view' : 'system-composition'}${ext}`,
    )
  }

  async function deliver(blob, fileName) {
    if (closed) return false
    let result
    try {
      result = await download({ blob, fileName })
    } catch (error) {
      result = { ok: false, reason: messageOf(error) }
    }
    if (closed) return false
    if (result !== null && typeof result === 'object' && result.ok === false) {
      const message = t('drawings.dialog.error.download', {
        reason: result.reason ?? '',
      })
      setError(message)
      setStatus(message)
      return false
    }
    const savedName =
      result !== null && typeof result === 'object' && typeof result.fileName === 'string'
        ? result.fileName
        : fileName
    setError('')
    const message = t('drawings.dialog.status.exported', { name: savedName })
    setStatus(message)
    notify(api, message, 'info')
    return true
  }

  async function exportDxf() {
    const built = await ensureBuilt()
    if (built === null || built === undefined || closed) return
    if (typeof BlobCtor !== 'function') {
      setError(t('drawings.dialog.error.download', { reason: 'Blob' }))
      return
    }
    const blob = new BlobCtor([built.dxf], { type: 'application/dxf;charset=utf-8' })
    await deliver(blob, exportFileName('dxf'))
  }

  async function exportSvg() {
    const built = await ensureBuilt()
    if (built === null || built === undefined || closed) return
    if (typeof BlobCtor !== 'function') {
      setError(t('drawings.dialog.error.download', { reason: 'Blob' }))
      return
    }
    const blob = new BlobCtor([built.svg], { type: 'image/svg+xml;charset=utf-8' })
    await deliver(blob, exportFileName('svg'))
  }

  async function exportPng() {
    const built = await ensureBuilt()
    if (built === null || built === undefined || closed) return
    if (state.busy) return
    const dpiSnapshot = state.settings.pngDpi
    const settingsSnapshot = { ...state.settings }
    const pageSnapshot = pageForPaper(
      settingsSnapshot.pageSize,
      settingsSnapshot.orientation,
    )
    const dateSnapshot = state.date
    const targetFileName = exportFileName('png', dpiSnapshot, settingsSnapshot, dateSnapshot)
    state.busy = true
    setError('')
    setStatus(t('drawings.dialog.status.exporting-png', { dpi: dpiSnapshot }))
    updateButtons()
    try {
      const blob = await renderPng(built.svg, {
        dpi: dpiSnapshot,
        page: pageSnapshot,
      })
      if (closed) return
      if (typeof BlobCtor === 'function' && blob instanceof BlobCtor) {
        await deliver(blob, targetFileName)
      } else if (blob !== null && typeof blob === 'object') {
        await deliver(blob, targetFileName)
      } else {
        setError(t('drawings.dialog.error.png', { reason: t('drawings.dialog.error.png-no-data') }))
      }
    } catch (error) {
      if (closed) return
      const message = t('drawings.dialog.error.png', { reason: messageOf(error) })
      setError(message)
      setStatus(message)
    } finally {
      state.busy = false
      if (!closed) updateButtons()
    }
  }

  /* ─────────────────────────── 载入当前文档 ─────────────────────────── */

  async function loadDocument() {
    state.loading = true
    state.document = null
    state.groups = []
    state.layerOrder = []
    state.built = null
    state.diagnostics = []
    state.stale = true
    updateButtons()
    setError('')
    setStatus(t('drawings.dialog.status.loading'))
    groupTotalNode.textContent = t('drawings.dialog.group-total', { count: '…' })
    groupListNode.replaceChildren()
    groupListNode.append(
      make('div', { class: 'bio-drawings-loading', text: t('drawings.dialog.loading-groups') }),
    )
    layerListNode.replaceChildren()
    renderDiagnostics()
    renderSummary()
    renderPlaceholder(t('drawings.dialog.loading-preview'))
    updateExpressionButtons()
    updatePageButtons()
    updateDpiButtons()
    if (closed) return

    try {
      if (fetchImpl === null || typeof fetchImpl !== 'function') {
        throw new Error(t('drawings.dialog.error.no-fetch'))
      }
      const response = await fetchImpl('/api/struct/document.json', {
        headers: { accept: 'application/json' },
      })
      let text = ''
      if (typeof response?.text === 'function') text = await response.text()
      else if (typeof response?.json === 'function') text = JSON.stringify(await response.json())
      if (response?.ok !== true) {
        throw new Error(parseErrorMessage(text, response?.status ?? 0))
      }
      let document
      try {
        document = JSON.parse(text)
      } catch {
        throw new Error(t('drawings.dialog.error.document-invalid'))
      }
      if (
        document === null ||
        typeof document !== 'object' ||
        !Array.isArray(document.members) ||
        !Array.isArray(document.joints) ||
        !Array.isArray(document.groups)
      ) {
        throw new Error(t('drawings.dialog.error.document-invalid'))
      }
      if (closed) return
      state.document = document
      state.groups = listExplicitGroups(document)
      state.layerOrder = []
      state.loading = false
      groupTotalNode.textContent = t('drawings.dialog.group-total', {
        count: formatInteger(document.members.length),
      })
      renderGroups()
      renderOrder()
      setStatus(t('drawings.dialog.status.ready'))
      if (state.groups.length === 0) {
        renderPlaceholder(t('drawings.dialog.empty-groups'))
        setStatus(t('drawings.dialog.empty-groups'))
      } else if (!hasSelectableGroup()) {
        renderPlaceholder(t('drawings.dialog.empty-frame-groups'))
        setStatus(t('drawings.dialog.empty-frame-groups'))
      } else {
        renderPlaceholder(t('drawings.dialog.empty-preview'))
      }
      updateButtons()
    } catch (error) {
      if (closed) return
      state.loading = false
      state.document = null
      state.groups = []
      state.layerOrder = []
      const raw = messageOf(error)
      const message = raw.startsWith(t('drawings.dialog.error.document-invalid'))
        ? raw
        : raw.startsWith('HTTP ')
          ? raw
          : t('drawings.dialog.error.read', { message: raw })
      setError(message)
      setStatus(message)
      groupListNode.replaceChildren(
        make('div', { class: 'bio-drawings-empty-selection', text: message }),
      )
      layerListNode.replaceChildren()
      groupTotalNode.textContent = ''
      renderDiagnostics()
      renderSummary()
      renderPlaceholder(message)
      updateButtons()
    }
  }

  // 初始外观
  updateExpressionButtons()
  updatePageButtons()
  updateDpiButtons()
  setStatus(t('drawings.dialog.status.loading'))
  updateButtons()
  renderPlaceholder(t('drawings.dialog.loading-preview'))
  if (dateNow() instanceof Date) {
    dateInput.value = state.date
  }
  void loadDocument()

  return handle
}

/** 打开「结构三视图」对话框（与体系构成共用对话框实现）。 */
export function openThreeViewDialog(api, options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  return openSystemCompositionDialog(api, { ...source, mode: 'threeView' })
}
