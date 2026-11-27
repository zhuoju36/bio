/**
 * 通用虚拟列表：DOM 只保留"可见行 + 上下缓冲行"。
 *
 * ## 为什么需要它
 *
 * 10 万构件 = 10 万行 `<tr>` / 10 万个树节点。浏览器为每个元素建布局对象，
 * 光解析样式就要数秒，滚动直接卡死。虚拟列表把 DOM 行数从 `count` 降到
 * `可见行数 + 2 × overscan`，与数据量无关。
 *
 * ## 两种行布局
 *
 * 1. **overlay（默认，树用）**：一个高度占位 div（`height = count × rowHeight`）
 *    撑开滚动条，行容器绝对定位在 `top = start × rowHeight`。行是普通 div，
 *    适合 flex/普通流内容。
 * 2. **rows（表格用）**：原生 `<table>` 的 `<tr>` 不能被可靠地绝对定位，
 *    所以用"上占位行 + 可见行 + 下占位行"（两个 `<tr>` 的 `height` 撑开）。
 *    这样 sticky 表头、列宽合并、`:nth-child` 斑马纹都还是原生表格行为。
 *
 * 两种布局对调用方的契约完全一样：`renderRow(index, reuse)` 产出/复用行元素，
 * 本模块负责行的位置、`data-index`、DOM 数量与销毁。
 *
 * ## 行复用（60fps 的关键）
 *
 * 滚动时不 `innerHTML = ''` 再重建所有行：离开窗口的行元素会被**回收**，
 * 以第二个参数 `reuse` 交给 `renderRow(index, reuse)`。渲染器可以：
 *
 * - 直接改 `reuse` 的内容并返回它（**同一个 DOM 节点**，`data-index` 变了）——
 *   这是推荐写法，表格/树都这么做；
 * - 忽略 `reuse`、返回一个新节点——本模块会原位替换（内容正确，但多一次分配）。
 *
 * ## 可见区间
 *
 * `visibleRange` 是**纯视口**区间（不含 overscan）：`scrollTop = 50 × rowHeight`
 * 时 `start = 50`。overscan 只影响实际渲染的行数，不改变这个语义——否则
 * "跳到第 50 行"这类调用方会拿到 44，难以推理。
 *
 * ## 对 scrollHost 的要求
 *
 * 固定高度 + `overflow: auto`。**高度必须由外部布局给定**（flex 子项、
 * `height: 100%`、固定 px 都可以）：如果高度是 auto，占位 div 会把容器撑到
 * `count × rowHeight`，虚拟化就失效了。Node 测试的 DOM 替身没有布局，
 * 此时 `clientHeight` 为 0，本模块退回到 `fallbackViewportHeight`（默认 320px），
 * 仍然只渲染一个视口的行。
 */

const DEFAULT_OVERSCAN = 6
const DEFAULT_FALLBACK_VIEWPORT = 320

function isElement(value) {
  return value !== null && typeof value === 'object' && typeof value.nodeType === 'number'
}

function nonNegativeInteger(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const integer = Math.trunc(value)
  return integer >= 0 ? integer : fallback
}

/**
 * @param {{
 *   scrollHost: HTMLElement,
 *   rowHeight: number,
 *   overscan?: number,
 *   renderRow: (index: number, reuse?: HTMLElement) => HTMLElement,
 *   layout?: 'overlay' | 'rows',
 *   rowParent?: HTMLElement,
 *   createSpacer?: () => { element: HTMLElement, setHeight: (height: number) => void },
 *   fallbackViewportHeight?: number,
 *   onScroll?: (scrollTop: number) => void,
 *   onRange?: (range: { start: number, end: number }) => void,
 * }} options
 */
