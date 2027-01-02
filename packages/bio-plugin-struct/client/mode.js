/**
 * 模态振型（第 k 阶振型）的**纯计算**（无 three、无 DOM、无 store）。
 *
 * 为什么单独一份：视口的 `mount()` 依赖 three.js 与浏览器 DOM，Node 测试
 * import 不了；而“第几阶有没有频率”“长度不符怎么办”“归一化到多大”“正负
 * 怎么取”恰恰是必须被测试钉住的决策点。视口只负责把这里算出的数变成
 * `THREE.Vector3` 与顶点色。
 *
 * ## 数据契约
 *
 * `/api/solve` 与 `/api/struct/state` 的 `cases[name]` 是每工况判别联合；模态 /
 * 屈曲结果分别位于 `kind === 'modal'` / `kind === 'buckling'` 的条目里。本模块
 * 的函数接收其中**一条**结果：
 *
 * ```ts
 * modal: {
 *   frequencies: number[],   // Hz
 *   eigenvalues: number[],   // λ = ω²
 *   modes: number[][],       // 每阶振型，长度 = dofs × 结点数，结点顺序同 displacements
 *   massParticipation?: ...,
 *   converged: boolean,
 *   modesOmitted?: boolean,        // 数据过大时不给 modes
 *   modesOmittedReason?: string,
 * }
 * buckling: {
 *   factors: number[],             // 屈曲因子
 *   modes: number[][],             // 屈曲模态，与 modal.modes 同形
 *   referenceCase: string,
 *   modesOmitted?: boolean,
 *   modesOmittedReason?: string,
 * }
 * ```
 *
 * 对畸形输入**一律不抛异常**：缺字段、`null`、`NaN`、非数组都变成
 * "显式原因 + 不画假图"（与 `deformation.js` 同一口径）。振型向量按结点
 * 顺序扁平排列，结点 `id` 从 1 开始，每结点 `dofs` 个分量，前 3 个是平动。
 *
 * ## 归一化：为什么按"最大平动幅值"
 *
 * 振型是特征向量，**原始幅值无量纲、缩放任意**（求解器可能按质量矩阵归一化，
 * 也可能分量本身很大）。直接拿去画会飞出屏幕，所以按全模型最大平动幅值
 * `max|u|` 缩放到 `extent × 0.12`（与内力图最大偏移同一量级，且不随"变形
 * 放大倍数"变化——振型放大没有物理意义）。转动分量按**同一比例**缩放：
 * Hermite 切线要用它，单独缩放会让曲线切线错位。
 *
 * ## 着色与变形共用同一套模式（P72）
 *
 * 用户裁决：振型不再单独按"主方向分量"着色，而是和变形图共用功能区「着色」
 * 下拉的四个模式（`store.deformationContour`）：
 *
 * | 模式 | 每结点取值 | 范围 / 色阶 |
 * |---|---|---|
 * | `magnitude`（默认） | 归一化后的 `|u|` | `[0, max]` + 顺序色阶 |
 * | `ux` / `uy` / `uz` | 归一化后的带符号分量 | 对称 `[-r, +r]` + 发散色阶 |
 *
 * 这样切到振型时用户看到的颜色含义与变形图一致，色标标题也只需换一个符号；
 * 两套逻辑并存会让"同一位移方向在变形图是红色、在振型图是蓝色"。
 *
 * `modeComponentValues`（主方向分量）保留为**纯函数**：它是"振型主导方向"
 * 这一语义的测试基准，也便于诊断；视口不再用它着色。
 *
 * ## 屈曲
 *
 * 屈曲结果现在也带 `modes`，与模态共用同一套振型归一化、着色和色标；两者的
 * 差别只在阶次标签（频率 vs 屈曲因子 λ）。`{@link bucklingNote}` 保留为旧
 * “只有因子”结果的诊断提示，不再用于判断有没有屈曲模态图。
 */
