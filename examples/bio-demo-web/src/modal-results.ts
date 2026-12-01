/**
 * 模态 / 屈曲结果（`SolveResult.modal` / `SolveResult.buckling`）→ **JSON 安全的普通数组**。
 *
 * 为什么单独一个模块：同一条序列化规则被两条通道用：
 *
 *  - `solve.ts`（`POST /api/solve` 的响应）；
 *  - `struct-snapshot.ts`（`GET /api/struct/state` 的快照，右栏结果面板读它）。
 *
 * 两份手写序列化必然漂移（端力表已经漂移过一次，见 `end-forces.ts` 文件头），
 * 所以规则只写一份。
 *
 * ## 三条必须守住的边界
 *
 * 1. **类型数组不能直接进 JSON。** `JSON.stringify(new Float64Array([1, 2]))` 得到
 *    `{"0":1,"1":2}` 而不是 `[1,2]`。振型 `ModalOutcome.modes`、参与系数
 *    `ModalParticipation` 的五个字段都是 `Float64Array`，因此逐项 `Array.from()`
 *    把类型边界收在宿主侧。
 * 2. **缺省 = "没算/没返回"，不是"为零"。** 求解器没给 `modal` / `buckling` 时整个键
 *    都不出现；`massParticipation` / `participation` 缺省时也不补空数组——补空表
 *    会让界面把"内核没返回参与质量"显示成"参与质量全为 0"。
 * 3. **振型数据可能极大，不能把浏览器打爆。** 10 万自由度 × 12 阶 ≈ 千万个数，
 *    一次 JSON 会超过 100 MB。超过 {@link MODES_MAX_SCALARS} 个标量时**不传振型**，
 *    改为 `modesOmitted: true` + 原因字符串（视口据此显示"振型数据过大，暂不显示图形"），
 *    而不是让服务端序列化到 OOM 或让浏览器卡死。
 *
 * ## 振型与位移共用同一套自由度编号
 *
 * `modes[k][i]` 的分量顺序与静力结果的 `displacements[i]` **完全一致**（同一份派生
 * 分析模型的全局自由度扁排；被约束分量为 0）。振型可视化必须按这条口径解释数组，
 * 不能按结点 id / 构件 id 猜。该不变量由 `bio-struct-analysis` 的
 * `ModalOutcome.modes` 契约保证，本模块只做数组转换、不重排。
 */

import type { BucklingOutcome, ModalOutcome } from '@building-in-one/bio-struct-analysis'

/**
 * 随响应传输的振型标量总量上限（`Σ modes[k].length`，即"阶数 × 总自由度数"）。
 *
 * 取 2e6：12 阶 × 16.6 万自由度 ≈ 160 MB 的 JSON 文本；再大就不是"顺手带一份
 * 结果"，而是一次批量数据传输，应该走按需接口。取更大值会让默认求解就把浏览器
 * 卡住；取更小值会让常见的中型模型（万级自由度、12 阶）看不到振型图。
 */
export const MODES_MAX_SCALARS = 2_000_000

/** 一个方向的振型参与质量比（与 {@link ModalOutcome.massParticipation} 同形）。 */
export interface SerializedMassParticipation {
  /** 方向：0 = X，1 = Y，2 = Z。 */
  readonly direction: 0 | 1 | 2
  /** 每阶在该方向的有效模态质量 ÷ 该方向总质量；与振型一一对应。 */
  readonly ratios: readonly number[]
}

/**
 * 模态参与系数（{@link ModalParticipation} 的数组版）。
 *
 * 布局约定原样保留：`factors` / `effectiveMass` / `cumulativeRatios` 按
 * `[mode][dir]` 展平（长度 = `numModes × numDirs`），`cumulativeRatio` /
 * `totalMass` 长度 = 3（逐方向）。**不是**每阶一个对象——改成嵌套会把
 * `numModes × 3` 个元组逐个变成对象，体积翻几倍，也没有任何界面需要那种形状。
 */
