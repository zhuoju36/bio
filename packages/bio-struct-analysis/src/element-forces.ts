import type { CaseResult, ElementLocalEndForces } from './solver.ts'

/**
 * 端力包络（结果层）。
 *
 * ## 为什么在 `bio-struct-analysis`，而不是文档层或 `bio-struct-model`
 *
 * [ADR-0020](../../../docs/adr/0020-load-patterns.md) §九把包络明确划给**结果层**：
 * 文档只存输入（样式、工况、组合），包络是结果的再加工，由编排层在求解后算。
 * 因此它是纯函数 `(结果) => 包络`，输入就是求解结果 `CaseResult`——
 * 而 `CaseResult` 的契约住在本包，放在这里不会有第二份类型定义。
 *
 * `bio-struct-model` 是文档/几何模型包，不认识求解结果；把包络放过去会让它
 * 反向依赖求解结果契约。本包只依赖 `CaseResult`，方向是顺的。
 *
 * ## 它**不**做什么
 *
 * 包络只做"逐分量取最大/最小并记录来源"，不做任何截面控制判断：
 *  - 不判断哪个截面控制（那需要截面/规范信息，属验算插件）；
 *  - 不组"组合包络"（组合本身是文档输入，已经作为一个来源名参与）；
 *  - 不把 `max` 与 `min` 拼成"设计内力"（拉/压、正/负弯矩的取舍是验算规则）。
 *
 * ## 前置条件（不满足就显式失败，不静默降级）
 *
 *  - 每个来源都必须带 `localEndForces`。缺一个就把"没算"当成了"内力为零"，
 *    包络会看起来完整而实际偏低；因此整条失败，并说明缺的是哪个来源；
 *  - 各来源的单元 `elementIds` 与 CSR `offsets` 必须逐项相同（同一模型的各工况
 *    本来就该相同）。不一致说明输入不是同一份模型的解，按下标取最大/最小会张冠李戴。
 *
 * ## 分量与符号
 *
 * `index` 是**单元局部端力元组**的下标，含义见
 * {@link ElementLocalEndForces}（frame3d：`N = −local[0] = +local[6]`，
 * 端弯矩按局部坐标轴右手定则）。包络原样保留各分量的符号，
 * **不**在这里把轴力翻成拉正、也不对弯矩取绝对值——那是消费方（计算书/验算）的选择。
 */

/** 一个分量的包络：最大/最小值及各自的来源名。 */
export interface ElementForceEnvelopeComponent {
  /** 局部端力元组内的分量下标（从 0 起）。 */
  readonly index: number
  /** 该分量在所有来源中的最大值。 */
  readonly max: number
  /** 取到 `max` 的来源名（工况或组合名，原样取自结果键）。 */
  readonly maxFrom: string
  /** 该分量在所有来源中的最小值。 */
  readonly min: number
  /** 取到 `min` 的来源名（工况或组合名，原样取自结果键）。 */
  readonly minFrom: string
}

/** 一个单元的端力包络。 */
export interface ElementForceEnvelope {
  /** 单元 id（与 {@link CaseResult.localEndForces} 的切段对应）。 */
  readonly elementId: number
  /**
   * 每个分量的 max / min 及其来源。
   *
   * 顺序 = 该单元端力元组的自然顺序（frame3d 为 0–11）；
   * 两端单元的分量长度不同时各按自己长度给出（不同单元类型可以不同）。
   */
  readonly components: readonly ElementForceEnvelopeComponent[]
}

/**
 * 按分量求端力包络。
 *
 * 输入是"来源名 → 求解结果"的字典（通常包含各工况与各组合）；返回按
 * **首个来源的单元顺序**排列的逐单元包络。
 *
 * 空输入返回空数组；其余前置条件见文件头，不满足时抛 `Error`，
 * 消息里点明缺的是哪个来源、哪一项布局不一致。
 */
export function envelopeElementForces(
  cases: Readonly<Record<string, CaseResult>>,
): readonly ElementForceEnvelope[] {
  const entries = Object.entries(cases)
  if (entries.length === 0) return []

  // 1. 每个来源都必须带端力，且自身的 CSR 结构自洽。
  const tables: { readonly source: string; readonly endForces: ElementLocalEndForces }[] = []
  for (const [source, result] of entries) {
    const endForces = result.localEndForces
    if (endForces === undefined) {
      const omission = result.localEndForcesOmission
      throw new Error(
        `无法生成端力包络：来源「${source}」没有局部端力` +
          (omission === undefined ? '（求解器未返回）' : `（${omission.reason}）`) +
          '。包络只对"每个参与项都真的算出了端力"的结果集成立：' +
          '缺一项就整条不给——把缺端力的来源当成 0 参与，会让包络看起来完整、实际偏低。' +
          '请先用提供端力的求解器重算，或从包络输入里剔除缺端力的来源。',
      )
    }
    assertSelfConsistent(source, endForces)
    tables.push({ source, endForces })
  }

  // 2. 各来源的单元切段必须逐项一致。
  const reference = tables[0]
  if (reference === undefined) return []
  for (let i = 1; i < tables.length; i++) {
    const other = tables[i]
    if (other !== undefined) assertSameLayout(reference, other)
  }

  // 3. 逐单元、逐分量取 max / min，并记录来源名。
  const referenceEndForces = reference.endForces
  const elementCount = referenceEndForces.elementIds.length
  const envelopes: ElementForceEnvelope[] = []
  for (let elementIndex = 0; elementIndex < elementCount; elementIndex++) {
    // 布局自洽性已校验：offsets.length === elementCount + 1，两次下标都在界内。
    // `!` 只为把 noUncheckedIndexedAccess 下的 `number | undefined` 收窄。
    const start = referenceEndForces.offsets[elementIndex]!
    const end = referenceEndForces.offsets[elementIndex + 1]!
    const components: ElementForceEnvelopeComponent[] = []
    for (let index = 0; index < end - start; index++) {
      let max = Number.NEGATIVE_INFINITY
      let min = Number.POSITIVE_INFINITY
      let maxFrom = ''
      let minFrom = ''
      for (const { source, endForces } of tables) {
        // 各来源布局已逐项校验一致，同一 (start + index) 在所有来源里是同一个分量的值。
        const value = endForces.values[start + index]!
        // `>` / `<`（不是 `>=` / `<=`）：并列时保留**先出现**的来源，
        // 来源顺序取自结果键序，于是同样的输入总是给出同样的 maxFrom / minFrom。
        if (value > max) {
          max = value
          maxFrom = source
        }
        if (value < min) {
          min = value
          minFrom = source
        }
      }
      components.push({ index, max, maxFrom, min, minFrom })
    }
    envelopes.push({
      elementId: referenceEndForces.elementIds[elementIndex]!,
      components,
    })
  }
  return envelopes
}

