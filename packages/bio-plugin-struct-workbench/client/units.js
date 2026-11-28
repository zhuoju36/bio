/**
 * 单位换算 —— **界面层唯一的换算点**。
 *
 * 文档层一律 SI（[ADR-0017](../../../../docs/adr/0017-struct-core-and-specializations.md) §一）：
 * 长度 m、力 N、力矩 N·m、弹性模量 Pa、密度 kg/m³。
 * 界面按工程习惯显示：构件尺寸 mm、位移 mm、转角 rad、力 kN、模量 kN/m²。
 *
 * 为什么必须集中在这一处：
 * 同一份文档若在属性面板按 mm、在结果面板按 m 显示，用户会把同一个构件
 * 读成两个数——而这两个数都"看起来正常"，不会有任何报错。
 * 面板只允许调用这里的函数，禁止自己乘 1000。
 *
 * 全部函数对 `undefined` / `null` / `NaN` / `Infinity` 返回 `'—'`，不抛异常：
 * 只读打开一份坏文档时，用户需要看到"这个值坏了"，而不是一个崩掉的界面。
 */

/** 是否是可用于显示的有限数值。 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 显示层的「可视为 0」阈值，**以 SI 单位（N / N·m / m / rad）计**。
 *
 * 为什么是 1e-9：求解器（FEM）在对称结构/竖向荷载下会给出 `2.9e-11 N` 这样
 * 的水平反力残差。它既不是零（数学上），也没有任何工程意义（9 个数量级小于
 * 一根梁的自重），但界面把它显示成 `2.9e-14 kN` 会让用户以为"有水平力"。
 * 以 SI 为准是因为换算到 kN/mm 后阈值会变（1e-9 N = 1e-12 kN），拿显示值
 * 比较会让同一条规则在不同量纲下不一致。
 *
 * ⚠️ 只影响**显示**：文档、CSV 导出、校核计算仍用原始值。
 */
export const DISPLAY_EPSILON = 1e-9

/**
 * 数值是否小到应显示为 0。
 *
 * 非有限值（NaN/Infinity）**不算**"小"：它们要原样暴露成 NaN/Infinity，
 * 归零会把"数据坏了"伪装成"没有力"。
 */
export function isNegligible(value, epsilon = DISPLAY_EPSILON) {
  return isFiniteNumber(value) && Math.abs(value) < epsilon
}

/**
 * 显示层数值格式化（只影响显示，不改数据）。
 *
 * - `|value| < epsilon` → 按 0 显示，固定 `digits` 位小数（默认 `"0.000"`）；
 * - 其余按 `digits` 位**有效数字**压缩（`0.0001` → `"0.0001"`，不是 `"0.000"`；
 *   `123456` → `"123000"`）；
 * - `NaN` / `±Infinity` **原样标注**（`"NaN"` / `"Infinity"`），绝不归零：
 *   非有限值是数据坏了，不是"很小"；
 * - 非数字（`undefined` / `null` / 字符串）→ `"—"`，与 units.js 其它出口一致。
 *
 * 与 {@link formatNumber} 的分工：`formatNumber` 是工程量的紧凑写法（6 位有效
 * 数字、大小量级自动指数）；`displayNumber` 是**结果读数**的显示规则，多一条
 * 归零判定。需要单位时由调用方拼（或走 `toDisplay*`）。
 *
 * @param {unknown} value
 * @param {{ digits?: number, epsilon?: number }} [options]
 * @returns {string}
 */
export function displayNumber(value, { digits = 3, epsilon = DISPLAY_EPSILON } = {}) {
  if (typeof value !== 'number') return '—'
  if (Number.isNaN(value)) return 'NaN'
  if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : '-Infinity'

  const places = Number.isInteger(digits) && digits >= 0 ? digits : 3
  const threshold = isFiniteNumber(epsilon) && epsilon > 0 ? epsilon : DISPLAY_EPSILON
  if (Math.abs(value) < threshold) return (0).toFixed(places)

  const rounded = Number(value.toPrecision(Math.max(1, places)))
  return String(Object.is(rounded, -0) ? 0 : rounded)
}

/**
 * `数值 + 单位`：非零但小到阈值以下时统一写成 `0.000 <unit>`。
 *
 * 单位换算仍只在本文件做；阈值判定用换算前的 SI 值（见 DISPLAY_EPSILON）。
 * 精确 0 走既有的紧凑写法（见函数内注释），不参与"残差改写"。
 */
function scaledText(siValue, factor, unit) {
  if (!isFiniteNumber(siValue)) return '—'
  // 精确 0 保留既有紧凑写法（`0 kN`）：它不是"小数量级残差"，没有精度可疑
  // 的问题；只有**非零但小到阈值以下**的浮点残差才改写成 `0.000 kN`，
  // 让用户看出"这里算出来不是严格零，但工程上是零"。
  if (siValue !== 0 && isNegligible(siValue)) return `${displayNumber(0)} ${unit}`
  return `${formatNumber(siValue * factor)} ${unit}`
}