export interface SerializedModalParticipation {
  readonly factors: readonly number[]
  readonly effectiveMass: readonly number[]
  readonly cumulativeRatio: readonly number[]
  readonly cumulativeRatios: readonly number[]
  readonly totalMass: readonly number[]
  readonly numModes: number
  readonly numDirs: number
}

/** 模态结果的可序列化形状。字段缺省 = 内核没有给出（**不是零**）。 */
export interface SerializedModal {
  /** 固有频率（Hz），升序。 */
  readonly frequencies?: readonly number[]
  /** 特征值 `λ = ω²`，与频率一一对应。 */
  readonly eigenvalues?: readonly number[]
  /**
   * 每阶振型（长度 = 总自由度数，与位移同一套自由度编号）。
   *
   * 超过 {@link MODES_MAX_SCALARS} 时**缺省**，同时给出 `modesOmitted`。
   */
  readonly modes?: readonly (readonly number[])[]
  /** `true` = 求解器给了振型，但本次响应没有传（原因见 `modesOmittedReason`）。 */
  readonly modesOmitted?: boolean
  readonly modesOmittedReason?: string
  /** 各方向振型参与质量比；缺省 = 内核没有导出（旧内核 / 替身模块）。 */
  readonly massParticipation?: readonly SerializedMassParticipation[]
  /** 参与系数原始数据（反应谱需要 `Γ` 与逐阶累计参与比）；缺省 = 内核没有导出。 */
  readonly participation?: SerializedModalParticipation
  /** 是否收敛；缺省 = 求解器没有返回标记。 */
  readonly converged?: boolean
  /**
   * 倾斜纯板 / 纯膜的自动结点局部基（P4.2；与静力结果同一口径）。
   *
   * 缺省 = 轴对齐模型 / 旧求解器没有导出该字段，**不是**"没有倾斜面"。
   * 每个结点 `{ node, axes }`，`axes` 行主序 9 个数（`e1/e2/e3`）。
   */
  readonly autoLocalAxes?: readonly SerializedAutoLocalAxis[]
  /** 数据本身的问题（非有限值、阶数对不上、形状不认识）；没有问题时整个键不出现。 */
  readonly problems?: readonly string[]
}

/** 一个结点的自动局部基（P4.2）。 */
export interface SerializedAutoLocalAxis {
  readonly node: number
  readonly axes: readonly number[]
}

/** 屈曲结果的可序列化形状。 */
export interface SerializedBuckling {
  /** 单阶屈曲因子（升序、只应含正值）；缺省 = 求解器没有给出。 */
  readonly factors?: readonly number[]
  /** 每阶屈曲模态（长度 = 总自由度数）；超过上限时缺省，见 `modesOmitted`。 */
  readonly modes?: readonly (readonly number[])[]
  readonly modesOmitted?: boolean
  readonly modesOmittedReason?: string
  /**
   * 参考工况名（屈曲因子 = 临界荷载 ÷ 该工况荷载）。
   *
   * 只在该次求解**显式登记了** `RunOptions.caseName` 时出现：内核的屈曲结果本身
   * 不携带参考工况名，凭"模型里只有一个工况"去猜会把"求解器默认用了哪条"伪装成
   * "用户指定了哪条"。缺省 = 求解器没有告诉我们，界面应显示"未登记"。
   */
  readonly referenceCase?: string
  /** 数据本身的问题；没有问题时整个键不出现。 */
  readonly problems?: readonly string[]
}

/**
 * 读一个"数值数组"（普通数组或类型数组）。
 *
 * 任何一项不是有限数值就返回 `undefined`：JSON 里 `NaN` / `Infinity` 会变成
 * `null`，那会让下游"看起来有值但实际是空"，不如整组不传并由调用方报原因。
 */
function readNumbers(value: unknown): number[] | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value !== 'object') return undefined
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

/** 一阶振型向量 → 普通数组；形状不认识返回 `undefined`。 */
function readModeVector(value: unknown): number[] | undefined {
  const numbers = readNumbers(value)
  return numbers !== undefined && numbers.length > 0 ? numbers : undefined
}

