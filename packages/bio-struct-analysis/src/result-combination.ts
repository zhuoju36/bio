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
import {
  COMBINATION_RESPONSE_SPECTRUM_RULES,
  isCombinationResponseSpectrumRule,
  type CombinationResponseSpectrumRule,
} from './document.ts'
import { responseSpectrumRuleIssues } from './combination-response-spectrum-rule.ts'
import type {
  CaseResult,
  ElementEndDisplacements,
  ElementEndForceBasis,
  ElementLocalEndForces,
  EnvelopeCaseResult,
  EnvelopeOmission,
  SpectrumAmplitude,
  SpectrumOutcome,
} from './solver.ts'

/**
 * 只读取对象**自身的**、非 undefined 的键：用户工况名可以是 `constructor` /
 * `toString` / `__proto__` 等，直接 `record[name]` 会从原型链取到函数/对象。
 * 同时把 `{ E: undefined }` 当成缺项，避免后续对 undefined 取字段崩溃。
 */
function ownEntry<T>(record: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(record, name) ? record[name] : undefined
}

/**
 * 静力组合可以按需合成的字段。
 *
 * 顺序与 {@link CaseResult} 的字段说明保持一致；`fields` 省略时全部合成。
 * `localEndForcesOmission` 是 `localEndForces` 的诊断标记，不是独立可选字段：
 * 请求了端力但来源缺端力时，它随缺省结果一起返回。
 */
export const COMBINATION_RESULT_FIELDS = [
  'displacements',
  'reactions',
  'springForces',
  'mass',
  'localEndForces',
  'elementEndDisplacements',
] as const

export type CombinationResultField = (typeof COMBINATION_RESULT_FIELDS)[number]

const COMBINATION_RESULT_FIELD_SET: ReadonlySet<string> = new Set(COMBINATION_RESULT_FIELDS)

/**
 * 校验并规范化组合字段选择。
 *
 * - `undefined` = 不裁剪，保持既有调用/响应完全不变；
 * - 给定时必须是非空字符串数组，未知字段显式失败，重复项只保留一次。
 *
 * 被 REST、工作台和纯函数共用，保证"字段名合法"只有一处判定。
 */
