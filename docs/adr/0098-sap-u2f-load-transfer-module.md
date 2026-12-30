# ADR-0098：SAP 式导荷网格导梁（U2F）节点等效导荷模块

- **状态**：已接受（已实施并验证；AI 只读预演工具作为后续可选增强，本次提供等价 HTTP dryRun 预演）
- **日期**：2026-12-30
- **影响**：
  - 新增纯计算库包 `@building-in-one/bio-load-transfer-u2f`（`packages/bio-load-transfer-u2f`）；
  - `SurfaceLoadTransfer` 新增可选 `method?: 'perimeter' | 'u2f'`（缺省行为完全不变）；
  - `bio-struct-model` 派生层支持 `method: 'u2f'` 面荷载 → 节点等效集中力/力偶（IR `forces`）；
  - `bio-plugin-struct-workbench` / `examples/bio-demo-web` 新增 U2F 导荷转换工具（可撤销编辑）与 S2K 可选导入开关。
  - 细化 [ADR-0077](0077-general-surface-load-transfer.md)（通用导荷）为并行可选导荷算法；遵守 [ADR-0018](0018-norm-checks-as-plugins.md)、[ADR-0004](0004-license-constraints.md)（不含任何 SAP 源码，独立实现公开物理原理）。

---

## 1. 背景与物理事实

SAP2000 的 `AREA LOADS - UNIFORM TO FRAME`（Uniform to Frame (Shell)）在 CSI 官方文档与知识库中的物理定位是：面收集分布荷载并转化为结构构件/节点荷载；当虚面为 `None` 或导荷虚面时，虚面本身可从结构刚度分析中排除，荷载传给与面重合的结构节点（CSI Shell FAQ：`https://help.csiamerica.com/help/sap2000/26/26.0.0/SAP2000/WebHelp/Menus/Assign/Area_Loads/Area_Loads_Uniform_to_Frame_(Shell).htm`；CSI 知识库 `https://web.wiki.csiamerica.com/wiki/plugins/viewsource/viewpagesrc.action?pageId=2017069`）。

对现场汕头站屋面模型实测（不依赖经验猜测）：
- `A-WM1`、`A-Roof1`、`A-Roof2` 三个导荷虚面截面厚度均为 `0.1 mm`（SAP 导荷虚面惯例），U2F 荷载 `DistType` 全为 `Two way`；
- 6,939 个被导荷面中 **96.2% 的面边是相邻导荷面共享的无梁内部网格边**，只有 20.9% 的面满足 BiO 现有 `perimeter` 包边共线梁导荷的「每条虚面边必须有连续共线梁」规则；
- 但这 6,939 个面中 **6,935 个面的全部角点都是框架构件端点 `joint`**（**99.98% 的角点落在框架节点上**，内部共享角点接近 100% 落在框架节点上）——荷载的物理落点（节点）就在承重钢梁/桁架上，只是“面边连线”不是梁轴线。

因此，BiO 现有 `perimeter` 包边导荷（[ADR-0077](0077-general-surface-load-transfer.md)）与 SAP 细分导荷网格是两种不同的传力几何假定；需要显式、独立的 U2F 算法，**不得通过放宽容差或静默丢内部边荷载来硬凑包边导荷**。

## 2. 决策

### 一、新纯库包：`@building-in-one/bio-load-transfer-u2f`

1. 位置：`packages/bio-load-transfer-u2f`，纯 TypeScript 函数库，**零运行时外部包依赖**（不 import 宿主、视口、求解器或 `bio-struct-model`；仅纯几何与力学数值运算），便于独立测试、派生层调用与未来抽仓复用。TS 配置遵守根 `strict` / `exactOptionalPropertyTypes` / `noUncheckedIndexedAccess`。
2. 核心 API（冻结契约，输入输出用普通只读数组/对象，畸形输入返回结构化 `ok:false` 错误而不抛原生 `TypeError`）：