/**
 * 振型组 → 普通数组，或带上"没传"的原因。
 *
 * 三种结局：
 *  - `{ modes }`：正常传输；
 *  - `{ omittedReason }`：求解器给了振型，但超过标量上限，本次不传；
 *  - `{ problem }`：形状坏掉（不是数组 / 某阶含非有限值），整组不传并报原因。
 *
 * 缺省（`undefined`）→ 返回 `{}`：内核没有给振型，**不是**"给了零阶"。
 */
function readModes(raw: unknown, label: string): {
  readonly modes?: readonly (readonly number[])[]
  readonly omittedReason?: string
  readonly problem?: string
} {
  if (raw === undefined || raw === null) return {}
  if (!Array.isArray(raw)) {
    return { problem: `${label}不是数组（求解器返回的形状无法识别），未随响应传输。` }
  }
  if (raw.length === 0) return {}

  const modes: number[][] = []
  let totalScalars = 0
  for (let index = 0; index < raw.length; index += 1) {
    const vector = readModeVector(raw[index])
    if (vector === undefined) {
      return {
        problem:
          `第 ${String(index + 1)} 阶${label}不是有限数值数组（空数组或含 NaN/Infinity），` +
          `整组${label}未随响应传输。`,
      }
    }
    totalScalars += vector.length
    modes.push(vector)
  }

  if (totalScalars > MODES_MAX_SCALARS) {
    return {
      omittedReason:
        `${label}数据过大（${String(raw.length)} 阶共 ${String(totalScalars)} 个数，` +
        `超过随响应传输上限 ${String(MODES_MAX_SCALARS)}）：暂不传输振型向量，` +
        '图形显示不可用；频率 / 周期 / 参与质量仍照常给出。',
    }
  }

  return { modes }
}

/** 模态参与系数 → 数组；形状不认识返回 `{ problem }`。 */
function readParticipation(raw: unknown): {
  readonly value?: SerializedModalParticipation
  readonly problem?: string
} {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object') {
    return { problem: '参与系数（participation）不是对象，未随响应传输。' }
  }
  // 上面已判过 `typeof raw === 'object'`；这里逐字段读取、逐字段校验类型，
  // 断言只是把 `unknown` 收窄到"可以按下标取字段"，不放弃任何校验。
  const source = raw as Record<string, unknown>
  const factors = readNumbers(source['factors'])
  if (factors === undefined) {
    return { problem: '参与系数（participation.factors）不是有限数值数组，未随响应传输。' }
  }
  const effectiveMass = readNumbers(source['effectiveMass'])
  if (effectiveMass === undefined) {
    return { problem: '参与系数（participation.effectiveMass）不是有限数值数组，未随响应传输。' }
  }
  const cumulativeRatio = readNumbers(source['cumulativeRatio'])
  if (cumulativeRatio === undefined) {
    return { problem: '参与系数（participation.cumulativeRatio）不是有限数值数组，未随响应传输。' }
  }
  const cumulativeRatios = readNumbers(source['cumulativeRatios'])
  if (cumulativeRatios === undefined) {
    return { problem: '参与系数（participation.cumulativeRatios）不是有限数值数组，未随响应传输。' }
  }
  const totalMass = readNumbers(source['totalMass'])
  if (totalMass === undefined) {
    return { problem: '参与系数（participation.totalMass）不是有限数值数组，未随响应传输。' }
  }
  const numModes = source['numModes']
  const numDirs = source['numDirs']
  if (
    typeof numModes !== 'number' ||
    !Number.isInteger(numModes) ||
    numModes < 0 ||
    typeof numDirs !== 'number' ||
    !Number.isInteger(numDirs) ||
    numDirs <= 0
  ) {
    return { problem: '参与系数缺少合法的 numModes / numDirs，未随响应传输。' }
  }
  return {
    value: {
      factors,
      effectiveMass,
      cumulativeRatio,
      cumulativeRatios,
      totalMass,
      numModes,
      numDirs,
    },
  }
}