/**
 * 科学计数法的紧凑写法：去掉尾随零与 `e+` 的加号。
 *
 * `3.00000e+7` → `3e7`，`7.60000e-4` → `7.6e-4`。
 * 不省略指数：大/小量级下固定小数位会把 300 kN 与 300 000 kN 写成同一个数。
 */
function trimExponential(text) {
  const [mantissa, exponent] = text.split('e')
  const trimmed = mantissa.includes('.')
    ? mantissa.replace(/0+$/, '').replace(/\.$/, '')
    : mantissa
  const normalisedExponent = exponent.startsWith('+') ? exponent.slice(1) : exponent
  return `${trimmed}e${normalisedExponent}`
}

/**
 * 一般数值的紧凑表示（默认 6 位有效数字）。
 *
 * - `[1e-3, 1e6)` 用普通写法：工程图上 300、0.075 比 3e2、7.5e-2 好读；
 * - 越出这个区间改用科学计数法，否则会得到一长串零。
 */
export function formatNumber(value, significant = 6) {
  if (!isFiniteNumber(value)) return '—'
  const normalised = Object.is(value, -0) ? 0 : value
  const abs = Math.abs(normalised)
  if (abs === 0) return '0'
  if (abs >= 1e6 || abs < 1e-3) {
    return trimExponential(normalised.toExponential(Math.max(0, significant - 1)))
  }
  return String(Number(normalised.toPrecision(significant)))
}

/**
 * 长度：米 → 毫米（构件尺寸、位移都用它）。`toDisplayLength(0.3) === '300 mm'`。
 *
 * 位移残差（2.9e-11 m）按 SI 阈值归零成 `0.000 mm`。
 */
export function toDisplayLength(metres) {
  return scaledText(metres, 1000, 'mm')
}

/**
 * 长度：米 → 毫米数值文本（**不带单位**）。
 *
 * 只给底栏表格的紧凑尺寸用（`300×600` 两个数并排时，重复 `mm` 会把列撑宽）。
 * 单位在表头写一次，换算仍在这里做——面板不许自己乘 1000。
 */
export function millimetreText(metres) {
  if (!isFiniteNumber(metres)) return '—'
  if (metres !== 0 && isNegligible(metres)) return displayNumber(0)
  return formatNumber(metres * 1000)
}

/**
 * 转角 / 层间位移角：rad。
 *
 * 小于 0.01 rad 时用科学计数法（`7.6e-4 rad`）：转角常在 1e-4 量级，
 * 固定小数位会显示成一串 0.0007…，抄进计算书容易多数或少一个零。
 */
export function toDisplayRotation(radians) {
  if (!isFiniteNumber(radians)) return '—'
  // 转角也在结果里成批出现：残差 1e-12 rad 显示成 `0.000 rad`，不显示科学计数。
  // 精确 0 保留 `0 rad`；非零残差（如 -1e-12）写 `0.000 rad`。
  if (radians !== 0 && isNegligible(radians)) return `${displayNumber(0)} rad`
  const normalised = Object.is(radians, -0) ? 0 : radians
  if (radians === 0 || Object.is(radians, -0)) return '0 rad'
  if (Math.abs(normalised) < 1e-2) {
    return `${trimExponential(normalised.toExponential(2))} rad`
  }
  return `${formatNumber(normalised)} rad`
}

/** 力：N → kN。小到 1e-9 N 的残差显示 `0.000 kN`（阈值按 SI N 判定）。 */
export function toDisplayForce(newtons) {
  return scaledText(newtons, 1 / 1000, 'kN')
}

/** 力矩：N·m → kN·m。小残差同样显示 `0.000 kN·m`。 */
export function toDisplayMoment(newtonMetres) {
  return scaledText(newtonMetres, 1 / 1000, 'kN·m')
}

/** 弹性模量：Pa → kN/m²（工程习惯里也可换算成 N/mm²，二者同一量纲的 1000 倍关系）。 */
export function toDisplayModulus(pascals) {
  if (!isFiniteNumber(pascals)) return '—'
  return `${formatNumber(pascals / 1000)} kN/m²`
}

/** 质量密度：kg/m³（文档就是这个单位，不做换算）。 */
export function toDisplayDensity(kilogramsPerCubicMetre) {
  if (!isFiniteNumber(kilogramsPerCubicMetre)) return '—'
  return `${formatNumber(kilogramsPerCubicMetre)} kg/m³`
}

/** 线荷载集度：N/m → kN/m。 */
export function toDisplayLineLoad(newtonsPerMetre) {
  if (!isFiniteNumber(newtonsPerMetre)) return '—'
  return `${formatNumber(newtonsPerMetre / 1000)} kN/m`
}

/** 面荷载集度：N/m² → kN/m²。 */
export function toDisplaySurfaceLoad(newtonsPerSquareMetre) {
  if (!isFiniteNumber(newtonsPerSquareMetre)) return '—'
  return `${formatNumber(newtonsPerSquareMetre / 1000)} kN/m²`
}

/**
 * 温差：K → °C（数值相同，只换符号）。
 *
 * 文档层存热力学温度差（K），界面按工程习惯写 °C。温差 1 K = 1 °C，
 * 这里**没有** 273.15 偏移——把绝对温度换算公式套到温差上是常见错误。
 * 单独一个函数，是为了让属性面板与计算书都从这里取，而不是各自拼 `°C`。
 */