```ts
export type U2fPoint3 = readonly [number, number, number]
export type U2fDof = 0 | 1 | 2 | 3 | 4 | 5

export interface U2fFaceLoadInput {
  readonly memberId: number            // 源面构件 id（溯源用）
  readonly points: readonly U2fPoint3[] // 3 或 4 个角点全局坐标（m），允许非共面四边形
  readonly q: number                   // 面荷载集度 N/m²（可正可负，方向由 direction 承担）
  readonly direction: U2fPoint3        // 全局单位力方向向量（调用方按 BiO 方向约定给出）
  readonly cornerTargets: readonly (number | null)[]
  // 长度必须 = points.length：每个角点映射到的承载目标节点编号（纯库视作不透明 key，派生传 IR node id）；
  // null = 该角点没有承载节点（孤儿角点），其份额须移轴归并到承载角点，绝不丢弃。
  readonly dofs?: number               // 目标模型每节点自由度数：6（支持力偶 dof 3..5）或 3（仅平动）；默认 6
}

export interface U2fEntry { readonly node: number; readonly dof: U2fDof; readonly value: number }

export interface U2fFaceStats {
  readonly area: number                 // 三角剖分投影/分片面积之和（m²）
  readonly totalForce: U2fPoint3        // 该面合力向量 F = Σ entries 平动分量（N）
  readonly orphanCornerCount: number    // 发生移轴归并的孤儿角点数
  readonly condensedEntries: number     // 该面输出的非零荷载分量条数
  readonly maxShiftDistance: number     // 孤儿荷载最大移轴距离（m）
}

export type U2fFaceResult =
  | { readonly ok: true; readonly entries: readonly U2fEntry[]; readonly stats: U2fFaceStats }
  | { readonly ok: false; readonly code: string; readonly message: string }

export function computeU2fFaceLoad(input: U2fFaceLoadInput): U2fFaceResult

export interface U2fBatchResult {
  readonly entries: readonly U2fEntry[] // 按 (node, dof) 合并累加后的全部非零荷载（确定顺序：node 升序、dof 升序）
  readonly summary: {
    readonly faceCount: number
    readonly okCount: number
    readonly errorCount: number
    readonly areaSum: number
    readonly forceSum: U2fPoint3        // 所有成功面的合力之和（N）
    readonly orphanFaceCount: number    // 含孤儿角点的面数
    readonly orphanCornerCount: number  // 孤儿角点总数
    readonly maxShiftDistance: number
  }
  readonly errors: readonly { readonly memberId: number; readonly code: string; readonly message: string }[]
}
export function computeU2fBatchLoad(faces: readonly U2fFaceLoadInput[]): U2fBatchResult
```

### 二、力学算法口径（严格守恒，非黑盒复刻）

