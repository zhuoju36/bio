/**
 * 色条 / 图例的 **DOM 渲染器**（不 import `bio-ui`、任何插件或领域模型）。
 *
 * 布局数学在 {@link ./legend.ts}；这里只把布局结果与调用方给的文字/渐变写进
 * DOM。结构视口 Phase 4 起不再自己拼 `innerHTML`：色条的标题、刻度列、
 * 颜色条、脚注四段结构、dataset 定位器（`data-tick-side` /
 * `data-bar-height` / `data-bar-width`）都由本模块统一维护。
 *
 * ## 与 P340 规则的对应
 *
 *  - 刻度列在左、颜色条在右：`legendLayout().tickSide === 'left'`，DOM 顺序
 *    也是 tick → bar；
 *  - 高度 328 / 窄屏 240：完全由布局函数决定，渲染器不写第二份数字；
 *  - D/C 无脚注：调用方传 `note: ''` 时脚注元素 `display:none`，
 *    `innerText` 不会把它算进去（与旧实现"根本不建脚注节点"的可见结果一致）。
 *
 * ## 主题 / 深浅色
 *
 * 颜色全部来自 CSS 变量（{@link LEGEND_TOKEN_VARS}），并带通用 token 兜底：
 * `var(--bio-viewport-legend-title, var(--bio-muted, inherit))`。本文件不出现
 * 任何固定色值，宿主换 `data-theme` 时色条自动跟随；Node 单测也只断言
 * "样式里引用了变量"，不冒充真机取色。
 *
 * ## 安全
 *
 * 标题 / 刻度 / 脚注一律 `textContent`，不用 `innerHTML`：provider 的文字
 * 可能含用户输入（构件名、单位说明），插 HTML 会有注入路径。渐变字符串是
 * CSS 值，来自领域色阶函数，不是 HTML。
 */
import type { LegendLayout, LegendLayoutInput } from './legend.ts'
import { LEGEND_TOKEN_VARS, legendLayout } from './legend.ts'

/** 色条根元素的稳定类名（旧路径/验收脚本继续按它定位）。 */
export const COLORBAR_CLASS = 'bio-viewport-colorbar'

/** 一段色条内容：标题 + 上→下刻度 + CSS 渐变 + 可选脚注。 */
export interface ColorbarSpec {
  readonly title?: string
  /** 刻度文字，**上 → 下**排列（顶端是最大值）。 */
  readonly ticks?: readonly string[]
  /** 可直接写进 `background` 的 CSS 渐变。 */
  readonly gradient?: string
  /** 脚注；空串/缺省时不渲染（D/C 云图的规则）。 */
  readonly note?: string
}

/** {@link createColorbar} 的选项。 */
export interface ColorbarOptions {
  /** 挂载父元素（通常是 `.bio-viewport` 画布壳）。 */
  readonly parent: Element
  /** 可注入的 document（Node 单测用；浏览器缺省取全局 `document`）。 */
  readonly document?: Document
  readonly className?: string
  readonly id?: string
}

/** 色条句柄：渲染 / 布局 / 显隐 / 释放。 */
export interface Colorbar {
  readonly element: HTMLElement
  /** 当前是否可见（`display !== 'none'` 的镜像，不读计算样式）。 */
  readonly visible: boolean
  /** 只算布局，不写 DOM。 */
  layout(input?: LegendLayoutInput | null): LegendLayout
  /** 写内容 + 布局；返回本次布局，便于诊断/验收读取。 */
  render(spec: ColorbarSpec, input?: LegendLayoutInput | null): LegendLayout
  hide(): void
  /** 移除元素并清空内容；幂等。 */
  destroy(): void
}

/** 取 document：显式注入优先，其次浏览器全局；两者都没有时给出可操作错误。 */
function resolveDocument(option: Document | undefined): Document {
  if (option !== undefined) return option
  const globalDocument = (globalThis as { document?: Document }).document
  if (globalDocument === undefined) {
    throw new Error('createColorbar requires a Document (browser global or options.document)')
  }
  return globalDocument
}

/** 根元素基础排版（颜色走变量；尺寸/坐标每次 render 再写）。 */
const ROOT_STYLE =
  'position:absolute;display:none;pointer-events:none;' +
  `color:var(${LEGEND_TOKEN_VARS.title},var(--bio-muted,inherit));` +
  'font:11px/1.4 ui-sans-serif,system-ui,sans-serif;' +
  `text-shadow:var(${LEGEND_TOKEN_VARS.shadow},none);`

