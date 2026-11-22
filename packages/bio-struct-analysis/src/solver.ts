import type { AnalysisType } from './document.ts'
import type { AnalysisModel } from './model.ts'

/**
 * 求解器服务契约。
 *
 * 求解器是**可替换**的：femrs、YJK、自研内核……
 * 因此模型插件只依赖本接口，不依赖任何具体求解器。
 *
 * 服务的 ctx 槽位名见 {@link STRUCT_SOLVER_SLOT}。
 *
 * > **为什么这个接口不在平台核心里？**
 * > 求解的载荷是结构域的分析模型 IR，核心里没有"结点/单元"的概念
 * > （[ADR-0001](../../../../docs/adr/0001-federated-discipline-models.md)）。
 * > 通用机制（服务槽位、依赖注入）由 Cordis 提供，接口本身属结构域。
 */

/** 求解器服务占用的 ctx 槽位名。 */
export const STRUCT_SOLVER_SLOT = 'structSolver'

/** 求解选项。 */
export interface SolveOptions {
  /** 只解指定工况；不指定则解全部工况。 */
  readonly caseName?: string
  /** 超时（毫秒）。超时应当由宿主强制中断，而不是让求解器自己放弃。 */
  readonly timeoutMs?: number
}

/**
 * 结果溯源信息。
 *
 * 进入计算书与图纸的每个数值都必须能说清"从哪来"——
 * 这是工程可追溯性的机器可读形式，也是审查与存档的硬要求。
 */
export interface Provenance {
  /** 求解器标识。 */
  readonly solverId: string
  /** 求解器版本。 */
  readonly solverVersion: string
  /** 内核版本（如 femrs 的 `KERNEL_VERSION`）。 */
  readonly kernelVersion?: string
  /** 输入模型的哈希——同样的输入必然得到同样的哈希。 */
  readonly inputHash: string
  /** 派生规则指纹（若模型由工程模型派生而来）。 */
  readonly derivationFingerprint?: string
  /** 本次计算用到的单元类型。 */
  readonly elementTypes: readonly string[]
  /** 收敛残差。 */
  readonly residual?: {
    readonly max: number
    readonly norm: number
  }
  /** 求解器代码的哈希。 */
  readonly codeHash?: string
  /** 求解时刻（ISO-8601）。 */
  readonly timestamp: string
  /** 引用的规范版本，如 `GB50009-2012`。 */
  readonly standards?: readonly string[]
}

/**
 * 一个单元端力分量的坐标口径。
 *
 *  - `'local'`：**单元局部坐标**下的端力/端力矩（frame3d 的 12 元组，
 *    可直接用于应力恢复）；
 *  - `'global'`：**全局节点分量**（壳 / 共旋梁柱 / 共旋桁架等没有"局部转角
 *    坐标系"的单元，内核只导出全局分量；元组长度 = 该单元的自由度数）。
 *
 * 口径是**逐单元**的属性，不是整张表的属性——同一份线性结果里可以两种都有。
 */
export type ElementEndForceBasis = 'local' | 'global'

/**
 * 逐单元**端力表**（CSR 式，切段与单元 id 一一对应）。
 *
 * 端力是**结果**，不进文档层、也不参与 `inputHash`：它与位移/反力一样，
 * 按 `Provenance.inputHash` 绑定到那一次输入。
 *
 * ## 每个单元的口径可能不同（**不要假设全表同一口径**）
 *
 * 这张表按单元类型存放各自的内核输出，线性模型里最常见的就是**梁 + 板混合**：
 *
 *  - `frame3d` → `bases[i] = 'local'`，12 元组 `[u,v,w,rx,ry,rz] × 2`；
 *  - `shell4` → `bases[i] = 'global'`，24 元组（4 结点 × 6 全局分量）。
 *
 * 因此**必须逐单元读 {@link bases} 与 {@link types} 再解释数值**；按"整表都是
 * 局部 12 元组"去读壳的段，会得到完全错误的应力且不会报错。这也是消费者
 * （包络 / 应力 / 工具摘要）要显式跳过或拒绝异口径单元、而不是静默按局部读的原因。
 *
 * ## 一致性不变量（由**求解器产出点**保证；消费方仍须校验）
 *
 *  - `offsets.length === elementIds.length + 1`，首元素恒为 0、末元素 = `values.length`；
 *  - `bases.length === elementIds.length` 且 `types.length === elementIds.length`
 *    （四者逐单元一一对应，`bases[i]` / `types[i]` 描述 `elementIds[i]` 那一段）；
 *  - `types[i]` 是该单元的单元类型标识（如 `'frame3d'` / `'shell4'`），
 *    与 `AnalysisElement.type` 一致。
 *
 * 这些不变量由生产端负责（femrs 适配层在拼表时按模型单元逐个填 `bases/types`，
 * 并拒绝内核返回未知单元 id）。消费方仍要校验长度：结果也可能来自外部缓存或
 * 第三方求解器，长度错位的表会把 A 单元的口径标到 B 单元上。
 *
 * ## 符号约定（仅对 `bases[i] === 'local'` 的 frame3d 段成立）
 *
 * 内核的约定是 `local = T · f_int`，其中 `f_int = K·u − f_equiv`，
 * 即 **节点作用在单元上的力/力矩**；单元作用在节点上的力取其相反数。
 *
 * 单元的自由度排布是 `[u, v, w, rx, ry, rz] × 2`（i 端在前、j 端在后），
 * 所以 frame3d 的元组长度是 12。各物理量的取法：
 *
 *  - 轴力 `N = −local[0] = +local[6]`（**拉为正**）；
 *  - 扭矩 `T = −local[3] = +local[9]`；
 *  - `local[1]/[2]`：i 端沿**局部 y / z** 的剪力（分别对应绕 z / y 弯曲）；
 *  - `local[4]/[5]`：i 端绕**局部 y / z** 的端力矩，j 端对应 `local[10]/[11]`。
 *
 * ⚠️ 端弯矩按**局部坐标轴右手定则**理解：不同弯曲平面内"正负"的物理含义不同，
 * 因此本仓的端弯矩摘要按**绝对值**取最大（见工具表），验算时请取绝对值并配合轴力符号。
 * 另外，i / j 两端的**力**分量等值反号（单元力平衡），但两端的**端弯矩**是各自截面的
 * 弯矩值，一般不相等（差一个剪力 × 跨度），不要当成"同一对数取反"。
 *
 * > `bases[i] === 'global'` 的段**没有局部转角坐标**：分量是全局节点力/力矩
 * > （`Σ相邻单元端力 = 外荷载`），不能套用上面的 frame3d 分量表。
 */
