import {
  normalizeResponseSpectrumDirections,
  responseSpectrumRuleIssues,
} from './combination-response-spectrum-rule.ts'
import {
  LOCAL_AXES_TOLERANCE,
  MAX_MODAL_COUNT,
  MAX_MODAL_ITER,
  MAX_MODAL_SUBSPACE_EXTRA,
  SPECTRUM_METHODS,
  COMBINATION_CATEGORIES,
  COMBINATION_KINDS,
  isCaseType,
  isCombinationCategory,
  isCombinationKind,
  isCombinationResponseSpectrumRule,
  isLocalAxesShape,
  isNotImplementedCaseType,
  localAxesResiduals,
} from './document.ts'
import type { CaseType } from './document.ts'
import {
  CABLE_ELEMENT_TYPE,
  FRAME3D_ELEMENT_TYPE,
  TENSION_MEMBRANE4_ELEMENT_TYPE,
  isCableElementType,
  isTensionMembrane4ElementType,
  SHELL4_COROTATIONAL_ELEMENT_TYPE,
  SHELL3_COROTATIONAL_ELEMENT_TYPE,
  isCorotationalPlateMembraneElementType,
  isInitialStrain2DElementType,
  isLinearPlateMembraneElementType,
  isPlateElementType,
  isMembraneElementType,
  isPlateMembraneElementType,
  isSolidElementType,
  isAnySolidElementType,
  isHex8TlElementType,
  isHex8J2ElementType,
  solidFaceCountOf,
  temperatureCapabilityOf,
} from './element-types.ts'
import {
  INITIAL_STRAIN_ELEMENT_TYPES,
  TEMPERATURE_ELEMENT_TYPES,
  analysisOptionsOf,
  caseAnalysisType,
} from './model.ts'
import type {
  AnalysisCase,
  AnalysisElement,
  AnalysisModel,
  AnalysisOptions,
  ElementLoad,
  Restraint,
  ReleaseDof,
} from './model.ts'
import { parseReleaseEnd, releaseMechanismIssues } from './releases.ts'
import { jointMassIssues } from './joint-mass.ts'
import {
  SURFACE_SOLVER_PLANARITY_TOLERANCE,
  describeSurfacePlanarity,
  inspectSurface,
  surfacePlanarityExceedsSolverTolerance,
} from './surface-quality.ts'
import type { ElementTypeRegistry, ElementTypeSpec } from './element-types.ts'
/** 一条校验问题。 */
export interface ValidationIssue {
  /** 稳定的机器可读错误码。 */
  readonly code: string
  readonly message: string
  /** 相关对象：结点/单元/工况 id。 */
  readonly subject?: string | number
  /**
   * 严重程度；**缺省 = `error`**。
   *
   * `warning` 表示"输入合法但多半不是本意"（例如给线性静力配了模态数）：
   * 它**不**让 `ValidationReport.ok` 变成 false，也不阻断求解。
   * 旧问题一律不写这个字段，语义与引入前逐位一致。
   */
  readonly severity?: 'error' | 'warning'
}

/** 校验报告。 */
export interface ValidationReport {
  /** 是否没有 **error** 级问题。`warning` 不影响它。 */
  readonly ok: boolean
  readonly issues: readonly ValidationIssue[]
}

/**
 * 当前**真的实现了**的分析类型。
 *
 * `ANALYSIS_TYPES` 是文档层能表达的集合（pushover 在数据清单里已登记，
 * 但内核与派生都还没接）。IR 校验必须把"能表达"与"能算"
 * 分开：未实现的类型在这里**显式报错**，绝不降级成静力。
 *
 * 时程分析（`time-history`）自本期起接通：IR 带积分参数 + 时间序列荷载，
 * femrs 适配层调用内核 `solveTransient`。接通 ≠ 什么都能算：多点地震输入、
 * 非线性时程仍未实现，它们不在 `ANALYSIS_TYPES` 里，不会走到这里。
 *
 * 几何非线性静力（`nonlinear-static`）自本期接通：派生改为共旋单元，
 * 适配层调用内核 `addFrame3DCorotational` + `solveNonlinear`。
 * P-Δ（`p-delta`）自本期接通：**线性单元 + 几何刚度 `K_g` 迭代**，
 * 适配层调用内核 `solvePDelta(maxIter, tolerance)`。它与 nonlinear-static 是
 * 两条不同的分析路径（小转角下平衡写在未变形构形 vs. 变形后构形上迭代），
 * 不能互相冒充；参数与能力边界分别由本文件的 p-delta / nonlinear 检查把关。
 *
 * 弧长法（`arc-length`）自本期接通：派生同样用共旋单元，适配层调用内核
 * `solveArcLength(maxSteps, maxIter, tolerance, psi)`。它与 nonlinear-static 的
 * 区别是**力控制 vs. 弧长约束**：前者必须把 λ 加到 1、结果是一个终态；后者把 λ
 * 当未知量，跟踪整条路径（能越过极限点）。因此它是独立类型，参数与能力边界
 * （无自重 / 无释放 / 无非零指定位移；**单元荷载已支持**）单独把关。
 * **节点弹簧**自内核 `ffa6890` 起进入非线性 / 弧长的切线与残差，不再拒绝。
 *
 * 反应谱（`response-spectrum`）自本期接通：适配层在**同一次求解**里先调
 * `solveModal` 拿频率 / 振型 / 参与系数，再由契约包的 `computeSpectrumResponse`
 * 做 SRSS / CQC / ABS 组合。**谱由用户或规范插件给数据**（本平台不内置规范谱），
 * 因此参数校验的重点是"谱数据本身自洽"（点列升序、log-log 要求正周期/正谱值、
 * 方向不重复），以及"组合设置合法"。
 */
export const IMPLEMENTED_ANALYSIS_TYPES = [
  'linear',
  'nonlinear-static',
  'arc-length',
  'p-delta',
  'modal',
  'buckling',
  'time-history',
  'response-spectrum',
] as const

/** 合法的时间序列荷载类型（与内核 `TimeSeries` 一一对应）。 */
const TIME_SERIES_KINDS = ['const', 'linear', 'trig', 'table'] as const

/** 表格波形的点数上限（与内核 `MAX_TABLE_POINTS` 一致，ADR-0026）。 */
const MAX_TABLE_POINTS = 10_000

/**
 * 时程结果的内存预算（**经验上限，不是物理限制**）。
 *
 * 适配层（`bio-struct-solver-femrs`）对时程结果保留**三条全长历史**：
 * 位移 / 速度 / 加速度，每条 `(steps + 1) × ndof` 个 f64。因此调用方至少要
 * 为结果准备 `3 × (steps + 1) × ndof × 8 B`，而内核在积分过程中还持有
 * 自己的状态向量。1000 结点、dofs=6（ndof=6000）× 10000 步约为 **1.44 GB**
 * （单是位移历史就有 480 MB）。
 *
 * - `128 MB` = "该提醒用户了"：普通笔记本尚可承受，但已经明显拖慢交互；
 * - `512 MB` = "多半会 OOM"：wasm 线性内存上限 4 GB，同一份数据还被内核与 JS
 *   各持有一份，超过这个量级基本没有余量。
 *
 * 阈值取整数 MB 便于用户理解，不是任何标准或内核的硬限制；真正需要更大规模时
 * 应分段积分或改用离线求解器，而不是简单调高这个常量。
 */
const TIME_HISTORY_MEMORY_WARNING_BYTES = 128 * 1024 * 1024
const TIME_HISTORY_MEMORY_ERROR_BYTES = 512 * 1024 * 1024
/** 适配层保留的全长历史条数（位移 / 速度 / 加速度）。 */
const TIME_HISTORY_HISTORY_COUNT = 3
/** f64 的字节数。 */
const TIME_HISTORY_BYTES_PER_VALUE = 8

/** 自由度掩码的位宽。 */
function maskWidth(mask: number): number {
  let width = 0
  let value = mask >>> 0
  while (value !== 0) {
    width++
    value >>>= 1
  }
  return width
}

/**
 * {@link validateAnalysisModel} 的可选上下文。
 *
 * 目前只有一个字段，但它决定了两个**语义相反**的调用的区别：
 * 同一个 IR（nonlinear-static + 工况带 gravity）在**一次性**分析里必须被拒绝
 * （内核没有重力入口），在**施工阶段子模型**里必须被接受（`beginStage(gravity)`）。
 * 用参数而不是"按模型字段猜"：判定依据是**谁来解它**，不是 IR 长什么样。
 */
export interface ValidateAnalysisModelOptions {
  /**
   * 被校验的是**施工阶段子模型**（逐阶段校验，ADR-0022 T3）。
   *
   * `true` 时放宽"非线性工况不得带 gravity"这一条；其余规则不变。
   */
  readonly staged?: boolean
}

/**
 * 校验分析模型的自洽性。
 *
 * 这些检查全是**求解前必须成立**的条件：
 * 悬空引用、重复 id、自由度越界、单元类型未登记……
 * 它们在求解器里会变成更难懂的崩溃或静默错误，所以在此处显式拦下。
 *
 * 还包括**分析类型**：未知类型、以及本程序尚未实现的类型（反应谱 / pushover）
 * 都是 `error`——宁可算不了，也不把模态请求静默降级成静力。
 * 给非模态 / 屈曲类型配 `numModes`、给非时程类型配 `timeHistory`、给非非线性类型配
 * `nonlinear`、给非弧长法类型配 `arcLength`、给非 P-Δ 类型配 `pDelta` 是无意义的配置，
 * 只报 `warning`（不阻断）。时程分析还要求每个工况的
 * `timeSeries` 数据合法（结点存在、自由度在界内、时程类型与参数合法）——坏数据在内核里
 * 会变成整条 NaN 的历史，且不报错。几何非线性静力（`nonlinear-static`）额外要求：
 * 工况不带 `gravity`、单元没有端部释放——内核这两条都没有入口，静默忽略会比报错
 * 危险得多（见 `checkNonlinearLoadCase` / `checkNonlinearReleases`）。
 * **单元分布荷载（`elementLoads`）已在非线性 / 弧长下放开**：内核 `fix/nl-load-double`
 * 修掉了 pressure / 膜荷载 / udl 的 2× 重复计数（见
 * `femrs/docs/audit-nonlinear-load-double-counting.md`），壳走内核原生
 * pressure / 膜入口，共旋梁柱与塑性铰的 udl 由适配层按参考构形折算成死荷载节点力。
 * 温度仍是 error（共旋单元没有温度状态量，见 `checkTemperatureLoads`）。
 * **节点弹簧不受限**：内核 `ffa6890` 起 Newton 装配的残差与切线都含 `k·u` / `k`。
 * 弧长法（`arc-length`）与它共用共旋单元装配，限制相同，**额外**不接受非零指定位移
 * （内核要求单一参考荷载比例加载，`checkArcLengthSettlement`）。
 * P-Δ（`p-delta`）只要求工况不带 `gravity`（`solvePDelta` 没有重力入口）；
 * 它走线性单元，**允许**端部释放、单元均布荷载、板壳与 Link
 * （见 `checkPDeltaOptions` / `checkPDeltaLoadCase`）。
 *
 * 约束与组合的**取值**也在这一层查：弹簧的有限性 / 负刚度、沉降的长度与有限性、
 * 同一自由度"约束 + 弹簧"的物理矛盾，以及组合的系数 / 重名 / 空组合。
 * 文档层与派生层已经查过同类问题，但 IR 是求解器的权威输入、可被调用方直接构造，
 * 所以这里按同一套判定再查一遍（见注释里的逐条对照）。
 *
 * 时程分析还按 `3 × (steps + 1) × ndof × 8 B` 估算结果内存：超过 128 MB 提示、
 * 超过 512 MB 报 error。这两个是**经验阈值**，见 `TIME_HISTORY_MEMORY_*`。
 *
 * @param model 待校验模型
 * @param types 单元类型注册表；**不提供时跳过所有与单元类型相关的检查**——
 *              包括结点个数、必需属性、均布荷载分量个数、分量支持范围
 *              及其声明合法性。不传注册表就没法知道类型的能力声明，
 *              这些检查无从谈起（现网调用方都应传）。
 * @param options {@link ValidateAnalysisModelOptions}
 */
