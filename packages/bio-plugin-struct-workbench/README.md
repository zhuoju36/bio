# @building-in-one/bio-plugin-struct-workbench

结构工作台的**编排**插件（[ADR-0017 §十](../../../docs/adr/0017-struct-core-and-specializations.md)）。
它只做编排，**不含任何 UI 组件**——界面是 T10 的事，同一段编排要被界面、CLI
与工具表（[ADR-0016](../../../docs/adr/0016-llm-as-caller.md)）三处复用。

一次加载提供四个服务槽位（默认导出是组合插件）：

| 槽位 | 类型 | 归属 |
|---|---|---|
| `ctx.structSolvers` | `StructSolversService extends StructSolverRegistry` | 本插件创建并持有 |
| `ctx.structSpecializations` | `StructSpecializationRegistry`（特化注册表） | 本插件创建并持有 |
| `ctx.structMetrics` | `MetricRegistry`（体系指标注册表） | 本插件创建并持有 |
| `ctx.structAnalysis` | `StructAnalysisService` | 本插件提供 |

**三个注册表都由装配根创建**，能力插件只 `inject` + `register`：

- 求解器插件（如 `FemrsSolverPlugin`）`inject: ['structSolvers']`；
- 特化插件（T7 起的 `bio-struct-multistory` 等）`inject: ['structSpecializations', 'structMetrics']`。

它们都**不依赖 workbench**：依赖方向是 `能力插件 → 注册表 ← 编排`，
装载顺序由 cordis 的 `inject` 解决，后登记的能力对已持表的编排层立即可见。

## 状态机

```
未打开 ──open(合法文档)──────────────────▶ 空闲（可分析） ──run()──▶ 计算中 ──成功──▶ 空闲（有结果）
  │                                            │  ▲                    │
  │                                            │  └── open(修好的文档) └──失败──▶ 空闲（保留上次结果）
  │                                            │
  └── open(有内容层 error 的文档, {mode:'editable'}) ──▶ 只能编辑（analysisBlocked = true）
                                                         │  edit()/check()/document() 照常；
                                                         │  run()/runChecks() 拒绝；
                                                         │  derivedModel()/result() 返回 undefined
                                                         └─ 修好后**重新 open** 才恢复分析
```

| 动作 | 空闲（可分析） | 只能编辑（`analysisBlocked = true`） | 计算中 |
|---|---|---|---|
| `open()` | `strict`：有 `error` 即拒绝；`editable`：允许内容层 `error` | 同左：换文档、重新判定 | **拒绝**（`正在计算（已 X ms）…`） |
| `edit()` | 允许，走 store 命令栈 | 允许（修好也**不**自动解除禁令） | **拒绝**（`正在计算（已 X ms），请等它结束`） |
| `run()` | 允许 | **拒绝**（列出打开时的全部 `error`） | **拒绝**（显式拒绝，不返回同一个 Promise） |
| `runChecks()` | 允许（有结果时） | **拒绝**（没有可分析的模型） | 允许（只读当前结果） |
| `check()` / `document()` | 允许（只读） | 允许（只读，用来诊断与编辑） | 只读允许 |
| `result()` / `stale` | 允许（只读） | `result()` 恒 `undefined`；`stale` 为 `false` | 允许（只读） |

并发 `run` 选择**显式拒绝**而不是"返回同一个 Promise"：两次调用的
`RunOptions` 可能不同（`solverId` / `caseName`），把 B 的请求接到 A 的 Promise 上，
"这份结果是谁算的"就不可判定了——那正是编排层要消灭的静默错误。
需要对拍时，各自 `open` 一份文档、各用一个实例。

## 两档打开模式（`strict` / `editable`）

模式只改**打开**这一道闸门，**不改校验规则**：校验器报出的问题清单、错误码与修法
两档完全相同，差别只在"存在内容层 `error` 时收下还是退回"。

