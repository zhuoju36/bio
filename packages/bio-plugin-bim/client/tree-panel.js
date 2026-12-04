/**
 * 左栏「BIM 模型树」面板。
 *
 * 层级：项目 → 场地 → 建筑 → 楼层 → 构件。点击构件选中；点击楼层/空间节点
 * 展开收起；楼层行左侧的圆点切换"在视口里显示/隐藏该楼层"。搜索按
 * 名称/GUID 过滤，命中节点的祖先会保留（否则搜索结果只剩孤零零的构件）。
 *
 * 只读：没有新建/删除/拖拽/重命名，也没有右键菜单——这是查看器的边界。
 */

import { clearNode, createEl, injectPanelStyles } from './dom.js'
import { filterText, flattenTree, summaryText, typeLabel } from './logic.js'

export const TREE_PANEL_ID = 'bio-plugin-bim.model-tree'

/** 只给测试/检查用的稳定选择器前缀。 */
export const TREE_SELECTORS = Object.freeze({
  path: '[data-bim-path]',
  open: '[data-bim-open]',
  search: '[data-bim-search]',
  row: '[data-bim-row]',
  status: '[data-bim-status]',
})

/**
 * @param {ReturnType<import('./bim-store.js').createBimStore>} store
 * @param {{ injectStylesOnce?: Function }} api
 */