1. **面内精确权重（三角剖分形函数积分）**：
   - 3 角点：面积权重 `w_i = A/3`（`A` 为三角形面积，`> 0`；退化面积返回 `u2f-degenerate-face` 错误）。常值面压力在三角形上按线性形函数积分 `∫ N_i dA = A/3` 精确成立。
   - 4 角点（允许非共面翘曲四边形）：**采用两条对角线分别三角剖分的 `A_k/3` 权重算术平均（双对角线对称积分）**。对角线 `0-2` 分成三角形 `(0,1,2)` 与 `(0,2,3)`，按各自三维三角形面积 `A_k/3` 分给其 3 个顶点累加得 `w^(02)`；对角线 `1-3` 分成三角形 `(0,1,3)` 与 `(1,2,3)` 同样得 `w^(13)`；最终 `w_i = (w^(02)_i + w^(13)_i)/2`。
     - 为什么不用单一对角线累加：单一三角剖分把正方形分成两个 `A/2` 三角形时，权重为 `[A/3, A/6, A/3, A/6]` 而非 `A/4`，会把荷载系统性偏向对角线两端节点（且依赖顶点编号顺序）；双对角线平均对权重积分测度取均值，由线性性完整保留守恒性质，且消除对角线选择偏差。
     - **平行四边形（正方形 / 矩形 / 菱形）严格均分**：两条对角线都平分平行四边形面积，`w^(02)=[A/3,A/6,A/3,A/6]`、`w^(13)=[A/6,A/3,A/6,A/3]`，平均后恒为精确的 `[A/4, A/4, A/4, A/4]`，四角各得 `q·A/4`。
     - 面积守恒：`Σ w_i = (A^(02) + A^(13))/2`（平面四边形两条对角线面积相等，故精确等于多边形面积 `A`；扭曲四边形为两种三角剖分面积测度的均值，同样严格自洽，`stats.area` 输出 `Σ w_i`）；
     - **一阶力矩严格守恒**：每个三角形的分配精确保持该三角形形心位置；平面凸四边形两种三角剖分覆盖同一平面区域，`Σ w_i r_i = ∫_面 r dA = A · r_centroid` 对任意参考点的力矩精确成立（扭曲四边形对平均面积测度的力矩严格守恒）；
     - 全部 `w_i ≥ 0`（凸四边形上严格为正，不会出现负权重导致节点荷载反向）；
     - 三角形面积：若单个三角形退化（3D 面积接近 0）报 `u2f-degenerate-face`；四边形总平均面积退化也报 `u2f-degenerate-face`。
   - 面总力向量 `F_total = (Σ w_i) · q · direction`（方向向量由纯库归一化或调用方已保证单位长度——纯库内部做一次单位长度校验，若非单位长度按向量长度归一化并保留幅值比例；为严格确定起见：**约定 `direction` 必须为有限非零向量，纯库按 `unit(direction)` 归一化，荷载力为 `q·w_i·unit(direction)`**，文档在测试中锁定 `gravity` → `[0,0,-1]`、`local-w` → 面法向约定与现有 `surfaceLoadDirection` 一致）。
2. **孤儿角点份额移轴归并（力与力矩双守恒）**：
   - 对每个 `cornerTargets[i] === null` 的角点 `i`，它分到的力向量 `f_i = w_i · q · unit(dir)`（`w_i` 已含 `q` 缩放后的力权重）不能丢：
     - 选择同面**最近的承载角点（`cornerTargets[j] !== null`）** `j`（三维欧氏距离最小者，距离并列取索引小者保证确定性），把 `f_i` 加到目标节点 `j` 的平动分量（`dof 0,1,2`），并把移轴力偶 `m_i = (p_i − p_j) × f_i` 累加到目标节点的力矩分量（`dof 3,4,5`）；
     - 移轴力学恒等式保证：**合并后的全部节点力与力偶对任意参考点的总力矩，与原面上按形心分布施加的力矩严格相等**（浮点精度 `~1e-12` 相对量级）。
     - 若 `dofs === 3`（模型无转动自由度）而移轴力偶非零（`|m_i| > 1e-9 × 力尺度`）：返回 `u2f-moment-on-3dof` 明确错误（不静默丢弃力偶）。
   - 若该面**没有任何承载角点**（全部 `cornerTargets` 为 `null`）：返回 `u2f-no-anchor` 错误（调用方在派生层转为 `u2f-load-transfer-failed` 异常 fail-closed 拒绝求解，绝不把力丢给无刚度悬空节点）。
3. **批量合并确定性**：同 `(node, dof)` 的 `value` 全部相加（用常规 `Map` 累加，最后按 `node` 升序、`dof` 升序排序输出），只输出 `value !== 0 && Number.isFinite(value)` 的分量；`summary` 统计所有成功面的合力、面积、孤儿角点统计与 `errors`（按输入面顺序），由调用方决定是否有 `errors` 时拒绝（派生层：有 `errors` 即抛错 fail-closed）。

### 三、文档契约与派生集成

1. `SurfaceLoadTransfer` 新增可选字段：
   `readonly method?: 'perimeter' | 'u2f'`。
   - 省略或 `'perimeter'`：现有 ADR-0077 包边导荷行为逐位不变；
   - `'u2f'`：采用本文档的节点等效导荷。文档校验允许 `method` 取 `'perimeter' | 'u2f'`（非法值报校验 error，不抛异常）；`method: 'u2f'` 时不参与 `doubleDirectionLoadOnlySplitMembers` 包边切分预检（节点力直接加到已有节点，不切边梁、不涉及 `segments` 切分互斥）。
