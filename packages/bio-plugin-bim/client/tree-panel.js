/**
 * 左栏「BIM 模型树」面板。
 *
 * 层级：项目 → 场地 → 建筑 → 楼层 → 构件。点击构件选中；点击楼层/空间节点
 * 展开收起；楼层行左侧的圆点切换"在视口里显示/隐藏该楼层"。搜索按
 * 名称/GUID 过滤，命中节点的祖先会保留（否则搜索结果只剩孤零零的构件）。
 *
 * ## 虚拟化（M2-A）
 *
 * 24k 行的树不能一次性建 DOM：148 MB 模型实测 9.95 万节点、首渲 9293 ms。
 * 这里固定行高（`TREE_ROW_HEIGHT`），只渲染可视区 + 上下缓冲（`tree-window.js`
 * 纯逻辑），滚动时在 `requestAnimationFrame` 里重算窗口；DOM 行数只与面板
 * 高度有关（典型 ≤ 200）。
 *
 * **不重建滚动容器**：行列表放在 `.bio-bim-rows-inner`（高度 = 总行数 × 行高）
 * 里，行绝对定位在内容坐标系；滚动时只换 inner 的子节点，`rows.scrollTop`
 * 原样保留。
 *
 * 展开/折叠、楼层显隐、搜索过滤仍走 `flattenTree`，语义与虚拟化前一致；
 * flatten 结果按状态身份缓存——几何分页每到达一页都会 emit，若每页都重算
 * 24k 行会把首树优化又吐回去。
 *
 * 只读：没有新建/删除/拖拽/重命名，也没有右键菜单——这是查看器的边界。
 */

import { clearNode, createEl, injectPanelStyles } from './dom.js'
import { filterText, flattenTree, summaryText, typeLabel } from './logic.js'
import {
  TREE_FALLBACK_VIEWPORT_HEIGHT,
  TREE_OVERSCAN,
  TREE_ROW_HEIGHT,
  clampTreeScrollTop,
  computeTreeWindow,
} from './tree-window.js'

export const TREE_PANEL_ID = 'bio-plugin-bim.model-tree'