export function toDisplayTemperatureDelta(kelvin) {
  if (!isFiniteNumber(kelvin)) return '—'
  return `${formatNumber(kelvin)} °C`
}

/* ─────────────────────── 反向：界面输入 → 文档 SI ─────────────────────── */

/**
 * 解析输入框里的数值文本。
 *
 * 空串 / 只有空格 / `NaN` / `Infinity` / 非数字一律返回 `undefined`——对话框据此
 * 标红并禁用提交。**不要**把非法输入折成 0：0 是一个合法的荷载（虽然无意义），
 * 静默替换会让用户以为"输入被接受了"。
 */
export function parseDisplayNumber(text) {
  if (typeof text === 'number') return isFiniteNumber(text) ? text : undefined
  if (typeof text !== 'string' || text.trim() === '') return undefined
  const value = Number(text)
  return isFiniteNumber(value) ? value : undefined
}

/**
 * 长度：毫米输入 → 米。
 *
 * 「吸附容差」这类小尺寸在界面按 mm 输入（默认 1 mm = SAP2000 的 Auto Merge
 * Tolerance），文档层却是米。换算仍只在本文件做。
 *
 * @param {unknown} millimetres
 * @returns {number|undefined} 非法输入返回 `undefined`（不返回 0——0 是"关闭吸附"）
 */
export function toSILengthFromMillimetres(millimetres) {
  const value = parseDisplayNumber(millimetres)
  return value === undefined ? undefined : value / 1000
}

/** 力：kN → N。非法输入返回 `undefined`（不返回 0）。 */
export function toSIForce(kilonewtons) {
  const value = parseDisplayNumber(kilonewtons)
  return value === undefined ? undefined : value * 1000
}

/** 力矩：kN·m → N·m。 */
export function toSIMoment(kilonewtonMetres) {
  const value = parseDisplayNumber(kilonewtonMetres)
  return value === undefined ? undefined : value * 1000
}

/** 线荷载集度：kN/m → N/m。 */
export function toSILineLoad(kilonewtonsPerMetre) {
  const value = parseDisplayNumber(kilonewtonsPerMetre)
  return value === undefined ? undefined : value * 1000
}

/** 面荷载集度：kN/m² → N/m²。 */
export function toSISurfaceLoad(kilonewtonsPerSquareMetre) {
  const value = parseDisplayNumber(kilonewtonsPerSquareMetre)
  return value === undefined ? undefined : value * 1000
}

/**
 * 构件长度：米 → 米（表格 `L / m` 列）。
 *
 * 与 `toDisplayLength` 分开：构件长度在工程表格里习惯按 m 读（4.000），
 * 而截面尺寸按 mm 读（400）。两者都经本文件换算，面板不许自己乘除。
 */
export function toDisplayMemberLength(metres) {
  return scaledText(metres, 1, 'm')
}

/**
 * 转角 / 截面安装角 β：rad → 度。
 *
 * 文档存弧度（与 `beta` 字段一致），界面按工程习惯显示度数。
 */
export function toDisplayAngle(radians) {
  if (!isFiniteNumber(radians)) return '—'
  const degrees = (radians * 180) / Math.PI
  // 去掉 `-0°`：β 为零时不该看起来像"负零度"。
  return `${formatNumber(Object.is(degrees, -0) ? 0 : degrees)}°`
}

/**
 * 三维坐标：`(x, y, z)`，单位 m（与文档一致，不换算）。
 *
 * 只在模型树/属性面板里给工程坐标读法；任一坐标非有限时整点显示 `—`，
 * 不显示 `(0, NaN, 0)` 这种看起来像坐标的坏值。
 */
export function toDisplayPoint(point) {
  if (!Array.isArray(point) || point.length < 3) return '—'
  const [x, y, z] = point
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return '—'
  return `(${formatNumber(x)}, ${formatNumber(y)}, ${formatNumber(z)})`
}

/**
 * 按**结果自带的单位**格式化一个量。
 *
 * 规范验算的 `demand` / `capacity` 带 `unit`（`rad` / `m` / `N` / …），
 * 界面不能假定它一定是长度：层间位移角是 rad、反力是 N、位移是 m。
 * 未知单位原样附在数值后（而不是猜一个换算），
 * 这样将来新增指标不会因为界面不认识单位而显示错量纲。
 */
export function toDisplayMeasure(value, unit) {
  if (!isFiniteNumber(value)) return '—'
  switch (unit) {
    case 'm':
      return toDisplayLength(value)
    case 'rad':
      return toDisplayRotation(value)
    case 'N':
      return toDisplayForce(value)
    case 'N·m':
      return toDisplayMoment(value)
    case 'N/m':
      return toDisplayLineLoad(value)
    case 'N/m²':
      return toDisplaySurfaceLoad(value)
    case 'Pa':
      return toDisplayModulus(value)
    case 'kg/m³':
      return toDisplayDensity(value)
    default:
      return unit === undefined || unit === ''
        ? formatNumber(value)
        : `${formatNumber(value)} ${unit}`
  }
}
