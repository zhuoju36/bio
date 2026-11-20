# @zhuoju36/bio-plugin-struct-workbench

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
未打开 ──open(合法文档)──▶ 空闲 ──run()──▶ 计算中 ──成功──▶ 空闲（有结果）
  ▲                         │                  │
  │                         │                  └──失败──▶ 空闲（保留上次结果）
  └── open(新文档) ─────────┘
```

| 动作 | 空闲 | 计算中 |
|---|---|---|
| `open()` | 严格校验，失败即拒绝 | **拒绝**（`正在计算（已 X ms）…`） |
| `edit()` | 允许，走 store 命令栈 | **拒绝**（`正在计算（已 X ms），请等它结束`） |
| `run()` | 允许 | **拒绝**（显式拒绝，不返回同一个 Promise） |
| `check()` / `result()` / `stale` | 允许（只读） | 允许（只读） |

并发 `run` 选择**显式拒绝**而不是"返回同一个 Promise"：两次调用的
`RunOptions` 可能不同（`solverId` / `caseName`），把 B 的请求接到 A 的 Promise 上，
"这份结果是谁算的"就不可判定了——那正是编排层要消灭的静默错误。
需要对拍时，各自 `open` 一份文档、各用一个实例。

## 一次 `run()` 的步骤

1. **检查**（`validateProjectDocument`）：任何 `error` 级问题都停下并一次列全；
   `warning`（缺特化插件、旧约定版本）不阻断。
   检查在**打开之后**再跑一次是必要的：命令栈只保证"引用不悬空"，
   不保证"物理量合法"（例如把 `E` 改成负数）。
2. **派生**（`StructModelStore.derive`）：失败即停止，消息带原因。
3. **校验 IR**（`validateAnalysisModel`，不传单元类型注册表）：
   管与类型无关的自洽性；类型能力由求解器自己声明。
4. **算输入哈希**（`hashAnalysisModel`）：早失败——算不出哈希就没有"结果绑定输入"的依据。
   哈希的是**完整**派生 IR（结果相对文档的过期判定）。
5. **选求解器**（`structSolvers.pick`）：`no-solver` / `ambiguous` /
   `preferred-unsupported` / `unknown-preferred` 一律转成可操作错误，
   **绝不静默换一个能算的**。
6. **求解**（`solver.solve`）：`caseName` 原样透传。
7. **缓存 + 通知**：缓存 `AnalysisRun`，发 `struct/result-changed`。

## 只解部分工况（`caseName`）

文档里带荷载组合是正常状态，所以"只解某个工况"不能要求用户先删组合：

- 工况名不存在 → **显式失败**并列出可用工况（不必等内核报"找不到工况"）；
- 引用了其他工况的组合 → 编排层**过滤掉**，不交给求解器；
- 跳过的组合写进 `AnalysisRun.skippedCombinations`（`name` + `reason`），
  **不静默丢**：界面要能显示"基本组合已跳过：引用了未求解的工况 风载"；
- 完整求解（未给 `caseName`）时该字段**缺省**，不是空数组；
- `AnalysisRun.caseName` 记录本次只解了哪个工况（完整求解时缺省）——
  否则"单工况且没有组合被跳过"的结果与完整求解字段完全一致，界面没法如实标注；
- `inputHash` 仍绑定完整派生 IR，因此同一文档的单工况与完整求解共享 `inputHash`；
  求解器 `provenance.inputHash` 记录的是过滤后子集的哈希，两者用途不同。

## 结果与过期

结果**不入文档**，按 `inputHash` 绑定派生出的 IR：

- `result()` 只在"重新派生出的 IR 哈希 === 结果绑定的哈希"时返回，否则 `undefined`；
- `stale` 即"曾经算过、但现在哈希对不上"；从未算过时为 `false`
  （没有旧结果，谈不上过期）；
- 当前文档派生失败也算过期——证明不了结果还对应当前模型。
- 因为是哈希而不是版本号，**改了再改回去**，旧结果会重新可用（撤销后不必再算一遍）。

## 事件

| 事件 | 载荷 | 何时 |
|---|---|---|
| `struct/document-changed` | `{ invalidated: readonly string[] }` | `open`（空集）、每次 `edit` |
| `struct/result-changed` | `{ run: AnalysisRun }` | 求解成功 |

`invalidated` 的命名直接来自 `StructModelStore` 的依赖图：
`member:12` / `element:3` / `result`。**不自造命名**——撤销、增量重算与界面定位
用的是同一批名字，两套命名一旦漂移，"界面标红的那根梁"和"实际重算的那根梁"
就会不是同一根。集合是自上次成功求解（或打开文档）以来累积的失效面。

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
