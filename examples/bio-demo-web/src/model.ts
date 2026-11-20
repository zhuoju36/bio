import type {
  AnalysisModel,
  AnalysisNode,
  MaterialDef,
  SectionDef,
} from '@zhuoju36/bio-struct-analysis'
import { StructModelStore, parseSection } from '@zhuoju36/bio-struct-model'
import type { StructMember, StructModel } from '@zhuoju36/bio-struct-model'

/**
 * 演示工作区。
 *
 * 一个"工作区"就是一个可打开的项目。外壳左栏切换它，
 * 主屏与右侧的插件面板据此重新加载数据。
 *
 * 坐标约定**必须与平台一致**：**右手系，Z 轴向上**
 * （见 `docs/identity-and-spatial.md`）。因此：
 *
 *  - 竖向荷载作用在自由度 **2**（z 平动）；
 *  - 水平荷载作用在自由度 **0**（x 平动）；
 *  - 竖向构件（柱）沿 z 轴，水平构件（梁）在常数 z 的水平面内。
 *
 * ⚠️ 这条不是风格问题：`defaultSectionFrame` 按 Z-up 推导截面的宽高方向，
 * 用 Y-up 建模会把深梁的**强轴算成弱轴**，挠度正好差 4 倍，而且是静默错误。
 *
 * ## 截面/材料是定义引用（ADR-0017 §六）
 *
 * 工作区不再把 `'300x600'` 直接挂在构件上：每个工作区自带 `sections` / `materials`，
 * 构件通过 `sectionId` / `materialId` 引用。演示里的覆写仍然按"毫米记号"输入
 * （界面习惯），在 {@link assemble} 里一次性换算成米的 `SectionDef`。
 */

/** 工作区描述（给左栏用）。 */
export interface WorkspaceInfo {
  readonly id: string
  readonly name: string
  readonly description: string
}

/** 一个演示工作区的定义。 */
export interface DemoWorkspaceDefinition {
  readonly info: WorkspaceInfo
  /** 构件定义（可被截面覆写：成员 id → 毫米记号，如 `{ '1': '500x500' }`）。 */
  build(sections?: Readonly<Record<string, string>>): StructModel
  /** 由派生结果补上约束与荷载。 */
  boundaryConditions(nodes: readonly AnalysisNode[]): {
    // 这里必须用 NonNullable：`AnalysisModel` 的这几个字段是可选的，
    // 而演示工作区**总是**给出约束与荷载；保留可选性会让合并后的对象在
    // `exactOptionalPropertyTypes` 下不可赋值（或不必要地容忍 undefined）。
    restraints: NonNullable<AnalysisModel['restraints']>
    loadCases: NonNullable<AnalysisModel['loadCases']>
    combinations: NonNullable<AnalysisModel['combinations']>
  }
}

/** 材料定义固定 id：与构件 id（1–4）错开，文档用单一计数器发号。 */
const MATERIAL_ID = 5

/** 截面定义 id 从这里开始；每个工作区独立编号。 */
const FIRST_SECTION_ID = 6

/** 演示工作区的混凝土材料：只给物理属性（强度归规范验算插件）。 */
const CONCRETE_C30: MaterialDef = {
  id: MATERIAL_ID,
  name: 'C30',
  kind: 'concrete',
  E: 3.0e10,
}

/** 构件模板：截面用**毫米记号**（界面习惯），装配时换算成米的 SectionDef。 */
interface MemberSpec {
  readonly id: number
  readonly kind: 'beam' | 'column'
  readonly name: string
  /** 默认截面记号（毫米），可被 `build(sections)` 覆写。 */
  readonly section: string
  readonly points: readonly (readonly [number, number, number])[]
}

/** 截面记号 → 米制 `SectionDef`；换算只在装配处发生一次。 */
function sectionDefinition(id: number, notation: string): SectionDef {
  const { b, h } = parseSection(notation)
  return {
    id,
    name: `截面 ${notation.replace(/[xX×]/g, '×')}`,
    shape: 'rect',
    params: { b, h },
  }
}

/**
 * 把构件模板装配成带定义引用的 `StructModel`。
 *
 * 同一种截面记号在同一个工作区里只生成**一个** `SectionDef`——
 * 这正是引用化的意义：改一处定义，引用它的构件一起变。
 */
function assemble(
  name: string,
  specs: readonly MemberSpec[],
  overrides: Readonly<Record<string, string>>,
): StructModel {
  const sections: SectionDef[] = []
  const sectionIdByNotation = new Map<string, number>()
  const members: StructMember[] = []

  for (const spec of specs) {
    const notation = overrides[String(spec.id)] ?? spec.section
    let sectionId = sectionIdByNotation.get(notation)
    if (sectionId === undefined) {
      sectionId = FIRST_SECTION_ID + sections.length
      sectionIdByNotation.set(notation, sectionId)
      sections.push(sectionDefinition(sectionId, notation))
    }
    members.push({
      id: spec.id,
      kind: spec.kind,
      name: spec.name,
      sectionId,
      materialId: MATERIAL_ID,
      points: spec.points,
    })
  }

  return { name, members, sections, materials: [CONCRETE_C30] }
}

