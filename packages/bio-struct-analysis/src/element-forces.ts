import { localBasisEndForces } from './solver.ts'
import type { CaseResult, ElementLocalEndForces } from './solver.ts'

/** 能做局部 12 元组解释的框架单元类型（线性 / 集中塑性铰 / 共旋梁柱同为局部 12 元组）。 */
export const FRAME3D_LOCAL_ELEMENT_TYPES = [
  'frame3d',
  'frame3d-plastic',
  'frame3d-corotational',
] as const

const FRAME3D_LOCAL_ELEMENT_TYPE_SET: ReadonlySet<string> = new Set(FRAME3D_LOCAL_ELEMENT_TYPES)

/** 单元类型是否采用 frame3d 局部 12 元组端力语义（含变形后局部系的共旋梁柱）。 */
export function isFrame3dLocalElementType(type: string): boolean {
  return FRAME3D_LOCAL_ELEMENT_TYPE_SET.has(type)
}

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
 *  - 每个来源都必须有可做**局部元组解释**的端力（经 {@link localBasisEndForces}
 *    从 `localEndForces` / `globalEndForces` 取）。缺一个就把"没算"当成了
 *    "内力为零"，包络会看起来完整而实际偏低；因此整条失败，并说明缺的是哪个来源；
 *  - 各来源过滤后的单元 `elementIds`、CSR `offsets`、`bases`、`types` 必须逐项相同
 *    （同一模型的各工况本来就该相同）。不一致说明输入不是同一份模型的解，
 *    按下标取最大/最小会张冠李戴；
 *  - `bases` / `types` 长度必须等于 `elementIds` 长度、取值合法；错位说明口径
 *    标记本身不可信，整表失败（不是"跳过"能兜住的）。
 *
 * ## 只包络"局部、frame3d / frame3d-plastic / frame3d-corotational"的单元（其余**跳过并列出原因**）
 *
 * 端力表是**逐单元带口径**的（见 {@link ElementLocalEndForces}）：线性梁 + 板
 * 混合时，`frame3d` 段是局部 12 元组，`shell4` 段是**全局** 24 元组。包络按
 * 分量下标取 max/min，只有在"同一套局部元组下标含义"下才有意义。
 *
 * 因此这里**逐单元只对 `bases[i] === 'local' && types[i] ∈ {frame3d, frame3d-plastic, frame3d-corotational}`
 * 出包络**，其余单元跳过，并在返回值的 `skipped` 里给出 `{ elementId, reason }`。
 * 集中塑性铰与共旋梁柱的端力均为局部 12 元组（共旋为变形后局部系），来源是
 * `CaseResult.globalEndForces`——统一入口已经按 `bases[i] === 'local'` 取出，
 * 不能因为"在非线性字段里"就当成全局分量丢掉。
 *
 * **为什么选"跳过"而不是"整表拒绝"**：梁板混合是常态（楼板 + 梁 + 柱），
 * 整表拒绝会让包络在这种模型上直接不可用；而"跳过 + 明示原因"既保住了能算的部分，
 * 又不会把不同口径的分量硬凑成一条包络。畸形输入（CSR 错位、`bases/types`
 * 长度与 `elementIds` 不一致）仍然**整表抛错**——那不是口径不同，而是表本身不可信。
 *
 * ## 分量与符号
 *
 * `index` 是**frame3d 局部端力元组**的下标，含义见
 * {@link ElementLocalEndForces}（`N = −local[0] = +local[6]`，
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
   * 顺序 = 该单元端力元组的自然顺序（frame3d 局部 12 元组为 0–11）。
   * 只有 `basis === 'local' && type === 'frame3d'` 的单元会出现在这里，
   * 所以固定是 12 个分量。
   */
  readonly components: readonly ElementForceEnvelopeComponent[]
}

/** 一个因口径/类型不适用而被跳过的单元。 */
export interface ElementForceEnvelopeSkip {
  /** 单元 id。 */
  readonly elementId: number
  /** 可读原因：口径是什么、类型是什么、为什么不能进局部包络。 */
  readonly reason: string
}

/**
 * 端力包络的结果：能包络的单元 + 被跳过的单元（**跳过不等于通过**，原因必须可读）。
 */
export interface ElementForceEnvelopeSet {
  /** 按**首个来源的单元顺序**排列的包络（只含本地坐标下的 frame3d 单元）。 */
  readonly envelopes: readonly ElementForceEnvelope[]
  /** 因端力口径/单元类型不适用而跳过的单元。 */
  readonly skipped: readonly ElementForceEnvelopeSkip[]
}

