/**
 * 右栏「BIM 属性」面板（只读）。
 *
 * 选中构件后显示：类型 / 名称 / GUID / 楼层，以及属性集分组表（IFC 的
 * `Pset_*` 原样展示，值+单位字符串化）。没有任何输入控件——查看器不能改
 * IFC，也不该让用户以为能改。
 */

import { clearNode, createEl, injectPanelStyles } from './dom.js'
import { typeLabel } from './logic.js'
import {
  selectionText,
  selectionTypeLabel,
} from './selection-messages.js'

export const PROPERTIES_PANEL_ID = 'bio-plugin-bim.properties'

export const PROPERTIES_SELECTORS = Object.freeze({
  empty: '[data-bim-props-empty]',
  field: '[data-bim-prop-field]',
  set: '[data-bim-prop-set]',
})

/**
 * @param {ReturnType<import('./bim-store.js').createBimStore>} store
 * @param {{ injectStylesOnce?: Function }} api
 */
export function createPropertiesPanel(store, api) {
  return {
    id: PROPERTIES_PANEL_ID,
    title: 'BIM 属性',
    slot: 'right',
    group: 'properties',
    order: 10,
    icon: 'P',
    mount(container) {
      const doc = container.ownerDocument
      const disposeStyles = injectPanelStyles(api, doc)

      const root = createEl(doc, 'div', 'bio-bim-props')
      const head = createEl(doc, 'div', 'bio-bim-head')
      const titleRow = createEl(doc, 'div', 'bio-bim-title-row')
      titleRow.append(createEl(doc, 'span', 'bio-bim-title', 'BIM 属性'))
      head.append(titleRow)
      const body = createEl(doc, 'div', 'bio-bim-props-body')
      root.append(head, body)
      container.append(root)

      /**
       * 多选摘要：数量 + 按类型计数。
       *
       * 为什么不做"交集属性"：跨楼层/跨类型的属性集 key 差异很大，交集结果
       * 经常只剩一两行，用户还要猜"为什么另一个构件的属性没显示"。数量 +
       * 类型统计能直接回答"我框到了什么"；要看详情就单选一个构件。
       */
      function renderMulti(state, selectedIds) {
        const elements = Array.isArray(state.selectedElements) && state.selectedElements.length > 0
          ? state.selectedElements
          : selectedIds
              .map((id) => state.index?.elements.get(id) ?? null)
              .filter((element) => element !== null)
        const counts = new Map()
        for (const element of elements) {
          const type = typeof element.type === 'string' ? element.type : 'UNKNOWN'
          counts.set(type, (counts.get(type) ?? 0) + 1)
        }
        const summary = createEl(
          doc,
          'div',
          'bio-bim-multi-summary',
          selectionText('selection.count', { count: selectedIds.length }, { doc }),
        )
        summary.dataset.bimPropsCount = String(selectedIds.length)
        body.append(summary)

        const title = createEl(doc, 'div', 'bio-bim-muted', selectionText('selection.types', {}, { doc }))
        body.append(title)
        const rows = createEl(doc, 'div', 'bio-bim-multi-types')
        const sorted = [...counts.entries()].sort((left, right) => {
          if (right[1] !== left[1]) return right[1] - left[1]
          return String(left[0]).localeCompare(String(right[0]))
        })
        for (const [type, count] of sorted) {
          const row = createEl(doc, 'div', 'bio-bim-field')
          row.dataset.bimPropType = type
          const label = selectionTypeLabel(type, typeLabel, { doc })
          row.append(
            createEl(doc, 'span', 'bio-bim-field-name', label),
            createEl(
              doc,
              'span',
              'bio-bim-field-value',
              selectionText('selection.typeCount', { count }, { doc }),
            ),
          )
          rows.append(row)
        }
        body.append(rows)
        body.append(
          createEl(doc, 'div', 'bio-bim-empty', selectionText('selection.singleHint', {}, { doc })),
        )
      }

      function render(state) {
        clearNode(body)
        const selectedIds = Array.isArray(state.selectedIds) ? state.selectedIds : []
        if (selectedIds.length > 1) {
          renderMulti(state, selectedIds)
          return
        }
        const element = state.selectedElement ??
          (selectedIds.length === 1 ? state.index?.elements.get(selectedIds[0]) ?? null : null)
        if (element === null) {
          const empty = createEl(doc, 'div', 'bio-bim-empty')
          empty.dataset.bimPropsEmpty = ''
          empty.textContent = state.sessionId === null
            ? '尚未打开 IFC 文件。'
            : '在模型树里选择一个构件，查看它的类型、GUID、楼层与属性集。'
          body.append(empty)
          return
        }
        const fields = createEl(doc, 'div', 'bio-bim-fields')
        appendField(doc, fields, '类型', `${typeLabel(element.type)}（${element.type}）`, 'type')
        appendField(doc, fields, '名称', element.name ?? '（未命名）', 'name')
        appendField(doc, fields, 'GUID', element.guid ?? '—', 'guid')
        appendField(doc, fields, '楼层', element.storeyName ?? '（不在楼层下）', 'storey')
        body.append(fields)

        if (state.propertiesLoading) {
          body.append(createEl(doc, 'div', 'bio-bim-empty', '正在读取属性…'))
          return
        }
        if (state.propertiesError !== null) {
          const error = createEl(doc, 'div', 'bio-bim-empty bio-bim-error', state.propertiesError.message)
          body.append(error)
          return
        }
        if (state.propertySets.length === 0) {
          body.append(createEl(doc, 'div', 'bio-bim-empty', '这个构件没有属性集（IfcPropertySet）。'))
          return
        }
        for (const set of state.propertySets) {
          const section = createEl(doc, 'section', 'bio-bim-set')
          section.dataset.bimPropSet = set.name ?? ''
          const heading = createEl(doc, 'h4', 'bio-bim-set-title', set.name ?? '（未命名属性集）')
          section.append(heading)
          const table = createEl(doc, 'table', 'bio-bim-table')
          const tbody = createEl(doc, 'tbody')
          for (const property of Array.isArray(set.properties) ? set.properties : []) {
            const tr = createEl(doc, 'tr')
            tr.dataset.bimPropName = property.name ?? ''
            const th = createEl(doc, 'th', '', property.name ?? '')
            const td = createEl(doc, 'td', '', propertyValue(property))
            td.dataset.bimPropValue = ''
            tr.append(th, td)
            tbody.append(tr)
          }
          table.append(tbody)
          section.append(table)
          body.append(section)
        }
      }

      const unsubscribe = store.subscribe(render)
      render(store.getState())
      return () => {
        unsubscribe()
        disposeStyles()
        root.remove()
      }
    },
  }
}

function appendField(doc, parent, label, value, key) {
  const row = createEl(doc, 'div', 'bio-bim-field')
  row.dataset.bimPropField = key
  row.append(
    createEl(doc, 'span', 'bio-bim-field-name', label),
    createEl(doc, 'span', 'bio-bim-field-value', String(value)),
  )
  parent.append(row)
}

/** 属性值 + 可选单位；IFC 的 measure 值在适配器里已字符串化。 */
export function propertyValue(property) {
  const value = property?.value === undefined || property?.value === null ? '' : String(property.value)
  const unit = typeof property?.unit === 'string' && property.unit !== '' ? ` ${property.unit}` : ''
  return value === '' ? '—' : `${value}${unit}`
}
