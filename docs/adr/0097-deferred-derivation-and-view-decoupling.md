# ADR-0097：文档校验与分析门禁分层、派生/导荷延迟到分析前

- **状态**：已接受（分批实施中，用户已明确批准方向）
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
2. `/api/solve` 主线程准备流程轻量化：
   - 主线程只做请求参数解析、轻量文档版本/字段校验与工作台文档切换（快速打开）；完整分析门禁（导荷切分预检、完整派生、IR 自洽校验）由 worker 内的 `service.open()` + `service.run()` 执行（worker 内跑的就是同一套完整检查与派生，门禁不放松）。
   - 主线程 `openSolveDocument` 打开文档走编辑快速校验口径（跳过导荷切分预检），因此即使模型有复杂导荷，点【分析】后主线程也不会先卡 2 分钟，完整检查在 worker 里跑（worker 阻塞不影响浏览器交互与取消）。
3. 只读 `derivedModel()` 与验算：保持原有口径（文档完整校验无 error + 派生成功 + IR 无 error 才返回），验算插件在分析后调用时按 revision 命中分析时已算好的缓存，不重复派生。

### 三、三维骨架视图与荷载导荷解耦

1. 三维视口的显示模型只依赖**结构骨架几何**（杆件/面离散、变截面分段、截面外轮廓、`memberToElements` 映射），不依赖面荷载导荷是否可成功分配到梁。
2. `/api/state` 行为：
   - 完整派生成功（无导荷错误或已采用 U2F 等可派生导荷）：按原逻辑返回完整派生几何（`displayGeometryFallback` 不出现，`dofs` 正常），保证分析后结果/内力图映射完全对齐；
   - 完整派生因荷载导荷失败抛错（且 `resolveCurrentDocument.derived === undefined`）：返回 `deriveSkeletonForDisplay(document)`（同文档但 `loadCases: []`、`loadCombinations: []` 的骨架派生副本，不读/不写共享求解派生缓存）产出的骨架几何，`dofs = 0`、`displayGeometryFallback = true`、`derivationError` 原样给出；骨架本身也无法派生时才返回空几何；
   - 求解隔离：共享 `resolveCurrentDocument` 的 `derived` 仍为 `undefined`，`/api/solve` 主线程轻量准备后由 worker 完整门禁拒绝（或主线程 `prepareSolveRequest` 见到 `derived === undefined` 直接拒绝），骨架兜底几何绝不进入任何求解输入。
3. 后续演进（独立任务，不在本次破坏结果映射）：视口骨架几何可逐步迁移为纯文档直出显示模型；本次先把“导荷失败不影响骨架显示 + 编辑不跑导荷几何”稳定落地，避免分析前后段数跳变。

### 四、按需主动「导荷/模型预检」通道（第三步）

1. 新增只读端点 `POST /api/struct/load-transfer/check`（只读、不替换文档、不写撤销栈）与只读 AI 工具 `struct.check_load_transfer`：
   - 输入可选 `{ caseNames?: string[] }`（缺省检查当前文档全部工况）；返回 `{ ok, documentErrorCount, loadTransferWarnings, derivationOk, derivationError?, elementCount?, nodeCount? }` 与摘要；
   - 内部运行完整导荷预检（强制 `deferLoadTransferGeometry: false`）+ 候选派生诊断（在独立 worker 或隔离派生调用中执行，结果不写入工作台派生缓存，不把骨架预览 IR 暴露给求解）。
2. 工具注册遵循 `AGENTS.md` §8：同步工具手册 `docs/ai-tools/*.md`、系统提示词按需补充并通过 `check:ai-tools`。

## 3. 被否方案

- **从公开 `validateProjectDocumentV8` 默认行为中直接删除导荷预检**：破坏 `validate-member-segments.test.ts` 等现有契约测试与 ADR-0077 的公开保证。改为显式 `deferLoadTransferGeometry` 选项 + workbench 内部分通道。
- **把编辑快速校验结果缓存直接给 `check()` / `run()` 复用**：会让编辑后未重算完整校验的文档绕过导荷冲突门禁。两套缓存物理分开。
- **把骨架兜底 IR 写回 `ctx.structAnalysis` 工作台派生槽供求解使用**：会让求解在缺导荷的情况下静默少荷载，违反 ADR-0018 与 fail-closed 铁律。严禁。

## 4. 关联

- [ADR-0017](0017-struct-core-and-specializations.md)、[ADR-0018](0018-norm-checks-as-plugins.md)、[ADR-0077](0077-general-surface-load-transfer.md)、[ADR-0095](0095-lazy-load-combinations.md)、[ADR-0096](0096-bridge-design-suite-architecture.md)
- [ADR-0098](0098-sap-u2f-load-transfer-module.md)（U2F 导荷模块：与本文档配套解决 U2F 网格导荷的力学实现）
