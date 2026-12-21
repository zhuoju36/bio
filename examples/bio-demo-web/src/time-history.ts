/**
 * 时程结果（`TimeHistoryOutcome`）→ **JSON 安全的普通数组**。
 *
 * 与 `modal-results.ts` 同一个理由：同一条序列化规则被两条通道用——
 *
 *  - `solve.ts`（`POST /api/solve` 的响应）；
 *  - `struct-snapshot.ts`（`GET /api/struct/state` 的快照，右栏结果面板读它）。
 *
 * 两份手写序列化必然漂移（端力表已经漂移过一次，见 `end-forces.ts` 文件头），
 * 所以规则只写一份。
 *
 * ## 三条边界
 *
 * 1. **类型数组不能直接进 JSON。** `JSON.stringify(new Float64Array([1, 2]))` 得到
 *    `{"0":1,"1":2}` 而不是 `[1,2]`。位移历史每一帧都是 `Float64Array`，逐帧
 *    `Array.from()` 把类型边界收在宿主侧。
 * 2. **体积保护。** `(steps + 1) × 总自由度` 是这条历史的标量数。超过
 *    {@link TIME_HISTORY_MAX_SCALARS} 时**不下发位移历史**，只下发逐自由度峰值
 *    `peak` + `truncated: true` + 原因。界面只读 `peak`（峰值表 / 选自由度画曲线
 *    需要的是历史，缺少时明确说明），不把几百万个数塞进浏览器。
 * 3. **缺省 = "求解器没有给出"，不是"为零"。** 求解器没返回时程结果时整个
 *    对应工况的 `timeHistory` 字段；反力历史当前内核不导出，`peak.reactions` 就
 *    **不出现**，绝不补一串 0（"没导出"与"反力为零"是两件事）。
 * 4. **按工况名索引。** 一次求解可以有多条时程工况（`SolveResult.cases` 里每个
 *    `kind === 'time-history'` 的条目各一份结果）。旧契约只发单条 `timeHistory`
 *    （取第一条），第二条在界面上完全看不见；现在下发
 *    对应工况的 `cases[name].timeHistory`。单条结果是这张表的特例，不是另一种形状——读侧
 *    只保留一份"按名字取"的逻辑。旧快照里的单条 `timeHistory` 由客户端读取侧
 *    兼容（见 `bio-plugin-struct-workbench/client/results.js`），写侧不再产出。
 *
 * ## 形状与不变量
 *
 * - `displacements[frame][i]` 的分量顺序与静力结果的 `displacements[i]` **完全一致**
 *   （同一份派生分析模型的全局自由度扁排；被约束分量为 0），`i = (节点 − 1) × dofs
 *   + 分量`。界面按这条口径把峰值换算成"节点 / 自由度"标签，不按节点 id 猜。
 * - `peak.displacements[i]` 是第 `i` 个全局自由度的**带符号**峰值（绝对值最大的
 *   那一步的值），与 `TimeHistoryOutcome.peak[k].value` 一一对应；
 *   `TimeHistoryOutcome.peak[k].time`（峰值时刻）不随结果下发——峰值表只回答
 *   "多大"，时刻要从整条历史读，那是后处理的活。
 * - 时间轴由 `dt` 与 `steps` 决定：`t_k = k × dt`（`k = 0…steps`，`steps + 1` 帧）。
 *   不再单独下发 `times`：它是 `dt` 的派生量，重复传输只会多一份可能与 `dt`
 *   不一致的机会。
 */

import type { SolveResult, TimeHistoryOutcome } from '@building-in-one/bio-struct-analysis'

/**
 * 随响应传输的位移历史标量总量上限（`(steps + 1) × 总自由度`）。
 *
 * 与 `MODES_MAX_SCALARS` 同值（2e6）不是巧合：两者都是"顺手带一份结果"与
 * "一次批量数据传输"的分界。2001 步 × 1000 自由度 = 2.0e6 个数的 JSON 文本
 * 约 30 MB，已经让浏览器明显卡顿；再大应当走按需接口（工具表 / 后处理）。
 */
export const TIME_HISTORY_MAX_SCALARS = 2_000_000