export interface ElementLocalEndForces {
  /** 端力按单元顺序拼接；第 `i` 段 = `values[offsets[i]..offsets[i+1])`。 */
  readonly values: Float64Array
  /** CSR 偏移，长度 = 单元数 + 1，首元素恒为 0、末元素 = `values.length`。 */
  readonly offsets: Uint32Array
  /** 第 `i` 段对应的单元 id（顺序与求解器模型中的单元顺序一致）。 */
  readonly elementIds: Uint32Array
  /** 每个单元的端力口径；长度 = `elementIds.length`（与切段一一对应）。 */
  readonly bases: readonly ElementEndForceBasis[]
  /** 每个单元的单元类型（`'frame3d'` / `'shell4'` / …）；长度 = `elementIds.length`。 */
  readonly types: readonly string[]
}

/**
 * 组合端力被**整条**跳过的标记。
 *
 * 它不是"端力为零"：出现它意味着这条组合结果**没有** `localEndForces`，
 * 而且原因是某些来源工况根本没有端力。缺端力时按 0 参与叠加会得到
 * "部分真实 + 部分为零"的假端力，看起来完整、实际把"没算"当成了"内力为零"——
 * 因此宁可整条不给，并在这里留下可查询的原因。
 */
export interface LocalEndForcesOmission {
  /** 可操作的原因：缺什么、为什么不能按 0 叠加、下一步该做什么。 */
  readonly reason: string
  /** 缺少局部端力的来源工况名（即组合 `factors` 的键）。 */
  readonly sourceCases: readonly string[]
}

/** 单个工况或组合的求解结果。 */
export interface CaseResult {
  /** 全局位移。 */
  readonly displacements?: Float64Array
  /** 支座反力。 */
  readonly reactions?: Float64Array
  /**
   * **弹簧支座反力**（按模型自由度排列的全局数组）。
   *
   * 口径（抄自 femrs 内核 rustdoc，不是本仓自创）：
   *  - `springForces[d] = k·u`：**结构作用在弹簧/地面上的力**，与位移同号；
   *  - 它出现在 `reactions` 里时是 `−k·u`（地面经弹簧作用在结构上的力，
   *    与固定支座反力同口径）；两者**反号**，设计上取哪个必须写明；
   *  - 只有挂了弹簧的自由度非零，其余分量恒为 0。
   *
   * 单位随自由度：平动 N、转动 N·m。
   *
   * **缺省 = 求解器没有导出该字段**（旧产物 / 替身模块），不是"弹簧力为零"。
   * 线性静力（及其组合结果）、P-Δ、几何非线性静力、弧长法**末态**都会给出
   * 它——内核自 `ffa6890` 起这些装配全部包含节点弹簧（弧长法读
   * `finalSpringForces`，适配层映射到本字段）。
   */
  readonly springForces?: Float64Array
  /**
   * **集中质量数组**（femrs 的 `lumped_mass`：材料密度 × 体积；每个结点的
   * 每个平动方向各存一份，转动分量为 0）。
   *
   * ## 质量**不参与组合的线性叠加**
   *
   * 质量是模型的**固有属性**，与施加了哪些荷载、组合系数是多少都无关：同一个
   * 模型的所有工况、所有组合，`mass` 必须逐分量相同。因此组合结果的 `mass`
   * 直接取来源工况的那一份，**不是** `Σ 系数 × mass`——按系数叠加会把
   * `1.2×恒载 + 1.4×风载` 的 5900 kg 报成 2.6 × 5900 kg 的假质量。
   *
   * 组合时的三条规矩（由求解器在 `#superpose` 里执行）：
   *
   *  - 各来源 `mass` 不一致 → **显式失败**（同一模型不同工况的质量不一致，
   *    说明求解器或模型有问题，或这些结果不是同一模型的同一次求解）；
   *  - 所有来源都缺 `mass` → 组合也**不给** `mass`（缺省，不补 0）；
   *  - 只有部分来源缺 `mass` → **显式失败**：无法确认组合的质量与其余来源
   *    同属一个模型，不拿有值的那一份凑合。
   *
   * 缺省 = 求解器没有导出该字段，**不是"模型没有质量"**（数组全 0 才表示
   * 模型没有赋质量）。消费方若用质量做后续判断，必须先区分这两件事。
   */
  readonly mass?: Float64Array
  /**
   * 逐单元**端力表**（与单元 id 一一对应；名字里的"local"是历史命名）。
   *
   * ⚠️ 表内**逐单元**带口径：每段用 `bases[i]` / `types[i]` 判断，
   * **禁止假设整表都是局部 12 元组**。线性模型里梁 + 板混合时：
   *  - `frame3d` 段 = 局部坐标（`bases[i] = 'local'`，12 元组）；
   *  - `shell4` 段 = **全局节点分量**（`bases[i] = 'global'`，24 元组）。
   *
   * 壳端力仍留在这张表内（而不是挪进 {@link CaseResult.globalEndForces}），
   * 是因为它们属于**同一次线性求解、同一套可叠加的工况结果**；区分它们是
   * **单元口径**问题，由 `bases/types` 表达，消费者按单元跳过即可。
   * 这与非线性参考工况的 `globalEndForces` 不是同一个概念——后者的整条结果
   * 都产生在另一条分析路径上，不能按工况叠加（见该字段的说明）。
   *
   * **缺省 = 没有端力，不是端力为零**。旧求解器（或早于端力导出的缓存）不会返回它；
   * 组合结果若因来源缺端力而整条跳过，会同时带 {@link CaseResult.localEndForcesOmission}。
   */
  readonly localEndForces?: ElementLocalEndForces
  /**
   * **几何非线性参考工况**的逐单元端力（口径由**逐单元**的 `bases` / `types` 给出：
   * 共旋梁柱/桁架为全局节点分量、集中塑性铰为局部 12 元组，**不是整表一律全局**）。
   *
   * 为什么它必须是**另一套字段**，而不是并进 {@link CaseResult.localEndForces}：
   *
   *  1. **非线性不按工况叠加**：结果是"参考荷载从 0 加载到 1"的终态，没有
   *     "逐工况线性组合"这回事；混进线性端力表会让组合叠加按错误的语义使用它；
   *  2. **共旋局部系随构形变**：共旋梁柱/桁架的局部坐标系在变形后的构形上，
   *     内核只导出**全局节点分量**（`Σ相邻单元端力 = 外荷载`）。用未变形的局部轴
   *     去解释这些分量会给出错误的应力；要局部内力，需要内核按变形后构形给坐标。
   *
   * 因此本字段的 `bases` **逐单元**给出（`types` 同）：
   * - 共旋梁柱/桁架 → `'global'`（局部系随构形变，内核只给全局分量）；
   * - **集中塑性铰单元（`frame3d-plastic`）→ `'local'`**：它是小位移材料非线性，
   *   局部坐标与线性的 `frame3d` 同口径（12 元组），可以做局部元组解释与应力恢复。
   *
   * ⚠️ 所以**不要**假设"非线性结果的端力一定全是全局"——必须逐单元读 `bases`
   * （与线性表同一规矩）。**缺省 = 求解器没有导出非线性端力**（旧产物/替身），
   * 不是"端力为零"。
   *
   * ⚠️ 与线性结果里的壳端力区分清楚：线性的壳端力是
   * `localEndForces` 表内 `bases[i] = 'global'` 的**段**（同一次可叠加的求解），
   * 本字段是**整条非线性参考工况**的端力。二者都叫"全局分量"，但所属分析路径、
   * 能否叠加、能否做组合都不同，不要合并成一个概念。
   */
  readonly globalEndForces?: ElementLocalEndForces
  /**
   * 组合叠加时端力被整条跳过的可查询标记；只有"该有端力却没给成"时出现。
   *
   * 单独看一个工况时不会出现它（那个工况压根没有端力，缺省就够表达了）；
   * 它存在的意义是让"组合没有端力"与"组合端力恰好全为 0"可被机器区分。
   */
  readonly localEndForcesOmission?: LocalEndForcesOmission
}