2. 派生层（`bio-struct-model/src/derive.ts`）：
   - `method: 'u2f'` 的面荷载：
     - 在 `planLoadOnlySplits` / 包边切分计划与 `coveringMembersOnEdge` 覆盖检查中**排除**（不触发 `load-only-edge-unsupported`、不切分边梁）；
     - 不调用 `transferCorners` 的平面凸四边形硬门禁（权重算法对非共面四边形双对角线三角剖分天然适用）；
     - 方向向量复用与现有面荷载一致的方向语义（`gravity` → `GRAVITY_VECTOR [0,0,-1]`，`q > 0` 向下；`global-X/Y/Z`；`local-w` 面法向；`local-u`/`local-v` 面局部轴）——直接调用现有 `surfaceLoadDirection` 或其等价纯计算；
     - `cornerTargets`：每个角点映射为**未被剪枝的承载 IR 节点**（至少被一个真实结构单元引用的 IR 节点，惰性汇总 `elementById` 一次）。实现上 v7 按角点 joint 身份（`context.memberJointIds` → `context.jointNodes`）精确对应（兼容同坐标拆分节点），v6 回退用 `context.nodeIndex` 容差坐标键加距离校验；**不使用剪枝后已被压缩长度的 `memberToNodes` 下标**（`load-only` 虚面的孤立角点会在派生末尾被剔除，下标会错位）。查不到承载节点的角点给 `null`（进入纯库孤儿移轴归并）；最终生成的 `forces` 直接进入规范化 IR，`hashAnalysisModel` 自动覆盖；
     - 生成 `{ node, dof, value }` 条目并入当前工况 `forces`（与既有 `target: 'joints'` 的节点力同一 IR 字段，适配层与求解器零改动）；
     - 派生 `warnings` 汇总输出一条 `u2f-load-equivalent`（每工况/每派生聚合一次，不逐面刷屏）：面数、总面积、孤儿角点归并统计、最大移距；任一 U2F 面失败（如无锚点）→ 汇总该面 id 与原因后显式抛错 `u2f-load-transfer-failed` 阻止求解（fail-closed）。
3. **导荷虚面刚度隔离**：U2F 导荷虚面不应以 `0.1 mm` 假壳刚度参与结构受力。通过下方的转换工具把纯 U2F 导荷面设为 `surface.behavior: 'none'`（既有「只导荷面」行为，派生壳刚度跳过）；若某面同时挂有 `target: 'shell'`（施加到壳自身）的非 U2F 荷载，转换工具不得把该面改成 `'none'`，必须在报告中点名冲突并拒绝或跳过该面。

### 四、U2F 转换工具（可撤销编辑）与 S2K 可选导入开关

