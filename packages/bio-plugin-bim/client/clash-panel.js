/**
 * 底部栏「碰撞结果」标签页（M3）。
 *
 * 只做展示与定位，不做计算：结果由项目 store 的 `runClashCheck()` 写入
 * `state.clashes`（随项目文档 `view.clashes` 保存/恢复），点一行调
 * `store.focusClash(id)`——跨链接选中两个构件 + 相机飞向碰撞点，全部复用
 * 已有的选择/视口能力。
 *
 * 正常宿主把它注册为共享底部 dock 的标签（与 AI 助手平级，排在 AI 右侧）；
 * 没有 `registerDockTab` 的旧宿主退回 `bottom` 槽位的面板。
 *
 * ## 为什么是底部标签而不是对话框里的列表
 *
 * 点一条结果要**看着视口**确认"是不是真的撞了"；模态对话框会把视口遮住，
 * 用户只能先关窗再找。所以参数在对话框（功能区「碰撞检查…」），结果常驻
 * 底部：选链接/阈值是一次性动作，读结果/定位是反复动作。
 *
 * ## 渲染上限
 *
 * 宿主默认最多 5000 条。一次建 5000 行 DOM 会卡住主线程，这里只渲染前
 * {@link CLASH_ROW_LIMIT} 条，并在标题栏注明"共 N 条（仅显示前 M 条）"。
 * 需要全部结果时可以再点「碰撞检查…」调小 maxResults 分批看，或直接读
 * 项目文档的 `view.clashes`。
 */

import { t } from './i18n.js'
import { clearNode, createEl, injectPanelStyles } from './dom.js'

export const CLASH_PANEL_ID = 'bio-plugin-bim.clash'

/** dock 标签的稳定 key（持久化活动标签/尺寸用）。 */
export const CLASH_TAB_KEY = 'bim.clash'

/** 结果列表一次最多渲染多少行（见文件头「渲染上限」）。 */
export const CLASH_ROW_LIMIT = 500

/** 稳定选择器（测试/验收脚本按它找元素）。 */
export const CLASH_PANEL_SELECTORS = Object.freeze({
  row: '[data-bim-clash]',
  empty: '[data-bim-clash-empty]',
  status: '[data-bim-clash-status]',
  count: '[data-bim-clash-count]',
})

const KIND_LABELS = Object.freeze({
  hard: t("bim.hard-clash"),
  clearance: t("bim.clearance-2"),
})

const SEVERITY_LABELS = Object.freeze({
  low: t("bim.minor"),
  medium: t("bim.moderate"),
  high: t("bim.major"),
})

/** 坐标显示到毫米（0.001 m），避免一行里出现 1.2345678901234。 */
function formatPoint(point) {
  if (!Array.isArray(point) || point.length < 3) return '—'
  return `(${point.slice(0, 3).map((value) => formatNumber(Number(value), 3)).join(', ')})`
}

function formatNumber(value, digits) {
  if (!Number.isFinite(value)) return '—'
  return String(Number(value.toFixed(digits)))
}

function formatDistance(distance) {
  if (!Number.isFinite(distance)) return ''
  // <1 m 用毫米显示：净距读数是毫米级判断，别让 0.04 显示成 "0.04 m"。
  if (distance < 1) return `${Math.round(distance * 1000)} mm`
  return `${formatNumber(distance, 3)} m`
}

function kindText(clash) {
  const kind = KIND_LABELS[clash.kind] ?? clampKind(clash.kind)
  const severity = SEVERITY_LABELS[clash.severity]
  return severity === undefined ? kind : `${kind} · ${severity}`
}

function clampKind(kind) {
  return typeof kind === 'string' && kind !== '' ? kind : t("bim.clash")
}

function linkLabel(state, linkId) {
  const link = state.links.find((item) => item.id === linkId)
  return link?.displayName ?? linkId
}

/**
 * @param {ReturnType<import('./project-store.js').createProjectStore>} store
 * @param {{ injectStylesOnce?: Function, notify?: Function }} api
 */
