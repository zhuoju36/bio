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
  /**
   * **逐单元局部端力**（按单元顺序拼接的 `Float64Array`，与 {@link elementIds} 一一对应）。
   *
   * 第 `i` 个单元的端力 = `elementForces.slice(offsets[i], offsets[i+1])`。
   * 符号约定抄自内核 rustdoc（`fem-core/src/analysis.rs` 的 `ElementForces`）：
   * 局部端力 = **节点作用在单元上的力**（`local = T · f_int`，`f_int = K·u − f_equiv`），
   * 单元作用在节点上的力取其相反数。frame3d 是 12 元组 `[u,v,w,rx,ry,rz]×2`，
   * 轴力 `N = −local[0] = +local[6]`（拉正），扭矩 `T = −local[3] = +local[9]`。
   *
   * **可选**：内核在导出端力之前构建的产物、以及单元测试里的替身模块都没有这个字段。
   * 三者（本字段、`elementForceOffsets`、`elementIds`）要么全有、要么全无。
   */
  readonly elementForces?: Float64Array
  /**
   * 端力偏移量（`Uint32Array`，长度 = 单元数 + 1，首元素恒为 0）。
   *
   * 第 `i` 个单元的端力区间为 `[offsets[i], offsets[i+1])`。
   * 与 {@link elementForces} 同时出现或同时缺省。
   */
  readonly elementForceOffsets?: Uint32Array
  /** 单元编号（`Uint32Array`，顺序与内核 `Model::elements` 一致）。与端力同时出现或同时缺省。 */
  readonly elementIds?: Uint32Array
}

/** 模态分析结果（`solveModal`；对应内核 `solve_modal_js`）。 */
export interface FemrsModalResult {
  /** 固有频率（Hz，升序）。 */
  readonly frequencies: Float64Array
  /** 特征值 `λ = ω²`（rad²/s²），与频率一一对应。 */
  readonly eigenvalues: Float64Array
  /** 振型：每个长度 = 总自由度数（被约束自由度为 0，质量归一化）。 */
  readonly modes: readonly Float64Array[]
  /** 子空间迭代次数。 */
  readonly iterations: number
  readonly converged: boolean
}

/** 线性特征值屈曲结果（`solveBuckling`；对应内核 `solve_buckling_js`）。 */
export interface FemrsBucklingResult {
  /** 屈曲因子（升序，只含正值）：临界荷载 = 因子 × 参考工况荷载。 */
  readonly factors: Float64Array
  /** 屈曲模态：每个长度 = 总自由度数。 */
  readonly modes: readonly Float64Array[]
  readonly iterations: number
  readonly converged: boolean
}

/** femrs 的模型对象。 */
export interface FemrsModel {
  addNode(id: number, x: number, y: number, z: number): void
  addTruss(id: number, n1: number, n2: number, e: number, a: number): void
  /**
   * 添加空间刚架单元（2 结点，每结点 6 自由度）。
   *
   * 语义以 `femrs/crates/fem-wasm/src/lib.rs` 的 `add_frame3d` 为准：
   *
   *  - **默认 Timoshenko（含剪切变形）**：剪切面积缺省 `A_s = κ·A`
   *    （矩形 κ = 5/6），剪切模量 `G = E/(2(1+ν))`；扭转刚度 `GJ/L` 用**同一个** G。
   *  - `hinge1` / `hinge2`：i / j 端是否**球铰**。内核只有
   *    `Releases3D::hinge()` 一种端部释放形式，它释放 `ry` 与 `rz`
   *    （绕局部 y / z 的弯曲转动），轴力与扭转仍传递
   *    （`femrs/crates/fem-core/src/element/frame3d.rs`）。
   *    没有"只释放 ry / 只释放 rz / 释放 rx"的开关。
   *  - `udlY` / `udlZ`：沿**局部 y / z** 方向的横向均布荷载，单位 **N/m**，
   *    正号沿局部轴正向。等效节点荷载见
   *    `femrs/crates/fem-core/src/element/frame3d.rs` 的 `local_equivalent_load`。
   *  - `density`：材料密度（kg/m³），只在 `solveStaticWithGravity` 中产生自重。
   *  - `nu`：泊松比。`undefined` → **0.3**（⚠️ 这只是 wasm 绑定层的兼容缺省；
   *    内核 `Frame3D::new` 要求 ν 必填，不再写死 0.3）。
   *  - `asY` / `asZ`：局部 y / z 向剪切面积（m²）。`undefined` → 内核按 `κ·A`。
   *    `asY` 用于**绕 z** 弯曲（横向剪力沿局部 y），`asZ` 用于**绕 y** 弯曲。
   *    传 `Number.POSITIVE_INFINITY` 让该方向退化为 Euler–Bernoulli。
   *
   * > 尾部参数是**向后兼容的追加**：只传前 13 个参数时行为与旧签名一致
   * > （只是内核现在默认 Timoshenko，ν 取 0.3、A_s 取 κ·A）。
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
    nu?: number,
    asY?: number,
    asZ?: number,
  ): void
  /**
   * 加一个 4 节点壳单元（节点按 1→2→3→4 周边顺序）。
   *
   * - `thickness`：壳厚（米）；
   * - `pressure`：沿单元法向的均布压力（N/m²，正 `q` 沿 +n；`n` 由节点
   *   1→2→3→4 右手定则 `normalize((p3−p1)×(p4−p2))` 定）。省略 = 不受面荷载。
   *
   * 内核用 2×2 Gauss 积分把它化成一致节点力；矩形/平行四边形退化为 `q·A/4`。
   */
  addShell4(
    id: number,
    nodes: readonly number[],
    e: number,
    nu: number,
    thickness: number,
    density: number,
    pressure?: number | null,
  ): void
  fixNode(node: number, comps: number[]): void
  addLoad(node: number, comp: number, value: number): void
  solveStatic(): FemrsStaticResult
  solveStaticWithGravity(gravity: number): FemrsStaticResult
  /**
   * 模态分析：返回前 `numModes` 阶频率与振型。
   *
   * 质量来自单元的 **lumped mass**（材料密度 × 体积，只分配到平动自由度），
   * 转动自由度质量为零，由内核用静力凝聚处理（见 fem-core `modal.rs`）。
   * 因此**材料没有密度时模型没有质量**，频率无意义——本适配层在调用前显式拒绝。
   *
   * 只用到模型几何、材料与约束；荷载不参与特征值问题。
   */
  solveModal(numModes: number): FemrsModalResult
  /**
   * 线性特征值屈曲：在**当前已加到模型上的荷载**（`addLoad` 与单元 udl）
   * 形成的应力状态上解 `(K + λK_g)φ = 0`，返回屈曲因子与模态。
   *
   * ⚠️ 内核这条路径的内力来自 `solve_linear`（不含自重）：`gravity` 不会自动
   * 进入参考状态，本适配层遇到底稿工况带 gravity 时显式拒绝而不是悄悄少算。
   */
  solveBuckling(numModes: number): FemrsBucklingResult
}

/** femrs 的 WASM 模块。 */
export interface FemrsModule {
  readonly FemModel: new (ndf: number) => FemrsModel
  version(): string
}