export function validateAnalysisModel(
  model: AnalysisModel,
  types?: ElementTypeRegistry,
  options?: ValidateAnalysisModelOptions,
): ValidationReport {
  const issues: ValidationIssue[] = []
  const add = (
    code: string,
    message: string,
    subject?: string | number,
    severity: 'error' | 'warning' = 'error',
  ): void => {
    // 默认 error 时不写 severity，保证旧问题的对象形状逐位不变（快照/断言不受影响）。
    const issue = subject === undefined ? { code, message } : { code, message, subject }
    issues.push(severity === 'warning' ? { ...issue, severity } : issue)
  }

  // ── 工况：类型 / 参数（ADR-0024 §1）────────────────────────────
  // 全索模型的自重有适配层折算路径（P4-A）；其它模型的非线性自重仍由
  // `checkNonlinearLoadCase` 显式拒绝。先算一次，逐工况复用。
  const cableSelfWeightOnly = nonlinearSelfWeightOnlyCables(model)
  // 分析类型是**每条工况**的属性，不再有模型级 `analysisType`：
  // 先逐工况确认"类型认得、spec 与 type 一致"，再把 spec 映射成求解参数
  // （映射只有一份：`analysisOptionsOf`），复用同一套参数合法性检查。
  //
  // 断言说明：`model.cases` 的静态类型就是 `AnalysisCase`，但 IR 可能来自手改
  // JSON / 第三方求解器；下面每个函数都按运行时数据逐字段检查，不会因为类型
  // 声明"看起来对"就跳过守卫。断言只是让逐字段读取不必到处转 unknown。
  const cases: readonly AnalysisCase[] = Array.isArray(model.cases) ? model.cases : []
  const analysisTypes = new Set<string>()
  const analysisOptionsByCase = new Map<string, AnalysisOptions>()
  for (const [index, loadCase] of cases.entries()) {
    const declaredType = caseAnalysisDeclaration(loadCase, index, add)
    if (declaredType === undefined) continue
    analysisTypes.add(declaredType)
    if (!isRecordValue((loadCase as unknown as Record<string, unknown>)['spec'])) {
      add(
        'case-spec-malformed',
        `工况 ${describeValue(isRecordValue(loadCase) ? loadCase.name : undefined)} 的 spec 必须是对象` +
          '（类型专属参数的判别联合）；没有 spec 就无法确定该工况怎么算。',
        isRecordValue(loadCase) && typeof loadCase.name === 'string' ? loadCase.name : undefined,
      )
      continue
    }
    try {
      // 传入完整工况表：response-spectrum 的 maxModes 缺省时，请求阶数沿用
      // 它所引用 modalCase 的 numModes（见 analysisOptionsOf 的 cases 参数）。
      const options = analysisOptionsOf(loadCase, cases)
      analysisOptionsByCase.set(loadCase.name, options)
      checkAnalysisOptions(options, declaredType, add)
    } catch (error) {
      // `analysisOptionsOf` 会读 `spec` 的深层字段（例如 response-spectrum 的
      // `spectrum`）。畸形 spec 在这里被报成一条问题，而不是让校验器抛 TypeError。
      add(
        'case-spec-malformed',
        `工况 ${describeValue(loadCase.name)} 的 spec 无法解读：${describeError(error)}`,
        typeof loadCase.name === 'string' ? loadCase.name : undefined,
      )
    }
  }

  // ── 自由度 ──────────────────────────────────────────────────────
  if (!Number.isInteger(model.dofs) || model.dofs <= 0) {
    add('dofs-invalid', `每结点自由度必须是正整数，实际 ${model.dofs}`)
  }
  const dofs = Number.isInteger(model.dofs) && model.dofs > 0 ? model.dofs : 0

  // ── 结点 ────────────────────────────────────────────────────────
  const nodeIds = new Set<number>()
  /**
   * 结点坐标（只收有限三元组）；纯板 / 纯膜的轴对齐校验要用它。
   *
   * 缺坐标不是"跳过校验"而是显式问题（见 `checkPlateMembraneSurface`）：
   * 去掉一个轴对齐检查会让倾斜面静默进入求解，这正是 ADR-0029 要防的。
   */
  const nodeCoords = new Map<number, readonly [number, number, number]>()
  /** 任意结点带正附加质量：`selfWeight=false` 时仍能撑起非零质量矩阵。 */
  let hasPositiveNodeMass = false
  for (const node of model.nodes) {
    if (nodeIds.has(node.id)) {
      add('node-duplicate', `结点编号重复: ${node.id}`, node.id)
    }
    nodeIds.add(node.id)
    if (node.coords.length !== 3) {
      add('node-coords-invalid', `结点 ${node.id} 的坐标必须是 3 个分量`, node.id)
    } else if (node.coords.every((value) => typeof value === 'number' && Number.isFinite(value))) {
      nodeCoords.set(node.id, [node.coords[0]!, node.coords[1]!, node.coords[2]!])
    }
    const rawNodeMass: unknown = (node as { readonly mass?: unknown }).mass
    if (rawNodeMass !== undefined) {
      const massIssues = jointMassIssues(rawNodeMass, `结点 ${node.id} `, `nodes[${node.id}].mass`)
      for (const massIssue of massIssues) add(massIssue.code, massIssue.message, node.id)
      if (massIssues.length === 0) {
        hasPositiveNodeMass = true
        const values = rawNodeMass as readonly number[]
        if (dofs > 0 && dofs < 6 && values.slice(3, 6).some((value) => value !== 0)) {
          add(
            'node-mass-rotation-unsupported',
            `结点 ${node.id} 的附加质量给了转动惯量，但模型每结点只有 ${dofs} 个自由度` +
              '（没有转动自由度）；转动分量无处施加，会被静默丢掉。' +
              '请删掉转动分量，或把模型改为 6 自由度。',
            node.id,
          )
        }
      }
    }
  }

  // ── 结点局部坐标系（IR / ADR-0057 §3）────────────────────────────
  // 与 femrs 内核同口径：形状 → 单位 → 正交 → 右手，容差 LOCAL_AXES_TOLERANCE。
  // 顺序是判据的一部分：形状不对时长度 / 点积 / 行列式可能是 NaN，而任何与
  // NaN 的比较都是 false——先算几何会把坏轴基**静默放行**（与文档校验器同一
  // 理由）。同一结点多套轴是坏数据：坐标基是结点属性，"最后一条生效"只是碰巧
  // 的实现细节，不是契约。
  const rawNodeAxes: unknown = (model as { readonly nodeAxes?: unknown }).nodeAxes
  /** 声明过局部基的结点（含几何非法的条目；互斥守卫按"有没有声明"判）。 */
  const declaredNodeAxesNodes = new Set<number>()
  if (rawNodeAxes !== undefined) {
    if (!Array.isArray(rawNodeAxes)) {
      add(
        'node-axes-invalid',
        `nodeAxes 必须是数组（每个结点至多一条），实际 ${describeValue(rawNodeAxes)}；` +
          '非数组无法逐条解析，局部坐标系会整体失效。',
      )
    } else {
      for (const [index, entry] of rawNodeAxes.entries()) {
        if (!isRecordValue(entry)) {
          add(
            'node-axes-invalid',
            `nodeAxes[${index}]=${describeValue(entry)} 不是对象；每条必须是 { node, axes }。`,
          )
          continue
        }
        const rawNode: unknown = entry['node']
        const rawAxes: unknown = entry['axes']
        if (typeof rawNode !== 'number' || !Number.isInteger(rawNode) || rawNode <= 0) {
          add(
            'node-axes-invalid',
            `nodeAxes[${index}] 的 node=${describeValue(rawNode)} 不是正整数结点编号；` +
              '局部基只能挂在已定义的结点上。',
          )
          continue
        }
        if (!nodeIds.has(rawNode)) {
          add(
            'node-axes-node-missing',
            `nodeAxes 里的结点 ${rawNode} 不存在：局部坐标系只能挂在 model.nodes 的结点上，` +
              '悬空记录会被适配层静默忽略（约束仍按全局轴解释）。',
            rawNode,
          )
        }
        if (declaredNodeAxesNodes.has(rawNode)) {
          add(
            'node-axes-duplicate',
            `结点 ${rawNode} 在 nodeAxes 里出现多次：一个结点只能有一套局部坐标基，` +
              '两套轴会让"约束按哪个基解释"取决于遍历顺序。',
            rawNode,
          )
          continue
        }
        declaredNodeAxesNodes.add(rawNode)
        if (!isLocalAxesShape(rawAxes)) {
          add(
            'node-axes-invalid',
            `结点 ${rawNode} 的局部坐标基 axes 必须是 { x, y, z } 三个长度为 3 的有限数值向量` +
              `（局部 x/y/z 轴在全局中的方向余弦）；实际 ${describeValue(rawAxes)}。` +
              '形状不对就无法确定约束方向，请补齐三个分量或删掉该条（缺省 = 全局轴）。',
            rawNode,
          )
          continue
        }
        const residuals = localAxesResiduals(rawAxes)
        const axisNames = ['x', 'y', 'z'] as const
        const nonUnit = axisNames
          .map((name, axisIndex) => ({ name, norm: residuals.norms[axisIndex] ?? Number.NaN }))
          .filter((row) => Math.abs(row.norm - 1) > LOCAL_AXES_TOLERANCE)
        if (nonUnit.length > 0) {
          add(
            'node-axes-not-unit',
            `结点 ${rawNode} 的局部轴基不是单位基：` +
              nonUnit
                .map(
                  (row) =>
                    `${row.name} 行长度 ${formatResidual(row.norm)}（判据 |‖r‖−1| > ${LOCAL_AXES_TOLERANCE}）`,
                )
                .join('、') +
              '。方向余弦必须归一化：未归一化的轴会把约束 / 弹簧刚度按长度比例' +
              '放大或缩小，结果看似算完、量值已偏。请把每行除以自身长度（同时保持右手性）。',
            rawNode,
          )
        }
        const pairNames = ['x·y', 'y·z', 'z·x'] as const
        const nonOrthogonal = pairNames
          .map((pair, pairIndex) => ({ pair, dot: residuals.dots[pairIndex] ?? Number.NaN }))
          .filter((row) => Math.abs(row.dot) > LOCAL_AXES_TOLERANCE)
        if (nonOrthogonal.length > 0) {
          add(
            'node-axes-not-orthogonal',
            `结点 ${rawNode} 的局部轴基不是正交基：` +
              nonOrthogonal
                .map(
                  (row) =>
                    `${row.pair} = ${formatResidual(row.dot)}（判据 |dot| > ${LOCAL_AXES_TOLERANCE}）`,
                )
                .join('、') +
              '。局部轴必须两两垂直：不正交时三个局部自由度会互相耦合，' +
              '而约束仍逐分量施加，同一组位移在两层解释不同。请重新构造右手正交基。',
            rawNode,
          )
        }
        if (residuals.determinant <= LOCAL_AXES_TOLERANCE) {
          add(
            'node-axes-left-handed',
            `结点 ${rawNode} 的局部轴基不是右手基：det = ${formatResidual(residuals.determinant)}` +
              `（判据 det ≤ ${LOCAL_AXES_TOLERANCE}；右手单位基应为 +1，左手为 −1，退化为 0）。` +
              '左手基会把局部 y 轴方向翻 180°，转动约束与弯矩反力的符号随之反号。' +
              '请交换 y / z 两行，或把某一行取反后重新核对正交性。',
            rawNode,
          )
        }
      }
    }
  }

  // ── 质量源（IR）────────────────────────────────────────────────
  // 派生已把"自重开关 + 节点集中质量"解析进 IR；手写 IR 也可能带它，
  // 所以这里按运行时数据逐字段检查。质量源只对需要质量矩阵的工况有意义。
  for (const [index, loadCase] of cases.entries()) {
    checkCaseMassSource(loadCase, index, dofs, nodeIds, hasPositiveNodeMass, add)
  }

  // ── 单元 ────────────────────────────────────────────────────────
  const elementIds = new Set<number>()
  /** 单元 id → 单元；温度荷载要按类型判断"有没有温度状态量"。 */
  const elementById = new Map<number, AnalysisElement>()
  /** 已检查过能力声明的单元类型（同一类型只报一次）。 */
  const declaredTypes = new Set<string>()
  for (const element of model.elements) {
    if (elementIds.has(element.id)) {
      add('element-duplicate', `单元编号重复: ${element.id}`, element.id)
    }
    elementIds.add(element.id)
    elementById.set(element.id, element)

    for (const node of element.nodes) {
      if (!nodeIds.has(node)) {
        add('node-missing', `单元 ${element.id} 引用了不存在的结点 ${node}`, element.id)
      }
    }

    const spec = types?.get(element.type)
    if (types && !spec) {
      add('element-type-unknown', `单元类型未登记: ${element.type}`, element.id)
      continue
    }
    if (spec) {
      if (element.nodes.length !== spec.nodeCount) {
        add(
          'element-node-count',
          `单元 ${element.id}（${element.type}）应有 ${spec.nodeCount} 个结点，实际 ${element.nodes.length}`,
          element.id,
        )
      }
      for (const key of spec.requiredProps ?? []) {
        if (!element.props || !(key in element.props)) {
          add(
            'element-prop-missing',
            `单元 ${element.id}（${element.type}）缺少必需属性 ${key}`,
            element.id,
          )
        }
      }
      // 能力声明本身必须自洽：字段必填、下标必须落在 [0, loadComponents)。
      // 不合法时后面不再按它做支持性判断（否则会基于垃圾数据继续放行/误报）。
      if (!declaredTypes.has(spec.id)) {
        declaredTypes.add(spec.id)
        const declaration = declarationIssue(spec)
        if (declaration !== undefined) {
          add('element-load-component-declaration-invalid', declaration, spec.id)
        }
      }
    }

    // ── P4.1 纯板 / 纯膜：只支持轴对齐平面四边形 ────────────────────
    // 内核在装配时也做同一检查（`INCLINED_SURFACE_NOT_SUPPORTED`），这里在 IR
    // 层再拦一次：手写 IR / 第三方工具绕过派生时，倾斜面不能静默进入求解。
    // 内核报错的后果是求解失败；IR 报错的后果是打开文档时就看得见。
    if (isPlateMembraneElementType(element.type)) {
      checkPlateMembraneSurface(element, nodeCoords, add)
    }

    // ── 端部释放：IR 层合法性 + 机构组合；「求解器能不能表达」归适配层 ──
    //
    // 先逐端查写法（类型/未知分量/重复/自由度位宽），把每个端**合法的**分量
    // 收集起来，再做两道跨端判断：非 frame3d 带释放、两端同名平动/扭转。
    // 后两者依赖前者，不能塞进同一个 for 循环（数组顺序会让漏报取决于元素顺序）。
    //
    // 写法与机构规则住在 `releases.ts`，文档校验与派生共用同一份实现：
    // 三处各写一遍必然漂移成"文档说合法、IR 说机构"。
    const releaseSubject = { codePrefix: 'element-release', subject: `单元 ${element.id}`, dofs }
    const releasedByEnd = new Map<'i' | 'j', readonly ReleaseDof[]>()
    let hasAnyRelease = false
    for (const end of ['i', 'j'] as const) {
      const parsed = parseReleaseEnd(element.releases?.[end], end, releaseSubject)
      for (const issue of parsed.issues) add(issue.code, issue.message, element.id)
      releasedByEnd.set(end, parsed.dofs)
      hasAnyRelease = hasAnyRelease || parsed.present
    }

    // 只有 `frame3d` 有释放入口：其它类型带非空释放会让适配层"要么静默忽略、
    // 要么在求解时才失败"，两种都不可接受。空数组（= 不释放）不算"带释放"。
    if (hasAnyRelease && element.type !== FRAME3D_ELEMENT_TYPE.id) {
      add(
        'element-release-type-unsupported',
        `单元 ${element.id} 的类型是「${element.type}」，该类型没有端部释放入口；` +
          '端部释放只支持 frame3d（两结点空间梁柱）。' +
          '请把该单元派生为 frame3d，或去掉 releases。',
        element.id,
      )
    }

    // 机构组合：两端同时释放同名平动 / 扭转 → 该方向两端都没有力边界。
    // 弯曲允许（两端铰接是标准做法）。只对 frame3d 判——其它类型已经在上面报过
    // "类型不支持"，再报一条机构只会把用户引到错误的方向。
    if (element.type === FRAME3D_ELEMENT_TYPE.id) {
      const mechanismIssues = releaseMechanismIssues(
        releasedByEnd.get('i') ?? [],
        releasedByEnd.get('j') ?? [],
        releaseSubject,
      )
      for (const issue of mechanismIssues) add(issue.code, issue.message, element.id)
    }
  }

  // ── 共旋单元路径（nonlinear-static / arc-length）：能力边界 ──────
  // 放在单元循环之后单独判断，是为了让"释放写法本身是否合法"（上面的检查）
  // 与"共旋单元能不能表达释放"分开报：两者都坏时一次列全，而不是只报一个。
  // 一个模型可以同时有非线性 / 弧长 / 线性工况；能力边界按**存在该路径**判断，
  // 只报一次（同一份单元表，重复报没有新信息）。
  let hasArcLength = false
  for (const declaredType of analysisTypes) {
    const corotationalPath = corotationalPathOf(declaredType)
    if (corotationalPath === undefined) continue
    if (corotationalPath === 'arc-length') hasArcLength = true
    checkNonlinearReleases(model.elements, add, corotationalPath)
  }

  // ── 实体单元的「单元类型 × 分析路径」门禁（P5.2 / ADR-0040）──────────
  // P5.1 的规则是"实体只允许 linear / modal"；P5.2 起：
  //  - 非线性静力 / 弧长：**只有** `hex8-tl`（线性实体必须改派为 hex8-tl）；
  //    `tet4` 没有 TL 版本 → 显式失败并给出替代（改用六面体或线性静力）。
  //  - 模态 / 屈曲 / P-Δ / 时程 / 反应谱：`hex8-tl` 一律拒绝（没有 TL 一致质量 /
  //    几何刚度 / 动力基准）；线性实体在这些路径的拒绝由 `checkSolidCase` 按工况报。
  // 放在这里按**分析类型集合**判一次：同一份单元表在多个工况间共享，逐工况重复
  // 报同一条没有新信息。
  checkSolidElementPaths(model, analysisTypes, add)

  // ── 索单元的「分析路径」门禁（P4-A）──────────────────────────────
  // 索是只受拉 + 几何非线性单元：线性 `solve_linear` 会把它按 u=0 线性化成
  // 预应力桁架、**不追踪松弛**（结果可能把受压当成受拉）；模态 / 屈曲 / P-Δ /
  // 时程 / 反应谱都没有只拉状态量。因此一份模型里只要有 cable 单元，
  // 非施工阶段的工况必须是 nonlinear-static；有 `staged-construction` 时还必须
  // 同时存在 `nonlinear-static` 工况，阶段才走内核 `solve_staged_nonlinear`。
  // 元素表在工况间共享，某一条线性工况遇上索就会算错，绝不静默当桁架或框架。
  checkCableElementPaths(model, cases, add)
  checkTensionMembraneElementPaths(model, analysisTypes, add)

  // ── 刚性连接（MPC）：形状 / 结点 / 自由度 / 分析路径（P5.2）──────────
  checkMpcs(model, analysisTypes, add)

  // ── 实体单元（hex8 / tet4 / hex8-tl）：结点与荷载能力边界 ─────────────────
  // 实体结点**只有 3 个平动自由度**（6 DOF 模型里 rx/ry/rz 由内核零刚度自动约束），
  // 因此：
  //  - 落在"只被实体单元引用"的结点上的转动荷载无传力路径（内核 INVALID_MODEL）；
  //  - 强制位移 / 温度 / 初应变 / 分布荷载都没有实体实现（P5.2）。
  // 派生层已经按文档字段 fail-closed，但 IR 是求解器的权威输入、可以手写，
  // 所以这里按运行时数据再判一次。纯实体结点的判断用"没有任何非实体单元引用"，
  // 与框架共结点时框架提供转动刚度 ⇒ 该结点上的转动荷载是合法的。
  const nodeHasNonSolidElement = new Set<number>()
  const solidNodeIds = new Set<number>()
  for (const element of model.elements) {
    for (const node of element.nodes) {
      if (isAnySolidElementType(element.type)) solidNodeIds.add(node)
      else nodeHasNonSolidElement.add(node)
    }
  }
  const solidOnlyNodes = new Set(
    [...solidNodeIds].filter((node) => !nodeHasNonSolidElement.has(node)),
  )
  const solidElementIds = new Set(
    model.elements.filter((element) => isAnySolidElementType(element.type)).map((element) => element.id),
  )
  // 实体 + 结点局部坐标轴互斥：自动约束按全局分量判定，局部轴会改变自由度基
  // （内核在装配阶段直接拒绝）。这里先给 IR 级 error，用户不必等求解；
  // 判据与内核一致：只要有实体单元、且模型任一声明了 nodeAxes 就冲突。
  if (solidElementIds.size > 0) {
    for (const node of declaredNodeAxesNodes) {
      add(
        'solid-restraint-axes-unsupported',
        `结点 ${node} 带局部坐标轴（nodeAxes），但模型里有实体单元（hex8 / tet4）：` +
          '实体结点没有转动自由度，其 rx/ry/rz 靠内核"零刚度自动约束"隐式固定，' +
          '而自动约束按**全局分量**判定；结点局部轴会改变自由度基，两者互斥。' +
          '请删除该结点的 nodeAxes（把斜向约束分解到全局分量），或把该结点改用框架 / 壳承接；' +
          '斜向方向约束归 P5.2。',
        node,
      )
    }
  }

  // ── 纯板 / 纯膜 + 用户结点局部轴：互斥（P4.2）──────────────────
  // 倾斜纯板 / 纯膜由内核按面法向**自动生成结点局部基**；用户 `setNodeAxes`
  // 也在改变同一批结点的自由度基。两套基会互相覆盖，内核显式报
  // NOT_IMPLEMENTED、绝不静默选择其中一套。IR 层先给可操作消息，
  // 用户不必等求解；判据与内核一致：只要有纯板 / 纯膜、且模型任一声明 nodeAxes。
  const plateMembraneElementIds = model.elements
    .filter((element) => isPlateMembraneElementType(element.type))
    .map((element) => element.id)
  if (plateMembraneElementIds.length > 0) {
    for (const node of declaredNodeAxesNodes) {
      add(
        'plate-membrane-restraint-axes-unsupported',
        `结点 ${node} 带局部坐标轴（nodeAxes），但模型里有纯板 / 纯膜单元` +
          `（${plateMembraneElementIds.slice(0, 5).join('、')}` +
          `${plateMembraneElementIds.length > 5 ? ' 等' : ''}）：` +
          '内核自动局部基与用户结点局部轴互斥；请去掉该结点的 nodeAxes 或改用 shell。' +
          '倾斜纯板 / 纯膜的结点局部基由内核按面法向自动生成（无需输入），' +
          '用户 nodeAxes 会与它冲突（内核报 NOT_IMPLEMENTED，不会静默覆盖）。' +
          '需要斜向支座时请把方向分解到全局分量，或把该面改成 shell（完整壳支持倾斜面且' +
          '不与自动基冲突）。',
        node,
      )
    }
  }


  // ── 约束 ────────────────────────────────────────────────────────
  // 弹簧与沉降的**取值**必须在这里查，不能只依赖文档层：
  //  - 弹簧向量长度不对 / 含 NaN / 负刚度会让刚度矩阵静默错位或非正定；
  //  - 沉降长度不对 / 含非有限值会变成无法解释的强制位移（整条位移向量 NaN）。
  // 文档层（`validate-document.ts` 的 `support-springs-*` / `support-settlement-*`）
  // 已逐项查过；派生虽然原样转写，但 IR 也可以由调用方直接构造（IR 是求解器的
  // 权威输入），所以这里按**同一套判定**再查一遍，而不是假设"文档查过就没事"。
  for (const restraint of model.restraints ?? []) {
    if (!nodeIds.has(restraint.node)) {
      add('node-missing', `约束引用了不存在的结点 ${restraint.node}`, restraint.node)
    }
    if (dofs > 0 && maskWidth(restraint.fixed) > dofs) {
      add(
        'restraint-mask-out-of-range',
        `结点 ${restraint.node} 的约束掩码位宽超出模型自由度 ${dofs}`,
        restraint.node,
      )
    }

    // ── 弹簧刚度：长度 / 有限性 / 负刚度 ──
    // 外部 JSON 可能把数组写成 null / 标量 / 字符串。先做数组守卫：直接对未知值
    // 调用 `.length` / `.findIndex` 会在"只读打开坏文档"时抛 TypeError，
    // 而校验器的契约是**报问题并继续**。
    const springRaw: unknown = restraint.springs
    const springValues = Array.isArray(springRaw) ? (springRaw as readonly unknown[]) : undefined
    let springsUsable = false
    if (springRaw !== undefined && springRaw !== null) {
      if (springValues === undefined) {
        add(
          'restraint-springs-invalid',
          `结点 ${restraint.node} 的弹簧刚度 springs 必须是数组（实际 ${describeValue(springRaw)}）：` +
            '按自由度逐一给出刚度（平动 N/m、转动 N·m/rad），0 表示该自由度没有弹簧。',
          restraint.node,
        )
      } else {
        if (dofs > 0 && springValues.length !== dofs) {
          add(
            'restraint-springs-length',
            `结点 ${restraint.node} 的弹簧刚度个数应为 ${dofs}，实际 ${springValues.length}`,
            restraint.node,
          )
        }
        const nonFiniteIndex = springValues.findIndex(
          (stiffness) => typeof stiffness !== 'number' || !Number.isFinite(stiffness),
        )
        const negativeIndex = springValues.findIndex(
          (stiffness) =>
            typeof stiffness === 'number' && Number.isFinite(stiffness) && stiffness < 0,
        )
        if (nonFiniteIndex >= 0) {
          add(
            'restraint-springs-invalid',
            `结点 ${restraint.node} 的弹簧刚度第 ${nonFiniteIndex} 个分量不是有限数` +
              `（${describeValue(springValues[nonFiniteIndex])}）：NaN / Infinity 会污染刚度矩阵、` +
              '让整条结果变成 NaN。0 表示该自由度不连接（不是无穷大刚度）。',
            restraint.node,
          )
        } else if (negativeIndex >= 0) {
          add(
            'restraint-springs-invalid',
            `结点 ${restraint.node} 的弹簧刚度第 ${negativeIndex} 个分量为负` +
              `（${describeValue(springValues[negativeIndex])}）：负刚度会让结构自激失稳、` +
              '刚度矩阵非正定，刚度分量必须 ≥ 0。若本意是让该自由度自由，请填 0。',
            restraint.node,
          )
        } else {
          springsUsable = true
        }
      }
    }

    // ── 指定位移（支座沉降）：长度 / 有限性 ──
    const settlementRaw: unknown = restraint.settlement
    const settlementValues = Array.isArray(settlementRaw)
      ? (settlementRaw as readonly unknown[])
      : undefined
    let settlementUsable = false
    if (settlementRaw !== undefined && settlementRaw !== null) {
      if (settlementValues === undefined) {
        add(
          'restraint-settlement-invalid',
          `结点 ${restraint.node} 的沉降 settlement 必须是数组（实际 ${describeValue(settlementRaw)}）：` +
            '按自由度逐一给出指定位移（平动 m、转动 rad），0 表示该分量没有指定沉降。',
          restraint.node,
        )
      } else {
        if (dofs > 0 && settlementValues.length !== dofs) {
          add(
            'restraint-settlement-length',
            `结点 ${restraint.node} 的沉降分量个数应为 ${dofs}（每个自由度一个分量：平动 m、转动 rad），` +
              `实际 ${settlementValues.length}。长度不符意味着分量对不齐，` +
              '内核会把沉降施加到错误的自由度上；请补齐或删去多余分量（0 表示该分量无沉降）。',
            restraint.node,
          )
        }
        const nonFiniteIndex = settlementValues.findIndex(
          (value) => typeof value !== 'number' || !Number.isFinite(value),
        )
        if (nonFiniteIndex >= 0) {
          add(
            'restraint-settlement-invalid',
            `结点 ${restraint.node} 的沉降第 ${nonFiniteIndex} 个分量不是有限数` +
              `（${describeValue(settlementValues[nonFiniteIndex])}）：NaN / Infinity 会让整条位移向量` +
              '变成 NaN，结果看起来"算了"却完全不可用。',
            restraint.node,
          )
        } else {
          settlementUsable = true
        }
      }
    }

    // ── 同一自由度「约束 + 弹簧」→ 物理矛盾 ──
    // 与 femrs 内核同口径（内核会报 `INVALID_MODEL`），但必须**在 IR 校验期就报**：
    // 等到求解才失败会把"模型写错"表现成"软件算不了"。
    // 掩码非法（非整数 / 负数）时不用它做判断：那种模型已有其它 error，
    // 在这里按位取反只会报出一条误导性的冲突。
    if (springsUsable) {
      const fixedMask =
        typeof restraint.fixed === 'number' &&
        Number.isInteger(restraint.fixed) &&
        restraint.fixed >= 0
          ? restraint.fixed
          : undefined
      const conflicts: string[] = []
      // 长度不对时两边都只比较重叠的部分：长度问题已单独报过，
      // 这里不因为少一个分量就漏掉其它自由度上真实存在的冲突。
      const limit = Math.min(dofs, springValues?.length ?? 0)
      for (let dof = 0; dof < limit; dof++) {
        const stiffness = springValues?.[dof]
        if (typeof stiffness !== 'number' || !Number.isFinite(stiffness) || stiffness === 0) {
          continue
        }
        const constrainedByMask =
          fixedMask !== undefined && ((fixedMask >> dof) & 1) === 1
        const settlementValue = settlementValues?.[dof]
        const constrainedBySettlement =
          settlementUsable && typeof settlementValue === 'number' && settlementValue !== 0
        if (!constrainedByMask && !constrainedBySettlement) continue
        const sources: string[] = []
        if (constrainedByMask) sources.push('固定掩码')
        if (constrainedBySettlement) sources.push('非零沉降')
        conflicts.push(
          `自由度 ${dof}（同时被${sources.join(' + ')}约束，弹簧 k=${describeValue(stiffness)}）`,
        )
      }
      if (conflicts.length > 0) {
        add(
          'restraint-springs-conflict',
          `结点 ${restraint.node} 在${conflicts.join('、')}上既约束又加弹簧：` +
            '被强制的自由度再挂弹簧在物理上矛盾（内核会报 INVALID_MODEL），请二选一。' +
            '同一结点的不同自由度可以分别固定 / 加弹簧，' +
            '例如 pinned + 转动弹簧（半刚性支座）是允许的。',
          restraint.node,
        )
      }
    }
  }

  // ── 共旋单元路径：非零指定位移的能力边界 ───────────────────────
  // 与 `checkNonlinearReleases` 同一立场：内核表达不了的东西必须在 IR 校验期报，
  // 不能等适配层在求解中途拒绝。节点弹簧不在此列：内核 `ffa6890` 起非线性 /
  // 弧长的切线与残差都包含它，`Restraint.springs` 原样传入即可。
  if (hasArcLength) {
    checkArcLengthSettlement(model.restraints ?? [], add)
  }

  // ── 荷载工况 ────────────────────────────────────────────────────
  const caseNames = new Set<string>()
  const caseTypeByName = new Map<string, CaseType>()
  for (const loadCase of cases) {
    if (caseNames.has(loadCase.name)) {
      add('loadcase-duplicate', `荷载工况重名: ${loadCase.name}`, loadCase.name)
    }
    caseNames.add(loadCase.name)
    if (isCaseType(loadCase.type)) caseTypeByName.set(loadCase.name, loadCase.type)

    for (const force of loadCase.forces ?? []) {
      if (!nodeIds.has(force.node)) {
        add('node-missing', `工况 ${loadCase.name} 的荷载引用了不存在的结点 ${force.node}`, loadCase.name)
      }
      if (dofs > 0 && (force.dof < 0 || force.dof >= dofs)) {
        add(
          'load-dof-out-of-range',
          `工况 ${loadCase.name} 的荷载自由度 ${force.dof} 超出模型自由度 ${dofs}`,
          loadCase.name,
        )
      }
    }

    for (const elementLoad of loadCase.elementLoads ?? []) {
      if (!elementIds.has(elementLoad.element)) {
        add(
          'element-missing',
          `工况 ${loadCase.name} 的荷载引用了不存在的单元 ${elementLoad.element}`,
          loadCase.name,
        )
        continue
      }
      const element = model.elements.find((e) => e.id === elementLoad.element)
      const spec = element ? types?.get(element.type) : undefined
      // 实体单元没有分布荷载入口：由 `checkSolidCase` 统一报
      // `solid-element-load-unsupported`（含"改用什么"），不在分量个数层面
      // 报一条"应为 0 个"的机械消息。三角壳 `shell3` 与壳同一套面荷载分量，
      // 走下面的通用声明检查。
      if (element !== undefined && isAnySolidElementType(element.type)) continue
      if (spec && elementLoad.components.length !== spec.loadComponents) {
        add(
          'element-load-components',
          `单元 ${elementLoad.element}（${element?.type}）的荷载分量应为 ${spec.loadComponents} 个，实际 ${elementLoad.components.length}`,
          elementLoad.element,
        )
      }
      // 长度不对时分量语义无从谈起；长度对才逐个检查「有限数 + 已声明」。
      if (spec && element && elementLoad.components.length === spec.loadComponents) {
        checkElementLoadComponents(elementLoad, spec, loadCase.name, add)
        checkElementLoadRamp(elementLoad, element, spec, loadCase.name, add)
      }
    }

    // 悬链线索内集中荷载：只允许作用于 cable；位置在 (0,1)；三分量有限。
    for (const [index, pointLoad] of (loadCase.elementPointLoads ?? []).entries()) {
      const label = `工况 ${loadCase.name} 的 elementPointLoads 第 ${index + 1} 项`
      if (!elementIds.has(pointLoad.element)) {
        add(
          'element-missing',
          `${label} 引用了不存在的单元 ${String(pointLoad.element)}。`,
          loadCase.name,
        )
        continue
      }
      const element = elementById.get(pointLoad.element)
      if (element === undefined || !isCableElementType(element.type)) {
        add(
          'element-point-load-element-unsupported',
          `${label} 作用于单元 ${String(pointLoad.element)}（${element?.type ?? '?'}）：` +
            '索内集中荷载只对 cable 单元（悬链线 CatenaryCable）有意义；' +
            '框架 / 壳 / 桁架的集中力请直接施加到结点（forces），' +
            '不要伪装成单元内部集中荷载。',
          pointLoad.element,
        )
        continue
      }
      if (
        typeof pointLoad.atFraction !== 'number' ||
        !Number.isFinite(pointLoad.atFraction) ||
        pointLoad.atFraction <= 0 ||
        pointLoad.atFraction >= 1
      ) {
        add(
          'element-point-load-position-invalid',
          `${label} 的 atFraction=${String(pointLoad.atFraction)} 非法：` +
            '必须满足 0 < atFraction < 1（0 / 1 是端点，请直接用结点荷载）。',
          pointLoad.element,
        )
      }
      if (!Array.isArray(pointLoad.components) || pointLoad.components.length !== 3) {
        add(
          'element-point-load-components',
          `${label} 的 components 必须是长度 3 的数组（全局 [Fx,Fy,Fz] 或局部 [e1,e2,e3]）。`,
          pointLoad.element,
        )
      } else {
        if (pointLoad.components.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
          add(
            'element-point-load-component-invalid',
            `${label} 的 components 含非有限值：NaN / Infinity 会让悬链线平衡变成 NaN。`,
            pointLoad.element,
          )
        }
        if (pointLoad.components.every((value) => value === 0)) {
          add(
            'element-point-load-empty',
            `${label} 的三个分量都是 0：它不产生任何作用，请给出非零力或删除该条。`,
            pointLoad.element,
          )
        }
      }
      if (
        pointLoad.frame !== undefined &&
        pointLoad.frame !== 'global' &&
        pointLoad.frame !== 'local'
      ) {
        add(
          'element-point-load-frame-invalid',
          `${label} 的 frame=${String(pointLoad.frame)} 非法：只能是 'global' 或 'local'。`,
          pointLoad.element,
        )
      }
    }

    // 该工况自己的求解能力类型（不是模型级类型）：温度 / 时程序列 / 非线性 /
    // P-Δ 的"是否适用"都由它决定，不能拿别的工况的类型来判。
    const declaredType = declaredAnalysisTypeOf(loadCase)
    checkEquivalentLoads(loadCase, elementIds, nodeIds, dofs, add)
    checkTemperatureLoads(loadCase, declaredType, elementIds, elementById, add)
    checkInitialStrainLoads(loadCase, declaredType, elementIds, elementById, add)
    checkInitialStrain2DLoads(loadCase, declaredType, elementIds, elementById, add)
    checkPrescribedDisplacements(model, loadCase, declaredType, nodeIds, dofs, add)
    checkTimeSeriesLoads(loadCase, declaredType, nodeIds, dofs, add)
    checkNonlinearLoadCase(
      loadCase,
      declaredType,
      elementById,
      add,
      options?.staged === true,
      cableSelfWeightOnly,
    )
    checkPDeltaLoadCase(loadCase, declaredType, add)
    checkGravityElements(loadCase, elementIds, add)
    checkPlateMembranePath(model, loadCase, declaredType, add)
    checkFacePressures(loadCase, declaredType, elementById, add)
    checkSolidCase(loadCase, elementById, solidElementIds, solidOnlyNodes, add)
    // ── 时程结果的内存预算（逐工况）────────────────────────────────
    // 放在荷载校验之后单独算：它同时依赖积分步数（该工况的 spec）、结点数与 dofs。
    checkTimeHistoryMemory(model, declaredType, analysisOptionsByCase.get(loadCase.name), dofs, add)
  }

  // ── 荷载组合 ────────────────────────────────────────────────────
  // **IR 层与文档层同一套判定**：判定口径对齐 `validate-document.ts` 的
  // `combination-*` 与 `combinations.ts` 的 `validateCombinationGeneration`
  // ——引用工况必须存在、系数必须有限、同一工况不能重复给系数；
  // `validateCombinationGeneration` 还要求系数**非零**、`factors` **非空**，
  // 本函数与它完全对齐（那两条在文档校验器里仍是缺口，见交付报告）。
  // IR 没有组合 id、按**组合名**索引结果，所以同一套判定在 IR 这一侧表现为：
  //  - 引用不存在的工况 → `loadcase-missing`；
  //  - 组合名重复 → `combination-duplicate`（结果键会静默覆盖，只剩一条）；
  //  - 系数 NaN / ±Infinity → `combination-factor-invalid`；
  //  - 系数 0 → `combination-factor-invalid`（等于该项不参与组合，会静默少算一项；
  //    与 `validateCombinationGeneration` 的 "factor=0 等于不参与组合" 同口径）；
  //  - `factors` 为空 → `combination-factor-empty`（空组合在结果里静默消失）。
  // 派生层（`derive.ts`）对这几条都显式抛错，但 IR 是求解器的权威输入、
  // 可以由调用方直接构造，所以校验器不能假设"经过派生就一定干净"。
  const combinationNames = new Set<string>()
  for (const combination of model.combinations ?? []) {
    const name = combination.name
    if (combinationNames.has(name)) {
      add(
        'combination-duplicate',
        `荷载组合重名 ${describeValue(name)}：结果与计算书按组合名索引，` +
          '后一条会静默覆盖前一条（只剩一份结果，且无法判断是哪一份）。请改成不同的名字。',
        name,
      )
    }
    combinationNames.add(name)

    if (!isCombinationKind(combination.kind)) {
      add(
        'combination-kind-unknown',
        `荷载组合 ${describeValue(name)} 的种类 ${describeValue(combination.kind)} 不被本程序识别；` +
          `可用值：${COMBINATION_KINDS.join(' / ')}。` +
          '组合种类决定叠加语义，必须在建模时显式给出合法值。',
        name,
      )
    }

    const category: unknown = combination.category
    if (category !== undefined && !isCombinationCategory(category)) {
      add(
        'combination-category-unknown',
        `荷载组合 ${describeValue(name)} 的规范类别 ${describeValue(category)} 不被本程序识别；` +
          `可用值：${COMBINATION_CATEGORIES.join(' / ')}（或省略表示未分类）。`,
        name,
      )
    }

    const responseSpectrumRule: unknown = combination.responseSpectrumRule
    if (
      responseSpectrumRule !== undefined &&
      !isCombinationResponseSpectrumRule(responseSpectrumRule)
    ) {
      add(
        'combination-response-spectrum-rule-unknown',
        `荷载组合 ${name} 的 responseSpectrumRule=${describeValue(responseSpectrumRule)} 不被本程序识别；` +
          '可用值：linear-sum-abs（缺省，L1 幅值和）/ srss / srss-0.85（双向 0.85 SRSS，' +
          '要求恰好两个单水平方向 RSA 来源）。',
        name,
      )
    }

    // 外部 JSON 可能把 factors 写成 null / 数组 / 标量。先做对象守卫：
    // 直接 `Object.keys(null)` 会抛 TypeError，而校验器承诺"报问题并继续"。
    const rawFactors: unknown = combination.factors
    if (typeof rawFactors !== 'object' || rawFactors === null || Array.isArray(rawFactors)) {
      add(
        'combination-factors-invalid',
        `荷载组合 ${describeValue(name)} 的 factors 必须是「工况名 → 系数」对象（实际 ${describeValue(rawFactors)}）：` +
          '每个键是一个荷载工况名，值是该工况的组合系数。',
        name,
      )
      continue
    }
    const factors = rawFactors as Readonly<Record<string, unknown>>
    const factorCaseNames = Object.keys(factors)
    if (factorCaseNames.length === 0) {
      add(
        'combination-factor-empty',
        `荷载组合 ${describeValue(name)} 没有任何分项（factors 为空）：空组合在求解时不会产出结果、` +
          '会从结果里静默消失（与派生层 / 组合生成校验的判定同口径）。' +
          '请补上参与组合的工况与系数，或删除该组合。',
        name,
      )
      continue
    }
    for (const [caseName, factor] of Object.entries(factors)) {
      if (!caseNames.has(caseName)) {
        add(
          'loadcase-missing',
          `荷载组合 ${name} 引用了不存在的工况 ${caseName}`,
          name,
        )
      }
      if (typeof factor !== 'number' || !Number.isFinite(factor)) {
        add(
          'combination-factor-invalid',
          `荷载组合 ${name} 对工况 ${caseName} 的系数 ${describeValue(factor)} 不是有限数值：` +
            'NaN / Infinity 会让整条组合结果失效（位移与端力全变成 NaN，且不报错）。',
          name,
        )
      } else if (factor === 0) {
        add(
          'combination-factor-invalid',
          `荷载组合 ${name} 对工况 ${caseName} 的系数是 0：0 系数等于该项不参与组合，` +
            '会让组合静默少算一项。不参与的工况请从 factors 里删掉；' +
            '若只是暂时不组合，也请移除该分项后重新生成组合。',
          name,
        )
      }
      const referencedType = caseTypeByName.get(caseName)
      if (referencedType === undefined) continue
      // ADR-0075 / ADR-0076 F-18：与 validate-document 的组合类型约束对齐。
      if (combination.kind !== 'linear-add' && referencedType === 'response-spectrum') {
        add(
          'combination-response-spectrum-not-linear-add',
          `荷载组合 ${name} 是 ${combination.kind}，但引用了反应谱工况 ${caseName}：` +
            '当前只允许反应谱参与 linear-add 组合（min = S − R、max = S + R）；' +
            'absolute-add / envelope / srss 引用反应谱的语义尚未定义。',
          name,
        )
      }
      if (
        combination.kind === 'linear-add' &&
        (referencedType === 'nonlinear-static' || referencedType === 'time-history')
      ) {
        add(
          'combination-linear-add-nonlinear',
          `荷载组合 ${name} 是 linear-add（线性叠加），但引用了工况 ${caseName}（${referencedType}）：` +
            '非线性 / 时程结果不能按系数线性叠加；请改用 envelope / absolute-add，' +
            '或把工况改写成串联（continuesFrom）。',
          name,
        )
      }
      if (combination.kind === 'srss' && referencedType !== 'modal' && referencedType !== 'response-spectrum') {
        add(
          'combination-srss-non-conservative',
          `荷载组合 ${name} 是 srss，但引用了工况 ${caseName}（${referencedType}）：` +
            'srss 只对模态结果有意义，对静力工况取平方和会得到没有物理意义的数。' +
            '请改用 linear-add / envelope，或改引用模态工况。',
          name,
        )
      }
    }

    // 组合级 RSA 合成规则：与文档校验 / store / 运行时同一份判定。
    // 枚举非法时上面已报 unknown；这里只对缺省或合法值检查上下文与方向。
    if (
      responseSpectrumRule === undefined ||
      isCombinationResponseSpectrumRule(responseSpectrumRule)
    ) {
      const spectrumSources = factorCaseNames.flatMap((caseName) => {
        if (caseTypeByName.get(caseName) !== 'response-spectrum') return []
        const directions = normalizeResponseSpectrumDirections(
          analysisOptionsByCase.get(caseName)?.responseSpectrum?.directions,
        )
        const factor = factors[caseName]
        return [
          {
            name: caseName,
            ...(typeof factor === 'number' ? { factor } : {}),
            directions,
          },
        ]
      })
      for (const issue of responseSpectrumRuleIssues(
        name,
        combination.kind,
        responseSpectrumRule,
        spectrumSources,
      )) {
        add(issue.code, issue.message, name)
      }
    }
  }

  return {
    // warning 不阻断：`ok` 只回答"有没有 error"。旧问题不带 severity，全部按 error 计。
    ok: !issues.some((issue) => issue.severity !== 'warning'),
    issues,
  }
}

/** `add` 的签名，供拆分出去的检查函数复用。 */
type AddIssue = (
  code: string,
  message: string,
  subject?: string | number,
  severity?: 'error' | 'warning',
) => void

