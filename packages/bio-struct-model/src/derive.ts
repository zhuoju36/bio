import type { AnalysisElement, AnalysisModel, AnalysisNode } from '@zhuoju36/bio-struct-analysis'

import { parseSection } from './section.ts'
import type { MemberKind, StructMember, StructModel } from './model.ts'

/**
 * 派生规则：工程模型 → 分析模型 IR 的映射。
 *
 * 派生**不是**机械映射，而是工程判断：
 * 一根深梁该用 frame 还是 shell、结点该合并还是分开、
 * 网格怎么划——这些都有多种合理选择，平台不替工程师默认一种。
 *
 * 因此规则：
 *  - **可替换**（换一套规则就换一种离散化策略）；
 *  - **带指纹**（`fingerprint`），规则变了结果就过期，写进 provenance；
 *  - **不成立时显式失败**（不静默降级到别的单元类型）。
 */
export interface DerivationRules {
  /** 构件种类 → 分析单元类型。 */
  readonly elementTypeFor: (member: StructMember) => string
  /** 单元属性构造（截面尺寸、材料等）。 */
  readonly propsFor: (member: StructMember) => Readonly<Record<string, unknown>>
  /**
   * 材料属性查询：由材料身份给出弹性模量等。
   *
   * 未提供时，弹性模量从构件自身的 `props.E` 读取。
   * 两者都没有则**显式失败**——绝不猜一个值。
   */
  readonly materialProps?: (material: string) => Readonly<Record<string, unknown>>
  /** 结点合并容差（米）：坐标相差在容差内的点视为同一结点。 */
  readonly nodeTolerance: number
  /** 规则指纹。 */
  readonly fingerprint: string
}

/** 分析模型结点自由度：frame3d 为 3 平动 + 3 转动。 */
const FRAME3D_DOFS = 6

/**
 * 默认派生规则。
 *
 * ⚠️ **只支持梁与柱**（→ `frame3d`）。
 * 板与墙需要壳单元，而 femrs 明确不做壳单元（见其 ROADMAP 的 Non-Goals）。
 * 因此遇到板/墙会**显式失败**，而不是悄悄按杆件算——
 * 后者会给出看起来正常、实际完全错误的内力。
 */
export const DEFAULT_RULES: DerivationRules = {
  elementTypeFor: (member) => {
    switch (member.kind) {
      case 'beam':
      case 'column':
        return 'frame3d'
      default:
        throw new Error(
          `默认派生规则不支持构件类型 ${member.kind}（构件 ${member.id}）：` +
            `板与墙需要壳单元，当前求解器内核不提供。请自定义 DerivationRules 或换求解器。`,
        )
    }
  },
  propsFor: (member) => {
    const props: Record<string, unknown> = {}
    if (member.section !== undefined) {
      // 截面记号原样保留（人读），尺寸另存——惯性矩由求解器适配层
      // 按其局部轴约定换算，见 section.ts 的说明
      props['section'] = member.section
      const dimensions = parseSection(member.section)
      props['b'] = dimensions.b
      props['h'] = dimensions.h
    }
    if (member.material !== undefined) props['material'] = member.material
    // 截面方向（相对模型坐标系）：宽沿 u、高沿 v。
    // 局部轴是求解器相关的，所以这里给的是**全局方向**，
    // 由求解器适配层投影到它自己的局部轴上。
    const frame = defaultSectionFrame(member)
    props['bDir'] = frame.u
    props['hDir'] = frame.v
    return props
  },
  nodeTolerance: 1e-6,
  fingerprint: 'default/v1',
}

/** 派生结果。 */
export interface DerivationResult {
  readonly model: AnalysisModel
  /** 构件 id → 分析单元 id。 */
  readonly memberToElement: ReadonlyMap<number, number>
  /** 构件 id → 其端点对应的分析结点 id。 */
  readonly memberToNodes: ReadonlyMap<number, readonly number[]>
  /** 本次使用的规则指纹。 */
  readonly fingerprint: string
}

/** 截面主轴方向（模型坐标系下的单位向量）。 */
export interface SectionFrame {
  /** 宽 b 方向 */
  readonly u: readonly [number, number, number]
  /** 高 h 方向 */
  readonly v: readonly [number, number, number]
}

/**
 * 默认截面方向。
 *
 * - **水平杆件**：宽沿水平横向（全局 z × 杆轴），高沿全局 z（竖直）；
 * - **竖向杆件**：宽沿全局 x，高沿全局 y。
 *
 * 这只是**默认约定**——真实工程里截面的摆放由设计者定，
 * 需要时用自定义 `DerivationRules.propsFor` 覆盖。
 */
