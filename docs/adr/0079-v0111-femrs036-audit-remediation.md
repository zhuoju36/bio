# ADR-0079：v0.1.11+ 与 fem-rs 0.3.6 跨仓代码审计缺陷定性与分批修复契约

- **状态**：提议（按 4 批次推进修复）
- **日期**：2026-12-25
- **影响**：`fem-rs`（`fem-core`、`fem-wasm`、`fem-cli` sidecar v2、`docs/sidecar-protocol-v2.md`）、`bio-struct-analysis`、`bio-struct-model`、`bio-struct-solver-femrs`、`bio-plugin-norm-cn`、`bio-plugin-{steel,concrete,aluminum,timber}-design`、`bio-plugin-struct-workbench`、`bio-plugin-struct-drawings`、`bio-plugin-bim`、`bio-viewport`、`bio-ui`、`examples/bio-demo-web`、`docs/legal/publish-intent.json`。**不改变文档格式版本，不改变已验证的基础线性静力/模态/RSA 数值公式。**
- **关联**：[ADR-0075](0075-response-spectrum-envelope-and-modal-forces.md)（反应谱包络与逐模内力）、[ADR-0076](0076-post-rsa-audit-remediation.md)（第 3 批后审计修复）、[ADR-0077](0077-general-surface-load-transfer.md)（通用面导荷）

---

## 背景

在 [ADR-0076](0076-post-rsa-audit-remediation.md) 之后，远端陆续合入了以下两段大规模变更：

- **`fem-rs`（`74b4cac..ac2fa7c`，v0.3.4 → v0.3.6，50 个文件 / +8.5k 行）**：线性静力多工况一次分解批量求解、刚度指纹校验、逐工况清荷载 fail-closed、`Frame3D` 线性轴向分布荷载、壳板法向压力 setter、B-06 模态收敛参数与 B-08 逐模端力上限配置。
- **`bio`（`64a91ff3..2611970e`，v0.1.5 → v0.1.11+，379 个文件 / +34.9k 行）**：ADR-0077 通用面导荷与虚面切分、B-05 宿主特化注册表、B-06 模态收敛参数全链路与模态复用、B-09 组合级 RSA 合成规则（`srss` / `srss-0.85`）与频遇类别、`norm-cn` 自动组合升级、混凝土双偏压柱与二阶效应 $C_m$-$\eta_{ns}$、钢结构大模范围保护与混合 S5、三维视口背景偏好与 PNG 截图、以及全新结构体系构成图绘图插件 `bio-plugin-struct-drawings`。

对全部 429 个变更文件执行 5 路并行代码审计并逐行核实源码后，共确认 **1 项 Critical（P0）、20 项 High（P1）、19 项 Medium（P2）及 12 项 Low（P3）** 真实缺陷或契约缺口。本 ADR 固化全部缺陷的根因、不变量契约与 4 批次修复顺序，作为后续逐批修复与回归验收的唯一基线。

---

## 决策与不变量契约

### 1. 前端工作台、构成图新插件与视口 UI（Batch 1）

- **反应谱工况对话框保存阻断（P0）**：`packages/bio-plugin-struct-workbench/client/case-dialog.js` 中 `specFromDraft()` 的 `response-spectrum` 分支不得引用未定义的 `push`；`validateMassSourceSelection` 仅在 `caseDraftErrors()` 的 `response-spectrum` 与 `time-history` 分支调用。
- **结构体系构成图 PNG 导出与真实截面外轮廓（P1）**：
  - `packages/bio-plugin-struct-drawings/client/png.js` 必须按 `(typeof urlApi === 'object' || typeof urlApi === 'function')` 判断 `globalThis.URL`，避免浏览器永远退回超大 `data:` URL；并在 `finally` 释放离屏 Canvas 像素缓冲，错误消息不重复叠加外层前缀。
  - `packages/bio-plugin-struct-drawings/client/composition.js` 的 `sectionBoxFor()` 必须严格按 v8 `SectionPart` 字段映射外接尺寸：`I`/`tee`/`channel`/`zed` 取 `flangeWidth × height`，`circle-tube` 取 `outer × outer`，`rect-tube` 取 `outer × (height ?? outer)`，`angle` 取 `legB × legA`。
  - 构成图对话框（`composition-dialog.js` / `ui.js` / `download.js` / `settings.js`）必须修复：长文件名截断保留扩展名、异步 `generate`/`exportPng`/`loadDocument` 快照参数与 `closed` 守卫、空字符串数值输入拒绝 `Number("") === 0` 静默回填、`injectStylesOnce` 释放样式引用计数、极大坐标 `Infinity` 拦截与统计表/有效图层同源；同步补录 `docs/legal/publish-intent.json` 并在 `package.json` `files` 排除 `client/test`。
