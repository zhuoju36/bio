# ADR-0097：文档校验与分析门禁分层、派生/导荷延迟到分析前

- **状态**：已接受（核心分层已实施并验证；§二.2 调整为保留主线程严格打开，§四 独立预检 AI 工具为后续可选增强）
- **日期**：2026-12-30
- **影响**：
  - `bio-struct-analysis` 文档校验选项（新增可选的延迟导荷几何预检开关，默认行为不变）；
  - `bio-plugin-struct-workbench` 的编辑期校验缓存与分析期完整校验缓存分离；
  - `examples/bio-demo-web` 的 `/api/solve` 主线程准备流程与 `/api/state` 骨架视图兜底边界；
  - 新增只读「导荷/模型预检」入口（HTTP + AI 只读工具）供用户在分析前主动检查。
  - 细化 [ADR-0017](0017-struct-core-and-specializations.md)（编辑不自动重算）、[ADR-0024](0024-load-cases-as-analysis.md)（工况即分析）、[ADR-0077](0077-general-surface-load-transfer.md)（通用导荷）；与 [ADR-0095](0095-lazy-load-combinations.md)（组合按需合成）、[ADR-0096](0096-bridge-design-suite-architecture.md)（特化与派生纯函数）一致。

---

## 1. 背景

现场模型（汕头站西侧屋盖，26k 构件、D 样式含 6,866 条双向导荷）实测暴露：

1. `workbench.run()` 在点【分析】时本来就会执行「模型检查 `check()` → 派生 `#deriveViaStore` → IR 校验 → 求解」（`workbench.ts` `#execute`），worker 求解宿主内也会 `open(document)` + `run()`。
2. 但除此之外有三条路径在**编辑态/读路径提前同步执行重型导荷几何计算或完整校验/派生**：
   - `edit()` 结束时 `#collectIssues` 跑完整 `validateDocumentForOpen` → 内含导荷切分几何预检 `doubleDirectionLoadOnlySplitMembers`。AI 每加一个工况就触发一次全楼导荷切分预检（未加空间索引前单次 61.7s、工具端到端 161s）。
   - `/api/struct/open` 与 `/api/solve` 主线程 `openSolveDocument` 在主线程同步执行完整打开/校验，与 worker 内的 `open + run` 重复。
   - `/api/state` 视口几何取自完整派生 IR（含荷载导荷切分与展开）；荷载导荷失败时曾导致 `nodes`/`members` 为空、三维模型消失。

用户明确批准按以下方向实施：**导荷与分析派生推迟到用户点击【分析】（或主动点模型检查）时一次性进行；三维骨架视图不依赖荷载导荷，编辑不自动重算。**

## 2. 决策

### 一、文档校验分两级：编辑快速校验 vs 分析完整校验

1. 公开契约 `validateProjectDocumentV8` / `validateDocumentForOpen` 的默认参数行为保持 100% 不变（完整校验，含导荷切分预检），既有外部调用与测试零破坏。
2. 文档校验函数新增**可选**选项字段 `deferLoadTransferGeometry?: boolean`（默认 `false`）。为 `true` 时仅跳过**导荷切分几何预检**（`doubleDirectionLoadOnlySplitMembers` 及其联动的 `member-segments-load-only-split-conflict` 预检项），其余全部字段、引用、拓扑、schema、材料/截面引用检查照常执行，且 `validate*` 对畸形输入仍只报问题清单、不抛原生异常。
3. Workbench 缓存与调用分离：
   - **编辑快速校验槽**（`edit()` 事件 issues / 快速校验专用缓存键）用 `deferLoadTransferGeometry: true`，保证每次编辑只付字段与引用检查成本（毫秒级）；
   - **分析完整校验槽**（`check()`、`run()` 第 1 步、`derivedModel()` 分析可用性判定）必须用 `deferLoadTransferGeometry: false` 的完整报告，**绝不拿编辑快速缓存冒充完整校验结论**。两套缓存按 `(revision, 模式, 注册表指纹)` 分开存放。

### 二、派生与荷载导荷在分析前一次性完成（求解安全不变量不变）

