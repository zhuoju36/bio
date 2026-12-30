# `@building-in-one/bio-load-transfer-u2f`

纯 TypeScript、**零运行时依赖**的 SAP 式面荷载 Uniform-to-Frame（U2F）节点等效导荷计算包（依据 [ADR-0098](../../docs/adr/0098-sap-u2f-load-transfer-module.md)，四边形权重采用经 lead 裁决确认的双对角线三角剖分平均）。

包只含纯几何与静力学运算，不 import 宿主、视口、求解器或 `bio-struct-model`，输入输出均为普通只读数组与对象，畸形输入返回结构化 `ok: false` 而不抛原生异常。

## 导出 API

```ts
export type U2fPoint3 = readonly [number, number, number]
export type U2fDof = 0 | 1 | 2 | 3 | 4 | 5

export interface U2fFaceLoadInput {
  readonly memberId: number
  readonly points: readonly U2fPoint3[]        // 3 或 4 个角点（m），允许非共面扭曲四边形
  readonly q: number                           // 面荷载集度 N/m²（可正可负）
  readonly direction: U2fPoint3                // 全局力方向（有限非零即可，纯库内部归一化）
  readonly cornerTargets: readonly (number | null)[] // 长度须等于 points.length；null = 孤儿角点
  readonly dofs?: number                       // 6（默认，含 dof 3..5 力偶）或 3（仅平动）
}

export interface U2fEntry { readonly node: number; readonly dof: U2fDof; readonly value: number }

export interface U2fFaceStats {
  readonly area: number                  // Σ w_i（m²）：三角形 A；四边形 (A^(02)+A^(13))/2
  readonly totalForce: U2fPoint3         // 输出 entries 中 dof 0..2 的向量和（N）
  readonly orphanCornerCount: number     // 孤儿角点归并数
  readonly condensedEntries: number      // entries.length
  readonly maxShiftDistance: number      // 孤儿最大移距（m），无孤儿为 0
  readonly nonConvexWarning?: boolean    // 仅凹四边形时输出 true
}

export type U2fFaceResult =
  | { readonly ok: true; readonly entries: readonly U2fEntry[]; readonly stats: U2fFaceStats }
  | { readonly ok: false; readonly code: string; readonly message: string }

export function computeU2fFaceLoad(input: U2fFaceLoadInput): U2fFaceResult

export interface U2fBatchResult {
  readonly entries: readonly U2fEntry[]  // 跨面按 (node, dof) 累加合并，node 升序、dof 升序，只含非零有限值
  readonly summary: {
    readonly faceCount: number
    readonly okCount: number
    readonly errorCount: number
    readonly areaSum: number
    readonly forceSum: U2fPoint3         // 合并后输出 entries 的平动向量总和（N）
    readonly orphanFaceCount: number     // 含孤儿的成功面数
    readonly orphanCornerCount: number   // 成功面孤儿角点总数
    readonly maxShiftDistance: number    // 成功面最大移距（m）
  }
  readonly errors: readonly { readonly memberId: number; readonly code: string; readonly message: string }[]
}
export function computeU2fBatchLoad(faces: readonly U2fFaceLoadInput[]): U2fBatchResult
```

约定：`dof 0,1,2` 为全局 `X,Y,Z` 平动力（N），`dof 3,4,5` 为绕全局 `X,Y,Z` 的力矩/力偶（N·m）。节点编号是纯库视角的不透明有限数值 key（支持负数与非连续编号）。

## 力学算法与守恒原理

1. **方向与力尺度**：`unit(dir) = direction / |direction|`（用 `Math.hypot` 计算模长避免溢出/下溢）。角点面积权重 `w_i` 单位 m²，角点力向量 `f_i = w_i · q · unit(dir)`。
2. **面积权重（双对角线三角剖分平均）**：
   - 三角形：空间面积 `A = 0.5·|(p1-p0)×(p2-p0)|`（> 0），`w = [A/3, A/3, A/3]`，`area = A`（线性形函数积分 `∫ N_i dA = A/3`）。
   - 四边形（允许非共面翘曲）：恒同时计算两条对角线剖分（无选线分支），统一按原始 `A_k/3` 分给各三角形顶点后在剖分内累加：
     - 对角线 `0-2`（三角形 `(0,1,2)`、`(0,2,3)`）：`w^(02)`；
     - 对角线 `1-3`（三角形 `(0,1,3)`、`(1,2,3)`）：`w^(13)`；
     - 最终权重 `w_i = (w^(02)_i + w^(13)_i) / 2`（数值直接平均，不各自归一化），`area = Σ w_i = (A^(02)+A^(13))/2`。
   - 为什么这样守恒：
     - 面积：两个剖分各自 `Σ w^(k) = A^(k)`，平均后 `Σ w_i = area`；平面四边形 `A^(02) = A^(13) = A`，故 `area = A`。
     - 一阶力矩：`Σ w_i·r_i = 0.5·(Σ A_k r_ck^(02) + Σ A_k r_ck^(13))`。平面四边形的两种三角剖分覆盖同一平面区域，各自形心加总都等于精确区域积分 `∫_Q r dA`，因此**任意平面凸四边形对任意参考点 O 的总力矩严格等于精确区域形心的力矩**；扭曲四边形则严格等于这两种面积测度平均下的一阶矩（`Σ w_i r_i` 自洽）。
     - 平行四边形（正方形、矩形、菱形）：`w^(02) = [A/3, A/6, A/3, A/6]`、`w^(13) = [A/6, A/3, A/6, A/3]`，平均精确为 `[A/4, A/4, A/4, A/4]`，即四角各得 `q·A/4`。
     - 非负与对称：所有 `A_k ≥ 0` ⇒ `w_i ≥ 0`（无反向节点力）；权重对顶点循环移位不变，不偏向某一条对角线。
