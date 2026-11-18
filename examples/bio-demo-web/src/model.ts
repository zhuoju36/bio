import type { AnalysisModel, AnalysisNode } from '@zhuoju36/bio-struct-analysis'
import { StructModelStore } from '@zhuoju36/bio-struct-model'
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
  /** 构件定义（可被截面覆写）。 */
  build(sections?: Readonly<Record<string, string>>): StructModel
  /** 由派生结果补上约束与荷载。 */
  boundaryConditions(nodes: readonly AnalysisNode[]): {
    restraints: AnalysisModel['restraints']
    loadCases: AnalysisModel['loadCases']
    combinations: AnalysisModel['combinations']
  }
}

const COMMON = { material: 'C30', props: { E: 3.0e10 } } as const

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
    const section = (id: number, fallback: string): string => sections[String(id)] ?? fallback
    const members: StructMember[] = [
      {
        id: 1,
        kind: 'column',
        name: 'C1',
        section: section(1, '400x400'),
        ...COMMON,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'beam',
        name: 'B1',
        section: section(2, '300x600'),
        ...COMMON,
        points: [
          [0, 0, 4],
          [3, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'beam',
        name: 'B2',
        section: section(3, '300x600'),
        ...COMMON,
        points: [
          [3, 0, 4],
          [6, 0, 4],
        ],
      },
      {
        id: 4,
        kind: 'column',
        name: 'C2',
        section: section(4, '400x400'),
        ...COMMON,
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
    ]
    return { name: '门式刚架', members }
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
    const members: StructMember[] = [
      {
        id: 1,
        kind: 'beam',
        name: 'B1',
        section: sections['1'] ?? '300x600',
        ...COMMON,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ]
    return { name: '悬臂梁', members }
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