export function normalizeCombinationResultFields(
  fields: unknown,
): readonly CombinationResultField[] | undefined {
  if (fields === undefined) return undefined
  if (!Array.isArray(fields)) {
    throw new Error(
      `组合结果字段选择必须是字符串数组（实际 ${JSON.stringify(fields)}）；` +
        '省略该参数表示返回全部字段。',
    )
  }
  if (fields.length === 0) {
    throw new Error('组合结果字段选择不能为空数组；省略该参数表示返回全部字段。')
  }
  const selected: CombinationResultField[] = []
  const seen = new Set<string>()
  for (const [index, raw] of fields.entries()) {
    if (typeof raw !== 'string' || !COMBINATION_RESULT_FIELD_SET.has(raw)) {
      throw new Error(
        `组合结果字段选择第 ${index + 1} 项 ${JSON.stringify(raw)} 不合法；` +
          `可用字段：${COMBINATION_RESULT_FIELDS.join('、')}。`,
      )
    }
    if (seen.has(raw)) continue
    seen.add(raw)
    selected.push(raw as CombinationResultField)
  }
  return selected
}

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
  combination: Pick<
    DocumentLoadCombination,
    'name' | 'kind' | 'factors' | 'responseSpectrumRule'
  >,
  results: Readonly<Record<string, CaseResult>>,
  fields?: readonly CombinationResultField[],
): CaseResult {
  const requestedFields = normalizeCombinationResultFields(fields)
  const requested = requestedFields === undefined ? undefined : new Set(requestedFields)
  const wants = (field: CombinationResultField): boolean =>
    requested === undefined || requested.has(field)

  // responseSpectrumRule 只定义在含 RSA 的 linear-add 组合上；静力组合若带着
  // 它走到这里（绕过文档校验），显式拒绝而不是静默忽略。
  if (combination.responseSpectrumRule !== undefined) {
    throw new Error(
      `组合「${combination.name}」声明了 responseSpectrumRule=${String(combination.responseSpectrumRule)}，` +
        '但这里没有反应谱来源：该规则只用于含 RSA 的 linear-add 组合（min = S ± R）；' +
        '纯静力组合请删除该字段。',
    )
  }
  const entries = Object.entries(combination.factors)
  if (entries.length === 0) {
    throw new Error(
      `组合「${combination.name}」没有任何分项（factors 为空）：空组合没有可合成的量。`,
    )
  }
  const missing = entries
    .map(([caseName]) => caseName)
    .filter((name) => ownEntry(results, name) === undefined)
  if (missing.length > 0) {
    throw new Error(
      `组合「${combination.name}」引用了未求解的工况：${missing.map((name) => `「${name}」`).join('、')}。` +
        '组合只允许引用已完成的工况；请先求解这些工况，或从组合里移除它们。',
    )
  }
  // srss 是频域量的组合，不能作用于 CaseResult。字段裁剪时也不能因为恰好没请求
  // 数值字段就漏掉这项判定：不合法性不随调用方要哪些字段而改变。
  if (combination.kind === 'srss') {
    throw new Error(
      'srss 组合不能按 CaseResult 合成：它只对模态 / 反应谱结果有意义（√ΣR² 是频域量的组合）。' +
        '请改用 linear-add / absolute-add / envelope，或只对模态 / 反应谱结果做 SRSS。',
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
    const source = ownEntry(results, caseName)
    if (source === undefined) {
      throw new Error(
        `组合「${combination.name}」引用了未求解的工况 ${caseName}。`,
      )
    }
    if (wants('displacements')) {
      displacements = combineField(combination.kind, displacements, source.displacements, factor)
    }
    if (wants('reactions')) {
      reactions = combineField(combination.kind, reactions, source.reactions, factor)
    }
    // 质量是模型固有属性，与组合系数无关：只保留首个来源作基准，其余逐位核对。
    // 不请求 mass 时连一致性也不扫描：字段裁剪要把"要不要这个量"的判定
    // 一直带到校验层，不能只裁输出。
    if (wants('mass')) {
      if (source.mass === undefined) {
        massMissingCases.push(caseName)
      } else if (massReference === undefined) {
        massReference = { caseName, values: source.mass.slice() }
      } else {
        assertSameMass(combination.name, caseName, massReference, source.mass)
      }
    }
    // 弹簧反力同样是位移的线性函数（springForces = k·u），按同一 kind 合成。
    if (wants('springForces')) {
      if (source.springForces === undefined) springForcesMissing = true
      else springForces = combineField(combination.kind, springForces, source.springForces, factor)
    }

    // 端位移：只有有释放的模型才下发。缺的来源先记下来，循环结束后：
    // 全部缺 = 无释放模型（组合也不给）；部分缺 = 结果不是同一次求解 → 显式失败。
    if (wants('elementEndDisplacements')) {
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
    }

    if (wants('localEndForces')) {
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
      const raw = source[i]! * factor
      const value = kind === 'absolute-add' ? Math.abs(raw) : raw
      first[i] = value === 0 ? 0 : value
    }
    return first
  }
  if (source.length !== target.length) {
    throw new Error(
      `组合字段长度不一致（${source.length} ≠ ${target.length}）：` +
        '不同工况的结果维度不同，不能按分量叠加（请确认结果来自同一份模型）。',
    )
  }
  // 就地累加：target 是上面首次分配的本组合私有数组，后续来源只读源数组。
  // 逐元素循环的顺序不变（浮点加法顺序不变，数值逐位一致），但每条组合的
  // 每个字段从 "每个来源分配一个新数组" 降为一次分配。真正的 SIMD/批处理
  // 需要内核侧（WASM SIMD / Rust / GPU）实现。
  for (let i = 0; i < target.length; i++) {
    const previous = target[i]!
    const contribution = source[i]! * factor
    let next: number
    if (kind === 'linear-add') next = previous + contribution
    else if (kind === 'absolute-add') next = previous + Math.abs(contribution)
    else {
      // envelope：保留符号地取绝对值更大的值（单支投影，见文件头）。
      next = Math.abs(contribution) > Math.abs(previous) ? contribution : previous
    }
    target[i] = next === 0 ? 0 : next
  }
  return target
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

/* ─────────────────── ADR-0075：含 RSA 的 linear-add 包络 ─────────────────── */

/** 运行时判别：这个组合结果是否是含 RSA 来源的双值包络。 */
export function isEnvelopeCaseResult(value: unknown): value is EnvelopeCaseResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { readonly kind?: unknown }).kind === 'envelope'
  )
}

/** 含 RSA 的 `linear-add` 包络计算需要的两类来源。 */
export interface ResponseSpectrumCombinationSources {
  /** 非 RSA 来源的静力类结果（只取其中静态结果；缺失由调用方负责）。 */
  readonly staticResults: Readonly<Record<string, CaseResult>>
  /** RSA 来源的反应谱结果。 */
  readonly spectra: Readonly<Record<string, SpectrumOutcome>>
}

/** 包络逐分量 tie-break：绝对值相等时取 `max`（确定性约定）；-0 归一为 0。 */
function envelopeGoverning(min: number, max: number): number {
  const normalizedMin = Object.is(min, -0) ? 0 : min
  const normalizedMax = Object.is(max, -0) ? 0 : max
  return Math.abs(normalizedMin) > Math.abs(normalizedMax) ? normalizedMin : normalizedMax
}

