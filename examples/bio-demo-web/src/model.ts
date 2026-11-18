import type { AnalysisModel, AnalysisNode } from '@zhuoju36/bio-struct-analysis'
import { StructModelStore } from '@zhuoju36/bio-struct-model'
import type { StructMember, StructModel } from '@zhuoju36/bio-struct-model'

/**
 * 演示用门式刚架。
 *
 * ```
 *   (0,4)─────B1─────(3,4)─────B2─────(6,4)      ← 梁（300×600）
 *     │                                   │
 *     C1                                  C2        ← 柱（400×400）
 *     │                                   │
 *   (0,0)                               (6,0)       ← 底部固定
 * ```
 *
 * ⚠️ 坐标约定：**x 水平、y 竖向、z 出平面**（与 `identity-and-spatial.md` 的右手系一致）。
 * 因此竖向荷载作用在自由度 **1**（y 平动），水平风荷载作用在自由度 **0**（x 平动）。
 *
 * 梁被拆成两段，是为了在跨中产生结点——这样竖向荷载才能让梁**受弯**，
 * 而不是直接传到柱顶（那样梁几乎不变形，演示看不出东西）。
 */
export interface DemoFrameOptions {
  /** 按构件 id 覆写截面，用于演示"改截面 → 重新派生 → 重新求解"。 */
  readonly sections?: Readonly<Record<string, string>>
}

export const DEMO_SECTION = {
  column: '400x400',
  beam: '300x600',
} as const

/** 竖向恒载（N），作用于梁跨中。 */
export const DEAD_LOAD = -60_000
/** 水平风载（N），作用于顶部左侧结点。 */
export const WIND_LOAD = 30_000

export function portalFrame(options: DemoFrameOptions = {}): StructModel {
  const sections = options.sections ?? {}
  const section = (id: number, fallback: string): string => sections[String(id)] ?? fallback
  const common = { material: 'C30', props: { E: 3.0e10 } } as const

  const members: StructMember[] = [
    {
      id: 1,
      kind: 'column',
      name: 'C1',
      section: section(1, DEMO_SECTION.column),
      ...common,
      points: [
        [0, 0, 0],
        [0, 4, 0],
      ],
    },
    {
      id: 2,
      kind: 'beam',
      name: 'B1',
      section: section(2, DEMO_SECTION.beam),
      ...common,
      points: [
        [0, 4, 0],
        [3, 4, 0],
      ],
    },
    {
      id: 3,
      kind: 'beam',
      name: 'B2',
      section: section(3, DEMO_SECTION.beam),
      ...common,
      points: [
        [3, 4, 0],
        [6, 4, 0],
      ],
    },
    {
      id: 4,
      kind: 'column',
      name: 'C2',
      section: section(4, DEMO_SECTION.column),
      ...common,
      points: [
        [6, 0, 0],
        [6, 4, 0],
      ],
    },
  ]

  return { name: '门式刚架', members }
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

/** 派生并补上约束与荷载，得到可直接求解的分析模型。 */
export function buildAnalysisModel(options: DemoFrameOptions = {}): {
  analysis: AnalysisModel
  store: StructModelStore
  derived: ReturnType<StructModelStore['derive']>
} {
  const store = new StructModelStore(portalFrame(options))
  const derived = store.derive()
  const nodes = derived.model.nodes

  const baseLeft = nodeAt(nodes, [0, 0, 0])
  const baseRight = nodeAt(nodes, [6, 0, 0])
  const topLeft = nodeAt(nodes, [0, 4, 0])
  const midSpan = nodeAt(nodes, [3, 4, 0])

  const analysis: AnalysisModel = {
    ...derived.model,
    restraints: [
      { node: baseLeft, fixed: 0b111111 },
      { node: baseRight, fixed: 0b111111 },
    ],
    loadCases: [
      // 竖向：自由度 1（y 平动）
      { name: '恒载', forces: [{ node: midSpan, dof: 1, value: DEAD_LOAD }] },
      // 水平：自由度 0（x 平动）
      { name: '风载', forces: [{ node: topLeft, dof: 0, value: WIND_LOAD }] },
    ],
    combinations: [{ name: '基本组合', factors: { 恒载: 1.2, 风载: 1.4 } }],
  }

  return { analysis, store, derived }
}

/** 演示工况名，供前端下拉框使用。 */
export const DEMO_CASE_NAMES = ['恒载', '风载', '基本组合'] as const
