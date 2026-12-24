# ADR-0075：反应谱结果——工况幅值、含 RSA 组合的 ± 包络与逐模内力恢复

- **状态**：已接受（实施完成）
- **日期**：2026-12-21
- **实施完成**：2026-12-22
- **影响**：`fem-rs`（模态逐模内力 / 支座反力恢复及 wasm、原生 sidecar 协议）、`bio-struct-analysis`（`SpectrumOutcome`、组合结果、包络类型）、`bio-struct-solver-femrs`（反应谱内力与组合输入）、`bio-struct-orchestrator`（含 RSA 的 `linear-add` 组合）、`examples/bio-demo-web`（结果序列化）、`bio-plugin-struct` / `bio-plugin-struct-workbench`（store、工况选择、阶次 / 步、视口、结果表 / 面板、导出）、测试与文档。**不改变文档格式版本、不改变模态特征值求解与 SRSS / CQC / ABS 的谱组合公式。**
- **关联**：[ADR-0024](0024-load-cases-as-analysis.md)（工况与组合）、[ADR-0074](0074-struct-result-unified-deformation-view.md)（统一结果页；本 ADR 补齐其反应谱边界）、[ADR-0021](0021-sign-conventions.md)（符号约定）

## 背景

用户要求把反应谱（RSA）结果纳入同一结果页，并在 A / B 两个方案中选择 **完整 B**：不仅显示位移幅值，还要显示带符号的包络变形和包络力。ADR-0074 已完成每工况 `cases` 判别联合与统一变形视图，但明确把 `response-spectrum` 留在边界外：

- 当前 `SpectrumOutcome` 只有位移幅值：
  - `byDirection[i].combos` 与 `combined` 都是**非负幅值**；
  - 没有逐模单元内力、没有支座反力、没有 signed min/max；
  - 类型注释明确说明“平台不做符号恢复”。
- `serialized-result.ts` 当前跳过 `response-spectrum`，`/api/solve` 与 `/api/struct/state` 都不下发 RSA 工况；
- 编排层组合路径只接受静力类结果，含 RSA 的 `linear-add` 会被跳过；`srss` 组合也尚未实现；
- 现有 `CaseResult` 与 `combineCaseResults` 是单值语义；`envelope` 组合只产生“单支主导值”，放不下完整的 min/max 两支。

### SAP2000 对标

完整 B 需要按 SAP2000 的真实口径实现，而不是把 RSA 幅值直接当作带符号变形：

1. 反应谱工况对每个响应量产生**一个正幅值**（每个方向的模态组合，再做方向组合）。RSA 本身不提供“发生时刻”、相位或各响应量的相关性；同一工况在不同方向上的变形形状还可能相同。
2. 对**包含 RSA 的荷载组合**，每个 RSA 响应量按范围 `[-M, +M]` 处理：与静力项 `P` 组合后，每个分量分别得到 `min = P − M`、`max = P + M`。显示时对每个分量取绝对值较大的一支，因此变形包络可能不代表任何单一时刻，甚至相邻节点的符号不一致。
3. SAP2000 的显示帮助对 Envelope 明确警告：变形的每个自由度取 min/max 中绝对值较大者，“may not correspond to any particular state”。CSI 知识库也直接指出：含 RSA 的组合“deflected configuration is meaningless since displacement sign convention is lost during modal combination”。
4. 逐模态响应贡献通过 `Display > Show Tables > Analysis Results > Structure Output > Modal Information > Response Spectrum Modal Information` 查看；独立 RSA 工况不提供一个有物理意义的带符号变形图。
5. von Mises 等需要多个分量同时对应的派生应力不在 RSA 结果中绘制；设计按分量的力包络使用。

