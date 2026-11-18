/**
 * 结构**工程模型**——构件的物理描述。
 *
 * 这是 L2 专业模型的一小部分：只包含派生分析模型所需的最小语义。
 * 它与分析模型 IR 是**两个层次**（[ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)）：
 *
 *  - **工程模型**：梁、柱、板、墙……是物理构件，长期维护、能出图、能写计算书；
 *  - **分析模型 IR**：结点、单元、约束……是离散化产物，换求解器就重来。
 *
 * 本文件属于前者，**不出现**结点/单元等求解语义。
 *
 * 术语依 [terminology](../../../docs/terminology.md)：
 * 构件 `member`（梁 beam / 柱 column / 板 slab / 墙 wall）、节点 `joint`、结点 `node`。
 */

/** 构件种类。 */
export type MemberKind = 'beam' | 'column' | 'slab' | 'wall' | 'foundation'

/**
 * 一个结构构件。
 *
 * 这里只保留派生所需的最小信息；完整工程模型还会有节点区域、
 * 洞口、支座、施工信息等。
 */
export interface StructMember {
  /** 构件编号，模型内唯一。 */
  readonly id: number
  readonly kind: MemberKind
  readonly name?: string
  /**
   * 构件的控制点（米）。
   *
   * - 梁 / 柱：两个端点；
   * - 板 / 墙：目前按两个角点处理（只做线状离散）。
   */
  readonly points: readonly (readonly [number, number, number])[]
  /** 截面描述，如 `600x900`。 */
  readonly section?: string
  /** 材料标识，引用共享材料身份。 */
  readonly material?: string
  /** 所属楼层的空间索引 guid。 */
  readonly storey?: string
  /** 其它工程属性。 */
  readonly props?: Readonly<Record<string, unknown>>
}

/** 结构工程模型。 */
export interface StructModel {
  readonly name: string
  readonly members: readonly StructMember[]
}

/** 构件分析属性的键名（与 femrs 的 `addFrame2D` / `addFrame3D` 参数对应）。 */
export const SECTION_PROPS = {
  /** 弹性模量（Pa） */
  elasticModulus: 'E',
  /** 截面面积（m²） */
  area: 'A',
  /** 绕 z 轴惯性矩（m⁴） */
  inertiaY: 'Iy',
  /** 绕 y 轴惯性矩（m⁴） */
  inertiaZ: 'Iz',
  /** 扭转常数（m⁴） */
  torsion: 'J',
} as const