- **视口背景、截图与 UI 原语**：
  - `bio-plugin-bim/client/viewport-panel.js` 的默认背景配置改为动态读取当前 `--bio-bg` 与 tone，保证切换主题后「恢复默认」不出现浅/深色错位。
  - `bio-plugin-struct-workbench/client/load-editor-dialog.js` 合并 `'load.transfer.target'` 与 `'load.transfer'` 校验态，防止后者覆盖前者红框。
  - `bio-viewport/src/screenshot.ts` 使用 `window.Image` 并清理回调与大尺寸离屏 Canvas；`bio-ui/src/primitives.ts` 的 `ColorInput.update()` 优先走 `syncDraft()` 避免输入大写 Hex 时被立即改写。

### 2. `fem-rs`、Sidecar 会话与宿主求解生命周期（Batch 2）

- **`fem-rs` 内核与协议契约（P1/P2）**：
  - 模态参数校验下沉至单一事实来源 `crates/fem-core/src/modal.rs` 的 `solve_modal_inner`：`num_modes >= 1`、`tol.is_finite() && tol > 0.0`、`max_iter >= 1`、`n_massed > 0`，非法返回 `FemError::InvalidOptions` / `FemError::Invalid`，禁止 `max_iter == 0` 返回随机振型或 `num_modes == 0` 静默夹紧。
  - Sidecar v2 的 `ModelEntry` / `ResultEntry` 增加单调递增 `load_epoch: u64`（每次 `model.update` 应用变更时递增）；`handle_query` 检测到 `source.load_epoch != model.load_epoch` 返回 `invalid_query`，禁止旧位移混用新荷载/温度/预应变状态。
  - `fem-wasm` 的 `solveModalWithOptions` / `solveModalWithForcesWithOptions` 将 `num_modes` 改为 `f64` 校验整数与正区间，错误统一走 `to_js_error(FemError::InvalidOptions(...))` 带 `[INVALID_OPTIONS]` 前缀。
  - Sidecar v2 协议为 `maxForceScalars` 补齐能力位（或纳入 `modal.solver-options` 契约）并修正 `docs/sidecar-protocol-v2.md` §3.2 的 `model.load-update` 与 `linear.reuse-factor` 描述；`modal.rs` 标量上限采用 `checked_mul` + CSR 偏移 `u32::try_from` 防护。
- **`bio-struct-solver-femrs` 进程与会话安全（P1/P2）**：
  - `FemrsSidecarV2Client` 在 `spawn` 后立即为 `child.stdin` 挂载 `'error'` 监听防止 `EPIPE` 崩溃进程。
  - `shutdown()` 入口立即置 `#disposed = true`，仅在活动已就绪连接上直发 `shutdown` 帧（绝不调 `ensureStarted()` 反向拉起进程）；`childHasExited` 对 `child.pid === undefined` 直接返回 `true` 消除 `ENOENT` 2 秒悬挂。
  - `FemrsNativeBackend.ensureReady()` 检测到死会话立即重启并刷新 `#info`；`solve()` 在确认会话存活后再读取 `maxOpsPerChunk` 与 `features`；句柄绑定 RPC 传入 `expectedSession`，中途崩溃立即抛 `sidecar-crashed` 而不向新进程发送旧 `modelId`/`resultId`。
  - `FemrsSolver` 将 `#solveInProgress` 互斥保护扩展到全部公有求解入口（`solve` / `solveCase` / `solveChain` / `solveStaged`），并按单工况依赖闭包收窄能力需求、`analysisOptions.modal === null` 保持校验/求解一致。
