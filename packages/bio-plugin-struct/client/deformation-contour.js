/**
 * 变形图**按位移量着色**的数值映射（无 three、无 DOM）。
 *
 * 用户原话：「变形图要对点和线用色彩渲染成 contour，自适应数值映射范围，
 * 并给出 color bar」。这里只回答"值 → 范围 → 0..1 → RGB"与"色标写什么字"，
 * 真正的顶点色/材质在 `viewport.js` + `scene.js` 里做——和 `deformation.js`
 * 同一分层理由：视口依赖 three 与浏览器 DOM，Node 测试 import 不了，而
 * "范围怎么自适应""全 0 时画什么""NaN 结点会不会污染色标"恰恰是必须被
 * 测试钉住的决策点。
 *
 * ## 两种着色模式：顺序色阶 vs 发散色阶
 *
 * | 模式 | 值域 | 范围 | 色阶 |
 * |---|---|---|---|
 * | 合位移 `|u|`（默认） | 非负 | `[0, max]` | 蓝→绿→黄→红（与应力云图**同一套**） |
 * | 分量 `Ux/Uy/Uz` | 有正有负 | **对称** `[-r, +r]` | 负→蓝、0→中性灰、正→红 |
 * | 振型主方向 `component` | 有正有负 | **对称** `[-r, +r]` | 同分量模式（负蓝 / 0 中性 / 正红） |
 *
 * 分量必须用**对称范围 + 发散色阶**：0 永远在色标中点，换工况时颜色含义
 * 稳定；否则用户会把"负位移"误读成"小幅值"（蓝绿黄红是顺序色阶，不表达
 * 正负）。幅值模式仍复用应力云图的顺序色阶——同一个视口里"蓝→红"只应有
 * 一种含义。
 *
 * ## 单位
 *
 * 内部一律 SI（米）——与文档层、求解响应一致；只有色标文字乘 1000 显示
 * **mm**、三位小数（与界面上其它位移读数的惯例一致）。
 */
import { colorScale } from './geometry.js'
import { t } from './i18n.js'

/** 每个结点前 3 个自由度是平动；转动不参与位移幅值/分量。 */
const TRANSLATION_DOFS = 3

/** 1 m = 1000 mm：色标文字的唯一换算比例。 */
export const MM_PER_METRE = 1000

/**
 * 顺序色阶退化（位移全为 0）时的**中性色**（线性 RGB）。
 *
 * 不取色阶中间色：那会让人以为"位移处在色阶中段"。灰蓝色明确表达
 * "这里没有可映射的数值"，又与深色背景有足够对比。
 */
export const DEGENERATE_COLOR = Object.freeze([0.55, 0.62, 0.70])

/** 变形着色模式：设置下拉、色标标题、store 校验共用这一份，避免三处各写一套。 */
export const CONTOUR_MODES = Object.freeze([
  Object.freeze({
    id: 'magnitude',
    menuKey: 'struct.contour.menu.magnitude',
    titleKey: 'struct.contour.title.magnitude',
    symbol: '|u|',
  }),
  Object.freeze({ id: 'ux', menuKey: 'struct.contour.menu.ux', titleKey: 'struct.contour.title.ux', symbol: 'Ux' }),
  Object.freeze({ id: 'uy', menuKey: 'struct.contour.menu.uy', titleKey: 'struct.contour.title.uy', symbol: 'Uy' }),
  Object.freeze({ id: 'uz', menuKey: 'struct.contour.menu.uz', titleKey: 'struct.contour.title.uz', symbol: 'Uz' }),
])

/** 分量模式 → 平动分量的下标；`magnitude` 不在其中。 */
const COMPONENT_INDEX = Object.freeze({ ux: 0, uy: 1, uz: 2 })

/**
 * 「振型主方向分量」的着色模式 id（`contourColor(value, range, { mode: 'component' })`）。
 *
 * 为什么不放进 `CONTOUR_MODES`：那张表是**变形视图**的设置下拉（合位移 /
 * Ux / Uy / Uz）。`component` 不是"位移的某个分量"，而是振型视图对每个结点
 * 取主方向分量的**带符号值**（见 `mode.js` 的 `modeComponentValues`）；放进
 * 下拉会让变形视图多出一个没有意义、选了也不生效的选项。
 *
 * 但它的色阶行为与 `ux/uy/uz` 完全相同（对称范围 + 发散色阶、0 在色标中点），
 * 所以只扩展"哪些模式走发散色阶"的判定，不扩展设置下拉。
 */
export const COMPONENT_CONTOUR_MODE = 'component'

