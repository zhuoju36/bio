/**
 * 结构显示的**单位系统**与换算 —— 两个客户端插件（结构视口 / 工作台 / 钢结构
 * 设计）**唯一的换算点**。
 *
 * ## 文档固定 SI，界面按 SAP2000 式"单位系统组合"显示
 *
 * 文档层一律 SI（ADR-0017 §一）：长度 m、力 N、力矩 N·m、应力 Pa、密度 kg/m³。
 * 界面不逐个量选单位，而是选一个**组合**（与 SAP2000 的 `N-m-°C` 同一心智模型）：
 *
 * | 组合 | 力 | 长度 | 温度 | 应力（力/长度²） | 弯矩（力×长度） |
 * |---|---|---|---|---|---|
 * | `N-m-°C`   | N  | m  | °C | Pa  | N·m   |
 * | `N-mm-°C`  | N  | mm | °C | MPa | N·mm  |
 * | `kN-m-°C`  | kN | m  | °C | kPa | kN·m  |
 * | `kN-mm-°C` | kN | mm | °C | GPa | kN·mm |
 *
 * 其余量**自动派生**，不再单独配置：线荷载 = 力/长度、面荷载 = 力/长度²、
 * 位移与截面尺寸 = 长度、弹性模量 = 应力、转角 = rad。
 *
 * 为什么必须集中在这一处：同一份结果若在结果表按 kN、在色标按 N 显示，用户会
 * 把同一个数读成两个数——两个都"看起来正常"，不会有任何报错。所有面板只允许
 * 调用这里的函数，**禁止**自己乘 1000 或写死 `kN` / `mm`。
 *
 * ## 持久化与刷新
 *
 * 选择存在 `localStorage`（不进文档、不参与求解）。`setUnitSystem` 改变时派发
 * `bio:struct-unit-system` 事件：视口重画图例 / 荷载标签、工作台面板重绘表格、
 * 钢结构结果对话框重绘数值——**不重新求解**（单位是显示层）。
 *
 * 全部函数对 `undefined` / `null` / `NaN` / `Infinity` 返回 `'—'`，不抛异常：
 * 只读打开一份坏文档时，用户需要看到"这个值坏了"，而不是一个崩掉的界面。
 */

import { formatDisplayNumber } from './display-number.js'

/**
 * 可选的单位系统组合（顺序即设置下拉的顺序；第一项是缺省）。
 *
 * `id` 是持久化键，**不要改名**：旧 localStorage 里的 id 认不出来会回落到缺省，
 * 那等于用户的选择被静默重置。
 */
export const UNIT_SYSTEMS = Object.freeze([
  Object.freeze({ id: 'kN-m', label: 'kN-m-°C', force: 'kN', length: 'm', temperature: '°C', stress: 'kPa' }),
  Object.freeze({ id: 'kN-mm', label: 'kN-mm-°C', force: 'kN', length: 'mm', temperature: '°C', stress: 'GPa' }),
  Object.freeze({ id: 'N-m', label: 'N-m-°C', force: 'N', length: 'm', temperature: '°C', stress: 'Pa' }),
  Object.freeze({ id: 'N-mm', label: 'N-mm-°C', force: 'N', length: 'mm', temperature: '°C', stress: 'MPa' }),
])

/** 缺省单位系统：kN-m-°C（与既有结果表的主口径一致：力 kN、弯矩 kN·m）。 */
export const DEFAULT_UNIT_SYSTEM_ID = 'kN-m'

/** 持久化键（本地界面偏好，不进文档）。 */
export const UNIT_SYSTEM_STORAGE_KEY = 'bio.struct.unit-system.v1'

/** 单位系统变化事件名（视口 / 面板 / 钢结构对话框监听）。 */
export const UNIT_SYSTEM_EVENT = 'bio:struct-unit-system'

/** 是否是已登记的单位系统 id。 */
export function isUnitSystemId(value) {
  return typeof value === 'string' && UNIT_SYSTEMS.some((system) => system.id === value)
}

/** 按 id 取单位系统；未知 id 回落到缺省（读坏偏好不崩界面）。 */
export function unitSystemOf(value) {
  return UNIT_SYSTEMS.find((system) => system.id === value) ?? UNIT_SYSTEMS[0]
}

