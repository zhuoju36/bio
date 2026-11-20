import { nodeKey } from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisElement,
  AnalysisModel,
  AnalysisNode,
  MaterialDef,
  SectionDef,
} from '@zhuoju36/bio-struct-analysis'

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
  /**
   * 单元属性构造（截面尺寸、方向等）。
   *
   * 截面与材料已由派生**解析成定义对象**再传进来：规则不需要、也拿不到
   * 构件上的字面量（ADR-0017 §六把字面量改成了引用）。
   */
  readonly propsFor: (
    member: StructMember,
    definitions: ResolvedDefinitions,
  ) => Readonly<Record<string, unknown>>
  /** 结点合并容差（米）：坐标相差在容差内的点视为同一结点。 */
  readonly nodeTolerance: number
  /** 规则指纹。 */
  readonly fingerprint: string
}

/** 派生解析出的定义；规则与属性构造都从它取值，而不是从构件上的原始字段猜。 */
export interface ResolvedDefinitions {
  readonly section: SectionDef
  readonly material: MaterialDef
}

/** 分析模型结点自由度：frame3d 为 3 平动 + 3 转动。 */
const FRAME3D_DOFS = 6

/** 普通对象守卫：外部文档的 `params` / `properties` 可能是 `null` 甚至标量。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 安全地写出未知值，供错误消息使用（不依赖可能抛错的 ToPrimitive）。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON。
  }
  return `<${typeof value}>`
}

/** 顶层集合守卫：`members: null` 这类输入要报"哪个字段坏了"，而不是原生 TypeError。 */
function requireCollection<T>(value: unknown, path: string): readonly T[] {
  if (!Array.isArray(value)) {
    throw new Error(
      `document-malformed: 文档字段 ${path} 必须是数组（实际 ${describeValue(value)}）；` +
        '无法派生，请先修正文档结构。',
    )
  }
  return value as readonly T[]
}

/**
 * 一个构件的控制点校验。
 *
 *  - 每点必须是 3 个有限数值：`NaN` 会一路污染刚度矩阵，必须在这里挡住；
 *  - 默认规则产出的 `frame3d` **恰好两个结点**：3/4 个控制点会被切成 3/4 结点，
 *    IR 校验发现不了，到求解器才拒绝——错误离原因太远。
 */