/* ─────────────────── 统一端力入口（局部元组解释） ─────────────────── */

/** 被 {@link localBasisEndForces} 过滤掉的一段端力：是哪一段、口径是什么、为什么不能用。 */
export interface LocalBasisEndForceSkip {
  /** 单元 id。 */
  readonly elementId: number
  /** 该段的端力口径（`'global'` 表示全局节点分量；冲突段为被忽略的那一段的口径）。 */
  readonly basis: string
  /** 该段的单元类型（取自端力表的 `types`，不是从模型猜的）。 */
  readonly type: string
  /** 可读原因：为什么不能做局部元组解释。 */
  readonly reason: string
}

/** {@link localBasisEndForces} 的结果。 */
export interface LocalBasisEndForcesResult {
  /**
   * 过滤并重写 CSR 后的端力表：只含 `bases[i] === 'local'` 的段。
   *
   * 有任一**结构自洽**的来源时给出（即使过滤后一个段都不剩，也会给一张空表：
   * `elementIds` 为空、`offsets = [0]`）——这样调用方能区分"来源存在但全是全局
   * 分量"与"来源根本不存在"。
   */
  readonly table?: ElementLocalEndForces
  /** 被过滤掉的段及原因（异口径、两表冲突、同表重复段……），供诊断文案使用。 */
  readonly skipped: readonly LocalBasisEndForceSkip[]
  /**
   * 没有任何可用来源时的说明（两个字段都缺省，或仅有的来源结构不可信）。
   *
   * 有任一结构自洽的来源时为 `undefined`。
   */
  readonly missing?: string
}

/**
 * 取"可做局部元组解释"的端力表——下游（应力 / 包络 / 工具摘要）的**唯一入口**。
 *
 * 为什么需要它：端力有**两个来源**，消费方各读一个字段是审计出的真实缺陷——
 *  - {@link CaseResult.localEndForces}：线性路径。表内 `bases` **逐单元**可能是
 *    `local`（frame3d）或 `global`（shell4/link）；
 *  - {@link CaseResult.globalEndForces}：非线性参考工况。共旋单元是 `global`，
 *    **集中塑性铰（`frame3d-plastic`）是 `local`**（局部 12 元组，与 frame3d 同口径）。
 *
 * 只读 `localEndForces` 会让塑性铰结果拿不到端力，而且报出来的原因还是错的
 * （"求解器没返回"——事实是返回了，只是在另一个字段）。把"取哪张表、怎么合并、
 * 哪些段不能用"收在一个函数里，消费方就不会各自漂移。
 *
 * ## 合并与过滤规则（每条都有测试钉住）
 *
 *  1. 逐来源校验结构（`offsets` 长度与首末、`bases/types` 与 `elementIds` 等长且取值合法、
 *     段边界不越界）。**结构不可信的来源整张跳过**，不按下标硬读；
 *  2. 只保留 `bases[i] === 'local'` 的段；`global` 段连同原因进 `skipped`
 *     （全局节点分量没有局部转角坐标，套 12 元组下标会得到错误内力且不报错）；
 *  3. 两表都存在时**按 elementId 合并**：同一 id 以 `localEndForces` 为准
 *     （它属于可叠加的线性结果），`globalEndForces` 的冲突段进 `skipped`；
 *  4. 过滤后**重写 CSR**：`offsets` 按保留下来的段重新累计，不能沿用原偏移，
 *     否则第一段被过滤后所有下标都会错位。
 *
 * 数值本身（NaN / Infinity）不在这里判：包络/应力需要各自给出领域内的原因。
 */
export function localBasisEndForces(caseResult: CaseResult): LocalBasisEndForcesResult {
  const skipped: LocalBasisEndForceSkip[] = []
  const problems: string[] = []
  const sources: { readonly field: string; readonly table: ElementLocalEndForces }[] = []

  // 顺序即优先级：localEndForces 在前，冲突时它赢。
  const candidates: readonly (readonly [string, ElementLocalEndForces | undefined])[] = [
    ['CaseResult.localEndForces', caseResult.localEndForces],
    ['CaseResult.globalEndForces', caseResult.globalEndForces],
  ]
  for (const [field, table] of candidates) {
    if (table === undefined) continue
    const problem = describeEndForceSourceProblem(field, table)
    if (problem !== undefined) {
      problems.push(problem)
      continue
    }
    sources.push({ field, table })
  }

  if (sources.length === 0) {
    return {
      skipped,
      missing:
        problems.length > 0
          ? problems.join('；')
          : 'CaseResult.localEndForces 与 CaseResult.globalEndForces 都缺省：' +
            '该结果没有端力（缺省 = 没有端力，不是端力为零）。',
    }
  }

  interface LocalSegment {
    readonly field: string
    readonly values: Float64Array
    readonly elementId: number
    readonly start: number
    readonly end: number
    readonly basis: ElementEndForceBasis
    readonly type: string
  }

  const keptById = new Map<number, LocalSegment>()
  const kept: LocalSegment[] = []

  for (const { field, table } of sources) {
    // 结构已校验：offsets.length === elementIds.length + 1，两次下标都在界内；
    // `!` 只为收窄 noUncheckedIndexedAccess。
    const count = table.elementIds.length
    for (let index = 0; index < count; index++) {
      const elementId = table.elementIds[index]!
      const start = table.offsets[index]!
      const end = table.offsets[index + 1]!
      const basis = table.bases[index]!
      const type = table.types[index]!
      if (basis !== 'local') {
        skipped.push({
          elementId,
          basis,
          type,
          reason: describeGlobalBasisSkip(elementId, basis, type),
        })
        continue
      }
      const previous = keptById.get(elementId)
      if (previous !== undefined) {
        skipped.push({
          elementId,
          basis,
          type,
          reason: describeConflictSkip(elementId, previous, { field, basis, type }),
        })
        continue
      }
      const segment: LocalSegment = { field, values: table.values, elementId, start, end, basis, type }
      keptById.set(elementId, segment)
      kept.push(segment)
    }
  }

  // 重写 CSR：过滤掉一段后，原 offsets 的绝对下标不再对应保留段。
  let total = 0
  for (const segment of kept) total += segment.end - segment.start
  const values = new Float64Array(total)
  const offsets = new Uint32Array(kept.length + 1)
  const elementIds = new Uint32Array(kept.length)
  const bases: ElementEndForceBasis[] = []
  const types: string[] = []
  let cursor = 0
  for (let index = 0; index < kept.length; index++) {
    const segment = kept[index]!
    offsets[index] = cursor
    elementIds[index] = segment.elementId
    bases.push(segment.basis)
    types.push(segment.type)
    for (let position = segment.start; position < segment.end; position++) {
      values[cursor] = segment.values[position]!
      cursor++
    }
  }
  offsets[kept.length] = cursor

  return { table: { values, offsets, elementIds, bases, types }, skipped }
}