| | `strict`（缺省） | `editable` |
|---|---|---|
| 存在内容层 `error` | **拒绝打开**（消息列出全部 error 的 code 与修法） | **允许打开**，但 `analysisBlocked = true` |
| 内容层只有 `warning` | 允许 | 允许 |
| 文件层 `error`（`document-malformed` / `format-version-unsupported` / `units-unsupported`） | 拒绝 | **仍拒绝**：那不是"内容写错了"，编辑器也改不了 |
| 打开后的分析 | 允许 | 禁止（`run()` / `runChecks()` 拒绝，`derivedModel()` / `result()` 返回 `undefined`） |
| 打开后的编辑与只读诊断 | 允许 | 允许（这正是 `editable` 的用途：坏文档能进去修） |
| `analysisBlocked()` | 恒 `false` | 打开时有内容层 `error` 才为 `true` |

### `analysisBlocked` 何时为 true、如何恢复

- **只在 `open()` 那一刻判定一次**：`editable` 打开、且打开时文档存在**内容层**
  `error`（文件层 error 在 `editable` 下也直接拒绝，走不到这里）。
- **编辑修好不会自动解除**：`edit()` 把 error 全部改掉，`analysisBlocked` 仍为
  `true`。否则"当前能不能分析"会出现第二个判定口径（编辑后的重校验），两套判定
  迟早分叉。要恢复分析必须**重新打开**：
  `open(document(), { mode: 'editable' })`（`document()` 返回可重开的深副本）。
- 展示口径与决策口径**不是同一时刻的清单**：`analysisBlocked` 用打开时注入的宿主
  特化注册表校验（内容层是否 error）；打开/编辑后的校验（事件与
  `documentIssues()`）用**当时**注入的特化注册表，`check()` 总是用当前表。
  打开后特化插件后装/卸载或编辑都可能令两者不同——后装插件特有的 error 只进入
  展示/`check()`，不会追溯改变打开时冻结的 `analysisBlocked`；要按新插件重新判定
  必须重新打开文档。
- `analysisBlocked` 是给**消费方**的决策字段：界面据此禁用"求解 / 验算"按钮，
  不要自己数 `issues` 里有多少条 `error`（那会与打开判定分叉）。

## 一次 `run()` 的步骤

1. **检查**（`validateProjectDocument`）：任何 `error` 级问题都停下并一次列全；
   `warning`（缺特化插件、旧约定版本）不阻断。
   检查在**打开之后**再跑一次是必要的：命令栈只保证"引用不悬空"，
   不保证"物理量合法"（例如把 `E` 改成负数）。
   `analysisBlocked = true` 时，`run()` 在**派生之前**就拒绝并列出打开时的全部
   `error`——没有可分析的模型，谈不上"检查/派生/选求解器"。
2. **派生**（`StructModelStore.derive`）：失败即停止，消息带原因。
3. **校验 IR**（`validateAnalysisModel`，不传单元类型注册表）：
   管与类型无关的自洽性；类型能力由求解器自己声明。
4. **算输入哈希**（`hashCaseAnalysisModel`）：早失败——算不出哈希就没有"结果绑定输入"的依据。
   哈希的是**工况输入**（不含 `combinations`，结果相对文档的过期判定）。
5. **选求解器**（`structSolvers.pick`）：`no-solver` / `ambiguous` /
   `preferred-unsupported` / `unknown-preferred` 一律转成可操作错误，
   **绝不静默换一个能算的**。
6. **求解**（`solver.solve`）：`caseName` 原样透传；可按组合叠加的类型传
   `includeCombinations: false`，只产工况。
7. **缓存 + 通知**：缓存只含工况的 `AnalysisRun`，发 `struct/result-changed`。

## 只解部分工况与按需组合

文档里带荷载组合是正常状态，所以"只解某个工况"不能要求用户先删组合：

- 工况名不存在 → **显式失败**并列出可用工况（不必等内核报"找不到工况"）；
- 可按组合叠加的静力 / RSA 结果只产工况：`combinationsDeferred: true`，
  `result.combinations` 不预置整批组合；能叠加的组合在用户查看时用
  `combinationResult(name)` 合成单条，验算 / 设计用 `resultWithCombinations()`
  取临时全量视图，两者都不写回主结果；
- 非叠加类型（模态 / 屈曲 / 时程 / 非线性 / P-Δ / 弧长法）继续把不适用组合
  写进 `AnalysisRun.skippedCombinations`（`name` + `reason`），**不静默丢**；
