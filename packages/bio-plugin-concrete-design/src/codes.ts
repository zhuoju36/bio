/**
 * 规范**构造限值**与抗震调整系数 —— 纯查表/插值，不含截面承载力公式。
 *
 * 每条限值都写明条文号与适用条件；首版不适用的情况返回 `undefined` 或
 * `skipped` 由调用方处理，不在本文件里"猜一个最接近的值"。
 *
 * 引用的规范：
 *  - GB 50010-2010（2015 年版）；
 *  - GB 55008-2021《混凝土结构通用规范》（强制性）；
 *  - GB/T 50011-2010（2024 年版）；
 *  - JGJ 3-2010《高层建筑混凝土结构技术规程》（高层构造）。
 */

import type { SeismicGrade, StructuralSystem } from './types.ts'

/** 是否抗震设计（非抗震不套抗震构造限值）。 */
export function isSeismic(grade: SeismicGrade): boolean {
  return grade !== '非抗震'
}

/** 抗震等级的数字序号（一级=1…四级=4；非抗震=0）。 */
export function seismicOrdinal(grade: SeismicGrade): 0 | 1 | 2 | 3 | 4 {
  switch (grade) {
    case '一级':
      return 1
    case '二级':
      return 2
    case '三级':
      return 3
    case '四级':
      return 4
    default:
      return 0
  }
}

/* ─────────────────────── 梁：最小/最大纵筋配筋率 ─────────────────────── */

/**
 * 梁纵向受拉钢筋最小配筋率（**百分数**，如 0.25 表示 0.25%）。
 *
 * 非抗震：GB 50010-2010 8.5.1 表 8.5.1 —— max(0.20, 45·ft/fy)。
 * 抗震：JGJ 3-2010 6.3.2-1 表 6.3.2-1 / GB 55008-2021 4.4.8-1 ——
 * 首版无法区分支座/跨中，**按支座（较大值）**取，偏安全：
 *   一级 max(0.40, 80·ft/fy)；二级 max(0.30, 65·ft/fy)；
 *   三、四级 max(0.25, 55·ft/fy)。
 *
 * `ft`/`fy` 同为 Pa 或同为 MPa 均可（比值无量纲）。
 */
export function beamMinLongitudinalRatio(
  grade: SeismicGrade,
  ft: number,
  fy: number,
): number {
  if (!(ft > 0) || !(fy > 0)) return Number.NaN
  if (!isSeismic(grade)) return Math.max(0.2, (0.45 * ft) / fy * 100)
  switch (grade) {
    case '一级':
      return Math.max(0.4, (0.8 * ft) / fy * 100)
    case '二级':
      return Math.max(0.3, (0.65 * ft) / fy * 100)
    default:
      return Math.max(0.25, (0.55 * ft) / fy * 100)
  }
}

/**
 * 梁端纵向受拉钢筋最大配筋率（**百分数**）。
 *
 * 抗震：GB/T 50011-2010 6.3.4-1「梁端纵向受拉钢筋的配筋率不宜大于 2.5%」；
 * JGJ 3-2010 6.3.3-1 进一步给出「不应大于 2.75%」但要求受压钢筋不少于
 * 受拉钢筋一半——首版不建模受压钢筋，按 **2.5%** 作为硬上限（偏安全）。
 *
 * 非抗震：规范未给固定百分数上限，强度上限由 `ξb` 控制（见
 * {@link beamMaxAreaByXiB}）；本函数返回 `undefined`，调用方用强度上限。
 */
export function beamMaxLongitudinalRatio(grade: SeismicGrade): number | undefined {
  if (!isSeismic(grade)) return undefined
  return 2.5
}

/**
 * 单筋矩形梁在 `ξ = ξb` 时的最大受拉钢筋面积（m²）。
 *
 * `As,max = α1·fc·b·ξb·h0 / fy`（由 6.2.10-1 在界限破坏时取等号）。
 * 超过它表示按单筋截面已超筋，必须配置受压钢筋或加大截面。
 */
export function beamMaxAreaByXiB(
  alpha1: number,
  fc: number,
  b: number,
  xiB: number,
  h0: number,
  fy: number,
): number {
  if (![alpha1, fc, b, xiB, h0, fy].every((value) => Number.isFinite(value) && value > 0)) {
    return Number.NaN
  }
  return (alpha1 * fc * b * xiB * h0) / fy
}

/* ─────────────────────── 柱：最小/最大纵筋配筋率 ─────────────────────── */