参考：[Response-spectrum analysis FAQ](https://wiki.csiamerica.com/pages/viewpage.action?pageId=9537938)、[Show Deformed Shape](https://docs.csiamerica.com/help-files/sap/Menus/Display/Show_Deformed_Shape.htm)、[Load combination FAQ](https://web.wiki.csiamerica.com/wiki/pages/viewpage.action?pageId=2016535)、[Deflected configuration](https://wikicsiamerica.atlassian.net/wiki/spaces/kb/pages/2005292/Deflected+configuration)。

## 决策

### 1. RSA 工况保持正幅值，不伪造符号

- `SpectrumOutcome` 保留现有非负位移幅值；新增**正幅值**的单元端力与支座反力结果（逐方向与多方向合成）。这些是响应谱的幅值量，不能直接当作带符号的静力结果使用。
- 逐模内力由内核恢复后，在 TS 层用与位移相同的 SRSS / CQC / ABS 方法组合；方向组合与位移使用同一组 `directionalFactors`。
- 内核能力、结果结构与缺口必须显式：
  - 端力表沿用与静力结果相同的 CSR 布局、`elementIds`、`bases`、`types`，但**独立类型**表明其 `values` 是幅值；
  - 某类单元或某个结果量无法恢复时，返回明确的“未提供 / 原因”，不得补零或伪造力包络。
- RSA 工况本身**不画缩放变形**。结果页可以展示幅值云图、位移 / 内力幅值表和响应谱摘要，但不能把正幅值伪装成协调变形。
- 带符号的 min/max 包络只存在于含 RSA 的组合中（见第 2 条）。如用户需要查看带符号包络，应通过一个包含该 RSA 工况的 `linear-add` 组合查看。

### 2. 含 RSA 的组合按区间双值生成 min/max

- 本 ADR 先只允许 RSA 参与 **`linear-add`** 组合；其它组合 type（`absolute-add`、`envelope`、`srss`）引用 RSA 时显式报错，待单独定义语义。理由：`linear-add` 是 SAP2000 ±RSA 组合的直接对应；其它 kind 的 RSA 语义无法在不改变既有定义的情况下唯一推出。
- 对一个组合，按每个响应分量分别计算：
  - `S`：所有非 RSA 来源按 `linear-add` 的静力线性组合；
  - `R`：所有 RSA 来源的幅值按组合系数绝对值的和，`R = Σ |fᵢ|·Mᵢ`（多个 RSA 来源按幅值相加，形成保守的区间）；
  - `min = S − R`、`max = S + R`。
- RSA-only 组合也走同一公式：`min = −R`、`max = +R`。当某分量的 `min` / `max` 绝对值相等时，显示用的 `governing` 取 `max`（确定性约定）。
- 组合结果用新的双值包络类型表达，而不是把 min/max 硬塞进单值 `CaseResult`：
  - `EnvelopeCaseResult`（名称以实现为准）包含 `min`、`max` 两支 `CaseResult` 形状，以及按分量取绝对值较大一支的 `governing`；
  - `min` / `max` 都是**逐分量**的极值表，不要求来自同一个物理状态；`governing` 是显示 / 变形 / 内力图使用的单支；
  - `SolveResult.combinations` 与序列化结果的 `combinations` 值类型改为 `CaseResult | EnvelopeCaseResult`；
  - 静力-only 组合保持 `CaseResult`，不凭空加包络字段。
- 约束校验 / 结果选择器 / 导出 / 客户端必须把 `EnvelopeCaseResult` 当作独立结果类型处理，不能静默当成普通静力组合。

### 3. 逐模内力与支座反力恢复

- 在 `fem-rs` 增加“由模态振型恢复逐单元端力（以及支座反力）”的内核能力，并通过 wasm 与原生 sidecar 暴露同一语义的查询；不能只在某一个后端实现。
- 模态振型恢复出的端力按 `qⱼ = Γⱼ·S_a(Tⱼ)/ωⱼ²`（或位移谱等效式）缩放后，进行 SRSS / CQC / ABS 组合；方向组合与位移相同。
- 支座反力从模态约束反力按同一方法组合；如果某模型 / 后端的约束反力定义无法与模态位移一致，则显式省略，不伪造。
- 结果量范围：
  - **纳入**：节点位移、单元端力（局部分量，沿用静力结果 bases/types 口径）、支座反力；
  - **不纳入本轮**：实体 / 壳应力、von Mises、弹簧支座反力、时程量、模态特征值本身。SAP2000 也不为 RSA 绘制 von Mises；弹簧力与应力的 RSA 包络需另有模态恢复口径，不能从位移幅值反推。
- 体积保护：新增的端力 / 反力幅值表沿用 2,000,000 标量上限；超限时保留已有位移结果和明确的截断原因，不截断到一半后伪装成完整包络。

### 4. 显示与交互

- 工况选择器列出 RSA 工况；组合选择器列出含 RSA 的组合（带“组合包络”语义）。
- 统一“阶次 / 步”下拉：
  - RSA 工况只有一档“幅值 / 包络”，不列模态阶次、帧或荷载步；
  - 含 RSA 的组合也只有一档包络结果，不再提供“第 N 步”。
- 视口：
  - RSA 工况：不显示缩放变形；可显示位移幅值云图 / 结果表；
  - 含 RSA 的组合：变形视图使用 `governing` 的逐自由度 min/max 支，明确标注“组合包络（逐分量取最不利）”；力 / 应力视图只在端力包络数据存在时显示，且标出包络语义；
  - 不把包络图当作实际受力状态，不提供“精确变形”或“模态动画”的暗示。
- 结果面板 / 表：
  - 显示组合方法、阻尼比、使用模态数、目标 / 实际质量参与比、周期范围、方向系数和 warnings；
  - 端力 / 反力显示 min、max（或与 `governing` 并存），缺省时显示原因；节点位移同理；
  - 选中节点的位移和选中构件的端力按包络值展示，不补零；
  - von Mises / 应力云图对 RSA（以及含 RSA 的组合）不显示。组合里非 RSA 来源的应力也不与 RSA 的包络混合。
- 导出与 AI 工具：只在新包络结构完整时导出；CSV 的 min/max 与 `governing` 语义必须写清，不能沿用普通静力组合的四表口径冒充。

### 5. 传输契约与客户端

- `SerializedCaseOutcome` 增加 `kind: 'response-spectrum'` 变体；`/api/solve`、`/api/struct/state` 与结果持久化读写共用同一序列化实现；
- `combinations` 值类型增加包络变体；客户端 store、workbench 选择器、视口、结果表、解锁对话框、导出与测试全部适配；
- 不保留旧顶层结果字段、旧 `modalCases` / `bucklingCases` / `nonlinearSteps` 通道或旧单值组合形状的兼容读取；如遇旧持久化结果缺上述字段，明确提示需要重算，不静默补零。

### 6. 解释与验证

- 不把“主控模态符号恢复”当成 SAP2000 口径：独立 RSA 工况仍只给正幅值，不能因为客户端想画变形就恢复一个看似合理、实际未被求解器定义的符号。
- 包络测试必须同时覆盖：
  - RSA 工况的正幅值位移 / 力 / 反力；
  - 静力 + RSA 的 `min = S − R`、`max = S + R`；
  - 多 RSA 来源的幅值相加；
  - RSA-only 的 `-R / +R` 与 tie-break；
  - 含 RSA 的 `absolute-add` / `envelope` / `srss` 被显式拒绝；
  - 内核缺少逐模内力恢复时，不产生虚假的力包络；
  - 客户端对 `CaseResult` 与 `EnvelopeCaseResult` 的分派、显示标注和缺省说明。
- 运行验收至少覆盖：真实 RSA 工况、与重力组合后的含 RSA 组合、含逐模端力 / 反力的包络图；没有真实内核能力的降级路径必须通过显式错误说明验证。

## 实施顺序

1. 先合并远端 `origin/main` 上已有的 bug 修复；本 ADR 不替代那次合并。
2. `fem-rs` 增加逐模端力 / 支座反力恢复接口与测试，再接入 wasm 与原生 sidecar。
3. `bio-struct-solver-femrs` 增加反应谱内力 / 反力计算，`bio-struct-analysis` 明确正幅值与组合包络类型。
4. `bio-struct-orchestrator` 支持含 RSA 的 `linear-add`，同时让其它组合 kind 显式 fail-closed。
5. 结果序列化、持久化、`cases` / `combinations` 联合契约和客户端全部切换。
6. 补测试、浏览器验收，并同步 ADR-0074 的实施边界说明。

## 被否方案

- **在 RSA 工况上按主控模态恢复符号**：会给用户一个看起来可用、但求解器从未定义过的变形 / 内力符号。SAP2000 的 RSA 工况本身也只有正幅值；带符号的极值来自含 RSA 的组合，而不是 RSA 工况的符号恢复。
- **只做客户端包络选择**：客户端没有逐模内力和支座反力数据，无法产生完整的力包络；把幅值当成 CaseResult 会丢掉 ± 语义。
- **把所有 RSA 结果压成单支 CaseResult**：无法同时保存 min/max；`envelope` 组合的单支投影也不足以表示含 RSA 的双值组合。
- **把 RSA 当成静力结果参与现有组合**：会直接违反“RSA 无符号、RSA 结果为幅值”的求解语义，且无法解释 ± 包络。

## 后果与边界

- 需要升级 `fem-rs` 的能力与协议；旧内核缺少逐模内力恢复时不能提供完整 B，必须显式说明。
- `SolveResult.combinations`、序列化契约和客户端结果 view-model 都增加双值包络类型，改动面大于只接一个 `kind`。
- 本轮只支持 RSA 参与 `linear-add`；其它组合 kind 的 RSA 语义、弹簧反力包络、应力包络和 von Mises 不在本轮。
- 独立 RSA 工况没有带符号变形；用户要看到带符号包络，必须选择包含 RSA 的组合。这是有意保留的 SAP2000 语义，而不是实现缺口。

## 实施记录（2026-12-22）

- **fem-rs / fem-wasm**：0.3.2 增加逐模端力、支座反力恢复及 wasm / 原生 sidecar 暴露；0.3.3 完成 rustfmt、clippy（含 wasm32）与 MSRV 清理并发布。`@building-in-one/fem-wasm@0.3.3` 已是 npm `latest`；真实能力由握手 feature `modal.mode-forces` 门禁，旧内核降级并写入 `omissions`。
- **bio**：RSA 正幅值位移 / 端力 / 反力契约、`EnvelopeCaseResult` 与 `linear-add` 组合、文档与 IR 校验、编排、`solver-femrs` 真实逐模力适配、结果序列化、客户端与 workbench、AI 工具与 CSV、钢 / 混凝土 / 铝合金 / 木结构设计、规范强度验算与多高层指标均已接入。RSA 方向系数要求非负。
- **验证**：`bio` typecheck 0、build 0；analysis 1140、orchestrator 24、solver 584、workbench 1574（1559 通过 / 15 跳过）、struct 客户端 1159、demo 2090（2070 通过 / 20 跳过）及各设计 / 规范 / 指标包测试通过。真机验收 `docs/ui-mockups/real/p363-rsa-envelope-acceptance.mjs` **89/89**、0 pageerror / 0 非预期 console error。`fem-rs` 全量 cargo test 879/879，fmt / clippy（host 与 wasm32）通过。
- **保留的边界**：独立 RSA 不显示带符号变形；只支持 RSA 参与 `linear-add` 组合；弹簧支座反力、壳 / 实体应力、von Mises 不在本轮；包络设计按 min / max 两支分别验算并取最不利；旧结果缺新字段时给出重算提示而不是补零。

## 后续修订（B-09）：组合级 RSA 合成规则与频遇类别

B-09 在**不改变缺省行为**的前提下补齐组合引擎的两处规范表达缺口：

1. **`DocumentLoadCombination.responseSpectrumRule?`**（可选）：
   - 缺省或 `linear-sum-abs`：仍为 `R = Σ |fᵢ|·Mᵢ`（第 2 条决策，旧结果逐位不变）；
   - `srss`：`R = √Σ (|fᵢ|·Mᵢ)²`，逐分量应用；每个 RSA 来源必须只含**一个方向**
     （X / Y / Z 任选），用于三向正交 SRSS；
   - `srss-0.85`：GB/T 50011 双向水平地震 0.85 组合，要求恰好两个 RSA 来源、
     各自只含一个水平方向（一个 X、一个 Y），令 `A=|f_x|·M_x`、`B=|f_y|·M_y`，
     `R = max(√(A²+(0.85B)²), √(B²+(0.85A)²))`。
     **`factors` 是未折减的方向幅值，0.85 由规则自身施加；两个水平方向必须取同一
     基准系数**（基准 1.4 写 `{X:1.4, Y:1.4}`，不要预乘 0.85 写成 `{X:1.4, Y:1.19}`）。
     两方向系数绝对值不等时校验与运行时显式拒绝，避免把 0.85 施加两次。
     `srss` 仍按用户给的两个方向权重做普通 SRSS。
   规则只作用于 RSA 半径 `R`；静力 `S` 仍按 `linear-add` 线性叠加，包络仍为
   `S − R` / `S + R`（位移、反力幅值、端力幅值三套同规则）。缺项 / omission /
   "不补 0"语义保持不变。规则只允许出现在含 RSA 的 `linear-add` 组合上；其它
   kind 或无 RSA 来源时文档校验、IR 校验、store 与运行时都显式拒绝。
   单个 RSA 工况的多方向 `combined` 是各方向 L1 线性叠加，**不能**作为
   `srss` / `srss-0.85` 的来源：校验与运行时会给出可操作错误并要求把方向拆成
   独立 RSA 工况（每工况一个方向）。运行时同时核对结果里 `byDirection` 与
   `directionalFactors` 两份方向回写：两者都缺失，或两者不一致 / `byDirection`
   不完整时显式拒绝（0.85 的 A/B 配对不能靠猜），用户需重新求解该 RSA 工况；
   缺省 L1 组合不要求方向元数据（两者都缺失时仍按旧行为合成），但两份都存在且
   不一致时同样显式拒绝，不静默取其中一份。规则进 IR、`inputHash` 与结果缓存键。
2. **`COMBINATION_CATEGORIES` 增加 `frequent`**（频遇组合），与
   `fundamental` / `characteristic` / `quasi-permanent` / `other` 并列；
   文档校验、store、组合对话框、AI 工具 schema / 查询输出同步。`gb50068-auto`
   生成器本轮仍不产出频遇组合（ψf 取值未实现），但声明不再称"文档契约没有该类别"。
3. **仍不做**：组合嵌套（组合引用组合）不在此次范围；多方向 RSA 内部改为
   正交 SRSS 也不做（需拆工况）。原第 2 条的 "RSA 仅允许进入 linear-add" 保持；
   `responseSpectrumRule` 不改变 `kind` 的许可集合。
