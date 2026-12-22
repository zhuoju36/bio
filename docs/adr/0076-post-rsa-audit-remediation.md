# ADR-0076：第 3 批后代码审查缺陷定性与分批修复契约

- **状态**：提议（待分批修复）
- **日期**：2026-12-22
- **影响**：`fem-rs`（`fem-core`、`fem-wasm`、`fem-cli` sidecar v2、`docs/sidecar-protocol-v2.md`、`.github/workflows/release-native.yml`）、`bio-struct-analysis`、`bio-struct-model`、`bio-struct-orchestrator`、`bio-struct-solver-femrs`、`bio-plugin-{steel,concrete,aluminum,timber}-design`、`bio-plugin-norm-cn`、`bio-plugin-struct-multistory`、`examples/bio-demo-web`、`bio-plugin-struct`、`bio-plugin-struct-workbench`、`bio-plugin-speech`、`bio-plugin-ai`、`bio-desktop`、`bio-updater`、`.github/workflows/integration-wasm.yml`。**不改变文档格式版本 `v9`，不改变模态特征值求解与 SRSS / CQC / ABS 基础谱组合公式。**
- **关联**：[ADR-0021](0021-sign-conventions.md)（SAP2000 符号约定）、[ADR-0024](0024-load-cases-as-analysis.md)（工况与组合）、[ADR-0073](0073-cable-catenary-upgrade.md)（悬链线索升级）、[ADR-0074](0074-struct-result-unified-deformation-view.md)（统一结果与变形视图）、[ADR-0075](0075-response-spectrum-envelope-and-modal-forces.md)（反应谱包络与逐模内力）、`fem-rs` ADR-0001（`CatenaryCable`）

---

## 背景

第 3 批修复推送后，远端合入了以下两段提交：

- **`fem-rs`**：`97b4ce1..74b4cac`（6 个提交，25 个文件），核心为逐模单元内力与支座反力恢复、非线性步荷载因子/位移暴露、以及移除 macOS x64 原生构建。
- **`bio`**：`cc0f7fe7..64a91ff3`（16 个提交，300 个文件），核心为统一每工况结果视图、反应谱（RSA）幅值与 `±RSA` 包络组合、四大专业设计插件及 `norm-cn`/`multistory` 适配、`export-csv` 扩展、`auto-surface` 自动成面、`bio-plugin-speech` 与语音输入、桌面端内置 `npm` 打包与麦克风权限。

对上述全部已提交代码（排除本地第 4 批未提交改动）执行了 5 路并行代码审查并逐项核对源码后，共确认了一批**力学计算失真、运行时崩溃、WASM/原生不一致、安全边界绕过及 UI/导出错位**缺陷。由于并发子代理在执行修复期间触发 `429 RESOURCE_EXHAUSTED` 配额中断，本 ADR 先固化所有已核实缺陷的**根因、不变量契约与分批修复顺序**，作为后续实现与验收的唯一基线。

---

## 决策

### 1. RSA 包络组合必须拆分为 `S ± R`，禁止把非平衡 `min/max` 端力当作静力状态

