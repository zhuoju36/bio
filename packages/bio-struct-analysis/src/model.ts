/**
 * 分析模型 IR —— 结构域的求解语义契约。
 *
 * ⚠️ **这里只有求解器认识的东西。**
 * 按 [ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)，
 * 梁、墙、柱、洞口、轴网、层**不得**出现在本文件中——
 * 它们属于**工程模型**（L2 专业模型），通过派生规则映射到这里的单元类型。
 *
 * 术语依 [terminology](../../../docs/terminology.md)：
 * 结点 `node`、单元 `element`、约束 `constraint`、荷载工况 `load case`。
 */

/**
 * 分析结点。
 *
 * 结点是**求解点**，携带坐标与自由度；它不是工程上的"节点"
 * （构件交汇的物理区域，那是 `joint`）。
 */
export interface AnalysisNode {
  /** 结点编号，模型内唯一。 */
  readonly id: number
  /** 坐标（米）。二维模型用 z = 0。 */
  readonly coords: readonly [number, number, number]
}

/**
 * 分析单元。
 *
 * 一个单元是**离散化的选择**，不是物理构件。
 * 一根深梁可能被派生为 1 个 `frame3d`、若干 `shell4`，或 `solid8`——
 * 那是建模规则的决定，不是单元类型的属性。
 */
export interface AnalysisElement {
  /** 单元编号，模型内唯一。 */
  readonly id: number
  /**
   * 单元类型标识。
   *
   * 必须在**单元类型注册表**中已登记——否则模型不可解，
   * 校验会显式失败。
   */
  readonly type: string
  /**
   * 连接的结点编号。
   *
   * **顺序有意义**：决定局部坐标轴向与端部（第一结点为 i 端）。
   */
  readonly nodes: readonly number[]
  /** 材料标识，引用共享材料身份。 */
  readonly material?: string
  /** 单元属性（截面等），由单元类型自行解释。 */
  readonly props?: Readonly<Record<string, unknown>>
}

/** 自由度约束。 */
export interface Restraint {
  /** 约束作用的结点。 */
  readonly node: number
  /**
   * 固定自由度掩码。
   *
   * 第 `i` 位为 1 表示第 `i` 个自由度被固定。
   * 掩码必须落在模型自由度的位宽内，否则校验失败。
   */
  readonly fixed: number
  /** 弹簧刚度，按自由度给出；长度应与模型自由度一致。 */
  readonly springs?: readonly number[]
}

/** 结点集中力/力矩。 */
export interface LoadEntry {
  readonly node: number
  /** 作用的自由度序号，从 0 开始。 */
  readonly dof: number
  readonly value: number
}

/** 单元上的均布荷载。 */
export interface ElementLoad {
  readonly element: number
  /**
   * 局部坐标系下的分量。
   *
   * 个数由单元类型的 `loadComponents` 决定
   * （如 frame3d 为 6：3 力 + 3 力矩）。
   */
  readonly components: readonly number[]
}

/**
 * 荷载工况。
 *
 * 工况是**求解层面**的概念；取值依据（风荷载、雪荷载、地震作用）
 * 来自规范插件，不在本契约内。
 */
export interface LoadCase {
  readonly name: string
  /** 结点集中力/力矩。 */
  readonly forces?: readonly LoadEntry[]
  /** 单元均布荷载。 */
  readonly elementLoads?: readonly ElementLoad[]
  /**
   * 自重系数。
   *
   * `1.0` 表示按材料容重施加；`0` 表示不施加自重。
   */
  readonly gravity?: number
}

/**
 * 荷载组合。
 *
 * 组合规则（哪些工况参与、系数多少）来自规范；
 * 这里只表达"组合 = 工况的线性加权"。
 */
export interface LoadCombination {
  readonly name: string
  /** 工况名 → 系数。 */
  readonly factors: Readonly<Record<string, number>>
}

/**
 * 分析模型。
 *
 * 这是工程模型**派生**出来的求解输入，可随时重新生成。
 */
export interface AnalysisModel {
  /**
   * 每结点的自由度数（**全模型统一**）。
   *
   * 2 = 二维桁架；3 = 三维桁架/刚架（仅平动）；6 = 三维刚架（平动 + 转动）。
   *
   * > **已知限制**：全模型统一自由度，无法表达"同一模型里既有 3 自由度杆件
   * > 又有 6 自由度梁柱"的混合情形。这与 femrs 当前的 `ndf` 一致。
   * > 混合模型待后续扩展（届时需引入结点自由度映射）。
   */
  readonly dofs: number
  readonly nodes: readonly AnalysisNode[]
  readonly elements: readonly AnalysisElement[]
  readonly restraints?: readonly Restraint[]
  readonly loadCases?: readonly LoadCase[]
  readonly combinations?: readonly LoadCombination[]
}