/** 能不能访问本地存储（隐私模式 / 沙箱里会抛）。 */
function storage() {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

let currentId = (() => {
  const store = storage()
  if (store === null || typeof store.getItem !== 'function') return DEFAULT_UNIT_SYSTEM_ID
  try {
    const stored = store.getItem(UNIT_SYSTEM_STORAGE_KEY)
    return isUnitSystemId(stored) ? stored : DEFAULT_UNIT_SYSTEM_ID
  } catch {
    return DEFAULT_UNIT_SYSTEM_ID
  }
})()

/**
 * 当前单位系统（只读：`{ id, label, force, length, temperature, stress }`）。
 *
 * 用函数而不是导出常量：模块加载后设置会变，调用方每次取当前值。
 */
export function unitSystem() {
  return unitSystemOf(currentId)
}

/** 当前单位系统 id。 */
export function unitSystemId() {
  return currentId
}

/**
 * 切换单位系统。非法 id 直接忽略（不写坏偏好、不让界面去猜）。
 *
 * 成功时派发 {@link UNIT_SYSTEM_EVENT}；同一 id 重复设置不派发（避免无谓重绘）。
 *
 * @param {unknown} id
 * @returns {boolean} 是否真的切换了
 */
export function setUnitSystem(id) {
  if (!isUnitSystemId(id) || id === currentId) return false
  currentId = id
  const store = storage()
  if (store !== null && typeof store.setItem === 'function') {
    try {
      store.setItem(UNIT_SYSTEM_STORAGE_KEY, id)
    } catch {
      // 存储写失败不影响本次显示；下次打开回到旧值，但不该抛到界面上。
    }
  }
  dispatchUnitSystemChange()
  return true
}

/** 派发单位系统变化事件（Node 单测里没有 EventTarget，静默跳过）。 */
function dispatchUnitSystemChange() {
  try {
    if (typeof globalThis.dispatchEvent !== 'function' || typeof globalThis.CustomEvent !== 'function') {
      return
    }
    globalThis.dispatchEvent(
      new globalThis.CustomEvent(UNIT_SYSTEM_EVENT, { detail: { id: currentId, ...unitSystem() } }),
    )
  } catch {
    // 事件通道是增强：派发失败不影响显示值本身。
  }
}

/**
 * 监听单位系统变化；返回注销函数（重复调用安全）。
 *
 * 调用方（视口 / 面板）据此**重绘**数值与图例，不重新求解。
 */
export function subscribeUnitSystem(listener) {
  if (typeof listener !== 'function') return () => {}
  if (typeof globalThis.addEventListener !== 'function') return () => {}
  const handler = () => listener(unitSystem())
  globalThis.addEventListener(UNIT_SYSTEM_EVENT, handler)
  return () => {
    try {
      globalThis.removeEventListener(UNIT_SYSTEM_EVENT, handler)
    } catch {
      // 忽略：注销失败最多多一次重绘。
    }
  }
}

/* ─────────────────────────── 数值换算 ─────────────────────────── */

/** 是否是可用于显示的有限数值。 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 显示层的「可视为 0」阈值，**以 SI 单位（N / N·m / m / rad）计**。
 *
 * 求解器在对称结构/竖向荷载下会给出 `2.9e-11 N` 这样的残差：它不是零，也没有
 * 工程意义，但显示成某个极小单位会让人以为"有水平力"。阈值以 SI 为准，换算到
 * 任何显示单位都一致；只影响显示，文档 / CSV / 校核仍用原始值。
 */
export const DISPLAY_EPSILON = 1e-9

/** 数值是否小到应显示为 0（非有限值不算"小"：它们要原样暴露成 NaN/Infinity）。 */
export function isNegligible(value, epsilon = DISPLAY_EPSILON) {
  return isFiniteNumber(value) && Math.abs(value) < epsilon
}

/**
 * 显示层数值格式化（只影响显示，不改数据）。
 *
 * - `|value| < epsilon` → 按 0 显示，固定 `digits` 位小数（默认 `"0.000"`）；
 * - 其余按 `digits` 位**有效数字**压缩（`0.0001` → `"0.0001"`）；
 * - `NaN` / `±Infinity` **原样标注**，绝不归零；
 * - 非数字 → `"—"`。
 */
export function displayNumber(value, { digits = 3, epsilon = DISPLAY_EPSILON } = {}) {
  if (typeof value !== 'number') return '—'
  if (Number.isNaN(value)) return 'NaN'
  if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : '-Infinity'

  const places = Number.isInteger(digits) && digits >= 0 ? digits : 3
  const threshold = isFiniteNumber(epsilon) && epsilon > 0 ? epsilon : DISPLAY_EPSILON
  if (Math.abs(value) < threshold) return (0).toFixed(places)

  // 非零值走全局格式化：有效位数与科学计数法只有 `formatDisplayNumber` 一份实现。
  return formatDisplayNumber(value, { significantDigits: Math.max(1, places) })
}

/** `数值 + 单位`：非零但小到阈值以下时统一写成 `0.000 <unit>`。 */
function scaledText(siValue, factor, unit) {
  if (!isFiniteNumber(siValue)) return '—'
  if (siValue !== 0 && isNegligible(siValue)) return `${displayNumber(0)} ${unit}`
  return `${formatNumber(siValue * factor)} ${unit}`
}

/**
 * 一般数值的紧凑表示（默认 6 位有效数字）。
 *
 * 规则统一在 `display-number.js` 的 `formatDisplayNumber`：`|v| ≥ 1e6` 或
 * `|v| < 1e-4` 用科学计数法，其余十进制、去掉无意义尾零。这里只保留旧签名，
 * 避免所有单位换算调用点一起改。
 */
export function formatNumber(value, significant = 6) {
  if (!isFiniteNumber(value)) return '—'
  return formatDisplayNumber(value, { significantDigits: significant })
}

/* ─────────────────── 当前系统的换算系数与单位 ─────────────────── */

/** 长度：SI 米 → 当前单位。 */
export function lengthFactor() {
  return unitSystem().length === 'mm' ? 1000 : 1
}

/** 力：SI 牛顿 → 当前单位。 */
export function forceFactor() {
  return unitSystem().force === 'kN' ? 1 / 1000 : 1
}

/**
 * 力矩：SI N·m → 当前单位。**派生**：力 × 长度（不再单独配置）。
 *
 * 例：kN-mm 系统下 1 N·m = 1 kN·mm。
 */
export function momentFactor() {
  return forceFactor() * lengthFactor()
}

/** 应力 / 面荷载 / 弹性模量：SI Pa → 当前单位。**派生**：力 / 长度²。 */
export function stressFactor() {
  return forceFactor() / lengthFactor() ** 2
}

/** 线荷载：SI N/m → 当前单位。**派生**：力 / 长度。 */
export function lineLoadFactor() {
  return forceFactor() / lengthFactor()
}

/** 当前长度单位（`m` / `mm`）。 */
export function lengthUnit() {
  return unitSystem().length
}

/** 当前力单位（`kN` / `N`）。 */
export function forceUnit() {
  return unitSystem().force
}

/** 当前力矩单位（`kN·m` / `kN·mm` / `N·m` / `N·mm`）。 */
export function momentUnit() {
  return `${forceUnit()}·${lengthUnit()}`
}

/** 当前应力单位（`Pa` / `MPa` / `kPa` / `GPa`）。 */
export function stressUnit() {
  return unitSystem().stress
}

/** 当前线荷载单位（`kN/m` / `kN/mm` / `N/m` / `N/mm`）。 */
export function lineLoadUnit() {
  return `${forceUnit()}/${lengthUnit()}`
}

/** 当前面荷载单位（`kN/m²` / `kN/mm²` / …）。 */
export function surfaceLoadUnit() {
  return `${forceUnit()}/${lengthUnit()}²`
}

/* ─────────────────────────── 正向量（SI → 显示文本） ─────────────────────────── */

/** 长度：米 → 当前长度单位（缺省 m）。`toDisplayLength(0.3)` 在 mm 系统下是 `300 mm`。 */
export function toDisplayLength(metres) {
  return scaledText(metres, lengthFactor(), lengthUnit())
}

/**
 * 毫米数值文本（**不带单位**，恒为 mm）。
 *
 * 这是**输入/建模口径**，不随显示单位系统变：截面尺寸 `300×600`、厚度、
 * 偏心这类"图纸上的毫米"在工程习惯里从不按 m 读，也不会因为把结果单位切到
 * m 就变成 `0.3×0.6`。结果量（位移 / 内力 / 应力）走 `toDisplayLength` 等。
 */
export function millimetreText(metres) {
  if (!isFiniteNumber(metres)) return '—'
  if (metres !== 0 && isNegligible(metres)) return displayNumber(0)
  return formatNumber(metres * 1000)
}

/** 长度数值（不带单位），供表格 / 钢结构结果按表头单位输出。 */
export function lengthValue(metres) {
  return isFiniteNumber(metres) ? metres * lengthFactor() : undefined
}

/** 转角 / 层间位移角：rad（角度换算另有 `toDisplayAngle`）。 */
export function toDisplayRotation(radians) {
  if (!isFiniteNumber(radians)) return '—'
  if (radians !== 0 && isNegligible(radians)) return `${displayNumber(0)} rad`
  const normalised = Object.is(radians, -0) ? 0 : radians
  if (normalised === 0) return '0 rad'
  // 位数口径统一走 `formatDisplayNumber`：< 1e-4 才用科学计数法，
  // 不再对 < 1e-2 的转角单独硬编码 2 位指数。
  return `${formatDisplayNumber(normalised)} rad`
}

/** 力：N → 当前力单位。 */
export function toDisplayForce(newtons) {
  return scaledText(newtons, forceFactor(), forceUnit())
}

/** 力数值（不带单位）。 */
export function forceValue(newtons) {
  return isFiniteNumber(newtons) ? newtons * forceFactor() : undefined
}

/** 力矩：N·m → 当前力矩单位。 */
export function toDisplayMoment(newtonMetres) {
  return scaledText(newtonMetres, momentFactor(), momentUnit())
}

/** 力矩数值（不带单位）。 */
export function momentValue(newtonMetres) {
  return isFiniteNumber(newtonMetres) ? newtonMetres * momentFactor() : undefined
}

/** 应力 / 弹性模量：Pa → 当前应力单位。 */
export function toDisplayStress(pascals) {
  if (!isFiniteNumber(pascals)) return '—'
  if (pascals !== 0 && isNegligible(pascals)) return `${displayNumber(0)} ${stressUnit()}`
  return `${formatNumber(pascals * stressFactor())} ${stressUnit()}`
}

/** 应力数值（不带单位）。 */
export function stressValue(pascals) {
  return isFiniteNumber(pascals) ? pascals * stressFactor() : undefined
}

/** 弹性模量：与应力同一单位（E 是应力量纲）。 */
export function toDisplayModulus(pascals) {
  return toDisplayStress(pascals)
}

/** 质量密度：kg/m³（文档就是这个单位，不做换算）。 */
export function toDisplayDensity(kilogramsPerCubicMetre) {
  if (!isFiniteNumber(kilogramsPerCubicMetre)) return '—'
  return `${formatNumber(kilogramsPerCubicMetre)} kg/m³`
}

/** 线荷载集度：N/m → 当前线荷载单位。 */
export function toDisplayLineLoad(newtonsPerMetre) {
  return scaledText(newtonsPerMetre, lineLoadFactor(), lineLoadUnit())
}

/** 面荷载集度：N/m² → 当前面荷载单位（与应力同一换算系数、单位写法不同）。 */
export function toDisplaySurfaceLoad(newtonsPerSquareMetre) {
  return scaledText(newtonsPerSquareMetre, stressFactor(), surfaceLoadUnit())
}

/** 温差：K → °C（数值相同，只换符号；不套 273.15 偏移）。 */
export function toDisplayTemperatureDelta(kelvin) {
  if (!isFiniteNumber(kelvin)) return '—'
  return `${formatNumber(kelvin)} °C`
}

/* ─────────────────────── 反向：界面输入 → 文档 SI ─────────────────────── */

/**
 * 解析输入框里的数值文本；空串 / `NaN` / `Infinity` / 非数字一律 `undefined`。
 *
 * **不要**把非法输入折成 0：0 是合法荷载，静默替换会让用户以为输入被接受了。
 */
export function parseDisplayNumber(text) {
  if (typeof text === 'number') return isFiniteNumber(text) ? text : undefined
  if (typeof text !== 'string' || text.trim() === '') return undefined
  const value = Number(text)
  return isFiniteNumber(value) ? value : undefined
}

/**
 * 长度：**毫米**输入 → 米。
 *
 * 输入框的 mm 口径是**交互约定**（吸附容差等，与 SAP2000 Auto Merge Tolerance
 * 同口径），不随显示单位系统变：改显示单位不应该把用户已经习惯的输入框换成
 * 另一种量纲。
 */
export function toSILengthFromMillimetres(millimetres) {
  const value = parseDisplayNumber(millimetres)
  return value === undefined ? undefined : value / 1000
}

/** 力：**kN** 输入 → N（输入框口径，含义与显示单位无关）。 */
export function toSIForce(kilonewtons) {
  const value = parseDisplayNumber(kilonewtons)
  return value === undefined ? undefined : value * 1000
}

/** 力矩：**kN·m** 输入 → N·m。 */
export function toSIMoment(kilonewtonMetres) {
  const value = parseDisplayNumber(kilonewtonMetres)
  return value === undefined ? undefined : value * 1000
}

/** 线荷载集度：**kN/m** 输入 → N/m。 */
export function toSILineLoad(kilonewtonsPerMetre) {
  const value = parseDisplayNumber(kilonewtonsPerMetre)
  return value === undefined ? undefined : value * 1000
}

/** 面荷载集度：**kN/m²** 输入 → N/m²。 */
export function toSISurfaceLoad(kilonewtonsPerSquareMetre) {
  const value = parseDisplayNumber(kilonewtonsPerSquareMetre)
  return value === undefined ? undefined : value * 1000
}

/** 构件长度：米 → 当前长度单位（表格 `L` 列）。 */
export function toDisplayMemberLength(metres) {
  return scaledText(metres, lengthFactor(), lengthUnit())
}

/** 转角 / 截面安装角 β：rad → 度。 */
export function toDisplayAngle(radians) {
  if (!isFiniteNumber(radians)) return '—'
  const degrees = (radians * 180) / Math.PI
  return `${formatNumber(Object.is(degrees, -0) ? 0 : degrees)}°`
}

/** 三维坐标：`(x, y, z)`，按当前长度单位显示。 */
export function toDisplayPoint(point) {
  if (!Array.isArray(point) || point.length < 3) return '—'
  const [x, y, z] = point
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return '—'
  const factor = lengthFactor()
  return `(${formatNumber(x * factor)}, ${formatNumber(y * factor)}, ${formatNumber(z * factor)})`
}

/**
 * 左下角坐标卡片的单个坐标值（当前长度单位，**不带单位后缀**）。
 *
 * 卡片的位置空间固定，X/Y/Z 每个数值只能占约 9ch；这里沿用旧 mm 读数的定宽原则，
 * 按当前长度单位选择小数位，而不是用通用 6 位有效数字：
 *  - mm：1 位小数（0.1 mm）；
 *  - m：4 位小数（同样是 0.1 mm）。
 *
 * 量级过大时改用 2 位小数的科学计数法，避免数值把卡片撑宽。单位由卡片末尾单独
 * 的标签给出（视口读 `lengthUnit()`），本函数不拼单位。
 *
 * @param {unknown} metres SI 米
 * @returns {string}
 */
export function toDisplayCoordinate(metres) {
  if (!isFiniteNumber(metres)) return '—'
  const unit = lengthUnit()
  const value = metres * lengthFactor()
  const decimals = unit === 'mm' ? 1 : 4
  const scientificAt = unit === 'mm' ? 1e4 : 1e3
  if (isNegligible(metres)) return (0).toFixed(decimals)
  if (Math.abs(value) >= scientificAt) {
    return value.toExponential(2)
  }
  const rounded = Number(value.toFixed(decimals))
  return (rounded === 0 ? 0 : rounded).toFixed(decimals)
}

/**
 * 按**结果自带的单位**格式化一个量。
 *
 * 规范验算的 `demand` / `capacity` 带 `unit`（`rad` / `m` / `N` / …），界面不能
 * 假定它一定是长度。未知单位原样附在数值后（而不是猜一个换算）。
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
      return toDisplayStress(value)
    case 'kg/m³':
      return toDisplayDensity(value)
    default:
      return unit === undefined || unit === ''
        ? formatNumber(value)
        : `${formatNumber(value)} ${unit}`
  }
}
