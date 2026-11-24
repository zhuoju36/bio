/**
 * 色标（HTML 图例）的**布局纯函数**与渐变字符串（无 three、无 DOM）。
 *
 * 色标从"右下角横向条"改成"右边缘竖直条"后，"条放哪儿、多大、会不会压住
 * 右下角的视图立方体（gizmo）"就变成了必须被测试钉住的决策点：画布尺寸、
 * 窗口宽度（窄屏要缩短）、gizmo 尺寸任一变化都会改答案。把这些算术留在这里，
 * `viewport.js` 只负责把返回值写进 inline style —— 和 `box-select.js`、
 * `pointer-profile.js` 同一分层理由：视口依赖 three / 浏览器 API，Node 测试
 * import 不了，而"负坐标""压住 gizmo""窄屏和右栏重叠"恰恰是用户验收项。
 *
 * ## 位置约定
 *
 * 返回值里的 `left` / `top` 是**整个色标块**（标题 + 竖条 + 刻度 + 脚注）的
 * 左上角，供 `position:absolute` 直接使用。竖条本身在标题下方：
 * `barTop = top + titleHeight + titleGap`。刻度固定在竖条**右侧**
 * （`tickSide: 'right'`），所以横向预算 = 条宽 + 间隙 + 刻度列宽。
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

/** 正常画布下的竖条宽度（需求 18–22px，取值居中）。 */
export const LEGEND_BAR_WIDTH = 20
/** 窄窗口 / 退化画布下的条宽（仍落在 18–22px 内）。 */
export const LEGEND_BAR_WIDTH_NARROW = 18
/** 正常画布下的竖条高度（需求 140–180px）。 */
export const LEGEND_BAR_HEIGHT = 164
/** 窄窗口下的竖条高度：整体缩小，避免贴到右上/右下。 */
export const LEGEND_BAR_HEIGHT_NARROW = 120
/** 画布宽度低于此值就缩短色标（用户裁决：< 1200px 不与右栏重叠）。 */
export const LEGEND_NARROW_WIDTH = 1200
/** 画布小于此宽度按"极小画布"降级（仍返回非负坐标）。 */
export const LEGEND_MIN_WIDTH = 400
/** 画布低于此高度也按降级处理：竖条放不下 140px 时不再硬撑。 */
export const LEGEND_MIN_HEIGHT = 260
/** 右下角视图立方体的边长与它到画布右/下边缘的间距（与 `viewport.js` 一致）。 */
export const LEGEND_GIZMO_SIZE = 92
export const LEGEND_GIZMO_MARGIN = 14
/** 色标与 gizmo 之间至少留的间隙（需求 ≥ 12px）。 */
export const LEGEND_GIZMO_GAP = 12
/** 标题/脚注可以向竖条左侧伸展的最大宽度（右对齐到色标块右缘）。 */
export const LEGEND_LABEL_MAX_WIDTH = 200

/** 版式预算：标题最多两行、脚注（阶次/频率/退化说明）最多两行。 */
const LAYOUT = Object.freeze({
  /** 右侧留白：色标块不贴死画布边缘。 */
  right: 12,
  /** 竖条与刻度列的水平间隙。 */
  tickGap: 8,
  /** 刻度列宽：`-123.456` / `+123.456` 这类最长刻度按 10px 等宽字约 52px。 */
  tickWidth: 56,
  /** 标题区高度（10px / 1.3 两行 + 与条的间隙）。 */
  titleHeight: 32,
  titleGap: 6,
  /** 脚注区高度（10px / 1.25 两行）：宁可预留，不让文字压住 gizmo。 */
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
 *   gizmoSize?: number,
 *   gizmoMargin?: number,
 * }} [input] 画布（视口 wrapper）的 CSS 像素尺寸与右下角 gizmo 占位；`windowWidth`
 *   是整个窗口宽度，只有"窄窗口"判定用它（画布本身已经被左右栏吃掉一截，
 *   1600px 窗口下画布只剩 ~1000px，按画布宽判会把正常窗口误判成窄屏）。
 *   缺字段/坏值按默认值与 0 处理，不抛异常（布局函数被 resize 每帧调用）。
 * @returns {{
 *   left: number, top: number,
 *   barWidth: number, barHeight: number, tickSide: 'right',
 *   tickWidth: number, tickGap: number,
 *   titleWidth: number, labelWidth: number,
 *   titleHeight: number, titleGap: number, noteHeight: number,
 *   barTop: number, barBottom: number, degraded: boolean,
 * }} 全部为 CSS 像素；`left` / `top` / `barTop` / `barBottom` / 尺寸均 ≥ 0。
 *   `degraded` 表示画布过小或竖条被压缩（调用方可据此进一步简化刻度）。
 */
export function legendLayout(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const width = nonNegative(finiteOr(source.width, 0))
  const height = nonNegative(finiteOr(source.height, 0))
  // 窄窗口按整个窗口宽判定（调用方不传时退回画布宽，保持纯函数的旧行为）。
  const windowWidth = nonNegative(finiteOr(source.windowWidth, width))
  const gizmoSize = nonNegative(finiteOr(source.gizmoSize, LEGEND_GIZMO_SIZE))
  const gizmoMargin = nonNegative(finiteOr(source.gizmoMargin, LEGEND_GIZMO_MARGIN))

  const narrow = windowWidth < LEGEND_NARROW_WIDTH
  const degraded = width < LEGEND_MIN_WIDTH || height < LEGEND_MIN_HEIGHT

  // 条宽：窄屏/退化用 18px，正常 20px（都在 18–22 范围内）。
  const barWidth = narrow || degraded ? LEGEND_BAR_WIDTH_NARROW : LEGEND_BAR_WIDTH

  // 横向预算。极小画布先把刻度列收窄，宁可变窄也不越界/出负坐标。
  const tickWidth = Math.round(
    nonNegative(
      Math.min(LAYOUT.tickWidth, width - LAYOUT.right - LAYOUT.tickGap - barWidth),
    ),
  )
  const totalWidth = barWidth + LAYOUT.tickGap + tickWidth
  const left = Math.round(nonNegative(width - LAYOUT.right - totalWidth))
  // 标题与竖条同宽起排：能放下时正好是整块宽度，放不下时截到画布右缘。
  const titleWidth = Math.round(Math.max(barWidth, width - left - LAYOUT.right))
  // 标题/脚注允许**向左伸展**（右对齐到块右缘）：不越过右栏、也不出画布左缘。
  const labelWidth = Math.round(Math.min(LEGEND_LABEL_MAX_WIDTH, left + titleWidth))

  // 纵向预算：整块（标题 + 条 + 脚注）必须落在 gizmo 上沿再往上 12px。
  const gizmoTop = height - gizmoMargin - gizmoSize
  const bottomLimit = gizmoTop - LEGEND_GIZMO_GAP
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
    tickSide: 'right',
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
  const stops = [0, 0.25, 0.5, 0.75, 1]
    .map((t) => {
      const [r, g, b] = contourColor(low + t * (high - low), range, { mode })
      return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`
    })
    .join(',')
  return `linear-gradient(to top, ${stops})`
}
