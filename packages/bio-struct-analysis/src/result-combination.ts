/**
 * 工况结果的**组合合成**（ADR-0024 §4）——纯函数，不依赖任何求解器。
 *
 * ## 为什么在契约包里
 *
 * 组合是**求解语义**（"算出来的数怎么叠加"），不是某个求解器的实现细节：
 *  - 换一个后端，`1.2·恒 + 1.4·风` 仍必须得到同一组数；
 *  - 编排层要在"所有分项工况都 finished"之后合成，它只能依赖本包；
 *  - 求解器内部的 `solve()`（跑全部工况的便捷入口）也要用同一份实现。
 *
 * 三处各写一遍必然分叉——而分叉的表现是"同一组合在两个入口下数字不同"，
 * 且不会报错。所以这里给出**唯一**实现。
 *
 * ## 哪些 kind 能合成
 *
 * | `kind` | 语义 | 能否在 `CaseResult` 上合成 |
 * |---|---|---|
 * | `linear-add` | `Σ fᵢ·Rᵢ` | ✅（叠加原理成立） |
 * | `absolute-add` | `Σ \|fᵢ·Rᵢ\|` | ✅（逐分量绝对值相加） |
 * | `envelope` | 逐分量取 `\|fᵢ·Rᵢ\|` 最大的那个值（保留符号） | ✅（**单支**包络，见下） |
 * | `srss` | `√Σ Rᵢ²` | ❌ 只对模态 / 反应谱结果有意义；`CaseResult` 不是频域量 |
 *
 * ⚠️ `envelope` 的**单支投影**：`CaseResult` 的每个分量只有一个数，放不下
 * "最大值 / 最小值"两支。这里给的是"绝对值最大、保留符号"的那一支（主导值）。
 * 需要完整 ± 包络的调用方必须自行按工况逐支取 min/max——本函数不会把一个
 * 单支值伪装成完整包络：字段名就是 `envelope` 的这个语义，JSDoc 也写在这里。
 *
 * ## 缺字段不按 0 处理
 *
 * 来源工况没有 `mass` / `springForces` / `localEndForces` 时**不补 0**：
 * "求解器没导出"与"数值为零"是两件事，按 0 叠加会把"没算"写成"内力为零"。
 *
 * ## 端位移（`elementEndDisplacements`）
 *
 * 只有**模型确实有端部释放**时求解器才下发它（无释放时节点位移就是端位移）。
 * 因此组合也遵守同一条省略规则：
 *
 *  - 所有来源都**没有**该字段 → 组合也不给（无释放模型不引入 12×单元数的数据）；
 *  - 所有来源都有 → 按组合系数线性合成（端位移是位移的线性函数，叠加原理成立；
 *    `absolute-add` / `envelope` 与其它量用同一套 `combineField` 口径）；
 *  - 部分来源有、部分没有 → **显式失败**：同一模型各工况必须一致地下发/省略，
 *    缺一份说明这些结果不是同一次求解，按 0 补会把"没算"画成"铰端不转动"。
 *
 * CSR 结构（`elementIds` / `offsets` / `bases` / `types`）必须逐项一致，
 * 检查与端力共用 {@link assertSameCsrLayout}。
 */

import type { DocumentLoadCombination } from './document.ts'
import type {
  CaseResult,
  ElementEndDisplacements,
  ElementEndForceBasis,
} from './solver.ts'

/**
 * 按组合的 `kind` 合成一组**已完成工况**的结果。
 *
 * 调用方必须保证 `results` 里每个被引用的工况都有结果——引用未完成工况是
 * 编排层的判断（`could-not-start` / `combination-skipped`），不是本函数的职责：
 * 静默跳过一项会让组合少算，看起来却完全正常。
 *
 * @throws 质量 / 端力布局 / 端位移布局或端位移来源在来源之间不一致时
 *         （说明结果不是同一模型的同一次求解）。
 */