/**
 * 按分量求端力包络。
 *
 * 输入是"来源名 → 求解结果"的字典（通常包含各工况与各组合）；返回按
 * **首个来源的单元顺序**排列的逐单元包络，以及被跳过的单元及原因
 * （跳过策略与理由见文件头）。
 *
 * 空输入返回空结果；前置条件（缺端力、布局不一致、`bases/types` 畸形）
 * 不满足时抛 `Error`，消息里点明缺的是哪个来源、哪一项布局不一致。
 */
export function envelopeElementForces(
  cases: Readonly<Record<string, CaseResult>>,
): ElementForceEnvelopeSet {
  const entries = Object.entries(cases)
  if (entries.length === 0) return { envelopes: [], skipped: [] }

  // 1. 每个来源都必须有可做局部元组解释的端力，且过滤后的 CSR 结构自洽。
  //    统一入口负责：从 localEndForces / globalEndForces 取、按 elementId 合并、
  //    丢掉全局分量段并重写 offsets（塑性铰的局部段在 globalEndForces 里）。
  const tables: { readonly source: string; readonly endForces: ElementLocalEndForces }[] = []
  const filteredReasons = new Map<number, string>()
  for (const [source, result] of entries) {
    const access = localBasisEndForces(result)
    const endForces = access.table
    if (endForces === undefined) {
      const omission = result.localEndForcesOmission
      throw new Error(
        `无法生成端力包络：来源「${source}」没有局部端力` +
          (access.missing === undefined ? '' : `（${access.missing}）`) +
          (omission === undefined ? '' : `（${omission.reason}）`) +
          '。包络只对"每个参与项都真的算出了局部端力"的结果集成立：' +
          '缺一项就整条不给——把缺端力的来源当成 0 参与，会让包络看起来完整、实际偏低。' +
          '请先用提供局部端力的求解器重算，或从包络输入里剔除缺端力的来源。',
      )
    }
    assertSelfConsistent(source, endForces)
    for (const skip of access.skipped) {
      // 同一模型各来源的跳过项相同；保留先出现的原因即可。
      if (!filteredReasons.has(skip.elementId)) {
        filteredReasons.set(skip.elementId, skip.reason)
      }
    }
    tables.push({ source, endForces })
  }

  // 2. 各来源过滤后的单元切段必须逐项一致。
  const reference = tables[0]
  if (reference === undefined) return { envelopes: [], skipped: [] }
  for (let i = 1; i < tables.length; i++) {
    const other = tables[i]
    if (other !== undefined) assertSameLayout(reference, other)
  }

  // 3. 逐单元、逐分量取 max / min，并记录来源名。
  const referenceEndForces = reference.endForces
  const elementCount = referenceEndForces.elementIds.length
  const envelopes: ElementForceEnvelope[] = []
  const notEnvelopeable = new Map<number, string>()
  // 已经被包络的单元不能再出现在 skipped 里：两表同时存在时（理论上不该有），
  // 同一个 id 可能在 localEndForces 里标 global、又在 globalEndForces 里标 local，
  // 统一入口会把后者收进表、把前者记成跳过；对下游来说"有数值"才是结论。
  const envelopedIds = new Set<number>()
  for (let elementIndex = 0; elementIndex < elementCount; elementIndex++) {
    // 布局自洽性已校验：offsets.length === elementCount + 1，两次下标都在界内。
    // `!` 只为把 noUncheckedIndexedAccess 下的 `number | undefined` 收窄。
    const start = referenceEndForces.offsets[elementIndex]!
    const end = referenceEndForces.offsets[elementIndex + 1]!
    const elementId = referenceEndForces.elementIds[elementIndex]!
    // 口径已由统一入口过滤（这里只有 local 段）；类型仍决定分量含义。
    const elementType = referenceEndForces.types[elementIndex]!
    if (!isFrame3dLocalElementType(elementType)) {
      notEnvelopeable.set(elementId, describeSkipReason(elementId, elementType))
      continue
    }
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
    envelopes.push({ elementId, components })
    envelopedIds.add(elementId)
  }

  // 4. 跳过项按**首个来源的原始单元顺序**输出。
  //    过滤发生在统一入口，顺序信息要从原始端力表的 elementIds 补回来；
  //    否则"梁 + 板 + 梁"会把板的跳过项排到末尾，与模型的单元顺序对不上。
  const skipped: ElementForceEnvelopeSkip[] = []
  const emitted = new Set<number>()
  for (const elementId of sourceElementOrder(entries[0]?.[1])) {
    if (envelopedIds.has(elementId)) continue
    const reason = filteredReasons.get(elementId) ?? notEnvelopeable.get(elementId)
    if (reason === undefined || emitted.has(elementId)) continue
    skipped.push({ elementId, reason })
    emitted.add(elementId)
  }
  // 兜底：原始表不可读、或某个 id 不在原始 elementIds 里时，仍要列出所有跳过项
  // （跳过不等于通过——不能因为排序信息缺失就把原因吞掉）。
  for (const [elementId, reason] of [...filteredReasons, ...notEnvelopeable]) {
    if (emitted.has(elementId) || envelopedIds.has(elementId)) continue
    skipped.push({ elementId, reason })
    emitted.add(elementId)
  }
  return { envelopes, skipped }
}