- `AnalysisRun.caseName` 记录本次只解了哪个工况（完整求解时缺省）；
- `inputHash` 绑定**工况输入**，因此同一文档的单工况与完整求解共享 `inputHash`，
  改组合定义/增删组合也不会让工况结果过期；求解器 `provenance.inputHash`
  在按需模式下与它同值。

## 结果与过期

结果**不入文档**，按 `inputHash` 绑定派生出的 IR：

- `result()` 只在"重新派生出的工况哈希 === 结果绑定的哈希"时返回，否则 `undefined`；
- `stale` 即"曾经算过、但现在哈希对不上"；从未算过时为 `false`
  （没有旧结果，谈不上过期）；
- 当前文档派生失败也算过期——证明不了结果还对应当前模型。
- 因为是哈希而不是版本号，**改了再改回去**，旧结果会重新可用（撤销后不必再算一遍）。

## 事件

| 事件 | 载荷 | 何时 |
|---|---|---|
| `struct/document-changed` | `{ invalidated: readonly string[]; issues: readonly DocumentIssue[]; analysisBlocked: boolean }` | `open`（`invalidated` 为空集）、每次 `edit` |
| `struct/result-changed` | `{ run: AnalysisRun }` | 求解成功 |

`invalidated` 的命名直接来自 `StructModelStore` 的依赖图：
`member:12` / `element:3` / `result`。**不自造命名**——撤销、增量重算与界面定位
用的是同一批名字，两套命名一旦漂移，"界面标红的那根梁"和"实际重算的那根梁"
就会不是同一根。集合是自上次成功求解（或打开文档）以来累积的失效面。

`issues` 是这次 `open` / `edit` **之后**的展示口径问题清单（`error` + `warning`）；
`analysisBlocked` 是**打开时的分析禁令**（决策口径，见上文）。两者必须分开读：
用 `issues` 数 error 去推断能不能分析，会把"特化插件装载后才暴露的 error"
误判成打开失败。`analysisBlocked` 在载荷里是**必填**字段：传输层（含演示 web
的事件桥）不得省略；消费方解析时缺字段一律按 `true` 处理（fail-closed），
不能默认 `false`——那会把"未知"当成"可算"，让界面在坏文档上放行求解。
事件载荷只带元数据，完整文档与结果仍由消费方重新读快照；
刷新页面后靠快照里的 `analysisBlocked` 恢复"只能编辑"状态，两个通道缺一不可。

## 演示 web 的 HTTP 端点

演示应用（`examples/bio-demo-web`）把本服务接到 HTTP；端点只做请求解析与
JSON 序列化，**判定全部交给编排层**：

| 端点 | 用途 | 状态码 |
|---|---|---|
| `GET /api/struct/state` | 只读快照（文档 / 结果 / `analysisBlocked` / 问题清单） | 200 / 503（未装配工作台） |
| `GET /api/struct/events` | SSE：两条结构事件的元数据 | 200 / 503 |
| `POST /api/struct/open` | **打开文档**，可选 `editable` 宽松打开（编辑入口） | 200 / 400 / 503 |
| `POST /api/solve` | 求解；**恒严格打开**，不看请求里的 `mode` | 200 / 422 / 503 |

### `POST /api/struct/open`

```jsonc
// 请求
{
  "document": { /* ProjectDocument v2（v1 自动升级） */ },
  "mode": "strict" | "editable"   // 可选，缺省 strict；未知值 400，不猜
}
```

```jsonc
// 200：打开成功
{
  "ok": true,
  "mode": "strict" | "editable",
  "analysisBlocked": true,        // editable 且打开时有内容层 error
  "issues": [ /* 打开时刻的宿主特化注册表快照 */ ],
  "documentIssues": [ /* 展示口径：当前 profile 注入的特化注册表 */ ]
}
// 400：请求不可解释 / 文件层 error / strict 下的内容层 error
{ "ok": false, "error": "……", "issues": [ /* 能解释出来的问题条目 */ ] }
```

口径与状态码：

- `mode` 未知（包括 `null`）→ **400**，不静默当 `strict`：调用方以为传了
  `editable` 却拿到严格打开，失败消息会指向"文档坏了"，而真正的问题是模式拼错；