/**
 * 由静态线性叠加 `S` 与 RSA 幅值半径 `R` 生成三分支。
 *
 * `staticValues === undefined` 仅用于 RSA-only 组合（此时 `S` 对该分量为 0）；
 * 非 RSA 来源有缺字段时调用方应先省略整量，不能把这里当成"零"。
 */
function envelopeTriple(
  staticValues: Float64Array | undefined,
  radius: Float64Array,
): { readonly min: Float64Array; readonly max: Float64Array; readonly governing: Float64Array } {
  if (staticValues !== undefined && staticValues.length !== radius.length) {
    throw new Error(
      `S 长度 ${staticValues.length} 与 RSA 幅值半径长度 ${radius.length} 不一致：` +
        '无法逐分量形成包络。',
    )
  }
  const count = radius.length
  const min = new Float64Array(count)
  const max = new Float64Array(count)
  const governing = new Float64Array(count)
  for (let index = 0; index < count; index++) {
    const base = staticValues?.[index] ?? 0
    const magnitude = radius[index] ?? 0
    const low = base - magnitude
    const high = base + magnitude
    const normalizedLow = Object.is(low, -0) ? 0 : low
    const normalizedHigh = Object.is(high, -0) ? 0 : high
    min[index] = normalizedLow
    max[index] = normalizedHigh
    governing[index] = envelopeGoverning(normalizedLow, normalizedHigh)
  }
  return { min, max, governing }
}

/** 组合级 RSA 幅值半径的合成规则；缺省与旧结果一致 = L1 幅值和。 */
function responseSpectrumRuleOf(
  combination: Pick<DocumentLoadCombination, 'name' | 'kind' | 'factors' | 'responseSpectrumRule'>,
): CombinationResponseSpectrumRule | undefined {
  const raw: unknown = combination.responseSpectrumRule
  if (raw === undefined) return undefined
  if (!isCombinationResponseSpectrumRule(raw)) {
    throw new Error(
      `组合「${combination.name}」的 responseSpectrumRule=${String(raw)} 不被本程序识别；` +
        `可用值：${COMBINATION_RESPONSE_SPECTRUM_RULES.join(' / ')}（省略 = linear-sum-abs）。`,
    )
  }
  return raw
}

/** 从 byDirection / directionalFactors 数组里取合法方向编号（去重前的原值）。 */
function responseSpectrumDirectionList(entries: unknown): readonly number[] {
  if (!Array.isArray(entries)) return []
  return entries
    .map((entry) =>
      typeof entry === 'object' && entry !== null
        ? (entry as { readonly dir?: unknown }).dir
        : undefined,
    )
    .filter((dir): dir is 0 | 1 | 2 => dir === 0 || dir === 1 || dir === 2)
}

/**
 * 严格读取一个 RSA 结果的方向信息：`byDirection` 与 `directionalFactors`
 * 是同一份方向表的两个回写，**都应存在且一致**。
 *
 * - 两者都缺失 / 都为空 → 返回空数组（调用方对需要方向的规则会报
 *   direction-unknown 并要求重算旧结果）；
 * - 只有一个存在 → 用那一个（兼容只回写了一份的旧结果）；
 * - 两个都在但不一致（含 `byDirection` 不完整）→ **显式失败**，不静默取
 *   其中一个：方向表决定 0.85 的 A/B 配对，猜错会把双向地震算成单方向。
 */
function responseSpectrumOutcomeDirections(
  spectrum: SpectrumOutcome,
  combinationName: string,
  sourceName: string,
): readonly number[] {
  const byDirection = responseSpectrumDirectionList(spectrum.byDirection)
  const directionalFactors = responseSpectrumDirectionList(spectrum.directionalFactors)
  const unique = (values: readonly number[]): readonly number[] =>
    [...new Set(values)].sort((left, right) => left - right)
  const bySet = unique(byDirection)
  const factorSet = unique(directionalFactors)
  if (bySet.length === 0 && factorSet.length === 0) return []
  if (bySet.length === 0) return factorSet
  if (factorSet.length === 0) return bySet
  const consistent =
    bySet.length === factorSet.length &&
    bySet.every((dir, index) => dir === factorSet[index])
  if (!consistent) {
    const label = (values: readonly number[]): string =>
      values.length === 0 ? '（空）' : values.map((dir) => ['X', 'Y', 'Z'][dir] ?? String(dir)).join('、')
    throw new Error(
      `组合「${combinationName}」的 RSA 来源「${sourceName}」结果方向信息不一致：` +
        `byDirection=${label(bySet)}，directionalFactors=${label(factorSet)}。` +
        '方向表决定 srss / srss-0.85 的来源配对；不一致（含 byDirection 不完整）时无法安全合成。' +
        '请重新求解该 RSA 工况以生成一致的 byDirection / directionalFactors，再使用该组合。',
    )
  }
  return bySet
}