- **宿主服务端与结果一致性（P1/P2）**：
  - `solve-worker.ts` 与 `solve-sidecar.ts` 将 `assertSolveSpecializations` 纳入 `service.close()` 清理保护，杜绝启动失败泄漏原生子进程。
  - `solve-worker-runner.ts` / `solve-sidecar-runner.ts` 在正常关闭退出时跳过 `killNativeProcessBestEffort`，消除 PID 复用误杀风险（强杀仅用于超时/崩溃路径并校验进程组/身份）。
  - `server.ts` 所有依赖 `respondSolveInProgress` 的写路由在 `await readBody` **之后**同步复检；`/api/tools/call` 对写类 `struct.*` 工具前置求解锁检查。
  - `result-merge.ts` 的 `mergeRunsDetailed` 按合并后状态清理已成功工况的旧失败记录与已算出组合的 `combination-skipped`，避免 `saveRunFragment` 写盘后重启“复活”旧错。
  - `server.ts` `POST /api/struct/combinations/generate` 补齐 `recordEditRequest` 入撤销栈；`workbench.ts` `deleteCaseResults` 补齐 `annotateRun` 刷新 `complete`/`runSummary`；B-05 宿主特化注册表补齐 `save-as`、`struct.open`、`struct-edit`、`dxf-import`、`s2k-import`。

### 3. 几何派生、B-09 组合规则与全量验算性能（Batch 3）

- **钝角三角形双向导荷守恒（P1）**：`bio-struct-model/src/derive.ts` 的三角形双向导荷不得因形心投影越出短边而截断面积；改用内心 / `clipTransferPolygon`（或保证面积精确守恒的图式），确保任意凸三角形总力与不变量恒成立。
- **非线性框架 `target: 'frames'` 面导荷统一（P1）**：`derive.ts` 对 `frame3d` / `frame3d-corotational` / `frame3d-plastic` 统一记录单段 `elementRatios`，并放行 `frame3d-corotational` 的虚面折点切分（与 `element-types.ts`、`validate.ts` 一致）。
- **跨中荷载索引化（P1）**：`bio-struct-analysis/src/element-span-loads.ts` 提供一次预构建索引 `createSpanLoadIndex(document, model)`，四大设计插件在构件循环外构建，消除 $O(E^2 \cdot C)$ 全表扫描瓶颈。
- **B-09 与校验器契约闭环（P2）**：
  - `combination-response-spectrum-rule.ts` 对 `srss` 补齐来源方向互异校验（禁止同向 RSA 正交合成）。
  - `combinations.ts` 的 `validateCombinationGeneration` 补齐 `category` 与 `responseSpectrumRule` 校验。
  - 将非矩形双向板（`two-way`/`auto`）内部折点提取下沉为 `bio-struct-analysis` 共享纯函数，消除 `validate-document.ts` 与 `derive.ts` 口径分叉。

### 4. 中国规范组合与四大设计插件（Batch 4）

- **`bio-plugin-concrete-design`（P1/P2）**：
  - `flexure.ts`：小偏心区（$N > \xi_b \alpha_1 f_c b h_0$）改用 GB 50010 6.2.17-1/6.2.17-2 精确联立求 $\xi \in [\xi_b, h/h_0]$（约束 $-f_y' \le \sigma_s \le f_y$），禁止分母变号回退 `large()`，修复 `ξ > β1` 截断缺轴力平衡问题；双向偏压二分法按纯弯上界收缩初始区间并改用相对容差避免近纯弯失精度/`skipped`；在 `notes` 明确披露 6.2.21 两对边最外排配筋前提。
  - `secondOrder.ts` / `design.ts`：跨间横向荷载柱（`hasSpanLoad`）按 $C_m = 1.0$ 与跨内最大弯矩计算 $\eta_{ns}$；纯轴压/极小偏心细长柱补齐 GB 50010 §6.2.15 稳定系数 $\varphi$ 或对 $N \cdot e_a$ 施加二阶放大；支持柱计算长度系数（$K_x, K_y$）并在 `notes` 披露当前 $l_c/\mu_l$。
  - `checks.ts`：柱抗震斜截面受剪剪跨比 $\lambda$ 使用同一套未乘不同 $\gamma_{RE}$ 的弯剪比，仅对受剪需求乘 $\gamma_{RE,\text{shear}}$；`CHECK_SKIP_CATEGORIES` 补充 `'gb50010-2010.6.2.21': 'biaxial'`。