import { t } from './i18n.js'
import { formatReadout } from './display-number.js'

/** 可视幅度与模型跨度的比例（与内力图 `extent × 0.12` 同一量级）。 */
export const MODE_AMPLITUDE_RATIO = 0.12

/**
 * 目标幅度的下限（米）：与视口内力图的 `Math.max(0.18, extent * 0.12)` 一致。
 * 小模型（跨度 1 m 级）按比例算出来的幅度会小到看不见。
 */
export const MIN_MODE_AMPLITUDE = 0.18

/** 每个结点前 3 个自由度是平动；转动不参与幅值/主方向判定。 */
const TRANSLATION_DOFS = 3

/** 普通对象（数组/null 不算）。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 有限数（`NaN` / `Infinity` 不算）。 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 可用作向量读取：普通数组或类型化数组（JSON 走前者，直传 solver 走后者）。 */
function isVector(value) {
  return Array.isArray(value) || ArrayBuffer.isView(value)
}

/**
 * 振型归一化的目标幅度：`max(0.18, extent × 0.12)`（米）。
 *
 * @param {unknown} extent 模型跨度（米）
 * @returns {number}
 */
export function modeTargetAmplitude(extent) {
  const size = isFiniteNumber(extent) && extent > 0 ? extent : 0
  return Math.max(MIN_MODE_AMPLITUDE, size * MODE_AMPLITUDE_RATIO)
}

/**
 * 模态数据能不能画：`null` = 可以，否则返回**可操作**原因。
 *
 * 优先级：`modesOmitted` 优先于"没有 modes"——数据过大被显式省略时，
 * 用户需要看到"为什么没有"（服务端给的原因），而不是笼统的"没有模态数据"。
 *
 * @param {unknown} modal `/api/solve` 或 `/api/struct/state` 的 `modal`
 * @returns {string | null}
 */
export function modeAvailability(modal) {
  if (!isRecord(modal)) return t('struct.auto.203a2dc86c')
  if (modal.modesOmitted === true) {
    const reason = typeof modal.modesOmittedReason === 'string' ? modal.modesOmittedReason.trim() : ''
    return reason === ''
      ? t('struct.auto.31d87a01df')
      : reason
  }
  const modes = Array.isArray(modal.modes) ? modal.modes : []
  if (modes.length === 0) return t('struct.auto.7997db4b1a')
  return null
}

/**
 * 屈曲模态的可用性（与模态同一套“没有 / 被省略 / 空向量”判断，但文案用屈曲）。
 *
 * @param {unknown} buckling
 * @returns {string|null}
 */
export function bucklingAvailability(buckling) {
  if (!isRecord(buckling)) return t('struct.auto.46ed9481de')
  if (buckling.modesOmitted === true) {
    const reason =
      typeof buckling.modesOmittedReason === 'string' ? buckling.modesOmittedReason.trim() : ''
    return reason === ''
      ? t('struct.auto.e7dacd66f7')
      : reason
  }
  const modes = Array.isArray(buckling.modes) ? buckling.modes : []
  if (modes.length === 0) {
    return t('struct.auto.b4bfff0305')
  }
  return null
}

/**
 * 按模态源类型取可用性，供结果步下拉与视口共用。
 *
 * @param {unknown} data 已归一化的模态/屈曲结果
 * @param {'modal'|'buckling'} modeKind
 * @returns {string|null}
 */
export function modeSourceAvailability(data, modeKind) {
  return modeKind === 'buckling' ? bucklingAvailability(data) : modeAvailability(data)
}

/**
 * 可选的阶次数：取频率与振型向量的较大者。
 *
 * 为什么不是只看 `frequencies`：结果可能只序列化了振型而缺频率（标签就不写
 * Hz），只看频率会把"有振型但没频率"的结果全部隐藏；反过来只看 modes 又会
 * 丢掉"只有频率摘要"的阶次。取较大者最不丢信息。
 *
 * @param {unknown} modal
 * @returns {number} 非负整数
 */