/** 异口径段的可读原因。 */
function describeGlobalBasisSkip(elementId: number, basis: string, type: string): string {
  const label = `单元 ${elementId}（类型「${type}」，端力表 bases='${basis}'）`
  if (basis === 'global') {
    return (
      `${label} 的端力是**全局节点分量**，不是局部端力元组：` +
      '局部元组解释（12 元组下标 4/5/10/11 是端弯矩、6 是轴力）要求局部转角坐标，' +
      '全局节点力/力矩没有这层坐标；按局部 12 元组读会得到错误的内力且不会报错。' +
      '要局部内力，需要求解器按单元局部坐标（或变形后构形）给出端力。'
    )
  }
  return `${label} 的端力口径不可识别：只允许 'local' / 'global'。`
}

/** 两表冲突 / 同表重复段的可读原因（保留的是同 id 先出现的那一段）。 */
function describeConflictSkip(
  elementId: number,
  kept: { readonly field: string },
  ignored: { readonly field: string; readonly basis: string; readonly type: string },
): string {
  if (kept.field === ignored.field) {
    return (
      `单元 ${elementId} 在 ${ignored.field} 里出现多次（类型「${ignored.type}」）：` +
      'CSR 表要求每个单元恰好一段，重复段被忽略（保留先出现的一段）。'
    )
  }
  return (
    `单元 ${elementId} 同时出现在 ${kept.field} 与 ${ignored.field}（类型「${ignored.type}」）：` +
    '两表按 elementId 合并时以 CaseResult.localEndForces 为准，' +
    `${ignored.field} 的这一段被忽略。`
  )
}

/** 运行期可能来自外部缓存：字段可能缺失或不是数组，先做类型守卫再读。 */
interface RawEndForceTable {
  readonly values?: unknown
  readonly offsets?: unknown
  readonly elementIds?: unknown
  readonly bases?: unknown
  readonly types?: unknown
}

/** 是否为可按 length/下标读取的数值数组（`Float64Array` / `Uint32Array` / 普通数组）。 */
function isNumberArrayLike(value: unknown): value is ArrayLike<number> {
  // 只认"真的数值容器"：任意带 length 的对象（如 `{ length: 12 }`）读出来全是
  // undefined，写进 `Float64Array` 会变成 NaN——那比整表跳过更糟（看起来有值）。
  if (Array.isArray(value)) return true
  if (!ArrayBuffer.isView(value) || value instanceof DataView) return false
  // BigInt 端的 TypedArray 元素不是 number：按数值表解释会抛 TypeError。
  return !(value instanceof BigInt64Array) && !(value instanceof BigUint64Array)
}

/**
 * 一张端力表的结构自洽性；不可信时返回可读原因。
 *
 * 这里**不抛异常**：结果层要能带着原因继续（`missing`），而不是把一张外部缓存的
 * 坏表变成 TypeError。长度错位的 `bases/types` 最危险——它会把 A 单元的口径
 * 标到 B 单元上，所以整张表都不能用。
 */
function describeEndForceSourceProblem(
  field: string,
  table: ElementLocalEndForces,
): string | undefined {
  const raw = table as unknown as RawEndForceTable
  const { values, offsets, elementIds } = raw
  // 口径/类型必须是**数组**（旧缓存/第三方结果可能根本没有这两个字段）；
  // 先收窄成数组，后面才能按 elementIds 的下标逐个读。
  const bases = Array.isArray(raw.bases) ? raw.bases : undefined
  const types = Array.isArray(raw.types) ? raw.types : undefined
  if (!isNumberArrayLike(values) || !isNumberArrayLike(offsets) || !isNumberArrayLike(elementIds)) {
    return `${field} 的 values / offsets / elementIds 缺失或不是数值数组：无法解读端力表`
  }
  const elementCount = elementIds.length
  if (offsets.length !== elementCount + 1) {
    return (
      `${field} 的端力偏移长度 ${offsets.length} 与单元数 ${elementCount} 不符` +
      '（CSR 偏移长度必须是「单元数 + 1」）'
    )
  }
  if (bases === undefined || bases.length !== elementCount) {
    return (
      `${field} 的 bases 长度 ${String(bases?.length)} 与 elementIds 长度 ${elementCount} 不符` +
      "（每个单元必须恰好有一个口径标记（'local' / 'global'））"
    )
  }
  if (types === undefined || types.length !== elementCount) {
    return (
      `${field} 的 types 长度 ${String(types?.length)} 与 elementIds 长度 ${elementCount} 不符` +
      '（每个单元必须恰好有一个类型标记）'
    )
  }
  if (offsets[0] !== 0) {
    return `${field} 的端力偏移首元素为 ${String(offsets[0])}，应恒为 0`
  }
  for (let index = 0; index < elementCount; index++) {
    const basis: unknown = bases[index]
    if (basis !== 'local' && basis !== 'global') {
      return (
        `${field} 的 bases[${index}] = ${String(basis)} 非法：只允许 'local' / 'global'`
      )
    }
    const type: unknown = types[index]
    if (typeof type !== 'string' || type.length === 0) {
      return `${field} 的 types[${index}] 不是非空字符串（实际 ${String(type)}）`
    }
    const start = offsets[index]!
    const end = offsets[index + 1]!
    if (start > end) {
      return (
        `${field} 的端力偏移在单元 ${String(elementIds[index])} 处不单调` +
        `（${start} > ${end}）`
      )
    }
    if (end > values.length) {
      return (
        `${field} 的端力在单元 ${String(elementIds[index])} 处越界` +
        `（偏移 ${end} 超过端力数组长度 ${values.length}）`
      )
    }
  }
  if (offsets[elementCount] !== values.length) {
    return (
      `${field} 的端力数组长度 ${values.length} 与偏移末元素 ` +
      `${String(offsets[elementCount])} 不符`
    )
  }
  return undefined
}