/**
 * 校验**一条工况**的 `massSource`（IR）。
 *
 * 只对需要质量矩阵的工况有意义：模态 / 时程 / 反应谱。其它类型带这个字段
 * 时报 **warning**（不是 error）：静力 / 屈曲结果不由质量决定，静默忽略才是
 * 危险方向——用户会以为模态分析设置影响了静力。
 *
 * 字段本身按运行时不可信数据处理：缺字段 / `null` / `NaN` / 未知结构都
 * 报问题并继续，不抛 TypeError（`validate*` 的统一约定）。
 */
function checkCaseMassSource(
  rawCase: unknown,
  index: number,
  dofs: number,
  nodeIds: ReadonlySet<number>,
  hasPositiveNodeMass: boolean,
  add: (
    code: string,
    message: string,
    subject?: string | number,
    severity?: 'error' | 'warning',
  ) => void,
): void {
  if (!isRecordValue(rawCase)) return
  const massSource = rawCase['massSource']
  if (massSource === undefined) return
  const rawName = rawCase['name']
  const name = typeof rawName === 'string' ? rawName : `cases[${index}]`
  const type = rawCase['type']
  if (type !== 'modal' && type !== 'time-history' && type !== 'response-spectrum') {
    add(
      'masssource-not-applicable',
      `工况 ${describeValue(name)}（${String(type)}）带 massSource：质量源只影响需要质量矩阵的` +
        '分析（模态 / 时程 / 反应谱），对静力 / 屈曲结果没有任何作用。' +
        '字段被保留在 IR 里但不参与求解；请确认这不是"以为设置了质量源"的误解。',
      typeof rawName === 'string' ? rawName : undefined,
      'warning',
    )
    return
  }
  if (!isRecordValue(massSource)) {
    add(
      'masssource-malformed',
      `工况 ${describeValue(name)} 的 massSource 必须是对象（{ selfWeight, nodalMasses }），` +
        `实际 ${describeValue(massSource)}。`,
      typeof rawName === 'string' ? rawName : undefined,
    )
    return
  }
  const selfWeight = massSource['selfWeight']
  if (typeof selfWeight !== 'boolean') {
    add(
      'masssource-self-weight-invalid',
      `工况 ${describeValue(name)} 的 massSource.selfWeight 必须是布尔值，` +
        `实际 ${describeValue(selfWeight)}；它决定是否计入材料密度质量。`,
      typeof rawName === 'string' ? rawName : undefined,
    )
  }
  const nodalMasses = massSource['nodalMasses']
  if (nodalMasses !== undefined && !Array.isArray(nodalMasses)) {
    add(
      'masssource-nodal-masses-invalid',
      `工况 ${describeValue(name)} 的 massSource.nodalMasses 必须是数组，` +
        `实际 ${describeValue(nodalMasses)}。`,
      typeof rawName === 'string' ? rawName : undefined,
    )
    return
  }
  let hasPositiveMass = false
  const entries = Array.isArray(nodalMasses) ? nodalMasses : []
  for (const [massIndex, entry] of entries.entries()) {
    const field = `工况 ${describeValue(name)} 的 massSource.nodalMasses[${massIndex}]`
    if (!isRecordValue(entry)) {
      add('masssource-nodal-mass-invalid', `${field} 必须是对象（{ node, values }）。`, typeof rawName === 'string' ? rawName : undefined)
      continue
    }
    const node = entry['node']
    if (typeof node !== 'number' || !Number.isInteger(node) || !nodeIds.has(node)) {
      add(
        'masssource-node-missing',
        `${field} 的 node=${describeValue(node)} 不在分析模型的结点表里；` +
          '质量必须加在真实存在的结点上。',
        typeof rawName === 'string' ? rawName : undefined,
      )
    }
    const values = entry['values']
    if (!Array.isArray(values) || values.length !== 6) {
      add(
        'masssource-values-invalid',
        `${field} 的 values 必须是 6 个分量 [mX,mY,mZ,rX,rY,rZ]（kg / kg·m²），` +
          `实际 ${describeValue(values)}。`,
        typeof rawName === 'string' ? rawName : undefined,
      )
      continue
    }
    for (const [componentIndex, value] of values.entries()) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        add(
          'masssource-values-invalid',
          `${field} 的 values[${componentIndex}]=${describeValue(value)} 非法：必须是有限非负数。`,
          typeof rawName === 'string' ? rawName : undefined,
        )
        continue
      }
      if (value > 0) hasPositiveMass = true
    }
    if (dofs > 0 && dofs < 6) {
      const rotational = values.slice(3, 6)
      if (rotational.some((value) => typeof value === 'number' && value !== 0)) {
        add(
          'masssource-rotation-unsupported',
          `${field} 给了转动惯量，但模型每结点只有 ${dofs} 个自由度（没有转动自由度）；` +
            '转动分量无处施加，会被静默丢掉。请删掉转动分量，或把模型改为 6 自由度。',
          typeof rawName === 'string' ? rawName : undefined,
        )
      }
    }
  }
  if (selfWeight === false && !hasPositiveMass && !hasPositiveNodeMass) {
    add(
      'masssource-empty',
      `工况 ${describeValue(name)} 的 massSource.selfWeight=false，但质量源转出的节点质量与` +
        '结点附加质量都没有贡献任何质量：质量矩阵将全为零，频率 / 时程结果无意义。' +
        '请给结点设 mass、补上可转质量的荷载样式，或把 selfWeight 改回 true。',
      typeof rawName === 'string' ? rawName : undefined,
    )
  }
}

/**
 * 校验**一条工况**的类型声明，返回它的求解能力类型（`AnalysisType`）。
 *
 * 三条独立的判定：
 *  - `type` 必须是已知的 `CaseType`（`case-type-unknown`，error）；
 *  - 已声明但未实现的工况类型（移动荷载 / 稳态 / PSD / 超静定）只报 **warning**：
 *    IR 允许表达它们，执行时由编排层给 `could-not-start` + `NOT_IMPLEMENTED`
 *    原因（ADR-0024 §1）。报 error 会让"打开一份含未实现工况的文档"连其它
 *    工况都算不了——那正好违反"失败不中断整批"（ADR-0024 §2）；
 *  - `spec.type` 必须与 `type` 一致（`case-spec-type-mismatch`，error）：两个字段
 *    分开写是为了让工况类型在顶层可见，不一致时判别联合会指错一套参数。
 */
function caseAnalysisDeclaration(
  raw: AnalysisCase,
  index: number,
  add: AddIssue,
): string | undefined {
  if (!isRecordValue(raw)) {
    add('case-malformed', `cases[${index}] 必须是工况对象（实际 ${describeValue(raw)}）。`)
    return undefined
  }
  const name: unknown = raw.name
  if (typeof name !== 'string' || name.length === 0) {
    add('case-name-invalid', `cases[${index}].name 必须是非空字符串（实际 ${describeValue(name)}）。`)
    return undefined
  }
  const type: unknown = raw.type
  if (!isCaseType(type)) {
    add(
      'case-type-unknown',
      `工况 ${describeValue(name)} 的类型 ${describeValue(type)} 不被本程序识别；` +
        '可用类型：linear-static / nonlinear-static / staged-construction / modal / ' +
        'response-spectrum / buckling / time-history（以及声明但未实现的 moving-load / ' +
        'steady-state / psd / hyperstatic）。',
      name,
    )
    return undefined
  }
  if (isNotImplementedCaseType(type)) {
    add(
      'case-type-unimplemented',
      `工况 ${describeValue(name)} 的类型 ${type} 已声明但本程序尚未实现：` +
        '该工况执行时会得到 could-not-start（原因 NOT_IMPLEMENTED），不会按线性静力凑合算；' +
        '其余工况照常执行。',
      name,
      'warning',
    )
  }
  const spec: unknown = raw['spec']
  if (isRecordValue(spec) && isCaseType(spec['type']) && spec['type'] !== type) {
    add(
      'case-spec-type-mismatch',
      `工况 ${describeValue(name)} 的 type=${type} 与 spec.type=${String(spec['type'])} 不一致；` +
        'spec 的判别联合必须与工况类型一致，否则会按错误的参数块解读。',
      name,
    )
  }
  return analysisTypeOfKnownCase(raw, type, name, add)
}

/** 已确认 `type` 是合法 `CaseType` 的工况 → 求解能力类型（畸形 spec 不抛异常）。 */
function analysisTypeOfKnownCase(
  raw: AnalysisCase,
  type: CaseType,
  name: string,
  add: AddIssue,
): string | undefined {
  try {
    return caseAnalysisType(raw)
  } catch (error) {
    add(
      'case-spec-malformed',
      `工况 ${describeValue(name)} 的类型是 ${type}，但 spec 无法解读：${describeError(error)}`,
      name,
    )
    return undefined
  }
}

/** 荷载循环里逐工况取求解能力类型；畸形输入返回 `undefined`（问题已在前一段报过）。 */
function declaredAnalysisTypeOf(loadCase: AnalysisCase): string | undefined {
  if (!isRecordValue(loadCase) || !isCaseType(loadCase.type)) return undefined
  try {
    return caseAnalysisType(loadCase)
  } catch {
    return undefined
  }
}

/**
 * 校验求解参数（`analysisOptionsOf` 的产物）。
 *
 * 三条不同的结论：
 *  - `numModes` 本身不合法（0 / 负数 / 小数 / NaN / 非数字）→ **error**：
 *    求解器无法提取负阶模态，继续只会以更难懂的方式失败；
 *  - 类型不是 modal / buckling / response-spectrum 却给了 `numModes` → **warning**：
 *    输入能算，但这个参数没有任何作用，多半是工况类型配错了；
 *  - `timeHistory` 同理：类型是 `time-history` 却缺参数或参数非法 → **error**
 *    （没有 dt / steps 就没有可执行的积分）；类型不是时程却给了 → **warning**。
 *
 * 反应谱的 `responseSpectrum` 是**必填**（没有谱就没有反应谱分析）：缺失 → error，
 * 且各参数（方法 / 阻尼比 / 方向 / 谱数据 / 阶数 / 目标参与比）逐项检查。
 */
function checkAnalysisOptions(raw: unknown, declaredType: string | undefined, add: AddIssue): void {
  const isTimeHistory = declaredType === 'time-history'
  const isResponseSpectrum = declaredType === 'response-spectrum'
  if (raw === undefined || raw === null) {
    if (isTimeHistory) addTimeHistoryMissing(add)
    if (isResponseSpectrum) addResponseSpectrumMissing(add)
    // nonlinear-static **允许**不给参数：缺省值在 IR 契约里写死（DEFAULT_NONLINEAR），
    // 求解器读它。为缺省值报错会把"没特别要求"误判成"配置坏了"。
    return
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    add(
      'analysis-options-invalid',
      `analysisOptions 必须是对象（实际 ${describeValue(raw)}）；` +
        '支持 { numModes?: number, nonlinear?: { loadSteps?, maxIter?, tolerance? }, ' +
        'modal?: { tolerance?, maxIter?, subspaceExtra? }, ' +
        'arcLength?: { maxSteps?, maxIter?, tolerance?, psi? }, ' +
        'pDelta?: { maxIter?, tolerance? }, ' +
        'timeHistory?: { dt, steps, rayleighMass?, rayleighStiffness? }, ' +
        'responseSpectrum?: { method, dampingRatio?, directions, maxModes?, targetMassRatio? } }。' +
        (isTimeHistory ? '时程分析必须给出 timeHistory 积分参数。' : '') +
        (isResponseSpectrum ? '反应谱分析必须给出 responseSpectrum（含谱数据与组合方法）。' : ''),
      'analysisOptions',
    )
    return
  }
  const record = raw as Readonly<Record<string, unknown>>
  checkNumModes(record['numModes'], declaredType, add)
  checkModalOptions(record['modal'], declaredType, add)
  checkNonlinearOptions(record['nonlinear'], declaredType, add)
  checkArcLengthOptions(record['arcLength'], declaredType, add)
  checkPDeltaOptions(record['pDelta'], declaredType, add)
  checkTimeHistoryOptions(record['timeHistory'], declaredType, add)
  checkResponseSpectrumOptions(record['responseSpectrum'], declaredType, record['numModes'], add)
}

/**
 * `analysisOptions.arcLength` 的合法性（弧长法）。
 *
 * 与 `checkNonlinearOptions` 同构，但**额外多一项 `psi`**（首个增量步的载荷因子）：
 *  - 整个字段缺省 → **合法**（用 {@link DEFAULT_ARCLENGTH}）：弧长法没有必填参数；
 *  - 字段存在但不是对象、或某个参数非法 → **error**：内核把 `maxSteps/maxIter ≤ 0`
 *    与 `tolerance ≤ 0` 解释为"用缺省值"、把 `psi ≤ 0 / 非有限` 也退回 0.1——
 *    静默替换用户写下的配置，比报错更危险（同一份文档半年后走另一条路径）；
 *  - 类型不是 arc-length 却给了 → **warning**：参数不会生效，用户需要看到
 *    "它没作用"，而不是整份模型算不了。
 */
function checkArcLengthOptions(
  raw: unknown,
  declaredType: string | undefined,
  add: AddIssue,
): void {
  if (raw === undefined || raw === null) return
  if (declaredType !== 'arc-length') {
    add(
      'analysis-options-arc-length-ignored',
      `分析类型是 ${declaredType ?? 'linear（缺省）'}，但给了 analysisOptions.arcLength：` +
        '弧长法路径参数只对 arc-length 生效，在这份输入里没有任何作用。' +
        '若不是配置错了分析类型，请删掉该字段。',
      'analysisOptions',
      'warning',
    )
    return
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    add(
      'analysis-options-arc-length-invalid',
      `analysisOptions.arcLength 必须是对象（实际 ${describeValue(raw)}）：` +
        '弧长法需要 { maxSteps?: number（≥ 1 的整数）, maxIter?: number（≥ 1 的整数）, ' +
        'tolerance?: number（正的有限数）, psi?: number（正的有限数，首步载荷因子） }；' +
        '整个字段省略表示用缺省值（100 / 50 / 1e-8 / 0.1）。',
      'analysisOptions',
    )
    return
  }
  const record = raw as Readonly<Record<string, unknown>>
  const maxSteps = record['maxSteps']
  if (
    maxSteps !== undefined &&
    (typeof maxSteps !== 'number' || !Number.isInteger(maxSteps) || maxSteps < 1)
  ) {
    add(
      'analysis-options-arc-length-max-steps-invalid',
      `analysisOptions.arcLength.maxSteps 必须是 ≥ 1 的整数（实际 ${describeValue(maxSteps)}）：` +
        '它是弧长法最多走多少步，0 / 负数 / 小数 / NaN 都没有可执行的路径；' +
        '内核还会把这些值静默当作"缺省 100"，用户改过参数却看不出来。',
      'analysisOptions',
    )
  }
  const maxIter = record['maxIter']
  if (
    maxIter !== undefined &&
    (typeof maxIter !== 'number' || !Number.isInteger(maxIter) || maxIter < 1)
  ) {
    add(
      'analysis-options-arc-length-max-iter-invalid',
      `analysisOptions.arcLength.maxIter 必须是 ≥ 1 的整数（实际 ${describeValue(maxIter)}）：` +
        '它是每个路径点的 Newton 迭代上限，0 / 负数 / 小数 / NaN 会让内核静默退回缺省，' +
        '极限点附近本来就需要更多迭代。',
      'analysisOptions',
    )
  }
  const tolerance = record['tolerance']
  if (
    tolerance !== undefined &&
    (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0)
  ) {
    add(
      'analysis-options-arc-length-tolerance-invalid',
      `analysisOptions.arcLength.tolerance 必须是正的有限数（实际 ${describeValue(tolerance)}）：` +
        '它是每个路径点的残差相对容差，0 / 负数 / NaN / Infinity 会让收敛判据失效（内核退回缺省 1e-8）。',
      'analysisOptions',
    )
  }
  const psi = record['psi']
  if (psi !== undefined && (typeof psi !== 'number' || !Number.isFinite(psi) || psi <= 0)) {
    add(
      'analysis-options-arc-length-psi-invalid',
      `analysisOptions.arcLength.psi 必须是正的有限数（实际 ${describeValue(psi)}）：` +
        '它是首个增量步的载荷因子 Δλ（经验值 0.05–0.2），决定初始弧长半径；' +
        '0 / 负数 / NaN 会被内核静默当作缺省 0.1。',
      'analysisOptions',
    )
  }
}

/**
 * `analysisOptions.nonlinear` 的合法性（几何非线性静力）。
 *
 * 三条不同的结论：
 *  - 整个字段缺省 → **合法**（用 {@link DEFAULT_NONLINEAR} 的缺省值）：
 *    "没特别要求"不是"配置坏了"，为它报错会逼调用方抄一遍缺省值；
 *  - 字段存在但不是对象、或某个参数非法 → **error**：loadSteps / maxIter
 *    非正整数、tolerance 非正，会让内核少走步、提前放弃或按 NaN 判收敛，
 *    而返回的仍可能是一份"看起来跑完了"的结果；
 *  - 类型不是 nonlinear-static 却给了 → **warning**：这份参数不会生效，
 *    用户需要看到的是"它没作用"，而不是"整份模型算不了"。
 */
function checkNonlinearOptions(
  raw: unknown,
  declaredType: string | undefined,
  add: AddIssue,
): void {
  if (raw === undefined || raw === null) return
  if (declaredType !== 'nonlinear-static') {
    add(
      'analysis-options-nonlinear-ignored',
      `分析类型是 ${declaredType ?? 'linear（缺省）'}，但给了 analysisOptions.nonlinear：` +
        '增量 / 收敛参数只对 nonlinear-static 生效，在这份输入里没有任何作用。' +
        '若不是配置错了分析类型，请删掉该字段。',
      'analysisOptions',
      'warning',
    )
    return
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    add(
      'analysis-options-nonlinear-invalid',
      `analysisOptions.nonlinear 必须是对象（实际 ${describeValue(raw)}）：` +
        '几何非线性静力需要 { loadSteps?: number（≥ 1 的整数）, maxIter?: number（≥ 1 的整数）, ' +
        'tolerance?: number（正的有限数） }；整个字段省略表示用缺省值。',
      'analysisOptions',
    )
    return
  }
  const record = raw as Readonly<Record<string, unknown>>
  const loadSteps = record['loadSteps']
  if (
    loadSteps !== undefined &&
    (typeof loadSteps !== 'number' || !Number.isInteger(loadSteps) || loadSteps < 1)
  ) {
    add(
      'analysis-options-nonlinear-load-steps-invalid',
      `analysisOptions.nonlinear.loadSteps 必须是 ≥ 1 的整数（实际 ${describeValue(loadSteps)}）：` +
        '它是载荷增量步数，荷载按 λ = 1/loadSteps … 1 加载；0 / 负数 / 小数 / NaN ' +
        '都没有可执行的加载路径。',
      'analysisOptions',
    )
  }
  const maxIter = record['maxIter']
  if (
    maxIter !== undefined &&
    (typeof maxIter !== 'number' || !Number.isInteger(maxIter) || maxIter < 1)
  ) {
    add(
      'analysis-options-nonlinear-max-iter-invalid',
      `analysisOptions.nonlinear.maxIter 必须是 ≥ 1 的整数（实际 ${describeValue(maxIter)}）：` +
        '它是每个增量步的 Newton 迭代上限，0 / 负数 / 小数 / NaN 会让内核' +
        '要么一次都不迭代、要么无法判定何时停止。',
      'analysisOptions',
    )
  }
  const tolerance = record['tolerance']
  if (
    tolerance !== undefined &&
    (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0)
  ) {
    add(
      'analysis-options-nonlinear-tolerance-invalid',
      `analysisOptions.nonlinear.tolerance 必须是正的有限数（实际 ${describeValue(tolerance)}）：` +
        '它是残差相对容差；0 / 负数 / NaN / Infinity 会让收敛判据失效' +
        '（永远不收敛，或第一次迭代就被判成收敛）。',
      'analysisOptions',
    )
  }
}

/**
 * `analysisOptions.pDelta` 的合法性（P-Δ 二阶分析）。
 *
 * 三条结论与 `nonlinear` 完全同构：
 *  - 整个字段缺省 → **合法**（用 {@link DEFAULT_PDELTA}：20 / 1e-6）；
 *  - 字段存在但不是对象、或参数非法 → **error**：`maxIter` 非正整数会让内核
 *    少迭代（提前放弃却仍返回结果）、`tolerance` 非正/非有限会让收敛判据失效
 *    （永远不收敛或第一次就被判成收敛）；
 *  - 类型不是 p-delta 却给了 → **warning**：这份参数不会生效，用户需要看到的是
 *    "它没作用"，而不是"整份模型算不了"。
 */
function checkPDeltaOptions(raw: unknown, declaredType: string | undefined, add: AddIssue): void {
  if (raw === undefined || raw === null) return
  if (declaredType !== 'p-delta') {
    add(
      'analysis-options-pdelta-ignored',
      `分析类型是 ${declaredType ?? 'linear（缺省）'}，但给了 analysisOptions.pDelta：` +
        '几何刚度回代的迭代参数只对 p-delta 生效，在这份输入里没有任何作用。' +
        '若不是配置错了分析类型，请删掉该字段。',
      'analysisOptions',
      'warning',
    )
    return
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    add(
      'analysis-options-pdelta-invalid',
      `analysisOptions.pDelta 必须是对象（实际 ${describeValue(raw)}）：` +
        'P-Δ 分析需要 { maxIter?: number（≥ 1 的整数）, tolerance?: number（正的有限数） }；' +
        '整个字段省略表示用缺省值（20 / 1e-6）。',
      'analysisOptions',
    )
    return
  }
  const record = raw as Readonly<Record<string, unknown>>
  const maxIter = record['maxIter']
  if (
    maxIter !== undefined &&
    (typeof maxIter !== 'number' || !Number.isInteger(maxIter) || maxIter < 1)
  ) {
    add(
      'analysis-options-pdelta-max-iter-invalid',
      `analysisOptions.pDelta.maxIter 必须是 ≥ 1 的整数（实际 ${describeValue(maxIter)}）：` +
        '它是几何刚度回代的最大轮数，0 / 负数 / 小数 / NaN 都无法定义迭代；' +
        '轮数用尽时内核返回"最后一轮位移"并置 converged=false，不会报错。',
      'analysisOptions',
    )
  }
  const tolerance = record['tolerance']
  if (
    tolerance !== undefined &&
    (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0)
  ) {
    add(
      'analysis-options-pdelta-tolerance-invalid',
      `analysisOptions.pDelta.tolerance 必须是正的有限数（实际 ${describeValue(tolerance)}）：` +
        '它是位移相对收敛容差 ‖u_k − u_{k−1}‖/‖u_k‖；0 / 负数 / NaN / Infinity 会让收敛判据失效' +
        '（永远不收敛，或第一轮就被判成收敛）。',
      'analysisOptions',
    )
  }
}

/** `numModes` 的存在性与合法性。 */
function checkNumModes(
  numModes: unknown,
  declaredType: string | undefined,
  add: AddIssue,
): void {
  if (numModes === undefined) return
  if (
    typeof numModes !== 'number' ||
    !Number.isInteger(numModes) ||
    numModes < 1 ||
    numModes > MAX_MODAL_COUNT
  ) {
    add(
      'analysis-options-num-modes-invalid',
      `analysisOptions.numModes 必须是 1–${MAX_MODAL_COUNT} 的整数（实际 ${describeValue(numModes)}）：` +
        '它是要提取的模态数，0 / 负数 / 小数 / NaN 无法求解；' +
        `超过 ${MAX_MODAL_COUNT} 阶会让一次求解变成几分钟 / 几 GB，工程上没有意义。`,
      'analysisOptions',
    )
    return
  }
  const typeLabel = declaredType ?? 'linear（缺省）'
  // response-spectrum 也要提取模态（先解特征值再组合），所以 numModes 对它有意义：
  // 它决定"请求多少阶"，进而决定自动截断时最多能拿到多少阶。
  if (
    declaredType !== 'modal' &&
    declaredType !== 'buckling' &&
    declaredType !== 'response-spectrum'
  ) {
    add(
      'analysis-options-num-modes-ignored',
      `分析类型是 ${typeLabel}，但给了 analysisOptions.numModes=${numModes}：` +
        '模态数只对 modal / buckling / response-spectrum 生效，在这份输入里没有任何作用。' +
        '若不是配置错了分析类型，请删掉该字段。',
      'analysisOptions',
      'warning',
    )
  }
}

/**
 * `analysisOptions.modal` 的合法性（模态子空间迭代收敛参数，B-06）。
 *
 * 三项都直接决定结果：`tolerance` 决定迭代停在哪一步、`maxIter` 决定会不会
 * 提前放弃、`subspaceExtra` 改变子空间维度与迭代路径。非法值必须报 error，
 * 否则内核可能"不收敛却返回结果"或"第一轮就判收敛"，结果看起来完全正常。
 *
 * 缺省整个字段 / 某个参数都**合法**（用 {@link DEFAULT_MODAL_OPTIONS}）；
 * 类型不是 modal / response-spectrum 却给了 → warning（参数不会生效）。
 */
function checkModalOptions(
  raw: unknown,
  declaredType: string | undefined,
  add: AddIssue,
): void {
  if (raw === undefined) return
  if (declaredType !== 'modal' && declaredType !== 'response-spectrum') {
    add(
      'analysis-options-modal-ignored',
      `分析类型是 ${declaredType ?? 'linear（缺省）'}，但给了 analysisOptions.modal：` +
        '模态子空间迭代参数只对 modal / response-spectrum 生效，在这份输入里没有任何作用。' +
        '若不是配置错了分析类型，请删掉该字段。',
      'analysisOptions',
      'warning',
    )
    return
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    add(
      'analysis-options-modal-invalid',
      `analysisOptions.modal 必须是对象（实际 ${describeValue(raw)}）：` +
        '支持 { tolerance?: number（正的有限数）, maxIter?: number（≥ 1 的整数）, ' +
        'subspaceExtra?: number（≥ 0 的整数） }；省略表示用内核缺省（1e-10 / 100 / 8）。',
      'analysisOptions',
    )
    return
  }
  const record = raw as Readonly<Record<string, unknown>>
  const tolerance = record['tolerance']
  if (
    tolerance !== undefined &&
    (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0)
  ) {
    add(
      'analysis-options-modal-tolerance-invalid',
      `analysisOptions.modal.tolerance 必须是正的有限数（实际 ${describeValue(tolerance)}）：` +
        '它是子空间迭代的特征值相对收敛容差；0 / 负数 / NaN / Infinity 会让收敛判据失效' +
        '（永远不收敛，或第一轮就被判成收敛）。',
      'analysisOptions',
    )
  }
  const maxIter = record['maxIter']
  if (
    maxIter !== undefined &&
    (typeof maxIter !== 'number' ||
      !Number.isInteger(maxIter) ||
      maxIter < 1 ||
      maxIter > MAX_MODAL_ITER)
  ) {
    add(
      'analysis-options-modal-max-iter-invalid',
      `analysisOptions.modal.maxIter 必须是 1–${MAX_MODAL_ITER} 的整数（实际 ${describeValue(maxIter)}）：` +
        '它是子空间迭代的最大次数；0 / 负数 / 小数 / NaN 会让内核一次都不迭代，' +
        '或无法判定何时停止；超过上限的大值会让一次求解变成长时间占用。',
      'analysisOptions',
    )
  }
  const subspaceExtra = record['subspaceExtra']
  if (
    subspaceExtra !== undefined &&
    (typeof subspaceExtra !== 'number' ||
      !Number.isInteger(subspaceExtra) ||
      subspaceExtra < 0 ||
      subspaceExtra > MAX_MODAL_SUBSPACE_EXTRA)
  ) {
    add(
      'analysis-options-modal-subspace-extra-invalid',
      `analysisOptions.modal.subspaceExtra 必须是 0–${MAX_MODAL_SUBSPACE_EXTRA} 的整数（实际 ${describeValue(subspaceExtra)}）：` +
        '它是子空间额外维数（p = q + extra）；0 表示不加维数，负数 / 小数 / NaN / 超过上限都不接受。',
      'analysisOptions',
    )
  }
}