export function modeCount(modal) {
  if (!isRecord(modal)) return 0
  const frequencies = Array.isArray(modal.frequencies) ? modal.frequencies.length : 0
  const modes = Array.isArray(modal.modes) ? modal.modes.length : 0
  // 屈曲结果没有频率，用同列表的 `factors` 表示阶数；统一按三者的最大长度取，
  // 避免为模态/屈曲各写一份"有几阶"的判断。
  const factors = Array.isArray(modal.factors) ? modal.factors.length : 0
  return Math.max(frequencies, modes, factors)
}

/**
 * 第 `order` 阶频率（Hz）；缺失/非有限数返回 `undefined`（标签里就不写 Hz）。
 *
 * @param {unknown} modal
 * @param {number} order 1 起的阶次
 * @returns {number | undefined}
 */
export function modeFrequency(modal, order) {
  if (!isRecord(modal) || !Number.isInteger(order) || order < 1) return undefined
  const frequencies = Array.isArray(modal.frequencies) ? modal.frequencies : []
  const value = frequencies[order - 1]
  return isFiniteNumber(value) && value >= 0 ? value : undefined
}

/**
 * 第 `order` 阶屈曲因子；缺失 / 非有限值返回 `undefined`（不补 0）。
 *
 * @param {unknown} buckling
 * @param {number} order 1 起
 * @returns {number|undefined}
 */
export function modeFactor(buckling, order) {
  if (!isRecord(buckling) || !Number.isInteger(order) || order < 1) return undefined
  const factors = Array.isArray(buckling.factors) ? buckling.factors : []
  const value = factors[order - 1]
  return isFiniteNumber(value) ? value : undefined
}

/**
 * 提示条文案：`第 2 阶振型：f = 3.417 Hz，按最大幅值归一化显示（原始幅值无量纲）`。
 *
 * 未收敛时补一句；`converged` 缺失按"未收敛"处理（与求解器
 * `modalOutcomeOf` 的口径一致：不把 undefined 说成收敛）。
 *
 * @param {unknown} modal
 * @param {number} order
 * @returns {string}
 */
export function modePromptText(modal, order) {
  const base = t('struct.auto.b72dff2ab7', { p0: String(order) })
  const frequency = modeFrequency(modal, order)
  const frequencyText = frequency === undefined ? '' : `：f = ${formatReadout(frequency, { digits: 3 })} Hz`
  const converged = isRecord(modal) && modal.converged === true
  return (
    t('struct.auto.73f972621e', { p0: base, p1: frequencyText }) +
    (converged ? '' : t('struct.auto.9f780ca304'))
  )
}

/**
 * 振型切换成功的 **toast 短文案**（`第 1 阶振型：f = 8.200 Hz`）。
 *
 * 为什么不再把 `modePromptText()` 的完整说明写进回声：结果页回声已经改走
 * 顶部居中的单行 pill（`bio-viewport` 的 `overlay.ts`，最宽 360px），完整说明会被省略号截掉，
 * 反而看不到阶次与频率。归一化说明仍由画布图例（`struct.viewport.legend.mode`）
 * 与色标标题承担；未收敛警告由工作台结果面板的
 * `workbench.results.modal-unconverged` 承担，信息没有丢。
 *
 * 实现上从完整文案**截到第一个逗号**，不另写一套阶次/频率拼接：避免与
 * `modePromptText()` 的口径（缺频率不编造 Hz）漂移，也不再新增中文字面量。
 *
 * 放在本模块（而不是 `mode-commands.js`）：它是 `modePromptText()` 的纯文本
 * 变体，不依赖 store / 功能区；统一下拉（「振型 第 n 阶」）选中后直接用这份
 * 短文案，测试也直接测它。本模块只依赖 `display-number.js`，引用关系简单。
 *
 * @param {unknown} modal
 * @param {number} order 1 起的阶次
 * @returns {string}
 */