/** 逐自由度峰值摘要（界面只读它，不读整条历史）。 */
export interface SerializedTimeHistoryPeak {
  /**
   * 逐自由度的**带符号**峰值位移（m / rad，随分量）；顺序 = 全局自由度下标。
   *
   * 长度 = 模型总自由度数（`节点数 × dofs`），被约束分量恒为 0。
   */
  readonly displacements: readonly number[]
  /**
   * 逐自由度的峰值反力（N / N·m）；**当前内核不导出反力历史**，所以缺省。
   *
   * 缺省 = "没导出"，不是"反力为零"。补一串 0 会让界面显示"反力峰值 0 kN"，
   * 那是一个用户无法分辨的假数字。将来内核导出反力历史时在这里补上。
   */
  readonly reactions?: readonly number[]
}

/** 时程结果的可序列化形状。 */
/** 地面运动摘要（方向 + 波形 + 点数），供界面说明"这条响应的激励里有什么"。 */
export interface SerializedGroundMotion {
  /** `UX` / `UY` / `UZ`：基底加速度方向（只支持平动）。 */
  readonly dof: 'UX' | 'UY' | 'UZ'
  /** 波形种类。 */
  readonly kind: 'const' | 'linear' | 'trig' | 'table'
  /** `table` 波形的采样点数；闭式波形缺省。 */
  readonly pointCount?: number
}

export interface SerializedTimeHistory {
  /** 产出这份结果的工况名（时程一次只跑一条工况）。 */
  readonly caseName: string
  /** 时间步长（s）。 */
  readonly dt: number
  /** 步数；位移历史长度 = `steps + 1`（含 t = 0）。 */
  readonly steps: number
  /**
   * 位移历史（帧 → 全局自由度扁排）。
   *
   * `displacements[k]` 是 `t = k × dt` 的位移场。超过
   * {@link TIME_HISTORY_MAX_SCALARS} 时**缺省**，同时给出 `truncated: true` +
   * `truncatedReason`；此时界面只能显示峰值表。
   */
  readonly displacements?: readonly (readonly number[])[]
  /** 逐自由度峰值摘要；始终存在（体积保护只裁历史，不裁峰值）。 */
  readonly peak: SerializedTimeHistoryPeak
  /**
   * 这条工况的激励里是否含**地面运动**（基底加速度）。
   *
   * 缺省 = 不含。有地面运动时荷载向量是 `f_nodal − M·r·a_g`，与纯荷载时程
   * 的物理意义不同；界面必须显示它，否则用户无法解释"为什么没有外载也有响应"。
   * 只带摘要（方向/波形/点数），不带整条记录——历史已在 `displacements` 里。
   */
  readonly groundMotion?: SerializedGroundMotion
  /** `true` = 求解器给了整条历史，但本次响应因体积限制没有传。 */
  readonly truncated?: boolean
  /** 为什么没传历史（只在 `truncated: true` 时出现，可直接显示给用户）。 */
  readonly truncatedReason?: string
}

/** 求解结果里的时程结果 + 它属于哪条工况（时程一次只跑一条工况）。 */
export interface FoundTimeHistory {
  readonly caseName: string
  readonly outcome: TimeHistoryOutcome
}

/** 按工况名索引的时程结果表（键 = 工况名，与 `SolveResult.cases` 的键同源）。 */
export type SerializedTimeHistories = Readonly<Record<string, SerializedTimeHistory>>

/**
 * 在求解结果里找出**全部**时程结果，按 `cases` 的键序返回。
 *
 * `SolveResult.cases` 来自第三方求解器，形状按运行时数据对待：条目不是对象、
 * `kind` 不是字符串时跳过而不是抛异常。返回全部而不是第一条：多条时程工况时
 * "只序列化第一条"会让第二条在界面上彻底消失（P47 的缺陷）。
 */
export function findTimeHistories(result: SolveResult): FoundTimeHistory[] {
  const cases: unknown = result?.cases
  if (cases === null || typeof cases !== 'object') return []
  const found: FoundTimeHistory[] = []
  for (const [caseName, outcome] of Object.entries(cases as Record<string, unknown>)) {
    if (outcome === null || typeof outcome !== 'object') continue
    const record = outcome as { readonly kind?: unknown; readonly timeHistory?: unknown }
    if (record.kind !== 'time-history') continue
    const timeHistory = record.timeHistory
    if (timeHistory === null || typeof timeHistory !== 'object') continue
    found.push({ caseName, outcome: timeHistory as TimeHistoryOutcome })
  }
  return found
}