/**
 * 柱全部纵向钢筋最小配筋率（**百分数**，按全截面 b·h 计）。
 *
 * 非抗震：GB 50010-2010 8.5.1 表 8.5.1 —— 按钢筋强度级别：
 *   500MPa 0.50、400MPa 0.55、300/335MPa 0.60；C60 及以上 +0.10。
 *
 * 抗震：GB/T 50011-2010 6.3.7-1 表 6.3.7-1（中柱/边柱；括号内为纯框架）：
 *   一级 0.9(1.0)、二级 0.7(0.8)、三级 0.6(0.7)、四级 0.5(0.6)；
 *   注 2：fyk < 400MPa 时 +0.1，fyk = 400MPa 时 +0.05；
 *   注 3：混凝土强度等级高于 C60 时 +0.1。
 *
 * 高层：JGJ 3-2010 6.4.3-1 表 6.4.3-1 另给一组值（一级 1.0、二级 0.8、
 * 三级 0.7、四级 0.8；HRB400 时允许 -0.1）。本函数在 `highRise` 时取
 * **两本规范中更严者**，避免"高层反而更松"。
 *
 * 首版无法识别角柱/框支柱：按中柱/边柱取值，并在结果 warning 里提示
 * "角柱/框支柱应按表 6.3.7-1 角柱行提高，本插件未识别"。
 */
export function columnMinLongitudinalRatio(input: {
  readonly grade: SeismicGrade
  readonly fyk: number
  readonly concreteGradeNumber: number
  readonly structuralSystem: StructuralSystem
  readonly highRise: boolean
  readonly steelIsHrb400: boolean
}): number {
  const { grade, fyk, concreteGradeNumber, structuralSystem, highRise, steelIsHrb400 } = input
  const concreteAdjust = concreteGradeNumber > 60 ? 0.1 : 0
  if (!isSeismic(grade)) {
    const base = fyk >= 500 ? 0.5 : fyk >= 400 ? 0.55 : 0.6
    return base + concreteAdjust
  }
  const pureFrame = structuralSystem === '框架'
  const gbBase = (() => {
    switch (grade) {
      case '一级':
        return pureFrame ? 1.0 : 0.9
      case '二级':
        return pureFrame ? 0.8 : 0.7
      case '三级':
        return pureFrame ? 0.7 : 0.6
      default:
        return pureFrame ? 0.6 : 0.5
    }
  })()
  const steelAdjust = fyk < 400 ? 0.1 : fyk === 400 ? 0.05 : 0
  const gb = gbBase + steelAdjust + concreteAdjust
  if (!highRise) return gb
  // JGJ 3-2010 表 6.4.3-1（中柱、边柱）；非抗震 0.8。
  const jgjBase = (() => {
    switch (grade) {
      case '一级':
        return 1.0
      case '二级':
        return 0.8
      case '三级':
        return 0.7
      default:
        return 0.8
    }
  })()
  // 注 2：采用 HRB400/RRB400 级钢筋时允许减小 0.1（仅抗震表）。
  const jgjSteelAdjust = steelIsHrb400 ? -0.1 : 0
  const jgj = jgjBase + jgjSteelAdjust + concreteAdjust
  return Math.max(gb, jgj)
}

/**
 * 柱全部纵向钢筋最大配筋率（**百分数**）。
 *
 * GB/T 50011-2010 6.3.8-3：抗震设计时不应大于 5%；
 * JGJ 3-2010 6.4.4-3：非抗震设计不宜大于 5%、不应大于 6%。
 * 首版抗震取 5%、非抗震取 6% 作为硬上限（"5% 不宜"写进 warning）。
 */
export function columnMaxLongitudinalRatio(grade: SeismicGrade): number {
  return isSeismic(grade) ? 5 : 6
}

/* ───────────────────────── 梁：抗震受压区高度比 ───────────────────────── */

/**
 * 梁端计入受压钢筋的混凝土受压区高度与有效高度之比限值。
 *
 * GB/T 50011-2010 6.3.3-1 / GB 55008-2021 4.4.8-1 / JGJ 3-2010 6.3.2-1：
 * 一级 0.25，二、三级 0.35；四级/非抗震无此限值。
 *
 * 首版按单筋设计，`x/h0` 用设计配筋反算；不满足时提示需配置受压钢筋或
 * 加大截面，**不静默按单筋通过**。
 */
