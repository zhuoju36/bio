/**
 * 配筋建议（首版**可选输出**）：由所需面积推荐根数/直径/间距。
 *
 * 建议不是规范计算的一部分——规范只要求"所需面积不小于计算值、且满足构造"。
 * 这里做两件事：
 *  1. 给用户一个能直接抄进施工图的候选（梁：单层 n 根；柱：周边 n 根）；
 *  2. 用同一套净间距/间距规则复核候选是否放得下，放不下就**明说**，
 *     不返回一个假装能布下的方案。
 *
 * 所有尺寸输入/输出为 mm；面积 mm²；Asv/s 为 mm²/mm（数值上与 mm²/m 相同）。
 * 首版不做双层配筋、并筋、弯起钢筋、复合箍详细分肢。
 */

import type { BarRecommendation, StirrupRecommendation } from './types.ts'

/** 可选纵筋直径（mm）。 */
export const BAR_DIAMETERS = [12, 14, 16, 18, 20, 22, 25, 28, 32] as const

/** 可选箍筋直径（mm）。 */
export const STIRRUP_DIAMETERS = [6, 8, 10, 12, 14] as const

/** 假定箍筋直径（用于纵筋净间距估算；与实际建议无关）。 */
const ASSUMED_STIRRUP_MM = 8

function barAreaMm2(count: number, diameterMm: number): number {
  return count * Math.PI * diameterMm * diameterMm * 0.25
}

/**
 * 梁纵筋建议：单层 n 根，净间距按 GB 50010-2010 9.2.1-3 的较严一侧
 * （上部 max(30, 1.5d)）控制。
 */
function recommendBeamBars(input: {
  readonly asRequiredMm2: number
  readonly bMm: number
  readonly coverMm: number
}): BarRecommendation | null {
  const { asRequiredMm2, bMm, coverMm } = input
  let best: BarRecommendation | null = null
  for (const diameter of BAR_DIAMETERS) {
    for (let count = 2; count <= 10; count++) {
      const area = barAreaMm2(count, diameter)
      if (area < asRequiredMm2) continue
      const clearSpacing = (bMm - 2 * (coverMm + ASSUMED_STIRRUP_MM) - count * diameter) / (count - 1)
      const requiredClear = Math.max(30, 1.5 * diameter)
      if (clearSpacing < requiredClear) continue
      const candidate: BarRecommendation = {
        count,
        diameterMm: diameter,
        areaMm2: area,
        clearSpacingMm: clearSpacing,
        note:
          `单层 ${count}Φ${diameter}（${area.toFixed(0)} mm² ≥ 计算 ${asRequiredMm2.toFixed(0)} mm²）；` +
          `净间距 ${clearSpacing.toFixed(0)} mm ≥ ${requiredClear.toFixed(0)} mm（GB 50010-2010 9.2.1-3 较严侧）`,
      }
      if (best === null || area < best.areaMm2) best = candidate
      break
    }
  }
  return best
}

/**
 * 柱纵筋建议：周边均匀布置，根数取 4 的倍数；净间距按 GB 50010-2010
 * 9.3.1-2（≥50mm，且不宜大于 300mm）控制，并检查长边一侧是否放得下。
 */
function recommendColumnBars(input: {
  readonly asRequiredMm2: number
  readonly bMm: number
  readonly hMm: number
  readonly coverMm: number
}): BarRecommendation | null {
  const { asRequiredMm2, bMm, hMm, coverMm } = input
  const longSide = Math.max(bMm, hMm)
  let best: BarRecommendation | null = null
  for (const diameter of BAR_DIAMETERS) {
    for (let count = 4; count <= 24; count += 4) {
      const area = barAreaMm2(count, diameter)
      if (area < asRequiredMm2) continue
      const perSide = count / 4 + 1
      const clearSpacing = (longSide - 2 * (coverMm + ASSUMED_STIRRUP_MM) - perSide * diameter) / (perSide - 1)
      if (clearSpacing < 50 || clearSpacing > 300) continue
      const candidate: BarRecommendation = {
        count,
        diameterMm: diameter,
        areaMm2: area,
        clearSpacingMm: clearSpacing,
        note:
          `周边 ${count}Φ${diameter}（${area.toFixed(0)} mm² ≥ 计算 ${asRequiredMm2.toFixed(0)} mm²）；` +
          `长边一侧净间距 ${clearSpacing.toFixed(0)} mm（GB 50010-2010 9.3.1-2：≥50mm 且不宜大于 300mm）`,
      }
      if (best === null || area < best.areaMm2) best = candidate
      break
    }
  }
  return best
}