export function combineCaseResults(
  combination: Pick<DocumentLoadCombination, 'name' | 'kind' | 'factors'>,
  results: Readonly<Record<string, CaseResult>>,
): CaseResult {
  const entries = Object.entries(combination.factors)
  if (entries.length === 0) {
    throw new Error(
      `组合「${combination.name}」没有任何分项（factors 为空）：空组合没有可合成的量。`,
    )
  }
  const missing = entries.map(([caseName]) => caseName).filter((name) => results[name] === undefined)
  if (missing.length > 0) {
    throw new Error(
      `组合「${combination.name}」引用了未求解的工况：${missing.map((name) => `「${name}」`).join('、')}。` +
        '组合只允许引用已完成的工况；请先求解这些工况，或从组合里移除它们。',
    )
  }

  let displacements: Float64Array | undefined
  let reactions: Float64Array | undefined
  let massReference: { readonly caseName: string; readonly values: Float64Array } | undefined
  const massMissingCases: string[] = []
  let springForces: Float64Array | undefined
  let springForcesMissing = false
  let endForceValues: Float64Array | undefined
  let endForceOffsets: Uint32Array | undefined
  let endForceElementIds: Uint32Array | undefined
  let endForceBases: readonly ElementEndForceBasis[] | undefined
  let endForceTypes: readonly string[] | undefined
  const endForceMissingCases: string[] = []
  let endDisplacementValues: Float64Array | undefined
  let endDisplacementOffsets: Uint32Array | undefined
  let endDisplacementElementIds: Uint32Array | undefined
  let endDisplacementBases: readonly ElementEndForceBasis[] | undefined
  let endDisplacementTypes: readonly string[] | undefined
  const endDisplacementMissingCases: string[] = []

  for (const [caseName, factor] of entries) {
    const source = results[caseName]
    if (source === undefined) {
      throw new Error(
        `组合「${combination.name}」引用了未求解的工况 ${caseName}。`,
      )
    }
    displacements = combineField(combination.kind, displacements, source.displacements, factor)
    reactions = combineField(combination.kind, reactions, source.reactions, factor)
    // 质量是模型固有属性，与组合系数无关：只保留首个来源作基准，其余逐位核对。
    if (source.mass === undefined) {
      massMissingCases.push(caseName)
    } else if (massReference === undefined) {
      massReference = { caseName, values: source.mass.slice() }
    } else {
      assertSameMass(combination.name, caseName, massReference, source.mass)
    }
    // 弹簧反力同样是位移的线性函数（springForces = k·u），按同一 kind 合成。
    if (source.springForces === undefined) springForcesMissing = true
    else springForces = combineField(combination.kind, springForces, source.springForces, factor)

    // 端位移：只有有释放的模型才下发。缺的来源先记下来，循环结束后：
    // 全部缺 = 无释放模型（组合也不给）；部分缺 = 结果不是同一次求解 → 显式失败。
    const sourceEndDisplacements = source.elementEndDisplacements
    if (sourceEndDisplacements === undefined) {
      endDisplacementMissingCases.push(caseName)
    } else if (
      endDisplacementValues === undefined ||
      endDisplacementOffsets === undefined ||
      endDisplacementElementIds === undefined ||
      endDisplacementBases === undefined ||
      endDisplacementTypes === undefined
    ) {
      endDisplacementOffsets = sourceEndDisplacements.offsets
      endDisplacementElementIds = sourceEndDisplacements.elementIds
      // 与端力同一取舍：布局/口径只取决于模型与单元类型，各工况必然相同；
      // 从首个来源原样带出，后续来源由 assertSameCsrLayout 逐项核对。
      endDisplacementBases = sourceEndDisplacements.bases
      endDisplacementTypes = sourceEndDisplacements.types
      endDisplacementValues = combineField(
        combination.kind,
        undefined,
        sourceEndDisplacements.values,
        factor,
      )
    } else {
      assertSameCsrLayout(
        combination.name,
        caseName,
        '端位移',
        {
          offsets: endDisplacementOffsets,
          elementIds: endDisplacementElementIds,
          values: endDisplacementValues,
          bases: endDisplacementBases,
          types: endDisplacementTypes,
        },
        sourceEndDisplacements,
      )
      endDisplacementValues = combineField(
        combination.kind,
        endDisplacementValues,
        sourceEndDisplacements.values,
        factor,
      )
    }

    const sourceEndForces = source.localEndForces
    if (sourceEndForces === undefined) {
      endForceMissingCases.push(caseName)
      continue
    }
    if (
      endForceValues === undefined ||
      endForceOffsets === undefined ||
      endForceElementIds === undefined ||
      endForceBases === undefined ||
      endForceTypes === undefined
    ) {
      endForceOffsets = sourceEndForces.offsets
      endForceElementIds = sourceEndForces.elementIds
      // 口径/类型只取决于模型与单元类型，各工况必然相同；从首个来源原样带出，
      // 后续来源由 assertSameCsrLayout 逐项核对。
      endForceBases = sourceEndForces.bases
      endForceTypes = sourceEndForces.types
      endForceValues = combineField(
        combination.kind,
        undefined,
        sourceEndForces.values,
        factor,
      )
      continue
    }
    assertSameCsrLayout(
      combination.name,
      caseName,
      '端力',
      {
        offsets: endForceOffsets,
        elementIds: endForceElementIds,
        values: endForceValues,
        bases: endForceBases,
        types: endForceTypes,
      },
      sourceEndForces,
    )
    endForceValues = combineField(
      combination.kind,
      endForceValues,
      sourceEndForces.values,
      factor,
    )
  }

  if (massReference !== undefined && massMissingCases.length > 0) {
    throw new Error(
      `组合「${combination.name}」的质量来源不一致：工况「` +
        `${massMissingCases.join('」「')}」没有 mass，而「${massReference.caseName}」有。` +
        '质量是模型固有属性，同一模型的各工况必须一致地导出（要么都有、要么都没有）；' +
        '不会拿有值的那一份凑成组合质量，也不会补 0。',
    )
  }

  // 端位移的"部分缺"：同一模型的各工况必须一致地下发/省略。部分缺说明这些结果
  // 不是同一次求解（或求解器中途换了版本），按 0 补会把"没算"画成"铰端不转动"。
  if (
    endDisplacementMissingCases.length > 0 &&
    endDisplacementMissingCases.length < entries.length
  ) {
    throw new Error(
      `组合「${combination.name}」的端位移来源不一致：工况「` +
        `${endDisplacementMissingCases.join('」「')}」没有端位移，而其它来源有。` +
        '端位移只在模型有端部释放时下发；同一模型的各工况必须一致地导出' +
        '（要么都有、要么都没有）。不会拿部分来源凑成组合端位移，也不会把缺的按 0 补——' +
        '那会把"没算"画成"铰端不转动"。请用同一求解器重算这些工况。',
    )
  }

  const result: CaseResult = {}
  if (displacements !== undefined) Object.assign(result, { displacements })
  if (reactions !== undefined) Object.assign(result, { reactions })
  if (massReference !== undefined) Object.assign(result, { mass: massReference.values })
  // 任一来源缺弹簧反力就不给组合的：部分真实 + 部分为零比缺省更危险。
  if (springForces !== undefined && !springForcesMissing) {
    Object.assign(result, { springForces })
  }

  if (endForceMissingCases.length > 0) {
    Object.assign(result, {
      localEndForcesOmission: {
        reason:
          `组合「${combination.name}」的端力被整条跳过：工况「` +
          `${endForceMissingCases.join('」「')}」没有端力（求解器未返回）。` +
          '缺端力不能按 0 参与合成——那会把"没算"写成"内力为零"。' +
          '请用提供端力的求解器重算这些工况，或只单独查看有端力的工况结果。',
        sourceCases: endForceMissingCases,
      },
    })
  } else if (
    endForceValues !== undefined &&
    endForceOffsets !== undefined &&
    endForceElementIds !== undefined &&
    endForceBases !== undefined &&
    endForceTypes !== undefined
  ) {
    Object.assign(result, {
      localEndForces: {
        values: endForceValues,
        offsets: endForceOffsets,
        elementIds: endForceElementIds,
        bases: endForceBases,
        types: endForceTypes,
      },
    })
  }

  // 端位移：全部来源都没有（= 无释放模型）时字段不出现；全部都有时按系数合成。
  if (
    endDisplacementMissingCases.length === 0 &&
    endDisplacementValues !== undefined &&
    endDisplacementOffsets !== undefined &&
    endDisplacementElementIds !== undefined &&
    endDisplacementBases !== undefined &&
    endDisplacementTypes !== undefined
  ) {
    const elementEndDisplacements: ElementEndDisplacements = {
      values: endDisplacementValues,
      offsets: endDisplacementOffsets,
      elementIds: endDisplacementElementIds,
      bases: endDisplacementBases,
      types: endDisplacementTypes,
    }
    Object.assign(result, { elementEndDisplacements })
  }

  return result
}