/** `timeHistory` 的存在性、类型与参数合法性。 */
function checkTimeHistoryOptions(
  raw: unknown,
  declaredType: string | undefined,
  add: AddIssue,
): void {
  const isTimeHistory = declaredType === 'time-history'
  if (raw === undefined || raw === null) {
    if (isTimeHistory) addTimeHistoryMissing(add)
    return
  }
  if (!isTimeHistory) {
    // 参数对本次求解没有任何作用。**只报 warning、不按 error 拦下**：
    // 一份从 modal 改成 linear 的模型可以带着无用的时程参数继续算，
    // 用户需要看到的是"这参数没生效"，而不是"整份模型算不了"。
    add(
      'analysis-options-time-history-ignored',
      `分析类型是 ${declaredType ?? 'linear（缺省）'}，但给了 analysisOptions.timeHistory：` +
        '积分参数只对 time-history 生效，在这份输入里没有任何作用。' +
        '若不是配置错了分析类型，请删掉该字段。',
      'analysisOptions',
      'warning',
    )
    return
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    add(
      'analysis-options-time-history-invalid',
      `analysisOptions.timeHistory 必须是对象（实际 ${describeValue(raw)}）：` +
        '时程分析需要 { dt: number, steps: number, rayleighMass?: number, rayleighStiffness?: number }。',
      'analysisOptions',
    )
    return
  }
  const record = raw as Readonly<Record<string, unknown>>
  const dt = record['dt']
  if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) {
    add(
      'analysis-options-time-history-dt-invalid',
      `analysisOptions.timeHistory.dt 必须是正的有限数（实际 ${describeValue(dt)}，单位 s）：` +
        '它同时决定积分精度与总时长；0 / 负数 / NaN / Infinity 都无法求解。',
      'analysisOptions',
    )
  }
  const steps = record['steps']
  if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 1) {
    add(
      'analysis-options-time-history-steps-invalid',
      `analysisOptions.timeHistory.steps 必须是 ≥ 1 的整数（实际 ${describeValue(steps)}）：` +
        '它是积分步数，总时长 = dt × steps；0 / 负数 / 小数 / NaN 都无法求解。',
      'analysisOptions',
    )
  }
  checkRayleigh(record, 'rayleighMass', add)
  checkRayleigh(record, 'rayleighStiffness', add)
}

/** Rayleigh 系数：缺省 0；给出时必须有限且 ≥ 0（负阻尼会向系统注入能量）。 */
function checkRayleigh(
  record: Readonly<Record<string, unknown>>,
  key: 'rayleighMass' | 'rayleighStiffness',
  add: AddIssue,
): void {
  const value = record[key]
  if (value === undefined) return
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    add(
      'analysis-options-time-history-rayleigh-invalid',
      `analysisOptions.timeHistory.${key} 必须是有限且 ≥ 0 的数（实际 ${describeValue(value)}）：` +
        '它是 C = αM + βK 中的 Rayleigh 阻尼系数；负值会给系统注入能量（结果发散），' +
        'NaN / Infinity 会让整条历史变成 NaN。',
      'analysisOptions',
    )
  }
}

/** "时程分析缺 timeHistory 参数"的统一错误文案（可操作）。 */
function addTimeHistoryMissing(add: AddIssue): void {
  add(
    'analysis-options-time-history-missing',
    '分析类型是 time-history，但没有给出 analysisOptions.timeHistory 积分参数：' +
      '时程分析必须指定时间步长与步数（{ dt: number（s，> 0）, steps: number（≥ 1 的整数）, ' +
      'rayleighMass?, rayleighStiffness? }）。没有它们就没有可执行的积分，' +
      '不会替你猜一组默认值后继续算。',
    'analysisOptions',
  )
}

/**
 * `analysisOptions.responseSpectrum` 的合法性（反应谱）。
 *
 * 与其它分析的参数校验立场一致：
 *  - 类型是 response-spectrum 却**缺这个字段** → **error**：谱是本次分析的输入，
 *    平台不内置任何规范谱，没有它就没有可算的量；
 *  - 类型不是 response-spectrum 却给了 → **warning**：参数不会生效；
 *  - 字段存在但**谱数据本身坏了** → **error**：点列乱序 / 非有限 / 负谱值 /
 *    log-log 下出现 0 周期或 0 谱值，都会让插值在某个周期区间给出错误数值，
 *    而错误数值看起来完全正常——这类输入必须在开算前拦住。
 *
 * 谱数据是**用户/规范插件提供的外部数据**，本函数不判断它对应哪条规范，
 * 只判断"数值与结构是否自洽"。
 */
function checkResponseSpectrumOptions(
  raw: unknown,
  declaredType: string | undefined,
  numModes: unknown,
  add: AddIssue,
): void {
  const isResponseSpectrum = declaredType === 'response-spectrum'
  if (raw === undefined || raw === null) {
    if (isResponseSpectrum) addResponseSpectrumMissing(add)
    return
  }
  if (!isResponseSpectrum) {
    add(
      'analysis-options-response-spectrum-ignored',
      `分析类型是 ${declaredType ?? 'linear（缺省）'}，但给了 analysisOptions.responseSpectrum：` +
        '谱数据与组合方法只对 response-spectrum 生效，在这份输入里没有任何作用。' +
        '若不是配置错了分析类型，请删掉该字段。',
      'analysisOptions',
      'warning',
    )
    return
  }
  if (!isRecordValue(raw)) {
    add(
      'analysis-options-response-spectrum-invalid',
      `analysisOptions.responseSpectrum 必须是对象（实际 ${describeValue(raw)}）：` +
        '反应谱需要 { method: \'SRSS\' | \'CQC\' | \'ABS\', dampingRatio?, ' +
        'directions: [{ dir, spectrum, factor? }], maxModes?, targetMassRatio? }。',
      'analysisOptions',
    )
    return
  }
  const record = raw

  const method = record['method']
  if (!(SPECTRUM_METHODS as readonly unknown[]).includes(method)) {
    add(
      'analysis-options-response-spectrum-method-invalid',
      `组合方法 method=${describeValue(method)} 不支持：只接受 'SRSS'（平方和开方）、` +
        '\'CQC\'（完全二次组合）、\'ABS\'（绝对值求和）。' +
        '方法决定峰值怎么组合，缺省或猜测都会给出一个看似合理的结果。',
      'analysisOptions',
    )
  }

  const dampingRatio = record['dampingRatio']
  if (dampingRatio !== undefined) {
    if (
      typeof dampingRatio !== 'number' ||
      !Number.isFinite(dampingRatio) ||
      dampingRatio < 0 ||
      dampingRatio >= 1
    ) {
      add(
        'analysis-options-response-spectrum-damping-invalid',
        `CQC 阻尼比 dampingRatio=${describeValue(dampingRatio)} 非法：必须是 0 ≤ ζ < 1 的有限数` +
          '（缺省 0.05）。ζ 只在 CQC 里用于计算相邻模态相关系数；ζ ≥ 1 没有物理意义，' +
          'NaN / Infinity 会让相关系数失效。',
        'analysisOptions',
      )
    }
    // v4 起 `damping` 是 ResponseSpectrumCaseSpec 的**必填**字段（谱的阻尼是输入的
    // 一部分，进 IR / 哈希）。因此 SRSS / ABS 下不再报“dampingRatio 无作用”的
    // warning：那会把一条合规文档每条都标黄。CQC 之外的组合确实不用它算相关系数，
    // 但它仍是"这条谱在什么阻尼下给出"的声明，保留即可。
  }

  const targetMassRatio = record['targetMassRatio']
  if (targetMassRatio !== undefined) {
    if (
      typeof targetMassRatio !== 'number' ||
      !Number.isFinite(targetMassRatio) ||
      targetMassRatio <= 0 ||
      targetMassRatio > 1
    ) {
      add(
        'analysis-options-response-spectrum-target-invalid',
        `累计质量参与比目标 targetMassRatio=${describeValue(targetMassRatio)} 非法：` +
          '必须是 0 < 目标 ≤ 1 的有限数（缺省 0.9）。未达到目标只给 warning，' +
          '但目标本身写错（0 / 负数 / 大于 1）会让"够不够"的判断失去意义。',
        'analysisOptions',
      )
    }
  }

  const maxModes = record['maxModes']
  if (maxModes !== undefined) {
    if (typeof maxModes !== 'number' || !Number.isInteger(maxModes) || maxModes < 1) {
      add(
        'analysis-options-response-spectrum-max-modes-invalid',
        `maxModes=${describeValue(maxModes)} 非法：必须是 ≥ 1 的整数。` +
          '它决定实际使用多少阶模态（超过内核返回的 rank(M) 时用 rank 并给 warning）。',
        'analysisOptions',
      )
    } else if (
      typeof numModes === 'number' &&
      Number.isInteger(numModes) &&
      numModes >= 1 &&
      maxModes !== numModes
    ) {
      // 两个"阶数"来源同时给出且不一致：反应谱按 maxModes 提取/使用，numModes 被忽略。
      // 不静默——"我写了 numModes=20 却只算了 5 阶"是最容易让人误判结果覆盖面的错误。
      add(
        'analysis-options-response-spectrum-mode-count-conflict',
        `同时给了 analysisOptions.numModes=${numModes} 与 responseSpectrum.maxModes=${maxModes}，` +
          '两者含义重叠：反应谱按 maxModes 提取并使用模态，numModes 对本次分析不起作用。' +
          '请只保留一个（想指定阶数用 maxModes；想按参与比自动截断则两者都不给）。',
        'analysisOptions',
        'warning',
      )
    }
  }

  checkResponseSpectrumDirections(record['directions'], add)
}

/** 反应谱方向列表：非空、`dir` 合法且不重复、每条谱数据自洽。 */
function checkResponseSpectrumDirections(raw: unknown, add: AddIssue): void {
  if (!Array.isArray(raw)) {
    add(
      'analysis-options-response-spectrum-directions-invalid',
      `analysisOptions.responseSpectrum.directions 必须是数组（实际 ${describeValue(raw)}）：` +
        '每条 { dir: 0|1|2（X/Y/Z）, spectrum: { points, kind, interpolation? }, factor? }。' +
        '平台不内置任何规范谱，必须给出至少一个方向的谱。',
      'analysisOptions',
    )
    return
  }
  if (raw.length === 0) {
    add(
      'analysis-options-response-spectrum-directions-empty',
      'analysisOptions.responseSpectrum.directions 是空数组：反应谱分析至少要有一条谱。' +
        '谱由用户或规范插件提供（本平台不做规范谱），不会替你补一条。',
      'analysisOptions',
    )
    return
  }
  const seen = new Set<number>()
  for (let index = 0; index < raw.length; index++) {
    const entry: unknown = raw[index]
    if (!isRecordValue(entry)) {
      add(
        'analysis-options-response-spectrum-direction-invalid',
        `directions[${index}] 必须是对象 { dir, spectrum, factor? }（实际 ${describeValue(entry)}）。`,
        'analysisOptions',
      )
      continue
    }
    const dir = entry['dir']
    if (typeof dir !== 'number' || (dir !== 0 && dir !== 1 && dir !== 2)) {
      add(
        'analysis-options-response-spectrum-dir-invalid',
        `directions[${index}].dir=${describeValue(dir)} 非法：只接受 0（X）/ 1（Y）/ 2（Z）。` +
          '方向错了不会报错，只会把谱加在错误的自由度上。',
        'analysisOptions',
      )
    } else if (seen.has(dir)) {
      add(
        'analysis-options-response-spectrum-dir-duplicate',
        `方向 ${['X', 'Y', 'Z'][dir]} 出现了多条谱（directions[${index}] 重复）：` +
          '同一方向的多个谱既不是叠加也不是取大，语义只能由调用方决定。' +
          '请合并成一条谱，或分两次分析。',
        'analysisOptions',
      )
    } else {
      seen.add(dir)
    }
    const factor = entry['factor']
    if (factor !== undefined) {
      if (typeof factor !== 'number' || !Number.isFinite(factor)) {
        add(
          'analysis-options-response-spectrum-factor-invalid',
          `directions[${index}].factor=${describeValue(factor)} 非法：多方向合成系数必须是有限数。`,
          'analysisOptions',
        )
      } else if (factor < 0) {
        add(
          'analysis-options-response-spectrum-factor-negative',
          `directions[${index}].factor=${String(factor)} 非法：反应谱结果按正幅值合成，` +
            '多方向合成系数必须 ≥ 0（ADR-0075）。负系数会破坏"RSA 工况只有正幅值"的语义；' +
            '如需方向性 ± 包络，请建立含该 RSA 工况的 linear-add 组合。',
          'analysisOptions',
        )
      } else if (factor === 0) {
        add(
          'analysis-options-response-spectrum-factor-zero',
          `directions[${index}].factor=0：该方向对合成结果的贡献恒为 0，等于它不参与合成。` +
            '若这是有意的，请从 directions 里删掉该方向；否则请给出正确的系数。',
          'analysisOptions',
          'warning',
        )
      }
    }
    checkResponseSpectrumSpec(entry['spectrum'], `directions[${index}].spectrum`, add)
  }
}

/** 一条谱数据（点列 + 量纲 + 插值方式）的合法性；任何坏数据都不抛异常。 */
function checkResponseSpectrumSpec(raw: unknown, path: string, add: AddIssue): void {
  if (!isRecordValue(raw)) {
    add(
      'analysis-options-response-spectrum-spec-invalid',
      `${path} 必须是对象 { points, kind, interpolation? }（实际 ${describeValue(raw)}）。`,
      'analysisOptions',
    )
    return
  }
  const kind = raw['kind']
  if (kind !== 'acceleration' && kind !== 'displacement') {
    add(
      'analysis-options-response-spectrum-kind-invalid',
      `${path}.kind=${describeValue(kind)} 非法：只接受 'acceleration'（伪加速度谱，m/s²）` +
        '或 \'displacement\'（位移谱，m）。量纲判断错会让响应差一个 ω² 的因子，' +
        '而结果看起来仍然"像个位移"。',
      'analysisOptions',
    )
  }
  const interpolation = raw['interpolation']
  if (interpolation !== undefined && interpolation !== 'linear' && interpolation !== 'log-log') {
    add(
      'analysis-options-response-spectrum-interpolation-invalid',
      `${path}.interpolation=${describeValue(interpolation)} 非法：只接受 'linear' 或 'log-log'` +
        '（缺省 linear）。',
      'analysisOptions',
    )
  }
  // 只有显式写 'log-log' 时才要求正周期/正谱值；缺省 'linear' 允许 T=0 的锚点。
  const effectiveInterpolation = interpolation === 'log-log' ? 'log-log' : 'linear'

  const points = raw['points']
  if (!Array.isArray(points)) {
    add(
      'analysis-options-response-spectrum-points-invalid',
      `${path}.points 必须是数组（实际 ${describeValue(points)}）：` +
        '至少一个 { period（s）, value } 数据点。',
      'analysisOptions',
    )
    return
  }
  if (points.length === 0) {
    add(
      'analysis-options-response-spectrum-points-empty',
      `${path}.points 是空数组：没有谱值就无法在结构周期上取值。`,
      'analysisOptions',
    )
    return
  }
  let previousPeriod: number | undefined
  let logLogProblemReported = false
  for (let index = 0; index < points.length; index++) {
    const point: unknown = points[index]
    if (!isRecordValue(point)) {
      add(
        'analysis-options-response-spectrum-point-invalid',
        `${path}.points[${index}] 必须是对象 { period, value }（实际 ${describeValue(point)}）。`,
        'analysisOptions',
      )
      continue
    }
    const period = point['period']
    const periodOk =
      typeof period === 'number' && Number.isFinite(period) && period >= 0
    if (!periodOk) {
      add(
        'analysis-options-response-spectrum-period-invalid',
        `${path}.points[${index}].period=${describeValue(period)} 非法：必须是 ≥ 0 的有限数（单位 s）。`,
        'analysisOptions',
      )
    } else {
      if (previousPeriod !== undefined && !(period > previousPeriod)) {
        add(
          'analysis-options-response-spectrum-period-order',
          `${path}.points 的周期必须严格升序：points[${index}].period=${String(period)} ` +
            `不大于前一个 ${String(previousPeriod)}。乱序点列会让同一周期落在不同插值区间——` +
            '不同实现给出不同结果，却都不会报错。',
          'analysisOptions',
        )
      }
      previousPeriod = period
      if (effectiveInterpolation === 'log-log' && !(period > 0) && !logLogProblemReported) {
        logLogProblemReported = true
        add(
          'analysis-options-response-spectrum-log-log-period',
          `${path} 使用 log-log 插值，但 points[${index}].period=${String(period)}：` +
            '对数插值要求周期 > 0。若谱在 T=0 处有值（如 PGA），请显式写 interpolation: \'linear\'。',
          'analysisOptions',
        )
      }
    }
    const value = point['value']
    const valueOk =
      typeof value === 'number' && Number.isFinite(value) && value >= 0
    if (!valueOk) {
      add(
        'analysis-options-response-spectrum-value-invalid',
        `${path}.points[${index}].value=${describeValue(value)} 非法：` +
          '谱值是幅值，必须是有限非负数（负值没有物理意义；NaN / Infinity 会让整条响应变成 NaN）。',
        'analysisOptions',
      )
    } else if (effectiveInterpolation === 'log-log' && !(value > 0) && !logLogProblemReported) {
      logLogProblemReported = true
      add(
        'analysis-options-response-spectrum-log-log-value',
        `${path} 使用 log-log 插值，但 points[${index}].value=${String(value)}：` +
          '对数插值要求谱值 > 0。请换一组点列，或显式写 interpolation: \'linear\'。',
        'analysisOptions',
      )
    }
  }
}

/** "反应谱缺 responseSpectrum"的统一错误文案（可操作）。 */
function addResponseSpectrumMissing(add: AddIssue): void {
  add(
    'analysis-options-response-spectrum-missing',
    '分析类型是 response-spectrum，但没有给出 analysisOptions.responseSpectrum：' +
      '反应谱分析必须指定组合方法（SRSS / CQC / ABS）与至少一个方向的谱数据' +
      '（{ method, directions: [{ dir, spectrum }], dampingRatio?, maxModes?, targetMassRatio? }）。' +
      '谱由用户或规范插件以数据形式提供——本平台不内置任何规范谱，' +
      '不会替你挑一条后继续算。',
    'analysisOptions',
  )
}

/**
 * 时程结果的**内存预算**估算：`bytes ≈ 3 × (steps + 1) × ndof × 8`。
 *
 * 适配层（`bio-struct-solver-femrs` 的 `timeHistoryOutcomeOf`）会把内核返回的
 * 位移 / 速度 / 加速度**三条全长历史**都转成 JS 侧的 f64 数组，每条
 * `(steps + 1) × ndof` 个元素；内核自己也持有同一批数据。因此步数 × 自由度
 * 一旦放大，内存是线性膨胀的：1000 结点 × dofs=6 × 10000 步 ≈ 1.44 GB
 * （仅位移 480 MB）。这类输入不会让内核报错，只会在真实机器上 OOM 或拖死界面，
 * 所以必须在 IR 校验期给出估算。
 *
 * 只对 `time-history` 生效：其它分析类型下 `steps` 本来就不参与计算
 * （只报 `analysis-options-time-history-ignored` warning）。
 *
 * 阈值见 {@link TIME_HISTORY_MEMORY_WARNING_BYTES} / {@link TIME_HISTORY_MEMORY_ERROR_BYTES}。
 */
function checkTimeHistoryMemory(
  model: AnalysisModel,
  declaredType: string | undefined,
  analysisOptions: AnalysisOptions | undefined,
  dofs: number,
  add: AddIssue,
): void {
  if (declaredType !== 'time-history' || dofs <= 0) return
  const timeHistory: unknown = analysisOptions?.timeHistory
  if (typeof timeHistory !== 'object' || timeHistory === null) return
  const steps = (timeHistory as Readonly<Record<string, unknown>>)['steps']
  // steps 非法已由 checkTimeHistoryOptions 报过，这里不重复估算：
  // 没有合法步数就没有可执行的内存预算。
  if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 1) return

  const nodeCount = model.nodes.length
  if (nodeCount === 0) return
  const ndof = nodeCount * dofs
  const frames = steps + 1
  const bytes = TIME_HISTORY_HISTORY_COUNT * frames * ndof * TIME_HISTORY_BYTES_PER_VALUE
  // 128 MB 以下不提示：小模型的内存占用是噪声，不该每次都弹一条问题。
  if (bytes <= TIME_HISTORY_MEMORY_WARNING_BYTES) return

  const estimation =
    `${TIME_HISTORY_HISTORY_COUNT} 条全长历史 × ${frames} 帧 × ${ndof} 自由度` +
    `（${nodeCount} 结点 × dofs=${dofs}）× ${TIME_HISTORY_BYTES_PER_VALUE} B`
  if (bytes > TIME_HISTORY_MEMORY_ERROR_BYTES) {
    add(
      'time-history-memory-exceeded',
      `时程分析预计占用约 ${formatBytes(bytes)} 内存（${estimation}），` +
        `超过经验上限 ${formatBytes(TIME_HISTORY_MEMORY_ERROR_BYTES)}：` +
        '适配层会同时保留位移 / 速度 / 加速度三条全长 f64 历史，内存随 steps × 结点数 × dofs 线性增长，' +
        '继续求解很可能直接耗尽内存（wasm 线性内存上限 4 GB，且内核与 JS 各持有一份）。' +
        '请减小 analysisOptions.timeHistory.steps、减少模型自由度（合并结点 / 降低 dofs），' +
        '或只保留位移历史后重算（当前适配层固定保留三条，需要改求解器）。' +
        '该上限是经验值（普通机器的可用内存），不是物理限制。',
      'analysisOptions',
    )
    return
  }
  add(
    'time-history-memory-warning',
    `时程分析预计占用约 ${formatBytes(bytes)} 内存（${estimation}），` +
      `超过 ${formatBytes(TIME_HISTORY_MEMORY_WARNING_BYTES)} 的提示阈值：` +
      '输入仍然合法，但大内存会拖慢交互、也更容易在低配机器上失败。' +
      '建议减小 analysisOptions.timeHistory.steps、合并结点，或只保留位移历史。',
    'analysisOptions',
    'warning',
  )
}

/** 把字节数写成 GB / MB（1 KB = 1024 B），仅用于内存预算提示。 */
function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

/**
 * 校验工况上的**时间序列荷载**（时程分析）。
 *
 * 严重程度的分工（每一条都写清"为什么不是另一种"）：
 *
 *  - 非时程类型给了 `timeSeries` → **warning**：这份荷载不会被施加，
 *    但模型逐位仍能按原类型求解；用户需要看到的是"它没生效"，而不是"算不了"。
 *  - 时程类型下 `forces` / `elementLoads` 与 `timeSeries` 并存 → **warning**：
 *    时程分析只按时间序列荷载施加，静态值是同一工况里的残留。结果仍然正确可解释
 *    （只要用户知道静态值被忽略），所以不拦；但**绝不静默**——消息里明说被忽略。
 *  - 时程类型下带 `gravity ≠ 0` → **error**：内核瞬态分析没有重力入口
 *    （`solveTransient` 只接受 `addPattern` 的时间序列荷载），自重会被**悄悄丢掉**。
 *    自重在时程分析里往往是主要荷载，折算成 `const` 时程必须由调用方显式完成，
 *    不能让适配层假装做了；因此这里拦下并要求改写。
 *  - 时间序列自身的字段（结点 / 自由度 / 类型 / 参数）在任何时程模型里都必须合法：
 *    坏数据在内核里会变成整条 NaN 历史，而且**不会报错**（`a=NaN` 时载荷恒为 NaN）。
 *
 * 空数组不在这里判：`timeSeries: []` 是"声明了时程工况但没有荷载"，
 * 由求解器在挑工况时显式失败（"一次只跑一条工况"的判定也在求解器）。
 */
function checkTimeSeriesLoads(
  loadCase: AnalysisCase,
  declaredType: string | undefined,
  nodeIds: ReadonlySet<number>,
  dofs: number,
  add: AddIssue,
): void {
  const raw: unknown = loadCase.timeSeries
  const groundMotion: unknown = loadCase.groundMotion
  if (raw === undefined && groundMotion === undefined) return
  const isTimeHistory = declaredType === 'time-history'
  if (!isTimeHistory) {
    const declaredInputs = [
      ...(raw === undefined ? [] : ['timeSeries']),
      ...(groundMotion === undefined ? [] : ['groundMotion']),
    ]
    add(
      'loadcase-timeseries-ignored',
      `工况「${loadCase.name}」给了 ${declaredInputs.join(' / ')}，但分析类型是 ` +
        `${declaredType ?? 'linear（缺省）'}：时间序列荷载与地面运动只在 time-history ` +
        '分析中施加，本次求解不会用到它们。若要做时程分析，请把分析类型改成 time-history。',
      loadCase.name,
      'warning',
    )
    return
  }
  if (raw !== undefined && !Array.isArray(raw)) {
    add(
      'loadcase-timeseries-invalid',
      `工况「${loadCase.name}」的 timeSeries 必须是数组（实际 ${describeValue(raw)}）：` +
        '每一项是 { node, dof, kind: "const" | "linear" | "trig" | "table", a?, b?, c?, points? }。',
      loadCase.name,
    )
  }

  if ((loadCase.forces?.length ?? 0) > 0) {
    add(
      'loadcase-forces-in-time-history',
      `工况「${loadCase.name}」同时给了静态 forces 与 timeSeries：时程分析只按时间序列荷载` +
        '施加，静态 forces 会被**忽略**（不叠加、也不会让结果报错）。' +
        '请删除 forces，或把它们改写成 const 类型的时间序列荷载。',
      loadCase.name,
      'warning',
    )
  }
  if ((loadCase.elementLoads?.length ?? 0) > 0) {
    add(
      'loadcase-element-loads-in-time-history',
      `工况「${loadCase.name}」给了单元均布荷载 elementLoads，但时程分析只支持结点时间序列荷载：` +
        '内核瞬态分析没有单元荷载入口，这些均布荷载会被**忽略**。' +
        '请把单元荷载折算成等效结点时程荷载（timeSeries）。',
      loadCase.name,
      'warning',
    )
  }
  const gravity = loadCase.gravity ?? 0
  if (gravity !== 0) {
    add(
      'loadcase-gravity-in-time-history',
      `工况「${loadCase.name}」在时程分析中带 gravity=${gravity}：内核瞬态分析没有重力入口，` +
        '自重会被**静默丢失**（结果看起来完整、实际少了这部分荷载）。' +
        '请把自重折算成 const 类型的时间序列荷载（乘以 density × 体积的等效结点力），' +
        '或把 gravity 置 0 后重算。',
      loadCase.name,
    )
  }

  if (Array.isArray(raw)) {
    raw.forEach((entry, index) => {
      checkTimeSeriesEntry(entry, index, loadCase.name, nodeIds, dofs, add)
    })
  }
  // 地面运动（ADR-0026 §②）：与结点力时程同时生效，字段规则同一套；
  // 没有密度不在 IR 校验里判（材料可能之后补），由求解期显式失败。
  if (groundMotion !== undefined) {
    checkGroundMotionIr(groundMotion, loadCase.name, add)
  }
}

/**
 * IR 层的**地面运动**校验（`LoadCase.groundMotion`）。
 *
 * IR 可能由调用方手写（契约允许直接解 IR），所以字段按不可信数据检查：
 * 方向、波形、表格点与闭式参数都要能给出可操作的错误码。
 * `−M·r·a_g` 的符号 / 质量由内核负责；这里只拦"送进去就没有定义"的输入。
 */
function checkGroundMotionIr(raw: unknown, caseName: string, add: AddIssue): void {
  const label = `工况「${caseName}」的 groundMotion`
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    add(
      'groundmotion-invalid',
      `${label} 必须是对象（实际 ${describeValue(raw)}）：` +
        "应为 { dof: 'UX' | 'UY' | 'UZ', kind, a?, b?, c?, points? }。",
      caseName,
    )
    return
  }
  const record = raw as Readonly<Record<string, unknown>>

  const dof = record['dof']
  if (dof !== 'UX' && dof !== 'UY' && dof !== 'UZ') {
    add(
      'groundmotion-dof-invalid',
      `${label} 的 dof=${describeValue(dof)} 非法：只支持平动方向 UX / UY / UZ` +
        '（转动地面运动没有工程含义）。',
      caseName,
    )
  }

  const kind = record['kind']
  const validKind =
    typeof kind === 'string' && (TIME_SERIES_KINDS as readonly string[]).includes(kind)
  if (!validKind) {
    add(
      'groundmotion-kind-invalid',
      `${label} 的 kind=${describeValue(kind)} 非法：可用值 const / linear / trig / table。`,
      caseName,
    )
    return
  }

  if (kind === 'table') {
    const mixed = ['a', 'b', 'c'].filter((field) => record[field] !== undefined)
    if (mixed.length > 0) {
      add(
        'groundmotion-table-params',
        `${label} 是 table（表格）波形，但同时给了 ${mixed.join(' / ')}：` +
          'table 波形不看 a/b/c，请删除以免误导。',
        caseName,
      )
    }
    checkTablePointsIr(record['points'], label, caseName, 'groundmotion-points', add)
    return
  }
  if (record['points'] !== undefined) {
    add(
      'groundmotion-points-unexpected',
      `${label} 的 kind=${kind} 不是 table，却给了 points：闭式波形不使用采样点，` +
        "points 会被忽略。请改用 kind: 'table'，或删除 points。",
      caseName,
    )
  }
  const a = record['a']
  if (typeof a !== 'number' || !Number.isFinite(a)) {
    add(
      'groundmotion-a-invalid',
      `${label} 是 ${kind}（闭式波形），但 a=${describeValue(a)} 不是有限数：` +
        '地面运动的 a 是基底加速度（m/s²），const / linear / trig 都必须给出。',
      caseName,
    )
  }
  const b = record['b']
  if (kind === 'trig' && (typeof b !== 'number' || !Number.isFinite(b) || b <= 0)) {
    add(
      'groundmotion-period-invalid',
      `${label} 是 trig（简谐）地面运动，但周期 b=${describeValue(b)} 不是正数：` +
        '周期必须 > 0（单位 s），否则 a·sin(2πt/b + c) 没有定义。',
      caseName,
    )
  }
  const c = record['c']
  if (c !== undefined && (typeof c !== 'number' || !Number.isFinite(c))) {
    add(
      'groundmotion-phase-invalid',
      `${label} 的相位 c=${describeValue(c)} 不是有限数（单位 rad）；缺省为 0。`,
      caseName,
    )
  }
}