/** 各方向参与质量比 → 数组；坏条目跳过并记录原因。 */
function readMassParticipation(raw: unknown): {
  readonly value?: readonly SerializedMassParticipation[]
  readonly problems?: readonly string[]
} {
  if (raw === undefined || raw === null) return {}
  if (!Array.isArray(raw)) {
    return { problems: ['振型参与质量（massParticipation）不是数组，未随响应传输。'] }
  }
  const problems: string[] = []
  const value: SerializedMassParticipation[] = []
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') {
      problems.push('振型参与质量的某一项不是对象，已跳过。')
      continue
    }
    const record = entry as Record<string, unknown>
    const direction = record['direction']
    const ratios = readNumbers(record['ratios'])
    if (direction !== 0 && direction !== 1 && direction !== 2) {
      problems.push(`振型参与质量的方向 ${String(direction)} 不是 0/1/2，已跳过该项。`)
      continue
    }
    if (ratios === undefined) {
      problems.push(`方向 ${String(direction)} 的参与质量比不是有限数值数组，已跳过该项。`)
      continue
    }
    value.push({ direction, ratios })
  }
  if (value.length === 0) {
    // 原始数组里根本没有可用的方向：整键不出现（不补空数组）。
    return problems.length === 0 ? {} : { problems }
  }
  return { value, ...(problems.length === 0 ? {} : { problems }) }
}

/**
 * 模态结果 → 可序列化形状。
 *
 * `undefined` 输入返回 `undefined`：调用方必须用条件展开让 `modal` 键**整个消失**。
 */
export function modalResultOf(modal: ModalOutcome | undefined): SerializedModal | undefined {
  if (modal === undefined) return undefined
  const problems: string[] = []

  const frequencies = readNumbers(modal.frequencies)
  const eigenvalues = readNumbers(modal.eigenvalues)
  if (modal.frequencies !== undefined && frequencies === undefined) {
    problems.push('固有频率（frequencies）不是有限数值数组，未随响应传输。')
  }
  if (modal.eigenvalues !== undefined && eigenvalues === undefined) {
    problems.push('特征值（eigenvalues）不是有限数值数组，未随响应传输。')
  }
  if (
    frequencies !== undefined &&
    eigenvalues !== undefined &&
    frequencies.length !== eigenvalues.length
  ) {
    problems.push(
      `固有频率与特征值长度不一致（${String(frequencies.length)} vs ${String(eigenvalues.length)}），` +
        '两者无法一一对应，均未随响应传输。',
    )
  }
  const paired = frequencies !== undefined && eigenvalues !== undefined
  const pairsAgree = !paired || frequencies.length === eigenvalues.length

  const modeGroup = readModes(modal.modes, '振型')
  if (modeGroup.problem !== undefined) problems.push(modeGroup.problem)

  const participation = readParticipation(modal.participation)
  if (participation.problem !== undefined) problems.push(participation.problem)

  const mass = readMassParticipation(modal.massParticipation)
  if (mass.problems !== undefined) problems.push(...mass.problems)

  const converged = modal.converged
  if (converged !== undefined && typeof converged !== 'boolean') {
    problems.push(`收敛标记（converged）不是布尔值（实际 ${String(converged)}），未随响应传输。`)
  }

  // 倾斜面自动局部基（P4.2）：缺省 → 键不出现；形状坏 → 整组不传并记录原因。
  const autoLocalAxes = readAutoLocalAxes(modal.autoLocalAxes)
  if (autoLocalAxes.problem !== undefined) problems.push(autoLocalAxes.problem)

  return {
    ...(pairsAgree && frequencies !== undefined ? { frequencies } : {}),
    ...(pairsAgree && eigenvalues !== undefined ? { eigenvalues } : {}),
    ...(modeGroup.modes === undefined ? {} : { modes: modeGroup.modes }),
    ...(modeGroup.omittedReason === undefined
      ? {}
      : { modesOmitted: true, modesOmittedReason: modeGroup.omittedReason }),
    ...(mass.value === undefined ? {} : { massParticipation: mass.value }),
    ...(participation.value === undefined ? {} : { participation: participation.value }),
    ...(typeof converged === 'boolean' ? { converged } : {}),
    ...(autoLocalAxes.value === undefined ? {} : { autoLocalAxes: autoLocalAxes.value }),
    ...(problems.length === 0 ? {} : { problems }),
  }
}