- 文件层 error（`document-malformed` / `format-version-unsupported` /
  `units-unsupported`）在 `editable` 下**仍 400**——那不是内容写错，编辑器改不了；
- 内容层 error 在 `editable` 下 → **200 + `analysisBlocked: true`**，`issues`
  带全部 error；这正是"坏文档能进编辑器修"的入口；
- `issues` 与 `documentIssues` 是**两个口径**（见上文 `analysisBlocked` 一节）：
  前者是打开时刻的决策快照，后者回答"这份文档现在有哪些问题"。两者在打开时一致，
  差异来自后装/卸载特化插件或编辑；客户端**不得**用 `documentIssues` 里的 error
  自行推断可算性，只能读 `analysisBlocked`；
- `POST /api/solve` **不因这个端点放宽**：求解是"这份文档能不能算"的最终判定，
  坏文档在那里必须被拒绝。

## 装配与顺序

- **三个注册表槽位都在装配期校验形状**：`ctx.structSolvers` 必须是
  `StructSolverRegistry`（`pick` / `register` / `list` / `get`），
  `ctx.structSpecializations` 必须是 `StructSpecializationRegistry` 的用法，
  `ctx.structMetrics` 必须是 `MetricRegistry`（`register` / `get` / `has` / `list`）。
  槽位已被人 `provide` 却不符合形状时**显式失败**，而不是等第一次 `run()` 才崩。
- **装载顺序不是坑**：特化/求解器插件可以在 workbench **之前或之后**装载——
  注册表归装配根，插件 `inject` 后登记；后登记的能力下一次 `check()` / `run()`
  立即可见（表是活的，不是装配时的快照）。注销同样立即生效
  （`dispose` → 该能力消失，缺特化就如实回到 `specialization-missing` warning）。
- **femrs 装配失败不影响 workbench 装载**：求解器插件是独立清单项，它的构造失败
  （例如缺 wasm 路径）只让注册表里没有 `femrs`；workbench 照常可用，
  `run()` 会以 `no-solver` 失败，消息列出模型需要的类型与已装求解器。
  编排不该因为没有求解器就整体装不上——只查看模型仍然有价值。

## 客户端呈现：单一求解状态胶囊

客户端（`client/store.js`）维护一份持久状态 `analysisStatus`：

- `phase`：`idle` / `solving` / `done` / `failed` / `stale`；
- 计时：`startedAt` / `elapsedMs`；工况：`totalCases` / `completedCases`；
- 计数：`warnings` / `errors`（来自文档校验问题）；`message` 保留服务端失败原文。

迁移只有一条路径：求解开始时 `beginSolve`，成功 `completeSolve`，失败
`failSolve`；文档事件（编辑）只在**已有结果**时置 `stale`，换文档/切工作区
回到 `idle`。同一状态重复写入不重复通知。

界面只在功能区「分析」组保留**一个**常驻胶囊（`struct.analysis.status`）：

| 状态 | 颜色 | 标题 | 点击 |
|---|---|---|---|
| 求解中 | info/蓝 | `求解中…`（不确定进度） | 禁用 |
| 完成 | ok/绿 | `✓ 求解完成 · 用时` | 打开结果面板 |
| 有警告 | warn/琥珀 | `⚠ N 条警告 · 用时` | 打开底栏「校验问题」 |
| 失败 | error/红 | `✕ 求解失败` | 打开结果面板并定位原文 |
| 过期 | muted/灰 | `结果已过期` | 提示重新求解 |

底栏状态条、结果面板顶部不再各画一套求解状态；失败原文仍保存在 store 与
结果面板（`solveError`），供后续模态对话框使用。设计/验收见
`docs/ui-mockups/real/p91-solve-status.md`。

## 不含什么

- **没有 UI**（T10）：没有"当前选中构件"、没有结果视图；界面订阅上面两个事件自己画。
- **不自动重算**：一次求解可能几百毫秒到几十秒，自动触发会卡界面，
  也说不清"我刚改的算没算"（ADR-0017 §一）。