- **`bio-plugin-norm-cn`（P1/P2）**：
  - `combinations.ts`：`inferGeCoefficient` 尊重显式 `[类别=...]` 标签，不再被原始名称关键词反向覆盖；`inferLiveCategory` 明确功能房间优先于泛化“屋面”；基本组合按 GB 50009 §5.3.1 / GB 55001 §4.2.5 互斥屋面活荷载与雪荷载。
  - 区分竖向（Z 向）RSA 工况方向，补充或明确披露恒载有利组合（`1.0D+1.5W`、`1.0GE+1.4E`）与风主导标准组合；`CombinationBuilder.addCase` 合并系数经 `roundCoefficient` 并删除归零项。
- **`bio-plugin-steel-design` & `bio-plugin-timber-design`（P1/P2/P3）**：
  - `steel-design/src/flow.ts`：控制判据从控制站/组合的 `checksInPath.get(governing.checkId)` 读取；区分控制站 8.4.1 短路与其他站 S5 提示，避免截断 7.x 主路径。
  - `steel-design/src/{design,query,report}.ts`：自动轴心角色判定补齐弯曲应力绝对噪声底；`facetsOf`/`report.ts` 优先读 `governing.status`（尊重 `dcLimit < 1`）并过滤 `isOutOfDomainDc` 哨兵；`report` 导出增加逐站表行数上限防 OOM；`client/panel.js` 进度框有失败构件传 `'warn'` tone。
  - `timber-design/src/design.ts`：包络组合 `inputs.envelope.branches[]` 对齐透传各支内力 `forces`。

---

## 缺陷总表与批次归属