/**
 * 自动结点局部基 → 可序列化形状（P4.2）。
 *
 * 缺省 / 空 → 不传；形状坏（结点号非法、`axes` 不是 9 个有限数）→ 整组不传并
 * 记录原因——把一组错位的基交给界面会标错结点与分量。
 */
function readAutoLocalAxes(raw: unknown): {
  readonly value?: readonly SerializedAutoLocalAxis[]
  readonly problem?: string
} {
  if (raw === undefined || raw === null) return {}
  if (!Array.isArray(raw)) {
    return { problem: '自动结点局部基（autoLocalAxes）不是数组，未随响应传输。' }
  }
  if (raw.length === 0) return {}
  const value: SerializedAutoLocalAxis[] = []
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') {
      return { problem: '自动结点局部基的某一项不是对象，未随响应传输。' }
    }
    const record = entry as Record<string, unknown>
    const node = record['node']
    const axes = readNumbers(record['axes'])
    if (typeof node !== 'number' || !Number.isInteger(node) || node <= 0) {
      return { problem: '自动结点局部基的结点号不是正整数，未随响应传输。' }
    }
    if (axes === undefined || axes.length !== 9) {
      return { problem: '自动结点局部基的 axes 不是 9 个有限数值，未随响应传输。' }
    }
    value.push({ node, axes })
  }
  return { value }
}

/**
 * 屈曲结果 → 可序列化形状。
 *
 * @param buckling 求解器结果
 * @param referenceCase 本次求解登记的参考工况（`AnalysisRun.caseName`）；缺省 = 未登记
 */
export function bucklingResultOf(
  buckling: BucklingOutcome | undefined,
  referenceCase: string | undefined,
): SerializedBuckling | undefined {
  if (buckling === undefined) return undefined
  const problems: string[] = []

  const factors = readNumbers(buckling.factors)
  if (buckling.factors !== undefined && factors === undefined) {
    problems.push('屈曲因子（factors）不是有限数值数组，未随响应传输。')
  } else if (factors !== undefined && factors.length === 0) {
    problems.push('屈曲因子数组为空（求解器没有给出任何阶），界面不能把它当成"因子为零"。')
  }
  if (factors !== undefined) {
    const nonPositive = factors.filter((factor) => factor <= 0).length
    if (nonPositive > 0) {
      problems.push(
        `屈曲因子含 ${String(nonPositive)} 个非正值：屈曲因子 = 临界荷载 ÷ 参考工况荷载，` +
          '非正值没有物理意义，这份结果不可信。',
      )
    }
    for (let index = 1; index < factors.length; index += 1) {
      const previous = factors[index - 1]
      const current = factors[index]
      if (previous === undefined || current === undefined) continue
      if (current < previous) {
        problems.push('屈曲因子不是升序：与"第 1 阶 = 最小临界荷载"的约定不符，界面按原顺序显示。')
        break
      }
    }
  }

  const modeGroup = readModes(buckling.modes, '屈曲模态')
  if (modeGroup.problem !== undefined) problems.push(modeGroup.problem)

  return {
    ...(factors === undefined || factors.length === 0 ? {} : { factors }),
    ...(modeGroup.modes === undefined ? {} : { modes: modeGroup.modes }),
    ...(modeGroup.omittedReason === undefined
      ? {}
      : { modesOmitted: true, modesOmittedReason: modeGroup.omittedReason }),
    ...(typeof referenceCase === 'string' && referenceCase !== ''
      ? { referenceCase }
      : {}),
    ...(problems.length === 0 ? {} : { problems }),
  }
}
