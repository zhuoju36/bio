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

/** 长度：米 → 毫米（构件尺寸、位移都用它）。`toDisplayLength(0.3) === '300 mm'`。 */
export function toDisplayLength(metres) {
  if (!isFiniteNumber(metres)) return '—'
  return `${formatNumber(metres * 1000)} mm`
}

/**
 * 长度：米 → 毫米数值文本（**不带单位**）。
 *
 * 只给底栏表格的紧凑尺寸用（`300×600` 两个数并排时，重复 `mm` 会把列撑宽）。
 * 单位在表头写一次，换算仍在这里做——面板不许自己乘 1000。
 */
export function millimetreText(metres) {
  if (!isFiniteNumber(metres)) return '—'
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
  const normalised = Object.is(radians, -0) ? 0 : radians
  const abs = Math.abs(normalised)
  if (abs === 0) return '0 rad'
  if (abs < 1e-2) return `${trimExponential(normalised.toExponential(2))} rad`
  return `${formatNumber(normalised)} rad`
}

/** 力：N → kN。 */
export function toDisplayForce(newtons) {
  if (!isFiniteNumber(newtons)) return '—'
  return `${formatNumber(newtons / 1000)} kN`
}

/** 力矩：N·m → kN·m。 */
export function toDisplayMoment(newtonMetres) {
  if (!isFiniteNumber(newtonMetres)) return '—'
  return `${formatNumber(newtonMetres / 1000)} kN·m`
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
 * 楼层标高 / 层高：米 → 米。
 *
 * 楼层标高是**工程标高**（3.600 m），不是构件截面尺寸；这里刻意显示 m 而不是 mm，
 * 但换算仍在同一文件里，面板不许自己拼单位。
 */
export function toDisplayElevation(metres) {
  if (!isFiniteNumber(metres)) return '—'
  return `${formatNumber(metres)} m`
}

/**
 * 构件长度：米 → 米（表格 `L / m` 列）。
 *
 * 与 `toDisplayLength` 分开：构件长度在工程表格里习惯按 m 读（4.000），
 * 而截面尺寸按 mm 读（400）。两者都经本文件换算，面板不许自己乘除。
 */
export function toDisplayMemberLength(metres) {
  if (!isFiniteNumber(metres)) return '—'
  return `${formatNumber(metres)} m`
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
