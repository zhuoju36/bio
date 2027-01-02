/**
 * 右栏「BIM 属性」面板（只读，**多链接**）。
 *
 * 选中构件后显示：所属链接 / 类型 / 名称 / GUID / 楼层，以及属性集分组表
 * （IFC 的 `Pset_*` 原样展示，值+单位字符串化）。多选时只做数量 + 类型统计
 * （跨链接按类型合并——用户框选的是"这些构件"，不是"这些文件的构件"）。
 *
 * 属性集来自主选中链接的会话 store（`state.links[primaryLinkId]`）：每个
 * 链接一个 IFC 会话，属性请求天然带 `?link=`，不会读到另一个文件的同名
 * expressID。没有任何输入控件——查看器不能改 IFC。
 */

import { t } from './i18n.js'
import { clearNode, createEl, injectPanelStyles } from './dom.js'
import { disciplineLabel, typeLabel } from '@building-in-one/bio-bim-view'
import { selectionText, selectionTypeLabel } from './selection-messages.js'

export const PROPERTIES_PANEL_ID = 'bio-plugin-bim.properties'

export const PROPERTIES_SELECTORS = Object.freeze({
  empty: '[data-bim-props-empty]',
  field: '[data-bim-prop-field]',
  set: '[data-bim-prop-set]',
})

/**
 * @param {ReturnType<import('./project-store.js').createProjectStore>} store
 * @param {{ injectStylesOnce?: Function }} api
 */
export function createPropertiesPanel(store, api) {
  return {
    id: PROPERTIES_PANEL_ID,
    title: t("bim.bim-properties"),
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
      titleRow.append(createEl(doc, 'span', 'bio-bim-title', t("bim.bim-properties")))
      head.append(titleRow)
      const body = createEl(doc, 'div', 'bio-bim-props-body')
      root.append(head, body)
      container.append(root)

      function linkOf(state, linkId) {
        return state.links.find((link) => link.id === linkId) ?? null
      }

      /**
       * 多选摘要：数量 + 按类型计数（跨链接合并）。
       *
       * 为什么不做"交集属性"：跨楼层/跨类型的属性集 key 差异很大，交集结果
       * 经常只剩一两行，用户还要猜"为什么另一个构件的属性没显示"。数量 +
       * 类型统计能直接回答"我框到了什么"；要看详情就单选一个构件。
       */
      function renderMulti(state, entries) {
        const counts = new Map()
        const links = new Set()
        for (const entry of entries) {
          const type = typeof entry.element?.type === 'string' ? entry.element.type : 'UNKNOWN'
          counts.set(type, (counts.get(type) ?? 0) + 1)
          links.add(entry.linkId)
        }
        const summary = createEl(
          doc,
          'div',
          'bio-bim-multi-summary',
          selectionText('selection.count', { count: entries.length }, { doc }),
        )
        summary.dataset.bimPropsCount = String(entries.length)
        body.append(summary)
        body.append(
          createEl(
            doc,
            'div',
            'bio-bim-muted',
            t("bim.from-0-links-1", { 0: links.size, 1: selectionText('selection.types', {}, { doc }) }),
          ),
        )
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
        const selection = state.selection ?? { entries: [] }
        const entries = Array.isArray(selection.entries) ? selection.entries : []
        if (entries.length > 1) {
          renderMulti(state, entries)
          return
        }
        const primary = selection.primaryElement
        const link = selection.primaryLinkId === null ? null : linkOf(state, selection.primaryLinkId)
        if (primary === null || primary === undefined || link === null) {
          const empty = createEl(doc, 'div', 'bio-bim-empty')
          empty.dataset.bimPropsEmpty = ''
          empty.textContent = state.links.length === 0
            ? t("bim.no-project-is-open-and-no-ifc-links-are-imported")
            : t("bim.select-an-element-in-the-model-tree-to-see-its")
          body.append(empty)
          return
        }
        const fields = createEl(doc, 'div', 'bio-bim-fields')
        appendField(doc, fields, t("bim.links"), `${link.displayName}（${disciplineLabel(link.discipline)}）`, 'link')
        appendField(doc, fields, t("bim.type"), `${typeLabel(primary.type)}（${primary.type}）`, 'type')
        appendField(doc, fields, t("bim.name"), primary.name ?? t("bim.unnamed"), 'name')
        appendField(doc, fields, 'GUID', primary.guid ?? '—', 'guid')
        appendField(doc, fields, t("bim.storey"), primary.storeyName ?? t("bim.not-under-a-storey"), 'storey')
        body.append(fields)

        if (link.propertiesLoading) {
          body.append(createEl(doc, 'div', 'bio-bim-empty', t("bim.loading-properties")))
          return
        }
        if (link.propertiesError !== null && link.propertiesError !== undefined) {
          const error = createEl(doc, 'div', 'bio-bim-empty bio-bim-error', link.propertiesError.message)
          body.append(error)
          return
        }
        if (!Array.isArray(link.propertySets) || link.propertySets.length === 0) {
          body.append(createEl(doc, 'div', 'bio-bim-empty', t("bim.this-element-has-no-property-sets-ifcpropertyset")))
          return
        }
        for (const set of link.propertySets) {
          const section = createEl(doc, 'section', 'bio-bim-set')
          section.dataset.bimPropSet = set.name ?? ''
          const heading = createEl(doc, 'h4', 'bio-bim-set-title', set.name ?? t("bim.unnamed-property-set"))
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