1. 纯转换规划函数 `planU2fConversion`（实现放 `packages/bio-struct-analysis/src/u2f-convert.ts`，属文档纯变换层，供 S2K 导入与工作台 HTTP 端点共用同一实现；工作台 `u2f-convert.ts` 再导出）：
   - 签名：`planU2fConversion(doc: ProjectDocumentV8, options?: U2fConvertOptions): U2fConvertPlan`，其中：
     - `U2fConvertOptions = { patternNames?: readonly string[]; sectionNames?: readonly string[]; thinVirtualThicknessMaxM?: number }`（`patternNames` 缺省全样式；`sectionNames` 仅非空数组时按 `surfaceSections.name` 过滤；`thinVirtualThicknessMaxM` 缺省在纯规划器中关闭，由 S2K `u2fMode` 与 HTTP 转换端点显式传 `5e-4` m = 0.5 mm，见下方超薄虚面规则）；
     - `U2fConvertSummary = { targetLoadCount, targetFaceCount, alreadyU2fLoadCount, newlyMethodSetCount, setLoadOnlyFaceCount, alreadyLoadOnlyFaceCount, keptShellFaceIds: readonly number[] }`，恒有 `setLoadOnlyFaceCount + alreadyLoadOnlyFaceCount + keptShellFaceIds.length === targetFaceCount`；
     - `U2fConvertPlan = { ok: boolean, errors: readonly string[], summary: U2fConvertSummary, warnings: readonly { code, message, faceIds: readonly number[] }[], document?: ProjectDocumentV8 }`（畸形输入/未知 `patternNames`/悬空构件引用 → `ok:false` 且不返回 `document`，整批拒绝不部分写入；输入文档不可变）；
   - 默认选中规则：`method === 'u2f'`（计 `alreadyU2fLoadCount`）、`target === 'frames'`、或原 `transfer` 省略且原面 `behavior === 'none'`（默认到框架的虚面荷载）；
   - **超薄导荷虚面规则（`thinVirtualThicknessMaxM`）**：SAP 用户常把导荷虚面截面厚度设为 `0.0001 mm`（S2K 单位 mm 下 `Thickness=0.0001` → `1e-7 m`）而非 `Section=None`（本仓库导入器 `surface-thickness-tiny` 警告已指出这种写法）。这类面弯曲刚度 `E·t³` 近零，若因只挂 `Uniform (Shell)`（`AREA LOADS - UNIFORM`，`transfer` 省略默认 `target:'shell'`）或没挂荷载而保留 `behavior='shell'`，近零刚度假壳会在求解时产生高达 `1e13 m` 的机构位移（汕头站实测：123 个漏网 `1e-7 m` 面导致 737 个节点位移 >1 m、最大 `2.12e13 m`）。启用 `thinVirtualThicknessMaxM = 5e-4`（0.5 mm，与导入器判据一致）后：
     - 这些超薄面上的**所有**面荷载（含 `target:'shell'` 与省略 `transfer` 的 `Uniform (Shell)`）统一转为 `method:'u2f'`（符合 CSI 官方说明：虚面/`None` 面上的 `Uniform (Shell)` 也是把压力等效到节点、壳自身不产生结构内力）；
     - 这些超薄面本身设为 `behavior:'none'`（其中未被 `targetFaceIds` 覆盖的无荷载超薄面单独计入 `summary.thinExtraFaceIds` 升序数组，不改变既有 `targetFaceCount` 恒等式 `setLoadOnly + alreadyLoadOnly + keptShell.length === targetFaceCount`）；
     - 若 `patternNames`/`sectionNames` 过滤后有未转换的显式或缺省到壳荷载仍在某超薄面上，仍按壳冲突保护保留其壳刚度，绝不改变未选荷载的语义。
   - 写入内容：选中荷载 `transfer` 改为 `{ ...transfer, target: 'frames', method: 'u2f' }`（保留原 `distribution`）；所涉及的面若没有**显式或缺省**的到壳荷载（缺省到壳 = 原面 `behavior !== 'none'` 且该面其它面荷载省略 `transfer`），设 `surface.behavior = 'none'`（只导荷虚面，不派生 0.1 mm 假壳刚度）；有显式或缺省到壳荷载冲突的面保留壳刚度并列入升序 `keptShellFaceIds`（发 `u2f-face-keeps-shell-behavior` warning）。不改任何构件 id、`nextId`。
2. 写入口（已落地）：
   - 工作台 `loadsApi.u2fConvertRequest(payload)`（实现在 `bio-plugin-struct-workbench/src/u2f-convert-api.ts`，经 `loadsApi` 服务接口暴露给 HTTP 层，符合 `check-server-imports` 边界）；
   - 路由 `POST /api/struct/load-transfer/u2f-convert`（在 `server.ts`）：`dryRun` **缺省为 `true`**（只有显式布尔 `dryRun: false` 才写库，字符串 `'false'` 等一律按只读处理），`dryRun: true` 不检查模型锁、不写文档、不占撤销步；`dryRun: false` 先过 `respondModelLocked`（422）与 `respondSolveInProgress`，写入前用快速校验对比新旧 error（新增 error 则 422 拒绝），然后在一次 `service.edit` 中开一层 `store.transaction`（先 `updatePattern` 后一次 `updateMembersV8`）合成**一步撤销**，变更检测用键递归排序的规范化 JSON 比较保证幂等不占撤销步；成功后经 `recordEditRequest` 以 `historyLabel: 'U2F 导荷转换'` 登记历史快照。
   - 只读 AI 预演工具 `struct.preview_u2f_loads` **本次未新增**（保持 `AGENTS.md` §8 工具手册/权限面最小变更），AI 或脚本可通过等价只读 HTTP `POST /api/struct/load-transfer/u2f-convert` `{ "dryRun": true }` 获取完全相同的 `summary`/`warnings` 预演结果；后续需要 AI 原生工具时再按手册流程补齐并跑 `check:ai-tools`。