function assertPoints(member: StructMember, type: string): void {
  if (!Array.isArray(member.points)) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）的 points 必须是数组（实际 ${describeValue(member.points)}）；` +
        '请先修正控制点。',
    )
  }
  if (member.points.length < 2) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）至少需要两个控制点，实际 ${member.points.length}`,
    )
  }
  if (type === 'frame3d' && member.points.length !== 2) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）派生为 frame3d 需要恰好 2 个控制点，实际 ${member.points.length}；` +
        '多控制点请拆成多根构件，或改用能表达多结点的单元类型（自定义 DerivationRules.elementTypeFor）。',
    )
  }
  for (const [index, point] of member.points.entries()) {
    if (
      !Array.isArray(point) ||
      point.length !== 3 ||
      !point.every((component) => typeof component === 'number' && Number.isFinite(component))
    ) {
      throw new Error(
        `构件 ${member.id}（${member.kind}）的第 ${index + 1} 个控制点必须是 3 个有限数值（米），` +
          `实际 ${describeValue(point)}；NaN / Infinity 会污染整张刚度矩阵。`,
      )
    }
  }
}

/** 有限正数守卫（刚度/几何量都必须是正数）。 */
function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** 可操作的截面缺失说明：告诉用户缺的是哪一项、去哪里补。 */
function missingSectionSource(section: SectionDef): string {
  return (
    `截面 ${section.name}（id ${section.id}）既没有可用的 properties，也无法按形状给出尺寸：` +
    `properties 需要 A/Iu/Iv/J 齐全且 > 0；${section.shape === 'rect' ? '矩形' : `形状 ${section.shape}`}` +
    '按形状计算需要 params 里对应尺寸（米）为正数。请补其中一种，派生不做猜测。'
  )
}

/**
 * 截面属性 → 单元 props 的**唯一**解释路径。
 *
 * 两种来源互斥且优先级固定：
 *  1. `properties.A/Iu/Iv/J` —— 显式特性，**权威**；
 *  2. `shape === 'rect'` 的 `params.b/h` —— 尺寸，由求解器适配层自行换算惯性矩。
 *
 * 同时给出时以 `properties` 为准，且**不再输出 b/h**：否则适配层可能拿 b/h
 * 覆盖掉用户明确给出的特性，得到"看起来算对了、其实用了另一套截面"的结果。
 * 后果是 femrs 适配层会因缺少 b/h 显式拒绝这类截面——那比静默用错截面安全。
 */
function sectionProps(section: SectionDef): Readonly<Record<string, unknown>> {
  const properties = section.properties
  if (properties !== undefined) {
    if (!isRecord(properties)) {
      throw new Error(
        `截面 ${section.name}（id ${section.id}）的 properties 不是对象；` +
          '请按 `{ A, Iu, Iv, J }`（m²、m⁴）填写，派生不做猜测。',
      )
    }
    const required = ['A', 'Iu', 'Iv', 'J'] as const
    const missing = required.filter((key) => !isPositive(properties[key]))
    if (missing.length > 0) {
      throw new Error(
        `截面 ${section.name}（id ${section.id}）的 properties 中 ${missing.join(' / ')} ` +
          '缺失或不是正数：给出 properties 时 A/Iu/Iv/J 必须齐全且 > 0，否则刚度矩阵无据可依。',
      )
    }
    return {
      A: properties['A'],
      Iu: properties['Iu'],
      Iv: properties['Iv'],
      J: properties['J'],
    }
  }

  if (section.shape === 'rect') {
    const params = isRecord(section.params) ? section.params : {}
    const b = params['b']
    const h = params['h']
    if (isPositive(b) && isPositive(h)) return { b, h }
    throw new Error(
      `截面 ${section.name}（id ${section.id}）是矩形，但 params 缺少正的 b / h（米）；` +
        '请补上宽和高，或直接给出 properties（A/Iu/Iv/J）。派生绝不猜一个截面尺寸。',
    )
  }

  throw new Error(missingSectionSource(section))
}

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
  propsFor: (member, { section }) => {
    // 截面方向（相对模型坐标系）：宽沿 u、高沿 v。
    // 局部轴是求解器相关的，所以这里给的是**全局方向**，
    // 由求解器适配层投影到它自己的局部轴上。
    const frame = defaultSectionFrame(member)
    return {
      // 人读的截面名 + 引用 id，保留下来便于结果与计算书追溯。
      section: section.name,
      sectionId: section.id,
      ...sectionProps(section),
      bDir: frame.u,
      hDir: frame.v,
    }
  },
  nodeTolerance: 1e-6,
  // 契约变更：截面/材料从字面量改为定义引用，派生语义随之变化，指纹必须升级——
  // 否则旧缓存会被当成"同一套规则算出来的"。
  fingerprint: 'default/v2',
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

/**
 * 解析构件的截面定义。
 *
 * 缺 `sectionId`、引用悬空都**显式失败**：缺截面时用"默认截面"会让不同构件
 * 悄悄共用同一种刚度，而那正是 ADR-0017 §六要消灭的"字面量语义"。
 */
function resolveSection(
  member: StructMember,
  sections: readonly SectionDef[],
): SectionDef {
  if (member.sectionId === undefined) {
    throw new Error(
      `构件 ${member.id}（${member.kind}）没有 sectionId：派生需要截面属性（b/h 或 A/Iu/Iv/J）。` +
        '请先创建 SectionDef 并在构件上引用它；缺截面时不按"默认截面"静默处理。',
    )
  }
  const section = sections.find((candidate) => candidate.id === member.sectionId)
  if (section === undefined) {
    throw new Error(
      `构件 ${member.id} 引用了不存在的截面 ${member.sectionId}：文档里没有这个截面定义。` +
        '请补上定义，或把构件改引用到已有截面（批量改截面正是引用化的目的）。',
    )
  }
  return section
}

/**
 * 解析构件的材料定义与弹性模量。
 *
 * 缺 `materialId`、引用悬空、材料缺 E 都**显式失败**——猜一个 E 会给出
 * 看起来正常、实际完全错误的位移。
 */
function resolveMaterial(
  member: StructMember,
  materials: readonly MaterialDef[],
): { readonly material: MaterialDef; readonly E: number } {
  if (member.materialId === undefined) {
    throw new Error(
      `构件 ${member.id} 缺少 materialId：派生取不到弹性模量 E。` +
        '请先创建 MaterialDef 并在构件上引用它；绝不猜一个值——猜错的 E 会给出看起来正常、实际完全错误的位移。',
    )
  }
  const material = materials.find((candidate) => candidate.id === member.materialId)
  if (material === undefined) {
    throw new Error(
      `构件 ${member.id} 引用了不存在的材料 ${member.materialId}：文档里没有这个材料定义。` +
        '请补上材料定义或改引用，否则派生拿不到 E。',
    )
  }
  if (!isPositive(material.E)) {
    throw new Error(
      `材料 ${material.name}（id ${material.id}）缺少有效的弹性模量 E（Pa），实际 ${String(material.E)}：` +
        '没有 E 的材料无法参与刚度计算。请补上 E；绝不猜一个值。',
    )
  }
  return { material, E: material.E }
}

/**
 * 由工程模型派生分析模型。
 *
 * 结点合并规则：**坐标在容差内的点视为同一结点**。
 * 这实现了"工程节点 → 计算结点"的一种常见映射：
 * 柱与梁在同一点相交时共用一个结点。
 *
 * 坐标量化走契约包的 `nodeKey`，与文档校验器**同一个实现**——
 * 自己再写一份 `Math.round(value / tolerance)` 迟早会在边界上和校验器分裂成
 * "校验说同一结点、派生却合并成两个"。
 *
 * > **已知限制**（[ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)）：
 * > 未处理节点区域的**偏心**——带偏心的梁柱节点需要多个结点 + 刚性约束，
 * > 当前一律按"同心、共结点"处理。需要时应扩展派生规则。
 *
 * ⚠️ 本函数**只产出 `nodes` + `elements`**：约束、荷载、组合属于文档层到 IR 的
 * 另一半接线（T4b），不在这里顺手扩成"派生整个 IR"。
 */
export function deriveAnalysisModel(
  model: StructModel,
  rules: DerivationRules = DEFAULT_RULES,
): DerivationResult {
  const members = requireCollection<StructMember>(model.members, 'members')
  const sections =
    model.sections === undefined
      ? []
      : requireCollection<SectionDef>(model.sections, 'sections')
  const materials =
    model.materials === undefined
      ? []
      : requireCollection<MaterialDef>(model.materials, 'materials')

  const nodes: AnalysisNode[] = []
  const elements: AnalysisElement[] = []
  const memberToElement = new Map<number, number>()
  const memberToNodes = new Map<number, readonly number[]>()

  const nodeIndex = new Map<string, number>()
  const nodeOf = (point: readonly [number, number, number]): number => {
    const key = nodeKey(point, rules.nodeTolerance)
    const existing = nodeIndex.get(key)
    if (existing !== undefined) return existing
    const id = nodes.length + 1
    nodeIndex.set(key, id)
    nodes.push({ id, coords: [point[0], point[1], point[2]] })
    return id
  }

  let elementId = 0
  for (const member of members) {
    const type = rules.elementTypeFor(member)
    assertPoints(member, type)
    const section = resolveSection(member, sections)
    const { material, E } = resolveMaterial(member, materials)
    const nodeIds = member.points.map(nodeOf)
    const props: Record<string, unknown> = {
      ...rules.propsFor(member, { section, material }),
      E,
      // 保留材料名：IR 的 `element.material` 已是材料标识，但界面与计算书
      // 直接读 props 时也需要人读的名字（求解器不解释这个键）。
      material: material.name,
    }

    elementId += 1
    elements.push({
      id: elementId,
      type,
      nodes: nodeIds,
      material: material.name,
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
