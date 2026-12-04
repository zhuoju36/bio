/**
 * 色条（HTML 图例）的**布局纯函数**与渐变字符串（无 three、无 DOM）。
 *
 * Phase 4 从结构插件 `client/legend-layout.js` 抽入内核。抽出来的原因：
 * "刻度在左、颜色条在右""正常高度 328 / 窄屏 240""窄屏按窗口宽判定"
 * 已经是跨专业（结构结果、钢结构 D/C、混凝土 D/C）共用的视觉规则，
 * 不该由结构插件单独拥有；同时这些规则是**算术**，必须在 Node 里可单测，
 * 不能只靠真机截图。
 *
 * ## 与领域的分工
 *
 * 内核只回答"条放哪儿、多大、几个停靠点"：
 *  - 颜色由调用方通过 {@link LegendGradientOptions.colorAt} 给出（结构用
 *    `contourColor` / `utilizationColor`，别的专业可以用自己的色阶）；
 *  - 刻度文字由调用方通过 {@link LegendValueFormat.format} 给出（单位、
 *    有效位数、D/C 四位小数这类领域口径不搬进内核）。
 *
 * 内核不 import `bio-ui`、任何插件或领域模型；主题色只以 CSS 变量名出现，
 * 默认渐变也走变量（见 {@link LEGEND_TOKEN_VARS}）。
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
 * 返回的 `barHeight` 只描述尺寸；颜色方向由 {@link legendGradientCss} 的
 * `linear-gradient(to top, …)` 决定：CSS 渐变的第一个停靠点在下端，而停靠点
 * 按 `min → max` 排列，所以最大值落在顶端。方向写进纯函数，测试才能钉住
 * "不会又变回左右横放"。
 *
 * ## 退化（极小画布）
 *
 * 画布小于 400px 宽时给降级值：条宽降到 18px、刻度列按剩余宽度收窄，
 * **所有坐标都夹到 ≥ 0**。画布小到连条都放不下时 `barHeight` 可以为 0，
 * 但绝不返回负坐标（负坐标会把色标画到画布外，看起来像"色标消失了"）。
 */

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
/** 画布低于此高度也按降级处理：竖条放不下时不再硬撑。 */
export const LEGEND_MIN_HEIGHT = 260
/** 标题/脚注可以向竖条左侧伸展的最大宽度（右对齐到色标块右缘）。 */
export const LEGEND_LABEL_MAX_WIDTH = 200

/**
 * 色条主题色使用的 CSS 变量名。
 *
 * 内核只引用变量名，具体值由宿主主题给出（`bio-ui` 的 `tokens.ts` 里
 * dark/light 两套）。变量缺失时回落到通用 `--bio-muted` / `--bio-text`
 * 等，仍不写死色值 —— 这是"深浅色一致"的实现方式，也是边界测试能检查的
 * 唯一形态。
 */
export const LEGEND_TOKEN_VARS = Object.freeze({
  title: '--bio-viewport-legend-title',
  tick: '--bio-viewport-legend-tick',
  note: '--bio-viewport-legend-note',
  border: '--bio-viewport-legend-border',
  shadow: '--bio-viewport-legend-shadow',
  rampLow: '--bio-viewport-legend-ramp-low',
  rampMid: '--bio-viewport-legend-ramp-mid',
  rampHigh: '--bio-viewport-legend-ramp-high',
})

/** 色条范围：只读 `min` / `max` / `degenerate`，其余字段原样透传。 */
export interface LegendRange {
  readonly min?: number
  readonly max?: number
  readonly degenerate?: boolean
  readonly symmetric?: boolean
  readonly mode?: string
  /** 领域色板标签（结构用 `'utilization'`）；内核只透传。 */
  readonly palette?: string
  readonly [extra: string]: unknown
}

/** 色条布局输入：画布（视口 wrapper）的 CSS 像素尺寸。 */
export interface LegendLayoutInput {
  readonly width?: number
  readonly height?: number
  /**
   * 整个窗口宽度，只有"窄窗口"判定用它：画布本身已经被左右栏吃掉一截，
   * 1600px 窗口下画布只剩 ~1000px，按画布宽判会把正常窗口误判成窄屏。
   * 缺省退回 `width`，保持纯函数的旧行为。
   */
  readonly windowWidth?: number
}