/**
 * IR 层表格采样点校验（`codePrefix` 决定报 `timeseries-points-*` 还是
 * `groundmotion-points-*`）。
 */
function checkTablePointsIr(
  points: unknown,
  label: string,
  subject: string,
  codePrefix: string,
  add: AddIssue,
): void {
  if (!Array.isArray(points)) {
    add(
      `${codePrefix}-missing`,
      points === undefined
        ? `${label} 是 table（表格）波形，但缺少 points：请给出至少 2 个 { t, a } 采样点。`
        : `${label} 的 points 必须是数组（实际 ${describeValue(points)}）。`,
      subject,
    )
    return
  }
  if (points.length < 2) {
    add(
      `${codePrefix}-too-few`,
      `${label} 的 points 只有 ${points.length} 点：表格波形至少需要 2 个采样点。`,
      subject,
    )
    return
  }
  if (points.length > MAX_TABLE_POINTS) {
    add(
      `${codePrefix}-too-many`,
      `${label} 的 points 有 ${points.length} 点，超过上限 ${MAX_TABLE_POINTS} 点：` +
        '请先重采样（首版 wasm 传参上限，ADR-0026）。',
      subject,
    )
    return
  }
  let previous: number | undefined
  for (const [index, point] of points.entries()) {
    if (typeof point !== 'object' || point === null || Array.isArray(point)) {
      add(
        `${codePrefix}-invalid`,
        `${label} 的 points 第 ${index + 1} 点不是对象（实际 ${describeValue(point)}）：` +
          '每点应为 { t, a }。',
        subject,
      )
      continue
    }
    const record = point as Readonly<Record<string, unknown>>
    const t = record['t']
    const a = record['a']
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      add(
        `${codePrefix}-invalid`,
        `${label} 的 points 第 ${index + 1} 点的 t=${describeValue(t)} 不是有限数（单位 s）。`,
        subject,
      )
      continue
    }
    if (typeof a !== 'number' || !Number.isFinite(a)) {
      add(
        `${codePrefix}-invalid`,
        `${label} 的 points 第 ${index + 1} 点的 a=${describeValue(a)} 不是有限数：` +
          'NaN / Infinity 会让整条位移历史变成 NaN，内核不会报错。',
        subject,
      )
    }
    if (previous !== undefined && t <= previous) {
      add(
        `${codePrefix}-order`,
        `${label} 的 points 时间必须严格递增：第 ${index + 1} 点 t=${t} ` +
          `不大于第 ${index} 点 t=${previous}（第一处逆序）。`,
        subject,
      )
      return
    }
    previous = t
  }
}

/** 单条时间序列荷载的字段校验；`entry` 来自外部 JSON，必须按 unknown 处理。 */
function checkTimeSeriesEntry(
  entry: unknown,
  index: number,
  caseName: string,
  nodeIds: ReadonlySet<number>,
  dofs: number,
  add: AddIssue,
): void {
  const label = `工况「${caseName}」的 timeSeries 第 ${index} 项`
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    add(
      'timeseries-invalid',
      `${label} 不是对象（实际 ${describeValue(entry)}）：` +
        '每项应为 { node, dof, kind, a?, b?, c?, points? }。',
      caseName,
    )
    return
  }
  const record = entry as Readonly<Record<string, unknown>>

  const node = record['node']
  if (typeof node !== 'number' || !Number.isInteger(node)) {
    add('timeseries-node-invalid', `${label} 的 node 必须是整数（实际 ${describeValue(node)}）。`, caseName)
  } else if (!nodeIds.has(node)) {
    add(
      'node-missing',
      `${label} 引用了不存在的结点 ${node}；请检查结点编号，或先在模型里建立该结点。`,
      caseName,
    )
  }

  const dof = record['dof']
  if (typeof dof !== 'number' || !Number.isInteger(dof) || dof < 0) {
    add(
      'timeseries-dof-invalid',
      `${label} 的 dof 必须是 ≥ 0 的整数（实际 ${describeValue(dof)}）。`,
      caseName,
    )
  } else if (dofs > 0 && dof >= dofs) {
    add(
      'load-dof-out-of-range',
      `${label} 的自由度 ${dof} 超出模型每结点自由度 ${dofs}：` +
        '请改用 0…' + String(dofs - 1) + ' 之间的分量。',
      caseName,
    )
  }

  const kind = record['kind']
  const validKind = typeof kind === 'string' && (TIME_SERIES_KINDS as readonly string[]).includes(kind)
  if (!validKind) {
    add(
      'timeseries-kind-invalid',
      `${label} 的 kind 非法（实际 ${describeValue(kind)}）：可用值 const（常量）、` +
        'linear（a + b·t）、trig（a·sin(2πt/b + c)）、table（离散表格，用 points）。',
      caseName,
    )
  }

  // 表格波形：只按 points 求值（ADR-0026 §①）。
  if (kind === 'table') {
    const mixed = ['a', 'b', 'c'].filter((field) => record[field] !== undefined)
    if (mixed.length > 0) {
      add(
        'timeseries-table-params',
        `${label} 是 table（表格）波形，但同时给了 ${mixed.join(' / ')}：` +
          'table 波形不看 a/b/c，请删除以免误导。',
        caseName,
      )
    }
    checkTablePointsIr(record['points'], label, caseName, 'timeseries-points', add)
    return
  }
  if (record['points'] !== undefined) {
    add(
      'timeseries-points-unexpected',
      `${label} 的 kind=${describeValue(kind)} 不是 table，却给了 points：` +
        '闭式波形不使用采样点，points 会被忽略。请改用 table，或删除 points。',
      caseName,
    )
  }

  const a = record['a']
  if (typeof a !== 'number' || !Number.isFinite(a)) {
    add(
      'timeseries-a-invalid',
      `${label} 的 a 必须是有限数（实际 ${describeValue(a)}）：` +
        '它是常量值 / 线性初值 / 简谐幅值；NaN / Infinity 会让整条位移历史变成 NaN。',
      caseName,
    )
  }

  const b = record['b']
  if (kind === 'trig') {
    if (typeof b !== 'number' || !Number.isFinite(b) || b <= 0) {
      add(
        'timeseries-period-invalid',
        `${label} 是 trig（简谐）荷载，但周期 b=${describeValue(b)} 不是正数：` +
          '简谐时程 a·sin(2πt/b + c) 的周期必须 > 0（单位 s），否则没有定义的时程。',
        caseName,
      )
    }
    const c = record['c']
    if (c !== undefined && (typeof c !== 'number' || !Number.isFinite(c))) {
      add(
        'timeseries-phase-invalid',
        `${label} 的相位 c=${describeValue(c)} 不是有限数（单位 rad）；缺省为 0。`,
        caseName,
      )
    }
  } else if (kind === 'linear') {
    if (b !== undefined && (typeof b !== 'number' || !Number.isFinite(b))) {
      add(
        'timeseries-slope-invalid',
        `${label} 是 linear（线性）荷载，但斜率 b=${describeValue(b)} 不是有限数；缺省为 0。`,
        caseName,
      )
    }
  }
  // const 不使用 b / c：给了也不参与计算，不报错（与"两种荷载同时存在"不同，
  // 这里没有"被丢掉的值会改变结果"的问题——常量时程本来就没有斜率/相位）。
}

/**
 * 走**共旋单元 + Newton 装配**的分析路径。
 *
 * `nonlinear-static`（力控制）与 `arc-length`（弧长控制）共用同一套单元与装配，
 * 因此能力边界也相同：无自重、无端部释放、无温度；**单元分布荷载支持**
 * （杆件按参考构形折算成死荷载节点力、壳走原生 pressure / 膜入口，
 * 见 {@link checkNonlinearLoadCase}）。
 * 标出是哪一条只为让错误文案准确——把弧长法的限制说成"几何非线性静力"会让
 * 用户改错方向。
 */
type CorotationalPath = 'nonlinear-static' | 'arc-length'

/** 声明类型是否属于共旋单元路径；不是则返回 `undefined`。 */
function corotationalPathOf(declaredType: string | undefined): CorotationalPath | undefined {
  return declaredType === 'nonlinear-static' || declaredType === 'arc-length'
    ? declaredType
    : undefined
}

/** 分析路径的中文短名（错误文案用；不含"分析"二字，由调用方决定通顺度）。 */
function corotationalPathLabel(path: CorotationalPath): string {
  return path === 'arc-length'
    ? '弧长法（arc-length）'
    : '几何非线性静力（nonlinear-static）'
}

/**
 * 弧长法下**非零指定位移**的能力边界（内核显式不支持）。
 *
 * `solveArcLength` 要求"比例加载的**单一参考荷载向量**"：把 λ 当未知量时，
 * 指定位移（非零沉降）不是参考荷载的倍数，弧长约束里没有它的位置——内核直接
 * 报错。这里提前报 error，并给出可操作替代（把沉降折算成参考荷载的一部分、
 * 或用非线性静力的位移控制）。
 *
 * 只拦**非零**分量：`settlement: [0, ...]` 等价于固定，不改变比例加载。
 */
function checkArcLengthSettlement(
  restraints: readonly Restraint[],
  add: AddIssue,
): void {
  for (const restraint of restraints) {
    const settlement: unknown = restraint.settlement
    if (!Array.isArray(settlement)) continue
    for (const [dof, value] of settlement.entries()) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) continue
      add(
        'restraint-settlement-in-arc-length',
        `结点 ${restraint.node} 的自由度 ${dof} 有非零指定位移` +
          `（settlement=${describeValue(value)}），但弧长法（arc-length）只按**单一参考荷载**` +
          '比例加载：指定位移不是参考荷载的倍数，内核 solveArcLength 没有它的位置（直接报错）。' +
          '请把沉降折算成等效荷载并并入参考工况的 forces；若确实需要位移控制，' +
          '请改用 nonlinear-static（它接受指定位移）。',
        restraint.node,
      )
    }
  }
}

/** 普通对象守卫（IR 来自外部 JSON 时不可信）。 */
function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 温度荷载的能力边界与数值合法性。
 *
 * ## 分析类型
 *
 * 只有 `linear` / `p-delta` 给温度荷载**有求解路径**：内核的共旋单元
 * （`frame3d-corotational` / `shell4-corotational` / `shell3-corotational`）没有温度状态量
 * （`set_temperature` 对它们报 `NOT_IMPLEMENTED`，与 udl 不同——udl 可以在
 * 适配层按参考构形折算成死荷载，温度是**约束应变**、没有等价外荷载），
 * 模态 / 屈曲 / 时程入口也都不消费温度。
 * 在这些类型下静默忽略温度，会让"加了温度"与"没加温度"结果完全一样——
 * 所以是 error，不是 warning。
 *
 * ## 单元类型
 *
 * 内核 `set_temperature` 只对 frame2d / frame3d / **线性** shell4 / shell3 有实现；
 * BiO 会派生出的是 frame3d / shell4 / shell3（{@link TEMPERATURE_ELEMENT_TYPES}）。
 * 其它类型显式拒绝；其中**共旋壳**（`shell4-corotational`）单独给文案——
 * 它在 nonlinear-static / arc-length 下替换线性壳，用户很容易以为"壳都支持温度"，
 * 实际原因是共旋框架下温度自由曲率的客观性未实现（内核 NOT_IMPLEMENTED）。
 *
 * ## 截面高度
 *
 * frame3d 的梯度必须带正的 `sectionDepth`：内核拿不到显式高度时按矩形等效
 * `sqrt(12·Iy/A)` 反算，H 型钢会算错；IR 是求解器的权威输入，不能指望派生层
 * 一定填过。shell4 的梯度沿板厚，不需要 `sectionDepth`，给了反而说明调用方
 * 把两种单元的口径搞混了。
 *
 * ## 双 α（轴向 / 弯曲）
 *
 * `alpha` 是轴向 α（必填）；`alphaAxial` / `alphaBending` 是组合截面的显式
 * 轴向 / 弯曲 α，缺省都取 `alpha`。后两者允许 **0**（表示该分量没有热应变），
 * 适配层用显式分支处理 0、不做 0/0 除法；但负值 / NaN / Infinity 非法。
 * 内核只有一个 α，适配层用"单 α + 缩放温差"表达双 α，所以 IR 层这里只查
 * 取值，不要求两个 α 相等。
 *
 * 同一工况同一单元只允许一条（内核 `setElementTemperature` 是覆盖语义）。
 */
function checkTemperatureLoads(
  loadCase: AnalysisCase,
  declaredType: string | undefined,
  elementIds: ReadonlySet<number>,
  elementById: ReadonlyMap<number, AnalysisElement>,
  add: AddIssue,
): void {
  const raw: unknown = (loadCase as { readonly temperatureLoads?: unknown }).temperatureLoads
  if (raw === undefined) return
  if (!Array.isArray(raw)) {
    add(
      'temperature-loads-invalid',
      `工况「${loadCase.name}」的 temperatureLoads=${describeValue(raw)} 必须是数组；` +
        '每一项是 { element, dtUniform, dtGradient?, alpha, alphaAxial?, alphaBending?, sectionDepth? }。',
      loadCase.name,
    )
    return
  }
  if (raw.length === 0) return

  const onlyCatenaryTargets = raw.every((entry: unknown) => {
    if (!isRecordValue(entry)) return false
    const elementId = entry['element']
    return (
      typeof elementId === 'number' &&
      isCableElementType(elementById.get(elementId)?.type ?? '')
    )
  })
  const catenaryTemperaturePaths: readonly string[] = [
    'linear',
    'p-delta',
    'modal',
    'buckling',
    'time-history',
    'response-spectrum',
    'nonlinear-static',
    'arc-length',
  ]
  const supportedPath =
    declaredType === undefined ||
    declaredType === 'linear' ||
    declaredType === 'p-delta' ||
    (onlyCatenaryTargets &&
      catenaryTemperaturePaths.includes(declaredType))
  if (!supportedPath) {
    add(
      'temperature-analysis-unsupported',
      `工况「${loadCase.name}」带 temperatureLoads，但分析类型 ${describeValue(declaredType)} 没有温度路径：` +
        '内核的共旋单元（nonlinear-static / arc-length 的 frame3d-corotational / ' +
        'shell4-corotational / shell3-corotational）没有温度状态量（set_temperature 报 NOT_IMPLEMENTED），' +
        '模态、屈曲、时程、反应谱入口也都不消费温度，' +
        '温度会被**静默忽略**。温度是约束应变、没有"折算成节点力"的等价做法；' +
        '请改用 linear / p-delta，或删除温度荷载后重算。',
      loadCase.name,
    )
  }

  const seen = new Set<number>()
  raw.forEach((entry, index) => {
    const label = `工况「${loadCase.name}」的 temperatureLoads 第 ${index + 1} 项`
    if (!isRecordValue(entry)) {
      add(
        'temperature-load-invalid',
        `${label} 必须是对象（实际 ${describeValue(entry)}）；` +
          '请按 { element, dtUniform, dtGradient?, alpha, sectionDepth? } 给出。',
        loadCase.name,
      )
      return
    }
    const elementId: unknown = entry['element']
    if (typeof elementId !== 'number' || !Number.isInteger(elementId) || elementId <= 0) {
      add(
        'temperature-load-invalid',
        `${label} 的 element=${describeValue(elementId)} 不是正整数；` +
          '温度荷载按单元 id 施加，非法 id 无法定位。',
        loadCase.name,
      )
      return
    }
    if (!elementIds.has(elementId)) {
      add(
        'element-missing',
        `${label} 引用了不存在的单元 ${elementId}；温度荷载会落到一个没有单元的号上。`,
        elementId,
      )
      return
    }
    if (seen.has(elementId)) {
      add(
        'temperature-load-duplicate',
        `${label} 重复作用于单元 ${elementId}：内核 setElementTemperature 是**覆盖**语义，` +
          '多条会让后一条静默覆盖前一条。请合并成一条（Δt 与 ΔT 各自相加 / 取值）。',
        elementId,
      )
    }
    seen.add(elementId)

    const element = elementById.get(elementId)
    if (element === undefined) return
    const temperatureCapability = temperatureCapabilityOf(element.type)
    if (
      element.type === SHELL4_COROTATIONAL_ELEMENT_TYPE.id ||
      element.type === SHELL3_COROTATIONAL_ELEMENT_TYPE.id
    ) {
      // 单独一条而不是并进通用文案：共旋壳与线性壳看起来只差"几何非线性"，
      // 用户很容易以为"壳都支持温度"。真正的原因是**共旋框架**——温度自由曲率
      // 在当前构形下的客观性未实现（内核 NOT_IMPLEMENTED），与"板墙能不能有温度"
      // 是两件事。解除条件是"改用 linear 分析（板墙派生线性 shell4）"。
      add(
        'temperature-element-unsupported',
        `${label} 的单元 ${elementId} 是共旋壳（${element.type}）：` +
          '**共旋壳不支持温度荷载**——内核 setShellTemperature / setElementTemperature ' +
          '对共旋框架显式报 NOT_IMPLEMENTED（温度自由曲率在当前构形下的客观性未实现）。' +
          '静默忽略会让"加了温度"与"没加"结果完全一样。' +
          '请在 linear 分析中施加温度（板 / 墙会派生线性 shell4），或从该工况删除温度荷载。',
        elementId,
      )
    } else if (isCorotationalPlateMembraneElementType(element.type)) {
      // 与共旋壳同一个根因（温度自由应变在共旋框架下的客观性未实现），
      // 但必须点名**共旋板 / 膜**：用户会以为"线性纯板可以梯度、纯膜可以均匀升温，
      // 共旋版应该也支持"。解除条件是"改用 linear 分析（派生线性纯板 / 纯膜）"。
      add(
        'temperature-element-unsupported',
        `${label} 的单元 ${elementId} 是共旋纯板 / 纯膜（${element.type}）：` +
          '**共旋版温度未实现**——内核 setElementTemperature 对共旋板 / 膜显式报 ' +
          'NOT_IMPLEMENTED（温度自由应变在当前构形下的客观性未实现）。' +
          '静默忽略会让"加了温度"与"没加"结果完全一样。' +
          '请在 linear 分析中施加温度（该面会派生线性 plate4 / membrane4），' +
          '或从该工况删除温度荷载。',
        elementId,
      )
    } else if (temperatureCapability === undefined && !isAnySolidElementType(element.type)) {
      // 实体单元的温度荷载由 `checkSolidCase` 单独报（文案要讲清 P5.2 与替代方案），
      // 这里跳过通用消息，避免同一件事报两条。
      add(
        'temperature-element-unsupported',
        `${label} 的单元 ${elementId}（${element.type}）没有温度状态量：` +
          `内核只对 ${TEMPERATURE_ELEMENT_TYPES.join(' / ')} 实现温度荷载；` +
          '共旋 / 集中塑性铰 / Link / 桁架都没有入口，静默忽略会让"加了温度"与"没加"结果一样。',
        elementId,
      )
    }

    const dtUniform: unknown = entry['dtUniform']
    if (typeof dtUniform !== 'number' || !Number.isFinite(dtUniform)) {
      add(
        'temperature-dt-invalid',
        `${label} 的 dtUniform=${describeValue(dtUniform)} 必须是有限数值（K）。`,
        loadCase.name,
      )
    }
    const rawGradient: unknown = entry['dtGradient']
    const dtGradient: unknown = rawGradient === undefined ? 0 : rawGradient
    if (typeof dtGradient !== 'number' || !Number.isFinite(dtGradient)) {
      add(
        'temperature-dt-invalid',
        `${label} 的 dtGradient=${describeValue(rawGradient)} 必须是有限数值（K）。`,
        loadCase.name,
      )
    }
    const alpha: unknown = entry['alpha']
    if (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha <= 0) {
      add(
        'temperature-alpha-invalid',
        `${label} 的 alpha=${describeValue(alpha)} 必须是正的有限数（1/K）；` +
          'IR 是求解器的权威输入，不会替调用方去材料表里找 α。',
        loadCase.name,
      )
    }
    // 双 α：显式轴向 / 弯曲值。允许 0（该分量无热应变），但不接受负值 /
    // 非有限数——负 α 会让温度效应整体反向，非有限数会一路污染求解。
    for (const key of ['alphaAxial', 'alphaBending'] as const) {
      const value: unknown = entry[key]
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
        add(
          'temperature-alpha-invalid',
          `${label} 的 ${key}=${describeValue(value)} 必须是非负的有限数（1/K）：` +
            '0 表示该分量没有热应变，负值 / NaN / Infinity 不成立。',
          loadCase.name,
        )
      }
    }

    const dtUniformUsable = typeof dtUniform === 'number' && Number.isFinite(dtUniform)
    const dtGradientUsable = typeof dtGradient === 'number' && Number.isFinite(dtGradient)
    if (dtUniformUsable && dtGradientUsable && dtUniform === 0 && dtGradient === 0) {
      add(
        'temperature-empty',
        `${label} 的 dtUniform 与 dtGradient 都是 0：这条荷载不产生任何约束应变，` +
          '却会以"施加了温度"的身份进入模型。请给出非零值或删除该条。',
        loadCase.name,
      )
    }

    // 纯板只接受梯度、纯膜只接受均匀升温：另一个分量不是"忽略"，而是显式拒绝。
    // 接受但算出零内力会让用户以为"温度已经施加"（ADR-0029 §2.5）。
    if (temperatureCapability !== undefined) {
      if (!temperatureCapability.uniform && dtUniformUsable && dtUniform !== 0) {
        add(
          'temperature-plate-uniform-unsupported',
          `${label} 的单元 ${elementId} 是纯板（${element.type}），但 dtUniform=${describeValue(dtUniform)} 非零：` +
            '纯板没有膜刚度，均匀升温不产生任何应力（自由膨胀）或约束应力。' +
            '静默接受会让"加了温度"与"没加"结果一样。纯板只接受**温度梯度** dtGradient；' +
            '需要均匀温度效应请把该面的行为改为 shell / membrane。',
          elementId,
        )
      }
      if (!temperatureCapability.gradient && dtGradientUsable && dtGradient !== 0) {
        if (isCableElementType(element.type)) {
          add(
            'temperature-cable-gradient-unsupported',
            `${label} 的悬链线索单元 ${elementId}（${element.type}）给了温度梯度 ` +
              `dtGradient=${describeValue(dtGradient)} K：悬链线索只支持**均匀温度变化**，` +
              '温度改变的是自由热应变 ε_T=αΔT（等效无应力长度），没有沿截面高度的梯度定义。' +
              '请把梯度改成 0、只给 dtUniform；索的预张请用 prestrain / initialStrainLoads。',
            elementId,
          )
        } else if (isSolidElementType(element.type)) {
          add(
            'temperature-solid-gradient-unsupported',
            `${label} 的实体单元 ${elementId}（${element.type}）给了温度梯度 ` +
              `dtGradient=${describeValue(dtGradient)} K：实体只支持**均匀升温**——` +
              '三维体没有唯一的"方向 / 截面高度"来定义温度梯度（内核 setElementTemperature ' +
              '对实体报 INVALID_MODEL）。请把梯度改成 0、只给 dtUniform；' +
              '沿厚度的温度梯度请用壳 / 板单元。',
            elementId,
          )
        } else {
          add(
            'temperature-membrane-gradient-unsupported',
            `${label} 的单元 ${elementId} 是纯膜（${element.type}），但 dtGradient=${describeValue(dtGradient)} 非零：` +
              '纯膜没有弯曲刚度，沿板厚的温度梯度不产生曲率 / 弯矩。' +
              '静默接受会让"加了梯度"与"没加"结果一样。纯膜只接受**均匀升温** dtUniform；' +
              '需要温度梯度效应请把该面的行为改为 shell / plate。',
            elementId,
          )
        }
      }
    }

    const sectionDepth: unknown = entry['sectionDepth']
    if (element.type === 'frame3d') {
      if (dtGradientUsable && dtGradient !== 0) {
        if (
          typeof sectionDepth !== 'number' ||
          !Number.isFinite(sectionDepth) ||
          sectionDepth <= 0
        ) {
          add(
            'temperature-section-depth-missing',
            `${label} 的 frame3d 单元 ${elementId} 有温度梯度 dtGradient=${describeValue(dtGradient)}，` +
              `但 sectionDepth=${describeValue(sectionDepth)} 不是正的有限数：` +
              '内核会退回矩形等效 h = sqrt(12·Iy/A)，H 型钢 / 箱形 / 圆管都会算错。' +
              '请由派生层从 SectionProperties.h 或形状参数算出截面高度后写入。',
            elementId,
          )
        }
      }
    } else if (
      (element.type === 'cable' ||
        element.type === 'shell4' ||
        element.type === 'shell3' ||
        element.type === 'plate4' ||
        element.type === 'membrane4') &&
      sectionDepth !== undefined
    ) {
      add(
        'temperature-section-depth-not-applicable',
        `${label} 的 ${element.type} 单元 ${elementId} 给了 sectionDepth=${describeValue(sectionDepth)}：` +
          '面单元的温度梯度沿**板厚**，高度由厚度（props.thickness / addShell4 的 thickness）决定，' +
          '不需要 sectionDepth。请删除该键（它不会改变结果，留着只会让两种单元的口径看起来一样）。',
        elementId,
      )
    }
  })
}

/**
 * 单元**均匀初始应变**（`initialStrainLoads`）的 IR 校验。
 *
 * ## 能力边界
 *
 * 内核 `setElementInitialStrain` 只对 `Frame2D` / `Frame3D` / `Truss` / `Cable`
 * 实现（`femrs/crates/fem-core/src/element/mod.rs`），其它单元走默认实现、
 * 显式 `NOT_IMPLEMENTED`。BiO 当前派生出的单元里只有线性 `frame3d`
 * （{@link INITIAL_STRAIN_ELEMENT_TYPES}）属于这一类；共旋梁柱 / 集中塑性铰 /
 * 壳 / Link / 共旋桁架都没有初应变状态量，静默忽略会让"加了应变"与"没加"
 * 结果完全一样。
 *
 * ## 分析类型
 *
 * 只有线性静力与 P-Δ 走线性 `frame3d` 装配；非线性 / 弧长 / 模态 / 屈曲 /
 * 时程都不消费初应变（非线性路径会把梁柱换成共旋 / 塑性铰单元）。施工阶段
 * 走内核 `StagedFemModel`，它没有初应变入口——`solveStaged` 会在建模阶段
 * 显式拒绝（这里看到的 declaredType 是 `linear`，无法区分两者）。
 *
 * ## 合并与覆盖
 *
 * 内核 `setElementInitialStrain` 是**覆盖**语义，同一工况同一单元只能有一条；
 * IR 校验显式拒绝重复，要求调用方先合并（或删除多余声明）。
 */
