/**
 * 光伏布置面板（ADR-0108 M0）。
 *
 * 面板只编辑**第一块平屋面**的矩形尺寸与**第一组阵列**的参数；其余项目实体
 * 由 `bio-pv-core` 保持，M0 暂不开放多实体选择。每次修改提交候选项目，校验
 * 通过后使用服务端归一化结果，失败时保留上一个有效项目并显示诊断。
 */
import { subscribeLocale, t } from './i18n.js'
import { isEditableOriginRectSurface } from './project-state.js'
import { PV_LAYOUT_STYLES } from './styles.js'

export const PV_LAYOUT_PANEL_ID = 'bio-plugin-pv-layout.project'

function element(doc, tag, className) {
  const node = doc.createElement(tag)
  if (className !== undefined && className !== '') node.className = className
  return node
}

function labelRow(doc, label, control) {
  const row = element(doc, 'label', 'bio-pv-row')
  const text = element(doc, 'span', 'bio-pv-label')
  text.textContent = label
  row.append(text, control)
  return { row, label: text }
}

function inputNumber(doc, min, step) {
  const input = element(doc, 'input', 'bio-pv-input')
  input.type = 'number'
  if (min !== undefined) input.min = String(min)
  input.step = String(step ?? 1)
  return input
}

function parseNumberInput(value) {
  if (typeof value !== 'string') return Number.NaN
  return value.trim() === '' ? Number.NaN : Number(value)
}