- `combineCaseResultsWithResponseSpectrum` 在内核原始 12 元组上逐分量计算 `min = S - R`、`max = S + R`（`R >= 0`）。由于 `sectionForcesFromTuple` 对 `i` / `j` 端取反号（如 `i.N = -t[0]`、`j.N = +t[6]`，`i.Mw = -t[5]`、`j.Mw = +t[11]`），直接将 `min`/`max` 输入静力平衡闭合检查与跨内插值必然在力学上失真。
- **不变量**：
  1. 四大专业设计插件（钢/混/铝/木）与 `bio-plugin-norm-cn` 处理 `EnvelopeCaseResult` 时，必须在原始 12 元组上按 `S = (min + max) / 2`、`R = (max - min) / 2` 拆分；**仅对静力均值 `S` 执行跨内平衡采样与闭合检查**，再叠加非负地震幅值包络 `R(x)`。
  2. 交互验算必须覆盖 `N / Mx / My / V` 的控制符号角点（对称截面取 `N ∈ {S_N - R_N, S_N + R_N}` 配 `(|S_M| + R_M)`，非对称/RC 截面覆盖相关符号角点），禁止只检 `min`、`max` 两支。
  3. 依赖端弯矩比/曲率积分的参数（`βmx`、`βmy`、RC 柱长细比 `M1/M2`、木结构挠度积分）在包络组合下必须采用保守口径或显式说明跳过。
  4. `bio-plugin-struct-multistory` 的层间位移角不得对节点级无相位幅值做 `|R_top - R_bot| / h`；在支持逐振型层间位移差 SRSS/CQC 组合前，应对 `EnvelopeCaseResult` 显式跳过或明确采用保守上界 `|u_S,top - u_S,bot| + R_top + R_bot`。

### 2. `fem-rs` 与 `bio-struct-solver-femrs`：单次预加载、口径对齐与能力回退

- 模态逐模力恢复必须通过 `solve_modal_with_forces` 复用同一次 `catenary_reference(model)`，杜绝在 `CatenaryCable + Plastic` 模型上二次预加载导致塑性状态污染。
- 公共入口 `recover_modal_forces` / `recover_modal_forces_with_reference` 必须复用 `solve_modal` 的全部 6 项不支持单元/节点局部轴/MPC 守卫，并检查 `modes` 与 `reference_u` 的有限性。
- Sidecar v2 的 `Link` 端力口径（`force_basis`）必须与 `Link::local_end_forces` 的 SAP2000 局部 `(u, v, w)` 体系一致，协议文档 `docs/sidecar-protocol-v2.md` 与消费方同步。
- Sidecar v2 的 `stepDisplacements` 必须补齐 `out.shape(..., [steps, nDofs])` 并写入协议文档与测试；WASM `ModalForcesJs` 在 `element_forces == None` 时返回空偏移数组并补齐 `numModes` getter。
- `release-native.yml` 在滚动发布 `native-latest` 时必须清理已退役的 `femrs-native-darwin-x64.tar.gz(.sha256)` 资产。
- `bio-struct-solver-femrs` 的 `spectrumModeForcesOf` 必须兼容内核 `elementTypes` 中的 `'catenary-cable'` 对应 Bio IR `'cable'`（对外 `types` 仍保持 `'cable'`）。
- `deriveFemrsRequirements` 在 `policy: 'auto'` 下应将 `'modal.mode-forces'` 纳入原生→WASM 回退判定（旧原生缺少振型力且 WASM 0.3.3 支持时回退 WASM），同时保留显式 `policy: 'native'` 下的优雅降级语义。

### 3. 结构分析核心、编排层与模型层：组合守卫与数据完整性

- `orchestrate.ts` 对 `linear-add` 组合必须拒绝非线性/P-Δ/弧长结果（写入 `combination-skipped`），且已完成工况的 `delete problems[name]` 不得误删同名组合的诊断。
- `validateAnalysisModel`（`validate.ts`）必须与 `validate-document.ts` 对齐，校验 `combination.kind` 与被引用工况类型；同时修正 `validate-document.ts` 中 `combination-srss-non-conservative` 的过期文案。
- `prepareSpectrumModeForces` 在补通用 fallback omission 时必须先判定同 `quantity` 是否已存在，禁止重复条目。
- `cqcRho` 使用 `r = min/max` 消除极端频率比溢出；`combinePerComponent` 补齐 `modeVectors` 非有限值拦截与负二次型诊断。
- `result-combination.ts` 统一使用 `Object.hasOwn` 且同时判 `!== undefined`，避免原型链键名碰撞与 `{ E: undefined }` 崩溃。
- `reverseMemberV8Definition` / 构件端点反转入口需同步处理或显式提示梯形 `LineLoad (q, q2)` 与 `DocumentTimeSeriesLoad.target.end`。