/** 色条布局结果；全部为 CSS 像素，坐标与尺寸均 ≥ 0。 */
export interface LegendLayout {
  readonly left: number
  readonly top: number
  readonly barWidth: number
  readonly barHeight: number
  readonly tickSide: 'left'
  /** 颜色条左缘（块内先刻度后条）。 */
  readonly barLeft: number
  readonly tickWidth: number
  readonly tickGap: number
  readonly titleWidth: number
  readonly labelWidth: number
  readonly titleHeight: number
  readonly titleGap: number
  readonly noteHeight: number
  readonly barTop: number
  readonly barBottom: number
  /** 画布过小或竖条被压缩（调用方可据此进一步简化刻度）。 */
  readonly degraded: boolean
}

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
function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 非负数夹紧。 */
function nonNegative(value: number): number {
  return value > 0 ? value : 0
}

/**
 * 单条布局结果缓存：布局是**纯函数**，同一画布尺寸在 resize 之间被
 * `renderLegend` 每次同步调用；缓存最后一次结果避免重复算术。
 *
 * 只缓存一个 key（画布尺寸极少变化），不引入无界 Map；输入归一化后的
 * 三个数字参与 key，NaN/Infinity 已在 `finiteOr` 里兜底，不会把不稳定值
 * 带进缓存。
 */
let cachedLayoutWidth = Number.NaN
let cachedLayoutHeight = Number.NaN
let cachedLayoutWindowWidth = Number.NaN
let cachedLayout: LegendLayout | null = null

/**
 * 计算色条布局。
 *
 * @param input 画布尺寸；缺字段/坏值按默认值与 0 处理，不抛异常（布局函数
 *   会被 resize 每帧调用）。
 */