| 编号 | 严重级 | 批次 | 仓库 / 位置 | 缺陷摘要 |
|---|---|---|---|---|
| A-01 | P0 | 1 | `bio` `bio-plugin-struct-workbench/client/case-dialog.js:1506-1508` | `specFromDraft` 误引用未定义 `push`，保存任意反应谱工况必炸 `ReferenceError` |
| A-02 | P1 | 1 | `bio` `bio-plugin-struct-drawings/client/png.js:83-89` | `typeof globalThis.URL === 'object'` 恒假，浏览器永远退回超大 `data:` URL |
| A-03 | P1 | 1 | `bio` `bio-plugin-struct-drawings/client/composition.js:334-368` | `sectionBoxFor` 不认 v8 `flangeWidth`/`outer`/`legA`/`legB`，标准钢截面外轮廓严重失真 |
| A-04 | P2 | 1 | `bio` `bio-plugin-struct-drawings/client/{composition-dialog,download,settings,ui}.js` | 长文件名截断扩展名、异步导出/生成缺快照与 `closed` 守卫、空输入变 `0`、样式引用计数泄漏 |
| A-05 | P2 | 1 | `bio` `bio-plugin-bim/client/viewport-panel.js:758-780` | 视口默认背景静态快照，切换主题后「恢复默认」清屏色与浮层 tone 错位 |
| A-06 | P3 | 1 | `bio` `load-editor-dialog.js` / `screenshot.ts` / `primitives.ts` / `struct-drawings` 打包 | 重复绑定清红框、大离屏 Canvas 释放、ColorInput 大写被改写、极值 `Infinity`、`publish-intent` 与 `files` |
| A-07 | P1 | 2 | `fem-rs` `fem-core/src/modal.rs:332-368`, `sidecar_v2/results.rs:691-718` | 模态收敛参数在内核与 Sidecar 入口缺校验：`maxIter=0` 出随机振型、`tol<=0/NaN` 错判、`numModes=0` 静默夹紧 |
| A-08 | P1 | 2 | `fem-rs` `fem-cli/src/sidecar_v2/mod.rs:281-293, 1332-1385` | `model.update` 改荷载后未校验 `resultId` 代次，派生 `query` 静默混用旧位移与新荷载/温度/预应变 |
| A-09 | P2 | 2 | `fem-rs` `fem-wasm/src/lib.rs:63-103, 3630-3659`, `sidecar_v2/results.rs:359-378`, `docs/sidecar-protocol-v2.md` | WASM B-06 缺错误码前缀与 `num_modes: u32` 回绕；B-08 `maxForceScalars` 缺能力位、协议文档漏/错位、`checked_mul`/CSR 上界 |
| A-10 | P1 | 2 | `bio` `bio-struct-solver-femrs/src/sidecar-v2-client.ts:248-256, 466-475` | 未监听 `child.stdin` `'error'`，`EPIPE` 引发未捕获异常崩溃进程 |
| A-11 | P1 | 2 | `bio` `bio-struct-solver-femrs/src/backend-native.ts:413-419, 554-610` | 会话失效后 `ensureReady` 滞留旧 PID、`maxOpsPerChunk`/`features` 重启前读取、多步 RPC 中途静默重启误发旧句柄 |
| A-12 | P1 | 2 | `bio` `bio-struct-solver-femrs/src/sidecar-v2-client.ts:665-686, 392-435` | `shutdown()` 通过 `#request` 可能反向拉起新进程；`ENOENT` 启动失败悬挂 2 秒 |
| A-13 | P2 | 2 | `bio` `bio-struct-solver-femrs/src/solver.ts:1302-1352, 4145-4147`, `validate.ts:1712` | `#solveInProgress` 漏覆盖 `solveCase`/`solveChain`/`solveStaged`；单工况能力推导过粗；`modal: null` 抛 `TypeError` |
| A-14 | P1 | 2 | `bio` `examples/bio-demo-web/src/solve-{worker,sidecar}-runner.ts` | 正常退出与回退 WASM 后仍无条件 `kill(nativePid)`，存在 PID 复用误杀风险 |
| A-15 | P1 | 2 | `bio` `examples/bio-demo-web/src/solve-{worker,sidecar}.ts` | 启动期 `assertSolveSpecializations` 失败早于清理守卫，泄漏已拉起的原生子进程 |
| A-16 | P1 | 2 | `bio` `examples/bio-demo-web/server.ts:10275, 10509`, `struct-tools-edit.ts:149` | 求解并发守卫在 `await readBody` 前存在 TOCTOU；AI 写工具未阻断后台求解期并发修改 |
| A-17 | P1 | 2 | `bio` `bio-plugin-struct-workbench/src/result-merge.ts:145-156` | `mergeRuns` 对 `problems` 无条件并集，落盘重启后“复活”已成功工况与已补算组合的历史错误 |
| A-18 | P2 | 2 | `bio` `server.ts:10286`, `workbench.ts:991`, `document-api.ts:542`, `struct-tools-project.ts:678` | 生成组合漏入撤销栈；`deleteCaseResults` 未刷新 `complete`/`runSummary`；B-05 特化注册表遗漏 5 处入口 |
| A-19 | P1 | 3 | `bio` `bio-struct-model/src/derive.ts:7890-7925, 8031-8034` | 钝角三角形双向导荷形心投影越界截断面积，合力不守恒触发派生抛错 |
| A-20 | P1 | 3 | `bio` `bio-struct-model/src/derive.ts:13280-13288, 13574` | 非线性框架单段漏写 `elementRatios` 抛内部缺陷错；拒绝 `frame3d-corotational` 虚面折点切分 |
| A-21 | P1 | 3 | `bio` `bio-struct-analysis/src/element-span-loads.ts:159-216` | 四大设计插件逐单元线性扫全表 `elementLoads`，形成 $O(E^2 \cdot C)$ 性能瓶颈 |
| A-22 | P2 | 3 | `bio` `bio-struct-analysis/src/{combination-response-spectrum-rule,combinations,validate-document}.ts` | `srss` 漏校方向互异；`validateCombinationGeneration` 漏校 `category`/`responseSpectrumRule`；非矩形双向板切分校验与派生分叉 |
| A-23 | P1 | 4 | `bio` `bio-plugin-concrete-design/src/flexure.ts:305-341, 442-454, 515-541` | 小偏心 `6.2.17-8` 分母变号误回退大偏心、`ξ > β1` 缺轴力平衡；双向偏压近纯弯二分失精度；未披露 6.2.21 配筋前提 |
| A-24 | P1 | 4 | `bio` `bio-plugin-concrete-design/src/{secondOrder,design}.ts` | 跨间横向荷载柱与纯轴压细长柱二阶效应豁免失效；计算长度 $l_c$ 硬编码 `1.0L` 且未披露 |
| A-25 | P1 | 4 | `bio` `bio-plugin-concrete-design/src/checks.ts:742-747, 1079-1106`, `design.ts:761` | 柱抗震受剪剪跨比 $\lambda$ 混用受压/受剪 $\gamma_{RE}$ 偏不安全；`CHECK_SKIP_CATEGORIES` 漏 `6.2.21` |
| A-26 | P1 | 4 | `bio` `bio-plugin-norm-cn/src/combinations.ts:513-532, 951, 1030, 1141-1150` | `[类别=...]` 无法覆盖 `ψge`；基本组合同时叠加屋面活载与雪载；竖向 RSA/有利恒载/风主导标准组合缺口；系数合并未舍入 |
| A-27 | P1 | 4 | `bio` `bio-plugin-steel-design/src/{flow,design,query,report}.ts`, `client/panel.js`, `timber-design/src/design.ts` | `flow.ts` 取首站误报状态与混合 S5 断链；轴心判定缺噪声底；`dcLimit`/哨兵不一致与报告无规模保护；`panel` tone 与 `timber` 包络内力 |

