/**
 * femrs WASM 模块的**结构化类型**。
 *
 * 只声明适配层真正用到的那部分方法，
 * 这样适配层不依赖 femrs 的具体包形态（nodejs / web / bundler 目标产物不同），
 * 也便于用替身做单元测试。
 *
 * 实际签名以 `femrs/crates/fem-wasm/src/lib.rs` 为准。
 */

/** 静力分析结果。 */
export interface FemrsStaticResult {
  readonly displacements: Float64Array
  readonly reactions: Float64Array
  readonly mass: Float64Array
  readonly nDofs: number
  readonly nSystemDofs: number
}

/** femrs 的模型对象。 */
export interface FemrsModel {
  addNode(id: number, x: number, y: number, z: number): void
  addTruss(id: number, n1: number, n2: number, e: number, a: number): void
  /**
   * 添加空间刚架单元（2 结点，每结点 6 自由度）。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs:280-320` 的 `add_frame3d` 为准：
   *
   *  - `hinge1` / `hinge2`：i / j 端是否**球铰**。内核只有
   *    `Releases3D::hinge()` 一种端部释放形式，它释放 `ry` 与 `rz`
   *    （绕局部 y / z 的弯曲转动），轴力与扭转仍传递
   *    （`femrs/crates/fem-core/src/element/frame3d.rs:41-49`）。
   *    没有"只释放 ry / 只释放 rz / 释放 rx"的开关。
   *  - `udlY` / `udlZ`：沿**局部 y / z** 方向的横向均布荷载，单位 **N/m**，
   *    正号沿局部轴正向。等效节点荷载见
   *    `femrs/crates/fem-core/src/element/frame3d.rs:297-314`。
   *  - `density`：材料密度（kg/m³），只在 `solveStaticWithGravity` 中产生自重。
   */
  addFrame3D(
    id: number,
    n1: number,
    n2: number,
    e: number,
    a: number,
    iy: number,
    iz: number,
    j: number,
    hinge1?: boolean,
    hinge2?: boolean,
    udlY?: number,
    udlZ?: number,
    density?: number,
  ): void
  fixNode(node: number, comps: number[]): void
  addLoad(node: number, comp: number, value: number): void
  solveStatic(): FemrsStaticResult
  solveStaticWithGravity(gravity: number): FemrsStaticResult
}

/** femrs 的 WASM 模块。 */
export interface FemrsModule {
  readonly FemModel: new (ndf: number) => FemrsModel
  version(): string
}