/**
 * 按组合种类合成一个分量数组。
 *
 * - `linear-add`：`tᵢ + f·sᵢ`；
 * - `absolute-add`：`tᵢ + |f·sᵢ|`（首项也是 `|f·sᵢ|`）；
 * - `envelope`：逐分量取 `|f·sᵢ|` 更大的那个值（**保留符号**，见文件头）。
 */
function combineField(
  kind: DocumentLoadCombination['kind'],
  target: Float64Array | undefined,
  source: Float64Array | undefined,
  factor: number,
): Float64Array | undefined {
  if (source === undefined) return target
  if (kind === 'srss') {
    throw new Error(
      'srss 组合不能按 CaseResult 合成：它只对模态 / 反应谱结果有意义（√ΣR² 是频域量的组合）。' +
        '请改用 linear-add / absolute-add / envelope，或只对模态 / 反应谱结果做 SRSS。',
    )
  }
  if (target === undefined) {
    const first = new Float64Array(source.length)
    for (let i = 0; i < source.length; i++) {
      const value = source[i]! * factor
      first[i] = kind === 'absolute-add' ? Math.abs(value) : value
    }
    return first
  }
  const result = new Float64Array(target.length)
  for (let i = 0; i < target.length; i++) {
    const previous = target[i]!
    const contribution = source[i]! * factor
    if (kind === 'linear-add') result[i] = previous + contribution
    else if (kind === 'absolute-add') result[i] = previous + Math.abs(contribution)
    else {
      // envelope：保留符号地取绝对值更大的值（单支投影，见文件头）。
      result[i] = Math.abs(contribution) > Math.abs(previous) ? contribution : previous
    }
  }
  return result
}

