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
  line: '线段',
  circle: '圆',
  arc: '圆弧',
  polyline: '多段线',
  point: '点',
  text: '文字',
  insert: '块插入',
  dimension: '标注',
  viewport: '视口',
  other: '其它',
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
    ['种类', KIND_LABELS[entity.kind] ?? String(entity.kind)],
    ['图层', String(entity.layer)],
  ]
  if (entity.kind === 'line' && p.length >= 4) {
    rows.push(['起点', `${formatNumber(p[0])}, ${formatNumber(p[1])}`])
    rows.push(['终点', `${formatNumber(p[2])}, ${formatNumber(p[3])}`])
    rows.push(['长度', formatNumber(Math.hypot(p[2] - p[0], p[3] - p[1]))])
  } else if (entity.kind === 'circle' && p.length >= 3) {
    rows.push(['圆心', `${formatNumber(p[0])}, ${formatNumber(p[1])}`])
    rows.push(['半径', formatNumber(p[2])])
    rows.push(['周长', formatNumber(Math.PI * 2 * p[2])])
  } else if (entity.kind === 'arc' && p.length >= 5) {
    rows.push(['圆心', `${formatNumber(p[0])}, ${formatNumber(p[1])}`])
    rows.push(['半径', formatNumber(p[2])])
    rows.push([
      '角度',
      `${formatNumber((p[3] * 180) / Math.PI)}° → ${formatNumber((p[4] * 180) / Math.PI)}°`,
    ])
  } else if (entity.kind === 'polyline') {
    rows.push(['顶点数', String(Math.floor(p.length / 2))])
    let length = 0
    for (let index = 0; index + 3 < p.length; index += 2) {
      length += Math.hypot(p[index + 2] - p[index], p[index + 3] - p[index + 1])
    }
    rows.push(['总长', formatNumber(length)])
  } else if (entity.kind === 'insert') {
    rows.push(['块名', String(entity.blockName ?? '—')])
    if (p.length >= 2) rows.push(['插入点', `${formatNumber(p[0])}, ${formatNumber(p[1])}`])
    if (Array.isArray(entity.scale)) {
      rows.push([
        '比例',
        `${formatNumber(entity.scale[0])} × ${formatNumber(entity.scale[1])}`,
      ])
    }
    if (Number.isFinite(entity.rotation)) {
      rows.push(['旋转', `${formatNumber((entity.rotation * 180) / Math.PI)}°`])
    }
    rows.push(['属性', String(Array.isArray(entity.attributes) ? entity.attributes.length : 0) + ' 个'])
  } else if (p.length >= 2) {
    rows.push(['位置', `${formatNumber(p[0])}, ${formatNumber(p[1])}`])
  }
  if (entity.kind === 'dimension') {
    rows.push(['标注样式', String(entity.style ?? 'Standard')])
  }
  if (entity.kind === 'text') {
    rows.push(['文字样式', String(entity.style ?? 'Standard')])
    if (Number.isFinite(entity.textHeight)) {
      rows.push(['字高', formatNumber(entity.textHeight)])
    }
  }
  if (typeof entity.text === 'string') rows.push(['内容', entity.text])
  return rows
}

/**
 * 建属性面板。
 */