- **不替用户决定"要不要装特化"**：装配根只提供空的特化注册表；项目声明了
  `multistory` 而没装对应插件时，`check()` 如实报 `specialization-missing` warning
  （ADR-0017 §五 的降级），装了就立即消失。
- **不做规范验算**：验算插件（ADR-0018）由后续任务编排。

## 测试

```bash
node --test packages/bio-plugin-struct-workbench/src/*.test.ts
# 真机集成（需要 femrs 的 wasm 产物）
FEMRS_MODULE=/path/to/femrs.js node --test packages/bio-plugin-struct-workbench/src/femrs.integration.test.ts
```

- `workbench.test.ts`：替身求解器下的状态机与决策点（检查/派生/pick 失败/并发/哈希绑定/
  事件/`caseName` 过滤、`caseName` 与 `skippedCombinations` 记录/特化注册表注入/
  `document()` 深副本）；
- `plugin.test.ts`：cordis 装配（四个槽位、事件、femrs 注册与 dispose 注销、缺内核路径显式失败、
  **workbench 之后装载的特化插件立即生效**、三个槽位的错误形状都在装配期显式失败）；
- `femrs.integration.test.ts`：真机门式刚架 → `run()` → 反力平衡
  （恒载 ΣRz = 180 000 N、风载 ΣRx = −20 000 N、基本组合 216 000 N / −28 000 N）。

## 时程函数（SAP2000 风格）

时程输入不再要求"在工况里逐点填波形"。文档层新增**可复用的时程函数**
（`ProjectDocument.timeFunctions?`），工况按名字引用它：

```ts
// 文档层
timeFunctions: [
  { id: 60, name: '正弦 1Hz', kind: 'trig', a: 1, b: 1, c: 0 },
  { id: 61, name: '记录', kind: 'table', points: [{ t: 0, a: 0 }, { t: 0.1, a: 1 }] },
]
// 时程工况
spec: {
  timeHistoryLoads: [{ pattern: '柱顶节点', function: '正弦 1Hz', scale: 2 }],
  groundMotionFunction: { dof: 'UZ', function: '记录', scale: 0.5 },
}
```

### 语义

对 `timeHistoryLoads` 里的每条绑定，读取**荷载样式里的 NodalLoad**，按构件端点
解析成派生结点，再为每个非零分量生成一条 IR `TimeSeriesLoad`：

```text
幅值 = 荷载分量 × 函数波形 × scale
```

- `const` / `linear` 缩放 a（以及 linear 的 b）；`trig` 只缩放 a，**周期 / 相位
  是形状参数、不随荷载大小变化**；`table` 逐点乘幅值。
- 同一结点 / 自由度被多条绑定命中时产生多条 IR；内核 `addPattern` /
  `addPatternTable` 是叠加语义，结果等于代数和。
- `groundMotionFunction` 与旧内联地面运动同口径：`a` / `points[].a` 是
  **基底加速度 m/s²**，scale 只乘幅值。
- 样式里出现线 / 面 / 温度 / 应变 / 强制位移 → **显式失败**（"时程荷载暂只支持
  节点荷载样式"），不静默忽略。

### 新旧兼容

- 旧字段 `spec.loads` / `spec.groundMotion` **保留**（legacy）：旧文档仍能打开、
  派生、求解；界面不再提供逐点编辑，只显示只读提示与「清除旧定义」。
- 同一工况**禁止同时**给新旧字段（会被施加两次）：文档校验与派生双重拒绝。
- `formatVersion` 保持 5：`timeFunctions` 是可选字段，旧文档不丢、不需要迁移。
- 派生对拍：同一波形 / 幅值下，新旧输入产生**逐位相同**的 IR；真机 femrs
  位移历史相对误差 < 1e-9（`packages/bio-struct-solver-femrs/src/th-functions.integration.test.ts`）。

### 端点

```text
GET  /api/struct/definitions              → { materials, sections, timeFunctions, usage }
POST /api/struct/definitions/time-function
     { action: 'create' | 'update' | 'delete', id?, timeFunction? }
```

所有写操作走 `service.edit()`（可撤销、发 `document-changed`、与求解互斥）；
删除被时程工况引用的函数会被拒绝并点名工况。改名时同一条命令内同步工况引用。