function checkInitialStrainLoads(
  loadCase: AnalysisCase,
  declaredType: string | undefined,
  elementIds: ReadonlySet<number>,
  elementById: ReadonlyMap<number, AnalysisElement>,
  add: AddIssue,
): void {
  const raw: unknown = (loadCase as { readonly initialStrainLoads?: unknown }).initialStrainLoads
  if (raw === undefined) return
  if (!Array.isArray(raw)) {
    add(
      'initial-strain-loads-invalid',
      `工况「${loadCase.name}」的 initialStrainLoads=${describeValue(raw)} 必须是数组；` +
        '每一项是 { element, eps0 }。',
      loadCase.name,
    )
    return
  }
  if (raw.length === 0) return

  const onlyCatenaryTargets = raw.every((entry: unknown) => {
    if (!isRecordValue(entry)) return false
    const elementId = entry['element']
    return (
      typeof elementId === 'number' &&
      isCableElementType(elementById.get(elementId)?.type ?? '')
    )
  })
  const catenaryStrainPaths: readonly string[] = [
    'linear',
    'p-delta',
    'modal',
    'buckling',
    'time-history',
    'response-spectrum',
    'nonlinear-static',
    'arc-length',
  ]
  const supportedPath =
    declaredType === undefined ||
    declaredType === 'linear' ||
    declaredType === 'p-delta' ||
    (onlyCatenaryTargets && catenaryStrainPaths.includes(declaredType))
  if (!supportedPath) {
    add(
      'initial-strain-analysis-unsupported',
      `工况「${loadCase.name}」带 initialStrainLoads，但分析类型 ${describeValue(declaredType)} ` +
        '没有初始应变路径：非线性 / 弧长的梁柱是共旋 / 集中塑性铰单元' +
        '（内核 setElementInitialStrain 对它们报 NOT_IMPLEMENTED），模态、屈曲、时程、' +
        '反应谱入口也都不消费初应变，应变会被**静默忽略**。' +
        '请改用 linear / p-delta，或删除应变荷载后重算。',
      loadCase.name,
    )
  }

  const seen = new Set<number>()
  raw.forEach((entry, index) => {
    const label = `工况「${loadCase.name}」的 initialStrainLoads 第 ${index + 1} 项`
    if (!isRecordValue(entry)) {
      add(
        'initial-strain-load-invalid',
        `${label} 必须是对象（实际 ${describeValue(entry)}）；请按 { element, eps0 } 给出。`,
        loadCase.name,
      )
      return
    }
    const elementId: unknown = entry['element']
    if (typeof elementId !== 'number' || !Number.isInteger(elementId) || elementId <= 0) {
      add(
        'initial-strain-load-invalid',
        `${label} 的 element=${describeValue(elementId)} 不是正整数；` +
          '初始应变按单元 id 施加，非法 id 无法定位。',
        loadCase.name,
      )
      return
    }
    if (!elementIds.has(elementId)) {
      add(
        'element-missing',
        `${label} 引用了不存在的单元 ${elementId}；初始应变会落到一个没有单元的号上。`,
        elementId,
      )
      return
    }
    if (seen.has(elementId)) {
      add(
        'initial-strain-load-duplicate',
        `${label} 重复作用于单元 ${elementId}：内核 setElementInitialStrain 是**覆盖**语义，` +
          '多条会让后一条静默覆盖前一条。请合并成一条（ε0 相加），或删除多余的声明。',
        elementId,
      )
    }
    seen.add(elementId)

    const element = elementById.get(elementId)
    if (element === undefined) return
    if (
      !(INITIAL_STRAIN_ELEMENT_TYPES as readonly string[]).includes(element.type) &&
      // 实体单元的初应变由 `checkSolidCase` 单独报（含 P5.2 替代方案），避免重复。
      !isSolidElementType(element.type)
    ) {
      add(
        'initial-strain-element-unsupported',
        `${label} 的单元 ${elementId}（${element.type}）没有初始应变入口：` +
          `内核只对 ${INITIAL_STRAIN_ELEMENT_TYPES.join(' / ')}（以及 frame2d / truss / cable）` +
          '实现 setElementInitialStrain；共旋梁柱 / 集中塑性铰 / Link 都不支持' +
          '（壳 / 膜的面内初始应变走另一个字段 initialStrain2DLoads），' +
          '静默忽略会让"加了应变"与"没加"结果完全一样。',
        elementId,
      )
    }

    const eps0: unknown = entry['eps0']
    if (typeof eps0 !== 'number' || !Number.isFinite(eps0)) {
      add(
        'initial-strain-eps0-invalid',
        `${label} 的 eps0=${describeValue(eps0)} 必须是有限数值（无量纲）。`,
        loadCase.name,
      )
    } else if (eps0 === 0) {
      add(
        'initial-strain-empty',
        `${label} 的 eps0 是 0：这条荷载不产生任何约束应变，` +
          '却会以"施加了初始应变"的身份进入模型。请给出非零值或删除该条。',
        loadCase.name,
      )
    }
  })
}

/**
 * 单元**面内初始应变**（`initialStrain2DLoads`）的 IR 校验。
 *
 * ## 能力边界
 *
 * 内核 `setElementInitialStrain2D` 只对 `Shell4` / `Shell3` / `Membrane4` /
 * `Membrane3` 实现（{@link isInitialStrain2DElementType}）；**纯弯板**
 * `Plate4` / `Plate3` 没有膜自由度、显式 `INVALID_MODEL`，共旋壳 / 膜也没有入口。
 * 与杆系 `initialStrainLoads` 同一口径：静默忽略会让"加了应变"与"没加"
 * 结果完全一样。
 *
 * ## 分析类型
 *
 * 与标量初应变一致：只有 `linear` / `p-delta` 有施加位置（两者都用线性单元）。
 * 非线性 / 弧长会把面换成共旋壳 / 膜、模态 / 屈曲 / 时程 / 反应谱不消费初应变；
 * 施工阶段走内核 `StagedFemModel`，它没有面内初应变入口——`solveStaged` 会在
 * 建模阶段显式拒绝（这里看到的 declaredType 是 `linear`，无法区分两者）。
 *
 * ## 合并与覆盖
 *
 * 内核 `setElementInitialStrain2D` 是**覆盖**语义，同一工况同一单元只能有一条；
 * IR 校验显式拒绝重复，要求调用方先合并（三个分量分别相加）。
 */
function checkInitialStrain2DLoads(
  loadCase: AnalysisCase,
  declaredType: string | undefined,
  elementIds: ReadonlySet<number>,
  elementById: ReadonlyMap<number, AnalysisElement>,
  add: AddIssue,
): void {
  const raw: unknown = (loadCase as { readonly initialStrain2DLoads?: unknown })
    .initialStrain2DLoads
  if (raw === undefined) return
  if (!Array.isArray(raw)) {
    add(
      'initial-strain-2d-loads-invalid',
      `工况「${loadCase.name}」的 initialStrain2DLoads=${describeValue(raw)} 必须是数组；` +
        '每一项是 { element, ex, ey, gxy }（无量纲，单元局部轴）。',
      loadCase.name,
    )
    return
  }
  if (raw.length === 0) return

  const supportedPath =
    declaredType === undefined || declaredType === 'linear' || declaredType === 'p-delta'
  if (!supportedPath) {
    add(
      'initial-strain-2d-analysis-unsupported',
      `工况「${loadCase.name}」带 initialStrain2DLoads，但分析类型 ${describeValue(declaredType)} ` +
        '没有面内初始应变路径：非线性 / 弧长的面是共旋壳 / 膜（内核 setElementInitialStrain2D ' +
        '对它们没有入口），模态、屈曲、时程、反应谱入口也都不消费初应变，应变会被**静默忽略**。' +
        '请改用 linear / p-delta，或删除应变荷载后重算。',
      loadCase.name,
    )
  }

  const seen = new Set<number>()
  raw.forEach((entry, index) => {
    const label = `工况「${loadCase.name}」的 initialStrain2DLoads 第 ${index + 1} 项`
    if (!isRecordValue(entry)) {
      add(
        'initial-strain-2d-load-invalid',
        `${label} 必须是对象（实际 ${describeValue(entry)}）；请按 { element, ex, ey, gxy } 给出。`,
        loadCase.name,
      )
      return
    }
    const elementId: unknown = entry['element']
    if (typeof elementId !== 'number' || !Number.isInteger(elementId) || elementId <= 0) {
      add(
        'initial-strain-2d-load-invalid',
        `${label} 的 element=${describeValue(elementId)} 不是正整数；` +
          '面内初始应变按单元 id 施加，非法 id 无法定位。',
        loadCase.name,
      )
      return
    }
    if (!elementIds.has(elementId)) {
      add(
        'element-missing',
        `${label} 引用了不存在的单元 ${elementId}；初始应变会落到一个没有单元的号上。`,
        elementId,
      )
      return
    }
    if (seen.has(elementId)) {
      add(
        'initial-strain-2d-load-duplicate',
        `${label} 重复作用于单元 ${elementId}：内核 setElementInitialStrain2D 是**覆盖**语义，` +
          '多条会让后一条静默覆盖前一条。请合并成一条（三个分量分别相加），或删除多余的声明。',
        elementId,
      )
    }
    seen.add(elementId)

    const element = elementById.get(elementId)
    if (element === undefined) return
    if (isPlateElementType(element.type)) {
      add(
        'initial-strain-2d-element-unsupported',
        `${label} 的单元 ${elementId} 是纯弯板 ${element.type}：纯弯板没有膜自由度，` +
          '内核 setElementInitialStrain2D 显式拒绝。请改用壳 / 膜单元（shell4 / shell3 / ' +
          'membrane4 / membrane3），或改用温度 / 面荷载表达。',
        elementId,
      )
      return
    }
    if (!isInitialStrain2DElementType(element.type)) {
      add(
        'initial-strain-2d-element-unsupported',
        `${label} 的单元 ${elementId}（${element.type}）没有面内初始应变入口：` +
          '内核只对 shell4 / shell3 / membrane4 / membrane3 实现 ' +
          'setElementInitialStrain2D；共旋壳 / 膜、杆系、Link、实体都不支持，' +
          '静默忽略会让"加了应变"与"没加"结果完全一样。',
        elementId,
      )
    }

    for (const [key, indexLabel] of [
      ['ex', 'εx'],
      ['ey', 'εy'],
      ['gxy', 'γxy'],
    ] as const) {
      const value: unknown = entry[key]
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        add(
          'initial-strain-2d-component-invalid',
          `${label} 的 ${indexLabel}（${key}）=${describeValue(value)} 必须是有限数值（无量纲）。`,
          loadCase.name,
        )
        return
      }
    }
    const ex = entry['ex'] as number
    const ey = entry['ey'] as number
    const gxy = entry['gxy'] as number
    if (ex === 0 && ey === 0 && gxy === 0) {
      add(
        'initial-strain-2d-empty',
        `${label} 的三个分量全是 0：这条荷载不产生任何约束应变，` +
          '却会以"施加了初始应变"的身份进入模型。请给出非零分量或删除该条。',
        loadCase.name,
      )
    }
  })
}

/**
 * 工况级**强制节点位移**（`prescribedDisplacements`）的 IR 校验。
 *
 * ## 分析类型
 *
 * 只有 `linear` / `p-delta` 有施加位置：两者都用线性单元、在**每个工况
 * 独立建模型**后调用 `setConstraint`。非线性 / 弧长的梁柱是共旋 / 塑性铰单元，
 * 它们把指定位移与荷载一起放进 λ 路径（`solveNonlinear` / `solveArcLength`），
 * 内核没有"按工况指定位移"的独立入口；模态 / 屈曲 / 时程 / 反应谱也不消费
 * 约束位移。静默忽略会让"加了位移"与"没加"结果完全一样，所以是 error。
 *
 * ## 数值与语义
 *
 * - `values.length` 必须等于 `model.dofs`：长度不符会让分量错位到别的自由度；
 * - 全部有限；
 * - 至少一个非零：全零条目"存在但不产生作用"，与"没施加"等价，应当删除；
 * - 同一结点同一自由度的多条记录**按自由度线性累加**（适配层求和），
 *   因此这里**不判重**——与 `temperatureLoads` / `initialStrainLoads` 的
 *   "内核覆盖语义，重复即错误"不同。
 *
 * ## 弹簧冲突
 *
 * 同一自由度既有非零弹簧又有强制位移：被强制的自由度再挂弹簧物理上矛盾
 * （内核会报 `INVALID_MODEL`）。模型级 `settlement` 的同类冲突在约束段已经
 * 报过；本函数只补工况级位移这一路，并给出可读原因。
 */
function checkPrescribedDisplacements(
  model: AnalysisModel,
  loadCase: AnalysisCase,
  declaredType: string | undefined,
  nodeIds: ReadonlySet<number>,
  dofs: number,
  add: AddIssue,
): void {
  const raw: unknown = (loadCase as { readonly prescribedDisplacements?: unknown })
    .prescribedDisplacements
  if (raw === undefined) return
  if (!Array.isArray(raw)) {
    add(
      'prescribed-displacements-invalid',
      `工况「${loadCase.name}」的 prescribedDisplacements=${describeValue(raw)} 必须是数组；` +
        '每一项是 { node, values }，values 的长度必须等于模型自由度。',
      loadCase.name,
    )
    return
  }
  if (raw.length === 0) return

  const supportedPath =
    declaredType === undefined || declaredType === 'linear' || declaredType === 'p-delta'
  if (!supportedPath) {
    add(
      'prescribed-displacement-analysis-unsupported',
      `工况「${loadCase.name}」带 prescribedDisplacements（强制节点位移），但分析类型 ` +
        `${describeValue(declaredType)} 没有按工况指定位移的路径：非线性 / 弧长把位移与荷载` +
        '一起放进 λ 路径，模态 / 屈曲 / 时程 / 反应谱入口都不消费约束位移，' +
        '位移会被**静默忽略**。请改用 linear-static / p-delta，或删除强制位移后重算。',
      loadCase.name,
    )
  }

  const restraintByNode = new Map<number, Restraint>()
  for (const restraint of model.restraints ?? []) {
    if (!restraintByNode.has(restraint.node)) restraintByNode.set(restraint.node, restraint)
  }

  raw.forEach((entry, index) => {
    const label = `工况「${loadCase.name}」的 prescribedDisplacements 第 ${index + 1} 项`
    if (!isRecordValue(entry)) {
      add(
        'prescribed-displacement-invalid',
        `${label} 必须是对象（实际 ${describeValue(entry)}）；请按 { node, values } 给出。`,
        loadCase.name,
      )
      return
    }
    const node: unknown = entry['node']
    if (typeof node !== 'number' || !Number.isInteger(node) || node < 0) {
      add(
        'prescribed-displacement-invalid',
        `${label} 的 node=${describeValue(node)} 不是非负整数；指定位移按派生后的结点号施加。`,
        loadCase.name,
      )
      return
    }
    if (!nodeIds.has(node)) {
      add(
        'node-missing',
        `${label} 引用了不存在的结点 ${node}；强制位移会落到一个没有结点的号上。`,
        node,
      )
      return
    }
    const values: unknown = entry['values']
    if (!Array.isArray(values)) {
      add(
        'prescribed-displacement-values-invalid',
        `${label} 的 values=${describeValue(values)} 必须是数组（每个自由度一个值：平动 m、转动 rad）。`,
        loadCase.name,
      )
      return
    }
    if (dofs > 0 && values.length !== dofs) {
      add(
        'prescribed-displacement-length',
        `${label} 的 values 有 ${values.length} 个分量，但模型每结点有 ${dofs} 个自由度；` +
          '长度不符意味着分量对不齐，内核会把位移施加到错误的自由度上。' +
          (dofs === 3
            ? '当前模型只有 3 个平动自由度，转动分量（rx / ry / rz）无处安放。'
            : '请补齐或删去多余分量。'),
        loadCase.name,
      )
      return
    }
    const nonFiniteIndex = values.findIndex(
      (value) => typeof value !== 'number' || !Number.isFinite(value),
    )
    if (nonFiniteIndex >= 0) {
      add(
        'prescribed-displacement-value-invalid',
        `${label} 的第 ${nonFiniteIndex} 个分量不是有限数 ` +
          `（${describeValue(values[nonFiniteIndex])}）：NaN / Infinity 会让整条位移向量变成 NaN。`,
        loadCase.name,
      )
      return
    }
    if (values.every((value) => value === 0)) {
      add(
        'prescribed-displacement-empty',
        `${label} 的所有分量都是 0：这条指定位移不产生任何作用，` +
          '却会以"施加了强制位移"的身份进入模型。请给出非零值或删除该条。',
        loadCase.name,
      )
    }

    const restraint = restraintByNode.get(node)
    if (restraint === undefined) return
    const springs: unknown = restraint.springs
    if (!Array.isArray(springs)) return
    for (let dof = 0; dof < Math.min(dofs, values.length, springs.length); dof++) {
      const value = values[dof]
      const stiffness = springs[dof]
      if (typeof value !== 'number' || value === 0) continue
      if (typeof stiffness !== 'number' || !Number.isFinite(stiffness) || stiffness === 0) continue
      add(
        'prescribed-displacement-springs-conflict',
        `${label} 在结点 ${node} 的自由度 ${dof} 指定了位移 ${describeValue(value)}，` +
          `但该自由度同时挂着弹簧 k=${describeValue(stiffness)}：` +
          '被强制的自由度再挂弹簧在物理上矛盾（内核会报 INVALID_MODEL）。' +
          '请二选一——删除该自由度的弹簧，或改用荷载表达。',
        node,
      )
    }
  })
}

/**
 * 非线性静力的自重是否**只**由索 / 张拉膜构成（P4-A / P4-B）。
 *
 * 内核 Newton 路径没有重力项；适配层对悬链线索（cable）用
 * `setCatenaryDistributedLoad(..., false)` 施加 `[0,0,−ρAg]` 的恒定 dead load，
 * 对张拉膜把 `ρ·t·A₀·g` 均分到四个结点。框架 / 壳 / 实体没有对应装配路径——
 * 若它们也带密度，静默只加一部分会让总荷载偏小。因此只有"模型里所有带密度的
 * 单元都是 cable / tension-membrane4"时才允许 nonlinear-static 带 `gravity`；
 * 否则保持 `loadcase-gravity-in-nonlinear` 的拒绝。
 *
 * 与适配层 `#applyCatenaryLoads` / `#nonlinearGravityNodalLoads` 同一判据
 * （两层各写一遍会漂移成"校验说能算、求解器却拒绝"）。
 */
function nonlinearSelfWeightOnlyCables(model: AnalysisModel): boolean {
  // 悬链线索走内核 dead load；张拉膜仍折算节点力。两者都属于非线性重力
  // 适配层明确装配的单元类型。
  const supported = (type: string): boolean =>
    isCableElementType(type) || isTensionMembrane4ElementType(type)
  const hasSupported = model.elements.some((element) => supported(element.type))
  if (!hasSupported) return false
  return model.elements.every((element) => {
    if (supported(element.type)) return true
    const density: unknown = element.props?.['density']
    return !(typeof density === 'number' && Number.isFinite(density) && density > 0)
  })
}

/**
 * 共旋单元路径下**载荷工况**的能力边界：只剩自重。
 *
 * 内核的非线性路径（`solveNonlinear`）与弧长路径（`solveArcLength`）都没有重力项，
 * 共旋单元的 `addFrame3DCorotational` 也不接受 density：
 *
 *  - `gravity ≠ 0` → **error**：自重会被**静默丢掉**（结果看起来完整、实际少了
 *    这部分荷载），而自重往往是非线性 / 弧长分析的主要荷载。折算成等效结点力是
 *    工程上可解释的做法，但必须由调用方显式完成，不能让适配层假装做了。
 *
 * ## 单元分布荷载：已放开（内核已修 2×）
 *
 * 2026-11 之前这里对 `elementLoads` 报 error，因为 femrs 的非线性 / 弧长装配把
 * `equivalent_nodal_loads` 同时加进外荷载和内力，pressure / 膜荷载 / udl / 温度
 * 都被算了两遍（位移恰好 2.000000000 倍；审计见
 * `femrs/docs/audit-nonlinear-load-double-counting.md`）。内核 `fix/nl-load-double`
 * 已把修好：`f_equiv` 只进残差 RHS、净系数 λ，B2/C2/E 的比值回到 1.0。
 *
 * 因此这里**不再拦**，但两条路径的施加方式不同（都在适配层实现）：
 *  - **壳 `shell4`**：走内核原生 `addShell4(..., pressure)` + `setShellMembraneLoad`，
 *    与线性路径**同一套调用**；
 *  - **共旋梁柱 / 集中塑性铰 `frame3d-corotational` / `frame3d-plastic`**：内核
 *    这两个单元**没有 udl 入口**（`addFrame3DCorotational` 对非零 udl 报
 *    `NOT_IMPLEMENTED`），适配层把 udl / ramp 按**参考构形**折算成 Hermite 一致
 *    节点力（死荷载、按 λ 缩放），再 `addLoad`；端力恢复时减去同一份固端力，
 *    否则自由端会残留假端弯矩。
 *
 * 空数组不算：`elementLoads: []` 是"声明了这个字段但没有荷载"，
 * 与"没有该字段"语义相同，不拦（本来也不产生任何荷载）。
 */
function checkNonlinearLoadCase(
  loadCase: AnalysisCase,
  declaredType: string | undefined,
  elementById: ReadonlyMap<number, AnalysisElement>,
  add: AddIssue,
  /**
   * 本次校验的是**施工阶段子模型**（ADR-0022 T3）。
   *
   * 一次性非线性 / 弧长法确实没有重力入口，工况带 `gravity` 会被静默丢弃；
   * 但**阶段子模型**的自重走另一条路：适配层把工况的 `gravity` 系数 × 重力加速度
   * 翻成内核 `StagedFemModel.beginStage(gravity)`（只作用于本阶段新增单元），
   * 求解器 `solve_staged_nonlinear` 有 `gravity` 参数。所以这里**不能**一刀切拒绝，
   * 否则"阶段 + 自重"这条最常用的组合永远进不了分析。
   *
   * 默认 `false`：只有编排层在逐阶段校验时显式传 `true`，一次性路径语义不变。
   */
  staged = false,
  /**
   * 本模型的非线性自重是否**只**由索单元构成（{@link nonlinearSelfWeightOnlyCables}）。
   *
   * `true` 时允许 nonlinear-static 带 `gravity`：适配层把悬链线索的
   * `ρ·A·g` 作为内核 dead load、把张拉膜的 `ρ·t·A₀·g` 折算成结点力
   * （`#applyCatenaryLoads` / `#nonlinearGravityNodalLoads`）。
   * 弧长法尚未接通索 / 张拉膜的建模入口，所以仍拒绝。
   */
  cableSelfWeight = false,
): void {
  const path = corotationalPathOf(declaredType)
  if (path === undefined) return
  const label = corotationalPathLabel(path)
  const gravity = loadCase.gravity ?? 0
  if (gravity !== 0 && !staged) {
    // 悬链线索 / 张拉膜：`nonlinear-static` + 全索/膜模型的自重有适配层装配路径；
    // 弧长法虽然共用 Newton 装配，但本适配层尚未把索接进 `solveArcLength`。
    if (cableSelfWeight && path === 'nonlinear-static') return
    add(
      'loadcase-gravity-in-nonlinear',
      `工况「${loadCase.name}」在${label}分析中带 gravity=${gravity}：` +
        '内核的非线性 / 弧长求解没有重力项（单元再带 density 也不会被折算成节点力）。' +
        (cableSelfWeight
          ? '悬链线索自重走内核 dead load、张拉膜自重折算节点力，但弧长法尚未接通索的建模入口；'
          : '模型里有非索单元带密度（或没有索），非线性自重没有装配路径；') +
        '若静默只加一部分（或完全丢弃），结果看起来完整、实际少了这部分荷载。' +
        '请把自重折算成等效结点力（用 addLoad 的集中力写入工况的 forces），' +
        '或把 gravity 置 0 后重算。',
      loadCase.name,
    )
  }
}

/**
 * P-Δ 下**载荷工况**的能力边界：只拦自重。
 *
 * 内核 `solvePDelta(max_iter, tolerance)` 只接收模型与已施加的荷载，
 * **没有 gravity 参数**（`solve_p_delta(model, loads, opts)`），线性基准解
 * 也不含自重。`gravity ≠ 0` 的工况会在 P-Δ 里被**静默丢掉**自重轴力——
 * 而 P-Δ 的几何刚度恰恰由轴力驱动，少掉自重轴力会让二阶效应偏小，
 * 结果看起来完整、实际不安全。
 *
 * 与其它路径不同，这里**不拦单元均布荷载 / 端部释放**：P-Δ 走线性
 * `frame3d`/`shell4`，udl 与铰都被内核线性装配支持。
 *
 * 折算自重为等效结点力是工程上可解释的做法，但必须由调用方显式完成，
 * 不能让适配层假装做了。
 */
function checkPDeltaLoadCase(
  loadCase: AnalysisCase,
  declaredType: string | undefined,
  add: AddIssue,
): void {
  if (declaredType !== 'p-delta') return
  const gravity = loadCase.gravity ?? 0
  if (gravity !== 0) {
    add(
      'loadcase-gravity-in-pdelta',
      `工况「${loadCase.name}」在 P-Δ（二阶）分析中带 gravity=${gravity}：` +
        '内核 solvePDelta 没有重力入口（只按已施加的荷载做线性解 + 几何刚度迭代），' +
        '自重轴力会被**静默丢掉**；而 P-Δ 的几何刚度由轴力驱动，少掉自重会让二阶效应偏小。' +
        '请把自重折算成等效结点力写入工况的 forces，或把 gravity 置 0 后重算。',
      loadCase.name,
    )
  }
}

/**
 * 自重范围 `gravityElements`（ADR-0022 §二④）的 IR 合法性。
 *
 * 它决定**哪些单元**被施加自重，因此直接影响结果、必须进 `inputHash`
 * （随整个 IR 规范化自动覆盖）。这里拦四类会让自重静默出错的写法：
 *
 *  - **不是数组 / 元素不是正整数**：`for...of` 会抛原生 TypeError 或让求解侧
 *    按 NaN 查单元；报 `loadcase-gravity-elements-invalid` 并继续；
 *  - **重复 id**：内核按单元逐个施加，重复不会让结果翻倍（装配按单元遍历），
 *    但"写了两次"说明作者以为它会累加——显式报出，避免同一份数据两种理解；
 *  - **空数组**：契约规定"缺省 = 全部单元"，空数组会被理解成"没有任何构件
 *    自重"——自重被静默丢掉。要施加到全部单元请省略该字段，要不施加自重请把
 *    `gravity` 置 0；
 *  - **引用不存在的单元**：那一条自重会被静默忽略（结果偏小）。
 *
 * 另有一条 warning：给了 `gravityElements` 但 `gravity = 0`（或未给）——
 * 这个字段不会被任何求解路径读取，用户以为改了自重范围、实际没有。
 *
 * 本函数**不抛异常**（与整个校验器同一承诺）。
 */
function checkGravityElements(
  loadCase: AnalysisCase,
  elementIds: ReadonlySet<number>,
  add: AddIssue,
): void {
  const raw: unknown = loadCase.gravityElements
  if (raw === undefined) return
  const gravity = loadCase.gravity ?? 0
  const label = `工况「${loadCase.name}」`
  if (!Array.isArray(raw)) {
    add(
      'loadcase-gravity-elements-invalid',
      `${label} 的 gravityElements=${describeValue(raw)} 非法：必须是单元 id 数组（正整数、不重复）；` +
        '它决定自重作用范围，非法值会让求解侧无法确定施加到哪些单元。' +
        '不限制范围内请省略该字段（缺省 = 全部单元）。',
      loadCase.name,
    )
    return
  }
  if (raw.length === 0) {
    add(
      'loadcase-gravity-elements-empty',
      `${label} 的 gravityElements 是空数组：契约里"缺省 = 全部单元"，空数组等于` +
        '"没有任何构件自重"，自重会被静默丢掉。要施加到全部单元请省略该字段；' +
        '不施加自重请把 gravity 置 0（或省略 gravity）。',
      loadCase.name,
    )
  }
  const seen = new Set<number>()
  for (const value of raw as readonly unknown[]) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      add(
        'loadcase-gravity-elements-invalid',
        `${label} 的 gravityElements 含非法单元 id ${describeValue(value)}：必须是正整数。` +
          '非正/非整数 id 无法定位单元，自重的施加范围会失去意义。',
        loadCase.name,
      )
      continue
    }
    if (seen.has(value)) {
      add(
        'loadcase-gravity-elements-invalid',
        `${label} 的 gravityElements 重复给出单元 ${value}：同一单元被列了两次。` +
          '自重按单元施加一次，重复不会翻倍，但会让"这份数据到底想施加重几次"无法解释；请去重。',
        loadCase.name,
      )
    }
    seen.add(value)
    if (!elementIds.has(value)) {
      add(
        'loadcase-gravity-elements-unknown',
        `${label} 的 gravityElements 引用了不存在的单元 ${value}；` +
          '自重的展开按单元定位，悬空 id 会被静默忽略，导致自重偏小。' +
          '请删除该 id，或确认模型是否少了那根构件。',
        loadCase.name,
      )
    }
  }
  if (gravity === 0) {
    add(
      'loadcase-gravity-elements-without-gravity',
      `${label} 给出了 gravityElements，但 gravity=${gravity}（或未给）：` +
        '没有自重系数就没有自重可施加，这个范围不会被任何求解路径读取。' +
        '请补上非零 gravity，或删除 gravityElements。',
      loadCase.name,
      'warning',
    )
  }
}

/**
 * **等效端节点力**（`LoadCase.equivalentLoads`）的自洽性检查。
 *
 * 这个字段不参与求解（求解只读 `forces`），但它是 IR 里唯一说明"这两条结点力
 * 不是用户写的，而是一条轴向分布荷载的等效"的地方。若它和 `forces` 对不上，
 * 读 IR 的人会得到一份**声称**的等效与**实际**施加的荷载不一致的结果：
 *
 *  - 条目必须是对象、`kind` 只认 `line-axial`（当前唯一形式）；
 *  - `element` 必须存在、`length > 0`、`qx1/qx2` 有限且不全为 0；
 *  - `nodeForces` 的每个 `(node, dof, value)` 必须**逐位存在于** `forces`——
 *    否则这条记录在描述没有施加的力；
 *  - 端力向量之和的模必须等于总轴力 `|(qx1+qx2)/2·L|`：静力等效的第一条
 *    恒等式，写错单位 / 漏乘长度会在这里暴露。
 *
 * 与其它检查一样**不抛异常**：IR 可能来自外部 JSON，错误的字段形状不能让
 * 校验器本身炸掉。
 */