export function modeToastText(modal, order) {
  const full = modePromptText(modal, order)
  const cut = full.indexOf('，')
  return cut === -1 ? full : full.slice(0, cut)
}

/**
 * 屈曲模态提示条文案；没有因子时只说阶次，不伪造 λ。
 *
 * @param {unknown} buckling
 * @param {number} order
 * @returns {string}
 */
export function bucklingToastText(buckling, order) {
  const base = t('struct.auto.ce8a5a1f53', { p0: String(order) })
  const factor = modeFactor(buckling, order)
  return factor === undefined ? base : `${base}：λ = ${formatReadout(factor, { digits: 3 })}`
}

/**
 * 取第 `order` 阶**原始**振型向量（未归一化）。
 *
 * 只做"有没有 / 阶次在不在 / 是不是向量"三件事；长度与有限性由
 * {@link normalizeModeDisplacements} / {@link modeComponentValues} 统一校验，
 * 避免两处各写一套规则。
 *
 * @param {unknown} modal
 * @param {number} order
 * @returns {{ values: ArrayLike<number> } | { error: string }}
 */
export function modeShape(modal, order) {
  const unavailable = modeAvailability(modal)
  if (unavailable !== null) return { error: unavailable }
  if (!Number.isInteger(order) || order < 1) {
    return { error: t('struct.auto.4a5b4add8c', { p0: String(order) }) }
  }
  const modes = /** @type {unknown[]} */ (modal.modes)
  if (order > modes.length) {
    return {
      error: t('struct.auto.823fa010bb', { p0: String(order), p1: String(modes.length) }),
    }
  }
  const vector = modes[order - 1]
  if (!isVector(vector)) {
    return { error: t('struct.auto.07d3243a81', { p0: String(order) }) }
  }
  return { values: /** @type {ArrayLike<number>} */ (vector) }
}

/**
 * 从"振型向量长度 ÷ 结点数"反推每结点自由度数。
 *
 * 为什么需要：`modal` 也可能来自 `/api/struct/state` 快照，而 `/api/solve`
 * 的 `dofs` 还没到时没有权威值。硬编码 6 会把 3 自由度模型的振型误判成
 * "长度不符"（长度 3N ≠ N × 6），于是明明有数据却画不出来。
 *
 * @param {unknown} vectorLength 振型向量长度
 * @param {unknown} nodeCount 结点数
 * @returns {number | undefined} 2 / 3 / 6 之一；除不尽或不是常见值返回 `undefined`
 */
export function inferDofs(vectorLength, nodeCount) {
  if (!Number.isInteger(vectorLength) || !Number.isInteger(nodeCount) || nodeCount <= 0) {
    return undefined
  }
  if (vectorLength % nodeCount !== 0) return undefined
  const dofs = vectorLength / nodeCount
  return dofs === 2 || dofs === 3 || dofs === 6 ? dofs : undefined
}

/**
 * 振型向量与 "结点数 × 自由度" 的长度是否对得上。
 *
 * @param {unknown} vector
 * @param {unknown} dofs
 * @param {unknown} nodeCount
 * @returns {string | null} 不匹配时返回**可操作**原因
 */
export function modeShapeMismatch(vector, dofs, nodeCount) {
  if (!isVector(vector)) return t('struct.auto.d56bf66fc7')
  if (!Number.isInteger(dofs) || dofs < TRANSLATION_DOFS) {
    return (
      t('struct.auto.b9b39098c8', { p0: String(dofs) }) +
      t('struct.auto.c0205a974b', { p0: String(TRANSLATION_DOFS) })
    )
  }
  if (!Number.isInteger(nodeCount) || nodeCount < 0) {
    return t('struct.auto.fc4458dfcd', { p0: String(nodeCount) })
  }
  const expected = nodeCount * dofs
  if (vector.length !== expected) {
    return (
      t('struct.auto.6b203cb6fc', { p0: String(vector.length), p1: String(nodeCount) }) +
      t('struct.auto.fea5de887c', { p0: String(dofs), p1: String(expected) })
    )
  }
  return null
}