export function createDraftPropertiesPanel() {
  return {
    id: 'bio-plugin-cad.properties',
    title: '图元属性',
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
          root.append(hint('布局状态不可用'))
          return
        }
        const layout = state.layout
        if (layout === null) {
          root.append(hint('当前布局不存在（可能已被删除）。'))
          return
        }
        const box = section(`布局「${layout.name}」`)
        box.append(
          detailList([
            ['纸面', `${formatNumber(layout.page.width)} × ${formatNumber(layout.page.height)}`],
            ['视口', String(layout.viewports.length)],
            ['空间', '布局空间（只读模型几何）'],
          ]),
        )
        const viewportInfo = state.selectedViewport
        if (viewportInfo === null) {
          box.append(hint('点击布局页里的视口查看/修改位置、宽高与比例；拖拽可移动、右下角可缩放。'))
          return
        }
        const editBox = document.createElement('div')
        editBox.className = 'bio-cad-props-section'
        editBox.append(hint(`视口 #${viewportInfo.id}（比例 ${state.scaleLabel}）`))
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
        const width = numericField('宽', viewportInfo.width)
        const height = numericField('高', viewportInfo.height)
        const scale = document.createElement('label')
        scale.className = 'bio-cad-props-field'
        const scaleLabel = document.createElement('span')
        scaleLabel.className = 'bio-cad-props-field-label'
        scaleLabel.textContent = '比例'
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
        apply.textContent = '应用修改'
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
          if (result?.ok === false) showError(result.message ?? '修改视口失败')
          else showError(null)
        })
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'bio-cad-props-button'
        remove.textContent = '删除视口'
        remove.dataset.role = 'cad-viewport-delete'
        remove.addEventListener('click', () => {
          const viewNow = viewport()
          const result = viewNow?.deleteViewport?.(viewportInfo.id)
          if (result?.ok === false) showError(result.message ?? '删除视口失败')
        })
        editBox.append(x.row, y.row, width.row, height.row, scale, apply, remove)
        box.append(editBox)
      }

      const renderModel = () => {
        const view = viewport()
        const info = typeof view.selectionInfo === 'function' ? view.selectionInfo() : null
        if (info === null) {
          root.append(hint('等待图纸…'))
          return
        }
        if (info.count === 0) {
          const box = section('未选择图元')
          box.append(
            hint('点击图元查看属性；Shift 点选加选，拖拽框选（左→右全包、右→左交叉）。'),
          )
          return
        }
        if (info.count > 1) {
          const box = section(`已选中 ${info.count} 个图元`)
          const kinds = [...new Set(info.entities.map((entity) => entity.kind))]
          box.append(
            detailList([
              ['种类', kinds.map((kind) => KIND_LABELS[kind] ?? kind).join('、')],
              ['图层', [...new Set(info.entities.map((entity) => entity.layer))].join('、')],
            ]),
          )
          const field = document.createElement('div')
          field.className = 'bio-cad-props-field'
          const label = document.createElement('span')
          label.className = 'bio-cad-props-field-label'
          label.textContent = '图层'
          field.append(
            label,
            layerSelect(info.entities[0]?.layer ?? '', (layer) => {
              const result = view.setSelectedLayer?.(layer)
              if (result?.ok === false) showError(result.message ?? '修改图层失败')
            }),
          )
          box.append(field)
          return
        }
        const entity = info.entities[0]
        const box = section('图元属性')
        box.append(detailList(describeEntity(entity)))
        const field = document.createElement('div')
        field.className = 'bio-cad-props-field'
        const label = document.createElement('span')
        label.className = 'bio-cad-props-field-label'
        label.textContent = '图层'
        field.append(
          label,
          layerSelect(entity.layer, (layer) => {
            const result = view.setSelectedLayer?.(layer)
            if (result?.ok === false) showError(result.message ?? '修改图层失败')
          }),
        )
        box.append(field)
        // 标注 / 文字的样式名可改（一次撤销）；下拉读视口的样式表。
        if (entity.kind === 'dimension' || entity.kind === 'text') {
          const isDimension = entity.kind === 'dimension'
          const state = isDimension ? view.dimStyles?.() : view.textStyles?.()
          if (state !== null && state !== undefined) {
            const styleField = document.createElement('div')
            styleField.className = 'bio-cad-props-field'
            const styleLabel = document.createElement('span')
            styleLabel.className = 'bio-cad-props-field-label'
            styleLabel.textContent = '样式'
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
              if (result?.ok === false) showError(result.message ?? '修改样式失败')
              else showError(null)
            })
            styleField.append(styleLabel, select)
            box.append(styleField)
          }
        }
        if (entity.kind === 'text') {
          const textField = document.createElement('div')
          textField.className = 'bio-cad-props-field'
          const textLabel = document.createElement('span')
          textLabel.className = 'bio-cad-props-field-label'
          textLabel.textContent = '内容'
          const input = document.createElement('input')
          input.className = 'bio-cad-props-input'
          input.value = entity.text ?? ''
          input.dataset.role = 'cad-property-text'
          input.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            const result = view.setTextContent?.(entity.id, input.value)
            if (result?.ok === false) showError(result.message ?? '修改文字失败')
            else showError(null)
          })
          textField.append(textLabel, input)
          box.append(textField, hint('回车应用文字修改（一次撤销可还原）'))
        }
        if (entity.kind === 'insert') {
          const attributes = Array.isArray(entity.attributes) ? entity.attributes : []
          box.append(
            hint(
              '块属性（ATTRIB）写入文档：回车应用，一次撤销可还原；' +
                '保存后重新打开仍保留。块定义里的 ATTDEF 暂只读。',
            ),
          )
          if (attributes.length === 0) {
            box.append(hint('该块插入没有属性。'))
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
              tagLabel.textContent = tag === '' ? '属性' : tag
              tagLabel.title = tag
              const input = document.createElement('input')
              input.className = 'bio-cad-props-input'
              input.value = typeof attribute.value === 'string' ? attribute.value : ''
              input.dataset.role = 'cad-block-attribute-value'
              input.dataset.tag = tag
              input.title = `块属性 ${tag}（回车应用）`
              input.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                const result = view.setInsertAttributeValue?.(entity.id, tag, input.value)
                if (result?.ok === false) showError(result.message ?? '修改块属性失败')
                else showError(null)
              })
              row.append(tagLabel, input)
              attrBox.append(row)
            }
            box.append(attrBox)
          }
        }
        if (info.group !== null && info.group !== undefined) {
          box.append(hint(`属于编组「${info.group}」`))
        }
      }

      const render = () => {
        root.textContent = ''
        root.append(errorLine)
        const view = viewport()
        if (view === null) {
          const box = section('图元属性')
          box.append(hint('等待图纸…'))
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
