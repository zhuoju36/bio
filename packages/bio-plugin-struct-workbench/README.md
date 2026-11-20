# @zhuoju36/bio-plugin-struct-workbench

结构工作台的**编排**插件（[ADR-0017 §十](../../../docs/adr/0017-struct-core-and-specializations.md)）。
它只做编排，**不含任何 UI 组件**——界面是 T10 的事，同一段编排要被界面、CLI
与工具表（[ADR-0016](../../../docs/adr/0016-llm-as-caller.md)）三处复用。

一次加载同时提供两个服务槽位（默认导出是组合插件）：

| 槽位 | 类型 | 归属 |
|---|---|---|
| `ctx.structSolvers` | `StructSolversService extends StructSolverRegistry` | 本插件创建并持有 |
| `ctx.structAnalysis` | `StructAnalysisService` | 本插件提供 |

求解器插件（如 `@zhuoju36/bio-struct-solver-femrs` 的 `FemrsSolverPlugin`）
`inject: ['structSolvers']` 后把自己的实现 `register()` 进去，**不依赖 workbench**：
依赖方向是 `求解器 → 注册表 ← 编排`。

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
| `edit()` | 允许，走 store 命令栈 | **拒绝**（同上） |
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
5. **选求解器**（`structSolvers.pick`）：`no-solver` / `ambiguous` /
   `preferred-unsupported` / `unknown-preferred` 一律转成可操作错误，
   **绝不静默换一个能算的**。
6. **求解**（`solver.solve`）：`caseName` 原样透传。
7. **缓存 + 通知**：缓存 `AnalysisRun`，发 `struct/result-changed`。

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

## 不含什么

- **没有 UI**（T10）：没有"当前选中构件"、没有结果视图；界面订阅上面两个事件自己画。
- **不自动重算**：一次求解可能几百毫秒到几十秒，自动触发会卡界面，
  也说不清"我刚改的算没算"（ADR-0017 §一）。
- **不接特化注册表**：`check()` 用的是空的特化注册表，
  因此"项目声明了 `multistory` 但没装插件"会如实报 warning（ADR-0017 §五 的降级）。
  特化插件（T7）接入时再把 `ctx.structSpecializations` 接进来。
- **不做规范验算**：验算插件（ADR-0018）由后续任务编排。

## 测试

```bash
node --test packages/bio-plugin-struct-workbench/src/*.test.ts
# 真机集成（需要 femrs 的 wasm 产物）
FEMRS_MODULE=/path/to/femrs.js node --test packages/bio-plugin-struct-workbench/src/femrs.integration.test.ts
```

- `workbench.test.ts`：替身求解器下的状态机与决策点（检查/派生/pick 失败/并发/哈希绑定/事件）；
- `plugin.test.ts`：cordis 装配（两个槽位、事件、femrs 注册与 dispose 注销、缺内核路径显式失败）；
- `femrs.integration.test.ts`：真机门式刚架 → `run()` → 反力平衡
  （恒载 ΣRz = 180 000 N、风载 ΣRx = −20 000 N、基本组合 216 000 N / −28 000 N）。