/**
 * 按**最大平动幅值**归一化振型向量（纯函数）。
 *
 * 目标约定：返回数组里所有结点的 `max|u|` 恰好等于 `targetAmplitude`；
 * 转动分量按同一比例缩放（Hermite 切线要用）。长度不符 / 出现非有限数 /
 * 全为 0 都返回**显式错误**（调用方把它写进画布提示，不画假图）。
 *
 * @param {unknown} vector 原始振型（长度 = dofs × 结点数）
 * @param {number} dofs 每结点自由度数（2/3/6）
 * @param {number} nodeCount 结点总数
 * @param {number} targetAmplitude 目标最大平动幅值（米）
 * @param {{ label?: string }} [options] `label` 用于错误前缀（如 `第 2 阶振型`）
 * @returns {{
 *   error: null, displacements: number[], maxAmplitude: number,
 *   targetAmplitude: number, scale: number,
 * } | { error: string }}
 */
export function normalizeModeDisplacements(
  vector,
  dofs,
  nodeCount,
  targetAmplitude,
  options = {},
) {
  const source = isRecord(options) ? options : {}
  const label = typeof source.label === 'string' && source.label !== '' ? source.label : t('struct.auto.0e8274f619')
  const mismatch = modeShapeMismatch(vector, dofs, nodeCount)
  if (mismatch !== null) return { error: `${label}：${mismatch}` }
  if (!isFiniteNumber(targetAmplitude) || !(targetAmplitude > 0)) {
    return { error: t('struct.auto.9961144c71', { p0: label, p1: String(targetAmplitude) }) }
  }

  const size = vector.length
  let maxAmplitude = 0
  for (let index = 0; index < nodeCount; index += 1) {
    const offset = index * dofs
    const ux = vector[offset]
    const uy = vector[offset + 1]
    const uz = vector[offset + 2]
    if (!isFiniteNumber(ux) || !isFiniteNumber(uy) || !isFiniteNumber(uz)) {
      return {
        error: t('struct.auto.e7bad71a1e', { p0: label, p1: String(index + 1) }),
      }
    }
    const magnitude = Math.hypot(ux, uy, uz)
    if (magnitude > maxAmplitude) maxAmplitude = magnitude
  }
  if (!(maxAmplitude > 0)) {
    return { error: t('struct.auto.4504754334', { p0: label }) }
  }

  const scale = targetAmplitude / maxAmplitude
  const displacements = new Array(size)
  for (let index = 0; index < size; index += 1) {
    const value = vector[index]
    if (!isFiniteNumber(value)) {
      return {
        error: t('struct.auto.c4e82c053b', { p0: label, p1: String(index + 1) }),
      }
    }
    displacements[index] = value * scale
  }
  return { error: null, displacements, maxAmplitude, targetAmplitude, scale }
}

/**
 * 每个结点的**主方向分量**（带符号）：`|ux| / |uy| / |uz|` 中最大者的值。
 *
 * 并列时按 `ux → uy → uz` 的固定顺序取，保证同一份数据每次着色一致
 * （否则同一帧重画可能出现颜色跳变）。坏结点写 `NaN` 而不是补 0：
 * 补 0 会在色标上显示"这里没动"，是错误结论。
 *
 * @param {unknown} vector 原始振型（长度 = dofs × 结点数）
 * @param {number} dofs
 * @param {number} nodeCount
 * @returns {number[] | undefined} 长度 = nodeCount；长度/自由度非法时 `undefined`
 */