/**
 * 模态分析结果。
 *
 * 频率与特征值、振型**同源同序**（第 k 阶一一对应，按特征值升序）。
 * 振型长度 = 模型总自由度数（`sum(nodes × dofs)`；被约束自由度为 0），
 * 每个振型已按质量归一化（`φᵀMφ = 1`，内核约定）。
 *
 * 这些是**结果**，不进文档、不参与 `inputHash`（与位移/反力一样按 provenance 绑定）。
 */
export interface ModalOutcome {
  /** 固有频率（Hz），升序。 */
  readonly frequencies: readonly number[]
  /** 特征值 `λ = ω²`（rad²/s²），与 {@link frequencies} 一一对应。 */
  readonly eigenvalues: readonly number[]
  /** 每阶振型（长度 = 总自由度数）。 */
  readonly modes: readonly Float64Array[]
  /**
   * 质量参与系数（各方向 `ratios` 与模态一一对应）。
   *
   * ⚠️ 当前**不提供**：femrs 内核没有导出它，本版也不自行拼一个近似口径——
   * 质量参与系数的"该不该包含转动质量、以哪一版规范口径为准"尚未定，
   * 编一个数比缺省更危险。缺省 = 求解器没有给出，不是"全为 0"。
   */
  readonly massParticipation?: readonly {
    readonly direction: 0 | 1 | 2
    readonly ratios: readonly number[]
  }[]
  /** 是否收敛。 */
  readonly converged: boolean
}

/**
 * 线性特征值屈曲结果。
 *
 * `factors[k]` 是第 k 阶屈曲因子：临界荷载 = 因子 × **参考工况**荷载。
 * 参考工况由求解器按 `SolveOptions.caseName`（或模型里唯一的工况）确定；
 * 多工况又没指定参考工况时必须显式失败，不能挑一个算。
 */
export interface BucklingOutcome {
  /** 屈曲因子（升序，只含正值）。 */
  readonly factors: readonly number[]
  /** 屈曲模态（长度 = 总自由度数；被约束自由度为 0）。 */
  readonly modes: readonly Float64Array[]
}

/**
 * 时程分析结果。
 *
 * 按**时间步**给出全局位移（及速度 / 加速度）历史，并附带一份逐自由度的
 * 峰值摘要。历史数组很大（步数 × 总自由度），只适合程序化后处理；
 * **工具表 / 界面摘要必须只读 {@link peak}**，不能把整条历史塞进上下文
 * （几万个数既读不出结论，也会挤掉真正有用的信息）。
 *
 * 历史是**结果**，不进文档、不参与 `inputHash`（与位移/反力一样按 provenance 绑定）。
 */
export interface TimeHistoryOutcome {
  /** 时间步长（s）。 */
  readonly dt: number
  /** 步数；历史长度 = `steps + 1`（含 t = 0）。 */
  readonly steps: number
  /** 每个时间点的时刻（s，升序，首项为 0）。 */
  readonly times: readonly number[]
  /**
   * 每个时间点的**全局位移**，`displacements[s].length = 模型总自由度数`。
   *
   * 被约束自由度的值恒为 0（全局数组按自由度扁平排列，与静力结果一致）。
   */
  readonly displacements: readonly Float64Array[]
  /** 每个时间点的全局速度；求解器不导出时缺省（缺省 ≠ 全为 0）。 */
  readonly velocities?: readonly Float64Array[]
  /** 每个时间点的全局加速度；求解器不导出时缺省。 */
  readonly accelerations?: readonly Float64Array[]
  /**
   * 能量摘要。
   *
   * ⚠️ 当前**不提供**：femrs 内核只导出每一步的**总**能量
   * （½u̇ᵀMu̇ + ½uᵀKu），既不拆分动能 / 应变能，也没有 Rayleigh 阻尼的耗散项；
   * JS 侧也没有 M / K 矩阵可自行拆分。编一组"看起来像"的拆分违反
   * "缺省 = 求解器没有给出，不是 0"的原则——宁可缺省。
   */
  readonly energy?: { kinetic: number; strain: number; damping: number }
  /**
   * 各自由度的**峰值位移**与出现时刻（工具摘要用）。
   *
   * 逐自由度取位移历史中**绝对值最大**的那一步；`value` 是**带符号**的位移值
   * （不是绝对值），`time` 是该步的时刻。被约束自由度恒为 `value = 0, time = 0`。
   *
   * 顺序按自由度序号升序（`dof = 0 … 总自由度数 − 1`），与
   * {@link displacements} 的分量排列一一对应；分量的物理含义（平动 / 转动）
   * 取决于模型的每结点自由度数与结点顺序。
   */
  readonly peak: readonly { dof: number; value: number; time: number }[]
}

/**
 * 几何非线性静力结果（`analysisType: 'nonlinear-static'`）。
 *
 * 非线性求解是**加载路径**问题：结果对应的是"参考荷载从 0 按 λ 加载到 1"的
 * 终态，而不是一次线性叠加。因此它**不按工况叠加**：`cases` 里只放一条
 * （参考工况），组合与叠加原理在这里不成立。
 *
 * 位移的物理含义：**最终构形**下的全局位移（`loadFactor = 1` 时就是完整荷载下的解）。
 * ⚠️ 转动自由度是**旋转向量**（弧度，不是小角度线性化量），大转动下可达 O(1)；
 * 共旋单元还有"向支座方向内缩"的轴向位移——这两点由内核约定，不是本适配层自创。
 *
 * 收敛标记 `converged === false` 时结果**仍然返回**（有位移与残差可供诊断），
 * 但调用方不得把它当成有效解：工作台 `run()` 会因此抛错，工具表如实返回标记。
 */