### 4. CSV 导出、结果序列化与 Demo Server 契约

- `export-csv.ts`：全部 6 处节点循环统一改用 `nodeIndexById`（`model.nodes` 索引）替代 `(nodeId - 1) * dofs`；反力分量标签改用 `REACTION_COMPONENT_LABELS`（`RX/RY/RZ/MX/MY/MZ`）；单独 RSA 反力表纳入弹簧支座节点并仅列实际约束/支座自由度，不再把自由转动分量误标为「未恢复」；`stale === true` 判定前置；补全 `validateSpectrumForCsv` 字段校验；覆盖 `frame3d-plastic`（含 `globalEndForces` 回退）。
- `spectrum-results.ts`：`reactionsOversized === true` 时同步省略 `reactionDofs` / `omittedReactionDofs`。
- `serialized-result.ts`：保留 `localEndForcesOmission` 及非线性/P-Δ/弧长收敛与失稳诊断字段。
- `result-case-maps.ts` / `nonlinear-steps.ts`：改用 `Object.create(null)` 或 `setOwn` 防 `__proto__` 污染。
- `document-api.ts`：`envelope-incomplete` / `spectrum-incomplete` 映射 422，`no-exportable-case` 映射 409。
- `frame-stress.ts`：保证同名工况优先于组合（`if (!hasCase && hasCombination)`）。
- `struct-history.ts`：`describeOperation` 补全 `/api/struct/members/batch-create`。

### 5. 工作台与 3D 视口前端语义一致性

- `tables.js`：`spectrumReactionPeak` 过滤平动 DOF（`dof % dofs < 3`）；`envelopeCellText` 保留 `min` / `max` 分支语义不重排、使 `governing` 与位置列一致；`buildResultTable` 在 `notes.push(...rowNotes)` 前先收集全部行级备注。
- `selected-result.js`：`buildResponseSpectrumNodeBody` 访问 `block.raw.every` 前守卫 `block.problem !== undefined`；`buildEnvelopeNodeBody` 补全零反力检查与 `displacements` omission 文案；`buildEnvelopeMemberBody` 避免 `Math.max(...empty)` 返回 `-Infinity` 且为 `cable` 分流到 `globalEndForces`；兼容 TypedArray；修正 `envelopeNotesOf` 三元笔误与 `periodRange` 有限性检查。
- `auto-surface.js`：4-环候选必须通过共面性校验（与 `surface-quality.ts` 同容差 `5e-10`）与非自交检查；优先保留简单环拓扑序（修凹四边形错连）；跳过已有同节点集的 `surface` 构件。
- `viewport.js`：`submitMember` / `submitLinkCreate` / `submitSurface` 在 `reportLocked` 或 `resolved === undefined` 提前返回时必须重置 `drawState`（避免死锁在 `confirming`）；`hasModeOverlay` 必须检查 `modeSourceAvailability === null`；`openSurfacePanel` / `openAutoSurfacePanel` / `fillSelect` 对 `surfaceSections` 做数组守卫。
- `store.js`（视口）/ `result-step.js` / `mode-commands.js`：`hasAvailableResult('deformation')` 检查 `modeSourceAvailability === null`；RSA 工况点内力按钮提示 `no-force-diagram` 而非「请先求解」；未求解的 RSA 工况不启用 `'amplitude'` 下拉项；`applySelectRequest` 仅在 `detail.kind !== 'node'` 时重排 `members`；`caseTypeOf` 缺 `type` 时回退 `caseOutcomeOf`。
- `bio-plugin-struct-workbench/client/store.js` 与 `case-commands.js`：多选分组高亮在视口选择变化时必须清除；`caseEntries` 使用 `combinationRecord` 防止数组索引混入。

### 6. 语音插件、安全边界、桌面端权限与打包

