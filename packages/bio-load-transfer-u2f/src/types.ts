/**
 * ADR-0098 §二.一 冻结的公开类型契约。
 *
 * 为什么所有类型都自定义在本包内而不从外部包 import：
 * U2F 导荷是纯几何 + 静力学运算，若依赖 `bio-struct-model` 或 IR 类型会形成
 * 「模型派生层 → 纯库 → 模型包」的循环依赖，也破坏零运行时依赖、独立复用的目标。
 */

export type U2fPoint3 = readonly [number, number, number]
export type U2fDof = 0 | 1 | 2 | 3 | 4 | 5

export interface U2fFaceLoadInput {
  /** 源面构件 id（仅溯源用；纯库不参与几何/力学运算）。 */
  readonly memberId: number
  /** 3 或 4 个角点全局坐标（m），允许非共面扭曲四边形。 */
  readonly points: readonly U2fPoint3[]
  /** 面荷载集度 N/m²（可正可负，力方向由 direction 承担）。 */
  readonly q: number
  /** 全局力方向向量（有限非零即可，纯库内部按 unit(direction) 归一化）。 */
  readonly direction: U2fPoint3
  /**
   * 长度必须等于 points.length：每个角点映射的承载目标节点编号（不透明 key）。
   * `null` 表示该角点无承载节点（孤儿角点），其份额移轴归并到最近承载角点，绝不丢弃。
   */
  readonly cornerTargets: readonly (number | null)[]
  /** 目标模型每节点自由度数：6（默认，含 dof 3..5 力偶）或 3（仅平动 dof 0..2）。 */
  readonly dofs?: number
}

export interface U2fEntry {
  readonly node: number
  readonly dof: U2fDof
  readonly value: number
}

export interface U2fFaceStats {
  /** 面积权重之和 Σ w_i（m²）：三角形为 A，四边形为两种对角线剖分面积和的算术平均 (A^(02)+A^(13))/2。 */
  readonly area: number
  /** 该面输出 entries 中平动分量 dof 0..2 的向量和（N），如实反映输出。 */
  readonly totalForce: U2fPoint3
  /** 发生移轴归并的孤儿角点（cornerTargets[i] === null）数。 */
  readonly orphanCornerCount: number
  /** 该面输出的非零荷载分量条数（= entries.length）。 */
  readonly condensedEntries: number
  /** 孤儿荷载最大移轴距离 max |p_i - p_j|（m），无孤儿时为 0。 */
  readonly maxShiftDistance: number
  /**
   * 非凸（凹）四边形警示（仅 true 时输出该字段）。
   * 双对角线平均权重在非退化简单面上恒非负；凹面几何形心定义较复杂，故显式标注提示调用方。
   */
  readonly nonConvexWarning?: boolean
}

export type U2fFaceResult =
  | { readonly ok: true; readonly entries: readonly U2fEntry[]; readonly stats: U2fFaceStats }
  | { readonly ok: false; readonly code: string; readonly message: string }

export interface U2fBatchResult {
  /** 跨面按 (node, dof) 合并累加后的全部非零有限荷载（node 升序、dof 升序）。 */
  readonly entries: readonly U2fEntry[]
  readonly summary: {
    readonly faceCount: number
    readonly okCount: number
    readonly errorCount: number
    /** 成功面的面积之和（m²）。 */
    readonly areaSum: number
    /** 合并后所有输出 entries 的平动向量总和（N）。 */
    readonly forceSum: U2fPoint3
    /** 含孤儿角点的成功面数（失败面不计入）。 */
    readonly orphanFaceCount: number
    /** 成功面的孤儿角点总数（失败面不计入）。 */
    readonly orphanCornerCount: number
    /** 成功面的最大移轴距离（m）。 */
    readonly maxShiftDistance: number
  }
  /** 按输入面顺序收集的失败面信息；单面失败不中断其余面计算。 */
  readonly errors: readonly { readonly memberId: number; readonly code: string; readonly message: string }[]
}