function checkEquivalentLoads(
  loadCase: AnalysisCase,
  elementIds: ReadonlySet<number>,
  nodeIds: ReadonlySet<number>,
  dofs: number,
  add: AddIssue,
): void {
  const raw: unknown = loadCase.equivalentLoads
  if (raw === undefined) return
  const label = `工况 ${loadCase.name}`
  if (!Array.isArray(raw)) {
    add(
      'equivalent-loads-invalid',
      `${label} 的 equivalentLoads=${describeValue(raw)} 非法：必须是数组（每条一个等效端力记录）。`,
      loadCase.name,
    )
    return
  }
  const forces = loadCase.forces ?? []
  for (const [index, entry] of raw.entries()) {
    const entryLabel = `${label} 的 equivalentLoads[${index}]`
    if (!isRecordValue(entry)) {
      add(
        'equivalent-load-entry-invalid',
        `${entryLabel} 不是对象（实际 ${describeValue(entry)}）；已跳过该条记录。`,
        loadCase.name,
      )
      continue
    }
    if (entry['kind'] !== 'line-axial') {
      add(
        'equivalent-load-kind-invalid',
        `${entryLabel} 的 kind=${describeValue(entry['kind'])} 不被识别；` +
          '当前只有 line-axial（轴向分布力的等效端节点力）。',
        loadCase.name,
      )
      continue
    }
    const member = entry['member']
    if (typeof member !== 'number' || !Number.isInteger(member) || member <= 0) {
      add(
        'equivalent-load-member-invalid',
        `${entryLabel} 的 member=${describeValue(member)} 非法：必须是正整数的文档构件 id（溯源用）。`,
        loadCase.name,
      )
    }
    const element = entry['element']
    if (typeof element !== 'number' || !Number.isInteger(element) || !elementIds.has(element)) {
      add(
        'equivalent-load-element-missing',
        `${entryLabel} 的 element=${describeValue(element)} 不是模型里真实存在的单元 id；` +
          '等效记录必须指向被折算的单元，否则无法回溯。',
        loadCase.name,
      )
      continue
    }
    const length = entry['length']
    if (typeof length !== 'number' || !Number.isFinite(length) || length <= 0) {
      add(
        'equivalent-load-length-invalid',
        `${entryLabel} 的 length=${describeValue(length)} 非法：必须是正的有限长度（m）。`,
        loadCase.name,
      )
      continue
    }
    const qu1 = entry['qu1']
    if (typeof qu1 !== 'number' || !Number.isFinite(qu1)) {
      add(
        'equivalent-load-intensity-invalid',
        `${entryLabel} 的 qu1=${describeValue(qu1)} 非法：必须是有限数值（N/m）。`,
        loadCase.name,
      )
      continue
    }
    const rawQu2: unknown = entry['qu2']
    let qu2 = qu1
    if (rawQu2 !== undefined) {
      if (typeof rawQu2 !== 'number' || !Number.isFinite(rawQu2)) {
        add(
          'equivalent-load-intensity-invalid',
          `${entryLabel} 的 qu2=${describeValue(rawQu2)} 非法：必须是有限数值（N/m），或省略表示均布。`,
          loadCase.name,
        )
        continue
      }
      qu2 = rawQu2
    }
    if (qu1 === 0 && qu2 === 0) {
      add(
        'equivalent-load-empty',
        `${entryLabel} 的 qu1 与 qu2 全为 0：这不产生任何等效荷载，却会留下一条"折算过"的记录。` +
          '请删除它，或给出非零轴向集度。',
        loadCase.name,
      )
      continue
    }
    const nodeForces: unknown = entry['nodeForces']
    if (!Array.isArray(nodeForces) || nodeForces.length === 0) {
      add(
        'equivalent-load-forces-invalid',
        `${entryLabel} 的 nodeForces=${describeValue(nodeForces)} 非法：必须是非空的 LoadEntry 数组。`,
        loadCase.name,
      )
      continue
    }
    const sums = new Map<number, number>()
    let inconsistent = false
    for (const [forceIndex, rawForce] of nodeForces.entries()) {
      const forceLabel = `${entryLabel} 的 nodeForces[${forceIndex}]`
      if (!isRecordValue(rawForce)) {
        add(
          'equivalent-load-force-invalid',
          `${forceLabel} 不是对象（实际 ${describeValue(rawForce)}）；已跳过该条记录。`,
          loadCase.name,
        )
        inconsistent = true
        break
      }
      const node = rawForce['node']
      const dof = rawForce['dof']
      const value = rawForce['value']
      if (typeof node !== 'number' || !Number.isInteger(node) || !nodeIds.has(node)) {
        add(
          'equivalent-load-force-node-missing',
          `${forceLabel} 的 node=${describeValue(node)} 不是模型里真实存在的结点 id。`,
          loadCase.name,
        )
        inconsistent = true
        break
      }
      if (typeof dof !== 'number' || !Number.isInteger(dof) || dof < 0) {
        add(
          'equivalent-load-force-dof-invalid',
          `${forceLabel} 的 dof=${describeValue(dof)} 非法：必须是非负整数自由度下标。`,
          loadCase.name,
        )
        inconsistent = true
        break
      }
      if (value === null || typeof value !== 'number' || !Number.isFinite(value)) {
        add(
          'equivalent-load-force-value-invalid',
          `${forceLabel} 的 value=${describeValue(value)} 非法：必须是有限数值（N）。`,
          loadCase.name,
        )
        inconsistent = true
        break
      }
      if (dofs > 0 && dof >= dofs) {
        add(
          'equivalent-load-force-dof-out-of-range',
          `${forceLabel} 的自由度 ${dof} 超出模型自由度 ${dofs}：这条等效力没有对应的求解自由度。`,
          loadCase.name,
        )
        inconsistent = true
        break
      }
      const found = forces.some(
        (force) => force.node === node && force.dof === dof && force.value === value,
      )
      if (!found) {
        add(
          'equivalent-load-force-missing',
          `${forceLabel}（node=${node}, dof=${dof}, value=${value}）在 LoadCase.forces 里不存在：` +
            'equivalentLoads 声称施加了这份等效端力，但求解器不会看到它。' +
            '两份数据必须逐位一致（派生会自动生成；手写 IR 请同时补进 forces）。',
          loadCase.name,
        )
        inconsistent = true
        break
      }
      sums.set(dof, (sums.get(dof) ?? 0) + value)
    }
    if (inconsistent) continue
    let sumSquares = 0
    for (const value of sums.values()) sumSquares += value * value
    const magnitude = Math.sqrt(sumSquares)
    const expected = Math.abs(((qu1 + qu2) / 2) * length)
    if (Math.abs(magnitude - expected) > 1e-9 * Math.max(1, expected)) {
      add(
        'equivalent-load-force-inconsistent',
        `${entryLabel} 的等效端力向量模 ${magnitude} N 与总轴力 |(qu1+qu2)/2·L| = ` +
          `${expected} N 不符：这条记录声称的等效与写进 forces 的力不是同一份荷载。` +
          '请检查 qu1/qu2、length 与 nodeForces 的符号 / 单位。',
        loadCase.name,
      )
    }
  }
}

/**
 * 共旋单元路径（nonlinear-static / arc-length）下**端部释放**的能力边界。
 *
 * 两条路径对端部释放都没有入口，但**拒绝原因因单元类型而异**：
 *  - `frame3d-corotational`：内核共旋单元没有做静力凝聚，
 *    `addFrame3DCorotational` 收到 `hinge1/hinge2 = true` 时直接报 `NOT_IMPLEMENTED`；
 *  - `frame3d-plastic`：集中塑性铰单元本身不支持端部释放——释放端的弯矩被强制为零，
 *    塑性铰在零弯矩下永远不可能屈服，内核报 `INVALID_MODEL`；
 *  - 其它类型（壳 / Link / 自定义）：Newton 装配同样没有释放入口，也在求解前拦下。
 *
 * 归因必须按 `element.type` 区分：把塑性铰单元的拒绝说成"走的是共旋单元"会让用户
 * 改错方向（去调共旋相关的东西），而真正要改的是"该端已经有塑性铰 / 需要拆节点"。
 *
 * 注意文案里的"拆成两个结点"不能写成"同一坐标的两个结点"：派生按 `nodeKey`
 * （坐标容差 1e-6）合并结点，同坐标会被并回一个结点，铰仍然表达不出来。
 * 必须让两个结点坐标**错开**，再用 Link 单元连接。
 */
function checkNonlinearReleases(
  elements: readonly AnalysisElement[],
  add: AddIssue,
  path: CorotationalPath = 'nonlinear-static',
): void {
  for (const element of elements) {
    for (const end of ['i', 'j'] as const) {
      const released: unknown = element.releases?.[end]
      if (released === undefined) continue
      // 非数组的释放已由上面的合法性检查报 `element-release-invalid`；
      // 这里跳过，避免对不可迭代值调用 join / length 而抛异常。
      if (!Array.isArray(released) || released.length === 0) continue
      add(
        'element-release-in-nonlinear',
        nonlinearReleaseMessage(element, end, released, path),
        element.id,
      )
    }
  }
}

/** 同一个能力问题按单元类型给出各自的**归因**（见 `checkNonlinearReleases` 的说明）。 */
function nonlinearReleaseMessage(
  element: AnalysisElement,
  end: 'i' | 'j',
  released: readonly unknown[],
  path: CorotationalPath,
): string {
  const label = corotationalPathLabel(path)
  const head =
    `单元 ${element.id} 的 ${end} 端有端部释放 [${released.join(', ')}]，`
  const workaround =
    '非线性 / 阶段路径的端部释放尚未实现：请改用 linear 分析（释放可用），' +
    '或把铰接处拆开——在铰的位置新增两个结点，坐标**错开大于结点容差**' +
    '（默认 1e-6 m，建议 1 mm 量级），两结点间用 Link 单元连接（只释放相应方向）；' +
    '或用刚域 / 等效杆件模拟。注意：**同坐标的两个结点会被派生合并**，不能表达铰。' +
    '不会静默按刚接计算——那会多出本不存在的弯矩。'
  if (element.type === 'frame3d-plastic') {
    return (
      head +
      '但它是集中塑性铰单元（frame3d-plastic）：该单元不支持端部释放——' +
      '释放把该端弯矩强制为零，塑性铰在零弯矩下永远不可能屈服（内核报 INVALID_MODEL）。' +
      '该端已经是塑性铰；要在同一端再设机械铰请拆节点（见下）。' +
      workaround
    )
  }
  if (element.type === 'frame3d-corotational') {
    return (
      head +
      `但${label}走的是共旋单元，共旋单元没有端部释放实现（非线性/阶段释放未实现）。` +
      workaround
    )
  }
  // 其它单元类型：能力边界同样成立，但拒绝原因不是共旋静力凝聚——
  // 不要把错误归因到一个根本没出现在模型里的单元类型上。
  return (
    head +
    `但${label}的 Newton 装配不支持端部释放（单元类型 ${element.type} 没有释放入口）。` +
    workaround
  )
}

/** 把未知值写成可读文本：`JSON.stringify` 对循环引用/大整数可能抛，必须兜住。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return '<无法格式化的值>'
  }
}

/**
 * 局部轴残差的短格式（只用于校验文案）。
 *
 * 轴向残差正常在 1e-16 量级、非法时可能远大于 1；固定的 6 位有效数字既能
 * 让用户看出"差多少"，又不会把浮点尾数整串刷进消息。
 */
function formatResidual(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toPrecision(6))) : String(value)
}

/**
 * 逐分量检查单元分布荷载。
 *
 * 分量个数已由单元类型的 `loadComponents` 检查；这里检查**语义**：
 * 必须是有限数，且非零分量必须落在该类型**自己声明**的支持范围内。
 * 校验器不认识任何具体单元类型——支持范围来自
 * {@link ElementTypeSpec.supportedLoadComponents}（**必须显式声明**）。
 *
 * 0 不作限制——它表示「该分量不施加」，是被完整表达的，不是被忽略的荷载。
 * 只有**非零**的未声明分量才是静默错误的风险点。带 `ramp` 时「非零」按两端
 * 看：`components[i] !== 0 || ramp[i] !== 0`——只把 `ramp` 写成非零、`components`
 * 写成 0 是合法的三角形荷载（j 端有集度），不能因为没有 `components` 值就放行
 * 一个该类型根本不支持的分量。
 */
function checkElementLoadComponents(
  load: ElementLoad,
  spec: ElementTypeSpec,
  caseName: string,
  add: (code: string, message: string, subject?: string | number) => void,
): void {
  // 声明本身不合法时，支持性判断没有意义（声明问题已在单元循环里报过）。
  if (declarationIssue(spec) !== undefined) return
  const supported = spec.supportedLoadComponents
  const ramp = rampArray(load)
  load.components.forEach((value, index) => {
    if (!Number.isFinite(value)) {
      add(
        'element-load-component-invalid',
        `工况 ${caseName} 的单元 ${load.element} 分布荷载第 ${index} 个分量（i 端）不是有限数（${value}）`,
        load.element,
      )
      return
    }
    // ramp 的**有限性**由 `checkElementLoadRamp` 单独报；这里只关心「两端是否有
    // 非零集度」，非有限值一律当作非零（留给那条错误），不让一个 NaN 混过支持性检查。
    const rampValue = ramp?.[index]
    const rampNonZero = typeof rampValue === 'number' ? rampValue !== 0 : rampValue !== undefined
    if ((value === 0 && !rampNonZero) || supported.includes(index)) return
    add(
      'element-load-component-unsupported',
      unsupportedComponentMessage(load, spec, index, caseName),
      load.element,
    )
  })
}

/**
 * 允许 `ramp`（两端集度）的框架类型。
 *
 * 内核的 `setFrameLoad(id, comp, q1, q2)` 原生入口挂在 `FemModel` 的线性
 * `frame3d` 上（`comp` 可为 x/y/z）；共旋与集中塑性铰**没有**原生 udl 入口，
 * 但适配层会把它们的 `qu/qv/qw` 与 `ramp` 按参考构形折算成一致节点力。
 * 因此 IR 校验不能把这两类框架的线性集度提前拒掉；真正的原生入口边界由
 * 适配层的等效折算承担。壳、桁架与 Link 仍不能表达沿杆长线性变化的荷载。
 * 悬链线索的 `ramp` 走自己的全局悬链线入口（`isCableElementType` 单独放行）。
 */
const RAMP_LOAD_ELEMENT_TYPE_IDS = new Set([
  'frame3d',
  'frame3d-corotational',
  'frame3d-plastic',
])

/**
 * 检查 `ElementLoad.ramp`（j 端集度，线性变化分布荷载）。
 *
 * - 运行时可能不是数组（手写 IR / 旧插件）：报问题并**继续**，绝不抛 TypeError；
 * - 长度必须与 `components` 一致（逐分量一一对应），否则分量的另一端无定义；
 * - 每个值必须有限（NaN / ±Infinity 会让等效节点荷载整条变成 NaN）；
 * - 只有 {@link RAMP_LOAD_ELEMENT_TYPE_IDS} 与悬链线索能表达两端集度；
 *   其它类型显式拒绝——静默退化成均布会给出"看起来正常、实际分布不同"的梁内力。
 */
function checkElementLoadRamp(
  load: ElementLoad,
  element: AnalysisElement,
  spec: ElementTypeSpec,
  caseName: string,
  add: (code: string, message: string, subject?: string | number) => void,
): void {
  const raw: unknown = load.ramp
  if (raw === undefined) return
  if (!Array.isArray(raw)) {
    add(
      'element-load-ramp-invalid',
      `工况 ${caseName} 的单元 ${load.element}（${spec.id}）的 ramp=${describeValue(raw)} 必须是数组：` +
        'ramp 是各分量在 **j 端**（nodes[1]）的集度，长度与 components 相同；' +
        '缺省（省略该字段）= 与 components 相同的均布荷载。',
      load.element,
    )
    return
  }
  if (raw.length !== load.components.length) {
    add(
      'element-load-ramp-length',
      `工况 ${caseName} 的单元 ${load.element}（${spec.id}）的 ramp 长度 ${String(raw.length)} ` +
        `与 components 长度 ${String(load.components.length)} 不同：` +
        'ramp[i] 是 components[i] 在 j 端的集度，必须逐分量一一对应。',
      load.element,
    )
  } else {
    raw.forEach((value: unknown, index) => {
      if (!Number.isFinite(value)) {
        add(
          'element-load-ramp-component-invalid',
          `工况 ${caseName} 的单元 ${load.element} 分布荷载第 ${index} 个分量的 j 端集度不是有限数` +
            `（${describeValue(value)}）；NaN / Infinity 会让整条等效节点荷载变成 NaN。`,
          load.element,
        )
      }
    })
  }
  if (
    !RAMP_LOAD_ELEMENT_TYPE_IDS.has(element.type) &&
    !isCableElementType(element.type)
  ) {
    add(
      'element-load-ramp-unsupported',
      `工况 ${caseName} 的单元 ${load.element}（${element.type}）带 ramp（梯形分布荷载），` +
        '但只有线性 frame3d、共旋/集中塑性铰框架（适配层折算成一致节点力）与悬链线索 cable ' +
        '能表达分布荷载的「两端集度」；壳 / 桁架 / Link 不能表达沿杆长线性变化的荷载。' +
        '请把面荷载改派生成线性 frame3d（分析类型设为 linear）或共旋/塑性铰框架，' +
        '或按等效均布处理（不要给 ramp，接受跨内弯矩的偏差）。',
      load.element,
    )
  }
}

/** 运行时安全地取 `ramp` 数组；非法值返回 `undefined`（由 `checkElementLoadRamp` 报问题）。 */
function rampArray(load: ElementLoad): readonly unknown[] | undefined {
  const raw: unknown = load.ramp
  return Array.isArray(raw) ? raw : undefined
}

/**
 * 检查单元类型的能力声明是否自洽。
 *
 * 字段在类型上是必填的，但插件/JSON 仍可能绕开类型检查少传；
 * 这里不能"缺省就放行"（那是静默降级的洞），必须显式报错。
 *
 * @returns 合法返回 `undefined`；否则返回可操作的问题描述
 */
function declarationIssue(spec: ElementTypeSpec): string | undefined {
  const supported: unknown = spec.supportedLoadComponents
  if (!Array.isArray(supported)) {
    return (
      `单元类型 ${spec.id} 缺少 supportedLoadComponents：必须显式声明支持哪些` +
      `均布荷载分量下标（空数组表示不支持任何分量）。`
    )
  }
  const invalid = supported.filter(
    (index: unknown) =>
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= spec.loadComponents,
  )
  if (invalid.length > 0) {
    return (
      `单元类型 ${spec.id} 的 supportedLoadComponents 含非法下标 ${invalid.join('、')}：` +
      `必须是 [0, ${spec.loadComponents}) 内的整数（loadComponents = ${spec.loadComponents}）。`
    )
  }
  return undefined
}

/** 不支持的分量：说清「支持哪些下标、怎么改」。 */
function unsupportedComponentMessage(
  load: ElementLoad,
  spec: ElementTypeSpec,
  index: number,
  caseName: string,
): string {
  const supported = spec.supportedLoadComponents
  const declared =
    supported.length === 0 ? '未声明支持任何分量' : `只声明支持下标 ${supported.join('、')}`
  if (isPlateElementType(spec.id)) {
    return (
      `工况 ${caseName} 的单元 ${load.element} 是纯板（${spec.id}），但荷载分量下标 ${index} 非零。` +
      '纯板只有弯曲刚度、没有膜刚度：只接受**局部法向压力** q3（下标 2），' +
      '面内牵引 q1/q2 没有传力路径。请把面内分量置 0，或把该面的行为改成 shell / membrane。'
    )
  }
  if (isMembraneElementType(spec.id)) {
    return (
      `工况 ${caseName} 的单元 ${load.element} 是纯膜（${spec.id}），但荷载分量下标 ${index} 非零。` +
      '纯膜只有面内刚度、没有弯曲刚度：只接受**面内牵引** q1/q2（下标 0、1），' +
      '法向压力 q3 没有传力路径。请把法向分量置 0，或把该面的行为改成 shell / plate。'
    )
  }
  return (
    `工况 ${caseName} 的单元 ${load.element}（${spec.id}）荷载分量下标 ${index} 非零，` +
    `但该单元类型${declared}（分量含义见 model.ts 的 ElementLoad.components：` +
    `分布力 N/m、分布力矩 N·m/m；ramp 是同一分量在 j 端的集度）。` +
    `请把该分量置 0（表示不施加），或改用结点集中荷载（forces）。`
  )
}

/* ─────────────── P4.1 / P4.2 纯板 / 纯膜：平面性与路径校验 ─────────────── */

/**
 * 检查纯板 / 纯膜单元的**面法向**（四边形：平面性；三角形：零面积）。
 *
 * ## P4.2 起倾斜面是合法的
 *
 * P4.1 要求法向沿 ±X/±Y/±Z；P4.2 的内核为倾斜纯板 / 纯膜的结点自动生成局部基
 * （用户无需输入、结果里透出 `autoLocalAxes`），因此**倾斜 / 竖直面现在允许**。
 * 这里删除轴对齐判定，只保留内核仍然拒绝的**翘曲（非平面）四边形**：方向约束
 * 按面法向定义，而翘曲面没有单一法向。
 *
 * ## 为什么 IR 层也要查一遍
 *
 * 内核在装配时报 `INCLINED_SURFACE_NOT_SUPPORTED`，但那是**求解失败**；IR 校验
 * 是"打开文档就能看见"的那一层。手写 IR / 第三方工具绕过派生时，翘曲面不能等到
 * 用户点求解才暴露。
 *
 * ## 判据与阈值来自 `surface-quality.ts`（单一来源）
 *
 *  - 四边形：`e3 = normalize((p3−p1)×(p4−p2))`、`e1 = normalize(p2−p1)`，
 *    平面性 `|e1·e3| ≤ 1e-9`（与 femrs `shell4.rs` 的 `AXIS_ALIGN_TOL` 同式同值）；
 *  - 三角形（P4.2b）：三点必共面，只查零面积 / 共线；
 *  - 自交四边形（"蝴蝶结"）：内核不会拒绝，但 Q4 的 Jacobian 在自交处变号，
 *    刚度不可解释；IR 层与文档 / 派生同口径拒绝。
 *
 * 不抛异常：坐标缺失 / 退化 / 非有限都变成问题条目继续。
 * **重复点不在 IR 层判**：那是文档层"两个角点会不会合并成同一结点"的问题，
 * 派生已经处理；IR 结点是独立的，合并语义不在这一层。
 */
function checkPlateMembraneSurface(
  element: AnalysisElement,
  nodeCoords: ReadonlyMap<number, readonly [number, number, number]>,
  add: AddIssue,
): void {
  if (element.nodes.length !== 3 && element.nodes.length !== 4) {
    // 结点数已由 `element-node-count` 报过；不是 3 / 4 个点就算不出法向。
    return
  }
  const points: [number, number, number][] = []
  for (const node of element.nodes) {
    const coords = nodeCoords.get(node)
    if (coords === undefined) {
      add(
        'surface-orientation-unverifiable',
        `单元 ${element.id}（${element.type}）的结点 ${node} 坐标缺失或非有限，` +
          '无法校验它的面法向：纯板 / 纯膜的方向约束只对平面有定义（倾斜面由内核' +
          '自动生成结点局部基，零面积 / 翘曲仍拒绝）。请补齐结点坐标；缺坐标时不能默认"通过"。',
        element.id,
      )
      return
    }
    points.push([coords[0], coords[1], coords[2]])
  }
  const quality = inspectSurface(points)
  let degenerateReported = false
  for (const pathology of quality.pathologies) {
    if (pathology.severity !== 'error') continue
    // IR 层不判"结点坐标重复"（见函数头）；其余 error 级病态与派生 / 文档同口径。
    if (pathology.code === 'duplicate-corners') continue
    if (pathology.code === 'self-intersecting') {
      add(
        'surface-self-intersecting',
        `单元 ${element.id}（${element.type}）的 ${pathology.message}`,
        element.id,
      )
      continue
    }
    degenerateReported = true
    add(
      'surface-orientation-degenerate',
      `单元 ${element.id}（${element.type}）的 ${pathology.message}`,
      element.id,
    )
  }
  const planarity = quality.planarity
  // 重复点被 IR 层跳过，但若它让 1→2 边长度为零 / 法向无法确定，内核会报
  // DEGENERATE_ELEMENT——这一层必须自己补一条，不能让"IR 通过、内核拒绝"。
  if (planarity === undefined && !degenerateReported) {
    add(
      'surface-orientation-degenerate',
      `单元 ${element.id}（${element.type}）的角点 1→2 边长度为零或三点 / 四点无法确定` +
        '面法向与局部 e1（内核会报 DEGENERATE_ELEMENT）。请检查结点坐标与角点顺序。',
      element.id,
    )
  }
  // 三角形三点恒共面；平面度只对四边形有意义（与内核 `p4_geometry` 同一路径）。
  if (points.length !== 4 || planarity === undefined) return
  if (surfacePlanarityExceedsSolverTolerance(planarity)) {
    add(
      'surface-warped-unsupported',
      `[INCLINED_SURFACE_NOT_SUPPORTED] 单元 ${element.id}（${element.type}）不是平面四边形：` +
        `${describeSurfacePlanarity(planarity)} > ` +
        `${SURFACE_SOLVER_PLANARITY_TOLERANCE.toExponential(0)}。` +
        'P4.2 的自动结点局部基按**面法向**定义，翘曲面没有单一法向；' +
        '请改用 shell（完整壳会做翘曲理想化）或细分网格。' +
        '倾斜 / 竖直**平面**已支持（不再要求轴对齐）。',
      element.id,
    )
  }
}

/**
 * 纯板 / 纯膜的**分析路径**校验（ADR-0029 §2.6）。
 *
 * P4.1 只承诺**线性静力 + 模态**：纯板的膜刚度、纯膜的弯曲刚度都是精确 0，
 * 非线性 / 屈曲 / P-Δ / 弧长 / 时程 / 施工阶段需要共旋 / 几何刚度 / 动力基准，
 * 不在本期。静默按线性单元凑合会"算出来"一个物理上不成立的结果。
 *
 * 施工阶段单独判断：`caseAnalysisType` 把 `staged-construction` 映射成
 * `linear`（阶段子模型按一次线性增量求解），但纯板 / 纯膜的阶段化内核入口
 * 没有接通，所以不能只看 `declaredType`。
 */
function checkPlateMembranePath(
  model: AnalysisModel,
  loadCase: AnalysisCase,
  declaredType: string | undefined,
  add: AddIssue,
): void {
  const surfaces = model.elements.filter((element) => isPlateMembraneElementType(element.type))
  if (surfaces.length === 0) return

  const sampleOf = (elements: readonly AnalysisElement[]): string =>
    elements
      .slice(0, 5)
      .map((element) => `${element.id}（${element.type}）`)
      .join('、') + (elements.length > 5 ? ` 等 ${elements.length} 个` : '')

  // ── 线性静力 / 模态：只允许**线性**纯板 / 纯膜 ──────────────────
  // 共旋版的切线只对 Newton 大位移路径有意义；`solveStatic` 在零构形取一次切线
  // 虽等价于线性纯板、但模态没有共旋语义，所以统一拒绝并点名替代。
  if (loadCase.type === 'linear-static' || loadCase.type === 'modal') {
    const corotational = surfaces.filter((element) =>
      isCorotationalPlateMembraneElementType(element.type),
    )
    if (corotational.length === 0) return
    add(
      'surface-element-analysis-unsupported',
      `工况「${loadCase.name}」的分析类型是 ${loadCase.type}，但模型里有**共旋**纯板 / 纯膜单元：` +
        `${sampleOf(corotational)}。共旋版本只有几何非线性语义（共旋切线只对 Newton 大位移 ` +
        '路径有意义；模态没有共旋一致质量 / 预应力语义）。' +
        '请改用 nonlinear-static / arc-length 分析，或把这些面派生回线性 plate4 / membrane4。',
      loadCase.name,
    )
    return
  }

  // ── 非线性静力 / 弧长：只允许**共旋**纯板 / 纯膜 ────────────────
  // 线性纯板 / 纯膜只有小位移刚度；内核 ensure_no_linear_plate_or_membrane 在
  // 这两条路径上显式 `NOT_IMPLEMENTED`。派生层已按分析类型选型，但 IR 可被手写，
  // 所以这里按运行时单元类型再判一次。
  if (declaredType === 'nonlinear-static' || declaredType === 'arc-length') {
    const linear = surfaces.filter((element) => isLinearPlateMembraneElementType(element.type))
    if (linear.length === 0) return
    add(
      'surface-element-analysis-unsupported',
      `工况「${loadCase.name}」是${declaredType === 'arc-length' ? '弧长法' : '几何非线性静力'}，` +
        `但模型里有**线性**纯板 / 纯膜单元：${sampleOf(linear)}。线性 plate3 / plate4 / ` +
        'membrane3 / membrane4 只有小位移刚度，内核在非线性 / 弧长装配上显式 NOT_IMPLEMENTED；' +
        '按线性单元凑合求解会得到看起来正常、物理错误的结果。' +
        '请改用共旋版本（plate3-corotational / plate4-corotational / membrane3-corotational / ' +
        'membrane4-corotational，由派生层按分析类型自动选型），' +
        '或把分析类型改为 linear-static / modal。',
      loadCase.name,
    )
    return
  }

  // ── 其余路径：纯板 / 纯膜都不支持 ──────────────────────────────
  // 屈曲 / P-Δ 需要几何刚度 K_g（纯板没有膜内力、纯膜没有横向位移；共旋版的
  // K_g 含在一致切线里、没有线性屈曲入口）；时程 / 反应谱 / 施工阶段没有
  // 板膜的对应装配路径。
  const all = surfaces
  add(
    'surface-element-analysis-unsupported',
    `工况「${loadCase.name}」的分析类型是 ${loadCase.type}（求解能力 ${String(declaredType)}），` +
      '但模型里有纯板 / 纯膜单元：' +
      `${sampleOf(all)}。纯板 / 纯膜只支持：**线性静力 / 模态**（线性 plate3 / plate4 / ` +
      'membrane3 / membrane4）或**非线性静力 / 弧长**（共旋三角 / 四角版）。' +
      '屈曲 / P-Δ 没有纯板膜的几何刚度入口（需要面内预应力请用 shell4；共旋版的几何刚度' +
      '已含在一致切线里，用增量加载代替线性屈曲）；时程 / 反应谱 / 施工阶段也没有板膜装配路径。' +
      '请改用上述路径，或把这些面的行为改回 shell / 改用 shell 单元。',
    loadCase.name,
  )
}

