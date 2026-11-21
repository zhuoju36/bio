import { ANALYSIS_TYPES } from './document.ts'
import type { AnalysisElement, AnalysisModel, ElementLoad, RotationDof } from './model.ts'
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
 * `ANALYSIS_TYPES` 是文档层能表达的集合（P-Delta / 反应谱 / pushover
 * 在数据清单里已登记，但内核与派生都还没接）。IR 校验必须把"能表达"与"能算"
 * 分开：未实现的类型在这里**显式报错**，绝不降级成静力。
 *
 * 时程分析（`time-history`）自本期起接通：IR 带积分参数 + 时间序列荷载，
 * femrs 适配层调用内核 `solveTransient`。接通 ≠ 什么都能算：多点地震输入、
 * 反应谱、非线性时程仍未实现，它们不在 `ANALYSIS_TYPES` 里，不会走到这里。
 *
 * 几何非线性静力（`nonlinear-static`）自本期接通：派生改为共旋单元，
 * 适配层调用内核 `addFrame3DCorotational` + `solveNonlinear`。
 * **P-Δ 不在此列**：内核没有 P-Δ 入口，把 p-delta 当作非线性静力算是偷换分析假定
 * （一次切线近似 vs. 变形后构形上的平衡迭代），必须保持显式拒绝。
 */
export const IMPLEMENTED_ANALYSIS_TYPES = [
  'linear',
  'nonlinear-static',
  'modal',
  'buckling',
  'time-history',
] as const

/** 合法的时间序列荷载类型（与内核 `TimeSeries` 一一对应）。 */
const TIME_SERIES_KINDS = ['const', 'linear', 'trig'] as const

/** 合法的端部释放自由度。 */
const ROTATION_DOF_ORDER: readonly RotationDof[] = ['rx', 'ry', 'rz']

/** 释放自由度在 `[u, v, w, rx, ry, rz]` 中的下标。 */
const ROTATION_DOF_INDEX: Readonly<Record<RotationDof, number>> = { rx: 3, ry: 4, rz: 5 }

/** 运行期类型守卫：外部 JSON 里可能是任意值，不能直接喂给下标表。 */
function isRotationDof(value: unknown): value is RotationDof {
  return typeof value === 'string' && (ROTATION_DOF_ORDER as readonly string[]).includes(value)
}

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
 * 校验分析模型的自洽性。
 *
 * 这些检查全是**求解前必须成立**的条件：
 * 悬空引用、重复 id、自由度越界、单元类型未登记……
 * 它们在求解器里会变成更难懂的崩溃或静默错误，所以在此处显式拦下。
 *
 * 还包括**分析类型**：未知类型、以及本程序尚未实现的类型（P-Delta / 反应谱 /
 * pushover）都是 `error`——宁可算不了，也不把模态请求静默降级成静力。
 * 给非模态 / 屈曲类型配 `numModes`、给非时程类型配 `timeHistory`、给非非线性类型配
 * `nonlinear` 是无意义的配置，只报 `warning`（不阻断）。时程分析还要求每个工况的
 * `timeSeries` 数据合法（结点存在、自由度在界内、时程类型与参数合法）——坏数据在内核里
 * 会变成整条 NaN 的历史，且不报错。几何非线性静力（`nonlinear-static`）额外要求：
 * 工况不带 `gravity`、不带单元均布荷载、单元没有端部释放——内核这三条都没有入口，
 * 静默忽略会比报错危险得多（见 `checkNonlinearLoadCase` / `checkNonlinearReleases`）。
 *
 * @param model 待校验模型
 * @param types 单元类型注册表；**不提供时跳过所有与单元类型相关的检查**——
 *              包括结点个数、必需属性、均布荷载分量个数、分量支持范围
 *              及其声明合法性。不传注册表就没法知道类型的能力声明，
 *              这些检查无从谈起（现网调用方都应传）。
 */
