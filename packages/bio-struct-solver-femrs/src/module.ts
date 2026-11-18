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