export function modeComponentValues(vector, dofs, nodeCount) {
  if (modeShapeMismatch(vector, dofs, nodeCount) !== null) return undefined
  const values = new Array(nodeCount)
  for (let index = 0; index < nodeCount; index += 1) {
    const offset = index * dofs
    const ux = vector[offset]
    const uy = vector[offset + 1]
    const uz = vector[offset + 2]
    if (!isFiniteNumber(ux) || !isFiniteNumber(uy) || !isFiniteNumber(uz)) {
      values[index] = Number.NaN
      continue
    }
    const ax = Math.abs(ux)
    const ay = Math.abs(uy)
    const az = Math.abs(uz)
    // 严格大于才换：并列时保留先出现的分量（ux 优先），结果可复现。
    let dominant = ux
    let largest = ax
    if (ay > largest) {
      dominant = uy
      largest = ay
    }
    if (az > largest) dominant = uz
    values[index] = dominant
  }
  return values
}

/**
 * 振型着色值：与变形图共用同一套模式（`store.deformationContour`）。
 *
 * - `magnitude`：每结点归一化后的平动幅值 `|u|`（非负，顺序色阶）；
 * - `ux` / `uy` / `uz`：归一化后的带符号分量（对称发散色阶，0 在色标中点）。
 *
 * 为什么由调用方传**归一化后**的向量：振型原始幅值无量纲且缩放任意，色标
 * 数值应和画出来的形状同一尺度；调用方（视口）先按最大幅值归一化，再取色值。
 *
 * 与 `modeComponentValues` 一样：坏结点写 `NaN`（不补 0，`contourRange` 会
 * 跳过并计入 `skipped`）；长度/自由度不合法或模式未知返回 `undefined`，
 * 由调用方显式提示。
 *
 * @param {unknown} vector 归一化后的振型（长度 = dofs × 结点数）
 * @param {number} dofs
 * @param {number} nodeCount
 * @param {string} [contour] `'magnitude' | 'ux' | 'uy' | 'uz'`（其他值 → undefined）
 * @returns {{ values: number[], mode: string } | undefined}
 */
export function modeContourValues(vector, dofs, nodeCount, contour = 'magnitude') {
  const mode = typeof contour === 'string' && contour !== '' ? contour : 'magnitude'
  /** 分量模式 → 平动分量下标；幅值模式不在其中。 */
  const componentIndex = mode === 'ux' ? 0 : mode === 'uy' ? 1 : mode === 'uz' ? 2 : -1
  if (mode !== 'magnitude' && componentIndex === -1) return undefined
  if (modeShapeMismatch(vector, dofs, nodeCount) !== null) return undefined
  const values = new Array(nodeCount)
  for (let index = 0; index < nodeCount; index += 1) {
    const offset = index * dofs
    if (mode === 'magnitude') {
      const ux = vector[offset]
      const uy = vector[offset + 1]
      const uz = vector[offset + 2]
      values[index] =
        isFiniteNumber(ux) && isFiniteNumber(uy) && isFiniteNumber(uz)
          ? Math.hypot(ux, uy, uz)
          : Number.NaN
      continue
    }
    const value = vector[offset + componentIndex]
    values[index] = isFiniteNumber(value) ? value : Number.NaN
  }
  return { values, mode }
}

/**
 * 屈曲数据的提示文案；没有屈曲数据时 `null`。
 *
 * 当前契约 `buckling` 只有 `factors`（+ 参考工况），**没有模态向量**——所以
 * 只做提示、不做屈曲视图。文案必须说清"为什么没有图"，否则用户会以为功能
 * 没接上。
 *
 * @param {unknown} buckling
 * @returns {string | null}
 */
export function bucklingNote(buckling) {
  if (!isRecord(buckling) || !Array.isArray(buckling.factors)) return null
  const factors = buckling.factors.filter(isFiniteNumber)
  if (factors.length === 0) return null
  const smallest = Math.min(...factors)
  const referenceCase =
    typeof buckling.referenceCase === 'string' && buckling.referenceCase.trim() !== ''
      ? buckling.referenceCase.trim()
      : null
  return (
    t('struct.auto.0dfaa09f53', { p0: String(factors.length), p1: formatReadout(smallest, { digits: 3 }) }) +
    (referenceCase === null ? '' : t('struct.auto.e3250752c1', { p0: referenceCase })) +
    t('struct.auto.114bd2da57')
  )
}