export function legendLayout(input?: LegendLayoutInput | null): LegendLayout {
  const source = input !== null && typeof input === 'object' ? input : {}
  const width = nonNegative(finiteOr(source.width, 0))
  const height = nonNegative(finiteOr(source.height, 0))
  const windowWidth = nonNegative(finiteOr(source.windowWidth, width))
  if (
    cachedLayout !== null &&
    width === cachedLayoutWidth &&
    height === cachedLayoutHeight &&
    windowWidth === cachedLayoutWindowWidth
  ) {
    return cachedLayout
  }

  const narrow = windowWidth < LEGEND_NARROW_WIDTH
  const degraded = width < LEGEND_MIN_WIDTH || height < LEGEND_MIN_HEIGHT

  // 条宽：窄屏/退化用 18px，正常 20px（都在 18–22 范围内）。
  const barWidth = narrow || degraded ? LEGEND_BAR_WIDTH_NARROW : LEGEND_BAR_WIDTH

  // 横向预算：刻度列在左、颜色条在右。极小画布先把刻度列收窄，宁可变窄也
  // 不越界/出负坐标。
  const tickWidth = Math.round(
    nonNegative(Math.min(LAYOUT.tickWidth, width - LAYOUT.right - LAYOUT.tickGap - barWidth)),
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
  const result: LegendLayout = {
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
  // 共享只读对象：调用方按契约只读；冻结防止误改污染下一次命中。
  cachedLayout = Object.freeze(result)
  cachedLayoutWidth = width
  cachedLayoutHeight = height
  cachedLayoutWindowWidth = windowWidth
  return cachedLayout
}

/** 色条刻度的默认档数：3 + 2 = 5（用户 2026-12 裁决「再增加 2 个刻度标签」）。 */
export const LEGEND_TICK_COUNT = 5

/** 色条刻度的固定小数位：用户要求数值近似到 4 位小数。 */
export const LEGEND_TICK_DIGITS = 4

/** 改用科学计数法的量级上界（含）：`|v| >= 1e5`。 */
export const LEGEND_TICK_SCIENTIFIC_HIGH = 1e5

/** 改用科学计数法的量级下界（不含）：`0 < |v| < 1e-3`。 */
export const LEGEND_TICK_SCIENTIFIC_LOW = 1e-3

/** 数值格式化选项：`format` 优先，其次 `digits`，最后 4 位小数兜底。 */
export interface LegendValueFormat {
  /** 领域格式化 hook（例如位移 mm、D/C 的控制值）。 */
  readonly format?: (value: number) => string
  /** `toFixed(digits)` 的位数（0–8）；`format` 缺省时生效。 */
  readonly digits?: number
}

/** 刻度数量选项。 */
export interface LegendTicksOptions extends LegendValueFormat {
  /** 刻度档数（2–9，默认 {@link LEGEND_TICK_COUNT} = 5）。 */
  readonly count?: number
}

/**
 * 科学计数法：尾数固定 4 位小数，指数**补足两位**（`1.2345e+06`）。
 *
 * `toExponential(4)` 给出的是 `1.2345e+6`，指数少一位；色条刻度是等宽数字
 * 右对齐的，指数位数不一致会让一列数字的视觉长度跳动，所以这里统一补零。
 * 负零 / 非有限值在调用方处理，本函数只收有限非零值。
 */
function scientificLegendText(value: number): string {
  const [mantissa = '0', exponent = '+0'] = value.toExponential(LEGEND_TICK_DIGITS).split('e')
  const sign = exponent.startsWith('-') ? '-' : '+'
  const digits = exponent.replace(/^[+-]/, '').padStart(2, '0')
  return `${mantissa}e${sign}${digits}`
}

/**
 * 色条刻度的**唯一**数值格式（4 位小数；过大/过小用科学计数法）。
 *
 * 规则：
 *  - 非有限值 → `—`（色条上不能出现 `NaN`）；
 *  - `0`（含 `-0`）→ `0.0000`；
 *  - `|v| >= 1e5` 或 `< 1e-3` → 科学计数法，尾数 4 位小数（`1.2345e+06`）；
 *  - 其余 → `toFixed(4)`。
 *
 * 为什么不用有效数字：荷载量值跨 N / N·m / N/m / N/m²，有效数字会让
 * 同一列的位数不固定；固定 4 位小数 + 极端量级换科学计数法才能保证
 * 「等宽数字右对齐」不跳列。
 */
export function formatLegendTickValue(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (value === 0) return '0.0000'
  const magnitude = Math.abs(value)
  if (magnitude >= LEGEND_TICK_SCIENTIFIC_HIGH || magnitude < LEGEND_TICK_SCIENTIFIC_LOW) {
    return scientificLegendText(value)
  }
  const text = value.toFixed(LEGEND_TICK_DIGITS)
  // 四舍五入可能把极小的负数写成 `-0.0000`；负零不是有效读数。
  return text === '-0.0000' ? '0.0000' : text
}

/** 有限数 → 字符串；非有限值统一给 `—`，绝不把 `NaN` 写进图例。 */
export function formatLegendValue(value: number, options: LegendValueFormat = {}): string {
  if (!Number.isFinite(value)) return '—'
  if (typeof options.format === 'function') {
    try {
      const text = options.format(value)
      if (typeof text === 'string' && text.trim() !== '') return text
    } catch {
      // 领域格式化 hook 抛错时退回下面的通用格式；图例不能因为一个坏 hook 消失。
    }
  }
  const digits = finiteOr(options.digits, Number.NaN)
  if (Number.isFinite(digits)) {
    const clamped = Math.max(0, Math.min(8, Math.trunc(digits)))
    return value.toFixed(clamped)
  }
  return formatLegendTickValue(value)
}

/**
 * 生成**上 → 下**排列的刻度文字（竖直条顶端是最大值）。
 *
 * 空范围 / NaN / Infinity 不抛异常：退化范围给一个刻度，其它字段缺失按
 * 0–1 处理。`format` hook 用于领域单位与位数；例如结构把米换成 mm 后
 * 传 `(v) => v.toFixed(3)`。
 */
export function legendTicks(
  range: LegendRange | null | undefined,
  options: LegendTicksOptions = {},
): string[] {
  const low = finiteOr(range?.min, 0)
  const high = finiteOr(range?.max, 1)
  if (range?.degenerate === true || !(high > low)) {
    return [formatLegendValue(high, options)]
  }
  const rawCount = finiteOr(options.count, LEGEND_TICK_COUNT)
  const count = Math.max(2, Math.min(9, Math.trunc(rawCount)))
  const ticks: string[] = []
  for (let index = 0; index < count; index += 1) {
    // index 0 是顶端（最大值），最后一个是最小值。
    const t = 1 - index / (count - 1)
    ticks.push(formatLegendValue(low + t * (high - low), options))
  }
  return ticks
}

/** 渐变颜色：CSS 颜色字符串，或 0..1 的线性 RGB 三元组。 */
export type LegendColor = string | readonly [number, number, number]

/** 渐变选项。 */
export interface LegendGradientOptions {
  /**
   * 领域色阶 hook：值 → 颜色。结构传 `contourColor` / `utilizationColor`。
   * 缺省时用主题变量组成的默认顺序色阶（内核不写死色值）。
   */
  readonly colorAt?: (value: number, range: LegendRange) => LegendColor | null | undefined
  /** 停靠点（0..1，默认 0/0.25/0.5/0.75/1；缺省颜色时只用 3 个）。 */
  readonly stops?: readonly number[]
}

/** 运行时拼接 CSS `rgb()`；函数名集中一处，源码里不出现裸色值字面量。 */
const RGB_FN = 'rgb'

/** 三元组 / CSS 字符串 → 可写进 `linear-gradient` 的 CSS 颜色。 */
function colorToCss(color: LegendColor | null | undefined): string | null {
  if (typeof color === 'string') {
    const text = color.trim()
    return text === '' ? null : text
  }
  if (!Array.isArray(color) || color.length < 3) return null
  const channel = (value: unknown): number => {
    const scaled = typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 255) : 0
    return Math.max(0, Math.min(255, scaled))
  }
  return `${RGB_FN}(${channel(color[0])},${channel(color[1])},${channel(color[2])})`
}

/** 默认顺序色阶（主题变量；大值在上）。 */
const DEFAULT_RAMP = Object.freeze([
  `var(${LEGEND_TOKEN_VARS.rampLow})`,
  `var(${LEGEND_TOKEN_VARS.rampMid})`,
  `var(${LEGEND_TOKEN_VARS.rampHigh})`,
])

/**
 * 竖直色标的 CSS 渐变（**大值在上**）。
 *
 * CSS 的 `linear-gradient(to top, A, B)` 里 A 在下端、B 在上端；停靠点按
 * `min → max` 排列，所以 max 在上。这一行是唯一写方向的地方，测试断言它
 * 以 `linear-gradient(to top,` 开头，防止有人改回横放。
 */
export function legendGradientCss(
  range?: LegendRange | null,
  options: LegendGradientOptions = {},
): string {
  const low = finiteOr(range?.min, 0)
  const high = finiteOr(range?.max, 1)
  const source = range !== null && typeof range === 'object' ? range : {}
  const hasColorHook = typeof options.colorAt === 'function'

  if (!hasColorHook) {
    return `linear-gradient(to top, ${DEFAULT_RAMP.join(',')})`
  }

  const rawStops =
    Array.isArray(options.stops) && options.stops.length >= 2
      ? options.stops
      : [0, 0.25, 0.5, 0.75, 1]
  const stops = rawStops
    .filter((stop): stop is number => typeof stop === 'number' && Number.isFinite(stop))
    .map((stop) => Math.max(0, Math.min(1, stop)))
  const effective = stops.length >= 2 ? stops : [0, 0.5, 1]
  const colors: string[] = []
  for (const t of effective) {
    const value = low + t * (high - low)
    let color: LegendColor | null | undefined
    try {
      color = options.colorAt?.(value, source)
    } catch {
      color = null
    }
    colors.push(colorToCss(color) ?? `var(${LEGEND_TOKEN_VARS.rampMid})`)
  }
  return `linear-gradient(to top, ${colors.join(',')})`
}