/**
 * 单个来源的 CSR 自洽性。
 *
 * 求解器应当已经保证这些不变量；这里再查一遍，是因为包络的输入可能来自外部
 * 存储或第三方实现，而错位的 offsets 会静默读出**别的单元**的端力。
 */
function assertSelfConsistent(source: string, endForces: ElementLocalEndForces): void {
  const { values, offsets, elementIds } = endForces
  const elementCount = elementIds.length

  if (offsets.length !== elementCount + 1) {
    throw new Error(
      `无法生成端力包络：来源「${source}」的端力偏移长度 ${offsets.length} 与单元数 ` +
        `${elementCount} 不符（CSR 偏移长度必须是「单元数 + 1」）。`,
    )
  }
  if (offsets[0] !== 0) {
    throw new Error(
      `无法生成端力包络：来源「${source}」的端力偏移首元素为 ${String(offsets[0])}，应恒为 0。`,
    )
  }
  for (let i = 0; i < elementCount; i++) {
    // offsets.length === elementCount + 1 已确认，两次下标都在界内。
    const start = offsets[i]!
    const end = offsets[i + 1]!
    if (start > end) {
      throw new Error(
        `无法生成端力包络：来源「${source}」的端力偏移在单元 ${String(elementIds[i])} 处` +
          `不单调（${start} > ${end}）。`,
      )
    }
    if (end > values.length) {
      throw new Error(
        `无法生成端力包络：来源「${source}」的端力在单元 ${String(elementIds[i])} 处越界` +
          `（偏移 ${end} 超过端力数组长度 ${values.length}）。`,
      )
    }
  }
  if (offsets[elementCount] !== values.length) {
    throw new Error(
      `无法生成端力包络：来源「${source}」的端力数组长度 ${values.length} 与偏移末元素 ` +
        `${String(offsets[elementCount])} 不符：会有单元读不到端力或尾部多余数据。`,
    )
  }
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    if (value !== undefined && !Number.isFinite(value)) {
      throw new Error(
        `无法生成端力包络：来源「${source}」的端力含非有限值（values[${i}] = ${String(value)}）。` +
          '结果本身不可信时不给包络——跳过坏值再报一个"看起来正常"的最大值等于把坏结果洗白。',
      )
    }
  }
}

/** 两个来源的端力布局必须逐项相同。 */
function assertSameLayout(
  reference: { readonly source: string; readonly endForces: ElementLocalEndForces },
  other: { readonly source: string; readonly endForces: ElementLocalEndForces },
): void {
  const referenceIds = reference.endForces.elementIds
  const otherIds = other.endForces.elementIds
  const referenceOffsets = reference.endForces.offsets
  const otherOffsets = other.endForces.offsets

  const prefix =
    `无法生成端力包络：来源「${other.source}」与「${reference.source}」的单元布局不一致。` +
    '包络要求各来源的 elementIds 与 CSR 偏移逐项相同（同一模型的各工况本就如此）；' +
    '不一致说明它们不是同一份模型的解，按下标取最大/最小会张冠李戴。'

  if (otherIds.length !== referenceIds.length) {
    throw new Error(`${prefix}单元数 ${otherIds.length} ≠ ${referenceIds.length}。`)
  }
  if (otherOffsets.length !== referenceOffsets.length) {
    throw new Error(`${prefix}偏移数组长度 ${otherOffsets.length} ≠ ${referenceOffsets.length}。`)
  }
  for (let i = 0; i < referenceIds.length; i++) {
    // 两个数组长度已确认相同，下标都在界内。
    if (referenceIds[i] !== otherIds[i]) {
      throw new Error(
        `${prefix}第 ${i} 个单元 id ${String(otherIds[i])} ≠ ${String(referenceIds[i])}。`,
      )
    }
    if (referenceOffsets[i] !== otherOffsets[i]) {
      throw new Error(
        `${prefix}第 ${i} 个单元的开始偏移 ${String(otherOffsets[i])} ≠ ` +
          `${String(referenceOffsets[i])}。`,
      )
    }
    if (referenceOffsets[i + 1] !== otherOffsets[i + 1]) {
      throw new Error(
        `${prefix}第 ${i} 个单元的结束偏移 ${String(otherOffsets[i + 1])} ≠ ` +
          `${String(referenceOffsets[i + 1])}。`,
      )
    }
  }
}