export function createVirtualList(options) {
  if (options === null || typeof options !== 'object') {
    throw new Error('createVirtualList 需要 options 对象')
  }
  const {
    scrollHost,
    renderRow,
    createSpacer,
    onScroll,
    onRange,
    rowParent,
  } = options
  if (scrollHost === null || typeof scrollHost !== 'object' || typeof scrollHost.append !== 'function') {
    throw new Error('createVirtualList 需要 scrollHost（固定高度、overflow:auto 的容器）')
  }
  if (typeof renderRow !== 'function') {
    throw new Error('createVirtualList 需要 renderRow(index, reuse) 函数')
  }

  const layout = options.layout === 'rows' ? 'rows' : 'overlay'
  if (layout === 'rows') {
    if (rowParent === null || typeof rowParent !== 'object' || typeof rowParent.append !== 'function') {
      throw new Error('rows 布局需要 rowParent（例如 <tbody>）')
    }
    if (typeof createSpacer !== 'function') {
      throw new Error('rows 布局需要 createSpacer() 造上/下占位行')
    }
  }

  let rowHeight = Number.isFinite(options.rowHeight) && options.rowHeight > 0
    ? options.rowHeight
    : 26
  const overscan = nonNegativeInteger(options.overscan, DEFAULT_OVERSCAN)
  const fallbackViewportHeight = Number.isFinite(options.fallbackViewportHeight)
    && options.fallbackViewportHeight > 0
    ? options.fallbackViewportHeight
    : DEFAULT_FALLBACK_VIEWPORT

  const ownerDocument = scrollHost.ownerDocument
    ?? (typeof globalThis.document === 'object' ? globalThis.document : undefined)
  if (ownerDocument === undefined) {
    throw new Error('createVirtualList 找不到 ownerDocument：不能创建占位/行容器')
  }

  let count = 0
  let destroyed = false
  /** @type {{ start: number, end: number }} */
  let visibleRange = { start: 0, end: 0 }
  /** @type {Array<{ element: HTMLElement | null, index: number }>} */
  let slots = []

  // ── 容器结构 ────────────────────────────────────────────────
  // overlay：scrollHost > content(高度占位) > rowsHost(绝对定位)
  // rows：rowParent > topSpacer / 可见行 / bottomSpacer
  let content = null
  let rowsHost = null
  let topSpacer = null
  let bottomSpacer = null

  if (layout === 'overlay') {
    content = ownerDocument.createElement('div')
    content.className = 'bio-virtual-spacer'
    content.style.cssText = 'position:relative;width:100%;height:0'
    rowsHost = ownerDocument.createElement('div')
    rowsHost.className = 'bio-virtual-rows'
    rowsHost.style.cssText = 'position:absolute;left:0;right:0;top:0'
    content.append(rowsHost)
    scrollHost.append(content)
  } else {
    topSpacer = createSpacer()
    bottomSpacer = createSpacer()
    rowParent.append(topSpacer.element)
    rowParent.append(bottomSpacer.element)
  }

  // ── 区间计算 ────────────────────────────────────────────────

  const viewportHeight = () => {
    const height = Number(scrollHost.clientHeight)
    return Number.isFinite(height) && height > 0 ? height : fallbackViewportHeight
  }

  /**
   * 纯视口区间 + 渲染区间。
   *
   * 视口行数用 `ceil`：视图高 260、行高 26 → 10 行；高 261 时最后一行的
   * 一部分也要渲染，否则会露白。
   */
  const computeWindow = () => {
    const scrollTop = Number.isFinite(scrollHost.scrollTop) ? Math.max(0, scrollHost.scrollTop) : 0
    const viewport = viewportHeight()
    const visibleStart = Math.min(count, Math.floor(scrollTop / rowHeight))
    const visibleCount = Math.max(1, Math.ceil(viewport / rowHeight))
    const visibleEnd = Math.min(count, visibleStart + visibleCount)
    const start = Math.max(0, visibleStart - overscan)
    const end = Math.min(count, visibleEnd + overscan)
    return { start, end, visibleStart, visibleEnd }
  }

  const clampScrollTop = () => {
    const maxScroll = Math.max(0, count * rowHeight - viewportHeight())
    if (!Number.isFinite(scrollHost.scrollTop)) {
      scrollHost.scrollTop = 0
      return
    }
    if (scrollHost.scrollTop > maxScroll) scrollHost.scrollTop = maxScroll
    if (scrollHost.scrollTop < 0) scrollHost.scrollTop = 0
  }

  // ── 行元素管理 ──────────────────────────────────────────────

  const attachElement = (element) => {
    if (layout === 'overlay') rowsHost.append(element)
    else rowParent.insertBefore(element, bottomSpacer.element)
  }

  const detachElement = (element) => {
    if (element === null || element === undefined) return
    if (element.parentNode !== null && element.parentNode !== undefined && typeof element.remove === 'function') {
      element.remove()
    }
  }

  const replaceElement = (previous, next) => {
    const parent = previous.parentNode
    if (parent === null || parent === undefined || typeof parent.insertBefore !== 'function') {
      attachElement(next)
      return
    }
    parent.insertBefore(next, previous)
    detachElement(previous)
  }

  const positionElement = (element, index) => {
    if (element === null || element === undefined || element.style === undefined) return
    element.style.height = `${rowHeight}px`
    element.style.boxSizing = 'border-box'
    if (layout === 'overlay') {
      element.style.position = 'absolute'
      element.style.left = '0'
      element.style.right = '0'
      // 绝对坐标（不是相对本次渲染窗口）：content 的高度是 count × 行高，
      // 行必须落在内容坐标系里，才能跟着 scrollTop 一起滚。早期写成
      // `(index - renderStart)` 时，窗口起点一到 overscan 之外，所有行就
      // 被画到内容顶部（滚一下树就空白）。
      element.style.top = `${index * rowHeight}px`
    }
  }

  const markIndex = (element, index) => {
    if (element.dataset !== undefined) element.dataset.index = String(index)
    else if (typeof element.setAttribute === 'function') element.setAttribute('data-index', String(index))
  }

  /**
   * 把一个槽位绑定到第 `index` 行。
   *
   * - 槽位还没有元素：`renderRow(index)` 新建；
   * - 已有元素且 index 变了（或 `force`）：`renderRow(index, previous)` 让它就地更新；
   *   返回同一个节点 = 复用成功，返回新节点 = 原位替换。
   */
  const bindSlot = (slot, index, force = false) => {
    const previous = slot.element
    if (previous === null) {
      const element = renderRow(index)
      if (!isElement(element)) {
        throw new Error(
          `renderRow(${String(index)}) 没有返回 DOM 元素：虚拟列表无法定位这一行。`,
        )
      }
      slot.element = element
      attachElement(element)
      markIndex(element, index)
      positionElement(element, index)
      slot.index = index
      return
    }

    if (force || slot.index !== index) {
      // 第二个参数是"可复用的旧行"；渲染器返回同一个节点表示它已就地改好内容。
      const next = renderRow(index, previous)
      if (isElement(next) && next !== previous) {
        slot.element = next
        replaceElement(previous, next)
        markIndex(next, index)
        positionElement(next, index)
      } else {
        markIndex(previous, index)
        positionElement(previous, index)
      }
    } else {
      // 行没变：只保证位置/序号是最新的（行高变化时据此重排）。
      markIndex(previous, index)
      positionElement(previous, index)
    }
    slot.index = index
  }

  /** rows 布局里按 index 顺序重排 DOM；overlay 布局位置靠 top，不需要顺序。 */
  const orderElements = () => {
    if (layout !== 'rows') return
    for (const slot of slots) {
      if (slot.element !== null) rowParent.insertBefore(slot.element, bottomSpacer.element)
    }
  }

  /** 行数/视口变化导致槽位数变化：回收已有元素并重建槽位（元素仍然复用）。 */
  const rebuild = (start, span) => {
    // 旧元素**留在 DOM 里**：bindSlot 收到 reuse 时假定它已挂载，只改内容/位置。
    // 若先 detach 再复用，元素会从 DOM 里消失（只剩新建的那几行）。
    const existing = []
    for (const slot of slots) {
      if (slot.element !== null) existing.push(slot.element)
    }
    slots = []
    for (let step = 0; step < span; step += 1) {
      const slot = { element: existing[step] ?? null, index: -1 }
      slots.push(slot)
      bindSlot(slot, start + step)
    }
    // 多出来的旧元素（窗口变小）才真正移除。
    for (let step = span; step < existing.length; step += 1) detachElement(existing[step])
    orderElements()
  }

  /** 向下滚：最上面的 k 个槽位回收，绑定到新进入底部的 k 行，并移到 DOM 末尾。 */
  const rotateDown = (k, start, span, oldStart) => {
    const moved = slots.splice(0, k)
    const enteringBase = oldStart + span
    for (let step = 0; step < moved.length; step += 1) {
      bindSlot(moved[step], enteringBase + step)
    }
    if (layout === 'rows') {
      for (const slot of moved) {
        if (slot.element !== null) rowParent.insertBefore(slot.element, bottomSpacer.element)
      }
    }
    slots.push(...moved)
  }

  /** 向上滚：最下面的 k 个槽位回收，绑定到新进入顶部的 k 行，并插到 DOM 最前。 */
  const rotateUp = (k, start) => {
    const moved = slots.splice(slots.length - k, k)
    for (let step = 0; step < moved.length; step += 1) {
      bindSlot(moved[step], start + step)
    }
    if (layout === 'rows' && slots.length > 0) {
      const reference = slots[0].element
      for (const slot of moved) {
        if (slot.element !== null && reference !== null && reference !== undefined) {
          rowParent.insertBefore(slot.element, reference)
        }
      }
    }
    slots = moved.concat(slots)
  }

  const clearSlots = () => {
    for (const slot of slots) detachElement(slot.element)
    slots = []
  }

  // ── 渲染 ────────────────────────────────────────────────────

  const render = () => {
    if (destroyed) return
    const window = computeWindow()
    visibleRange = { start: window.visibleStart, end: window.visibleEnd }

    if (layout === 'overlay') {
      content.style.height = `${count * rowHeight}px`
    } else {
      topSpacer.setHeight(window.start * rowHeight)
      bottomSpacer.setHeight((count - window.end) * rowHeight)
    }

    const span = window.end - window.start
    if (span === 0) {
      clearSlots()
      return
    }

    if (slots.length !== span) {
      rebuild(window.start, span)
    } else if (slots.length > 0) {
      const oldStart = slots[0].index
      const delta = window.start - oldStart
      if (delta === 0) {
        // 同一窗口：只更新位置（行高变化 / setCount 增长时走这里）。
        for (const slot of slots) {
          markIndex(slot.element, slot.index)
          positionElement(slot.element, slot.index)
        }
      } else if (delta > 0 && delta < span) {
        rotateDown(delta, window.start, span, oldStart)
      } else if (delta < 0 && -delta < span) {
        rotateUp(-delta, window.start)
      } else {
        rebuild(window.start, span)
      }
    }

    if (typeof onRange === 'function') onRange(visibleRange)
  }

  const handleScroll = () => {
    if (destroyed) return
    render()
    if (typeof onScroll === 'function') onScroll(scrollHost.scrollTop)
  }

  scrollHost.addEventListener('scroll', handleScroll)

  // ── 对外 API ────────────────────────────────────────────────

  const setCount = (nextCount) => {
    if (destroyed) return
    const next = nonNegativeInteger(nextCount, 0)
    if (next === count) return
    count = next
    clampScrollTop()
    render()
  }

  const setRowHeight = (nextHeight) => {
    if (destroyed) return
    if (typeof nextHeight !== 'number' || !Number.isFinite(nextHeight) || nextHeight <= 0) {
      throw new Error(`行高必须是正数，实际 ${String(nextHeight)}`)
    }
    if (nextHeight === rowHeight) return
    rowHeight = nextHeight
    render()
  }

  /** 强制重算窗口并让每一行重新取数（数据变了但滚动位置没变时用）。 */
  const refresh = () => {
    if (destroyed) return
    for (const slot of slots) bindSlot(slot, slot.index, true)
    if (layout === 'rows') orderElements()
    render()
    if (typeof onRange === 'function') onRange(visibleRange)
  }

  const scrollToIndex = (index) => {
    if (destroyed || count === 0) return
    const target = Math.max(0, Math.min(count - 1, Math.trunc(Number(index) || 0)))
    const maxScroll = Math.max(0, count * rowHeight - viewportHeight())
    scrollHost.scrollTop = Math.min(target * rowHeight, maxScroll)
    render()
    if (typeof onScroll === 'function') onScroll(scrollHost.scrollTop)
  }

  const destroy = () => {
    if (destroyed) return
    destroyed = true
    scrollHost.removeEventListener('scroll', handleScroll)
    clearSlots()
    if (layout === 'overlay') {
      if (content !== null) content.remove()
    } else {
      detachElement(topSpacer.element)
      detachElement(bottomSpacer.element)
    }
  }

  return {
    setCount,
    setRowHeight,
    refresh,
    scrollToIndex,
    get visibleRange() {
      // 返回副本：调用方拿不到内部对象，不能改坏窗口。
      return { start: visibleRange.start, end: visibleRange.end }
    },
    destroy,
  }
}