export interface NonlinearOutcome {
  /**
   * **实际完成**的载荷增量步数（= 内核 `steps`）。
   *
   * 正常情况下等于请求的 `loadSteps`；内核发生载荷增量折半重试时会**更多**。
   * 与 {@link stepIterations} / {@link residualHistory} 的条数一一对应。
   */
  readonly loadSteps: number
  /** Newton 迭代总次数（所有增量步之和）。 */
  readonly iterations: number
  /** 是否收敛到 `loadFactor = 1`。 */
  readonly converged: boolean
  /**
   * 最终达到的载荷因子。
   *
   * 力控制下收敛时恒为 1（内核约定：不足 1 时求解器先报错）；
   * 出现其它值说明结果来自不收敛的替身/异常路径，应结合 `converged` 判断。
   */
  readonly loadFactor: number
  /**
   * 每个增量步的**相对残差序列** `‖R‖/‖λF‖`（长度 = `loadSteps`）。
   *
   * 第 i 个序列的长度 = `stepIterations[i] + 1`：首项是该步加载后的初始残差，
   * 末项是最后一次迭代开始时的残差（残差判据触发时即收敛残差）。
   * 它是**诊断**数据：`Math.log10` 相邻两项之差就是每步的下降量级。
   */
  readonly residualHistory: readonly (readonly number[])[]
  /** 每个增量步的 Newton 迭代次数（长度 = {@link loadSteps}）。 */
  readonly stepIterations: readonly number[]
  /** 最终构型的位移；载荷因子达到 1 时就是完整荷载下的解。 */
  readonly displacements: Float64Array
  /** 支座反力；求解器不导出时缺省（缺省 ≠ 全为 0）。 */
  readonly reactions?: Float64Array
  /**
   * 每个增量步收敛后的**切线刚度负主元数**（长度 = {@link loadSteps}）。
   *
   * 对每个收敛构型做 `LDLᵀ` 分解、统计 `D` 的负元素个数，即切线刚度的
   * 负特征值个数（口径抄自 femrs 内核 `NonlinearResult::negative_pivots`）：
   *
   *  - 全 `0`：加载全程稳定；
   *  - 由 `0` 变为 `≥ 1`：路径跨过了极限点/失稳；
   *  - 跳支步可能只在某一个步点上非零（求解器一步跨过了整个不稳定区间）。
   *
   * 从 `0` 变 `≥ 1` 的步号（下标 + 1）就是失稳发生的增量步。它是**诊断**数据，
   * 用来定位"哪一步开始失稳"，不能单独用来判定结果可用性——那要看
   * {@link snapThroughSuspected} 与 {@link instabilityDetected}。
   *
   * **缺省 = 求解器没有提供稳定性诊断**（旧内核 / 替身模块），**不是**"全程稳定"。
   */
  readonly negativePivots?: readonly number[]
  /**
   * 加载过程中**负主元数增加过** → 跨过了切线刚度奇异点（极限点/失稳）。
   *
   * 载荷控制与位移控制都会置位；它本身**不区分**"结果是否落在跳跃后的分支"
   * （那看 {@link snapThroughSuspected}）。
   *
   * **缺省 = 未知**（旧内核不提供稳定性诊断），不是 `false`、更不能当成"稳定"。
   */
  readonly instabilityDetected?: boolean
  /**
   * **疑似跳支**：结果可能落在跳跃后的平衡分支上。
   *
   * 载荷控制下给定荷载超过结构极限荷载时，主平衡路径上不存在解；Newton 可能
   * 静默收敛到**跳跃后**的另一条分支并返回 `converged === true`。此时本字段为
   * `true`，结果**不是**该荷载下的静力设计结果：
   *
   *  1. **不得**把位移 / 内力 / 应力当作有效的静力设计结果（不出云图、
   *     不用于配筋、不进计算书）；
   *  2. 必须明确提示用户"结果落在跳跃后的分支"，并建议改用位移控制 / 弧长法
   *     复核，或先做屈曲分析确认临界荷载、减小荷载后重算；
   *  3. 工作台 `run()` 对 `true` 直接抛错，不缓存、不发 `result-changed`。
   *
   * 位移控制下路径连续、没有换支，因此只有"位移增量突跳"才会置位。
   *
   * **缺省 = 未知**（旧内核不提供稳定性诊断）。未知时必须显式提示"无法确认
   * 结果是否落在跳跃后分支"，**不得**静默当成安全。
   */
  readonly snapThroughSuspected?: boolean
  /**
   * 内核给出的人读稳定性警告（首次失稳步号等）；`undefined` = 内核没有给。
   *
   * 它是**补充说明**，不能替代上面三个机器可读标志——调用方必须先按
   * `snapThroughSuspected` / `instabilityDetected` 做判定，再决定是否把这段
   * 文案展示给用户。缺省不代表"没有失稳"，只代表"内核没写文案"。
   */
  readonly instabilityWarning?: string
}

/**
 * P-Δ（二阶）分析结果（`analysisType: 'p-delta'`）。
 *
 * P-Δ 的力学假定是**线性单元 + 几何刚度 `K_g` 迭代**（平衡写在未变形构形上），
 * 与 `nonlinear-static`（共旋单元 + Newton，平衡写在变形后构形上）是两条路径，
 * 不能互相替代。位移 / 反力 / 端力与线性静力**同口径**（端力是 frame3d 的
 * 局部 12 元组），只是端力里多了 `K_g·u` 的二阶项。
 *
 * 它和几何非线性一样是"一次加载到参考荷载"的结果，**不按工况组合叠加**：
 * `cases` 里只放一条参考工况（与 `nonlinear-static` 一致）。
 *
 * `converged === false` 时结果**仍然返回**（位移与迭代史有诊断价值），
 * 由编排层决定是否当作失败（工作台 `run()` 会抛错）。
 */
export interface PDeltaOutcome {
  /** 实际执行的几何刚度回代轮数（线性解是第 0 轮起点）。 */
  readonly iterations: number
  /** 是否收敛（自由自由度位移的相对变化小于容差）。 */
  readonly converged: boolean
  /**
   * 接近临界荷载：位移放大异常大或迭代不收敛。
   *
   * 为 `true` 时结果**不可作为设计依据**：P-Δ 的迭代在 `P/P_cr → 1` 时必然恶化，
   * 越过临界值后切线刚度不再正定，迭代格式失去意义。必须对同一工况做屈曲分析
   * 确认临界荷载，或降低轴压后重算。
   */
  readonly nearCritical: boolean
  /**
   * 每轮迭代的位移相对变化 `‖u_k − u_{k−1}‖/‖u_k‖`（诊断，长度 = {@link iterations}）。
   *
   * 第 1 项天然可以很大（那是相对线性解的一次 P-Δ 修正，量级 ≈ `P/P_cr`），
   * **收敛性看最后一项**。整条历史只适合程序化诊断，工具摘要只给末 3 个。
   */
  readonly iterationHistory?: readonly number[]
}