interface ResponseSpectrumRadiusEntry {
  readonly name: string
  readonly factor: number
  readonly directions: readonly number[]
}

/**
 * 逐量（位移 / 反力 / 端力）累计 RSA 来源的幅值贡献，再按组合级规则合成半径。
 *
 * 三套量共用同一个累加器与同一套规则，避免"位移按 SRSS、反力按 L1"这类
 * 静默分叉；缺项由调用方在覆盖不完整时整量省略，本类只在数据齐全时合成。
 */
class ResponseSpectrumRadiusAccumulator {
  readonly #rule: CombinationResponseSpectrumRule
  readonly #combinationName: string
  readonly #entries: readonly ResponseSpectrumRadiusEntry[]
  readonly #contributions = new Map<string, Float64Array>()
  #size: number | undefined

  constructor(
    rule: CombinationResponseSpectrumRule,
    combinationName: string,
    entries: readonly ResponseSpectrumRadiusEntry[],
  ) {
    this.#rule = rule
    this.#combinationName = combinationName
    this.#entries = entries
  }

  /** 已收到的最长 / 首份幅值长度；`undefined` = 还没有任何可用来源。 */
  get size(): number | undefined {
    return this.#size
  }

  add(name: string, values: Float64Array, label: string): void {
    const entry = this.#entries.find((candidate) => candidate.name === name)
    if (entry === undefined) {
      throw new Error(
        `组合「${this.#combinationName}」的 RSA 来源「${name}」不在组合分项清单里：内部状态不一致。`,
      )
    }
    if (this.#size === undefined) {
      this.#size = values.length
    } else if (values.length !== this.#size) {
      throw new Error(
        `反应谱工况「${name}」的${label}长度 ${values.length} 与其它 RSA 来源的 ` +
          `${this.#size} 不一致：无法按分量合成。`,
      )
    }
    const scale = Math.abs(entry.factor)
    const contribution = new Float64Array(values.length)
    for (let index = 0; index < values.length; index++) {
      contribution[index] = scale * (values[index] ?? 0)
    }
    this.#contributions.set(name, contribution)
  }

  /**
   * 按规则把各来源的 `|f_i|·a_i` 合成半径。
   *
   * `linear-sum-abs` 与旧实现同一累加顺序（逐来源 `+`），保证缺省组合数值
   * 逐位不变；`srss` 对平方和开方；`srss-0.85` 按规范取两式较大者。
   */
  finalize(): Float64Array {
    if (this.#size === undefined) {
      throw new Error(
        `组合「${this.#combinationName}」没有可用的 RSA 幅值：无法合成半径。`,
      )
    }
    const size = this.#size
    if (this.#rule === 'srss-0.85') {
      const axis = (dir: 0 | 1): ResponseSpectrumRadiusEntry | undefined =>
        this.#entries.find(
          (entry) => entry.directions.length === 1 && entry.directions[0] === dir,
        )
      const xEntry = axis(0)
      const yEntry = axis(1)
      const xContribution = xEntry === undefined ? undefined : this.#contributions.get(xEntry.name)
      const yContribution = yEntry === undefined ? undefined : this.#contributions.get(yEntry.name)
      if (xEntry === undefined || yEntry === undefined || xContribution === undefined || yContribution === undefined) {
        throw new Error(
          `组合「${this.#combinationName}」使用 srss-0.85，但缺少可用的 X / Y 单方向 RSA 来源：` +
            '无法形成双向 0.85 SRSS；请检查该规则的来源方向并要求恰好两个水平方向。',
        )
      }
      const radius = new Float64Array(size)
      for (let index = 0; index < size; index++) {
        const a = xContribution[index] ?? 0
        const b = yContribution[index] ?? 0
        const first = Math.sqrt(a * a + (0.85 * b) * (0.85 * b))
        const second = Math.sqrt(b * b + (0.85 * a) * (0.85 * a))
        radius[index] = Math.max(first, second)
      }
      return radius
    }
    if (this.#rule === 'srss') {
      const radius = new Float64Array(size)
      for (const entry of this.#entries) {
        const contribution = this.#contributions.get(entry.name)
        if (contribution === undefined) {
          throw new Error(
            `组合「${this.#combinationName}」的 RSA 来源「${entry.name}」缺少幅值：` +
              '无法按 srss 合成半径。',
          )
        }
        for (let index = 0; index < size; index++) {
          const value = contribution[index] ?? 0
          radius[index] = (radius[index] ?? 0) + value * value
        }
      }
      for (let index = 0; index < size; index++) {
        radius[index] = Math.sqrt(radius[index] ?? 0)
      }
      return radius
    }
    const radius = new Float64Array(size)
    for (const entry of this.#entries) {
      const contribution = this.#contributions.get(entry.name)
      if (contribution === undefined) {
        throw new Error(
          `组合「${this.#combinationName}」的 RSA 来源「${entry.name}」缺少幅值：` +
            '无法按线性幅值和合成半径。',
        )
      }
      for (let index = 0; index < size; index++) {
        radius[index] = (radius[index] ?? 0) + (contribution[index] ?? 0)
      }
    }
    return radius
  }
}