/** 读一个"数值数组"（普通数组或类型数组）；任一项非有限即返回 `undefined`。 */
function readNumbers(value: unknown): number[] | undefined {
  if (value === null || value === undefined || typeof value !== 'object') return undefined
  const length = (value as { readonly length?: unknown }).length
  if (typeof length !== 'number' || !Number.isInteger(length) || length < 0) return undefined
  const source = value as ArrayLike<unknown>
  const out: number[] = []
  for (let index = 0; index < length; index += 1) {
    const item = source[index]
    if (typeof item !== 'number' || !Number.isFinite(item)) return undefined
    out.push(item)
  }
  return out
}

/**
 * 逐自由度峰值 → 普通数组（按 `dof` 下标排好）。
 *
 * 峰值是**界面唯一依赖的摘要**：缺了它界面只能显示"没有峰值"，所以形状不对时
 * 显式失败而不是返回空数组——空数组会被显示成"每个自由度峰值都是 0"。
 */
function readPeak(raw: unknown, label: string): number[] {
  if (!Array.isArray(raw)) {
    throw new Error(
      `${label} 缺少 peak（逐自由度峰值摘要）：时程结果必须给出 peak，` +
        '界面与工具摘要只读它，不能让它们按空数组猜成"峰值全为 0"。',
    )
  }
  const peaks: number[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const entry: unknown = raw[index]
    if (entry === null || typeof entry !== 'object') {
      throw new Error(`${label} 的 peak[${index}] 不是对象；无法把峰值对应到自由度。`)
    }
    const record = entry as { readonly dof?: unknown; readonly value?: unknown }
    if (record.dof !== index) {
      throw new Error(
        `${label} 的 peak[${index}] 的 dof=${String(record.dof)} 与下标不一致：` +
          '峰值必须按自由度升序、连续排列，否则界面会把峰值标到别的自由度上。',
      )
    }
    if (typeof record.value !== 'number' || !Number.isFinite(record.value)) {
      throw new Error(
        `${label} 的 peak[${index}].value 不是有限数（${String(record.value)}）：` +
          '非有限峰值不是"位移很小"，是结果坏了。',
      )
    }
    peaks.push(record.value)
  }
  return peaks
}

/**
 * 一条时程结果 → 可序列化形状；没有时程结果时返回 `undefined`。
 *
 * 调用方必须用条件展开让对应工况的 `timeHistory` 字段**整个消失**（缺省 ≠ 空对象）。
 *
 * @param found 求解结果里的时程结果 + 工况名（{@link findTimeHistories}）
 * @param options.maxScalars 测试注入的体积上限；生产用 {@link TIME_HISTORY_MAX_SCALARS}
 *
 * @throws 结果形状坏掉（缺 peak、帧数/长度与 dt/steps 对不上、含非有限值）时抛
 *         可操作错误。序列化不是"尽量拼一个能用的对象"：一份错位的位移历史
 *         会让界面把 A 自由度的曲线画成 B 的，且看起来完全正常。
 */
/**
 * 读地面运动摘要；形状不对返回 `undefined`（不猜、不补默认方向）。
 *
 * 宁可少显示一行，也不显示一个编造的 "UX"。
 */
function readGroundMotion(value: unknown, label: string): SerializedGroundMotion | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value !== 'object') return undefined
  const record = value as { readonly dof?: unknown; readonly kind?: unknown; readonly pointCount?: unknown }
  const dof = record.dof
  if (dof !== 'UX' && dof !== 'UY' && dof !== 'UZ') {
    throw new Error(`${label} 的 groundMotion.dof=${String(dof)} 非法：必须是 UX / UY / UZ。`)
  }
  const kind = record.kind
  if (kind !== 'const' && kind !== 'linear' && kind !== 'trig' && kind !== 'table') {
    throw new Error(`${label} 的 groundMotion.kind=${String(kind)} 非法：必须是 const / linear / trig / table。`)
  }
  const pointCount = record.pointCount
  if (pointCount === undefined) return { dof, kind }
  if (typeof pointCount !== 'number' || !Number.isInteger(pointCount) || pointCount < 0) {
    throw new Error(`${label} 的 groundMotion.pointCount=${String(pointCount)} 非法：必须是非负整数。`)
  }
  return { dof, kind, pointCount }
}

