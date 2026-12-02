/**
 * 色标（HTML 图例）的**布局纯函数**与渐变字符串（无 three、无 DOM）。
 *
 * 色标从"右下角横向条"改成"右边缘竖直条"后，"条放哪儿、多大、会不会压住
 * 别的浮动元素"就变成了必须被测试钉住的决策点：画布尺寸、窗口宽度（窄屏要
 * 缩短）任一变化都会改答案。把这些算术留在这里，`viewport.js` 只负责把
 * 返回值写进 inline style —— 和 `box-select.js`、`pointer-profile.js` 同一
 * 分层理由：视口依赖 three / 浏览器 API，Node 测试 import 不了，而"负坐标"
 * "越出画布""窄屏和右栏重叠"恰恰是用户验收项。
 *
 * ## P160：不再给右下角 gizmo 留位
 *
 * 三维坐标轴 gizmo 从右下角移到左上角（见 `gizmo-layout.js`），色标在右缘，
 * 两者不再共享右下角，因此这里删掉了 `LEGEND_GIZMO_*` 与"条底必须高于
 * gizmo 上沿"的预算。色标只需保证：不越出画布右缘、不越过下缘、窄屏缩短。
 *
 * ## 位置约定
 *
 * 返回值里的 `left` / `top` 是**整个色标块**（标题 + 刻度 + 竖条 + 脚注）的
 * 左上角，供 `position:absolute` 直接使用。竖条本身在标题下方：
 * `barTop = top + titleHeight + titleGap`。P340 起刻度固定在竖条**左侧**
 * （`tickSide: 'left'`、颜色条在右），横向预算 = 刻度列宽 + 间隙 + 条宽。
 *
 * ## 竖直方向：为什么"大值在上"
 *
 * 返回的 `barHeight` 只描述尺寸；颜色方向由 `legendGradientCss` 的
 * `linear-gradient(to top, …)` 决定：CSS 渐变的第一个停靠点在下端，而
 * `contourGradientCss` 从 `min` 排到 `max`，所以最大值落在顶端。方向写进
 * 这个纯函数，测试才能钉住"不会又变回左右横放"。
 *
 * ## 退化（极小画布）
 *
 * 画布小于 400px 宽时给降级值：条宽降到 18px、刻度列按剩余宽度收窄，
 * **所有坐标都夹到 ≥ 0**。画布小到连条都放不下时 `barHeight` 可以为 0，
 * 但绝不返回负坐标（负坐标会把色标画到画布外，看起来像"色标消失了"）。
 */
import { contourColor } from './deformation-contour.js'
import { UTILIZATION_PALETTE, utilizationColor } from './result-color.js'

/** 正常画布下的竖条宽度（需求 18–22px，取值居中）。 */
export const LEGEND_BAR_WIDTH = 20
/** 窄窗口 / 退化画布下的条宽（仍落在 18–22px 内）。 */
export const LEGEND_BAR_WIDTH_NARROW = 18
/** 正常画布下的竖条高度（P340：在 164 基础上翻倍，需求「高度增加一倍」）。 */
export const LEGEND_BAR_HEIGHT = 328
/** 窄窗口下的竖条高度：整体缩小，但仍保持翻倍后的比例。 */
export const LEGEND_BAR_HEIGHT_NARROW = 240
/** 画布宽度低于此值就缩短色标（用户裁决：< 1200px 不与右栏重叠）。 */
export const LEGEND_NARROW_WIDTH = 1200
/** 画布小于此宽度按"极小画布"降级（仍返回非负坐标）。 */
export const LEGEND_MIN_WIDTH = 400
/** 画布低于此高度也按降级处理：竖条放不下 140px 时不再硬撑。 */
export const LEGEND_MIN_HEIGHT = 260
/** 标题/脚注可以向竖条左侧伸展的最大宽度（右对齐到色标块右缘）。 */
export const LEGEND_LABEL_MAX_WIDTH = 200

/** 版式预算：标题最多两行、脚注（阶次/频率/退化说明）最多两行。 */
const LAYOUT = Object.freeze({
  /** 右侧留白：色标块不贴死画布边缘。 */
  right: 12,
  /** 底部留白：竖条 + 脚注不越过画布下缘。 */
  bottom: 12,
  /** 竖条与刻度列的水平间隙。 */
  tickGap: 8,
  /** 刻度列宽：`-123.456` / `+123.456` 这类最长刻度按 10px 等宽字约 52px。 */
  tickWidth: 56,
  /** 标题区高度（10px / 1.3 两行 + 与条的间隙）。 */
  titleHeight: 32,
  titleGap: 6,
  /** 脚注区高度（10px / 1.25 两行）：宁可预留，不让文字压住下缘。 */
  noteHeight: 28,
  /** 色标块顶部最小留白。 */
  topMin: 12,
  /** "竖向居中偏下"：在几何中心基础上再下移 24px。 */
  centerOffset: 24,
})

/** 有限数兜底：缺字段 / NaN / Infinity 一律回退，不把 NaN 写进 style。 */
function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 非负数夹紧。 */
function nonNegative(value) {
  return value > 0 ? value : 0
}

