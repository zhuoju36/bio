/**
 * 模型树**虚拟化窗口**的纯逻辑（不碰 DOM、不 import three）。
 *
 * ## 为什么需要它
 *
 * 148 MB IFC2X3 实测 24807 行树、9.95 万 DOM 节点，一次性 append 首渲
 * 9293 ms、长任务 4.7 s。虚拟化后 DOM 只保留「可视区 + 上下缓冲」：
 * 典型 900 px 高面板、23 px 行高、overscan 8 → 约 56 行，与总行数无关。
 *
 * ## 行高为什么固定
 *
 * 行的内容都是单行文本 + 图标，天然同高；固定行高才能用
 * `scrollTop = firstVisibleRow × rowHeight` 做 O(1) 映射。若以后允许换行
 * 行高，需要先量高再改这里（以及 `tree-panel.js` 的定位）。
 *
 * ## 坐标口径
 *
 * - `scrollTop`：滚动容器的滚动距离（px，内容坐标系）；
 * - `start/end`：**渲染**区间（半开区间，含 overscan）；
 * - `visibleStart/visibleEnd`：纯视口区间，不含 overscan。两者分开是为了
 *   让"跳转到第 N 行"不被缓冲量影响（与 struct-workbench 的虚拟列表同口径）。
 */

/** 行高（px）：与 `styles.js` 里 `.bio-bim-row` 的固定高度一致。 */
export const TREE_ROW_HEIGHT = 23

/** 上下缓冲行数：滚动时留余量，避免快速滚动露白。 */
export const TREE_OVERSCAN = 8

/**
 * 假 DOM（Node 测试）没有布局，`clientHeight` 为 0。
 *
 * 用 320px 兜底：至少渲染一个视口的行，面板级测试仍能看到全部小树
 * （样本树只有 6–7 行，远小于 320/23 + overscan）。
 */
export const TREE_FALLBACK_VIEWPORT_HEIGHT = 320

function nonNegativeNumber(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return value >= 0 ? value : fallback
}

function positiveNumber(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback
  return value
}

/**
 * 计算一次渲染窗口。
 *
 * @param {{
 *   scrollTop?: number,
 *   viewportHeight?: number,
 *   rowHeight?: number,
 *   totalRows?: number,
 *   overscan?: number,
 * }} options
 * @returns {{
 *   start: number,
 *   end: number,
 *   rowHeight: number,
 *   offsetY: number,
 *   totalHeight: number,
 *   visibleStart: number,
 *   visibleEnd: number,
 * }}
 */
export function computeTreeWindow(options = {}) {
  const rowHeight = positiveNumber(options.rowHeight, TREE_ROW_HEIGHT)
  const totalRows = Math.max(0, Math.floor(nonNegativeNumber(options.totalRows, 0)))
  const overscan = Math.max(0, Math.floor(nonNegativeNumber(options.overscan, TREE_OVERSCAN)))
  const scrollTop = nonNegativeNumber(options.scrollTop, 0)
  const viewportHeight = nonNegativeNumber(options.viewportHeight, 0)

  if (totalRows === 0) {
    return {
      start: 0,
      end: 0,
      rowHeight,
      offsetY: 0,
      totalHeight: 0,
      visibleStart: 0,
      visibleEnd: 0,
    }
  }

  // 视口可能比内容高：向上取整保证最后一行"露出一部分"时也会被渲染。
  const visibleCount = Math.max(1, Math.ceil(viewportHeight / rowHeight))
  const visibleStart = Math.min(
    Math.floor(scrollTop / rowHeight),
    Math.max(0, totalRows - 1),
  )
  const visibleEnd = Math.min(totalRows, visibleStart + visibleCount)
  const start = Math.max(0, visibleStart - overscan)
  const end = Math.min(totalRows, visibleEnd + overscan)

  return {
    start,
    end,
    rowHeight,
    offsetY: start * rowHeight,
    totalHeight: totalRows * rowHeight,
    visibleStart,
    visibleEnd,
  }
}

/**
 * 滚动偏移 → 第一条可见行（纯视口，不含缓冲）。
 *
 * 单独暴露给"滚动到某行 / 状态栏显示当前范围"这类调用方；窗口计算内部
 * 复用它，避免两处口径漂移。
 */
export function firstVisibleTreeRow(scrollTop, rowHeight = TREE_ROW_HEIGHT, totalRows = Infinity) {
  const row = positiveNumber(rowHeight, TREE_ROW_HEIGHT)
  const top = nonNegativeNumber(scrollTop, 0)
  const maxRow = Number.isFinite(totalRows)
    ? Math.max(0, Math.floor(nonNegativeNumber(totalRows, 0)) - 1)
    : Infinity
  return Math.min(Math.floor(top / row), maxRow)
}

/** 行号 → 它在内容坐标系里的 top（px）。行号越界时钳到合法范围。 */
export function treeRowOffset(index, rowHeight = TREE_ROW_HEIGHT, totalRows = Infinity) {
  const row = positiveNumber(rowHeight, TREE_ROW_HEIGHT)
  const safeIndex = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0
  if (Number.isFinite(totalRows)) {
    const maxIndex = Math.max(0, Math.floor(nonNegativeNumber(totalRows, 0)) - 1)
    return Math.min(safeIndex, maxIndex) * row
  }
  return safeIndex * row
}

/**
 * 让第 `index` 行进入视口的 scrollTop（"定位到某行"用）。
 *
 * 已经在视口内时返回当前 scrollTop，避免无意义的滚动跳动。
 */
export function treeScrollTopForRow(
  index,
  options = {},
) {
  const rowHeight = positiveNumber(options.rowHeight, TREE_ROW_HEIGHT)
  const viewportHeight = nonNegativeNumber(options.viewportHeight, 0)
  const current = nonNegativeNumber(options.scrollTop, 0)
  const totalRows = Math.max(0, Math.floor(nonNegativeNumber(options.totalRows, 0)))
  if (totalRows === 0) return 0
  const target = treeRowOffset(index, rowHeight, totalRows)
  const visibleStart = Math.floor(current / rowHeight)
  const visibleCount = Math.max(1, Math.ceil(viewportHeight / rowHeight))
  const visibleEnd = visibleStart + visibleCount
  const targetRow = Math.floor(target / rowHeight)
  if (targetRow >= visibleStart && targetRow < visibleEnd) return current
  // 滚到目标行顶部；最后几行允许滚到最大可滚动位置。
  const maxScroll = Math.max(0, totalRows * rowHeight - viewportHeight)
  return Math.min(target, maxScroll)
}

/** 滚动位置钳制（内容变短时回拉到合法范围）。 */
export function clampTreeScrollTop(scrollTop, options = {}) {
  const rowHeight = positiveNumber(options.rowHeight, TREE_ROW_HEIGHT)
  const viewportHeight = nonNegativeNumber(options.viewportHeight, 0)
  const totalRows = Math.max(0, Math.floor(nonNegativeNumber(options.totalRows, 0)))
  const maxScroll = Math.max(0, totalRows * rowHeight - viewportHeight)
  return Math.min(nonNegativeNumber(scrollTop, 0), maxScroll)
}