- `bio-plugin-speech` 与 `bio-plugin-ai` 的 `base-url.ts`：用完整 128 位 IPv6 解析器（8×16 位分组，处理 `::` 压缩与点分四段尾部，解析失败 fail-closed）替换正则；当 `allowLocalInsecure === true` 且主机名为 `localhost` 等回环名时允许解析到严格回环地址（仍拒绝 `169.254.169.254` 等非回环私网）；`speech` 端拒绝 `url.search !== ''` 并修正 `SpeechBaseUrlError.code` 为 `'speech-base-url-rejected'`。
- `bio-plugin-speech/src/transcribe.ts`：所有非 2xx 分支取消响应体（`response.body?.cancel()`）；2xx 响应改用流式 `getReader()` 在读取阶段强制 64 KiB 上限，禁止 `await response.text()` 全量缓存后再截断。
- `bio-plugin-ai/client/{panel.js,voice-input.js}`：增加单调递增 `voiceSessionId` 防止异步取消/重启竞态重置 `voiceState` 与泄漏 `MediaStream`；`blobToWav` 按 `maxDurationSeconds` 截断采样点数避免 120s 自动停止因抖动被服务端 400 拒收；`MediaRecorder` `error` 事件释放音轨、阻止重入 `start()`、空 buffer 报可读错误。
- `bio-desktop/src/microphone-permissions.ts`：将 `permission !== 'media'` 由默认放行改为**默认拒绝**，仅白名单放行应用所需权限（如 `'media'` 音频与 `'clipboard-sanitized-write'`），且全部受主窗口 / 主 frame / `appOrigin` 约束。
- `bio-desktop/electron-builder.yml` & `build/entitlements.mac.plist`：补充 macOS 签名 / Hardened Runtime 所需的 `com.apple.security.device.audio-input` entitlement；`stage-desktop.mjs` 安全引用 Windows 含空格路径参数。
- `bio-updater/src/updater.ts`：在 Electron 进程用 `process.execPath` 跑内置 `npm` 时显式设置 `ELECTRON_RUN_AS_NODE: '1'`；相对 `npm_execpath` 先 `resolve`；评估插件安装 `--ignore-scripts`。
- `.github/workflows/integration-wasm.yml`：跳过原因正则锚定到 `# SKIP ` 之后。

---

## 缺陷总表与批次归属