export function defaultSectionFrame(member: StructMember): SectionFrame {
  const p1 = member.points[0]!
  const p2 = member.points[1]!
  const axis: [number, number, number] = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]]
  const length = Math.hypot(axis[0], axis[1], axis[2])
  if (length <= 0) {
    throw new Error(`构件 ${member.id} 的两个控制点重合，无法确定截面方向`)
  }
  const ex: [number, number, number] = [axis[0] / length, axis[1] / length, axis[2] / length]

  const horizontal = Math.hypot(ex[0], ex[1]) > 1e-9
  if (horizontal) {
    // u = 全局 z × ex（水平横向），v = 全局 z（竖直）
    const u: [number, number, number] = [-ex[1], ex[0], 0]
    const ul = Math.hypot(u[0], u[1], u[2])
    return { u: [u[0] / ul, u[1] / ul, u[2] / ul], v: [0, 0, 1] }
  }
  // 竖杆：截面在水平面内
  return { u: [1, 0, 0], v: [0, 1, 0] }
}

/** 坐标量化，用于结点合并。 */
function quantize(value: number, tolerance: number): number {
  return Math.round(value / tolerance)
}

/**
 * 解析构件的弹性模量。
 *
 * 优先用规则的 `materialProps`（材料库），其次用构件自身的 `props.E`。
 * 都没有则**显式失败**——猜一个 E 会给出看起来正常、实际完全错误的位移。
 */
function resolveElasticModulus(member: StructMember, rules: DerivationRules): number {
  if (member.material !== undefined && rules.materialProps) {
    const value = rules.materialProps(member.material)['E']
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return value
    }
  }
  const fromMember = member.props?.['E']
  if (typeof fromMember === 'number' && Number.isFinite(fromMember) && fromMember > 0) {
    return fromMember
  }
  throw new Error(
    `构件 ${member.id} 缺少弹性模量 E：请提供 rules.materialProps 或构件的 props.E。` +
      `绝不猜一个值——猜错的 E 会给出看起来正常、实际完全错误的位移。`,
  )
}

/**
 * 由工程模型派生分析模型。
 *
 * 结点合并规则：**坐标在容差内的点视为同一结点**。
 * 这实现了"工程节点 → 计算结点"的一种常见映射：
 * 柱与梁在同一点相交时共用一个结点。
 *
 * > **已知限制**（[ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)）：
 * > 未处理节点区域的**偏心**——带偏心的梁柱节点需要多个结点 + 刚性约束，
 * > 当前一律按"同心、共结点"处理。需要时应扩展派生规则。
 */
export function deriveAnalysisModel(
  model: StructModel,
  rules: DerivationRules = DEFAULT_RULES,
): DerivationResult {
  const nodes: AnalysisNode[] = []
  const elements: AnalysisElement[] = []
  const memberToElement = new Map<number, number>()
  const memberToNodes = new Map<number, readonly number[]>()

  const nodeIndex = new Map<string, number>()
  const nodeOf = (point: readonly [number, number, number]): number => {
    const key = [
      quantize(point[0], rules.nodeTolerance),
      quantize(point[1], rules.nodeTolerance),
      quantize(point[2], rules.nodeTolerance),
    ].join(',')
    const existing = nodeIndex.get(key)
    if (existing !== undefined) return existing
    const id = nodes.length + 1
    nodeIndex.set(key, id)
    nodes.push({ id, coords: [point[0], point[1], point[2]] })
    return id
  }

  let elementId = 0
  for (const member of model.members) {
    if (member.points.length < 2) {
      throw new Error(
        `构件 ${member.id}（${member.kind}）至少需要两个控制点，实际 ${member.points.length}`,
      )
    }
    const type = rules.elementTypeFor(member)
    const nodeIds = member.points.map(nodeOf)
    const props: Record<string, unknown> = { ...rules.propsFor(member) }
    props['E'] = resolveElasticModulus(member, rules)

    elementId += 1
    elements.push({
      id: elementId,
      type,
      nodes: nodeIds,
      ...(member.material !== undefined ? { material: member.material } : {}),
      props,
    })
    memberToElement.set(member.id, elementId)
    memberToNodes.set(member.id, nodeIds)
  }

  const analysis: AnalysisModel = {
    dofs: FRAME3D_DOFS,
    nodes,
    elements,
  }

  return { model: analysis, memberToElement, memberToNodes, fingerprint: rules.fingerprint }
}

/** 构件种类是否被默认规则支持。 */
export function isSupportedByDefaultRules(kind: MemberKind): boolean {
  return kind === 'beam' || kind === 'column'
}