/** 标题：右对齐、可向左伸展（宽度由布局函数夹在画布内）。 */
const TITLE_STYLE =
  'font-size:10px;line-height:1.3;text-align:right;word-break:break-word;' +
  `color:var(${LEGEND_TOKEN_VARS.title},var(--bio-muted,inherit));`

/**
 * 刻度列：等宽数字、上下两端对齐、**右对齐**。
 *
 * 用户裁决（2026-12）：数值按右端对齐，一列小数点的位置才不会随位数跳动；
 * `flex-direction:column` 下子项默认 `align-items:stretch`，所以刻度 span
 * 撑满列宽后 `text-align:right` 才是真的右缘对齐（不是文字自身宽度对齐）。
 */
const TICK_COLUMN_STYLE =
  'display:flex;flex-direction:column;justify-content:space-between;overflow:hidden;' +
  'font-size:10px;line-height:1.15;font-variant-numeric:tabular-nums;' +
  'text-align:right;' +
  `color:var(${LEGEND_TOKEN_VARS.tick},var(--bio-text,inherit));`

/** 单个刻度：独占一行并右对齐（见 {@link TICK_COLUMN_STYLE} 的理由）。 */
const TICK_STYLE = 'width:100%;white-space:nowrap;text-align:right;'

/** 颜色条本体。 */
const SWATCH_STYLE =
  'box-sizing:border-box;flex:none;border-radius:2px;' +
  `border:1px solid var(${LEGEND_TOKEN_VARS.border},var(--bio-line,currentColor));`

/** 脚注：右对齐、可向左伸展。 */
const NOTE_STYLE =
  'margin-top:4px;font-size:10px;line-height:1.25;text-align:right;word-break:break-word;' +
  `color:var(${LEGEND_TOKEN_VARS.note},var(--bio-muted,inherit));`

/**
 * 建一个色条渲染器（DOM 只建一次，内容/尺寸随 render 更新）。
 */