/**
 * 组合里各来源质量的一致性检查（**逐位**，不按系数、不带容差）。
 *
 * 质量是模型的固有属性（材料密度 × 体积），与施加了哪些荷载、组合系数是多少
 * 都无关：同一模型的所有工况必须给出逐分量相同的集中质量。不一致只可能来自
 * "这些结果不是同一模型的同一次求解"。
 *
 * 逐位比较的两点说明：
 *  - `+0` / `−0` 用 `===` 视为相等：质量分量为 0 时符号没有物理含义；
 *  - 两侧同为 `NaN` 视为"一致"：同一份坏结果不该在这里被误报成"来源不同"。
 */
function assertSameMass(
  combinationName: string,
  caseName: string,
  reference: { readonly caseName: string; readonly values: Float64Array },
  other: Float64Array,
): void {
  const hint =
    `组合「${combinationName}」里的工况「${caseName}」与「${reference.caseName}」的质量不一致：` +
    '同一模型不同工况的质量必须逐位相同（质量是模型固有属性，不随荷载或组合系数变化）。' +
    '组合结果不会挑一个来源的质量凑合，也不会按组合系数叠加质量。'

  if (other.length !== reference.values.length) {
    throw new Error(`${hint}长度 ${other.length} ≠ ${reference.values.length}。`)
  }
  for (let i = 0; i < reference.values.length; i++) {
    const a = reference.values[i]
    const b = other[i]
    if (a === b || (a !== a && b !== b)) continue
    throw new Error(`${hint}首个不一致的分量 ${i}：${String(b)} ≠ ${String(a)}。`)
  }
}

/** 端力 / 端位移表共有的 CSR 结构。 */
interface CsrLayoutLike {
  readonly offsets: Uint32Array
  readonly elementIds: Uint32Array
  readonly values: Float64Array
  readonly bases: readonly ElementEndForceBasis[]
  readonly types: readonly string[]
}

/**
 * 同一模型各工况的端力 / 端位移**布局**必须逐项一致。
 *
 * 两者共用同一套 CSR（`elementIds` / `offsets`）与逐段口径（`bases` / `types`），
 * 按下标相加前必须确认它们指向同一批单元、同一批切段。不一致只可能来自
 * "结果不是同一份模型"（替身 / 外部拼装 / 求解器中途换了版本）——此时按下标
 * 累加会把不同单元的数值加到同一个位置上，而且不报任何错。宁可显式失败。
 */
function assertSameCsrLayout(
  combinationName: string,
  caseName: string,
  label: '端力' | '端位移',
  reference: CsrLayoutLike,
  other: CsrLayoutLike,
): void {
  const layoutHint =
    `组合「${combinationName}」里的工况「${caseName}」与首个参与合成的工况${label}布局不一致。` +
    `同一模型各工况必须给出逐项相同的单元 id、CSR 偏移、${label}口径与单元类型。`

  if (other.elementIds.length !== reference.elementIds.length) {
    throw new Error(
      `${layoutHint}单元数 ${other.elementIds.length} ≠ ${reference.elementIds.length}。`,
    )
  }
  if (other.offsets.length !== reference.offsets.length) {
    throw new Error(
      `${layoutHint}偏移数组长度 ${other.offsets.length} ≠ ${reference.offsets.length}。`,
    )
  }
  for (let i = 0; i < reference.elementIds.length; i++) {
    if (reference.elementIds[i] !== other.elementIds[i]) {
      throw new Error(
        `${layoutHint}第 ${i} 个单元 id ${String(other.elementIds[i])} ≠ ` +
          `${String(reference.elementIds[i])}。`,
      )
    }
    if (reference.offsets[i] !== other.offsets[i]) {
      throw new Error(
        `${layoutHint}第 ${i} 个单元的开始偏移 ${String(other.offsets[i])} ≠ ` +
          `${String(reference.offsets[i])}。`,
      )
    }
    if (reference.offsets[i + 1] !== other.offsets[i + 1]) {
      throw new Error(
        `${layoutHint}第 ${i} 个单元的结束偏移 ${String(other.offsets[i + 1])} ≠ ` +
          `${String(reference.offsets[i + 1])}。`,
      )
    }
    if (reference.bases[i] !== other.bases[i]) {
      throw new Error(
        `${layoutHint}第 ${i} 个单元的${label}口径 ${String(other.bases[i])} ≠ ` +
          `${String(reference.bases[i])}。`,
      )
    }
    if (reference.types[i] !== other.types[i]) {
      throw new Error(
        `${layoutHint}第 ${i} 个单元的类型 ${String(other.types[i])} ≠ ` +
          `${String(reference.types[i])}。`,
      )
    }
  }
}