export function beamXiLimit(grade: SeismicGrade): number | undefined {
  switch (grade) {
    case '一级':
      return 0.25
    case '二级':
    case '三级':
      return 0.35
    default:
      return undefined
  }
}

/* ───────────────────────── 柱：轴压比限值 ───────────────────────── */

/**
 * 柱轴压比限值（µ = N/(fc·A)）。
 *
 * GB/T 50011-2010 6.3.6 表 6.3.6：
 *   框架 0.65/0.75/0.85/0.90；框架-抗震墙等 0.75/0.85/0.90/0.95；
 *   部分框支抗震墙 0.6/0.7（一、二级）。
 * JGJ 3-2010 6.4.2 表 6.4.2（高层）：
 *   框架 0.70/0.80/0.90（一、二、三级）；框架-剪力墙等 0.75/0.85/0.95。
 * 高层开关打开时取**两本规范更严者**；四级 JGJ 无值，用 GB 值。
 * 非抗震返回 undefined（不验算轴压比）。
 */
export function axialCompressionLimit(input: {
  readonly grade: SeismicGrade
  readonly structuralSystem: StructuralSystem
  readonly highRise: boolean
}): number | undefined {
  const { grade, structuralSystem, highRise } = input
  if (!isSeismic(grade)) return undefined
  const frame = structuralSystem === '框架'
  const gb = frame
    ? ({ 一级: 0.65, 二级: 0.75, 三级: 0.85, 四级: 0.9 } as const)[grade as '一级' | '二级' | '三级' | '四级']
    : structuralSystem === '框架-剪力墙'
      ? ({ 一级: 0.75, 二级: 0.85, 三级: 0.9, 四级: 0.95 } as const)[grade as '一级' | '二级' | '三级' | '四级']
      : ({ 一级: 0.6, 二级: 0.7, 三级: 0.7, 四级: 0.7 } as const)[grade as '一级' | '二级' | '三级' | '四级']
  if (!highRise) return gb
  const jgj = frame
    ? ({ 一级: 0.7, 二级: 0.8, 三级: 0.9, 四级: 0.9 } as const)[grade as '一级' | '二级' | '三级' | '四级']
    : structuralTypeNonFrame(grade)
  return Math.min(gb, jgj)
}

function structuralTypeNonFrame(grade: SeismicGrade): number {
  switch (grade) {
    case '一级':
      return 0.75
    case '二级':
      return 0.85
    case '三级':
      return 0.95
    default:
      return 0.95
  }
}

/* ───────────────────────── 抗震调整系数 γRE ───────────────────────── */

/**
 * 承载力抗震调整系数 γRE（GB/T 50011-2010 表 5.4.2）。
 *
 *  - 梁受弯：0.75；
 *  - 柱偏压：轴压比 < 0.15 取 0.75，≥ 0.15 取 0.80；
 *  - 受剪：0.85（表 5.4.2「各类构件 受剪、偏拉」）。
 *
 * 只在组合含地震作用且首选项「考虑抗震调整」打开时调用；否则返回 1。
 */
export function gammaREFor(input: {
  readonly role: 'beam' | 'column'
  readonly action: 'flexure' | 'compression' | 'shear'
  readonly axialRatio: number
}): number {
  const { role, action, axialRatio } = input
  if (action === 'shear') return 0.85
  if (role === 'beam' && action === 'flexure') return 0.75
  if (role === 'column' && action === 'compression') {
    return Number.isFinite(axialRatio) && axialRatio >= 0.15 ? 0.8 : 0.75
  }
  return 1
}

/* ─────────────────────── 梁：箍筋构造（最小配筋率/直径/间距） ─────────────────────── */

/** 梁箍筋最小面积配筋率 ρsv（%，ρsv = Asv/(b·s)）。 */
export function beamMinStirrupRatio(grade: SeismicGrade, ft: number, fyv: number): number {
  if (!(ft > 0) || !(fyv > 0)) return Number.NaN
  if (!isSeismic(grade)) return 0.24 * ft / fyv * 100
  switch (grade) {
    case '一级':
      return Math.max(0.3 * ft / fyv * 100, 0.3)
    case '二级':
      return Math.max(0.28 * ft / fyv * 100, 0.3)
    case '三级':
      return Math.max(0.26 * ft / fyv * 100, 0.26)
    default:
      return 0.26
  }
}

/** 梁箍筋最小直径（mm）与最大间距（mm）。 */
export interface StirrupLimits {
  readonly minDiameterMm: number
  readonly maxSpacingMm: number
  readonly note: string
}