/** 追加一条包络缺项（同一 quantity/reason/source 只保留一份）。 */
function pushEnvelopeOmission(
  target: EnvelopeOmission[],
  omission: EnvelopeOmission,
): void {
  const exists = target.some(
    (existing) =>
      existing.quantity === omission.quantity &&
      existing.reason === omission.reason &&
      existing.source === omission.source,
  )
  if (!exists) target.push(omission)
}

/** RSA 幅值向量必须是有限非负值（方向系数已强制非负）。 */
function assertAmplitudeVector(
  values: Float64Array,
  label: string,
): void {
  for (let index = 0; index < values.length; index++) {
    const value = values[index]
    if (value === undefined || !Number.isFinite(value) || value < 0) {
      throw new Error(
        `${label} 的第 ${index} 个分量 ${String(value)} 非法：反应谱幅值必须是有限非负数；` +
          '不会把非正幅值当成可叠加的区间端点。',
      )
    }
  }
}

/**
 * 把含 RSA 的 `linear-add` 组合合成为逐分量 `min/max/governing` 包络。
 *
 * 公式（ADR-0075 决策 2；B-09 起按 `responseSpectrumRule` 选择半径规则）：
 *  - `S`：所有非 RSA 来源按 `linear-add` 的静力线性组合；
 *  - `R`：缺省 / `linear-sum-abs` = `Σ |factor_i| · M_i`（L1 幅值和）；
 *    `srss` = `√Σ (|factor_i| · M_i)²`（要求每个 RSA 来源单方向）；
 *    `srss-0.85` = 双向 0.85 SRSS（恰好两个来源，一个 X、一个 Y）；
 *  - `min = S − R`，`max = S + R`；RSA-only 时 `S = 0`，即 `−R / +R`；
 *  - `governing` 逐分量取 `|min|` 与 `|max|` 的较大者，相等取 `max`。
 *
 * 位移 / 反力幅值 / 端力幅值三套共用同一个半径累加器与同一条规则。只允许
 * `linear-add`；其它 kind 显式失败。缺逐模力/反力（或静态来源缺相应字段）时，
 * 该响应量整量省略并写入 `omissions`，不按 0 补。
 */