| 编号 | 严重级 | 批次 | 仓库 / 位置 | 缺陷摘要 |
|---|---|---|---|---|
| F-01 | P0 | B | `bio-plugin-{steel,concrete,aluminum,timber}-design` `src/design.ts` / `src/stations.ts` | RSA `min/max` 端力直接做静力平衡闭合必败、跨中轴力抵消、`βm`/长细比/挠度失真 |
| F-02 | P0 | B | `bio-plugin-{steel,concrete,aluminum,timber}-design` `src/design.ts` | 仅验算 `min`/`max` 两支，漏检 `N + Mx + My` 最不利组合角点 |
| F-03 | P0 | B | `bio-plugin-norm-cn/src/strength-checks.ts:331-420, 1983-2019` | 钢受弯强度验算在含自重/跨中荷载的 RSA 包络组合下闭合检查失败跳过 |
| F-04 | P0 | B | `bio-plugin-struct-multistory/src/metrics.ts:222-332` | 层间位移角对无相位 RSA 位移幅值做差，反相振型可算出 `0` |
| F-05 | P1 | A | `fem-rs` `modal.rs:670-689`, `fem-wasm/src/lib.rs:3375-3386`, `sidecar_v2/results.rs:633-638` | `recover_modal_forces` 重复求解 `catenary_reference`，混合塑性单元时污染状态 |
| F-06 | P1 | A | `fem-rs` `sidecar_v2/ops.rs:1581-1587`, `link.rs:196-211`, `sidecar-protocol-v2.md` | 非零长 `Link` 端力为局部 `(u,v,w)`，sidecar 错标 `force_basis: "global"` |
| F-07 | P1 | A | `bio-struct-solver-femrs/src/solver.ts:8404-8411` | 原生 sidecar 返回 `catenary-cable` 与 IR `'cable'` 不匹配，RSA 直接抛错 |
| F-08 | P1 | A | `bio-struct-solver-femrs/src/backend.ts:478` | `deriveFemrsRequirements` 漏 `'modal.mode-forces'`，`auto` 路由静默退化 |
| F-09 | P1 | C | `examples/bio-demo-web/src/export-csv.ts` | 6 处 `(nodeId-1)*dofs` 错位、反力标签错用位移标签、自由转动误标未恢复且漏弹簧节点 |
| F-10 | P1 | C | `bio-plugin-struct-workbench/client/tables.js:463-497, 740-770` | `spectrumReactionPeak` 混入弯矩、`envelopeCellText` 永报 `max`、行级备注在构建前被压入而丢失 |
| F-11 | P1 | C | `bio-plugin-struct-workbench/client/selected-result.js:949-959` | 无 `reactionDofs` 且 `nodeBlockOf` 报错时 `block.raw.every` 抛 `TypeError` |
| F-12 | P1 | C | `bio-plugin-struct/client/auto-surface.js:142-185, 290-349` | 未判共面导致 `batch-create` 整批失败、凹四边形质心排序错连、未去重已有面 |
| F-13 | P1 | C | `bio-plugin-struct/client/viewport.js:7948, 8397, 8930` | 锁定或 `resolved === undefined` 时早退未复位 `drawState`，绘制永久死锁 |
| F-14 | P1 | D | `bio-plugin-{speech,ai}/src/base-url.ts:108-155, 251-279` | IPv6 正则 SSRF 绕过（6to4/NAT64/IPv4-compat/fec0），且 `localhost` 在开白名单时仍被 DNS 拦截 |
| F-15 | P1 | D | `bio-desktop/src/microphone-permissions.ts:82, 95-99` | 非 `media` 权限对任意 origin/frame 无条件放行 |
| F-16 | P1 | D | `bio-plugin-ai/client/{panel.js,voice-input.js}` | 120s 自动停止超长必 400；缺会话代次导致取消后重启竞态与麦克风流泄漏 |
| F-17 | P2 | A | `fem-rs` `sidecar_v2/results.rs:782-813`, `modal.rs:670-709`, `fem-wasm/src/results.rs`, `release-native.yml` | `stepDisplacements` 缺 `shape`/文档/测试；`recover_modal_forces` 缺 6 项守卫与有限性检查；`ModalForcesJs` 偏移/属性不一致；旧 `darwin-x64` 资产未清理 |
| F-18 | P2 | A | `orchestrate.ts`, `validate*.ts`, `solver.ts`, `result-combination.ts`, `store.ts` | 非法组合未拦截、omission 重复、`cqcRho` 溢出、`Object.hasOwn`、构件反转未同步端点荷载 |
| F-19 | P2 | B | 设计插件 `mergeEnvelopeChecks`、`concrete`、`norm-cn`、`multistory` | `skipped`/`pass` 错标主导支、混凝土提前写配筋、未过滤未收敛/`snapThrough`/`nearCritical`/`arc-length` |
| F-20 | P2 | C | `export-csv.ts`, `spectrum-results.ts`, `serialized-result.ts`, `result-case-maps.ts`, `nonlinear-steps.ts`, `document-api.ts`, `frame-stress.ts`, `struct-history.ts` | `stale` 检查时机、`frame3d-plastic`、校验缺项、诊断字段丢失、`__proto__` 防护、状态码与撤销文案 |
| F-21 | P2 | C | `viewport.js`, `store.js`, `result-step.js`, `mode-commands.js`, `workbench/client/{store.js,case-commands.js}`, `selected-result.js` | `modesOmitted` 白屏、RSA 力图误提示、未求解下拉可点、分组高亮泄漏、`surfaceSections` 空值等 |
| F-22 | P2 | D | `transcribe.ts`, `updater.ts`, `electron-builder.yml`, `stage-desktop.mjs`, `integration-wasm.yml`, `base-url.ts` | 响应流无上限与未 cancel、`ELECTRON_RUN_AS_NODE` 与相对路径、macOS entitlement、Windows 引号、`# SKIP` 锚点、`url.search` 拼坏与错误码 |