/**
 * 弧长法结果（`analysisType: 'arc-length'`）。
 *
 * 弧长法把载荷因子 λ 也当未知量、用球面弧长约束补一个方程，因此结果是
 * **一整条平衡路径**而不是"某个荷载下的终态"：λ 可以下降甚至反号，能连续
 * 跟踪极限点、下降段与二次上升段（不会像力控制那样跳到远分支）。
 *
 * ## 与 `nonlinear-static` 的形状差异（不是同一个契约换字段）
 *
 * - `nonlinear-static`：力控制，必须走到 λ=1；结果是一个**终态**（`displacements`）。
 * - `arc-length`：没有目标 λ；结果是一条路径（{@link path}），末态只是路径的
 *   最后一点（{@link finalDisplacements}），**不对应设计荷载**。
 *
 * ## 整条路径不进摘要
 *
 * `path` 的长度 = `steps + 1`（含 λ=0 的初始点），每条 2 个数；真正的位移路径是
 * `(steps+1) × ndof`，几万到几十万个数，只适合程序化后处理。工具的 `struct.run`
 * 摘要只给步骤数、极限点与末态（见 `bio-plugin-struct-tools`），不吐整条路径。
 */
export interface ArcLengthOutcome {
  /**
   * 成功完成的增量步数（= 路径点数 − 1）。
   *
   * 它是**实际完成**的步数，不一定等于请求的 `maxSteps`：某步折半重试仍不收敛时
   * 内核提前结束并置 `converged = false`；此时已收敛的路径**仍然有效**
   * （这正是弧长法的价值——路径可以停在半路，而不是整份结果作废）。
   */
  readonly steps: number
  /**
   * 是否完成了请求的 `maxSteps` 步。
   *
   * ⚠️ **不是**"收敛到 λ=1"：弧长法没有目标载荷因子。`false` 只表示某步重试后
   * 仍未收敛而提前结束；已走过的路径依然有效。编排层把 `false` 当失败
   * （末态不完整、无法作为设计依据），工具层如实报告标记。
   */
  readonly converged: boolean
  /**
   * 每个路径点：载荷因子与位移范数（`‖u‖`，整条自由度向量）。
   *
   * 首点恒为 `{ loadFactor: 0, displacementNorm: 0 }`（未变形状态）。
   * 越过极限点后 `loadFactor` 会下降/反号——这是"没有换支"的直接证据。
   * 这是**摘要用**的投影，完整位移路径在求解器内部（不跨层传输）。
   */
  readonly path: readonly { readonly loadFactor: number; readonly displacementNorm: number }[]
  /**
   * **末态**位移（长度 = 总自由度数）。
   *
   * 它对应路径的**最后一个**路径点，通常**不是** λ=1 的静力解：可能落在峰后段、
   * 也可能还远未加载到设计荷载。供应力 / 验算使用时必须同时看
   * {@link limitPointDetected} 与末态载荷因子。
   */
  readonly finalDisplacements: Float64Array
  /**
   * **末态**支座反力（长度 = 总自由度数，仅被约束自由度非零）。
   *
   * 同上：它属于末态路径点，不是"设计荷载下的反力"。
   */
  readonly finalReactions?: Float64Array
  /**
   * 是否检测到**载荷极限点**（路径上 λ 出现局部极大）。
   *
   * `true` 表示路径已经跨过极限点（或至少进入了它的邻域），此后结构处于
   * 峰后/软化段。`false` **不**证明结构没有极限点——可能只是 `maxSteps`
   * 不够、路径还没走到。
   */
  readonly limitPointDetected?: boolean
  /**
   * 极限点位置（**首个**局部极大的载荷因子与位移范数）。
   *
   * 载荷极限点的意义：λ 的局部极大值就是"该加载方向下的极限荷载系数"
   * （极限荷载 = `limitPoint.loadFactor × 参考荷载`）。`limitPointDetected`
   * 为 `true` 时给出，否则缺省——缺省 = "没有检测到"，不是"极限点为零"。
   */
  readonly limitPoint?: {
    readonly loadFactor: number
    readonly displacementNorm: number
  }
}

/**
 * 求解结果。
 *
 * 按**工况名 / 组合名**索引。线性静力下，组合结果由各工况结果**叠加**得到
 * （叠加原理对线性问题成立）。**`mass` 是例外**：它是模型固有属性，不随组合
 * 系数变化，组合结果与各工况的质量相同（见 {@link CaseResult.mass}）。
 *
 * 模态 / 屈曲是**整体特征值分析**，不按工况叠加：此时 `cases` 为空对象，
 * 结果分别放在 {@link modal} / {@link buckling}。缺省（undefined）表示
 * "这次没有做该类分析"，**不是**"做了但结果为空"——后者会是空数组。
 * 时程分析同理：`cases` 为空、结果在 {@link timeHistory}。
 * 几何非线性静力不按工况叠加，但**保留一条参考工况**在 `cases` 里
 * （便于工具/结果统一读取位移与反力），诊断信息在 {@link nonlinear}。
 */
export interface SolveResult {
  readonly cases: Readonly<Record<string, CaseResult>>
  /** 模态结果；仅当模型 `analysisType === 'modal'` 时给出。 */
  readonly modal?: ModalOutcome
  /** 屈曲结果；仅当模型 `analysisType === 'buckling'` 时给出。 */
  readonly buckling?: BucklingOutcome
  /**
   * 时程结果；仅当模型 `analysisType === 'time-history'` 时给出。
   *
   * 时程**不按工况叠加**：一次只跑一个带时间序列荷载的工况，`cases` 为空。
   */
  readonly timeHistory?: TimeHistoryOutcome
  /**
   * 几何非线性静力结果；仅当模型 `analysisType === 'nonlinear-static'` 时给出。
   *
   * `cases` 里同时给一条参考工况的位移 / 反力（以及**全局分量**端力，
   * 见 {@link CaseResult.globalEndForces}），便于结果层统一读取；
   * `nonlinear` 补充增量步、迭代数、收敛标记与残差历史。
   */
  readonly nonlinear?: NonlinearOutcome
  /**
   * P-Δ（二阶）结果；仅当模型 `analysisType === 'p-delta'` 时给出。
   *
   * `cases` 里同时给一条参考工况的位移 / 反力 / **局部**端力（`localEndForces`，
   * 与线性静力同口径），`pDelta` 补充迭代轮数、收敛标记与近临界标记。
   * 与 `nonlinear-static` 一样，结果**不按组合叠加**。
   */
  readonly pDelta?: PDeltaOutcome
  /**
   * 弧长法结果；仅当模型 `analysisType === 'arc-length'` 时给出。
   *
   * `cases` 里同时给一条参考工况的**末态**位移 / 反力（以及全局分量端力，
   * 见 {@link CaseResult.globalEndForces}），便于结果层统一读取末态；
   * `arcLength` 补充**整条路径**（每个点的 λ 与位移范数）、步骤数、收敛标记
   * 与极限点。与 `nonlinear-static` 一样，结果**不按组合叠加**。
   *
   * ⚠️ 末态**不对应设计荷载**：要么还没加载到 1，要么已越过极限点。摘要层
   * 必须把 `limitPoint` 与末态 λ 一起给出，不能只报位移/内力。
   */
  readonly arcLength?: ArcLengthOutcome
  /** 溯源信息。 */
  readonly provenance: Provenance
}

