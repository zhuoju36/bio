/**
 * 左栏「BIM 模型树」面板（**多链接**）。
 *
 * 顶层每个链接一行（专业徽标 + 显示名 + 路径 tooltip + 可见性开关），下面挂
 * 该链接自己的 IFC 空间树（项目 → 场地 → 建筑 → 楼层 → 构件）。默认每个
 * 链接根展开、楼层折叠（沿用单链接时代的规则：首屏只出现"链接 + 楼层"）。
 *
 * ## 虚拟化（M2-A，多链接复用）
 *
 * 24k 行的树不能一次性建 DOM：148 MB 模型实测 9.95 万节点、首渲 9293 ms。
 * 这里固定行高（`TREE_ROW_HEIGHT`），只渲染可视区 + 上下缓冲（`tree-window.js`
 * 纯逻辑），行绝对定位在 `.bio-bim-rows-inner` 里；滚动只换窗口内的行。
 *
 * flatten 结果按输入身份缓存——几何分页每到达一页都会 emit，若每页都重算
 * 全部链接的 24k 行会把虚拟化的收益吐回去。
 *
 * ## 选择键是 (linkId, elementId)
 *
 * 两个 IFC 的 expressID 都是小整数（`"40"` 可以同时是两份文件里的墙），
 * 所以行上同时带 `data-bim-link` 与 `data-bim-row`；高亮用
 * `linkId\u0000elementId` 复合键。修饰键口径与视口一致：无修饰替换、Shift
 * 加选、Ctrl/Cmd 减选。
 *
 * 只读：没有新建/删除/拖拽/重命名，也没有右键菜单——这是查看器的边界。
 */

import { t } from './i18n.js'
import { clearNode, createEl, injectPanelStyles } from './dom.js'
import {
  disciplineIcon,
  disciplineLabel,
  flattenLinkTrees,
  projectFilterText,
  projectSummaryText,
  selectionKey,
  typeLabel,
} from '@building-in-one/bio-bim-view'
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
  search: '[data-bim-search]',
  row: '[data-bim-row]',
  link: '[data-bim-link]',
  rows: '[data-bim-rows]',
  status: '[data-bim-status]',
})

/**
 * @param {ReturnType<import('./project-store.js').createProjectStore>} store
 * @param {{ injectStylesOnce?: Function, notify?: Function }} api
 */