/**
 * 梁箍筋构造限值。
 *
 * 非抗震：GB 50010-2010 9.2.9-2（直径：h>800 时 ≥8mm，否则 ≥6mm）与
 * 表 9.2.9（间距：按 h 与 V 是否大于 0.7ftbh0 分档）。
 * 抗震：GB/T 50011-2010 6.3.3 表 6.3.3 / JGJ 3-2010 6.3.2-2：
 *   一级 max(hb/4, 6d, 100)、≥10mm；
 *   二级 max(hb/4, 8d, 100)、≥8mm；
 *   三/四级 max(hb/4, 8d, 150)、≥8/6mm（JGJ 3 四级取 8mm，偏严）。
 * 首版用"建议纵筋直径 d"代入 6d/8d；按加密区（更严）控制全跨。
 */
export function beamStirrupLimits(input: {
  readonly grade: SeismicGrade
  readonly hMm: number
  readonly longitudinalDiameterMm: number
  readonly vExceedsConcrete: boolean
}): StirrupLimits {
  const { grade, hMm, longitudinalDiameterMm: d, vExceedsConcrete } = input
  if (!isSeismic(grade)) {
    const minDiameterMm = hMm > 800 ? 8 : 6
    const maxSpacingMm = hMm <= 300
      ? vExceedsConcrete ? 150 : 200
      : hMm <= 500
        ? vExceedsConcrete ? 200 : 300
        : hMm <= 800
          ? vExceedsConcrete ? 250 : 350
          : vExceedsConcrete ? 300 : 400
    return {
      minDiameterMm,
      maxSpacingMm,
      note: `GB 50010-2010 9.2.9：直径≥${minDiameterMm}mm，间距≤${maxSpacingMm}mm（${vExceedsConcrete ? 'V>0.7ftbh0' : 'V≤0.7ftbh0'}）`,
    }
  }
  const byGrade = (() => {
    switch (grade) {
      case '一级':
        return { minDiameterMm: 10, maxSpacingMm: Math.min(hMm / 4, 6 * d, 100), extra: '一级' }
      case '二级':
        return { minDiameterMm: 8, maxSpacingMm: Math.min(hMm / 4, 8 * d, 100), extra: '二级' }
      case '三级':
        return { minDiameterMm: 8, maxSpacingMm: Math.min(hMm / 4, 8 * d, 150), extra: '三级' }
      default:
        return { minDiameterMm: 8, maxSpacingMm: Math.min(hMm / 4, 8 * d, 150), extra: '四级' }
    }
  })()
  return {
    ...byGrade,
    note: `GB/T 50011-2010 6.3.3 表 6.3.3 / JGJ 3-2010 6.3.2-2（${byGrade.extra}，梁端加密区，首版按全跨从严）`,
  }
}

/* ─────────────────────── 柱：箍筋构造（直径/间距/体积配箍率） ─────────────────────── */

/**
 * 柱箍筋构造限值。
 *
 * 非抗震：GB 50010-2010 9.3.2-1/-2：直径 ≥ max(d/4, 6mm)，间距
 *   ≤ min(400mm, 截面短边, 15d)，d 为纵筋最小直径。
 * 抗震：GB/T 50011-2010 6.3.7-2 表 6.3.7-2 / JGJ 3-2010 6.4.3-2：
 *   一级 min(6d,100)、≥10mm；二级 min(8d,100)、≥8mm；
 *   三/四级 min(8d,150)、≥8/6mm（首版取 8mm，偏严）。
 * 首版按"柱端加密区"控制全高（更严），并另做体积配箍率判据。
 */
export function columnStirrupLimits(input: {
  readonly grade: SeismicGrade
  readonly shortSideMm: number
  readonly longitudinalDiameterMm: number
}): StirrupLimits {
  const { grade, shortSideMm, longitudinalDiameterMm: d } = input
  if (!isSeismic(grade)) {
    const minDiameterMm = Math.max(Math.ceil(d / 4), 6)
    const maxSpacingMm = Math.min(400, shortSideMm, 15 * d)
    return {
      minDiameterMm,
      maxSpacingMm,
      note: `GB 50010-2010 9.3.2：直径≥max(d/4,6)=${minDiameterMm}mm，间距≤min(400,短边,15d)=${Math.round(maxSpacingMm)}mm`,
    }
  }
  const byGrade = (() => {
    switch (grade) {
      case '一级':
        return { minDiameterMm: 10, maxSpacingMm: Math.min(6 * d, 100), extra: '一级' }
      case '二级':
        return { minDiameterMm: 8, maxSpacingMm: Math.min(8 * d, 100), extra: '二级' }
      case '三级':
        return { minDiameterMm: 8, maxSpacingMm: Math.min(8 * d, 150), extra: '三级' }
      default:
        return { minDiameterMm: 8, maxSpacingMm: Math.min(8 * d, 150), extra: '四级' }
    }
  })()
  return {
    ...byGrade,
    note: `GB/T 50011-2010 6.3.7-2 表 6.3.7-2 / JGJ 3-2010 6.4.3-2（${byGrade.extra}，柱端加密区，首版按全高从严）`,
  }
}

