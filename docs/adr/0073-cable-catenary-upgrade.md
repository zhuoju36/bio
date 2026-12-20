# ADR-0073：索构件升级为悬链线索单元（fem-rs 0.3.0；0.3.1 补施工阶段）

- **状态**：已实施（2026-12-19）；施工阶段后续更新见文末
- **日期**：2026-12-19
- **影响**：Bio 结构文档模型（`kind: 'cable'`）不变；IR `cable` 单元、派生、求解器适配层、结果契约、Web 结果传输、视口索形、测试与文档；依赖 `@building-in-one/fem-wasm` 升到 `^0.3.0`。**不改变文档格式版本（v9）**。

## 背景

Bio 的 `cable` 构件原先映射到 fem-rs 的直线只受拉 `Cable`：

- 只有两结点线性形函数，没有分布荷载入口，Bio 派生层直接拒绝 cable 线荷载；
- 非线性自重只在适配层折算成两端节点力，索形由两端转角做 Hermite 插值，6DOF 共用节点时会假弯曲；
- 结果只有 j 端端力范数，无法表达沿程变化的张力与松弛状态。

fem-rs 0.3.0 新增 `CatenaryCable`（ADR-0001）。它沿无应力弧长求解弹性悬链线，带一致的
解析切线 `J⁻¹`、端力 / 两端张力 / 最小张力 / 松弛状态，以及 `sampleCatenaryPoints` 真实索形
采样。限制是：只有几何非线性静力；线性、影响线、模态、屈曲、P-Δ、时程、弧长和施工阶段
都显式 `NOT_IMPLEMENTED`。密度只进集中质量，不会自动产生自重。

## 决策

1. **直接升级现有 `cable`，不新增构件种类。** 用户裁决（2026-12-19）选择升级现有
   `kind: 'cable'`；不引入 `catenary-cable` member kind，因此创建入口、模型树、文档格式
   与 AI 工具枚举不增加第二套索。旧直线 `Cable` 内核不再用于 Bio 的 cable 建模。
2. **无应力长度仍由 `prestrain` 表达。** 沿用 `ε0`（负 = 预张）：
   `L_s = L0·(1+ε0)`；v1 不新增 `unstressedLength`。有限应变下，固定弦长时的张力按内核
   悬链线口径 `N = EA·(L0/L_s − 1)` 计算（与旧直线 Cable 的工程应变近似在有限 `ε0` 下
   有可测差异，测试按内核口径更新）。
3. **线荷载按全局悬链线向量接入。** IR `cable` 单元声明 `loadComponents = 3`，分量语义为
   全局 `[wx, wy, wz]`（N/m，沿无应力弧长均布），不是 frame3d 的局部分量。文档 `LineLoad`
   对 cable 只允许 `gravity` / `global-X/Y/Z`，禁止 `local-*` 与两端不同集度 `q2`。
   多条线荷载按分量求和，作为**比例荷载**施加。
4. **自重由适配层显式施加 dead load。** 密度不自动自重；存在 `gravity ≠ 0` 的工况时，
   适配层按 `[0, 0, −ρ·A·g]` 调 `setCatenaryDistributedLoad(..., false)`（含工况重力系数与
   `gravityElements` 过滤），旧 cable 的节点力折算路径不再使用。这样不会与节点力重复计载。
5. **分析路径 fail-closed。** cable 仍只允许非线性静力；线性、模态、屈曲、P-Δ、时程、弧长
   都显式拒绝（IR 校验 + 适配层双门禁）。**本版（0.3.0）施工阶段也不可用**；fem-rs 0.3.1
   补齐了 staged `CatenaryCable`，见文末更新。
6. **结果契约新增 catenary 专用字段。** 非线性静力结果增加：
   - `catenaryForces`：`element / endForce1 / endForce2 / tension1 / tension2 / minTension / slack`；
   - `catenaryShapes`：`element / points`（沿无应力弧长等距采样，默认 21 点，全局真实变形坐标、未放大）。
   它们由内核 `catenaryResults` / `sampleCatenaryPoints` 恢复。通用 `globalEndForces` 表仍保留，
   但索的张力与索形展示读专用字段；旧 `cableAxialForceReport` 不再能代表有分布荷载的沿程张力。
7. **Web 结果链补齐并透传。** `/api/solve` 与 `/api/struct/state` 的快照序列化现在同时带入
   `globalEndForces`、`tensionMembraneForces`、`catenaryForces`、`catenaryShapes`（此前前两项
   未复制，客户端却在读）。它们经过同一份 JSON 序列化进入浏览器，不允许 TypedArray 原样过界。
8. **视口按真实索形绘制。** cable 分支不再走 Hermite。有 `catenaryShapes` 时按
   `p_display = p_chord + scale·(p_sampled − p_chord)` 绘制（端点与结点位移一致，scale = 1 即内核
   真实解）；缺索形数据时退化为两端位移直线，不伪造垂度；6DOF 节点转角不参与索形。
