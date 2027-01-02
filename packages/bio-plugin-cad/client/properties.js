import { t } from './i18n.js'
/**
 * 图元属性面板（P314：**右栏**）。
 *
 * 与左栏图层面板的分工：图层是"整张图的组织"，属性是"当前选中了什么"。
 * P314 之前右栏放图层、左栏空着；现在右边回答用户最常问的问题——
 * "我选中的这条线在哪一层、多长、能不能改层/改文字"。
 *
 * 两种上下文：
 *
 *  - **模型空间**：选中图元的种类/id/图层/几何摘要；图层可改（一次一条撤销），
 *    文字图元可直接改内容；
 *  - **布局空间**：选中的是视口，显示并允许修改位置/宽高/比例（增删查改的
 *    "查/改"入口；"增/删"在功能区与布局页拖拽里）。
 *
 * 只读视口 API；本面板不维护状态。
 */

/** 属性面板的样式（只使用 token）。 */
export const DRAFT_PROPERTIES_STYLES = `
.bio-cad-props {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2);
  min-height: 0;
  overflow: auto;
  color: var(--bio-text);
  font: var(--bio-font-ui) / 1.5 system-ui, sans-serif;
}
.bio-cad-props-section {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
}
.bio-cad-props-title {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
.bio-cad-props-list {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px var(--bio-space-2);
  margin: 0;
}
.bio-cad-props-key {
  color: var(--bio-muted);
  white-space: nowrap;
}
.bio-cad-props-value {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bio-cad-props-field {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
}
.bio-cad-props-field-label {
  flex: 0 0 42px;
  color: var(--bio-muted);
}
.bio-cad-props-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 22px;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
}
.bio-cad-props-input:focus {
  border-color: var(--bio-focus-ring);
}
.bio-cad-props-select {
  flex: 1 1 auto;
  min-width: 0;
  height: 24px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
}
.bio-cad-props-button {
  align-self: flex-start;
  height: 22px;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  cursor: pointer;
}
.bio-cad-props-button:hover {
  background: var(--bio-hover);
}
.bio-cad-props-error {
  margin: 0;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
}
.bio-cad-props-error[hidden] {
  display: none;
}
.bio-cad-props-hint {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
`

/** 图元种类 → 中文（未知类型原样显示，不假装认识）。 */
const KIND_LABELS = {
  line: t("cad.commands.line"),
  circle: t("cad.commands.circle"),
  arc: t("cad.commands.arc"),
  polyline: t("cad.commands.polyline"),
  point: t("cad.commands.point"),
  text: t("cad.commands.text"),
  mtext: t("cad.properties.multiline-text"),
  insert: t("cad.properties.block-insert"),
  dimension: t("cad.commands.dimension"),
  viewport: t("cad.commands.viewport"),
  other: t("cad.properties.other"),
}

/** TEXT 水平对齐（DXF 组码 72）的中文标签。 */
const HALIGN_LABELS = [t("cad.properties.left"), t("cad.properties.middle"), t("cad.properties.right"), t("cad.properties.justification"), t("cad.properties.middle-2"), t("cad.properties.fit")]
/** TEXT 垂直对齐（DXF 组码 73）的中文标签。 */
const VALIGN_LABELS = [t("cad.properties.baseline"), t("cad.properties.end"), t("cad.properties.middle"), t("cad.properties.top")]
/** MTEXT 附着点（DXF 组码 71）的中文标签。 */
const ATTACHMENT_LABELS = [t("cad.properties.upper-left"), t("cad.properties.upper-middle"), t("cad.properties.upper-right"), t("cad.properties.middle-left"), t("cad.properties.middle-3"), t("cad.properties.middle-right"), t("cad.properties.lower-left"), t("cad.properties.middle-to-lower"), t("cad.properties.lower-right")]
/** MTEXT 绘制方向（DXF 组码 72）。 */
const DIRECTION_LABELS = { 1: t("cad.properties.left-right"), 3: t("cad.properties.up-down"), 5: t("cad.properties.bystyle") }

function integerIn(value, min, max, fallback) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback
}

function degreesText(radians) {
  if (!Number.isFinite(radians)) return '—'
  return `${formatNumber((radians * 180) / Math.PI)}°`
}