/** 纵筋建议入口。 */
export function recommendLongitudinalBars(input: {
  readonly role: 'beam' | 'column'
  readonly asRequiredMm2: number
  readonly bMm: number
  readonly hMm: number
  readonly coverMm: number
}): BarRecommendation | null {
  if (!(input.asRequiredMm2 >= 0) || !(input.bMm > 0) || !(input.hMm > 0)) return null
  if (input.asRequiredMm2 === 0) return null
  return input.role === 'beam'
    ? recommendBeamBars({
        asRequiredMm2: input.asRequiredMm2,
        bMm: input.bMm,
        coverMm: input.coverMm,
      })
    : recommendColumnBars({
        asRequiredMm2: input.asRequiredMm2,
        bMm: input.bMm,
        hMm: input.hMm,
        coverMm: input.coverMm,
      })
}

/**
 * 箍筋建议：在给定直径/肢数/最大间距下，取满足 Asv/s 的最大间距
 * （向下取 5mm），并保证 ≥50mm。
 */
export function recommendStirrups(input: {
  readonly asvPerSRequired: number
  readonly bMm: number
  readonly maxSpacingMm: number
  readonly minDiameterMm: number
  readonly role: 'beam' | 'column'
}): StirrupRecommendation | null {
  const { asvPerSRequired, bMm, maxSpacingMm, minDiameterMm, role } = input
  if (!(asvPerSRequired >= 0) || !(maxSpacingMm > 0)) return null
  // 梁默认 2 肢；柱宽大于 400mm 时按 4 肢估算（复合箍的简化）。
  const legs = role === 'beam' ? 2 : bMm > 400 ? 4 : 2
  const candidates: StirrupRecommendation[] = []
  for (const diameter of STIRRUP_DIAMETERS) {
    if (diameter < minDiameterMm) continue
    const legArea = legs * Math.PI * diameter * diameter * 0.25
    if (!(legArea > 0)) continue
    // 输入 Asv/s 是 m²/m；换算成 mm²/mm 才能与 legArea(mm²) 相除得到 mm 间距。
    const requiredMm2PerMm = asvPerSRequired * 1000
    const theoretical = requiredMm2PerMm > 0 ? legArea / requiredMm2PerMm : maxSpacingMm
    if (!Number.isFinite(theoretical) || theoretical <= 0) continue
    const spacing = Math.min(maxSpacingMm, Math.floor(theoretical / 5) * 5)
    if (spacing < 50) continue
    const asvPerS = legArea / spacing / 1000 // mm²/mm → m²/m
    if (asvPerS + 1e-12 < asvPerSRequired) continue
    const candidate: StirrupRecommendation = {
      diameterMm: diameter,
      legs,
      spacingMm: spacing,
      asvPerS,
      note:
        `${legs}肢Φ${diameter}@${spacing}（Asv/s=${(asvPerS * 1e6).toFixed(0)} mm²/m ≥ 计算 ` +
        `${(asvPerSRequired * 1e6).toFixed(0)} mm²/m）；构造最大间距 ${maxSpacingMm.toFixed(0)} mm`,
    }
    candidates.push(candidate)
    break
  }
  if (candidates.length === 0) return null
  candidates.sort((left, right) => left.asvPerS - right.asvPerS)
  return candidates[0] ?? null
}
