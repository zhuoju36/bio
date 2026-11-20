import {
  FRAME3D_LOAD_COMPONENTS,
  FRAME3D_SUPPORTED_LOAD_COMPONENTS,
} from './model.ts'
import type { AnalysisModel, ElementLoad, RotationDof } from './model.ts'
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

/** 合法的端部释放自由度。 */
const ROTATION_DOF_ORDER: readonly RotationDof[] = ['rx', 'ry', 'rz']

/** 释放自由度在 `[u, v, w, rx, ry, rz]` 中的下标。 */
const ROTATION_DOF_INDEX: Readonly<Record<RotationDof, number>> = { rx: 3, ry: 4, rz: 5 }

/**
 * 单元类型 → 首版**实际接通**的均布荷载分量下标。
 *
 * 表里没有的单元类型不检查分量语义（只能检查分量个数，
 * 由 {@link ElementTypeSpec.loadComponents} 给出）——IR 不认识它的局部轴。
 * 表里有却填了不支持的分量时必须显式失败：静默忽略一个非零荷载，
 * 比算不出来更危险。
 */
const SUPPORTED_LOAD_COMPONENTS: Readonly<Record<string, readonly number[]>> = {
  frame3d: FRAME3D_SUPPORTED_LOAD_COMPONENTS,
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
      // 长度不对时分量语义无从谈起；长度对才逐个检查「有限数 + 已接通」。
      if (spec && element && elementLoad.components.length === spec.loadComponents) {
        checkElementLoadComponents(elementLoad, element.type, loadCase.name, add)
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

/**
 * 逐分量检查单元均布荷载。
 *
 * 分量个数已由单元类型的 `loadComponents` 检查；这里检查**语义**：
 * 必须是有限数，且非零分量必须落在该类型已接通的范围内。
 *
 * 0 不作限制——它表示「该分量不施加」，是被完整表达的，不是被忽略的荷载。
 * 只有**非零**的不支持分量才是静默错误的风险点。
 */
function checkElementLoadComponents(
  load: ElementLoad,
  elementType: string,
  caseName: string,
  add: (code: string, message: string, subject?: string | number) => void,
): void {
  const supported = SUPPORTED_LOAD_COMPONENTS[elementType]
  load.components.forEach((value, index) => {
    if (!Number.isFinite(value)) {
      add(
        'element-load-component-invalid',
        `工况 ${caseName} 的单元 ${load.element} 均布荷载第 ${index} 个分量不是有限数（${value}）`,
        load.element,
      )
      return
    }
    if (value === 0 || supported === undefined || supported.includes(index)) return
    add(
      'element-load-component-unsupported',
      unsupportedComponentMessage(elementType, index, load.element, caseName),
      load.element,
    )
  })
}

/** 不支持的分量：说清「支持什么、为什么不行、怎么改」。 */
function unsupportedComponentMessage(
  elementType: string,
  index: number,
  elementId: number,
  caseName: string,
): string {
  const name = elementType === 'frame3d' ? FRAME3D_LOAD_COMPONENTS[index] : undefined
  const label = name === undefined ? `下标 ${index}` : `${name}（下标 ${index}）`
  const reason =
    name === 'qx'
      ? 'qx 是轴向均布力，首版只接通了局部 y/z 两个横向分量。'
      : name === undefined
        ? ''
        : `${name} 是分布力矩，首版的等效节点荷载只实现了横向均布力。`
  return (
    `工况 ${caseName} 的单元 ${elementId} 荷载分量 ${label} 暂不支持：` +
    `${elementType} 目前只支持 ${supportedComponentNames(elementType)}` +
    `（局部横向均布力，单位 N/m，分量下标 1、2）。` +
    `${reason}请把该分量置 0（表示不施加），或改用结点集中荷载（forces）；` +
    `分量约定见 model.ts 的 ElementLoad.components。`
  )
}

/** 已接通分量的可读名称（用于错误信息）。 */
function supportedComponentNames(elementType: string): string {
  const supported = SUPPORTED_LOAD_COMPONENTS[elementType] ?? []
  if (elementType === 'frame3d') {
    return supported
      .map((index) => FRAME3D_LOAD_COMPONENTS[index])
      .filter((name) => name !== undefined)
      .join('、')
  }
  return supported.map((index) => `下标 ${index}`).join('、')
}