function boundingSize(surface) {
  const outline = surface?.outline
  if (!Array.isArray(outline) || outline.length === 0) {
    return { width: 0, height: 0 }
  }
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let index = 0; index < outline.length; index += 1) {
    const point = outline[index]
    const x = point[0]
    const y = point[1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return {
    width: maxX - minX,
    height: maxY - minY,
  }
}

/**
 * @param {{
 *   session: ReturnType<import('./project-state.js').createPvProjectSession>,
 *   onNew: () => Promise<unknown> | unknown,
 *   onOpen: () => Promise<unknown> | unknown,
 *   onSave: () => Promise<unknown> | unknown,
 *   injectStylesOnce?: ((id: string, css: string) => unknown) | null,
 * }} options
 */
export function createPvLayoutPanel(options) {
  const session = options?.session
  if (session === null || typeof session !== 'object' || typeof session.subscribe !== 'function') {
    throw new TypeError('createPvLayoutPanel 需要 pv 项目会话。')
  }
  const onNew = typeof options.onNew === 'function' ? options.onNew : () => {}
  const onOpen = typeof options.onOpen === 'function' ? options.onOpen : () => {}
  const onSave = typeof options.onSave === 'function' ? options.onSave : () => {}

  return {
    id: PV_LAYOUT_PANEL_ID,
    get title() {
      return t('pv.layout.title')
    },
    slot: 'right',
    group: 'analysis',
    order: 41,
    mount(container) {
      const doc = container?.ownerDocument ?? globalThis.document
      if (doc === null || typeof doc?.createElement !== 'function') {
        throw new TypeError('光伏项目面板需要 DOM 容器。')
      }
      if (typeof options.injectStylesOnce === 'function') {
        options.injectStylesOnce('bio-plugin-pv-layout.styles', PV_LAYOUT_STYLES)
      }

      const root = element(doc, 'div', 'bio-pv-panel')
      root.dataset.role = 'pv-layout-panel'

      const headline = element(doc, 'h3', 'bio-pv-headline')
      headline.textContent = t('pv.layout.headline')
      root.append(headline)

      const note = element(doc, 'p', 'bio-pv-note')
      note.textContent = t('pv.layout.note')
      root.append(note)

      const projectMeta = element(doc, 'p', 'bio-pv-meta')
      projectMeta.dataset.role = 'pv-project-meta'
      root.append(projectMeta)

      const fileSection = element(doc, 'section', 'bio-pv-section')
      const fileTitle = element(doc, 'h4', 'bio-pv-section-title')
      fileTitle.textContent = t('pv.layout.file-section')
      const actions = element(doc, 'div', 'bio-pv-actions')
      const buttonNew = element(doc, 'button', 'bio-pv-button')
      buttonNew.type = 'button'
      buttonNew.textContent = t('pv.layout.btn-new')
      buttonNew.dataset.action = 'new'
      const buttonOpen = element(doc, 'button', 'bio-pv-button')
      buttonOpen.type = 'button'
      buttonOpen.textContent = t('pv.layout.btn-open')
      buttonOpen.dataset.action = 'open'
      const buttonSave = element(doc, 'button', 'bio-pv-button')
      buttonSave.type = 'button'
      buttonSave.textContent = t('pv.layout.btn-save')
      buttonSave.dataset.action = 'save'
      actions.append(buttonNew, buttonOpen, buttonSave)
      fileSection.append(fileTitle, actions)
      root.append(fileSection)

      const roofSection = element(doc, 'section', 'bio-pv-section')
      const roofTitle = element(doc, 'h4', 'bio-pv-section-title')
      roofTitle.textContent = t('pv.layout.roof-section')
      const roofWidth = inputNumber(doc, 0.1, 0.1)
      roofWidth.dataset.field = 'roof-width-m'
      const roofHeight = inputNumber(doc, 0.1, 0.1)
      roofHeight.dataset.field = 'roof-height-m'
      const roofHint = element(doc, 'p', 'bio-pv-note')
      roofHint.dataset.role = 'pv-roof-hint'
      roofHint.hidden = true
      const roofWidthRow = labelRow(doc, t('pv.layout.roof-width'), roofWidth)
      const roofHeightRow = labelRow(doc, t('pv.layout.roof-height'), roofHeight)
      roofSection.append(
        roofTitle,
        roofWidthRow.row,
        roofHeightRow.row,
        roofHint,
      )
      root.append(roofSection)

      const arraySection = element(doc, 'section', 'bio-pv-section')
      const arrayTitle = element(doc, 'h4', 'bio-pv-section-title')
      arrayTitle.textContent = t('pv.layout.array-section')
      const columns = inputNumber(doc, 1, 1)
      columns.dataset.field = 'array-columns'
      const rows = inputNumber(doc, 1, 1)
      rows.dataset.field = 'array-rows'
      const orientation = element(doc, 'select', 'bio-pv-select')
      orientation.dataset.field = 'array-orientation'
      const portraitOption = element(doc, 'option')
      portraitOption.value = 'portrait'
      portraitOption.textContent = t('pv.layout.portrait')
      const landscapeOption = element(doc, 'option')
      landscapeOption.value = 'landscape'
      landscapeOption.textContent = t('pv.layout.landscape')
      orientation.append(portraitOption, landscapeOption)
      const columnGap = inputNumber(doc, 0, 1)
      columnGap.dataset.field = 'array-column-gap'
      const rowGap = inputNumber(doc, 0, 1)
      rowGap.dataset.field = 'array-row-gap'
      const columnsRow = labelRow(doc, t('pv.layout.columns'), columns)
      const rowsRow = labelRow(doc, t('pv.layout.rows'), rows)
      const orientationRow = labelRow(doc, t('pv.layout.orientation'), orientation)
      const columnGapRow = labelRow(doc, t('pv.layout.column-gap'), columnGap)
      const rowGapRow = labelRow(doc, t('pv.layout.row-gap'), rowGap)
      arraySection.append(
        arrayTitle,
        columnsRow.row,
        rowsRow.row,
        orientationRow.row,
        columnGapRow.row,
        rowGapRow.row,
      )
      root.append(arraySection)

      const status = element(doc, 'p', 'bio-pv-status')
      status.dataset.role = 'pv-status'
      root.append(status)

      const issueBox = element(doc, 'div', 'bio-pv-issues')
      issueBox.dataset.role = 'pv-issues'
      issueBox.hidden = true
      const issueTitle = element(doc, 'p', 'bio-pv-issues-title')
      issueTitle.textContent = t('pv.layout.issues')
      const issueList = element(doc, 'ul')
      issueBox.append(issueTitle, issueList)
      root.append(issueBox)

      buttonNew.addEventListener('click', () => {
        void onNew()
      })
      buttonOpen.addEventListener('click', () => {
        void onOpen()
      })
      buttonSave.addEventListener('click', () => {
        void onSave()
      })
      const applyRoof = () => {
        void session.setRoofSizeMm(
          parseNumberInput(roofWidth.value) * 1000,
          parseNumberInput(roofHeight.value) * 1000,
        )
      }
      roofWidth.addEventListener('change', applyRoof)
      roofHeight.addEventListener('change', applyRoof)
      const applyArray = () => {
        void session.setArrayBlock({
          columns: parseNumberInput(columns.value),
          rows: parseNumberInput(rows.value),
          orientation: orientation.value,
          columnGapMm: parseNumberInput(columnGap.value),
          rowGapMm: parseNumberInput(rowGap.value),
        })
      }
      columns.addEventListener('change', applyArray)
      rows.addEventListener('change', applyArray)
      orientation.addEventListener('change', applyArray)
      columnGap.addEventListener('change', applyArray)
      rowGap.addEventListener('change', applyArray)

      function setDisabled(disabled) {
        for (const control of [
          buttonNew,
          buttonOpen,
          buttonSave,
          roofWidth,
          roofHeight,
          columns,
          rows,
          orientation,
          columnGap,
          rowGap,
        ]) {
          control.disabled = disabled
        }
      }

      function render(state) {
        const project = state.project
        const surface = project?.roofs?.[0]?.surfaces?.[0]
        const array = project?.arrays?.[0]
        const busy = state.busy === true
        setDisabled(busy)
        projectMeta.textContent = project === null
          ? t('pv.layout.no-project')
          : `${project.name} · ${project.id}`

        if (surface !== undefined) {
          const size = boundingSize(surface)
          roofWidth.value = String(size.width / 1000)
          roofHeight.value = String(size.height / 1000)
          const editableRoof = isEditableOriginRectSurface(surface)
          roofWidth.disabled = busy || !editableRoof
          roofHeight.disabled = busy || !editableRoof
          roofHint.hidden = editableRoof
          roofHint.textContent = editableRoof ? '' : t('pv.layout.roof-non-rect-hint')
        } else {
          roofWidth.value = ''
          roofHeight.value = ''
          roofWidth.disabled = true
          roofHeight.disabled = true
          roofHint.hidden = true
          roofHint.textContent = ''
        }
        if (array !== undefined) {
          columns.value = String(array.columns)
          rows.value = String(array.rows)
          orientation.value = array.orientation
          columnGap.value = String(array.columnGapMm)
          rowGap.value = String(array.rowGapMm)
        } else {
          columns.value = ''
          rows.value = ''
          columnGap.value = ''
          rowGap.value = ''
        }

        status.classList.toggle('is-error', typeof state.error === 'string')
        status.textContent =
          typeof state.error === 'string'
            ? `${t('pv.layout.network-error')} ${state.error}`
            : state.busy
              ? t('pv.layout.loading')
              : ''
        issueBox.hidden = state.issues.length === 0
        issueList.replaceChildren()
        for (const item of state.issues) {
          const li = element(doc, 'li')
          li.textContent = `${item.path ? `${item.path}：` : ''}${item.message}`
          issueList.append(li)
        }
      }

      function applyLocale() {
        headline.textContent = t('pv.layout.headline')
        note.textContent = t('pv.layout.note')
        fileTitle.textContent = t('pv.layout.file-section')
        buttonNew.textContent = t('pv.layout.btn-new')
        buttonOpen.textContent = t('pv.layout.btn-open')
        buttonSave.textContent = t('pv.layout.btn-save')
        roofTitle.textContent = t('pv.layout.roof-section')
        roofWidthRow.label.textContent = t('pv.layout.roof-width')
        roofHeightRow.label.textContent = t('pv.layout.roof-height')
        arrayTitle.textContent = t('pv.layout.array-section')
        portraitOption.textContent = t('pv.layout.portrait')
        landscapeOption.textContent = t('pv.layout.landscape')
        columnsRow.label.textContent = t('pv.layout.columns')
        rowsRow.label.textContent = t('pv.layout.rows')
        orientationRow.label.textContent = t('pv.layout.orientation')
        columnGapRow.label.textContent = t('pv.layout.column-gap')
        rowGapRow.label.textContent = t('pv.layout.row-gap')
        issueTitle.textContent = t('pv.layout.issues')
      }

      render(session.getState())
      const unsubscribe = session.subscribe(render)
      const unsubscribeLocale = subscribeLocale(() => {
        applyLocale()
        render(session.getState())
      })
      container.replaceChildren(root)
      return () => {
        unsubscribeLocale()
        unsubscribe()
      }
    },
  }
}