/** 不能进局部包络的单元类型（异口径段已被统一入口过滤并单独给原因）。 */
function describeSkipReason(elementId: number, elementType: string): string {
  return (
    `单元 ${elementId}（类型「${elementType}」）：包络只定义在 frame3d / frame3d-plastic / frame3d-corotational ` +
    '的局部 12 元组上（分量 0–11 的含义由 frame3d 决定）。' +
    `该单元类型为「${elementType}」，分量含义与 frame3d 不同，不能按同一组下标取极值。`
  )
}

/**
 * 一个结果里端力表的**原始单元顺序**（`localEndForces` 在前、`globalEndForces` 补充），
 * 只用于给跳过项排序。字段可能来自外部缓存：不可读时返回空数组（调用方会兜底）。
 */
function sourceElementOrder(caseResult: CaseResult | undefined): readonly number[] {
  const order: number[] = []
  const seen = new Set<number>()
  for (const table of [caseResult?.localEndForces, caseResult?.globalEndForces]) {
    if (table === undefined) continue
    const elementIds: unknown = table.elementIds
    if (
      elementIds === null ||
      typeof elementIds !== 'object' ||
      typeof (elementIds as { readonly length?: unknown }).length !== 'number'
    ) {
      continue
    }
    const ids = elementIds as ArrayLike<unknown>
    for (let index = 0; index < ids.length; index++) {
      const id = ids[index]
      if (typeof id === 'number' && !seen.has(id)) {
        seen.add(id)
        order.push(id)
      }
    }
  }
  return order
}

/**
 * 单个来源的 CSR 自洽性。
 *
 * 求解器应当已经保证这些不变量；这里再查一遍，是因为包络的输入可能来自外部
 * 存储或第三方实现，而错位的 offsets 会静默读出**别的单元**的端力。
 */
function assertSelfConsistent(source: string, endForces: ElementLocalEndForces): void {
  const { values, offsets, elementIds, bases, types } = endForces
  const elementCount = elementIds.length

  // 口径/类型是**逐单元**的权威解释，长度错位等于把 A 单元的口径标到 B 单元上。
  // 这是表本身不可信（不是"口径不同"），因此整表失败而不是跳过。
  // 先判"是不是数组"：旧缓存/第三方结果可能没有这两个字段，报可读错误而不是 TypeError。
  const basesLength = Array.isArray(bases) ? bases.length : undefined
  const typesLength = Array.isArray(types) ? types.length : undefined
  if (basesLength !== elementCount) {
    throw new Error(
      `无法生成端力包络：来源「${source}」的端力表 bases 长度 ${String(basesLength)} 与 ` +
        `elementIds 长度 ${elementCount} 不符（字段缺失也按不符处理）。` +
        '每个单元必须恰好有一个口径标记，' +
        '否则无法判断哪一段是局部坐标、哪一段是全局节点分量。',
    )
  }
  if (typesLength !== elementCount) {
    throw new Error(
      `无法生成端力包络：来源「${source}」的端力表 types 长度 ${String(typesLength)} 与 ` +
        `elementIds 长度 ${elementCount} 不符（字段缺失也按不符处理）。` +
        '每个单元必须恰好有一个类型标记。',
    )
  }
  for (let i = 0; i < elementCount; i++) {
    const basis: unknown = bases[i]
    if (basis !== 'local' && basis !== 'global') {
      throw new Error(
        `无法生成端力包络：来源「${source}」的端力表在单元 ${String(elementIds[i])} 处的 ` +
          `bases[${i}] = ${String(basis)} 非法：只允许 'local' / 'global'。`,
      )
    }
    if (typeof types[i] !== 'string' || types[i]!.length === 0) {
      throw new Error(
        `无法生成端力包络：来源「${source}」的端力表在单元 ${String(elementIds[i])} 处的 ` +
          `types[${i}] 不是非空字符串（实际 ${String(types[i])}）。`,
      )
    }
  }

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
  const referenceBases = reference.endForces.bases
  const otherBases = other.endForces.bases
  const referenceTypes = reference.endForces.types
  const otherTypes = other.endForces.types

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
    // 口径/类型也必须逐项相同：同一模型的各工况由同一套单元求解，不会一部分标
    // 'local'、另一部分标 'global'。不同说明输入不是同一份模型的解/同一次配置。
    if (referenceBases[i] !== otherBases[i]) {
      throw new Error(
        `${prefix}第 ${i} 个单元的端力口径 ${String(otherBases[i])} ≠ ` +
          `${String(referenceBases[i])}。`,
      )
    }
    if (referenceTypes[i] !== otherTypes[i]) {
      throw new Error(
        `${prefix}第 ${i} 个单元的类型 ${String(otherTypes[i])} ≠ ` +
          `${String(referenceTypes[i])}。`,
      )
    }
  }
}