/**
 * 柱箍筋加密区最小体积配箍率（%）。
 *
 * GB/T 50011-2010 6.3.9-3：一级 ≥0.8%、二级 ≥0.6%、三、四级 ≥0.4%；
 * 同时应满足 ρv ≥ λv·fc/fyv（λv 按表 6.3.9 取，首版按轴压比与抗震等级
 * 取普通箍/复合箍的表格值）。首版没有箍筋形式输入，按**普通箍/复合箍**
 * 取值（比螺旋箍严），并取两者较大值。
 */
export function columnMinVolumeRatio(input: {
  readonly grade: SeismicGrade
  readonly axialRatio: number
  readonly fc: number
  readonly fyv: number
}): { readonly ratioPercent: number; readonly lambdaV: number; readonly note: string } {
  const { grade, axialRatio, fc, fyv } = input
  const floor = grade === '一级' ? 0.8 : grade === '二级' ? 0.6 : 0.4
  const lambdaV = columnLambdaV(grade, axialRatio)
  const fromLambda = (lambdaV * fc) / fyv * 100
  return {
    ratioPercent: Math.max(floor, fromLambda),
    lambdaV,
    note: `GB/T 50011-2010 6.3.9-3：ρv≥max(${floor}%, λv·fc/fyv)，λv=${lambdaV.toFixed(2)}（表 6.3.9 普通箍/复合箍）`,
  }
}

/** 表 6.3.9 的 λv（按轴压比线性内插；首版按普通箍/复合箍）。 */
function columnLambdaV(grade: SeismicGrade, axialRatio: number): number {
  const table = grade === '一级'
    ? [0.1, 0.11, 0.13, 0.15, 0.17, 0.2, 0.23]
    : grade === '二级'
      ? [0.08, 0.09, 0.11, 0.13, 0.15, 0.17, 0.19, 0.22, 0.24]
      : [0.06, 0.07, 0.09, 0.11, 0.13, 0.15, 0.17, 0.2, 0.22]
  const keys = grade === '一级'
    ? [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]
    : grade === '二级'
      ? [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.05]
      : [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.05]
  if (!Number.isFinite(axialRatio)) return table[table.length - 1] ?? 0.1
  if (axialRatio <= (keys[0] ?? 0)) return table[0] ?? 0.1
  for (let index = 1; index < keys.length; index++) {
    const upper = keys[index]
    const lower = keys[index - 1]
    if (upper === undefined || lower === undefined) continue
    if (axialRatio <= upper) {
      const low = table[index - 1] ?? 0
      const high = table[index] ?? low
      return low + ((high - low) * (axialRatio - lower)) / (upper - lower)
    }
  }
  return table[table.length - 1] ?? 0.1
}

/* ─────────────────────── 受剪截面限制条件 ─────────────────────── */

/**
 * 受弯构件受剪截面限制系数（GB 50010-2010 6.3.1）。
 *
 * 矩形截面 `hw = h0`：
 *  - `hw/b ≤ 4`：0.25；
 *  - `hw/b ≥ 6`：0.20；
 *  - 中间线性内插。
 * 返回 `Vmax = coefficient·βc·fc·b·h0`。
 */
export function shearSectionLimit(input: {
  readonly betaC: number
  readonly fc: number
  readonly b: number
  readonly h0: number
}): { readonly coefficient: number; readonly vMax: number; readonly hwRatio: number } {
  const { betaC, fc, b, h0 } = input
  const hwRatio = b > 0 ? h0 / b : Number.NaN
  const coefficient = hwRatio <= 4 ? 0.25 : hwRatio >= 6 ? 0.2 : 0.25 - ((hwRatio - 4) / 2) * 0.05
  return {
    coefficient,
    vMax: coefficient * betaC * fc * b * h0,
    hwRatio,
  }
}