/**
 * 「振型」按钮在无振型数据时的提示：模态原因 +（若有）屈曲说明。
 *
 * 线性静力结果 → 只返回 `当前结果没有模态数据（先做模态分析）`（验收要求的
 * 原文）；纯屈曲结果 → 再补一句"屈曲只有因子、没有模态向量"。
 *
 * @param {unknown} modal
 * @param {unknown} [buckling]
 * @returns {string | null} 有振型数据时 `null`
 */
export function modeUnavailablePrompt(modal, buckling) {
  const reason = modeAvailability(modal)
  if (reason === null) return null
  const bucklingText = bucklingNote(buckling)
  return bucklingText === null ? reason : `${reason}；${bucklingText}`
}

/**
 * 把服务端的 `modal` 收敛成前端可安全消费的形状。
 *
 * 只做**轻量**校验，不深拷贝振型数组（一个 30 阶 × 6 万自由度的结果约
 * 14 MB，二次拷贝没有收益）：`modes` 里的数组按引用保留，非数组条目换成
 * 空数组（阶次不偏移，交给长度校验显式报错）。
 *
 * @param {unknown} raw
 * @returns {{
 *   frequencies: number[], eigenvalues: number[], modes: (number[]|ArrayLike<number>)[],
 *   massParticipation: unknown[], converged: boolean, modesOmitted: boolean,
 *   modesOmittedReason: string,
 * } | null} 畸形输入返回 `null`（= 没有模态数据）
 */
export function normalizeModal(raw) {
  if (!isRecord(raw)) return null
  const frequencies = Array.isArray(raw.frequencies)
    ? raw.frequencies.map((value) => (isFiniteNumber(value) ? value : Number.NaN))
    : []
  const eigenvalues = Array.isArray(raw.eigenvalues)
    ? raw.eigenvalues.map((value) => (isFiniteNumber(value) ? value : Number.NaN))
    : []
  // 不 filter：过滤会让第 3 个坏振型挤成第 2 阶，阶次与频率错位。
  const modes = Array.isArray(raw.modes)
    ? raw.modes.map((mode) => (isVector(mode) ? mode : []))
    : []
  return {
    frequencies,
    eigenvalues,
    modes,
    // 参与比是可选扩展；当前界面不消费，保留原样避免以后改契约又动 store。
    massParticipation: Array.isArray(raw.massParticipation) ? raw.massParticipation : [],
    // 缺失按未收敛处理（与求解器口径一致），不把 undefined 说成收敛。
    converged: raw.converged === true,
    modesOmitted: raw.modesOmitted === true,
    modesOmittedReason:
      typeof raw.modesOmittedReason === 'string' ? raw.modesOmittedReason : '',
  }
}

/**
 * 把服务端的 `buckling` 收敛成前端可安全消费的形状（包含模态向量）。
 *
 * @param {unknown} raw
 * @returns {{
 *   factors: number[], modes: (number[]|ArrayLike<number>)[], referenceCase: string,
 *   modesOmitted: boolean, modesOmittedReason: string,
 * } | null}
 */
export function normalizeBuckling(raw) {
  if (!isRecord(raw)) return null
  const factors = Array.isArray(raw.factors)
    ? raw.factors.map((value) => (isFiniteNumber(value) ? value : Number.NaN))
    : []
  const modes = Array.isArray(raw.modes)
    ? raw.modes.map((mode) => (isVector(mode) ? mode : []))
    : []
  return {
    factors,
    modes,
    referenceCase: typeof raw.referenceCase === 'string' ? raw.referenceCase : '',
    modesOmitted: raw.modesOmitted === true,
    modesOmittedReason:
      typeof raw.modesOmittedReason === 'string' ? raw.modesOmittedReason : '',
  }
}