1. 正常求解链路保持 `run()` 的「完整模型检查（含导荷几何预检）→ 完整派生（含导荷）→ IR 校验 → 求解」不变，继续 fail-closed。
2. `/api/solve` 主线程准备流程与 worker 门禁（实施修订）：
   - 实施核对：`workbench.open()` / `store.open()` 的严格模式校验同时决定 `analysisBlocked` 粘滞标志；若在主线程跳过导荷几何预检打开文档，会改变“打开时文档是否被标记禁止分析”的既有语义。因此**主线程 `openSolveDocument` 与 `open()` 保留严格全量校验不变**，求解门禁由 worker 内 `service.open()` + `service.run()` 独立全量执行（fail-closed 完全不变）。
   - 实测主线程已不会因导荷预检卡死：① `method: 'u2f'` 荷载在校验器 `doubleDirectionLoadOnlySplitMembers` 中直接跳过（U2F 不切分边梁），转换后模型的导荷切分预检开销归零；② 未转 U2F 的包边导荷预检已有 `ec806d96e` 空间网格索引（全楼预检从 61.7s 降至 ~0.3–0.8s）；③ 编辑事件与 `loadsApi` 写入预检走 `deferLoadTransferGeometry: true` 快速槽（实测汕头站真实模型 6 个工况 `caseRequest` 各 **0.36–0.45s**，原 AI 加 D 工况 161s、加 L 卡死 >9 分钟）；④ 分析前 `check()` 走独立完整校验槽（带完整导荷预检），与编辑快速槽缓存隔离。
3. 只读 `derivedModel()` 与验算：保持原有口径（文档完整校验无 error + 派生成功 + IR 无 error 才返回），验算插件在分析后调用时按 revision 命中分析时已算好的缓存，不重复派生。

### 三、三维骨架视图与荷载导荷解耦

1. 三维视口的显示模型只依赖**结构骨架几何**（杆件/面离散、变截面分段、截面外轮廓、`memberToElements` 映射），不依赖面荷载导荷是否可成功分配到梁。
2. `/api/state` 行为：
   - 完整派生成功（无导荷错误或已采用 U2F 等可派生导荷）：按原逻辑返回完整派生几何（`displayGeometryFallback` 不出现，`dofs` 正常），保证分析后结果/内力图映射完全对齐；
   - 完整派生因荷载导荷失败抛错（且 `resolveCurrentDocument.derived === undefined`）：返回 `deriveSkeletonForDisplay(document)`（同文档但 `loadCases: []`、`loadCombinations: []` 的骨架派生副本，不读/不写共享求解派生缓存）产出的骨架几何，`dofs = 0`、`displayGeometryFallback = true`、`derivationError` 原样给出；骨架本身也无法派生时才返回空几何；
   - 求解隔离：共享 `resolveCurrentDocument` 的 `derived` 仍为 `undefined`，`/api/solve` 主线程轻量准备后由 worker 完整门禁拒绝（或主线程 `prepareSolveRequest` 见到 `derived === undefined` 直接拒绝），骨架兜底几何绝不进入任何求解输入。
3. 后续演进（独立任务，不在本次破坏结果映射）：视口骨架几何可逐步迁移为纯文档直出显示模型；本次先把“导荷失败不影响骨架显示 + 编辑不跑导荷几何”稳定落地，避免分析前后段数跳变。

### 四、按需主动「导荷/模型预检」通道（后续可选增强，本次未实施独立预检 AI 工具）

本次未新增 `POST /api/struct/load-transfer/check` 与 `struct.check_load_transfer` AI 工具，保持工具手册与权限面最小变更。当前已落地的替代与预检能力：
- 任意时刻只读 `workbench.check()` 或 `POST /api/struct/open` 后的完整校验报告均走完整校验槽（含全部导荷切分预检）；
- `/api/state` 始终如实返回 `derivationError`（导荷失败给骨架显示几何但禁止求解）；
- 用户点击【分析】后由 worker 内完整门禁一次性给出全部导荷/派生错误；
- U2F 转换预演使用已落地的 `POST /api/struct/load-transfer/u2f-convert`（`dryRun` 缺省 `true`，只返回 `summary`/`warnings`/`errors` 不写文档）。
如后续确需“不点分析就单独跑一次完整导荷几何预检”的按钮或 AI 只读工具，再按 `AGENTS.md` §8 增补手册与 `check:ai-tools` 校验。

## 3. 被否方案

- **从公开 `validateProjectDocumentV8` 默认行为中直接删除导荷预检**：破坏 `validate-member-segments.test.ts` 等现有契约测试与 ADR-0077 的公开保证。改为显式 `deferLoadTransferGeometry` 选项 + workbench 内部分通道。
- **把编辑快速校验结果缓存直接给 `check()` / `run()` 复用**：会让编辑后未重算完整校验的文档绕过导荷冲突门禁。两套缓存物理分开。
- **把骨架兜底 IR 写回 `ctx.structAnalysis` 工作台派生槽供求解使用**：会让求解在缺导荷的情况下静默少荷载，违反 ADR-0018 与 fail-closed 铁律。严禁。

## 4. 关联

- [ADR-0017](0017-struct-core-and-specializations.md)、[ADR-0018](0018-norm-checks-as-plugins.md)、[ADR-0077](0077-general-surface-load-transfer.md)、[ADR-0095](0095-lazy-load-combinations.md)、[ADR-0096](0096-bridge-design-suite-architecture.md)
- [ADR-0098](0098-sap-u2f-load-transfer-module.md)（U2F 导荷模块：与本文档配套解决 U2F 网格导荷的力学实现）