3. S2K 导入可选开关（已落地）：`s2kImportRequest` 的 `payload` 支持可选 `u2fMode?: boolean`（非布尔值 400 `s2k-u2f-mode-invalid`；缺省/`false` 完全保持现有导入逐位不变）。为 `true` 时在 `planS2kImport` 后调用 `planU2fConversion(plan.document, { thinVirtualThicknessMaxM: 5e-4 })`，转换计划失败返回 422 `s2k-u2f-convert-failed`；成功后将候选文档、`report.notes` 说明与转换 warnings 合并，走与默认导入**同一套** `validateDocumentForOpen` 与候选 `deriveAnalysisModelV8` 派生门禁，全部通过才允许 apply 替换当前文档。

### 五、验收实测记录（2026-12-30，本机实测）

- **纯库与规划测试**：`@building-in-one/bio-load-transfer-u2f` **27/27** 通过（含方案 C 正方形/矩形精确 `q·A/4`、梯形精确形心 `(37/21,10/21)`、循环移位对称性、125 随机凸 + 150 随机扭曲四边形 `<1e-12` 守恒、孤儿移轴力偶符号与守恒、`dofs=3`、46 类畸形输入不抛异常）；规划器 + HTTP 请求处理 + workbench 顶层测试全过；`bio-struct-analysis` 全包 **1,196/1,196** 通过；`bio-struct-model` 全包 **926 通过 / 0 失败 / 1 原跳过**（含新 U2F 派生 4 项集成测试）。
- **手算简支梁对拍（fem-rs 0.3.10 WASM）**（`bio-struct-solver-femrs/src/u2f-solve.integration.test.ts`，2/2 通过）：
  - 分区变集度非对称网格：`ΣRz = 126,440.000 N`（理论 `126,440 N`），左右支座反力 `24,365.4 N / 38,854.6 N` 与静力手算误差 `<1e-8`；`x=2.2 m` 处挠度 `-4.2631 mm` 对手算 `-4.2472 mm`（差 `0.374%`，为剪切变形贡献）。
  - 含无梁内部网格线与孤儿角点的双向梁格：`14.7 ms` 收敛，`ΣRz = 96,000.000 N`、`M_x = 192,000.00 N·m`、`M_y = -384,000.00 N·m` 与理论完全相等。
- **汕头站西侧屋盖真实模型（36.8 MB S2K，26,308 构件，`u2fMode: true` 导入）**：
  - 导入（含转换 + 候选派生门禁）：**3.13 s**，27,360 条面荷载转 U2F（27,134 原 U2F + 206 翘面三角复制 + 20 超薄虚面 `Uniform (Shell)`），6,939 目标面 + 113 无荷载超薄面设为只导荷，`keptShellFaceIds = []`，剩余壳单元**只剩真实 5 mm 的 `TREE1: 1,339` 个**（假壳清零）。
  - 模拟 AI 路径 `loadsApi.caseRequest` 依次创建 `D, L, W0, W90, W180, W270`：分别 **389 / 357 / 380 / 382 / 385 / 383 ms**（原 AI 加 D 161 s、加 L 卡死 >9 分钟）；完整 `validateForAnalysis` **271 ms、0 error**；6 工况全量 `deriveAnalysisModelV8` **0.77–0.92 s** 成功，全模型 27,360 面次仅 2 个孤儿角点（最大移距 3.18 m）。
  - fem-rs 0.3.10 WASM 真实求解 `D` 与 `W0`（native 0.3.10 sidecar 由 5199 实测复核）：
    - `D`：约 22.8 s 收敛；竖向位移中位数 **10.3 mm**、最大 **174.4 mm**（正常工程挠度，`|u_z|>0.5 m` 节点 **0 个**）；竖向支反力合计 **`+102,543,180.855 N`** 与外加总荷载 **`-102,543,180.855 N`** 相对残差 **`2.1e-14`**；水平合力为 0。
    - `W0`：约 21.9 s 收敛；竖向风吸力 **`+121,150,574.135 N`** 与支座反力 **`-121,150,574.135 N`** 相对残差 **`1.3e-14`**；水平 `Y` 向风荷载 **`+11,526,419.61 N`** 对支反力 **`-11,526,419.61 N`** 相对残差 **`6.1e-13`**；绕原点三维力矩残差 `<2e-6` 相对量级。