---

## 实施计划与验收标准

1. **Batch 1（P0 止血 + 构成图插件 + 视口 UI，A-01 ~ A-06）**：
   - 修复反应谱工况保存崩溃、`struct-drawings` PNG/截面/竞态/样式泄漏/文件名、`bim` 主题恢复默认与 4 项 Low。
   - 验收：`bio-plugin-struct-workbench`、`bio-plugin-struct-drawings`、`bio-plugin-bim`、`bio-viewport`、`bio-ui` 相关单测全绿，`check-legal.mjs` 通过。
2. **Batch 2（`fem-rs` + `bio` 求解器与宿主生命周期，A-07 ~ A-18）**：
   - 跨仓先修 `fem-rs`（`modal.rs`、`sidecar_v2`、`fem-wasm`）跑 `cargo test`，再修 `bio-struct-solver-femrs`、`bio-plugin-struct-workbench` 与 `examples/bio-demo-web` 并跑对应单测。
3. **Batch 3（几何派生 + B-09 + 性能索引，A-19 ~ A-22）**：
   - 修复钝角三角形双向导荷、非线性框架 `elementRatios`、`createSpanLoadIndex` 索引化及 B-09/校验器一致性，补齐回归与性能基准测试。
4. **Batch 4（中国规范与四大设计插件，A-23 ~ A-27）**：
   - 修复混凝土小偏心/二阶效应/抗震剪跨比、`norm-cn` 组合口径、`steel-design` 流程图/报告保护与 `timber-design` 对齐，四插件全套单测全绿。

---

## 备选方案与权衡

- **一次性大合入 vs 4 批次独立提交**：429 个文件的审计缺陷横跨 Rust 内核、TS 求解适配器、几何派生、中国规范与浏览器绘图 UI；一次性修改极易耦合回退。按依赖分层（前端止血 → 求解核与进程生命周期 → 几何与组合契约 → 规范设计插件）逐批提交验证，每批可独立审查与回滚。
- **三角形双向导荷采用内心/角平分线 vs 截断修正**：内心/角平分线与四边形 `clipTransferPolygon` 的“最近边”几何口径完全统一，且严格保证所有凸三角形 cell 落在对应边正交条带内，避免特殊分支补丁。