> **另注（本地第 4 批在途改动）**：本 ADR 之前已修改并留待提交的 4 项修复（`struct-state-cache.ts` `stale` 键、`current-document.ts`/`document.ts`/`server.ts` 磁盘工作区规范 ID 与 400 状态、`selection-ai-tools.js` `linkId` 空文档守卫、`draft-rs/crates/draft-io/src/read.rs` `minor_axis_ratio.is_finite()`）与上表无文件冲突。

---

## 当前落盘状态（2026-12-22）

| 批次 | 仓库/范围 | 当前状态 |
|---|---|---|
| 原第 4 批 | `bio`（9 文件）+ `draft-rs`（1 文件） | 已改完；`bio` 相关单测通过（109+7 通过、1 缺 WASM 跳过），`draft-rs` 编译 `acadrust` 超时中止，待决定提交策略 |
| A 批 | `fem-rs` + `bio-struct-{solver-femrs,analysis,orchestrator,model}` | 0 文件改动（子代理撞 429 中止） |
| B 批 | `bio-plugin-{steel,concrete,aluminum,timber}-design` + `norm-cn` + `multistory` | 0 文件改动（子代理撞 429 中止） |
| C 批 | `examples/bio-demo-web/src/`（8 文件已改）+ `bio-plugin-struct*` 前端 | 部分已改（`document-api.ts`、`export-csv.ts`、`frame-stress.ts`、`nonlinear-steps.ts`、`result-case-maps.ts`、`serialized-result.ts`、`spectrum-results.ts`、`struct-history.ts`），前端与单测未完 |
| D 批 | `bio-plugin-{speech,ai}` + `bio-desktop` + `bio-updater` + `integration-wasm.yml` | 17 文件改动（16 改 + 1 新建 `entitlements.mac.plist`），尚未跑最终单测验收 |

---

## 被否方案

1. **继续把 RSA 组合的 `min`/`max` 元组直接送入设计插件和 `norm-cn` 静力闭合检查，或放宽闭合容差**：放宽容差会掩盖真实静力模型错误，且仍无法修复跨中轴力抵消与 `N + Mx + My` 角点漏检。
2. **让 `deriveFemrsRequirements` 在 `auto` 路由下继续把缺少 `modal.mode-forces` 的旧原生 sidecar 视为完全等价**：这会违反"不静默返回缺端力结果"的契约，浪费已随版本发布的 WASM 0.3.3 能力。
3. **保留 Electron 权限处理器对 `permission !== 'media'` 的默认放行**：违反最小权限原则，使第三方页面或 iframe 获得不必要的系统能力。
4. **用追加正则修补 `isPrivateIpv6`**：IPv6 压缩与嵌入 IPv4 形式组合过多，只能通过 128 位数值解析彻底收敛。

---

## 后果

- **正面**：彻底消除 RSA 包络在设计验算、规范条文和层间位移中的静默失真；统一 WASM 与原生 sidecar v2 在悬链线/Link/模态力/非线性步上的契约；堵住语音 SSRF 与 Electron 权限边界漏洞；消除工作台与 CSV 导出中的错位、漏报和崩溃。
- **代价与风险**：
  - 拆分 `S ± R` 与多角点验算会增加设计插件与 `norm-cn` 在 RSA 组合下的单元测试工作量（需补齐真实 `combineCaseResultsWithResponseSpectrum` 输出用例，禁止继续手写自平衡假包络）。
  - `bio-plugin-struct-multistory` 在未完成逐振型层间位移差组合前，对 RSA 组合将跳过或标明上界。
  - 修复过程中需注意不要误改或覆盖本地已有的第 4 批、C 批及 D 批改动。