export function combineCaseResultsWithResponseSpectrum(
  combination: Pick<
    DocumentLoadCombination,
    'name' | 'kind' | 'factors' | 'responseSpectrumRule'
  >,
  sources: ResponseSpectrumCombinationSources,
  fields?: readonly CombinationResultField[],
): EnvelopeCaseResult {
  const requestedFields = normalizeCombinationResultFields(fields)
  const requested = requestedFields === undefined ? undefined : new Set(requestedFields)
  const wants = (field: CombinationResultField): boolean =>
    requested === undefined || requested.has(field)

  if (combination.kind !== 'linear-add') {
    throw new Error(
      `组合「${combination.name}」的 kind=${String(combination.kind)}：` +
        'ADR-0075 当前只允许 RSA 参与 linear-add 组合；' +
        'absolute-add / envelope / srss 引用 RSA 的语义尚未定义，显式拒绝。',
    )
  }
  const factors = Object.entries(combination.factors)
  if (factors.length === 0) {
    throw new Error(
      `组合「${combination.name}」没有任何分项（factors 为空）：空组合没有可合成的量。`,
    )
  }

  const staticEntries: [string, number][] = []
  const spectrumEntries: [string, number][] = []
  const sourceKinds: { readonly name: string; readonly factor: number; readonly kind: 'static' | 'response-spectrum' }[] = []
  for (const [name, factor] of factors) {
    if (!Number.isFinite(factor)) {
      throw new Error(
        `组合「${combination.name}」对工况「${name}」的系数 ${String(factor)} 非法：必须是有限数。`,
      )
    }
    const staticSource = ownEntry(sources.staticResults, name)
    const spectrumSource = ownEntry(sources.spectra, name)
    const hasStatic = staticSource !== undefined
    const hasSpectrum = spectrumSource !== undefined
    if (hasStatic && hasSpectrum) {
      throw new Error(
        `组合「${combination.name}」的工况「${name}」同时出现在静力来源与反应谱来源里：` +
          '无法判断按哪一类结果合成。',
      )
    }
    if (!hasStatic && !hasSpectrum) {
      throw new Error(
        `组合「${combination.name}」引用了没有结果的工况「${name}」：` +
          '组合只允许引用已完成工况；请先求解或移除该项。',
      )
    }
    if (hasSpectrum) {
      spectrumEntries.push([name, factor])
      sourceKinds.push({ name, factor, kind: 'response-spectrum' })
    } else {
      staticEntries.push([name, factor])
      sourceKinds.push({ name, factor, kind: 'static' })
    }
  }
  if (spectrumEntries.length === 0) {
    throw new Error(
      `组合「${combination.name}」没有反应谱来源：本函数只用于含 RSA 的 linear-add 包络组合。`,
    )
  }
  // 组合级合成规则：缺省 = L1 幅值和（旧行为）。显式规则在文档校验已把关，
  // 这里再判一次，避免绕过校验器的调用把 srss / 0.85 静默当成 L1。
  const declaredRule = responseSpectrumRuleOf(combination)
  const radiusEntries: ResponseSpectrumRadiusEntry[] = spectrumEntries.map(
    ([name, factor]) => ({
      name,
      factor,
      // 方向元数据两份都在但不一致时必须显式失败（结果不可信）；两者都缺失
      // 时返回空数组，缺省 L1 组合照旧继续算，需要方向的规则再由共享校验报
      // direction-unknown 并提示重算。
      directions: responseSpectrumOutcomeDirections(sources.spectra[name]!, combination.name, name),
    }),
  )
  const ruleIssues = responseSpectrumRuleIssues(
    combination.name,
    combination.kind,
    declaredRule,
    radiusEntries.map((entry) => ({
      name: entry.name,
      factor: entry.factor,
      directions: entry.directions,
    })),
  )
  if (ruleIssues.length > 0) {
    throw new Error(ruleIssues.map((issue) => issue.message).join('\n'))
  }
  const responseSpectrumRule: CombinationResponseSpectrumRule =
    declaredRule ?? 'linear-sum-abs'

  /* ── S：非 RSA 来源的线性叠加 ── */
  let staticCombined: CaseResult | undefined
  if (staticEntries.length > 0) {
    staticCombined = combineCaseResults(
      {
        name: combination.name,
        kind: 'linear-add',
        factors: Object.fromEntries(staticEntries),
      },
      sources.staticResults,
      requestedFields,
    )
  }

  const omissions: EnvelopeOmission[] = []
  for (const [name] of spectrumEntries) {
    const spectrum = sources.spectra[name]!
    const amplitude = spectrum.amplitude as SpectrumAmplitude | undefined
    if (amplitude === undefined) {
      for (const quantity of ['end-forces', 'reactions'] as const) {
        // 未请求的量不产生包络，也不该把它的缺项塞进这次响应的 omissions。
        if (quantity === 'end-forces' && !wants('localEndForces')) continue
        if (quantity === 'reactions' && !wants('reactions')) continue
        pushEnvelopeOmission(omissions, {
          quantity,
          source: name,
          reason:
            `反应谱工况「${name}」的结果缺少正幅值${quantity === 'end-forces' ? '端力' : '反力'}字段` +
            '（旧版本结果或内核未提供）；请重新求解以生成完整结果，不按 0 补。',
        })
      }
      continue
    }
    for (const omission of amplitude.omissions) {
      if (omission.quantity === 'end-forces' && !wants('localEndForces')) continue
      if (omission.quantity === 'reactions' && !wants('reactions')) continue
      pushEnvelopeOmission(omissions, {
        quantity: omission.quantity,
        source: name,
        reason: `反应谱工况「${name}」：${omission.reason}`,
      })
    }
  }

  /* ── 位移幅值 R ── */
  let displacementRadius: Float64Array | undefined
  if (wants('displacements')) {
    const displacementAccumulator = new ResponseSpectrumRadiusAccumulator(
      responseSpectrumRule,
      combination.name,
      radiusEntries,
    )
    for (const [name] of spectrumEntries) {
      const spectrum = sources.spectra[name]!
      const values = spectrum.combined
      if (values === undefined) {
        throw new Error(
          `反应谱工况「${name}」缺少 combined 位移幅值：无法形成位移包络。`,
        )
      }
      assertAmplitudeVector(values, `反应谱工况「${name}」的 combined 位移幅值`)
      displacementAccumulator.add(name, values, ' combined 位移幅值')
    }
    if (displacementAccumulator.size !== undefined) {
      displacementRadius = displacementAccumulator.finalize()
    }
  }

  const staticMissing = (field: 'displacements' | 'reactions' | 'localEndForces'): string[] =>
    staticEntries
      .filter(([name]) => ownEntry(sources.staticResults, name)?.[field] === undefined)
      .map(([name]) => name)

  /* ── 位移包络 ── */
  let minDisplacements: Float64Array | undefined
  let maxDisplacements: Float64Array | undefined
  let governingDisplacements: Float64Array | undefined
  if (wants('displacements') && displacementRadius !== undefined) {
    const missingStaticDisplacements = staticMissing('displacements')
    for (const name of missingStaticDisplacements) {
      pushEnvelopeOmission(omissions, {
        quantity: 'displacements',
        source: name,
        reason:
          `非 RSA 来源工况「${name}」没有位移结果（displacements 缺省）：` +
          '无法形成 S ± R 位移包络；不把缺失当 0。',
      })
    }
    if (staticEntries.length === 0 || missingStaticDisplacements.length === 0) {
      const staticDisplacements =
        staticEntries.length === 0 ? undefined : staticCombined?.displacements
      if (staticEntries.length === 0 || staticDisplacements !== undefined) {
        const triple = envelopeTriple(staticDisplacements, displacementRadius)
        minDisplacements = triple.min
        maxDisplacements = triple.max
        governingDisplacements = triple.governing
      } else {
        pushEnvelopeOmission(omissions, {
          quantity: 'displacements',
          reason:
            '非 RSA 来源的线性组合没有位移结果：无法形成 S ± R 位移包络；不把缺失当 0。',
        })
      }
    }
  }

  /* ── 反力包络 ── */
  let minReactions: Float64Array | undefined
  let maxReactions: Float64Array | undefined
  let governingReactions: Float64Array | undefined
  if (wants('reactions')) {
    let reactionRadius: Float64Array | undefined
    let rsaReactionCoverage = true
    const reactionAccumulator = new ResponseSpectrumRadiusAccumulator(
      responseSpectrumRule,
      combination.name,
      radiusEntries,
    )
    for (const [name] of spectrumEntries) {
      const amplitude = sources.spectra[name]!.amplitude as SpectrumAmplitude | undefined
      if (amplitude === undefined) {
        rsaReactionCoverage = false
        continue
      }
      const hasReactionOmission = amplitude.omissions.some(
        (omission) => omission.quantity === 'reactions',
      )
      const incomplete = (amplitude.omittedReactionDofs?.length ?? 0) > 0
      if (amplitude.reactions === undefined || hasReactionOmission || incomplete) {
        rsaReactionCoverage = false
        if (amplitude.reactions === undefined && !hasReactionOmission) {
          pushEnvelopeOmission(omissions, {
            quantity: 'reactions',
            source: name,
            reason:
              `反应谱工况「${name}」没有正幅值反力结果：无法形成 S ± R 反力包络；不按 0 补。`,
          })
        }
        if (incomplete && !hasReactionOmission) {
          pushEnvelopeOmission(omissions, {
            quantity: 'reactions',
            source: name,
            reason:
              `反应谱工况「${name}」存在未纳入的支座反力自由度（如弹簧支座）：` +
              '反力覆盖不完整，反力包络整量省略；不把省略的分量当 0。',
          })
        }
        continue
      }
      assertAmplitudeVector(
        amplitude.reactions,
        `反应谱工况「${name}」的正幅值反力`,
      )
      reactionAccumulator.add(name, amplitude.reactions, '反力幅值')
    }
    if (reactionAccumulator.size !== undefined && rsaReactionCoverage) {
      reactionRadius = reactionAccumulator.finalize()
      const missingStaticReactions = staticMissing('reactions')
      for (const name of missingStaticReactions) {
        pushEnvelopeOmission(omissions, {
          quantity: 'reactions',
          source: name,
          reason:
            `非 RSA 来源工况「${name}」没有支座反力结果（reactions 缺省）：` +
            '无法形成 S ± R 反力包络；不把缺失当 0。',
        })
      }
      if (staticEntries.length === 0 || missingStaticReactions.length === 0) {
        const staticReactions =
          staticEntries.length === 0 ? undefined : staticCombined?.reactions
        if (staticEntries.length === 0 || staticReactions !== undefined) {
          const triple = envelopeTriple(staticReactions, reactionRadius)
          minReactions = triple.min
          maxReactions = triple.max
          governingReactions = triple.governing
        } else {
          pushEnvelopeOmission(omissions, {
            quantity: 'reactions',
            reason:
              '非 RSA 来源的线性组合没有支座反力结果：无法形成 S ± R 反力包络；不把缺失当 0。',
          })
        }
      }
    } else if (reactionAccumulator.size !== undefined && !rsaReactionCoverage) {
      pushEnvelopeOmission(omissions, {
        quantity: 'reactions',
        reason:
          '至少一个 RSA 来源的反力覆盖不完整：反力包络整量省略，不按 0 补。',
      })
    }
  }

  /* ── 端力包络 ── */
  let minEndForces: ElementLocalEndForces | undefined
  let maxEndForces: ElementLocalEndForces | undefined
  let governingEndForces: ElementLocalEndForces | undefined
  if (wants('localEndForces')) {
    let endForceRadius: Float64Array | undefined
    let endForceReference: ElementLocalEndForces | undefined
    let rsaEndForceCoverage = true
    const endForceAccumulator = new ResponseSpectrumRadiusAccumulator(
      responseSpectrumRule,
      combination.name,
      radiusEntries,
    )
    for (const [name] of spectrumEntries) {
      const amplitude = sources.spectra[name]!.amplitude as SpectrumAmplitude | undefined
      if (amplitude === undefined) {
        rsaEndForceCoverage = false
        continue
      }
      const hasEndForceOmission = amplitude.omissions.some(
        (omission) => omission.quantity === 'end-forces',
      )
      if (amplitude.endForces === undefined || hasEndForceOmission) {
        rsaEndForceCoverage = false
        if (amplitude.endForces === undefined && !hasEndForceOmission) {
          pushEnvelopeOmission(omissions, {
            quantity: 'end-forces',
            source: name,
            reason:
              `反应谱工况「${name}」没有正幅值端力结果：无法形成 S ± R 端力包络；` +
              '不按 0 补或伪造力包络。',
          })
        }
        continue
      }
      assertAmplitudeVector(
        amplitude.endForces.values,
        `反应谱工况「${name}」的正幅值端力`,
      )
      if (endForceReference === undefined) {
        endForceReference = amplitude.endForces
      } else {
        assertSameCsrLayout(
          combination.name,
          name,
          '端力',
          endForceReference,
          amplitude.endForces,
        )
        if (amplitude.endForces.values.length !== endForceReference.values.length) {
          throw new Error(
            `组合「${combination.name}」里的工况「${name}」与首个 RSA 来源的端力幅值长度不一致：` +
              '无法逐分量叠加。',
          )
        }
      }
      endForceAccumulator.add(name, amplitude.endForces.values, '端力幅值')
    }

    if (endForceAccumulator.size !== undefined && rsaEndForceCoverage) {
      endForceRadius = endForceAccumulator.finalize()
      const missingStaticEndForces = staticMissing('localEndForces')
      for (const name of missingStaticEndForces) {
        pushEnvelopeOmission(omissions, {
          quantity: 'end-forces',
          source: name,
          reason:
            `非 RSA 来源工况「${name}」没有端力结果（localEndForces 缺省）：` +
            '无法形成 S ± R 端力包络；不把缺失当 0。',
        })
      }
      let staticEndForces: ElementLocalEndForces | undefined
      if (staticEntries.length === 0) {
        staticEndForces = undefined
      } else if (missingStaticEndForces.length === 0) {
        staticEndForces = staticCombined?.localEndForces
      }
      const canCombine =
        staticEntries.length === 0
          ? true
          : missingStaticEndForces.length === 0 && staticEndForces !== undefined
      if (!canCombine && missingStaticEndForces.length === 0 && staticEntries.length > 0) {
        pushEnvelopeOmission(omissions, {
          quantity: 'end-forces',
          reason:
            '非 RSA 来源的线性组合没有端力结果：无法形成 S ± R 端力包络；不把缺失当 0。',
        })
      }
      if (canCombine && endForceReference !== undefined && endForceRadius !== undefined) {
        if (staticEndForces !== undefined) {
          assertSameCsrLayout(
            combination.name,
            '非 RSA 线性组合',
            '端力',
            staticEndForces,
            endForceReference,
          )
          if (staticEndForces.values.length !== endForceReference.values.length) {
            throw new Error(
              `组合「${combination.name}」的静态端力与 RSA 端力幅值长度不一致：无法逐分量形成包络。`,
            )
          }
        }
        const triple = envelopeTriple(staticEndForces?.values, endForceRadius)
        const reference = endForceReference
        const make = (values: Float64Array): ElementLocalEndForces => ({
          values,
          offsets: reference.offsets,
          elementIds: reference.elementIds,
          bases: reference.bases,
          types: reference.types,
        })
        minEndForces = make(triple.min)
        maxEndForces = make(triple.max)
        governingEndForces = make(triple.governing)
      }
    } else if (endForceAccumulator.size !== undefined && !rsaEndForceCoverage) {
      pushEnvelopeOmission(omissions, {
        quantity: 'end-forces',
        reason:
          '至少一个 RSA 来源的端力覆盖不完整：端力包络整量省略，不按 0 补或伪造。',
      })
    }
  }

  const makeBranch = (
    displacements: Float64Array | undefined,
    reactions: Float64Array | undefined,
    endForces: ElementLocalEndForces | undefined,
  ): CaseResult => ({
    ...(wants('displacements') && displacements !== undefined ? { displacements } : {}),
    ...(wants('reactions') && reactions !== undefined ? { reactions } : {}),
    ...(wants('localEndForces') && endForces !== undefined ? { localEndForces: endForces } : {}),
  })

  return {
    kind: 'envelope',
    min: makeBranch(minDisplacements, minReactions, minEndForces),
    max: makeBranch(maxDisplacements, maxReactions, maxEndForces),
    governing: makeBranch(governingDisplacements, governingReactions, governingEndForces),
    sources: sourceKinds,
    omissions,
  }
}