export function createClashPanel(store, api, options = {}) {
  const docked = options.docked === true
  return {
    id: CLASH_PANEL_ID,
    title: t("bim.clash-results"),
    ...(docked ? {} : { slot: 'bottom', order: 30 }),
    mount(container) {
      const doc = container.ownerDocument
      const disposeStyles = injectPanelStyles(api, doc)

      const root = createEl(doc, 'div', 'bio-bim-panel bio-bim-clash')
      const head = createEl(doc, 'div', 'bio-bim-head')
      const titleRow = createEl(doc, 'div', 'bio-bim-title-row')
      const title = createEl(doc, 'span', 'bio-bim-title', t("bim.clash-results"))
      const count = createEl(doc, 'span', 'bio-bim-badge bio-bim-clash-count', '0')
      count.dataset.bimClashCount = ''
      titleRow.append(title, count)
      const status = createEl(doc, 'div', 'bio-bim-muted bio-bim-clash-status')
      status.dataset.bimClashStatus = ''
      // dock 模式下标签本身已经写了「碰撞结果」，内容里不再重复标题；
      // 只在有进度/统计时显示状态行，空的时候整块头部收起。
      if (!docked) head.append(titleRow)
      head.append(status)

      const empty = createEl(doc, 'div', 'bio-bim-clash-empty')
      empty.dataset.bimClashEmpty = ''
      const rows = createEl(doc, 'div', 'bio-bim-rows bio-bim-clash-rows')
      root.append(head, empty, rows)
      container.append(root)

      /** 行点击：跨链接选中 + 相机定位（失败提示由 store 负责）。 */
      function rowOf(state, clash) {
        const row = createEl(doc, 'button', 'bio-bim-clash-row')
        row.type = 'button'
        row.dataset.bimClash = clash.id
        const elementPair =
          `${linkLabel(state, clash.linkA)} / ${clash.elementA}` +
          ` ↔ ${linkLabel(state, clash.linkB)} / ${clash.elementB}`
        row.title = `${elementPair} · ${formatPoint(clash.point)}`

        row.append(createEl(doc, 'span', 'bio-bim-clash-kind', kindText(clash)))
        row.append(createEl(doc, 'span', 'bio-bim-clash-pair', elementPair))
        row.append(createEl(doc, 'span', 'bio-bim-clash-point', formatPoint(clash.point)))
        if (clash.kind === 'clearance' && Number.isFinite(clash.distance)) {
          row.append(createEl(doc, 'span', 'bio-bim-clash-distance', formatDistance(clash.distance)))
        }
        row.addEventListener('click', () => {
          store.focusClash(clash.id)
        })
        return row
      }

      function render(state) {
        const clashes = Array.isArray(state.clashes) ? state.clashes : []
        const hard = clashes.filter((item) => item.kind === 'hard').length
        const clearance = clashes.filter((item) => item.kind === 'clearance').length
        const stats = state.clashStats
        count.textContent = String(clashes.length)

        let statusText = ''
        if (state.clashStatus === 'running') {
          statusText = t("bim.computing-clashes-results-will-appear-here-when")
        } else if (state.clashError !== null && state.clashError !== undefined) {
          statusText = t("bim.the-last-clash-check-failed-0", { 0: state.clashError.message ?? t('bim.unknown-error') })
        } else if (clashes.length > 0) {
          const parts = [t("bim.0-items", { 0: clashes.length }), t("bim.hard-clashes-0", { 0: hard }), t("bim.clearance-0", { 0: clearance })]
          if (stats !== null && stats !== undefined) {
            parts.push(`${stats.elapsedMs} ms`)
            if (stats.coordinateSpace === 'file') parts.push(t("bim.file-coordinates"))
            else parts.push(t("bim.aligned-coordinates"))
          }
          statusText = parts.join(' · ')
          if (stats?.truncated === true) {
            const reasons = Array.isArray(stats.truncationReasons) && stats.truncationReasons.length > 0
              ? stats.truncationReasons.join('、')
              : t("bim.budget")
            statusText += t("bim.incomplete-results-0", { 0: reasons })
          }
          if (clashes.length > CLASH_ROW_LIMIT) {
            statusText += t("bim.showing-only-the-first-0-items", { 0: CLASH_ROW_LIMIT })
          }
        } else if (stats !== null && stats !== undefined) {
          // 已经算过但是 0 条：不能显示成"还没有算过"，否则用户会重复点。
          const coordinate = stats.coordinateSpace === 'file' ? t("bim.file-coordinates") : t("bim.aligned-coordinates")
          statusText = t("bim.0-items-0-ms-1", { 0: stats.elapsedMs, 1: coordinate })
          if (stats.truncated === true) {
            const reasons = Array.isArray(stats.truncationReasons) && stats.truncationReasons.length > 0
              ? stats.truncationReasons.join('、')
              : t("bim.budget")
            statusText += t("bim.incomplete-results-0", { 0: reasons })
          }
        }
        status.textContent = statusText
        status.hidden = statusText === ''
        head.hidden = docked && statusText === ''
        root.dataset.bimClashCount = String(clashes.length)
        root.dataset.bimClashTruncated = stats?.truncated === true ? 'true' : 'false'

        clearNode(rows)
        if (clashes.length > 0) {
          for (const clash of clashes.slice(0, CLASH_ROW_LIMIT)) {
            rows.append(rowOf(state, clash))
          }
        }

        if (clashes.length > 0) {
          empty.hidden = true
        } else {
          empty.hidden = false
          if (state.clashStatus === 'running') {
            empty.textContent = t("bim.computing-clashes")
          } else if (state.clashError !== null && state.clashError !== undefined) {
            empty.textContent = t("bim.the-last-clash-check-failed-0-adjust-the", { 0: state.clashError.message ?? t('bim.unknown-error') })
          } else if (state.links.length < 2) {
            empty.textContent = t("bim.import-at-least-two-ifc-links-to-run-a-clash-2")
          } else if (state.clashStats !== null && state.clashStats !== undefined) {
            empty.textContent =
              t("bim.clash-check-finished-no-clashes-found-try-a") +
              t("bim.or-check-whether-the-two-links-are-aligned")
          } else {
            empty.textContent =
              t("bim.no-clash-results-yet-run-view-clash-check-with") +
              t("bim.results-are-saved-with-the-project-and-clicking")
          }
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

/**
 * 造「碰撞结果」dock 标签（正常宿主）。
 *
 * 与 AI 助手共用一条底部 dock：AI 标签 order=5，本标签 order=20，位于其右侧。
 * 结果列表复用同一个面板渲染；dock 模式不重复标题（标签已经写了标题）。
 */
export function createClashDockTab(store, api) {
  const panel = createClashPanel(store, api, { docked: true })
  return {
    id: CLASH_PANEL_ID,
    key: CLASH_TAB_KEY,
    title: t("bim.clash-results"),
    icon: '⚠',
    order: 20,
    focusOnTyping: false,
    mount(container, context) {
      return panel.mount(container, context)
    },
  }
}