/* ═══════════════════════════════════════════════════════════════════════
 * 索（cable）轴力（P4-A）
 *
 * 索没有局部 12 元组（不传弯矩 / 剪力 / 扭矩），所以不能走
 * {@link envelopeElementForces} 的"局部 frame3d 分量包络"。它只需要一个
 * 标量：轴力 `N`（拉为正，松弛为 0）。
 *
 * 口径来自内核 `Cable::local_end_forces` 的**默认实现**：返回全局节点分量
 * （2D 4 元组 / 3D 6 元组）。j 端平动分量 = `N·n`（`n` 为 i→j 单位向量），
 * 所以 `N = ‖j 端平动分量‖`（张紧时为正；松弛时全零）。用范数而不是某个
 * 分量，是因为索的方向任意——投影到某个分量会在接近垂直时丢精度。
 * ═══════════════════════════════════════════════════════════════════════ */

/** 一根索的轴力结果（拉为正；松弛时精确为 0）。 */
export interface CableAxialForce {
  /** 单元 id（与 {@link CaseResult.globalEndForces} 的切段对应）。 */
  readonly elementId: number
  /** 轴力 `N`（N，拉为正）。 */
  readonly force: number
  /** 受力状态：`taut` = 张紧（N > 0），`slack` = 松弛（N = 0）。 */
  readonly state: 'taut' | 'slack'
}

/** 一根**没有**轴力结果的原因。 */
export interface CableAxialForceSkip {
  readonly elementId: number
  readonly reason: string
}

/** {@link cableAxialForceReport} 的结果。 */
export interface CableAxialForceReport {
  readonly forces: readonly CableAxialForce[]
  readonly skipped: readonly CableAxialForceSkip[]
}

/**
 * 从结果里取出**索轴力**。
 *
 * 输入是求解结果 `CaseResult`：优先读 `globalEndForces`（非线性参考工况的
 * 索就在这张表里），再读 `localEndForces`（若某个求解器把索放在线性表）。
 * 同一单元以 `globalEndForces` 为准。非 cable 单元不出现；cable 段形状不对
 * （长度不是 4 / 6）时**跳过并给出原因**，不补 0（"没算"不能冒充"零轴力"）。
 *
 * 本函数只做搬运 + 范数，不判断松弛的物理合理性（那由求解器按本构决定）。
 */
export function cableAxialForceReport(
  caseResult: CaseResult | null | undefined,
): CableAxialForceReport {
  const forces: CableAxialForce[] = []
  const skipped: CableAxialForceSkip[] = []
  const seen = new Set<number>()
  const tables = [caseResult?.globalEndForces, caseResult?.localEndForces]
  for (const table of tables) {
    if (table === undefined) continue
    const count = table.elementIds.length
    for (let i = 0; i < count; i++) {
      const elementId = table.elementIds[i]!
      if (seen.has(elementId)) continue
      if (table.types[i] !== 'cable') continue
      const start = table.offsets[i]!
      const end = table.offsets[i + 1]!
      const length = end - start
      // 2D 索 = 2 结点 × 2 平动；3D = 2 结点 × 3 平动。
      const translation = length === 4 ? 2 : length === 6 ? 3 : undefined
      if (translation === undefined) {
        skipped.push({
          elementId,
          reason:
            `索单元的端力元组长度是 ${length}（应为 4 = 2D 或 6 = 3D 全局节点分量）；` +
            '无法按"j 端平动分量范数"取轴力，不补 0。',
        })
        seen.add(elementId)
        continue
      }
      const values = table.values
      let sum = 0
      let finite = true
      for (let k = 0; k < translation; k++) {
        const component = values[start + translation + k]!
        if (!Number.isFinite(component)) {
          finite = false
          break
        }
        sum += component * component
      }
      if (!finite) {
        skipped.push({
          elementId,
          reason: '索单元的 j 端平动分量含非有限值（NaN / Infinity），无法取轴力。',
        })
        seen.add(elementId)
        continue
      }
      const force = Math.sqrt(sum)
      forces.push({ elementId, force, state: force > 0 ? 'taut' : 'slack' })
      seen.add(elementId)
    }
  }
  return { forces, skipped }
}