/**
 * **实体面压力**（`facePressures`）的 IR 校验（P5.2 / ADR-0040）。
 *
 * | 问题 | 后果 | 级别 |
 * |---|---|---|
 * | 不是数组 / 条目不是对象 | 无法装配 | error |
 * | 单元不存在或不是实体 | 面压力无的放矢 | error |
 * | `face` 越界（hex8 / hex8-tl：1–6；tet4：1–4） | 内核报 INVALID_MODEL，且用户不知该填几 | error |
 * | `q` 非有限 / 非数值 | NaN 污染内力 | error |
 * | `q === 0` | 以"施加了压力"的身份进模型，实际无作用 | error |
 * | 分析类型不是 linear / nonlinear-static / arc-length | 面压力是静力荷载，模态等路径不消费 | error |
 *
 * 面压力是**死荷载**（按初始构形面积）：`hex8_tl` 在非线性里也按初始面积装配，
 * 与内核 `set_element_face_pressure` 的语义一致——这里不改写方向，只查范围。
 */
function checkFacePressures(
  loadCase: AnalysisCase,
  declaredType: string | undefined,
  elementById: ReadonlyMap<number, AnalysisElement>,
  add: AddIssue,
): void {
  const raw: unknown = (loadCase as { readonly facePressures?: unknown }).facePressures
  if (raw === undefined) return
  if (!Array.isArray(raw)) {
    add(
      'face-pressures-invalid',
      `工况「${loadCase.name}」的 facePressures=${describeValue(raw)} 必须是数组；` +
        '每一项是 { element, face, q }（face 从 1 开始，q 单位 N/m²，正沿外法向）。',
      loadCase.name,
    )
    return
  }
  if (raw.length === 0) return

  const supportedPath =
    declaredType === undefined ||
    declaredType === 'linear' ||
    declaredType === 'nonlinear-static' ||
    declaredType === 'arc-length'
  if (!supportedPath) {
    add(
      'face-pressure-analysis-unsupported',
      `工况「${loadCase.name}」带 facePressures，但分析类型 ${describeValue(declaredType)} 不施加静力面压力：` +
        '面压力的等效节点力是静力荷载，模态 / 屈曲 / 时程 / 反应谱 / P-Δ 入口都不消费它，' +
        '会被**静默忽略**（"加了压力"与"没加"的模态结果完全相同）。' +
        '请在 linear-static / nonlinear-static（含弧长）里施加面压力，或删除它。',
      loadCase.name,
    )
  }

  for (const [index, entry] of raw.entries()) {
    const label = `工况「${loadCase.name}」的 facePressures 第 ${index + 1} 项`
    if (!isRecordValue(entry)) {
      add('face-pressure-invalid', `${label} 必须是对象（实际 ${describeValue(entry)}）；请按 { element, face, q } 给出。`, loadCase.name)
      continue
    }
    const elementId: unknown = entry['element']
    if (typeof elementId !== 'number' || !Number.isInteger(elementId) || elementId <= 0) {
      add('face-pressure-invalid', `${label} 的 element=${describeValue(elementId)} 不是正整数单元号。`, loadCase.name)
      continue
    }
    const element = elementById.get(elementId)
    if (element === undefined) {
      add('element-missing', `${label} 引用了不存在的单元 ${elementId}；面压力会落到一个没有单元的号上。`, elementId)
      continue
    }
    const faceCount = solidFaceCountOf(element.type)
    if (faceCount === undefined) {
      add(
        'face-pressure-element-unsupported',
        `${label} 的单元 ${elementId}（${element.type}）不是可施加面压力的实体单元：` +
          '面压力只作用于 hex8 / hex8-tl（6 面）/ tet4（4 面）；hex8-j2 没有面压力入口' +
          '（材料非线性单元不读 facePressures）。' +
          '板 / 墙的面荷载请用 ElementLoad 的壳分量（局部 q1/q2/q3）；框架没有"面"。',
        elementId,
      )
      continue
    }
    const face: unknown = entry['face']
    if (typeof face !== 'number' || !Number.isInteger(face) || face < 1 || face > faceCount) {
      add(
        'face-pressure-face-invalid',
        `${label} 的 face=${describeValue(face)} 非法：单元 ${elementId}（${element.type}）的合法面编号是 1–${faceCount}。` +
          '面编号从 1 开始、结点顺序满足右手定则指向外法向（ADR-0040 / femrs docs/solid-elements.md §2.3）。',
        elementId,
      )
      continue
    }
    const q: unknown = entry['q']
    if (typeof q !== 'number' || !Number.isFinite(q)) {
      add('face-pressure-q-invalid', `${label} 的 q=${describeValue(q)} 必须是有限数值（N/m²）。`, elementId)
      continue
    }
    if (q === 0) {
      add(
        'face-pressure-empty',
        `${label} 的 q 是 0：它对结果没有任何作用，却会以"施加了面压力"的身份进入模型。` +
          '请给出非零集度，或删除该条（派生层会在合并后跳过 0）。',
        elementId,
      )
    }
  }
}

/**
 * 实体单元（`hex8` / `tet4` / `hex8-tl`）的**分析路径与荷载能力边界**
 * （ADR-0030 D5 / D6，P5.2 起按 ADR-0040 放宽）。
 *
 * P5.2 的实体边界：
 *  - **线性实体**（`hex8` / `tet4`）：线性静力、模态；温度只支持**均匀升温**；
 *    面压力走 `facePressures`；非线性 / 弧长必须换 `hex8-tl`（本函数不负责
 *    "换哪一种"的判断，由 {@link checkSolidElementPaths} 按单元类型报）；
 *  - **几何非线性实体**（`hex8-tl`）：线性静力、非线性静力、弧长、面压力；
 *    没有模态 / 屈曲 / P-Δ / 时程 / 反应谱 / 施工阶段 / 温度 / 应力恢复。
 *
 * ## 结点转动分量
 *
 * 实体结点没有转动自由度：6 DOF 模型里未连接框架 / 壳的实体结点，其
 * `rx/ry/rz` 会被内核零刚度自动约束隐式固定；在这些分量上加荷载没有传力路径
 * （内核 `INVALID_MODEL`）。判据是"该结点**只**被实体单元引用"：
 * 与框架共结点时框架提供转动刚度，该结点上的转动荷载是合法的（铰接节点）。
 *
 * ## 为什么这里只按**工况**判，不按单元类型判分析路径
 *
 * 同一份 IR 的单元表被所有工况共享；"这个单元能不能进这条路径"是**单元类型**
 * 与**分析类型**的笛卡尔积，集中写在 {@link checkSolidElementPaths}（按分析类型
 * 集合判一次）。本函数负责"工况里有没有给实体加了它没有的荷载 / 边条件"，
 * 两处各报一次会把同一个问题说成两条。
 */
function checkSolidCase(
  loadCase: AnalysisCase,
  elementById: ReadonlyMap<number, AnalysisElement>,
  solidElementIds: ReadonlySet<number>,
  solidOnlyNodes: ReadonlySet<number>,
  add: AddIssue,
): void {
  if (solidElementIds.size === 0) return
  const label = `工况「${loadCase.name}」`

  // 施工阶段在 `caseAnalysisType` 里被收敛成 `linear`（阶段由编排层逐阶段求解），
  // 按分析类型集合看不出它——这里必须按**原始工况类型**拒绝任何实体：
  // 内核的阶段建模器没有实体单元（新体块的无应力安装构形也没有定义）。
  if (loadCase.type === 'staged-construction') {
    add(
      'solid-geometric-element-analysis-unsupported',
      `${label} 是施工阶段（staged-construction），但模型里有实体单元：` +
        'P5.2 的实体只有一次性静力（线性 / 几何非线性 / 弧长）与线性实体的模态入口；' +
        '内核的阶段建模器没有实体单元（hex8 / tet4 / hex8-tl 都不行；新体块的无应力安装构形未定义）。' +
        '请把体块移出该阶段模型，或改用一次性的 linear-static / nonlinear-static。',
      loadCase.name,
    )
  }

  for (const elementLoad of loadCase.elementLoads ?? []) {
    if (!solidElementIds.has(elementLoad.element)) continue
    const type = elementById.get(elementLoad.element)?.type ?? 'solid'
    add(
      'solid-element-load-unsupported',
      `${label} 给实体单元 ${elementLoad.element}（${type}）加了分布荷载 ` +
        `[${elementLoad.components.join(', ')}]：实体单元没有"局部均布荷载分量"入口——` +
        '面压力请用独立的 facePressures（P5.2，按面编号 + q），体荷载用自重（材料密度 + gravity）；' +
        '也可以把该荷载折算成平动结点力（forces）。' +
        '静默丢掉这条荷载会让结果偏小且不报错。',
      elementLoad.element,
    )
  }

  for (const temperature of loadCase.temperatureLoads ?? []) {
    if (!solidElementIds.has(temperature.element)) continue
    const element = elementById.get(temperature.element)
    const type = element?.type ?? 'solid'
    if (
      element !== undefined &&
      (isHex8TlElementType(element.type) || isHex8J2ElementType(element.type))
    ) {
      add(
        'solid-temperature-unsupported',
        `${label} 给非线性实体 ${temperature.element}（${element.type}）加了温度荷载：` +
          '内核 setSolidTemperature 只覆盖线性 hex8 / tet4，hex8_tl / hex8_j2 都没有温度' +
          '自由应变；温度是约束应变，不能折算成等效外荷载。' +
          '请改用线性静力（实体派生 hex8）施加温度，或删除该条温度荷载。',
        temperature.element,
      )
      continue
    }
    if (temperature.sectionDepth !== undefined) {
      add(
        'temperature-section-depth-not-applicable',
        `${label} 给实体单元 ${temperature.element}（${type}）的温度荷载给了 ` +
          `sectionDepth=${describeValue(temperature.sectionDepth)}：实体只支持**均匀升温**，` +
          '没有"沿截面高度"的梯度；请删除该键（实体温度不需要高度）。',
        temperature.element,
      )
    }
  }

  for (const strain of loadCase.initialStrainLoads ?? []) {
    if (!solidElementIds.has(strain.element)) continue
    const type = elementById.get(strain.element)?.type ?? 'solid'
    add(
      'solid-initial-strain-unsupported',
      `${label} 给实体单元 ${strain.element}（${type}）加了初始应变：` +
        '内核 setElementInitialStrain 只对 frame2d / frame3d / truss / cable 实现，' +
        '实体单元走默认实现、报 NOT_IMPLEMENTED（实体的初应变不在 P5.2）。' +
        '请删除该条荷载，或改施加结点力。',
      strain.element,
    )
  }

  for (const entry of loadCase.prescribedDisplacements ?? []) {
    if (!solidOnlyNodes.has(entry.node)) continue
    if (!entry.values.some((value) => value !== 0)) continue
    add(
      'solid-prescribed-displacement-unsupported',
      `${label} 在结点 ${entry.node} 上指定了强制位移：该结点只被实体单元引用，` +
        'P5.2 不支持对实体施加指定位移（强制位移的转动分量没有自由度，平动分量又会' +
        '与实体结点的自动约束语义冲突）。请改用支座（restraints）约束该结点，' +
        '或把荷载折算成结点力。',
      entry.node,
    )
  }

  for (const force of loadCase.forces ?? []) {
    if (!solidOnlyNodes.has(force.node)) continue
    if (force.dof < 3 || force.value === 0) continue
    add(
      'solid-rotational-load-unsupported',
      `${label} 在结点 ${force.node} 的自由度 ${force.dof}（转动分量）上施加了 ` +
        `${String(force.value)}：该结点只被实体单元引用，实体结点没有转动自由度，` +
        '这一分量会被内核零刚度自动约束隐式固定、荷载没有传力路径（内核报 INVALID_MODEL）。' +
        '请改成平动结点力；若确实需要传递弯矩，那是实体-框架**刚接**，' +
        '需要刚性连接 / MPC（P5.2），不能用共结点近似。',
      force.node,
    )
  }
}

/**
 * 实体单元的「**单元类型 × 分析路径**」门禁（P5.2 / ADR-0040 §2；P5.2b / ADR-0049）。
 *
 * | 分析类型 | 线性 `hex8` / `tet4` | `hex8-tl` | `hex8-j2` |
 * |---|---|---|---|
 * | linear | ✅ | ✅（零构形切线 = 线性实体） | ❌（内核无 solveStatic 入口） |
 * | nonlinear-static / arc-length | ❌ → 点名改派 | ✅ | ✅ |
 * | modal | ✅（线性实体；P5.1） | ❌（无 TL 一致质量） | ❌（无模态状态量） |
 * | buckling / p-delta / time-history / response-spectrum / pushover | ❌ | ❌ | ❌ |
 *
 * `tet4` 在非线性下的拒绝要单独说清"没有 TL / J2 四面体"——让用户去"改派 `hex8_tl`"
 * 是行不通的（顶点数不够），必须给"改用六面体或线性静力"的替代。
 *
 * `hex8_tl` 与 `hex8_j2` **不能混用**：几何 + 材料耦合（有限应变 J2）内核未实现。
 * 这条按单元集合判一次，与"同一模型几何 / 材料非线性混用"是同一件事的 IR 侧兜底。
 */
function checkSolidElementPaths(
  model: AnalysisModel,
  analysisTypes: ReadonlySet<string>,
  add: AddIssue,
): void {
  const solids = model.elements.filter((element) => isAnySolidElementType(element.type))
  if (solids.length === 0) return
  const hex8Tl = solids.filter((element) => isHex8TlElementType(element.type))
  const hex8J2 = solids.filter((element) => isHex8J2ElementType(element.type))
  const linearSolids = solids.filter((element) => isSolidElementType(element.type))

  // 几何 + 材料耦合未做：同一份模型里出现两种非线性实体时显式拒绝。
  if (hex8Tl.length > 0 && hex8J2.length > 0) {
    add(
      'solid-tl-j2-mixed',
      `模型里同时有几何非线性实体 ${hex8Tl
        .slice(0, 3)
        .map((element) => `${element.id}（hex8-tl）`)
        .join('、')} 与材料非线性实体 ${hex8J2
        .slice(0, 3)
        .map((element) => `${element.id}（hex8-j2）`)
        .join('、')}：几何 + 材料耦合（有限应变 J2）本期未实现，内核会显式拒绝。` +
        '一份模型只能选一种非线性：几何非线性（hex8-tl）或材料非线性（hex8-j2）。' +
        '请把两类单元拆成两份模型。',
      'elements',
    )
  }

  for (const declaredType of analysisTypes) {
    if (declaredType === 'linear') {
      // 线性静力：线性实体与 hex8-tl 都可以（零构形切线）；hex8-j2 没有线性入口。
      for (const element of hex8J2) {
        add(
          'solid-j2-in-linear',
          `单元 ${element.id}（hex8-j2）不能进入线性静力：J2 单元只有非线性静力 / 弧长` +
            '入口（内核 solveStatic 对 hex8_j2 报 NOT_IMPLEMENTED）。' +
            '它必须沿非线性路径求解——请把该工况改成 nonlinear-static / arc-length，' +
            '或改用线性实体（hex8 / tet4）做线性分析。',
          element.id,
        )
      }
      continue
    }
    if (declaredType === 'nonlinear-static' || declaredType === 'arc-length') {
      for (const element of linearSolids) {
        add(
          'solid-linear-element-in-nonlinear',
          `单元 ${element.id}（${element.type}）是**线性**实体，但分析类型是 ` +
            `${declaredType}：非线性路径只接受几何非线性实体 hex8-tl 或材料非线性实体 hex8-j2` +
            '（线性实体的切线在零构形取一次就固定，跑非线性等价于小位移解）。' +
            (element.type === 'hex8'
              ? '请重新派生（nonlinear-static / arc-length 下 8 顶点体块会派生 hex8-tl 或 hex8-j2），' +
                '或改用线性静力。'
              : '**tet4 没有几何非线性版本**（hex8_tl 只覆盖六面体；材料非线性 hex8_j2 同样只覆盖六面体）：' +
                '请把该体块改成 8 顶点六面体，或改用线性静力。') ,
          element.id,
        )
      }
      continue
    }
    if (declaredType === 'modal') {
      for (const element of [...hex8Tl, ...hex8J2]) {
        add(
          'solid-geometric-element-analysis-unsupported',
          `单元 ${element.id}（${element.type}）不能进入模态分析：` +
            '内核没有几何非线性实体的 TL 一致质量 / 预应力模态语义，也没有 J2 单元的' +
            '模态状态量；频率会缺一块质量（偏高）且结果看起来正常。' +
            '请把模态与非线化工况拆开建模——模态请用线性实体（hex8 / tet4）。',
          element.id,
        )
      }
      continue
    }
    // bucking / p-delta / time-history / response-spectrum / pushover：
    // 任何实体都没有装配路径（P5.1 的 hex8/tet4 不再单独报——线性实体在
    // 这些路径的"工况级"拒绝由 checkSolidCase 之外的适配层负责；这里统一报）。
    for (const element of solids) {
      add(
        'solid-geometric-element-analysis-unsupported',
        `单元 ${element.id}（${element.type}）不能进入 ${declaredType} 分析：` +
          '实体单元只有静力（线性 / 几何非线性 / 材料非线性 / 弧长）与线性实体的模态入口；' +
          '屈曲 / P-Δ / 时程 / 反应谱 / pushover 都没有实体装配路径。' +
          '请改用线性静力 / 非线性静力 / 弧长，或把实体单元移出该分析路径。',
        element.id,
      )
    }
  }
}

/**
 * 索单元的**分析路径门禁**。
 *
 * 内核 `CatenaryCable` 现在在两类路径上有效：
 *  - 几何非线性静力 / 施工阶段（`solveNonlinear` / `solve_staged_nonlinear`）；
 *  - 在**预加载参考平衡**上线性化的路径：linear-static、modal、
 *    response-spectrum（由 modal 组合）、buckling、p-delta、time-history、
 *    arc-length。内核先用悬链线单元自身荷载（含恒定 / 比例 / 温度 / 初应变）
 *    求非线性预平衡，再取该构形的切线刚度；结点荷载与其它单元荷载作为增量。
 *
 * 施工阶段只有在同一模型里存在 `nonlinear-static` 工况时才走内核阶段求解
 * （`solve_staged_nonlinear`）；没有它就会走线性逐阶段路径，阶段化温度 /
 * 初应变 / 索内集中荷载也没有建模入口。仍显式拒绝。
 *
 * 仍未实现 / 未验证的路径（pushover、移动荷载等）保持 fail-closed。
 */
function checkCableElementPaths(
  model: AnalysisModel,
  cases: readonly AnalysisCase[],
  add: AddIssue,
): void {
  const cables = model.elements.filter((element) => element.type === CABLE_ELEMENT_TYPE.id)
  if (cables.length === 0) return
  const label = cables
    .slice(0, 5)
    .map((element) => String(element.id))
    .join('、')
  const linearizedPaths: readonly string[] = [
    'linear',
    'modal',
    'response-spectrum',
    'buckling',
    'p-delta',
    'time-history',
    'arc-length',
  ]
  const hasNonlinearStatic = cases.some((loadCase) => {
    try {
      return caseAnalysisType(loadCase) === 'nonlinear-static'
    } catch {
      return false
    }
  })
  for (const loadCase of cases) {
    let declaredType: string
    try {
      declaredType = caseAnalysisType(loadCase)
    } catch {
      continue
    }
    if (declaredType === 'nonlinear-static') continue
    if (linearizedPaths.includes(declaredType)) continue
    const stagedWithoutNonlinear = loadCase.type === 'staged-construction'
    if (stagedWithoutNonlinear && hasNonlinearStatic) continue
    for (const element of cables) {
      add(
        stagedWithoutNonlinear
          ? 'cable-staged-requires-nonlinear'
          : 'cable-requires-nonlinear',
        stagedWithoutNonlinear
          ? `单元 ${element.id}（cable）出现在施工阶段工况「${loadCase.name}」里，但模型没有 ` +
            'nonlinear-static 工况：没有它，阶段会走线性逐阶段求解，而悬链线索的阶段化只在 ' +
            '内核 solve_staged_nonlinear 里建模（安装原长 / 阶段自重）。请增加一条 ' +
            'nonlinear-static 工况，或删除施工阶段改用一次性分析。'
          : `单元 ${element.id}（cable）出现在分析类型 ${declaredType} 的工况「${loadCase.name}」里：` +
            '这个分析路径尚未接通悬链线索（支持的路径：nonlinear-static / linear-static / ' +
            'modal / response-spectrum / buckling / p-delta / time-history / arc-length）。' +
            '请改用上述路径，或把索改派生为 frame（两端释放 ry + rz，按线性二力杆算）。' +
            (label === '' ? '' : `模型里的索单元：${label}${cables.length > 5 ? ' 等' : ''}。`),
        element.id,
      )
    }
  }
}

/**
 * 张拉膜（`tension-membrane4`）的**分析路径门禁**（P4-B）。
 *
 * 内核 `TensionMembrane4` 的"张紧 ⇄ 松弛"状态只在几何非线性静力的 Newton
 * 路径上追踪（`solve_static_nonlinear*`）：线性 `solve_linear` 把它按 `u = 0`
 * 线性化、不追踪松弛；模态 / 屈曲 / P-Δ / 时程 / 反应谱没有只拉状态量；
 * 弧长法入口内核也显式 `NOT_IMPLEMENTED`（`Model::ensure_no_tension_membrane`）。
 *
 * 这里对**每一条**声明的工况点名拒绝，而不是让求解器在无上下文的错误里崩。
 * 派生层与文档校验器还有两道同类门禁（`surface-behavior-tension-membrane-
 * analysis-unsupported` / `surface-tension-membrane-analysis-unsupported`）：
 * 三处都判，是因为 IR 也可能由调用方手写、绕过派生。
 */
function checkTensionMembraneElementPaths(
  model: AnalysisModel,
  analysisTypes: ReadonlySet<string>,
  add: AddIssue,
): void {
  const membranes = model.elements.filter((element) =>
    isTensionMembrane4ElementType(element.type),
  )
  if (membranes.length === 0) return
  const label = membranes
    .slice(0, 5)
    .map((element) => String(element.id))
    .join('、')
  for (const declaredType of analysisTypes) {
    if (declaredType === 'nonlinear-static') continue
    for (const element of membranes) {
      add(
        'tension-membrane-requires-nonlinear',
        `单元 ${element.id}（${TENSION_MEMBRANE4_ELEMENT_TYPE.id}）是张拉膜，但工况声明的分析类型是 ` +
          `${declaredType}：张拉膜的"张紧 / 松弛"切换与预张力释放只在**几何非线性静力**` +
          '（nonlinear-static）的 Newton 路径上追踪；线性 / 模态 / 屈曲 / P-Δ / 时程 / 反应谱 / ' +
          '弧长要么把它当成不追踪松弛的线弹膜，要么根本没有只拉状态量。' +
          '请把该工况改成 nonlinear-static（standard）；' +
          '需要线性小变形膜请把行为改成 membrane（membrane4 / membrane4-corotational）。' +
          (label === '' ? '' : `模型里的张拉膜单元：${label}${membranes.length > 5 ? ' 等' : ''}。`),
        element.id,
      )
    }
  }
}

/**
 * **刚性连接（MPC）**的 IR 校验（P5.2 / ADR-0040）。
 *
 * | 问题 | 后果 | 级别 |
 * |---|---|---|
 * | `mpcs` 不是数组 / 条目不是对象 | 无法装配 | error |
 * | master / slave 不是正整数或不存在 | 内核报未知结点 | error |
 * | master === slave | 自约束无作用 | error |
 * | `dofs` 空 / 重复 / 越界（0–5）/ 含非整数 | 位序错位或静默丢约束 | error |
 * | 同一 `(slave, dof)` 被多条 MPC 约束 | 内核报 INVALID_MODEL（从自由度已被另一条 MPC） | error |
 * | 分析类型是 nonlinear-static / arc-length / p-delta / staged | 内核 MPC 只在静力线性 / 模态装配 | error |
 *
 * 这里**不**判断"实体结点有没有转动刚度"：IR 只有单元类型与结点，无法知道
 * 掩码是不是用户显式选的；那条提示是文档层（`rigid-link-solid-rotation-not-transferred`）
 * 的职责。
 */
function checkMpcs(
  model: AnalysisModel,
  analysisTypes: ReadonlySet<string>,
  add: AddIssue,
): void {
  const raw: unknown = (model as { readonly mpcs?: unknown }).mpcs
  if (raw === undefined) return
  if (!Array.isArray(raw)) {
    add('mpcs-invalid', `分析模型的 mpcs=${describeValue(raw)} 必须是数组（每条 = 一个自由度的 u_slave = u_master）。`, 'mpcs')
    return
  }
  if (raw.length === 0) return

  const nodeIds = new Set(model.nodes.map((node) => node.id))
  const seen = new Set<string>()
  raw.forEach((entry, index) => {
    const label = `mpcs 第 ${index + 1} 项`
    if (!isRecordValue(entry)) {
      add('mpc-invalid', `${label} 必须是对象（实际 ${describeValue(entry)}）。`, index)
      return
    }
    const master: unknown = entry['master']
    const slave: unknown = entry['slave']
    for (const [role, value] of [['master', master], ['slave', slave]] as const) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        add('mpc-node-invalid', `${label} 的 ${role}=${describeValue(value)} 不是正整数结点号。`, index)
        return
      }
      if (!nodeIds.has(value)) {
        add('mpc-node-missing', `${label} 的 ${role}=${value} 不在模型结点表里。`, index)
        return
      }
    }
    if (master === slave) {
      add('mpc-self-constraint', `${label} 的 master 与 slave 是同一结点 ${String(master)}：u = u 恒成立，没有任何作用。`, index)
      return
    }
    const dofs = entry['dofs']
    if (!Array.isArray(dofs) || dofs.length === 0) {
      add('mpc-dofs-invalid', `${label} 的 dofs=${describeValue(dofs)} 必须是非空自由度下标数组（0–5）。`, index)
      return
    }
    const local: number[] = []
    for (const [position, dof] of dofs.entries()) {
      if (typeof dof !== 'number' || !Number.isInteger(dof) || dof < 0 || dof > 5) {
        add('mpc-dofs-invalid', `${label} 的 dofs[${position}]=${describeValue(dof)} 非法：只接受 0–5（uX,uY,uZ,θX,θY,θZ）。`, index)
        return
      }
      if (local.includes(dof)) {
        add('mpc-dofs-invalid', `${label} 的 dofs 重复包含自由度 ${dof}：同一约束加两次没有意义，内核也会报重复。`, index)
        return
      }
      local.push(dof)
    }
    for (const dof of local) {
      const key = `${String(slave)}:${dof}`
      if (seen.has(key)) {
        add('mpc-slave-dof-duplicate', `${label} 再次约束了从结点 ${String(slave)} 的自由度 ${dof}：内核一条从自由度只能有一条 MPC（会报 INVALID_MODEL）。请合并成一条。`, index)
        return
      }
      seen.add(key)
    }
  })

  // MPC 只在线性约束装配里实现（内核 addMPC / addRigidLink 的同一限制）。
  for (const declaredType of analysisTypes) {
    if (
      declaredType === 'linear' ||
      declaredType === 'modal' ||
      declaredType === 'buckling' ||
      declaredType === 'time-history' ||
      declaredType === 'response-spectrum'
    ) {
      continue
    }
    add(
      'mpc-analysis-unsupported',
      `分析模型的 mpcs（刚性连接）不能进入 ${declaredType} 分析：内核 addMPC 只在线性约束装配路径生效，` +
        '非线性 / 弧长 / P-Δ / 施工阶段都没有 MPC 入口（约束要被 Newton 的切线一致化）。' +
        '请改用线性静力 / 模态，或删除刚性连接、把两端直接共用结点（但那等于铰接）。',
      'mpcs',
    )
    return
  }
}