export function createModelTreePanel(store, api) {
  return {
    id: TREE_PANEL_ID,
    title: 'BIM 模型树',
    slot: 'left',
    order: 20,
    icon: 'B',
    mount(container) {
      const doc = container.ownerDocument
      const disposeStyles = injectPanelStyles(api, doc)

      const root = createEl(doc, 'div', 'bio-bim-panel')
      const head = createEl(doc, 'div', 'bio-bim-head')

      const titleRow = createEl(doc, 'div', 'bio-bim-title-row')
      const title = createEl(doc, 'span', 'bio-bim-title', 'BIM 模型树')
      const badge = createEl(doc, 'span', 'bio-bim-badge', '')
      titleRow.append(title, badge)
      head.append(titleRow)

      const pathRow = createEl(doc, 'div', 'bio-bim-path-row')
      const pathInput = createEl(doc, 'input', 'bio-bim-input')
      pathInput.dataset.bimPath = ''
      pathInput.placeholder = '/path/to/model.ifc'
      pathInput.title = '输入 IFC 文件路径（宿主本地路径）'
      const openButton = createEl(doc, 'button', 'bio-bim-button', '打开')
      openButton.type = 'button'
      openButton.dataset.bimOpen = ''
      openButton.title = '打开路径里的 IFC 文件'
      pathRow.append(pathInput, openButton)
      head.append(pathRow)

      const searchRow = createEl(doc, 'div', 'bio-bim-search-row')
      const searchInput = createEl(doc, 'input', 'bio-bim-input')
      searchInput.dataset.bimSearch = ''
      searchInput.placeholder = '搜索构件名称 / GUID'
      searchInput.title = '按名称或 GUID 过滤模型树'
      searchRow.append(searchInput)
      head.append(searchRow)

      const rows = createEl(doc, 'div', 'bio-bim-rows')
      const status = createEl(doc, 'div', 'bio-bim-status')
      status.dataset.bimStatus = ''
      root.append(head, rows, status)
      container.append(root)

      const openFromInput = () => {
        const path = String(pathInput.value ?? '').trim()
        if (path === '') {
          api?.notify?.('请先输入 IFC 文件路径。', 'warn')
          return
        }
        void store.openPath(path)
      }
      openButton.addEventListener('click', openFromInput)
      pathInput.addEventListener('keydown', (event) => {
        if (event?.key === 'Enter') openFromInput()
      })
      searchInput.addEventListener('input', () => {
        store.setQuery(String(searchInput.value ?? ''))
      })

      /** 保留滚动位置：每次状态变化重建行，不重建滚动容器。 */
      function render(state) {
        const busy = state.status === 'opening'
        openButton.disabled = busy
        openButton.textContent = busy ? '打开中…' : '打开'
        if (!busy) {
          const sourcePath = state.source?.kind === 'path' ? state.source.path : state.source?.name
          if (typeof sourcePath === 'string' && sourcePath !== '' && pathInput.value !== sourcePath) {
            // 打开成功后把来源反映到输入框；正在输入时不覆盖用户的光标。
            if (doc.activeElement !== pathInput) pathInput.value = sourcePath
          }
        }
        if (doc.activeElement !== searchInput && searchInput.value !== state.query) {
          searchInput.value = state.query
        }

        const view = store.getView()
        const rowsData = state.tree !== null && state.index !== null
          ? flattenTree(state.tree, state.index, {
              query: state.query,
              collapsed: state.collapsed,
              hiddenStoreys: view.hiddenStoreys,
              soloStoreyId: view.soloStoreyId,
              isolatedId: view.isolatedId,
            })
          : []
        badge.textContent = state.summary === null ? '' : `${state.summary.elementCount ?? 0} 构件`

        const scrollTop = rows.scrollTop
        clearNode(rows)
        if (rowsData.length === 0) {
          const empty = createEl(doc, 'div', 'bio-bim-empty')
          if (state.status === 'opening') {
            empty.textContent = '正在打开 IFC 文件…'
          } else if (state.sessionId === null) {
            empty.textContent = '尚未打开 IFC 文件。输入路径后点「打开」，或把 .ifc 文件拖进视口。'
          } else if (state.query.trim() !== '') {
            empty.textContent = `没有名称或 GUID 匹配「${state.query.trim()}」的构件。`
          } else {
            empty.textContent = '这份 IFC 没有可显示的空间结构。'
          }
          rows.append(empty)
        } else {
          for (const row of rowsData) rows.append(createRow(doc, row, store))
        }
        rows.scrollTop = scrollTop

        const soloName = state.soloStoreyId === null
          ? undefined
          : state.index?.storeys.find((item) => item.id === state.soloStoreyId)?.name
        status.className = 'bio-bim-status'
        clearNode(status)
        if (state.error !== null) {
          addClass(status, 'bio-bim-error')
          status.textContent = state.error.message
        } else if (state.status === 'opening') {
          status.textContent = '正在打开 IFC 文件…'
        } else {
          status.textContent = summaryText(state.summary, state.index, view)
          const hint = createEl(doc, 'span', 'bio-bim-muted', ` · ${filterText({ ...view, soloStoreyName: soloName })}`)
          status.append(hint)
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

function createRow(doc, row, store) {
  const element = createEl(doc, 'div', 'bio-bim-row')
  element.dataset.bimRow = row.id
  element.dataset.bimKind = row.kind
  // 树行缩进随 depth 动态变化；用 setProperty（设计 token 门禁允许动态尺寸）。
  element.style.setProperty('padding-left', `${6 + row.depth * 14}px`)
  if (row.kind === 'element') addClass(element, 'is-element')
  if (row.kind === 'element' && store.getState().selectedId === row.id) {
    addClass(element, 'is-selected')
  }
  if (row.hidden) addClass(element, 'is-hidden')
  if (row.matched) addClass(element, 'is-match')

  const arrow = createEl(doc, 'span', 'bio-bim-arrow', row.hasChildren ? (row.expanded ? '▾' : '▸') : '')
  element.append(arrow)

  if (row.kind === 'storey') {
    const eye = createEl(doc, 'button', 'bio-bim-eye', row.hidden ? '○' : '●')
    eye.type = 'button'
    eye.title = row.hidden ? '在视口中显示此楼层' : '在视口中隐藏此楼层'
    eye.setAttribute('aria-pressed', row.hidden ? 'true' : 'false')
    eye.addEventListener('click', (event) => {
      event?.stopPropagation?.()
      store.toggleStoreyHidden(row.id)
    })
    element.append(eye)
  }

  const label = createEl(doc, 'span', 'bio-bim-row-label', row.label)
  element.append(label)

  const kindText = row.kind === 'element'
    ? row.type === undefined
      ? '构件'
      : typeLabel(row.type)
    : undefined
  if (kindText !== undefined) {
    element.append(createEl(doc, 'span', 'bio-bim-row-kind', kindText))
  }
  if (row.kind === 'storey') {
    element.append(createEl(doc, 'span', 'bio-bim-badge', `${row.count ?? 0} 构件`))
  }

  element.addEventListener('click', () => {
    if (row.kind === 'element') {
      void store.selectElement(row.id)
      return
    }
    if (row.hasChildren) store.toggleCollapsed(row.id)
  })
  return element
}

/** 用 className 字符串维护 class（不依赖 classList，假 DOM 也能跑）。 */
function addClass(element, name) {
  const current = String(element.className ?? '').split(/\s+/).filter(Boolean)
  if (!current.includes(name)) current.push(name)
  element.className = current.join(' ')
}
