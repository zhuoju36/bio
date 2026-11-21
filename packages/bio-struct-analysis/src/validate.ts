import { ANALYSIS_TYPES } from './document.ts'
import type { AnalysisModel, ElementLoad, RotationDof } from './model.ts'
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
 * `ANALYSIS_TYPES` 是文档层能表达的集合（P-Delta / 反应谱 / 时程 / pushover
 * 在数据清单里已登记，但内核与派生都还没接）。IR 校验必须把"能表达"与"能算"
 * 分开：未实现的类型在这里**显式报错**，绝不降级成静力。
 */
export const IMPLEMENTED_ANALYSIS_TYPES = ['linear', 'modal', 'buckling'] as const

/** 合法的端部释放自由度。 */
const ROTATION_DOF_ORDER: readonly RotationDof[] = ['rx', 'ry', 'rz']

/** 释放自由度在 `[u, v, w, rx, ry, rz]` 中的下标。 */
const ROTATION_DOF_INDEX: Readonly<Record<RotationDof, number>> = { rx: 3, ry: 4, rz: 5 }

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
 * 时程 / pushover）都是 `error`——宁可算不了，也不把模态请求静默降级成静力。
 * 给非模态 / 屈曲类型配 `numModes` 是无意义的配置，只报 `warning`（不阻断）。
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
      const released = element.releases?.[end]
      if (released === undefined) continue
      const seen = new Set<RotationDof>()
      for (const dof of released) {
        if (!ROTATION_DOF_ORDER.includes(dof)) {
          add(
            'element-release-invalid',
            `单元 ${element.id} 的 ${end} 端释放了未知转动自由度 ${JSON.stringify(dof)}；` +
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
 * {@link AnalysisType}：未实现的类型（p-delta / 反应谱 / 时程 / pushover）
 * 已经报过错，但后面判断"模态数是否有意义"时还需要知道用户声明的是哪一个，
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
    add(
      'analysis-type-unimplemented',
      `分析类型 ${raw} 当前求解器与派生都未实现：本版只支持 linear（线性静力）、` +
        'modal（模态）、buckling（屈曲）。请把分析类型改为这三者之一；' +
        '不会按线性静力"凑合算"——那会把答非所问的结果当成有效结果。',
      'analysisType',
    )
  }
  return raw
}

/**
 * 校验 `analysisOptions`。
 *
 * 两条不同的结论：
 *  - `numModes` 本身不合法（0 / 负数 / 小数 / NaN / 非数字）→ **error**：
 *    求解器无法提取负阶模态，继续只会以更难懂的方式失败；
 *  - 类型不是 modal / buckling 却给了 `numModes` → **warning**：输入能算，
 *    但这个参数没有任何作用，多半是分析类型配错了。
 */
function checkAnalysisOptions(raw: unknown, declaredType: string | undefined, add: AddIssue): void {
  if (raw === undefined || raw === null) return
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    add(
      'analysis-options-invalid',
      `analysisOptions 必须是对象（实际 ${describeValue(raw)}）；目前只支持 { numModes?: number }。`,
      'analysisOptions',
    )
    return
  }
  const record = raw as Readonly<Record<string, unknown>>
  const numModes = record['numModes']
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