export function createColorbar(options: ColorbarOptions): Colorbar {
  const doc = resolveDocument(options.document)
  const parent = options.parent
  const root = doc.createElement('div')
  root.className = options.className ?? COLORBAR_CLASS
  root.dataset.role = 'colorbar'
  if (options.id !== undefined) root.id = options.id
  root.style.cssText = ROOT_STYLE

  const title = doc.createElement('div')
  title.style.cssText = TITLE_STYLE
  const row = doc.createElement('div')
  row.style.cssText = 'display:flex;align-items:stretch;'
  const tickColumn = doc.createElement('div')
  tickColumn.style.cssText = TICK_COLUMN_STYLE
  const swatch = doc.createElement('div')
  swatch.style.cssText = SWATCH_STYLE
  swatch.dataset.role = 'colorbar-swatch'
  row.append(tickColumn, swatch)

  const note = doc.createElement('div')
  note.style.cssText = NOTE_STYLE
  note.style.display = 'none'

  root.append(title, row, note)
  parent.appendChild(root)

  let visible = false
  let destroyed = false
  /** 复用的刻度 span：切视图时只改文字，避免每次 render 重建 DOM。 */
  let tickNodes: HTMLElement[] = []
  /** 每个元素最后一次写入的样式值：尺寸没变就不重复写。 */
  const styleCache = new WeakMap<HTMLElement, Map<string, string>>()
  /** 上一次 render 的完整签名：同一份内容+布局直接短路。 */
  let lastSignature: string | null = null
  const dataCache: Record<string, string> = {}

  const layout = (input?: LegendLayoutInput | null): LegendLayout => legendLayout(input)

  const setText = (element: HTMLElement, text: string): void => {
    if (element.textContent !== text) element.textContent = text
  }

  const writeStyle = (element: HTMLElement, property: string, value: string): void => {
    let cache = styleCache.get(element)
    if (cache === undefined) {
      cache = new Map()
      styleCache.set(element, cache)
    }
    if (cache.get(property) === value) return
    cache.set(property, value)
    ;(element.style as unknown as Record<string, string>)[property] = value
  }

  const writeData = (key: string, value: string): void => {
    if (dataCache[key] === value) return
    dataCache[key] = value
    root.dataset[key] = value
  }

  const syncTicks = (texts: readonly string[]): void => {
    if (tickNodes.length !== texts.length) {
      const next: HTMLElement[] = []
      for (let index = 0; index < texts.length; index += 1) {
        const span = tickNodes[index] ?? doc.createElement('span')
        if (tickNodes[index] === undefined) span.style.cssText = TICK_STYLE
        span.textContent = texts[index] ?? ''
        next.push(span)
      }
      tickColumn.replaceChildren(...next)
      tickNodes = next
      return
    }
    for (let index = 0; index < texts.length; index += 1) {
      setText(tickNodes[index] as HTMLElement, texts[index] ?? '')
    }
  }

  const render = (spec: ColorbarSpec, input?: LegendLayoutInput | null): LegendLayout => {
    if (destroyed) return legendLayout(input)
    const computed = legendLayout(input)

    const titleText = typeof spec.title === 'string' ? spec.title : ''
    const ticks: readonly string[] = Array.isArray(spec.ticks)
      ? spec.ticks.filter((text): text is string => typeof text === 'string')
      : []
    const noteText = typeof spec.note === 'string' ? spec.note : ''
    const gradient =
      typeof spec.gradient === 'string' && spec.gradient.trim() !== ''
        ? spec.gradient
        : `var(${LEGEND_TOKEN_VARS.rampLow})`
    const signature =
      `${computed.left}\u0001${computed.top}\u0001${computed.titleWidth}\u0001${computed.labelWidth}` +
      `\u0001${computed.tickWidth}\u0001${computed.barHeight}\u0001${computed.barWidth}\u0001${computed.tickGap}` +
      `\u0001${titleText}\u0002${ticks.join('\u0001')}\u0002${gradient}\u0002${noteText}`
    // 同一份内容 + 同一布局（选择变化/同步重入最常见的重复调用）直接返回。
    if (visible && signature === lastSignature) return computed
    lastSignature = signature

    setText(title, titleText)
    syncTicks(ticks)

    const extend = computed.labelWidth - computed.titleWidth
    // 标题/脚注可向左伸展，右缘对齐色标块；负 margin 不改变绝对定位。
    writeStyle(title, 'width', `${computed.labelWidth}px`)
    writeStyle(title, 'marginLeft', `${-extend}px`)
    writeStyle(note, 'width', `${computed.labelWidth}px`)
    writeStyle(note, 'marginLeft', `${-extend}px`)

    const titleHeight = Math.max(0, computed.titleHeight - computed.titleGap)
    writeStyle(title, 'minHeight', `${titleHeight}px`)
    writeStyle(title, 'marginBottom', `${computed.titleGap}px`)

    writeStyle(tickColumn, 'width', `${computed.tickWidth}px`)
    writeStyle(tickColumn, 'height', `${computed.barHeight}px`)
    writeStyle(row, 'gap', `${computed.tickGap}px`)

    writeStyle(swatch, 'width', `${computed.barWidth}px`)
    writeStyle(swatch, 'height', `${computed.barHeight}px`)
    writeStyle(swatch, 'background', gradient)

    setText(note, noteText)
    writeStyle(note, 'display', noteText === '' ? 'none' : 'block')

    writeStyle(root, 'left', `${computed.left}px`)
    writeStyle(root, 'top', `${computed.top}px`)
    writeStyle(root, 'width', `${computed.titleWidth}px`)
    writeStyle(root, 'display', 'block')
    writeData('tickSide', computed.tickSide)
    writeData('barHeight', String(computed.barHeight))
    writeData('barWidth', String(computed.barWidth))
    writeData('degraded', computed.degraded ? 'true' : 'false')
    writeData('tickCount', String(ticks.length))
    writeData('hasNote', noteText === '' ? 'false' : 'true')
    visible = true
    return computed
  }

  const hide = (): void => {
    if (destroyed) return
    root.style.display = 'none'
    visible = false
    // 隐藏后 display 的缓存要失效，下一次 render 必须重新写 block。
    styleCache.get(root)?.delete('display')
  }

  const destroy = (): void => {
    if (destroyed) return
    destroyed = true
    root.remove()
    root.replaceChildren()
    tickNodes = []
    lastSignature = null
    visible = false
  }

  return {
    element: root,
    get visible() {
      return visible
    },
    layout,
    render,
    hide,
    destroy,
  }
}