9. **后端能力要求。** 含 cable 的模型要求 `kernel-element.catenary-cable`、`query.catenary`
   与 `query.catenary-shape`。原生 sidecar 0.3.0 虽有 `query.catenary`，但没有索形采样，
   因此 `auto` 策略会回退 WASM，强制 `native` 显式失败；WASM 缺方法时按 0.3.0 升级信息失败。
10. **依赖。** `@building-in-one/fem-wasm` 从 `^0.1.1` 升到 `^0.3.0`，lockfile 由 pnpm 重建；
    本地同级 `fem-rs` checkout 若仍是 0.2.0，需要更新或通过 `FEMRS_MODULE` 指向 0.3.0 产物。

## 被否方案

- **新增 `catenary-cable` 构件种类，旧 `cable` 保持不变。** 调研阶段曾推荐，能保留旧数值行为、
  旧版本 fail-closed；但用户选择升级现有 cable，以减少第二套创建入口 / UI / 枚举并让既有
  索构件直接获得分布荷载与真实索形。代价是旧 cable 有限应变 / 自重结果会变化，测试与文档必须
  同步更新。
- **按分析类型在运行时切换旧 Cable / 新悬链线。** 同一模型的不同工况会使用不同索单元语义，
  结果不可比较；旧 Cable 对新 cable 的施工阶段也不构成可用路径，故不采用。
- **在 Bio 侧用 TS 镜像悬链线公式求索形。** 会和 fem-rs 内核漂移；本题要求真实形函数，
  直接使用内核采样接口。

## 实施与验证（2026-12-19）

- 文档/IR：`cable` 的 loadComponents 改为 3（全局悬链线向量）；派生支持
  `gravity` / `global-X/Y/Z` 的均布线荷载，显式拒绝局部方向与 `q2`；
  旧直线 Cable 的路径门禁、结果字段与 UI 读取路径按兼容口径保留。
- 求解：真实 femrs 0.3.0 WASM 下，cable-suspension 的 4 根索输出 4 项
  `catenaryForces` 与 4×21 个 `catenaryShapes`；`/api/solve` 与快照均包含
  `globalEndForces` / `catenaryForces` / `catenaryShapes`。
- 浏览器：隔离服务 + Chromium 走 UI 求解后，结果视图切到 `deformation`，
  4 根 cable 的索形点进入 store，控制台无错误。
- 回归：`pnpm run typecheck` exit 0；全量 `pnpm test` 13,480 项 /
  13,452 通过 / 0 失败 / 28 跳过（测试期间 `FEMRS_MODULE` 指向安装的
  `@building-in-one/fem-wasm@0.3.0`，因为本地同级 fem-rs checkout 仍是 0.2.0）。

## 后果与限制

- 现有 cable 模型的自重、有限预应变与端力结果按悬链线口径变化；旧测试按新口径更新。
- 施工阶段 cable 在 0.3.0 时不可用；fem-rs 0.3.1 起支持（见文末）。本地方向线荷载、梯形
  荷载、温度、释放、刚臂、变截面等仍显式拒绝。
- 原生 sidecar 不作 cable 求解（缺少索形采样）；纯原生部署需要使用 WASM 或等待 sidecar
  增加索形查询。
- 组合结果仍未叠加 `globalEndForces` / 张拉膜力 / catenary 字段；非静力非线性工况不应按
  线性组合叠加，后续若要支持需要同时定义专用的组合省略/合成口径。
- 结构结果面板当前对 cable 仍复用 j 端端力范数显示该端张力；沿程最小张力、两端张力的
  专用结果面板可在后续版本直接消费 `catenaryForces`。

## 后续更新（2026-12-19，fem-rs 0.3.1：施工阶段）

- 内核：fem-rs 二期为 `CatenaryCable` 增加施工阶段支持（ADR-0001 §2.4）。索不套 `u_act`，
  出生时按实际安装弦长重算无应力原长并保持 `ε0`；阶段自重写成沿无应力弧长的恒定分布
  dead load；`StagedFemModel.addCatenaryCable*` / `setCatenaryDistributedLoad` 已导出。
- Bio：`FEMRS_STAGED_TYPES` 允许 `cable`；文档派生允许 `staged-construction` 与标准
  `nonlinear-static` 共存，并由后者选非线性阶段；阶段子模型的增量工况使用
  `nonlinear-static`（沿用完整模型参数），不再被当作线性单元路径。`solveStaged` 对
  **单阶段**与**全悬链线索多阶段**映射阶段端力；含 u_act 单元（共旋 / 桁架等）的
  多阶段序列暂不映射（内核以位移偏移表示安装初始转动时，阶段端力与安装几何有已知
  偏差；两层柱自检约 2%）。
- 验收：内核 `staged_catenary` 4 项 + wasm binding 2 项；Bio 新增 solver 3 项与
  workbench 文档派生端到端 1 项；现有 staged/nonlinear/derive 回归通过。完整结果见分支
  测试记录。
- 仍未做：原生 sidecar staged 程序的 catenary 入口；阶段结果的 catenary 专用张力 / 索形
  字段；含 u_act 单元多阶段序列的可靠阶段端力（内核需以安装几何为单元参考）；阶段
  端点力 / 初始应变等内核限制不变。