/** 结构求解器服务。 */
export interface StructSolverService {
  /** 求解器标识，如 `femrs`。 */
  readonly solverId: string
  /** 求解器版本。 */
  readonly solverVersion: string
  /** 支持的单元类型标识。 */
  readonly supportedTypes: readonly string[]
  /**
   * 支持的**分析类型**。
   *
   * **缺省（不声明）= 只支持 `['linear']`**：本字段引入之前，求解器契约只有静力。
   * 写"缺省支持全部"会让本字段出现之前登记的静力求解器被选中去算模态，
   * 而它只能返回静力结果或抛错——那正是静默降级/难以理解的失败。
   *
   * `pick` 只把模型交给声明支持 `model.analysisType`（缺省 linear）的求解器；
   * 求解器自己仍必须在 `solve` 里对不支持的模型**显式失败**（`pick` 可能被绕过）。
   */
  readonly supportedAnalysisTypes?: readonly AnalysisType[]
  /**
   * 求解。
   *
   * 实现必须：
   *  - 按 `model.analysisType`（缺省 `'linear'`）分派；不认识的类型显式失败；
   *  - 在求解前检查模型用到的单元类型是否全部被支持，不支持则**显式失败**；
   *  - 返回带完整 {@link Provenance} 的结果。
   */
  solve(model: AnalysisModel, options?: SolveOptions): Promise<SolveResult>
}

/**
 * 计算分析模型的**确定性哈希**。
 *
 * 同样的模型必然得到同样的哈希——它是 provenance 的基础，
 * 让"这次结果对应的是哪一份输入"可被机器核对。
 *
 * **覆盖整个 IR，而不是一份手维护的字段清单。**
 * IR 按 [ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)
 * 只含求解语义、不含展示数据或时间戳，所以"整个 IR 参与哈希"是正确的默认；
 * 将来给 IR 加任何**影响结果**的字段，本函数都无需改动。
 * 反过来，手维护清单一定会漂移：`releases`、`restraint.springs`
 * 就曾漏在哈希之外，导致"不同输入、相同 inputHash"——
 * 错误的结果会被当成没过期，这是最危险的一类静默错误。
 *
 * **IR 必须是 JSON 可序列化的普通数据。** 值里出现 `Map`/`Set`/`Date`/类实例时
 * 本函数**抛错**，而不是把它们折成 `{}`——那会让两个不同模型得到同一哈希。
 *
 * 规范化规则（见 {@link canonicalizeIr}）：对象键排序、数字 `toPrecision(12)`、
 * `-0` 归一为 `0`、数组保持顺序。输出再过 FNV-1a 32 位，得到 8 位十六进制。
 *
 * > 求解器应在**开始求解前**调用一次本函数（早失败，并复用于 provenance），
 * > 而不是算完才拼 provenance 时才发现模型不能哈希。
 */
export function hashAnalysisModel(model: AnalysisModel): string {
  return fnv1a(canonicalizeIr(model))
}

/**
 * 把 IR 规范化成稳定的字符串。
 *
 * - **对象键排序**：字面量、JSON、插件产出的键顺序可能不同，但语义相同；
 * - **数字 `toPrecision(12)`，`-0` 归一为 `0`**：消除浮点末位噪声与 `-0`/`0` 的伪差异；
 * - **数组保持顺序**：数组顺序一律参与哈希；其中只有 `elements[].nodes` 的顺序有语义
 *   （定 i/j 端），其余数组顺序变化只会多一次失效——这是安全方向，故不做重排，
 *   避免重新引入"手维护规范化清单"那类漂移；
 * - **值为 `undefined` 的键视为不存在的键**：IR 的可选字段"缺省"与"显式 undefined"
 *   语义相同，不应算出两个哈希；
 * - **非普通对象直接抛错**：`Map`/`Set`/`Date`/类实例只有自有可枚举字段（通常为空），
 *   折成 `{}` 会让两个不同模型同哈希。IR 契约要求 JSON 可序列化，这里不做静默降级。
 */
function canonicalizeIr(value: unknown): string {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'number': {
      // -0 与 0 数值语义相同，但 toPrecision 会输出不同文本，必须归一。
      const normalized = Object.is(value, -0) ? 0 : value
      // 非有限数（NaN/Infinity）不合法，但哈希函数不该因此崩溃：给稳定文本。
      return Number.isFinite(normalized) ? normalized.toPrecision(12) : String(normalized)
    }
    case 'string':
      return JSON.stringify(value)
    case 'boolean':
      return value ? 'true' : 'false'
    case 'undefined':
      return 'undefined'
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(canonicalizeIr).join(',')}]`
      const proto: unknown = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) {
        throw new Error(
          `hashAnalysisModel: 值里出现无法规范化的对象（${constructorName(proto)}）；` +
            `IR 只允许 JSON 可序列化的普通对象 / 数组 / 数字 / 字符串 / 布尔。` +
            `请把该对象展开成扁平字段。`,
        )
      }
      const record = value as Readonly<Record<string, unknown>>
      const entries = Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => `${JSON.stringify(key)}:${canonicalizeIr(record[key])}`)
      return `{${entries.join(',')}}`
    }
    default:
      return String(value)
  }
}

/** 取原型上的构造器名，仅用于错误信息。 */
function constructorName(proto: unknown): string {
  if (typeof proto !== 'object' || proto === null) return 'unknown'
  // 只为拼错误信息读取 constructor.name；任意对象都可能没有该字段，故按可选处理。
  const ctor = (proto as { constructor?: unknown }).constructor
  if (typeof ctor === 'function' && ctor.name.length > 0) return ctor.name
  return 'unknown'
}

/** FNV-1a 32 位哈希。 */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}