/** 数值显示：最多两位小数（属性面板口径，不做单位换算）。 */
function formatNumber(value) {
  if (!Number.isFinite(value)) return '—'
  const rounded = Math.round(value * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : String(rounded)
}

/** 图元几何摘要：与属性面板的列一一对应。 */
export function describeEntity(entity) {
  if (entity === null || entity === undefined) return []
  const p = Array.isArray(entity.points) ? entity.points : []
  const rows = [
    ['id', String(entity.id)],
    [t("cad.properties.type"), KIND_LABELS[entity.kind] ?? String(entity.kind)],
    [t("cad.commands.layer"), String(entity.layer)],
  ]
  if (entity.kind === 'line' && p.length >= 4) {
    rows.push([t("cad.properties.starting-point"), `${formatNumber(p[0])}, ${formatNumber(p[1])}`])
    rows.push([t("cad.properties.end-2"), `${formatNumber(p[2])}, ${formatNumber(p[3])}`])
    rows.push([t("cad.properties.length"), formatNumber(Math.hypot(p[2] - p[0], p[3] - p[1]))])
  } else if (entity.kind === 'circle' && p.length >= 3) {
    rows.push([t("cad.commands.center"), `${formatNumber(p[0])}, ${formatNumber(p[1])}`])
    rows.push([t("cad.properties.radius"), formatNumber(p[2])])
    rows.push([t("cad.properties.perimeter"), formatNumber(Math.PI * 2 * p[2])])
  } else if (entity.kind === 'arc' && p.length >= 5) {
    rows.push([t("cad.commands.center"), `${formatNumber(p[0])}, ${formatNumber(p[1])}`])
    rows.push([t("cad.properties.radius"), formatNumber(p[2])])
    rows.push([
      t("cad.properties.angle"),
      `${formatNumber((p[3] * 180) / Math.PI)}° → ${formatNumber((p[4] * 180) / Math.PI)}°`,
    ])
  } else if (entity.kind === 'polyline') {
    rows.push([t("cad.properties.number-of-vertices"), String(Math.floor(p.length / 2))])
    let length = 0
    for (let index = 0; index + 3 < p.length; index += 2) {
      length += Math.hypot(p[index + 2] - p[index], p[index + 3] - p[index + 1])
    }
    rows.push([t("cad.properties.total-length"), formatNumber(length)])
  } else if (entity.kind === 'insert') {
    rows.push([t("cad.commands.block-name"), String(entity.blockName ?? '—')])
    if (p.length >= 2) rows.push([t("cad.properties.insertion-point"), `${formatNumber(p[0])}, ${formatNumber(p[1])}`])
    if (Array.isArray(entity.scale)) {
      rows.push([
        t("cad.properties.scale"),
        `${formatNumber(entity.scale[0])} × ${formatNumber(entity.scale[1])}`,
      ])
    }
    if (Number.isFinite(entity.rotation)) {
      rows.push([t("cad.commands.rotate"), `${formatNumber((entity.rotation * 180) / Math.PI)}°`])
    }
    rows.push([t("cad.properties.attribute"), String(Array.isArray(entity.attributes) ? entity.attributes.length : 0) + t("cad.properties.indivual")])
  } else if (p.length >= 2) {
    rows.push([t("cad.properties.position"), `${formatNumber(p[0])}, ${formatNumber(p[1])}`])
  }
  if (entity.kind === 'dimension') {
    rows.push([t("cad.commands.dimension-style"), String(entity.style ?? 'Standard')])
  }
  if (entity.kind === 'text' || entity.kind === 'mtext') {
    rows.push([t("cad.commands.text-style"), String(entity.style ?? 'Standard')])
    if (Number.isFinite(entity.textHeight)) {
      rows.push([t("cad.properties.text-height"), formatNumber(entity.textHeight)])
    }
    if (entity.kind === 'text') {
      const halign = integerIn(entity.halign, 0, 5, 0)
      const valign = integerIn(entity.valign, 0, 3, 0)
      rows.push([t("cad.properties.horizontal-justification"), HALIGN_LABELS[halign] ?? String(halign)])
      rows.push([t("cad.properties.vertical-justification"), VALIGN_LABELS[valign] ?? String(valign)])
      if (Array.isArray(entity.alignmentPoint) && entity.alignmentPoint.length >= 2) {
        rows.push([
          t("cad.properties.alignment-points"),
          `${formatNumber(entity.alignmentPoint[0])}, ${formatNumber(entity.alignmentPoint[1])}`,
        ])
      }
      if (Number.isFinite(entity.widthFactor)) {
        rows.push([t("cad.properties.width-factor"), formatNumber(entity.widthFactor)])
      }
      if (Number.isFinite(entity.oblique)) rows.push([t("cad.properties.tilt"), degreesText(entity.oblique)])
    } else {
      const attachment = integerIn(entity.attachment, 1, 9, 1)
      rows.push([t("cad.properties.attachment-point"), ATTACHMENT_LABELS[attachment - 1]])
      if (Number.isFinite(entity.width)) rows.push([t("cad.properties.reference-width"), formatNumber(entity.width)])
      if (Number.isFinite(entity.lineSpacing)) {
        rows.push([t("cad.properties.line-spacing"), t("cad.properties.p0-times", { p0: String(formatNumber(entity.lineSpacing)) })])
      }
      if (Number.isFinite(entity.direction)) {
        rows.push([t("cad.properties.direction"), DIRECTION_LABELS[entity.direction] ?? String(entity.direction)])
      }
      rows.push([t("cad.properties.width-factor"), t("cad.properties.bytextstyle")])
    }
    if (Number.isFinite(entity.rotation)) rows.push([t("cad.commands.rotate"), degreesText(entity.rotation)])
  }
  if (typeof entity.text === 'string') rows.push([t("cad.properties.content"), entity.text])
  return rows
}

/**
 * 建属性面板。
 */
export function createDraftPropertiesPanel() {
  return {
    id: 'bio-plugin-cad.properties',
    title: t("cad.properties.entity-properties"),
    slot: 'right',
    order: 10,
    icon: '▤',
    mount(container) {
      container.textContent = ''
      const root = document.createElement('div')
      root.className = 'bio-cad-props'
      root.dataset.role = 'cad-properties-panel'
      container.append(root)

      const viewport = () => globalThis.window?.__draftViewportApi ?? null

      const section = (title) => {
        const box = document.createElement('div')
        box.className = 'bio-cad-props-section'
        const heading = document.createElement('p')
        heading.className = 'bio-cad-props-title'
        heading.textContent = title
        box.append(heading)
        root.append(box)
        return box
      }
      const hint = (text) => {
        const line = document.createElement('p')
        line.className = 'bio-cad-props-hint'
        line.textContent = text
        return line
      }
      const detailList = (rows) => {
        const dl = document.createElement('dl')
        dl.className = 'bio-cad-props-list'
        for (const [key, value] of rows) {
          const dt = document.createElement('dt')
          dt.className = 'bio-cad-props-key'
          dt.textContent = key
          const dd = document.createElement('dd')
          dd.className = 'bio-cad-props-value'
          dd.textContent = value
          dl.append(dt, dd)
        }
        return dl
      }

      const showError = (message) => {
        const line = errorLine
        if (line === null) return
        line.hidden = message === null
        line.textContent = message ?? ''
      }
      const errorLine = document.createElement('p')
      errorLine.className = 'bio-cad-props-error'
      errorLine.hidden = true
      root.append(errorLine)

      /** 图层下拉：所有写图层的入口共用一份。 */
      const layerSelect = (currentLayer, onPick) => {
        const select = document.createElement('select')
        select.className = 'bio-cad-props-select'
        select.dataset.role = 'cad-property-layer'
        const view = viewport()
        const state = typeof view?.layers === 'function' ? view.layers() : null
        const names = state?.layers?.map((layer) => layer.name) ?? []
        if (!names.includes(currentLayer)) names.unshift(currentLayer)
        for (const name of names) {
          const option = document.createElement('option')
          option.value = name
          option.textContent = name
          if (name === currentLayer) option.selected = true
          select.append(option)
        }
        select.addEventListener('change', () => onPick(select.value))
        return select
      }

      const renderLayout = () => {
        const view = viewport()
        const state = view.layoutState()
        if (state === null || typeof state !== 'object') {
          root.append(hint(t("cad.tooltable.layout-status-is-unavailable")))
          return
        }
        const layout = state.layout
        if (layout === null) {
          root.append(hint(t("cad.properties.the-current-layout-does-not-exist-may-have-been")))
          return
        }
        const box = section(t("cad.properties.layout-p0", { p0: String(layout.name) }))
        box.append(
          detailList([
            [t("cad.properties.paper-space"), `${formatNumber(layout.page.width)} × ${formatNumber(layout.page.height)}`],
            [t("cad.commands.viewport"), String(layout.viewports.length)],
            [t("cad.commands.space"), t("cad.properties.layout-space-read-only-model-geometry")],
          ]),
        )
        const viewportInfo = state.selectedViewport
        if (viewportInfo === null) {
          box.append(hint(t("cad.properties.click-the-viewport-in-the-layout-page-to-view-mo")))
          return
        }
        const editBox = document.createElement('div')
        editBox.className = 'bio-cad-props-section'
        editBox.append(hint(t("cad.properties.viewport-p0-scale-p1", { p0: String(viewportInfo.id), p1: String(state.scaleLabel) })))
        const numericField = (label, value, step = 1) => {
          const row = document.createElement('label')
          row.className = 'bio-cad-props-field'
          const text = document.createElement('span')
          text.className = 'bio-cad-props-field-label'
          text.textContent = label
          const input = document.createElement('input')
          input.className = 'bio-cad-props-input'
          input.type = 'number'
          input.step = String(step)
          input.value = String(value)
          input.dataset.role = `cad-viewport-${label}`
          row.append(text, input)
          return { row, input }
        }
        const x = numericField('X', viewportInfo.x)
        const y = numericField('Y', viewportInfo.y)
        const width = numericField(t("cad.properties.width"), viewportInfo.width)
        const height = numericField(t("cad.properties.height"), viewportInfo.height)
        const scale = document.createElement('label')
        scale.className = 'bio-cad-props-field'
        const scaleLabel = document.createElement('span')
        scaleLabel.className = 'bio-cad-props-field-label'
        scaleLabel.textContent = t("cad.properties.scale")
        const scaleInput = document.createElement('input')
        scaleInput.className = 'bio-cad-props-input'
        scaleInput.type = 'text'
        scaleInput.value = state.scaleLabel
        scaleInput.dataset.role = 'cad-viewport-scale'
        scaleInput.placeholder = '1:100'
        scale.append(scaleLabel, scaleInput)

        const apply = document.createElement('button')
        apply.type = 'button'
        apply.className = 'bio-cad-props-button'
        apply.textContent = t("cad.properties.apply-changes")
        apply.dataset.role = 'cad-viewport-apply'
        apply.addEventListener('click', () => {
          const viewNow = viewport()
          if (viewNow === null || typeof viewNow.updateViewport !== 'function') return
          const result = viewNow.updateViewport(viewportInfo.id, {
            x: Number(x.input.value),
            y: Number(y.input.value),
            width: Number(width.input.value),
            height: Number(height.input.value),
            scaleText: scaleInput.value,
          })
          if (result?.ok === false) showError(result.message ?? t("cad.properties.failed-to-modify-viewport"))
          else showError(null)
        })
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'bio-cad-props-button'
        remove.textContent = t("cad.commands.delete-viewport")
        remove.dataset.role = 'cad-viewport-delete'
        remove.addEventListener('click', () => {
          const viewNow = viewport()
          const result = viewNow?.deleteViewport?.(viewportInfo.id)
          if (result?.ok === false) showError(result.message ?? t("cad.commands.failed-to-delete-viewport"))
        })
        editBox.append(x.row, y.row, width.row, height.row, scale, apply, remove)
        box.append(editBox)
      }

      const renderModel = () => {
        const view = viewport()
        const info = typeof view.selectionInfo === 'function' ? view.selectionInfo() : null
        if (info === null) {
          root.append(hint(t("cad.properties.waiting-for-drawings")))
          return
        }
        if (info.count === 0) {
          const box = section(t("cad.properties.no-entity-selected"))
          box.append(
            hint(t("cad.properties.click-on-the-entity-to-view-its-properties-shift")),
          )
          return
        }
        if (info.count > 1) {
          const box = section(t("cad.tooltable.p0-entities-selected", { p0: String(info.count) }))
          const kinds = [...new Set(info.entities.map((entity) => entity.kind))]
          box.append(
            detailList([
              [t("cad.properties.type"), kinds.map((kind) => KIND_LABELS[kind] ?? kind).join(t('cad.list.separator'))],
              [t("cad.commands.layer"), [...new Set(info.entities.map((entity) => entity.layer))].join(t('cad.list.separator'))],
            ]),
          )
          const field = document.createElement('div')
          field.className = 'bio-cad-props-field'
          const label = document.createElement('span')
          label.className = 'bio-cad-props-field-label'
          label.textContent = t("cad.commands.layer")
          field.append(
            label,
            layerSelect(info.entities[0]?.layer ?? '', (layer) => {
              const result = view.setSelectedLayer?.(layer)
              if (result?.ok === false) showError(result.message ?? t("cad.properties.failed-to-modify-layer"))
            }),
          )
          box.append(field)
          return
        }
        const entity = info.entities[0]
        const box = section(t("cad.properties.entity-properties"))
        box.append(detailList(describeEntity(entity)))
        const field = document.createElement('div')
        field.className = 'bio-cad-props-field'
        const label = document.createElement('span')
        label.className = 'bio-cad-props-field-label'
        label.textContent = t("cad.commands.layer")
        field.append(
          label,
          layerSelect(entity.layer, (layer) => {
            const result = view.setSelectedLayer?.(layer)
            if (result?.ok === false) showError(result.message ?? t("cad.properties.failed-to-modify-layer"))
          }),
        )
        box.append(field)
        // 标注 / 文字的样式名可改（一次撤销）；下拉读视口的样式表。
        if (entity.kind === 'dimension' || entity.kind === 'text' || entity.kind === 'mtext') {
          const isDimension = entity.kind === 'dimension'
          const state = isDimension ? view.dimStyles?.() : view.textStyles?.()
          if (state !== null && state !== undefined) {
            const styleField = document.createElement('div')
            styleField.className = 'bio-cad-props-field'
            const styleLabel = document.createElement('span')
            styleLabel.className = 'bio-cad-props-field-label'
            styleLabel.textContent = t("cad.properties.style")
            const select = document.createElement('select')
            select.className = 'bio-cad-props-select'
            select.dataset.role = 'cad-property-style'
            const currentStyle = entity.style ?? 'Standard'
            const names = state.styles.map((style) => style.name)
            if (!names.includes(currentStyle)) names.unshift(currentStyle)
            for (const name of names) {
              const option = document.createElement('option')
              option.value = name
              option.textContent = name
              if (name === currentStyle) option.selected = true
              select.append(option)
            }
            select.addEventListener('change', () => {
              const result = view.setEntityStyle?.(entity.id, select.value)
              if (result?.ok === false) showError(result.message ?? t("cad.properties.failed-to-modify-style"))
              else showError(null)
            })
            styleField.append(styleLabel, select)
            box.append(styleField)
          }
        }
        if (entity.kind === 'text' || entity.kind === 'mtext') {
          const textField = document.createElement('div')
          textField.className = 'bio-cad-props-field'
          const textLabel = document.createElement('span')
          textLabel.className = 'bio-cad-props-field-label'
          textLabel.textContent = t("cad.properties.content")
          const input = document.createElement('input')
          input.className = 'bio-cad-props-input'
          input.value = entity.text ?? ''
          input.dataset.role = 'cad-property-text'
          input.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            const result = view.setTextContent?.(entity.id, input.value)
            if (result?.ok === false) showError(result.message ?? t("cad.tooltable.failed-to-modify-text"))
            else showError(null)
          })
          textField.append(textLabel, input)
          box.append(textField, hint(t("cad.properties.press-enter-to-apply-text-modifications-can-be-u")))

          // 排版参数：TEXT 的对齐 / 宽高比 / 倾斜，MTEXT 的附着 / 宽度 / 行距。
          // 一并给字高与旋转（两者都用图纸单位/度输入，写回时转弧度）。
          const isText = entity.kind === 'text'
          const layoutBox = document.createElement('div')
          layoutBox.className = 'bio-cad-props-section'
          layoutBox.dataset.role = 'cad-text-layout'
          const fieldRow = (label, node) => {
            const row = document.createElement('label')
            row.className = 'bio-cad-props-field'
            const text = document.createElement('span')
            text.className = 'bio-cad-props-field-label'
            text.textContent = label
            row.append(text, node)
            return row
          }
          const numberInput = (value, step, role) => {
            const node = document.createElement('input')
            node.className = 'bio-cad-props-input'
            node.type = 'number'
            node.step = String(step)
            node.value = Number.isFinite(value) ? String(value) : ''
            node.dataset.role = role
            return node
          }
          const selectInput = (options, value, role) => {
            const node = document.createElement('select')
            node.className = 'bio-cad-props-select'
            node.dataset.role = role
            for (const [optionValue, label] of options) {
              const option = document.createElement('option')
              option.value = String(optionValue)
              option.textContent = label
              if (Number(optionValue) === Number(value)) option.selected = true
              node.append(option)
            }
            return node
          }

          const degrees = (radians) => Math.round(((radians * 180) / Math.PI) * 100) / 100
          // 没有逐图元字高时按新建文字的缺省 300（与 text-layout 的 resolveTextHeight
          // 同一口径）；留空会让「应用排版」把 0 当成非法值而整体拒绝。
          const heightInput = numberInput(
            Number.isFinite(entity.textHeight) ? entity.textHeight : 300,
            0.5,
            'cad-text-height',
          )
          const rotationInput = numberInput(
            Number.isFinite(entity.rotation) ? degrees(entity.rotation) : 0,
            1,
            'cad-text-rotation',
          )
          layoutBox.append(fieldRow(t("cad.properties.text-height"), heightInput), fieldRow(t("cad.properties.rotation"), rotationInput))

          let halignInput = null
          let valignInput = null
          let widthFactorInput = null
          let obliqueInput = null
          let attachmentInput = null
          let widthInput = null
          let lineSpacingInput = null
          if (isText) {
            halignInput = selectInput(
              HALIGN_LABELS.map((label, index) => [index, label]),
              integerIn(entity.halign, 0, 5, 0),
              'cad-text-halign',
            )
            valignInput = selectInput(
              VALIGN_LABELS.map((label, index) => [index, label]),
              integerIn(entity.valign, 0, 3, 0),
              'cad-text-valign',
            )
            widthFactorInput = numberInput(entity.widthFactor ?? 1, 0.1, 'cad-text-width-factor')
            obliqueInput = numberInput(
              Number.isFinite(entity.oblique) ? degrees(entity.oblique) : 0,
              1,
              'cad-text-oblique',
            )
            layoutBox.append(
              fieldRow(t("cad.properties.horizontal-justification"), halignInput),
              fieldRow(t("cad.properties.vertical-justification"), valignInput),
              fieldRow(t("cad.properties.width-factor"), widthFactorInput),
              fieldRow(t("cad.properties.tilt-2"), obliqueInput),
            )
          } else {
            attachmentInput = selectInput(
              ATTACHMENT_LABELS.map((label, index) => [index + 1, label]),
              integerIn(entity.attachment, 1, 9, 1),
              'cad-text-attachment',
            )
            widthInput = numberInput(entity.width ?? 0, 1, 'cad-text-width')
            lineSpacingInput = numberInput(
              entity.lineSpacing ?? 1,
              0.1,
              'cad-text-line-spacing',
            )
            layoutBox.append(
              fieldRow(t("cad.properties.attachment-point"), attachmentInput),
              fieldRow(t("cad.properties.width-2"), widthInput),
              fieldRow(t("cad.properties.line-spacing"), lineSpacingInput),
            )
          }

          const applyLayout = document.createElement('button')
          applyLayout.type = 'button'
          applyLayout.className = 'bio-cad-props-button'
          applyLayout.textContent = t("cad.properties.apply-typography")
          applyLayout.dataset.role = 'cad-text-layout-apply'
          applyLayout.addEventListener('click', () => {
            const viewNow = viewport()
            if (viewNow === null || typeof viewNow.setTextLayout !== 'function') return
            const patch = {
              textHeight: Number(heightInput.value),
              rotation: (Number(rotationInput.value) * Math.PI) / 180,
            }
            if (isText) {
              patch.halign = Number(halignInput.value)
              patch.valign = Number(valignInput.value)
              patch.widthFactor = Number(widthFactorInput.value)
              patch.oblique = (Number(obliqueInput.value) * Math.PI) / 180
            } else {
              patch.attachment = Number(attachmentInput.value)
              patch.width = Number(widthInput.value)
              patch.lineSpacing = Number(lineSpacingInput.value)
            }
            const result = viewNow.setTextLayout(entity.id, patch)
            if (result?.ok === false) showError(result.message ?? t("cad.properties.failed-to-modify-text-formatting"))
            else showError(null)
          })
          layoutBox.append(applyLayout)
          box.append(
            layoutBox,
            hint(
              isText
                ? t("cad.properties.alignment-is-based-on-dxf-s-72-73-group-code-ali")
                : t("cad.properties.multi-line-text-automatically-wraps-according-to"),
            ),
          )
        }
        if (entity.kind === 'insert') {
          const attributes = Array.isArray(entity.attributes) ? entity.attributes : []
          box.append(
            hint(
              t("cad.properties.block-attributes-attrib-are-written-into-the-doc") +
                t("cad.properties.it-will-be-retained-after-saving-and-reopening-a"),
            ),
          )
          if (attributes.length === 0) {
            box.append(hint(t("cad.properties.this-block-insert-has-no-attributes")))
          } else {
            const attrBox = document.createElement('div')
            attrBox.className = 'bio-cad-props-section'
            attrBox.dataset.role = 'cad-block-attributes'
            for (const attribute of attributes) {
              if (attribute === null || typeof attribute !== 'object') continue
              const tag = typeof attribute.tag === 'string' ? attribute.tag : ''
              const row = document.createElement('label')
              row.className = 'bio-cad-props-field'
              const tagLabel = document.createElement('span')
              tagLabel.className = 'bio-cad-props-field-label'
              tagLabel.textContent = tag === '' ? t("cad.properties.attribute") : tag
              tagLabel.title = tag
              const input = document.createElement('input')
              input.className = 'bio-cad-props-input'
              input.value = typeof attribute.value === 'string' ? attribute.value : ''
              input.dataset.role = 'cad-block-attribute-value'
              input.dataset.tag = tag
              input.title = t("cad.properties.block-attribute-p0-apply-on-carriage-return", { p0: String(tag) })
              input.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                const result = view.setInsertAttributeValue?.(entity.id, tag, input.value)
                if (result?.ok === false) showError(result.message ?? t("cad.properties.failed-to-modify-block-properties"))
                else showError(null)
              })
              row.append(tagLabel, input)
              attrBox.append(row)
            }
            box.append(attrBox)
          }
        }
        if (info.group !== null && info.group !== undefined) {
          box.append(hint(t("cad.properties.belongs-to-group-p0", { p0: String(info.group) })))
        }
      }

      const render = () => {
        root.textContent = ''
        root.append(errorLine)
        const view = viewport()
        if (view === null) {
          const box = section(t("cad.properties.entity-properties"))
          box.append(hint(t("cad.properties.waiting-for-drawings")))
          return
        }
        const state = typeof view.commandState === 'function' ? view.commandState() : null
        if (state?.space === 'layout') renderLayout()
        else renderModel()
      }

      const onState = () => render()
      globalThis.window?.addEventListener('bio:draft-state-change', onState)
      globalThis.window?.addEventListener('bio:draft-loaded', onState)
      render()
      return () => {
        globalThis.window?.removeEventListener('bio:draft-state-change', onState)
        globalThis.window?.removeEventListener('bio:draft-loaded', onState)
        root.remove()
      }
    },
  }
}

export const draftPropertiesPanel = createDraftPropertiesPanel()