3. **孤儿角点移轴归并（力与力矩双守恒）**：
   - `cornerTargets[i] === null` 时，在同面 `cornerTargets[j] !== null` 的承载角点中找三维欧氏距离 `|p_i - p_j|` 最小者（严格 `<` 比较、索引升序遍历，距离并列取索引小者 `j`）。
   - 将 `f_i` 加到目标节点 `cornerTargets[j]` 的 `dof 0,1,2`，将移轴力偶 `m = (p_i - p_j) × f_i` 加到其 `dof 3,4,5`。
   - 守恒恒等式：对任意参考点 `O`，`(p_j - O)×f_i + (p_i - p_j)×f_i = (p_i - O)×f_i`（交叉积线性使 `O` 抵消），因此移轴前后任意参考点的总力与总力矩严格相等。直接计算 `(p_i - p_j)×f_i` 也避免了 `p_i×f_i - p_j×f_j` 的大坐标灾难性抵消。
   - 全孤儿（无任何 `cornerTargets !== null`）返回 `u2f-no-anchor`，绝不把力丢给无刚度节点。
4. **`dofs === 3` 力偶保护**：若孤儿移轴力偶范数超过与力矩量纲（N·m）一致的「绝对 + 相对」容差 `max(1e-9 N·m, 1e-9·|f_i|·d_i)`，返回 `u2f-moment-on-3dof`（不静默丢弃力偶）；零力偶或力与移轴严格平行（浮点残差 ~`1e-16·|f|·d`）正常处理平动力，且只输出 `dof 0..2`。
5. **输出确定性**：每面/每批输出只含 `value !== 0 && Number.isFinite(value)` 的分量（`value !== 0` 同时剔除 `-0`），按 `node` 数值升序、`dof` 升序排列。`stats.totalForce` 从最终输出的平动 entries 求和，如实反映输出。非自交凹四边形仍以非负守恒权重计算并置 `stats.nonConvexWarning: true`。

## 错误码

| `code` | 触发条件 |
| --- | --- |
| `u2f-invalid-input` | 输入非对象、`memberId` 非有限数、`points` 长度非 3/4 或坐标非有限、`cornerTargets` 长度不符或元素非（有限数或 null）、`direction` 非 3 维有限向量或零向量、`q` 非有限、`dofs` 非 3/6、中间力/力偶计算溢出或 Proxy 属性访问抛错 |
| `u2f-degenerate-face` | 角点重合、三角形共线/面积非正、四边形面积退化（`area ≤ 1e-14·scale²`）、非相邻边三维相交（自交蝴蝶结面） |
| `u2f-no-anchor` | 整面 `cornerTargets` 全为 `null`（无任何承载锚点） |
| `u2f-moment-on-3dof` | `dofs === 3` 时孤儿移轴产生超出容差的非零力偶 |

`computeU2fBatchLoad` 对失败面只按输入顺序记入 `errors`（`memberId` 非有限时回退为 `-1`），不中断其余成功面的合并与统计；失败面的面积、孤儿数与移距均不计入 `summary`。

## 测试与类型检查

无需构建其它包，Node 24 直接擦除类型运行测试（`tsc` 从仓库根执行）：

```bash
node --test packages/bio-load-transfer-u2f/src/*.test.ts
./node_modules/.bin/tsc --noEmit -p packages/bio-load-transfer-u2f/tsconfig.test.json
./node_modules/.bin/tsc --noEmit -p packages/bio-load-transfer-u2f/tsconfig.json
```

> 注：`tsconfig.json` 含 `composite: true`，`tsc --noEmit` 也可能生成 `tsconfig.tsbuildinfo`，属于本地临时缓存，不纳入包发布文件。

## 许可

以 `MIT OR Apache-2.0` 双许可分发，详见 [LICENSE](LICENSE)、[LICENSE-MIT](LICENSE-MIT)、[LICENSE-APACHE](LICENSE-APACHE) 与 [NOTICE](NOTICE)。本包不含任何 SAP 源码，独立实现公开物理原理。