/** 在分析模型中按坐标找结点（容差内）。 */
function nodeAt(nodes: readonly AnalysisNode[], target: readonly [number, number, number]): number {
  const [x, y, z] = target
  const found = nodes.find(
    (node) =>
      Math.abs(node.coords[0] - x) < 1e-6 &&
      Math.abs(node.coords[1] - y) < 1e-6 &&
      Math.abs(node.coords[2] - z) < 1e-6,
  )
  if (!found) throw new Error(`模型中找不到坐标为 ${target.join(', ')} 的结点`)
  return found.id
}

/** 门式刚架：跨中受竖向荷载，顶部受水平风载。 */
const PORTAL_FRAME: DemoWorkspaceDefinition = {
  info: {
    id: 'portal-frame',
    name: '门式刚架',
    description: '6 m 跨、4 m 高；梁分两段以产生跨中结点',
  },
  build(sections = {}) {
    return assemble(
      '门式刚架',
      [
        {
          id: 1,
          kind: 'column',
          name: 'C1',
          section: '400x400',
          points: [
            [0, 0, 0],
            [0, 0, 4],
          ],
        },
        {
          id: 2,
          kind: 'beam',
          name: 'B1',
          section: '300x600',
          points: [
            [0, 0, 4],
            [3, 0, 4],
          ],
        },
        {
          id: 3,
          kind: 'beam',
          name: 'B2',
          section: '300x600',
          points: [
            [3, 0, 4],
            [6, 0, 4],
          ],
        },
        {
          id: 4,
          kind: 'column',
          name: 'C2',
          section: '400x400',
          points: [
            [6, 0, 0],
            [6, 0, 4],
          ],
        },
      ],
      sections,
    )
  },
  boundaryConditions(nodes) {
    return {
      restraints: [
        { node: nodeAt(nodes, [0, 0, 0]), fixed: 0b111111 },
        { node: nodeAt(nodes, [6, 0, 0]), fixed: 0b111111 },
      ],
      loadCases: [
        { name: '恒载', forces: [{ node: nodeAt(nodes, [3, 0, 4]), dof: 2, value: -60_000 }] },
        { name: '风载', forces: [{ node: nodeAt(nodes, [0, 0, 4]), dof: 0, value: 30_000 }] },
      ],
      combinations: [{ name: '基本组合', factors: { 恒载: 1.2, 风载: 1.4 } }],
    }
  },
}

/** 悬臂梁：一端固结，端部受竖向集中力。 */
const CANTILEVER: DemoWorkspaceDefinition = {
  info: {
    id: 'cantilever',
    name: '悬臂梁',
    description: '6 m 悬臂，端部 20 kN；解析解 δ = PL³/3EI',
  },
  build(sections = {}) {
    return assemble(
      '悬臂梁',
      [
        {
          id: 1,
          kind: 'beam',
          name: 'B1',
          section: '300x600',
          points: [
            [0, 0, 4],
            [6, 0, 4],
          ],
        },
      ],
      sections,
    )
  },
  boundaryConditions(nodes) {
    return {
      restraints: [{ node: nodeAt(nodes, [0, 0, 4]), fixed: 0b111111 }],
      loadCases: [
        { name: '端部荷载', forces: [{ node: nodeAt(nodes, [6, 0, 4]), dof: 2, value: -20_000 }] },
      ],
      combinations: [],
    }
  },
}

const DEFINITIONS: readonly DemoWorkspaceDefinition[] = [PORTAL_FRAME, CANTILEVER]

/** 全部工作区描述。 */
export function listWorkspaces(): readonly WorkspaceInfo[] {
  return DEFINITIONS.map((d) => d.info)
}

/** 派生并补上约束与荷载，得到可直接求解的分析模型。 */
export function buildAnalysisModel(
  workspaceId: string,
  sections: Readonly<Record<string, string>> = {},
): {
  analysis: AnalysisModel
  store: StructModelStore
  derived: ReturnType<StructModelStore['derive']>
  info: WorkspaceInfo
} {
  const definition = DEFINITIONS.find((d) => d.info.id === workspaceId)
  if (!definition) throw new Error(`未知工作区：${workspaceId}`)

  const store = new StructModelStore(definition.build(sections))
  const derived = store.derive()
  const extra = definition.boundaryConditions(derived.model.nodes)

  const analysis: AnalysisModel = {
    ...derived.model,
    restraints: extra.restraints,
    loadCases: extra.loadCases,
    combinations: extra.combinations,
  }

  return { analysis, store, derived, info: definition.info }
}