export function createModelTreePanel(store, api) {
  return {
    id: TREE_PANEL_ID,
    title: t("bim.bim-model-tree"),
    slot: 'left',
    order: 20,
    icon: 'B',
    mount(container) {
      const doc = container.ownerDocument
      const disposeStyles = injectPanelStyles(api, doc)

      const root = createEl(doc, 'div', 'bio-bim-panel')
      const head = createEl(doc, 'div', 'bio-bim-head')

      const titleRow = createEl(doc, 'div', 'bio-bim-title-row')
      const title = createEl(doc, 'span', 'bio-bim-title', t("bim.bim-model-tree"))
      const badge = createEl(doc, 'span', 'bio-bim-badge', '')
      titleRow.append(title, badge)
      head.append(titleRow)

      const searchRow = createEl(doc, 'div', 'bio-bim-search-row')
      const searchInput = createEl(doc, 'input', 'bio-bim-input')
      searchInput.dataset.bimSearch = ''
      searchInput.placeholder = t("bim.search-links-element-names-guid")
      searchInput.title = t("bim.filter-the-model-tree-by-link-display-name")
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
      /** 上一次渲染的链接集合：换项目时把滚动条回顶。 */
      let lastLinkSignature = null
      let scrollFrame = 0
      let scrollScheduled = false

      const viewportHeight = () => {
        const measured = Number(rows.clientHeight)
        return Number.isFinite(measured) && measured > 0
          ? measured
          : TREE_FALLBACK_VIEWPORT_HEIGHT
      }

      /**
       * flatten 入参身份：逐链接比较"树/索引/折叠/隐藏/隔离/显隐/显示名"。
       *
       * 不能直接比较 `state.links` 数组：项目 store 每次 commit 都重建快照数组，
       * 数组身份每次都会变，缓存永远不会命中。
       */
      function linkFieldsKey(links) {
        return links.map((link) => [
          link.id,
          link.displayName,
          link.visible,
          link.status,
          link.tree,
          link.index,
          link.collapsed,
          link.hiddenStoreys,
          link.hiddenElements,
          link.soloStoreyId,
          link.isolatedId,
        ])
      }

      function sameKey(previous, next) {
        if (previous === null || previous.fields.length !== next.fields.length) return false
        if (previous.query !== next.query || previous.collapsedLinks !== next.collapsedLinks) {
          return false
        }
        for (let index = 0; index < previous.fields.length; index += 1) {
          const left = previous.fields[index]
          const right = next.fields[index]
          for (let field = 0; field < left.length; field += 1) {
            if (left[field] !== right[field]) return false
          }
        }
        return true
      }

      function rowsFor(state) {
        const key = {
          fields: linkFieldsKey(state.links),
          query: state.query,
          collapsedLinks: state.collapsedLinks,
        }
        if (sameKey(cachedKey, key)) return currentRows
        currentRows = flattenLinkTrees(state.links, {
          query: state.query,
          collapsedLinks: state.collapsedLinks,
        })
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
        // 多选高亮用 Set 判定：虚拟窗口每次滚动都要重建行，若每行都扫
        // selection.entries，24k 选中 + 200 行会退化成 O(n×m)。
        const selectedKeys = new Set(
          (store.getState().selection?.entries ?? []).map((entry) =>
            selectionKey(entry.linkId, entry.elementId),
          ),
        )
        for (let index = window.start; index < window.end; index += 1) {
          const data = currentRows[index]
          const element = createRow(doc, data, store, selectedKeys)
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
          text = t("bim.opening-project")
        } else if (state.links.length === 0) {
          text = t("bim.there-are-no-ifc-links-in-the-project-yet-use")
        } else if (currentRows.length > 0) {
          // 有行就不该再挂"没有空间结构"的说明：默认折叠后首屏只有链接 +
          // 楼层行，误报空树会让用户以为文件坏了。
          text = ''
        } else if (state.query.trim() !== '') {
          text = t("bim.no-links-or-elements-match-name-or-guid-0", { 0: state.query.trim() })
        } else if (state.links.some((link) => link.status === 'error')) {
          const failed = state.links.find((link) => link.status === 'error')
          text = t("bim.link-0-failed-to-load-1", { 0: failed.displayName, 1: failed.error?.message ?? t('bim.unknown-reason') })
        } else {
          text = t("bim.these-links-have-no-spatial-structure-to-display")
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
        if (doc.activeElement !== searchInput && searchInput.value !== state.query) {
          searchInput.value = state.query
        }
        if (state.status === 'opening') badge.textContent = t("bim.opening")
        else if (state.links.length === 0) badge.textContent = ''
        else badge.textContent = t("bim.0-links", { 0: state.links.length })

        rowsFor(state)
        const linkSignature = state.links.map((link) => `${link.id}:${link.status}`).join('|')
        if (linkSignature !== lastLinkSignature) {
          lastLinkSignature = linkSignature
          rows.scrollTop = 0
        }

        renderWindow()
        setEmptyState(state)

        status.className = 'bio-bim-status'
        clearNode(status)
        if (state.error !== null) {
          status.className = 'bio-bim-status bio-bim-error'
          status.textContent = state.error.message
        } else if (state.status === 'opening') {
          status.textContent = t("bim.opening-project")
        } else {
          status.textContent = projectSummaryText(state.links, state.visibleCount)
          const hint = createEl(
            doc,
            'span',
            'bio-bim-muted',
            ` · ${projectFilterText(state.links, { soloStoreyName: soloNameOf(state.links) })}`,
          )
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

/** 单选/多选时楼层过滤名（只用于状态行的一句话描述）。 */
function soloNameOf(links) {
  for (const link of Array.isArray(links) ? links : []) {
    if (link.soloStoreyId === null) continue
    const storey = link.index?.storeys?.find((item) => item.id === link.soloStoreyId)
    if (storey !== undefined) return storey.name
  }
  return undefined
}

function createRow(doc, row, store, selectedKeys) {
  const element = createEl(doc, 'div', 'bio-bim-row')
  element.dataset.bimRow = row.id
  element.dataset.bimKind = row.kind
  if (row.linkId !== undefined) element.dataset.bimLink = row.linkId
  // 树行缩进随 depth 动态变化；用 setProperty（设计 token 门禁允许动态尺寸）。
  element.style.setProperty('padding-left', `${6 + row.depth * 14}px`)

  if (row.kind === 'link') {
    addClass(element, 'is-link')
    if (row.visible === false) addClass(element, 'is-hidden')
    element.title = row.path === '' ? row.label : `${row.label}\n${row.path}`
    const arrow = createEl(doc, 'span', 'bio-bim-arrow', row.hasChildren ? (row.expanded ? '▾' : '▸') : '')
    const icon = createEl(doc, 'span', 'bio-bim-discipline', disciplineIcon(row.discipline))
    icon.title = disciplineLabel(row.discipline)
    const label = createEl(doc, 'span', 'bio-bim-row-label', row.label)
    const path = createEl(doc, 'span', 'bio-bim-row-path', row.path)
    path.title = row.path
    const eye = createEl(doc, 'button', 'bio-bim-eye', row.visible === false ? '○' : '●')
    eye.type = 'button'
    eye.title = row.visible === false ? t("bim.show-this-link-in-the-viewport") : t("bim.hide-this-link-in-the-viewport")
    eye.setAttribute('aria-pressed', row.visible === false ? 'false' : 'true')
    eye.addEventListener('click', (event) => {
      event?.stopPropagation?.()
      store.toggleLinkVisible(row.linkId)
    })
    element.append(arrow, icon, label, path, eye)
    element.addEventListener('click', () => {
      if (row.hasChildren) store.toggleLinkCollapsed(row.linkId)
    })
    return element
  }

  if (row.kind === 'element') addClass(element, 'is-element')
  if (row.kind === 'element' && selectedKeys?.has?.(selectionKey(row.linkId, row.id)) === true) {
    addClass(element, 'is-selected')
  }
  if (row.hidden) addClass(element, 'is-hidden')
  if (row.matched) addClass(element, 'is-match')

  const arrow = createEl(doc, 'span', 'bio-bim-arrow', row.hasChildren ? (row.expanded ? '▾' : '▸') : '')
  element.append(arrow)

  if (row.kind === 'storey') {
    const eye = createEl(doc, 'button', 'bio-bim-eye', row.hidden ? '○' : '●')
    eye.type = 'button'
    eye.title = row.hidden ? t("bim.show-this-storey-in-the-viewport") : t("bim.hide-this-storey-in-the-viewport")
    eye.setAttribute('aria-pressed', row.hidden ? 'true' : 'false')
    eye.addEventListener('click', (event) => {
      event?.stopPropagation?.()
      store.toggleStoreyHidden(row.linkId, row.id)
    })
    element.append(eye)
  }

  const label = createEl(doc, 'span', 'bio-bim-row-label', row.label)
  element.append(label)

  const kindText = row.kind === 'element'
    ? row.type === undefined
      ? t("bim.elements")
      : typeLabel(row.type)
    : undefined
  if (kindText !== undefined) {
    element.append(createEl(doc, 'span', 'bio-bim-row-kind', kindText))
  }
  if (row.kind === 'storey') {
    element.append(createEl(doc, 'span', 'bio-bim-badge', t("bim.0-elements", { 0: row.count ?? 0 })))
  }

  element.addEventListener('click', (event) => {
    if (row.kind === 'element') {
      // 与视口点选同一套修饰键口径：无修饰替换、Shift 加选、Ctrl/Cmd 减选。
      // 树行不支持框选，但"在多选里点掉一个"必须能表达，否则用户只能去
      // 视口重新框一次。
      const toggle = event?.metaKey === true || event?.ctrlKey === true
      const add = event?.shiftKey === true
      const item = { linkId: row.linkId, elementId: row.id }
      if (toggle) store.selectElements([item], { mode: 'toggle' })
      else if (add) store.selectElements([item], { mode: 'add' })
      else void store.selectElement(row.linkId, row.id)
      return
    }
    if (row.hasChildren) store.toggleCollapsed(row.linkId, row.id)
  })
  return element
}

/** 用 className 字符串维护 class（不依赖 classList，假 DOM 也能跑）。 */
function addClass(element, name) {
  const current = String(element.className ?? '').split(/\s+/).filter(Boolean)
  if (!current.includes(name)) current.push(name)
  element.className = current.join(' ')
}