/** 只给测试/检查用的稳定选择器前缀。 */
export const TREE_SELECTORS = Object.freeze({
  path: '[data-bim-path]',
  open: '[data-bim-open]',
  search: '[data-bim-search]',
  row: '[data-bim-row]',
  rows: '[data-bim-rows]',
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

      /**
       * 滚动容器固定高度（styles.js: flex 子项 + overflow:auto）；
       * inner 承担"总高度占位"，行绝对定位在内容坐标系里。
       */
      const rows = createEl(doc, 'div', 'bio-bim-rows')
      rows.dataset.bimRows = ''
      const rowsInner = createEl(doc, 'div', 'bio-bim-rows-inner')
      const status = createEl(doc, 'div', 'bio-bim-status')
      status.dataset.bimStatus = ''
      rows.append(rowsInner)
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

      // ── 虚拟化状态 ────────────────────────────────────────────
      /** 当前展开后的完整行数据（纯数据，不随滚动重算）。 */
      let currentRows = []
      /** flatten 结果的输入身份；字段身份都没变就直接复用。 */
      let cachedKey = null
      /** 空态元素：行数为 0 时挂在 rows 上。 */
      let emptyEl = null
      let emptyText = ''
      /** 上一次渲染的会话 id：换文件时把滚动条回顶。 */
      let lastSessionId = null
      let scrollFrame = 0
      let scrollScheduled = false

      const viewportHeight = () => {
        const measured = Number(rows.clientHeight)
        return Number.isFinite(measured) && measured > 0
          ? measured
          : TREE_FALLBACK_VIEWPORT_HEIGHT
      }

      /** 与 `flattenTree` 入参一一对应的身份比较缓存。 */
      function rowsFor(state, view) {
        const key = {
          tree: state.tree,
          index: state.index,
          query: state.query,
          collapsed: state.collapsed,
          hidden: view.hiddenStoreys,
          hiddenElements: view.hiddenElements,
          solo: view.soloStoreyId,
          isolated: view.isolatedId,
        }
        if (
          cachedKey !== null &&
          cachedKey.tree === key.tree &&
          cachedKey.index === key.index &&
          cachedKey.query === key.query &&
          cachedKey.collapsed === key.collapsed &&
          cachedKey.hidden === key.hidden &&
          cachedKey.hiddenElements === key.hiddenElements &&
          cachedKey.solo === key.solo &&
          cachedKey.isolated === key.isolated
        ) {
          return currentRows
        }
        currentRows = state.tree !== null && state.index !== null
          ? flattenTree(state.tree, state.index, {
              query: state.query,
              collapsed: state.collapsed,
              hiddenStoreys: view.hiddenStoreys,
              hiddenElements: view.hiddenElements,
              soloStoreyId: view.soloStoreyId,
              isolatedId: view.isolatedId,
            })
          : []
        cachedKey = key
        return currentRows
      }

      /** 只重建可视窗口内的行；行数固定，DOM 数量与总行数无关。 */
      function renderWindow() {
        const total = currentRows.length
        rowsInner.style.setProperty('height', `${total * TREE_ROW_HEIGHT}px`)
        rowsInner.style.setProperty('position', 'relative')

        // 内容变短（搜索/折叠）时浏览器会自己钳 scrollTop；假 DOM 不会，
        // 这里显式钳一次，避免测试与真实环境行为分叉。
        const clamped = clampTreeScrollTop(rows.scrollTop, {
          rowHeight: TREE_ROW_HEIGHT,
          viewportHeight: viewportHeight(),
          totalRows: total,
        })
        if (clamped !== rows.scrollTop) rows.scrollTop = clamped

        const window = computeTreeWindow({
          scrollTop: rows.scrollTop,
          viewportHeight: viewportHeight(),
          rowHeight: TREE_ROW_HEIGHT,
          totalRows: total,
          overscan: TREE_OVERSCAN,
        })

        clearNode(rowsInner)
        // 多选高亮用 Set 判定：虚拟窗口每次滚动都要重建行，若每行都
        // `selectedIds.includes(...)`，24k 选中 + 200 行会退化成 O(n×m)。
        const selectedIds = new Set(store.getState().selectedIds ?? [])
        for (let index = window.start; index < window.end; index += 1) {
          const data = currentRows[index]
          const element = createRow(doc, data, store, selectedIds)
          // 行高/位置是运行时布局值（pixel），用 setProperty；设计 token 门禁
          // 只拦 `.style.xxx =` 这类主题样式写法。
          element.style.setProperty('top', `${index * TREE_ROW_HEIGHT}px`)
          element.style.setProperty('height', `${TREE_ROW_HEIGHT}px`)
          rowsInner.append(element)
        }
        // 给浏览器冒烟测试/验收一个可断言的 DOM 行数（不是总行数）。
        rows.dataset.bimRenderedRows = String(window.end - window.start)
        rows.dataset.bimTotalRows = String(total)
      }

      function setEmptyState(state) {
        let text = ''
        if (state.status === 'opening') {
          text = '正在打开 IFC 文件…'
        } else if (state.sessionId === null) {
          text = '尚未打开 IFC 文件。输入路径后点「打开」，或把 .ifc 文件拖进视口。'
        } else if (currentRows.length > 0) {
          // 有行就不该再挂"没有空间结构"的说明：默认折叠后首屏只有楼层行，
          // 曾经的实现会在这时误报空树（截图里能看到行和空态同时出现）。
          text = ''
        } else if (state.query.trim() !== '') {
          text = `没有名称或 GUID 匹配「${state.query.trim()}」的构件。`
        } else {
          text = '这份 IFC 没有可显示的空间结构。'
        }
        if (text === '') {
          if (emptyEl !== null) {
            emptyEl.remove()
            emptyEl = null
          }
          return
        }
        if (emptyEl === null) {
          emptyEl = createEl(doc, 'div', 'bio-bim-empty')
          rows.append(emptyEl)
        }
        if (emptyText !== text) {
          emptyEl.textContent = text
          emptyText = text
        }
      }

      const onScroll = () => {
        if (scrollScheduled) return
        scrollScheduled = true
        const paint = () => {
          scrollScheduled = false
          // 面板已卸载/行已清空时不再画：卸载后滚动事件可能迟到。
          if (rows.childNodes.length === 0) return
          renderWindow()
        }
        if (typeof globalThis.requestAnimationFrame === 'function') {
          scrollFrame = globalThis.requestAnimationFrame(paint)
        } else {
          // Node/假 DOM：同步执行，测试可断言滚动后的窗口。
          paint()
        }
      }
      rows.addEventListener('scroll', onScroll)
      // 面板从"还没布局"（clientHeight=0 → 兜底 320）变成真实高度时，
      // 需要按新视口重算窗口，否则底部会空一块直到用户滚动。
      let resizeObserver = null
      if (typeof globalThis.ResizeObserver === 'function') {
        resizeObserver = new globalThis.ResizeObserver(() => renderWindow())
        resizeObserver.observe(rows)
      }

      /** 保留滚动位置：每次状态变化重建窗口，不重建滚动容器。 */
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
        const rowsData = rowsFor(state, view)
        badge.textContent = state.summary === null ? '' : `${state.summary.elementCount ?? 0} 构件`

        if (state.sessionId !== lastSessionId) {
          lastSessionId = state.sessionId
          rows.scrollTop = 0
        }

        renderWindow()
        setEmptyState({ ...state, status: state.status, query: state.query })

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
        disconnectScroll()
        disposeStyles()
        root.remove()
      }

      function disconnectScroll() {
        rows.removeEventListener('scroll', onScroll)
        resizeObserver?.disconnect?.()
        resizeObserver = null
        if (scrollFrame !== 0 && typeof globalThis.cancelAnimationFrame === 'function') {
          globalThis.cancelAnimationFrame(scrollFrame)
        }
        scrollFrame = 0
      }
    },
  }
}

function createRow(doc, row, store, selectedIds) {
  const element = createEl(doc, 'div', 'bio-bim-row')
  element.dataset.bimRow = row.id
  element.dataset.bimKind = row.kind
  // 树行缩进随 depth 动态变化；用 setProperty（设计 token 门禁允许动态尺寸）。
  element.style.setProperty('padding-left', `${6 + row.depth * 14}px`)
  if (row.kind === 'element') addClass(element, 'is-element')
  if (row.kind === 'element' && selectedIds?.has?.(row.id) === true) {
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

  element.addEventListener('click', (event) => {
    if (row.kind === 'element') {
      // 与视口点选同一套修饰键口径：无修饰替换、Shift 加选、Ctrl/Cmd 减选。
      // 树行不支持框选，但"在多选里点掉一个"必须能表达，否则用户只能去
      // 视口重新框一次。
      const toggle = event?.metaKey === true || event?.ctrlKey === true
      const add = event?.shiftKey === true
      if (toggle) store.selectElements([row.id], { mode: 'toggle' })
      else if (add) store.selectElements([row.id], { mode: 'add' })
      else void store.selectElement(row.id)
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