/**
 * 计算色标布局。
 *
 * @param {{
 *   width?: number,
 *   height?: number,
 *   windowWidth?: number,
 * }} [input] 画布（视口 wrapper）的 CSS 像素尺寸；`windowWidth` 是整个窗口
 *   宽度，只有"窄窗口"判定用它（画布本身已经被左右栏吃掉一截，1600px 窗口
 *   下画布只剩 ~1000px，按画布宽判会把正常窗口误判成窄屏）。
 *   缺字段/坏值按默认值与 0 处理，不抛异常（布局函数被 resize 每帧调用）。
 * @returns {{
 *   left: number, top: number,
 *   barWidth: number, barHeight: number, tickSide: 'left', barLeft: number,
 *   tickWidth: number, tickGap: number,
 *   titleWidth: number, labelWidth: number,
 *   titleHeight: number, titleGap: number, noteHeight: number,
 *   barTop: number, barBottom: number, degraded: boolean,
 * }} 全部为 CSS 像素；`left` / `top` / `barTop` / `barBottom` / 尺寸均 ≥ 0。
 *   `degraded` 表示画布过小或竖条被压缩（调用方可据此进一步简化刻度）。
 *   P340：刻度在左、颜色条在右；`barLeft` 是颜色条左缘（块内先刻度后条）。
 */
export function legendLayout(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const width = nonNegative(finiteOr(source.width, 0))
  const height = nonNegative(finiteOr(source.height, 0))
  // 窄窗口按整个窗口宽判定（调用方不传时退回画布宽，保持纯函数的旧行为）。
  const windowWidth = nonNegative(finiteOr(source.windowWidth, width))

  const narrow = windowWidth < LEGEND_NARROW_WIDTH
  const degraded = width < LEGEND_MIN_WIDTH || height < LEGEND_MIN_HEIGHT

  // 条宽：窄屏/退化用 18px，正常 20px（都在 18–22 范围内）。
  const barWidth = narrow || degraded ? LEGEND_BAR_WIDTH_NARROW : LEGEND_BAR_WIDTH

  // 横向预算：刻度列在左、颜色条在右。极小画布先把刻度列收窄，宁可变窄也
  // 不越界/出负坐标。
  const tickWidth = Math.round(
    nonNegative(
      Math.min(LAYOUT.tickWidth, width - LAYOUT.right - LAYOUT.tickGap - barWidth),
    ),
  )
  const totalWidth = tickWidth + LAYOUT.tickGap + barWidth
  const left = Math.round(nonNegative(width - LAYOUT.right - totalWidth))
  // 颜色条左缘 = 刻度列 + 间隙（整个块右对齐到画布右缘）。
  const barLeft = left + tickWidth + LAYOUT.tickGap
  // 标题与竖条同宽起排：能放下时正好是整块宽度，放不下时截到画布右缘。
  const titleWidth = Math.round(Math.max(barWidth, width - left - LAYOUT.right))
  // 标题/脚注允许**向左伸展**（右对齐到块右缘）：不越过右栏、也不出画布左缘。
  const labelWidth = Math.round(Math.min(LEGEND_LABEL_MAX_WIDTH, left + titleWidth))

  // 纵向预算：整块（标题 + 条 + 脚注）落在画布下缘留白之上。
  const bottomLimit = height - LAYOUT.bottom
  const reserved = LAYOUT.titleHeight + LAYOUT.titleGap + LAYOUT.noteHeight
  const desiredBarHeight = narrow ? LEGEND_BAR_HEIGHT_NARROW : LEGEND_BAR_HEIGHT
  const maxBarHeight = nonNegative(bottomLimit - LAYOUT.topMin - reserved)
  const barHeight = Math.round(nonNegative(Math.min(desiredBarHeight, maxBarHeight)))
  const blockHeight = reserved + barHeight

  // 竖向居中偏下；再夹进 [topMin, bottomLimit - blockHeight]。
  const centered = height / 2 - blockHeight / 2 + LAYOUT.centerOffset
  const highest = Math.max(LAYOUT.topMin, bottomLimit - blockHeight)
  const top = Math.round(Math.max(0, Math.min(Math.max(LAYOUT.topMin, centered), highest)))

  const barTop = top + LAYOUT.titleHeight + LAYOUT.titleGap
  return {
    left,
    top,
    barWidth,
    barHeight,
    tickSide: 'left',
    barLeft,
    tickWidth,
    tickGap: LAYOUT.tickGap,
    titleWidth,
    labelWidth,
    titleHeight: LAYOUT.titleHeight,
    titleGap: LAYOUT.titleGap,
    noteHeight: LAYOUT.noteHeight,
    barTop,
    barBottom: barTop + barHeight,
    degraded: degraded || barHeight < desiredBarHeight,
  }
}

/**
 * 竖直色标的 CSS 渐变（**大值在上**）。
 *
 * CSS 的 `linear-gradient(to top, A, B)` 里 A 在下端、B 在上端；停靠点按
 * `min → max` 排列，所以 max 在上。这一行是本文件唯一写方向的地方，
 * 测试断言它以 `linear-gradient(to top,` 开头，防止有人改回横放。
 *
 * @param {{min?:number,max?:number,degenerate?:boolean,mode?:string}|null|undefined} range
 * @returns {string} 可直接写进 `background`
 */
export function legendGradientCss(range) {
  const low = finiteOr(range?.min, 0)
  const high = finiteOr(range?.max, 1)
  const mode = range?.mode
  const valueAt = (t) => {
    const value = low + t * (high - low)
    // D/C 固定 0–1 绿→黄→红；其余视图仍用位移/应力的蓝→绿→黄→红。
    return range?.palette === UTILIZATION_PALETTE ? utilizationColor(value) : contourColor(value, range, { mode })
  }
  const stops = [0, 0.25, 0.5, 0.75, 1]
    .map((t) => {
      const [r, g, b] = valueAt(t)
      return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`
    })
    .join(',')
  return `linear-gradient(to top, ${stops})`
}