/** 发散色阶模式下 `component` 的描述（供色标函数使用；不进设置下拉）。 */
const COMPONENT_MODE_META = Object.freeze({
  id: COMPONENT_CONTOUR_MODE,
  titleKey: 'struct.contour.component.title',
  symbol: 'φ',
})

/**
 * 发散色阶的端点（sRGB 十六进制）：负端蓝、中间近中性、正端红。
 *
 * 与顺序色阶（蓝绿黄红）刻意不同色相：用户一眼就能分出"这是正负分量"
 * 还是"这是幅值大小"。
 */
const DIVERGING_SRGB = Object.freeze([
  [0x2f, 0x6f, 0xb0],
  [0xcf, 0xd8, 0xe3],
  [0xd0, 0x5a, 0x4a],
])

/** sRGB 分量（0..255）→ 线性 0..1（three 的顶点色按线性空间解释）。 */
function srgbToLinear(channel) {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

/** 发散色阶停靠点（**线性** RGB，可直接写进 `BufferAttribute('color')`）。 */
export const DIVERGING_STOPS = Object.freeze(
  DIVERGING_SRGB.map((rgb) => Object.freeze(rgb.map(srgbToLinear))),
)

/** 是否是合法的着色模式 id。 */
export function isContourMode(mode) {
  return CONTOUR_MODES.some((item) => item.id === mode)
}

/** 模式描述；未知/缺失一律回退到合位移（默认模式）。 */
function contourModeOf(mode) {
  return CONTOUR_MODES.find((item) => item.id === mode) ?? CONTOUR_MODES[0]
}

/**
 * 解析着色模式 id：`component` 是独立语义（振型主方向分量），其余回退到
 * 变形下拉的四个模式。`formatContourLegend` / `contourColor` 都走这里，
 * 免得 `component` 在颜色上走发散色阶、在色标文字上却显示成"位移 |u| (mm)"。
 */
function resolvedMode(mode) {
  return mode === COMPONENT_CONTOUR_MODE ? COMPONENT_CONTOUR_MODE : contourModeOf(mode).id
}

/** 该模式是否走发散色阶（有正负）。 */
function isComponentMode(mode) {
  return mode === COMPONENT_CONTOUR_MODE || COMPONENT_INDEX[mode] !== undefined
}

/** 是否是可用作范围端点的有限数。 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 把任意可迭代输入当数值列表读；非可迭代给空列表（不抛异常）。 */
function iterateValues(values) {
  if (values === null || values === undefined) return []
  if (typeof values === 'object' && typeof values[Symbol.iterator] === 'function') {
    return values
  }
  return []
}

/**
 * 自适应色标范围。
 *
 * - `mode: 'magnitude'`（默认）：`min = 0`（位移是幅值）、`max = 当前工况
 *   最大幅值`；`options.min/max` 是显式覆盖（锁范围时用）；
 * - `mode: 'ux' | 'uy' | 'uz'`：**对称** `[-r, +r]`，`r = max(|min|, |max|)`，
 *   保证 0 永远在色标中点。
 *
 * `NaN` / `Infinity` 结点被跳过、不参与范围计算，并通过返回值的 `skipped`
 * 告诉调用方"要提一句"。全部为 0（或没有任何有限值）→ `degenerate: true`：
 * 调用方应画单调色 + 图例注明"全为 0"，而不是除零或返回 NaN 颜色。
 *
 * @param {Iterable<number>|null|undefined} values 结点位移值（米；分量可为负）
 * @param {{ mode?: string, min?: number, max?: number }} [options]
 * @returns {{
 *   min: number, max: number, degenerate: boolean, skipped: number,
 *   symmetric: boolean, mode: string,
 * }} `skipped` = 不是有限数、被排除在范围之外的结点数
 */
export function contourRange(values, options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const mode = resolvedMode(source.mode)
  const symmetric = isComponentMode(mode)

  let dataMin = Infinity
  let dataMax = -Infinity
  let finiteCount = 0
  let total = 0
  for (const raw of iterateValues(values)) {
    total += 1
    const value = typeof raw === 'number' ? raw : Number(raw)
    if (!Number.isFinite(value)) continue
    finiteCount += 1
    if (value < dataMin) dataMin = value
    if (value > dataMax) dataMax = value
  }

  const skipped = total - finiteCount
  // 没有任何有效数据：给一对有限数（0 或显式下界），避免下游除零。
  if (finiteCount === 0) {
    const low = isFiniteNumber(source.min) && !symmetric ? source.min : 0
    return { min: low, max: low, degenerate: true, skipped, symmetric, mode }
  }

  if (symmetric) {
    // 显式 min/max 在分量模式下被忽略：对称范围是"0 在中点"的保证，
    // 不能因为一次换工况就变成单边范围。
    const radius = Math.max(Math.abs(dataMin), Math.abs(dataMax))
    return {
      min: radius === 0 ? 0 : -radius,
      max: radius,
      degenerate: radius === 0,
      skipped,
      symmetric: true,
      mode,
    }
  }

  const low = isFiniteNumber(source.min) ? source.min : 0
  const high = isFiniteNumber(source.max) ? source.max : dataMax
  const degenerate = !(high > low)
  return {
    min: degenerate ? Math.min(low, high) : low,
    max: degenerate ? Math.max(low, high) : high,
    degenerate,
    skipped,
    symmetric: false,
    mode,
  }
}

/**
 * 值 → 0..1（自适应范围内归一化；超界 clamp）。
 *
 * 对称范围（分量模式）下 `0 → 0.5`，即发散色阶的中性色——这正是"0 在
 * 色标中点"的可测试表达。退化范围与 `NaN` 也给 0.5：没有可归一化的方向。
 *
 * @param {number} value
 * @param {{ min?: number, max?: number } | null | undefined} range
 * @returns {number} 0..1
 */
export function normalizeValue(value, range) {
  if (!isFiniteNumber(value)) return 0.5
  const low = isFiniteNumber(range?.min) ? range.min : 0
  const high = isFiniteNumber(range?.max) ? range.max : 1
  if (!(high > low)) return 0.5
  return Math.min(1, Math.max(0, (value - low) / (high - low)))
}

/** 在发散色阶上插值；`value` 超界由 `normalizeValue` 夹紧。 */
function divergingColor(value, range) {
  const t = normalizeValue(value, range)
  const position = t * (DIVERGING_STOPS.length - 1)
  const index = Math.min(DIVERGING_STOPS.length - 2, Math.floor(position))
  const local = position - index
  const start = DIVERGING_STOPS[index]
  const end = DIVERGING_STOPS[index + 1]
  return [
    start[0] + (end[0] - start[0]) * local,
    start[1] + (end[1] - start[1]) * local,
    start[2] + (end[2] - start[2]) * local,
  ]
}

/**
 * 值 → 线性 RGB（0..1）。
 *
 * - 幅值模式：复用应力云图**同一套**顺序色阶（`colorScale`）；
 * - 分量模式：发散色阶（负蓝 / 0 中性灰 / 正红）。
 *
 * 退化时给该模式的中性色：幅值用 `DEGENERATE_COLOR`，分量用发散色阶的
 * 中点——绝不让 `colorScale` 的除零兜底（中间色）冒充"有数据"。
 *
 * @param {number} value 位移值（米；分量可为负）
 * @param {{ min?: number, max?: number, degenerate?: boolean } | null | undefined} range
 * @param {{ mode?: string }} [options] 未给时读 `range.mode`，再缺省为幅值
 * @returns {[number, number, number]}
 */
export function contourColor(value, range, options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const mode = resolvedMode(source.mode ?? range?.mode)
  const low = isFiniteNumber(range?.min) ? range.min : 0
  const high = isFiniteNumber(range?.max) ? range.max : 1
  if (range?.degenerate === true || !(high > low)) {
    if (isComponentMode(mode)) {
      return [DIVERGING_STOPS[1][0], DIVERGING_STOPS[1][1], DIVERGING_STOPS[1][2]]
    }
    return [DEGENERATE_COLOR[0], DEGENERATE_COLOR[1], DEGENERATE_COLOR[2]]
  }
  if (isComponentMode(mode)) return divergingColor(value, range)
  return colorScale(value, low, high)
}

/** 位移数组与自由度是否可用于逐结点读取。 */
function canReadNodal(displacements, dofs, nodeCount) {
  if (!Array.isArray(displacements)) return false
  if (!Number.isInteger(dofs) || dofs < TRANSLATION_DOFS) return false
  if (!Number.isInteger(nodeCount) || nodeCount < 0) return false
  return displacements.length >= nodeCount * dofs
}

/**
 * 结点位移幅值：从扁平位移数组取每个结点的 `|u|`（只取平动三分量）。
 *
 * 数组下标约定与 `deformation.js` 相同：结点 `id` 从 1 开始，位移按
 * `(id - 1) * dofs` 定位；返回数组的下标 `id - 1` 即该结点的幅值。
 *
 * **坏数据不补 0**：某个结点分量是 `NaN` / `Infinity` 时该下标写 `NaN`
 * （`contourRange` 会跳过它并计入 `skipped`），而不是悄悄当 0——把坏
 * 数据当 0 会在色标上显示"这里没有位移"，是错误结论。整个数组长度不足 /
 * 自由度非法 / 结点数非法时返回 `undefined`，由调用方显式提示。
 *
 * @param {unknown} displacements 求解响应里的 `cases[].displacements`
 * @param {number} dofs 每结点自由度数（2/3/6；只有前 3 个平动参与）
 * @param {number} nodeCount 结点总数
 * @returns {Float64Array | undefined}
 */
export function nodalMagnitudes(displacements, dofs, nodeCount) {
  if (!canReadNodal(displacements, dofs, nodeCount)) return undefined
  const magnitudes = new Float64Array(nodeCount)
  for (let index = 0; index < nodeCount; index += 1) {
    const offset = index * dofs
    const ux = displacements[offset]
    const uy = displacements[offset + 1]
    const uz = displacements[offset + 2]
    magnitudes[index] =
      isFiniteNumber(ux) && isFiniteNumber(uy) && isFiniteNumber(uz)
        ? Math.hypot(ux, uy, uz)
        : Number.NaN
  }
  return magnitudes
}

/**
 * 结点某一位移分量（`ux` / `uy` / `uz`，**有符号**）。
 *
 * 与 `nodalMagnitudes` 同一套下标与坏数据处理；`component` 不合法时返回
 * `undefined`（调用方显式提示，不能静默按幅值画）。
 *
 * @param {unknown} displacements
 * @param {number} dofs
 * @param {number} nodeCount
 * @param {string} component `'ux' | 'uy' | 'uz'`
 * @returns {Float64Array | undefined}
 */
export function nodalComponent(displacements, dofs, nodeCount, component) {
  const componentIndex = COMPONENT_INDEX[component]
  if (componentIndex === undefined) return undefined
  if (!canReadNodal(displacements, dofs, nodeCount)) return undefined
  const values = new Float64Array(nodeCount)
  for (let index = 0; index < nodeCount; index += 1) {
    const value = displacements[index * dofs + componentIndex]
    values[index] = isFiniteNumber(value) ? value : Number.NaN
  }
  return values
}

/**
 * 一串"沿参数 t 从 start 渐变到 end"的顶点值 → 顶点色（`Float32Array`，每顶点 3 个）。
 *
 * 变形曲线用 Hermite 插值，参数 t 就是两端位移的插值权重，所以这里按
 * t 线性插值端点值——不是"每段一个颜色"，一条构件内部也能看到渐变。
 *
 * @param {number} count 顶点数（曲线采样点数）
 * @param {number} startValue 起点值（米）
 * @param {number} endValue 终点值（米）
 * @param {{ min?: number, max?: number, degenerate?: boolean, mode?: string }} range
 * @param {{ mode?: string }} [options]
 * @returns {Float32Array} 长度 `count * 3`
 */
export function gradientVertexColors(count, startValue, endValue, range, options = {}) {
  const total = Number.isInteger(count) && count > 0 ? count : 0
  const colors = new Float32Array(total * 3)
  for (let index = 0; index < total; index += 1) {
    const t = total <= 1 ? 0 : index / (total - 1)
    const value = startValue + (endValue - startValue) * t
    const [r, g, b] = contourColor(value, range, options)
    const offset = index * 3
    colors[offset] = r
    colors[offset + 1] = g
    colors[offset + 2] = b
  }
  return colors
}

/**
 * 每个顶点各有自己的值（板/墙角点：四个角位移不同）→ 顶点色。
 *
 * @param {readonly number[]} values 每个顶点的值（米）
 * @param {{ min?: number, max?: number, degenerate?: boolean, mode?: string }} range
 * @param {{ mode?: string }} [options]
 * @returns {Float32Array} 长度 `values.length * 3`
 */
export function vertexColorsForValues(values, range, options = {}) {
  const list = Array.isArray(values) ? values : []
  const colors = new Float32Array(list.length * 3)
  for (let index = 0; index < list.length; index += 1) {
    const [r, g, b] = contourColor(list[index], range, options)
    const offset = index * 3
    colors[offset] = r
    colors[offset + 1] = g
    colors[offset + 2] = b
  }
  return colors
}

/**
 * 色标上的一个数值：SI 米 → **mm、三位小数**。
 *
 * 非有限数给 `—`：色标上不能出现 `NaN`，用户会以为模型坏了。
 *
 * @param {number} value 米
 * @returns {string}
 */
export function formatContourValue(value) {
  return isFiniteNumber(value) ? (value * MM_PER_METRE).toFixed(3) : '—'
}

/**
 * 归一化振型幅值的显示：**无量纲**、三位小数（不乘 1000）。
 *
 * 振型原始幅值是特征向量，缩放任意；显示毫米会把"归一化后的可视幅度"
 * 伪装成物理位移，属于错误结论。
 *
 * @param {number} value
 * @returns {string}
 */
export function formatNormalizedValue(value) {
  return isFiniteNumber(value) ? value.toFixed(3) : '—'
}

/**
 * 变形云图的**长说明**（画布左下角 HUD 那句）。
 *
 * 抽成纯函数是为了能单测"文案随 locale 变化"：`viewport.js` 依赖 three/DOM，
 * Node 测试 import 不了；拼句子的逻辑本身不需要 three。
 *
 * 数值刻度（min/max）由 `formatContourLegend` 给出，语言无关；范围描述
 * （自适应 / 对称）按着色模式取词条。
 *
 * @param {{
 *   nodes?: number, symbol?: string, mode?: string,
 *   legend?: {minText?: string, maxText?: string},
 * }} [options]
 * @returns {string}
 */
export function deformationLegendText(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const nodes = Number.isInteger(source.nodes) && source.nodes >= 0 ? source.nodes : 0
  const symbol =
    typeof source.symbol === 'string' && source.symbol !== '' ? source.symbol : '|u|'
  const legend = source.legend !== null && typeof source.legend === 'object' ? source.legend : {}
  const minText = typeof legend.minText === 'string' ? legend.minText : '—'
  const maxText = typeof legend.maxText === 'string' ? legend.maxText : '—'
  const rangeKey =
    source.mode === 'magnitude'
      ? 'struct.viewport.deformation.range.magnitude'
      : 'struct.viewport.deformation.range.component'
  return t('struct.viewport.deformation.contour', {
    nodes,
    symbol,
    min: minText,
    max: maxText,
    range: t(rangeKey),
  })
}

/**
 * 色标文字（纯数据，DOM 由视口拼）。
 *
 * - 标题区分模式：`位移 |u| (mm)` / `位移 Ux (mm)` / `振型 φ（主方向分量）（归一化）`；
 * - 幅值：两档刻度（`0 / max`），右侧 `最大 1.074`；
 * - 分量：三档刻度（`-r / 0 / +r`），右侧 `±2.000`；
 * - 退化：额外一句"位移全为 0"/"Ux 全为 0"。
 *
 * 振型（`component`）的数值是**归一化后的无量纲幅值**，不能按 mm 显示，所以
 * 这条分支不乘 1000；视口里的振型色标只写"负 / 0 / 正"三档（见 viewport），
 * 这里保留数值只供测试与诊断。
 *
 * @param {{
 *   min?: number, max?: number, degenerate?: boolean, symmetric?: boolean, mode?: string
 * } | null | undefined} range
 * @param {{ mode?: string }} [options]
 * @returns {{
 *   title: string, minText: string, midText: string | null, maxText: string,
 *   rightText: string, note: string | null, symmetric: boolean,
 * }}
 */
export function formatContourLegend(range, options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const mode = resolvedMode(source.mode ?? range?.mode)
  const component = mode === COMPONENT_CONTOUR_MODE
  const spec = component ? COMPONENT_MODE_META : contourModeOf(mode)
  const symmetric = isComponentMode(mode)
  const low = isFiniteNumber(range?.min) ? range.min : 0
  const high = isFiniteNumber(range?.max) ? range.max : 0
  const degenerate = range?.degenerate === true
  const radius = Math.max(Math.abs(low), Math.abs(high))
  const format = component ? formatNormalizedValue : formatContourValue
  // 文案在**这里**求值（渲染/refresh 时），不在模块加载时冻结：色标要跟着
  // 语言切换，而 `formatContourLegend` 同时被视口与测试调用。
  const degenerateText = component
    ? t('struct.contour.degenerate.component')
    : symmetric
      ? t('struct.contour.degenerate.symmetric', { symbol: spec.symbol })
      : t('struct.contour.degenerate.magnitude')

  return {
    title: t(spec.titleKey),
    minText: format(low),
    midText: symmetric ? format(0) : null,
    // 分量模式显式带 `+`：`-2.000 / 0.000 / +2.000` 一眼是双向色标。
    maxText: symmetric && high > 0 ? `+${format(high)}` : format(high),
    rightText: degenerate
      ? degenerateText
      : symmetric
        ? `±${format(radius)}`
        : t('struct.contour.max', { value: format(high) }),
    note: degenerate ? degenerateText : null,
    symmetric,
  }
}