export function validateAnalysisModel(
  model: AnalysisModel,
  types?: ElementTypeRegistry,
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

  // ── 分析类型 ────────────────────────────────────────────────────
  // 放在最前面：类型不成立时后面的检查仍然要跑（校验器承诺"报问题并继续"），
  // 但"未实现的分析类型"必须在进入任何求解之前被看见。
  const declaredType = analysisTypeDeclaration(model.analysisType, add)
  checkAnalysisOptions(model.analysisOptions, declaredType, add)

  // ── 自由度 ──────────────────────────────────────────────────────
  if (!Number.isInteger(model.dofs) || model.dofs <= 0) {
    add('dofs-invalid', `每结点自由度必须是正整数，实际 ${model.dofs}`)
  }
  const dofs = Number.isInteger(model.dofs) && model.dofs > 0 ? model.dofs : 0

  // ── 结点 ────────────────────────────────────────────────────────
  const nodeIds = new Set<number>()
  for (const node of model.nodes) {
    if (nodeIds.has(node.id)) {
      add('node-duplicate', `结点编号重复: ${node.id}`, node.id)
    }
    nodeIds.add(node.id)
    if (node.coords.length !== 3) {
      add('node-coords-invalid', `结点 ${node.id} 的坐标必须是 3 个分量`, node.id)
    }
  }

  // ── 单元 ────────────────────────────────────────────────────────
  const elementIds = new Set<number>()
  /** 已检查过能力声明的单元类型（同一类型只报一次）。 */
  const declaredTypes = new Set<string>()
  for (const element of model.elements) {
    if (elementIds.has(element.id)) {
      add('element-duplicate', `单元编号重复: ${element.id}`, element.id)
    }
    elementIds.add(element.id)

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

    // ── 端部释放：只检查 IR 层的合法性；「求解器能不能表达」归适配层 ──
    for (const end of ['i', 'j'] as const) {
      const released: unknown = element.releases?.[end]
      if (released === undefined) continue
      // 外部 JSON 可能把数组写成字符串 / null / 标量。校验器承诺"报问题并继续"，
      // 不能在这里 `for...of` 一个非可迭代值而抛 TypeError（那会让只读打开直接崩掉）。
      if (!Array.isArray(released)) {
        add(
          'element-release-invalid',
          `单元 ${element.id} 的 ${end} 端释放必须是数组（实际 ${describeValue(released)}）：` +
            '可用值 rx（扭转）、ry（绕局部 y 弯曲）、rz（绕局部 z 弯曲），' +
            '例如 ["ry", "rz"]。',
          element.id,
        )
        continue
      }
      const seen = new Set<RotationDof>()
      // `Array.isArray` 只把未知值收窄到 `any[]`；显式转成 `unknown[]`，
      // 让下面逐个做类型守卫，而不是让 `any` 一路流进 ROTATION_DOF_INDEX 的下标。
      for (const dof of released as readonly unknown[]) {
        if (!isRotationDof(dof)) {
          add(
            'element-release-invalid',
            `单元 ${element.id} 的 ${end} 端释放了未知转动自由度 ${describeValue(dof)}；` +
              `可用值：rx（扭转）、ry（绕局部 y 弯曲）、rz（绕局部 z 弯曲）`,
            element.id,
          )
          continue
        }
        if (seen.has(dof)) {
          add(
            'element-release-duplicate',
            `单元 ${element.id} 的 ${end} 端重复释放了 ${dof}`,
            element.id,
          )
          continue
        }
        seen.add(dof)
        if (dofs > 0 && ROTATION_DOF_INDEX[dof] >= dofs) {
          add(
            'element-release-dof-unavailable',
            `单元 ${element.id} 的 ${end} 端释放了 ${dof}，但模型每结点只有 ${dofs} 个自由度，` +
              `不存在该转动自由度。请把 dofs 设为 6（含平动 + 转动），或去掉该端释放。`,
            element.id,
          )
        }
      }
    }
  }

  // ── 几何非线性静力：共旋单元的能力边界 ─────────────────────────
  // 放在单元循环之后单独判断，是为了让"释放写法本身是否合法"（上面的检查）
  // 与"共旋单元能不能表达释放"分开报：两者都坏时一次列全，而不是只报一个。
  if (declaredType === 'nonlinear-static') {
    checkNonlinearReleases(model.elements, add)
  }

  // ── 约束 ────────────────────────────────────────────────────────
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
    if (restraint.springs && dofs > 0 && restraint.springs.length !== dofs) {
      add(
        'restraint-springs-length',
        `结点 ${restraint.node} 的弹簧刚度个数应为 ${dofs}，实际 ${restraint.springs.length}`,
        restraint.node,
      )
    }
  }

  // ── 荷载工况 ────────────────────────────────────────────────────
  const caseNames = new Set<string>()
  for (const loadCase of model.loadCases ?? []) {
    if (caseNames.has(loadCase.name)) {
      add('loadcase-duplicate', `荷载工况重名: ${loadCase.name}`, loadCase.name)
    }
    caseNames.add(loadCase.name)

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
      }
    }

    checkTimeSeriesLoads(loadCase, declaredType, nodeIds, dofs, add)
    checkNonlinearLoadCase(loadCase, declaredType, add)
  }

  // ── 荷载组合 ────────────────────────────────────────────────────
  for (const combination of model.combinations ?? []) {
    for (const caseName of Object.keys(combination.factors)) {
      if (!caseNames.has(caseName)) {
        add(
          'loadcase-missing',
          `荷载组合 ${combination.name} 引用了不存在的工况 ${caseName}`,
          combination.name,
        )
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
 * 校验 `analysisType` 声明，返回**参与后续判断**的类型名。
 *
 * 返回的是原样声明（已确认是已知字符串），而不是收窄后的
 * {@link AnalysisType}：未实现的类型（p-delta / 反应谱 / pushover）
 * 已经报过错，但后面判断"模态数 / 时程参数是否有意义"时还需要知道用户声明的是哪一个，
 * 才能把 warning 写成"分析类型是 p-delta，numModes 无意义"而不是误称 linear。
 */
function analysisTypeDeclaration(
  raw: unknown,
  add: AddIssue,
): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string' || !(ANALYSIS_TYPES as readonly string[]).includes(raw)) {
    add(
      'analysis-type-unknown',
      `分析类型 ${describeValue(raw)} 不被本程序识别；可用值：${ANALYSIS_TYPES.join('、')}` +
        '（缺省按 linear 求解）。请修正 analysisConfig.type / IR 的 analysisType。',
      'analysisType',
    )
    return undefined
  }
  if (!(IMPLEMENTED_ANALYSIS_TYPES as readonly string[]).includes(raw)) {
    // P-Δ 与"反应谱 / pushover"分开写：P-Δ 在工程上最容易被误当成"这个非线性入口"，
    // 但两者是不同假定（P-Δ 是线性刚度 + 几何刚度的一次近似；nonlinear-static 是
    // 在变形后构形上做平衡迭代）。把它折成 nonlinear-static 会静默改变分析假定，
    // 所以这里必须明确说"没有实现、该用哪个"，而不是一句泛泛的"未实现"。
    if (raw === 'p-delta') {
      add(
        'analysis-type-unimplemented',
        '分析类型 p-delta（P-Δ）尚未实现：内核没有 P-Δ 入口（既没有"线性刚度 + 几何刚度"的' +
          '特征值式求解，也没有把 p-delta 折算成 nonlinear-static 的规则）。' +
          '请改用 nonlinear-static（几何非线性静力：共旋单元 + Newton 增量加载，' +
          '算的是真大位移）或 linear（小位移线性静力）。' +
          '两者不能互相替代：P-Δ 是忽略变形后几何变化的一次近似，' +
          'nonlinear-static 在变形后构形上迭代，大位移下结果不同。' +
          '本版支持 linear（线性静力）、nonlinear-static（几何非线性静力）、modal（模态）、' +
          'buckling（屈曲）、time-history（时程）。',
        'analysisType',
      )
    } else {
      add(
        'analysis-type-unimplemented',
        `分析类型 ${raw} 当前求解器与派生都未实现：本版只支持 linear（线性静力）、` +
          'nonlinear-static（几何非线性静力）、modal（模态）、buckling（屈曲）、' +
          'time-history（时程）。请把分析类型改为这五者之一；' +
          '不会按线性静力"凑合算"——那会把答非所问的结果当成有效结果。',
        'analysisType',
      )
    }
  }
  return raw
}

/**
 * 校验 `analysisOptions`。
 *
 * 三条不同的结论：
 *  - `numModes` 本身不合法（0 / 负数 / 小数 / NaN / 非数字）→ **error**：
 *    求解器无法提取负阶模态，继续只会以更难懂的方式失败；
 *  - 类型不是 modal / buckling 却给了 `numModes` → **warning**：输入能算，
 *    但这个参数没有任何作用，多半是分析类型配错了；
 *  - `timeHistory` 同理：类型是 `time-history` 却缺参数或参数非法 → **error**
 *    （没有 dt / steps 就没有可执行的积分）；类型不是时程却给了 → **warning**。
 */
function checkAnalysisOptions(raw: unknown, declaredType: string | undefined, add: AddIssue): void {
  const isTimeHistory = declaredType === 'time-history'
  if (raw === undefined || raw === null) {
    if (isTimeHistory) addTimeHistoryMissing(add)
    // nonlinear-static **允许**不给参数：缺省值在 IR 契约里写死（DEFAULT_NONLINEAR），
    // 求解器读它。为缺省值报错会把"没特别要求"误判成"配置坏了"。
    return
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    add(
      'analysis-options-invalid',
      `analysisOptions 必须是对象（实际 ${describeValue(raw)}）；` +
        '支持 { numModes?: number, nonlinear?: { loadSteps?, maxIter?, tolerance? }, ' +
        'timeHistory?: { dt, steps, rayleighMass?, rayleighStiffness? } }。' +
        (isTimeHistory ? '时程分析必须给出 timeHistory 积分参数。' : ''),
      'analysisOptions',
    )
    return
  }
  const record = raw as Readonly<Record<string, unknown>>
  checkNumModes(record['numModes'], declaredType, add)
  checkNonlinearOptions(record['nonlinear'], declaredType, add)
  checkTimeHistoryOptions(record['timeHistory'], declaredType, add)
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

/** `numModes` 的存在性与合法性。 */
function checkNumModes(
  numModes: unknown,
  declaredType: string | undefined,
  add: AddIssue,
): void {
  if (numModes === undefined) return
  if (typeof numModes !== 'number' || !Number.isInteger(numModes) || numModes < 1) {
    add(
      'analysis-options-num-modes-invalid',
      `analysisOptions.numModes 必须是 ≥ 1 的整数（实际 ${describeValue(numModes)}）：` +
        '它是要提取的模态数，0 / 负数 / 小数 / NaN 都无法求解。',
      'analysisOptions',
    )
    return
  }
  const typeLabel = declaredType ?? 'linear（缺省）'
  if (declaredType !== 'modal' && declaredType !== 'buckling') {
    add(
      'analysis-options-num-modes-ignored',
      `分析类型是 ${typeLabel}，但给了 analysisOptions.numModes=${numModes}：` +
        '模态数只对 modal / buckling 生效，在这份输入里没有任何作用。' +
        '若不是配置错了分析类型，请删掉该字段。',
      'analysisOptions',
      'warning',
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
  loadCase: NonNullable<AnalysisModel['loadCases']>[number],
  declaredType: string | undefined,
  nodeIds: ReadonlySet<number>,
  dofs: number,
  add: AddIssue,
): void {
  const raw: unknown = loadCase.timeSeries
  if (raw === undefined) return
  const isTimeHistory = declaredType === 'time-history'
  if (!isTimeHistory) {
    add(
      'loadcase-timeseries-ignored',
      `工况「${loadCase.name}」给了 timeSeries，但分析类型是 ` +
        `${declaredType ?? 'linear（缺省）'}：时间序列荷载只在 time-history 分析中施加，` +
        '本次求解不会用到它。若要做时程分析，请把分析类型改成 time-history。',
      loadCase.name,
      'warning',
    )
    return
  }
  if (!Array.isArray(raw)) {
    add(
      'loadcase-timeseries-invalid',
      `工况「${loadCase.name}」的 timeSeries 必须是数组（实际 ${describeValue(raw)}）：` +
        '每一项是 { node, dof, kind: "const" | "linear" | "trig", a, b?, c? }。',
      loadCase.name,
    )
    return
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

  raw.forEach((entry, index) => {
    checkTimeSeriesEntry(entry, index, loadCase.name, nodeIds, dofs, add)
  })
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
        '每项应为 { node, dof, kind, a, b?, c? }。',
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
        'linear（a + b·t）、trig（a·sin(2πt/b + c)）。',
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
 * 几何非线性静力下**载荷工况**的能力边界：自重与单元均布荷载。
 *
 * 内核的非线性路径（`solveNonlinear`）没有重力项、共旋单元的 `addFrame3DCorotational`
 * 对非零 udl 直接报 `NOT_IMPLEMENTED`。两条都必须在这里拦下：
 *
 *  - `gravity ≠ 0` → **error**：自重会被**静默丢掉**（结果看起来完整、实际少了
 *    这部分荷载），而自重往往是非线性分析的主要荷载。折算成等效结点力是
 *    工程上可解释的做法，但必须由调用方显式完成，不能让适配层假装做了；
 *  - `elementLoads` 非空 → **error**：共旋单元没有分布荷载入口。派生层在
 *    nonlinear-static 下不会产出 `elementLoads`，所以走到这里说明 IR 是手写/外部
 *    拼装的；静默忽略会让"施加了均布荷载"与"没施加"结果一样。
 *
 * 空数组不算：`elementLoads: []` 是"声明了这个字段但没有荷载"，
 * 与"没有该字段"语义相同，不拦。
 */
function checkNonlinearLoadCase(
  loadCase: NonNullable<AnalysisModel['loadCases']>[number],
  declaredType: string | undefined,
  add: AddIssue,
): void {
  if (declaredType !== 'nonlinear-static') return
  const gravity = loadCase.gravity ?? 0
  if (gravity !== 0) {
    add(
      'loadcase-gravity-in-nonlinear',
      `工况「${loadCase.name}」在几何非线性静力分析中带 gravity=${gravity}：` +
        '内核的非线性求解（solveNonlinear）没有重力项，共旋单元也不接受 density，' +
        '自重会被**静默丢弃**（结果看起来完整、实际少了这部分荷载）。' +
        '请把自重折算成等效结点力（用 addLoad 的集中力写入工况的 forces），' +
        '或把 gravity 置 0 后重算。',
      loadCase.name,
    )
  }
  if ((loadCase.elementLoads?.length ?? 0) > 0) {
    add(
      'loadcase-element-loads-in-nonlinear',
      `工况「${loadCase.name}」给了单元均布荷载 elementLoads，但几何非线性静力只支持结点集中荷载：` +
        '内核的共旋单元（addFrame3DCorotational）对非零 udl 直接报 NOT_IMPLEMENTED，' +
        '非线性求解也没有 udl 的等效节点荷载入口。这些均布荷载会被**忽略**（不会报错）。' +
        '请把均布荷载折算成等效结点力（两端剪力 + 端弯矩）写入 forces，或改用 linear 分析。',
      loadCase.name,
    )
  }
}

/**
 * 几何非线性静力下**端部释放**的能力边界。
 *
 * 内核共旋单元没有做静力凝聚，`addFrame3DCorotational` 收到 `hinge1/hinge2 = true`
 * 时直接报 `NOT_IMPLEMENTED`。所以任何非空的端部释放都必须在这里拦下，
 * 并给出可执行的改法（拆结点），而不是等求解器在中途抛一个内核错误。
 */
function checkNonlinearReleases(
  elements: readonly AnalysisElement[],
  add: AddIssue,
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
        `单元 ${element.id} 的 ${end} 端有端部释放 [${released.join(', ')}]，但几何非线性静力` +
          '走的是共旋单元，内核共旋单元不支持端部释放（hinge1/hinge2 会报 NOT_IMPLEMENTED）。' +
          '请在铰接处**拆成两个结点**（各自建模后用同一坐标的结点相连），' +
          '或改用 linear 分析；不会静默按刚接计算——那会多出本不存在的弯矩。',
        element.id,
      )
    }
  }
}

/** 把未知值写成可读文本：`JSON.stringify` 对循环引用/大整数可能抛，必须兜住。 */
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
 * 逐分量检查单元均布荷载。
 *
 * 分量个数已由单元类型的 `loadComponents` 检查；这里检查**语义**：
 * 必须是有限数，且非零分量必须落在该类型**自己声明**的支持范围内。
 * 校验器不认识任何具体单元类型——支持范围来自
 * {@link ElementTypeSpec.supportedLoadComponents}（**必须显式声明**）。
 *
 * 0 不作限制——它表示「该分量不施加」，是被完整表达的，不是被忽略的荷载。
 * 只有**非零**的未声明分量才是静默错误的风险点。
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
  load.components.forEach((value, index) => {
    if (!Number.isFinite(value)) {
      add(
        'element-load-component-invalid',
        `工况 ${caseName} 的单元 ${load.element} 均布荷载第 ${index} 个分量不是有限数（${value}）`,
        load.element,
      )
      return
    }
    if (value === 0 || supported.includes(index)) return
    add(
      'element-load-component-unsupported',
      unsupportedComponentMessage(load, spec, index, caseName),
      load.element,
    )
  })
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
  return (
    `工况 ${caseName} 的单元 ${load.element}（${spec.id}）荷载分量下标 ${index} 非零，` +
    `但该单元类型${declared}（分量含义见 model.ts 的 ElementLoad.components：` +
    `分布力 N/m、分布力矩 N·m/m）。` +
    `请把该分量置 0（表示不施加），或改用结点集中荷载（forces）。`
  )
}
