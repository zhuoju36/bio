/**
 * 组合是否「含地震作用」的自动识别。
 *
 * γRE 只在**地震组合**里乘（GB/T 50011-2010 5.4.2 / GB 55002-2021 4.0.5）。
 * 文档的组合只存 `factors: 工况名 → 系数`，没有 `isSeismic` 布尔字段；
 * 本模块从**工况/荷载样式**反推，并把依据写进结果，避免"看起来折减了、
 * 实际没有"或反过来。
 *
 * 识别规则（任一成立即视为含地震）：
 *
 *  1. 组合引用的工况类型是 `response-spectrum`（反应谱本身就是地震作用）；
 *  2. 工况类型是 `time-history` 且带地面运动（`spec.groundMotion` /
 *     `spec.groundMotionFunction`）——只带结点力时程的不算地震；
 *  3. 工况引用的荷载样式 `kind === 'seismic'`（等效地震力 / 底部剪力法）。
 *
 * 规则 3 是**保守**的：`kind: 'seismic'` 只说明这组荷载是抗震分析用的，
 * 并不保证它一定来自地震；但把非地震误判成地震只会让 γRE 折减生效
 * （D/C 变小，偏不安全）。所以本插件在结果 `inputs` 里保留依据，并在
 * 报告「限制」里写明：如果用户的 `seismic` 样式不是地震作用，应把样式
 * kind 改掉或关闭首选项「考虑抗震调整」。这是首版可解释的取舍，不是静默猜测。
 */

import type { DocumentLoadCombination, ProjectDocumentV7 } from '@building-in-one/bio-struct-analysis'

/** 识别结果。 */
export interface SeismicDetection {
  readonly hasSeismic: boolean
  /** 依据（人读；写进结果 inputs / 报告）。 */
  readonly basis: readonly string[]
}

/** 识别一个组合是否含地震作用。 */
export function detectSeismicCombination(
  document: Pick<ProjectDocumentV7, 'loadCombinations' | 'loadCases' | 'patterns'>,
  combinationName: string,
): SeismicDetection {
  const combination: DocumentLoadCombination | undefined = document.loadCombinations.find(
    (candidate) => candidate.name === combinationName,
  )
  if (combination === undefined) {
    return {
      hasSeismic: false,
      basis: [`组合 ${JSON.stringify(combinationName)} 不在文档里，无法判定是否含地震作用`],
    }
  }
  const basis: string[] = []
  for (const caseName of Object.keys(combination.factors)) {
    const loadCase = document.loadCases.find((candidate) => candidate.name === caseName)
    if (loadCase === undefined) continue
    if (loadCase.type === 'response-spectrum') {
      basis.push(`工况 ${caseName} 是反应谱工况`)
      continue
    }
    if (loadCase.type === 'time-history') {
      const spec = loadCase.spec
      if (spec.groundMotion !== undefined || spec.groundMotionFunction !== undefined) {
        basis.push(`工况 ${caseName} 是带地面运动的时程工况`)
        continue
      }
    }
    for (const reference of loadCase.loads ?? []) {
      const pattern = document.patterns.find((candidate) => candidate.name === reference.pattern)
      if (pattern?.kind === 'seismic') {
        basis.push(`工况 ${caseName} 引用了 seismic 荷载样式 ${pattern.name}`)
      }
    }
  }
  return { hasSeismic: basis.length > 0, basis }
}
