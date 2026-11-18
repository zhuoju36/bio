import type { AnalysisModel } from './model.ts'
import type { ElementTypeRegistry } from './element-types.ts'

/** 一条校验问题。 */
export interface ValidationIssue {
  /** 稳定的机器可读错误码。 */
  readonly code: string
  readonly message: string
  /** 相关对象：结点/单元/工况 id。 */
  readonly subject?: string | number
}

/** 校验报告。 */
export interface ValidationReport {
  readonly ok: boolean
  readonly issues: readonly ValidationIssue[]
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
 * @param model 待校验模型
 * @param types 单元类型注册表；不提供时跳过与单元类型相关的检查
 */
export function validateAnalysisModel(
  model: AnalysisModel,
  types?: ElementTypeRegistry,
): ValidationReport {
  const issues: ValidationIssue[] = []
  const add = (code: string, message: string, subject?: string | number): void => {
    issues.push(subject === undefined ? { code, message } : { code, message, subject })
  }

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

  return { ok: issues.length === 0, issues }
}