export function serializeTimeHistory(
  found: FoundTimeHistory | undefined,
  options: { readonly maxScalars?: number } = {},
): SerializedTimeHistory | undefined {
  if (found === undefined) return undefined
  const { caseName, outcome } = found
  const label = `工况「${caseName}」的时程结果`

  const dt = outcome.dt
  if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) {
    throw new Error(`${label} 的 dt=${String(dt)} 非法：必须是正的有限数（单位 s）。`)
  }
  const steps = outcome.steps
  if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 1) {
    throw new Error(`${label} 的 steps=${String(steps)} 非法：必须是 ≥ 1 的整数。`)
  }
  const peak = readPeak(outcome.peak, label)

  const frames: number[][] = []
  const rawDisplacements: unknown = outcome.displacements
  if (rawDisplacements !== undefined) {
    if (!Array.isArray(rawDisplacements)) {
      throw new Error(`${label} 的 displacements 不是数组（形状无法识别）。`)
    }
    if (rawDisplacements.length !== steps + 1) {
      throw new Error(
        `${label} 的位移历史帧数 ${String(rawDisplacements.length)} 与 steps=${String(steps)} 不符：` +
          `应为 ${String(steps + 1)} 帧（含 t=0）。`,
      )
    }
    for (let frame = 0; frame < rawDisplacements.length; frame += 1) {
      const values = readNumbers(rawDisplacements[frame])
      if (values === undefined) {
        throw new Error(
          `${label} 的 displacements[${frame}] 不是有限数值数组：` +
            '无法把分量对应到自由度（NaN / Infinity 进 JSON 会变成 null）。',
        )
      }
      const expected = peak.length
      if (values.length !== expected) {
        throw new Error(
          `${label} 的 displacements[${frame}] 长度 ${String(values.length)} 与峰值摘要的 ` +
            `${String(expected)} 个自由度不符：两者必须来自同一次求解的同一套自由度编号。`,
        )
      }
      frames.push(values)
    }
  }

  const maxScalars =
    options.maxScalars !== undefined && Number.isFinite(options.maxScalars) && options.maxScalars > 0
      ? options.maxScalars
      : TIME_HISTORY_MAX_SCALARS
  const dofs = frames[0]?.length ?? peak.length
  const scalars = (steps + 1) * dofs
  const truncated = frames.length > 0 && scalars > maxScalars

  const groundMotion = readGroundMotion(outcome.groundMotion, label)

  return {
    caseName,
    dt,
    steps,
    ...(groundMotion === undefined ? {} : { groundMotion }),
    ...(truncated ? {} : frames.length === 0 ? {} : { displacements: frames }),
    peak: { displacements: peak },
    ...(truncated
      ? {
          truncated: true,
          truncatedReason:
            `位移历史共 ${String(steps + 1)} 帧 × ${String(dofs)} 自由度 = ${String(scalars)} 个数，` +
            `超过随响应传输上限 ${String(maxScalars)}：本次只下发逐自由度峰值 ` +
            '（峰值表可用；时间曲线需要整条历史，暂不显示）。' +
            '需要完整历史请用工具表 / 后处理接口读取。',
        }
      : {}),
  }
}

/**
 * 一次求解结果里的**全部**时程结果 → 按工况名索引的表。
 *
 * 没有时程结果时返回 `undefined`（序列化器不让对应工况出现时程条目）；
 * 有一条时就只有一个键——单条结果是这张表的特例，不另设形状。
 *
 * 键来自用户文档（工况名），所以用**无原型对象**装：普通对象上写
 * `table['__proto__'] = …` 会改原型而不是加键，那条时程结果会静默消失。
 */
export function serializeTimeHistories(
  result: SolveResult,
  options: { readonly maxScalars?: number } = {},
): SerializedTimeHistories | undefined {
  const found = findTimeHistories(result)
  if (found.length === 0) return undefined
  // 见上：工况名是用户数据，普通对象会在 `__proto__` 这类键上改写原型。
  const serialized: Record<string, SerializedTimeHistory> = Object.create(null) as Record<
    string,
    SerializedTimeHistory
  >
  for (const item of found) {
    const one = serializeTimeHistory(item, options)
    // `serializeTimeHistory` 只在入参为 `undefined` 时返回 `undefined`，这里恒有值；
    // 仍显式判一次，避免把类型收窄写成非空断言。
    if (one !== undefined) serialized[item.caseName] = one
  }
  return serialized
}