## 3. 被否方案

- **放宽容差继续用 `perimeter` 包边导荷**：实测放到 10 cm 容差仍只有 21% 面通过，因为缺的是整条内部边上的梁而非毫米级偏差；强行把无梁边荷载砍掉再归一会使导荷分布失去力学依据。
- **把孤儿角点力直接加在无承载节点的 joint 上（不移轴）**：该节点没有刚度连接，会造成机构/奇异或荷载不传入结构。
- **用双线性高斯积分算权重或单一对角线 `A_k/3` 直接累加**：双线性高斯在扭曲四边形上权重量级小误差且计算繁琐；单一对角线 `A_k/3` 在矩形上给不出均分 `A/4`、产生对角偏向。改为双对角线三角剖分 `A_k/3` 平均，既保证平行四边形严格 `A/4`，又保持平面四边形精确一阶矩守恒与权重非负。
- **新写一种内核荷载类型给 fem-rs**：不必要；IR 已有 `forces`（含 0..5 自由度分量），转成节点力直接求解既快又兼容所有后处理与组合。

## 4. 验收标准（数值对拍）

1. **简支梁跨中点荷载解析对拍**：单块正方形/矩形面压力 `q` 经 U2F 转换后 4 个角点各得 `q·A/4` 向下力；简支梁跨中受集中力 `P` 时挠度与 `P L³ / (48 E I)` 解析解对拍（有限元梁挠度精确到 <0.1%）。
2. **任意四边形（含扭曲非共面）力与力矩守恒**：随机生成凸四边形与非共面四边形，`Σ F_x/F_y/F_z` 与 `Σ (r_node × F_node + M_node)`（对任意参考点 O 的总力矩）与理论合力 `q·A·dir` 及理论合力作用点（三角形形心加权的精确形心）力矩在相对误差 `< 1e-12` 内一致。
3. **孤儿角点守恒**：把一个或多个角点设为非锚点（含与承载角点距离数米的情形），`F` 与对原点力矩仍严格守恒，且最大移距统计正确；`dofs=3` 非零力偶时明确返回 `u2f-moment-on-3dof`；整面无锚点返回 `u2f-no-anchor`。
4. **端到端现场模型**：汕头站西侧屋盖经 U2F 转换后，建立全部 6 个荷载工况（D/L/W0/W90/W180/W270）→ `validateDocumentForOpen` 无 error → `deriveAnalysisModelV8` 成功派生（`derivationError = null`、视图正常），完整校验 + 派生总耗时在秒级，可正常求解并输出支反力（总竖向反力与输入恒载总力平衡对拍！）。

## 5. 关联

- [ADR-0077](0077-general-surface-load-transfer.md)（包边导荷基准算法，U2F 与之并行可选）
- [ADR-0018](0018-norm-checks-as-plugins.md)、[ADR-0016](0016-llm-as-caller.md)、[ADR-0053](0053-s2k-import.md)、[ADR-0095](0095-lazy-load-combinations.md)
- [ADR-0097](0097-deferred-derivation-and-view-decoupling.md)（派生/导荷延迟到分析前与视图解耦）
