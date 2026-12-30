# ADR-0098：SAP 式导荷网格导梁（U2F）节点等效导荷模块

- **状态**：已接受（分批实施中，用户已明确批准方向）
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
   - 4 角点（允许非共面翘曲四边形）：选两侧三角形法向夹角较小的对角线分成 2 个三角形；每个三角形按 `A_k/3` 分给其 3 个顶点，再把两三角形的权重累加到 4 个原始角点得到 `[w0, w1, w2, w3]`。
     - 面积守恒：`Σ w_i = A_1 + A_2`（非自交四边形等于分片面积和）；
     - **一阶力矩严格守恒**：每个三角形分配精确保持形心位置，两三角形之和严格保持整体形心 `Σ w_i r_i = r_centroid · A_total`；
     - 凸四边形下全部 `w_i ≥ 0`（不会出现负权重导致节点荷载反向）。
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
     - 不调用 `transferCorners` 的平面凸四边形硬门禁（权重算法对非共面四边形三角剖分天然精确）；
     - 方向向量复用与现有面荷载一致的方向语义（`gravity` → `GRAVITY_VECTOR [0,0,-1]`，`q > 0` 向下；`global-X/Y/Z`；`local-w` 面法向；`local-u`/`local-v` 面局部轴）——直接调用现有 `surfaceLoadDirection` 或其等价纯计算；
     - `cornerTargets`：每个角点对应 IR 结构节点——若该角点对应的 IR 节点在求解模型中有承载自由度（即该节点连接到至少一个非只导荷结构单元或未被剪除；实现上用派生已有的 `jointToNode` / `memberToNodes` 映射并检查节点存在于骨架单元节点集合中），映射为该 IR `node` id，否则为 `null`（进入纯库孤儿移轴归并）；映射关系必须在 `inputHash` 覆盖范围内（最终生成的 `forces` 直接进入规范化 IR，`hashAnalysisModel` 自动覆盖）；
     - 生成 `{ node, dof, value }` 条目并入当前工况 `forces`（与既有 `target: 'joints'` 的节点力同一 IR 字段，适配层与求解器零改动）；
     - 派生 `warnings` 汇总输出一条 `u2f-load-equivalent`（每工况/每派生聚合一次，不逐面刷屏）：面数、总面积、孤儿角点归并统计、最大移距；任一 U2F 面失败（如无锚点）→ 汇总该面 id 与原因后显式抛错 `u2f-load-transfer-failed` 阻止求解（fail-closed）。
3. **导荷虚面刚度隔离**：U2F 导荷虚面不应以 `0.1 mm` 假壳刚度参与结构受力。通过下方的转换工具把纯 U2F 导荷面设为 `surface.behavior: 'none'`（既有「只导荷面」行为，派生壳刚度跳过）；若某面同时挂有 `target: 'shell'`（施加到壳自身）的非 U2F 荷载，转换工具不得把该面改成 `'none'`，必须在报告中点名冲突并拒绝或跳过该面。

### 四、U2F 转换工具（可撤销编辑）与 S2K 可选导入开关

1. 新增纯转换规划函数（建议放 `bio-plugin-struct-workbench/src/u2f-convert.ts` 或 `examples/bio-demo-web/src/u2f-convert.ts` 纯逻辑，由路由与 AI 工具共用）：
   - `planU2fConversion(doc, options)` → `{ ok, document?: ProjectDocumentV8, summary: { convertedLoads, targetFaces, changedFacesToLoadOnly, skippedShellConflictFaces, anchorRatioPreview? }, errors }`；
   - `options`: `{ patternNames?: readonly string[]; sectionNames?: readonly string[]; dryRun?: boolean }`（默认选中所有带 `transfer.target === 'frames'` 的 `surface` 荷载）；
   - 写入内容：目标荷载 `transfer` 改为 `{ ...transfer, method: 'u2f' }`；所涉及的面若没有其他需要 `behavior` 非 `none` 的荷载，设 `surface: { behavior: 'none' }`（已是 `'none'` 则不变）；新文档重新分配安全（不改构件 id）。
2. 写入口：
   - 路由 `POST /api/struct/load-transfer/u2f-convert`（支持 `{ dryRun: boolean, ... }`，`dryRun: true` 只返回计划与报告不写文档；`dryRun: false` 走 `service.edit` 一次事务一步撤销，受模型锁 422 保护）；
   - 只读 AI 工具 `u2f.preview_loads`（或 `struct.preview_u2f_loads`，只读预演）与（若允许写）按仓库权限闸门执行——遵守 ADR-0016 确认机制与 `AGENTS.md` §8 手册同步。为降低首次落地风险，AI 工具先提供**只读预演 `struct.preview_u2f_loads`**，写入由用户在界面/HTTP 显式确认执行；手动测试用 HTTP `dryRun:false` 直接验证。
3. S2K 导入可选开关：`s2kImportRequest` 的 `payload` 支持可选 `u2fMode?: boolean`（默认 `false`/`undefined` 保持现有导入字段逐位不变，保护既有测试）；为 `true` 时在导入完成后自动应用同一 U2F 转换计划写入候选文档（报告 `notes` 记录已自动应用 U2F 导荷转换）。

## 3. 被否方案

- **放宽容差继续用 `perimeter` 包边导荷**：实测放到 10 cm 容差仍只有 21% 面通过，因为缺的是整条内部边上的梁而非毫米级偏差；强行把无梁边荷载砍掉再归一会使导荷分布失去力学依据。
- **把孤儿角点力直接加在无承载节点的 joint 上（不移轴）**：该节点没有刚度连接，会造成机构/奇异或荷载不传入结构。
- **用双线性高斯积分算扭曲四边形权重后不校验矩守恒**：扭曲四边形数值积分权重存在小一阶矩误差；改为两三角形精确形心权重可严格一阶矩守恒。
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
